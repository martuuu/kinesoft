# GA · Corrida 6 — Diseño técnico de OFE (M41) y SIT (M42)

> Plan «GA» (§38; `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §2, §2b, §2c, §4, §5.3, §5.9, §9, §9b, §11).
> Brief común: `.docs/plannings-claude/ga-corridas-6-7-brief.md` (21-nov). **Solo lectura del código**: este documento es
> la única escritura en el repo. No se corrió nada del proyecto (ni tests, ni build, ni la base local), no se leyó ningún
> `.env*` y no se tocó git.
>
> **Qué se verificó del SQL.** Las dos migraciones de §2.1 y §2.3 se aplicaron tal cual están acá sobre un PostgreSQL 14
> descartable (un cluster suelto en el scratchpad, con tablas mínimas de reemplazo para `Tenant`, `SaasPlanConfig`,
> `Location`, `Practitioner` y `SupportThread`; ya borrado). Aplican sin errores, y se probó cada CHECK, los dos índices
> parciales únicos, el trigger de solo inserción (UPDATE, DELETE y TRUNCATE) y que el backfill no duplica. **No se
> probaron contra el esquema real** (RLS con `kinesoft_app`, FK reales, drift de Prisma): eso es de C6-MIG y W0-REV.
>
> **Qué manda.** Este documento reemplaza a `.docs/plannings-claude/ga-sit-design.md` (SIT-D, 20-nov) como contrato de la
> corrida 6. SIT-D sigue valiendo **solo** en las secciones que el anexo §10 marca «vigente» (son las tablas largas de
> copy y de render, que no cambian) y con estas enmiendas globales: donde dice «M41» es **M42**; donde dice
> `scripts/prod-precheck.ts` es `scripts/lib/prod-precheck-core.ts`; donde dice «SIT-W0..W4» son las olas de §7; y las
> decisiones D-SIT-15 y C-SIT1 quedan como dice este documento.

**IDs de la corrida.**

| Qué | ID |
|---|---|
| Migraciones | **M41** = `20261123120000_ga_planes_oferta` · **M42** = `20261124120000_ga_sitio_niveles` |
| Olas | «W0» (W0a, W0b), «W1» (W1a, W1b), «W2» (W2a, W2b, W2c), «W3» y «Z». Cada una con su «W<n>-REV» e «INT-W<n>». No son las SIT-W0..W4 de SIT-D |
| Sesiones | W0: «C6-MIG», «C6-PRE» · W1: «OFE-K», «SIT-K», «SIT-TK», «OFE-S», «SIT-G», «SIT-SNAP», «SIT-IMG», «SIT-S», «SIT-TOK», «SIT-SHOW» · W2: «SIT-R0», «OFE-UP», «OFE-WEB», «SIT-RB», «SIT-RA», «SIT-RP», «SIT-RE», «SIT-OG», «SIT-PV», «SIT-WEB», «SIT-UE», «SIT-UI», «SIT-UP», «SIT-BIO», «SIT-UT» · W3: «C6-E2E-OFE», «C6-E2E-SIT», «C6-QAV», «C6-PERF» · Z: «ZA/ZB/ZF1/ZF2/ZG/DOC» **de la corrida 6** (no son los de ninguna tanda anterior). «SIT-UB» de SIT-D pasa a llamarse «SIT-BIO» |
| Contratos | «C-OFE1..12» · «C-SIT1..12» (los de SIT-D, con enmiendas) + «C-SIT13..20» (nuevos) |
| Defaults | «D-OFE-1..10» · «D-SIT-1..27» (los de SIT-D; **no se renumeran**, §6.2 da su estado) + «D-SIT-28..33» (nuevos) |
| Hallazgos del relevamiento | «C6-H1..H12» (§0.5). No son H1-H6 ni los H1..H8 de SIT-D |
| Tests | `[GA-OFE-<sesión><n>]` y `[GA-SIT-<sesión><n>]` (forma del brief: `[GA-OFE-K3]`, `[GA-SIT-MIG2]`). Los `[GA-SIT-<sesión>-<n>]` con guion de SIT-D **no se usan** |
| Precheck | `pre.M41.*`, `post.M41.*`, `pre.M42.*`, `post.M42.*`, `pre.SIT.reservedSlugs` |
| ADR | ADR-056 = sitio en niveles (reservado). OFE no abre ADR: es una enmienda de ADR-018/PL-D8 (precios con vigencia) que DOC anota |

---

## 0. Relevamiento

### 0.1 OFE — lo que existe

| # | Qué | Evidencia |
|---|---|---|
| 1 | Los valores de la oferta viven **en código**: 10 %, Sitio a $ 149.000, oferta prendida en Consultorio y Clínica, sin fechas | `lib/marketing/offer.ts:44-53` (`OFFER_DEFAULTS`) |
| 2 | La etapa pública es una **constante**: `PRICING_STAGE = "lista"`; `offerForStage` apaga el descuento y la oferta en «lista» | `lib/marketing/offer.ts:71-82` |
| 3 | La cuenta del anual es pura y con enteros: total del año (mitad hacia arriba), equivalente mensual (**hacia arriba**), ahorro | `lib/marketing/offer.ts:113-134` |
| 4 | Vigencia de la oferta por día de Argentina (`YYYY-MM-DD`, inclusive) y bonificación por plan | `lib/marketing/offer.ts:143-156` |
| 5 | `/precios` y la home pasan `OFFER_DEFAULTS` y dejan la etapa en su default | `app/(marketing)/precios/precios-content.tsx:45-55` (`:49`) · `app/page.tsx:85` |
| 6 | Las dos páginas son ISR de 1 h, `force-static` | `app/(marketing)/precios/page.tsx:19-20` · `app/page.tsx:48-49` |
| 7 | El modelo de precios recibe oferta y etapa por parámetro (los tests ya montan las dos etapas) | `components/marketing/pricing/model.ts:199-205`, `:388-393` · `pricing-section.tsx:102,127,190,238-245` · `blocks.tsx:151` · `components/marketing/home/offer.tsx:41` |
| 8 | Catálogo público cacheado con el tag `saas-plans`, 1 h, **nunca tira** (sin base → `[]` y respaldo de cuatro planes sin precio) | `lib/saas-plans-public.ts:205-208`, `:217-229` |
| 9 | `SaasPlanConfig` (GLOBAL_READONLY): precio, cupos, **`trialDays`** (CHECK 0..90), visibilidad, orden | `prisma/schema.prisma:1208-1222` · M8 `prisma/migrations/20261015180000_pl_accounts_billing/migration.sql:153-184`, `:532-534` |
| 10 | Historial de precios con vigencia, solo inserción (trigger; única excepción `appliedAt` NULL → valor), SERVICE_ONLY | `prisma/schema.prisma:1226-1241` · M8 `:187-232`, `:537-538` |
| 11 | Escritor de precios: bloquea la fila del plan, deja historial, aplica ya si la fecha pasó, y marca «pisados» los pendientes vencidos | `lib/saas-billing-internal.ts:994-1038` · aplicación por cron `:1041-1069`, `:1591-1611` |
| 12 | Action de Plataforma: `updatePlanPrice` (`billing.price`, riesgo alto), auditoría global, revalida `saas-plans` si aplicó | `lib/platform-billing.ts:476-507` · lecturas `:510-558` · claves `lib/platform-actor.ts:97-99` |
| 13 | Plataforma › Precios: editor por plan en Drawer con «Rige desde» y nota, e historial | `app/(platform)/plataforma/precios/page.tsx:15-36` · `components/plataforma/billing/price-editor.tsx:39-119` |
| 14 | Días de prueba: el alta los lee de `SaasPlanConfig.trialDays` (Individual, o Consultorio si el Titular no atiende); el signup muestra los de Individual; el alta desde Plataforma cae a `PLAN_DEFAULTS` (14 / 0 / 0 / 0) | `lib/onboarding.ts` (`initialSubscriptionFor(trialPlan, catalog?.trialDays, …)`; el archivo está en edición por SLUG-UX, las líneas se mueven) · `app/(auth)/signup/page.tsx:59-60` · `lib/platform-provisioning-schemas.ts:138-144` · `lib/saas-plans-logic.ts:27-34` |
| 15 | La home hoy **no** nombra los días de prueba (`trialDays: null`) | `app/page.tsx:42-43`, `:67` |
| 16 | Cron diario con etapas; «billing» aplica los precios con vigencia | `lib/cron-jobs-internal.ts:162` |

### 0.2 OFE — lo que falta

1. Dónde guardar el % anual, el precio del Sitio, la oferta (prendida, fechas, planes) y el interruptor de etapa: **no hay
   tabla**. Tampoco historial ni vigencia para ninguno, ni para `trialDays` (hoy se cambia por SQL, sin rastro).
2. Lector público de la oferta (cacheado, que nunca tire) y que las páginas lo usen en lugar de las constantes.
3. Escritor único + actions de Plataforma + etapa del cron que aplique lo programado.
4. UI en Plataforma › Precios para los cinco valores, con el mismo molde del editor de precios.
5. Que la app (Configuración › «Sitio web») muestre el precio del Sitio y la oferta desde la misma fuente.

### 0.3 SIT — lo que existe

| # | Qué | Evidencia |
|---|---|---|
| 1 | `/<slug>` publica **un solo diseño** para todos; ISR 10 min, `force-static`, sin JS propio | `app/(sede)/[slug]/page.tsx:28-33`, `:60-69` · `components/sede/sede-page.tsx:384` |
| 2 | Snapshot global único (`clinic-site:snapshot:v3`, tags `global:directory` + `global:sites`), 7 sentencias para todas las sedes | `lib/clinic-site-internal.ts:96-144`, `:208-213` |
| 3 | **Gate de publicación:** `siteEnabled` ∧ slug válido y no reservado ∧ `publicSurfacesOpenFor` (con `enforce`, el solo lectura da **404**) | `lib/clinic-site-internal.ts:61-85` (`:84`) · `lib/public-booking-internal.ts:100-102` · `lib/tenant-access.ts:70-112` |
| 4 | DTO público cerrado (`.strict()`), forma compacta para no pasar los 2 MB del data cache | `lib/clinic-site-types.ts:79-101`, `:122-137` · `lib/clinic-site-logic.ts:300-337` |
| 5 | Configuración › «Sitio web»: interruptor, frase, descripción, contacto y colores; `tenant.sensitive`; CAS sobre `Tenant.updatedAt`; soporte no escribe | `lib/clinic-site-settings.ts:81`, `:134` · `lib/clinic-site-settings-schemas.ts:119-167` · `components/configuracion/panels/site-panel.tsx:235`, `:276`, `:636` · `components/configuracion/controls.tsx:135` |
| 6 | El panel ya es un `next/dynamic` (no pesa en el inicial de `/configuracion`, 145,4 kB) | `components/configuracion/configuracion-client.tsx:62`, `:108`, `:458` · `scripts/bundle-baseline.json:22` |
| 7 | Plataforma prende o apaga la sede y asigna la paleta | `lib/platform-tenants.ts:187` · `components/plataforma/tenants/tenant-lifecycle.tsx:400-456` |
| 8 | Logo por ruta propia cacheable; sirve con la sede publicada **o** con el consultorio activo | `app/(sede)/[slug]/logo/route.ts:1-40` |
| 9 | Columnas del sitio en `Tenant`: `siteEnabled`, `siteEnabledAt`, `siteTagline`, `palette`, `publicDescription`, logo | `prisma/schema.prisma:27`, `:92`, `:106-107`, `:122-124` |
| 10 | Directorio (DIR, M11): opt-in propio y moderación de Plataforma en `Tenant` (`directoryListed*`, `directoryHidden*`); `/consultorios/<slug>` es su ficha y depende de `DIRECTORY_MODE` | `prisma/schema.prisma:87-91` · `app/(directory)/consultorios/[slug]/` · `lib/directory-mode.ts` · `app/robots.ts:99-102` |
| 11 | `/consultorios` está en el registro de rutas, **sin página**, sin indexar y fuera del menú | `lib/marketing/routes.ts:116`, `:311-323` · `components/marketing/site-header.tsx:32-46` · `site-footer.tsx:50` |
| 12 | Prototipo aprobado de `/consultorios` (buscador + filtro por tipo, filas con iniciales o logo, «Sacar turno» y «Ver sitio») | `brand-kit/prototipos/lab-4-sistema/_fuente/paginas.mjs:455-492` · `NOTAS.md:91-92`, `:114-128` |
| 13 | Tickets: enum cerrado `SupportTicketSource` + CHECK que ata cada valor a su `kind`; `sitio-pro` entra como alias de `PRICING` | `prisma/schema.prisma:1472-1483` · M19 `prisma/migrations/20261027120000_support_tickets/migration.sql:15-31` · `lib/support-ticket-sources.ts:14-25`, `:63-74`, `:83-92` |
| 14 | La app puede abrir tickets `TENANT_SUPPORT`, `PLAN_CHANGE` y `PRIVACY` | `lib/support-threads.ts:73` |
| 15 | Slugs: el alta exige 3..40 caracteres; la sede acepta de 1 a 80 (alias viejos) | `lib/onboarding-logic.ts:17` · `lib/clinic-site-logic.ts:47-51` |
| 16 | Toda la app responde `X-Frame-Options: DENY` y `frame-ancestors 'none'` | `next.config.mjs:356`, `:149`, `:195`, `:232` |
| 17 | Presupuesto: `/[slug]` 100,9 kB (es el runtime compartido), `/plataforma/precios` 142,6 kB | `scripts/bundle-baseline.json:100`, `:26` |

### 0.4 SIT — lo que falta

Niveles (Base / Sitio) y quién los otorga; dos variantes de Base con imagen propia; tres estilos de Sitio; fotos (lateral,
portada, galería); campos nuevos (Instagram, «Antes de venir», indicaciones por sede, presentación del profesional,
interruptores de sección); editor; vista previa y demos con link privado; tarjeta de Plataforma; página `/consultorios`
con su permiso; y que el solo lectura deje de dar 404 (§2c).

### 0.5 Hallazgos que cambian supuestos

| ID | Hallazgo | Evidencia | Consecuencia en este diseño |
|---|---|---|---|
| **C6-H1** | El origen `SITE_PRO` como **valor del enum no es aditivo ni seguro**: pide `ALTER TYPE … ADD VALUE` (no se puede usar en la misma transacción que el CHECK que lo nombra: obliga a una migración partida), **`DROP CONSTRAINT` + re-`ADD`** de `SupportThread_source_check`, y deja el rollback de código inseguro (el cliente de Prisma viejo revienta al leer un valor de enum que no conoce: Plataforma › Tickets caería entera) | M19 `:6-8`, `:28-31` · `prisma/schema.prisma:1506-1508` · convención «TEXT + CHECK, sin enums» de M28, M30, M32, M33, M38 | **No entra como enum.** M42 suma una columna nueva `SupportThread.topic` (TEXT + CHECK, nullable), que sí es aditiva. El origen sigue siendo `PRICING` / `PLAN_CHANGE` y el tema dice «Sitio PRO» o «Pedido del Sitio» (§4.11, C-SIT18) |
| **C6-H2** | SIT-D afirma que `/v` «no puede ser un slug». Es cierto para un alta nueva (`SLUG_RE` pide 3..40) pero **no** para un alias o un slug viejo (`SITE_SLUG_RE` acepta 1 carácter) | `lib/onboarding-logic.ts:17` · `lib/clinic-site-logic.ts:47` | `v` entra a `RESERVED_SLUGS` y `pre.SIT.reservedSlugs` es FAIL (ya previsto; se corrige el argumento) |
| **C6-H3** | SIT-D dice «M41 no toma ningún lock sobre `Tenant`». Crear una tabla con FK a `Tenant` toma **SHARE ROW EXCLUSIVE** sobre `Tenant` (bloquea escrituras, no lecturas) hasta el COMMIT | Postgres; mismo caso en M38 (`PlanPolicyRule_tenantId_fkey`) | La cabecera de M42 lo dice; las tablas nuevas van primero y el COMMIT llega en milisegundos; `Tenant` entra a `pre.activity.longTx` |
| **C6-H4** | **§2c contradice D-SIT-15 de SIT-D.** SIT-D mandaba a Base a todo consultorio en solo lectura, también al que compró el Sitio. Martin decidió el 20-nov (tarde): «quien ya tiene el Sitio (pago o vigente) lo sigue mostrando; no pasa a error ni a Base» | plan §2c «Sitio» | El solo lectura deja de cerrar la sede (C-SIT13). Solo la **bonificación** depende de la suscripción (C-SIT1 enmendado) |
| **C6-H5** | La caída de la bonificación (baja, falta de pago, bajar a Individual) se puede **calcular** con datos que ya existen (`subscriptionStatus`, gracia, `saasPlan`) en lugar de depender de que alguien escriba una fecha a tiempo | `lib/tenant-access.ts:70-102` · `prisma/schema.prisma:74` | El nivel efectivo recibe el plan y el acceso (C-SIT1). Sin cron, sin paso manual y sin esperar a BIL: «se cae el mismo día que el acceso» y «vuelve tal como estaba» salen solos |
| **C6-H6** | Hay **dos «presentaciones»**: `ProfessionalPublicProfile.bio` (de la persona, ≤ 1000, con consentimiento del directorio y editor en «Mi perfil público») y `Practitioner.bio` (por consultorio, sin editor ni lector) | `prisma/schema.prisma:489`, `:565` · `lib/public-profile.ts:95-125` | El Sitio usa `Practitioner.bio` (≤ 400, la escribe cada uno en «Mi perfil»). No se mezcla con la del directorio; el editor lo aclara (D-SIT-8 sigue) |
| **C6-H7** | El equivalente mensual del anual está implementado **hacia arriba** (nunca promete menos de lo que se cobra); `bil-0-planes/NOTAS.md` decía «mitad hacia arriba» | `lib/marketing/offer.ts:119-129` · `brand-kit/prototipos/bil-0-planes/NOTAS.md` («Cuentas») | Manda el código (C-OFE10). Con los precios de hoy da igual. BIL usa la misma función |
| **C6-H8** | El alta desde Plataforma **no** lee `SaasPlanConfig.trialDays`: usa `PLAN_DEFAULTS` | `lib/platform-provisioning-schemas.ts:126-144` | Cambiar los días en Plataforma › Precios no cambia ese alta. Se deja dicho en la UI y es D-OFE-7 |
| **C6-H9** | En «anual», `/precios` describe el Sitio con tres estilos y editor: solo es cierto con SIT desplegado, y el pago anual no se cobra online hasta BIL (M43) | `lib/marketing/offer.ts:56-69` (hallazgo A1 de la corrida 5) | El interruptor nace **apagado** en M41 y su Drawer avisa qué falta para prenderlo (C-OFE4, R-1) |
| **C6-H10** | `/consultorios` (índice, grupo `(marketing)`) y `/consultorios/[slug]` (ficha del directorio, grupo `(directory)`) comparten segmento en dos grupos con layouts distintos | `app/(directory)/consultorios/[slug]/` · `lib/marketing/routes.ts:320` | Válido en el App Router (los paths no chocan). El índice **no** linkea a la ficha ni depende de `DIRECTORY_MODE` (C-SIT17). SIT-WEB lo verifica con el build aislado del orquestador |
| **C6-H11** | `[GA-WEB-1S-3]` se pone rojo el día que exista la página y `/consultorios` siga en `NAV_PENDING_PATHS` | `components/marketing/site-header.tsx:40-46` | SIT-WEB saca el path de esa lista en la misma sesión que crea la página |
| **C6-H12** | El árbol de trabajo tiene cambios sin commitear de otra sesión en `lib/onboarding-logic.ts` (serial) | `git status` del 21-nov | Antes de W0: `git status` limpio y `git log -1` = el commit anterior (AGENTS §2). `"v"` en `RESERVED_SLUGS` lo aplica el orquestador como handoff de W0 |

---

## 1. Resumen ejecutivo

1. **OFE son dos tablas globales, sin `tenantId`:** `SaasOfferConfig` (una sola fila con lo vigente; la app la lee) y
   `SaasOfferChange` (historial de solo inserción con «rige desde», igual que el de precios). Los días de prueba siguen
   en `SaasPlanConfig.trialDays`; lo nuevo es que sus cambios pasan por el mismo historial.
2. **El interruptor de etapa nace apagado.** El día del deploy la cara pública se ve exactamente como hoy («lista»).
   Prenderlo es una decisión de Martin desde Plataforma › Precios.
3. **SIT son tres tablas nuevas con `tenantId`** (`TenantSite`, `TenantSiteGrant`, `TenantSiteImage`), una columna en
   `Location`, un CHECK en `Practitioner.bio` y una columna en `SupportThread`. **`Tenant` no se altera.**
4. **El nivel se calcula** (no hay columna): hay Sitio si existe un otorgamiento vivo; y el otorgamiento por
   bonificación solo cuenta con la suscripción al día y fuera de Individual. Nada se «degrada» escribiendo y el
   contenido nunca se toca.
5. **El solo lectura ya no despublica.** Solo suspendido y dado de baja dan 404.
6. **`/consultorios` lleva permiso propio** (`TenantSite.showcaseListed`), independiente del directorio y de
   `DIRECTORY_MODE`, con moderación de Plataforma.
7. **El origen `SITE_PRO` no entra como valor de enum** (C6-H1); entra como tema (`SupportThread.topic`).
8. **Las dos migraciones van antes del deploy** y salen en el push único con CF6: M36 → … → M40 → **M41 → M42**.

---

## 2. Migraciones

Reglas comunes (AGENTS §4): escritas a mano, aditivas, `BEGIN` + `SET LOCAL lock_timeout = '5s'`, sin enums nuevos, sin
`GRANT` (los da `ALTER DEFAULT PRIVILEGES`, `prisma/roles.local.sql:32-34`), aplicadas en local con
`npx dotenv -e .env.local -- npx prisma migrate deploy` y verificadas objeto por objeto. Nunca `migrate dev`.

### 2.1 M41 · `prisma/migrations/20261123120000_ga_planes_oferta/migration.sql`

```sql
-- M41 · ga_planes_oferta (GA · corrida 6 · W0 · sesión C6-MIG). Primera de las dos de la corrida (M41 → M42). Sale a prod
--   en el mismo `db:prod:deploy` que CF6: … M36 → M37 → M38 → M39 → M40 → M41 → M42. Plan «GA» §5.9 (OFE).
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
  -- Descuento por pagar el año adelantado, en puntos enteros (10 = 10 %). Tope 50: un «100» tipeado de más publicaría
  -- el año a $ 0.
  "annualDiscountPct" INTEGER NOT NULL DEFAULT 10,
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

-- Siembra = OFFER_DEFAULTS de `lib/marketing/offer.ts` + etapa «lista». Todos los valores salen de los DEFAULT.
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
CREATE FUNCTION saas_offer_change_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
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
```

### 2.2 M41 en `prisma/schema.prisma`

```prisma
// GA M41 (ga_planes_oferta, plan §5.9): la oferta VIGENTE de la cara pública. UNA fila (id 'default'; CHECK
// SaasOfferConfig_singleton_check). GLOBAL_READONLY. La escribe SOLO lib/saas-offer-internal.ts (canal service).
// CHECKs en la base (drift aceptado): pct 0..50, precio ≥ 0, fechas en orden, planes ⊆ los tres que se contratan.
model SaasOfferConfig {
  id                String    @id @default("default")
  annualDiscountPct Int       @default(10)
  sitePriceCents    Int       @default(14900000)
  annualPublic      Boolean   @default(false)
  launchEnabled     Boolean   @default(true)
  launchStartsOn    DateTime? @db.Date
  launchEndsOn      DateTime? @db.Date
  launchPlans       String[]  @default(["CONSULTORIO", "CLINICA"])
  updatedAt         DateTime  @default(now()) @updatedAt
  updatedById       String? // superadmin; sin FK (historia)
}

// GA M41: historial de la oferta con vigencia. SERVICE_ONLY. Solo inserción por trigger, salvo `appliedAt` NULL → valor
// (el cron marca que lo aplicó). `kind`: ANNUAL_DISCOUNT | SITE_PRICE | ANNUAL_PUBLIC | LAUNCH_OFFER | TRIAL_DAYS
// (TEXT + CHECK de forma por tipo, drift aceptado).
model SaasOfferChange {
  id                String    @id @default(cuid())
  kind              String
  plan              SaasPlan?
  annualDiscountPct Int?
  sitePriceCents    Int?
  annualPublic      Boolean?
  launchEnabled     Boolean?
  launchStartsOn    DateTime? @db.Date
  launchEndsOn      DateTime? @db.Date
  launchPlans       String[]
  trialDays         Int?
  previous          Json?
  effectiveFrom     DateTime
  appliedAt         DateTime?
  note              String?
  createdById       String? // superadmin; sin FK (historia)
  createdAt         DateTime  @default(now())

  config SaasPlanConfig? @relation(fields: [plan], references: [plan], onDelete: Restrict)

  @@index([kind, plan, effectiveFrom])
  @@index([appliedAt, effectiveFrom])
}
```

Y en `SaasPlanConfig`: `offerChanges SaasOfferChange[]`. Drift aceptado además de los CHECK: el `NOT NULL` de
`SaasOfferConfig.launchPlans` (Prisma no lo expresa en una lista; mismo caso que `Tenant.moduleGrants`).

**Ojo con `launchPlans` en `SaasOfferChange`.** Prisma no tiene lista opcional: `String[]` lee un `NULL` de la base como
`[]`. El escritor crea la fila con **SQL crudo** (`$executeRaw`) para dejar `NULL` en los tipos que no son
`LAUNCH_OFFER` (si no, el CHECK de forma rebota un `{}`), y el lector distingue por `kind`, nunca por `launchPlans`
vacío. Es contrato (C-OFE2) y lo cubre `[GA-OFE-MIG3]`.

### 2.3 M42 · `prisma/migrations/20261124120000_ga_sitio_niveles/migration.sql`

```sql
-- M42 · ga_sitio_niveles (GA · corrida 6 · W0 · sesión C6-MIG). Segunda de la corrida (M41 → M42) y ÚLTIMA del push
--   único con CF6: … M40 → M41 → M42. Plan «GA» §2 (decisión 4), §2b, §2c, §5.3 y §11 (D-GA-5, D-GA-17). ADR-056.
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
```

### 2.4 M42 en `prisma/schema.prisma`

```prisma
// GA M42 (ga_sitio_niveles, ADR-056): configuración del sitio del consultorio. 1:1 con Tenant y PEREZOSA (sin fila =
// valores por defecto, `siteConfigOf(row | null)`). RLS de tenant. Tabla propia y no columnas de Tenant: su `updatedAt`
// es el CAS del editor. `showcase*` = permiso propio de `/consultorios` (no es `Tenant.directoryListed`); los
// `showcaseHidden*` los escribe solo lib/platform-showcase.ts. CHECKs en la base (drift aceptado).
model TenantSite {
  tenantId                String    @id
  baseLayout              String    @default("SPLIT") // CENTERED | SPLIT
  template                String? // CALIDA | PRECISA | EDITORIAL; NULL = diseño clásico
  instagram               String?
  visitNote               String?
  showPractitioners       Boolean   @default(true)
  showBios                Boolean   @default(true)
  showServices            Boolean   @default(true)
  showServiceDescriptions Boolean   @default(true)
  showHours               Boolean   @default(true)
  showLocations           Boolean   @default(true)
  showCoverages           Boolean   @default(true)
  showVisitNote           Boolean   @default(true)
  showGallery             Boolean   @default(true)
  showPrices              Boolean   @default(false)
  requestedAt             DateTime?
  requestedPayment        String? // ONE_TIME | ANNUAL
  requestedTemplate       String?
  requestedByUserId       String? // sin FK (rastro)
  requestThreadId         String? // sin FK
  previewNonce            Int       @default(0)
  showcaseListed          Boolean   @default(false)
  showcaseListedAt        DateTime?
  showcaseListedByUserId  String? // sin FK (rastro)
  showcaseLabel           String?
  showcaseHiddenAt        DateTime?
  showcaseHiddenReason    String?
  showcaseHiddenById      String? // superadmin; sin FK (historia)
  createdAt               DateTime  @default(now())
  updatedAt               DateTime  @default(now()) @updatedAt

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Cascade)
}

