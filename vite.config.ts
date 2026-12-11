import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    // 0.0.0.0, so a container's forwarded port reaches it at all.
    host: true,
    // A codespace serves the dev server from *.app.github.dev. Vite rejects a
    // Host header it does not recognise ("Blocked request. This host is not
    // allowed."), which looks like the app failing rather than the dev server
    // refusing. Allow the hosted dev-environment domains explicitly.
    allowedHosts: [".app.github.dev", ".githubpreview.dev", ".gitpod.io", "localhost"],
    // The browser talks to the collector over this same origin: see the comment
    // on defaultWsUrl() in src/client/useSnapshot.ts for why it cannot simply
    // open ws://host:7070.
    proxy: { "/ws": { target: "ws://localhost:7070", ws: true } },
  },
});
