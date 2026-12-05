import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, Connection, Diagram, EndKind, Equipment, EquipmentKind, Fiber, FlashlightResult, NetElement, Splitter,
} from '../api';
import { TYPE_STYLE } from '../elementTypes';
import { fiberTia, TiaColor, tiaColor } from '../tia598';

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
const SPL_ROW = 16;
const SPL_W = 60;
const EQ_W = 130;
const RX_H = 40;

type End = { kind: EndKind; id: number; port: number };
const endKey = (e: End) => `${e.kind}:${e.id}:${e.port}`;
/** Clave usada por el servidor para la señal / linterna */
const signalKey = (e: End) =>
  e.kind === 'fiber' ? `fiber:${e.id}`
    : e.kind === 'splitter_in' ? `spl_in:${e.id}`
      : e.kind === 'splitter_out' ? `spl_out:${e.id}:${e.port}`
        : `eq:${e.id}:${e.port}`;

interface Point { x: number; y: number }
type ItemRef = { type: 'spl' | 'eq'; id: number };
type Selection = { type: 'conn' | 'spl' | 'eq'; id: number } | null;

const isReceiver = (k: EquipmentKind) => !['OLT', 'ODF'].includes(k);
const EQ_LABEL: Record<EquipmentKind, string> = {
  OLT: 'OLT', ODF: 'ODF', ONU: 'ONU', ROUTER: 'Router', TRANSCEPTOR: 'Transceptor',
};

function equipmentHeight(e: Equipment) {
  if (isReceiver(e.kind)) return RX_H;
  const n = e.kind === 'OLT' ? e.slots * e.ports : e.ports;
  return 30 + n * ROW;
}

