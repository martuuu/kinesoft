# KineSoft — Estándar de testing (diagrama de la suite)

> **Qué es este documento.** El diseño de la suite de tests de KineSoft — la Parte 4 del
> [ENGINEERING-MANUAL.md](ENGINEERING-MANUAL.md) instanciada para este producto. **Es un diagrama,
> no la implementación:** define las capas, qué se testea en cada una, los guards estáticos y el
> checklist de QA manual. La implementación se ejecuta en las sesiones `ci-gate-minimo` (capa 1) y
> `suite-integracion` / `ci-pipeline-completo-y-guard` (capas 3-4 + guards) del [ROADMAP.md](ROADMAP.md).
>
> **Estado actual (01-oct-2026, cierre de B-pre; los conteos de ES1 y ES2a están en los gates de AUDIT §Ronda 14 y 15):**
> - **Unit (capa 1):** **1156 tests en 51 archivos** (`tests/unit/*`), sin DB ni red. Corren en CI y deben pasar
>   con `TZ=UTC` **y** con `TZ=America/Argentina/Buenos_Aires`. Al cierre del Bloque A eran 252/19. B-pre sumó el
>   motor (`availability-{day,ranges,slots,classify,next-free,recurrence}`), `public-booking-engine`,
>   `booking-schedule` (caracterización), `capabilities`, `catalog-{normalize,import-core,data}`, `agenda-layout`,
>   `reception-state`, `schedule-validate` y los estados puros de la UI (`*-state.test.ts`).
> - **Unit sin base, a propósito (CF3):** `vitest.config.ts` fija `DATABASE_URL`, `DIRECT_URL` y `DATABASE_URL_SERVICE` a
>   `postgresql://unit-tests-no-db@127.0.0.1:1/…` (puerto muerto). Prisma Client carga `.env` cuando el proceso no trae
>   `DATABASE_URL`, y `.env` puede ser **prod**: un unit que llegue por error a una query tiene que fallar con
>   `ECONNREFUSED`, nunca conectarse. No se saca (AUDIT §5.87). Un test que necesite base va a `tests/integration/`.
> - **Render tests (capa 2 liviana):** `tests/unit/render/*.test.tsx` (agenda-client, practitioner-day-view,
>   day-lock, reception-view, public-booking-wizard) con `renderToStaticMarkup` en entorno node, sin jsdom ni
>   testing-library (`vitest.config.ts`: `esbuild: { jsx: "automatic" }` + include de `*.test.tsx`). Afirman el
>   markup visible (columnas, ocupación, badges, estados), no la interacción.
> - **Integración (capa 3):** **28 archivos en `tests/integration/`, 395 tests** (rol `kinesoft_app`; con owner
>   BYPASSRLS, 379 + 16 skip). Al cierre del Bloque A eran 13/175. B-pre sumó `agenda-backfill`, `agenda-defaults`,
>   `authz`, `availability-actions`, `availability-loader`, `bookings-availability`, `bookings-reception`,
>   `catalog-admin`, `catalog-import`, `catalog-tenant`, `day-lock`, `locations-schedule`, `practitioner-config`,
>   `tenant-business-hours` y `time-blocks`. Corre las **server actions reales** con `getActor()` real; solo se
>   mockean la cookie/headers, la red de Supabase (+ el admin client, para que ningún test mande mails reales) y
>   el runtime de cache de Next (`tests/helpers/integration-setup.ts`). CI la corre con **los dos roles**.
> - **E2E (capa 4):** Playwright (OPS-6, 18-oct): **49 tests en 19 specs** al cierre de T6/T7 (23-oct; + el login del
>   proyecto `setup`) (`tests/e2e/`), `npm run test:e2e`. Ver «Capa 4». Los conteos de unit e integración de arriba son
>   del 01-oct: al 10-nov (CF4) hay 602 archivos de unit (con `render/`), 358 de integración y 36 specs E2E
>   (los números de tests, en el gate de cada ronda).
> - **CI:** typecheck → unit (TZ=UTC y TZ=AR) → guard → build → reporte de bundle; y el job `integration`
>   (Postgres efímero, migraciones desde cero, rol app + owner). En todas las PR y ramas de trabajo.
> - **Performance:** baseline de A1 y multi-profesional de B4.6 en [PERF.md](PERF.md) (`npm run test:perf`, solo
>   local). Agenda multi: `npm run test:perf -- tests/perf/agenda-multi.perf.test.ts`.
> - **Catálogo:** `npm run catalog:import` (dry-run contra el Docker local; `-- --apply` escribe). Los tests de
>   integración corren el import solo contra local. tsc de `scripts/`: `npx tsc -p scripts/tsconfig.json --noEmit`
>   (el tsconfig raíz excluye `scripts/`).

### Cómo correr la integración (A1.1)

```bash
docker compose up -d db                      # Docker :5433 con las migraciones aplicadas
npm run test:integration                     # rol kinesoft_app (RLS aplicada)
npm run test:integration:owner               # owner BYPASSRLS (= prod hoy); el tripwire RLS se saltea avisando
npm run test:integration -- <archivo|patrón> # uno solo
```

- La fábrica (`tests/helpers/tenant-factory.ts`) crea tenants efímeros con el cliente owner y los borra en orden
  explícito. La limpieza vieja fallaba siempre en silencio y dejaba tenants huérfanos.
- Identidad del actor por test: `asUser(userId)` (`tests/helpers/actor.ts`).
- Algunos comportamientos difieren según el rol: `appRoleBypassesRls()` (`tests/helpers/db-role.ts`).

### Contrato A2: bugs conocidos escritos como `it.fails` — ✅ todos dados vuelta (30-sep-2026)

A1.1 los escribió con la expectativa **correcta** (fallaban por la aserción, no por setup). A2 los dio vuelta a
`it(...)` como parte del gate de cada sesión; ya no queda ningún `it.fails` en `tests/` y la matriz
`authz-matrix` no tiene filas con `failsUntil`. Los títulos conservan el prefijo `[sesión]` para rastrearlos.

| Sesión | Test | Archivo | Estado |
|---|---|---|---|
| A2-S06 · H1 | `deleteBooking` de un turno con copago cobrado a mano → rechaza | bookings-write | ✅ |
| A2-S06 · H1 | `deleteBooking` de un turno con la OS confirmada → rechaza | bookings-write | ✅ |
| A2-S06 | toggle de cobro con `expectedUpdatedAt` viejo → rechaza | bookings-write | ✅ |
| A2-S06 | reactivar un CANCELLED sobre cupo lleno → pide sobreturno | bookings-write | ✅ |
| A2-S06 | alargar la duración sobre cupo lleno → pide sobreturno | bookings-write | ✅ |
| A2-S06 | `createBookingsBatch` con paciente de otro tenant → rechaza sin escribir | bookings-write + authz-matrix | ✅ |
| A2-S06 | `createBooking` con profesional de otro tenant → rechaza sin escribir | bookings-write + authz-matrix | ✅ |
| A2-S06 · `p2002-target-null-bajo-rls` | bajo RLS, el P2002 con `target: null` da el mensaje accionable, no un segundo turno | bookings-write | ✅ |
| A2-S08 · H2 | re-guardar la misma obra social conserva `Coverage.copagoCents` | patient-coverage | ✅ |
| A2-S08 | `updatePatient` con email vacío lo borra | patient-coverage | ✅ |
| A2-S08 | preview de copago del modal = lo que cobra el turno (OS libre) | patient-coverage | ✅ |

### Convenciones nuevas de A2/A3

- **Webhook de MP por la ruta firmada** (`tests/integration/mp-webhook.test.ts`): el test llama al `POST` real de
  `app/api/webhooks/mercadopago/route.ts` con una firma HMAC real (secreto de test) → `verifyWebhookSignature` →
  `consumeWebhook` → Postgres. Lo único mockeado es el SDK `mercadopago` (`Payment.get`, el detalle del pago) y el
  rate-limit. No se llama a `consumeWebhook` directo: se saltearía la firma y el anti-replay.
- **Rate-limit en integración:** los tests que mandan dos veces al mismo destinatario (invitaciones, portal)
  llaman a `__rateLimitInternals.reset()` (`lib/rate-limit.ts`) entre llamadas, porque el bucket de 1 cada 10 min
  por destinatario es compartido y el segundo caso daría "Probá de nuevo en N s". En unit, `rate-limit.test.ts`
  mockea `fetch` para Upstash (error de red → fallback, timeout, respuesta inválida, purga, claves compuestas).
- **Reloj explícito:** `isHoldingCapacity`, `buildPublicSlots`, `paymentHoldState` y `listOpenSessions` reciben
  `now`; los tests lo fijan en TZ=UTC en vez de mockear `Date`.

### Patrones nuevos de B-pre

- **Oráculo literal + paridad.** Antes de reemplazar un camino viejo se lo congela como oráculo
  (`lib/booking-schedule.ts` = el código de ef3281f, caracterizado en `tests/unit/booking-schedule.test.ts`) y el
  nuevo se compara contra él sobre una **matriz** (horarios × duraciones × cupos × sets de turnos) y una **semilla**
  aleatoria fija: `nextFreeSlot` ↔ suggest viejo, `buildPublicSlots` viejo ↔ nuevo, barrido optimizado ↔
  `classifyInstant` paso a paso. `tests/unit/public-slots.test.ts` quedó **sin cambios**. El oráculo no recibe
  callers nuevos: se borra en el contract.
- **Carrera determinística con `pg_locks`.** Para probar un lock sin `sleep`: la tx A toma el lock y queda abierta;
  la B se lanza y el test espera (polling) a ver una fila `pg_locks` con `locktype = 'advisory' AND NOT granted`;
  recién ahí A commitea y se afirma que B vio la fila de A (`tests/integration/bookings-availability.test.ts:441`).
  Sin el lock, el test falla siempre, no a veces.
- **Test que lee el SQL de la migración.** `tests/integration/agenda-backfill.test.ts` extrae del archivo de la
  migración el bloque entre `>>> BACKFILL agenda_foundations BEGIN` y `<<< … END`, lo parte por `;` y lo ejecuta
  contra tenants efímeros (acotado con el GUC `kinesoft.backfill_tenants`): prueba el SQL literal que corre en prod,
  la idempotencia (segunda corrida = 0 cambios) y que `updatedAt` no se toca. Regla del bloque: sin `;` dentro de
  una sentencia.
- **Barrido de tenants de test** solo de más de 30 min (`sweepOrphanTestTenants`, `tests/helpers/tenant-factory.ts:208`):
  con varias corridas a la vez, un barrido más agresivo borraba el tenant de otra corrida en curso.
- **Gate de integración en solitario:** el gate de ola corre la integración sin otras sesiones usando el mismo
  Docker (comparten la base: tests de carrera y de conteo se contaminan con la corrida vecina).

### Patrones nuevos de ES2a (M1 `plans_booking_link`, 04-oct-2026)

- **Fixtures de Planes por insert directo:** `tests/helpers/plan-factory.ts` (planes, sesiones, turnos vinculados y un
  **fixture legacy**: `totalSessions` ≠ filas, 00:00Z, sin `practitionerId`) con el cliente owner. No pasa por actions:
  un test de schema tiene que probar que **la base** rechaza, no la validación de una action. `deleteTenantDeep` borra
  `ProgramAuthorization` y `PatientChangeRequest` antes que planes y pacientes.
- **Tests de schema:** `plans-m1-schema` (objetos con su nombre, cada CHECK, únicos parciales con su `indexdef`,
  RESTRICT, idempotencia por tenant, `Prisma.DbNull`), `plans-m1-backfill` (lee el bloque `>>> BACKFILL
  plans_booking_link` literal, como `agenda-backfill`), `plans-m1-new-tables` (las 2 tablas nuevas e identidad del
  portal), bloque M1 en `rls-isolation` (B no lee ni escribe lo de A con `kinesoft_app`) y `plans-dedupe` convertido a
  post-M1 (dry-run = 0).
- **Tests que solo valen en un rol, con skip visible.** Las FKs compuestas son la única red bajo BYPASSRLS: con
  `kinesoft_app` RLS frenaría antes y el verde no probaría nada. Esos bloques usan `describe/it.skipIf(!BYPASS)` y, si
  se saltean, imprimen un `console.warn("[archivo] SKIP …")` que dice con qué comando corren
  (`npm run test:integration:owner -- <archivo>`). Al revés, la guarda "sin BYPASSRLS falla fuerte" del backfill solo
  corre con el rol app. Un skip silencioso es un falso verde: siempre el aviso.
- **Mapa de RLS de las tablas viejas fijado** en `plans-m1-schema.test.ts` (`relrowsecurity`/`relforcerowsecurity` de
  cada tabla: forzadas vs. sin RLS). Si una migración futura cambia el RLS de una tabla existente o agrega una tabla
  vieja a la lista, **se actualiza el mapa a propósito** en la misma sesión, con el porqué; si falla sin que nadie lo
  haya buscado, es una regresión.
- **Códigos de error:** un CHECK llega como 23514, un único como P2002 y un RESTRICT/FK como **23503** (P2003), no 23001.
  `pgCode` en `plans-m1-schema.test.ts` normaliza las tres formas en que Prisma los devuelve.

### Patrones nuevos de EV0 (verticales y /plataforma, 07-oct-2026)

- **Factory con entitlements:** `createEphemeralTenant` (`tests/helpers/tenant-factory.ts`) acepta `vertical`, `plan` y `publicBookingEnabled`. Los **turnos
  online arrancan prendidos en los tests** (`publicBookingEnabled ?? true`) y **apagados en la base** (default de M2,
  opt-in): así los tests del turnero anteriores a EV0 siguen probando el wizard, y el caso "apagado" se pide explícito
  (`public-booking-disabled.test.ts`). Un test que dependa del default real de la base no usa la factory.
- **Mocks de `getActor` necesitan `entitlements`** (`{vertical, plan, publicBookingEnabled}`): sin eso,
  `modulesFor(actor.entitlements)` revienta (TypeError) y el test falla por la razón equivocada.
  Las sesiones de ES2b/ES3 que mockean el actor lo suman (enmienda S22b).
- **Vertical General como control negativo:** los gates de módulo se prueban con un tenant `GENERAL` (OWNER) que
  intenta escribir y lee `[]`, **más** el control Kine que sí puede (`module-guards`, `exercise-entitlements`,
  `ev0-review-fixes`). Una fuga cross-tenant que solo existe con BYPASSRLS (facetas, prefill) se prueba con el rol
  owner.
- **M2 con roles temporales:** `tenant-verticals-m2.test.ts` extrae el bloque `>>> REVOKE_DATA_API` del SQL y lo corre
  contra roles `anon`/`authenticated` creados en el test (el Docker no los tiene). Los marcadores no se mueven.

### Patrones nuevos de ES2b (Planes P2, 07-oct-2026)

- **Carreras con orden de llegada fijo: `raceBehind`** (`tests/integration/plans-concurrency.test.ts:147`). Un
  "holder" (tx del owner) toma la clave advisory por la que se compite; cada competidor se lanza **de a uno** y se espera
  a que entre a la cola (`waitForAdvisoryWaiter(db, key, {minWaiters: i+1})`) antes de lanzar el siguiente; recién
  ahí se suelta el holder. La cola de un lock exclusivo de Postgres es **FIFO**, así que cada orden de llegada es un
  caso determinista (`it.each` sobre los órdenes) y se afirman **los dos lados**: quién gana, que el otro no escribió
  nada y que nadie terminó en error genérico; más los invariantes que valen en cualquier orden (cupo 1, sin turnos
  duplicados del paciente). Sin sleeps.
- **Carreras de filas con `pg_blocking_pids`, transitivo.** Para locks de fila (no advisory) se espera con
  `waitBlockedBy(pid, n)` sobre `pg_blocking_pids`. Ojo: el segundo que espera **la misma fila** figura bloqueado por el
  **primer waiter**, no por el holder; la query lo cubre con el `EXISTS` de un nivel
  (`plans-concurrency.test.ts:112-115`, `plans-engine-fixes.test.ts:96-99`). Filtrar solo por el pid del holder deja
  el test colgado o falso verde.
- **"Sin 40P01" se prueba por el resultado.** `applyDayLock`, `createTimeBlock`, `createBooking` y `updateBooking` no
  reintentan y tapan cualquier excepción con un error genérico: que terminen con un resultado de dominio prueba que
  ningún deadlock los tocó. Las escrituras de Planes reintentan una vez (`withTxConflictRetry`): que terminen bien cubre
  "40P01 no persistente". Los tests de carrera de S11x corren en los **dos roles**, con un tenant propio de un
  profesional y un servicio con cupo 1 y días futuros distintos por test.
- **`plan-factory`** (`tests/helpers/plan-factory.ts`, de ES2a) siembra planes, sesiones y turnos vinculados por
  **INSERT directo**, nunca por las actions que se testean, y trae el fixture legacy (R-LEGACY). `nextSlot()` da un
  instante único por turno para que el único paciente-instante no interfiera con lo que se mide. **Cambio de ES2b:**
  `deleteTenantDeep` (`tenant-factory.ts`) borra antes los planes de **otros** tenants que apuntan a sede, servicio o
  profesional del tenant (FKs simples): sin eso el sweep fallaba.
- **Tests post-integración** (C14): los que ejecutan código de otra sesión de la misma ola (motor contra el verificador
  real, core con la sincronía) se corren en la mini-integración, no en el gate de la sesión.
- **Presupuesto de statements** con `tests/helpers/query-counter.ts`: el alta de un plan de 20 filas es un test
  (≤ 60, `plans-create.test.ts:460`); mover, re-planificar y el dashboard miden con el mismo helper. Medidos en ES2b:
  agenda 16 (techo), Seguimiento 20, Biblioteca 35. Un fix que suma una sentencia lo dice en el comentario (fixer del
  motor: replan +1, generar/vincular/adoptar +1).

### Patrones nuevos de SR (Salas, 08-oct-2026)

- **Cache real opt-in y la clave afirmada:** `useRealUnstableCache()` (`tests/helpers/integration-setup.ts:43`) prende
  un Map real con la clave que arma Next 14.2 y **devuelve `{ keyParts }`**, el registro de los `keyParts` de cada
  llamada. Los tests de cache **afirman la clave** (`own:<pid>` / `tenant`, `dashboard-revenue-scope.test.ts:223-240`),
  no solo "cada actor ve su número": el mock también serializa los argumentos y `practitionerId` viaja como argumento,
  así que el test viejo seguía verde aunque se borrara el scope de los `keyParts` (revisión (a) de SR). Es opt-in: un
  cache real en toda la suite volvería stale las lecturas de los tests que escriben y leen sin revalidar.
  `usePassthroughUnstableCache()` lo apaga.
- **`installQueryCounter()` reusa un singleton por proceso** (`tests/helpers/query-counter.ts:31-50`), como `lib/db.ts`.
  Motivo: antes cada archivo que mockeaba `@/lib/db` creaba 2 clientes Prisma (con su pool) que nunca se cerraban; con
  los tests de SR que miden statements (varios con concurrencia) la integración completa agotaba las 100 conexiones de
  Postgres y fallaban tests ajenos. Pico medido después: 60. No crear clientes Prisma por archivo en un helper.
- **Tests "de hoy" con piso en el inicio del día AR.** Un instante "una hora antes de ahora" cae **ayer** entre las
  00:00 y las 01:30 AR, y Recepción (con razón) rechaza un turno de otro día. `todaySlot` usa
  `max(now − 1 h, dayWindow(toARDateKey(now)).start)` (`plans-sync-bookings.test.ts:74-82`). Todo fixture relativo a
  "hoy" lleva ese piso.
- **Sin salas = igual, contra HEAD.** Los cambios de UI que tienen que dejar igual a un consultorio sin salas se
  compararon contra el markup de `ad50059` con tests temporales (agenda 15/15 byte a byte) y el test de
  `practitioner-day-view` quedó sin diff. El golden fijo queda en C1 (AUDIT `golden-sin-salas`).
- **Módulo aislado por bundle con test:** `tests/unit/agenda-layout.test.ts:533-539` afirma que `agenda-layout.ts` no
  re-exporta `buildRoomColumns` (si vuelve, el first load de `/agenda` lo paga).
- **Concurrencia de sala:** holder con la clave de sala o de sedes + `waitForAdvisoryWaiter({minWaiters: 2})` para alta
  contra alta, bloqueo de sala contra alta, `archiveRoom` contra alta y guardados de Configuración simultáneos
  (`locks-room`, `bookings-rooms`, `bookings-core-rooms`, `locations-schedule-rooms`). Los índices únicos parciales
  muerden fixtures con `new Date()`: escalonar los instantes (`dashboard-revenue-scope.test.ts:90-104`).

### Patrones nuevos de SV (Sala de Espera realtime, 13/14-oct-2026)

- **Publisher fake global, a mano.** `tests/helpers/integration-setup.ts:125` mockea `@/lib/realtime-publisher-internal`
  con `realtimeFake` (`tests/helpers/realtime-fake.ts`) en **toda** la integración **y** el perf (comparten el setup):
  el `.env.local` puede traer una service key real y ningún test puede publicar de verdad (segunda defensa: driver
  default `off`). Registro a mano (`calls`, `fail`, `latencyMs`, `reset()`), no `vi.fn`: con vitest 2.1.9 un `vi.fn`
  que tira a través de un mock rompía el test aunque el código lo atrapara; por eso `fail` devuelve `{ok:false}` (como
  el real) en vez de tirar. Los unit del hook usan `__setRealtimePublisherForTests`.
- **«Post-commit» con `onCall`.** `realtimeFake.onCall` corre antes de que el publish responda: el test lee la fila ahí
  y afirma que ya está commiteada (si el hook corriera dentro de la tx, la lectura desde otra conexión no la vería).
- **Emisión por write-path** (`tests/integration/realtime-emission.test.ts`): **una llamada = un POST** por action, con
  los refs exactos (`practitionerId`, `roomId`, `kind`, `prev` en movimientos); batch de 20 → 1 llamada con 20 refs;
  estado de plan sin turnos → 0; `fail=true` → la action sigue `ok` y la fila quedó. Incluye Planes, turnero, webhook
  y candado. Los huecos encontrados se escribieron como `[SV08-gap]` con la expectativa correcta y los dio vuelta el
  fixer. Un write-path nuevo de `Booking` suma su caso acá.
