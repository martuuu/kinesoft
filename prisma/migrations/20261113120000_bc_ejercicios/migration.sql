-- M31 · bc_ejercicios (Bloque C · F1 «Ejercicios con imágenes 4:5, galería y compartir», ola W0, sesión EJ-MIG, 13-nov-2026;
-- SOLA, encabeza W0). Diseño: wip-20/bc-design-f1.md §B (SQL literal) + contratos C-EJ1 / C-EJ2 / C-EJ5 / C-EJ6. ADITIVA.
-- Por qué (pedido de Martin del 12-nov, feedback-12nov.md §F1: «que los Profesionales carguen formato 4:5 y quede
-- prolijo, con carousel […] y que se pueda compartir de varias maneras con sus pacientes»):
--   (A) Exercise: "updatedAt" = versión para el lock optimista de «Editar» un ejercicio propio (REQ3 mínimo: hasta hoy un
--       propio no se podía editar y dos personas se pisarían en silencio). NOT NULL DEFAULT CURRENT_TIMESTAMP: now() es
--       STABLE, así que PG ≥ 11 lo guarda como "missing value" del catálogo, sin reescribir la tabla (molde de
--       Service."updatedAt" en M25); las filas existentes quedan con la hora del ALTER. "defaultWeightGrams" /
--       "defaultRestSeconds": peso y descanso por defecto del ejercicio propio, que se precargan al compartir (C-EJ5), con
--       los mismos rangos que el compartido. Único ("id","tenantId"): destino de la FK COMPUESTA de ExerciseImage (el id
--       ya es PK, así que no puede chocar con ningún dato de hoy).
--   (B) ExerciseImage: hasta 10 imágenes 4:5 por ejercicio PROPIO, en el orden elegido. Tabla nueva y no ExerciseMedia:
--       la policy de ExerciseMedia es FOR SELECT USING (true) (catálogo global), así que una imagen de un propio ahí la
--       leería cualquier consultorio. Por tenant (RLS ENABLE + FORCE + policy de tenant). La FK compuesta
--       (exerciseId, tenantId) → Exercise(id, tenantId) es la barrera en prod (BYPASSRLS; las FK saltean RLS): un
--       ejercicio global (tenantId NULL no matchea con MATCH SIMPLE porque la columna de acá es NOT NULL) o de otro
--       consultorio da 23503. CHECKs = la re-validación del server en la base (C-EJ2): posición 0..9, solo JPEG/PNG,
--       lados 320..4096, ≤ 2 MiB, epígrafe ≤ 140 y no vacío, y la clave de Storage con el prefijo de ESA fila
--       (`tenants/<tenantId>/exercises/<exerciseId>/…`, ≤ 200, sin `..`): una clave armada mal o con un id de otro
--       consultorio no entra aunque el código falle. "createdByUserId" sin FK (rastro, como sharedByUserId de M27).
--       El único (exerciseId, position) es DEFERRABLE INITIALLY DEFERRED: el reorden permuta posiciones en UNA tx
--       (sentencia por sentencia hay dos filas en la misma posición) y el chequeo corre al COMMIT. Ojo para quien escriba
--       la tabla: un INSERT … ON CONFLICT no puede usar una constraint diferible como árbitro, y una posición repetida
--       falla recién al COMMIT (23505) — la ingesta toma el advisory lock `kinesoft:eximg:` y re-cuenta antes (C-EJ2).
--   (C) PatientExerciseShare: peso ("weightGrams", 1..300000 g) y descanso ("restSeconds", 1..900 s) de la indicación
--       (C-EJ5) y el link corto público ("publicCode" + "publicCodeIssuedAt", juntos o ninguno; C-EJ6): 12 caracteres
--       base58 (alfabeto de Bitcoin: sin 0, O, I ni l, que se confunden al dictarlo), ~70 bits de randomBytes, guardado
--       tal cual (precedente `publicToken` de /pagar), único en toda la tabla (el link no lleva el consultorio). NULL =
--       sin link; el único no mira los NULL. El guard patient_exercise_share_guard() de M27 NO se toca: no lista columnas
--       (solo compara la identidad y congela lo revocado), así que estas columnas se corrigen en un compartido vivo y
--       quedan congeladas en uno revocado. Por eso «revocar limpia el código» va en el MISMO UPDATE que revoca (XS):
--       después el guard ya no deja tocarlo. La base no exige «revocado ⇒ sin código» (no está en el SQL de §B; el
--       resolver público mira además que el compartido esté vivo): hallazgo EJ-MIG-H1 en wip-20/f1-hallazgos.md.
-- Compatible con el código de prod previo: nadie lee ni escribe lo nuevo; "updatedAt" de Exercise tiene DEFAULT, así que
-- los INSERT viejos (Plataforma, createExercise) siguen andando; las columnas del compartido nacen NULL. Va ANTES del
-- deploy, después de M30. Sin backfill, sin enums, sin DROP, sin SET NOT NULL sobre columnas existentes, sin UNIQUE sobre
-- datos existentes salvo ("id","tenantId") de Exercise, que es único por construcción (id es PK). Sin GRANT: la tabla
-- nueva los hereda por DEFAULT PRIVILEGES (kinesoft_app / kinesoft_service).
-- Locks (todos hasta el COMMIT; lección de M27/M30): primero ACCESS EXCLUSIVE sobre Exercise (ADD COLUMN, solo catálogo;
-- el CHECK nuevo valida columnas recién creadas = todo NULL, y el único (id, tenantId) recorre la tabla: el catálogo son
-- cientos de filas), después SHARE ROW EXCLUSIVE sobre Tenant (FK de la tabla nueva; no choca con las lecturas de cada
-- request) y al final ACCESS EXCLUSIVE sobre PatientExerciseShare (ADD COLUMN + CHECK sobre columnas nuevas + el único de
-- publicCode, todo NULL). Exercise → PatientExerciseShare es el orden de la app al compartir (valida el ejercicio y
-- después inserta). Un deadlock (40P01) se trata igual que un lock_timeout (55P03): la tx vuelve atrás entera, `migrate
-- resolve --rolled-back 20261113120000_bc_ejercicios` y reintentar en un horario sin uso. lock_timeout 5 s.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):
--   * el único DIFERIBLE "ExerciseImage_exercise_position_key" UNIQUE ("exerciseId","position") DEFERRABLE INITIALLY
--     DEFERRED (Prisma no expresa DEFERRABLE: en schema.prisma va como comentario, no como @@unique);
--   * la FK COMPUESTA "ExerciseImage_exercise_tenant_fkey" (Prisma la modela con `map:`, sin la FK simple paralela);
--   * todos los CHECK de este archivo ("Exercise_f1_defaults_check", "ExerciseImage_<algo>_check",
--     "PatientExerciseShare_f1_prescription_check", "PatientExerciseShare_public_code_check");
--   * RLS: ENABLE + FORCE de "ExerciseImage" y la policy "ExerciseImage_tenant_isolation".
BEGIN;
SET LOCAL lock_timeout = '5s';