export default function BoxEditor({ element, onClose, onShowOnMap, onEditData }: {
  element: NetElement;
  onClose: () => void;
  onShowOnMap: (r: FlashlightResult) => void;
  onEditData: () => void;
}) {
  const [d, setD] = useState<Diagram | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState<End | null>(null);
  const [sel, setSel] = useState<Selection>(null);
  const [ratio, setRatio] = useState(8);
  const [level, setLevel] = useState(1);
  const [allowsClient, setAllowsClient] = useState(true);
  const [eqKind, setEqKind] = useState<EquipmentKind>(element.type === 'CLIENTE' ? 'ONU' : 'OLT');
  const [eqSlots, setEqSlots] = useState(1);
  const [eqPorts, setEqPorts] = useState(8);
  const [eqPower, setEqPower] = useState(5);
  const [drag, setDrag] = useState<(ItemRef & { dx: number; dy: number }) | null>(null);
  const [pos, setPos] = useState<Record<string, Point>>({});
  const [flashMode, setFlashMode] = useState(false);
  const [direction, setDirection] = useState<'down' | 'up'>('down');
  const [flash, setFlash] = useState<FlashlightResult | null>(null);
  const [toolModal, setToolModal] = useState<'equipment' | 'splitter' | 'flashlight' | 'batch' | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchKind, setBatchKind] = useState<'fusion' | 'conector'>('fusion');
  const [batchA, setBatchA] = useState<End[]>([]);
  const [batchB, setBatchB] = useState<End[]>([]);
  const svgRef = useRef<SVGSVGElement>(null);

  const load = useCallback(async () => {
    try {
      setD(await api.diagram(element.id));
      setPos({});
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [element.id]);
  useEffect(() => { load(); }, [load]);

  const layout = useMemo(() => {
    if (!d) return null;
    const points = new Map<string, Point>();
    const blocks: { cable: Diagram['cables'][0]; x: number; y: number; h: number; side: 'in' | 'out' }[] = [];
    const place = (side: 'in' | 'out') => {
      let y = 30;
      for (const c of d.cables.filter(c => c.direction === side)) {
        const h = 28 + c.fibers.length * ROW;
        const x = side === 'in' ? 20 : W - 20 - CABLE_W;
        blocks.push({ cable: c, x, y, h, side });
        c.fibers.forEach((f, i) => {
          points.set(endKey({ kind: 'fiber', id: f.id, port: 0 }), {
            x: side === 'in' ? x + CABLE_W : x, y: y + 28 + i * ROW + ROW / 2,
          });
        });
        y += h + 24;
      }
      return y;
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
    return { points, blocks, spl, eqs, height: Math.max(hIn, hOut, hMid + 30, 320) };
  }, [d, pos]);

  const connectedKeys = useMemo(() => {
    const s = new Set<string>();
    d?.connections.forEach(c => {
      s.add(endKey({ kind: c.a_kind, id: c.a_id, port: c.a_port }));
      s.add(endKey({ kind: c.b_kind, id: c.b_id, port: c.b_port }));
    });
    return s;
  }, [d]);

  const fiberById = useMemo(() => {
    const m = new Map<number, Fiber>();
    d?.cables.forEach(c => c.fibers.forEach(f => m.set(f.id, f)));
    return m;
  }, [d]);

  const litConns = useMemo(() => new Set(flash?.connections ?? []), [flash]);

  const runFlash = async (e: End) => {
    try {
      setFlash(await api.flashlight(e.kind, e.id, e.port, direction));
    } catch (er) {
      setErr((er as Error).message);
    }
  };

  const clickEnd = async (e: End) => {
    setSel(null);
    if (batchMode) {
      if (batchA.length === batchB.length) setBatchA(s => [...s, e]);
      else setBatchB(s => [...s, e]);
      return;
    }
    if (flashMode) { runFlash(e); return; }
    if (!pending) { setPending(e); return; }
    if (endKey(pending) === endKey(e)) { setPending(null); return; }
    try {
      await api.connect(element.id, {
        a_kind: pending.kind, a_id: pending.id, a_port: pending.port,
        b_kind: e.kind, b_id: e.id, b_port: e.port,
        kind: pending.kind === 'equipment' || e.kind === 'equipment' ? 'conector' : 'fusion',
      });
      setPending(null);
      setFlash(null);
      await load();
    } catch (er) {
      setErr((er as Error).message);
      setPending(null);
    }
  };

  const runBatch = async () => {
    if (!batchA.length || batchA.length !== batchB.length) return;
    try {
      await api.connectBatch(element.id,
        batchA.map((a, i) => ({
          a_kind: a.kind, a_id: a.id, a_port: a.port,
          b_kind: batchB[i].kind, b_id: batchB[i].id, b_port: batchB[i].port,
        })),
        batchKind,
      );
      setBatchA([]);
      setBatchB([]);
      setBatchMode(false);
      setFlash(null);
      await load();
    } catch (er) {
      setErr((er as Error).message);
    }
  };

  const toSvg = (ev: React.MouseEvent) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    return pt.matrixTransform(svg.getScreenCTM()!.inverse());
  };
  const startDrag = (ev: React.MouseEvent, item: ItemRef, x: number, y: number) => {
    ev.stopPropagation();
    const p = toSvg(ev);
    setDrag({ ...item, dx: p.x - x, dy: p.y - y });
  };
  const onMove = (ev: React.MouseEvent) => {
    if (!drag) return;
    const p = toSvg(ev);
    setPos(s => ({ ...s, [`${drag.type}:${drag.id}`]: { x: Math.round(p.x - drag.dx), y: Math.round(p.y - drag.dy) } }));
  };
  const onUp = async () => {
    if (!drag) return;
    const p = pos[`${drag.type}:${drag.id}`];
    setDrag(null);
    if (!p) return;
    const fn = drag.type === 'spl' ? api.moveSplitter : api.moveEquipment;
    await fn(drag.id, p.x, p.y).catch(e => setErr(e.message));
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

  const deleteSelected = async () => {
    if (!sel) return;
    try {
      if (sel.type === 'conn') await api.disconnect(sel.id);
      else if (sel.type === 'spl') await api.deleteSplitter(sel.id);
      else await api.deleteEquipment(sel.id);
      setSel(null);
      setFlash(null);
      await load();
    } catch (e) { setErr((e as Error).message); }
  };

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
    const cls = ['end', connectedKeys.has(k) ? 'connected' : '', lit ? 'lit' : '', inFlash ? 'flash' : '', isPending ? 'pending' : '', inBatch ? 'batch' : ''].join(' ');
    return (
      <circle key={k} cx={p.x} cy={p.y} r={isPending ? 6 : 4.5} className={cls}
        onClick={ev => { ev.stopPropagation(); clickEnd(e); }}>
        <title>{label ? `${label} · ` : ''}{lit ? `Con señal${power != null ? `: ${power} dBm` : ''}` : 'Sin señal'}</title>
      </circle>
    );
  };

  const hint = batchMode
    ? `Conexión múltiple (${batchKind}): haz clic en un extremo de origen y luego en su destino; repite por cada par.`
    : flashMode
      ? `Linterna: haz clic en un puerto de OLT, un hilo o un splitter para iluminar el recorrido ${direction === 'down' ? 'hacia los clientes' : 'hacia el nodo'}.`
      : pending
        ? 'Ahora haz clic en el extremo de destino (o en el mismo para cancelar).'
        : 'Clic en un extremo y luego en otro para conectar. Arrastra splitters y equipos. Verde relleno = recibe señal.';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <header>
          <h3><span className="dot" style={{ background: TYPE_STYLE[element.type]?.color }} /> {TYPE_STYLE[element.type]?.label} · {element.name}</h3>
          <div className="row" style={{ marginTop: 0 }}>
            <button onClick={onEditData}>Datos del elemento</button>
            <button onClick={onClose}>Guardar y cerrar</button>
          </div>
        </header>
        <div className="toolbar">
          <button title="Agregar equipo (OLT, ODF, ONU…)" onClick={() => setToolModal('equipment')}>＋ Equipo</button>
          <button title="Agregar splitter óptico" onClick={() => setToolModal('splitter')}>⧉ Splitter</button>
          <button className={flashMode ? 'flash-on' : ''} title="Iluminar el recorrido de la luz" onClick={() => setToolModal('flashlight')}>🔦 Linterna</button>
          <button className={batchMode ? 'flash-on' : ''} title="Conectar varios pares de extremos en bloque" onClick={() => setToolModal('batch')}>⇉ Conexión múltiple</button>
          <button className="danger" disabled={!sel} title="Eliminar el elemento seleccionado" onClick={deleteSelected}>🗑 Eliminar</button>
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
                <button className="primary" onClick={() => { setPending(null); setBatchMode(false); setFlash(null); setFlashMode(true); setToolModal(null); }}>Activar</button>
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
                <button className="primary" onClick={() => { setPending(null); setFlash(null); setFlashMode(false); setBatchA([]); setBatchB([]); setBatchMode(true); setToolModal(null); }}>Iniciar selección</button>
              </footer>
            </div>
          </div>
        )}

        {err && <div className="error" onClick={() => setErr(null)}>{err}</div>}
        <p className="hint">{hint}</p>

        {d && layout && (
          <div className="diagram-wrap">
            {!d.cables.length && !d.equipment.length && (
              <p className="muted">
                {element.type === 'NODO'
                  ? 'Nodo vacío: agrega una OLT y un ODF (o splitters) con la barra de herramientas, y traza un cable desde este nodo en el mapa.'
                  : 'Este elemento no tiene cables. Traza cables hacia/desde él en el mapa.'}
              </p>
            )}
            <svg ref={svgRef} viewBox={`0 0 ${W} ${layout.height}`} className={`diagram ${flash ? 'flashing' : ''}`}
              onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={onUp} onClick={() => setSel(null)}>
              {/* Cables */}
              {layout.blocks.map(({ cable, x, y, h, side }) => (
                <g key={cable.id}>
                  <rect x={x} y={y} width={CABLE_W} height={h} rx={6} className="cable-block" />
                  <text x={x + 8} y={y + 18} className="cable-title">{side === 'in' ? '⇠ ' : ''}{cable.name}{side === 'out' ? ' ⇢' : ''}</text>
                  <text x={x + CABLE_W - 8} y={y + 18} textAnchor="end" className="cable-sub">{cable.remote_name ?? ''}</text>
                  {cable.fibers.map((f, i) => {
                    const fy = y + 28 + i * ROW + ROW / 2;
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
              ))}

              {/* Equipos */}
              {layout.eqs.map(e => (
                <g key={`eq-${e.id}`} className={`equipment eq-${e.kind} ${sel?.type === 'eq' && sel.id === e.id ? 'selected' : ''}`}>
                  <rect x={e.x} y={e.y} width={EQ_W} height={e.h} rx={5}
                    onMouseDown={ev => startDrag(ev, { type: 'eq', id: e.id }, e.x, e.y)}
                    onClick={ev => { ev.stopPropagation(); setSel({ type: 'eq', id: e.id }); }} />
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

              {/* Conexiones */}
              {d.connections.map(c => {
                const a = layout.points.get(endKey({ kind: c.a_kind, id: c.a_id, port: c.a_port }));
                const b = layout.points.get(endKey({ kind: c.b_kind, id: c.b_id, port: c.b_port }));
                if (!a || !b) return null;
                const [p, q] = a.x <= b.x ? [a, b] : [b, a];
                const mx = (p.x + q.x) / 2;
                const path = `M${p.x},${p.y} C${mx},${p.y} ${mx},${q.y} ${q.x},${q.y}`;
                const isSel = sel?.type === 'conn' && sel.id === c.id;
                return (
                  <g key={c.id} className="conn" onClick={ev => { ev.stopPropagation(); setSel({ type: 'conn', id: c.id }); }}>
                    <path d={path} className="conn-hit" />
                    {litConns.has(c.id) && <path d={path} className="glow" />}
                    <path d={path} stroke={isSel ? '#f97316' : '#111'} strokeWidth={isSel ? 6 : 5} fill="none"
                      strokeDasharray={c.kind === 'conector' ? '7 3' : undefined} />
                    <path d={path} stroke={connColor(c).hex} strokeWidth={3} fill="none" />
                    {connColor(c).stripe && <path d={path} stroke={connColor(c).stripe!} strokeWidth={1.2} strokeDasharray="6 5" fill="none" />}
                  </g>
                );
              })}

              {/* Splitters */}
              {layout.spl.map(s => (
                <g key={s.id} className={`splitter ${s.allows_client ? '' : 'network'} ${sel?.type === 'spl' && sel.id === s.id ? 'selected' : ''}`}>
                  <polygon
                    points={`${s.x},${s.y + s.h / 2} ${s.x + SPL_W},${s.y} ${s.x + SPL_W},${s.y + s.h}`}
                    onMouseDown={ev => startDrag(ev, { type: 'spl', id: s.id }, s.x, s.y)}
                    onClick={ev => { ev.stopPropagation(); setSel({ type: 'spl', id: s.id }); }}
                  />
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
              ))}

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
            </svg>
          </div>
        )}

        {flash && (
          <div className="trace">
            <div className="trace-head">
              <h4>🔦 Recorrido de la luz {flash.direction === 'down' ? 'hacia los clientes' : 'hacia el nodo'}
                {flash.start.power != null && <span className="muted"> · inicio {flash.start.power} dBm</span>}</h4>
              <button className="primary" onClick={() => onShowOnMap(flash)}>Ver recorrido en el mapa</button>
            </div>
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
          </div>
        )}
      </div>
    </div>
  );
}
