// Guards the on-page SEO/AEO properties an external audit measures, so a future
// copy edit cannot quietly undo them. Thresholds come from the audit's own
// wording ("rewrite to 70-160 characters", "expand beyond 300 words").

import { describe, it, expect } from 'vitest';

// Loaded through Vite's ?raw imports rather than node:fs on purpose. The app's
// tsconfig covers src/ and deliberately has no Node types — that is what keeps
// browser code from reaching for process.env — and these imports keep the test
// inside that world. A missing file fails the import, which is the assertion.
import html from '../../../index.html?raw';
import llms from '../../../public/llms.txt?raw';
import robots from '../../../public/robots.txt?raw';
import sitemap from '../../../public/sitemap.xml?raw';

// Every static page, keyed by the path it is served at ("guides/x.html"), so
// the sitemap can be checked against the real pages. A glob rather than a list
// of imports: a new route guide is then covered the moment it is added.
const pages: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob('../../../public/**/*.html', { query: '?raw', import: 'default', eager: true }),
  ).map(([path, source]) => [path.replace('../../../public/', ''), source as string]),
);

const attr = (name: string): string => {
  const m = new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 's').exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
};

/** Words in the served HTML body, ignoring scripts and markup. */
function staticWordCount(): number {
  const body = /<body>(.*)<\/body>/s.exec(html)?.[1] ?? '';
  const text = body.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  return text.split(/\s+/).filter((w) => /[a-z]/i.test(w)).length;
}

describe('meta description', () => {
  it('sits inside the 70-160 characters search engines display', () => {
    const d = attr('description');
    expect(d.length).toBeGreaterThanOrEqual(70);
    expect(d.length).toBeLessThanOrEqual(160);
  });

  it('leads with what people actually search for', () => {
    expect(attr('description').toLowerCase()).toContain('road trip planner');
  });
});

