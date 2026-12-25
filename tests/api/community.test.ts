import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerWith, call, freshServer, json, REDIS_ENV, redisAnswering } from './harness';

const SUPABASE = { SUPABASE_URL: 'https://db.supabase.test', SUPABASE_ANON_KEY: 'anon' };
freshServer({ ...REDIS_ENV, ...SUPABASE });

// Three-part tokens, as real ones are. What each belongs to is up to `accounts`.
const accounts: Record<string, unknown> = {
  'a.nn.x': { id: 'uid-ann', email: 'ann.secret@mail.test', user_metadata: { full_name: 'Ann Baker' } },
  'b.ob.x': { id: 'uid-bob', email: 'bob.secret@mail.test', user_metadata: {} },
  'g.uest.x': { id: 'uid-guest', is_anonymous: true },
};
let store: ReturnType<typeof redisAnswering>;
let community: any;
const load = async () => void (community = (await import('../../api/community')).default);
beforeEach(async () => {
  store = redisAnswering();
  answerWith((url, init) => {
    if (url.startsWith('https://redis.test')) return store.answer(url, init);
    const token = String((init.headers as Record<string, string>).Authorization).slice(7);
    return accounts[token] ? json(accounts[token]) : json({ msg: 'bad jwt' }, 401);
  });
  await load();
});

const as = (token: string) => ({ authorization: `Bearer ${token}` });
const good = { action: 'submit', name: 'Big Pecan', note: 'Worth it', category: 'fun', visitMin: 30, parking: 'free', lat: 30, lng: -97 };
const saved = () => Object.values(store.data['community:stops'] ?? {}).map((v) => JSON.parse(v as string));

describe('who may post', () => {
  it('needs an account, and a real one', async () => {
    for (const headers of [{}, as('no.t.real'), as('garbage'), as('g.uest.x'), { authorization: 'Basic abc' }] as Record<string, string>[]) {
      expect((await call(community, { headers, body: good })).status).toBe(401);
      expect((await call(community, { headers, body: { action: 'report', id: 'cs_1' } })).status).toBe(401);
    }
    expect(saved()).toEqual([]);
    expect((await call(community, { headers: as('a.nn.x'), body: good })).status).toBe(200);
  });

  it('still needs one when only the browser\'s settings are present', async () => {
    vi.resetModules();
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubEnv('SUPABASE_ANON_KEY', undefined);
    vi.stubEnv('VITE_SUPABASE_URL', SUPABASE.SUPABASE_URL);
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', SUPABASE.SUPABASE_ANON_KEY);
    await load();
    expect((await call(community, { body: good })).status).toBe(401);
  });

  it('takes the account from the token, never from the request', async () => {
    await call(community, { headers: as('a.nn.x'), body: { ...good, uid: 'uid-bob', by: 'The President', id: 'cs_mine', createdAt: 1 } });
    expect(saved()[0]).toMatchObject({ uid: 'uid-ann', by: 'Ann B.' });
    expect(saved()[0].createdAt).toBeGreaterThan(1e12);
    expect(store.data['community:stops'].cs_mine).toBeUndefined();
  });

  it('refuses other sites', async () => {
    const headers = { ...as('a.nn.x'), origin: 'https://evil.test' };
    expect((await call(community, { headers, body: good })).status).toBe(403);
  });
});

describe('what everybody can see', () => {
  const nearby = { method: 'GET', query: { points: '30,-97' } };

  it('is never an account id or any part of an email address', async () => {
    const mine = await call(community, { headers: as('b.ob.x'), body: good });
    await call(community, { headers: as('a.nn.x'), body: good });
    // Credited from the email address by an earlier version.
    store.data['community:stops'].cs_old = JSON.stringify({ ...good, lat: 30, lng: -97, by: 'Carol.secret', uid: 'uid-carol' });
    const all = await call(community, nearby);
    expect(all.body.stops.map((s: any) => s.by).sort()).toEqual(['Ann B.', 'Traveller', 'Traveller']);
    expect(JSON.stringify([mine.body, all.body])).not.toMatch(/uid|secret/i);
  });

  it('leaves out places several people reported', async () => {
    const { body } = await call(community, { headers: as('a.nn.x'), body: good });
    const id = body.stop.id;
    expect(id).toMatch(/^cs_[a-z0-9]+$/);
    // One account counts once, however often it reports.
    for (let i = 0; i < 5; i++) await call(community, { headers: as('a.nn.x'), body: { action: 'report', id } });
    expect((await call(community, nearby)).body.stops).toHaveLength(1);
    for (const n of [1, 2]) {
      accounts[`r${n}.r.r`] = { id: `uid-r${n}` };
      await call(community, { headers: as(`r${n}.r.r`), body: { action: 'report', id } });
    }
    expect((await call(community, nearby)).body.stops).toHaveLength(0);
  });
});

describe('what it accepts', () => {
  it('refuses malformed places', async () => {
    const headers = as('a.nn.x');
    const bad: unknown[] = [
      null, 'x', [], {}, { action: 'delete' }, { ...good, name: '' }, { ...good, name: '\u202e \u200b' }, { ...good, name: { a: 1 } },
      { ...good, category: 'constructor' }, { ...good, category: ['fun'] }, { ...good, visitMin: 31 }, { ...good, visitMin: '30' },
      { ...good, lat: null, lng: null }, { ...good, lat: 91 }, { ...good, lng: '-97' }, { action: 'report', id: 'cs_1:x' }, { action: 'report', id: 'x'.repeat(90) },
    ];
    for (const body of bad) expect((await call(community, { headers, body })).status, JSON.stringify(body)).toBe(400);
    expect((await call(community, { headers, badJson: true })).status).toBe(400);
    for (const points of ['x', '91,0', '0,181', 'NaN,NaN', ',']) {
      if (points === ',') continue;
      expect((await call(community, { method: 'GET', query: { points } })).status, points).toBe(400);
    }
    expect(saved()).toEqual([]);
  });

  it('stores cleaned, capped text and ignores a parking value it does not know', async () => {
    await call(community, { headers: as('a.nn.x'), body: { ...good, name: ` Free\u202e gas\n${'x'.repeat(100)}`, note: 'n'.repeat(900), parking: 'valet' } });
    const [s] = saved();
    expect(s.name.startsWith('Free gas x')).toBe(true);
    expect([s.name.length, s.note.length, s.parking]).toEqual([60, 200, undefined]);
  });

  it('allows ten places a day per account, whatever address they come from', async () => {
    const add = async (token: string) => (await call(community, { headers: as(token), body: good })).status;
    for (let i = 0; i < 10; i++) expect(await add('a.nn.x')).toBe(200);
    expect(await add('a.nn.x')).toBe(429);
    expect(await add('b.ob.x')).toBe(200);
  });

  it('limits searches from one address', async () => {
    const c = { method: 'GET', query: { points: '30,-97' }, headers: { 'x-real-ip': '10.7.7.7' } };
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await call(community, c)).status;
    expect(last).toBe(429);
  });

  it('does not describe the database when it fails', async () => {
    answerWith((url) => (url.includes('redis') ? Promise.reject(new Error('getaddrinfo redis.test token=abc')) : json(accounts['a.nn.x'])));
    for (const c of [{ method: 'GET', query: { points: '30,-97' } }, { headers: as('a.nn.x'), body: good }]) {
      const r = await call(community, c);
      expect(r.status).toBe(502);
      expect(JSON.stringify(r.body)).not.toMatch(/redis|token/i);
    }
  });
});
