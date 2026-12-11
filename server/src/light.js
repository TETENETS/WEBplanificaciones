// Motor de propagación de luz sobre la topología lógica.
// Nodos del grafo (extremos):
//   fiber:<id>            un hilo (sus dos puntas comparten nodo; cada caja tiene su conexión)
//   spl_in:<id>           entrada de splitter
//   spl_out:<id>:<p>      salida p de splitter
//   eq:<id>:<p>           puerto p de un equipo (OLT/ODF/ONU...). ODF: lado A = p, lado B = 1000+p
import { query } from './db.js';
import { SPLITTER_LOSS_DB, resolvePonClass } from './budget.js';
import { TIA_598 } from './fiber-colors.js';

const LOSS = { fusion: 0.1, conector: 0.5, odf: 0.5 };
export const RECEIVER_KINDS = new Set(['ONU', 'ROUTER', 'TRANSCEPTOR']);
const DEFAULT_LAUNCH_DBM = 5;

const endKey = (kind, id, port) => {
  if (kind === 'fiber') return `fiber:${id}`;
  if (kind === 'splitter_in') return `spl_in:${id}`;
  if (kind === 'splitter_out') return `spl_out:${id}:${port}`;
  return `eq:${id}:${port}`;
};

export function parseKey(key) {
  const [t, id, port] = key.split(':');
  return { t, id: Number(id), port: port === undefined ? 0 : Number(port) };
}

export async function loadNetwork(projectId = null) {
  const hasProj = projectId != null;
  const p = hasProj ? [projectId] : [];
  const [fib, con, spl, eq, cab, els] = await Promise.all([
    query(hasProj
      ? `SELECT f.id, f.cable_id, f.number, f.tube, f.color, f.tube_color
           FROM fibers f JOIN cables c ON c.id = f.cable_id WHERE c.project_id = $1`
      : 'SELECT id, cable_id, number, tube, color, tube_color FROM fibers', p),
    query(hasProj
      ? `SELECT cn.* FROM connections cn JOIN elements e ON e.id = cn.element_id WHERE e.project_id = $1`
      : 'SELECT * FROM connections', p),
    query(hasProj
      ? `SELECT s.id, s.element_id, s.name, s.ratio, s.level
           FROM splitters s JOIN elements e ON e.id = s.element_id WHERE e.project_id = $1`
      : 'SELECT id, element_id, name, ratio, level FROM splitters', p),
    query(hasProj
      ? `SELECT q.id, q.element_id, q.kind, q.name, q.slots, q.ports, q.properties
           FROM equipment q JOIN elements e ON e.id = q.element_id WHERE e.project_id = $1`
      : 'SELECT id, element_id, kind, name, slots, ports, properties FROM equipment', p),
    query(hasProj
      ? `SELECT id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id, attenuation_db_km::float8 AS att,
                ST_Length(geom::geography) AS length_m FROM cables WHERE project_id = $1`
      : `SELECT id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id, attenuation_db_km::float8 AS att,
                ST_Length(geom::geography) AS length_m FROM cables`, p),
    query(hasProj
      ? 'SELECT id, type, name, status, ST_X(geom) AS lng, ST_Y(geom) AS lat FROM elements WHERE project_id = $1'
      : 'SELECT id, type, name, status, ST_X(geom) AS lng, ST_Y(geom) AS lat FROM elements', p),
  ]);
  const net = {
    fibers: new Map(fib.rows.map(r => [r.id, r])),
    splitters: new Map(spl.rows.map(r => [r.id, r])),
    equipment: new Map(eq.rows.map(r => [r.id, r])),
    cables: new Map(cab.rows.map(r => [r.id, r])),
    elements: new Map(els.rows.map(r => [r.id, r])),
    connections: con.rows,
    adj: new Map(), // key -> [{ to, conn }]
  };
  const add = (a, b, conn) => {
    if (!net.adj.has(a)) net.adj.set(a, []);
    net.adj.get(a).push({ to: b, conn });
  };
  for (const c of con.rows) {
    const a = endKey(c.a_kind, c.a_id, c.a_port);
    const b = endKey(c.b_kind, c.b_id, c.b_port);
    add(a, b, c);
    add(b, a, c);
  }
  return net;
}