- **`fetch` fake** (`tests/helpers/fetch-fake.ts`, `makeFetchFake({status, delayMs, rejectWith})` → `{fetch, calls}`):
  respeta `signal.abort`, así el timeout de 1,5 s y el breaker se prueban con fake timers sin red.
- **Drivers con `deps` inyectables** (`lib/realtime-client-supabase.ts`, `-local.ts`): `RealtimeClient`,
  `EventSource`, timers y `getToken` entran por parámetro; Node 20 no tiene `WebSocket`/`EventSource` y los tests corren
  sin jsdom con `vi.useFakeTimers`. Mismo patrón en el chime, el título de pestaña, el motor de avisos
  (`createArrivalAlertsEngine`) y el polling de `/sala` (`startSalaOffPolling`): lo que no es cableado de React se
  testea directo.
- **Tabla de verdad SQL con stubs en ROLLBACK** (`tests/integration/reception-call-m5.test.ts`): el Docker local no
  tiene schema `realtime`, `auth.jwt()` ni roles `anon/authenticated`. El test extrae el bloque guardado de M5 entre
  los marcadores `REALTIME_POLICY`, crea los stubs (`realtime.messages` con RLS, `realtime.topic()` y `auth.jwt()`
  leyendo GUCs, rol `authenticated`) en una tx que termina en ROLLBACK y afirma la policy real (una sola, `SELECT`,
  sin `with_check`) y la visibilidad con claims propios/ajenos. No se mueven ni renombran los marcadores.
- **Render «`off` = SR».** `tests/unit/render/agenda-client.test.tsx` con `useRealtime` mockeado en `off` y snapshot:
  con el driver apagado la agenda no cambia.
- **`guard-realtime` probado por mutación.** `GUARD_REALTIME_ROOT=<copia del árbol>` corre el guard sobre una copia
  mutada (policy `FOR ALL`, `SECURITY DEFINER`, `NEXT_PUBLIC_` en el secreto, write-path sin hook, import estático de
  realtime-js) sin tocar el repo. Corre dentro de `npm run guard:isolation`.

### Patrones nuevos de IAM (Identidad y acceso, 14-oct-2026)

- **Fake de GoTrue** (`tests/helpers/gotrue-fake.ts`): implementa `AuthAdminPort` en memoria (usuarios, links
  emitidos, `email_exists`, `failNext`, registro a mano de `calls`). Se inyecta con
  `__setAuthAdminForTests(fake)` y se limpia en el `afterEach` con `__setAuthAdminForTests(null)`. Cada supuesto
  sobre GoTrue está marcado **[S1]…[S11]** en el archivo y lo verifica `scripts/diagnose-auth.ts` contra Supabase real
  (lo corre Martin). Si un supuesto cae, se corrige el fake y el puerto, **no el test**. Sin fake, el puerto devuelve
  `code: "config"` (el setup de integración mockea `getSupabaseAdminClient` a `null`).
- **Transporte de mail de test + sink de `EmailLog`:** `__setEmailTransportForTests(fn)` (`lib/email/index.ts:65`)
  reemplaza solo el despacho; normalización, log y el sink a `EmailLog` siguen corriendo, así el test afirma el mail
  (kind, destinatario, link a `/auth/confirm` con el `next` esperado) **y** la fila de `EmailLog` (`emailToHash`, sin
  email en claro ni link). Patrón en `tests/integration/team-admin.test.ts`, `invitations-email.test.ts`,
  `portal-auth.test.ts`, `signup.test.ts`. Los transportes reales (Resend/Mailpit) se prueban en unit con
  `tests/helpers/email-fetch-fake.ts` (body JSON y headers de respuesta, respeta `signal`).
- **Guards estáticos de identidad** (unit, sin DB):
  - `tests/unit/email-match.test.ts` — ningún `email: { equals, mode: "insensitive" }` a mano en `lib/`/`app/`
    (con canario del detector).
  - `tests/unit/email-confirm-guard.test.ts` — `email_confirm: true` / `emailConfirm: true` solo en la activación, el
    puerto, `create-tenant` y `diagnose-auth` (AUDIT §5.26).
  - `tests/unit/actor-practitioner-guard.test.ts` — `actor.practitionerId` nunca crudo en un `where`, en `===`/`!==`
    contra algo que no sea `null` ni en SQL; más los helpers (`ownPatientsWhere`, `isActorPractitioner`,
    `revenueScopeFor`, `canManageBlocksFor`) con `null`.
  - `tests/integration/invitations-email.test.ts` — `lib/invitations.ts` sin cliente admin ni `inviteUserByEmail`;
    `signup.test.ts` afirma que no se llama `auth.signUp` ni `resetPasswordForEmail`.
- **Lógica de acceso pura** (`lib/access-logic.ts`, `tests/unit/access-logic.test.ts`): `resolveAccessState` y
  `chooseActiveTenant` se prueban por tabla (aceptada/pendiente/suspendida × con/sin `Practitioner` × rol); el bucle
  [A] quedó como caso «kine de A acepta B» en `tests/integration/access-loop.test.ts`.
- **M6 objeto por objeto:** `tests/integration/identity-m6.test.ts` (índices de `Practitioner`, columnas nuevas,
  `EmailLog` con RLS) en los 2 roles; mismo molde que `rooms-m4` y `reception-call-m5`.

### Patrones nuevos de EV2 (Evoluciones de HC, M9, 15/16-oct-2026)

- **Carreras check → escritura con `pg_blocking_pids`.** Para probar la ventana entre el chequeo de la app y el
  INSERT/DELETE (turno borrado mientras se crea la nota, nota creada mientras se borra el turno, share quitado entre
  dos envíos): una tx «sostenedora» toma el lock de la fila y queda abierta; el test lanza la action real y espera con
  `waitBlockedBy(pid)` (`tests/integration/clinical-notes-write.test.ts:73`, polling de `pg_stat_activity` con
  `pid = ANY(pg_blocking_pids(a.pid))`) a que la action quede bloqueada; recién ahí la sostenedora commitea. Sin
  sleeps: el orden es determinístico y el test falla siempre si falta la traducción del 23503/P2003/23505.
- **Presupuesto de sentencias por página** (`tests/integration/clinical-notes-timeline-perf.test.ts`):
  `installQueryCounter()` (`tests/helpers/query-counter.ts`) en el `vi.mock("@/lib/db")` cuenta las sentencias de
  datos del símbolo real (`getPatientTimeline`) y las compara entre un paciente con 10 notas y uno con 1.000 + 200
  sesiones (≤ 4, constante: anti N+1); además hace `EXPLAIN` de la sentencia **exacta** registrada (texto +
  parámetros, después de `ANALYZE`) y afirma que no hay Seq Scan sobre `ClinicalNote`. **Una medición de calentamiento
  antes de la primera que se afirma:** la integración corre en un solo fork con los clientes contados compartidos entre
  archivos, y en la corrida completa la primera medición sumaba una sentencia ajena (8 vs 7; solo el archivo pasaba).
- **Guard de superficies** (`tests/unit/clinical-notes-guard.test.ts`, unit sin DB): recorre portal, ⌘K, turnero
  público, Plataforma, sala, realtime, notificaciones, mails, CSV y exports internos y falla si alguno menciona
  `clinicalNote`/`ClinicalNote`; también que nadie escriba `revision:` en un write de `clinicalNote` (la sube el
  trigger). El detector de `revision:` tiene su canario (anti falso verde) y el guard falla si no encuentra superficies.
- **M9 objeto por objeto** en los 2 roles (`tests/integration/clinical-notes-m9.test.ts`): triggers que rechazan
  DELETE/TRUNCATE **también al owner**, ventana de 24 h + 10 min, revisión por trigger, parcial de una viva por turno,
  FKs compuestas. Las notas sembradas se limpian con `deleteTenantDeep` (modo réplica, solo superusuario local).

### Patrones nuevos de VX (cara pública y cimientos visuales, 15/16-oct-2026)

Todos unit (corren en `TZ=UTC npm test`, sin DB ni server) y sobre el **árbol real** de archivos; cada uno falla si
su alcance queda vacío (anti falso verde).
- **`tests/unit/public-surface-imports.test.ts`** (C-F3): recorre el grafo de imports real (no un grep plano) desde
  cada superficie pública de C-F7 (landing, auth, estado, invite, 404, turnero, portal) y falla si alcanza
  `framer-motion` o una primitiva con motion/provider (`toast`, `modal`, `drawer`, `confirm-dialog`, `UIProviders`).
- **`tests/unit/public-claims.test.ts`** (§3.4 del brief): lista de claims prohibidos (WhatsApp, Google
  Calendar, AFIP, AES-256, HIPAA, testimonios, porcentajes, «pantalla de la sala», «Matrícula», IA…; más un caso
  propio: la landing no promete cobrar turnos con Mercado Pago) sobre los archivos públicos; una
  excepción se justifica en el código con `// claim-ok: <evidencia archivo:línea>`.
- **`tests/unit/ui-ratchets.test.ts`** + `ui-ratchets.baseline.json` (C-F5): conteos que **solo bajan** —
  `<Link>` con `<Button>` adentro, `outline: none`, placeholders demo («Movare»/«Camila»), literales de estado del mapa
  de F2. Si sube, falla; si baja, imprime el número y el integrador de la ola regraba el JSON (nunca una sesión).
- **`tests/unit/tokens-contract.test.ts`** (C-F1): los tokens de `:root` existen con su valor y las clases de C-F2
  los consumen. Complementa `design-tokens.test.ts` (todo `var(--x)` usado está definido; las variables de `next/font`
  van en su allowlist). `tests/unit/input-placeholder-contrast.test.ts` calcula el contraste AA del placeholder con el
  valor del token.
- **`tests/unit/bundle-groups.test.ts`** (C-F6): cada ruta del build cae en un grupo de `scripts/bundle-groups.mjs` y
  el orden de match es el esperado. El presupuesto en sí lo corta `node scripts/check-bundle-budget.mjs` después de
  `next build` (bloqueante para public/turnero/portal en CI). `tests/unit/csp-public.test.ts`: CSP sin Google Fonts.
- **`tests/unit/module-wall-page-cut.test.ts`** (VX-Z B1): todo `page.tsx` bajo un `layout.tsx` con `moduleWall`
  corta al inicio con `moduleWall(...) !== "ok"` (layout y página corren en paralelo; sin el corte la página consulta y
  loguea `ForbiddenError` en cada visita al muro).
- **`tests/unit/codemod-status-colors.test.ts`**: el codemod de F2 es idempotente (segunda corrida = 0 cambios) y
  respeta sus exclusiones (mails, `next/og`, atributos SVG).
- **Formularios sin JS:** las pantallas de auth y el portal usan `useFormState` con una server action directa
  (`components/auth/auth-form-actions.ts`, `app/(portal)/portal/portal-link-action.ts`); el estado se deriva del
  resultado, así el form funciona antes de hidratar (`tests/unit/auth-form-actions.test.ts`).

### Patrones nuevos de ES4 (portal, matrices, soak y perf de planes, 15/16-oct-2026)

- **Matrices de permisos como tabla viva.** `tests/integration/authz-matrix.test.ts` (staff: XT, OWNER, BASIC,
  ASSISTANT, BILLING, GENERAL, SUPPORT × cada action) y `tests/integration/portal-authz-matrix.test.ts` (portal: P, P-otro,
  P-sinvínculo, P-sinverif, STAFF, consultorio suspendido × cada superficie). Cada celda llama al **símbolo real** y
  afirma el efecto (fila escrita o intacta, `{ ok:false }` con el copy). Lo que la tabla dice y el código no hace queda
  como celda `fails: "<sesión>"` (= `it.fails`) con su slug de AUDIT; el día que se arregla, el test avisa y se da vuelta.
  Las respuestas del portal se comparan con el **copy literal** (un cambio de texto rompe la matriz a propósito).
- **DTO por allowlist recorrido entero.** `portal-account.test.ts` y la matriz del portal recorren todas las claves del
  DTO contra un `Set` literal (`ALLOWED_KEYS`): una clave nueva (aunque la UI no la pinte) rompe el test hasta que se
  agrega a mano. Sumar una clave es una decisión de PHI, no un refactor.
- **Soak** (`tests/integration/plans-soak.test.ts`): N rondas concurrentes de alta de plan, doble clic, reprogramación
  cruzada y turno suelto sobre las mismas claves de cupo. Afirma: ninguna action tira, ningún P2002/40P01 crudo, cupo 1
  respetado y `pg_stat_database.deadlocks` sin subir (cuenta los 40P01 que el retry absorbe).
- **Perf de planes y del portal** (`tests/perf/plans.perf.test.ts`, `npm run test:perf`): cuenta sentencias con el
  harness de `agenda-multi` sobre ~6.900 turnos y 150 planes vinculados. Presupuestos: `createPlan` 20 filas ≤ 60 en 1 tx,
  `previewPlan` ≤ 30, agenda con planes ≤ +5 % contra `agenda-multi.json`, `requirePortalPatient` ≤ 3, home del portal
  ≤ 1 por consultorio; el resto con techo medido. Un presupuesto incumplido es `it.fails("[ES4-S26s] …")` hasta el fix
  (los tres de S26s se dieron vuelta en P4.Z). `PERF_OUT_DIR=<scratchpad>` para no ensuciar el árbol.
- **Flakes por la hora:** un test que arma un turno «dentro de una hora» cae mañana pasadas las 23:00 AR. Para «hoy» se
  usa un instante de HOY en AR (`localToARIso(`${toARDateKey(now)}T12:00`)`), nunca `now + Δ` (ES4-Z,
  `support-session.test.ts`).
- **Redirects de server actions:** `redirect()` tira un error con `digest = "NEXT_REDIRECT;<tipo>;<url>;<status>"`; los
  tests leen la URL del digest (`redirectOf` en `portal-invite.test.ts` y `portal-identity.test.ts`).

### Patrones nuevos de PF2 (una tx por loader, actor memoizado, 16-oct-2026)

- **Presupuesto de transacciones por página** (`tests/integration/pf2-{dashboard,profile,agenda,config}-budget.test.ts`):
  se mide el loader REAL con los mismos argumentos que la página (`loadAgendaPage(actor, { monday, patientId })`,
  `loadPatientProfilePage(actor, id, noteBookingId)`…) con el contador de `tests/helpers/query-counter.ts` (instalado
  con `vi.mock("@/lib/db")`, sin tocar el loader) y se afirma `transactions ≤ N` y sentencias con techo. Además, paridad:
  lo que el loader entrega es igual a lo que armaban los lectores de antes (un lector copiado que diverge pone el test
  rojo). Corre en los dos roles.
- **Actor memoizado** (`tests/integration/actor-memo.test.ts`, `pf2-tx-budget.test.ts`): cada «request» es un
  `requestAsyncStorage.run(store, …)` propio; el store lleva el usuario de Supabase y el frasco de cookies de ese
  request (mocks de `next/headers` y `@/lib/supabase/server` que leen del store), así dos requests concurrentes
  (`Promise.all`) pueden ser de usuarios/consultorios distintos. Una resolución = una lectura de acceso por el canal de
  servicio (contador real). Casos fijos: N `getActor()` = 1; concurrentes no comparten; `switchTenant` invalida; un
  negativo no se memoiza; fuera de Next (sin store) no hay memo.
- **`AsyncLocalStorage` global en el setup de integración** (`tests/helpers/integration-setup.ts`): `next start` lo
  instala antes de cargar Next; la suite corre en un solo fork y Node cachea la instancia de
  `request-async-storage` entre archivos, así que si un archivo la cargaba antes sin el global quedaba la falsa
  («Invariant: AsyncLocalStorage accessed…»). Pasaba solo con el orden de `test:integration:owner`.
- **Contar sentencias con un cliente con `log: query`:** los eventos de Prisma llegan por un canal aparte y pueden
  entregarse después de que resuelve la query. No vaciar el array y medir: delimitar cada medición con una sentencia
  marcadora y esperar a verla (`availability-loader.test.ts`, «no suma statements»).
- **Perf:** `loaders.perf` mide `agenda.page` y `paciente` sobre los loaders de la página; `compare.ts` aplica la regla
  estricta absoluta `agendaPayloadBytes ≤ 400 000` (`tests/unit/perf-compare.test.ts`).
- **TTFB:** `scripts/perf/ttfb.mjs` hace su propio `next build` con las URLs del GoTrue falso (`NEXT_PUBLIC_*` se
  inlinean al compilar): con `--no-build` sobre un build normal todas las rutas dan 307.

### Patrones nuevos de T6/T7 (TV, WhatsApp, suscripción con MP y QA por plan, 22/23-oct-2026)

- **Simuladores, siempre.** Nada contra Meta, Mercado Pago ni una TV reales:
  - **Meta falso** (`lib/whatsapp/fake-graph.ts` + `app/api/whatsapp/fake/[...path]`, 404 fuera de `WHATSAPP_MODE=fake`):
    alta embebida, plantillas, media, mensajes con estados por webhook **firmado** a la ruta real, números mágicos
    (131026, 131042, timeout, 130429) y panel en `/api/whatsapp/fake/panel`. En tests, `tests/helpers/whatsapp-fake.ts`
    (`installFakeGraph`, `connectFakeWhatsApp`, `pressButton`, `sendInbound`) y `fakeGraphEmitStatus` del simulador
    para el `failed` asíncrono (`lib/whatsapp/fake-graph.ts:394`).
  - **MP falso de la suscripción** (`lib/mp-connect/fake-mp-saas.ts`, sobre el de T5): preapprovals, débitos, checkout,
    reintegro y «cancelar desde MP», con webhooks firmados con `MP_WEBHOOK_SECRET`. En tests,
    `tests/helpers/mp-saas-fake.ts` (`installSaasFakeMp`, `walkFakeSubscriptionCheckout`).
  - `npm run dev:local` (= `dev:mpfake` = `dev:wafake`) prende los dos; los `diagnose-*` (S1-S13 de WhatsApp, S1-S10 de
    la suscripción) corren contra el simulador por defecto y `--sandbox` lo corre solo Martin.
- **Matriz por plan** (`tests/integration/plan-routing-matrix.test.ts`, QA-M): 4 planes × 2 verticales × roles contra el
  **oráculo** (`modulesFor` + cupos de `lib/saas-plans-logic.ts`), sin duplicar la tabla a mano: muros por segmento, menú,
  pestañas de Configuración, cupos, estados de acceso (prueba vencida → solo lectura, `past_due`, suspendido con HC
  legible) y overrides de Plataforma. Corre con los dos roles.
- **Escenarios de costo en integración.** WhatsApp en `off` = 0 sentencias en el hook, con control de que el contador sí
  las ve prendido (`wa-s2-hook.test.ts:145`); la agenda en `off` sin query extra (`wa-s7-agenda.test.ts:127`); la
  conciliación con reloj falso del 3/4/5 y corte por presupuesto (`mps-2b-sync.test.ts:269,302`).
- **`mp-webhook.test.ts` intacto.** La rama SaaS se prueba en `mps-2b-webhook.test.ts`; el legado tiene que seguir verde
  sin tocar su test (AUDIT §5.4).
- **Guards nuevos en la unit:** `whatsapp-guard` (`tests/unit/whatsapp-guard.test.ts:9-16`: Graph solo en
  `lib/whatsapp/graph.ts` y el simulador; tablas `WhatsApp*` solo desde `lib/whatsapp/*-internal.ts`; el simulador solo
  desde su ruta y los tests; plantillas sin servicio, notas ni diagnóstico; logs sin teléfono), `tv-csp`, `inf-dev-safe`
  y el grupo `display` en `bundle-groups`. Ninguno corre dentro de `guard:isolation` (AUDIT `t6t7 wa-guard-fuera-de-isolation`). `public-claims` prohíbe
  «whatsapp» en el turnero y el portal salvo `// claim-ok:`.
- **E2E en serie, nunca dos builds a la vez.** Cada sesión corre su spec y al final la suite entera. Para corridas largas
  (suite completa, gate) en la Mac: `caffeinate -i npm run test:e2e` (si la Mac se duerme, el `next start` y el GoTrue
  falso se cortan y la corrida falla a mitad).

### Patrones nuevos de PV (antes de vender, 27-oct-2026)

- **Tests primero por ID:** `[TK-1..21]`, `[LG-1..8]`, `[IN-1..6]`, `[BR-1..9]`, `[HD-1..16]` arrancaron como `it.fails` y
  se dieron vuelta. Símbolos reales: el POST del sign-out (`hd2-sign-out`), el del webhook de MP (`hd4-mp-webhook-cap`),
  `createBooking` en HD-13 y HD-16, `listPatients` y `exportPatientsCsv` en `hd10-patients-pagination`.
- **Carreras con advisory lock:** `tk-s1-ticket-cap-race` lanza envíos simultáneos del mismo usuario y afirma que el
  tope diario no se pasa (ZA B5).
- **`m19-support-tickets`** verifica los objetos de M19 en los dos roles (SERVICE_ONLY de `SupportTicketNote`
  invisible para `kinesoft_app`).
- **E2E con reloj falso:** `idle.spec` usa `page.clock`; bajo el reloj falso el fade de framer no termina (ni con `clock.resume()`), así que `toBeVisible` es lo máximo que se puede afirmar de un `Modal`: la opacidad se verifica a mano (QA.md «PV»).
- **Guards nuevos en la unit:**
  - `tests/unit/server-surface-guard.test.ts` (HD-1): todo export de un `"use server"` tiene llamador (o auto-llamada
    desde otro export del mismo módulo) o está en `ALLOWLIST` con motivo ≥ 20 caracteres (25 al cierre); una entrada
    que ganó llamador o cuyo export ya no existe falla; todo `*-internal.ts` lleva `import "server-only"`.
  - `tests/unit/brand-literal.test.ts` **estricto** desde BR-Z: «KineSoft» / «Kinesoft» = 0 en `app`, `components`,
    `lib`, `hooks`, `scripts`, `public` y los `.ts`/`.mjs` de la raíz; el literal nuevo solo en `lib/brand.ts`;
    allowlist vacía. Los identificadores en minúscula o mayúscula sostenida no cuentan.
  - `[BR-9]` (`tests/unit/br-brand.test.tsx:213`): los identificadores preservados (cookies `kine_*`/`ks_*`, claves
    `kinesoft:*`, roles, cache del SW, UID del ICS) **siguen existiendo** con la grafía vieja.
  - `zf1b-idle-surfaces` fija que exports, `/cuenta` y `/plataforma` chequean `kine_idle`.

