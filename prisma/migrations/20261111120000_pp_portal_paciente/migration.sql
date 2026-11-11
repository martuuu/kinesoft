-- M27 · pp_portal_paciente (PP, plan §33b / §5.4, 11-nov-2026; SOLA, encabeza PP-W0a). ADR-043/044/045. ADITIVA.
-- Por qué:
--   (A) Cuenta del paciente MULTI-consultorio (C-PP1, D-PP-12/13/14): perfil (nombre, DNI, nacimiento, teléfono, datos de
--       facturación, términos) y domicilios POR USUARIO, no por consultorio. Sin tenantId no hay policy de tenant ni GUC
--       de usuario → SERVICE_ONLY (ENABLE + FORCE, cero policies; molde PushSubscription de M21): el server los escribe
--       por el canal service con el userId de la sesión verificada, nunca del input. Nombres nuevos porque
--       `portal-account*` ya es el estado de cuenta.
--   (B) D-PP-20 / G3 «nada se borra en forma definitiva» (decisión de Martin), también en la base: el domicilio tiene
--       baja lógica (`archivedAt`) y el único parcial del principal mira solo los vivos; el ejercicio compartido se revoca
--       (`revokedAt`); el pedido de vínculo se decide. pp_no_hard_delete() rechaza el DELETE DIRECTO de perfil, domicilios,
--       compartidos y pedidos (P0001, como el DELETE de ClinicalNote en M9) y deja pasar solo las cascadas de RI desde
--       Patient, Tenant y UserProfile (pg_trigger_depth() > 1): la baja real de una cuenta o ficha es del Bloque C
--       («Archivados»). PortalOtpChallenge NO lo lleva: es operativa y se purga.
--   (C) OTP sin Upstash (C-PP2): contadores en base (3/h por emailKey, 10/h por ipKey, 5 intentos, superseded). El
--       código NO se guarda (lo emite GoTrue con `generateLink`); emailKey/ipKey son HMAC hex (nunca el email en claro).
--       `issued = false` = respuesta idéntica para staff / superadmin / deshabilitado / sin cuenta, sin código.
--   (D) Ejercicios compartidos fuera del plan (D-PP-19): por tenant, FK compuesta a Patient(id, tenantId) (las FK
--       saltean RLS y prod es BYPASSRLS), un vivo por (ficha, ejercicio) y trigger guard: el ejercicio es global o del
--       consultorio, `kind = 'EXERCISE'` y no archivado; identidad inmutable; se revoca UNA vez y queda congelado.
--   (E) R1: reclamo fallido → pedido de vínculo al consultorio (PortalLinkRequest; un solo PENDING por consultorio,
--       ficha y cuenta). Lo crea portal-link-internal.ts por el canal service y lo resuelve el staff con runWithRls.
--       `bookingId` es un rastro SIN FK: con FK, `deleteBooking` de un turno con pedido fallaría con 23503 (y SET NULL
--       sobre la compuesta pondría en NULL también tenant y ficha), y cada borrado de Booking —la tabla caliente— pagaría
--       el chequeo de RI. Quien lo lea filtra siempre `where: { id: bookingId, tenantId }`.
--   (F) Autogestión por consultorio (E9/R10): plazos de cancelar y reprogramar en minutos, NULL = apagado (default al
--       deploy; cada consultorio los prende). G2: hora del aviso del mismo día 6..11 (NULL = apagado).
--   (G) Ficha creada online reclamable (C-PP3: `Patient.selfCreatedAt`, SIN backfill: las fichas de antes no se
--       reclaman) y domicilio de la ficha (el principal de la cuenta se propaga con aprobación del consultorio, D-PP-13):
--       todo NULL o completo, con los mismos rangos que el de la cuenta.
--   (H) G2: idempotencia de los recordatorios al paciente en el turno (`patientDayReminderSentAt`,
--       `patientReminder24hSentAt`). Booking es la tabla caliente: TIMESTAMP NULL SIN DEFAULT ni CHECK = solo catálogo,
--       sin reescribir la tabla.
-- COALESCE((…), false) en los CHECK de varias columnas (lección de M11): un CHECK ACEPTA cuando la expresión da NULL.
-- Compatible con el código de prod previo: nadie lee ni escribe nada de esto. Va ANTES del deploy. Sin enums (rollback
-- de código seguro), sin backfill, sin DROP, sin SET NOT NULL, sin UNIQUE sobre datos existentes. Sin GRANT: las tablas
-- nuevas los heredan por DEFAULT PRIVILEGES (kinesoft_app / kinesoft_service).
-- Locks (todos se retienen hasta el COMMIT): los ALTER de Tenant, Patient y Booking van PRIMERO, en ese orden, para
-- tomar los ACCESS EXCLUSIVE antes que nada (una tx de la app que lea Tenant y después escriba Patient/Booking no puede
-- quedar cruzada con la migración → sin deadlock; el CHECK de Tenant/Patient valida columnas recién creadas = todo
-- NULL, instantáneo). Después, las FK de las tablas nuevas toman SHARE ROW EXCLUSIVE sobre UserProfile y Exercise (choca
-- con escrituras, no con lecturas). lock_timeout 5 s: correr en un horario sin uso.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; AGENTS §4.3):
--   * únicos PARCIALES PatientUserAddress_primary_key, PatientExerciseShare_live_key, PortalLinkRequest_pending_key y el
--     índice parcial PortalOtpChallenge_emailKey_live_idx;
--   * FKs COMPUESTAS PatientExerciseShare_patient_tenant_fkey y PortalLinkRequest_patient_tenant_fkey (Prisma las modela
--     con `map:`, sin la FK simple paralela);
--   * todos los CHECK `<Tabla>_<algo>_check` de este archivo;
--   * las funciones patient_exercise_share_guard() y pp_no_hard_delete() y sus triggers "PatientExerciseShare_guard" y
--     "<Tabla>_no_hard_delete" (PatientUserProfile, PatientUserAddress, PatientExerciseShare, PortalLinkRequest);
--   * RLS: ENABLE + FORCE de las 5 tablas y las policies PatientExerciseShare_tenant_isolation y
--     PortalLinkRequest_tenant_isolation.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── (F) Tenant: autogestión del portal y aviso del mismo día (NULL = apagado) ───────────────────────────────────────
ALTER TABLE "Tenant"
  ADD COLUMN "portalCancelMinMinutes"     INTEGER,
  ADD COLUMN "portalRescheduleMinMinutes" INTEGER,
  ADD COLUMN "patientDayReminderHour"     SMALLINT;
