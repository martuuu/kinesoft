-- M42 · ga_sitio_niveles (GA · corrida 6 · W0 · sesión C6-MIG). Segunda de la corrida (M41 → M42 → M42b) en el push único
--   con CF6: … M40 → M41 → M42 → M42b. Plan «GA» §2 (decisión 4), §2b, §2c, §5.3 y §11 (D-GA-5, D-GA-17). ADR-056.
-- Por qué: el sitio del consultorio en `/<slug>` pasa a tener niveles. «Base» (incluido): logo, nombre, frase y los dos
--   accesos, en dos variantes. «Sitio» ($ 149.000 por única vez, o bonificado con el pago anual): la página extendida en
--   tres estilos, con fotos y textos propios. Más la página pública `/consultorios` con permiso propio.
--   (1) "TenantSite" (1:1, perezosa: sin fila = valores por defecto): variante de Base, estilo, interruptores de
--       sección, Instagram, «Antes de venir», el pedido del Sitio, el contador que anula los links de vista previa y
--       el permiso de `/consultorios` ("showcase*": opt-in del consultorio + moderación de Plataforma). Tabla propia y
--       NO columnas en "Tenant": "Tenant" viaja en cada request y su "updatedAt" es el CAS de Plataforma y de los
--       entitlements; el editor del sitio necesita el suyo.
--   (2) "TenantSiteGrant": quién le dio el Sitio a un consultorio y hasta cuándo (LEGACY | PLATFORM | PURCHASE |
--       ANNUAL_BONUS). El NIVEL NO SE GUARDA: se calcula (`lib/site-tier.ts`). TENANT_READONLY: el consultorio la lee y
--       solo el canal service la escribe (es plata: nadie se otorga el Sitio solo; molde "SaasAdjustment").
--   (3) "TenantSiteImage": imagen lateral de Base «Partida», portada y galería (hasta 6). Bucket privado
--       `practice-assets`; las claves las arma el server y el CHECK las ata al consultorio y al id de la fila.
--   (4) "Location"."arrivalNote": indicaciones para llegar, por sede.
--   (5) "Practitioner_bio_check": la presentación del profesional pasa a publicarse en el Sitio (≤ 400). La columna
--       existe desde el init y hoy nadie la escribe ni la lee (`pre.M42.bioShape` exige que no haya filas que no cumplan:
--       esta migración NO hace UPDATE de datos).
--   (6) "SupportThread"."topic": tema del ticket (SITE_PRO = pedido de presupuesto del Sitio PRO; SITE_REQUEST = «Pedir
--       el Sitio» desde Configuración). Columna NUEVA y no un valor del enum "SupportTicketSource": sumarlo al enum pide
--       ALTER TYPE … ADD VALUE (no usable en la misma tx que el CHECK), DROP + ADD de "SupportThread_source_check", y
--       el cliente de Prisma viejo revienta al leer un valor de enum desconocido si hay que volver atrás el código
--       (mismo motivo por el que «En curso» no es un valor de "SupportThreadStatus", M19). El origen sigue siendo
--       PRICING / PLAN_CHANGE.
--   (7) Backfill D-GA-5: todo consultorio que alguna vez publicó su sitio recibe un otorgamiento LEGACY (queda como
--       «Sitio», sin costo y sin vencimiento). Idempotente (id determinista + ON CONFLICT DO NOTHING).
-- TEXT + CHECK, sin enums (convención desde M28).
-- ADITIVA: 3 CREATE TABLE, 2 ADD COLUMN NULL sin DEFAULT (solo catálogo), CHECKs, 4 índices (2 PARCIALES ÚNICOS), 3
--   policies, 1 INSERT de backfill. Ningún DROP, ningún SET NOT NULL, ningún ALTER sobre "Tenant", ningún valor de enum.
--   El cliente de Prisma de prod previo al push no conoce nada de esto y sigue sirviendo el sitio de hoy a quien tenga
--   `siteEnabled`. ANTES del deploy.
-- Locks (hasta el COMMIT, en este orden):
--   • "Tenant": SHARE ROW EXCLUSIVE por las 3 FK de las tablas nuevas (frena ESCRITURAS sobre "Tenant", no lecturas).
--   • "SupportThread", "Location" y "Practitioner" AL FINAL: ACCESS EXCLUSIVE breve (ADD COLUMN de catálogo y la
--     validación de un CHECK sobre tablas chicas). "Practitioner" se lee en cada carga de agenda: va última para tenerla
--     tomada lo mínimo (molde M36 / M40).
--   lock_timeout 5 s: 55P03 / 40P01 → `migrate resolve --rolled-back 20261124120000_ga_sitio_niveles` y reintentar.
-- DRIFT ACEPTADO (NO borrar si `migrate diff` / `migrate dev` lo propone): todos los CHECK, los dos índices PARCIALES
--   ÚNICOS ("TenantSiteGrant_live_key", "TenantSiteImage_single_key"), ENABLE/FORCE y las policies.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ── TenantSite (RLS de tenant) ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "TenantSite" (
  "tenantId"                TEXT NOT NULL,
  -- Variante del nivel Base: CENTERED («Centrada») | SPLIT («Partida»).
  "baseLayout"              TEXT NOT NULL DEFAULT 'SPLIT',
  -- Estilo del nivel Sitio: CALIDA (A) | PRECISA (B) | EDITORIAL (C). NULL = diseño clásico (el de antes de los
  -- niveles; solo lo conservan los sitios ya publicados hasta que elijan uno).
  "template"                TEXT,
  -- Usuario de Instagram del CONSULTORIO, sin @ y en minúsculas.
  "instagram"               TEXT,
  -- «Antes de venir» (una línea).
  "visitNote"               TEXT,
  "showPractitioners"       BOOLEAN NOT NULL DEFAULT true,
  "showBios"                BOOLEAN NOT NULL DEFAULT true,
  "showServices"            BOOLEAN NOT NULL DEFAULT true,
  "showServiceDescriptions" BOOLEAN NOT NULL DEFAULT true,
  "showHours"               BOOLEAN NOT NULL DEFAULT true,
  "showLocations"           BOOLEAN NOT NULL DEFAULT true,
  "showCoverages"           BOOLEAN NOT NULL DEFAULT true,
  "showVisitNote"           BOOLEAN NOT NULL DEFAULT true,
  "showGallery"             BOOLEAN NOT NULL DEFAULT true,
  -- «Mostrar los valores»: por encima del `showPublicPrice` de cada profesional. Apagado por defecto.
  "showPrices"              BOOLEAN NOT NULL DEFAULT false,
  -- «Pedido enviado» (antes de BIL el Sitio se pide y Plataforma lo otorga).
  "requestedAt"             TIMESTAMP(3),
  "requestedPayment"        TEXT,      -- ONE_TIME | ANNUAL
  "requestedTemplate"       TEXT,      -- mismo dominio que "template"
  "requestedByUserId"       TEXT,      -- sin FK (rastro, molde "archivedByUserId")
  "requestThreadId"         TEXT,      -- sin FK: el ticket que abrió el pedido
  -- Sube para anular los links de vista previa ya emitidos.
  "previewNonce"            INTEGER NOT NULL DEFAULT 0,
  -- `/consultorios`: permiso PROPIO (no es `Tenant.directoryListed`). Apagado por defecto (D-GA-17).
  "showcaseListed"          BOOLEAN NOT NULL DEFAULT false,
  "showcaseListedAt"        TIMESTAMP(3),
  "showcaseListedByUserId"  TEXT,      -- sin FK (rastro)
  -- Qué atiende el consultorio, para la lista («Nutrición», «Kinesiología deportiva»). NULL = el tipo de consultorio.
  "showcaseLabel"           TEXT,
  -- Moderación de Plataforma (los tres o ninguno; motivo 3..500). Los escribe solo `lib/platform-showcase.ts`.
  "showcaseHiddenAt"        TIMESTAMP(3),
  "showcaseHiddenReason"    TEXT,
  "showcaseHiddenById"      TEXT,      -- superadmin; sin FK (historia)
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TenantSite_pkey" PRIMARY KEY ("tenantId"),
  -- Configuración: se va con el consultorio (molde "BookingPaymentPolicy").
  CONSTRAINT "TenantSite_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TenantSite_baseLayout_check" CHECK ("baseLayout" IN ('CENTERED','SPLIT')),
  CONSTRAINT "TenantSite_template_check" CHECK ("template" IS NULL OR "template" IN ('CALIDA','PRECISA','EDITORIAL')),
  CONSTRAINT "TenantSite_instagram_check" CHECK (
    "instagram" IS NULL OR "instagram" ~ '^[a-z0-9_]([a-z0-9._]{0,28}[a-z0-9_])?$'),
  CONSTRAINT "TenantSite_visitNote_check" CHECK (
    "visitNote" IS NULL OR (char_length("visitNote") BETWEEN 1 AND 240 AND "visitNote" ~ '\S' AND "visitNote" !~ '[[:cntrl:]]')),
  CONSTRAINT "TenantSite_request_check" CHECK (
    ("requestedAt" IS NULL) = ("requestedPayment" IS NULL)
    AND ("requestedPayment" IS NULL OR "requestedPayment" IN ('ONE_TIME','ANNUAL'))
    AND ("requestedTemplate" IS NULL OR "requestedTemplate" IN ('CALIDA','PRECISA','EDITORIAL'))
    AND ("requestedAt" IS NOT NULL
         OR ("requestedTemplate" IS NULL AND "requestedByUserId" IS NULL AND "requestThreadId" IS NULL))),
  CONSTRAINT "TenantSite_previewNonce_check" CHECK ("previewNonce" >= 0),
  CONSTRAINT "TenantSite_showcaseListed_check" CHECK (NOT "showcaseListed" OR "showcaseListedAt" IS NOT NULL),
  CONSTRAINT "TenantSite_showcaseLabel_check" CHECK (
    "showcaseLabel" IS NULL
    OR (char_length("showcaseLabel") BETWEEN 2 AND 60 AND "showcaseLabel" ~ '\S' AND "showcaseLabel" !~ '[[:cntrl:]]')),
  CONSTRAINT "TenantSite_showcaseHidden_check" CHECK (
       ("showcaseHiddenAt" IS NULL AND "showcaseHiddenReason" IS NULL AND "showcaseHiddenById" IS NULL)
    OR ("showcaseHiddenAt" IS NOT NULL AND "showcaseHiddenById" IS NOT NULL AND "showcaseHiddenReason" IS NOT NULL
        AND char_length(btrim("showcaseHiddenReason")) BETWEEN 3 AND 500))
);

