/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Paragraph } from "@components/Paragraph";
import { relaunch } from "@utils/native";
import type { PluginNative } from "@utils/types";
import { Modal, openModal, Select, useEffect, useState } from "@webpack/common";

import type { Channel, Update } from "./nativeUpdates";
import { RELEASE_REPOSITORY } from "./releaseInfo";
import { pluginReleaseUrl } from "./releaseUpdates";

const Native = VencordNative.pluginHelpers.DASS as PluginNative<typeof import("./native")>;
const CHANNELS = [
    { label: "Automatic (Dev for a supported branch build)", value: "auto" },
    { label: "Stable", value: "stable" },
    { label: "Pre-release", value: "prerelease" },
    { label: "Dev (build main locally)", value: "dev" }
] satisfies Array<{ label: string; value: Channel; }>;

interface Props {
    channel: Channel;
    changeChannel(channel: Channel): void;
    inCall(): boolean;
    candidate?: Update;
}

export function openUpdatePanel(props: Props) {
    openModal(modal => <Modal {...modal} title="DASS Updates" size="md">
        <UpdatePanel {...props} />
    </Modal>);
}

export function UpdatePanel({ channel: initialChannel, changeChannel, inCall, candidate }: Props) {
    const [channel, setChannel] = useState(initialChannel);
    const [status, setStatus] = useState<Awaited<ReturnType<typeof Native.clientUpdateStatus>>>();
    const [update, setUpdate] = useState(candidate);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [confirmRestart, setConfirmRestart] = useState(false);

    async function refreshStatus() {
        setStatus(await Native.clientUpdateStatus());
    }

    useEffect(() => {
        void refreshStatus().catch(() => setMessage("Could not read the local updater status."));
    }, []);

    async function check() {
        setBusy(true);
        setUpdate(undefined);
        setMessage("Checking GitHub…");
        try {
            const result = await Native.checkClientUpdate(channel);
            setUpdate(result.update);
            setMessage(result.error ?? (result.update ? "" : "You’re up to date on this channel."));
        } catch {
            setMessage("Could not check for updates.");
        } finally {
            setBusy(false);
        }
    }

    async function install() {
        if (!update) return;
        setBusy(true);
        setMessage(update.channel === "dev" ? "Building locally. This can take several minutes." : "Downloading and verifying the release…");
        try {
            const result = await Native.stageClientUpdate(update.channel, update.id);
            setMessage(result.error ?? (result.ok ? "Update ready. Restart to apply it." : ""));
            await refreshStatus();
        } catch {
            setMessage("Could not stage the update.");
        } finally {
            setBusy(false);
        }
    }

    async function rollback() {
        setBusy(true);
        try {
            const staged = await Native.stageClientRollback();
            setMessage(staged ? "Previous build ready. Restart to restore it." : "Could not stage the previous build.");
            await refreshStatus();
        } catch {
            setMessage("Could not stage the previous build.");
        } finally {
            setBusy(false);
        }
    }

    function restart() {
        if (inCall() && !confirmRestart) {
            setConfirmRestart(true);
            setMessage("Restarting will leave your current voice call and end any streams. You can restart later.");
            return;
        }
        relaunch();
    }

    const releaseLink = update && update.channel !== "dev" ? pluginReleaseUrl(update.id) : undefined;
    const canInstall = status?.managed && (update?.channel === "dev" || status.stableReady);
    return <>
        <Paragraph>DASS Updates{status && ` · Installed: ${status.version}${status.commit ? ` (${status.commit.slice(0, 12)})` : ""}`}</Paragraph>
        {channel === "auto" && status && <Paragraph>Tracking {status.branch ? `Dev · ${status.branch}` : "Stable"}.</Paragraph>}
        {status && !status.managed && <Paragraph>Set up a managed DASS install once to install updates here.</Paragraph>}
        {status?.managed && !status.stableReady && <Paragraph>Stable and Pre-release installation require the DASS release public key.</Paragraph>}
        {status?.rolledBack && <Paragraph>The last update did not finish starting. DASS restored the working build.</Paragraph>}
        <Select options={CHANNELS} isDisabled={busy} select={value => {
            if (value !== "auto" && value !== "stable" && value !== "prerelease" && value !== "dev") return;
            setChannel(value);
            changeChannel(value);
            setUpdate(undefined);
            setMessage("");
        }} isSelected={value => value === channel} serialize={value => String(value)} />
        <Button onClick={check} disabled={busy || status?.pending}>Check now</Button>
        {update && !status?.pending && <>
            <Paragraph>{update.channel === "dev" ? `Dev main · ${update.id.slice(0, 12)}` : `${update.channel === "stable" ? "Stable" : "Pre-release"} ${update.id}`}</Paragraph>
            {releaseLink
                ? <Button onClick={() => { void Native.openPluginRelease(update.id); }}>Release notes and manual download</Button>
                : <a href={`https://github.com/${RELEASE_REPOSITORY}/commit/${update.id}`} target="_blank" rel="noreferrer">View commit</a>}
            {canInstall && <Button onClick={install} disabled={busy}>{update.channel === "dev" ? "Build update" : "Download update"}</Button>}
        </>}
        {status?.pending
            ? <Button onClick={restart}>{confirmRestart ? "Leave call and restart" : "Restart to apply"}</Button>
            : status?.canRollback && <Button onClick={rollback} disabled={busy}>Restore previous build</Button>}
        {message && <pre role="status" style={{ whiteSpace: "pre-wrap", maxHeight: 230, overflow: "auto" }}>{message}</pre>}
    </>;
}
