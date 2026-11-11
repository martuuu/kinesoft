-- M28 · pp_cobro_plan (PP, plan §33b / §5.4, ola PP-W0b, sesión MIG2, 11-nov-2026; SOLA, después de M27). ADITIVA.
-- ADR-044 (cobro por plan). Diseño: wip-20/pp-design-planpay.md §7, con las enmiendas del gate P1-P7 (§10), que mandan.
-- Por qué (decisión 8 de Martin, 10-nov): el plan se paga «total o por turno, lo configura el consultorio/profesional».
--   (A) BookingPaymentPolicy.planPaymentMode (PER_BOOKING | TOTAL | BOTH, default PER_BOOKING = lo de hoy) y el override
--       por plan TreatmentProgram.paymentMode (NULL = hereda). Solo deciden los botones del PORTAL: el staff genera el
--       link del plan siempre (P6). TEXT + CHECK, sin enum: ADD VALUE no corre en una tx y deja el rollback de código
--       inseguro (precedente M15). El DEFAULT es constante → PG ≥ 11 lo guarda en el catálogo (atthasmissing), sin
--       reescribir la tabla.
--   (B) OnlineCharge."programId": el pago del plan es un link FREE sin turno (ya entra en OnlineCharge_shape_check de
--       M18). FK simple (la modela Prisma) + DOS compuestas, (programId, tenantId) y (programId, patientId), a los únicos
--       que ya tiene TreatmentProgram (molde Booking_plan_tenant_fkey / Booking_plan_patient_fkey de M1): mismo
--       consultorio y paciente garantizados por la base sin índice nuevo sobre TreatmentProgram. CHECK de forma: con
--       plan, LINK + FREE + sin turno + SIN imputación (un pago del plan se ASIGNA, no se imputa: cierra el agujero de
--       D-CF5-4, que tomaba todo FREE como origen imputable). Un link vivo por plan (único PARCIAL, como el de turno).
--   (C) "OnlineChargeAllocation": qué parte de un pago del plan cubre qué turno del plan. Write-once (se revierte UNA
--       vez con reversedAt + 'refunded' | 'released', nunca se borra: D-PP-20; el guard rechaza DELETE y TRUNCATE).
--       EL CRÉDITO DEL PLAN NO TIENE FILAS [E-2, confirmada en el gate]: = Σ pagos del plan PAID − Σ asignaciones vivas
--       (no se puede desincronizar; liberar una asignación la devuelve al crédito sin escribir nada más). Por eso
--       "bookingId" es NOT NULL. P5 (reemplaza E-3): la asignación cubre turnos de CUALQUIER profesional del plan; Caja
--       cuenta el COBRO una vez (cuenta que lo recibió) y el Reparto atribuye cada asignación a quien atendió el turno, al
--       realizarse; todo eso se deriva sin columnas nuevas (cuenta = OnlineCharge.mpAccountId → MpAccount, inmutable de
--       hecho; quien atendió = Booking.practitionerId actual; instante = GREATEST(createdAt, scheduledFor)). El índice
--       (tenantId, createdAt) es para esa consulta del reparto y es además el de la FK a Tenant (M10).
--       FKs compuestas al turno (bookingId, tenantId, patientId) y al plan; al cobro, FK simple + guard (OnlineCharge no
--       tiene único (id, tenantId) y no se crea uno sobre una tabla de plata viva). RLS ENABLE + FORCE +
--       _tenant_isolation (la escriben el webhook por el canal service y las actions con runWithRls).
--   (D) Booking.onlineDepositCents = señas efectivas PAID (M26, literal) + asignaciones vivas de pagos del plan PAID. Así
--       la cobertura PARCIAL se comporta como una seña en la agenda, el cobro a mano, el saldo del plan y los predicados
--       de «tiene plata», sin tocarlos. Una sola fórmula, booking_online_deposit_total(); online_charge_sync_booking
--       (CREATE OR REPLACE, mismo trigger de M26) y el trigger nuevo de la asignación la usan: recalcular una seña ya no
--       puede borrar lo asignado, y un FULL (que marca el turno PAID y no suma acá) nunca se cuenta dos veces. El guard
--       de la asignación además no deja asignar más de lo que le falta al turno (copago − señas − otras asignaciones).
--   (E) online_charge_guard: cuerpo de M26 LITERAL + "programId" en la identidad inmutable + validación del plan al
--       INSERT (mismo paciente, el profesional del cobro es el RESPONSABLE del plan, plan no archivado). El estado del
--       plan (ACTIVE/COMPLETED, P2) y el monto los decide la app bajo el lock del paciente: un CHECK de negocio acá
--       sería un 500 en una carrera.
-- Compatible con el código de prod previo: nadie lee ni escribe lo nuevo; con 0 asignaciones el total de
-- onlineDepositCents da EXACTAMENTE lo de M26 (pre.M28.depositDrift / post.M28.depositDrift = 0 filas). Va ANTES del deploy.
-- Locks (todos hasta el COMMIT; lección de M27): primero los ALTER de TreatmentProgram y BookingPaymentPolicy (ACCESS
-- EXCLUSIVE, solo catálogo), después EXCLUSIVE sobre Booking (LOCK explícito: bloquea toda escritura y todo FOR UPDATE de
-- turnos, no las lecturas simples; con SHARE ROW EXCLUSIVE el webhook —Booking FOR UPDATE → UPDATE OnlineCharge— cerraba
-- un ciclo con el ALTER de OnlineCharge, reproducido en la revisión, B-1) y recién ahí el ALTER de OnlineCharge.
-- NO existe un orden sin ciclos con todos los caminos de la app (p. ej. removeBookingFromPlanInTx escribe Booking →
-- TreatmentProgram, al revés que acá): un deadlock (40P01) se trata igual que un lock_timeout (55P03): la tx vuelve
-- atrás entera, `migrate resolve --rolled-back` y reintentar en un horario sin uso. lock_timeout 5 s: correr sin uso y
-- sin reservas del turnero en la pasarela (pre.M26.liveHolds).
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone; migrate dev prohibido, AGENTS §4.3):
--   * parciales OnlineCharge_programId_idx y OnlineCharge_programId_live_link_key;
--   * FKs COMPUESTAS OnlineCharge_program_{tenant,patient}_fkey y
--     OnlineChargeAllocation_{program_tenant,program_patient,booking_tenant_patient}_fkey (Prisma modela solo las simples);
--   * los CHECK BookingPaymentPolicy_planPaymentMode_check, TreatmentProgram_paymentMode_check,
--     OnlineCharge_program_shape_check, OnlineChargeAllocation_{cents,reverse}_check;
--   * funciones booking_online_deposit_total(), booking_resync_online_deposit(), online_charge_allocation_guard(),
--     online_charge_allocation_sync_booking() y los triggers "OnlineChargeAllocation_{guard,no_truncate,sync_booking}";
--     online_charge_guard() / online_charge_sync_booking() reemplazadas (sus triggers de M18/M26 no cambian);
--   * RLS ENABLE + FORCE de OnlineChargeAllocation y la policy OnlineChargeAllocation_tenant_isolation.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── (A) Configuración ───────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "TreatmentProgram" ADD COLUMN "paymentMode" TEXT;
ALTER TABLE "TreatmentProgram" ADD CONSTRAINT "TreatmentProgram_paymentMode_check"
  CHECK ("paymentMode" IS NULL OR "paymentMode" IN ('PER_BOOKING', 'TOTAL', 'BOTH'));
