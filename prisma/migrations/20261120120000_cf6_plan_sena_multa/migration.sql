-- M38 · cf6_plan_sena_multa (CF6b · PSM, ola W0, sesión PSM-MIG; SOLA, encabeza W0). ADR-052; enmienda ADR-044 y ADR-048.
-- Decisiones de Martin: 15-nov («el plan tiene su propia seña y multa, unificadas y configurables; los turnos del plan
-- no llevan seña ni multa por turno») y 17-nov (seña = pago único al empezar, fija o % del total; multa = cargo fijo o %
-- del precio de la sesión, con la misma pregunta). ADITIVA (expand).
-- Por qué:
--   (A) PlanPolicyRule: la regla del plan (seña + multa), versionada y append-only (molde AbsenceFeeRule de M33). Tabla
--       propia y no una columna de ámbito en AbsenceFeeRule: con rollback de código, el código viejo leería la regla del
--       plan como multa por turno. NONE = apagada. Herencia EN BLOQUE (profesional > consultorio).
--   (B) TreatmentProgram."planRuleId": la FOTO (versión vigente al crear). NULL = sin seña ni multa del plan (todos los
--       planes existentes). Una versión es inmutable (guard): el puntero ES la foto.
--   (C) PlanDeposit: la seña del plan. Una viva por plan (único PARCIAL). Monto, plan y regla inmutables; transiciones en
--       la base; nunca se borra. A mano (medio + quién, C-AS2) o por Mercado Pago ("paidChargeId" = el pago del plan de
--       M28 que la saldó, sin FK como BookingFee."paidChargeId").
--   (D) OnlineChargeAllocation."depositId": segunda FUENTE de una asignación (la seña cobrada a mano). "chargeId" pasa a
--       nullable + CHECK «exactamente una fuente». Así la seña a mano cubre turnos igual que un pago del plan: entra en
--       Booking.onlineDepositCents por el trigger de M28 y todo lector de «cobrado de antemano» la ve sin cambios.
--   (E) booking_online_deposit_total: M28 LITERAL + tercer término (asignaciones vivas de una seña PAID a mano). Con 0
--       filas de seña da EXACTAMENTE lo de M28 (pre/post.M38.depositDrift = 0). online_charge_allocation_guard: M28
--       LITERAL + rama de la fuente "depositId" + "depositId" en la identidad.
--   (F) BookingFee."planRuleId": el cargo de un turno de plan usa la regla del PLAN. "ruleId" pasa a nullable + CHECK
--       «exactamente una regla». booking_fee_guard: M33 LITERAL, pero un turno de plan ya no se rechaza: exige la foto del
--       plan con la multa prendida para ese motivo, "depositAppliedCents" = 0 y nacer PENDING (lo pagado de antemano sigue
--       contando en el saldo del plan, D-CF5-14: aplicarlo al cargo lo contaría dos veces).
-- NO se tocan: online_charge_guard (el link de un cargo de plan sigue siendo LINK FREE con feeId y sin programId),
-- OnlineCharge_fee_shape_check, online_charge_sync_booking, booking_resync_online_deposit, Booking, OnlineCharge.
-- Compatible con el código previo: nadie escribe lo nuevo; "chargeId" y "ruleId" siguen llegando siempre; el guard nuevo
-- acepta lo que aceptaba el viejo para turnos sueltos. Va ANTES del deploy. Sin enums (TEXT + CHECK). Sin GRANT (DEFAULT
-- PRIVILEGES, como M30/M32/M33). Sin DROP de objetos; los dos DROP NOT NULL son relajaciones (expand).
-- Locks (hasta el COMMIT): ACCESS EXCLUSIVE sobre TreatmentProgram, BookingFee y OnlineChargeAllocation, tomados JUNTOS
--   en la primera sentencia (o los tres o ninguno, sin trabajo hecho); después SHARE ROW EXCLUSIVE breve sobre Tenant y
--   Practitioner por las FK de las tablas nuevas. No toma Booking ni OnlineCharge. No existe un orden sin ciclos con todos
--   los caminos (el webhook de un pago del plan inserta una asignación y valida su FK a TreatmentProgram): un 40P01 se
--   trata como un 55P03 → `migrate resolve --rolled-back 20261120120000_cf6_plan_sena_multa` y reintentar sin uso.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):
--   * todos los CHECK de PlanPolicyRule y PlanDeposit, BookingFee_rule_source_check, OnlineChargeAllocation_source_check;
--   * parciales PlanPolicyRule_{clinic,practitioner}_open_key, TreatmentProgram_planRuleId_idx, PlanDeposit_programId_live_key,
--     PlanDeposit_tenantId_paidAt_manual_idx, PlanDeposit_tenantId_patientId_pending_idx, BookingFee_planRuleId_idx,
--     OnlineChargeAllocation_depositId_idx;
--   * FKs COMPUESTAS PlanDeposit_program_{tenant,patient}_fkey y OnlineChargeAllocation_deposit_tenant_patient_fkey;
--   * funciones plan_policy_rule_guard(), plan_deposit_guard(); booking_fee_guard(), booking_online_deposit_total() y
--     online_charge_allocation_guard() reemplazadas; triggers "PlanPolicyRule_{guard,no_truncate}", "PlanDeposit_{guard,no_truncate}";
--   * RLS ENABLE + FORCE y policies <Tabla>_tenant_isolation de las 2 tablas nuevas.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE "TreatmentProgram", "BookingFee", "OnlineChargeAllocation" IN ACCESS EXCLUSIVE MODE;

