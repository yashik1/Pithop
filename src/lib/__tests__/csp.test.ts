// The Content-Security-Policy, checked against the hosts the app really uses.
//
// A CSP that is too narrow fails in the worst way: the browser refuses the
// resource and the page renders as if the content simply did not exist. That is
// what happened to the stop photos — Wikimedia moved thumbnail serving from
// upload.wikimedia.org to thumb.wikimedia.org, the policy still named only the
// old host, and every photo in the app silently became a blank box. Nothing
// errored; the pictures were just gone.

import { describe, expect, it } from 'vitest';
import vercel from '../../../vercel.json';

const csp: string =
  vercel.headers[0].headers.find((h: { key: string }) => h.key === 'Content-Security-Policy')!.value;

function sources(directive: string): string[] {
  const found = csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d === directive || d.startsWith(directive + ' '));
  return found ? found.split(/\s+/).slice(1) : [];
}

/** Does `directive` permit loading from `url`? Mirrors CSP host matching. */
function allows(directive: string, url: string): boolean {
  const { host } = new URL(url);
  return sources(directive).some((src) => {
    if (src.startsWith("'") || src.endsWith(':')) return false; // 'self', data:, blob:
    const pattern = src.replace(/^https:\/\//, '');
    // Per the CSP spec, *.example.com matches a subdomain but not the bare
    // domain, so the leading dot is kept deliberately.
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  });
}

describe('img-src', () => {
  // The exact URL shape the Wikipedia/Wikivoyage pageimages API returns, which
  // is where every photo in the app comes from (src/api/wikipedia.ts).
  it('allows Wikimedia thumbnails, on whichever host they are served from', () => {
    expect(allows('img-src', 'https://thumb.wikimedia.org/wikipedia/commons/thumb/7/7f/x.jpg')).toBe(
      true,
    );
    expect(allows('img-src', 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7f/x.jpg')).toBe(
      true,
    );
  });

  it('still allows the map tile providers', () => {
    expect(allows('img-src', 'https://tile.openstreetmap.org/5/1/1.png')).toBe(true);
    expect(sources('img-src')).toContain("'self'"); // /api/tile
  });

  // The wildcard above is scoped to one organisation's domain; this is what
  // stops it drifting into img-src * the next time something is blocked.
  it('does not permit arbitrary hosts', () => {
    expect(allows('img-src', 'https://example.com/tracker.gif')).toBe(false);
    expect(allows('img-src', 'https://wikimedia.org.evil.test/x.jpg')).toBe(false);
  });
});

describe('the policy keeps its teeth', () => {
  it('has no unsafe-inline or unsafe-eval in script-src', () => {
    expect(sources('script-src')).toEqual(["'self'"]);
  });

  it('forbids framing and plugin content', () => {
    expect(sources('frame-ancestors')).toEqual(["'none'"]);
    expect(sources('object-src')).toEqual(["'none'"]);
  });
});

describe('the assistant goes through our own server', () => {
  // The model provider is never reachable from the page. The API key is
  // server-side, so a direct call could not authenticate anyway — but the
  // tempting "fix" when the proxy misbehaves is to allowlist the host and call
  // it from the client, which would also mean shipping a key to do it.
  it('does not let the page reach the AI provider', () => {
    expect(allows('connect-src', 'https://api.groq.com/openai/v1/chat/completions')).toBe(false);
  });

  it('allowlists no AI host at all', () => {
    for (const host of [
      'https://api.groq.com',
      'https://api.openai.com',
      'https://api.anthropic.com',
      'https://generativelanguage.googleapis.com',
      'https://openrouter.ai',
    ]) {
      expect(allows('connect-src', host)).toBe(false);
    }
  });

  it('still allows same-origin requests, which is how /api/assistant is reached', () => {
    expect(sources('connect-src')).toContain("'self'");
  });
});

describe('Geoapify goes through our own server', () => {
  // Its key was once compiled into the page, where anybody could copy it. A
  // page that cannot reach Geoapify has no use for a key, so nobody will be
  // tempted to put one back.
  it('does not let the page reach Geoapify itself', () => {
    for (const directive of ['connect-src', 'img-src']) {
      expect(allows(directive, 'https://api.geoapify.com/v2/places')).toBe(false);
      expect(allows(directive, 'https://maps.geoapify.com/v1/tile/osm-bright/5/1/1.png')).toBe(false);
    }
  });
});

describe('weather goes through our own server', () => {
  // The browser must never call the forecast provider directly. It cannot set
  // the User-Agent they require, their CORS terms are unsettled, and a direct
  // call would hand every traveller's IP and coordinates to a third party —
  // which the privacy page explicitly promises does not happen.
  //
  // The tempting "fix" when the proxy misbehaves is to allowlist the host and
  // call it from the client. This is here to make that fail loudly.
  it('does not let the page reach the forecast provider itself', () => {
    expect(allows('connect-src', 'https://api.met.no/weatherapi/locationforecast/2.0/complete')).toBe(
      false,
    );
  });

  it('still allows same-origin requests, which is how /api/weather is reached', () => {
    expect(sources('connect-src')).toContain("'self'");
  });
});