-- (A) Exercise: CAS para editar los propios + defaults; único (id, tenantId) para la FK compuesta de ExerciseImage.
ALTER TABLE "Exercise"
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, -- default estable: sin reescritura (PG11+)
  ADD COLUMN "defaultWeightGrams" INTEGER,
  ADD COLUMN "defaultRestSeconds" INTEGER,
  ADD CONSTRAINT "Exercise_f1_defaults_check" CHECK (
        ("defaultWeightGrams" IS NULL OR "defaultWeightGrams" BETWEEN 1 AND 300000)
    AND ("defaultRestSeconds" IS NULL OR "defaultRestSeconds" BETWEEN 1 AND 900));
CREATE UNIQUE INDEX "Exercise_id_tenantId_key" ON "Exercise"("id","tenantId");

-- (B) Imágenes de ejercicios PROPIOS (ExerciseMedia queda global: su SELECT USING(true) filtraría entre consultorios).
CREATE TABLE "ExerciseImage" (
  "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "exerciseId" TEXT NOT NULL,
  "position" INTEGER NOT NULL, "storageKey" TEXT NOT NULL, "mime" TEXT NOT NULL,
  "width" INTEGER NOT NULL, "height" INTEGER NOT NULL, "sizeBytes" INTEGER NOT NULL,
  "caption" TEXT, "createdByUserId" TEXT NOT NULL,              -- sin FK: rastro
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ExerciseImage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExerciseImage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ExerciseImage_exercise_tenant_fkey" FOREIGN KEY ("exerciseId","tenantId")
    REFERENCES "Exercise"("id","tenantId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "ExerciseImage_position_check" CHECK ("position" BETWEEN 0 AND 9),
  CONSTRAINT "ExerciseImage_mime_check" CHECK ("mime" IN ('image/jpeg','image/png')),
  CONSTRAINT "ExerciseImage_dims_check" CHECK ("width" BETWEEN 320 AND 4096 AND "height" BETWEEN 320 AND 4096),
  CONSTRAINT "ExerciseImage_size_check" CHECK ("sizeBytes" BETWEEN 1 AND 2097152),
  CONSTRAINT "ExerciseImage_caption_check" CHECK ("caption" IS NULL OR (char_length("caption") <= 140 AND btrim("caption") <> '')),
  CONSTRAINT "ExerciseImage_storageKey_check" CHECK (
        starts_with("storageKey", 'tenants/' || "tenantId" || '/exercises/' || "exerciseId" || '/')
    AND char_length("storageKey") <= 200 AND position('..' in "storageKey") = 0),
  -- DEFERRABLE (Prisma no lo expresa; DRIFT ACEPTADO, NO borrar): el reorden permuta en una tx.
  CONSTRAINT "ExerciseImage_exercise_position_key" UNIQUE ("exerciseId","position") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "ExerciseImage_exerciseId_tenantId_idx" ON "ExerciseImage"("exerciseId","tenantId");
ALTER TABLE "ExerciseImage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ExerciseImage" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ExerciseImage_tenant_isolation" ON "ExerciseImage"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

-- (C) Compartido: peso, descanso y link público (el guard de M27 ya permite tocarlos en uno vivo y congela lo revocado).
ALTER TABLE "PatientExerciseShare"
  ADD COLUMN "weightGrams" INTEGER, ADD COLUMN "restSeconds" INTEGER,
  ADD COLUMN "publicCode" TEXT, ADD COLUMN "publicCodeIssuedAt" TIMESTAMP(3),
  ADD CONSTRAINT "PatientExerciseShare_f1_prescription_check" CHECK (
        ("weightGrams" IS NULL OR "weightGrams" BETWEEN 1 AND 300000)
    AND ("restSeconds" IS NULL OR "restSeconds" BETWEEN 1 AND 900)),
  ADD CONSTRAINT "PatientExerciseShare_public_code_check" CHECK (
        ("publicCode" IS NULL) = ("publicCodeIssuedAt" IS NULL)
    AND ("publicCode" IS NULL OR "publicCode" ~ '^[1-9A-HJ-NP-Za-km-z]{12}$'));
CREATE UNIQUE INDEX "PatientExerciseShare_publicCode_key" ON "PatientExerciseShare"("publicCode");
COMMIT;
