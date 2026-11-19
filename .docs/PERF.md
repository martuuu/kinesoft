# KineSoft — Performance: baseline medido y cómo medir

> Creado en el Bloque **A1.2** (2026-09-29/30). Es **solo medición**: nada de `lib/` ni `app/` cambió. Los fixes van
> en **C1**, contra estos números. Hasta entonces los tests de perf **no fallan por números**; los presupuestos
> (baseline +10%) se activan en C1.

## Cómo correrlo

| Qué | Comando | Dónde |
|---|---|---|
| Cargas de página + write-paths | `npm run test:perf -- tests/perf/loaders.perf.test.ts` | Docker local (:5433). Nunca prod |
| Presión de pool | `npm run test:perf -- tests/perf/pool-pressure.perf.test.ts` | Docker local |
| Agenda multi-profesional (B4.6) | `npm run test:perf -- tests/perf/agenda-multi.perf.test.ts` | Docker local |
| Bundle por ruta | `npx next build && npm run perf:bundle` (`-- --write-baseline` para regrabar) | local y CI (paso "Presupuesto de bundle", solo reporte) |
| TTFB por página contra `next start` (PF-0) | `npx dotenv -e .env.local -- node scripts/perf/ttfb.mjs [--no-build] [--auth-latency=ms] [--db-rtt=ms]` | Docker local; se niega si `DATABASE_URL` no es localhost. Ver §PF-0 |
| Líneas por request (PF-0) | `PERF_TIMING=1` en el server (`lib/server-timing.ts`) → `[perf] {route, spanMs, authMs, actorMs, txCount, stmtCount, dbMs, roundTrips}` | solo diagnóstico; apagado = cero costo |

- **Harness** (`tests/helpers/query-counter.ts`): instrumenta los clientes `prisma` y `prismaService` de `lib/db` con
  eventos `query` y llama a los **loaders reales** con los mismos argumentos que la página. Cuenta statements,
  transacciones (`BEGIN`), ms de DB y wall-clock. La mediana sale de 3 corridas, después de un warm-up.
- **Fixture de volumen** (`tests/perf/volume-fixture.ts`): tenant **efímero**, creado y borrado en cada corrida (no
  es un seed). Tiene:
  - 1.000 pacientes (la mitad con cobertura) y 2 profesionales;
  - 10.000 turnos;
  - 200 planes × 20 sesiones × 6 ejercicios;
  - 50.000 AuditEvent.

  Termina con `ANALYZE`: sin eso, el planner trabaja con estadísticas vacías y la medición no representa prod (ver la
  nota sobre el dashboard).
- `EXPLAIN (ANALYZE, BUFFERS)` automático de la query más lenta de cada escenario; se reportan los Seq Scan de más de
  500 filas.
- Resultados crudos: `tests/perf/baseline.json` y `tests/perf/pool-pressure.json`. `baseline.json` es el de A1 y
  **no se regrabó** (ni al cierre del Bloque A ni en ES3): sigue siendo la referencia de los presupuestos de C1. Conserva
  la clave `createProgram.16` como histórico (§ES3).

## Baseline (2026-09-30, rol `kinesoft_app` con RLS, Docker local)

| Escenario | Statements | Tx | app/service | DB ms | Wall ms | Seq Scan |
|---|---|---|---|---|---|---|
| GET /agenda (6 loaders en paralelo) | 48 | 9 | 24/24 | 45 | 126 | Booking |
| · solo `listBookingsInRange` (semana) | 14 | 3 | 10/4 | 13 | 69 | — |
| · solo `listPatients()` (dropdown del modal) | 13 | 2 | 9/4 | 47 | 135 | Booking |
| GET /dashboard | 45 | **15** | 25/20 | 74 | 43 | — |
| GET /pacientes/[id] (plan de 20 sesiones) | 63 | 14 | 30/33 | 254 | **411** | **SessionExercise** |
| GET /seguimiento | 8 | 1 | 4/4 | 5 | 15 | — |
| GET /biblioteca | 40 | 6 | 12/28 | 0 | 13 | — |
| POST `createBooking` (1 turno) | 12 | **7** | 7/5 | 0 | 16 | — |
| POST `createBookingsBatch` (20 turnos) | 68 | **23** | 63/5 | 2 | 74 | — |
| POST `createProgram` (16 sesiones) | 9 | 1 | 4/5 | 5 | 9 | — |

> **Cómo leer la columna service:** en los tests, `cache()` de React es pass-through (no existe fuera de Next), así
> que `getActor()` se resuelve en cada llamada. En un **render RSC** real se deduplica por request, así que en las
> **cargas de página** las queries "service" (membership + practitioner) están **sobrecontadas**. En las **Server
> Actions** (los POST) coinciden con prod, porque ahí `cache()` tampoco deduplica (hallazgo
> `react-cache-no-deduplica-en-server-actions`).

**Presión de pool** (`connection_limit=1`, 10 dashboards + 10 agendas concurrentes): 0 errores y p95 entre 1,1 y
2,6 s según la corrida. Todo se serializa detrás de una conexión. En una corrida con estadísticas vacías, una query
lenta retuvo la conexión más de 2 s y **17 de 20 requests fallaron con P2028** (timeout al abrir la transacción).

## Re-medición al cierre del Bloque A (30-sep)

Misma fixture, mismo rol (`kinesoft_app`), después de A2 + A3. Sin regresiones graves. `tests/perf/baseline.json`
**no se regrabó**: sigue siendo el de A1, que es contra el que se fijan los presupuestos de C1.

| Escenario | Statements A1 → A | Tx A1 → A | Nota |
|---|---|---|---|
| GET /agenda (6 loaders) | 48 → 48 | 9 → 9 | igual |
| · `listBookingsInRange` (semana) | 14 → 14 | 3 → 3 | igual |
| · `listPatients()` | 13 → 13 | 2 → 2 | igual |
| GET /dashboard | 45 → 48 | 15 → 16 | acceso resuelto fuera del `unstable_cache` (A2b-S-vis) |
| GET /pacientes/[id] | 63 → 63 | 14 → 14 | igual |
| GET /seguimiento | **8 → 28** | 1 → 1 | 15 → 47 ms: 4 buckets + filtro de acceso (A2a-S03). Sigue en 1 tx; va a C1 (`seguimiento-7-queries`) |
| GET /biblioteca | 40 → 40 | 6 → 6 | igual |
| POST `createBooking` | 12 → 17 | **7 → 6** | más validaciones (IDOR, key de otro tenant, capacidad) en menos tx |
| POST `createBookingsBatch` (20) | 68 → 72 | 23 → 22 | validación de practitioner/paciente ∈ tenant |
| POST `createProgram` (16) | 9 → 11 | 1 → 1 | |

**Bundle al cierre del Bloque A** (`next build` + `perf:bundle`, first-load gzip):

| Ruta | A1 | Cierre A | Presupuesto |
|---|---|---|---|
| `/agenda` | 176,6 kB | **183,8 kB** | ≤ 180 kB → **excedido** |
| `/c/[slug]/booking` | 147,3 kB | 149,7 kB | ≤ 150 kB (al borde) |
| `/login` | — | 141,5 kB | ≤ 150 kB |

Parte del aumento general (~2 kB por ruta) es el upgrade de Next 14.2.18 → 14.2.35 (A3b-S-obs). `/agenda` creció
~7 kB y quedó por encima de los 180 kB (en A1 estaba debajo): el reporte de CI es solo informativo, así que no
rompe el build; el recorte va a C1 (presupuesto de bundle; framer-motion en el root layout ya estaba anotado).

## B4.6 — agenda multi-profesional (B-pre, 01-oct-2026)

`tests/perf/agenda-multi.perf.test.ts` → `tests/perf/agenda-multi.json`. Rol `kinesoft_app` (RLS), Docker local,
mediana de 3 corridas. Fixture efímera de **volumen de Secretaria**: 6 profesionales (3 de gimnasio con cupo, 3 de
osteopatía), 2 sedes, 1.000 pacientes, 6.885 turnos, **1.365 en la semana medida** (28-sep-2026).

| Escenario | Statements | Tx | DB ms | Wall ms | A1 (st/tx/wall) | Resultado |
|---|---|---|---|---|---|---|
| `listBookingsInRange` (vieja), semana, 6 prof. | 14 | 3 | 11 | 78 | 14/3/69 | 1.365 filas, 786 kB |
| `listAgendaBookings` (nueva), semana, 6 prof. | 15 | 2 | 17 | 60 | — | 1.365 filas, **1.036 kB** |
| · solo sede principal | 15 | 2 | 12 | 57 | — | 1.275 filas, 967 kB |
| · 2 profesionales | 15 | 2 | 6 | 34 | — | 455 filas, 345 kB |
| GET /agenda con la proyección vieja | 84 | 14 | 94 | 109 | 48/9/126 | |
| GET /agenda como queda (11 loaders) | 85 | 13 | 100 | 81 | 48/9/126 | |
| `getAgendaAvailability`, semana | 17 | 2 | 4 | 31 | — | 6 prof. × 7 días, 3 bloqueos |
| `listAvailableSlots` "cualquier profesional" | 21-22 | 2 | 3-4 | 29-32 | — | 3 elegibles, primer libre |
| `listAvailableSlots` un profesional | 20 | 2 | 0 | 12 | — | 38 slots |
| `previewRecurrence` semanal × 20 | 22 | 2 | 2 | 47 | — | |
| `previewRecurrence` **mensual × 20** | **106** | 2 | 0 | 52 | — | → C1 |
| `createBooking` | **34** | 5 | 0 | 20 | 12/7/16 | → C1 |
| `createBooking` con conflicto | 44 | 5 | 0 | 27 | — | aviso de sobreturno |
| `createBookingsBatch` × 20 | **166** | **22** | 0-2 | 95-113 | 68/23/74 | → C1 |

CPU del layout (`lib/agenda-layout.ts`, presupuesto de frame 16 ms):

| Escenario | Turnos | Celdas | Mediana | p95 | Máx |
|---|---|---|---|---|---|
| `buildPractitionerColumns` día, zoom 30 | 273 | 144 | 1,36 ms | 1,63 | 1,9 |
| ídem zoom 15 | 273 | 288 | 1,45 ms | 1,8 | 2,15 |
| ídem ×2 turnos | 546 | 288 | 2,37 ms | 2,77 | 3,26 |
| ídem ×4 turnos | 1.092 | 288 | 5,14 ms | 5,66 | 5,83 |
| `weekOccupancy` semana, zoom 30 | 1.365 | 168 | **9,32 ms** | 9,74 | 9,75 |

Lectura:
- **Lecturas de 12 a 60 ms y layout < 2 ms por día cargado: no hace falta virtualizar** la vista Por profesional.
- La proyección nueva evita el grafo paciente → coberturas → programas (60 vs 78 ms), pero el **payload de la
  semana es ~1 MB** (suma sede, recepción y telemedicina por fila) → C1 (`perf-agenda-payload-1mb`).
- GET /agenda pasó de 48 a 85 statements (11 loaders: sedes, franjas, disponibilidad, prefs) con menos wall-clock
  que la proyección vieja en el mismo fixture.
- `createBooking` 12 → 34 statements y el batch 68 → 166: el motor carga franjas/bloqueos/PS y el lock de cupo, más
  el re-chequeo de bloqueos dentro de la tx. Siguen < 120 ms; juntar en una tx es C1 (`perf-batch-una-tx`,
  `perf-create-booking-34-statements`). `previewRecurrence` mensual (106) carga por mes → C1.
