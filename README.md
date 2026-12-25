# 🛣️ Pithop — fun stops on long drives

Enter where you're driving from and to. Pithop maps your route and finds
viewpoints, quirky attractions, nature, history, museums, food and rest stops
along a corridor around it — each with an **estimated visit time** and an
**estimated detour** off your route. Filter by category, max detour, and how
much time you're willing to spend, then build a stop list that shows the total
added time for your trip.

Tap any stop to expand it: you get a photo, a short intro pulled from the
Wikipedia article, and a **"what you can do here"** hint (e.g. parks → walk a
trail or picnic; viewpoints → quick photo stop) plus Wikipedia / Google Maps
links. Roadside stops show extra detail from their OpenStreetMap tags —
cuisine and opening hours for food, restrooms/picnic tables for rest areas.

## Run it

```bash
npm install
npm run dev     # http://localhost:5173
```

No API keys required.

## How it works

The app runs in one of two modes, switched by a single env var:

- **Hobby mode (no key):** free public OSM services. Fine for personal use;
  their usage policies disallow or discourage commercial apps.
- **Commercial mode (`GEOAPIFY_API_KEY` set):** [Geoapify](https://www.geoapify.com/)
  replaces every public server. Open-data based, commercial use allowed with
  attribution, generous free tier (~3,000 credits/day).

| Concern | Hobby mode (no key) | With Geoapify key |
| --- | --- | --- |
| Autocomplete | [Photon](https://photon.komoot.io/) (OSM) | Geoapify Autocomplete |
| Geocoding fallback | [Nominatim](https://nominatim.org/) (~1 req/s) | Geoapify Geocoding |
| Driving route | [OSRM demo server](https://project-osrm.org/) (no SLA) | Geoapify Routing |
| Landmarks & attractions | Wikipedia GeoSearch API | Wikipedia (always — CC BY-SA, attributed) |
| Food, viewpoints, rest stops | [Overpass API](https://overpass-api.de/) (often busy) | Geoapify Places |
| Map tiles | OpenStreetMap servers + Leaflet | Geoapify tiles, OSM as fallback |
| Per-stop navigation | Google Maps deep links (plain URLs, no API — allowed) | same |

Pipeline: geocode both endpoints → fetch route geometry from OSRM → sample the
route into evenly spaced points (~12 km apart, capped at ~80) → query both
place sources in parallel with a 10 km disc around each sample point →
project every POI onto the route to get *distance off route* and *distance
along route* → estimate detour minutes and visit minutes → filter/sort
client-side.

**Graceful degradation:** Wikipedia results render as soon as they arrive
(typically 2–5 s); Overpass roadside stops merge in later. If either source is
down or rate-limited, the app shows what it has plus a notice — it never
blocks on the slow source. (The public Overpass servers time out on
corridor-scale queries routinely; this is why they're the secondary source,
scoped to only the categories Wikipedia is weak at.)

Wikipedia pages are categorized by keyword rules on their short descriptions
(cities/counties/highways etc. are filtered out). Visit-time estimates are a
per-kind heuristic table in `src/lib/categories.ts` (viewpoint ≈ 15 min,
museum ≈ 90 min, theme park ≈ 4 h, …).

## Pre-trip and in-car

- **Pre-trip planning:** search a route on desktop, filter, build a stop list,
  see total added time.
- **In-car (PWA):** the app is installable (Add to Home Screen). On the road:
  tap 📍 to use your current location as the origin, and enable
  **"only stops ahead of me (next 80 km)"** to filter the list/map to what's
  coming up. Mobile layout puts the map on top and the list below.
- **Saved trips:** 💾 on the route summary stores a trip (route, stops and
  plan) in an on-device library — reopen or delete them from the start
  screen. Once saved (or loaded), plan edits live-sync to the library entry;
  a fresh search starts a new, unsaved trip.
- **Works offline:** the last searched trip (route, stops and your chosen
  plan) is saved on the device, and map tiles/photos you've viewed are cached.
  Lose signal in the middle of nowhere and reopen the app — your trip, plan
  and "stops ahead of me" (GPS needs no internet) all still work.

## Going commercial: the Geoapify key

The free public OSM servers ([tile usage policy](https://operations.osmfoundation.org/policies/tiles/),
[Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/))
warn commercial apps that access can be cut off at any time, and the earlier
Google Places/Routes integration was removed because Google's terms prohibit
displaying its data on a non-Google (Leaflet) map. Geoapify solves both:
open-data, commercial use allowed, one key for everything.

1. Create a free account at [geoapify.com](https://www.geoapify.com/) and make
   a project → API key.
2. Set it as `GEOAPIFY_API_KEY` in Vercel (Project → Settings → Environment
   Variables) and redeploy. No key = hobby mode, automatically.

The key stays on the server: the browser calls `/api/maps` and `/api/tile`, and
those add it. **Do not name it `VITE_…`** — Vite copies any `VITE_` variable the
code mentions into the public JavaScript. (The old name `VITE_GEOAPIFY_API_KEY`
is still read, on the server only, so existing deployments keep working.) Whether
a key exists is settled at build time, so adding or removing one needs a redeploy.
Plain `npm run dev` serves no `/api`, so it runs in hobby mode.

## Community places (optional backend)

Travellers can share unlisted spots — a swimming hole, a local viewpoint —
with **every user**: tap **📍 Add a place** on the map, drop a pin, name it,
pick a category and add a note. Shared places appear automatically on any
route passing within ~12 km, for everyone, and ride along in saved trips
(so they work offline once found). Moderation is report-based: places
reported by 3 users are hidden; submissions are rate-limited per account, or
per IP address where sign-in is off.

Setup: Vercel → **Marketplace → Upstash for Redis** (free tier) → attach to
the project → redeploy. The two env vars are injected automatically
(`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`; the `KV_*` names also
work). Without them the endpoint answers 503 and the app hides the feature.

### Require sign-in to add a place (optional)

To make submissions accountable, gate **adding** a place behind an account
(browsing stays open; reporting needs one too, since a few reports hide a place). Auth is handled by [Supabase](https://supabase.com/)
(free tier) — Google and email/password:

1. Create a Supabase project → **Authentication → Providers**: enable **Email**,
   and **Google** (create a Google OAuth client, paste its id/secret, and add
   Supabase's callback URL to the Google client's authorized redirect URIs).
2. Set these env vars in Vercel and redeploy:
   - `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (client — the project URL +
     anon/public key)
   - `SUPABASE_URL` / `SUPABASE_ANON_KEY` (server — same values; used to verify
     the signed-in user)
3. Add your deployed origin under **Authentication → URL Configuration** (Site
   URL + redirect URLs) so the Google redirect returns to your app.

Submissions are then credited to the contributor's first name + last initial
("Added by Jane D."). Without these env vars, adding stays anonymous (only the
IP rate limit applies), so dev and forks keep working.

## Saved trips across devices (optional)

Signed-in travellers can have their saved trips follow them between devices.
Without this, trips still save — they just stay in the browser's local storage
on one device, exactly as before. Nothing about anonymous use changes.

1. Run [`supabase/migrations/001_trips.sql`](supabase/migrations/001_trips.sql)
   once in the Supabase dashboard → **SQL Editor → New query**. It creates a
   `trips` table and its Row Level Security policies. The statements are all
   guarded, so re-running it is safe. *(Already applied to the `Side-quest`
   project.)*
2. Then run [`002_lockdown.sql`](supabase/migrations/002_lockdown.sql) the same
   way. It takes away every privilege the app does not use and caps how much one
   account can store. It ends with queries that show whether it worked, and
   whether any other table in the project is exposed.
3. That is the whole setup — it reuses the `VITE_SUPABASE_*` values already
   configured for sign-in. The migration must be applied to **the same Supabase
   project** `VITE_SUPABASE_URL` points at, or sync will silently do nothing.

Row Level Security is the point of doing this in Supabase rather than in a
plain Postgres box: the **database** enforces that a traveller can only ever
read their own trips, so a mistake in application code cannot leak somebody
else's data.

Local storage stays the source of truth the app reads from — that is what keeps
a trip openable offline — and the server copy is a mirror that is folded in on
sign-in, newest version winning.

## Weather along the route (optional)

Forecasts for the destination and for stops along the way, from
[MET Norway](https://api.met.no/). Free for commercial use, no account, no
API key — but it does require one server-side env var:

| Env var | What to put in it |
| --- | --- |
| `WEATHER_UA` | A `User-Agent` string identifying this deployment, e.g. `Pithop/1.0 (https://pithop.com)` |

**This is not a key you obtain from anywhere — you write it.** MET's terms
require every caller to identify itself and give a way to be contacted, and
they block requests that arrive with no `User-Agent` or with a generic library
default. The value is sent verbatim as the `User-Agent` header on every
forecast request, so it should name the application and point at a URL or
mailbox the operator actually reads. A domain you control is the usual choice;
prefer a role address like `contact@yourdomain` over a personal one, since it
is sent to a third party on every request.

A fork **must** change this rather than reuse Pithop's — sending someone
else's contact details is impersonation, which is why the proxy refuses to
start without the variable instead of guessing a default.

Without it, `GET /api/weather` returns 503 and the app hides weather entirely,
the same way it hides the other optional features. Note that this is a
server-side variable with no `VITE_` prefix: a browser cannot set its own
`User-Agent`, which is the main reason forecasts go through
`api/weather.ts` rather than being fetched from the page.

Forecasts are cached on a fixed ~25 km global grid, so travellers passing the
same stretch of road share cache entries. [Upstash Redis](https://upstash.com/)
makes that cache shared and persistent via the same optional
`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` pair used elsewhere;
without them it falls back to a per-instance cache, which still works.

## Trip assistant (optional)

A chat panel that answers questions about the trip on screen and proposes
tappable changes. Set one server-side env var and redeploy:

| Env var | Where to get it |
| --- | --- |
| `GROQ_API_KEY` | [console.groq.com](https://console.groq.com/keys) |

Without it the panel does not render at all — `GET /api/assistant` reports
`configured: false` and the app hides the feature, rather than showing a chat
box that cannot answer. The name has no `VITE_` prefix on purpose: `VITE_*`
values are inlined into the public bundle at build time, so an API key must
never be one.

Two properties are worth knowing before turning it on:

- **It cannot invent places.** The model is given the stops Pithop already
  found and may only talk about those, by the ids it was given. Suggestions it
  makes are Pithop's own scoring and planner, explained — not a second opinion
  from the model's training data.
- **It cannot act on its own.** Every proposal renders as a button, nothing
  changes until the traveller taps one, and each applied change can be undone.
  Proposals are re-validated in the browser against the live trip state, so a
  stale or invented one is dropped rather than applied.

The model never receives coordinates, the live GPS position, an account, or any
other saved trip — only stop names, categories, distances along the route and
clock times. See `buildContext()` in `src/lib/assistant.ts` for exactly what
crosses the boundary, and `public/privacy.html` for the traveller-facing
version. Questions and answers are not logged or stored.

Rate limiting is per IP and uses the same optional Upstash Redis credentials as
community places; without them it falls back to a per-instance counter, which
is a brake rather than a gate. A second limit covers everybody together for the
day (`ASKS_PER_DAY_TOTAL` in `api/assistant.ts`), which is what bounds the bill.

## Affiliate links (optional)

Monetization is env-driven and off by default — each button appears only when
its partner ID is configured, and a disclosure line shows in the footer
whenever any partner is active:

| Env var | Partner | Where it shows |
| --- | --- | --- |
| `VITE_VIATOR_PID` | [Viator partner program](https://partner.viator.com/) (`pid`, e.g. `P00123456`) | "🎟️ Book tickets" on attraction/museum/zoo/theme-park stops |
| `VITE_GYG_PARTNER_ID` | [GetYourGuide partners](https://partner.getyourguide.com/) — used if no Viator pid | same |
| `VITE_BOOKING_AID` | [Booking.com affiliate program](https://www.booking.com/affiliate-program/v2/index.html) (`aid` number) | "🏨 Hotels in {destination}" on the route summary |
| `VITE_UPSIDE_REF_URL` | [Upside](https://www.getupside.com/) personal referral link (`https://upside.app.link/…`) | "⛽ Gas cash back" on rest stops |

All affiliate anchors carry `rel="sponsored"`, and `public/privacy.html`
contains the full disclosure.

## Deploying (Vercel)

1. [vercel.com/new](https://vercel.com/new) → Import the GitHub repo
   (`yashik1/Side-quest`). Framework preset: **Vite** (auto-detected). Deploy.
2. Add the `GEOAPIFY_API_KEY` env var (optional — see above) and redeploy.

## Publishing to the app stores

Pithop is an installable PWA, so both stores are reached by *wrapping* the
deployed site — no separate native codebase. The manifest ships PNG icons
(192/512 + maskable), screenshots and the store metadata fields, so
[PWABuilder](https://www.pwabuilder.com) can package it as-is.

**Google Play (Trusted Web Activity):**

1. Create a Play Console account ($25 one-time), then an app with package
   name `com.pithop.app`.
2. On [pwabuilder.com](https://www.pwabuilder.com), enter the production URL
   and download the Android package (`.aab`).
3. Digital Asset Links are already configured in
   `public/.well-known/assetlinks.json`, which is what removes the browser
   bar and lets the app open `pithop.com` links directly. It carries the
   fingerprints Play Console generates under **Test and release → App
   integrity → Deep links**; take them from there rather than copying one by
   hand, since Play lists every key that matters — the app signing key and
   the upload key are different certificates and using the wrong one fails
   verification with no error beyond a line in the console. A test guards
   the file, because it once shipped with its placeholder still in it and
   nothing anywhere complained. Changing it means a redeploy, and per Play's
   own notice, a new app version before installed users see the fix.
4. Upload the `.aab`, complete the listing (privacy policy:
   `https://pithop.com/privacy.html`), and submit.

**Apple App Store:** needs the $99/yr developer program and a Mac to build
the PWABuilder iOS package. Apple may push back on thin web wrappers
(guideline 4.2); iPhone users can always install via Safari →
**Add to Home Screen** without the store.

## Privacy

No ad trackers and no cross-site tracking. Trips are stored in the browser's
local storage; an account (Google or email) is needed only to share a
community place; usage stats are cookieless aggregate counts (Vercel Web
Analytics). See `public/privacy.html` (linked in the app footer) for the full
policy, data-source attribution and affiliate disclosure.

## Security

- **Secrets live in Vercel's environment variables, never in the repo or the
  page.** The build fails if the value of any variable named like a key, token,
  secret or password turns up in its output. Supabase's anon key is the
  exception: it is made to be public, and row level security guards the data.
- **Every endpoint in `api/` goes through `api/_guard.ts`** for rate limits, body
  parsing and refusing other websites. Limits are shared through Redis, and are
  counted per instance when Redis is missing or down rather than switched off.
- **Who can read what is decided in Postgres**, by the policies in
  `supabase/migrations/`. After changing them, run the checks against a
  throwaway database (never the real one):
  `psql -d pithop_test -v ON_ERROR_STOP=1 -f tests/db/policies.sql`
- **There are no admin pages or routes.** Administration happens in the Vercel,
  Supabase and Upstash dashboards, so protect those logins with two-factor.
- `tests/api/` attacks the endpoints with malformed, oversized, forged and
  repeated requests; it runs with the rest of `npm test`.

## Further production hardening

- Cache corridor queries server-side (Vercel KV / Upstash) to cut API costs.
- Live position tracking (`watchPosition`) and re-routing for in-car mode.