/** Pérdida al cruzar una conexión hacia `to` (incluye la longitud del hilo si se entra a un hilo) */
function edgeLoss(net, conn, toKey) {
  let loss = conn.loss_db != null ? Number(conn.loss_db) : LOSS[conn.kind] ?? 0.1;
  const k = parseKey(toKey);
  if (k.t === 'fiber') {
    const f = net.fibers.get(k.id);
    const cab = f && net.cables.get(f.cable_id);
    if (cab) loss += (cab.length_m / 1000) * cab.att;
  }
  return loss;
}

/**
 * Pasos internos desde un nodo al que se llegó por una conexión externa (`fromExternal`)
 * o desde dentro del mismo componente.
 * direction: 'down' (hacia clientes) | 'up' (hacia el nodo/OLT)
 */
function internalHops(net, key, direction) {
  const k = parseKey(key);
  if (k.t === 'spl_in' && direction === 'down') {
    const s = net.splitters.get(k.id);
    if (!s) return [];
    const loss = SPLITTER_LOSS_DB[s.ratio] ?? 0;
    return Array.from({ length: s.ratio }, (_, i) => ({ to: `spl_out:${k.id}:${i + 1}`, loss, splitter: s }));
  }
  if (k.t === 'spl_out' && direction === 'up') {
    const s = net.splitters.get(k.id);
    if (!s) return [];
    return [{ to: `spl_in:${k.id}`, loss: SPLITTER_LOSS_DB[s.ratio] ?? 0, splitter: s }];
  }
  if (k.t === 'eq') {
    const e = net.equipment.get(k.id);
    if (e?.kind === 'ODF') {
      const other = k.port > 1000 ? k.port - 1000 : k.port + 1000;
      return [{ to: `eq:${k.id}:${other}`, loss: LOSS.odf }];
    }
  }
  return [];
}

/**
 * Recorre la luz desde un extremo. Devuelve los nodos iluminados con su potencia estimada,
 * las conexiones recorridas y los puntos clave (splitters y receptores).
 */
