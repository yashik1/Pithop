// The static route guides in public/guides/.
//
// They were written for search engines, and for a while that was all they
// reached: index.html links to them, but that markup lives in the pre-mount
// block React replaces the moment the app loads, so no actual visitor ever saw
// them. This list is what the app itself renders.
//
// Four places know about a guide — these entries, the file on disk,
// sitemap.xml, and the /guides/ hub page — and the test alongside this file
// keeps them from drifting apart. A guide nothing links to is a guide nobody
// reads, which is the exact failure this list exists to fix.

export interface RouteGuide {
  /** Path as served; the same form sitemap.xml and index.html use. */
  href: string;
  label: string;
  /** One line on why the drive is worth taking, to earn the click. */
  blurb: string;
  /**
   * Where the drive is, used to group the list once it outgrew one region.
   * The app's heading said "Popular Ontario routes" while the list was three
   * Ontario drives; it is grouped now rather than mislabelled.
   */
  region: string;
}

/** The hub page listing every guide. Linked from the app and the sitemap. */
export const GUIDES_INDEX = '/guides/';

export const ROUTE_GUIDES: RouteGuide[] = [
  {
    href: '/guides/toronto-to-montreal.html',
    label: 'Toronto → Montreal',
    blurb: 'Waterfronts, history and the Thousand Islands',
    region: 'Ontario',
  },
  {
    href: '/guides/toronto-to-ottawa.html',
    label: 'Toronto → Ottawa',
    blurb: 'Kingston, Brockville and the Rideau Canal',
    region: 'Ontario',
  },
  {
    href: '/guides/toronto-to-niagara.html',
    label: 'Toronto → Niagara',
    blurb: 'Nature, small towns and the falls',
    region: 'Ontario',
  },
  {
    href: '/guides/montreal-to-quebec-city.html',
    label: 'Montréal → Québec City',
    blurb: 'The Chemin du Roy, Trois-Rivières and Montmorency Falls',
    region: 'Québec',
  },
  {
    href: '/guides/calgary-to-banff.html',
    label: 'Calgary → Banff',
    blurb: 'Cochrane, Canmore and the first sight of the Rockies',
    region: 'Alberta',
  },
  {
    href: '/guides/vancouver-to-whistler.html',
    label: 'Vancouver → Whistler',
    blurb: 'Sea-to-Sky waterfalls, a mine museum and Squamish',
    region: 'British Columbia',
  },
  {
    href: '/guides/los-angeles-to-san-francisco.html',
    label: 'Los Angeles → San Francisco',
    blurb: 'Highway 1, Big Sur, Hearst Castle and Monterey',
    region: 'California',
  },
  {
    href: '/guides/las-vegas-to-grand-canyon.html',
    label: 'Las Vegas → Grand Canyon',
    blurb: 'Hoover Dam, Route 66 towns and the South Rim',
    region: 'Nevada & Arizona',
  },
  {
    href: '/guides/seattle-to-portland.html',
    label: 'Seattle → Portland',
    blurb: 'Tacoma, Olympia and the road toward Mount St. Helens',
    region: 'Pacific Northwest',
  },
  {
    href: '/guides/new-york-to-boston.html',
    label: 'New York → Boston',
    blurb: 'The Connecticut shoreline, Mystic and Providence',
    region: 'Northeast',
  },
];

/** The guides grouped for display, in the order the list declares them. */
export function guidesByRegion(): Array<{ region: string; guides: RouteGuide[] }> {
  const out: Array<{ region: string; guides: RouteGuide[] }> = [];
  for (const g of ROUTE_GUIDES) {
    const last = out.find((r) => r.region === g.region);
    if (last) last.guides.push(g);
    else out.push({ region: g.region, guides: [g] });
  }
  return out;
}
