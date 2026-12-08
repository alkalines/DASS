import { useCallback } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { getStatus } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/rooms")({
  component: AdminRoomsPage,
});

function AdminRoomsPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => getStatus(adminFetch), [adminFetch]);
  const { data, error, loading } = useAdminResource(loader, 5_000);

  return (
    <AdminPageCard title="Rooms" description="Read-only live room membership. Rooms grant no media access to administrators.">
      <div className="space-y-3">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        {data ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Room</TableHead>
                <TableHead>Members</TableHead>
                <TableHead>Publishers</TableHead>
                <TableHead>Viewers</TableHead>
                <TableHead>Others</TableHead>
                <TableHead>Streams</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rooms.map((room) => (
                <TableRow key={room.room_id}>
                  <TableCell>{room.room_id}</TableCell>
                  <TableCell>{room.members}</TableCell>
                  <TableCell>{room.publishers.join(", ") || "—"}</TableCell>
                  <TableCell>{room.viewers.join(", ") || "—"}</TableCell>
                  <TableCell>{room.others.join(", ") || "—"}</TableCell>
                  <TableCell>{room.streams.join(", ") || "—"}</TableCell>
                </TableRow>
              ))}
              {data.rooms.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6}>No live rooms.</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
