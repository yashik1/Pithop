// Keeps the places that know about a route guide in step: the list the app
// renders, the files on disk, sitemap.xml, index.html and the /guides/ hub.
// Any one of them drifting is silent — a guide that exists but is unreachable,
// or a link to a page that is not there — so it is checked rather than
// remembered.
//
// The per-page assertions further down matter more than they look. The pages
// share a generated shell, and a wrong canonical or a missing call to action
// copied across ten files is both easy to do and invisible in review.

import { describe, expect, it } from 'vitest';
import { GUIDES_INDEX, ROUTE_GUIDES, guidesByRegion, guidesNear } from '../guides';
import sitemap from '../../../public/sitemap.xml?raw';
import indexHtml from '../../../index.html?raw';

const files = import.meta.glob('../../../public/guides/*.html', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const served = (p: string) => p.replace('../../../public', '');

/** The hub is a guide index, not a route guide; it is checked separately. */
const HUB_FILE = '/guides/index.html';

const onDisk = Object.keys(files).map(served).filter((p) => p !== HUB_FILE);
const hubHtml = files[Object.keys(files).find((p) => served(p) === HUB_FILE)!];

const sitemapPaths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) =>
  m[1].replace('https://pithop.com', ''),
);

describe('route guides', () => {
  it('links only to guides that exist', () => {
    for (const g of ROUTE_GUIDES) {
      expect(onDisk, `${g.href} is linked but no such file exists`).toContain(g.href);
    }
  });

  // The failure that prompted this list: guides shipped, were indexed, and no
  // visitor could reach them.
  it('leaves no guide unreachable from the app', () => {
    for (const path of onDisk) {
      expect(
        ROUTE_GUIDES.map((g) => g.href),
        `${path} exists but nothing in the app links to it`,
      ).toContain(path);
    }
  });

  it('offers every guide to search engines too', () => {
    for (const g of ROUTE_GUIDES) {
      expect(sitemapPaths, `${g.href} is missing from sitemap.xml`).toContain(g.href);
    }
  });

  // index.html is what a crawler reads before running any JavaScript, so the
  // guides have to be linked there as well as in the app.
  it('keeps the crawler-facing links in index.html', () => {
    for (const g of ROUTE_GUIDES) {
      expect(indexHtml, `${g.href} is not linked from index.html`).toContain(`href="${g.href}"`);
    }
  });

  it('gives each guide a distinct label, blurb and region', () => {
    const labels = ROUTE_GUIDES.map((g) => g.label);
    expect(new Set(labels).size).toBe(labels.length);
    const hrefs = ROUTE_GUIDES.map((g) => g.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const g of ROUTE_GUIDES) {
      expect(g.blurb.trim().length, `${g.label} needs a blurb`).toBeGreaterThan(10);
      expect(g.region.trim().length, `${g.label} needs a region`).toBeGreaterThan(1);
    }
  });

  it('groups every guide exactly once', () => {
    const grouped = guidesByRegion().flatMap((r) => r.guides);
    expect(grouped).toHaveLength(ROUTE_GUIDES.length);
    expect(new Set(guidesByRegion().map((r) => r.region)).size).toBe(guidesByRegion().length);
  });
});

describe('the guides hub', () => {
  it('exists and is offered to search engines', () => {
    expect(hubHtml, 'public/guides/index.html is missing').toBeTruthy();
    expect(sitemapPaths).toContain(GUIDES_INDEX);
  });

  // A hub that misses a guide quietly strands it at crawl depth 2, which is
  // the whole problem the hub was added to solve.
  it('links to every guide', () => {
    for (const g of ROUTE_GUIDES) {
      expect(hubHtml, `${g.href} is missing from the hub`).toContain(`href="${g.href}"`);
    }
  });

  it('is reachable from the app and from index.html', () => {
    expect(indexHtml).toContain(`href="${GUIDES_INDEX}"`);
  });

  it('sends readers to the planner', () => {
    expect(hubHtml).toContain('href="/"');
  });
});

describe('each guide page', () => {
  const pages = Object.entries(files)
    .map(([p, html]) => [served(p), html] as const)
    .filter(([p]) => p !== HUB_FILE);

  it('declares a canonical URL matching its own path', () => {
    for (const [path, html] of pages) {
      expect(html, `${path} has a wrong or missing canonical`).toContain(
        `<link rel="canonical" href="https://pithop.com${path}">`,
      );
    }
  });

  // The point of a guide is to get the reader into the planner with the route
  // already filled in. A page without that link is a dead end, and these are
  // generated, so one missing is one of ten looking identical.
  it('opens the planner with the trip prefilled', () => {
    for (const [path, html] of pages) {
      expect(html, `${path} has no /#trip= deep link`).toMatch(/href="\/#trip=[A-Za-z0-9+/=]+"/);
    }
  });

  it('can be found again from the hub and the home page', () => {
    for (const [path, html] of pages) {
      expect(html, `${path} does not link back to the hub`).toContain(`href="${GUIDES_INDEX}"`);
      expect(html, `${path} does not link home`).toContain('href="/"');
    }
  });

  it('is indexable and carries a description', () => {
    for (const [path, html] of pages) {
      expect(html, `${path} is not indexable`).toContain('content="index,follow');
      expect(html, `${path} has no meta description`).toMatch(
        /<meta name="description" content="[^"]{60,}">/,
      );
    }
  });

  it('has a single h1', () => {
    for (const [path, html] of pages) {
      expect((html.match(/<h1>/g) ?? []).length, `${path} should have exactly one h1`).toBe(1);
    }
  });
});

describe('leading with what is near the traveller', () => {
  // The app shows nearby guides first, worked out from the browser's time
  // zone. That is a display order only: every guide stays in index.html, the
  // hub and the sitemap, which is what crawlers actually read. If this ever
  // starts gating those, the tests above fail, and they should.
  it('finds the local guides for a few real time zones', () => {
    expect(guidesNear('America/Toronto').length).toBeGreaterThan(0);
    expect(guidesNear('Africa/Johannesburg').map((g) => g.region)).toContain('South Africa');
    expect(guidesNear('Asia/Tokyo').map((g) => g.label)).toContain('Tokyo → Kyoto');
    expect(guidesNear('Atlantic/Reykjavik').map((g) => g.region)).toContain('Iceland');
  });

  // Falling back to "show everything" is the whole safety property: a
  // traveller somewhere we have no guide for must not get an empty panel.
  it('reports nothing rather than guessing for places it does not cover', () => {
    expect(guidesNear('Antarctica/Troll')).toEqual([]);
    expect(guidesNear('Pacific/Kiritimati')).toEqual([]);
    expect(guidesNear(null)).toEqual([]);
    expect(guidesNear('')).toEqual([]);
  });

  it('gives every guide at least one time zone to be near', () => {
    for (const g of ROUTE_GUIDES) {
      expect(g.zones.length, `${g.label} has no zones`).toBeGreaterThan(0);
      for (const z of g.zones) {
        expect(z, `${g.label} has a malformed zone: ${z}`).toMatch(/^[A-Za-z_]+\/[A-Za-z_]+$/);
      }
    }
  });

  // A zone naming no guide would quietly show that traveller the full list,
  // which is correct behaviour but usually means a typo.
  it('uses only time zones the runtime recognises', () => {
    for (const g of ROUTE_GUIDES) {
      for (const z of g.zones) {
        expect(
          () => new Intl.DateTimeFormat('en', { timeZone: z }),
          `${z} is not a time zone this runtime knows`,
        ).not.toThrow();
      }
    }
  });
});