ALTER TABLE "BookingPaymentPolicy" ADD COLUMN "planPaymentMode" TEXT NOT NULL DEFAULT 'PER_BOOKING';
ALTER TABLE "BookingPaymentPolicy" ADD CONSTRAINT "BookingPaymentPolicy_planPaymentMode_check"
  CHECK ("planPaymentMode" IN ('PER_BOOKING', 'TOTAL', 'BOTH'));

-- Booking ANTES que OnlineCharge (orden del webhook). EXCLUSIVE (no SHARE ROW EXCLUSIVE, B-1): también espera a los
-- FOR UPDATE de turnos en curso, así ninguna tx del webhook queda con Booking tomado esperando a OnlineCharge.
LOCK TABLE "Booking" IN EXCLUSIVE MODE;

-- ── (B) OnlineCharge."programId" ────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "OnlineCharge" ADD COLUMN "programId" TEXT;
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_program_shape_check" CHECK ("programId" IS NULL
  OR ("origin" = 'LINK' AND "kind" = 'FREE' AND "bookingId" IS NULL AND "imputedBookingId" IS NULL));
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_programId_fkey"
  FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_program_tenant_fkey"
  FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"("id", "tenantId") ON DELETE RESTRICT;
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_program_patient_fkey"
  FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"("id", "patientId") ON DELETE RESTRICT;
