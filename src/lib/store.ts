// Paper Duel — state store.
// Paper trading — no real funds, no on-chain transactions.
// Persists the active duel in localStorage and syncs it across tabs of the
// same browser via BroadcastChannel ("paper-duel"), with a `storage` event
// fallback, so two tabs stay in sync in under a second.
//
// The persistence layer is behind the DuelStoreAdapter interface: swap the
// default adapter (e.g. for Firebase) without changing the UI or engine.
// `subscribe(cb)` notifies callers whenever a duel changes in any tab.

import type { Duel } from './duel.ts';

export const DUEL_CHANNEL = 'paper-duel';
const STORAGE_PREFIX = 'paper-duel:duel:';

/** Persistence adapter — implement this to back duels with a backend. */
export interface DuelStoreAdapter {
  load(code: string): Duel | null;
  save(duel: Duel): void;
  list(): Duel[];
  remove(code: string): void;
}

function storageKey(code: string): string {
  return `${STORAGE_PREFIX}${code.toUpperCase()}`;
}

/** localStorage adapter with an in-memory fallback (SSR / Node / tests). */
export class LocalStorageDuelStore implements DuelStoreAdapter {
  private memory = new Map<string, Duel>();

  private get storage(): Storage | null {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  }

  load(code: string): Duel | null {
    const key = storageKey(code);
    const store = this.storage;
    if (store) {
      try {
        const raw = store.getItem(key);
        if (!raw) return null;
        return JSON.parse(raw) as Duel;
      } catch {
        return null;
      }
    }
    return this.memory.get(key.toUpperCase()) ?? null;
  }

  save(duel: Duel): void {
    const key = storageKey(duel.code);
    const store = this.storage;
    if (store) {
      try {
        store.setItem(key, JSON.stringify(duel));
        return;
      } catch {
        // Storage full/blocked — fall through to memory.
      }
    }
    this.memory.set(key.toUpperCase(), duel);
  }

  list(): Duel[] {
    const store = this.storage;
    const out: Duel[] = [];
    if (store) {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && key.startsWith(STORAGE_PREFIX)) {
          try {
            const raw = store.getItem(key);
            if (raw) out.push(JSON.parse(raw) as Duel);
          } catch {
            // Skip corrupt entries.
          }
        }
      }
      return out;
    }
    return [...this.memory.values()];
  }

  remove(code: string): void {
    const key = storageKey(code);
    this.storage?.removeItem(key);
    this.memory.delete(key.toUpperCase());
  }
}

/** The active adapter. Replace via setDuelStoreAdapter() to use a backend. */
let adapter: DuelStoreAdapter = new LocalStorageDuelStore();

export function setDuelStoreAdapter(next: DuelStoreAdapter): void {
  adapter = next;
}

export function getDuelStoreAdapter(): DuelStoreAdapter {
  return adapter;
}

export function loadDuel(code: string): Duel | null {
  return adapter.load(code);
}

export function saveDuel(duel: Duel): void {
  adapter.save(duel);
  broadcastDuel(duel);
}

export function listDuels(): Duel[] {
  return adapter.list();
}

export function removeDuel(code: string): void {
  adapter.remove(code);
  broadcast({ type: 'duel-removed', code: code.toUpperCase() });
}

// ---------------------------------------------------------------------------
// Cross-tab sync
// ---------------------------------------------------------------------------

type DuelMessage =
  | { type: 'duel-updated'; duel: Duel }
  | { type: 'duel-removed'; code: string };

type DuelListener = (duel: Duel) => void;

const listeners = new Set<DuelListener>();
let channel: BroadcastChannel | null = null;
let storageListenerAttached = false;

function getChannel(): BroadcastChannel | null {
  if (channel) return channel;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(DUEL_CHANNEL);
      channel.onmessage = (event: MessageEvent<DuelMessage>) => {
        handleMessage(event.data);
      };
    }
  } catch {
    channel = null;
  }
  return channel;
}

function broadcast(message: DuelMessage): void {
  getChannel()?.postMessage(message);
}

function broadcastDuel(duel: Duel): void {
  broadcast({ type: 'duel-updated', duel });
  // Notify listeners in this tab too — the local save is also an update.
  notifyLocal(duel);
}

function handleMessage(message: DuelMessage): void {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'duel-updated') {
    // Persist what the other tab sent (single source of truth per tab is
    // its own storage, but the incoming copy is identical by construction).
    try {
      adapter.save(message.duel);
    } catch {
      // Ignore persistence errors on incoming sync.
    }
    notifyLocal(message.duel);
  } else if (message.type === 'duel-removed') {
    adapter.remove(message.code);
  }
}

function notifyLocal(duel: Duel): void {
  for (const cb of listeners) {
    try {
      cb(duel);
    } catch {
      // One bad listener must not break the rest.
    }
  }
}

function attachStorageListener(): void {
  if (storageListenerAttached) return;
  storageListenerAttached = true;
  try {
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event: StorageEvent) => {
        if (!event.key?.startsWith(STORAGE_PREFIX) || !event.newValue) return;
        try {
          notifyLocal(JSON.parse(event.newValue) as Duel);
        } catch {
          // Ignore corrupt entries.
        }
      });
    }
  } catch {
    // No window — nothing to attach.
  }
}

/**
 * Subscribe to duel updates (from this tab and from other tabs).
 * Returns an unsubscribe function.
 */
export function subscribe(cb: DuelListener): () => void {
  getChannel();
  attachStorageListener();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      channel?.close();
      channel = null;
    }
  };
}
