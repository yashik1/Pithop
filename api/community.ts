// Community places — traveller-submitted stops shared with every user.
// Storage is Upstash Redis (Vercel Marketplace, free tier): one hash of
// stops, one hash of report counters, and per-IP rate-limit counters.
// A single HGETALL per search keeps the command budget tiny; if the dataset
// ever outgrows that (thousands of places), switch to Redis GEO commands.
//
// Without the Redis env vars the handler answers 503 and the client hides
// the whole feature, so forks and local dev keep working.

import { allow, cleanText, clientIp, fromOurPage, getRedis, latLng, readBody } from './_guard.js';

const STOPS_KEY = 'community:stops';
const REPORTS_KEY = 'community:reports';
const HIDE_AT_REPORTS = 3;
const MAX_POINTS = 60;
const RADIUS_KM = 12;
const MAX_RESULTS = 500;
const DAILY_SUBMISSIONS = 10;
const DAILY_REPORTS = 20;
const SEARCHES_PER_MINUTE = 60;
/** Attempts to post, per address: checked before anything is looked up. */
const POSTS_PER_HOUR = 60;
const CATEGORIES = ['fun', 'views', 'nature', 'history', 'museums', 'food', 'rest'];
const VISIT_OPTIONS = [15, 30, 60, 120];
const PARKING_OPTIONS = ['free', 'paid', 'none'];

interface CommunityRecord {
  name: string;
  note: string;
  category: string;
  visitMin: number;
  parking?: string;
  lat: number;
  lng: number;
  createdAt: number;
  // Contributor attribution + moderation id (uid never sent to clients).
  by?: string;
  uid?: string;
}

// "Jane D.", from the name on the account, for public attribution. Without a
// full name it is just 'Traveller', and never anything taken from the email
// address: everybody on that road can read this.
function attribution(user: any): string {
  const parts = cleanText(user?.user_metadata?.full_name ?? user?.user_metadata?.name, 80).split(' ');
  const initial = [...(parts.length > 1 ? parts[parts.length - 1] : '')][0];
  return initial ? `${cleanText(parts[0], 30)} ${initial.toUpperCase()}.` : 'Traveller';
}

// The same project the app signs in to. The browser's copies of these are read
// as a fallback, because "sign-in required" must not quietly turn into "open to
// anybody" when only one pair is set.
const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\s+/g, '');
const SUPABASE_KEY = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').replace(/\s+/g, '');
const AUTH_ENABLED = Boolean(SUPABASE_URL && SUPABASE_KEY);

// Verify a Supabase access token by asking Supabase who it belongs to. Returns
// null on any failure. No server SDK needed — one authenticated GET.
async function verifyUser(authHeader: unknown): Promise<{ uid: string; by: string } | null> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(String(authHeader ?? ''))?.[1];
  if (!token || token.length > 8000) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_KEY },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const user = await res.json();
    // Anonymous sign-ins cost nothing to make, so they are no account at all
    // for the limits below. They are off; this is for the day they are not.
    if (typeof user?.id !== 'string' || !user.id || user.is_anonymous) return null;
    return { uid: user.id, by: attribution(user) };
  } catch {
    return null;
  }
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}

function parseRecord(val: unknown): CommunityRecord | null {
  try {
    const r = (typeof val === 'string' ? JSON.parse(val) : val) as CommunityRecord;
    return r && typeof r.name === 'string' && Number.isFinite(r.lat) && Number.isFinite(r.lng) ? r : null;
  } catch {
    return null;
  }
}

/** A stop as everybody may see it: without the contributor's account id. */
function publicStop(id: string, rec: CommunityRecord): Omit<CommunityRecord, 'uid'> & { id: string } {
  const { uid: _uid, ...pub } = rec;
  // Older records were credited with the start of the contributor's email
  // address when the account had no name. Only "Jane D." is ever shown.
  return { id, ...pub, by: pub.by && (/^\S+ \S+\.$/.test(pub.by) ? pub.by : 'Traveller') };
}

export default async function handler(req: any, res: any) {
  try {
    await handle(req, res);
  } catch {
    // The store being down is the one thing expected to land here. Its own
    // message names the database, which is nobody else's business.
    console.error('community store unavailable');
    res.status(502).json({ error: 'Traveller places are unavailable right now — please try again later' });
  }
}

