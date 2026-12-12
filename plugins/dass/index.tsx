/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 DASS contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ApplicationCommandInputType } from "@api/Commands";
import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import definePlugin, { OptionType } from "@utils/types";
import { ContextMenuApi, FluxDispatcher, SelectedChannelStore, showToast, UserStore } from "@webpack/common";
import type { ComponentType } from "react";

import { forgetRememberedAccount, readRememberedAccount, writeRememberedAccount } from "./accountStorage";
import { createCallDiscovery } from "./callDiscovery";
import { isDassParticipant, isFocusedDassWatch, participantTitle, pipParticipantFor, projectParticipants } from "./callPresentation";
import { LocalCaptureCheck } from "./capture";
import { getCaptureBridge, stopCaptureHost } from "./captureHost";
import { DiscoveryController } from "./controller";
import { useDassGoLive } from "./desktopCapture";
import { logDiagnostic } from "../../clients/spike/diagnostics";
import { DISCORD_GO_LIVE_PATCHES, DISCORD_PIP_PATCHES, DISCORD_PRESENTATION_PATCHES, DISCORD_SHARE_PATCHES, getDiscordBuildWarning, isLocalPublisherLive, type PublishIntent, routePublish, routeWatch, type WatchIntent } from "./discordAdapter";
import { configureIdentityBackend, defaultIdentityStore } from "./e2eeIdentity";
import { gridShares, gridTileKeyExtractor, isDassTileKey } from "./gridPresentation";
import { CallAudioControl, callPresentation, type CallTileProps, type CallViewProps, type FocusedCallProps, type GridRuntime, type GridTileRenderer, NativeCallView, NativeGridTile, NativePipTile, type TileAction, useFocusedCallProps, useFocusedWatchingState, useGridTiles, useHasGridShares } from "./gridTile";
import { captureCallTileOverlay } from "./nativeTile";
import { hasAcceptedPublishCapture, PublishController } from "./publishing";
import type { DassShare } from "./routing";
import { DassSession } from "./session";
import { SettingsPanel } from "./settingsPanel";
import { NativeShareButton, NativeStreamMenu, type ShareButtonProps, type StreamMenuProps, usePublisherStatus, usePublishingState } from "./shareButton";
import { cancelShareTransportChooser, showShareTransportChooser } from "./shareTransport";
import { sidebarActionProps, type SidebarState, stopSidebarStream } from "./sidebarPresentation";
import { SpikePeer } from "../../clients/spike/peer";
import { stopSpikeTest } from "./spikeTest";
import { streamQualityLabel, streamTrackQuality } from "./streamPresentation";
import { startStreamSounds } from "./streamSounds";
import { StreamActionsMenu, StreamSidebarBody } from "./streamUi";
import { startUpdateNotifications } from "./updateNotifications";
import { openUpdatePanel, UpdatePanel } from "./updatePanel";
import { startViewerApprovalPrompts } from "./viewerApproval";
import { WatchController } from "./watching";
import { WatchSet } from "./watchSet";

const currentCall = () => SelectedChannelStore.getVoiceChannelId();
const discovery = new DiscoveryController();
const session = new DassSession({ read: readRememberedAccount, write: writeRememberedAccount, forget: forgetRememberedAccount }, undefined, currentCall);
const viewer = () => new WatchController(currentCall, { connect: options => session.connect(options), prepare: SpikePeer.prepare, identityStore: defaultIdentityStore });
/** One independent viewer per watched stream; any number of streams up to MAX_WATCHED_STREAMS. */
const watches = new WatchSet(viewer, message => showToast({ text: message }));
/** The advanced settings test viewer; separate from call watching. */
const testViewer = viewer();
const directory = viewer();
const publisher = new PublishController(session, currentCall, { connect: options => session.connect(options), prepare: SpikePeer.prepare, identityStore: defaultIdentityStore,
    requireVerifiedViewers: () => settings.store.requireVerifiedViewers, autoApproveViewers: () => settings.store.autoApproveViewers });
