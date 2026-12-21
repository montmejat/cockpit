// The live streams from the server, all on ONE WebSocket (src/live-mux.ts). WebKitGTK keeps at
// most 6 connections to a server and counts WebSockets among them: with a socket per stream (a
// workspace's projects, the chat, a language server, a terminal) they were all taken and every
// other request waited for good. Event streams before them had the same problem.
//
// The socket is /api/live at the server's root: in a workspace that's its host, which reaches
// each project's server itself. Each stream starts with the whole state, so after the socket or
// a stream drops it is simply opened again. `live` returns what closes the stream for good.

const wsUrl = (path: string) => { const u = new URL(path, location.href); u.protocol = u.protocol === "https:" ? "wss:" : "ws:"; return u.href; };

type Stream = { path: string; on: (e: any) => void; again?: number };
const streams = new Map<number, Stream>();
let ws: WebSocket | null = null, ready = false, next = 1, wait = 500, retry = 0;

const sendNow = (m: unknown) => { if (ready) ws!.send(JSON.stringify(m)); };
const openOne = (id: number) => sendNow({ o: id, path: streams.get(id)!.path });

function connect() {
  clearTimeout(retry); ready = false;
  ws = new WebSocket(wsUrl("/api/live"));
  ws.onopen = () => { ready = true; wait = 500; for (const id of streams.keys()) openOne(id); };
  ws.onmessage = (m) => {
    const x = JSON.parse(m.data), s = streams.get(x.i);
    if (!s) return;
    if (x.end) { clearTimeout(s.again); s.again = window.setTimeout(() => streams.has(x.i) && openOne(x.i), 1000); }
    else s.on(x.d);
  };
  ws.onclose = () => {
    ready = false; ws = null;
    if (streams.size) { retry = window.setTimeout(connect, wait); wait = Math.min(wait * 2, 5000); }
  };
}

export function live(path: string, onmessage: (e: any) => void): () => void {
  const id = next++;
  streams.set(id, { path: new URL(path, location.href).pathname, on: onmessage });
  if (!ws) connect(); else openOne(id);
  return () => { const s = streams.get(id); if (!s) return; clearTimeout(s.again); streams.delete(id); sendNow({ c: id }); };
}
