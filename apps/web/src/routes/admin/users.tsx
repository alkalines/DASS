import { useCallback, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import {
  getAdministrators, listUsers, removeAdministrator, removeUser, saveAdministrator, saveUser,
  validateAdminPassword, type AdminAdministrator, type AdminUser,
} from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/users")({
  component: AdminUsersPage,
});

type UserRow = (AdminUser & { role: "user" }) | (AdminAdministrator & { role: "administrator" });

function AdminUsersPage() {
  const { account, adminFetch, signOut } = useWebSession();
  const loader = useCallback(async () => {
    const [users, { administrators }] = await Promise.all([listUsers(adminFetch), getAdministrators(adminFetch)]);
    const accounts = new Map<string, UserRow>();
    for (const user of users) accounts.set(user.username, { ...user, role: "user" });
    for (const admin of administrators) accounts.set(admin.username, { ...admin, role: "administrator" });
    return [...accounts.values()].sort((a, b) => a.username.localeCompare(b.username));
  }, [adminFetch]);
  const { data, error, loading, reload } = useAdminResource(loader);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [editing, setEditing] = useState<UserRow>();
  const [role, setRole] = useState<UserRow["role"]>("user");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  function resetForm() {
    setEditing(undefined);
    setUsername("");
    setPassword("");
    setDisplayName("");
    setRole("user");
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    setNotice(undefined);
    const name = username.trim();
    if (role === "administrator") {
      const validation = validateAdminPassword(password);
      if (validation) {
        setFormError(new Error(validation));
        return;
      }
    }
    setSaving(true);
    try {
      if (role === "administrator") {
        await saveAdministrator(name, password, adminFetch);
        if (name === account?.username) {
          signOut("Password changed. Sign in with your new password.");
          return;
        }
      } else {
        await saveUser(name, {
          password: password || null,
          display_name: displayName.trim() || null,
        }, adminFetch);
      }
      resetForm();
      setNotice("Account saved.");
      await reload();
    } catch (caught) {
      setFormError(caught);
    } finally {
      setSaving(false);
    }
  }

  function startEdit(user: UserRow) {
    setEditing(user);
    setUsername(user.username);
    setRole(user.role);
    setDisplayName(user.role === "user" ? user.display_name ?? "" : "");
    setPassword("");
    setFormError(undefined);
  }

  async function onRemove(user: UserRow) {
    setFormError(undefined);
    setNotice(undefined);
    setSaving(true);
    try {
      if (user.role === "administrator") {
        await removeAdministrator(user.username, adminFetch);
        if (user.username === account?.username) {
          signOut("Administrator access removed. Sign in again.");
          return;
        }
        setNotice(user.must_change_password ? "Unfinished setup account removed." : "Administrator access removed.");
      } else {
        await removeUser(user.username, adminFetch);
        setNotice("User removed.");
      }
      if (editing?.username === user.username) resetForm();
      await reload();
    } catch (caught) {
      setFormError(caught);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminPageCard title="Users" description="Manage DASS accounts and administrator access in one place.">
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
                <TableHead>Role</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((user) => (
                <TableRow key={user.username}>
                  <TableCell>{user.username}</TableCell>
                  <TableCell>{user.role === "user" ? user.display_name ?? "—" : "—"}</TableCell>
                  <TableCell>
                    <Badge variant={user.role === "administrator" ? "default" : "secondary"}>
                      {user.role === "administrator" ? "Administrator" : "User"}
                    </Badge>
                    {user.role === "administrator" && user.must_change_password ? (
                      <span className="block text-xs text-muted-foreground">Password setup required</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <span className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => startEdit(user)}>
                        {user.role === "administrator" ? "Reset password" : "Edit"}
                      </Button>
                      <Button type="button" size="sm" variant="destructive" disabled={saving} onClick={() => void onRemove(user)}>
                        {user.role === "administrator" ? "Revoke admin access" : "Remove user"}
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {data.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4}>No users yet.</TableCell>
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
            <Label htmlFor="user-role">Role</Label>
            <select
              id="user-role"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-50"
              value={role}
              disabled={editing?.role === "administrator"}
              onChange={(event) => setRole(event.target.value === "administrator" ? "administrator" : "user")}
            >
              <option value="user">User</option>
              <option value="administrator">Administrator</option>
            </select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor="user-password">{editing && role === "user" ? "New password (blank keeps current)" : "Password"}</Label>
            <Input id="user-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required={!editing || role === "administrator"} />
          </div>
          {role === "user" ? (
            <div className="grid gap-1">
              <Label htmlFor="user-display-name">Display name</Label>
              <Input id="user-display-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="off" />
            </div>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" disabled={saving}>{editing ? "Save account" : "Create account"}</Button>
            {editing ? (
              <Button
                type="button"
                variant="outline"
                onClick={resetForm}
              >
                Cancel edit
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Granting administrator access requires a new password. Revoking it keeps a regular user account unless setup was unfinished.
          </p>
        </form>
      </div>
    </AdminPageCard>
  );
}
