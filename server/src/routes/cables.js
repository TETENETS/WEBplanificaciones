import { query, tx } from '../db.js';
import { fiberColor } from '../fiber-colors.js';

const COLS = `id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id, status,
  attenuation_db_km::float8 AS attenuation_db_km, slack_m::float8 AS slack_m, properties,
  ROUND(ST_Length(geom::geography)::numeric, 2)::float8 AS length_m,
  ST_AsGeoJSON(geom)::json AS geometry`;

export function planEndpointPatch({ current, body = {}, elementCoords = new Map() }) {
  const hasFrom = body.from_element_id !== undefined;
  const hasTo = body.to_element_id !== undefined;
  const nextFrom = hasFrom ? body.from_element_id : (current.from_element_id ?? null);
  const nextTo = hasTo ? body.to_element_id : (current.to_element_id ?? null);

  if (nextFrom != null && nextTo != null && nextFrom === nextTo) {
    return { error: 'El origen y el destino del cable no pueden ser el mismo elemento' };
  }

  const removedElementIds = [...new Set(
    [current.from_element_id, current.to_element_id].filter(
      (id) => id != null && id !== nextFrom && id !== nextTo,
    ),
  )];

  const hasBodyCoords = Array.isArray(body.coordinates) && body.coordinates.length >= 2;
  const nextCoordinates = hasBodyCoords
    ? body.coordinates.map((pt) => [Number(pt[0]), Number(pt[1])])
    : Array.isArray(current.coordinates)
      ? current.coordinates.map((pt) => [Number(pt[0]), Number(pt[1])])
      : null;

  let snapped = false;
  const shouldSnap = body.snap_endpoints === true
    || (!hasBodyCoords && body.snap_endpoints !== false && (hasFrom || hasTo));

  if (shouldSnap && Array.isArray(nextCoordinates) && nextCoordinates.length >= 2) {
    if (hasFrom && nextFrom != null && elementCoords.has(nextFrom)) {
      const c = elementCoords.get(nextFrom);
      nextCoordinates[0] = [c.lng, c.lat];
      snapped = true;
    }
    if (hasTo && nextTo != null && elementCoords.has(nextTo)) {
      const c = elementCoords.get(nextTo);
      nextCoordinates[nextCoordinates.length - 1] = [c.lng, c.lat];
      snapped = true;
    }
  }

  return {
    error: null,
    nextFrom,
    nextTo,
    removedElementIds,
    nextCoordinates,
    geomChanged: hasBodyCoords || snapped,
  };
}

export function planFiberCountResize({ currentCount, nextCount, fibersPerTube = 12 }) {
  const cur = Number(currentCount);
  const next = Number(nextCount);
  if (!Number.isInteger(next) || next < 1 || next > 288) {
    return { error: 'Cantidad de hilos inválida (1 a 288)' };
  }
  if (next === cur) {
    return { error: null, action: 'none', toAdd: [], removeAbove: null };
  }
  if (next > cur) {
    const perTube = Number.isInteger(Number(fibersPerTube)) && Number(fibersPerTube) > 0 ? Number(fibersPerTube) : 12;
    const toAdd = [];
    for (let n = cur + 1; n <= next; n++) {
      toAdd.push({ number: n, ...fiberColor(n, perTube) });
    }
    return { error: null, action: 'grow', toAdd, removeAbove: null };
  }
  return { error: null, action: 'shrink', toAdd: [], removeAbove: next };
}

