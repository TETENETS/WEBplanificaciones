export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  databaseUrl: process.env.DATABASE_URL || 'postgres://fttx:fttx@localhost:5432/fttx',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  runMigrations: process.env.RUN_MIGRATIONS !== 'false',
  // Por defecto sólo mismo origen (el frontend y la API se sirven desde el mismo contenedor).
  // CORS_ORIGIN acepta una lista separada por comas, o "*" para abrirlo a cualquier origen.
  corsOrigin: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
    : false,
  // Clave opcional para proteger las escrituras (cabecera X-API-Key). Vacío = sin protección.
  apiKey: process.env.API_KEY || null,
  staticDir: process.env.STATIC_DIR || null,
};