- `weekOccupancy` es O(turnos + filas) (~10 ms/semana): dentro del frame pero el más caro → C1.
- ⚠️ **Falso positivo de EXPLAIN en el harness de A1.** `loaders.perf.test.ts` pasa los parámetros como `$n`
  tipados: un `Date` viaja como `timestamptz` y Postgres castea la **columna** `timestamp(3)`, así que el índice
  `(tenantId, scheduledFor)` deja de servir y el EXPLAIN muestra un Seq Scan que la query real de Prisma no hace.
  El harness de B4.6 inlinea literales sin tipo (`tests/perf/agenda-multi.perf.test.ts:275-283`). **Los Seq Scan
  de Booking del baseline de A1 pueden ser este artefacto**; pasar `loaders.perf.test.ts` a literales es C1
  (`perf-harness-explain-params-tipados`). Los Seq Scan que todavía muestra B4.6 sobre Booking devuelven 1.365 de
  6.885 filas del tenant (~20 %): ahí es elección legítima del planner, no el artefacto.
- `Coverage.patientId` sin índice se re-confirmó → cerrado en PF-M (M10).

**Bundle al cierre de B-pre** (`next build` + `perf:bundle`, first-load gzip):

| Ruta | Cierre A | B-pre | Presupuesto |
|---|---|---|---|
| `/agenda` | 183,8 kB | **195,3 kB** (238,4 antes de la carga diferida) | ≤ 180 → excedido |
| `/configuracion` | — | **209,3 kB** | ≤ 180 → excedido |
| `/pacientes/[id]` | — | 193,9 kB | ≤ 180 → excedido |
| `/onboarding` | — | 185,1 kB | ≤ 180 → excedido |
| `/plataforma/ejercicios` | — | 183,7 kB | ≤ 180 → excedido |
| `/diagnostico` | — | 180,3 kB | ≤ 180 → al borde |
| `/plataforma/catalogo/*` | — | 163,5-179,3 kB | ≤ 180 |
| `/c/[slug]/booking` | 149,7 kB | **153,2 kB** | ≤ 150 → excedido |
| `/signup` | — | 146,4 kB | ≤ 150 |
| `/login` | 141,5 kB | 141,7 kB | ≤ 150 |

El layout compartido creció 10-16 % (columna "vs baseline" del reporte: casi todas las rutas de la app +10-12 %).
La carga diferida de modal, drawer, candado, Recepción y Por profesional bajó `/agenda` de 238 a 195 kB. El reporte
de CI sigue siendo informativo; el recorte va a C1 (`bundle-sobre-presupuesto-bpre`).

## ES3 — Planes P3 (08-oct-2026)

Gate en solitario sobre el Docker local, con `PERF_OUT_DIR` (medir fuera del árbol) + `tests/perf/compare.ts` contra
los versionados. **Sin regresiones fuera de umbral** en los 28 escenarios. Los versionados **no se regrabaron**.

- **Escenario nuevo `createPlan.16`** (alta de un plan de 16 sesiones por el motor): **36 statements / 1 tx**. Reemplaza
  a `createProgram.16`, que se retiró con `createProgram` (S27a). `tests/perf/baseline.json` **conserva la clave
  `createProgram.16`** como histórico (es versionado y no se edita; el grep del gate de retiro lo excluye) y
  `compare.ts` reporta `createPlan.16` como "new". Las filas `createProgram` de las tablas de arriba son historia.
- **Informativos** (contra el versionado que compara `compare.ts`; crecen por lectores nuevos, no por regresión):

| Escenario | Statements versionado → ES3 | Por qué |
|---|---|---|
| `listAgendaBookings` (semana) | 16 (= ES2b) | igual: el DTO compacto C9 no suma queries |
| GET /dashboard | 45 → 52 | ingresos reales (S14r: MP + copagos manuales + OS aparte) |
| GET /pacientes/[id] | 63 → 84 | lectores de planes y saldos (`getPatientPlans` / `getPatientPlanBalances`) |
| GET /seguimiento | 8 → 20 | buckets "Sin turno" / "Sin evolución" y ordinal |

- **Payload de la agenda ≤ +5 %:** no se midió aparte. El DTO compacto (C9, `components/agenda/agenda-utils.ts`)
  omite los neutros y los statements quedaron igual que en ES2b.

**Bundle** (first-load gzip). La columna ES2b se midió compilando `58ec36f` con `git archive` en un directorio aparte
(scratchpad), no desde un reporte viejo:

| Ruta | ES2b (`58ec36f`) | ES3 | Criterio de PLANES §11 |
|---|---|---|---|
| `/pacientes/[id]` | 198,9 kB | **205 kB** (240,6 antes de la carga diferida) | no empeora → **no cumplido** |
| `/agenda` | 196,6 kB | **202 kB** | no empeora → **no cumplido** |
| `/diagnostico` | 182,1 kB | 180,1 kB | no empeora → cumplido |
| `/seguimiento/[sessionId]` | 177 kB | 184,9 kB | — |
| `/dashboard` | 180,3 kB | 184 kB | — |
| `/planes` | — | **184,5 kB** | ≤ 180 → **no cumplido** |

Lo que se difirió para llegar acá: pestañas no default del perfil, el editor (`next/dynamic`) y el modal de agendar de
Seguimiento. El chunk compartido de zod (13 kB) ya estaba en el layout. **Aceptado por Martin el 08-oct** (es lo que
piden C9/S22f; el presupuesto bloqueante sigue en C1 por §14.4). Fila `bundle-es3-sobre-criterio` en AUDIT; el split de
helpers de `slot-cell` es C1.

## SR — Salas/Consultorios (08-oct-2026)

Gate en solitario sobre el Docker local, `compare.ts` contra los versionados (no se regrabaron). **Sin regresiones
fuera de umbral** en los 28 escenarios. Los estrictos quedan iguales: `f.createBooking` 35 = base, `f.createBookingsBatch.20`
186 = base (sin salas en el fixture).

- **Sin sala = 0 sentencias nuevas** en create, update, batch y `listAgendaBookings`: todas las queries de sala son
  condicionales. Lo fijan los tests de statements de `bookings-rooms` y `bookings-core-rooms`.
- **Con sala** (medido por las sesiones, no en `compare.ts`): alta +1 con sede explícita (+3 con sede null: con sala
  corren `lockTenantLocationsShared`, la validación de la sala y el conteo, que antes no corrían); edición +2
  (SR3a: 30 → 32). El cupo y la sala se lockean en **una** sentencia (C2 (1b)); la ocupación es una sentencia UNION
  ALL; el batch carga los turnos de la sala una vez.
- **Bootstrap de `/agenda`:** +1 sentencia / +1 tx (`listRoomOptions`, aparte de `listAgendaBookings`; escenarios
  `agenda` 48 → 49 y `a.page.*` +1). Configuración: `getPractitionerSchedule` sin salas = 0 queries nuevas, con salas +3.
- **Dashboard 19 → 15 tx, mismas sentencias (52).** `getDashboardData` abría 6 tx interactivas de ingresos en
  paralelo con las de los counts → "Unable to start a transaction in the given time" intermitente (riesgo real en
  prod, con el pool chico de Vercel). Ahora `loadRevenue` es **una** tx con las lecturas en serie
  (`revenueAmountsInTx`, `lib/dashboard.ts:585,642`): con todo en paralelo `Promise.all` no ganaba nada salvo
  conexiones. **Diferido C1 perf:** `_loadDashboardCounts` (`lib/dashboard.ts:153`) sigue abriendo ~8 `runWithRls`
  en paralelo, el mismo patrón (AUDIT `dashboard-counts-tx-paralelas`).

**Bundle** (first-load gzip, `npm run perf:bundle`):

| Ruta | ES3 | SR | Criterio de §17.3 (≤ +1 kB) |
|---|---|---|---|
| `/agenda` | ~202 kB | **204,5 kB** | **no cumplido** |
| `/configuracion` | ~212,5 kB | **216,2 kB** | **no cumplido** |
| `/dashboard` | 184 kB | 184,6 kB | cumplido |
| `/pacientes/[id]` · `/planes` · `/seguimiento/[sessionId]` · `/diagnostico` | 205,3 · 184,6 · 185 · 180,3 kB | sin cambios | — |

Lo que ya va diferido: "Por sala" (`RoomDayPanel`) y `RoomFilter` con `dynamic()` en `/agenda`; `RoomsSection` con
`dynamic` al abrir en `/configuracion`. `buildRoomColumns` se separó a `lib/agenda-layout-rooms.ts` (sin re-export desde
`agenda-layout.ts`): webpack no separa un módulo por export y viajaba en el first load (~−0,83 kB gz, proxy de esbuild
de SR-U6). **Decisión de Martin** (recomendado: aceptar; el bloqueante está en C1). Mejora concreta: el `WeekDrawer`
del editor de horarios con `dynamic` (C1). Fila `bundle-sr-sobre-criterio` en AUDIT.

## SV — Sala de Espera realtime (13/14-oct-2026)

El publish es un POST HTTP después del commit: **0 sentencias SQL nuevas** en los write-paths. Lo que cuesta es
wall-clock: se **espera** (SV-D7) con tope de 1,5 s, y con el breaker abierto (3 fallos → 30 s) no se hace el POST. En
tests y perf el publisher es un fake (`tests/helpers/realtime-fake.ts`, mock global en `integration-setup.ts`): nunca
se toca Supabase.

- **Escenarios nuevos `rt.*`** (`tests/perf/realtime-publish.perf.test.ts`; informativos, sin referencia versionada:
  `compare.ts` los lista como «nuevo»): `rt.createBooking.lat0` (publish instantáneo, mismos statements que
  `f.createBooking`), `rt.createBooking.lat1500` (el publisher tarda el tope: el alta paga ~1,5 s **una vez**; es el
  techo, no el caso normal) y `rt.createBookingsBatch.20.posts` (batch de 20 = **1** llamada con 20 refs).
- **Del lado del cliente:** cada lote relevante dispara un re-pedido coalescido (250 ms, uno en vuelo) de la semana
  visible o de hoy en `/sala`; los avisos re-piden hoy por pestaña (C1: medir con el tenant perf, AUDIT
  `arrival-alerts-refetch-por-pestana`). Con `off` no hay re-pedidos: la agenda es la de SR y `/sala` pollea cada 60 s.
- **Bundle:** `@supabase/realtime-js` entra solo por `import()` dentro de `connect()` (guard (e)): no está en ningún
  first-load. El provider, el indicador y los avisos sí van en el layout `(app)` (todas las rutas del workspace).

**Números del gate (14-oct, tenant perf):**

| Escenario | Statements / tx | wallMs | Nota |
|---|---|---|---|
| `f.createBooking` | 35 / 5 (=) | 29 | el publish es HTTP: 0 sentencias |
| `f.createBookingsBatch.20` | 186 / 22 (=) | 160 | 1 publish con 20 refs |
| `a.listAgendaBookings.week` | 16 / 2 (= ES2b) | 65 | `calledAt` es una columna más, 0 sentencias |
| `rt.createBooking.lat0` | 35 / 5 | 22 | publisher fake sin latencia |
| `rt.createBooking.lat1500` | 35 / 5 | 1543 | peor caso acotado por el timeout (1,5 s) + breaker |
| `rt.createBookingsBatch.20.posts` | 186 / 22 | 138 | afirma 1 sola llamada |

**Bundle (gz, first-load):** `/dashboard` 184,6 → **189,1** (+4,5 = provider realtime + prefs de avisos + toast extendido);
`/agenda` 204,5 → **212,3**; `/configuracion` 216,2 → 220,8; `/sala` 198,7 (nueva). El motor de avisos, sus controles y el
hub del cliente van por `import()` dinámico; `@supabase/realtime-js` solo en un chunk async. Decisión en AUDIT Ronda 20.

## PF-0 · lentitud general (15-oct-2026, H-SLOW)

Martin nota lentitud en **todas** las páginas. PF-0a mide el costo por request de la app REAL (`next build` + `next
start`), no de los loaders sueltos como el harness de arriba. Es la tabla «antes» de PF-0b/c/d.