const callDiscovery = createCallDiscovery(session, directory, () => settings.store.backendUrl);
const localCapture = new LocalCaptureCheck();
let pluginActive = false;
let buildWarningShown = false;
let unsubscribeWatchStatus: (() => void) | undefined;
let unsubscribePublishStatus: (() => void) | undefined;
let unsubscribeAccountStatus: (() => void) | undefined;
let unsubscribeDirectoryStatus: (() => void) | undefined;
let stopStreamSounds: (() => void) | undefined;
let stopUpdateNotifications: (() => void) | undefined;
let stopViewerPrompts: (() => void) | undefined;
/** Per-share request generation, so a stopped or replaced watch cannot toast late. */
const watchRequests = new Map<string, number>();
let watchRequest = 0;
/** Last voice channel seen by VOICE_CHANNEL_SELECT; re-selecting it keeps media running. */
let selectedVoiceChannelId: string | undefined;

const shareKey = (share: DassShare) => `${share.roomId}:${share.shareId}`;

function stopGridWatching() {
    watchRequests.clear();
    watches.stopAll();
    callPresentation.reset();
}

function stopWatchingShare(share: DassShare) {
    watchRequests.delete(shareKey(share));
    watches.stopWatching(share);
    if (!watches.getSnapshot().length) callPresentation.reset();
    else if (callPresentation.getSelected(share.roomId, currentParticipants(share.roomId))?.id === `dass-remote:${share.roomId}:${share.shareId}`) {
        callPresentation.clearSelection();
    }
}

async function watchGridShare(share: DassShare) {
    if (!pluginActive || currentCall() !== share.roomId || !directory.getSnapshot().shares.some(listed => listed.roomId === share.roomId && listed.shareId === share.shareId)) return;
    const key = shareKey(share);
    const request = ++watchRequest;
    watchRequests.set(key, request);
    const current = () => pluginActive && watchRequests.get(key) === request && currentCall() === share.roomId;
    try {
        const access = session.getAccess();
        if (access.roomId !== share.roomId) return;
        const result = await watches.watch(settings.store.backendUrl, share, access);
        if (!result.ok && current()) showToast({ text: result.message });
    } catch {
        if (current()) showToast({ text: "DASS watching failed. No Discord fallback." });
    }
}

function changePublishedSource() {
    void publisher.changeSource(settings.store.backendUrl, getCaptureBridge());
}

const gridRuntime: GridRuntime = { publisher, directory, watches, currentCall, isActive: () => pluginActive,
    localDisplayName: () => { const user = UserStore.getCurrentUser(); return user?.globalName ?? user?.username; },
    watch: share => { void watchGridShare(share); }, stopWatching: stopWatchingShare, stopPublishing: () => publisher.reset(),
    trustPublisherAndWatch: share => {
        void watches.acceptPublisherIdentity(share).then(() => watchGridShare(share),
            () => showToast({ text: "The new streamer identity could not be saved. Nothing was trusted." }));
    },
    changeSource: changePublishedSource };

function currentParticipants(channelId: string) {
    return projectParticipants(gridShares(channelId, currentCall(), pluginActive, !!publisher.getPreviewStream(), directory.getSnapshot(), watches.getSnapshot()));
}

/** The DASS participant for Discord's picture-in-picture popup in the current call, if one qualifies. */
function currentPipParticipant() {
    if (!pluginActive) return undefined;
    const channelId = currentCall();
    if (!channelId) return undefined;
    const participants = currentParticipants(channelId);
    return pipParticipantFor(callPresentation.getSelected(channelId, participants), participants, watches.getSnapshot());
}

const DassSidebarBody = ErrorBoundary.wrap(StreamSidebarBody, { message: "DASS stream card failed." });

function hasCallShares(discordChannelId: string) {
    return currentParticipants(discordChannelId).length > 0;
}

function releaseUnavailableFullscreen() {
    callPresentation.releaseUnavailableFullscreen(hasCallShares);
}

function stopMedia() {
    cancelShareTransportChooser();
    callPresentation.exitFullscreen();
    publisher.reset();
    stopGridWatching();
    testViewer.reset();
    stopSpikeTest();
    localCapture.stop();
}

function resetConfiguration() {
    stopMedia();
    session.clear();
    discovery.reset();
    if (pluginActive) void session.start(settings.store.backendUrl);
}

function AccountConfiguration() {
    return <SettingsPanel session={session} publisher={publisher} watching={testViewer} discovery={discovery} localCapture={localCapture}
        backendUrl={settings.store.backendUrl} beforeAction={stopMedia} allowInsecureLocalDevelopment={settings.store.allowInsecureLocalDevelopment} />;
}

