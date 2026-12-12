import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AdminApiError, createAdminFetch, createAuthorizedAdminFetch, errorMessage, getAdministrators, type FetchLike,
} from "./adminApi";
import { INSECURE_CONTEXT_MESSAGE } from "./browserCapabilities";
import { DassBrowserSession, validateCredentials } from "./browserSession";
import { fetchPublicRuntimeConfig } from "./runtimeConfigClient";
import { forgetAccount, rememberAccount, restoreAccount, type RememberedAccount } from "./rememberedSession";

interface BrowserConnection {
  session: DassBrowserSession;
  signalingUrl: string;
}

interface WebAccount {
  username: string;
  admin: "setup" | "ready" | undefined;
  adminError?: string;
  browser?: BrowserConnection;
  browserError?: string;
  reconnecting?: boolean;
}

interface WebSession {
  account: WebAccount | undefined;
  adminFetch: FetchLike;
  signingIn: boolean;
  signIn: (username: string, password: string, remember: boolean) => Promise<void>;
  signOut: (notice?: string) => void;
  notice: string | undefined;
}

const WebSessionContext = createContext<WebSession | undefined>(undefined);

export function WebSessionProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<WebAccount>();
  const [signingIn, setSigningIn] = useState(false);
  const [notice, setNotice] = useState<string>();
  const cancellation = useRef<AbortController>(undefined);
  const browser = useRef<DassBrowserSession>(undefined);
  const adminAuthorization = useRef<FetchLike>(undefined);
  const remembered = useRef(false);

  const clearSession = useCallback((message?: string) => {
    cancellation.current?.abort();
    cancellation.current = undefined;
    browser.current?.signOut();
    browser.current = undefined;
    adminAuthorization.current = undefined;
    remembered.current = false;
    setAccount(undefined);
    setSigningIn(false);
    setNotice(message);
  }, []);

  const signOut = useCallback((message?: string) => {
    const forget = remembered.current;
    clearSession(message);
    if (!forget) return;
    const controller = new AbortController();
    cancellation.current = controller;
    setSigningIn(true);
    void forgetAccount().catch(() => {
      if (!controller.signal.aborted) setNotice("Signed out locally. The server could not revoke the remembered sign-in.");
    }).finally(() => {
      if (cancellation.current !== controller) return;
      cancellation.current = undefined;
      setSigningIn(false);
    });
  }, [clearSession]);

  const adminFetch = useCallback<FetchLike>(async (path, init) => {
    const authorizedFetch = adminAuthorization.current;
    if (!authorizedFetch) throw new AdminApiError(401, "Administrator sign-in required.");
    const response = await authorizedFetch(path, init).catch((error: unknown) => {
      if (error instanceof AdminApiError && error.status === 401 && adminAuthorization.current === authorizedFetch) {
        signOut("Administrator access changed. Sign in again.");
      }
      throw error;
    });
    if (response.status === 401 && adminAuthorization.current === authorizedFetch) {
      signOut("Administrator access changed. Sign in again.");
    }
    return response;
  }, [signOut]);

  const connectBrowser = useCallback(async (
    authenticate: (session: DassBrowserSession) => Promise<void>,
    signal: AbortSignal,
  ): Promise<BrowserConnection> => {
      const { signalingUrl } = await fetchPublicRuntimeConfig();
      signal.throwIfAborted();
      if (!signalingUrl) throw new Error("The public signaling endpoint is not configured.");
      const session = new DassBrowserSession(signalingUrl);
      browser.current = session;
      await authenticate(session);
      signal.throwIfAborted();
      session.onConnectionClosed = () => {
        setAccount((current) => current && { ...current, reconnecting: true });
        void session.reconnectRetained().then(
          () => {
            if (!signal.aborted) setAccount((current) => current && { ...current, reconnecting: false });
          },
          (error: unknown) => {
            if (signal.aborted) return;
            session.signOut();
            const browserError = errorMessage(error);
            if (!adminAuthorization.current && !remembered.current) {
              signOut(browserError);
              return;
            }
            setAccount((current) => current && { ...current, browser: undefined, browserError, reconnecting: false });
          },
        );
      };
      return { session, signalingUrl };
  }, [signOut]);

  const enterRememberedSession = useCallback((saved: RememberedAccount, signal: AbortSignal) => {
    signal.throwIfAborted();
    remembered.current = true;
    let refresh: Promise<string> | undefined;
    const token = () => {
      refresh ??= restoreAccount(signal).then((restored) => {
        if (!restored || restored.username !== saved.username) throw new AdminApiError(401, "Your remembered account changed.");
        return restored.token;
      }).finally(() => { refresh = undefined; });
      return refresh;
    };
    const admin = saved.is_admin ? "ready" : undefined;
    if (admin) {
      adminAuthorization.current = createAuthorizedAdminFetch(async () => `Bearer ${await token()}`, signal);
    }
    setAccount({ username: saved.username, admin });
    void connectBrowser((session) => session.signInWithToken(saved.username, token), signal).then(
      (connection) => {
        if (!signal.aborted) setAccount({ username: saved.username, admin, browser: connection });
      },
      (error: unknown) => {
        if (!signal.aborted) setAccount({ username: saved.username, admin, browserError: errorMessage(error) });
      },
    );
  }, [connectBrowser]);

  useEffect(() => {
    function restore() {
      if (!globalThis.isSecureContext || cancellation.current) return;
      const controller = new AbortController();
      const { signal } = controller;
      cancellation.current = controller;
      setSigningIn(true);
      let entered = false;
      void restoreAccount(signal).then((saved) => {
        if (saved && !signal.aborted) {
          entered = true;
          enterRememberedSession(saved, signal);
        }
      }).catch(() => undefined).finally(() => {
        if (signal.aborted) return;
        setSigningIn(false);
        // A restore that entered no session must release the in-flight slot:
        // the ordinary signed-out load resolves with no saved account (204),
        // and leaving the controller set would silently block manual sign-in.
        if (!entered && cancellation.current === controller) cancellation.current = undefined;
      });
    }
    const onPageHide = () => clearSession();
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) restore(); };
    restore();
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      clearSession();
    };
  }, [clearSession, enterRememberedSession]);

  async function signIn(username: string, password: string, remember: boolean) {
    // Never fail silently here: the form clears the password afterwards, so a
    // silent return would look like the click did nothing at all.
    if (cancellation.current) throw new Error("A sign-in or session restore is already in progress. Wait for it to finish, then try again.");
    validateCredentials(username, password);
    if (!globalThis.isSecureContext) throw new Error(INSECURE_CONTEXT_MESSAGE);
    const controller = new AbortController();
    cancellation.current = controller;
    const { signal } = controller;
    setSigningIn(true);
    setNotice(undefined);
    const connectWithPassword = () => connectBrowser((session) => session.signIn(username, password), signal);

    try {
      if (remember) {
        try {
          const saved = await rememberAccount(username, password, signal);
          enterRememberedSession(saved, signal);
          return;
        } catch (error) {
          // Initial setup credentials must never produce a persistent session.
          if (!(error instanceof AdminApiError && error.status === 409)) throw error;
        }
      }
      const authorizedFetch = createAdminFetch(username, password, signal);
      let adminResult;
      let adminUnavailable: unknown;
      try {
        adminResult = await getAdministrators(authorizedFetch);
      } catch (error) {
        if (!(error instanceof AdminApiError && error.status === 401)) adminUnavailable = error;
      }
      signal.throwIfAborted();

      if (adminResult) {
        adminAuthorization.current = authorizedFetch;
        const admin = adminResult.must_change_password ? "setup" : "ready";
        setAccount({ username, admin });
        if (admin === "ready") {
          void connectWithPassword().then(
            (connection) => {
              if (!signal.aborted) setAccount({ username, admin, browser: connection });
            },
            (error: unknown) => {
              if (!signal.aborted) setAccount({ username, admin, browserError: errorMessage(error) });
            },
          );
        }
      } else {
        try {
          const connection = await connectWithPassword();
          signal.throwIfAborted();
          setAccount({
            username,
            admin: undefined,
            adminError: adminUnavailable ? errorMessage(adminUnavailable) : undefined,
            browser: connection,
          });
        } catch (error) {
          throw adminUnavailable ?? error;
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        signOut();
        throw error;
      }
    } finally {
      if (cancellation.current === controller) setSigningIn(false);
    }
  }

  return (
    <WebSessionContext.Provider value={{ account, adminFetch, signingIn, signIn, signOut, notice }}>
      {children}
    </WebSessionContext.Provider>
  );
}

export function useWebSession(): WebSession {
  const session = useContext(WebSessionContext);
  if (!session) throw new Error("Web session provider is missing.");
  return session;
}
