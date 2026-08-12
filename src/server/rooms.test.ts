import { describe, expect, it } from 'vitest';
import { RoomStore, type Room } from './rooms';

/**
 * Room-level behaviour: seating, host authority, and settings.
 *
 * These exercise the layer between the socket handlers and the pure engine,
 * which is where host intent has to survive people coming and going.
 */

function newStore(): RoomStore {
  return new RoomStore(() => {});
}

function seat(store: RoomStore, room: Room, name: string, socket: string): string {
  const result = store.join(room.code, name, socket);
  if (!result.ok) throw new Error(result.error);
  return result.seat.id;
}

describe('host settings', () => {
  it('keeps host choices when players join or leave', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');

    expect(store.updateSettings(room, host.id, { specialBuildSeconds: 60, victoryPoints: 15 })).toBeNull();
    expect(room.settings.specialBuildSeconds).toBe(60);

    // Defaults track the seat count, but must not clobber a deliberate choice.
    seat(store, room, 'Marek', 'sock-1');
    seat(store, room, 'Ines', 'sock-2');
    expect(room.settings.specialBuildSeconds).toBe(60);
    expect(room.settings.victoryPoints).toBe(15);

    store.disconnect('sock-2');
    expect(room.settings.specialBuildSeconds).toBe(60);
    expect(room.settings.victoryPoints).toBe(15);
  });

  it('still moves untouched settings with the seat count', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    expect(room.settings.specialBuildPhase).toBe(false); // 1 seat

    // Only the timer is pinned; the phase toggle should still follow defaults.
    store.updateSettings(room, host.id, { specialBuildSeconds: 45 });
    for (let i = 1; i <= 5; i++) seat(store, room, `P${i}`, `sock-${i}`);

    expect(room.settings.specialBuildPhase).toBe(true); // 6 seats
    expect(room.settings.victoryPoints).toBe(10);
    expect(room.settings.specialBuildSeconds).toBe(45);
  });

  it('carries host choices into the started game and a rematch', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    seat(store, room, 'Marek', 'sock-1');
    store.updateSettings(room, host.id, { specialBuildSeconds: 5 });

    expect(store.start(room, host.id)).toBeNull();
    expect(room.state!.settings.specialBuildSeconds).toBe(5);

    expect(store.rematch(room, host.id)).toBeNull();
    expect(room.settings.specialBuildSeconds).toBe(5);
  });

  it('lets the host retune the build window mid-game', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    for (let i = 1; i <= 5; i++) seat(store, room, `P${i}`, `sock-${i}`);
    store.start(room, host.id);

    expect(store.updateSettings(room, host.id, { specialBuildSeconds: 90 })).toBeNull();
    // Both the lobby copy and the running game's copy move together.
    expect(room.settings.specialBuildSeconds).toBe(90);
    expect(room.state!.settings.specialBuildSeconds).toBe(90);
  });

  it('locks scoring settings once the game has started', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    seat(store, room, 'Marek', 'sock-1');
    store.start(room, host.id);

    expect(store.updateSettings(room, host.id, { victoryPoints: 5 })).toMatch(/only the build window/i);
    expect(room.state!.settings.victoryPoints).toBe(10);
  });

  it('clamps the build window to a sane range', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');

    store.updateSettings(room, host.id, { specialBuildSeconds: 9999 });
    expect(room.settings.specialBuildSeconds).toBe(120);

    store.updateSettings(room, host.id, { specialBuildSeconds: -10 });
    expect(room.settings.specialBuildSeconds).toBe(0);
  });

  it('refuses settings changes from anyone but the host', () => {
    const store = newStore();
    const { room } = store.create('Albert', 'sock-0');
    const guest = seat(store, room, 'Marek', 'sock-1');

    expect(store.updateSettings(room, guest, { specialBuildSeconds: 90 })).toMatch(/only the host/i);
    expect(room.settings.specialBuildSeconds).toBe(25);
  });
});

describe('host authority', () => {
  it('only lets the host start, end, or rematch', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    const guest = seat(store, room, 'Marek', 'sock-1');

    expect(store.start(room, guest)).toMatch(/only the host/i);
    expect(store.start(room, host.id)).toBeNull();
    expect(store.endGame(room, guest)).toMatch(/only the host/i);
    expect(store.endGame(room, host.id)).toBeNull();
    expect(room.state!.endedEarly).toBe(true);
  });

  it('needs at least two players to start', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    expect(store.start(room, host.id)).toMatch(/at least 2/i);
  });

  it('holds a seat through a disconnect mid-game but releases it in the lobby', () => {
    const store = newStore();
    const { room, seat: host } = store.create('Albert', 'sock-0');
    seat(store, room, 'Marek', 'sock-1');

    // In the lobby a disconnect frees the seat.
    store.disconnect('sock-1');
    expect(room.seats).toHaveLength(1);

    seat(store, room, 'Marek', 'sock-2');
    store.start(room, host.id);

    // Mid-game the seat is held so the player can reclaim it.
    store.disconnect('sock-2');
    expect(room.seats).toHaveLength(2);
    expect(room.seats[1].connected).toBe(false);
  });
});
