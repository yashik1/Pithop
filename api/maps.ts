// Maps proxy: autocomplete, geocoding, routing and roadside places.
//
// Geoapify's key used to be compiled into the public JavaScript, where anyone
// could copy it and spend the quota. It now stays here. What the browser may
// ask for is a fixed menu rather than a URL to forward: it never names a
// Geoapify path, category or parameter, so this cannot be turned into a
// general-purpose Geoapify account for somebody else.
//
// Everything is POSTed so that addresses people type stay out of request logs.

import { allow, clientIp, fromOurPage, latLng, readBody } from './_guard.js';

const BASE = 'https://api.geoapify.com';
const TIMEOUT_MS = 10_000;
// One circle over a city takes Geoapify five to ten seconds, and twenty when it
// is busy. vercel.json gives the function 60 s; a rejected tier comes back fast.
const PLACES_TIMEOUT_MS = 45_000;
const MAX_CIRCLES = 48;
/** Keeps a response under Vercel's 4.5 MB ceiling on dense city corridors. */
const MAX_PLACES = 7500;

const MODES: Record<string, string> = { car: 'drive', truck: 'truck', motorcycle: 'motorcycle', bike: 'bicycle' };

// Roadside categories, tried widest first. Geoapify rejects a request outright
// over one unknown category, so a retired name costs a tier rather than all
// coverage. The entertainment.* names have not been checked against a live
// key, which is why the tier below them is the full set without them.
const CORE =
  'catering.restaurant,catering.cafe,catering.fast_food,catering.ice_cream,' +
  'service.vehicle.fuel,service.vehicle.charging_station,' +
  'tourism.attraction,tourism.sights,leisure.park,natural';
const ROADSIDE_TIERS = [
  `${CORE},entertainment.museum,entertainment.zoo,entertainment.aquarium,entertainment.theme_park,entertainment.culture.gallery`,
  CORE,
  'catering.restaurant,catering.cafe,catering.fast_food,catering.ice_cream,service.vehicle.fuel,tourism.attraction',
  'catering',
];
const LODGING = 'accommodation.hotel,accommodation.motel,accommodation.guest_house';

/**
 * The key, server-side. The old VITE_ name is still read so that deploying
 * this needs no coordinated change in the dashboard; nothing in src/ refers to
 * it any more, so it is not compiled into the page under either name.
 */
export function mapsKey(): string {
  return (process.env.GEOAPIFY_API_KEY ?? process.env.VITE_GEOAPIFY_API_KEY ?? '').replace(/\s+/g, '');
}

/**
 * Geoapify can restrict a key to a website, which it checks by these headers.
 * A server sends none, so a restricted key would be refused without them.
 */
export const REFERER = { Referer: 'https://pithop.com/', Origin: 'https://pithop.com' };

class Upstream extends Error {
  constructor(readonly status: number) {
    super('maps upstream');
  }
}