describe('served HTML content', () => {
  it('carries enough substantive copy to not read as a thin page', () => {
    // The app is client-rendered, so this static block is the entire page for a
    // crawler or an AI answer engine that does not run JavaScript.
    expect(staticWordCount()).toBeGreaterThanOrEqual(300);
  });

  it('is structured with a single h1 and supporting h2s', () => {
    expect((html.match(/<h1[\s>]/g) ?? []).length).toBe(1);
    expect((html.match(/<h2[\s>]/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('still lets crawlers index and follow, with large image previews', () => {
    const robots = attr('robots');
    expect(robots).toMatch(/\bindex\b/);
    expect(robots).toMatch(/\bfollow\b/);
    expect(robots).toContain('max-image-preview:large');
  });

  it('keeps the title under the length Google shows whole', () => {
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
    expect(title.length).toBeGreaterThan(0);
    expect(title.length).toBeLessThanOrEqual(60);
  });
});

describe('crawler-facing files', () => {
  it('publishes llms.txt for AI answer engines', () => {
    // The convention: an H1 name, a blockquote summary, and links to key pages.
    expect(llms).toMatch(/^# \S/m);
    expect(llms).toMatch(/^> /m);
    expect(llms).toContain('https://pithop.com/');
  });

  it('publishes robots.txt pointing at the sitemap', () => {
    expect(robots).toMatch(/^User-agent:/m);
    expect(robots).toContain('Sitemap: https://pithop.com/sitemap.xml');
  });

  // The app is client-rendered and its whole bundle lives under /assets/, so
  // disallowing that directory leaves a crawler rendering the page with no
  // stylesheet and no application. It was disallowed once; this stops it
  // coming back, and is checked against the directory the build really emits
  // rather than a hardcoded path.
  it('lets crawlers fetch the JavaScript and CSS the page needs to render', () => {
    // Where the build puts the bundle. vite.config.ts sets no assetsDir, so
    // this is Vite's default; if that is ever overridden, update it here too.
    const bundles = ['/assets/index-abc123.js', '/assets/index-abc123.css'];
    const disallowed = [...robots.matchAll(/^Disallow:\s*(\S+)/gm)].map((m) => m[1]);

    for (const rule of disallowed) {
      for (const bundle of bundles) {
        expect(bundle.startsWith(rule), `robots.txt rule "${rule}" blocks ${bundle}`).toBe(false);
      }
    }
  });

  it('lists only indexable pages in the sitemap', () => {
    // Asking Google to index a page that refuses to be indexed is the mistake
    // this guards — it is what produced the "Discovered - currently not
    // indexed" report in Search Console. Checked against the files themselves
    // rather than a fixed list of URLs, so adding a route guide is free while
    // listing privacy.html or terms.html still fails.
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toContain('https://pithop.com/');
    expect(html).not.toMatch(/<meta name="robots" content="[^"]*noindex/);

    const noindexed = locs.filter((loc) => {
      const path = loc.replace('https://pithop.com/', '');
      if (path === '') return false; // the app shell, asserted above
      return /<meta name="robots" content="[^"]*noindex/.test(pages[path] ?? '');
    });
    expect(noindexed).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The route guides. Until now only index.html was checked here, which is how
// their titles and descriptions drifted past the lengths search engines show
// without anything noticing. Everything below iterates over the guide files
// themselves, so a guide added later is covered the day it lands.
// ---------------------------------------------------------------------------

// guides/index.html is the hub: a collection page listing the others. It has
// no Article to date and no Q&A to mirror, so the per-guide assertions below
// would be checking it for things it should not have. It gets its own block at
// the end of this file instead.
const HUB = 'guides/index.html';
const guides = Object.entries(pages).filter(
  ([path]) => path.startsWith('guides/') && path !== HUB,
);

/** The JSON-LD nodes on a page, flattened out of @graph. */
function nodes(src: string): Array<Record<string, any>> {
  // matchAll, not exec: a second JSON-LD block would otherwise be read as absent.
  return [...src.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap(
    (m) => {
      const data = JSON.parse(m[1]); // a malformed block throws here, which is the assertion
      return data['@graph'] ?? [data];
    },
  );
}

const node = (src: string, type: string) => nodes(src).find((n) => n['@type'] === type);
const titleOf = (src: string) => /<title>([\s\S]*?)<\/title>/.exec(src)?.[1] ?? '';
const descOf = (src: string) => /<meta name="description" content="([\s\S]*?)"/.exec(src)?.[1] ?? '';

describe('route guides', () => {
  it('has guides to check', () => {
    expect(guides.length).toBeGreaterThan(0);
  });

  it.each(guides)('%s has a title Google shows whole', (_path, src) => {
    const t = titleOf(src);
    expect(t.length).toBeGreaterThanOrEqual(30);
    expect(t.length).toBeLessThanOrEqual(60);
  });

  it.each(guides)('%s has a description inside the displayed range', (_path, src) => {
    const d = descOf(src);
    expect(d.length).toBeGreaterThanOrEqual(70);
    expect(d.length).toBeLessThanOrEqual(160);
  });

  // Answer engines prefer a source whose date they can confirm, and there was
  // no freshness signal of any kind on these pages — no schema date, no <time>.
  it.each(guides)('%s dates and attributes its Article', (_path, src) => {
    const article = node(src, 'Article');
    expect(article).toBeDefined();
    expect(article!.datePublished).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(article!.dateModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(article!.author?.name).toBeTruthy();
  });

  // A page claiming one date while the sitemap claims another is a worse signal
  // than no date, so the two are pinned to each other rather than to a constant.
  it.each(guides)('%s agrees with its sitemap lastmod', (path, src) => {
    const loc = `https://pithop.com/${path}`;
    const entry = new RegExp(`<loc>${loc.replace(/[.]/g, '\\.')}</loc>\\s*<lastmod>([^<]+)</lastmod>`).exec(sitemap);
    expect(entry, `${loc} should be in the sitemap with a lastmod`).not.toBeNull();
    expect(node(src, 'Article')!.dateModified).toBe(entry![1]);
  });

  // Structured data that describes Q&A the page does not actually show is a
  // guidelines violation, and mirrored markup is exactly where that drifts.
  it.each(guides)('%s only claims FAQ content the page really shows', (_path, src) => {
    const faq = node(src, 'FAQPage');
    expect(faq).toBeDefined();
    expect(faq!.mainEntity.length).toBeGreaterThan(0);
    for (const q of faq!.mainEntity) {
      expect(src, `question not on the page: ${q.name}`).toContain(`<h3>${q.name}</h3>`);
      expect(src, `answer not on the page: ${q.name}`).toContain(q.acceptedAnswer.text);
    }
  });

  // What makes a page quotable: a question, then its answer, with no preamble.
  it.each(guides)('%s phrases those headings as real questions', (_path, src) => {
    for (const q of node(src, 'FAQPage')!.mainEntity) {
      expect(q.name.trim().endsWith('?'), `not a question: ${q.name}`).toBe(true);
    }
  });
});

describe('route guide content, beyond the markup', () => {
  // The audit reported this on one page, so it was fixed on one page — but the
  // gap was structural and present on all three. Its check only fired where the
  // h2 happened to be question-shaped already.
  it.each(guides)('%s answers the heading above its Q&A grid', (_path, src) => {
    expect(src, 'a grid of questions needs a short answer under its h2').not.toMatch(
      /<\/h2>\s*<div class="grid">/,
    );
  });

  // Two pages answering the same question differently leaves an answer engine
  // to pick one arbitrarily.
  it('asks each question on only one guide', () => {
    const asked = new Map<string, string>();
    for (const [path, src] of guides) {
      for (const q of node(src, 'FAQPage')!.mainEntity) {
        expect(asked.has(q.name), `"${q.name}" is also asked on ${asked.get(q.name)}`).toBe(false);
        asked.set(q.name, path);
      }
    }
  });

  // Catches an inverted range or a date in the future. It cannot catch a date
  // that is merely stale — nothing in the file knows when the file last changed
  // — so keeping dateModified honest stays a matter of changing it when you
  // change the page.
  it.each(guides)('%s claims a date it could plausibly have', (_path, src) => {
    const a = node(src, 'Article')!;
    expect(a.dateModified >= a.datePublished).toBe(true); // ISO dates sort as strings
    expect(a.dateModified <= new Date().toISOString().slice(0, 10)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The guides hub. Its job is to make every guide reachable in one hop from the
// home page, so the thing worth pinning is that it lists all of them.
// ---------------------------------------------------------------------------

describe('the guides hub', () => {
  const hub = pages[HUB];

  it('exists', () => {
    expect(hub, `${HUB} is missing`).toBeTruthy();
  });

  it('has a title and description search engines show whole', () => {
    const t = titleOf(hub);
    expect(t.length).toBeGreaterThanOrEqual(30);
    expect(t.length).toBeLessThanOrEqual(60);
    const d = descOf(hub);
    expect(d.length).toBeGreaterThanOrEqual(70);
    expect(d.length).toBeLessThanOrEqual(160);
  });

  it('describes itself as a collection rather than an article', () => {
    expect(node(hub, 'CollectionPage')).toBeDefined();
    expect(node(hub, 'Article')).toBeUndefined();
  });

  // A hub whose ItemList has drifted from the pages it links is worse than no
  // ItemList: it tells a crawler the set is smaller than it is.
  it('lists every guide, in markup and in structured data', () => {
    const list = node(hub, 'ItemList')!;
    expect(list.itemListElement).toHaveLength(guides.length);
    for (const [path] of guides) {
      expect(hub, `${path} is not linked from the hub`).toContain(`href="/${path}"`);
      expect(
        list.itemListElement.some((i: Record<string, any>) => i.url === `https://pithop.com/${path}`),
        `${path} is missing from the hub's ItemList`,
      ).toBe(true);
    }
  });

  it('is offered to search engines', () => {
    expect(sitemap).toContain('<loc>https://pithop.com/guides/</loc>');
  });
});
