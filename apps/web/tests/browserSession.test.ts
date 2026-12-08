import { describe, expect, test } from "bun:test";
import { DassBrowserSession } from "../src/client/browserSession";
import { FakeSocket, tick } from "./fakeSocket";

function authenticatedReply(socket: FakeSocket): void {
  socket.reply({
    type: "authenticated",
    expires_at_unix_seconds: Math.floor(Date.now() / 1000) + 600,
  });
}

describe("browser session signaling", () => {
  test("login -> directory over a fake socket, password forgotten on sign-out", async () => {
    const socket = new FakeSocket();
    const session = new DassBrowserSession("wss://dass.example:8080/v1/ws", (url, protocol) => {
      expect(url).toBe("wss://dass.example:8080/v1/ws");
      expect(protocol).toBe("dass.v1");
      return socket;
    });
    const signIn = session.signIn("alice", "a-long-password");
    socket.open();
    await tick();
    expect(socket.sentOperations().at(-1)?.type).toBe("account_login");
    authenticatedReply(socket);
    await signIn;
    expect(session.signedIn).toBe(true);
    expect(session.hasRetainedPassword()).toBe(true);

    const directory = session.fetchDirectory("general");
    await tick();
    expect(socket.sentOperations().at(-1)).toEqual({ type: "directory", room_id: "general" });
    socket.reply({
      type: "directory",
      room_id: "general",
      publisher_ids: ["pub-1"],
      publishers: [{ publisher_id: "pub-1", display_name: "Studio PC" }],
    });
    expect(await directory).toEqual([{ publisherId: "pub-1", displayName: "Studio PC" }]);

    session.signOut();
    expect(session.hasRetainedPassword()).toBe(false);
    expect(session.signedIn).toBe(false);
    await expect(session.fetchDirectory("general")).rejects.toThrow();
  });

  test("failed login surfaces the backend rejection and retains no password", async () => {
    const socket = new FakeSocket();
    const session = new DassBrowserSession("wss://dass.example/v1/ws", () => socket);
    const signIn = session.signIn("alice", "wrong-password");
    socket.open();
    await tick();
    socket.reply({ type: "rejected", code: "unauthorized" });
    await expect(signIn).rejects.toThrow();
    expect(session.hasRetainedPassword()).toBe(false);
    expect(session.signedIn).toBe(false);
  });

  test("remembered login sends a web access token without retaining a password", async () => {
    const socket = new FakeSocket();
    const session = new DassBrowserSession("wss://dass.example/v1/ws", () => socket);
    const token = "f".repeat(64);
    const authentication = session.signInWithToken("alice", async () => token);
    await tick();
    socket.open();
    await tick();
    expect(socket.sentOperations().at(-1)).toEqual({ type: "login", credential: `web:${token}` });
    authenticatedReply(socket);
    await authentication;
    expect(session.signedIn).toBe(true);
    expect(session.hasRetainedPassword()).toBe(false);
    session.signOut();
  });

  test("credential validation rejects malformed identifiers before connecting", async () => {
    const session = new DassBrowserSession("wss://dass.example/v1/ws", () => new FakeSocket());
    await expect(session.signIn("not valid!", "a-long-password")).rejects.toThrow();
    await expect(session.signIn("alice", "")).rejects.toThrow();
    expect(session.hasRetainedPassword()).toBe(false);
  });

  test("signing out cancels an in-flight login", async () => {
    const socket = new FakeSocket();
    const session = new DassBrowserSession("wss://dass.example/v1/ws", () => socket);
    const authentication = session.signIn("alice", "a-long-password");
    socket.open();
    await tick();
    session.signOut();
    await expect(authentication).rejects.toThrow();
    expect(session.signedIn).toBe(false);
    expect(session.hasRetainedPassword()).toBe(false);
  });
});
