// Optional commercial-grade provider (geoapify.com). When the deployment has a
// GEOAPIFY_API_KEY, Geoapify replaces the free public OSM servers — tiles,
// autocomplete, geocoding, routing, roadside POIs and lodging — whose usage
// policies disallow or discourage commercial apps. Without a key the app stays
// on the free stack.
//
// The key is never in this file or anywhere else the browser can see: every
// call goes to our own /api/maps or /api/tile, which add it on the server.

import type { LatLng } from '../lib/geo';
import type { Stop } from '../types';
import { visitMinutes, type CategoryId } from '../lib/categories';
import { describeOsm, parkingFromTags, websiteFromTags } from './overpass';
import type { Vehicle } from '../lib/vehicle';
import type { GeocodeResult } from './geocode';
import type { RouteOptions, RouteResult } from './route';
import type { PlacePick } from '../components/PlaceInput';

// Whether the server has a key, settled when the app was built (vite.config.ts).
// Only that yes or no is compiled in.
export function hasGeoapify(): boolean {
  return __MAPS_PROXY__;
}

export function geoapifyTileLayer(): { url: string; attribution: string } {
  // {r} → '@2x' on high-DPI screens (Leaflet fills it in): crisp retina tiles.
  return {
    url: '/api/tile?z={z}&x={x}&y={y}&r={r}',
    attribution:
      'Powered by <a href="https://www.geoapify.com/">Geoapify</a> | ' +
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  };
}

interface GeoFeature {
  geometry: { type: string; coordinates: any };
  properties: Record<string, any>;
}

type MapsOp = 'suggest' | 'geocode' | 'route' | 'places' | 'lodging';

async function askMaps(
  op: MapsOp,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ features?: GeoFeature[] }> {
  const res = await fetch('/api/maps', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, ...input }),
    signal,
  });
  if (res.status === 429) throw new Error('Too many searches in a short time — please try again in a while');
  if (!res.ok) throw new Error(`Map search failed (HTTP ${res.status})`);
  return res.json();
}

export async function geoapifySuggest(text: string, signal?: AbortSignal): Promise<PlacePick[]> {
  const data = await askMaps('suggest', { text }, signal);
  const picks: PlacePick[] = [];
  for (const f of data.features ?? []) {
    const label = f.properties.formatted;
    const [lng, lat] = f.geometry?.coordinates ?? [f.properties.lon, f.properties.lat];
    if (!label || lat == null || lng == null) continue;
    picks.push({ label, lat, lng });
  }
  return picks;
}

export async function geoapifyGeocode(query: string): Promise<GeocodeResult> {
  const data = await askMaps('geocode', { text: query });
  const f = data.features?.[0];
  if (!f) throw new Error(`Couldn't find "${query}" — try a more specific place name`);
  const [lng, lat] = f.geometry?.coordinates ?? [f.properties.lon, f.properties.lat];
  return { lat, lng, displayName: f.properties.formatted ?? query };
}

function parseGeoapifyRoute(f: GeoFeature): RouteResult {
  // Routing returns a MultiLineString with one line per leg — flatten them.
  const lines: Array<Array<[number, number]>> =
    f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
  const coords: LatLng[] = [];
  for (const line of lines) for (const [lng, lat] of line) coords.push({ lat, lng });
  if (coords.length < 2) throw new Error('No drivable route found between those places');
  // Turn-by-turn instructions for the live drive HUD. Each step's from_index
  // points into its own leg's line, giving the maneuver's coordinate. Steps
  // also carry a toll flag where the road data knows one.
  const steps: RouteResult['steps'] = [];
  let tollSeen = Boolean(f.properties.toll);
  const legs: any[] = f.properties.legs ?? [];
  legs.forEach((leg, i) => {
    if (leg.toll) tollSeen = true;
    for (const s of leg.steps ?? []) {
      if (s.toll) tollSeen = true;
      const text = s.instruction?.text;
      const pt = lines[i]?.[s.from_index];
      if (typeof text === 'string' && text && Array.isArray(pt)) {
        steps.push({ text, lat: pt[1], lng: pt[0] });
      }
    }
  });
  return {
    coords,
    distanceKm: (f.properties.distance ?? 0) / 1000,
    durationMin: (f.properties.time ?? 0) / 60,
    steps,
    tolls: tollSeen ? true : undefined,
  };
}

