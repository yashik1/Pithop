import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerWith, call, freshServer, json, logged, upstream } from './harness';

const KEY = 'server-side-maps-key-0123456789';
freshServer({ GEOAPIFY_API_KEY: KEY });

let maps: any, tile: any, tilePath: any;
beforeEach(async () => {
  maps = (await import('../../api/maps')).default;
  const t = await import('../../api/tile');
  tile = t.default;
  tilePath = t.tilePath;
});

const austin = { lat: 30.2672, lng: -97.7431 };
const dallas = { lat: 32.7767, lng: -96.797 };
const place = (id: string, extra = {}) => ({
  geometry: { type: 'Point', coordinates: [-97.7, 30.2] },
  properties: { place_id: id, name: 'Diner', lat: 30.2, lon: -97.7, categories: ['catering'], ...extra },
});
const sentTo = (i = 0) => new URL(upstream.urls[i]);

describe('/api/maps', () => {
  it('adds the key itself and never sends it back', async () => {
    answerWith((url) => json({ features: [place('1', { echoed: url, datasource: { raw: { cuisine: 'bbq', note: url } } })] }));
    const r = await call(maps, { body: { op: 'geocode', text: 'Austin, TX' } });
    expect(r.status).toBe(200);
    expect(sentTo().origin + sentTo().pathname).toBe('https://api.geoapify.com/v1/geocode/search');
    expect(sentTo().searchParams.get('apiKey')).toBe(KEY);
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(r.body.features).toEqual([{ properties: { lat: 30.2, lon: -97.7 } }]);
  });

  it('keeps what the app reads from a place', async () => {
    const raw = { cuisine: 'bbq', note: 'x', 'parking:fee': 'no' };
    answerWith(() => json({ features: [place('1', { lat: 30.123456789, formatted: 'long address', website: 'https://a.test', datasource: { raw } })] }));
    const r = await call(maps, { body: { op: 'places', points: [austin] } });
    expect(r.body.features).toEqual([{ properties: {
      place_id: '1', name: 'Diner', categories: ['catering'], website: 'https://a.test', lat: 30.12346, lon: -97.7,
      datasource: { raw: { cuisine: 'bbq', 'parking:fee': 'no' } },
    } }]);
  });

  it('gives away neither the key nor the search when Geoapify fails', async () => {
    for (const fail of [
      () => json({ message: `Invalid apiKey ${KEY}` }, 401),
      () => Promise.reject(new Error(`fetch failed https://api.geoapify.com/?text=home&apiKey=${KEY}`)),
      () => new Response(`<html>${KEY}`, { status: 200 }),
    ]) {
      answerWith(fail);
      const r = await call(maps, { body: { op: 'geocode', text: '12 Private Street' } });
      expect(JSON.stringify(r.body) + logged()).not.toMatch(new RegExp(`${KEY}|Private`));
    }
  });

  it('tells "no such route" apart from an outage', async () => {
    const body = { op: 'route', points: [austin, dallas], vehicle: 'car' };
    answerWith(() => json({}, 400));
    expect((await call(maps, { body })).status).toBe(422);
    answerWith(() => json({}, 500));
    expect((await call(maps, { body })).status).toBe(502);
  });

  it('builds a route request from checked parts', async () => {
    const r = await call(maps, { body: { op: 'route', points: [austin, dallas], vehicle: 'truck', avoid: ['tolls', 'tolls', 'highways'], short: true } });
    expect(r.status).toBe(200);
    expect(Object.fromEntries(sentTo().searchParams)).toEqual({
      waypoints: '30.2672,-97.7431|32.7767,-96.797', mode: 'truck', details: 'instruction_details',
      avoid: 'tolls|highways', route_type: 'short', apiKey: KEY,
    });
  });

  it('keeps what the app reads from a route', async () => {
    answerWith(() => json({ features: [{
      geometry: { type: 'LineString', coordinates: [[-97.743123456, 30.267212345], [-96.7, 32.7]] },
      properties: { distance: 1000, time: 60, toll: true, secret: 1, legs: [{ steps: [{ from_index: 0, instruction: { text: 'Go', x: 1 } }] }] },
    }] }));
    const r = await call(maps, { body: { op: 'route', points: [austin, dallas], vehicle: 'car' } });
    expect(r.body.features).toEqual([{
      geometry: { type: 'MultiLineString', coordinates: [[[-97.74312, 30.26721], [-96.7, 32.7]]] },
      properties: { distance: 1000, time: 60, toll: true, legs: [{ steps: [{ from_index: 0, instruction: { text: 'Go' } }] }] },
    }]);
  });

  it('searches every circle once, dropping repeats and surviving a failed one', async () => {
    answerWith((url) => (url.includes('-97.5000') ? json({}, 500) : json({ features: [place('same'), place(url.slice(-60, -45))] })));
    const points = [-97.1, -97.5, -97.9].map((lng) => ({ lat: 30, lng }));
    const r = await call(maps, { body: { op: 'places', points } });
    expect(r.status).toBe(200);
    expect(upstream.urls).toHaveLength(3);
    expect(r.body.features.filter((f: any) => f.properties.place_id === 'same')).toHaveLength(1);
  });

  it('falls back to fewer categories when Geoapify rejects one, but not when it is down', async () => {
    answerWith((url) => (url.includes('entertainment') ? json({}, 400) : json({ features: [place('1')] })));
    expect((await call(maps, { body: { op: 'places', points: [austin] } })).body.features).toHaveLength(1);
    upstream.urls = [];
    answerWith(() => json({}, 401));
    expect((await call(maps, { body: { op: 'places', points: [austin] } })).status).toBe(502);
    expect(upstream.urls).toHaveLength(1);
  });

  it('refuses everything that is not on the menu, without calling Geoapify', async () => {
    const bad: unknown[] = [
      null, 'x', [], {}, { op: 'constructor' }, { op: '__proto__' }, { op: ['geocode'], text: 'abc' }, { op: 'isoline' },
      { op: 'suggest', text: 'ab' }, { op: 'geocode' }, { op: 'geocode', text: ' ' }, { op: 'geocode', text: 'x'.repeat(301) }, { op: 'geocode', text: { a: 1 } },
      { op: 'route', points: [austin], vehicle: 'car' },
      { op: 'route', points: Array(13).fill(austin), vehicle: 'car' },
      { op: 'route', points: [austin, { lat: 91, lng: 0 }], vehicle: 'car' },
      { op: 'route', points: [austin, { lat: '30|0,0&mode=x', lng: 0 }], vehicle: 'car' },
      { op: 'route', points: [austin, dallas], vehicle: 'toString' },
      { op: 'route', points: [austin, dallas], vehicle: 'car', avoid: ['tolls&apiKey=x'] },
      { op: 'places', points: [] }, { op: 'places', points: Array(49).fill(austin) }, { op: 'places', points: 'all' },
      { op: 'lodging' }, { op: 'lodging', point: { lat: null, lng: null } },
    ];
    for (const body of bad) expect((await call(maps, { body })).status, JSON.stringify(body)).toBe(400);
    expect((await call(maps, { badJson: true })).status).toBe(400);
    expect((await call(maps, { method: 'GET' })).status).toBe(405);
    expect((await call(maps, { body: { op: 'geocode', text: 'Austin' }, headers: { origin: 'https://evil.test' } })).status).toBe(403);
    expect(upstream.urls).toEqual([]);
  });

  it('sends typed text as text, whatever is in it', async () => {
    await call(maps, { body: { op: 'geocode', text: 'x&apiKey=other&limit=500#' } });
    expect(sentTo().searchParams.getAll('apiKey')).toEqual([KEY]);
    expect(sentTo().searchParams.getAll('limit')).toEqual(['1']);
  });

  it('counts a places search by the circles it costs', async () => {
    const headers = { 'x-real-ip': '10.9.9.9' };
    const body = { op: 'places', points: Array(40).fill(austin) };
    for (let i = 0; i < 20; i++) expect((await call(maps, { headers, body })).status).toBe(200);
    const before = upstream.urls.length;
    expect((await call(maps, { headers, body })).status).toBe(429);
    expect(upstream.urls).toHaveLength(before);
  });

  it('says so when there is no key', async () => {
    vi.stubEnv('GEOAPIFY_API_KEY', undefined);
    expect((await call(maps, { body: { op: 'geocode', text: 'Austin' } })).status).toBe(503);
  });
});

