import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AdminApiError, createAdminFetch, errorMessage, getAdministrators, type FetchLike } from "./adminApi";
import { INSECURE_CONTEXT_MESSAGE } from "./browserCapabilities";
import { DassBrowserSession, validateCredentials } from "./browserSession";
import { fetchPublicRuntimeConfig } from "./runtimeConfigClient";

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
  signIn: (username: string, password: string) => Promise<void>;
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

  const signOut = useCallback((message?: string) => {
    cancellation.current?.abort();
    cancellation.current = undefined;
    browser.current?.signOut();
    browser.current = undefined;
    adminAuthorization.current = undefined;
    setAccount(undefined);
    setSigningIn(false);
    setNotice(message);
  }, []);

  useEffect(() => {
    const onPageHide = () => signOut();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [signOut]);

  const adminFetch = useCallback<FetchLike>(async (path, init) => {
    const authorizedFetch = adminAuthorization.current;
    if (!authorizedFetch) throw new AdminApiError(401, "Administrator sign-in required.");
    const response = await authorizedFetch(path, init);
    if (response.status === 401 && adminAuthorization.current === authorizedFetch) {
      signOut("Administrator access changed. Sign in again.");
    }
    return response;
  }, [signOut]);

  async function signIn(username: string, password: string) {
    if (cancellation.current) return;
    validateCredentials(username, password);
    if (!globalThis.isSecureContext) throw new Error(INSECURE_CONTEXT_MESSAGE);
    const controller = new AbortController();
    cancellation.current = controller;
    const { signal } = controller;
    setSigningIn(true);
    setNotice(undefined);

    async function connectBrowser(): Promise<BrowserConnection> {
      const { signalingUrl } = await fetchPublicRuntimeConfig();
      signal.throwIfAborted();
      if (!signalingUrl) throw new Error("The public signaling endpoint is not configured.");
      const session = new DassBrowserSession(signalingUrl);
      browser.current = session;
      await session.signIn(username, password);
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
            if (!adminAuthorization.current) {
              signOut(browserError);
              return;
            }
            setAccount((current) => current && { ...current, browser: undefined, browserError, reconnecting: false });
          },
        );
      };
      return { session, signalingUrl };
    }

    try {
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
          void connectBrowser().then(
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
          const connection = await connectBrowser();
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
