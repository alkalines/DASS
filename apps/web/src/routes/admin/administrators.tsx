import { useState, type FormEvent } from "react";
import { Navigate, createFileRoute } from "@tanstack/react-router";
import { saveAdministrator, validateAdminPassword, validatePasswordConfirmation } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { AdminError, AdminPageCard } from "@/components/adminShared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/admin/administrators")({
  component: AdministratorSetupPage,
});

function AdministratorSetupPage() {
  const { account, adminFetch, signOut } = useWebSession();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);

  if (account?.admin !== "setup") return <Navigate to="/admin/users" replace />;
  const { username } = account;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const validation = validateAdminPassword(password) ?? validatePasswordConfirmation(password, confirmation);
    if (validation) {
      setError(new Error(validation));
      return;
    }
    setError(undefined);
    setSaving(true);
    try {
      await saveAdministrator(username, password, adminFetch);
      signOut("Password changed. Sign in with your new password.");
    } catch (caught) {
      setError(caught);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AdminPageCard
      title="Change your initial password"
      description={`Set a new password for ${username} before using the admin panel.`}
    >
      <form onSubmit={(event) => void onSubmit(event)} className="grid gap-3">
        <AdminError error={error} />
        <div className="grid gap-1">
          <Label htmlFor="admin-password">New password</Label>
          <Input id="admin-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" required />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="admin-confirmation">Confirm password</Label>
          <Input id="admin-confirmation" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" required />
        </div>
        <Button type="submit" disabled={saving}>Change password</Button>
      </form>
    </AdminPageCard>
  );
}
