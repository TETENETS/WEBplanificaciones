import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  EndKind,
  UnifilarConnection,
  UnifilarEdge,
  UnifilarFiber,
  UnifilarNode,
  UnifilarResult,
} from '../api';
import { HAS_DIAGRAM, TYPE_STYLE } from '../elementTypes';
import { tiaColor } from '../tia598';
import { IconMaximize, IconRefresh, IconRestore, IconUnifilar } from './Icons';

interface UnifilarModalProps {
  ponClass: string;
  marginDb: number;
  onClose: () => void;
  onOpenElement: (elementId: number) => void;
}

type ViewMode = 'detailed' | 'summary';
type FreeFiberMode = 'compact' | 'expand' | 'usedOnly';

const SUM_NODE_W = 228;
const SUM_COL_GAP = 164;
const SUM_ROW_GAP = 32;

const DET_NODE_W = 556;
const DET_COL_GAP = 196;
const DET_ROW_GAP = 36;
const CABLE_W = 148;
const FIBER_ROW = 22;
const SPL_W = 152;

const PAD_X = 32;
const PAD_Y = 30;

const PX_PER_CM = 42;

/** Esquema = columnas izquierda→derecha · Cascada = árbol de arriba hacia abajo ajustado al ancho de hoja */
type LayoutMode = 'schematic' | 'cascade';
const SHEET_ORIGIN = 16;
const CASCADE_MARGIN = 24;
const SUM_CASCADE_COL_GAP = 56;
const SUM_CASCADE_ROW_GAP = 72;
const DET_CASCADE_COL_GAP = 90;
const DET_CASCADE_ROW_GAP = 104;
const MIN_NODE_SCALE = 0.2;
const MAX_NODE_SCALE = 2.5;

interface PrintSheet {
  id: number;
  x: number;
  y: number;
}

const PAPER_PRESETS: Record<string, { label: string; w: number; h: number }> = {
  'carta-h': { label: 'Carta Horizontal (27.94 × 21.59 cm)', w: 27.94, h: 21.59 },
  'carta-v': { label: 'Carta Vertical (21.59 × 27.94 cm)', w: 21.59, h: 27.94 },
  'a4-h': { label: 'A4 Horizontal (29.7 × 21.0 cm)', w: 29.7, h: 21.0 },
  'a4-v': { label: 'A4 Vertical (21.0 × 29.7 cm)', w: 21.0, h: 29.7 },
  'oficio-h': { label: 'Oficio / Legal H (35.56 × 21.59 cm)', w: 35.56, h: 21.59 },
  'a3-h': { label: 'A3 Horizontal (42.0 × 29.7 cm)', w: 42.0, h: 29.7 },
};

function detectPreset(w: number, h: number): string {
  for (const [k, v] of Object.entries(PAPER_PRESETS)) {
    if (Math.abs(v.w - w) < 0.08 && Math.abs(v.h - h) < 0.08) return k;
  }
  return 'custom';
}

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const LIGHT_HEX = new Set(['#ffffff', '#fff200', '#f6c3c8', '#00b4d0', '#ffff00']);

function isLightHex(hex: string) {
  return LIGHT_HEX.has((hex || '').toLowerCase());
}

function formatLen(m: number) {
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
}

function edgeColor(e: UnifilarEdge) {
  if (e.fiberCount >= 48) return '#1d4ed8';
  if (e.fiberCount >= 4) return '#0284c7';
  return '#ea580c';
}

function estimateSummaryHeight(n: UnifilarNode) {
  const lines = n.equipment.length + n.splitters.length;
  return Math.max(92, 58 + lines * 18 + 20);
}

function endKey(kind: EndKind, id: number, port: number) {
  if (kind === 'fiber') return `fiber:${id}`;
  if (kind === 'splitter_in') return `spl_in:${id}`;
  if (kind === 'splitter_out') return `spl_out:${id}:${port}`;
  return `eq:${id}:${port}`;
}

/** Traza un puente de continuidad directo por los canales laterales libres sin cruzar splitters ni cuadros. */
function buildContinuityPath(
  pa: { x: number; y: number },
  pb: { x: number; y: number },
  laneY: number,
  gxL: number,
  gxR: number,
) {
  const [p, q] = pa.x <= pb.x ? [pa, pb] : [pb, pa];
  if (Math.abs(p.x - q.x) < 24) {
    const sideDir = p.x < 280 ? 1 : -1;
    const gx = p.x + sideDir * 28;
    return `M${p.x},${p.y} C${gx},${p.y} ${gx},${q.y} ${q.x},${q.y}`;
  }
  const sL = laneY >= p.y ? 1 : -1;
  const sR = laneY >= q.y ? 1 : -1;
  const rL = Math.min(8, Math.max(2, Math.abs(laneY - p.y) / 2), Math.max(2, Math.abs(gxL - p.x) / 2));
  const rR = Math.min(8, Math.max(2, Math.abs(laneY - q.y) / 2), Math.max(2, Math.abs(q.x - gxR) / 2));
  return [
    `M${p.x},${p.y}`,
    `L${gxL - rL},${p.y}`,
    `Q${gxL},${p.y} ${gxL},${p.y + sL * rL}`,
    `L${gxL},${laneY - sL * rL}`,
    `Q${gxL},${laneY} ${gxL + rL},${laneY}`,
    `L${gxR - rR},${laneY}`,
    `Q${gxR},${laneY} ${gxR},${laneY - sR * rR}`,
    `L${gxR},${q.y + sR * rR}`,
    `Q${gxR},${q.y} ${gxR + rR},${q.y}`,
    `L${q.x},${q.y}`,
  ].join(' ');
}

function RoleBadge({ role }: { role: UnifilarConnection['role'] }) {
  const map: Record<UnifilarConnection['role'], { text: string; cls: string }> = {
    continuity: { text: 'CONTINUIDAD', cls: 'splice-badge continuity' },
    splitter_in: { text: 'A SPLITTER', cls: 'splice-badge splitter-in' },
    splitter_out: { text: 'SALIDA SPL.', cls: 'splice-badge splitter-out' },
    receiver: { text: 'EQUIPO / ONU', cls: 'splice-badge receiver' },
    equipment: { text: 'OLT / ODF', cls: 'splice-badge equipment' },
  };
  const m = map[role];
  return <span className={m.cls}>{m.text}</span>;
}

/** Cuadrado de color TIA-598 con número legible para identificar cada hilo o pata de splitter */
function FiberSquare({
  x,
  y,
  size = 15,
  num,
  color,
  perTube = 12,
  dim = false,
}: {
  x: number;
  y: number;
  size?: number;
  num: number;
  color: string;
  perTube?: number;
  dim?: boolean;
}) {
  const tia = tiaColor(((num - 1) % perTube) + 1);
  const fill = color || tia.hex;
  const light = isLightHex(fill);
  const txtColor = light ? '#0f172a' : '#ffffff';
  const stroke = fill.toLowerCase() === '#ffffff' ? '#475569' : '#0f172a';
  const hasStripe = ((num - 1) % 24) >= 12;
  const stripeCol = tia.name === 'Negro' ? '#fff200' : '#000000';
  return (
    <g opacity={dim ? 0.5 : 1}>
      <rect x={x} y={y} width={size} height={size} rx={3} fill={fill} stroke={stroke} strokeWidth={0.9} />
      {hasStripe && (
        <rect x={x + 1} y={y + size - 3.2} width={size - 2} height={2.2} fill={stripeCol} rx={0.5} />
      )}
      <text
        x={x + size / 2}
        y={y + size * 0.72}
        textAnchor="middle"
        fontSize={size <= 14 ? 8.5 : 9.5}
        fontWeight={700}
        fill={txtColor}
      >
        {num}
      </text>
    </g>
  );
}

function NodeResizeHandle({
  nodeId,
  baseW,
  baseH,
  scale,
  hasOverride,
  onStartResize,
  onResetScale,
}: {
  nodeId: number;
  baseW: number;
  baseH: number;
  scale: number;
  hasOverride: boolean;
  onStartResize: (ev: React.MouseEvent) => void;
  onResetScale: () => void;
}) {
  const hs = Math.round(Math.max(18, Math.min(34, 22 / scale)));
  const invS = 1 / scale;
  const pct = Math.round(scale * 100);
  const showBadge = Math.abs(scale - 1) >= 0.02 || hasOverride;
  return (
    <>
      <g
        className="unifilar-resize-handle"
        data-unifilar-resize={nodeId}
        transform={`translate(${baseW}, ${baseH})`}
        onMouseDown={onStartResize}
        onClick={ev => ev.stopPropagation()}
        onDoubleClick={ev => {
          ev.stopPropagation();
          onResetScale();
        }}
      >
        <polygon points={`0,0 ${-hs},0 0,${-hs}`} fill="#e0f2fe" fillOpacity={0.92} stroke="#0284c7" strokeWidth={1.1 * invS} />
        <line x1={-hs * 0.65} y1={-3} x2={-3} y2={-hs * 0.65} stroke="#0369a1" strokeWidth={1.5 * invS} strokeLinecap="round" />
        <line x1={-hs * 0.35} y1={-3} x2={-3} y2={-hs * 0.35} stroke="#0369a1" strokeWidth={1.5 * invS} strokeLinecap="round" />
        <title>Arrastra esta esquina para ajustar el tamaño · Doble clic para restablecer</title>
      </g>
      {showBadge && (
        <g
          className="unifilar-resize-handle"
          data-unifilar-scale-badge={nodeId}
          transform={`translate(${baseW}, ${baseH + 4 * invS}) scale(${invS})`}
          style={{ cursor: 'pointer' }}
          onMouseDown={ev => ev.stopPropagation()}
          onClick={ev => {
            ev.stopPropagation();
            onResetScale();
          }}
        >
          <rect x={-46} y={0} width={46} height={18} rx={9} fill="#eff6ff" stroke="#3b82f6" strokeWidth={1} />
          <text x={-23} y={12.5} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#1d4ed8">
            {pct}%
          </text>
          <title>Tamaño actual ({pct}%) · Clic para restablecer</title>
        </g>
      )}
    </>
  );
}

/** Calcula posiciones (x, y) de las tarjetas por capas */
function layoutNodes<T extends { id: number; layer: number; order: number; detached: boolean; isolated: boolean }>(
  nodes: T[],
  nodeW: number,
  colGap: number,
  rowGap: number,
  getHeight: (n: T) => number,
) {
  const posMap = new Map<number, { node: T; x: number; y: number; w: number; h: number }>();
  const mainNodes = nodes.filter(n => !n.detached && !n.isolated);
  const detNodes = nodes.filter(n => n.detached);
  const isoNodes = nodes.filter(n => n.isolated);

  const placeBand = (band: T[], startY: number) => {
    if (!band.length) return startY;
    const byLayer = new Map<number, T[]>();
    for (const n of band) {
      if (!byLayer.has(n.layer)) byLayer.set(n.layer, []);
      byLayer.get(n.layer)!.push(n);
    }
    const layers = [...byLayer.keys()].sort((a, b) => a - b);
    const colHeights = new Map<number, number>();
    let maxColH = 0;
    for (const l of layers) {
      const list = byLayer.get(l)!.slice().sort((a, b) => a.order - b.order);
      const hTotal = list.reduce((s, n) => s + getHeight(n), 0) + Math.max(0, list.length - 1) * rowGap;
      colHeights.set(l, hTotal);
      if (hTotal > maxColH) maxColH = hTotal;
    }
    let bandBottom = startY;
    for (const l of layers) {
      const list = byLayer.get(l)!.slice().sort((a, b) => a.order - b.order);
      const colH = colHeights.get(l) || 0;
      let cy = startY + Math.max(0, (maxColH - colH) / 2);
      const x = PAD_X + l * (nodeW + colGap);
      for (const n of list) {
        const h = getHeight(n);
        posMap.set(n.id, { node: n, x, y: cy, w: nodeW, h });
        cy += h + rowGap;
        if (cy - rowGap > bandBottom) bandBottom = cy - rowGap;
      }
    }
    return bandBottom;
  };

  let maxY = placeBand(mainNodes, PAD_Y);
  if (detNodes.length) {
    maxY = placeBand(detNodes, mainNodes.length ? maxY + 48 : PAD_Y);
  }
  if (isoNodes.length) {
    const startY = (mainNodes.length || detNodes.length) ? maxY + 48 : PAD_Y;
    const perRow = Math.max(2, Math.ceil(Math.sqrt(isoNodes.length)));
    isoNodes.forEach((n, idx) => {
      const col = idx % perRow;
      const row = Math.floor(idx / perRow);
      const h = getHeight(n);
      const x = PAD_X + col * (nodeW + 40);
      const y = startY + row * (h + 24);
      posMap.set(n.id, { node: n, x, y, w: nodeW, h });
      if (y + h > maxY) maxY = y + h;
    });
  }

  return { posMap, maxY };
}

type LayoutItem = { id: number; layer: number; order: number; detached: boolean; isolated: boolean };

/** Orden DFS del árbol (padre → hijos) para que cada rama quede agrupada en su fila */
function cascadeOrder<T extends LayoutItem>(nodes: T[], edges: { fromElementId: number; toElementId: number }[]) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = new Map<number, T[]>();
  const hasParent = new Set<number>();
  for (const e of edges) {
    const a = byId.get(e.fromElementId);
    const b = byId.get(e.toElementId);
    if (!a || !b || a.id === b.id || a.layer === b.layer) continue;
    const [p, c] = a.layer < b.layer ? [a, b] : [b, a];
    if (hasParent.has(c.id)) continue;
    hasParent.add(c.id);
    if (!children.has(p.id)) children.set(p.id, []);
    children.get(p.id)!.push(c);
  }
  const byLayerOrder = (x: T, y: T) => x.layer - y.layer || x.order - y.order || x.id - y.id;
  const idx = new Map<number, number>();
  let k = 0;
  const visit = (n: T) => {
    if (idx.has(n.id)) return;
    idx.set(n.id, k++);
    (children.get(n.id) || []).slice().sort(byLayerOrder).forEach(visit);
  };
  nodes.filter(n => !hasParent.has(n.id)).sort(byLayerOrder).forEach(visit);
  nodes.slice().sort(byLayerOrder).forEach(visit);
  return idx;
}

/**
 * Distribución en cascada: OLT arriba y cada nivel en una fila hacia abajo.
 * Las filas se parten según el ancho útil de la hoja y nunca quedan cortadas
 * entre dos hojas (si no caben, pasan a la siguiente hoja hacia abajo).
 */
