export const PROJECT_FILE_FORMAT = 'fttx-project';
export const PROJECT_FILE_VERSION = 1;

const VALID_ELEMENT_TYPES = new Set(['NODO', 'CEO', 'CTO', 'POSTE', 'CAMARA', 'CLIENTE']);
const VALID_CONN_KINDS = new Set(['fiber', 'splitter_in', 'splitter_out', 'equipment']);

export function slugifyProjectName(name) {
  const clean = String(name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'proyecto-fttx';
}

export function buildProjectSnapshot({
  project,
  elements = [],
  cables = [],
  fibers = [],
  splitters = [],
  equipment = [],
  connections = [],
  clients = [],
  settings = {},
}) {
  const fibersByCable = new Map();
  for (const f of fibers) {
    const cid = Number(f.cable_id);
    if (!fibersByCable.has(cid)) fibersByCable.set(cid, []);
    fibersByCable.get(cid).push({
      id: Number(f.id),
      number: Number(f.number),
      tube: Number(f.tube),
      color: String(f.color),
      tube_color: String(f.tube_color),
      status: String(f.status || 'libre'),
    });
  }
  for (const list of fibersByCable.values()) {
    list.sort((a, b) => a.number - b.number);
  }

  return {
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    exportedAt: new Date().toISOString(),
    project: {
      name: String(project?.name || 'Proyecto FTTx'),
      description: String(project?.description || ''),
    },
    settings: settings && typeof settings === 'object' && !Array.isArray(settings) ? { ...settings } : {},
    elements: elements.map((e) => ({
      id: Number(e.id),
      type: String(e.type),
      name: String(e.name),
      status: String(e.status || 'no_implantado'),
      properties: e.properties && typeof e.properties === 'object' ? e.properties : {},
      lat: Number(e.lat),
      lng: Number(e.lng),
    })),
    cables: cables.map((c) => {
      const id = Number(c.id);
      const coords = Array.isArray(c.coordinates)
        ? c.coordinates
        : Array.isArray(c.geometry?.coordinates)
          ? c.geometry.coordinates
          : [];
      const inlineFibers = Array.isArray(c.fibers) ? c.fibers : fibersByCable.get(id) || [];
      return {
        id,
        name: String(c.name),
        fiber_count: Number(c.fiber_count),
        fibers_per_tube: Number(c.fibers_per_tube || 12),
        from_element_id: c.from_element_id != null ? Number(c.from_element_id) : null,
        to_element_id: c.to_element_id != null ? Number(c.to_element_id) : null,
        attenuation_db_km: c.attenuation_db_km != null ? Number(c.attenuation_db_km) : 0.35,
        slack_m: c.slack_m != null ? Number(c.slack_m) : 0,
        status: String(c.status || 'no_implantado'),
        properties: c.properties && typeof c.properties === 'object' ? c.properties : {},
        coordinates: coords.map(([lng, lat]) => [Number(lng), Number(lat)]),
        fibers: inlineFibers.map((f) => ({
          id: Number(f.id),
          number: Number(f.number),
          tube: Number(f.tube),
          color: String(f.color),
          tube_color: String(f.tube_color),
          status: String(f.status || 'libre'),
        })),
      };
    }),
    splitters: splitters.map((s) => ({
      id: Number(s.id),
      element_id: Number(s.element_id),
      name: String(s.name),
      ratio: Number(s.ratio),
      level: Number(s.level ?? 1),
      connectorized: Boolean(s.connectorized),
      allows_client: s.allows_client !== undefined ? Boolean(s.allows_client) : true,
      diagram_x: Number(s.diagram_x ?? s.x ?? 0),
      diagram_y: Number(s.diagram_y ?? s.y ?? 0),
    })),
    equipment: equipment.map((q) => ({
      id: Number(q.id),
      element_id: Number(q.element_id),
      kind: String(q.kind),
      name: String(q.name),
      slots: Number(q.slots ?? 1),
      ports: Number(q.ports ?? 1),
      properties: q.properties && typeof q.properties === 'object' ? q.properties : {},
      diagram_x: Number(q.diagram_x ?? q.x ?? 0),
      diagram_y: Number(q.diagram_y ?? q.y ?? 0),
    })),
    connections: connections.map((cn) => ({
      id: Number(cn.id),
      element_id: Number(cn.element_id),
      a_kind: String(cn.a_kind),
      a_id: Number(cn.a_id),
      a_port: Number(cn.a_port ?? 0),
      b_kind: String(cn.b_kind),
      b_id: Number(cn.b_id),
      b_port: Number(cn.b_port ?? 0),
      kind: String(cn.kind || 'fusion'),
      tray: cn.tray != null ? Number(cn.tray) : null,
      loss_db: cn.loss_db != null ? Number(cn.loss_db) : null,
    })),
    clients: clients.map((cl) => ({
      id: Number(cl.id),
      name: String(cl.name),
      address: cl.address != null ? String(cl.address) : null,
      external_id: cl.external_id != null ? String(cl.external_id) : null,
      element_id: cl.element_id != null ? Number(cl.element_id) : null,
      splitter_id: cl.splitter_id != null ? Number(cl.splitter_id) : null,
      port: cl.port != null ? Number(cl.port) : null,
      status: String(cl.status || 'activo'),
      lat: Number(cl.lat),
      lng: Number(cl.lng),
    })),
  };
}

export function validateProjectSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'El archivo de proyecto debe ser un objeto JSON válido' };
  }
  if (raw.format !== PROJECT_FILE_FORMAT) {
    return { ok: false, error: 'Formato de archivo no válido (se esperaba fttx-project)' };
  }
  if (Number(raw.version) !== PROJECT_FILE_VERSION) {
    return { ok: false, error: `Versión de proyecto no soportada: ${raw.version}` };
  }

  for (const key of ['elements', 'cables', 'splitters', 'equipment', 'connections', 'clients']) {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) {
      return { ok: false, error: `El campo "${key}" debe ser un arreglo` };
    }
  }
  if (!Array.isArray(raw.elements) || !Array.isArray(raw.cables)) {
    return { ok: false, error: 'El proyecto debe incluir los arreglos "elements" y "cables"' };
  }

  const normalizedElements = [];
  for (let i = 0; i < raw.elements.length; i++) {
    const el = raw.elements[i];
    if (!el || typeof el !== 'object') return { ok: false, error: `Elemento #${i + 1} inválido` };
    const type = String(el.type || '');
    const name = String(el.name || '').trim();
    const lat = Number(el.lat);
    const lng = Number(el.lng);
    if (!VALID_ELEMENT_TYPES.has(type)) {
      return { ok: false, error: `Elemento #${i + 1}: tipo inválido "${el.type}"` };
    }
    if (!name) return { ok: false, error: `Elemento #${i + 1}: falta nombre` };
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return { ok: false, error: `Elemento "${name}": coordenadas inválidas` };
    }
    normalizedElements.push({
      id: Number(el.id ?? i + 1),
      type,
      name,
      status: String(el.status || 'no_implantado'),
      properties: el.properties && typeof el.properties === 'object' ? el.properties : {},
      lat,
      lng,
    });
  }

  const normalizedCables = [];
  for (let i = 0; i < raw.cables.length; i++) {
    const cab = raw.cables[i];
    if (!cab || typeof cab !== 'object') return { ok: false, error: `Cable #${i + 1} inválido` };
    const name = String(cab.name || '').trim();
    const fiberCount = Number(cab.fiber_count);
    const rawCoords = Array.isArray(cab.coordinates)
      ? cab.coordinates
      : Array.isArray(cab.geometry?.coordinates)
        ? cab.geometry.coordinates
        : null;
    if (!name) return { ok: false, error: `Cable #${i + 1}: falta nombre` };
    if (!Number.isInteger(fiberCount) || fiberCount < 1 || fiberCount > 288) {
      return { ok: false, error: `Cable "${name}": fiber_count inválido` };
    }
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
      return { ok: false, error: `Cable "${name}": requiere al menos 2 coordenadas` };
    }
    const coordinates = [];
    for (const pt of rawCoords) {
      if (!Array.isArray(pt) || pt.length < 2) {
        return { ok: false, error: `Cable "${name}": coordenada inválida` };
      }
      const lng = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        return { ok: false, error: `Cable "${name}": coordenada no numérica` };
      }
      coordinates.push([lng, lat]);
    }
    normalizedCables.push({
      id: Number(cab.id ?? i + 1),
      name,
      fiber_count: fiberCount,
      fibers_per_tube: Number.isInteger(Number(cab.fibers_per_tube)) && Number(cab.fibers_per_tube) > 0
        ? Number(cab.fibers_per_tube)
        : 12,
      from_element_id: cab.from_element_id != null ? Number(cab.from_element_id) : null,
      to_element_id: cab.to_element_id != null ? Number(cab.to_element_id) : null,
      attenuation_db_km: Number.isFinite(Number(cab.attenuation_db_km)) ? Number(cab.attenuation_db_km) : 0.35,
      slack_m: Number.isFinite(Number(cab.slack_m)) ? Math.max(0, Number(cab.slack_m)) : 0,
      status: String(cab.status || 'no_implantado'),
      properties: cab.properties && typeof cab.properties === 'object' ? cab.properties : {},
      coordinates,
      fibers: Array.isArray(cab.fibers) ? cab.fibers : [],
    });
  }

  return {
    ok: true,
    data: {
      format: PROJECT_FILE_FORMAT,
      version: PROJECT_FILE_VERSION,
      exportedAt: raw.exportedAt || new Date().toISOString(),
      project: {
        name: String(raw.project?.name || '').trim() || 'Proyecto importado',
        description: String(raw.project?.description || ''),
      },
      settings: raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings) ? { ...raw.settings } : {},
      elements: normalizedElements,
      cables: normalizedCables,
      splitters: Array.isArray(raw.splitters) ? raw.splitters : [],
      equipment: Array.isArray(raw.equipment) ? raw.equipment : [],
      connections: Array.isArray(raw.connections) ? raw.connections : [],
      clients: Array.isArray(raw.clients) ? raw.clients : [],
    },
  };
}

