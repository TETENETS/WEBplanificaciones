import { pool, query, tx } from '../db.js';
import { fiberColor } from '../fiber-colors.js';
import { clearCoverageCache } from '../coverage.js';
import { ensureDefaultProject } from '../project-context.js';
import {
  buildProjectSnapshot,
  remapConnections,
  slugifyProjectName,
  validateProjectSnapshot,
} from '../projects.js';

const PROJECT_SUMMARY_SQL = `
  SELECT p.id, p.name, p.description, p.created_at, p.updated_at,
    (SELECT COUNT(*)::int FROM elements e WHERE e.project_id = p.id) AS elements_count,
    (SELECT COUNT(*)::int FROM elements e WHERE e.project_id = p.id AND e.type = 'CTO') AS naps_count,
    (SELECT COUNT(*)::int FROM elements e WHERE e.project_id = p.id AND e.type = 'POSTE') AS poles_count,
    (SELECT COUNT(*)::int FROM cables c WHERE c.project_id = p.id) AS cables_count,
    COALESCE((SELECT ROUND(SUM(ST_Length(c.geom::geography))::numeric, 1)::float8 FROM cables c WHERE c.project_id = p.id), 0)::float8 AS total_fiber_m
  FROM projects p
`;

export async function getProjectSummary(db, projectId) {
  const { rows } = await db.query(`${PROJECT_SUMMARY_SQL} WHERE p.id = $1`, [projectId]);
  return rows[0] || null;
}

export async function listProjectSummaries(db = pool) {
  await ensureDefaultProject(db);
  const { rows } = await db.query(`${PROJECT_SUMMARY_SQL} ORDER BY p.id`);
  return rows;
}

export async function loadProjectSnapshotData(db, projectId) {
  const projRes = await db.query(
    'SELECT id, name, description, created_at, updated_at FROM projects WHERE id = $1',
    [projectId],
  );
  const project = projRes.rows[0];
  if (!project) return null;

  const [els, cabs, fibs, spls, eqs, conns, cls, sets] = await Promise.all([
    db.query(
      `SELECT id, type, name, status, properties, ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng
         FROM elements WHERE project_id = $1 ORDER BY id`,
      [projectId],
    ),
    db.query(
      `SELECT id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id,
              attenuation_db_km::float8 AS attenuation_db_km, slack_m::float8 AS slack_m, status, properties,
              (ST_AsGeoJSON(geom)::json)->'coordinates' AS coordinates
         FROM cables WHERE project_id = $1 ORDER BY id`,
      [projectId],
    ),
    db.query(
      `SELECT f.id, f.cable_id, f.number, f.tube, f.color, f.tube_color, f.status
         FROM fibers f JOIN cables c ON c.id = f.cable_id
        WHERE c.project_id = $1 ORDER BY f.cable_id, f.number`,
      [projectId],
    ),
    db.query(
      `SELECT s.id, s.element_id, s.name, s.ratio, s.level, s.connectorized, s.allows_client,
              s.diagram_x::float8 AS diagram_x, s.diagram_y::float8 AS diagram_y
         FROM splitters s JOIN elements e ON e.id = s.element_id
        WHERE e.project_id = $1 ORDER BY s.id`,
      [projectId],
    ),
    db.query(
      `SELECT q.id, q.element_id, q.kind, q.name, q.slots, q.ports, q.properties,
              q.diagram_x::float8 AS diagram_x, q.diagram_y::float8 AS diagram_y
         FROM equipment q JOIN elements e ON e.id = q.element_id
        WHERE e.project_id = $1 ORDER BY q.id`,
      [projectId],
    ),
    db.query(
      `SELECT cn.id, cn.element_id, cn.a_kind, cn.a_id, cn.a_port, cn.b_kind, cn.b_id, cn.b_port,
              cn.kind, cn.tray, cn.loss_db::float8 AS loss_db
         FROM connections cn JOIN elements e ON e.id = cn.element_id
        WHERE e.project_id = $1 ORDER BY cn.id`,
      [projectId],
    ),
    db.query(
      `SELECT id, name, address, external_id, element_id, splitter_id, port, status,
              ST_Y(geom)::float8 AS lat, ST_X(geom)::float8 AS lng
         FROM clients WHERE project_id = $1 ORDER BY id`,
      [projectId],
    ),
    db.query(`SELECT key, value FROM project_settings WHERE project_id = $1`, [projectId]),
  ]);

  const settings = {};
  for (const row of sets.rows) {
    settings[row.key] = row.value;
  }

  return buildProjectSnapshot({
    project,
    elements: els.rows,
    cables: cabs.rows,
    fibers: fibs.rows,
    splitters: spls.rows,
    equipment: eqs.rows,
    connections: conns.rows,
    clients: cls.rows,
    settings,
  });
}

