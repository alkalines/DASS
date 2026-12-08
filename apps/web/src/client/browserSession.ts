// Browser session: DASS-account sign-in over WSS and room directory.
// Mirrors the plugin session rules that matter in a browser:
// - the password is held in memory only for this tab session and is
//   cleared on sign-out; it is never written to web storage or cookies;
// - one signaling request in flight at a time (SpikeSignaling enforces);
// - reconnect after a drop is bounded (fixed delay ladder, re-login),
//   and never silently re-subscribes or re-publishes media.

import type { BrowserSocket } from "./spike/signaling";
import { SpikeSignaling } from "./spike/signaling";

export interface DirectoryPublisher {
  publisherId: string;
  displayName: string;
}

const IDENTIFIER = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidIdentifier(value: string): boolean {
  return IDENTIFIER.test(value);
}

export function validateCredentials(username: string, password: string): void {
  if (!isValidIdentifier(username)) throw new Error("Enter a valid DASS username (letters, digits, _ or -, up to 64 characters).");
  const passwordBytes = new TextEncoder().encode(password).byteLength;
  if (!password || password.includes("\0") || passwordBytes > 512) {
    throw new Error("Enter your DASS password.");
  }
}

export function validateRoomId(roomId: string): void {
  if (!isValidIdentifier(roomId)) throw new Error("Enter a valid room name (letters, digits, _ or -, up to 64 characters).");
}

/** Derive the backend origin SpikeSignaling expects from a configured signaling URL. */
export function backendOriginFromSignalingUrl(signalingUrl: string): string {
  const url = new URL(signalingUrl);
  if (url.protocol === "wss:") url.protocol = "https:";
  else if (url.protocol === "ws:") url.protocol = "http:";
  url.pathname = "/";
  url.search = "";
  url.hash = "";
  return url.origin;
}

export type SocketFactory = (url: string, protocol: string) => BrowserSocket;

export const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

type BrowserAuthentication = { username: string } & ({ password: string } | { token: () => Promise<string> });

export class DassBrowserSession {
  private credentials: BrowserAuthentication | undefined;
  private signaling: SpikeSignaling | undefined;
  private abortController = new AbortController();
  /** Fired when the directory signaling connection closes. */
  onConnectionClosed: (() => void) | undefined;

  constructor(
    private readonly signalingUrl: string,
    private readonly createSocket?: SocketFactory,
    readonly stunUrl?: string,
  ) {}

  get signedIn(): boolean {
    return this.credentials !== undefined && this.signaling !== undefined && !this.signaling.closed.aborted;
  }

  get username(): string | undefined {
    return this.credentials?.username;
  }

  /** Test/support introspection: whether a password is currently retained in memory. */
  hasRetainedPassword(): boolean {
    return Boolean(this.credentials && "password" in this.credentials && this.credentials.password);
  }

  private async connectWith(credentials: BrowserAuthentication, signal: AbortSignal): Promise<SpikeSignaling> {
    const authentication = "token" in credentials
      ? { credential: `web:${await credentials.token()}` }
      : { username: credentials.username, password: credentials.password };
    return SpikeSignaling.connect({
      experimental: true,
      backendUrl: backendOriginFromSignalingUrl(this.signalingUrl),
      ...authentication,
      signal,
      createSocket: this.createSocket,
    });
  }

  async signIn(username: string, password: string): Promise<void> {
    validateCredentials(username, password);
    await this.start({ username, password });
  }

  async signInWithToken(username: string, token: () => Promise<string>): Promise<void> {
    await this.start({ username, token });
  }

  private async start(credentials: BrowserAuthentication): Promise<void> {
    this.signOut();
    this.abortController = new AbortController();
    await this.authenticate(credentials, this.abortController.signal);
  }

  private async authenticate(credentials: BrowserAuthentication, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const signaling = await this.connectWith(credentials, signal);
    if (signal.aborted) {
      signaling.close();
      signal.throwIfAborted();
    }
    this.credentials = credentials;
    this.signaling = signaling;
    signaling.closed.addEventListener(
      "abort",
      () => {
        if (this.signaling === signaling) this.onConnectionClosed?.();
      },
      { once: true },
    );
  }

  /** Fresh authenticated signaling for one media operation (watch/share owns it). */
  async connectFresh(signal: AbortSignal): Promise<SpikeSignaling> {
    if (!this.credentials) throw new Error("Sign in with your DASS account first.");
    return this.connectWith(this.credentials, signal);
  }

  async fetchDirectory(roomId: string): Promise<DirectoryPublisher[]> {
    validateRoomId(roomId);
    if (!this.signaling || this.signaling.closed.aborted) throw new Error("The DASS connection is closed. Sign in again.");
    const response = await this.signaling.request({ type: "directory", room_id: roomId }, "directory");
    if (response.type !== "directory") throw new Error("Unexpected directory response from the DASS backend.");
    return response.publishers.map((publisher) => ({
      publisherId: publisher.publisher_id,
      displayName: publisher.display_name,
    }));
  }

  /**
   * Bounded reconnect with re-login: retries sign-in up to the delay
   * ladder length, then gives up. The delay function is injectable for
   * tests. Authentication rejection is surfaced immediately without
   * retrying (wrong/revoked credentials will not heal by waiting),
   * except the plugin's replay case, which is also surfaced as-is.
   */
  /** Bounded reconnect using the credentials retained in memory. */
  async reconnectRetained(
    sleep?: (ms: number) => Promise<void>,
  ): Promise<void> {
    if (!this.credentials) throw new Error("Cannot reconnect after sign-out.");
    return this.reconnect(this.credentials, sleep);
  }

  private async reconnect(
    credentials: BrowserAuthentication,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ): Promise<void> {
    const { signal } = this.abortController;
    let lastError: unknown;
    for (let attempt = 0; attempt <= RECONNECT_DELAYS_MS.length; attempt++) {
      try {
        await this.authenticate(credentials, signal);
        return;
      } catch (error) {
        signal.throwIfAborted();
        lastError = error;
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "rejected:unauthorized") throw error;
        if (attempt >= RECONNECT_DELAYS_MS.length) break;
        await sleep(RECONNECT_DELAYS_MS[attempt]!);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not reconnect to the DASS backend.");
  }

  /** Close signaling and forget the in-memory password. Idempotent. */
  signOut(): void {
    const signaling = this.signaling;
    this.signaling = undefined;
    this.credentials = undefined;
    this.abortController.abort();
    signaling?.close();
  }

  /** True when the retained credentials produced an authentication rejection. */
  forgetCredentials(): void {
    this.signOut();
  }
}
