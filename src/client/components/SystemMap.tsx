/**
 * The system map: processes as nodes, live message-passing as edges.
 *
 * Node positions persist across snapshots (keyed by pid) so the layout settles once
 * and then stays put. A graph that reshuffles every 500ms is unreadable, and this is
 * the difference between a demo that looks alive and one that looks broken.
 */

import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY,
  type Simulation, type SimulationLinkDatum, type SimulationNodeDatum,
} from "d3-force";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Process, Snapshot } from "../../shared/types.js";
import { STATE_COLOUR, fmtDuration, worstThread } from "../palette.js";

interface Node extends SimulationNodeDatum {
  pid: number;
  label: string;
  radius: number;
  colour: string;
  threadCount: number;
  cpu?: number;
  alert: "none" | "warn" | "critical";
  worstState: string;
  worstAgeMs: number;
  /** worstAgeMs is a lower bound: the thread was already in this state at the first poll. */
  worstAgeApprox: boolean;
}

interface Link extends SimulationLinkDatum<Node> {
  from: number;
  to: number;
  rate: number;
  inversion: boolean;
}

export function SystemMap({
  snapshot, selectedPid, onSelect,
}: {
  snapshot: Snapshot | null;
  selectedPid: number | null;
  onSelect: (pid: number | null) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 520 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [, forceRender] = useState(0);

  // Persistent simulation state.
  const nodesRef = useRef(new Map<number, Node>());
  const linksRef = useRef<Link[]>([]);
  const simRef = useRef<Simulation<Node, Link> | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const inversionPairs = useMemo(() => {
    const s = new Set<string>();
    for (const inv of snapshot?.inversions ?? []) s.add(`${inv.blockedPid}->${inv.holderPid}`);
    return s;
  }, [snapshot?.inversions]);

  // Fold each snapshot into the persistent node/link sets.
  useEffect(() => {
    if (!snapshot) return;

    const alertByPid = new Map<number, "warn" | "critical">();
    for (const a of snapshot.alerts) {
      const cur = alertByPid.get(a.pid);
      if (cur !== "critical") alertByPid.set(a.pid, a.severity);
    }

    const live = new Set<number>();
    for (const p of snapshot.processes) {
      live.add(p.pid);
      const worst = worstThread(p.threads);
      const next = {
        pid: p.pid,
        label: p.shortName,
        radius: nodeRadius(p),
        colour: worst ? (STATE_COLOUR[worst.state] ?? "#52525b") : "#52525b",
        threadCount: p.threads.length,
        ...(p.cpuPercent !== undefined ? { cpu: p.cpuPercent } : {}),
        alert: alertByPid.get(p.pid) ?? ("none" as const),
        worstState: worst?.state ?? "UNKNOWN",
        worstAgeMs: worst?.stateAgeMs ?? 0,
        worstAgeApprox: worst?.stateAgeIsLowerBound === true,
      };

      const existing = nodesRef.current.get(p.pid);
      if (existing) Object.assign(existing, next);
      else {
        // Ring seed: evenly spaced around the centre, so even before the simulation
        // settles nothing overlaps and nothing starts off-screen.
        const i = nodesRef.current.size;
        const ring = Math.min(size.w, size.h) * 0.3;
        const angle = (i * 2.399963) % (Math.PI * 2);  // golden angle
        nodesRef.current.set(p.pid, {
          ...next,
          x: size.w / 2 + Math.cos(angle) * ring,
          y: size.h / 2 + Math.sin(angle) * ring,
        });
      }
    }

    for (const pid of [...nodesRef.current.keys()]) {
      if (!live.has(pid)) nodesRef.current.delete(pid);
    }

    linksRef.current = snapshot.edges
      .filter((e) => nodesRef.current.has(e.fromPid) && nodesRef.current.has(e.toPid))
      .map((e) => ({
        source: nodesRef.current.get(e.fromPid)!,
        target: nodesRef.current.get(e.toPid)!,
        from: e.fromPid,
        to: e.toPid,
        rate: e.msgPerSec ?? 0,
        inversion: inversionPairs.has(`${e.fromPid}->${e.toPid}`),
      }));

    const nodes = [...nodesRef.current.values()];

    const linkForce = () =>
      forceLink<Node, Link>(linksRef.current).id((d) => d.pid).distance(130).strength(0.3);

    /** Keeps every node inside the visible panel. Without this, repulsion wins. */
    const clamp = () => {
      const { w, h } = sizeRef.current;
      for (const n of nodes) {
        const pad = n.radius + 34;             // room for the label under each node
        if (n.x != null) n.x = Math.max(pad, Math.min(w - pad, n.x));
        if (n.y != null) n.y = Math.max(pad, Math.min(h - pad, n.y));
      }
    };

    if (!simRef.current) {
      simRef.current = forceSimulation<Node, Link>(nodes)
        // Gentler repulsion, and capped range so distant nodes stop pushing each other away.
        .force("charge", forceManyBody<Node>().strength(-220).distanceMax(320))
        .force("collide", forceCollide<Node>((d) => d.radius + 26).strength(0.9))
        // Centring that acts on every node, linked or not.
        .force("x", forceX<Node>(() => sizeRef.current.w / 2).strength(0.07))
        .force("y", forceY<Node>(() => sizeRef.current.h / 2).strength(0.07))
        .force("link", linkForce())
        .alphaDecay(0.04)
        .on("tick", () => { clamp(); forceRender((n) => n + 1); });
    } else {
      const sim = simRef.current;
      sim.nodes(nodes);
      sim.force("link", linkForce());
      sim.on("tick", () => { clamp(); forceRender((n) => n + 1); });
      // A nudge, not a restart — the layout should settle once and stay put.
      sim.alpha(Math.max(sim.alpha(), 0.1)).restart();
    }
  }, [snapshot, size.w, size.h, inversionPairs]);

  // forceX/forceY read sizeRef directly, so a resize just needs a reheat.
  useEffect(() => {
    simRef.current?.alpha(0.3).restart();
  }, [size.w, size.h]);

  useEffect(() => () => { simRef.current?.stop(); }, []);

  const nodes = [...nodesRef.current.values()];
  const links = linksRef.current;

  return (
    <div ref={wrap} className="relative w-full h-full">
      <svg width={size.w} height={size.h} className="block">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#4b5a73" />
          </marker>
          <marker id="arrow-bad" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#ef4444" />
          </marker>
        </defs>

        {/* Edges first, so nodes sit on top. */}
        <g>
          {links.map((l) => {
            const s = l.source as Node, t = l.target as Node;
            if (s.x == null || s.y == null || t.x == null || t.y == null) return null;
            // Stop the line at the node's edge so the arrowhead is visible.
            const dx = t.x - s.x, dy = t.y - s.y;
            const len = Math.hypot(dx, dy) || 1;
            const x2 = t.x - (dx / len) * (t.radius + 7);
            const y2 = t.y - (dy / len) * (t.radius + 7);

            return (
              <g key={`${l.from}->${l.to}`}>
                <line
                  x1={s.x} y1={s.y} x2={x2} y2={y2}
                  stroke={l.inversion ? "#ef4444" : "#4b5a73"}
                  strokeWidth={l.inversion ? 2.4 : 1.4}
                  strokeDasharray="4 4"
                  className="edge-active"
                  markerEnd={l.inversion ? "url(#arrow-bad)" : "url(#arrow)"}
                  opacity={l.inversion ? 0.95 : 0.6}
                />
                {l.inversion && (
                  <text
                    x={(s.x + x2) / 2} y={(s.y + y2) / 2 - 7}
                    textAnchor="middle" className="fill-red-400 text-[9px] font-semibold"
                  >
                    PRIORITY INVERSION
                  </text>
                )}
              </g>
            );
          })}
        </g>

        <g>
          {nodes.map((n) => {
            if (n.x == null || n.y == null) return null;
            const selected = n.pid === selectedPid;

            return (
              <g key={n.pid} transform={`translate(${n.x},${n.y})`}
                 onClick={() => onSelect(selected ? null : n.pid)}
                 className="cursor-pointer">
                {n.alert !== "none" && (
                  <circle className="alert-ring"
                          fill="none"
                          stroke={n.alert === "critical" ? "#ef4444" : "#fbbf24"}
                          strokeWidth={1.5} />
                )}
                <circle
                  r={n.radius}
                  fill="#11161f"
                  stroke={n.colour}
                  strokeWidth={selected ? 3 : 1.8}
                />
                {/* Inner disc scaled by CPU — a quiet load indicator. */}
                {n.cpu !== undefined && n.cpu > 0 && (
                  <circle r={Math.min(n.radius - 4, 3 + n.cpu * 0.5)}
                          fill={n.colour} opacity={0.22} />
                )}
                <text textAnchor="middle" y={4}
                      className="fill-text text-[10px] pointer-events-none select-none">
                  {n.pid}
                </text>
                <text textAnchor="middle" y={n.radius + 13}
                      className="fill-text-dim text-[10px] pointer-events-none select-none">
                  {n.label}
                </text>
                {n.worstAgeMs > 1000 && (
                  <text textAnchor="middle" y={n.radius + 24}
                        className="fill-amber-400 text-[9px] pointer-events-none select-none">
                    {n.worstState} {n.worstAgeApprox ? "\u2265" : ""}{fmtDuration(n.worstAgeMs)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {nodes.length === 0 && (
        <div className="absolute inset-0 grid place-items-center text-text-faint text-xs">
          waiting for the first snapshot…
        </div>
      )}
    </div>
  );
}

/** Bigger processes have more threads. Clamped so one fat process can't dominate. */
function nodeRadius(p: Process): number {
  return Math.min(30, 13 + Math.sqrt(p.threads.length) * 4);
}
