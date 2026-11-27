# KineSoft — Deployment y operación

Cómo encajan los entornos, cómo viajan las migraciones y los procedimientos que muerden si se hacen mal.
Cada push con migración sigue su sección «Mxx en prod» de [MIGRACIONES-RUNBOOK.md](MIGRACIONES-RUNBOOK.md) (precheck → backup →
deploy → postcheck → push). Las guías del push de T3..PV y del reset del 29-oct están archivadas en `historico/`
([PUSH-DIA](historico/PUSH-DIA.md), [RESET-PROD](historico/RESET-PROD.md)); este documento es la referencia.

## Los entornos (leer primero)

| Archivo | Apunta a | Lo usan |
| --- | --- | --- |
| `.env` | El objetivo es **solo DEV**, pero **puede apuntar a PRODUCCIÓN** (AGENTS §4): se trata como prod. Nunca se leen ni se imprimen sus valores | Prisma CLI y `@prisma/client` (lo cargan solos); `next dev` y `next build` (debajo de `.env.local`) |
| `.env.local` | **Docker local** (`localhost:5433`, rol app `kinesoft_app`) | `npm run dev:local`, los scripts `prisma:*`, los tests |
| `.env.prod.local` | **Supabase prod** (owner: `DIRECT_URL` + `DATABASE_URL`; para `qa-tenants` también las de Auth) — gitignored, lo crea Martin | solo `db:prod:*` y los scripts de [historico/PUSH-DIA](historico/PUSH-DIA.md) F (`npx dotenv -e .env.prod.local -- …`) |

**La trampa:** Next carga `.env.local` por encima de `.env`, pero **el Prisma CLI y `@prisma/client` cargan `.env`**, y lo
que `.env.local` no define (p. ej. las claves de Supabase) Next lo toma de `.env`. Por eso:

- los scripts locales van con `dotenv -e .env.local`; lo de prod, **solo** por `db:prod:*` (`.env.prod.local`);
- cada seed/script llama a `assertSafeTarget` (`scripts/lib/assert-safe-target.ts`): imprime el destino real, rechaza una
  base remota en los seeds locales y exige `KINESOFT_CONFIRM_PROD=<project ref>` en los pocos scripts que van a prod;
- ⚠️ **nunca `next build` pelado en el repo:** inlinea en el bundle los `NEXT_PUBLIC_SUPABASE_*` que encuentre, y si
  `.env.local` no los trae salen los de `.env` (posible prod). El build local va aislado, con valores falsos explícitos:

  ```bash
  npx dotenv -e .env.local -v NODE_ENV=production -v NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54398 \
    -v NEXT_PUBLIC_SUPABASE_ANON_KEY=dev-mpfake-anon-key-no-real -v SUPABASE_SERVICE_ROLE_KEY=build-local-no-real \
    -v SUPABASE_JWT_SECRET=dev-mpfake-jwt-secret-solo-local-0123456789abcdef -- npx next build
  ```

- **`npm run dev` ahora es seguro** (`scripts/dev-safe.mjs`, INF-DEV): resuelve el Supabase y la base que vería
  `next dev` (mismo orden que `@next/env`) y **no arranca** si alguno es remoto o coincide con `PROD_SUPABASE_REF`
  (overrides separados: `ALLOW_DEV_REMOTE_SUPABASE=1`, `ALLOW_DEV_REMOTE_DB=1`). Nunca imprime valores.
  **El comando diario es `npm run dev:local`** (= `dev:mpfake` = `dev:wafake`: Docker + simuladores de MP y de Meta,
  `scripts/dev-mp-fake.mjs`).

```bash
npm run dev:local          # diario: Docker :5433 + simuladores (nunca lee el Supabase de .env)
npm run prisma:seed        # → Docker local (lo corre Martin; un agente nunca corre seeds)
npm run prisma:studio      # → Docker local
npm run prisma:reset       # migrate reset → Docker local (¡borra todo! solo Martin)
npm run db:prod:status     # prisma migrate status   (.env.prod.local) → PROD (lectura)
KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck   # prechecks/postchecks READ ONLY (--pre | --post) → PROD (lectura; sin la variable se niega)
npm run db:prod:backup     # pg_dump -Fc → ~/kinesoft-backups/ → PROD (lectura; pg_dump ≥ versión del server)
npm run db:prod:deploy     # prisma migrate deploy   (.env.prod.local) → PROD (solo Martin)
```

