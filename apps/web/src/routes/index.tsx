import { createFileRoute } from "@tanstack/react-router";

// The root shell owns the room so navigating to an admin page keeps media alive.
export const Route = createFileRoute("/")({});