// GA M42: quién le dio el Sitio a un consultorio y hasta cuándo. El NIVEL no se guarda: lo calcula lib/site-tier.ts.
// TENANT_READONLY (el consultorio lee; solo el canal service escribe). ÚNICO escritor: lib/site-grants-internal.ts.
// Único PARCIAL `TenantSiteGrant_live_key` (tenantId, source) WHERE revokedAt IS NULL: vive solo en la base, NO
// borrarlo si `migrate dev` lo propone. CHECKs en la base (drift aceptado).
model TenantSiteGrant {
  id              String    @id @default(cuid())
  tenantId        String
  source          String // LEGACY | PLATFORM | PURCHASE | ANNUAL_BONUS
  startsAt        DateTime  @default(now())
  endsAt          DateTime?
  endsReason      String?
  revokedAt       DateTime?
  revokedReason   String?
  revokedByUserId String? // sin FK (historia)
  amountCents     Int?
  note            String?
  grantedByUserId String? // sin FK; NULL = sistema
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @default(now()) @updatedAt

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Restrict)

  @@index([tenantId])
}

// GA M42: fotos del sitio (lateral de Base «Partida», portada y galería). Bucket privado practice-assets; las claves
// las arma el server y el CHECK `TenantSiteImage_keys_check` las ata a (tenantId, id). Único PARCIAL
// `TenantSiteImage_single_key` (tenantId, kind) WHERE kind IN ('BASE_SIDE','COVER'): solo en la base, NO borrarlo.
// Sin archivado: quitar una foto es un reemplazo de asset (borrado real con auditoría, como el logo).
model TenantSiteImage {
  id              String   @id // cuid que genera el server (es parte de la clave de Storage)
  tenantId        String
  kind            String // BASE_SIDE | COVER | GALLERY
  position        Int      @default(0)
  storageKey      String
  thumbKey        String
  width           Int
  height          Int
  thumbWidth      Int
  thumbHeight     Int
  sizeBytes       Int
  focusX          Int      @default(50) @db.SmallInt
  focusY          Int      @default(50) @db.SmallInt
  caption         String?
  createdByUserId String // sin FK (rastro)
  createdAt       DateTime @default(now())
  updatedAt       DateTime @default(now()) @updatedAt

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Cascade)

  @@index([tenantId, kind, position])
}
```

Además: en `Tenant`, las tres relaciones (`site TenantSite?`, `siteGrants TenantSiteGrant[]`, `siteImages
TenantSiteImage[]`; no cambian la tabla); `Location.arrivalNote String?` con su comentario («indicaciones para llegar,
≤ 200, una línea; CHECK `Location_arrivalNote_check` en la base»); `SupportThread.topic String?` («tema del ticket:
SITE_PRO | SITE_REQUEST; TEXT + CHECK, no enum, ver M42»); y sobre `Practitioner.bio` el comentario del CHECK nuevo
(«≤ 400; se publica en el Sitio del consultorio; la escribe cada profesional en Mi perfil»).

### 2.5 `scripts/guard-tenant-isolation.mjs`

| Tabla | Categoría | Cambio en el guard |
|---|---|---|
| `SaasOfferConfig` | `GLOBAL_READONLY` (`:64`) | se suma al set, con el comentario «M41: oferta vigente, sin datos de consultorios» |
| `SaasOfferChange` | `SERVICE_ONLY` (`:90`) | se suma al set |
| `TenantSiteGrant` | `TENANT_READONLY` (`:163`) | se suma al set |
| `TenantSite`, `TenantSiteImage` | por defecto (tenant, policy `ALL`) | nada: las detecta por `tenantId` |

`npm run guard:isolation` tiene que pasar al cierre de C6-MIG, y `tests/unit/guard-tenant-isolation.test.ts` sigue verde.
Si el reporte blando lista `lib/saas-offer-*.ts` o `lib/site-grants-internal.ts`, van a `SERVICE_FILES` (`:454`) con su
motivo (canal service a propósito).

### 2.6 Prechecks y postchecks (`scripts/lib/prod-precheck-core.ts`, sesión C6-PRE)

Mecánica igual a M36..M40: `PENDING_MIGRATIONS` (`:118-134`) suma `{ key: "M41", … }` y `{ key: "M42", … }` con el
sha256 del `migrate deploy` local; `pre.*` con `gate()` / `lastMigrationGate()` (`:4049`), `post.*` con `c.check`.
Todas las consultas son de solo lectura y **sin datos personales** (slugs e ids de consultorio; nunca nombres de
personas). Cada función se exporta para que el test de integración la corra con la migración deshecha en `ROLLBACK`.

| Chequeo | Tipo | Qué mira |
|---|---|---|
| `pre.M41.lastMigration` | FAIL | La última aplicada es M40 (o la anterior de las que van juntas en el push único) |
| `pre.M41.absent` | FAIL | No existen `SaasOfferConfig`, `SaasOfferChange`, `saas_offer_change_guard()` ni sus dos triggers |
| `pre.M41.planConfig` | FAIL | `SaasPlanConfig` tiene sus 4 filas y `SaasPlanConfig_pkey` sobre `plan` (destino de la FK) |
| `pre.M41.trialDays` | INFO | `plan`, `trialDays`, `isPublic` de las 4 filas (lo que Martin va a ver y cambiar después del deploy) |
| `post.M41.objects` | FAIL | 2 tablas con sus columnas y tipos exactos; cada CHECK por nombre **y definición**; los 2 índices; la FK; la función y los 2 triggers (`pg_trigger`: `BEFORE UPDATE OR DELETE` por fila y `BEFORE TRUNCATE` por sentencia) |
| `post.M41.rls` | FAIL | `relrowsecurity` y `relforcerowsecurity` en las dos; `SaasOfferConfig`: exactamente 1 policy, `SELECT`, `USING (true)`; `SaasOfferChange`: 0 policies |
| `post.M41.seed` | FAIL / INFO | FAIL si `count(*) ≠ 1` o el id no es `'default'`. INFO con los valores (recién migrado: 10 · 14900000 · `annualPublic` false · oferta prendida · `{CONSULTORIO,CLINICA}` · sin fechas). Después del deploy los valores pueden haber cambiado: no es FAIL |
| `pre.M42.lastMigration` | FAIL | La última aplicada es M41 (o la anterior de las que van juntas) |
| `pre.M42.absent` | FAIL | No existen las 3 tablas, `Location.arrivalNote`, `SupportThread.topic`, ni los CHECK `Practitioner_bio_check`, `Location_arrivalNote_check`, `SupportThread_topic_check` (por nombre, en cualquier tabla) |
| `pre.M42.targets` | FAIL | `Tenant_pkey`; `Tenant.siteEnabled` boolean y `siteEnabledAt` timestamp(3); `Practitioner.bio` text; `Location` y `SupportThread` existen; `app_current_tenant_id()` existe |
| `pre.M42.bioShape` | FAIL | `SELECT count(*) FROM "Practitioner" WHERE "bio" IS NOT NULL AND (char_length("bio") NOT BETWEEN 1 AND 400 OR "bio" !~ '\S')` = 0. Si da > 0: lista `tenantId` + `id` (sin el texto) y se corrige antes; M42 no hace UPDATE |
| `pre.M42.legacySites` | INFO | Slugs que reciben `LEGACY` (`siteEnabledAt IS NOT NULL OR siteEnabled`), cuáles están apagados hoy y cuáles tienen `siteEnabled` sin fecha. Es la lista de «a quién le queda el Sitio sin costo» para que Martin la vea antes de aplicar |
| `pre.M42.storage` | PASS / WARN | `storage.buckets`: `practice-assets` existe, es privado, admite `image/jpeg` y su límite es ≥ 1 MB. WARN (no FAIL) si el esquema `storage` no es legible con el rol del precheck |
| `pre.M42.activity` | WARN | Transacciones abiertas hace más de 30 s sobre `Tenant`, `Practitioner`, `Location` o `SupportThread` (candidatas a 55P03). Además, las cuatro se suman a la lista de `pre.activity.longTx` |
| `pre.SIT.reservedSlugs` | FAIL | Ningún consultorio ni alias con slug `v` (la ruta de vista previa). Lista literal `SIT_NEW_RESERVED_SLUGS = ["v"]`, molde `WEB_NEW_RESERVED_SLUGS` (`:761`); **corre siempre**, no depende de M42. `tests/unit/ga-web0a-precheck.test.ts` (o su par nuevo) exige que esté dentro de `RESERVED_SLUGS` |
| `post.M42.objects` | FAIL | 3 tablas con columnas y tipos exactos; `Location.arrivalNote` y `SupportThread.topic` (text, NULL, sin DEFAULT); cada CHECK por nombre y definición; los 4 índices, con los 2 parciales únicos **con su `WHERE` exacto** (`pg_get_indexdef`); las 3 FK con su `ON DELETE` (CASCADE, RESTRICT, CASCADE) |
| `post.M42.rls` | FAIL | ENABLE + FORCE en las 3; `TenantSite` y `TenantSiteImage`: 1 policy `ALL` sobre `app_current_tenant_id()` con `WITH CHECK`; `TenantSiteGrant`: 1 policy `SELECT` y ninguna de escritura |
| `post.M42.legacy` | FAIL | Todo consultorio con (`siteEnabledAt` ≤ `finished_at` de M42 en `_prisma_migrations`, o `siteEnabled` sin fecha) tiene su fila `sitegrant_legacy_<id>` con `source = 'LEGACY'`, sin `endsAt` ni `revokedAt`. Y ninguna fila `LEGACY` de más |
| `post.M42.legacyGap` | INFO | Consultorios con `siteEnabledAt` **posterior** a M42 y sin ningún otorgamiento: slug + fecha. **Solo sirve en el `--post` que se corre justo después del deploy del código**: lo que aparezca ahí publicó con el código viejo en la ventana migración → deploy y se le otorga `LEGACY` desde Plataforma. Más adelante es ruido (un consultorio nuevo que publica su Base también aparece), y el detalle lo dice |
| `post.M42.rows` | INFO | Filas en `TenantSite` y `TenantSiteImage` (recién migrado: 0 y 0) y `SupportThread` con `topic` (0) |

### 2.7 Orden para prod (push único con CF6)

**Hay dos migraciones nuevas en esta corrida: M41 `ga_planes_oferta` y M42 `ga_sitio_niveles`.** Van en el mismo
`db:prod:deploy` que M36 → M40, en ese orden (timestamp), y **antes** del deploy del código.

| Paso | Qué | Cuándo |
|---|---|---|
| 1 | `npm run db:prod:precheck -- --pre`: todos los `pre.M36..M42.*`, `pre.WEB.*` y `pre.SIT.reservedSlugs` en PASS. Leer `pre.M42.legacySites` (a quién le queda el Sitio) y `pre.M41.trialDays` | Antes de todo |
| 2 | `npm run db:prod:backup` | Antes de migrar |
| 3 | `npm run db:prod:deploy` → aplica M36 → M37 → M38 → M39 → M40 → **M41 → M42** | Con poca actividad; sin importaciones abiertas (`pre.M40.activity`) |
| 4 | `npm run db:prod:precheck -- --post`: `post.M36..M42.*` en PASS | Antes del push |
| 5 | Push de `develop` + esta rama (lo hace Martin) → deploy de Vercel | Después del `--post` |
| 6 | `--post` otra vez: mirar `post.M42.legacyGap`. Si lista algo, Plataforma › consultorio › «Sitio web» → Otorgar «Ya lo tenía» | Apenas termina el deploy |
| 7 | Plataforma › Precios: revisar que la oferta muestre 10 %, $ 149.000 y la etapa apagada. **Días de prueba:** poner 14 en Consultorio y Clínica (decisión 3 de GA; D-OFE-6) | Después del deploy |
| 8 | **No prender** «Mostrar pago anual y oferta en el sitio» hasta poder cobrar el año (a mano con transferencia, o con BIL): C-OFE4 | Decisión de Martin |

Los comandos de los pasos 1 a 6 los corre **Martin**: el agente no ejecuta nada contra producción. Sin staging hasta ENT-1 (AGENTS: precheck → backup → deploy). Ninguna variable de entorno nueva. Ninguna tarea de consola
en Supabase (el bucket ya existe, `.docs/EXTERNAL-CONFIG.md` §0.11).

### 2.8 Convivencia con el código viejo (expand/contract)

- El cliente de Prisma desplegado no conoce ninguna tabla ni columna nueva: no las lee ni las escribe. `SupportThread`
  y `Location` siguen funcionando igual (columnas NULL sin DEFAULT).
- Nadie escribe `Practitioner.bio` hoy (C6-H6): el CHECK nuevo no puede rebotar un guardado del código viejo.
- La sede vieja sigue sirviendo el diseño actual a quien tenga `siteEnabled`: M42 no cambia qué se publica.
- Volver atrás el código con M41 y M42 aplicadas no rompe nada: sin enums nuevos, sin NOT NULL sobre tablas existentes.
  Las páginas vuelven a leer `OFFER_DEFAULTS`.
- El cache de la sede sube a `clinic-site:snapshot:v4`: el código viejo sigue leyendo su `v3` y no mezcla formas.

---

## 3. OFE — diseño funcional

### 3.1 Módulos

| Archivo | Qué es | Reglas |
|---|---|---|
| `lib/marketing/offer.ts` (existe) | Tipos `MarketingOffer` / `PricingStage`, las cuentas del anual y `OFFER_DEFAULTS` | Sigue **puro**. `OFFER_DEFAULTS` y `PRICING_STAGE` pasan a ser **solo el respaldo** cuando la base no responde. Suma `FALLBACK_PUBLIC_OFFER = { offer: OFFER_DEFAULTS, stage: "lista" }` |
| `lib/saas-offer-types.ts` (nuevo) | `OfferChangeKind`, `OfferConfigRow`, `OfferChangeInput` (unión por tipo), `OfferHistoryRow`, `PublicOffer = { offer: MarketingOffer; stage: PricingStage }` | Solo tipos |
| `lib/saas-offer-logic.ts` (nuevo) | `publicOfferOf(row)`, `dbDateKey(d)`, `sameOfferValue`, `offerPreviewRows(plans, pct)`, `uniformTrialDays(plans)`, `launchBoundaryToday(row, today)` | Puro y client-safe (lo importan el editor de Plataforma y los tests) |
| `lib/saas-offer-internal.ts` (nuevo) | **Escritor único** de `SaasOfferConfig`, `SaasOfferChange` y `SaasPlanConfig.trialDays`; `runOfferChanges(now)` para el cron | `import "server-only"`; canal service |
| `lib/saas-offer-public.ts` (nuevo) | `getPublicOffer()`: lector cacheado para la cara pública y la app | `import "server-only"`; **nunca tira** |
| `lib/platform-offer.ts` + `-schemas.ts` (nuevos) | Actions de Plataforma: `getOfferSettings`, `updateOffer`, `listOfferHistory` | `"use server"` solo con async; `requirePlatformAdmin` en cada export |
| `components/plataforma/billing/offer-editor.tsx` + `offer-logic.ts` (nuevos) | La sección «Pago anual y oferta» de Plataforma › Precios | `usePlatformAction` + `useConfirm` + Drawer con dirty-guard, molde `price-editor.tsx` |

### 3.2 Lectura (`getPublicOffer`)

- `prismaService.saasOfferConfig.findUnique({ where: { id: "default" } })` dentro de `unstable_cache` con la clave
  `["saas-offer:public:v1"]`, **tag `SAAS_PLANS_TAG`** (el mismo del catálogo: una sola invalidación refresca precios y
  oferta) y `revalidate: ttl.long`.
- **Nunca tira** (molde `getPublicPlanCatalog`, `lib/saas-plans-public.ts:222-229`): base caída, fila ausente o fila que
  no valida → `FALLBACK_PUBLIC_OFFER` + `reportError("saas_offer.public_failed")`. El respaldo es **siempre «lista»**: ante
  la duda no se publica un precio anual.
- `publicOfferOf(row)`: `stage = row.annualPublic ? "anual" : "lista"`; `launch.startsOn` / `endsOn` = `dbDateKey(…)`;
  `launch.plans` filtrado contra `SAAS_PLANS` (un texto desconocido se descarta) y sin repetidos.
- **`dbDateKey`**: una columna `DATE` llega de Prisma como medianoche **UTC**. Se lee con `getUTCFullYear/Month/Date`,
  nunca con `toARDateKey` (que la correría un día para atrás). Es la excepción documentada de AGENTS §4 para fechas sin
  hora (como `dateOfBirth`); para escribir, `new Date(Date.UTC(y, m - 1, d))`. Lo fija `[GA-OFE-K4]` con `TZ=UTC` y con
  `TZ=America/Argentina/Buenos_Aires`.
- La página decide con `today = toARDateKey(new Date())`, como hoy (`precios-content.tsx:50`).

### 3.3 Escritura (`lib/saas-offer-internal.ts`)

`scheduleOfferChangeInTx(tx, { input, effectiveFrom, note, actorId, now })`:

1. `SELECT "id" FROM "SaasOfferConfig" WHERE "id" = 'default' FOR UPDATE` (serializa todos los cambios de la oferta).
   Para `TRIAL_DAYS`, además `SELECT "plan" FROM "SaasPlanConfig" WHERE "plan" = $1 FOR UPDATE` (el mismo lock que toma
   el escritor de precios, `lib/saas-billing-internal.ts:994-996`: un cambio de precio y uno de días no se pisan).
2. Lee lo vigente de ese tipo → `previous` (JSON con las mismas claves).
3. Inserta la fila con **SQL crudo** (C-OFE2), con `appliedAt = now` si `effectiveFrom <= now`.
4. Si aplica ya: escribe `SaasOfferConfig` (o `SaasPlanConfig.trialDays`) con `updatedById`, y marca aplicados los
   pendientes **del mismo tipo (y plan)** con `effectiveFrom <= now` (quedaron pisados por este, que es más nuevo; es la
   regla PL-Z a1#4 de los precios).
5. Devuelve `{ changeId, appliedNow, previous }`. El caller audita en la misma tx y revalida **después** del commit.

`applyOfferChangeInTx(tx, changeId, now)` (cron): mismos locks; no aplica si ya está aplicado o si existe uno del mismo
tipo (y plan) ya aplicado, creado después y con vigencia igual o posterior (lo marca aplicado sin tocar el valor).
Idempotente.

`runOfferChanges(now)` (etapa nueva del cron diario): aplica hasta 50 pendientes vencidos, en orden de `effectiveFrom` y
`createdAt`; revalida `SAAS_PLANS_TAG` si aplicó alguno **o** si hoy (día de Argentina) es `launchStartsOn` o el día
siguiente a `launchEndsOn` (así el borde de la oferta no espera a la hora de ISR). Fuera de un request, el
`revalidateTag` va en `try` y el TTL cubre (molde `:1604-1611`).

No hay «cancelar un cambio programado»: se programa otro que rija ya (igual que los precios; D-OFE-9).

### 3.4 Actions de Plataforma (`lib/platform-offer.ts`)

| Action | Clave | Qué hace |
|---|---|---|
| `getOfferSettings()` | `billing.read` | Lo vigente + el próximo cambio pendiente de cada tipo + `trialDays` por plan + los precios de lista (para la vista previa) |
| `updateOffer(raw)` | `billing.price` (riesgo alto: pide el paso extra como `updatePlanPrice`) | zod por tipo (`.strict()`, unión discriminada por `kind`) + `effectiveFrom` (día AR, `isDateKey`) + `note` (≤ 500). «Sin cambios» → `{ ok: false, error: "No cambiaste nada." }` sin escribir. Tx por `prismaService.$transaction`: `scheduleOfferChangeInTx` + `auditPlatformGlobalInTx` (`platform.offer.change`, entidad `SaasOfferChange`, payload: tipo, valor nuevo, anterior, `effectiveFrom`, `appliedNow`). Después del commit: si aplicó, `revalidateTag(SAAS_PLANS_TAG)`, `revalidatePath("/")` y `revalidatePath("/precios")`; siempre `revalidatePath("/plataforma/precios")` |
| `listOfferHistory()` | `billing.read` | Los últimos 100, el más nuevo primero, con el mail de quien lo hizo (molde `listPriceHistory`, `lib/platform-billing.ts:510-533`) |

Validaciones (zod, espejo de los CHECK): porcentaje entero 0..50; precio del Sitio con `parseARS` → centavos enteros
> 0 y ≤ $ 20.000.000; planes de la oferta ⊆ {Individual, Consultorio, Clínica}, sin repetir, y al menos uno si está
prendida; `launchEndsOn >= launchStartsOn`; días de prueba entero 0..90 y plan ≠ Libre (Libre no tiene alta propia).

### 3.5 UI — Plataforma › Precios

Debajo del editor de precios de lista, una sección nueva **«Pago anual y oferta»** con cinco renglones, cada uno con su
valor vigente, el próximo cambio programado (si hay) y «Cambiar» → Drawer con dirty-guard, «Rige desde» y «Nota»:

| Renglón | Vigente (ejemplo) | Drawer |
|---|---|---|
| **Mostrar pago anual y oferta en el sitio** | «Apagado · el sitio muestra los precios por mes» | Interruptor. Aviso fijo: «Con esto prendido, la página de precios y la home muestran el precio pagando el año, el interruptor “Pagar mensual”, la oferta lanzamiento y los niveles del Sitio con su precio. El pago del año todavía no se cobra solo: lo cobrás a mano (transferencia y pago manual en Facturación) y le otorgás el Sitio desde el consultorio.» |
| **Descuento por pagar el año** | «10 %» | Número entero (0 a 50). **Vista previa** debajo: una fila por plan con «Por mes», «Se cobra por año», «Equivale por mes» y «Ahorro», calculada con las funciones de `lib/marketing/offer.ts` sobre los precios de lista vigentes |
| **Oferta lanzamiento** | «Prendida · Consultorio y Clínica · sin fecha de fin» | Interruptor, «Desde» y «Hasta» (opcionales, `<input type="date">`), y los planes con casilla. Ayuda: «Pagando el año al empezar en estos planes, el Sitio va bonificado. Sin fechas rige mientras esté prendida.» |
| **Precio del Sitio** | «$ 149.000 por única vez» | `MoneyInput` |
| **Días de prueba** | «Individual 14 · Consultorio 0 · Clínica 0» | Un renglón por plan con su «Cambiar». Ayuda: «Vale para las altas nuevas desde el sitio. No cambia las pruebas que ya están corriendo. En el alta que hacés vos desde Consultorios, los días se eligen en ese formulario.» |

Y la lista **«Historial de la oferta»** (qué cambió, de cuánto a cuánto, desde cuándo rige, si ya se aplicó, quién y la
nota). El `PageHeader` de la página suma una línea: «El descuento anual, la oferta, el precio del Sitio y los días de
prueba también se cambian acá.» Todo botón con `busy` (A4); el ratchet `ga-load-ratchets` no sube.

### 3.6 Cara pública

- `app/page.tsx` y `app/(marketing)/precios/precios-content.tsx` llaman `getPublicOffer()` (en paralelo con el catálogo)
  y pasan **`offer` y `stage` explícitos** a `HomeContent`, `PricingSection`, `buildPricing`, `buildCompare` y
  `pricingFaqItems`. Los defaults de parámetro (`stage = PRICING_STAGE`) quedan solo para los tests; `[GA-OFE-WEB3]` lee
  el fuente de las dos páginas y exige que pasen `stage`.
- Los días de prueba vuelven al copy **solo si son iguales y mayores que 0 en todos los planes que se contratan**
  (`uniformTrialDays(plans)`); si no, `null` y la página no los nombra (como hoy, `app/page.tsx:67`).
- El JSON-LD de precios sigue saliendo de los precios de lista: no publica el equivalente anual.
- Nada de esto agrega JS: es dato de servidor en páginas ISR.

### 3.7 En la app

Configuración › «Sitio web» lee `getPublicOffer()` para «Mejorá tu sitio»: el precio del Sitio con `formatARS`, y la
línea de la bonificación solo si `stage === "anual"` y `siteBonusApplies(offer, plan, today)`. «Plan y uso» no cambia en
esta corrida (el anual en la app es de BIL).

---

## 4. SIT — diseño funcional

### 4.1 Nivel efectivo (C-SIT1, enmendado por §2c)

`lib/site-tier.ts`, puro:

```ts
type SiteGrantRow = { source: "LEGACY" | "PLATFORM" | "PURCHASE" | "ANNUAL_BONUS"; startsAt: Date; endsAt: Date | null; revokedAt: Date | null };
type SiteTierCtx = { saasPlan: SaasPlan; subscriptionCurrent: boolean }; // subscriptionCurrent = publicSurfacesOpenFor(tenant, now)

