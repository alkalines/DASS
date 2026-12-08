import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Activity, DoorOpen, FileText, LayoutDashboard, LogOut, MonitorPlay, MonitorUp,
  PanelLeft, Radio, Settings2, ShieldCheck, Users,
} from "lucide-react";
import { useWebSession } from "@/client/webSession";
import { Button } from "@/components/ui/button";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarMenuButton } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

const ADMIN_LINKS = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard },
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/rooms", label: "Rooms", icon: DoorOpen },
  { to: "/admin/streams", label: "Streams", icon: Activity },
  { to: "/admin/logs", label: "Logs", icon: FileText },
  { to: "/admin/settings", label: "Settings", icon: Settings2 },
  { to: "/admin/administrators", label: "Administrators", icon: ShieldCheck },
] as const;

export function AppSidebar() {
  const { account, signOut } = useWebSession();
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = () => setMobileOpen(false);

  return (
    <Sidebar>
      <SidebarHeader>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
          <MonitorPlay className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-tight">DASS</p>
          <p className="truncate text-xs text-muted-foreground">Screen sharing</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
          aria-controls="app-navigation"
          aria-expanded={mobileOpen}
          onClick={() => setMobileOpen(!mobileOpen)}
        >
          <PanelLeft aria-hidden="true" />
        </Button>
      </SidebarHeader>
      <div id="app-navigation" className={cn("min-h-0 flex-1 flex-col md:flex", mobileOpen ? "flex" : "hidden")}>
        <SidebarContent>
          <SidebarGroup label="Workspace">
            <li>
              <SidebarMenuButton asChild>
                <Link to="/" activeOptions={{ exact: true, includeHash: true }} onClick={closeMobile}>
                  <Radio aria-hidden="true" /> Watch &amp; rooms
                </Link>
              </SidebarMenuButton>
            </li>
            <li>
              <SidebarMenuButton asChild>
                <Link to="/" hash="share" activeOptions={{ exact: true, includeHash: true }} onClick={closeMobile}>
                  <MonitorUp aria-hidden="true" /> Share screen
                </Link>
              </SidebarMenuButton>
            </li>
          </SidebarGroup>
          {account?.admin === "ready" ? (
            <SidebarGroup label="Administration">
              {ADMIN_LINKS.map(({ to, label, icon: Icon }) => (
                <li key={to}>
                  <SidebarMenuButton asChild>
                    <Link to={to} activeOptions={{ exact: true }} onClick={closeMobile}>
                      <Icon aria-hidden="true" /> {label}
                    </Link>
                  </SidebarMenuButton>
                </li>
              ))}
            </SidebarGroup>
          ) : null}
        </SidebarContent>
        <SidebarFooter>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold" aria-hidden="true">
            {account?.username.slice(0, 2).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{account?.username}</p>
            <p className="text-xs text-muted-foreground">{account?.admin === "ready" ? "Administrator" : "DASS user"}</p>
          </div>
          <Button variant="ghost" size="icon" aria-label="Sign out" onClick={() => signOut()}>
            <LogOut aria-hidden="true" />
          </Button>
        </SidebarFooter>
      </div>
    </Sidebar>
  );
}
