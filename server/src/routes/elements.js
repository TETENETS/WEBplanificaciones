import { query, tx } from '../db.js';

export const ELEMENT_TYPES = ['NODO', 'CEO', 'CTO', 'POSTE', 'CAMARA', 'CLIENTE'];
// diagram_items: contenido del diagrama lógico (equipos + splitters + conexiones). 0 = diagrama vacío.
const COLS = `id, type, name, status, properties, ST_X(geom) AS lng, ST_Y(geom) AS lat, created_at, updated_at,
  ((SELECT COUNT(*) FROM equipment q WHERE q.element_id = elements.id)
   + (SELECT COUNT(*) FROM splitters s WHERE s.element_id = elements.id)
   + (SELECT COUNT(*) FROM connections c WHERE c.element_id = elements.id))::int AS diagram_items`;

const elementBody = {
  type: 'object',
  required: ['type', 'name', 'lat', 'lng'],
  properties: {
    type: { type: 'string', enum: ELEMENT_TYPES },
    name: { type: 'string', minLength: 1 },
    status: { type: 'string' },
    properties: { type: 'object' },
    lat: { type: 'number', minimum: -90, maximum: 90 },
    lng: { type: 'number', minimum: -180, maximum: 180 },
  },
};

export default async function elementsRoutes(app) {
  // GeoJSON de elementos. Filtros opcionales: bbox=minLng,minLat,maxLng,maxLat y type=CTO,CEO
  app.get('/elements', async (req) => {
    const { bbox, type } = req.query;
    const params = [req.projectId];
    const where = ['project_id = $1'];
    if (bbox) {
      const b = String(bbox).split(',').map(Number);
      if (b.length === 4 && b.every(Number.isFinite)) {
        const o = params.length;
        params.push(...b);
        where.push(`geom && ST_MakeEnvelope($${o + 1},$${o + 2},$${o + 3},$${o + 4},4326)`);
      }
    }
    if (type) {
      params.push(String(type).split(','));
      where.push(`type = ANY($${params.length})`);
    }
    const { rows } = await query(
      `SELECT ${COLS} FROM elements WHERE ${where.join(' AND ')} ORDER BY id`,
      params,
    );
    return {
      type: 'FeatureCollection',
      features: rows.map(({ lat, lng, ...p }) => ({
        type: 'Feature',
        id: p.id,
        geometry: { type: 'Point', coordinates: [lng, lat] },
        properties: p,
      })),
    };
  });

  app.get('/elements/:id', async (req, reply) => {
    const { rows } = await query(
      `SELECT ${COLS} FROM elements WHERE id=$1 AND project_id=$2`,
      [req.params.id, req.projectId],
    );
    if (!rows[0]) return reply.code(404).send({ error: 'No encontrado' });
    return rows[0];
  });

  app.post('/elements', { schema: { body: elementBody } }, async (req, reply) => {
    const b = req.body;
    const { rows } = await query(
      `INSERT INTO elements (project_id, type, name, status, properties, geom)
       VALUES ($1, $2, $3, COALESCE($4, 'no_implantado'), $5, ST_SetSRID(ST_MakePoint($6, $7), 4326))
       RETURNING ${COLS}`,
      [req.projectId, b.type, b.name, b.status ?? null, b.properties || {}, b.lng, b.lat],
    );
    return reply.code(201).send(rows[0]);
  });

  app.patch('/elements/:id', async (req, reply) => {
    const b = req.body || {};
    const hasCoords = b.lng !== undefined && b.lng !== null && b.lat !== undefined && b.lat !== null
      && Number.isFinite(Number(b.lng)) && Number.isFinite(Number(b.lat));
    const lngVal = hasCoords ? Number(b.lng) : null;
    const latVal = hasCoords ? Number(b.lat) : null;
    const row = await tx(async (c) => {
      const { rows } = await c.query(
        `UPDATE elements SET
           name = COALESCE($2, name),
           status = COALESCE($3, status),
           properties = COALESCE($4, properties),
           geom = CASE WHEN $5::float8 IS NOT NULL AND $6::float8 IS NOT NULL
                       THEN ST_SetSRID(ST_MakePoint($5, $6), 4326) ELSE geom END,
           updated_at = now()
         WHERE id=$1 AND project_id=$7 RETURNING ${COLS}`,
        [req.params.id, b.name ?? null, b.status ?? null, b.properties ?? null, lngVal, latVal, req.projectId],
      );
      if (!rows[0]) return null;
      if (hasCoords) {
        await c.query(
          `UPDATE cables
              SET geom = ST_SetPoint(geom, 0, ST_SetSRID(ST_MakePoint($2, $3), 4326))
            WHERE from_element_id = $1 AND project_id = $4 AND ST_NPoints(geom) >= 2`,
          [req.params.id, lngVal, latVal, req.projectId],
        );
        await c.query(
          `UPDATE cables
              SET geom = ST_SetPoint(geom, ST_NPoints(geom) - 1, ST_SetSRID(ST_MakePoint($2, $3), 4326))
            WHERE to_element_id = $1 AND project_id = $4 AND ST_NPoints(geom) >= 2`,
          [req.params.id, lngVal, latVal, req.projectId],
        );
      }
      return rows[0];
    });
    if (!row) return reply.code(404).send({ error: 'No encontrado' });
    return row;
  });

  app.delete('/elements/:id', async (req, reply) => {
    await query('DELETE FROM elements WHERE id=$1 AND project_id=$2', [req.params.id, req.projectId]);
    return reply.code(204).send();
  });
}
