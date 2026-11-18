-- M39 · cf6_supresion (CF6 · SUP · W0 · sesión SUP-MIG; SOLA; va ÚLTIMA: … → M36 → M37 → M38 → M39).
-- Por qué: constancia y estado del pedido de supresión a pedido expreso del titular (Ley 25.326 art. 16; ADR-054).
--   PlatformAuditEvent es solo inserción: no puede guardar el token de confirmación (hash + vencimiento), el CAS de
--   estados ni el reintento del borrado en Auth. Sin PHI: ids, hashes, enums, fechas y conteos.
-- ADITIVA: 1 tabla, 5 índices (3 únicos PARCIALES), 1 función y 2 triggers. Ningún DROP ni ALTER de tablas existentes,
--   sin backfill. El código de prod previo no la lee → ANTES del deploy.
-- NO toca pp_no_hard_delete() (md5 fijado en post.M27.noHardDelete) ni ningún guard de HC o plata.
-- Locks: SHARE ROW EXCLUSIVE sobre SupportThread (FK) un instante. lock_timeout 5 s → `migrate resolve --rolled-back`.
-- DRIFT ACEPTADO (NO borrar si migrate diff lo propone): los CHECK, los 3 únicos parciales, la función, los triggers,
--   ENABLE/FORCE.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "PatientErasureRequest" (
  "id"               TEXT NOT NULL,
  "threadId"         TEXT NOT NULL,
  "userId"           TEXT NOT NULL,            -- la CUENTA; sin FK: la fila sobrevive a la supresión
  "status"           TEXT NOT NULL DEFAULT 'OPEN',
  "identityVia"      TEXT,
  "confirmTokenHash" TEXT,                     -- sha256 hex; el token crudo solo viaja en el mail
  "confirmSentAt"    TIMESTAMP(3),
  "confirmExpiresAt" TIMESTAMP(3),
  "confirmSends"     INTEGER NOT NULL DEFAULT 0,
  "confirmAttempts"  INTEGER NOT NULL DEFAULT 0,
  "confirmedAt"      TIMESTAMP(3),
  "openedByUserId"   TEXT,                     -- superadmin que vinculó; NULL = nació de la sesión del portal
  "executedAt"       TIMESTAMP(3),
  "executedByUserId" TEXT,
  "result"           JSONB,
  "authDeletedAt"    TIMESTAMP(3),
  "noticeSentAt"     TIMESTAMP(3),
  "closedAt"         TIMESTAMP(3),
  "closedByUserId"   TEXT,
  "closeReason"      TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PatientErasureRequest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientErasureRequest_threadId_fkey" FOREIGN KEY ("threadId")
    REFERENCES "SupportThread"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "PatientErasureRequest_status_check"
    CHECK ("status" IN ('OPEN','AWAITING','CONFIRMED','EXECUTED','CLOSED')),
  CONSTRAINT "PatientErasureRequest_identity_check" CHECK (COALESCE(
       ("status" IN ('OPEN','AWAITING') AND "identityVia" IS NULL AND "confirmedAt" IS NULL)
    OR ("status" IN ('CONFIRMED','EXECUTED') AND "identityVia" IN ('EMAIL_LINK','PORTAL_SESSION')
          AND "confirmedAt" IS NOT NULL)
    OR ("status" = 'CLOSED' AND (("identityVia" IS NULL) = ("confirmedAt" IS NULL))
          AND ("identityVia" IS NULL OR "identityVia" IN ('EMAIL_LINK','PORTAL_SESSION'))), false)),
  CONSTRAINT "PatientErasureRequest_token_check" CHECK (COALESCE(
       ("status" = 'AWAITING' AND "confirmTokenHash" ~ '^[0-9a-f]{64}$' AND "confirmSentAt" IS NOT NULL
          AND "confirmExpiresAt" IS NOT NULL AND "confirmExpiresAt" > "confirmSentAt"
          AND "confirmExpiresAt" <= "confirmSentAt" + interval '7 days')
    OR ("status" <> 'AWAITING' AND "confirmTokenHash" IS NULL), false)),
  CONSTRAINT "PatientErasureRequest_counters_check"
    CHECK ("confirmSends" BETWEEN 0 AND 3 AND "confirmAttempts" BETWEEN 0 AND 10),
  CONSTRAINT "PatientErasureRequest_executed_check" CHECK (COALESCE(
       ("status" = 'EXECUTED' AND "executedAt" IS NOT NULL AND "executedByUserId" IS NOT NULL
          AND "result" IS NOT NULL AND jsonb_typeof("result") = 'object'
          AND octet_length("result"::text) <= 16384)
    OR ("status" <> 'EXECUTED' AND "executedAt" IS NULL AND "executedByUserId" IS NULL AND "result" IS NULL
          AND "authDeletedAt" IS NULL AND "noticeSentAt" IS NULL), false)),
  CONSTRAINT "PatientErasureRequest_closed_check" CHECK (COALESCE(
       ("status" = 'CLOSED' AND "closedAt" IS NOT NULL AND "closeReason" IN
          ('not_confirmed','expired','staff_account','withdrawn','duplicate','account_restored'))
    OR ("status" <> 'CLOSED' AND "closedAt" IS NULL AND "closedByUserId" IS NULL
          AND "closeReason" IS NULL), false))
);
CREATE INDEX "PatientErasureRequest_threadId_idx" ON "PatientErasureRequest"("threadId");
CREATE INDEX "PatientErasureRequest_status_createdAt_idx" ON "PatientErasureRequest"("status", "createdAt");
-- PARCIALES (NO borrar): un pedido VIVO por cuenta y por ticket; una cuenta se suprime UNA vez.
CREATE UNIQUE INDEX "PatientErasureRequest_userId_live_key" ON "PatientErasureRequest"("userId")
  WHERE "status" IN ('OPEN','AWAITING','CONFIRMED');