-- PARCIALES (NO borrar): la FK con su índice (M10) y los pagos de un plan;
CREATE INDEX "OnlineCharge_programId_idx" ON "OnlineCharge"("programId") WHERE "programId" IS NOT NULL;
--   a lo sumo UN link vivo por plan (dos vivos cobrarían dos veces). PAID no entra: un pago tardío nunca choca.
CREATE UNIQUE INDEX "OnlineCharge_programId_live_link_key" ON "OnlineCharge"("programId")
  WHERE "programId" IS NOT NULL AND "status" IN ('ACTIVE', 'AUTHORIZED');

-- ── (C) OnlineChargeAllocation ──────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "OnlineChargeAllocation" (
  "id"               TEXT NOT NULL,
  "tenantId"         TEXT NOT NULL,
  "chargeId"         TEXT NOT NULL,
  "programId"        TEXT NOT NULL,
  "patientId"        TEXT NOT NULL,
  "bookingId"        TEXT NOT NULL,            -- [E-2] siempre un turno: el crédito del plan es derivado, sin filas
  "cents"            INTEGER NOT NULL,
  "createdByUserId"  TEXT,                     -- NULL = el webhook / el sistema (sin FK, como OnlineCharge.createdByUserId)
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reversedAt"       TIMESTAMP(3),
  "reversedByUserId" TEXT,                     -- sin FK; NULL = el webhook (reintegro o contracargo)
  "reverseReason"    TEXT,
  CONSTRAINT "OnlineChargeAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OnlineChargeAllocation_cents_check" CHECK ("cents" BETWEEN 1 AND 100000000),
  -- Viva = sin nada de la reversión; revertida = fecha + motivo ('refunded': el pago volvió por MP; 'released': volvió
  -- al crédito del plan, P7). M29 (reintegro parcial) puede ampliar el motivo sin tocar filas.
  CONSTRAINT "OnlineChargeAllocation_reverse_check" CHECK (COALESCE(
      ("reversedAt" IS NULL AND "reversedByUserId" IS NULL AND "reverseReason" IS NULL)
   OR ("reversedAt" IS NOT NULL AND "reverseReason" IN ('refunded', 'released')), false)),
  CONSTRAINT "OnlineChargeAllocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "OnlineChargeAllocation_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "OnlineCharge"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "OnlineChargeAllocation_programId_fkey" FOREIGN KEY ("programId") REFERENCES "TreatmentProgram"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "OnlineChargeAllocation_program_tenant_fkey" FOREIGN KEY ("programId", "tenantId") REFERENCES "TreatmentProgram"("id", "tenantId") ON DELETE RESTRICT,
  CONSTRAINT "OnlineChargeAllocation_program_patient_fkey" FOREIGN KEY ("programId", "patientId") REFERENCES "TreatmentProgram"("id", "patientId") ON DELETE RESTRICT,
  CONSTRAINT "OnlineChargeAllocation_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "OnlineChargeAllocation_booking_tenant_patient_fkey" FOREIGN KEY ("bookingId", "tenantId", "patientId") REFERENCES "Booking"("id", "tenantId", "patientId") ON DELETE RESTRICT
);
CREATE INDEX "OnlineChargeAllocation_tenantId_createdAt_idx" ON "OnlineChargeAllocation"("tenantId", "createdAt"); -- FK (M10) + reparto P5
CREATE INDEX "OnlineChargeAllocation_chargeId_idx"  ON "OnlineChargeAllocation"("chargeId");   -- Σ por cobro (guard, crédito)
CREATE INDEX "OnlineChargeAllocation_programId_idx" ON "OnlineChargeAllocation"("programId");  -- crédito por plan
CREATE INDEX "OnlineChargeAllocation_bookingId_idx" ON "OnlineChargeAllocation"("bookingId");  -- trigger, Caja (LATERAL), RESTRICT

-- ── (D) «Lo cobrado de antemano» del turno: una sola fórmula ────────────────────────────────────────────────────────
-- Señas efectivas PAID (M26, literal: forma con OR para usar OnlineCharge_bookingId_idx y el parcial de imputedBookingId)
-- + asignaciones vivas de pagos del plan PAID. STABLE: sin efectos. Un FULL marca el turno PAID y NO suma acá (como en
-- M18/M26): por eso un turno pagado directo y cubierto por el plan nunca se cuenta dos veces.
CREATE FUNCTION booking_online_deposit_total(p_tenant text, p_booking text) RETURNS integer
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
  )::integer
