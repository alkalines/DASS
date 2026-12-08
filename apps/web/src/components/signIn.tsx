import { useState, type FormEvent } from "react";
import { MonitorPlay } from "lucide-react";
import { errorMessage } from "@/client/adminApi";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SignIn() {
  const { signingIn, signIn, notice } = useWebSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string>();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    try {
      await signIn(username.trim(), password, remember);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setPassword("");
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-muted/40 p-4">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex items-center justify-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg bg-primary text-primary-foreground">
            <MonitorPlay className="size-5" aria-hidden="true" />
          </span>
          <div>
            <p className="font-semibold leading-tight">DASS</p>
            <p className="text-xs text-muted-foreground">Discord Alternative ScreenShare</p>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Sign in to DASS</CardTitle>
            <CardDescription>Use your DASS account to watch, share, or manage this server.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={(event) => void onSubmit(event)} className="grid gap-4">
              {notice && !error ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
              {error ? <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p> : null}
              <div className="grid gap-2">
                <Label htmlFor="username">Username</Label>
                <Input id="username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="password">Password</Label>
                <Input id="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                Keep me signed in on this browser
              </label>
              <Button type="submit" disabled={signingIn}>{signingIn ? "Signing in…" : "Sign in"}</Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