### Cómo se midió

- `lib/server-timing.ts` (`PERF_TIMING=1`): acumulador por request colgado del `requestAsyncStorage` de Next (envuelve
  layout, página y server actions). Marcas: `auth` (antes de PF-0b `getVerifiedSessionUser`, la llamada real a GoTrue; desde PF-0b `getSessionUser`, local; `auth-strict` = `getStrictSessionUser`), `access`
  (`loadAccessMemberships`), `actor` (`resolveActor` entero), cada `runWithRls` (cantidad y duración) y cada op de
  Prisma de los dos canales (`$use`). El middleware emite `Server-Timing: mw-session;dur=…` (su refresh de sesión).
  Apagado no se instala nada (`$use` incluido) y `timeAsync` devuelve la misma promesa.
- `scripts/perf/ttfb.mjs`: build + start en :3100 con un **GoTrue falso** (127.0.0.1:3199, `GET /auth/v1/user`) y una
  cookie `sb-127-auth-token` de verdad. El actor demo (`KINESOFT_ALLOW_DEMO_ACTOR=1`) **no sirve** con `next start`:
  `lib/session.ts` lo habilita solo con `NODE_ENV !== "production"`. Así el camino es el de prod: middleware →
  `getUser()` por HTTP → membresías → actor → layout → página. Las 7 claves del `.env` (que puede apuntar a prod) se
  pisan en el proceso hijo.
- **Latencia de red simulada**: `--auth-latency` demora el GoTrue falso; `--db-rtt` mete un proxy TCP (127.0.0.1:5499)
  que demora cada paquete RTT/2 por sentido. Con eso el wall-clock incluye el **camino crítico** real: las tx en
  paralelo se solapan y las en serie se suman.
- Tenant `movare` del Docker (8 pacientes, 23 turnos), rol OWNER, mediana de 5 corridas (1 de calentamiento
  descartada), requests en serie. **Volumen chico a propósito**: mide el costo fijo por request (auth, actor, layout,
  idas y vueltas), no el de volumen (eso está en las secciones de arriba).
- Se midió sobre un snapshot `git archive HEAD` (d2092e6) + la instrumentación, en el scratchpad, por el bloqueante
  de abajo.

> **Bloqueante encontrado (clase A, develop sin pushear):** con `next build` **todas** las páginas de `(app)` dan 500
> (`TypeError: b is not a function`). `app/(app)/layout.tsx:131` llama a `shellTenantChoice`, que vive en
> `components/layout/support-banner.tsx` (`"use client"`): en un build de producción un import de un módulo cliente
> desde un server component es una *client reference*, no la función. Viene de BO3 (`280c96f`). Para medir se aplicó el arreglo solo en el snapshot (la función a un módulo sin `"use client"`); el
> arreglo real es un handoff (ver el reporte de PF-0a).

### Tabla «antes» (ms, mediana)

Escenarios: **local** (sin latencia), **misma región** (auth 30 ms, DB RTT 3 ms ≈ Vercel `gru1` ↔ Supabase
`sa-east-1` por Supavisor), **10 ms** (auth 40, DB 10) y **cruzado** (auth 150, DB 120 ≈ Supabase en `us-east-1`).
`txs`/`ops`/`RT` son por request: ops = operaciones de Prisma (un `include` puede ser más de una sentencia) y
RT = ops + 3 por tx (BEGIN, `set_config`, COMMIT). **D** = idas y vueltas a la DB **en serie** (camino crítico),
estimado como `(total₁₂₀ − total₁₀ − Δauth) / ΔRTT`.

| Ruta | TTFB / total local | TTFB / total misma región | total 10 ms | TTFB / total cruzado | auth · access · actor (misma región) | txs | ops | RT | **D** |
|---|---|---|---|---|---|---|---|---|---|
| `/dashboard` | 48 / 60 | 113 / 171 | 481 | 1.741 / **3.428** | 37 · 18 · 55 | 5 | 18 | 33 | 26 |
| `/agenda` | 53 / 78 | 111 / 182 | 531 | 1.617 / **5.349** | 38 · 17 · 54 | 9 | 35 | 62 | 43 |
| `/pacientes` | 45 / 56 | 103 / 143 | 351 | 1.599 / **2.726** | 37 · 18 · 54 | 4 | 13 | 25 | 21 |
| `/pacientes/[id]` | 45 / 78 | 90 / 226 | 762 | 1.600 / **6.088** | 35 · 16 · 50 | 13 | 38 | 77 | 47 |
| `/configuracion` | 37 / 39 | 151 / 153 | 463 | 3.264 / **3.267** | 36 · 17 · 51 | 12 | 35 | 71 | 25 |
| `/sala` | 38 / 43 | 115 / 134 | 287 | 1.720 / **2.111** | 37 · 18 · 55 | 4 | 14 | 26 | 16 |
| `/seguimiento` | 73 / 76 | 180 / 183 | 418 | 2.794 / **2.798** | 34 · 18 · 53 | 2 | 19 | 25 | 21 |
| `router.refresh()` de `/agenda` (GET `RSC: 1`) | 13 / 53 | 12 / 203 | 491 | 16 / **3.794** | 34 · 15 · 49 | 9 | 35 | 62 | 29 |
| `router.refresh()` de `/pacientes` | 9 / 33 | 11 / 139 | 353 | 17 / **2.615** | 34 · 20 · 56 | 4 | 13 | 25 | 20 |
| action `listAgendaBookings` (semana) | 37 / 39 | 104 / 105 | 277 | 1.980 / **1.981** | 34 · 17 · 51 | 2 | 7 | 13 | 15 |

Lo que no cambia entre escenarios: middleware 1-3 ms (`getSession()` sin red con el token vigente); 1 sola llamada a
GoTrue y 1 solo armado del actor por request (la memo de `cache()` funciona en las páginas; la action medida llama a
`getActor()` una sola vez, así que no dice nada de `react-cache-no-deduplica-en-server-actions`); render +
framework (total − span del servidor, local) 17-33 ms. HTML: 52-80 kB (`/seguimiento` 160 kB). Dashboard en 5 tx (no
15) porque los counts salen de `unstable_cache` después del calentamiento. Crudo: `ttfb-a{auth}-d{rtt}.json` del
scratchpad de la sesión (no versionado; se regenera con el script).

### Diagnóstico: causas en orden

Modelo que ajusta a las cuatro corridas: **total ≈ local + RTT_auth + D × RTT_db** (D entre 15 y 47).

1. **Región de Supabase (sin confirmar) — decide todo.** Vercel está en `gru1` (`vercel.json:3`). Si el proyecto de
   Supabase está en `sa-east-1`, el servidor tarda 100-230 ms por página; si está en `us-east-1` (RTT ~120 ms desde São
   Paulo), **2,1-6,1 s por página y ~2 s por action**: es exactamente «lento en todas las páginas». En local no se
   puede medir la red real. **Martin confirma** en Supabase → Settings → General → Region (o mirando el host del pooler
   en la `DATABASE_URL` de Vercel: `aws-0-<región>.pooler.supabase.com`). Si no es `sa-east-1`, mover el proyecto es
   la causa principal y se decide aparte (es una migración de proyecto, no de schema).
2. **Costo fijo por request, antes de la página: actor + layout ≈ 1 HTTP a GoTrue + ~11 idas y vueltas en serie.**
   Es el TTFB de las páginas con `loading.tsx` en el escenario cruzado (~1,6 s = auth 160 + membresías 512 + layout
   ~950). Desglose: `getUser()` 1 HTTP (misma región ≈ 35 ms, **~33 % del TTFB**); `loadAccessMemberships` ~4-5 RT en
   serie (un `select` anidado de Prisma = una query por relación); el layout de `(app)` encadena
   `getTenantChoiceState` → tx de tenant+rol (4 RT) → `getUserPreferences` → `realtimeBootstrap`, todo con `await` en
   serie. **Lo paga cada página y cada server action** (la action de lectura: actor = 51 de 105 ms en misma región).
3. **Una tx interactiva por lectura (`runwithrls-interactive-tx-per-read`).** Cada tx suma 3 RT de marco: son
   27 de 62 RT en la agenda, 39 de 77 en el perfil y 36 de 71 en configuración (**~45-50 % de las idas y vueltas**
   de las tres páginas pesadas). Sobre el camino crítico (D) se estima ~35-45 %. Misma región: ~30-60 ms por página
   pesada; cruzado: 1,5-2,5 s.
4. **Doble render (`revalidatePath` + `router.refresh()`).** El refresh es un render ENTERO de la página: +203 ms en
   la agenda y +139 ms en pacientes por cada mutación en misma región (3,8 s y 2,6 s cruzado), encima de la action
   que ya devolvió el árbol revalidado.
5. **Navegación percibida.** `/configuracion` y `/seguimiento` (y planes, biblioteca, plataforma…) no tienen
   `loading.tsx`: TTFB = total, el click no responde hasta que termina todo. Con `loading.tsx` (dashboard, agenda,
   pacientes, sala) el esqueleto sale apenas termina el layout. La transición de `(app)/template.tsx` (framer) se suma
   después.
6. **Render en el servidor y JS: no es la causa.** 17-33 ms de render; middleware 1-3 ms. El JS inicial
   (`next build`: agenda 198 kB, configuración 214, perfil 199, dashboard 181) pesa en la hidratación de equipos
   lentos; es PF1/VX-F, no PF-0.
7. **No medido, a revisar en Vercel:** arranques en frío (con un solo cliente casi todos los requests pueden caer en
   una función fría: Prisma + conexión nueva = varios RTT más) y si la `DATABASE_URL` usa `pgbouncer=true` (sin
   statements preparados cacheados cada query puede costar 2 RT). Ver «Init Duration» en los logs de Functions.

### Recomendación para PF-0b/c/d y PF2

- **PF-0b (sesión local + costo fijo), primero.** _Hecho (ver «PF-0b» abajo)._ (a) `getVerifiedSessionUser` verifica el JWT local: `getClaims()` si
  el proyecto usa claves asimétricas (JWKS cacheado); si sigue con el secreto HS256, verificación HMAC con
  `SUPABASE_JWT_SECRET` (ya existe en `lib/env.ts`). −1 HTTP por request y por action (misma región ≈ −35 ms; cruzado
  −150 ms). Revocación: el token vale hasta su `exp` (≤ 1 h); lo cubren `disabledAt` (se sigue leyendo en cada
  request) y `getUser()` en los puntos sensibles (contraseña, 2FA, cobros, Plataforma). (b) `loadAccessMemberships` en
  **una** query (raw SQL con joins, o `relationLoadStrategy: "join"` de Prisma): −3/−4 RT por request. (c) **Sumar al
  dueño de PF-0b el layout de `(app)`**: `getTenantChoiceState`, la tx de tenant+rol, `getUserPreferences` y
  `realtimeBootstrap` en `Promise.all` (dependen solo del actor): −4/−6 RT por página. Con las tres, el costo fijo
  pasa de ~1 HTTP + 11 RT a ~5 RT (misma región: TTFB ~110 → ~50 ms; cruzado: 1,6 → ~0,6 s).
- **PF-0c (percibida):** `loading.tsx` en configuración, seguimiento, planes, biblioteca, diagnóstico, reportes y
  plataforma (y uno propio en `/pacientes/[id]` con forma de perfil); `template.tsx` a CSS de 120 ms. No baja el total
  pero el click responde en el TTFB del layout.
- **PF-0d (doble render):** sacar `router.refresh()` después de actions con `revalidatePath` en agenda (crear, mover,
  estado, cobro), pacientes y Recepción: ahorra un render entero por mutación (agenda ~200 ms misma región). Volver a
  medir con `ttfb.mjs` (filas `router.refresh()`).
