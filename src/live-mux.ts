// The page's live streams over ONE WebSocket (web/src/lib/live.ts): WebKitGTK keeps at most 6
// connections to a server and counts WebSockets among them, so a workspace's page (a stream per
// project, the chat's, a language server, a terminal…) used them all up and every other request
// waited for good (the merge requests' refresh spun forever).
//
// The page sends { o: id, path } to open a stream and { c: id } to close it; it gets { i: id, d }
// for each message and { i: id, end: true } when a stream ended (it opens it again). `source`
// says where a path's stream comes from: one of this server's own (project-server.ts), or a
// WebSocket to a project's server (workspace-host.ts), opened from here, where no limit applies.

import { WebSocket } from "ws";
import type { Subscribe } from "./http.ts";

export type Source =
  | { local: [unknown, Subscribe] }
  | { url: string; headers: Record<string, string> };

export function muxSocket(ws: WebSocket, source: (path: string) => Promise<Source | null> | Source | null) {
  const open = new Map<number, () => void>();
  const send = (m: unknown) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const ended = (id: number) => { if (open.delete(id)) send({ i: id, end: true }); };

  async function start(id: number, path: string) {
    open.set(id, () => {}); // taken, until its source is known
    const s = await Promise.resolve(source(path)).catch(() => null);
    if (!open.has(id)) return; // closed meanwhile
    if (!s) return ended(id);
    if ("local" in s) {
      const [first, subscribe] = s.local;
      send({ i: id, d: first });
      const off = subscribe((d) => send({ i: id, d }));
      open.set(id, off);
      return;
    }
    const up = new WebSocket(s.url, { headers: s.headers });
    up.on("message", (m) => { if (ws.readyState === ws.OPEN) ws.send(`{"i":${id},"d":${String(m)}}`); });
    up.on("close", () => ended(id));
    up.on("error", () => ended(id));
    open.set(id, () => up.terminate());
  }

  ws.on("message", (raw) => {
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (Number.isInteger(m?.o) && typeof m.path === "string" && !open.has(m.o)) void start(m.o, m.path);
    else if (Number.isInteger(m?.c)) { const off = open.get(m.c); open.delete(m.c); off?.(); }
  });
  const ping = setInterval(() => { if (ws.readyState === ws.OPEN) ws.ping(); }, 20000);
  ws.on("close", () => { clearInterval(ping); for (const off of open.values()) off(); open.clear(); });
}
