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
  /**
   * IANA time zones whose travellers are near enough for this drive to be a
   * local option. Used to lead with what is relevant — never to hide a guide
   * from a crawler, which is why index.html, the hub and sitemap.xml always
   * carry every one of them.
   */
  zones: string[];
}

/** The hub page listing every guide. Linked from the app and the sitemap. */
export const GUIDES_INDEX = '/guides/';

export const ROUTE_GUIDES: RouteGuide[] = [
  {
    href: '/guides/toronto-to-montreal.html',
    zones: ['America/Toronto', 'America/Montreal', 'America/Nipigon', 'America/Thunder_Bay', 'America/Detroit', 'America/New_York'],
    label: 'Toronto → Montreal',
    blurb: 'Waterfronts, history and the Thousand Islands',
    region: 'Ontario',
  },
  {
    href: '/guides/toronto-to-ottawa.html',
    zones: ['America/Toronto', 'America/Montreal', 'America/Nipigon', 'America/Thunder_Bay', 'America/Detroit'],
    label: 'Toronto → Ottawa',
    blurb: 'Kingston, Brockville and the Rideau Canal',
    region: 'Ontario',
  },
  {
    href: '/guides/toronto-to-niagara.html',
    zones: ['America/Toronto', 'America/Detroit', 'America/New_York', 'America/Nipigon'],
    label: 'Toronto → Niagara',
    blurb: 'Nature, small towns and the falls',
    region: 'Ontario',
  },
  {
    href: '/guides/montreal-to-quebec-city.html',
    zones: ['America/Montreal', 'America/Toronto', 'America/Halifax', 'America/Moncton', 'America/New_York'],
    label: 'Montréal → Québec City',
    blurb: 'The Chemin du Roy, Trois-Rivières and Montmorency Falls',
    region: 'Québec',
  },
  {
    href: '/guides/calgary-to-banff.html',
    zones: ['America/Edmonton', 'America/Regina', 'America/Yellowknife', 'America/Denver', 'America/Vancouver'],
    label: 'Calgary → Banff',
    blurb: 'Cochrane, Canmore and the first sight of the Rockies',
    region: 'Alberta',
  },
  {
    href: '/guides/vancouver-to-whistler.html',
    zones: ['America/Vancouver', 'America/Whitehorse', 'America/Edmonton', 'America/Los_Angeles'],
    label: 'Vancouver → Whistler',
    blurb: 'Sea-to-Sky waterfalls, a mine museum and Squamish',
    region: 'British Columbia',
  },
  {
    href: '/guides/los-angeles-to-san-francisco.html',
    zones: ['America/Los_Angeles', 'America/Tijuana', 'America/Phoenix', 'America/Denver', 'America/Vancouver'],
    label: 'Los Angeles → San Francisco',
    blurb: 'Highway 1, Big Sur, Hearst Castle and Monterey',
    region: 'California',
  },
  {
    href: '/guides/las-vegas-to-grand-canyon.html',
    zones: ['America/Los_Angeles', 'America/Phoenix', 'America/Denver', 'America/Boise', 'America/Tijuana'],
    label: 'Las Vegas → Grand Canyon',
    blurb: 'Hoover Dam, Route 66 towns and the South Rim',
    region: 'Nevada & Arizona',
  },
  {
    href: '/guides/seattle-to-portland.html',
    zones: ['America/Los_Angeles', 'America/Vancouver', 'America/Boise'],
    label: 'Seattle → Portland',
    blurb: 'Tacoma, Olympia and the road toward Mount St. Helens',
    region: 'Pacific Northwest',
  },
  {
    href: '/guides/new-york-to-boston.html',
    zones: ['America/New_York', 'America/Toronto', 'America/Montreal', 'America/Detroit', 'America/Halifax'],
    label: 'New York → Boston',
    blurb: 'The Connecticut shoreline, Mystic and Providence',
    region: 'Northeast',
  },
  {
    href: '/guides/reykjavik-to-vik.html',
    zones: ['Atlantic/Reykjavik'],
    label: 'Reykjavík → Vík',
    blurb: "Seljalandsfoss, Skógafoss and Iceland's south coast",
    region: 'Iceland',
  },
  {
    href: '/guides/cape-town-to-garden-route.html',
    zones: ['Africa/Johannesburg', 'Africa/Windhoek', 'Africa/Maseru', 'Africa/Mbabane'],
    label: 'Cape Town → Garden Route',
    blurb: 'Hermanus whales, Swellendam and the road to Knysna',
    region: 'South Africa',
  },
  {
    href: '/guides/johannesburg-to-kruger.html',
    zones: ['Africa/Johannesburg', 'Africa/Maputo', 'Africa/Mbabane', 'Africa/Harare', 'Africa/Gaborone'],
    label: 'Johannesburg → Kruger',
    blurb: "The Panorama Route, Blyde River Canyon and God's Window",
    region: 'South Africa',
  },
  {
    href: '/guides/marrakech-to-merzouga.html',
    zones: ['Africa/Casablanca', 'Africa/El_Aaiun'],
    label: 'Marrakech → Merzouga',
    blurb: 'Over the Atlas, Aït Benhaddou and the Dadès gorges',
    region: 'Morocco',
  },
  {
    href: '/guides/tokyo-to-kyoto.html',
    zones: ['Asia/Tokyo'],
    label: 'Tokyo → Kyoto',
    blurb: 'Hakone, Mount Fuji and the old Nakasendō post towns',
    region: 'Japan',
  },
  {
    href: '/guides/dubai-to-abu-dhabi.html',
    zones: ['Asia/Dubai', 'Asia/Muscat', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Riyadh'],
    label: 'Dubai → Abu Dhabi',
    blurb: 'Yas Island, the Louvre and the Grand Mosque',
    region: 'United Arab Emirates',
  },
  {
    href: '/guides/delhi-to-jaipur.html',
    zones: ['Asia/Kolkata', 'Asia/Calcutta'],
    label: 'Delhi → Jaipur',
    blurb: 'Neemrana Fort, the NH-48 and Amer on arrival',
    region: 'India',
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

/**
 * The visitor's time zone, or null where the browser will not say.
 *
 * A time zone is a far better trade than geolocation for this: it needs no
 * permission prompt, costs no round trip, never leaves the device and is
 * available before first paint. It is coarse, but picking which road trips to
 * show first does not need a coordinate.
 */
export function localZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Guides within reach of a time zone, in list order.
 *
 * An empty result means "we cannot tell", not "there is nothing" — callers
 * fall back to showing everything rather than showing a traveller an empty
 * panel because they happen to live somewhere this list does not cover yet.
 */
export function guidesNear(timeZone: string | null): RouteGuide[] {
  if (!timeZone) return [];
  return ROUTE_GUIDES.filter((g) => g.zones.includes(timeZone));
}
