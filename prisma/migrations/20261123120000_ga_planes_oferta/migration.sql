-- M41 · ga_planes_oferta (GA · corrida 6 · W0 · sesión C6-MIG). Primera de las tres de la corrida (M41 → M42 → M42b). Sale a
--   prod en el mismo `db:prod:deploy` que CF6: … M36 → M37 → M38 → M39 → M40 → M41 → M42 → M42b. Plan «GA» §5.9 (OFE).
-- Por qué (§2c del 20-nov y decisión de Martin del 21-nov): el porcentaje del descuento anual, las fechas y los planes
--   de la oferta lanzamiento, el precio del Sitio y la etapa «lista» / «anual» de la cara pública vivían en código
--   (`lib/marketing/offer.ts`: OFFER_DEFAULTS y PRICING_STAGE), y los días de prueba por plan se cambiaban por SQL. Pasan
--   a editarse desde Plataforma › Precios, con historial y «rige desde», igual que los precios de lista (PL-D8).
--   (1) "SaasOfferConfig": UNA fila ('default') con lo VIGENTE. GLOBAL_READONLY (ENABLE + FORCE + SELECT USING true, sin
--       policy de escritura): no tiene datos de ningún consultorio y la app la lee para mostrar el precio del Sitio.
--       La sembramos con lo que hoy publica el código, y con "annualPublic" = false: el día del deploy la cara pública
--       queda EXACTAMENTE como está (etapa «lista»). Prender el pago anual es una decisión de Martin desde Plataforma.
--   (2) "SaasOfferChange": historial de solo inserción (trigger; única excepción "appliedAt" NULL → valor, molde
--       "SaasPlanPriceChange" de M8). SERVICE_ONLY (ENABLE + FORCE, CERO policies). Una fila por cambio y por TIPO:
--       ANNUAL_DISCOUNT | SITE_PRICE | ANNUAL_PUBLIC | LAUNCH_OFFER | TRIAL_DAYS. Por tipo y no una foto entera de la
--       configuración: dos cambios programados de cosas distintas (el % en diciembre, el precio del Sitio en enero) no se
--       pisan entre sí. Columnas tipadas y un CHECK de forma por tipo, no JSON: lo que se va a publicar como precio se
--       valida en la base.
--   Los días de prueba SIGUEN en "SaasPlanConfig"."trialDays" (M8, CHECK 0..90): esta migración no los toca. Lo nuevo
--   es que su cambio deja una fila TRIAL_DAYS acá (por eso "plan" con FK a "SaasPlanConfig").
-- TEXT + CHECK y no enums (convención desde M28: ADD VALUE no corre en una tx y deja el rollback de código inseguro).
--   "plan" sí usa el enum "SaasPlan" que ya existe (M8): no se le agrega ningún valor.
-- ADITIVA: 2 CREATE TABLE, 1 INSERT de siembra, 2 índices, 1 función, 2 triggers, RLS. Ningún ALTER sobre tablas
--   existentes, ningún DROP, ningún UPDATE de datos. El código de prod previo al push no conoce estas tablas: sigue
--   leyendo sus constantes. ANTES del deploy.
-- Locks (hasta el COMMIT): SHARE ROW EXCLUSIVE sobre "SaasPlanConfig" por la FK (4 filas, fría: la escribe solo
--   Plataforma y el cron diario). lock_timeout 5 s: 55P03 →
--   `migrate resolve --rolled-back 20261123120000_ga_planes_oferta` y reintentar.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): todos los CHECK, ENABLE/FORCE, la policy, la
--   función y los dos triggers.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── SaasOfferConfig (GLOBAL_READONLY, una sola fila) ─────────────────────────────────────────────────────────────
CREATE TABLE "SaasOfferConfig" (
  "id"                TEXT NOT NULL DEFAULT 'default',
  -- Descuento por pagar el año adelantado, en puntos enteros (15 = 15 %). 15 y no el 10 de la decisión 1 de GA: decisión de
  -- Martin del 21-nov, cubre la inflación de pagar el año. Tope 50: un «100» tipeado de más publicaría el año a $ 0.
  "annualDiscountPct" INTEGER NOT NULL DEFAULT 15,
  -- Precio del nivel «Sitio», por única vez, en centavos ($ 149.000).
  "sitePriceCents"    INTEGER NOT NULL DEFAULT 14900000,
  -- «Mostrar pago anual y oferta en el sitio». false = etapa «lista» (lo de hoy); true = etapa «anual».
  "annualPublic"      BOOLEAN NOT NULL DEFAULT false,
  -- Oferta lanzamiento: pagando el año al empezar, en estos planes, el Sitio va bonificado. Fechas = días de Argentina,
  -- inclusive; NULL = sin esa punta.
  "launchEnabled"     BOOLEAN NOT NULL DEFAULT true,
  "launchStartsOn"    DATE,
  "launchEndsOn"      DATE,
  "launchPlans"       TEXT[] NOT NULL DEFAULT ARRAY['CONSULTORIO','CLINICA']::TEXT[],
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- UserProfile id del superadmin; sin FK (historia). NULL = la siembra de esta migración.
  "updatedById"       TEXT,

  CONSTRAINT "SaasOfferConfig_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SaasOfferConfig_singleton_check" CHECK ("id" = 'default'),
  CONSTRAINT "SaasOfferConfig_annualDiscountPct_check" CHECK ("annualDiscountPct" BETWEEN 0 AND 50),
  CONSTRAINT "SaasOfferConfig_sitePriceCents_check" CHECK ("sitePriceCents" BETWEEN 0 AND 2000000000),
  CONSTRAINT "SaasOfferConfig_launchDates_check" CHECK (
    "launchStartsOn" IS NULL OR "launchEndsOn" IS NULL OR "launchEndsOn" >= "launchStartsOn"),
  -- Solo planes que se contratan desde el alta (Libre nunca), sin NULL adentro, y prendida ⇒ al menos uno.
  CONSTRAINT "SaasOfferConfig_launchPlans_check" CHECK (
    "launchPlans" <@ ARRAY['INDIVIDUAL','CONSULTORIO','CLINICA']::TEXT[]
    AND cardinality("launchPlans") <= 3
    AND array_position("launchPlans", NULL) IS NULL
    AND (NOT "launchEnabled" OR cardinality("launchPlans") >= 1))
);

