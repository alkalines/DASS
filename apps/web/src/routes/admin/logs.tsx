import { useCallback, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { getLogs } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/logs")({
  component: AdminLogsPage,
});

function detailsText(entry: { details?: unknown }): string {
  if (entry.details === undefined) return "—";
  return typeof entry.details === "string" ? entry.details : JSON.stringify(entry.details);
}

function AdminLogsPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => getLogs(adminFetch), [adminFetch]);
  const { data, error, loading } = useAdminResource(loader, 3_000);
  const [sourceFilter, setSourceFilter] = useState("all");
  const [clientFilter, setClientFilter] = useState("");
  const [copyNotice, setCopyNotice] = useState<string | undefined>(undefined);

  const entries = useMemo(() => {
    const all = data?.entries ?? [];
    return all.filter((entry) => {
      if (sourceFilter !== "all" && entry.source !== sourceFilter) return false;
      if (clientFilter && !(entry.client_id ?? "").includes(clientFilter.trim())) return false;
      return true;
    });
  }, [data, sourceFilter, clientFilter]);

  async function copyRecent() {
    setCopyNotice(undefined);
    const cutoff = Date.now() - 3 * 60_000;
    const recent = (data?.entries ?? [])
      .filter((entry) => (entry.received_at_unix_ms ?? 0) >= cutoff)
      .slice(-100)
      .map((entry) => JSON.stringify(entry))
      .join("\n");
    try {
      await navigator.clipboard.writeText(recent);
      setCopyNotice(`Copied ${recent ? recent.split("\n").length : 0} recent log entries.`);
    } catch {
      setCopyNotice("Copying failed: clipboard permission was denied.");
    }
  }

  return (
    <AdminPageCard title="Logs" description="Bounded in-memory diagnostics (cleared on backend restart). Refreshes every 3 seconds.">
      <div className="space-y-4">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1">
            <Label htmlFor="log-source">Source</Label>
            <select
              id="log-source"
              className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
            >
              <option value="all">All</option>
              <option value="server">Server</option>
              <option value="client">Client</option>
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="log-client">Client ID contains</Label>
            <Input id="log-client" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} placeholder="client_…" />
          </div>
          <Button type="button" variant="outline" onClick={() => void copyRecent()}>
            Copy last 3 minutes (max 100)
          </Button>
        </div>
        {copyNotice ? <p role="status" className="text-sm">{copyNotice}</p> : null}
        {data ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Time</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Level</TableHead>
                <TableHead>Event</TableHead>
                <TableHead>Details</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry, index) => (
                <TableRow key={`${entry.received_at_unix_ms ?? entry.at_unix_ms ?? 0}-${index}`}>
                  <TableCell>{new Date(entry.received_at_unix_ms ?? entry.at_unix_ms ?? 0).toLocaleString()}</TableCell>
                  <TableCell>{entry.source}</TableCell>
                  <TableCell>{entry.level}</TableCell>
                  <TableCell>{entry.event}</TableCell>
                  <TableCell className="max-w-md break-words">{detailsText(entry)}</TableCell>
                </TableRow>
              ))}
              {entries.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5}>No log entries.</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