-- ── TenantSiteGrant (TENANT_READONLY) ────────────────────────────────────────────────────────────────────────────
CREATE TABLE "TenantSiteGrant" (
  "id"              TEXT NOT NULL,
  "tenantId"        TEXT NOT NULL,
  "source"          TEXT NOT NULL,     -- LEGACY | PLATFORM | PURCHASE | ANNUAL_BONUS
  "startsAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- NULL = sin fecha de fin. Es el «hasta cuándo sigue» de una cortesía o de un fin explícito.
  "endsAt"          TIMESTAMP(3),
  "endsReason"      TEXT,              -- SUBSCRIPTION_CANCELLED | SUBSCRIPTION_UNPAID | PLAN_NOT_ELIGIBLE | MANUAL
  -- Revocar es una decisión de Plataforma (reintegro, error). Los tres o ninguno; motivo 3..500.
  "revokedAt"       TIMESTAMP(3),
  "revokedReason"   TEXT,
  "revokedByUserId" TEXT,              -- sin FK (historia)
  -- Lo cobrado en una compra registrada a mano. Solo con source = 'PURCHASE'.
  "amountCents"     INTEGER,
  "note"            TEXT,
  "grantedByUserId" TEXT,              -- sin FK; NULL = sistema (este backfill; BIL más adelante)
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TenantSiteGrant_pkey" PRIMARY KEY ("id"),
  -- Explica plata: no se va con el consultorio (molde "SaasAdjustment").
  CONSTRAINT "TenantSiteGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "TenantSiteGrant_source_check" CHECK ("source" IN ('LEGACY','PLATFORM','PURCHASE','ANNUAL_BONUS')),
  CONSTRAINT "TenantSiteGrant_ends_check" CHECK (
    ("endsAt" IS NULL) = ("endsReason" IS NULL)
    AND ("endsAt" IS NULL OR "endsAt" > "startsAt")
    AND ("endsReason" IS NULL
         OR "endsReason" IN ('SUBSCRIPTION_CANCELLED','SUBSCRIPTION_UNPAID','PLAN_NOT_ELIGIBLE','MANUAL'))),
  -- Lo comprado y lo que ya se tenía no vencen: solo se revocan.
  CONSTRAINT "TenantSiteGrant_permanent_check" CHECK ("source" NOT IN ('LEGACY','PURCHASE') OR "endsAt" IS NULL),
  CONSTRAINT "TenantSiteGrant_revoked_check" CHECK (
       ("revokedAt" IS NULL AND "revokedReason" IS NULL AND "revokedByUserId" IS NULL)
    OR ("revokedAt" IS NOT NULL AND "revokedByUserId" IS NOT NULL AND "revokedReason" IS NOT NULL
        AND char_length(btrim("revokedReason")) BETWEEN 3 AND 500)),
  CONSTRAINT "TenantSiteGrant_amount_check" CHECK (
    "amountCents" IS NULL OR ("amountCents" >= 0 AND "source" = 'PURCHASE')),
  CONSTRAINT "TenantSiteGrant_note_check" CHECK ("note" IS NULL OR length("note") <= 500)
);

