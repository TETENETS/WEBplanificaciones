import { pool } from './db.js';

export async function ensureDefaultProject(db = pool) {
  const existing = await db.query('SELECT id, name FROM projects ORDER BY id LIMIT 1');
  if (existing.rows[0]) return existing.rows[0];
  const created = await db.query(
    `INSERT INTO projects (name, description) VALUES ('Proyecto Principal', 'Despliegue inicial') RETURNING id, name`,
  );
  return created.rows[0];
}

export async function resolveProjectFromRequest(req) {
  const raw = req.headers['x-project-id'] ?? req.query?.project_id;
  if (raw === undefined || raw === null || raw === '') {
    return ensureDefaultProject();
  }
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    const err = new Error('ID de proyecto inválido');
    err.statusCode = 400;
    err.code = 'INVALID_PROJECT_ID';
    throw err;
  }
  const { rows } = await pool.query('SELECT id, name FROM projects WHERE id = $1', [id]);
  if (!rows[0]) {
    const err = new Error(`Proyecto #${id} no encontrado`);
    err.statusCode = 404;
    err.code = 'PROJECT_NOT_FOUND';
    throw err;
  }
  return rows[0];
}