- **PF2 (una tx por loader): adelantarlo a después de PL — sí, acotado a agenda, perfil y configuración.** El marco de
  tx es la categoría más grande de idas y vueltas en esas tres páginas (~45-50 %) y PL suma loaders. En dashboard,
  pacientes, sala y seguimiento manda el costo fijo (punto 2), no las tx: ahí alcanza con PF-0b. Si la región resulta
  ser `us-east-1` y no se mueve el proyecto, PF2 pasa a urgente (−1,5-2,5 s por página pesada).

### PF-0b · sesión sin ida y vuelta a GoTrue + costo fijo (15-oct-2026)

Qué se hizo (detalle de seguridad en SECURITY.md §11.1):

- **JWT local** (`lib/session-user.ts` `getSessionUser` + `lib/session-jwt.ts`): el actor ya no llama a
  `auth.getUser()`. HS256 con `SUPABASE_JWT_SECRET` (o `getClaims()` con JWKS si el proyecto usa claves asimétricas);
  lo que no se puede probar local cae a GoTrue (nunca se acepta por descarte). Memo por request de Next y por token
  (también en server actions, donde `cache()` no deduplica). `getStrictSessionUser()` (= `getVerifiedSessionUser`)
  sigue con GoTrue para invitación, alta, portal, turnero, reset y Plataforma (handoff).
- **Membresías en una sentencia** (`loadAccessMemberships`): SQL con `LEFT JOIN` en vez del `select` anidado de Prisma
  (4 queries en serie). `createBooking` baja de **34 a 31 sentencias** y `updateBooking` de 30 a 27 (el techo estricto
  de `tests/integration/bookings-rooms.test.ts` se actualiza por handoff).
- **Layout `(app)`**: rol y `onboardingCompletedAt` salen de la foto de acceso (sin la tx de tenant+rol: −1 tx, −4 RT
  por página); las preferencias se piden en paralelo con el gate.
- `scripts/perf/ttfb.mjs` ahora firma el token de la cookie con un secreto propio (`SUPABASE_JWT_SECRET` del hijo) y el
  `iss` del GoTrue falso: mide el camino de prod. `--legacy-auth` lo firma con otra clave (cae a GoTrue: el «antes»).

**Antes / después.** Medido sobre snapshots `git archive HEAD` (`1553192`) con y sin SOLO los archivos de PF-0b (las
otras sesiones de la ola tocaban `loading.tsx`/`template.tsx` a la vez y el TTFB de las páginas sin esqueleto cambia
con eso). `next build` + `next start`, mismo Docker. Misma región = auth 30 / DB 3 ms, mediana de 5. Cruzado = auth
150 / DB 120 ms, mediana de 3; su «antes» es la corrida del inicio de la sesión sobre el working tree (el snapshot
limpio se colgó dos veces con 120 ms de RTT): en configuración y seguimiento ya tenía el esqueleto de PF-0c, por eso
ahí se compara el total. TTFB / total en ms; `HTTP` = llamadas a GoTrue por request.

| Ruta | misma región antes | **después** | cruzado antes (total) | **después** | txs / ops / RT antes → después | HTTP |
|---|---|---|---|---|---|---|
| `/dashboard` | 117 / 174 | **45 / 113** | 1.895 / 3.780 | **299 / 2.610** | 5/18/33 → 4/15/27 | 1 → 0 |
| `/agenda` | 112 / 216 | **40 / 179** | 1.604 / 5.302 | **423 / 3.260** | 9/35/62 → 8/32/56 | 1 → 0 |
| `/pacientes` | 108 / 150 | **36 / 103** | 1.503 / 2.643 | **303 / 2.115** | 4/13/25 → 3/10/19 | 1 → 0 |
| `/pacientes/[id]` | 112 / 289 | **54 / 179** | — / 5.471 | **931 / 5.268** | 13/38/77 → 12/35/71 | 1 → 0 |
| `/configuracion` (sin esqueleto) | 168 / 170 | **116 / 119** | — / 3.203 | **— / 2.990** | 12/35/71 → 11/32/65 | 1 → 0 |
| `/sala` | 105 / 130 | **41 / 73** | 1.461 / 2.074 | **295 / 1.449** | 4/14/26 → 3/11/20 | 1 → 0 |
| `/seguimiento` (sin esqueleto) | 174 / 177 | **104 / 107** | — / 2.698 | **— / 2.269** | 2/19/25 → 1/16/19 | 1 → 0 |
| `router.refresh()` `/agenda` | 15 / 197 | 14 / 124 | 16 / 3.630 | 12 / 3.232 | 9/35/62 → 8/32/56 | 1 → 0 |
| `router.refresh()` `/pacientes` | 16 / 142 | 14 / 90 | 16 / 2.740 | 17 / 2.193 | 4/13/25 → 3/10/19 | 1 → 0 |
| action `listAgendaBookings` | 109 / 111 | **69 / 71** | 1.989 / 1.990 | **1.451 / 1.452** | 2/7/13 → 2/7/13 | 1 → 0 |

Lectura:

- **Costo fijo por request** (marca `actor`: sesión + membresías + soporte): misma región **54-57 → 6-10 ms**; cruzado
  **663-685 → 131-137 ms**. `access` (membresías) 15-20 → 4-8 ms y 490-522 → 128-132 ms (1 ida y vuelta en vez de
  4). GoTrue: 1 → 0 llamadas en todas las rutas y en la action. Más el layout: −1 tx (−4 RT) por página.
- El TTFB de las páginas con esqueleto (lo que tarda en responder el click) baja de ~110 a **~35-55 ms** en la misma
  región y de ~1,5-1,9 s a **~0,3-0,4 s** cruzado. Cada server action ahorra ~40 ms (misma región) / ~540 ms
  (cruzado).
- El total de las páginas pesadas sigue mandado por sus loaders (una tx por lectura): agenda, perfil y configuración
  cruzadas quedan en 3-5,3 s. Eso es PF2 (y la región, punto 1 del diagnóstico).
- Crudo: `pf0b-clean0.json` / `pf0b-clean{,-x}.json` / `pf0b-before-x.json` del scratchpad de la sesión (no versionado; se regenera con el script).

## EV2-Z — Evoluciones (15-oct-2026)

`compare.ts` sin regresiones fuera de umbral (31 escenarios; techo estricto de turnos igual: `f.createBooking` 31,
`f.createBookingsBatch.20` 182). `seguimiento` da **8 → 17** (info) contra la fila de A1, pero **no es de EV2**: es el
mismo crecimiento ya explicado en ES3 (8 → 20, buckets «Sin turno» / «Sin evolución» y ordinal; PF-0b lo bajó). EV2-2d
solo sumó un `NOT EXISTS` (raíz viva de evolución del turno activo, EV2-D18) **dentro** de la sentencia de «Sin
evolución» que ya existía (`lib/sessions.ts`, `listOpenSessions`): +0 sentencias, 1 tx. El detalle de una sesión
(`/seguimiento/[id]`) suma el turno activo en el mismo `findFirst` (include) y `getBookingClinicalNote` en paralelo con
`listSchedulablePlanSessions`.

## PF-M · M10 `perf_fk_indexes` (16-oct-2026)

Migración `20261018120000_perf_fk_indexes` (C-PF7): 13 índices btree de una columna sobre FKs que no eran prefijo de
ningún índice. Orden para prod en [RUNBOOK «M10 en prod»](MIGRACIONES-RUNBOOK.md).

- **Catálogo local:** la query de FKs sin índice (FK cuyas columnas no son el prefijo exacto de ningún índice) pasó de
  **47 a 34 filas**. Las 34 que quedan son compuestas con `tenantId` (ClinicalNote, SupportThread, SaasPayment…) o
  tienen un índice con `tenantId` adelante que cubre las lecturas (`Booking (tenantId, programId)`, `Patient (tenantId,
  assignedPractitionerId)`…): no van, a propósito.
- **EXPLAIN de lecturas por FK** (nuevo `fkExplain` de `loaders.perf`, fixture de volumen de A1): `Coverage` por
  `patientId` → `Coverage_patientId_idx`, sin Seq Scan; `count(*)` de `Booking` por `serviceId` →
  `Booking_serviceId_idx`. (El Docker local de dev tiene 7 coberturas: ahí el planner siempre elige Seq Scan; por eso
  el chequeo va en el fixture de volumen.)
- **Suite completa antes/después de M10** (`PERF_OUT_DIR` en scratch + `compare.ts`): 0 regresiones fuera de umbral
  (47 escenarios). Statements y tx idénticos en `loaders.perf` (los índices no cambian el SQL); wall-clock dentro del
  ruido de laptop.
- **EXPLAIN con literales** (`perf-harness-explain-params-tipados`): `loaders.perf` inlinea los parámetros como
  `agenda-multi`. Los Seq Scan de la query más lenta del baseline **se mantienen** con literales (Booking en
  `agenda.bookings`, Session en agenda/dashboard, SessionExercise en paciente): con un tenant que concentra todo el
  volumen son elección del planner, no el artefacto de tipos que se sospechaba en B4.6.
- **`updateBooking` re-vinculando paciente** (`ev2-perf-update-booking`): `updateBooking.patientChange` (sin
  evolución) = **14 sentencias / 1 tx**; `updateBooking.patientChange.withNote` (con evolución, se rechaza sin
  escribir) = **8 / 1**. Ambos entran a la regla estricta de `compare.ts` con esa referencia.
- **`agendaPayloadBytes`** (DTO de la semana de `/agenda` en el fixture de A1): **802.569 bytes** (~784 kB). Es la
  referencia de PF2 (meta ≤ 400 kB en el fixture de agenda-multi, C-PF8).
- **Referencia nueva versionada:** `tests/perf/pf.json` (mismas claves que `baseline.json` + `agendaPayloadBytes` y
  `fkExplain`). `compare.ts` la lee **última**: solo aporta techo a los escenarios que A1/B4.6 no tenían, así regrabar
  no afloja los techos viejos. `baseline.json` no se tocó.

## PF2 · una tx por loader + actor memoizado (16-oct-2026, cierre PF-Z)

Contrato C-PF8 (brief PF §2.4): la página resuelve el actor antes y hace `runWithRls(tenantId, tx => loadX(actor, tx))`;
los loaders reciben `tx` y llevan `where: { tenantId }` a mano. Lo fija `tests/integration/pf2-*-budget.test.ts` con el
contador real (`tests/helpers/query-counter.ts`) sobre los loaders que corre la página, en los dos roles.

**Transacciones por carga (harness `loaders.perf`, fixture de volumen de A1; `compare.ts` en PF-Z):**

| Página | Loader | tx antes → después | sentencias | wall (laptop) | Presupuesto |
|---|---|---|---|---|---|
| `/dashboard` (frío) | `getDashboardPageData` (`lib/dashboard.ts`) | **15 → 2** (caliente 4 → 1) | 45 → 33 | 43 → 62 ms (info) | ≤ 2 frío, ≤ 1 caliente |
| `/pacientes/[id]` | `loadPatientProfilePage` (`lib/patient-profile-loader.ts`) | **14 → 3** | 63 → 30 | 411 → 233 ms | ≤ 3 |
| `/agenda` | `loadAgendaPage` (`lib/agenda-page-loader.ts`) | **8-9 → 3** (`agenda.page`) | 48 → 31 | 126 → 65 ms | ≤ 3 |
| `/configuracion` (Titular, todas las pestañas) | `lib/configuracion-page-loader.ts` | **13 → 3** | — | — | ≤ 3 |
| `previewRecurrence` mensual ×20 | `lib/availability-actions.ts` | 2 → 1 | **106 → 18** | 52 → 15 ms | ≤ 40 sentencias, 1 tx |
| server action cualquiera | `getActor()` memoizado (`lib/session.ts`) | N resoluciones → **1** | — | — | ≤ 1 por action |

