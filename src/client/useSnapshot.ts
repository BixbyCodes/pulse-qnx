import { useEffect, useRef, useState } from "react";
import type { ServerMessage, Snapshot } from "../shared/types.js";

export interface Feed {
  snapshot: Snapshot | null;
  connected: boolean;
  target: string;
  error?: string;
  /** Wall-clock gap between the last two snapshots — the real observed cadence. */
  cadenceMs: number;
}

/**
 * Where to reach the collector.
 *
 * Same origin, through Vite's /ws proxy - not ws://host:7070. Three reasons,
 * and the middle one is fatal rather than inconvenient:
 *
 *  - A codespace or any hosted dev environment gives each forwarded port its
 *    OWN hostname (name-5173.app.github.dev, name-7070.app.github.dev). Taking
 *    the page's hostname and appending :7070 addresses a port that is not open
 *    on that host.
 *  - Such a page is served over HTTPS, and a browser refuses a plaintext ws://
 *    connection from an https:// page as mixed content. No retry helps.
 *  - The forwarded port is authenticated by cookie. A same-origin request sends
 *    it; a cross-origin one to another subdomain does not.
 *
 * Override with VITE_PULSE_WS when the collector is somewhere else entirely.
 */
function defaultWsUrl(): string {
  const configured = import.meta.env?.VITE_PULSE_WS;
  if (typeof configured === "string" && configured) return configured;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/ws`;
}

/** Subscribes to the collector, reconnecting on its own if the server restarts. */
export function useSnapshotFeed(url = defaultWsUrl()): Feed {
  const [feed, setFeed] = useState<Feed>({
    snapshot: null, connected: false, target: "connecting…", cadenceMs: 0,
  });
  const lastTs = useRef(0);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;

    const open = () => {
      ws = new WebSocket(url);

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data as string) as ServerMessage;
        if (msg.type === "snapshot") {
          const cadence = lastTs.current ? msg.data.ts - lastTs.current : 0;
          lastTs.current = msg.data.ts;
          setFeed((f) => ({ ...f, snapshot: msg.data, cadenceMs: cadence, connected: true }));
        } else {
          setFeed((f) => ({
            ...f, connected: msg.connected, target: msg.target,
            ...(msg.error !== undefined ? { error: msg.error } : { error: undefined }),
          }));
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setFeed((f) => ({ ...f, connected: false }));
        retry = setTimeout(open, 1200);
      };
      ws.onerror = () => ws?.close();
    };

    open();
    return () => { closed = true; if (retry) clearTimeout(retry); ws?.close(); };
  }, [url]);

  return feed;
}
