import { useEffect, useRef, useState, type FormEvent } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
import { browserDeviceIdentity, browserIdentityStore } from "@/client/browserIdentity";
import { BrowserPublishSession, createDisplayCapture, type PendingViewer } from "@/client/publishSession";
import { BrowserWatchSession } from "@/client/watchSession";
import { trustPrompt } from "@/client/spike/e2ee";
import { useWebSession } from "@/client/webSession";

const ROOM_SEARCH_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const Route = createFileRoute("/")({
  // The room lives in the link (?room=…), not in browser storage, so a
  // bookmark or shared link reopens the same room after a reload.
  validateSearch: (search: Record<string, unknown>): { room?: string } => ({
    room: typeof search.room === "string" && ROOM_SEARCH_PATTERN.test(search.room) ? search.room : undefined,
  }),
  component: HomePage,
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

function HomePage() {
  const { account } = useWebSession();
  if (!account) return null;
  if (!account.browser) {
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
  return <BrowserWorkspace {...account.browser} reconnecting={account.reconnecting} />;
}

function BrowserWorkspace({
  session,
  signalingUrl,
  reconnecting,
}: {
  session: DassBrowserSession;
  signalingUrl: string;
  reconnecting?: boolean;
}) {
  const navigate = useNavigate();
  const { room: roomFromSearch } = Route.useSearch();
  const [capabilities, setCapabilities] = useState<BrowserCapabilities | undefined>(undefined);
  const [backendStage, setBackendStage] = useState<string | undefined>(undefined);
  const [roomId, setRoomId] = useState(roomFromSearch ?? "general");
  const [roomInput, setRoomInput] = useState(roomFromSearch ?? "general");
  const [publishers, setPublishers] = useState<DirectoryPublisher[]>([]);
  const [directoryCheckedAt, setDirectoryCheckedAt] = useState<Date | undefined>(undefined);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const [watchingName, setWatchingName] = useState<string | undefined>(undefined);
  const [watchPending, setWatchPending] = useState(false);
  const [watchStream, setWatchStream] = useState<MediaStream | undefined>(undefined);
  const [changedPublisher, setChangedPublisher] = useState<string | undefined>(undefined);
  const [watchAudioEnabled, setWatchAudioEnabled] = useState(false);

  const [shareAudio, setShareAudio] = useState(false);
  const [startingShare, setStartingShare] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [ownPublisherId, setOwnPublisherId] = useState<string | undefined>(undefined);
  const [previewStream, setPreviewStream] = useState<MediaStream | undefined>(undefined);
  const [pendingViewers, setPendingViewers] = useState<PendingViewer[]>([]);
  const [viewerCount, setViewerCount] = useState(0);

  const workspace = useRef<AbortController | undefined>(undefined);
  const watchRef = useRef<BrowserWatchSession | undefined>(undefined);
  const publishRef = useRef<BrowserPublishSession | undefined>(undefined);
  const watchVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setCapabilities(readBrowserCapabilities());
  }, []);

  useEffect(() => {
    let active = true;
    void fetch("/api/capabilities", { headers: { accept: "application/json" } })
      .then(async (response) => {
        if (!active || !response.ok) return;
        const body = await response.json() as { available?: boolean; capabilities?: { stage?: unknown } };
        if (active && body.available && typeof body.capabilities?.stage === "string") {
          setBackendStage(body.capabilities.stage);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (roomFromSearch && roomFromSearch !== roomId) {
      setRoomId(roomFromSearch);
      setRoomInput(roomFromSearch);
      setPublishers([]);
    }
    // Only link changes drive this; local room submits navigate, which
    // then lands here with the same value.
  }, [roomFromSearch]);

  useEffect(() => {
    if (watchVideoRef.current) watchVideoRef.current.srcObject = watchStream ?? null;
  }, [watchStream]);

  useEffect(() => {
    if (previewVideoRef.current) previewVideoRef.current.srcObject = previewStream ?? null;
  }, [previewStream]);

  useEffect(() => {
    const controller = new AbortController();
    workspace.current = controller;
    const stopMedia = () => {
      controller.abort();
      void publishRef.current?.stop();
      watchRef.current?.stop();
    };
    window.addEventListener("pagehide", stopMedia);
    return () => {
      window.removeEventListener("pagehide", stopMedia);
      stopMedia();
    };
  }, []);

  useEffect(() => {
    if (reconnecting) return;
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
  }, [session, roomId, reconnecting, refreshNonce]);

  function onRoomChange(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    try {
      const nextRoom = roomInput.trim();
      validateRoomId(nextRoom);
      if (nextRoom === roomId) return;
      setPublishers([]);
      setDirectoryCheckedAt(undefined);
      setRoomId(nextRoom);
      void navigate({ to: "/", search: { room: nextRoom }, replace: true });
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  function stopWatching() {
    watchRef.current?.stop();
    watchRef.current = undefined;
    setWatchingName(undefined);
    setWatchPending(false);
    setWatchStream(undefined);
    setChangedPublisher(undefined);
    setWatchAudioEnabled(false);
  }

  async function onWatch(publisher: DirectoryPublisher) {
    if (!session.signedIn || watchRef.current) return;
    setError(undefined);
    setStatus(undefined);
    setChangedPublisher(undefined);
    const watch = new BrowserWatchSession(session, signalingUrl, browserIdentityStore());
    watchRef.current = watch;
    let hasVideo = false;
    try {
      validateRoomId(roomId.trim());
      watch.onStreamEnded = () => {
        if (!hasVideo || watchRef.current !== watch) return;
        watchRef.current = undefined;
        setWatchStream(undefined);
        setWatchPending(false);
        setWatchingName(undefined);
        setWatchAudioEnabled(false);
        setStatus("The stream ended.");
      };
      setWatchPending(true);
      setWatchingName(publisher.displayName);
      const stream = await watch.watch({ roomId: roomId.trim(), publisherId: publisher.publisherId });
      if (watchRef.current !== watch) return;
      hasVideo = true;
      setWatchPending(false);
      setWatchStream(stream);
      setStatus(`Watching ${publisher.displayName}.`);
    } catch (caught) {
      if (watchRef.current !== watch) return;
      setWatchPending(false);
      if (watch.changedIdentity) {
        setChangedPublisher(watch.changedIdentity.publisherAccount);
      } else {
        stopWatching();
      }
      setWatchingName(undefined);
      setError(errorText(caught));
    }
  }

  async function onAcceptChangedPublisher() {
    setError(undefined);
    const accepted = await watchRef.current?.acceptChangedIdentity();
    if (accepted) {
      stopWatching();
      setChangedPublisher(undefined);
      setStatus("New publisher identity accepted. Watch again to use it.");
    }
  }

  async function onStartShare() {
    const signal = workspace.current?.signal;
    if (!session.signedIn || !signal || signal.aborted || startingShare) return;
    setError(undefined);
    setStatus(undefined);
    setStartingShare(true);
    try {
      validateRoomId(roomId.trim());
      if (!capabilities?.canShare) {
        throw new Error(capabilities?.shareUnsupportedMessage ?? SHARE_UNSUPPORTED_MESSAGE);
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: shareAudio,
      });
      if (signal.aborted || !session.signedIn) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      let audioSelected = false;
      if (shareAudio) {
        if (stream.getAudioTracks().length === 0) {
          for (const track of stream.getTracks()) track.stop();
          throw new Error("Selected share audio is unavailable in this browser capture.");
        }
        audioSelected = true;
      } else {
        for (const track of stream.getAudioTracks()) track.stop();
      }
      const publish = new BrowserPublishSession(session, signalingUrl, browserIdentityStore());
      publishRef.current = publish;
      publish.onPendingChange = (pending) => setPendingViewers(pending);
      publish.onViewerCountChange = (count) => setViewerCount(count);
      publish.onFailure = (message) => {
        setSharing(false);
        setOwnPublisherId(undefined);
        setPreviewStream(undefined);
        setStatus(message);
      };
      await publish.start({
        roomId: roomId.trim(),
        capture: createDisplayCapture(stream, audioSelected),
        signal,
      });
      setOwnPublisherId(publish.publisherId);
      setPreviewStream(stream);
      setSharing(true);
      setStatus("Sharing your screen. You are the publisher; viewers must be approved below.");
      void browserDeviceIdentity();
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
    setStatus("Sharing stopped.");
  }

  return (
    <div className="space-y-4">
      {capabilities && !capabilities.canUseSecureContext ? (
        <Card>
          <CardContent className="pt-6">
            <p role="alert" className="text-sm">{capabilities.mediaUnsupportedMessage}</p>
          </CardContent>
        </Card>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          {error}
        </p>
      ) : null}
      {backendStage ? (
        <p role="status" className="text-sm text-muted-foreground">Server-side discovery: backend stage “{backendStage}”.</p>
      ) : null}
      {status ? <p role="status" className="text-sm">{status}</p> : null}
      {reconnecting ? (
        <p role="status" className="rounded-md border px-3 py-2 text-sm">
          Connection lost — reconnecting with a bounded retry…
        </p>
      ) : null}

      <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>
                Watch &amp; rooms <Badge variant="secondary">{roomId}</Badge>{" "}
                <Badge variant="outline">{publishers.length} live</Badge>
              </CardTitle>
              <CardDescription>
                Live publishers in this room, refreshed automatically every few seconds. Watching always needs the
                publisher's approval. Use the room your publishers are in — for plugin publishers that is their
                Discord channel ID; browser-only groups can pick any name here as long as everyone uses the same
                one. The room is kept in this page's link, so reloading or bookmarking it reopens the same room.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <form onSubmit={onRoomChange} className="grid max-w-sm gap-2">
                <Label htmlFor="room">Room</Label>
                <div className="flex gap-2">
                  <Input id="room" value={roomInput} onChange={(event) => setRoomInput(event.target.value)} required />
                  <Button type="submit" variant="outline" disabled={Boolean(startingShare || sharing || watchingName || changedPublisher)}>Change room</Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={Boolean(reconnecting || sharing || watchingName)}
                    onClick={() => {
                      setError(undefined);
                      setRefreshNonce((value) => value + 1);
                    }}
                  >
                    Refresh
                  </Button>
                </div>
              </form>
              <p className="text-xs text-muted-foreground" role="status">
                {directoryCheckedAt
                  ? `Directory last checked ${directoryCheckedAt.toLocaleTimeString()}.`
                  : "Checking the directory…"}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Publisher</TableHead>
                    <TableHead>Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {publishers.map((publisher) => {
                    const isOwnShare = publisher.publisherId === ownPublisherId;
                    return (
                      <TableRow key={publisher.publisherId}>
                        <TableCell>
                          {publisher.displayName}
                          {isOwnShare ? (
                            <>
                              {" "}<Badge variant="secondary">You</Badge>
                            </>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => void onWatch(publisher)}
                            disabled={!capabilities?.canWatch || isOwnShare || Boolean(watchingName || changedPublisher || reconnecting)}
                          >
                            {isOwnShare ? "Your share" : "Watch"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {publishers.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={2}>No live publishers in this room right now.</TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
              {capabilities && !capabilities.canWatch ? (
                <p className="text-sm text-muted-foreground">{capabilities.mediaUnsupportedMessage}</p>
              ) : null}
            </CardContent>
          </Card>

          {watchingName || watchStream ? (
            <Card>
              <CardHeader>
                <CardTitle>Watching {watchingName ?? "stream"}</CardTitle>
                <CardDescription>
                  {watchPending && !watchStream
                    ? "Waiting for the publisher to approve your request… You can stop watching below to cancel."
                    : "End-to-end encrypted stream. Audio starts muted."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <video ref={watchVideoRef} autoPlay playsInline className="w-full rounded-md bg-black" />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      const video = watchVideoRef.current;
                      if (!video) return;
                      if (watchAudioEnabled) {
                        video.muted = true;
                        setWatchAudioEnabled(false);
                      } else {
                        video.muted = false;
                        void video.play().catch(() => {
                          video.muted = true;
                          setError("Could not enable audio in this browser.");
                        });
                        setWatchAudioEnabled(true);
                      }
                    }}
                  >
                    {watchAudioEnabled ? "Mute audio" : "Enable audio"}
                  </Button>
                  {watchStream ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const video = watchVideoRef.current;
                        if (!video) return;
                        void video.requestFullscreen?.().catch(() => setError("Fullscreen is not available in this browser."));
                      }}
                    >
                      Fullscreen
                    </Button>
                  ) : null}
                  <Button type="button" variant="destructive" onClick={stopWatching}>
                    {watchPending && !watchStream ? "Cancel request" : "Stop watching"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : null}

          {changedPublisher ? (
            <Card>
              <CardHeader>
                <CardTitle>Publisher identity changed</CardTitle>
                <CardDescription>
                  The publisher key for “{changedPublisher}” differs from the key pinned on this device. The stream
                  was refused. Accept the new key only if you confirmed it with the publisher out of band.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Button type="button" onClick={() => void onAcceptChangedPublisher()}>
                  Accept new publisher identity
                </Button>
              </CardContent>
            </Card>
          ) : null}

          <Card id="share" className="scroll-mt-4">
            <CardHeader>
              <CardTitle>Share your screen</CardTitle>
              <CardDescription>
                {capabilities?.canShare
                  ? `Sharing asks your browser to pick a screen, window or tab, and publishes to room “${roomId}”. Viewers in that room can request to watch; you approve each one below.`
                  : (capabilities?.shareUnsupportedMessage ?? SHARE_UNSUPPORTED_MESSAGE)}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={shareAudio} onChange={(e) => setShareAudio(e.target.checked)} disabled={startingShare || sharing} />
                Include display/tab audio when offered by the browser
              </label>
              {!sharing ? (
                <Button type="button" onClick={() => void onStartShare()} disabled={!capabilities?.canShare || reconnecting || startingShare}>
                  {startingShare ? "Starting share…" : "Share screen"}
                </Button>
              ) : (
                <Button type="button" variant="destructive" onClick={() => void onStopShare()}>
                  Stop sharing
                </Button>
              )}
              {sharing ? (
                <>
                  <p className="text-sm">
                    You are sharing. <Badge variant="secondary">{viewerCount} viewer(s) approved</Badge>
                  </p>
                  <video ref={previewVideoRef} autoPlay muted playsInline className="w-full rounded-md bg-black" />
                  <div className="space-y-2">
                    <h3 className="text-sm font-medium">Viewer requests</h3>
                    {pendingViewers.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No pending requests.</p>
                    ) : (
                      pendingViewers.map((viewer) => (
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
                      ))
                    )}
                  </div>
                </>
              ) : null}
            </CardContent>
          </Card>
      </div>
    </div>
  );
}