async function handle(req: any, res: any) {
  const redis = getRedis();
  if (!redis) {
    res.status(503).json({ error: 'community database not configured' });
    return;
  }

  if (req.method === 'GET') {
    const pointsRaw = String(req.query?.points ?? '');
    if (!pointsRaw) {
      // Availability probe.
      res.status(200).json({ ok: true });
      return;
    }
    const points = pointsRaw
      .slice(0, 4000)
      .split('|')
      .slice(0, MAX_POINTS)
      .map((s: string) => s.split(',').map(Number))
      .filter(([lat, lng]: number[]) => latLng({ lat, lng }));
    if (!points.length) {
      res.status(400).json({ error: 'points must be lat,lng pairs separated by |' });
      return;
    }
    // Each search reads the whole collection.
    if (!(await allow({ name: 'cs-get', who: clientIp(req), limit: SEARCHES_PER_MINUTE, windowS: 60 }))) {
      res.status(429).json({ error: 'Too many searches — try again in a minute' });
      return;
    }
    const [stops, reports] = await Promise.all([
      redis.hgetall<Record<string, unknown>>(STOPS_KEY),
      redis.hgetall<Record<string, number>>(REPORTS_KEY),
    ]);
    const out: Array<Omit<CommunityRecord, 'uid'> & { id: string }> = [];
    for (const [id, val] of Object.entries(stops ?? {})) {
      if (Number(reports?.[id] ?? 0) >= HIDE_AT_REPORTS) continue;
      const rec = parseRecord(val);
      if (!rec) continue;
      if (points.some(([lat, lng]: number[]) => haversineKm(lat, lng, rec.lat, rec.lng) <= RADIUS_KM)) {
        out.push(publicStop(id, rec));
        if (out.length >= MAX_RESULTS) break;
      }
    }
    res.status(200).json({ stops: out });
    return;
  }

  if (req.method === 'POST') {
    if (!fromOurPage(req)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    if (!(await allow({ name: 'cs-post', who: clientIp(req), limit: POSTS_PER_HOUR, windowS: 3600 }))) {
      res.status(429).json({ error: 'Too many requests — try again in an hour' });
      return;
    }
    const body = readBody(req, 8000);
    if (!body) {
      res.status(400).json({ error: 'body must be a JSON object' });
      return;
    }

    if (body.action === 'report') {
      const id = String(body.id ?? '');
      if (!/^cs_[a-z0-9]{1,40}$/.test(id)) {
        res.status(400).json({ error: 'bad id' });
        return;
      }
      // Reporting is moderation power (a few reports hide a place for every
      // user), so it gets the same identity bar as submitting: a signed-in
      // account when auth is configured. Each identity counts once per place,
      // and a daily cap stops mass-hiding runs and unbounded counter growth.
      let reporter: string;
      if (AUTH_ENABLED) {
        const account = await verifyUser(req.headers?.authorization);
        if (!account) {
          res.status(401).json({ error: 'Please sign in to report a place' });
          return;
        }
        reporter = `u:${account.uid}`;
      } else {
        reporter = `ip:${clientIp(req)}`; // best-effort in anonymous deployments
      }
      // Only real places — otherwise report spam could mint unbounded keys.
      if (!(await redis.hexists(STOPS_KEY, id))) {
        res.status(404).json({ error: 'unknown place' });
        return;
      }
      if (!(await allow({ name: 'cs-report', who: reporter, limit: DAILY_REPORTS, windowS: 86_400 }))) {
        res.status(429).json({ error: 'Daily report limit reached — try again tomorrow' });
        return;
      }
      // Sets dedup by identity: the counter moves only on a first-time report.
      const added = await redis.sadd(`community:repby:${id}`, reporter);
      if (Number(added) === 1) await redis.hincrby(REPORTS_KEY, id, 1);
      res.status(200).json({ ok: true });
      return;
    }

    if (body.action !== 'submit') {
      res.status(400).json({ error: 'action must be submit or report' });
      return;
    }
    const name = cleanText(body.name, 60);
    const note = cleanText(body.note, 200);
    const category = body.category as string;
    const visitMin = body.visitMin as number;
    const at = latLng(body);
    if (!name) {
      res.status(400).json({ error: 'name is required' });
      return;
    }
    if (!CATEGORIES.includes(category)) {
      res.status(400).json({ error: 'unknown category' });
      return;
    }
    if (!VISIT_OPTIONS.includes(visitMin)) {
      res.status(400).json({ error: 'visitMin must be one of 15, 30, 60, 120' });
      return;
    }
    if (!at) {
      res.status(400).json({ error: 'coordinates out of range' });
      return;
    }
    const parking = PARKING_OPTIONS.find((p) => p === body.parking);

    // When auth is configured, adding requires a valid signed-in account.
    let account: { uid: string; by: string } | null = null;
    if (AUTH_ENABLED) {
      account = await verifyUser(req.headers?.authorization);
      if (!account) {
        res.status(401).json({ error: 'Please sign in to add a place' });
        return;
      }
    }

    // Rate-limit per account when signed in, else per IP.
    const who = account ? `u:${account.uid}` : `ip:${clientIp(req)}`;
    if (!(await allow({ name: 'cs-add', who, limit: DAILY_SUBMISSIONS, windowS: 86_400 }))) {
      res.status(429).json({ error: 'Daily sharing limit reached — try again tomorrow' });
      return;
    }

    const id = `cs_${crypto.randomUUID().replace(/-/g, '')}`;
    const record: CommunityRecord = {
      name,
      note,
      category,
      visitMin,
      parking,
      ...at,
      createdAt: Date.now(),
      by: account?.by,
      uid: account?.uid,
    };
    await redis.hset(STOPS_KEY, { [id]: JSON.stringify(record) });
    res.status(200).json({ stop: publicStop(id, record) });
    return;
  }

  res.status(405).json({ error: 'GET or POST only' });
}
