-- Sistema multi-proyecto: cada despliegue mantiene sus elementos, cables, clientes y configuración aislados
CREATE TABLE IF NOT EXISTS projects (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO projects (id, name, description)
SELECT 1, 'Proyecto Principal', 'Despliegue inicial'
WHERE NOT EXISTS (SELECT 1 FROM projects);

SELECT setval(
  pg_get_serial_sequence('projects', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM projects), 1)
);

-- Elementos
ALTER TABLE elements ADD COLUMN IF NOT EXISTS project_id INT REFERENCES projects(id) ON DELETE CASCADE;
UPDATE elements SET project_id = (SELECT MIN(id) FROM projects) WHERE project_id IS NULL;
ALTER TABLE elements ALTER COLUMN project_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS elements_project_idx ON elements (project_id);

-- Cables
ALTER TABLE cables ADD COLUMN IF NOT EXISTS project_id INT REFERENCES projects(id) ON DELETE CASCADE;
UPDATE cables SET project_id = (SELECT MIN(id) FROM projects) WHERE project_id IS NULL;
ALTER TABLE cables ALTER COLUMN project_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS cables_project_idx ON cables (project_id);

-- Clientes
ALTER TABLE clients ADD COLUMN IF NOT EXISTS project_id INT REFERENCES projects(id) ON DELETE CASCADE;
UPDATE clients SET project_id = (SELECT MIN(id) FROM projects) WHERE project_id IS NULL;
ALTER TABLE clients ALTER COLUMN project_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS clients_project_idx ON clients (project_id);

-- Configuración por proyecto (viabilidad, stock de inventario, etc.)
ALTER TABLE project_settings ADD COLUMN IF NOT EXISTS project_id INT REFERENCES projects(id) ON DELETE CASCADE;
UPDATE project_settings SET project_id = (SELECT MIN(id) FROM projects) WHERE project_id IS NULL;
ALTER TABLE project_settings ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE project_settings DROP CONSTRAINT IF EXISTS project_settings_pkey;
ALTER TABLE project_settings ADD CONSTRAINT project_settings_pkey PRIMARY KEY (project_id, key);
