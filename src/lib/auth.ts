// Optional sign-in for community submissions (Supabase Auth). Adding a place
// requires an account (Google or email/password); browsing stays open. When
// VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY aren't set, hasAuth() is false and
// the app keeps the current anonymous submit flow — so dev and forks work with
// no auth service.
//
// The Supabase SDK is loaded lazily (dynamic import) so deployments without
// auth never download it — keeps the offline PWA bundle small.

import type { SupabaseClient, User } from '@supabase/supabase-js';

// Strip ALL whitespace, not just the ends: env values pasted from a dashboard
// often pick up a stray newline mid-string (the key wraps in the UI), and an
// invalid character in the Supabase `apikey` header makes fetch throw
// "Failed to execute 'fetch' on 'Window': Invalid value". URLs and API keys
// never legitimately contain whitespace, so this is safe.
const URL = ((import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? '').replace(/\s+/g, '');
const ANON = ((import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? '').replace(/\s+/g, '');

export function hasAuth(): boolean {
  return Boolean(URL && ANON);
}

// Where the SDK keeps the session. This is its own default name, spelled out
// because storedUser() and signOut() below read the same entry; changing it
// would sign everybody out.
const SESSION_KEY = `sb-${/^https?:\/\/([^./]+)/.exec(URL)?.[1] ?? 'local'}-auth-token`;

let clientPromise: Promise<SupabaseClient> | null = null;
// Exported so other modules (trip sync) share this one client, and with it the
// signed-in session and its token refresh. A second client would hold its own
// session and drift out of step with this one.
export function getClient(): Promise<SupabaseClient> {
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js').then(({ createClient }) =>
      createClient(URL, ANON, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storageKey: SESSION_KEY,
          // Sign-in comes back as a one-time code that is worthless without the
          // secret this browser kept, rather than as the session itself in the
          // URL. It also means a link carrying somebody else's session cannot
          // sign a visitor into that account without their noticing.
          flowType: 'pkce',
        },
      }),
    );
  }
  return clientPromise;
}

export interface AuthUser {
  /** The account's id. Decides whose trips are shown; see tripStore.setTripOwner. */
  id: string;
  name: string;
}

// First name + initial from the account's display name, else the email
// local-part. Only ever shown to the account's owner: what other travellers see
// is decided by api/community.ts, which never uses the email.
export function displayName(user: User | null | undefined): string {
  if (!user) return '';
  const full = (user.user_metadata?.full_name as string | undefined)?.trim();
  if (full) {
    const [first, ...rest] = full.split(/\s+/);
    return rest.length ? `${first} ${rest[rest.length - 1][0].toUpperCase()}.` : first;
  }
  const local = (user.email ?? '').split('@')[0];
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : 'Traveller';
}

const asAuthUser = (u: User): AuthUser => ({ id: u.id, name: displayName(u) });

// The account this browser is signed in to, straight from storage. An access
// token lasts an hour and renewing it needs a connection, so with no signal the
// SDK reports "no session" for somebody who never signed out. Believing that
// would put their saved trips out of reach in the middle of a drive.
function storedUser(): AuthUser | null {
  try {
    const u = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null')?.user;
    return typeof u?.id === 'string' ? asAuthUser(u as User) : null;
  } catch {
    return null;
  }
}

export async function getAccessToken(): Promise<string | null> {
  if (!hasAuth()) return null;
  const { data } = await (await getClient()).auth.getSession();
  return data.session?.access_token ?? null;
}

// Ask the Supabase server which OAuth providers are actually enabled. The
// /auth/v1/settings endpoint is public (needs only the anon key) and reflects
// the dashboard's Providers config. Returns true/false, or null if it can't be
// determined. This is the definitive check for "Google bounces straight back"
// — the usual cause is the Google provider simply not being enabled/saved.
export async function googleEnabled(): Promise<boolean | null> {
  if (!hasAuth()) return null;
  try {
    const res = await fetch(`${URL}/auth/v1/settings`, { headers: { apikey: ANON } });
    if (!res.ok) return null;
    const s = await res.json();
    return Boolean(s?.external?.google);
  } catch {
    return null;
  }
}

// Waits for the popup's landing page (public/auth-popup.html) to post the
// OAuth response back, then installs the session on THIS window's client.
// Resolves on success; rejects with a readable error, including when the
// user simply closes the popup.
function finishPopupSignIn(client: SupabaseClient, popup: Window): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMsg);
      window.clearInterval(closedPoll);
      try {
        popup.close();
      } catch {
        // already closed
      }
      fn();
    };
    const onMsg = (e: MessageEvent) => {
      // Both the exact window we opened and our own origin: that window has
      // been to Google and Supabase in between, and either check alone would
      // let whatever page it happens to be showing answer for them.
      if (e.source !== popup || e.origin !== window.location.origin) return;
      if ((e.data as { type?: string })?.type !== 'pithop-auth') return;
      // A message from our popup means success is in flight, so closing it now
      // is expected — stop the "was it closed?" watchdog before it can reject.
      window.clearInterval(closedPoll);
      window.removeEventListener('message', onMsg);
      const d = e.data as { hash?: string; search?: string };
      const params = new URLSearchParams(
        `${String(d.hash ?? '').replace(/^#/, '')}&${String(d.search ?? '').replace(/^\?/, '')}`,
      );
      void (async () => {
        try {
          const code = params.get('code');
          if (code) {
            // Works here because this window holds the code's secret half.
            const { error } = await client.auth.exchangeCodeForSession(code);
            if (error) throw new Error(error.message);
          } else {
            const desc = params.get('error_description') ?? params.get('error') ?? 'Sign-in did not complete';
            throw new Error(desc.replace(/\+/g, ' '));
          }
          settle(resolve);
        } catch (err) {
          settle(() => reject(err instanceof Error ? err : new Error(String(err))));
        }
      })();
    };
    // If the user closes the popup, stop waiting — after a short grace period
    // so a message posted just before the close still wins the race.
    const closedPoll = window.setInterval(() => {
      if (popup.closed) {
        window.clearInterval(closedPoll);
        window.setTimeout(() => settle(() => reject(new Error('Sign-in window was closed'))), 500);
      }
    }, 400);
    window.addEventListener('message', onMsg);
  });
}

