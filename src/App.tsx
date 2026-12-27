import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ExternalLink,
  Hand,
  MousePointer,
  Pen,
  Redo2,
  Square,
  StickyNote,
  Trash2,
  Undo2,
  Users,
  Wifi,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  CanvasElement,
  CanvasPeer,
  ClientCanvasMsg,
  ServerCanvasMsg,
  StickyColor,
} from './shared/protocol';

type Tool = 'select' | 'pan' | 'sticky' | 'rect' | 'pen' | 'arrow';

const ROOM_ID = 'design-board';
const PEER_COLORS = ['#22d3ee', '#818cf8', '#34d399', '#f472b6', '#fbbf24'];
const STICKY_COLORS: StickyColor[] = ['#fef08a', '#a5f3fc', '#bbf7d0', '#fbcfe8'];

export function App() {
  const [clientId] = useState(() => `usr_${Math.random().toString(36).slice(2, 8)}`);
  const [peerName] = useState(() => `Dev-${Math.floor(100 + Math.random() * 900)}`);
  const [peerColor] = useState(
    () => PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)]
  );

  const [elements, setElements] = useState<CanvasElement[]>([]);
  const [peers, setPeers] = useState<CanvasPeer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [stickyColor, setStickyColor] = useState<StickyColor>('#fef08a');

  // Camera transform: world -> screen = (world * zoom + pan)
  const [camera, setCamera] = useState({ x: 40, y: 40, zoom: 1 });

  // Command-pattern history snapshots
  const [undoStack, setUndoStack] = useState<CanvasElement[][]>([]);
  const [redoStack, setRedoStack] = useState<CanvasElement[][]>([]);

  // Offline Queue Simulator
  const [offlineMode, setOfflineMode] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<ClientCanvasMsg[]>([]);
  const [connected, setConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const lastCursorSent = useRef(0);

  // Drag / draw interaction refs
  const interactionRef = useRef<
    | { kind: 'pan'; startX: number; startY: number; camX: number; camY: number }
    | { kind: 'move'; id: string; startWx: number; startWy: number; origEl: CanvasElement; prevSnap: CanvasElement[] }
    | { kind: 'pen'; id: string; prevSnap: CanvasElement[] }
    | { kind: 'arrow'; id: string; prevSnap: CanvasElement[] }
    | null
  >(null);

  const sendOrQueue = useCallback(
    (msg: ClientCanvasMsg) => {
      if (offlineMode) {
        if (msg.type === 'UPSERT' || msg.type === 'DELETE') {
          setOfflineQueue((prev) => [...prev, msg]);
        }
        return;
      }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    },
    [offlineMode]
  );

  // WebSocket lifecycle (re-runs when offlineMode toggles back online)
  useEffect(() => {
    if (offlineMode) {
      wsRef.current?.close();
      wsRef.current = null;
      setConnected(false);
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      ws.send(
        JSON.stringify({
          type: 'JOIN',
          roomId: ROOM_ID,
          peer: { clientId, name: peerName, color: peerColor },
        } satisfies ClientCanvasMsg)
      );

      // Flush any offline deltas queued while disconnected
      setOfflineQueue((queued) => {
        for (const item of queued) {
          ws.send(JSON.stringify(item));
        }
        return [];
      });
    };

    ws.onmessage = (evt) => {
      let msg: ServerCanvasMsg;
      try {
        msg = JSON.parse(evt.data as string) as ServerCanvasMsg;
      } catch {
        return;
      }

      if (msg.type === 'SNAPSHOT') {
        setElements((prev) => {
          // Merge local offline edits if any existed before snapshot arrived
          const map = new Map<string, CanvasElement>();
          for (const el of msg.elements) map.set(el.id, el);
          for (const el of prev) {
            const existing = map.get(el.id);
            if (!existing || el.updatedAt > existing.updatedAt) {
              map.set(el.id, el);
            }
          }
          return Array.from(map.values());
        });
        setPeers(msg.peers);
      } else if (msg.type === 'PEER_JOINED') {
        setPeers((prev) =>
          prev.some((p) => p.clientId === msg.peer.clientId)
            ? prev
            : [...prev, msg.peer]
        );
      } else if (msg.type === 'PEER_LEFT') {
        setPeers((prev) => prev.filter((p) => p.clientId !== msg.clientId));
      } else if (msg.type === 'CURSOR') {
        setPeers((prev) =>
          prev.map((p) =>
            p.clientId === msg.clientId ? { ...p, cursor: { x: msg.x, y: msg.y } } : p
          )
        );
      } else if (msg.type === 'UPSERT') {
        setElements((prev) => {
          const map = new Map(prev.map((e) => [e.id, e]));
          for (const incoming of msg.elements) map.set(incoming.id, incoming);
          return Array.from(map.values());
        });
      } else if (msg.type === 'DELETE') {
        const delSet = new Set(msg.ids);
        setElements((prev) => prev.filter((e) => !delSet.has(e.id)));
      }
    };

    ws.onclose = () => setConnected(false);

    return () => {
      ws.close();
    };
  }, [offlineMode, clientId, peerName, peerColor]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - camera.x) / camera.zoom,
        y: (clientY - rect.top - camera.y) / camera.zoom,
      };
    },
    [camera]
  );

  const pushHistory = useCallback((snapshot: CanvasElement[]) => {
    setUndoStack((prev) => [...prev.slice(-29), snapshot]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setRedoStack((r) => [...r, elements]);
      setElements(previous);
      sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: previous });
      return prev.slice(0, -1);
    });
  }, [elements, sendOrQueue]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u, elements]);
      setElements(next);
      sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: next });
      return prev.slice(0, -1);
    });
  }, [elements, sendOrQueue]);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    pushHistory(elements);
    setElements((prev) => prev.filter((e) => e.id !== selectedId));
    sendOrQueue({ type: 'DELETE', roomId: ROOM_ID, ids: [selectedId] });
    setSelectedId(null);
  }, [selectedId, elements, pushHistory, sendOrQueue]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingId) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        deleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingId, handleUndo, handleRedo, deleteSelected]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== canvasRef.current && tool === 'select') return;
    setEditingId(null);

    if (tool === 'pan' || e.button === 1) {
      interactionRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        camX: camera.x,
        camY: camera.y,
      };
      return;
    }

    const pt = screenToWorld(e.clientX, e.clientY);
    const now = Date.now();

    if (tool === 'sticky') {
      pushHistory(elements);
      const created: CanvasElement = {
        id: `el_${now}_${Math.random().toString(36).slice(2, 5)}`,
        type: 'sticky',
        x: Math.round(pt.x - 100),
        y: Math.round(pt.y - 60),
        w: 200,
        h: 130,
        text: 'New idea (double-click to edit)',
        color: stickyColor,
        updatedAt: now,
      };
      setElements((prev) => [...prev, created]);
      setSelectedId(created.id);
      setTool('select');
      sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: [created] });
      return;
    }

    if (tool === 'rect') {
      pushHistory(elements);
      const created: CanvasElement = {
        id: `el_${now}_${Math.random().toString(36).slice(2, 5)}`,
        type: 'rect',
        x: Math.round(pt.x - 90),
        y: Math.round(pt.y - 40),
        w: 190,
        h: 84,
        label: 'Service Node',
        color: '#22d3ee',
        updatedAt: now,
      };
      setElements((prev) => [...prev, created]);
      setSelectedId(created.id);
      setTool('select');
      sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: [created] });
      return;
    }

    if (tool === 'pen') {
      const id = `el_${now}_${Math.random().toString(36).slice(2, 5)}`;
      const prevSnap = elements;
      const stroke: CanvasElement = {
        id,
        type: 'pen',
        points: [{ x: pt.x, y: pt.y }],
        color: peerColor,
        strokeWidth: 3,
        updatedAt: now,
      };
      setElements((prev) => [...prev, stroke]);
      interactionRef.current = { kind: 'pen', id, prevSnap };
      return;
    }

    if (tool === 'arrow') {
      const id = `el_${now}_${Math.random().toString(36).slice(2, 5)}`;
      const prevSnap = elements;
      const arr: CanvasElement = {
        id,
        type: 'arrow',
        x1: pt.x,
        y1: pt.y,
        x2: pt.x + 1,
        y2: pt.y + 1,
        color: '#818cf8',
        updatedAt: now,
      };
      setElements((prev) => [...prev, arr]);
      interactionRef.current = { kind: 'arrow', id, prevSnap };
      return;
    }

    setSelectedId(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = screenToWorld(e.clientX, e.clientY);

    const now = Date.now();
    if (!offlineMode && now - lastCursorSent.current > 40) {
      lastCursorSent.current = now;
      sendOrQueue({
        type: 'CURSOR',
        roomId: ROOM_ID,
        clientId,
        x: Math.round(pt.x),
        y: Math.round(pt.y),
      });
    }

    const active = interactionRef.current;
    if (!active) return;

    if (active.kind === 'pan') {
      setCamera((c) => ({
        ...c,
        x: active.camX + (e.clientX - active.startX),
        y: active.camY + (e.clientY - active.startY),
      }));
      return;
    }

    if (active.kind === 'move') {
      const dx = pt.x - active.startWx;
      const dy = pt.y - active.startWy;
      const orig = active.origEl;
      let updated: CanvasElement = orig;
      if (orig.type === 'sticky' || orig.type === 'rect') {
        updated = { ...orig, x: orig.x + dx, y: orig.y + dy, updatedAt: now };
      } else if (orig.type === 'arrow') {
        updated = {
          ...orig,
          x1: orig.x1 + dx,
          y1: orig.y1 + dy,
          x2: orig.x2 + dx,
          y2: orig.y2 + dy,
          updatedAt: now,
        };
      }
      setElements((prev) => prev.map((el) => (el.id === orig.id ? updated : el)));
      return;
    }

    if (active.kind === 'pen') {
      setElements((prev) =>
        prev.map((el) =>
          el.id === active.id && el.type === 'pen'
            ? { ...el, points: [...el.points, { x: pt.x, y: pt.y }], updatedAt: now }
            : el
        )
      );
      return;
    }

    if (active.kind === 'arrow') {
      setElements((prev) =>
        prev.map((el) =>
          el.id === active.id && el.type === 'arrow'
            ? { ...el, x2: pt.x, y2: pt.y, updatedAt: now }
            : el
        )
      );
    }
  };

  const handlePointerUp = () => {
    const active = interactionRef.current;
    if (!active) return;
    interactionRef.current = null;

    if (active.kind === 'move') {
      pushHistory(active.prevSnap);
      const moved = elements.find((e) => e.id === active.id);
      if (moved) sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: [moved] });
    } else if (active.kind === 'pen' || active.kind === 'arrow') {
      pushHistory(active.prevSnap);
      const created = elements.find((e) => e.id === active.id);
      if (created) sendOrQueue({ type: 'UPSERT', roomId: ROOM_ID, elements: [created] });
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.min(2.4, Math.max(0.35, camera.zoom * factor));
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const worldX = (mouseX - camera.x) / camera.zoom;
    const worldY = (mouseY - camera.y) / camera.zoom;
    setCamera({
      zoom: nextZoom,
      x: mouseX - worldX * nextZoom,
      y: mouseY - worldY * nextZoom,
    });
  };

  const remotePeers = useMemo(
    () => peers.filter((p) => p.clientId !== clientId && p.cursor),
    [peers, clientId]
  );

  return (
    <div className="flex h-screen flex-col bg-[#060911] text-slate-100">
      {/* Top Toolbar */}
      <header className="z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#080d1a]/95 px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <span className="font-display text-sm font-bold text-white">CollabCanvas</span>
          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
            zoom {Math.round(camera.zoom * 100)}%
          </span>
        </div>

        {/* Drawing Tools */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1">
          {[
            { id: 'select' as Tool, icon: MousePointer, label: 'Select' },
            { id: 'pan' as Tool, icon: Hand, label: 'Pan' },
            { id: 'sticky' as Tool, icon: StickyNote, label: 'Sticky' },
            { id: 'rect' as Tool, icon: Square, label: 'Node' },
            { id: 'pen' as Tool, icon: Pen, label: 'Pen' },
            { id: 'arrow' as Tool, icon: ArrowUpRight, label: 'Arrow' },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTool(item.id)}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs transition ${
                  tool === item.id
                    ? 'bg-cyan-400 font-semibold text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            );
          })}

          <div className="mx-1 h-4 w-px bg-slate-800" />
          {STICKY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setStickyColor(c)}
              style={{ backgroundColor: c }}
              className={`h-4 w-4 rounded-full border ${
                stickyColor === c ? 'border-white scale-110' : 'border-slate-700'
              }`}
              title="Sticky color"
            />
          ))}
        </div>

        {/* History, Offline Lab & Peers */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
            title="Redo (Ctrl+Y)"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          {selectedId && (
            <button
              type="button"
              onClick={deleteSelected}
              className="rounded-lg border border-rose-500/40 bg-rose-500/15 p-1.5 text-rose-300"
              title="Delete selected"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setOfflineMode((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] font-semibold ${
              offlineMode
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : connected
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            {offlineMode ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
            {offlineMode
              ? `Offline (Queued: ${offlineQueue.length})`
              : connected
                ? 'Live Sync'
                : 'Connecting'}
          </button>

          <span className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
            <Users className="h-3.5 w-3.5 text-cyan-400" />
            {peers.length}
          </span>

          <button
            type="button"
            onClick={() => window.open(window.location.href, '_blank')}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-500 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-400"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            2nd Tab
          </button>
        </div>
      </header>

      {/* Spatial Infinite Canvas */}
      <div
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        className={`relative flex-1 overflow-hidden ${
          tool === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'
        }`}
        style={{
          backgroundImage:
            'radial-gradient(rgba(56, 189, 248, 0.16) 1px, transparent 1px)',
          backgroundSize: `${24 * camera.zoom}px ${24 * camera.zoom}px`,
          backgroundPosition: `${camera.x}px ${camera.y}px`,
        }}
      >
        {/* World Transform Layer */}
        <div
          style={{
            transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`,
            transformOrigin: '0 0',
          }}
          className="pointer-events-none absolute top-0 left-0 h-full w-full"
        >
          {/* SVG Vector Layer (Pen & Arrows) */}
          <svg className="overflow-visible">
            <defs>
              <marker
                id="arrowhead"
                markerWidth="10"
                markerHeight="7"
                refX="9"
                refY="3.5"
                orient="auto"
              >
                <polygon points="0 0, 10 3.5, 0 7" fill="#818cf8" />
              </marker>
            </defs>
            {elements.map((el) => {
              if (el.type === 'pen') {
                const pts = el.points.map((p) => `${p.x},${p.y}`).join(' ');
                return (
                  <polyline
                    key={el.id}
                    points={pts}
                    fill="none"
                    stroke={el.color}
                    strokeWidth={el.strokeWidth}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              }
              if (el.type === 'arrow') {
                return (
                  <line
                    key={el.id}
                    x1={el.x1}
                    y1={el.y1}
                    x2={el.x2}
                    y2={el.y2}
                    stroke={el.color}
                    strokeWidth={2.5}
                    markerEnd="url(#arrowhead)"
                  />
                );
              }
              return null;
            })}
          </svg>

          {/* Interactive Box & Sticky Layer */}
          {elements.map((el) => {
            if (el.type !== 'sticky' && el.type !== 'rect') return null;
            const isSelected = selectedId === el.id;
            const isEditing = editingId === el.id;

            return (
              <div
                key={el.id}
                onPointerDown={(e) => {
                  if (tool !== 'select') return;
                  e.stopPropagation();
                  setSelectedId(el.id);
                  const pt = screenToWorld(e.clientX, e.clientY);
                  interactionRef.current = {
                    kind: 'move',
                    id: el.id,
                    startWx: pt.x,
                    startWy: pt.y,
                    origEl: el,
                    prevSnap: elements,
                  };
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingId(el.id);
                }}
                style={{
                  left: el.x,
                  top: el.y,
                  width: el.w,
                  height: el.h,
                  backgroundColor: el.type === 'sticky' ? el.color : '#0f172a',
                  borderColor:
                    el.type === 'rect'
                      ? el.color
                      : isSelected
                        ? '#22d3ee'
                        : 'rgba(0,0,0,0.2)',
                }}
                className={`pointer-events-auto absolute select-none rounded-xl border-2 p-3 shadow-xl transition-shadow ${
                  isSelected ? 'ring-2 ring-cyan-400' : ''
                } ${el.type === 'sticky' ? 'text-slate-900' : 'text-white'}`}
              >
                {isEditing ? (
                  <textarea
                    autoFocus
                    value={el.type === 'sticky' ? el.text : el.label}
                    onChange={(e) => {
                      const val = e.target.value;
                      const now = Date.now();
                      setElements((prev) =>
                        prev.map((item) => {
                          if (item.id !== el.id) return item;
                          return item.type === 'sticky'
                            ? { ...item, text: val, updatedAt: now }
                            : item.type === 'rect'
                              ? { ...item, label: val, updatedAt: now }
                              : item;
                        })
                      );
                    }}
                    onBlur={() => {
                      setEditingId(null);
                      const updated = elements.find((x) => x.id === el.id);
                      if (updated) {
                        sendOrQueue({
                          type: 'UPSERT',
                          roomId: ROOM_ID,
                          elements: [updated],
                        });
                      }
                    }}
                    className="h-full w-full resize-none bg-transparent text-xs font-medium focus:outline-none"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-center text-xs font-semibold leading-snug">
                    {el.type === 'sticky' ? el.text : el.label}
                  </div>
                )}
              </div>
            );
          })}

          {/* Remote Multiplayer Cursors */}
          {remotePeers.map((p) => (
            <div
              key={p.clientId}
              style={{
                left: p.cursor!.x,
                top: p.cursor!.y,
                transition: 'left 60ms linear, top 60ms linear',
              }}
              className="absolute z-40 -translate-x-1 -translate-y-1"
            >
              <div
                className="h-3 w-3 rounded-full border-2 border-white shadow"
                style={{ backgroundColor: p.color }}
              />
              <span
                style={{ backgroundColor: p.color }}
                className="ml-2 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950"
              >
                {p.name}
              </span>
            </div>
          ))}
        </div>

        {/* Zoom Controls */}
        <div className="absolute right-4 bottom-4 z-30 flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1">
          <button
            type="button"
            onClick={() => setCamera((c) => ({ ...c, zoom: Math.max(0.35, c.zoom - 0.15) }))}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setCamera({ x: 40, y: 40, zoom: 1 })}
            className="px-2 font-mono text-[11px] text-slate-300 hover:text-white"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={() => setCamera((c) => ({ ...c, zoom: Math.min(2.4, c.zoom + 0.15) }))}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

export default App;