export function illuminate(net, startKey, { direction = 'down', launchDbm } = {}) {
  const start = parseKey(startKey);
  let power = launchDbm;
  if (power === undefined && start.t === 'eq') {
    const e = net.equipment.get(start.id);
    if (e?.kind === 'OLT') power = Number(e.properties?.potencia_dbm ?? DEFAULT_LAUNCH_DBM);
  }
  const lit = new Map();      // key -> { power, via }
  const conns = new Set();
  const keyPoints = [];
  const seenSplitters = new Set();
  // cola: { key, power, arrivedExternal (bool), viaConn }
  const queue = [{ key: startKey, power: power ?? null, arrivedExternal: false, viaConn: null }];
  lit.set(startKey, { power: power ?? null });

  while (queue.length) {
    const cur = queue.shift();
    const k = parseKey(cur.key);

    // receptores: el recorrido termina aquí
    if (k.t === 'eq' && cur.key !== startKey) {
      const e = net.equipment.get(k.id);
      if (e && RECEIVER_KINDS.has(e.kind)) {
        keyPoints.push({ type: 'receptor', kind: e.kind, name: e.name, element_id: e.element_id, power: cur.power });
        continue;
      }
      if (e?.kind === 'OLT') {
        keyPoints.push({ type: 'olt', name: e.name, port: k.port, element_id: e.element_id, power: cur.power });
        continue;
      }
    }

    const next = [];
    // 1) saltos internos (splitter / ODF) sólo si llegamos desde fuera (o es el inicio)
    if (cur.arrivedExternal || cur.key === startKey) {
      for (const h of internalHops(net, cur.key, direction)) {
        next.push({ to: h.to, loss: h.loss, external: false, splitter: h.splitter });
      }
    }
    // 2) conexiones externas (no la que nos trajo). Si llegamos desde dentro, o es un hilo, salimos.
    const canExit = !cur.arrivedExternal || k.t === 'fiber' || cur.key === startKey;
    if (canExit) {
      for (const { to, conn } of net.adj.get(cur.key) || []) {
        if (cur.viaConn && conn.id === cur.viaConn.id) continue;
        // en una entrada de splitter, bajando, no se sale por la entrada
        if (direction === 'down' && k.t === 'spl_out' && cur.arrivedExternal) continue;
        next.push({ to, loss: edgeLoss(net, conn, to), external: true, conn });
      }
    }

    for (const n of next) {
      if (lit.has(n.to)) continue;
      const p = cur.power == null ? null : Math.round((cur.power - n.loss) * 100) / 100;
      lit.set(n.to, { power: p });
      if (n.conn) conns.add(n.conn.id);
      if (n.splitter && !seenSplitters.has(n.splitter.id)) {
        seenSplitters.add(n.splitter.id);
        keyPoints.push({
          type: 'splitter', name: n.splitter.name, ratio: n.splitter.ratio,
          element_id: n.splitter.element_id, power: cur.power,
        });
      }
      queue.push({ key: n.to, power: p, arrivedExternal: n.external, viaConn: n.conn || null });
    }
  }

  // hilos y cables iluminados
  const fiberIds = [];
  const cableIds = new Set();
  for (const key of lit.keys()) {
    const k = parseKey(key);
    if (k.t === 'fiber') {
      fiberIds.push(k.id);
      const f = net.fibers.get(k.id);
      if (f) cableIds.add(f.cable_id);
    }
  }
  // puntos finales libres y extremos de cables iluminados
  const elementsIds = new Set(keyPoints.map(p => p.element_id));
  for (const c of net.connections) if (conns.has(c.id)) elementsIds.add(c.element_id);
  for (const cid of cableIds) {
    const cab = net.cables.get(cid);
    if (cab) {
      if (cab.from_element_id != null) elementsIds.add(cab.from_element_id);
      if (cab.to_element_id != null) elementsIds.add(cab.to_element_id);
    }
  }

  return {
    lit, connections: [...conns], fiberIds, cableIds: [...cableIds], keyPoints,
    elementIds: [...elementsIds],
  };
}

/** Ilumina toda la red desde todos los puertos OLT conectados (para saber qué hilos reciben señal). */
export function networkSignal(net) {
  const power = new Map(); // key -> mejor potencia
  for (const e of net.equipment.values()) {
    if (e.kind !== 'OLT') continue;
    for (let p = 1; p <= e.slots * e.ports; p++) {
      const key = `eq:${e.id}:${p}`;
      if (!net.adj.has(key)) continue;
      const r = illuminate(net, key, { direction: 'down' });
      for (const [k, v] of r.lit) {
        const prev = power.get(k);
        if (prev === undefined || (v.power ?? -999) > (prev ?? -999)) power.set(k, v.power);
      }
    }
  }
  return power;
}

/**
 * Calcula automáticamente el presupuesto óptico de todos los enlaces conectados a puertos OLT
 * hasta sus splitters y receptores (ONU/Router/Transceptor).
 */