// Up to three route options: the balanced route, the "short" variant, and —
// whenever tolls aren't already being avoided globally — a dedicated TOLL-FREE
// variant, so the no-tolls choice is always visible without flipping toggles.
// Duplicates (a variant identical to an earlier route) are dropped. If the
// provider rejects the user's avoid options, we retry without and flag it.
export async function geoapifyRoutes(
  points: LatLng[],
  vehicle: Vehicle = 'car',
  opts: RouteOptions = {},
): Promise<RouteResult[]> {
  const userAvoid = [...(opts.avoidTolls ? ['tolls'] : []), ...(opts.avoidHighways ? ['highways'] : [])];
  // The whole ordered waypoint list goes in one request, so a trip with
  // intermediate stops comes back as one route with one leg per hop.
  const request = (avoid: string[], short = false) =>
    askMaps('route', { points: points.map(({ lat, lng }) => ({ lat, lng })), vehicle, avoid, short });

  const fetchSet = (avoid: string[]) =>
    Promise.allSettled([
      request(avoid),
      request(avoid, true),
      // The toll-free option: skipped only when tolls are avoided anyway.
      ...(opts.avoidTolls ? [] : [request([...avoid, 'tolls'])]),
    ]);

  let avoidFailed = false;
  let [main, short, noTolls] = await fetchSet(userAvoid);
  if (main.status === 'rejected' && userAvoid.length) {
    // Avoid options rejected (or unroutable with them) — fall back to standard.
    avoidFailed = true;
    [main, short, noTolls] = await fetchSet([]);
  }
  if (main.status === 'rejected') {
    if (main.reason instanceof Error) throw main.reason;
    throw new Error(
      points.length > 2
        ? 'No route found through all of your stops — try moving or removing one'
        : 'No route found between those places',
    );
  }
  const f = main.value.features?.[0];
  if (!f) {
    throw new Error(
      points.length > 2
        ? 'No route found through all of your stops for this vehicle'
        : 'No route found between those places for this vehicle',
    );
  }
  const routes: RouteResult[] = [parseGeoapifyRoute(f)];
  if (avoidFailed) routes[0].avoidFailed = true;

  const isDup = (alt: RouteResult) =>
    routes.some((r) => Math.abs(alt.distanceKm - r.distanceKm) < 1 && Math.abs(alt.durationMin - r.durationMin) < 2);
  if (short?.status === 'fulfilled') {
    const sf = short.value.features?.[0];
    if (sf) {
      try {
        const alt = parseGeoapifyRoute(sf);
        if (!isDup(alt)) routes.push(alt);
      } catch {
        // unparsable variant — main route is enough
      }
    }
  }
  if (noTolls?.status === 'fulfilled') {
    const nf = noTolls.value.features?.[0];
    if (nf) {
      try {
        const alt = parseGeoapifyRoute(nf);
        alt.noTolls = true;
        alt.tolls = undefined; // computed with avoid=tolls — don't also flag tolls
        if (!isDup(alt)) routes.push(alt);
      } catch {
        // unparsable variant
      }
    }
  }
  return routes;
}

// Somewhere to sleep at the end of a driving day. Queried separately from the
// roadside search because it is only wanted at a handful of points (one per
// overnight) rather than along the whole corridor, and because lodging is the
// one category where a made-up answer would actually strand somebody — so this
// returns real places or nothing at all.
export async function fetchGeoapifyLodging(near: LatLng): Promise<Stop[]> {
  const data = await askMaps('lodging', { point: { lat: near.lat, lng: near.lng } });
  const out: Stop[] = [];
  for (const f of data.features ?? []) {
    const props = f.properties;
    const lat = props.lat ?? f.geometry?.coordinates?.[1];
    const lng = props.lon ?? f.geometry?.coordinates?.[0];
    const name = props.name != null ? String(props.name) : undefined;
    // An unnamed hotel is not something a traveller can go and find.
    if (!name || lat == null || lng == null) continue;
    const raw: Record<string, string> = props.datasource?.raw ?? {};
    out.push({
      id: `lodging/${props.place_id ?? `${lat},${lng}`}`,
      name,
      lat,
      lng,
      category: 'rest',
      kind: 'hotel',
      visitMin: 0,
      source: 'geoapify',
      website: (props.website ? websiteFromTags({ website: String(props.website) }) : undefined) ?? websiteFromTags(raw),
      offRouteKm: 0,
      alongKm: 0,
      detourMin: 0,
    });
  }
  return out;
}