- **Payload de la semana** (`agendaPayloadBytes`, el cable compacto `lib/agenda-wire.ts` que `loadAgendaPage` manda al
  cliente, 1.008 turnos): **802.569 → 317.049 bytes** (−60 %). Regla **estricta** nueva de `compare.ts`
  (`AGENDA_PAYLOAD_MAX_BYTES = 400_000`; test en `tests/unit/perf-compare.test.ts`). El cable decodificado es idéntico
  al DTO de antes (`pf2-agenda-budget`).
- `/agenda` ya no lee el directorio entero de pacientes (`listPatients()`, ~120-135 ms con 1.000 pacientes): el picker
  busca en el server y el deep-link `?patient=` se lee por id.
- `compare.ts` (PF-Z, `PERF_OUT_DIR` en scratch): **0 regresiones** fuera de umbral (48 escenarios, 18 nuevos; techos
  estrictos de turnos iguales). `pf.json` no se regrabó: queda como la foto de PF-M (antes de PF2).

**TTFB / total con `next start` (`scripts/perf/ttfb.mjs`, tenant `movare`, rol OWNER).** Antes = «después» de PF-0b
(misma tabla de arriba, `1553192`); después = PF-Z (633cdee + WIP de PF2). Misma región = auth 30 / DB 3 ms, mediana
de 5; cruzado = auth 150 / DB 120 ms, mediana de 3. `tx` = por request entero (layout + página).

| Ruta | misma región antes | **PF-Z** | cruzado antes | **PF-Z** | tx antes → PF-Z |
|---|---|---|---|---|---|
| `/dashboard` | 45 / 113 | **55 / 105** | 299 / 2.610 | **829 / 2.109** | 4 → 2 |
| `/agenda` | 40 / 179 | **59 / 143** | 423 / 3.260 | **830 / 3.388** | 8 → 4 |
| `/pacientes` | 36 / 103 | 59 / 101 | 303 / 2.115 | 809 / 2.089 | 3 → 3 |
| `/pacientes/[id]` | 54 / 179 | **194 / 197** | 931 / 5.268 | **4.524 / 4.528** | 12 → 3 |
| `/configuracion` | 116 / 119 (sin esqueleto) | **45 / 105** | — / 2.990 | **812 / 2.858** | 11 → 4 |
| `/sala` | 41 / 73 | 55 / 60 | 295 / 1.449 | 819 / 1.184 | 3 → 3 |
| `/seguimiento` | 104 / 107 (sin esqueleto) | 50 / 120 | — / 2.269 | 925 / 2.242 | 1 → 2 |
| `router.refresh()` `/agenda` | 14 / 124 | 12 / 118 | 12 / 3.232 | 21 / 3.368 | 8 → 4 |
| action `listAgendaBookings` | 69 / 71 | 51 / 53 | 1.451 / 1.452 | 920 / 921 | 2 → 1 |

Lectura:

- **Totales (D-PF-J):** en misma región ninguna página empeoró (dashboard −8, agenda −36, configuración −14 ms; perfil
  +18 ms, dentro del ruido de una corrida). Cruzado: dashboard −0,5 s, perfil −0,7 s, configuración −0,1 s; agenda +0,13 s
  (+4 %, ruido de 3 corridas: tiene la mitad de tx pero la disponibilidad espera al bootstrap). No hizo falta separar
  ninguna tx en dos.
- **El perfil perdió el esqueleto:** TTFB = total (54 → 194 ms misma región, 0,9 → 4,5 s cruzado). Causa: PF2-b hizo
  que `generateMetadata` (`app/(app)/pacientes/[id]/page.tsx:20`) espere la carga entera para el título, y en Next 14
  la metadata bloquea el primer byte, así que `loading.tsx` no sale hasta que termina todo. Antes el título era
  `getPatientName` (1 tx chica). Abierto en AUDIT (`pf2-perfil-metadata-bloquea-esqueleto`), con recomendación.
- **El TTFB de todas las páginas con esqueleto subió ~+15 ms (misma región) / ~+500 ms (cruzado) desde PF-0b**, también
  en `/pacientes` y `/sala`, que PF2 no tocó: es el layout de `(app)`: PL-F sumó una tx en serie antes de pintar
  (`ownPublicBooking`, `app/(app)/layout.tsx:131`, el switch «Aparezco en el turnero» del topbar) = 4 idas y vueltas
  (≈ 12 ms / 480 ms), no PF2. Abierto en AUDIT (`layout-app-tx-en-serie`).
- La action de lectura baja 2 → 1 tx y ~−35 % (el actor memoizado no cambia una action que pide el actor una vez; el
  ahorro es en las que lo piden varias veces, `pf2-tx-budget`).
- Crudo: `ttfb-same.json` / `ttfb-x.json` del scratchpad de PF-Z (no versionado; se regenera con el script, que hace
  su propio `next build` con las URLs del GoTrue falso: con `--no-build` sobre un build normal todas las rutas dan 307).

## PV · `/pacientes` paginado y lookback 480 (27-oct-2026, W2a / W1d)

- **`listPatients` paginado (HD-10, `lib/patients-list-internal.ts:68`):** 50 filas por página (`PATIENTS_PAGE_SIZE`,
  `lib/patients-types.ts:70`), en **1 tx y ≤ 10 sentencias**, el mismo techo de antes (`BUDGET.listPatients = 10`,
  `tests/perf/plans.perf.test.ts:93`). Dos fases dentro de la tx: consulta liviana de todo el directorio → acceso,
  visibilidad y orden con `groupBy` sobre el tenant (sin N+1 ni un `IN` de 1.000 ids) → recorte e hidratación de ≤ 50.
  Escenarios nuevos `p.listPatients.upcoming` y `p.listPatients.lastVisit` (orden por «Próximo turno» y «Última
  visita» sobre 1.000 pacientes) con el mismo techo. El export CSV (`mode: "all"`) sigue trayendo todo.
- **Lookback 240 → 480 (HD-13):** solo cambia la cota `gte` de la misma sentencia; **sin cambio de sentencias** en
  `f.createBooking` (31 / 5 tx), el lote de 20 (182 / 22) ni la agenda (12).
- Gate ZG: `compare.ts` con `PERF_OUT_DIR`, los estrictos tienen que seguir sin cambio.

## CF6a · ejercicios por autor, plantillas y Configuración (17-nov-2026, EJP-PERF)

`tests/perf/cf6-ejp.perf.test.ts` (`[CF6-EJP-PERF1..5]`, consultorio CLINICA efímero: Titular + Profesionales A y B, ~40
propios) y el escenario `biblioteca.pro` de `tests/perf/loaders.perf.test.ts` (el segundo profesional del fixture de
volumen, sin delegaciones). Todos los techos se midieron en `d0317bd`. Correr con un directorio de salida fuera del repo,
así no se ensucian los JSON versionados:

```bash
PERF_OUT_DIR=<dir> npm run test:perf -- cf6-ejp
PERF_OUT_DIR=<dir> npm run test:perf -- loaders && npx tsx tests/perf/compare.ts <dir>
```

| Qué | Medido | Regla |
|---|---|---|
| `biblioteca` (Titular, volumen) | 14 sentencias / 4 tx | = `pf.json` «biblioteca» (PF-M): CF6 no movió la referencia |
| `biblioteca.pro` (Profesional, volumen) | 14 / 4 | = Titular (PERF1) |
| Biblioteca CLINICA, Profesional, antes / después de sembrar «Solo yo» ajenos | 16 → 16 / 4 | Igual (PERF1) |
| Biblioteca CLINICA, Titular con «Solo yo» ajenos | 17 / 4 | Profesional + 1 (`authorName`, C-EJP6) |
| `getExercise`: Profesional, lo suyo o sin autor | 9 / 2 tx | — |
| `getExercise`: Profesional, «Todo el consultorio» de un colega | 10 / 2 tx | +1 exacto (EJP-EX-D3, PERF2) |
| Archivados `ownExercise` `all` (Titular): solo propios / con otro autor | 1 / 1 + 1 sobre `getActor`, 1 tx | Excepción de C-ARC1 (EJP-ARC-H1, PERF3) |
| Archivados `ownExercise` `own` (Profesional) | 1 sobre `getActor`, 1 tx | PERF3 |
| `createPlanTemplate` (3 ejercicios, uno «Solo yo») | 7 (6 en la tx) / 1 tx | Techo 7 (PERF4) |
| `getTemplatePrefill`: autor / tercero con el privado de otro | 8 / 10, 1 tx | +2 exacto (EJP-TPL-H2) |
| `createPlan` desde plantilla (2 sesiones) y `p.createPlan.20` | 38 (37 en la tx) / 1 tx | ≤ 60 en 1 tx (PERF4; +1 en CF6d QF-LK: la primitiva del archivo son 2 sentencias) |
| `loadConfiguracionPage` Titular / Profesional, con 1 y con 12 versiones de la multa | 43 / 3 tx y 7 / 1 tx, iguales | 0 sentencias del historial (PERF5) |
| `getAbsenceFeeRuleHistory` («Ver cambios»), consultorio y profesional | 1 tx · 1 sentencia sobre el gate | C-MH1 (PERF5) |

- La biblioteca CLINICA cuesta 16 para un Profesional y la del fixture de volumen 14: son 2 lecturas de relaciones por id
  (Tag / Condition) que Prisma omite cuando la relación viene vacía, no CF6 (EJP-PERF-2). Por eso la comparación contra
  `pf.json` va en `loaders.perf`.
- Reportes: `[CF6-RC-S4]` (a) sigue en 1 tx / 4 sentencias; `[REP-B1]` ≤ 5 tx y ≤ 4 por bloque. Configuración: `[PF2-d]`
  Titular 3 tx · 45, ADMIN 1 · 22, Profesional 1 · 8, exactos en su techo de BC3.
- Gate ZG de CF6a: 7 archivos de perf, 76 verdes; `compare.ts` sin regresiones fuera de umbral (91 escenarios, 61 nuevos);
  `agendaPayloadBytes` 327.633 ≤ 400.000. Bundle: `/agenda` 179,9/180 (0,1 kB de margen; CF6b lo midió y quedó igual, ver
  «CF6b»), `/biblioteca` 154,2 (+1,3 %), `/biblioteca/[slug]` 143, `/configuracion` 146,3.

## CF6b · seña y multa del plan (18-nov-2026, PSM-PERF y ZG)

`tests/perf/cf6-psm.perf.test.ts` (`[CF6-PSM-PERF1..8]`): símbolos reales con `getActor()` real; solo se mockean la
cookie, `next/cache`, el rate-limit y la red de MP (la atiende el fake de T5). Medido sobre `0008c8e`, Docker local, rol
app; sentencias sin `BEGIN`/`COMMIT` ni `set_config`, con `getActor`. Cada número es el techo fijado.

```bash
PERF_OUT_DIR=<dir> npm run test:perf -- cf6-psm
PERF_OUT_DIR=<dir> npm run test:perf -- plans && npx tsx tests/perf/compare.ts <dir>
```