export default async function cablesRoutes(app) {
  app.get('/cables', async (req) => {
    const { rows } = await query(`SELECT ${COLS} FROM cables WHERE project_id = $1 ORDER BY id`, [req.projectId]);
    return {
      type: 'FeatureCollection',
      features: rows.map(({ geometry, ...p }) => ({ type: 'Feature', id: p.id, geometry, properties: p })),
    };
  });

  app.get('/cables/:id/fibers', async (req) => {
    const { rows } = await query(
      `SELECT f.* FROM fibers f JOIN cables c ON c.id = f.cable_id
        WHERE f.cable_id = $1 AND c.project_id = $2 ORDER BY f.number`,
      [req.params.id, req.projectId],
    );
    return rows;
  });

  // Crea un cable y sus hilos. coordinates: [[lng,lat],...]; si se omite se traza recto entre from/to.
  app.post('/cables', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'fiber_count'],
        properties: {
          name: { type: 'string', minLength: 1 },
          fiber_count: { type: 'integer', minimum: 1, maximum: 288 },
          fibers_per_tube: { type: 'integer', minimum: 1, maximum: 24 },
          from_element_id: { type: ['integer', 'null'] },
          to_element_id: { type: ['integer', 'null'] },
          status: { type: 'string' },
          attenuation_db_km: { type: 'number' },
          properties: { type: 'object' },
          coordinates: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body;
    const perTube = b.fibers_per_tube || 12;
    const cable = await tx(async (c) => {
      const targetIds = [...new Set([b.from_element_id, b.to_element_id].filter((id) => id != null))];
      if (targetIds.length) {
        const elChk = await c.query(
          `SELECT id FROM elements WHERE project_id = $1 AND id = ANY($2::int[])`,
          [req.projectId, targetIds],
        );
        if (elChk.rows.length !== targetIds.length) {
          const e = new Error('Elemento de origen o destino no pertenece al proyecto');
          e.statusCode = 404;
          throw e;
        }
      }
      const params = [
        req.projectId, b.name, b.fiber_count, perTube, b.attenuation_db_km ?? null,
        b.from_element_id ?? null, b.to_element_id ?? null, b.status ?? 'no_implantado', b.properties || {},
      ];
      let geomSql;
      if (b.coordinates?.length >= 2) {
        params.push(JSON.stringify({ type: 'LineString', coordinates: b.coordinates }));
        geomSql = 'ST_SetSRID(ST_GeomFromGeoJSON($10), 4326)';
      } else if (b.from_element_id && b.to_element_id) {
        geomSql = '(SELECT ST_MakeLine(a.geom, z.geom) FROM elements a, elements z WHERE a.id=$6 AND z.id=$7 AND a.project_id=$1 AND z.project_id=$1)';
      } else {
        const e = new Error('Indique coordinates o from_element_id y to_element_id');
        e.statusCode = 400;
        throw e;
      }
      const { rows } = await c.query(
        `INSERT INTO cables (project_id, name, fiber_count, fibers_per_tube, attenuation_db_km, from_element_id, to_element_id, status, properties, geom)
         VALUES ($1, $2, $3, $4, COALESCE($5, 0.35), $6, $7, $8, $9, ${geomSql}) RETURNING id`,
        params,
      );
      const id = rows[0].id;
      const values = [];
      const args = [];
      for (let n = 1; n <= b.fiber_count; n++) {
        const fc = fiberColor(n, perTube);
        const o = args.length;
        args.push(id, n, fc.tube, fc.color, fc.tube_color);
        values.push(`($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5})`);
      }
      await c.query(`INSERT INTO fibers (cable_id, number, tube, color, tube_color) VALUES ${values.join(',')}`, args);
      return (await c.query(`SELECT ${COLS} FROM cables WHERE id=$1`, [id])).rows[0];
    });
    return reply.code(201).send(cable);
  });

  // Edición post-creación: actualiza nombre, atenuación, extremos, estado, reserva, datos o geometría.
  app.patch('/cables/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          fiber_count: { type: 'integer', minimum: 1, maximum: 288 },
          status: { type: 'string' },
          attenuation_db_km: { type: 'number' },
          slack_m: { type: 'number', minimum: 0 },
          from_element_id: { type: ['integer', 'null'] },
          to_element_id: { type: ['integer', 'null'] },
          snap_endpoints: { type: 'boolean' },
          properties: { type: 'object' },
          coordinates: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body || {};
    const outcome = await tx(async (db) => {
      const curQ = await db.query(
        `SELECT id, fiber_count, fibers_per_tube, from_element_id, to_element_id, ST_AsGeoJSON(geom)::json AS geometry
           FROM cables WHERE id = $1 AND project_id = $2`,
        [req.params.id, req.projectId],
      );
      const cur = curQ.rows[0];
      if (!cur) return { status: 404, body: { error: 'No encontrado' } };

      const targetIds = [...new Set([b.from_element_id, b.to_element_id].filter((id) => id != null))];
      const elementCoords = new Map();
      if (targetIds.length) {
        const elQ = await db.query(
          `SELECT id, ST_X(geom)::float8 AS lng, ST_Y(geom)::float8 AS lat
             FROM elements WHERE project_id = $1 AND id = ANY($2::int[])`,
          [req.projectId, targetIds],
        );
        for (const r of elQ.rows) elementCoords.set(r.id, { lng: r.lng, lat: r.lat });
        const missing = targetIds.find((id) => !elementCoords.has(id));
        if (missing !== undefined) return { status: 404, body: { error: `Elemento #${missing} no encontrado en el proyecto` } };
      }

      const plan = planEndpointPatch({
        current: {
          from_element_id: cur.from_element_id,
          to_element_id: cur.to_element_id,
          coordinates: cur.geometry?.coordinates || [],
        },
        body: b,
        elementCoords,
      });
      if (plan.error) return { status: 400, body: { error: plan.error } };

      let fiberPlan = null;
      if (b.fiber_count !== undefined) {
        fiberPlan = planFiberCountResize({
          currentCount: cur.fiber_count,
          nextCount: b.fiber_count,
          fibersPerTube: cur.fibers_per_tube || 12,
        });
        if (fiberPlan.error) return { status: 400, body: { error: fiberPlan.error } };
      }

      if (plan.removedElementIds.length) {
        await db.query(
          `DELETE FROM connections
            WHERE element_id = ANY($2::int[])
              AND (
                (a_kind = 'fiber' AND a_id IN (SELECT id FROM fibers WHERE cable_id = $1))
                OR (b_kind = 'fiber' AND b_id IN (SELECT id FROM fibers WHERE cable_id = $1))
              )`,
          [req.params.id, plan.removedElementIds],
        );
        await db.query(
          `UPDATE fibers f SET status = 'libre'
            WHERE f.cable_id = $1
              AND NOT EXISTS (
                SELECT 1 FROM connections x
                 WHERE (x.a_kind = 'fiber' AND x.a_id = f.id)
                    OR (x.b_kind = 'fiber' AND x.b_id = f.id)
              )`,
          [req.params.id],
        );
      }

      if (fiberPlan?.action === 'grow' && fiberPlan.toAdd.length) {
        const values = [];
        const fArgs = [];
        for (const f of fiberPlan.toAdd) {
          const o = fArgs.length;
          fArgs.push(req.params.id, f.number, f.tube, f.color, f.tube_color);
          values.push(`($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5})`);
        }
        await db.query(
          `INSERT INTO fibers (cable_id, number, tube, color, tube_color)
           VALUES ${values.join(',')} ON CONFLICT (cable_id, number) DO NOTHING`,
          fArgs,
        );
      } else if (fiberPlan?.action === 'shrink') {
        await db.query(
          `DELETE FROM connections
            WHERE (a_kind = 'fiber' AND a_id IN (SELECT id FROM fibers WHERE cable_id = $1 AND number > $2))
               OR (b_kind = 'fiber' AND b_id IN (SELECT id FROM fibers WHERE cable_id = $1 AND number > $2))`,
          [req.params.id, fiberPlan.removeAbove],
        );
        await db.query(
          `DELETE FROM fibers WHERE cable_id = $1 AND number > $2`,
          [req.params.id, fiberPlan.removeAbove],
        );
      }

      const sets = [];
      const args = [];
      if (b.name !== undefined) { args.push(b.name); sets.push(`name = $${args.length}`); }
      if (b.fiber_count !== undefined) { args.push(b.fiber_count); sets.push(`fiber_count = $${args.length}`); }
      if (b.status !== undefined) { args.push(b.status); sets.push(`status = $${args.length}`); }
      if (b.attenuation_db_km !== undefined) { args.push(b.attenuation_db_km); sets.push(`attenuation_db_km = $${args.length}`); }
      if (b.slack_m !== undefined) { args.push(b.slack_m); sets.push(`slack_m = $${args.length}`); }
      if (b.from_element_id !== undefined) { args.push(plan.nextFrom); sets.push(`from_element_id = $${args.length}`); }
      if (b.to_element_id !== undefined) { args.push(plan.nextTo); sets.push(`to_element_id = $${args.length}`); }
      if (b.properties !== undefined) { args.push(b.properties); sets.push(`properties = $${args.length}`); }
      if (plan.geomChanged && Array.isArray(plan.nextCoordinates) && plan.nextCoordinates.length >= 2) {
        args.push(JSON.stringify({ type: 'LineString', coordinates: plan.nextCoordinates }));
        sets.push(`geom = ST_SetSRID(ST_GeomFromGeoJSON($${args.length}), 4326)`);
      }
      if (!sets.length) return { status: 400, body: { error: 'Sin campos para actualizar' } };
      args.push(req.params.id, req.projectId);
      const { rows } = await db.query(
        `UPDATE cables SET ${sets.join(', ')} WHERE id = $${args.length - 1} AND project_id = $${args.length} RETURNING ${COLS}`,
        args,
      );
      if (!rows[0]) return { status: 404, body: { error: 'No encontrado' } };
      return { status: 200, body: rows[0] };
    });
    return reply.code(outcome.status).send(outcome.body);
  });

  // Convierte los vértices intermedios del cable en postes (elementos POSTE), sin alterar el trazado.
  app.post('/cables/:id/points-to-poles', async (req, reply) => {
    const { rows } = await query(
      `SELECT ST_AsGeoJSON(geom)::json AS g FROM cables WHERE id = $1 AND project_id = $2`,
      [req.params.id, req.projectId],
    );
    const cable = rows[0];
    if (!cable) return reply.code(404).send({ error: 'No encontrado' });
    const coords = cable.g?.coordinates;
    if (!Array.isArray(coords) || coords.length < 3) {
      return reply.code(422).send({ error: 'El cable no tiene puntos intermedios' });
    }
    let created = 0;
    await tx(async (c) => {
      for (let i = 1; i < coords.length - 1; i++) {
        const [lng, lat] = coords[i];
        const name = `P-C${req.params.id}-${i}`;
        // No duplica postes que ya existan a menos de 3 m en el proyecto.
        const dup = await c.query(
          `SELECT 1 FROM elements
            WHERE project_id=$3 AND type='POSTE' AND ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, 3) LIMIT 1`,
          [lng, lat, req.projectId]);
        if (dup.rowCount) continue;
        await c.query(
          `INSERT INTO elements (project_id, type, name, status, properties, geom)
           VALUES ($1, 'POSTE', $2, 'no_implantado', $3, ST_SetSRID(ST_MakePoint($4,$5),4326))`,
          [req.projectId, name, {}, lng, lat]);
        created++;
      }
    });
    return { created };
  });

  app.delete('/cables/:id', async (req, reply) => {
    await tx(async (c) => {
      const own = await c.query('SELECT id FROM cables WHERE id=$1 AND project_id=$2', [req.params.id, req.projectId]);
      if (!own.rows[0]) return;
      // Al borrar el cable sus hilos se eliminan en cascada; hay que limpiar antes las
      // conexiones lógicas que apuntan a esos hilos para no dejar referencias huérfanas.
      await c.query(
        `DELETE FROM connections WHERE
           (a_kind = 'fiber' AND a_id IN (SELECT id FROM fibers WHERE cable_id = $1))
           OR (b_kind = 'fiber' AND b_id IN (SELECT id FROM fibers WHERE cable_id = $1))`,
        [req.params.id],
      );
      await c.query('DELETE FROM cables WHERE id=$1 AND project_id=$2', [req.params.id, req.projectId]);
    });
    return reply.code(204).send();
  });
}