CREATE INDEX "TenantSiteGrant_tenantId_idx" ON "TenantSiteGrant"("tenantId");
-- PARCIAL ÚNICO (NO borrar si `migrate dev` lo propone; no se expresa en Prisma): un otorgamiento sin revocar por
-- origen y por consultorio. Renovar la bonificación RESTAURA la fila, no crea otra; un webhook repetido de BIL da
-- 23505 y no dos Sitios.
CREATE UNIQUE INDEX "TenantSiteGrant_live_key" ON "TenantSiteGrant"("tenantId", "source") WHERE "revokedAt" IS NULL;

-- ── TenantSiteImage (RLS de tenant) ──────────────────────────────────────────────────────────────────────────────
CREATE TABLE "TenantSiteImage" (
  "id"              TEXT NOT NULL,     -- cuid que genera el server: es parte de la clave de Storage
  "tenantId"        TEXT NOT NULL,
  "kind"            TEXT NOT NULL,     -- BASE_SIDE | COVER | GALLERY
  "position"        INTEGER NOT NULL DEFAULT 0,
  "storageKey"      TEXT NOT NULL,     -- variante grande
  "thumbKey"        TEXT NOT NULL,     -- variante chica
  "width"           INTEGER NOT NULL,
  "height"          INTEGER NOT NULL,
  "thumbWidth"      INTEGER NOT NULL,
  "thumbHeight"     INTEGER NOT NULL,
  "sizeBytes"       INTEGER NOT NULL,  -- suma de las dos variantes
  -- El punto que no se recorta cuando cada diseño encuadra distinto (→ object-position).
  "focusX"          SMALLINT NOT NULL DEFAULT 50,
  "focusY"          SMALLINT NOT NULL DEFAULT 50,
  "caption"         TEXT,              -- solo galería
  "createdByUserId" TEXT NOT NULL,     -- sin FK (rastro)
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TenantSiteImage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TenantSiteImage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TenantSiteImage_kind_check" CHECK ("kind" IN ('BASE_SIDE','COVER','GALLERY')),
  CONSTRAINT "TenantSiteImage_position_check" CHECK (
       ("kind" = 'GALLERY' AND "position" BETWEEN 0 AND 5)
    OR ("kind" <> 'GALLERY' AND "position" = 0)),
  -- Igualdad EXACTA: ninguna fila apunta a un logo, a una firma ni al objeto de otro consultorio.
  CONSTRAINT "TenantSiteImage_keys_check" CHECK (
        "storageKey" = "tenantId" || '/site/' || "id" || '/l.jpg'
    AND "thumbKey"   = "tenantId" || '/site/' || "id" || '/s.jpg'),
  -- Red de seguridad (la regla de producto es más estricta y la aplica el server).
  CONSTRAINT "TenantSiteImage_size_check" CHECK (
        "width" BETWEEN 600 AND 2400 AND "height" BETWEEN 450 AND 2400
    AND "thumbWidth" BETWEEN 300 AND 1200 AND "thumbHeight" BETWEEN 225 AND 1200
    AND "sizeBytes" BETWEEN 1 AND 2097152),
  CONSTRAINT "TenantSiteImage_focus_check" CHECK ("focusX" BETWEEN 0 AND 100 AND "focusY" BETWEEN 0 AND 100),
  CONSTRAINT "TenantSiteImage_caption_check" CHECK (
    "caption" IS NULL
    OR ("kind" = 'GALLERY' AND char_length("caption") BETWEEN 1 AND 80 AND "caption" ~ '\S' AND "caption" !~ '[[:cntrl:]]'))
);

