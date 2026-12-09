-- Configuración global del proyecto (parámetros de viabilidad, cobertura NAP y acometida)
CREATE TABLE IF NOT EXISTS project_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
