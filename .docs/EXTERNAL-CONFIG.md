# Consultorio Online — Configuración externa (servicios del dueño)

> El producto se llama **Consultorio Online** desde PV (27-oct); «KineSoft» queda solo como nombre del repo y del código.

> **Qué es este documento.** Los servicios de terceros que dependen **exclusivamente del dueño del
> proyecto** — no se resuelven con código. Separado de la auditoría técnica para que ninguno de los
> dos se pierda entre el otro (spec 3.5 del [ENGINEERING-MANUAL.md](ENGINEERING-MANUAL.md)). Cada
> integración del lado del código está construida con **fallback no-op** y se "prende" con un flag
> cuando el dueño completa su parte (patrón listo-para-activar) — sin rework técnico en ese momento.
>
> **Cómo usarlo:** el campo **Gate de activación** es la env var / flag que enciende la integración.
> El campo **Bloquea** dice qué ítem del checklist de corte a producción depende de esto.

Estado: 🔴 pendiente · 🟡 en progreso · 🟢 hecho.

> **Salida a prod del 26-nov (CF6 + CF6d + GA + WA2, M36 → M42d):** la lista de consolas de Martin (antes del push) y de
> verificaciones (después) está en [§0.26](#salida-ga-26nov), y GA4 / Search Console / Bing en [§0.25](#ga4-gsc). Lo de abajo
> (estado al 17-nov) es el historial de los pendientes anteriores.
>
> **Estado al 17-nov-2026.** Prod viva con un cliente desde el reset del 29/30-oct ([historico/RESET-PROD](historico/RESET-PROD.md));
> el Bloque C está en prod desde el 16-nov (push único M25…M33b, `origin/main` = `f843f84`). Ya están hechos el dominio,
> Resend con `EMAIL_FROM` (el build de Production los exige desde HD-6), la URL Configuration de Supabase, los buckets
> privados, la Data API, `CRON_SECRET` en Vercel (desde el 16-oct; obligatorio desde CF4), `SECRET_BOX_KEYS`, el realtime
> (`REALTIME_DRIVER=supabase`), el catálogo y el superadmin. Con el P0 del push del 16-nov quedaron hechos también
> **Node 22.x** en Vercel, las **VAPID** (§0.17) y el bucket `exercise-media` (privado, `image/jpeg` e `image/png`, 2 MB;
> §0.21). **Pendiente de Martin, en este orden:**
> 0. **`CRON_SECRET` + `CRON_HOURLY_URL` en GitHub Actions** (§0.20): es el P6 del push del 16-nov. Sin los dos, el aviso
>    del mismo día del portal no sale (el resto anda).
> 1. **Roles de base** (§3 y [DEPLOYMENT «Setup de prod» §1](DEPLOYMENT.md)): el código ya está en prod; falta el cambio
>    de consola.
> 2. **Mercado Pago Connect** sandbox → `live` (§0.12).
> 3. Sentry (§5) → Google OAuth (§8) → `SAAS_BILLING_MODE=manual` cuando quiera cobrar (§0.14) → WhatsApp (§0.13,
>    después del push único, con el checklist de WA2) → TV real (§0.15). **Upstash (§4): diferido por Martin el 09-nov; el 26-nov pasó a recomendado antes de abrir el alta (D-GO-3, §0.26).**
> 4. **MB2** (§0.19), **F2**, **F1** (§0.21) y **Bloque C**: en prod desde el 16-nov; nada nuevo en consolas. Falta el QA en
>    dispositivos reales y confirmar `NEXT_PUBLIC_APP_URL` y el 308 de `kinesoft.vercel.app` si no quedaron hechos en el P0.
>    - El link del cargo por ausencia de BC3 usa la conexión de Mercado Pago que ya existe (§0.12). Es un LINK FREE con
>      `feeId`, con la cuenta del profesional o la del consultorio, y el mismo webhook.
>    - El mail del cargo (`booking_fee_patient`) sale por Resend como los demás (§0.4).
>    - Con `MP_CONNECT_MODE=off` el cargo existe igual y se cobra a mano en Recepción.
> 5. **PP** (§0.20): antes de prender el código del portal (`PORTAL_AUTH_MODE=otp`), «Email OTP Length» = 8 y el rate
>    limit de «token verifications» en Supabase, Google y Meta, y `diagnose-auth` S13-S19 en verde (Node 22 ya está).
> 6. **CF6 + CF6d** (plan §36 y §37: CF6a, CF6b, CF6c y CF6d ✅ en `develop` el 17/18-nov; un solo push con M36 → M40,
>    [RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6)). **Antes del push, los tres (decididos por Martin el
>    18-nov, plan §37.2):**
>    - **`PLATFORM_INBOX_EMAIL` en Vercel › Production** (fila abajo). Desde CF6c, en Production «Suprimir» se niega con
>      `no_inbox` si falta: es la casilla de la constancia de cada supresión (ZA-3 de CF6c; el rechazo queda).
>    - **Ampliar el bucket `exercise-media`** a los 7 tipos del catálogo y 50 MB (§0.21, P0-DOC2-H1): sin eso, la media del
>      catálogo de Plataforma que no sea JPEG/PNG de ≤ 2 MB no sube.
>    - **`pg_dump` 17 en el `PATH`** para el `--pre` y el backup de la ventana (P0-PRE-H4):
>      `export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"`.
>    - CF6d no suma variables ni consolas: M40 es solo base y la «Nota del consultorio» no sale por ningún canal externo.
>    - **Legales, pendiente de Martin:** los datos de `LEGAL_ENTITY` (razón social o nombre, CUIT, domicilio legal,
>      confirmar la jurisdicción, inscripción de la base en la AAIP si existe, retención y protección de los backups de
>      Supabase y de las copias locales; Anexo E de [LEGALES-ABOGADO.md](LEGALES-ABOGADO.md)) y mandarle al abogado ese
>      informe (versión final del 18-nov, preguntas A1-A25). Con su OK, push A «publicación» (texto final, `announced`,
>      `LEGAL_ENTITY`) y el aviso desde Plataforma › Legales; ≥ 15 días después del aviso completo, push B «vigencia»
>      (`LEGAL_VERSION` y el borrado de fichas). Ninguno toca consolas.
> 7. **GA** (plan §38, 19-nov): las consolas de ENT-1 W0 (staging, Vercel y Supabase Pro, Sentry, monitor, `main`
>    protegida, Upstash, Mercado Pago de staging y Talo) van en el orden de [ENT-0 §4](plannings-claude/ga-ent0-auditoria.md).
>    **Corrida 6 (OFE y SIT, M41/M42/M42b):** después del deploy, revisar Plataforma › Precios (los 30 días de Individual,
>    los precios de lista y la etapa anual ya los carga M42d); detalle en [§0.22](#ga-c6).
>    **Corrida 7 (SET, sin migración nueva):** antes del push, `diagnose-auth` S20..S28 contra Supabase y «Secure password
>    change» apagado (S22); si S20 o S21 fallan, el cambio de email no sale. Detalle en [§0.23](#ga-c7).
>    **Tanda WA2 (M42c y M42d, WhatsApp v2, teléfonos, precios y `/condiciones`):** antes del push, `WHATSAPP_MODE=off`,
>    `SAAS_BILLING_MODE=off` y el abogado (A19-A25); después del push, Meta con el checklist de [§0.13](#whatsapp).
>    Detalle en [§0.24](#ga-wa2).
>
> Las guías viejas del día del push (T3-T7) y del reset quedaron en [historico/](historico/PUSH-DIA.md).

---

### 0. Bloque A0 — chequeos y tareas del dueño (2026-09-29) 🟢 (superado por el reset del 29/30-oct; quedan vigentes el `--roles` del punto 4 y A0d, staging opcional)

Antes de cualquier migración nueva. Anotá acá los resultados (sin valores secretos).

**A0a · chequeos (solo lectura, salvo el backup):**
1. **Backup:** crear `.env.prod.local` (ver MIGRACIONES-RUNBOOK §0) y `npm run db:prod:backup`. En Supabase →
   Database → Backups: plan, backups diarios, PITR.
2. **Migraciones:** `npm run db:prod:status` + la query de `_prisma_migrations` (RUNBOOK §2) + el último build de
   Production en Vercel.
3. **Vercel → Environment Variables:** qué scopes tienen `DATABASE_URL`, `DIRECT_URL`, `DATABASE_URL_SERVICE`,
   `SUPABASE_SERVICE_ROLE_KEY`, `MP_*`, `NEXT_PUBLIC_APP_URL`. **¿El scope Preview apunta a la DB de prod?**
   Settings → Git (¿se buildean previews de `develop`/`feat/*`?) y Deployment Protection de los previews.
4. **Roles:** `npm run db:prod:precheck -- --roles` (solo lectura). Crearlos o rotarlos con `prisma/roles.supabase.sql`
   por psql: runbook en [DEPLOYMENT «Setup de prod» §1](DEPLOYMENT.md).
5. **Tenant vivo:** `SELECT slug, name, plan FROM "Tenant" ORDER BY "createdAt";` — ¿existe `movare`,
   `demo-kinesoft` o `test-%`?
6. **Servicios:** `SELECT name, "durationMin", "maxConcurrent" FROM "Service" WHERE "tenantId" = '<vivo>';` — si
   Osteopatía está en `NULL` (ilimitado), pasarla a 1 desde Configuración.
7. **Turnero público:** ¿está en uso? ¿hay reservas PENDING viejas?
8. **Supabase Auth:** JWT expiry y reuse interval, ¿Custom SMTP?, Site URL + Redirect URLs, plantillas; policies de
   `storage.objects` para `patient-files`/`exercise-media` (¿existen los buckets? ¿privados?).
9. **Screenshot borrado** (en el historial desde `eb0ee8b`): si tiene PHI del cliente, decidir purgar el historial.
10. ¿Alguna vez se corrieron `prisma/seed.ts`, `seed-sprint13` o `seed-santiago` contra prod?

**A0d · Staging aislado:**
1. Proyecto Supabase **staging** (o Branching): DB + Auth + Storage propios, buckets privados.
2. Vercel → env del scope **Preview** → staging (DB, Supabase URL/keys) y MP en **sandbox**.
3. Deployment Protection (Vercel Authentication) en los Previews.
4. `.env.local` (dev) → Auth/Storage de **staging** (hoy dev crea usuarios y gasta la cuota de SMTP de prod).
5. En staging: `migrate deploy` + `roles.supabase.sql` con passwords propios. Catálogo sí; **nunca** el seed demo.
6. Verificar: el log de un Preview dice `[vercel-build] skip migrate (VERCEL_ENV=preview)` y la app conecta a
   staging.

### 0.1 Bloque A3 — tareas del dueño **antes de desplegar A3** (30-sep-2026) 🔴

El código de A3 está completo (A3a, A3b y A3c; Bloque A cerrado el 30-sep). **Desde IAM (14-oct) el SMTP propio
en Supabase y las plantillas de Supabase ya no hacen falta:** la app manda los mails por Resend y arma sus propios links
(ADR-007). Los puntos 1-3 originales (Custom SMTP, plantillas con `token_hash`, URL Configuration) se reemplazan por
**§0.4**. Siguen vigentes:

4. **"Confirm email" ON** (Authentication → Providers → Email): el signup crea la cuenta sin confirmar con
   `generateLink(signup)` y el login rechaza un email sin confirmar (`email_not_confirmed`); con la opción OFF GoTrue
   deja entrar sin verificar.
   - **"Secure password change" OFF** (misma pantalla). Si está ON, `updateUser({ password })` exige un nonce
     por mail y fallan el `/reset` de A3c y «Cambiar contraseña» de Seguridad (GA SET; lo verifica `diagnose-auth` S22, §0.23).
5. **Upstash Redis** en **sa-east-1**, una DB para **prod** y otra para **staging** (§4). Las claves ya llevan
   prefijo por entorno, pero bases separadas evitan que un QA agote la cuota de prod.
6. **`SENTRY_DSN`** (§5) en Production y en Preview/staging, scope **build + runtime**.
7. **Vercel → Settings → Environment Variables → "Automatically expose System Environment Variables" ON.** CSP,
   HSTS y `allowedOrigins` se calculan en el build con `VERCEL_ENV`; sin esto, Production se buildea como si no
   fuera Production (sin HSTS, con localhost en `allowedOrigins`).
8. *(Opcional)* Registrar el dominio en **hstspreload.org** si se quiere el preload real (el header ya lo
   declara; salir de la lista tarda meses: hacerlo solo con el dominio definitivo).

### 0.2 B-pre — tareas del dueño (01-oct-2026) 🟢 (catálogo cargado en el reset; el curado del punto 3 queda a gusto)

B-pre **no suma servicios externos, env vars ni configuración de consola**. Lo único del dueño, además del deploy
(MIGRACIONES-RUNBOOK §2.2):

1. **Confirmar que `DIRECT_URL` en Vercel (Production) es el owner** (`rolsuper` o `rolbypassrls`): el backfill de
   `agenda_foundations` corre con `row_security = off` y, sin BYPASSRLS, la migración falla a propósito.
2. **Import del catálogo global** (staging primero, después prod): backup → dry-run → `--apply` → dry-run = 0
   cambios → Plataforma → Catálogo → Importaciones → "Refrescar catálogo". Comandos en MIGRACIONES-RUNBOOK §2.2
   paso 6. Usa `.env.prod.local` (owner) y `KINESOFT_CONFIRM_PROD=<project-ref>`.
3. **Curado inicial en Plataforma** (cuando quiera, no bloquea): las 37 siglas ambiguas sin alias, los planes
   Sancor 1000/1500 y las especialidades de Mendoza (AUDIT §2 "Hallazgos de B-pre").

Mails: desde IAM no hace falta SMTP propio en Supabase; lo que hace falta es Resend con dominio propio (§0.4).

### 0.3 SV — tareas del dueño (Sala de Espera en vivo, 14-oct-2026) 🟢

> **16-oct:** prendido en prod (`REALTIME_DRIVER=supabase`, V1-V7 11/11). **18-oct:** la agenda no entraba en vivo por
> un `\n` al final del secreto en Vercel (H-RT1); Martin lo re-pegó y HF-1a lo recorta. Pendiente: el QA de §0.8.

SV suma **tres variables** y configuración de consola de Supabase. No bloquea el deploy (prod arranca con
`REALTIME_DRIVER=off`, idéntica a SR); bloquea **prender** la sala en vivo. Todo en **§3.1** (abajo):

1. **R1-R4** en staging y prod (solo lectura + R4 en la consola): `realtime.messages`, policies, Data API, tipo de
   clave JWT (crear una HS256 si no hay), «Allow public access» OFF.
2. Variables `REALTIME_DRIVER`, `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_KID` en Vercel.
3. **V1-V7** en staging con `scripts/realtime-verify.ts`; recién después, prod en `supabase`.

### 0.4 IAM — Mails (Resend) y Auth de Supabase (14-oct-2026) 🟢 (hecho en el reset: [historico/RESET-PROD](historico/RESET-PROD.md) A1-A3)

Desde IAM **la app manda todos los mails y Supabase solo emite tokens** (ARCHITECTURE ADR-007). Orden:

1. **Dominio propio en Vercel** (§2) y `NEXT_PUBLIC_APP_URL` = ese dominio (Production). Los links de los mails salen
   de esa variable: con un valor local, en Production el mail sale `blocked`.
2. **Resend**: agregar el subdominio de envío `mail.<dominio>` y cargar en el DNS los registros que da Resend: **DKIM**
   (CNAME/TXT), **SPF** (MX + TXT del subdominio) y **DMARC** (`_dmarc.mail.<dominio>` TXT, arrancar con `p=none`).
   Esperar «Verified».
3. **Variables en Vercel** (Production; en Preview no hacen falta: Preview siempre cae a `log`):

   | Variable | Valor | Nota |
   |---|---|---|
   | `RESEND_API_KEY` | key de Resend con permiso de envío | server-only, nunca `NEXT_PUBLIC_` |
   | `EMAIL_FROM` | `Consultorio Online <no-reply@mail.<dominio>>` | el remitente sale como «Consultorio X vía Consultorio Online» |
   | `EMAIL_REPLY_TO` | opcional | Reply-To por defecto si el emisor no pasa uno |
   | `EMAIL_TRANSPORT` | **no cargar en prod** | solo pesa fuera de Production: `mailpit` en local, `resend` para el script |

   **Sin `RESEND_API_KEY` o `EMAIL_FROM` en Production el build FALLA** (obligatorias desde HD-6, `lib/env.ts:560-575`,
   `REQUIRED_IN_PRODUCTION`); recién fuera de Production (Preview, CI, local) la app arranca sin ellas y los mails van a `log`.
   *(Superado el 26-nov: esta línea decía «arranca igual, con warning»; eso era de antes de HD-6.)*
4. **Supabase → Authentication → URL Configuration** (prod):
   - **Site URL** = el dominio real (`https://www.consultorio-online.com`, el host canónico). Nunca localhost.
   - **Redirect URLs**: `<APP_URL>/auth/callback**`, `<APP_URL>/auth/confirm**`, `<APP_URL>/invite/**`,
     `<APP_URL>/portal/**`, `<APP_URL>/reset`, `<APP_URL>/onboarding`.
   - Solo **Google OAuth** depende de la Site URL y de esta lista (`/auth/callback`). Los links de mail los arma la app.
5. **Plantillas de Supabase** («Invite user», «Confirm signup», «Reset password», «Magic link»): **la app ya no las
   usa** (no llama `inviteUserByEmail`, `auth.signUp`, `resetPasswordForEmail` ni el magic link de Supabase). No hace
   falta editarlas ni configurar Custom SMTP. Los links viejos con `token_hash` que hayan quedado en buzones siguen
   funcionando en `/auth/confirm`.
6. **Diagnóstico** (los corre Martin, nunca imprimen secretos):
   - Mail: `scripts/diagnose-email.ts` recorre el `sendEmail` real y dice en qué escalón se corta.
     ```bash
     # local con mailpit
     EMAIL_TRANSPORT=mailpit npx tsx --conditions=react-server scripts/diagnose-email.ts --to vos@ejemplo.com --all
     # Resend de verdad (manda un mail REAL; exige --confirm)
     RESEND_API_KEY=… EMAIL_FROM="Consultorio Online <no-reply@mail.<dominio>>" EMAIL_TRANSPORT=resend \
       npx tsx --conditions=react-server scripts/diagnose-email.ts --to vos@ejemplo.com --url https://<dominio> --confirm
     ```
   - Auth: `scripts/diagnose-auth.ts` verifica contra Supabase real los supuestos del fake de GoTrue
     (`tests/helpers/gotrue-fake.ts`). **Importan sobre todo S4** (magic link a un email sin cuenta la crea), **S6**
     (signup sobre cuenta sin confirmar re-emite sin password), **S7** (invite), **S8** (mínimo de contraseña) y **S11**
     (`emailConfirm:false` no des-confirma). Crea y borra solo sus propias cuentas; no manda mails.
     ```bash
     npx dotenv -e .env.prod.local -- npx tsx --conditions=react-server \
       scripts/diagnose-auth.ts --email diag+auth@<dominio> --confirm=<project ref>
     ```
     Sale con código 1 si algún supuesto da FAIL: avisar (se corrige el fake y el puerto, no el test).
7. **Local:** mailpit (`docker compose --profile mail up -d mailpit`, UI en http://localhost:8025) y
   `EMAIL_TRANSPORT="mailpit"` en `.env.local`. Sin eso, los mails de dev quedan en el log.

### 0.5 BO — Back-office, MFA, cron y mantenimiento (14-oct-2026) 🔴

Orden del deploy en [MIGRACIONES-RUNBOOK «Deploy de BO»](MIGRACIONES-RUNBOOK.md). Variables nuevas (Vercel → Production;
vacías = default; cambiar cualquiera pide **redeploy**):

| Variable | Default | Cuándo cambiarla |
|---|---|---|
| `TENANT_ACCESS_ENFORCEMENT` | `banner` (`off` \| `banner` \| `enforce`) | `banner`: la prueba vencida o el impago solo muestran la banda; suspender y dar de baja desde /plataforma **sí** cortan. `enforce`: el consultorio vencido (después de la gracia de 7 días de prueba o 10 de impago) queda en **solo lectura** (nunca se bloquea leer). `off`: interruptor de emergencia (ni la suspensión corta). Pasar a `enforce` cuando decidas cobrar de verdad |
| `PLATFORM_MFA_ENFORCEMENT` | `off` (`off` \| `enforce`) | `enforce` después de enrolarte (pasos abajo). Desde PL-2 queda en `off` (§20.5.5): la 2FA es por usuario y «Entrar como soporte» ya no la exige |
| `MAINTENANCE_MODE` | `off` (`off` \| `on`) | `on` + redeploy para cerrar la app con 503 durante una migración larga. Sin bypass para superadmin; Mercado Pago, `/api/health` y los crons siguen. Probar el rewrite una vez en un Preview |
| `MAINTENANCE_MESSAGE` | vacía | Una línea que ve **cualquiera** en `/mantenimiento` (máx. 280): nada interno |
| `CRON_SECRET` | — | Cargarla ya: `openssl rand -hex 32`, solo Production. Vercel la manda como `Authorization: Bearer` a los crons; sin ella responden 503 y no corren |
| `RESEND_API_KEY` / `EMAIL_FROM` / `EMAIL_REPLY_TO` | — | Ya documentadas en §0.4. BO suma mails: activación del titular, link de acceso, «soporte entró», recordatorio de prueba, resumen diario de salud y pedido de export. Sin Resend, el alta de consultorio muestra el link para copiar |

**MFA de superadmin (Supabase TOTP; PL-2: la 2FA por usuario está en `/cuenta/seguridad`, ADR-017):**
1. Supabase → Authentication → **Multi-Factor** → TOTP **habilitado** (viene así por defecto; si está apagado, enrolar
   da error en pantalla).
2. Deploy con `PLATFORM_MFA_ENFORCEMENT` en `off`.
3. Cada superadmin entra a **`/plataforma-mfa/configurar`**, escanea el QR con su app de autenticación y confirma con un
   código.
4. Probar **`/plataforma-mfa/verificar`** (cerrar sesión, volver a entrar, poner el código).
5. `PLATFORM_MFA_ENFORCEMENT=enforce` + redeploy. Desde ahí `/plataforma` pide el código al entrar y otra vez (cada 10
   min) para acciones de riesgo: suspender/dar de baja/cambiar slug, cortar acceso, transferir titular, deshabilitar
   usuarios, dar superadmin, entrar como soporte, pedir export.
6. **Recuperación** si se pierde el teléfono: `PLATFORM_MFA_ENFORCEMENT=off` + redeploy y volver a enrolar, o borrar el
   factor en Supabase → Authentication → Users → el usuario → MFA factors.
7. La CSP de `/plataforma` es bloqueante: la toolbar de Vercel no aparece ahí en los Preview (es esperado).

**Con `PLATFORM_MFA_ENFORCEMENT=off` (el default desde PL-2), PL-Z:** las acciones de **riesgo alto** de Plataforma
(suspender/dar de baja, cambiar slug, cortar acceso, transferir titular, permisos y «¿Atiende?» de un equipo,
deshabilitar usuarios, link de acceso, dar superadmin, reset de 2FA, entrar como soporte, pedir export, cobros, precios y
cambiar de plan; `PLATFORM_ACTIONS` en `lib/platform-actor.ts`) piden igual el código de la **2FA por usuario** del superadmin (`/cuenta/seguridad`,
ventana de 10 min). **Cada superadmin tiene que activarla** antes de operar: sin 2FA activa, la acción pide activarla y no
corre. Un superadmin no puede resetear la 2FA de otro superadmin (recuperación: pasos 6 o Supabase → Users → MFA factors).

**Vercel: Hobby vs Pro.**
- Crons: en Hobby corren **una vez por día y a una hora inexacta** dentro de la hora configurada; en Pro, a la hora exacta.
  Solo en Production. Hay **dos**: `/api/cron/daily` a las 11:00 UTC (§0.6) y, desde T6, `/api/cron/whatsapp` a las
  21:00 UTC (§0.13). Los dos piden `CRON_SECRET`, obligatorio en Production desde CF4.
- `maxDuration`: Hobby 60 s (el export del consultorio está en 60 s; uno grande puede cortarse), Pro hasta 300 s
  (subirlo en `vercel.json`). Pro además es el plan para uso comercial (§19.9 del plan).

**Monitor externo:** apuntar un monitor (UptimeRobot o similar) a `GET /api/health` cada 1-5 min: `200 { ok: true }`;
`503` = base caída; `maintenance: true` = cerrado a propósito.

### 0.6 PL-2 — Facebook, comprobantes, crons, cobro y bandeja (15-oct-2026) 🟡 (`CRON_SECRET` y el bucket de comprobantes, hechos)

| Qué | Dónde | Cuándo |
|---|---|---|
| `CRON_SECRET` | Vercel → Production | Ya estaba (§0.5). Lo usan los **dos** crons de `vercel.json`: `/api/cron/daily` (11:00 UTC = 08:00 AR: cobros + invitaciones + recordatorios de prueba + resumen de salud) y, desde T6, `/api/cron/whatsapp` (21:00 UTC = 18:00 AR, §0.13). Las rutas viejas (`/api/cron/trial-reminders`, etc.) quedan solo para dispararlas a mano con el mismo `Bearer` |
| `SAAS_BILLING_MODE` | Vercel → Production | Default `off`: se deploya sin cobrar (no genera cargos ni manda mails de cobro). Pasar a **`manual`** cuando cargues los precios en /plataforma y quieras empezar a cobrar por transferencia. Desde T6, **`mp`** suma débito automático y «Pagar con Mercado Pago» (exige `MP_ACCESS_TOKEN`): orden `off → manual → sandbox S1-S10 → mp`, **§0.14** |
| `SAAS_BILLING_TRANSFER_INFO` | Vercel → Production | **PL-Z (A2).** Texto libre (hasta 500 caracteres) con los datos para transferir: alias, CBU, titular y CUIT. Lo ve el consultorio en Configuración → Facturación. Sin ella **no se ofrece «Informar pago»**: el consultorio no tiene a dónde pagar. **Bloquea pasar `SAAS_BILLING_MODE` a `manual`**: cargarla antes (o en el mismo redeploy). Solo datos de cobro, nada interno |
| `PLATFORM_INBOX_EMAIL` | Vercel → Production | La casilla que recibe los avisos de mensajes de consultorios y de leads de la web. Sin ella los mensajes quedan en /plataforma → Mensajes, pero no llega aviso por mail. **Desde CF6c es obligatoria para suprimir:** recibe la constancia «Supresión ejecutada · pedido <id>» (sin PHI; la lista para repetir supresiones después de un restore, [RUNBOOK](MIGRACIONES-RUNBOOK.md#repetir-supresiones)) y el aviso de cada pedido nuevo desde el portal; en Production, sin ella, «Suprimir» se niega con `no_inbox`. Setearla antes del push de CF6 (redeploy si es después) |
| Bucket **`billing-receipts`** | Supabase → Storage → New bucket | **Privado** (Public bucket apagado), límite 4 MB, tipos `application/pdf, image/jpeg, image/png, image/webp`. Sin policies para `anon`/`authenticated`: la app lo usa con service-role y entrega URLs firmadas de 60 s. Crearlo **antes** de pasar a `manual` (sin bucket, subir un comprobante da error) |

**Facebook (Meta + Supabase), solo si se quiere ofrecer el botón:**
1. developers.facebook.com → crear app → caso de uso **«Autenticar y solicitar datos a usuarios con el inicio de sesión con
   Facebook»**.
2. Inicio de sesión con Facebook → Configuración: **Inicio de sesión con OAuth web** y **Forzar HTTPS** prendidos, **modo
   estricto** para URI de redireccionamiento prendido, URI válida = `https://<ref>.supabase.co/auth/v1/callback`.
3. Permisos: `email` y `public_profile` (sin revisión de Meta para estos dos).
4. Configuración básica: URL de política de privacidad, de condiciones y de **eliminación de datos** (las tres públicas),
   ícono y categoría. Pasar la app a **Live** (en modo desarrollo solo entran los testers).
5. Supabase → Authentication → Providers → **Facebook**: App ID y App Secret. **«Allow users without an email»
   apagado** (si no, Facebook puede entregar un usuario sin email; igual la app lo rechaza con `oauth_no_email`, H-PL2).
6. Verificar: `GET https://<ref>.supabase.co/auth/v1/settings` → `"facebook": true`. Mientras esté en `false`, el botón
   termina en «Ese método de ingreso no está disponible por ahora».
7. La CSP ya permite `www.facebook.com`/`m.facebook.com` en `form-action` y el avatar de `platform-lookaside.fbsbx.com`.

### 0.7 Directorio y PWA (DIR + MB, 16-oct-2026) 🔴

| Qué | Dónde | Cuándo |
|---|---|---|
| `DIRECTORY_MODE` | Vercel → Production | **Sin setear = `off`** (default seguro, DIR-D2): `/profesionales` y `/consultorios/*` dan 404 y sitemap, robots y landing quedan como antes de DIR. `preview`: las rutas responden con `noindex, nofollow`, fuera del sitemap y sin link en la landing (para revisar con el link). `public`: indexables, en el sitemap y con «Buscá un profesional» en la landing. Cualquier otro valor lo rechaza el boot (`lib/env.ts`); en runtime cae a `off`. Se lee en cada request, pero las páginas son ISR: al cambiar de modo, **redeploy** (si no, una ficha ya generada puede seguir sirviéndose hasta 10 min). Pasar a `public` **después** de M11 en prod, de revisar en `preview` y de la **revisión legal del texto de consentimiento** (DIR-D20) |
| `NEXT_PUBLIC_PWA` | Vercel → Production | **Sin setear = prendido**: el workspace y Plataforma registran `/sw.js` (instalable; offline muestra «Sin conexión», nada de datos en caché, ADR-022). `off` es el **interruptor de emergencia** (MB-D6): en la próxima carga desregistra todos los service workers. Es `NEXT_PUBLIC_*`: se inlinea en el build, así que cambiarlo **requiere redeploy** |
| Instalar la app | Teléfono / PC real | QA manual de [QA.md «MB2»](QA.md) (antes «MB»): Android (Chrome «Instalar app»), iOS (Safari → Compartir → «Agregar a inicio»), macOS (Safari «Agregar al Dock» / Chrome) y Windows (Edge/Chrome). La guía de instalación (MB2) se ofrece solo en el host canónico `www.consultorio-online.com` (MB-D9 retirado, 10-nov) |

### 0.8 Tanda A — turnero sin cobro, realtime y 2FA (18-oct-2026) 🔴

Sin migración. Todo es Vercel → Production y **redeploy** al cambiar una variable. Detalle en [AUDIT «Hallazgos de la
Tanda A»](AUDIT.md), [SECURITY §17 y §20.1](SECURITY.md); QA en [QA «Tanda A»](QA.md).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| `TURNERO_CHECKOUT` | Vercel → Production | **Dejarla sin setear.** Desde T5 nadie la lee (el turnero cobra con la cuenta de cada profesional, §0.12); `platform` solo loguea un aviso al boot y otro valor lo frena |
| Holds trabados del turnero | SQL Editor de prod, **solo lectura** | Reservas que quedaron PENDING por el bug de H-TP0 (cada reintento fallaba). Correr la query de abajo y avisar a esos pacientes (el horario ya se liberó a los 30 min). No escribir nada: el agente no toca prod |
| `SUPERADMIN_2FA_BYPASS` | Vercel → Production | Formato `<tu userId>@AAAA-MM-DD` (fecha de vencimiento, inclusive, hora AR; **≤ 30 días**, recomendado 14). El userId es el de Supabase → Authentication → Users. Una entrada mal escrita o a más de 30 días se ignora (log `2fa.bypass_ignored`) y la 2FA sigue pidiéndose. No aplica con `PLATFORM_MFA_ENFORCEMENT=enforce`. Mientras dure, **con tu contraseña sola se opera Plataforma entera**: contraseña única. Cambiar o apagar la 2FA y sumar un factor siguen pidiendo el código. Al terminar, borrarla y redeploy (o dejar que venza: la banda desaparece sola) |
| `SUPABASE_JWT_SECRET` | Vercel → Production | Ya re-pegado por Martin el 18-oct sin Enter al final (H-RT1). Verificar: `/plataforma/sistema` → huella del secreto = la que imprime `scripts/realtime-verify.ts` en local, y «espacios o saltos de línea al borde: no» |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel → Production | Revisar que no tenga salto de línea al final: el server la recorta, pero la copia que el build inlinea en el navegador **no** (se usa como `apikey` del socket). Si se re-pega, redeploy |
| Node 22 en Vercel | Vercel → Settings → General → Node.js Version | 🟢 **Hecho** (P0 del push del 16-nov; queda como referencia). **Obligatorio antes de prender el código del portal (PP, §0.20):** con Node 20 el canje del código falla en silencio. Además, «Probar desde el servidor» de `/plataforma/sistema` necesita el `WebSocket` global de Node 22 (en Node 20 dice «no disponible en este runtime»). Probarlo primero en un Preview, que hoy comparte la DB de prod: solo deploy, sin QA de escritura |
| Skew Protection | Vercel → Settings → Advanced | Opcional, si el plan lo permite: evita el «Hay una versión nueva · Recargá» en pestañas y PWA abiertas durante un deploy |

**Query de holds trabados (solo lectura):**

```sql
-- Reservas del turnero (key `pub:`) que quedaron PENDING más de 30 min y todavía son a futuro.
SELECT t.slug, b.id, b."scheduledFor", b."createdAt", b."guestName", b."guestPhone", b."guestEmail",
       b.status, b."paymentStatus", p.status AS "mpStatus"
FROM "Booking" b
JOIN "Tenant" t ON t.id = b."tenantId"
LEFT JOIN "Payment" p ON p."bookingId" = b.id
WHERE b."idempotencyKey" LIKE 'pub:%'
  AND b.status = 'PENDING'
  AND b."createdAt" < now() - interval '30 minutes'
  AND b."scheduledFor" > now()
ORDER BY b."scheduledFor";
```

### 0.9 Tanda B — guard de Preview y rechazo de Resend (18-oct-2026) 🔴

Sin migración. Detalle en [AUDIT «Hallazgos de la Tanda B»](AUDIT.md) y [DEPLOYMENT «Guard de Preview»](DEPLOYMENT.md);
QA en [QA «Tanda B»](QA.md).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| `PROD_SUPABASE_REF` | Vercel → **todos los scopes** (Production, Preview, Development) con el **mismo valor** | El `<ref>` de `https://<ref>.supabase.co` de prod (no es secreto). Con él, un build de **Preview** cuyas `DATABASE_URL` / `DIRECT_URL` / `DATABASE_URL_SERVICE` (host o usuario `postgres.<ref>` del pooler) o `NEXT_PUBLIC_SUPABASE_URL` apunten a prod **falla** en vez de escribir datos reales. En Production no hace nada; sin la variable, Preview solo avisa en el log. En `.env.local` queda vacía |
| Rechazo de Resend | Terminal de Martin, con las variables de prod en su shell (el agente no corre nada contra prod) | `RESEND_API_KEY=… EMAIL_FROM="…" EMAIL_TRANSPORT=resend npx tsx --conditions=react-server scripts/diagnose-email.ts --to <vos> --url https://<dominio> --from-name "" --expect-domain <dominio verificado> --confirm`. Avisa si `EMAIL_FROM` es de otro dominio o está mal pegada; con `--from-name ""` y con el nombre del consultorio se ve si el problema es el display-name. Después mirar `/plataforma/sistema` → «Últimos mails que no salieron»: el motivo (401 key, 403 dominio sin verificar o cuenta en prueba, 422 remitente) dice qué corregir en Resend o en `EMAIL_FROM` |
| Logo y marca | — | Martin elige el logo del prototipo → recién ahí se hace el renombrado (OPS-4) |

### 0.10 T3 — Secretaria, cobros y módulos (19-oct-2026) 🔴

**Con migración M12** (sin variables de entorno nuevas). Orden en [RUNBOOK «M12 en prod»](MIGRACIONES-RUNBOOK.md);
QA en [QA «T3»](QA.md).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| M12 `agenda_secretaria_config` | Terminal de Martin (`db:prod:*`) | Al final de todo el planning (§22.14), **antes** del push de T3 (el build de Production migra) y antes que M14 (orden real M12 → M14 → M18 → M17 → M15/M16): precheck (a)-(g) → `db:prod:backup` → `db:prod:deploy` → postcheck |
| Admins y staff | Precheck (d) y (e) de M12 | (d) = los ADMIN que pasan a tener «Planes y pagos»; (e) = Secretaria/Facturación con «Planes y pagos» o «Configuración» que con T3 pierden lo delicado: avisarle al Titular del cliente vivo antes del deploy |
| Módulos a medida | `/plataforma` → consultorio → Suscripción → «Módulos» | Opcional, después del deploy (pide 2FA). Nada cambia mientras no se toque |
| «Sin conexión en vivo» en el Chrome de la Secretaria | Navegador de la Secretaria → indicador → «Ver detalle» | Pendiente desde §23.0: Martin pasa el paso que falla para decidir si hace falta un fix |

### 0.11 T4 — Fichas clínicas: buckets, CIE-11 y verificaciones finales (19-oct-2026) 🔴

**Con migración M14** (`fichas_clinicas`; sin variables de entorno obligatorias nuevas). Todo va **al final de todo el
planning** (§22.14: consolas, push y migraciones juntos). Orden en [RUNBOOK «M14 en prod»](MIGRACIONES-RUNBOOK.md); QA en
[QA «T4»](QA.md); diseño en [ARCHITECTURE ADR-025](ARCHITECTURE.md).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| Bucket `patient-documents` | Supabase → Storage → New bucket | **Antes del deploy.** Privado (`public = false`), **sin policies**, límite **10 MB**, MIME permitido `application/pdf`. Guarda los PDF que se comparten con el paciente (`{tenantId}/{patientId}/{documentId}.pdf`) |
| Bucket `practice-assets` | Supabase → Storage → New bucket | **Antes del deploy.** Privado, sin policies, límite **1 MB**, MIME `image/png`, `image/jpeg`. Logo del consultorio y firmas de los profesionales (`<tenantId>/…`) y, desde CF3b (M24), la foto de cada persona (`users/<userId>/photo/…`, fuera de las carpetas de los consultorios). Nada que cambiar en la consola: mismo bucket, mismo límite |
| Límite de `patient-files` | Supabase → Storage → `patient-files` → Edit bucket | **Antes del deploy.** Sigue privado y sin policies; límite **25 MB** (la subida firmada ya no pasa por el body de 4,5 MB de Vercel) |
| Verificar los 3 buckets | SQL editor (solo lectura) | `SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id IN ('patient-documents','practice-assets','patient-files');` → 3 filas, `public = f`, con sus límites. Y `SELECT policyname FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';` → ninguna para estos buckets |
| `PATIENT_FILES_SIGNED_UPLOAD` | Vercel (opcional) | Sin setear = prendido. `off` vuelve al camino viejo de ≤ 4 MB si la subida firmada falla en el checklist de abajo (redeploy) |
| Catálogo CIE-11 (OMS) | Navegador + terminal de Martin | **Sin mail a la OMS y sin pagar nada** (decisión de Martin del 19-oct: la licencia CC BY-ND 3.0 IGO no pide aviso ni pago). **Después** de M14 y del deploy: (1) bajar gratis el «Archivo de hoja de cálculo» (SimpleTabulation) de la última release con español desde `https://icd.who.int/browse/<release>/mms/es`; (2) guardarlo **fuera del repo** en `data/icd11/` (ignorado); (3) `npm run diagnosis:import -- --file=data/icd11/<archivo> --release=<AAAA-MM> --inspect` (local: confirma el formato de `ChapterNo` y de los booleanos, que no se pudo ver sin el archivo real); (4) dry-run contra prod: `KINESOFT_CONFIRM_PROD=<project-ref> npx dotenv -e .env.prod.local -- npx tsx scripts/diagnosis-import.ts --file=… --release=…` (lista altas, cambios y retiros; no escribe; **nunca** el script npm, que lee `.env.local`); (5) lo mismo con `--apply --by=martin`; (6) otro dry-run → 0 cambios. `--allow-mass-retire` **solo** si el dry-run explica un retiro de más de max(25, 5 %) de los vigentes (si no, aborta: un archivo truncado vaciaría el catálogo). Capítulos 01-26 y V; el X queda afuera (FC-D30). Hasta el import, el grupo CIE-11 dice «El catálogo CIE-11 todavía no está cargado» y funcionan propios, kine y texto libre |

**Verificar al final en Vercel/Supabase** (no hubo spike en Vercel por regla de Martin; todo lo de T4 se probó con
`next build` + `next start` local y Storage falso):

- [ ] **react-pdf en frío en `gru1`:** primera descarga de una ficha después de un deploy (frío) y la segunda (caliente).
  El tamaño de la función tiene que incluir `@react-pdf/*`, yoga y las fuentes Noto (`.nft.json` /
  `outputFileTracingIncludes`). Una HC completa de 300 fichas tarda 6-7 s en local: tiene que entrar en los 60 s de
  `vercel.json`.
- [ ] **Cola de render** (AUDIT B-5): los renders van en serie por proceso (`freshFonts()`, bug de ToUnicode). Dos o tres
  descargas a la vez desde dos pestañas: que ninguna pase de ~10 s ni dé 503.
- [ ] **Subida firmada** (Archivos, un PDF de 20 MB):
  - el PUT con **binario crudo** a la URL firmada funciona (supabase-js `uploadToSignedUrl` manda multipart; si Storage
    exige multipart, cambiar el PUT a `FormData` en `lib/files-upload-logic.ts`);
  - se respeta el `Content-Type` declarado;
  - **CORS** del bucket `patient-files` acepta el PUT desde el dominio de la app;
  - `info()` devuelve el tamaño, la lectura con `Range` trae 64 bytes y el `move` de `pending/` a la clave final anda;
  - la URL firmada vale **2 h** en Storage (no se puede acortar). El token propio la corta a 15 min: subir a los 16 min
    tiene que fallar en el confirm;
  - un `.exe` renombrado a `.pdf` se rechaza y no queda nada en el bucket.
- [ ] Compartir una ficha con un paciente de prueba → el PDF aparece en `patient-documents` y el mail llega sin datos
  clínicos → el portal lo baja → anular la ficha → desaparece del portal.

### <a id="mp-connect"></a>0.12 T5 — Cobros online con Mercado Pago (22-oct-2026) 🔴

> **CF4 (09-nov): MP quedó listo para prender** (renovación del token serializada, pago de turno cancelado, pasarela de
> 15 min). Con el modo **Obligatorio**, sin pago no hay turno: el paciente tiene 15 min para pagar y reintentar; un pago
> fuera de término no asigna turno y queda para reintegrar (avisarle a TMP). Antes de `live`: AUDIT «Ronda CF4» fila 12
> (aviso «Reconectá» cuando lo marca un pedido o el webhook) y las decisiones 23, 24 y 28. No hay variables nuevas.

**Con migración M18** (`turnero_cobros_mp`) y variables nuevas. ⚠️ Todo esto va **al final de todo el planning**
(§22.14: consolas, push y migraciones juntos), **antes del push**. Orden de la migración en
[RUNBOOK «M18 en prod»](MIGRACIONES-RUNBOOK.md); diseño en [ARCHITECTURE ADR-026](ARCHITECTURE.md); seguridad en
[SECURITY §24](SECURITY.md); QA en [QA «T5»](QA.md). En T5 nada tocó Mercado Pago real: todo corrió contra el MP falso.

**Progresión:** `MP_CONNECT_MODE=off` en el deploy (nada cambia para el usuario: se esconden «Cobros», «Mi Mercado Pago» y
«Cobros online») → consola de MP → **sandbox** S1-S16 en local por túnel → `live` + redeploy → un pago real de $ 1 y su
reintegro desde MP. En local, para QA: `npm run dev:mpfake` (MP falso, nunca lee `.env*`).

**Variables (Vercel → Production; Preview con valores propios o sin setear):**

| Variable | Valor | Cuándo / cómo |
|---|---|---|
| `SECRET_BOX_KEYS` | `k1:<base64 de 32 bytes>` | **Antes del deploy.** Generarla en tu terminal: `node -e "console.log('k1:'+require('crypto').randomBytes(32).toString('base64'))"`. Guardarla en el gestor de contraseñas (perderla = todas las cuentas reconectan). **Distinta** para Production y Preview. Para rotar: sumar `k2:<nueva>,k1:<vieja>` → redeploy → `scripts/secret-box-rotate.ts` (dry-run → `--apply`, lo corrés vos) → sacar `k1` |
| `MP_CONNECT_MODE` | `off` → `sandbox` → `live` | **`off` en el primer deploy.** `fake` en Vercel frena el boot (y el getter cae a `off`). `sandbox`/`live` en Production exigen `MP_OAUTH_CLIENT_ID/SECRET`, `SECRET_BOX_KEYS` y, con firma `required`, `MP_CONNECT_WEBHOOK_SECRET`; si falta una, el boot falla. Un typo también |
| `MP_CONNECT_WEBHOOK_SIGNATURE` | `required` | **Antes del deploy.** Pasar a `fetch-only` **solo** si el sandbox demuestra (S3) que los avisos de pagos cobrados con el token del vendedor no llegan firmados con el secreto de nuestra app. Con `required`, MP reintenta por días: no se pierde nada mientras se decide |
| `MP_OAUTH_CLIENT_ID` / `MP_OAUTH_CLIENT_SECRET` | de la app de MP | Al crear la app (abajo). Primero las de la app de **prueba** (sandbox), después las de producción |
| `MP_CONNECT_WEBHOOK_SECRET` | secreto de «Webhooks» de la app | De la sección Webhooks de la app de MP (abajo). No es `MP_WEBHOOK_SECRET` (ese es del checkout legado y queda como está) |
| `TURNERO_CHECKOUT` | sin setear | Ya no la lee nadie (§0.8) |

**Consola de Mercado Pago** (Tus integraciones → Crear aplicación; gratis):

| Qué | Cómo |
|---|---|
| App con OAuth | Tipo «Pagos online», con **OAuth** activado, **PKCE** (S256) activado y los scopes `offline_access` (refresh token de 180 días), `read` y **`write`** (CF5: el reintegro desde la app, «Reintegrar» y el automático de pagos duplicados, es un POST con el token del vendedor; sin `write` MP lo rechaza con 401/403, S16). **Si agregás `write` a una app que ya tenía cuentas conectadas, esos tokens siguen sin el scope: cada cuenta tiene que reconectar** (el reintegro les falla con «Reconectá tu Mercado Pago» hasta que lo hagan). Términos para profesionales: la plataforma no retiene fondos ni cobra comisión (TP-D11) |
| Redirect URIs (exactas) | `https://<dominio de prod>/api/mp/oauth/callback`; la de staging/Preview si hay una URL fija (`https://<staging>/api/mp/oauth/callback`); y una URL de túnel **reservada** para el sandbox local (`https://<túnel>/api/mp/oauth/callback`). Tiene que coincidir carácter por carácter con `APP_URL` + `/api/mp/oauth/callback` |
| Webhooks | Evento **«Pagos»**, URL `https://<dominio>/api/webhooks/mercadopago` (la `notification_url` de cada preferencia agrega `?acct=…` y tiene prioridad). Generar el **secreto** → `MP_CONNECT_WEBHOOK_SECRET` |
| Usuarios de prueba | Crear **3**: 2 vendedores (para probar dos profesionales y la cuenta del consultorio) y 1 comprador. Guardar usuario y contraseña en el gestor de contraseñas |

**Sandbox S1-S16** (lo corrés vos, en local, con `MP_CONNECT_MODE=sandbox`, la app de prueba y un túnel; nunca un
agente): `scripts/diagnose-mp-connect.ts` verifica los supuestos que el MP falso hace sobre MP real. Sin flags corre
contra el fake (lo mismo que CI: `npm run diagnose:mp-connect`; desde CF5 S12-S15 también son automáticos ahí y los
fija `[CF5-MPX7]`). Imprime ✓/✗, nunca tokens.

1. `MP_CONNECT_MODE=sandbox … npx tsx --conditions=react-server scripts/diagnose-mp-connect.ts --sandbox` → imprime la URL
   de autorización [S1]; autorizar con el vendedor de prueba 1.
2. `… --sandbox --code <code de la vuelta> --verifier-file <archivo del paso 1>` → S2, S4, S6, S8, S9.
3. Pagar la preferencia de [S6] con el comprador de prueba y mirar el log del webhook → S3, S5, S10, S11 (manuales).
4. **CF5 (antes del push de CF5a):** paso 1 de nuevo (un `code` nuevo: es de un uso) y
   `… --sandbox --code <code> --verifier-file <archivo> --refund-payment <id del pago del paso 3>` → S13 (reintegra la
   mitad), S12 (el resto, dos veces con la misma clave: un solo reintegro), S14 (búsqueda) y S15 (vence y reabre la
   preferencia nueva de [S6]: abrí su link y tiene que dejar pagar). Si S13 da 401/403, falta el scope `write` (S16).
5. **S16 (manual):** con una app de prueba SIN `write`, el paso 4 tiene que fallar con 401/403. Confirma que un token
   viejo (de antes de agregar el scope) no reintegra y que hay que pedir reconectar.

| Supuesto | Qué verifica | Qué decide |
|---|---|---|
| S1 | La autorización exige PKCE S256 y la `redirect_uri` exacta, y vuelve con `code` + `state` | — |
| S2 | El canje da access + refresh + `user_id` + `expires_in`; el código es de un uso | — |
| S3 | El aviso de un pago cobrado con el token del vendedor llega firmado con el secreto de **nuestra** app | `MP_CONNECT_WEBHOOK_SIGNATURE` (`required` / `fetch-only`) |
| S4 | `/users/me` con el token del vendedor da su nickname; token inválido → 401 | — |
| S5 | MP notifica la `notification_url` de la preferencia (con `?acct=`) con `data.id` y `type=payment` | Si MP también notifica la URL del panel sin `acct`: pre-despacho por `user_id` (aditivo) |
| S6 | Crear preferencia con el token del vendedor da `id` + `init_point`; `expires`/`expiration_date_to` se respetan | — |
| S7 | `GET /v1/payments/:id` con el token de **otro** vendedor no devuelve el pago | — |
| S8 | El refresh es rotativo: el refresh usado deja de servir (`invalid_grant`) | — |
| S9 | `PUT /checkout/preferences/:id` con `expires` en el pasado vence la preferencia | — |
| S10 | El pago trae `collector_id` del vendedor, `external_reference` `oc:<id>`, ARS y el monto | — |
| S11 | Un reintegro deja el pago `refunded` con `transaction_amount_refunded` | — |
| S12 | Reintegro **total** con el token del vendedor y `X-Idempotency-Key` → `refunded`; repetir la **misma** clave no reintegra dos veces | Que un reintento tras un timeout no devuelva la plata dos veces (D-CF5-7/8) |
| S13 | Reintegro **parcial** → `approved` + `partially_refunded` + `transaction_amount_refunded` | Cómo llega un parcial hecho desde MP (F4: la app no los ofrece) |
| S14 | `GET /v1/payments/search?external_reference=…` devuelve los pagos de **este** vendedor; con el token de otro, nada | El reintento del paciente busca antes de reabrir (D-CF5-12) |
| S15 | `PUT /checkout/preferences/:id` con `expiration_date_to` **futura** reabre una preferencia vencida | El reintento reabre la misma preferencia (no crea otra) |
| S16 | Un token **sin** `write` hace fallar el reintegro con 401/403 (manual) | Si hay que pedir reconectar a las cuentas de antes del scope |

**Pasar a `live`:** credenciales de producción de la app → `MP_CONNECT_MODE=live` → redeploy → conectar tu cuenta real
desde «Mi Mercado Pago» → un turno o link de $ 1 → pagar → ver «Pagado por Mercado Pago» → reintegrarlo **desde Mercado
Pago** → ver «Reintegrado». Plataforma → Sistema → «Cobros online (Mercado Pago)» muestra modo, presencias, huellas de
las claves, firma, cuentas por estado, último webhook y última renovación.

### <a id="whatsapp"></a>0.13 T6 + GA WA2 — Avisos por WhatsApp (Meta; guía paso a paso, 26-nov-2026) 🔴 después del push

**Con migraciones M15** (`whatsapp_messaging`, T6, en prod desde el reset) **y M42c** (`ga_wa2_whatsapp_v2`, WA2, en el push
único; [RUNBOOK «M42c en prod»](MIGRACIONES-RUNBOOK.md#m42cd)). Diseño en [ARCHITECTURE ADR-029 y ADR-062](ARCHITECTURE.md).
Cada consultorio conecta **su propio número** por Embedded Signup y, si no tiene, **cada profesional puede conectar el
suyo** desde «Mi WhatsApp» (con coexistencia: lo sigue usando en la app WhatsApp Business del celular). Quien conecta paga
sus conversaciones a Meta; Consultorio Online es el **Tech Provider** (no tiene línea de crédito ni factura el uso de la API:
D-WA2-3). Hasta acá nada tocó Meta real: todo corrió contra el Meta falso (`npm run dev:local`). `fake` en Vercel frena el
boot; `live` en Preview se lee como `off` (D26: un «copiar de Production» no manda WhatsApps).

**Antes de empezar:** el push único ya está en prod con `WHATSAPP_MODE=off` (M42c y M42d aplicadas antes del deploy). Con
`off` no se encola nada ni sale ningún pedido a Meta. Ningún paso de esta lista lo corre un agente. **Mercado Pago:** nada
de esto toca `SAAS_BILLING_MODE` (queda `off`).

> **Cómo leer la guía.** Investigada el 26-nov-2026 contra la documentación de Meta y contrastada con el repo. **«(verificar)»**
> = no se pudo confirmar en la doc oficial (Meta carga varias páginas con JavaScript) o lo dicen solo terceros: mirá el menú
> de la consola antes de dar por buena la etiqueta. Meta renombró cosas: «Business Manager» hoy es **Meta Business Suite**
> con **portfolio comercial** (*business portfolio*) y la «cuenta de WhatsApp Business (WABA)» aparece como cuenta de
> WhatsApp + cuenta de mensajería; en el código siguen los ids de siempre (`waba_id`).

**Orden (resumen):**
1. Verificación del negocio (la más lenta: arrancala hoy).
2. App tipo Empresa con WhatsApp, separada de la de Facebook Login.
3. Tech Provider (asistente «Tech Provider onboarding») y App Review de los dos permisos.
4. Embedded Signup v4: configuración, Client OAuth y dominios.
5. Webhook con 4 campos (antes hay que desplegar con `sandbox`).
6. Variables de Vercel.
7. Sandbox S1..S19 con la app en modo desarrollo.
8. Plantillas aprobadas, medio de pago por cuenta.
9. App en modo **Live** y `WHATSAPP_MODE=live`.

La verificación (1) no depende de nada: mientras Meta la revisa se hace todo lo demás, y los videos de la revisión (3) se
graban con el sandbox (7).

---

#### 1. Verificación del negocio y el cuidado del nombre legal

Doc: [Tech Provider · Step 1](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers) ·
[Ayuda de Meta: verificar tu negocio](https://www.facebook.com/business/help/2058515294227817).

1. Entrá a business.facebook.com con tu Facebook personal (el que va a ser admin) y creá el **portfolio comercial** de la
   plataforma: nombre, tu mail, **identificación fiscal = CUIT**, domicilio, teléfono y sitio web (el de prod).
2. Meta Business Suite › **Configuración del negocio** (*Business settings*) › **Centro de seguridad** (*Security Center*) ›
   **Iniciar verificación** *(verificar la etiqueta)*. También se puede iniciar desde la app (paso 3), donde el botón se
   llama **Start verification**.
3. **Verificar el dominio:** Configuración del negocio › Seguridad de la marca › **Dominios** › Agregar *(verificar)*. Se
   verifica con un registro DNS TXT (lo mejor), una etiqueta meta en la home o un archivo HTML. Si elegís verificar por mail,
   tiene que ser una casilla **del dominio** (`contacto@<dominio>`), no Gmail.
4. **Documentos.** Meta pide uno que pruebe el **nombre legal**, la **dirección** o el **teléfono** del negocio, con el nombre
   exacto que cargaste *(verificar: la lista oficial por país no se pudo leer; lo que sigue sale de guías de proveedores que
   trabajan con Meta en Argentina)*:
   - **Constancia de inscripción de ARCA (ex AFIP) con CUIT**, descargada del sitio de ARCA, completa y sin recortar. Para un
     monotributista es el documento principal.
   - Alternativas para dirección o teléfono: factura de un servicio (luz, gas, internet, teléfono) a tu nombre y con el mismo
     domicilio, o un extracto bancario reciente.
   - Reglas generales: a color, completo, vigente y sin editar.
5. **Cuidado con el nombre.** Un monotributista figura en ARCA con su **nombre y apellido**. Si en el portfolio ponés
   «Consultorio Online» como nombre legal, no coincide con el documento y es la causa más común de rechazo. Dos caminos:
   (i) cargar como nombre legal **tu nombre y apellido** exactamente como figura en la constancia y dejar «Consultorio Online»
   como nombre comercial o de visualización; o (ii) si tenés el nombre de fantasía registrado, mostrar la prueba. Meta también
   mira el sitio: que el pie de `/terminos` (o de `/condiciones`) muestre **titular, CUIT y mail** (ver §0.16, `LEGAL_ENTITY`).
6. Tiempos: Meta dice «varios días»; en la práctica de 2 a 10 días hábiles, y más si piden otro documento. El estado se ve en
   el Centro de seguridad.

> info: es requisito para el App Review del Tech Provider (paso 3). **No** es lo mismo que la verificación de cada
> consultorio (esa es de ellos y sube su límite de mensajes, ver «Riesgos»).

#### 2. App tipo Empresa con WhatsApp

Doc: [Crear una app con el caso de uso WhatsApp](https://developers.facebook.com/documentation/development/create-an-app/whatsapp-use-case).

1. developers.facebook.com/apps › **Create app**. Nombre sugerido «Consultorio Online WhatsApp» (las plantillas no se
   renombran, el nombre de la app sí se puede: §0.15 punto 4).
2. Caso de uso **Connect with customers through WhatsApp**; tipo **Business** (Empresa). En *Business portfolio* elegí el del
   paso 1 (así la verificación queda vinculada).
3. **Separada de la app de Facebook Login** del §0.6 («Entrar con Facebook/Google»): una app con los dos usos mezcla permisos
   y revisiones.
4. Configuración de la app › **Básica** (*App settings › Basic*): de ahí salen `WHATSAPP_APP_ID` («Identificador de la app») y
   `WHATSAPP_APP_SECRET` («Clave secreta de la app» › Mostrar). Completá también:
   - **Privacy Policy URL:** `https://<dominio>/privacidad` (`app/(legal)/privacidad`).
   - **Terms of Service URL:** `https://<dominio>/terminos` (`app/(legal)/terminos`). **No** uses `/condiciones`: es la página
     comercial de `app/(marketing)/condiciones`, no son los términos. (La versión anterior de esta guía nombraba
     `/condiciones` para la verificación: corregido.)
   - **App icon** 1024×1024, **Category** (por ejemplo «Business and pages»), mail de contacto y **App domains** = el dominio
     de prod.
   - **User data deletion:** si Meta la pide para pasar a Live, poné la URL de `/privacidad` o `/contacto` *(verificar)*.

#### 3. Tech Provider y App Review

Doc: [Become a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers) ·
[Solution providers](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/overview/) ·
[App Review de WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review).

Hoy hay un asistente propio: **ya no es** «Revisión de la app › Permisos y funciones».

1. App Dashboard › **Use cases** › lápiz **Customize** › botón **Customize** del caso de uso WhatsApp › menú izquierdo
   **Tech Provider onboarding**.
2. **Step 1 · Verify your business:** si ya hiciste el paso 1 y vinculaste el portfolio, aparece completo.
3. **Step 2 · App Review:** pedir **Acceso avanzado** (*Advanced access*) de **solo estos dos permisos**:
   - `whatsapp_business_management`: leer y administrar cuentas, números, **plantillas** y webhooks. Sin Acceso avanzado, los
     llamados sobre cuentas ajenas devuelven error `200`.
   - `whatsapp_business_messaging`: **enviar mensajes**, subir media, registrar números.
   - **No pedir** `business_management` (el código solo usa `debug_token` con esos dos `granular_scopes`,
     `lib/whatsapp/account-internal.ts`; pedir de más es la causa más común de rechazo) ni `whatsapp_business_manage_events`
     (es de Marketing Messages API).
4. **Un video (screencast) por permiso, cada uno con su descripción escrita.** No se mezclan dos permisos en un video, no se
   aceptan capturas de pantalla, y un video sin texto (o al revés) se rechaza. Idioma: inglés, o español con subtítulos en
   inglés.
   - `whatsapp_business_management`: video de la app (o de WhatsApp Manager) **creando una plantilla**. Descripción:
     «Consultorio Online conecta el WhatsApp de cada consultorio por Embedded Signup; con este permiso creamos y consultamos
     las plantillas de aviso de turnos (turno agendado, reprogramado, cancelado, recordatorio, documento) y vemos el estado y
     la calidad del número del cliente».
   - `whatsapp_business_messaging`: video de un mensaje **enviado y recibido en el celular**. Alternativa permitida: el
     script cURL de **App Dashboard › WhatsApp › API Setup** hacia un número de prueba. Descripción: «enviamos a los
     pacientes del consultorio avisos de sus turnos (agendado, reprogramado, cancelado, recordatorio con botones Confirmo /
     No puedo ir) con consentimiento previo y baja con la palabra BAJA».
   - Grabalos con el sandbox del paso 7 (popup de alta + `hello_world` + una plantilla `cs_*`).
5. Completar lo del paso 2 (ícono, privacidad, categoría). Si el revisor pide acceso, en «instrucciones de prueba» dejá el
   paso a paso de Configuración › WhatsApp y un usuario de un consultorio demo **sin 2FA real** (nunca credenciales de un
   Titular real). Con solo los dos permisos de WhatsApp, Meta dice que no suele hacer falta.
6. Botón **Begin App Review** y **enviar** (un borrador no se revisa). Respuesta promedio ~24 h; si rechazan, se corrige y se
   reenvía. Se puede empezar **antes** de tener Embedded Signup listo.
7. Abajo de todo: **Onboard without a partner** (no usamos Solution Partner: no hay `partner app id`).

> info: sin el App Review aprobado con Acceso avanzado, los permisos no aparecen en Embedded Signup. El tope de «200 clientes
> nuevos por semana» que mencionan terceros no está en la doc de Meta *(verificar; a esta escala no molesta)*. «Tech Partner»
> (insignia, ≥ 2.500 mensajes diarios y ≥ 10 cuentas activas) es otra cosa, opcional y posterior.

#### 4. Embedded Signup v4 con coexistencia

Doc: [Versiones](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions/) ·
[Implementación](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation) ·
[Flujo por defecto](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/default-flow) ·
[Coexistencia](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users).

> ojo: **v5 ya existe** (20-oct-2026). v2 y v3 se deprecaron el 15-oct-2026 y Meta responde **v4** a todo lo que pida v2/v3 o
> no pida versión. Nuestro popup pide `version: "v4"` + `featureType` (`components/configuracion/panels/whatsapp-signup.ts`,
> `metaLoginOptions`) y **sigue siendo válido**. **Recomendación: quedarse en v4** y no mezclar el cambio con la salida. En v5
> la coexistencia viene **prendida por defecto**, se apaga con `features: [{ name: "whatsapp_business_app_onboarding",
> enabled: false }]` y no hay `featureType`: si algún día se sube, `WHATSAPP_SIGNUP_FEATURE` y `metaLoginOptions` se rehacen
> (hoy «vacío = solo alta clásica» dejaría de ser cierto).

Crear la configuración (de ahí sale `WHATSAPP_CONFIG_ID`):

1. App Dashboard › **Facebook Login for Business** › **Configurations**.
2. **Create from template** › **«WhatsApp Embedded Signup Configuration With 60 Expiration Token»** (nombre literal; es la
   plantilla de configuración de token de 60 días), o **Create configuration** con la variante de login **WhatsApp Embedded
   Signup**.
3. Productos y permisos: tildá **solo** WhatsApp con `whatsapp_business_management` y `whatsapp_business_messaging`. Nada de
   Catálogos, Instagram, Pages ni anuncios: cada extra hace que el cliente abandone.
4. Al terminar, Meta muestra el **Configuration ID**: es `WHATSAPP_CONFIG_ID` (no es secreto).
5. Facebook Login for Business › **Settings** › **Client OAuth settings**: poné en **Yes** *Client OAuth login*, *Web OAuth
   login*, *Enforce HTTPS*, *Embedded Browser OAuth Login*, *Use Strict Mode for redirect URIs* y *Login with the JavaScript
   SDK*. En **Allowed domains for the JavaScript SDK** y **Valid OAuth redirect URIs** agregá `https://<dominio>` (solo
   HTTPS) y, durante el sandbox, el `https://<túnel>`. Si el dominio no está en la lista, el popup no devuelve datos.
6. Probar la config: App Dashboard › WhatsApp › **Embedded Signup Builder** › **Check a launch config** y pegar nuestro
   `extras`: `{ setup: {}, sessionInfoVersion: "3", version: "v4", featureType: "whatsapp_business_app_onboarding" }`.

Lo que ve el cliente en el popup:
- **Alta clásica:** login → permisos → **número** (nuevo o uno existente) → código por SMS o llamada → portfolio y cuenta (o
  crearlos) → revisar permisos → Finish. Si el número **ya está en WhatsApp o en la app WhatsApp Business**, Meta devuelve
  `3441069` / `3441070`.
- **Coexistencia** (arranca sola si el número está en la app WhatsApp Business y la opción está habilitada): perfil de la app
  → portfolio → **QR que se escanea dentro de la app WhatsApp Business** → zona horaria → términos → Finish. No hay PIN ni
  `/register`. El popup termina con `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`: la doc de implementación dice que trae
  `phone_number_id`, `waba_id` y `business_id`; la de coexistencia, solo `waba_id`. La app maneja los dos casos (resuelve el
  número con `/{waba}/phone_numbers`, S14): anotá qué trajo.

Requisitos y límites de la coexistencia (doc de Meta):
- Ser Tech Provider o Solution Partner y tener el webhook recibiendo.
- La app **WhatsApp Business ≥ 2.24.17** en el celular que tiene el número. **Solo números que están hoy en esa app**: uno que
  ya está en Cloud API no se convierte, ni al revés.
- Países: la doc que se pudo leer no trae lista de excluidos; terceros dicen que Argentina está soportada *(verificar: S14 es
  la única prueba real)*.
- No pasan a la Cloud API: grupos, mensajes temporales, ver una vez, ubicación en vivo y llamadas; las listas de difusión
  quedan de solo lectura; throughput de 20 mensajes/s; WhatsApp para Windows y WearOS no son compatibles; el alta desvincula
  los dispositivos vinculados (se pueden volver a vincular).
- **Desconexión por inactividad:** si la app WhatsApp Business del celular **no se abre en ~14 días**, Meta desconecta
  (`account_update` con `PRIMARY_INACTIVITY`); con dispositivos vinculados, ~30 días. Hay que avisárselo al consultorio.
- Desconectar a mano desde el celular: WhatsApp Business › Configuración › Cuenta › **Plataforma comercial** › Desconectar →
  llega `account_update` `PARTNER_REMOVED` (S13 / S19).
- El `code` del popup se canjea **una sola vez** y, según la doc, dentro de **5 minutos** (el repo, S1, supone 30 s: es
  conservador y no rompe nada).
- La doc de Meta pide para coexistencia suscribir `smb_message_echoes`, `history` y `smb_app_state_sync` y sincronizar
  contactos e historial en 24 h («si no, desconectar y repetir el alta»). El repo **decidió no hacerlo** (D-WA2-6). Riesgo a
  mirar en el sandbox: que la cuenta quede sin sincronizar y aun así envíe y reciba bien (es lo que verifica S16). Si S16
  da ✗, se reabre D-WA2-6.

#### 5. Webhook

Doc: [Webhooks de Tech Providers](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/manage-webhooks) ·
[Overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview).

> ojo: con `WHATSAPP_MODE=off` la ruta responde **404** a propósito. Para «Verify and save» hay que tener **`sandbox` o `live`
> ya desplegado**. Orden práctico: cargar las variables del paso 6 con `sandbox` → redeploy → recién ahí verificar.

1. **URL:** `https://<dominio>/api/webhooks/whatsapp` (`app/api/webhooks/whatsapp/route.ts`).
2. **Verify token:** `openssl rand -hex 32` (64 hex; el mínimo es 32 caracteres), el mismo valor en Vercel y en Meta. El GET
   compara con `hub.verify_token` y devuelve `hub.challenge` en texto plano (S10).
3. **Dónde:** App Dashboard › **WhatsApp** › **Configuration** (o el panel **Webhooks**, según la versión de la consola
   *(verificar)*) › **Callback URL** + **Verify token** › **Verify and save**. Las firmas `X-Hub-Signature-256` usan el App
   Secret (S9).
4. **Suscribir solo estos 4 campos:** `messages`, `message_template_status_update`, `account_update` y
   `phone_number_quality_update`. La app suscribe además cada WABA con `POST /{waba}/subscribed_apps` al conectar (S4; uno
   por cuenta).
5. **No** suscribir `smb_message_echoes`, `smb_app_state_sync` ni `history` (D-WA2-6: no se sincronizan contactos, historial ni
   ecos de la app del celular; suman datos de salud y de terceros que no queremos). S17 lo verifica con
   `GET /{app-id}/subscriptions`; un eco que igual llegue se ignora con 200.
6. Las plantillas y `account_update` no admiten override por cuenta: todo llega al callback de la app. No lo usamos.
7. Probar: App Dashboard › WhatsApp › Configuration › botón **Test** de cada campo.

#### 6. Variables en Vercel → Production

Vercel › Project › Settings › Environment Variables › Production. Con `sandbox`/`live`, si falta una el boot falla
(`lib/env.ts`).

| Variable | Valor y de dónde sale | Nota |
|---|---|---|
| `WHATSAPP_MODE` | `off` → `sandbox` → `live` | `fake` frena el boot en Vercel; `live` en Preview se lee como `off` |
| `WHATSAPP_APP_ID` | Developers › tu app › Configuración de la app › Básica › **Identificador de la app** | |
| `WHATSAPP_APP_SECRET` | Mismo lugar › **Clave secreta de la app** › Mostrar | secreta, solo server; firma el webhook (S9) |
| `WHATSAPP_CONFIG_ID` | Facebook Login for Business › Configurations › **Configuration ID** (paso 4) | no es secreto |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | `openssl rand -hex 32` | el mismo que pegás en «Verify token» (paso 5) |
| `WHATSAPP_SIGNUP_FEATURE` | `whatsapp_business_app_onboarding` | **Existe desde T6** (en `main`; `lib/env.ts` la valida). Lo nuevo de WA2 es su **uso**: habilita la casilla «Usar el número que ya tengo en la app WhatsApp Business» (coexistencia) en Configuración › WhatsApp y en «Mi WhatsApp». Vacía = solo alta clásica; cualquier otro valor frena el boot. Ponerla **después** de que S14..S19 den verde |
| `WHATSAPP_GRAPH_VERSION` | sin setear (= `v23.0`) | **v23.0 vence el 8-oct-2027** ([versiones](https://developers.facebook.com/docs/graph-api/changelog/versions)); hoy la última con fecha es v26.0 (v27.0 aparece en ejemplos). Salir con v23.0 y subir probando el sandbox antes de octubre 2027; formato `vNN.0` |
| `SECRET_BOX_KEYS` | ya existe | sella el token de cada cuenta en `WhatsAppCredential`; no cambiarla |
| `NEXT_PUBLIC_APP_URL` | ya existe | en el sandbox local va como variable de la línea de comando (el túnel) |

El token de cada cuenta (consultorio o profesional) no va en variables: queda sellado en `WhatsAppCredential`; se rota con
`scripts/secret-box-rotate.ts --store=wa|all` (propósito `wa-credential`).

#### 7. Sandbox S1..S19

Doc: [Get started (número de prueba)](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started/).

«Sandbox» acá = la app de Meta en **modo desarrollo** + el flujo real de Embedded Signup + el webhook por túnel. Nunca lo corre
un agente.

1. **Roles:** App Dashboard › **App roles** › **Roles**: agregá como Administrador, Desarrollador o **Tester** a quienes hagan
   el alta de prueba (vos y quien tenga el celular de prueba). En modo desarrollo solo esas cuentas completan el popup y solo
   se ven los datos del portfolio dueño de la app *(verificar si el alta de un portfolio ajeno funciona antes de App
   Review)*.
2. **Número de prueba de Meta:** App Dashboard › WhatsApp › **API Setup**: da un número gratuito y hasta **5 destinatarios**
   verificados. Sirve para el video de App Review (cURL) y para S11/S12. Error `131030` = el destinatario no está en la lista.
3. **Alta clásica de prueba:** un número real nuevo (SIM que no esté en ningún WhatsApp) con el popup de Configuración ›
   WhatsApp, con `WHATSAPP_MODE=sandbox` en un entorno local o preview propio (no el de prod con clientes). Anotá el PIN de 6
   dígitos que elige la app.
4. **Coexistencia de prueba:** un celular con la app WhatsApp Business ≥ 2.24.17 y un número ya configurado ahí.
5. **Túnel** (ngrok o cloudflared) a `https://<túnel>/api/webhooks/whatsapp`; agregá su dominio en Allowed domains y redirect
   URIs (paso 4) y poné ese callback en el webhook (paso 5) mientras dure la prueba.
6. **Conseguir el `code`.** El `code` es de **un solo uso**: si lo canjea la app, el script ya no lo puede usar. Haría falta
   una **página descartable servida por el túnel** (dominio permitido) que haga `FB.login` con `config_id`,
   `response_type: "code"`, `override_default_response_type: true` y `extras: { setup: {}, sessionInfoVersion: "3", version:
   "v4" }` (más `featureType: "whatsapp_business_app_onboarding"` para coexistencia) y haga `console.log` de
   `authResponse.code` y del mensaje `WA_EMBEDDED_SIGNUP` (`waba_id`, `phone_number_id`). **Esa página no existe todavía en el
   repo (pendiente):** hasta que alguien la deje en `scripts/`, el `code` del alta no se puede obtener sin la app. Cuando
   exista, copiar y correr el script enseguida (30 s por conservadurismo).
7. **Correr el script** (flags reales de `scripts/diagnose-whatsapp.ts`; el script no lee `.env`):

   ```bash
   # a) Alta clásica (número de prueba nuevo, con PIN): S1..S13
   WHATSAPP_MODE=sandbox WHATSAPP_APP_ID=… WHATSAPP_APP_SECRET=… NEXT_PUBLIC_APP_URL=https://<túnel> \
     npx tsx --conditions=react-server scripts/diagnose-whatsapp.ts --sandbox \
       --code <code> --waba <waba_id> --phone-number-id <id> --pin <6 dígitos> --to <+549…>

   # b) Coexistencia (número que está en la app WhatsApp Business de un celular de prueba): S14..S19
   #    Sin --pin ni --phone-number-id: el número se resuelve del WABA y NUNCA se registra.
   WHATSAPP_MODE=sandbox WHATSAPP_APP_ID=… WHATSAPP_APP_SECRET=… NEXT_PUBLIC_APP_URL=https://<túnel> \
     npx tsx --conditions=react-server scripts/diagnose-whatsapp.ts --sandbox --coexistence \
       --code <code> --waba <waba_id> --to <+549…>
   ```

   - `npm run diagnose:whatsapp -- <flags>` equivale a ese `npx tsx`. **Sin flags** corre contra el simulador (lo mismo que CI:
     tiene que dar 19 ✓). `--sandbox` exige además `WHATSAPP_MODE=sandbox`; si faltan flags, corta con un mensaje.
   - Una corrida = un alta nueva (el `code` es de un solo uso).
   - Automáticos con `--sandbox`: a) S1-S7 y S12; b) S1, S2, S4, S12 y S14-S18. A mirar en el log del webhook: S8-S11 y S13; en
     coexistencia, S19.
   - **Cualquier ✗ frena la salida a `live`:** se corrige el simulador y la app antes.

   La corrida b) verifica: S14 el WABA lista un número (y a mano: anotar si el `postMessage` del popup trae
   `phone_number_id`) · S15 `is_on_biz_app=true` y `platform_type=CLOUD_API` sin `/register` · S16 envía `hello_world` sin
   `smb_app_data` · S17 los 4 campos del webhook de la app, ninguno `smb_*`/`history` · S18 crea las plantillas que falten en
   ese WABA y, cuando `cs_turno_cancelado_v1` esté aprobada, la manda (volver a correr después de la aprobación) · S19
   **manual**: en el celular, WhatsApp Business › Configuración › Cuenta › Plataforma comercial › desconectar; en el log del
   webhook tiene que llegar `account_update` con `event: PARTNER_REMOVED` (anotar si trae `disconnection_info`) y la cuenta
   pasa a desconectada en Configuración › WhatsApp.

**Qué verifica cada supuesto** (`scripts/diagnose-whatsapp.ts`; imprime ✓/✗, nunca tokens, PINs ni teléfonos completos): canje
del `code` (S1), `debug_token` con los dos `granular_scopes` (S2), teléfonos (S3), `subscribed_apps` (S4), `register` con PIN
(S5), plantilla PENDING → webhook (S6), `wamid` y estados (S7), botón con nuestro payload y `context.id` (S8), firma (S9), GET
de verificación (S10), PDF por media (S11), formas de error 131026/131042/130429/190 (S12), PARTNER_REMOVED (S13); y los de
coexistencia de WA2, S14..S19.

#### 8. Plantillas, medio de pago y precios

**Plantillas** ([revisión](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review/)).
Son 7 (`lib/whatsapp/templates.ts`), todas `es_AR`, categoría **UTILITY**, con el pie «Respondé BAJA para no recibir más
avisos.»: `cs_turno_agendado_v1`, `cs_turno_reprogramado_v1`, `cs_turnos_actualizados_v1`, `cs_recordatorio_turno_v1`
(botones «Confirmo» / «No puedo ir»), `cs_documento_v1` (header DOCUMENT, PDF), `cs_turno_cancelado_v1` y
`cs_turnos_cancelados_v1` (las dos últimas, nuevas de WA2).

- **Quién las manda:** la app, sola, al conectar la cuenta (consultorio o profesional); no se crean a mano. El cron completa
  las que falten y reintenta una vez por día; Plataforma › WhatsApp tiene «Resincronizar».
- **Tiempos:** Meta dice «hasta 24 h» (repo: «1 a 2 días»). Estados: PENDING → APPROVED o REJECTED, que llega por el webhook
  `message_template_status_update`. Se ve en WhatsApp Manager › **Account tools** › **Message templates** *(verificar)* y, en
  la app, en Configuración › WhatsApp «Plantillas n/7».
- **Si Meta rechaza una:** mail a los admins del portfolio, aviso en WhatsApp Manager y el motivo en la pantalla del
  consultorio («Motivo de Meta: …»). Causas típicas: parámetros mal formados, mismo cuerpo y pie que otra plantilla, datos
  sensibles, categoría equivocada. Se puede **editar y reenviar** o **apelar** (WhatsApp Manager › Account tools › Message
  templates › abrir › editar › **Add Sample** › Submit; ~24 h). Si el texto hay que cambiarlo en el repo, sube el
  `specVersion` y el nombre (`_v2`): una plantilla aprobada no se edita.
- El abogado revisa los textos antes (§13.8 «Antes del push»; A23 de [LEGALES-ABOGADO](LEGALES-ABOGADO.md)).
- ojo, **recategorización a MARKETING:** `cs_turno_cancelado_v1` y `cs_turnos_cancelados_v1` terminan con una invitación
  («Si querés otro horario…») que Meta puede ver como promocional. Marketing se cobra más y exige consentimiento de
  marketing. Tras la aprobación, mirar la categoría en WhatsApp Manager; si cambió, pedir revisión de categoría o sacar la
  última frase.
- ojo, **`cs_documento_v1`** manda un PDF que elige el profesional y puede llevar datos de salud: ver «Riesgos».

**Medio de pago por cuenta.** Meta cobra **por mensaje entregado**, según categoría y país del destinatario, y cada cuenta de
mensajería tiene su medio de pago: el consultorio y **cada profesional con número propio** cargan el suyo (D-WA2-3).
Consultorio Online no paga nada.
1. Meta Business Suite › **Facturación y pagos** (*Billing Hub*: business.facebook.com/billing_hub/payment_methods) › Métodos de
   pago › **Agregar**, y **asignarlo a la cuenta de WhatsApp** del consultorio (guardar una tarjeta en el portfolio no la asigna
   sola). También aparece en la página de Resumen de WhatsApp Manager. Solo desde navegador de escritorio *(verificar la
   etiqueta exacta)*. La versión anterior decía «WhatsApp Manager › Configuración de pagos»: esa etiqueta puede no existir.
2. Meta pide además los **datos fiscales del negocio** cargados: sin ellos, aun con tarjeta, devuelve **`131042`** y el aviso
   queda fallido con el motivo.
3. La app lo muestra como checklist en Configuración › WhatsApp y en «Mi WhatsApp», pero solo se entera de un problema cuando
   Meta avisa (ZF3): no afirma «cargado».
4. Cuenta de la propia plataforma: Meta avisó que quienes **no tengan medio de pago al 30-sep-2026** pierden los mensajes de
   servicio una vez cobrados. No mandamos nada desde nuestro número, no debería afectar; si en Billing Hub aparece un aviso,
   cargá una tarjeta.

**Precios** ([doc](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)). Cambió: los mensajes
**utility dentro de la ventana de 24 h** eran gratis desde el 1-jul-2025 y **se cobran desde el 1-oct-2026**; los de servicio
tienen 1.000 gratis por número por mes. Argentina tiene tarifa propia en **ARS** (desde el 1-abr-2026) o USD; la moneda se
elige al crear la cuenta y no se cambia. Los montos están en la rate card, no en la doc. El copy de la app («cada aviso
entregado tiene un costo que cobra Meta, no nosotros») sigue siendo cierto.

#### 9. Pasar a Live y `WHATSAPP_MODE=live`

1. Con el App Review aprobado: App Dashboard › interruptor **App mode** (arriba) › **Live**. Pide política de privacidad,
   términos, ícono y categoría completos. Hasta ahí solo los usuarios con rol pueden usar el popup.
2. `WHATSAPP_SIGNUP_FEATURE=whatsapp_business_app_onboarding` (si S14..S19 dieron ✓) y `WHATSAPP_MODE=live` → redeploy.
3. El consultorio del cliente vivo conecta su número desde Configuración › WhatsApp (o un profesional desde «Mi WhatsApp») →
   «Enviar prueba» (`hello_world`) → esperar «Plantillas 7/7» → un turno real de prueba → cancelarlo desde la agenda y ver que
   llega el aviso de cancelación.
4. Recién después, avisar a otros consultorios. **No activar «avisos por defecto»** hasta que el abogado cierre los textos de
   consentimiento (A19-A24).
5. **Reversa:** `WHATSAPP_MODE=off` corta cola, webhook y pedidos a Meta sin tocar nada más.

**Cron (sin cambios desde T6):** el segundo cron de `vercel.json`, `/api/cron/whatsapp` a las `0 21 * * *` (18:00 AR; en
Hobby dispara dentro de esa hora), manda los recordatorios del día siguiente, re-drena la cola, completa las plantillas que
falten y reintenta una vez por día las que no se pudieron mandar a revisión. Usa el mismo `CRON_SECRET`. Desde WA2, si el
recordatorio sale por WhatsApp no sale ni mail ni push.

#### Riesgos y límites

- **Calidad del número** ([doc](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits)): si
  los pacientes bloquean o denuncian, baja la calidad y Meta puede bajar el límite o restringir el número. Por eso: solo a quien
  aceptó, pie con BAJA, nada de promociones. El panel muestra «Calidad» y «Límite de Meta»; llega `phone_number_quality_update`.
- **Límite de mensajes:** arranca en **250 destinatarios únicos por 24 h** fuera de la ventana de servicio, **por portfolio**
  (cada consultorio crea el suyo en el alta). Sube a 2.000 cuando el consultorio **verifica su negocio** (o por volumen con
  buena calidad) y después escala solo. Un consultorio chico no llega a 250; una clínica con muchos recordatorios juntos a las
  18:00 sí: que verifique su negocio. El Titular lo ve en WhatsApp Manager › Account tools › **Messaging limits**.
- **Opt-in:** el consentimiento del paciente es nuestro (casilla + texto `wa-2026-11-v2`, o «activados por defecto» con
  declaración del Titular); lo cierra el abogado. Meta exige opt-in por escrito y lo auditaría ante una denuncia.
- **Salud (política):** los [Términos de WhatsApp Business](https://www.whatsapp.com/legal/business-terms) y la
  [política de mensajería](https://business.whatsapp.com/policy) piden no usar WhatsApp para telemedicina ni enviar o pedir
  información de salud cuando la normativa lo impide. Los avisos de turnos con fecha y hora están en el espíritu permitido,
  pero no hay una frase oficial que lo diga *(verificar con el abogado)*. Las plantillas no llevan especialidad ni motivo.
  **`cs_documento_v1` adjunta un PDF que elige el profesional** (podría ser una ficha, una indicación o un informe: datos de
  salud, sensibles en las leyes 25.326 y 26.529). Recomendación: confirmarlo con el abogado (pregunta A23) y, de ser necesario,
  limitar ese envío a material no clínico (ejercicios, comprobantes) o dejarlo apagado en el primer corte.
- **Inactividad (coexistencia):** ~14 días sin abrir la app WhatsApp Business en el celular desconectan la cuenta (ver paso 4).
- **Responder BAJA** revoca al paciente en la app; si el consultorio responde a mano desde el celular, eso no pasa por
  nosotros (D-WA2-6).
- **Un número, una cuenta de toda la plataforma** (D-WA2-2): el mismo número no puede estar en dos consultorios.
- **Versiones:** Embedded Signup v4 sigue vigente (v5 es opcional); Graph v23.0 vence el 8-oct-2027.

**Links oficiales:** [Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers) ·
[App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review) ·
[Versiones de Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions/) ·
[Implementación](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation) ·
[Coexistencia](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users) ·
[Webhooks de proveedores](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/manage-webhooks) ·
[Plantillas](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review/) ·
[Precios](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) ·
[Límites](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits) ·
[Versiones de Graph](https://developers.facebook.com/docs/graph-api/changelog/versions) ·
[Política de mensajería](https://business.whatsapp.com/policy) ·
[Verificación del negocio](https://www.facebook.com/business/help/2058515294227817)

### 0.14 T6 — Suscripción con Mercado Pago (MPS, 23-oct-2026) 🔴

**Con migración M16** (`saas_mp_subscriptions`, [RUNBOOK «M16 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en
[ARCHITECTURE ADR-027](ARCHITECTURE.md). Cobro el **día 4** (MPS-D7) por débito automático (preapproval), «Pagar con
Mercado Pago» por cargo, o transferencia con comprobante. Usa la cuenta de Mercado Pago **de la plataforma**
(`MP_ACCESS_TOKEN`), no la de los vendedores de §0.12.

**Progresión:** `SAAS_BILLING_MODE=off` en el deploy → `saas-reanchor` ([historico/PUSH-DIA](historico/PUSH-DIA.md) F1) → **`manual`** (precios en
/plataforma + `SAAS_BILLING_TRANSFER_INFO` + bucket `billing-receipts`, §0.6) → **sandbox S1-S10** → **`mp`** + redeploy.
`mp` = todo lo de `manual` **más** débito y checkout; en Production exige `MP_ACCESS_TOKEN` (y por eso
`MP_WEBHOOK_SECRET`).

| Qué | Cómo |
|---|---|
| Webhooks de la app de la plataforma | Tus integraciones → la app de `MP_ACCESS_TOKEN` → Webhooks: eventos **«Pagos»** y **«Planes y suscripciones»**, URL `https://<dominio>/api/webhooks/mercadopago` (sin `?scope=`; el checkout de cada cargo agrega `?scope=saas`). Firma con **`MP_WEBHOOK_SECRET`** (S3), no con el secreto de la app de OAuth |
| Usuarios de prueba | Un **vendedor** de prueba AR (su token hace de `MP_ACCESS_TOKEN` en el sandbox) y un **comprador** de prueba AR (autoriza el débito con la tarjeta de prueba) |
| `MP_MIN_DEBIT_CENTS` | Sin setear = 1500 ($ 15, el mínimo de MP). Entero en centavos; un valor roto frena el deploy |
| `SAAS_MP_CHECKOUT_NOTIFY` | Sin setear = `scope` (`notification_url …?scope=saas`). `panel` solo si el sandbox muestra que la URL por preferencia no llega firmada |

**Sandbox S1-S10** (lo corrés vos, con el webhook de la app apuntando a un túnel; nunca un agente). Sin flags corre
contra el simulador (`npm run diagnose:mp-subscriptions`, lo mismo que CI):

```bash
SAAS_BILLING_MODE=mp MP_CONNECT_MODE=off MP_ACCESS_TOKEN=<token del vendedor de prueba> \
NEXT_PUBLIC_APP_URL=https://<túnel> \
  npx tsx --conditions=react-server scripts/diagnose-mp-subscriptions.ts --sandbox --test-user-token \
    --payer-email <comprador de prueba>
# → S1 e imprime el init_point: autorizá con el comprador y la tarjeta de prueba. Después:
#   … --sandbox --test-user-token --preapproval <id>            → S2, S5, S6
#   … --sandbox --test-user-token --preapproval <id> --cancel   → S8 (cancela de verdad: al final)
# S3, S4, S7, S9 y S10 se miran en el log del webhook.
```

S1 preapproval `pending` sin tarjeta · S2 autorización en la página de MP · S3 aviso firmado con `MP_WEBHOOK_SECRET` ·
S4 primer débito (`subscription_authorized_payment`) · S5 cambio de monto y mínimo · S6 pausa/reanuda · S7 rechazo,
reintento y reintegro · S8 `cancelled` terminal · S9 link de pago de un cargo (`binary_mode`, 72 h, `?scope=saas`) ·
S10 rechazado (nunca `pending`) y preferencia vencida.

**Pasar a `mp`:** token de producción de la plataforma en `MP_ACCESS_TOKEN` → `SAAS_BILLING_MODE=mp` → redeploy → el
cliente vivo elige el método en Configuración → Facturación. Plataforma → Facturación del consultorio muestra el
estado de la suscripción en MP, el débito permitido, los ajustes y el re-anclaje.

### 0.15 T7 — TV de la sala en modo kiosco (23-oct-2026) 🟡

**Con migración M17** (`reception_displays`, [RUNBOOK «M17 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en
[ARCHITECTURE ADR-028](ARCHITECTURE.md). Sin consola externa: lo arma el consultorio. El riesgo es el navegador de cada
Smart TV: el **spike en una TV real** va al QA después del push (plan §31.9: Chromecast con Google TV + TV Bro, o una mini PC en kiosco).

1. **Hardware recomendado:** un **Chromecast con Google TV** o un **Fire TV Stick** con Chrome/Silk, o una mini PC con
   Chrome. El navegador propio de las Smart TV (Tizen, webOS) es el riesgo: probarlo antes de recomendarlo.
2. **Chrome en kiosco** (mini PC o notebook conectada a la TV):

   ```bash
   google-chrome --kiosk --autoplay-policy=no-user-gesture-required https://<dominio>/tv
   ```

   (En macOS: `open -a "Google Chrome" --args --kiosk --autoplay-policy=no-user-gesture-required https://<dominio>/tv`.)
   El flag evita que Chrome frene el video por la política de autoplay. Igual, la TV arranca en silencio y muestra
   «Tocá OK para activar el sonido»: la primera tecla del control (o un toque) activa el sonido y el aviso de llamado y
   pide pantalla completa. Mantiene la pantalla encendida (wake lock) y se recarga sola a las 04:00 AR.
3. **Vincular:** en la app, **/sala → Pantallas** (solo quien opera toda la agenda, nunca en soporte) → «Agregar
   pantalla» → aparece un código de 8 caracteres, **una sola vez**, que vence a los **10 min**. En la TV, `/tv` muestra
   «Vinculá esta pantalla»: se tipea el código. Tope: 10 pantallas por consultorio. Desvincular desde el mismo drawer.
4. **Video de YouTube** (opcional, por pantalla): link de un video, vivo, lista o canal en vivo; se reproduce con
   `youtube-nocookie`. La TV no muestra datos de salud: solo el nombre corto o la hora del turno.
5. **Derechos de exhibición:** pasar música o video en una sala de espera es comunicación pública. Los derechos (SADAIC
   / AADI-CAPIF si hay música) son **del consultorio**; la app lo avisa en el formulario de la pantalla.

### <a id="marca-pv"></a>0.16 PV — Marca «Consultorio Online», legales y mails obligatorios (27-oct-2026) 🔴

**Con migración M19** (`support_tickets`, [RUNBOOK «M19 en prod»](MIGRACIONES-RUNBOOK.md)), que no pide consola. Plan
§27.6; orden del día en [PUSH-DIA](historico/PUSH-DIA.md) B y B2. El código ya dice «Consultorio Online» (`lib/brand.ts:10`);
lo que queda son las consolas, que muestran el nombre que tengan cargado:

1. **Vercel Production: `RESEND_API_KEY` + `EMAIL_FROM` obligatorias** (HD-6, `lib/env.ts:69`): sin ellas el build de
   Production falla. `EMAIL_FROM` = `Consultorio Online <no-reply@mail.<dominio>>`; los mails de un consultorio salen
   como «<Consultorio> vía Consultorio Online» con la misma casilla (`lib/email/transport.ts`, `FROM_NAME_SUFFIX`). El
   dominio verificado en Resend sigue en §0.4 / §0.9.
2. **Google OAuth** (Google Cloud → OAuth consent screen): nombre de la app «Consultorio Online», logo (Sello C,
   `app/icon.svg`), dominio autorizado y los links **Política de privacidad** = `https://<dominio>/privacidad`
   y **Términos** = `https://<dominio>/terminos` (Google los pide para publicar la pantalla de consentimiento).
3. **Mercado Pago:** nombre visible de la app de MP Connect (§0.12) y de la cuenta de la plataforma. El
   `statement_descriptor` de los cobros de la plataforma (suscripción y checkout legado) ahora es **«Consultorio
   Online»** (ASCII, ≤ 22: `lib/mercadopago-saas.ts:417`, `lib/mercadopago.ts:78`). Los cobros online de un consultorio
   siguen con el nombre del consultorio (`lib/mp-connect/preference.ts:14`).
4. **Meta:** nombre de la app de Login (Facebook, §0.6) y de la de WhatsApp / Tech Provider (§0.13). Las plantillas de
   WhatsApp **no** se renombran (`[BR-9]`): ya aprobadas, cambiarles el nombre es volver a mandarlas.
5. **2FA:** las apps de autenticación ya enroladas siguen mostrando «KineSoft» (el issuer quedó en el alta); los códigos
   funcionan. Las nuevas salen como «Consultorio Online» (`lib/two-factor.ts:190`).
6. **Legales:** completar `LEGAL_ENTITY` (`lib/legal.ts`: razón social, CUIT, domicilio, `aaipRegistration`; en `null` la
   línea no se muestra) y la revisión del abogado ([LEGALES-ABOGADO.md](LEGALES-ABOGADO.md)). Versión vigente
   `LEGAL_VERSION="2026-10-31"`: cambiar el texto de fondo = una versión nueva, que desde CF6c se publica en dos pushes (A
   «publicación» con `LEGAL_NEXT` `announced` y el aviso de 15 días; B «vigencia») y **sí** pide volver a aceptar a todos,
   también a los pacientes del portal (gate por versión, C-LEG4).
7. **Identificadores que NO cambian** (`tests/unit/br-brand.test.tsx:213`): cookies `kine_*`/`ks_*`, claves
   `kinesoft:*` (locks, HMAC, secret-box), roles `kinesoft_*`, envs `KINESOFT_*`, dominio `kinesoft.app`, plantillas de
   WhatsApp y migraciones. No hay nada que renombrar en Supabase ni en Vercel.

### <a id="push-cf2"></a>0.17 CF2 + CF4 + CZ — Web Push de los avisos (02-nov / 09-nov / 15-nov-2026) 🟢 cargadas (P0 del push del 16-nov)

> **CF4 (09-nov) suma 4 eventos por persona** (ADR-039): turno nuevo para vos, turno cancelado o movido, llegó tu
> paciente y paciente nuevo. Usan **las mismas tres variables**: no hay nada nuevo que cargar. Los activa cada persona en
> Configuración → **Avisos** (ya no en «Mi agenda»), y cualquier miembro puede registrar su dispositivo (también la
> Secretaria). **Antes del push de CF4, avisarle a TMP:** quien ya activó un dispositivo empieza a recibir los 4 eventos
> y los puede apagar ahí. Sin VAPID la pestaña muestra que los avisos no están disponibles y no sale ningún push.

> **CZ (15-nov):** Martin pidió que archivar un turno le avise al paciente también por push (decisión 13). El código ya
> lo hace (`lib/patient-push-events-internal.ts:645-728`): push si el paciente tiene un dispositivo registrado y, si no,
> mail. **Por eso las VAPID pasaron de opcionales a necesarias**: quedaron cargadas en el P0 del push único del 16-nov.
> Los pasos de abajo quedan como referencia (rotación o un proyecto nuevo).

M21 y M25 ya no piden consola. Diseño en ARCHITECTURE ADR-034 y ADR-039. **Sin estas tres variables el push queda
apagado** (en Configuración → «Avisos» no aparece «Activar en este dispositivo») y el resto anda: los avisos por mail
salen igual.

1. **Generar las claves una sola vez**, en tu máquina: `npx web-push generate-vapid-keys --json` → `publicKey` (87
   caracteres, empieza con «B») y `privateKey` (43). Guardalas en el gestor de contraseñas.
2. **Vercel → Production** (las tres juntas: con una o dos el boot falla):

   | Variable | Valor | Tipo |
   |---|---|---|
   | `WEB_PUSH_VAPID_PUBLIC_KEY` | `publicKey` | normal (server-only: el navegador la recibe del server, **nunca** `NEXT_PUBLIC_`) |
   | `WEB_PUSH_VAPID_PRIVATE_KEY` | `privateKey` | **Sensitive** |
   | `WEB_PUSH_VAPID_SUBJECT` | `mailto:<casilla de soporte>` (o `https://…`) | normal (Apple exige uno válido) |

   Después, **redeploy**. Se pueden cargar en cualquier momento (se leen en cada envío).
3. **No rotarlas** salvo filtración: las suscripciones quedan atadas a la clave pública, así que rotar **invalida todos
   los dispositivos** activados (cada persona lo vuelve a activar desde «Avisos»; mientras, al profesional le llega el mail de turnos online).
4. **`NEXT_PUBLIC_PWA`: dejarla sin setear** (§0.7). `off` desregistra el service worker y con él se corta el push.
5. Nada que configurar en Google, Apple ni Microsoft: el endpoint de cada navegador ya es de su push service (la app
   solo acepta FCM, Mozilla, Apple y WNS). En iPhone/iPad el push necesita la app instalada (Compartir → Agregar a
   inicio): avisalo a los clientes junto con «cada persona activa sus avisos en Configuración → Avisos y el profesional su teléfono en
   Mi agenda» y «el reparto lo configura el Titular en Profesionales → Reparto» (plan §29.8).
6. QA en [QA «CF2»](QA.md) y [QA «CF4»](QA.md) (Android Chrome, Chrome/Edge de escritorio, iPhone con la app instalada).

### <a id="sede-cf3"></a>0.18 CF3 / CF3b — Sede digital, subdominio y marca (04/05-nov-2026) 🟡

**Con migración M22** (`cf3_precios_sede`, [RUNBOOK «M22 en prod»](MIGRACIONES-RUNBOOK.md)), que no pide consola. Diseño en
ARCHITECTURE ADR-036. La sede `consultorio-online.com/<slug>` **no necesita nada de consola**: la prende el Titular en
Configuración → «Sitio web» (o vos desde Plataforma). El logo se sube desde Configuración → General.

**CF3b (05-nov, M23 + M24, [RUNBOOK «M23 en prod» y «M24 en prod»](MIGRACIONES-RUNBOOK.md)): tampoco pide consola.** El
encabezado de la sede usa fotos de `public/sede/` (van con el deploy), la foto de cada persona vive en el bucket
`practice-assets` que ya existe (§0.11) y la paleta de TMP se asigna **después del deploy** desde Plataforma → TMP →
Ciclo de vida → «TMP (de marca)». Recomendado: que TMP suba su isotipo (`design_source/tmp-brand/tmp-isotipo-512.png`)
como logo en Configuración → General.

**Subdominio `<slug>.consultorio-online.com` (dormido; opcional).** `SITE_ROOT_DOMAIN` **sin setear** = apagado (default de
prod: el middleware se comporta como antes y `*.vercel.app` nunca matchea). Para prenderlo, el día que se decida:
1. **Vercel Pro** (los dominios wildcard no están en Hobby).
2. **DNS wildcard** `*.consultorio-online.com` en Vercel → Settings → Domains: con los nameservers de Vercel, o con un CNAME
   `*` → `cname.vercel-dns.com` en el DNS actual.
3. **Vercel → Production:** `SITE_ROOT_DOMAIN=consultorio-online.com` (sin esquema, sin `www`; el boot rechaza un valor que
   no sea dominio o que sea `vercel.app`) y `NEXT_PUBLIC_APP_URL` = el **host canónico** (`https://www.consultorio-online.com`,
   §2; el apex redirige a www): ahí van el turnero, el login y la app, porque las cookies de Supabase son host-only.
4. **Redeploy.** Verificar: `https://tmp.consultorio-online.com/` muestra la sede; `/logo` sirve el logo; cualquier otro path
   sale con 308 al host principal. El canonical sigue siendo `consultorio-online.com/tmp`.

### <a id="mb2"></a>0.19 MB2 — Mobile completo (10/11-nov-2026) 🔴 solo QA en dispositivos

**MB2 no pide nada nuevo en consolas.** No tiene migración ni variables nuevas: en el diff `2ac0635..572d0dd` no cambian
`lib/env.ts`, `middleware.ts`, `public/` ni `prisma/`, y la única dependencia nueva es `postcss-selector-parser`
(devDependency). La cookie `ks_ui` y la route del `.ics` no tienen config. El push va **después del Bloque C** (decisión de
Martin, 11-nov). Lo que queda de Martin:

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` = `https://www.consultorio-online.com` | Vercel → Production (verificar) | Antes del push de MB2. La guía de instalación se abre sola **solo** en el host de esta variable (`canonicalHostOf`, D-MB2-6), y el link «Ver en la agenda» del `.ics` sale de ella. Si apunta al apex sin `www`, que redirige a www (§2), la guía nunca se abre sola. No es una variable nueva: solo hay que confirmar el valor |
| Redirigir `kinesoft.vercel.app` → www (308) | Vercel → Domains | Pendiente de §2. Una PWA instalada desde ese origen queda atada a él: no comparte la sesión ni los avisos con la del dominio |
| Navegador de las PCs de los consultorios | Consultorios | Chrome/Edge ≥ 105 o Safari ≥ 16: el modo tablet y las hojas usan `:where()` y `:has()` (plan §33.7) |
| QA en dispositivos reales | iPhone, Android, PC a 1024×768 y 1280×1024 con modo tablet, Mac Safari | [QA «MB2»](QA.md): instalar, barra con el teclado, pie de «Nuevo turno», «Agregar a mi calendario» de Apple con la app instalada (fila 30), riel con «Más» a 1024×625 forzado, ficha rápida, sugerencia de tablet y guía de instalación. Con el push |

### <a id="pp"></a>0.20 PP — Portal del paciente (11/12-nov-2026) 🟡 en prod desde el 16-nov; falta lo de Martin

PP trajo **dos migraciones** (M27 + M28, [RUNBOOK](MIGRACIONES-RUNBOOK.md)), en prod desde el 16-nov (push único M25…M33b), y
salió **con todo apagado**: `PORTAL_AUTH_MODE` sin setear (= `link`, el link
mágico de siempre), plazos del portal en NULL («Escribile al consultorio») y `planPaymentMode = PER_BOOKING` (sin «Pagar
el plan» en el portal). El pago desde el portal anda solo con `MP_CONNECT_MODE` en `sandbox` o `live`. Lo que queda de
Martin, en este orden:

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| `CRON_SECRET` + `CRON_HOURLY_URL` | GitHub → el repo → Settings → Secrets and variables → Actions | 🔴 **Pendiente** (P6 del push del 16-nov). Secret `CRON_SECRET` = **el mismo valor** que el de Vercel Production; secret o variable `CRON_HOURLY_URL` = `https://www.consultorio-online.com/api/cron/hourly`. Lo usa `.github/workflows/cron-hourly.yml` (`"7 9-15 * * *"` UTC = 06:07-12:07 AR, solo desde `main`) para el aviso del mismo día (D-PP-26: en Vercel Hobby los crons corren una vez por día a hora inexacta). Sin los dos, el workflow falla con «Faltan CRON_SECRET o CRON_HOURLY_URL» y el aviso no sale (el resto del portal anda). Verificar: Actions → «cron-hourly» → Run workflow → verde |
| **Node 22.x** | Vercel → Settings → General → Node.js Version | 🟢 **Hecho** (P0 del push del 16-nov). Lo pide `engines` y es condición de `PORTAL_AUTH_MODE=otp` (AUDIT fila 143). Con Node 20 supabase-js tira al crear el cliente del canje («Node.js 20 detected without native WebSocket support») y el ingreso por código **falla en silencio** en el server. `package.json` ya fija `"engines": { "node": "22.x" }` (Paso 0 de CZ, `e2644d2`): **`22.x` y no `>=22`**, porque con `>=` Vercel salta solo a la próxima major. Probar primero en un Preview (comparte la DB de prod: solo deploy, sin QA de escritura) |
| «Email OTP Length» = **8** | Supabase → Authentication → Providers → Email | Antes de `otp`. La app admite 6 a 8 (PP-ZF1); 9 y 10 no (el puerto lo trata como `config` y no manda nada). **No tocar «Email OTP Expiration»** (3600 s): la comparten las invitaciones y los links del staff; los 10 min del portal los pone la app |
| Rate limit de «token verifications» | Supabase → Authentication → Rate limits | Bajarlo (canjes de `/verify` por IP). **El tope de 5 intentos y los 10 min son de la app** (`PortalOtpChallenge`) y **no cubren** el canje directo contra GoTrue con la anon key, que es pública: contra eso solo quedan el largo del código y este rate limit (ZA-1, SECURITY §30) |
| Google (portal) | Google Cloud + Supabase (§8) | Consentimiento «Consultorio Online», redirect `https://<ref>.supabase.co/auth/v1/callback` y `/auth/callback**` en Redirect URLs. El mismo provider sirve al staff y al portal |
| Facebook (portal) | Meta + Supabase (§0.6, pasos 1-7) | App Consumer con Facebook Login, dominios, `/privacidad`, `/terminos` y la URL de **eliminación de datos** = `https://www.consultorio-online.com/privacidad#eliminar-cuenta`, pasar a **Live**, App ID y secret en Supabase. Probar una cuenta de Facebook sin email (la app la rechaza con `oauth_no_email`). El ingreso del portal ofrece Google **y** Facebook (decisión 1); el staff sigue solo con Google |
| `diagnose-auth` S13-S19 | Local, con Node ≥ 22, contra Supabase real | `npx dotenv -e <env del proyecto> -- npx tsx --conditions=react-server scripts/diagnose-auth.ts --email <descartable> --confirm=<ref>` (pide también `NEXT_PUBLIC_SUPABASE_ANON_KEY` para el canje). S13-S17 + S16n = el código (emisión, canje, un solo uso, invalidación, 60 s); **S18** = el código de un link de recovery no entra por el canje del portal; **S19** = el largo configurado (WARN si es 6). Antes, en seco: `… scripts/diagnose-auth.ts --fake --otp-length 8` (contra `tests/helpers/gotrue-fake.ts`) |
| `PORTAL_AUTH_MODE=otp` | Vercel → Production + redeploy | Recién con todo lo de arriba en verde y el QA «PP» en un iPhone real ([QA «PP»](QA.md)) |
| `NEXT_PUBLIC_APP_URL` = `https://www.consultorio-online.com` | Vercel → Production (verificar) | Los links de los mails del paciente (gestión, reclamo, `.ics`), la URL del cron y la guía de instalación salen de ahí (§0.19) |
| Plazos y cobro de planes de TMP | Configuración › General › «Portal del paciente» y «Cobros online» (el Titular) | Después del deploy: TMP elige sus plazos (propuesta: 24 h cancelar, 12 h reprogramar) y su modo de cobro de planes (R10). Los demás consultorios ven el aviso «Configurá los plazos del portal» en Inicio |
| `LEGAL_VERSION` | `lib/legal.ts:12` | **No se sube** (decisión 14 de Martin, 15-nov). Los datos de la cuenta del paciente en `/privacidad` (y las cookies `ks_bm` / `ks_claim`) quedan diferidos, con el abogado (CF6 ítem 8: se sube en un push aparte, con su OK; plan §36.5) |

### <a id="f1"></a>0.21 F1 — Fotos de ejercicios y link público (13-nov-2026) 🟢 bucket listo (P0 del 16-nov); falta el QA

F1 trajo **M31** ([RUNBOOK «M31 en prod»](MIGRACIONES-RUNBOOK.md)), en prod desde el 16-nov (push único M25…M33b), y sube las fotos de los ejercicios propios al bucket `exercise-media` con el prefijo
`tenants/<tenantId>/exercises/<exerciseId>/<imageId>.jpg`. No hay variables ni flags nuevos: el link `/e/<code>` usa
`NEXT_PUBLIC_APP_URL` para la URL absoluta de la vista previa (`metadataBase`).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| Bucket `exercise-media` **privado** | Supabase → Storage → Buckets | 🟢 **Hecho** (P0 del 16-nov): privado, «Allowed MIME types» `image/jpeg` e `image/png`, «File size limit» 2 MB; el `--pre` del 16-nov lo dio PASS (antes tenía los tipos sin `image/`). ⚠️ Con ese límite y esos tipos, la media del catálogo de Plataforma que no sea JPEG/PNG de ≤ 2 MB (videos, GIF, WebP, hasta 50 MB) no sube y la action devuelve «No pudimos subir el archivo.» (hallazgo P0-DOC2-H1 de CF6a). **Decidido por Martin el 18-nov: se amplía antes del push único de CF6** (7 tipos: `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `video/mp4`, `video/webm`, `video/quicktime`; 50 MB). Para rehacerlo: si no existe, crearlo privado (sin «Public bucket»). Si tiene «Allowed MIME types», que incluya `image/jpeg` (y `image/png` para el catálogo); si tiene «File size limit», **≥ 1,5 MB** (el tope del server para una foto; el catálogo de Plataforma sube hasta 50 MB, así que conviene dejarlo en 50 MB o sin límite). Verificar con `KINESOFT_CONFIRM_PROD=<ref> npm run db:prod:precheck -- --pre`: `storage.buckets` PASS (existe y es privado). El MIME y el límite ya no los mira el precheck (el gate `pre.M31.storage` se podó en CF6a, con M31 aplicada): se revisan a mano en la consola |
| `NEXT_PUBLIC_APP_URL` | Vercel → Production (verificar) | Mismo valor que §0.19. Si apunta a otro host, la imagen de la vista previa de WhatsApp sale con una URL que no abre |
| QA en dispositivos reales | iPhone (Safari), Android, Mac (Safari y Firefox) | [QA «F1»](QA.md): fotos desde el celular, «Compartir…», impresión automática en iOS, fotos laterales impresas y la vista previa en WhatsApp. Con el push |

### <a id="ga-c6"></a>0.22 GA corrida 6 — Oferta y sitio en niveles (21-nov-2026) 🔴 después del deploy

Trae **M41, M42 y M42b** ([RUNBOOK «M41/M42/M42b en prod»](MIGRACIONES-RUNBOOK.md)), que salen en el push único después
de M40 (y antes de M42c y M42d, de WA2). No suma variables ni flags propios (la etapa de precios ya no es `PRICING_STAGE` sino un interruptor de la base). La única variable nueva de la rama GA entera es `NEXT_PUBLIC_GA_ID` (GA4-0, no de esta corrida): va **vacía** en el push y se explica en [§0.25](#ga4-gsc).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| Revisar la oferta y los precios | Plataforma › Precios | Después del deploy: **15 %** anual, Sitio **$ 149.000**, precios de lista, Individual con **30 días** de prueba, oferta hasta el 31-03-2027 y la etapa en «anual». Todo eso lo carga **M42d** (WA2, decisiones 3 y 6 del 24-nov) con su historial: no hay que cargarlo a mano. Consultorio y Clínica siguen en 0 días hasta BIL |
| Cobro del año | Plataforma › Precios / tickets | Con la etapa «anual» prendida por M42d, el pago anual se coordina por ticket (`/condiciones`) hasta BIL. Apagar la etapa o cambiar un precio desde Plataforma deja su propio rastro |
| Pedidos de Sitio PRO | Plataforma › Tickets, filtro «Tema» = «Sitio PRO» | Entran por `/contacto?motivo=sitio-pro` (origen `PRICING`, tema `SITE_PRO`); «Pedir el Sitio» desde Configuración entra con tema «Pedido del Sitio». Se otorga desde Plataforma › Sitios |
| Bucket `practice-assets` | Supabase → Storage | Lo mira `pre.M42.storage` (WARN): privado, con `image/jpeg` y límite ≥ 1 MB (las imágenes del sitio) |
| `/consultorios` | — | Visible desde el día 1; se indexa sola con 3 consultorios listados o más (`SHOWCASE_INDEX_MIN`). Moderación desde Plataforma › Sitios |

### <a id="ga-c7"></a>0.23 GA corrida 7 — Configuración y seguridad de la cuenta (21-nov-2026) 🔴 antes del push

No trae migración nueva (usa M42b de §0.22) ni variables propias (la única variable nueva de la rama GA es `NEXT_PUBLIC_GA_ID`, §0.25). Lo que tiene que estar antes de pushear la rama:

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| **`diagnose-auth` S20..S28** | Local, Node ≥ 22, contra el Supabase real | `npx dotenv -e .env.prod.local -- npx tsx --conditions=react-server scripts/diagnose-auth.ts --email <descartable> --confirm=<ref>` (con el archivo **explícito**: sin `dotenv -e` el script lee `.env`, que puede apuntar a otro proyecto); **S25** pide `--oauth-user-id <id>` de una cuenta de prueba creada con Google (sin él, SKIP) y **S26** es manual (entrar con Google después de S20: mismo usuario, email sin pisar). S27 avisa si el access token dura más de 3.600 s. En seco antes: `… --fake`. **Si S20 o S21 dan FAIL, el cambio de email no sale a prod** (avisar: se rediseña) |
| **«Secure password change» = OFF** | Supabase → Authentication → Providers → Email | Antes del push. Lo afirma **S22**: con ON, cambiar la contraseña con la sesión pide un nonce por mail y falla |
| Render de los videos | `brand-kit/` | `cd brand-kit && npm run video:render` (lo corre Martin). Las redes ya no llevan montos ni % (decisión 4 de WA2) y la promo de la oferta dice «hasta el 31 de marzo de 2027» (decisión 6) |

### <a id="ga-wa2"></a>0.24 GA tanda WA2 — WhatsApp v2, teléfonos, precios y `/condiciones` (25-nov-2026) 🔴 antes y después del push

Trae **M42c y M42d** ([RUNBOOK «M42c en prod» y «M42d en prod»](MIGRACIONES-RUNBOOK.md#m42cd)), últimas del push único. **No hay
variable nueva de WA2:** `WHATSAPP_SIGNUP_FEATURE` ya existía en `main` (T6; lo nuevo es que la coexistencia la usa) y va recién
con Meta (§0.13). La única variable nueva de la rama GA es `NEXT_PUBLIC_GA_ID` (§0.25).

| Qué | Dónde | Cuándo / cómo |
|---|---|---|
| **`WHATSAPP_MODE` sin setear o `off`** | Vercel › Production | Antes del push. WhatsApp sale apagado (decisión 8) y se prende sin redeploy de código cuando Meta apruebe |
| **`SAAS_BILLING_MODE=off`** | Vercel › Production | Antes del push. Con `off` los precios de M42d no generan cargos ni mails (RUNBOOK «M42d en prod») |
| **Abogado** | [LEGALES-ABOGADO](LEGALES-ABOGADO.md) §9b, A19-A25 | Antes del push: `/condiciones`, los botones del pie, la casilla de WhatsApp pretildada y los textos de las plantillas (las de cancelación son nuevas) |
| Mirar la cara pública | `/precios`, la home, `/condiciones` y el pie | Después del deploy: precios de lista ($23.400 / $78.900 / $136.900, 29-nov), 15 %, Sitio bonificado, vigencia de la oferta; los dos botones del pie abren el pedido con número y entra a Plataforma › Tickets con el tema «Arrepentimiento» o «Baja» |
| **Meta** | §0.13 | Después del push, en el orden del checklist (verificación del negocio primero: es lo que más tarda) |

### <a id="ga4-gsc"></a>0.25 GA4, Search Console y Bing (26-nov-2026) 🔴 después de los legales v2

El código de medición está completo y **apagado**: `components/analytics/ga-mount.tsx` no monta nada (ni script, ni banner) si
`NEXT_PUBLIC_GA_ID` está vacía. **GA4 espera a los legales v2:** la política vigente (v1) dice «sin analítica ni publicidad» y
prender GA4 antes la contradice. Orden: abogado (A25 de [LEGALES-ABOGADO](LEGALES-ABOGADO.md)) → push A → aviso de 15 días → push B
(v2 vigente) → recién ahí GA4. Search Console y Bing **no** dependen de los legales: se pueden hacer ya.

**GA4 (después del push B de legales):**

| # | Tarea | Dónde / cómo |
|---|---|---|
| 1 | Crear la **propiedad** de GA4 y un flujo web para `https://www.consultorio-online.com` | analytics.google.com › Administrar › Crear propiedad |
| 2 | **Retención de datos de eventos: 14 meses** | Administrar › Recopilación y modificación de datos › Retención de datos |
| 3 | **Medición mejorada: apagada** (desplegable del flujo web → desactivar la medición mejorada) | Flujo de datos › Medición mejorada. El código manda sus propios eventos con una lista cerrada de parámetros: la mejorada duplicaría y mandaría más de lo que el abogado revisó |
| 4 | **«Datos proporcionados por el usuario»: apagado** | Administrar › Recopilación y modificación de datos › Datos proporcionados por el usuario |
| 5 | **Google Signals: apagado** (el script ya lo manda en `allow_google_signals:false`; apagarlo también en la propiedad) | Administrar › Recopilación y modificación de datos › Google Signals |
| 6 | Cargar `NEXT_PUBLIC_GA_ID` = el id de medición (`G-XXXXXXXXXX`) en Vercel › Production | Formato `^G-[A-Z0-9]{4,20}$` (`lib/env.ts`): un valor mal pegado **frena el boot**. Es `NEXT_PUBLIC_`: se inlinea en el build, así que **cambiarla pide redeploy** |
| 7 | Redeploy y **DebugView** | analytics.google.com › Administrar › DebugView (con la extensión «Google Analytics Debugger»). Aceptar el banner de la landing: tienen que verse `page_view` y los eventos de los botones, solo en la landing, precios, ayuda, contacto y `/signup`. Entrar a `/agenda` o a un paciente: **no** tiene que salir ningún evento. Rechazar el banner: no tiene que cargarse nada de Google |
| 8 | Apagar de vuelta = vaciar `NEXT_PUBLIC_GA_ID` + redeploy | El banner y el script desaparecen |

**Search Console** (no depende de los legales):
1. search.google.com/search-console › Agregar propiedad › **Dominio** (`consultorio-online.com`) y verificar **por DNS** (registro TXT en
   el proveedor del dominio, §2).
2. Enviar el sitemap `https://www.consultorio-online.com/sitemap.xml`.
3. Dominio canónico = **`www`**: las canónicas y el sitemap salen de `NEXT_PUBLIC_APP_URL` (`lib/seo/metadata.ts`), que tiene que ser
   `https://www.consultorio-online.com`; verificar en Vercel › Domains que el dominio sin `www` redirige al `www`. Mirar «Páginas» en
   el informe de indexación a los pocos días.

**Bing Webmaster Tools:** bing.com/webmasters › importar la propiedad desde Search Console (o verificar por DNS) y enviar el
mismo sitemap.

### <a id="salida-ga-26nov"></a>0.26 Salida a prod GA · 26-nov-2026 🔴 antes y después del push

Guía completa en el plan §14 (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`); el comando de cada paso, en
[RUNBOOK «Push de la salida a prod del 26-nov»](MIGRACIONES-RUNBOOK.md#push-ga-26nov). Decisiones de Martin del 26-nov:
**push ahora** (el abogado revisa A19–A25 y el contador D-GA-1 en paralelo; si piden cambios, va un push chico), **WhatsApp sale
apagado**, **QA de Mercado Pago y de WhatsApp en sandbox después del push** y **el alta autogestionada se abre con el push**
(`SIGNUP_MODE=open`). `<ref>` = ref del proyecto Supabase de prod.

**Antes del push (Martin, consolas; las variables se cambian antes del push, así el deploy las toma):**

1. **Git:** commitear o descartar lo que haya en el árbol (`git status` limpio).
2. **Supabase:** «Secure password change» en **OFF** y «Confirm email» en **ON** (Authentication › Providers › Email); bucket
   `exercise-media` con los 7 tipos y 50 MB ([§0.21](#f1)).
3. **Diagnóstico de auth S20..S28**, primero en seco (`npx tsx --conditions=react-server scripts/diagnose-auth.ts --fake`) y después
   contra Supabase con el archivo explícito: `npx dotenv -e .env.prod.local -- npx tsx --conditions=react-server scripts/diagnose-auth.ts --email diag+auth@<dominio> --confirm=<ref>`.
   Si S20 o S21 dan FAIL, el cambio de email no sale (se frena y se rediseña).
4. **Vercel › Production** (los valores no los ve el agente: Martin confirma uno por uno):

   | Variable | Valor en el push | Por qué |
   |---|---|---|
   | `RESEND_API_KEY` / `EMAIL_FROM` | cargadas | Sin ellas **el build falla** (`lib/env.ts:560-575`) |
   | `CRON_SECRET` | cargada | Obligatoria en Production |
   | `PLATFORM_INBOX_EMAIL` | cargada | Sin ella «Suprimir» se niega con `no_inbox` y no sale la constancia de supresión |
   | `NEXT_PUBLIC_APP_URL` | `https://www.consultorio-online.com` | Links de mails, `notification_url` de MP, redirects de OAuth; canónico `www` |
   | **`SIGNUP_MODE`** | **`open`** (es el default; ponerla explícita) | Abre `/signup` a cualquiera (decisión 4). `assisted` = alta solo desde Plataforma |
   | **`NEXT_PUBLIC_GA_ID`** | **vacía** | GA4 apagado hasta los legales v2 (§0.25). Formato `^G-[A-Z0-9]{4,20}$`; es `NEXT_PUBLIC_`: cambiarla pide redeploy |
   | **`NEXT_PUBLIC_SUPPORT_EMAIL`** | el mail de soporte (opcional) | Canal que muestran la banda de acceso, `/suspendido` y «Plan y uso»; sin ella no se muestra el mail (el contacto sigue por `/contacto`) |
   | `WHATSAPP_MODE` | sin setear u `off` | WhatsApp sale apagado (decisión 2); se prende con el sandbox de Meta, §0.13 |
   | `SAAS_BILLING_MODE` | **`off`** (siempre, hasta BIL) | Con `mp` se le generarían cargos a todos los consultorios el día 4; ver D-GO-1 abajo |
   | `MP_CONNECT_MODE` | como esté (`off`) | La QA en sandbox es una ventana acotada (abajo) |
   | `KINESOFT_ALLOW_DEMO_ACTOR` | **no existe** | Bypass de login local: nunca en prod |
   | Node.js | 22.x (Project Settings › General) | `engines` lo pide; el portal con código lo necesita |
   | **`UPSTASH_REDIS_REST_URL` / `_TOKEN`** | **cargadas (recomendado antes de abrir el alta)** | D-GO-3: el límite de altas por IP real entre lambdas lo da Upstash (§4). Sin Upstash se puede abrir igual, con el riesgo anotado: el límite pasa a ser por lambda |

5. **GitHub › Secrets:** `CRON_SECRET` (mismo valor que Vercel) y `CRON_HOURLY_URL` ([§0.20](#pp), P6 del 16-nov, recomendado).
6. **Máquina:** `export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"; pg_dump --version` (17); `grep -c '^DIRECT_URL=' .env.prod.local` y
   `grep -c '^DATABASE_URL=' .env.prod.local` dan 1 cada uno.
7. **Mensaje a TMP:** ventana fuera del horario del turnero y sin importaciones durante la ventana. Lo que cambia para ellos:
   Configuración en 8 secciones; modal «Nuevo turno» servicio → días → horas; teléfonos con +54; precios públicos; Salas desde
   Consultorio; seña y multa del plan; nota del consultorio.
8. **Abogado y contador:** mandar A19–A25 y D-GA-1 ese mismo día (no frena el push).

**Mercado Pago, regla D-GO-1.** El sandbox de MP es **global**: `MP_CONNECT_MODE` no tiene lista de consultorios. Por eso la QA de
MP se hace en una **ventana acotada**, con TMP avisado, y al terminar se vuelve a `off` + redeploy. **`SAAS_BILLING_MODE` queda en
`off` siempre hasta BIL** (o staging): con `mp` le generaría cargos a todos los consultorios el día 4. La suscripción (MPS) se prueba
solo con el E2E del Mercado Pago falso (ya verde). La consola y el checklist de la ventana están en [§0.12](#mp-connect) y en
[QA «Salida a prod GA · 26-nov»](QA.md#salida-ga-26nov).

**Después del deploy (el paso D del plan §14.6):**
- `/precios` y la home: $23.400 / $78.900 / $136.900 (montos del 29-nov); 15 % pagando el año ($19.890 / $67.065 / $116.365 por mes;
  $238.680 / $804.780 / $1.396.380 por año); Sitio $149.000,
  bonificado en Consultorio y Clínica; vigencia de la oferta del día de M42d al 31/03/2027.
- `/condiciones` y el pie con «Botón de arrepentimiento» y «Darme de baja»: cada uno crea un ticket con tema «Arrepentimiento» /
  «Baja» en `/plataforma/mensajes`.
- Plataforma › Precios: el historial de M42d («Script o cron»).
- Plataforma › Sistema: los modos (WhatsApp off, MP como estaba).
- TMP sigue operando: agenda, turnero y portal en el celular.
- Después, la checklist de QA en prod con consultorios de QA (nunca TMP): [QA «Salida a prod GA · 26-nov»](QA.md#salida-ga-26nov).

**Después, sin frenar:** Meta hasta `live` ([§0.13](#whatsapp); la verificación del negocio va primero porque tarda y necesita
`LEGAL_ENTITY` y `/condiciones` publicado) · legales (push A → aviso de 15 días → push B) · GA4 ([§0.25](#ga4-gsc)) · Search Console y
Bing ([§0.25](#ga4-gsc)) · humos pendientes (CZ, CF6a/b/c, CF6d, GA C6, C7 y WA2: [QA.md](QA.md)).

### 1. Hosting / plataforma de despliegue — Vercel
- **Qué configura:** proyecto en Vercel (región `gru1` ya fijada en `vercel.json`); env vars de prod;
  branch protection en `main` exigiendo el check de CI como required; `KINESOFT_ALLOW_DEMO_ACTOR`
  **unset** en prod; `DIRECT_URL` presente (lo usa `prisma migrate deploy` del `buildCommand`).
- **Bloquea:** corte E1 #11, #15.
- **Responsable:** dueño.
- **Estado:** 🟡 (deploy activo; falta branch protection + verificación de env).
- **Gate de activación:** —

### 2. DNS y dominio
- **Qué configura:** dominio productivo del SaaS + apuntar a Vercel. El subdominio por consultorio
  (`<slug>.dominio`, sede digital) queda dormido: cómo prenderlo en [§0.18](#sede-cf3).
- **Bloquea:** email transaccional (SPF/DKIM viven acá), corte E2.
- **Responsable:** dueño.
- **Estado:** 🟢 (verificado por Martin en Vercel › Domains, 10-nov): host canónico **`www.consultorio-online.com`**
  (Production); `consultorio-online.com` y `consultorio-online.com.ar` → 308 a www; `www.consultorio-online.com.ar` →
  307 a www. **Pendiente 🟡:** `kinesoft.vercel.app` sigue sirviendo producción sin redirigir: conviene redirigirlo a
  www (Vercel › Domains › Edit › Redirect to `www.consultorio-online.com`, 308), porque una PWA instalada, sus avisos
  push y las cookies de sesión quedan atados al origen donde se abrieron.
- **Gate de activación:** —

### 3. Base de datos gestionada — Supabase (Postgres + Auth + Storage)
- **Qué configura:**
  1. **Rol de app sin BYPASSRLS `kinesoft_app`** (residual único de la RLS wholesale): hoy prod usa
     `postgres.<ref>`, que tiene BYPASSRLS → las policies no se evalúan. `prisma/roles.supabase.sql` crea los
     dos roles (`kinesoft_app` NOBYPASSRLS y `kinesoft_service` BYPASSRLS) con GRANT DML + default privileges;
     se corre con **psql** y las passwords por `psql -v` (no en el SQL Editor: usa variables de psql; ya no
     hay passwords placeholder en el repo). **Runbook único, con verificación por paso y vuelta atrás:
     [DEPLOYMENT «Setup de prod» §1](DEPLOYMENT.md)** (`db:prod:precheck -- --roles` antes y después, primero
     `DATABASE_URL_SERVICE`, después `DATABASE_URL`, verificar en `/plataforma/sistema` → «Base de datos»).
     **En local ya está hecho** (`prisma/roles.local.sql` crea los dos roles, `.env.local` → `kinesoft_app`;
     `npm run test:integration:service` ensaya el canal service como `kinesoft_service`); falta el flip de prod.
  2. **Rol de servicio `kinesoft_service` (BYPASSRLS) + `DATABASE_URL_SERVICE`** — lo crea el mismo
     `prisma/roles.supabase.sql`. Es el canal de `prismaService` (`lib/db.ts`) para las superficies
     **sin Actor** (webhook MP, booking público, auditoría de jobs) **y para todas las escrituras del
     panel Plataforma al catálogo global**. Sin esta env var, apenas se flipee `DATABASE_URL` al rol
     con RLS forzada el superadmin **no puede escribir el catálogo global**: el rol de app no puede
     tocar filas `tenantId IS NULL` (`exercise_write` exige `tenantId = app_current_tenant_id()`) y
     `ExerciseMedia`/`ExerciseArticle` no tienen policy de escritura. En local, sin la variable, cae a
     `DIRECT_URL` (el owner del Docker, superuser); `test:integration:service` la apunta a `kinesoft_service`.
  3. **Bucket `patient-files` PRIVADO** — verificación bloqueante del corte E1 (el auditor no pudo
     confirmarlo). Debe ser privado; el acceso es solo por signed URL (`getDownloadUrl`, 10 min). Desde T4,
     con límite de 25 MB, y dos buckets privados más: `patient-documents` y `practice-assets` (§0.11).
  4. **Bucket `exercise-media` PRIVADO** (nuevo, Ronda 7) — video/imagen/GIF de los ejercicios del
     catálogo global. **Hay que crearlo a mano en el proyecto Supabase de producción**: no lo crea
     el código ni ninguna migración. Privado; se sirve con **signed URLs de 1 h**
     (`lib/exercise-media.ts`). Allow-list de MIME: `video/mp4`, `video/webm`, `video/quicktime`,
     `image/png`, `image/jpeg`, `image/webp`, `image/gif`; tope **50 MB** por archivo; extensión
     saneada con `/^[a-z0-9]{1,5}$/`. Sin el bucket, toda subida desde `/plataforma/ejercicios`
     falla (la media tipo YOUTUBE sigue andando: guarda un link, no un archivo). Desde **F1** (13-nov) el mismo
     bucket guarda también las fotos de los ejercicios propios, con el prefijo `tenants/<tenantId>/exercises/…`:
     ver §0.21 (la allow-list de arriba es la del código, no la del bucket).
  5. **Password policy** de Supabase Auth (complejidad) alineada con `password-policy`.
  6. ~~Custom SMTP propio~~: desde IAM (14-oct) la app no usa los mails de Supabase (ADR-007); ver §0.4 y §7.
- **Bloquea:** RLS real en prod (residual de la Ola 2.2 / Ronda 4), escritura del catálogo global
  desde Plataforma, subida de media de ejercicios, corte E1 #14, `password-policy`.
- **Responsable:** dueño (roles/buckets/policy) + ejecutor técnico (cambio de connection strings).
- **Estado:** 🟡 (DB productiva activa; bucket `exercise-media` creado y privado desde el 16-nov; roles,
  `DATABASE_URL_SERVICE` y verificación de `patient-files` pendientes).
- **Gate de activación:** `DATABASE_URL` → `kinesoft_app`; `DATABASE_URL_SERVICE` → `kinesoft_service`;
  buckets `patient-files` y `exercise-media` creados y privados.

### 3.1 Supabase Realtime y JWT Signing Keys (SV, 14-oct-2026) 🔴

La Sala de Espera en vivo (SV) usa **Broadcast privado** de Supabase Realtime: el server publica «el turno X cambió»
(sin datos del paciente) en el canal `tenant:<id>:agenda`, y cada pestaña del consultorio lo escucha con un token
corto que firma nuestro server. Diseño en [ARCHITECTURE.md ADR-006](ARCHITECTURE.md); seguridad en
[SECURITY.md §17](SECURITY.md). **Hasta que esto esté hecho, prod corre con `REALTIME_DRIVER=off`** (la app es igual
que antes de SV y `/sala` se actualiza cada 60 s).

- **Qué configura:** prechecks R1-R4 en prod y staging; una clave HS256 si el proyecto no la tiene; «Allow public
  access» OFF; tres variables de entorno; verificación V1-V7 en staging.
- **Bloquea:** prender `REALTIME_DRIVER=supabase` (no bloquea el deploy: con `off` todo funciona).
- **Responsable:** dueño.
- **Estado:** 🟢 prendido en prod desde el 16-oct (V1-V7 11/11). Desde HF-1a (18-oct) es la **agenda en vivo de todos
  los planes** (no solo Sala de Espera) y `/plataforma/sistema` muestra la huella del secreto y «Probar desde el
  servidor» (§0.8).
- **Gate de activación:** `REALTIME_DRIVER=supabase` + redeploy.

**Qué es R4, en criollo.** Supabase firma los tokens de sesión con una clave del proyecto. Históricamente era un
**secreto compartido (HS256)**: quien lo tiene puede firmar tokens que Supabase acepta, y nuestro server lo necesita
para acuñar el token del canal. Los proyectos nuevos pueden usar **claves asimétricas** (ES256/RS256): Supabase firma
con una clave privada que no se puede exportar, y nadie de afuera puede firmar. Si el proyecto está así, hay que
**agregar una clave HS256** y poner su secreto y su `kid` en el env. Por eso el token lleva `kid` opcional: el mismo
código sirve con el secreto legacy (sin `kid`) y con una clave del sistema nuevo (con `kid`).

**R1 — existe `realtime.messages`** (SQL editor, solo lectura):
```sql
select to_regclass('realtime.messages') is not null as realtime_messages;   -- esperado: true
select c.relkind, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'realtime' and c.relname = 'messages';                  -- esperado: 'p', true
```
**R2 — no hay otras policies abiertas en `realtime`:**
```sql
select policyname, cmd, roles, qual, with_check from pg_policies where schemaname = 'realtime';
-- antes de M5: 0 filas. Después: 1 fila  kinesoft_agenda_read | SELECT | {authenticated} | … | (sin with_check)
```
Cualquier otra fila (sobre todo `INSERT` o `ALL`) se borra antes de prender el driver: dejaría publicar o leer a otros.

**R3 — Data API:** Settings → API → Data API **desactivada** (o `public` fuera de «Exposed schemas»), y la query de
[VERTICALES.md §1](VERTICALES.md) (`has_table_privilege('anon', oid, 'UPDATE')` todo `false`). Es lo que hace que el
token del canal, si se filtra, no lea tablas.

**R4 — JWT keys, API keys y Realtime:**
1. Settings → **JWT Keys** (JWT Signing Keys): ¿está activo el «Legacy JWT secret» (HS256), o el proyecto pasó a
   claves asimétricas con el legacy revocado?
   - **Legacy HS256 activo** → `SUPABASE_JWT_SECRET` = ese secreto; `SUPABASE_JWT_KID` vacío.
   - **Solo asimétricas** → crear una clave nueva de tipo **Shared secret (HS256)** como *standby* (si la consola deja
     importar el secreto, generalo con `openssl rand -base64 48`; si lo genera ella, copialo al crearla). En la lista
     de claves, cada una muestra su **Key ID**: eso va en `SUPABASE_JWT_KID`. Correr V1 con la clave en standby; si V1
     da `CHANNEL_ERROR`, promoverla a *current* («Rotate keys»): Supabase Auth pasa a firmar con HS256 y la app no
     cambia (el login no lee el tipo de clave).
2. Settings → **API Keys**: legacy `anon`/`service_role` o nuevas `sb_publishable_…`/`sb_secret_…`. Las dos sirven:
   el socket acepta cualquiera como `apikey` y el POST de Broadcast acepta la service/secret. Anotá cuál se usa.
3. Settings → **Realtime**: **«Allow public access» OFF** (solo canales privados). Con ON, cualquiera con la anon key
   (que viaja en el bundle) abre canales públicos; V7 lo verifica.

**Variables** (Vercel, Production y Preview/staging cada uno con las suyas; server-only, nunca `NEXT_PUBLIC_`):
`REALTIME_DRIVER` (`off` → `supabase`), `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_KID` (opcional). Con `supabase` en
Production el build falla si falta el secreto, la service key, `NEXT_PUBLIC_SUPABASE_URL` o `_ANON_KEY`. Detalle en
[DEPLOYMENT.md](DEPLOYMENT.md) («Required environment variables»).

**V1-V7 en staging** (con `REALTIME_DRIVER=supabase` en staging y un tenant de prueba; necesita `ws`, ya en
devDependencies). Lee el env del proceso, no imprime secretos, rechaza localhost y exige `--confirm` = project ref:
```bash
npx dotenv -e .env.staging.local -- npx tsx --conditions=react-server scripts/realtime-verify.ts \
  --tenant <tenantId> --confirm=<project-ref>
```
| # | Qué verifica | PASS |
|---|---|---|
| V1 | Token propio → canal privado `tenant:<id>:agenda` | `SUBSCRIBED` |
| V2 | Token de otro tenant / sin token / vencido | `CHANNEL_ERROR` (nunca `SUBSCRIBED`) |
| V3 | `channel.send` de un cliente con token propio | no llega a otro suscriptor (sin policy INSERT) |
| V4 | El token fuera del canal: PostgREST (`/rest/v1/Tenant`), GoTrue (`/auth/v1/user`), Storage (**POST** `/storage/v1/object/list/patient-files`) | rechazado (401/403/404/42501) o lista vacía por RLS |
| V5 | Publish REST con la service key | **202** y llega al listener de V1 |
| V6 | 20 publicaciones | p95 de recepción < 1 s |
| V7 | «Allow public access» OFF: join **público** sin token al mismo topic | rechazado; si suscribe, el mensaje no cruza al canal privado (y avisa que hay que apagarlo) |

Sale con código 1 si algún chequeo falla. V5/V6 publican mensajes efímeros `availability` en el topic del tenant de
prueba (una pestaña abierta ahí hace un `router.refresh()`, nada más). A mano: `/sala` en dos navegadores de staging,
«Llegó» en uno aparece en el otro en < 2 s.

**Rotación** (sin código): crear la clave HS256 nueva como standby → cargar su secreto y `kid` en Vercel → redeploy
→ V1 → promoverla → revocar la vieja cuando no queden tokens vivos (duran 10 min). Si se rota el **secreto legacy**,
cambia también la anon/service legacy: actualizar esas variables en el mismo redeploy.

**Orden** (RUNBOOK «Deploy de SV»): M5 en la cadena única → deploy con `off` → env → staging `supabase` + V1-V7 →
prod `supabase` + redeploy. Volver atrás = `REALTIME_DRIVER=off` + redeploy.

### 4. Rate-limiting gestionado — Upstash Redis
- **Qué configura:** crear una DB Redis en Upstash (región **sa-east-1**; una para prod y otra para
  staging) y setear `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` en Vercel (Production y
  Preview). El código ya rutea a Upstash cuando están; sin ellas cae a memoria per-lambda (inútil en
  serverless). Desde A3a (30-sep-2026) un Upstash caído o lento (>1,5 s) cae a memoria con el log
  `rate_limit.upstash_fallback` en vez de romper el login, y las claves llevan prefijo `rl:<VERCEL_ENV>:`.
- **Bloquea:** corte E1 #1 (rate-limit real en superficies públicas). Findings `c1-ratelimit-inmemory`,
  `rate-limit-inmemory-activo-prod`.
- **Responsable:** dueño.
- **Estado:** ⏸ diferido por Martin el 09-nov; **el 26-nov pasó a «recomendado antes de abrir el alta»** (D-GO-3, §0.26): con
  `SIGNUP_MODE=open` el límite de altas por IP real entre lambdas lo da Upstash. Sin Upstash se puede abrir igual, con el riesgo
  anotado. Las dos variables siguen **recomendadas** (no obligatorias: enmienda E1 de CF4) y, sin ellas, el rate limit es por lambda. Cuando las cargue, pasan a
  `REQUIRED_IN_PRODUCTION` en `lib/env.ts` (cambio de código chico) y se cierran AUDIT CF4 filas 1 y 31.
- **Gate de activación:** `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` presentes.
- **No tocar:** el fallback a `memory()` ante error de transporte debe preservarse.

### 5. Monitoreo de errores — Sentry
- **Qué configura:** cuenta Sentry + proyecto. Desde A3b (30-sep-2026) `@sentry/nextjs` está instalado y es
  **no-op total sin DSN**. Variables (Vercel, scope build + runtime):
  - `SENTRY_DSN` — obligatoria para activar; también define a dónde van los reportes de CSP.
  - Opcionales: `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT` (sin ellas no se suben sourcemaps),
    `SENTRY_TRACES_SAMPLE_RATE` (default 5% en prod, 0 en el resto), `SENTRY_DEBUG`.
  - Solo servidor/edge: **no hay SDK de cliente** (presupuesto de bundle) → errores del navegador fuera hasta C1.
- **Bloquea:** corte E1 #8; A3 (QA de observabilidad). Findings `m1-sentry-no-wired`, `sentry-no-cableado`.
- **Responsable:** dueño.
- **Estado:** 🔴 (código listo; falta el DSN).
- **Gate de activación:** `SENTRY_DSN` presente.

### 6. Pagos — Mercado Pago
- **Qué configura:**
  1. **Checkout de turnos (legado):** `MP_WEBHOOK_SECRET` verificado en Vercel (la ruta da 503 sin él).
     Legado: era con la cuenta de la plataforma y desde T5 no lo usa nadie (`TURNERO_CHECKOUT` sin setear). El webhook
     sigue igual (AUDIT §5.4).
  1b. **Cobros online con la cuenta del vendedor (T5, ADR-026):** app de MP con OAuth + PKCE, webhook «Pagos» con
     secreto, usuarios de prueba, sandbox S1-S16 (S12-S16 = reintegro, búsqueda y reapertura de CF5; scope `write`) y
     progresión off → sandbox → live: **§0.12**.
  2. **Suscripción:** transferencia con comprobante (PL-2b, §0.6, ADR-016) y, desde T6, débito automático y «Pagar con
     Mercado Pago» con la cuenta de la plataforma (MPS, cobro el día 4, MPS-D7, ADR-027): webhooks «Pagos» + «Planes y
     suscripciones», sandbox S1-S10 y `off → manual → mp` en **§0.14**.
- **Bloquea:** checkout de turnos (corte E1 #2). Ya no bloquea el cobro del plan: es manual (PL-2b, §0.6; la Ola 2.4 quedó superada por PL).
- **Responsable:** dueño.
- **Estado:** 🔴 cobros online (T5) en código y probados con el MP falso; app de MP, sandbox y `live` pendientes (§0.12).
- **Gate de activación:** cobros online: `MP_CONNECT_MODE` + `SECRET_BOX_KEYS` + `MP_OAUTH_CLIENT_ID/SECRET` + `MP_CONNECT_WEBHOOK_SECRET` (§0.12). Legado: `MP_WEBHOOK_SECRET`.

### 7. Email transaccional
- **Qué configura:** Resend con dominio propio (subdominio `mail.<dominio>`, SPF/DKIM/DMARC) para invitaciones,
  verificación de signup, recuperación de contraseña, reset por admin y portal. La app lo llama por `fetch`
  (`lib/email/resend.ts`); Supabase no manda nada. Detalle en **§0.4**.
- **Bloquea:** el build de Production. Desde HD-6 (PV) `RESEND_API_KEY` y `EMAIL_FROM` son obligatorias con
  `VERCEL_ENV=production` (§0.16): sin ellas el build falla. Con las dos pero el dominio sin verificar, Resend rechaza y
  la UI de invitaciones ofrece copiar el link.
- **Responsable:** dueño.
- **Estado:** 🟢 dominio y Resend con `EMAIL_FROM` hechos (ver «Estado al 17-nov» arriba; el build de Production los
  exige desde HD-6).
- **Gate de activación:** `RESEND_API_KEY` + `EMAIL_FROM` en Vercel (Production) con el dominio verificado.
- **Si Resend rechaza:** `scripts/diagnose-email.ts --from-name "" --expect-domain <dominio>` y la tarjeta «Últimos
  mails que no salieron» de `/plataforma/sistema` (**§0.9**).

### 8. Identidad / OAuth
- **Qué configura:** proveedores OAuth. **Google** y **Facebook** están en el **código** (PL-2e,
  `POST /api/auth/oauth/{google|facebook}`, botones del login y del signup); a los dos les falta la **consola**:
  - Google: Google Cloud → credenciales OAuth (cliente web) con la redirect URI `https://<ref>.supabase.co/auth/v1/callback`
    → Supabase de prod → Authentication → Providers → **Google** (Client ID y Secret). Depende de la Site URL y de
    `/auth/callback**` en Redirect URLs (§0.4). Verificar: `GET https://<ref>.supabase.co/auth/v1/settings` →
    `"google": true`. Se prueba de verdad recién después de cargarlo en Supabase.
  - Facebook: app de Meta para Login (**no** la de WhatsApp, §0.13) + provider en Supabase (§0.6).
  - **Apple** requiere cuenta de Apple Developer (paga).
- **Bloquea:** nada del push: sin provider, el botón termina en «Ese método de ingreso no está disponible por ahora».
- **Responsable:** dueño.
- **Estado:** 🟡 Google (código listo, provider de prod pendiente) · 🟡 Facebook (código listo, consola pendiente) ·
  🔴 Apple. (Antes decía «🟢 Google»: era el código, no la consola; contradecía al ROADMAP, que lo tiene pendiente.)
- **Gate de activación:** credenciales del proveedor en Supabase Auth.

### 9. Analítica de producto/uso — GA / Vercel Analytics / Google Business
- **Qué configura:** cuentas + tags (con gate de consentimiento antes de inyectar cualquier tag de
  terceros). SEO técnico (`sitemap.ts`/`robots.ts`) es código → sesión `seo-analytics`.
- **Bloquea:** validación del SaaS productivo (no bloquea corte). Finding `sin-sitemap-robots` (código).
- **Responsable:** dueño (cuentas/tags) + ejecutor técnico (SEO técnico).
- **Estado:** 🔴
- **Gate de activación:** IDs de medición + consentimiento cableado. GA4 está construido y apagado (`NEXT_PUBLIC_GA_ID` vacía); las tareas de consola están en [§0.25](#ga4-gsc) y esperan a los legales v2.

### 10. Observabilidad de performance — APM
- **Qué configura:** APM / monitoreo de query-perf (diferido).
- **Bloquea:** nada del corte. Finding `m3-no-apm`.
- **Responsable:** dueño.
- **Estado:** ⏸ diferido.
- **Gate de activación:** ≥5 tenants activos O primer incidente de latencia p95.

### 11. Legal — bucket D
- **Qué configura:** términos y condiciones, política de privacidad, y el marco regulatorio de
  historia clínica en Argentina (**Ley 26.529** — retención/derechos del paciente). Afecta la
  retención de HC y un eventual borrado a pedido del paciente.
- **Bloquea:** corte E2 (signup público). Mitigado: desde A2 (30-sep-2026) no existe el borrado
  definitivo de pacientes, solo Archivar.
- **Responsable:** asesor legal / decisión de negocio.
- **Estado:** 🟡 desde PV (27-oct): `/terminos` y `/privacidad` publicadas (`app/(legal)/`, textos AAIP Disp. 10/2008,
  subencargados) con casilla obligatoria en el alta, el onboarding, las invitaciones y el alta asistida
  (ARCHITECTURE ADR-030/031 «Legales»). Falta `LEGAL_ENTITY` y la revisión del abogado (§0.16).
- **Gate de activación:** revisión legal completada.

### 12. Marca — bucket E
- **Qué configura:** dominio de marca, favicons, `manifest`/PWA, assets. La landing se trabaja aparte.
- **Bloquea:** corte E2 (sin datos fabricados / assets en su lugar).
- **Responsable:** dueño / diseño.
- **Estado:** 🟡 desde PV: marca «Consultorio Online» con logo Sello C, íconos, OG y manifest en código
  (`lib/brand.ts`, `app/icon.svg`, `app/apple-icon.tsx`, `app/opengraph-image.tsx`, `app/manifest.ts`). Faltan las consolas (§0.16) y el dominio de marca.
- **Gate de activación:** assets entregados.

### 13. Mensajería — WhatsApp Business (Cloud API de Meta)
- **Qué configura:** avisos automáticos por WhatsApp (turno agendado, reprogramado y **cancelado**, recordatorio con
  «Confirmo» / «No puedo ir», compartir ficha) con el número **del consultorio** o, si no tiene, **el del profesional** del
  turno (con coexistencia: sigue en la app WhatsApp Business), por Embedded Signup v4 y la Cloud API de Meta, con
  Consultorio Online como Tech Provider (ADR-029 y ADR-062). **Se descartaron Twilio y 360dialog** (T6, ADR-029): sin intermediario, el consultorio paga
  sus conversaciones a Meta. El link `wa.me` de «Compartir turno» sigue igual y no necesita nada.
- **Bloquea:** solo los avisos automáticos. El código está completo y probado con el Meta falso.
- **Responsable:** dueño (verificación del negocio, app, Tech Provider, sandbox) + cada consultorio y cada profesional
  con número propio (su número y su medio de pago en Meta).
- **Estado:** 🔴 consola de Meta pendiente; código listo (`WHATSAPP_MODE=off`).
- **Gate de activación:** `WHATSAPP_MODE` + `WHATSAPP_APP_ID/SECRET` + `WHATSAPP_CONFIG_ID` +
  `WHATSAPP_WEBHOOK_VERIFY_TOKEN` + `SECRET_BOX_KEYS` (+ `WHATSAPP_SIGNUP_FEATURE` para la coexistencia). Paso a paso en
  **§0.13**.
