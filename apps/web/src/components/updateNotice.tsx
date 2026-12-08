import { useEffect, useState } from "react";
import { getVersion } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";

// Release version + update notice (task 3.2). The version comes from the
// proxied Rust /admin/api/version; the GitHub check runs server-side in
// dass-web via /api/update-check (see src/server/updateCheck.ts), so the
// app CSP needs no api.github.com allowance. All failures are silent,
// like the embedded panel's updates.js, except an available update.
export function UpdateNotice() {
  const { adminFetch } = useWebSession();
  const [message, setMessage] = useState<string | undefined>(undefined);
  const [updateUrl, setUpdateUrl] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { version } = await getVersion(adminFetch);
        if (cancelled) return;
        setMessage(`Backend version: ${version}`);
        const response = await fetch(`/api/update-check?version=${encodeURIComponent(version)}`, {
          credentials: "omit",
        });
        if (!response.ok || cancelled) return;
        const update = (await response.json()) as { updateAvailable?: boolean; version?: string; url?: string };
        if (update.updateAvailable && update.version) {
          setMessage(`Backend version: ${version}. Update available: ${update.version}`);
          if (update.url) setUpdateUrl(update.url);
        }
      } catch {
        // Silent, matching updates.js behavior.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [adminFetch]);

  if (!message) return null;
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {message}{" "}
      {updateUrl ? (
        <a href={updateUrl} target="_blank" rel="noreferrer" className="underline">
          Release page
        </a>
      ) : null}
    </p>
  );
}