ALTER TABLE "Tenant"
  -- 0..20160 = hasta 14 días de anticipación (presets 2/12/24/48/72 h en Configuración).
  ADD CONSTRAINT "Tenant_portalCancelMinMinutes_check"     CHECK ("portalCancelMinMinutes" IS NULL OR "portalCancelMinMinutes" BETWEEN 0 AND 20160),
  ADD CONSTRAINT "Tenant_portalRescheduleMinMinutes_check" CHECK ("portalRescheduleMinMinutes" IS NULL OR "portalRescheduleMinMinutes" BETWEEN 0 AND 20160),
  -- Hora AR del aviso del mismo día (presets 7, 8 y 9 h).
  ADD CONSTRAINT "Tenant_patientDayReminderHour_check"     CHECK ("patientDayReminderHour" IS NULL OR "patientDayReminderHour" BETWEEN 6 AND 11);

-- ── (G) Patient: ficha creada online y domicilio (todo NULL o completo) ─────────────────────────────────────────────
ALTER TABLE "Patient"
  ADD COLUMN "selfCreatedAt"       TIMESTAMP(3),
  ADD COLUMN "addressLine"         TEXT,
  ADD COLUMN "addressUnit"         TEXT,
  ADD COLUMN "addressCity"         TEXT,
  ADD COLUMN "addressProvinceCode" TEXT,
  ADD COLUMN "addressPostalCode"   TEXT,
  ADD COLUMN "addressUpdatedAt"    TIMESTAMP(3);
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_address_check" CHECK (COALESCE(
    ("addressLine" IS NULL AND "addressUnit" IS NULL AND "addressCity" IS NULL AND "addressProvinceCode" IS NULL
     AND "addressPostalCode" IS NULL AND "addressUpdatedAt" IS NULL)
 OR (char_length("addressLine") <= 120 AND char_length(btrim("addressLine")) >= 3
     AND ("addressUnit" IS NULL OR (char_length("addressUnit") <= 40 AND btrim("addressUnit") <> ''))
     AND char_length("addressCity") <= 80 AND char_length(btrim("addressCity")) >= 2
     AND "addressProvinceCode" IN ('C','B','K','H','U','X','W','E','P','Y','L','F','M','N','Q','R','A','J','D','Z','S','G','V','T')
     AND ("addressPostalCode" IS NULL OR "addressPostalCode" ~ '^[A-Za-z0-9]{4,8}$')
     AND "addressUpdatedAt" IS NOT NULL), false));