$$;

-- Escribe el total en el turno y mueve "updatedAt" (quien cobra con la versión vieja recibe «stale»). Molde de M26.
-- ORDEN DE LOCKS: quien dispara esto ya tomó "Booking" FOR UPDATE de ese turno (consumidor, asignación, reintegro); el
-- FOR UPDATE de acá es re-entrante para él y, para cualquier otro camino, serializa el recálculo del MISMO turno: sin él,
-- dos tx que tocan la plata del turno a la vez podían calcular con fotos distintas y la última dejaba un total viejo
-- (M-1 de la revisión).
CREATE FUNCTION booking_resync_online_deposit(p_tenant text, p_booking text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  total integer;
BEGIN
  PERFORM 1 FROM public."Booking" WHERE "id" = p_booking AND "tenantId" = p_tenant FOR UPDATE;
  total := public.booking_online_deposit_total(p_tenant, p_booking);
  -- clock_timestamp (no now()): now() es el inicio de la tx y podría repetir un updatedAt anterior.
  UPDATE public."Booking"
     SET "onlineDepositCents" = total,
         "updatedAt" = date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC')
   WHERE "id" = p_booking AND "tenantId" = p_tenant AND "onlineDepositCents" IS DISTINCT FROM total;
END;
$$;

CREATE OR REPLACE FUNCTION online_charge_sync_booking() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  ids text[];
  bid text;
BEGIN
  -- M28: pago del plan (FREE, sin turno, nunca imputado: CHECK). Sus asignaciones cuentan solo con el cobro PAID: si
  -- entra o sale de PAID se recalculan los turnos con asignaciones vivas (el consumidor ya los bloqueó y además las
  -- revierte en la misma tx; esto es la defensa: la verdad de la plata es el estado del cobro, M18).
  IF NEW."programId" IS NOT NULL THEN
    IF (OLD."status" = 'PAID') IS DISTINCT FROM (NEW."status" = 'PAID') THEN
      FOR bid IN SELECT DISTINCT a."bookingId" FROM public."OnlineChargeAllocation" a
                  WHERE a."chargeId" = NEW."id" AND a."tenantId" = NEW."tenantId" AND a."reversedAt" IS NULL
                  ORDER BY 1 LOOP
        PERFORM public.booking_resync_online_deposit(NEW."tenantId", bid);
      END LOOP;
    END IF;
    RETURN NULL;
  END IF;
  -- TP-D7 / M26 (literal): la seña no marca el copago; solo cambia «lo cobrado de antemano» del turno EFECTIVO con el
  -- efecto EFECTIVO, también al imputar (recalcula el turno de antes y el de después). M28: el total sale de la función
  -- común, que además suma las asignaciones del plan (con la suma de M26, recalcular una seña las habría borrado).
  IF NOT ((COALESCE(OLD."imputedKind", OLD."kind") = 'DEPOSIT' OR COALESCE(NEW."imputedKind", NEW."kind") = 'DEPOSIT')
          AND (OLD."status" = 'PAID' OR NEW."status" = 'PAID')) THEN
    RETURN NULL;
  END IF;
  ids := ARRAY[COALESCE(OLD."imputedBookingId", OLD."bookingId"), COALESCE(NEW."imputedBookingId", NEW."bookingId")];
  IF ids[1] IS NOT DISTINCT FROM ids[2] THEN ids := ARRAY[ids[1]]; END IF;
  FOREACH bid IN ARRAY ids LOOP
    CONTINUE WHEN bid IS NULL;
    PERFORM public.booking_resync_online_deposit(NEW."tenantId", bid);
  END LOOP;
  RETURN NULL;
END;
$$;
-- El trigger "OnlineCharge_sync_booking" (AFTER UPDATE OF "status", "imputedBookingId", M26) no cambia.

-- ── (E) online_charge_guard: M26 literal + "programId" ──────────────────────────────────────────────────────────────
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
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  -- M28: "programId" también es identidad (un link libre no se convierte en pago del plan después de pagado).
  IF (NEW."id", NEW."tenantId", NEW."origin", NEW."kind", NEW."mpAccountId", NEW."practitionerId", NEW."patientId",
      NEW."bookingId", NEW."amountCents", NEW."currency", NEW."copagoBasisCents", NEW."concept", NEW."publicToken",
      NEW."expiresAt", NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt", NEW."programId")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."origin", OLD."kind", OLD."mpAccountId", OLD."practitionerId", OLD."patientId",
      OLD."bookingId", OLD."amountCents", OLD."currency", OLD."copagoBasisCents", OLD."concept", OLD."publicToken",
      OLD."expiresAt", OLD."idempotencyKey", OLD."createdByUserId", OLD."createdAt", OLD."programId") THEN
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
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
-- Los triggers "OnlineCharge_guard" y "OnlineCharge_no_truncate" (M18) no cambian: CREATE OR REPLACE FUNCTION alcanza.

-- ── (C) guard y sincronía de la asignación ──────────────────────────────────────────────────────────────────────────
-- Errores P0001 con mensaje claro (el texto es contrato: PLANPAY-a los mapea). Los topes son sumas: el guard toma él
-- mismo el turno y el cobro FOR UPDATE, en el orden del webhook (Booking → OnlineCharge), ANTES de sumar (M-1 de la
-- revisión): dos asignaciones simultáneas del mismo cobro o al mismo turno se serializan y la segunda ve la primera.
-- Para el caller que ya cumple la invariante de §6 del diseño (paciente → Booking → cobro) los locks son re-entrantes.
-- Con RLS un FOR UPDATE exige policy de UPDATE: Booking y OnlineCharge tienen la de tenant ALL (MpAccount, que no la
-- tiene, no se lee acá).
CREATE FUNCTION online_charge_allocation_guard() RETURNS trigger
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
    -- Después el cobro: pago del plan PAID de este consultorio, plan y paciente.
    SELECT c."amountCents" INTO ch_amount FROM public."OnlineCharge" c
     WHERE c."id" = NEW."chargeId" AND c."tenantId" = NEW."tenantId" AND c."programId" = NEW."programId"
       AND c."patientId" = NEW."patientId" AND c."status" = 'PAID'
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: el cobro % no es un pago PAID de este plan y paciente; INSERT rechazado', NEW."id", NEW."chargeId";
    END IF;
    -- Nunca más de lo que le falta al turno: señas efectivas + otras asignaciones vivas + esta ≤ copago (sin doble conteo
    -- con lo que el turno ya cobró directo; un FULL lo dejó PAID y ya no pasa el filtro de arriba).
    IF cuota IS NULL OR public.booking_online_deposit_total(NEW."tenantId", NEW."bookingId") + NEW."cents" > cuota THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: asignaría % más de lo que le falta cobrar al turno %; INSERT rechazado', NEW."id", NEW."cents", NEW."bookingId";
    END IF;
    -- Nunca más de lo que se cobró (el crédito derivado no puede ser negativo).
    SELECT COALESCE(sum(a."cents"), 0) INTO used FROM public."OnlineChargeAllocation" a
     WHERE a."chargeId" = NEW."chargeId" AND a."tenantId" = NEW."tenantId" AND a."reversedAt" IS NULL;
    IF used + NEW."cents" > ch_amount THEN
      RAISE EXCEPTION 'OnlineChargeAllocation %: asignaría % de un cobro de %; INSERT rechazado', NEW."id", used + NEW."cents", ch_amount;
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': identidad y monto inmutables; revertir una sola vez (y lo revertido queda congelado).
  IF (NEW."id", NEW."tenantId", NEW."chargeId", NEW."programId", NEW."patientId", NEW."bookingId", NEW."cents",
      NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."chargeId", OLD."programId", OLD."patientId", OLD."bookingId", OLD."cents",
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

CREATE FUNCTION online_charge_allocation_sync_booking() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public.booking_resync_online_deposit(NEW."tenantId", NEW."bookingId");
  RETURN NULL;
END;
$$;

CREATE TRIGGER "OnlineChargeAllocation_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "OnlineChargeAllocation"
  FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_guard();
CREATE TRIGGER "OnlineChargeAllocation_no_truncate"
  BEFORE TRUNCATE ON "OnlineChargeAllocation"
  FOR EACH STATEMENT EXECUTE FUNCTION online_charge_allocation_guard();
CREATE TRIGGER "OnlineChargeAllocation_sync_booking"
  AFTER INSERT OR UPDATE OF "reversedAt" ON "OnlineChargeAllocation"
  FOR EACH ROW EXECUTE FUNCTION online_charge_allocation_sync_booking();

-- ── RLS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "OnlineChargeAllocation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OnlineChargeAllocation" FORCE ROW LEVEL SECURITY;
CREATE POLICY "OnlineChargeAllocation_tenant_isolation" ON "OnlineChargeAllocation"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

COMMIT;
