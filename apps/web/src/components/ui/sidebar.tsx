import type { ComponentProps } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// shadcn/ui sidebar primitives, with CSS sizing for the app's strict CSP.
export function Sidebar({ className, ...props }: ComponentProps<"aside">) {
  return <aside data-slot="sidebar" className={cn("border-b bg-sidebar text-sidebar-foreground md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:border-r md:border-b-0", className)} {...props} />;
}

export function SidebarHeader(props: ComponentProps<"div">) {
  return <div data-slot="sidebar-header" className="flex min-h-16 items-center gap-3 border-b px-4" {...props} />;
}

export function SidebarContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="sidebar-content" className={cn("min-h-0 flex-1 overflow-y-auto p-3", className)} {...props} />;
}

export function SidebarGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <nav data-slot="sidebar-group" aria-label={label} className="mb-4 last:mb-0">
      <p className="px-2 py-2 text-xs font-semibold text-muted-foreground">{label}</p>
      <ul className="space-y-0.5">{children}</ul>
    </nav>
  );
}

export function SidebarMenuButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      data-slot="sidebar-menu-button"
      variant="ghost"
      className={cn("w-full justify-start px-2.5 font-normal data-[status=active]:bg-sidebar-accent data-[status=active]:font-semibold data-[status=active]:text-sidebar-accent-foreground", className)}
      {...props}
    />
  );
}

export function SidebarFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="sidebar-footer" className={cn("flex items-center gap-3 border-t p-3", className)} {...props} />;
}