-- ── (H) Booking (tabla caliente): solo catálogo, sin DEFAULT ni CHECK → no reescribe la tabla ──────────────────────
ALTER TABLE "Booking"
  ADD COLUMN "patientDayReminderSentAt" TIMESTAMP(3),
  ADD COLUMN "patientReminder24hSentAt" TIMESTAMP(3);

-- ── (A) Perfil de la cuenta del paciente (SERVICE_ONLY) ─────────────────────────────────────────────────────────────
CREATE TABLE "PatientUserProfile" (
  "userId"              TEXT NOT NULL,
  "firstName"           TEXT,
  "lastName"            TEXT,
  "documentId"          TEXT,
  "dateOfBirth"         DATE,
  "phone"               TEXT,
  "billingName"         TEXT,
  "billingTaxId"        TEXT,
  "billingTaxCondition" TEXT,
  "termsVersion"        TEXT,
  "termsAcceptedAt"     TIMESTAMP(3),
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PatientUserProfile_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "PatientUserProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PatientUserProfile_names_check" CHECK (
        ("firstName" IS NULL OR (char_length("firstName") <= 80 AND btrim("firstName") <> ''))
    AND ("lastName"  IS NULL OR (char_length("lastName")  <= 80 AND btrim("lastName")  <> ''))),
  -- DNI / pasaporte: 4..20, empieza y termina con letra o dígito (en el medio también «.», «-» y espacio).
  CONSTRAINT "PatientUserProfile_documentId_check" CHECK (
    "documentId" IS NULL OR "documentId" ~ '^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$'),
  CONSTRAINT "PatientUserProfile_dateOfBirth_check" CHECK ("dateOfBirth" IS NULL OR "dateOfBirth" >= DATE '1900-01-01'),
  CONSTRAINT "PatientUserProfile_phone_check" CHECK ("phone" IS NULL OR char_length("phone") BETWEEN 6 AND 30),
  -- D-PP-14 / R6: «Datos de facturación» (los usa el consultorio si le hace una factura). DNI (7 u 8) o CUIT (11), sin
  -- guiones: 9 y 10 dígitos no son ni lo uno ni lo otro.
  CONSTRAINT "PatientUserProfile_billingName_check" CHECK (
    "billingName" IS NULL OR (char_length("billingName") <= 120 AND btrim("billingName") <> '')),
  CONSTRAINT "PatientUserProfile_billingTaxId_check" CHECK ("billingTaxId" IS NULL OR "billingTaxId" ~ '^([0-9]{7,8}|[0-9]{11})$'),
  CONSTRAINT "PatientUserProfile_billingTaxCondition_check" CHECK (
    "billingTaxCondition" IS NULL OR "billingTaxCondition" IN ('CONSUMIDOR_FINAL', 'MONOTRIBUTO', 'RESPONSABLE_INSCRIPTO', 'EXENTO')),
  -- Términos de la incorporación: versión y fecha juntas (o ninguna).
  CONSTRAINT "PatientUserProfile_terms_check" CHECK (COALESCE(
        ("termsVersion" IS NULL AND "termsAcceptedAt" IS NULL)
     OR ("termsVersion" ~ '^[0-9A-Za-z._-]{1,32}$' AND "termsAcceptedAt" IS NOT NULL), false))
);
ALTER TABLE "PatientUserProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientUserProfile" FORCE ROW LEVEL SECURITY;