`npm run prisma:migrate` (= `migrate dev`) **no se usa**: detecta drift, propone resetear y puede borrar los índices
parciales escritos a mano.

## Desarrollo local

```bash
npm ci
docker compose up -d db
npx dotenv -e .env.local -- npx prisma migrate deploy    # 73 migraciones al 26-nov (`ls prisma/migrations`)
npx prisma generate
npm run dev:local                                        # http://localhost:3000
```

`KINESOFT_ALLOW_DEMO_ACTOR=1` en `.env.local` deja trabajar sin sesión de Supabase (cae al tenant demo `movare`).
**Nunca en prod** (`lib/session.ts` además lo corta con `NODE_ENV === "production"`).

## Migraciones

SQL escrito a mano en `prisma/migrations/<timestamp>_<nombre>/migration.sql`. Después de tocar el schema:

1. Editar `prisma/schema.prisma` (a mano, solo el bloque que cambia: nada de `prisma format`).
2. `npx prisma generate`.
3. Escribir el SQL (aditivo, con el porqué en la cabecera).
4. `npx dotenv -e .env.local -- npx prisma migrate deploy` → **local**; verificar objeto por objeto y correr la
   integración con los dos roles.
5. Commit (Martin; los agentes nunca commitean ni pushean).

### Migraciones en el deploy (solo Production, desde A0b)

`vercel.json` → `node scripts/vercel-build.mjs`:

```
VERCEL_ENV=production → prisma migrate deploy && prisma generate && next build
cualquier otro        →                          prisma generate && next build
```

**Solo los deploys de Production aplican migraciones** (idempotente: lo aplicado se saltea; una migración que falla
frena el deploy). Hasta A0b cada Preview migraba también y compartía la base de prod (AUDIT H6).

**Orden para una tanda con migraciones (sin staging, sin reset):**
1. `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre` (solo lectura) → Martin pega la salida;
2. `npm run db:prod:backup`;
3. `npm run db:prod:deploy` **antes** del push (todas aditivas y compatibles con el código viejo);
4. `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --post`;
5. push a `main` → el build de Production migra en vacío (no-op).

