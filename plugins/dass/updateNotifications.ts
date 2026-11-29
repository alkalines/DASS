/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import type { PluginNative } from "@utils/types";

import type { Channel, Update } from "./nativeUpdates";

const Native = VencordNative.pluginHelpers.DASS as PluginNative<typeof import("./native")>;
let notifiedId: string | undefined;

export function startUpdateNotifications(channel: Channel, open: (update: Update) => void): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check() {
        let retry = false;
        try {
            const { update, error } = await Native.checkClientUpdate(channel, true);
            if (stopped) return;
            retry = !!error;
            if (update && update.id !== notifiedId) {
                notifiedId = update.id;
                const build = update.channel === "stable" ? `Version ${update.id}` : `Dev commit ${update.id.slice(0, 12)}`;
                void showNotification({ title: "DASS update available", body: `${build} is available. Click to open DASS Updates.`,
                    noPersist: true, onClick: () => { if (!stopped) open(update); } });
            }
        } catch {
            retry = true;
        } finally {
            if (!stopped) timer = setTimeout(check, (retry ? 15 : 360) * 60_000);
        }
    }
    void check();
    return () => {
        stopped = true;
        clearTimeout(timer);
        void Native.cancelClientUpdateCheck().catch(() => {});
    };
}