export function autoNetworkBudget(net, { ponClass = 'GPON B+', marginDb = 3 } = {}) {
  const cls = resolvePonClass(ponClass);
  const r = n => Math.round(n * 100) / 100;
  const parsedMargin = Number(marginDb);
  const margin = Number.isFinite(parsedMargin) ? parsedMargin : 3;
  const availableBudgetDb = r(cls.txMin - cls.rxSens);

  const paths = [];
  for (const e of net.equipment.values()) {
    if (e.kind !== 'OLT') continue;
    const totalPorts = (e.slots || 1) * (e.ports || 1);
    const oltEl = net.elements.get(e.element_id);
    for (let p = 1; p <= totalPorts; p++) {
      const startKey = `eq:${e.id}:${p}`;
      if (!net.adj.has(startKey)) continue;
      const rawLaunch = Number(e.properties?.potencia_dbm ?? DEFAULT_LAUNCH_DBM);
      const launchDbm = Number.isFinite(rawLaunch) ? rawLaunch : DEFAULT_LAUNCH_DBM;
      const res = illuminate(net, startKey, { direction: 'down', launchDbm });

      for (const kp of res.keyPoints) {
        if ((kp.type !== 'receptor' && kp.type !== 'splitter') || kp.power == null) continue;
        const rxDbm = kp.type === 'receptor'
          ? r(kp.power)
          : r(kp.power - (SPLITTER_LOSS_DB[kp.ratio] ?? 0));
        const opticalLossDb = r(launchDbm - rxDbm);
        const totalLossDb = r(opticalLossDb + margin);
        const remainingDb = r(availableBudgetDb - totalLossDb);
        const ok = totalLossDb <= availableBudgetDb;
        const el = net.elements.get(kp.element_id);

        paths.push({
          oltId: e.id,
          oltName: e.name,
          oltElementId: e.element_id,
          oltElementName: oltEl?.name ?? '',
          oltPort: p,
          launchDbm: r(launchDbm),
          targetType: kp.type,
          targetName: kp.name,
          targetKind: kp.type === 'splitter' ? `1:${kp.ratio}` : (kp.kind ?? 'Receptor'),
          elementId: kp.element_id,
          elementName: el?.name ?? '',
          elementType: el?.type ?? '',
          lat: el?.lat ?? null,
          lng: el?.lng ?? null,
          opticalLossDb,
          marginDb: r(margin),
          totalLossDb,
          availableBudgetDb,
          rxDbm,
          remainingDb,
          ok,
          cablesCount: res.cableIds.length,
        });
      }
    }
  }

  paths.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? 1 : -1;
    if (a.targetType !== b.targetType) return a.targetType === 'receptor' ? -1 : 1;
    return a.remainingDb - b.remainingDb;
  });

  const summary = {
    total: paths.length,
    okCount: paths.filter(p => p.ok).length,
    failCount: paths.filter(p => !p.ok).length,
    worstRxDbm: paths.length ? Math.min(...paths.map(p => p.rxDbm)) : null,
    worstLossDb: paths.length ? Math.max(...paths.map(p => p.totalLossDb)) : null,
    worstRemainingDb: paths.length ? Math.min(...paths.map(p => p.remainingDb)) : null,
  };

  return {
    ponClass: cls.name,
    txMinDbm: cls.txMin,
    rxSensDbm: cls.rxSens,
    availableBudgetDb,
    marginDb: r(margin),
    paths,
    summary,
  };
}

const UNIFILAR_NODE_TYPES = new Set(['NODO', 'CEO', 'CTO', 'CLIENTE']);

/**
 * Genera el modelo de diagrama unifilar de la red a partir de los elementos,
 * cables, hilos, splitters, equipos, conexiones y señal óptica calculada.
 */
