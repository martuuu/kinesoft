-- M33 · bc_cargos_ausencia (Bloque C · BC3 «Cargos por ausencia», ola W0, sesión AUS-MIG; SOLA, encabeza W0). ADR-048.
-- Diseño: wip-20/bc-design-aus.md §B + C-AUS1..10, C-4B. ADITIVA (expand). Decisiones 15-18, 29, 31-34 de Martin (10-nov).
-- Verificado contra el esquema vivo (AUS-MIG, 14-nov, Docker con M32): tablas, columnas, enums (BookingStatus,
-- OnlineChargeOrigin/Kind, BookingPaymentMethod), destinos de FK compuesta (Booking_id_tenantId_patientId_key,
-- Practitioner_id_tenantId_key), app_current_tenant_id(), el único trigger previo de Booking (Booking_import_autoassign) y
-- el md5 de online_charge_guard antes del cambio (= ddcd83cd… de M28). Los bloques OPCIONALES H-1 y H-2 del diseño NO van acá.
-- Por qué:
--   (A) Rastro de cierre en Booking (cancelledAt, cancelledByUserId, cancelSource, noShowAt, noShowByUserId): las
--       cancelaciones tardías y los cargos necesitan CUÁNDO, QUIÉN y POR QUÉ CAMINO se cerró un turno. La hora la pone
--       la BASE (trigger Booking_close_stamp, BEFORE, con WHEN): ningún camino puede olvidarla ni falsearla; la fuente y
--       quién las pone cada camino en el MISMO UPDATE (un UPDATE viejo sin fuente queda 'UNKNOWN', así el rollback de
--       código es seguro). Sin transición de estado el rastro no cambia (el trigger restaura OLD). Reactivar lo limpia.
--       Es el SEGUNDO trigger de Booking (el primero, Booking_import_autoassign de M30, es AFTER ... OF "patientId": no
--       se pisan). Sin backfill: los cerrados de antes quedan con el rastro NULL (Reportes: «Se registran desde …»).
--   (B) 4B de F2 (decisión P3/P4 por default): marca propia «A cargo de la OS» (copagoInsurerAt/ById), el copago que
--       tomó la OS (copagoInsurerCents, P4 = arancel + copago) y lo que pagó de verdad (insurerPaidCents; NULL = el
--       arancel, como hoy, D-CF2-19). 3A sigue escribiendo copagoCents = 0 (el nivel 1 de la escalera): lib/copago.ts y
--       lib/copago-owed.ts NO cambian. Backfill desde el audit de 3A (booking.copago.insurer_defer sin un undefer
--       posterior), calculado ANTES de tomar Booking (tabla temporal) para no leer AuditEvent con Booking bloqueado.
--   (C) PractitionerBookingPolicy: plazos (cancelar/reprogramar) y seña POR PROFESIONAL (decisión 33). NULL = hereda
--       (plazo: Tenant.portalCancelMinMinutes/portalRescheduleMinMinutes; seña: BookingPaymentPolicy, EN BLOQUE).
--   (D) AbsenceFeeRule: la multa, versionada y append-only (molde PractitionerRevenueShare de M21): una vigente por
--       consultorio (practitionerId NULL) y una por profesional; cambiar = cerrar + abrir; apagar = versión active=false;
--       volver a heredar = cerrar la del profesional. Nunca se borra (guard).
--   (E) BookingFee: el cargo por ausencia. Un vivo por turno (único PARCIAL). Monto, regla y lo aplicado de la seña
--       inmutables; transiciones válidas en la base; nunca se borra (guard). El turno tiene que estar cerrado con el
--       motivo del cargo, no ser de plan y ser del profesional del cargo (C-AUS1/E9).
--   (F) OnlineCharge."feeId": el pago de un cargo es un LINK FREE sin turno, sin plan y NUNCA imputable (CHECK de forma
--       compatible con OnlineCharge_shape_check de M18 y OnlineCharge_program_shape_check de M28). online_charge_guard:
--       cuerpo de M28 LITERAL + "feeId" en la identidad + validación del cargo al INSERT + «fee-applied»: no se imputa a
--       otro turno un cobro de un turno cuyo cargo vivo consume lo pagado de antemano (C-AUS2).
-- Compatible con el código de prod previo: nadie lee lo nuevo; columnas NULL; el trigger estampa 'UNKNOWN' a lo que el
-- código viejo cancele (CHECK satisfecho). Va ANTES del deploy. Sin enums (TEXT + CHECK: ADD VALUE no corre en una tx).
-- Sin GRANT: las tablas nuevas heredan DEFAULT PRIVILEGES (kinesoft_app / kinesoft_service), como M30/M32
-- (collectRolesChecks del precheck lo verifica). Sin DROP, sin SET NOT NULL sobre columnas existentes.
-- Locks (hasta el COMMIT; lección de M27/M28): (0) ACCESS SHARE AuditEvent (tabla temporal) → (1) ACCESS EXCLUSIVE
--   Booking (ADD COLUMN solo catálogo + UN recorrido para los 3 CHECK + 2 índices parciales + trigger + backfill de pocas
--   filas) → (2) tablas nuevas (SHARE ROW EXCLUSIVE Tenant/Practitioner por sus FK; Booking ya tomado) → (3) ACCESS
--   EXCLUSIVE OnlineCharge. Booking ANTES que OnlineCharge = el orden del webhook (Booking FOR UPDATE → OnlineCharge).
--   No existe un orden sin ciclos con todos los caminos (el cron que anula cobros dispara el resync de Booking al revés):
--   un 40P01 se trata como un 55P03 → la tx vuelve atrás entera → `migrate resolve --rolled-back
--   20261115120000_bc_cargos_ausencia` y reintentar en un horario sin uso y sin reservas pagándose (pre.M33.liveHolds).
-- DRIFT ACEPTADO (NO borrar si `migrate diff`/`migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):
--   * los CHECK Booking_close_trail_check, Booking_copago_insurer_check, Booking_insurer_paid_cents_check,
--     OnlineCharge_fee_shape_check y TODOS los de las 3 tablas nuevas;
--   * los parciales Booking_tenantId_cancelledAt_idx, Booking_tenantId_copagoInsurerAt_idx, OnlineCharge_feeId_idx,
--     OnlineCharge_feeId_live_link_key, AbsenceFeeRule_clinic_open_key, AbsenceFeeRule_practitioner_open_key,
--     BookingFee_bookingId_live_key, BookingFee_tenantId_patientId_pending_idx, BookingFee_tenantId_paidAt_manual_idx;
--   * las FKs COMPUESTAS BookingFee_booking_tenant_patient_fkey y OnlineCharge_fee_tenant_patient_fkey (Prisma modela
--     solo las simples);
--   * funciones booking_close_stamp(), absence_fee_rule_guard(), booking_fee_guard() y online_charge_guard() reemplazada;
--     triggers "Booking_close_stamp", "AbsenceFeeRule_{guard,no_truncate}", "BookingFee_{guard,no_truncate}";
--   * RLS ENABLE + FORCE y policies <Tabla>_tenant_isolation de las 3 tablas nuevas.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Guarda del backfill 4B (B0 lee AuditEvent y el UPDATE escribe Booking, las dos FORCE RLS): con row_security = off, un
-- rol que migre SIN BYPASSRLS FALLA fuerte («query would be affected by row-level security policy») en vez de
-- backfillear 0 filas en silencio (molde agenda_foundations / plans_booking_link). Con superuser/BYPASSRLS es un no-op.
SET LOCAL row_security = off;

-- ── (B0) Candidatos del backfill 4B, ANTES de tomar Booking ─────────────────────────────────────────────────────────
-- Último evento de 3A por turno; vale solo si es un «pasar a la OS» (sin un «volver al paciente» después).
CREATE TEMP TABLE m33_f2_defer ON COMMIT DROP AS
SELECT a."tenantId", a."entityId" AS "bookingId", a."createdAt", a."actorId", a."cents"
  FROM (
    SELECT DISTINCT ON (e."tenantId", e."entityId")
           e."tenantId", e."entityId", e."action", e."createdAt", e."actorId",
           CASE WHEN jsonb_typeof(e."payload"->'fromCents') = 'number'
                     AND (e."payload"->>'fromCents') ~ '^[0-9]{1,9}$'
                THEN (e."payload"->>'fromCents')::integer END AS "cents"
      FROM "AuditEvent" e
     WHERE e."entity" = 'Booking' AND e."entityId" IS NOT NULL
       AND e."action" IN ('booking.copago.insurer_defer', 'booking.copago.insurer_undefer')
     ORDER BY e."tenantId", e."entityId", e."createdAt" DESC, e."id" DESC
  ) a
 WHERE a."action" = 'booking.copago.insurer_defer' AND a."cents" IS NOT NULL AND a."cents" <= 100000000;

-- ── (A)+(B) Booking: UNA sentencia (ACCESS EXCLUSIVE; columnas solo catálogo; los 3 CHECK en un solo recorrido) ─────
ALTER TABLE "Booking"
  ADD COLUMN "cancelledAt"        TIMESTAMP(3),
  ADD COLUMN "cancelledByUserId"  TEXT,          -- UserProfile.id, sin FK (como copagoCollectedById)
  ADD COLUMN "cancelSource"       TEXT,
  ADD COLUMN "noShowAt"           TIMESTAMP(3),
  ADD COLUMN "noShowByUserId"     TEXT,          -- sin FK
  ADD COLUMN "copagoInsurerAt"    TIMESTAMP(3),  -- 4B: «A cargo de la OS»
  ADD COLUMN "copagoInsurerById"  TEXT,          -- sin FK
  ADD COLUMN "copagoInsurerCents" INTEGER,       -- 4B/P4: el copago que tomó la OS (instantánea al pasarlo)
  ADD COLUMN "insurerPaidCents"   INTEGER,       -- 4B: lo que pagó la OS al confirmar (NULL = el arancel)
  ADD CONSTRAINT "Booking_close_trail_check" CHECK (
        ("cancelSource" IS NULL OR "cancelSource" IN
           ('STAFF', 'PATIENT_PORTAL', 'PATIENT_LINK', 'BLOCK', 'PLAN', 'ARCHIVE', 'HOLD_LAPSED', 'UNKNOWN'))
    AND ("status" = 'CANCELLED' OR ("cancelledAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelSource" IS NULL))
    AND ("cancelledAt" IS NOT NULL OR ("cancelledByUserId" IS NULL AND "cancelSource" IS NULL))
    AND ("cancelledAt" IS NULL OR "cancelSource" IS NOT NULL)
    AND ("status" = 'NO_SHOW' OR ("noShowAt" IS NULL AND "noShowByUserId" IS NULL))
    AND ("noShowByUserId" IS NULL OR "noShowAt" IS NOT NULL)),
  ADD CONSTRAINT "Booking_copago_insurer_check" CHECK (
        (("copagoInsurerAt" IS NULL) = ("copagoInsurerCents" IS NULL))
    AND ("copagoInsurerById" IS NULL OR "copagoInsurerAt" IS NOT NULL)
    AND ("copagoInsurerCents" IS NULL OR "copagoInsurerCents" BETWEEN 0 AND 100000000)
    AND ("copagoInsurerAt" IS NULL OR "patientId" IS NOT NULL)),
  ADD CONSTRAINT "Booking_insurer_paid_cents_check" CHECK (
        "insurerPaidCents" IS NULL OR ("insurerPaidCents" BETWEEN 0 AND 100000000 AND "insurerPaidAt" IS NOT NULL));

-- PARCIALES (NO borrar): «Se registran desde» (min por consultorio) y «Pendiente de la OS» (4B, C-REP (d)).
CREATE INDEX "Booking_tenantId_cancelledAt_idx" ON "Booking"("tenantId", "cancelledAt") WHERE "cancelledAt" IS NOT NULL;
CREATE INDEX "Booking_tenantId_copagoInsurerAt_idx" ON "Booking"("tenantId", "copagoInsurerAt")
  WHERE "copagoInsurerAt" IS NOT NULL AND "insurerPaidAt" IS NULL;

-- Rastro de cierre: la hora la pone la base; sin transición, el rastro no se mueve; reactivar lo limpia.
-- clock_timestamp (no now()): now() es el inicio de la tx; TIMESTAMP(3) en UTC como M28/M30.
CREATE FUNCTION booking_close_stamp() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  ts timestamp(3) := date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC');
BEGIN
  IF NEW."status" IS NOT DISTINCT FROM OLD."status" THEN
    NEW."cancelledAt" := OLD."cancelledAt";
    NEW."cancelledByUserId" := OLD."cancelledByUserId";
    NEW."cancelSource" := OLD."cancelSource";
    NEW."noShowAt" := OLD."noShowAt";
    NEW."noShowByUserId" := OLD."noShowByUserId";
    RETURN NEW;
  END IF;
  IF NEW."status" = 'CANCELLED' THEN
    NEW."cancelledAt" := ts;
    NEW."cancelSource" := COALESCE(NEW."cancelSource", 'UNKNOWN');
  ELSE
    NEW."cancelledAt" := NULL;
    NEW."cancelledByUserId" := NULL;
    NEW."cancelSource" := NULL;
  END IF;
  IF NEW."status" = 'NO_SHOW' THEN
    NEW."noShowAt" := ts;
  ELSE
    NEW."noShowAt" := NULL;
    NEW."noShowByUserId" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "Booking_close_stamp"
  BEFORE UPDATE OF "status", "cancelledAt", "cancelledByUserId", "cancelSource", "noShowAt", "noShowByUserId" ON "Booking"
  FOR EACH ROW
  WHEN (OLD."status" IS DISTINCT FROM NEW."status"
        OR (OLD."cancelledAt", OLD."cancelledByUserId", OLD."cancelSource", OLD."noShowAt", OLD."noShowByUserId")
           IS DISTINCT FROM (NEW."cancelledAt", NEW."cancelledByUserId", NEW."cancelSource", NEW."noShowAt", NEW."noShowByUserId"))
  EXECUTE FUNCTION booking_close_stamp();

-- Backfill 4B (pocas filas): sin mover "updatedAt" (no es una edición del staff; no debe dar «stale»).
UPDATE "Booking" b
   SET "copagoInsurerAt" = d."createdAt", "copagoInsurerById" = d."actorId", "copagoInsurerCents" = d."cents"
  FROM m33_f2_defer d
 WHERE b."id" = d."bookingId" AND b."tenantId" = d."tenantId"
   AND b."copagoCents" = 0 AND b."patientId" IS NOT NULL AND b."insurerPaidAt" IS NULL AND b."copagoInsurerAt" IS NULL;

-- ── (C) PractitionerBookingPolicy ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "PractitionerBookingPolicy" (
  "practitionerId"       TEXT NOT NULL,
  "tenantId"             TEXT NOT NULL,
  "cancelMinMinutes"     INTEGER,      -- NULL = hereda Tenant.portalCancelMinMinutes
  "rescheduleMinMinutes" INTEGER,      -- NULL = hereda Tenant.portalRescheduleMinMinutes
  "depositMode"          TEXT,         -- NULL = la seña del consultorio EN BLOQUE (los 4 campos)
  "depositKind"          TEXT,
  "depositFixedCents"    INTEGER,
  "depositPercentBps"    INTEGER,
  "updatedByUserId"      TEXT,         -- sin FK: rastro
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PractitionerBookingPolicy_pkey" PRIMARY KEY ("practitionerId"),
  CONSTRAINT "PractitionerBookingPolicy_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PractitionerBookingPolicy_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId", "tenantId")
    REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  -- Mismos topes que Tenant_portal*_check de M27 (0..14 días).
  CONSTRAINT "PractitionerBookingPolicy_windows_check" CHECK (
        ("cancelMinMinutes" IS NULL OR "cancelMinMinutes" BETWEEN 0 AND 20160)
    AND ("rescheduleMinMinutes" IS NULL OR "rescheduleMinMinutes" BETWEEN 0 AND 20160)),
  -- Espejo de BookingPaymentPolicy_amount_check (M18) + «todo o nada».
  CONSTRAINT "PractitionerBookingPolicy_deposit_check" CHECK (COALESCE(
      ("depositMode" IS NULL AND "depositKind" IS NULL AND "depositFixedCents" IS NULL AND "depositPercentBps" IS NULL)
   OR ("depositMode" IN ('OFF', 'OPTIONAL', 'REQUIRED') AND (
          ("depositKind" = 'COPAGO'  AND "depositFixedCents" IS NULL AND "depositPercentBps" IS NULL)
       OR ("depositKind" = 'FIXED'   AND "depositFixedCents" BETWEEN 100 AND 100000000 AND "depositPercentBps" IS NULL)
       OR ("depositKind" = 'PERCENT' AND "depositPercentBps" BETWEEN 1 AND 10000 AND "depositFixedCents" IS NULL))), false))
);
-- 1:1 para Prisma (la relación es compuesta por consultorio) + índice de la FK a Tenant (M10).
CREATE UNIQUE INDEX "PractitionerBookingPolicy_practitionerId_tenantId_key" ON "PractitionerBookingPolicy"("practitionerId", "tenantId");
CREATE INDEX "PractitionerBookingPolicy_tenantId_idx" ON "PractitionerBookingPolicy"("tenantId");

-- ── (D) AbsenceFeeRule (versionada, append-only) ────────────────────────────────────────────────────────────────────
CREATE TABLE "AbsenceFeeRule" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "practitionerId"  TEXT,               -- NULL = la del consultorio
  "active"          BOOLEAN NOT NULL,   -- false = apagada desde effectiveFrom
  "amountKind"      TEXT NOT NULL,      -- FIXED | PERCENT (sobre particularQuoteCents)
  "fixedCents"      INTEGER,
  "percentBps"      INTEGER,
  "onNoShow"        BOOLEAN NOT NULL,
  "onLateCancel"    BOOLEAN NOT NULL,
  "chargeViaMp"     BOOLEAN NOT NULL,
  "effectiveFrom"   TIMESTAMP(3) NOT NULL,
  "effectiveTo"     TIMESTAMP(3),
  "createdByUserId" TEXT,               -- sin FK
  "closedByUserId"  TEXT,               -- sin FK
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AbsenceFeeRule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AbsenceFeeRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "AbsenceFeeRule_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId", "tenantId")
    REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "AbsenceFeeRule_amount_check" CHECK (COALESCE(
      ("amountKind" = 'FIXED'   AND "fixedCents" BETWEEN 100 AND 100000000 AND "percentBps" IS NULL)
   OR ("amountKind" = 'PERCENT' AND "percentBps" BETWEEN 1 AND 10000 AND "fixedCents" IS NULL), false)),
  CONSTRAINT "AbsenceFeeRule_triggers_check" CHECK (NOT "active" OR "onNoShow" OR "onLateCancel"),
  CONSTRAINT "AbsenceFeeRule_period_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "AbsenceFeeRule_id_tenantId_key" ON "AbsenceFeeRule"("id", "tenantId");   -- destino de FK compuesta
-- PARCIALES (NO borrar): una vigente por consultorio y una por profesional.
CREATE UNIQUE INDEX "AbsenceFeeRule_clinic_open_key" ON "AbsenceFeeRule"("tenantId")
  WHERE "practitionerId" IS NULL AND "effectiveTo" IS NULL;
CREATE UNIQUE INDEX "AbsenceFeeRule_practitioner_open_key" ON "AbsenceFeeRule"("tenantId", "practitionerId")
  WHERE "practitionerId" IS NOT NULL AND "effectiveTo" IS NULL;
CREATE INDEX "AbsenceFeeRule_tenantId_practitionerId_effectiveFrom_idx" ON "AbsenceFeeRule"("tenantId", "practitionerId", "effectiveFrom");
CREATE INDEX "AbsenceFeeRule_practitionerId_idx" ON "AbsenceFeeRule"("practitionerId");

-- Solo se cierra una vigente (effectiveTo NULL → valor, + closedByUserId); el resto inmutable; nunca se reabre ni se borra.
CREATE FUNCTION absence_fee_rule_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'AbsenceFeeRule no se borra nunca (se cierra): % rechazado', TG_OP;
  END IF;
  IF OLD."effectiveTo" IS NOT NULL OR NEW."effectiveTo" IS NULL
     OR (NEW."id", NEW."tenantId", NEW."practitionerId", NEW."active", NEW."amountKind", NEW."fixedCents", NEW."percentBps",
         NEW."onNoShow", NEW."onLateCancel", NEW."chargeViaMp", NEW."effectiveFrom", NEW."createdByUserId", NEW."createdAt")
        IS DISTINCT FROM
        (OLD."id", OLD."tenantId", OLD."practitionerId", OLD."active", OLD."amountKind", OLD."fixedCents", OLD."percentBps",
         OLD."onNoShow", OLD."onLateCancel", OLD."chargeViaMp", OLD."effectiveFrom", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'AbsenceFeeRule %: solo se cierra una versión vigente; UPDATE rechazado', OLD."id" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "AbsenceFeeRule_guard" BEFORE UPDATE OR DELETE ON "AbsenceFeeRule"
  FOR EACH ROW EXECUTE FUNCTION absence_fee_rule_guard();
CREATE TRIGGER "AbsenceFeeRule_no_truncate" BEFORE TRUNCATE ON "AbsenceFeeRule"
  FOR EACH STATEMENT EXECUTE FUNCTION absence_fee_rule_guard();

-- ── (E) BookingFee ──────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "BookingFee" (
  "id"                  TEXT NOT NULL,
  "tenantId"            TEXT NOT NULL,
  "bookingId"           TEXT NOT NULL,
  "patientId"           TEXT NOT NULL,            -- el del turno (invitado = sin cargo, E9)
  "practitionerId"      TEXT NOT NULL,            -- instantánea: fila de Caja y gate de perdonar
  "kind"                TEXT NOT NULL,            -- NO_SHOW | LATE_CANCEL
  "ruleId"              TEXT NOT NULL,            -- versión vigente en Booking.createdAt
  "amountCents"         INTEGER NOT NULL,         -- la multa entera
  "depositAppliedCents" INTEGER NOT NULL DEFAULT 0, -- min(multa, pagado de antemano), C-AUS2
  "status"              TEXT NOT NULL DEFAULT 'PENDING',
  "origin"              TEXT NOT NULL,            -- STAFF | STAFF_LATER | PATIENT_PORTAL | PATIENT_LINK
  "idempotencyKey"      TEXT NOT NULL,
  "createdByUserId"     TEXT,                     -- sin FK; NULL = invitado del link de gestión
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "paidAt"              TIMESTAMP(3),
  "paidVia"             TEXT,                     -- DEPOSIT | MANUAL | ONLINE
  "paymentMethod"       "BookingPaymentMethod",   -- MANUAL (C-AS2)
  "collectedById"       TEXT,                     -- MANUAL, sin FK
  "paidChargeId"        TEXT,                     -- ONLINE: el OnlineCharge que lo pagó (sin FK: evita el ciclo)
  "waivedAt"            TIMESTAMP(3),
  "waivedByUserId"      TEXT,                     -- sin FK; NULL = webhook (refunded)
  "waiveReason"         TEXT,                     -- manual | reactivated | refunded
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BookingFee_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BookingFee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "BookingFee_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "BookingFee_booking_tenant_patient_fkey" FOREIGN KEY ("bookingId", "tenantId", "patientId")
    REFERENCES "Booking"("id", "tenantId", "patientId") ON DELETE RESTRICT,
  CONSTRAINT "BookingFee_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId", "tenantId")
    REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "BookingFee_rule_tenant_fkey" FOREIGN KEY ("ruleId", "tenantId")
    REFERENCES "AbsenceFeeRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "BookingFee_kind_check" CHECK ("kind" IN ('NO_SHOW', 'LATE_CANCEL')),
  CONSTRAINT "BookingFee_origin_check" CHECK ("origin" IN ('STAFF', 'STAFF_LATER', 'PATIENT_PORTAL', 'PATIENT_LINK')),
  CONSTRAINT "BookingFee_amount_check" CHECK ("amountCents" BETWEEN 100 AND 100000000
    AND "depositAppliedCents" BETWEEN 0 AND "amountCents"),
  CONSTRAINT "BookingFee_idempotencyKey_check" CHECK (char_length("idempotencyKey") BETWEEN 8 AND 120),
  CONSTRAINT "BookingFee_state_check" CHECK (COALESCE(
      ("status" = 'PENDING' AND "depositAppliedCents" < "amountCents"
         AND "paidAt" IS NULL AND "paidVia" IS NULL AND "paymentMethod" IS NULL AND "collectedById" IS NULL
         AND "paidChargeId" IS NULL AND "waivedAt" IS NULL AND "waivedByUserId" IS NULL AND "waiveReason" IS NULL)
   OR ("status" = 'PAID' AND "paidAt" IS NOT NULL AND "paidVia" IS NOT NULL
         AND "waivedAt" IS NULL AND "waivedByUserId" IS NULL AND "waiveReason" IS NULL)
   OR ("status" = 'WAIVED' AND "waivedAt" IS NOT NULL
         AND ("waiveReason" IN ('manual', 'reactivated') OR ("waiveReason" = 'refunded' AND "paidVia" = 'ONLINE'))), false)),
  CONSTRAINT "BookingFee_paid_via_check" CHECK (COALESCE(
      ("paidVia" IS NULL AND "paidAt" IS NULL AND "paymentMethod" IS NULL AND "collectedById" IS NULL AND "paidChargeId" IS NULL)
   OR ("paidVia" = 'MANUAL'  AND "paidAt" IS NOT NULL AND "paymentMethod" IS NOT NULL AND "collectedById" IS NOT NULL
         AND "paidChargeId" IS NULL)
   OR ("paidVia" = 'ONLINE'  AND "paidAt" IS NOT NULL AND "paidChargeId" IS NOT NULL
         AND "paymentMethod" IS NULL AND "collectedById" IS NULL)
   OR ("paidVia" = 'DEPOSIT' AND "paidAt" IS NOT NULL AND "depositAppliedCents" = "amountCents"
         AND "paymentMethod" IS NULL AND "collectedById" IS NULL AND "paidChargeId" IS NULL), false))
);
CREATE UNIQUE INDEX "BookingFee_id_tenantId_patientId_key" ON "BookingFee"("id", "tenantId", "patientId"); -- destino FK de OnlineCharge
CREATE UNIQUE INDEX "BookingFee_tenantId_idempotencyKey_key" ON "BookingFee"("tenantId", "idempotencyKey");
-- PARCIAL (NO borrar): un cargo vivo por turno (perdonado no cuenta: «Generar cargo» puede volver a crearlo).
CREATE UNIQUE INDEX "BookingFee_bookingId_live_key" ON "BookingFee"("bookingId") WHERE "status" IN ('PENDING', 'PAID');
CREATE INDEX "BookingFee_bookingId_idx" ON "BookingFee"("bookingId");                  -- FK RESTRICT + lecturas por turno
CREATE INDEX "BookingFee_tenantId_createdAt_idx" ON "BookingFee"("tenantId", "createdAt"); -- FK a Tenant (M10) + Reportes
CREATE INDEX "BookingFee_ruleId_idx" ON "BookingFee"("ruleId");
CREATE INDEX "BookingFee_practitionerId_idx" ON "BookingFee"("practitionerId");
-- PARCIALES (NO borrar): «Debe $X» de Recepción (C-AUS9) y la rama manual de Caja/Ingresos (C-AUS5).
CREATE INDEX "BookingFee_tenantId_patientId_pending_idx" ON "BookingFee"("tenantId", "patientId") WHERE "status" = 'PENDING';
CREATE INDEX "BookingFee_tenantId_paidAt_manual_idx" ON "BookingFee"("tenantId", "paidAt")
  WHERE "status" = 'PAID' AND "paidVia" = 'MANUAL';

-- Errores P0001 con mensaje claro y sin PHI (el texto es contrato: AUS-FEE lo mapea a copy).
CREATE FUNCTION booking_fee_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  b record;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'BookingFee no se borra nunca (se perdona): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NOT (NEW."status" = 'PENDING' OR (NEW."status" = 'PAID' AND NEW."paidVia" = 'DEPOSIT')) THEN
      RAISE EXCEPTION 'BookingFee %: nace PENDING o PAID por lo pagado de antemano; INSERT rechazado', NEW."id";
    END IF;
    -- El caller ya tiene el turno FOR UPDATE (C-AUS6): sin lock acá.
    SELECT bk."status", bk."practitionerId", bk."programId" INTO b FROM public."Booking" bk
     WHERE bk."id" = NEW."bookingId" AND bk."tenantId" = NEW."tenantId" AND bk."patientId" = NEW."patientId";
    IF NOT FOUND OR b."practitionerId" <> NEW."practitionerId" OR b."programId" IS NOT NULL
       OR (NEW."kind" = 'NO_SHOW' AND b."status" <> 'NO_SHOW')
       OR (NEW."kind" = 'LATE_CANCEL' AND b."status" <> 'CANCELLED') THEN
      RAISE EXCEPTION 'BookingFee %: el turno % no está cerrado con ese motivo, es de un plan o no es de ese profesional; INSERT rechazado', NEW."id", NEW."bookingId";
    END IF;
    PERFORM 1 FROM public."AbsenceFeeRule" r
     WHERE r."id" = NEW."ruleId" AND r."tenantId" = NEW."tenantId"
       AND (r."practitionerId" IS NULL OR r."practitionerId" = NEW."practitionerId");
    IF NOT FOUND THEN
      RAISE EXCEPTION 'BookingFee %: la regla % no es del consultorio ni de ese profesional; INSERT rechazado', NEW."id", NEW."ruleId";
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF (NEW."id", NEW."tenantId", NEW."bookingId", NEW."patientId", NEW."practitionerId", NEW."kind", NEW."ruleId",
      NEW."amountCents", NEW."depositAppliedCents", NEW."origin", NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."bookingId", OLD."patientId", OLD."practitionerId", OLD."kind", OLD."ruleId",
      OLD."amountCents", OLD."depositAppliedCents", OLD."origin", OLD."idempotencyKey", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'BookingFee %: identidad, monto y regla inmutables; UPDATE rechazado', OLD."id";
  END IF;
  IF NEW."status" IS NOT DISTINCT FROM OLD."status" THEN
    IF (NEW."paidAt", NEW."paidVia", NEW."paymentMethod", NEW."collectedById", NEW."paidChargeId",
        NEW."waivedAt", NEW."waivedByUserId", NEW."waiveReason")
       IS DISTINCT FROM
       (OLD."paidAt", OLD."paidVia", OLD."paymentMethod", OLD."collectedById", OLD."paidChargeId",
        OLD."waivedAt", OLD."waivedByUserId", OLD."waiveReason") THEN
      RAISE EXCEPTION 'BookingFee %: el cobro y el perdón cambian solo con el estado; UPDATE rechazado', OLD."id";
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD."status" = 'PENDING' AND NEW."status" = 'PAID' AND NEW."paidVia" IN ('MANUAL', 'ONLINE'))
    OR (OLD."status" = 'PENDING' AND NEW."status" = 'WAIVED' AND NEW."waiveReason" IN ('manual', 'reactivated'))
    OR (OLD."status" = 'PAID' AND NEW."status" = 'PENDING' AND OLD."paidVia" = 'MANUAL')
    OR (OLD."status" = 'PAID' AND NEW."status" = 'WAIVED'
        AND ((OLD."paidVia" = 'DEPOSIT' AND NEW."waiveReason" IN ('manual', 'reactivated'))
          OR (OLD."paidVia" = 'ONLINE' AND NEW."waiveReason" = 'refunded')))) THEN
    RAISE EXCEPTION 'BookingFee %: transición % → % no permitida', OLD."id", OLD."status", NEW."status";
  END IF;
  -- Perdonar algo cobrado conserva el rastro del cobro (Caja deja de contarlo por el estado, nunca borrándolo).
  IF OLD."status" = 'PAID' AND NEW."status" = 'WAIVED'
     AND (NEW."paidAt", NEW."paidVia", NEW."paymentMethod", NEW."collectedById", NEW."paidChargeId")
         IS DISTINCT FROM (OLD."paidAt", OLD."paidVia", OLD."paymentMethod", OLD."collectedById", OLD."paidChargeId") THEN
    RAISE EXCEPTION 'BookingFee %: el rastro del cobro no se borra al perdonar; UPDATE rechazado', OLD."id";
  END IF;
  -- Perdonar un pendiente no inventa un cobro: el rastro del cobro queda como estaba (vacío).
  IF OLD."status" = 'PENDING' AND NEW."status" = 'WAIVED'
     AND (NEW."paidAt", NEW."paidVia", NEW."paymentMethod", NEW."collectedById", NEW."paidChargeId")
         IS DISTINCT FROM (OLD."paidAt", OLD."paidVia", OLD."paymentMethod", OLD."collectedById", OLD."paidChargeId") THEN
    RAISE EXCEPTION 'BookingFee %: perdonar un cargo pendiente no registra un cobro; UPDATE rechazado', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BookingFee_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BookingFee"
  FOR EACH ROW EXECUTE FUNCTION booking_fee_guard();
CREATE TRIGGER "BookingFee_no_truncate" BEFORE TRUNCATE ON "BookingFee"
  FOR EACH STATEMENT EXECUTE FUNCTION booking_fee_guard();

-- ── (F) OnlineCharge."feeId" (ACCESS EXCLUSIVE, DESPUÉS de Booking: orden del webhook) ─────────────────────────────────
ALTER TABLE "OnlineCharge"
  ADD COLUMN "feeId" TEXT,
  ADD CONSTRAINT "OnlineCharge_fee_shape_check" CHECK ("feeId" IS NULL
    OR ("origin" = 'LINK' AND "kind" = 'FREE' AND "bookingId" IS NULL AND "imputedBookingId" IS NULL AND "programId" IS NULL)),
  ADD CONSTRAINT "OnlineCharge_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "BookingFee"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "OnlineCharge_fee_tenant_patient_fkey" FOREIGN KEY ("feeId", "tenantId", "patientId")
    REFERENCES "BookingFee"("id", "tenantId", "patientId") ON DELETE RESTRICT;
-- PARCIALES (NO borrar): índice de la FK y a lo sumo UN link vivo por cargo (PAID no entra: un pago tardío nunca choca).
CREATE INDEX "OnlineCharge_feeId_idx" ON "OnlineCharge"("feeId") WHERE "feeId" IS NOT NULL;
CREATE UNIQUE INDEX "OnlineCharge_feeId_live_link_key" ON "OnlineCharge"("feeId")
  WHERE "feeId" IS NOT NULL AND "status" IN ('ACTIVE', 'AUTHORIZED');

-- online_charge_guard: cuerpo de M28 LITERAL + "feeId" (identidad, INSERT) + «fee-applied» en la imputación.
CREATE OR REPLACE FUNCTION online_charge_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'OnlineCharge no se borra nunca (se anula o vence): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- M26: también nace sin imputar. M28: "programId" lo valida el bloque de abajo (y la forma, el CHECK).
    IF NEW."status" <> 'ACTIVE' OR NEW."preferenceId" IS NOT NULL OR NEW."cancelledAt" IS NOT NULL OR NEW."refundedAt" IS NOT NULL
       OR NEW."imputedBookingId" IS NOT NULL THEN
      RAISE EXCEPTION 'OnlineCharge %: nace ACTIVE, sin preferencia, anulación, reintegro ni imputación; INSERT rechazado', NEW."id";
    END IF;
    -- Cuenta ACTIVA, de ESTE consultorio, del profesional imputado o la del consultorio. SIN FOR SHARE a propósito: con
    -- RLS un SELECT con lock exige policy de UPDATE y MpAccount (TENANT_READONLY) no tiene; la app no vería la fila y
    -- todo link fallaría. La carrera con «desconectar» la cierra la app (desconectar anula los ACTIVE de la cuenta).
    PERFORM 1 FROM public."MpAccount" a
     WHERE a."id" = NEW."mpAccountId" AND a."tenantId" = NEW."tenantId" AND a."status" = 'ACTIVE'
       AND (a."practitionerId" = NEW."practitionerId" OR a."practitionerId" IS NULL);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OnlineCharge %: la cuenta % no está activa o no es del profesional; INSERT rechazado', NEW."id", NEW."mpAccountId";
    END IF;
    IF NEW."bookingId" IS NOT NULL THEN
      PERFORM 1 FROM public."Booking" b
       WHERE b."id" = NEW."bookingId" AND b."tenantId" = NEW."tenantId" AND b."practitionerId" = NEW."practitionerId";
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineCharge %: el turno % no es del profesional imputado; INSERT rechazado', NEW."id", NEW."bookingId";
      END IF;
    END IF;
    -- M28: pago del plan. Mismo consultorio y paciente (también por las FK compuestas), el profesional del cobro es el
    -- RESPONSABLE del plan (Caja cuenta el cobro para la cuenta que lo recibió: la de ese profesional o la del
    -- consultorio, P5) y el plan no está archivado. Un plan sin responsable no es pagable. El estado del plan
    -- (ACTIVE/COMPLETED, P2) y el monto los decide la app: un CHECK de negocio acá sería un 500.
    IF NEW."programId" IS NOT NULL THEN
      PERFORM 1 FROM public."TreatmentProgram" p
       WHERE p."id" = NEW."programId" AND p."tenantId" = NEW."tenantId" AND p."patientId" = NEW."patientId"
         AND p."practitionerId" = NEW."practitionerId" AND p."archivedAt" IS NULL;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineCharge %: el plan % no es de este paciente y profesional, o está archivado; INSERT rechazado', NEW."id", NEW."programId";
      END IF;
    END IF;
    -- M33 (C-AUS8): link de un cargo por ausencia. Mismo consultorio y paciente (también por la FK compuesta), el
    -- profesional del cobro es el del cargo (Caja lo cuenta en su fila), el cargo está PENDING y el monto no supera lo
    -- que se debe. El cargo y su monto son inmutables (booking_fee_guard) y la app lo tiene FOR UPDATE (C-AUS6): no es
    -- una regla que cambie en una carrera.
    IF NEW."feeId" IS NOT NULL THEN
      PERFORM 1 FROM public."BookingFee" f
       WHERE f."id" = NEW."feeId" AND f."tenantId" = NEW."tenantId" AND f."patientId" = NEW."patientId"
         AND f."practitionerId" = NEW."practitionerId" AND f."status" = 'PENDING'
         AND NEW."amountCents" <= f."amountCents" - f."depositAppliedCents";
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineCharge %: el cargo % no está pendiente, no es de este paciente y profesional, o el monto supera lo que se debe; INSERT rechazado', NEW."id", NEW."feeId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  -- M28: "programId" también es identidad (un link libre no se convierte en pago del plan después de pagado). M33: "feeId" igual.
  IF (NEW."id", NEW."tenantId", NEW."origin", NEW."kind", NEW."mpAccountId", NEW."practitionerId", NEW."patientId",
      NEW."bookingId", NEW."amountCents", NEW."currency", NEW."copagoBasisCents", NEW."concept", NEW."publicToken",
      NEW."expiresAt", NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt", NEW."programId", NEW."feeId")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."origin", OLD."kind", OLD."mpAccountId", OLD."practitionerId", OLD."patientId",
      OLD."bookingId", OLD."amountCents", OLD."currency", OLD."copagoBasisCents", OLD."concept", OLD."publicToken",
      OLD."expiresAt", OLD."idempotencyKey", OLD."createdByUserId", OLD."createdAt", OLD."programId", OLD."feeId") THEN
    RAISE EXCEPTION 'OnlineCharge %: identidad y monto inmutables, UPDATE rechazado', OLD."id";
  END IF;

  IF OLD."preferenceId" IS NOT NULL
     AND (NEW."preferenceId", NEW."checkoutUrl") IS DISTINCT FROM (OLD."preferenceId", OLD."checkoutUrl") THEN
    RAISE EXCEPTION 'OnlineCharge %: la preferencia ya se creó, UPDATE rechazado', OLD."id";
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
       (OLD."status" = 'ACTIVE'     AND NEW."status" IN ('AUTHORIZED', 'PAID', 'REFUNDED', 'EXPIRED', 'CANCELLED'))
    OR (OLD."status" = 'AUTHORIZED' AND NEW."status" IN ('ACTIVE', 'PAID', 'REFUNDED'))
    OR (OLD."status" IN ('EXPIRED', 'CANCELLED') AND NEW."status" IN ('PAID', 'REFUNDED'))
    OR (OLD."status" = 'PAID'       AND NEW."status" = 'REFUNDED')) THEN
    RAISE EXCEPTION 'OnlineCharge %: transición % → % no permitida', OLD."id", OLD."status", NEW."status";
  END IF;

  -- Comprobante: número, monto, fechas y medio se escriben una vez.
  IF OLD."mpPaymentId" IS NOT NULL
     AND (NEW."mpPaymentId", NEW."paidAmountCents", NEW."approvedAt", NEW."settledAt", NEW."paymentMethodId",
          NEW."paymentTypeId", NEW."installments")
     IS DISTINCT FROM (OLD."mpPaymentId", OLD."paidAmountCents", OLD."approvedAt", OLD."settledAt", OLD."paymentMethodId",
          OLD."paymentTypeId", OLD."installments") THEN
    RAISE EXCEPTION 'OnlineCharge %: el comprobante es inalterable, UPDATE rechazado', OLD."id";
  END IF;
  -- El estado de MP del comprobante solo cambia con el reintegro (approved → refunded/charged_back).
  IF OLD."status" IN ('PAID', 'REFUNDED') AND NEW."status" = OLD."status"
     AND (NEW."mpStatus", NEW."mpStatusDetail") IS DISTINCT FROM (OLD."mpStatus", OLD."mpStatusDetail") THEN
    RAISE EXCEPTION 'OnlineCharge %: el estado del comprobante solo cambia con el reintegro, UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."refundedAt" IS NOT NULL AND NEW."refundedAt" IS DISTINCT FROM OLD."refundedAt" THEN
    RAISE EXCEPTION 'OnlineCharge %: el reintegro ya se registró, UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."cancelledAt" IS NOT NULL
     AND (NEW."cancelledAt", NEW."cancelledByUserId", NEW."cancelReason")
     IS DISTINCT FROM (OLD."cancelledAt", OLD."cancelledByUserId", OLD."cancelReason") THEN
    RAISE EXCEPTION 'OnlineCharge %: la anulación ya se registró, UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."cancelledAt" IS NULL AND NEW."cancelledAt" IS NOT NULL AND NEW."status" <> 'CANCELLED' THEN
    RAISE EXCEPTION 'OnlineCharge %: anular deja el cobro CANCELLED, UPDATE rechazado', OLD."id";
  END IF;

  -- M26 (CF5): imputación a otro turno. Una vez; solo sobre un cobro PAID que sigue PAID en ese UPDATE; destino vivo del
  -- MISMO profesional y paciente (la FK compuesta ya cubre consultorio y paciente); origen sin turno o con el turno muerto.
  IF OLD."imputedBookingId" IS NOT NULL
     AND (NEW."imputedBookingId", NEW."imputedKind", NEW."imputedAt", NEW."imputedByUserId")
     IS DISTINCT FROM (OLD."imputedBookingId", OLD."imputedKind", OLD."imputedAt", OLD."imputedByUserId") THEN
    RAISE EXCEPTION 'OnlineCharge %: la imputación ya se registró, UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."imputedBookingId" IS NULL AND NEW."imputedBookingId" IS NOT NULL THEN
    IF OLD."status" <> 'PAID' OR NEW."status" <> 'PAID' THEN
      RAISE EXCEPTION 'OnlineCharge %: solo se imputa un cobro pagado y sin cambiarle el estado; UPDATE rechazado', OLD."id";
    END IF;
    PERFORM 1 FROM public."Booking" b
     WHERE b."id" = NEW."imputedBookingId" AND b."tenantId" = NEW."tenantId"
       AND b."practitionerId" = NEW."practitionerId" AND b."patientId" = NEW."patientId"
       AND b."status" IN ('CONFIRMED', 'COMPLETED');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OnlineCharge %: el turno % no es un turno vivo del mismo profesional y paciente; UPDATE rechazado', OLD."id", NEW."imputedBookingId";
    END IF;
    IF OLD."bookingId" IS NOT NULL THEN
      PERFORM 1 FROM public."Booking" b
       WHERE b."id" = OLD."bookingId" AND b."tenantId" = OLD."tenantId" AND b."status" IN ('CANCELLED', 'NO_SHOW');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineCharge %: el turno de origen sigue vivo; UPDATE rechazado', OLD."id";
      END IF;
      -- M33 (C-AUS2, «fee-applied»): lo pagado de antemano de un turno cuyo cargo por ausencia vivo lo consume queda
      -- retenido: no se imputa a otro turno (perdonar el cargo lo libera).
      PERFORM 1 FROM public."BookingFee" f
       WHERE f."tenantId" = OLD."tenantId" AND f."bookingId" = OLD."bookingId"
         AND f."status" IN ('PENDING', 'PAID') AND f."depositAppliedCents" > 0;
      IF FOUND THEN
        RAISE EXCEPTION 'OnlineCharge %: lo pagado está retenido por un cargo por ausencia (fee-applied); UPDATE rechazado', OLD."id";
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
-- Los triggers "OnlineCharge_guard" y "OnlineCharge_no_truncate" (M18) no cambian: CREATE OR REPLACE FUNCTION alcanza.

-- ── RLS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "PractitionerBookingPolicy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PractitionerBookingPolicy" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PractitionerBookingPolicy_tenant_isolation" ON "PractitionerBookingPolicy"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
ALTER TABLE "AbsenceFeeRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AbsenceFeeRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY "AbsenceFeeRule_tenant_isolation" ON "AbsenceFeeRule"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
ALTER TABLE "BookingFee" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "BookingFee" FORCE ROW LEVEL SECURITY;
CREATE POLICY "BookingFee_tenant_isolation" ON "BookingFee"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

COMMIT;
