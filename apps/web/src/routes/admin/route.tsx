import { Link, Outlet, createFileRoute } from "@tanstack/react-router";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const Route = createFileRoute("/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const { account } = useWebSession();
  if (account?.admin) return <Outlet />;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{account?.adminError ? "Could not verify administrator access" : "Administrator access required"}</CardTitle>
        <CardDescription>{account?.adminError ?? "Your account does not have access to this section."}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline"><Link to="/">Back to workspace</Link></Button>
      </CardContent>
    </Card>
  );
}
