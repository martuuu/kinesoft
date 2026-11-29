-- M42d · ga_precios_lista_anual (GA · tanda WA2 · W0b · sesión PRC-MIG, 25-nov). SOLO DATOS. Va en el push único DESPUÉS de
--   M42c: … M41 → M42 → M42b → M42c → M42d, todas ANTES del deploy del código. Plan «GA» §13.2 (decisiones 3 y 6 de Martin del
--   24-nov); diseño `wip-20/ga-wa2-design.md` §D.
-- Por qué: los precios de lista nacieron NULL en M8 (PL-D19, «Consultá») y la etapa anual nació apagada en M41. Martin decidió
--   publicar el 24-nov y ajustó los montos el 29-nov: Individual $ 23.400, Consultorio $ 78.900 y Clínica $ 136.900 por mes;
--   prueba de 30 días en Individual (los otros en 0 hasta BIL); oferta lanzamiento desde el día en que corre esta migración hasta el
--   31-03-2027; y la etapa «anual» prendida (15 % y Sitio bonificado: ya son la siembra de M41, acá no se escriben).
--   Cargarlos a mano desde Plataforma › Precios después del deploy dejaba la cara pública en «Consultá» entre el deploy y la
--   carga (y dependía de no equivocarse en 6 formularios). Por eso van en la migración, con EL MISMO RASTRO que deja Plataforma:
--   · precio: `updatePlanPrice` → `schedulePlanPriceInTx` (lib/platform-billing.ts, lib/saas-billing-internal.ts): fila en
--     "SaasPlanPriceChange" (precio anterior, vigencia = medianoche AR de hoy, "appliedAt" = ahora) + UPDATE de
--     "SaasPlanConfig" + auditoría `platform.billing.plan_price` con el payload de la action;
--   · prueba / oferta / etapa: `updateOffer` → `scheduleOfferChangeInTx` (lib/platform-offer.ts, lib/saas-offer-internal.ts):
--     fila en "SaasOfferChange" con NULL explícito en toda columna que no es de su tipo (C-OFE2) y "previous" con la forma de
--     `offerValueJson` (lib/saas-offer-logic.ts) + escritura de lo vigente + auditoría `platform.offer.change`.
--   Sin usuario (script): "createdById" / "updatedById" / "actorId" / "actorEmail" NULL y `platform.actorHomeTenantId` null,
--   como el cron (`CRON_ACTOR`); el visor de Auditoría lo muestra como «Script o cron». El payload suma `source: 'M42d'`.
-- IDEMPOTENTE (correrla dos veces no suma filas): cada bloque tiene su condición y no pisa nada que alguien ya decidió.
--   (1) Precios: solo el plan con "priceCents" NULL y SIN NINGUNA fila en su historial (ni pendiente ni aplicada: un «Consultá»
--       vuelto a poner desde Plataforma es una decisión). Libre no se toca (es a medida).
--   (2) Prueba de Individual: solo si hoy es 14 (la de M8) y sin historial TRIAL_DAYS de Individual.
--   (3) Oferta lanzamiento: solo si hoy no tiene fechas, sin historial LAUNCH_OFFER y si hoy (AR) no pasó el 31-03-2027 (el
--       CHECK de fechas tiraría). Conserva "launchEnabled" y "launchPlans" vigentes: solo suma las fechas.
--   (4) Etapa anual, ÚLTIMO: solo si hoy está apagada, sin historial ANNUAL_PUBLIC y con los TRES precios cargados (publicar el
--       pago anual con un plan en «Consultá» no tiene sentido).
--   Ids deterministas ('m42d_…') y auditoría con "idempotencyKey" = 'm42d:' || id + ON CONFLICT DO NOTHING.
-- Fechas en UTC explícito: las columnas son TIMESTAMP(3) sin zona y guardan UTC (Prisma). El día AR y su medianoche salen con
--   el offset fijo −03:00, igual que `arMidnight` (`${key}T00:00:00-03:00`, lib/saas-billing-logic.ts): no dependen del
--   timezone de la sesión ni de tzdata. `now()` = inicio de la tx: todas las filas llevan el mismo instante.
-- Locks en el orden del código: primero la fila 'default' de "SaasOfferConfig" (`lockOffer`) y después las de "SaasPlanConfig"
--   (`lockPlanConfig`), FOR UPDATE, hasta el COMMIT. Son 5 filas frías (las escriben Plataforma y el cron diario). lock_timeout
--   5 s: 55P03 → `migrate resolve --rolled-back 20261127120000_ga_precios_lista_anual` y reintentar.
-- Plata: con `SAAS_BILLING_MODE=off` (prod hoy) `runSaasBilling` sale antes de hacer nada: ni cargos ni mails. El mail «Nuevo
--   precio del plan» mira los cambios de los últimos 40 días: si BIL prende el cobro dentro de esa ventana, sale (paridad con la
--   carga manual; D-PRC-3, lo decide BIL).
-- Cache: si corre antes del build (lo previsto), el catálogo y la oferta se regeneran; si corre después, hasta 1-2 h de
--   «Consultá» (TTL de `unstable_cache`), o revalidar desde Plataforma.
-- Sin DDL: nada que el `migrate diff` vea. Los valores que fija este archivo los repite `scripts/lib/prod-precheck-core.ts`
--   (M42D_*) y `tests/unit/ga-prc-precheck.test.ts` los compara.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $m42d$
DECLARE
  -- Instante y día en UTC explícito (ver cabecera). `date_trunc` a ms: la precisión de las columnas (Prisma).
  v_now      TIMESTAMP(3) := date_trunc('milliseconds', now() AT TIME ZONE 'UTC');
  v_today    DATE         := ((now() AT TIME ZONE 'UTC') - INTERVAL '3 hours')::date;
  v_from     TIMESTAMP(3);
  v_from_key TEXT;
  v_end      CONSTANT DATE := DATE '2027-03-31';
  v_note_price  CONSTANT TEXT := 'Precio de lista inicial (M42d, decisión de Martin del 29-nov)';
  v_note_trial  CONSTANT TEXT := 'Prueba de 30 días en Individual (M42d, decisión de Martin del 24-nov)';
  v_note_launch CONSTANT TEXT := 'Vigencia de la oferta lanzamiento hasta el 31-03-2027 (M42d, decisión de Martin del 24-nov)';
  v_note_annual CONSTANT TEXT := 'Etapa anual prendida con los precios de lista (M42d, decisión de Martin del 24-nov)';
  v_platform CONSTANT JSONB := jsonb_build_object('actorHomeTenantId', NULL);
  v_cfg      RECORD;
  r          RECORD;
  v_id       TEXT;
  v_days     INTEGER;
  v_prev     JSONB;
  v_value    JSONB;
  n_prices   INTEGER := 0;
  n_trial    INTEGER := 0;
  n_launch   INTEGER := 0;
  n_annual   INTEGER := 0;