export function remapConnectionEndpoint(kind, oldId, maps = {}) {
  const id = Number(oldId);
  if (!Number.isFinite(id)) return null;
  if (kind === 'fiber') return maps.fiberId?.get(id) ?? null;
  if (kind === 'splitter_in' || kind === 'splitter_out') return maps.splitterId?.get(id) ?? null;
  if (kind === 'equipment') return maps.equipmentId?.get(id) ?? null;
  return null;
}

export function remapConnections(connections = [], maps = {}) {
  const out = [];
  for (const cn of connections) {
    if (!cn || !VALID_CONN_KINDS.has(cn.a_kind) || !VALID_CONN_KINDS.has(cn.b_kind)) continue;
    const element_id = maps.elementId?.get(Number(cn.element_id)) ?? null;
    const a_id = remapConnectionEndpoint(cn.a_kind, cn.a_id, maps);
    const b_id = remapConnectionEndpoint(cn.b_kind, cn.b_id, maps);
    if (element_id == null || a_id == null || b_id == null) continue;
    out.push({
      element_id,
      a_kind: cn.a_kind,
      a_id,
      a_port: Number(cn.a_port ?? 0),
      b_kind: cn.b_kind,
      b_id,
      b_port: Number(cn.b_port ?? 0),
      kind: cn.kind === 'conector' ? 'conector' : 'fusion',
      tray: cn.tray != null && Number.isFinite(Number(cn.tray)) ? Number(cn.tray) : null,
      loss_db: cn.loss_db != null && Number.isFinite(Number(cn.loss_db)) ? Number(cn.loss_db) : null,
    });
  }
  return out;
}
