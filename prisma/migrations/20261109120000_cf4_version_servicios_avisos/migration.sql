-- M25 · cf4_version_servicios_avisos (CF4, 09-nov-2026; SOLA, encabeza W0). ADITIVA.
-- Por qué:
--   (A) Service."updatedAt": versión para el lock optimista de updateService/deleteService (hallazgos M2/M3: dos personas
--       editando el mismo servicio se pisaban en silencio y ganaba el último guardado). Service era la única tabla del
--       catálogo sin updatedAt. NOT NULL DEFAULT CURRENT_TIMESTAMP: now() es STABLE, así que PG ≥ 11 lo guarda como
--       "missing value" del catálogo (sin reescribir la tabla ni tocar filas); las filas existentes quedan con la hora del
--       ALTER y el primer guardado de cada una compara contra eso. En Prisma: `@default(now()) @updatedAt` (sin el
--       default en el schema, `migrate diff` vería drift).
--   (B) UserPreferences."notificationPrefs" JSONB NULL: qué avisos al celular quiere cada usuario (CF4, «todas
--       configurables por usuario»). Blob validado al leer (lib/notification-prefs.ts), mismo patrón y mismo CHECK que
--       dashboardPrefs (M3a): sumar un aviso no pide migración. NULL = defaults (todos prendidos). Para limpiarlo desde
--       Prisma se escribe Prisma.DbNull (el `null` JSON lo rechaza el CHECK a propósito).
-- Compatible con el código de prod previo al deploy: nadie lee ni escribe las columnas nuevas; los INSERT de Service
-- toman el default. Va ANTES del deploy. Sin tabla nueva → guard:isolation no cambia; sin GRANT (heredan la tabla).
-- lock_timeout 5 s: Service se lee en cada carga de agenda y del turnero (ACCESS EXCLUSIVE breve).
-- DRIFT ACEPTADO (NO borrar si `migrate dev` lo propone): UserPreferences_notificationPrefs_object_check.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "Service" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "UserPreferences" ADD COLUMN "notificationPrefs" JSONB;
ALTER TABLE "UserPreferences" ADD CONSTRAINT "UserPreferences_notificationPrefs_object_check"
  CHECK ("notificationPrefs" IS NULL OR jsonb_typeof("notificationPrefs") = 'object');
COMMIT;