export async function restoreSnapshotIntoProject(client, projectId, snapshot) {
  const maps = {
    elementId: new Map(),
    fiberId: new Map(),
    splitterId: new Map(),
    equipmentId: new Map(),
  };

  for (const el of snapshot.elements || []) {
    const { rows } = await client.query(
      `INSERT INTO elements (project_id, type, name, status, properties, geom)
       VALUES ($1, $2, $3, $4, $5::jsonb, ST_SetSRID(ST_MakePoint($6, $7), 4326))
       RETURNING id`,
      [
        projectId,
        el.type,
        el.name,
        el.status || 'no_implantado',
        JSON.stringify(el.properties || {}),
        el.lng,
        el.lat,
      ],
    );
    if (el.id != null) maps.elementId.set(Number(el.id), rows[0].id);
  }

  let cablesInserted = 0;
  for (const cab of snapshot.cables || []) {
    const perTube = Number(cab.fibers_per_tube || 12);
    const fromId = cab.from_element_id != null ? maps.elementId.get(Number(cab.from_element_id)) ?? null : null;
    const toId = cab.to_element_id != null ? maps.elementId.get(Number(cab.to_element_id)) ?? null : null;
    const { rows } = await client.query(
      `INSERT INTO cables (
         project_id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id,
         attenuation_db_km, slack_m, status, properties, geom
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb, ST_SetSRID(ST_GeomFromGeoJSON($11), 4326))
       RETURNING id`,
      [
        projectId,
        cab.name,
        cab.fiber_count,
        perTube,
        fromId,
        toId,
        cab.attenuation_db_km ?? 0.35,
        cab.slack_m ?? 0,
        cab.status || 'no_implantado',
        JSON.stringify(cab.properties || {}),
        JSON.stringify({ type: 'LineString', coordinates: cab.coordinates }),
      ],
    );
    const newCableId = rows[0].id;
    cablesInserted++;

    const rawFibersByNum = new Map();
    for (const rf of cab.fibers || []) {
      if (rf && Number.isInteger(Number(rf.number))) {
        rawFibersByNum.set(Number(rf.number), rf);
      }
    }

    const args = [];
    const values = [];
    const oldIdsByOrder = [];
    for (let n = 1; n <= cab.fiber_count; n++) {
      const saved = rawFibersByNum.get(n);
      const fc = fiberColor(n, perTube);
      const tube = saved?.tube != null ? Number(saved.tube) : fc.tube;
      const color = saved?.color ? String(saved.color) : fc.color;
      const tubeColor = saved?.tube_color ? String(saved.tube_color) : fc.tube_color;
      const status = saved?.status ? String(saved.status) : 'libre';
      const o = args.length;
      args.push(newCableId, n, tube, color, tubeColor, status);
      values.push(`($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6})`);
      oldIdsByOrder.push(saved?.id != null ? Number(saved.id) : null);
    }
    const fibRes = await client.query(
      `INSERT INTO fibers (cable_id, number, tube, color, tube_color, status)
       VALUES ${values.join(',')}
       RETURNING id`,
      args,
    );
    fibRes.rows.forEach((row, idx) => {
      const oldId = oldIdsByOrder[idx];
      if (oldId != null) maps.fiberId.set(oldId, row.id);
    });
  }

  let splittersInserted = 0;
  for (const s of snapshot.splitters || []) {
    const newElId = maps.elementId.get(Number(s.element_id));
    if (!newElId) continue;
    const ratio = [2, 4, 8, 16, 32, 64].includes(Number(s.ratio)) ? Number(s.ratio) : 8;
    const { rows } = await client.query(
      `INSERT INTO splitters (element_id, name, ratio, level, connectorized, allows_client, diagram_x, diagram_y)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        newElId,
        String(s.name || `Splitter 1:${ratio}`),
        ratio,
        Number(s.level ?? 1),
        Boolean(s.connectorized),
        s.allows_client !== undefined ? Boolean(s.allows_client) : true,
        Number(s.diagram_x ?? s.x ?? 0),
        Number(s.diagram_y ?? s.y ?? 0),
      ],
    );
    if (s.id != null) maps.splitterId.set(Number(s.id), rows[0].id);
    splittersInserted++;
  }

  let equipmentInserted = 0;
  for (const q of snapshot.equipment || []) {
    const newElId = maps.elementId.get(Number(q.element_id));
    if (!newElId) continue;
    const kind = ['OLT', 'ODF', 'ONU', 'ROUTER', 'TRANSCEPTOR'].includes(q.kind) ? q.kind : 'ONU';
    const { rows } = await client.query(
      `INSERT INTO equipment (element_id, kind, name, slots, ports, properties, diagram_x, diagram_y)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING id`,
      [
        newElId,
        kind,
        String(q.name || kind),
        Math.min(16, Math.max(1, Number(q.slots ?? 1))),
        Math.min(128, Math.max(1, Number(q.ports ?? 1))),
        JSON.stringify(q.properties || {}),
        Number(q.diagram_x ?? q.x ?? 0),
        Number(q.diagram_y ?? q.y ?? 0),
      ],
    );
    if (q.id != null) maps.equipmentId.set(Number(q.id), rows[0].id);
    equipmentInserted++;
  }

  const remappedConns = remapConnections(snapshot.connections || [], maps);
  for (const cn of remappedConns) {
    await client.query(
      `INSERT INTO connections (element_id, a_kind, a_id, a_port, b_kind, b_id, b_port, kind, tray, loss_db)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        cn.element_id,
        cn.a_kind,
        cn.a_id,
        cn.a_port,
        cn.b_kind,
        cn.b_id,
        cn.b_port,
        cn.kind,
        cn.tray,
        cn.loss_db,
      ],
    );
  }

  let clientsInserted = 0;
  for (const cl of snapshot.clients || []) {
    if (!Number.isFinite(Number(cl.lat)) || !Number.isFinite(Number(cl.lng))) continue;
    const newElId = cl.element_id != null ? maps.elementId.get(Number(cl.element_id)) ?? null : null;
    const newSplId = cl.splitter_id != null ? maps.splitterId.get(Number(cl.splitter_id)) ?? null : null;
    await client.query(
      `INSERT INTO clients (project_id, name, address, external_id, element_id, splitter_id, port, status, geom)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, ST_SetSRID(ST_MakePoint($9,$10), 4326))`,
      [
        projectId,
        String(cl.name || 'Cliente'),
        cl.address ?? null,
        cl.external_id ?? null,
        newElId,
        newSplId,
        cl.port != null ? Number(cl.port) : null,
        String(cl.status || 'activo'),
        Number(cl.lng),
        Number(cl.lat),
      ],
    );
    clientsInserted++;
  }

  if (snapshot.settings && typeof snapshot.settings === 'object') {
    for (const [key, val] of Object.entries(snapshot.settings)) {
      await client.query(
        `INSERT INTO project_settings (project_id, key, value, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (project_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [projectId, key, JSON.stringify(val ?? {})],
      );
    }
  }

  return {
    elements: (snapshot.elements || []).length,
    cables: cablesInserted,
    splitters: splittersInserted,
    equipment: equipmentInserted,
    connections: remappedConns.length,
    clients: clientsInserted,
  };
}

export default async function projectsRoutes(app) {
  app.get('/projects', async () => listProjectSummaries(pool));

  app.post('/projects', {
    schema: {
      body: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          description: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (req, reply) => {
    const name = String(req.body.name).trim();
    if (!name) return reply.code(400).send({ error: 'El nombre del proyecto es obligatorio' });
    const description = String(req.body.description || '').trim();
    const { rows } = await query(
      `INSERT INTO projects (name, description) VALUES ($1, $2) RETURNING id`,
      [name, description],
    );
    const summary = await getProjectSummary(pool, rows[0].id);
    return reply.code(201).send(summary);
  });

  app.patch('/projects/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          description: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (req, reply) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const name = b.name !== undefined ? String(b.name).trim() : null;
    if (b.name !== undefined && !name) {
      return reply.code(400).send({ error: 'El nombre del proyecto no puede estar vacío' });
    }
    const description = b.description !== undefined ? String(b.description).trim() : null;
    const { rowCount } = await query(
      `UPDATE projects
          SET name = COALESCE($2, name),
              description = COALESCE($3, description),
              updated_at = now()
        WHERE id = $1`,
      [id, name, description],
    );
    if (!rowCount) return reply.code(404).send({ error: 'Proyecto no encontrado' });
    return getProjectSummary(pool, id);
  });

  app.delete('/projects/:id', async (req, reply) => {
    const id = Number(req.params.id);
    const countRes = await query('SELECT COUNT(*)::int AS total FROM projects');
    if (countRes.rows[0].total <= 1) {
      return reply.code(400).send({ error: 'Debe existir al menos un proyecto' });
    }
    const { rowCount } = await query('DELETE FROM projects WHERE id = $1', [id]);
    if (!rowCount) return reply.code(404).send({ error: 'Proyecto no encontrado' });
    clearCoverageCache();
    return reply.code(204).send();
  });

  app.post('/projects/:id/duplicate', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
    },
  }, async (req, reply) => {
    const srcId = Number(req.params.id);
    const createdId = await tx(async (client) => {
      const snapshot = await loadProjectSnapshotData(client, srcId);
      if (!snapshot) return null;
      const dupName = req.body?.name ? String(req.body.name).trim() : `${snapshot.project.name} (copia)`;
      const { rows } = await client.query(
        `INSERT INTO projects (name, description) VALUES ($1, $2) RETURNING id`,
        [dupName, snapshot.project.description || ''],
      );
      const newId = rows[0].id;
      await restoreSnapshotIntoProject(client, newId, snapshot);
      return newId;
    });
    if (!createdId) return reply.code(404).send({ error: 'Proyecto origen no encontrado' });
    return reply.code(201).send(await getProjectSummary(pool, createdId));
  });

  app.get('/projects/:id/export', async (req, reply) => {
    const id = Number(req.params.id);
    const snapshot = await loadProjectSnapshotData(pool, id);
    if (!snapshot) return reply.code(404).send({ error: 'Proyecto no encontrado' });
    const filename = `${slugifyProjectName(snapshot.project.name)}.fttx.json`;
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    return JSON.stringify(snapshot, null, 2);
  });

  app.post('/projects/import', { bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    const body = req.body || {};
    const rawSnapshot = body.format === 'fttx-project' ? body : body.snapshot;
    const validation = validateProjectSnapshot(rawSnapshot);
    if (!validation.ok) {
      return reply.code(400).send({ error: validation.error });
    }
    const snapshot = validation.data;
    const name = body.name ? String(body.name).trim() : snapshot.project.name;
    const description = body.description !== undefined ? String(body.description).trim() : snapshot.project.description;
    const replaceId = body.replaceProjectId != null ? Number(body.replaceProjectId) : null;

    const result = await tx(async (client) => {
      let targetId;
      if (replaceId != null) {
        const cur = await client.query('SELECT id FROM projects WHERE id = $1', [replaceId]);
        if (!cur.rows[0]) return null;
        await client.query('DELETE FROM clients WHERE project_id = $1', [replaceId]);
        await client.query('DELETE FROM cables WHERE project_id = $1', [replaceId]);
        await client.query('DELETE FROM elements WHERE project_id = $1', [replaceId]);
        await client.query('DELETE FROM project_settings WHERE project_id = $1', [replaceId]);
        await client.query(
          `UPDATE projects SET name = $2, description = $3, updated_at = now() WHERE id = $1`,
          [replaceId, name, description],
        );
        targetId = replaceId;
      } else {
        const { rows } = await client.query(
          `INSERT INTO projects (name, description) VALUES ($1, $2) RETURNING id`,
          [name, description],
        );
        targetId = rows[0].id;
      }
      const imported = await restoreSnapshotIntoProject(client, targetId, snapshot);
      return { targetId, imported };
    });

    if (!result) return reply.code(404).send({ error: 'Proyecto destino no encontrado' });
    clearCoverageCache();
    const project = await getProjectSummary(pool, result.targetId);
    return reply.code(201).send({ project, imported: result.imported });
  });
}
