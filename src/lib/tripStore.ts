// Trip persistence — all in localStorage, so trips survive restarts and work
// fully offline, with no account. Two slots:
//  - the auto-saved "current trip" (restored on startup)
//  - the user's saved-trip library (explicit 💾 Save, load/delete from the
//    start screen)
//
// A device can be shared. Trips made while signed in belong to that account and
// are only listed while it is the one signed in; trips made with nobody signed
// in belong to the device. See setTripOwner().

import type { RouteResult } from '../api/route';
import type { Stop } from '../types';

export interface TripData {
  fromText: string;
  toText: string;
  // Intermediate stops the route passes through: the search-form text, plus the
  // coordinates they resolved to. Both optional — trips saved before multi-stop
  // routes existed have neither, and must keep loading.
  viaTexts?: string[];
  routeVias?: Array<{ lat: number; lng: number }>;
  routeLabel: string;
  route: RouteResult;
  stops: Stop[];
  planIds: string[];
  /** Day-by-day settings and edits. Optional: trips saved before the itinerary
   *  existed have none, and simply fall back to the defaults. */
  itinerary?: {
    /** Epoch ms — Date does not survive JSON. */
    departAt: number;
    maxDriveMin: number;
    maxDays: number | null;
    dayBreaks: string[];
    visitOverride: Record<string, number>;
  };
}

export interface StoredTrip extends TripData {
  id: string;
  savedAt: number;
  /** Server id once this trip has been mirrored to Postgres. Absent while it
   *  has only ever existed on this device, or when nobody is signed in. */
  remoteId?: string;
  /** The account this trip belongs to. Absent for trips that belong to the
   *  device, i.e. saved with nobody signed in. */
  owner?: string;
}

// Legacy key names kept on purpose after the rebrand to Pithop — renaming
// them would silently wipe existing users' saved trips.
const CURRENT_KEY = 'sidequest-trip-v1';
const LIBRARY_KEY = 'sidequest-trips-v1';
// Who was signed in last, so the right trips show at startup without waiting for
// the sign-in service, and without needing a connection.
const OWNER_KEY = 'pithop-trip-owner-v1';
export const TRIP_LIMIT = 15;

let owner: string | null | undefined;

function currentOwner(): string | null {
  if (owner === undefined) {
    try {
      owner = localStorage.getItem(OWNER_KEY);
    } catch {
      owner = null;
    }
  }
  return owner;
}

const currentKey = () => (currentOwner() ? `${CURRENT_KEY}:${currentOwner()}` : CURRENT_KEY);

/**
 * Switch whose trips this module reads and writes. Returns
 *  - 'same' when nothing changed, which is most calls: the sign-in service
 *    repeats itself on every tab focus;
 *  - 'signed-in' when this was nobody's device until now. What is on screen was
 *    planned by the person signing in, so it stays;
 *  - 'left' when an account was signed in and no longer is. What is on screen
 *    is theirs, and the caller must take it down.
 *
 * Signing out hides an account's trips rather than deleting them. Edits are not
 * all on the server, so deleting would lose work; they are back at next sign-in.
 */
export function setTripOwner(uid: string | null): 'same' | 'signed-in' | 'left' {
  const before = currentOwner();
  if (uid === before) return 'same';
  const carried = before === null ? loadCurrentTrip() : null;
  if (carried) clearCurrentTrip();
  owner = uid;
  try {
    if (uid) localStorage.setItem(OWNER_KEY, uid);
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage blocked — then there are no stored trips to keep apart either.
  }
  if (carried) saveCurrentTrip(carried);
  return before === null ? 'signed-in' : 'left';
}

// Trips synced before ownership was recorded have a server id and no owner.
// They belong to some account, so they stay hidden until mergeRemoteTrips finds
// that id among the signed-in account's own trips and claims them.
const isVisible = (t: StoredTrip) => (t.owner ? t.owner === currentOwner() : !t.remoteId);

function isTrip(t: TripData | null | undefined): boolean {
  return Boolean(t && t.route?.coords?.length && Array.isArray(t.stops) && t.stops.length);
}

export function loadCurrentTrip(): TripData | null {
  try {
    const raw = localStorage.getItem(currentKey());
    if (!raw) return null;
    const t = JSON.parse(raw) as TripData;
    return isTrip(t) ? t : null;
  } catch {
    return null;
  }
}

export function saveCurrentTrip(trip: TripData): void {
  try {
    localStorage.setItem(currentKey(), JSON.stringify(trip));
  } catch {
    // Storage full or blocked — the app still works, just without offline restore.
  }
}

export function clearCurrentTrip(): void {
  try {
    localStorage.removeItem(currentKey());
  } catch {
    // Nothing stored anyway if storage is blocked.
  }
}

