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

// All of the page's streams on one socket (src/live-mux.ts), WebKitGTK's 6 connections per server
// being otherwise used up by a workspace's streams.
test("one socket, many streams: local ones and a project server's, each tagged, closed one by one", async () => {
  const { muxSocket } = await import("../src/live-mux.ts");
  const listen = async (s: ReturnType<typeof createServer>) => { await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok)); return (s.address() as { port: number }).port; };
  // a project's server: a stream on its own path
  const ups = new Set<(e: unknown) => void>();
  const wssA = new WebSocketServer({ noServer: true }), a = createServer();
  a.on("upgrade", (req, sock, head) => wssA.handleUpgrade(req, sock, head, (ws) =>
    wsEvents(ws, { from: "project", cookie: req.headers.cookie }, (send) => { ups.add(send); return () => ups.delete(send); })));
  const pa = await listen(a);
  // the host: one local stream, and paths under /p/x/ from the project's server
  const locals = new Set<(e: unknown) => void>();
  const wssH = new WebSocketServer({ noServer: true }), h = createServer();
  h.on("upgrade", (req, sock, head) => wssH.handleUpgrade(req, sock, head, (ws) => muxSocket(ws, (path) =>
    path === "/api/events" ? { local: [{ from: "host" }, (send) => { locals.add(send); return () => locals.delete(send); }] }
    : path.startsWith("/p/x/") ? { url: `ws://127.0.0.1:${pa}${path.slice(4)}`, headers: { cookie: "t=1" } } : null)));
  const ph = await listen(h);

  const got: any[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${ph}/api/live`);
  ws.on("message", (m) => got.push(JSON.parse(String(m))));
  await new Promise((ok) => ws.on("open", ok));
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(f()); };
  ws.send(JSON.stringify({ o: 1, path: "/api/events" }));
  ws.send(JSON.stringify({ o: 2, path: "/p/x/api/events" }));
  ws.send(JSON.stringify({ o: 3, path: "/nowhere" }));
  await until(() => got.length >= 3);
  assert.deepEqual(got.find((m) => m.i === 1), { i: 1, d: { from: "host" } });
  assert.deepEqual(got.find((m) => m.i === 2), { i: 2, d: { from: "project", cookie: "t=1" } });
  assert.deepEqual(got.find((m) => m.i === 3), { i: 3, end: true });

  for (const s of ups) s({ n: 1 });
  await until(() => got.some((m) => m.i === 2 && m.d.n === 1));
  ws.send(JSON.stringify({ c: 2 }));
  await until(() => ups.size === 0);
  assert.equal(locals.size, 1);
  ws.close();
  await until(() => locals.size === 0);
  wssA.close(); wssH.close(); a.close(); h.close();
});
