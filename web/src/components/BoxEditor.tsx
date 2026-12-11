import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, Connection, Diagram, EndKind, Equipment, EquipmentKind, Fiber, FlashlightResult, NetElement, Splitter,
} from '../api';
import { HAS_DIAGRAM, isImplanted, TYPE_STYLE } from '../elementTypes';
import { fiberTia, TiaColor, tiaColor } from '../tia598';
import { IconMaximize, IconRestore } from './Icons';

/** Muestra de color TIA-598 (con franja si corresponde) */
function Swatch({ x, y, c, w = 10, h = 10 }: { x: number; y: number; c: TiaColor; w?: number; h?: number }) {
  return (
    <g className="swatch" pointerEvents="none">
      <rect x={x} y={y} width={w} height={h} style={{ fill: c.hex, stroke: '#0006', strokeWidth: 0.8 }} />
      {c.stripe && <rect x={x} y={y + h / 2 - 1.5} width={w} height={3} style={{ fill: c.stripe, stroke: 'none' }} />}
    </g>
  );
}
/** Color del puerto PON (posición dentro de su slot) */
const ponColor = (e: Equipment, port: number) => tiaColor(((port - 1) % e.ports) + 1);

/**
 * Editor esquemático de un elemento (nodo principal, CEO, NAP, cliente):
 * cables de entrada a la izquierda, de salida a la derecha; splitters y equipos
 * (OLT, ODF, ONU, router, transceptor) en el centro; fusiones/conectores como curvas.
 * Los extremos que reciben luz desde una OLT se muestran rellenos en verde.
 */

const W = 1200;
const ROW = 18;
const CABLE_W = 190;
const CABLE_HEAD = 40;
const SPL_ROW = 16;
const SPL_W = 96;
const EQ_W = 130;
const RX_H = 40;

const SPLITTER_LOSS_DB: Record<number, number> = {
  2: 3.7, 4: 7.3, 8: 10.5, 16: 13.7, 32: 17.1, 64: 20.5,
};

function getSplitterPower(
  s: Splitter,
  signal: Record<string, number | null> | undefined,
  flash: FlashlightResult | null,
) {
  const inKey = `spl_in:${s.id}`;
  const rawIn = signal?.[inKey] ?? flash?.ends?.[inKey] ?? null;
  const inDbm = typeof rawIn === 'number' && Number.isFinite(rawIn) ? rawIn : null;
  const lossDb = SPLITTER_LOSS_DB[s.ratio] ?? null;

  let outDbm: number | null = null;
  for (let p = 1; p <= s.ratio; p++) {
    const outKey = `spl_out:${s.id}:${p}`;
    const v = signal?.[outKey] ?? flash?.ends?.[outKey] ?? null;
    if (typeof v === 'number' && Number.isFinite(v)) {
      outDbm = v;
      break;
    }
  }
  if (outDbm == null && inDbm != null && lossDb != null) {
    outDbm = Math.round((inDbm - lossDb) * 100) / 100;
  }
  return { inDbm, outDbm, lossDb };
}

type End = { kind: EndKind; id: number; port: number };
const endKey = (e: End) => `${e.kind}:${e.id}:${e.port}`;
/** Clave usada por el servidor para la señal / linterna */
const signalKey = (e: End) =>
  e.kind === 'fiber' ? `fiber:${e.id}`
    : e.kind === 'splitter_in' ? `spl_in:${e.id}`
      : e.kind === 'splitter_out' ? `spl_out:${e.id}:${e.port}`
        : `eq:${e.id}:${e.port}`;

interface Point { x: number; y: number }
type ItemRef = { type: 'spl' | 'eq' | 'cab'; id: number };
type DragState = (ItemRef & { dx: number; dy: number; startX: number; startY: number; moved: boolean }) | null;
type Selection = { type: 'conn' | 'spl' | 'eq'; id: number } | null;
type UndoEntry =
  | { type: 'create'; ids: number[] }
  | { type: 'delete'; conn: Omit<Connection, 'id'> };

const isReceiver = (k: EquipmentKind) => !['OLT', 'ODF'].includes(k);
const EQ_LABEL: Record<EquipmentKind, string> = {
  OLT: 'OLT', ODF: 'ODF', ONU: 'ONU', ROUTER: 'Router', TRANSCEPTOR: 'Transceptor',
};

function equipmentHeight(e: Equipment) {
  if (isReceiver(e.kind)) return RX_H;
  const n = e.kind === 'OLT' ? e.slots * e.ports : e.ports;
  return 30 + n * ROW;
}