async function call(path: string, params: Record<string, string>, timeoutMs = TIMEOUT_MS): Promise<any[]> {
  const q = new URLSearchParams({ ...params, apiKey: mapsKey() });
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}?${q}`, { headers: REFERER, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    // Never rethrow the original: its message can contain the URL, key and all.
    throw new Upstream(504);
  }
  if (!res.ok) throw new Upstream(res.status);
  const data = await res.json().catch(() => null);
  return Array.isArray(data?.features) ? data.features : [];
}

// --- Trimming -------------------------------------------------------------------
// Only the fields src/api/geoapify.ts reads go back. Besides the size, it means
// nothing Geoapify adds to a response later can reach the page unreviewed.

const RAW_TAGS = [
  'description', 'cuisine', 'toilets', 'picnic_table', 'leisure', 'drinking_water', 'shower', 'shop',
  'outdoor_seating', 'drive_through', 'opening_hours', 'website', 'contact:website', 'url',
  'parking:fee', 'amenity', 'fee',
];

// Five decimals is about a metre, and halves the size of a long route.
const round = (n: number) => Math.round(n * 1e5) / 1e5;

const pick = (from: any, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => from?.[k] != null).map((k) => [k, from[k]]));

function slimAddress(f: any) {
  const p = f?.properties ?? {};
  const [lon, lat] = f?.geometry?.coordinates ?? [p.lon, p.lat];
  return { properties: { ...pick(p, ['formatted']), lat, lon } };
}

function slimPlace(f: any) {
  const p = f?.properties ?? {};
  const raw = pick(p.datasource?.raw, RAW_TAGS);
  return {
    properties: {
      ...pick(p, ['place_id', 'name', 'brand', 'categories', 'website', 'opening_hours']),
      lat: round(p.lat ?? f?.geometry?.coordinates?.[1]),
      lon: round(p.lon ?? f?.geometry?.coordinates?.[0]),
      ...(Object.keys(raw).length ? { datasource: { raw } } : {}),
    },
  };
}

function slimRoute(f: any) {
  const p = f?.properties ?? {};
  const multi = f?.geometry?.type === 'MultiLineString';
  const lines: number[][][] = (multi ? f.geometry.coordinates : [f?.geometry?.coordinates ?? []]) ?? [];
  return {
    geometry: { type: 'MultiLineString', coordinates: lines.map((l) => l.map(([x, y]) => [round(x), round(y)])) },
    properties: {
      ...pick(p, ['distance', 'time', 'toll']),
      legs: (p.legs ?? []).map((leg: any) => ({
        ...pick(leg, ['toll']),
        steps: (leg.steps ?? []).map((s: any) => ({
          ...pick(s, ['from_index', 'toll']),
          instruction: { text: s.instruction?.text },
        })),
      })),
    },
  };
}

// --- Roadside search ----------------------------------------------------------------

type Point = { lat: number; lng: number };

const circle = (p: Point, radiusM: number) => `circle:${p.lng.toFixed(4)},${p.lat.toFixed(4)},${radiusM}`;

async function roadside(points: Point[]) {
  let found: any[][] = [];
  for (const categories of ROADSIDE_TIERS) {
    // All at once: one after another, a long trip would take minutes.
    const results = await Promise.allSettled(
      points.map((p) => call('/v2/places', { categories, filter: circle(p, 16_000), limit: '200' }, PLACES_TIMEOUT_MS)),
    );
    // One failed circle leaves a gap in coverage; it must not lose the rest.
    found = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (found.length) break;
    // Only a rejected category list is worth retrying, with a shorter one.
    const { reason } = results[0] as PromiseRejectedResult;
    if (!(reason instanceof Upstream) || reason.status !== 400) throw reason;
  }
  if (!found.length) throw new Upstream(502);

  const seen = new Map<string, ReturnType<typeof slimPlace>>();
  for (const f of found.flat()) {
    const id = String(f?.properties?.place_id ?? `${f?.properties?.lat},${f?.properties?.lon}`);
    if (!seen.has(id)) seen.set(id, slimPlace(f));
    if (seen.size >= MAX_PLACES) break;
  }
  return [...seen.values()];
}

// --- The menu -----------------------------------------------------------------------

interface Op {
  /** Allowance per address per hour, in `cost` units. */
  perHour: number;
  /** Checked input ready to run, or null when it is not valid. */
  parse(body: Record<string, unknown>): { cost: number; run: () => Promise<any[]> } | null;
}

const text = (v: unknown, min: number, max: number): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= min && s.length <= max ? s : null;
};

function points(v: unknown, min: number, max: number): Point[] | null {
  if (!Array.isArray(v) || v.length < min || v.length > max) return null;
  const out = v.map(latLng);
  return out.every(Boolean) ? (out as Point[]) : null;
}

const OPS: Record<string, Op> = {
  suggest: {
    perHour: 600,
    parse(b) {
      const q = text(b.text, 3, 200);
      if (!q) return null;
      const run = async () => (await call('/v1/geocode/autocomplete', { text: q, limit: '6' })).map(slimAddress);
      return { cost: 1, run };
    },
  },
  geocode: {
    perHour: 200,
    parse(b) {
      const q = text(b.text, 1, 300);
      if (!q) return null;
      const run = async () => (await call('/v1/geocode/search', { text: q, limit: '1' })).map(slimAddress);
      return { cost: 1, run };
    },
  },
  route: {
    perHour: 200,
    parse(b) {
      const pts = points(b.points, 2, 12);
      const mode = typeof b.vehicle === 'string' && Object.hasOwn(MODES, b.vehicle) ? MODES[b.vehicle] : null;
      const avoid = Array.isArray(b.avoid) ? b.avoid : [];
      if (!pts || !mode || !avoid.every((a) => a === 'tolls' || a === 'highways')) return null;
      const run = async () =>
        (
          await call('/v1/routing', {
            waypoints: pts.map((p) => `${p.lat},${p.lng}`).join('|'),
            mode,
            details: 'instruction_details',
            ...(avoid.length ? { avoid: [...new Set(avoid)].join('|') } : {}),
            ...(b.short === true ? { route_type: 'short' } : {}),
          })
        ).map(slimRoute);
      return { cost: 1, run };
    },
  },
  places: {
    // Counted in circles, which is what Geoapify charges for.
    perHour: 800,
    parse(b) {
      const pts = points(b.points, 1, MAX_CIRCLES);
      return pts && { cost: pts.length, run: () => roadside(pts) };
    },
  },
  lodging: {
    perHour: 120,
    parse(b) {
      const p = latLng(b.point);
      if (!p) return null;
      const run = async () =>
        (
          await call('/v2/places', {
            categories: LODGING,
            filter: circle(p, 20_000),
            bias: `proximity:${p.lng.toFixed(4)},${p.lat.toFixed(4)}`,
            limit: '8',
          })
        ).map(slimPlace);
      return { cost: 1, run };
    },
  },
};

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'method_not_allowed' });
    return;
  }
  if (!mapsKey()) {
    res.status(503).json({ error: 'not_configured' });
    return;
  }
  if (!fromOurPage(req)) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }
  const body = readBody(req, 32_000);
  const op = typeof body?.op === 'string' && Object.hasOwn(OPS, body.op) ? OPS[body.op] : null;
  const job = op && op.parse(body!);
  if (!job) {
    res.status(400).json({ error: 'bad_request' });
    return;
  }
  if (!(await allow({ name: `maps:${body!.op}`, who: clientIp(req), limit: op!.perHour, windowS: 3600, cost: job.cost }))) {
    res.setHeader('Retry-After', '3600');
    res.status(429).json({ error: 'rate_limited' });
    return;
  }
  try {
    res.status(200).json({ features: await job.run() });
  } catch (e) {
    const status = e instanceof Upstream ? e.status : 0;
    // The status and nothing else: no address, no coordinates, no URL.
    console.error(`maps ${body!.op} upstream ${status || 'error'}`);
    // 400 means Geoapify understood and declined, e.g. no such route. The app
    // treats that differently from an outage.
    res.status(status === 400 ? 422 : 502).json({ error: status === 400 ? 'no_result' : 'upstream_error' });
  }
}