const grantLive = (g, now) => g.revokedAt === null && g.startsAt <= now && (g.endsAt === null || now < g.endsAt);
const grantCounts = (g, now, ctx) =>
  grantLive(g, now) && (g.source !== "ANNUAL_BONUS" || (ctx.subscriptionCurrent && ctx.saasPlan !== "INDIVIDUAL"));
export const siteTierFor = (grants, now, ctx) => (grants.some((g) => grantCounts(g, now, ctx)) ? "SITIO" : "BASE");
```

Qué resuelve cada regla de §2c, sin cron ni paso manual:

| Situación del consultorio | Con `LEGACY`, `PURCHASE` o `PLATFORM` vivo | Solo con `ANNUAL_BONUS` |
|---|---|---|
| Suscripción al día | Sitio | Sitio |
| En los días de gracia (cargo vencido, ≤ 10 días) | Sitio | Sitio (la banda dice hasta cuándo) |
| **Solo lectura por falta de pago** | **Sitio** («no pasa a error ni a Base») | Base |
| Baja efectiva (`CANCELLED`) | Sitio (ver pregunta Q-1) | Base |
| Pasó de anual a mensual | Sitio | **Sitio** («no cae al pasar a mensual») |
| Bajó a Individual | Sitio | Base |
| Paga lo vencido / vuelve a Consultorio o Clínica | — | **Sitio otra vez, tal como estaba** |
| Suspendido o dado de baja por Plataforma | 404 | 404 |

`subscriptionCurrent` usa el **modo efectivo** (`publicSurfacesOpenFor`): mientras `TENANT_ACCESS_ENFORCEMENT` no corte
el acceso, tampoco corta la bonificación («se cae el mismo día que el acceso», `bil-0-planes/NOTAS.md`).

`siteTierStatus(grants, now, ctx, sub)` devuelve lo que pinta la UI: `tier`, `source` vigente (prioridad `PURCHASE` >
`LEGACY` > `PLATFORM` > `ANNUAL_BONUS`), `paused` (`null` | `"unpaid"` | `"cancelled"` | `"plan"`: hay bonificación viva
pero hoy no cuenta), `keepsUntil` (día AR hasta el que sigue: `endsAt` de una cortesía; fin de la gracia; `cancelEffectiveOn`;
`pendingPlanEffectiveOn` si el plan programado es Individual) y `hadSite` (hubo algún otorgamiento, vivo o no). Las
fechas de la suscripción salen de `SaasSubscription` (TENANT_READONLY, ya legible).

### 4.2 Publicación y solo lectura (C-SIT13)

La sede se publica si `siteEnabled` ∧ slug con forma válida y no reservado ∧ el consultorio **no** está suspendido ni
dado de baja (`tenantAccessFor(t, now).mode ∉ {"suspended","closed"}`, con el modo **real**, sin pasar por
`effectiveMode`). Reemplaza al `publicSurfacesOpenFor` de `lib/clinic-site-internal.ts:84`.

En solo lectura con `enforce`, el turnero está cerrado (`isPublicTurneroOpen` no cambia): `online.bookingOpen = false`,
no hay «Sacar turno» y las secciones que salen del turnero (profesionales, servicios, horarios) no se pintan, igual que
hoy con el turnero apagado. El resto del Sitio (estilo, portada, galería, textos, sedes, coberturas, contacto) sigue.
Con `banner` (el valor de hoy en prod) nada de esto se nota: el turnero sigue abierto. Ver Q-2.

### 4.3 DTO público

Vale SIT-D §1.4 entero, con `tier` calculado por §4.1. Campos nuevos de `clinicSiteSchema` (sigue `.strict()`): `tier`,
`baseLayout`, `template` (`"clasica" | "calida" | "precisa" | "editorial"`), `instagram`, `visitNote`,
`locations[].arrivalNote`, `practitioners[].bio`, `services[].description` (extracto ≤ 200) e
`images.{baseSide, cover, gallery[]}`. Nada de `showcase*`, de otorgamientos ni del pedido viaja en este DTO.

**Lo que el nivel o un interruptor no muestran no viaja** (C-SIT3): en Base el DTO no trae profesionales, coberturas,
descripción, galería, portada, Instagram ni «Antes de venir» (sí `online.bookingOpen`, calculado antes del recorte; y en
«Centrada», la dirección de la sede principal y el WhatsApp del consultorio).

### 4.4 Cache

| Entrada | Clave | Tags | Contenido |
|---|---|---|---|
| Índice de sedes | `clinic-site:snapshot:v4` | `global:directory` + `global:sites`, 600 s | Lo de hoy + nivel, variante, estilo, Instagram, «Antes de venir», indicaciones por sede e imágenes únicas |
| Detalle del Sitio | `clinic-site:rich:v1` + slug | los mismos | Presentaciones, extractos de servicios y galería. **Solo** para un slug que ya está en el índice con nivel Sitio |
| Lookup de fotos | `clinic-site:photos:v1` + slug | los mismos | Claves de Storage que el nivel vigente puede servir (no van en el DTO) |
| Consultorios | `clinic-showcase:v1` | los mismos | La lista de `/consultorios` (§4.10) |

Costo del índice: **+3 sentencias** para todas las sedes (`TenantSite`, `TenantSiteGrant`, `TenantSiteImage` de tipo
único), con `tenantId IN (…)` a mano, más `saasPlan` y `arrivalNote` en `select` que ya existen. Ratchets de tamaño:
índice < 1 MB con 200 sedes; detalle < 32 kB; lista de consultorios < 100 kB con 500 filas.

Transiciones por tiempo (fin de la gracia, `endsAt`): no corre nada; el próximo armado (≤ 10 min) calcula el nivel
nuevo. La primera visita después puede recibir todavía el HTML anterior (ISR) y la siguiente ya ve el cambio. El cron
diario suma una etapa `site_tier` que revalida `CLINIC_SITES_TAG` (barato y deja el día siguiente siempre limpio).

### 4.5 Render

Vale SIT-D §4 (árbol de componentes, JS, imágenes, fuentes y CSS, SEO y OG), con estas precisiones:

- `components/sede/site-view.tsx` elige el diseño **en el server**: Base «Centrada» / «Partida»; Sitio «clásica»
  (el `sede-page.tsx` de hoy, congelado), «Cálida», «Precisa», «Editorial».
- **Base «Centrada»** suma la línea de dirección (decisión del 20-nov). **Base «Partida»** admite la **imagen propia**
  en el lateral izquierdo (`BASE_SIDE`, 1:1, mínimo 1200 × 1200); el nombre y el logo van encima de la imagen con un velo
  del color profundo de la paleta; logo PNG sin recuadro, logo JPG dentro de un recuadro blanco y el editor lo avisa.
- Sitio: los tres estilos consumen los mismos datos; «Precisa» no usa fotos; «Antes de venir» solo lo pinta «Cálida».
- 0 JS nuevo en Base y en el clásico; una sola isla en el Sitio (`sitio-live`, ≤ 1 kB gz).
- Prototipos de referencia para la comparación en Chrome real: `brand-kit/prototipos/sit-0-sitio/base.html`
  (`?v=1`, `?v=2&info=1`), `sitio-a.html`, `sitio-b.html`, `sitio-c.html`, cada uno con `?c=salvatierra&bare=1` para
  el consultorio de pocos datos.

### 4.6 Imágenes

Vale SIT-D §1.3 y §4.4 (bucket `practice-assets`, dos variantes JPEG, recorte en el navegador, validación del server en
siete pasos, ruta `app/(sede)/[slug]/foto/[file]/route.ts` con cache de un día sin `immutable`). La ruta de fotos usa el
gate de §4.2 y el lookup del nivel vigente: una foto del Sitio de un consultorio que hoy está en Base da 404.

### 4.7 Demos y vista previa con link privado

Vale SIT-D §5: ruta `app/(sede)/v/[token]/[[...vista]]/page.tsx`, token firmado sin tabla
(`lib/site-preview-token.ts`, etiqueta `kinesoft:site-preview:v1`), `noindex`, `no-referrer`, `private, no-store`,
`X-Frame-Options: SAMEORIGIN` solo en `/v/:path*`, y la barra para saltar entre **Base «Centrada»**, **Base «Partida»**,
**Cálida**, **Precisa** y **Editorial** (son cinco, no cuatro: Base tiene dos variantes). Modos: `demo` (consultorios
ficticios, 30 días, lo genera Plataforma), `tenant` (datos guardados de un consultorio, 14 días, lo generan el Titular y
Plataforma) y `tenant` corto (2 horas, para el `<iframe>` del editor). Corrección sobre SIT-D: `v` **sí** hay que
reservarlo (C6-H2).

### 4.8 Editor en Configuración › «Sitio web»

Vale SIT-D §6 (estados Base / Pedido enviado / Ya lo tenés / Caído, acciones, vista previa en `<iframe>`, reglas de UX y
copy), con estos agregados:

- **Variante de Base** (selector de miniaturas «Centrada» / «Partida») y, en «Partida», la **imagen lateral** con su
  recorte cuadrado y el aviso del logo. Está en todos los estados: Base es de todos.
- **Tarjeta «Página de consultorios»** (§4.10), al final del panel, en todos los estados.
- El precio del Sitio y la línea de la oferta salen de `getPublicOffer()` (§3.7), no de una constante (D-SIT-23 queda
  resuelta por OFE).
- Las bandas de §3.4 de SIT-D se pintan con `siteTierStatus` (§4.1): `paused` y `keepsUntil` reemplazan a `endsAt` /
  `endsReason` como fuente de «hasta cuándo sigue» y de «volvió al Base».
- **SET (corrida 7)** va a reordenar Configuración: SIT deja el contacto donde está y no mueve pestañas.

### 4.9 Habilitación y Plataforma

Vale SIT-D §7.1 y §7.2: `lib/site-grants-internal.ts` es el único que escribe `TenantSiteGrant` (`grantSiteInTx`,
`endSiteGrantInTx`, `restoreSiteGrantInTx`, `revokeSiteGrantInTx`); la tarjeta «Sitio web» del detalle del consultorio
en Plataforma otorga (cortesía, compra registrada a mano con monto, o bonificación), pone o quita fecha de fin y revoca
con motivo; «Pedir el Sitio» abre un ticket y no cobra.

Cambios por §4.1: Martin **ya no tiene que poner la fecha de fin** de una bonificación cuando el consultorio cancela, no
paga o baja a Individual: cae y vuelve sola. La tarjeta muestra el estado calculado («Bonificado · hoy no cuenta: el
consultorio está en Individual») y la lista «para revisar» pasa a ser: bonificaciones que hoy no cuentan, y cortesías
que vencen en 30 días. Para BIL (M43) el contrato se achica: otorgar `PURCHASE` al acreditar la compra, otorgar
`ANNUAL_BONUS` al acreditar el año con la oferta vigente, y revocar en un reintegro (C-SIT10).

### 4.10 `/consultorios` (C-SIT17)

- **Permiso propio:** `TenantSite.showcaseListed` (+ `showcaseListedAt`, `showcaseListedByUserId`), apagado por
  defecto. No es `Tenant.directoryListed` ni depende de `DIRECTORY_MODE`. Lo prende el Titular (o quien tenga
  `tenant.sensitive`) desde «Sitio web» con una confirmación; **soporte nunca**. Moderación: Plataforma puede ocultar
  con motivo (`showcaseHidden*`, clave `directory.moderate`), y el consultorio ve el motivo.
- **Quién aparece:** prendido ∧ no oculto ∧ consultorio no suspendido ni dado de baja ∧ slug válido y no reservado ∧
  tiene **al menos un acceso**: sitio publicado (`/<slug>`) o turnero abierto (`/c/<slug>/booking`).
- **Qué se publica** (DTO cerrado `.strict()`): nombre, logo o iniciales, qué atiende (`showcaseLabel`, o el tipo de
  consultorio si está vacío: «Kinesiología y osteopatía» / «Clínica general»), ciudad y provincia de la sede principal
  activa, y los dos links. **Sin** emails, teléfonos, precios ni nombres de profesionales.
- **Página:** `app/(marketing)/consultorios/page.tsx`, ISR 600 s, `force-static`, dentro del `MarketingShell`. Diseño:
  el prototipo aprobado (`brand-kit/prototipos/lab-4-sistema/landing-paginas.html`, vista `/consultorios`): hero claro
  con el patrón Retícula, buscador y filtro por tipo, filas con «Sacar turno» y «Ver sitio», el estado «No encontramos
  ese consultorio…» y el cierre «¿Sos profesional? Tu consultorio también puede estar acá».
- **JS:** una isla de filtro ≤ 0,5 kB gz sobre lo ya renderizado. Sin JS se ve la lista completa y el buscador no
  aparece (`<noscript>` no hace falta: la isla lo muestra al montar).
- **Vacía:** con cero consultorios listados no se pinta la lista ni el buscador; queda el hero con otro texto
  («Estamos sumando los primeros consultorios.») y el cierre.
- **Navegación:** sale de `NAV_PENDING_PATHS` y aparece sola en el encabezado y en el pie. **Indexación:** el registro
  la deja en `NOINDEX_UNTIL_BLOCK` hasta que Martin la prenda (Q-4); el cambio es de una línea en
  `lib/marketing/routes.ts`.
- Copy del permiso (tarjeta en «Sitio web»): «**Aparecer en la página de consultorios.** Tu consultorio se muestra en
  consultorios con su nombre, su logo, la ciudad y los accesos a tu sitio y a tu turnero. No mostramos teléfonos, mails
  ni nombres de profesionales. Lo apagás cuando quieras.» Campo opcional «Qué atienden» (hasta 60 caracteres).

### 4.11 Tema del ticket (C-SIT18)

- `SupportThread.topic`: `SITE_PRO` | `SITE_REQUEST` | NULL. El **origen no cambia**: `/contacto?motivo=sitio-pro`
  sigue entrando como `PRICING` (hilo LEAD) y ahora lleva `topic = 'SITE_PRO'`; «Pedir el Sitio» entra como
  `PLAN_CHANGE` (hilo TENANT) con `topic = 'SITE_REQUEST'`.
- `lib/support-ticket-sources.ts` suma `TICKET_TOPICS`, `TICKET_TOPIC_LABEL` («Sitio PRO», «Pedido del Sitio») y
  `ticketTopicFromMotivo(raw)`. Sigue puro y sin imports. `TICKET_MOTIVO_ALIAS` no cambia y `[GA-GA4-MNT6]` sigue verde.
- Plataforma › Tickets muestra el tema como segunda etiqueta y suma el filtro «Tema».
- El CHECK `SupportThread_source_check`, el enum y `tests/unit/pv-k-tickets.test.ts` (que compara las tres listas) **no
  se tocan**.

### 4.12 Sitio PRO

Sin producto (SIT-D §7.4): «Consultanos» lleva a `/contacto?motivo=sitio-pro`. ADR-056 documenta dominio propio, tema
dedicado y las direcciones A y C de la landing como bases.

---

## 5. Contratos (se copian literal en los briefs)

### 5.1 OFE

- **C-OFE1 — Fuente única.** La oferta vigente es la fila `'default'` de `SaasOfferConfig`. `OFFER_DEFAULTS` y
  `PRICING_STAGE` son solo el respaldo de cuando la base no responde. `app/page.tsx` y
  `app/(marketing)/precios/precios-content.tsx` pasan `offer` y `stage` de `getPublicOffer()`, siempre explícitos.
- **C-OFE2 — Escritor único.** `lib/saas-offer-internal.ts` es el único módulo que escribe `SaasOfferConfig`,
  `SaasOfferChange` y `SaasPlanConfig.trialDays`. Inserta el historial con SQL crudo y deja en `NULL` toda columna que
  no es del tipo de la fila (también `launchPlans`). El lector distingue por `kind`.
- **C-OFE3 — Historial y vigencia.** Todo cambio deja una fila, que no se edita ni se borra. `effectiveFrom <= ahora` se
  aplica en la misma transacción; una fecha futura la aplica el cron diario, una sola vez. Un cambio aplicado pisa a los
  pendientes ya vencidos de su mismo tipo (y plan), y a ningún otro.
- **C-OFE4 — Etapa.** `annualPublic = false` ⇒ etapa «lista»: precios por mes, sin interruptor «Pagar mensual», sin
  descuento, sin oferta y sin precio del Sitio; es **el mismo render que hoy**. `true` ⇒ etapa «anual». M41 la siembra
  en `false`. El respaldo es siempre «lista».
- **C-OFE5 — El lector no tira.** `getPublicOffer()` devuelve `FALLBACK_PUBLIC_OFFER` ante cualquier error y lo reporta.
  Cache con el tag `saas-plans` y clave propia.
- **C-OFE6 — Invalidación después del commit.** `revalidateTag(SAAS_PLANS_TAG)`, `revalidatePath("/")` y
  `revalidatePath("/precios")` solo si el cambio se aplicó, y nunca dentro de la transacción.
- **C-OFE7 — Permisos y auditoría.** `requirePlatformAdmin("billing.read")` en cada lectura y
  `requirePlatformAdmin("billing.price")` en la escritura. Auditoría global `platform.offer.change` en la misma
  transacción.
- **C-OFE8 — Plata y porcentaje.** Centavos `Int`; entrada con `parseARS`, salida con `formatARS`; porcentaje entero de
  0 a 50. Ninguna cuenta pasa por coma flotante.
- **C-OFE9 — Fechas de la oferta.** Días de Argentina, inclusive en las dos puntas. Una columna `DATE` se lee con los
  getters UTC (`dbDateKey`) y se compara como texto `YYYY-MM-DD` contra `toARDateKey(ahora)`.
- **C-OFE10 — Una sola aritmética.** El total del año (mitad hacia arriba), el equivalente mensual (hacia arriba) y el
  ahorro salen de `lib/marketing/offer.ts`, para `/precios`, la home, la vista previa de Plataforma, la app y BIL. Lo
  que se cobra nunca es el equivalente.
- **C-OFE11 — Días de prueba.** `SaasPlanConfig.trialDays` sigue siendo lo que lee el alta web. Cambiarlo deja una fila
  `TRIAL_DAYS` y **no** recalcula `Tenant.trialEndsAt` de nadie.
- **C-OFE12 — M41 es inerte al deploy.** No altera tablas existentes, no agrega valores a enums y no cambia nada de lo
  que se ve hasta que alguien edite la oferta desde Plataforma.

### 5.2 SIT

Los doce de SIT-D siguen con su número. «(enm.)» = cambia respecto de SIT-D.

- **C-SIT1 (enm.) — El nivel se calcula.** `SITIO` si existe un otorgamiento con `revokedAt IS NULL`, `startsAt <= now`
  y (`endsAt IS NULL` o `now < endsAt`) **que cuente**: `LEGACY`, `PURCHASE` y `PLATFORM` cuentan siempre;
  `ANNUAL_BONUS` cuenta solo si `publicSurfacesOpenFor(consultorio, now)` y `saasPlan ≠ INDIVIDUAL`. Si no, `BASE`.
  Ninguna columna guarda el nivel.
- **C-SIT2 — El contenido no se toca.** Ningún vencimiento, revocación ni cambio de nivel escribe `TenantSite` ni
  `TenantSiteImage`.
- **C-SIT3 — Lo que no se muestra no viaja.** Lo que el nivel o un interruptor no muestran no está en el DTO público ni
  en el cache.
- **C-SIT4 — Índice + detalle.** El detalle se pide solo para un slug que ya está en el índice con nivel Sitio. Tags
  `global:directory` + `global:sites` en todas las entradas.
- **C-SIT5 — Un solo render.** La página y la vista previa pintan con el mismo `SiteView`.
- **C-SIT6 — ISR sin JS propio.** `app/(sede)/[slug]` sigue `force-static`, `revalidate = 600`, sin cookies, headers ni
  query; `/[slug]` ≤ 103 kB; la única isla de cliente es `sitio-live` (≤ 1 kB gz).
- **C-SIT7 — Storage.** Las claves las arma el server (`<tenantId>/site/<imageId>/{l,s}.jpg`); ninguna función recibe
  una clave; solo JPEG, sin metadatos, revalidado al servir.
- **C-SIT8 — Fotos públicas.** La ruta sirve solo con la sede publicada y solo lo que el nivel vigente muestra;
  `max-age` y `s-maxage` de un día, sin `immutable`.
- **C-SIT9 — Vista previa.** Token firmado con etiqueta propia, con vencimiento y anulable con `previewNonce`; todo
  rechazo es el mismo 404; la ruta lleva `noindex`, `no-referrer` y `private, no-store`.
- **C-SIT10 (enm.) — Escritor único de otorgamientos.** `lib/site-grants-internal.ts` es el único módulo que escribe
  `TenantSiteGrant`. Plataforma y BIL lo llaman dentro de su transacción y revalidan después del commit. BIL solo
  **otorga** (`PURCHASE`, `ANNUAL_BONUS`) y **revoca** (reintegro): no escribe fechas de fin por baja, falta de pago ni
  cambio de plan.
- **C-SIT11 — Permisos del editor.** Toda acción pide `tenant.sensitive`, salvo la presentación, que es solo la propia.
  Soporte nunca publica ni despublica.
- **C-SIT12 — M42 no altera `Tenant` ni agrega valores a ningún enum.**
- **C-SIT13 — Publicación.** La sede se publica con `siteEnabled`, slug válido y no reservado, y el consultorio sin
  suspender ni dar de baja. **El solo lectura no despublica.**
- **C-SIT14 — Nadie se degrada (D-GA-5).** Todo consultorio que alguna vez publicó tiene un otorgamiento `LEGACY`. Con
  `template = NULL` su página se ve igual que antes del deploy.
- **C-SIT15 — Base.** Dos variantes. «Centrada» muestra la dirección de la sede principal. «Partida» admite una imagen
  propia cuadrada (original ≥ 1200 × 1200), con el nombre y el logo encima y contraste AA medido en test. Sin imagen se
  ve el color del consultorio.
- **C-SIT16 — Sitio.** Tres estilos sobre los mismos datos; cambiar de estilo no pierde nada. Un Sitio nuevo nunca queda
  con `template = NULL` (toma el pedido o «Precisa»).
- **C-SIT17 — `/consultorios`.** Aparece solo quien prendió `showcaseListed`, no está oculto por Plataforma, no está
  suspendido ni dado de baja y tiene sitio publicado o turnero abierto. No depende de `directoryListed` ni de
  `DIRECTORY_MODE`. El DTO es cerrado: nombre, logo, qué atiende, ciudad, provincia y los dos links.
- **C-SIT18 — Tema del ticket.** `SupportThread.topic` (`SITE_PRO` | `SITE_REQUEST` | NULL). El enum
  `SupportTicketSource` y `SupportThread_source_check` no cambian.
- **C-SIT19 — Slug reservado.** `v` está en `RESERVED_SLUGS` y `pre.SIT.reservedSlugs` es FAIL.
- **C-SIT20 — Superficies públicas (C-F7).** `/[slug]`, `/v/*` y `/consultorios` no importan providers, framer, toast,
  modal ni drawer; entran en el grupo `public` del bundle (tope 120 kB y no más de +10 % sobre el baseline).

---

## 6. Decisiones con default y preguntas abiertas

### 6.1 D-OFE (nuevas)

| ID | Tema | Default |
|---|---|---|
| D-OFE-1 | Forma de los datos | Una fila vigente + historial por tipo, con columnas tipadas (no una foto entera ni JSON) |
| D-OFE-2 | Siembra | Lo que hoy publica el código (10 %, $ 149.000, oferta prendida en Consultorio y Clínica, sin fechas) y la etapa **apagada** |
| D-OFE-3 | Tope del descuento | 50 % (en la base y en el formulario) |
| D-OFE-4 | Planes de la oferta | Se pueden marcar Individual, Consultorio y Clínica; Individual va desmarcado (D-GA-2). Libre nunca |
| D-OFE-5 | Aviso a los consultorios | Ninguno: cambiar la oferta no manda mails (el precio de lista sí, como hoy) |
| D-OFE-6 | Días de prueba en M41 | La migración no los cambia. Martin pone 14 en Consultorio y Clínica desde Plataforma › Precios después del deploy (queda en el historial) |
| D-OFE-7 | Alta desde Plataforma | Sigue con los días de su formulario (`PLAN_DEFAULTS`); no lee la tabla (C6-H8) |
| D-OFE-8 | Permiso | Se reusa `billing.price` (riesgo alto, 20 cada 10 min); no se crea una clave |
| D-OFE-9 | Cancelar un cambio programado | No existe: se programa otro que rija ya (igual que los precios) |
| D-OFE-10 | Días de prueba en el copy público | Se nombran solo si son iguales y mayores que 0 en Individual, Consultorio y Clínica |

### 6.2 D-SIT de SIT-D: estado (no se renumeran)

| ID | Tema | Estado |
|---|---|---|
| D-SIT-1 | Quién queda como Sitio sin costo | **Vigente**, ampliada: también `siteEnabled` sin fecha |
| D-SIT-2 | Sitios ya publicados conservan el diseño de hoy | **Vigente** |
| D-SIT-3 | Variante de Base por defecto: «Partida» | **Vigente** |
| D-SIT-4 | Dirección y WhatsApp en Base | **Cerrada en parte por Martin** («Centrada» suma la dirección). Default del resto: «Centrada» suma también el WhatsApp; «Partida», ninguno |
| D-SIT-5 | «Ingresar» lleva al portal del consultorio + «¿Sos del equipo?» | **Vigente** |
| D-SIT-6 | Valores apagados por defecto | **Vigente** |
| D-SIT-7 | Paletas: las cuatro generales + la de marca asignada | **Vigente** |
| D-SIT-8 | La presentación la escribe cada profesional | **Vigente** (con C6-H6: no es la del directorio) |
| D-SIT-9 | Extracto de 200 de la descripción del servicio | **Vigente** |
| D-SIT-10 | Fotos en `practice-assets` | **Vigente** |
| D-SIT-11 | Quitar una foto = borrado real con auditoría | **Vigente** (handoff a `arc-no-hard-delete.test.ts` con motivo y cantidad) |
| D-SIT-12 | Tamaños y formato | **Cerrada en parte por Martin** (la imagen de «Partida» tiene mínimo y formato). Valores: los de SIT-D §1.3 |
| D-SIT-13 | «Pedir el Sitio» abre un ticket y no cobra | **Vigente**, ahora con `topic = SITE_REQUEST` |
| D-SIT-14 | Qué hace caer la bonificación | **Cerrada por Martin** (§2c): baja, falta de pago, bajar a Individual; no pasar a mensual |
| D-SIT-15 | Solo lectura | **Cambiada por Martin** (§2c): quien tiene el Sitio lo sigue mostrando. Rige C-SIT1 + C-SIT13 |
| D-SIT-16 | Links de vista previa | **Cerrada en parte por Martin** (demos con links privados compartibles). Plazos: 14 y 30 días |
| D-SIT-17 | Fotos de las demos | **Vigente** |
| D-SIT-18 | Soporte edita el contenido, nunca publica | **Vigente** |
| D-SIT-19 | Base no se publica sola | **Vigente** |
| D-SIT-20 | Isla «Hoy» y botón fijo | **Vigente** |
| D-SIT-21 | Textos contra el guard de claims | **Vigente** |
| D-SIT-22 | Avisos antes de BIL | **Cambiada**: las bandas se calculan (§4.1); la lista de Plataforma es «bonificaciones que hoy no cuentan» + cortesías por vencer |
| D-SIT-23 | Dónde vive el precio del Sitio | **Resuelta por OFE**: `SaasOfferConfig.sitePriceCents` |
| D-SIT-24 | Imagen de «Partida» y portada son dos fotos | **Vigente** |
| D-SIT-25 | «Antes de venir» solo en «Cálida» | **Vigente** |
| D-SIT-26 | El Titular no escribe la presentación de otro | **Vigente** |
| D-SIT-27 | Retiro del diseño clásico | **Vigente** |

### 6.3 D-SIT nuevas

| ID | Tema | Default |
|---|---|---|
| D-SIT-28 | Cómo cae la bonificación | Se calcula con el plan y el acceso (C-SIT1); no se escriben fechas |
| D-SIT-29 | Permiso de `/consultorios` | En `TenantSite` (`showcase*`), con moderación de Plataforma con la clave `directory.moderate` |
| D-SIT-30 | «Qué atienden» en `/consultorios` | Campo opcional de hasta 60 caracteres; vacío = el tipo de consultorio |
| D-SIT-31 | Contador en `/consultorios` | Solo como resultado del buscador («3 consultorios»), nunca como titular ni cifra de la marca (D-GA-7) |
| D-SIT-32 | Tema del ticket | Columna `topic`, no valor del enum (C6-H1) |
| D-SIT-33 | Solo lectura con el turnero cerrado | El Sitio conserva su estilo y su contenido propio; las secciones que salen del turnero no se pintan |

### 6.4 Preguntas abiertas (ninguna bloquea: se ejecuta con el default)

| # | Pregunta | Default propuesto | Si cambia |
|---|---|---|---|
| **Q-1** | El Sitio **comprado** (o el que ya tenía), con la suscripción dada de baja: ¿se sigue viendo? §2c dice dos cosas («se mantiene mientras haya suscripción paga» y «no pasa a error ni a Base») | **Sí, se sigue viendo** mientras Plataforma no suspenda ni dé de baja al consultorio | Una condición más en `grantCounts` (`PURCHASE` y `LEGACY` piden que la suscripción no esté `CANCELLED`) y dos filas de la matriz de tests |
| **Q-2** | En solo lectura con el acceso cortado, ¿el Sitio lista a los profesionales sin «Sacar turno»? | **No** en esta corrida (D-SIT-33). Hoy prod corre con `banner` y el turnero sigue abierto, así que no se nota hasta BIL | Una variante de `getPublicClinic` que ignore el acceso (archivo del turnero): una sesión chica en ZF1 |
| **Q-3** | ¿M41 lleva el `UPDATE` de los días de prueba a 14 en Consultorio y Clínica? | **No**: lo hace Martin desde la UI (D-OFE-6) | Una sentencia en M41 con `WHERE "trialDays" = 0` y su `post.M41.trialDays` |
| **Q-4** | `/consultorios`: ¿indexable y en el sitemap desde el día uno? | Página y menú **sí**; indexación **cuando haya al menos 3 consultorios listados** | Una línea en `lib/marketing/routes.ts` |
| **Q-5** | ¿`SITE_PRO` como valor del enum de orígenes? | **No**: va como tema (C6-H1) | Migración aparte, partida en dos transacciones, después de que el código nuevo esté estable en prod |
| **Q-6** | ¿Se prende «Mostrar pago anual y oferta» al cerrar la corrida? | **No**: queda apagado hasta que Martin decida cobrar el año a mano o llegue BIL | Un clic en Plataforma › Precios |
| **Q-7** | Equivalente mensual: ¿hacia arriba (código) o mitad hacia arriba (BIL-0)? | **Hacia arriba** (C6-H7); con los precios de hoy da igual | Una función en `lib/marketing/offer.ts` y su test |
| **Q-8** | ¿El alta desde Plataforma tiene que tomar los días de prueba de la tabla? | **No** en esta corrida (D-OFE-7) | Un `select` en `lib/platform-provisioning-internal.ts` |
| **Q-9** | ¿«Pedir el Sitio» y Sitio PRO necesitan además un mail automático al Titular? | **No**: queda el ticket y «Pedido enviado»; los mails llegan con BIL | Una plantilla y una sesión |

---

## 7. Olas y sesiones

**Reglas.** Antes de cada ola: `git status` limpio y `git log -1` = el commit de la anterior (hoy hay cambios sin
commitear de SLUG-UX, C6-H12). Un dueño por archivo; lo ajeno va como handoff exacto al integrador. Tests primero.
`lib/bookings.ts` no se toca en toda la corrida. Cada sub-ola es **un workflow de ≤ 10 agentes** (sesiones + revisor +
integrador) y antes de lanzarlo se avisa la cantidad y el costo estimado. La verificación va en lotes: un revisor por
sub-ola sobre el diff real, nunca uno por hallazgo. Techo orientativo: ~50 tool calls por agente. Toda sesión con UI
cumple la «Verificación obligatoria» del brief (Chrome real con ventana, DPR 2, 1728 × 960 y 390 × 844, más WebKit;
comparación contra el prototipo; capturas listadas en el informe). Nunca `next build` ni `next dev` en el repo.

| Workflow | Sesiones | Revisor + integrador | Agentes |
|---|---|---|---|
| W0 | C6-MIG → C6-PRE (serial) | W0-REV | 3 |
| W1a | OFE-K ∥ SIT-K ∥ SIT-TK | (los revisa W1-REV) | 3 |
| W1b | OFE-S ∥ SIT-G ∥ SIT-SNAP ∥ SIT-IMG ∥ SIT-S ∥ SIT-TOK ∥ SIT-SHOW | W1-REV + INT-W1 | 9 |
| W2a | SIT-R0 ∥ OFE-UP ∥ OFE-WEB | W2a-REV + INT-W2a | 5 |
| W2b | SIT-RB ∥ SIT-RA ∥ SIT-RP ∥ SIT-RE ∥ SIT-OG ∥ SIT-PV ∥ SIT-WEB | W2b-REV + INT-W2b | 9 |
| W2c | SIT-UE ∥ SIT-UI ∥ SIT-UP ∥ SIT-BIO ∥ SIT-UT | W2c-REV + INT-W2c | 7 |
| W3 | C6-E2E-OFE ∥ C6-E2E-SIT ∥ C6-QAV ∥ C6-PERF | W3-REV | 5 |
| Z | ZA ∥ ZB → ZF1 ∥ ZF2 → ZG → DOC | — | 6 |

Total: 47 corridas de agente en 8 workflows. Modelo: **Fable** en migraciones, plata, seguridad, privacidad, UI y
revisores; **Opus** en lo mecánico (se indica por sesión).

**Gate de cada sub-ola** (lo corre el orquestador antes de pedir el commit): `npx tsc --noEmit` = 0 · `TZ=UTC npm test`
con los ratchets (`public-claims`, `public-surface-imports`, `cf6d-orphans`, `mb2-tier-ratchets`, `design-tokens`,
`ga-load-ratchets`, `cf5-save-ratchets`) · `npm run guard:isolation` · integración del área con los dos roles · build
aislado en la copia sin `.env*`. Después, el comando de commit para Martin (`git add -A` con las exclusiones como
`':!archivo'`, una línea, sin co-autor). **Nunca push.**

### W0 — las dos migraciones

| Sesión | Modelo | Archivos (dueño único) | Qué entrega |
|---|---|---|---|
| **C6-MIG** | Fable | `prisma/migrations/20261123120000_ga_planes_oferta/migration.sql` · `prisma/migrations/20261124120000_ga_sitio_niveles/migration.sql` · `prisma/schema.prisma` · `scripts/guard-tenant-isolation.mjs` · `tests/integration/ga-c6-mig.test.ts` | El SQL **literal** de §2.1 y §2.3. Aplicadas en local en orden, `prisma generate`, verificadas objeto por objeto (columnas, CHECK, índices con su `WHERE`, FK, policies, triggers), `guard:isolation` verde, integración con los dos roles |
| **C6-PRE** | Fable | `scripts/lib/prod-precheck-core.ts` · `tests/integration/ga-c6-precheck.test.ts` · `tests/unit/ga-c6-precheck.test.ts` · `.docs/MIGRACIONES-RUNBOOK.md` (secciones «M41 en prod» y «M42 en prod», con §2.7 literal) | Los chequeos de §2.6, `PENDING_MIGRATIONS` con M41 y M42 (sha256 del deploy local) y la lista de `pre.activity.longTx` ampliada |

Handoff de W0 (lo aplica el orquestador): `"v"` en `RESERVED_SLUGS` de `lib/onboarding-logic.ts` (archivo serial y hoy
en edición) y su fila en `tests/unit/cf3-reserved-slugs.test.ts`. **W0-REV** lee el SQL real contra §2 y corre las dos
migraciones desde cero en una base local limpia.

### W1a — contratos (tres sesiones en paralelo, archivos disjuntos)

| Sesión | Modelo | Archivos |
|---|---|---|
| **OFE-K** | Fable | `lib/marketing/offer.ts` · `lib/saas-offer-types.ts` · `lib/saas-offer-logic.ts` · `tests/unit/ga-ofe-k.test.ts` |
| **SIT-K** | Fable | `lib/site-tier.ts` · `lib/clinic-site-types.ts` · `lib/clinic-site-logic.ts` · `lib/clinic-site-demo.ts` · `lib/site-image-logic.ts` · `tests/unit/ga-sit-k.test.ts` |
| **SIT-TK** | Opus | `lib/support-ticket-sources.ts` · `lib/leads.ts` · `lib/support-contact.ts` · `lib/support-threads-internal.ts` · `tests/unit/ga-sit-tk.test.ts` · `tests/integration/ga-sit-tk.test.ts` |

Cierre de W1a: `npx tsc --noEmit` = 0 (los consumidores todavía no existen: los tipos compilan solos).

### W1b — servidor (siete en paralelo)

| Sesión | Modelo | Archivos |
|---|---|---|
| **OFE-S** | Fable | `lib/saas-offer-internal.ts` · `lib/saas-offer-public.ts` · `lib/platform-offer.ts` · `lib/platform-offer-schemas.ts` · `tests/integration/ga-ofe-s.test.ts` · `tests/unit/ga-ofe-writer.test.ts` |
| **SIT-G** | Fable | `lib/site-grants-internal.ts` · `lib/platform-site-grants.ts` · `lib/platform-site-grants-schemas.ts` · `tests/integration/ga-sit-grants.test.ts` · `tests/unit/ga-sit-grants-writer.test.ts` |
| **SIT-SNAP** | Fable | `lib/clinic-site-internal.ts` · `tests/integration/clinic-site.test.ts` (ampliado) · `tests/integration/ga-sit-snap.test.ts` |
| **SIT-IMG** | Fable | `lib/clinic-site-images.ts` · `lib/clinic-site-images-internal.ts` · `app/(sede)/[slug]/foto/[file]/route.ts` · `tests/integration/ga-sit-images.test.ts` · `tests/unit/ga-sit-photo-route.test.ts` |
| **SIT-S** | Fable | `lib/clinic-site-settings.ts` · `lib/clinic-site-settings-schemas.ts` · `lib/clinic-site-request.ts` · `tests/integration/ga-sit-settings.test.ts` |
| **SIT-TOK** | Fable | `lib/site-preview-token.ts` · `lib/clinic-site-preview-internal.ts` · `lib/clinic-site-preview.ts` · `tests/unit/ga-sit-token.test.ts` · `tests/integration/ga-sit-preview.test.ts` |
| **SIT-SHOW** | Fable | `lib/clinic-showcase-logic.ts` (tipos, schema y armado puro) · `lib/clinic-showcase-internal.ts` (snapshot cacheado) · `lib/clinic-showcase-settings.ts` (`"use server"`: `setShowcaseListing`) · `lib/platform-showcase.ts` (ocultar y mostrar) · `tests/unit/ga-sit-show.test.ts` · `tests/integration/ga-sit-show.test.ts` |

**Handoffs a INT-W1:** `lib/cron-jobs-internal.ts` (etapas `offer` → `runOfferChanges(now)` y `site_tier` →
`revalidateTag(CLINIC_SITES_TAG)`), `lib/support-writable.ts` (D-SIT-18), `tests/unit/arc-no-hard-delete.test.ts`
(entrada «reemplazo de asset: foto del sitio», con motivo y cantidad), `scripts/guard-tenant-isolation.mjs`
(`SERVICE_FILES`, si el reporte blando lo pide) y `lib/cache-tags.ts` solo si hiciera falta un tag (no se prevé).

### W2a — base del render y OFE en pantalla

| Sesión | Modelo | Archivos |
|---|---|---|
| **SIT-R0** | Fable | `components/sede/site-view.tsx` · `components/sede/parts/*` · `components/sede/sede-copy.ts` · `lib/fonts-sitio.ts` · `app/(sede)/[slug]/page.tsx` · `components/sede/sitio/sitio-live.tsx` · `tests/unit/render/ga-sit-r0.test.tsx`. Mide primero el CSS de la ruta (SIT-D §4.5) |
| **OFE-UP** | Fable | `components/plataforma/billing/offer-editor.tsx` · `components/plataforma/billing/offer-logic.ts` · `app/(platform)/plataforma/precios/page.tsx` · `tests/unit/ga-ofe-up.test.ts` · `tests/unit/render/ga-ofe-up.test.tsx` |
| **OFE-WEB** | Fable | `app/page.tsx` · `app/(marketing)/precios/precios-content.tsx` · `tests/unit/render/ga-ofe-web.test.tsx` · ajuste de `tests/unit/render/ga-web2-pre-precios.test.tsx` y `ga-5-zf.test.tsx` si fijan la oferta por import |

### W2b — páginas públicas (siete en paralelo, después de SIT-R0)

| Sesión | Modelo | Archivos |
|---|---|---|
| **SIT-RB** | Fable | `components/sede/base/base-centered.tsx` · `base-split.tsx` · `base.module.css` · `tests/unit/render/ga-sit-rb.test.tsx` |
| **SIT-RA** | Fable | `components/sede/sitio/calida/*` · `tests/unit/render/ga-sit-ra.test.tsx` |
| **SIT-RP** | Fable | `components/sede/sitio/precisa/*` · `tests/unit/render/ga-sit-rp.test.tsx` |
| **SIT-RE** | Fable | `components/sede/sitio/editorial/*` · `tests/unit/render/ga-sit-re.test.tsx` |
| **SIT-OG** | Opus | `app/(sede)/[slug]/opengraph-image.tsx` · `components/sede/sede-og.ts` · `tests/unit/ga-sit-og.test.ts` |
| **SIT-PV** | Fable | `app/(sede)/v/[token]/[[...vista]]/page.tsx` · `app/(sede)/v/layout.tsx` · `app/(sede)/v/not-found.tsx` · `components/sede/preview-bar.tsx` (+ su CSS) · `tests/unit/render/ga-sit-pv.test.tsx` |
| **SIT-WEB** | Fable | `app/(marketing)/consultorios/page.tsx` · `components/marketing/clients/clients-page.tsx` · `clients.module.css` · `clients-filter.tsx` (la isla) · `components/marketing/site-header.tsx` (solo `NAV_PENDING_PATHS`) · `tests/unit/render/ga-sit-web.test.tsx` |

**Handoffs a INT-W2b (archivos seriales):** `next.config.mjs` (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`,
`X-Robots-Tag` y `Referrer-Policy: no-referrer` solo en `/v/:path*`), `scripts/bundle-groups.mjs` (`/v/` y
`/consultorios` al grupo `public`), `tests/unit/public-surface-imports.test.ts` y `tests/unit/public-claims.test.ts`
(alcance: carpetas nuevas), `tests/unit/robots-sitemap.test.ts` (clasificación de `/v`, con su excepción con motivo como
`/e`), `app/robots.ts` (sin `Disallow` para `/v`: WhatsApp tiene que poder armar la tarjeta) y `lib/marketing/routes.ts`
(comentario de `/consultorios`: la página existe; sigue sin indexar, Q-4).

### W2c — pantallas de la app y de Plataforma

| Sesión | Modelo | Archivos |
|---|---|---|
| **SIT-UE** | Fable | `components/configuracion/panels/site-panel.tsx` · `site-panel.module.css` · `components/configuracion/panels/site-panel/*` (estados, bandas, variante de Base, tarjeta «Página de consultorios», marco de la vista previa) · `tests/unit/render/cf3-sdc-site-panel.test.tsx` (se reescribe) · `tests/unit/render/ga-sit-ue.test.tsx` |
| **SIT-UI** | Fable | `components/configuracion/panels/site-images/*` · `lib/site-image-crop.ts` · `tests/unit/ga-sit-crop.test.ts` · `tests/unit/render/ga-sit-ui.test.tsx` |
| **SIT-UP** | Fable | `components/plataforma/tenants/tenant-site-card.tsx` · `app/(platform)/plataforma/sitios/page.tsx` (demos, «para revisar» y consultorios listados) · `components/plataforma/sites/*` · `tests/unit/render/ga-sit-up.test.tsx` |
| **SIT-BIO** | Opus | `lib/practitioner-self-settings.ts` · `lib/practitioner-self-settings-schemas.ts` · `components/configuracion/panels/mi-perfil-panel.tsx` (solo la sección de la presentación) · `tests/integration/ga-sit-bio.test.ts` · `tests/unit/render/ga-sit-bio.test.tsx` |
| **SIT-UT** | Opus | `components/plataforma/inbox/inbox-list.tsx` · `components/plataforma/inbox/inbox-logic.ts` · el lector de la bandeja que arma cada fila (suma `topic` al `select` y al filtro) · `tests/unit/ga-sit-ut.test.ts` |

**Handoffs a INT-W2c:** montar `tenant-site-card` en el detalle del consultorio, el ítem «Sitios» en
`components/plataforma/platform-nav.tsx`, y `tests/unit/ga-load-ratchets.baseline.json` (solo baja).

### W3 — verificación

| Sesión | Modelo | Qué |
|---|---|---|
| **C6-E2E-OFE** | Opus | `tests/e2e/ga-ofe.spec.ts` (§8) |
| **C6-E2E-SIT** | Opus | `tests/e2e/ga-sit.spec.ts` (§8) |
| **C6-QAV** | Fable | QA visual en Chrome real con ventana y en WebKit, contra los prototipos: Base × 2 (con y sin imagen, logo PNG y JPG), Sitio × 3 × 5 paletas × 2 consultorios (uno con pocos datos), el clásico, la vista previa con su barra, `/consultorios` (con datos, vacía y con el buscador), Plataforma › Precios (los cinco Drawers) y `/precios` + home en las dos etapas. Carga en frío, capturas a 0,7 s y 3 s, rueda, clics por coordenadas, movimiento reducido y sin JS. Solo escribe scripts `_tmp-C6-QAV-*.mjs` (los borra) y capturas en el scratchpad; el informe lista las rutas |
| **C6-PERF** | Opus | `npm run perf:bundle` vía el build aislado del orquestador; `scripts/bundle-baseline.json` (solo claves nuevas); `tests/unit/ga-c6-perf.test.ts` (tamaño del índice, del detalle y de la lista; CSS de `/[slug]` ≤ 25 kB gz; isla ≤ 1 kB; filtro ≤ 0,5 kB) |

### Z — cierre

**ZA** (plata, seguridad y privacidad: escritor de la oferta, etapa, DTO de la sede y de `/consultorios`, rutas de fotos
y de vista previa, otorgamientos, permisos) ∥ **ZB** (visual, UX, copy y accesibilidad sobre las capturas de C6-QAV y
el diff) → **ZF1** (server) ∥ **ZF2** (UI) → **ZG** (gate: build aislado, unit en UTC y en hora de Argentina,
integración completa con `kinesoft_app` y con el owner, M41 y M42 re-aplicadas desde cero, `--pre` / `--post` en local,
E2E) → **DOC** (ADR-056, AUDIT «Ronda GA», QA, ROADMAP, ARCHITECTURE, EXTERNAL-CONFIG, los IDs en CLAUDE.md, memoria y
el comando de commit para Martin, que avisa **explícitamente** de las dos migraciones).

### Archivos seriales de la corrida (un solo dueño, o por handoff)

`prisma/schema.prisma`, las dos migraciones y `scripts/guard-tenant-isolation.mjs` (C6-MIG) ·
`scripts/lib/prod-precheck-core.ts` (C6-PRE) · `lib/marketing/offer.ts` (OFE-K) · `lib/clinic-site-types.ts` y
`lib/clinic-site-logic.ts` (SIT-K) · `lib/clinic-site-internal.ts` (SIT-SNAP) · `lib/support-ticket-sources.ts`
(SIT-TK) · `components/marketing/site-header.tsx` (SIT-WEB) · por handoff: `next.config.mjs`, `lib/onboarding-logic.ts`,
`lib/marketing/routes.ts`, `app/robots.ts`, `app/sitemap.ts` (no cambia: sale del registro), `lib/cron-jobs-internal.ts`,
`lib/support-writable.ts`, `scripts/bundle-groups.mjs`, `scripts/bundle-baseline.json`,
`tests/unit/ga-load-ratchets.baseline.json`, `tests/unit/cf6d-orphans.test.ts`, `tests/unit/cf6d-feature-map.test.ts`,
`tests/unit/arc-no-hard-delete.test.ts`, `tests/unit/public-surface-imports.test.ts`. `app/globals.css` no se toca.

---

## 8. Tests primero, por sesión

Cada ID arranca como `it.fails("[<ID>] …")` y la sesión lo da vuelta. Se testea el símbolo real (se mockea la cookie, la
red y `next/cache`; nunca la función bajo test) y se afirma el efecto observable (la fila quedó así, el HTML dice esto).
Integración con los dos roles: `npm run test:integration -- <patrón>` (RLS aplicado) y
`npm run test:integration:owner -- <patrón>` (reproduce prod: el filtro a mano es la única barrera). Lo que escribe
por el canal service (oferta, otorgamientos) corre además con `npm run test:integration:service -- <patrón>` en ZG.

### W0

| ID | Qué afirma |
|---|---|
| `[GA-OFE-MIG1]` | Las dos tablas con ENABLE + FORCE. Con `kinesoft_app`: `SaasOfferConfig` se lee y no se puede insertar, actualizar ni borrar; `SaasOfferChange` ni se lee ni se escribe |
| `[GA-OFE-MIG2]` | Siembra: una fila `'default'` con 10 · 14900000 · `false` · `true` · `{CONSULTORIO,CLINICA}` · sin fechas. Una segunda fila con otro id → 23514 |
| `[GA-OFE-MIG3]` | Forma por tipo: los cinco tipos válidos entran; `ANNUAL_DISCOUNT` con `sitePriceCents` → 23514; `LAUNCH_OFFER` prendida sin planes, o con `LIBRE` → 23514; `TRIAL_DAYS` sin plan → 23514; porcentaje 51 → 23514; `launchPlans = '{}'` en un tipo que no es `LAUNCH_OFFER` → 23514 |
| `[GA-OFE-MIG4]` | Solo inserción: `UPDATE` de la nota, `DELETE` y `TRUNCATE` tiran; `appliedAt` NULL → valor pasa; valor → otro valor, no |
| `[GA-OFE-MIG5]` | CHECK de la fila vigente: porcentaje 51, fechas invertidas, plan desconocido y «prendida sin planes» → 23514 |
| `[GA-SIT-MIG1]` | Las tres tablas con ENABLE + FORCE |
| `[GA-SIT-MIG2]` | Con `kinesoft_app`, otro consultorio no lee ni escribe `TenantSite` ni `TenantSiteImage` |
| `[GA-SIT-MIG3]` | `TenantSiteGrant`: el consultorio lee los suyos y **no** puede insertar, actualizar ni borrar |
| `[GA-SIT-MIG4]` | Cada CHECK rebota su caso: Instagram con espacios, `LEGACY` con `endsAt`, clave de Storage de otro consultorio, galería en posición 6, epígrafe en una portada, presentación de 401, indicación con salto de línea, tema desconocido, listado sin fecha, oculto sin motivo, «qué atienden» de un carácter |
| `[GA-SIT-MIG5]` | Segundo otorgamiento sin revocar del mismo origen → 23505; revocado el primero, entra |
| `[GA-SIT-MIG6]` | Backfill: publicado, «publicó y apagó» y `siteEnabled` sin fecha reciben `LEGACY`; el que nunca publicó, no; re-correr el `INSERT` no duplica |
| `[GA-SIT-MIG7]` | Segunda portada → 23505; segunda foto de galería entra |
| `[GA-SIT-MIG8]` | El guard real (`node scripts/guard-tenant-isolation.mjs`) pasa con las categorías nuevas |
| `[GA-OFE-PRE1]` | Con M41 deshecha en `ROLLBACK`, `pre.M41.absent` PASS; aplicada, FAIL |
| `[GA-OFE-PRE2]` | `post.M41.objects`, `.rls` y `.seed` PASS en local; sin un CHECK (en `ROLLBACK`) → FAIL y lo nombra |
| `[GA-SIT-PRE1]` | `pre.M42.bioShape` FAIL con una presentación de 401 (en `ROLLBACK`) y el detalle no trae el texto |
| `[GA-SIT-PRE2]` | `post.M42.legacy` FAIL si a un publicado le falta su otorgamiento |
| `[GA-SIT-PRE3]` | `pre.SIT.reservedSlugs` FAIL con un alias `v`; la lista literal está dentro de `RESERVED_SLUGS` |
| `[GA-SIT-PRE4]` | `post.M42.objects` exige el `WHERE` exacto de los dos parciales únicos |
| `[GA-SIT-PRE5]` | Ningún detalle de los chequeos nuevos trae nombres de personas, mails ni texto libre |

### W1a

| ID | Qué afirma |
|---|---|
| `[GA-OFE-K1]` | `publicOfferOf`: `annualPublic` false → «lista», true → «anual»; un plan desconocido se descarta; repetidos, una vez |
| `[GA-OFE-K2]` | El respaldo es «lista» |
| `[GA-OFE-K3]` | La fila sembrada en «lista» produce el mismo modelo de precios que `OFFER_DEFAULTS` + `PRICING_STAGE` de hoy |
| `[GA-OFE-K4]` | `dbDateKey` da el mismo día con `TZ=UTC` y con `TZ=America/Argentina/Buenos_Aires`, ida y vuelta |
| `[GA-OFE-K5]` | `uniformTrialDays`: 14/14/14 → 14; 14/0/0 → null; Libre no cuenta |
| `[GA-OFE-K6]` | Vista previa con 10 %: $ 322.920, $ 862.920 y $ 1.510.920 por año; $ 26.910, $ 71.910 y $ 125.910 por mes. Con 15 % y un precio con centavos, todo entero y equivalente × 12 ≥ total |
| `[GA-OFE-K7]` | `launchBoundaryToday`: verdadero el día de inicio y el día siguiente al fin |
| `[GA-OFE-K8]` | `sameOfferValue`: los mismos planes en otro orden es «sin cambios» |
| `[GA-SIT-K1]` | `siteTierFor`: las ocho filas × dos columnas de la matriz de §4.1 |
| `[GA-SIT-K2]` | `siteTierStatus`: `paused` por falta de pago, baja y plan; `keepsUntil` de cada fuente; prioridad del origen |
| `[GA-SIT-K3]` | En Base el DTO no trae profesionales, coberturas, descripción, galería, portada, Instagram ni «Antes de venir», y `bookingOpen` se conserva |
| `[GA-SIT-K4]` | `showPrices` apagado → todo `priceCents` null |
| `[GA-SIT-K5]` | `showBios` apagado → ninguna presentación |
| `[GA-SIT-K6]` | El schema sigue `.strict()` y rechaza un campo de más (también `showcaseListed`) |
| `[GA-SIT-K7]` | Índice < 1 MB con 200 sedes y detalle < 32 kB en el peor caso |
| `[GA-SIT-K8]` | Las demos validan contra el schema; una tiene pocos datos |
| `[GA-SIT-K9]` | JSON-LD: Base «Partida» sin dirección, «Centrada» con; Sitio con `sameAs` e `image` |
| `[GA-SIT-K10]` | El extracto de 200 corta en palabra y no parte un emoji |
| `[GA-SIT-K11]` | `sitePublishable`: solo lectura → sí; suspendido y dado de baja → no; igual con `enforce` y con `banner` |
| `[GA-SIT-K12]` | Nivel Sitio + `template` NULL → «clasica»; en nivel Base el estilo no sale |
| `[GA-SIT-TK1]` | `ticketTopicFromMotivo("sitio-pro")` = `SITE_PRO`; cualquier otro → null; `constructor` → null |
| `[GA-SIT-TK2]` | El formulario de contacto con `motivo=sitio-pro` crea un hilo LEAD con origen `PRICING` y tema `SITE_PRO` |
| `[GA-SIT-TK3]` | Un hilo del consultorio con tema `SITE_REQUEST` pasa la policy de INSERT con `kinesoft_app` |
| `[GA-SIT-TK4]` | `pv-k-tickets` sigue verde: las tres listas de orígenes no cambiaron y el módulo sigue sin imports |
| `[GA-SIT-TK5]` | Un tema fuera del catálogo se lee como null |

### W1b

| ID | Qué afirma |
|---|---|
| `[GA-OFE-S1]` | Cambio con fecha de hoy: fila con `appliedAt`, la fila vigente actualizada y `previous` con el valor anterior |
| `[GA-OFE-S2]` | Cambio futuro: lo vigente no cambia; `runOfferChanges` con un `now` posterior lo aplica una sola vez (dos corridas, una aplicación) |
| `[GA-OFE-S3]` | Un cambio aplicado hoy no es revertido mañana por uno más viejo que quedó pendiente |
| `[GA-OFE-S4]` | Dos tipos programados no se pisan: el porcentaje en D+1 y el precio del Sitio en D+2 quedan los dos |
| `[GA-OFE-S5]` | `TRIAL_DAYS` escribe `SaasPlanConfig.trialDays` y no toca el `trialEndsAt` de un consultorio en prueba |
| `[GA-OFE-S6]` | `getPublicOffer` con la tabla vacía o con la base que rechaza → respaldo «lista», sin tirar |
| `[GA-OFE-S7]` | `updateOffer` sin superadmin → rechazado y nada escrito; con superadmin, auditoría `platform.offer.change` en la misma transacción |
| `[GA-OFE-S8]` | «Sin cambios» no deja fila |
| `[GA-OFE-S9]` | Revalida `saas-plans` solo si aplicó, y después del commit |
| `[GA-OFE-S10]` | Escritor único: nadie fuera de `lib/saas-offer-internal.ts` escribe la oferta ni `trialDays` |
| `[GA-OFE-S11]` | Con `kinesoft_app` y el GUC de un consultorio, la oferta vigente se lee |
| `[GA-SIT-G1]` | Otorgar dos veces el mismo origen = una fila |
| `[GA-SIT-G2]` | Un Sitio nuevo queda con estilo; con `LEGACY`, `template` sigue NULL |
| `[GA-SIT-G3]` | Fin, restauración y revocación auditados en el consultorio afectado |
| `[GA-SIT-G4]` | Sin superadmin → rechazado |
| `[GA-SIT-G5]` | Otorgar limpia el pedido |
| `[GA-SIT-G6]` | Nadie fuera del escritor toca `tenantSiteGrant` |
| `[GA-SIT-G7]` | Bonificación viva + plan Individual → Base; de vuelta en Consultorio → Sitio, sin que nadie escriba |
| `[GA-SIT-G8]` | Compra con monto negativo, o monto en una cortesía → rechazado |
| `[GA-SIT-SNAP1]` | `LEGACY` + `template` NULL → nivel Sitio, diseño clásico |
| `[GA-SIT-SNAP2]` | Bonificación + gracia vencida con `enforce` → Base, y el DTO sin contenido de Sitio |
| `[GA-SIT-SNAP3]` | Compra + solo lectura con `enforce` → **sigue publicada**, nivel Sitio, `bookingOpen` false (antes: 404) |
| `[GA-SIT-SNAP4]` | Suspendido y dado de baja → 404 |
| `[GA-SIT-SNAP5]` | El detalle no se arma para un slug que no está en el índice |
| `[GA-SIT-SNAP6]` | Otro consultorio no aparece en el detalle (rol owner: filtro a mano) |
| `[GA-SIT-SNAP7]` | El índice suma tres sentencias, ni una más |
| `[GA-SIT-SNAP8]` | La clave del cache es `v4` |
| `[GA-SIT-IMG1]` | PNG declarado JPEG → «El archivo no es lo que dice ser.» y nada en Storage |
| `[GA-SIT-IMG2]` | Lateral de 1000 × 1000 → rechazada |
| `[GA-SIT-IMG3]` | El EXIF con GPS no llega al objeto guardado |
| `[GA-SIT-IMG4]` | Séptima foto de galería → rechazada, también con dos subidas a la vez |
| `[GA-SIT-IMG5]` | Reemplazar la portada borra la vieja **después** del commit; si la transacción falla, borra la nueva |
| `[GA-SIT-IMG6]` | Portada sin Sitio vigente → rechazada; lateral en Base → entra |
| `[GA-SIT-IMG7]` | Ruta: sede apagada 404 · query de más 308 · foto de galería con el consultorio en Base 404 · cache de un día sin `immutable` |
| `[GA-SIT-IMG8]` | `imageId` de otro consultorio → «no existe» |
| `[GA-SIT-S1]` | Guardar crea `TenantSite`; un segundo guardado con el sello viejo → «Otro cambio se guardó antes» |
| `[GA-SIT-S2]` | Indicación con la sede de otro consultorio → rechazado y nada escrito |
| `[GA-SIT-S3]` | Estilo sin Sitio → rechazado; la variante de Base se guarda en cualquier nivel |
| `[GA-SIT-S4]` | Secretaría con «Configuración» → prohibido (lectura y escritura) |
| `[GA-SIT-S5]` | «Pedir el Sitio» dos veces = un ticket, con tema `SITE_REQUEST` |
| `[GA-SIT-S6]` | La auditoría lleva las claves que cambiaron, nunca los valores |
| `[GA-SIT-S7]` | `@Alameda.Kine` y la URL de Instagram se guardan como `alameda.kine` |
| `[GA-SIT-S8]` | `getSiteSettings` trae el precio del Sitio de la oferta vigente y el estado calculado del nivel |
| `[GA-SIT-TOK1]` | Firma alterada, vencido y vencimiento más lejano que el plazo del modo → null |
| `[GA-SIT-TOK2]` | Un token de invitación al portal no valida acá |
| `[GA-SIT-TOK3]` | Subir `previewNonce` anula los links anteriores |
| `[GA-SIT-TOK4]` | La vista previa de un consultorio sin publicar arma el DTO con los mismos recortes de privacidad |
| `[GA-SIT-TOK5]` | Consultorio suspendido → null |
| `[GA-SIT-SHOW1]` | Prender sin `tenant.sensitive` (Secretaría con «Configuración») → prohibido; soporte → prohibido |
| `[GA-SIT-SHOW2]` | Prender crea `TenantSite` si no existía, sella fecha y usuario y audita `tenant.showcase.update` |
| `[GA-SIT-SHOW3]` | En la lista: listado y publicado, sí; oculto por Plataforma, suspendido, sin sitio ni turnero, o con slug reservado, no |
| `[GA-SIT-SHOW4]` | El DTO es cerrado: sin teléfono, mail ni profesionales |
| `[GA-SIT-SHOW5]` | `directoryListed` prendido con `showcaseListed` apagado → no aparece; `DIRECTORY_MODE=off` no cambia la lista |
| `[GA-SIT-SHOW6]` | Ocultar pide motivo de 3 a 500 y `directory.moderate`, y audita en el consultorio |
| `[GA-SIT-SHOW7]` | Con el rol owner, un consultorio no puede prender a otro |
| `[GA-SIT-SHOW8]` | 500 filas pesan menos de 100 kB |

### W2

| ID | Qué afirma |
|---|---|
| `[GA-SIT-R01]`..`[R04]` | Cada nivel y estilo monta su componente · sin detalle se pinta Base · la página sigue `force-static`, sin cookies ni headers · la isla no importa nada prohibido y pesa ≤ 1 kB |
| `[GA-OFE-UP1]` | Los cinco renglones con su valor vigente y su próximo cambio |
| `[GA-OFE-UP2]` | La vista previa recalcula al cambiar el porcentaje |
| `[GA-OFE-UP3]` | Oferta prendida sin planes, o fechas invertidas → error antes de enviar |
| `[GA-OFE-UP4]` | El Drawer de la etapa muestra el aviso del cobro a mano |
| `[GA-OFE-UP5]` | Dirty-guard al cerrar y botón con `busy` mientras guarda |
| `[GA-OFE-UP6]` | El payload de cada tipo es exacto (centavos enteros, día AR) |
| `[GA-OFE-WEB1]` | Con la oferta en «anual», `/precios` muestra «Pagar mensual», el equivalente en grande y la oferta; en «lista», los mismos textos que hoy |
| `[GA-OFE-WEB2]` | Un precio del Sitio distinto en la base ($ 169.000) aparece en `/precios` y en la home |
| `[GA-OFE-WEB3]` | Las dos páginas pasan `offer` y `stage` explícitos |
| `[GA-OFE-WEB4]` | Oferta con fin ayer → no se anuncia; con fin hoy → sí |
| `[GA-OFE-WEB5]` | Prueba pareja de 14 → la home la nombra; despareja → no |
| `[GA-OFE-WEB6]` | Base caída: la página renderiza en «lista» con los cuatro planes |
| `[GA-SIT-RB1]`..`[RB5]` | «Centrada» muestra la dirección; «Partida» no · sin turnero no hay «Sacar turno» · logo JPG sobre imagen → recuadro, PNG → sin recuadro · una sola `h1`, landmarks y skip link · «Partida» con imagen: `<img>` con medidas y foco, velo con contraste AA; sin imagen, el color |
| `[GA-SIT-RA1]`..`[RA5]`, `[RP…]`, `[RE…]` | Con el consultorio de pocos datos no queda ninguna sección vacía · ningún precio con `showPrices` apagado · «Sacar turno con Julieta» lleva `?pro=` · sin portada se ve la lámina (A y C) · sin hex literales · `[GA-SIT-RE6]` la frase sin « en » va toda recta |
| `[GA-SIT-OG1]`, `[OG2]` | Con portada usa la foto; si Storage falla, color y nunca 500 · sede inexistente → imagen genérica |
| `[GA-SIT-PV1]`..`[PV5]` | Token inválido → el 404 de siempre · `noindex` · usa `SiteView` · la barra ofrece los cinco diseños · «Sacar turno» en demo no lleva a ningún lado |
| `[GA-SIT-WEB1]` | «Sacar turno» solo con turnero abierto; «Ver sitio» solo con sitio publicado |
| `[GA-SIT-WEB2]` | Sin consultorios: sin lista ni buscador, con el texto alternativo |
| `[GA-SIT-WEB3]` | La lista completa está en el HTML del server (anda sin JS) |
| `[GA-SIT-WEB4]` | La isla del filtro no importa nada prohibido y pesa ≤ 0,5 kB |
| `[GA-SIT-WEB5]` | `/consultorios` salió de `NAV_PENDING_PATHS` y está en el encabezado y en el pie |
| `[GA-SIT-WEB6]` | Ningún link a `/consultorios/<slug>`; la página es `force-static` y no lee cookies |
| `[GA-SIT-WEB7]` | Pasa `public-claims`: sin cifras de la marca |
| `[GA-SIT-UE1]`..`[UE8]` | Los cuatro estados · cambiar de estilo cambia el `src` de la vista previa · guardar la recarga · dirty-guard con los campos nuevos · cada banda con su fecha en hora de Argentina · dejar el clásico pide confirmación · la variante de Base aparece en todos los estados · la tarjeta «Página de consultorios» confirma antes de prender y muestra el motivo si Plataforma la ocultó |
| `[GA-SIT-UI1]`..`[UI4]` | El recorte produce las dos variantes con sus medidas · original chico → error antes de subir · reordenar manda los ids en orden · el aviso del logo aparece con logo JPG |
| `[GA-SIT-UP1]`..`[UP4]` | Otorgar pide nota y, en compra, monto · revocar exige motivo · «bonificado · hoy no cuenta» con su porqué · ocultar de `/consultorios` pide motivo |
| `[GA-SIT-BIO1]`..`[BIO4]` | Solo la propia · 401 caracteres → rechazado · guardar invalida la sede · no aparece para quien no atiende |
| `[GA-SIT-UT1]`, `[UT2]` | El ticket muestra el tema como segunda etiqueta · el filtro «Tema» lista solo los suyos |

### W3 — E2E (arnés existente: GoTrue falso y `tests/helpers/tenant-factory.ts`; nunca datos reales)

| ID | Recorrido |
|---|---|
| `[GA-OFE-E2E1]` | Superadmin cambia el precio del Sitio → `/precios` lo muestra |
| `[GA-OFE-E2E2]` | Prende la etapa → `/precios` y la home pasan a «anual»; la apaga → vuelven |
| `[GA-OFE-E2E3]` | Programa el descuento para mañana → hoy no cambia; corre el cron con el reloj de mañana → cambia |
| `[GA-OFE-E2E4]` | Pone 7 días de prueba en Individual → `/signup` dice 7 y el consultorio nuevo nace con 7 |
| `[GA-SIT-E2E1]` | Base «Centrada» y «Partida» publicadas, a 390 y a 1728 |
| `[GA-SIT-E2E2]` | Plataforma otorga → el Titular elige estilo, sube portada y guarda → la página cambia |
| `[GA-SIT-E2E3]` | Bonificado: pasa a Individual → la página vuelve a Base y el editor dice «tu Sitio está guardado»; vuelve a Consultorio → igual que antes |
| `[GA-SIT-E2E4]` | Comprado + solo lectura con `enforce` → la página sigue en su estilo, sin «Sacar turno» |
| `[GA-SIT-E2E5]` | Link de vista previa: abre sin sesión, lleva `noindex` y deja de andar al anularlo |
| `[GA-SIT-E2E6]` | Sitio clásico: idéntico antes y después (mismo HTML salvo el `tier`) |
| `[GA-SIT-E2E7]` | `/consultorios`: prender el permiso → aparece; Plataforma lo oculta → desaparece |
| `[GA-SIT-E2E8]` | Navegación completa sin JS y con movimiento reducido |

---

## 9. Riesgos y bordes

| # | Riesgo o borde | Cómo queda cubierto |
|---|---|---|
| R-1 | **Publicar un precio que no se puede pagar.** Prender la etapa antes de poder cobrar el año, o antes de que SIT esté desplegado | La etapa nace apagada (C-OFE4); el Drawer lo avisa; el respaldo es «lista»; Q-6 |
| R-2 | **Un error de tipeo en la oferta sale a la cara pública** (descuento de 100, Sitio a $ 149) | CHECK 0..50 en la base; vista previa con los números antes de guardar; `billing.price` pide el paso extra; historial para volver atrás en un minuto |
| R-3 | **Sitios ya publicados** (D-GA-5) | Backfill `LEGACY` idempotente; `pre.M42.legacySites` muestra la lista antes; `post.M42.legacy`; el clásico se conserva (`[GA-SIT-E2E6]`) |
| R-4 | **Ventana migración → deploy:** un consultorio publica con el código viejo y queda sin otorgamiento | `post.M42.legacyGap` justo después del deploy; con un solo push la ventana es de minutos |
| R-5 | **Solo lectura por falta de pago** (§2c) | C-SIT13 + C-SIT1; `[GA-SIT-SNAP3]` y `[GA-SIT-E2E4]`. Con `enforce` las secciones del turnero no se pintan (Q-2) |
| R-6 | **Bonificación que cae** con la baja, la falta de pago o al bajar a Individual, y **vuelve sola** | Calculada (C-SIT1); no hay escritura que pueda fallar ni cron que pueda no correr. `[GA-SIT-K1]`, `[GA-SIT-G7]`, `[GA-SIT-E2E3]` |
| R-7 | **Atajo:** bonificado → Individual → otra vez Consultorio mensual, y recupera el Sitio | Aceptado: es lo mismo que pasar de anual a mensual, que §2c permite. Plataforma ve «bonificado» en la tarjeta y puede revocar |
| R-8 | **Cache de `/precios` y de la home** (ISR de 1 h): un cambio tarda en verse, o el fin de la oferta llega tarde | Tag `saas-plans` + `revalidatePath` al guardar; el cron revalida en los bordes de la oferta; peor caso sin cron: 1 h |
| R-9 | **Cache de `/<slug>`** (10 min + ISR): el nivel cambia por tiempo y la primera visita ve lo anterior | Aceptado y documentado; etapa `site_tier` del cron; otorgar y revocar revalidan en el acto |
| R-10 | **Tope silencioso de 2 MB** del data cache | Índice + detalle (C-SIT4) y ratchets de tamaño (`[GA-SIT-K7]`, `[GA-SIT-SHOW8]`) |
| R-11 | **Fuga por el DTO**: contenido de un Sitio que hoy está en Base, o datos de más en `/consultorios` | C-SIT3; schemas `.strict()`; `[GA-SIT-K3..K6]`, `[GA-SIT-SHOW4]`; revisor ZA dedicado |
| R-12 | **Slugs reservados:** `v` (alias viejos de un carácter); `/consultorios` ya estaba reservado | C-SIT19; `pre.SIT.reservedSlugs` FAIL; test derivado del árbol `app/` |
| R-13 | **Presupuesto de bundle de las superficies públicas** (120 kB y +10 %) | Base y clásico sin JS; una isla ≤ 1 kB en el Sitio; filtro ≤ 0,5 kB en `/consultorios`; OFE no agrega JS a la cara pública; C6-PERF |
| R-14 | **CSS de seis diseños en una ruta** | SIT-R0 lo mide primero; lo común en `parts/`; ratchet de 25 kB gz |
| R-15 | **C-F7** (superficies públicas sin providers ni framer) y **C-F7.1** | No hace falta la enmienda: nada de lo prototipado pide librería. `public-surface-imports` cubre las carpetas nuevas (handoff) |
| R-16 | **La vista previa no carga** por `X-Frame-Options: DENY` | Excepción acotada a `/v/:path*` (handoff a `next.config.mjs`) y `[GA-SIT-E2E5]` |
| R-17 | **Locks de M42** sobre `Tenant` (FK), `Practitioner`, `Location` y `SupportThread` | Tablas nuevas primero y las existentes al final; `lock_timeout` 5 s; `pre.M42.activity`; reintento documentado |
| R-18 | **`Practitioner.bio` con datos viejos** que no cumplen el CHECK | `pre.M42.bioShape` frena antes; M42 no hace UPDATE |
| R-19 | **Dos sesiones sobre Configuración** (SIT ahora, SET en la corrida 7) y sobre `mi-perfil-panel.tsx` | SIT va antes y no mueve pestañas ni el contacto; SIT-BIO toca solo su sección |
| R-20 | **Rotar `SUPABASE_SERVICE_ROLE_KEY`** anula los links de vista previa | Aceptado (como el resto de los tokens firmados); se anota en EXTERNAL-CONFIG |
| R-21 | **`/consultorios` casi vacía** al lanzar | Estado vacío con texto propio; sin indexar hasta tener al menos tres (Q-4); sin cifras (D-SIT-31) |
| R-22 | **Prisma y las listas opcionales** (`launchPlans` NULL se lee como `[]`) | C-OFE2: SQL crudo al insertar y lectura por `kind`; `[GA-OFE-MIG3]` |
| R-23 | **Costo de servir fotos por función** | CDN de un día, 308 para toda query, rate limit por IP solo donde se bajan bytes, dos variantes, tope de 6 |
| R-24 | **Claims:** «10 %», «bonificado», «14 días» son copy público | Salen de la base y pasan por `public-claims`; los porcentajes llevan su `// claim-ok:` donde el guard lo pida |

---

## 10. Anexo — qué vale de SIT-D (`.docs/plannings-claude/ga-sit-design.md`)

| Sección de SIT-D | Estado |
|---|---|
| §0 Resumen y hallazgos H1..H8 | Vigente, salvo H4 (resuelto por §2c: C6-H4) y H7 (confirmado y resuelto con `topic`: C6-H1) |
| §1.1 Decisiones de forma | Vigente |
| §1.2 Objetos | **Reemplazada** por §2.3 de este documento (suma `showcase*`, `SupportThread.topic` y el backfill ampliado) |
| §1.3 Imágenes | Vigente |
| §1.4 DTO | Vigente, con el nivel de §4.1 |
| §1.5 Precheck | **Reemplazada** por §2.6 |
| §1.6 Convivencia | **Reemplazada** por §2.8 |
| §2 Qué pasa con lo que existe | Vigente (léase M42) |
| §3.1 a §3.3 Ciclo de vida | **Reemplazadas** por §4.1 (la bonificación se calcula) |
| §3.4 Avisos y copy | Vigente como copy; la fuente de cada banda es `siteTierStatus` (§4.8). La fila «Solo lectura» ya no dice «vuelve al Base» para un Sitio comprado |
| §4 Render | Vigente (§4.5) |
| §5 Demo y vista previa | Vigente, con cinco diseños en la barra y `v` reservado (§4.7) |
| §6 Editor | Vigente, con los agregados de §4.8 |
| §7.1 y §7.2 Escritor y habilitación a mano | Vigente (§4.9) |
| §7.3 Con BIL | **Reemplazada**: BIL solo otorga y revoca (C-SIT10); el cargo único y `saasChargeId` van en **M43**, no en M42 |
| §8 Olas y sesiones | **Reemplazada** por §7 |
| §9 Decisiones | Estado en §6.2 |
| §10 Riesgos | **Reemplazada** por §9 |
| §11 Contratos | **Reemplazada** por §5.2 |