-- ── (A) PlanPolicyRule ──────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "PlanPolicyRule" (
  "id"                TEXT NOT NULL,
  "tenantId"          TEXT NOT NULL,
  "practitionerId"    TEXT,               -- NULL = la del consultorio
  "depositKind"       TEXT NOT NULL,      -- NONE | FIXED | PERCENT (del total pactado del plan al crearlo)
  "depositFixedCents" INTEGER,
  "depositPercentBps" INTEGER,
  "feeKind"           TEXT NOT NULL,      -- NONE | FIXED | PERCENT (del precio de la sesión)
  "feeFixedCents"     INTEGER,
  "feePercentBps"     INTEGER,
  "feeOnNoShow"       BOOLEAN NOT NULL,
  "feeOnLateCancel"   BOOLEAN NOT NULL,
  "chargeViaMp"       BOOLEAN NOT NULL,
  "effectiveFrom"     TIMESTAMP(3) NOT NULL,
  "effectiveTo"       TIMESTAMP(3),
  "createdByUserId"   TEXT,               -- sin FK
  "closedByUserId"    TEXT,               -- sin FK
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlanPolicyRule_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanPolicyRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanPolicyRule_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId", "tenantId")
    REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanPolicyRule_deposit_check" CHECK (COALESCE(
      ("depositKind" = 'NONE'    AND "depositFixedCents" IS NULL AND "depositPercentBps" IS NULL)
   OR ("depositKind" = 'FIXED'   AND "depositFixedCents" BETWEEN 100 AND 100000000 AND "depositPercentBps" IS NULL)
   OR ("depositKind" = 'PERCENT' AND "depositPercentBps" BETWEEN 1 AND 10000 AND "depositFixedCents" IS NULL), false)),
  CONSTRAINT "PlanPolicyRule_fee_check" CHECK (COALESCE(
      ("feeKind" = 'NONE'    AND "feeFixedCents" IS NULL AND "feePercentBps" IS NULL AND NOT "feeOnNoShow" AND NOT "feeOnLateCancel")
   OR ("feeKind" = 'FIXED'   AND "feeFixedCents" BETWEEN 100 AND 100000000 AND "feePercentBps" IS NULL AND ("feeOnNoShow" OR "feeOnLateCancel"))
   OR ("feeKind" = 'PERCENT' AND "feePercentBps" BETWEEN 1 AND 10000 AND "feeFixedCents" IS NULL AND ("feeOnNoShow" OR "feeOnLateCancel")), false)),
  CONSTRAINT "PlanPolicyRule_period_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom")
);
CREATE UNIQUE INDEX "PlanPolicyRule_id_tenantId_key" ON "PlanPolicyRule"("id", "tenantId");   -- destino de FK compuesta
-- PARCIALES (NO borrar): una vigente por consultorio y una por profesional.
CREATE UNIQUE INDEX "PlanPolicyRule_clinic_open_key" ON "PlanPolicyRule"("tenantId")
  WHERE "practitionerId" IS NULL AND "effectiveTo" IS NULL;
