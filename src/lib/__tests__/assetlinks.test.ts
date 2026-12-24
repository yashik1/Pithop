// Digital Asset Links, which is what lets the Play Store app open pithop.com
// links directly instead of bouncing the traveller to a browser.
//
// This exists because the file shipped with its placeholder still in it:
//
//   "sha256_cert_fingerprints": ["REPLACE_WITH_PLAY_APP_SIGNING_SHA256_FINGERPRINT"]
//
// Nothing failed. The site served valid JSON, the build was green, and the
// only symptom was a line in the Play Console saying deep links did not work —
// which you see days later, after a release, if you happen to look. A
// placeholder that parses is the worst kind, so the shape is checked here
// rather than trusted to a README step performed once.

import { describe, expect, it } from 'vitest';
import assetlinks from '../../../public/.well-known/assetlinks.json';

/** The package name the Play listing was created under. */
const PACKAGE = 'com.pithop.app';

/** Google's own format: 32 uppercase hex pairs joined by colons. */
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

describe('Android App Links', () => {
  it('is a list of statements', () => {
    expect(Array.isArray(assetlinks)).toBe(true);
    expect(assetlinks.length).toBeGreaterThan(0);
  });

  it('delegates URL handling to the Play app', () => {
    const statement = assetlinks.find((s) => s.target?.package_name === PACKAGE);
    expect(statement, `no statement for ${PACKAGE}`).toBeDefined();
    expect(statement!.relation).toContain('delegate_permission/common.handle_all_urls');
    expect(statement!.target.namespace).toBe('android_app');
  });

  // The assertion that would have caught the live bug.
  it('carries a real certificate fingerprint, not a placeholder', () => {
    for (const s of assetlinks) {
      const prints = s.target?.sha256_cert_fingerprints ?? [];
      expect(prints.length, `${s.target?.package_name} lists no fingerprint`).toBeGreaterThan(0);
      for (const p of prints) {
        expect(
          p,
          'assetlinks.json still holds a placeholder. Paste the SHA-256 from ' +
            'Play Console > Test and release > App integrity > App signing, under ' +
            '"App signing key certificate" — NOT the upload key, which is a ' +
            'different certificate and will fail verification the same way.',
        ).toMatch(FINGERPRINT);
      }
    }
  });

  // Google fetches exactly https://pithop.com/.well-known/assetlinks.json, so
  // the file has to sit at that path in the build output, not merely exist.
  it('is served from the path Google fetches', async () => {
    const atWellKnown = import.meta.glob('../../../public/.well-known/assetlinks.json', {
      eager: true,
    });
    expect(Object.keys(atWellKnown)).toHaveLength(1);
  });
});