-- ── (A)+(B) Domicilios de la cuenta (SERVICE_ONLY, baja lógica) ─────────────────────────────────────────────────────
CREATE TABLE "PatientUserAddress" (
  "id"           TEXT NOT NULL,
  "userId"       TEXT NOT NULL,
  "label"        TEXT,
  "line"         TEXT NOT NULL,
  "unit"         TEXT,
  "city"         TEXT NOT NULL,
  "provinceCode" TEXT NOT NULL,
  "postalCode"   TEXT,
  "notes"        TEXT,
  "isPrimary"    BOOLEAN NOT NULL DEFAULT false,
  "archivedAt"   TIMESTAMP(3),
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PatientUserAddress_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientUserAddress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PatientUserAddress_label_check" CHECK ("label" IS NULL OR (char_length("label") <= 40 AND btrim("label") <> '')),
  CONSTRAINT "PatientUserAddress_line_check" CHECK (char_length("line") <= 120 AND char_length(btrim("line")) >= 3),
  CONSTRAINT "PatientUserAddress_unit_check" CHECK ("unit" IS NULL OR (char_length("unit") <= 40 AND btrim("unit") <> '')),
  CONSTRAINT "PatientUserAddress_city_check" CHECK (char_length("city") <= 80 AND char_length(btrim("city")) >= 2),
  -- Las 24 jurisdicciones ISO 3166-2:AR sin «AR-» (= Location_provinceCode_check de M11).
  CONSTRAINT "PatientUserAddress_provinceCode_check" CHECK ("provinceCode" IN
    ('C','B','K','H','U','X','W','E','P','Y','L','F','M','N','Q','R','A','J','D','Z','S','G','V','T')),
  CONSTRAINT "PatientUserAddress_postalCode_check" CHECK ("postalCode" IS NULL OR "postalCode" ~ '^[A-Za-z0-9]{4,8}$'),
  CONSTRAINT "PatientUserAddress_notes_check" CHECK ("notes" IS NULL OR (char_length("notes") <= 200 AND btrim("notes") <> ''))
);
CREATE INDEX "PatientUserAddress_userId_idx" ON "PatientUserAddress"("userId");
-- PARCIAL (NO borrar): un principal VIVO por cuenta; archivar (D-PP-20) libera el principal sin borrar la fila.
CREATE UNIQUE INDEX "PatientUserAddress_primary_key" ON "PatientUserAddress"("userId") WHERE "isPrimary" AND "archivedAt" IS NULL;
ALTER TABLE "PatientUserAddress" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientUserAddress" FORCE ROW LEVEL SECURITY;

-- ── (C) Desafíos del código del portal (SERVICE_ONLY; NUNCA el código) ──────────────────────────────────────────────
CREATE TABLE "PortalOtpChallenge" (
  "id"           TEXT NOT NULL,
  "emailKey"     TEXT NOT NULL,
  "ipKey"        TEXT NOT NULL,
  "issued"       BOOLEAN NOT NULL,
  "attempts"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt"    TIMESTAMP(3) NOT NULL,
  "consumedAt"   TIMESTAMP(3),
  "supersededAt" TIMESTAMP(3),
  CONSTRAINT "PortalOtpChallenge_pkey" PRIMARY KEY ("id"),
  -- HMAC-SHA256 en hex minúscula (`kinesoft:portal-otp:v1`): ni el email ni la IP en claro.
  CONSTRAINT "PortalOtpChallenge_keys_check" CHECK ("emailKey" ~ '^[0-9a-f]{64}$' AND "ipKey" ~ '^[0-9a-f]{64}$'),
  -- La app corta a los 5 (C-PP2); el techo de la base es 10 por si el límite se mueve sin migración.
  CONSTRAINT "PortalOtpChallenge_attempts_check" CHECK ("attempts" BETWEEN 0 AND 10),
  -- La app vence a los 10 min (D-PP-11); la base no deja un desafío de más de 15 (el TTL de GoTrue es 1 h para todo).
  CONSTRAINT "PortalOtpChallenge_expires_check" CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '15 minutes'),
  -- Solo se consume lo que se emitió (issued = false nunca tuvo código).
  CONSTRAINT "PortalOtpChallenge_consumed_check" CHECK ("consumedAt" IS NULL OR ("issued" AND "consumedAt" >= "createdAt")),
  CONSTRAINT "PortalOtpChallenge_superseded_check" CHECK ("supersededAt" IS NULL OR "supersededAt" >= "createdAt")
);
-- Contadores por hora (3/h por email, 10/h por IP).
CREATE INDEX "PortalOtpChallenge_emailKey_createdAt_idx" ON "PortalOtpChallenge"("emailKey", "createdAt");
CREATE INDEX "PortalOtpChallenge_ipKey_createdAt_idx" ON "PortalOtpChallenge"("ipKey", "createdAt");
-- PARCIAL (NO borrar): el «último vivo» del email (verificar y marcar superseded al pedir otro). No es único a propósito:
-- dos pedidos simultáneos no deben dar 23505 (la respuesta es idéntica siempre); manda el más nuevo.
CREATE INDEX "PortalOtpChallenge_emailKey_live_idx" ON "PortalOtpChallenge"("emailKey", "createdAt" DESC)
  WHERE "consumedAt" IS NULL AND "supersededAt" IS NULL;
ALTER TABLE "PortalOtpChallenge" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortalOtpChallenge" FORCE ROW LEVEL SECURITY;

