// Reference-counted live subscriptions (RFC 0003 sections 6, 7 and 11.5): one
// record per key (a row, a collection scope) however many hooks hold it.
// Ported from 4.1's registry (4.1 `src/client/QuickdrawProvider.tsx:25-68`)
// with two changes:
//
// - the last release closes the record a tick later, unless it is acquired
//   again first, so React's strict mode (which mounts effects twice) and a
//   remount keep the subscription instead of ending and starting it. Until
//   it is closed the record counts as held: held again within the tick, it
//   goes on and asks for nothing, so it has to hear what arrives meanwhile;
// - nothing is cleared when the connection drops. Records outlive a
//   disconnect, and their store subscribes them again on the next connect,
//   from the revisions it holds; 4.1 cleared every record on a disconnect
//   (4.1 `src/client/QuickdrawProvider.tsx:326-330`) and loaded
//   everything again.
//
// React-free.

/** A record held by one user of it: the record, whether this acquisition made it, and the release. */
export interface Holding<Entry> {
  readonly entry: Entry;
  readonly isNew: boolean;
  /** Ends this holding. Calling it again does nothing. */
  release(): void;
}

/** The records of one store, by key. */
export interface Registry<Entry> {
  /** Holds the record of `key`, made with `open` when there is none. */
  acquire(key: string, open: () => Entry): Holding<Entry>;
  /** The record of `key` until it is closed, a tick after its last holding ended. */
  get(key: string): Entry | undefined;
  /** Every record not closed yet. */
  held(): Entry[];
  /**
   * Closes every record nobody holds, without waiting for its tick to end,
   * and returns those held: for what the connection's life does to all of
   * them (another user's hello, a new socket). Held again within its tick, a
   * record that did not reach would go on with the last user's state, or be
   * asked for by nobody.
   */
  settled(): Entry[];
}

interface Slot<Entry> {
  readonly entry: Entry;
  refs: number;
  closing: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Creates a registry. `close` runs for a record a tick after its last
 * holding ended, unless it was acquired again meanwhile.
 */
export function createRegistry<Entry>(close: (entry: Entry, key: string) => void): Registry<Entry> {
  const slots = new Map<string, Slot<Entry>>();

  function end(key: string, slot: Slot<Entry>): void {
    clearTimeout(slot.closing);
    slot.closing = undefined;
    if (slot.refs === 0 && slots.get(key) === slot) {
      slots.delete(key);
      close(slot.entry, key);
    }
  }

  function release(key: string, slot: Slot<Entry>): void {
    slot.refs -= 1;
    if (slot.refs === 0) {
      slot.closing = setTimeout(() => {
        end(key, slot);
      }, 0);
    }
  }

  const held = (): Entry[] => [...slots.values()].map((slot) => slot.entry);

  return Object.freeze({
    acquire(key: string, open: () => Entry): Holding<Entry> {
      let slot = slots.get(key);
      const isNew = slot === undefined;
      if (slot === undefined) {
        slot = { entry: open(), refs: 0, closing: undefined };
        slots.set(key, slot);
      }
      clearTimeout(slot.closing);
      slot.closing = undefined;
      slot.refs += 1;
      const current = slot;
      let released = false;
      return {
        entry: current.entry,
        isNew,
        release: () => {
          if (!released) {
            released = true;
            release(key, current);
          }
        },
      };
    },
    get: (key: string): Entry | undefined => slots.get(key)?.entry,
    held,
    settled(): Entry[] {
      for (const [key, slot] of [...slots]) {
        end(key, slot);
      }
      return held();
    },
  });
}