### Patrones nuevos de CF (feedback del cliente, M20, 30-oct-2026)

- **Tests primero por ID** (§28.6): `[CF-M1..2]`, `[CF-K1..3]`, `[CF-E1..7]` (motor en TZ=UTC), `[CF-L1..4]` (locks),
  `[CF-C1..3]`, `[CF-W1..5]`, `[CF-P1..4]`, `[CF-A1..5]`, `[CF-PL1..3]`, `[CF-F1..3]`, `[CF-I1]`, `[CF-N1]`, `[CF-H1]`,
  `[CF-RT1]`. Ojo: `[CF-D1]`/`[CF-D2]` son tests del **formulario del turnero**, no los defaults CF-D1/D2 (CLAUDE.md).
- **Carve-out de paridad:** la regla nueva va en tests nuevos (`cf-e-engine`); los fijados
  `availability-classify.test.ts:372` y `booking-schedule.test.ts:434` **no se editan** (AUDIT §5.27).
- **Carreras `[CF-R1..3]` en los dos roles** (`tests/integration/cf-race-two-services.test.ts`, `cf-locks-pday`): 09:30 + 60'
  vs 10:00 + 60' de servicios distintos → entra una; turnero vs staff; plan vs alta sin 40P01. Quien espera, espera en
  `pday` (lo afirman con `pg_locks`). Fixtures que pisan servicios a propósito (`as2-interval-cap`, `as2l-…`) llevan
  `allowParallelServices: true`.
- **`m20-cf-agenda-rules`** verifica los objetos de M20 en los dos roles y que el INSERT viejo de `Practitioner` toma el
  DEFAULT.
- **E2E `cf-*`** (`tests/e2e/cf-{agenda-rules,config,day-lock,misc,secretaria,turnero}.spec.ts`, fixture
  `tests/e2e/support/cf.ts`). El del candado arrancó con `test.fail` por el bug del diálogo (anterior a CF) y se da
  vuelta con ZF2.
- **Guard post-build de server actions** (`npm run check:actions`, `scripts/check-server-actions.mjs`): todo
  `createServerReference("<id>")` de `.next/static/chunks/**` existe en `.next/server/server-reference-manifest.json`.
  Corre **después del build seguro** (abajo), exit 0 obligatorio; contra un `.next` viejo da 1. Unit con fixtures:
  `tests/unit/cf-rt-check-server-actions.test.ts`. Existe porque el realtime pasó en verde meses sin andar: el E2E corre
  con `REALTIME_DRIVER=off` y el driver `local` no usa la action.
- **Perf `[CF-PERF1]`:** `f.createBooking` 31/5, lote 182/22 y update con las mismas sentencias con la regla prendida y
  apagada. `tests/perf/plans.perf.test.ts` no tiene JSON de referencia: `compare.ts` no lo vigila (AUDIT «Ronda CF»).
- `vitest --project unit` no existe en este repo: `npm test` o `npx vitest run <archivos>`.

### Patrones nuevos de CF2 (caja, reparto y avisos, M21, 02-nov-2026)

- **IDs `[CF2-<sesión><n>]`** (ej. `[CF2-TS1-3]`, `[CF2-ZF3-1a]`); no se usa `CF2-D*` para no chocar con D-CF2-1..20.
- **Fixture de la caja** `tests/helpers/caja-fixture.ts` (`seedCajaFixture(t, { now })` + `normalizeCajaGroups`): sobre
  un tenant de `createEphemeralTenant`, siembra por el canal owner 3 profesionales (A recibe, B destina, C sin regla),
  cobros de las 4 fuentes (copago manual con y sin medio, seña online previa, `OnlineCharge` PAID/REINTEGRADO/ACTIVE,
  `Payment` legado, OS con arancel y una cobertura vieja que no debe usarse), un cobro a las 23:30 AR del día anterior y
  un turno reasignado; reparto B → A al 20 % que se **cierra a las 13:00 AR** y se reabre al 25 % (el cobro de
  13:00:00.000 cae en la nueva). Los `expected.day/month` están **calculados a mano** (con la cuenta en el comentario),
  nunca con el código bajo test; incluyen un empate .5 (half-up) y el caso donde redondear por medio da un centavo
  menos que por grupo. Usar `now` ≥ 16:30 AR. Lo reusan `cf2-caja`, `cf2-caja-page` y `cf2-dashboard-cash` (y lo valida `cf2-caja-fixture`), y fija la
  paridad Σ grupos = `revenueAmountsInTx` (`[CF2-PS2-2]`). Reglas sueltas: `addRevenueShare` de la factory.
- **Web Push mockeado: solo `web-push`** (es la red: el POST cifrado al push service). `vi.mock("web-push", …)` con un
  `sendNotification` programable por endpoint (`ok`, `status` 404/410/500 como `{ statusCode }` de `WebPushError`, o
  `hang` para el timeout) y un contador de cargas, que prueba el `import()` diferido: con VAPID y sin dispositivos, o con
  los canales apagados, `web-push` **ni se carga** (`[CF2-TP8]`, `[CF2-TS1-1]`). VAPID por `vi.stubEnv` con claves P-256
  reales generadas en el test (`createECDH("prime256v1")`); `webPushVapid()` lee el env en cada llamada. El sender,
  `prismaService` y `PushSubscription` son los reales (`cf2-push-sender`, corre igual en los dos roles porque escribe
  por el canal service). El E2E corre sin VAPID: el push queda para el QA manual en dispositivos reales.
- **Orden campana → realtime** (`[CF2-TS1-2]`): el fake del publisher afirma que la fila de `Notification` ya existe
  cuando sale el evento; arrancó `it.fails`.
- **Reparto en los dos roles** (`cf2-revenue-share`): gate, ids de otro consultorio, grafo (propio, mutuo, cadena),
  cerrar + abrir con audit, CAS, carreras (`[CF2-PS3-7..9]`: gana exactamente una; un escritor sin lock cae por el único
  parcial y la tx entera se revierte) y export. CHECKs y trigger de solo cierre en `m21-cf2`; cierre al suspender/quitar/bajar de
  plan/deshabilitar (`cf2-zf3-revenue-share-members`, con soporte por cookie real). `m21-cf2` además verifica los
  objetos de M21 (`[CF2-MIG1..9]`) y que el INSERT viejo de `Practitioner` toma los DEFAULT.
- **E2E `cf2-*`** (`tests/e2e/cf2-{agenda,cobro,caja,pacientes,mi-agenda}.spec.ts`, fixture `tests/e2e/support/cf2.ts`:
  `createCf2Tenant` / `deleteCf2Tenant`): cada spec arma **su** consultorio Clínica con Titular «Laura Pérez»,
  profesional «Martín Gómez» y Secretaria con la factory (nunca seeds) y lo borra al final; no toca el global-setup.
- **Guard de first-load** `tests/unit/cf2-first-load-guard.test.ts`: recorre los imports estáticos de la agenda (BFS) y
  pone tope a lo que suma el tag de cobro (1.100 B, `[CF2-MU10]`); `[CF2-MU8]` comprueba que el recorrido no pasa en
  vacío. Las piezas pesadas nuevas (Mes, modal de cobro de Recepción, drawer de `/sala`, panel de la campana, diálogo de
  `useConfirm`) van por chunk diferido (ZF4).

### Patrones nuevos de CF4 (pasarela de 15 min, avisos push por evento y roles, M25, 09-nov-2026)