BEGIN
  -- Medianoche AR de hoy, en UTC (= `arMidnight(toARDateKey(now))`): la «vigencia desde» de un cambio que rige hoy.
  v_from     := v_today::timestamp + INTERVAL '3 hours';
  v_from_key := to_char(v_today, 'YYYY-MM-DD');

  -- Locks: SaasOfferConfig → SaasPlanConfig (orden de `lockFor`; el de precios toma solo el del plan).
  SELECT * INTO v_cfg FROM "SaasOfferConfig" WHERE "id" = 'default' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'M42d: falta la fila default de SaasOfferConfig (M41 no está aplicada)';
  END IF;
  PERFORM 1 FROM "SaasPlanConfig" ORDER BY "plan" FOR UPDATE;

  -- ── (1) Precios de lista ────────────────────────────────────────────────────────────────────────────────────────
  FOR r IN
    SELECT c."plan", v."cents"
      FROM "SaasPlanConfig" c
      JOIN (VALUES ('INDIVIDUAL', 2340000), ('CONSULTORIO', 7890000), ('CLINICA', 13690000)) AS v("plan", "cents")
        ON v."plan" = c."plan"::text
     WHERE c."priceCents" IS NULL
       AND NOT EXISTS (SELECT 1 FROM "SaasPlanPriceChange" h WHERE h."plan" = c."plan")
     ORDER BY c."sortOrder", c."plan"
  LOOP
    v_id := 'm42d_price_' || r."plan"::text;
    INSERT INTO "SaasPlanPriceChange"
      ("id", "plan", "priceCents", "previousPriceCents", "effectiveFrom", "appliedAt", "note", "createdById", "createdAt")
    VALUES (v_id, r."plan", r."cents", NULL, v_from, v_now, v_note_price, NULL, v_now);
    UPDATE "SaasPlanConfig" SET "priceCents" = r."cents", "updatedById" = NULL, "updatedAt" = v_now WHERE "plan" = r."plan";
    INSERT INTO "PlatformAuditEvent"
      ("id", "actorId", "actorEmail", "action", "tenantId", "targetUserId", "entity", "entityId", "payload", "ip", "userAgent",
       "requestId", "idempotencyKey", "createdAt")
    VALUES ('m42d_audit_' || v_id, NULL, NULL, 'platform.billing.plan_price', NULL, NULL, 'SaasPlanPriceChange', v_id,
            jsonb_build_object('plan', r."plan"::text, 'priceCents', r."cents", 'previousPriceCents', NULL,
                               'effectiveFrom', v_from_key, 'appliedNow', true, 'source', 'M42d', 'platform', v_platform),
            NULL, NULL, NULL, 'm42d:' || v_id, v_now)
    ON CONFLICT ("idempotencyKey") DO NOTHING;
    n_prices := n_prices + 1;
  END LOOP;

  -- ── (2) Prueba de Individual: 14 → 30 días ──────────────────────────────────────────────────────────────────────
  SELECT "trialDays" INTO v_days FROM "SaasPlanConfig" WHERE "plan" = 'INDIVIDUAL';
  IF v_days = 14
     AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'TRIAL_DAYS' AND "plan" = 'INDIVIDUAL') THEN
    v_id    := 'm42d_trial_INDIVIDUAL';
    v_prev  := jsonb_build_object('plan', 'INDIVIDUAL', 'trialDays', 14);
    v_value := jsonb_build_object('plan', 'INDIVIDUAL', 'trialDays', 30);
    INSERT INTO "SaasOfferChange"
      ("id", "kind", "plan", "annualDiscountPct", "sitePriceCents", "annualPublic", "launchEnabled", "launchStartsOn",
       "launchEndsOn", "launchPlans", "trialDays", "previous", "effectiveFrom", "appliedAt", "note", "createdById", "createdAt")
    VALUES (v_id, 'TRIAL_DAYS', 'INDIVIDUAL', NULL, NULL, NULL, NULL, NULL,
            NULL, NULL, 30, v_prev, v_from, v_now, v_note_trial, NULL, v_now);
    UPDATE "SaasPlanConfig" SET "trialDays" = 30, "updatedById" = NULL, "updatedAt" = v_now WHERE "plan" = 'INDIVIDUAL';
    INSERT INTO "PlatformAuditEvent"
      ("id", "actorId", "actorEmail", "action", "tenantId", "targetUserId", "entity", "entityId", "payload", "ip", "userAgent",
       "requestId", "idempotencyKey", "createdAt")
    VALUES ('m42d_audit_' || v_id, NULL, NULL, 'platform.offer.change', NULL, NULL, 'SaasOfferChange', v_id,
            jsonb_build_object('kind', 'TRIAL_DAYS', 'plan', 'INDIVIDUAL', 'value', v_value, 'previous', v_prev,
                               'effectiveFrom', v_from_key, 'appliedNow', true, 'source', 'M42d', 'platform', v_platform),
            NULL, NULL, NULL, 'm42d:' || v_id, v_now)
    ON CONFLICT ("idempotencyKey") DO NOTHING;
    n_trial := 1;
  END IF;

  -- ── (3) Oferta lanzamiento: desde hoy (AR) hasta el 31-03-2027 ──────────────────────────────────────────────────
  IF v_cfg."launchStartsOn" IS NULL AND v_cfg."launchEndsOn" IS NULL AND v_today <= v_end
     AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'LAUNCH_OFFER') THEN
    v_id    := 'm42d_launch';
    v_prev  := jsonb_build_object('launchEnabled', v_cfg."launchEnabled", 'launchStartsOn', NULL, 'launchEndsOn', NULL,
                                  'launchPlans', to_jsonb(v_cfg."launchPlans"));
    v_value := jsonb_build_object('launchEnabled', v_cfg."launchEnabled", 'launchStartsOn', v_from_key,
                                  'launchEndsOn', to_char(v_end, 'YYYY-MM-DD'), 'launchPlans', to_jsonb(v_cfg."launchPlans"));
    INSERT INTO "SaasOfferChange"
      ("id", "kind", "plan", "annualDiscountPct", "sitePriceCents", "annualPublic", "launchEnabled", "launchStartsOn",
       "launchEndsOn", "launchPlans", "trialDays", "previous", "effectiveFrom", "appliedAt", "note", "createdById", "createdAt")
    VALUES (v_id, 'LAUNCH_OFFER', NULL, NULL, NULL, NULL, v_cfg."launchEnabled", v_today,
            v_end, v_cfg."launchPlans", NULL, v_prev, v_from, v_now, v_note_launch, NULL, v_now);
    UPDATE "SaasOfferConfig"
       SET "launchEnabled" = v_cfg."launchEnabled", "launchStartsOn" = v_today, "launchEndsOn" = v_end,
           "launchPlans" = v_cfg."launchPlans", "updatedById" = NULL, "updatedAt" = v_now
     WHERE "id" = 'default';
    INSERT INTO "PlatformAuditEvent"
      ("id", "actorId", "actorEmail", "action", "tenantId", "targetUserId", "entity", "entityId", "payload", "ip", "userAgent",
       "requestId", "idempotencyKey", "createdAt")
    VALUES ('m42d_audit_' || v_id, NULL, NULL, 'platform.offer.change', NULL, NULL, 'SaasOfferChange', v_id,
            jsonb_build_object('kind', 'LAUNCH_OFFER', 'plan', NULL, 'value', v_value, 'previous', v_prev,
                               'effectiveFrom', v_from_key, 'appliedNow', true, 'source', 'M42d', 'platform', v_platform),
            NULL, NULL, NULL, 'm42d:' || v_id, v_now)
    ON CONFLICT ("idempotencyKey") DO NOTHING;
    n_launch := 1;
  END IF;

  -- ── (4) Etapa anual: ÚLTIMO, y solo con los tres precios cargados ──────────────────────────────────────────────
  IF NOT v_cfg."annualPublic"
     AND NOT EXISTS (SELECT 1 FROM "SaasOfferChange" WHERE "kind" = 'ANNUAL_PUBLIC')
     AND (SELECT count(*) FROM "SaasPlanConfig"
           WHERE "plan" IN ('INDIVIDUAL', 'CONSULTORIO', 'CLINICA') AND "priceCents" IS NOT NULL) = 3 THEN
    v_id    := 'm42d_annual_public';
    v_prev  := jsonb_build_object('annualPublic', false);
    v_value := jsonb_build_object('annualPublic', true);
    INSERT INTO "SaasOfferChange"
      ("id", "kind", "plan", "annualDiscountPct", "sitePriceCents", "annualPublic", "launchEnabled", "launchStartsOn",
       "launchEndsOn", "launchPlans", "trialDays", "previous", "effectiveFrom", "appliedAt", "note", "createdById", "createdAt")
    VALUES (v_id, 'ANNUAL_PUBLIC', NULL, NULL, NULL, true, NULL, NULL,
            NULL, NULL, NULL, v_prev, v_from, v_now, v_note_annual, NULL, v_now);
    UPDATE "SaasOfferConfig" SET "annualPublic" = true, "updatedById" = NULL, "updatedAt" = v_now WHERE "id" = 'default';
    INSERT INTO "PlatformAuditEvent"
      ("id", "actorId", "actorEmail", "action", "tenantId", "targetUserId", "entity", "entityId", "payload", "ip", "userAgent",
       "requestId", "idempotencyKey", "createdAt")
    VALUES ('m42d_audit_' || v_id, NULL, NULL, 'platform.offer.change', NULL, NULL, 'SaasOfferChange', v_id,
            jsonb_build_object('kind', 'ANNUAL_PUBLIC', 'plan', NULL, 'value', v_value, 'previous', v_prev,
                               'effectiveFrom', v_from_key, 'appliedNow', true, 'source', 'M42d', 'platform', v_platform),
            NULL, NULL, NULL, 'm42d:' || v_id, v_now)
    ON CONFLICT ("idempotencyKey") DO NOTHING;
    n_annual := 1;
  END IF;

  RAISE NOTICE 'M42d (día AR %): precios cargados %, prueba %, oferta %, etapa anual %', v_from_key, n_prices, n_trial, n_launch, n_annual;
END
$m42d$;

COMMIT;