| Qué | Medido | Regla (C-PSM15) |
|---|---|---|
| `loadConfiguracionPage` Titular / Profesional, con y sin 4 versiones de la regla del plan | 43 / 3 tx y 7 / 1 tx, iguales | +0 (PERF1); `[PF2-d]` sigue 45 / 22 / 8 |
| Cerrar un turno de plan con cargo posible: la pregunta / «Cobrar» | 9 / 19 (1 y 2 tx) | Turno suelto con multa de BC3: 10 / 20. El de plan cuesta **1 menos** (la regla viene en los hechos); techo +2 (PERF2) |
| Cerrar un turno de plan sin foto | 12 / 2 tx, sin pregunta | — |
| `toggleBilling` (`setBookingCopagoPaid`): plan con foto y seña PENDING, plan sin foto, turno suelto | 8 / 1 tx en los tres | +0, techo 12 (PERF3, `[AS-1c]` 11) |
| `createPlanInTx` (10 sesiones con turno): con regla y seña / con regla sin precio / sin foto | **35** / 34 / 34, 1 tx (CF6d QF-LK +1) | La seña +1 exacto; techo 60 (PERF4, `[CF6-PSM-PLAN9]`) |
| `p.createPlan.20` (`plans.perf`, sin regla) | 37 en la tx / 38 (desde CF6d; 36 / 37 en CF6b) | +1 de QF-LK (ZA-2 de CF6a cerrado); la lectura de la regla no suma una sentencia propia (B.0.5 estimaba 38) |
| Seña a mano: cobrar (3 turnos → 2 asignaciones, 1 PAID) / anular / perdonar | 20 / 17 / 9, 1 tx cada uno | = `[CF6-PSM-DEP12]` (PERF5). Cobrar crece +1 por asignación y +1 por turno que queda PAID |
| Webhook de un pago del plan con la seña PENDING (ruta real + MP falso) | 25 / 5 tx | Sin seña: 23 / 5 tx. **+2** = UPDATE … RETURNING a PAID(ONLINE) + audit (PERF6) |
| `getPlanPaymentPanel`: sin foto / con foto sin seña / con la seña PENDING | 8 / 8 / 11, 1 tx | +3 con la seña PENDING (fila + sesiones + turnos, PSM-PAYR-D2; PERF7) |
| `getPlanPolicyForPlan` | 2 / 1 tx | Abrir el panel de un plan sin foto (todos los anteriores a CF6b) = 2 actions, 10 sentencias, 2 tx (W3-REV-8, PSM-PERF-1: aceptado) |
| `getBookingFees` (sección del cargo): plan con cargo / «Generar cargo» | 3 / 3, 1 tx | Suelto: 3 / 4. Nuevo: 1 action diferida al abrir un turno de plan ausente o cancelado (PERF8); first load +0 |
| `applyPlanPolicyRule` | 6 con `getActor` | `UPDATE … RETURNING` (W2-REV-5, `[CF6-PSM-ZF1-10]`) |
| `lockPlanMoneyInTx` | 4 | 3 → 4: el paso 3 (`PlanDeposit FOR UPDATE`, C-PSM12) |

**Bundle (ZG de CF6b, `next build` en copia aislada + `perf:bundle`, 0 rutas pasadas).**

| Ruta | CF6a | CF6b | Techo |
|---|---|---|---|
| `/agenda` | 179,9 | **179,9** | 180 |
| `/pacientes/[id]` | 176,1 | 176,2 | 180 |
| `/planes` | 167,6 | 167,6 | 180 |
| `/configuracion` | 146,3 | 146,4 | 180 |
| `/reportes` | 141,1 | 141,2 | — (decisión ZG-1 de CZ) |
| Portal (máx., `/portal/ajustes`) | 115,7 | 115,7 | 125 |
| `/portal/c/[slug]/pagos` · Inicio | 109,7 · — | 110,7 · 109,6 (medido en PSM-E2E) | 125 |
| `/tv` | 117,3 | 117,4 | 125 |
| Turnero | — | 124,2 | 135 |

- Todo lo nuevo de PSM en el cliente va en chunks diferidos (tarjeta de Configuración, panel del plan, sección del cargo,
  hoja del portal) o en server components (portal). Los rótulos del plan los arma el server (B.0.5). `[AUS-U1-8]` cubre los
  módulos de PSM y `[CF6-PSM-U-AG3]` congela los imports de `fee-section`. Las subas de 0,5-1,5 % parejas contra
  `bundle-baseline.json` son del chunk común (ZG-7 de CF6a), no de un módulo de PSM.
- **`/agenda` sigue a ≤ 0,1 kB del techo (ZG-1).** ZF1 sumó `PLAN_COVERED_LABEL` y una condición a `lib/booking-collect.ts`
  (first load) y no lo movió del décimo; por eso la constante está copiada y no importa `plan-payment-logic`. Lo próximo que
  entre a su first load tiene que restar antes de sumar.
- Gate ZG de CF6b: 8 archivos de perf, 84 verdes; `compare.ts` sin regresiones fuera de umbral (118 escenarios, 88 nuevos);
  `agendaPayloadBytes` 327.633 ≤ 400.000; ningún `tests/perf/*.json` sin seguimiento.

## CF6c · supresión a pedido y legales (18-nov-2026, ZG)

Sin suite de perf propia: la supresión es una acción de Plataforma, rara y manual, y el aviso de legales corre por tandas
de 40. Lo que se midió en las sesiones (Docker local, `EXPLAIN ANALYZE`; el Docker no es representativo del volumen):

| Qué | Medido | Nota |
|---|---|---|
| Paso 6 de la supresión (fichas de la cuenta) | Seq Scan de `Patient`, 0,047 ms con 9 fichas | El `OR` con `portalUnlinkedUserId` (sin índice) impide el BitmapOr; lineal en las fichas de **toda** la base (~1 µs/fila). Sin migración en CF6c; si crece, índice parcial `Patient("portalUnlinkedUserId") WHERE NOT NULL` (P0C-H20, SUP-ERASE-H7, ARC-PERF-5) |
| Paso 8 (audit del consultorio que cita la ficha) | Seq Scan del `AuditEvent` del consultorio, 0,16 ms con 286 filas | Con 10⁵ filas por consultorio, ~100-300 ms por ficha borrada, dentro del timeout de 30 s (latente: con el flag apagado el paso 8 no corre) |
| Alcance (C-SUP3) | 7 tablas sin índice que empiece por `patientId` | EXISTS por `patientId` en todos los consultorios (SUP-SCOPE-H2); aceptable con pocas fichas por cuenta |
| Plataforma › Legales (`getLegalNoticeStatus`) | Seq scan de `PlatformAuditEvent` por `action` / `payload->>'version'` | Página de consulta ocasional del superadmin; la entrega usa el índice `(entity, entityId, createdAt)` de `EmailLog` (LEG-UI-H3) |
| Aviso de legales | 40 mails en serie por tanda | Con 429 de Resend van al reintento a los 10 min (LEG-NOTICE-H1) |

**Bundle (ZG de CF6c, gate final de CF6: `next build` en copia aislada + `perf:bundle`, 0 rutas pasadas).**

| Ruta | CF6b | CF6c | Techo |
|---|---|---|---|
| `/agenda` | 179,9 | **179,9** | 180 |
| `/portal/ajustes` (máx. del portal) | 115,7 | 117,4 (+2,4 %) | 125 |
| `/portal/incorporacion` | 102,4 (base) | **111,5** (+8,9 %; base regrabada a mano) | 125 |
| Públicas (máx., `/forgot`) | — | 115,2 | 120 |
| `/signup` · `/invite/[token]` · `/login` · `/contacto` | — | 114,1 · 107,5 · 106,6 · 107,9 | 120 |
| `/terminos` · `/privacidad` · `/privacidad/confirmar` | — | 100,7 · 100,7 · 104,3 | 120 |
| Turnero (`/c/[slug]/booking`) | 124,2 | 124,2 | 135 |
| `/plataforma/mensajes/[id]` | 134,6 (base) | 143,4 (+6,5 %) | 180 |
| `/plataforma/usuarios/[id]` · `/plataforma/legales` | — | 142,4 · 135,8 | 180 |
| Plataforma (máx., `/plataforma/consultorios`) | — | 156,7 | 180 |

- **`/portal/incorporacion` +8,9 %:** la página suma la hoja de baja con la casilla de supresión (`DeleteAccount`) y la
  re-aceptación (`LegalUpdateForm`), INT-W2-D2. ZG regrabó **solo** esa línea de `scripts/bundle-baseline.json`
  (`--write-baseline` regraba las 117 y esconde el resto). `/plataforma/mensajes/[id]` (+6,5 %, la tarjeta «Supresión de
  datos» estática, sin zod) sigue con la base vieja, debajo del ratchet del 10 % (ZG-4).
- **La casilla de las altas** (`LegalAcceptCheckbox`) suma ≈ 0,4 kB gz con `draft` (C-LEG5 se evalúa en runtime;
  `NEXT_SUBPROCESSORS` y el texto del v2 no entran, LEG-PUB-H1). Las rutas `/proxima` caen en el grupo `public` (P0C-12).
- **`/agenda` sigue a ≤ 0,1 kB del techo (ZG-3):** CF6c no tocó su first load.
- Gate ZG de CF6c: `tests/perf` 84 verdes; `compare.ts` sin regresiones fuera de umbral (118 escenarios, 88 nuevos);
  `agendaPayloadBytes` 327.633 ≤ 400.000; ningún `tests/perf/*.json` sin seguimiento.

## CF6d · nota del consultorio, import y superficies públicas (18-nov-2026, QF-* y ZG)

Lo que se midió en las sesiones (Docker local; los presupuestos de sentencias son tests, no estimaciones):

| Qué | Medido | Nota |
|---|---|---|
| `lockPlanPatientReadingArchive` (QF-LK) | 1 → **2** sentencias | Advisory y después la ficha `FOR KEY SHARE` (ZA-2 de CF6a); `p.createPlan.20` 37 en la tx, `ejp.createPlan.fromTemplate` 37, `psm.createPlan.*` 35 / 34 / 34; techos en 60 sin moverse (`[CF6-CZP-PLAN4]` 1 → 2) |
| Foto de la subida con «Ya importado» (`existingSnapshotSql`, QF-STG2) | 28-198 ms la sentencia con 6.000 fichas + 6.000 filas APPLIED (app); 34-54 owner; 50-63 service; +0 sentencias | CTE `prev` materializado + mapa `jsonb` vía InitPlan: el acceso a `PatientImportRow` siempre con loops 1, con cualquier estadística. La `LATERAL` del contrato elegía a veces el índice de M33b recorrido entero por paciente (1,4 s con 6.000; con ANALYZE pasó el timeout de 5 s) y un `LEFT JOIN` al CTE dio 4,0-4,2 s (INT-W2-H1, QF-STG2-D1). `[CF6D-STG3]`, techo 2 s por sentencia y la subida real ≤ 3 s |
| Re-mapeo con notas (QF-STG) | +1 sentencia (el `findMany` de las notas, solo con `replace: true`) | La subida inicial, +0 |
| `summary.ready` (barra de confirmar, QF-ACT) | +1 sentencia, solo en DRAFT | Agrupa por unidad en SQL y reduce en `readyCountsFrom` |
| Commit con nota (QF-COMMIT) | hasta +1 INSERT de audit por paciente con nota (≤ 250 por tramo) | Sin caso de perf con nota en todas las filas (QF-COMMIT-H2); `[IMP-COMMIT10]` (6.231 filas, sin notas) igual |
| Perfil con la nota (`pf2-profile-budget`, QF-PAT) | +1 sentencia **solo con sello** (`Membership JOIN UserProfile`): admin 14 → 15, basic 7 → 8, full 28 → 29 | `FULL_PROFILE_STATEMENTS` sigue en 42 |
| «Mi perfil» en Configuración (`pf2-config-budget`, QF-PRF) | +1 solo para quien no atiende: `[PF2-d]` Titular 45, ADMIN 22 → **23**, Profesional 8 | El perfil propio se lee para todo miembro |
| Alta del portal precargada (QF-PORT) | +1 sentencia como máximo | `SELECT … JOIN "Tenant" … LIMIT 2` |

**Bundle (ZG de CF6d, gate final de CF6 + CF6d: `next build` en copia aislada + `perf:bundle`, 117 rutas, 0 pasadas).**

