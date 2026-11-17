-- M37 · cf6_ejercicios_autor (tanda CF6a, ola W0b, sesión EJP-MIG, 19-nov-2026; SOLA, encabeza su ola). ADR-053.
-- Decisión de Martin del 15-nov: al crear un ejercicio propio se elige «Solo yo» o «Todo el consultorio»; el Titular ve
-- todo y lo ajeno en solo lectura; editar, archivar y restaurar, solo el autor (ARC-K-H3 de BC4).
-- Por qué una columna y nada más:
--   * El AUTOR ya existe: "createdById" (UserProfile id, sin FK) lo escribe createExercise desde mayo. No hace falta
--     backfill de autor; los pocos NULL quedan «del consultorio» (los administran el Titular y el Co-titular).
--   * "audience": 'TENANT' = «Todo el consultorio», 'AUTHOR' = «Solo yo». NOT NULL DEFAULT 'TENANT' (default constante:
--     solo catálogo en PG11+, sin reescritura y SIN UPDATE: "updatedAt", el CAS de «Editar», no se mueve). El día del
--     deploy nadie pierde nada: todo lo que existe queda para todo el consultorio.
--   * CHECK "Exercise_audience_check": valores, y un 'AUTHOR' exige consultorio y autor (un global de Plataforma nunca es
--     privado; un privado sin autor no lo vería nadie).
-- La visibilidad por usuario vive en la app (lib/plan-gating.ts): las policies exercise_read / exercise_write son por
-- consultorio, la base no conoce al usuario y prod conecta con BYPASSRLS. RLS SIN CAMBIOS.
-- ADITIVA: 1 columna con DEFAULT y 1 CHECK; ningún DROP, sin UPDATE, sin índice, sin trigger. Compatible con el código de
-- prod previo al push: no nombra la columna (sus altas reciben 'TENANT') y lee igual que antes.
-- Rollback de CÓDIGO con M37 aplicada: los «Solo yo» vuelven a verse en todo el consultorio (aceptado; RUNBOOK).
-- Locks (hasta el COMMIT): ACCESS EXCLUSIVE sobre Exercise (ALTER + validación del CHECK sobre una tabla chica).
-- lock_timeout 5 s: 55P03 / 40P01 → `migrate resolve --rolled-back 20261119120000_cf6_ejercicios_autor` y reintentar.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): el CHECK "Exercise_audience_check".
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "Exercise"
  ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'TENANT',
  ADD CONSTRAINT "Exercise_audience_check" CHECK (
        "audience" IN ('AUTHOR', 'TENANT')
    AND ("audience" = 'TENANT' OR ("tenantId" IS NOT NULL AND "createdById" IS NOT NULL)));

COMMIT;