/** Everything on the device, whoever it belongs to. */
function readLibrary(): StoredTrip[] {
  try {
    const list = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]') as StoredTrip[];
    return Array.isArray(list) ? list.filter(isTrip) : [];
  } catch {
    return [];
  }
}

export function listSavedTrips(): StoredTrip[] {
  return readLibrary().filter(isVisible).sort((a, b) => b.savedAt - a.savedAt);
}

/** Replace the visible trips, leaving other accounts' trips as they are. */
function writeLibrary(list: StoredTrip[], hidden = readLibrary().filter((t) => !isVisible(t))): boolean {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify([...list, ...hidden]));
    return true;
  } catch {
    return false;
  }
}

// Upserts by route label, so re-saving "Austin → Dallas" updates that entry
// (fresh plan included) instead of duplicating it. Returns a user-readable
// error on failure, null on success.
export function saveTripToLibrary(trip: TripData): string | null {
  const list = listSavedTrips();
  // Saving while signed in also uploads the trip, which makes it the account's.
  const mine = currentOwner() ? { owner: currentOwner()! } : {};
  const existing = list.findIndex((t) => t.routeLabel === trip.routeLabel);
  if (existing >= 0) {
    list[existing] = { ...list[existing], ...trip, ...mine, savedAt: Date.now() };
  } else {
    if (list.length >= TRIP_LIMIT) {
      return `You already have ${TRIP_LIMIT} saved trips — delete one to make room.`;
    }
    list.unshift({ ...trip, ...mine, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, savedAt: Date.now() });
  }
  return writeLibrary(list) ? null : 'Saving failed — device storage looks full.';
}

// Live-sync: refresh an existing entry in place (no-op if it was deleted).
export function updateSavedTrip(id: string, trip: TripData): void {
  const list = listSavedTrips();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  list[i] = { ...list[i], ...trip, savedAt: Date.now() };
  writeLibrary(list);
}

export function deleteSavedTrip(id: string): StoredTrip[] {
  const list = listSavedTrips().filter((t) => t.id !== id);
  writeLibrary(list);
  return list;
}


// ---------------------------------------------------------------------------
// Cross-device sync
//
// localStorage stays the source of truth the app reads from — that is what
// keeps a trip openable on a plane. These helpers fold the server's copy into
// it after sign-in, and hand back what should be pushed the other way.
// ---------------------------------------------------------------------------

/**
 * Merge trips pulled from the server into the local library. Trips are matched
 * on route label, which is what the local library already upserts by, and the
 * newer of the two wins. Returns the merged library.
 *
 * Call it only with the signed-in account's own trips: everything in `remote`
 * is recorded as belonging to the current owner.
 */
export function mergeRemoteTrips(remote: Array<StoredTrip | (TripData & { remoteId: string; savedAt: number })>): StoredTrip[] {
  const mine = currentOwner() ? { owner: currentOwner()! } : {};
  const ids = new Set(remote.map((r) => r.remoteId));
  const claimed = (t: StoredTrip) => isVisible(t) || (!t.owner && ids.has(t.remoteId));
  const all = readLibrary();
  const byLabel = new Map<string, StoredTrip>();
  for (const t of all.filter(claimed)) byLabel.set(t.routeLabel, t);

  for (const r of remote) {
    if (!isTrip(r)) continue;
    const existing = byLabel.get(r.routeLabel);
    if (!existing) {
      byLabel.set(r.routeLabel, {
        ...(r as TripData),
        ...mine,
        id: `${r.savedAt}-${Math.random().toString(36).slice(2, 8)}`,
        savedAt: r.savedAt,
        remoteId: r.remoteId,
      });
    } else if (r.savedAt > existing.savedAt) {
      // Server copy is newer: take its content but keep the local id so any
      // open trip pointing at it stays pointing at it.
      byLabel.set(r.routeLabel, { ...existing, ...(r as TripData), ...mine, savedAt: r.savedAt, remoteId: r.remoteId });
    } else {
      // Local copy is newer or equal — just remember where it lives remotely.
      byLabel.set(r.routeLabel, { ...existing, ...mine, remoteId: r.remoteId ?? existing.remoteId });
    }
  }

  const merged = [...byLabel.values()].sort((a, b) => b.savedAt - a.savedAt).slice(0, TRIP_LIMIT);
  writeLibrary(merged, all.filter((t) => !claimed(t)));
  return merged;
}

/** Record the server id for a locally saved trip, after a successful push. */
export function setRemoteId(id: string, remoteId: string): void {
  const list = listSavedTrips();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  // On the server means in an account, so it stops being the device's trip.
  list[i] = { ...list[i], remoteId, ...(currentOwner() ? { owner: currentOwner()! } : {}) };
  writeLibrary(list);
}