| Ruta | CF6c | CF6d | Techo |
|---|---|---|---|
| `/agenda` | 179,9 | **179,9** (+0) | 180 |
| `/pacientes/[id]` | 176,2 (base 175,2) | **178,1** (+1,7 % sobre la base; regrabada a mano) | 180 |
| `/pacientes/importar/[batchId]` | 156,2 (base) | **164,6** (+5,4 %; regrabada a mano) | 180 |
| `/dashboard` | — | 159,4 (+0,2 %: `my-profile-href` en `ProfileMenu`) | 180 |
| `/configuracion` | 146,4 | 146,5 | 180 |
| Portal (máx., `/portal/ajustes`) | 117,4 | 117,4 | 125 |
| Públicas (máx., `/forgot`) · `/[slug]` | 115,2 · 100,9 | 115,1 · 101,6 | 120 |
| Turnero (`/c/[slug]/booking`) | 124,2 | 124,3 | 135 |
| Plataforma (máx.) · `/tv` | 156,7 · 117,4 | 156,7 · 117,4 | 180 · 125 |

- **`/pacientes/[id]` quedó a 1,9 kB del techo (ZG-2)** y `/agenda` a 0,1: lo próximo que entre al first load de esas rutas
  tiene que restar antes (o bajarse con `dynamic`). La nota entra estática (`office-note.tsx`: texto y botón); su Drawer, la
  action y `useSaveAction` van por `next/dynamic` (QF-UP-D1). `/agenda` no importa nada de la nota (`[CF6D-UP2]`).
- **`/pacientes/importar/[batchId]` +8,4 kB:** «Ya importados», «No importar» por fila, la nota por fila con su Drawer
  (`Drawer` + `FormField` + `use-focus-trap` estáticos) y «Aplicar a todas». Si crece otros ~3 kB, `RowNoteDrawer` por
  `next/dynamic` como en el perfil (W3-REV-10).
- **Superficies públicas (C-QF-PUB):** solo CSS y markup, 0 kB de JS nuevo (turnero +0,1, sede server component).
- **Baseline:** ZG regrabó **solo** esas dos líneas de `scripts/bundle-baseline.json` (sin `--write-baseline`, techos sin
  tocar). Siguen con la base vieja, debajo del ratchet del 10 % y sin cambios de CF6d que las expliquen (ZG-3):
  `/plataforma/mensajes/[id]` +6,5 % (la tarjeta de supresión de CF6c), `/suspendido` +3,9 % (ninguno de sus imports
  directos cambió desde `635d6b3`) y `/portal/ajustes` +2,4 %. Regrabarlas con su motivo cuando se toquen.
- Gate ZG de CF6d: `tests/perf` 8 archivos, 84 verdes; `compare.ts` sin regresiones fuera de umbral (118 escenarios, 88
  nuevos); `agendaPayloadBytes` 327.633 ≤ 400.000; ningún `tests/perf/*.json` sin seguimiento.

## Qué confirman o refutan estos números (hallazgos de la auditoría del 23-sep)

