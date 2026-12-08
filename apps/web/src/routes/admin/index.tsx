import { useCallback } from "react";
import { Link } from "@tanstack/react-router";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { UpdateNotice } from "@/components/updateNotice";
import { getStatus } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/")({
  component: AdminOverviewPage,
});

function AdminOverviewPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => getStatus(adminFetch), [adminFetch]);
  const { data, error, loading } = useAdminResource(loader, 5_000);

  return (
    <AdminPageCard title="Overview" description="Live DASS status from the Rust backend. Administrators see status only — never stream media.">
      <div className="space-y-4">
        <UpdateNotice />
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        {data ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">{data.users.length} signed-in user(s)</Badge>
              <Badge variant="secondary">{data.rooms.length} room(s)</Badge>
              <Badge variant="secondary">{data.streams.length} live stream(s)</Badge>
              <Badge variant={data.watch_available ? "default" : "outline"}>
                Browser watching {data.watch_available ? "available" : "not available from this backend"}
              </Badge>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Room</TableHead>
                  <TableHead>Publishing</TableHead>
                  <TableHead>Watching</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.users.flatMap((user) =>
                  user.connections.map((connection) => (
                    <TableRow key={connection.session_id}>
                      <TableCell>{user.username}</TableCell>
                      <TableCell>{connection.role}</TableCell>
                      <TableCell>{connection.room_id}</TableCell>
                      <TableCell>{user.publishing.join(", ") || "—"}</TableCell>
                      <TableCell>{user.watching.join(", ") || "—"}</TableCell>
                    </TableRow>
                  )),
                )}
                {data.users.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5}>No signed-in users.</TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
            <p className="text-sm text-muted-foreground">
              Manage users in <Link to="/admin/users" className="underline">Users</Link>, live streams in{" "}
              <Link to="/admin/streams" className="underline">Streams</Link>, and settings in{" "}
              <Link to="/admin/settings" className="underline">Settings</Link>.
            </p>
          </>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