-- ── (D) Ejercicios compartidos con el paciente (por tenant) ─────────────────────────────────────────────────────────
CREATE TABLE "PatientExerciseShare" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "patientId"       TEXT NOT NULL,
  "exerciseId"      TEXT NOT NULL,
  "sets"            INTEGER,
  "reps"            INTEGER,
  "durationSeconds" INTEGER,
  "frequency"       TEXT,
  "instructions"    TEXT,
  "sharedByUserId"  TEXT NOT NULL,              -- sin FK, como createdByUserId: rastro
  "sharedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"       TIMESTAMP(3),
  "revokedByUserId" TEXT,                       -- sin FK
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PatientExerciseShare_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientExerciseShare_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PatientExerciseShare_patient_tenant_fkey" FOREIGN KEY ("patientId", "tenantId")
    REFERENCES "Patient"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION,
  -- RESTRICT: un ejercicio compartido (aunque esté revocado) no se borra; se archiva (D-PP-20).
  CONSTRAINT "PatientExerciseShare_exerciseId_fkey" FOREIGN KEY ("exerciseId") REFERENCES "Exercise"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- Prescripción opcional, con los topes del picker de sesiones.
  CONSTRAINT "PatientExerciseShare_prescription_check" CHECK (
        ("sets" IS NULL OR "sets" BETWEEN 1 AND 20)
    AND ("reps" IS NULL OR "reps" BETWEEN 1 AND 200)
    AND ("durationSeconds" IS NULL OR "durationSeconds" BETWEEN 1 AND 3600)),
  CONSTRAINT "PatientExerciseShare_text_check" CHECK (
        ("frequency" IS NULL OR (char_length("frequency") <= 80 AND btrim("frequency") <> ''))
    AND ("instructions" IS NULL OR (char_length("instructions") <= 1000 AND btrim("instructions") <> ''))),
  -- Revocado = fecha y quién, juntos, y no antes de compartir.
  CONSTRAINT "PatientExerciseShare_revoke_check" CHECK (
        ("revokedAt" IS NULL) = ("revokedByUserId" IS NULL)
    AND ("revokedAt" IS NULL OR "revokedAt" >= "sharedAt"))
);
CREATE INDEX "PatientExerciseShare_tenantId_patientId_idx" ON "PatientExerciseShare"("tenantId", "patientId");
-- La FK RESTRICT hacia Exercise se chequea por este índice (M10: toda FK con su índice).
CREATE INDEX "PatientExerciseShare_exerciseId_idx" ON "PatientExerciseShare"("exerciseId");
-- PARCIAL (NO borrar): un compartido VIVO por (ficha, ejercicio); revocado + nuevo convive.
CREATE UNIQUE INDEX "PatientExerciseShare_live_key" ON "PatientExerciseShare"("tenantId", "patientId", "exerciseId") WHERE "revokedAt" IS NULL;