- **Conteos:** gate de CF4 (10-nov): unit 9314 (601 archivos) · integración 4461 (358 archivos) en los 3 roles · E2E 100. Detalle en [AUDIT «Ronda CF4»](AUDIT.md#ronda-cf4).
- **IDs `[CF4-<sesión><n>]`** (ej. `[CF4-BTN1]`, `[CF4-MPW3]`, `[CF4-TPX2]`, `[CF4-PNK7]`, `[CF4-MIG1]`); los fixers del
  cierre usan archivos `cf4-zf1-*`. No existe `[CF4-D*]` (chocaría con D-CF4-1..11).
- **Canal service como no-superusuario:** `npm run test:integration:service` corre la integración con
  `DATABASE_URL_SERVICE` apuntando a `kinesoft_service` (BYPASSRLS, sin superuser), así un GRANT que falte se ve en local y
  no el día del cambio de roles en prod. Requiere re-aplicar `prisma/roles.local.sql` en cada máquina (crea los dos roles).
  CI hace lo mismo en la corrida con RLS (`kinesoft_app` + `kinesoft_service`); la owner sigue reproduciendo prod de hoy.
- **Push con `web-push` mockeado y VAPID de test** (como CF2): `vi.mock("web-push")` con contador de cargas y VAPID P-256
  generadas en el test con `vi.stubEnv`. Afirma: 0 sentencias y `web-push` sin cargar sin VAPID o si todo lo hizo uno
  mismo (`[CF4-PNK*]`); un push por destinatario y commit en lotes, series y candado (`cf4-push-bulk`, `[CF4-PNW1..3]`);
  ningún nombre del fixture en ningún payload; preferencia apagada o membresía suspendida → nada; servicio colgado → la
  action vuelve en ~3 s. El E2E corre **sin** VAPID (cambiaría el push de toda la suite): los 4 interruptores van por
  render test (`cf4-pnu-avisos`) y QA manual.
- **Pasarela con reloj inyectado y MP falso:** `cf4-tpx-pasarela` y `cf4-webhook-late` mueven `createdAt` y
  `date_approved` (15 + 10 + 2 de tolerancia, todo en `TZ=UTC`); `[CF4-MPW3]` corre 10 rondas de webhook ∥ alta del staff
  con cupo 1 en los dos roles (nunca dos turnos activos normales). Los `vi.mock` de `cf4-webhook-late` **envuelven** la
  función real con un contador, no la reemplazan. E2E `turnero-pasarela.spec.ts` (reintento y vencimiento con el fake).
- **Reservas vencidas ocultas:** `cf4-zf1-lapsed-holds` siembra una vencida y recorre agenda, Mes, ficha, portal, ICS,
  Inicio, lista de Pacientes y búsqueda, y prueba que el alta del staff (suelta, lote, plan) del mismo paciente en ese
  instante la libera en la misma tx.
- **Lock optimista de servicios** (`cf4-lost-updates`, `[CF4-LU1..8]`): dos editores con la misma versión → el segundo
  recibe stale y la fila conserva lo del primero; primer alta concurrente → 1 ok y 1 stale; `undefined` = sin chequeo.
- **Guard de cursor** en `ui-ratchets`: ningún `:disabled` con `cursor: progress`. **Guard de superficie RPC**
  (`cf4-pub-surface`): `getPublicClinic` y compañía ya no salen de un `"use server"`.

### Patrones nuevos de CF5a (guardado, imputación y reintegro, bloqueos y `/pagar`, M26, 10-nov-2026)

- **Conteos (gate ZG de CF5a):** unit 9583 · integración app 4564 / owner 4508 / service 4564 · E2E 107. E2E nuevos
  `tests/e2e/cf5-cobros.spec.ts` (7 casos) y `cf5-write-net.spec.ts`. En `idle.spec.ts`, `settleChunks(page)` antes de
  cada `clock.fastForward`: el reloj falso vencía el timeout de 120 s del loader de chunks de webpack (ChunkLoadError).
- **IDs `[CF5-<sesión><n>]`** (ej. `[CF5-A3]`, `[CF5-IMP4]`, `[CF5-RACE6]`, `[CF5-MIG5]`); revisores y fixers del cierre:
  `[CF5-ZA1]`, `[CF5-ZA4]`, `[CF5-ZF2-1]`, `[CF5-ZF3-7]`. No existe `[CF5-D*]` como decisión: `[CF5-D…]` es la sesión D
  (Inicio), no las D-CF5-1..16.
- **Ratchets del guardado que solo bajan** (`tests/helpers/save-scan.ts`, `tests/unit/cf5-save-ratchets.test.ts` +
  `.baseline.json`): `unguardedTransitions` (`start*(async` sin `try` ni `// save-ok:`) y `primaryActionWithoutBusy`
  (`<Button>` primario o submit con `disabled={…pending|saving|busy…}` sin `busy=`/`aria-busy=`, escape `// busy-ok:`).
  Desde el cierre de CF5b el baseline está **fijo en 0 / 0** y no se regraba (142 / 136 → 127 / 128 → 0 / 0).
  Cada superficie que adopta el hook queda en **cero** con su propio `tests/unit/cf5-<sesión>-zero.test.ts`
  (`saveOffenders(loadScanFiles([...sus archivos]))` → `[]`): así nadie edita una lista compartida.
- **`hold-action` en E2E** (`tests/e2e/support/hold-action.ts`): `holdNextAction(page)` retiene el POST de la próxima
  server action (header `Next-Action`) para afirmar «Guardando…» / `aria-busy` sin depender de la máquina; `seen` →
  afirmar → `release()` o `failNetwork()` (abortado como `internetdisconnected` = `TypeError: Failed to fetch`, lo que
  `classifyThrown` toma como red) → `dispose()`; `extraWhileHeld()` cuenta los POST de un doble clic (tiene que dar 0).
- **Carreras de plata con portón** (`tests/integration/cf5-races.test.ts`, en los tres roles): una tx del test toma **el**
  lock que los dos escritores necesitan (la fila del turno o la clave `kinesoft:cap:`), se larga A, se espera que quede
  bloqueado (`pg_blocking_pids` encadenado, o `pg_locks` por la clave con `countAdvisoryWaiters`), se larga B, se espera
  lo mismo y se abre el portón; rondas pares A primero, impares B primero, y cada test exige haber visto los dos órdenes.
  Un escritor que no llega al portón hace fallar la ronda (timeout de 20 s con `pg_stat_activity` en el error). El MP
  falso se controla con **promesas** (`deferred()`): un interceptor de `fetch` demora o vacía la búsqueda y la reapertura
  de la preferencia, y el webhook del reintegro se suelta en el momento justo. Sin `sleep` fijos.
- **MP falso con reintegros, búsqueda y reapertura** (`lib/mp-connect/fake-mp.ts`, reexportado en
  `tests/helpers/mp-connect-fake.ts`): `POST /v1/payments/<id>/refunds` con `X-Idempotency-Key` (la misma clave devuelve
  el mismo reintegro) y su webhook, `fakeMpRefunds()` para afirmar cuántos salieron, búsqueda de pagos por referencia,
  vencer y reabrir preferencias, `fakeMpRevokeApp()` (401 con token vigente, D-CF5-15) y `fakeMpForceReauth()`
  (`invalid_grant`), y **`fakeMpFailNext(ruta, status, body?)`** para que la próxima llamada a una ruta falle (reintegro
  rechazado, búsqueda caída → `/pagar` falla cerrado). Desde MPW, un duplicado se afirma con `fakeMpRefunds()` y no con
  `payFake(pref2, "refunded")`: se reintegra solo.
- **Render tests y `next/dynamic`:** el mock habitual de `next/dynamic` de los render tests **resuelve todos los
  `import()`**, así que un componente con el drawer de imputar, el hook de reintegro o `useSaveAction` con `stepUp`
  arrastra módulos `"use server"` aunque en el bundle real estén diferidos. Esos tests mockean `@/lib/two-factor`
  (`getStepUpOptions: async () => null`) y/o `@/lib/online-charge-actions` (`listImputationTargets`,
  `imputeOnlineCharge`, `refundOnlineCharge` como `vi.fn()`), como se hace con cualquier `"use server"` del grafo; si no,
  fallan con «cache is not a function» o «No "ForbiddenError" export…» de `@/lib/session`.
- **Ratchets de contrato:** `[CF5-ZA4]` (`tests/unit/cf5-za4-ratchet.test.ts`: `BookingUpdate` sin `practitionerId` y
  ningún UPDATE de `Booking` que lo escriba) y el de EFF (`tests/unit/cf5-eff-sql.test.ts`: lecturas de plata por el
  turno efectivo, sin `"bookingId" =` crudos nuevos). Si uno se rompe, se discute el contrato antes de tocar el test.

### Patrones nuevos de CF5b/CF5c (guardado área por área y Mes con Turnos y Carga, sin migración, 10-nov-2026)

- **IDs:** `[CF5-<sesión><n>]` con las sesiones de CF5b (`[CF5-T…]`, `[CF5-P…]`, `[CF5-F2]`, `[CF5-Y…]`, `[CF5-ZB2-1a]`) y
  del Mes (`[CF5-MES27]`, `[CF5-MES41f]`); los fixers del cierre de CF5c son `[CF5-ZF5-*]`. Gate ZG de CF5b/CF5c ✅
  (10-nov): unit 9941 y E2E 120/120.
- **Zero-tests por sesión, baselines en 0.** Cada sesión que adoptó el guardado deja su
  `tests/unit/cf5-<sesión>-zero.test.ts` con `saveOffenders(loadScanFiles([...sus archivos]))` → `[]` (helper
  `tests/helpers/save-scan.ts`; escapes `// save-ok:` / `// busy-ok:` solo con motivo). Así nadie edita una lista
  compartida. Además, `cf5-save-ratchets.baseline.json` quedó en **0 / 0** y `MAX = 0` en
  `tests/unit/cf5-path-separators.test.ts`: ya no se regraban, un caso nuevo en cualquier archivo es rojo. Un archivo
  nuevo de UI usa `useSaveAction` (o `useLightSave` / try-catch + `busy` en superficies livianas, `usePlatformSave` en
  Plataforma).
- **Helpers puros para lo que vitest no ejecuta.** Los render tests usan `renderToStaticMarkup` (no hay clics ni
  effects): la lógica que vive en un efecto o en un handler se saca a un módulo puro y se testea ahí
  (`turnos-view-logic.ts` para «recargar planes y saldos» `[CF5-P*]`, `practitioner-panel-logic.ts` con `subTabFromHash`,
  `users-actions-logic.ts`, `plan-save.ts`, `withPlatformRun` de `use-platform-save.ts`, `openOnParamChange` del `?open=`
  del Mes). El render afirma solo estados: busy, «Sin cambios», copy, links.
- **Chunk guard del Mes medido desde `agenda-client`** (`tests/unit/cf5-mes-month-chunk-guard.test.ts`): el first-load
  se calcula desde `components/agenda/agenda-client.tsx`, la frontera `"use client"`, no desde `page.tsx` (ZM-7: el
  closure del server component descontaba del chunk módulos que el navegador no baja). Ratchet 9.850 B (hoy 9.810: 40 B
  de aire, no se sube sin decisión) y `[CF5-MES27]`: `agenda-client` no importa nada del Mes en forma estática.
- **Perf del Mes con bytes.** `tests/perf/agenda-multi.perf.test.ts` registra, además de sentencias y ms, `bytes` =
  UTF-8 del `data` que viaja al cliente; `tests/integration/cf5-agenda-month-modes.test.ts` afirma los presupuestos del
  fixture MS18 como **delta contra la base** (Carga +0 sentencias / ≤ +6 kB; Turnos ≤ +1 / ≤ +4 kB; lista del día ≤ 3
  sentencias, ≤ 8 kB) y que la base no crezca (≤ 24 kB). También corre en owner.
- **Render tests con `next/dynamic` que resuelve todos los `import()`** (sigue el patrón de CF5a): todo componente con
  `useSaveAction` arrastra en el test el challenge diferido de la 2FA, así que el test hace
  `vi.mock("@/lib/two-factor", …)` y mockea las acciones `"use server"` del grafo como `vi.fn()`; lo que usa el hook va
  envuelto en `ToastProvider`. Sin eso fallan con «cache is not a function» o un export faltante de `@/lib/session`.
- **Contraste por paleta como test** (`[CF5-MES41f]`, `tests/unit/cf5-zf5-occupancy-contrast.test.ts`): 5 paletas × 5
  niveles a 4,5:1 en el Mes y en Ocupación, leyendo los overrides del CSS module.

### Patrones nuevos de MB2 (mobile completo, sin migración, 10/11-nov-2026)

- **IDs:** `[MB2-<sesión><n>]` (`[MB2-TIER15]`, `[MB2-BOOK6]`, `[MB2-CHROME12]`), `[MB2-E2E-<P|T|D><n>]` para los
  E2E (teléfono, tablet, escritorio) y `[MB2-ZF1-*]` / `[MB2-ZF2-*]` / `[MB2-ZA]` para el cierre. Gate ZG ✅ (11-nov):
  unit 10 348 en UTC y AR, integración ~4 590 por rol en los 3 roles y 114 E2E `mb2-*`.
- **Proyectos Playwright por tamaño** (`playwright.config.ts`). Cada test va **solo** en el proyecto de su tag; el
  `chromium` (1366×768) los excluye con `grepInvert: /@390|@tablet|@desk/` (E9, `[MB2-TIER15]`).

  | Proyecto | Tag | Viewport | Para qué |
  |---|---|---|---|
  | `mobile-390` | `@390` | 390×844 + touch | Celular (desde FC-E). Los `mb2-phone` fijan 360 o 390 por test |
  | `tablet-1024` | `@tablet` | 1024×695 | PC de recepción con el modo tablet forzado: el test pone la cookie `ks_ui` |
  | `desk-small` | `@desk` | 1024×625 | Escritorio chico **sin** modo tablet, con los números de C-MB2-D |

  El tag tiene que estar en el título del test, no en el `describe`. Hueco conocido: los `@390` de FC-E
  (`fichas.spec.ts` «ficha nueva», `ficha-share.spec.ts`) ya no corren a 1366, así que el composer inline de escritorio
  quedó sin E2E (fila 49, Bloque C `mb2c e2e-composer-1366`).
- **Helper `tests/e2e/support/mb2.ts`:**
  - `createMb2Tenant` / `deleteMb2Tenant`: el consultorio denso de la Secretaria, sobre `createCf2Tenant` con 3
    profesionales, 13 turnos más de hoy con gente en la sala, uno llamado y uno en atención, y una evolución. Misma
    factory que la integración, nunca seeds; si una corrida se corta, lo barre `sweepOrphanTestTenants`.
  - `mb2Context(browser, user, viewport)`: el login va una vez por usuario por el form real y cada ancho abre un
    contexto nuevo, con touch e `isMobile` bajo 1024.
  - `mb2Page(…, { ui, quiet, reducedMotion })`:
    - `ui` pone la cookie `ks_ui` **antes** del primer request, con `ksUi()`, el mismo serializador que la app. Ponerla
      después del `goto` no prueba nada, porque el `bootScript` la lee en el SSR.
    - `quiet` (default) marca como vistas la guía de instalación y la sugerencia de tablet, que si no taparían lo que se
      mide; las claves salen de los mismos módulos que la app.
  - `gotoSettled`, `measureTapTargets`, `box`, `documentOverflow` y `measured()`, que deja el número medido en el
    reporte.
- **Auditoría de áreas tocables** (`tests/e2e/mb2-tap-audit.spec.ts`, sin tag: corre en `chromium` y fija su propio
  viewport):
  - Cuenta los interactivos visibles de menos de 44 px (área tocable, pseudo-elementos incluidos) por ruta × ancho:
    360, 390, 768 y `1024t` (1024×695 con el modo tablet forzado). Compara contra `tests/e2e/mb2-tap-baseline.json` y
    falla si algún conteo **sube**.
  - `MB2_TAP_UPDATE=1 npm run test:e2e -- mb2-tap-audit` regraba solo las claves medidas. Lo hace el integrador de la
    ola, no cada sesión, para que dos sesiones no se pisen el JSON.
  - El unit `tests/unit/mb2-tap-ratchet.test.ts` pone el tope del total (`TOTAL_CAP = 329`, historia
    767 → 401 → 230 → 329 con `1024t`) y exige las 4 claves por ruta. El tope **solo baja**: quien baja el conteo
    regraba el JSON y baja el tope en el mismo cambio.
- **Ratchets de tier** (`tests/unit/mb2-tier-ratchets.test.ts`, ADR-042). Cuentan por archivo, en `app/`,
  `components/`, `lib/` y `hooks/`, y los números solo pueden bajar:
  - breakpoints crudos `(max|min-width: 1023/1024px)`: se usa `@media (--k-…)`;
  - `matchMedia(` nuevos: se usa `useUiTier` / `usePrefersReducedMotion`;
  - `@media` por ancho en strings JS: se pasa a `.module.css`.

  Además, **cero** `@media (--k-…)` en archivos JS: el plugin no los ve y nunca matchean. Un archivo nuevo arranca en 0.
  El plugin tiene sus units en `tests/unit/mb2-postcss-ui-tier.test.ts` (expansiones, `html`/`:root`, `:global`,
  listas, `@supports`, errores e idempotencia).
- **Bugs conocidos con techo, sin `test.fail`.** `[MB2-E2E-D3]` (nombre en la Semana a 1024) y `[MB2-E2E-T6]` (CLS de
  Recepción y Lista) afirman el bug **con piso y techo**, con los controles positivos adelante. `test.fail()` aceptaba
  cualquier falla (un login caído, un selector roto) como «esperada». Cuando el bug se arregla, se invierte el último
  assert.
- **Render tests que leen el CSS real por el plugin.** Los `mb2-*` de render cargan el `.module.css` del disco ya
  expandido, para afirmar la copia forzada (`:where(html[data-ui-tier="tablet"])`) además de la natural.
- **Build para E2E y mediciones** (lección de W2, fila 28):
  - El E2E se buildea **por `start-server.mjs`**, con `npm run test:e2e` o con `node tests/e2e/support/start-server.mjs`
    en la copia aislada. Ese build usa el entorno del E2E: GoTrue y Mercado Pago falsos, Supabase en loopback.
  - **No** combinar `E2E_SKIP_BUILD=1` con un `.next` buildeado con `.env.local`: ese build hornea la URL real de
    Supabase de `NEXT_PUBLIC_SUPABASE_URL` y el login del E2E no anda.
  - El error de SSR «Element type is invalid» de W2 venía de un `.next` mezclado entre sesiones. Nunca se buildea en el
    árbol compartido: se arma una copia con `git archive HEAD | tar -x -C <dir>`, sin `.env*`, con `node_modules` como
    symlink, y se usa `E2E_APP_DIR`.
- **Máquina compartida (sesiones en paralelo).** Antes de buildear se toma `/tmp/kinesoft-build.lock` con `mkdir`; si
  existe, se espera y se reintenta cada 30 s, y se borra al terminar. Para levantar el server del E2E también
  `/tmp/kinesoft-e2e.lock`: si pasaron más de 40 min sin ningún `start-server` vivo, es huérfano. Es una convención de
  los briefs y ningún script la impone. Cada sesión corre solo los tests de su área y un único `npx tsc --noEmit` al
  final.

### Patrones nuevos de PP (portal del paciente, M27 + M28, 11/12-nov-2026)

- **IDs:** `[PP-<sesión><n>]` (`[PP-OTP16]`, `[PP-CLAIM-TRN10]`, `[PP-PLANPAY-a16]`), integradores `[PP-INT-W2-1]` ..
  `[PP-INT-W4-8]`, fixers `[PP-W2F*]`, `[PP-W3F*]`, `[PP-W4F*]`, `[PP-ZF1-*]` .. `[PP-ZF3-*]`, gate `[PP-ZG-1/4/10/11]`
  (`tests/e2e/pp-zg.spec.ts`), E2E `[PP-E2E-A*]` / `[PP-E2E-b*]` y la matriz `[PP-MTX0..12]`. F2: `[F2-n]` (server) y
  `[F2-U<n>]` (render).
- **Matriz con foto** (`tests/integration/portal-authz-matrix.test.ts`, C-PP5): cada ⛔ compara una foto de **todo** lo
  escribible de los consultorios y cuentas del test antes y después, no solo la fila que la action tocaría;
  `[PP-MTX0]` prueba que la foto ve una escritura (si no, la matriz daría verde sin mirar nada).
- **Código del portal en los E2E:**
  - `npm run test:e2e:otp` (capa 4, abajo) corre `pp-e2e-a`, `pp-e2e-b` y `pp-ui-auth` con el server en modo `otp`.
  - **`E2E_OTP_LENGTH=8`** hace que el GoTrue falso del E2E (`tests/e2e/support/gotrue-otp-fake.mjs`, vía
    `start-server.mjs`) emita códigos de 8 dígitos («Email OTP Length» recomendado, ZA-1); default 6. `pp-ui-auth`
    afirma que el código emitido mide `E2E_OTP_LENGTH`: si no, una corrida con 8 podía reusar un server de 6 y dar verde
    sin probar nada. El gate de PP corrió con 6 y con 8.
  - En seco, `scripts/diagnose-auth.ts --fake --otp-length 8` corre S13-S19 contra `tests/helpers/gotrue-fake.ts`.
- **IP propia por spec del portal** (filas 155 y 174). El `/login` limita 10 por minuto por IP en memoria del único
  server, y el pedido de código 10 por hora por IP **en la base** (`PortalOtpChallenge.ipKey`): con 127.0.0.1 la suite
  completa cae en `/login?error=rate_limited` y dos corridas seguidas agotan los códigos sin que se note (la respuesta
  frenada es igual a la que salió, C-PP2). Toda spec `pp-*` que entra al portal usa `portalContext` / `ppOwnIp()` de
  `tests/e2e/support/pp-e2e-a.ts` (IP 10.29.x.y por contexto). Quedan en 127.0.0.1 `portal`, `pp-ui-cli`, `pp-ui-trt` y
  `ficha-share` (Bloque C si vuelve a pasar).
- **Cada sesión de UI corre la integración de las pages que reemplaza** (fila 157: `portal-invite.test.ts` quedó rojo
  con la página nueva y nadie lo corrió) y la suite unit entera al final (fila 125, 40 s).
- **Intermitentes conocidos** (pasan solos; no son de PP, Bloque C `ppc tests-intermitentes`):
  - `[CF2-PS3-7]` (`tests/integration/cf2-revenue-share.test.ts:311`), 1 de cada 3 en el rol owner: el conteo de audits
    da 2 en vez de 1 (fila 173; hipótesis: un audit del test anterior en el mismo ms);
  - `wa-u1-panel` (`tests/unit/render/wa-u1-panel.test.tsx`), timeout de 5 s solo con la suite unit entera;
  - `cf3-site-logo` y `day-lock` en la integración, por un corte de la conexión al Docker (`Can't reach database server
    at localhost:5433`, fila 131);
  - `[CF5-MIG3]`, `pf2-config-budget`, `cf2-lead-contact` y `[PH-S-14]` bajo carga (filas 5 y 49). La causa de
    `[CF5-MIG3]` quedó medida en el gate de BC1: compara un `updatedAt` del reloj del host (Prisma) con uno del trigger
    (`clock_timestamp()` de la DB) y falla si la VM de Docker va 8-17 ms atrás. Arreglo: leer el `before` de la DB
    (o el margen de 1 s de `refundFromPanel`, W1-REV-1 de CZ). El gate de CZ no lo vio;
  - E2E: `[IMP-E2E-4/8]` (gate de CZ, 1 de 4: el modal de la otra pestaña pierde el paciente preseleccionado después del
    deshacer; desde CF6a (C-CZP5) afirma el paciente «armado» y «tras el deshacer» con mensajes distintos, así el que cae
    dice cuándo se perdió; el gate de CF6a lo corrió 4 veces: 9/9 las 4; verde a la primera en el gate de CF6d). **`[HCR-E2E5]`
    ya no es intermitente:** caía por el harness (ZG-5 de CF6a: Chromium no entregaba el cuerpo de RSC y actions); desde CF6d
    los cuerpos se leen en Node (QF-HCR) y dio verde 5 corridas seguidas, la última en el gate de CF6d (ZG-5 de CF6d). Para
    conservar el trace, cada corrida con su `PW_OUTPUT_DIR` (`playwright.config.ts`);
  - integración, rol app: `[IAM-4b]` y `[HCR-R-FILE6]` por el mismo corte de conexión al Docker; `[SV06b]` (`day-lock`) y
    `[CF6-EJP-ENT2]` una vez cada uno bajo carga (INT-W1-H2, EJP-TPL-H5 de CF6a);
  - integración, rol service con la máquina cargada (gate de CF6a, 38 min): `[AUS-R2]` (`aus-race.test.ts:351`, el webhook
    da 500 porque la tx tarda más que el timeout de 5 s de Prisma, ZG-1 de CF6a). `[BO-Z B1]` (`pl3b-team`) dejó de ser
    intermitente: acepta las dos salidas de la transferencia perdedora (ZG-2 de CF6a);
  - integración completa, rol app (INT-W2 de CF6b, una vez cada uno; solos 36/36): `availability-loader` («no suma
    statements: las salas…», SR1a, cuenta sentencias bajo carga) y el breaker de `[WA-S2]` (`wa-s2-hook`, 3 timeouts → 60 s).
    Ninguno toca CF6b y el gate de CF6b no los vio (los 3 roles verdes a la primera). `[CF6-MIG38-9]` cuenta filas
    globales: con otras suites escribiendo el mismo Docker en paralelo puede caer (PSM-PAY-H3); se corre solo.
  - integración completa, rol service (gate final de CF6, ZG-1 de CF6c): `[PP-OTP6]` (`pp-otp-portal.test.ts:376`,
    `verifyCalls()` da 0 en vez de 5: el canje responde BAD sin llamar a GoTrue, como si cortara un tope previo). Solo, 3 de
    3 en verde; el archivo no cambió en CF6 (último cambio en PP-Z).
  - CF6d: `public-booking.test.ts` («idempotencia…», rol service, integración completa de INT-W1) por el mismo corte de
    conexión al Docker (`Can't reach database server`), solo 3 de 3 en verde (INT-W1-H1). En la corrida de INT-W2 (65 min,
    el Docker venía cargado): `cf-p-turnero` (corte de conexión), `plans-m1-new-tables` (timeout del worker al cargar el
    archivo), `authz-matrix` (S26b `setPatientDiagnosis` a 30 s) y `[CF5-MIG3]`; solos, 778/778 (INT-W2-H2). `plans-move`
    («sin deadlock contra un commit de plan…», rol service) cayó una vez con errores de conexión simultáneos mientras otra
    sesión usaba el Docker (QF-LK-H4); 4 repeticiones verdes. Ninguno salió en el gate de CF6d. **`[CF6D-STG3]` (a) con plan
    genérico en owner** dio un rojo falso del matcher en el gate (ZG-1 de CF6d, arreglado en el test: ver «Patrones de
    CF6d»).

### Patrones nuevos de BC1 (Importar pacientes y Reportes, M30, 12/13-nov-2026)

- **IDs:** `[IMP-<sesión><n>]` (`[IMP-NORM1-12]`, `[IMP-MAP1-6]`, `[IMP-CLS1-14]`, `[IMP-RPT*]`, `[IMP-MIG1-12]`,
  `[IMP-UP*]`, `[IMP-COMMIT*]`, `[IMP-UNDO*]`, `[IMP-UNQ*]`, `[IMP-PAT*]`, render `[IMP-U<n>]` / `[IMP-U2b-*]` /
  `[IMP-U4-*]`), `[REP-S1-8]` (alcance), `[REP-P1-3]` (paridad; también existen en `rep-money`, REP-T-3), `[REP-Q*]`,
  `[REP-X1-6]` + `[REP-X-G*]` (guard de ExcelJS), `[REP-C1]` (sin HC), `[REP-B1]` (≤ 5 tx), `[REP-U*]`; cierre `[ZA-n]`,
  `[ZB-n]`, `[IMP-UNDO-1b]`, `[IMP-UNDO-PERF]`. Los `ZA/ZB/ZF/ZG` de BC1 no son los de otras tandas.
- **Datos 100 % sintéticos.** Todo test del import usa `tests/fixtures/patient-import/synth.ts` (`generateSynthImport`,
  6.231 filas que reproducen las proporciones del export real: grupos por DNI, clases, nacimientos en conflicto,
  familias) o filas armadas a mano. **Nunca** los `.docs/*.csv` / `*.xlsx` del cliente, ni para mirar.
- **Carreras reales, no simuladas:** `[IMP-COMMIT*]` abre un alta en vuelo en otra conexión con la tx abierta;
  `[IMP-UNDO-1b]` corre el deshacer completo entre el preflight y el INSERT del turno, y con la ficha `FOR UPDATE`.
- **Perf con el fixture grande:** `[IMP-UNDO-PERF]` (lote de 6.000 sin ANALYZE, primer tramo < 2 s) fija que el deshacer
  no vuelva a ser cuadrático; un EXPLAIN no sirve como assert (con tablas chicas el planner elige seq scan igual).
- **Guards estáticos nuevos:** `[REP-X-G]` (ningún módulo cliente importa `exceljs` ni `lib/reports/*-internal` /
  `lib/patient-import/*-internal`), `[REP-C1]` (Reportes no lee campos clínicos), `[ZA-3]` (cada EXISTS de «tocado»
  filtra por `tenantId`, contra `information_schema`) y `[ZA-7]` (los `update` del lote llevan `tenantId`).
- **Build aislado con `node_modules` copiado, no con symlink.** Con symlink el trazado de Next corta en el link y el
  `.nft.json` de la ruta del Excel sale sin ningún paquete: falso negativo de «`exceljs` viaja con la ruta». Copia con
  `cp -cR` (APFS) o rsync del árbol sin `.env*`.
- **Baselines regrabadas solo en las rutas de BC1** (`scripts/bundle-baseline.json`; la meta de C-REP7 para `/reportes` es
  ≤ 141, decisión 4 del 13-nov: la baseline guarda lo medido, no la meta): `/reportes` 140,4, `/pacientes` 155,
  `/pacientes/[id]` 175,2, `/pacientes/importar` 153, `/pacientes/importar/[batchId]` 156,2 y las dos catch-all de PP. El
  resto no se regraba (varía ±0,1 y regrabarlo borra la historia del +10 %).
- **Selectores de Playwright con `exact`.** Desde que la ficha tiene «Otros teléfonos» / «Agregar teléfono»,
  `getByLabel("Teléfono")` matchea 3 elementos: usar `{ exact: true }`.

### Patrones nuevos de F1 (ejercicios con fotos 4:5, M31, 13-nov-2026)

- **IDs:** `[EJ-MIG1..10]`, `[EJ-K*]`, `[EJ-IMG*]`, `[EJ-EX*]`, `[EJ-XS1..6]`, `[EJ-PUB1..8]`, `[EJ-PORT*]`, `[EJ-GAL1..4]`,
  `[EJ-UE*]`, `[EJ-UI*]`, `[EJ-US*]`, `[EJ-UP*]`, `[EJ-UL1..3]`, `[EJ-E2E1..4]`; integradores `[F1-INT*]` /
  `[F1-INT-W2-*]`; cierre `[EJ-PUB4] ZA-1`, `[EJ-IMG1] ZA-2`, `[EJ-XS4] ZA-3`, `[F1-ZA4]`. Los `ZA/ZB/ZF/ZG` de F1 no son
  los de BC1 ni los de otras tandas.
- **Sin oráculo, medido:** `[EJ-PUB4]` cuenta las sentencias de cada negativo (desconocido, revocado, archivado, ficha
  archivada = 1 sin fila) y afirma que ninguno firma ni baja de Storage; el E2E compara el `<main>` normalizado, el
  `<title>` y los bytes de la OG genérica entre un código inventado, uno mal formado y uno revocado.
- **Código que no se loguea:** `[EJ-XS4] ZA-3` espía `console.*` y `process.stdout/stderr.write` durante una colisión del
  código (el rojo solo se veía con owner, que imprime el DETAIL del 23505).
- **Presupuesto de la isla de la galería:** `[EJ-GAL4]` mide con esbuild (como `[PP-UIK16]`) `gallery.tsx` +
  `gallery-dots.tsx` en ≤ 2.112 B gz (2.048 hasta DEC: las flechas de los extremos lo subieron +64); hoy 2.060. `public-surface-imports` incluye `/e/` y el ratchet de importadores de
  framer queda en **22** (el editor de fotos del workspace).
- **El Storage del fake no firma** (`POST /object/sign` devuelve `{}`): el E2E sirve las imágenes con
  `serveSignedImages` (`tests/e2e/support/ej.ts`) y las fotos reales se ven solo en el QA con Supabase.
- **Impresión:** en Chromium las `loading="lazy"` se cargan al imprimir, así que el E2E no puede ver el bug de Safari y
  Firefox (fotos laterales en blanco, ZB-3): queda en el QA manual. Ojo: `emulateMedia`/`fullPage` en un contexto móvil
  prende `(hover: hover) and (pointer: fine)` en Chromium (ZB-20).
- **Baselines regrabadas solo en las rutas de F1** (`scripts/bundle-baseline.json`): `/biblioteca/[slug]` 138,8 → 142,4,
  `/portal/c/[slug]/ejercicios/[id]` 108,6 → 111 y `/e/[code]` 102,8 (nueva); `/pacientes` solo cambió de lugar en el JSON.

### Patrones nuevos de DEC (decisiones de Martin del 13-nov, sin migración)

- **IDs:** `[DEC-MIN1..4]`, `[DEC-REP1..8]`, `[DEC-REP-G1..2]`, `[DEC-OGU1..7]`, `[DEC-PUB1..8]`, `[DEC-GAL1..5]`,
  `[DEC-SEL1..7]`, `[DEC-REV1]`. No son las D-* de ningún bloque.
- **Paridad enmendada con montos literales:** `[REP-P1..3]` (`rep-parity`) pasan a Caja/Ingresos menos la plata del
  archivado; `[REP-P3]` se dio vuelta. `[DEC-REP1..6]` (`tests/integration/rep-dec-archived.test.ts`, 3 roles) arman todas
  las ramas de la caja, dos archivados (a mano y por `import_undo`) y un invitado; `[DEC-REP1]` es el test de deriva (sin
  archivados, copia = Caja). `[DEC-REP7]` (`rep-u-blocks`) y `[DEC-REP8]` (dentro de `rep-export`) fijan el aviso.
- **Guard de copia contra el original:** `[DEC-REP-G1..2]` (`tests/unit/rep-dec-ledger-guard.test.ts`) compara el cuerpo
  normalizado de `lib/reports/money-ledger-internal.ts` con el de `collectedLedgerInTx` sin comentarios ni líneas
  `active(…)`: si alguien cambia Caja sin la copia, rojo con el diff.
- **OG con `next/og` real, sin build:** `[DEC-PUB7/8]` (`tests/unit/dec-pub-og-size.test.tsx`) renderizan el «mockup» y la
  genérica en cada paleta (≤ 200 kB) y una foto lisa / con textura contra el tope de 280 kB.
- **Guard de CSS de selects:** `[DEC-SEL1..7]` (`tests/unit/dec-sel-guard.test.ts`) lee las hojas `.css` y `*-css.ts` y
  el TSX: regla compartida presente, chevron a 14-16 px, ninguna hoja le da a un `select` su propio chevron ni
  `appearance: auto|menulist`, ningún fondo a la derecha a < 12 px del borde, ningún `appearance: auto` inline.
- **Copy barrido, no puntual:** `[DEC-MIN3/4]` (`tests/unit/imp-dec-min-copy.test.ts`) recorren todo el copy visible del
  import y el CSV buscando «toc…».

### Patrones nuevos de BC2 (HC por registro, M32, 13/14-nov-2026)

- **IDs:** `[HCR-MIG1..15]` (M32 objeto por objeto, backfills y precheck), `[HCR-V1..14]` (datos, C-HCR1), `[HCR-SC*]` y
  `[HCR-P1]` (resolver y paridad Prisma/SQL), `[HCR-G1..12]` (compartir), `[HCR-X1..6]` (custodia), `[HCR-S1..6]`
  (suplente), `[HCR-T1..3]` (export), `[HCR-D1..2]` (autocompletado del turno), `[HCR-CAP*]`, `[HCR-NODEL*]`,
  `[HCR-AUT*]`, `[HCR-RAT*]`, la matriz por área `[HCR-R-<ÁREA><n>]` (`hcr-r-{hc,exp,file,plan,ses,pat,ag,dash}`),
  `[HCR-IMP1]`, render `[HCR-U<área><n>]` (`[HCR-UF*]`, `[HCR-UPAT*]`, `[HCR-UPLAN*]`, `[HCR-UVIS*]`…), E2E
  `[HCR-E2E1..5]` y el cierre `[HCR-ZA1..5]` (+ `b`), `[HCR-ZB*]`, `[HCR-ZA2-UI]`. Los `ZA/ZB/ZF/ZG` de BC2 no son los de
  otras tandas.
- **Matriz declarativa con centinelas** (`tests/integration/hcr-matrix-harness.ts`): un consultorio con 15 actores
  (autor, grant de registro, atajo, solo turno, a cargo, Titular, co-titular, Titular sin agenda, «Todo el consultorio»,
  Secretaria, Facturación, soporte, custodio, equipo del plan, suplente) y un centinela `HCR-SENTINEL-<tipo>-<autor>` en
  cada campo clínico. Cada ⛔ afirma que `JSON.stringify(respuesta)` **no** contiene el centinela ajeno (`hcrLeaked`) y
  cada ✅ que sí está (`hcrMissing`), siempre dentro de `expect(...).toEqual([])`. Se llama la action real (solo se
  mockea la cookie). El harness prende `sharedPatientView` solo mientras actúa ese actor: llamar `m.asActor(a)` antes de
  cada lectura. Contra el falso verde, cada área se probó con una mutación a mano (sacar un filtro → N rojos) y se
  revirtió.
- **Ratchet de lecturas clínicas** (`tests/unit/hcr-clinical-read-ratchet.test.ts` + baseline, en **0**): escanea `lib/**`
  y `app/**` (modelos clínicos, `FROM|JOIN` de tablas clínicas, `diagnosisTitle|Note`, `rpe|paIn*`, `patient: true`) más
  las 59 lecturas relevadas en el diseño, y cuenta archivos que leen HC sin importar `lib/clinical-visibility-*` ni estar
  en el allowlist con motivo (portal, export completo, integridad, propias, import). Una lectura sale del baseline solo
  con su caso `[HCR-R*]` (el ratchet asegura que el archivo pasó por el resolver, no que cada lectura lo haga: eso lo
  prueba la matriz).
- **Guards estáticos de BC2:** `hcr-no-grant-delete` (ningún `delete`/`DELETE FROM`/`truncate` de grants ni resúmenes,
  ninguna escritura de `PatientShare`), `hcr-author-immutable` (`[HCR-AUT2]`: nadie reescribe `authorPractitionerId` en
  `lib/`, `app/` ni `scripts/`, con self-test) y `portal-documents-guard` (el portal no alcanza `lib/clinical-*`: por eso
  `bookings-core` usa un espejo SQL y existe `plans-read-load-internal`).
- **Constante sin flag de runtime:** `HCR_BOOKING_DATA_ACCESS` se fija por test con `__setHcrBookingDataAccessForTests`;
  el tripwire `[HCR-V12]` afirma su valor (`true`) y se cambia en el mismo commit que la constante.
- **Presupuestos de sentencias con query-counter:** `loadClinicalScope` = 1 sentencia con 1 o 50 pacientes (`[HCR-V13]`,
  `[HCR-SC3]`); techos nuevos `FULL_PROFILE_STATEMENTS` 42, `HOME_TX_STATEMENTS` 12, `getPlanDetail` 15; alta y lote de
  turnos con y sin texto con las **mismas** sentencias (`[HCR-R-AG6b]`).
- **E2E sin fuga de bytes** (`tests/e2e/hcr-registro.spec.ts`, `tests/e2e/support/hcr.ts`): `expectNoLeak` mira pantalla,
  DOM (con el RSC inline) y el cuerpo de **todas** las respuestas del server local, siempre con un control visible en la
  misma pantalla. Contexto con `serviceWorkers: "block"`, timer de 10 s que se cancela al llegar el cuerpo, «generaciones»
  por `reset()`, y una respuesta de la página bajo prueba que no se pudo leer **falla** (rojo, no verde falso); solo
  avisan los prefetch del menú y lo de una página ya dejada (ZG-3).
- **M32 en los 3 roles:** el trigger corre antes que CHECK y FK, así que varios casos esperan P0001 y no 23514/23503
  (HCR-MIG-H2); las FK compuestas se prueban con el trigger apagado (owner, en la tx). `[HCR-MIG9/10]` re-ejecutan el SQL
  real de los backfills (leído del `migration.sql`) con el trigger prendido sobre fixtures de cada rama.

### Patrones nuevos de BC3 (cargos por ausencia, M33, 14-nov-2026)

- **IDs** (filtrar con `-t "REP\\+"`: el `+` se escapa):
  - M33: `[AUS-MIG1..14]`.
  - Núcleo: `[AUS-K1..14]`, `[AUS-POL1..10]`, `[AUS-CFG1..12]` / `[AUS-CFG-S1..5]`, `[AUS-MAIL1..14]`.
  - 4B: `[AUS-4BK*]` y `[AUS-4B1..9]`.
  - Server: `[AUS-BK1..12]`, `[AUS-PT1..10]`, `[AUS-PTK1..9]`, `[AUS-PORT1..4]`, `[AUS-MP1..9]` (+ `k`), `[AUS-$1..8]`,
    `[AUS-R1..5]`, `[AUS-CXL1..6]`, `[AUS-FEE1..13]`, `[AUS-P1..10]` (+ `[AUS-P4b]`), `[AUS-TRN1..4]`.
  - Reportes+: `[REP+1..6]`, `[REP+nk]` (unit de REP+K), `[REP+S-X1..4]`, `[REP+U1..5]`.
  - Render: `[AUS-U1-1..8]`, `[AUS-U2-1..11]`, `[AUS-U3-1..6]` / `-L1..8` / `-R1..4`, `[AUS-U4-1..8]`, `[AUS-UP1..7]`
    (+ `2b/2c`), `[AUS-4BU1..8]`, `[AUS-INT3-1..6]`.
  - E2E: `[AUS-E2E1..6]`.
  - Cierre: `[AUS-ZA1..5]` (+ `1b`, `2b`) y `[AUS-ZF2-1..11]` (+ `4b`).
  - Los `ZA/ZB/ZF/ZG` de BC3 no son los de otras tandas.
- **Rastro en la base, probado con SQL directo:**
  - `[AUS-MIG*]` corre en los 3 roles: estampa, congela sin transición y limpia al reactivar. Un UPDATE sin fuente da
    `UNKNOWN`.
  - Los guards de `BookingFee`, `AbsenceFeeRule` y `OnlineCharge.feeId` corren antes que CHECK y FK: varios casos esperan
    P0001 o 23514, no 23503 (AUS-MIG-H5/H6).
  - `[AUS-MIG9]` saca las 3 inserciones del guard de M33 y lo compara byte a byte con el cuerpo de M28.
  - `[AUS-MIG10]` re-ejecuta el SQL real del backfill 4B en ROLLBACK, con una fila por rama, y exige total = precheck.
- **`feePrompt` sin escribir:** `[AUS-BK1]` cuenta 0 filas y el mismo `updatedAt`. Los diálogos se prueban **después**
  de la llamada (`cf5-confirm-before-await` sigue verde).
- **Paridad de plata con huella:**
  - `[AUS-$1..8]` arma un cargo a mano, uno por MP y uno cubierto por la seña, y exige Caja = Ingresos = Reportes.
  - `[AUS-$7]` exige que `"BookingFee"` aparezca solo en `lib/caja-collected-sql.ts` (distingue mayúsculas).
  - `[DEC-REP-G1..2]` tiene la huella actualizada con la rama de cargos.
- **Carreras reales** (`[AUS-R1..5]`, 10 rondas, 2 roles): marcar vs webhook, cobrar vs webhook, cobrar vs perdonar,
  paciente vs staff y reactivar vs pagar.
- **Ataques de ZA** (`tests/integration/aus-za.test.ts`):
  - reactivar sin permiso;
  - doble diferencia 4B;
  - salida manual de D-AUS-18;
  - ids de otro consultorio con `:owner` (BYPASSRLS, como prod);
  - el link público sin el profesional.
- **Presupuestos de sentencias:**
  - `PATIENT_MAIL_STATEMENTS` 5 → **6** en `cf2-booking-notify` (C-AUS10 en el mail).
  - `pf2-config-budget`: Titular 45, ADMIN 22, Profesional 8 (+1 declarada, E15). `[CF2-TL1]` + 4.
  - `getPublicClinic` +1 exacta sin MP (`[AUS-POL10]`).
  - Reportes (d) 4 (`[REP+6]`) y `[REP-B1]` ≤ 5 tx.
  - `toggleBilling` 11/12 (`[TP-2e]`).
- **`useOptionalConfirm` en los mocks:** toda factory de `vi.mock("@/components/ui/confirm-dialog")` exporta también
  `useOptionalConfirm`, con el mismo valor que `useConfirm`. Son 52 factories. Sin él, el mock estricto de vitest tira al
  importar Recepción o /sala.
- **Render con actions de `lib/booking-fees`:** Facturación, la sección del cargo y los modales las cargan por `import()`
  (con un import estático, `lib/session` rompe con «cache is not a function»). Un test que monta el drawer o Recepción
  suma `vi.mock("@/lib/booking-fees")`.
- **First load de `/agenda` en +0:** `[AUS-U1-8]`, `[AUS-U2-3]`, `[AUS-U4-6d]` y `[AUS-INT3-2]` fijan que la grilla, la
  toolbar y la card no importan el hook, el chip ni la sección.
- **E2E de BC3 sin MP real:** consultorio propio por test (`tests/e2e/support/aus.ts`) con MP falso y la multa prendida
  por helper (salvo `[AUS-E2E1]`, que la prende por la UI). El paso del tiempo y la marca 4B se arman en la base. El
  realtime no se puede afirmar con `REALTIME_DRIVER=off`: va al QA manual.
- **Baselines regrabadas solo en 5 rutas** (`scripts/bundle-baseline.json`, AUS-PERF):
  - `/sala` 162;
  - `/dashboard` 159,1;
  - `/c/[slug]/booking` 123,9;
  - `/portal/c/[slug]/turnos/[id]` 113,1;
  - `/booking/[id]/gestionar` 110,6.
  `/planes` y reprogramar volvieron a su número de antes de BC3 (AUS-PERF-1/2). Todas las rutas suben +0,2 por el runtime
  de webpack: eso no se regraba.
- **Test viejo que fijaba un orden:** `cf2-mi-agenda.spec.ts` espera la sección `cancelaciones` entre «Turnero» y «Avisos»
  (ZG-1). Un spec que fije el orden de una pantalla se corre entero cuando se le suma una sección.

### Patrones nuevos de BC4 (Archivados, M34 + M35, 14-nov-2026)

- **IDs:**
  - M34/M35: `[ARC-MIG1..14]` y los gates del precheck `[ARC-PRE1..4]` (`inf-prod-precheck`).
  - Núcleo: `[ARC-K1..10]` (unit, matriz de C-ARC2, choques, copy) y `[ARC-K11..14]` (integración: 1 tx y 1 sentencia).
  - Guard C-ARC6: `[ARC-G0..6]` (+ `[ARC-G1r]`, `[ARC-G4a/4b]`). Lectores de turnos: `[ARC-VIS1..6]` y `[ARC-BK-VIS1..3]`.
  - Áreas (integración, 3 roles): `[ARC-BK*]` (+ `-W`, `-ICS`), `[ARC-FILE*]`, `[ARC-SVC0..12]`, `[ARC-CAT1..9]`,
    `[ARC-AG1..10]`, `[ARC-TEAM1..13]` (+ `10b`), `[ARC-PORT0..14]` (+ `8b`), `[ARC-SES1..6]`.
  - Render: **`[ARC-U<n>]` = la pestaña Archivados** (ARC-U-CFG); el resto lleva el prefijo de su sesión
    (`[ARC-U-CFG-L*]`, `[ARC-U-AG*]`, `[ARC-U-PAT*]`, `[ARC-U-CONF*]`, `[ARC-U-PORT*]`, `[ARC-U-PLAT*]`), más
    `[ARC-INT3-*]` (integrador de W3) y `[ARC-ZF2-*]`.
  - E2E: `[ARC-E2E1..7]` + `[ARC-E2E6b]` (§F decía 1-5). Perf: `[ARC-PERF1..3]` (`tests/perf/arc-archivados.perf.test.ts`,
    crea un fixture de 50.000 turnos, ≈ 15 s).
  - Cierre: `[ARC-ZA1..4]` (ataques de ZA) y `[ARC-ZF1-1..3]`. Los `ZA/ZB/ZF/ZG` de BC4 no son los de otras tandas.
- **Guard estático `arc-no-hard-delete`** (C-ARC6, en la unit): detecta borrados por **nombre de modelo** (sale de
  `schema.prisma`), no por el nombre del cliente; el quitacomentarios respeta strings y templates (`"image/*"` no se come
  código). Allowlist con `(archivo, modelo, motivo, n)`: un segundo borrado en un archivo ya permitido también rompe.
  Agregar un borrado = cambiar el test con su motivo. Self-test del escáner en `[ARC-G0]`; una mutación temporal (un
  `tx.booking.delete` o un `deleteMany: {}` anidado) tiene que ponerlo rojo.
- **Las CHECK de M34 se prueban con SQL directo en los 3 roles:** archivar un turno vivo / reactivar un archivado →
  23514; dos vivos con la misma clave → 23505 con el nombre `_live_key`; archivado + vivo pasa. Bajo `kinesoft_app` una
  `Condition` global da 42501 en INSERT y **0 filas sin error** en UPDATE (RLS antes que la CHECK): por eso los CAS de
  archivar y restaurar tratan 0 filas como «no encontrado».
- **Choques bajo `kinesoft_app` llegan sin `meta.target`** y con el owner el de un índice de expresión trae
  `lower(btrim(title))`: `[ARC-K13]` y `[ARC-CAT5]` corren en los 3 roles (el 500 de TenantDiagnosis solo salía en
  `:owner`, que es prod).
- **El núcleo carga las áreas con `import()`** (`archiveAreaFor`): un import estático de las 11 áreas colgaba la unit
  (dos cadenas de carga de vite-node que se esperaban) y dejaba `AREAS.<kind>` en `undefined` si un área cargaba primero.
  Los tests que reemplazan un área usan la vista síncrona `AREAS`.
- **`ARCHIVE_COPY` vive en `lib/archive-copy.ts`, sin imports:** un componente que lo importe de `lib/archive-types.ts`
  arrastra zod al chunk (`/onboarding` se pasaba de techo). `[ARC-INT3-1]` lo fija.
- **Fake de Auth con `signOut(jwt, scope)`:** `AuthAdminPort` suma la revocación global; el fake y los 3 `trackingPort`
  de tests la registran (`[ARC-PORT8b]`).
- **Contador de sentencias con eventos asíncronos (ZG-2):** el evento `query` de Prisma llega por el event loop y, bajo la
  carga de la suite, el de la última sentencia puede caer después de que `measure` deja de grabar. `[WA-S8]` drena dos
  vueltas del loop **adentro** de lo medido y afirma por texto la lectura que faltaba, sin bajar el techo exacto. No es
  global en `tests/helpers/query-counter.ts` a propósito (atraparía hooks post-commit de otros tests).
- **E2E de BC4:** consultorio propio por test (`tests/e2e/support/arc.ts`), clínicas del portal con `createPpClinic` y un
  superadmin **propio** con 2FA por códigos de recuperación («Restaurar cuenta» es riesgo alto: step-up). `loginAs` de
  `tests/e2e/support/plans.ts` reintenta una vez a los 61 s ante `rate_limited` (ZG-3), como `hcr.ts` e `imp.ts`.
  `pp-ui-perfil` con `--repeat-each` falla por diseño (el usuario del fixture acumula domicilios con el mismo nombre).
- **Baselines regrabadas solo en 4 rutas** (ARC-PERF): `/plataforma/usuarios/[id]` 141,6, `/onboarding` 151,1 y
  `/portal/perfil/domicilios(/[id])` 110,8. Las demás suben +0,1/+0,2 por el runtime de webpack (chunks diferidos nuevos):
  eso no se regraba.

### Patrones nuevos de CZ (cierre del Bloque C, M33b, 15-nov-2026)

- **IDs:** `[CZ-<sesión><n>]`: `[CZ-MIG1..9]` (M33b y su precheck), `[CZ-EXP1..9]` + `[CZ-EXP-U1..7]` (render),
  `[CZ-SEC1..5]`, `[CZ-HC1..7]`, `[CZ-HCU1..8]`, `[CZ-$1..11]` (plata y portal; `[CZ-$*]` no es una variable: con `-t`,
  escapar el `$`), `[CZ-$U1..5]` (render), `[CZ-BK1..8]`, `[CZ-T1..14]` (endurecimiento de AUS-MAIL / 4B),
  `[CZ-ZA1..3]` (ataques de ZA) y `[CZ-ZG1]` (selector de la E2E). Los `ZA/ZG/W0-REV/W1-REV/INT-W1` de CZ no son los de
  otras tandas.
- **Step-up real en integración:** `cz-exp` firma la cookie de step-up de verdad contra el `session_id` del token (molde
  `titularWith2FA` de `hcr-grants`), sin mockear `requireStepUp`; prueba la vencida (> 10 min), la de otro usuario con
  la misma sesión y la de otra sesión. Los archivos que miden otra cosa del export (`hcr-r-exp`, `plan-routing-matrix`,
  `audit-trim`) mockean `requireStepUp` y lo dicen en un comentario.
- **Triggers apagados en un test:** si un caso necesita un estado que M33b ya no permite, `ALTER TABLE … DISABLE/ENABLE
  TRIGGER` **dentro** de una tx con ROLLBACK (`hcr-mig`) o, si tiene que comitear, en `try/finally` alrededor de esa
  sola sentencia (`[IMP-UNDO13]`; la integración corre en serie). Si el proceso muere en el medio, el trigger queda
  apagado en el Docker: `post.M33b.triggers` lo detecta (`tgenabled <> 'D'`).
- **Mutación de control (CZ-T, INT-W1-H4):** un runner del scratchpad aplica **una** mutación por vez sobre el lib, corre
  los tests y restaura desde un backup en `finally`; la evidencia (qué mutante muere con qué ID) va a los hallazgos y,
  al terminar, `git diff` de los archivos de lib tiene que estar **vacío** (lo verifica el integrador). **Lección del
  SIGKILL:** un corte por RAM mata el proceso sin pasar por `finally` y dejó aplicada una mutación en
  `lib/booking-insurer-paid.ts`. Después de cualquier corte, `git diff` del lib **antes** de seguir. Un mutante que
  sobrevive se anota como equivalente o se endurece el test.
- **Relojes host vs contenedor:** un dato que pone Prisma con la hora del host comparado con uno de `now()` del Docker
  puede quedar unos ms al revés (`[CZ-$8]`, `[CF5-MIG3]`). El helper del test pone el lado de la base con margen
  (`now() + 1 s`); el lib no se toca (en prod hay un solo reloj).
- **`check:actions` después del build es obligatorio** cuando el cliente llama a una action nueva: una action alcanzada
  solo por `import()` no entra al manifest de Next 14.2 (INT-W1-H1). `[CZ-EXP-U6]` fija el import estático por fuente.
- **Hojas sin `react.cache`:** un helper que importa el turnero no puede venir de `bookings-core` (arrastra
  `lib/visibility` → `react.cache` y 2 suites render no colectan, INT-W1-H2). Va en una hoja (`lib/booking-import-undone.ts`)
  y se re-exporta. Antes de commitear una ola que toca imports del server: la suite unit **entera**.
- **ZG en copia aislada:** rsync sin `.env*`, `.docs`, `.next`, `node_modules` ni `.git`, `node_modules` con `cp -cR`
  (directorio real, no symlink), verificar 0 `.env*` en la copia, tomar los dos locks y borrar la copia al final. El
  precheck `--post` local corre con `KINESOFT_CONFIRM_PROD` fuera del entorno y después de verificar con `grep -c` que
  `DIRECT_URL` y `DATABASE_URL` de `.env.local` apuntan a `localhost:5433`. Un comando pesado por vez (la Mac tiene
  16 GB).
- **E2E con texto que nombra otra opción:** un hint que dice «elegí «Un profesional»» entra en el nombre accesible del
  radio vecino; los selectores por rol van anclados (`/^Un profesional/`, `[CZ-ZG1]`).

### Patrones nuevos de CF6a (ejercicios por profesional, guardas, RM, MH y RC; M36 + M37, 17-nov-2026)

- **IDs:** `[CF6-<SESIÓN><n>]`. Paso 0: `[CF6-P0-PRE1..5]`. Migraciones: `[CF6-GD-MIG1..7]` (M36) y `[CF6-EJP-MIG1..7]`
  (M37). Server: `[CF6-CZP-BK1..5]`, `[CF6-CZP-PLAN1..6]`, `[CF6-EJP-K1..6]`, `[CF6-EJP-G1..5]` + `[CF6-EJP-G4b]`,
  `[CF6-EJP-EX1..9]`, `[CF6-EJP-USE1..6]`, `[CF6-EJP-TPL1..8]`, `[CF6-EJP-ARC1..4]` + `[CF6-EJP-ARC-L1..3]`,
  `[CF6-EJP-IMG1..4]`, `[CF6-EJP-EXP1]`, `[CF6-EJP-ENT1..3]` (en `exercise-entitlements`), `[CF6-RM-S1..9]`,
  `[CF6-RM-U5]`, `[CF6-MH-S1..4]`, `[CF6-RC-S1..5]`. Render: `[CF6-EJP-U1-1..4]`, `[CF6-EJP-U2-1..5]`,
  `[CF6-EJP-U3-1..4]`, `[CF6-RM-U1..4]`, `[CF6-MH-U1..3]`, `[CF6-RC-U1a..e/2a..b/3a..c]`, `[CF6-REPM1]`. Integrador y
  cierre: `[CF6-INT3-ARC1]` (`render/arc-u-cfg`), `[CF6-ZF1-1]` (`cf6-ejp-ex`, cache real) y `[CF6-ZF1-2]` (guard),
  `[CF6-ZF2-1..4]` (`render/cf6-zf2`). E2E: `[CF6-EJP-E2E1..4]` + `[CF6-EJP-E2E1b]` y `[CF6-MHRC-E2E1..3]`. Perf:
  `[CF6-EJP-PERF1..5]`. Los `W*-REV`, `INT-W*` y `ZA/ZB/ZF1/ZF2/ZG` de CF6a no son los de otras tandas.
- **Suites:** integración `tests/integration/cf6-{gd-mig,ejp-mig,czp-bk,czp-plan,ejp-ex,ejp-use,ejp-tpl,ejp-arc,ejp-img,
  ejp-exp,mh,rc}.test.ts` (más bloques nuevos en `platform-team`, `exercise-entitlements`, `cz-mig` `[CZ-MIG8]`); unit
  `cf6-ejp-k`, `cf6-exercise-read-guard` y `render/cf6-{ejp-u1,ejp-u2,ejp-u3,rc-u,mh-u,zf2}`; E2E `ej-ejercicios`
  (describe `[CF6-EJP-E2E]`) y `cf6-mh-rc` con `tests/e2e/support/cf6.ts`; perf `tests/perf/cf6-ejp.perf.test.ts` y el
  escenario `biblioteca.pro` de `loaders.perf`.
- **Guard de lecturas con allowlist (C-EJP12, molde `arc-no-hard-delete`):** `cf6-exercise-read-guard` escanea `lib/` y
  `app/` sin comentarios; cada lectura de `Exercise` sin `gate.visibility` / `assignableExerciseWhere(` va en la allowlist
  `(archivo, kind, n, motivo)`. Un `n` que cambia se mira antes de regrabar, y regrabar es del integrador. Residuales
  documentados: `where` armado en una variable, delegado en variable, `select` en una constante.
- **Suites `it.fails` escritas en W1 para W2 (EJP-T):** cada sesión de W2 dio vuelta solo los de su archivo; las guardas
  que ya estaban verdes fueron `it` con su control positivo (el mismo actor con un «Todo el consultorio» sí puede), así un
  rechazo no se explica por un fixture roto. Antes de entregar, cada `it.fails` se verificó dándolo vuelta en una copia.
- **Falso verde por acceso clínico (EJP-EXP-H3):** un negativo de «agregar un ejercicio privado» con la sesión o el
  paciente de otro profesional pasa por el resolver clínico, no por el ejercicio. El fixture arma plan, sesión y paciente
  del actor, así el único motivo posible es la audiencia.
- **Cache real en integración (`[CF6-ZF1-1]`):** `useRealUnstableCache` con una condición propia que sugiere ejercicios:
  B llena su slot, A cierra o archiva, B ya no lo recibe. Sin la tag `exercises(tenantId)`, cae.
- **«Rechaza la app» vs «rechaza el trigger» (CZP-BK-H2):** los dos dan el mismo copy; la suite usa el `query-counter`, que
  registra también la sentencia que falla, para afirmar que no salió ningún `UPDATE "Booking"` y que la tx no terminó en
  ROLLBACK.
- **Presupuestos fijados en CF6a:** `[CF6-CZP-BK2]` 25 sentencias al reactivar (medido antes del cambio); `[CF6-RC-S4]` (a)
  en 1 tx / 4; `[CF6-EJP-PERF1..5]` (tabla en [PERF «CF6a»](PERF.md)). Los techos de Configuración (`[PF2-d]`,
  `[AUS-U3-6]`) quedaron exactos: el historial de la multa suma 0.
- **E2E de CF6a:** consultorio propio por spec (`createEjpTenant`, `createMhrcTenant`), sesión real de `staffLogin` con IP
  propia, `afterAll` que borra. En la biblioteca, tocar la tarjeta abre la vista rápida: los E2E van al detalle con
  `goto`. **Toda sesión que cambia copy corre la E2E de su área** (ZG-3: ZF2 cambió `hintAuthorLocked` y la E2E quedó
  vieja; EJP-E2E-H2: W3 no corrió la de F1).
- **404 dentro de un Suspense (EJP-E2E-H1):** una página bajo un `loading.tsx` que llama `notFound()` después de que el shell
  salió cae en el error boundary (React #310). La salida es renderizar el 404 (`WorkspaceNotFound`); `[CF6-ZF2-1]` fija por
  fuente que `/biblioteca/[slug]` no vuelva a llamar `notFound()`.
- **Harness de HCR (ZG-5, abierto):** `watchLeaks` (`tests/e2e/support/hcr.ts`) lee los cuerpos con `r.text().catch(() =>
  "")`: un cuerpo que Chromium no pudo leer cuenta como inspeccionado y limpio. Sigue abierto después de CF6b (su gate no
  lo vio caer); hasta que se arregle, el chequeo de bodies de C-HCR3 mira casi solo documentos; los de DOM y pantalla sí
  corren.

### Patrones nuevos de CF6b (seña y multa propias del plan; M38, 18-nov-2026)

- **IDs:** `[CF6-PSM-<SESIÓN><n>]`. Migración: `[CF6-MIG38-1..9]` (`cf6-psm-mig`). Unit de W1: `[CF6-PSM-K1-1..8]`,
  `[CF6-PSM-K2-1..9]`. Integración: `[CF6-PSM-POL1..5]`, `[CF6-PSM-FEE1..7]`, `[CF6-PSM-BK1..4]` + `[BK1b]`,
  `[CF6-PSM-DEP1..12]`, `[CF6-PSM-PAY1..7]` + `[PAY6a]`, `[CF6-PSM-PAYR1..6]`, `[CF6-PSM-$1..6]` (`cf6-psm-money` y
  `aus-money`), `[CF6-PSM-PLAN1..9]`, `[CF6-PSM-PORT1..8]`. Guards: `[CF6-PSM-JG0..5]` (C-PSM14) y `[CF6-PSM-RW0..4]`
  (C-PSM2 / C-PSM16). Render: `[CF6-PSM-U-AG1..3]`, `[CF6-PSM-U-CFG1..4]`, `[CF6-PSM-U-PLAN1..7]`, `[CF6-PSM-U-PORT1..5]`;
  mail `[CF6-PSM-MAIL1..4]`. Cierre: `[CF6-PSM-ZF1-1..12]` (`tests/unit/cf6-psm-zf1.test.ts` y casos en las suites de
  integración) y `[CF6-PSM-ZF2-1..13]` en los render de CF6b (`aus-up`, `cf6-psm-u-*`, `tp3c-drawer-money`,
  `tp3f2-facturacion-online`). **Ojo (DOC-H1):** los `[CF6-ZF2-1..4]` de CF6b **chocan** con los `[CF6-ZF2-1..4]` de CF6a
  (`render/cf6-zf2`, `ej-ejercicios`): con `-t "CF6-ZF2-1"` corren los dos; filtrar por archivo. Se renombran a
  `[CF6-PSM-ZF2-n]` la próxima vez que se toquen. E2E: `[CF6-PSM-E2E1..5]`. Perf: `[CF6-PSM-PERF1..8]`. Con `-t`, el `$` de
  `[CF6-PSM-$n]` se escapa. Los `W*-REV`, `INT-W*` y `ZA/ZB/ZF1/ZF2/ZG` de CF6b no son los de CF6a ni de otras tandas.
- **Suites:** integración `tests/integration/cf6-psm-{mig,pol,fee,bk,dep,pay,payr,money,plan,port}.test.ts`; unit
  `cf6-psm-{k1,k2,mail,join-guard,plan-rule-writers,zf1}` y `render/cf6-psm-{u-ag,u-cfg,u-plan,u-port}`; E2E
  `tests/e2e/cf6-psm.spec.ts` con `tests/e2e/support/cf6-psm.ts` (importa `support/aus.ts`, `support/mp.ts` y
  `helpers/plan-factory`); perf `tests/perf/cf6-psm.perf.test.ts`. Tests viejos que cambiaron de signo sin bajar lo que
  afirman (P0-17): `[AUS-K13]`, `[AUS-K9]`, `[AUS-MIG6]`, `[AUS-FEE1]`, `[PP-KPAY22]`, `pp-k-pay-portal:109`,
  `[PP-PLANPAY-a10]`, `[DEC-REP-G2]` (8 ramas), `[AUS-$7]`, `[AUS-INT3-1]` (la sección del cargo se monta en turnos de plan).
- **`PSM_T_SHOW=1` (PSM-T-D3):** las suites escritas en W1 para W2 usaban `const itFails = process.env.PSM_T_SHOW === "1" ?
  it : it.fails;`, así un pendiente se corre como `it` para leer **por qué** falla (falta el símbolo después del fixture, o la
  aserción del contrato), no solo que falla. Dar vuelta = `itFails(` → `it(`. No queda ningún `it.fails` de CF6b. Un
  `it.fails` que cae por fixture se lee como «falta W2»: el de `cf6-psm-port` no prendía `MP_CONNECT_MODE` (PSM-PORT-H1).
- **Propiedad «cada peso en una parte» (`[CF6-PSM-K2-4]`, `[PP-KPAY22]`):** el simulador re-implementa el guard de M38 (rama
  `depositId`, tope por fuente, tercer término de `booking_online_deposit_total`) y corre 1.200 semillas entre los dos, con
  umbrales anti-false-green; la seña de cada semilla sale de un generador aparte (`seed ^ 0x5eed5eed`) para no mover la
  secuencia vieja. Mutación de control: sin la seña en el total del trigger, 4 caen.
- **Guards estáticos de plata:** `cf6-psm-join-guard` escanea `lib/` y `app/` (sin JOIN interno `BookingFee` ↔
  `AbsenceFeeRule`; asignación ↔ `OnlineCharge` solo en la allowlist). No ve un ON en otra línea (W1-REV-4): un JOIN nuevo se
  revisa a ojo. `cf6-psm-plan-rule-writers`: solo el alta y C-PSM16 escriben `planRuleId`, y C-PSM16 con el null dentro del
  `where` (RW4: el null en `data` no cuenta).
- **Presupuestos fijados en CF6b** (tabla en [PERF «CF6b»](PERF.md)): `[CF6-PSM-DEP12]` cobrar 20 / anular 17 / perdonar
  9; `[CF6-PSM-PLAN9]` la seña suma +1 exacto al alta; `[CF6-PSM-FEE7]` cotizar en 1 sentencia; `[CF6-PSM-ZF1-10]`
  `applyPlanPolicyRule` en 6; `[CF6-PSM-PERF1..8]`. `[AUS-U1-8]` cubre los módulos de PSM (P0-16) y `[CF6-PSM-U-AG3]` congela
  los imports de `fee-section` (first load de `/agenda` +0).
- **E2E de CF6b:** consultorio propio, sesión real de `staffLogin`, MP falso de punta a punta («Pagar la seña» → checkout del
  simulador → «¡Pago recibido!»), cada escritura afirmada en la fila. «Cobrar por Mercado Pago» arranca prendido aunque no
  haya cuenta (PSM-E2E-H3): el E2E lo apaga a mano. Fuera de la E2E: el mail B14 (lo cubre `[CF6-PSM-MAIL4]`), el link de la
  seña del equipo, la Secretaria, la doble pestaña y cancelar con seña (integración). La spec tiene **5** tests (ZG-2).
- **Escenario integrado de ZA** (scratchpad, no queda en el repo): símbolos reales, `getActor()` real, MP falso, dos
  conexiones con `Promise.all` y `pg_stat_database.deadlocks` antes y después. Es el molde para revisar plata con
  concurrencia: paridad Caja = Reportes por (fuente, profesional, medio) y Δ deadlocks = 0.

### Patrones nuevos de CF6c (supresión a pedido y legales por versión; M39, 18-nov-2026)

- **IDs:** migración `[CF6-MIG39-1..6]` (`cf6-sup-mig`); integración `[CF6-SCOPE1..23]` (`cf6-sup-scope`),
  `[CF6-ARCH1..5]` (`cf6-sup-archive`), `[CF6-TOK1..8]` (`cf6-sup-confirm`), `[CF6-TOK-P1..9]` (`cf6-sup-public`),
  `[CF6-ERASE1..15]` (`cf6-sup-erasure`, 17 casos), `[CF6-PLAT1..9]` (`cf6-sup-platform`), `[CF6-PORT1..3]` +
  `[CF6-INT3-PORT]` (`cf6-sup-portal`), `[CF6-LEG-G1..5]` (`cf6-leg-gate`), `[CF6-LEG-N1..8]` (`cf6-leg-notice`),
  `[CF6-LEG-UR1..4]` (`cf6-leg-ui-read`) y `[CF6-LEG-PRE1]` (`inf-prod-precheck`). Unit: `[CF6-SUP-L1..6]`,
  `[CF6-TOK-M1..8]`, `[CF6-SUPG0..7]` (`cf6-sup-guard`), `[CF6-LEG-K1..5]`, `[CF6-LEG-TXT1..5]`, `[CF6-LEG-P1..3]`,
  `[CF6-SUP-UIL1..7]`. Render: `[CF6-SUP-UI1..6]`, `[CF6-SUP-USR1..6]`, `[CF6-SUP-UIP1..8]`, `[CF6-LEG-U1..4]`,
  `[CF6-INT-W2-1]`, `[CF6-INT3-NAV]`. Cierre: `[CF6-SUP-ZF1-1..12]` y `[CF6-LEG-ZF1-1..2]` (ZF1, en las suites de
  integración y en `tests/unit/cf6-sup-zf1.test.ts`), `[CF6-ZB1]` y `[CF6-ZB14]` (ZF2, en los render). Guard: `[ARC-G7..G10]`
  en `arc-no-hard-delete`. E2E: `[CF6-SUP-E2E1..10]` y `[CF6-LEG-E1..E8]`. Los `W*-REV`, `INT-W*` y `ZA/ZB/ZF1/ZF2/ZG` de
  CF6c no son los de CF6a, CF6b ni de otras tandas.
- **Fixtures y limpieza.** `tests/helpers/erasure-fixture.ts` arma una cuenta con fichas en varios consultorios y
  centinelas en toda columna de texto o JSON; `[CF6-ERASE1]` barre `information_schema` y afirma 0 centinelas fuera de las
  excepciones **exactas** de C-SUP5 + P0C-10. `PatientErasureRequest` no se borra (guard de M39): la limpia
  `tests/helpers/erasure-cleanup.ts` (`cleanupErasureRequests(db, { threadIds?, userIds? })`) en modo réplica, por ids,
  pedidos → notas / mensajes / marcas → hilos, **antes** del `cleanup()` del consultorio (los hilos LEAD no los toca
  `deleteTenantDeep`).
- **Mutaciones sobre el módulo real** (backup y `cmp` al restaurar): las suites de SCOPE, ERASE, PLAT, PORT, LEG-NOTICE y
  LEG-UI no siempre nacieron `it.fails` (el código y el test en la misma sesión); la verificación en rojo se hizo sacando una
  línea del módulo real y viendo caer el test correcto. Es el molde cuando no hay un `it.fails` previo.
- **El guard C-ARC6 se prueba con sus propios predicados.** `arc-no-hard-delete` exporta sus tablas y predicados
  (`deleteSites`, `erasureGot`, `erasureImporters`, `auditRewriters`…) y no registra sus tests cuando lo importan con
  `globalThis.__ARC_G_AS_LIBRARY__`; `cf6-sup-guard` corre las mutaciones (importador relativo, `import()`, re-export,
  backtick, `tx["x"].delete`, cliente desestructurado, `upsert`, `UPDATE "AuditEvent"`) contra el **mismo** código.
- **Base compartida y el aviso de legales.** El aviso le llega a **toda** cuenta habilitada del Docker, también a las de
  otras suites: `cf6-leg-notice` afirma sobre sus cuentas propias y limpia por versión y por actor. Un test que cuente
  `PlatformAuditEvent` por `targetUserId` tiene que filtrar la acción (W2-REV-7; `[CF6-ERASE8]` y `cf6-sup-archive` todavía
  no lo hacen).
- **Gate del portal y `LEGAL_VERSION`.** Ninguna fixture escribe `termsVersion: "e2e"`: todas usan `LEGAL_VERSION` (si no,
  el gate por versión las manda a re-aceptar y `pre.LEG.portalTerms` da FAIL en el Docker). `announced` se simula en unit con
  `vi.doMock("@/lib/legal")` + `resetModules` (se mockea el **valor** de la constante, nunca la página); la E2E no puede
  cambiar la constante sin un build aparte: prueba el gate con una fila de versión vieja en la base, y su `beforeAll` exige
  `draft` (si alguien lo sube, el spec cae).
- **E2E de CF6c:**
  - **Ids UUID para Auth (SUP-E2E-H1).** Una cuenta que la app banea o borra en Auth (supresión) va con
    `randomUUID()` en la fixture: supabase-js valida que el id sea UUID **antes** de llamar, y con un `test-user-…` el ban
    «falla» y `executeErasure` corta con `ban_failed`. Ojo: el ban best-effort de BC4 también «falla» callado con esos ids
    en toda la suite.
  - **Body de una server action (SUP-E2E-H2).** `waitForResponse(...).text()` da «No data found for resource» en Chromium:
    se lee con `page.route` + `route.fetch()` + `route.fulfill({ response, body })`. Así `[CF6-SUP-E2E4]` afirma el POST de
    `executeErasure` con el `scopeHash` de la vista previa y el email tipeado.
  - **El token del link se siembra** (sha256 de 32 bytes base64url): con `EMAIL_TRANSPORT=log` el mail no es legible. El
    flujo real de «Pedir confirmación» se afirma por `EmailLog` (`toHash` de la casilla de la cuenta).
  - **La constancia queda `skipped` (ZG-2).** `start-server.mjs` setea `PLATFORM_INBOX_EMAIL: "plataforma-e2e@test.local"`
    para que se **intente**; con `EMAIL_TRANSPORT=log`, `sendEmail` devuelve `skipped` y `constancySent` solo cuenta `sent`:
    la spec afirma la constancia pendiente («Falta mandar la constancia…» + «Reintentar limpieza») y el `EmailLog`
    `skipped`. Que salga de verdad va al QA manual.
  - Step-up del superadmin propio con un código de recuperación (el GoTrue falso no hace TOTP), molde `support/arc.ts`.
- **Ratchet de bundle a mano (ZG-4).** En el gate de CF6c se regrabó **solo** la línea de `/portal/incorporacion` en
  `scripts/bundle-baseline.json` (102,4 → 111,5: la hoja de baja con la casilla y la re-aceptación); `--write-baseline`
  regraba las 117 rutas y esconde el crecimiento de las demás. `/plataforma/mensajes/[id]` quedó +6,5 % sobre la base
  vieja, debajo del 10 %.

### Patrones nuevos de CF6d (nota del consultorio, import, «Mi perfil», públicas y alta del portal; M40, 18-nov-2026)

- **IDs.** Migración `[CF6D-MIG1..6]` (`cf6d-mig`). Integración: `[CF6D-LK1..4]` (`cf6d-lk`), `[CF6D-PSM1..2]`
  (`cf6-psm-plan`, `cf6-psm-pay`), `[CF6D-PORT1..6]` / `[CF6D-PORT1b]` (`cf6d-port`, render de la página), `[CF6D-STG1..2]`
  (`cf6d-stg`; STG1 también unit en `imp-classify`), `[CF6D-STG3]` (`cf6d-stg-perf`), `[CF6D-ACT1..4]` + `[CF6D-INT3-1]`
  (`cf6d-act`, 10 casos), `[CF6D-C1..5]` + `[IMP-COMMIT5]` enmendado (`cf6d-commit`, 7 casos), `[CF6D-PAT1..2]` (`cf6d-pat`,
  12 casos; PAT2 también en `pf2-profile-budget` y `tenant-export-logic`), `[CF6D-SUP2..5]` (`cf6d-sup`, SUP5 en `imp-undo`),
  `[CF6D-LEAK-B0..B7]` (`cf6d-note-leak`). Unit: `[CF6D-K1..4]` (`cf6d-k`), `[CF6D-LEAK0..6]` (`cf6d-office-note-allowlist`),
  `[CF6D-PORT-R1/R2]` (`cf6d-redirect-result`), `[CF6D-UIX1..4]` (`cf6d-uix`), `[CF6D-GRD1]` (`cf6d-feature-map`, 52 casos),
  `[CF6D-GRD2/3]` (`cf6d-orphans`). Render: `[CF6D-PUB1..7]`, `[CF6D-PRF1..6]`, `[CF6D-UC1..3]`, `[CF6D-UR1..4]`,
  `[CF6D-UP1..2]` (`cf6d-office-note`, 23 casos). Cierre: `[CF6D-ZF1-1..11]` (ZF1: `logger-redact`, `error-report`,
  `cf6d-zf1-redact` —errores reales de Prisma contra el Docker—, `cf6d-note-leak`, `cf6d-office-note-allowlist`, `cf6d-act`,
  `cf6d-pat`, `cf6d-sup`, `cf6-psm-pay`). Harness: `[CF6D-HCR1..2]`. E2E: `[CF6D-E2E1..5]` (`cf6d-import`, `cf6d-portal`; E2E5 =
  la revisión del import a 390) y `[CF6D-E2E5a..i]`, `[CF6D-E2E6a..b]`, `[CF6D-E2E7a..b]` (`cf6d-ui`, 14 tests con el setup).
  Los `QF-*`, `W*-REV`, `INT-W*` y `ZA/ZB/ZF1/ZF2/ZG` de CF6d no son los de CF6a/b/c ni de otras tandas (las `QF-*` tampoco
  son las «QA-M/QA-E» de T6/T7).
- **`cf6d-lk` (≈ 30 s) se corre solo.** Reproduce los dos ciclos 40P01 de ZA-2 de CF6a con dos conexiones reales y una
  barrera (una 3.ª conexión con la clave de cupo del primer día del plan; `pg_blocking_pids` + `lock_timeout`, sin sleeps), y
  afirma la intercalación (`otherBlockedByPlan = false`, `planStillWaiting = true`), no solo «terminó ok»: el reintento de
  `createPlan` no puede esconder el rojo. `[CF6D-LK4]` cuenta deadlocks con `pg_stat_database.deadlocks` **de toda la base**
  (con dos esperas de 11 s por PGSTAT_IDLE_INTERVAL): un 40P01 de otra sesión que use el mismo Docker en esos ~60 s da un
  rojo falso, nunca un verde falso (W1-REV-8).
- **`cf6d-stg-perf` (`[CF6D-STG3]`).** Inserta 6.000 fichas + 6.000 filas APPLIED y corre la sentencia REAL de la foto bajo
  `runWithRls`, con plan a medida y genérico (`force_generic_plan`), en dos escenarios: (a) sin ANALYZE y (b) estadísticas
  desfasadas (ANALYZE con las tablas chicas y después los inserts; ese ANALYZE persiste en el Docker compartido: correrlo de
  a un comando). Afirma `quadraticAccess(plan) = []` (ningún `Nested Loop` con `PatientImportRow` o el CTE `prev` del lado
  interno por paciente; ningún nodo de esas tablas con loops > 1), techo 2 s por sentencia y la subida real ≤ 3 s; imprime
  el plan. **ZG-1:** el matcher exime el recorrido **por lote** dentro del CTE (`Nested Loop` cuyo lado externo solo lee
  `PatientImportBatch`, loops 1): con las estadísticas que deja la suite completa el planner lo elige, no es por paciente.
- **Harness de fugas de HC (`tests/e2e/support/hcr.ts`, QF-HCR).** Los cuerpos de documento, RSC, actions y fetch de la app
  se leen en Node con `ctx.route` del mismo origen + `route.fetch({ maxRedirects: 0 })` (con `accept-encoding: identity`) +
  `route.fulfill` (sin `content-encoding/length` ni `transfer-encoding`), **nunca** con `response.text()` (Chromium no guarda
  esos cuerpos con la interceptación prendida). Una lectura que falla o vence (`HCR_LEAK_GUARD_MS`, 20 s) aborta ese pedido
  y queda «sin inspeccionar»: `expectNoLeak` falla con cualquier «sin inspeccionar» desde el `reset()` y exige ≥ 1 respuesta
  leída. `counts()` y el log `[hcr] cuerpos del contexto` dan leídas / sin leer por tipo al cerrar cada contexto. Desde ZF2
  (ZA-6 de CF6d) el barrido del centinela mira también lo leído desde el último **documento** de la página
  (`documentEntries`): un RSC prefetcheado antes del `reset()` y mostrado por un clic después no se vuelve a pedir. Seam de
  test: `hcrContext(…, { simulateUnreadable: "fail" | "hang", guardMs })`, solo para `[CF6D-HCR1]`. EventSource y WebSocket
  no se interceptan.
- **Guards nuevos (C-QF-GRD).**
  - `cf6d-feature-map` (`[CF6D-GRD1]`): tabla `MAP` por perfil (los 7 roles del contrato, las delegaciones que cambian lo que
    se ve y soporte) → pestañas de Configuración en orden, la inicial, el menú de cuenta del topbar (`AccountMenuPanel`), el
    «Menú de perfil» de la barra lateral (`ProfileMenu`, desde ZF2) y el «Más» de la PWA (`MobileNavDrawer`), renderizados.
    Cada fila lleva `why` con su decisión: cambiar quién llega a qué obliga a editar la tabla con el motivo. Un bloque «todo
    apagado» fija el entorno de prod de hoy. `gatesFor` del loader se compila con esbuild y se le inyectan sus dependencias
    reales (QF-GRD-D1); el pegamento de la página se replica en `accessOf` y se ancla por nombres de claves (W3-REV-5: si
    cambia cómo se calcula un flag, el test no se entera; backlog `configAccessFor` puro compartido).
  - `cf6d-orphans` (`[CF6D-GRD2/3]`): todo módulo de `components/**` y todo export de un `"use server"` tiene que ser
    alcanzable desde `app/**` (más `middleware.ts` e `instrumentation.ts`) o estar en `ORPHAN_MODULES` / `ORPHAN_ACTIONS`
    (allowlists exactas, ordenadas, motivo ≥ 20 caracteres, que no se pudren). Un `import type` hacia un `.tsx` no lo monta
    (ZA-7, con caso sintético). Corren en ~2 s y < 1 s, sin DB.
  - `cf6d-office-note-allowlist` (`[CF6D-LEAK0..6]`): ver ARCHITECTURE ADR-055 (C-QF-NOTE8). Cada regla se prueba contra
    fuentes sintéticas en LEAK0 (rojo por la razón correcta).
  - `cf6d-redirect-result` (`[CF6D-PORT-R2]`): todo export de un `"use server"` que llama a `redirect(` y devuelve un objeto
    declara `| undefined` (o `| void`). Usa AST y exige que las 3 actions del alta aparezcan como «redirigen». No ve un
    `redirect` con alias ni dentro de un helper (W1-REV-7, sin casos hoy).
- **E2E de CF6d.**
  - **«Ningún error intermedio» (`installAlertWatch`, `tests/e2e/support/cf6d.ts`):** `MutationObserver` + sondeo de 50 ms +
    binding a Node, con control positivo antes del envío real. **`page.getByRole("alert")` cuenta siempre 1** (el
    anunciador de rutas de Next, `#__next-route-announcer__`, dentro de un shadow root): usar
    `page.locator('[role="alert"]:not(#__next-route-announcer__)').filter({ hasText: /\S/ })` (QF-E2E-A-H1).
  - **La sede se publica por la UI** (Configuración › «Sitio web», `[CF6D-E2E6a]`): la action revalida `CLINIC_SITES_TAG`.
    Un UPDATE directo deja la sede en 404 en la suite completa, porque `/c/<slug>/booking` llena antes el mismo snapshot
    cacheado (`getClinicSite`, 10 min). El describe es `serial`: si E2E6a cae, los demás se saltean.
  - `cf6d-ui` no usa el tag `@390`: cada test abre sus contextos con sus anchos (360 / 390 / 1366, touch abajo de 1024) y
    corre una sola vez en `chromium` (QF-E2E-B-D1). `CF6D_SHOTS_DIR=<dir>` copia las capturas con nombre claro.
  - Desde CF6d, volver a subir en el **mismo** consultorio filas de un lote confirmado las trae en «Ya importados» con «No
    importar» precargado (QF-STG-H2): una E2E que re-suba y espere «Completar vacíos» aplicado tiene que pasarlas a mano.
    `imp-importar` y `ficha-import` no lo hacen (usan `freshDnis`).
- **Render con `useTransition` (QF-UR-H3).** `cf6d-ur` llama a `saveNote` del provider real después del render (como un
  clic) y reemplaza solo `useTransition` de `react` (Fizz tira «startTransition cannot be called during server rendering»);
  `useSaveAction` / `runSave` son los reales. El clic de verdad, en la E2E.
- **Ratchet de bundle a mano (ZG de CF6d).** Se regrabaron **solo** `/pacientes/importar/[batchId]` (156,2 → 164,6) y
  `/pacientes/[id]` (175,2 → 178,1) en `scripts/bundle-baseline.json`. `/plataforma/mensajes/[id]` (+6,5 %), `/suspendido`
  (+3,9 %) y `/portal/ajustes` (+2,4 %) siguen con la base vieja, debajo del 10 % (ZG-3): regrabarlas con su motivo cuando
  se toquen.

### Precheck de prod después del push del 16-nov (CF6a, Paso 0)

Prod tiene **63 migraciones**: M25…M35 y M33b se aplicaron el 16-nov con el push único (`origin/main` = `f843f84`). El
Paso 0 de CF6a (contratos C-P0-1..4 de `wip-20/cf6-design-a.md` §A.1) deja `scripts/lib/prod-precheck-core.ts` así:

- **Listas.** Las 11 pasan a `APPLIED_MIGRATIONS` con su sha256; `PENDING_MIGRATIONS` queda `[]` con tipo explícito
  (`readonly { key: string; name: string; sha256: string }[]`: un `[] as const` rompe los `.find`). Todo
  `PENDING_MIGRATIONS.find(k)!.name` pasa a `migrationName(key)` sobre `TRACKED_MIGRATIONS`: con la lista vacía, el `!`
  revienta en runtime y `tsc` no lo ve.
- **Gates `pre.*` podados, no en SKIP.** Se borran `pre.M25.*` … `pre.M33b.*` y, con ellos, los bloques `--pre` forzados
  de los tests de migración (`inf-prod-precheck`, `cz-mig`, `arc-mig`, `aus-mig`, `hcr-mig`, `imp-mig`, `ej-m31`). Los
  tests que buscaban en `PENDING` (`[ARC-PRE1]`, «M33b es la última») buscan en `APPLIED` o en `TRACKED`.
- **`post.*`.** Los estructurales siguen igual. `post.M32.backfill` y `post.M33.f2Backfill` dan SKIP: comparan contra
  «lo que existía al aplicar» y con prod viva darían un FAIL falso. Sus funciones exportadas siguen probadas con ROLLBACK.
  El flag `--f2-deferred` se fue.
- **CF6.** M36…M39 entran a `PENDING_MIGRATIONS` con sus propios gates. **Desde CF6c la lista tiene M36, M37, M38 y M39** y
  pasó (en CF6a) a `as const satisfies readonly { key; name; sha256 }[]` (GD-MIG-H4): `PendingKey` es `"M36" | "M37" | "M38" | "M39"` y `gate(id, key, …)` /
  `migrationName(key)` se chequean en `tsc` (por eso `[CF6-P0-PRE1]` llama `migrationName("M99" as never)`). Si la lista
  vuelve a quedar vacía, vuelve el tipo explícito. Los tests que listan pendientes las derivan de `PENDING_MIGRATIONS`
  (`cf6-gd-mig`), así no caen con M38/M39. Los que tienen que dar 0 o PASS antes del push están en el §36.5 del plan:
  `pre.M36.undoneOpen`, `pre.M38.depositDrift` y `pre.M38.md5`, más `pre.LEG.portalTerms` (y `pre.LEG.notice` en PASS:
  CF6 no sube la versión). `--post` local con M36 → M39: 170 PASS · 0 WARN · 0 FAIL · 3 SKIP. **M39 (P0C-2..6):**
  `pre.M39.*` con el molde de M38, `post.M39.checks` = 6, `SupportThread` en `ACTIVITY_LOCK_TABLES`; el grupo `LEG` va
  último en la tabla del precheck. **M38 (P0-1..P0-5):** `pre.M38.lastMigration` = `lastMigrationGate("M38")`;
  `pre.M38.md5` compara con `M38_REPLACED_MD5` (los 3 de M28/M33) y `EXPECTED_MD5` ya tiene los nuevos; `post.M28.columns`
  y `post.M33.columns/checks/indexes` acumulan lo de M38 según `ms.applied.has(migrationName("M38"))`. Los tests de forma
  exacta de M28/M33 (`aus-mig`, `pp-mig2`, `inf-prod-precheck`, `cf6-ejp-mig`) afirman «lo de M28/M33 + lo de M38 si está
  aplicada». El `--pre` local necesita `pg_dump` 17 en el `PATH` (con el 14 por defecto da FAIL
  en `pre.pgdump.version`, P0-PRE-H4).

### Build local (`next build`) — siempre con el env local explícito

Dos problemas. `.env.local` define `NODE_ENV`, y `next build` con ese valor falla en el prerender: el build local va
siempre con `NODE_ENV=production` (también lo pide el plugin de tier de MB2 para expandir las reglas). Y, más grave, `next build`
**inlinea** `NEXT_PUBLIC_SUPABASE_URL` y la anon key del `.env` del repo, que puede ser **prod** (TV-I). Para el gate de build
y las mediciones de bundle:

```bash
npx dotenv -e .env.local -v NODE_ENV=production \
  -v NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54398 \
  -v NEXT_PUBLIC_SUPABASE_ANON_KEY=dev-mpfake-anon-key-no-real \
  -v SUPABASE_SERVICE_ROLE_KEY=build-local-no-real \
  -v SUPABASE_JWT_SECRET=dev-mpfake-jwt-secret-solo-local-0123456789abcdef \
  -- npx next build
```

`-v` pisa esas claves solo para el build, sin tocar `.env.local`; los literales son de prueba. Sin DSN, el build no carga
Sentry (no-op). Regla del incidente de FC-4i: **nunca** build ni E2E en una copia del árbol que tenga `.env*` (ver
«Capa 4»). El E2E y `dev:local` ya pisan todo lo externo solos.

## Regla de oro: los fixes de timezone van ANTES que la suite de integración

Si la suite se escribe contra el comportamiento actual, **consagra los bugs de host-tz**
(F-A2/A3/A4/A5). Por eso Etapa 1 solo siembra **capa 1** sobre helpers que ya son correctos
(`lib/datetime-ar.ts`, `lib/format.ts`, `resolveBookingCopagoCents`) — la referencia contra la que
se corrigen los bugs — y la suite completa (capas 2-4) llega en la Ola 2.1, con las olas 1.1-1.2 ya
cerradas.

Corolario operativo: **todo QA de fechas se corre con `TZ=UTC`** (Docker o preview de Vercel). En dev
AR-local los bugs de fecha no se reproducen.

---

## La pirámide de 4 capas — instanciada

### Capa 1 — Unit de lógica pura (vitest; sin red ni DB)

Corre en milisegundos. Candidatos **ya puros** (arrancar acá, Etapa 1):

| Módulo | Qué protege |
|---|---|
| `lib/datetime-ar.ts` | `localToARIso`/`toARDateKey`/`toARDow`/`toARHour` — el corazón del correctness de fechas. Casos borde: cambio de día cerca de medianoche AR, string con offset vs pelado, dow domingo=0. |
| `resolveBookingCopagoCents` (`lib/billing-internal.ts`) | La escalera de precedencia de copago (Booking → Coverage → insurer → Particular → service); que `0` sea intencional en cada nivel. |
| `lib/format.ts` | `formatARS` (salida) y el futuro `parseARS` (entrada: `"1.500,50"` → 150050 cents) de la sesión `money-input-parser`. |
| `lib/diagnosis-engine.ts` | Ranking por overlap región+síntoma+trigger (cuando Etapa 3 lo active). |

Precondición para lo que hoy **no** es puro (sesión `extraccion-logica-pura`, Ola 2.1): sacar la
lógica de negocio de archivos `"use server"` y componentes cliente a módulos puros que reciben sus
dependencias (cliente Prisma, reloj, generador de ids) como argumento. La acción queda como shell
fino: autenticar → autorizar → I/O → delegar. Findings `logica-en-use-server-y-cliente`,
`export-type-en-use-server`.

### Capa 2 — Component con I/O mockeado (vitest + testing-library)

Render + interacción + estados de carga/error, con timers falsos y las server actions mockeadas en
el borde. Prioridad tras el split (Ola 2.0): el `BookingModal` (creación de turno), el StatusTag
exhaustivo de la agenda, los tres estados de las vistas de datos (skeleton / vacío real /
error-con-retry — finding `sin-error-loading-boundaries`).

### Capa 3 — Integración con tenant efímero contra Postgres real (Docker 5433)

La costura más peligrosa (RLS, constraints, concurrencia). Dos piezas la sostienen:

- **Fábrica de tenant efímero reusable** (una función compartida, no copiada) que crea tenant +
  credenciales reales + datos base, atravesando la auth real para que las policies se ejerciten de
  verdad. Base a partir de `prisma/seed.ts` / `scripts/create-tenant.ts` (hoy scripts ad-hoc que
  cumplen rol de test — finding `scripts-adhoc-como-tests`).
- **Barredor de huérfanos** al inicio de la suite (limpia tenants de corridas que crashearon).

Tests obligatorios de esta capa:

1. **Tripwire de aislamiento cross-tenant** (finding `sin-test-tripwire-aislamiento`): crea 2 tenants
   y falla si uno lee datos del otro. **Es el test que valida que la Ola 2.2 (RLS real) funciona** —
   debe correr con el rol sin BYPASSRLS.
2. **Concurrencia de booking**: N `createBooking` simultáneos sobre el mismo `(practitionerId, slot)`
   → exactamente uno gana (valida `booking-concurrencia`); el sobreturno intencional sigue posible.
3. **Impersonación de actores**: setear el claim de sesión (identidad/rol/tenant) dentro de una tx
   que se descarta, para cubrir en segundos "actor sin sesión", "actor de otro tenant", "PRACTITIONER
   no puede hard-delete" — sin un login real por combinación.
4. **Regresión de copago** al reemplazar cobertura (valida `copago-snapshot`).

### Capa 4 — E2E en navegador real (Playwright, OPS-6)

`@playwright/test` 1.63.0 (dev), `playwright.config.ts`, `tests/e2e/**`. Chromium contra `next build && next start` +
el Docker local; el server en **TZ=UTC** (como Vercel) y el browser en `America/Argentina/Buenos_Aires` + `es-AR`.

```bash
npx playwright install chromium     # una vez
npm run test:e2e                    # build + start en :3300 + suite (carga .env.local: la DB es la del Docker)
npm run test:e2e -- agenda          # un spec
E2E_SKIP_BUILD=1 npm run test:e2e   # reusa el .next que haya: SOLO uno buildeado por start-server.mjs (con uno de
                                    # .env.local queda horneada la URL real de Supabase y el login no anda, MB2 fila 28)
npm run test:e2e -- --project=tablet-1024   # solo los @tablet (ídem mobile-390 / desk-small)
E2E_APP_DIR=<snapshot> npm run test:e2e   # buildea/sirve otro árbol (p. ej. `git archive HEAD`) si hay sesiones
                                          # editando el repo: el .next es uno solo
E2E_KEEP_DATA=1 npm run test:e2e    # no borra el tenant al final (para mirar un fallo)
npm run test:e2e:otp                # portal en modo CÓDIGO: pp-e2e-a, pp-e2e-b y pp-ui-auth (ver abajo)
```

**Portal en modo código (`test:e2e:otp`, PP-W5; filas 143/156 de `pp-hallazgos`).** Con `npm run test:e2e` el server
corre en modo `link` y los tests del ingreso por código (`[PP-E2E-A1..A3]`, `[PP-E2E-b1]`, `[PP-UI-AUTH-E1/E2]`) se
saltean. El modo código necesita dos Node: el server en **Node ≥ 22** (en la 20 supabase-js tira al crear el cliente del
canje, H-OTPP-2) y Playwright en **Node 20** (en la 22 no carga `playwright.config.ts`). `scripts/e2e-otp.sh` busca las
dos versiones en nvm (`$NVM_DIR`) o el PATH, pone la 22 primero en el PATH (la heredan el webServer y `npx next`), corre
el CLI de Playwright con la 20 y `E2E_PORTAL_AUTH_MODE=otp`; si falta alguna, falla con el `nvm install` que corresponde.
`E2E_NODE22_BIN=<dir bin>` / `E2E_NODE20=<node>` las fuerzan. Los argumentos reemplazan la lista por defecto
(`npm run test:e2e:otp -- pp-e2e-b`); `E2E_APP_DIR`, `E2E_SKIP_BUILD` y los locks, igual que `test:e2e`. Los specs con
código usan IP propia por contexto (`portalContext` de `tests/e2e/support/pp-e2e-a.ts`): el tope de pedidos de código
por IP vive en la base (10/h) y con 127.0.0.1 dos corridas seguidas lo agotan sin que se note (C-PP2).
`E2E_OTP_LENGTH=8 npm run test:e2e:otp` prueba el código de 8 dígitos (default 6). Se va cuando todo pase a Node 22
(fila 143, Bloque C `ppc node-22`).

> ⚠️ **Regla del incidente de FC-4i (19-oct, AUDIT «Ronda T4»):** **nunca** `next build`, `next start` ni E2E en una
> copia del árbol que tenga `.env` o `.env.prod.local`. Next inlinea `NEXT_PUBLIC_SUPABASE_URL` del `.env` (puede ser
> PROD) y el E2E le pega: pasó una vez, con un login de un usuario de prueba inexistente que Supabase rechazó. El
> snapshot de `E2E_APP_DIR` se arma con `rsync --exclude '.env*'` (o `git archive`, que no trae los `.env`), y los builds
> de medición, con las variables del E2E/fake. El gate oficial usa los scripts npm.

- **Server** (`tests/e2e/support/start-server.mjs`, el `webServer` de la config): un **GoTrue falso** en
  127.0.0.1:3299 + `next build` + `next start -p 3300`. El falso atiende `token?grant_type=password|refresh_token`,
  `user` y `logout` contra `tests/e2e/.state/users.json`, y firma el JWT con un secreto propio que el server recibe como
  `SUPABASE_JWT_SECRET`: el camino es el de prod (form de /login → cookie `sb-127-auth-token` → middleware →
  `getSessionUser`). El actor demo **no sirve** (solo con `NODE_ENV !== "production"`, y cae en el seed). Se niega a
  arrancar si la DB no es localhost, y pisa con vacío / `log` / `off` todas las claves con efecto externo (MP, Resend,
  Sentry, Upstash, realtime) porque `next start` carga el `.env`, que puede ser de prod. Mercado Pago va con el **falso** (`MP_CONNECT_MODE=fake`, firma
  `required` con un secreto literal de prueba; sin `VERCEL*`, que frenaría el boot). Desde T6/T7 también
  `SAAS_BILLING_MODE=mp` (suscripción contra el MP falso), `WHATSAPP_MODE=fake` (Meta falso) y
  `TENANT_ACCESS_ENFORCEMENT=enforce` (`tests/e2e/support/start-server.mjs:281-289`).
- **Datos** (`tests/e2e/global-setup.ts`): un tenant efímero con `tests/helpers/tenant-factory.ts` (**nunca seeds**):
  OWNER, sede, franjas 08-19 los 7 días, un servicio con cupo 1 (el de la factory es ilimitado: sin conflicto), un
  paciente por familia de specs, turnos de hoy / mañana / ayer en hora AR, una evolución de hace 3 días (enmienda) y una
  usuaria del portal sin Membership (`Patient.userId`). `global-teardown.ts` lo borra con `deleteTenantDeep`; una
  corrida cortada la barre `sweepOrphanTestTenants` a los 30'. Los ids quedan en `tests/e2e/.state/fixture.json`.
  Desde QA-E, 3 consultorios más para `plans-matrix` (`tests/e2e/support/plans.ts`, misma factory): Consultorio General
  con Secretaría, Clínica Kine con 2 salas e Individual Kine en solo lectura, cada usuario con su `storageState`.
- **Auth:** el proyecto `setup` (`auth.setup.ts`) entra por el form real y guarda `storageState`. Login, turnero y
  portal usan un contexto limpio.
- **Serial** (`workers: 1`): los specs comparten tenant y agenda.
- **Anti-false-green:** cada spec que escribe afirma la fila en la base (owner client), no solo el toast.

| Spec | Qué prueba |
|---|---|
| `login` | clave mala → `?error=invalid_credentials` + copy, sin sesión; clave buena → `/dashboard`, sobrevive al reload |
| `pacientes` | Drawer «Nuevo paciente» → `/pacientes/[id]` + fila con el DNI |
| `agenda` | turno nuevo; segundo turno a la misma hora con cupo 1 → aviso + «Forzar sobreturno», no entra; «Reprogramar» 09→15 |
| `recepcion` | «Llegó» en el drawer del turno de hoy → `arrivedAt`; WhatsApp: `wa.me/<E.164>?text=` con la hora AR |
| `cobro` | Facturación → «Confirmar» el copago → «Cobrado» + `copagoPaidAt` |
| `fichas` · `ficha-share` · `ficha-documentos` · `ficha-import` | (T4) ficha con formato a 390, editar en 24 h, enmienda, anular; compartir con el paciente y dejar de compartir; PDF/Word y respaldo OPFS; importar un .docx |
| `plan` | plan de 2 sesiones los lunes desde la ficha → 1 programa con 2 turnos |
| `portal` | pantalla de entrada sin sesión; con sesión, «Hola, Ana» y el turno de mañana |
| `turnero` | ventana de 5 días («Siguientes ›» / «‹ Anteriores»), reserva sin cobro → «¡Turno reservado!» + turno UNPAID |
| `mp-connect` | (T5) el profesional conecta la cuenta del MP falso → «Conectada · Simulador local» → delegación |
| `turnero-cobro` | (T5) REQUIRED total → aprobado → comprobante → drawer «Pagado por Mercado Pago»; OPTIONAL con seña → cobrar el resto en efectivo → Ingresos = seña + resto; a 390 |
| `payment-link` | (T5) perfil → «Nuevo link de pago» → `/pagar` anónimo a 390 → «¡Pago recibido!» → /cobros «Pagado» → reintegro → «Reintegrado» |
| `tv` | (T7) «Pantallas» en `/sala` → código → `/tv` vincula → llamar → nombre corto (sin apellido) → desvincular → vuelve al vínculo; CSP y manifest de `/tv` |
| `subscription` | (T6) débito autorizado en el MP falso → «Débito activo»; débito aprobado → cargo Pagado; «Pagar con Mercado Pago»; baja → banda con la fecha → «Deshacer baja»; subida con el proporcional en la vista previa |
| `whatsapp` | (T6) conectar con el Meta falso; consentimiento en el alta; «Turno agendado» hasta «Leído»; recordatorio → «Confirmo» → badge; «No puedo ir» → campana sin cancelar; BAJA; ALTA → compartir ficha; turnero a 390 con la casilla destildada; desconectar |
| `plans-matrix` | (QA-E) menú por plan; muros por URL directa; Secretaría sin HC y cobrando con medio; Clínica con `/sala` y «Pantallas»; solo lectura según el modo; cupo lleno al invitar; General sin módulos Kine |
| `tickets` | (PV) lead de precios → «Web · precios» → Tomar → nota → Marcar resuelto → Reabrir con filtros; `/contacto?motivo=plan` con consultorio usable → Soporte con borrador; suspendido y deshabilitado abren su ticket con el email de la sesión; sin `mailto:` en la landing |
| `legal` | (PV) `/terminos` y `/privacidad` (versión, AAIP, subencargados); links legales en login, turnero y landing; alta por email sin casilla no crea nada; activación de invitación con la casilla obligatoria |
| `idle` | (PV, `page.clock`) sin «Mantenerme conectado»: aviso a T−60 s, «Seguir conectado», cierre a T y reingreso al path; el server corta recién a T+60 s con la cookie de la misma sesión; tildado no avisa nunca. La opacidad del `Modal` no se puede afirmar con `page.clock` (ZB M4): va al QA manual |
| `brand` | (PV) pestaña y wordmark de landing y login sin la marca vieja ni duplicada; template «X · Consultorio Online»; manifest (`short_name` «Consultorio»); sidebar expandido sin desborde y topbar solo con la baldosa |
| `mb2-phone` | (MB2, `@390`) la última fila queda arriba de la barra y del FAB en cada variante; barra que se oculta y vuelve (nunca sin «ocultar» ni con reduced motion); Apariencia cambia la barra sin recargar; agenda a 360×740 en una fila con el primer turno a y ≤ 180; «Nuevo turno» a 360; hero ≤ 200; ficha rápida que guarda sin montar Tiptap; guía de instalación una sola vez |
| `mb2-tablet` | (MB2, `@tablet`, cookie `ks_ui` forzada) riel de 64 sin topbar ni barra, Recepción de la Secretaria sin scroll X y ≥ 6 turnos, encabezado de agenda ≤ 120, `bootScript` antes de `.k-app`, CLS < 0,01 en Inicio, Día, Semana, Mes, sala y pacientes, y Recepción/Lista como bug acotado (`[MB2-E2E-T6]`) |
| `mb2-desk` | (MB2, `@desk`) C-MB2-D a 1024/1366 × 625/695 y 1280×880: header de agenda, horas del Día, filas de Recepción, topbar en una fila, «Nuevo turno» sin scroll (`[MB2-E2E-D6]`), nombre en la Semana (`[MB2-E2E-D3]`) |
| `mb2-pwa` · `mb2-smoke` | (MB2, en `chromium`) instalable con el manifest sin errores y CacheStorage solo con `offline.html` + ícono; humo del consultorio (Inicio, Caja, Configuración, Evoluciones) y de Plataforma (Usuarios, Catálogo) en varios tamaños |
| `mb2-tap-audit` | (MB2) targets < 44 por ruta × ancho contra `mb2-tap-baseline.json`; `MB2_TAP_UPDATE=1` regraba |
| `imp-importar` | (BC1, también `@390` y `@tablet`) punta a punta con el fixture sintético (subir → vista previa → «Aceptar sugerencias» → obras sociales → «Importar» → reporte CSV); NEEDS_REVIEW; retomar a mitad; deshacer con un turno («Se mantuvieron»); filtros y «Asignar a…»; planilla genérica con ejemplos; gate por rol; ficha con Sexo y otros contactos; turno a un «Import deshecho» rechazado. Consultorios propios (`tests/e2e/support/imp.ts`), borrados en `afterAll`; `impLogin` reintenta una vez a los 61 s por el tope del `/login` |
| `rep-reportes` | (BC1) `/reportes` en General y Kine × Titular / Profesional / Secretaria (qué bloques y qué plata ve cada uno) + «Descargar Excel» |
| `ej-ejercicios` | (F1, `@390` y `@tablet`) crear un propio con 3 fotos sintéticas (recorte 4:5 con el teclado, bandeja con dirty-guard, orden con «Después» y el asa, epígrafe, borrar) → compartir con peso y descanso, copiar y WhatsApp → `/e/<code>` anónimo (galería, headers `noindex`/`no-store`, OG 1200×630, 404 idéntico, impresión con todas las fotos y sin flechas, `?imprimir=1`, sin framer) → portal con galería; regenerar, desactivar y quitar apagan el link. Consultorio propio (`tests/e2e/support/ej.ts`), borrado al final. **(CF6a, `[CF6-EJP-E2E1..4]` + `[E2E1b]`)** «Solo yo» / «Todo el consultorio» con Titular, autora y colega (`tests/e2e/support/cf6.ts`): el colega no lo ve ni por URL (el detalle da el mismo 404 que un slug inventado), la Titular lo ve «Privado de A» sin «Editar», la plantilla de A con un privado se guarda y lo conserva, y la Titular abre el «Solo yo» de un autor archivado |
| `cf6-mh-rc` | (CF6a, también `@390`) «Ver cambios» del historial de la multa (vigente arriba, sin controles, cierra con «Ocultar cambios») y la columna «Cargos» de Reportes por rol: Titular con «Cargos cobrados» y la aclaración, Secretaria solo conteos, Profesional solo lo suyo |
| `cf6-psm` | (CF6b, `chromium` y `@390`) `[CF6-PSM-E2E1]` «Planes: seña y multa» → plan con seña → «Cobrar seña» en efectivo → «Pagado con el plan» y Caja → «Anular cobro» → «Perdonar seña»; `[E2E2]` Ausente en un turno de plan con la línea del plan, cargo con `planRuleId`, «Debe del plan» y el control sin foto; `[E2E3]` «Aplicar la regla vigente» con el CAS de la versión; `[E2E4]` portal: Inicio, Pagos, «Pagar la seña» con el MP falso, el turno de plan sin DEPOSIT; `[E2E5]` el aviso del plan en el detalle |
| `cf6-sup` | (CF6c, `chromium` y `@390`) `[CF6-SUP-E2E1..10]`: tarjeta «Supresión de datos» (plazo legal, «Buscar la cuenta», link a la casilla de la CUENTA por `EmailLog`, ticket con otro email), `/privacidad/confirmar` (headers reales, previsualizador sin efecto, botón → CONFIRMED, respuesta neutra), «Ver alcance» con el flag apagado y sin PHI, «Suprimir» con el hash de la vista previa y el email tipeado (constancia pendiente, ZG-2), «El alcance cambió», portal (`requested`, `already`, `staff_history`, re-aceptación) y Usuarios archivar/restaurar. Fixture con ids UUID (`support/cf6-sup.ts`) |
| `cf6-leg` | (CF6c, `chromium` y `@390`) `[CF6-LEG-E1..E8]` con `LEGAL_NEXT` en `draft`: `/…/proxima` 404 y fuera del sitemap; Plataforma › Legales (borrador, sin botones, flag apagado, historial) y las dos vistas previas; el Titular y sin sesión; la casilla de las altas sin el aviso; el gate del portal con una versión vieja (re-aceptación, vuelta al turno, un solo evento, salida de baja); superadmin sin re-aceptación; táctil a 390 |
| `hcr-registro` | (BC2, `chromium` y `@390`) consultorio propio con autora, colega, suplente con atajo, Titular que atiende, Titular sin agenda y quien se fue (`createHcrTenant`): compartir una ficha con «Compartida con…» y cortarla (a 390, desde la ficha rápida), «Compartir mi historia clínica con…» (lo cargado y lo que venga) y «Dejar de compartir», el Titular que atiende y el Titular sin agenda ven datos y nunca HC ajena, la suplente queda «Pendiente de confirmar» y el responsable lee «La cargó…» y confirma, custodia con 2FA y solo conteos; en cada «no la ve», ningún byte del centinela en pantalla, DOM ni respuestas |
| `aus-staff` | (BC3, `chromium`) `[AUS-E2E1]` marca Ausente → «Cobrar» → «Reenviar link» → pago con el MP falso → Caja y Reportes (a); `[AUS-E2E4]` Secretaria: «No cobrar» / Esc, chip «Debe $X» en la fila, en la card a 768 y en /sala (Lista y Flujo), cobro con medio, sin «Perdonar»; `[AUS-E2E5]` perdonar, reactivar que perdona y reactivar rechazado con el cobro hecho |
| `aus-portal` | (BC3, `@390`) `[AUS-E2E2]` «Cancelar igual» con seña y multa (hoja con la pérdida del server, resultado con «Ir a Pagos», cargo en Pagos y en el drawer); `[AUS-E2E3]` tarde sin penalidad → WhatsApp con el mensaje, un solo WhatsApp, también por el link de gestión |
| `aus-4b` | (BC3, `chromium`) `[AUS-E2E6]` la OS pagó menos: modal con «Esperado $X», diferencia tildada, cobro en Recepción, Caja y Reportes (d); Facturación confirma y desconfirma |

Fuera por ahora: «informar pago». El rate limit del turnero es 5 reservas cada 5' por IP: un spec nuevo que reserve tiene
que contar con eso. `tv.spec` falló una vez en la suite completa (Server Action con id viejo): si vuelve, subir
`TV_LATENCY_MS` (`tests/e2e/tv.spec.ts:25`) a 25 s.

**CI:** job `e2e` en `ci.yml`, después de `verify`, con Postgres efímero (owner) y **`continue-on-error: true`**
(no bloqueante 2 semanas, OPS-D5); sube `tests/e2e/.report/` y `.results/` como artefacto.

> **Qué NO testear** (decisión explícita, no descuido): no mockear los internals de Next para invocar
> server actions "directo" (harness frágil); no reproducir el contrato de la API de Mercado Pago en
> un mock (usar el no-op documentado + un smoke test aislado con sandbox); el copago/precisión de
> dinero se cubre en capa 1, no en E2E.

---

## Guards estáticos de seguridad (capa de mayor apalancamiento)

Corren en CI **sin levantar DB ni server**, parseando el repo. Sesión `ci-pipeline-completo-y-guard`.

- **`scripts/guard-tenant-isolation.mjs`** (`npm run guard:isolation`) — parsea `prisma/schema.prisma` y
  **todas** las `prisma/migrations/*/migration.sql` en orden (desde B-pre; antes solo la de
  `20260725120000_rls_policies`). **Falla** si un modelo con `tenantId` no tiene ENABLE + FORCE + policy, o si una
  tabla de `GLOBAL_READONLY` (Specialty, Practice, PracticeSpecialty, Payer, CatalogImportRun) pierde ENABLE/FORCE
  o gana una policy de escritura. Reporta (suave) llamadas `prisma.<model>` sin wrap; las lecturas de las tablas
  GLOBAL_READONLY quedan afuera de ese reporte a propósito.
- **Allowlist del admin client** — falla si `getSupabaseAdminClient` (service-role, bypassa RLS)
  aparece importado fuera de un allowlist estático documentado.
- **`scripts/guard-realtime.mjs`** (SV; corre después del anterior en `guard:isolation`) — reglas (a)-(e): una sola
  policy `FOR SELECT TO authenticated` sobre `realtime.messages`, la función pura sin `SECURITY DEFINER` ni GRANT a
  los roles de la Data API, todo write-path de `Booking` emite, secretos server-only y realtime-js solo por `import()`
  dinámico. Detalle en [SECURITY.md §17](SECURITY.md).
- **Guards de identidad (IAM)** — corren dentro de `TZ=UTC npm test` (unit), no en `guard:isolation`:
  `email-match`, `email-confirm-guard` y `actor-practitioner-guard` (ver «Patrones nuevos de IAM»). Faltan como guard
  estático `auth.admin.` solo en el puerto y `auth.getUser()` solo en `getVerifiedSessionUser` (AUDIT
  `guard-auth-admin-y-getuser`, BO).
- **Guards de T6/T7** — en la unit: `whatsapp-guard`, `tv-csp`, `inf-dev-safe` (ver «Patrones nuevos de T6/T7»).
- **Guards de PV** — en la unit: `server-surface-guard` (superficie RPC), `brand-literal` estricto y `[BR-9]` (ver
  «Patrones nuevos de PV»).
- **Guard de CF** — **después del build**: `npm run check:actions` (toda action referenciada por el cliente está en el
  manifest del server; ver «Patrones nuevos de CF»).
- **Guards de BC2** — en la unit: `hcr-clinical-read-ratchet` (en 0), `hcr-no-grant-delete`, `hcr-author-immutable` y
  `portal-documents-guard` (ver «Patrones nuevos de BC2»).
- **Guards de BC3** — en la integración: `[AUS-$7]` (`"BookingFee"` solo en el fragmento de Caja); en la unit:
  `rep-dec-ledger-guard` con la rama de cargos y los first-load de `/agenda` (`[AUS-U1-8]`, `[AUS-U2-3]`) (ver «Patrones
  nuevos de BC3»).
- **Guard de BC4** — en la unit: `arc-no-hard-delete` (C-ARC6: en la app nada se borra en duro; allowlist con motivo y
  cantidad) y `[ARC-INT3-1]` (sin zod por `ARCHIVE_COPY` en los chunks de la app) (ver «Patrones nuevos de BC4»).
- **Guard de CF6a** — en la unit: `cf6-exercise-read-guard` (C-EJP12: toda lectura de `Exercise` con la visibilidad del
  viewer o en la allowlist con motivo; caches con `viewerKey` y la tag `exercises`; `createdById` nunca en un `update`)
  (ver «Patrones nuevos de CF6a»).
- **Guards de CF6b** — en la unit: `cf6-psm-join-guard` (C-PSM14) y `cf6-psm-plan-rule-writers` (C-PSM2 / C-PSM16); en la
  integración, `[AUS-$7]` y `[DEC-REP-G2]` con el fragmento de la seña (ver «Patrones nuevos de CF6b»).
- **Guards de CF6c** — en la unit: `arc-no-hard-delete` con el bloque ERASURE (`[ARC-G7..G10]`: el único módulo que borra,
  un solo importador, el único `auditEvent.update*`, sin delegados desestructurados) y sus mutaciones en `cf6-sup-guard`;
  `platform-admin-guard` con la primera sentencia y la clave exacta de la supresión y de legales (`[CF6-SUP-ZF1-12]`);
  `[CF6-SUP-UIL3]` (Anexo D de LEGALES-ABOGADO = constantes); `[CF6-LEG-K1..5]` (bump prematuro); `[LG-3]` con
  `CLIENT_ISLANDS` (la isla de `/privacidad/confirmar`) (ver «Patrones nuevos de CF6c»).
- **Guards de CF6d** — en la unit: `cf6d-office-note-allowlist` (C-QF-NOTE8 (a): la nota solo en su allowlist; lecturas de
  la ficha sin `select` en superficies del paciente con ratchet exacto), `cf6d-redirect-result` (actions que redirigen
  declaran `| undefined`), `cf6d-feature-map` (quién llega a qué pestaña y entrada de menú, por rol) y `cf6d-orphans`
  (módulos y exports `"use server"` sin llamador alcanzable, allowlist exacta); `logger-redact` / `error-report` con el
  DETAIL de Postgres (`[CF6D-ZF1-1/2]`); en la integración, el centinela `cf6d-note-leak` y `cf6d-zf1-redact` (ver «Patrones
  nuevos de CF6d»).
- **Guards de la cara pública (VX)** — también en la unit: `public-surface-imports`, `public-claims`, `ui-ratchets`,
  `tokens-contract`, `bundle-groups`, `module-wall-page-cut` (ver «Patrones nuevos de VX»). El presupuesto de bundle
  corre después del build (`check-bundle-budget.mjs`).

---

## Forma del pipeline de CI (rápido → caro)

Sesión `ci-gate-minimo` arranca con los pasos 1 y 3; `ci-pipeline-completo-y-guard` completa el resto.

1. **Rápidos sin credenciales** — `tsc --noEmit`, lint, guards estáticos. Corren primero.
2. **Unit + coverage** — capas 1-2 con **umbral ratchet** (se fija apenas por debajo del coverage
   medido; sube con mejoras, nunca baja sin decisión explícita).
3. **Build** — `next build` (atrapa la clase de errores de runtime que el typecheck no ve).
4. **Gate de credenciales** — verifica que la DB de integración / secretos estén presentes; si
   faltan, la etapa de integración se **saltea de forma visible** en vez de fallar confuso.
5. **Integración serial** con concurrency group por rama (dos corridas no escriben el mismo entorno).
6. **E2E** — job `e2e` en paralelo a `integration`, no bloqueante (`continue-on-error`) hasta que se decida (OPS-D5).

**Anti-false-green** (se revisa en cada test nuevo): (1) testear el **símbolo real** que corre en
prod, no una réplica local — mockear la dependencia externa (reloj, cookie, cliente de red), no la
función bajo test; (2) afirmar el **efecto observable** (el registro quedó en el estado esperado, el
evento se emitió con el payload correcto), no solo "no lanzó excepción / devolvió 200".

---

## Checklist de QA manual por ronda (versionado)

Se corre completo en **preview UTC** antes de cada corte / ronda de cambios significativa. Cierra el
finding `no-qa-checklist-versionado`. Marcar ✅/❌ por ítem, con captura si aplica.

**Agenda / turnos (siempre `TZ=UTC`):**
- [ ] Crear turno haciendo click en un slot de un día **sin turnos** → cae en ese día y esa hora (no HOY, no −3h).
- [ ] Crear turno en un día con turnos existentes → día/hora correctos.
- [ ] "Múltiples turnos" (batch) → todos en los días AR correctos.
- [ ] Turno a las 21:30 y turno a la media hora → **visibles** en grilla y timeline.
- [ ] Estados (PENDING/CONFIRMED/COMPLETED/NO_SHOW/CANCELLED) → label correcto en el StatusTag.
- [ ] Doble-click en "Crear turno" → **un** solo turno.
- [ ] Editar un turno con un drawer viejo (movido en otra pestaña) → rechazo por optimistic concurrency.
- [ ] Sugerencia de "próximo turno libre" → dentro de las franjas del profesional (o del horario del consultorio si no tiene), saltea bloqueos y domingos sin excepción.

**Reserva pública (preview UTC):**
- [ ] Elegir slot "08:00" → aparece **08:00** en la agenda del kine (no 05:00).
- [ ] Checkout MP sandbox → turno PAID; monto correcto.
- [ ] Cambiar el precio del servicio mientras hay un checkout en vuelo → `Payment FAILED` registrado (no silencioso).

**Pacientes / dinero:**
- [ ] No existe "Eliminar definitivamente" paciente (se quitó en A2): solo Archivar, y archivar exige acceso completo.
- [ ] Borrar un turno **pagado** (MP, copago cobrado a mano u OS confirmada) → error claro "cancelalo" (no destruye nada).
- [ ] Input de precio/copago con "1.500,50" → se guarda 150050 cents.

**Auth / boundaries:**
- [ ] Login con credenciales inválidas → banner de error en español.
- [ ] Forzar un error en un server component → pantalla de error en español con retry (no "Application error").
- [ ] Ruta inexistente → 404 custom en español.

**Fechas transversales (preview UTC):** dashboard "hoy"/semana/mes, Seguimiento "Hoy", búsqueda
global, portal del paciente, listado de pacientes "última visita", export ICS → todos muestran la
fecha/hora **AR**, no la del host.