CREATE UNIQUE INDEX "PlanPolicyRule_practitioner_open_key" ON "PlanPolicyRule"("tenantId", "practitionerId")
  WHERE "practitionerId" IS NOT NULL AND "effectiveTo" IS NULL;
CREATE INDEX "PlanPolicyRule_tenantId_practitionerId_effectiveFrom_idx" ON "PlanPolicyRule"("tenantId", "practitionerId", "effectiveFrom");
CREATE INDEX "PlanPolicyRule_practitionerId_idx" ON "PlanPolicyRule"("practitionerId");

-- Solo se cierra una vigente; el resto inmutable; nunca se reabre ni se borra (molde absence_fee_rule_guard).
CREATE FUNCTION plan_policy_rule_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'PlanPolicyRule no se borra nunca (se cierra): % rechazado', TG_OP;
  END IF;
  IF OLD."effectiveTo" IS NOT NULL OR NEW."effectiveTo" IS NULL
     OR (NEW."id", NEW."tenantId", NEW."practitionerId", NEW."depositKind", NEW."depositFixedCents", NEW."depositPercentBps",
         NEW."feeKind", NEW."feeFixedCents", NEW."feePercentBps", NEW."feeOnNoShow", NEW."feeOnLateCancel", NEW."chargeViaMp",
         NEW."effectiveFrom", NEW."createdByUserId", NEW."createdAt")
        IS DISTINCT FROM
        (OLD."id", OLD."tenantId", OLD."practitionerId", OLD."depositKind", OLD."depositFixedCents", OLD."depositPercentBps",
         OLD."feeKind", OLD."feeFixedCents", OLD."feePercentBps", OLD."feeOnNoShow", OLD."feeOnLateCancel", OLD."chargeViaMp",
         OLD."effectiveFrom", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'PlanPolicyRule %: solo se cierra una versión vigente; UPDATE rechazado', OLD."id" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PlanPolicyRule_guard" BEFORE UPDATE OR DELETE ON "PlanPolicyRule"
  FOR EACH ROW EXECUTE FUNCTION plan_policy_rule_guard();
CREATE TRIGGER "PlanPolicyRule_no_truncate" BEFORE TRUNCATE ON "PlanPolicyRule"
  FOR EACH STATEMENT EXECUTE FUNCTION plan_policy_rule_guard();

-- ── (B) TreatmentProgram."planRuleId": la foto ──────────────────────────────────────────────────────────────────────
ALTER TABLE "TreatmentProgram"
  ADD COLUMN "planRuleId" TEXT,
  ADD CONSTRAINT "TreatmentProgram_planRule_tenant_fkey" FOREIGN KEY ("planRuleId", "tenantId")
    REFERENCES "PlanPolicyRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- PARCIAL (NO borrar): índice de la FK (M10); casi todas las filas son NULL.
CREATE INDEX "TreatmentProgram_planRuleId_idx" ON "TreatmentProgram"("planRuleId") WHERE "planRuleId" IS NOT NULL;

-- ── (C) PlanDeposit ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "PlanDeposit" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "programId"       TEXT NOT NULL,
  "patientId"       TEXT NOT NULL,
  "practitionerId"  TEXT NOT NULL,            -- responsable del plan al crearla (instantánea: fila de Caja)
  "planRuleId"      TEXT NOT NULL,            -- la foto del plan
  "amountCents"     INTEGER NOT NULL,
  "status"          TEXT NOT NULL DEFAULT 'PENDING',  -- PENDING | PAID | WAIVED
  "idempotencyKey"  TEXT NOT NULL,
  "createdByUserId" TEXT,                     -- sin FK
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "paidAt"          TIMESTAMP(3),
  "paidVia"         TEXT,                     -- MANUAL | ONLINE
  "paymentMethod"   "BookingPaymentMethod",   -- MANUAL (C-AS2)
  "collectedById"   TEXT,                     -- MANUAL, sin FK
  "paidChargeId"    TEXT,                     -- ONLINE: el pago del plan (OnlineCharge con programId) que la saldó (sin FK)
  "waivedAt"        TIMESTAMP(3),
  "waivedByUserId"  TEXT,                     -- sin FK; NULL = webhook o cierre del plan por el sistema
  "waiveReason"     TEXT,                     -- manual | plan_closed | refunded
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlanDeposit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlanDeposit_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanDeposit_programId_fkey" FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanDeposit_program_tenant_fkey" FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"("id", "tenantId") ON DELETE RESTRICT,
  CONSTRAINT "PlanDeposit_program_patient_fkey" FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"("id", "patientId") ON DELETE RESTRICT,
  CONSTRAINT "PlanDeposit_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId", "tenantId")
    REFERENCES "Practitioner"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanDeposit_planRule_tenant_fkey" FOREIGN KEY ("planRuleId", "tenantId")
    REFERENCES "PlanPolicyRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PlanDeposit_amount_check" CHECK ("amountCents" BETWEEN 100 AND 100000000),
  CONSTRAINT "PlanDeposit_idempotencyKey_check" CHECK (char_length("idempotencyKey") BETWEEN 8 AND 120),
  CONSTRAINT "PlanDeposit_state_check" CHECK (COALESCE(
      ("status" = 'PENDING' AND "paidAt" IS NULL AND "paidVia" IS NULL AND "paymentMethod" IS NULL AND "collectedById" IS NULL
         AND "paidChargeId" IS NULL AND "waivedAt" IS NULL AND "waivedByUserId" IS NULL AND "waiveReason" IS NULL)
   OR ("status" = 'PAID' AND "paidAt" IS NOT NULL AND "paidVia" IS NOT NULL
         AND "waivedAt" IS NULL AND "waivedByUserId" IS NULL AND "waiveReason" IS NULL)
   OR ("status" = 'WAIVED' AND "waivedAt" IS NOT NULL
         AND (("waiveReason" IN ('manual', 'plan_closed') AND "paidVia" IS NULL)
           OR ("waiveReason" = 'refunded' AND "paidVia" = 'ONLINE'))), false)),
  CONSTRAINT "PlanDeposit_paid_via_check" CHECK (COALESCE(
      ("paidVia" IS NULL AND "paidAt" IS NULL AND "paymentMethod" IS NULL AND "collectedById" IS NULL AND "paidChargeId" IS NULL)
   OR ("paidVia" = 'MANUAL' AND "paidAt" IS NOT NULL AND "paymentMethod" IS NOT NULL AND "collectedById" IS NOT NULL
         AND "paidChargeId" IS NULL)
   OR ("paidVia" = 'ONLINE' AND "paidAt" IS NOT NULL AND "paidChargeId" IS NOT NULL
         AND "paymentMethod" IS NULL AND "collectedById" IS NULL), false))
);
CREATE UNIQUE INDEX "PlanDeposit_id_tenantId_patientId_key" ON "PlanDeposit"("id", "tenantId", "patientId"); -- destino FK de la asignación
CREATE UNIQUE INDEX "PlanDeposit_tenantId_idempotencyKey_key" ON "PlanDeposit"("tenantId", "idempotencyKey");
-- PARCIAL (NO borrar): una seña viva por plan (perdonada no cuenta).
CREATE UNIQUE INDEX "PlanDeposit_programId_live_key" ON "PlanDeposit"("programId") WHERE "status" IN ('PENDING', 'PAID');
CREATE INDEX "PlanDeposit_programId_idx" ON "PlanDeposit"("programId");
CREATE INDEX "PlanDeposit_tenantId_createdAt_idx" ON "PlanDeposit"("tenantId", "createdAt");   -- FK a Tenant (M10)
CREATE INDEX "PlanDeposit_practitionerId_idx" ON "PlanDeposit"("practitionerId");
CREATE INDEX "PlanDeposit_planRuleId_idx" ON "PlanDeposit"("planRuleId");
-- PARCIALES (NO borrar): la rama manual de Caja/Ingresos/Reportes y «seña pendiente» del portal y la ficha.
CREATE INDEX "PlanDeposit_tenantId_paidAt_manual_idx" ON "PlanDeposit"("tenantId", "paidAt")
  WHERE "status" = 'PAID' AND "paidVia" = 'MANUAL';