| Hallazgo | Veredicto con datos | Destino |
|---|---|---|
| `runwithrls-interactive-tx-per-read` (P) | **Confirmado.** Una tx interactiva por lectura: 15 tx en el dashboard, 14 en el perfil y 9 en la agenda. Con un pool chico todo se serializa, y una query lenta tira P2028 al resto | ✅ **PF2** en las lecturas de página: dashboard 2, perfil 3, agenda 3, configuración 3 ([§PF2](#pf2--una-tx-por-loader--actor-memoizado-16-oct-2026-cierre-pf-z)). Write-paths de turnos → C (D-PF4) |
| `bulk-writes-one-tx-per-row` / `write-paths-tx-secuenciales` | **Confirmado.** `createBooking` abre 7 tx para 1 turno; el batch, 23 tx para 20 turnos, en serie | C1 (y el motor de Planes de B lo hace en 1 tx) |
| `agenda-loads-full-patient-directory` | **Confirmado.** `listPatients()` sola cuesta más wall-clock (135 ms) que los turnos de la semana (69 ms) con 1.000 pacientes, y hace un Seq Scan de Booking. Crece con el directorio | ✅ **PF2-c**: `/agenda` ya no lo lee (deep-link por id) |
| **NUEVO** `session-exercise-count-full-scan` | El `_count` de ejercicios por sesión del perfil (`getPatientProgramsLite`, **retirada en ES3**; PF-Z: el lector nuevo `lib/plans-read-internal.ts:114` sigue con `_count: { exercises }`, falta medir si el plan es el mismo) agrega la tabla `SessionExercise` **entera** (de todos los tenants), con RLS fila por fila, antes de filtrar: 250-380 ms con 24k filas. **Crece con el tamaño de la plataforma**, no del paciente | C1 |
| `missing-fk-indexes` (`Coverage.patientId`) | **Confirmado** en el plan de la suma de "OS percibido": Seq Scan de `Coverage` por cada turno | ✅ **PF-M (M10)**: `Coverage_patientId_idx` + 12 índices más ([§PF-M](#pf-m--m10-perf_fk_indexes-16-oct-2026)) |
| Dashboard ~1 s | **Refutado como problema de prod:** era un artefacto de estadísticas vacías (sin `ANALYZE` el planner arrancaba por los 10k turnos). Con estadísticas reales, 43 ms. Queda como lección: después de imports masivos, correr `ANALYZE` | — |
| `service-channel-direct-url-pool-prod` (P) | Sin medir: depende del `DATABASE_URL` real de Vercel (tarea A0a del dueño). El test de pool da el mecanismo | A0a → C1 |

## Bundle (JS inicial gzip por ruta: raíz + layouts + página)

Lo mide `node scripts/check-bundle-budget.mjs` sobre la salida de `next build` (`--explain <ruta>` lista los chunks y
marca framer-motion / zod / @supabase / react-dom; `npm run perf:bundle:baseline` regraba). Presupuesto por grupo en
`scripts/bundle-groups.mjs`; sale 1 si una ruta excede o crece > 10 % sobre `scripts/bundle-baseline.json`.

**Bloqueantes:** públicas ≤ 120, turnero ≤ 135, portal ≤ 125 (desde F-Z, 15-oct), **onboarding ≤ 160, Plataforma ≤ 180
y workspace ≤ 180 desde PF1-Z (16-oct, D-PF-B)** y **display (`/tv`) ≤ 125 desde TV-1c (22-oct)**
(`scripts/bundle-groups.mjs:45`, match `/^\/tv(\/|$)/`). Baseline regrabado en PF1-Z y en el cierre DIR-Z/MB-Z (16-oct,
con el build de producción del gate). Los topes **por ruta** del workspace (`/agenda`, `/sala`, `/configuracion`) son del
plan, no del script: el script solo frena el techo del grupo y el +10 % sobre el baseline.

### T6/T7 · TV, WhatsApp y suscripción (22/23-oct-2026, TV-I / INT / ZF3)

Medido con el **build seguro** (env local explícito, nunca el `.env` del repo: [TESTING «Build local»](TESTING.md)) +
`check-bundle-budget.mjs`. Techos de §26.10 (lo de T5 re-basado a lo medido con margen de +0,2 por ruta del workspace).

| Ruta | Antes (cierre T5) | T6/T7 | Tope de §26.10 |
|---|---|---|---|
| `/tv` (nueva, grupo display) | — | **113,9** | ≤ 125 (bloqueante) |
| `/c/[slug]/booking` (turnero) | 114,1 | **113,7** | ≤ 115 (INT midió 115,9; ZF2/ZF3 sacaron `phone-e164` y bajaron el flag) |
| `/pagar/[token]` | 98,7 | 98,9 | ≤ 120 |
| `/portal` | — | 103,6 | ≤ 125 |
| `/configuracion` | 141,6 | **142,0** | ≤ 141,8 — **excede 0,2** |
| `/sala` | 155,4 | **156,1** | ≤ 155,6 — **excede 0,5** |
| `/agenda` | 171,9 | **172,4** | ≤ 172,1 — **excede 0,3** |

- **Dónde está el exceso.** `/configuracion`: en el chunk de la página (`configuracion-client`), no en Facturación ni en
  WhatsApp (los paneles ya son `dynamic`). `/sala`: el botón «Pantallas» y su contexto; diferirlo entero ahorra 0,2-0,3
  netos, no alcanza. `/agenda`: lo que sumaron al first load WA-U2 (badge «Confirmó» / «Pidió cancelar» en la card) y WA-S7
  (cable `rp`), sin desglose por chunk; el copy y la sección de WhatsApp del drawer no están en el first load (guard
  `agenda-first-load-guard`). **Recomendación:** re-basar los tres a lo
  medido (decide Martin, AUDIT `t6t7-bundle-rebase`).
- **`/tv`** lleva zod (≈ 12,9 kB) por `lib/reception-displays-types.ts:14` (el schema strict del feed). Se puede separar si
  el grupo display se acerca al techo.
- **Fuera del first load:** el simulador de Meta y el de MP (HTML en `/api/*/fake/*`, 0 kB), el drawer de «Pantallas»,
  la pestaña WhatsApp de Configuración (un chunk), la sección WhatsApp del drawer del turno (`import()`) y Plataforma →
  WhatsApp.

**Sentencias.**
- **WhatsApp en `off` = 0 extra.** El hook post-commit corta antes del `import()`
  (`lib/booking-events-internal.ts:103-107`): `createBooking` y el resto de los write paths cuestan lo mismo que antes de T6
  (`tests/integration/wa-s2-hook.test.ts:145`, con control de que el contador sí ve las sentencias con el modo prendido).
  La agenda: `off` → 0 queries extra, prendido → +1 (`tests/integration/wa-s7-agenda.test.ts:127,142`); `rp` viaja solo
  en los turnos con respuesta vigente.
- **Cron del día 4.** La etapa 4b (`runSaasMpReconcile`) mira ≤ 50 suscripciones (`SAAS_MP_RECONCILE_MAX`,
  `lib/saas-mp-sync-internal.ts:87`) con un GET cada una y un PUT solo si difiere, dentro de ≤ 10 s
  (`lib/saas-billing-internal.ts:1519`) y **fuera** de toda tx; el resto del presupuesto de 45 s del cron diario queda
  igual. Lo fijan `tests/integration/mps-2b-sync.test.ts:269,302` (reloj falso 3/4/5, `limit` con prioridad y corte por
  presupuesto). El cron de WhatsApp es otro (18:00 AR, presupuesto propio de 45 s, `lib/whatsapp/reminders-internal.ts:118`).
- **Pendiente de PF:** los dos escenarios viven en integración; no hay todavía escenario en `tests/perf/` ni en
  `compare.ts` (sumarlos cuando se mida con volumen).

### T5 · cobros online (22-oct-2026, TP-2i / TP-3z / T5-Z)

Medido con `next build` + `check-bundle-budget.mjs` en el gate de T5 (árbol sin `.env*`, regla de FC-4i). Techos de §25.11.

| Ruta | Antes (cierre T4) | T5 | Tope de T5 |
|---|---|---|---|
| `/agenda` | 171,3 | **171,9** | ≤ 171,6 (cierre T4 + 0,3) — **excede 0,3** |
| `/configuracion` | ~141,1 (TP-3a midió +0,4) | 141,6 | ≤ +0,5 |
| `/sala` | 155,0 (T5d) | **155,4** | +0 — **excede 0,4** |
| `/c/[slug]/booking` (turnero) | — (T5d: 115,4) | 114,1 | ≤ 115 (techo 135) |
| `/pagar/[token]` (nueva, grupo public) | — | 98,7 | ≤ 120 |
| `/cobros` (nueva) | — | 150,1 | ≤ 165 (techo 180) |
| `/pacientes/[id]` | ~173 | 173,7 | ≤ 175 |

- **El exceso de `/agenda` y `/sala`** viene de T5e aprobado (badge «Seña» / «Pagado MP» en la card, Lista y Semana;
  sección de plata del drawer diferida; la Sala con la seña real). En T5d la agenda estaba en 171,4 con 0,2 de margen y
  cada chunk diferido nuevo suma ~20 B al runtime de todas las rutas. **Recomendación:** subir el tope a lo medido
  (decide Martin, AUDIT `t5-bundle-agenda-sala`). Pendiente de PF: `tenant-modules-context` duplicado en 3 chunks de
  `/agenda`; `components/ui/button.tsx` importa `next/link` por `ButtonLink` (moverlo a su módulo ahorraría ~8 kB en las
  rutas que usan `Button`).
- **Fuera del first load:** drawer del link, comprobante, sección de plata del turno, paneles de Configuración y el
  simulador (HTML en `/api/mp/fake/*`, 0 kB). `lib/bookings.ts` dejó de arrastrar `payment-links-internal`,
  `online-charge-logic` y `account-client` al first load de `/agenda` (guard `online-payments-first-load-guard`: ≤ 300 B).

**Sentencias.** `listAgendaBookings` +0 (la seña llega por `Booking.onlineDepositCents`, mantenida por trigger, y el cable
suma `od`/`po` solo en las filas con plata online). `toggleBilling` ≤ 12 (11 sin cobros vivos, 12 con link; T5-Z suma 1
solo al cancelar o marcar ausente un turno con cobros vivos). Altas de turnos sin cambio (el cobro del turnero va dentro de
la tx del alta: +1 solo con cobro online). **Dashboard: 31 sentencias en 2 tx** (baseline viejo 45/15): Ingresos pasó de
2 a 1 sentencia con legado + online por `approvedAt` + manual neto de señas (`pf2-dashboard-budget` ≤ 2 tx).
`getPatientTimeline` y el perfil sin cambio.

### T4 · fichas clínicas (19-oct-2026, FC-3i1 / FC-4i / T4-Z)

Medido con `next build` + `check-bundle-budget.mjs` en los integradores (árbol aislado). El número final de cada ruta y
el regrabado del baseline los da el gate FC-ZG.

| Ruta | Antes (cierre T3) | T4 | Tope de T4 |
|---|---|---|---|
| `/pacientes/[id]` | 169,5 | ~173 (FC-3i1: 172,2; ZF3 sumó el composer compacto) | ≤ 175 |
| `/agenda` | 173,1 | ~171 (FC-4i: 171,3) | ≤ cierre de T3 (+0) |
| `/seguimiento/[sessionId]` | — | +58 B (aceptado, FC-3h) | +0 |
| portal | — | +0 de cliente («Documentos» es server) | +0 |

- **Diferidos (no entran al first load):** Tiptap **103 kB gz** en 3 chunks (extensiones sueltas: StarterKit eran
  138,9 kB y su `configure` no lo saca del bundle), mammoth **96 kB gz** (`import()` en `word-reader.ts`), el picker de
  diagnósticos, el menú «⋯», `ShareFichaDialog`, Word, respaldo, `ArchivePatientDialog` y Resumen. Los mide
  `scripts/measure-hc-chunks.mjs` (informativo). docx y react-pdf solo `server-only` (guard `hc-heavy-deps`).
- **Más allá de §24.9:** la HC estática sumaba +29,1 (FC-3d: 192,3). Para entrar en 175, la tarjeta y el composer quedaron
  diferidos **con SSR + precarga** (`hc-ssr-parts.ts`), no solo la timeline. El budget no cuenta esos chunks: el JS total
  antes de interactuar con `/pacientes/[id]` es ~190 kB.
- **Runtime de webpack:** cada chunk diferido nuevo suma ~20 B al runtime de **todas** las rutas. `/agenda` quedó sin
  margen en T4d (173,1 con ~19 B). FC-4i lo recuperó borrando el shim `note-editor-drawer` y reusando `FichaDrawer`.
  Un chunk nuevo hay que medirlo en `/agenda`.
- **Hidratación del perfil:** la hora del hero con reloj de 12 h daba React #425/#422 en cada carga (el SSR se
  descartaba y se re-renderizaba todo). Con `hourCycle: "h23"` (FC-4i) hidrata limpio.

**Sentencias (techos nuevos de T4).** El perfil sigue en **3 tx**. La tx 3 («clinical home»: resumen, primera página SSR
de 10 fichas, candidatos del composer, deep link y documento compartido por `LEFT JOIN LATERAL`) tiene techo de **11
sentencias** (`HOME_TX_STATEMENTS`, `tests/integration/pf2-profile-budget.test.ts:63,185`). `getPatientTimeline` sigue
en ≤ 4 sentencias de datos. Las altas de turnos no cambian (`lib/bookings*.ts` no se tocó). Render: un PDF de 300 fichas
tarda 6-7 s en local, con renders serializados por proceso; en Vercel se mide al final (EXTERNAL-CONFIG §0.11).

### DIR y MB (16-oct-2026, cierre DIR-Z/MB-Z)

`check-bundle-budget.mjs` exit 0, todo dentro del presupuesto y del 10 %; baseline regrabado.

| Grupo | Ruta | PF1-Z | DIR-Z/MB-Z | Presupuesto |
|---|---|---|---|---|
| workspace | `/agenda` | 175,7 | 175,4 | 180 |
| workspace | piso del shell (`/reportes`) | 137,7 | **134,9** | 180 |
| workspace | `/sala` | 157,2 | 155,2 | 180 |
| workspace | `/cuenta/perfil-publico` (nueva, DIR-3d) | — | 125,6 | 180 |
| plataforma | máx. `/plataforma/consultorios` · `/plataforma/directorio` (nueva) | 159,7 | 157,5 · 135,3 | 180 |
| públicas | `/profesionales`, `/profesionales/[nombreId]`, `/consultorios/[slug]` (nuevas) | — | 98,1 | 120 (meta ≤ 100) |
| públicas | máx. `/forgot` | 116,3 | 109,7 | 120 |
| turnero | máx. `/c/[slug]/booking` | 118,6 | 112,8 | 135 |
| portal | máx. `/portal/vincular` | 109,1 | 102,6 | 125 |
| onboarding | `/onboarding` | 153 | 147 | 160 |

- **`cn` sin `twMerge`** (fixer de bundle de MB): `lib/cn.ts` quedó en `clsx` solo (el árbol no tenía clases de
  Tailwind en conflicto que `twMerge` resolviera; verificado con los mismos inputs). Sacó tailwind-merge (6,7 kB gz) del
  piso de todas las rutas: `/agenda` 180,6 → 174,5 en ese momento, shell 137,7 → 134,6 (hoy 134,9). La dependencia
  sigue en `package.json` sin usos: sacarla pide `npm install` para regenerar el lockfile (si no, `npm ci` de Vercel
  falla), así que queda para una tanda con instalación.
- **Directorio:** las 3 rutas son server components sin JS propio (98,1 = el piso público). La barra inferior y el
  registro del SW suman < 2 kB al workspace y nada a públicas/turnero/portal (MB-D5).
- **CLS de la agenda (integrador MB-Z):** el 0,16-0,18 a 360/390 en Semana/Lista/Recepción no era el chunk de la vista
  sino toda la página re-renderizada en el cliente: el `setT` urgente del effect de `TweaksProvider` llegaba al Suspense
  de `agenda/loading.tsx` todavía deshidratado y React 18 descartaba el HTML del server (visto con un MutationObserver:
  `.agendaRoot` borrado y recreado). Con la hidratación de Apariencia en `startTransition` (y sin update si no cambió
  nada) mide **0** en las 6 combinaciones y en el drawer; `/dashboard`, `/pacientes`, `/sala` y `/configuracion` a 390
  también 0.

### PF1 (16-oct-2026): antes = baseline de ES4 (`ff858db`), después = PF1-Z

| Grupo | Ruta | Antes | Después | Δ | Presupuesto |
|---|---|---|---|---|---|
| workspace | `/agenda` | 226,7 | 175,7 | −51,0 | 180 |
| workspace | `/seguimiento/[sessionId]` | 210,9 | 171,8 | −39,1 | 180 |
| workspace | `/pacientes/[id]` | 227,3 | 171,7 | −55,6 | 180 |
| workspace | `/planes/[discipline]` | 201,4 | 170,6 | −30,8 | 180 |
| workspace | `/planes` | 201,4 | 170,6 | −30,8 | 180 |
| workspace | `/sala` | 230,7 | 157,2 | −73,5 | 180 |
| workspace | `/pacientes` | 198,8 | 153,7 | −45,1 | 180 |
| workspace | `/diagnostico` | 196,2 | 152,4 | −43,8 | 180 |
| workspace | `/biblioteca` | 198,4 | 150,9 | −47,5 | 180 |
| workspace | `/terapia-manual` | 198,4 | 150,9 | −47,5 | 180 |
| workspace | `/dashboard` | 195,7 | 148,5 | −47,2 | 180 |
| workspace | `/configuracion` | 260,6 | 140,7 | −119,9 | 180 |
| workspace | `/pacientes/[id]/imprimir` | 184,5 | 138 | −46,5 | 180 |
| workspace | `/seguimiento` | 184,2 | 138 | −46,2 | 180 |
| workspace | `/biblioteca/[slug]` | 184,2 | 137,8 | −46,4 | 180 |
| workspace | `/reportes` | 184,2 | 137,7 | −46,5 | 180 |
| workspace | `/cuenta/seguridad` | 128,4 | 132,4 | +4,0 | 180 |
| plataforma | máx. `/plataforma/consultorios` (`/suscripcion` 167,1 → 159) | 159,9 | 159,7 | −0,2 | 180 |
| onboarding | `/onboarding` | 148,7 | 153 | +4,3 | 160 |
| turnero | máx. `/c/[slug]/booking` | 116,6 | 118,6 | +2,0 | 135 |
| portal | máx. `/portal/vincular` | 107,4 | 109,1 | +1,7 | 125 |
| públicas | máx. `/forgot` | 110,8 | 116,3 | +5,5 | 120 |

- **Piso del shell de `(app)`** (`/reportes`, página vacía): 184,2 → **137,7**. El brief pedía ~130-135: quedan
  react-dom 52,5, el runtime de Next 31,3, el layout 9, framer (`m` + `AnimatePresence`, sin features) 8,4,
  tailwind-merge 6,7 y el resto del shell. (tailwind-merge salió del shell en MB-Z: ver «DIR y MB» abajo.)
- **Qué lo bajó:** PF1.0 (shell sin framer completo ni zod, paneles diferidos, primitivas con portal), PF1.1/PF1.2
  (`motion.` → `m.` en todo el árbol, ⌘K/Apariencia/drawers/caras de Recepción con `next/dynamic`) y en PF1-Z: zod
  fuera del cliente en los módulos compartidos (D-PF5: `bookings-schemas`, `availability-actions-schemas`,
  `preferences-schemas`, `clinical-notes-schemas` con `server-only`; `time-blocks-window` y
  `plans-deeplink-params` sin zod), Semana/Lista de la agenda y el control de avisos del menú «Vista» con
  `next/dynamic`, y `LazyMotion strict`.
- **Metas:** `/dashboard` ≤ 160 ✓ (148,5) · `/configuracion` ≤ 170 ✓ (140,7) · `/sala` ≤ 165 ✓ (157,2) · onboarding
  ≤ 160 ✓ · Plataforma ≤ 180 ✓ · workspace ≤ 180 ✓ (máx. `/agenda` 175,7).
- **Zod que sigue en el cliente (12,9 kB, chunk compartido):** `/seguimiento/[sessionId]` y `/planes*` (vía
  `planDeepLinkHref` de `lib/plans-deeplink.ts`, que valida el prefill con zod) y Plataforma (formularios de
  `/plataforma/consultorios`, a propósito). Entran en 180; sacarlos es C (no D-PF5).
- **Públicas subieron 1-5 kB** en PF1 (`/forgot` +5,5) sin pasar el presupuesto ni el 10 %: queda anotado para PF-Z.
