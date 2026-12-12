import { useCallback, useEffect, useState, type ReactNode } from "react";
import { errorMessage } from "@/client/adminApi";

export function AdminPageCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="admin-page">
      <header className="border-b px-4 py-4 sm:px-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </header>
      <div className="min-w-0 p-4 sm:p-6">{children}</div>
    </section>
  );
}

export function AdminError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
      {errorMessage(error)}
    </p>
  );
}

export function AdminLoading() {
  return <p className="text-sm text-muted-foreground">Loading…</p>;
}

export interface AsyncResource<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
}

export function useAdminResource<T>(loader: () => Promise<T>, intervalMs?: number): AsyncResource<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const result = await loader();
      setData(result);
      setError(undefined);
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
    // loader identity is stable per page via useCallback in callers or inline
    // primitive closures; re-running on interval uses the latest via refetch below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await loader();
        if (!cancelled) {
          setData(result);
          setError(undefined);
        }
      } catch (caught) {
        if (!cancelled) setError(caught);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    if (!intervalMs) return () => { cancelled = true; };
    const timer = setInterval(() => {
      void reload();
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // Initial load once per mount; reload() handles later refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs]);

  return { data, error, loading, reload };
}

export function formatTime(unixSeconds: number | undefined): string {
  if (unixSeconds === undefined) return "—";
  return new Date(unixSeconds * 1000).toLocaleString();
}
