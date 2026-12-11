import { query } from '../db.js';
import { linkBudget, PON_CLASSES, SPLITTER_LOSS_DB } from '../budget.js';
import { loadNetwork, autoNetworkBudget, buildUnifilar } from '../light.js';
import { slugifyProjectName } from '../projects.js';
import {
  clearCoverageCache,
  computePointCoverageArea,
  DEFAULT_PROJECT_SETTINGS,
  evaluateViability,
  normalizeOsrmUrl,
  normalizeProjectSettings,
  probeOsrmStatus,
} from '../coverage.js';
import {
  buildInventory,
  inventoryToCsv,
  normalizeInventoryScope,
  normalizeStockMap,
} from '../inventory.js';

async function loadInventoryRaw(projectId) {
  const [els, cabs, spls, conns, eqs, stockRows] = await Promise.all([
    query(`SELECT id, type, name, status FROM elements WHERE project_id = $1 ORDER BY type, id`, [projectId]),
    query(
      `SELECT id, name, fiber_count, status, slack_m::float8 AS slack_m,
              from_element_id, to_element_id,
              ROUND(ST_Length(geom::geography)::numeric, 2)::float8 AS length_m
         FROM cables WHERE project_id = $1 ORDER BY fiber_count, id`,
      [projectId],
    ),
    query(
      `SELECT s.id, s.element_id, s.name, s.ratio, s.connectorized
         FROM splitters s JOIN elements e ON e.id = s.element_id
        WHERE e.project_id = $1 ORDER BY s.id`,
      [projectId],
    ),
    query(
      `SELECT cn.id, cn.element_id, cn.kind
         FROM connections cn JOIN elements e ON e.id = cn.element_id
        WHERE e.project_id = $1 ORDER BY cn.id`,
      [projectId],
    ),
    query(
      `SELECT q.id, q.element_id, q.kind, q.name
         FROM equipment q JOIN elements e ON e.id = q.element_id
        WHERE e.project_id = $1 ORDER BY q.id`,
      [projectId],
    ),
    query(
      `SELECT value FROM project_settings WHERE project_id = $1 AND key = 'inventory_stock'`,
      [projectId],
    ).catch(() => ({ rows: [] })),
  ]);
  return {
    raw: {
      elements: els.rows,
      cables: cabs.rows,
      splitters: spls.rows,
      connections: conns.rows,
      equipment: eqs.rows,
    },
    stock: normalizeStockMap(stockRows.rows?.[0]?.value),
  };
}

async function loadProjectSettings(projectId) {
  try {
    const { rows } = await query(
      `SELECT value FROM project_settings WHERE project_id = $1 AND key = 'project'`,
      [projectId],
    );
    return normalizeProjectSettings(rows[0]?.value || DEFAULT_PROJECT_SETTINGS);
  } catch {
    return { ...DEFAULT_PROJECT_SETTINGS };
  }
}

function mergeCoverageQuery(baseSettings, q = {}) {
  return normalizeProjectSettings({
    maxDropDistanceM: q.radius !== undefined ? q.radius : baseSettings.maxDropDistanceM,
    dropMarginM: q.margin !== undefined ? q.margin : baseSettings.dropMarginM,
    streetCorridorWidthM: q.corridor !== undefined ? q.corridor : baseSettings.streetCorridorWidthM,
    coverageMode: q.mode !== undefined ? q.mode : baseSettings.coverageMode,
    poleMaxSpanM: q.poleMaxSpan !== undefined ? q.poleMaxSpan : baseSettings.poleMaxSpanM,
  });
}

const CTO_CAPACITY_SQL = `
  COALESCE((SELECT SUM(s.ratio) FROM splitters s WHERE s.element_id = e.id
             AND s.allows_client = true
             AND s.level = (SELECT MAX(level) FROM splitters WHERE element_id = e.id AND allows_client = true)), 0)::int AS capacity,
  GREATEST(
    (SELECT COUNT(*) FROM clients c WHERE c.element_id = e.id),
    (SELECT COUNT(DISTINCT CASE WHEN cn.a_kind = 'splitter_out' THEN cn.a_id || ':' || cn.a_port ELSE cn.b_id || ':' || cn.b_port END)
       FROM connections cn
       JOIN splitters sp ON sp.id = CASE WHEN cn.a_kind = 'splitter_out' THEN cn.a_id ELSE cn.b_id END
      WHERE cn.element_id = e.id AND sp.allows_client = true
        AND (cn.a_kind = 'splitter_out' OR cn.b_kind = 'splitter_out'))
  )::int AS used
`;