function updatePanelProps() {
    return {
        channel: settings.store.updateChannel ?? "auto",
        changeChannel: (channel: "auto" | "stable" | "dev") => { settings.store.updateChannel = channel; },
        inCall: () => !!currentCall()
    };
}

function UpdateConfiguration() {
    return <UpdatePanel {...updatePanelProps()} />;
}

function refreshUpdateNotifications() {
    stopUpdateNotifications?.();
    stopUpdateNotifications = pluginActive && settings.store.checkUpdates
        ? startUpdateNotifications(settings.store.updateChannel ?? "auto", candidate => openUpdatePanel({ ...updatePanelProps(), candidate }))
        : undefined;
}

const settings = definePluginSettings({
    checkUpdates: {
        type: OptionType.BOOLEAN,
        description: "Notify me when a DASS update is available on my selected channel.",
        default: true,
        onChange: refreshUpdateNotifications
    },
    updateChannel: {
        type: OptionType.SELECT,
        description: "DASS update channel.",
        options: [
            { label: "Automatic", value: "auto", default: true },
            { label: "Stable", value: "stable" },
            { label: "Pre-release", value: "prerelease" },
            { label: "Dev", value: "dev" }
        ] as const,
        hidden: true,
        onChange: refreshUpdateNotifications
    },
    updates: {
        type: OptionType.COMPONENT,
        description: "DASS Updates.",
        component: UpdateConfiguration
    },
    defaultDass: {
        type: OptionType.BOOLEAN,
        description: "Prefer DASS in the transport chooser. Sharing always requires an explicit Discord or DASS choice.",
        default: true,
        onChange: cancelShareTransportChooser
    },
    backendUrl: {
        type: OptionType.STRING,
        description: "Trusted HTTPS DASS backend origin. DASS adds only this origin to Discord's connection policy; reload Discord (Ctrl+R) after changing it.",
        default: "https://localhost:8080",
        onChange: resetConfiguration
    },
    account: {
        type: OptionType.COMPONENT,
        description: "DASS account configuration. Passwords are saved with OS-backed encryption, not in ordinary plugin settings.",
        component: AccountConfiguration
    },
    allowInsecureLocalDevelopment: {
        type: OptionType.BOOLEAN,
        description: "Allow loopback HTTP for the advanced scaffold capability check only.",
        default: false,
        hidden: true,
        onChange: resetConfiguration
    },
    requireVerifiedViewers: {
        type: OptionType.BOOLEAN,
        description: "Only admit viewers whose E2EE identity was independently verified with a safety-number comparison.",
        default: false
    },
    autoApproveViewers: {
        type: OptionType.BOOLEAN,
        description: "Approve DASS viewers automatically. Turn off to require permission for each watch request. Changed fingerprints always require review; verified-only policy still applies.",
        default: true
    }
});

function startRuntime() {
    if (pluginActive) return;
    pluginActive = true;
    selectedVoiceChannelId = currentCall() ?? undefined;
    refreshUpdateNotifications();
    const buildWarning = getDiscordBuildWarning(Number(window.GLOBAL_ENV.BUILD_NUMBER));
    if (buildWarning && !buildWarningShown) {
        buildWarningShown = true;
        void showNotification({ title: "DASS compatibility warning", body: buildWarning });
    }
    logDiagnostic("plugin started", { defaultDass: settings.store.defaultDass });
    configureIdentityBackend(DataStore);
    getCaptureBridge();
    discovery.start();
    watches.start();
    testViewer.start();
    publisher.start();
    stopStreamSounds = startStreamSounds(publisher, watches, currentCall);
    stopViewerPrompts = startViewerApprovalPrompts(publisher);
    callDiscovery.start();
    unsubscribeAccountStatus = session.subscribe(() => {
        if (!session.getSnapshot().configured) stopMedia();
    });
    void session.start(settings.store.backendUrl);
    unsubscribeWatchStatus = watches.subscribeStatus(() => {
        releaseUnavailableFullscreen();
        queueMicrotask(() => callDiscovery.sync());
    });
    unsubscribeDirectoryStatus = directory.subscribeStatus(releaseUnavailableFullscreen);
    let previousPhase = publisher.getSnapshot().phase;
    unsubscribePublishStatus = publisher.subscribe(() => {
        releaseUnavailableFullscreen();
        const { phase, message } = publisher.getSnapshot();
        if (phase !== previousPhase && phase === "failed") showToast({ text: message });
        previousPhase = phase;
        if (!["idle", "failed"].includes(phase)) callDiscovery.sync();
        else queueMicrotask(() => callDiscovery.sync());
    });
}