// When Supabase redirects the OAuth popup to the Site URL (the app root)
// instead of /auth-popup.html — which happens unless that exact path is in the
// redirect allow-list — the popup ends up loading the whole app. Detect that
// case at startup: a window that has an opener AND an auth response in its URL
// is our popup. Hand the response back to the opener and close, so the flow
// finishes without depending on the popup landing on a specific page. Returns
// true when handled (the caller then skips booting the app in the popup).
//
// Only ever to our own origin, for the reason given in public/auth-popup.js.
export function handleAuthPopupHandoff(): boolean {
  try {
    if (!window.opener || window.opener === window) return false;
    const hasResponse = /[#&]error=/.test(location.hash) || /[?&](code|error)=/.test(location.search);
    if (!hasResponse) return false;
    // Reading the opener's address throws unless it is Pithop, in which case
    // the catch below boots the app normally instead of closing the window.
    if (window.opener.location.origin !== location.origin) return false;
    window.opener.postMessage(
      { type: 'pithop-auth', hash: location.hash, search: location.search },
      location.origin,
    );
    window.close();
    return true;
  } catch {
    return false;
  }
}

export async function signInWithGoogle(): Promise<void> {
  if (!hasAuth()) return;
  // Open the popup synchronously, inside the click gesture — opening it after
  // an await would trip popup blockers. The OAuth URL is filled in below.
  const w = 500;
  const h = 650;
  const left = Math.max(0, (window.screenX ?? 0) + ((window.outerWidth ?? w) - w) / 2);
  const top = Math.max(0, (window.screenY ?? 0) + ((window.outerHeight ?? h) - h) / 2);
  const popup = window.open('about:blank', 'pithop-auth', `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
  const client = await getClient();
  if (!popup) {
    // Popup blocked — fall back to the classic full-tab redirect.
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname },
    });
    if (error) throw new Error(error.message);
    return;
  }
  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: { skipBrowserRedirect: true, redirectTo: `${window.location.origin}/auth-popup.html` },
  });
  if (error || !data?.url) {
    try {
      popup.close();
    } catch {
      // ignore
    }
    throw new Error(error?.message ?? 'Could not start Google sign-in');
  }
  popup.location.href = data.url;
  await finishPopupSignIn(client, popup);
}

// Supabase reports OAuth failures by redirecting back with the error in the
// URL hash (#error=...&error_description=...). Read it once and clean the
// hash, so the app can show WHY a sign-in bounced instead of looking like
// the button "did nothing".
export function consumeAuthErrorFromUrl(): string | null {
  // Sign-in never returns a session in the URL (see flowType above), so one
  // here was put there by somebody else. Drop it before anything can record it.
  if (/[#&]access_token=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
    return null;
  }
  const m = /[#&]error(?:_code)?=/.test(location.hash)
    ? new URLSearchParams(location.hash.slice(1))
    : null;
  if (!m) return null;
  const description = m.get('error_description') ?? m.get('error') ?? 'Sign-in failed';
  // The same error is repeated in the query string, so clear that too.
  const query = new URLSearchParams(location.search);
  for (const k of ['error', 'error_code', 'error_description']) query.delete(k);
  history.replaceState(null, '', location.pathname + (String(query) && `?${query}`));
  return description.replace(/\+/g, ' ');
}

// Supabase surfaces auth failures as returned errors; normalize to a message
// the panel can show.
export async function signInWithEmail(email: string, password: string): Promise<void> {
  const { error } = await (await getClient()).auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
}

export async function signUpWithEmail(email: string, password: string): Promise<{ needsConfirm: boolean }> {
  const { data, error } = await (await getClient()).auth.signUp({ email, password });
  if (error) throw new Error(error.message);
  // No session yet means Supabase sent a confirmation email.
  return { needsConfirm: !data.session };
}

export async function signOut(): Promise<void> {
  if (!hasAuth()) return;
  const { auth } = await getClient();
  await auth.signOut();
  // Offline with an expired token the SDK gives up and leaves the session where
  // it is. Somebody handing a device back has to be able to trust the button.
  if (localStorage.getItem(SESSION_KEY) !== null) {
    localStorage.removeItem(SESSION_KEY);
    await auth.signOut({ scope: 'local' });
  }
}

// Notify on sign-in/out, and once at the start with whoever is signed in now;
// returns an unsubscribe function. null means signed out, never just offline.
//
// The first call comes from storage, before this returns. The SDK loads lazily
// and then, with no signal, spends half a minute retrying before it reports.
export function subscribe(cb: (user: AuthUser | null) => void): () => void {
  if (!hasAuth()) return () => {};
  cb(storedUser());
  let cancelled = false;
  let unsub: (() => void) | null = null;
  void getClient().then((client) => {
    if (cancelled) return;
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      cb(session?.user ? asAuthUser(session.user) : storedUser());
    });
    unsub = () => data.subscription.unsubscribe();
  });
  return () => {
    cancelled = true;
    unsub?.();
  };
}
