// The live streams over a WebSocket (src/http.ts, wsEvents), as the page takes them: event streams
// held one HTTP connection each, and a workspace of 5 projects used up WebKitGTK's 6 per server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { wsEvents } from "../src/http.ts";

test("a stream over a WebSocket: the first message, then each one sent, and it unsubscribes on close", async () => {
  const sends = new Set<(e: unknown) => void>();
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer();
  server.on("upgrade", (req, sock, head) => wss.handleUpgrade(req, sock, head, (ws) =>
    wsEvents(ws, { type: "full", n: 0 }, (send) => { sends.add(send); return () => sends.delete(send); })));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;

  const got: unknown[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/events`);
  await new Promise<void>((ok) => ws.on("message", (m) => { got.push(JSON.parse(String(m))); if (got.length === 1) ok(); }));
  assert.deepEqual(got, [{ type: "full", n: 0 }]);
  assert.equal(sends.size, 1);

  const next = new Promise<void>((ok) => ws.once("message", () => ok()));
  for (const s of sends) s({ type: "patch", n: 1 });
  await next;
  assert.deepEqual(got.at(-1), { type: "patch", n: 1 });

  ws.close();
  for (let i = 0; i < 50 && sends.size; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(sends.size, 0);
  wss.close(); server.close();
});
