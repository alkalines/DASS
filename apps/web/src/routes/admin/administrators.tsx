import { useCallback, useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdminError, AdminLoading, AdminPageCard, useAdminResource } from "@/components/adminShared";
import { getAdministrators, removeAdministrator, saveAdministrator, validateAdminPassword, validatePasswordConfirmation } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/admin/administrators")({
  component: AdminAdministratorsPage,
});

function AdminAdministratorsPage() {
  const { adminFetch, signOut } = useWebSession();
  const loader = useCallback(() => getAdministrators(adminFetch), [adminFetch]);
  const { data, error, loading, reload } = useAdminResource(loader);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [formError, setFormError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const mustChange = data?.must_change_password === true;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(undefined);
    setNotice(undefined);
    const target = mustChange ? data.current_username : username.trim();
    const localError = validateAdminPassword(password) ?? validatePasswordConfirmation(password, confirmation);
    if (localError) {
      setFormError(new Error(localError));
      return;
    }
    try {
      await saveAdministrator(target, password, adminFetch);
      setPassword("");
      setConfirmation("");
      if (target === data?.current_username) {
        signOut("Password changed. Sign in with your new password.");
        return;
      }
      setNotice("Administrator saved.");
      await reload();
    } catch (caught) {
      setFormError(caught);
    }
  }

  async function onRemove(name: string) {
    setFormError(undefined);
    setNotice(undefined);
    try {
      await removeAdministrator(name, adminFetch);
      if (name === data?.current_username) {
        signOut("Administrator access removed. Sign in again.");
        return;
      }
      setNotice("Administrator access removed.");
      await reload();
    } catch (caught) {
      setFormError(caught);
    }
  }

  return (
    <AdminPageCard
      title="Administrators"
      description="Manage the DASS accounts that can administer this server. Rust verifies administrator access on every request."
    >
      <div className="space-y-4">
        {loading && !data ? <AdminLoading /> : null}
        <AdminError error={error} />
        <AdminError error={formError} />
        {notice ? <p role="status" className="text-sm">{notice}</p> : null}
        {data ? (
          <>
            {mustChange ? (
              <p role="alert" className="rounded-md border px-3 py-2 text-sm">
                You are signed in with the initial administrator account. Change its password now — every other
                administration page stays locked until you do.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Username</TableHead>
                    <TableHead>Password setup</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.administrators.map((admin) => (
                    <TableRow key={admin.username}>
                      <TableCell>
                        {admin.username}
                        {admin.username === data.current_username ? <span className="ml-2 text-xs text-muted-foreground">(you)</span> : null}
                      </TableCell>
                      <TableCell>{admin.must_change_password ? "Must change password" : "Set"}</TableCell>
                      <TableCell>
                        <Button type="button" size="sm" variant="destructive" onClick={() => void onRemove(admin.username)}>
                      Revoke admin access
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <form onSubmit={(event) => void onSubmit(event)} className="grid max-w-lg gap-3">
              {mustChange ? (
                <p className="text-sm">
                  Changing the initial password for <strong>{data.current_username}</strong>.
                </p>
              ) : (
                <div className="grid gap-1">
                  <Label htmlFor="admin-username">Username</Label>
                  <Input id="admin-username" value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" />
                </div>
              )}
              <div className="grid gap-1">
                <Label htmlFor="admin-password">{mustChange ? "New password" : "Password"}</Label>
                <Input id="admin-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="admin-confirmation">Confirm password</Label>
                <Input id="admin-confirmation" type="password" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} required autoComplete="new-password" />
              </div>
              <div>
                <Button type="submit">{mustChange ? "Change initial password" : "Save administrator"}</Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Saving an existing username grants administrator access and resets that account's password. Revoking
                access keeps the account as a regular DASS user unless it still has the initial setup password.
              </p>
            </form>
          </>
        ) : null}
      </div>
    </AdminPageCard>
  );
}