function stopRuntime() {
    logDiagnostic("plugin stopped");
    pluginActive = false;
    stopUpdateNotifications?.();
    stopUpdateNotifications = undefined;
    stopStreamSounds?.();
    stopStreamSounds = undefined;
    stopViewerPrompts?.();
    stopViewerPrompts = undefined;
    unsubscribeWatchStatus?.();
    unsubscribePublishStatus?.();
    unsubscribeAccountStatus?.();
    unsubscribeDirectoryStatus?.();
    unsubscribeWatchStatus = unsubscribePublishStatus = undefined;
    unsubscribeAccountStatus = undefined;
    unsubscribeDirectoryStatus = undefined;
    stopMedia();
    callDiscovery.stop();
    stopCaptureHost();
    publisher.stop();
    watches.stop();
    testViewer.stop();
    session.stop();
    discovery.stop();
}

export default definePlugin({
    name: "DASS",
    description: "Discord Alternative ScreenShare: experimental authenticated directory and viewer. No E2EE.",
    // Add the maintainer's confirmed Discord ID before distribution; never invent one.
    authors: [],
    settings,
    commands: [{
        name: "dass_refresh",
        description: "Refresh DASS streams in your current call without stopping media.",
        inputType: ApplicationCommandInputType.BUILT_IN,
        execute() {
            if (!session.getSnapshot().configured) showToast({ text: "Sign in to DASS in plugin settings first." });
            else if (!currentCall()) showToast({ text: "Join a Discord call before refreshing DASS streams." });
            else {
                callDiscovery.retry();
                showToast({ text: "Refreshing DASS streams." });
            }
        }
    }],
    patches: [...DISCORD_SHARE_PATCHES, ...DISCORD_GO_LIVE_PATCHES, ...DISCORD_PRESENTATION_PATCHES, ...DISCORD_PIP_PATCHES],
    settingsAboutComponent: () => <Paragraph>Configure your account once, then use the call's Share button. On Discord desktop, choosing DASS opens Discord's own Go Live picker and captures the chosen source, quality and stream audio for DASS. Supported builds route DASS tiles through the call grid, focused layout and filmstrip, with independent share audio controls and a local sidebar card. Runtime verification, zoom, individual tile popouts and remote voice-row badges remain incomplete. The temporary test viewer remains in Advanced options.</Paragraph>,
    useDassGoLive,
    ShareButton(props: ShareButtonProps) {
        return <NativeShareButton {...props} controller={publisher} />;
    },
    StreamMenu(props: StreamMenuProps) {
        return <NativeStreamMenu {...props} controller={publisher} currentChannelId={pluginActive ? currentCall() : undefined} changeSource={changePublishedSource} />;
    },
    captureCallTileOverlay,
    usePublishingState(channelId: string) {
        const active = usePublishingState(publisher);
        return pluginActive && channelId === currentCall() && active;
    },
    useLocalLiveState(discordUserId: string, discordChannelId?: string) {
        const status = usePublisherStatus(publisher);
        return isLocalPublisherLive({ pluginActive, publisherPhase: status.phase, discordUserId, discordChannelId,
            localDiscordUserId: UserStore.getCurrentUser()?.id, currentDiscordChannelId: currentCall() });
    },
    useGridTiles(channelId: string, nativeTiles: GridTileRenderer[], className: string, onClick?: TileAction, onDoubleClick?: TileAction) {
        return useGridTiles(gridRuntime, channelId, nativeTiles, className, onClick, onDoubleClick);
    },
    useHasGridShares(channelId: string) {
        return useHasGridShares(gridRuntime, channelId);
    },
    hasCallShares,
    ownCallFullscreen(discordChannelId: string, appContext: unknown, exit: () => void) {
        callPresentation.ownFullscreen(discordChannelId, appContext, () => {
            if (FluxDispatcher.isDispatching()) FluxDispatcher.wait(exit);
            else exit();
        });
    },
    releaseCallFullscreen(appContext: unknown) {
        callPresentation.releaseFullscreen(appContext);
    },
    gridTileKeyExtractor,
    isDassParticipant,
    isDassTileKey,
    dassParticipantTitle(participant: Parameters<typeof participantTitle>[0]) {
        return participantTitle(participant, gridRuntime.localDisplayName());
    },
    nativeParticipant(participant: unknown) {
        return isDassParticipant(participant) ? null : participant;
    },
    CallView(props: CallViewProps) {
        return <NativeCallView {...props} runtime={gridRuntime} />;
    },
    useFocusedCallProps(props: FocusedCallProps) {
        return useFocusedCallProps(gridRuntime, props);
    },
    selectCallParticipant(channelId: string, participant: unknown) {
        const handled = callPresentation.select(channelId, participant, currentParticipants(channelId));
        if (handled && isDassParticipant(participant) && participant.dassShare.kind === "remote") {
            const status = watches.statusFor(participant.dassShare.share);
            if (!status?.stream && status?.phase !== "loading") gridRuntime.watch(participant.dassShare.share);
        }
        return handled;
    },
    wrapCallTile(NativeTile: ComponentType<CallTileProps>) {
        return ErrorBoundary.wrap((props: CallTileProps) => isDassParticipant(props.participant)
            ? <NativeGridTile {...props} runtime={gridRuntime} /> : <NativeTile {...props} />, { message: "Call tile failed." });
    },
    renderCallAudio(participant: unknown) {
        return isDassParticipant(participant) && participant.dassShare.kind === "remote" ? <CallAudioControl /> : null;
    },
    /** Discord's PiP opener condition (native streams/cameras only): DASS content opens the popup too. */
    hasPipContent(channelId: string) {
        return channelId === currentCall() && !!currentPipParticipant();
    },
    /** PiP content participant: the qualifying DASS participant, otherwise the native one unchanged. */
    pipParticipant(nativeParticipant: unknown) {
        return currentPipParticipant() ?? nativeParticipant;
    },
    /** DASS-owned bare-video tile inside Discord's PiP popup chrome. */
    renderPipTile(participant: Parameters<typeof participantTitle>[0], channel: { id: string; }, width: number) {
        return <NativePipTile runtime={gridRuntime} participant={participant} channel={channel} width={width} />;
    },
    /** Bottom-left name in the popup: the DASS title, without a Discord user lookup. */
    renderPipName(participant: Parameters<typeof participantTitle>[0]) {
        return <span className="vc-dass-pip-name">{participantTitle(participant, gridRuntime.localDisplayName())}</span>;
    },
    /** The popup's Stop button stops DASS publishing (or DASS watching), never a native stream. */
    handlePipStop(participant: Parameters<typeof participantTitle>[0]) {
        if (participant.dassShare.kind === "local") gridRuntime.stopPublishing();
        else gridRuntime.stopWatching(participant.dassShare.share);
    },
    /** The popup's Stream Settings button opens the DASS-owned stream actions menu. */
    renderPipSettings(participant: Parameters<typeof participantTitle>[0]) {
        const share = participant.dassShare;
        let stop: () => void;
        if (share.kind === "local") stop = gridRuntime.stopPublishing;
        else {
            const remoteShare = share.share;
            stop = () => gridRuntime.stopWatching(remoteShare);
        }
        return <button type="button" className="vc-dass-pip-settings" aria-label="Stream Settings" title="Stream Settings"
            onClick={event => {
                event.stopPropagation();
                ContextMenuApi.openContextMenu(event, () => <StreamActionsMenu local={participant.dassShare.kind === "local"}
                    stop={stop}
                    changeSource={participant.dassShare.kind === "local" ? gridRuntime.changeSource : undefined}
                    previewOptions={participant.dassShare.kind === "local" ? { ...callPresentation.getPreview(),
                        setShowPreview: showPreview => callPresentation.setPreview({ ...callPresentation.getPreview(), showPreview }),
                        setPauseWhenUnfocused: pauseWhenUnfocused => callPresentation.setPreview({ ...callPresentation.getPreview(), pauseWhenUnfocused }) } : undefined} />);
            }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M18.86 9.50L21.45 10.33L21.45 13.67L18.86 14.50L18.62 15.09L19.86 17.51L17.51 19.86L15.09 18.62L14.50 18.86L13.67 21.45L10.33 21.45L9.50 18.86L8.91 18.62L6.49 19.86L4.14 17.51L5.38 15.09L5.14 14.50L2.55 13.67L2.55 10.33L5.14 9.50L5.38 8.91L4.14 6.49L6.49 4.14L8.91 5.38L9.50 5.14L10.33 2.55L13.67 2.55L14.50 5.14L15.09 5.38L17.51 4.14L19.86 6.49L18.62 8.91ZM14.86 13.19L13.19 14.86L10.81 14.86L9.14 13.19L9.14 10.81L10.81 9.14L13.19 9.14L14.86 10.81Z" />
            </svg>
        </button>;
    },
    useFocusedWatchingState(channelId: string) {
        return useFocusedWatchingState(gridRuntime, channelId);
    },
    stopFocusedWatching(channelId: string) {
        const selected = pluginActive && currentCall() === channelId ? callPresentation.getSelected(channelId, currentParticipants(channelId)) : undefined;
        if (selected?.dassShare.kind === "remote" && isFocusedDassWatch(selected, watches.getSnapshot(), channelId)) stopWatchingShare(selected.dassShare.share);
    },
    useNativeSidebarProps<T extends Record<string, unknown>>(props: T) {
        const status = usePublisherStatus(publisher);
        const preview = publisher.getPreviewStream();
        const track = preview?.getVideoTracks()[0];
        const quality = streamTrackQuality(track?.getSettings());
        const dassSidebar: SidebarState | undefined = pluginActive && hasAcceptedPublishCapture(status.phase) && preview
            ? { metadata: { sourceName: track?.label || undefined, qualityLabel: streamQualityLabel(quality), premiumQuality: quality?.premium },
                stop: gridRuntime.stopPublishing } : undefined;
        return { ...props, dassSidebar };
    },
    renderNativeSidebarBody(metadata: SidebarState["metadata"]) {
        return <DassSidebarBody {...metadata} />;
    },
    sidebarActionProps,
    stopSidebarStream,
    chooseShareTransport(nativeStart: () => void) {
        logDiagnostic("share action intercepted", { pluginActive, defaultDass: settings.store.defaultDass,
            inCall: !!currentCall(), configured: session.getSnapshot().configured });
        if (!pluginActive) return nativeStart();
        if (!["idle", "failed"].includes(publisher.getSnapshot().phase)) return publisher.reset();
        const discordChannelId = currentCall();
        if (!discordChannelId) return showToast({ text: "Join a Discord call before sharing." });
        showShareTransportChooser(settings.store.defaultDass, () => pluginActive && currentCall() === discordChannelId,
            () => { logDiagnostic("transport selected", { transport: "discord" }); getCaptureBridge(); nativeStart(); },
            () => {
                logDiagnostic("transport selected", { transport: "dass" });
                if (!session.getSnapshot().configured) return showToast({ text: "Configure your DASS account in plugin settings before sharing." });
                stopSpikeTest();
                localCapture.stop();
                const bridge = getCaptureBridge();
                if (!bridge) return showToast({ text: "DASS screen capture is unavailable in this client." });
                void publisher.publish(settings.store.backendUrl, bridge);
            });
    },
    stopPublishing() {
        publisher.reset();
        stopSpikeTest();
        localCapture.stop();
    },
    stopWatching() {
        stopGridWatching();
    },
    routePublish(intent: PublishIntent) {
        return routePublish(testViewer.routing, intent);
    },
    routeWatch(intent: WatchIntent) {
        if (intent.transport === "discord") return routeWatch(testViewer.routing, intent);
        return { handled: true, completion: (async () => {
            try { return await watches.watch(settings.store.backendUrl, intent.share, session.getAccess()); }
            catch { return { ok: false as const, message: "Sign in to DASS and join the call before watching. No Discord fallback." }; }
        })() };
    },
    detectShares(roomId: string) {
        return testViewer.routing.detect(roomId);
    },
    start: startRuntime,
    stop: stopRuntime,
    flux: {
        CONNECTION_OPEN: startRuntime,
        VOICE_CHANNEL_SELECT({ channelId }: { channelId?: string | null; }) {
            // Re-selecting the current call must not tear down sharing or
            // watching; controllers also reset on a real context change.
            const changed = (channelId ?? undefined) !== selectedVoiceChannelId;
            selectedVoiceChannelId = channelId ?? undefined;
            if (changed) stopMedia();
            queueMicrotask(() => callDiscovery.sync());
        },
        LOGOUT: stopRuntime
    }
});