CREATE UNIQUE INDEX "PatientErasureRequest_threadId_live_key" ON "PatientErasureRequest"("threadId")
  WHERE "status" IN ('OPEN','AWAITING','CONFIRMED');
CREATE UNIQUE INDEX "PatientErasureRequest_userId_executed_key" ON "PatientErasureRequest"("userId")
  WHERE "status" = 'EXECUTED';

CREATE FUNCTION patient_erasure_request_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'PatientErasureRequest no se borra (es la constancia del pedido): % rechazado', TG_OP
      USING ERRCODE = 'P0001';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."threadId" IS DISTINCT FROM OLD."threadId"
     OR NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."openedByUserId" IS DISTINCT FROM OLD."openedByUserId" THEN
    RAISE EXCEPTION 'PatientErasureRequest %: identidad inmutable, UPDATE rechazado', OLD."id" USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" = 'CLOSED' THEN
    RAISE EXCEPTION 'PatientErasureRequest %: cerrado = congelado, UPDATE rechazado', OLD."id" USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" = 'EXECUTED' AND (
       NEW."status" IS DISTINCT FROM OLD."status" OR NEW."result" IS DISTINCT FROM OLD."result"
    OR NEW."executedAt" IS DISTINCT FROM OLD."executedAt"
    OR NEW."executedByUserId" IS DISTINCT FROM OLD."executedByUserId"
    OR NEW."identityVia" IS DISTINCT FROM OLD."identityVia" OR NEW."confirmedAt" IS DISTINCT FROM OLD."confirmedAt"
    OR (OLD."authDeletedAt" IS NOT NULL AND NEW."authDeletedAt" IS DISTINCT FROM OLD."authDeletedAt")
    OR (OLD."noticeSentAt"  IS NOT NULL AND NEW."noticeSentAt"  IS DISTINCT FROM OLD."noticeSentAt")) THEN
    RAISE EXCEPTION 'PatientErasureRequest %: ejecutado = solo los sellos de Auth y del aviso, una vez', OLD."id"
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PatientErasureRequest_guard" BEFORE UPDATE OR DELETE ON "PatientErasureRequest"
  FOR EACH ROW EXECUTE FUNCTION patient_erasure_request_guard();
CREATE TRIGGER "PatientErasureRequest_no_truncate" BEFORE TRUNCATE ON "PatientErasureRequest"
  FOR EACH STATEMENT EXECUTE FUNCTION patient_erasure_request_guard();

ALTER TABLE "PatientErasureRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PatientErasureRequest" FORCE ROW LEVEL SECURITY;  -- sin policies a propósito: SERVICE_ONLY
COMMIT;