describe('/api/tile', () => {
  const at = { z: '5', x: '7', y: '12', r: '' };

  it('returns the image and lets the CDN keep it', async () => {
    answerWith(() => new Response('PNG', { headers: { 'content-type': 'image/png' } }));
    const r = await call(tile, { method: 'GET', query: { ...at, r: '@2x' } });
    expect(r.status).toBe(200);
    expect(String(r.body)).toBe('PNG');
    expect(r.headers['cache-control']).toContain('s-maxage');
    expect(sentTo().pathname).toBe('/v1/tile/osm-bright/5/7/12@2x.png');
    expect(JSON.stringify(r.headers)).not.toContain(KEY);
  });

  it('never caches a failure, or passes on what Geoapify said', async () => {
    for (const bad of [() => json({ message: KEY }, 401), () => json({ message: KEY }), () => Promise.reject(new Error(KEY))]) {
      answerWith(bad);
      const r = await call(tile, { method: 'GET', query: at });
      expect(r.status).toBe(502);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(JSON.stringify(r) + logged()).not.toContain(KEY);
    }
  });

  it('only accepts tiles that exist, asked for in one way', () => {
    expect(tilePath(at)).toBe('5/7/12.png');
    expect(tilePath({ z: '0', x: '0', y: '0' })).toBe('0/0/0.png');
    for (const bad of [
      { ...at, z: '21' }, { ...at, x: '32' }, { ...at, y: '-1' }, { ...at, x: '07' }, { ...at, x: '7.0' }, { ...at, x: '1e1' }, { ...at, x: '' },
      { ...at, x: '../../v2/places' }, { ...at, x: ['7', '8'] }, { ...at, r: '.png?apiKey=x#' }, { ...at, r: ['@2x'] }, { ...at, cachebust: '1' }, { z: '5' }, {},
    ]) {
      expect(tilePath(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('refuses other sites, other methods, and a flood', async () => {
    answerWith(() => new Response('PNG', { headers: { 'content-type': 'image/png' } }));
    expect((await call(tile, { method: 'GET', query: at, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await call(tile, { method: 'POST', query: at })).status).toBe(405);
    const headers = { 'x-real-ip': '10.8.8.8' };
    let last = 0;
    for (let i = 0; i < 1501; i++) last = (await call(tile, { method: 'GET', query: at, headers })).status;
    expect(last).toBe(429);
  });
});
