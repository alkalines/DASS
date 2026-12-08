import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { getSettings, saveSettings } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/admin/settings")({
  component: AdminSettingsPage,
});

function AdminSettingsPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => getSettings(adminFetch), [adminFetch]);
  const { data, error, loading, reload } = useAdminResource(loader);
  const [values, setValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (data) setValues({ ...data.saved });
  }, [data]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    setNotice(undefined);
    try {
      await saveSettings(values, adminFetch);
      setNotice("Settings saved to the backend database.");
      await reload();
    } catch (caught) {
      setFormError(caught);
    }
  }

  const readOnly = new Set(data?.read_only ?? []);

  return (
    <AdminPageCard title="Settings" description="Backend configuration stored in SQLite. Saved values take effect after a backend restart.">
      <div className="space-y-4">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        <AdminError error={formError} />
        {data?.restart_required ? (
          <p role="status" className="rounded-md border px-3 py-2 text-sm">
            Saved settings differ from the running backend. Restart the backend to apply them.
          </p>
        ) : null}
        {notice ? <p role="status" className="text-sm">{notice}</p> : null}
        {data ? (
          <form onSubmit={(event) => void onSubmit(event)} className="grid max-w-2xl gap-3">
            {Object.keys(data.saved).sort().map((key) => {
              const differs = data.active[key] !== undefined && data.active[key] !== data.saved[key];
              return (
                <div key={key} className="grid gap-1">
                  <Label htmlFor={`setting-${key}`}>
                    {key}
                    {readOnly.has(key) ? <span className="ml-2 text-xs text-muted-foreground">(read-only)</span> : null}
                    {differs ? (
                      <span className="ml-2">
                        <Badge variant="secondary">running: {data.active[key]}</Badge>
                      </span>
                    ) : null}
                  </Label>
                  <Input
                    id={`setting-${key}`}
                    value={values[key] ?? data.saved[key] ?? ""}
                    onChange={(e) => setValues((current) => ({ ...current, [key]: e.target.value }))}
                    disabled={readOnly.has(key)}
                    autoComplete="off"
                  />
                </div>
              );
            })}
            <div>
              <Button type="submit">Save settings</Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Backend validation errors are shown exactly as returned. After saving, restart the backend; this page
              reports restart-required state until saved and running values match.
            </p>
          </form>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
