// Browser E2EE identity persistence (task 4.3 decision).
//
// Decision: persist the device identity as a non-extractable CryptoKey
// object in IndexedDB (structured clone), exactly like the plugin's
// DassIdentityStore in plugins/dass/e2eeIdentity.ts, plus peer pins.
// The private key is never exported, never serialized to JSON, and
// never placed in localStorage; passwords are never stored here at
// all. If IndexedDB is unavailable the store falls back to memory only
// (ephemeral per-tab identity): peers then see a first-contact key on
// the next visit and changed-key handling applies. That consequence is
// deliberate and fail-visible, never a silent reuse of another anchor.

import {
  type E2eeIdentity,
  generateIdentity,
  identityFingerprint,
  type IdentityStore,
  importIdentityKey,
  type PinnedIdentity,
} from "./spike/e2ee";

export interface KeyValueBackend {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

const DEVICE_KEY = "DASS_e2eeDevice_v1";
const PIN_PREFIX = "DASS_e2eePin_v1/";

let writeQueue: Promise<void> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

/** Same semantics as plugins/dass/e2eeIdentity.ts DassIdentityStore. */
export class BrowserIdentityStore implements IdentityStore {
  constructor(private readonly backend: KeyValueBackend) {}

  async readPeer(scope: string): Promise<PinnedIdentity | undefined> {
    const pin = await this.backend.get(`${PIN_PREFIX}${scope}`);
    if (pin === undefined) return undefined;
    if (typeof pin !== "object" || pin === null) throw new Error("Invalid DASS identity pin.");
    const { key, fingerprint, verified } = pin as PinnedIdentity;
    if (typeof key !== "string" || typeof fingerprint !== "string" || typeof verified !== "boolean") {
      throw new Error("Invalid DASS identity pin.");
    }
    return { key, fingerprint, verified };
  }

  writePeer(scope: string, pin: PinnedIdentity): Promise<void> {
    return serialize(() => this.backend.set(`${PIN_PREFIX}${scope}`, { key: pin.key, fingerprint: pin.fingerprint, verified: pin.verified }));
  }

  async readDevice() {
    const stored = await this.backend.get(DEVICE_KEY);
    if (stored === undefined) return undefined;
    if (typeof stored !== "object" || stored === null) throw new Error("Invalid DASS device identity.");
    const { publicKey, privateKey } = stored as { publicKey?: unknown; privateKey?: unknown };
    if (typeof publicKey !== "string" || !(privateKey instanceof CryptoKey)) throw new Error("Invalid DASS device identity.");
    return { publicKey, privateKey };
  }

  writeDevice(identity: { publicKey: string; privateKey: CryptoKey }): Promise<void> {
    return serialize(() => this.backend.set(DEVICE_KEY, { publicKey: identity.publicKey, privateKey: identity.privateKey }));
  }
}

const identities = new WeakMap<IdentityStore, Promise<E2eeIdentity>>();

/** Load or create the device identity once. Persistence is best-effort. */
export function deviceIdentity(store: IdentityStore): Promise<E2eeIdentity> {
  // A first watch and a simultaneous share must not generate different keys.
  let identity = identities.get(store);
  if (!identity) {
    identity = loadIdentity(store).catch(error => {
      identities.delete(store);
      throw error;
    });
    identities.set(store, identity);
  }
  return identity;
}

async function loadIdentity(store: IdentityStore): Promise<E2eeIdentity> {
  const stored = await store.readDevice().catch(() => undefined);
  if (stored) {
    return {
      publicKey: stored.publicKey,
      fingerprint: await identityFingerprint(stored.publicKey),
      privateKey: stored.privateKey,
      publicKeyCrypto: await importIdentityKey(stored.publicKey),
    };
  }
  const identity = await generateIdentity();
  await store.writeDevice({ publicKey: identity.publicKey, privateKey: identity.privateKey }).catch(() => {});
  return identity;
}

// ---------------------------------------------------------------------------
// IndexedDB backend (browser). Structured clone preserves CryptoKey
// objects; values are never JSON-serialized.

const DB_NAME = "dass-web-e2ee-v1";
const STORE_NAME = "kv";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed."));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

export class IndexedDbBackend implements KeyValueBackend {
  constructor(private readonly database: Promise<IDBDatabase> = openDatabase()) {}

  async get(key: string): Promise<unknown> {
    const db = await this.database;
    return requestToPromise(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key));
  }

  async set(key: string, value: unknown): Promise<void> {
    const db = await this.database;
    await requestToPromise(db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put(value, key));
  }

  async del(key: string): Promise<void> {
    const db = await this.database;
    await requestToPromise(db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(key));
  }
}

/** In-memory backend: ephemeral identity for one tab/session (fallback). */
export class MemoryBackend implements KeyValueBackend {
  readonly values = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return this.values.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
  async del(key: string): Promise<void> {
    this.values.delete(key);
  }
}

export function createBrowserIdentityStore(): BrowserIdentityStore {
  if (typeof indexedDB !== "undefined") {
    try {
      return new BrowserIdentityStore(new IndexedDbBackend());
    } catch {
      // Fall through to the ephemeral store below.
    }
  }
  return new BrowserIdentityStore(new MemoryBackend());
}

let cachedStore: BrowserIdentityStore | undefined;

export function browserIdentityStore(): BrowserIdentityStore {
  cachedStore ??= createBrowserIdentityStore();
  return cachedStore;
}