function readCablePos(elementId: number): Record<number, Point> {
  try {
    const raw = localStorage.getItem(`fttx:box-cable-pos:${elementId}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default function BoxEditor({ element, onClose, onShowOnMap, onEditData, onNavigateElement, backLabel, onGoBack, onToggleImplanted, onOpenAttachCables, refreshKey }: {
  element: NetElement;
  onClose: () => void;
  onShowOnMap: (r: FlashlightResult) => void;
  onEditData: () => void;
  onNavigateElement?: (elementId: number) => void;
  backLabel?: string | null;
  onGoBack?: () => void;
  onToggleImplanted?: () => void | Promise<void>;
  onOpenAttachCables?: () => void;
  refreshKey?: number;
}) {
  const [d, setD] = useState<Diagram | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<End | null>(null);
  const [sel, setSel] = useState<Selection>(null);
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [ratio, setRatio] = useState(8);
  const [level, setLevel] = useState(1);
  const [allowsClient, setAllowsClient] = useState(true);
  const [eqKind, setEqKind] = useState<EquipmentKind>(element.type === 'CLIENTE' ? 'ONU' : 'OLT');
  const [eqSlots, setEqSlots] = useState(1);
  const [eqPorts, setEqPorts] = useState(8);
  const [eqPower, setEqPower] = useState(5);
  const [drag, setDrag] = useState<DragState>(null);
  const [pos, setPos] = useState<Record<string, Point>>({});
  const [cablePos, setCablePos] = useState<Record<number, Point>>(() => readCablePos(element.id));
  const [flashMode, setFlashMode] = useState(false);
  const [direction, setDirection] = useState<'down' | 'up'>('down');
  const [flash, setFlash] = useState<FlashlightResult | null>(null);
  const [toolModal, setToolModal] = useState<'equipment' | 'splitter' | 'flashlight' | 'batch' | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [disconnectMode, setDisconnectMode] = useState(false);
  const [batchKind, setBatchKind] = useState<'fusion' | 'conector'>('fusion');
  const [batchA, setBatchA] = useState<End[]>([]);
  const [batchB, setBatchB] = useState<End[]>([]);
  const [fullscreen, setFullscreen] = useState(false);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false);
  const [hintHidden, setHintHidden] = useState<boolean>(() => {
    try { return localStorage.getItem('fttx:box-hint-hidden') === '1'; } catch { return false; }
  });
  const [zoom, setZoom] = useState(1);
  const [traceCollapsed, setTraceCollapsed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(0);

  const toggleHintHidden = (hidden: boolean) => {
    setHintHidden(hidden);
    try { localStorage.setItem('fttx:box-hint-hidden', hidden ? '1' : '0'); } catch {}
  };

  const load = useCallback(async () => {
    try {
      setD(await api.diagram(element.id));
      setPos({});
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [element.id]);

  useEffect(() => {
    setPending(null);
    setSel(null);
    setFlash(null);
    setBatchA([]);
    setBatchB([]);
    setBatchMode(false);
    setDisconnectMode(false);
    setToolModal(null);
    setUndoStack([]);
    setErr(null);
    setCablePos(readCablePos(element.id));
    setEqKind(element.type === 'CLIENTE' ? 'ONU' : 'OLT');
    load();
  }, [element.id, element.type, load]);

  useEffect(() => {
    if (refreshKey) void load();
  }, [refreshKey, load]);

  const layout = useMemo(() => {
    if (!d) return null;
    const points = new Map<string, Point>();
    const blocks: { cable: Diagram['cables'][0]; x: number; y: number; h: number; side: 'in' | 'out' }[] = [];
    const place = (side: 'in' | 'out') => {
      let yDefault = 30;
      let maxBottom = 30;
      for (const c of d.cables.filter(c => c.direction === side)) {
        const h = CABLE_HEAD + c.fibers.length * ROW;
        const override = pos[`cab:${c.id}`] ?? cablePos[c.id];
        const x = override ? override.x : (side === 'in' ? 20 : W - 20 - CABLE_W);
        const y = override ? override.y : yDefault;
        blocks.push({ cable: c, x, y, h, side });
        c.fibers.forEach((f, i) => {
          points.set(endKey({ kind: 'fiber', id: f.id, port: 0 }), {
            x: side === 'in' ? x + CABLE_W : x, y: y + CABLE_HEAD + i * ROW + ROW / 2,
          });
        });
        yDefault += h + 24;
        maxBottom = Math.max(maxBottom, y + h + 24);
      }
      return maxBottom;
    };
    const hIn = place('in');
    const hOut = place('out');

    let autoY = 30;
    const spl = d.splitters.map((s: Splitter, i) => {
      const h = s.ratio * SPL_ROW + 12;
      const override = pos[`spl:${s.id}`];
      let { x, y } = override ?? s;
      if (!override && x === 0 && y === 0) { x = W / 2 - 60 + (s.level - 1) * 140; y = 30 + i * 40; }
      points.set(endKey({ kind: 'splitter_in', id: s.id, port: 0 }), { x, y: y + h / 2 });
      for (let p = 1; p <= s.ratio; p++) {
        points.set(endKey({ kind: 'splitter_out', id: s.id, port: p }), { x: x + SPL_W, y: y + 6 + (p - 1) * SPL_ROW + SPL_ROW / 2 });
      }
      autoY = Math.max(autoY, y + h + 30);
      return { ...s, x, y, h };
    });

    const eqs = d.equipment.map((e: Equipment, i) => {
      const h = equipmentHeight(e);
      const override = pos[`eq:${e.id}`];
      let { x, y } = override ?? e;
      if (!override && x === 0 && y === 0) { x = 260 + (i % 3) * 170; y = 30 + Math.floor(i / 3) * 200; }
      if (isReceiver(e.kind)) {
        points.set(endKey({ kind: 'equipment', id: e.id, port: 1 }), { x, y: y + h / 2 });
      } else {
        const n = e.kind === 'OLT' ? e.slots * e.ports : e.ports;
        for (let p = 1; p <= n; p++) {
          const py = y + 30 + (p - 1) * ROW + ROW / 2;
          if (e.kind === 'OLT') points.set(endKey({ kind: 'equipment', id: e.id, port: p }), { x: x + EQ_W, y: py });
          else {
            points.set(endKey({ kind: 'equipment', id: e.id, port: p }), { x, y: py });
            points.set(endKey({ kind: 'equipment', id: e.id, port: 1000 + p }), { x: x + EQ_W, y: py });
          }
        }
      }
      return { ...e, x, y, h };
    });
    const hMid = Math.max(0, ...spl.map(s => s.y + s.h), ...eqs.map(e => e.y + e.h));
    const width = Math.max(
      W,
      ...blocks.map(b => b.x + CABLE_W + 30),
      ...spl.map(s => s.x + SPL_W + 60),
      ...eqs.map(e => e.x + EQ_W + 30),
    );
    return { points, blocks, spl, eqs, width, height: Math.max(hIn, hOut, hMid + 30, 320) };
  }, [d, pos, cablePos]);

  const connectedKeys = useMemo(() => {
    const s = new Set<string>();
    d?.connections.forEach(c => {
      s.add(endKey({ kind: c.a_kind, id: c.a_id, port: c.a_port }));
      s.add(endKey({ kind: c.b_kind, id: c.b_id, port: c.b_port }));
    });
    return s;
  }, [d]);

  const connByEndKey = useMemo(() => {
    const m = new Map<string, Connection>();
    d?.connections.forEach(c => {
      m.set(endKey({ kind: c.a_kind, id: c.a_id, port: c.a_port }), c);
      m.set(endKey({ kind: c.b_kind, id: c.b_id, port: c.b_port }), c);
    });
    return m;
  }, [d]);

  const fiberById = useMemo(() => {
    const m = new Map<number, Fiber>();
    d?.cables.forEach(c => c.fibers.forEach(f => m.set(f.id, f)));
    return m;
  }, [d]);

  const formatEndLabel = useCallback((kind: EndKind, id: number, port: number): string => {
    if (!d) return `${kind}#${id}`;
    if (kind === 'fiber') {
      const f = fiberById.get(id);
      const cab = f && d.cables.find(c => c.id === f.cable_id);
      return f ? `${cab?.name ?? 'Cable'} · F${f.number}` : `Hilo #${id}`;
    }
    if (kind === 'splitter_in' || kind === 'splitter_out') {
      const sp = d.splitters.find(s => s.id === id);
      const base = sp?.name ?? `Splitter #${id}`;
      return kind === 'splitter_in' ? `${base} (entrada)` : `${base} · S${port}`;
    }
    const eq = d.equipment.find(e => e.id === id);
    if (!eq) return `Equipo #${id}`;
    if (eq.kind === 'OLT') return `${eq.name} PON ${port}`;
    if (eq.kind === 'ODF') return `${eq.name} ${port > 1000 ? `B${port - 1000}` : `A${port}`}`;
    return eq.name;
  }, [d, fiberById]);

  const disconnectConnection = useCallback(async (connId: number) => {
    if (busy) return;
    setErr(null);
    setBusy(true);
    try {
      const target = d?.connections.find(c => c.id === connId);
      await api.disconnect(connId);
      if (target) {
        setUndoStack(s => [...s, {
          type: 'delete',
          conn: {
            a_kind: target.a_kind, a_id: target.a_id, a_port: target.a_port,
            b_kind: target.b_kind, b_id: target.b_id, b_port: target.b_port,
            kind: target.kind,
          },
        }]);
      }
      setSel(s => (s?.type === 'conn' && s.id === connId ? null : s));
      setPending(null);
      setFlash(null);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, d, load]);

  const litConns = useMemo(() => new Set(flash?.connections ?? []), [flash]);

  const runFlash = async (e: End) => {
    try {
      setFlash(await api.flashlight(e.kind, e.id, e.port, direction));
    } catch (er) {
      setErr((er as Error).message);
    }
  };

  const clickEnd = async (e: End) => {
    setErr(null);
    const existing = connByEndKey.get(endKey(e));
    if (disconnectMode) {
      if (existing) void disconnectConnection(existing.id);
      return;
    }
    if (batchMode) {
      if (existing) {
        setErr('Ese extremo ya está conectado. Desconéctalo primero antes de usarlo en conexión múltiple.');
        setSel({ type: 'conn', id: existing.id });
        return;
      }
      if (batchA.length === batchB.length) setBatchA(s => [...s, e]);
      else setBatchB(s => [...s, e]);
      return;
    }
    if (flashMode) {
      setSel(null);
      runFlash(e);
      return;
    }
    if (existing) {
      if (!pending) {
        setSel({ type: 'conn', id: existing.id });
      } else {
        setPending(null);
        setSel({ type: 'conn', id: existing.id });
        setErr('Ese extremo ya está conectado. Haz clic en la × roja sobre la línea, pulsa Supr o usa ✂ Desconectar para quitarlo primero.');
      }
      return;
    }
    setSel(null);
    if (!pending) { setPending(e); return; }
    if (endKey(pending) === endKey(e)) { setPending(null); return; }
    setBusy(true);
    try {
      const created = await api.connect(element.id, {
        a_kind: pending.kind, a_id: pending.id, a_port: pending.port,
        b_kind: e.kind, b_id: e.id, b_port: e.port,
        kind: pending.kind === 'equipment' || e.kind === 'equipment' ? 'conector' : 'fusion',
      });
      setUndoStack(s => [...s, { type: 'create', ids: [created.id] }]);
      setPending(null);
      setFlash(null);
      await load();
    } catch (er) {
      setErr((er as Error).message);
      setPending(null);
    } finally {
      setBusy(false);
    }
  };

  const runBatch = async () => {
    if (!batchA.length || batchA.length !== batchB.length) return;
    setBusy(true);
    try {
      const created = await api.connectBatch(element.id,
        batchA.map((a, i) => ({
          a_kind: a.kind, a_id: a.id, a_port: a.port,
          b_kind: batchB[i].kind, b_id: batchB[i].id, b_port: batchB[i].port,
        })),
        batchKind,
      );
      setUndoStack(s => [...s, { type: 'create', ids: created.map(c => c.id) }]);
      setBatchA([]);
      setBatchB([]);
      setBatchMode(false);
      setFlash(null);
      await load();
    } catch (er) {
      setErr((er as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toSvg = (ev: React.MouseEvent) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    return pt.matrixTransform(svg.getScreenCTM()!.inverse());
  };
  const startDrag = (ev: React.MouseEvent, item: ItemRef, x: number, y: number) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const p = toSvg(ev);
    setDrag({ ...item, dx: p.x - x, dy: p.y - y, startX: p.x, startY: p.y, moved: false });
  };
  const onMove = (ev: React.MouseEvent) => {
    if (!drag) return;
    const p = toSvg(ev);
    if (!drag.moved) {
      if (Math.hypot(p.x - drag.startX, p.y - drag.startY) <= 4) return;
      setDrag(prev => (prev ? { ...prev, moved: true } : null));
    }
    const nx = Math.max(8, Math.round(p.x - drag.dx));
    const ny = Math.max(8, Math.round(p.y - drag.dy));
    setPos(s => ({ ...s, [`${drag.type}:${drag.id}`]: { x: nx, y: ny } }));
  };
  const onUp = async () => {
    if (!drag) return;
    const key = `${drag.type}:${drag.id}`;
    const p = pos[key];
    const wasMoved = drag.moved;
    const item = { type: drag.type, id: drag.id };
    setDrag(null);
    if (wasMoved) suppressClickRef.current = Date.now() + 150;
    if (!p || !wasMoved) return;
    if (item.type === 'cab') {
      setCablePos(prev => {
        const next = { ...prev, [item.id]: p };
        try { localStorage.setItem(`fttx:box-cable-pos:${element.id}`, JSON.stringify(next)); } catch {}
        return next;
      });
      return;
    }
    const fn = item.type === 'spl' ? api.moveSplitter : api.moveEquipment;
    await fn(item.id, p.x, p.y).catch(e => setErr(e.message));
  };

  const resetLayout = async () => {
    if (!d || busy) return;
    setBusy(true);
    try {
      setCablePos({});
      try { localStorage.removeItem(`fttx:box-cable-pos:${element.id}`); } catch {}
      await Promise.all([
        ...d.splitters.map(s => api.moveSplitter(s.id, 0, 0)),
        ...d.equipment.map(e => api.moveEquipment(e.id, 0, 0)),
      ]);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addSplitter = async () => {
    try {
      const n = d?.splitters.length ?? 0;
      await api.addSplitter(element.id, { ratio, level, allows_client: allowsClient, x: W / 2 - 60 + (level - 1) * 140, y: 30 + n * 40 });
      await load();
    } catch (e) { setErr((e as Error).message); }
  };

  const addEquipment = async () => {
    try {
      const n = d?.equipment.length ?? 0;
      const count = d?.equipment.filter(e => e.kind === eqKind).length ?? 0;
      await api.addEquipment(element.id, {
        kind: eqKind,
        name: `${EQ_LABEL[eqKind]}-${String(count + 1).padStart(2, '0')}`,
        slots: eqKind === 'OLT' ? eqSlots : 1,
        ports: isReceiver(eqKind) ? 1 : eqPorts,
        properties: eqKind === 'OLT' ? { potencia_dbm: eqPower } : {},
        x: 260 + (n % 3) * 170,
        y: 30 + Math.floor(n / 3) * 200,
      });
      await load();
    } catch (e) { setErr((e as Error).message); }
  };

  const deleteSelected = useCallback(async () => {
    if (!sel || busy) return;
    if (sel.type === 'conn') {
      await disconnectConnection(sel.id);
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      if (sel.type === 'spl') {
        await api.deleteSplitter(sel.id);
        setUndoStack([]);
      } else {
        await api.deleteEquipment(sel.id);
        setUndoStack([]);
      }
      setSel(null);
      setFlash(null);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [sel, busy, disconnectConnection, load]);

  const undoLast = useCallback(async () => {
    if (!undoStack.length || busy) return;
    const entry = undoStack[undoStack.length - 1];
    setBusy(true);
    try {
      if (entry.type === 'create') {
        if (entry.ids.length === 1) await api.disconnect(entry.ids[0]);
        else await api.disconnectBatch(entry.ids);
      } else {
        await api.connect(element.id, entry.conn);
      }
      setUndoStack(s => s.slice(0, -1));
      setSel(null);
      setFlash(null);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [undoStack, busy, element.id, load]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (toolModal) return;
      const t = e.target as HTMLElement | null;
      const inEditable = !!t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (inEditable) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        void undoLast();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        void deleteSelected();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (pending || sel || batchMode || disconnectMode) {
          setPending(null);
          setSel(null);
          setBatchMode(false);
          setDisconnectMode(false);
          setBatchA([]);
          setBatchB([]);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toolModal, undoLast, sel, deleteSelected, pending, batchMode, disconnectMode, onClose]);

  /** Color TIA-598 de un extremo (hilo, pata de splitter o puerto PON), si lo tiene */
  const endColor = (kind: EndKind, id: number, port: number): TiaColor | null => {
    if (kind === 'fiber') {
      const f = fiberById.get(id);
      const cab = f && d?.cables.find(c => c.id === f.cable_id);
      return f ? fiberTia(f.number, cab?.fibers_per_tube ?? 12) : null;
    }
    if (kind === 'splitter_out') return tiaColor(port);
    if (kind === 'equipment') {
      const e = d?.equipment.find(q => q.id === id);
      if (e?.kind === 'OLT') return ponColor(e, port);
    }
    return null;
  };
  const connColor = (c: Connection) =>
    (c.a_kind === 'fiber' ? endColor(c.a_kind, c.a_id, c.a_port) : null)
    ?? (c.b_kind === 'fiber' ? endColor(c.b_kind, c.b_id, c.b_port) : null)
    ?? endColor(c.a_kind, c.a_id, c.a_port) ?? endColor(c.b_kind, c.b_id, c.b_port)
    ?? { hex: '#475569', stripe: null, name: '', label: '' };

  const renderEnd = (e: End, label?: string) => {
    const k = endKey(e);
    const p = layout!.points.get(k);
    if (!p) return null;
    const sk = signalKey(e);
    const power = d!.signal[sk];
    const lit = sk in d!.signal;
    const inFlash = flash && sk in flash.ends;
    const isPending = pending && endKey(pending) === k;
    const inBatch = batchA.some(x => endKey(x) === k) || batchB.some(x => endKey(x) === k);
    const existingConn = connByEndKey.get(k);
    const cls = ['end', connectedKeys.has(k) ? 'connected' : '', lit ? 'lit' : '', inFlash ? 'flash' : '', isPending ? 'pending' : '', inBatch ? 'batch' : ''].join(' ');
    return (
      <circle key={k} cx={p.x} cy={p.y} r={isPending ? 6 : 4.5} className={cls}
        onMouseDown={ev => ev.stopPropagation()}
        onClick={ev => { ev.stopPropagation(); clickEnd(e); }}
        onContextMenu={ev => {
          if (!existingConn) return;
          ev.preventDefault();
          ev.stopPropagation();
          void disconnectConnection(existingConn.id);
        }}
        onDoubleClick={ev => ev.stopPropagation()}>
        <title>
          {label ? `${label} · ` : ''}
          {lit ? `Con señal${power != null ? `: ${power} dBm` : ''}` : 'Sin señal'}
          {existingConn ? ' · Conectado (clic para seleccionar, clic derecho para desconectar)' : ''}
        </title>
      </circle>
    );
  };

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !layout) return;
    const onWheel = (ev: WheelEvent) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.1 : -0.1;
      setZoom(z => Math.min(2.0, Math.max(0.5, Number((z + delta).toFixed(2)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [layout]);

  useEffect(() => {
    if (!isPanning) return;
    const onWinMove = (ev: MouseEvent) => {
      const p = panRef.current;
      const el = wrapRef.current;
      if (!p || !el) return;
      const dx = ev.clientX - p.startX;
      const dy = ev.clientY - p.startY;
      if (!p.moved && Math.hypot(dx, dy) > 3) p.moved = true;
      el.scrollLeft = p.scrollLeft - dx;
      el.scrollTop = p.scrollTop - dy;
    };
    const onWinUp = () => {
      if (panRef.current?.moved) suppressClickRef.current = Date.now() + 150;
      panRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('mousemove', onWinMove);
    window.addEventListener('mouseup', onWinUp);
    return () => {
      window.removeEventListener('mousemove', onWinMove);
      window.removeEventListener('mouseup', onWinUp);
    };
  }, [isPanning]);

  const startPan = (ev: React.MouseEvent<HTMLDivElement>) => {
    const el = wrapRef.current;
    if (!el || drag) return;
    if (ev.button === 1) {
      ev.preventDefault();
      panRef.current = { startX: ev.clientX, startY: ev.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, moved: false };
      setIsPanning(true);
      return;
    }
    if (ev.button !== 0) return;
    const target = ev.target as Element | null;
    if (target?.closest('.cable-group, .splitter, .equipment, .end, .conn, .conn-del-btn, button, a, input, select')) return;
    panRef.current = { startX: ev.clientX, startY: ev.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, moved: false };
    setIsPanning(true);
  };

  const hint = disconnectMode
    ? 'Modo desconectar: haz clic en cualquier línea de conexión o punto conectado para quitarla al instante (Esc para salir).'
    : batchMode
      ? `Conexión múltiple (${batchKind}): haz clic en un extremo de origen y luego en su destino; repite por cada par.`
      : flashMode
        ? `Linterna: haz clic en un puerto de OLT, un hilo o un splitter para iluminar el recorrido ${direction === 'down' ? 'hacia los clientes' : 'hacia el nodo'}.`
        : pending
          ? 'Ahora haz clic en el extremo de destino libre (o en el mismo para cancelar).'
          : 'Clic en 2 extremos libres para conectar · Clic en una conexión (o doble clic / clic derecho / ✂ Desconectar) para quitarla · Arrastra bloques o fondo · Doble clic en cable abre el otro extremo.';

  return (
    <div className={`modal-backdrop ${fullscreen ? 'is-fullscreen' : ''}`} onClick={onClose}>
      <div className={`modal box-editor-modal ${fullscreen ? 'is-fullscreen' : ''}`} onClick={e => e.stopPropagation()}>
        <header>
          <div className="row" style={{ marginTop: 0, alignItems: 'center' }}>
            {backLabel && onGoBack && (
              <button type="button" className="btn-back" title={`Volver al diagrama de ${backLabel}`} onClick={onGoBack}>
                ← {backLabel}
              </button>
            )}
            <h3><span className="dot" style={{ background: TYPE_STYLE[element.type]?.color }} /> {TYPE_STYLE[element.type]?.label} · {element.name}</h3>
            {onToggleImplanted && (() => {
              const imp = isImplanted(element.status);
              return (
                <button
                  type="button"
                  id="diag-implant-toggle"
                  className={`implant-toggle ${imp ? 'on' : 'off'}`}
                  aria-pressed={imp}
                  title={imp ? 'Implantado en sitio (clic para pasar a No implantado)' : 'No implantado / planificado (clic para marcar como Implantado)'}
                  onClick={() => void onToggleImplanted()}
                >
                  <span className="implant-switch"><span className="implant-knob" /></span>
                  <span>{imp ? 'Implantado' : 'No implantado'}</span>
                </button>
              );
            })()}
          </div>
          <div className="row" style={{ marginTop: 0 }}>
            <button
              type="button"
              id="diag-toggle-bars"
              className={`modal-head-btn ${toolbarCollapsed ? 'active' : ''}`}
              title={toolbarCollapsed ? 'Mostrar barra de herramientas' : 'Minimizar barra de herramientas'}
              onClick={() => setToolbarCollapsed(c => !c)}
            >
              {toolbarCollapsed ? '▾ Barra' : '▴ Barra'}
            </button>
            <button
              type="button"
              id="diag-fullscreen"
              className={`modal-head-btn ${fullscreen ? 'active' : ''}`}
              title={fullscreen ? 'Restaurar tamaño de ventana' : 'Pantalla completa'}
              aria-label={fullscreen ? 'Restaurar tamaño de ventana' : 'Pantalla completa'}
              onClick={() => setFullscreen(f => !f)}
            >
              {fullscreen ? <IconRestore /> : <IconMaximize />}
            </button>
            <button onClick={onEditData}>Datos del elemento</button>
            <button onClick={onClose}>Guardar y cerrar</button>
          </div>
        </header>
        <div className={`toolbar ${toolbarCollapsed ? 'box-toolbar-collapsed' : ''}`}>
          <button title="Agregar equipo (OLT, ODF, ONU…)" onClick={() => setToolModal('equipment')}>＋ Equipo</button>
          <button title="Agregar splitter óptico" onClick={() => setToolModal('splitter')}>⧉ Splitter</button>
          <button className={flashMode ? 'flash-on' : ''} title="Iluminar el recorrido de la luz" onClick={() => setToolModal('flashlight')}>🔦 Linterna</button>
          <button className={batchMode ? 'flash-on' : ''} title="Conectar varios pares de extremos en bloque" onClick={() => setToolModal('batch')}>⇉ Conexión múltiple</button>
          <button
            type="button"
            id="diag-disconnect-mode"
            className={disconnectMode ? 'danger-on' : ''}
            title="Modo desconectar: clic en cualquier línea o extremo conectado para quitarla"
            onClick={() => {
              setErr(null);
              setPending(null);
              setSel(null);
              setFlashMode(false);
              setBatchMode(false);
              setBatchA([]);
              setBatchB([]);
              setDisconnectMode(m => !m);
            }}
          >
            ✂ Desconectar
          </button>
          {onOpenAttachCables && (
            <button
              type="button"
              id="diag-attach-cables"
              title="Asociar o quitar puntas de cables en esta caja"
              onClick={onOpenAttachCables}
            >
              🔌 Cables
            </button>
          )}
          <button disabled={!undoStack.length || busy} title="Deshacer última conexión o desconexión (Ctrl+Z)" onClick={() => void undoLast()}>↩ Deshacer</button>
          <button id="diag-reset-layout" disabled={busy} title="Restablecer posición automática de cables, splitters y equipos" onClick={() => void resetLayout()}>↺ Ordenar</button>
          <button className="danger" disabled={!sel || busy} title="Eliminar el elemento o conexión seleccionada (Supr)" onClick={() => void deleteSelected()}>🗑 Eliminar</button>
          {hintHidden && (
            <button
              type="button"
              id="diag-show-hint"
              className="modal-head-btn"
              title="Mostrar barra de ayuda"
              onClick={() => toggleHintHidden(false)}
            >
              ?
            </button>
          )}
          <div className="box-zoom-grp" role="group" aria-label="Zoom del diagrama de caja">
            <button type="button" id="diag-zoom-out" title="Alejar diagrama" onClick={() => setZoom(z => Math.max(0.5, Number((z - 0.15).toFixed(2))))}>−</button>
            <button type="button" id="diag-zoom-fit" title="Restablecer zoom (100%)" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
            <button type="button" id="diag-zoom-in" title="Acercar diagrama" onClick={() => setZoom(z => Math.min(2.0, Number((z + 0.15).toFixed(2))))}>+</button>
          </div>
        </div>

        {batchMode && (
          <div className="batch-bar">
            <b>Conexión múltiple ({batchKind})</b>
            <span>Origen {batchA.length} · Destino {batchB.length}</span>
            {batchA.length === batchB.length && batchA.length > 0 ? (
              <button className="primary" onClick={runBatch}>Conectar {batchA.length} pares</button>
            ) : (
              <span>{batchA.length > batchB.length ? 'Ahora selecciona el destino' : 'Ahora selecciona el origen'}</span>
            )}
            <button onClick={() => { setBatchA([]); setBatchB([]); setBatchMode(false); }}>Cancelar</button>
          </div>
        )}

        {disconnectMode && (
          <div className="disconnect-bar">
            <b>✂ Modo desconectar activo</b>
            <span>Haz clic en cualquier conexión o punto conectado para quitarla al instante.</span>
            <button type="button" onClick={() => setDisconnectMode(false)}>Listo (Esc)</button>
          </div>
        )}

        {toolModal === 'equipment' && (
          <div className="modal-backdrop" onClick={() => setToolModal(null)}>
            <form className="modal form-modal" onClick={e => e.stopPropagation()}
              onSubmit={e => { e.preventDefault(); addEquipment(); setToolModal(null); }}>
              <header><h3>Agregar equipo</h3></header>
              <div className="form-body">
                <div className="form-grid">
                  <label className="wide">Tipo
                    <select value={eqKind} onChange={e => setEqKind(e.target.value as EquipmentKind)}>
                      {(Object.keys(EQ_LABEL) as EquipmentKind[]).map(k => <option key={k} value={k}>{EQ_LABEL[k]}</option>)}
                    </select>
                  </label>
                  {eqKind === 'OLT' && (
                    <>
                      <label>Slots<input type="number" min={1} max={16} value={eqSlots} onChange={e => setEqSlots(Number(e.target.value))} /></label>
                      <label>PON/slot<input type="number" min={1} max={64} value={eqPorts} onChange={e => setEqPorts(Number(e.target.value))} /></label>
                      <label>Potencia (dBm)<input type="number" step={0.5} value={eqPower} onChange={e => setEqPower(Number(e.target.value))} /></label>
                    </>
                  )}
                  {eqKind === 'ODF' && (
                    <label>Puertos<input type="number" min={1} max={128} value={eqPorts} onChange={e => setEqPorts(Number(e.target.value))} /></label>
                  )}
                </div>
              </div>
              <footer>
                <button type="button" onClick={() => setToolModal(null)}>Cancelar</button>
                <button type="submit" className="primary">Agregar</button>
              </footer>
            </form>
          </div>
        )}

        {toolModal === 'splitter' && (
          <div className="modal-backdrop" onClick={() => setToolModal(null)}>
            <form className="modal form-modal" onClick={e => e.stopPropagation()}
              onSubmit={e => { e.preventDefault(); addSplitter(); setToolModal(null); }}>
              <header><h3>Agregar splitter</h3></header>
              <div className="form-body">
                <div className="form-grid">
                  <label>Relación
                    <select value={ratio} onChange={e => setRatio(Number(e.target.value))}>
                      {[2, 4, 8, 16, 32].map(r => <option key={r} value={r}>1:{r}</option>)}
                    </select>
                  </label>
                  <label>Nivel
                    <select value={level} onChange={e => setLevel(Number(e.target.value))}>
                      <option value={1}>Nivel 1</option><option value={2}>Nivel 2</option>
                    </select>
                  </label>
                  <label className="wide check"><input type="checkbox" checked={allowsClient} onChange={e => setAllowsClient(e.target.checked)} /> Permite conexión de clientes</label>
                </div>
              </div>
              <footer>
                <button type="button" onClick={() => setToolModal(null)}>Cancelar</button>
                <button type="submit" className="primary">Agregar</button>
              </footer>
            </form>
          </div>
        )}

        {toolModal === 'flashlight' && (
          <div className="modal-backdrop" onClick={() => setToolModal(null)}>
            <div className="modal form-modal" onClick={e => e.stopPropagation()}>
              <header><h3>🔦 Linterna</h3></header>
              <div className="form-body">
                <p className="hint-inline">Activa el modo y haz clic en un puerto de OLT, un hilo o un splitter para iluminar todo el recorrido de la luz.</p>
                <div className="form-grid">
                  <label>Dirección
                    <select value={direction} onChange={e => setDirection(e.target.value as 'down' | 'up')}>
                      <option value="down">Hacia los clientes</option>
                      <option value="up">Hacia el nodo</option>
                    </select>
                  </label>
                </div>
              </div>
              <footer>
                <button type="button" onClick={() => setToolModal(null)}>Cancelar</button>
                <button className="primary" onClick={() => { setPending(null); setBatchMode(false); setDisconnectMode(false); setFlash(null); setFlashMode(true); setToolModal(null); }}>Activar</button>
                {flashMode && <button onClick={() => { setFlashMode(false); setFlash(null); setToolModal(null); }}>Apagar</button>}
              </footer>
            </div>
          </div>
        )}

        {toolModal === 'batch' && (
          <div className="modal-backdrop" onClick={() => setToolModal(null)}>
            <div className="modal form-modal" onClick={e => e.stopPropagation()}>
              <header><h3>⇉ Conexión múltiple</h3></header>
              <div className="form-body">
                <p className="hint-inline">Conecta varios pares de extremos en bloque: alterna haciendo clic en un extremo de origen y luego en su destino, y repite por cada par.</p>
                <div className="form-grid">
                  <label>Tipo
                    <select value={batchKind} onChange={e => setBatchKind(e.target.value as 'fusion' | 'conector')}>
                      <option value="fusion">Fusión</option>
                      <option value="conector">Conector</option>
                    </select>
                  </label>
                </div>
              </div>
              <footer>
                <button type="button" onClick={() => setToolModal(null)}>Cancelar</button>
                <button className="primary" onClick={() => { setPending(null); setFlash(null); setFlashMode(false); setDisconnectMode(false); setBatchA([]); setBatchB([]); setBatchMode(true); setToolModal(null); }}>Iniciar selección</button>
              </footer>
            </div>
          </div>
        )}

        {err && <div className="error" onClick={() => setErr(null)}>{err}</div>}
        {!toolbarCollapsed && !hintHidden && (
          <div className="hint unifilar-hint-bar">
            <span>{hint}</span>
            <button
              type="button"
              id="diag-min-hint"
              className="uni-min-btn"
              title="Ocultar barra de ayuda"
              onClick={() => toggleHintHidden(true)}
            >
              ✕
            </button>
          </div>
        )}

        {d && layout && (
          <div
            ref={wrapRef}
            className={`diagram-wrap ${isPanning ? 'is-panning' : 'can-pan'}`}
            onMouseDown={startPan}
          >
            {!d.cables.length && (
              <div className="diag-empty-cables">
                <span className="muted">
                  {element.type === 'NODO' && !d.equipment.length
                    ? 'Nodo vacío: agrega una OLT y un ODF (o splitters) con la barra de herramientas, o asocia cables ya trazados.'
                    : 'Esta caja no tiene cables asociados. Traza cables en el mapa o asocia puntas cercanas existentes.'}
                </span>
                {onOpenAttachCables && (
                  <button
                    type="button"
                    id="diag-empty-attach-btn"
                    className="primary"
                    onClick={onOpenAttachCables}
                  >
                    🔌 Asociar cables cercanos
                  </button>
                )}
              </div>
            )}
            <svg
              ref={svgRef}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className={`diagram ${flash ? 'flashing' : ''} ${drag?.moved ? 'unifilar-dragging' : ''} ${disconnectMode ? 'disconnect-mode' : ''}`}
              style={zoom !== 1 ? { width: Math.round(layout.width * zoom), minWidth: Math.round(layout.width * zoom) } : undefined}
              onMouseMove={onMove}
              onMouseUp={onUp}
              onMouseLeave={onUp}
              onClick={() => { if (Date.now() < suppressClickRef.current) return; setSel(null); }}
            >
              {/* Cables */}
              {layout.blocks.map(({ cable, x, y, h, side }) => {
                const canNavigate = Boolean(
                  cable.remote_element_id &&
                  cable.remote_element_id !== element.id &&
                  cable.remote_type &&
                  HAS_DIAGRAM.includes(cable.remote_type) &&
                  onNavigateElement,
                );
                const tip = canNavigate
                  ? `Arrastra para mover · Doble clic para abrir el diagrama de ${cable.remote_name}`
                  : `Arrastra para mover · ${cable.remote_name ?? cable.name}`;
                return (
                  <g key={cable.id}
                    className={canNavigate ? 'cable-group cable-navigable' : 'cable-group'}
                    onMouseDown={ev => startDrag(ev, { type: 'cab', id: cable.id }, x, y)}
                    onDoubleClick={canNavigate ? ev => {
                      ev.stopPropagation();
                      onNavigateElement!(cable.remote_element_id!);
                    } : undefined}>
                    <rect x={x} y={y} width={CABLE_W} height={h} rx={6} className="cable-block">
                      <title>{tip}</title>
                    </rect>
                    <text x={x + 8} y={y + 16} className="cable-title">
                      {side === 'in' ? '⇠ ' : ''}{cable.name}{side === 'out' ? ' ⇢' : ''}
                      <title>{tip}</title>
                    </text>
                    {cable.remote_name && (
                      <text x={x + 8} y={y + 30} className={canNavigate ? 'cable-remote cable-remote-link' : 'cable-remote'}>
                        {side === 'in' ? 'Desde: ' : 'Hacia: '}{cable.remote_name}{canNavigate ? ' ↗' : ''}
                        <title>{tip}</title>
                      </text>
                    )}
                    {cable.fibers.map((f, i) => {
                      const fy = y + CABLE_HEAD + i * ROW + ROW / 2;
                      const x1 = x + 8;
                      const x2 = x + CABLE_W;
                      const lit = flash?.fibers.includes(f.id);
                      const fc = fiberTia(f.number, cable.fibers_per_tube ?? 12);
                      const tc = tiaColor(f.tube);
                      const lx1 = side === 'in' ? x1 + 10 : x;
                      const lx2 = side === 'in' ? x2 : x2 - 18;
                      return (
                        <g key={f.id}>
                          <Swatch x={side === 'in' ? x1 : x2 - 16} y={fy - 5} w={8} c={tc} />
                          {lit && <line x1={lx1} y1={fy} x2={lx2} y2={fy} className="glow" />}
                          <line x1={lx1} y1={fy} x2={lx2} y2={fy} stroke="#0005" strokeWidth={5.5} />
                          <line x1={lx1} y1={fy} x2={lx2} y2={fy} stroke={fc.hex} strokeWidth={4} className="fiber-line" />
                          {fc.stripe && <line x1={lx1} y1={fy} x2={lx2} y2={fy} stroke={fc.stripe} strokeWidth={1.6} strokeDasharray="6 5" />}
                          <text x={side === 'in' ? x1 + 16 : x + 16} y={fy - 4} className="fiber-label">T{f.tube} · F{f.number} · {fc.name}</text>
                          <title>{`Tubo ${f.tube} (${tc.label}) · Hilo ${f.number} (${fc.label})`}</title>
                        </g>
                      );
                    })}
                  </g>
                );
              })}

              {/* Equipos */}
              {layout.eqs.map(e => (
                <g key={`eq-${e.id}`} className={`equipment eq-${e.kind} ${sel?.type === 'eq' && sel.id === e.id ? 'selected' : ''}`}>
                  <rect x={e.x} y={e.y} width={EQ_W} height={e.h} rx={5}
                    onMouseDown={ev => startDrag(ev, { type: 'eq', id: e.id }, e.x, e.y)}
                    onClick={ev => { ev.stopPropagation(); if (Date.now() < suppressClickRef.current) return; setSel({ type: 'eq', id: e.id }); }} />
                  <text x={e.x + EQ_W / 2} y={e.y + (isReceiver(e.kind) ? RX_H / 2 + 4 : 18)} textAnchor="middle" className="eq-title">
                    {e.name}
                  </text>
                  {!isReceiver(e.kind) && Array.from({ length: e.kind === 'OLT' ? e.slots * e.ports : e.ports }, (_, i) => {
                    const py = e.y + 30 + i * ROW + ROW / 2;
                    const label = e.kind === 'OLT' ? `S${Math.floor(i / e.ports) + 1} · PON ${(i % e.ports) + 1}` : `${i + 1}`;
                    return (
                      <g key={i}>
                        {e.kind === 'OLT' && <Swatch x={e.x + EQ_W - 20} y={py - 5} c={ponColor(e, i + 1)} />}
                        <text x={e.x + EQ_W / 2} y={py + 3} textAnchor="middle" className="port-label">{label}</text>
                      </g>
                    );
                  })}
                </g>
              ))}

              {/* Splitters */}
              {layout.spl.map(s => {
                const { inDbm, outDbm, lossDb } = getSplitterPower(s, d.signal, flash);
                const cy = s.y + s.h / 2;
                const tx = s.x + (s.ratio <= 4 ? SPL_W * 0.68 : SPL_W * 0.63);
                const tone = outDbm == null ? 'idle' : outDbm >= -25 ? 'ok' : outDbm >= -28 ? 'warn' : 'bad';
                return (
                  <g key={s.id} className={`splitter ${s.allows_client ? '' : 'network'} ${sel?.type === 'spl' && sel.id === s.id ? 'selected' : ''}`}>
                    <polygon
                      points={`${s.x},${cy} ${s.x + SPL_W},${s.y} ${s.x + SPL_W},${s.y + s.h}`}
                      onMouseDown={ev => startDrag(ev, { type: 'spl', id: s.id }, s.x, s.y)}
                      onClick={ev => { ev.stopPropagation(); if (Date.now() < suppressClickRef.current) return; setSel({ type: 'spl', id: s.id }); }}
                    >
                      <title>
                        {`${s.name} (1:${s.ratio}${lossDb != null ? `, −${lossDb} dB` : ''}) · ${
                          outDbm != null
                            ? `Salida esperada: ${outDbm} dBm${inDbm != null ? ` (entrada: ${inDbm} dBm)` : ''}`
                            : 'Sin señal en entrada'
                        }`}
                      </title>
                    </polygon>
                    <g className="spl-power" pointerEvents="none" data-splitter-power={s.id}>
                      {outDbm != null ? (
                        <>
                          {s.ratio >= 8 && (
                            <text x={tx} y={cy - 11} textAnchor="middle" className="spl-power-sub">Salida</text>
                          )}
                          <text
                            x={tx}
                            y={s.ratio <= 4 ? cy - 1 : cy + 3}
                            textAnchor="middle"
                            className={`spl-power-val ${tone}${s.ratio <= 4 ? ' compact' : ''}`}
                          >
                            {Number(outDbm.toFixed(2))}
                          </text>
                          <text
                            x={tx}
                            y={s.ratio <= 4 ? cy + 10 : cy + 14}
                            textAnchor="middle"
                            className={`spl-power-unit ${tone}`}
                          >
                            dBm
                          </text>
                          {s.ratio >= 8 && lossDb != null && (
                            <text x={tx} y={cy + 25} textAnchor="middle" className="spl-power-loss">−{lossDb} dB</text>
                          )}
                        </>
                      ) : (
                        <>
                          <text
                            x={tx}
                            y={cy - 1}
                            textAnchor="middle"
                            className={`spl-power-val idle${s.ratio <= 4 ? ' compact' : ''}`}
                          >
                            —
                          </text>
                          <text x={tx} y={cy + 10} textAnchor="middle" className="spl-power-unit idle">dBm</text>
                          {s.ratio >= 8 && lossDb != null && (
                            <text x={tx} y={cy + 21} textAnchor="middle" className="spl-power-loss">−{lossDb} dB</text>
                          )}
                        </>
                      )}
                    </g>
                    <text x={s.x + SPL_W / 2} y={s.y - 6} textAnchor="middle" className="spl-label">{s.name} (N{s.level})</text>
                    {Array.from({ length: s.ratio }, (_, i) => {
                      const py = s.y + 6 + i * SPL_ROW + SPL_ROW / 2;
                      const c = tiaColor(i + 1);
                      return (
                        <g key={i}>
                          <line x1={s.x + SPL_W} y1={py} x2={s.x + SPL_W + 10} y2={py} stroke="#0006" strokeWidth={4.5} />
                          <line x1={s.x + SPL_W} y1={py} x2={s.x + SPL_W + 10} y2={py} stroke={c.hex} strokeWidth={3} />
                          <Swatch x={s.x + SPL_W + 10} y={py - 4} w={8} h={8} c={c} />
                          <text x={s.x + SPL_W + 22} y={py + 3} className="port-label">{i + 1}</text>
                        </g>
                      );
                    })}
                  </g>
                );
              })}

              {/* Conexiones (encima de bloques y splitters para facilitar su selección) */}
              {d.connections.map(c => {
                const a = layout.points.get(endKey({ kind: c.a_kind, id: c.a_id, port: c.a_port }));
                const b = layout.points.get(endKey({ kind: c.b_kind, id: c.b_id, port: c.b_port }));
                if (!a || !b) return null;
                const [p, q] = a.x <= b.x ? [a, b] : [b, a];
                const mx = (p.x + q.x) / 2;
                const path = `M${p.x},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.x},${q.y}`;
                const isSel = sel?.type === 'conn' && sel.id === c.id;
                return (
                  <g
                    key={c.id}
                    className={`conn ${isSel ? 'selected' : ''}`}
                    onMouseDown={ev => ev.stopPropagation()}
                    onClick={ev => {
                      ev.stopPropagation();
                      if (disconnectMode) {
                        void disconnectConnection(c.id);
                      } else {
                        setPending(null);
                        setErr(null);
                        setSel({ type: 'conn', id: c.id });
                      }
                    }}
                    onDoubleClick={ev => {
                      ev.stopPropagation();
                      ev.preventDefault();
                      void disconnectConnection(c.id);
                    }}
                    onContextMenu={ev => {
                      ev.stopPropagation();
                      ev.preventDefault();
                      void disconnectConnection(c.id);
                    }}
                  >
                    <title>
                      {disconnectMode
                        ? 'Clic para desconectar esta línea'
                        : 'Clic para seleccionar · Doble clic, clic derecho o × para desconectar'}
                    </title>
                    <path d={path} className="conn-hit" />
                    <path d={path} className="conn-halo" />
                    {litConns.has(c.id) && <path d={path} className="glow" />}
                    <path d={path} stroke={isSel ? '#dc2626' : '#111'} strokeWidth={isSel ? 7 : 5} fill="none"
                      strokeDasharray={c.kind === 'conector' ? '7 3' : undefined} />
                    <path d={path} stroke={connColor(c).hex} strokeWidth={3} fill="none" />
                    {connColor(c).stripe && <path d={path} stroke={connColor(c).stripe!} strokeWidth={1.2} strokeDasharray="6 5" fill="none" />}
                  </g>
                );
              })}

              {/* Extremos clicables (encima de todo) */}
              {d.cables.flatMap(c => c.fibers.map(f => renderEnd({ kind: 'fiber', id: f.id, port: 0 }, `${c.name} F${f.number} (${fiberTia(f.number, c.fibers_per_tube ?? 12).label})`)))}
              {d.splitters.flatMap(s => [
                renderEnd({ kind: 'splitter_in', id: s.id, port: 0 }, `${s.name} entrada`),
                ...Array.from({ length: s.ratio }, (_, i) => renderEnd({ kind: 'splitter_out', id: s.id, port: i + 1 }, `${s.name} salida ${i + 1} (${tiaColor(i + 1).label})`)),
              ])}
              {d.equipment.flatMap(e => {
                if (isReceiver(e.kind)) return [renderEnd({ kind: 'equipment', id: e.id, port: 1 }, e.name)];
                const n = e.kind === 'OLT' ? e.slots * e.ports : e.ports;
                return Array.from({ length: n }, (_, i) => [
                  renderEnd({ kind: 'equipment', id: e.id, port: i + 1 }, `${e.name} ${e.kind === 'ODF' ? `A${i + 1}` : `PON ${i + 1} (${ponColor(e, i + 1).label})`}`),
                  e.kind === 'ODF' ? renderEnd({ kind: 'equipment', id: e.id, port: 1001 + i }, `${e.name} B${i + 1}`) : null,
                ]).flat();
              })}

              {/* Botón flotante × para desconectar la conexión seleccionada en 1 clic */}
              {sel?.type === 'conn' && (() => {
                const conn = d.connections.find(c => c.id === sel.id);
                if (!conn) return null;
                const a = layout.points.get(endKey({ kind: conn.a_kind, id: conn.a_id, port: conn.a_port }));
                const b = layout.points.get(endKey({ kind: conn.b_kind, id: conn.b_id, port: conn.b_port }));
                if (!a || !b) return null;
                const cx = (a.x + b.x) / 2;
                const cy = (a.y + b.y) / 2;
                return (
                  <g
                    className="conn-del-btn"
                    data-disconnect-conn={conn.id}
                    transform={`translate(${cx}, ${cy})`}
                    onMouseDown={ev => ev.stopPropagation()}
                    onClick={ev => { ev.stopPropagation(); void disconnectConnection(conn.id); }}
                  >
                    <title>Desconectar esta conexión</title>
                    <circle r={11} className="conn-del-bg" />
                    <path d="M-4,-4 L4,4 M4,-4 L-4,4" className="conn-del-x" />
                  </g>
                );
              })()}
            </svg>
          </div>
        )}

        {sel && !disconnectMode && (() => {
          if (sel.type === 'conn') {
            const conn = d?.connections.find(c => c.id === sel.id);
            if (!conn) return null;
            return (
              <div className="sel-action-bar" id="diag-sel-bar">
                <span>
                  <b>Conexión seleccionada ({conn.kind === 'conector' ? 'Conector' : 'Fusión'}):</b>{' '}
                  {formatEndLabel(conn.a_kind, conn.a_id, conn.a_port)} ↔ {formatEndLabel(conn.b_kind, conn.b_id, conn.b_port)}
                </span>
                <div className="sel-action-btns">
                  <button type="button" id="diag-sel-delete" className="danger" disabled={busy} onClick={() => void deleteSelected()}>
                    ✂ Desconectar (Supr)
                  </button>
                  <button type="button" onClick={() => setSel(null)}>Cancelar</button>
                </div>
              </div>
            );
          }
          const splName = sel.type === 'spl' ? d?.splitters.find(s => s.id === sel.id)?.name : undefined;
          const eqName = sel.type === 'eq' ? d?.equipment.find(e => e.id === sel.id)?.name : undefined;
          const targetLabel = sel.type === 'spl' ? `Splitter ${splName ?? `#${sel.id}`}` : `Equipo ${eqName ?? `#${sel.id}`}`;
          return (
            <div className="sel-action-bar" id="diag-sel-bar">
              <span><b>Seleccionado:</b> {targetLabel}</span>
              <div className="sel-action-btns">
                <button type="button" id="diag-sel-delete" className="danger" disabled={busy} onClick={() => void deleteSelected()}>
                  🗑 Eliminar (Supr)
                </button>
                <button type="button" onClick={() => setSel(null)}>Cancelar</button>
              </div>
            </div>
          );
        })()}

        {flash && (
          <div className={`trace ${traceCollapsed ? 'collapsed' : ''}`}>
            <div className="trace-head">
              <h4>🔦 Recorrido de la luz {flash.direction === 'down' ? 'hacia los clientes' : 'hacia el nodo'}
                {flash.start.power != null && <span className="muted"> · inicio {flash.start.power} dBm</span>}</h4>
              <div className="row" style={{ marginTop: 0, alignItems: 'center' }}>
                <button className="primary" onClick={() => onShowOnMap(flash)}>Ver recorrido en el mapa</button>
                <button
                  type="button"
                  id="diag-trace-toggle"
                  title={traceCollapsed ? 'Expandir detalles' : 'Minimizar detalles'}
                  onClick={() => setTraceCollapsed(c => !c)}
                >
                  {traceCollapsed ? '▾' : '▴'}
                </button>
                <button
                  type="button"
                  id="diag-trace-close"
                  title="Cerrar resultado de linterna"
                  onClick={() => setFlash(null)}
                >
                  ✕
                </button>
              </div>
            </div>
            {!traceCollapsed && (
              <>
                <div className="steps">
                  {flash.keyPoints.length ? flash.keyPoints.map((k, i) => (
                    <span key={i} className={`step step-${k.type}`}>
                      {k.type === 'splitter' && <>Splitter 1:{k.ratio} @ {k.element}</>}
                      {k.type === 'receptor' && <>{k.name} @ {k.element}</>}
                      {k.type === 'olt' && <>OLT {k.name} PON {k.port}</>}
                      {k.power != null && <b> {k.power} dBm</b>}
                    </span>
                  )) : <span className="muted">La luz no llega a ningún splitter ni receptor desde aquí.</span>}
                </div>
                <p className="muted">{flash.cables.length} cables y {flash.fibers.length} hilos iluminados.</p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
