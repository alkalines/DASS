/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { expect, test } from "bun:test";

import { CallPresentation, isDassParticipant, pipParticipantFor, projectParticipants, type DassParticipant } from "../../plugins/dass/callPresentation";
import { DISCORD_PIP_PATCHES } from "../../plugins/dass/discordAdapter";
import type { WatchStatus } from "../../plugins/dass/watching";

const remoteShare = { roomId: "call", shareId: "publisher" };
const otherShare = { roomId: "call", shareId: "other" };
const local = projectParticipants([{ key: "dass-local:call", kind: "local" }])[0];
const remote = projectParticipants([{ key: "dass-remote:call:publisher", kind: "remote", share: remoteShare }])[0];
const other = projectParticipants([{ key: "dass-remote:call:other", kind: "remote", share: otherShare }])[0];
const receiving = (share: typeof remoteShare): WatchStatus => ({ phase: "watching", message: "", shares: [], candidates: [], watchingShare: share, stream: {} as MediaStream });
const loading = (share: typeof remoteShare): WatchStatus => ({ phase: "loading", message: "", shares: [], candidates: [], watchingShare: share });

test("PiP prefers received streams over the local preview", () => {
    expect(pipParticipantFor(undefined, [local], [])).toBe(local);
    expect(pipParticipantFor(remote, [local, remote], [receiving(remoteShare)])).toBe(remote);
    expect(pipParticipantFor(undefined, [local, remote], [receiving(remoteShare)])).toBe(remote);
    expect(pipParticipantFor(remote, [local, remote], [loading(remoteShare)])).toBe(local);
    // Not publishing: the focused remote share that is actually received.
    expect(pipParticipantFor(remote, [remote, other], [receiving(remoteShare), receiving(otherShare)])).toBe(remote);
    // No (receiving) focus: the last watched remote stream.
    expect(pipParticipantFor(undefined, [remote, other], [receiving(remoteShare), receiving(otherShare)])).toBe(other);
    expect(pipParticipantFor(remote, [remote, other], [loading(remoteShare), receiving(otherShare)])).toBe(other);
    // A merely listed or still-loading remote share never opens or fills the popup.
    expect(pipParticipantFor(remote, [remote], [loading(remoteShare)])).toBeUndefined();
    expect(pipParticipantFor(undefined, [remote], [])).toBeUndefined();
    expect(pipParticipantFor(undefined, [], [])).toBeUndefined();
});

test("PiP remembers remote focus across grid and local selection until stop or reset", () => {
    const call = new CallPresentation();
    const participants = [local, remote, other];
    const watches = [receiving(remoteShare), receiving(otherShare)];
    const popup = () => pipParticipantFor(call.getPipFocus(participants), participants, watches);
    expect(popup()).toBe(other);
    call.select("call", remote, participants);
    call.select("call", remote, participants);
    expect(call.getSelected("call", participants)).toBeUndefined();
    expect(popup()).toBe(remote);
    call.select("call", local, participants);
    expect(popup()).toBe(remote);
    call.forgetWatch(remote.id);
    expect(popup()).toBe(other);
    call.select("call", remote, participants);
    call.reset();
    expect(popup()).toBe(other);
});

function applyPatch(source: string, patchIndex: number) {
    const patch = DISCORD_PIP_PATCHES[patchIndex];
    if (!patch) throw new Error(`Missing PiP patch ${patchIndex}`);
    let patched = source;
    for (const replacement of patch.replacement) {
        const regex = new RegExp(replacement.match.source.replaceAll("\\i", "(?:[A-Za-z_$][\\w$]*)"));
        expect([...patched.matchAll(new RegExp(regex.source, "g"))]).toHaveLength(1);
        patched = patched.replace(regex, replacement.replace as string);
    }
    return patched;
}

test("PiP opener counts DASS content alongside native streams", () => {
    const source = `function hasStream(e){let n=null!=e&&cT.A.getAllActiveStreams().some(t=>!th.A.isParticipantPoppedOut(e,(0,d5._z)(t)));return !!n}`;
    const patched = applyPatch(source, 0);
    const make = (streams: unknown[], dass: boolean) => new Function("cT", "th", "d5", "$self",
        `${patched};return hasStream;`)(
        { A: { getAllActiveStreams: () => streams } }, { A: { isParticipantPoppedOut: () => false } },
        { _z: () => "key" }, { hasPipContent: () => dass });
    expect(make([], true)("call")).toBe(true);
    expect(make([], false)("call")).toBe(false);
    expect(make([{}], false)("call")).toBe(true);
    expect(make([], true)("other")).toBe(true);
});

// Faithful excerpt of the live PiP content component's patched surfaces:
// the viewProperties getter, the render content branch, connected wrapper.
const pipSource = `class ec{constructor(e){this.props=e}
get viewProperties(){let{participantOnScreen:e,currentUserId:t,channel:n}=this.props,i=(0,el.Ay)(e),r=null!=e&&e.type!==el.lp.ACTIVITY&&e.user.id===t;return{canPopout:i&&!r,canSettings:i&&r,canStopStream:i,canSeeViewers:i,canSeeParticipantName:(e?.type===el.lp.STREAM||e?.type===el.lp.USER)&&n.type!==es.rbe.DM,canDisconnect:!i,isSelf:r}}
renderParticipantName(){let{channel:e,participantOnScreen:t}=this.props;if(t?.type===el.lp.STREAM||t?.type===el.lp.USER){return "native-name"}return null}
handleStopStream=()=>{let{participantOnScreen:e}=this.props;invariant((0,el.Ay)(e));(0,D.A)(e.stream)};
renderSettingsIcon=()=>{let{participantOnScreen:e,activeStreams:t}=this.props;invariant((0,el.Ay)(e));let n=t.find(t=>(0,y._z)(t)===e.id);return null==n?null:(0,i.jsx)(V.A,{stream:n})};
renderContent(){let{participantOnScreen:n}=this.props,o=null,c=null;return n?.type!==el.lp.ACTIVITY&&(null!=o?c=o:(0,el.Ay)(n)?c=(0,i.jsx)(J.A,{streamKey:n.id},n.id):n?.type===el.lp.USER&&(c="camera"))?c:null}}
function connected(e){let{channel:t}=e,a=e.nativeParticipant;return (0,i.jsx)(ec,{channel:t,streamId:l,participantOnScreen:a,isVideoAvailable:!0})}`;

