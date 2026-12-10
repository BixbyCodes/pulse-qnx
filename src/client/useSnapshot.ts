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

/** Subscribes to the collector, reconnecting on its own if the server restarts. */
export function useSnapshotFeed(url = `ws://${location.hostname}:7070`): Feed {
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
