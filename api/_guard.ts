// What every endpoint in this folder checks before doing any work: who is
// calling, whether they have called too much, and whether the body is usable.
//
// The leading underscore keeps Vercel from publishing this file as an endpoint.

import { Redis } from '@upstash/redis';

export function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  // The client's default is five retries with backoff, which would hold every
  // request open for seconds while the store is down.
  return new Redis({ url, token, retry: { retries: 1, backoff: () => 100 } });
}

// --- Who is calling ----------------------------------------------------------

/**
 * The caller's address, for rate limiting. x-real-ip is set by Vercel and
 * cannot be forged from outside; failing that, the LAST x-forwarded-for entry,
 * because proxies append the real one while a client can only prepend fakes.
 *
 * IPv6 is cut to its /64. One home connection is handed that whole block, so
 * limiting single addresses would give each visitor 2^64 separate allowances.
 */
export function clientIp(req: any): string {
  const real = String(req.headers?.['x-real-ip'] ?? '').trim();
  const fwd = String(req.headers?.['x-forwarded-for'] ?? '');
  const ip = real || fwd.split(',').pop()?.trim() || 'unknown';
  if (!ip.includes(':')) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = ip.includes('::') ? Array(Math.max(0, 8 - left.length - right.length)).fill('0') : [];
  return `${[...left, ...gap, ...right].slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/**
 * False when another website's page is making the call. Browsers send these
 * headers themselves and a page cannot change them, so this stops other sites
 * from spending Pithop's quotas through their visitors. It is not a defence
 * against scripts, which can send anything — the rate limits are.
 */
export function fromOurPage(req: any): boolean {
  const site = req.headers?.['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers?.origin;
  if (!origin) return true;
  try {
    return new URL(String(origin)).host === String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
  } catch {
    return false; // "null" — a sandboxed frame or a file
  }
}

// --- How often -----------------------------------------------------------------

const memory = new Map<string, { until: number; n: number }>();

function allowLocal(key: string, limit: number, windowS: number, cost: number): boolean {
  const now = Date.now();
  const cur = memory.get(key);
  if (!cur || cur.until <= now) {
    // Bounded, so a flood of distinct addresses cannot exhaust the instance.
    if (memory.size >= 10_000) for (const [k, v] of memory) if (v.until <= now) memory.delete(k);
    if (memory.size >= 10_000) memory.clear();
    memory.set(key, { until: now + windowS * 1000, n: cost });
    return cost <= limit;
  }
  cur.n += cost;
  return cur.n <= limit;
}

export interface Limit {
  name: string;
  /** Who is being counted: an address, an account, or 'all'. */
  who: string;
  limit: number;
  windowS: number;
  /** How much this call uses. Defaults to 1. */
  cost?: number;
}

/**
 * Count this call and say whether it is within the limit.
 *
 * Counted in Redis, where every instance sees the same number. When Redis is
 * missing or down it counts in this instance's memory instead. That is weaker,
 * since there are several instances, but it is never unlimited: an outage in
 * the counter must not become an open tap on a metered API.
 */
export async function allow({ name, who, limit, windowS, cost = 1 }: Limit): Promise<boolean> {
  const key = `rl:${name}:${who}:${Math.floor(Date.now() / 1000 / windowS)}`;
  const redis = getRedis();
  if (redis) {
    try {
      // One transaction: a separate EXPIRE that failed would leave a counter
      // that never resets, locking that caller out for good.
      const [n] = await redis.multi().incrby(key, cost).expire(key, windowS).exec<[number, number]>();
      return n <= limit;
    } catch {
      console.error('rate limit store unavailable, counting locally');
    }
  }
  return allowLocal(key, limit, windowS, cost);
}

/** Limits held in this instance only, for calls too frequent to count in Redis. */
export function allowHere(l: Limit): boolean {
  return allowLocal(`here:${l.name}:${l.who}`, l.limit, l.windowS, l.cost ?? 1);
}

// --- What they sent --------------------------------------------------------------

/**
 * The request body as a plain object, or null for anything else: malformed
 * JSON, an array, a bare value, or something oversized. Vercel parses lazily,
 * so merely reading req.body can throw.
 */
export function readBody(req: any, maxBytes = 64_000): Record<string, unknown> | null {
  if (Number(req.headers?.['content-length'] ?? 0) > maxBytes) return null;
  try {
    const raw = req.body;
    const body = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!body || typeof body !== 'object' || Array.isArray(body) || body instanceof Uint8Array) return null;
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A finite coordinate pair on Earth, or null. Strings and nulls do not count. */
export function latLng(v: unknown): { lat: number; lng: number } | null {
  const p = v as { lat?: unknown; lng?: unknown } | null;
  if (!p || typeof p !== 'object' || typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
  return Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? { lat: p.lat, lng: p.lng } : null;
}

// Control characters, and the ones that reorder or hide text: with a
// right-to-left override in it, a name can display as something it is not.
// Built from ASCII sources because U+2028 inside a regex literal is a line
// break. Zero-width joiners stay — Persian, Hindi and many emoji need them.
const HOSTILE = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b\\u200e\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g');

/** Text typed by a person, made safe to store and show to somebody else. */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // Cut by code point, so an emoji is never split in half.
  return [...v.slice(0, max * 4).replace(HOSTILE, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();
}
