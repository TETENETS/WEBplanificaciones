-- Estado de implantación por defecto 'no_implantado' para elementos y cables
ALTER TABLE elements ALTER COLUMN status SET DEFAULT 'no_implantado';
ALTER TABLE cables ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'no_implantado';
