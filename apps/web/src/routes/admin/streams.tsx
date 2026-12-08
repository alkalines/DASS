import { useCallback, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, formatTime, useAdminResource } from "@/components/adminShared";
import { disconnectAllSessions, disconnectSession, getStatus, stopStream } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/streams")({
  component: AdminStreamsPage,
});

function AdminStreamsPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => getStatus(adminFetch), [adminFetch]);
  const { data, error, loading, reload } = useAdminResource(loader, 5_000);
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  async function act(action: () => Promise<void>, success: string) {
    setActionError(undefined);
    setNotice(undefined);
    try {
      await action();
      setNotice(success);
      await reload();
    } catch (caught) {
      setActionError(caught);
    }
  }

  return (
    <AdminPageCard title="Streams" description="Live streams and viewer sessions. Stopping a stream or disconnecting a session exposes no media to administrators.">
      <div className="space-y-4">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        <AdminError error={actionError} />
        {notice ? <p role="status" className="text-sm">{notice}</p> : null}
        <div>
          <Button
            type="button"
            variant="destructive"
            onClick={() => void act(() => disconnectAllSessions(adminFetch), "All DASS sessions disconnected.")}
          >
            Disconnect all DASS sessions
          </Button>
        </div>
        {data ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Stream publisher</TableHead>
                <TableHead>Room</TableHead>
                <TableHead>Started</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Viewers</TableHead>
                <TableHead>Pending requests</TableHead>
                <TableHead>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.streams.map((stream) => (
                <TableRow key={stream.publisher_id}>
                  <TableCell>{stream.username}</TableCell>
                  <TableCell>{stream.room_id}</TableCell>
                  <TableCell>{formatTime(stream.started_at_unix_seconds)}</TableCell>
                  <TableCell>{stream.connection_state}</TableCell>
                  <TableCell>
                    {stream.viewers.length === 0 ? (
                      "—"
                    ) : (
                      <span className="flex flex-wrap items-center gap-2">
                        {stream.viewers.map((viewer) => (
                          <span key={viewer.session_id} className="inline-flex items-center gap-1">
                            {viewer.username}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void act(() => disconnectSession(viewer.session_id, adminFetch), "Session disconnected.")}
                            >
                              Disconnect
                            </Button>
                          </span>
                        ))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{stream.pending_view_requests}</TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void act(() => stopStream(stream.publisher_id, adminFetch), "Stream stopped.")}
                    >
                      Stop stream
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {data.streams.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7}>No live streams.</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