export function buildUnifilar(net, { ponClass = 'GPON B+', marginDb = 3 } = {}) {
  const r = n => Math.round(n * 100) / 100;
  const signal = networkSignal(net);
  const budget = autoNetworkBudget(net, { ponClass, marginDb });

  // Elementos visibles en unifilar: estructurales + cámaras/postes con cable conectado directo
  const cableEndpointIds = new Set();
  for (const cab of net.cables.values()) {
    if (cab.from_element_id != null) cableEndpointIds.add(cab.from_element_id);
    if (cab.to_element_id != null) cableEndpointIds.add(cab.to_element_id);
  }
  const includedElements = new Map();
  for (const el of net.elements.values()) {
    if (UNIFILAR_NODE_TYPES.has(el.type) || cableEndpointIds.has(el.id)) {
      includedElements.set(el.id, el);
    }
  }

  // Índice de hilos conectados y por cable
  const usedFiberIds = new Set();
  const connectedEndKeys = new Set();
  for (const c of net.connections) {
    connectedEndKeys.add(endKey(c.a_kind, c.a_id, c.a_port));
    connectedEndKeys.add(endKey(c.b_kind, c.b_id, c.b_port));
    if (c.a_kind === 'fiber') usedFiberIds.add(c.a_id);
    if (c.b_kind === 'fiber') usedFiberIds.add(c.b_id);
  }

  const fibersByCable = new Map();
  for (const f of net.fibers.values()) {
    if (!fibersByCable.has(f.cable_id)) fibersByCable.set(f.cable_id, []);
    fibersByCable.get(f.cable_id).push(f);
  }
  for (const arr of fibersByCable.values()) arr.sort((a, b) => a.number - b.number);

  // Aristas (cables entre elementos incluidos)
  const edges = [];
  const outAdj = new Map();
  const undirAdj = new Map();
  const inDegree = new Map();
  for (const id of includedElements.keys()) {
    outAdj.set(id, []);
    undirAdj.set(id, []);
    inDegree.set(id, 0);
  }

  const sortedCables = [...net.cables.values()].sort((a, b) => a.id - b.id);
  for (const cab of sortedCables) {
    if (!includedElements.has(cab.from_element_id) || !includedElements.has(cab.to_element_id)) continue;
    const cFibers = fibersByCable.get(cab.id) || [];
    const fiberCount = cab.fiber_count ?? cFibers.length;
    const fibersPerTube = cab.fibers_per_tube ?? 12;
    let usedFibers = 0;
    let litFibers = 0;
    const activeFibers = [];
    const detailedFibers = [];
    for (const f of cFibers) {
      const sk = `fiber:${f.id}`;
      const isLit = signal.has(sk);
      const isUsed = usedFiberIds.has(f.id);
      const pwr = isLit ? signal.get(sk) : null;
      const tube = f.tube ?? (Math.floor((f.number - 1) / fibersPerTube) + 1);
      const fallbackColor = TIA_598[((f.number - 1) % 12 + 12) % 12].hex;
      if (isUsed) usedFibers++;
      if (isLit) litFibers++;
      if ((isLit || isUsed) && activeFibers.length < 8) {
        activeFibers.push({
          id: f.id,
          number: f.number,
          color: f.color || fallbackColor,
          powerDbm: pwr,
        });
      }
      detailedFibers.push({
        id: f.id,
        number: f.number,
        tube,
        color: f.color || fallbackColor,
        tubeColor: f.tube_color ?? null,
        used: isUsed,
        lit: isLit,
        powerDbm: pwr,
      });
    }
    const lengthM = Math.round(cab.length_m ?? 0);
    const att = cab.att ?? 0.35;
    edges.push({
      id: cab.id,
      name: cab.name,
      fromElementId: cab.from_element_id,
      toElementId: cab.to_element_id,
      fiberCount,
      fibersPerTube,
      usedFibers,
      litFibers,
      lengthM,
      lossDb: r((lengthM / 1000) * att),
      activeFibers,
      fibers: detailedFibers,
    });
    if (cab.from_element_id !== cab.to_element_id) {
      outAdj.get(cab.from_element_id).push(cab.to_element_id);
      undirAdj.get(cab.from_element_id).push(cab.to_element_id);
      undirAdj.get(cab.to_element_id).push(cab.from_element_id);
      inDegree.set(cab.to_element_id, (inDegree.get(cab.to_element_id) || 0) + 1);
    }
  }

  // Asignación jerárquica de columnas (layers) a prueba de ciclos
  const layerMap = new Map();
  const parentMap = new Map();
  const detachedSet = new Set();
  const isolatedSet = new Set();

  const bfsFromRoots = (roots, isDetached) => {
    const queue = [];
    for (const rootId of roots) {
      if (layerMap.has(rootId)) continue;
      layerMap.set(rootId, 0);
      parentMap.set(rootId, []);
      if (isDetached) detachedSet.add(rootId);
      queue.push(rootId);
    }
    while (queue.length) {
      const u = queue.shift();
      const curLayer = layerMap.get(u);
      const neighbors = [...outAdj.get(u), ...undirAdj.get(u)];
      for (const v of neighbors) {
        if (!layerMap.has(v)) {
          layerMap.set(v, curLayer + 1);
          parentMap.set(v, [u]);
          if (isDetached) detachedSet.add(v);
          queue.push(v);
        } else if (layerMap.get(v) > curLayer) {
          const ps = parentMap.get(v);
          if (!ps.includes(u)) ps.push(u);
        }
      }
    }
  };

  const connectedIds = [...includedElements.keys()]
    .filter(id => (undirAdj.get(id)?.length ?? 0) > 0)
    .sort((a, b) => a - b);

  for (const id of includedElements.keys()) {
    if ((undirAdj.get(id)?.length ?? 0) === 0) {
      isolatedSet.add(id);
      layerMap.set(id, 0);
      parentMap.set(id, []);
    }
  }

  const nodoRoots = connectedIds.filter(id => includedElements.get(id)?.type === 'NODO');
  if (nodoRoots.length) {
    bfsFromRoots(nodoRoots, false);
  } else {
    const zeroInRoots = connectedIds.filter(id => (inDegree.get(id) || 0) === 0);
    bfsFromRoots(zeroInRoots.length ? zeroInRoots : connectedIds.slice(0, 1), false);
  }

  // Componentes restantes no alcanzados desde los nodos principales
  for (const id of connectedIds) {
    if (layerMap.has(id)) continue;
    const zeroIn = connectedIds.filter(x => !layerMap.has(x) && (inDegree.get(x) || 0) === 0);
    bfsFromRoots([zeroIn[0] ?? id], true);
  }

  // Orden vertical dentro de cada columna usando baricentro de padres
  const columns = new Map();
  for (const id of includedElements.keys()) {
    const layer = layerMap.get(id) ?? 0;
    if (!columns.has(layer)) columns.set(layer, []);
    columns.get(layer).push(id);
  }
  const orderMap = new Map();
  const maxLayer = columns.size ? Math.max(...columns.keys()) : 0;
  for (let l = 0; l <= maxLayer; l++) {
    const col = columns.get(l) || [];
    col.sort((a, b) => {
      const pa = (parentMap.get(a) || []).map(p => orderMap.get(p)).filter(x => x !== undefined);
      const pb = (parentMap.get(b) || []).map(p => orderMap.get(p)).filter(x => x !== undefined);
      const ba = pa.length ? pa.reduce((s, x) => s + x, 0) / pa.length : Number.POSITIVE_INFINITY;
      const bb = pb.length ? pb.reduce((s, x) => s + x, 0) / pb.length : Number.POSITIVE_INFINITY;
      if (ba !== bb) return ba - bb;
      const da = detachedSet.has(a) || isolatedSet.has(a) ? 1 : 0;
      const db = detachedSet.has(b) || isolatedSet.has(b) ? 1 : 0;
      if (da !== db) return da - db;
      return a - b;
    });
    col.forEach((id, idx) => orderMap.set(id, idx));
  }

  // Detalle interno por elemento
  const eqByEl = new Map();
  for (const e of net.equipment.values()) {
    if (!eqByEl.has(e.element_id)) eqByEl.set(e.element_id, []);
    eqByEl.get(e.element_id).push(e);
  }
  const splByEl = new Map();
  for (const s of net.splitters.values()) {
    if (!splByEl.has(s.element_id)) splByEl.set(s.element_id, []);
    splByEl.get(s.element_id).push(s);
  }

  const describeEnd = (kind, id, port) => {
    if (kind === 'fiber') {
      const f = net.fibers.get(id);
      const cab = f && net.cables.get(f.cable_id);
      const perTube = cab?.fibers_per_tube ?? 12;
      const num = f?.number ?? id;
      const tube = f?.tube ?? (Math.floor((num - 1) / perTube) + 1);
      const col = f?.color || TIA_598[((num - 1) % 12 + 12) % 12].hex;
      return {
        label: cab ? `${cab.name} T${tube}·F${num}` : `Hilo #${id}`,
        color: col,
      };
    }
    if (kind === 'splitter_in') {
      const s = net.splitters.get(id);
      return { label: s ? `${s.name} IN` : `Splitter #${id}`, color: '#0f172a' };
    }
    if (kind === 'splitter_out') {
      const s = net.splitters.get(id);
      const col = TIA_598[((port - 1) % 12 + 12) % 12].hex;
      return { label: s ? `${s.name} S${port}` : `Salida #${id}:${port}`, color: col };
    }
    const e = net.equipment.get(id);
    if (!e) return { label: `Equipo #${id}`, color: '#475569' };
    if (e.kind === 'OLT') {
      const portsPerSlot = e.ports || 12;
      const col = TIA_598[(((port - 1) % portsPerSlot) % 12 + 12) % 12].hex;
      return { label: `${e.name} PON ${port}`, color: col };
    }
    if (e.kind === 'ODF') {
      const side = port > 1000 ? `B${port - 1000}` : `A${port}`;
      return { label: `${e.name} ${side}`, color: '#0284c7' };
    }
    return { label: e.name, color: '#ea580c' };
  };

  const classifyRole = (c) => {
    if (c.a_kind === 'fiber' && c.b_kind === 'fiber') return 'continuity';
    if (c.a_kind === 'splitter_in' || c.b_kind === 'splitter_in') return 'splitter_in';
    if (c.a_kind === 'splitter_out' || c.b_kind === 'splitter_out') return 'splitter_out';
    const eqA = c.a_kind === 'equipment' ? net.equipment.get(c.a_id) : null;
    const eqB = c.b_kind === 'equipment' ? net.equipment.get(c.b_id) : null;
    if ((eqA && RECEIVER_KINDS.has(eqA.kind)) || (eqB && RECEIVER_KINDS.has(eqB.kind))) return 'receiver';
    return 'equipment';
  };

  const nodes = [...includedElements.values()]
    .sort((a, b) => {
      const la = layerMap.get(a.id) ?? 0;
      const lb = layerMap.get(b.id) ?? 0;
      if (la !== lb) return la - lb;
      return (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0);
    })
    .map(el => {
      const eqs = (eqByEl.get(el.id) || []).slice().sort((a, b) => a.id - b.id).map(e => {
        const totalPorts = e.kind === 'OLT' ? (e.slots || 1) * (e.ports || 1) : e.kind === 'ODF' ? (e.ports || 1) : 1;
        const activePorts = [];
        for (let p = 1; p <= totalPorts; p++) {
          if (connectedEndKeys.has(`eq:${e.id}:${p}`) || (e.kind === 'ODF' && connectedEndKeys.has(`eq:${e.id}:${1000 + p}`))) {
            activePorts.push(p);
          }
        }
        const rawLaunch = Number(e.properties?.potencia_dbm ?? DEFAULT_LAUNCH_DBM);
        const launchDbm = e.kind === 'OLT' ? r(Number.isFinite(rawLaunch) ? rawLaunch : DEFAULT_LAUNCH_DBM) : null;
        const rxDbm = RECEIVER_KINDS.has(e.kind) ? (signal.get(`eq:${e.id}:1`) ?? null) : null;
        return {
          id: e.id,
          kind: e.kind,
          name: e.name,
          slots: e.slots || 1,
          ports: e.ports || 1,
          launchDbm,
          connectedPorts: activePorts.length,
          activePorts,
          rxDbm,
        };
      });

      const spls = (splByEl.get(el.id) || []).slice().sort((a, b) => (a.level - b.level) || (a.id - b.id)).map(s => {
        const inputDbm = signal.get(`spl_in:${s.id}`) ?? null;
        const outputDbm = inputDbm != null ? r(inputDbm - (SPLITTER_LOSS_DB[s.ratio] ?? 0)) : null;
        const usedPortNumbers = [];
        for (let p = 1; p <= s.ratio; p++) {
          if (connectedEndKeys.has(`spl_out:${s.id}:${p}`)) usedPortNumbers.push(p);
        }
        return {
          id: s.id,
          name: s.name,
          ratio: s.ratio,
          level: s.level,
          inputDbm,
          outputDbm,
          usedOutputs: usedPortNumbers.length,
          usedPortNumbers,
        };
      });

      const elConns = net.connections
        .filter(c => c.element_id === el.id)
        .slice()
        .sort((a, b) => a.id - b.id);
      const fusions = elConns.filter(c => c.kind === 'fusion').length;
      const connectors = elConns.filter(c => c.kind === 'conector').length;
      const continuities = elConns.filter(c => c.a_kind === 'fiber' && c.b_kind === 'fiber').length;

      const detailedConnections = elConns.map(c => {
        const aEnd = describeEnd(c.a_kind, c.a_id, c.a_port);
        const bEnd = describeEnd(c.b_kind, c.b_id, c.b_port);
        const ak = endKey(c.a_kind, c.a_id, c.a_port);
        const bk = endKey(c.b_kind, c.b_id, c.b_port);
        return {
          id: c.id,
          a_kind: c.a_kind,
          a_id: c.a_id,
          a_port: c.a_port,
          b_kind: c.b_kind,
          b_id: c.b_id,
          b_port: c.b_port,
          kind: c.kind,
          isContinuity: c.a_kind === 'fiber' && c.b_kind === 'fiber',
          role: classifyRole(c),
          aLabel: aEnd.label,
          bLabel: bEnd.label,
          aColor: aEnd.color,
          bColor: bEnd.color,
          powerDbm: signal.get(ak) ?? signal.get(bk) ?? null,
        };
      });

      const rxCandidates = [
        ...eqs.map(e => e.rxDbm).filter(v => v != null),
        ...spls.map(s => s.outputDbm).filter(v => v != null),
      ];
      const oltLaunch = eqs.find(e => e.kind === 'OLT')?.launchDbm ?? null;
      const rxDbm = rxCandidates.length ? Math.min(...rxCandidates) : oltLaunch;

      const elPaths = budget.paths.filter(p => p.elementId === el.id);
      const budgetOk = elPaths.length ? elPaths.every(p => p.ok) : null;

      return {
        id: el.id,
        type: el.type,
        name: el.name,
        status: el.status ?? 'implantado',
        layer: layerMap.get(el.id) ?? 0,
        order: orderMap.get(el.id) ?? 0,
        detached: detachedSet.has(el.id),
        isolated: isolatedSet.has(el.id),
        equipment: eqs,
        splitters: spls,
        fusions,
        connectors,
        continuities,
        connections: detailedConnections,
        rxDbm,
        budgetOk,
      };
    });

  // Recorridos por cada puerto PON de OLT activo
  const oltPorts = [];
  for (const e of [...net.equipment.values()].sort((a, b) => a.id - b.id)) {
    if (e.kind !== 'OLT') continue;
    const totalPorts = (e.slots || 1) * (e.ports || 1);
    const oltEl = net.elements.get(e.element_id);
    const rawLaunch = Number(e.properties?.potencia_dbm ?? DEFAULT_LAUNCH_DBM);
    const launchDbm = r(Number.isFinite(rawLaunch) ? rawLaunch : DEFAULT_LAUNCH_DBM);
    for (let p = 1; p <= totalPorts; p++) {
      const startKey = `eq:${e.id}:${p}`;
      if (!net.adj.has(startKey)) continue;
      const res = illuminate(net, startKey, { direction: 'down', launchDbm });
      oltPorts.push({
        key: `${e.id}:${p}`,
        oltId: e.id,
        oltName: e.name,
        elementId: e.element_id,
        elementName: oltEl?.name ?? '',
        port: p,
        launchDbm,
        litElementIds: res.elementIds,
        litCableIds: res.cableIds,
        litFiberIds: res.fiberIds,
        litConnectionIds: res.connections,
      });
    }
  }

  return {
    nodes,
    edges,
    oltPorts,
    summary: {
      elements: nodes.length,
      cables: edges.length,
      totalLengthM: edges.reduce((s, e) => s + e.lengthM, 0),
      totalFibers: edges.reduce((s, e) => s + e.fiberCount, 0),
      usedFibers: edges.reduce((s, e) => s + e.usedFibers, 0),
      litFibers: edges.reduce((s, e) => s + e.litFibers, 0),
      splitters: nodes.reduce((s, n) => s + n.splitters.length, 0),
      fusions: nodes.reduce((s, n) => s + n.fusions, 0),
      connectors: nodes.reduce((s, n) => s + n.connectors, 0),
      continuities: nodes.reduce((s, n) => s + n.continuities, 0),
      ponClass: budget.ponClass,
      availableBudgetDb: budget.availableBudgetDb,
      okPaths: budget.summary.okCount,
      failPaths: budget.summary.failCount,
    },
  };
}

export { endKey };