CREATE INDEX "TenantSiteImage_tenantId_kind_position_idx" ON "TenantSiteImage"("tenantId", "kind", "position");
-- PARCIAL ÚNICO (NO borrar si `migrate dev` lo propone): una sola imagen lateral y una sola portada por consultorio.
-- La galería no lleva único por posición (reordenar es renumerar todas): el tope de 6 lo custodia la action con un
-- lock asesor (`kinesoft:siteimg:`).
CREATE UNIQUE INDEX "TenantSiteImage_single_key" ON "TenantSiteImage"("tenantId", "kind") WHERE "kind" IN ('BASE_SIDE','COVER');

-- ── RLS ──────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "TenantSite" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSite" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSite_tenant_isolation" ON "TenantSite"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

ALTER TABLE "TenantSiteImage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSiteImage" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSiteImage_tenant_isolation" ON "TenantSiteImage"
  USING ("tenantId" = app_current_tenant_id()) WITH CHECK ("tenantId" = app_current_tenant_id());

-- TENANT_READONLY: el consultorio lee sus otorgamientos; ninguna policy de escritura.
ALTER TABLE "TenantSiteGrant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TenantSiteGrant" FORCE ROW LEVEL SECURITY;
CREATE POLICY "TenantSiteGrant_tenant_select" ON "TenantSiteGrant"
  FOR SELECT USING ("tenantId" = app_current_tenant_id());

