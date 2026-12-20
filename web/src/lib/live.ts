// A live stream from the server (src/http.ts, wsEvents) over a WebSocket, not an EventSource: a
// browser keeps at most 6 HTTP connections to one server and WebKitGTK counts each open event
// stream among them. A workspace's page holds one per project and one for the chat, so with 5
// projects nothing else got a connection: opening a terminal or sending a message hung.
// WebSockets aren't counted. Like an EventSource it connects again by itself; the server starts
// each connection with the whole state. It returns what closes it for good.

const wsUrl = (path: string) => { const u = new URL(path, location.href); u.protocol = u.protocol === "https:" ? "wss:" : "ws:"; return u.href; };

export function live(path: string, onmessage: (e: any) => void): () => void {
  let wait = 500, ws: WebSocket, again = 0, closed = false;
  const open = () => {
    ws = new WebSocket(wsUrl(path));
    ws.onopen = () => (wait = 500);
    ws.onmessage = (m) => onmessage(JSON.parse(m.data));
    ws.onclose = () => { if (!closed) { again = window.setTimeout(open, wait); wait = Math.min(wait * 2, 5000); } };
  };
  open();
  return () => { closed = true; clearTimeout(again); ws.close(); };
}
