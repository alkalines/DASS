/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { GridShare } from "./gridPresentation";
import type { PreviewPreferences } from "./streamPresentation";
import type { WatchStatus } from "./watching";

export interface DassParticipant {
    id: string;
    type: "dass";
    dassShare: GridShare;
}

export function isDassParticipant(value: unknown): value is DassParticipant {
    return typeof value === "object" && value !== null && "type" in value && value.type === "dass"
        && "dassShare" in value && "id" in value && typeof value.id === "string";
}

export function projectParticipants(shares: readonly GridShare[]): DassParticipant[] {
    return shares.map(dassShare => ({ id: dassShare.key, type: "dass", dassShare }));
}

export function participantTitle(participant: DassParticipant, localDisplayName?: string) {
    return participant.dassShare.kind === "local" ? localDisplayName || "Your screen" : participant.dassShare.share.displayName ?? "Screen share";
}

export function sliderPlaybackVolume(sliderPercent: number) {
    return (Math.max(0, Math.min(100, sliderPercent)) / 100) ** 2.8;
}

/**
 * The DASS participant Discord's picture-in-picture popup should show, if any.
 * Prefer the last focused remote, then the most recently started watch
 * receiving media. Only show the local preview when neither qualifies.
 */
export function pipParticipantFor(selected: DassParticipant | undefined, participants: readonly DassParticipant[],
    watches: readonly WatchStatus[]): DassParticipant | undefined {
    let latest: DassParticipant | undefined;
    for (let index = watches.length - 1; index >= 0; index--) {
        const status = watches[index];
        const share = status.watchingShare;
        if (status.phase !== "watching" || !status.stream || !share) continue;
        const candidate = participants.find(({ dassShare }) => dassShare.kind === "remote" && !dassShare.ended
            && dassShare.share.roomId === share.roomId && dassShare.share.shareId === share.shareId);
        if (!candidate) continue;
        if (candidate.id === selected?.id) return candidate;
        latest ??= candidate;
    }
    return latest ?? participants.find(participant => participant.dassShare.kind === "local");
}

export function isFocusedDassWatch(participant: unknown, watches: readonly WatchStatus[], channelId: string) {
    if (!isDassParticipant(participant) || participant.dassShare.kind !== "remote" || participant.dassShare.share.roomId !== channelId) return false;
    const { shareId } = participant.dassShare.share;
    return watches.some(status => status.phase === "watching" && !!status.stream
        && status.watchingShare?.roomId === channelId && status.watchingShare.shareId === shareId);
}

export class CallPresentation {
    private channelId: string | undefined;
    private selectedId: string | undefined;
    private lastRemoteId: string | undefined;
    private readonly listeners = new Set<() => void>();
    private audio = { muted: false, sliderPercent: 100 };
    private preview: PreviewPreferences = { showPreview: true, pauseWhenUnfocused: true };
    private readonly fullscreenExits = new Map<unknown, { discordChannelId: string; exit(): void; }>();

    subscribe = (listener: () => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    getSelected(channelId: string, participants: readonly DassParticipant[]) {
        return channelId === this.channelId ? participants.find(participant => participant.id === this.selectedId) : undefined;
    }

    getPipFocus(participants: readonly DassParticipant[]) {
        return participants.find(participant => participant.id === this.lastRemoteId);
    }

    forgetWatch(id: string) {
        if (this.lastRemoteId === id) this.lastRemoteId = undefined;
        if (this.selectedId === id) this.clearSelection();
    }

    reconcile(channelId: string, participants: readonly DassParticipant[]) {
        if (channelId === this.channelId && this.selectedId && !participants.some(participant => participant.id === this.selectedId)) this.clearSelection();
    }

    select(channelId: string, participant: unknown, participants: readonly DassParticipant[]) {
        if (!isDassParticipant(participant)) {
            this.clearSelection();
            return false;
        }
        if (!participants.some(candidate => candidate.id === participant.id)) return true;
        this.selectedId = this.channelId === channelId && this.selectedId === participant.id ? undefined : participant.id;
        if (this.selectedId && participant.dassShare.kind === "remote") this.lastRemoteId = this.selectedId;
        this.channelId = channelId;
        this.emit();
        return true;
    }

    clearSelection() {
        if (!this.selectedId && !this.channelId) return;
        this.selectedId = this.channelId = undefined;
        this.emit();
    }

    getAudio() { return this.audio; }

    getPreview() { return this.preview; }

    ownFullscreen(discordChannelId: string, appContext: unknown, exit: () => void) {
        if (!this.fullscreenExits.has(appContext) && this.fullscreenExits.size >= 4) return;
        this.fullscreenExits.set(appContext, { discordChannelId, exit });
    }

    releaseFullscreen(appContext: unknown) {
        this.fullscreenExits.delete(appContext);
    }

    releaseUnavailableFullscreen(hasShares: (discordChannelId: string) => boolean) {
        for (const [context, entry] of this.fullscreenExits) {
            if (hasShares(entry.discordChannelId)) continue;
            this.fullscreenExits.delete(context);
            entry.exit();
        }
    }

    exitFullscreen() {
        const entries = [...this.fullscreenExits.values()];
        this.fullscreenExits.clear();
        for (const entry of entries) entry.exit();
    }

    setPreview(preferences: PreviewPreferences) {
        this.preview = { ...preferences };
        this.emit();
    }

    setAudio(muted: boolean, sliderPercent = this.audio.sliderPercent) {
        this.audio = { muted, sliderPercent: Math.max(0, Math.min(100, sliderPercent)) };
        this.emit();
    }

    reset() {
        this.lastRemoteId = undefined;
        this.selectedId = this.channelId = undefined;
        this.audio = { muted: false, sliderPercent: 100 };
        this.preview = { showPreview: true, pauseWhenUnfocused: true };
        this.emit();
    }

    private emit() { for (const listener of this.listeners) listener(); }
}