> ⚠️ **El build de Production auto-migra sin guarda de rama** (`scripts/vercel-build.mjs:29-35`): cualquier push a `main`
> corre `prisma migrate deploy`. Si hay migraciones nuevas y se pushea antes de migrar a mano, Vercel las aplica sin backup
> ni precheck. Y **no se pushea ninguna otra rama antes de migrar**: los Preview usan la base de prod. Guía de la salida del
> 26-nov (rama `refactor-landing-social-manual` → `main` por ff, después `develop`): [RUNBOOK «Push de la salida a prod del 26-nov»](MIGRACIONES-RUNBOOK.md#push-ga-26nov).

> ⚠️ **Vercel necesita `DIRECT_URL`** (no solo `DATABASE_URL`): `migrate deploy` usa la conexión directa.

### Estado de las migraciones

73 en el repo (`ls prisma/migrations`, 26-nov), 63 en prod. Las 15 de base (aplicadas en prod desde el principio):

| # | Migración |
| --- | --- |
| 1 | `20260518134107_init` |
| 2 | `20260519013041_sprint5` |
| 3 | `20260519234538_sprint_9_plans_favorites_templates` |
| 4 | `20260520170944_sprint_13_insurers_invitations_manual_therapy` |
| 5 | `20260523234642_sprint_16_perf_indexes` |
| 6 | `20260524002341_sprint_16_patient_share` |
| 7 | `20260525000000_sprint_17_business_hours` |
| 8 | `20260525001000_sprint_17_custom_conditions` |
| 9 | `20260614120000_sprint_18_audit_fixes` |
| 10 | `20260615120000_sprint_18_copago_overrides` |
| 11 | `20260615140000_sprint_18_insurer_paid` |
| 12 | `20260616120000_booking_series_id` |
| 13 | `20260723213701_payment_expected_amount_and_delete_restrict` |
| 14 | `20260725120000_rls_policies` |
| 15 | `20260730120000_service_max_concurrent` |

Las 58 siguientes (48 aplicadas en prod y las 10 pendientes), con qué hace cada una y su estado en prod: [MIGRACIONES-RUNBOOK §2 «Tabla de migraciones»](MIGRACIONES-RUNBOOK.md).
Prod tiene **63** (47 desde el reset del 29/30-oct, M20 + M21 el 02-nov, M22-M24 el 05-nov y M25 → M35 + M33b el 16-nov,
con el push único del Bloque C: `origin/main` = `f843f84`). Local y rama `refactor-landing-social-manual`: **73** (las 10
pendientes: M36 → M40 de CF6 y CF6d, M41 → M42b de GA y M42c, M42d de WA2). Lo que sigue es el **push único M36 → M42d**
([RUNBOOK «Push de la salida a prod del 26-nov»](MIGRACIONES-RUNBOOK.md#push-ga-26nov)): diez migraciones aditivas, juntas,
fuera del horario del turnero y sin importaciones abiertas. **Antes del push (Martin, consola):** la lista de
[EXTERNAL-CONFIG «Salida a prod GA · 26-nov»](EXTERNAL-CONFIG.md#salida-ga-26nov).

## Variables de entorno

Inventario completo: el schema de `lib/env.ts` + todo lo que el código lee por `process.env` (grep del 23-oct sobre
`app/`, `lib/`, `components/`, `middleware.ts`, `next.config.mjs`, `instrumentation.ts`, `sentry.*.config.ts` y
`scripts/`). `.env.example` tiene la misma lista con comentarios. El boot de Production (`productionSchema`) falla con el
nombre de la variable, nunca el valor. «Martin» = la carga él en Vercel (o en su `.env*.local`).

**Scope:** P = Production · Pv = Preview · L = local. «Secreta» = server-only, nunca `NEXT_PUBLIC_`, va al gestor de
contraseñas.

### Base, Supabase y dominio

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `DATABASE_URL` | P Pv L | — (**obligatoria en P**) | Martin | sí | Runtime de la app (pooler 6543, `pgbouncer=true&connection_limit=3`). Objetivo: rol `kinesoft_app` **sin** BYPASSRLS (OPS-3, runbook en «Setup de prod» §1; hoy prod conecta con BYPASSRLS y el `where: { tenantId }` es la barrera) |
| `DIRECT_URL` | P Pv L | — (**obligatoria en P**) | Martin | sí | Owner, puerto 5432 (en Supabase, el pooler en modo sesión; nunca el 6543 de transacción): `migrate deploy` y fallback del canal service. Queda con el dueño después del cambio de roles |
| `DATABASE_URL_SERVICE` | P | cae a `DIRECT_URL` | Martin | sí | `kinesoft_service` (BYPASSRLS) para superficies sin Actor, `connection_limit=1`. Recomendada en P (aviso al boot); Sistema → «Base de datos» avisa si falta |
| `NEXT_PUBLIC_SUPABASE_URL` | P Pv L | — (**obligatoria en P**) | Martin | no | Se inlinea en el build (ver «nunca `next build` pelado») |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | P Pv L | — (**obligatoria en P**) | Martin | no (pública) | Recortada: un `\n` rompía el socket (HF-1a) |
| `SUPABASE_SERVICE_ROLE_KEY` | P Pv | — (**obligatoria en P**) | Martin | **sí** | Auth admin, Storage, Broadcast |
| `NEXT_PUBLIC_APP_URL` | P Pv L | `http://localhost:3000` | Martin | no | En P **no** puede ser localhost (el boot lo rechaza): links de mails, `notification_url` de MP, redirect de OAuth |
| `SITE_ROOT_DOMAIN` | P | sin setear (subdominio de la sede apagado) | Martin | no | CF3 (ADR-036): dominio raíz sin esquema (`consultorio-online.com`) → `<slug>.<dominio>` sirve la sede. Nunca `*.vercel.app` (el boot lo rechaza). Requiere Vercel Pro + DNS wildcard y `NEXT_PUBLIC_APP_URL` = host principal ([EXTERNAL-CONFIG §0.18](EXTERNAL-CONFIG.md#sede-cf3)) |
| `PROD_SUPABASE_REF` | **P Pv L** (mismo valor) | sin setear | Martin | no | Ref de prod. Activa el [guard de Preview](#guard-de-preview-ops-1c), `dev-safe` y `qa-tenants --target local` |
| `NODE_ENV` | — | lo pone Next/Vercel | — | no | No se carga a mano |
| `VERCEL_ENV` / `VERCEL` | P Pv | los pone Vercel | — | no | «Automatically expose System Environment Variables» **prendido**: CSP/HSTS y el rechazo de `fake` dependen de esto |
| `LOG_LEVEL` | P Pv L | `info` | Martin | no | `debug`/`info`/`warn`/`error` |

### Sala en vivo (realtime)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `REALTIME_DRIVER` | P Pv L | `off` | Martin | no | **P: `supabase` (ya está).** `local` solo dev (en P frena el boot); `supabase` exige las 4 de Supabase + `SUPABASE_JWT_SECRET`. Se lee al cargar: cambiarla pide redeploy |
| `SUPABASE_JWT_SECRET` | P | — | Martin | **sí** | Firma el token corto del canal (y el del dispositivo de TV). Recortado (HF-1a) |
| `SUPABASE_JWT_KID` | P | sin setear | Martin | no | Solo con las JWT Signing Keys nuevas (R4) |

### Mails, soporte y bandeja

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `RESEND_API_KEY` | P | **obligatoria en Production** desde PV HD-6 (sin ella el build falla; fuera de Production, mails a log) | Martin | **sí** | [EXTERNAL-CONFIG §0.4 y §0.16](EXTERNAL-CONFIG.md#marca-pv) |
| `EMAIL_FROM` | P | **obligatoria en Production** desde PV HD-6 (fuera de Production, default) | Martin | no | `Consultorio Online <no-reply@mail.<dominio>>` |
| `EMAIL_REPLY_TO` | P | sin setear | Martin | no | Reply-To por defecto |
| `EMAIL_TRANSPORT` | **L** | — | dev | no | `mailpit`/`resend`/`log`; Production lo ignora. **No cargar en P** |
| `MAILPIT_URL` | **L** | `http://localhost:8025` | dev | no | Solo local |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | P | sin setear | Martin | no | Canal de soporte público (banda de acceso, /suspendido) |
| `PLATFORM_INBOX_EMAIL` | P | sin setear (los mensajes quedan en /plataforma) · **requerida para suprimir** desde CF6c (sin ella, en Production «Suprimir» se niega con `no_inbox`) | Martin | no | Aviso por mail de mensajes y leads, y constancia de cada supresión (ZA-3 de CF6c) |

### Web Push (CF2, avisos de turno online al profesional)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `WEB_PUSH_VAPID_PUBLIC_KEY` | P | sin setear (push apagado, aviso al boot; el mail sigue) | Martin | no (pero server-only, nunca `NEXT_PUBLIC_`) | `npx web-push generate-vapid-keys --json`, 87 caracteres. [EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2) |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | P | sin setear | Martin | **sí** (Sensitive) | 43 caracteres. Las tres o ninguna: con una o dos el boot falla. **Rotarlas invalida todos los dispositivos** |
| `WEB_PUSH_VAPID_SUBJECT` | P | sin setear | Martin | no | `mailto:<soporte>` o `https://…` |

### Observabilidad y rate limit

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `SENTRY_DSN` | P | sin setear (no-op, aviso al boot) | Martin | no | Errores + reportes de CSP ([EXTERNAL-CONFIG §5](EXTERNAL-CONFIG.md)) |
| `SENTRY_AUTH_TOKEN` / `SENTRY_ORG` / `SENTRY_PROJECT` | P (build) | sin setear (sin sourcemaps) | Martin | token **sí** | Solo `next.config.mjs`, para subir sourcemaps |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | P | sin setear (memoria por lambda, aviso al boot) | Martin | token **sí** | sa-east-1 ([EXTERNAL-CONFIG §4](EXTERNAL-CONFIG.md)). Recomendadas, no obligatorias; **cargarlas antes de abrir el alta** (D-GO-3, 26-nov: sin ellas el límite de altas por IP es por lambda) |

### Interruptores de producto

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `TENANT_ACCESS_ENFORCEMENT` | P | `banner` | Martin | no | `off`/`banner`/`enforce`. `enforce` cuando Martin decida |
| `PLATFORM_MFA_ENFORCEMENT` | P | `off` | Martin | no | Enrolar el TOTP con `off` → `enforce` + redeploy |
| `SIGNUP_MODE` | P | `open` (cualquier valor que no sea `assisted` cuenta como `open`) | Martin | no | `assisted` = alta solo desde /plataforma. Con el push del 26-nov queda `open` (decisión 4 de Martin) |
| `NEXT_PUBLIC_GA_ID` | P | **vacía** (GA4 apagado) | Martin | no (es pública) | `G-XXXXXXXXXX`, forma `^G-[A-Z0-9]{4,20}$` (una forma rara frena el boot). Vacía hasta que los legales v2 estén vigentes. Es `NEXT_PUBLIC_`: cambiarla pide redeploy ([EXTERNAL-CONFIG §0.25](EXTERNAL-CONFIG.md#ga4-gsc)) |
| `MAINTENANCE_MODE` / `MAINTENANCE_MESSAGE` | P | `off` / sin setear | Martin | no | `on` = 503 a todo salvo webhooks, health y crons. El mensaje es público (280) |
| `DIRECTORY_MODE` | P | `off` | Martin | no | `off`/`preview`/`public` (directorio público) |
| `NEXT_PUBLIC_PWA` | P | sin setear (= prendido) | Martin | no | `off` desregistra los service workers (emergencia, MB-D6) y con ellos corta el Web Push (CF2). Dejarla sin setear; el build siempre la define (vacía, ZF4) |
| `PATIENT_FILES_SIGNED_UPLOAD` | P | sin setear (= prendido) | Martin | no | `0`/`false`/`off` apaga la subida firmada de archivos (FC-2f) |
| `SUPERADMIN_2FA_BYPASS` | P | **sin setear** | Martin | no | `<userId>@AAAA-MM-DD[,…]`, falla cerrado (HF-3). Solo temporal; se borra al terminar |

### Crons

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `CRON_SECRET` | P | — (**obligatoria en P** desde CF4: sin ella el deploy no arranca) | Martin | **sí** | `openssl rand -hex 32`. Vercel lo manda como `Authorization: Bearer` |

`vercel.json` tiene **2 crons** (solo corren en Production; en Hobby disparan dentro de la hora indicada):

| Ruta | Schedule (UTC) | Hora AR | Qué hace |
| --- | --- | --- | --- |
| `/api/cron/daily` | `0 11 * * *` | 08:00 | Cobros de la suscripción, invitaciones vencidas, recordatorios de prueba, resumen de salud (60 s) |
| `/api/cron/whatsapp` | `0 21 * * *` | 18:00 | Recordatorios de WhatsApp del día siguiente, re-drenado de la cola, sync de plantillas y calidad (60 s). Con `WHATSAPP_MODE=off` no hace nada |

Sin `Bearer` correcto → **401**; sin `CRON_SECRET` en Production → **503** (`lib/cron-auth.ts`). Desde CF4 (M4) el boot de
Production no arranca sin ella (`REQUIRED_IN_PRODUCTION`), así que el 503 solo se ve fuera de Vercel.

### Mercado Pago: checkout legado (cuenta de la plataforma)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `MP_ACCESS_TOKEN` | P | sin setear | Martin | **sí** | Token de la **plataforma**. Desde T6 lo usa la suscripción con `SAAS_BILLING_MODE=mp` (obligatorio ahí) |
| `MP_PUBLIC_KEY` | P | sin setear | Martin | no | — |
| `MP_WEBHOOK_SECRET` | P | — | Martin | **sí** | Obligatoria si hay `MP_ACCESS_TOKEN`; sin ella el webhook da 503. Firma también la rama SaaS (`?scope=saas` y preapproval) |
| `TURNERO_CHECKOUT` | — | **sin setear** | — | no | Deprecada (T5): ya no la lee nadie; `platform` solo loguea un aviso |

### Mercado Pago Connect (cobros online con la cuenta del vendedor, T5)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `MP_CONNECT_MODE` | P Pv L | `off` | Martin | no | `off`/`fake`/`sandbox`/`live`. `fake` en Vercel frena el boot. `sandbox`/`live` en P exigen las de abajo |
| `MP_OAUTH_CLIENT_ID` / `MP_OAUTH_CLIENT_SECRET` | P | sin setear | Martin | secret **sí** | De la app de MP con OAuth + PKCE ([EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md)) |
| `MP_CONNECT_WEBHOOK_SECRET` | P | sin setear | Martin | **sí** | Obligatoria con firma `required` |
| `MP_CONNECT_WEBHOOK_SIGNATURE` | P | `required` | Martin | no | `fetch-only` solo si el sandbox (S3) lo pide |
| `SECRET_BOX_KEYS` | P Pv (distintas) | sin setear (en L hay clave dev; en Vercel no sella) | Martin | **sí** | `k2:<b64 32 B>,k1:<b64 32 B>`, la primera sella. Sella tokens de MP y de WhatsApp. Se rota con `scripts/secret-box-rotate.ts --store=mp\|wa\|all`. **Cargarla antes del push** |

### Suscripción SaaS (T6, MPS)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `SAAS_BILLING_MODE` | P | `off` | Martin | no | `off` → `manual` → `mp` ([EXTERNAL-CONFIG §0.14](EXTERNAL-CONFIG.md)). `mp` exige `MP_ACCESS_TOKEN` |
| `SAAS_BILLING_TRANSFER_INFO` | P | sin setear (no se ofrece «Informar pago») | Martin | no | Alias, CBU, titular y CUIT (≤ 500). Antes de `manual` |
| `MP_MIN_DEBIT_CENTS` | P | sin setear (= 1500, $ 15) | Martin | no | Entero en centavos; un valor roto frena el deploy |
| `SAAS_MP_CHECKOUT_NOTIFY` | P | `scope` | Martin | no | `panel` = sin `notification_url` por preferencia (solo si el sandbox lo pide) |

### WhatsApp (T6)

| Variable | Scope | Default seguro | Quién | Secreta | Nota |
| --- | --- | --- | --- | --- | --- |
| `WHATSAPP_MODE` | P Pv L | `off` | Martin | no | `off`/`fake`/`sandbox`/`live`. `fake` en Vercel frena el boot; `live` en Preview se lee `off`. `sandbox`/`live` en P exigen las 4 de abajo + `SECRET_BOX_KEYS` |
| `WHATSAPP_APP_ID` | P | sin setear | Martin | no | App de Meta (separada de la de Facebook Login) |
| `WHATSAPP_APP_SECRET` | P | sin setear | Martin | **sí** | Firma el webhook (`X-Hub-Signature-256`) |
| `WHATSAPP_CONFIG_ID` | P | sin setear | Martin | no | Configuración de Embedded Signup v4 |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | P | sin setear | Martin | **sí** | ≥ 32 caracteres (`openssl rand -hex 32`) |
| `WHATSAPP_GRAPH_VERSION` | P | `v23.0` | Martin | no | `vNN.0`; se sube a mano, sandbox antes |
| `WHATSAPP_SIGNUP_FEATURE` | P | sin setear | Martin | no | `whatsapp_business_app_onboarding` (coexistencia), después del sandbox |

### Solo local o solo scripts (nunca en Vercel)

| Variable | Dónde | Nota |
| --- | --- | --- |
| `KINESOFT_ALLOW_DEMO_ACTOR` | `.env.local` | Bypass de login local. 🚫 **Nunca en prod** |
| `ALLOW_DEV_REMOTE_SUPABASE` / `ALLOW_DEV_REMOTE_DB` | línea de comando | Overrides de `npm run dev` (`scripts/dev-safe.mjs`) |
| `PERF_TIMING` / `PERF_TIMING_IDLE_MS` | línea de comando | Server-Timing de diagnóstico (`lib/server-timing.ts`) |
| `POOLER_HOST` / `POOLER_PORT` | `.env.local` | Solo `tests/helpers/pooler.ts` (`npm run test:pooler`) |
| `KINESOFT_CONFIRM_PROD` | línea de comando | `<ref>` que exigen los scripts que van a prod (`assertSafeTarget`) |
| `QA_EMAIL_BASE` / `QA_PASSWORD` | `.env.prod.local` | `scripts/qa-tenants.ts` (historico/PUSH-DIA F2) |
| `CI` | CI | Lo lee `next.config.mjs` |

## Setup de prod que va una sola vez (Martin)

### 1. Roles de la base (OPS-3; plan §31.6, después del push de CF4)

**Hoy** prod entra como el dueño (`postgres`, BYPASSRLS) por las dos conexiones: la RLS no protege nada y la única
barrera es el `where: { tenantId }` de cada action. Si `DATABASE_URL_SERVICE` no está en Vercel, `prismaService` cae a
`DIRECT_URL` (`lib/db.ts`). El cambio pasa la app a `kinesoft_app` (NOBYPASSRLS) y el canal sin Actor (turnero, webhook
de MP, cron, Plataforma) a `kinesoft_service` (BYPASSRLS, sin ser dueño). No toca datos. Horario tranquilo; cada paso
con su verificación, y no se sigue si la verificación no da.

1. **Foto de antes:** `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --roles` (solo lectura, tx READ ONLY) y
   pegar la salida en el chat. Antes del cambio lo esperado es FAIL en «existen» y SKIP en lo que depende de los roles;
   tienen que dar PASS «RLS ENABLE + FORCE en las tablas con tenantId» y anotar `max_connections`.
2. **Passwords:** `openssl rand -hex 24` (dos, una por rol), al gestor de contraseñas. **`-hex` y no `-base64`:** `/`,
   `+` y `=` rompen las URLs de conexión.
3. **Crear o rotar los roles** con **psql** (no el SQL Editor de Supabase: el archivo usa variables de psql) y la
   conexión del dueño, **después** de `migrate deploy`. Re-correrlo rota las passwords.

   ```bash
   set -a; . ./.env.prod.local; set +a
   APP_PW="$(openssl rand -hex 24)"; SVC_PW="$(openssl rand -hex 24)"
   psql "${DIRECT_URL%%\?*}" -v app_password="$APP_PW" -v service_password="$SVC_PW" -f prisma/roles.supabase.sql
   ```

   (`${DIRECT_URL%%\?*}` le saca los parámetros de Prisma como `?schema=public`, que psql rechaza.)
4. **Foto de después:** `--roles` de nuevo → **todo PASS** (los dos roles con sus atributos, GRANT sobre todas las
   tablas y secuencias, default privileges para el dueño que corre las migraciones, RLS). Un FAIL nombra la tabla.
5. **Primero el canal service.** Vercel → Production: `DATABASE_URL_SERVICE` =
   `postgresql://kinesoft_service.<ref>:<SVC_PW>@<host del pooler>:6543/postgres?pgbouncer=true&connection_limit=1` →
   redeploy. `/plataforma/sistema` → «Base de datos» tiene que decir «Rol del canal service: kinesoft_service ·
   BYPASSRLS» y «Conexión del canal service: OK». Smoke: turnero público (reservar y cancelar), un cron con el secreto
   (`curl -H "Authorization: Bearer $CRON_SECRET" https://<dominio>/api/cron/daily`), Plataforma (consultorios,
   sistema).
6. **Después la app.** `DATABASE_URL` =
   `postgresql://kinesoft_app.<ref>:<APP_PW>@<host del pooler>:6543/postgres?pgbouncer=true&connection_limit=3` →
   redeploy. Sistema: «Rol de la app: kinesoft_app · RLS aplicada». Smoke **por rol** (Titular, profesional,
   Secretaria): agenda, pacientes, ficha, caja, configuración, sala.
7. **Quedan con el dueño:** `DIRECT_URL` (lo usa `migrate deploy` en el build) y `.env.prod.local` (los scripts
   `create-tenant` / `set-platform-admin` y los `db:prod:*` lo necesitan).

**Vuelta atrás:** promover el deploy anterior en Vercel (Deployments → el previo → Promote), o volver la variable al
valor anterior + redeploy. No toca datos ni roles; los roles pueden quedar creados.

Los `ALTER DEFAULT PRIVILEGES` cubren tablas futuras **solo si las crea `postgres`** (el que corre `migrate deploy`):
el `--roles` lo verifica por dueño. Ensayo local del canal service como no-superusuario: `prisma/roles.local.sql`
crea también `kinesoft_service` y `npm run test:integration:service` corre la integración con `DATABASE_URL_SERVICE`
apuntando a ese rol.

### 2. Buckets de Storage (privados)

`exercise-media`, `patient-files`, `practice-assets`, `patient-documents` y `billing-receipts`, todos **privados**
(URLs firmadas). Límites y tipos en [EXTERNAL-CONFIG §0.6 y §0.11](EXTERNAL-CONFIG.md); el `--pre` del precheck revisa
los cuatro que usa el código nuevo.

### 3. Superadmin de plataforma

`UserProfile.isPlatformAdmin` se marca en la base con `scripts/set-platform-admin.ts` y la conexión owner (sin fallback a
localhost; prod exige `KINESOFT_CONFIRM_PROD=<ref>`):

```bash
DATABASE_URL="<owner>" KINESOFT_CONFIRM_PROD=<ref> npx tsx scripts/set-platform-admin.ts vos@ejemplo.com
DATABASE_URL="<owner>" KINESOFT_CONFIRM_PROD=<ref> npx tsx scripts/set-platform-admin.ts alguien@x.com --revoke
DATABASE_URL="<owner>" KINESOFT_CONFIRM_PROD=<ref> npx tsx scripts/set-platform-admin.ts --list
```

## Reset de la base

- **Local:** `npm run prisma:reset` (solo Martin).
- **Prod:** se reseteó **una sola vez**, el 29/30-oct ([historico/RESET-PROD](historico/RESET-PROD.md)), cuando solo tenía
  datos demo. Desde ahí tiene un cliente vivo: **no hay más reset**. Nunca `prisma/seed.ts` (es demo y aborta contra una
  base remota).

## Flujo de deploy

```
local (Docker, .env.local) → gate → commit (Martin) → prod precheck --pre → backup → db:prod:deploy
  → precheck --post → push main (Martin; ff desde la rama de trabajo, después develop) → Vercel Production:
     prisma migrate deploy (no-op) → prisma generate → next build → vivo → smoke
```

Sin staging (OPS-0 queda opcional). Las migraciones siempre aditivas (expand/contract). Historia de los deploys de
B-pre (01-oct) y BO (14-oct): [MIGRACIONES-RUNBOOK «Deploy de BO» y Apéndice](MIGRACIONES-RUNBOOK.md).

### Guard de Preview (OPS-1c)

`lib/env.ts` hace **fallar el build de Preview** (`VERCEL_ENV=preview`) si `DATABASE_URL`, `DIRECT_URL`,
`DATABASE_URL_SERVICE` o `NEXT_PUBLIC_SUPABASE_URL` contienen `PROD_SUPABASE_REF`. En las URLs de base mira el host
**y el usuario**: en el pooler de Supabase el host es compartido y el ref va en `postgres.<ref>`. El error nombra la
variable, nunca la URL. Production, Development y local no se miran (Production apunta a prod a propósito).

- Sin `PROD_SUPABASE_REF` en Preview: solo `console.warn` en el log del build (el guard queda apagado).
- Un ref con forma inválida (no 15-40 `[a-z0-9]`) frena el Preview: un valor roto apagaría el guard en silencio.
- Si un Preview sale rojo por esto: el scope Preview de esa variable apunta a prod → cambiala (staging u otro proyecto)
  y redeployá. No se saltea borrando `PROD_SUPABASE_REF`.

### Pooler en modo transacción (OPS-1b)

Prod va por el pooler de transacción (6543, `pgbouncer=true&connection_limit=3`); `migrate deploy` necesita sesión
(`DIRECT_URL` al 5432). Para reproducirlo en local: `docker compose --profile pooler up -d pgbouncer` (127.0.0.1:6433)
y `npm run test:pooler` (los dos roles: GUC de `runWithRls`, advisory locks, `SET LOCAL`, `transaction_read_only`).
`npm run diagnose:db` (solo lectura; otro entorno: `npx dotenv -e <archivo> -- npx tsx scripts/diagnose-db.ts`) muestra
por cada URL el rol, si saltea RLS, el modo de pool y avisos (6543 sin `pgbouncer=true`, `DIRECT_URL` en 6543, sin
`connection_limit`). Nunca imprime la contraseña.