-- Siembra = la oferta de hoy con el 15 % del 21-nov (`lib/marketing/offer.ts` lo acompaña) + etapa «lista». Todos los
-- valores salen de los DEFAULT. Los días de prueba NO se tocan acá (siguen en "SaasPlanConfig"."trialDays"; el valor de
-- referencia es 30 y lo confirma Martin desde Plataforma › Precios después del deploy: ningún UPDATE de datos).
INSERT INTO "SaasOfferConfig" ("id") VALUES ('default');

-- ── SaasOfferChange (SERVICE_ONLY, solo inserción salvo appliedAt) ───────────────────────────────────────────────
CREATE TABLE "SaasOfferChange" (
  "id"                TEXT NOT NULL,
  "kind"              TEXT NOT NULL,
  -- Solo TRIAL_DAYS: de qué plan.
  "plan"              "SaasPlan",
  "annualDiscountPct" INTEGER,
  "sitePriceCents"    INTEGER,
  "annualPublic"      BOOLEAN,
  "launchEnabled"     BOOLEAN,
  "launchStartsOn"    DATE,
  "launchEndsOn"      DATE,
  "launchPlans"       TEXT[],
  "trialDays"         INTEGER,
  -- Lo que regía al programarlo (mismas claves que las columnas de su tipo). Solo para mostrar el historial.
  "previous"          JSONB,
  "effectiveFrom"     TIMESTAMP(3) NOT NULL,
  "appliedAt"         TIMESTAMP(3),
  "note"              TEXT,
  "createdById"       TEXT,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "SaasOfferChange_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SaasOfferChange_plan_fkey" FOREIGN KEY ("plan")
    REFERENCES "SaasPlanConfig"("plan") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SaasOfferChange_kind_check" CHECK (
    "kind" IN ('ANNUAL_DISCOUNT','SITE_PRICE','ANNUAL_PUBLIC','LAUNCH_OFFER','TRIAL_DAYS')),
  -- Cada tipo lleva SUS columnas y ninguna otra. COALESCE(…, false): un BETWEEN con NULL da NULL y un CHECK deja pasar
  -- el NULL (molde "PlanPolicyRule_deposit_check" de M38).
  CONSTRAINT "SaasOfferChange_shape_check" CHECK (COALESCE(
       ("kind" = 'ANNUAL_DISCOUNT' AND "annualDiscountPct" BETWEEN 0 AND 50
        AND num_nonnulls("plan","sitePriceCents","annualPublic","launchEnabled","launchStartsOn","launchEndsOn","launchPlans","trialDays") = 0)
    OR ("kind" = 'SITE_PRICE' AND "sitePriceCents" BETWEEN 0 AND 2000000000
        AND num_nonnulls("plan","annualDiscountPct","annualPublic","launchEnabled","launchStartsOn","launchEndsOn","launchPlans","trialDays") = 0)
    OR ("kind" = 'ANNUAL_PUBLIC' AND "annualPublic" IS NOT NULL
        AND num_nonnulls("plan","annualDiscountPct","sitePriceCents","launchEnabled","launchStartsOn","launchEndsOn","launchPlans","trialDays") = 0)
    OR ("kind" = 'LAUNCH_OFFER' AND "launchEnabled" IS NOT NULL AND "launchPlans" IS NOT NULL
        AND "launchPlans" <@ ARRAY['INDIVIDUAL','CONSULTORIO','CLINICA']::TEXT[]
        AND cardinality("launchPlans") <= 3
        AND array_position("launchPlans", NULL) IS NULL
        AND (NOT "launchEnabled" OR cardinality("launchPlans") >= 1)
        AND ("launchStartsOn" IS NULL OR "launchEndsOn" IS NULL OR "launchEndsOn" >= "launchStartsOn")
        AND num_nonnulls("plan","annualDiscountPct","sitePriceCents","annualPublic","trialDays") = 0)
    OR ("kind" = 'TRIAL_DAYS' AND "plan" IS NOT NULL AND "trialDays" BETWEEN 0 AND 90
        AND num_nonnulls("annualDiscountPct","sitePriceCents","annualPublic","launchEnabled","launchStartsOn","launchEndsOn","launchPlans") = 0)
  , false)),
  CONSTRAINT "SaasOfferChange_previous_check" CHECK ("previous" IS NULL OR jsonb_typeof("previous") = 'object'),
  CONSTRAINT "SaasOfferChange_note_check" CHECK ("note" IS NULL OR length("note") <= 500)
);

