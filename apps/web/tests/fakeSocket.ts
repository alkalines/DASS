import type { BrowserSocket } from "../src/client/spike/signaling";

/** Minimal in-memory WebSocket double (pattern from tests/plugin/signaling.test.ts). */
export class FakeSocket extends EventTarget implements BrowserSocket {
  protocol = "dass.v1";
  readyState = 0;
  bufferedAmount = 0;
  readonly messages: string[] = [];
  closeCount = 0;

  send(message: string): void {
    this.messages.push(message);
  }

  close(): void {
    this.closeCount++;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  lastRequestId(): string {
    const parsed = JSON.parse(this.messages.at(-1)!) as { request_id: string };
    return parsed.request_id;
  }

  sentOperations(): Array<{ type: string; [key: string]: unknown }> {
    return this.messages.map((message) => (JSON.parse(message) as { operation: { type: string } }).operation);
  }

  reply(operation: unknown, requestId = this.lastRequestId()): void {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ protocol_version: 1, request_id: requestId, operation }),
      }),
    );
  }

  push(operation: unknown, requestId: string): void {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ protocol_version: 1, request_id: requestId, operation }),
      }),
    );
  }
}

export async function tick(rounds = 5): Promise<void> {
  for (let index = 0; index < rounds; index++) await Promise.resolve();
}
