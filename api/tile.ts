// Map tiles, fetched from Geoapify here so the key stays off the page.
//
// Tiles barely change, so Vercel's CDN keeps each one for a month and this
// function only runs for a tile nobody in that region has asked for lately.
// The CDN caches by exact URL, which is why anything unexpected in the query
// is refused: "&a=1", "&a=2"... would otherwise each be a fresh, billed fetch.

import { allowHere, clientIp, fromOurPage } from './_guard.js';
import { mapsKey, REFERER } from './maps.js';

const MAX_ZOOM = 20;
const PARAMS = new Set(['z', 'x', 'y', 'r']);

/** The tile's path, or null when no such tile can exist. */
export function tilePath(query: Record<string, unknown>): string | null {
  if (Object.keys(query).some((k) => !PARAMS.has(k))) return null;
  const { z, x, y, r = '' } = query;
  if (r !== '' && r !== '@2x') return null;
  for (const n of [z, x, y]) if (typeof n !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(n)) return null;
  const side = 2 ** Number(z);
  if (Number(z) > MAX_ZOOM || Number(x) >= side || Number(y) >= side) return null;
  return `${z}/${x}/${y}${r}.png`;
}

export default async function handler(req: any, res: any) {
  const refuse = (status: number, error: string) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json({ error });
  };
  if (req.method !== 'GET') return refuse(405, 'method_not_allowed');
  const key = mapsKey();
  if (!key) return refuse(503, 'not_configured');
  if (!fromOurPage(req)) return refuse(403, 'forbidden');
  const path = tilePath(req.query ?? {});
  if (!path) return refuse(400, 'no_such_tile');
  // Counted in memory: a map view is a hundred tiles, and a round trip to the
  // store for each would slow the map and use up the store's own quota.
  if (!allowHere({ name: 'tile', who: clientIp(req), limit: 1500, windowS: 300 })) return refuse(429, 'rate_limited');

  try {
    const got = await fetch(`https://maps.geoapify.com/v1/tile/osm-bright/${path}?apiKey=${key}`, {
      headers: REFERER,
      signal: AbortSignal.timeout(8000),
    });
    if (!got.ok || !String(got.headers.get('content-type')).startsWith('image/')) {
      console.error(`tile upstream ${got.status}`);
      return refuse(502, 'upstream_error');
    }
    const image = Buffer.from(await got.arrayBuffer());
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=604800');
    res.status(200).send(image);
  } catch {
    // Not logged with the error attached: its message can include the URL.
    console.error('tile upstream unreachable');
    refuse(502, 'upstream_error');
  }
}
