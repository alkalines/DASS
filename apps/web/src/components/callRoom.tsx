import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Maximize, MonitorPlay, MonitorUp, PhoneOff, Radio, RefreshCw, Volume2, VolumeX, X } from "lucide-react";
import {
    validateRoomId,
    type DassBrowserSession,
    type DirectoryPublisher,
} from "@/client/browserSession";
import {
    readBrowserCapabilities,
    SHARE_UNSUPPORTED_MESSAGE,
    type BrowserCapabilities,
} from "@/client/browserCapabilities";
import { browserIdentityStore } from "@/client/browserIdentity";
import { BrowserPublishSession, createDisplayCapture, type PendingViewer } from "@/client/publishSession";
import { BrowserWatchSession } from "@/client/watchSession";
import { trustPrompt } from "@/client/spike/e2ee";
import { useWebSession } from "@/client/webSession";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

export function CallRoom({ room, compact }: { room: string; compact: boolean }) {
  const { account } = useWebSession();
  const [call, setCall] = useState(0);
  if (!account) return null;
  if (!account.browser) {
    if (compact) return null;
    return (
      <Card>
        <CardHeader>
          <CardTitle>Watch &amp; share</CardTitle>
          <CardDescription role={account.browserError ? "alert" : "status"}>
            {account.browserError ?? "Connecting to the DASS signaling server…"}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return <BrowserWorkspace key={`${room}:${call}`} roomId={room} compact={compact} leave={() => setCall(value => value + 1)}
    {...account.browser} reconnecting={account.reconnecting} />;
}

function BrowserWorkspace({
  roomId,
  compact,
  leave,
  session,
  signalingUrl,
  reconnecting,
}: {
  roomId: string;
  compact: boolean;
  leave: () => void;
  session: DassBrowserSession;
  signalingUrl: string;
  reconnecting?: boolean;
}) {
  const navigate = useNavigate();
  const [capabilities, setCapabilities] = useState<BrowserCapabilities | undefined>(undefined);
  const [joined, setJoined] = useState(false);
  const [roomInput, setRoomInput] = useState(roomId);
  const [publishers, setPublishers] = useState<DirectoryPublisher[]>([]);
  const [directoryCheckedAt, setDirectoryCheckedAt] = useState<Date | undefined>(undefined);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const [watches, setWatches] = useState<DirectoryPublisher[]>([]);

  const [startingShare, setStartingShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [ownPublisherId, setOwnPublisherId] = useState<string | undefined>(undefined);
  const [previewStream, setPreviewStream] = useState<MediaStream | undefined>(undefined);
  const [pendingViewers, setPendingViewers] = useState<PendingViewer[]>([]);
  const [viewerCount, setViewerCount] = useState(0);

  const workspace = useRef<AbortController | undefined>(undefined);
  const publishRef = useRef<BrowserPublishSession | undefined>(undefined);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setCapabilities(readBrowserCapabilities());
  }, []);

  useEffect(() => {
    if (previewVideoRef.current) previewVideoRef.current.srcObject = previewStream ?? null;
  }, [previewStream]);

  useEffect(() => {
    const controller = new AbortController();
    workspace.current = controller;
    const stopMedia = () => {
      controller.abort();
      void publishRef.current?.stop();
    };
    window.addEventListener("pagehide", stopMedia);
    return () => {
      window.removeEventListener("pagehide", stopMedia);
      stopMedia();
    };
  }, []);

  useEffect(() => {
    if (reconnecting || compact) return;
    let active = true;
    async function refreshDirectory() {
      if (!session.signedIn) return;
      try {
        const directory = await session.fetchDirectory(roomId);
        if (active) {
          setPublishers(directory);
          setDirectoryCheckedAt(new Date());
        }
      } catch (caught) {
        if (active) setError(errorText(caught));
      }
    }
    void refreshDirectory();
    const timer = setInterval(() => void refreshDirectory(), 5_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session, roomId, reconnecting, refreshNonce, compact]);

  function onRoomChange(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    try {
      const nextRoom = roomInput.trim();
      validateRoomId(nextRoom);
      if (joined || nextRoom === roomId) return;
      void navigate({ to: "/", search: { room: nextRoom }, replace: true });
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  function watch(publisher: DirectoryPublisher) {
    setJoined(true);
    setWatches(current => current.some(item => item.publisherId === publisher.publisherId)
      ? current : [...current, publisher]);
    requestAnimationFrame(() => document.getElementById(`watch-${publisher.publisherId}`)?.scrollIntoView({ block: "nearest" }));
  }

  async function onStartShare() {
    const signal = workspace.current?.signal;
    if (!session.signedIn || !signal || signal.aborted || startingShare) return;
    setError(undefined);
    setStatus(undefined);
    setJoined(true);
    setStartingShare(true);
    try {
      validateRoomId(roomId.trim());
      if (!capabilities?.canShare) {
        throw new Error(capabilities?.shareUnsupportedMessage ?? SHARE_UNSUPPORTED_MESSAGE);
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      if (signal.aborted || !session.signedIn) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const publish = new BrowserPublishSession(session, signalingUrl, browserIdentityStore());
      publishRef.current = publish;
      publish.onPendingChange = (pending) => setPendingViewers(pending);
      publish.onViewerCountChange = (count) => setViewerCount(count);
      publish.onFailure = (message) => {
        setViewerCount(0);
        setSharing(false);
        setOwnPublisherId(undefined);
        setPreviewStream(undefined);
        setStatus(message);
      };
      await publish.start({
        roomId: roomId.trim(),
        capture: createDisplayCapture(stream),
        signal,
      });
      if (signal.aborted || !publish.publisherId) return;
      setOwnPublisherId(publish.publisherId);
      setPreviewStream(stream);
      setSharing(true);
      setRefreshNonce(value => value + 1);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setStartingShare(false);
    }
  }

  async function onStopShare() {
    await publishRef.current?.stop();
    publishRef.current = undefined;
    setSharing(false);
    setOwnPublisherId(undefined);
    setPreviewStream(undefined);
    setPendingViewers([]);
    setViewerCount(0);
    setRefreshNonce(value => value + 1);
    setStatus("Sharing stopped.");
  }

  return (
    <div className={compact ? "call-room compact" : "call-room"} hidden={compact && !joined}>
      {compact && joined && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-sidebar px-3 py-2">
          <Button asChild variant="secondary" className="flex-1">
            <Link to="/" aria-label={`Return to ${roomId}`}><Radio /> Return<span className="hidden truncate sm:inline">to {roomId}</span></Link>
          </Button>
          {watches.length > 0 && <span className="hidden text-sm sm:inline">{watches.length} on stage</span>}
          {pendingViewers.length > 0 && <Link to="/" className="text-sm underline">{pendingViewers.length} requests</Link>}
          {sharing && <Button variant="destructive" aria-label="Stop sharing" onClick={() => void onStopShare()}>
            <MonitorUp /> Stop<span className="hidden sm:inline">sharing</span>
          </Button>}
          <Button variant="destructive" size="icon" aria-label="Leave room" onClick={leave}><PhoneOff /></Button>
        </div>
      )}
      <div className="room-surface">
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Radio className="size-5 shrink-0 text-muted-foreground" />
          <h1 className="truncate font-semibold">{roomId}</h1>
          <Badge variant="secondary">{publishers.length} live</Badge>
        </div>
        <Button variant="ghost" size="icon" aria-label="Refresh streams" disabled={reconnecting} onClick={() => {
          setError(undefined);
          setRefreshNonce(value => value + 1);
        }}><RefreshCw /></Button>
        {!joined && (
          <form onSubmit={onRoomChange} className="flex w-full gap-2 lg:w-auto">
            <Label htmlFor="room" className="sr-only">Room name or Discord channel ID</Label>
            <Input id="room" className="h-11 min-w-0 text-base" placeholder="Room or channel ID" required value={roomInput}
              onChange={event => setRoomInput(event.target.value)} />
            <Button variant="secondary" disabled={roomInput.trim() === roomId}>Switch room</Button>
          </form>
        )}
      </header>
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          {error}
        </p>
      ) : null}
      {status ? <p role="status" className="text-sm">{status}</p> : null}
      {reconnecting ? (
        <p role="status" className="rounded-md border px-3 py-2 text-sm">
          Connection lost — reconnecting with a bounded retry…
        </p>
      ) : null}

      <section id="stage" aria-label="Room stage" className="room-stage">
          <div id="streams" className="stage-grid">
            {watches.map(publisher => (
              <WatchTile key={publisher.publisherId} {...{ publisher, roomId, session, signalingUrl }}
                close={() => setWatches(current => current.filter(item => item !== publisher))} />
            ))}
            {sharing && (
              <article className="stage-tile">
                <span className="live-label">Live</span>
                <video ref={previewVideoRef} autoPlay muted playsInline className="aspect-video max-h-[65dvh] w-full object-contain" />
                <div className="tile-caption">
                  <strong>Your share</strong> · {previewStream?.getAudioTracks().length ? "Audio on" : "Video only"} · {viewerCount} watching
                </div>
              </article>
            )}
            {publishers.map(publisher => {
              if (publisher.publisherId === ownPublisherId || watches.some(item => item.publisherId === publisher.publisherId)) return null;
              return (
                <article key={publisher.publisherId} className="stage-tile grid aspect-video place-items-center">
                  <span className="live-label">Live</span>
                  <div className="grid justify-items-center gap-3">
                    <span className="grid size-14 place-items-center rounded-full bg-secondary text-lg font-semibold">
                      {publisher.displayName.slice(0, 2).toUpperCase()}
                    </span>
                    <Button disabled={!capabilities?.canWatch || reconnecting || startingShare}
                      aria-label={`Watch ${publisher.displayName}`} onClick={() => watch(publisher)}><MonitorPlay /> Watch</Button>
                  </div>
                  <strong className="tile-caption truncate">{publisher.displayName}</strong>
                </article>
              );
            })}
            {!sharing && !watches.length && !publishers.length && (
              <div className="grid justify-items-center gap-3 p-5 text-center">
                <MonitorPlay className="size-10 text-muted-foreground" />
                <h2 className="text-lg font-semibold">{directoryCheckedAt ? "No one is sharing yet" : "Looking for streams…"}</h2>
                <p className="text-sm text-muted-foreground">Share your screen or invite someone with this room’s link.</p>
              </div>
            )}
          </div>
        <div id="share" className="call-controls">
          {!joined && <Button disabled={reconnecting || !capabilities?.canWatch} onClick={() => setJoined(true)}>Join room</Button>}
          {sharing ? (
            <Button variant="destructive" onClick={() => void onStopShare()}><MonitorUp /> Stop sharing</Button>
          ) : (
            <Button variant="secondary" onClick={() => void onStartShare()} disabled={!capabilities?.canShare || reconnecting || startingShare}>
              <MonitorUp /> {startingShare ? "Starting…" : "Share screen"}
            </Button>
          )}
          {joined && <Button variant="destructive" onClick={leave}><PhoneOff /> Leave</Button>}
          {capabilities?.canShare && !sharing && <p className="w-full text-center text-xs text-muted-foreground">
            Choose display audio in the browser picker when available.
          </p>}
          {capabilities && !capabilities.canShare && <p className="w-full text-center text-sm text-muted-foreground">
            {capabilities.mediaUnsupportedMessage ?? capabilities.shareUnsupportedMessage}
          </p>}
        </div>
      </section>
      {sharing && pendingViewers.length > 0 && (
        <section className="space-y-2 p-3">
          <h2 className="font-semibold">Viewer requests</h2>
          {pendingViewers.map((viewer) => (
                        <div key={viewer.requestId} className="rounded-md border px-3 py-2">
                          <p className="text-sm">
                            <strong>{viewer.displayName}</strong> ({viewer.viewerId}) — {trustPrompt(viewer.trust)}
                          </p>
                          {viewer.safetyNumber ? (
                            <p className="text-sm text-muted-foreground">Safety number: {viewer.safetyNumber}</p>
                          ) : null}
                          <div className="mt-2 flex flex-wrap gap-2">
                            {viewer.trust.kind === "changed" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void publishRef.current?.acceptViewerIdentity(viewer.requestId)}
                              >
                                Accept new identity
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              size="sm"
                              disabled={viewer.trust.kind === "changed"}
                              onClick={() => void publishRef.current?.decideView(viewer.requestId, "approve").then(() => setStatus("Viewer approved.")).catch((caught) => setError(errorText(caught)))}
                            >
                              Approve
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void publishRef.current?.decideView(viewer.requestId, "deny")}
                            >
                              Deny
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              onClick={() => void publishRef.current?.decideView(viewer.requestId, "block")}
                            >
                              Block
                            </Button>
                          </div>
                        </div>
          ))}
        </section>
      )}
      </div>
    </div>
  );
}

function WatchTile({ publisher, roomId, session, signalingUrl, close }: {
  publisher: DirectoryPublisher;
  roomId: string;
  session: DassBrowserSession;
  signalingUrl: string;
  close: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [stream, setStream] = useState<MediaStream>();
  const [failure, setFailure] = useState<string>();
  const [changed, setChanged] = useState<BrowserWatchSession>();
  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const watch = new BrowserWatchSession(session, signalingUrl, browserIdentityStore());
    let active = true;
    setFailure(undefined);
    setChanged(undefined);
    watch.onStreamEnded = () => {
      setStream(undefined);
      setFailure("Stream ended.");
    };
    const stop = () => {
      active = false;
      watch.stop();
    };
    window.addEventListener("pagehide", stop);
    void watch.watch({ roomId, publisherId: publisher.publisherId }).then(media => {
      if (active && watch.active) setStream(media);
    }).catch(error => {
      if (!active) return;
      if (watch.changedIdentity) setChanged(watch);
      setFailure(errorText(error));
    });
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [publisher, session, signalingUrl, roomId, attempt]);

  useEffect(() => {
    const player = video.current;
    if (!player || !stream) return;
    player.srcObject = stream;
    player.muted = false;
    setMuted(false);
    setPaused(false);
    void player.play().catch(async () => {
      if (player.srcObject !== stream) return;
      player.muted = true;
      try {
        await player.play();
      } catch {
        if (player.srcObject === stream) setPaused(true);
      }
    });
    return () => { player.srcObject = null; };
  }, [stream]);

  function toggleAudio() {
    const player = video.current;
    if (!player) return;
    player.muted = !player.muted;
    if (!player.muted) void player.play().catch(() => {
      player.muted = true;
      setPaused(player.paused);
    });
  }

  return (
    <article id={`watch-${publisher.publisherId}`} className="stage-tile watch-tile">
      {stream ? (
        <video ref={video} playsInline className="aspect-video max-h-[65dvh] w-full object-contain"
          onVolumeChange={event => setMuted(event.currentTarget.muted)}
          onPause={() => setPaused(true)} onPlaying={() => setPaused(false)} />
      ) : (
        <div className="grid min-h-36 place-content-center gap-3 p-4 pb-16 text-center text-sm">
          <p role="status">{failure ?? "Waiting for the publisher to approve your request…"}</p>
          {changed ? (
            <>
              <p>Identity changed for {changed.changedIdentity?.publisherAccount}. Confirm the new key with them outside DASS before accepting.</p>
              <Button onClick={() => void changed.acceptChangedIdentity().then(accepted => {
                if (accepted) setAttempt(value => value + 1);
              }).catch(error => setFailure(errorText(error)))}>Accept new identity and retry</Button>
            </>
          ) : failure ? <Button onClick={() => setAttempt(value => value + 1)}>Retry</Button> : null}
        </div>
      )}
      <div className="tile-controls">
        <strong className="min-w-0 flex-1 truncate px-2 text-sm">{publisher.displayName}</strong>
        {stream && <>
          {paused && <Button onClick={() => void video.current?.play().catch(() => setPaused(true))}>Play</Button>}
          <Button size="icon" variant="ghost" aria-label={muted ? "Unmute" : "Mute"} onClick={toggleAudio}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
          <Button variant="ghost" size="icon" aria-label="Fullscreen" onClick={() => {
            const player = video.current;
            if (!player?.requestFullscreen) {
              if (player) player.controls = true;
              return;
            }
            void player.requestFullscreen().catch(() => { player.controls = true; });
          }}><Maximize /></Button>
        </>}
        <Button variant="ghost" size="icon" onClick={close}
          aria-label={`${stream ? "Stop watching" : failure ? "Dismiss" : "Cancel request for"} ${publisher.displayName}`}><X /></Button>
      </div>
    </article>
  );
}
