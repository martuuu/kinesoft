-- M26 · cf5_cobros_imputacion (CF5, 10-nov-2026; SOLA, encabeza W0). ADITIVA.
-- Por qué (decisiones de Martin del 10-nov):
--   (A) «La posibilidad de imputar un cobro a un impago», «monto exacto y parcial», «siempre al mismo profesional del
--       turno». Un cobro PAID sin turno vivo (pago fuera de término de la pasarela, turno cancelado o ausente, link libre)
--       se imputa a OTRO turno impago del MISMO paciente y profesional. "bookingId" no se puede mover (identidad
--       inmutable del guard de M18, FK compuesta e índice único del turnero): columnas NUEVAS. Turno efectivo =
--       COALESCE("imputedBookingId","bookingId"); efecto efectivo = COALESCE("imputedKind","kind") (FULL = cubre lo que
--       faltaba y el copago queda PAID por Mercado Pago; DEPOSIT = parcial, suma a «lo cobrado de antemano» como una
--       seña). Se escribe UNA vez, como el comprobante: un error se corrige reintegrando.
--   (B) FK compuesta (imputedBookingId, tenantId, patientId) → Booking: mismo consultorio y paciente garantizados por la
--       base (las FK saltean RLS y prod es BYPASSRLS). Profesional y estado del destino los valida el guard al imputar:
--       una FK con practitionerId rompería (23503 → 500) reasignar el turno después. + FK simple que modela Prisma (par
--       de M18 para "bookingId").
--   (C) online_charge_guard(): cuerpo de M18 LITERAL + nace sin imputar + bloque de imputación.
--   (D) online_charge_sync_booking(): la seña va al turno EFECTIVO con el efecto EFECTIVO; al imputar se recalculan
--       origen y destino. Dispara también con UPDATE OF "imputedBookingId" (con solo "status", imputar una seña PAID
--       no movía onlineDepositCents). Con imputedBookingId NULL da exactamente lo mismo que el de M18.
--   (E) CHECK de motivo de anulación + 'slot_blocked' (el profesional bloqueó el horario mientras el paciente pagaba).
--       Superconjunto del de M18: ninguna fila lo viola.
-- Compatible con el código de prod previo: nadie lee ni escribe las columnas nuevas. Va ANTES del deploy. Sin tabla
-- nueva → guard:isolation no cambia; sin GRANT (heredan la tabla). lock_timeout 5 s: las FK toman SHARE ROW EXCLUSIVE
-- sobre "Booking" (tabla caliente) hasta el COMMIT; validarlas sobre columnas recién creadas es instantáneo. Correr en un
-- horario sin turnero activo.
-- PARCIAL / DRIFT ACEPTADO (NO borrar si `migrate dev` lo propone): OnlineCharge_imputedBookingId_idx (parcial),
-- OnlineCharge_imputation_check, OnlineCharge_imputed_booking_tenant_patient_fkey y el OnlineCharge_cancel_check reemplazado.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "OnlineCharge"
  ADD COLUMN "imputedBookingId" TEXT,
  ADD COLUMN "imputedKind"      "OnlineChargeKind",
  ADD COLUMN "imputedAt"        TIMESTAMP(3),
  ADD COLUMN "imputedByUserId"  TEXT;              -- sin FK, como createdByUserId / cancelledByUserId

ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_imputation_check" CHECK (COALESCE(
    ("imputedBookingId" IS NULL AND "imputedKind" IS NULL AND "imputedAt" IS NULL AND "imputedByUserId" IS NULL)
 OR ("imputedBookingId" IS NOT NULL AND "imputedKind" IN ('FULL', 'DEPOSIT') AND "imputedAt" IS NOT NULL
     AND "imputedByUserId" IS NOT NULL AND "status" IN ('PAID', 'REFUNDED')
     AND "imputedBookingId" IS DISTINCT FROM "bookingId"), false));

ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_imputedBookingId_fkey"
  FOREIGN KEY ("imputedBookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_imputed_booking_tenant_patient_fkey"
  FOREIGN KEY ("imputedBookingId", "tenantId", "patientId") REFERENCES "Booking"("id", "tenantId", "patientId") ON DELETE RESTRICT;
-- PARCIAL (NO borrar): el turno efectivo se busca con ("bookingId" = X AND "imputedBookingId" IS NULL) OR "imputedBookingId" = X.
CREATE INDEX "OnlineCharge_imputedBookingId_idx" ON "OnlineCharge"("imputedBookingId") WHERE "imputedBookingId" IS NOT NULL;

ALTER TABLE "OnlineCharge" DROP CONSTRAINT "OnlineCharge_cancel_check";
ALTER TABLE "OnlineCharge" ADD CONSTRAINT "OnlineCharge_cancel_check" CHECK (COALESCE(
    ("cancelledAt" IS NULL AND "cancelledByUserId" IS NULL AND "cancelReason" IS NULL AND "status" <> 'CANCELLED')
 OR ("cancelledAt" IS NOT NULL AND "cancelReason" IN
      ('manual', 'collected', 'preference_failed', 'account_disconnected', 'booking_cancelled', 'slot_blocked')), false));

CREATE OR REPLACE FUNCTION online_charge_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'OnlineCharge no se borra nunca (se anula o vence): % rechazado', TG_OP;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- M26: también nace sin imputar.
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
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF (NEW."id", NEW."tenantId", NEW."origin", NEW."kind", NEW."mpAccountId", NEW."practitionerId", NEW."patientId",
      NEW."bookingId", NEW."amountCents", NEW."currency", NEW."copagoBasisCents", NEW."concept", NEW."publicToken",
      NEW."expiresAt", NEW."idempotencyKey", NEW."createdByUserId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."tenantId", OLD."origin", OLD."kind", OLD."mpAccountId", OLD."practitionerId", OLD."patientId",
      OLD."bookingId", OLD."amountCents", OLD."currency", OLD."copagoBasisCents", OLD."concept", OLD."publicToken",
      OLD."expiresAt", OLD."idempotencyKey", OLD."createdByUserId", OLD."createdAt") THEN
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

CREATE OR REPLACE FUNCTION online_charge_sync_booking() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  ids   text[];
  bid   text;
  total integer;
BEGIN
  -- TP-D7: la seña no marca el copago; solo cambia «lo cobrado de antemano» del turno EFECTIVO con el efecto EFECTIVO.
  -- M26: también al imputar (UPDATE OF "imputedBookingId"): recalcula el turno de antes y el de después.
  IF NOT ((COALESCE(OLD."imputedKind", OLD."kind") = 'DEPOSIT' OR COALESCE(NEW."imputedKind", NEW."kind") = 'DEPOSIT')
          AND (OLD."status" = 'PAID' OR NEW."status" = 'PAID')) THEN
    RETURN NULL;
  END IF;
  ids := ARRAY[COALESCE(OLD."imputedBookingId", OLD."bookingId"), COALESCE(NEW."imputedBookingId", NEW."bookingId")];
  IF ids[1] IS NOT DISTINCT FROM ids[2] THEN ids := ARRAY[ids[1]]; END IF;
  FOREACH bid IN ARRAY ids LOOP
    CONTINUE WHEN bid IS NULL;
    -- Forma con OR (no COALESCE) para usar OnlineCharge_bookingId_idx y el parcial de imputedBookingId.
    SELECT COALESCE(sum(c."amountCents"), 0)::integer INTO total
      FROM public."OnlineCharge" c
     WHERE c."tenantId" = NEW."tenantId"
       AND ((c."bookingId" = bid AND c."imputedBookingId" IS NULL) OR c."imputedBookingId" = bid)
       AND COALESCE(c."imputedKind", c."kind") = 'DEPOSIT' AND c."status" = 'PAID';
    -- clock_timestamp (no now()): now() es el inicio de la tx y podría repetir un updatedAt anterior.
    UPDATE public."Booking"
       SET "onlineDepositCents" = total,
           "updatedAt" = date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC')
     WHERE "id" = bid AND "tenantId" = NEW."tenantId" AND "onlineDepositCents" IS DISTINCT FROM total;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER "OnlineCharge_sync_booking"
  AFTER UPDATE OF "status", "imputedBookingId" ON "OnlineCharge"
  FOR EACH ROW EXECUTE FUNCTION online_charge_sync_booking();
COMMIT;
