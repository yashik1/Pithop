import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  deleteSavedTrip,
  listSavedTrips,
  loadCurrentTrip,
  mergeRemoteTrips,
  saveCurrentTrip,
  saveTripToLibrary,
  setRemoteId,
  setTripOwner,
  updateSavedTrip,
  type TripData,
} from '../tripStore';
import type { Stop } from '../../types';

// tripStore talks to localStorage; Vitest's default environment is plain Node,
// so stand one up rather than pulling in a whole DOM.
beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  setTripOwner(null);
});

const aStop = (): Stop => ({
  id: 'x', name: 'A place', lat: 1, lng: 2, category: 'views', kind: 'viewpoint',
  visitMin: 20, source: 'osm', offRouteKm: 1, alongKm: 10, detourMin: 5,
});

const trip = (label: string, over: Partial<TripData> = {}): TripData => ({
  fromText: 'A', toText: 'B', routeLabel: label,
  route: { coords: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }], distanceKm: 100, durationMin: 90 },
  stops: [aStop()], planIds: [],
  ...over,
});

describe('mergeRemoteTrips', () => {
  beforeEach(() => void setTripOwner('me')); // syncing only happens signed in

  it('adds server trips that this device has never seen', () => {
    const merged = mergeRemoteTrips([{ ...trip('Austin → Dallas'), remoteId: 'r1', savedAt: 1000 }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].routeLabel).toBe('Austin → Dallas');
    expect(merged[0].remoteId).toBe('r1');
  });

  it('lets a newer server copy win over an older local one', () => {
    saveTripToLibrary(trip('Austin → Dallas', { toText: 'local' }));
    const local = listSavedTrips()[0];
    const merged = mergeRemoteTrips([
      { ...trip('Austin → Dallas', { toText: 'server' }), remoteId: 'r1', savedAt: Date.now() + 60_000 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].toText).toBe('server');
    // The local id survives so anything already pointing at this trip still does.
    expect(merged[0].id).toBe(local.id);
  });

  it('keeps a newer local copy but still records where it lives remotely', () => {
    saveTripToLibrary(trip('Austin → Dallas', { toText: 'local' }));
    const merged = mergeRemoteTrips([
      { ...trip('Austin → Dallas', { toText: 'server' }), remoteId: 'r1', savedAt: 1 },
    ]);
    expect(merged[0].toText).toBe('local');
    expect(merged[0].remoteId).toBe('r1');
  });

  it('does not duplicate a trip that exists on both sides', () => {
    saveTripToLibrary(trip('Austin → Dallas'));
    mergeRemoteTrips([{ ...trip('Austin → Dallas'), remoteId: 'r1', savedAt: 500 }]);
    expect(listSavedTrips()).toHaveLength(1);
  });

  it('ignores malformed server rows rather than corrupting the library', () => {
    saveTripToLibrary(trip('Good trip'));
    const merged = mergeRemoteTrips([
      { ...(trip('Broken') as TripData), route: { coords: [], distanceKm: 0, durationMin: 0 }, remoteId: 'r2', savedAt: 9 } as any,
      { ...(trip('Also broken') as TripData), stops: [], remoteId: 'r3', savedAt: 9 } as any,
    ]);
    expect(merged.map((t) => t.routeLabel)).toEqual(['Good trip']);
  });

  it('merges several distinct trips and orders them newest first', () => {
    const merged = mergeRemoteTrips([
      { ...trip('Old one'), remoteId: 'r1', savedAt: 1000 },
      { ...trip('New one'), remoteId: 'r2', savedAt: 5000 },
    ]);
    expect(merged.map((t) => t.routeLabel)).toEqual(['New one', 'Old one']);
  });
});

describe('setRemoteId', () => {
  beforeEach(() => void setTripOwner('me')); // syncing only happens signed in

  it('attaches a server id to a locally saved trip', () => {
    saveTripToLibrary(trip('Austin → Dallas'));
    const { id } = listSavedTrips()[0];
    setRemoteId(id, 'r-123');
    expect(listSavedTrips()[0].remoteId).toBe('r-123');
  });

  it('is a no-op for an id that is not in the library', () => {
    saveTripToLibrary(trip('Austin → Dallas'));
    setRemoteId('nope', 'r-123');
    expect(listSavedTrips()[0].remoteId).toBeUndefined();
  });
});

// Two people, one device. Nothing one account saved may show up for the other.
describe('trips belong to the account that saved them', () => {
  const labels = () => listSavedTrips().map((t) => t.routeLabel).sort();

  it('hides an account\'s trips after signing out, and from the next account', () => {
    setTripOwner('ann');
    saveTripToLibrary(trip('Ann home → Clinic'));
    setTripOwner(null);
    expect(labels()).toEqual([]);
    setTripOwner('bob');
    expect(labels()).toEqual([]);
  });

  it('gives them back when that account returns', () => {
    setTripOwner('ann');
    saveTripToLibrary(trip('Ann home → Clinic'));
    setTripOwner('bob');
    saveTripToLibrary(trip('Bob trip'));
    mergeRemoteTrips([{ ...trip('Bob on his phone'), remoteId: 'b2', savedAt: 5 }]);
    expect(labels()).toEqual(['Bob on his phone', 'Bob trip']);
    setTripOwner('ann');
    expect(labels()).toEqual(['Ann home → Clinic']);
  });

  it('does not let one account change or delete the other\'s trip', () => {
    setTripOwner('ann');
    saveTripToLibrary(trip('Austin → Dallas', { toText: 'ann' }));
    const { id } = listSavedTrips()[0];
    setTripOwner('bob');
    saveTripToLibrary(trip('Austin → Dallas', { toText: 'bob' })); // same label, separate trip
    updateSavedTrip(id, trip('Austin → Dallas', { toText: 'overwritten' }));
    deleteSavedTrip(id);
    mergeRemoteTrips([{ ...trip('Austin → Dallas', { toText: 'bob server' }), remoteId: 'b1', savedAt: Date.now() + 9e4 }]);
    setTripOwner('ann');
    expect(listSavedTrips().map((t) => t.toText)).toEqual(['ann']);
  });

  it('keeps trips saved with nobody signed in available to everybody', () => {
    saveTripToLibrary(trip('Family road trip'));
    setTripOwner('ann');
    expect(labels()).toEqual(['Family road trip']);
    setTripOwner(null);
    expect(labels()).toEqual(['Family road trip']);
  });

  it('hides trips synced before ownership existed until their account signs in', () => {
    // Exactly what an earlier version of the app left behind.
    localStorage.setItem('sidequest-trips-v1', JSON.stringify([
      { ...trip('Synced long ago'), id: 'old', savedAt: 100, remoteId: 'a1' },
      { ...trip('Device only'), id: 'dev', savedAt: 90 },
    ]));
    expect(labels()).toEqual(['Device only']);
    setTripOwner('bob');
    mergeRemoteTrips([{ ...trip('Bob trip'), remoteId: 'b1', savedAt: 50 }]);
    expect(labels()).toEqual(['Bob trip', 'Device only']);
    setTripOwner('ann');
    mergeRemoteTrips([{ ...trip('Synced long ago'), remoteId: 'a1', savedAt: 100 }]);
    expect(labels()).toEqual(['Device only', 'Synced long ago']);
    expect(listSavedTrips().find((t) => t.remoteId === 'a1')?.id).toBe('old');
  });

  it('keeps the trip on screen apart too, and brings one along when signing in', () => {
    saveCurrentTrip(trip('Planned before signing in'));
    expect(setTripOwner('ann')).toBe('signed-in');
    expect(loadCurrentTrip()?.routeLabel).toBe('Planned before signing in');
    expect(setTripOwner('ann')).toBe('same');
    expect(setTripOwner(null)).toBe('left');
    expect(loadCurrentTrip()).toBeNull();
    expect(setTripOwner('bob')).toBe('signed-in');
    expect(loadCurrentTrip()).toBeNull();
    expect(setTripOwner('ann')).toBe('left');
    expect(loadCurrentTrip()?.routeLabel).toBe('Planned before signing in');
  });

  it('knows whose trips to show at startup, before the sign-in service answers', async () => {
    setTripOwner('ann');
    saveTripToLibrary(trip('Ann trip'));
    vi.resetModules();
    const fresh = await import('../tripStore');
    expect(fresh.listSavedTrips().map((t) => t.routeLabel)).toEqual(['Ann trip']);
    expect(fresh.setTripOwner(null)).toBe('left');
    expect(fresh.listSavedTrips()).toEqual([]);
  });
});
