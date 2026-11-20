-- M42b · ga_sesiones_revocadas (GA · corrida 6 · W0 · sesión C6-MIG). Tercera y ÚLTIMA de la corrida y del push único con
--   CF6: … M36 → M37 → M38 → M39 → M40 → M41 → M42 → M42b. Recorte de Martin del 21-nov (brief de las corridas 6 y 7, SET).
-- Por qué: Martin pidió que cambiar la contraseña o el email cierre las OTRAS sesiones en el acto. Hasta hoy la ventana era
--   de hasta 1 h: el servidor verifica el JWT de Supabase LOCALMENTE (PF-0b, `.docs/SECURITY.md` §11.1) y un access token
--   ya emitido sigue valiendo hasta su `exp` aunque Auth revoque los refresh tokens (C-SET19 aceptaba esa hora).
--   `"UserProfile"."sessionsValidAfter"` = el corte: el servidor rechaza todo token cuyo `iat` sea ANTERIOR a esta marca
--   (la sesión que hizo el cambio se renueva después de estampar, así que queda del lado bueno). NULL = sin revocación
--   (todas las cuentas de hoy; ningún backfill).
-- TIMESTAMPTZ y no TIMESTAMP(3) como el resto de la tabla: se compara contra el `iat` del JWT (segundos epoch, un instante
--   absoluto) y no hay que adivinar la zona de la sesión que lo escribe. Sin precisión explícita = microsegundos
--   (`@db.Timestamptz(6)` en schema.prisma).
-- ADITIVA: 1 ADD COLUMN NULL sin DEFAULT (solo catálogo: la tabla no se reescribe). Ningún CHECK, índice, FK, DROP ni
--   UPDATE. "UserProfile" NO tiene RLS (el userId sale SIEMPRE de la sesión verificada; guard «9 tablas sin RLS»): una
--   columna nueva no pide policy. El cliente de Prisma de prod previo al push no la conoce y no la lee. ANTES del deploy.
-- Locks: ACCESS EXCLUSIVE breve sobre "UserProfile" (se lee en cada request con sesión: `getActor`). lock_timeout 5 s:
--   55P03 → `migrate resolve --rolled-back 20261125120000_ga_sesiones_revocadas` y reintentar.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "UserProfile" ADD COLUMN "sessionsValidAfter" TIMESTAMPTZ;

COMMIT;
