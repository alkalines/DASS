import type { ReactNode } from "react";
import { HeadContent, Navigate, Outlet, Scripts, createRootRoute, retainSearchParams, useRouterState } from "@tanstack/react-router";
import { CallRoom } from "@/components/callRoom";
import { useWebSession, WebSessionProvider } from "@/client/webSession";
import { AppSidebar } from "@/components/appSidebar";
import { SignIn } from "@/components/signIn";
import { Button } from "@/components/ui/button";
import { buildContentSecurityPolicy, signalingConnectSrcOrigin } from "@/lib/csp";
import { signalingUrlFromEnv } from "@/server/runtimeConfig";
import "../styles.css";

function signalingOriginFromEnv(): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return signalingConnectSrcOrigin(signalingUrlFromEnv(env ?? {}));
}

export const Route = createRootRoute({
  validateSearch: (search: Record<string, unknown>): { room?: string } => {
    const room = Number.isSafeInteger(search.room) ? String(search.room) : search.room;
    return { room: typeof room === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(room) ? room : undefined };
  },
  search: { middlewares: [retainSearchParams(["room"])] },
  headers: ({ ssr }) => ({
    "Content-Security-Policy": buildContentSecurityPolicy(ssr?.nonce, signalingOriginFromEnv()),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  }),
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "DASS" },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <RootDocument>
      <WebSessionProvider>
        <Application />
      </WebSessionProvider>
    </RootDocument>
  );
}

function Application() {
  const { account, signOut } = useWebSession();
  const path = useRouterState({ select: (state) => state.location.pathname.replace(/\/$/, "") });
  const { room = "general" } = Route.useSearch();
  if (!account) return <SignIn />;
  if (account.admin === "setup") {
    if (path !== "/admin/administrators") return <Navigate to="/admin/administrators" replace />;
    return (
      <main className="mx-auto max-w-lg space-y-4 px-4 py-8">
        <Button variant="outline" onClick={() => signOut()}>Sign out</Button>
        <Outlet />
      </main>
    );
  }
  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <AppSidebar />
      <main className="min-w-0">
        <CallRoom room={room} compact={path !== ""} />
        <Outlet />
      </main>
    </div>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