function layoutCascade<T extends LayoutItem>(
  nodes: T[],
  edges: { fromElementId: number; toElementId: number }[],
  sizeOf: (n: T) => { w: number; h: number },
  o: { sheetW: number; sheetH: number; colGap: number; rowGap: number },
) {
  const posMap = new Map<number, { node: T; x: number; y: number; w: number; h: number }>();
  const order = cascadeOrder(nodes, edges);
  const usableW = Math.max(120, o.sheetW - 2 * CASCADE_MARGIN);
  const usableH = Math.max(120, o.sheetH - 2 * CASCADE_MARGIN);
  let y = SHEET_ORIGIN + CASCADE_MARGIN;
  let maxY = y;

  const placeRow = (row: T[]) => {
    const sizes = row.map(sizeOf);
    const rowH = Math.max(...sizes.map(s => s.h));
    const rowW = sizes.reduce((s, z) => s + z.w, 0) + (row.length - 1) * o.colGap;
    let page = Math.max(0, Math.floor((y - SHEET_ORIGIN) / o.sheetH));
    let pageTop = SHEET_ORIGIN + page * o.sheetH + CASCADE_MARGIN;
    if (y < pageTop) y = pageTop;
    const pageBottom = SHEET_ORIGIN + (page + 1) * o.sheetH - CASCADE_MARGIN;
    if (y + rowH > pageBottom && rowH <= usableH && y > pageTop + 1) {
      page += 1;
      pageTop = SHEET_ORIGIN + page * o.sheetH + CASCADE_MARGIN;
      y = pageTop;
    }
    let x = SHEET_ORIGIN + CASCADE_MARGIN + Math.max(0, (usableW - rowW) / 2);
    row.forEach((n, i) => {
      posMap.set(n.id, { node: n, x: Math.round(x), y: Math.round(y), w: sizes[i].w, h: sizes[i].h });
      x += sizes[i].w + o.colGap;
    });
    y += rowH;
    maxY = Math.max(maxY, y);
    y += o.rowGap;
  };

  const packRow = (list: T[]) => {
    let row: T[] = [];
    let w = 0;
    for (const n of list) {
      const s = sizeOf(n).w;
      if (row.length && w + o.colGap + s > usableW) {
        placeRow(row);
        row = [];
        w = 0;
      }
      w += (row.length ? o.colGap : 0) + s;
      row.push(n);
    }
    if (row.length) placeRow(row);
  };

  const byIdx = (a: T, b: T) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  const placeBand = (band: T[]) => {
    const byLayer = new Map<number, T[]>();
    for (const n of band) {
      if (!byLayer.has(n.layer)) byLayer.set(n.layer, []);
      byLayer.get(n.layer)!.push(n);
    }
    for (const l of [...byLayer.keys()].sort((a, b) => a - b)) packRow(byLayer.get(l)!.slice().sort(byIdx));
  };

  placeBand(nodes.filter(n => !n.detached && !n.isolated));
  placeBand(nodes.filter(n => n.detached));
  packRow(nodes.filter(n => n.isolated).sort(byIdx));

  return { posMap, maxY };
}

/** Cuadrícula de hojas que cubre los nodos (alineada al origen de hojas) */
function sheetGridFor(nodes: { x: number; y: number; w: number; h: number }[], sheetPxW: number, sheetPxH: number) {
  const maxX = nodes.reduce((m, p) => Math.max(m, p.x + p.w), 0);
  const maxY = nodes.reduce((m, p) => Math.max(m, p.y + p.h), 0);
  return {
    cols: Math.max(1, Math.ceil((maxX - SHEET_ORIGIN + 4) / sheetPxW)),
    rows: Math.max(1, Math.ceil((maxY - SHEET_ORIGIN + 4) / sheetPxH)),
  };
}

interface NodeInternalPlan {
  node: UnifilarNode;
  inCables: { edge: UnifilarEdge; rowFibers: UnifilarFiber[]; spareFibers: UnifilarFiber[]; y: number; h: number }[];
  outCables: { edge: UnifilarEdge; rowFibers: UnifilarFiber[]; spareFibers: UnifilarFiber[]; y: number; h: number }[];
  eqBlocks: { eq: UnifilarNode['equipment'][0]; ports: number[]; x: number; w: number; y: number; h: number }[];
  splBlocks: { spl: UnifilarNode['splitters'][0]; rowPorts: number[]; sparePorts: number[]; y: number; h: number }[];
  continuityLanes: { conn: UnifilarConnection; y: number; idx: number }[];
  totalH: number;
  inPoints: Map<string, { x: number; y: number }>;
  outPoints: Map<number, { fiberId: number; x: number; y: number }[]>;
  extCablePts: Map<number, { side: 'in' | 'out'; topY: number; midY: number; fibers: Map<number, { x: number; y: number }> }>;
}

function buildNodeInternalPlan(
  node: UnifilarNode,
  nodeById: Map<number, UnifilarNode>,
  edges: UnifilarEdge[],
  freeMode: FreeFiberMode,
): NodeInternalPlan {
  const BODY_TOP = 60;
  const incident = edges.filter(e => e.fromElementId === node.id || e.toElementId === node.id);

  const inList: UnifilarEdge[] = [];
  const outList: UnifilarEdge[] = [];
  for (const e of incident) {
    const otherId = e.fromElementId === node.id ? e.toElementId : e.fromElementId;
    const other = nodeById.get(otherId);
    const side: 'in' | 'out' = other && other.layer !== node.layer
      ? (other.layer < node.layer ? 'in' : 'out')
      : (e.toElementId === node.id ? 'in' : 'out');
    if (side === 'in') inList.push(e);
    else outList.push(e);
  }

  const splitFibers = (e: UnifilarEdge) => {
    const active = e.fibers.filter(f => f.used || f.lit);
    if (freeMode === 'expand') return { rowFibers: e.fibers, spareFibers: [] as UnifilarFiber[] };
    if (freeMode === 'usedOnly') return { rowFibers: active, spareFibers: [] as UnifilarFiber[] };
    return { rowFibers: active, spareFibers: e.fibers.filter(f => !f.used && !f.lit) };
  };

  const cableBoxH = (rowCount: number, spareCount: number) => {
    const head = 24;
    const rows = rowCount * FIBER_ROW;
    const spare = spareCount > 0 ? (18 + Math.ceil(spareCount / 6) * 18 + 4) : 0;
    const emptyPad = rowCount === 0 && spareCount === 0 ? 18 : 0;
    return head + rows + spare + emptyPad + 6;
  };

  let yIn = BODY_TOP;
  const inCables = inList.map(e => {
    const { rowFibers, spareFibers } = splitFibers(e);
    const h = cableBoxH(rowFibers.length, spareFibers.length);
    const res = { edge: e, rowFibers, spareFibers, y: yIn, h };
    yIn += h + 12;
    return res;
  });

  let yOut = BODY_TOP;
  const outCables = outList.map(e => {
    const { rowFibers, spareFibers } = splitFibers(e);
    const h = cableBoxH(rowFibers.length, spareFibers.length);
    const res = { edge: e, rowFibers, spareFibers, y: yOut, h };
    yOut += h + 12;
    return res;
  });

  const xCableIn = 12;
  const xCableOut = DET_NODE_W - 12 - CABLE_W;
  const xMidStart = 12 + CABLE_W + 30;
  const xMidEnd = DET_NODE_W - 12 - CABLE_W - 30;
  const eqMidX = xMidStart + 4;
  const eqMidW = xMidEnd - eqMidX;

  // Equipos (OLT en columna izquierda si no hay cables entrantes), splitters y carriles de continuidad
  let yMid = BODY_TOP;
  let midHasBlocks = false;
  const placeOltLeft = inList.length === 0;
  const eqBlocks = node.equipment.map(eq => {
    let ports: number[] = [];
    let h = 44;
    if (eq.kind === 'OLT' || eq.kind === 'ODF') {
      if (freeMode === 'expand') {
        const total = eq.kind === 'OLT' ? eq.slots * eq.ports : eq.ports;
        ports = Array.from({ length: Math.min(total, 16) }, (_, i) => i + 1);
      } else {
        ports = eq.activePorts.length ? eq.activePorts : [1];
      }
      h = 26 + ports.length * FIBER_ROW + 6;
    }
    if (placeOltLeft && eq.kind === 'OLT') {
      const res = { eq, ports, x: xCableIn, w: CABLE_W, y: yIn, h };
      yIn += h + 12;
      return res;
    }
    midHasBlocks = true;
    const isReceiver = eq.kind !== 'OLT' && eq.kind !== 'ODF';
    const wBox = isReceiver && outList.length === 0 ? Math.max(eqMidW, 210) : eqMidW;
    const res = { eq, ports, x: eqMidX, w: wBox, y: yMid, h };
    yMid += h + 12;
    return res;
  });

  const splBlocks = node.splitters.map(spl => {
    midHasBlocks = true;
    const allPorts = Array.from({ length: spl.ratio }, (_, i) => i + 1);
    const rowPorts = freeMode === 'expand' ? allPorts : spl.usedPortNumbers;
    const sparePorts = freeMode === 'compact'
      ? allPorts.filter(p => !spl.usedPortNumbers.includes(p))
      : [];
    const spareH = sparePorts.length > 0 ? (18 + Math.ceil(sparePorts.length / 6) * 18 + 4) : 0;
    const emptyH = rowPorts.length === 0 && sparePorts.length === 0 ? 18 : 0;
    const h = 24 + rowPorts.length * FIBER_ROW + spareH + emptyH + 6;
    const res = { spl, rowPorts, sparePorts, y: yMid, h };
    yMid += h + 14;
    return res;
  });

  const contConns = node.connections.filter(c => c.isContinuity);
  if (contConns.length > 0 && midHasBlocks) {
    yMid += 14;
  }
  const continuityLanes = contConns.map((conn, idx) => {
    const laneY = yMid + (contConns.length > 0 ? 18 : 0) + idx * 28;
    return { conn, y: laneY, idx };
  });
  if (contConns.length > 0) {
    yMid += 20 + contConns.length * 28;
  }

  const totalH = Math.max(106, yIn + 6, yOut + 6, yMid + 12);

  // Coordenadas locales relativas a la tarjeta del nodo (0..DET_NODE_W, 0..totalH)
  const inPoints = new Map<string, { x: number; y: number }>();
  const extCablePts = new Map<number, { side: 'in' | 'out'; topY: number; midY: number; fibers: Map<number, { x: number; y: number }> }>();

  for (const cb of inCables) {
    const fMap = new Map<number, { x: number; y: number }>();
    cb.rowFibers.forEach((f, i) => {
      const fy = cb.y + 24 + i * FIBER_ROW + FIBER_ROW / 2;
      inPoints.set(`fiber:${f.id}`, { x: xCableIn + CABLE_W, y: fy });
      fMap.set(f.id, { x: xCableIn, y: fy });
    });
    extCablePts.set(cb.edge.id, { side: 'in', topY: cb.y, midY: cb.y + cb.h / 2, fibers: fMap });
  }

  for (const cb of outCables) {
    const fMap = new Map<number, { x: number; y: number }>();
    cb.rowFibers.forEach((f, i) => {
      const fy = cb.y + 24 + i * FIBER_ROW + FIBER_ROW / 2;
      inPoints.set(`fiber:${f.id}`, { x: xCableOut, y: fy });
      fMap.set(f.id, { x: xCableOut + CABLE_W, y: fy });
    });
    extCablePts.set(cb.edge.id, { side: 'out', topY: cb.y, midY: cb.y + cb.h / 2, fibers: fMap });
  }

  for (const eb of eqBlocks) {
    if (eb.eq.kind === 'OLT') {
      eb.ports.forEach((p, i) => {
        const py = eb.y + 26 + i * FIBER_ROW + FIBER_ROW / 2;
        inPoints.set(`eq:${eb.eq.id}:${p}`, { x: eb.x + eb.w, y: py });
      });
    } else if (eb.eq.kind === 'ODF') {
      eb.ports.forEach((p, i) => {
        const py = eb.y + 26 + i * FIBER_ROW + FIBER_ROW / 2;
        inPoints.set(`eq:${eb.eq.id}:${p}`, { x: eb.x, y: py });
        inPoints.set(`eq:${eb.eq.id}:${1000 + p}`, { x: eb.x + eb.w, y: py });
      });
    } else {
      inPoints.set(`eq:${eb.eq.id}:1`, { x: eb.x, y: eb.y + eb.h / 2 });
    }
  }

  const xSplStart = xMidStart + 18;
  const xSplEnd = xSplStart + SPL_W;
  for (const sb of splBlocks) {
    inPoints.set(`spl_in:${sb.spl.id}`, { x: xSplStart - 16, y: sb.y + sb.h / 2 });
    sb.rowPorts.forEach((p, i) => {
      const py = sb.y + 24 + i * FIBER_ROW + FIBER_ROW / 2;
      inPoints.set(`spl_out:${sb.spl.id}:${p}`, { x: xSplEnd, y: py });
    });
  }

  return {
    node,
    inCables,
    outCables,
    eqBlocks,
    splBlocks,
    continuityLanes,
    totalH,
    inPoints,
    outPoints: new Map(),
    extCablePts,
  };
}