// Exported for tests: see the note on categorizeOsm.
export function categorizeGeoapify(cats: string[]): { category: CategoryId; kind: string } | null {
  const has = (c: string) => cats.some((x) => x === c || x.startsWith(c + '.'));
  if (has('service.vehicle.fuel')) return { category: 'rest', kind: 'fuel' };
  if (has('service.vehicle.charging_station')) return { category: 'rest', kind: 'charging_station' };
  if (cats.some((x) => x.includes('viewpoint'))) return { category: 'views', kind: 'viewpoint' };
  if (has('catering.fast_food')) return { category: 'food', kind: 'fast_food' };
  if (has('catering.ice_cream')) return { category: 'food', kind: 'ice_cream' };
  if (has('catering.cafe')) return { category: 'food', kind: 'cafe' };
  if (has('catering')) return { category: 'food', kind: 'restaurant' };
  // Water and protected land read as nature; the rest of `natural` (peaks,
  // caves, dunes) is scenic, so it lands under viewpoints.
  if (has('natural.water') || has('natural.forest') || has('leisure.park.nature_reserve')) {
    return { category: 'nature', kind: 'nature_reserve' };
  }
  if (has('leisure.park')) return { category: 'nature', kind: 'park' };
  if (has('natural')) return { category: 'views', kind: 'viewpoint' };
  // Ticketed indoor places, checked ahead of the tourism branches below: a
  // museum usually carries tourism.sights (or tourism.attraction) as well, and
  // the generic branch would otherwise flatten it to "attraction" — losing the
  // 90-minute visit estimate, the museum copy and the ticket link. These are
  // read whichever tier succeeded, since Geoapify returns a place's full
  // category list regardless of which categories were requested.
  if (has('entertainment.museum')) return { category: 'museums', kind: 'museum' };
  if (has('entertainment.culture.gallery')) return { category: 'museums', kind: 'gallery' };
  if (has('entertainment.zoo')) return { category: 'fun', kind: 'zoo' };
  if (has('entertainment.aquarium')) return { category: 'fun', kind: 'aquarium' };
  if (has('entertainment.theme_park')) return { category: 'fun', kind: 'theme_park' };
  if (has('tourism.sights')) return { category: 'history', kind: 'historic_site' };
  if (has('tourism')) return { category: 'fun', kind: 'attraction' };
  return null;
}

// Most circles api/maps.ts will search for one trip.
const MAX_CIRCLES = 48;

// Roadside POIs (replaces Overpass). Which categories are searched, and how
// wide each circle is, are settled in api/maps.ts.
export async function fetchGeoapifyRoadside(samples: LatLng[]): Promise<Stop[]> {
  // Every 2nd sample with a wider radius halves the credit cost per search.
  const stride = Math.max(2, Math.ceil(samples.length / MAX_CIRCLES));
  const circles = samples.filter((_, i) => i % stride === 0).map(({ lat, lng }) => ({ lat, lng }));
  const data = await askMaps('places', { points: circles });
  const byId = new Map<string, Stop>();
  for (const f of data.features ?? []) {
    const props = f.properties;
    const id = `gfy/${props.place_id ?? `${props.lat},${props.lon}`}`;
    if (byId.has(id)) continue;
    const cat = categorizeGeoapify(props.categories ?? []);
    if (!cat) continue;
    const lat = props.lat ?? f.geometry?.coordinates?.[1];
    const lng = props.lon ?? f.geometry?.coordinates?.[0];
    if (lat == null || lng == null) continue;
    // Unnamed food places aren't useful stops; rest stops get default names.
    // Coerce to string — rare POIs carry numeric names, which must not crash
    // downstream string handling.
    let name: string | undefined = props.name != null ? String(props.name) : undefined;
    if (!name) {
      if (cat.kind === 'rest_area') name = 'Rest area';
      else if (cat.kind === 'fuel') name = props.brand != null ? String(props.brand) : 'Fuel station';
      else if (cat.kind === 'viewpoint') name = 'Scenic viewpoint';
    }
    if (!name) continue;
    // datasource.raw carries the original OSM tags (cuisine, opening_hours…).
    const raw: Record<string, string> = props.datasource?.raw ?? {};
    byId.set(id, {
      id,
      name,
      lat,
      lng,
      category: cat.category,
      kind: cat.kind,
      visitMin: visitMinutes(cat.kind),
      source: 'geoapify',
      description: describeOsm(raw, cat.kind),
      // Geoapify surfaces a top-level website; fall back to the raw OSM tags.
      website:
        (props.website ? websiteFromTags({ website: String(props.website) }) : undefined) ?? websiteFromTags(raw),
      hours:
        raw.opening_hours != null
          ? String(raw.opening_hours)
          : props.opening_hours != null
            ? String(props.opening_hours)
            : undefined,
      parking: parkingFromTags(raw),
      offRouteKm: 0,
      alongKm: 0,
      detourMin: 0,
    });
  }
  return [...byId.values()];
}