-- ── Backfill D-GA-5 ──────────────────────────────────────────────────────────────────────────────────────────────
-- Todo el que publicó alguna vez (aunque hoy lo tenga apagado) queda como «Sitio», sin costo y sin vencimiento.
-- `siteEnabled` sin fecha (no debería existir) también entra: ante la duda no se degrada a nadie.
INSERT INTO "TenantSiteGrant" ("id", "tenantId", "source", "startsAt", "note", "createdAt", "updatedAt")
SELECT 'sitegrant_legacy_' || t."id", t."id", 'LEGACY', COALESCE(t."siteEnabledAt", CURRENT_TIMESTAMP),
       'Sitio publicado antes de los niveles (D-GA-5)', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
  FROM "Tenant" t
 WHERE t."siteEnabledAt" IS NOT NULL OR t."siteEnabled"
ON CONFLICT DO NOTHING;

-- ── Tablas existentes, al final (locks cortos) ───────────────────────────────────────────────────────────────────
ALTER TABLE "SupportThread"
  ADD COLUMN "topic" TEXT,
  ADD CONSTRAINT "SupportThread_topic_check" CHECK ("topic" IS NULL OR "topic" IN ('SITE_PRO','SITE_REQUEST'));

ALTER TABLE "Location"
  ADD COLUMN "arrivalNote" TEXT,
  ADD CONSTRAINT "Location_arrivalNote_check" CHECK (
    "arrivalNote" IS NULL
    OR (char_length("arrivalNote") BETWEEN 1 AND 200 AND "arrivalNote" ~ '\S' AND "arrivalNote" !~ '[[:cntrl:]]'));

-- Practitioner última: su ACCESS EXCLUSIVE dura lo mínimo.
ALTER TABLE "Practitioner"
  ADD CONSTRAINT "Practitioner_bio_check" CHECK ("bio" IS NULL OR (char_length("bio") BETWEEN 1 AND 400 AND "bio" ~ '\S'));

COMMIT;