export default function UnifilarModal({ ponClass, marginDb, onClose, onOpenElement }: UnifilarModalProps) {
  const [data, setData] = useState<UnifilarResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('detailed');
  const [freeMode, setFreeMode] = useState<FreeFiberMode>('compact');
  const [showGuide, setShowGuide] = useState<boolean>(true);
  const [selectedOltKey, setSelectedOltKey] = useState<string>('all');
  const [zoom, setZoom] = useState<number>(1);
  const [uiPrefs, setUiPrefs] = useState<{
    showKpis: boolean;
    showSheetBar: boolean;
    showHint: boolean;
    guideCollapsed: boolean;
    fullscreen: boolean;
  }>(() => {
    const saved = readJsonStorage<Partial<{
      showKpis: boolean;
      showSheetBar: boolean;
      showHint: boolean;
      guideCollapsed: boolean;
      fullscreen: boolean;
    }>>('fttx:unifilar-ui', {});
    return {
      showKpis: saved.showKpis !== false,
      showSheetBar: saved.showSheetBar !== false,
      showHint: saved.showHint !== false,
      guideCollapsed: !!saved.guideCollapsed,
      fullscreen: !!saved.fullscreen,
    };
  });
  const [collapsedGuideBoxes, setCollapsedGuideBoxes] = useState<Record<number, boolean>>({});
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panRef = useRef<{ startX: number; startY: number; scrollLeft: number; scrollTop: number; moved: boolean } | null>(null);
  const updateUi = useCallback((patch: Partial<typeof uiPrefs>) => {
    setUiPrefs(prev => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem('fttx:unifilar-ui', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);
  const [nodePosMap, setNodePosMap] = useState<Record<string, Record<number, { x: number; y: number }>>>(() => ({
    detailed: readJsonStorage<Record<number, { x: number; y: number }>>('fttx:unifilar-pos:detailed', {}),
    summary: readJsonStorage<Record<number, { x: number; y: number }>>('fttx:unifilar-pos:summary', {}),
    'detailed:cascade': readJsonStorage<Record<number, { x: number; y: number }>>('fttx:unifilar-pos:detailed:cascade', {}),
    'summary:cascade': readJsonStorage<Record<number, { x: number; y: number }>>('fttx:unifilar-pos:summary:cascade', {}),
  }));
  const [layoutMode, setLayoutModeState] = useState<LayoutMode>(() => {
    try {
      return localStorage.getItem('fttx:unifilar-layout') === 'cascade' ? 'cascade' : 'schematic';
    } catch {
      return 'schematic';
    }
  });
  const posKey = layoutMode === 'cascade' ? `${viewMode}:cascade` : viewMode;
  const [elemScaleMap, setElemScaleMap] = useState<Record<ViewMode, number>>(() => {
    const saved = readJsonStorage<{ elemScale?: Partial<Record<ViewMode, number>> }>('fttx:unifilar-scale', {});
    const clampS = (v: unknown) => (typeof v === 'number' && !Number.isNaN(v) ? Math.min(2, Math.max(0.4, v)) : 1);
    return {
      detailed: clampS(saved.elemScale?.detailed),
      summary: clampS(saved.elemScale?.summary),
    };
  });
  const [nodeScaleMap, setNodeScaleMap] = useState<Record<ViewMode, Record<number, number>>>(() => {
    const saved = readJsonStorage<{ nodeScale?: Partial<Record<ViewMode, Record<number, number>>> }>('fttx:unifilar-scale', {});
    return {
      detailed: saved.nodeScale?.detailed ?? {},
      summary: saved.nodeScale?.summary ?? {},
    };
  });
  const [showSheets, setShowSheets] = useState<boolean>(true);
  const [sheetWidthCm, setSheetWidthCm] = useState<number>(() => {
    const saved = readJsonStorage<{ w?: number }>('fttx:unifilar-sheets', {});
    return typeof saved.w === 'number' && saved.w >= 5 && saved.w <= 200 ? saved.w : 27.94;
  });
  const [sheetHeightCm, setSheetHeightCm] = useState<number>(() => {
    const saved = readJsonStorage<{ h?: number }>('fttx:unifilar-sheets', {});
    return typeof saved.h === 'number' && saved.h >= 5 && saved.h <= 200 ? saved.h : 21.59;
  });
  const [sheets, setSheets] = useState<PrintSheet[]>(() => {
    const saved = readJsonStorage<{ sheets?: PrintSheet[] }>('fttx:unifilar-sheets', {});
    return Array.isArray(saved.sheets) && saved.sheets.length > 0 ? saved.sheets : [{ id: 1, x: 16, y: 16 }];
  });
  type ActiveDrag =
    | { kind: 'node' | 'sheet'; id: number; dx: number; dy: number; startX: number; startY: number; moved: boolean }
    | { kind: 'resize'; id: number; baseW: number; baseH: number; origScale: number; layoutBase: number; startX: number; startY: number; moved: boolean };
  const [dragItem, setDragItem] = useState<ActiveDrag | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const printPagesRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(0);
  const nextSheetIdRef = useRef<number>(Math.max(1, ...sheets.map(s => s.id)) + 1);
  const dragItemRef = useRef<ActiveDrag | null>(null);
  dragItemRef.current = dragItem;
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  const elemScaleRef = useRef(elemScaleMap);
  elemScaleRef.current = elemScaleMap;
  const nodeScaleRef = useRef(nodeScaleMap);
  nodeScaleRef.current = nodeScaleMap;

  const sheetPxW = Math.max(120, Math.round(sheetWidthCm * PX_PER_CM));
  const sheetPxH = Math.max(120, Math.round(sheetHeightCm * PX_PER_CM));

  const persistSheets = useCallback((w: number, h: number, list: PrintSheet[]) => {
    try {
      localStorage.setItem('fttx:unifilar-sheets', JSON.stringify({ w, h, sheets: list }));
    } catch {}
  }, []);

  const persistNodePos = useCallback((key: string, map: Record<number, { x: number; y: number }>) => {
    try {
      localStorage.setItem(`fttx:unifilar-pos:${key}`, JSON.stringify(map));
    } catch {}
  }, []);

  const persistScale = useCallback(
    (eMap: Record<ViewMode, number>, nMap: Record<ViewMode, Record<number, number>>) => {
      try {
        localStorage.setItem('fttx:unifilar-scale', JSON.stringify({ elemScale: eMap, nodeScale: nMap }));
      } catch {}
    },
    [],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.unifilar(ponClass, marginDb);
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [ponClass, marginDb]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const inEditable = !!target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (inEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom(z => Math.min(2.0, Number((z + 0.15).toFixed(2))));
      } else if (e.key === '-') {
        e.preventDefault();
        setZoom(z => Math.max(0.25, Number((z - 0.15).toFixed(2))));
      } else if (e.key === '0') {
        e.preventDefault();
        const w = scrollRef.current?.clientWidth || 1100;
        const vb = svgRef.current?.getAttribute('viewBox')?.split(' ');
        const svgW = vb ? Number(vb[2]) : 0;
        if (svgW > 0) setZoom(Math.max(0.25, Math.min(1, Number(((w - 16) / svgW).toFixed(2)))));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeOlt = useMemo(
    () => data?.oltPorts.find(p => p.key === selectedOltKey) ?? null,
    [data, selectedOltKey],
  );
  const litNodes = useMemo(
    () => (activeOlt ? new Set(activeOlt.litElementIds) : null),
    [activeOlt],
  );
  const litCables = useMemo(
    () => (activeOlt ? new Set(activeOlt.litCableIds) : null),
    [activeOlt],
  );
  const litFibers = useMemo(
    () => (activeOlt ? new Set(activeOlt.litFiberIds) : null),
    [activeOlt],
  );
  const litConnections = useMemo(
    () => (activeOlt ? new Set(activeOlt.litConnectionIds) : null),
    [activeOlt],
  );

  // Vista Resumen (tarjetas compactas)
  const summaryGraph = useMemo(() => {
    if (!data || viewMode !== 'summary') return null;
    const baseScale = elemScaleMap.summary;
    const cascade = layoutMode === 'cascade';
    // En cascada cada caja se reduce automáticamente si no cabe en el área útil de la hoja
    const layoutScaleOf = (n: UnifilarNode) => {
      if (!cascade) return baseScale;
      const fit = Math.min(
        1,
        (sheetPxW - 2 * CASCADE_MARGIN) / (SUM_NODE_W * baseScale),
        (sheetPxH - 2 * CASCADE_MARGIN) / (estimateSummaryHeight(n) * baseScale),
      );
      return baseScale * fit;
    };
    const { posMap } = cascade
      ? layoutCascade(
          data.nodes,
          data.edges,
          n => {
            const s = layoutScaleOf(n);
            return { w: SUM_NODE_W * s, h: estimateSummaryHeight(n) * s };
          },
          { sheetW: sheetPxW, sheetH: sheetPxH, colGap: SUM_CASCADE_COL_GAP, rowGap: SUM_CASCADE_ROW_GAP },
        )
      : layoutNodes(
          data.nodes,
          SUM_NODE_W * baseScale,
          Math.max(96, Math.round(SUM_COL_GAP * baseScale)),
          Math.max(18, Math.round(SUM_ROW_GAP * baseScale)),
          n => estimateSummaryHeight(n) * baseScale,
        );
    const overrides = nodePosMap[posKey] ?? {};
    const nodeMults = nodeScaleMap.summary;
    const scaledPosMap = new Map<
      number,
      { node: UnifilarNode; x: number; y: number; baseW: number; baseH: number; scale: number; w: number; h: number }
    >();
    for (const [id, p] of posMap) {
      const ov = overrides[id];
      const baseH = estimateSummaryHeight(p.node);
      const scale = Math.min(MAX_NODE_SCALE, Math.max(MIN_NODE_SCALE, Number((layoutScaleOf(p.node) * (nodeMults[id] ?? 1)).toFixed(3))));
      scaledPosMap.set(id, {
        node: p.node,
        x: ov ? ov.x : p.x,
        y: ov ? ov.y : p.y,
        baseW: SUM_NODE_W,
        baseH,
        scale,
        w: SUM_NODE_W * scale,
        h: baseH * scale,
      });
    }
    const positionedNodes = [...scaledPosMap.values()];
    const maxNodeX = positionedNodes.reduce((m, p) => Math.max(m, p.x + p.w), 640);
    const maxNodeY = positionedNodes.reduce((m, p) => Math.max(m, p.y + p.h), 320);
    const maxSheetX = showSheets ? sheets.reduce((m, s) => Math.max(m, s.x + sheetPxW), 0) : 0;
    const maxSheetY = showSheets ? sheets.reduce((m, s) => Math.max(m, s.y + sheetPxH), 0) : 0;
    const width = Math.max(820, maxNodeX + PAD_X, maxSheetX + PAD_X);
    const height = Math.max(400, maxNodeY + PAD_Y, maxSheetY + PAD_Y);

    const usedMidpoints: { x: number; y: number }[] = [];
    const edgePortCount = new Map<string, number>();
    const edgePortTotal = new Map<string, number>();
    for (const e of data.edges) {
      edgePortTotal.set(`out:${e.fromElementId}`, (edgePortTotal.get(`out:${e.fromElementId}`) || 0) + 1);
      edgePortTotal.set(`in:${e.toElementId}`, (edgePortTotal.get(`in:${e.toElementId}`) || 0) + 1);
    }

    const sortedEdges = [...data.edges].sort((a, b) => ((scaledPosMap.get(a.toElementId)?.y ?? 0) - (scaledPosMap.get(b.toElementId)?.y ?? 0)) || a.id - b.id);
    const positionedEdges = sortedEdges.map(e => {
      const from = scaledPosMap.get(e.fromElementId);
      const to = scaledPosMap.get(e.toElementId);
      if (!from || !to) return null;

      const fk = `out:${e.fromElementId}`;
      const tk = `in:${e.toElementId}`;
      const fi = edgePortCount.get(fk) || 0;
      const ti = edgePortCount.get(tk) || 0;
      edgePortCount.set(fk, fi + 1);
      edgePortCount.set(tk, ti + 1);
      const ft = edgePortTotal.get(fk) || 1;
      const tt = edgePortTotal.get(tk) || 1;
      const yOffsetFrom = ((fi + 1) / (ft + 1) - 0.5) * Math.min(44, from.h * 0.5);
      const yOffsetTo = ((ti + 1) / (tt + 1) - 0.5) * Math.min(44, to.h * 0.5);

      let d: string;
      let labelX: number;
      let labelY: number;

      const vertDown = cascade && to.y >= from.y + from.h - 1;
      const vertUp = cascade && !vertDown && from.y >= to.y + to.h - 1;
      if (vertDown || vertUp) {
        const up = vertDown ? from : to;
        const dn = vertDown ? to : from;
        const offUp = vertDown ? ((fi + 1) / (ft + 1) - 0.5) : ((ti + 1) / (tt + 1) - 0.5);
        const offDn = vertDown ? ((ti + 1) / (tt + 1) - 0.5) : ((fi + 1) / (ft + 1) - 0.5);
        const x1 = up.x + up.w / 2 + offUp * Math.min(140, up.w * 0.6);
        const y1 = up.y + up.h;
        const x2 = dn.x + dn.w / 2 + offDn * Math.min(140, dn.w * 0.6);
        const y2 = dn.y;
        const cy = Math.max(28, (y2 - y1) * 0.5);
        d = `M${x1},${y1} C${x1},${y1 + cy} ${x2},${y2 - cy} ${x2},${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = (y1 + y2) / 2;
      } else if (from.x < to.x) {
        const x1 = from.x + from.w;
        const y1 = from.y + from.h / 2 + yOffsetFrom;
        const x2 = to.x;
        const y2 = to.y + to.h / 2 + yOffsetTo;
        const cx = Math.max(46, (x2 - x1) * 0.48);
        d = `M${x1},${y1} C${x1 + cx},${y1} ${x2 - cx},${y2} ${x2},${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = (y1 + y2) / 2;
      } else if (from.x > to.x) {
        const x1 = from.x;
        const y1 = from.y + from.h / 2 + yOffsetFrom;
        const x2 = to.x + to.w;
        const y2 = to.y + to.h / 2 + yOffsetTo;
        const arc = Math.min(y1, y2) - 56;
        d = `M${x1},${y1} C${x1 - 50},${arc} ${x2 + 50},${arc} ${x2},${y2}`;
        labelX = (x1 + x2) / 2;
        labelY = arc + 14;
      } else {
        const x1 = from.x + from.w;
        const y1 = from.y + from.h / 2 + yOffsetFrom;
        const x2 = to.x + to.w;
        const y2 = to.y + to.h / 2 + yOffsetTo;
        const loopX = x1 + 64;
        d = `M${x1},${y1} C${loopX},${y1} ${loopX},${y2} ${x2},${y2}`;
        labelX = loopX - 10;
        labelY = (y1 + y2) / 2;
      }

      while (usedMidpoints.some(m => Math.abs(m.x - labelX) < 120 && Math.abs(m.y - labelY) < 28)) {
        labelY += 30;
      }
      usedMidpoints.push({ x: labelX, y: labelY });

      const labelScale = Math.max(0.6, Math.min(1.15, (from.scale + to.scale) / 2));
      return {
        edge: e,
        d,
        labelX,
        labelY,
        labelScale,
        stroke: edgeColor(e),
        strokeWidth: e.fiberCount >= 48 ? 3.5 : e.fiberCount >= 4 ? 2.5 : 1.75,
      };
    }).filter((x): x is NonNullable<typeof x> => !!x);

    return { nodes: positionedNodes, edges: positionedEdges, width, height };
  }, [data, viewMode, layoutMode, posKey, nodePosMap, elemScaleMap.summary, nodeScaleMap.summary, showSheets, sheets, sheetPxW, sheetPxH]);

  // Vista Detallada (todos los splitters, hilos TIA-598, fusiones y continuidad)
  const detailedGraph = useMemo(() => {
    if (!data || viewMode !== 'detailed') return null;
    const nodeById = new Map(data.nodes.map(n => [n.id, n]));
    const planMap = new Map<number, NodeInternalPlan>();
    for (const n of data.nodes) {
      planMap.set(n.id, buildNodeInternalPlan(n, nodeById, data.edges, freeMode));
    }
    const baseScale = elemScaleMap.detailed;
    const cascade = layoutMode === 'cascade';
    // Espacio a la izquierda/derecha para los buses de hilos entre filas
    const routeRoom = cascade ? 40 : 0;
    const layoutScaleOf = (n: UnifilarNode) => {
      if (!cascade) return baseScale;
      const fit = Math.min(
        1,
        (sheetPxW - 2 * CASCADE_MARGIN - routeRoom) / (DET_NODE_W * baseScale),
        (sheetPxH - 2 * CASCADE_MARGIN) / (planMap.get(n.id)!.totalH * baseScale),
      );
      return baseScale * fit;
    };
    const { posMap } = cascade
      ? layoutCascade(
          data.nodes,
          data.edges,
          n => {
            const s = layoutScaleOf(n);
            return { w: DET_NODE_W * s, h: planMap.get(n.id)!.totalH * s };
          },
          { sheetW: sheetPxW, sheetH: sheetPxH, colGap: DET_CASCADE_COL_GAP, rowGap: DET_CASCADE_ROW_GAP },
        )
      : layoutNodes(
          data.nodes,
          DET_NODE_W * baseScale,
          Math.max(110, Math.round(DET_COL_GAP * baseScale)),
          Math.max(20, Math.round(DET_ROW_GAP * baseScale)),
          n => planMap.get(n.id)!.totalH * baseScale,
        );

    const overrides = nodePosMap[posKey] ?? {};
    const nodeMults = nodeScaleMap.detailed;
    const scaledPosMap = new Map<
      number,
      {
        node: UnifilarNode;
        x: number;
        y: number;
        baseW: number;
        baseH: number;
        scale: number;
        w: number;
        h: number;
        plan: NodeInternalPlan;
      }
    >();
    for (const [id, p] of posMap) {
      const ov = overrides[id];
      const plan = planMap.get(id)!;
      const scale = Math.min(MAX_NODE_SCALE, Math.max(MIN_NODE_SCALE, Number((layoutScaleOf(p.node) * (nodeMults[id] ?? 1)).toFixed(3))));
      scaledPosMap.set(id, {
        node: p.node,
        x: ov ? ov.x : p.x,
        y: ov ? ov.y : p.y,
        baseW: DET_NODE_W,
        baseH: plan.totalH,
        scale,
        w: DET_NODE_W * scale,
        h: plan.totalH * scale,
        plan,
      });
    }

    const positionedNodes = [...scaledPosMap.values()];

    const maxNodeX = positionedNodes.reduce((m, p) => Math.max(m, p.x + p.w), 680);
    const maxNodeY = positionedNodes.reduce((m, p) => Math.max(m, p.y + p.h), 360);
    const maxSheetX = showSheets ? sheets.reduce((m, s) => Math.max(m, s.x + sheetPxW), 0) : 0;
    const maxSheetY = showSheets ? sheets.reduce((m, s) => Math.max(m, s.y + sheetPxH), 0) : 0;
    const width = Math.max(960, maxNodeX + PAD_X, maxSheetX + PAD_X);
    const legendHeight = 48;
    const contentBottom = Math.max(maxNodeY, maxSheetY);
    const height = Math.max(420, contentBottom + 16 + legendHeight);

    // Índice de cada cable entrante por caja hija (para apilar buses/etiquetas en cascada)
    const cascadeInIdx = new Map<number, number>();
    if (cascade) {
      const count = new Map<number, number>();
      for (const e of data.edges) {
        const sideA = planMap.get(e.fromElementId)?.extCablePts.get(e.id)?.side;
        const childId = sideA === 'out' ? e.toElementId : e.fromElementId;
        const c = count.get(childId) || 0;
        count.set(childId, c + 1);
        cascadeInIdx.set(e.id, c);
      }
    }

    return {
      nodes: positionedNodes,
      posMap: scaledPosMap,
      planMap,
      width,
      height,
      legendY: height - legendHeight + 4,
      cascade,
      cascadeInIdx,
    };
  }, [data, viewMode, freeMode, layoutMode, posKey, nodePosMap, elemScaleMap.detailed, nodeScaleMap.detailed, showSheets, sheets, sheetPxW, sheetPxH]);

  const resizeSheets = useCallback((rawW: number, rawH: number) => {
    const nw = Math.min(200, Math.max(5, Number((Number(rawW) || 27.94).toFixed(2))));
    const nh = Math.min(200, Math.max(5, Number((Number(rawH) || 21.59).toFixed(2))));
    const oldPxW = sheetPxW;
    const oldPxH = sheetPxH;
    const newPxW = Math.max(120, Math.round(nw * PX_PER_CM));
    const newPxH = Math.max(120, Math.round(nh * PX_PER_CM));
    setSheetWidthCm(nw);
    setSheetHeightCm(nh);
    setSheets(prev => {
      const next = prev.map(s => {
        const colIdx = Math.round((s.x - 16) / oldPxW);
        const rowIdx = Math.round((s.y - 16) / oldPxH);
        const alignedX = Math.abs((s.x - 16) - colIdx * oldPxW) <= 24;
        const alignedY = Math.abs((s.y - 16) - rowIdx * oldPxH) <= 24;
        return {
          ...s,
          x: alignedX ? Math.max(8, 16 + colIdx * newPxW) : Math.max(8, s.x),
          y: alignedY ? Math.max(8, 16 + rowIdx * newPxH) : Math.max(8, s.y),
        };
      });
      persistSheets(nw, nh, next);
      return next;
    });
  }, [sheetPxW, sheetPxH, persistSheets]);

  const addSheetRight = () => {
    setShowSheets(true);
    setSheets(prev => {
      const maxY = prev.length ? Math.max(...prev.map(s => s.y)) : 16;
      const rowSheets = prev.filter(s => Math.abs(s.y - maxY) <= 40);
      const ref = rowSheets.length
        ? rowSheets.reduce((a, b) => (b.x > a.x ? b : a), rowSheets[0])
        : { x: 16 - sheetPxW, y: 16 };
      const next = [...prev, { id: nextSheetIdRef.current++, x: ref.x + sheetPxW, y: ref.y }];
      persistSheets(sheetWidthCm, sheetHeightCm, next);
      return next;
    });
  };

  const addSheetDown = () => {
    setShowSheets(true);
    setSheets(prev => {
      const minX = prev.length ? Math.min(...prev.map(s => s.x)) : 16;
      const maxBottom = prev.length ? Math.max(...prev.map(s => s.y + sheetPxH)) : 16;
      const next = [...prev, { id: nextSheetIdRef.current++, x: minX, y: maxBottom }];
      persistSheets(sheetWidthCm, sheetHeightCm, next);
      return next;
    });
  };

  const buildSheetGrid = (cols: number, rows: number) => {
    const list: PrintSheet[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        list.push({ id: nextSheetIdRef.current++, x: SHEET_ORIGIN + c * sheetPxW, y: SHEET_ORIGIN + r * sheetPxH });
      }
    }
    return list;
  };

  const autoCoverSheets = () => {
    const activeNodes = viewMode === 'detailed' ? detailedGraph?.nodes : summaryGraph?.nodes;
    if (!activeNodes?.length) return;
    const { cols, rows } = sheetGridFor(activeNodes, sheetPxW, sheetPxH);
    const list = buildSheetGrid(cols, rows);
    setShowSheets(true);
    setSheets(list);
    persistSheets(sheetWidthCm, sheetHeightCm, list);
  };

  // En cascada las hojas se paginan solas hacia abajo según lo que ocupe el diagrama
  const cascadeGridKey = useMemo(() => {
    if (layoutMode !== 'cascade') return null;
    const activeNodes = viewMode === 'detailed' ? detailedGraph?.nodes : summaryGraph?.nodes;
    if (!activeNodes?.length) return null;
    const { cols, rows } = sheetGridFor(activeNodes, sheetPxW, sheetPxH);
    return `${viewMode}:${cols}x${rows}@${sheetPxW}x${sheetPxH}`;
  }, [layoutMode, viewMode, detailedGraph, summaryGraph, sheetPxW, sheetPxH]);

  useEffect(() => {
    if (!cascadeGridKey) return;
    const m = /:(\d+)x(\d+)@/.exec(cascadeGridKey);
    if (!m) return;
    const cols = Number(m[1]);
    const rows = Number(m[2]);
    const cur = sheetsRef.current;
    const matches =
      cur.length === cols * rows &&
      cur.every(s => {
        const c = (s.x - SHEET_ORIGIN) / sheetPxW;
        const r = (s.y - SHEET_ORIGIN) / sheetPxH;
        return Number.isInteger(c) && Number.isInteger(r) && c < cols && r < rows;
      });
    if (matches) return;
    const list = buildSheetGrid(cols, rows);
    setShowSheets(true);
    setSheets(list);
    persistSheets(sheetWidthCm, sheetHeightCm, list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cascadeGridKey]);

  const setLayoutMode = (mode: LayoutMode) => {
    setLayoutModeState(mode);
    try {
      localStorage.setItem('fttx:unifilar-layout', mode);
    } catch {}
  };

  const removeSheet = (targetId?: number) => {
    setSheets(prev => {
      if (prev.length <= 1) return prev;
      const next = targetId != null ? prev.filter(s => s.id !== targetId) : prev.slice(0, -1);
      persistSheets(sheetWidthCm, sheetHeightCm, next);
      return next;
    });
  };

  const setGlobalElemScale = (nextVal: number) => {
    const clamped = Math.min(2.0, Math.max(0.4, Number(nextVal.toFixed(2))));
    const nextElem = { ...elemScaleRef.current, [viewMode]: clamped };
    setElemScaleMap(nextElem);
    persistScale(nextElem, nodeScaleRef.current);
  };

  const resetNodeScale = (nodeId: number) => {
    const curModeMap = { ...nodeScaleRef.current[viewMode] };
    delete curModeMap[nodeId];
    const nextNode = { ...nodeScaleRef.current, [viewMode]: curModeMap };
    setNodeScaleMap(nextNode);
    persistScale(elemScaleRef.current, nextNode);
  };

  const resetAllScales = () => {
    const nextElem = { ...elemScaleRef.current, [viewMode]: 1 };
    const nextNode = { ...nodeScaleRef.current, [viewMode]: {} };
    setElemScaleMap(nextElem);
    setNodeScaleMap(nextNode);
    persistScale(nextElem, nextNode);
  };

  const resetNodePositions = () => {
    setNodePosMap(prev => {
      const next = { ...prev, [posKey]: {} };
      persistNodePos(posKey, {});
      return next;
    });
    resetAllScales();
  };

  const toSvgClient = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    return ctm ? pt.matrixTransform(ctm.inverse()) : { x: clientX, y: clientY };
  }, []);

  const startDrag = (ev: React.MouseEvent, kind: 'node' | 'sheet', id: number, x: number, y: number) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const p = toSvgClient(ev.clientX, ev.clientY);
    const next: ActiveDrag = { kind, id, dx: p.x - x, dy: p.y - y, startX: p.x, startY: p.y, moved: false };
    dragItemRef.current = next;
    setDragItem(next);
  };

  const startResize = (ev: React.MouseEvent, id: number, baseW: number, baseH: number, origScale: number) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    const p = toSvgClient(ev.clientX, ev.clientY);
    const mult = nodeScaleRef.current[viewMode]?.[id] ?? 1;
    const layoutBase = origScale / (mult || 1);
    const next: ActiveDrag = { kind: 'resize', id, baseW, baseH, origScale, layoutBase, startX: p.x, startY: p.y, moved: false };
    dragItemRef.current = next;
    setDragItem(next);
  };

  const endDrag = useCallback(() => {
    const cur = dragItemRef.current;
    if (!cur) return;
    dragItemRef.current = null;
    setDragItem(null);
    if (cur.moved) {
      suppressClickRef.current = Date.now() + 150;
      if (cur.kind === 'node') {
        setNodePosMap(curMap => {
          persistNodePos(posKey, curMap[posKey] ?? {});
          return curMap;
        });
      } else if (cur.kind === 'sheet') {
        setSheets(curSheets => {
          persistSheets(sheetWidthCm, sheetHeightCm, curSheets);
          return curSheets;
        });
      } else {
        setNodeScaleMap(curScaleMap => {
          persistScale(elemScaleRef.current, curScaleMap);
          return curScaleMap;
        });
      }
    }
  }, [posKey, sheetWidthCm, sheetHeightCm, persistNodePos, persistSheets, persistScale]);

  const isDragging = !!dragItem;
  useEffect(() => {
    if (!isDragging) return;
    const onWinMove = (ev: MouseEvent) => {
      const cur = dragItemRef.current;
      if (!cur || !svgRef.current) return;
      const p = toSvgClient(ev.clientX, ev.clientY);
      if (!cur.moved) {
        if (Math.hypot(p.x - cur.startX, p.y - cur.startY) <= 4) return;
        cur.moved = true;
        setDragItem({ ...cur });
      }
      if (cur.kind === 'resize') {
        const dx = p.x - cur.startX;
        const dy = p.y - cur.startY;
        const denom = cur.baseW * cur.baseW + cur.baseH * cur.baseH;
        const rawScale = cur.origScale + (dx * cur.baseW + dy * cur.baseH) / denom;
        const eff = Math.min(MAX_NODE_SCALE, Math.max(MIN_NODE_SCALE, rawScale));
        const base = cur.layoutBase || 1;
        const rel = Number((eff / base).toFixed(3));
        setNodeScaleMap(prev => ({
          ...prev,
          [viewMode]: { ...prev[viewMode], [cur.id]: rel },
        }));
        return;
      }
      let nx = Math.max(8, Math.round(p.x - cur.dx));
      let ny = Math.max(8, Math.round(p.y - cur.dy));
      if (cur.kind === 'node') {
        setNodePosMap(prev => ({
          ...prev,
          [posKey]: { ...(prev[posKey] ?? {}), [cur.id]: { x: nx, y: ny } },
        }));
      } else {
        const others = sheetsRef.current.filter(s => s.id !== cur.id);
        const candX = [16, ...others.flatMap(o => [o.x, o.x + sheetPxW, o.x - sheetPxW])];
        const candY = [16, ...others.flatMap(o => [o.y, o.y + sheetPxH, o.y - sheetPxH])];
        for (const cx of candX) if (Math.abs(nx - cx) <= 18) { nx = Math.max(8, cx); break; }
        for (const cy of candY) if (Math.abs(ny - cy) <= 18) { ny = Math.max(8, cy); break; }
        setSheets(prev => prev.map(s => (s.id === cur.id ? { ...s, x: nx, y: ny } : s)));
      }
    };
    const onWinUp = () => endDrag();
    window.addEventListener('mousemove', onWinMove);
    window.addEventListener('mouseup', onWinUp);
    return () => {
      window.removeEventListener('mousemove', onWinMove);
      window.removeEventListener('mouseup', onWinUp);
    };
  }, [isDragging, viewMode, posKey, sheetPxW, sheetPxH, toSvgClient, endDrag]);

  const preparePrintPages = useCallback(() => {
    let styleEl = document.getElementById('unifilar-dynamic-page-style') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'unifilar-dynamic-page-style';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `@media print { @page { size: ${sheetWidthCm}cm ${sheetHeightCm}cm; margin: 0.5cm; } }`;

    const wrap = printPagesRef.current;
    const svg = svgRef.current;
    const modalEl = modalRef.current;
    if (!wrap || !svg || !showSheets || !sheets.length) {
      modalEl?.classList.remove('has-print-pages');
      if (wrap) wrap.innerHTML = '';
      return;
    }

    modalEl?.classList.add('has-print-pages');
    wrap.innerHTML = '';
    const sorted = [...sheets].sort((a, b) => {
      const ra = Math.round(a.y / Math.max(80, sheetPxH * 0.5));
      const rb = Math.round(b.y / Math.max(80, sheetPxH * 0.5));
      return ra !== rb ? ra - rb : a.x - b.x;
    });
    const dateStr = new Date().toLocaleDateString();
    sorted.forEach((s, idx) => {
      const sec = document.createElement('section');
      sec.className = 'unifilar-print-page';
      const head = document.createElement('div');
      head.className = 'unifilar-print-page-head';
      head.innerHTML =
        `<span><b>Plano Unifilar FTTx</b> · Hoja ${idx + 1} de ${sorted.length} (${sheetWidthCm} × ${sheetHeightCm} cm) · ${data?.summary.ponClass ?? ''}</span>` +
        `<span>${dateStr}</span>`;
      sec.appendChild(head);

      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.removeAttribute('id');
      clone.removeAttribute('style');
      clone.setAttribute('class', 'unifilar-print-page-svg');
      clone.setAttribute('viewBox', `${s.x} ${s.y} ${sheetPxW} ${sheetPxH}`);
      clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      clone.querySelectorAll('.unifilar-sheet-overlay, .unifilar-resize-handle').forEach(el => el.remove());
      const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bgRect.setAttribute('x', String(s.x));
      bgRect.setAttribute('y', String(s.y));
      bgRect.setAttribute('width', String(sheetPxW));
      bgRect.setAttribute('height', String(sheetPxH));
      bgRect.setAttribute('fill', '#ffffff');
      clone.insertBefore(bgRect, clone.firstChild);
      sec.appendChild(clone);
      wrap.appendChild(sec);
    });
  }, [sheetWidthCm, sheetHeightCm, showSheets, sheets, sheetPxW, sheetPxH, data?.summary.ponClass]);

  useEffect(() => {
    const onBeforePrint = () => preparePrintPages();
    window.addEventListener('beforeprint', onBeforePrint);
    return () => window.removeEventListener('beforeprint', onBeforePrint);
  }, [preparePrintPages]);

  const handlePrint = () => {
    preparePrintPages();
    window.print();
  };

  const exportSvg = () => {
    if (!svgRef.current) return;
    const clone = svgRef.current.cloneNode(true) as SVGSVGElement;
    clone.querySelectorAll('.unifilar-sheet-overlay, .unifilar-resize-handle').forEach(el => el.remove());
    const xml = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = viewMode === 'detailed' ? 'diagrama-unifilar-hilos-fttx.svg' : 'diagrama-unifilar-fttx.svg';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const activeSvgWidth = viewMode === 'detailed' ? detailedGraph?.width : summaryGraph?.width;
  const activeSvgHeight = viewMode === 'detailed' ? detailedGraph?.height : summaryGraph?.height;
  const presetValue = detectPreset(sheetWidthCm, sheetHeightCm);
  const curElemScale = elemScaleMap[viewMode];
  const anyTopBarVisible = uiPrefs.showKpis || uiPrefs.showSheetBar || uiPrefs.showHint;
  const collapsedCount = (!uiPrefs.showKpis ? 1 : 0) + (!uiPrefs.showSheetBar ? 1 : 0) + (!uiPrefs.showHint ? 1 : 0);

  // Zoom con Ctrl+Rueda manteniendo el foco cerca del cursor
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !activeSvgWidth) return;
    const onWheel = (ev: WheelEvent) => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      const delta = ev.deltaY < 0 ? 0.1 : -0.1;
      const rect = el.getBoundingClientRect();
      const relX = ev.clientX - rect.left;
      const relY = ev.clientY - rect.top;
      setZoom(prev => {
        const next = Math.min(2.0, Math.max(0.25, Number((prev + delta).toFixed(2))));
        if (next !== prev) {
          const factor = next / prev;
          requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, (el.scrollLeft + relX) * factor - relX);
            el.scrollTop = Math.max(0, (el.scrollTop + relY) * factor - relY);
          });
        }
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [activeSvgWidth]);

  // Paneo arrastrando el fondo vacío del SVG (o con botón central)
  useEffect(() => {
    if (!isPanning) return;
    const onWinMove = (ev: MouseEvent) => {
      const p = panRef.current;
      const el = scrollRef.current;
      if (!p || !el) return;
      const dx = ev.clientX - p.startX;
      const dy = ev.clientY - p.startY;
      if (!p.moved && Math.hypot(dx, dy) > 3) p.moved = true;
      el.scrollLeft = p.scrollLeft - dx;
      el.scrollTop = p.scrollTop - dy;
    };
    const onWinUp = () => {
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
    const el = scrollRef.current;
    if (!el) return;
    if (ev.button === 1) {
      ev.preventDefault();
      panRef.current = { startX: ev.clientX, startY: ev.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, moved: false };
      setIsPanning(true);
      return;
    }
    if (ev.button !== 0) return;
    const target = ev.target as Element | null;
    if (target?.closest('[data-unifilar-node], [data-print-sheet-tab], [data-unifilar-resize], [data-unifilar-scale-badge], button, a, input, select')) {
      return;
    }
    panRef.current = { startX: ev.clientX, startY: ev.clientY, scrollLeft: el.scrollLeft, scrollTop: el.scrollTop, moved: false };
    setIsPanning(true);
  };

  return (
    <div className={`modal-backdrop unifilar-backdrop ${uiPrefs.fullscreen ? 'is-fullscreen' : ''}`} onClick={onClose}>
      <div ref={modalRef} className={`modal unifilar-modal ${uiPrefs.fullscreen ? 'is-fullscreen' : ''}`} onClick={e => e.stopPropagation()}>
        <header className="unifilar-no-print">
          <div className="row" style={{ marginTop: 0, alignItems: 'center', gap: 10 }}>
            <IconUnifilar />
            <h3>Diagrama Unifilar de Red</h3>
            {data && (
              <span className="unifilar-sub">
                {data.summary.ponClass} · Presupuesto {data.summary.availableBudgetDb} dB
              </span>
            )}
          </div>
          <div className="unifilar-controls">
            <div className="unifilar-seg" role="group" aria-label="Modo de vista unifilar">
              <button
                id="uni-view-detailed"
                type="button"
                className={viewMode === 'detailed' ? 'active' : ''}
                onClick={() => setViewMode('detailed')}
              >
                Detallado (Hilos)
              </button>
              <button
                id="uni-view-summary"
                type="button"
                className={viewMode === 'summary' ? 'active' : ''}
                onClick={() => setViewMode('summary')}
              >
                Resumen (Cajas)
              </button>
            </div>

            <div className="unifilar-seg" role="group" aria-label="Distribución del diagrama">
              <button
                id="uni-layout-schematic"
                type="button"
                title="Esquema: columnas de izquierda a derecha"
                className={layoutMode === 'schematic' ? 'active' : ''}
                onClick={() => setLayoutMode('schematic')}
              >
                ⇢ Esquema
              </button>
              <button
                id="uni-layout-cascade"
                type="button"
                title="Cascada: árbol de arriba hacia abajo ajustado al ancho de la hoja, paginado automáticamente"
                className={layoutMode === 'cascade' ? 'active' : ''}
                onClick={() => setLayoutMode('cascade')}
              >
                ⇣ Cascada
              </button>
            </div>

            {viewMode === 'detailed' && (
              <label className="unifilar-olt-select">
                <span>Hilos libres:</span>
                <select
                  id="uni-free-mode"
                  value={freeMode}
                  onChange={e => setFreeMode(e.target.value as FreeFiberMode)}
                >
                  <option value="compact">En cuadros TIA-598</option>
                  <option value="expand">Todos en filas</option>
                  <option value="usedOnly">Solo activos</option>
                </select>
              </label>
            )}

            {data && (
              <label className="unifilar-olt-select">
                <span>Iluminar PON:</span>
                <select
                  id="uni-olt-filter"
                  value={selectedOltKey}
                  onChange={e => setSelectedOltKey(e.target.value)}
                >
                  <option value="all">Toda la red ({data.oltPorts.length} puertos)</option>
                  {data.oltPorts.map(p => (
                    <option key={p.key} value={p.key}>
                      {p.elementName} · {p.oltName} PON {p.port} (+{p.launchDbm} dBm)
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="unifilar-zoom-grp">
              <button type="button" id="uni-zoom-out" title="Alejar unifilar (-)" onClick={() => setZoom(z => Math.max(0.25, Number((z - 0.15).toFixed(2))))}>−</button>
              <button type="button" id="uni-zoom-fit" title="Restablecer zoom (100%)" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
              <button type="button" id="uni-zoom-in" title="Acercar unifilar (+)" onClick={() => setZoom(z => Math.min(2.0, Number((z + 0.15).toFixed(2))))}>+</button>
              <button
                type="button"
                id="uni-zoom-autofit"
                title="Ajustar diagrama completo al ancho disponible (0)"
                onClick={() => {
                  const w = scrollRef.current?.clientWidth || 1100;
                  if (activeSvgWidth) setZoom(Math.max(0.25, Math.min(1, Number(((w - 16) / activeSvgWidth).toFixed(2)))));
                }}
              >
                Ajustar
              </button>
            </div>

            {viewMode === 'detailed' && (
              <button
                type="button"
                id="uni-toggle-guide"
                className={showGuide ? 'flash-on' : ''}
                title="Mostrar u ocultar tabla imprimible de fusiones y continuidad"
                onClick={() => setShowGuide(g => !g)}
              >
                📋 Guía
              </button>
            )}

            <button
              type="button"
              id="uni-fullscreen"
              className={`modal-head-btn ${uiPrefs.fullscreen ? 'active' : ''}`}
              title={uiPrefs.fullscreen ? 'Restaurar tamaño de ventana' : 'Pantalla completa'}
              aria-label={uiPrefs.fullscreen ? 'Restaurar tamaño de ventana' : 'Pantalla completa'}
              onClick={() => updateUi({ fullscreen: !uiPrefs.fullscreen })}
            >
              {uiPrefs.fullscreen ? <IconRestore /> : <IconMaximize />}
            </button>

            <button type="button" title="Actualizar diagrama unifilar" onClick={() => void load()}>
              <IconRefresh />
            </button>
            <button type="button" id="uni-print" title="Imprimir o guardar PDF por hojas configuradas" onClick={handlePrint}>
              🖨 Imprimir / PDF
            </button>
            <button type="button" id="uni-export-svg" disabled={!activeSvgWidth} onClick={exportSvg}>
              Descargar SVG
            </button>
            <button type="button" id="uni-close" onClick={onClose}>Cerrar</button>
          </div>
        </header>

        {/* Encabezado exclusivo de impresión para cuadrilla técnica */}
        {data && (
          <div className="unifilar-print-header">
            <div>
              <h2>Plano Unifilar y Guía de Empalmes FTTx</h2>
              <p>
                Clase PON: <b>{data.summary.ponClass}</b> · Presupuesto máximo: <b>{data.summary.availableBudgetDb} dB</b> ·{' '}
                {data.summary.elements} nodos · {data.summary.cables} cables ({formatLen(data.summary.totalLengthM)}) ·{' '}
                {data.summary.continuities} continuidad directa · {data.summary.splitters} splitters
              </p>
            </div>
            <div className="print-date">
              Fecha: {new Date().toLocaleDateString()}
            </div>
          </div>
        )}

        {/* Banda fija tipo acordeón para minimizar/expandir paneles sin mover la posición del botón */}
        <div className={`uni-drawer-strip unifilar-no-print ${!anyTopBarVisible ? 'is-all-collapsed' : ''}`}>
          <button
            type="button"
            id="uni-toggle-bars"
            className={`uni-drawer-main-btn ${!anyTopBarVisible ? 'is-collapsed' : ''}`}
            title={anyTopBarVisible ? 'Minimizar paneles superiores para ver más diagrama' : 'Expandir todos los paneles superiores'}
            onClick={() => updateUi({
              showKpis: !anyTopBarVisible,
              showSheetBar: !anyTopBarVisible,
              showHint: !anyTopBarVisible,
            })}
          >
            {anyTopBarVisible ? '▴ Minimizar paneles' : '▾ Expandir paneles'}
          </button>
          {anyTopBarVisible && collapsedCount > 0 && (
            <button
              type="button"
              id="uni-restore-all-bars"
              className="uni-drawer-expand-btn"
              title="Expandir todos los paneles ocultos"
              onClick={() => updateUi({ showKpis: true, showSheetBar: true, showHint: true })}
            >
              ▾ Expandir todo ({collapsedCount} {collapsedCount === 1 ? 'oculto' : 'ocultos'})
            </button>
          )}
          {anyTopBarVisible && !uiPrefs.showHint && (
            <button
              type="button"
              id="uni-restore-hint"
              className="uni-drawer-pill"
              title="Mostrar barra de ayuda"
              onClick={() => updateUi({ showHint: true })}
            >
              ▾ Mostrar ayuda
            </button>
          )}
          {!anyTopBarVisible && (
            <>
              <span id="uni-drawer-summary" className="uni-drawer-summary">
                {data
                  ? `${data.summary.elements} elem · ${data.summary.cables} cab · ${data.summary.failPaths > 0 ? `${data.summary.failPaths} alerta(s)` : `${data.summary.okPaths} OK`} · `
                  : ''}
                📄 {sheets.length} {sheets.length === 1 ? 'hoja' : 'hojas'} ({sheetWidthCm}×{sheetHeightCm} cm) · {Math.round(curElemScale * 100)}%
              </span>
              <div className="uni-drawer-quick">
                <button type="button" id="uni-restore-kpis" className="uni-drawer-pill" onClick={() => updateUi({ showKpis: true })}>+ Indicadores</button>
                <button type="button" id="uni-restore-sheets" className="uni-drawer-pill" onClick={() => updateUi({ showSheetBar: true })}>+ Hojas</button>
                <button type="button" id="uni-restore-hint" className="uni-drawer-pill" onClick={() => updateUi({ showHint: true })}>+ Ayuda</button>
              </div>
            </>
          )}
        </div>

        {data && (
          <div className={`unifilar-kpis ${!uiPrefs.showKpis ? 'uni-bar-collapsed' : ''}`}>
            <div className="uni-kpi"><span>Elementos</span><b>{data.summary.elements}</b></div>
            <div className="uni-kpi"><span>Cables</span><b>{data.summary.cables}</b></div>
            <div className="uni-kpi"><span>Longitud total</span><b>{formatLen(data.summary.totalLengthM)}</b></div>
            <div className="uni-kpi"><span>Hilos usados / luz</span><b>{data.summary.usedFibers}/{data.summary.totalFibers} · {data.summary.litFibers} luz</b></div>
            <div className="uni-kpi"><span>Splitters</span><b>{data.summary.splitters}</b></div>
            <div className="uni-kpi"><span>Continuidad directa</span><b>{data.summary.continuities}</b></div>
            <div className="uni-kpi"><span>Fus. / Con.</span><b>{data.summary.fusions} / {data.summary.connectors}</b></div>
            <div className={`uni-kpi ${data.summary.failPaths > 0 ? 'bad' : data.summary.okPaths > 0 ? 'ok' : ''}`}>
              <span>Presupuesto óptico</span>
              <b>
                {data.summary.okPaths + data.summary.failPaths === 0
                  ? 'Sin rutas OLT'
                  : data.summary.failPaths > 0
                    ? `${data.summary.failPaths} alerta(s) · ${data.summary.okPaths} OK`
                    : `${data.summary.okPaths} enlaces OK`}
              </b>
            </div>
            <button
              type="button"
              id="uni-min-kpis"
              className="uni-min-btn unifilar-no-print"
              title="Ocultar barra de indicadores"
              onClick={() => updateUi({ showKpis: false })}
            >
              ▴ Ocultar
            </button>
          </div>
        )}

        {data && anyTopBarVisible && !uiPrefs.showKpis && (
          <div id="uni-kpis-mini" className="uni-mini-row unifilar-no-print" onClick={() => updateUi({ showKpis: true })}>
            <span className="uni-mini-row-label">
              Indicadores · {data.summary.elements} elem · {data.summary.cables} cab · {data.summary.usedFibers}/{data.summary.totalFibers} hilos · {data.summary.failPaths > 0 ? `${data.summary.failPaths} alerta(s)` : `${data.summary.okPaths} enlaces OK`}
            </span>
            <button
              type="button"
              id="uni-restore-kpis"
              className="uni-expand-btn"
              onClick={e => { e.stopPropagation(); updateUi({ showKpis: true }); }}
            >
              ▾ Expandir
            </button>
          </div>
        )}

        {/* Controles de hojas de impresión punteadas (en cm, Carta por defecto) */}
        <div className={`unifilar-sheet-bar unifilar-no-print ${!uiPrefs.showSheetBar ? 'uni-bar-collapsed' : ''}`}>
          <button
            type="button"
            id="uni-toggle-sheets"
            className={showSheets ? 'active' : ''}
            title="Mostrar u ocultar recuadros punteados de hojas de impresión"
            onClick={() => setShowSheets(v => !v)}
          >
            📄 Hojas ({sheets.length})
          </button>

          <label className="sheet-field">
            <span>Formato:</span>
            <select
              id="uni-sheet-preset"
              value={presetValue}
              onChange={e => {
                const p = PAPER_PRESETS[e.target.value];
                if (p) resizeSheets(p.w, p.h);
              }}
            >
              {Object.entries(PAPER_PRESETS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
              {presetValue === 'custom' && <option value="custom">Personalizado ({sheetWidthCm} × {sheetHeightCm} cm)</option>}
            </select>
          </label>

          <label className="sheet-field">
            <span>Ancho</span>
            <input
              id="uni-sheet-w"
              type="number"
              min={5}
              max={200}
              step={0.1}
              value={sheetWidthCm}
              onChange={e => resizeSheets(Number(e.target.value), sheetHeightCm)}
            />
            <span>cm</span>
          </label>

          <label className="sheet-field">
            <span>Alto</span>
            <input
              id="uni-sheet-h"
              type="number"
              min={5}
              max={200}
              step={0.1}
              value={sheetHeightCm}
              onChange={e => resizeSheets(sheetWidthCm, Number(e.target.value))}
            />
            <span>cm</span>
          </label>

          <button
            type="button"
            id="uni-sheet-swap"
            title="Intercambiar ancho y alto de la hoja"
            onClick={() => resizeSheets(sheetHeightCm, sheetWidthCm)}
          >
            ⇄
          </button>
          <button type="button" id="uni-add-sheet-right" title="Agregar otra hoja a la derecha" onClick={addSheetRight}>
            ＋ Hoja →
          </button>
          <button type="button" id="uni-add-sheet-down" title="Agregar otra hoja debajo" onClick={addSheetDown}>
            ＋ Hoja ↓
          </button>
          <button type="button" id="uni-auto-sheets" title="Generar cuadrícula automática de hojas que cubra todo el diagrama" onClick={autoCoverSheets}>
            Auto-hojas
          </button>
          <button
            type="button"
            id="uni-remove-sheet"
            disabled={sheets.length <= 1}
            title="Quitar la última hoja"
            onClick={() => removeSheet()}
          >
            − Hoja
          </button>

          <span className="sheet-sep" />
          <div className="sheet-field">
            <span>Tamaño cajas:</span>
            <button
              type="button"
              id="uni-elem-scale-down"
              title="Reducir tamaño de las cajas (-10%)"
              onClick={() => setGlobalElemScale(curElemScale - 0.1)}
            >
              −
            </button>
            <input
              id="uni-elem-scale"
              type="range"
              min={40}
              max={200}
              step={5}
              value={Math.round(curElemScale * 100)}
              title="Ajustar tamaño global de todos los elementos"
              onChange={e => setGlobalElemScale(Number(e.target.value) / 100)}
            />
            <button
              type="button"
              id="uni-elem-scale-up"
              title="Aumentar tamaño de las cajas (+10%)"
              onClick={() => setGlobalElemScale(curElemScale + 0.1)}
            >
              +
            </button>
            <button
              type="button"
              id="uni-elem-scale-reset"
              title="Restablecer tamaño de elementos al 100%"
              onClick={resetAllScales}
            >
              {Math.round(curElemScale * 100)}%
            </button>
          </div>

          <button
            type="button"
            id="uni-reset-layout"
            title="Restablecer posiciones y tamaños automáticos de todas las cajas"
            onClick={resetNodePositions}
          >
            ↺ Auto-acomodar
          </button>

          <button
            type="button"
            id="uni-min-sheets"
            className="uni-min-btn"
            title="Ocultar barra de hojas y tamaño"
            onClick={() => updateUi({ showSheetBar: false })}
          >
            ▴ Ocultar
          </button>
        </div>

        {anyTopBarVisible && !uiPrefs.showSheetBar && (
          <div id="uni-sheets-mini" className="uni-mini-row uni-mini-row-blue unifilar-no-print" onClick={() => updateUi({ showSheetBar: true })}>
            <span id="uni-sheets-mini-text" className="uni-mini-row-label">
              📄 Hojas ({sheets.length}) · {sheetWidthCm}×{sheetHeightCm} cm · Cajas {Math.round(curElemScale * 100)}%
            </span>
            <button
              type="button"
              id="uni-restore-sheets"
              className="uni-expand-btn"
              onClick={e => { e.stopPropagation(); updateUi({ showSheetBar: true }); }}
            >
              ▾ Expandir
            </button>
          </div>
        )}

        <div className={`hint unifilar-hint-bar unifilar-no-print ${!uiPrefs.showHint ? 'uni-bar-collapsed' : ''}`}>
          <span>
            {viewMode === 'detailed'
              ? 'Arrastra cajas o pestañas de hoja, redimensiona (⤡), arrastra el fondo para mover el lienzo o usa Ctrl+Rueda para zoom · "Editar ↗" abre empalmes.'
              : 'Vista resumen por cajas · Arrastra cajas u hojas punteadas, redimensiona (⤡), arrastra el fondo o usa Ctrl+Rueda para zoom.'}
            {layoutMode === 'cascade' && ' · Cascada: las cajas se ajustan al ancho de la hoja elegida y las hojas se agregan solas hacia abajo.'}
          </span>
          <button
            type="button"
            id="uni-min-hint"
            className="uni-min-btn"
            title="Ocultar barra de ayuda"
            onClick={() => updateUi({ showHint: false })}
          >
            ✕ Ocultar
          </button>
        </div>

        <div className="diagram-wrap unifilar-canvas-wrap">
          {loading && !data && <p className="muted" style={{ padding: 16 }}>Generando diagrama unifilar…</p>}
          {error && <div className="error" onClick={() => setError(null)}>{error}</div>}
          {!loading && data && data.nodes.length === 0 && (
            <p className="muted" style={{ padding: 16 }}>
              Aún no hay elementos o cables en la red para generar el diagrama unifilar.
            </p>
          )}

          {data && data.nodes.length > 0 && activeSvgWidth && activeSvgHeight && (
            <div
              className={`unifilar-svg-scroll ${isPanning ? 'is-panning' : 'can-pan'}`}
              ref={scrollRef}
              onMouseDown={startPan}
            >
              <svg
                id="uni-svg"
                ref={svgRef}
                xmlns="http://www.w3.org/2000/svg"
                className={dragItem?.moved ? (dragItem.kind === 'resize' ? 'unifilar-resizing' : 'unifilar-dragging') : undefined}
                viewBox={`0 0 ${activeSvgWidth} ${activeSvgHeight}`}
                style={{
                  width: Math.round(activeSvgWidth * zoom),
                  height: Math.round(activeSvgHeight * zoom),
                  minWidth: Math.round(activeSvgWidth * zoom),
                  background: '#f8fafc',
                  borderRadius: 8,
                  border: '1px solid #cbd5e1',
                  display: 'block',
                  fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
                }}
              >
                <defs>
                  <pattern id="uni-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                    <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#e2e8f0" strokeWidth="0.6" />
                  </pattern>
                </defs>
                <rect width={activeSvgWidth} height={activeSvgHeight} fill="url(#uni-grid)" />

                {/* Recuadros punteados de hojas de impresión (fondo no bloqueante) */}
                {showSheets && sheets.map((s, idx) => (
                  <g key={`sheet-bg-${s.id}`} className="unifilar-sheet-overlay" data-print-sheet={s.id} pointerEvents="none">
                    <rect
                      x={s.x}
                      y={s.y}
                      width={sheetPxW}
                      height={sheetPxH}
                      rx={4}
                      fill="rgba(37, 99, 235, 0.025)"
                      stroke="#2563eb"
                      strokeWidth={2}
                      strokeDasharray="3 7"
                      strokeLinecap="round"
                    />
                    <text x={s.x + sheetPxW - 14} y={s.y + sheetPxH - 12} textAnchor="end" fontSize={12} fontWeight={700} fill="#3b82f6" opacity={0.45}>
                      Hoja {idx + 1} · {sheetWidthCm}×{sheetHeightCm} cm
                    </text>
                  </g>
                ))}

                {/* ==================== MODO DETALLADO (HILOS, CONTINUIDAD Y SPLITTERS) ==================== */}
                {viewMode === 'detailed' && detailedGraph && (
                  <>
                    {/* Cables entre nodos (haces de fibras individuales por color TIA-598) */}
                    {data.edges.map(edge => {
                      const fromPos = detailedGraph.posMap.get(edge.fromElementId);
                      const toPos = detailedGraph.posMap.get(edge.toElementId);
                      const fromPlan = detailedGraph.planMap.get(edge.fromElementId);
                      const toPlan = detailedGraph.planMap.get(edge.toElementId);
                      if (!fromPos || !toPos || !fromPlan || !toPlan) return null;
                      const epA = fromPlan.extCablePts.get(edge.id);
                      const epB = toPlan.extCablePts.get(edge.id);
                      if (!epA || !epB) return null;

                      const cableLit = !litCables || litCables.has(edge.id);
                      const isRight = epA.side === 'out';
                      const axBase = fromPos.x + (isRight ? DET_NODE_W - 12 : 12) * fromPos.scale;
                      const bxBase = toPos.x + (epB.side === 'in' ? 12 : DET_NODE_W - 12) * toPos.scale;
                      const ayMid = fromPos.y + epA.midY * fromPos.scale;
                      const byMid = toPos.y + epB.midY * toPos.scale;
                      const labelX = (axBase + bxBase) / 2;
                      const labelY = Math.min(fromPos.y + epA.topY * fromPos.scale, toPos.y + epB.topY * toPos.scale) + 12;
                      const labelScale = Math.max(0.55, Math.min(1.15, (fromPos.scale + toPos.scale) / 2));
                      const swF = Math.max(0.72, Math.min(1.2, labelScale));
                      const subLbl = `${edge.name} (${edge.usedFibers}/${edge.fiberCount} FO · ${formatLen(edge.lengthM)} · ${edge.lossDb} dB)`;
                      const pw = Math.max(150, subLbl.length * 6.2 + 16);

                      const commonFibers = edge.fibers.filter(f => epA.fibers.has(f.id) && epB.fibers.has(f.id));

                      // Cascada: padre = extremo con salida ('out'), hijo = extremo con entrada ('in')
                      const parentIsFrom = epA.side === 'out';
                      const P = parentIsFrom ? fromPos : toPos;
                      const C = parentIsFrom ? toPos : fromPos;
                      const useCascade = detailedGraph.cascade && epA.side !== epB.side && C.y >= P.y + P.h * 0.5;
                      const inIdx = detailedGraph.cascadeInIdx.get(edge.id) ?? 0;
                      const gapAvail = Math.max(24, C.y - (P.y + P.h));
                      const step = Math.max(0.8, Math.min(3.2, (Math.min(gapAvail, 110) - 44 - inIdx * 24) / Math.max(1, commonFibers.length)));
                      const cascadeD = (xp: number, yp: number, xc: number, yc: number, k: number) => {
                        const stubR = P.x + P.w + 10 + k * step;
                        const stubL = C.x - 10 - k * step;
                        const busY = Math.max(P.y + P.h + 6, C.y - 34 - inIdx * 24 - k * step);
                        return `M${xp},${yp} H${stubR} V${busY} H${stubL} V${yc} H${xc}`;
                      };
                      const lblX = useCascade ? C.x + (pw * labelScale) / 2 + 4 : labelX;
                      const lblY = useCascade ? C.y - 14 - inIdx * 24 : labelY;
                      return (
                        <g key={`det-e-${edge.id}`}>
                          {commonFibers.length > 0 ? commonFibers.map((f, k) => {
                            const pa = epA.fibers.get(f.id)!;
                            const pb = epB.fibers.get(f.id)!;
                            const x1 = fromPos.x + pa.x * fromPos.scale;
                            const y1 = fromPos.y + pa.y * fromPos.scale;
                            const x2 = toPos.x + pb.x * toPos.scale;
                            const y2 = toPos.y + pb.y * toPos.scale;
                            const dx = Math.max(42, Math.abs(x2 - x1) * 0.48);
                            const d = useCascade
                              ? (parentIsFrom ? cascadeD(x1, y1, x2, y2, k) : cascadeD(x2, y2, x1, y1, k))
                              : epA.side === epB.side
                              ? `M${x1},${y1} C${x1 + (epA.side === 'out' ? 60 : -60)},${y1} ${x2 + (epB.side === 'out' ? 60 : -60)},${y2} ${x2},${y2}`
                              : `M${x1},${y1} C${x1 + (x2 >= x1 ? dx : -dx)},${y1} ${x2 - (x2 >= x1 ? dx : -dx)},${y2} ${x2},${y2}`;
                            const fLit = !litFibers || litFibers.has(f.id);
                            const op = litFibers ? (fLit ? 1 : 0.2) : (f.used ? 0.95 : 0.45);
                            const hasStripe = ((f.number - 1) % 24) >= 12;
                            const tia = tiaColor(((f.number - 1) % edge.fibersPerTube) + 1);
                            return (
                              <g key={`strand-${f.id}`} opacity={op}>
                                {litFibers && fLit && (
                                  <path d={d} stroke="#fde047" strokeWidth={7 * swF} fill="none" strokeLinecap="round" opacity={0.85} />
                                )}
                                <path d={d} stroke="#0f172a" strokeWidth={(f.used ? 4.2 : 2.8) * swF} fill="none" strokeDasharray={f.used ? undefined : '4 3'} />
                                <path d={d} stroke={f.color} strokeWidth={(f.used ? 2.6 : 1.8) * swF} fill="none" strokeDasharray={f.used ? undefined : '4 3'} />
                                {hasStripe && (
                                  <path d={d} stroke={tia.name === 'Negro' ? '#fff200' : '#000000'} strokeWidth={1.1 * swF} strokeDasharray="5 5" fill="none" />
                                )}
                                <title>{`${edge.name} · T${f.tube} F${f.number} (${tia.label})${f.powerDbm != null ? ` · ${f.powerDbm} dBm` : ''}`}</title>
                              </g>
                            );
                          }) : (
                            <path
                              d={useCascade
                                ? (parentIsFrom ? cascadeD(axBase, ayMid, bxBase, byMid, 0) : cascadeD(bxBase, byMid, axBase, ayMid, 0))
                                : `M${axBase},${ayMid} C${(axBase + bxBase) / 2},${ayMid} ${(axBase + bxBase) / 2},${byMid} ${bxBase},${byMid}`}
                              stroke={edgeColor(edge)}
                              strokeWidth={2 * swF}
                              strokeDasharray="6 4"
                              fill="none"
                              opacity={cableLit ? 0.75 : 0.2}
                            />
                          )}

                          {/* Etiqueta del haz de cable */}
                          <g transform={`translate(${lblX}, ${lblY}) scale(${labelScale})`} opacity={cableLit ? 1 : 0.35}>
                            <rect x={-pw / 2} y={-11} width={pw} height={22} rx={5} fill="#ffffff" stroke="#94a3b8" strokeWidth={1} />
                            <text x={0} y={3.5} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#0f172a">
                              {subLbl}
                            </text>
                          </g>
                        </g>
                      );
                    })}

                    {/* Nodos con interior detallado */}
                    {detailedGraph.nodes.map(({ node, x, y, baseW: w, baseH: h, scale, plan }) => {
                      const color = TYPE_STYLE[node.type]?.color ?? '#334155';
                      const clickable = HAS_DIAGRAM.includes(node.type);
                      const isLitNode = !litNodes || litNodes.has(node.id);
                      const badgeFill = node.budgetOk === false ? '#fee2e2' : node.budgetOk === true ? '#dcfce7' : node.rxDbm != null ? '#e0f2fe' : '#f1f5f9';
                      const badgeText = node.budgetOk === false ? '#b91c1c' : node.budgetOk === true ? '#15803d' : node.rxDbm != null ? '#0369a1' : '#64748b';
                      const rxLabel = node.rxDbm != null ? `${node.rxDbm > 0 ? '+' : ''}${node.rxDbm} dBm` : 'Sin señal';
                      const badgeStr = `${rxLabel}${node.budgetOk === false ? ' · EXCEDIDO' : node.budgetOk === true ? ' · OK' : ''}`;
                      const bw = Math.max(96, badgeStr.length * 6.5 + 16);

                      const xMidStart = 12 + CABLE_W + 30;
                      const xSplStart = xMidStart + 18;
                      const xSplEnd = xSplStart + SPL_W;

                      // Lookup de coordenadas de carril de continuidad por conexión ID
                      const contLaneByConn = new Map(plan.continuityLanes.map(l => [l.conn.id, l]));

                      return (
                        <g
                          key={`det-n-${node.id}`}
                          data-unifilar-node={node.id}
                          data-node-scale={scale}
                          className="unifilar-node-draggable"
                          transform={`translate(${x}, ${y}) scale(${scale})`}
                          opacity={isLitNode ? 1 : 0.28}
                          onMouseDown={ev => startDrag(ev, 'node', node.id, x, y)}
                        >
                          {litNodes && isLitNode && (
                            <rect x={-4} y={-4} width={w + 8} height={h + 8} rx={12} fill="none" stroke="#eab308" strokeWidth={2.5} />
                          )}
                          <rect
                            x={0} y={0} width={w} height={h} rx={9}
                            fill="#ffffff"
                            stroke={node.budgetOk === false ? '#ef4444' : '#64748b'}
                            strokeWidth={node.budgetOk === false ? 2 : 1.3}
                          />
                          <rect x={0} y={0} width={7} height={h} rx={3} fill={color} />

                          {/* Barra de título arrastrable; clic (sin arrastrar) abre BoxEditor */}
                          <g
                            style={{ cursor: clickable ? 'pointer' : 'grab' }}
                            onClick={clickable ? () => { if (Date.now() < suppressClickRef.current) return; onOpenElement(node.id); } : undefined}
                          >
                            <rect x={7} y={0} width={w - 7} height={50} rx={8} fill="#f8fafc" />
                            <line x1={7} y1={50} x2={w} y2={50} stroke="#e2e8f0" strokeWidth={1} />
                            <text x={14} y={20} fontSize={12} fill="#94a3b8" pointerEvents="none">⠿</text>
                            <text x={28} y={20} fontSize={13} fontWeight={700} fill="#0f172a">
                              {node.name}
                            </text>
                            <rect x={w - 64} y={6} width={54} height={18} rx={4} fill={color} opacity={0.14} />
                            <text x={w - 37} y={18.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={color}>
                              {node.type === 'CTO' ? 'NAP' : node.type}
                            </text>
                            <rect x={16} y={26} width={bw} height={18} rx={9} fill={badgeFill} />
                            <text x={16 + bw / 2} y={38.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={badgeText}>
                              {badgeStr}
                            </text>
                            <text x={16 + bw + 10} y={38.5} fontSize={10} fill="#475569">
                              {node.fusions} fus. · {node.continuities} cont. · {node.connectors} con.
                            </text>
                            {clickable && (
                              <text
                                x={w - 10}
                                y={38.5}
                                textAnchor="end"
                                fontSize={10}
                                fontWeight={600}
                                fill="#0369a1"
                                onMouseDown={ev => ev.stopPropagation()}
                                onClick={ev => { ev.stopPropagation(); if (Date.now() < suppressClickRef.current) return; onOpenElement(node.id); }}
                              >
                                Editar ↗
                              </text>
                            )}
                            <title>{clickable ? `Arrastra para mover · Clic en Editar ↗ para abrir diagrama de ${node.name}` : `Arrastra para mover · ${node.name}`}</title>
                          </g>

                          {/* Cables entrantes (izquierda) y salientes (derecha) */}
                          {[...plan.inCables.map(c => ({ ...c, xBox: 12, side: 'in' as const })), ...plan.outCables.map(c => ({ ...c, xBox: w - 12 - CABLE_W, side: 'out' as const }))].map(cb => {
                            const perTube = cb.edge.fibersPerTube || 12;
                            return (
                              <g key={`cb-${node.id}-${cb.edge.id}`}>
                                <rect x={cb.xBox} y={cb.y} width={CABLE_W} height={cb.h} rx={5} fill="#f8fafc" stroke="#94a3b8" strokeWidth={1} />
                                <text x={cb.xBox + 7} y={cb.y + 16} fontSize={10.5} fontWeight={700} fill="#0f172a">
                                  {cb.side === 'in' ? '⇠ ' : ''}
                                  {cb.edge.name.length > 15 ? `${cb.edge.name.slice(0, 14)}…` : cb.edge.name}
                                  {cb.side === 'out' ? ' ⇢' : ''}
                                </text>
                                <text x={cb.xBox + CABLE_W - 6} y={cb.y + 16} textAnchor="end" fontSize={9.5} fill="#64748b">
                                  {cb.edge.fiberCount}FO
                                </text>
                                <line x1={cb.xBox} y1={cb.y + 22} x2={cb.xBox + CABLE_W} y2={cb.y + 22} stroke="#e2e8f0" strokeWidth={0.8} />

                                {/* Filas para hilos activos (o todos en modo expandido) */}
                                {cb.rowFibers.map((f, idx) => {
                                  const fy = cb.y + 24 + idx * FIBER_ROW + FIBER_ROW / 2;
                                  const tia = tiaColor(((f.number - 1) % perTube) + 1);
                                  const fLit = !litFibers || litFibers.has(f.id);
                                  const sqX = cb.side === 'in' ? cb.xBox + 6 : cb.xBox + CABLE_W - 21;
                                  const lblX = cb.side === 'in' ? cb.xBox + 25 : cb.xBox + 8;
                                  return (
                                    <g key={`rowf-${f.id}`} opacity={litFibers && !fLit ? 0.3 : 1}>
                                      <FiberSquare x={sqX} y={fy - 7.5} size={15} num={f.number} color={f.color} perTube={perTube} />
                                      <text x={lblX} y={fy + 3.5} fontSize={9.5} fontWeight={f.used ? 600 : 400} fill="#1e293b">
                                        T{f.tube}·F{f.number} {tia.name.slice(0, 5)}
                                        {f.powerDbm != null ? ` ${f.powerDbm}` : ''}
                                      </text>
                                      {/* Puntos externo e interno */}
                                      <circle cx={cb.xBox} cy={fy} r={2.5} fill={f.lit ? '#22c55e' : '#ffffff'} stroke="#0f172a" strokeWidth={0.9} />
                                      <circle cx={cb.xBox + CABLE_W} cy={fy} r={2.8} fill={f.used ? '#0f172a' : '#ffffff'} stroke="#0f172a" strokeWidth={0.9} />
                                      <title>{`${cb.edge.name} · Tubo ${f.tube} Hilo ${f.number} (${tia.label})${f.powerDbm != null ? ` · ${f.powerDbm} dBm` : ''}`}</title>
                                    </g>
                                  );
                                })}

                                {/* Hilos libres en cuadros de colores TIA-598 */}
                                {cb.spareFibers.length > 0 && (() => {
                                  const gridTop = cb.y + 24 + cb.rowFibers.length * FIBER_ROW + 4;
                                  return (
                                    <g>
                                      <text x={cb.xBox + 7} y={gridTop + 10} fontSize={9} fill="#64748b">
                                        Libres ({cb.spareFibers.length}):
                                      </text>
                                      {cb.spareFibers.map((f, idx) => {
                                        const col = idx % 6;
                                        const row = Math.floor(idx / 6);
                                        const sx = cb.xBox + 7 + col * 19;
                                        const sy = gridTop + 14 + row * 18;
                                        return (
                                          <g key={`sp-${f.id}`}>
                                            <FiberSquare x={sx} y={sy} size={15} num={f.number} color={f.color} perTube={perTube} />
                                            <title>{`Libre · ${cb.edge.name} T${f.tube} F${f.number}`}</title>
                                          </g>
                                        );
                                      })}
                                    </g>
                                  );
                                })()}
                              </g>
                            );
                          })}

                          {/* Equipos internos (OLT, ODF, ONU...) */}
                          {plan.eqBlocks.map(eb => {
                            const bg = eb.eq.kind === 'OLT' ? '#ede9fe' : eb.eq.kind === 'ODF' ? '#e0f2fe' : '#ffedd5';
                            const stroke = eb.eq.kind === 'OLT' ? '#7c3aed' : eb.eq.kind === 'ODF' ? '#0284c7' : '#ea580c';
                            const eqX = eb.x;
                            const eqW = eb.w;
                            return (
                              <g key={`eqb-${eb.eq.id}`}>
                                <rect x={eqX} y={eb.y} width={eqW} height={eb.h} rx={5} fill={bg} stroke={stroke} strokeWidth={1.2} />
                                <text x={eqX + eqW / 2} y={eb.y + 16} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#0f172a">
                                  {eb.eq.name} ({eb.eq.kind})
                                </text>
                                {(eb.eq.kind === 'OLT' || eb.eq.kind === 'ODF') ? eb.ports.map((p, idx) => {
                                  const py = eb.y + 26 + idx * FIBER_ROW + FIBER_ROW / 2;
                                  const tia = tiaColor(((p - 1) % (eb.eq.ports || 12)) + 1);
                                  return (
                                    <g key={`eqp-${p}`}>
                                      {eb.eq.kind === 'ODF' && (
                                        <>
                                          <line x1={eqX + 4} y1={py} x2={eqX + eqW - 4} y2={py} stroke="#0284c7" strokeWidth={1.6} strokeDasharray="3 2" />
                                          <rect x={eqX + eqW / 2 - 20} y={py - 7} width={52} height={14} rx={3} fill="#e0f2fe" />
                                        </>
                                      )}
                                      <FiberSquare x={eqX + 8} y={py - 7} size={14} num={p} color={tia.hex} />
                                      <text
                                        x={eb.eq.kind === 'OLT' ? eqX + 28 : eqX + eqW / 2 + 6}
                                        y={py + 3.5}
                                        textAnchor={eb.eq.kind === 'OLT' ? 'start' : 'middle'}
                                        fontSize={9.5}
                                        fontWeight={600}
                                        fill="#1e293b"
                                      >
                                        {eb.eq.kind === 'OLT'
                                          ? `PON ${p}${eb.eq.launchDbm != null ? ` (+${eb.eq.launchDbm})` : ''}`
                                          : `A${p} ↔ B${p}`}
                                      </text>
                                      {eb.eq.kind === 'ODF' && <circle cx={eqX} cy={py} r={2.8} fill="#0284c7" />}
                                      <circle cx={eqX + eqW} cy={py} r={2.8} fill="#0f172a" />
                                    </g>
                                  );
                                }) : (
                                  <g>
                                    <text x={eqX + eqW / 2} y={eb.y + 33} textAnchor="middle" fontSize={10} fontWeight={600} fill="#9a3412">
                                      {eb.eq.rxDbm != null ? `Rx: ${eb.eq.rxDbm} dBm` : 'Receptor sin señal'}
                                    </text>
                                    <circle cx={eqX} cy={eb.y + eb.h / 2} r={3} fill={eb.eq.rxDbm != null ? '#22c55e' : '#ffffff'} stroke="#0f172a" strokeWidth={1} />
                                  </g>
                                )}
                              </g>
                            );
                          })}

                          {/* Splitters con salida por pata y cuadros libres */}
                          {plan.splBlocks.map(sb => {
                            const x1 = xSplStart - 16;
                            const x2 = xSplStart;
                            const x3 = xSplEnd;
                            const yc = sb.y + sb.h / 2;
                            const spareTop = sb.y + 24 + sb.rowPorts.length * FIBER_ROW + 3;
                            return (
                              <g key={`splb-${sb.spl.id}`}>
                                {/* Símbolo trapezoidal de splitter */}
                                <polygon
                                  points={`${x1},${yc} ${x2},${sb.y} ${x3},${sb.y} ${x3},${sb.y + sb.h} ${x2},${sb.y + sb.h}`}
                                  fill="#f1f5f9"
                                  stroke="#0f172a"
                                  strokeWidth={1.3}
                                />
                                <text x={x2 + SPL_W / 2} y={sb.y + 15} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#0f172a">
                                  {sb.spl.name} · 1:{sb.spl.ratio} (N{sb.spl.level})
                                </text>
                                {sb.spl.inputDbm != null && (
                                  <text x={x1 - 2} y={yc - 7} textAnchor="end" fontSize={9} fontWeight={600} fill="#0369a1">
                                    {sb.spl.inputDbm} dBm
                                  </text>
                                )}
                                <circle cx={x1} cy={yc} r={3.2} fill={sb.spl.inputDbm != null ? '#22c55e' : '#ffffff'} stroke="#0f172a" strokeWidth={1.2} />

                                {/* Patas usadas del splitter */}
                                {sb.rowPorts.map((p, idx) => {
                                  const py = sb.y + 24 + idx * FIBER_ROW + FIBER_ROW / 2;
                                  const tia = tiaColor(p);
                                  return (
                                    <g key={`sp-p-${p}`}>
                                      <FiberSquare x={x2 + 6} y={py - 7} size={14} num={p} color={tia.hex} />
                                      <text x={x2 + 25} y={py + 3.5} fontSize={9.5} fontWeight={600} fill="#1e293b">
                                        S{p} {sb.spl.outputDbm != null ? `${sb.spl.outputDbm} dBm` : ''}
                                      </text>
                                      <circle cx={x3} cy={py} r={2.8} fill={sb.spl.outputDbm != null ? '#22c55e' : '#0f172a'} stroke="#0f172a" strokeWidth={0.8} />
                                    </g>
                                  );
                                })}

                                {/* Patas libres del splitter en cuadros */}
                                {sb.sparePorts.length > 0 && (
                                  <g>
                                    <text x={x2 + 6} y={spareTop + 10} fontSize={9} fill="#64748b">
                                      Libres ({sb.sparePorts.length}):
                                    </text>
                                    {sb.sparePorts.map((p, idx) => {
                                      const col = idx % 6;
                                      const row = Math.floor(idx / 6);
                                      return (
                                        <g key={`sp-f-${p}`}>
                                          <FiberSquare
                                            x={x2 + 6 + col * 19}
                                            y={spareTop + 14 + row * 18}
                                            size={15}
                                            num={p}
                                            color={tiaColor(p).hex}
                                          />
                                          <title>{`${sb.spl.name} · Salida libre ${p}`}</title>
                                        </g>
                                      );
                                    })}
                                  </g>
                                )}
                              </g>
                            );
                          })}

                          {/* Encabezado carril de continuidad si existe */}
                          {plan.continuityLanes.length > 0 && (
                            <text
                              x={w / 2}
                              y={plan.continuityLanes[0].y - 11}
                              textAnchor="middle"
                              fontSize={9.5}
                              fontWeight={700}
                              fill="#b45309"
                            >
                              Continuidad directa (sin splitter):
                            </text>
                          )}

                          {/* Conexiones internas (fusiones a splitter, conectorización OLT/ODF/ONU y continuidad directa) */}
                          {node.connections.map(c => {
                            const pa = plan.inPoints.get(endKey(c.a_kind, c.a_id, c.a_port));
                            const pb = plan.inPoints.get(endKey(c.b_kind, c.b_id, c.b_port));
                            if (!pa || !pb) return null;
                            const isLitConn = !litConnections || litConnections.has(c.id);
                            const col = c.aColor || '#1f3f99';

                            if (c.isContinuity) {
                              const lane = contLaneByConn.get(c.id);
                              const laneY = lane?.y ?? ((pa.y + pb.y) / 2);
                              const laneIdx = lane?.idx ?? 0;
                              const xm = w / 2;
                              const xGutterL = Math.min(xSplStart - 18, 12 + CABLE_W + 10 + (laneIdx % 3) * 4);
                              const xGutterR = Math.max(xSplEnd + 8, w - 12 - CABLE_W - 10 - (laneIdx % 3) * 4);
                              const pathD = buildContinuityPath(pa, pb, laneY, xGutterL, xGutterR);
                              return (
                                <g key={`ic-${c.id}`} opacity={litConnections && !isLitConn ? 0.2 : 1}>
                                  {litConnections && isLitConn && (
                                    <path d={pathD} stroke="#fde047" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.8} />
                                  )}
                                  <path d={pathD} stroke="#0f172a" strokeWidth={4.5} fill="none" />
                                  <path d={pathD} stroke={col} strokeWidth={2.7} fill="none" />
                                  <rect x={xm - 48} y={laneY - 9} width={96} height={18} rx={9} fill="#fef3c7" stroke={col} strokeWidth={1.3} />
                                  <text x={xm} y={laneY + 3.5} textAnchor="middle" fontSize={9} fontWeight={700} fill="#92400e">
                                    ● CONTINUIDAD
                                  </text>
                                  <title>{`CONTINUIDAD DIRECTA (${c.kind}): ${c.aLabel} ↔ ${c.bLabel}${c.powerDbm != null ? ` · ${c.powerDbm} dBm` : ''}`}</title>
                                </g>
                              );
                            }

                            const [p, q] = pa.x <= pb.x ? [pa, pb] : [pb, pa];
                            const mx = (p.x + q.x) / 2;
                            const my = (p.y + q.y) / 2;
                            const pathD = `M${p.x},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.x},${q.y}`;
                            return (
                              <g key={`ic-${c.id}`} opacity={litConnections && !isLitConn ? 0.2 : 1}>
                                {litConnections && isLitConn && (
                                  <path d={pathD} stroke="#fde047" strokeWidth={7} fill="none" strokeLinecap="round" opacity={0.8} />
                                )}
                                <path
                                  d={pathD}
                                  stroke="#0f172a"
                                  strokeWidth={3.8}
                                  fill="none"
                                  strokeDasharray={c.kind === 'conector' ? '5 3' : undefined}
                                />
                                <path d={pathD} stroke={col} strokeWidth={2.2} fill="none" />
                                {c.kind === 'fusion' ? (
                                  <circle cx={mx} cy={my} r={3.5} fill={col} stroke="#0f172a" strokeWidth={1} />
                                ) : (
                                  <polygon
                                    points={`${mx},${my - 4} ${mx + 4},${my} ${mx},${my + 4} ${mx - 4},${my}`}
                                    fill="#ffffff"
                                    stroke="#0f172a"
                                    strokeWidth={1.1}
                                  />
                                )}
                                <title>{`${c.kind.toUpperCase()}: ${c.aLabel} ↔ ${c.bLabel}${c.powerDbm != null ? ` · ${c.powerDbm} dBm` : ''}`}</title>
                              </g>
                            );
                          })}
                          <NodeResizeHandle
                            nodeId={node.id}
                            baseW={w}
                            baseH={h}
                            scale={scale}
                            hasOverride={nodeScaleMap.detailed[node.id] != null}
                            onStartResize={ev => startResize(ev, node.id, w, h, scale)}
                            onResetScale={() => resetNodeScale(node.id)}
                          />
                        </g>
                      );
                    })}

                    {/* Leyenda técnica embebida en el SVG (incluida al imprimir y exportar SVG) */}
                    <g transform={`translate(${PAD_X}, ${detailedGraph.legendY})`}>
                      <rect x={0} y={0} width={detailedGraph.width - PAD_X * 2} height={34} rx={6} fill="#ffffff" stroke="#cbd5e1" />
                      <FiberSquare x={12} y={9.5} size={15} num={1} color="#1f3f99" />
                      <FiberSquare x={30} y={9.5} size={15} num={2} color="#f47b20" />
                      <text x={52} y={21} fontSize={10.5} fill="#334155">Hilos / Patas TIA-598 (numerados)</text>

                      <circle cx={255} cy={17} r={4.5} fill="#0f172a" />
                      <text x={265} y={21} fontSize={10.5} fill="#334155">Fusión (línea continua)</text>

                      <polygon points="415,12 420,17 415,22 410,17" fill="#ffffff" stroke="#0f172a" strokeWidth={1.2} />
                      <text x={426} y={21} fontSize={10.5} fill="#334155">Conector (línea discontinua)</text>

                      <rect x={588} y={8.5} width={90} height={17} rx={8.5} fill="#fef3c7" stroke="#f47b20" strokeWidth={1.2} />
                      <text x={633} y={20} textAnchor="middle" fontSize={9} fontWeight={700} fill="#92400e">● CONTINUIDAD</text>
                      <text x={686} y={21} fontSize={10.5} fill="#334155">Paso directo entre cables (sin splitter)</text>
                    </g>
                  </>
                )}

                {/* ==================== MODO RESUMEN (CAJAS) ==================== */}
                {viewMode === 'summary' && summaryGraph && (
                  <>
                    {summaryGraph.edges.map(({ edge, d, labelX, labelY, labelScale, stroke, strokeWidth }) => {
                      const isLit = !litCables || litCables.has(edge.id);
                      const dimmed = !!litCables && !isLit;
                      const pillW = Math.max(122, Math.max(edge.name.length, `${edge.usedFibers}/${edge.fiberCount} FO · ${formatLen(edge.lengthM)}`.length) * 6.8 + 18);
                      return (
                        <g key={`e-${edge.id}`} opacity={dimmed ? 0.25 : 1}>
                          {isLit && !!litCables && (
                            <path d={d} stroke="#fde047" strokeWidth={strokeWidth + 8} fill="none" strokeLinecap="round" opacity={0.75} />
                          )}
                          <path
                            d={d}
                            stroke={stroke}
                            strokeWidth={strokeWidth}
                            fill="none"
                            strokeDasharray={edge.usedFibers === 0 ? '6 4' : undefined}
                          />
                          <g transform={`translate(${labelX}, ${labelY}) scale(${labelScale})`}>
                            <rect x={-pillW / 2} y={-16} width={pillW} height={32} rx={6} fill="#ffffff" stroke="#cbd5e1" strokeWidth={1} />
                            <text x={0} y={-2} textAnchor="middle" fontSize={11} fontWeight={700} fill="#0f172a">
                              {edge.name}
                            </text>
                            <text x={0} y={11} textAnchor="middle" fontSize={10} fill="#475569">
                              {edge.usedFibers}/{edge.fiberCount} FO · {formatLen(edge.lengthM)}
                            </text>
                          </g>
                          <title>{`${edge.name}: ${edge.usedFibers} de ${edge.fiberCount} hilos usados (${edge.litFibers} con luz) · ${formatLen(edge.lengthM)} (${edge.lossDb} dB)`}</title>
                        </g>
                      );
                    })}

                    {summaryGraph.nodes.map(({ node, x, y, baseW: w, baseH: h, scale }) => {
                      const color = TYPE_STYLE[node.type]?.color ?? '#334155';
                      const clickable = HAS_DIAGRAM.includes(node.type);
                      const isLit = !litNodes || litNodes.has(node.id);
                      const dimmed = !!litNodes && !isLit;
                      const badgeFill = node.budgetOk === false ? '#fee2e2' : node.budgetOk === true ? '#dcfce7' : node.rxDbm != null ? '#e0f2fe' : '#f1f5f9';
                      const badgeText = node.budgetOk === false ? '#b91c1c' : node.budgetOk === true ? '#15803d' : node.rxDbm != null ? '#0369a1' : '#64748b';
                      const rxLabel = node.rxDbm != null
                        ? `${node.rxDbm > 0 ? '+' : ''}${node.rxDbm} dBm`
                        : 'Sin señal';

                      const rows: { text: string; sub?: string; dot?: string }[] = [
                        ...node.equipment.map(e => ({
                          text: `${e.name} (${e.kind})`,
                          sub: e.launchDbm != null
                            ? `+${e.launchDbm} dBm`
                            : e.rxDbm != null
                              ? `${e.rxDbm} dBm`
                              : `${e.connectedPorts}/${e.ports} p.`,
                          dot: e.kind === 'OLT' ? '#7c3aed' : e.kind === 'ODF' ? '#0284c7' : '#ea580c',
                        })),
                        ...node.splitters.map(s => ({
                          text: `${s.name} (1:${s.ratio} N${s.level})`,
                          sub: s.outputDbm != null ? `${s.usedOutputs}/${s.ratio} · ${s.outputDbm} dBm` : `${s.usedOutputs}/${s.ratio} sal.`,
                          dot: '#0f172a',
                        })),
                      ];

                      return (
                        <g
                          key={`n-${node.id}`}
                          data-unifilar-node={node.id}
                          data-node-scale={scale}
                          className="unifilar-node-draggable"
                          transform={`translate(${x}, ${y}) scale(${scale})`}
                          opacity={dimmed ? 0.3 : 1}
                          onMouseDown={ev => startDrag(ev, 'node', node.id, x, y)}
                          onClick={clickable ? () => { if (Date.now() < suppressClickRef.current) return; onOpenElement(node.id); } : undefined}
                        >
                          {isLit && !!litNodes && (
                            <rect x={-4} y={-4} width={w + 8} height={h + 8} rx={11} fill="none" stroke="#eab308" strokeWidth={2.5} />
                          )}
                          <rect
                            x={0} y={0} width={w} height={h} rx={8}
                            fill="#ffffff"
                            stroke={node.budgetOk === false ? '#ef4444' : '#94a3b8'}
                            strokeWidth={node.budgetOk === false ? 2 : 1.25}
                          />
                          <rect x={0} y={0} width={7} height={h} rx={3} fill={color} />
                          <text x={14} y={20} fontSize={11} fill="#94a3b8" pointerEvents="none">⠿</text>
                          <text x={25} y={20} fontSize={12.5} fontWeight={700} fill="#0f172a">
                            {node.name.length > 16 ? `${node.name.slice(0, 15)}…` : node.name}
                          </text>
                          <rect x={w - 64} y={7} width={56} height={18} rx={4} fill={color} opacity={0.14} />
                          <text x={w - 36} y={19.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={color}>
                            {node.type === 'CTO' ? 'NAP' : node.type}
                          </text>

                          <rect x={15} y={29} width={100} height={19} rx={9.5} fill={badgeFill} />
                          <text x={65} y={42} textAnchor="middle" fontSize={10.5} fontWeight={700} fill={badgeText}>
                            {rxLabel}{node.budgetOk === false ? ' · EXCEDIDO' : node.budgetOk === true ? ' · OK' : ''}
                          </text>

                          {rows.length > 0 ? rows.map((row, idx) => (
                            <g key={idx} transform={`translate(15, ${62 + idx * 18})`}>
                              <circle cx={4} cy={-4} r={3} fill={row.dot} />
                              <text x={12} y={0} fontSize={10.5} fill="#1e293b">
                                {row.text.length > 19 ? `${row.text.slice(0, 18)}…` : row.text}
                              </text>
                              {row.sub && (
                                <text x={w - 23} y={0} textAnchor="end" fontSize={10} fontWeight={600} fill="#475569">
                                  {row.sub}
                                </text>
                              )}
                            </g>
                          )) : (
                            <text x={15} y={65} fontSize={10.5} fontStyle="italic" fill="#94a3b8">
                              Diagrama lógico vacío
                            </text>
                          )}

                          <line x1={12} y1={h - 22} x2={w - 10} y2={h - 22} stroke="#e2e8f0" strokeWidth={1} />
                          <text x={15} y={h - 8} fontSize={10} fill="#64748b">
                            {node.fusions} fus. · {node.continuities} cont. · {node.connectors} con.
                          </text>
                          {clickable && (
                            <text
                              x={w - 26}
                              y={h - 8}
                              textAnchor="end"
                              fontSize={10}
                              fontWeight={600}
                              fill="#0369a1"
                              onMouseDown={ev => ev.stopPropagation()}
                              onClick={ev => { ev.stopPropagation(); if (Date.now() < suppressClickRef.current) return; onOpenElement(node.id); }}
                            >
                              Abrir diagrama ↗
                            </text>
                          )}
                          <title>
                            {`${node.name} (${TYPE_STYLE[node.type]?.label ?? node.type}) · ${rxLabel}` +
                              (clickable ? ' — Arrastra para mover o haz clic en Abrir diagrama ↗' : ' — Arrastra para mover')}
                          </title>
                          <NodeResizeHandle
                            nodeId={node.id}
                            baseW={w}
                            baseH={h}
                            scale={scale}
                            hasOverride={nodeScaleMap.summary[node.id] != null}
                            onStartResize={ev => startResize(ev, node.id, w, h, scale)}
                            onResetScale={() => resetNodeScale(node.id)}
                          />
                        </g>
                      );
                    })}
                  </>
                )}

                {/* Pestañas arrastrables en primer plano para mover/quitar cada hoja de impresión */}
                {showSheets && sheets.map((s, idx) => {
                  const lbl = `⠿ Hoja ${idx + 1} · ${sheetWidthCm}×${sheetHeightCm} cm`;
                  const pillW = Math.max(150, lbl.length * 6.8 + (sheets.length > 1 ? 30 : 14));
                  return (
                    <g key={`sheet-tab-${s.id}`} className="unifilar-sheet-overlay" data-print-sheet-tab={s.id} transform={`translate(${s.x + 6}, ${s.y + 6})`}>
                      <rect
                        x={0}
                        y={0}
                        width={pillW}
                        height={24}
                        rx={6}
                        fill="#eff6ff"
                        stroke="#2563eb"
                        strokeWidth={1.3}
                        style={{ cursor: 'grab' }}
                        onMouseDown={ev => startDrag(ev, 'sheet', s.id, s.x, s.y)}
                      >
                        <title>{`Arrastra para mover Hoja ${idx + 1} (${sheetWidthCm} × ${sheetHeightCm} cm)`}</title>
                      </rect>
                      <text x={8} y={16} fontSize={12} fontWeight={700} fill="#1d4ed8" pointerEvents="none">
                        {lbl}
                      </text>
                      {sheets.length > 1 && (
                        <g
                          transform={`translate(${pillW - 20}, 2)`}
                          style={{ cursor: 'pointer' }}
                          onMouseDown={ev => ev.stopPropagation()}
                          onClick={ev => { ev.stopPropagation(); removeSheet(s.id); }}
                        >
                          <rect x={0} y={0} width={18} height={20} rx={4} fill="#dbeafe" />
                          <text x={9} y={14} textAnchor="middle" fontSize={12} fontWeight={700} fill="#1e3a8a">✕</text>
                          <title>{`Quitar Hoja ${idx + 1}`}</title>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>
          )}

          <div id="uni-print-pages" ref={printPagesRef} className="unifilar-print-pages" />

          {/* Guía de empalmes y continuidad para imprimir y entregar a técnicos */}
          {data && data.nodes.length > 0 && showGuide && (() => {
            const guideNodes = data.nodes.filter(n => n.connections.length > 0 || n.splitters.length > 0 || n.equipment.length > 0);
            const allBoxesCollapsed = guideNodes.length > 0 && guideNodes.every(n => !!collapsedGuideBoxes[n.id]);
            return (
              <section className="unifilar-splice-guide">
                <div className={`splice-guide-head ${uiPrefs.guideCollapsed ? 'is-collapsed' : ''}`}>
                  <div>
                    <h4>Guía de empalmes, fusiones de continuidad y splitters por caja (para cuadrilla técnica)</h4>
                    <span>{data.summary.fusions} fusiones · {data.summary.continuities} continuidad directa · {data.summary.connectors} conectores</span>
                  </div>
                  <div className="splice-guide-actions unifilar-no-print">
                    {!uiPrefs.guideCollapsed && guideNodes.length > 0 && (
                      <button
                        type="button"
                        id="uni-toggle-guide-boxes"
                        className="splice-toggle-btn"
                        onClick={() => {
                          const next: Record<number, boolean> = {};
                          if (!allBoxesCollapsed) guideNodes.forEach(n => { next[n.id] = true; });
                          setCollapsedGuideBoxes(next);
                        }}
                      >
                        {allBoxesCollapsed ? '▾ Expandir cajas' : '▴ Contraer cajas'}
                      </button>
                    )}
                    <button
                      type="button"
                      id="uni-min-guide"
                      className="splice-toggle-btn"
                      onClick={() => updateUi({ guideCollapsed: !uiPrefs.guideCollapsed })}
                    >
                      {uiPrefs.guideCollapsed ? '▾ Expandir guía' : '▴ Minimizar guía'}
                    </button>
                  </div>
                </div>
                <div className={`splice-guide-body ${uiPrefs.guideCollapsed ? 'collapsed' : ''}`}>
                  <div className="splice-boxes">
                    {guideNodes.map(node => {
                      const hasConns = node.connections.length > 0;
                      const boxCables = data.edges.filter(e => e.fromElementId === node.id || e.toElementId === node.id);
                      const boxCollapsed = !!collapsedGuideBoxes[node.id];
                      return (
                        <div key={`g-${node.id}`} className="splice-box-card">
                          <div
                            className={`splice-box-title ${boxCollapsed ? 'is-collapsed' : ''}`}
                            onClick={() => setCollapsedGuideBoxes(prev => ({ ...prev, [node.id]: !prev[node.id] }))}
                          >
                            <span>
                              <i className="dot" style={{ background: TYPE_STYLE[node.type]?.color }} />
                              <b>{node.name}</b> ({TYPE_STYLE[node.type]?.label ?? node.type})
                            </span>
                            <span className="splice-box-meta">
                              <span>
                                {boxCables.map(c => `${c.name} (${c.fiberCount}FO)`).join(' · ')}
                                {node.rxDbm != null && ` · Señal: ${node.rxDbm} dBm`}
                              </span>
                              <button
                                type="button"
                                className="splice-toggle-btn unifilar-no-print"
                                title={boxCollapsed ? 'Expandir tabla de caja' : 'Contraer tabla de caja'}
                                onClick={ev => {
                                  ev.stopPropagation();
                                  setCollapsedGuideBoxes(prev => ({ ...prev, [node.id]: !prev[node.id] }));
                                }}
                              >
                                {boxCollapsed ? '▾' : '▴'}
                              </button>
                            </span>
                          </div>
                          <div className={`splice-box-body ${boxCollapsed ? 'collapsed' : ''}`}>
                            {hasConns ? (
                              <table className="splice-table">
                                <thead>
                                  <tr>
                                    <th>Acción</th>
                                    <th>Origen</th>
                                    <th>Destino</th>
                                    <th>Método</th>
                                    <th>Señal</th>
                                    <th>Verif.</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {node.connections.map(c => (
                                    <tr key={`row-${c.id}`} className={c.isContinuity ? 'row-continuity' : ''}>
                                      <td><RoleBadge role={c.role} /></td>
                                      <td>
                                        <span className="tia-chip" style={{ background: c.aColor }} />
                                        {c.aLabel}
                                      </td>
                                      <td>
                                        <span className="tia-chip" style={{ background: c.bColor }} />
                                        {c.bLabel}
                                      </td>
                                      <td>{c.kind === 'fusion' ? 'Fusión' : 'Conector'}</td>
                                      <td className="mono">{c.powerDbm != null ? `${c.powerDbm} dBm` : '—'}</td>
                                      <td className="verif-cell">☐</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }}>
                                Sin conexiones registradas aún en esta caja.
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