function pipEnv() {
    return {
        el: { Ay: (participant: { type?: string; } | undefined) => participant?.type === "stream", lp: { ACTIVITY: "activity", STREAM: "stream", USER: "user" } },
        es: { rbe: { DM: "dm" } },
        i: { jsx: (component: unknown, props: Record<string, unknown>) => ({ component, props }) },
        J: { A: "native-video" },
        V: { A: "native-settings" },
        D: { A: (stream: unknown) => nativeStops.push(stream) },
        y: { _z: (stream: { id: string; }) => stream.id },
        invariant: (condition: boolean) => { if (!condition) throw new Error("native invariant"); },
        l: "stream-id"
    };
}
const nativeStops: unknown[] = [];

function patchedPip(adapter: Record<string, unknown>) {
    const env = pipEnv();
    const patched = applyPatch(pipSource, 1);
    return new Function("env", "$self", `const {${Object.keys(env).join(",")}}=env;${patched};return {ec, connected};`)(env, adapter) as {
        ec: new (props: Record<string, unknown>) => { viewProperties: Record<string, unknown>; renderContent(): unknown;
            renderParticipantName(): unknown; handleStopStream(): void; renderSettingsIcon(): unknown; };
        connected: (props: Record<string, unknown>) => { props: Record<string, unknown>; };
    };
}

const dassStops: string[] = [];
const dassAdapter = {
    isDassParticipant,
    pipParticipant: (native: unknown) => (native as { dass?: DassParticipant; } | undefined)?.dass ?? native,
    renderPipTile: (participant: DassParticipant, channel: { id: string; }, width: number) => ({ pip: participant.id, channel: channel.id, width }),
    renderPipName: (participant: DassParticipant) => `dass-name:${participant.id}`,
    handlePipStop: (participant: DassParticipant) => dassStops.push(participant.id),
    renderPipSettings: (participant: DassParticipant) => `dass-settings:${participant.id}`
};

test("PiP content renders DASS participants without native-user assumptions or the disconnect button", () => {
    const { ec, connected } = patchedPip(dassAdapter);
    const channel = { id: "call", type: "guild" };
    for (const [participant, isSelf] of [[local, true], [remote, false]] as const) {
        const tile = new ec({ participantOnScreen: participant, currentUserId: "me", channel });
        expect(tile.viewProperties.canDisconnect).toBe(false);
        expect(tile.viewProperties.isSelf).toBe(isSelf);
        expect(tile.viewProperties.canPopout).toBe(false);
        // Both own and remote DASS streams get the dedicated stop button in that spot
        // (Stop Streaming for your own, Stop Watching for someone else's); settings is own-only.
        expect(tile.viewProperties.canStopStream).toBe(true);
        expect(tile.viewProperties.canSettings).toBe(isSelf);
        // The streamer name shows bottom-left for own and remote DASS streams alike.
        expect(tile.viewProperties.canSeeParticipantName).toBe(true);
        expect(tile.renderContent()).toEqual({ pip: participant.id, channel: "call", width: undefined });
        expect(tile.renderParticipantName()).toBe(`dass-name:${participant.id}`);
        tile.handleStopStream();
        expect(tile.renderSettingsIcon()).toBe(`dass-settings:${participant.id}`);
    }
    expect(dassStops).toEqual([local.id, remote.id]);
    expect(nativeStops).toEqual([]);
    // Native participants keep native behavior, including the disconnect button for non-streams.
    const nativeStream = new ec({ participantOnScreen: { type: "stream", user: { id: "other" } }, currentUserId: "me", channel });
    expect(nativeStream.viewProperties.canPopout).toBe(true);
    expect(nativeStream.viewProperties.canDisconnect).toBe(false);
    expect(nativeStream.renderContent()).toEqual({ component: "native-video", props: { streamKey: undefined } });
    const nativeUser = new ec({ participantOnScreen: { type: "user", user: { id: "other" } }, currentUserId: "me", channel });
    expect(nativeUser.viewProperties.canDisconnect).toBe(true);
    expect(nativeUser.renderContent()).toBe("camera");
    // Native stop/settings/name paths are untouched for native participants.
    const ownStream = { type: "stream", id: "own", user: { id: "me" }, stream: "s" };
    const own = new ec({ participantOnScreen: ownStream, currentUserId: "me", channel, activeStreams: [{ id: "own", stream: "s" }] });
    expect(own.renderParticipantName()).toBe("native-name");
    own.handleStopStream();
    expect(nativeStops).toEqual(["s"]);
    expect(own.renderSettingsIcon()).toEqual({ component: "native-settings", props: { stream: { id: "own", stream: "s" } } });
    // The connected wrapper substitutes the qualifying DASS participant for the native one.
    expect(connected({ channel, nativeParticipant: { dass: remote } }).props.participantOnScreen).toBe(remote);
    const nativeOnly = { type: "user" };
    expect(connected({ channel, nativeParticipant: nativeOnly }).props.participantOnScreen).toBe(nativeOnly);
});
