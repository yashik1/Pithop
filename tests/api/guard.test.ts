import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerWith, freshServer, REDIS_ENV, redisAnswering } from './harness';

let g: typeof import('../../api/_guard');
freshServer();
beforeEach(async () => void (g = await import('../../api/_guard')));

const from = (headers: Record<string, string>) => ({ headers });

describe('clientIp', () => {
  it('cannot be chosen by the caller', () => {
    expect(g.clientIp(from({ 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' }))).toBe('1.2.3.4');
    // Without x-real-ip, the last entry: that one the proxy added itself.
    expect(g.clientIp(from({ 'x-forwarded-for': '9.9.9.9, 1.2.3.4' }))).toBe('1.2.3.4');
  });

  it('treats one IPv6 connection as one caller, and different ones as different', () => {
    const a = g.clientIp(from({ 'x-real-ip': '2001:db8:1:2:aaaa::1' }));
    expect(g.clientIp(from({ 'x-real-ip': '2001:0db8:0001:0002:ffff:1:2:3' }))).toBe(a);
    expect(g.clientIp(from({ 'x-real-ip': '2001:db8:1:3::1' }))).not.toBe(a);
    expect(g.clientIp(from({ 'x-real-ip': '2001:db8::1' }))).toBe('2001:db8:0:0::/64');
    expect(g.clientIp(from({ 'x-real-ip': '::ffff:1.2.3.4' }))).toBe('1.2.3.4');
  });
});

describe('fromOurPage', () => {
  const host = { host: 'pithop.com' };
  it('accepts our own page, and tools that send neither header', () => {
    expect(g.fromOurPage(from(host))).toBe(true);
    expect(g.fromOurPage(from({ ...host, origin: 'https://pithop.com', 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(g.fromOurPage(from({ host: 'internal', 'x-forwarded-host': 'pithop.com', origin: 'https://pithop.com' }))).toBe(true);
  });
  it('refuses every other site', () => {
    expect(g.fromOurPage(from({ ...host, 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(g.fromOurPage(from({ ...host, 'sec-fetch-site': 'same-site' }))).toBe(false);
    for (const origin of ['https://evil.test', 'https://pithop.com.evil.test', 'null']) {
      expect(g.fromOurPage(from({ ...host, origin })), origin).toBe(false);
    }
  });
});

describe('allow', () => {
  const ask = (who = 'a', cost = 1) => g.allow({ name: 't', who, limit: 3, windowS: 60, cost });

  it('stops at the limit, per caller', async () => {
    expect([await ask(), await ask(), await ask(), await ask()]).toEqual([true, true, true, false]);
    expect(await ask('b')).toBe(true);
  });

  it('counts what a call costs', async () => {
    expect(await ask('a', 3)).toBe(true);
    expect(await ask('a', 1)).toBe(false);
    expect(await ask('b', 4)).toBe(false);
  });

  it('starts again in the next window', async () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 5; i++) await ask();
      expect(await ask()).toBe(false);
      vi.advanceTimersByTime(61_000);
      expect(await ask()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the shared store when there is one', async () => {
    for (const [k, v] of Object.entries(REDIS_ENV)) vi.stubEnv(k, v);
    const store = redisAnswering();
    answerWith(store.answer);
    expect([await ask(), await ask(), await ask(), await ask()]).toEqual([true, true, true, false]);
    expect(Object.values(store.counters)).toEqual([4]);
  });

  it('still limits when the shared store is down', async () => {
    // The old limiter let everything through here, on a metered AI account.
    for (const [k, v] of Object.entries(REDIS_ENV)) vi.stubEnv(k, v);
    answerWith(() => Promise.reject(new Error('connect ECONNREFUSED')));
    expect([await ask(), await ask(), await ask(), await ask()]).toEqual([true, true, true, false]);
  });
});

describe('readBody', () => {
  it('returns objects, parsed or not, and nothing else', () => {
    expect(g.readBody({ body: { a: 1 } })).toEqual({ a: 1 });
    expect(g.readBody({ body: '{"a":1}' })).toEqual({ a: 1 });
    for (const body of ['{', '', 'null', '[]', '"x"', '1', undefined, null, [], 7, new Uint8Array(3)]) {
      expect(g.readBody({ body }), String(body)).toBeNull();
    }
  });
  it('refuses oversized bodies without parsing them', () => {
    const req = { headers: { 'content-length': '99999' }, get body() { throw new Error('should not be read'); } };
    expect(g.readBody(req, 1000)).toBeNull();
  });
});

describe('latLng', () => {
  it('accepts numbers on Earth only', () => {
    expect(g.latLng({ lat: 90, lng: -180, extra: 1 })).toEqual({ lat: 90, lng: -180 });
    // Number(null) and Number([]) are 0, a real place in the Atlantic.
    for (const v of [null, {}, [], 'x', { lat: null, lng: null }, { lat: [], lng: [] }, { lat: '1', lng: '2' }, { lat: 90.1, lng: 0 }, { lat: 0, lng: 181 }, { lat: NaN, lng: 0 }]) {
      expect(g.latLng(v)).toBeNull();
    }
  });
});

describe('cleanText', () => {
  it('removes characters that hide or reorder text', () => {
    expect(g.cleanText('  A\u0000 b\u202e c\u200b\n\nd\u2028e ', 50)).toBe('A b c d e');
  });
  it('keeps every script, and whole emoji', () => {
    expect(g.cleanText('می\u200cخواهم 東京 Café', 50)).toBe('می\u200cخواهم 東京 Café');
    expect(g.cleanText('👍👍👍', 2)).toBe('👍👍');
  });
  it('is empty for anything but text', () => {
    for (const v of [null, undefined, 5, {}, ['x']]) expect(g.cleanText(v, 9)).toBe('');
  });
});