async function mapPool(items, concurrency, worker) {
  const out = new Array(items.length);
  let next = 0;
  const run = async () => {
    for (;;) {
      const idx = next++;
      if (idx >= items.length) break;
      out[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return out;
}

export default async function analysisRoutes(app) {
  // Configuración estándar de cobertura / viabilidad del proyecto
  app.get('/settings', async (req) => {
    const settings = await loadProjectSettings(req.projectId);
    return { ...settings, osrmConfigured: Boolean(normalizeOsrmUrl(process.env.OSRM_URL)) };
  });

  app.patch('/settings', {
    schema: {
      body: {
        type: 'object',
        properties: {
          maxDropDistanceM: { type: 'number', minimum: 20, maximum: 2000 },
          dropMarginM: { type: 'number', minimum: 0, maximum: 200 },
          streetCorridorWidthM: { type: 'number', minimum: 5, maximum: 60 },
          coverageMode: { type: 'string', enum: ['streets', 'poles', 'straight'] },
          poleMaxSpanM: { type: 'number', minimum: 10, maximum: 500 },
        },
      },
    },
  }, async (req) => {
    const cur = await loadProjectSettings(req.projectId);
    const next = normalizeProjectSettings({ ...cur, ...(req.body || {}) });
    await query(
      `INSERT INTO project_settings (project_id, key, value, updated_at)
       VALUES ($1, 'project', $2::jsonb, now())
       ON CONFLICT (project_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [req.projectId, JSON.stringify(next)],
    );
    clearCoverageCache();
    return { ...next, osrmConfigured: Boolean(normalizeOsrmUrl(process.env.OSRM_URL)) };
  });

  // Diagnóstico vivo de conectividad OSRM (/route y /table)
  app.get('/osrm/status', async (req) => {
    let origin = null;
    const qLat = Number(req.query?.lat);
    const qLng = Number(req.query?.lng);
    if (Number.isFinite(qLat) && Number.isFinite(qLng)) {
      origin = { lat: qLat, lng: qLng };
    } else if (process.env.MAP_CENTER) {
      const parts = process.env.MAP_CENTER.split(',').map(Number);
      if (Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        origin = { lat: parts[0], lng: parts[1] };
      }
    }
    if (!origin) {
      try {
        const { rows } = await query(
          `SELECT ST_Y(geom) AS lat, ST_X(geom) AS lng FROM elements WHERE project_id = $1 LIMIT 1`,
          [req.projectId],
        );
        if (rows[0] && Number.isFinite(rows[0].lat) && Number.isFinite(rows[0].lng)) {
          origin = { lat: rows[0].lat, lng: rows[0].lng };
        }
      } catch { /* fallback to default */ }
    }
    if (!origin) origin = { lat: 10.1381, lng: -64.7079 };
    return probeOsrmStatus({ osrmUrl: process.env.OSRM_URL, origin });
  });

  // Presupuesto óptico manual
  app.post('/budget', async (req, reply) => {
    try {
      return linkBudget(req.body || {});
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
  });

  // Presupuesto óptico automático calculado desde todas las OLT conectadas del proyecto
  app.get('/budget/auto', async (req, reply) => {
    try {
      const ponClass = req.query?.ponClass || 'GPON B+';
      const marginDb = req.query?.marginDb !== undefined ? Number(req.query.marginDb) : 3;
      const net = await loadNetwork(req.projectId);
      return autoNetworkBudget(net, { ponClass, marginDb });
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
  });

  // Diagrama unifilar generado automáticamente desde cables, equipos, splitters y conexiones del proyecto
  app.get('/unifilar', async (req, reply) => {
    try {
      const ponClass = req.query?.ponClass || 'GPON B+';
      const marginDb = req.query?.marginDb !== undefined ? Number(req.query.marginDb) : 3;
      const net = await loadNetwork(req.projectId);
      return buildUnifilar(net, { ponClass, marginDb });
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
  });

  app.get('/budget/params', async () => ({ ponClasses: PON_CLASSES, splitterLossDb: SPLITTER_LOSS_DB }));

  // Viabilidad de cobertura por calles (OSRM) / postes / recta + polígono isodistancia
  app.get('/coverage', {
    schema: {
      querystring: {
        type: 'object',
        required: ['lat', 'lng'],
        properties: {
          lat: { type: 'number' },
          lng: { type: 'number' },
          radius: { type: 'number' },
          margin: { type: 'number' },
          corridor: { type: 'number' },
          mode: { type: 'string', enum: ['streets', 'poles', 'straight'] },
          poleMaxSpan: { type: 'number' },
          includePolygon: { type: 'boolean', default: true },
        },
      },
    },
  }, async (req) => {
    const base = await loadProjectSettings(req.projectId);
    const settings = mergeCoverageQuery(base, req.query);
    const { lat, lng, includePolygon = true } = req.query;

    const { rows: candidates } = await query(
      `WITH p AS (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS g)
       SELECT e.id, e.name, e.status, ST_X(e.geom) AS lng, ST_Y(e.geom) AS lat,
              ${CTO_CAPACITY_SQL}
         FROM elements e, p
        WHERE e.project_id = $4 AND e.type = 'CTO' AND ST_DWithin(e.geom::geography, p.g, $3)`,
      [lng, lat, settings.maxDropDistanceM, req.projectId],
    );

    let poles = [];
    if (settings.coverageMode === 'poles') {
      const { rows } = await query(
        `WITH p AS (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS g)
         SELECT id, name, ST_X(geom) AS lng, ST_Y(geom) AS lat
           FROM elements, p
          WHERE project_id = $4 AND type = 'POSTE' AND ST_DWithin(geom::geography, p.g, $3)
          LIMIT 2500`,
        [lng, lat, settings.maxDropDistanceM + 200, req.projectId],
      );
      poles = rows;
    }

    return evaluateViability({
      origin: { lat, lng },
      candidates,
      poles,
      settings,
      osrmUrl: process.env.OSRM_URL,
      includePolygon,
      logger: req.log,
    });
  });

  // Área de cobertura por calles para una NAP específica (u otro elemento)
  app.get('/elements/:id/coverage', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          radius: { type: 'number' },
          margin: { type: 'number' },
          corridor: { type: 'number' },
          mode: { type: 'string', enum: ['streets', 'poles', 'straight'] },
          poleMaxSpan: { type: 'number' },
        },
      },
    },
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const { rows } = await query(
      `SELECT e.id, e.type, e.name, e.status, ST_X(e.geom) AS lng, ST_Y(e.geom) AS lat,
              ${CTO_CAPACITY_SQL}
         FROM elements e WHERE e.id = $1 AND e.project_id = $2`,
      [id, req.projectId],
    );
    const el = rows[0];
    if (!el) return reply.code(404).send({ error: 'Elemento no encontrado' });

    const base = await loadProjectSettings(req.projectId);
    const settings = mergeCoverageQuery(base, req.query);
    let poles = [];
    if (settings.coverageMode === 'poles') {
      const pr = await query(
        `WITH p AS (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS g)
         SELECT id, name, ST_X(geom) AS lng, ST_Y(geom) AS lat
           FROM elements, p
          WHERE project_id = $4 AND type = 'POSTE' AND ST_DWithin(geom::geography, p.g, $3)
          LIMIT 2500`,
        [el.lng, el.lat, settings.maxDropDistanceM + 200, req.projectId],
      );
      poles = pr.rows;
    }

    const area = await computePointCoverageArea({
      origin: { lat: el.lat, lng: el.lng },
      poles,
      settings,
      osrmUrl: process.env.OSRM_URL,
      logger: req.log,
    });
    const free = Math.max((el.capacity ?? 0) - (el.used ?? 0), 0);
    return {
      element: { ...el, free },
      ...area,
    };
  });

  // Polígonos de cobertura por calles de todas las NAPs (CTO) del proyecto
  app.get('/coverage/naps', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          radius: { type: 'number' },
          margin: { type: 'number' },
          corridor: { type: 'number' },
          mode: { type: 'string', enum: ['streets', 'poles', 'straight'] },
          poleMaxSpan: { type: 'number' },
        },
      },
    },
  }, async (req) => {
    const base = await loadProjectSettings(req.projectId);
    const settings = mergeCoverageQuery(base, req.query);
    const { rows: allCtos } = await query(
      `SELECT e.id, e.name, e.status, ST_X(e.geom) AS lng, ST_Y(e.geom) AS lat,
              ${CTO_CAPACITY_SQL}
         FROM elements e
        WHERE e.project_id = $1 AND e.type = 'CTO'
        ORDER BY e.id
        LIMIT 101`,
      [req.projectId],
    );
    const truncated = allCtos.length > 100;
    const ctos = allCtos.slice(0, 100);

    let allPoles = [];
    if (settings.coverageMode === 'poles') {
      const pr = await query(
        `SELECT id, name, ST_X(geom) AS lng, ST_Y(geom) AS lat FROM elements WHERE project_id = $1 AND type = 'POSTE' LIMIT 5000`,
        [req.projectId],
      );
      allPoles = pr.rows;
    }

    const naps = await mapPool(ctos, 4, async (cto) => {
      const area = await computePointCoverageArea({
        origin: { lat: cto.lat, lng: cto.lng },
        poles: allPoles,
        settings,
        osrmUrl: process.env.OSRM_URL,
        logger: req.log,
      });
      const free = Math.max((cto.capacity ?? 0) - (cto.used ?? 0), 0);
      return {
        id: cto.id,
        name: cto.name,
        status: cto.status,
        lat: cto.lat,
        lng: cto.lng,
        capacity: cto.capacity,
        used: cto.used,
        free,
        methodUsed: area.methodUsed,
        fallbackReason: area.fallbackReason || null,
        polygon: area.polygon,
      };
    });

    const firstArea = naps[0];
    const normOsrm = Boolean(normalizeOsrmUrl(process.env.OSRM_URL));
    return {
      count: naps.length,
      truncated,
      radius: settings.maxDropDistanceM,
      dropMarginM: settings.dropMarginM,
      effectiveStreetM: Math.max(0, settings.maxDropDistanceM - settings.dropMarginM),
      streetCorridorWidthM: settings.streetCorridorWidthM,
      modeRequested: settings.coverageMode,
      methodUsed: firstArea?.methodUsed || (settings.coverageMode === 'straight' ? 'straight' : normOsrm ? 'osrm' : 'straight'),
      fallbackReason: firstArea?.fallbackReason
        || (!normOsrm && settings.coverageMode === 'streets'
          ? 'OSRM_URL no configurado; usando radio en línea recta'
          : null),
      naps,
    };
  });

  // Traza aguas abajo desde un hilo: sigue fusiones, cables y splitters hasta los extremos libres.
  app.get('/trace/fiber/:id', async (req, reply) => {
    const startId = Number(req.params.id);
    const [fibersR, connsR, splR, cabR] = await Promise.all([
      query(
        `SELECT f.id, f.cable_id, f.number, f.color
           FROM fibers f JOIN cables c ON c.id = f.cable_id WHERE c.project_id = $1`,
        [req.projectId],
      ),
      query(
        `SELECT c.*, e.name AS element_name FROM connections c
           JOIN elements e ON e.id = c.element_id WHERE e.project_id = $1`,
        [req.projectId],
      ),
      query(
        `SELECT s.id, s.name, s.ratio, s.element_id FROM splitters s
           JOIN elements e ON e.id = s.element_id WHERE e.project_id = $1`,
        [req.projectId],
      ),
      query(
        `SELECT c.id, c.name, c.from_element_id, c.to_element_id, c.attenuation_db_km::float8 AS att,
                ST_Length(c.geom::geography) AS length_m FROM cables c WHERE c.project_id = $1`,
        [req.projectId],
      ),
    ]);
    const fibers = new Map(fibersR.rows.map(f => [f.id, f]));
    const cables = new Map(cabR.rows.map(c => [c.id, c]));
    const splitters = new Map(splR.rows.map(s => [s.id, s]));
    if (!fibers.has(startId)) return reply.code(404).send({ error: 'Hilo no encontrado' });

    const key = (k, i, p) => `${k}:${i}:${p}`;
    const byEnd = new Map();
    for (const c of connsR.rows) {
      const a = key(c.a_kind, c.a_id, c.a_port);
      const b = key(c.b_kind, c.b_id, c.b_port);
      if (!byEnd.has(a)) byEnd.set(a, []);
      if (!byEnd.has(b)) byEnd.set(b, []);
      byEnd.get(a).push({ conn: c, other: [c.b_kind, c.b_id, c.b_port] });
      byEnd.get(b).push({ conn: c, other: [c.a_kind, c.a_id, c.a_port] });
    }

    const paths = [];
    const walk = (fiberId, steps, visitedConns) => {
      const f = fibers.get(fiberId);
      const cab = cables.get(f.cable_id);
      steps = [...steps, { type: 'cable', cable: cab.name, fiber: f.number, color: f.color, length_m: Math.round(cab.length_m) }];
      const next = (byEnd.get(key('fiber', fiberId, 0)) || []).filter(n => !visitedConns.has(n.conn.id));
      if (!next.length) { paths.push(steps); return; }
      for (const { conn, other } of next) {
        const visited = new Set(visitedConns).add(conn.id);
        const hop = { type: conn.kind, element: conn.element_name };
        const [k, i] = other;
        if (k === 'fiber') {
          walk(i, [...steps, hop], visited);
        } else if (k === 'splitter_in') {
          const s = splitters.get(i);
          for (let port = 1; port <= s.ratio; port++) {
            const outs = (byEnd.get(key('splitter_out', i, port)) || []).filter(n => !visited.has(n.conn.id));
            const sStep = { type: 'splitter', name: s.name, ratio: s.ratio, port };
            if (!outs.length) { paths.push([...steps, hop, sStep, { type: 'libre' }]); continue; }
            for (const o of outs) {
              if (o.other[0] === 'fiber') {
                walk(o.other[1], [...steps, hop, sStep, { type: o.conn.kind, element: o.conn.element_name }],
                  new Set(visited).add(o.conn.id));
              }
            }
          }
        } else {
          paths.push([...steps, hop]);
        }
      }
    };
    walk(startId, [], new Set());

    const ponClass = req.query.ponClass || 'GPON B+';
    return {
      start: fibers.get(startId),
      paths: paths.map(steps => {
        const lengthKm = steps.filter(s => s.type === 'cable').reduce((a, s) => a + s.length_m, 0) / 1000;
        let budget = null;
        try {
          budget = linkBudget({
            lengthKm,
            fusions: steps.filter(s => s.type === 'fusion').length,
            connectors: steps.filter(s => s.type === 'conector').length + 2,
            splitters: steps.filter(s => s.type === 'splitter').map(s => s.ratio),
            ponClass,
          });
        } catch { /* clase PON inválida */ }
        return { steps, lengthKm: Math.round(lengthKm * 1000) / 1000, budget };
      }),
    };
  });

  // Inventario / BOM de red con filtro por estado (toda la red / no implantados / implantados) y descuentos de almacén
  app.get('/inventory', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['all', 'no_implantado', 'implantado'] },
        },
      },
    },
  }, async (req) => {
    const scope = normalizeInventoryScope(req.query?.scope);
    const { raw, stock } = await loadInventoryRaw(req.projectId);
    return buildInventory(raw, { scope, stock });
  });

  app.patch('/inventory/stock', {
    schema: {
      body: {
        type: 'object',
        required: ['stock'],
        properties: {
          stock: { type: 'object' },
        },
      },
    },
  }, async (req) => {
    const clean = normalizeStockMap(req.body?.stock);
    await query(
      `INSERT INTO project_settings (project_id, key, value, updated_at)
       VALUES ($1, 'inventory_stock', $2::jsonb, now())
       ON CONFLICT (project_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [req.projectId, JSON.stringify(clean)],
    );
    return { stock: clean };
  });

  app.get('/export/inventory.csv', async (req, reply) => {
    const scope = normalizeInventoryScope(req.query?.scope);
    const { raw, stock } = await loadInventoryRaw(req.projectId);
    const inv = buildInventory(raw, { scope, stock });
    const csv = inventoryToCsv(inv);
    const slug = slugifyProjectName(req.projectName);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="inventario-${slug}-${scope}.csv"`);
    return csv;
  });
}