-- «Lo pendiente y lo último de este tipo (y plan)».
CREATE INDEX "SaasOfferChange_kind_plan_effectiveFrom_idx" ON "SaasOfferChange"("kind", "plan", "effectiveFrom");
-- El cron busca los pendientes vencidos ("appliedAt" NULL, "effectiveFrom" ≤ ahora).
CREATE INDEX "SaasOfferChange_appliedAt_effectiveFrom_idx" ON "SaasOfferChange"("appliedAt", "effectiveFrom");

-- Solo inserción; única excepción: marcar aplicado ("appliedAt" NULL → valor) sin tocar ninguna otra columna. Los IF van
-- anidados a propósito: en el trigger de TRUNCATE (por sentencia) OLD y NEW no existen y no se pueden ni nombrar.
-- `search_path` fijo e INVOKER (convención de los guards desde M9; M38 y M39 igual): el molde de M8 no lo tenía.
CREATE FUNCTION saas_offer_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."appliedAt" IS NULL AND NEW."appliedAt" IS NOT NULL
       AND (to_jsonb(NEW) - 'appliedAt') = (to_jsonb(OLD) - 'appliedAt') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'SaasOfferChange es solo inserción (salvo appliedAt NULL → valor): % rechazado', TG_OP;
END;
$$;

CREATE TRIGGER "SaasOfferChange_guard"
  BEFORE UPDATE OR DELETE ON "SaasOfferChange"
  FOR EACH ROW EXECUTE FUNCTION saas_offer_change_guard();

CREATE TRIGGER "SaasOfferChange_no_truncate"
  BEFORE TRUNCATE ON "SaasOfferChange"
  FOR EACH STATEMENT EXECUTE FUNCTION saas_offer_change_guard();

-- ── RLS ──────────────────────────────────────────────────────────────────────────────────────────────────────────
-- GLOBAL_READONLY: la app lee la oferta vigente; nadie la escribe por la app (solo el canal service, desde Plataforma).
ALTER TABLE "SaasOfferConfig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SaasOfferConfig" FORCE ROW LEVEL SECURITY;
CREATE POLICY "SaasOfferConfig_read" ON "SaasOfferConfig" FOR SELECT USING (true);

-- SERVICE_ONLY: ENABLE + FORCE sin policies (default-deny para kinesoft_app con cualquier GUC).
ALTER TABLE "SaasOfferChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SaasOfferChange" FORCE ROW LEVEL SECURITY;

COMMIT;
