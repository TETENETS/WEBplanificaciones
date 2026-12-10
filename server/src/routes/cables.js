import { query, tx } from '../db.js';
import { fiberColor } from '../fiber-colors.js';

const COLS = `id, name, fiber_count, fibers_per_tube, from_element_id, to_element_id, status,
  attenuation_db_km::float8 AS attenuation_db_km, slack_m::float8 AS slack_m, properties,
  ROUND(ST_Length(geom::geography)::numeric, 2)::float8 AS length_m,
  ST_AsGeoJSON(geom)::json AS geometry`;

export default async function cablesRoutes(app) {
  app.get('/cables', async () => {
    const { rows } = await query(`SELECT ${COLS} FROM cables ORDER BY id`);
    return {
      type: 'FeatureCollection',
      features: rows.map(({ geometry, ...p }) => ({ type: 'Feature', id: p.id, geometry, properties: p })),
    };
  });

  app.get('/cables/:id/fibers', async (req) => {
    const { rows } = await query('SELECT * FROM fibers WHERE cable_id=$1 ORDER BY number', [req.params.id]);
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
      const params = [
        b.name, b.fiber_count, perTube, b.attenuation_db_km ?? null,
        b.from_element_id ?? null, b.to_element_id ?? null, b.status ?? 'no_implantado', b.properties || {},
      ];
      let geomSql;
      if (b.coordinates?.length >= 2) {
        params.push(JSON.stringify({ type: 'LineString', coordinates: b.coordinates }));
        geomSql = 'ST_SetSRID(ST_GeomFromGeoJSON($9), 4326)';
      } else if (b.from_element_id && b.to_element_id) {
        geomSql = '(SELECT ST_MakeLine(a.geom, z.geom) FROM elements a, elements z WHERE a.id=$5 AND z.id=$6)';
      } else {
        const e = new Error('Indique coordinates o from_element_id y to_element_id');
        e.statusCode = 400;
        throw e;
      }
      const { rows } = await c.query(
        `INSERT INTO cables (name, fiber_count, fibers_per_tube, attenuation_db_km, from_element_id, to_element_id, status, properties, geom)
         VALUES ($1, $2, $3, COALESCE($4, 0.35), $5, $6, $7, $8, ${geomSql}) RETURNING id`,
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

  // Edición post-creación: actualiza nombre, atenuación, extremos, estado, datos o geometría.
  app.patch('/cables/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          status: { type: 'string' },
          attenuation_db_km: { type: 'number' },
          slack_m: { type: 'number', minimum: 0 },
          from_element_id: { type: 'integer' },
          to_element_id: { type: 'integer' },
          properties: { type: 'object' },
          coordinates: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body || {};
    const sets = [];
    const args = [];
    if (b.name !== undefined) { args.push(b.name); sets.push(`name = $${args.length}`); }
    if (b.status !== undefined) { args.push(b.status); sets.push(`status = $${args.length}`); }
    if (b.attenuation_db_km !== undefined) { args.push(b.attenuation_db_km); sets.push(`attenuation_db_km = $${args.length}`); }
    if (b.slack_m !== undefined) { args.push(b.slack_m); sets.push(`slack_m = $${args.length}`); }
    if (b.from_element_id !== undefined) { args.push(b.from_element_id); sets.push(`from_element_id = $${args.length}`); }
    if (b.to_element_id !== undefined) { args.push(b.to_element_id); sets.push(`to_element_id = $${args.length}`); }
    if (b.properties !== undefined) { args.push(b.properties); sets.push(`properties = $${args.length}`); }
    if (Array.isArray(b.coordinates) && b.coordinates.length >= 2) {
      args.push(JSON.stringify({ type: 'LineString', coordinates: b.coordinates }));
      sets.push(`geom = ST_SetSRID(ST_GeomFromGeoJSON($${args.length}), 4326)`);
    }
    if (!sets.length) return reply.code(400).send({ error: 'Sin campos para actualizar' });
    args.push(req.params.id);
    const { rows } = await query(`UPDATE cables SET ${sets.join(', ')} WHERE id = $${args.length} RETURNING ${COLS}`, args);
    if (!rows[0]) return reply.code(404).send({ error: 'No encontrado' });
    return rows[0];
  });

  // Convierte los vértices intermedios del cable en postes (elementos POSTE), sin alterar el trazado.
  app.post('/cables/:id/points-to-poles', async (req, reply) => {
    const { rows } = await query(
      `SELECT ST_AsGeoJSON(geom)::json AS g FROM cables WHERE id = $1`, [req.params.id]);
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
        // No duplica postes que ya existan a menos de 3 m.
        const dup = await c.query(
          `SELECT 1 FROM elements
            WHERE type='POSTE' AND ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, 3) LIMIT 1`,
          [lng, lat]);
        if (dup.rowCount) continue;
        await c.query(
          `INSERT INTO elements (type, name, status, properties, geom)
           VALUES ('POSTE', $1, 'no_implantado', $2, ST_SetSRID(ST_MakePoint($3,$4),4326))`,
          [name, {}, lng, lat]);
        created++;
      }
    });
    return { created };
  });

  app.delete('/cables/:id', async (req, reply) => {
    await tx(async (c) => {
      // Al borrar el cable sus hilos se eliminan en cascada; hay que limpiar antes las
      // conexiones lógicas que apuntan a esos hilos para no dejar referencias huérfanas.
      await c.query(
        `DELETE FROM connections WHERE
           (a_kind = 'fiber' AND a_id IN (SELECT id FROM fibers WHERE cable_id = $1))
           OR (b_kind = 'fiber' AND b_id IN (SELECT id FROM fibers WHERE cable_id = $1))`,
        [req.params.id],
      );
      await c.query('DELETE FROM cables WHERE id=$1', [req.params.id]);
    });
    return reply.code(204).send();
  });
}
