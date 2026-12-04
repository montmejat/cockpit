import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "@xterm/xterm/css/xterm.css";
import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { connectLive } from "./lib/state.svelte";
import { applyAccent } from "./lib/desktop";
import { auditCrisp } from "./lib/crisp";

applyAccent();
connectLive();
// A file dropped where nothing takes it would replace the page with it (the desktop app also refuses
// that navigation): files are only dropped where a handler takes them (the chat).
addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
addEventListener("drop", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
mount(App, { target: document.getElementById("app")! });
if (import.meta.env.DEV) auditCrisp();