CREATE INDEX "PlanDeposit_tenantId_patientId_pending_idx" ON "PlanDeposit"("tenantId", "patientId") WHERE "status" = 'PENDING';

-- Errores P0001 con mensaje claro y sin PHI (el texto es contrato: PSM-DEP lo mapea a copy).
CREATE FUNCTION plan_deposit_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'PlanDeposit no se borra nunca (se perdona): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PENDING' THEN
      RAISE EXCEPTION 'PlanDeposit %: nace PENDING; INSERT rechazado', NEW."id";
    END IF;
    -- El plan: mismo consultorio y paciente (también por las FK compuestas), con ESTA regla como foto y con seña prendida,
    -- con precio, sin archivar, y el responsable es el de la seña. El caller ya tiene el lock del paciente del plan.
    PERFORM 1 FROM public."TreatmentProgram" p
      JOIN public."PlanPolicyRule" r ON r."id" = p."planRuleId" AND r."tenantId" = p."tenantId"
     WHERE p."id" = NEW."programId" AND p."tenantId" = NEW."tenantId" AND p."patientId" = NEW."patientId"
       AND p."practitionerId" = NEW."practitionerId" AND p."planRuleId" = NEW."planRuleId"
       AND p."pricingMode" IS NOT NULL AND p."archivedAt" IS NULL AND r."depositKind" <> 'NONE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PlanDeposit %: el plan % no tiene esa regla con seña, no tiene precio, está archivado o no es de ese paciente y profesional; INSERT rechazado', NEW."id", NEW."programId";
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF (NEW."id", NEW."tenantId", NEW."programId", NEW."patientId", NEW."practitionerId", NEW."planRuleId", NEW."amountCents",
      NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."programId", OLD."patientId", OLD."practitionerId", OLD."planRuleId", OLD."amountCents",
      OLD."idempotencyKey", OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'PlanDeposit %: identidad, monto y regla inmutables; UPDATE rechazado', OLD."id";
  END IF;
  IF NEW."status" IS NOT DISTINCT FROM OLD."status" THEN
    IF (NEW."paidAt", NEW."paidVia", NEW."paymentMethod", NEW."collectedById", NEW."paidChargeId",
        NEW."waivedAt", NEW."waivedByUserId", NEW."waiveReason")
       IS DISTINCT FROM
       (OLD."paidAt", OLD."paidVia", OLD."paymentMethod", OLD."collectedById", OLD."paidChargeId",
        OLD."waivedAt", OLD."waivedByUserId", OLD."waiveReason") THEN
      RAISE EXCEPTION 'PlanDeposit %: el cobro y el perdón cambian solo con el estado; UPDATE rechazado', OLD."id";
    END IF;
    RETURN NEW;
  END IF;
  IF NOT (
       (OLD."status" = 'PENDING' AND NEW."status" = 'PAID' AND NEW."paidVia" IN ('MANUAL', 'ONLINE'))
    OR (OLD."status" = 'PENDING' AND NEW."status" = 'WAIVED' AND NEW."waiveReason" IN ('manual', 'plan_closed'))
    OR (OLD."status" = 'PAID' AND NEW."status" = 'PENDING' AND OLD."paidVia" = 'MANUAL')
    OR (OLD."status" = 'PAID' AND NEW."status" = 'WAIVED' AND OLD."paidVia" = 'ONLINE' AND NEW."waiveReason" = 'refunded')) THEN
    RAISE EXCEPTION 'PlanDeposit %: transición % → % no permitida', OLD."id", OLD."status", NEW."status";
  END IF;
  -- «Anular cobro» de una seña a mano con plata todavía puesta en turnos: primero se revierten sus asignaciones (la app lo
  -- hace en la misma tx, con los turnos tomados). Sin esto el total del turno contaría plata que ya no está.
  IF OLD."status" = 'PAID' AND OLD."paidVia" = 'MANUAL' THEN
    PERFORM 1 FROM public."OnlineChargeAllocation" a
     WHERE a."tenantId" = OLD."tenantId" AND a."depositId" = OLD."id" AND a."reversedAt" IS NULL;
    IF FOUND THEN
      RAISE EXCEPTION 'PlanDeposit %: tiene asignaciones vivas; se revierten antes de anular el cobro; UPDATE rechazado', OLD."id";
    END IF;
  END IF;
  -- El reintegro del pago de MP conserva el rastro del cobro.
  IF OLD."status" = 'PAID' AND NEW."status" = 'WAIVED'
     AND (NEW."paidAt", NEW."paidVia", NEW."paymentMethod", NEW."collectedById", NEW."paidChargeId")
         IS DISTINCT FROM (OLD."paidAt", OLD."paidVia", OLD."paymentMethod", OLD."collectedById", OLD."paidChargeId") THEN
    RAISE EXCEPTION 'PlanDeposit %: el rastro del cobro no se borra al reintegrar; UPDATE rechazado', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "PlanDeposit_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PlanDeposit"
  FOR EACH ROW EXECUTE FUNCTION plan_deposit_guard();
CREATE TRIGGER "PlanDeposit_no_truncate" BEFORE TRUNCATE ON "PlanDeposit"
  FOR EACH STATEMENT EXECUTE FUNCTION plan_deposit_guard();

-- ── (D) OnlineChargeAllocation: segunda fuente ──────────────────────────────────────────────────────────────────────
ALTER TABLE "OnlineChargeAllocation"
  ALTER COLUMN "chargeId" DROP NOT NULL,
  ADD COLUMN "depositId" TEXT,
  ADD CONSTRAINT "OnlineChargeAllocation_source_check" CHECK (num_nonnulls("chargeId", "depositId") = 1),
  ADD CONSTRAINT "OnlineChargeAllocation_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "PlanDeposit"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "OnlineChargeAllocation_deposit_tenant_patient_fkey" FOREIGN KEY ("depositId", "tenantId", "patientId")
    REFERENCES "PlanDeposit"("id", "tenantId", "patientId") ON DELETE RESTRICT;
-- PARCIAL (NO borrar): índice de la FK y Σ por seña (guard, crédito).
CREATE INDEX "OnlineChargeAllocation_depositId_idx" ON "OnlineChargeAllocation"("depositId") WHERE "depositId" IS NOT NULL;

-- ── (E) «Lo cobrado de antemano» del turno: M28 LITERAL + la seña del plan a mano ───────────────────────────────────
CREATE OR REPLACE FUNCTION booking_online_deposit_total(p_tenant text, p_booking text) RETURNS integer
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT (
      COALESCE((SELECT sum(c."amountCents") FROM public."OnlineCharge" c
                 WHERE c."tenantId" = p_tenant
                   AND ((c."bookingId" = p_booking AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = p_booking)
                   AND COALESCE(c."imputedKind", c."kind") = 'DEPOSIT' AND c."status" = 'PAID'), 0)
    + COALESCE((SELECT sum(a."cents") FROM public."OnlineChargeAllocation" a
                  JOIN public."OnlineCharge" c ON c."id" = a."chargeId" AND c."tenantId" = a."tenantId"
                 WHERE a."tenantId" = p_tenant AND a."bookingId" = p_booking AND a."reversedAt" IS NULL
                   AND c."status" = 'PAID'), 0)
    + COALESCE((SELECT sum(a."cents") FROM public."OnlineChargeAllocation" a
                  JOIN public."PlanDeposit" d ON d."id" = a."depositId" AND d."tenantId" = a."tenantId"
                 WHERE a."tenantId" = p_tenant AND a."bookingId" = p_booking AND a."reversedAt" IS NULL
                   AND d."status" = 'PAID' AND d."paidVia" = 'MANUAL'), 0)
  )::integer
$$;

CREATE OR REPLACE FUNCTION online_charge_allocation_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  ch_amount integer;
  cuota     integer;
  used      bigint;
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'OnlineChargeAllocation no se borra nunca (se revierte): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."reversedAt" IS NOT NULL OR NEW."reversedByUserId" IS NOT NULL OR NEW."reverseReason" IS NOT NULL THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: nace viva; INSERT rechazado', NEW."id";
    END IF;
    -- El turno PRIMERO (orden del webhook): del plan (de CUALQUIER profesional, P5), vivo y sin cobrar (el mark-paid va
    -- DESPUÉS). Consultorio y paciente los garantiza la FK compuesta.
    SELECT b."copagoCents" INTO cuota FROM public."Booking" b
     WHERE b."id" = NEW."bookingId" AND b."tenantId" = NEW."tenantId" AND b."programId" = NEW."programId"
       AND b."status" IN ('PENDING', 'CONFIRMED', 'COMPLETED') AND b."paymentStatus" IN ('UNPAID', 'FAILED')
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: el turno % no es un turno vivo e impago del plan; INSERT rechazado', NEW."id", NEW."bookingId";
    END IF;
    IF NEW."chargeId" IS NOT NULL THEN
      -- Después el cobro: pago del plan PAID de este consultorio, plan y paciente (M28, literal).
      SELECT c."amountCents" INTO ch_amount FROM public."OnlineCharge" c
       WHERE c."id" = NEW."chargeId" AND c."tenantId" = NEW."tenantId" AND c."programId" = NEW."programId"
         AND c."patientId" = NEW."patientId" AND c."status" = 'PAID'
         FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineChargeAllocation %: el cobro % no es un pago PAID de este plan y paciente; INSERT rechazado', NEW."id", NEW."chargeId";
      END IF;
    ELSE
      -- M38: la fuente es la seña del plan cobrada A MANO (la saldada por MP no es fuente: su plata es la del cobro).
      SELECT d."amountCents" INTO ch_amount FROM public."PlanDeposit" d
       WHERE d."id" = NEW."depositId" AND d."tenantId" = NEW."tenantId" AND d."programId" = NEW."programId"
         AND d."patientId" = NEW."patientId" AND d."status" = 'PAID' AND d."paidVia" = 'MANUAL'
         FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OnlineChargeAllocation %: la seña % no es una seña cobrada a mano de este plan y paciente; INSERT rechazado', NEW."id", NEW."depositId";
      END IF;
    END IF;
    -- Nunca más de lo que le falta al turno: señas efectivas + otras asignaciones vivas + esta ≤ copago (sin doble conteo
    -- con lo que el turno ya cobró directo; un FULL lo dejó PAID y ya no pasa el filtro de arriba).
    IF cuota IS NULL OR public.booking_online_deposit_total(NEW."tenantId", NEW."bookingId") + NEW."cents" > cuota THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: asignaría % más de lo que le falta cobrar al turno %; INSERT rechazado', NEW."id", NEW."cents", NEW."bookingId";
    END IF;
    -- Nunca más de lo que se cobró (el crédito derivado no puede ser negativo), por fuente.
    IF NEW."chargeId" IS NOT NULL THEN
      SELECT COALESCE(sum(a."cents"), 0) INTO used FROM public."OnlineChargeAllocation" a
       WHERE a."chargeId" = NEW."chargeId" AND a."tenantId" = NEW."tenantId" AND a."reversedAt" IS NULL;
    ELSE
      SELECT COALESCE(sum(a."cents"), 0) INTO used FROM public."OnlineChargeAllocation" a
       WHERE a."depositId" = NEW."depositId" AND a."tenantId" = NEW."tenantId" AND a."reversedAt" IS NULL;
    END IF;
    IF used + NEW."cents" > ch_amount THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: asignaría % de un cobro de %; INSERT rechazado', NEW."id", used + NEW."cents", ch_amount;
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': identidad y monto inmutables; revertir una sola vez (y lo revertido queda congelado).
  IF (NEW."id", NEW."tenantId", NEW."chargeId", NEW."depositId", NEW."programId", NEW."patientId", NEW."bookingId", NEW."cents",
      NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."chargeId", OLD."depositId", OLD."programId", OLD."patientId", OLD."bookingId", OLD."cents",
      OLD."createdByUserId", OLD."createdAt") THEN
    RAISE EXCEPTION 'OnlineChargeAllocation %: identidad y monto inmutables, UPDATE rechazado', OLD."id";
  END IF;
  IF OLD."reversedAt" IS NOT NULL
     AND (NEW."reversedAt", NEW."reversedByUserId", NEW."reverseReason")
     IS DISTINCT FROM (OLD."reversedAt", OLD."reversedByUserId", OLD."reverseReason") THEN
    RAISE EXCEPTION 'OnlineChargeAllocation %: la reversión ya se registró, UPDATE rechazado', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
-- Los triggers "OnlineChargeAllocation_{guard,no_truncate,sync_booking}" (M28) no cambian.

-- ── (F) BookingFee: el cargo de un turno de plan ────────────────────────────────────────────────────────────────────
ALTER TABLE "BookingFee"
  ALTER COLUMN "ruleId" DROP NOT NULL,
  ADD COLUMN "planRuleId" TEXT,
  ADD CONSTRAINT "BookingFee_rule_source_check" CHECK (num_nonnulls("ruleId", "planRuleId") = 1),
  ADD CONSTRAINT "BookingFee_planRule_tenant_fkey" FOREIGN KEY ("planRuleId", "tenantId")
    REFERENCES "PlanPolicyRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- PARCIAL (NO borrar): índice de la FK.
CREATE INDEX "BookingFee_planRuleId_idx" ON "BookingFee"("planRuleId") WHERE "planRuleId" IS NOT NULL;

CREATE OR REPLACE FUNCTION booking_fee_guard() RETURNS trigger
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
    IF NOT FOUND OR b."practitionerId" <> NEW."practitionerId"
       OR (NEW."kind" = 'NO_SHOW' AND b."status" <> 'NO_SHOW')
       OR (NEW."kind" = 'LATE_CANCEL' AND b."status" <> 'CANCELLED') THEN
      RAISE EXCEPTION 'BookingFee %: el turno % no está cerrado con ese motivo o no es de ese profesional; INSERT rechazado', NEW."id", NEW."bookingId";
    END IF;
    IF b."programId" IS NULL THEN
      -- Turno suelto (M33, literal): una versión de AbsenceFeeRule del consultorio o de ese profesional.
      PERFORM 1 FROM public."AbsenceFeeRule" r
       WHERE r."id" = NEW."ruleId" AND r."tenantId" = NEW."tenantId"
         AND (r."practitionerId" IS NULL OR r."practitionerId" = NEW."practitionerId");
      IF NOT FOUND THEN
        RAISE EXCEPTION 'BookingFee %: la regla % no es del consultorio ni de ese profesional; INSERT rechazado', NEW."id", NEW."ruleId";
      END IF;
    ELSE
      -- M38: turno de plan. La regla es LA FOTO del plan con la multa prendida para ese motivo. Lo pagado de antemano no
      -- se aplica (sigue contando en el saldo del plan, D-CF5-14): por eso depositAppliedCents = 0 y nace PENDING.
      IF NEW."planRuleId" IS NULL OR NEW."depositAppliedCents" <> 0 OR NEW."status" <> 'PENDING' THEN
        RAISE EXCEPTION 'BookingFee %: el cargo de un turno de plan usa la regla del plan, no aplica lo pagado de antemano y nace PENDING; INSERT rechazado', NEW."id";
      END IF;
      PERFORM 1 FROM public."TreatmentProgram" p
        JOIN public."PlanPolicyRule" r ON r."id" = p."planRuleId" AND r."tenantId" = p."tenantId"
       WHERE p."id" = b."programId" AND p."tenantId" = NEW."tenantId" AND p."planRuleId" = NEW."planRuleId"
         AND r."feeKind" <> 'NONE'
         AND ((NEW."kind" = 'NO_SHOW' AND r."feeOnNoShow") OR (NEW."kind" = 'LATE_CANCEL' AND r."feeOnLateCancel"));
      IF NOT FOUND THEN
        RAISE EXCEPTION 'BookingFee %: la regla % no es la del plan del turno o no cobra ese motivo; INSERT rechazado', NEW."id", NEW."planRuleId";
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF (NEW."id", NEW."tenantId", NEW."bookingId", NEW."patientId", NEW."practitionerId", NEW."kind", NEW."ruleId", NEW."planRuleId",
      NEW."amountCents", NEW."depositAppliedCents", NEW."origin", NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."bookingId", OLD."patientId", OLD."practitionerId", OLD."kind", OLD."ruleId", OLD."planRuleId",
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
-- Los triggers "BookingFee_guard" y "BookingFee_no_truncate" (M33) no cambian.

-- ── RLS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "PlanPolicyRule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlanPolicyRule" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PlanPolicyRule_tenant_isolation" ON "PlanPolicyRule"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());
ALTER TABLE "PlanDeposit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlanDeposit" FORCE ROW LEVEL SECURITY;
CREATE POLICY "PlanDeposit_tenant_isolation" ON "PlanDeposit"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

COMMIT;