-- INSERT: nace vivo y el ejercicio es del catálogo global o de ESTE consultorio, `kind = 'EXERCISE'` (una maniobra no
-- se le da al paciente) y no archivado. SIN FOR SHARE a propósito: con RLS un SELECT con lock exige policy de UPDATE y
-- los globales no la tienen para la app (mismo criterio que online_charge_guard de M18); archivar justo después de
-- compartir es inocuo (el portal no muestra archivados). UPDATE: identidad inmutable (consultorio, ficha, ejercicio,
-- quién y cuándo compartió); la prescripción de uno vivo se corrige; revocar es UNA vez y lo revocado queda congelado
-- (ni des-revocar ni tocar nada). El DELETE lo frena pp_no_hard_delete() (abajo), salvo las cascadas de Patient/Tenant.
-- Errores P0001 con mensaje claro (el texto es contrato: XS lo mapea a copy).
CREATE FUNCTION patient_exercise_share_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."revokedAt" IS NOT NULL OR NEW."revokedByUserId" IS NOT NULL THEN
      RAISE EXCEPTION 'PatientExerciseShare %: nace vivo (sin revocar); INSERT rechazado', NEW."id";
    END IF;
    PERFORM 1 FROM public."Exercise" e
     WHERE e."id" = NEW."exerciseId"
       AND (e."tenantId" IS NULL OR e."tenantId" = NEW."tenantId")
       AND e."kind" = 'EXERCISE' AND e."archivedAt" IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PatientExerciseShare %: el ejercicio % no es un ejercicio vivo del catálogo global ni de este consultorio; INSERT rechazado',
        NEW."id", NEW."exerciseId";
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF (NEW."id", NEW."tenantId", NEW."patientId", NEW."exerciseId", NEW."sharedByUserId", NEW."sharedAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."patientId", OLD."exerciseId", OLD."sharedByUserId", OLD."sharedAt") THEN
    RAISE EXCEPTION 'PatientExerciseShare %: identidad inmutable (consultorio, ficha, ejercicio, quién y cuándo se compartió); UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'PatientExerciseShare %: ya está revocado (se revoca una sola vez y queda congelado); UPDATE rechazado', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PatientExerciseShare_guard" BEFORE INSERT OR UPDATE ON "PatientExerciseShare"
  FOR EACH ROW EXECUTE FUNCTION patient_exercise_share_guard();
ALTER TABLE "PatientExerciseShare" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientExerciseShare" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PatientExerciseShare_tenant_isolation" ON "PatientExerciseShare"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

-- ── (E) R1: pedido de vínculo al consultorio (por tenant) ───────────────────────────────────────────────────────────
CREATE TABLE "PortalLinkRequest" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "patientId"       TEXT NOT NULL,
  "userId"          TEXT NOT NULL,
  "bookingId"       TEXT,                       -- rastro SIN FK (ver cabecera)
  "status"          TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt"       TIMESTAMP(3),
  "decidedByUserId" TEXT,                       -- sin FK; NULL si lo resolvió el sistema
  CONSTRAINT "PortalLinkRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PortalLinkRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PortalLinkRequest_patient_tenant_fkey" FOREIGN KEY ("patientId", "tenantId")
    REFERENCES "Patient"("id", "tenantId") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "PortalLinkRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "UserProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- TEXT + CHECK y no enum: sin ADD VALUE fuera de tx ni rollback inseguro (precedente M15).
  CONSTRAINT "PortalLinkRequest_status_check" CHECK ("status" IN ('PENDING', 'LINKED', 'DISMISSED')),
  CONSTRAINT "PortalLinkRequest_decided_check" CHECK (COALESCE(
        ("status" = 'PENDING' AND "decidedAt" IS NULL AND "decidedByUserId" IS NULL)
     OR ("status" <> 'PENDING' AND "decidedAt" IS NOT NULL AND "decidedAt" >= "createdAt"), false))
);
-- Bandeja del consultorio (campana + perfil del paciente) y «Le pedimos a <Consultorio> que te vincule» (por cuenta).
CREATE INDEX "PortalLinkRequest_tenantId_status_idx" ON "PortalLinkRequest"("tenantId", "status");
CREATE INDEX "PortalLinkRequest_userId_idx" ON "PortalLinkRequest"("userId");
-- PARCIAL (NO borrar): un solo pedido PENDING por (consultorio, ficha, cuenta).
CREATE UNIQUE INDEX "PortalLinkRequest_pending_key" ON "PortalLinkRequest"("tenantId", "patientId", "userId") WHERE "status" = 'PENDING';
ALTER TABLE "PortalLinkRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PortalLinkRequest" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PortalLinkRequest_tenant_isolation" ON "PortalLinkRequest"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());


-- ── (B) D-PP-20 en la base: sin borrado duro (salvo cascadas) ───────────────────────────────────────────────────────
-- Un DELETE directo (app, service u owner) llega con pg_trigger_depth() = 1 y se rechaza; el de una cascada de RI (borrar
-- la Patient, el Tenant o el UserProfile) llega desde el trigger de la FK, con depth 2, y pasa: esas bajas son del
-- Bloque C y no se frenan acá. Mensaje sin PHI (solo la tabla). Mismo criterio que el DELETE de ClinicalNote (M9).
CREATE FUNCTION pp_no_hard_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '%: no se borra en forma definitiva (baja lógica: archivar, revocar o decidir); DELETE rechazado', TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER "PatientUserProfile_no_hard_delete" BEFORE DELETE ON "PatientUserProfile"
  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();
CREATE TRIGGER "PatientUserAddress_no_hard_delete" BEFORE DELETE ON "PatientUserAddress"
  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();
CREATE TRIGGER "PatientExerciseShare_no_hard_delete" BEFORE DELETE ON "PatientExerciseShare"
  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();
CREATE TRIGGER "PortalLinkRequest_no_hard_delete" BEFORE DELETE ON "PortalLinkRequest"
  FOR EACH ROW EXECUTE FUNCTION pp_no_hard_delete();
COMMIT;
