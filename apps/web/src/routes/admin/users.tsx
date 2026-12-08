import { useCallback, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { listUsers, removeUser, saveUser } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/users")({
  component: AdminUsersPage,
});

function AdminUsersPage() {
  const { adminFetch } = useWebSession();
  const loader = useCallback(() => listUsers(adminFetch), [adminFetch]);
  const { data, error, loading, reload } = useAdminResource(loader);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [editing, setEditing] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    setNotice(undefined);
    try {
      await saveUser(username.trim(), {
        password: password ? password : null,
        display_name: displayName.trim() ? displayName.trim() : null,
      }, adminFetch);
      setPassword("");
      setEditing(undefined);
      setNotice("User saved. Existing sessions disconnected.");
      await reload();
    } catch (caught) {
      setFormError(caught);
    }
  }

  function startEdit(name: string) {
    const user = data?.find((entry) => entry.username === name);
    setEditing(name);
    setUsername(name);
    setDisplayName(user?.display_name ?? "");
    setPassword("");
    setFormError(undefined);
  }

  async function onRemove(name: string) {
    setFormError(undefined);
    setNotice(undefined);
    try {
      await removeUser(name, adminFetch);
      setNotice("User removed. Existing sessions disconnected.");
      if (editing === name) {
        setEditing(undefined);
        setUsername("");
        setDisplayName("");
      }
      await reload();
    } catch (caught) {
      setFormError(caught);
    }
  }

  return (
    <AdminPageCard title="Users" description="DASS client accounts. Passwords are never shown; saving a user disconnects their existing sessions.">
      <div className="space-y-4">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        <AdminError error={formError} />
        {notice ? <p role="status" className="text-sm">{notice}</p> : null}
        {data ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Username</TableHead>
                <TableHead>Display name</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...data].sort((a, b) => a.username.localeCompare(b.username)).map((user) => (
                <TableRow key={user.username}>
                  <TableCell>{user.username}</TableCell>
                  <TableCell>{user.display_name ?? "—"}</TableCell>
                  <TableCell>
                    <span className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={() => startEdit(user.username)}>
                        Edit
                      </Button>
                      <Button type="button" size="sm" variant="destructive" onClick={() => void onRemove(user.username)}>
                        Remove
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {data.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={3}>No users yet.</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        ) : null}
        <form onSubmit={(event) => void onSubmit(event)} className="grid max-w-lg gap-3">
          <div className="grid gap-1">
            <Label htmlFor="user-username">Username</Label>
            <Input id="user-username" value={username} onChange={(e) => setUsername(e.target.value)} required disabled={Boolean(editing)} autoComplete="off" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="user-password">{editing ? "New password (blank keeps current)" : "Password"}</Label>
            <Input id="user-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="user-display-name">Display name</Label>
            <Input id="user-display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="off" />
          </div>
          <div className="flex gap-2">
            <Button type="submit">{editing ? "Save user" : "Create user"}</Button>
            {editing ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditing(undefined);
                  setUsername("");
                  setDisplayName("");
                  setPassword("");
                }}
              >
                Cancel edit
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">Backend errors are shown exactly as returned. New users need a password of 12–512 UTF-8 bytes.</p>
        </form>
      </div>
    </AdminPageCard>
  );
}
