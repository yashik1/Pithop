// OAuth landing page script for the popup sign-in flow: hand the response in
// this page's URL back to the app window that opened it, then close.
//
// The target is our own origin and must stay that way. ANY website can open
// this page with a real sign-in response in its URL, by sending a visitor
// through the same Google sign-in from its own popup. With '*' here, that
// website was handed the visitor's session. Naming the origin makes the
// browser drop the message unless the opener is Pithop.
//
// External file (not inline) so the Content-Security-Policy can stay
// `script-src 'self'` with no unsafe-inline.
try {
  if (window.opener) {
    window.opener.postMessage({ type: 'pithop-auth', search: location.search, hash: location.hash }, location.origin);
  }
} catch (e) {}
window.close();
