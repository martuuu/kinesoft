# KineSoft — Architecture

Multi-tenant SaaS for Argentinian kinesiologists / physical therapists. The
single live client is a kinesiólogo-osteópata (high clinical expertise). The
product is built in 3 stages — see [ROADMAP.md](ROADMAP.md) (MVP base →
diagnosis guide → local AI).

## Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 14.2.35 (App Router, RSC + server actions) — patched from 14.2.18 in A3b (CVE-2025-29927 and later) |
| Language | TypeScript (`strict`, **not** `noUnusedLocals`) |
| ORM / DB | Prisma 5.22 · PostgreSQL |
| Hosting | Vercel (region `gru1`) · Supabase (Postgres + Auth + Storage) |
| Auth | Supabase Auth (email/password + Google OAuth) |
| Payments | Mercado Pago: cobros online con la cuenta de cada profesional o del consultorio (OAuth, ADR-026) + checkout legado (`Payment`, apagado) |
| Styling | Tailwind + CSS variables · framer-motion |
| Rate limit | Upstash Redis (prod) / in-memory (dev and fallback) — `lib/rate-limit.ts` |
| Errors | Sentry `@sentry/nextjs` 11.1.0 — server/edge only, no-op without `SENTRY_DSN` (ADR-002) |

## Multi-tenancy (the spine)

Every domain table carries `tenantId`. Two layers of isolation:

1. **App layer (primary gate).** Every mutating server action and
   authenticated route calls `getActor()` (`lib/session.ts`) → returns
   `Actor { tenantId, practitionerId, userId }` or throws. All queries filter
   by `actor.tenantId`. The `kine_tenant` cookie (value = tenantId since IAM)
   selects the active tenant and is honoured only if it points to a *usable*
   `Membership` (accepted, not suspended; `practitionerId` is null for
   non-clinical roles — see §Identidad y acceso, ADR-008). `middleware.ts` strips
   client-supplied `x-tenant-slug`/`x-tenant-id` headers (anti-smuggling).
2. **RLS (real backstop since Ronda 4).**
   `prisma/migrations/20260725120000_rls_policies/migration.sql` is the single
   source of truth (`prisma/migrations/policies.sql` is now just a redirect
   stub): ENABLE + FORCE ROW LEVEL SECURITY on **26 tables** (17 original + 7
   added in Ola B2 + the 2 split-policy catalog tables). Later migrations carry
   their own policies in the same file (e.g. B-pre's `catalog_global` and
   `agenda_foundations`); since B-pre the guard parses **every**
   `migrations/*/migration.sql`, not just this one. Direct-`tenantId`
   tables get a generated `tenantId = app_current_tenant_id()` policy; tables
   that reach tenancy through a parent get `EXISTS`-subquery policies
   (`Coverage`/`EmergencyContact` → `Patient`, `Payment` → `Booking`,
   `Session` → `TreatmentProgram`, `SessionExercise`, `EvaScore`); `Tenant`
   gets self read + update. The catalog tables `Condition`/`Exercise` get
   **split policies** — read = `tenantId IS NULL` (global) OR own, write = own
   only, so a tenant can never mutate the global catalog.
   `runWithRls(tenantId, fn)` (`lib/rls.ts`) sets the **transaction-local**
   `app.current_tenant_id` GUC (mandatory: Supavisor pools in transaction
   mode); `withTenantDb(tenantId, db, fn)` threads a caller's `tx` or opens a
   fresh one, so shared helpers work standalone or nested.
   **Adoption is wholesale** — ~23 Actor-facing `lib/*` modules run their reads
   and writes inside a wrap, and `scripts/guard-tenant-isolation.mjs` fails the
   build if a model gains `tenantId` without a policy (plus a soft report of
   unwrapped `prisma.<model>` calls).
   **Locally RLS actually evaluates**: the app connects as `kinesoft_app`
   (`NOSUPERUSER NOBYPASSRLS`, created by `prisma/roles.local.sql`) while
   `DIRECT_URL` stays on the owner for migrations, and
   `tests/integration/rls-isolation.test.ts` is green
   (`npm run test:integration`, gated on `RLS_IT=1`).
   **Residual (owner task, prod only):** Supabase still connects with a
   BYPASSRLS role. Until `prisma/roles.supabase.sql` is run and prod's
   `DATABASE_URL` flips to `kinesoft_app`, RLS is inert **in production** and
   the app-layer `tenantId` filter is the only gate there. See AUDIT.md
   (Ronda 4) + EXTERNAL-CONFIG.md §3.

**Patient visibility — two axes since BC2 (ADR-046).** `lib/visibility.ts`
(`patientAccessFor` / `bulkPatientAccess`, N patients in a constant number of
statements) decides **patient DATA**: `full` (contact, coverage, birth date,
address, bookings, operate them, write OWN clinical record) for the clinical
Titular/co-titular, `sharedPatientView`, the assigned practitioner, a
non-cancelled booking with me and a live `ClinicalAccessGrant` towards me;
`admin` for every member without `clinical.read`; otherwise `basic` (name,
DNI, next appointment; PHI nulled at the projection). **`full` never opens
someone else's clinical record:** each record (note, file, summary, plan
notes, session notes, booking text) is visible to its author, their
custodian and whoever the author shared it with, resolved by
`lib/clinical-visibility-internal.ts` (`loadClinicalScope`, one statement).
`PatientShare` is frozen (M32). **Basic = view only** (30-sep-2026): every
write on a patient requires `full`, server-side; guest bookings stay operable.
Matrix in SECURITY.md §1.1.

## Server-side conventions

- **`"use server"` files** (`lib/bookings.ts`, `lib/patients.ts`, …): every
  export must be `async` (they're RPC endpoints). Types/constants live in
  sibling `*-types.ts` / `*-constants.ts` so client components import them
  without dragging the server module.
- **`server-only` helpers** (`lib/billing-internal.ts`,
  `lib/insurers-internal.ts`, `lib/public-booking-internal.ts`,
  `lib/notifications-internal.ts`, `lib/bookings-export-internal.ts`,
  `lib/patients-export-internal.ts`): internal functions that must NOT be
  exposed as RPC. Marked with `import "server-only"`. The two exports moved
  here in A2 because, as `"use server"` exports, they were callable as RPC and
  skipped their route's rate-limit and range cap; the route is now the only
  door.
- **Audit**: every PHI read/write writes an `AuditEvent` (`lib/audit.ts` +
  the read-audit extension). File-download URL minting is audited too.

## Modules added in Bloque A2/A3 (30-sep-2026)

Pure logic lives outside `"use server"` files so it can be unit-tested
(AGENTS.md §3). The ones other code must reuse instead of re-implementing:

| Module | What it owns |
| --- | --- |
| `lib/booking-capacity.ts` | **Capacity contract.** `isHoldingCapacity(b, now)`: every non-cancelled booking holds its slot except a public reservation that is PENDING + UNPAID/FAILED and older than 25 min (`PUBLIC_HOLD_CAPACITY_MS` = the 15-min payment window `PENDING_PUBLIC_HOLD_MS` + 10 min of confirmation grace; was 30 min until CF4, D-CF4-11). `isLapsedPublicHold` marks those rows as non-existent for every staff/portal read (`lib/booking-visibility.ts`). `isPublicReservation({idempotencyKey, patientId})` decides "public" **by the key** (`pub:<tenant>:<uuid>` or the pre-A2 `<tenant>:<prof>:<ISO>:<patientId>`); when in doubt it holds. Also `overlapBlocks`, `patientDayStatus`. Pure, `now` injected. Used by the availability engine (`lib/availability/*`, B-pre), create/update/batch, the public booking and the MP webhook. AUDIT §5.18 |
| `lib/public-booking-slots.ts` | `buildPublicSlots` / `checkPublicSlot`: the public grid — the same check on list and on submit. Since B-pre a stable-signature wrapper over the engine (`buildSlots` + `workingRanges`: per-practitioner ranges, exceptions, blocks; 45-min step, lead `minLeadMinutes ?? 60`, only PUBLIC + enabled services) |
| `lib/bookings-export-internal.ts` · `lib/patients-export-internal.ts` | ICS and CSV exports (`server-only`, basic rows masked, CSV audited) |
| `lib/csv.ts` | `csvCell`/`csvRow` + `neutralizeFormula` (`= + - @`, TAB/CR) against CSV injection |
| `lib/client-ip.ts` | `clientIp(headers)`: the single place that reads the client IP (replaced 8 copies) |
| `lib/safe-next.ts` | `safeNext` / `safeNextFromUrl` (own paths only) + `isAllowedOrigin` for auth POSTs. Pure, edge-safe |
| `lib/recovery-cookie.ts` | signed `ks_recovery` cookie (`<userId>.<exp>.<hmac>`, 15 min) set by `/auth/confirm` and required by the reset |
| `lib/supabase/cookie-options.ts` | Supabase cookie flags (httpOnly, secure in prod, lax) |
| `lib/redact.ts` | PII/secret redaction by key and by value; used by `lib/logger.ts` and Sentry's `beforeSend*` |
| `lib/observability-config.ts` | Sentry options (env, sample rate, redaction hooks); `null` without DSN |
| `lib/agenda-filters.ts` | agenda visibility toggles (cancelled / no-show), hidden counts, localStorage key per user, "Pendiente de pago · vencida" state |
| `lib/form-dirty.ts` + `components/ui/use-form-dirty.ts` | dirty-check of uncontrolled forms (snapshot vs current) for the Drawer guard |
| `components/ui/money-input.tsx` + `parseMoneyInput`/`formatMoneyInput` (`lib/format.ts`) | **the** control for typed ARS amounts: text + `inputMode="decimal"`, integer cents, string math (no float), invalid text blocks submit. Replaced every `type=number` money input |
| `Drawer` `dirty` / `dirtyMessage` (`components/ui/drawer.tsx`) | Esc / backdrop / X ask for confirmation when the form is dirty; `ConfirmDialog` stops Esc in the capture phase so it doesn't close the drawer below |
| `PlanDialogShell` (`components/planes/plan-edit-dialogs.tsx:276`, ES3) | `Modal` and `Drawer` of the design system **do not use a portal**: inside the booking drawer (framer-motion `transform`) a `position: fixed` child is pinned to the panel, and `Modal` (z 40) rendered under the drawer (z 46). The shell portals to `document.body` at z 60 (below `ConfirmDialog`, z 80), stops Esc in capture and reuses the Drawer's dirty-guard copy. Use it for a dialog that opens from inside a drawer |

## Modules added in Planes ES1 (04-oct-2026)

| Module | What it owns |
| --- | --- |
| `lib/sessions-internal.ts` (`server-only`) | **The only door to close and reopen a plan session**: `completeSessionInTx` (doesn't gate, doesn't touch Booking, doesn't autocomplete; `'booking'` writes only `completedAt`) and `reopenSessionIfUntouchedInTx`. Seguimiento uses it today; the agenda sync (ES2b) reuses it. PLANES C8 |
| `lib/storage-internal.ts` (`server-only`) | Supabase Storage via the **service role** only (upload / sign / remove, `{ error }` checked, fails closed without the env). `lib/files.ts` and exercise media go through it |
| `lib/exercise-media-internal.ts` (`server-only`) | `signExerciseMedia(mediaId)`: signs the key stored in the row, never a client key |
| `lib/patient-access-internal.ts` · `lib/programs.ts` | `hcAccessError` moved out of `patients.ts`. `lib/programs.ts` only keeps `setProgramStatus`, `deleteProgram` and `deleteSession` (no app callers since ES3; retirement pending Martin's decision, recommended EV1). `createProgram`/`updateProgram` were retired in ES3 (S27a) |
| `lib/booking-field-access.ts` · `lib/plan-lock.ts` · `lockCapacityMany` | field rule for bookings; plan-patient lock and one-statement capacity locks (PLANES C2) |
| `lib/availability/plan.ts` · `lib/plan-schedule.ts` · `lib/plan-pricing.ts` · `lib/plan-display.ts` · `loadAvailabilityInputsForDays` | pure plan engine, schedule v1, money and display, and the per-day loader. Consumed by the ES2b engine (below) |
| `lib/plans-dedupe*.ts` + `scripts/plans-dedupe-session-index.ts` | pre-M1 dedupe of `Session(programId, index)` (MIGRACIONES-RUNBOOK §2.3) |

## Módulos de Planes ES2b (07-oct-2026, commit `58ec36f`)

Todo server. Desde ES3 la UI llama directo a estos módulos y las altas legacy (`createProgram`, `updateProgram`,
`assignDiagnosisAndCreateProgram`, `applyPlanTemplate`, `addCustomSession`) se retiraron (S27a/S27b). Firmas en [PLANES.md §4 C8](PLANES.md); orden de locks en
ADR-004. Regla común: los `*InTx` **no gatean ni emiten**; el export `"use server"` gatea (`assertPlan*InTx`), corre
la tx con `withTxConflictRetry` y después del commit llama una vez a `afterBookingsCommitted(refs)`.

| Módulo | Qué es |
| --- | --- |
| `lib/bookings-core.ts` (`server-only`) | **Core de turnos** extraído de `lib/bookings.ts` (S07c, S12): gate de la Secretaria y `bookingFieldAccess` **adentro** de `applyBookingUpdateInTx` (así "mover", "este y los siguientes" y la sincronía no lo saltean), `validateBookingRefsInTx`, `buildBookingCreateData` (nunca escribe el vínculo), sincronía turno→sesión (`syncPlanSessionAfterBookingWriteInTx`, I3, reactivación, `planStampData`). Devuelve outcomes, nunca tira por stale ni emite. Copys en `lib/bookings-constants.ts` |
| `lib/booking-events-internal.ts` (`server-only`) | `afterBookingsCommitted(tenantId, refs, opts?)`: único post-commit de un write-path que toca `Booking`. Revalida días y dashboard (salvo `invalidateCaches:false`) y **después publica** los refs en el canal realtime (SV; firma intacta, C-SV3); `refs: []` no publica. CF4 (ADR-039, enmienda aditiva): `ref.notify` + `opts.by` → paso 4 de push por evento, en paralelo con WhatsApp. `afterAvailabilityCommitted(tenantId, {practitionerId, day: string\|null}, opts?)` para candado y bloqueos (`day:null` = varios días, 1 aviso). Nunca tira. Ver §Sala de Espera realtime |
| `lib/plans.ts` + `lib/plans-engine-internal.ts` + `lib/plans-load-internal.ts` | **Motor**: `previewPlan`/`createPlan`; primitivas `previewProgramRowsInTx` → `reclassifyOrThrowStaleInTx` → `commitPlanRowsInTx` (modos `create`/`generate`/`replan`/`add`), `createPlanInTx` (con hook `clinicalCase` para Diagnóstico), `validatePlanRefsInTx` (la FK `locationId`/`practitionerId`/`serviceId` es simple: validar contra el tenant es obligatorio). Keys `plan:<generationId>:<index>`. Solo `createPlanInTx` gatea |
| `lib/plans-read.ts` (+ `-internal`, `-types`) | Lecturas: `listPlans`, `getPlanDetail`/`getPlanHistory` (solo full), `getPatientPlans`, `getPatientPlanBalances` (saldo P7 en el server), `listSchedulablePlanSessions` (allowlist sin título). Devuelven `PlanReadResult<T>` |
| `lib/plans-lifecycle.ts` (+ `-internal`, `-state` puro) | Estados (D7: futuros impagos cancelar/mantener), `updatePlanDetails` (título y notas, CAS), `archivePlan`, `restoreProgram`; L9 (archivar paciente → pausa sus planes) |
| `lib/plans-move.ts` (+ `-internal`) | "Este y los siguientes" (`movePlanSeries`, `plans.schedule`) y re-planificar desde la sesión N (`replanPlan`, `plans.manage`) |
| `lib/plans-edit.ts` (+ `-internal`, `lib/plan-pricing-internal.ts`) | Agregar/archivar/restaurar sesiones, reprecio C5 de dos ramas con CAS por fila, renovar la autorización de la OS |
| `lib/plans-adopt.ts` (+ `-internal`) | Generar turnos de sesiones pendientes (`plans.schedule`), vincular un turno suelto, adoptar una serie, sacar del plan |
| `lib/plan-invariants-internal.ts` | **Verificador** I1-I8: `assertProgramInvariantsInTx` al final de cada tx del motor (3 sentencias); una violación tira `ProgramInvariantViolation` (rollback + Sentry). No corre en los write-paths de turnos sueltos |
| `lib/agenda-plan-projection-internal.ts` | Proyección C9 de la agenda (chip, ordinal, "Fuera de plan"): queries planas, sin módulo `planes` = neutra sin queries, nunca la autorización de la OS |
| `lib/plan-authz-internal.ts` · `lib/plan-predicates.ts` · `lib/plans-schemas.ts` · `lib/plans-types.ts` | Gates de Planes; predicados Prisma únicos ("sin turno", vivo, vinculado, adoptable, con pago); zod; tipos re-exportados de `lib/availability/plan.ts` (una sola fuente) |
| `lib/diagnosis-internal.ts` | `createPlanFromDiagnosis` por el motor (caso + diagnóstico + plan + turnos en una tx) y la rampa por fase. La superficie RPC de `lib/diagnosis.ts` es una **lista blanca** testeada (`tests/integration/plans-doors-diagnosis-authz.test.ts:206-215`): un export nuevo es una RPC pública |
| `lib/patient-search.ts` (P2-FX1) | `searchPatientsForBooking`: buscador del `PatientPicker` de la agenda (nombre + DNI, sin gate de módulo). El picker elige con `source` (`components/patients/patient-picker-search.ts`) |
| `lib/services-discipline.ts` | Disciplina sugerida de un servicio desde las especialidades (puro) |

## Módulos de Planes ES3 (08-oct-2026, commit `ad50059`)

UI de Planes sobre el motor de ES2b. Contratos en [PLANES.md §4 C9/C10/C13](PLANES.md); decisiones en PLANES §11.

| Módulo | Qué es |
| --- | --- |
| `lib/plans-deeplink.ts` | **Único parser** de los deep-links C10 (zod, `prefill` ≤ 2 kB, tab `planes` con alias `plan`). `PlanEditorPrefill` sin texto libre: sin `authorization` |
| `lib/agenda-highlight.ts` · `lib/agenda-client-state.ts` | Resaltado de la agenda (`AgendaHighlight`: servicio / plan / sueltos; resalta, no filtra) y filtros extensibles `AgendaFilters` `{practitionerIds, locationId, roomId}` + `AGENDA_FILTER_DIMENSIONS` (`roomId` lo sumó SR sin rehacer el modelo, `:239-298`) |
| `components/agenda/agenda-utils.ts` (`compactPlanFields` / `expandPlanFields`) | DTO compacto C9 en el cable: omite los neutros y la disciplina del servicio sale del catálogo en el cliente |
| `components/planes/plan-editor-drawer.tsx` · `plan-form.tsx` · `lib/plan-editor-state.ts` | **Editor único** (Drawer 600 px, modos `create`/`generate`/`replan`) para las 4 puertas; estado puro testeable. Lo monta una vez el shell del perfil y lo abren Diagnóstico, `/planes` y la agenda por deep-link |
| `components/planes/plan-preview-table.tsx` | "Revisá los turnos" (C13): estados, resoluciones, stale y ordinal (`ordinalOf`). La reusan el editor, los diálogos y el modal de Seguimiento |
| `components/seguimiento/schedule-session-modal.tsx` | "Agendar" una sesión sin turno: modal de **una fila** sobre `previewGeneratePlanBookings`/`generatePlanBookings` (sin montar el editor) |
| `lib/plan-templates.ts` (+ `-types`) | CRUD de plantillas (CAS opcional, autor o admin, módulo `plantillas`) y `getTemplatePrefill` para el editor |
| `lib/dashboard-revenue.ts` · `getRevenue` (`lib/dashboard.ts`) · `updateDashboardPrefs` (`lib/preferences.ts:158`) | Ingresos reales (S14r): MP + copagos manuales por `copagoPaidAt` + OS aparte por `insurerPaidAt`; Mes/Semana en `UserPreferences.dashboardPrefs` (M3a). Desde SR, por rol (SR-D5I, ver §Salas) y en **una** tx (`loadRevenue`, `lib/dashboard.ts:642`) |
| `components/planes/plan-balance.tsx` · `plan-booking-groups.ts` | Turnos y Facturación agrupados por plan con el saldo del server |
| `components/patients/archive-patient-dialog.tsx` | Diálogo L9 (archivar paciente → pausar/cancelar planes) |

## Salas (SR, 08-oct-2026, commit `5811ea2`)

Corrida SR sobre `ad50059`, planning en el plan vigente §17 + §17.5. Antes solo había sedes y nada impedía que dos
profesionales usaran el mismo lugar a la misma hora. **Un consultorio sin salas cargadas ve todo igual que antes**
(markup de la agenda idéntico byte a byte, 0 statements nuevos en create/update/batch/agenda). Aplica a General y
Kinesiología sin módulo nuevo ([VERTICALES.md](VERTICALES.md)).

**Plan (GA WEB-0E, decisión de Martin del 19-nov-2026, D-GA-14):** el módulo `salas` rige **desde Consultorio** en las
dos verticales (`CONSULTORIO_UP` de `lib/tenant-modules.ts`; con PL-2f había sido de Clínica/Libre). La sala de espera
(`salaEspera`: `/sala`, Recepción, «Llamar», avisos de llegada, TV) sigue en Clínica/Libre: son módulos aparte y ningún
gate de uno mira al otro. Sin `salas` (Individual, o revocado por Plataforma) las salas «duermen» (PL-D7). Sin migración.

### Modelo (M4 `20261009120000_rooms`)

```
Location ──< Room (kind CONSULTORIO|BOX|GIMNASIO|SALA, capacity 1..50, active, sortOrder)
               ▲
               ├── PractitionerSchedule.roomId?  (NO ACTION)  "AP atiende en el Consultorio 1 los lunes 9-13"
               ├── Booking.roomId?               (RESTRICT)   CHECK Booking_room_location_check: sala ⇒ sede
               └── TimeBlock.roomId?             (CASCADE)    CHECK TimeBlock_room_scope_check: sede y sin profesional
ScheduleException.ranges[].roomId?  (solo zod, sin DDL)
```

- `Room` con RLS ENABLE + FORCE + `Room_tenant_isolation`; sin GRANT (DEFAULT PRIVILEGES). FK `(locationId, tenantId)`
  → `Location_id_tenantId_key` (índice nuevo, destino de la FK compuesta).
- Las tres columnas `roomId` llevan FKs compuestas `(roomId, tenantId)` (misma empresa) y `(roomId, locationId)` (misma
  sede): una sala de otra sede o de otro consultorio no entra ni por RPC (las FK saltean RLS). RESTRICT y NO ACTION se
  chequean igual al final de la sentencia.
- Quien cambia `Booking.locationId` recalcula o limpia `roomId` en el **mismo UPDATE**; si no, 23503.
- Índice parcial `Room_locationId_name_active_key` (`lower(btrim(name))` WHERE `active`): no se expresa en Prisma y
  no se borra si `migrate dev` lo propone. Drift aceptado documentado en el SQL y en `schema.prisma` («SR M4: DRIFT
  ACEPTADO», `prisma/schema.prisma:1736`).

### Reglas (SR-D1..D9 + §17.5)

| # | Regla | Dónde |
|---|---|---|
| SR-D1 | `capacity` = **profesionales a la vez**, no pacientes (el cupo de pacientes sigue en `Service.maxConcurrent`). El mismo profesional **no ocupa su sala dos veces**: `roomOccupancyAt` lo excluye; si no, un kine con varios pacientes chocaría consigo mismo | `lib/availability/rooms.ts:107-140` |
| SR-D2 | Forzar sala (`allowRoomConflict`) **no es sobreturno**: no marca `isOverbooked` ni escribe `[SOBRETURNO]`. Copy "Asignar igual" / "Agendar igual" / "Moverlo igual (sala ocupada)" | `lib/bookings-core.ts:1395,1712` · `lib/booking-force-flags.ts:36,83` |
| SR-D3 | Planes, "este y los siguientes" y el turnero **estampan** la sala (`defaultRoomFor`; archivada → sin sala) y **no** chequean ocupación ni toman clave de sala. La barrera es la validación de Configuración. `rescheduleSession` y las ediciones sueltas sí chequean | `lib/plans-engine-internal.ts` · `lib/public-booking.ts` |
| SR-D4 | En Configuración, choque **duro** entre plantillas de profesionales distintos (con la vigencia de cada franja); contra excepciones futuras, solo aviso | `lib/room-schedule-validate.ts:172` · `lib/practitioner-schedule.ts` |
| §17.5 | **Bloquear sala** entra en SR: `TimeBlock.roomId`, alcance "Una sala" del candado. Para la ocupación cuenta como sala llena (`room-busy` con `blocked: {reason}`), con aviso y forzado | `lib/time-blocks.ts:189-209` · `lib/booking-rooms-internal.ts:193` |
| SR-D6 | Sala ⇒ sede explícita (CHECK). Con sala y sede null se estampa la principal | M4 · `lib/bookings-core.ts` |
| SR-D7 | El batch omite las fechas con sala ocupada salvo forzar (casilla aparte); re-cuenta bajo lock | `lib/bookings.ts` |
| SR-D8 | `archiveRoom` se niega con franjas vigentes, turnos futuros o excepciones futuras; los **bloqueos** futuros no bloquean: se borran (soft delete) en la misma tx | `lib/rooms.ts:276` |
| SR-D9 | Nombre único por sede entre las activas (índice parcial) → `fieldErrors.name` | M4 · `lib/rooms.ts` |

- **Sala por defecto:** el turno toma la sala de la franja que lo contiene (`defaultRoomFor`, `lib/availability/rooms.ts:54`,
  sobre franjas **crudas** con `roomRangesFor`, no `scheduledRanges`: §5.27 no cambia). Sala archivada → sin sala.
- **Elegir sala no cambia la sede:** una sala de otra sede → `bad-room` (`BAD_ROOM_ERROR`, `lib/bookings-constants.ts:57`).
  La sede no se cambia desde el drawer.
- **Un bloqueo de sala NUNCA es "todos".** Antes `practitionerId` null = "todo el equipo"; un bloqueo de sala también
  tiene `practitionerId` null (por CHECK), así que **todo lector de `TimeBlock` excluye `roomId`**: `liveBlocksInTx`
  (`lib/bookings-core.ts:534-550`, `roomId: null`; el gate encontró que bloqueaba a todos los profesionales), el
  loader (separa `roomBlocks`), `listTimeBlocks`, `removeDayLock` y el reuso del candado (`NOT_ROOM_BLOCK`,
  `lib/time-blocks-schemas.ts:201`). Un lector nuevo de `TimeBlock` suma ese filtro.
- **Ocupación** (`lib/booking-rooms-internal.ts`, `server-only`): `lockActiveRoomInTx` (`:63`), `countRoomOverlapsInTx`
  (`:193`, **una** sentencia UNION ALL turnos + bloqueos) y `loadRoomBookingsInTx` (`:242`, el batch la carga una vez).
  Lookback `ROOM_LOOKBACK_MIN = 480` (`:23`) = el máximo de `Service.durationMin`; el de cupo sigue en 240. Con 240, un
  turno de 6 h de otro profesional no contaba (revisión (a)).
- **Locks:** enmienda C2 (1b) en ADR-004.
- **Ingresos por rol (SR-D5I) y Facturación (SR-D4F)** entraron en la misma corrida: ver [SECURITY.md §16](SECURITY.md).

### Módulos

| Módulo | Qué es |
| --- | --- |
| `lib/rooms.ts` (+ `-types`, `-constants`, `-schemas`) | CRUD de salas: `listRooms` (`:111`), `listRoomOptions` (`:156`, bootstrap de la agenda, solo activas de sedes activas), `createRoom`/`updateRoom`/`archiveRoom`/`restoreRoom` con `schedule.configure` + sedes exclusivo + `auditInTx` |
| `lib/availability/rooms.ts` | Motor puro: `defaultRoomFor`, `roomOccupancyAt`, `roomAssignmentsFor` ("Asignada: AP 9–13" de la vista "Por sala") |
| `lib/booking-rooms-internal.ts` | Ocupación y validación de sala dentro de la tx (arriba) |
| `lib/room-schedule-validate.ts` | Validación pura entre profesionales (`roomScheduleConflicts`), la usan el server y el editor de horarios |
| `lib/agenda-layout-rooms.ts` | Layout puro de "Por sala" (`buildRoomColumns`, `:137`). **Módulo aparte por bundle:** `agenda-layout.ts` está en el first load de `/agenda` y webpack no separa un módulo por export (~0,83 kB gz). Solo lo importan `room-day-panel.tsx`, `room-day-view.tsx` y tests; **`agenda-layout.ts` no lo re-exporta** (hay test); los helpers comunes se importan de `agenda-layout.ts`, no se duplican |
| `components/agenda/views/room-day-panel.tsx` · `room-day-view.tsx` · `day-columns-grid.tsx` | Vista "Por sala" con `dynamic()` (`agenda-client.tsx:123`); el shell `DayColumnsGrid` se comparte con "Por profesional" (su test quedó intacto) |
| `components/agenda/room-filter.tsx` | Filtro de sala (radiogroup, "Sin sala", solo con ≥ 2 salas en el alcance), `dynamic()` |
| `components/configuracion/panels/rooms-section.tsx` | Configuración › Sedes › Salas, `dynamic()` al abrir (`locations-panel.tsx:47`) |
| `components/agenda/booking-drawer/room-row.tsx` | Fila Sala del drawer ("Cambiar" con `canOperate`, "Asignar igual" por `useConfirm`) |

### Agenda

- **El filtro de sala es del cliente** (`applyAgendaFilters`, dimensión `roomId` en `lib/agenda-client-state.ts:296`),
  igual que la sede: `listAgendaBookings` ya trae la semana entera y mandar `roomId` al server sumaría un viaje por
  cada cambio de chip. Persiste en `agendaPrefs.roomId` (se limpia al cambiar de sede; null se omite del blob).
- **"Por sala" no aplica el filtro de profesionales** y oculta los chips (`agenda-client.tsx:551,817`): con un chip
  puesto, una sala ocupada por otro profesional se veía libre y la Secretaria forzaba sin ver por qué (revisión (b) M2).
  "Asignada:" usa todos los profesionales (`roomPractitionerById`, `:445`). Con "Todas las sedes" usa la sede
  principal y lo dice; "Sin sala" se filtra a la sede del alcance.
- El bootstrap (`app/(app)/agenda/page.tsx:65`) carga `listRoomOptions` aparte de `listAgendaBookings` (que no suma
  queries). Un turno con sala fuera del catálogo se muestra "Sala archivada".
- SV publica `roomId` y `prev.roomId` de cada `BookingChangeRef` en el mensaje realtime (§Sala de Espera realtime).

## Sala de Espera realtime (SV, 13/14-oct-2026)

Corrida SV sobre `5811ea2` (planning en el plan vigente §18; decisiones SV-D1..D16; contratos C-SV1..10). Antes,
Recepción no se actualizaba entre usuarios: la Secretaria marcaba «Llegó» y el profesional no se enteraba. Ahora todo
cambio de turno commiteado se publica **una vez, después del commit, sin PHI**, y llega a las pestañas del consultorio
en < 1 s; `/sala` es el tablero compartido con el estado nuevo **«Llamado»**; hay avisos «Llegó» / «Pase …». Con
`REALTIME_DRIVER=off` (default) la app es idéntica a SR. Decisión de transporte en **ADR-006**; seguridad en
[SECURITY.md §17](SECURITY.md); consola en [EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md).

### Flujo

```
action → runWithRls (commit) → afterBookingsCommitted(tenantId, refs)
   → revalidateTag (si corresponde) → await publishBookingChanges  (1 POST, tope 1,5 s, breaker, nunca tira)
   → Supabase Broadcast privado  tenant:<id>:agenda
   → RealtimeProvider (zod, coalesce 250 ms) → cada vista re-pide con SUS actions → diff → animación / aviso
```

- **Driver** (`REALTIME_DRIVER`, `lib/env.ts`): `off` (nada) · `local` (bus en memoria `globalThis` + SSE
  `/api/realtime/local`, solo dev; prohibido en Production) · `supabase` (POST a `/realtime/v1/api/broadcast` con la
  service key; el browser se suscribe con un token HS256 de 10 min que acuña `mintRealtimeToken`).
- **Mensaje** (C-SV2, sin PHI): `{v:1, kind: booking|reception|called|availability, bookingId?, practitionerId, day
  (AR), roomId?, prev?, at}`. Más de 20 en un commit → colapso por `(practitionerId, day)`, después por profesional con
  `day:null`, y con más de 20 profesionales a **un solo** mensaje `{practitionerId:null, day:null}` (SV-D10).
- **Hook** (`lib/booking-events-internal.ts`): antes de SV, `invalidateCaches:false` hacía early return y Recepción
  «llegó» no emitía; ahora el flag solo apaga la invalidación. Se invalida **antes** de publicar (el refetch que
  dispara el evento no puede leer cache viejo).
- **Write-paths cableados en SV** (antes no pasaban por el hook): turnero (alta y hold vencido reemplazado), webhook de
  MP (emite **siempre que escribió `Booking`**, incluido `amount_mismatch` sobre un turno impago que pasa a FAILED;
  replay no; desde T5 también la rama `?acct=`, ADR-026), candado del día (`applyDayLock` devuelve refs; `afterAvailabilityCommitted` para el
  bloqueo) y alta/baja de bloqueos. Un bloqueo de varios días = 1 aviso con `day:null` + 1 invalidación.
  `guard-realtime` (c) impide un write-path nuevo sin emitir.
- **Mover un turno a otro día AR** limpia `arrivedAt/calledAt/attendingAt` (`lib/bookings-core.ts:1732`): el estado de
  sala es del día, no viaja con el turno.

### Estado «Llamado» (M5, SV-D5)

- `Booking.calledAt` + CHECK `calledAt ⇒ arrivedAt`. Derivación en `lib/reception-state.ts`: `attendingAt` > `calledAt`
  > `arrivedAt` > demorado / por llegar. «Llamar» exige `en-sala` y solo hoy; «Deshacer» desde `llamado` → `en-sala`,
  desde `en-atencion` → `llamado` si hubo llamado. No hay «Volver a llamar». La Secretaria llama en nombre del
  profesional; BILLING no opera.
- Contadores: **«En sala» incluye a los llamados** (todavía no entraron al box) y «Llamados» es ese subconjunto, en
  Recepción y en `/sala` (`lib/sala-board-state.ts:274`).

### Cliente

- `RealtimeProvider` (en `AppShell`, todo el workspace) → `useRealtime(): {state, subscribe, onResync, resync}`. Con
  `off` no importa nada de realtime-js. `@supabase/realtime-js` entra solo por `import()` dentro de `connect()`
  (guard (e)): no está en ningún first-load. Backoff `min(30 s, 1 s·2^n)` con jitter, refresh del token al 80 % del
  TTL, resync al volver la pestaña / `online` / reconectar, `polling` de 60 s con 2 fallos seguidos u offline.
  `LiveIndicator`: «En vivo» · «Reconectando…» · «Sin conexión en vivo · se actualiza cada 60 s» · oculto con `off`.
  **HF-1b (18-oct):** el hub guarda `diag {step, code, reason}` (indicador con motivo y «Ver detalle»); 3 rechazos de
  auth seguidos estacionan el driver (un intento cada 5 min, o «Reconectar»), sin re-mint en bucle; el `import()` del
  hub se reintenta una vez (`lib/chunk-retry.ts`) y si vuelve a fallar es un deploy nuevo («Hay una versión nueva ·
  Recargá»); con driver `off` o sin hub, polling de 60 s **solo con la pestaña visible** (`createVisiblePoller`).
- **Agenda en vivo** (`agenda-client.tsx` + `lib/agenda-client-state.ts`): `messagesTouchRange` decide si el lote toca
  la semana visible → re-pide `listAgendaBookings` (coalescido, uno en vuelo) → `changedBookingIds` → `k-flash` en las
  `BookingCard` cambiadas por otro (no las propias: `OWN_ACTION_QUIET_MS`); `availability` → `router.refresh()`. El
  drawer guarda `{id, updatedAt}` y deriva el turno de la lista viva (`agenda-client.tsx:313-317`): ve la hora nueva y
  guardar con la versión vieja da stale. Con `off` el markup es el de SR (snapshot) y, desde HF-1b, se re-pide cada
  60 s con la pestaña visible (antes no había polling y la agenda quedaba congelada, H-RT2).
- **Agenda en vivo sin módulo (HF-1a, D-HF1, 18-oct).** El canal es de la agenda, no de la Sala de Espera:
  `realtimeAllowed = !actor.support && caps.has("agenda.reception")` (`lib/realtime-bootstrap.ts`), sin el módulo
  `salaEspera`, así que entra en vivo en **todos los planes** (Individual y Consultorio incluidos); BILLING y soporte no.
  Lo que sigue atado a `salaEspera` tiene su propio gate: `/sala`, «Llamar», la TV y los avisos de llegada
  (`app-shell` monta `ArrivalAlerts` solo con el módulo). «Llegó» / «En atención» y el latido son de todos los planes
  (drawer de HF-2c, `waitingPulse` de HF-2a).
- **`/sala`** (`app/(app)/sala/*`, `components/sala/*`; módulo `salaEspera` + `agenda.reception`, BILLING →
  `/agenda`; solo hoy AR, SV-D8): columnas por profesional o por sala (SV-D13, «Por sala» solo con ≥ 1 sala activa,
  recordado en `agendaPrefs.salaGroupBy`); cada columna es **una `<ul>`** con bandas En atención → Llamado → En sala →
  Demorados → Próximos (≤ 60 min) y «N más tarde», así la card se desliza de banda (`layout`) en vez de remontarse.
  Lee con `listSalaBookings` (proyección sin PHI clínica **en el server**, ventana ≤ 36 h). Banda «Pase María G. ·
  Consultorio 2» `aria-live` 8 s (no mueve el tablero). Con `off`, `/sala` pollea sola cada 60 s y al volver la
  pestaña (`startSalaOffPolling`).
- **Avisos** (`components/providers/arrival-alerts.tsx` + `lib/arrival-alert-state.ts`, SV-D4 enmendada / D9 / D16):
  prefs `agendaPrefs.arrivalAlert` / `.callAlert` (`visual` default, `sound`, `off`). Llegada → el profesional del
  turno, solo con `clinical.read`; llamado → quien tiene `agenda.operateAll` y no es ese profesional. Por diff del
  refetch de hoy, idempotente por `bookingId+arrivedAt/calledAt`; la pestaña que actuó no se auto-avisa
  (`lib/arrival-local-notes.ts`); ≥ 3 en un lote → un toast; tras resync o en polling, sin sonido. En `/sala` el
  llamado no da toast (lo anuncia la banda). Chime WebAudio (`lib/arrival-chime.ts`) y `(1) Llegó …` en el título
  (`lib/tab-title.ts`). La Card «Avisos de la sala de espera» (Configuración → General) se ve aunque el driver esté
  `off`, con una nota.

### Módulos

| Módulo | Qué es |
| --- | --- |
| `lib/realtime-constants.ts` · `lib/realtime-events.ts` | C-SV1/C-SV2, puros y client-safe: topic, topes, `RealtimeAgendaMessageSchema`, `buildRealtimeMessages` (día AR, dedupe, colapso), `availabilityMessage`, `RealtimeBootstrap` |
| `lib/realtime-publisher-internal.ts` (`server-only`) | C-SV4: `publishBookingChanges` / `publishAvailability` por driver; timeout 1,5 s, breaker `{3 fallos, 30 s; 300 s por config}`, log throttled sin secretos; `__setRealtimePublisherForTests` |
| `lib/realtime-local-bus.ts` · `app/api/realtime/local/route.ts` | Driver `local`: bus por tenant en `globalThis` (sobrevive HMR) + SSE con heartbeat 25 s |
| `lib/realtime-token-internal.ts` · `lib/realtime-token.ts` · `lib/realtime-bootstrap.ts` | C-SV5: firma/verificación HS256 con `kid`; action `mintRealtimeToken`; `realtimeBootstrap` / `realtimeAllowed` |
| `lib/realtime-client-{types,state,supabase,local}.ts` | C-SV7: estado puro (coalescer, backoff, poll, refresh, `deriveConnectionState`) y drivers con `deps` inyectables |
| `components/providers/realtime-provider.tsx` · `components/realtime/live-indicator.tsx` | Provider (`createRealtimeHub`) e indicador |
| `lib/sala-board-state.ts` · `lib/sala-bookings.ts` · `components/sala/*` | Tablero puro (bandas, columnas, contadores, `salaActions`, `callAnnouncement`, `diffSala`, polling `off`), lectura con proyección en el server, UI |
| `lib/arrival-alert-state.ts` · `lib/arrival-chime.ts` · `lib/tab-title.ts` · `lib/arrival-local-notes.ts` · `lib/patient-short-name.ts` | Avisos: diff puro y textos, chime, título, notas de la pestaña que actuó, nombre corto único (lo comparten tablero y avisos sin arrastrar deps al bundle del provider) |
| `scripts/guard-realtime.mjs` · `scripts/realtime-verify.ts` | Guards (a)-(e) en `guard:isolation`; verificación V1-V7 en staging |

## Identidad y acceso (IAM, 14-oct-2026)

Bloque IAM del plan vigente §19.4 (olas IAM-0..4, migración **M6** `20261014120000_identity_access`, contratos
C-IAM1..7). Lo motivó el QA de Martin en prod (§19.1): las invitaciones llegaban con la plantilla de Supabase y un link
a `localhost/#access_token`, el `/signup?invite=` no mandaba nada, no existía «Secretario/a» y un kine que aceptaba
otro consultorio quedaba en un bucle de redirecciones. Decisiones de fondo en ADR-007 y ADR-008 (abajo).

**Modelo (M6).** `Practitioner` único por `(tenantId, userId)` (sin el único global); `Membership.disabledAt/
disabledById` (suspensión); `Invitation.revokedAt/revokedById/acceptedByUserId/lastSentAt/sendCount/priorTokens`;
tabla `EmailLog` (`tenantId` nullable, RLS ENABLE + FORCE). Orden para prod en MIGRACIONES-RUNBOOK «M6 en prod».

### Flujos

- **Mails:** todo sale por `sendEmail` (`lib/email/index.ts:138`, nunca tira) con plantillas propias en voseo
  (`lib/email/templates.ts`). Transporte por entorno (`lib/email/transport.ts`): Production con
  `RESEND_API_KEY` + `EMAIL_FROM` → Resend por `fetch`; Production sin key → `log`; Preview → `log` siempre (los
  Preview pegan a la base de prod); dev → `mailpit` con `EMAIL_TRANSPORT=mailpit`. En Production un mail con link a
  localhost sale **`blocked`**. Cada intento deja una fila en `EmailLog` (sink de `lib/email/log.ts`, ver SECURITY §18).
- **Links de acceso:** `issueAccessLink` (`lib/identity/access-link.ts:74`) pide el token a `admin.generateLink`
  (no manda nada) y arma `${APP_URL}/auth/confirm?token_hash&type&next`. `/auth/confirm` (`app/auth/confirm/route.ts`)
  es resistente a escáneres: el GET no canjea, redirige a `/auth/confirm/continuar`, cuyo form hace POST con chequeo
  de origen y recién ahí `verifyOtp`.
- **Invitación del equipo:** `createInvitation`/`resendInvitation`/`regenerateInvitationUrl`/`revokeInvitation`
  (`lib/invitations.ts`) con mail `staff_invite` y link propio `/invite/<token>`. «Reenviar» manda token nuevo y el
  hash anterior pasa a `priorTokens` (el link viejo sigue valiendo); «Generar link nuevo» vacía `priorTokens`;
  «Anular» marca `revokedAt`. `findInvitationByRawToken` (`lib/invitations-internal.ts:44`) busca el vigente o uno de
  `priorTokens`.
- **Activación:** `/invite/<token>` sin sesión → nombre + contraseña → `activateInvitation`
  (`lib/invite-activation-internal.ts:263`): `createUser({ emailConfirm: true })` + perfil + membresía (+ profesional
  con agenda solo si el rol es clínico) + invitación aceptada con CAS, en una tx; si la tx falla compensa con
  `deleteUser`; adopta un usuario «zombie» si `canSafelyDeleteAuthUser`. Con cuenta → «Ya tenés cuenta» → login →
  `acceptInvite` (`app/invite/[token]/accept-action.ts:46`). Las dos puertas usan `joinTenantInTx` (`:163`) y dejan
  la cookie `kine_tenant` en el consultorio recién aceptado.
- **Signup / olvidé / reenviar verificación** (`lib/auth.ts:114,232,279`): `generateLink(signup|recovery)` + mail
  propio, misma respuesta exista o no la cuenta (si existe y está confirmada llega «Ya tenés una cuenta»). El signup
  con `?invite=` redirige a `/invite/<token>`.
- **Acceso a la app:** `getAccessSnapshot` (`lib/session.ts:248`) carga todas las membresías del usuario
  (`loadAccessMemberships`) y decide con la lógica pura de `lib/access-logic.ts` (`isUsableMembership`,
  `chooseActiveTenant`, `resolveAccessState`). Una membresía usable = aceptada, sin `disabledAt` y, si el rol es
  clínico, con `Practitioner` en ese consultorio. Los consultorios rotos se saltean; sin ninguno usable →
  `/sin-acceso` con el motivo (`all_disabled`, `missing_practitioner`, `pending_only`), nunca un bucle. Con 2+ usables
  y la cookie vacía → `/elegir-consultorio` (`decideAppGate`, `lib/onboarding-logic.ts:132`).
- **Sesión verificada única:** `getVerifiedSessionUser()` (`lib/session-user.ts`, `cache()` por request, nunca tira)
  reemplazó los 7 `auth.getUser()` sueltos.
- **Portal:** Google + link por email (`requestPortalLink`, `lib/portal-auth.ts:47`; IAM-D5). El link solo se pide si
  hay una ficha con ese email exacto (`resolvePortalLinkTarget`, `lib/portal-auth-internal.ts`), porque un
  `generateLink(magiclink)` a un email sin cuenta **la crea** (supuesto S4). El vínculo `Patient.userId` lo hace
  `linkPortalPatientsOnSignIn` (`lib/portal-link-internal.ts:113`) al iniciar sesión con email verificado, según el
  `next` (`/portal` o `/portal/c/<slug>`); antes dependía de un `?tenant=` que nadie armaba y no ocurría nunca.
- **Administración del equipo** (OWNER y ADMIN, IAM-D3; `lib/invitations.ts`): `changeMemberRole` (subir a un rol
  clínico crea el `Practitioner` con agenda; bajar con turnos futuros o pacientes asignados se rechaza con conteo),
  `suspendMember`/`reactivateMember` (`Membership.disabledAt`; suspender anula las invitaciones pendientes a ese email;
  nadie suspende al OWNER ni a sí mismo), `sendMemberPasswordReset` (mail `admin_password_reset`, quien lo pide nunca
  ve el link) y `archiveMember` (BC4: archiva y deshabilita, ADR-050; `removeMember` ya no existe). El panel muestra el estado del último envío desde `EmailLog`.

### Roles y `Actor.practitionerId` nullable (IAM-4a)

- Etiquetas únicas en `lib/roles.ts` (`roleLabel` por vertical): Dueño/a, Administrador/a, Kinesiólogo/a (o
  «Profesional» en General), **Secretario/a** (`ASSISTANT`), Facturación (`BILLING`). `CLINICAL_ROLES` = OWNER, ADMIN,
  PRACTITIONER; `PRACTITIONER_FOR_ALL_ROLES = false` (`lib/roles.ts:100`).
- `Actor.practitionerId: string | null` (`lib/session.ts:69`): `null` para Secretaria y Facturación, **aunque** tengan
  una fila `Practitioner` vieja. No son reservables (`bookablePractitionerWhere`, `lib/practitioner-scope.ts:20`) en
  agenda, turnero, disponibilidad ni `createBooking` (IAM-2e/4b); la agenda «Día por profesional» muestra sus turnos
  viejos en una columna «Otros».
- **Trampa que `tsc` no ve:** `{ assignedPractitionerId: actor.practitionerId }` con `null` compila a `IS NULL` y le
  da al no clínico todo lo «sin asignar»; `row.x === actor.practitionerId` da `null === null`. Por eso:
  `ownPatientsWhere` (`lib/practitioner-scope.ts:69`, sin profesional = condición imposible), `isActorPractitioner`
  (`:79`), `revenueScopeFor`, `canManageBlocksFor` y `requireActorPractitionerId` (`lib/session.ts:116`, 403 en
  write-paths clínicos). El guard `tests/unit/actor-practitioner-guard.test.ts` prohíbe usar `actor.practitionerId`
  crudo como valor de un `where`, en `===`/`!==` contra algo que no sea `null` o en SQL crudo.

### Módulos nuevos

| Módulo | Qué es |
| --- | --- |
| `lib/email/{types,transport,resend,mailpit,templates,index}.ts` | C-IAM1: tipos, matriz de transporte (pura), Resend y Mailpit por `fetch`, 8 plantillas con `escapeHtml`, `sendEmail` (nunca tira), `registerEmailSink`, `__setEmailTransportForTests` |
| `lib/email/log.ts` | Sink → `EmailLog` (se auto-registra al importarse: cada emisor hace `import "@/lib/email/log"`); `toHash`, `toMasked`, `linkHost` |
| `lib/identity/auth-admin.ts` | C-IAM3: `AuthAdminPort` (`createUser`, `deleteUser`, `updateUserById`, `getUser`, `findUserByEmail`, `generateLink`), nunca tira, errores tipados; único lugar con `auth.admin.*`; `__setAuthAdminForTests` |
| `lib/identity/access-link.ts` | `buildConfirmUrl` + `issueAccessLink`: token de GoTrue, link propio a `/auth/confirm`, log solo del host |
| `lib/email-match.ts` | C-IAM4: `normalizeEmail`, `escapeLike`, `emailEqualsFilter`, `sameEmail` (match exacto, ver SECURITY §18) |
| `lib/roles.ts` | C-IAM2: etiquetas y descripciones por vertical, `CLINICAL_ROLES`, `isClinicalRole`, `INVITABLE_ROLES` |
| `lib/access-logic.ts` | Puro: `isUsableMembership`, `chooseActiveTenant`, `resolveAccessState`, `invitationStatus`, `canSafelyDeleteAuthUser` |
| `lib/practitioner-scope.ts` | Fragmentos Prisma puros: `bookablePractitionerWhere`, `ownPatientsWhere`, `isActorPractitioner` |
| `lib/active-tenant-cookie.ts` | Nombre y opciones de `kine_tenant` (valor = tenantId) |
| `lib/session-user.ts` | `getVerifiedSessionUser()`: el único `auth.getUser()` de la app |
| `lib/tenant-choice.ts` · `lib/tenant-switch.ts` | C-IAM7: `getTenantChoiceState`, `setActiveTenant`, `clearActiveTenantCookie`; action `switchTenant` del selector del sidebar (navegación dura) |
| `lib/invitations-internal.ts` | C-IAM5: `findInvitationByRawToken` (vigente o `priorTokens`, por `prismaService`) |
| `lib/invite-activation-internal.ts` | `activateInvitation`, `joinTenantInTx`, `usedAsPortalPatient`, cookie del consultorio aceptado |
| `lib/auth-confirm-internal.ts` | Parámetros y origen del `/auth/confirm` en dos pasos |
| `lib/portal-auth.ts` · `lib/portal-auth-internal.ts` · `lib/portal-link-internal.ts` | Link de ingreso al portal (sin oráculo) y vínculo de fichas al iniciar sesión |
| `app/invite/[token]/*` · `app/sin-acceso` · `app/elegir-consultorio` · `app/auth/confirm/continuar` | Activación/aceptación, pantalla sin acceso, elección de consultorio, paso intermedio anti-escáner |
| `scripts/diagnose-email.ts` · `scripts/diagnose-auth.ts` | Los corre Martin: camino real del mail y contrato del puerto contra Supabase real (EXTERNAL-CONFIG §0.4) |

## Back-office de Plataforma (BO, 14-oct-2026)

Bloque BO del plan vigente §19.5 (olas BO0..BO5, migración **M7** `20261015120000_platform_backoffice`, contratos
C-BO1..C-BO9, defaults BO-D1..D11 de §19.10 y decisión 3 de Martin para el soporte). Commits: BO0 `a02137e` (M7, sola),
BO1 `0d058bb`, BO2 `39299b1`, BO3-A `b97da5b`, BO3 `280c96f`, BO4-BO5 `c60014f`. Lo motivó §19.1: el superadmin
necesitaba un consultorio «casa» para llegar a `/plataforma`, no había forma de dar de alta, suspender ni reparar un
consultorio desde la app, y el plan del tenant no tenía efecto (ni cupos ni vencimiento). Seguridad en
[SECURITY.md §19](SECURITY.md); prod en [MIGRACIONES-RUNBOOK «M7 en prod» y «Deploy de BO»](MIGRACIONES-RUNBOOK.md).

**Modelo (M7).** `Tenant.status` (ACTIVE · SUSPENDED · CLOSED) + `statusChangedAt`/`statusReason`,
`subscriptionStatusChangedAt`, `seatLimitOverride`; `UserProfile.disabledAt/disabledReason` (deshabilitado en toda la
plataforma, distinto de `Membership.disabledAt` de M6); tablas `PlatformAuditEvent` (SERVICE_ONLY), `SupportSession`
(TENANT_READONLY) y `TenantSlugAlias` (SERVICE_ONLY). Las categorías nuevas las clasifica `npm run guard:isolation`.

### ADR-009 — Superadmin sin consultorio (status: ACCEPTED, BO1-A/BO3-A)

- `requirePlatformAdmin(action?)` (`lib/platform-actor.ts:197`) devuelve un `PlatformActor` (`{ userId, email,
  homeTenantId, mfa }`) mirando solo la sesión verificada y el perfil (`getAccessSnapshot`): **no pasa por
  `buildActor`**, así que un superadmin sin consultorio, o con el suyo suspendido, entra igual. `homeTenantId` es una
  referencia para el registro, nunca un permiso.
- Cada clave de acción está en `PLATFORM_ACTION_POLICY` (`lib/platform-actor.ts:54`) con riesgo (`low` · `medium` ·
  `high`) y rate limit por superadmin y acción. Una clave desconocida falla cerrado (`unknown_platform_action`).
- `/plataforma` vive en su grupo de rutas `app/(platform)/**` (misma URL) con `PlatformShell` propio. El layout
  (`app/(platform)/layout.tsx:35`) manda sin sesión a `/login?next=`, contesta **`notFound()`** a quien no es
  superadmin (no revela que la sección existe) y, con MFA en `enforce`, manda a `/plataforma-mfa/*`. El layout es UX:
  la barrera real es la llamada a `requirePlatformAdmin` al principio de **cada export** de `lib/platform-*`, fijada por
  el guard estático `tests/unit/platform-admin-guard.test.ts` (que además prohíbe `find*` de tablas clínicas en esos
  módulos: Plataforma ve consultorios, usuarios y salud, nunca pacientes ni HC).
- `requireSuperAdmin` (`lib/session.ts:595`) queda como alias `@deprecated` **sin llamadores**: el catálogo global
  (`catalog-admin`, `exercises-admin`, `exercise-media`, `tags-admin`) pasó a `requirePlatformAdmin` en BO2-F.

### ADR-010 — Registro de plataforma append-only y doble auditoría (status: ACCEPTED, BO0/BO1-B)

- `PlatformAuditEvent`: `tenantId` nullable (dar superadmin o deshabilitar un usuario no tiene consultorio), FK a
  Tenant RESTRICT, `idempotencyKey` único. Un trigger rechaza UPDATE, DELETE y TRUNCATE **también al owner** (M7,
  `PlatformAuditEvent_append_only` y `_no_truncate`).
- `auditPlatformInTx` (`lib/audit.ts:184`) escribe **las dos filas**: el `platform.*` en el `AuditEvent` del consultorio
  afectado (lo ve el consultorio en su actividad) y la fila global. `auditPlatformGlobalInTx` (`lib/audit.ts:226`) solo
  la global. Las dos devuelven `{ inserted }`: con `idempotencyKey`, un replay no repite el efecto. Van por
  `prismaService.$transaction` (la tabla es SERVICE_ONLY).
- `audit()`/`auditInTx` estampan `supportSessionId` del contexto en el payload (`lib/audit.ts:36-43`): lo que hizo el
  soporte se distingue en el registro del consultorio.

### ADR-011 — Acceso del consultorio calculado (status: ACCEPTED, BO1-A/BO2-D)

- `tenantAccessFor` (`lib/tenant-access.ts:68`, puro) da `full · grace · read_only · suspended · closed` a partir de
  `Tenant.status` + suscripción + fin de prueba (fin del día AR). Trial con más de 7 días → full; últimos 7 → full con
  banda; vencido ≤ 7 días → grace; después → read_only. PAST_DUE ≤ 10 días desde `subscriptionStatusChangedAt` →
  grace, después read_only; CANCELLED → read_only; SUSPENDED/CLOSED → suspended/closed (BO-D1/2/3).
- **Despliegue por flag** `TENANT_ACCESS_ENFORCEMENT` (`lib/env.ts:74`, default **`banner`**, leído en cada llamada,
  `lib/env.ts:266`): `off` = todo full (interruptor de emergencia, ni la suspensión corta); `banner` = solo se avisa lo
  de la suscripción, pero **suspendido y dado de baja se respetan** (desvío aceptado de C-BO1, `effectiveMode`,
  `lib/tenant-access.ts:125`); `enforce` = el modo calculado manda.
- **Solo lectura a nivel transacción:** con el actor en solo lectura, `runWithRls` abre la tx con
  `set_config('transaction_read_only','on',true)` (`lib/rls.ts:68-69`) y traduce el 25006 de Postgres a
  `ReadOnlyModeError` en voseo (`lib/rls.ts:79-80`). Las escrituras fuera de `runWithRls` llaman
  `assertWritable(actor)` (`lib/session.ts:561`). **Leer nunca se bloquea** (HC, Ley 26.529) y el webhook de MP no pasa
  por acá (un pago siempre concilia).
- **Corte de sesión:** `getSessionBlock` (`lib/session.ts:370`) → `/cuenta-desactivada` (usuario deshabilitado, gana
  siempre) o `/suspendido` (consultorio suspendido o dado de baja), pantallas fuera de `(app)` (sin bucle). Turnero,
  check-in del portal y token realtime solo con `publicSurfacesOpen` (`lib/public-booking-internal.ts:61`,
  `lib/portal.ts:244`, `lib/realtime-token.ts`).
- Las actions de agenda y pacientes devuelven el `ReadOnlyModeError` como resultado (`readOnlyFailure`,
  `lib/read-only-result.ts:17`, usado en `lib/bookings.ts` y `lib/patients.ts`); el resto todavía no (AUDIT
  «Hallazgos del bloque BO», `readonly-residual-actions`).

### ADR-012 — Soporte (status: ACCEPTED, BO2-E; decisión 3 de Martin)

- «Entrar como soporte» (`startSupportSession`, `lib/support-session-internal.ts:258`): fila `SupportSession` (motivo
  10-500 caracteres) + cookie firmada `kine_support` = `<sessionId>.<userId>.<hmac>` (HMAC derivado de la service key
  con etiqueta propia, `:65-74`) + doble audit + mail al OWNER con link a Configuración → «Accesos de soporte».
  **Sin vencimiento**: termina con «Salir de soporte» o al cerrar sesión; la cookie lleva `maxAge` de 400 días solo
  para que cerrar el navegador no deje la fila abierta (`:47`). Un índice parcial deja una sesión abierta por
  superadmin. `resolveSupportSession` exige cookie válida del mismo usuario + fila abierta + superadmin vigente.
- Actor sintético en el consultorio destino (rama de soporte de `buildActor`, `lib/session.ts:448-463`):
  `practitionerId` null, capacidades `SUPPORT_CAPS` (`lib/capabilities.ts:131`: las de la Secretaria + Configuración,
  sin `clinical.read`, `plans.manage` ni `billing.manage`), visibilidad de pacientes forzada a la de la Secretaria
  (`lib/visibility.ts:162,207,257`), sin selector de consultorio ni bloqueo de sesión (`app/(app)/layout.tsx:88-110`).
- **Todo en solo lectura salvo Configuración:** el request lleva `readOnly`; `withSupportWritable(name, fn)`
  (`lib/support-writable.ts:95`) habilita la escritura solo si la action está en la allowlist estática
  `SUPPORT_WRITABLE_ACTIONS` (obras sociales, servicios, sedes, salas, horarios, datos del consultorio, turnero,
  usuarios y equipo) y vive en un archivo de `SUPPORT_WRITABLE_FILES` (guard `tests/unit/support-writable.test.ts`).
  Afuera a propósito: `setSharedPatientView` (decide quién ve los datos de los pacientes; desde BC2 no abre HC) y bloqueos de agenda. Si el consultorio está en
  solo lectura por su suscripción (`enforce`), soporte tampoco escribe.
- Rechazados para soporte: exports de agenda, pacientes y consultorio (403) y el realtime (`realtimeAllowed`,
  `lib/realtime-bootstrap.ts:30`). Banda fija (`components/layout/support-banner.tsx`) y lista para el OWNER.

### ADR-013 — Cupos por plan (status: ACCEPTED, BO1-C/BO2-B)

- `PLAN_CATALOG` (`lib/plan-catalog.ts:34`): Free 1 · Base (`STARTER`) 3 · PRO 10 · Enterprise sin tope; trial de 14
  días solo en PRO. `seatLimitOverride` es el «a medida» (CHECK ≥ 1). Ocupan lugar los roles clínicos (OWNER, ADMIN,
  PRACTITIONER, `consumesSeat`); Secretaria y Facturación no.
- El cupo rige al invitar, al subir de rol y al aceptar (`checkSeatForJoinInTx`, `lib/team-internal.ts:269`, con
  `FOR UPDATE` del Tenant antes del CAS de la invitación). Bajar de plan **no saca a nadie**: solo frena a quien no
  entró. Rige también en Configuración y onboarding (un Free no invita a un 2º profesional).
- Los núcleos de equipo son compartidos (`lib/team-internal.ts`, `via: "tenant" | "platform"`): Configuración
  (`lib/invitations.ts`) y Plataforma (`lib/platform-team.ts`) son wrappers delgados; siempre queda un OWNER.

### ADR-014 — MFA de superadmin (status: ACCEPTED, BO4; BO-D6)

- Flag `PLATFORM_MFA_ENFORCEMENT` (`lib/env.ts:86`, `off` por defecto | `enforce`). Con `enforce`, toda llamada a
  `requirePlatformAdmin` exige sesión **AAL2** (TOTP de Supabase, puerto `lib/platform-mfa.ts`), y las acciones `high`
  además una **re-verificación** de los últimos 10 minutos (cookie `kine_platform_reauth`, `lib/platform-reauth.ts:29`).
  La decisión es pura (`decidePlatformMfa`, `lib/platform-mfa-logic.ts`). Con `off` no se consulta GoTrue, salvo en
  `support.start`, que deja `mfa` en el registro.
- Enrolar y verificar en `/plataforma-mfa/{configurar,verificar}`, **fuera** del grupo `(platform)` para no hacer bucle,
  con `requirePlatformAdmin(…, { mfaStep: true })` (solo vale con `mfa.enroll`, `mfa.verify` o sin acción). Funcionan
  con el flag en `off`: así se enrola antes de prender `enforce`.
- `usePlatformAction()` (`components/plataforma/reauth-modal.tsx`) atrapa el error de re-verificación, pide el código
  y reintenta la acción.
- CSP **enforced** solo en `/plataforma/**` y `/plataforma-mfa/**` (`next.config.mjs:141`); el resto sigue Report-Only.

### ADR-015 — Cron, mantenimiento y export (status: ACCEPTED, BO5)

- **Cron** (`vercel.json#crons`, `lib/cron-jobs-internal.ts`): `invitations-expire` 06:00 UTC (**no escribe**: «vencida»
  se deriva de `expiresAt`; deja el conteo en el log), `health-digest` 11:00 UTC (resumen diario de salud a los
  superadmins, solo si hay hallazgos; idempotente por día con `idempotencyKey` en el registro de plataforma) y
  `trial-reminders` 12:00 UTC (09:00 AR; aviso al OWNER a 7/3/1 días y al vencer, una vez por etapa). Auth:
  `Authorization: Bearer CRON_SECRET` en tiempo constante (`lib/cron-auth.ts`; sin secreto → 503 en Production, 401
  fuera). Con mantenimiento prendido los crons responden 200 `skipped` sin correr.
- **Mantenimiento** (`MAINTENANCE_MODE=on` + redeploy): lógica pura en `lib/maintenance.ts`; el middleware reescribe las
  páginas a `/mantenimiento` con 503 + `Retry-After` y los `/api/**` a 503 JSON. Pasan `/api/health` (con
  `x-maintenance: on` y `maintenance: true` en el JSON), `/api/webhooks/**` (MP nunca se corta), `/api/cron/**`,
  assets y la página misma. **Sin bypass para superadmin** (el edge no sabe el rol sin ir a la base).
- **Export del consultorio** (`GET /api/consultorio/export`): un único JSON en streaming (manifest al final), páginas de
  1000 filas por id, columnas por **allowlist** (`EXPORT_FIELDS`, `lib/tenant-export-logic.ts:54`). Solo el OWNER
  aceptado y habilitado, **también suspendido o dado de baja** (BO-D4): decide con `getAccessSnapshot` porque un OWNER
  bloqueado no tiene Actor. Plataforma solo **pide** el export al titular por mail (`lib/platform-export-request.ts`):
  el superadmin nunca baja PHI.

### Módulos nuevos

| Módulo | Qué es |
| --- | --- |
| `lib/tenant-access.ts` | C-BO1, puro: `tenantAccessFor`, `canWrite`, `publicSurfacesOpen`, `effectiveMode`, `ReadOnlyModeError`, `isReadOnlyViolation`, `assertWritableFor` |
| `lib/platform-actor.ts` | C-BO2: `PlatformActor`, `requirePlatformAdmin`, `PLATFORM_ACTION_POLICY`, errores de rate limit / MFA / re-verificación |
| `lib/plan-catalog.ts` · `lib/tenant-starter-services.ts` | C-BO7: catálogo de planes y cupos; servicios iniciales por vertical (precio 0) |
| `lib/platform-audit-types.ts` · `lib/audit.ts` | C-BO5: doble auditoría y registro global |
| `lib/support-session-internal.ts` · `lib/support-writable.ts` · `lib/platform-support.ts` | C-BO9/C-BO4: sesión de soporte, cookie firmada, allowlist de escrituras de Configuración; actions de entrar/salir y lista del consultorio |
| `lib/team-internal.ts` · `lib/platform-team{,-read}.ts` | C-BO8: núcleos de equipo compartidos y su cara de Plataforma; cupos |
| `lib/platform-provisioning{,-internal,-schemas}.ts` | Alta de consultorio + titular (idempotente, servicios iniciales, plan/trial por el escritor único, link de activación) |
| `lib/platform-tenant-lifecycle.ts` · `lib/tenant-profile-internal.ts` | Suspender / reactivar / dar de baja, cambio de slug con alias (308), forzar fin del alta, datos del consultorio |
| `lib/platform-users{,-read}.ts` · `lib/platform-health-{logic,read}.ts` | Directorio global de usuarios, link de acceso, deshabilitar, dar/quitar superadmin; detectores y reparaciones |
| `lib/platform-system-read.ts` · `lib/db-ping.ts` | `/plataforma/sistema` (solo presencia de la config externa, nunca valores) y el ping compartido con `/api/health` |
| `lib/platform-mfa{,-logic,-actions}.ts` · `lib/platform-reauth.ts` · `app/plataforma-mfa/**` | BO4: puerto TOTP, decisión pura, enrolar/verificar, cookie de re-verificación |
| `lib/cron-auth.ts` · `lib/cron-jobs-{logic,internal}.ts` · `app/api/cron/*` | BO5-A: los tres crons |
| `lib/maintenance.ts` · `app/mantenimiento` | BO5-B: modo mantenimiento |
| `lib/tenant-export-{logic,internal}.ts` · `app/api/consultorio/export` · `lib/platform-export-request.ts` | BO5-C: export del OWNER y pedido desde Plataforma |
| `lib/read-only-result.ts` | `readOnlyFailure(e)`: el `ReadOnlyModeError` como resultado de action (Next redacta los errores de server actions en prod) |
| `app/api/health` · `app/api/client-errors` · `lib/client-error-report.ts` · `app/robots.ts` · `app/sitemap.ts` | BO1-D: health para el monitor externo, beacon de errores del navegador (sin SDK de cliente, §5.23), SEO básico |
| `app/(platform)/**` · `components/plataforma/**` | BO3: shell y pantallas (Consultorios con pestañas, Usuarios, Salud, Auditoría, Sistema, catálogo) |
| `app/suspendido` · `app/cuenta-desactivada` · `components/layout/{access,support}-banner.tsx` · Configuración → «Plan y uso», «Accesos de soporte», «Exportar datos» | Lado del consultorio |

## Timezone (a core invariant)

Argentina is fixed UTC−3, **no DST**. All wall-clock logic uses the helpers in
`lib/datetime-ar.ts` — `localToARIso`, `toARDateKey`, `toARDow` (0=Sun..6=Sat
in AR), `toARHour`. Host-TZ math (`getUTCDay`/`getDay`/`setHours`) drifts on
UTC hosts (Vercel) — this caused the week-grid misalignment and the
wrong-days multi-turno bug. Client `toLocaleString` on DB instants MUST pass
`timeZone: "America/Argentina/Buenos_Aires"` (else hydration mismatch + wrong
date). **Exception**: a `<input type="date">` value (parsed UTC-midnight) must
NOT get AR tz, or the day shifts back.
B-pre fixed `toARMinutes`/`toARHour` at AR midnight (Intl with `hour12:false`
returns "24" → 1440/24; now `% 24`, `lib/datetime-ar.ts:77-83`). The engine
works in **dayKeys** (`YYYY-MM-DD` AR) and AR minutes; `@db.Date` columns go
through `dbDateToDayKey`/`dayKeyToDbDate` (`lib/availability/day.ts`).

## Domain model (key entities)

**Scheduling.** `Booking` is the turno — `scheduledFor`, `durationMin`,
`status` (PENDING/CONFIRMED/COMPLETED/NO_SHOW/CANCELLED), `copagoCents`
(per-turno override), `insurerPaidAt` (OS reimbursement confirmation),
`copagoPaidAt` (M3a, ES3: when the copago was marked paid by hand; written and
cleared only by `toggleBilling`/`setBookingCopagoPaid`, kept on re-mark; with
`insurerPaidAt`, it is the date the dashboard revenue widget counts by),
`seriesId` (groups a multi-turno batch), `title` / `description` (per-turno
mini-diagnosis, defaulted from `Patient.diagnosisTitle` / `diagnosisNote`),
`idempotencyKey`, `updatedAt` (optimistic-concurrency token). Since M1
(`plans_booking_link`, ES2a, 04-oct-2026; local only until the end-of-B deploy)
a booking can belong to a plan: `programId` + `sessionId` (both or neither),
`pricedByPlan`. Without `programId` it is a standalone ("fuera de plan")
booking. Only the plan engine writes the link (ES2b, ADR-001; AUDIT §5.38).

**Plans after M1 (summary; SQL in [PLANES.md](PLANES.md) §3).**
- `TreatmentProgram`: `discipline` (KINESIOLOGY/OSTEOPATHY), responsible
  `practitionerId` (backfilled from the first session), `serviceId`,
  `locationId` (null = main), `templateId`, `durationMin` 15..240, `schedule`
  (JSON object; clear it with `Prisma.DbNull`, never `JsonNull`),
  `pricingMode` PER_SESSION | PACKAGE with exactly one price (CHECK with
  `IS NOT DISTINCT FROM`), `idempotencyKey` unique **per tenant**, `updatedAt`,
  `archivedAt`.
- `Session`: `title`, `priceCents`, `archivedAt`, `updatedAt`; `index` is unique
  among live sessions only (`Session_programId_index_live_key`) and archiving
  does not renumber.
- `Booking`: one active booking per session (`Booking_session_active_key`,
  excludes CANCELLED and NO_SHOW); composite FKs force same tenant, same
  patient and session-of-that-plan; a guest booking can't be a plan booking.
- Everything linked is `ON DELETE RESTRICT` (SQLSTATE 23503 / P2003): plans
  and sessions are archived, not deleted.
- New tenant tables with RLS: `ProgramAuthorization` (OS authorization with
  history, one current per plan) and `PatientChangeRequest` (portal "Mis datos"
  requests, one PENDING per patient).
- `Patient.userId` is unique **per tenant** (`Patient_tenantId_userId_key`);
  `UserProfile.patients` is 1:n (a portal account with records in N clinics).
- Objects Prisma can't express (partial uniques, composite FKs, CHECKs,
  policies) live only in the SQL; `migrate diff` shows exactly the 3 composite
  FKs of Booking as accepted drift.

- **Single turno**: `createBooking` (conflict/sobreturno UX + next-free-slot;
  since B-pre also soft warnings `blocked` / `outOfHours`, forced with
  `allowBlocked` / `allowOutOfHours` — see §Agenda profesional y catálogo).
- **Multi-turno**: `createBookingsBatch` (count + weekdays, AR-correct days,
  `frequency` weekly/biweekly/monthly since B-pre, shared `seriesId`, individual
  `Booking` rows — **not** a plan).
- **Sobreturno** is `Booking.isOverbooked` since B-pre (backfilled from the
  `[SOBRETURNO]` notes prefix, which writers keep adding until the contract).
- **Edit/archive**: `updateBooking` / `archiveBooking` (BC4: reemplaza a `deleteBooking`, ADR-050) / `setBookingStatus`,
  all under `runWithRls`, all guarded by `expectedUpdatedAt`
  (optimistic concurrency) so a stale drawer can't mutate a changed row.

**Capacity + anti-duplicate — four layers** (Rondas 4 and 6):

1. **Professional capacity.** The effective cupo is per practitioner +
   service: `PractitionerService.maxConcurrent` when `concurrencyOverride`,
   else `Service.maxConcurrent` (`null` = unlimited, the default — overlapping
   turnos are normal in kinesiología). Pure helper `overlapBlocks()` in
   `lib/booking-capacity.ts`: blocked when `overlapCount >= maxConcurrent`.
   Since B-pre the count and the write run in the same tx behind the
   capacity advisory lock (`lib/booking-cap-lock.ts`), closing the cupo-1
   TOCTOU in the agenda and the public booking.
2. **Patient guard.** `patientDayStatus()` (same file, pure + unit-tested)
   looks at the patient's other non-cancelled turnos on the same **AR day**,
   across all professionals: an overlap is a **hard stop**; a second turno the
   same day is a **soft confirm**; nothing else is free. `createBooking` runs
   it with a 240-min look-back for AR-midnight crossings and excludes its own
   row by `idempotencyKey` so an idempotent retry can't self-block.
3. **`idempotencyKey` is CLIENT-generated.** One `crypto.randomUUID()` per
   modal instance (`components/agenda/booking-modal/index.tsx`), with a server
   `randomBytes(16)` fallback when the client sends none; batch turnos derive
   `<key>:<iso>` per row. It dedupes retries of the *same* submit and nothing
   more. **Before Ronda 6** the key was derived (`tenant:prof:slot:patient`)
   and combined with an upsert, so re-booking the same patient into the same
   instant silently **overwrote** the existing turno — a data-loss bug.
4. **DB backstop for the TOCTOU window.** The app guard is best-effort, so
   migration `20260803002623` adds the partial unique index
   `Booking_tenant_patient_slot_active_key` on
   `("tenantId", "patientId", "scheduledFor") WHERE "patientId" IS NOT NULL AND
   status <> 'CANCELLED'`. Two genuinely concurrent submits → one wins the
   INSERT, the other gets `P2002`, handled in **every** write path
   (`createBooking`, `updateBooking`, `createBookingsBatch`,
   `submitPublicBooking`) as a friendly overlap message. The partial predicate
   is deliberate: guests (`patientId` null) never collide and a CANCELLED turno
   frees its slot for a re-book. Partial indexes aren't expressible in the
   Prisma schema (5.22) — this index is migration-managed only; if a future
   `migrate dev` proposes to drop it, keep it.

**Agenda day view** (Ronda 9; B-pre added the "Por profesional" and
"Recepción" modes — see §Agenda profesional y catálogo). `components/agenda/views/timeline-view.tsx`
lays turnos out **in flow**, not absolutely positioned. Each business hour is
one row that grows with its content; turnos are bucketed into their start hour
and rendered in a wrapping flex row (`flexBasis: calc((100% - gaps) / 5)`,
min 186px / max 280px, `flexGrow: 0`), up to 5 per row with a "+N más" reveal
past 10. Text truncates with ellipsis + tooltip instead of stretching the card.
The old `top = hour × 56px` + overlap-group width math caused cards to bleed
across gridlines and rows not to grow; the helper it needed
(`layoutBookings` in `agenda-utils.ts`) was deleted with its tests.

**Billing.** `Insurer` (obra social) — one per tenant has `isParticular=true`
("Particular" is a real insurer row, not a magic string). `Coverage` links a
patient to an insurer (or a free-form name) with an optional copago override.
The app keeps a **single active coverage** per patient (writers replace, reads
order by `id` desc for determinism). Copago precedence
(`resolveBookingCopagoCents` in `lib/billing-internal.ts`):
`Booking.copagoCents` → `Coverage.copagoCents` → insurer copago → Particular
price → service price (each nullable, so 0 is always intentional). Free-form
insurer names are normalized + linked to the catalogue via
`resolveInsurerName` (`lib/insurers-internal.ts`).

**Diagnosis (Etapa 2 foundation).** `Condition` (global catalog + tenant
custom) ↔ `ConditionExerciseLink` (`relation` DIRECT/INDIRECT/ANTAGONIST/
PREVENTIVE × `phase` ACTIVATION/STABILITY/LOAD/PROGRESSION × weight) ↔
`Exercise` (`kind` EXERCISE | MANUAL_THERAPY). `AnatomicalRegion` +
`ConditionAnatomy` drive the body-map. The matching engine
(`lib/diagnosis-engine.ts`) ranks conditions by region+symptom+trigger
overlap; `lib/diagnosis.ts` generates a phased `TreatmentProgram` (exercises
ramped across N `Session`s). **Split status:** the exercise/catalog half of
this area *shipped* in Rondas 7-8 (see below) — authoring, media, articles,
structured tags, admin table. The **diagnosis guide itself** (authoring UI for
conditions, the guided flow, `definicion-ejercicios-maniobras`) is still
deferred to ROADMAP Etapa 3 (`guia-diagnostico-completa`) — gated on a vision
session with the owner.

**Exercise catalog (global, Rondas 7-8).** `Exercise` rows with
`tenantId IS NULL` are the platform-authored global catalog; `tenantId` set
means private to that tenant. Changes since the July baseline:

- `defaultSets` / `defaultReps` are now **optional** (an exercise can be
  read-only or time-based) and `durationSeconds` was added for isometrics /
  planks. The session picker falls back to 3×12 when both are null — every
  consumer had to be null-hardened.
- `archivedAt` is a **soft delete**: archived exercises drop out of catalog
  browse but stay referenceable by historical `SessionExercise` /
  `ConditionExerciseLink` rows. Hard delete is guarded on those counts.
- **Structured tags** via `ExerciseTag` → `Tag.kind`, with `TagKind` gaining
  `MUSCLE_GROUP` and `DISCIPLINE` alongside ZONE/SUBZONE/SYMPTOM/TRIGGER/
  PHASE/EQUIPMENT/GOAL/CHAIN. The free-text `muscleGroups` / `equipment`
  columns are kept denormalised for the cards; `/biblioteca` facets read tags.
- **`ExerciseMedia`** (1:N, ordered) — `ExerciseMediaType` VIDEO / IMAGE / GIF
  / YOUTUBE. Uploads land in the Supabase bucket `exercise-media` and store a
  storage key resolved to a 1-hour signed URL; YOUTUBE stores the link and
  renders through the `youtube-nocookie` embed (`lib/exercise-media.ts`).
- **`ExerciseArticle`** (1:1) — long-form reader content (`title`, `subtitle`,
  `focus`, `readingMinutes`, `bodyMarkdown`, `references`) rendered by
  `app/(app)/biblioteca/[slug]` through a safe markdown renderer (no raw HTML).

Both new tables are **global-catalog content: they carry no `tenantId`** —
visibility is inherited from the parent `Exercise` and gated at the app layer.
Their RLS posture is ENABLE + FORCE with `SELECT USING (true)` and **no write
policy**: the app role can read them under `runWithRls` but can never write
them; only the BYPASSRLS service channel does.

`UserPreferences.catalogPrefs` (`Json?`) stores the per-user state of the
admin catalog table (page size, sort, active filters) — a blob, like
`pinnedKpis`, so adding a filter needs no migration. It is coerced
defensively on read (`sanitizeCatalogPrefs` in `lib/preferences.ts`): a hostile
or stale blob degrades to defaults. The URL wins; with no params the saved
view is restored.

## Agenda profesional y catálogo (B-pre, 01-oct-2026)

B-pre lays the foundations Planes (Bloque B, ADR-001) builds on: a global
reference catalog, the agenda per practitioner × location, **one**
availability engine, capabilities, and the multi-practitioner agenda of the
Secretaria. Two migrations, both additive (expand): `20260930200000_catalog_global`
and `20261001090000_agenda_foundations` (deploy order in
[MIGRACIONES-RUNBOOK.md §2.2](MIGRACIONES-RUNBOOK.md)).

### Model

```
Specialty ─┐                       Payer ──< PayerPlan (tenantId null = global,
Practice ──┴─< PracticeSpecialty      │                 set = proposed by a tenant)
   ▲                                  ▲                    ▲
   │ Service.practiceId?              │ Insurer.payerId?   │ Coverage.payerPlanId?
Service ──< PractitionerService >── Practitioner ──< PractitionerSchedule >── Location
Insurer ──< PractitionerPayer   >──┘     │  ├──< ScheduleException (null = whole clinic)
                                         │  └──< TimeBlock        (null = everyone)
Booking.locationId? ──► Location (RESTRICT; null = primary)
```

- **Global catalog (no `tenantId`)**: `Specialty`, `Practice`,
  `PracticeSpecialty`, `Payer`, `CatalogImportRun`; `PayerPlan` is global
  (`tenantId` null) or a tenant's proposal. Every row carries
  `source`/`sourceRef`/`sourceDate`, `curatedAt`, `archivedAt`, `matchKey`
  (unique) and raw `aliases`. Tenant tables point at it through **nullable**
  FKs with `SET NULL`: `Insurer.payerId`, `Coverage.payerPlanId`
  (`Coverage.planName` stays as display cache) and `Service.practiceId`. No
  auto-link in the migration: the user links from the UI.
- **Agenda (tenant tables, RLS like the rest)**: `Location` (one `isPrimary`
  per tenant, partial unique index), `PractitionerSchedule` (dow 0=Sun..6=Sat as
  `toARDow`, `startMin`/`endMin` = AR minutes, optional validity, CHECKs),
  `ScheduleException` (`CLOSED` | `CUSTOM_HOURS` with ranges per location),
  `TimeBlock` (soft-deleted, `groupId` for a partial-team lock),
  `PractitionerService` (enabled, own duration, `PUBLIC`/`PRIVATE`, lead
  times, cupo override), `PractitionerPayer`, `PractitionerSpecialty`.
- **Booking (expand)**: `locationId` (RESTRICT), `isOverbooked`, `arrivedAt`,
  `attendingAt`, `isTelemedicine`, `telemedicineUrl` (https). `UserPreferences.agendaPrefs`.
- **Backfill** in the same migration (idempotent, deterministic md5 ids):
  primary location per tenant; Mon-Sat ranges = `businessHours` per accepted
  practitioner; PractitionerService as today (own service → its practitioner,
  shared → everyone accepted) plus **step 3b**: every (practitioner, service)
  pair with a non-cancelled booking stays enabled as `PRIVATE` (so the new
  "service not enabled" rejection doesn't cut what a practitioner already did);
  PractitionerPayer = accepted × active insurers; `isOverbooked` from the
  `[SOBRETURNO]` prefix; `Booking.locationId` = primary. The Booking UPDATEs do
  **not** touch `updatedAt` (it's the optimistic lock). Runs with
  `SET LOCAL row_security = off`, so a migrating role without BYPASSRLS fails
  loudly instead of backfilling 0 rows.
- **Contract (after B-pre, not now)**: `Service.practitionerId`, the
  `[SOBRETURNO]` prefix, `Tenant.businessHours*`, `lib/booking-schedule.ts`.

### ADR-003 — `PractitionerService` over `Service` (status: ACCEPTED, 30-sep-2026)

- **Context.** The plan (§11.3) called it `PractitionerPractice`: the
  practice a practitioner is enabled for, with duration, visibility, lead
  times and cupo.
- **Decision.** Key it on `Service`, not on the catalog `Practice`:
  `@@unique([practitionerId, serviceId])`. `Booking.serviceId`, the cupo, the
  copago precedence (AUDIT §5.5), billing and the MP webhook all revolve around
  `Service`; the catalog practice enters through `Service.practiceId`. Planes
  will reference `(practitionerId, serviceId)` + `locationId`.
- **Consequences.** Adjusts the letter of the plan's §11.3, not its intent.
  **Defaults without a row** (preserve, AUDIT §5.33): a service with no PS row
  is enabled/PUBLIC if `Service.practitionerId` is null or that practitioner,
  disabled if it belongs to another; an insurer with no PP row is accepted.
  New practitioners/services/insurers are born with their rows
  (`lib/agenda-defaults.ts`, same ids as the backfill). When a shared service
  is assigned to one practitioner, the other practitioners' PS rows become
  `PRIVATE` (agenda unchanged, the public booking stops offering them) —
  `lib/services.ts` (fixer).

### Availability engine

- **Pure core** `lib/availability/*` (no DB, `now` injected, all wall-clock on
  `lib/datetime-ar.ts`): `types.ts` (the contract), `day.ts` (dayKey ↔
  instants, `@db.Date` helpers), `ranges.ts` (`scheduledRanges` = template ±
  exception, **without** subtracting blocks; `workingRanges` = minus
  TimeBlocks; `dayLockState`), `slots.ts` (`buildSlots`, grid anchored at each
  range's start), `classify.ts` (`classifyInstant`: duplicate > blocked >
  out-of-hours > overbook/patient-overlap > free, reusing `isHoldingCapacity` /
  `overlapBlocks`), `next-free.ts` (`nextFreeSlot` step 15 / 14 days,
  `firstFreeAcrossPractitioners` by service + insurer), `recurrence.ts`
  (`expandDates` weekly/biweekly/monthly — monthly = same day, clamped to the
  month's last day; `RECURRENCE_MAX_COUNT=60`). Barrel `index.ts`.
- **Contract rule**: `classify` / `nextFreeSlot` receive `scheduledRanges`
  (with `workingRanges` an instant inside hours but blocked would read as
  out-of-hours). `RecurrenceInput.daysOfWeek` is 0=Mon (inherited from the
  batch) while `dow` is 0=Sun.
- **Loader** `lib/availability-loader.ts` (`server-only`) is the **only** DB
  entry: `loadAvailabilityInputs(db, {tenantId, practitionerIds, …})` with
  `db` injected — **two channels**: the `tx` of `runWithRls` (agenda, modal,
  batch, Planes) or `prismaService` (public booking, no Actor). Every query
  carries `where: { tenantId }` by hand. Loads ranges, exceptions, blocks,
  non-cancelled bookings from 240 min back, PS/PP rules, services and the
  tenant hours.
- **Fallback (permanent safety net)**: a practitioner without ranges (or
  absent from the templates) works the tenant hours Mon-Sat at the primary
  location; `Booking.locationId` null = primary; a tenant without a primary
  location uses `NO_LOCATION_ID = ""` (`lib/availability/types.ts:64`): a
  block of a concrete location doesn't subtract from it, a global one does.
- **Parity**: the old paths were characterised first (`tests/unit/booking-schedule.test.ts`
  freezes the ef3281f code as **oracle** in `lib/booking-schedule.ts` — no new
  callers) and the engine is proven equal on a matrix + seeded random sets:
  `nextFreeSlot` ↔ old suggest, `buildPublicSlots` old ↔ new; with the
  backfill applied, the output is identical for today's client.
- **Consumers**: `lib/bookings.ts` (suggest, soft warnings, batch),
  `lib/public-booking.ts` (`listPublicSlotWindow`, `listPublicSlots` legado, `findFirstPublicSlot`, submit),
  `lib/availability-actions.ts` (`getAgendaAvailability`, `listAvailableSlots`,
  `classifyBookingInstant`, `previewRecurrence` — read-only,
  `agenda.viewAll`, **no PHI**, **no cache** on purpose: a stale "free" slot is
  a surprise overbooking).

- **Ventana del turnero (TP-1s, 18-oct).** `listPublicSlotWindow({tenantSlug, practitionerId, serviceId, from})` →
  `{days: {date, status: "open"|"full", slots}[], nextFrom, reachedEnd, skippedFrom}`: 5 días **hábiles** (días en que
  el profesional atiende y que todavía tienen horarios por delante desde ahora + la anticipación mínima; TP-D2), solo
  horarios libres, «full» = «Completo». Si los 5 están llenos avanza sola y `skippedFrom` alimenta el aviso del salto.
  Costo: **un** hit de rate limit (`pub:slots:<ip>`) y **una** carga del loader sobre 6 semanas
  (`PUBLIC_WINDOW_SCAN_DAYS = 42`, recortado a hoy + 90 y a `maxLeadDays`): ≤ 14 sentencias, lo mismo que un día de la
  lista legada (`turnero.slotWindow` en `tests/perf/loaders.perf.test.ts`). La pura es `publicSlotWindow`
  (`lib/public-booking-slots.ts`), construida sobre `publicDaySlots`/`slotsForOffer`: todo slot ofrecido pasa
  `checkPublicSlot` en el submit (test de paridad), y «Próximo turno disponible» coincide con `firstPublicSlotAcross`
  (oráculo). La UI es `components/booking/wizard/slot-window-step.tsx`.

### Write paths on the engine (`lib/bookings.ts`)

- Soft warnings: `blocked` (forced with `allowBlocked` → stored as
  sobreturno) and `outOfHours` (`allowOutOfHours`, only a warning, D12). Public
  booking and Planes treat blocks as **hard**.
- A disabled PS for that practitioner → rejection (`SERVICE_DISABLED_ERROR`,
  `lib/bookings.ts:313`); duration = PS → Service.
- Blocks are re-checked **inside** the write tx after the capacity lock
  (`lib/bookings.ts:1136-1159`): a day lock committed between classification and
  write is seen.
- **Lock order** (preserve, AUDIT §5.28), same in create/update/batch
  (`createBooking` `lib/bookings.ts:1136,1184`, `updateBooking` `:1432,1504`, batch `~:2237,~2280`), public submit
  (`lib/public-booking.ts:516,546`) and `applyDayLock`
  (`lib/time-blocks.ts:468,608-617`):
  1. **capacity** — `pg_advisory_xact_lock` per (tenant, practitioner,
     service, **AR day**), every day the turno touches, ascending
     (`lib/booking-cap-lock.ts`); the batch uses one tx per date; the day lock
     takes the keys of its scope sorted by practitioner, service;
  2. **locations, shared** — `lockTenantLocationsShared` then validate
     `where {id, tenantId, active}` (`lib/location-lock.ts`; archiving takes
     it exclusive);
  3. **rows** — count, upsert, block rows.

  Planes (ES2b) extends this order with the patient lock first and Booking → Session → TreatmentProgram for rows;
  SR adds the room key between capacity and locations (C2 (1b)): ADR-004.

### Capabilities / authz

`lib/capabilities.ts` (pure matrix) + `lib/authz.ts` (`getMembershipRole`,
`getCapabilities` with React `cache`, `requireCapability`,
`requireTenantAdmin`). OWNER/ADMIN: everything. PRACTITIONER:
`agenda.viewAll`, `agenda.reception`, `agenda.manageOwnBlocks`,
`clinical.read`. ASSISTANT (the Secretaria): `agenda.viewAll`,
`agenda.reception`, `agenda.manageBlocks`, `agenda.manageOwnBlocks` — **no**
`clinical.read`. BILLING: `agenda.viewAll`, `billing.manage`. Since Planes ES1
(04-oct): `agenda.operateAll` (OWNER/ADMIN/ASSISTANT) and `plans.manage` /
`plans.schedule` / `plans.authorize` (used from ES2b); the per-patient level
`admin` (`lib/visibility.ts`) for every role without `clinical.read`; and the
pure predicates `canOperateBooking` / `canWriteClinical` plus
`bookingFieldAccess` (`lib/booking-field-access.ts`), which every booking
write and read reuses instead of re-implementing.
`schedule.configure` and `tenant.admin` are admin-only. Replaces the six copied
`role === OWNER|ADMIN` checks (tenant-settings, services, insurers,
patients ×3, configuración). Unknown role → empty set (fails closed). UI only
hides; the action is the barrier. Details in SECURITY.md §13.

**T3 (19-oct, C-AS1; `lib/capabilities.ts:92-140`).** New caps: `billing.collect` (OWNER, ADMIN, ASSISTANT, BILLING:
copago of any booking) and `billing.collectOwn` (PRACTITIONER: own bookings only), consumed only through the pure
`canCollectCopago(caps, actorPractitionerId, bookingPractitionerId)`; `patients.editAdmin` (OWNER, ADMIN, ASSISTANT:
contact, DNI, birth date, coverage, own copago, portal requests); `tenant.sensitive` (OWNER, plus any role with
`grantSettings` **except** ASSISTANT and BILLING), guarded by `requireTenantSensitive` (`lib/authz.ts:150`): public
booking switch (tenant and other practitioners), directory, who sees patient data (`sharedPatientView`; since BC2 it
no longer opens clinical records, ADR-046), clinic data, team, own
diagnoses, support end. `tenant.admin` keeps services, insurers, schedules, locations, rooms and booking caps.
`capabilitiesForMember` delegates `CONFIG_DELEGATED = [tenant.admin, schedule.configure, tenant.sensitive]` and then
applies the **staff cut** (`STAFF_ROLES = {ASSISTANT, BILLING}` lose `tenant.sensitive` and `account.billing`), the same
shape as the clinical cut. ADMIN gets `grantSettings` **and** `grantBilling` by default (invite, role change,
ownership transfer; M12 backfills existing ADMINs); an ADMIN without «Planes y pagos» can't hand it out.

### Global catalog: RLS, import, curation

- **RLS GLOBAL_READONLY**: Specialty/Practice/PracticeSpecialty/Payer/
  CatalogImportRun have ENABLE + FORCE and **only** `FOR SELECT USING (true)`:
  the app role reads, cannot write. PayerPlan is split (read global + own,
  write own). Writers: the import script (owner connection, checks
  `rolbypassrls`) and Plataforma (`prismaService` behind `requirePlatformAdmin`).
  The guard enforces it (`scripts/guard-tenant-isolation.mjs:52,188-209`).
- **Import** `scripts/catalog-import.ts` + pure `lib/catalog/{normalize,csv,import-core}.ts`:
  data in `prisma/catalog/*.csv` (SSS RNOS/RNEMP/COSSPRA payers, plans, REFEPS
  specialties, PMO/curated practices, plus the benchmark seed
  `*.seed-2026-09.csv`, `SOURCES.md` CC BY 4.0). Dry-run by default, `--apply`
  in **one** tx, upsert by slug, **never** overwrites a row with `curatedAt`
  (only adds aliases) nor un-archives, seed files create-only, one
  `CatalogImportRun` per file, second run = 0 changes. The script can't call
  `revalidateTag` → Plataforma → Catálogo → Importaciones → **"Refrescar
  catálogo"** (`refreshCatalogCache`, `lib/catalog-admin.ts:494`).
- **Curation** `lib/catalog-admin.ts` (`/plataforma/catalogo/*`): search,
  edit (sets `curatedAt`), archive, `mergePayer`/`mergePractice` (repoint FKs),
  promote proposed plans, import runs. Every write revalidates `tags.catalog()`.
- **Tenant adoption** `lib/catalog.ts` + `lib/catalog-validate.ts`: Obras
  sociales "Agregar del catálogo" / link / matchKey suggestion; practice on a
  service; patient plan picker + "Otro plan…" (`proposePayerPlan`). Ids are
  validated: global or own, not archived, plan of that payer (FKs skip RLS).

### Agenda multi-practitioner, reception, day lock

- `listAgendaBookings` (`lib/bookings.ts:673`): light projection for the
  agenda (no patient → coverages → programs graph) + `clinical.read` gate
  (`title`/`description`/notes null, `clinicalHidden` per row) on top of the
  per-patient basic gate. Filters `practitionerIds[]`, `locationId`.
- Modes Día / Semana / Lista / **Por profesional** (`views/practitioner-day-view.tsx`:
  one column per practitioner, occupancy "2/3" / "4/∞", overbooking, out of
  hours, blocked hatch, now-line, keyboard) / **Recepción**; layout math is pure
  in `lib/agenda-layout.ts`. Practitioner chips with favourites, location
  filter, mode toggle. Since SR: **Por sala** and the room filter (§Salas).
- **Reception** (`lib/reception-state.ts` pure + `markReceptionAction`,
  `lib/bookings.ts:~1706`): timestamps `arrivedAt`/`attendingAt`, not new
  `BookingStatus` values; optimistic lock; capability `agenda.reception`. It is
  administrative but scoped: a PRACTITIONER without `agenda.manageBlocks`
  operates only own bookings or patients with full access (guest ok); "Deshacer"
  goes back to PENDING for a guest or an unpaid public reservation, CONFIRMED
  otherwise (fixer).
- **Day lock** (`lib/time-blocks.ts`: `previewDayLock` → `applyDayLock` →
  `removeDayLock`): "everyone" = one TimeBlock with `practitionerId` null **and
  `roomId` null** (reaches future practitioners; a room block is never
  "everyone", §Salas); a subset = N rows with `groupId`; since SR, scope "Una
  sala" (`agenda.manageBlocks`). Apply runs
  in one tx: locks → recompute affected → if they differ from what the user saw
  → `changed`, nothing applied → create blocks → optionally
  `cancelBookingsInTx` (`lib/bookings-cancel-internal.ts`; bookings with a
  recorded payment are **skipped**, H1).
- **Agenda prefs**: `UserPreferences.agendaPrefs` (`mode` incl. `room`, `zoom`, density,
  `favoritePractitionerIds`, `locationId`, `roomId`), sanitised on read
  (`sanitizeAgendaViewPrefs`, `lib/preferences.ts:47`).
- **Lazy loading in /agenda** (`components/agenda/agenda-client.tsx:110-124`):
  `next/dynamic` for the modal, drawer, day-lock dialog, Recepción, Por
  profesional and (SR) Por sala + room filter. First load 238 → 195 kB (PERF.md
  §B4.6); 204,5 kB after SR (PERF.md §SR).
- **Render tests** `tests/unit/render/*.test.tsx` (`renderToStaticMarkup`, no
  DOM): agenda-client, practitioner-day-view, day-lock, reception-view,
  public-booking-wizard.
- **UI splits**: `components/agenda/booking-modal/*` (modes Turno / Varias
  sesiones / Bloquear horario, slot picker, telemedicine),
  `booking-drawer/*`, `agenda-toolbar.tsx`, `grid/*`; Configuración tabs
  Sedes and Profesionales (`panels/locations-panel.tsx`,
  `panels/practitioners/*`); onboarding steps Sede and Tu horario (9 steps).

## Platform superadmin tier

Orthogonal to the tenant-scoped `Role` enum, there is a **cross-tenant
platform tier**:

- `UserProfile.isPlatformAdmin` (boolean, default false) is the flag; it is
  surfaced on the session as `Actor.isPlatformAdmin` (`lib/session.ts`).
- `requirePlatformAdmin(action?)` (`lib/platform-actor.ts`, BO1-A) returns a
  `PlatformActor` (no tenant needed) or throws
  `ForbiddenError("platform_admin_required")` (and `UnauthenticatedError` with
  no session at all). The old `requireSuperAdmin()` (`lib/session.ts`) is a
  deprecated alias with no callers. Details: §Back-office de Plataforma, ADR-009.
- `/plataforma` lives in its own route group since BO3-A: `app/(platform)/layout.tsx`
  calls `requirePlatformAdmin()` (no `buildActor`, so a superadmin without a home
  consultorio gets in), sends no-session to `/login?next=` and answers `notFound()`
  to non-admins; it renders `PlatformShell` (`components/plataforma/platform-shell.tsx`),
  not the tenant `AppShell`. The tenant sidebar entry is only rendered for superadmins. Surfaces: `plataforma/ejercicios` (catalog table + drawer
  editor + media manager + article editor) and `plataforma/tags` (tag CRUD per
  kind). A superadmin browsing `/biblioteca` can also edit a global card
  in place. Since B-pre also `plataforma/catalogo/*` (prestadoras, prácticas,
  especialidades, propuestas, importaciones) over `lib/catalog-admin.ts`.
  Since EV0 (07-oct-2026) the root `/plataforma` is a summary (vertical × plan,
  trials about to expire, pending onboarding) and `plataforma/consultorios`
  lists and edits every tenant (see ADR-005). Sub-nav:
  `components/plataforma/platform-nav.tsx`.
- **Global-catalog writes go through `prismaService`** (`lib/db.ts`), the
  BYPASSRLS channel — because the RLS-forced app role *physically cannot*
  write `tenantId IS NULL` rows (`exercise_write` requires
  `tenantId = app_current_tenant_id()`, and `ExerciseMedia`/`ExerciseArticle`
  have no write policy at all). That is the point: `requirePlatformAdmin()` is
  the single app-layer chokepoint, and the DB is the wall behind it.
  `lib/exercises-admin.ts`, `lib/tags-admin.ts`, `lib/exercise-media.ts`,
  `lib/catalog-admin.ts` and every `lib/platform-*` follow the same shape —
  `requirePlatformAdmin()` first, `prismaService` after (since BO2-F the
  catalog writes go to the platform audit log, `platform.catalog.*`).
- `prismaService` resolves its connection as `DATABASE_URL_SERVICE` →
  `DIRECT_URL` → `DATABASE_URL`. Local needs no extra config (the Docker owner
  is a superuser); **prod must set `DATABASE_URL_SERVICE`** to the
  `kinesoft_service` role. See DEPLOYMENT.md.
- The flag is granted out-of-band with `scripts/set-platform-admin.ts`
  (`<email>`, `--revoke`, `--list`) — the bootstrap path — and, since BO2-C,
  by an existing superadmin from `/plataforma/usuarios` (`setPlatformSuperadmin`,
  risk `high`: re-verification with MFA on, platform audit log).

## Architecture decisions (ADR)

### ADR-001 — Booking ↔ plan/session FK (status: ACCEPTED, amended; M1 written 04-oct-2026; 2026-09-23, amended 03-oct-2026)

- **Context.** The owner requires that *every plan generates its bookings* and
  that, for the same patient, in-plan vs out-of-plan bookings are
  distinguishable. At the time, the three plan entry points (`createProgram`,
  `assignDiagnosisAndCreateProgram`, `applyPlanTemplate`; all retired in ES3)
  created `Session`s at midnight with no `Booking`. The only bridge was a ±2h heuristic in
  `rescheduleSession` that moved unrelated bookings (audit 2026-09-23); A2a
  removed it (30-sep-2026): rescheduling moves only the session and reports a
  same-day booking with a link to the agenda.
- **Decision.** Add nullable `Booking.programId` and `Booking.sessionId`
  (`ON DELETE RESTRICT`), with a partial unique index "one active booking per
  session" and CHECKs for coherence; `TreatmentProgram` gains schedule, price,
  discipline, practitioner practice and location. `seriesId` stays, now meaning
  "generation batch". Bookings without `programId` are standalone ("fuera de
  plan"). Built **after B-pre** (per-practitioner availability engine), in one
  complete version — no "Plans v1".
- **Consequences.** Nothing linked is hard-deleted (archive instead); the copago
  precedence (`lib/copago.ts`) is untouched — a plan price is stamped on
  `Booking.copagoCents` with `pricedByPlan`.
- **Amendment (owner sign-off 03-oct-2026, PD-03/PD-04; detail in
  [PLANES.md](PLANES.md) §3).** Built **on top of ADR-003**: a plan references
  `(practitionerId, serviceId) + locationId`, with no FK to
  `PractitionerService`. Three composite FKs (`Booking_plan_tenant_fkey`,
  `Booking_plan_patient_fkey`, `Booking_session_program_fkey`) are the
  integrity net under BYPASSRLS. The partial unique index excludes CANCELLED
  **and NO_SHOW**, so "Ausente" frees the session for a new booking.
  `idempotencyKey` is unique per tenant. The same migration (M1,
  `plans_booking_link`) adds `ProgramAuthorization` and `PatientChangeRequest`
  (both with RLS) and relaxes `Patient_userId_key` to one per tenant (owner
  approved exception to "additive only").
- **M1 written and verified (ES2a, 04-oct-2026):**
  `prisma/migrations/20261004120000_plans_booking_link`, applied to local
  Docker only; staging/prod go in the single end-of-B deploy
  (MIGRACIONES-RUNBOOK §2.4). Review amendment F1: the pricing CHECKs use
  `IS NOT DISTINCT FROM` (with `=`, a NULL mode made the CHECK pass with a
  price). Since ES2b the only writer of the link (`programId`/`sessionId`/`pricedByPlan=true`) is the plan engine (I8).

### ADR-002 — Sentry on server/edge only, no client SDK (status: ACCEPTED, 30-sep-2026)

- **Context.** A3b wires `@sentry/nextjs`. The public booking route
  `/c/[slug]/booking` sits at 149.7 kB First Load (budget 150 kB) and `/agenda`
  at 184 kB (already over its 180 kB budget before A3); the client SDK would add
  tens of kB to every route.
- **Decision.** Only `instrumentation.ts` + `sentry.server.config.ts` /
  `sentry.edge.config.ts`. No `sentry.client.config`. Without `SENTRY_DSN`
  nothing is loaded (`next.config.mjs` is not wrapped, `register()` returns).
  All events pass through `redact()`, `sendDefaultPii: false`.
- **Consequences.** Browser errors are not captured (the boundaries still show
  the Spanish error screen); CSP reports do reach Sentry (they are sent by the
  browser to `report-uri`, no SDK needed). Revisit in C1 together with the
  bundle work on `/agenda`.

### ADR-003 — `PractitionerService` over `Service` (status: ACCEPTED, 30-sep-2026)

See §Agenda profesional y catálogo (B-pre). Adjusts the plan's §11.3.

### ADR-004 — Orden de locks de Planes (status: ACCEPTED, ES2b, 07-oct-2026)

- **Contexto.** B-pre fijó "cupo → sedes → filas" para un turno por tx (AUDIT §5.28). Planes escribe N turnos, N
  sesiones y el plan en una tx, y compite con la agenda, Seguimiento, el candado por día y el reprecio. Sin un orden
  global, dos tx que se cruzan dan 40P01; y sin lock sobre la sesión, "cerrar en Seguimiento" y "darle un turno" no se
  serializaban (sesión realizada con un turno activo futuro = cobro doble, H-a1 de la revisión).
- **Decisión** (contrato literal en [PLANES.md §4 C2](PLANES.md); enmienda de AUDIT §5.28 y §5.40):
  1. **Paciente:** `lockPlanPatient` (`lib/plan-lock.ts:39`), siempre primero, solo en operaciones que cambian la
     estructura de un plan. Varios pacientes (L9): `lockPlanPatientsInTx`, claves ordenadas en una sentencia. Nada que
     ya tenga un lock de cupo lo pide; `applyBookingUpdateInTx` nunca.
  2. **Cupos:** `lockCapacityMany`, todas las claves `(profesional, servicio, día AR)` deduplicadas y ordenadas en
     **una** sentencia (incluye el día siguiente si cruza la medianoche AR).
  3. **Sedes:** `lockTenantLocationsShared` una vez y recién después validar la sede `{id, tenantId, active}`.
  4. **Filas:** `Booking` (`FOR UPDATE`, id asc) → `Session` → `TreatmentProgram`. El CAS del `updatedAt` del plan
     va al final. Toda escritura multi-fila hace antes `SELECT … FOR UPDATE ORDER BY id` de sus candidatas.
  - **Enmienda C2 (1b), SR (08-oct):** entre (2) y (3) va la **sala**: paciente → cupo → **sala** → sedes → filas.
    Cupo y sala en **una** sentencia (`lockCapacityAndRoomsMany`, `lib/booking-cap-lock.ts:256`, claves
    `kinesoft:room:<t>:<roomId>:<día AR>`); con sala por defecto en la edición, una 2.ª sentencia después del cupo y
    antes de las sedes. La sala se valida después del compartido de sedes y se cuenta solo con su clave tomada.
    **Configuración:** sedes compartido → `kinesoft:room-schedule:<t>` (solo si hay sala) → `schedule`/`schedexc`
    (`lib/practitioner-schedule.ts:184-196`); ningún write-path de turnos lo toma. **Bloqueo de sala:** clave de sala →
    sedes → validar (`lib/time-blocks.ts:189-203`). `archiveRoom`/`updateRoom`/`restoreRoom`: sedes exclusivo. Planes,
    serie y turnero no toman clave de sala (SR-D3). Literal en [PLANES.md §4 C2](PLANES.md).
  - **Enmienda C2 (1c), T3 (19-oct; C-AS3, tope «N turnos cada X min»):** paciente → cupo → **hora del profesional** →
    sala → sedes → filas. Clave `kinesoft:phour:<t>:<profesional>:<hora AR "YYYY-MM-DDTHH">` (`hourLockKey`,
    `lib/booking-cap-lock.ts:295`): la hora contiene cualquier intervalo de 15/30/60 alineado a la hora, así que el lock
    no depende de la configuración del tope. Cupo, horas y salas van en **una** sentencia, `lockAgendaKeysMany` (`:347`:
    todo el cupo → todas las horas → todas las salas, cada grupo ordenado, `WITH ORDINALITY … ORDER BY o`);
    `lockCapacityMany` / `lockCapacityWindow` / `lockCapacityAndRoomsMany` quedan como envoltorios con su firma de C8.
    0 sentencias nuevas (techos de perf 35 / 186 intactos). La toman **siempre** altas, lote, edición que cambia de
    intervalo o reactiva y el submit del turnero; **no** la toman bloqueos/candado, la promoción del hold ni Planes
    (avisan con `overIntervalCap` sin lock: una carrera plan vs turnero puede pasar el tope duro, riesgo aceptado, AUDIT
    «Ronda T3» B4). `capLocksHeld` = «el caller ya tomó cupo y hora». Carreras en
    `tests/integration/locks-interval.test.ts` y `as2-interval-cap.test.ts` (quien espera la hora tiene todo su cupo y
    ninguna sala). Enmienda AUDIT §5.28/§5.40.
  - **Enmienda C2 (1d), CF (30-oct; regla «no atiende servicios distintos a la vez», ADR-032):** paciente → cupo → **día del
    profesional** → hora → sala → sedes → filas. Clave `kinesoft:pday:<t>:<profesional>:<día AR>` (`practitionerDayLockKey`):
    dos turnos que se pisan comparten al menos un día AR de los que cubren; la de cupo lleva el servicio y la de hora solo la
    hora de inicio (09:30 + 60' y 10:00 no la comparten), así que sin ésta dos altas de servicios distintos leían «0 de otro
    servicio» y entraban las dos. Va en la MISMA sentencia (`lockAgendaKeysMany`: todo el cupo → todos los días → todas las
    horas → todas las salas, cada grupo ordenado, `WITH ORDINALITY … ORDER BY o`): 0 sentencias nuevas. Se toma SIEMPRE (no
    depende de `allowParallelServices`) en altas, lote, edición que cambia la ventana o reactiva, submit del turnero y Planes
    (motor y «este y los siguientes», en el superconjunto junto al cupo, sin hora). No la toman bloqueos/candado
    (`lockCapacityScope` ya toma el cupo de todos los servicios del día) ni la promoción del hold. `capLocksHeld` = «el caller
    ya tomó cupo y día (y hora, salvo Planes)».
    Código: `lib/booking-cap-lock.ts:354` (clave), `:362` (`practitionerDayKeysForWindow`), `:379`
    (`pdayKeysFromCapacityKeys`), `:424` (`orderedAgendaLockKeys`), `:439` (`lockAgendaKeysMany`); turnero
    `lib/public-booking.ts:864`; Planes `lib/plans-engine-internal.ts:388` y `lib/plans-move-internal.ts:448,745`.
    Carreras `[CF-R1..3]` en los dos roles. Enmienda AUDIT §5.28/§5.40 y [PLANES §4 C2](PLANES.md).
  - **Enmienda C2 (1e), CF5a (10-nov; imputación, reintegro y bloqueos que anulan reservas, ADR-040):**
    - **Imputar** (`imputeChargeInTx`): `Booking FOR UPDATE` de origen y destino, **id asc** → `OnlineCharge FOR UPDATE`. Sin
      advisory locks: no cambia el cupo.
    - **Reintegrar** (`beginChargeRefundInTx`): turno efectivo → `OnlineCharge` → commit; el HTTP a MP va **sin** tx y el
      estado lo escribe el consumidor con su orden. Si el cobro se imputó entre la lectura y el lock, tira
      `ChargeRefundRelockError` y la action reintenta **una** vez (no toma el turno nuevo con el cobro ya bloqueado).
    - **Registrar un reintegro automático** (duplicados): **solo** `OnlineCharge FOR UPDATE`, nunca `Booking` después.
    - **Webhook / `/ok` / `/pagar` (consumir):** [cupo → día → hora, solo TURNERO + PENDING] → `Booking` **efectivo** →
      `OnlineCharge`; relock si el turno efectivo cambió (2 reintentos, después 503).
    - **`createTimeBlock` / `applyDayLock`:** cupo (scope) → [sala] → sedes compartido → `Booking` id asc
      (`cancelBookingsInTx`) → UPDATE `OnlineCharge`.
    - **`upsertException` / `archiveException`** (BC4: reemplaza a `deleteException`): **cupo (scope)** → sedes compartido → `room-schedule` →
      `schedexc` → `Booking` → `OnlineCharge`. Antes no tomaba el cupo y no se serializaba con el webhook.
    - **`/pagar` con la reserva bloqueada:** `Booking` → `OnlineCharge` (sin cupo: cancelar libera).
    Carreras `[CF5-RACE*]` en `tests/integration/cf5-races.test.ts`, en los tres roles.
  - **Seguimiento y `rescheduleSession`** lockean el plan con **`FOR NO KEY UPDATE`** (`lib/sessions.ts:706,996`),
    no `FOR UPDATE`: el INSERT de un turno con FK al plan pide `FOR KEY SHARE` sobre el plan, que choca con
    `FOR UPDATE` pero no con `FOR NO KEY UPDATE`. Sigue serializando dos cierres concurrentes (A4 de ES1).
  - **El motor lockea las sesiones que escribe:** `lockWrittenSessionsInTx` (`lib/plans-engine-internal.ts:737`)
    hace `FOR UPDATE ORDER BY id` de las sesiones que crea, mueve, adopta o marca, y exige que sigan abiertas; si
    Seguimiento cerró antes → `StalePlanPreview('write-conflict')`. Del otro lado, Seguimiento re-cuenta los turnos
    activos después del claim y hace rollback si apareció uno.
  - **Reintento:** P2034/40P01 → **un** reintento de la tx completa (`withTxConflictRetry`, `lib/plan-lock.ts:75`) en
    todas las escrituras de Planes, en el cierre de Seguimiento y en `rescheduleSession`.
- **Desvíos documentados (re-planificar, `replanInTx`, `lib/plans-move-internal.ts:678`):**
  - Si cambian profesional, servicio o sede, el plan se escribe (`writeRefsKeepingStampInTx`) **antes** de
    re-clasificar, porque el motor lee las refs del plan. Para que eso no invierta Session → Program, las sesiones
    de la selección se lockean id asc **antes** de esa escritura (`:719`); el commit las vuelve a pedir (reentrante).
  - Los futuros impagos se cancelan **después** de re-clasificar y antes del commit (`:748`): un cobro que entró en
    el medio deja la selección distinta → stale.
  - Toda escritura de `Session` va antes de los INSERT de `Booking` con FK a plan/sesión.
  - `stateToken` compuesto `<motor>.<hash del pedido>`.
- **Agregar sesiones** toma Booking → Session → Program en dos tandas ordenadas (`lockProgramRowsInTx`), no un orden
  global único; el reintento cubre el resto.
- **Consecuencias.** El invariante es el orden global, no "un turno por tx". Cualquier write-path nuevo sobre
  turnos o planes respeta (1)-(4) o documenta su desvío acá. **Pendiente:** `applyDayLock`, `createTimeBlock` y
  `createBooking` no reintentan P2034/40P01 y tapan la excepción con un error genérico (AUDIT, C0/C1). Las carreras
  están cubiertas por `tests/integration/plans-concurrency.test.ts` y `plans-engine-fixes.test.ts` (TESTING.md).

### ADR-005 — Verticales y módulos (status: ACCEPTED, EV0, 07-oct-2026)

- **Contexto.** Martin decidió el 07-oct vender dos tipos de consultorio: **General** (agenda, pacientes, cobros,
  Sala de Espera; sin nada clínico de kine) y **Kinesiología** (todo; base = ejercicios propios, PRO = + catálogo de
  Plataforma). No había gating por tenant: solo `Tenant.plan` para ejercicios/plantillas/favoritos, nav estático
  duplicado y segmentos sin guard. Detalle en [VERTICALES.md](VERTICALES.md).
- **Modelo.** M2 `tenant_verticals`: `Tenant.vertical` (`GENERAL`|`KINESIOLOGY`, default `KINESIOLOGY`) y
  `Tenant.publicBookingEnabled` (default `false`, opt-in). El plan sigue siendo el enum existente. Columnas
  explícitas, sin `features Json` ni tabla nueva (un Json no tiene tipos ni CHECK, y una tabla sumaba RLS y joins
  en cada request).
- **`modulesFor(entitlements)`** (`lib/tenant-modules.ts`, puro y memoizado): `{vertical, plan,
  publicBookingEnabled}` → set de módulos. Falla cerrado (valor desconocido → sin módulos Kine). Invariantes con
  test: sesiones ⇔ planes, plantillas ⇒ planes, favoritos/ejerciciosGlobales ⇒ ejercicios, Kine monótono FREE ⊆
  STARTER ⊆ PRO, GENERAL sin módulos Kine. `Actor.entitlements` sale de la fila de tenant que `buildActor` ya lee:
  cero queries extra. Sin Actor (turnero, portal): `getTenantModulesById`.
- **Guards** (`lib/authz.ts`): `requireModule` / `assertModule` en las actions (la barrera); lecturas compartidas →
  `[]`, escrituras y detalle → `ForbiddenError`. `guardModuleSegment(m)` en el `layout.tsx` de `/diagnostico`,
  `/seguimiento`, `/biblioteca`, `/terapia-manual`, `/reportes` (redirige a `/dashboard`; es UX). `lib/plan-gating.ts`
  saca `canCreate`/`canFavourite`/`canBuildTemplates`/`hasFullCatalog` y `catalogScope` de los módulos.
- **Nav único.** `lib/nav.ts` (`NAV_ITEMS`, `navFor`, `shortcutsFor`) alimenta sidebar, topbar y ⌘K; el cliente
  lee los módulos con `useTenantModules()` (`components/layout/tenant-modules-context.tsx`). Limitación aceptada:
  el nav del layout no se repinta en navegación suave después de un cambio desde /plataforma (recargar); los guards
  sí cortan.
- **Escritor único.** `applyTenantEntitlementsInTx` (`lib/tenant-entitlements-internal.ts`) es el único que escribe
  esas columnas después de `bootstrapTenant`, con allowlist por `source` (`platform`, `tenant-settings`,
  `onboarding`, `billing`), FOR UPDATE + CAS por `updatedAt`, y revalida `tenantEntitlementTags` + el layout solo si
  algo cambió. Un solo lugar para auditar y testear quién puede cambiar qué. Detalle de la allowlist en
  [SECURITY.md §14](SECURITY.md).
- **Audit de plataforma.** `auditPlatformInTx` (`lib/audit.ts`) registra en el tenant **afectado** con `action:
  "platform.*"` y `payload.platform.actorHomeTenantId`.
- **Turnos online con switch.** El turnero público (`/c/<slug>/booking`) solo abre con `turneroPublico`
  (= `publicBookingEnabled`). Apagado: página "Turnos online no disponibles" (`components/booking/booking-unavailable.tsx`,
  `noindex`, con el contacto del consultorio), slots `[]`, submit rechazado sin escribir y sin prefill; el estado de
  un turno existente sigue. Se prende desde Configuración → General ("Funciones del consultorio",
  `setPublicBookingEnabled`, último gana) o desde /plataforma (Drawer con CAS).
- **Módulos y precio por consultorio (enmienda T3, M12; T3b-1k2 `3070d42`, T3c-1p `25bdcd4`).** `TenantEntitlements`
  suma `moduleGrants` y `moduleRevokes` **obligatorios** (`lib/tenant-modules.ts:52-58`: con opcionales, un sitio que
  arma entitlements a mano los perdía en silencio; `NO_MODULE_OVERRIDES` para los que no los leen). `modulesFor` = base
  del plan + grants válidos en la vertical − revokes fuera del núcleo (`:137`); `turneroPublico` no entra en los
  overrides (sigue siendo el switch); la clave del memo suma los overrides. Columnas `Tenant.moduleGrants/moduleRevokes`
  `TEXT[]` con CHECK sin intersección y ≤ 32 (M12). El escritor sigue siendo único (`applyTenantEntitlementsInTx`,
  `source: "platform"` solamente): listas únicas y ordenadas, sin núcleo, y rechaza un estado final con dependencias rotas
  (`lib/tenant-module-deps.ts`: sesiones/plantillas ⇒ planes, favoritos/ejerciciosGlobales ⇒ ejercicios; el Drawer
  ofrece sacar los dependientes juntos). Action `setTenantModuleOverrides` (`lib/platform-tenant-modules.ts`)
  con `requirePlatformAdmin("tenant.modules.update")` (clave **high** → step-up), CAS y audit doble. Un módulo revocado
  da el muro «Este módulo no está habilitado para tu consultorio…» (`moduleWallFor → {disabled:true}`,
  `components/ui/access-wall.tsx`). El **precio a medida** no es otra columna: Suscripción muestra el efectivo («a
  medida» si hay `customPriceCents`) y linkea a Facturación, donde se cambia (ADR-016).
- **Consecuencias.** Kine FREE/STARTER dejan de ver los globales `isBasic` (solo PRO ve el catálogo de Plataforma;
  `isBasic` queda muerto hasta EV1). Toda sesión pendiente que agregue un export en un área con módulo lleva su gate
  (enmiendas de VERTICALES §5). El webhook de billing SaaS futuro entra como `source:"billing"`.

### ADR-006 — Realtime por Broadcast privado con token acuñado (status: ACCEPTED, SV, 13-oct-2026)

- **Contexto.** La sala de espera tiene que ser una sola realidad en todas las pantallas del consultorio. La sesión de
  Supabase vive en cookies httpOnly (A3: el browser no tiene el access token) y las policies de la app son por GUC
  (`app_current_tenant_id()`), que Realtime no setea. En prod la conexión tiene BYPASSRLS. Vercel congela la lambda
  al responder (Next 14.2 sin `after()`) y corta streams largos.
- **Decisión (SV-D1).** Supabase Realtime **Broadcast privado** por tenant (`tenant:<id>:agenda`). Publica solo el
  server, después del commit, desde `afterBookingsCommitted` (REST con la service key). El browser se suscribe con un
  **token HS256 propio de 10 min** (`purpose:"kinesoft-realtime"`, `sub` sintético, `kid` opcional) que la policy de
  M5 (`kinesoft_realtime_can_read`) acepta solo para su topic. El mensaje no lleva PHI y no se confía: el cliente
  re-pide con sus actions. Más SV-D5..D16 (plan §18.14): «Llamar» exige en-sala (D5), claims (D6), publish
  **esperado** con tope (D7), `/sala` solo hoy (D8), a quién se avisa (D9), colapso > 20 (D10), `local` prohibido en
  prod (D11), `refs: []` no publica y `availability` → `router.refresh()` (D12), «Por profesional | Por sala» (D13),
  una conexión por pestaña (D14), HS256 con `kid` (D15), toasts agrupados y sin sonido tras resync (D16).
- **Descartados.** Canal público (cualquiera con la anon key lee); `postgres_changes` (las policies por GUC no
  entregan nada); SSE en Vercel (`maxDuration`); Pusher/Ably (proveedor nuevo con datos de salud); trigger SQL
  (invisible en local, no sabe de `prev`); exponer el access token real al browser (rompe el httpOnly de A3);
  publish fire-and-forget (Vercel pierde las promesas sueltas).
- **Consecuencias.**
  - Cada write-path de turno paga el POST (normalmente decenas de ms; **tope 1,5 s**). Con Supabase caído, el breaker
    (3 fallos → 30 s abierto; 300 s si falta config) lo baja a 0 ms. 0 statements SQL extra (PERF §SV).
  - Hay que mantener la lista de write-paths: `guard-realtime` (c) y `tests/integration/realtime-emission.test.ts`.
  - Tres drivers (`off`/`local`/`supabase`) con la misma interfaz; los tests nunca tocan Supabase (mock global del
    publisher en `integration-setup.ts`). Lo que no se prueba en local va a V1-V7 en staging.
  - El proyecto Supabase necesita una clave **HS256** (legacy o del sistema nuevo con `kid`); la rotación es de consola
    + env, sin código (EXTERNAL-CONFIG §3.1).
  - Multi-pestaña: cada pestaña su socket y su token (leader election → C1).
- **Enmienda CF (30-oct): el realtime nunca anduvo en prod.** Ver «Realtime: la action del token no estaba registrada» en
  la sección CF, abajo.

### ADR-007 — La app manda los mails; Supabase solo emite tokens (status: ACCEPTED, IAM, 14-oct-2026)

- **Contexto.** Hasta IAM todo mail salía por las plantillas de Supabase con su SMTP default (que no entrega a
  externos). `inviteUserByEmail` usaba el flujo implícito (tokens en el `#`, que el server nunca ve) y Supabase
  reemplazaba el `redirectTo` por la Site URL = localhost: el link llegaba como `http://localhost:3000/#access_token=…`.
  Además **creaba el usuario de Auth al invitar**: el `auth.signUp` posterior del invitado no mandaba nada (o
  descartaba la contraseña) y, al vencer o anular la invitación, quedaba un usuario «zombie» con el email tomado. El
  texto, la marca y el destino de cada link dependían de plantillas en la consola, sin tests.
- **Decisión.** La app arma y manda **todos** los mails (`lib/email/*`, Resend por `fetch`, sin dependencia nueva) y
  Supabase solo emite tokens con `admin.generateLink` (devuelve `hashed_token`, no manda nada), detrás del puerto
  `lib/identity/auth-admin.ts`. El link es propio: `${APP_URL}/auth/confirm?token_hash&type&next`, y `/auth/confirm`
  no canjea en el GET (Outlook Safe Links y otros escáneres abren el link antes que la persona): GET →
  `/auth/confirm/continuar` → POST con chequeo de origen → `verifyOtp`. Afuera `inviteUserByEmail`, `auth.signUp` y
  `resetPasswordForEmail`. La invitación del equipo ni siquiera pasa por GoTrue: link `/invite/<token>` con token
  propio, y la cuenta se crea recién al activar (`createUser` confirmado, enmienda AUDIT §5.26).
- **Descartados.** Custom SMTP en Supabase + plantillas a mano (sigue sin tests, sin `EmailLog` y con la Site URL en el
  medio); SDK de Resend (dependencia nueva para un POST); canjear en el GET (el escáner gasta el token).
- **Consecuencias.**
  - La Site URL y las plantillas de Supabase dejan de importar para los links; solo Google OAuth depende de la Site
    URL y de las Redirect URLs (EXTERNAL-CONFIG §0.4).
  - Cada envío queda en `EmailLog` (sin email en claro ni link) y el envío nunca tira: la action sigue y la UI dice si
    salió. Sin dominio en Resend, prod cae a `log` y la UI de invitaciones ofrece copiar el link.
  - Hay que mantener el contrato del fake de GoTrue (`tests/helpers/gotrue-fake.ts`, supuestos S1-S11) contra
    Supabase real con `scripts/diagnose-auth.ts`: si GoTrue cambia, se corrige el fake y el puerto.
  - Un mail nuevo = plantilla en `templates.ts` + `EmailKind` + `import "@/lib/email/log"` en el emisor.

### ADR-008 — Un usuario, varios consultorios (status: ACCEPTED, IAM, 14-oct-2026; decisión 6 de Martin)

- **Contexto.** `Practitioner.userId` era único global (AUDIT F-A9): un kine no podía ser profesional en dos
  consultorios. Al aceptar una invitación de B, el kine de A quedaba con membresía sin `Practitioner` en B; `buildActor`
  tiraba `no_membership` → layout → `/onboarding` → `/dashboard` → bucle. La cookie `kine_tenant` se leía como slug y
  nadie la escribía: no había forma de elegir consultorio.
- **Decisión.** M6 pasa `Practitioner` a **único por `(tenantId, userId)`** (DROP del único global aprobado, IAM-D2;
  precedente M1) y `bootstrapTenant` toma un advisory lock por usuario. `kine_tenant` guarda el **tenantId** y se
  **limpia en cada login** (`/api/auth/sign-in`, `/auth/callback`, `/auth/confirm`): con 2+ consultorios usables la app
  pregunta «¿A qué consultorio querés entrar?» (`/elegir-consultorio`) y después se cambia con el selector del sidebar
  (`switchTenant`, navegación dura para que realtime y avisos arranquen de cero). `UserPreferences.tenantId` no evita
  la pregunta. El acceso se decide con la lógica pura de `lib/access-logic.ts` y nunca se confía en la cookie: una
  membresía no usable se ignora.
- **Descartados.** Un `Practitioner` compartido entre consultorios (mezcla agendas, franjas y servicios de dos
  tenants bajo RLS); recordar el último consultorio sin preguntar (Martin pidió preguntar en cada login).
- **Consecuencias.**
  - Un usuario con un solo consultorio usable no ve ningún paso extra.
  - Un miembro de A puede crear su propio consultorio B (IAM-D4) y aceptar invitaciones a otros.
  - Suspender una membresía (`disabledAt`) solo afecta ese consultorio: la persona cae al otro o a `/sin-acceso`.
  - El directorio público de profesionales (DIR, §19.7b del plan) se apoya en esto.

### ADR-016 — Cobro de la suscripción: cron diario y escritor único (status: ACCEPTED, PL-2b, 15-oct-2026; enmendado en T6/MPS, 22-oct-2026)

> **Enmienda T6 (22-oct, MPS-D7 y §26.6).** El cobro con Mercado Pago (débito, «Pagar con Mercado Pago» por cargo) es
> **ADR-027**. Lo que cambia acá: el ancla pasa a ser el **día 4** para todos (`SAAS_ANCHOR_DAY = 4`,
> `lib/saas-billing-logic.ts:43`; `anchorDayFor` conserva la firma, `:123`), vence el 9 y `PAST_DUE` desde el 10; el
> primer período se cobra **proporcional** desde `billableFrom` (stub PRORATION `stub:<billableFrom>`, `stubFor` `:238`;
> MPS-D13); `SAAS_BILLING_MODE=mp` deja de ser alias de `manual` (`lib/env.ts:153`). Las suscripciones existentes se
> re-anclan con `scripts/saas-reanchor.ts` después del deploy (lo corre Martin). Los cambios de plan quedan
> implementados (último bullet).

- **Contexto.** El plan §20.5.6 preveía débito automático (preapproval) y «Pagar con MP». Martin (16-oct): sin MP para la
  suscripción por ahora; la app se tiene que poder deployar sin cobrar.
- **Decisión.** Cargos por período generados por un **único cron diario** (`/api/cron/daily`, 11:00 UTC, presupuesto 45 s,
  etapas idempotentes; UNIQUE tenant+período) y pagos **manuales**: el consultorio sube el comprobante (bucket privado
  `billing-receipts`, magic bytes, ≤ 4 MB, URL firmada 60 s; se puede subir en solo lectura) y Plataforma aprueba,
  rechaza o imputa con recibo. Todas las escrituras de cobro viven en `lib/saas-billing-internal.ts` (guard estático).
  Flag `SAAS_BILLING_MODE=off|manual|mp` (`mp` = todo lo de `manual` + MP, ADR-027). Defaults PL2b-D1..D4 (el anclaje
  lo reemplazó el día 4 de la enmienda): vence a 5 días → `PAST_DUE` + 10 de gracia; prueba impaga sigue TRIALING;
  `CANCELLED` lo escriben Plataforma y, desde T6, la baja a fin de período del propio consultorio (etapa 2b del cron).
  Las rutas de cron viejas quedan como disparo manual.
- **Descartados (en PL-2b).** Preapproval y checkout de MP: volvieron en T6 (ADR-027), sin tocar la rama legada del
  webhook (AUDIT §5.4 enmendado).
- **Consecuencias.** Martin revisa comprobantes a mano; el estado contable (`ACTIVE`/`PAST_DUE`) lo escribe solo el cron
  y Plataforma por el escritor único de entitlements (`source: "billing"`).
- **Saldo a cuenta (PL-Z, a1#1/#2).** Cada pago APROBADO queda imputado a un solo cargo por, como mucho, lo que le
  faltaba; el excedente se parte en un pago **hermano** APROBADO sin cargo (mismo comprobante y fecha) y el saldo a
  cuenta se aplica a los cargos abiertos del más viejo al más nuevo (`applyCreditInTx`): al generar el cargo del cron y
  al imputar/aprobar. Se parte en vez de sumar una tabla de imputaciones porque `SaasPayment.chargeId` ya es la
  imputación que leen el ledger, el estado y Plataforma (sin migración). La suma de los pagos aprobados no cambia al
  partir. Montos y precios topeados al máximo de `INTEGER` (2.147.483.647 centavos).
- **Límite de cuerpo global (PL-Z, a1#8).** `serverActions.bodySizeLimit: "4.5mb"` (next.config.mjs) vale para
  **todas** las server actions, no solo la del comprobante: Next 14 no permite un límite por action. Se aceptó porque el
  costo es acotado (4.5 MB por request autenticado, contra 1 MB del default) y el tope fino de 4 MB del comprobante lo
  aplica `readReceiptFile` antes de leer los bytes. Si hace falta acotar el resto, la salida es subir el comprobante
  por un route handler propio (o upload firmado directo a Storage) y volver al default de 1 MB.
- **Datos para transferir (PL-Z, A2).** `SAAS_BILLING_TRANSFER_INFO` (texto libre, ≤ 500): sin ella no se ofrece
  «Informar pago»; con ella, los mails de cuota nueva y de vencida la incluyen (escapada).
- **Medio de pago en columna (PL-F, M8c `saas_payment_method`).** `SaasPayment.method` (enum `SaasPaymentMethod`:
  Transferencia, Efectivo, Tarjeta, Billetera, Mercado Pago, Otro; nullable). Antes viajaba como prefijo de la nota
  («Medio: …»); ahora lo eligen «Informar pago» (consultorio) y «Registrar pago» (Plataforma), obligatorio, con
  Transferencia por defecto, y la nota queda como la escribió la persona. Los pagos de antes de M8c (NULL) se muestran
  «Sin informar»: no se hace backfill parseando notas. El cargo sugerido en los dos drawers es el **último impago**
  (decisión de Martin, 16-oct); «A cuenta» sigue imputándose del más viejo (`applyCreditInTx`).
- **Cambios de plan y baja (decisión de Martin, 16-oct; ✅ implementado en T6, MPS-2c/3a, cierra AUDIT a1#3).**
  `planChangeKind` (`lib/saas-billing-logic.ts:266`) decide por el orden del plan (MPS-D11):
  - **Subida** con el período ya cobrado → rige hoy y suma un ajuste PRORATION (`prorate`, `:218`: días AR, redondeo
    half-up) al **próximo cargo**, en **una** tx del canal service (`lib/saas-billing.ts:329`; MPS-D10:
    `SaasAdjustment` es TENANT_READONLY y el rol app no la escribe). Sin cargo del período, cambio inmediato sin
    proporcional.
  - **Bajada** → programada para el próximo 4 (`scheduleDowngradeInTx`, `lib/saas-billing-schedule-internal.ts:175`);
    el período en curso se cobra al plan usado. Si el día que vence la selección ya no entra en el plan nuevo, se
    anula, se avisa por mail y se cobra el plan actual (`applyDuePlanChangeInTx`, `:257`; MPS-D12).
  - **Baja** → a fin de período (`scheduleCancelInTx`, `:378`; en prueba, al día siguiente del fin de la prueba,
    MPS-D18); acceso completo hasta ese día, después `CANCELLED` = solo lectura (`applyDueCancelInTx`, `:464`).
    «Deshacer baja» el mismo día (`undoCancelInTx`, `:444`) y «Reactivar» solo si la baja fue propia y no hay deuda
    (`reactivateInTx`, `:509`; MPS-D19). Con baja pendiente no hay cambio de plan (`blocked_cancel_pending`).
  - La **fecha de cobro queda fija** (el 4): el cambio no mueve el ancla. Las bajadas y bajas que vencen corren en la
    etapa **2b** del cron, **antes** de crear el cargo del día (`lib/saas-billing-internal.ts:1622`), así el cargo del 4
    sale con el plan nuevo.

### ADR-017 — Verificación en dos pasos por usuario (status: ACCEPTED, PL-2a, 15-oct-2026)

- **Contexto.** BO4 tenía MFA solo para superadmins y por flag global; §20.5.5 la pide opcional para cualquier usuario.
- **Decisión.** Dos métodos: TOTP de Supabase (puerto `lib/mfa-port.ts`, sesión AAL2) y código propio por email (HMAC,
  10 min, 5 intentos, reenvío cada 60 s, atado al `session_id` del JWT → cookie firmada `kine_2fa`), más 10 códigos de
  recuperación de un uso. El corte va en la foto de acceso sin queries extra: `UnauthenticatedError("two_factor")` →
  `/verificar-acceso?next=` (fuera de `(app)` y `(platform)`, lógica pura sin bucle). Step-up `kine_stepup` (10 min) para
  plan, titularidad, permisos y apagar la 2FA. Todo lo que escribe 2FA vive en `lib/two-factor-internal.ts`.
- **Descartados.** SMS (costo y SIM swap); el corte «soporte solo con MFA en prod» de BO-Z (se quitó: la 2FA es por
  usuario y opcional; `PLATFORM_MFA_ENFORCEMENT` sigue existiendo y queda en `off`).
- **Consecuencias.** El superadmin la maneja en `/cuenta/seguridad` como cualquiera y puede resetear la de otro usuario
  (auditado + mail). Cerrar sesión borra `kine_2fa` y `kine_stepup`.

### ADR-018 — El plan SaaS se cambia solo por el núcleo de cambio de plan (status: ACCEPTED, PL-3, 15-oct-2026)

- **Contexto.** El drawer «Editar suscripción» de Plataforma escribía `saasPlan` directo, salteando los cupos (quiénes
  pierden el acceso), los módulos y el audit del cambio de plan que usa el consultorio.
- **Decisión.** `Tenant.saasPlan` (y el `plan` legado derivado) se escribe **solo** por `applyPlanChangeInTx`
  (`lib/saas-plan-change-internal.ts`), con `previewPlanChangeInTx` antes: desde Configuración (`lib/saas-billing.ts`,
  step-up) y desde Plataforma («Cambiar de plan», `components/plataforma/billing/plan-change-drawer.tsx`, con Libre
  permitido). «Editar suscripción» muestra el plan pero no lo escribe.
- **Consecuencias.** Un solo lugar decide cupos, módulos, audit doble y mails del cambio; cualquier pantalla nueva que
  cambie el plan llama al núcleo.

### ADR-019 — `/sala` con tres caras elegibles por usuario (status: ACCEPTED, RX, 15/16-oct-2026)

- **Contexto.** El prototipo de Recepción traía dos direcciones («Lista y panel» y «Flujo») y Martin quiso poder
  elegirlas sin perder el Tablero de SV (§20.19). Una ruta nueva duplicaba realtime, banda de llamado y permisos.
- **Decisión.** `/sala` tiene **tres caras**: Tablero (`board`, default), Lista y panel (`list`) y Flujo (`flow`),
  elegidas en Apariencia → Recepción. La preferencia es `agendaPrefs.receptionLayout` (JSON de preferencias de usuario,
  `lib/preferences-constants.ts`; el sanitize lleva cualquier valor viejo a `board`): **sin migración**. Los datos
  vivos (realtime, polling de respaldo, rollback, banda, reloj único) salen de un hook compartido, `useSalaLive()`
  (`components/sala/use-sala-live.ts`), y la lógica pura del escritorio vive en `lib/reception-desk-state.ts` (incluido
  `minutesSince`, uno solo para las dos caras); cada cara es un archivo en `components/sala/desk/`. La línea de
  «ahora» usa el token `--now-line` (`app/globals.css`, #c2410c, AA con texto blanco) en la agenda y en el escritorio.
  `/agenda?view=reception` queda, con link al escritorio.
- **Consecuencias.** Sacar una cara cuando Martin elija = borrar su archivo y la opción del enum. «Cobrar» se esconde
  sin `billing.manage`, pero el server todavía no lo exige (`plf-toggle-billing-sin-cap`, C0).

### ADR-020 — HC inalterable en la base (status: ACCEPTED, EV2, 15/16-oct-2026; decisión 13 de Martin)

- **Contexto.** La única «evolución» era la meta de una `Session` de kine; un consultorio General no tenía HC por
  consulta. Ley 26.529 pide integridad, inalterabilidad y conservación de la HC, y en prod la app conecta con
  **BYPASSRLS**: una regla que vive solo en la app la saltea cualquier bug, script o acceso directo.
- **Decisión.**
  - **M9** (`20261017120000_clinical_notes`): `ClinicalNote` (una por consulta, turno opcional, autor congelado
    —usuario, profesional y nombre tal como firmó—, enmienda por `amendsNoteId`, anulación con motivo todo-o-nada) y
    `ClinicalNoteRevision` (versión anterior de cada edición, solo inserción). RLS ENABLE + FORCE en las dos.
  - **Triggers** (rigen también para el owner): `ClinicalNote_guard` rechaza DELETE, cambios de identidad, cualquier
    UPDATE de una anulada y cambios de contenido pasadas 24 h + 10 min (EV2-D17); con cambio de contenido copia la
    versión anterior a `ClinicalNoteRevision` y pone `revision = OLD.revision + 1`. `_no_truncate` y
    `ClinicalNoteRevision_append_only` / `_insert_guard` cierran el resto. **La app nunca escribe `revision`**: el CAS
    va en el `where` (`expectedRevision`).
  - **Una viva por turno:** único parcial `ClinicalNote_bookingId_live_key` (raíz no anulada). Las FKs compuestas
    RESTRICT (`(bookingId, tenantId, patientId)`, `(patientId, tenantId)`, `(authorPractitionerId, tenantId)`,
    `(amendsNoteId, tenantId, patientId)`) atan la nota a su consultorio y a su paciente y hacen que un turno con
    evolución no se borre ni cambie de paciente (la app lo rechaza antes con mensaje y traduce el P2003/23503 de la
    carrera).
  - **Gate único:** `clinicalNoteGateInTx` (`lib/clinical-notes-internal.ts`, C-EV2-3) = módulo `evoluciones` +
    `clinical.read` + acceso `full` (+ `practitionerId` para escribir), dentro de la tx. **Enmienda BC2 (ADR-046,
    AUDIT §5.54):** `full` es acceso a DATOS; el gate devuelve además el `scope` del resolver y los custodios, y cada
    lectura filtra por registro. Lo usan escrituras
    (`lib/clinical-notes.ts`), lecturas (`-read.ts`) e impresión (`-print-internal.ts`); el replay del 23505 vuelve a
    pasar por el gate (EV2-Z a2). Lógica pura (24 h, permisos, decisiones de turno y fecha) en
    `lib/clinical-notes-logic.ts`.
  - **Revalidaciones:** `/pacientes/<id>` siempre; `/seguimiento` (layout) solo si cambia la existencia de la raíz viva
    de un turno (crear o anular). `/agenda` y `/sala` no: sus árboles no leen notas (el drawer las pide con
    `getBookingClinicalNote`).
- **Consecuencias.** Corregir una evolución vieja = enmienda o anulación, nunca un UPDATE ni un DELETE: no hay
  rollback de datos de M9 (el backup previo es la red). Un paciente, profesional o consultorio con evoluciones solo se
  da de baja lógica. Los objetos que Prisma no expresa (parcial, FKs compuestas, CHECKs, triggers, policies) son drift
  aceptado: no se borran si `migrate diff` lo propone. AUDIT §5.51-55.
- **Enmienda T4 (19-oct, M14 + ZF1 `e0f9ecb`).** Desde T4 la «evolución» se llama **ficha** (el tipo sigue siendo
  «Evolución», FC-UI-D1); el modelo completo de fichas está en ADR-025. Lo que cambia acá:
  - M14 reemplaza `clinical_note_guard()` línea por línea (mismas excepciones, `search_path`, sin SECURITY DEFINER):
    `bodyDoc`/`diagnoses` son contenido (revisión + 24 h), `authorLicense`/`importSource` son identidad (inmutables), y
    **anular una raíz revoca en la base** sus `PatientDocument` vivos (`NOTE_VOIDED`, `revokedAt = voidedAt`) en la
    misma sentencia.
  - **Anular una enmienda** revoca el documento vivo de **su raíz** (el documento compartido incluye las enmiendas, y si
    no el paciente seguía viendo un texto retirado). Lo hace la action, no el trigger: `voidImpl` toma la raíz con
    `SELECT … FOR NO KEY UPDATE` antes del UPDATE de la enmienda (`lib/clinical-notes.ts:465-468`) y en la misma tx hace
    `patientDocument.updateMany({ noteId: raíz, revokedAt: null } → NOTE_VOIDED)` (`:491-496`). El lock choca con el
    `FOR SHARE` de la tx2 de compartir y evita que un documento nuevo nazca con la enmienda anulada adentro; no choca con
    el `FOR KEY SHARE` de crear otra enmienda. Orden: raíz → enmienda → documentos (sin ciclo con compartir, que hace
    raíz → documentos). El trigger de M14 no cambió. Esto enmienda el contrato del Anexo C del brief de T4 («anular una
    enmienda no revoca»). Confirmado por Martin el 22-oct (AUDIT «Ronda T4», M-1). **T4-Y** (`6f56c03`): al revocarse
    el documento por anular la raíz o una enmienda, el paciente con portal recibe `portalDocumentRevokedEmail` (sin título,
    fecha ni motivo: «ya no está disponible porque fue modificado… pedíselo nuevamente al consultorio»), con el mismo
    tope de 3/h por paciente que compartir.

### ADR-021 — Cimientos visuales y superficies públicas livianas (status: ACCEPTED, VX, 15/16-oct-2026)

- **Contexto.** Antes de VX la cara pública cargaba framer-motion (~35 kB gz) en todas las rutas porque `UIProviders`
  vivía en el root (H-BUNDLE), las fuentes iban por `<link>` bloqueante a Google, los colores de estado eran literales
  sueltos (157 `#9F1F1F`) y el login/landing tenían layout propio y claims sin respaldo (H-LOGIN, H-LAND).
- **Decisión.**
  - **Tokens (C-F1, `app/globals.css` `:root`):** fuentes `--font-sans`/`--font-mono` sobre las variables de
    `next/font` (`lib/fonts.ts`, self-hosteadas en el build, cero requests a Google; la CSP ya no las permite), estados
    `--danger-*`/`--warn-*`/`--success-*`, foco global `--focus-ring`, `.k-input` 44 px (48 en auth/landing, D-VX13). F2
    reemplazó solo igualdades exactas; lo no exacto queda para PF1. `tests/unit/tokens-contract.test.ts` fija el
    contrato.
  - **Providers fuera del root (C-F3):** `app/layout.tsx` no monta `UIProviders` ni framer. Los montan solo los layouts
    que usan toast/confirm/modal/drawer: `(app)`, `(platform)`, `onboarding`, `cuenta`, `plataforma-mfa`. Las
    superficies públicas (C-F7: landing, auth, estado, invite, 404, turnero, portal) no importan framer ni las
    primitivas con motion; lo verifica `tests/unit/public-surface-imports.test.ts` sobre el grafo de imports real.
  - **Presupuesto de bundle bloqueante por grupo (C-F6, `scripts/bundle-groups.mjs`):** públicas ≤ 120, turnero ≤ 135,
    portal ≤ 125 kB gz (+ no más de 10 % sobre baseline) cortan CI; onboarding (160), Plataforma y workspace (180) se
    reportan hasta PF1. Baseline en `scripts/bundle-baseline.json`, solo se regraba hacia abajo salvo decisión.
  - **`AuthShell` v2 (C-F4)** con variantes `product` (login), `split` (signup) y `centered` (estado, forgot/reset,
    invite); el shim viejo `components/screens/auth-shell.tsx` se borró.
  - **Muro de módulo (D-VX20, `lib/module-wall.ts`):** un módulo de plan mayor muestra `AccessWall` con upsell; uno que
    no existe en la vertical redirige a `/dashboard`. El tenant sale del actor. Como Next renderiza layout y página en
    paralelo, cada `page.tsx` con muro **corta al inicio** (`if ((await moduleWall(m)) !== "ok") return null;`, guard
    `module-wall-page-cut`). Es UX: la barrera sigue siendo `assertModule` en cada action. `guardModuleSegment`
    (`lib/authz.ts`) queda sin llamadores de producción (solo su test de integración) hasta su retiro.
- **Consecuencias.** Una pantalla nueva fuera de esos layouts que use `useToast`/`useConfirm` tira en runtime: hay que
  montarle el provider en su layout. Sumar una dependencia pesada a una superficie pública rompe CI. Los mails y
  `next/og` siguen con hex literales (no leen variables CSS).

### ADR-022 — PWA sin caché de datos (status: ACCEPTED, MB, 16-oct-2026)

- **Contexto.** MB pidió el workspace instalable (celular y PC de recepción) sin dependencias nuevas. La recepción es
  una PC compartida: cualquier HTML, payload RSC o respuesta de `/api` guardado por un service worker queda en disco con
  datos de pacientes, y un SW con cache-first de `_next/static` deja pegados deploys viejos.
- **Decisión.**
  - `public/sw.js` (`ks-sw-v2`) precachea **solo** `offline.html` y un ícono. En `fetch` responde únicamente
    navegaciones GET del mismo origen: red (con *navigation preload*) y, si falla, «Sin conexión»; todo lo demás (RSC,
    `/api`, actions, POST, estáticos) va directo a la red sin pasar por el SW. Sin caché offline de pantallas.
  - Se registra en `AppShell` y `PlatformShell` (MB-D5) y, desde PP, en el shell del portal **con sesión** (hub y
    consultorio; enmienda de MB-D5 para los avisos del paciente). Nunca en el root, la landing, el turnero ni el ingreso
    del portal, y nunca en `next dev`. `updateViaCache: "none"` + `Cache-Control: no-store` en `/sw.js` +
    `skipWaiting`/`clients.claim`: cada deploy toma el SW nuevo en la próxima carga.
  - El matcher del middleware deja afuera `sw.js`, `manifest.webmanifest`, `offline.html` e `icons/` (si pasaran,
    saldrían `private, no-store` con cookie o 503 con mantenimiento y la instalación fallaría). Íconos por `next/og` en
    route handlers estáticos (MB-D15). `start_url` = `/dashboard`, `display: standalone` (MB-D7/D8).
  - Interruptor `NEXT_PUBLIC_PWA=off` (MB-D6): desregistra en el próximo load; requiere redeploy
    ([EXTERNAL-CONFIG §0.7](EXTERNAL-CONFIG.md)).
- **Consecuencias.** Sin conexión no se ve nada de la app (a propósito). Los avisos push llegaron con ADR-034/039 y la
  guía de instalación y el portal instalable con ADR-045 (MB2 y PP); el badge sigue pendiente. Lo verifican `tests/unit/pwa-*.test.ts` (matcher con el `getMiddlewareMatchers` del
  build, contenido del SW) y el QA manual de instalación ([QA «MB»](QA.md)).

### ADR-023 — Directorio: snapshot compacto con tag global, fichas `force-static` (status: ACCEPTED, DIR, 16-oct-2026)

- **Contexto.** El directorio (`/profesionales`, `/profesionales/[nombreId]`, `/consultorios/[slug]`) es anónimo e
  indexable: no puede pegarle a la base por visita ni leer cookies, y tiene que dejar de mostrar a alguien en el próximo
  request cuando retira el consentimiento, lo oculta Plataforma o se deshabilita su cuenta.
- **Decisión.**
  - **Un snapshot global** (`getDirectorySnapshot`, `lib/directory-internal.ts`, `server-only`): una sola entrada de
    `unstable_cache` con clave `directory:snapshot:v1`, tag **`global:directory`** (`tags.directory()`) y `revalidate:
    600`. Se arma por el canal service (la tabla por persona es SERVICE_ONLY) reusando `getPublicClinic` por consultorio
    listado (DIR-D14: cero drift con el turnero) y se guarda **compacto** (índices de especialidades y coberturas,
    claves cortas, `compactDirectorySnapshot`/`expandDirectorySnapshot` de `lib/directory-logic.ts`) para quedar lejos del límite de 2 MB
    por entrada del data cache de Next 14 (test de volumen 200 × 5 ≤ 1 MB). Sin cookies ni headers adentro.
  - **Invalidación por un embudo:** todo escritor que cambia algo visible (perfil y consentimiento, ajustes del
    directorio, sedes, servicios, switch del turnero, ciclo de vida y entitlements del consultorio, slug, moderación de
    Plataforma, deshabilitar usuario) llama `revalidateTag(tags.directory())` **después** del commit.
  - **Fichas `force-static` + ISR 600 s.** En Next 14.2 el `app/not-found.tsx` raíz se evalúa en cada render RSC y lee
    la cookie de sesión; en una ruta ISR eso daba 500 («static to dynamic at runtime»). Por eso las dos fichas declaran
    `dynamic = "force-static"` (no usan cookies, headers ni la query) y el grupo tiene su `not-found` estático
    (`app/(directory)/not-found.tsx`). La landing (`app/page.tsx`) también es `force-static` por la misma causa (default
    del orquestador; `○` en el build, `x-nextjs-cache: HIT`). `/profesionales` queda `ƒ` porque filtra por
    `searchParams` en memoria sobre el snapshot cacheado.
  - El alias de un slug viejo redirige con `permanentRedirect` **sin** la query (leer `searchParams` en ISR también
    rompe el render; la ficha no usa query).
- **Consecuencias.** Cambiar `DIRECTORY_MODE` pide redeploy (las páginas ya generadas pueden vivir hasta 600 s). Un 404
  de ficha también se cachea 600 s, pero lleva el tag del snapshot: publicar algo lo purga. Un componente nuevo de la
  ruta que lea la sesión rompe el ISR: va por cliente o fuera del grupo.

### ADR-024 — Escritura de `SupportSession` desde el consultorio por el canal service (status: ACCEPTED, T3c-1s, 19-oct-2026)

- **Contexto.** Un acceso de soporte no vence (ADR-012, decisión 3 de Martin) y solo terminaba cuando el superadmin salía
  o cerraba sesión: el consultorio lo veía «En curso» sin poder cortarlo (#27, `plf-terminar-acceso-soporte`). Con
  `runWithRls` no se puede: `SupportSession` es TENANT_READONLY desde M7 (una policy **FOR SELECT** por tenant) y
  `guard:isolation` **prohíbe** policies de escritura en esas tablas. Como RLS no tira en UPDATE sino que filtra, el
  UPDATE afectaría 0 filas en silencio: el botón «andaría» y el acceso seguiría abierto. El audit doble va a
  `PlatformAuditEvent`, que es SERVICE_ONLY, y tiene que ir en la **misma** tx que el cierre.
- **Decisión.** `endSupportAccessForTenant({id})` (`lib/support-session-tenant.ts:28`): actor → corte de soporte (el
  propio soporte sale con «Salir de soporte», no por acá) → `tenant.sensitive` → zod → `endSupportSessionForTenantInTx`
  (`lib/support-session-tenant-internal.ts`) dentro de `prismaService.$transaction`, con
  `updateMany({ where: { id, tenantId: actor.tenantId, endedAt: null } })` (`:51-52`) → `endedReason: "tenant"` →
  `auditPlatformInTx` (`platform.support.end`). Es la excepción a «cada action con Actor: `runWithRls`» (AGENTS §4):
  **la barrera es el `where` a mano**, nunca un `update` por id solo (el id lo manda el cliente y en este canal no hay RLS
  que frene el de otro consultorio). `updateMany` condicional en vez de leer-y-escribir: el doble clic re-evalúa el WHERE
  después del commit del primero y afecta 0 filas (un solo audit). Sin policy nueva en M12 (§23.10).
- **Descartado.** Policy FOR UPDATE en `SupportSession` (rompe la clasificación TENANT_READONLY y el guard); función
  `SECURITY DEFINER` (otra superficie de SQL para un caso); dejarlo al superadmin (el consultorio no controla quién lo ve).
- **Consecuencias.** El superadmin no se entera en el momento: cae en su **próximo** request, porque
  `resolveSupportTarget` (`lib/support-session-internal.ts`) exige `endedAt: null` en cada request y borra la cookie. En
  Configuración → Accesos de soporte la fila dice «Lo terminó el consultorio» y el botón «Terminar acceso» (con
  `useConfirm`) se ve solo con `tenant.sensitive` y sin soporte. Cualquier otra escritura de un consultorio sobre una
  tabla TENANT_READONLY o SERVICE_ONLY repite este patrón (service + `tenantId` e `id` a mano + test de aislamiento) y
  lleva su ADR. Test: `tests/integration/as1s-support-end.test.ts` (titular cierra con audit doble, doble clic, Secretaria
  con Configuración no puede, el id de otro consultorio no se toca, soporte no se cierra por acá).

### ADR-025 — Fichas clínicas (status: ACCEPTED, T4, 19-oct-2026)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Plan §24 (brief `wip-20/brief-t4.md`, contratos C-FC1..C-FC11, defaults FC-D22..D32 y FC-UI-D1..D11); commits
`5d07636`..`a2d1dcd` (FC-0 = `fc97be9`), **local, sin push**. M14 `20261021120000_fichas_clinicas` solo en el Docker
local ([RUNBOOK «M14 en prod»](MIGRACIONES-RUNBOOK.md)). Extiende ADR-020 (ver su enmienda T4). «Preservar»: AUDIT
§5.56-61.

- **Contexto.** El cliente principal pidió (16-oct, puntos 2, 8, 9 y 10) fichas con formato, diagnósticos, PDF/Word con
  membrete y firma, compartir con el paciente e importar sus Word. La HC de M9 era texto plano, sin diagnósticos, y por
  EV2-D5 nunca llegaba al portal.
- **Decisión.**
  - **Se evoluciona `ClinicalNote`** (FC-D1), sin tabla nueva de notas. M14 suma `bodyDoc` (jsonb, subconjunto
    ProseMirror), `diagnoses` (snapshot 1..5, el primero es el principal), `authorLicense` e `importSource`;
    `ClinicalNoteRevision` suma `bodyDoc`/`diagnoses`.
  - **`body` derivado.** `validateHcDoc` (`lib/hc-doc.ts:256`, puro, cliente y server) re-arma el doc con la allow-list
    (párrafo, H2/H3, negrita, cursiva, subrayado, listas, hardBreak) y topes de 256 KB / 10.000 nodos / profundidad 12 /
    3 listas anidadas. El server deriva `body = hcDocToPlainText(doc)` (`:353`; `lib/clinical-notes-write-internal.ts:31-35`):
    tope de 20.000, CHECK, búsqueda, impresión y guards siguen sobre `body`. Exactamente uno de `body | bodyDoc`; una
    edición con `body` limpia `bodyDoc`. Nunca HTML. Las notas viejas siguen en texto plano.
  - **Diagnósticos congelados.** La UI manda refs (`icd11 | tenant | kine | text`, FC-D27); el server re-lee y congela
    `{v, source, refId, code, title, uri, release}` (`resolveDiagnosesInTx`, `lib/diagnoses-internal.ts:55`): el título
    del cliente se ignora. Un CIE-11 retirado se rechaza al crear y queda congelado al editar. Licencia CIE-11 MMS
    (CC BY-ND 3.0 IGO): código + título oficial sin tocar + URI (CHECK en la base); `searchText` es nuestro («no OMS»);
    atribución en el selector, PDF, Word y portal (`ICD11_ATTRIBUTION`, `lib/diagnoses-types.ts:16-17`; URI en chico
    junto al código, ZF2 `0822eb3`). El catálogo `DiagnosisCode` es GLOBAL_READONLY y lo escribe solo
    `scripts/diagnosis-import.ts` (owner; nunca borra, retira; freno al retiro masivo max(25, 5 %) salvo
    `--allow-mass-retire`, `:238-240`). Diagnóstico activo solo con la casilla y en la misma tx (FC-D32).
  - **`PatientDocument` inalterable y revocado en la base.** Lo compartido = foto `HcPrintable v1` + PDF en el bucket
    `patient-documents` + sha256 + `sourceDigest` (para «desactualizada»). Uno vivo por ficha (parcial
    `PatientDocument_noteId_live_key`). `patient_document_guard()` rechaza DELETE/TRUNCATE (también al owner), solo deja
    nacer documentos vigentes de una **raíz viva** (`FOR SHARE`) y lo único que cambia es la revocación, una vez
    (`REPLACED | NOTE_VOIDED | MANUAL`). Anular una raíz los revoca en la misma sentencia (trigger); anular una enmienda
    revoca el de la raíz desde la action (enmienda T4 de ADR-020).
  - **Orden de locks nota → documentos.** La tx2 de `shareClinicalNoteWithPatient` toma primero
    `SELECT … FROM "ClinicalNote" … FOR SHARE` (`lib/patient-documents-internal.ts:151-159`) y después revoca/crea;
    anular bloquea la nota y después el trigger toca documentos: mismo orden, sin deadlock (test de dos conexiones en
    `fichas-m14`). Render y subida del PDF van **fuera** de tx (tx1 arma la fuente; tx2 re-gatea y relee la versión: si
    cambió → `changed` y se borra el objeto). Una ficha de otro consultorio llega como P0001 («no es una raíz vigente»),
    no 42501 (el BEFORE INSERT corre antes del WITH CHECK). El mail `portal_document` (sin título ni contenido) sale
    después del commit y nunca bloquea. Rate limits: compartir 30/10 min por usuario y aviso 3/h por paciente (pasado el
    tope se comparte sin mail, `skipped`) (`lib/patient-documents.ts:137-139,172,333`).
  - **El portal lee solo `PatientDocument`** (EV2-D5 revocado acotado). Páginas server `/portal/c/[slug]/documentos`
    (+0 kB de cliente); `lib/portal-documents-internal.ts` con `prismaService`, `tenantId` + `patientId` del ref y
    `select` sin `noteId`, `sourceDigest`, `pdfStorageKey`, `idempotencyKey` ni `sharedBy*`. La clave del PDF **se deriva**
    `{tenantId}/{patientId}/{documentId}.pdf` (`:15-16,163`) y los bytes se verifican contra `pdfSha256`. Si falta el PDF
    se re-renderiza desde la foto, sin logo ni firma escaneada (default para Martin). El guard literal del portal no
    cambia; se suman la allow-list de módulos `lib/hc-*`/`components/hc/*` y el BFS del grafo de imports
    (`tests/helpers/import-graph.ts`).
  - **Descargas con audit antes del primer byte.** Equipo: `GET /api/pacientes/[id]/fichas/[noteId]/[pdf|docx]` y
    `/api/pacientes/[id]/historia-clinica/pdf` (C-FC7): 401 sin sesión, 403 soporte, rate limit (ficha 60/10 min, HC
    completa 5/10 min por usuario), ajena o enmienda → 404 (la ficha se baja por la raíz), `auditSecurityEvent`
    (`clinicalNote.download` / `clinicalRecord.download`, `entity: "Patient"`) **después del render y antes de devolver
    bytes**; audit caído → 503 sin cuerpo (`lib/hc-export-internal.ts:16-18,199`). Portal: `…/documentos/[id]/pdf` proxea,
    audita `patientDocument.download` con ip/ua explícitos antes de los bytes, 30/10 min por IP, y si lo pidió un
    navegador redirige los 429/503/500 a la página con `?e=` (ZF2). La vista en pantalla no se audita (FC-D28). Renderers
    solo server (`serverComponentsExternalPackages`): react-pdf 4.9.0 con Noto Sans + Noto Sans Math, renders serializados
    por proceso con `freshFonts()` (bug de ToUnicode); docx 9.8.1. Topes: PDF 4 MB, HC completa 300 fichas y 60 s.
  - **Subida firmada (archivos de 25 MB, C-FC10).** `requestPatientFileUpload` firma `pending/{tenant}/{fileId}` y
    devuelve un token HMAC de 15 min (clave derivada de la service role, FC-D29, `lib/patient-file-upload-token.ts`); el
    cliente hace PUT por XHR con progreso, sin supabase-js en el bundle; `confirmPatientFileUpload` (`lib/files.ts:439`):
    token → re-gate → replay → `info()` → 64 bytes por `Range` → magic bytes contra la allow-list → `move` → INSERT; si
    algo falla borra el objeto y no crea la fila. El cron diario barre `pending/` > 24 h paginando con `offset`
    (`lib/storage-internal.ts:322-326`). Interruptor `PATIENT_FILES_SIGNED_UPLOAD` (default on) con vuelta al camino
    ≤ 4 MB. Rate limit de pedidos 60/10 min por usuario (`lib/files.ts:351,412`).
  - **Logo y firma** (`lib/practice-assets.ts`): PNG/JPEG con magic bytes y tope de dimensiones; logo ≤ 1 MB con
    `tenant.sensitive`, firma ≤ 512 KB solo la propia; bucket privado `practice-assets`; se embeben en el server. El PDF
    lleva la firma del **autor** de cada ficha, nunca la de quien descarga (FC-D26); si el asset falla, el PDF sale igual.
  - **Respaldo local** (`lib/hc-backup*.ts`, FC-3g): File System Access en Chrome/Edge de escritorio o la PWA; handle en
    IndexedDB crudo (`{tenant}:{user}`), casilla obligatoria «Esta computadora la uso solo yo», permiso pedido **al
    principio del gesto**, bytes desde la ruta auditada, ruta saneada para Windows. En los demás navegadores, descarga.
  - **Bundle.** «Historia clínica» es la primera pestaña e inicial con `clinical.read`; Resumen pasa a diferida con SSR.
    Como `check-bundle-budget` no cuenta los chunks de `next/dynamic`, la tarjeta (`NoteCard`) y el composer
    (`FichaForm`) quedaron **diferidos con SSR + precarga** (`components/patients/profile/views/hc-ssr-parts.ts`, FC-3i1
    `739ed6d`): más allá del fallback de §24.9. Tiptap (`next/dynamic` `ssr:false`, extensiones sueltas, sin StarterKit),
    picker, mammoth, respaldo, Word y `ShareFichaDialog` diferidos; docx/react-pdf solo `server-only` (guards
    `hc-heavy-deps`, `hc-first-load-guard`). La tx 3 del perfil es la «clinical home» (primera página SSR, candidatos del
    composer, deep link): el perfil sigue en 3 tx.
- **Descartado.** Tabla nueva de notas; HTML guardado; PDF guardado en cada ficha (solo al compartir, FC-D6); que el
  portal lea `ClinicalNote` (rompía el guard literal y EV2-D5); importar Word en el server (el .docx nunca viaja,
  FC-D10/D11); firma de quien descarga; `pg_trgm`; StarterKit (138,9 kB gz); spike en Vercel (regla de Martin: las
  verificaciones de Vercel/Supabase van al checklist final de EXTERNAL-CONFIG §0.11).
- **Consecuencias.** Lo compartido es una foto: editar la ficha la deja «Compartida · desactualizada» hasta volver a
  compartir. Revocar no borra (el PDF queda en el bucket; el portal deja de verlo). El catálogo CIE-11 se carga al final,
  en prod; hasta entonces el grupo dice «El catálogo CIE-11 todavía no está cargado» y funcionan propios, kine y texto
  libre. El borrador vive solo en memoria (TTL 12 h, LRU 20, nunca disco: PCs compartidas): un cierre del SO lo pierde.
  La cola serial de render y la subida firmada se miden recién con Vercel/Supabase reales.

### ADR-026 — Cobros online con la cuenta del vendedor (status: ACCEPTED, T5, 22-oct-2026)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Plan §25 (brief `wip-20/brief-t5.md`, contratos C-TP1..C-TP14, defaults TP-D22..D30 y TP-UI-D1..D12, enmiendas de Martin
del 22-oct); commits `a31337c`..`92c600c` (TP-M = `0a8e551`), **local, sin push**. M18 `20261022120000_turnero_cobros_mp`
solo en el Docker local ([RUNBOOK «M18 en prod»](MIGRACIONES-RUNBOOK.md)). «Preservar»: AUDIT §5.62-68 y §5.4 enmendado.
La suscripción del consultorio con Mercado Pago (MPS, T6) es **ADR-027**; WhatsApp reusa el secret box (ADR-029).

- **Contexto.** El único checkout del turnero cobraba con `MP_ACCESS_TOKEN`, la cuenta **de la plataforma**: la plata del
  paciente no llegaba al consultorio (H-TP1, apagado desde TP-0). Martin decidió (§22.1 #4/#5, 19-oct #1-#4): cada
  profesional cobra en **su** cuenta de Mercado Pago, la del consultorio solo la conecta el Titular con 2FA, los
  reintegros se hacen desde Mercado Pago, los links de pago siempre van a nombre de un paciente y todo se construye contra
  un Mercado Pago falso local (sandbox real al final).
- **Decisión.**
  - **OAuth con PKCE por profesional o consultorio, nunca la cuenta de la plataforma.** `startMpConnect({target})`
    (`lib/mp-connect-actions.ts`): `own` exige `actor.practitionerId`; `clinic` exige `account.owner` + `requireStepUp`;
    soporte nunca. El state es una cookie `kine_mp_oauth` firmada (HMAC `kinesoft:mp-oauth-state:v1`,
    `lib/mp-connect/oauth-state.ts:66,144,156`) ligada a usuario + sesión + consultorio + target + nonce, 10 min,
    `SameSite=Lax`, path `/api/mp/oauth`; el `code_verifier` se deriva del nonce (`pkceVerifierFrom`, `:206`). El
    callback `GET /api/mp/oauth/callback` re-chequea el actor, canjea con el verifier, lee `/users/me`, exige que
    `live_mode` coincida con el modo y guarda por el canal service con `tenantId` a mano (precedente ADR-024,
    `saveConnectedAccount`, `lib/mp-connect/accounts-internal.ts:77`). Reconectar la misma cuenta MP conserva
    `webhookRef`; otra cuenta deja la vieja DISCONNECTED con purga a 7 días. La cuenta usada por un cobro sale de
    `resolveChargeAccount` (`:355`): la del profesional imputado ACTIVE → la del consultorio si la política tiene
    `useClinicAccount` → ninguna (se reserva sin cobro, TP-D8). El arranque es por navegación (`location.assign`), sin
    tocar `form-action` de la CSP (TP-UI-D3).
  - **Datos (M18).** `BookingPaymentPolicy` (1:1 con el tenant: OFF/OPTIONAL/REQUIRED, COPAGO/FIXED/PERCENT,
    `useClinicAccount`, nota de cancelación; la escribe `tenant.sensitive`). `MpAccount` (TENANT_READONLY: el consultorio
    la lee, la escriben solo callback, desconectar, delegación y cron por service; `webhookRef` opaco de 128 bits; una
    viva por profesional y una del consultorio, parciales). `MpCredential` (SERVICE_ONLY, sin policy: invisible con
    cualquier GUC) con los tokens **sellados**, `version` para el CAS del refresh rotativo y `purgeAfter`.
    `OnlineCharge` = un cobro = una preferencia de MP con el token del vendedor: `origin TURNERO|LINK`,
    `kind FULL|DEPOSIT|FREE`, `status ACTIVE|AUTHORIZED|PAID|REFUNDED|EXPIRED|CANCELLED`, siempre con paciente y
    profesional imputado, turno opcional (FREE = link sin turno), `publicToken` de 22 caracteres y el comprobante
    (TP-D20). `Payment` **no se tocó**: queda como checkout legado 1:1 con el turno.
  - **Secret box** (`lib/secret-box.ts`, C-TP1): AES-256-GCM con IV de 96 bits, `SECRET_BOX_KEYS="k2:<b64>,k1:<b64>"`
    (la primera sella, todas abren), sobre `v1.<kid>.<iv>.<ct>.<tag>` y AAD
    `kinesoft:secret-box:v1|<propósito>|<recordId>|<campo>` (`:166`; `mpCredentialAad(mpAccountId, campo)`, `:291`): un
    sobre movido de fila, campo o propósito no abre. Clave dev determinista solo sin `VERCEL_ENV`. Rotación con
    `scripts/secret-box-rotate.ts` (dry-run → `--apply`, CAS; la corre Martin). Sistema muestra kids y huellas, nunca la
    clave. Lo reusa WhatsApp (enmienda WA-D2).
  - **Webhook `?acct=`** (C-TP6/C-TP7). Tres líneas aditivas en `app/api/webhooks/mercadopago/route.ts:45-47`: con
    `?acct=` → `handleConnectWebhook` (`lib/mp-connect/webhook-route.ts:52`); sin él, la rama legada igual que antes (§5.4,
    `mp-webhook.test.ts` intacto). `consumeConnectWebhook` (`lib/mp-connect/consume.ts:157`): firma según
    `MP_CONNECT_WEBHOOK_SIGNATURE` (`required` → 401 sin llamar a MP; `fetch-only` hasta resolver S3) → cuenta por
    `webhookRef` (desconocida → 200 ignorado) → **vuelve a pedir el pago con el token del vendedor** (refresca si hace
    falta; `invalid_grant` → REAUTH + 503) → verifica `collector_id`, `live_mode`, ARS y `oc:<chargeId>` de esa cuenta y
    ese consultorio → tx con idempotencia por (id, estado, reintegrado), monto ±5 centavos (distinto → no PAID + aviso),
    `nextChargeStatus` (nunca baja un PAID salvo reintegro o contracargo) y el efecto sobre el turno por un **escritor
    único** (`applyOnlineChargeToBookingInTx`, `lib/booking-copago-internal.ts:28`): REQUIRED PENDING → CONFIRMED; FULL →
    copago PAID + MERCADO_PAGO sin quién cobró y `copagoPaidAt` NULL (TP-D28); DEPOSIT no toca el copago (TP-D7);
    reintegro de FULL → REFUNDED; turno cancelado o ausente → se registra y se avisa. Después del commit:
    `afterBookingsCommitted`, aviso `PAYMENT_RECEIVED` a titulares, profesional, Secretaría y creador del link, y se vence
    la preferencia. La rama legada solo sumó `alsoAgendaOperators: true` (`lib/mercadopago.ts:467`).
  - **Orden de locks Booking → OnlineCharge.** El webhook toma `Booking FOR UPDATE` y después el cobro
    (`lib/mp-connect/consume.ts:211-213`); el cobro a mano (`toggleBilling`) también bloquea el turno
    primero y lee en **una** sentencia estado legado, `paidOnline`, `inFlight`, Σ de señas y los cobros vivos a anular
    (`lib/bookings.ts:2012-2033`, C-TP10 enmendado en T5-Z). Mismo orden en los dos caminos: sin deadlock (test de
    carrera en `tp2c-collect-deposits`). Las preferencias se crean y vencen **fuera** de la tx.
  - **`Booking.onlineDepositCents` solo por trigger.** `INT NOT NULL DEFAULT 0` (sin reescritura de la tabla) = Σ de señas
    PAID del turno. La escribe **únicamente** `online_charge_sync_booking()` (AFTER UPDATE OF status), que además mueve
    `updatedAt`: quien cobra con la versión vieja recibe «stale» y ve la seña. La agenda, la sala, el drawer, el portal y
    los predicados de plata la leen con 0 sentencias nuevas (`listAgendaBookings` estaba a +10 % de su techo). El cable
    de la agenda suma `od` (seña) y `po` (pagado online) al final de `FIELDS`, omitidos en cero.
  - **`online_charge_guard()`** (BEFORE INSERT/UPDATE/DELETE + TRUNCATE): nunca borra; nace ACTIVE sobre una cuenta ACTIVE
    del profesional imputado o del consultorio y con turno de ese profesional; identidad y monto inmutables; transiciones
    fijas (un pago aprobado **siempre** entra, aun sobre un link anulado o vencido: la app avisa); comprobante y anulación
    se escriben una vez. Ninguna constraint que la realidad de MP pueda romper (sin único sobre PAID): un CHECK violado
    sería un webhook en 500 reintentado por días.
  - **Ingresos** (`lib/dashboard.ts`, C-TP11): una sentencia con el legado por `Payment.createdAt`, lo online por
    `approvedAt` y lo manual **neto** de las señas que la recepción vio al cobrar (`:803`, enmienda T5-Z para señas
    reintegradas después del cobro a mano).
  - **Turnero y links.** `decideOnlineCharge` (puro, `lib/online-charge-logic.ts`) decide cobro y monto con el **mismo
    resolver de copago** que la agenda (§5.5). REQUIRED = pasarela de 15 min (era hold de 30 min y TP-D24 confirmaba el pago tardío; **CF4 lo reemplaza**, ver «Pasarela
    de pago de 15 min») + preferencia con `binary_mode` que vence con ella; OPTIONAL deja elegir. Los links (`lib/payment-links*.ts`) exigen `billing.collect` (o `collectOwn` para lo
    propio) y **delegación** del dueño de la cuenta salvo que el actor sea su dueño; uno vivo por turno; página pública
    `app/(booking)/pagar/[token]` server, sin datos del paciente y con un GET que nunca escribe.
  - **Modos y Mercado Pago falso** (C-TP2/C-TP12): `MP_CONNECT_MODE=off|fake|sandbox|live` (default `off`, leído en cada
    llamada). `fake` frena el boot si hay `VERCEL_ENV` o `VERCEL` y el getter cae a `off` (`lib/env.ts:250-260`);
    `app/api/mp/fake/[...path]` da 404 fuera de fake. El fake (`lib/mp-connect/fake-mp.ts`) emula autorización, token con
    PKCE y refresh rotativo, `/users/me`, preferencias, pagos y checkout, y **POSTea firmado a la ruta real** del webhook
    con su `?acct=`. Lo usan los tests (`tests/helpers/mp-connect-fake.ts`), el E2E y `npm run dev:mpfake` (que nunca
    lee `.env*`). `scripts/diagnose-mp-connect.ts` verifica los supuestos S1-S11 contra el fake (CI) y contra el sandbox
    (Martin, al final). Con `off` se esconden «Cobros», «Mi Mercado Pago» y «Cobros online» (regla «lo que no funciona se
    quita»). `TURNERO_CHECKOUT` queda en el enum pero nadie lo lee; el atajo de desarrollo que marcaba un turno pagado salteando el webhook se borró (TP-3z): lo reemplaza el simulador.
  - **Cron diario, etapa `mp_connect`** (`runMpConnectMaintenance`, `lib/mp-connect/cron-internal.ts:202`): refresca
    tokens a < 30 días con CAS sobre `version`, marca REAUTH ante `invalid_grant` (aviso «Reconectá tu Mercado Pago»),
    purga credenciales vencidas sin cobros vivos, vence cobros ACTIVE pasados y anula los de turnos cancelados o
    ausentes; con presupuesto e idempotente.
- **Descartado.** Sumar `kind` a `Payment` (1:1 con el turno por `bookingId @unique`: seña + link del resto no entran y
  sacar el único rompía el upsert del código viejo durante el deploy); cobrar con la cuenta de la plataforma y repartir
  (`marketplace_fee`; comisión 0, TP-D11); confiar en la firma del webhook como única autenticidad (S3 sin resolver);
  escribir `onlineDepositCents` desde la app (dos escritores = deriva); sandbox real durante el desarrollo (regla de
  Martin: nada contra servicios reales salvo pedido expreso).
- **Consecuencias.** Perder `SECRET_BOX_KEYS` obliga a reconectar todas las cuentas (backup en el gestor de contraseñas,
  claves distintas por entorno). Hay una escritura de `Booking` por trigger: el consumidor emite el realtime explícito y
  la palanca de emergencia es `DROP TRIGGER` (decide Martin). S3 (firma de pagos con token de vendedor) y S5 (si MP
  notifica también la URL del panel sin `acct`) se resuelven recién con el sandbox; mientras tanto el flag `required`
  hace que MP reintente sin perder nada. Un AUTHORIZED que MP nunca resuelve no vence solo: desde PEND-b (`2a05d51`)
  Plataforma → Sistema lista los que llevan más de 7 días (`lib/platform-system-logic.ts:98`).

## T6 y T7 (22/23-oct-2026): TV, WhatsApp y suscripción con Mercado Pago

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Plan §26 (brief `wip-20/brief-t6t7.md`; olas X0-X9, contratos C-TV, C-WA1..9 y C-MPS2..12). Commits `b019d7c`
(MIG) .. `609da3c` (ZF3), **local, sin push**. Migraciones solo en el Docker local, en orden de timestamp:
**M17** `20261023120000_reception_displays` → **M15** `20261024120000_whatsapp_messaging` → **M16**
`20261025120000_saas_mp_subscriptions` (las tres aditivas y **antes** del deploy; orden para prod en
[PUSH-DIA](historico/PUSH-DIA.md) y el RUNBOOK). Las tres features se despliegan **apagadas por flag** (`WHATSAPP_MODE=off`,
`SAAS_BILLING_MODE=off`; `/tv` sin pantallas dadas de alta no muestra nada) y se construyeron contra simuladores
locales: nada contra Meta, Mercado Pago ni una TV reales. «Preservar»: AUDIT §5.69-81 y §5.4 enmendado; hallazgos en
[AUDIT «Ronda T6/T7»](AUDIT.md).

### ADR-027 — Suscripción con Mercado Pago: débito, checkout por cargo o transferencia (status: ACCEPTED, T6/MPS, 22-oct-2026)

- **Contexto.** ADR-016 cobraba a mano. Martin (§21.7, §22.6 MPS-D7): débito el día 4, «Pagar con Mercado Pago» por
  cargo o transferencia; subida con proporcional, bajada programada, baja a fin de período. Cuatro hallazgos del
  relevamiento cambiaron el diseño (§26.6): el CHECK de M8 rompía el sobrepago por MP; el `consumeWebhook` legado usa el
  SDK (siempre api.mercadopago.com); la subida corre con el rol app, que no escribe ajustes; el E2E tenía
  `MP_WEBHOOK_SECRET` vacío.
- **Decisión.**
  - **Tres métodos** (`SaasSubscription.collectionMethod`, M16): `AUTO_DEBIT` (preapproval de MP), `MP_CHECKOUT` (un
    link por cargo) y `TRANSFER` (comprobante, como ADR-016; se ofrece solo con `SAAS_BILLING_TRANSFER_INFO`, ZF3).
    `setCollectionMethod` acepta solo `TRANSFER|MP_CHECKOUT`: `AUTO_DEBIT` llega cuando MP autoriza
    (`lib/saas-billing-mp.ts:141`). Todas las actions del consultorio van con `requireAccountBilling` +
    `withAccountWritable` y step-up en lo que toca plata (`:11-15`).
  - **Puerto** `lib/mercadopago-saas.ts`: token de la plataforma leído en vivo, **nunca tira** (`R<T>`) y **nunca corre
    dentro de una tx** (`:16-18`; una llamada dura hasta 8 s). Checkout con `binary_mode`, 72 h
    (`SAAS_CHECKOUT_TTL_MS`, `:86`), referencia `saas:<tenant>:<cargo>` y `notification_url …?scope=saas` (`:374`;
    `SAAS_MP_CHECKOUT_NOTIFY=panel` la omite).
  - **Ajustes solo-inserción** (`SaasAdjustment`, TENANT_READONLY): CREDIT, DEBIT, PRORATION y CARRYOVER. El trigger
    `saas_adjustment_guard()` rechaza UPDATE, DELETE y TRUNCATE salvo la imputación `appliedChargeId` NULL → valor
    (M16 `migration.sql:107-116`; BYPASSRLS no saltea triggers). `composeCharge` (`lib/saas-billing-logic.ts:332`) nunca
    da menos de 0: el CREDIT que cruza el 0 se parte en CARRYOVER(+) y un CREDIT nuevo(−) con `splitFromId` al original.
    VOID re-pende todos los ajustes y WAIVE solo los CREDIT, insertando **copias** que conservan la cadena
    `splitFromId` (`lib/saas-billing-internal.ts:880`, ZF1).
  - **Árbol de pagos.** El excedente de un pago se parte en un hermano con `splitFromId = raíz` (`:493`), sin copiar los
    ids de MP (son UNIQUE); M16 reemplaza `SaasPayment_source_mp_check` por uno estrictamente más laxo que acepta el
    hermano (`migration.sql:76-79`). Un reintegro reintegra la raíz y todos sus hermanos, reabre los cargos y recalcula
    el estado (`refundPaymentTreeInTx`, `:611`).
  - **Orden de locks** Tenant → Subscription → Charge → Payment → Adjustment (`lockTenant`/`lockSubscription`,
    `:116,122`).
  - **Webhook.** Dos líneas aditivas en `app/api/webhooks/mercadopago/route.ts:49-50`, después de `?acct=`: `scope=saas`
    o un topic de suscripción (`isSaasTopic`, `lib/saas-mp-webhook-route.ts:43`) → `handleSaasWebhook` (`:89`): firma
    **siempre** con `MP_WEBHOOK_SECRET` leído en vivo (sin secreto → 503; inválida → 401 sin llamar a MP), `data.id`
    validado con la regex del topic y **re-fetch** con el token de la plataforma. En la rama legada, una línea delega
    el pago con referencia `saas:` (`lib/mercadopago.ts:261`) y otra corta el SDK con el MP falso (`:257`, nunca en
    Vercel). Sin `saas:`, el legado sigue byte a byte (`tests/integration/mp-webhook.test.ts` sin cambios).
  - **Consumidores** (`lib/saas-billing-mp-internal.ts`): `consumeSaasMpPayment` (`:351`) exige collector = la
    plataforma, ARS y un tenant existente; aprobado → al cargo si está OPEN, si no a cuenta; monto distinto → se registra
    con nota; reintegro → árbol; P2002 → un reintento (`:109`). El débito apunta al período de `periodStartForDebit`;
    `authorized` del pendiente lo promueve (salvo débito bloqueado o baja, `:511`, ZF1); `cancelled` desde MP apaga el
    débito y avisa.
  - **Sync y conciliación** (`lib/saas-mp-sync-internal.ts`, MP siempre fuera de tx, `:14`): `desiredDebit` lleva el
    monto del preapproval a la proyección los días 3-4 y al saldo del cargo los días 5..reintento (`:257`, ZF1).
    `runSaasMpReconcile` (`:759`) es la etapa **4b** del cron (solo `mp`): ≤ 50 suscripciones (`SAAS_MP_RECONCILE_MAX`,
    `:87`), un GET y un PUT solo si difiere, ≤ 10 s (`MP_RECONCILE_BUDGET_MS`, `lib/saas-billing-internal.ts:1519`).
    Un preapproval pendiente de más de 7 días se cancela (MPS-D17). **`runDaily` no cambió.**
  - **Plataforma** (`lib/platform-billing.ts`): permitir/bloquear el débito, ajustes CREDIT/DEBIT, re-anclar al 4,
    deshacer baja, anular bajada, precio a medida atado al plan (`customPricePlan`, MPS-D14).
  - **Re-anclaje** (`lib/saas-reanchor-internal.ts`, `scripts/saas-reanchor.ts`): dry-run en READ ONLY por defecto,
    `--apply`, exige BYPASSRLS (`:220`), idempotente, y **no toca** `autoDebitAllowed` (`:17`, ZF1).
- **Descartados.** Imputaciones en tabla aparte (el hermano partido ya era el modelo de ADR-016); un topic nuevo en el
  camino legado; la subida con el rol app (no puede escribir el ajuste); MP dentro de una tx; mandar `billing_day` a MP
  (MPS-D23, salvo que S1 lo exija).
- **Consecuencias.** Con `SaasPlanConfig.priceCents` en null el débito solo funciona con precio a medida (queda
  pausado, `no_price`). Los supuestos de MP sin consola (S1-S10 de `scripts/diagnose-mp-subscriptions.ts`: firma de los
  avisos de preapproval, mínimo de débito, `billing_day`) se verifican en sandbox; hasta entonces todo se re-pide.
  Activación: `off` → `manual` → sandbox S1-S10 → `mp` ([PUSH-DIA](historico/PUSH-DIA.md) G).

### ADR-028 — Pantalla de la sala (TV) como dispositivo sin Actor (status: ACCEPTED, T7/TV, 22-oct-2026)

- **Contexto.** Una TV de la sala de espera muestra a quién llaman, todo el día, sin nadie logueado (§21.8, §22.7).
- **Decisión.**
  - **Modelo** `ReceptionDisplay` (M17): nombre, sede, modo de nombre (`SHORT_NAME`/`TURN_TIME`), tema, video
    (`mediaKind` + `mediaRef` canónico, nunca la URL cruda), estado de vínculo. Categoría por defecto del guard: el staff
    escribe con RLS; el dispositivo, por `prismaService` con `id` + `tenantId` a mano.
  - **Vínculo de un uso.** El staff genera un código de 8 caracteres Crockford (`PAIRING_CODE_LEN`,
    `lib/reception-displays-types.ts:47`) que vence a los 10 min; se guarda como HMAC con clave derivada del server
    (`kinesoft:tv-pair:v1`, `lib/display-pairing-internal.ts:44,64`: 40 bits se revierten offline con un sha256 pelado).
    `pairDisplay` (`lib/display-device.ts:66`): rate limit 10/10 min y 30/h por IP (`:70-73`), CAS por `$executeRaw`
    con `count === 1` (no `updateMany`: pisaría `updatedAt`, el CAS del drawer, `:20-21`), audit `display.paired` y el
    mismo mensaje ante cualquier fallo.
  - **Cookie `kine_tv`** (`:34-39` de los tipos): `path=/tv`, Strict, httpOnly, 180 días con renovación a los 30, valor
    `v1.<id>.<secret>.<día>`; el secreto (32 bytes) se guarda como sha256 y se compara con `timingSafeEqual`
    (`lib/display-pairing-internal.ts:97-102`).
  - **Sesión y feed** (`lib/display-device-internal.ts`): `resolveDisplaySession` (`:88`) valida cookie → hash → no
    revocada → acceso abierto (`publicSurfacesOpenFor`, `:126`) → módulo `salaEspera` con grants y revokes (`:133`).
    `getDisplayFeed`: 30/min por pantalla y 240/min por IP (`lib/display-device.ts:151,157`). `touchDisplaySeen` escribe
    a lo sumo una vez por minuto y por SQL crudo (`:230-239`). Sede principal = también los turnos sin sede.
  - **Feed sin PHI** (`lib/display-feed-state.ts`): `label` = nombre corto u hora del turno, `key` = sha256 de
    `bookingId|calledAt` recortado a 16 (`:83-84`); nunca apellido, DNI, teléfono, servicio, notas ni ids. La salida
    pasa por `DisplayFeedSchema` strict (`:130-133`): si sobra una clave, 500 antes que fuga.
  - **Realtime.** `mintDisplayRealtimeToken` (`lib/realtime-display-token.ts:31`) firma con el mismo
    `signRealtimeToken({tenantId})` (`:67`): mismos claims y mismo topic, **M5 sin cambios** (TV-D12). Rate limit
    `rt:display:<id>` 30/10 min (`:27,61`). Con driver `local`, solo polling (TV-D13).
  - **Cliente** (`components/tv/`): polling de 15 s ±20 % de jitter, refetch por realtime, desfase de reloj por
    `serverNow`, `rate_limited` espera 4× (`use-display-live.ts:13-29`); kiosco con cursor oculto a los 3 s,
    `wakeLock` re-adquirido y recarga diaria a las 04:00 AR (`use-kiosk.ts:7-22`). Layout sin providers ni framer,
    `noindex` y manifest propio (`app/(display)/tv/layout.tsx:14-20`); el manifest pasa por fuera del mantenimiento
    (`middleware.ts:239-243`).
  - **YouTube nocookie.** `parseYouTubeUrl` (`lib/youtube.ts:58`) entiende watch, youtu.be, shorts, `/live/`, listas y
    vivos de canal; `MEDIA_REF_RE` (`:23`) son las mismas regex que el CHECK de M17 (test de paridad). El reproductor
    habla por `postMessage` solo con el origen exacto `https://www.youtube-nocookie.com`; errores fatales
    `[2,5,100,101,150,153]` → se oculta y reintenta (`lib/youtube-player-protocol.ts:14,21`). Con DUCK baja el volumen
    12 s al llamar.
  - **CSP enforced en `/tv`** (`next.config.mjs:182-216`): `frame-src` solo nocookie, `connect-src` same-origin +
    Supabase, sin imágenes de Storage, `frame-ancestors 'none'`. El Referrer-Policy global no se pisa (sin Referer
    YouTube da error 153). `Permissions-Policy` de `/tv` repite las globales (en Next la última entrada pisa). Grupo de
    bundle `display` ≤ 125 kB, bloqueante (`scripts/bundle-groups.mjs:45`).
  - **Staff** (`lib/reception-displays.ts`): `agenda.operateAll` + `assertModule("salaEspera")` (`:123-124`), tope de
    10 vivas (`MAX_LIVE_DISPLAYS`), CAS, sede del tenant y `auditInTx` sin el código. UI: «Pantallas» en los dos
    headers de `/sala`, drawer diferido.
- **Descartados.** Un topic propio de realtime (cambiaba M5); re-llamado (un llamado nuevo es otro par
  `(bookingId, calledAt)`); `referrer: same-origin`; CSP enforce global (TV-D9: después de Sentry y 2 semanas de
  reportes).
- **Consecuencias.** Sin `SUPABASE_SERVICE_ROLE_KEY` la clave del código es por lambda (igual que soporte). El riesgo
  son los navegadores de Smart TV: el spike en una TV real va al QA después del push (recomendado Chromecast / Fire TV o
  Chrome `--kiosk`).

### ADR-029 — WhatsApp Cloud API por consultorio (status: ACCEPTED, T6/WA, 22-oct-2026)

> **Enmendado por ADR-062 (GA WA2, 25-nov):** desde M42c hay una cuenta del consultorio y una por profesional (con
> coexistencia), remitente por turno, aviso de cancelación, recordatorio único y respuesta automática editable. Lo de abajo
> que dice «una cuenta por consultorio» o «índice parcial de M15» se lee con esa enmienda.


- **Contexto.** Cada consultorio manda desde **su** número (§21.6, WA-D1..D16): turno agendado, reprogramado,
  recordatorio con «Confirmo» / «No puedo ir», compartir la ficha, con consentimiento del paciente. Todo se construyó
  contra un **Meta falso**: Meta aprueba la app recién al final.
- **Decisión.**
  - **Modo** `WHATSAPP_MODE=off|fake|sandbox|live`, default `off` (`lib/env.ts:236`). `whatsappMode()`
    (`:730-736`) lo lee en cada llamada: `live` en Preview = `off`; `fake` solo fuera de Vercel
    (`fakeGraphAllowed`, `:742`), y en Vercel frena el boot (`:380`). En Production `sandbox`/`live` exigen App ID,
    App Secret, Config ID, Verify Token y `SECRET_BOX_KEYS` (`:387-401`).
  - **Simulador de Meta** (`lib/whatsapp/fake-graph.ts`, `app/api/whatsapp/fake/[...path]`, 404 si
    `!fakeGraphAllowed()`): popup de alta embebida, `debug_token` con scopes, plantillas que se aprueban por webhook
    firmado, media, mensajes con estados sent → delivered → read, números mágicos (131026, 131042, timeout, 130429) y
    panel con Confirmo, No puedo ir, BAJA, ALTA, calidad y PARTNER_REMOVED.
  - **Alta embebida v4** (`lib/whatsapp/account-internal.ts:180`): cookie `kine_wa_signup` atada a usuario + sesión +
    tenant + nonce (10 min, `path=/configuracion`); canjea el `code` (vive 30 s), `debug_token` con `app_id` propio y el
    WABA dentro de los `target_ids` de **los dos** scopes (`:214`); número vivo en otro consultorio → `in_use` (`:234`);
    sella token y PIN con `waCredentialAad` (`:136-137`); pasos retomables SUBSCRIBED → REGISTERED → TEMPLATES → DONE.
    Solo el Titular con step-up (`lib/whatsapp-actions.ts:7,112`). La plantilla con header DOCUMENT sube su muestra por
    Resumable Upload (`uploadHeaderSample`, `lib/whatsapp/graph.ts:405`). La CSP de Facebook se habilita **solo** en
    `/configuracion` (`next.config.mjs:219-229`).
  - **Graph** (`lib/whatsapp/graph.ts`, el único archivo que conoce `graph.facebook.com`; lo fija
    `tests/unit/whatsapp-guard.test.ts`): nunca tira, 8 s o 2,5 s inline (`:30-31`), y cada envío lleva
    `biz_opaque_callback_data` = nuestro id (`:551`): tras un timeout la fila queda SENDING y el `sent` que llega con
    ese id la cierra sin reenviar. Riesgo aceptado: si el estado no llega antes de que venza el lock (10′), se reenvía
    y el paciente recibe el aviso dos veces (`lib/whatsapp/outbox-internal.ts:441`; Graph no deja preguntar por el id).
  - **Cola, escritor único** (`lib/whatsapp/outbox-internal.ts`, `prismaService` con `tenantId` a mano): `enqueue` con
    `ON CONFLICT DO NOTHING` (`:179-192`); `dispatch` (`:311`) hace CAS QUEUED → SENDING con lock de 10 min
    (`WA_LOCK_MS`, `:63`), **re-chequea** elegibilidad, consentimiento, número, plantilla APPROVED, cuenta ACTIVE y
    modo, y envía **fuera de tx**; `applyStatus` monótono (`:576`); reintentos 1′, 5′, 30′, 2 h. Nadie más escribe
    `WhatsAppMessage` (WA-D24).
  - **Hook post-commit** = paso 3 de `afterBookingsCommitted`, después del publish y en su propio try
    (`lib/booking-events-internal.ts:100-110`): con `off` corta **antes** del `import()`, **0 sentencias**. Con modo
    prendido (`lib/whatsapp/booking-hook-internal.ts:80`): cuenta cacheada ACTIVE en el mismo modo (`:91`), una query
    de turnos + consentimiento, claves `bc:`/`bm:`/`bs:` e inline ≤ 3 mensajes en ≤ 2,5 s con breaker de 60 s tras 3
    timeouts (`:32-46`). Firma C-SV3 intacta.
  - **Webhook** `app/api/webhooks/whatsapp/route.ts`: GET verify challenge; POST con tope de 1 MB (413), firma
    `X-Hub-Signature-256` con el **App Secret sobre los bytes crudos** (`:58-68`, `verifyMetaSignature`
    `lib/whatsapp/crypto.ts:23-33`, tiempo constante); inválida → 401. Error interno al procesar `messages` → 500 para
    que Meta reintente (ZF2, `:21,83`): el claim del `wamid` va en la misma tx que el efecto, el reintento no duplica.
  - **Respuestas** (`lib/whatsapp/reply-internal.ts`): «Confirmo» / «No puedo ir» por UPDATE SQL de
    `patientConfirmedAt` / `patientCancelRequestedAt` + `patientReplyFor`, **sin mover `updatedAt`** (WA-D22,
    `:361-368`); si el turno se movió → `stale`. «No puedo ir» avisa en la campana (`BOOKING_PATIENT_REPLY`) y **no
    cancela** (WA-D7). BAJA revoca el consentimiento de todos los pacientes del consultorio con ese número y cancela lo
    encolado (`:389-399`); ALTA re-otorga solo a los REVOKED. Texto libre → respuesta automática como mucho una cada
    24 h (`:87`); el texto nunca se guarda.
  - **Cron** `app/api/cron/whatsapp` a las 18:00 AR (`vercel.json:31`, `0 21 * * *`; fuera de `runDaily`):
    recordatorios de mañana (≤ 2000 por consultorio, `lib/whatsapp/reminders-internal.ts:49,118`), drenado, vencidos →
    EXPIRED y sync de plantillas y calidad.
  - **Consentimiento anclado** a `Patient.waPhoneE164` (WA-D17, sin backfill): GRANTED exige el celular actual
    normalizado; si cambia el teléfono, se deja de mandar; REVOKED conserva el número (`lib/whatsapp/consent-internal.ts:16-18`).
    El turnero no pisa una ficha existente con otro número ni revierte una BAJA (`lib/public-booking-wa-consent.ts:39`,
    ZF2).
  - **Regla única «WhatsApp activo»** (`lib/whatsapp/active-internal.ts:29-45`, ZF2): `channel` = modo ≠ off + cuenta
    ACTIVE en el mismo modo (agenda, paciente, portal); `notices` = además algún aviso automático prendido (lo que
    promete el turnero). Con `off` corta antes de leer.
  - **Plantillas** (`lib/whatsapp/templates.ts`, única entrada de parámetros): nombre, consultorio, fecha y hora; nunca
    servicio, notas, diagnóstico ni profesional (WA-D16). Teléfono en la base como HMAC (`kinesoft:wa-phone:v1`,
    `lib/whatsapp/crypto.ts:59`) + máscara; la cola no guarda cuerpo.
- **Descartados.** `WHATSAPP_TOKEN_KEYS` (se usa `SECRET_BOX_KEYS`, propósito `wa-credential`); `waitUntil` (envío
  inline acotado + re-drenado); `libphonenumber-js` (se reusa `lib/phone-e164.ts`); cancelar desde «No puedo ir»;
  `Patient.phoneE164` con backfill; mails de turno (backlog, WA-D27).
- **Consecuencias.** Los textos de las plantillas, del consentimiento (Ley 25.326) y de las respuestas automáticas son
  **borradores** de Martin antes de `live`. Los supuestos de Meta sin consola son S1-S13 de
  `scripts/diagnose-whatsapp.ts` (S1-S7 y S12 automáticos con `--sandbox`; el resto manual). Perder `SECRET_BOX_KEYS`
  obliga a reconectar. Activación: Meta (verificación del negocio, Tech Provider) → sandbox → `live`
  ([EXTERNAL-CONFIG](EXTERNAL-CONFIG.md)).

### Módulos nuevos de T6/T7

| Módulo | Qué es |
| --- | --- |
| `lib/reception-displays{,-types}.ts` · `lib/display-feed-state.ts` | TV: actions del staff, tipos y constantes; feed puro sin PHI |
| `lib/display-pairing-internal.ts` · `lib/display-device{,-internal}.ts` · `lib/realtime-display-token.ts` | TV: código y cookie, sesión/feed/vínculo del dispositivo sin Actor, token realtime |
| `lib/youtube.ts` · `lib/youtube-player-protocol.ts` | Parser de YouTube (nocookie, vivos, listas) y protocolo `postMessage` |
| `app/(display)/tv/**` · `components/tv/**` · `components/sala/displays/**` | `/tv` (vínculo, pantalla, manifest) y «Pantallas» en `/sala` |
| `lib/whatsapp/{types,logic,templates,copy}.ts` | WA puro: elegibilidad, series, estados, errores, respuestas, plantillas |
| `lib/whatsapp/{crypto,graph,fake-graph,fake-graph-html}.ts` · `app/api/whatsapp/fake/[...path]` | Firma, hash del teléfono, cliente de Graph y simulador de Meta |
| `lib/whatsapp/{account,outbox,booking-hook,webhook,reply,reminders,document,consent,active}-internal.ts` | Cuenta, cola, hook, webhook, respuestas, cron, documentos, consentimiento y regla «activo» |
| `lib/whatsapp-{actions,booking-actions,consent-actions,patient-ui}.ts` · `lib/portal-whatsapp-consent.ts` · `lib/platform-whatsapp-read.ts` | Actions y lecturas de staff, paciente, portal y Plataforma |
| `app/api/webhooks/whatsapp` · `app/api/cron/whatsapp` | Webhook de Meta y cron de las 18:00 AR |
| `lib/saas-mp-logic.ts` · `lib/mercadopago-saas.ts` · `lib/mp-connect/fake-mp-saas.ts` | MPS puro (día 4, débito deseado, referencias), puerto de MP de la plataforma y simulador de preapprovals |
| `lib/saas-billing-mp{,-internal}.ts` · `lib/saas-mp-sync-internal.ts` · `lib/saas-mp-webhook-route.ts` | Actions del consultorio, consumidores, sync/conciliación y rama SaaS del webhook |
| `lib/saas-billing-schedule-internal.ts` · `lib/saas-adjustments-internal.ts` · `lib/saas-reanchor-internal.ts` | Bajadas, bajas y subidas; ajustes solo-inserción; re-anclaje al 4 |
| `scripts/{saas-reanchor,diagnose-whatsapp,diagnose-mp-subscriptions,prod-precheck,qa-tenants,dev-safe}` | Scripts que corre Martin (re-anclar, sandbox, precheck/postcheck de prod, consultorios QA) y `npm run dev` seguro |

## PV (27-oct-2026): antes de vender

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Plan §27 (brief `wip-20/brief-pv.md`; olas Q0..Q5 y Z). Commits `f9099b1` (Q0, M19) .. `dcec562` (ZF2), **local, sin
push**. Una migración: **M19** `20261027120000_support_tickets`, aditiva y **antes** del deploy, última del orden M12 →
M14 → M18 → M17 → M15 → M16 → M19 ([PUSH-DIA](historico/PUSH-DIA.md), [RUNBOOK «M19 en prod»](MIGRACIONES-RUNBOOK.md)).
Hallazgos y enmiendas de §5.4 / §5.27 en [AUDIT «Ronda PV»](AUDIT.md#ronda-pv).

### ADR-030 — Tickets: todo contacto y soporte entra a Plataforma (status: ACCEPTED, PV/TK, 27-oct-2026)

**Contexto.** Decisión de Martin (27-oct): «que todos los contactos de formularios y consultas a soporte vayan a la parte
de /plataforma de Superadmin, y se abran como "tickets" para resolver desde ahí». Antes había `mailto:` sueltos (alta
asistida, suspendido, cuenta desactivada, banner de acceso, onboarding, footer) y el mail se perdía si Resend rechazaba.

**Decisión.**
- **Una entrada pública, `/contacto?motivo=<slug>`** (`app/contacto/page.tsx:102`), que decide **por la sesión**, no
  por el link: anónimo (o paciente del portal sin membresías) → form de lead (`lib/leads.ts`); consultorio usable →
  redirect a Configuración → Soporte `?tab=soporte&nuevo=<slug>` (`:132`); suspendido, desactivado o en alta → form con
  la identidad sacada de la sesión (`components/contact/session-ticket-form.tsx`). Los slugs y el mapa slug ↔ origen
  son puros (`lib/support-ticket-sources.ts:93`, desconocido → LANDING). Se borraron los `mailto:` públicos de soporte.
- **`submitSessionTicket`** (`lib/tickets.ts:142`): destino e identidad **siempre** de `getAccessSnapshot` +
  `sessionBlockOf`, nunca del form. Escribe por `prismaService`: es una superficie sin Actor (`getActor` tira
  justamente para el usuario bloqueado). Suspendido → hilo TENANT de ese consultorio (D-TK5). El ticket existe aunque
  falle el mail.
- **Triage en `/plataforma/mensajes`** con la etiqueta «Tickets» (D-TK2; la ruta no cambia): etapas Nuevo / En curso /
  Resuelto, filtro por origen, tarjeta de contacto, «Tomar», notas internas. Responder también toma. Todo export de
  `lib/platform-inbox.ts` arranca con `requirePlatformAdmin` (`:189`, `:610` `takeInboxThread`, `:653` `addInboxNote`);
  se siguen aceptando los params viejos de la URL.
- **M19 sin `ALTER TYPE`:** columnas `source`, `platformTakenAt`, `platformTakenById` en `SupportThread` + enum
  `SupportTicketSource` (10 valores) + CHECK origen ↔ kind (tolera NULL mientras convive el código viejo) y CHECK
  tomado ⇔ autor. **«En curso» = OPEN + `platformTakenAt`**: el consultorio sigue viendo Abierta / Cerrada y el código
  viejo lee todos los hilos. `ticketSourceOf(kind, null)` cubre las filas sin origen.
- **`SupportTicketNote` es SERVICE_ONLY** (ENABLE + FORCE, cero policies; FK RESTRICT; cuerpo 1..2000): el consultorio
  nunca la ve, ni con `kinesoft_app`. Solo-inserción.
- **Audit:** responder y cambiar estado van por `auditPlatformInTx` (el consultorio los ve); **tomar y anotar van solo
  por `auditPlatformGlobalInTx`** con `tenantId` en la fila global (`lib/platform-inbox.ts:635,679`), y el payload no
  lleva el texto de la nota (ZA B2: antes salía en el export del consultorio).
- **Topes:** 5 por hora en el limitador (`ticket:user:<hash>`) y 5 cada 24 h en la base por `createdById`; el conteo
  diario va bajo `pg_advisory_xact_lock` por usuario en la misma tx que el insert (`lib/tickets.ts:81`, ZA B5; test
  `tk-s1-ticket-cap-race`).
- **El form público no acepta orígenes de sesión** (`PUBLIC_LEAD_SOURCES`, `lib/leads.ts:72`: sin ACCOUNT_DISABLED ni
  ONBOARDING; ZA B1) y el lead sin usuario se muestra con «Identidad: Sin verificar (formulario web)»
  (`components/plataforma/inbox/inbox-logic.ts`): nadie se hace pasar por la dueña de una cuenta desde la landing.

**Descartado.** Estado nuevo en el enum (rompe el código viejo entre M19 y el deploy); mail a soporte como canal
principal (se pierde con Resend caído); ruta nueva `/plataforma/tickets` (rompe links guardados sin ganar nada).

### ADR-031 — Cierre por inactividad en la PC compartida (status: ACCEPTED, PV/IN, 27-oct-2026)

**Contexto.** «Mantenerme conectado» destildado (H-SESS, cookies de sesión sin `maxAge`) no alcanza: Chrome «Continuar
donde lo dejaste» las restaura y la pestaña de la recepción queda abierta horas (AUDIT `sesion-restaurada-por-chrome`).

**Decisión.**
- **Solo con «Mantenerme conectado» destildado** (`kine_session_mode=ephemeral`; `idlePolicyFor`,
  `lib/idle-logout.ts:39`). La sesión persistente sigue como siempre (D-IN1).
- **15 min sin uso, aviso «¿Seguís ahí?» 60 s antes** (`lib/idle-logout.ts:19,21`; `components/layout/idle-warning-modal.tsx`).
- **Cookie `kine_idle = "<lastSec>.<minutes>.<tag>"`**, escrita por el cliente (`components/layout/idle-logout.tsx`)
  como mucho cada 5 s **en hora del server** (el layout le pasa `serverNowMs`), con minutos acotados 5..480 al leerla.
  `tag` = hash del `session_id` de GoTrue (`idleSessionTag`, `lib/idle-logout-internal.ts:19`): una cookie vieja de otro
  login en el mismo navegador no cierra la sesión actual (`isIdleExpiredOnServer` con tag distinto → false). La
  cookie sincroniza las pestañas; `BroadcastChannel("kine-idle")` solo acelera.
- **El server redirige a `/login?reason=idle` antes de cualquier loader** (`app/(app)/layout.tsx:79-80`, gracia de
  60 s, `IDLE_SERVER_GRACE_MS`), y el login pinta `IdleExpired` y cierra la sesión. **Por qué redirect y no un aviso en
  el layout** (lo que decía el brief): en Next 14 la página hija se renderiza aparte del layout (va en el `seedData`
  del payload RSC), así que aunque el layout no pinte `children` la página corre sus loaders y su salida viaja en el
  HTML. `redirect()` corta el render entero.
- **Alcance:** todo `(app)` incluida `/sala` (D-IN3), más (ZF1b, ZA M2) `app/cuenta/layout.tsx:20` y
  `app/(platform)/layout.tsx:44` (redirigen) y los exports `GET /api/pacientes/export` y `/api/agenda/export` (**401**
  antes de leer datos). `/plataforma` no monta el temporizador del cliente: solo bloquea si la cookie de esa sesión ya
  venció. Quedan afuera `/tv` y el portal.
- **Server actions:** no chequean la cookie; dependen de que el cliente cierre en T (en navegación blanda Next no
  re-renderiza el layout y manda `IdleLogout`). Aceptado como diseño.
- **Sign-out con GoTrue caído** (HD-2, `app/api/auth/sign-out/route.ts:38-53`): si `signOut()` devuelve `{ error }`
  se expiran a mano todas las `sb-*` y se loguea; el cierre por inactividad no queda a medias.

**Límite.** La cookie la escribe JS (no es httpOnly): quien tenga la PC puede editarla y estirar la sesión. Es
protección contra el uso casual de una PC compartida, no contra alguien con acceso a la consola del navegador; para eso
está el cierre explícito y la sesión persistente apagada.

### Legales y renombre (PV/LG y PV/BR, 27-oct-2026)

- **Legales.** `app/(legal)/{terminos,privacidad}` estáticas, versión `LEGAL_VERSION = "2026-10-31"`
  (`lib/legal.ts:12`), textos AAIP (Disp. 10/2008) y subencargados; el consultorio es responsable de los datos de sus
  pacientes y la plataforma encargada (art. 25). `LEGAL_ENTITY` (`lib/legal.ts:27`) lo completa Martin; en `null` la
  línea no se muestra. **La aceptación es una fila `legal.accepted` en `UserSecurityEvent`** (M8, sin migración) con
  `{version, via}`, escrita por `recordLegalAcceptanceInTx` (`lib/legal-acceptance-internal.ts:27`) a través de
  `recordUserSecurityEventInTx`, que sigue siendo el único escritor. **Puertas** (`LegalAcceptVia`, `lib/legal.ts:46`):
  signup por email, el paso de onboarding que crea el consultorio (cubre OAuth, D-LG5), activación y aceptación de
  invitaciones, y **`/aceptar-terminos`** para el titular creado en el alta asistida de Plataforma (`/reset` →
  `/aceptar-terminos` → `/dashboard`, `lib/platform-provisioning-schemas.ts:148`, `lib/legal-accept-action.ts:32`; ZA M1).
  Las cuentas existentes no reciben el pedido. Links en AuthShell, landing, portal, turnero y directorio
  (`components/legal/legal-links.tsx`).
- **Renombre a «Consultorio Online».** Una sola fuente: `BRAND_NAME` / `BRAND_SHORT_NAME = "Consultorio"`
  (`lib/brand.ts:10,13`). Cada página pone solo su nombre y el template agrega la marca
  (`app/layout.tsx:11`, `%s · Consultorio Online`). Logo Sello C (el símbolo `KineLogo` no se renombra, D-BR2), icon,
  `app/apple-icon.tsx`, OG y manifest; mails con `FROM` «X vía Consultorio Online»; descriptor de MP en ASCII ≤ 22.
  **Identificadores preservados** (test `[BR-9]`, `tests/unit/br-brand.test.tsx:213`): cookies `kine_*`/`ks_*`, claves
  `kinesoft:*` de locks, HMAC y secret-box (romperían secretos sellados y códigos), roles `kinesoft_*`, claves de
  localStorage, envs, dominios, plantillas de WhatsApp y migraciones. Guard `tests/unit/brand-literal.test.ts`:
  «KineSoft» = 0 en el código que corre y el literal nuevo solo en `lib/brand.ts`.

### Módulos nuevos de PV

| Módulo | Qué es |
| --- | --- |
| `lib/support-ticket-sources.ts` · `lib/tickets-types.ts` · `lib/tickets.ts` | Orígenes y motivos (puro), copy y topes, `submitSessionTicket` |
| `lib/platform-inbox.ts` · `components/plataforma/inbox/*` | Bandeja «Tickets»: etapas, origen, contacto, tomar, notas |
| `app/contacto/page.tsx` · `components/contact/*` | Entrada única de contacto |
| `lib/legal.ts` · `lib/legal-acceptance-internal.ts` · `lib/legal-accept-action.ts` · `app/(legal)/**` · `app/aceptar-terminos` · `components/legal/*` | Legales y aceptación |
| `lib/idle-logout{,-internal}.ts` · `components/layout/idle-{logout,warning-modal,expired}.tsx` | Cierre por inactividad |
| `lib/http/capped-body.ts` | Lectura de body con tope (webhooks de MP y WhatsApp) |
| `lib/patients-list-{internal,logic}.ts` · `components/patients/patients-pagination.tsx` | `/pacientes` paginado (HD-10) |
| `lib/brand.ts` · `app/{icon.svg,apple-icon.tsx,opengraph-image.tsx,manifest.ts}` | Marca |

## CF (30-oct-2026): feedback del primer cliente en producción

> En prod desde el 02-nov (push de `c288e5d`, con M20).

Plan §28 (brief `wip-20/brief-cf.md`; olas CF-0..CF-5 y Z). **En `develop`, sin commitear y sin push.** Una migración:
**M20** `20261030120000_cf_agenda_rules`, aditiva y **antes** del deploy ([RUNBOOK «M20 en prod»](MIGRACIONES-RUNBOOK.md)).
Es la primera tanda con prod viva (reset del 29/30-oct). Hallazgos en [AUDIT «Ronda CF»](AUDIT.md#ronda-cf).

### ADR-032 — Regla por profesional: no atiende servicios distintos a la vez (status: ACCEPTED, CF, 30-oct-2026)

**Contexto.** El cliente reportó que la agenda «bloqueaba» de 16:15 a 18. La auditoría (§28.0) encontró lo contrario de lo
reportado: el cupo era estrictamente **profesional + servicio** (`countAgendaOccupancy`, motor `classify.ts`, turnero
`public-booking-slots.ts`), así que un turno de Osteopatía **no** frenaba uno de RPG del mismo profesional a la misma
hora; lo que vio era el cupo del mismo servicio (60' a las 16:15 pisa el de las 17) con el selector de a 15'. Además
pidió elegir el intervalo de horarios y la anticipación del turnero. La clave `phour` (C2 1c) no servía: es la hora AR
de **inicio**, así que 09:30 + 60' y 10:00 + 60' no la comparten y nada serializaba dos servicios distintos.

**Decisión** (decisiones 1, 2, 3 y 6 de Martin, §28.1; defaults CF-D1..12, §28.2):
- **`Practitioner.allowParallelServices`** (M20, `BOOLEAN NOT NULL DEFAULT false`, sin backfill). Apagado (el default de
  todos al migrar) = **un turno de OTRO servicio que se pisa bloquea**; prendido = la regla de antes. El mismo servicio
  sigue hasta su cupo. UI: Configuración → Profesionales → pestaña Horarios → «Reglas de la agenda de <nombre>».
- **Predicado único** `isOtherServiceConflict` / `otherServiceConflicts` (`lib/availability/exclusive-service.ts:43,55`)
  para motor, escritura y turnero: otro servicio ∧ `isHoldingCapacity` (§5.18, CF-D5: NO_SHOW y COMPLETED cuentan) ∧
  solape semiabierto ∧ **no** el mismo paciente no nulo (CF-D3: un paciente con dos servicios seguidos no se bloquea a
  sí mismo; solo staff, el turnero no conoce al paciente al listar).
- **Staff: avisa y deja forzar como sobreturno.** Clase nueva `"otro-servicio"` (`lib/availability/types.ts:342,441`;
  precedencia `… sobreturno > otro-servicio > tope-intervalo > libre`). Un turno: prompt propio + `allowOtherService`
  (`lib/booking-force-flags.ts:53`, orden `blocked, outOfHours, conflict, otherService, intervalCap, patientOverlap,
  roomBusy`); el update devuelve `kind: "other-service"` (`lib/bookings-core.ts:1393`). Lote y Planes lo pliegan en
  «sobreturno» (`allowOverbooking` / `force.capacity`, CF-D4; en plan `capacityFull ||= otherServiceBusy`,
  `lib/availability/plan.ts:60`). Forzado = `isOverbooked` + `[SOBRETURNO]` (§5.29).
- **Turnero: bloqueo duro.** `PublicOffer.exclusiveService` (`lib/public-booking-slots.ts:191,235,324`): el horario no se
  ofrece y el submit re-chequea con el lock tomado (`slotGone`).
- **Escritura en una sentencia:** `countAgendaOccupancy({…, exclusiveService, patientId})` (`lib/bookings-core.ts:362`)
  devuelve también `otherService`; con `exclusiveService` el `where` pierde `serviceId`. `countCapacityOverlaps` (§5) no
  cambia byte a byte. El nombre del servicio del aviso (`otherServiceLabel`, `:269`) es +1 query solo en el aviso.
- **Lock `kinesoft:pday:`** (día AR del profesional, enmienda C2 (1d) en ADR-004), siempre, en la misma sentencia que
  cupo, hora y sala. Con `capLocksHeld` el core igual chequea la regla (CF-D12).
- **Pasos del selector** (decisión 3; M20 `{Tenant,Practitioner}.agendaSlotStepMin` / `publicSlotStepMin`, 15/30/45/60):
  `effectiveAgendaRules` (`lib/availability/agenda-rules.ts:40`). Staff: profesional → consultorio → 15
  (`lib/availability-actions.ts:409`, CF-D6). Turnero: profesional → consultorio → `publicSlotStepFor(duración)`
  (CF-D7). No es `agendaSlotMinutes` (alto de fila de la grilla, solo visual). La hora manual exacta ya existía: se hizo
  visible («¿Otro horario?» en el selector).
- **Anticipación del turnero por consultorio** (decisión 6; `Tenant.publicMinLeadMinutes`, 0..80 640 = 8 semanas):
  `effectivePublicMinLead` (`agenda-rules.ts:64`) = `PractitionerService.minLeadMinutes` > **profesional** (enmienda
  CF2, M21) > consultorio > 60 (0 es un valor). UI en horas/días/semanas (`lib/lead-time.ts`). El tope del servicio pasó de 30 días a 8 semanas. Con
  anticipación larga el turnero recarga la ventana desde el primer día posible; el texto «al menos N de anticipación»
  solo si es > 60' (CF-D9).
- **Setters** `setTenantAgendaRules` (`lib/tenant-settings.ts:241`, `requireTenantAdmin`) y `setPractitionerAgendaRules`
  (`lib/practitioner-schedule.ts:1087`, `schedule.configure`), ambos con `withSupportWritable`, FOR UPDATE, no-op si no
  cambia y audit `tenant.agenda_rules` / `practitioner.agenda_rules` en la tx (CF-D11). Las columnas no van al export
  (CF-D10, backlog).

**Carve-out de paridad (§5.27).** Sin `exclusiveService` el motor da la salida de antes sin claves nuevas: los fijados
`availability-classify.test.ts:372` y `booking-schedule.test.ts:434` pasan sin editarse; los oráculos `buildPublicSlots`
(paso 45) y `nextFreeSlot` / `firstFree` (paso 15) no cambian. La regla nueva tiene sus tests (`[CF-E1..7]`).

**Descartados.** Regla por consultorio o por servicio (Martin: por profesional); bloqueo duro también en el staff (la
Secretaría necesita poder cargar el sobreturno); reusar la clave `phour` (no cubre turnos que arrancan en horas
distintas); backfill en `true` para no cambiar a nadie (Martin: el default es que no puede).

**Consecuencias.**
- Al migrar, **todos** quedan con la regla nueva. El precheck `pre.M20.crossService` (WARN) lista quién tiene hoy
  servicios pisados: a esos se les prende el interruptor después del deploy. Los turnos ya cargados no se tocan.
- Perf: 0 sentencias nuevas en las escrituras (`[CF-PERF1]`: `f.createBooking` 31/5, lote 182/22, update iguales con la
  regla prendida y apagada).
- `firstFree` sigue en 15 (CF-D6): con paso 30 puede sugerir 10:15, fuera de la grilla (aceptado, el chip lo tolera).
- La Secretaría ve el aviso «{Profesional} está atendiendo «{Servicio}» en ese horario.» y puede cargarlo como sobreturno.

### Realtime: la action del token no estaba registrada (CF-RT, enmienda de ADR-006)

**Por qué falló en prod.** `mintRealtimeToken` solo se alcanzaba por un `import()` dinámico (el provider cargaba el hub
dinámico y el hub importaba la action). Next 14.2 no registra en `.next/server/server-reference-manifest.json` una action
que el cliente solo alcanza así: el server respondía «Failed to find Server Action» **con el mismo build**, el cliente
recibía `undefined` y el hub lo clasificaba como `stale_build` en cada carga. El E2E corre con `REALTIME_DRIVER=off` y el
driver `local` no usa la action: por eso nunca se vio. Era la regla de AUDIT `server-action-import-dinamico` (Tanda B),
que no tenía guard.

**Fix.**
- `lib/realtime-token-action.ts:20` (`"use server"`, `mintRealtimeTokenAction`): referencia **estática** que importa
  `components/providers/realtime-provider.tsx:59` y le pasa al hub (`createRealtimeHub({ getToken })`, `:300`). El hub
  sigue dinámico. Es un módulo aparte (con `import()` perezoso de `lib/realtime-token` adentro) porque un import estático
  de `lib/realtime-token` desde el provider evalúa `lib/session` en los tests de render y los rompe. La TV
  (`components/tv/use-display-live.ts`) ya importaba estático.
- **Clasificación:** un `ok` faltante o un 500 son `server_error`, no `stale_build`. `stale_build` solo con un build
  distinto **comprobado**: el id horneado (`NEXT_PUBLIC_BUILD_ID`) contra el header `x-build-id` de una respuesta fresca
  (`lib/realtime-client-state.ts:283-311`; `next.config.mjs:57`, `sha256(VERCEL_GIT_COMMIT_SHA)[:16]`). Requiere
  «Automatically expose System Environment Variables» en Vercel (Martin: activado).
- **Guard post-build** `scripts/check-server-actions.mjs` (`npm run check:actions`): todo `createServerReference("<id>")`
  de `.next/static/chunks/**` tiene que estar en el manifest; exit 1 si falta uno. Corre en el gate después del build
  seguro (TESTING.md). Test con fixtures `tests/unit/cf-rt-check-server-actions.test.ts`.

### Módulos nuevos de CF

| Módulo | Qué es |
| --- | --- |
| `lib/availability/agenda-rules.ts` · `lib/availability/exclusive-service.ts` | Herencia de pasos y anticipación; predicado único de «otro servicio» (puros) |
| `lib/agenda-rules-config.ts` · `lib/lead-time.ts` | Copy y parsers client-safe (sin zod); horas/días/semanas ↔ minutos |
| `components/configuracion/panels/practitioners/agenda-rules-editor.tsx` · `general-panel.tsx` «Reglas de la agenda» | UI de M20 |
| `lib/realtime-token-action.ts` · `scripts/check-server-actions.mjs` | Fix del realtime y su guard |
| `components/ui/coming-soon.tsx` | «Próximamente» (Diagnóstico) |
| `app/favicon.ico` | Favicon con el sello C (íconos versionados `?v=2`) |

## CF2 (02-nov-2026): feedback de los clientes, 2.ª ronda

Plan §29 (brief `wip-20/brief-cf2.md`; olas W0..W6, INT y Z). **En prod desde el 02-nov** (`c288e5d`, junto con CF; M20
y M21 aplicadas antes del push, [RUNBOOK «M21 en prod»](MIGRACIONES-RUNBOOK.md)). Hallazgos en [AUDIT «Ronda CF2»](AUDIT.md#ronda-cf2).

### ADR-033 — Caja y reparto entre profesionales (status: ACCEPTED, CF2, 02-nov-2026)

> **Enmienda PP (12-nov):** el pago de un plan y sus asignaciones (Caja una vez por la cuenta que cobró, Reparto por
> quien atendió con «A transferir») están en ADR-044.
>
> **Nota BC3 (14-nov, ADR-048, C-AUS5): rama manual de cargos.** Caja, Ingresos y Reportes tienen una rama `manual` más:
> el cargo por ausencia PAID(MANUAL), por `paidAt`, en la fila de `BookingFee.practitionerId`, por `amountCents −
> depositAppliedCents` y con el medio `paymentMethod`. Va por **un fragmento único**, `manualFeeCollectedItemsSql` de
> `lib/caja-collected-sql.ts`, que interpolan `collectedLedgerInTx`, `revenueAmountsInTx` y `reportCollectedLedgerInTx`
> (este último con `active(f."patientId")`). `"BookingFee"` aparece solo en ese archivo (`[AUS-$7]`). Usa el índice
> parcial `BookingFee_tenantId_paidAt_manual_idx`. El reparto va por la fuente manual u online (`appliesManual` /
> `appliesOnline`), sin flag nuevo. Un cargo pagado por MP entra **solo** por la rama online (el link con `feeId` no
> tiene turno); uno cubierto por la seña suma 0. La OS cuenta `COALESCE(insurerPaidCents, arancel)`
> (`insurerCollectedCentsSql`, 4B) en las tres. Ingresos pasó la OS de Prisma a la misma sentencia (1 por período) y de
> `::int` a `::bigint`, porque desbordaba sobre $21,4 M por período (AUS-$-H1). Ingresos `own` = solo el cargo propio,
> como el copago a mano (AUS-$-H5).

**Contexto.** La Secretaria cobra con medio de pago, pero no había un «Cobrado hoy» por profesional en ningún lado, y
los consultorios con un kine que le pasa un % a otro (el titular, en general) lo calculaban a mano. Martin (decisión 4,
§29.1): el reparto es **completo, incluida la OS, configurable por regla** (cada profesional elige sobre cuáles de las 3
fuentes destina) y **con historial**: un cambio nunca altera lo ya cobrado.

**Decisión** (D-CF2-16..19):
- **Tabla `PractitionerRevenueShare`** (M21): `giver → receiver`, `shareBps` 1..10 000, `applies{Manual,Online,Insurer}`
  (al menos una), vigencia `[effectiveFrom, effectiveTo)` **por instante** (sin fechas retroactivas). FKs compuestas a
  `Practitioner(id, tenantId)`, RLS de tenant, único parcial «una vigente por profesional que destina». **Trigger de solo
  cierre** (`practitioner_revenue_share_guard`): lo único que se puede actualizar es `effectiveTo` NULL → valor (+
  `closedById`); cambiar otra cosa o reabrir da 23514. Cambiar una regla = cerrar la vigente en `now` e insertar otra
  desde `now`, bajo el advisory lock `kinesoft:rshare:<tenant>` (`lib/revenue-share-internal.ts:36`, orden de locks
  Tenant → reparto) y CAS con `expectedOpenId`. Sin cadenas ni ciclos en v1: quien destina no recibe y viceversa
  (`validateShareGraph`, `lib/revenue-share-logic.ts:75`); recibe solo un profesional reservable del consultorio. Solo el
  conflicto del trigger o del único es «Cambió mientras lo editabas»; otro CHECK es error de validación (ZF3, ZA-8,
  `isRevenueShareConflict` `:199`).
- **Cálculo al leer, no al cobrar.** No se guarda «lo que le tocó» a nadie: `collectedGroupsInTx`
  (`lib/caja-internal.ts:77`) es **una** sentencia, CTE `UNION ALL` de las 4 fuentes (MP legado `Payment`,
  `OnlineCharge` PAID por `approvedAt` al profesional de la carga, copago manual neto de seña por `copagoPaidAt`, OS por
  `insurerPaidAt` × arancel) + `LEFT JOIN LATERAL` a la regla del profesional vigente **al instante del cobro**
  (`effectiveFrom ≤ at < COALESCE(effectiveTo, ∞)`), agrupado por día AR (`at − 3 h`). Así la vigencia por instante
  alcanza para que cambiar una regla a las 15:00 deje el cobro de las 10:00 con la vieja. El reparto lo liquida el puro
  `settleRevenueShares` (`lib/caja-logic.ts:263`): half-up **por grupo** (profesional × fuente × día × regla),
  Σ neto = Σ bruto al centavo.
- **Paridad con Ingresos.** Los predicados de cada fuente son literalmente los de `revenueAmountsInTx`
  (`lib/dashboard.ts`), que **no se toca**: Σ grupos = el widget de Ingresos, tenant y por profesional
  (`[CF2-PS2-2]`). Si se cambia un predicado en uno, se cambia en el otro. Consecuencia aceptada: un reintegro reescribe
  días ya cerrados de la caja, igual que en Ingresos (ZA-7). Reasignar un turno mueve el copago manual y la OS al
  profesional **actual** del turno; lo online queda en el de la carga (inmutable).
- **Arancel de OS resuelto al leer (D-CF2-19 = P11):** cobertura vigente de id mayor × `Insurer` del tenant. Si cambia el
  arancel, cambia lo histórico de OS; congelarlo queda para otra tanda.
- **Scopes de caja** (`cajaScopeFor`, `lib/caja-logic.ts:50`; aparte de `revenueScopeFor`, que no cambia):
  `tenant` (`billing.manage`: día y mes, cualquier fecha, 3 fuentes) · `desk` (`billing.collect` sin manage, la
  Secretaria: solo hoy, copagos + online, **sin OS**: la rama de OS ni se evalúa) · `own` (`billing.collectOwn` +
  `clinical.read`: su fila y lo que recibe, día y mes; la SQL trae de quien le destina solo los grupos que lo tienen de
  receptor y `projectCajaForScope` deja únicamente su fila, así que el bruto ajeno nunca sale del server) · `none`
  (resto y soporte → `/dashboard`). Soporte tampoco lee las reglas (ZF3, ZA-4).
- **Superficies:** `/caja` (página server, Día/Mes por URL, sin action nueva, `moduleWall("facturacion")`), tarjeta
  «Cobrado hoy» en el Inicio de la Secretaria dentro de la tx existente (+1 sentencia, 0 tx), nav «Caja» con
  `navFor(modules, caps, { onlinePayments })` (se fue `shellNavCaps`, que escondía `billing.collect` con MP apagado),
  subpestaña «Reparto» en Profesionales con `tenant.sensitive`, y la tabla entra en el export del consultorio.
- **Cierre automático.** Suspender, quitar del equipo, pasar a un rol que no atiende, deshabilitar al bajar de plan o
  deshabilitar al usuario desde Plataforma **cierra en `now`** las reglas vigentes donde destina o recibe, en la misma tx
  (`closeRevenueSharesForPractitionerInTx` / `ForUserInTx`, `lib/revenue-share-internal.ts:236,297`; llamadas en
  `lib/team-internal.ts`, `lib/saas-plan-change-internal.ts:363`, `lib/platform-users.ts:221`). Reactivar no las reabre
  (ZF3, ZA-1).

**Descartados.** Guardar el reparto al cobrar (otra fila por cobro, con 4 escritores distintos y la OS que se cobra
después); una regla con fechas editables (reescribiría lo ya liquidado); cadenas A → B → C (v1 sin grafos); que la
Secretaria vea el mes o la OS (SR-D5I, enmienda acotada abajo).

**Consecuencias.**
- **Enmienda acotada de SR-D5I:** la Secretaria ve «Cobrado hoy» (copagos + online, con «Destina/Recibe»); el widget de
  Ingresos le sigue oculto y no ve OS ni el mes.
- Perf: `/caja` 2 sentencias en una `runWithRls` + `listPractitioners()` cacheado; M21 suma los índices parciales
  `Booking(tenantId, copagoPaidAt)` y `(tenantId, insurerPaidAt)`.
- Abiertos: no hay aviso en el editor ni en la caja si el receptor quedó inactivo (la regla ya se cerró, pero no se
  explica); un Profesional con `tenant.sensitive` puede crear una regla donde otro le destine el 100 % a él (permitido y
  auditado; alternativa: exigir `billing.manage` u OWNER, decide Martin).

### ADR-034 — Avisos de turno online al profesional: mail + Web Push (status: ACCEPTED, CF2, 02-nov-2026)

**Contexto.** Al reservar online solo se avisaba por la campana, y la fila se escribía **después** del evento realtime:
el cliente refrescaba la campana y no la encontraba. Martin (decisión 1): mail + push al celular/PC esta tanda,
WhatsApp y SMS la semana que viene, cada profesional prende los que quiera.

**Decisión** (D-CF2-11, -12, -20):
- **Orden campana → realtime.** En `submitPublicBooking` (`lib/public-booking.ts:1116`) y en la promoción, y en el
  webhook de MP (`lib/mp-connect/consume.ts:402`): primero la fila de la campana, después `afterBookingsCommitted`. En el
  webhook, la preferencia se vence **antes** del aviso al profesional (ZF3, ZA-3: ese aviso espera hasta 3 s y el link
  seguía cobrable).
- **Notificador** `notifyPractitionerOfOnlineBooking` (`lib/booking-pro-notify-internal.ts`): nunca tira; tope de 3 s
  total, y el caller lo **espera** antes de responder (Vercel corta las promesas sueltas y Next 14.2 no tiene `after()`);
  con los dos canales apagados (default de M21) vuelve con 0 queries. Solo turnos online confirmados (al reservar, o el
  webhook cuando el pago confirma un REQUIRED), al profesional del turno con membresía activa; exige la key `pub:`, así
  que un turno del staff nunca avisa por este camino (D-CF2-20; **enmendada por D-CF4-4**: desde CF4 el turno del staff
  manda push al profesional por ADR-039, mail no). Log `booking.pro_notify` solo con ids y outcomes.
- **Sin PHI.** Mail `booking_created_pro`: «Juan P.», día, hora, duración, sede, sin servicio ni datos clínicos. Push:
  «Nuevo turno online · lun 3/11 · 10:30 · {Consultorio}», **sin el nombre del paciente** (se ve en la pantalla
  bloqueada).
- **`PushSubscription` SERVICE_ONLY, sin `tenantId`** (M21): el dispositivo es del usuario, no del consultorio (un kine
  en dos consultorios recibe los de los dos). ENABLE + FORCE sin policies; se escribe por `prismaService` con el
  `userId` de la sesión. Hasta 10 por usuario; se borra con 404/410 o con 5 fallas seguidas (`lib/web-push-internal.ts:105`,
  TTL 3600, urgencia high, timeout 2,5 s).
- **VAPID solo en el server.** `WEB_PUSH_VAPID_{PUBLIC,PRIVATE}_KEY` y `_SUBJECT`, nunca `NEXT_PUBLIC_`: la pública le
  llega al navegador desde el server. Las tres o ninguna (el boot falla con una o dos); sin ninguna, el push queda
  apagado y el mail sigue. `web-push` se carga con `import()` solo si hay VAPID y dispositivos.
- **Allowlist de hosts contra SSRF** (`isKnownPushServiceHost`, `lib/web-push-types.ts:62`): el endpoint tiene que ser
  `https`, sin credenciales ni puerto, y de FCM, Mozilla, Apple o WNS. Sin eso cualquier usuario logueado podía hacer que
  la lambda pegue a `https://10.0.0.5/…` (SSRF ciego). Un navegador con otro push service queda sin push (le llega el mail).
- **Service worker** (`public/sw.js`): `push` siempre muestra una notificación (JSON en try/catch) y la URL solo si es
  del mismo origen (`/x`, nunca `//host`); `notificationclick` enfoca o abre. Sin cache nueva y sin tocar `VERSION`.
- **Cookie `ks_push_sub`** (httpOnly, declarada en `/privacidad`) = el dispositivo de este navegador. El sign-out
  (`app/api/auth/sign-out/route.ts`, que también cubre el cierre por inactividad) borra **solo** ese dispositivo del
  usuario de la sesión y limpia la cookie.
- **Permiso** solo al tocar «Activar en este dispositivo» en Configuración → «Mi agenda»; en iPhone/iPad hace falta la app
  instalada (copy propio). «Probar notificación» con rate limit `push:test:<userId>` 3 cada 5 min.

**Enmienda de ADR-032 (anticipación).** `Practitioner.publicMinLeadMinutes` (M21) agrega un nivel: servicio del
profesional > **profesional** > consultorio > 60' (`effectivePublicMinLead`, tercer argumento opcional, así las llamadas
de dos argumentos dan lo mismo). La edita el propio profesional o quien tenga `schedule.configure`. El contacto del
profesional dentro de la anticipación (D-CF2-9/10) es opt-in con consentimiento versionado (`cf2-lead-contact-v1`; otra
versión no publica el número, ZF3 ZA-2), solo con lugar libre hoy entre ahora+30' y ahora+min(anticipación, 48 h), por
action con rate limit propio y nunca en «cualquier profesional».

**Descartados.** `PushSubscription` con `tenantId` (duplicaría el dispositivo por consultorio); avisar también los turnos del staff (ruido:
la campana alcanza); el nombre del paciente en el push.

**Consecuencias.**
- Martin genera las claves VAPID una vez ([EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md)); **rotarlas invalida todos los
  dispositivos** (cada profesional lo vuelve a activar). `NEXT_PUBLIC_PWA=off` desregistra el service worker y con él el
  push.
- WhatsApp y SMS al profesional: siguiente tanda.

### Módulos nuevos de CF2

| Módulo | Qué es |
| --- | --- |
| `lib/caja-{types,logic,internal}.ts` · `app/(app)/caja/` · `components/caja/` · `components/dashboard/cash-today-card.tsx` | Caja (ADR-033) |
| `lib/revenue-share{,-types,-logic,-schemas,-internal}.ts` · `revenue-share-editor.tsx` | Reparto (ADR-033) |
| `lib/booking-pro-notify-{logic,internal}.ts` · `lib/email/templates-bookings.ts` · `lib/web-push-{types,internal,actions}.ts` | Avisos (ADR-034) |
| `lib/practitioner-self-settings{,-logic}.ts` · `lib/public-lead-contact.ts` · `mi-agenda-panel.tsx` · `lead-editor.tsx` · `push-device-card.tsx` | «Mi agenda», anticipación y contacto del profesional |
| `lib/agenda-month{,-types,-schemas,-internal,-view-state}.ts` · `components/agenda/views/month-view.tsx` | Vista Mes (lazy con SSR, ≤12 sentencias) |
| `lib/copago-tag.ts` · `lib/copago-owed.ts` · `components/agenda/grid/money-badge.tsx` | Tag de cobro y criterio único de «Por cobrar» (ZF1, ZB-1) |
| `lib/sala-location-filter.ts` · `components/sala/sala-location.tsx` · `components/sala/sala-cash-drawer.tsx` | Sede y cobro en `/sala` |
| `lib/practitioner-names-internal.ts` | Nombres de profesionales cacheados (Pacientes) |
| `components/dashboard/notifications-panel.tsx` · `components/ui/confirm-dialog-panel.tsx` · `components/ui/icon-wallet.tsx` | Chunks diferidos para el first-load (ZF4) |

## CF3 (04-nov-2026) y CF3b (05-nov): precio por profesional, autoconfiguración, compartir, sede digital, co-titular y foto

> En prod desde el 05-nov (push de CF3 + CF3b, con M22-M24).

Plan §30 (brief `wip-20/brief-cf3.md`; olas W0..W5 y Z) + CF3b (decisiones de Martin del 05-nov, `wip-20/cf3-handoffs.md`).
**En `develop` sobre `c288e5d`, commiteadas juntas por el agente a pedido de Martin, sin push.** Tres migraciones, aditivas
y **antes** del push en un solo `db:prod:deploy`: **M22** `20261104120000_cf3_precios_sede`, **M23**
`20261105120000_cf3_co_titular` y **M24** `20261105130000_cf3_practitioner_photo` ([RUNBOOK «M22/M23/M24 en
prod»](MIGRACIONES-RUNBOOK.md)). Hallazgos en [AUDIT «Ronda CF3»](AUDIT.md#ronda-cf3) y [«Ronda CF3b»](AUDIT.md#ronda-cf3b).

### ADR-035 — Precio por profesional (status: ACCEPTED, CF3, 04-nov-2026)

**Contexto.** En TMP el Titular y el otro profesional atienden el mismo servicio y cobran distinto. La escalera de
`lib/copago.ts` (AUDIT §5.5) no recibía al profesional, y el particular pagaba el copago de la fila «Particular» (que
nace en $ 0) mientras el turnero mostraba `Service.priceCents`. Martin (decisión 1 del 04-nov): el particular paga el
precio del profesional; con obra social el turnero no muestra precio y ofrece el WhatsApp del profesional.

**Decisión** (D-CF3-1..5):
- **Dato.** `PractitionerService.priceCents` INTEGER NULL (M22, CHECK 0..100 000 000). NULL = hereda: con NULL en todos
  lados el resultado es **idéntico** al de antes de CF3 (invariante por barrido en `tests/unit/cf3-copago-ladder.test.ts`).
- **Escalera** (`resolveBookingCopagoCents`, inputs nuevos `practitionerPriceCents?` e `insurerIsParticular?`):
  1. monto del turno (`Booking.copagoCents`);
  2. OS real: copago propio del paciente → copago de la OS → **precio del profesional** → precio del servicio (el
     convenio manda; el profesional solo reemplaza al precio del servicio);
  3. particular sin cobertura: **precio del profesional** → «Particular» del consultorio → servicio
     (`particularQuoteCents`, el mismo helper que usan el turnero y la sede);
  4. cobertura a la fila «Particular» (`insurerIsParticular`): copago propio → **precio del profesional** → copago de esa
     fila → servicio. Acá no se consulta `particularCopago` (la escalera vieja con cobertura no lo hacía: cambiaría montos
     ya cotizados).
- **Contrato de los callers (M):** quien pase `practitionerPriceCents` **tiene que** seleccionar `insurerRef.isParticular`
  y pasar `insurerIsParticular`; si no, el precio del profesional no aplica al particular con cobertura a la fila
  «Particular». `lib/billing-internal.ts` re-exporta solo `resolveBookingCopagoCents`; `particularQuoteCents` se importa
  de `@/lib/copago`. Precios en lote: `loadPractitionerPrices` (`lib/bookings.ts:159`, una sentencia por lectura,
  producto `practitionerId IN × serviceId IN`, `tenantId` a mano) y `loadPractitionerPricesInTx` /
  `getPractitionerPriceCentsInTx` (`lib/billing-internal.ts`) para el resto.
- **Paridad:** agenda (liviana y completa) = dashboard = preview del modal (`getPatientBillingPreview(patientId,
  serviceId?, practitionerId?)`, se vuelve a pedir al cambiar de profesional) = link de pago = cobro del turnero = status
  = congelado al cobrar. El modal muestra la fuente «precio del profesional».
- **Congelado al cobrar** (`toggleBilling`, `lib/bookings.ts:2206`): una sentencia con el precio del servicio y el del
  profesional **actual** del turno (`$queryRaw` LEFT JOIN con `tenantId`). Después de cobrado, el monto no se mueve.
- **Reasignación (D-CF3-2):** hasta que se cobra, el precio sigue al profesional actual (como el reparto de ADR-033).
  El precio aplica aunque el servicio esté `enabled = false` para ese profesional: un turno ya dado se cotiza a su
  arancel hasta cobrarse.
- **Invitados (turno sin paciente, ZA M1 → ZF1):** se cotizan con `particularQuoteCents` (profesional → «Particular» →
  servicio) en la agenda y en el dashboard, que es lo que `toggleBilling` congela; antes se mostraban al precio del
  servicio y se cobraban a otro número. Con monto propio del turno, ese monto.
- **Precio oculto (D-CF3-3/4, `Practitioner.showPublicPrice`, default true):** `buildPublicPricing` (puro) decide qué
  números de plata viajan en `getPublicClinic`: `particularQuotes[pro][svc]` solo de los profesionales que muestran su
  precio; `services[].priceCents` y `onlinePayment.particularCopagoCents` en 0 / null cuando podrían ser el precio de
  uno que lo ocultó. El status sin cobro online pone 0 para un oculto. Con «Cualquier profesional», el paso de servicio
  no muestra precio: aparece en el resumen. Con cobro online el monto se ve siempre, recién en el interstitial antes de
  Mercado Pago (ZF3-1: también con OS y precio del servicio en 0).
- **Límite conocido (ZA B1, aceptado):** la cotización por profesional y los números del consultorio salen de las mismas
  filas. Si un profesional **oculto** y uno **visible** heredan el mismo fallback (los dos sin precio propio, o sea, el
  «Particular» del consultorio o el precio del servicio), la cotización del visible es, por construcción, el número del
  oculto. No es una fuga del precio propio del oculto (ese nunca viaja); es que «ocultar» no puede esconder un número que
  el consultorio publica para otro. Si el oculto quiere esconderlo de verdad, carga su precio propio.
- **OS en el turnero (D-CF3-5):** sin precio; `showContactForInsured` (opt-in, CHECK de M22 = número + consentimiento +
  versión) sobre el número con consentimiento de CF2, versión vigente `cf3-lead-contact-v2` (la anticipación acepta v1,
  la OS exige v2). El número llega solo por la action `getInsuredContact(slug, practitionerId)` con rate limit (20 cada
  10 min); en el HTML viaja solo `insuredContactAvailable[pro] = true`. Sin opt-in o si la action falla: «Consultá tu
  cobertura con el consultorio» + teléfono del consultorio (`clinicPhone`), sin nombrar al profesional (ZF2-8).

**Autoedición del profesional (D-CF3-6/7/12/13).** Gate «lo propio o `schedule.configure`»
(`lib/practitioner-self-scope.ts`: `assertSelfOrScheduleConfigure` / `assertSelfOrAgendaViewAll` → `{via, caps}` fuera de
la tx, y `writablePractitionerWhere` dentro: el `Practitioner` tiene que ser del usuario del actor, del tenant y
reservable). El permiso se mira primero (un Titular con «Configuración» queda `via: "config"`). Aplica a servicios del
profesional, semana, excepciones y vacaciones, con los mismos validadores (incluido el choque de salas). **Quedan del
consultorio:** la capacidad del servicio, la anticipación y el horizonte del servicio (ZA M2 → ZF1-3), el tope de turnos
por intervalo y los pasos de la agenda. Servicios propios: `Service.practitionerId = él`, tope `OWN_SERVICES_MAX` (30),
no se habilitan solos a otros, edita y archiva solo los suyos, nacen con 1 paciente por horario. Una reasignación
commiteada entre la lectura y el UPDATE no le pisa el servicio a otro (ZF1-4). Audit: lo propio siempre; por
Configuración, solo el precio (criterio PL-A2). «Mi agenda» pasa a ser la pestaña inicial del profesional con 5
secciones (Servicios y precios · Días y horarios · Vacaciones y días especiales · Turnero online · Avisos), y el link
propio `bookingHref(slug, practitionerId)` con estado honesto (deshabilitado con el motivo). La Secretaria y Facturación
no ven «Mi agenda».

**Descartados.** El precio del profesional antes del copago de la OS (lo fija el convenio); mandar el número del WhatsApp en el HTML; QR del link
(librería nueva).

**Consecuencias.** Un caller nuevo de la escalera sin `insurerIsParticular` es un bug silencioso de plata (§5.5
enmendado). Cada profesional de TMP carga su precio en «Mi agenda» después del deploy; hasta entonces todo cobra igual
que hoy.

### ADR-036 — Sede digital `/<slug>` (status: ACCEPTED, CF3, 04-nov-2026)

**Contexto.** Martin quiere `consultorio-online.com/tmp` como página del consultorio. Lo más parecido era
`/consultorios/[slug]` del directorio (apagado). Un `/<slug>` de primer nivel choca con las rutas de la app, el root 404
lee cookie (500 en ISR), robots bloqueaba por prefijo y el logo vive en un bucket privado.

**Decisión** (D-CF3-9/10/11):
- **Ruta** `app/(sede)/[slug]/{page,layout,not-found,opengraph-image}` + `logo/route.ts`. `revalidate = 600`,
  `dynamic = "force-static"`, `generateStaticParams` vacío y **sin** `dynamicParams = false` (con él todo slug da 404 y
  se rompe el logo). 404 **estático** propio del grupo (el root lee cookie). Alias viejo o mayúsculas → 308
  (`permanentRedirect`) sin query. JSON-LD (`clinicSiteJsonLd`) y OG por consultorio. Componentes server puros en
  `components/sede/*` (guard `public-surface-imports`); grupo `public` del bundle (≤ 120 kB).
- **Datos:** `getClinicSite(slug)` (`lib/clinic-site-internal.ts`) → `null` | `{redirectTo}` | `ClinicSite` (DTO
  cerrado, `clinicSiteSchema`), de un **snapshot global** `unstable_cache` `["clinic-site:snapshot:v3"]` (v3 = CF3b
  suma `photoUrl` por profesional, ADR-038) con tags
  `global:directory` + `global:sites` (`CLINIC_SITES_TAG`) y 10 min. Sin cookies ni headers adentro. Publica solo con
  `Tenant.siteEnabled` (M22, apagada por defecto), superficies públicas abiertas y slug no reservado; turnero apagado =
  la sede existe sin profesionales. Muestra lo que ya es público en el turnero (nombre, especialidad, matrícula,
  servicios y precio si `showPublicPrice`, «Sacar turno con X» con `?pro=`), horarios, sedes con link al mapa (null sin
  dirección), obras sociales y el contacto **del consultorio**. Nunca el WhatsApp de un profesional ni el email de
  nadie (`publicEmail` se edita pero no se publica). Invalidación `revalidateTag(CLINIC_SITES_TAG)` post-commit en
  «Sitio web», logo, nombre/contacto, suspensión, precio, `showPublicPrice`, servicios, OS y sedes.
- **Logo público versionado** (`/<slug>/logo?v=<logoUpdatedAt ms>`): **enmienda PP (D-PP-15, H-ID-1, 11-nov):** sirve
  para todo consultorio ACTIVO (`publicSurfacesOpenFor`; suspendido o de baja → 404), porque el portal, los mails y el
  ícono de la PWA del consultorio lo usan sin sede ni turnero. Antes: con la sede publicada **o con el turnero abierto** (CF3b PH-S: el turnero pinta el logo sobre la foto de cada profesional,
  `PublicClinic.logoUrl`, aunque el consultorio no haya prendido su sede; esa rama lee por slug sin cache para que un slug
  basura no deje entradas), revalida magic bytes y tope, y sirve `public, max-age=31536000, s-maxage=31536000,
  immutable` **solo** con el `?v` vigente. Sin `v` o con otro → **308** a `?v=<vigente>` (`max-age`/`s-maxage` 5 min)
  sin tocar Storage (ZA M3 → ZF2: un `?v` al azar por request bajaba el objeto cada vez); 404 con 1 min en el CDN.
  CF3b ZF5: el `s-maxage` (sin él el CDN de Vercel no guarda la respuesta de una función y cada visitante nuevo bajaba
  el objeto) y un **rate limit por IP** solo en el camino que baja bytes (`PUBLIC_PHOTO_BYTES_RATE_LIMIT`, clave
  `site-logo:ip:`); el 308 y el 404 no gastan cupo. El logo se guarda **sin metadatos** (`stripImageMetadata`, ZF5):
  es público desde CF3.
- **Encabezado con foto (CF3b BR-H, pedido de Martin del 05-nov):** `components/sede/sede-hero.tsx` pinta una foto de
  consultorio igual para todos (`public/sede/hero-consultorio-{960,1600,2400}.webp` + `-1600.jpg`, decorativa,
  `fetchPriority="high"`, `position: absolute` → CLS 0) con un velo en `--sky-*` de la paleta activa, el logo grande, el
  nombre, la frase y «Sacar turno». Movimiento solo CSS (zoom lento, «vértebras», barrido de luz); con
  `prefers-reduced-motion` no se mueve nada. `next.config.mjs`: `/sede/:path*` con `public, max-age=604800,
  stale-while-revalidate=86400` (sin hash en el nombre, así que no `immutable`: una foto nueva va con otro nombre) y
  `sede` entra a `RESERVED_SLUGS` (22 en total). La **OG** (`opengraph-image.tsx`) usa la misma foto
  (`hero-consultorio-og.jpg`, 1200×630 por `readFile` con ruta literal) con el velo de `components/sede/sede-og.ts`
  (copia de los tokens, `next/og` no lee CSS; un test los compara con `globals.css`); el trazado del build no sigue el
  `readFile`, así que va en `outputFileTracingIncludes` (`"/*/opengraph-image*"`). Si la foto falta, la OG sale sobre el
  color sólido, nunca 500. Recomendación a Martin: subir el isotipo como logo.
- **Slugs reservados derivados de `app/`** (`tests/unit/cf3-reserved-slugs.test.ts`): cada segmento de primer nivel
  (entrando a los route groups, más metadata y `public/`) tiene que ser un slug inválido. Se sumaron 21 (`caja`, `cobros`,
  `pagar`, `consultorios`, `contacto`…) y `sede` en CF3b (22); precheck `pre.M22.reservedSlugs`. «Sitio web» avisa si el slug quedó reservado
  pero no bloquea (el server tampoco: la sede simplemente no se publica).
- **Robots exactos** (`app/robots.ts`): cada segmento de la app se bloquea como `/<seg>$`, `/<seg>/` y `/<seg>?`, así
  `/tvsalud` no cae bajo `/tv`. La sede la cubre `Allow: /`; apagada da 404. Prendida = en el sitemap.
- **Canonical** `/<slug>`; `/consultorios/<slug>` apunta a ella cuando está prendida.
- **Activación:** el Titular en Configuración → «Sitio web» (`tenant.sensitive`: activar, frase ≤ 120, descripción ≤ 800,
  teléfono, WhatsApp y email públicos) o Plataforma (`setPlatformTenantSite`; soporte no la publica).
- **Subdominio dormido** (`lib/site-host.ts` + `middleware.ts`): con `SITE_ROOT_DOMAIN` sin setear (default) está
  apagado. Prendido, solo un host exactamente `<slug>.<SITE_ROOT_DOMAIN>` con forma de slug y no reservado sirve la sede
  (`/` → `/<slug>`, `/logo`) y todo lo demás sale con 308 al host de `NEXT_PUBLIC_APP_URL` (cookies de Supabase
  host-only). `*.vercel.app` nunca matchea (la regla vieja de 3 etiquetas tomaba las previews como slug). El canonical
  se queda en `/<slug>`.
- **Diseño:** dirección A del prototipo (`design_source/sede/sede-a.html`, editorial) + «Quién atiende cada día» de la B
  (`SEDE_SECTIONS` en `components/sede/sede-page.tsx` reordena). **Martin confirmó la A el 05-nov.** Colores:
  `Tenant.palette` (`data-palette` del wrapper), incluida la paleta de marca de ADR-038.

**Descartados.** Reusar `/consultorios/[slug]` (depende de `DIRECTORY_MODE`); URL firmada de Storage para el logo
(vence); prender el subdominio ya (necesita Vercel Pro + wildcard).

**Consecuencias.** Toda carpeta nueva de primer nivel en `app/` tiene que entrar a `RESERVED_SLUGS` (el test lo exige).
Prender el subdominio: [EXTERNAL-CONFIG §0.18](EXTERNAL-CONFIG.md#sede-cf3).

### ADR-037 — Co-titular y matrícula de la persona (status: ACCEPTED, CF3b, 05-nov-2026)

**Contexto.** En TMP atienden dos profesionales y Martin quiere que el segundo tenga las funciones del Titular sin poder
degradar al principal (consulta y OK del 05-nov). Hasta CF3 `account.owner` agrupaba «todo lo del Titular» y había un
solo OWNER por consultorio, que además es el dueño de la suscripción, de la cuenta de Mercado Pago del consultorio y
de WhatsApp Business.

**Decisión** (M23 `20261105120000_cf3_co_titular`):
- **Dato:** `Membership.grantCoOwner` BOOLEAN NOT NULL DEFAULT false, una delegación más de la membresía (molde de
  `grantSettings`/`grantBilling`, M8), no un valor nuevo de `Role`. CHECK `Membership_coOwner_role_check`: solo con
  `role = 'PRACTITIONER'` (el OWNER ya es el principal; Admin, Secretaria y Facturación no atienden).
- **Matriz de cuenta** (`lib/capabilities.ts`, cabecera; los tests usan los mismos nombres). `account.owner` se partió en
  tres:

  | Capacidad | Titular principal | Co-titular | Admin / Profesional | Secretaria / Facturación | Soporte |
  | --- | --- | --- | --- | --- | --- |
  | `account.owner` | ✓ | – | – | – | – |
  | `account.billing` | ✓ | – (nunca) | con `grantBilling` | – (corte de staff) | – |
  | `account.manage` | ✓ | ✓ | – | – | – |
  | `account.export` | ✓ | ✓ | – | – | – |

  `account.owner` = transferir, dar/quitar «Co-titular», su «Atiendo pacientes» y las cuentas externas a su nombre (MP
  del consultorio y su OAuth, WhatsApp Business). `account.manage` = delegar «Configuración» (dar «Planes y pagos» exige
  además `account.billing`), gestionar el equipo y transferir la HC de quien ya no atiende (custodia, ADR-046; desde BC2 anular una evolución
  ajena es solo del custodio, EV2-D15 enmendada). `account.export` = el export
  completo (`GET /api/consultorio/export`, que decide sin Actor con `canExportTenantData`, el mismo predicado). El resto:
  el co-titular tiene lo del Titular que atiende (`ALL`). Helpers en `lib/roles-core.ts` (`isPrincipalOwner`,
  `isCoOwner`, `isOversightMember`) y `lib/capabilities.ts` (`canExportTenantData`, `MEMBER_ACCESS_SELECT` con
  `grantCoOwner`); `requireAccountManage()`, `memberRoleLabel(m)` y `CO_OWNER_LABEL` («Co-titular»).
- **Nunca la suscripción:** sin `account.billing` aunque la fila tenga `grantBilling` (prender la marca lo apaga en la
  misma escritura, `setMemberCoOwnerInTx`); no ve «Plan y uso» (`lib/tenant-plan-usage.ts`: solo `account.billing`), no
  delega «Planes y pagos», no recibe los mails de cobro SaaS (`billingRecipients`) y los upsell le dicen «Pedile al
  titular…» (`moduleDeniedCopy(…, { seesPlan })`, ZF4b). El aviso de reconectar la cuenta de MP del consultorio va solo
  al principal (`lib/mp-connect/cron-internal.ts`, ZF4a).
- **Sí:** supervisa todo el consultorio como el Titular (`isOversightMember` en `lib/visibility.ts` y
  `lib/dashboard.ts`, un solo predicado desde ZF4a), recibe los avisos del Titular (`notifications-internal.ts`),
  exporta (también desde `/suspendido`). Desde BC2 no ve ni anula HC ajena (ADR-046).
- **Protecciones del principal** (`lib/team-internal.ts`): `actsAsOwner` sale del **rol** OWNER (el wrapper nunca lo
  arma por capacidades) y `teamStandingInTx` relee en la tx quién actúa (`principal` | `coOwner` | `member`): si el
  principal le sacó la marca un segundo antes, ya no puede. Frente al principal el co-titular tiene los límites del
  Admin: nada sobre su membresía, no transfiere, no ve el link de la invitación (usa «Reenviar»). Al bajar de plan, un
  Admin con «Planes y pagos» no puede deshabilitar a un co-titular (se lo trata como al OWNER salvo que actúe el
  principal, `lib/saas-plan-change-internal.ts`, fix M de CT-K2 en CT-I).
- **Dar y quitar:** `setMemberCoOwner(membershipId, enabled)` (`lib/invitations.ts`): `account.owner` + step-up de 2FA;
  prender solo a un PROFESIONAL aceptado y activo; CAS sobre lo leído; audit `membership.coOwner.change`. Defaults de
  CT-K2 (rigen hasta que Martin diga otra cosa): **D1** a un co-titular lo gestionan (rol, permisos, suspender,
  reactivar, quitar) solo el principal y Plataforma (`coOwnerTargetError` + `notCoOwnerUnlessPrincipal` en el CAS);
  **D2** el ex-Titular de una transferencia no queda co-titular; **D3** no hay acción de Plataforma para dar/quitar
  co-titular (el núcleo la admite; se suma si Martin la pide).
- **Limpieza por el CHECK:** cambiar el rol de un co-titular (`...(nextRole !== "PRACTITIONER" ? { grantCoOwner: false }
  : {})`), transferirle la titularidad (pasa a OWNER) y el demote del Titular viejo escriben `grantCoOwner: false` en la
  **misma** escritura (si no, 23514). Re-entrar por una invitación nueva entra sin co-titular
  (`lib/invite-activation-internal.ts`, ZF5: antes un co-titular suspendido que volvía como Admin chocaba con el CHECK)
  y el sembrado de QA (`scripts/lib/qa-tenants-core.ts`) también lo apaga al re-correr.
- **Reparto del principal** (ZF5, default de Martin pendiente): una regla cuyo «quien destina» es el Practitioner del
  principal reparte su plata; la crean o la cierran solo él (`isPrincipalOwnerPractitionerInTx`, en la tx, después del
  lock `rshare` y antes del CAS). El co-titular y un Admin con «Configuración» siguen con las demás (D-CF2-18).
- **Matrícula de la persona** (misma M23): `UserProfile.licenseKind` (MN | MP), `licenseNumber`, `licenseJurisdiction`
  (las 24 provincias, solo MP) y `licenseUpdatedAt` (la pone el trigger `UserProfile_license_stamp`). Todo o nada (los
  tres NULL, MN + número, o MP + número + provincia). Es un **dato de seguridad**, no se publica: la carga cada uno en
  «Mi agenda» → «Matrícula» (`setOwnLicense`, `lib/user-license*.ts`; `UserProfile` no tiene RLS, así que el `userId`
  sale siempre de la sesión), deja `license.updated` / `license.cleared` en `UserSecurityEvent` y el Titular la ve en
  Usuarios antes de dar «Co-titular».

**Descartados.** Un `Role` nuevo (tocaba cada comparación con OWNER y el enum); la matrícula en
`ProfessionalPublicProfile` (M11: exige `publicName`, es el contenido público y SERVICE_ONLY) o en
`Practitioner.licenseNumber` (por consultorio, texto libre y público, lo congela la firma de la ficha).

**Consecuencias.** Todo chequeo nuevo de «solo el Titular» elige entre `account.owner` (solo el principal) y
`account.manage` (los dos); nunca `role === "OWNER"` a mano (guard `pl-ownership-guard`). Una escritura nueva que cambie
`Membership.role` tiene que limpiar `grantCoOwner` en la misma sentencia.

### ADR-038 — Foto de la persona y marca del consultorio (status: ACCEPTED, CF3b, 05-nov-2026)

**Contexto.** Pedidos de Martin del 05-nov: cada profesional sube su foto (avatar en la app, turnero y sede) con un
marco igual para todos; el logo del consultorio adentro de la app; los colores de TMP (`design_source/tmp-brand/`).
Hasta acá solo existía `UserProfile.avatarUrl`, la URL de Google/Facebook que el login pisa.

> **Nota CF6d (18-nov):** la sección de la foto (y la matrícula si atiende) vive desde CF6d en la pestaña personal **«Mi
> perfil»** de Configuración, para todo el equipo (antes, al final de «Mi agenda», desde CF4 `efcf3e9`; quien no atendía
> no tenía dónde subirla). Ver ARCHITECTURE «CF6d».

**Decisión** (M24 `20261105130000_cf3_practitioner_photo`):
- **Foto por persona, opt-in por consultorio.** `UserProfile.photoStorageKey` + `photoUpdatedAt` (las dos o ninguna,
  CHECK) en el bucket privado `practice-assets` bajo `users/<userId>/photo/<nonce>.<png|jpg>`; el CHECK
  `UserProfile_photoStorageKey_check` ata el prefijo al id de la fila para que ninguna fila apunte a una firma o a un
  logo. `Practitioner.showPhotoPublic` (default false, por consultorio, Ley 25.326): sin él la foto no sale en el
  turnero ni en la sede de ese consultorio; en la app sale sin flag (la ve el equipo). Nunca se cae a `avatarUrl`.
- **Subida** (`lib/user-photo.ts` + `-internal` + `-logic`): el cliente la reduce a 512×512 con canvas
  (`lib/photo-resize.ts`, PNG si tiene alfa, JPEG si no, sin librerías); el server no confía: PNG/JPEG por magic bytes,
  ≤ 1 MB, ≤ 2048 px por lado (bomba de descompresión) y **`stripImageMetadata`** (saca EXIF/GPS, XMP, texto y bytes
  después del EOI/IEND). Rate limit 10 cada 10 min por usuario. El objeto viejo se borra después del commit.
  `UserSecurityEvent` `photo.updated` / `photo.removed` (ZF4a). Post-commit se revalidan solo la sede y el turnero de
  los consultorios donde la persona la publica (ZF5; antes `revalidatePath("/", "layout")` purgaba todo el sitio).
- **Rutas:** propia `/api/me/photo?v=<ms>` (`private, max-age=31536000, immutable`); pública
  `/api/public/pro-photo/<practitionerId>?v=<ms>`: solo con superficie pública abierta, profesional reservable, opt-in y
  foto; cualquier «no» es el mismo 404 (1 min en el CDN). Query distinta a la canónica (`isCanonicalPhotoQuery`) → 308
  sin bajar bytes (5 min). 200 con **`public, max-age=86400, s-maxage=86400`** + `nosniff`, sin `immutable` (ZF4a:
  retirar el opt-in tiene que surtir efecto en un día, no en un año); rate limit por IP solo en el camino que baja
  bytes (`PUBLIC_PHOTO_BYTES_RATE_LIMIT`). DTOs: `ConfiguracionMiAgendaData.photo`, `PublicClinic.practitioners[].photoUrl`,
  `ClinicSite.practitioners[].photoUrl`. El avatar del shell sale de la foto de acceso (`loadAccessMemberships` trae
  `photoUpdatedAt` en la misma sentencia, 0 sentencias nuevas, ZF4a) como `AppShell.userPhotoUrl`.
- **Marco:** `components/ui/practitioner-photo.tsx` (`PractitionerPhoto`, server-safe, sin framer): disco blanco, sombra
  en `color-mix(--sky-600)`, anillo `--sky-500`, foto `object-fit: cover` (un PNG transparente queda recortado sobre
  blanco) y el logo del consultorio en una insignia abajo a la derecha (~32 %); sin foto, las iniciales de
  `lib/person-initials.ts` en el mismo marco (una sola regla desde ZF4b: «Lic. Ana Pérez» → «AP»). Lo usan el turnero
  (con `PublicClinic.logoUrl` = `/<slug>/logo`, ADR-036), la sede, el avatar de la app y «Mi agenda». Una foto que no
  carga deja el disco vacío (aceptado: no es componente de cliente).
- **Logo en la app** (BR-L): `GET /api/consultorio/logo?t=<tenantId>&v=<logoUpdatedAt ms>` (`tenantLogoUrl`,
  `lib/tenant-logo.ts`) con sesión y membresía usable en ese consultorio (sin Actor: sirve a `/elegir-consultorio`);
  consultorio ajeno o sin logo = el mismo 404; query no canónica → 308 sin bajar bytes (ZF4a: antes un parámetro de más
  bajaba el objeto); 200 `private, max-age=31536000, immutable`. Lo pintan el selector del sidebar, la barra móvil, el
  menú de cuenta y `/elegir-consultorio` (`TenantLogo`, caja fija, iniciales si no carga; `useTenantBrand()` en
  `components/layout/tenant-brand-context.tsx`). En mobile, con logo, la marca del producto pasa a baldosa al lado.
- **Paleta de marca** (BR-P, `lib/brand-palettes.ts`): además de las cuatro generales (`sky`, `mint`, `coral`,
  `violet`) hay paletas de un consultorio puntual; hoy solo **`tmp`** (`#1A436C` / `#53A0AA`, medidos del logo), con su
  bloque `[data-palette="tmp"]` en `globals.css` que reasigna `--sky-*`. Existe para un consultorio cuando
  `Tenant.palette = "tmp"`, y eso lo asigna **solo Plataforma** (Consultorio → Ciclo de vida → colores, «TMP (de
  marca)», con confirmación; `setPlatformTenantSite`). Con eso: la sede y el turnero la pintan; Apariencia se la ofrece
  a los miembros de ese consultorio (`palettesForTenant`), que la eligen (es preferencia del usuario; en otro
  consultorio se pinta la de siempre, `effectivePalette`); «Sitio web» ofrece las cuatro generales + la asignada, y
  dejarla pide confirmación (ZF5) porque solo Plataforma la vuelve a poner. Los tintes del turnero salen de
  `color-mix(var(--sky-700) …)` (ZF4b); el fondo `--bg-public` no cambia con la paleta (C-F1).

**Descartados.** La foto en `Practitioner` (la persona la subiría una vez por consultorio); reusar `avatarUrl` (URL de
terceros que cambia con cada login); `immutable` de un año en la foto pública (no deja retirar el consentimiento); URL
firmada de Storage para el logo de la app (vence y no se cachea).

**Consecuencias.** Toda superficie pública que muestre a una persona usa `photoUrl` del DTO (opt-in ya aplicado) y nunca
arma la URL a mano. Una paleta de marca nueva = su key en `BRAND_PALETTES`, su bloque en `globals.css` y su swatch.

### Módulos nuevos de CF3 y CF3b

| Módulo | Qué es |
| --- | --- |
| `lib/copago.ts` (`particularQuoteCents`) · `lib/billing-internal.ts` (`loadPractitionerPricesInTx`) | Escalera con precio del profesional (ADR-035) |
| `lib/practitioner-self-scope.ts` | Gate «propio o `schedule.configure`» |
| `lib/public-insured-contact.ts` · `components/booking/wizard/insured-contact.tsx` | WhatsApp del profesional para pacientes con OS |
| `components/configuracion/panels/practitioners/own-service-form.tsx` | Servicio propio desde «Mi agenda» |
| `lib/patient-share-types.ts` · `components/patients/contact-actions.tsx` · `contact-actions-logic.ts` | Compartir desde el perfil (D-CF3-8) |
| `lib/clinic-site-{types,logic,internal,settings,settings-schemas}.ts` · `app/(sede)/` · `components/sede/` · `site-panel.tsx` | Sede digital (ADR-036) |
| `lib/site-host.ts` | Subdominio dormido |
| `components/sede/sede-hero.tsx` · `sede-og.ts` · `public/sede/` | Encabezado con foto y OG de la sede (CF3b, ADR-036) |
| `lib/services-schemas.ts` (`serviceOwnerFor`) | Alta con «Para todo el consultorio» (CF3b SV) |
| `lib/co-owner-types.ts` · `components/configuracion/panels/users-co-owner-logic.ts` | Co-titular (ADR-037) |
| `lib/user-license{,-internal,-logic,-schemas}.ts` · `license-section.tsx` | Matrícula de la persona (ADR-037) |
| `lib/user-photo{,-internal,-logic}.ts` · `lib/photo-resize.ts` · `app/api/me/photo/` · `app/api/public/pro-photo/` · `photo-section.tsx` · `components/layout/user-photo-context.tsx` | Foto de la persona (ADR-038) |
| `components/ui/practitioner-photo.tsx` · `lib/person-initials.ts` | Marco de la foto e iniciales únicas (ADR-038) |
| `lib/tenant-logo.ts` · `app/api/consultorio/logo/` · `components/layout/tenant-logo.tsx` · `tenant-brand-context.tsx` | Logo del consultorio en la app (ADR-038) |
| `lib/brand-palettes.ts` | Paletas generales y de marca (`tmp`, ADR-038) |

## CF4 (09-nov-2026): bug del guardado, riesgos medios, Mercado Pago listo, avisos push y roles de base

> En prod desde el 16-nov (push único M25…M33b).

Plan §31, hallazgos en AUDIT [«Ronda CF4»](AUDIT.md#ronda-cf4). Migración **M25** `cf4_version_servicios_avisos`
(`Service.updatedAt` para el lock optimista de servicios y `UserPreferences.notificationPrefs`). Decisiones con default
D-CF4-1..11 (plan §31.12).

### ADR-039 — Avisos push por evento (status: ACCEPTED, CF4, 09-nov-2026)

> **Enmienda PP (12-nov):** avisos al **paciente** (push o mail, aviso del mismo día por GitHub Actions) en ADR-045,
> parte de PP.

**Contexto.** CF2 (ADR-034) avisa solo los turnos online. Martin (decisión 7 del 09-nov) pide 4 eventos más,
configurables por persona: turno nuevo para vos, turno cancelado o movido, llegó tu paciente y paciente nuevo.

**Decisión.**
- **Eventos y destinatarios.** Turnos: el profesional del turno, si lo hizo otro (Secretaria, plan, serie, candado,
  otro miembro). «Llegó» cuando recepción lo marca. Paciente nuevo: alta del staff → profesional a cargo + Titular y
  co-titulares; alta del turnero → solo Titular y co-titulares (el profesional ya recibe «Nuevo turno online»);
  reasignación → «Te asignaron un paciente» al nuevo a cargo. **Nunca** a quien hizo la acción (D-CF4-2).
- **No avisa (D-CF4-3):** turnos de hace más de 1 h (`PUSH_PAST_GRACE_MS`), ausente, reactivar, «Llamar», «En atención»,
  lo propio y las reservas `pub:` al crearse (ya tienen su aviso de ADR-034).
- **D-CF2-20 cambia (D-CF4-4):** un turno cargado por el staff ahora manda push al profesional; mail sigue sin mandar.
- **Disparo híbrido.** *Turnos:* quien arma el ref lo marca con `BookingChangeRef.notify` (`"created" | "cancelled" |
  "moved" | "arrived"`) y le pasa el autor al hook con `afterBookingsCommitted(tenantId, refs, { by })`
  (`lib/booking-events-internal.ts:63-91`). El hook suma un **paso 4** (`runBookingPushStep`,
  `lib/push-events-internal.ts:140`) que corre **en paralelo con el paso 3** (WhatsApp). **Enmienda aditiva a C-SV3**
  (como el `roomId` de SR): la firma vieja sigue valiendo, y el realtime no ve los campos nuevos porque
  `buildRealtimeMessages` copia campos con nombre. *Pacientes:* llamada explícita a `notifyPatientPush`
  (`lib/push-events-internal.ts:207`). Inferir el evento adentro del hook costaba una query en **cada** escritura de
  turno (cobros, notas, «Llamar») sin poder distinguir una cancelación de una edición.
- **Lotes y tags.** Un commit = un push por destinatario («Te agendaron 20 turnos», «Se cancelaron 5 turnos tuyos del lun
  10/11»). Tag con prefijo por tipo (`bk-new-`, `bk-cxl-`, `bk-mv-`, `bk-arr-`, `pt-new-`): una cancelación no
  reemplaza en silencio al aviso anterior. El reintento de un lote con la misma key vuelve a mandar el agregado con el
  mismo tag: reemplaza la notificación sin sonar.
- **Sin PHI** (D-CF2-11): ni paciente ni servicio en título o cuerpo («Turno nuevo para vos · lun 10/11 · 10:30 ·
  {Consultorio}», «Llegó tu paciente · Turno de las 10:30», «Paciente nuevo a tu cargo»).
- **Preferencias por persona** (D-CF4-1): `UserPreferences.notificationPrefs` (M25, JSON con CHECK de objeto),
  `PUSH_EVENT_KEYS = ["bookingForMe","bookingChanged","patientArrived","patientNew"]` (`lib/notification-prefs.ts:13`);
  `NULL` = los 4 prendidos. Solo salen a los dispositivos que esa persona activó. Lo de turnos online sigue en
  `Practitioner.notifyBookingPush/Email`.
- **Destinatarios en una sentencia:** profesional + usuario no deshabilitado + membresía aceptada y no deshabilitada +
  preferencias + `EXISTS` de dispositivo, con `tenantId` a mano.
- **Costo:** **0 sentencias sin VAPID** o si todo lo hizo uno mismo (el chequeo va antes del `import()` de `web-push`,
  que además quedó memoizado); con destinatarios, 1 sentencia + envío, tope de 3 s (2 s y TTL de 15 min para «Llegó»).
  Nunca tira. Los presupuestos de perf no se movieron.
- **Dispositivos (D-CF4-6):** cualquier miembro menos soporte puede activarlos (`resolvePushUser`); antes solo quien
  atendía.
- **UI (D-CF4-5, D-CF4-7):** pestaña personal **«Avisos»** (`?tab=avisos`) para quien atiende y para Titular /
  co-titular: «Este dispositivo», los 4 eventos y, para profesionales, mail y push de turnos online. Sin VAPID, la
  tarjeta de eventos se oculta y la pestaña no aparece para quien no atiende. «Mi agenda › Avisos» pasa a link. La
  campana no cambia.

**Descartados.** Inferir el evento en el hook (costo por escritura); un push por turno en los lotes (ruido); mail para
los turnos del staff; preferencias por consultorio (el dispositivo y la atención son de la persona).

**Consecuencias.** Antes del deploy hay que avisarle a TMP: quien ya activó un dispositivo en CF2 empieza a recibir los 4
eventos. Sin VAPID en Vercel ([EXTERNAL-CONFIG §0.17](EXTERNAL-CONFIG.md#push-cf2)) no sale ningún push.

### Pasarela de pago de 15 min (enmienda de ADR-026; D-CF4-11, reemplaza TP-D24)

**Contexto.** Con cobro REQUIRED la reserva retenía el horario 30 min y un pago tardío se confirmaba aunque la reserva
hubiera vencido (TP-D24), sin re-chequear el cupo (AUDIT `cupo-1-toctou`). Martin (decisión 16 del 09-nov): **sin pago
no hay turno**; 15 min para pagar; reintento mientras quede tiempo; si no, volver a elegir horario. La ficha del
paciente se crea igual (17); los modos Apagado y Opcional no cambian (18).

**Decisión.**
- **Plazos** (`lib/booking-capacity.ts:72-90`): `PENDING_PUBLIC_HOLD_MS` = 15 min es la pasarela (la preferencia de MP
  vence con ella, `binary_mode`). Para el **cupo** la reserva cuenta 10 min más (`PUBLIC_HOLD_CONFIRM_GRACE_MS`, invisible
  para el paciente): `PUBLIC_HOLD_CAPACITY_MS` = 25 min, así nadie toma el horario mientras llega la confirmación.
- **«Pagó a tiempo»** = `paidWithinHold(date_approved, createdAt)` (`lib/online-charge-logic.ts:316`): `date_approved` del
  pago **re-consultado** a MP ≤ alta + 15 min + 2 min de tolerancia de reloj; sin fecha → false (fail closed).
- **Confirmación** (webhook y `/ok`): toma los locks de agenda (`lateConfirmLockKeys`: cupo + día + hora, como el submit)
  **antes** de `Booking FOR UPDATE` y de `OnlineCharge FOR UPDATE` (orden C2), con reintento si el turno se movió entre
  la lectura y el lock, y re-chequea con `lateConfirmVerdictInTx` (cupo, otro servicio, tope y bloqueos). Confirma solo
  si pagó a tiempo **y** el horario sigue libre. Si no: `cancel-lapsed` (el turno queda CANCELLED: el índice parcial no
  traba un nuevo turno del mismo paciente), el cobro queda PAID para conciliar y sale «Pago recibido fuera de término: no
  se asignó turno. Reintegralo desde Mercado Pago o escribile al paciente para darle otro horario.» a Titulares,
  operadores de agenda, profesional y creador del link. Nunca `isOverbooked` por esto.
- **`/ok`** (`lib/public-booking-return-internal.ts`) consulta el pago por id con el token del profesional (nunca lee el
  estado de la URL) y confirma por el mismo camino. Topes por IP y por reserva (`pub:return:b:<id>`); corta si el cobro
  no está ACTIVE/AUTHORIZED. `failed` / `pending` muestran «Te quedan N min para pagar» + «Intentar de nuevo» (reabre el
  pago de la misma reserva; la preferencia se guarda con CAS) o, vencido, «Se terminó el tiempo para pagar» → «Elegir
  otro horario».
- **Reserva vencida sin pago = no existe para nadie** (`isLapsedPublicHold`, `notLapsedPublicHoldWhere/Sql` en
  `lib/booking-visibility.ts`): fuera de agenda, Mes, ocupación, ficha, portal, ICS, Inicio, lista de Pacientes y ⌘K.
  Queda en la base para auditoría. Si ese paciente vuelve a tener turno en ese instante (alta suelta, lote, motor de
  planes), `lib/booking-lapsed-hold-internal.ts` la cancela en la misma tx del INSERT, después de los locks, y vence su
  cobro ACTIVE; no toca una con pago AUTHORIZED/PAID (lo resuelve el webhook).
- **Turno muerto + pago (D-CF4-8):** cobro completo → `mark-paid` (PAID · Mercado Pago, sin reactivar); seña AUTHORIZED →
  `revert-authorized`. **Enmienda CF5a (D-CF5-1, AUDIT CF4 fila 28):** el pago completo fuera de término también queda
  `cancel-lapsed` + `mark-paid` (se ve en Caja y Facturación) y se puede imputar a otro turno (ADR-040).

**Descartados.** «Confirmar como sobreturno» el pago tardío (diseño previo: rompe el cupo); token firmado en la URL de
estado (D-CF4-9); un cron que cancele las vencidas (se resuelve al leer y al dar de alta, sin escrituras de fondo).

**Consecuencias.** El webhook sostiene los locks de agenda mientras confirma: un alta del staff en ese horario espera
milisegundos (fila 10). Sin Upstash, dos instancias pueden crear dos preferencias en un reintento (fila 31; el CAS deja
una). Con el modo Obligatorio hay que avisarle a TMP que el paciente tiene 15 min para pagar.
**Enmiendas CF5a:** el reintento ya no es un link a la misma preferencia sino un POST a `/booking/<id>/pagar`, que busca
el pago en MP antes de reabrir (ADR-040); la confirmación mira bloqueos y excepciones también con la reserva reteniendo
cupo, y un bloqueo nuevo anula las reservas que se están pagando (`slot_blocked`).

### Módulos nuevos de CF4

| Módulo | Qué es |
| --- | --- |
| `lib/notification-prefs.ts` · `lib/push-events-{logic,internal}.ts` · `components/configuracion/panels/avisos-panel.tsx` · `avisos-logic.ts` | Avisos push por evento (ADR-039) |
| `lib/booking-late-confirm-internal.ts` · `lib/booking-visibility.ts` · `lib/booking-lapsed-hold-internal.ts` · `lib/public-booking-return-internal.ts` | Pasarela de 15 min |
| `lib/public-booking-read-internal.ts` | Lecturas públicas fuera de `"use server"` (M1/M6) |
| `lib/online-payments-settings-internal.ts` | `getOnlinePaymentsSettings` server-only |
| `components/configuracion/panels/practitioners/inline-save.tsx` | Pie «Guardar / Sin cambios / Guardado ✓» de los editores en línea |
| `prisma/roles.local.sql` (+`kinesoft_service`) · `scripts/prod-precheck` `--roles` · tarjeta «Base de datos» de Sistema | Roles de base ([DEPLOYMENT §1](DEPLOYMENT.md)) |

## CF5 (10-nov-2026): guardado que responde, Mercado Pago sin huecos (CF5a) y Mes con Turnos y Carga (CF5c)

> En prod desde el 16-nov (push único M25…M33b).

Plan §32, hallazgos en AUDIT [«Ronda CF5»](AUDIT.md#ronda-cf5). Migración **M26** `cf5_cobros_imputacion` (imputación de
cobros online y motivo `slot_blocked`). Decisiones con default D-CF5-1..16 (`wip-20/cf5-design-mon.md` §1). Enmienda
de locks C2 (1e) en ADR-004. CF5b (resto del guardado, área por área) y CF5c (Mes con «Turnos» y «Carga», ADR-041)
cerradas en develop el mismo día, sin migración: abajo.

### ADR-040 — Imputación y reintegro de cobros online (status: ACCEPTED, CF5a, 10-nov-2026)

> **Enmienda BC3 (14-nov, ADR-048, C-AUS2): `fee-applied`.** Mientras un turno tenga un cargo por ausencia vivo (PENDING
> o PAID) con `depositAppliedCents > 0`, lo pagado de antemano de ese turno queda **retenido**:
> - `imputationBlocker` y `refundBlocker` devuelven `fee-applied` («Lo pagado está retenido por un cargo por ausencia:
>   perdonalo antes de imputarlo o reintegrarlo.»), bajo el lock del turno y antes del step-up;
> - `online_charge_guard` (M33 = cuerpo de M28 + `feeId`) rechaza la imputación desde ese turno;
> - bloquea **a nivel turno**, también una seña que entró después del cargo (AUS-MP-H5). Perdonar el cargo libera todo
>   a las reglas de siempre;
> - Facturación no ofrece «Imputar o reintegrar» sobre una seña retenida (ZB-6). Cobros sí muestra el botón, y la
>   action responde con el copy (AUS-MP-H1, aceptado: apagarlo antes cuesta una lectura por página);
> - el link de un cargo (`feeId`) **nunca** es imputable (CHECK de forma);
> - el 2.º checkout del mismo link de un cargo sigue con el reintegro automático de D-CF5-8. El pago de un cargo que ya
>   estaba saldado por otro camino va con campana y sin reintegro automático (D-AUS-17).

**Contexto.** Con la pasarela de 15 min (CF4) aparecieron cobros PAID sin turno vivo: el pago tardío, el turno que se
canceló o quedó ausente después de pagar, el link libre. La plata estaba en Mercado Pago pero la app solo sabía avisar
«reintegralo desde Mercado Pago»: no se podía usar para otro turno ni devolver desde la app, y había dos reglas para la
misma plata (fila 28 de CF4). Además, «Intentar de nuevo» reabría la preferencia sin preguntarle a MP si ya había un
pago (doble cobro posible), un bloqueo creado durante la pasarela no frenaba la confirmación, y `rawPayload.flags` se
leía pero nunca se escribía. Decisiones 2, 3, 4, 6 y 8 de Martin del 10-nov.

**Decisión.**
- **Columnas nuevas, write-once (M26).** `bookingId` no se puede mover (identidad del guard de M18, FK compuesta e índice
  del turnero), así que M26 suma `imputedBookingId`, `imputedKind`, `imputedAt` e `imputedByUserId`: las 4 juntas o
  ninguna, solo sobre PAID/REFUNDED, distinto de `bookingId`. Se escriben **una vez**, como el comprobante (D-CF5-5): un
  error se corrige reintegrando. FK compuesta `(imputedBookingId, tenantId, patientId)` → Booking RESTRICT (mismo
  consultorio y paciente por la base; las FK saltean RLS y prod es BYPASSRLS); profesional y estado del destino los valida
  el guard (una FK con `practitionerId` rompería en 500 cualquier reasignación futura).
- **Turno y efecto efectivos.** Turno = `COALESCE(imputedBookingId, bookingId)`, efecto = `COALESCE(imputedKind, kind)`.
  Un helper único (`lib/online-charge-effective-sql.ts` en SQL, `effectiveChargeTarget` en TS) y un ratchet contra los
  `"bookingId" =` crudos. El trigger de la seña va al turno efectivo y dispara también con `UPDATE OF "imputedBookingId"`
  (recalcula origen y destino). Caja, Ingresos, Facturación, `toggleBilling`, links, export, P7 y Cobros leen así.
- **Imputar** (`imputeChargeInTx`, action `imputeOnlineCharge`). Origen = cobro PAID sin imputar con turno CANCELLED o
  NO_SHOW, o link libre; sin reclamo, reintegro parcial, reintegro en curso ni cobro a mano del origen (D-CF5-4).
  Destino = turno CONFIRMED o COMPLETED, UNPAID o FAILED, **mismo paciente y mismo profesional**, sin AUTHORIZED ni
  `Payment` legado, que deba algo (D-CF5-3). **Exacto** (FULL: el destino queda PAID por Mercado Pago) o **parcial**
  (DEPOSIT: suma como seña); **sin excedente** ni saldo a favor fuera de planes (D-CF5-2): lo que sobra se reintegra.
  Imputa quien cobra para ese profesional (`canCollectCopago`); soporte nunca (D-CF5-6). Si el origen era un FULL que lo
  dejaba PAID, `unmark-paid` lo vuelve a «Por cobrar» (salvo que lo cubra otro pago). Los links vivos del destino se anulan
  (`collected`) y sus preferencias se vencen después del commit.
  - **Desvío del diseño:** todos los chequeos (copago, `imputationFit`, bloqueadores) van **antes** de anular links:
    con el orden literal, un `excess` devolvía `blocked` con links ya anulados dentro de una tx que el caller commitea.
    Un `blocked` nunca deja nada escrito; si el guard de M26 rechaza igual (P0001), `ImputationGuardError` revierte todo.
- **Reintegrar** (`refundOnlineCharge`). Siempre **total** (Caja, Ingresos y Facturación suman `amountCents`, TP-D25). Lo
  hace **el dueño de la cuenta** (D-CF5-7): la de un profesional, ese profesional; la del consultorio, el Titular con
  `requireStepUp` **antes** de la tx (`StepUpProvider` en Cobros, Facturación y la sección de plata del turno). Marca
  `rawPayload.refund = requested` bajo lock y commitea; el POST a MP va después, con clave fija `kinesoft-refund-<id>`
  (un doble clic da `refund-pending`; un `requested` de más de 15 min se puede reintentar con la misma clave y MP devuelve
  el mismo reintegro). El estado del cobro y del turno lo escribe el consumidor (`source: "request"`), con **un** aviso.
- **Automático solo para duplicados de MP** (D-CF5-8): el aprobado de **otro** pago sobre un cobro que ya tiene
  comprobante, clave `kinesoft-dup-<cobro>-<pago>`, después del commit del webhook y con presupuesto de tiempo; lo que falla
  queda en `rawPayload.duplicates` y lo barre el cron. Un duplicado nunca puede ser el `mpPaymentId` del cobro. «Turno ya
  cobrado a mano» y el pago de un link que anuló una imputación parcial quedan con aviso + «Reintegrar» manual.
- **Bloqueos que anulan reservas en pasarela** (D-CF5-9). «Bloquear horario», el candado del día, el día cerrado y el
  horario especial **avisan antes** (`needsHoldConfirm` → «Bloquear igual») y anulan las reservas del turnero que se están
  pagando: el turno se cancela y el cobro ACTIVE pasa a CANCELLED con `slot_blocked` (M26); la preferencia se vence después
  del commit. Un AUTHORIZED no se anula (el guard lo prohíbe): se avisa y, si el pago entra, el respaldo de la
  confirmación (`slotBlockedInTx`: TimeBlock + ScheduleException CLOSED/CUSTOM_HOURS, no la plantilla semanal, D-CF5-11)
  no da turno, la plata queda visible y se avisa al staff. El bloqueo de sala no anula. `cancelBookingsInTx` anula cobros
  solo si se le pide (`liveCharges`, D-CF5-16): Planes sigue con el cron. Un bundle viejo sin `cancelPaymentHolds` anula
  sin aviso previo (D-CF5-13). El paciente ve «El profesional bloqueó ese horario. Elegí otro.».
- **`/pagar` sin doble cobro** (D-CF5-12). «Intentar de nuevo» es un form POST a `/booking/<id>/pagar` (antes un
  `next/link` que prefetcheaba la preferencia; el prefetch ahora da 204 sin efectos y todo va con `no-store`). El server
  vence la preferencia, **busca en MP** un pago de esa referencia, lo consume si existe y recién ahí reabre. **Falla
  cerrado**: si la búsqueda no responde, no reabre (→ `verify`). Después de reabrir relee el cobro y, si el webhook del
  primer pago entró en el medio, la vuelve a vencer (H-RACE-1, el único doble cobro real que encontró la corrida). Tope
  propio `pub:pay:b:<id>` además del de IP.
- **Aviso «Reconectá»** (D-CF5-15): un 401 con token vigente fuerza **un** refresh; `invalid_grant` marca REAUTH y avisa
  desde un pedido o el webhook, no solo el cron (`withAccountToken` recibe `source`), sin repetir un aviso igual sin leer
  de los últimos 10 min. Un 403 (falta el scope `write` de los reintegros) se muestra como «reconectá» sin marcar la cuenta.

**Descartados.** Mover `bookingId` (rompe la identidad del guard, la FK compuesta y el índice del turnero); imputar a otro
profesional (se reintegra); saldo a favor fuera de planes; reintegros parciales (Caja suma `amountCents`; un parcial hecho
en MP bloquea imputar y reintegrar); deshacer una imputación (write-once; queda la fila 37 de CF5 como M27 si TMP lo pide);
reintegro automático de todo pago sobrante (solo duplicados de MP: lo demás puede ser un acuerdo con el paciente);
llamar a MP dentro de la tx (sostendría locks de agenda durante el HTTP).

**Consecuencias y riesgos.**
- Toda lectura nueva de plata por turno usa el helper efectivo (AUDIT §5.91); MP siempre después del commit (§5.92).
- El profesional de un turno no cambia (§5.93, `[CF5-ZA4]`): por eso un cobro imputado no queda en otro profesional.
- Un pago imputado **en parte** a un turno que después se cancela solo sale reintegrando (fila 37, decide Martin).
- La búsqueda de MP puede atrasarse unos segundos: el respaldo de un pago que no aparece es el reintegro automático del
  duplicado. Un pago `in_process` que entra después de la relectura deja la preferencia abierta mientras MP revisa
  (fila 30).
- MP puede rechazar un reintegro (saldo insuficiente, plazo vencido, falta el scope `write`): el copy manda a hacerlo
  desde Mercado Pago. Martin verifica el scope con S12-S16 del diagnóstico en sandbox.
- D-CF5-14 cambia los saldos de planes con seña que TMP ya ve (fila 13). `rawPayload` tiene tope de 64 kB: `duplicates`
  10 entradas, `attempts` 20.
- La migración toma SHARE ROW EXCLUSIVE sobre `Booking` por las FK hasta el COMMIT: correrla sin turnero activo
  ([RUNBOOK «M26 en prod»](MIGRACIONES-RUNBOOK.md)).

### Núcleo del guardado (CF5a y CF5b, decisión 1 del 10-nov)

- **Hook único:** `useSaveAction` (`hooks/use-save-action.ts`) sobre `runSave` / `classifyThrown` puros
  (`lib/save-action-core.ts`). Compuerta sincrónica (`useRef`): un segundo `run` en vuelo vuelve `skipped`; la `key` del
  botón tocado se fija en el mismo clic (solo ese botón dice «Guardando…»). `runSave` **nunca tira** salvo el control de
  flujo de Next (`NEXT_REDIRECT` / `NEXT_NOT_FOUND`): red caída → «No pudimos conectar…», error con `digest` → «Algo falló
  al guardar…», `ReadOnlyModeError` → el copy del modo (en prod llega sin mensaje). Reporta con `reportClientError(…,
  { kind: "action" })`. `stepUp: true` envuelve en `useStepUpAction`; cancelar la 2FA o un confirm devuelve `null` = sin
  aviso. Reglas de feedback en el JSDoc: drawer o modal que se cierra → toast; editor en línea → «Guardado ✓»; toggles y
  reorden → solo error y vuelta atrás.
- **Botones:** `Button` suma `busyText`; `SaveButton` («Sin cambios» / «Guardando…» / «Guardado ✓») con `aria-disabled` y
  guard del clic (Enter ignora `aria-disabled`: el submit chequea `busy || !dirty`).
- **Tres variantes, una sola regla** (CF5b). El núcleo de `runSave` (nunca tira, mensaje por tipo de falla, botón
  tocado ocupado, sin doble envío) es el mismo; cambia qué arrastra cada una al bundle:
  - **`useSaveAction`** (`hooks/use-save-action.ts`) en toda la app `(app)`: trae `step-up-modal` (con `Modal` →
    framer-motion), la red y `toast`, porque ahí hay step-up y modo solo lectura del consultorio.
  - **`useLightSave`** (`hooks/use-light-save.ts`) en turnero, portal, `/invite`, onboarding y login/alta: sin esos
    imports, que en superficies públicas están prohibidos (C-F3.5, `public-surface-imports.test.ts`) y no entran en sus
    presupuestos (turnero ≤135 kB, portal ≤125, onboarding ≤160). Ahí no hay step-up ni modo lectura. Repite el copy de
    `SAVE_COPY` (`[CF5-F2]` fija que no se separen) y no importa el hook (`[CF5-F3]`). Tres componentes que cargan
    estáticos en `/pacientes/[id]` o en el menú de todas las rutas (`hero`, `share-patient-button`,
    `public-booking-switch`) usan try/catch + `busy` explícito por el mismo motivo.
  - **`usePlatformSave`** (`components/plataforma/use-platform-save.ts`) en Plataforma: el hook con `fn` envuelta en
    `usePlatformAction()`, que ya compone la re-verificación TOTP de Plataforma con el step-up por usuario. Con
    `stepUp: true` del hook se pediría dos veces; cancelar cualquiera de los dos modales = `null` = sin aviso.
- **Step-up diferido:** el challenge y las opciones de 2FA de `step-up-modal` se cargan por `import()` (CF5a INT): estático
  metía `lib/two-factor` (`"use server"`) en el first-load de toda pantalla con el hook. Cancelar el step-up (también el
  propio de MP del consultorio y WhatsApp, ZB2-2) es `cancelled`, sin aviso.
- **Red global:** `WriteRejectionNet` siempre montada en el layout de `(app)` (reemplaza `ReadOnlyWriteGuard`, que queda
  como wrapper) para lo que escapa del hook (`void action()`), dedupe por id de toast. **El listener se difiere** (CF5a
  ZF4, ZB-4): matchers, copy y reporte viven en `write-rejection-listener.tsx` y bajan por `import()` en un efecto con
  `catch` después de hidratar (no `next/dynamic`: si el chunk no baja, la red no puede tirar la pantalla). El provider que
  queda estático es chico; /agenda pasó de 180,5 a 179,4.
- **Links en lugar de separadores:** `lib/path-hints.ts` (`PathHint`, `pathHintText`, `pathHintFor` que falla cerrado) +
  `PathHintLink`, que dentro de Configuración cambia de pestaña con `goTo(tab, hash)` respetando el dirty-guard y lleva
  el foco al destino. Adoptado en todas las pantallas en CF5b; en mails el lugar va en texto y el botón lleva con URL
  absoluta. `lib/path-hints` no entra al first-load de `(app)`: `PLAN_CHANGE_HINT` es literal en `lib/tenant-modules.ts`
  con test de paridad (ZB2-1).
- **Ratchets en cero** (`tests/helpers/save-scan.ts`): `unguardedTransitions` y `primaryActionWithoutBusy` 142 / 136 →
  127 / 128 (CF5a) → **0 / 0** (CF5b), y separadores de ruta 70 → **0**. Ya no se regraban: un caso nuevo es un error
  (TESTING «Patrones nuevos de CF5b/CF5c»).

### Módulos nuevos de CF5a

| Módulo | Qué es |
| --- | --- |
| `lib/save-action-core.ts` · `hooks/use-save-action.ts` · `components/ui/save-button.tsx` · `components/layout/write-rejection-net.tsx` | Núcleo del guardado |
| `lib/path-hints.ts` · `components/ui/path-hint-link.tsx` · `components/configuracion/config-tab-nav.tsx` | Links en lugar de separadores |
| `lib/dashboard-logic.ts` | Inicio: `bookingOutcome`, `dashboardScopeToken`, textos (puro) |
| `lib/online-charge-effective-sql.ts` | Turno y efecto efectivos en SQL (único permitido) |
| `lib/online-charge-imputation-{logic,internal}.ts` · `lib/online-charge-refund-internal.ts` · `lib/online-charge-actions{,-types}.ts` | Imputar y reintegrar (ADR-040) |
| `lib/slot-holds-{logic,internal}.ts` · `lib/payment-holds-confirm.ts` · `components/schedule/payment-holds-warning.tsx` | Reservas en pasarela frente a bloqueos |
| `lib/public-booking-retry-internal.ts` · `app/(booking)/booking/[id]/pagar/route.ts` | Reintento sin cobro duplicado |
| `lib/mp-connect/reauth-notify-internal.ts` | Aviso «Reconectá tu Mercado Pago» desde pedido o webhook |
| `components/payments/impute-charge-drawer.tsx` · `use-refund-charge.tsx` | UI de imputar y reintegrar (diferida) |

### Mes con Turnos y Carga (CF5c, decisiones 10 y 11 del 10-nov)

#### ADR-041 — El Mes trae turnos y carga por `include`, con el nombre corto armado en el server (status: ACCEPTED, CF5c, 10-nov-2026)

**Contexto.** El Mes de CF2 (D-CF2-7) mostraba solo cantidades e iniciales del profesional. Martin pidió dos modos:
**Turnos** («10:30 Martina G.» para quien ve la Semana) y **Carga** (cuánto de lo disponible está ocupado). La base del
Mes ya estaba casi en su tope (23,7 kB de 24 en el fixture MS18) y `/agenda` en 179,4/180 de first-load.

**Decisión.**
- **Una sola acción con `include`.** `getAgendaMonthSummary({ from, to, locationId, include?: "turnos" | "carga", pros?,
  noShow? })`: la base (conteos y estado del día) viaja siempre y el extra sale de la **misma** fila de Booking, en la
  misma tx, así conteos y turnos coinciden por construcción. Sin SQL crudo y sin cache en el server (cambia con cada
  turno). El loader pide el modo guardado (`agendaPrefs.monthMode`, default «Turnos»); realtime re-pide solo el modo
  activo (los mensajes del canal no traen nombres ni duraciones). La lista completa de un día (mobile, ≤60) es otra
  acción perezosa, `getAgendaMonthDayList`, con la misma puerta, sede y selección. Las dos piden `agenda.viewAll` antes
  de zod y de la tx, y llevan `tenantId` a mano en cada where.
- **Nombre en el server** (D-CF5-MES1, enmienda D-CF2-7). `monthTurnoName` arma `shortPatientName` (fuente única,
  también de Sala y Pantalla) y solo eso viaja: el apellido completo, `patientId`, `paymentStatus` e `idempotencyKey`
  no salen. Así el payload no crece con nombres que no se ven, el cliente no puede «desacortar» y la regla PHI se audita
  en un solo módulo puro (`lib/agenda-month-turnos.ts`). Se piden los pacientes **solo de los elegidos** (hasta 3 por día).
  Un invitado «Apellido, Nombre» se reordena antes de acortar (ZM-3).
- **Fórmula de Carga** (`lib/agenda-month-load.ts`, fuente única, D-CF5-MES3..6). % ocupado = minutos ocupados /
  minutos disponibles. Disponibles = `workingRanges` del día (plantilla o red de seguridad → excepción → menos bloqueos →
  sede elegida). Ocupados, por profesional: **con tope N cada X min**, cada intervalo aporta min(1, turnos que empiezan
  / N) × su parte dentro de las franjas (cuentan los que **empiezan**, alineados a la hora AR; la duración no entra);
  **sin tope**, la unión del tiempo cubierto por al menos un turno, recortada a las franjas (un servicio con cupo sin
  tope se mide por tiempo, MES4). Cuentan los que retienen cupo (atendidos y ausentes; cancelados y reservas online
  vencidas no). `busy ≤ avail` por construcción: los sobreturnos (fuera de franja, exceso del tope o `isOverbooked`) van
  aparte, a «▲». Varios profesionales = Σ ocupados / Σ disponibles. Día sin franjas o bloqueado entero: sin % (MES5). El
  tope de hoy rige todo el mes (`intervalCaps` no tiene historia, MES6). La celda viaja como `[disponibles, ocupados,
  sobreturnos?]` en minutos; el % y los quintiles los calcula la vista.
- **`?open=` sin remontar.** Mes → Día con un turno usa `router.push` con `?open=<id>`; como Next 14 arma la key de la
  página sin los search params, `/agenda` no se remonta y el efecto inicial no corre: un efecto nuevo en `agenda-client`
  abre el drawer cuando cambia el parámetro, solo si el turno está en `props.bookings` (un id ajeno no abre nada) y
  siempre lo saca de la URL.
- **Todo en el chunk lazy del Mes.** `agenda-client` no importa nada del Mes en forma estática (`[CF5-MES27]`); Δ del
  first-load de `/agenda` +0,12 kB (techo 0,15). El chunk del Mes creció 6,2 kB gz (tope 9); ratchet 9.810 / 9.850 B.

**Presupuestos medidos** (fixture MS18: 8 profesionales × 42 días; integración `cf5-agenda-month-modes` y perf
`agenda-multi`, con bytes UTF-8 del payload):

| Llamada | Sentencias | Bytes | Δ contra la base |
|---|---|---|---|
| base (sin `include`) | 9 | 23,7 kB (tope 24) | — |
| `include: "carga"` | 9 | 27,4 kB | **+0** sentencias / **+3,8 kB** (techo +6) |
| `include: "turnos"` | 10 | 26,6 kB | **+1** sentencia / **+3,0 kB** (techo +4) |
| `getAgendaMonthDayList` | 3 | ≤ 8 kB con 60 turnos | — |

Turnos: 14 ms de DB (tope 40); CPU de la carga 2,6 ms. La base queda a 912 B de su tope: nada más entra a la base. En
`/agenda?view=month` con Turnos, la tx del Mes del loader queda justo en su techo de 9 sentencias (filas 68 y 69).

**Consecuencias.** Lo nuevo del Mes va como extra de `include` o en la lista del día, nunca en la base. Un cambio en la
regla del nombre o de la carga se hace en los módulos puros y sus tests (`cf5-mes-turnos`, `cf5-mes-load`). Contraste
del mapa de calor con overrides por paleta (violet/coral) en el Mes y en Ocupación.

### Módulos nuevos de CF5b y CF5c

| Módulo | Qué es |
| --- | --- |
| `hooks/use-light-save.ts` · `components/plataforma/use-platform-save.ts` | Variantes del guardado (superficies públicas y Plataforma) |
| `components/planes/plan-save.ts` · `components/patients/profile/views/turnos-view-logic.ts` · `components/configuracion/panels/{use-tracked-confirm,users-actions-logic,catalog-save-copy}.ts` · `practitioners/practitioner-panel-logic.ts` · `components/agenda/booking-modal/create-footer.tsx` | Lógica pura o liviana del guardado por área (CF5b) |
| `lib/agenda-month-load.ts` · `lib/agenda-month-turnos.ts` | Carga y Turnos del Mes, puros (ADR-041) |
| `components/agenda/views/month-day-panel.tsx` · `month-mode-toggle.tsx` | Panel del día (mobile) y toggle «Turnos \| Carga» |

## MB2 (10/11-nov-2026): mobile completo

> En prod desde el 16-nov (push único M25…M33b).

Plan §33a (tanda 33a del plan §33 «MB2 + PP»), hallazgos en AUDIT [«Ronda MB2+PP»](AUDIT.md#ronda-mb2-pp). **Sin
migración.** Commits `58ad790`/`00ae0d5` (Ola 0) → `7fd8342` (W1) → `737d9b9` (W2) → `bb07cf6` (W3) → `572d0dd` (Z), sin
push. Contratos C-MB2-* y C-CAL (plan §4.1 y §1b); decisiones D-MB2-1..17 confirmadas en el gate del 10-nov, con
D-MB2-1 (barra) y D-MB2-13 (agenda del celular) enmendadas. ADR-043 y ADR-044 son de PP (sección «PP», abajo).

### ADR-042 — UI tier: modo tablet por dispositivo (status: ACCEPTED, MB2, 10/11-nov-2026)

**Contexto.** Las PCs de recepción tienen monitores de 1024/1366 × 768: el navegador deja 625-695 px útiles y por ancho
entran en el diseño de escritorio, con el topbar partido, la agenda en 2 a 7 h y Recepción con scroll horizontal (R-MB-01,
03). A la Secretaria le sirve más el diseño de tablet (riel, sin topbar, una fila de toolbar), pero eso no se puede
decidir por ancho, y la misma persona usa también el celular y una notebook. Hasta acá el chrome (`dashChrome`,
`sidebarCollapsed`) vivía en `localStorage['kinesoft:tweaks']` y se hidrataba después del primer pintado: quien eligió
«Barra superior» veía el sidebar y después el salto.

**Decisión.**
- **Cookie `ks_ui` por dispositivo** (`lib/ui-tier.ts`, puro; D-MB2-2), nunca en `UserPreferences`:
  `v1:tier=auto|tablet&bar=fixed|floating&hide=0|1&chrome=sidebar|topbar&rail=0|1`. Defaults (`UI_DEFAULTS`): `tier=auto`,
  `bar=floating`, `hide=1` (D-MB2-1 enmendada en el gate: flotante y oculta al scrollear), `chrome=sidebar`, `rail=1`.
  `Path=/`, `SameSite=Lax`, `Secure` en HTTPS, sin httpOnly (la escribe el cliente) y 400 días, que es el máximo de Chrome y Safari. `parseUiCookie` es
  tolerante: si es de otra versión, pasa de 200 caracteres o trae un valor fuera del enum, cae al default clave por clave
  y nunca rompe el layout. Sin cookie, el primer load migra en silencio lo que había en `kinesoft:tweaks`
  (`uiPrefsFromLegacyTweaks`); `localStorage` se sigue escribiendo para que un rollback del código encuentre lo último
  elegido. Declarada en `/privacidad` (`components/legal/privacidad-content.tsx:54`).
- **`bootScript` en `app/(app)/layout.tsx`, no en el root** (`buildBootScript`; antes `paletteScript` de VX F-d). Leer
  `cookies()` en `app/layout.tsx` haría dinámicas todas las públicas. El script inline corre antes de pintar y pone en
  `<html>` `data-palette`, `data-k-chrome`, `data-k-bnav`, `data-k-bnav-autohide` y `data-ui-tier="tablet"`; los valores
  van con `scriptJson`, que escapa `<`, `>`, `&` y U+2028/2029. Con eso desaparece el salto de chrome. El
  `UiPrefsProvider` va montado en el layout y no en el AppShell, para que agenda, Inicio y sala rendericen el chrome
  correcto en el SSR (fila 5). Al salir del workspace, `clearUiRootAttributes` limpia los atributos.
- **Plugin `scripts/postcss-ui-tier.cjs`.** Es el primer plugin, como string en `postcss.config.js`, y usa
  `postcss-selector-parser` como devDependency (D-MB2-12).
  - Cada regla de tier se escribe una sola vez en un `.module.css` con `@media (--k-tablet-down)`, `(--k-tablet)` o
    `(--k-desktop)`, y el plugin la expande así:
    - `--k-tablet-down`: `(max-width:1023px){R}` + `(min-width:1024px){:where(html[data-ui-tier="tablet"]) R}`;
    - `--k-tablet`: `(min-width:768px) and (max-width:1023px)` + la misma copia forzada;
    - `--k-desktop`: `(min-width:1024px){:where(html:not([data-ui-tier="tablet"])) R}`.
  - El teléfono sigue en `(max-width:767px)` y el plugin no lo toca.
  - **`:where()` deja la especificidad en 0:** la copia forzada compite igual que la natural, así que el tablet forzado
    se ve igual que el natural.
  - Lo que no sabe expandir rompe el build, porque una `@media (--k-…)` sin expandir el navegador la descarta en
    silencio. Entran ahí las combinaciones, los nombres desconocidos y un atributo de `<html>` (`data-palette`,
    `data-ui-tier`, …) sin `html`/`:root` delante (E7).
  - Sin ningún `--k-*`, el archivo sale idéntico byte a byte; el plugin es idempotente.
  - **El CSS en strings JS no pasa por el plugin.** Si necesita reglas de tier, va a un `.module.css`. `/sala`
    (`sala-css.ts`, `desk-*`) y `RECEPTION_CSS` todavía no se migraron: Bloque C, `mb2c sala-css-modulos`.
- **`useUiTier()` solo para comportamiento** (`components/layout/ui-prefs-context.tsx:178`, `useSyncExternalStore`;
  `phone | tablet | desktop`, donde el teléfono gana siempre). En el SSR devuelve `tablet` si la cookie lo fuerza y si
  no `desktop`. Nunca decide markup que pinta el server: eso lo resuelve el CSS. `usePrefersReducedMotion()` va en el
  mismo módulo.
- **Qué es «tablet»** (C-MB2-T): 768-1023 natural, o ≥ 1024 con el modo forzado.
  - Riel de 64 px con el logo arriba y ⌘K, campana y avatar abajo; sin topbar ni barra inferior (`--k-topbar-h: 0`).
  - `PageHeader` en una fila de ≤ 56 px. Agenda con la toolbar en una fila y «Profesionales (n)».
  - Recepción en cards (2 columnas desde 900 px). Pacientes, Caja y Plataforma › Usuarios en cards.
  - Drawers con tope `min(580px, 100vw − 64px)` y targets de 44 (D-MB2-17).
  - Se fuerza desde Apariencia → «Diseño de pantalla» (D-MB2-4), y la app lo sugiere una vez por dispositivo:
    `shouldSuggestTablet` exige puntero fino, `screen.width ≤ 1366` y viewport ≥ 1024, después de 5 s quieto
    (`ui-tier-suggest.tsx`, clave en `lib/ui-tier-suggest-constants.ts`). La sugerencia espera si hay un
    `[aria-modal]` abierto.
  - Diagnóstico (`.diag-*`) queda fuera del tier forzado (fila 4). Plataforma tiene su shell propio y no lo respeta,
    pero tiene áreas de 44 en todos los anchos (fila 38).
- **Riel con «Más» por alto** (ZF1, ZB-A1). A 1024×625 la Titular de Kinesiología tiene 10 secciones más
  Configuración, ⌘K, campana y avatar, y «Caja» y «Cobros» no entraban.
  - El HTML del server trae todas las secciones y no trae «Más»: en escritorio no cambia nada.
  - En tablet, `measureRailFit` (`components/layout/sidebar.tsx:171`) mide los altos reales antes de pintar, con
    `data-rail-measure` para volver a mostrar un instante lo cortado.
  - Lo que no entra lleva `.railCut` y pasa a «Más», que abre la misma hoja que «Más» del celular
    (`mobile-nav-drawer.tsx`, `import()` al primer toque).
  - La lista es `flex: 1` con base 0, así que esconder ítems no cambia el alto disponible y no oscila.
  - La campana del pie es otro nodo (`railBell`), sin `order:` en CSS: el orden de tabulación es el visual (ZA-M3).
  - El topbar de escritorio usa la misma regla (`topbarFit`, «Más ▾»), y por eso ya no se parte a 1024 ni a 1366
    (zb-M7).
- **Barra inferior del celular** (C-MB2-NAV):
  - Va en `html[data-k-bnav="fixed|floating"]` + `html[data-k-bnav-autohide]`, con dos ejes independientes en
    Apariencia.
  - Al ocultarse, la geometría se desliza (`lib/bottom-nav-autohide.ts`). Con reduced motion nunca se oculta.
  - `--k-bottom-nav-h` cubre toda la franja y no cambia al ocultarse: FAB y toasts se trasladan con
    `html[data-k-bnav-hidden]`.
  - `main` reserva la franja (+72 px con `.k-fab`). El FAB se esconde con un `[aria-modal]` abierto
    (`app/globals.css`, ZB-B1).
  - Un `scrollIntoView` de la app (`scrollIntoViewQuietly`) no cuenta como scroll del usuario (ZB-M1).
- **Ratchets.**
  - `tests/unit/mb2-tier-ratchets.test.ts` (ZA-B1): breakpoints crudos 1023/1024, `matchMedia(` y `@media` por ancho
    en strings JS, por archivo, que solo pueden bajar. Además, **ningún** `@media (--k-…)` en JS, porque el plugin no
    lo ve y nunca matchea.
  - `tests/unit/mb2-tap-ratchet.test.ts` pone el tope del total de targets < 44 que mide
    `tests/e2e/mb2-tap-audit.spec.ts`: hoy **329**, y solo puede bajar.

**Descartados.**
- `matchMedia` o `useUiTier` decidiendo markup: el primer render saldría de escritorio, saltaría al hidratar y daría
  mismatch.
- `@custom-media` de postcss-preset-env: solo renombra queries y no expresa «ancho **o** atributo».
- La preferencia en `UserPreferences`: sigue a la persona entre equipos, y el modo es de la PC del mostrador.
- La cookie en el root layout: haría dinámicas las públicas.
- Subir el techo de 180 kB de `/agenda` (D-MB2-13): se pagó con `next/dynamic`. Entre lo diferido están el panel del
  menú de cuenta, la guía, la variante de la barra y la hoja «Más».

**Consecuencias.**
- Toda regla nueva de tablet va en `.module.css` con `@media (--k-…)`, y cualquier cosa que dependa del modo forzado se
  prueba con la cookie (`ksUi()` de `tests/e2e/support/mb2.ts`).
- Un archivo con CSS en string que necesite tier se migra a módulo.
- Requiere `:where()` (Chrome 88) y, por el FAB y las hojas, `:has()` (Chrome ≥ 105 / Safari ≥ 15.4): hay que
  confirmar el navegador de las PCs de los consultorios (plan §7).

### ADR-045 — PWA instalable y marca del consultorio (status: ACCEPTED, MB2 10/11-nov-2026 para el staff y PP 11/12-nov para el portal)

**Contexto.** La PWA del staff existe desde MB (ADR-022), pero nadie la instala: el navegador no lo ofrece solo y en
iPhone hay que saber el camino (Safari › Compartir › «Agregar a inicio»), justo donde los avisos push solo funcionan con
la app instalada (ADR-034/039). Además, cada consultorio quiere ver su logo y no el de la plataforma (decisión 4 de
MB2+PP).

**Decisión (parte de MB2).**
- **Guía de instalación (C-MB2-INSTALL).** La API queda congelada para PP desde W2.
  - `lib/pwa-install.ts` es puro: `detectInstallPlatform` reconoce android-chrome/samsung/firefox,
    ios-safari/other, windows-chromium, mac-chromium, mac-safari, desktop-firefox, in-app y unknown. El iPad se
    detecta como Macintosh con touch.
  - El mismo módulo trae `installSteps`, `isStandalone`, `shouldAutoShow`/`autoShowVerdict`, `canonicalHostOf`,
    `read/writeInstallGuideState` (`kinesoft:install-guide`) e `INSTALL_COPY`.
  - `lib/pwa-storage.ts` tiene `safeLocalStorage` y el estado, sin la regla de apertura, para que el first load del
    shell no traiga el core (ZA-M1).
  - `components/pwa/install-guide.tsx` es un fragmento sin contenedor ni framer, Drawer, Modal, Toast o providers, así
    que el portal la puede usar. Lo vigila `tests/unit/mb2-install-guide-public.test.ts`.
  - En el workspace la envuelve `install-guide-sheet.tsx`: hoja bajo 768, Modal desde 768, diferida.
  - Los pasos van en listas numeradas, siempre con `BRAND_NAME`.
- **`beforeinstallprompt`.** `components/pwa/install-prompt.ts` lo captura (`captureInstallPrompt`) desde
  `sw-register.tsx`, que lo llama al evaluarse; también escucha `appinstalled` y deja el dispositivo como instalado. Con prompt guardado el botón dice «Instalar» y llama al diálogo nativo
  (`promptInstall`, `useCanPromptInstall`); sin prompt, la guía muestra los pasos de la plataforma. El portal con
  sesión también monta `SwRegister` (PP, abajo).
- **Cuándo se abre** (D-MB2-6). Sola, una vez por dispositivo al primer ingreso, después de 3 s quieto, y solo si se
  cumple todo esto:
  - el host es el **canónico**, es decir el de `NEXT_PUBLIC_APP_URL` (`www.consultorio-online.com`, MB-D9 retirado);
  - no es standalone, no es soporte y no hay un Drawer abierto.

  A pedido se abre desde «Instalar la app» en «Más», el menú de cuenta y Configuración › Avisos (`InstallEntry`, que
  dispara `openInstallGuide()` de `install-guide-events.ts`). El launcher es `next/dynamic` en el AppShell y un pedido
  hecho antes de que baje queda pendiente. Abierta sola, el foco va al panel de pasos y no a la X (ZB-B2).
- **Logo del consultorio en el shell (C-MB2-BRAND).**
  - `components/layout/shell-brand-mark.tsx` pinta el logo si `useTenantBrand().logoUrl` existe y si no `KineLogo`,
    en caja fija con `object-fit: contain` (sin CLS).
  - `tenant-logo.tsx` suma la variante `wordmark`: 160×32 en el topbar y 40×40 en el riel. Un logo cuadrado va a 32×32
    con el nombre en texto (E5).
  - Lo usan el sidebar y el riel, el topbar y la barra del celular. El switcher y el menú de cuenta dejan de repetir
    el logo del consultorio activo.
  - El shell del staff no lleva crédito de la plataforma (D-MB2-8). Manifest e íconos del staff sin cambios, sin
    screenshots en el manifest ni splash de iOS (D-MB2-14).
- **Parte del portal: en «PP», más abajo** (manifest por consultorio, una sola instalación, 404, errores y chunks).

**Consecuencias.**
- Fuera del host canónico la guía no se abre sola. Hoy `kinesoft.vercel.app` sigue sirviendo prod sin redirigir
  (EXTERNAL-CONFIG §2): una PWA instalada desde ahí queda atada a ese origen.
- Un logo JPG o PNG con fondo blanco se ve como un parche sobre el glass, y un logo horizontal se lee chico en el riel:
  los dos quedan en Bloque C.

### C-CAL — «Agregar a mi calendario» (MB2-BOOK; lo reusa PP)

- **`lib/calendar-links.ts`, puro y con API estable.**
  - `buildBookingIcs` arma un VEVENT RFC 5545 con `METHOD:PUBLISH`, CRLF, plegado a 75 octetos sin partir UTF-8 y
    escape de TEXT.
  - `googleCalendarUrl` arma la plantilla `calendar.google.com/calendar/render?action=TEMPLATE`.
  - También exporta `staffBookingEvent`, `icsSequenceFromVersion`, `calendarFileName` (día AR) y `preferredCalendar`
    (el de la plataforma detectada va primero).
  - Todo instante va en UTC `Z`.
- **UID estable** `<bookingId>@kinesoft`, igual al de `exportBookingsIcs` (`lib/bookings-export-internal.ts`): el turno
  bajado suelto y el de la agenda exportada son el mismo evento.
- **SEQUENCE.** No hay contador de reprogramaciones en `Booking` y MB2 no tiene migración, así que se usa
  `icsSequenceFromVersion(createdAt, updatedAt)`: los segundos entre alta y última escritura, que solo crecen.
  - El export semanal emite la misma SEQUENCE (fila 29); antes valía 0 y el calendario descartaba la versión del
    export.
  - Si PP suma el contador, **la del staff no puede volver a un número chico**: tiene que seguir siendo ≥ la derivada.
- **Staff.** Va en el drawer del turno («Agregar a mi calendario»: Google Calendar o «Apple / otro calendario»). Google
  se arma en el cliente; el `.ics` lo sirve la route `app/(app)/agenda/turno/[id]/calendario/route.ts`, con
  `text/calendar` y nunca como `blob:`, porque en iOS un blob no abre «Agregar al Calendario». Seguridad en SECURITY §29.
  - Título «<nombre corto> · <servicio>» (`shortPatientName`).
  - Descripción «<servicio> con <profesional>» + link a la agenda de ese día con `NEXT_PUBLIC_APP_URL` (ZA-B3).
  - Ubicación: sede + dirección; un turno sin sede usa la principal, como la agenda. El drawer recibe
    `locationAddresses` para que Google lleve lo mismo.
  - Un turno cancelado sale `STATUS:CANCELLED` con el mismo UID.
- **Paciente (PP).** `app/(booking)/booking/[id]/ics/route.ts`, con la sesión del paciente, la cookie de gestión o
  `?t=` de solo lectura desde el mail (token `.ics` con dominio propio, `no-referrer`, `no-store`; un token viejo da
  404). Título «Turno en <Consultorio>», sin PHI. PP **no** sumó el contador de reprogramaciones: la SEQUENCE sigue
  saliendo de `icsSequenceFromVersion` en las dos routes. Google Calendar no actualiza un evento creado por link: al
  reprogramar, el mail pide borrar el anterior (el `.ics` sí se reemplaza por UID + SEQUENCE).

### Módulos nuevos de MB2

| Módulo | Qué es |
| --- | --- |
| `scripts/postcss-ui-tier.cjs` · `postcss.config.js` | Plugin de tier (ADR-042) |
| `lib/ui-tier.ts` · `components/layout/ui-prefs-context.tsx` (`UiPrefsProvider`, `useUiPrefs`, `useUiTier`, `usePrefersReducedMotion`) | Cookie `ks_ui`, `bootScript` y tier en el cliente (ADR-042) |
| `components/layout/ui-tier-suggest.tsx` · `lib/ui-tier-suggest-constants.ts` | Sugerencia «probá el diseño tablet» |
| `lib/bottom-nav-autohide.ts` · `components/layout/bottom-nav-autohide.ts` | Barra que se oculta al scrollear (C-MB2-NAV) |
| `components/layout/sidebar.tsx` (`measureRailFit`) · `lib/nav.ts` (`navFit`) · `topbar.tsx` (`topbarFit`) | Riel con «Más» y topbar que no se parte |
| `components/layout/topbar-account-menu-panel.tsx` | Panel del menú de cuenta cargado al abrir (bundle, ZA-M1) |
| `lib/pwa-install.ts` · `lib/pwa-install-core.ts` · `lib/pwa-storage.ts` · `components/pwa/install-*` · `components/layout/install-entry.tsx` | Guía de instalación (C-MB2-INSTALL, ADR-045) |
| `components/layout/shell-brand-mark.tsx` | Logo del consultorio en el shell (C-MB2-BRAND, ADR-045) |
| `lib/calendar-links.ts` · `app/(app)/agenda/turno/[id]/calendario/route.ts` · `components/agenda/booking-drawer/calendar-actions.tsx` | «Agregar a mi calendario» (C-CAL) |
| `components/fichas/ficha-quick-logic.ts` (`fichaDrawerVariant`) | Ficha rápida en el celular (C-MB2-HC: textarea plano, `plainTextToHcDoc`, misma action) |
| `components/agenda/agenda-toolbar-sheets.tsx` · `components/agenda/booking-modal/day-chips.ts` | Hojas del celular (selector de día con días bloqueados, «⋯» con vista y leyenda) y chips de día de «Nuevo turno» |
| `components/patients/profile/breadcrumbs.tsx` · `hero.module.css` · `components/patients/scroll-fade.ts` | Perfil y Pacientes en celular y tablet |


## PP (11/12-nov-2026): portal del paciente

> En prod desde el 16-nov (push único M25…M33b).

Plan §33b (tanda 33b del plan §33 «MB2 + PP»; copia en `wip-20/plan-33-mb2-pp.md` §5), hallazgos en AUDIT
[«PP ✅»](AUDIT.md#pp-cierre). **Migraciones M27 `pp_portal_paciente` y M28 `pp_cobro_plan`.** Commits `9128c60` (W0a) →
`87ac7f6` (W0b) → `9a9b4f4` (W1) → `f3999be` (W2) → `c418ff5` (W3) → `7263315` (W4) → `1072e46` (W5) → `96ea521` (Z) +
PP-ZF4, sin push. Contratos C-PP1..6 y C-PP-M1..M5 (literales en el plan §5.2/§5.3), decisiones D-PP-1..26 y P1-P7 del
gate (§1b). Dos contextos: el **hub** `/portal` (marca de la plataforma: próximos turnos de todos los consultorios,
Consultorios, Perfil y Ajustes) y el **consultorio** `/portal/c/<slug>` (solo su logo, su nombre y su `data-palette`:
Inicio, Turnos, Tratamiento, Pagos y Perfil). Toda URL del portal sale de `lib/portal-paths.ts` (ratchet
`pp-portal-paths-ratchet`): pasar a subdominios mañana es reescribir ese módulo, la cookie de dominio y el middleware.

### ADR-043 — Identidad del paciente: código por email, Google y Facebook, reclamo y link de gestión (status: ACCEPTED, PP, 11/12-nov-2026)

**Contexto.** Hasta PP el paciente entraba con un link mágico (ES4). Martin pidió (decisión 1) un código de 6 dígitos
sin contraseña, más Google y Meta; quien saca turno en el turnero sin cuenta tiene que poder gestionarlo y, si después
crea la cuenta, quedarse con la ficha que el turnero creó, sin abrirle a nadie la ficha de otro.

**Decisión.**
- **Quién autoriza (C-PP1).** En el portal autorizan solo `requirePortalPatient(slug)` (por `(tenantId, userId)`) o,
  para un invitado, la cookie de gestión de **un** turno. Nunca el email. Una sola regla de cuenta,
  `portalAccountDenial` (`lib/portal-identity-internal.ts`): una cuenta con Membership, superadmin o deshabilitada no es
  paciente, ni para autorizar, ni para vincular, ni para reclamar, ni para recibir un código o un link mágico (fila 74:
  el link de siempre también abría la sesión de un superadmin con ficha). Todo match por email vive solo en
  `portal-auth-internal.ts` (a quién mandar el código) y `portal-link-internal.ts` (vínculo y reclamo).
- **Código por email (C-PP2), sin plantilla nueva de Supabase.** `admin.generateLink` ya trae `properties.email_otp`; el
  mail lo mandamos nosotros con la marca de la plataforma (PP0-d) y se canjea con `verifyOtp({ type: "email" })`.
  - Contadores en base (`PortalOtpChallenge`, SERVICE_ONLY, M27; nunca guarda el código): 3 pedidos por hora por
    `emailKey`, 10 por `ipKey` (HMAC `kinesoft:portal-otp:v1`), reenvío a los 60 s, advisory lock por `emailKey`, TTL de
    10 min puesto por la app. El verify hace primero el `UPDATE … attempts = attempts + 1 … RETURNING` sobre el último
    challenge **emitido** (`issued = true`, fila 51) y recién ahí llama a GoTrue; si la cuenta resulta staff, cierra
    la sesión y borra las `sb-*`.
  - Respuesta única para todo pedido (también frenado, staff o sin cuenta) y piso de ~0,9 s con jitter en el pedido y
    en el verify fallido (fila 72), para no ser oráculo de «es paciente». Único error visible: «Código incorrecto o
    vencido».
  - **De 6 a 8 dígitos (PP-ZF1, ZA-1).** Los 5 intentos y los 10 min son de la app: con la anon key (pública) cualquiera
    canjea el código directo contra GoTrue (`POST /auth/v1/verify`), y ahí solo quedan el rate limit por IP de GoTrue y
    el largo del código (6 dígitos que viven 1 h: ~1/3 por hora con 1000 IPs; con 8, ~0,4 %). La app acepta 6 a 8 en el
    verify, el form, el mail (`portalCodeEmail`) y los GoTrue falsos; un código que no mide 6 a 8 se rechaza sin gastar
    intento ni llamar a GoTrue. Supabase «Email OTP Length» = 8 y el rate limit de «token verifications» son de Martin
    (EXTERNAL-CONFIG §0.20); «Email OTP Expiration» no se baja porque la comparten las invitaciones y los links del staff.
  - **El copy no dice el número** («te llega un código»): el largo solo se conoce al emitir, y decirlo en un camino y no
    en el otro rompería la respuesta única. El form se canjea solo al pegar o autocompletar, o al llegar a 8; tipeando 6
    o 7, con «Ingresar». En la PWA instalada el código va primero (D-PP-23, por CSS).
  - Flag `PORTAL_AUTH_MODE=link|otp`, default `link` hasta que `diagnose-auth` S13-S19 den verde contra Supabase real y
    Vercel corra Node 22 (con Node 20 supabase-js tira al crear el cliente del canje: fila 143).
- **Google y Facebook** en el ingreso del portal (decisión 1; el staff sigue solo con Google, IAM-D5). Se ocultan los
  proveedores apagados en Supabase (D-VX16). Después del primer ingreso, **incorporación** (nombre, DNI, celular y
  Términos, `PatientUserProfile`) con `legal.accepted { via: "portal_onboarding" }` en la misma tx (fila 151) y
  bienvenida (PP0-f). Desde la incorporación se puede «Usar otra cuenta» (fila 158, PP-ZF4).
- **Reclamo de la ficha creada online (C-PP3)** (`claimSelfCreatedPatientCas`). Vincula solo con **todas** las
  condiciones del contrato: cuenta verificada y no staff; prueba = cookie `ks_claim` (HMAC `kinesoft:portal-claim:v1`, la
  deja el turnero **solo si creó la ficha**, vive `min(2 h, scheduledFor − ahora)`, fila 116) o el token del mail (≤ 7
  días y ≤ el turno), canjeado a cookie por `/portal/reclamar`; ficha con `selfCreatedAt`, sin `userId`, no archivada,
  sin HC, documentos ni planes (una línea `EXISTS` en `lib/patient-claim-footprint-internal.ts`, fila 96); email de la
  ficha NULL o igual al de la cuenta. Más estricto que el plan (filas 53 y 117): con prueba por cookie y una ficha con
  **otro** email, `refused` sin pedido. **ZA-2:** la cookie tampoco habilita pedir códigos para un email ajeno. Una
  ficha que matcheó por DNI nunca se reclama.
- **Pedido de vínculo (R1, `PortalLinkRequest`, M27).** Si el reclamo no alcanza (ficha por DNI, con HC, sin email), el
  consultorio recibe una campana neutra («Una cuenta del portal pidió acceso a la ficha de <nombre corto>») y «Vincular»
  en el perfil; con emails distintos o ficha sin email pide `confirmMismatch` (fila 112). Nunca se vincula sin la acción
  del consultorio. «Vincular» exige acceso `full` (fila 64).
- **Link de gestión del invitado (C-PP4).** Token `kinesoft:booking-manage:v1` `{b,p,t,s,x}` atado a `scheduledFor`
  (reprogramar mata el link viejo, R3) y con vencimiento a `scheduledFor + 24 h`.
  - El **middleware** reescribe `GET /booking/<id>/gestionar?t=` a la route del canje (`/gestionar/canje`, H-RSC-UI-1):
    valida la firma sin tocar la base, deja `ks_bm` (HttpOnly, Secure en prod, Lax, `Path=/booking/<id>`, ≤ 1 h y ≤
    la vida del link) y responde 303 a `/booking/<id>/gestionar` sin `t`, desde el mismo GET. Rewrite y no redirect
    porque el middleware (edge) no puede importar `node:crypto`: solo elige la route. La page redirige al canje de
    respaldo. Nunca escribe en un GET.
  - Alcance `where { id: b, tenantId: t, patientId: p }`: fecha, servicio, profesional, sede, estado y seña; cancelar,
    reprogramar y pagar con las reglas del portal. Nunca DNI, teléfono, email completo, cobertura, notas, plan ni otros
    turnos.
  - `Referrer-Policy: no-referrer` de la gestión (y del reclamo, `auth/confirm` y el callback de MP) vive en
    `next.config.mjs`: Next agrega los headers de una route **después** de los de la config y salían dos valores
    (filas 150, H-RSC-UI-2).

**Consecuencias.**
- El staff que también es paciente usa otro email en el portal (R8; pista en el ingreso).
- Una cookie `ks_claim` en un dispositivo compartido no da nada a otra persona: hace falta el mismo email.
- Lo que queda del lado de Supabase (canje directo de `recovery`/`magiclink` para el staff, ZA-6) se cierra en el
  Bloque C exigiendo la 2FA o la contraseña en toda sesión del staff.
- Supuestos de GoTrue nuevos en `scripts/diagnose-auth.ts`: S13-S17 (código: emisión, canje, un solo uso, invalidación,
  60 s), S16n, **S18** (el `email_otp` de un link de recovery) y **S19** (el largo configurado; WARN si es 6).

### ADR-044 — Autogestión, reintegro automático y cobro por plan (status: ACCEPTED, PP, 11/12-nov-2026)

> **Enmienda BC3 (14-nov, ADR-048, C-AUS4, decisiones 32 y 34, E13 y E14): la regla del portal tarde.** Lo que sigue
> reemplaza «Plazos del consultorio» y «Avisar que no puedo ir» de abajo para los turnos sueltos.
> - **Los plazos son los efectivos del profesional** (`effectiveBookingPolicy`: `COALESCE` con los del consultorio,
>   D-AUS-5 y D-AUS-13). Rigen en cancelar, en reprogramar, en el detalle y en el link de gestión. La nota de la home
>   del portal sigue con los del consultorio (AUS-PORT-H4, abierta).
> - **A tiempo:** cancela con reintegro (C-PP-M2, sin cambios).
> - **Tarde** = fuera del plazo efectivo ahora, o un turno reprogramado fuera de él (A1).
>   - **Sin pagado de antemano ni multa aplicable → `whatsapp`.** No hay botón y no se escribe nada. Se muestra el mensaje
>     armado («Hola, necesito cancelar mi turno del …»), sin servicio ni profesional, con «Copiar mensaje», WhatsApp con el
>     mensaje y el teléfono, y un solo WhatsApp en la página (`showClinicContact`).
>   - **Con lo pagado o con multa → `forfeit`, «Cancelar igual».** El server arma la pérdida (`{ forfeitCents, feeCents,
>     feeOwedCents }`): «Perdés la seña de $X» / «se te cobra un cargo de $Y», y «En total, $Z» si son las dos. El cliente
>     la reenvía como `expected`; si cambió, responde `stale`. Al confirmar, en una tx:
>     - el turno pasa a CANCELLED con `cancelSource` PATIENT_PORTAL o PATIENT_LINK, sin reintegro;
>     - los links del turno se anulan;
>     - el cargo LATE_CANCEL se crea **solo** (origen PATIENT_*, `createFeeInTx`), con su link si corresponde. La
>       preferencia y el mail con la pérdida van después del commit.
>     Un error de la base al crear el cargo revierte la cancelación (AUS-PORT-H9). Después, la isla dice «Te quedó un
>     cargo de $X: lo podés pagar en Pagos» o, para el invitado, «el consultorio te dice cómo pagarlo» (ZB-4/ZB-22). Al
>     recargar, esa línea se pierde (ZG-2).
>   - **Con un bloqueo de plata** (todos los de C-PP-M2 menos `mp-off` y `account-inactive`: AUTHORIZED, reintegro en curso
>     o parcial, copago cobrado a mano, OS liquidada, `Payment` legado) → `contact` (AUS-PORT-H2).
>   - La multa del portal se cotiza con `late: "check"` (E13): si el paciente avisó a tiempo para ESE horario, no hay
>     tardía, salvo A1 (AUS-PORT-H1).
> - **«Avisar que no puedo ir» (C-PP-M4) queda solo para los turnos de plan** (E14). `notify` conserva en el tipo
>   `out-of-window` y `rescheduled-late`, que el server ya no produce (AUS-PORT-H7, limpieza pendiente).
> - Portal › Pagos suma la sección «Cargos», con «Pagar» si el server lo ofrece, y «Te falta pagar» incluye los cargos.
>   La home del portal todavía no los muestra (ZB-13: +1 sentencia, decide Martin).

**Contexto.** Decisiones 2, 7 y 8 de MB2+PP: el paciente cancela dentro del plazo con reintegro automático de la seña,
fuera de plazo «Avisar que no puedo ir», reprograma (también turnos de plan) y paga desde el portal por turno y por plan.
Todo sin `OnlineChargeOrigin` nuevo (ADD VALUE fuera de tx y rollback inseguro) y sin pasar por `applyBookingUpdateInTx`,
que exige un Actor del staff.

**Decisión.**
- **Plazos del consultorio** (`Tenant.portalCancelMinMinutes` / `portalRescheduleMinMinutes`, M27; NULL = apagado,
  default al deploy, R10). El server decide la variante con `cancelMode = refund | cancel | notify | contact` (R4); con
  el plazo apagado, «Escribile al consultorio» con WhatsApp y teléfono (D-PP-4, D-PP-22). «Llegó» (`arrivedAt`,
  `calledAt` o `attendingAt`) corta la autogestión (fila 83).
- **Cancelar con reintegro (C-PP-M2,** `lib/portal-booking-cancel-internal.ts`). Turnos sueltos CONFIRMED dentro del
  plazo; fail-closed sin escribir ante cobro a mano, OS pagada, `Payment` legado, cobro AUTHORIZED, reintegro parcial
  ya hecho o MP apagado. En la tx: `Booking FOR UPDATE` → `beginChargeRefundInTx({ via: "portal" })` por cobro PAID →
  cancelar → anular links vivos. Reintegro **total por cobro** con la misma key que el staff (`kinesoft-refund-<chargeId>`:
  nunca dos). Lo imputado **a** este turno se reintegra (decisión 37); lo imputado **desde** él, no.
  - Si reprogramó estando fuera del plazo de cancelar, ese turno pierde el reintegro automático (fila 50).
  - Cron `retryPendingPatientRefunds` (pedido > 15 min o fallido reintentable, 7 días): cierra sin POST si la seña se
    imputó a otro turno después del pedido (`superseded`, fila 110) y lee en dos pasadas para que 50 trabados de una
    cuenta desconectada no tapen a las otras (ZA-4). Agotado → «Reintegro sin hacer» al dueño de la cuenta.
- **Avisar que no puedo ir (C-PP-M4)**, fuera de plazo y en turnos de plan: como la respuesta de WhatsApp
  (`patientCancelRequestedAt`), sin cancelar ni reintegrar.
- **Reprogramar (C-PP-M3,** `lib/portal-booking-reschedule-internal.ts`). Misma fila: cambian solo `scheduledFor`, sede
  y sala (y `Session.scheduledFor` en la misma tx si es de plan, por `lib/plan-session-sync-internal.ts`, la misma regla
  que el staff). Grilla pública fresca con la duración del turno, máx. 2 por turno (audit `booking.portal.reschedule`),
  locks cupo + día + hora → sedes → `Booking FOR UPDATE`. La seña viaja con el turno; los links vivos siguen valiendo.
  El staff que mueve un turno limpia las marcas de recordatorio (H-RSC-2).
- **Pago de un turno (C-PP-M1,** `lib/portal-payments-internal.ts`). `OnlineCharge` LINK con `idempotencyKey =
  portal:<bookingId>:<DEPOSIT|REST>:<uuid de la hoja>` y `createdByUserId` = la cuenta (`"portal-guest"` para el invitado,
  fila 59). Montos solo en el server (`resolveLinkCopagoInTx`). Un link del portal con otro monto o vencido se anula y
  se crea otro (fila 38); los anulados `portal:` y los del plan cuentan como duplicado si igual se pagan (filas 52, 57).
  Con el consultorio suspendido no se ofrece (fila 115).
- **Pago del plan (C-PP-M5, M28;** diseño literal `wip-20/pp-design-planpay.md`, enmiendas P1-P7).
  - Modo por consultorio `BookingPaymentPolicy.planPaymentMode` (`PER_BOOKING` | `TOTAL` | `BOTH`, default
    `PER_BOOKING`) y override por plan `TreatmentProgram.paymentMode`. El modo solo decide los botones del portal; el
    staff siempre puede generar el link del plan (P6). **Enmienda CF6b (C-PSM7):** con cualquier modo, un turno de plan
    ya no ofrece seña por turno (DEPOSIT), solo el resto o el turno entero; la seña es la del plan (ADR-052).
  - Cobro = `OnlineCharge` LINK kind `FREE` con `programId`, sin turno; un link vivo por plan (índice parcial). Monto
    del server = lo que falta contra lo pactado, con plan ACTIVE o COMPLETED con deuda (P2), también por sesión (P4),
    tope de $ 1.000.000 por cobro (fila 37). «Pactado / Pagado / Falta pagar» para el paciente (P3).
  - **Asignaciones** (`OnlineChargeAllocation`): al acreditarse, en la misma tx del webhook, el pago se asigna en orden
    de fecha a los turnos vivos impagos **del plan**, de cualquier profesional (P5, reemplaza E-3), hasta su cuota; lo
    que sobra es **crédito del plan**, derivado (pagado − asignado − reintegrado, sin filas, E-2), que se consume al crear
    o cobrar un turno del plan (`commitPlanRowsInTx`). El guard de la base toma turno → cobro y valida los dos topes;
    `onlineDepositCents` suma asignaciones con una sola fórmula (`booking_online_deposit_total`). El crédito solo va a
    turnos del mismo plan (revisor M-2, fila 18). **Enmienda CF6b (M38, ADR-052):** la asignación tiene una segunda fuente,
    la seña del plan cobrada a mano (`depositId`, «exactamente una»), y el webhook de un pago del plan salda la seña
    PENDING; ver «Enmiendas de CF6b».
  - Reintegro: solo el dueño de la cuenta (CF5), total del crédito sin usar; bloqueado con sesiones ya realizadas
    (`plan-consumed`, filas 102 y 107, también antes de la 2FA). Un reintegro parcial de MP deja el pago fuera del
    crédito (fail-closed, fila 114). Parcial desde la app → **M29** (P1).
  - **P7:** cancelar un plan cancela sus turnos futuros, también los pagados; lo asignado vuelve al crédito y la plata
    propia de un turno (seña, cobro a mano) queda en el turno cancelado como «Plata a resolver» (fila 119). Anula los
    links vivos de esos turnos (fila 133). Desmarcar el cobro a mano de un turno muerto libera su asignación (fila 138).
- **Plata del plan en Caja, Ingresos y Reparto (enmienda de ADR-033, H-PPB-6).** El pago del plan entra **una vez**, a
  `approvedAt`, en la fila de la cuenta que lo recibió (fila «Consultorio» si es la cuenta del consultorio, P5-a). Las
  asignaciones no son plata nueva: no forman grupo de caja y solo restan del cobro a mano (`manualCollectedNetCentsSql`,
  helper compartido con Ingresos). En el Reparto, la fuente `plan` se atribuye por asignación **realizada** al
  profesional que atendió, en `GREATEST(asignación, turno)`, con la regla de quien atendió sobre `appliesOnline` (filas
  13, 15, 121); «A transferir a <B>» / «A recibir de <A>» solo entre profesionales; «Pagos de planes por realizar» es un
  stock al cierre, no un flujo (fila 120). ZA lo verificó consumidor por consumidor.

**Consecuencias.**
- La cancelación del portal reintegra en el momento, por eso el subárbol del consumidor de MP (`consume.ts`) pasa una
  regla fina de `portal-documents-guard` (filas 104/118, decide Martin).
- Rollback de código con asignaciones hechas no es inocuo (Caja duplicada, crédito invisible): RUNBOOK «M28 en prod» pide
  exportar `OnlineChargeAllocation` antes de revertir.

### ADR-045 (parte de PP) — Portal instalable con la marca del consultorio

- **Manifests.** `/portal/c/<slug>/manifest.webmanifest` (nombre y paleta del consultorio, íconos generados del logo o
  de las iniciales con `next/og` en `c/[slug]/icons/[name]`, solo consultorios activos) y `/portal/manifest.webmanifest`
  (hub), enlazados por `metadata.manifest` de los layouts. El layout raíz del portal pone `hubManifest()` por defecto: sin
  eso, las pantallas sueltas heredaban el manifest del staff (`start_url: /dashboard`). `id` = `/portal/c/<slug>/` y
  `/portal/`, pero el **`scope` va sin barra final**: Next redirige `/x/` → `/x`, y con barra el `start_url` caía fuera y
  el navegador tomaba el directorio. Exclusión en el matcher del middleware. `app/manifest.ts` no se toca.
- **Una sola instalación (D-PP-16, `portalInstallTarget`).** Con un consultorio vinculado se ofrece el del consultorio
  (también desde el hub); con dos o más, el del hub. Verificado con `Page.getInstallabilityErrors` (`[PP-E2E-A4]`). La
  guía de instalación recibe `appName` en el portal (H-PWA-7). `SwRegister` se monta en el portal con sesión (enmienda
  de MB-D5): el SW es el mismo `/sw.js`, que lleva los avisos del paciente.
- **Push al paciente (enmienda de ADR-039).** Recordatorio de 24 h (cron diario), turno movido o cancelado por el
  consultorio, documento compartido y pago acreditado, más el aviso opcional del mismo día a la hora que fija el
  consultorio (`Tenant.patientDayReminderHour`, 6..11 AR). Canal: push si está suscripto, si no mail (si el cambio ya
  salió por WhatsApp, no va el mail, fila 142). Payload: consultorio + fecha y hora; ícono = el de la PWA del
  consultorio. Idempotencia con `Booking.patientReminder24hSentAt` / `patientDayReminderSentAt`. El aviso del mismo día
  lo dispara GitHub Actions cada hora (`.github/workflows/cron-hourly.yml`, `"7 9-15 * * *"` UTC → `/api/cron/hourly`
  con `CRON_SECRET`, D-PP-26), con `≤` para que una corrida atrasada no lo pierda (fila 134).
- **Rutas del consultorio.** `clinicPathParts(pathname)` lee slug y sección de `x-pathname` (que el middleware arma con
  `pathname + search`), para que layout y page manden al mismo destino sin sesión (`portalReturnSection`, allow-list).
  `clinicPathWithSlug(pathname, slug)` responde a un slug viejo con 308 a la misma sub-ruta y query con el slug vigente
  (W4R-1), saneado con `safePortalNext`. `clinicPaymentStart(slug)` / `clinicPaymentReceipt(slug, chargeId)` son los
  únicos armadores del pago y del comprobante.
- **404 y errores.** `app/(portal)/portal/not-found.tsx` (marca de la plataforma: 404 del layout del consultorio y del
  hub) y `c/[slug]/not-found.tsx` (dentro del marco del consultorio, «Volver al inicio» de ese consultorio).
  Catch-alls `portal/[...rest]` y `c/[slug]/[...rest]` → `notFound()` (ZB-4), así una URL desconocida no cae en el 404
  del staff. El `notFound()` de una **page** del consultorio responde 200 + `noindex` porque `c/[slug]/loading.tsx` ya
  empezó a transmitir (fila 153); el del layout, 404. `c/[slug]/error.tsx` con `clinic-error-state.tsx` mantiene marco,
  paleta y barra ante un error de server (ZB-3).
- **Chunks: `SHELL_NESTED_LAYOUTS`** (`next.config.mjs`, PP-PERF). El layout `(portal)/portal` es solo server y el
  marco con JS lo ponen `(hub)` y `c/[slug]`: sin un cacheGroup propio, next/link, la barra, el header y la hoja viajaban
  dos veces (12-15 kB gz por ruta). Los dos son shells anidados (prioridad debajo del padre). Un layout nuevo con JS
  debajo de un shell cuyo layout es solo server se suma a esa lista (`[PP-W5-PERF]` lo exige). Portal ≤ 114,7 kB.
- **Primitivas propias solo CSS** en `components/portal/ui/*` (barra sticky, hoja con `<dialog>` nativo, filas con
  `labelFirst`, skeletons), sin framer; todo ≤ 240 ms y en 0 con reduced motion. Pagar y cancelar son forms POST.

### F2 — «Lo paga la obra social» sin migración (12-nov-2026; nota, no ADR)

- «Pasar a la obra social» = **override 0 del nivel 1** de la escalera del copago (`Booking.copagoCents = 0`) en un
  turno suelto UNPAID con OS del catálogo y arancel; `paymentStatus` sigue UNPAID sin medio. `lib/copago.ts` no se toca:
  es el mismo estado que un paciente cuya OS tiene copago 0, así que «Por cobrar», Caja, Ingresos, Reparto y el portal
  lo leen sin cambios. «Cobrar al paciente $ X» escribe `copagoCents = X`; el monto sugerido es el `fromCents` del último
  audit o la escalera sin el override.
- Action `setBookingCopagoPayer` (`lib/booking-insurer-defer.ts`): `getActor` → zod → `Booking FOR UPDATE` con
  `tenantId` → CAS por `updatedAt` → gate de cobrar (`canSetCopagoPayer`). La **idempotencia va por el payload del
  audit** (`idempotencyKey` en `booking.copago_to_insurer` / `_to_patient`), buscado después del lock. Se rechaza con
  plan, seña, link o pago de MP, cobrado o cancelado.
- La versión completa, **4B**, entró con **BC3 dentro de M33** (ADR-048, C-4B): marca `copagoInsurerAt/ById/Cents`,
  lo que pagó la OS (`insurerPaidCents`), la diferencia tildada y «Pendiente de la OS» con el copago que tomó la OS. Los
  bordes de 3A están en AUDIT [«Ronda F2»](AUDIT.md#ronda-f2) (F2R-1/F2R-2).

### Módulos nuevos de PP y F2

| Módulo | Qué es |
| --- | --- |
| `lib/portal-paths.ts` · `lib/portal-nav.ts` | Toda URL del portal (`clinicPathParts`, `clinicPathWithSlug`, `clinicPaymentStart/Receipt`, manifests) |
| `lib/portal-identity-internal.ts` · `lib/portal-auth{,-internal}.ts` · `lib/identity/otp-port.ts` | Identidad, código y `portalAccountDenial` (ADR-043) |
| `lib/portal-link-internal.ts` · `lib/portal-claim{,-token}.ts` · `lib/patient-claim-footprint-internal.ts` | Vínculo, reclamo y pedido de vínculo (C-PP3, R1) |
| `lib/booking-manage-token.ts` · `app/(booking)/booking/[id]/{gestionar,reprogramar,ics}` | Gestión del invitado (C-PP4) |
| `lib/portal-self-service-{logic,types,copy}.ts` · `lib/portal-booking-{cancel,reschedule}-internal.ts` · `lib/portal-booking-manage.ts` | Autogestión (ADR-044) |
| `lib/portal-payments-{logic,internal}.ts` · `lib/plan-payment-logic.ts` · `lib/plan-payments-internal.ts` · `lib/caja-collected-sql.ts` | Pago de turno y de plan, asignación y plata del plan en Caja (ADR-044) |
| `lib/patient-user-profile{,-internal}.ts` · `lib/patient-exercise-shares{,-internal}.ts` | Cuenta del paciente y ejercicios compartidos |
| `lib/portal-pwa{,-internal}.ts` · `lib/portal-push.ts` · `lib/patient-push-events-internal.ts` · `app/api/cron/hourly/route.ts` | PWA y avisos del paciente (ADR-045, ADR-039) |
| `components/portal/ui/*` · `components/portal/{hub,clinic,auth,profile,payments}/*` | Primitivas y pantallas del portal |
| `lib/booking-insurer-defer{,-logic,-types}.ts` · `components/agenda/booking-drawer/{collect-form,copago-payer}.ts*` | F2 |

## BC1 (12/13-nov-2026): Importar pacientes y Reportes base

> En prod desde el 16-nov (push único M25…M33b).

Bloque C, tanda BC1 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §34.4; resumen y numeración vigente
en el §34 del plan maestro). Rama `dev-bloque-c`: `20938e4` (W0, **M30** `bc_import_pacientes`) → `9b7125a` (W1) →
`38e7ff6` (W2) → `05bd2d7` (W3) → `13ab07b` (W4 + Z: E2E, fixers, gate y docs), **sin push**. Diseños con
SQL y contratos literales: `wip-20/bc-design-imp.md` (C-IMP1..9) y `wip-20/bc-design-rep.md` (C-REP1..7). Hallazgos y
defaults a confirmar en AUDIT [«Ronda BC1»](AUDIT.md#ronda-bc1). Numeración del Bloque C: ADR-046 HC por registro (BC2),
**ADR-047 Importar**, ADR-048 Ausencias (BC3), **ADR-049 Reportes**, ADR-050 Archivados (BC4), ADR-051 F1 ejercicios.

### ADR-047 — Importar pacientes (status: ACCEPTED, BC1, 12/13-nov-2026)

**Contexto.** El cliente vivo viene de drapp con ~6.200 filas: DNI repetidos con distinto formato, familias que
comparten celular o email, ~900 sin DNI, ~200 coberturas como texto. Martin decidió (§34.2, 1-6, 22-25, 27-28, 30): **un
paciente por consultorio y por DNI**, contactos repetidos permitidos, «Falta DNI» con filtro, «Consultorio común» o un
profesional al importar, completar vacíos sin pisar, deshacer 7 días, drapp + cualquier planilla. Prod está viva: nada de
esto puede pisar una ficha cargada ni borrar en forma definitiva.

**Decisión.**
- **Modelo (M30, C-IMP1).** `PatientImportBatch` (el lote: DRAFT → COMMITTING → COMMITTED → UNDOING → UNDONE, o
  DISCARDED; mapeo, mapa de obras sociales, asignación, `version`, `undoUntil`, `purgeAfter`) con **un lote abierto por
  consultorio** (único parcial `_open_key` sobre DRAFT/COMMITTING/UNDOING) y `PatientImportRow` (staging por fila o unidad
  unificada, PHI en reposo bajo RLS ENABLE + FORCE). `Patient` suma `sex`, `otherPhones`/`otherEmails` (≤ 5),
  `importBatchId`, `externalSource`/`externalId`, `autoAssignOnFirstBooking` y `archivedReason` (`import_undo`).
- **Un paciente por DNI normalizado.** `patient_dni_norm()` (IMMUTABLE, sin `SET` para que sea inlinable) y el único de
  expresión parcial `(tenantId, patient_dni_norm(documentId)) WHERE archivedAt IS NULL`: «30.123.456» y «30123456»
  chocan; un archivado libera. Toda búsqueda por DNI usa esa función; el P2002 de cualquiera de los dos únicos de DNI dice
  «Ya existe un paciente con ese DNI en este consultorio.» (enmienda de BC4: sin «puede estar en Archivados», los
  archivados ya no chocan). El único crudo pasó a parcial de vivos en M35 (`Patient_tenantId_documentId_live_key`, D-IMP-5
  cerrado por BC4, ADR-050). El alta manual, la edición y el turnero guardan el DNI
  normalizado; editar una ficha con el mismo DNI en otro formato no lo reescribe (REV-W2-1).
- **Contacto no único (C-IMP8, decisión 3).** DROP de `Patient_tenantId_email_key` y `_phone_key` (excepción aprobada a
  «todo aditivo», de una vía en cuanto dos fichas compartan contacto); quedan índices comunes. El turnero guarda el
  contacto repetido, el prefill y el auto-vínculo del portal tratan «más de una ficha» como ambiguo (PD-15 intacto) y
  `otherEmails` no entra en ningún match de identidad. El email único global sigue siendo el de la cuenta.
- **Pipeline puro + staging.** Subida por server action (4 MB, 10.000 filas, 40 columnas, 500 caracteres por celda que
  se cortan con aviso; UTF-8 con fallback windows-1252 propio; XLSX con ExcelJS dinámico en el server y tope de
  descompresión `zip-guard` > 64 MB o > 500 entradas → rechazo antes del `load`, ZA-5). Mapeo con preset drapp ES/EN
  autodetectado + manual (con ejemplos por columna); normalización (`normalize.ts`), clasificación contra el archivo y
  una foto de la base **con archivados** (`classify.ts`: NEW / MERGED / FILL / SAME / REACTIVATE / CONFLICT / ERROR; «en
  la duda, conflicto»); vista previa paginada con decisiones versionadas; un conflicto sin decidir bloquea confirmar.
- **Confirmar por tramos (C-IMP5).** El cliente llama `commitPatientImportChunk` en loop; cada tramo (250 filas u 8 s) es
  una tx con el orden de locks **advisory `kinesoft:pimport:<tenant>` → lote → `Patient` por id**, nunca locks de agenda.
  Reanudable e idempotente; si alguien cargó ese DNI en el medio, la unidad queda NEEDS_REVIEW. Completar vacíos =
  `UPDATE … WHERE campo IS NULL` y la «Particular» se reemplaza solo si está vacía (vista previa y tramo con el mismo
  criterio, IMP-COMMIT-2). Nunca escribe HC, notas, diagnóstico ni la asignación de existentes; sin campana ni push.
- **Deshacer archiva (C-IMP6).** 7 días, tramos de 500 con el mismo lock. Solo los **creados** por el lote que nadie tocó
  pasan a `archivedAt` + `archivedReason='import_undo'` («Import deshecho», restaurable); los tocados (turnos, HC,
  archivos, documentos, cobros, planes, EVA, compartidos, pedidos, WhatsApp, emergencia, ejercicios, cuenta del portal,
  casos de diagnóstico, pedidos de vínculo, editados o con cobertura cambiada) se mantienen y se listan con su motivo.
  Los «completar vacíos» no se revierten. Reimportar **reactiva** por `externalId` (único que incluye archivados). Los
  EXISTS de «tocado» filtran por `tenantId` (ZA-3). Con otro lote abierto el deshacer responde «Tenés otra importación
  abierta…» en vez de chocar con el único (ZA-1).
- **Auto-asignación por trigger (C-IMP7).** `Booking_import_autoassign` (AFTER INSERT OR UPDATE OF `patientId`) asigna
  al profesional del primer turno solo a los importados comunes con la marca, la apaga y audita
  `patient.import.autoAssign`; cubre todo camino de alta sin tocar `lib/bookings.ts`. `Patient_import_guard` apaga la
  marca ante cualquier reasignación (también a «Consultorio común» desde la ficha, ZA-6) y restaurar limpia el motivo.
  Los comunes a propósito (CF2) no se tocan. «Asignar a…» en lote: ≤ 200, `tenant.sensitive`, `patient.reassign`.
- **Turno sobre un «Import deshecho».** `validateBookingRefsInTx` y la tx que inserta de `createBooking` /
  `createBookingsBatch` releen `archivedReason` `FOR KEY SHARE` en la misma sentencia de las claves de agenda (0
  sentencias nuevas; sin `FOR` en tx de solo lectura, que Postgres rechaza con 25006) y rechazan con «Restauralo para
  darle un turno». La edición que cambia el paciente también (ZA-2 b).
- **Quién (C-IMP2, enmienda INT-W3, revertible).** Importar, ver la vista previa, confirmar, deshacer y bajar el reporte
  piden `canImportPatients` (`lib/patient-import/access.ts`) = `tenant.sensitive` **y** `account.export` (Titular o
  co-titular, decisión 24), y no soporte. Motivo: desde T3 `tenant.sensitive` llega también al Administrador/a y al
  Profesional con «Configuración»; importar miles de fichas es el espejo de exportarlas. «Asignar a…» sigue con
  `tenant.sensitive`.
- **Reporte y purga.** CSV sin nombre, DNI ni contacto (id externo solo si no parece DNI/teléfono/email), con fórmulas
  neutralizadas, `auditSecurityEvent('patientImport.report')`, 410 después de la purga. Purga diaria en el cron
  (`patient_import_purge`): borradores a las 48 h, confirmados al vencer `undoUntil`; pone en NULL `source`, `data`,
  `fileName`, `externalId` del staging y el encabezado guardado del mapeo (ZA-4). Nunca toca lotes COMMITTING/UNDOING.
- **Paciente nuevo para Reportes (C-IMP9).** `createdAt` en el mes AR **y** `importBatchId IS NULL` **y**
  `externalSource IS NULL`; reactivar conserva el `createdAt`.

**Consecuencias.**
- M30 toma ACCESS EXCLUSIVE sobre `Patient` mientras corre: se aplica en horario sin uso y con `pre.M30.dniDuplicates`
  en 0 ([RUNBOOK «M30 en prod»](MIGRACIONES-RUNBOOK.md)). Volver a los únicos de contacto exige decidir antes qué ficha se
  queda con cada contacto.
- Queda una ventana de ms entre la lectura y el INSERT en el turnero (`resolvePublicPatient`) y en Planes: un turno puede
  caer sobre un «Import deshecho». La cierra el trigger `Booking_reject_import_undone` + el índice
  `("batchId","resultPatientId")` en **una migración aditiva nueva, a decidir por Martin antes del push** (AUDIT «Ronda
  BC1», ZA-2/REP-PERF-1). Sin el índice el deshacer ya va de las filas APPLIED del lote a la ficha por PK (< 0,5 s por
  tramo con 6.000 filas).
- El auto-asignado mueve `Patient.updatedAt`; por eso «se editó» no se suma cuando el paciente ya tiene turno (ZB-6).
- Defaults revertibles a confirmar: IMP-UP-1 (quién importa), IMP-UNDO-2 (casos de diagnóstico y pedidos de vínculo
  cuentan como «tocado»), IMP-COMMIT-2 (la Particular solo se reemplaza vacía).

### ADR-049 — Reportes base (status: ACCEPTED, BC1, 12/13-nov-2026)

**Contexto.** Decisiones 11-14 de Martin: 4 bloques (Ingresos y caja · Turnos y ausentismo · Pacientes · Por cobrar y obras
sociales), plata por rol, Excel armado en el server con ExcelJS y `reportes` en todas las verticales y planes. Sin
migración.

**Decisión.**
- **Alcance (C-REP1).** `reportScopeFor` puro (`lib/reports/report-scope.ts`), **nunca** `dashboardScopeToken`. Plata =
  `revenueScopeFor` (Titular, co-titular, Admin y Facturación ven todo con desglose; el Profesional, «Tus números»; la
  Secretaria y soporte, sin plata). Operación = `canSeeTeamOccupancy` con `?pro` validado contra el equipo. Listas de
  pacientes: el equipo todas, el Profesional las de sus turnos, soporte ninguna (y sin Excel).
- **Paridad con Caja (C-REP2).** El bloque (a) reusa `collectedGroupsInTx` / `collectedLedgerInTx` +
  `settleRevenueShares` / `methodBreakdown` / `projectCajaForScope` tal cual: Σ(a) = Caja = Ingresos, por consultorio y por
  profesional, también con pagos de plan y asignaciones de PP. «Señas online» = efecto efectivo DEPOSIT (`effectiveKindSql`,
  D-REP-Q1-1). La plata de un paciente archivado **no cuenta** (decisión 5 de Martin, 13-nov; **enmienda de C-REP2**:
  Σ(a) = `collectedGroupsInTx` / `revenueAmountsInTx` **restringidos a pacientes no archivados**; los cobros sin paciente
  siguen contando). Vive en `lib/reports/money-ledger-internal.ts`: una copia de la sentencia de Caja con el predicado
  `reportActivePatientSql` (`NOT EXISTS` por la PK de `Patient`) en las 6 ramas que tocan un paciente (Payment, OnlineCharge,
  cobro a mano, arancel de OS, asignaciones del plan, «por realizar») y en la de señas; guard de deriva `[DEC-REP-G1]`
  (estático) + `[DEC-REP1]` (con datos: sin archivados, copia = Caja). Es el estado de HOY: archivar saca su plata de todos
  los períodos y restaurar la devuelve. El bloque (a) y su hoja del Excel lo avisan («No incluye lo cobrado a pacientes
  archivados (Caja sí lo cuenta).»). `/caja` y el Inicio **siguen contándola** (DEC-REP-1, al cierre del Bloque C).
- **Sin HC (C-REP3).** `lib/reports/**` no lee `Booking.title/description/notes`, `ClinicalNote`, `Diagnosis`,
  `Condition` ni títulos de plan (guard estático `[REP-C1]`). Nombres con `lib/patient-short-name.ts`; el teléfono, solo en
  «para reactivar». Así BC2 no toca estos archivos.
- **Archivados (C-REP4).** `Patient.archivedAt IS NULL` en turnos, pacientes y listas; cada turno pasa por
  `reportBookingBaseSql`, el punto por el que Archivados alcanza a Reportes: desde BC4 (punto 3) los turnos archivados
  salen por `notLapsedPublicHoldSql` (D-ARC-23, ADR-050). Desde DEC (13-nov) también la plata: (a) y (d) los excluyen.
- **Una tx por bloque.** `runReportBlockTx` (`lib/reports/report-tx-internal.ts`): `SET LOCAL statement_timeout = '5s'`,
  tope de tx 15 s, 57014/P2028 → «tardó demasiado» con «Reintentar» en ese bloque solo; log `reports.block_failed` sin
  PHI. La página arranca los 4 loaders en paralelo y cada `<Suspense>` espera el suyo; sin `unstable_cache` (hay PHI).
  Presupuesto (C-REP7): ≤ 5 tx en frío y ≤ 4 sentencias propias por bloque (el (b) suma el motor de disponibilidad tal
  cual, REP-Q2-2).
- **Excel en el server (C-REP5, enmienda INT-W3, revertible).** `app/api/reportes/export/route.ts` (nodejs,
  `force-dynamic`, sesión ociosa, soporte 403, 5/min) con los mismos loaders; ExcelJS solo en
  `lib/reports/xlsx-internal.ts` (server-only, externo en `next.config.mjs`): una hoja por bloque, montos en centavos/100
  con `"$" #,##0.00`, fechas reales desde la clave de día AR, texto neutralizado contra fórmulas. Audit con
  **`auditSecurityEvent('report.export', …)`** (no `auditInTx`: en un consultorio en solo lectura la tx read-only
  rebotaba el INSERT con 25006 y el Excel daba 503; mismo molde que el CSV de pacientes) antes del primer byte, 503 si
  falla. Un bloque roto sale como hoja con el aviso, no tumba el Excel (D-REP-R1). `exceljs` no llega al navegador
  (guard `[REP-X-G]`; verificado en `.next/static` y en el `.nft.json` de la ruta).
- **Módulo (C-REP6).** `reportes` va en la lista `ALL_PLANS` de `lib/tenant-modules.ts` (no en `CORE`: el núcleo no se
  puede revocar y C-REP6 pide «revocable por Plataforma»). Vuelve al nav al final, antes de Configuración, sin sacarle el
  lugar a Caja en la barra inferior.
- **Bundle.** Server-rendered; la única isla cliente es el `<form>` de filtros. `/reportes` mide 140,4 kB gz; la meta de C-REP7
  es **≤ 141 kB** (decisión 4 de Martin, 13-nov, REP-PERF-3: los 0,4 kB sobre 140 son el mapa de clases del CSS module de
  la página y recortarlo a ciegas no vale el riesgo). Documental: `scripts/bundle-baseline.json` guarda la medición (140,4)
  y el script bloquea por grupo `workspace` ≤ 180 + crecimiento > 10 %; no hay grupo propio de una sola ruta.
  BC4 la dejó en 141,0. El gate de CZ midió **141,1**: CZ no toca Reportes (su chunk pesa 1,9 kB) y el +0,1 es del
  runtime compartido, que sube todas las rutas. **Aceptado** por Martin el 15-nov (ZG-1 de CZ): la meta se lee sobre la
  base compartida de BC4.

**Consecuencias.** Las cancelaciones tardías y los cargos entraron con BC3 (Reportes+, enmienda de C-REP2 y C-REP7 en
ADR-048); la seña del plan cobrada a mano, con CF6b (fragmento `manualPlanDepositCollectedItemsSql`, ver «Enmiendas de
CF6b»). Un turno archivado no cuenta en los
reportes (D-REP-3 enmendado por BC4, D-ARC-23). La Secretaria baja el Excel sin la hoja de plata y con «Por cobrar» en conteos (D-REP-K3).

### Módulos nuevos de BC1

| Módulo | Qué es |
| --- | --- |
| `lib/patient-import/{normalize,columns,read-csv,classify,insurers,report,undo-logic,copy,badges,zip-guard,access,types}.ts` | Piezas puras del import (normalizar, mapear, clasificar, reporte, deshacer, copy, gate) |
| `lib/patient-import.ts` · `lib/patient-import-stage-internal.ts` · `lib/patient-import/{xlsx-read,payer-match}-internal.ts` | Subida, mapeo, vista previa y decisiones |
| `lib/patient-import-commit{,-internal,-types}.ts` · `lib/patient-import-undo{,-internal}.ts` · `lib/patient-import-purge-internal.ts` | Confirmar por tramos, deshacer y purga |
| `app/(app)/pacientes/importar/**` · `app/api/pacientes/importar/[batchId]/reporte` · `components/patients/import/{setup,review,commit}/*` | Pantallas del import y reporte CSV |
| `lib/patients-bulk-assign.ts` · `lib/patient-sex.ts` | «Asignar a…» en lote y «Sexo» |
| `lib/reports/{report-scope,report-period,report-logic,report-types,report-sql}.ts` | Alcance, período y lógica pura de Reportes |
| `lib/reports/{money,bookings,patients,receivables,report-tx,xlsx}-internal.ts` · `app/api/reportes/export/route.ts` | Loaders por bloque, tx común y Excel |
| `app/(app)/reportes/*` · `components/reportes/*` | Página de Reportes (la isla es `report-filter-form.tsx`) |

## F1 (13-nov-2026): ejercicios con imágenes 4:5, galería y compartir

> En prod desde el 16-nov (push único M25…M33b).

Pedido de Martin del 12-nov (`wip-20/feedback-12nov.md` §F1): fotos 4:5 prolijas, carrusel con buen movimiento y
compartir de varias maneras. Rama `dev-bloque-c`: `6378c44` (W0, **M31** `bc_ejercicios`) → `e1be006` (W1) → `829fbda`
(W2) → `1594162` (W3/Z: E2E, revisores, fixers, gate y docs) + la ola **DEC** (13-nov, decisiones de Martin, sin migración),
**sin push**. Diseño con el SQL y los contratos literales C-EJ1..12: `wip-20/bc-design-f1.md` (C-EJ7 y C-EJ8 enmendados
en DEC). Hallazgos, defaults y decisiones en AUDIT
[«Ronda F1»](AUDIT.md#ronda-f1).

### ADR-051 — Ejercicios con imágenes 4:5 y link público (status: ACCEPTED, F1, 13-nov-2026)

**Contexto.** Los ejercicios propios del consultorio solo tenían un video de YouTube y no se podían editar (REQ3); el
paciente los veía únicamente en el portal y el profesional no podía indicar peso ni descanso. `ExerciseMedia` es del
catálogo global de Plataforma y su policy `FOR SELECT USING (true)` filtraría entre consultorios si se reusara.

**Decisión.**
- **Modelo separado (C-EJ1).** Las fotos de un ejercicio **propio** viven solo en `ExerciseImage` (M31, por tenant, RLS
  ENABLE + FORCE, hasta 10 por ejercicio, posición 0..9). FK compuesta `(exerciseId, tenantId)` → `Exercise(id, tenantId)`:
  una foto sobre un global o sobre un ejercicio de otro consultorio da 23503 aunque prod sea BYPASSRLS. `ExerciseMedia`
  y `lib/exercise-media*.ts` quedan intactos (solo Plataforma). El video de un propio sigue siendo solo YouTube, guardado
  canónico (`parseYouTubeUrl`).
- **Ingesta en dos lados (C-EJ2).** El cliente recorta a 4:5 (`lib/exercise-image-crop.ts`, puro, canvas inyectable;
  marco con arrastre y zoom; salida JPEG 1080×1350, nunca agranda, mínimo 480×600). El server no confía: ≤ 1,5 MB, magic
  bytes = MIME, **solo JPEG** (ZA-2: el recorte nunca produce PNG), `|w·5 − h·4| ≤ 5` y ancho 480-2160, metadatos
  borrados y releídos; la clave la arma él (`tenants/<t>/exercises/<e>/<imageId>.jpg`, CHECK de prefijo en la base).
  Upload por service role **fuera** de la tx → tx con advisory `kinesoft:eximg:<exerciseId>`, re-conteo e INSERT al
  final → `storageRemove` compensatorio si la tx falla o está lleno. Borrar va primero a Storage y **compacta** las
  posiciones; el reorden exige exactamente el conjunto actual y permuta dentro de la tx gracias al único **DIFERIBLE**
  `(exerciseId, position)` (drift aceptado, no se borra). Rate limit 60 subidas / 10 min por usuario. Las fotos se
  guardan al instante y **no** mueven `Exercise.updatedAt` (el CAS del formulario; EJ-IMG-H1).
- **Firma por id (C-EJ4).** `lib/exercise-images-internal.ts` (server-only) firma por id de imagen o por ejercicio con
  `where:{tenantId}` y re-chequea el prefijo; nunca recibe una clave del cliente. TTL 3600 s en el staff, 600 s en el
  portal y el link.
- **Editar y archivar propios (REQ3 mínimo, C-EJ3, D-EJ-1).** `updateOwnExercise` (parche con CAS sobre `updatedAt`, audita
  solo los nombres de los campos que cambian) y `archiveOwnExercise`: Titular, Profesional o co-titular
  (`canEditOwnExercises`), nunca la Secretaria. **El alta también** (ZA-5, decisión 3 de Martin, 13-nov, aplicada en DEC):
  `createExerciseImpl` corta por rol después de solo lectura y módulo y antes de zod y de los `Tag` globales, y `ensureTag`
  (el «crear etiqueta» del combo) lleva el mismo gate (DEC-REV-1); la UI no ofrece «Nuevo ejercicio»/«Nueva maniobra» sin
  `canCreateOwnExercises()`. Quedan afuera Secretaria, Facturación y Administrador/a.
  **Enmienda CF6a (ADR-053):** el rol sigue siendo la puerta, pero desde CF6a editar, archivar, restaurar y cargar fotos
  es **solo del autor** (`createdById`); un propio sin autor lo administran el Titular y el Co-titular (EJP-IMG-D2: un
  Profesional ya no le carga fotos).
- **Peso y descanso (C-EJ5).** `weightGrams` 1..300000 (UI en kg de a 0,5, «2,5 kg») y `restSeconds` 1..900 («60 s»,
  «1 min 30 s») en el compartido, con defaults en el ejercicio. Si el alta no trae la clave se precarga el default y se
  guarda lo efectivo: el portal y el link **no** caen al default después (cambiar el default no cambia indicaciones ya
  dadas).
- **Link público `/e/<code>` sin oráculo (C-EJ6, C-EJ7).** Código de 12 caracteres base58 (~70 bits,
  `lib/exercise-link-code.ts` con rejection sampling), uno vivo por compartido, emitido a pedido; «Regenerar» lo mata en
  el acto, «Desactivar» lo pone en NULL y **revocar el compartido lo limpia en el mismo UPDATE** (el guard de M27 congela
  la fila revocada). Las acciones del link escriben por SQL sin mover `updatedAt` (no son edición de la indicación).
  Resolución por canal service (`lib/public-exercise-link-internal.ts`): compartido vivo, ficha y ejercicio sin
  archivar (ZA-1), `kind = EXERCISE`, consultorio abierto y con módulo `ejercicios`. Desconocido, mal formado, revocado o
  con rate limit (60/min/IP) dan **la misma** página «Este ejercicio ya no está disponible» con 404; desconocido, revocado y
  archivado cuestan además las mismas sentencias (EJ-PUB-H3). El GET nunca escribe; `noindex,nofollow` en meta y en `X-Robots-Tag`; `private, no-store`; el código no se
  loguea (`scrubTokenPaths` y `redact()` lo tapan). DTO por allow-list: consultorio, **paleta** (enmienda de C-EJ7 en DEC,
  decisión 6: key de `Tenant.palette` validada contra la allow-list de paletas, desconocida → `sky`; la página pone
  `data-palette` en su raíz como la sede y el turnero, AA medido por tokens en `[DEC-PUB5]`, el 404 sin paleta), ejercicio,
  galería, YouTube, indicación y fecha; **nunca** el paciente, el profesional ni ids o claves (D-EJ-6). Sin vencimiento mientras el
  compartido esté vivo (D-EJ-4).
- **Compartir de varias maneras.** El cajón del compartido ofrece portal (lo que ya había), copiar link, WhatsApp `wa.me`
  al celular del paciente con el texto de C-EJ9 (armado en el server; sin celular, `wa.me/?text=`), «Compartir…»
  (`navigator.share`), abrir e imprimir (`/e/<code>?imprimir=1` con `noopener`), regenerar y desactivar. La vista previa
  de WhatsApp sale de `opengraph-image.tsx` y su `og:description` no lleva texto libre de la indicación (ZA-6).
- **Vista previa con foto siempre (enmienda de C-EJ8 en DEC, decisión 6, 13-nov).** Al subir cada foto el cliente arma
  una **miniatura OG**: tarjeta JPEG 1200×630 (la misma foto desenfocada + velo navy de fondo, la foto 4:5 nítida 504×630
  al centro), sin texto, sin paleta y sin PHI, que viaja como `og` en el FormData de `addExerciseImage`. El server la valida
  antes de subir nada (≤ 200 KiB, magic bytes JPEG, 1200×630 exactos, sin metadatos y releída), la guarda en
  `ogKeyFor(storageKey)` (`…/<imageId>.og.jpg`, mismo prefijo) en paralelo con la foto, compensa las dos claves en
  cualquier falla y las borra juntas. Sin columna ni migración; una foto sin miniatura (cliente viejo o navegador sin
  canvas) sube igual. La OG lee la miniatura de la primera foto (nunca la foto entera) y la compone en `next/og` con la
  paleta en una caja 4:5 de 352×440 con el consultorio, «EJERCICIO», el nombre y una píldora; si ese PNG pasa 280 kB sirve
  la miniatura tal cual (`image/jpeg`). Sin fotos o sin miniatura → «mockup» de diseño con la paleta (112-122 kB); código
  inválido o revocado → genérica idéntica (sky, sin nombres, 116 kB). Siempre `private, no-store` + `noindex`, < 300 kB.
  Con una foto de cámara real lo habitual es la miniatura sola (sin nombres ni paleta en la imagen; los nombres van en
  `og:title`): DEC-PUB-H1, al cierre del Bloque C.
- **Galería solo CSS (C-EJ10, C-EJ11).** Un `ExerciseGallery` para la biblioteca, el portal y el link: scroll-snap,
  `@starting-style`, puntos tipo píldora, escala de los costados con `animation-timeline: view()` bajo `@supports`,
  lightbox `<dialog>` con pinch nativo; con reduced motion, sin transform ni smooth. En la primera y la última foto la
  flecha queda atenuada con `aria-disabled` + `tabIndex -1` y no hace nada, en la tira y en el lightbox (DEC-GAL, ZF2-H2).
  La isla cliente mide ≤ 2112 B gz (`[EJ-GAL4]`, subido de 2048 en DEC; hoy 2060: cualquier agregado pide sacar algo antes). `/e/` vive en `app/(booking)/`, grupo `public`
  (≤ 120 kB), sin framer, Drawer, Modal ni Toast; framer solo en el editor del workspace (`image-manager.tsx`, ratchet de
  importadores en 22).

**Consecuencias.** Un link reenviado lo lee cualquiera (por diseño, sin identidad) y la vista previa queda en el chat
aunque se revoque: el cajón lo avisa. Un ejercicio global compartido por link muestra la media del catálogo (EJ-PUB-H1,
aceptado: no es PHI). Al borrar un consultorio quedan objetos en Storage (BC4 no purga nada: D-ARC-13). El export del consultorio suma las
columnas nuevas de `Exercise` pero no las fotos ni las miniaturas OG (F1b, decisión 7). ZA-5 aplicado en DEC; EJ-MIG-H1
(CHECK «revocado ⇒ sin link») va en **M32** (W0 de BC2, con su precheck), decisión 2 de Martin. **Hecho en DEC (F1b
parcial):** OG con foto siempre, paleta del consultorio en `/e/` y en su OG, flechas del lightbox en los extremos.
**Diferido (F1b):** «Duplicar como propio», peso y descanso en las sesiones del plan, subir video/GIF o 1:1, fotos por
paciente, QR, Cloud API con media, portadas en la grilla, mail con el link, logo del consultorio en `/e/` y las fotos en
el export del consultorio.

### Módulos nuevos de F1

| Módulo | Qué es |
| --- | --- |
| `lib/exercise-images{,-internal,-types}.ts` · `lib/exercise-image-crop.ts` | Ingesta, firma, reorden y recorte 4:5 |
| `lib/exercises.ts` (`updateOwnExercise`, `archiveOwnExercise`) · `lib/exercises-types.ts` | REQ3 mínimo y defaults de peso/descanso |
| `lib/patient-exercise-shares{,-internal}.ts` · `lib/exercise-share-types.ts` · `lib/exercise-link-{code,logic}.ts` | Peso/descanso, acciones del link, WhatsApp |
| `lib/public-exercise-link-internal.ts` · `app/(booking)/e/[code]/*` · `components/exercise-link/*` | Link público, OG e impresión |
| `components/exercise-gallery/*` | Galería común (isla ≤ 2 kB) |
| `components/biblioteca/{exercise-editor-drawer,image-manager,image-cropper,image-queue}.ts*` · `app/(app)/biblioteca/[slug]/*` | Editor, fotos y detalle |
| `components/patients/profile/exercise-share-ways.tsx` · `lib/portal-exercises-internal.ts` | «Compartir» del cajón y portal con galería |
| `lib/reports/money-ledger-internal.ts` (DEC) | Copia de la caja de Reportes sin pacientes archivados (enmienda de C-REP2) |


## BC2 (13/14-nov-2026): HC por registro

> En prod desde el 16-nov (push único M25…M33b).

Bloque C, tanda BC2 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §34.2 decisiones 1 y 7-10, §34.5).
Rama `dev-bloque-c`: `192146c` (W0, **M32** `bc_hc_por_registro`) → `55efc3a` (W1, núcleo) → `c6045c4` (W2, lecturas por
área) → `1b701de` (W3, UI) → Z (ZA, ZB, ZF1, ZF2, ZG y DOC, **sin commit** al escribir esto), **sin push**. Diseño con el
SQL literal de M32, los contratos C-HCR1..10 (literales), los defaults D-HCR-1..8 y las preguntas PA-1..14:
`wip-20/bc-design-hcr.md`. Hallazgos, defaults y decisiones abiertas en AUDIT [«Ronda BC2»](AUDIT.md#ronda-bc2).

### ADR-046 — Historia clínica por registro (status: ACCEPTED, BC2, 13/14-nov-2026)

**Contexto.** Hasta BC2, el acceso `full` a un paciente abría **toda** su HC: el Titular o co-titular que atiende, el
profesional a cargo, cualquiera con un `PatientShare` y, con `sharedPatientView` («Todo el consultorio»), todos los
profesionales veían las fichas, archivos, notas y diagnósticos de todos los autores. Martin decidió el 10-nov
(decisiones 1 y 7-10): **un paciente por consultorio** (una ficha de datos por DNI que usan todos los que lo atienden), y
**lo clínico es de cada autor y se comparte a mano** («Solo yo» por default, «Compartida con…» por registro y el atajo
«Compartir mi historia clínica con…»), **estricto + custodia** (el Titular no ve HC ajena en la app; el export completo
la sigue incluyendo; puede transferir la HC de quien se va), y en los planes **el suplente carga y el responsable
confirma**. Cierra EV2-D7 (visibilidad por registro) y a6 (atender un paciente ajeno sin share).

**Decisión.**
- **Dos ejes (C-HCR1).** `patientAccessFor` / `bulkPatientAccess` (`lib/visibility.ts`) deciden **DATOS**: `full` abre
  contacto, cobertura, nacimiento, domicilio y turnos, operar según `canOperateBooking` y escribir HC **propia**
  (`clinicalWriteError`, `lib/patient-access-internal.ts`). `full` **nunca** abre HC ajena. Dan `full`: Titular o
  co-titular que atiende, `sharedPatientView`, el profesional a cargo, un turno no cancelado conmigo (cualquier fecha;
  NO_SHOW cuenta; la reserva pública vencida no) y un grant vivo hacia mí sobre el paciente (cualquier scope). Nunca para
  quien no atiende (`admin`, AUDIT §5.6). La ampliación por turno vive detrás de la constante interna
  `HCR_BOOKING_DATA_ACCESS` (**prendida** desde el integrador de W2, con la matriz en verde en los 3 roles; sin flag de
  runtime, D-HCR-8). Los tests la fijan con `__setHcrBookingDataAccessForTests` (molde `__set…ForTests`) porque una
  constante ESM no se puede mockear desde afuera del módulo; `ownPatientsWhere` (puro) recibe `{ bookingDataAccess }` y
  sin la opción queda más estrecho, nunca más amplio. `PatientShare` quedó **congelada** (no se lee ni se escribe; guard
  `[HCR-NODEL5]`): la reemplazan los grants. `hcAccessError` conserva el nombre pero es gate de datos (HCR-K-VIS-H8).
- **Regla del registro (C-HCR2).** visible(R,V) ⇔ `clinical.read`(V) ∧ módulo ∧ V tiene profesional ∧ (autor(R) = V ∨
  CUSTODY(autor→V) ∨ AUTHOR(autor→V) ∨ grant del registro raíz → V ∨ (R es del plan ∧ V ∈ equipo)). Ni el rol ni
  `sharedPatientView` suman. Enmiendas, revisiones y documentos heredan de la raíz. Autor por tipo: ficha, enmienda,
  revisión y `PatientDocument` → el de la raíz; `PatientFile` → `authorPractitionerId` (NULL = solo el export completo,
  PA-13); `PatientClinicalSummary` → su autor; `ClinicalCase` → `authorId`; texto de un turno con paciente → su
  profesional (C-HCR9); notas, dolor y esfuerzo de la sesión, EVA, `SessionExercise.notes` (D-HCR-4) y
  `TreatmentProgram.notes` → **equipo del plan** ∪ autor de la sesión; `PatientExerciseShare` (D-HCR-6) →
  `sharedByUserId` → profesional (PA-3, sin columna). «∧ módulo» se exige solo donde los lectores ya lo exigían
  (`evoluciones`, `ejercicios`; HCR-K-SCOPE-H1).
- **Un solo resolver (C-HCR3).** `lib/clinical-visibility-{types,logic,internal}.ts`: `loadClinicalScope(tx, actor,
  patientIds)` resuelve autores visibles por paciente, ids de fichas y archivos con grant, planes del equipo y custodias
  en **una** sentencia (0 si el actor no lee HC); fragmentos Prisma (`noteVisibleWhere`, `fileVisibleWhere`,
  `summaryVisibleWhere`, `caseVisibleWhere`, `exerciseShareVisibleWhere`…) y su espejo SQL (`noteVisibleSql`,
  `fileVisibleSql`, `summaryVisibleSql`) con test de paridad `[HCR-P1]`. NOTE/FILE se resuelven por el registro **y su
  autor actual** (un autor reescrito por SQL deja de abrir, `[HCR-SC4]`, W0-REV-1). El PHI se nulifica en el server. Las
  59 lecturas clínicas relevadas (44 de contenido, 10 de integridad, 5 de portal) las cubre el ratchet
  `hcr-clinical-read-ratchet` (en **0**) y la matriz `[HCR-R*]` con centinelas. Dos excepciones de forma, ambas por el
  guard del portal (`portal-documents-guard`, C-HCR10): `lib/bookings-core.ts` no importa el resolver y resuelve el
  custodio del profesional del turno con un `EXISTS` espejo (`custodyOfBookingPractitionerSql`, cruzado con el resolver
  en `[HCR-R-AG5]`); la carga cruda de planes y el saldo viven en `lib/plans-read-load-internal.ts` (sin el resolver),
  que importa el portal.
- **Integridad ≠ proyección (C-HCR4).** Lo que cuenta («tiene ficha», «no se borra un turno con ficha», `hasLiveNote`,
  deshacer import) cuenta **todo** y responde con copy genérica, sin autor ni contenido (`bookingTaken` = «Este turno ya
  tiene una ficha.»).
- **`ClinicalAccessGrant` (M32): una tabla para todos los permisos.** `scope` AUTHOR (atajo: lo cargado y lo que venga),
  NOTE y FILE («Compartida con…» de una raíz o un archivo), PLAN (seguir el plan) y CUSTODY (transferencia); `source`
  MANUAL | PATIENT_SHARE (backfill) | PLAN_HANDOFF | CUSTODY_TRANSFER. FKs compuestas RESTRICT al paciente, autor,
  destinatario, ficha y archivo **del mismo paciente** y al plan (prod es BYPASSRLS: las FK son la barrera); únicos
  parciales de vivos (un vivo por registro y destinatario); trigger `clinical_access_grant_guard`: **nunca se borra**
  (DELETE y TRUNCATE rechazados también al owner), nace vivo, **se revoca una sola vez** (`revokedAt`,
  `revokedByUserId`, `revokeReason` MANUAL | REVOKE_ALL | SUPERSEDED | CUSTODY_ENDED) y la identidad es inmutable; NOTE
  solo sobre una raíz viva del mismo autor; FILE solo de un archivo del mismo autor; el destinatario atiende en el
  consultorio (PA-8). Sin REVOKE DELETE al rol de la app (PA-12: rompería `collectRolesChecks`; la barrera es el
  trigger). Actions en `lib/clinical-grants{,-internal,-types}.ts` (C-HCR5): comparten **solo el autor o su custodio**;
  el destinatario es un profesional clínico, activo, del consultorio, distinto del autor y de quien llama; compartir un
  registro, el plan o el atajo exige además **datos `full` propios** (`clinicalWriteError`; sin eso dos colegas se
  abrían datos mutuamente, HCR-R-PAT-H3 / ZA-4). Los P0001/23505 del trigger se mapean a copy. Audit en la tx, **solo
  ids**: `hc.grant`, `hc.revoke` y `hc.confirm` (este último no movía `Session.updatedAt`: confirmar no es editar).
  «Dejar de compartir» el atajo ofrece revocar también lo compartido uno por uno (D-HCR-2, dos `useConfirm` antes del
  primer await). El atajo avisa al destinatario (`PATIENT_SHARED`, fuera de la tx, sin nombre del paciente en logs).
  Guards estáticos: `hcr-no-grant-delete` (ningún `delete`/`DELETE FROM` de grants ni resúmenes, ninguna escritura de
  `PatientShare`) y `hcr-author-immutable` (nadie reescribe `authorPractitionerId` de archivos ni resúmenes).
- **Resumen por autor (M32).** `PatientClinicalSummary` (único por paciente y autor; topes 4000 / 80 / 2000 por CHECK =
  el zod) reemplaza a `Patient.notes/diagnosisTitle/diagnosisNote`, que quedan **congeladas**: el backfill las copió al
  resumen del a cargo y desde BC2 solo las lee el export completo (se borran en una tanda *contract*). «Mi diagnóstico»
  y «Mis notas generales» del perfil escriben el resumen de quien carga; «Usar como diagnóstico» y la ficha
  (`applyActiveDiagnosisInTx`) hacen upsert del resumen del autor (el del custodio, si enmienda el custodio). El resumen
  nunca se borra (vaciar = NULL).
- **Autor de archivos (M32).** `PatientFile.authorPractitionerId` (FK compuesta): al subir, el profesional de quien
  sube. Archivar = autor o custodio; desde BC4 un archivo compartido **se archiva** y sus grants quedan vivos e invisibles
  hasta restaurarlo (D-HCR-7 resuelto, ADR-050). `listPatientFiles` es UNA `$queryRaw`
  con `fileVisibleSql`, autor y «ya compartido» (C-HCR3).
- **Planes y suplente (C-HCR6, M32).** Lo **clínico** del plan (notas del plan, notas, dolor y esfuerzo de las
  sesiones, notas de ejercicio) lo ve y escribe el **equipo**: responsable (o el a cargo si el plan es legacy) ∪ grants
  PLAN ∪ custodio del responsable; con el AUTHOR del responsable solo se lee. El suplente escribe lo de su sesión
  (`Session.clinicalAuthorPractitionerId`) y queda «Pendiente de confirmar» hasta que confirma un miembro del equipo
  (`clinicalConfirmedBy*`; CHECK confirmante ≠ autor; trigger `session_clinical_guard`: autor y confirmante del
  consultorio del plan, PA-1). Quien reescribe pasa a ser el autor y la confirmación se limpia (HCR-R-SES-H2). Cambiar
  el responsable deja al anterior un PLAN revocable (`PLAN_HANDOFF`, D-HCR-3, en `replanInTx`). Mandar `notes` a
  `updatePlanDetails` exige ser del equipo **por la presencia de la clave**, cambien o no (sin oráculo de igualdad,
  ZA-1). **Enmienda de C-HCR6 (W2-REV-3, default; decide Martin):** lo **operativo** (sesiones, fechas, título, ejercicios,
  cuota, saldo, bitácora por allowlist) lo ve quien tiene datos `full` **∪** el equipo **∪** quien tiene un turno del
  plan (turno no cancelado del plan, sesión a su nombre o sesión que escribió); la lectura literal dejaba al Titular sin
  gestionar los planes de su consultorio. El DTO trae `PlanDTO.clinical = { team, canShare }`,
  `TimelineSessionDTO.pendingConfirmation` y, solo para el equipo, `SessionClinicalView.clinicalAuthorName`.
- **Custodia (C-HCR7, ampliada en Z).** El Titular o co-titular (`account.manage` + step-up 2FA, audit) transfiere la
  HC de un profesional que **ya no atiende** a otro: un CUSTODY por paciente con cualquier registro suyo; re-transferir
  revoca la anterior (`SUPERSEDED`). El Titular ve solo conteos. No se nombra custodio a sí mismo salvo que sea el único
  que atiende (`custodySelf`, INT-W1-H1). **Una CUSTODY vale solo mientras su autor NO atiende** (ZA-2): el resolver,
  `custodyAuthorsInTx`, `planTeamInTx` y el espejo de `bookings-core` la cuentan solo con el autor fuera de
  `bookablePractitionerWhere` (`custodyAuthorDepartedSql`), y volver a atender (reactivar, cambio de rol a uno que
  atiende, «Atiendo pacientes» = sí, aceptar una invitación nueva, subir de plan) la revoca con `CUSTODY_ENDED` en la
  misma tx (`endCustodyOfReturningAuthorInTx`). Sin esto, suspender → transferirse → reactivar dejaba al Titular leyendo
  la HC de un colega activo.
- **Turnos (C-HCR9).** `title/description/notes` de un turno con paciente son HC de su profesional: LEER = él ∪
  AUTHOR/CUSTODY de él hacia mí (`bookingTextVisible`, agenda, rango, ICS, CSV); ESCRIBIR = él o su custodio (un AUTHOR
  solo lee, HCR-R-AG-H1). `bookingFieldAccess` exige `bookingPractitionerVisible` (obligatorio desde ZA-9). El alta y el
  lote autocompletan solo con el resumen de ese profesional (se acabó la copia de `Patient.diagnosis*` ajeno).
  Re-vincular un turno con texto a otro paciente exige poder escribir ese texto (ZA-5). El chip de diagnóstico de
  `listBookingsInRange` sigue al autor del caso.
- **Anular y enmendar (enmienda de EV2-D15 y EV2-D14, PA-4).** Anular o enmendar una ficha ajena: **solo el custodio**
  (el Titular y el co-titular ya no). Con un grant AUTHOR o NOTE solo se lee. Compartir una ficha con el paciente y
  retirarla: autor o custodio (enmienda de FC-D8, HCR-K-CAP-H2). La impresión de una ficha anulada por otro dice «por
  otra persona del equipo».
- **Export (C-HCR8, AUDIT §5.50 ampliado).** El export completo del consultorio trae **toda** la HC más
  `clinicalAccessGrants` (vivos y revocados), `patientClinicalSummaries`, `PatientFile.authorPractitionerId`, las 6
  columnas `Session.clinical*`, `Patient.notes/diagnosis*` congeladas y `patientExerciseShares` **sin** `publicCode`
  (nuevo en `EXPORT_FORBIDDEN_FIELDS`); `TENANT_EXPORT_VERSION` sigue en 1 (aditivo). Corta por inactividad como los
  otros exports (ZA-8). Los exports por paciente o por ficha y la impresión llevan solo lo visible («Descargar historia
  clínica (PDF)»: lo tuyo y lo que te compartieron).
- **Actividad (PA-10, enmendada en ZA-3).** Paciente, turnos y planes siempre para quien tiene datos `full`; sesiones y
  archivos solo si son visibles; los eventos de HC auditados con `entity: "Patient"` (fichas, documentos,
  `hc.grant`/`hc.revoke`, `patient.diagnosis.update`) solo si su raíz o su autor son visibles (o el destinatario soy
  yo). Puede devolver menos de `limit`. **Enmienda CZ (HCR-ZF1-H2):** `clinicalRecord.print` / `.download` solo si
  `actorId` = quien mira (antes se veía quién imprimió la HC); el vacío dice «Sin movimientos que puedas ver.».
- **Portal y no clínicos (C-HCR10).** El portal no cambia (§5.59). Secretaria, Facturación, Titular sin agenda y
  soporte nunca ven HC ni reciben grants (lo frena la app y, en la base, el trigger).
- **Presupuesto (C-HCR3, W2-REV-4 aceptado con techos).** ≤ 1 sentencia extra por request en general, nunca por fila.
  Excepciones medidas y fijadas: perfil `full` 42 (+3: scope y resúmenes en la tx 1, scope otra vez en la tx 3;
  `pf2-profile-budget`), `HOME_TX_STATEMENTS` 12, `getPlanDetail` 15, filtro por diagnóstico del directorio +2 solo con un
  grant ajeno (`[HCR-R-DASH5]`). Bajar uno = que el gate de la HC reciba el scope ya cargado.

**Consecuencias.**
- TMP **pierde visibilidad** al deployar: el Titular y los a cargo dejan de ver la HC ajena y «Todo el consultorio»
  pasa a compartir solo datos. El mensaje a TMP va **antes** del deploy, con los números de `pre.M32.R2`
  ([RUNBOOK «M32 en prod»](MIGRACIONES-RUNBOOK.md)).
- Entre `db:prod:deploy` y el push, el código viejo sigue escribiendo `PatientShare` y `Patient.notes/diagnosis*`: deploy,
  `--post` y push van **en la misma ventana** (HCR-MIG-H5). Rollback de código seguro (el viejo ignora lo nuevo), pero
  pierde de vista los grants y resúmenes creados después.
- Archivos sin autor (rama NULL del backfill) solo en el export hasta una custodia (Archivados lista por autor o
  custodio: BC4 no los cambia).
- Queda para una tanda *contract*: borrar `Patient.notes/diagnosis*` y la tabla `PatientShare`. `setPatientShares` /
  `getPatientShareList` / `listPatientShares` ya se borraron en CZ (INT-W3-H2). El guard contra reescribir el autor
  entró en la base con **M33b** (ver la enmienda de abajo).
- Las decisiones abiertas de BC2 se resolvieron el 15-nov: AUDIT [«Ronda CZ»](AUDIT.md#cz-decisiones-15nov).

**Enmiendas de CZ (15-nov, decisiones de Martin).**
- **Aviso de HC ajena (W3-REV-6).** El resumen de la HC trae `hasHiddenHistory: boolean`: un `EXISTS` de raíces vivas no
  visibles para quien mira, en la misma sentencia del resumen (+0; `FALSE` literal sin `kindReadable(scope, 'note')` o
  con el paciente fuera del scope; una raíz ajena anulada no cuenta). La UI dice «Este paciente tiene historia clínica
  con otros profesionales.» + «Si la necesitás, pediles que te la compartan.»: no dice quién ni qué.
- **«Pendiente de confirmar» en la tarjeta del plan y en Seguimiento (ZB-21).** `pendingConfirmation` en
  `PlanSessionDTO` y `OpenSessionRow`: sesión con autor clínico suplente (fuera del equipo) y sin confirmar, **solo para
  quien puede confirmar** (equipo del plan, distinto del autor, con `clinical.read` y Planes; C-HCR6). La tarjeta dice
  «N sesiones de suplente para confirmar»; Seguimiento, el Tag. Un fragmento SQL compartido
  (`sessionPendingConfirmationSql`) da el mismo criterio a la timeline, la tarjeta y Seguimiento; en la timeline sigue
  siendo informativo para cualquier lector. Costo: Seguimiento +0; la tarjeta +1 sentencia solo si quien mira es del
  equipo y hay una sesión candidata (W1-REV-2, decide Martin; recomendado aceptar).
- **Actividad solo propia** para imprimir y descargar la HC (arriba). El chip «Compartida» con el paciente pasa a «Con el
  paciente»; «Compartida con…» sin nadie elegido frena con «Elegí al menos un profesional.»; la pestaña Archivos se
  oculta sin `clinical.read`.
- **Autor clínico inmutable en la base (M33b, §H-2 de BC3).** `clinical_author_immutable_guard()` en `PatientFile` y
  `PatientClinicalSummary`: `authorPractitionerId` solo pasa de NULL a un valor (la custodia va por grant, C-HCR7).
  `Session.clinicalAuthorPractitionerId` queda afuera (se reescribe a propósito, HCR-R-SES-H2).
- **Export completo con step-up:** ver SECURITY §32.

### Módulos nuevos de BC2

| Módulo | Qué es |
| --- | --- |
| `lib/clinical-visibility-{types,logic,internal}.ts` | Resolver único (C-HCR3): scope en 1 sentencia, fragmentos Prisma y SQL |
| `lib/clinical-grants{,-internal,-types}.ts` | Compartir, revocar, revocar todo, seguir el plan, transferir custodia, confirmar la sesión |
| `lib/patient-clinical-summary-{types,internal}.ts` | Resumen por autor («Mi diagnóstico», notas) |
| `lib/plans-read-load-internal.ts` | Carga cruda de planes y saldo sin el resolver (la importa el portal) |
| `components/clinical-share/*` | Selector «Solo yo» / «Compartida con…», chip y panel «Quién la ve» |
| `components/fichas/{ficha-visibility-logic,ficha-visibility-field,ficha-timeline-parts,use-ficha-grants}.ts*` | «Quién la ve» en fichas y timeline |
| `components/patients/share-patient-{panel,logic}.ts*` | «Compartir mi historia clínica con…» y «Dejar de compartir» |
| `components/planes/plan-team{,-model}.ts*` · `components/seguimiento/session-{clinical-model,confirm-button}.ts*` | «Equipo del plan», «Seguir el plan con…», «Pendiente de confirmar» y «Confirmar» |
| `components/configuracion/panels/custody-transfer-{card,logic}.ts*` | «Historia clínica de quien ya no atiende» (solo conteos) |
| `tests/integration/hcr-matrix-harness.ts` · `hcr-*.test.ts` · `tests/e2e/hcr-registro.spec.ts` | Matriz de 15 actores con centinelas, M32, grants, áreas y E2E |

## BC3 (14-nov-2026): cargos por ausencia, plazos y seña por profesional, regla del portal, Reportes+ y 4B

> En prod desde el 16-nov (push único M25…M33b).

Bloque C, tanda BC3 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §34.2, decisiones 15-18, 29 y 31-34,
y §34.6). Rama `dev-bloque-c`: `31e1275` (W0, **M33** `bc_cargos_ausencia`) → `a4c109c` (W1, núcleo) → `61cd1c6` (W2,
server por área) → `1df2f1d` (W3, UI) → `73b8e7f` (W4 + Z: E2E y bundle, ZA, ZB, ZF1, ZF2, ZG y DOC), **sin push**. El diseño tiene el SQL literal de M33, los contratos C-AUS1..10, C-4B y C-REP+ (literales), los
defaults D-AUS-1..22 y D-4B-1..9, las enmiendas E1-E15 y las preguntas §H: `wip-20/bc-design-aus.md`. Los hallazgos, los
defaults y las decisiones abiertas están en AUDIT [«Ronda BC3»](AUDIT.md#ronda-bc3).

### ADR-048 — Cargos por ausencia (status: ACCEPTED, BC3, 14-nov-2026)

**Contexto.** TMP necesita cobrar las ausencias y las cancelaciones tardías. Hasta BC3, un turno cancelado o ausente no
guardaba cuándo se cerró, quién lo cerró ni por qué camino. Los plazos y la seña eran del consultorio, y el portal
ofrecía «Avisar que no puedo ir» fuera de plazo sin ninguna consecuencia. Martin decidió (§34.2):
- (15) la multa la fija el consultorio y cada profesional puede tener la suya, fija o en %, por ausente y/o por tardía,
  con Mercado Pago o sin él;
- (16) el % se calcula sobre el precio Particular;
- (17, 29) se pregunta cada vez y contesta quien marca;
- (18) con Mercado Pago, link por mail y «Pagar» en el portal;
- (31) la penalidad es la mayor entre la seña y la multa;
- (32) si el paciente cancela tarde con multa, el cargo se crea solo;
- (33) plazos, seña y multa son del profesional y heredan del consultorio;
- (34) en el portal, una cancelación tarde sin penalidad va a WhatsApp, y con penalidad se ofrece «Cancelar igual».

**Decisión.**
- **Rastro de cierre en `Booking` (M33, trigger; E4, E6).**
  - Columnas `cancelledAt`, `cancelledByUserId`, `cancelSource`, `noShowAt` y `noShowByUserId`.
  - La **hora la pone la base**: `Booking_close_stamp` (BEFORE UPDATE OF `status` + las 5 columnas, con WHEN) usa
    `clock_timestamp()`. Ningún código escribe `cancelledAt` ni `noShowAt`.
  - Cada camino escribe la fuente y quién cerró **en el mismo UPDATE** que cambia el estado (`closeTrailPatch`,
    `closeSourceFor`). Fuentes: STAFF, PATIENT_PORTAL, PATIENT_LINK, BLOCK, PLAN, ARCHIVE, HOLD_LAPSED y UNKNOWN (CHECK).
    Un UPDATE sin fuente queda `UNKNOWN`: es lo que estampa el código viejo después del deploy.
  - Sin transición de estado, el trigger **congela** el rastro, también contra un UPDATE a mano. Reactivar lo limpia.
  - `cancelBookingsInTx` exige una fuente del sistema (BLOCK, PLAN, ARCHIVE o HOLD_LAPSED) y tira con STAFF, PATIENT_* o
    UNKNOWN. Hay 8 llamadas en 6 archivos, más P7-a, el portal, el staff y 2 de reserva vencida (`[AUS-CXL1-6]`).
    `cancelledByUserId` de BLOCK o PLAN es quien disparó el lote, no alguien que decidió sobre ese turno (AUS-CXL-H3).
  - El trigger es solo de UPDATE: un INSERT de un turno ya cerrado aceptaría un rastro a mano. Hoy ningún camino lo hace
    (W0-REV-3).
  - Es el **segundo trigger** de `Booking`. El otro, `Booking_import_autoassign` (M30), no comparte columnas con este, y
    el resync de la seña del webhook no toca `status`.
  - **Sin backfill:** lo cerrado antes de M33 queda con el rastro NULL. Por eso Reportes dice «Se registran desde
    <fecha>».
- **Política por profesional con herencia (C-AUS1, decisión 33).**
  - `PractitionerBookingPolicy` guarda el plazo para cancelar, el plazo para reprogramar (D-AUS-5) y la seña. NULL
    significa que hereda.
  - Los plazos heredan **campo por campo**: `COALESCE(profesional, Tenant.portal{Cancel,Reschedule}MinMinutes)`.
  - La seña hereda **en bloque** (D-AUS-14): si `depositMode` no es NULL, rigen modo, tipo y monto del profesional; si
    es NULL, rige `BookingPaymentPolicy`. La cuenta (`useClinicAccount`) y la nota de cancelación son siempre del
    consultorio.
  - Hay un solo resolver, `effectiveBookingPolicy` (`lib/booking-policy-{types,logic,internal}.ts`), con 1 sentencia
    para N profesionales. Lo usan el turnero, la pasarela de 15 min, el portal, el link de gestión, los diálogos del
    staff, los mails, Cobros y Reportes.
  - Sin plazo efectivo no hay autogestión ni cancelación tardía (D-AUS-6).
  - El plazo de un profesional prende el portal aunque el consultorio esté en NULL (D-AUS-13, §H-5). Un profesional no
    puede apagar un plazo que hereda: haría falta un valor centinela (AUS-U3-H6).
  - El profesional edita su override en «Mi agenda». En Configuración, `tenant.sensitive` edita la del consultorio y la
    de cualquier profesional (D-AUS-15; queda abierto `account.manage`, AUS-CFG-H6).
  - Advisory lock `kinesoft:absfee:<tenant>:<practitionerId|clinic>`. Audits `absence_fee_rule.set`,
    `absence_fee_rule.inherit` y `practitioner_booking_policy.update`, con solo ids, centavos, bps y minutos.
  - Un profesional REQUIRED sin cuenta usable cae a «sin cobro» (TP-D8). La UI lo avisa y la action no lo bloquea.
- **Multa versionada append-only (`AbsenceFeeRule`).**
  - Hay una versión vigente para el consultorio (`practitionerId` NULL) y una por profesional (únicos parciales).
  - `absence_fee_rule_guard` solo deja **cerrar** una versión (`effectiveTo` NULL → valor). Un UPDATE inválido da 23514
    (AUS-MIG-H5). DELETE y TRUNCATE dan P0001, también al owner. Cambiar la multa es cerrar la vigente y abrir otra con
    CAS.
  - Para cada turno rige la versión **del profesional** que cubre `Booking.createdAt`. Si no hay, rige la del
    consultorio.
  - Esa versión y la de hoy, con la misma resolución, tienen que estar `active` **y con el motivo prendido** (lectura
    conservadora de «la de hoy también», AUS-K-H1 y AUS-POL-H3). `chargeViaMp` también se exige en las dos.
  - FIXED, o PERCENT sobre `particularQuoteCents` del profesional y servicio del turno (profesional → Particular →
    servicio), redondeado a pesos half-up (D-AUS-11). Menos de $1 no genera cargo (D-AUS-12).
  - **Nace apagada:** sin fila no hay multa (D-AUS-22). Apagar la versión de hoy deja sin cargo también a los turnos ya
    dados (lo dice la tarjeta, AUS-CFG-H7). El CHECK exige un monto también con la multa apagada.
- **`BookingFee` con guard (E9, E11).**
  - `kind` NO_SHOW | LATE_CANCEL.
  - `origin` STAFF | STAFF_LATER | PATIENT_PORTAL | PATIENT_LINK.
  - `status` PENDING | PAID | WAIVED.
  - `paidVia` MANUAL | ONLINE | DEPOSIT.
  - `waiveReason` manual | reactivated | refunded.
  - `amountCents`, `depositAppliedCents`, `ruleId`, y `patientId` / `practitionerId` como instantáneas inmutables;
    `paidChargeId`.
  - Un cargo vivo por turno (único parcial). La FK compuesta va al `Booking` **del mismo paciente**. Cambiar el paciente o
    borrar un turno con cargo daba 23503: `updateBooking` lo mapea por `BookingFee_`; desde BC4 el turno no se borra y
    `archiveBooking` rechaza uno con cargo por la misma guarda (`has-fee`) en la misma sentencia.
  - `booking_fee_guard`:
    - monto, regla y seña aplicada son inmutables;
    - solo deja las transiciones válidas: PENDING → PAID (MANUAL u ONLINE); PENDING → WAIVED (manual o reactivated);
      PAID(MANUAL) → PENDING («Anular cobro»); PAID(DEPOSIT) → WAIVED; PAID(ONLINE) → WAIVED `refunded`, conservando el
      rastro del cobro;
    - perdonar un PENDING no inventa un cobro (W0-REV-1);
    - el INSERT exige un turno cerrado con el motivo del cargo y que sea del profesional del cargo; hasta CF6b, además,
      que no fuera de plan (§H-4). **Desde M38 (CF6b, ADR-052)** un turno de plan sí tiene cargo, con la foto del plan
      (`planRuleId`), `ruleId` NULL, `depositAppliedCents = 0` y PENDING;
    - el cargo **nunca se borra**.
  - Invitado (`patientId` NULL) y turnos que no estaban CONFIRMED nunca generan cargo (D-AUS-8). Lo exige
    `bookingFeeEligibility`. Un turno de plan **sin foto** tampoco (y lo exige la base); con foto, rige la multa del plan
    (C-PSM8, CF6b).
- **Penalidad = la mayor (C-AUS2, decisión 31, E8).**
  - «Pagado de antemano» = Σ de los `OnlineCharge` PAID **efectivos** del turno (`COALESCE(imputedBookingId,
    bookingId)`, efecto DEPOSIT **o FULL**, D-AUS-10 y §H-3). No incluye las asignaciones del plan ni los cobros con
    reintegro pedido o parcial (AUS-K-H6, predicado de `planChargeCreditableSql`).
  - `depositAppliedCents = min(multa, pagado)`.
    - Si la multa es menor o igual a lo pagado, el cargo nace PAID(DEPOSIT). El sobrante no se devuelve ni queda a
      favor.
    - Si la multa es mayor, queda PENDING por la diferencia.
  - Sin multa, o con «No cobrar», lo pagado queda retenido como hoy (D-AUS-7).
  - El copago cobrado **a mano** antes del turno no cuenta como pagado de antemano: el contrato habla de `OnlineCharge`.
    Desde CZ la pregunta lo dice (enmienda de C-AUS3, abajo).
- **La pregunta del staff = `feePrompt` (C-AUS3, decisiones 17 y 29, E7).**
  - Quien marca Ausente o cancela **tarde**, Secretaria incluida, contesta «¿Cobrar cargo por ausencia de $X?» [Cobrar]
    [No cobrar].
  - La línea de abajo dice qué pasa con lo pagado («La seña de $Y queda retenida» / «Se descuenta la seña de $Y: quedan
    $Z»). Sin nada pagado: «Queda como deuda del paciente: se la cobrás en Recepción», con «…o él la paga por el link»
    si hay MP (ZB-8).
  - Sin decisión, el server devuelve `feePrompt` **antes de escribir** (0 filas, molde `intervalCap`).
  - El cliente (`hooks/use-booking-close.ts`) pregunta **después** de que vuelve `run` y reenvía `fee: { decision,
    quoteCents }`. Si la cotización cambió, vuelve a preguntar, hasta 3 veces y sin loop.
  - Cerrar el diálogo = «No cobrar» (D-AUS-9): audit `booking_fee.skip` sobre el turno. Si el chunk del diálogo no baja,
    o no hay `ConfirmProvider` (`useOptionalConfirm`), también es «No cobrar». El turno queda para «Generar cargo».
  - Lote, candado, plan, archivo y reserva vencida nunca preguntan ni generan. **Enmienda CF6b:** un turno de plan con
    foto y el plan vivo (ACTIVE / PAUSED, sin archivar) sí pregunta, con la línea del plan (C-PSM8, ADR-052); la
    cancelación del plan, el archivo y los cierres del sistema siguen sin preguntar.
  - **Enmienda CZ (ZA-5, decisión 9):** `feePromptOf(bookingId, q, { copagoCollected })` suma al final de la línea
    `BOOKING_FEE_COPY.promptCopago` = «El copago ya está cobrado.» cuando `copagoCollectedByHand`: `paymentStatus='PAID'`
    y lo pagado online sin cobrador no lo cubre. Va en el drawer, en Recepción y en «Generar cargo». Solo cambia el
    texto: no escribe montos ni toca el cargo (+0: los campos van en las selects que ya existían). No mira el `Payment`
    legado PAID que sí mira Caja (ZA-2 de CZ; el texto sigue siendo cierto).
  - «Tarde» = `scheduledFor − ref < plazo efectivo`. `ref` es `patientCancelRequestedAt` si `patientReplyFor =
    scheduledFor` (E13); si no, el momento del cierre.
  - Se pregunta en el drawer, en Turnos del paciente, en el menú de Inicio, en Recepción y en /sala.
  - Costo del cierre con cargo posible: +1 (`Booking FOR UPDATE` + CAS) y +2 (`quoteFeeInTx`). Toda otra edición queda
    en +0.
- **Perdonar, generar y cobrar (C-AUS7).**
  - Perdonar y Generar: el profesional del cargo o el Titular (`account.manage`: principal o co-titular). Facturación y
    Admin no pueden (D-AUS-1).
  - «Generar cargo» va hasta 30 días después de `noShowAt` / `cancelledAt` (D-AUS-2). Sin rastro no se genera. Toma el
    turno como CONFIRMED, salvo que tenga la huella de una reserva del turnero nunca pagada (AUS-K-H2 → AUS-FEE-H3).
  - Cobrar a mano (con medio de pago) y «Anular cobro» los hace quien cobra (`canCollectCopago`).
  - Reactivar perdona (`reactivated`) el cargo PENDING o PAID(DEPOSIT), **solo si quien reactiva puede perdonar o creó
    ese cargo** (ZA-1; la excepción del creador es una pregunta abierta). Si no, «solo el profesional del turno o el
    Titular pueden reactivarlo». Con un cobro a mano o por MP, reactivar se rechaza con «Anulá el cobro del cargo antes
    de reactivar».
  - Con un pago de MP retenido (link AUTHORIZED), cobrar y perdonar se rechazan (`feeInFlight`).
  - Pasar NO_SHOW ↔ CANCELLED con un cargo vivo no pregunta y deja el `kind` original (aceptado, ZA-6).
  - Audits, solo con ids y centavos: `booking_fee.generate`, `.skip`, `.waive`, `.collect`, `.uncollect`,
    `.paid_online` y `.refunded`.
  - Las acciones emiten el realtime del turno, sin push.
- **Link de Mercado Pago con `feeId` (C-AUS8, E10, E12).**
  - `OnlineCharge.feeId` es un LINK + FREE sin turno ni plan, **nunca imputable** (CHECK `OnlineCharge_fee_shape_check`).
    Tiene FK simple y compuesta al cargo del mismo paciente, y un solo link vivo por cargo.
  - Se crea con MP prendido, cuenta ACTIVE, `chargeViaMp` y una diferencia ≥ $1:
    - vence a los 7 días (D-AUS-3);
    - concepto «Cargo por ausencia del turno del <día dd/mm hh:mm>», el mismo para NO_SHOW y LATE_CANCEL (AUS-MAIL-H3);
    - clave `fee:<feeId>:auto`, o `fee:<feeId>:<uuid>` al reenviar (D-AUS-16; reenviar no exige `chargeViaMp`,
      AUS-FEE-H4);
    - `createdByUserId` = quien marcó, la cuenta del paciente o `PORTAL_GUEST_CREATOR`.
  - «Pagar» del portal: clave `portal:fee:<feeId>:<uuid>`, vigencia de 24 h (AUS-P-H3). Reusa el link vivo del staff y
    reemplaza el vencido (`manual`). No depende de la seña del turnero (AUS-U4-H4).
  - Mail al paciente si tiene email, también cuando el cargo queda cubierto por lo pagado (AUS-FEE-H5). Sin push al
    paciente (D-AUS-4).
  - Webhook: con `feeId` bloquea el turno del cargo → `BookingFee` → `OnlineCharge`.
    - PAID → cargo PAID(ONLINE, `paidChargeId`) en la misma tx; anula con `collected` los otros links vivos del cargo.
    - REFUNDED o contracargo → WAIVED `refunded`.
    - Pago con el cargo ya saldado o perdonado → campana al dueño de la cuenta, sin reintegro automático (D-AUS-17). El
      2.º checkout del **mismo** link es el duplicado de siempre (D-CF5-8, AUS-MP-H3).
    - Un monto distinto no salda el cargo.
  - Para anular links del cargo se reusan `collected` y `manual`: `OnlineCharge_cancel_check` no se toca (E10).
  - **PHI:** el concepto, el mail, la página pública `/pagar/<token>`, el portal, los avisos del webhook y los audits no
    llevan servicio, profesional, diagnóstico ni nombre. La página del link de un cargo no muestra «A nombre de <profesional>»
    (ZA-4). La campana de «Cancelar igual» al staff conserva el nombre del paciente, como antes de BC3 (W2-REV-3).
  - La preferencia y el mail van siempre **después del commit** (`afterFeeCommitted`, `afterPortalCancelCommitted`,
    `startPortalFeePayment`).
- **Locks (C-AUS6).** En toda escritura del cargo, el orden es `Booking FOR UPDATE` → `BookingFee FOR UPDATE` →
  `OnlineCharge`: marcar, cobrar, anular el cobro, perdonar, generar, webhook, reactivar y portal. En el staff, el paso
  del cargo va después de los locks de agenda.
- **Recepción y /sala (C-AUS9).**
  - Chip «Debe $X» desde `getPatientFeeDues(patientIds)`: 1 sentencia, ≤ 200 pacientes, índice parcial
    `BookingFee_tenantId_patientId_pending_idx`. Está en Recepción (tabla y cards) y en /sala (Lista y Flujo). **Nunca
    en la grilla de `/agenda`.**
  - Al tocarlo se abre el cobro (≤ 10 cargos, con medio de pago, de a uno) en un chunk diferido.
  - «Por cobrar» de Recepción y el panel y el carril de /sala cuentan a quien debe un cargo, una vez por paciente
    (ZB-5). El chip de filtro de la lista de /sala todavía no (ZG-2).
  - `toggleBilling` rechaza **marcar** el copago de un turno con cargo vivo (`copagoHasFee`, +0, sigue en 11/12).
- **Aviso al paciente (C-AUS10).**
  - `bookingPolicyNotice(effective)` es el copy único de plazos, seña y multa **del profesional**.
  - Aparece en el turnero (resumen, con profesional y servicio elegidos), en `/ok` (opt-in `policyNotice`, +1 solo en
    esa página), en el mail de confirmación (+1 declarado, `PATIENT_MAIL_STATEMENTS` 6), en el detalle del portal y en el
    link de gestión.
  - Una multa en % va en pesos cuando el precio es público; si no, «X % del precio de la sesión» (§H-8).
  - Con seña y multa, el aviso dice «Ese cargo incluye la seña: no se suman» (ZB-2). No promete la seña en un servicio
    que se reserva sin pago online (ZB-3).
- **Plata (C-AUS5).** El ingreso es la plata y entra una sola vez:
  - a mano: por la rama manual nueva de Caja = Ingresos = Reportes (nota en ADR-033);
  - por MP: por la rama online que ya existía;
  - cubierto por lo pagado: 0 plata nueva, porque ya contó al acreditarse.
  - Un cargo **nunca** toca `copagoCents`, `paymentStatus`, `copagoPaidAt` ni el saldo del plan (desde CF6b, el de un
    turno de plan suma aparte a «Debe del plan», `feesOwedCents`, sin tocar «Falta pagar»). La fila es la
    instantánea `BookingFee.practitionerId`: si se reasigna un turno cerrado con cargo, el copago y el cargo quedan en
    filas distintas (AUS-$-H4).
- **4B de F2 dentro de M33 (C-4B, E3, D-4B-1..9).**
  - `Booking.copagoInsurerAt/ById/Cents` («A cargo de la OS» y el copago que tomó la OS) e `insurerPaidCents` (lo que
    pagó de verdad).
  - El backfill sale del audit de 3A y se calcula en una tabla temporal antes de tomar `Booking`.
  - «Pasar a la OS» (3A) escribe además la marca. Lo hace quien cobra (P1 a) y exige una OS del catálogo con arancel > 0
    (P2 a).
  - «Confirmar pago de la obra social» (`billing.manage`, `components/billing/insurer-confirm-modal.tsx`, en el drawer
    con «Lo cubre la obra social» y en Facturación) pide **cuánto pagó**. El sugerido es arancel vigente +
    `copagoInsurerCents` (P4), con el hint «Esperado $X: …».
  - Si la OS pagó menos, propone tildado «Cobrar la diferencia al paciente ($D)» (P3 b, §H-9), que escribe `copagoCents
    = D` en la misma tx. Sin tilde, confirmar recorta una diferencia anterior que ya excede lo esperado, y nunca suma
    deuda (ZA-2, `insurerPendingDifferenceTrim`).
  - El toggle viejo rechaza confirmar un turno con la marca (W1-REV-1).
  - Desconfirmar limpia los dos campos y no revierte D (pregunta abierta, AUS-4BK-H2).
  - Volver al paciente antes del pago de la OS limpia la marca; después, la conserva (D-4B-9).
  - Caja, Ingresos y Reportes cuentan la OS como `COALESCE(insurerPaidCents, arancel resuelto)`
    (`insurerCollectedCentsSql`). Lo confirmado antes de M33 sigue con el arancel resuelto al leer (D-4B-8).
    `lib/copago.ts` y `lib/copago-owed.ts` no cambian.
  - Actions `setBookingInsurerPaidAmount` y `getInsurerPaidProposal`, con el audit `booking.insurer_paid` (payload con
    ids y centavos).
- **Reportes+ (C-REP+, enmienda de C-REP2 y C-REP7; E5: sin tx nueva).**
  - (a) suma columnas a la sentencia de señas (+0): cargos generados, cobrados (a mano / MP / con seña), perdonados y
    pendientes. Es un **desglose que no suma al total**.
  - (b) suma conteos y **cancelaciones tardías** (+0):
    - cuenta CANCELLED con `cancelledAt` y `cancelSource` fuera de BLOCK, PLAN, ARCHIVE y HOLD_LAPSED;
    - mide «tarde» contra el plazo efectivo **actual** de cada profesional, por el día AR del turno (REP+S-H5);
    - UNKNOWN cuenta como cancelación del consultorio (D-AUS-21);
    - un reprogramado tarde no cuenta (REP+K-H4);
    - leyenda «Se registran desde <min(cancelledAt)>» (D-AUS-20).
  - (d) suma **una** sentencia: cargos pendientes por antigüedad, con el corte de 12 meses de los copagos (3 → 4
    sentencias, REP+K-H6). «Pendiente de la OS» suma `copagoInsurerCents`.
  - Paridad Σ (a) = Caja = Ingresos, con los cargos y sin archivados.
  - El Profesional ve solo su plata y sus cargos (W3-REV-2). Los conteos de (b), tardías incluidas, siguen la regla de
    BC1 (ZA-7). La Secretaria ve conteos sin montos.
  - El Excel suma las mismas filas (`moneyFeeXlsxRows`, `bookingsPlusXlsxRows`, `receivablesFeeXlsxRows`).

**Descartados.**
- Enums nuevos: los motivos y estados son TEXT + CHECK, porque ADD VALUE no corre en una tx.
- Guardar el estado previo del turno: «Generar» usa la huella del turnero.
- Un confirm de 3 vías en el diálogo del cargo (cerrar = «No cobrar», §G-8).
- Saldo a favor con el sobrante de la seña.
- Reintegro automático del pago duplicado de un cargo ya saldado.
- `Booking_reject_import_undone` y el guard del autor clínico dentro de M33 (§H-1 y §H-2: bloques listos para una
  M33b si Martin los pide).
- Sacar a los archivados de Caja e Inicio (§H-10: solo Reportes los saca).
- Un historial de versiones de la multa en la UI (AUS-U3-H4): entró en CF6a («Ver cambios», C-MH1..3; ver «CF6a»).

**Consecuencias.**
- La regla del portal que entregó PP cambia: «Avisar que no puedo ir» queda solo para los turnos de plan (enmienda de
  ADR-044). El mensaje a TMP va después del push ([RUNBOOK «M33 en prod»](MIGRACIONES-RUNBOOK.md)).
- La seña por profesional cambia `PENDING` y la capacidad de 15 min de la pasarela para esos turnos: un consultorio en OFF
  con un profesional en REQUIRED cobra (`[AUS-POL10]`).
- Las tardías se cuentan solo desde el deploy.
- **D-AUS-18 (ZA-3):** si la seña que consumió un cargo se reintegra por el panel de MP, Caja baja y el cargo sigue
  cubierto. Caja, Ingresos y Reportes siguen iguales entre sí. El aviso dice cómo salir: perdonar y «Generar cargo»
  de nuevo, dentro de los 30 días. **Enmienda CZ:** además de la campana, la sección del cargo dice «La seña de $X se
  reintegró desde Mercado Pago el dd/mm: el cargo no cambió.» (`depositRefundedAt` / `depositRefundedCents` =
  `LEAST(Σ reintegrado después del cargo, depositAppliedCents)`, del cargo vivo, en la misma sentencia).
- **Enmiendas CZ de plata y portal (decisión 8 y backlog de BC3).**
  - **ZB-13:** el Inicio del portal dice «Tenés un cargo pendiente de $X para pagar.» con link a Pagos. `feeDueCents` =
    Σ de lo que se debe de los cargos PENDING propios del consultorio (+1 sentencia, por el índice parcial de PENDING,
    `tenantId` + `patientId` a mano en el canal service), **aparte** de `dueCents`: el estado de cuenta no suma cargos
    (C-AUS5), así que no hay doble conteo. Inicio = Pagos (salvo con más de 20 cargos pendientes, ZA-3 de CZ).
  - **ZB-4/22:** `PortalBookingDetailDTO.fee: { kind; amountCents; status; owedCents } | null` desde `loadMoney` (+1
    en paralelo solo con el turno cancelado o ausente): después de recargar, el turno sigue diciendo la pérdida con el
    mismo copy de «Cancelar igual», también en la vista del invitado. No repite cuánto de la seña quedó retenido
    (CZ-$U-H2).
  - **ZG-2 (3) y (4):** WhatsApp con formato (`formatArPhone`, `lib/phone-format.ts`) y el chip «Por cobrar» de la
    lista de /sala cuenta los cargos con la lógica de `cashWithFees` (un turno con copago y cargo cuenta una vez).
- El rollback del código es seguro: el código viejo estampa `UNKNOWN`, no lee lo nuevo y el guard nuevo acepta todo lo que
  aceptaba el de M28. No ve los cargos, los plazos ni la seña por profesional, ni la marca 4B.
- Presupuestos: `/agenda` 179,7/180, sin nada nuevo en su first load (hook, chip, sección y modales van en chunks
  diferidos); `/reportes` 140,9/141; `toggleBilling` 11/12; Configuración +1 declarada (E15); `getPublicClinic` +1 sin
  MP y +0 con MP (E15).

### Módulos nuevos de BC3

| Módulo | Qué es |
| --- | --- |
| `lib/booking-policy-{types,logic,internal}.ts` | Resolver único de plazos, seña y multa efectivos y `bookingPolicyNotice` (C-AUS1, C-AUS10) |
| `lib/absence-fee-rules{,-internal}.ts` · `lib/practitioner-booking-policy{,-types}.ts` | Configuración: multa versionada y override por profesional |
| `lib/absence-fee-logic.ts` · `lib/booking-fees-types.ts` · `lib/booking-close-logic.ts` | Núcleo puro: versión que rige, monto, la mayor, `feePrompt`, rastro y copy `BOOKING_FEE_COPY` |
| `lib/booking-fees{,-internal}.ts` | Acciones del cargo (cobrar, anular, perdonar, generar, reenviar, deudas) y `createFeeInTx` / `quoteFeeInTx` |
| `lib/booking-fee-message-logic.ts` · `lib/email/templates-fees.ts` | WhatsApp de la tardía sin penalidad y mail del cargo, sin PHI |
| `lib/booking-insurer-paid{,-logic}.ts` | 4B: confirmar la OS con monto, diferencia y recorte |
| `lib/reports/report-fees-sql.ts` | Fragmentos de Reportes+ (tardías, cargos en (a), (b) y (d)) |
| `lib/window-duration.ts` | «24 h» sin arrastrar el copy del portal (AUS-PERF-2) |
| `hooks/use-booking-close.ts` · `components/agenda/booking-drawer/{fee-prompt-copy.ts,fee-section.tsx}` | Pregunta del cargo y sección del cargo del drawer (diferida) |
| `components/agenda/reception/fee-due-chip.tsx` · `components/billing/fee-collect-modal.tsx` · `components/sala/desk/desk-fee-cash.ts` | Chip «Debe $X», cobro diferido y «Por cobrar» de /sala |
| `components/billing/insurer-confirm-modal.tsx` | Modal «Confirmar pago de la obra social» (4B) |
| `components/configuracion/panels/{absence-fee-card,practitioner-policy-editor}.tsx` | «Cargo por ausencia» y «Por profesional» en Configuración y «Mi agenda» |
| `tests/integration/aus-*.test.ts` · `tests/e2e/aus-{staff,portal,4b}.spec.ts` | M33, núcleo, plata, carreras, portal, MP, 4B, Reportes+, ZA y E2E |

## BC4 (14-nov-2026): Archivados («en la app nada se borra en duro»)

> En prod desde el 16-nov (push único M25…M33b).

Bloque C, tanda BC4 (plan §34.8 y §34.9, `wip-20/anexo-bloque-c-archivados.md`). Rama `dev-bloque-c`: `b1ca7f9` (W0,
**M34** `bc_archivados` + **M35** `bc_archivados_unicos`) → `3e7429e` (W1, núcleo) → `b0daf16` (W2, server por área) →
`211dc02` (W3, UI) → W4 (E2E y perf) + Z (ZA, ZB, ZF1, ZF2, ZG y DOC), sin commit al escribir esto, **sin push**. Con BC4
el **Bloque C queda completo** en `dev-bloque-c`. El diseño tiene el SQL literal, los contratos C-ARC1..12 (literales), los
defaults D-ARC-1..25, los riesgos §G y las preguntas §H: `wip-20/bc-design-arc.md`. Los hallazgos, los defaults y las
decisiones abiertas están en AUDIT [«Ronda BC4»](AUDIT.md#ronda-bc4).

### ADR-050 — Archivados (status: ACCEPTED, BC4, 14-nov-2026)

**Contexto.** Decisión de Martin (§34.8): **en la app nada se elimina en forma definitiva**. Hasta BC3, «Eliminar» borraba
en duro turnos, archivos, servicios, obras sociales, diagnósticos propios, plantillas, excepciones, miembros del equipo y,
en el portal, la cuenta del paciente quedaba como un pedido a soporte (G3 / D-PP-20). Prod está viva: un borrado por error
de la Secretaria no se puede deshacer y la HC tiene que conservarse (Ley 26.529).

**Decisión.**
- **Helper único (C-ARC1).** `lib/archive-types.ts` (client-safe: `ARCHIVE_KINDS` con 11 tipos, zod `ArchiveRef`,
  `ArchiveAuditPayload` `.strict()`, DTO `ArchivedRow`), `lib/archive-copy.ts` (`ARCHIVE_COPY`, sin imports, para que la UI
  no arrastre zod: W3-REV-1 / INT-W3-H1), `lib/archive-logic.ts` (gates y `restoreConflictCopy`, puros),
  `lib/archive-internal.ts` (`server-only`: `archiveStamp`, `restoreStamp`, `auditArchiveInTx`, `archivePageSql`,
  `archiveAreaFor`) y `lib/archive.ts` (`"use server"`: `getArchivedSummary`, `listArchived`, `restoreArchived`). Cada tipo
  tiene su área en `lib/archived/<kind>.ts` (`countSql`, `listInTx`, `restore`).
  - Archivar y restaurar escriben **solo** con `archiveStamp`/`restoreStamp`, auditan con `auditArchiveInTx` en la misma
    tx y llevan CAS (`updatedAt`, o `archivedAt IS NULL` / `= expectedArchivedAt`). Un CAS con 0 filas es «no
    encontrado», nunca «ok» (W0-REV-2: bajo `kinesoft_app` una fila ajena da 0 filas sin error).
  - Restaurar limpia `archivedAt`, `archivedByUserId` y `archivedReason` en el **mismo** UPDATE.
  - Las áreas se cargan con `import()` en `archiveAreaFor(kind)`: el núcleo no importa estático a sus áreas (el ciclo
    colgaba la suite unit y dejaba `AREAS.<kind>` en `undefined`, W2-REV-1 / INT-W2-H5).
  - Desvíos del literal a favor del contrato (ARC-K-H5): `auditArchiveInTx` recibe además `tenantId` y `actorId` (el audit
    de Plataforma no tiene Actor de consultorio) y el payload suma `count`, `patientId`, `practitionerId`, `groupId` y
    `userId`. Una clave con texto libre tira en la tx y revierte la escritura.
- **Permisos por rol y por tipo (C-ARC2).** Ver y restaurar = el mismo gate que archivar, re-chequeado en la tx
  (`archiveScopeFor`). Turnos: `agenda.operateAll` todos, si no los propios con `full` (cambia permisos: **la Secretaria
  archiva** y un profesional ya no archiva turnos de colegas, ARC-BK-H3). Archivos: autor o custodio vivo; el Titular
  **no** ve archivos ajenos (C-HCR2). Servicios: `tenant.admin` o los propios. Obras sociales: `tenant.admin`. Excepciones:
  `schedule.configure` (el gate real; C-ARC2 decía `tenant.admin`, ARC-K-H2) o las propias. Equipo: `requireTeamManager`.
  Ejercicios propios: el gate de `archiveOwnExercise` (en BC4 sin autor, ARC-K-H3; desde CF6a, C-EJP9: `all` para
  Titular y Co-titular, `own` para el Profesional, y restaura solo el autor). Cuentas de pacientes: solo Plataforma
  (`requirePlatformAdmin("user.disable")`, con step-up). Facturación no ve la pestaña. **Soporte: solo lectura** en
  Archivados y sin archivar servicios, obras sociales ni excepciones (los `archive*` no son support-writable); sí archiva
  miembros (`archiveMember` está en `SUPPORT_WRITABLE_ACTIONS`, ZA-7). Decide Martin.
- **Vista (C-ARC3).** Pestaña «Archivados» en Configuración (`?tab=archivados`, antes de «Soporte»), panel `next/dynamic`
  (+0 sentencias en `/configuracion`): `getArchivedSummary` = 1 tx y 1 sentencia (`UNION ALL` de los tipos permitidos),
  cada página de `listArchived` = 1 sentencia, 50 por página, `archivedAt DESC, id DESC`. Chips con contador, «Cargar más»,
  «Archivado el dd/mm por X», [Restaurar] o el motivo del bloqueo debajo de la fila. «Pacientes» es un link a
  `/pacientes?filter=archived` (D-ARC-18). Los archivos también se ven al pie de Archivos del perfil y los ejercicios
  compartidos revocados en «Compartidos antes». Restaurar a alguien del equipo pide confirm (ZB-9); el resto, no.
- **Archivado = apagado (C-ARC4).**
  - Turnos: `lib/booking-visibility.ts` (`notLapsedPublicHoldWhere` / `…Sql`, alias `bookingVisibleWhere` /
    `bookingVisibleSql`) suma `archivedAt IS NULL`: los 18 lectores de prod que lo usan (agenda, Mes, ficha, portal,
    búsqueda, export de turnos, Reportes, **Inicio**) excluyen archivados sin tocarse. Abrir por id un archivado (drawer,
    `.ics`, link) da «Este turno está en Archivados» (al paciente, «Este turno fue cancelado.», ARC-BK-H6); toda escritura
    sobre un archivado se rechaza (alta, edición, Recepción, `toggleBilling`, 4B `confirmInsurerPaidInTx`: ZA-2).
  - Las CHECK de M34 garantizan turno ⇒ CANCELLED, obra social ⇒ inactiva, miembro y cuenta ⇒ deshabilitados.
  - Servicios, condiciones, excepciones y archivos filtran `archivedAt: null` en cada lector de §0.4 del diseño;
    `agenda-page-loader` carga todos los servicios y marca `archived` (si no, la agenda pintaría turnos sin nombre). Toda
    alta (turno, turnero, plan, plantilla, servicio del profesional) rechaza un servicio archivado
    (`ARCHIVE_COPY.serviceArchived`); mover o re-planificar un plan que ya lo tenía sigue andando (D-ARC-7).
  - El export completo **incluye** los archivados con `archivedAt` / `archivedByUserId` y el rastro del portal
    (`Patient.portalUnlinkedUserId`, pregunta abierta ARC-FILE-H3).
- **Únicos parciales (M35).** El DNI crudo (`Patient_tenantId_documentId_live_key`), el nombre de la obra social
  (`Insurer_tenantId_name_live_key`) y las dos claves de `ScheduleException` (`…_practitionerId_date_live_key`,
  `…_tenantId_date_tenantwide_live_key`) pasan a **parciales de vivos** (`WHERE "archivedAt" IS NULL`): un archivado no
  ocupa la clave. Quedan **totales** `Membership_userId_tenantId_key` (reinvitar reusa la fila) y `UserProfile_email_key`
  (D-ARC-16). De una vía: apenas un archivado repita la clave de un vivo, los totales no se pueden recrear.
- **Restaurar con choques (C-ARC5).** Siempre copy, nunca 500: DNI, nombre de obra social, diagnóstico propio, excepción
  del mismo día, vencido («Ya pasó: no hace falta restaurarlo.»), equipo sin lugar (`checkSeatForJoinInTx`), domicilio
  principal (baja el otro en la tx). `mapRestoreConflict` decide por nombre de índice, por `meta.target` (también el de
  expresión `lower(btrim(title))` del owner, W2-REV-5) o, bajo `kinesoft_app` sin target, por el tipo que se restaura. Alta
  de una obra social con el nombre de una archivada (y sin viva homónima, ZB-3): «Ya existe en Archivados: restaurala» con
  [Restaurar].
- **Turnos (C-ARC10).** `archiveBooking` reemplaza a `deleteBooking` con las mismas guardas (plan, evolución, cobro online,
  cargo, pago, copago u OS cobrados: un turno archivable nunca tiene plata, así la paridad de §A-16 se mantiene). Un turno
  vivo (todo lo que no estaba CANCELLED) pasa a **CANCELLED con `cancelSource = 'ARCHIVE'`** en el MISMO UPDATE que
  `archivedAt` (lo permite `Booking_close_trail_check` de M33): nunca genera cargo ni cuenta como tardía, y sale el
  `notify: "cancelled"` de siempre. Restaurar deja el turno CANCELLED («Quedó cancelado: si hace falta, reactivalo desde la
  agenda.», ZB-2); reactivarlo es la acción de siempre. Sentencias: 7 contra las 11 del `deleteBooking` de antes (C-ARC10
  pedía +0). En `/agenda` el toast no trae [Deshacer] (bundle, D-ARC-22); en el perfil sí, solo para un turno que ya estaba
  cancelado (archivar uno vivo cancela y avisa: [Deshacer] no lo deshace, ZB-1 / ZF2-D1).
- **Archivos sin tocar el bucket (C-ARC9).** Archivar nunca llama a `storageRemove`: el objeto queda en el bucket, sin URL
  firmada (`getDownloadUrl` exige `archivedAt: null`) hasta restaurarlo. Un archivo compartido **se puede archivar**: los
  grants quedan vivos pero nadie lo ve mientras está archivado (D-HCR-7 resuelto, D-ARC-5). `storageRemove` del bucket
  `patient-files` queda solo en el rollback del alta y en `discardObject` (`[ARC-G4a/4b]`); el barrido del cron solo toca
  `pending/`.
- **Equipo (C-ARC11).** `archiveMemberInTx` reemplaza a `removeMemberInTx`: `archivedAt` + `disabledAt` +
  `disabledReason='MANUAL'` (subir de plan no la reactiva) + `grantCoOwner=false`, cierra el reparto, anula las invitaciones
  pendientes a ese email (ARC-TEAM-H4) y el Titular nunca se archiva. `restoreMemberInTx`: cupo, usuario no deshabilitado en
  Plataforma, rol de antes **sin** «Co-titular» ni delegaciones, corta la custodia de su HC. La reinvitación limpia
  `archivedAt` en el mismo update. Quitar desde Plataforma archiva; desde CF6a Plataforma también **restaura**
  (`platformRestoreMember`, C-RM1..5, ARC-TEAM-H7 cerrado; ver «CF6a»).
- **Cuenta del paciente (C-ARC8).** `lib/patient-account-archive-internal.ts` (canal service, userId **de la sesión**).
  «Eliminar mi cuenta» (la fila conserva ese nombre por las instrucciones de Meta) hace la baja **en el acto**: archiva
  `UserProfile` (`portal_self`, deshabilitada), `PatientUserProfile` y los domicilios vivos (`account`); desvincula cada
  ficha con rastro (`portalUnlinkedUserId/At` + audit con el `userId`); borra los push (allowlist: dispositivos). Después
  del commit: ban de Auth, revocación global de sesiones por la API admin (`authAdmin().signOut(jwt, "global")`, que no
  toca cookies: ZA-5), y mail. La sesión de este navegador la cierra «Ir al inicio» (cerrarla dentro de la action hacía que
  Next re-renderizara la ruta y el paciente cayera en el ingreso sin ver el aviso: ARC-E2E-H1). Si la cuenta es del equipo
  de algún consultorio o superadmin, se rechaza. **La restaura solo Plataforma** a pedido («Restaurar cuenta», con 2FA):
  devuelve los domicilios `account`, re-vincula las fichas vivas sin otra ficha de la cuenta en ese consultorio y devuelve
  `{ relinked, skipped }`. Las fichas clínicas quedan en cada consultorio. `setPlatformUserDisabled(false)` rechaza una
  cuenta archivada y, al habilitar, corta la custodia de su HC donde atiende (HCR-ZF1-H1 cerrado). Domicilios quitados:
  «Domicilios quitados» en Ajustes del portal con [Restaurar].
- **Guard estático (C-ARC6).** `tests/unit/arc-no-hard-delete.test.ts` escanea `lib/`, `app/` y `components/` sin
  comentarios y por **nombre de modelo** (sale de `schema.prisma`): cero `.delete(` / `.deleteMany(` sobre los modelos
  archivables, también anidados (`deleteMany: {…}`, `[ARC-G6]`); allowlist exacta `(archivo, modelo, motivo, n)` con
  ratchet (no crece sin cambiar el test); `DELETE FROM` crudo solo para `"PortalOtpChallenge"`; `storageRemove` de
  `patient-files` solo en el alta y `discardObject`; ningún export `delete*` de los tipos archivables ni `removeMemberInTx`
  (`[ARC-G5]`, desde ZF1). Residual documentado: un delegado en variable o `tx[model]` no se detecta (W1-REV-2).
  - **Allowlist (internos con motivo):** los reemplazos por edición (cobertura, contacto de emergencia, horario semanal,
    especialidades, plan de diagnóstico), `sessionExercise` de `lib/sessions.ts` (quitar o sustituir **sin registro**;
    con nota o estado ≠ PENDING se rechaza con «Este ejercicio tiene registro: marcalo con Skip y agregá el nuevo», y el
    borrado lleva la precondición en el WHERE contra la carrera: ZA-1), `pushSubscription` ×3 de
    `lib/web-push-internal.ts` (incluido el tope de dispositivos `:256`, ARC-G-H4), `exerciseImage` (reemplazo de asset),
    Media y Categorías de Plataforma (`lib/tags-admin.ts`, `lib/exercise-media.ts`; D-ARC-19) y las purgas que ya
    existían. Fuera del guard: `authAdmin().deleteUser` de reparación y compensación (ARC-G-H6).
- **Retención: nunca se purga lo archivado (D-ARC-13).** Siguen solo las purgas que ya existían: OTP a los 2 días, PHI del
  import a NULL, `pending/` de storage, credenciales de MP vencidas, push 404/410. Los objetos de archivos archivados se
  quedan en el bucket. Supresión (§H-3, regla de Martin del 15-nov): se borra solo a pedido expreso del paciente; si no, se
  guarda siempre. La función está desde CF6c: ADR-054 (único módulo que borra, con su bloque en C-ARC6).
- **Audit (C-ARC7).** `<entidad>.archive` / `.restore` para los 11 tipos, en la tx, con payload de ids, enums y conteos
  (nunca nombre del paciente, del archivo, DNI, servicio, diagnóstico ni texto libre). Se fueron `patientFile.delete` (con
  el nombre del archivo), `planTemplate.delete` y el `byAdmin` de plantillas (ARC-CAT-H4). Cuenta:
  `portal.account.archive` / `.restore` (`UserSecurityEvent`), `patient.portal.unlink { reason, userId }`,
  `patient.portal.relink { userId }`, `platform.user.portal_restore`. El audit de **descarga** de un archivo va con
  `{ patientId }` desde CZ (ARC-FILE-H2).

**Enmiendas que trae BC4.**
- **C-IMP1 (copy del DNI):** «Ya existe un paciente con ese DNI en este consultorio.» (sin «puede estar en Archivados»: los
  archivados ya no chocan). El copy de «Import deshecho» que decía que seguía ocupando el DNI se corrigió (INT-W2-H1).
- **D-IMP-5 cerrado:** el DNI crudo total pasó a parcial de vivos en M35 (no se borró). Para dos vivos casi siempre salta
  el normalizado de M30 (más viejo); el crudo solo con textos que normalizan a NULL (ARC-MIG-H3).
- **D-REP-3 y C-REP4 punto 3:** «el turno borrado desaparece de Reportes» pasa a «**el turno archivado no cuenta**»; entra
  solo, por `notLapsedPublicHoldSql` dentro de `reportBookingBaseSql` (D-ARC-23). Caja e Inicio siguen contando a los
  pacientes archivados (DEC-REP-1); Inicio deja de listar **turnos** archivados (ARC-VIS-H3, coherente: ya excluía
  cancelados).
- **D-HCR-7 resuelto:** un archivo compartido se archiva (antes: «Se compartió: queda en la historia clínica»).
- **HCR-ZF1-H1 cerrado:** habilitar un usuario desde Plataforma corta la custodia de su HC.
- **G3 / D-PP-20:** «Eliminar mi cuenta» deja de ser un pedido a soporte: la baja es inmediata, la cuenta queda archivada
  y la recupera Plataforma. `/privacidad#eliminar-cuenta` cambió de texto **sin subir `LEGAL_VERSION`** (ARC-U-PORT-H3;
  Martin confirmó el 15-nov no subirla).
- **C-BO4 acotado:** soporte ya no archiva servicios, obras sociales ni excepciones (W3-REV-7 / ZF1-H1) y, desde CZ,
  tampoco miembros.

**Enmiendas de CZ (15-nov).**
- **M33b (§H-1 de BC3, ZA-2 / REP-PERF-1 de BC1).** Trigger `Booking_reject_import_undone` (BEFORE INSERT OR UPDATE OF
  `patientId`, `WHEN (NEW."patientId" IS NOT NULL)`): lee `Patient.archivedReason` `FOR KEY SHARE` (serializa con
  «Deshacer importación», que toma la ficha `FOR UPDATE`) y si es `import_undo` tira P0001 con HINT
  `kinesoft:import-undone`. Cubre por construcción staff, Planes, turnero y portal. La app lo traduce con
  `importUndoneDbRejection` (`lib/booking-import-undone.ts`, hoja): agenda y Planes «Ese paciente está en Archivados
  (importación deshecha). Restauralo antes de darle un turno.»; el turnero, el genérico (sin oráculo de DNI). Es el
  tercer trigger de `Booking`. Más el índice `PatientImportRow("batchId","resultPatientId")`. No mira la reactivación
  de un turno cancelado: eso lo cerró CF6a (ZA-1 de CZ: M36 + la relectura de la app; ver «CF6a»).
- **Autor clínico inmutable (M33b, §H-2):** ver la enmienda de ADR-046.
- **Servicio archivado solo para reprogramar (ZA-8 de BC4, decisión del 15-nov).** `listAvailableSlots` y
  `suggestNextFreeSlot` rechazan un servicio archivado salvo que venga el turno a reprogramar (`bookingId` /
  `excludeBookingId`) de este consultorio y con ese mismo servicio. En el modal la opción se ve «<Servicio> ·
  archivado». La reprogramación del portal no cambia. Costo: +0 en la grilla (`archivedAt` va en la sentencia de
  `checkTenantIds`), +1 solo con servicio archivado y turno; `suggestNextFreeSlot` con `excludeBookingId` +1 (W1-REV-3).

**Consecuencias.**
- M34 es aditiva (25 columnas NULL + 7 CHECK); M35 **no** (4 `DROP INDEX`, aprobados en §34.8). Van juntas, después de
  M33, fuera del horario del turnero y con `pre.M35.collisions` = 0; si M35 cae por lock, M34 queda y se reintenta sola
  ([RUNBOOK «M34+M35 en prod»](MIGRACIONES-RUNBOOK.md)).
- **Sin trigger de DELETE en la base en BC4** (D-ARC-20): el código viejo borra el objeto de storage antes del DELETE, y con
  un trigger aplicado antes del push un «Eliminar» en esa ventana perdería el estudio. `PatientFile_no_hard_delete`
  (reusa `pp_no_hard_delete()`) iba en la primera migración **después** del deploy de BC4 (§H-2): **cumplido en M36**
  (CF6a, ver «CF6a»).
- Rollback de código seguro: el código viejo ve los archivados como cancelados, inactivas o suspendidos; solo da 23514 si
  reactiva, activa o reinvita algo que el código nuevo ya archivó (§G-6). Un rollback vuelve a borrar en duro.
- Los objetos de archivos archivados se acumulan en el bucket (costo bajo, ROADMAP lo anota).
- Presupuestos: `/agenda` 179,8/180 (cero código de BC4 en su first load: el panel y el drawer son diferidos), `/reportes`
  141,0/141, portal 115,6/125, `/onboarding` 151/160, `/configuracion` 146,2 con el panel en un chunk diferido de 10,2 kB.
  Sin índice nuevo en `Booking`: la lista de turnos archivados con 50.000 turnos y 5.000 archivados da 12-15 ms
  (ARC-PERF-4, §H-7 cerrada en «no»).

### Módulos nuevos de BC4

| Módulo | Qué es |
| --- | --- |
| `lib/archive-{types,copy,logic,internal}.ts` · `lib/archive.ts` | Núcleo: tipos y zod, copy sin imports, gates y choques puros, sellos y audit, actions de la pestaña (C-ARC1) |
| `lib/archived/{booking,patient-file,service,insurer,condition,tenant-diagnosis,plan-template,own-exercise,schedule-exception,time-block,membership}.ts` | Un área por tipo: conteo, página y restaurar con su gate |
| `lib/booking-visibility.ts` (enmendado) | `archivedAt IS NULL` para todos los lectores de turnos (C-ARC4 a) |
| `lib/patient-account-archive-internal.ts` | Baja y restauración de la cuenta del paciente (C-ARC8) |
| `components/configuracion/panels/archivados-{panel,logic}.ts*` · `archivados.module.css` | Pestaña «Archivados» (diferida) |
| `components/portal/profile/archived-addresses.tsx` | «Domicilios quitados» en Ajustes del portal |
| `components/legal/legal-constants.ts` · `components/plataforma/users/use-sync-email.ts` | `PRIVACY_CONTACT_HREF` sin arrastrar la página legal; `useSyncEmail` aparte para que Salud no cargue `user-actions` (ARC-PERF-2) |
| `tests/unit/arc-no-hard-delete.test.ts` · `tests/integration/arc-*.test.ts` · `tests/e2e/arc-archivados.spec.ts` · `tests/perf/arc-archivados.perf.test.ts` | Guard C-ARC6, M34/M35, núcleo, áreas, ataques de ZA, E2E y perf |

## CF6a (17-nov-2026): ejercicios por profesional, guardas, «Restaurar miembro», historial de la multa y cargos por profesional

> En `develop`, **sin push**: `24167af` (Paso 0) · `45e9353` (W0a, **M36**) · `13276e4` (W0b, **M37**) · `4aaee8b` (W1) ·
> `dc6f07a` (W2) · `d0317bd` (W3) · `05884eb` (W4) + Z (ZA, ZB, ZF1, ZF2, ZG y DOC, sin commit al escribir esto). M36 y M37
> están aplicadas solo en el Docker local y salen con el **push único de CF6** al final de CF6c, junto con M38 y M39
> ([RUNBOOK «M36 en prod» y «M37 en prod»](MIGRACIONES-RUNBOOK.md)).

Plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §36 (resumen en el §36 del plan maestro). Diseño con el
SQL literal, los contratos y los defaults D-CF6-A1..A24 en `wip-20/cf6-design-a.md` (§A.1-A.8) y `wip-20/cf6-design-psm.md`
§B.7 (MH, RC, REPM). Hallazgos y decisiones en AUDIT [«Ronda CF6a»](AUDIT.md#ronda-cf6a). Esta sección asienta el diseño
**como quedó**: los contratos con sus enmiendas de la tanda.

### ADR-053 — Ejercicios por profesional: «Solo yo» o «Todo el consultorio» (status: ACCEPTED, CF6a, 17-nov-2026)

**Contexto.** Decisión de Martin del 15-nov (excepción de «lo que puede esperar» de CZ) y del 17-nov (§36.2): al crear un
ejercicio propio se elige quién lo ve; editar, archivar y restaurar es solo de quien lo creó, también para los «Todo el
consultorio»; el Titular y el Co-titular ven todo en solo lectura. Hasta CF6a, cualquier Profesional editaba y archivaba
los propios de todo el consultorio (F1, D-EJ-1) y Archivados no miraba el autor (ARC-K-H3 de BC4).

**Decisión.**
- **Modelo (M37, D-CF6-A8..A10).** `Exercise.audience` `TEXT NOT NULL DEFAULT 'TENANT'` (`'TENANT'` = «Todo el
  consultorio», `'AUTHOR'` = «Solo yo») + CHECK `Exercise_audience_check` (un `AUTHOR` exige consultorio y autor). El autor
  es `createdById`, que `createExercise` escribe desde mayo: sin backfill, sin FK ni índice. Todo lo que existía nace
  `TENANT`. RLS sin cambios: la base no conoce al usuario y prod conecta con BYPASSRLS, así que la visibilidad por usuario
  vive en la app.
- **Viewer (C-EJP1, enmendado).** `lib/plan-gating.ts` arma `ExerciseViewer = { userId, seesAll }` con
  `exerciseViewerOf(actor, member)`: `seesAll` = Titular principal o Co-titular (`isPrincipalOwner` / `isCoOwner`, nunca
  soporte). **Enmienda (W1-REV-3, EJP-K-D1):** `userId` es el del actor **solo si su rol crea** (OWNER / PRACTITIONER);
  ADMIN, Secretaria y Facturación quedan en `NO_VIEWER`, así un ex Profesional que pasó a un rol que no crea no ve sus
  «Solo yo» por `createdById`. `resolveCapabilities(plan, tenantId, vertical?, overrides?, viewer = NO_VIEWER)` mantiene la
  firma de 2 argumentos y el default **cerrado** (sin viewer, los propios visibles son solo `TENANT`). `gatingForActor` lo
  arma con 0 sentencias; `ExerciseCapabilities` suma `viewer` y `viewerKey` (`"all"` | `"u:<userId>"` | `"anon"`).
- **Visibilidad (C-EJP2).** `own(viewer)` = `{ tenantId }` si `seesAll`; con usuario `{ tenantId, OR: [{ audience:
  "TENANT" }, { createdById }] }`; sin usuario `{ tenantId, audience: "TENANT" }`. `assignableExerciseWhere` no cambió: las
  6 escrituras que agregan un ejercicio (sesión, sustituir, compartir, volver a compartir, plan, diagnóstico) heredan la
  visibilidad. Lo ya usado se sigue leyendo **por relación** (sesión, compartidos, portal, `/e/<code>`, firma de imágenes
  del portal y del link; C-EJP10).
- **Autoría (C-EJP3/C-EJP4).** `exerciseManageVerdict(viewer, row, author)` (puro, `lib/exercise-audience.ts`): ok si es
  el autor, o si `seesAll` y el autor ya no administra. «Administra» (`exerciseAuthorStatesInTx`, 1 sentencia sobre
  `Membership`) = membresía viva con rol OWNER / PRACTITIONER; un suspendido sigue siendo autor; sin membresía viva, sin
  autor o con un rol que no crea, el ejercicio pasa a «del consultorio» (D-CF6-A12) y lo administran el Titular y el
  Co-titular. `privateExerciseBlockersInTx` devuelve, para los ids que el viewer no ve, solo el nombre del autor y si
  administra (nunca contenido).
- **Escrituras (C-EJP5, enmendado).** `createExercise` acepta `audience` (default `TENANT`; el autor es `actor.userId`
  después de `canEditOwnExercises`, nunca `viewer.userId`). `updateOwnExercise`, `archiveOwnExercise`, las 4 actions de
  fotos y el `restore` de Archivados suman el veredicto en la tx (+1 sentencia solo para Titular / Co-titular frente a otro
  autor). Quien no ve el ejercicio recibe **la misma respuesta que un id inexistente** en esa action (EJP-IMG-D1: `notOwn`
  en alta y reorden de fotos, `notFound` en borrar y epígrafe); quien lo ve y no es el autor, `notAuthor`. `createdById`
  no se actualiza nunca (guard G5). **Enmienda (INT-W2, W2-REV-2): solo el autor cierra** (`TENANT` → `AUTHOR`): un
  Titular o Co-titular que no es el autor recibe `notAuthor` si el autor administra y `noAuthor` si ya no está; **abrir**
  (`AUTHOR` → `TENANT`) sigue siendo de quien administra. El corte va dentro de la tx, después del veredicto (0 sentencias).
- **Lecturas (C-EJP6, enmendado con números).** `ExerciseRow` suma `audience`, `isMine` y `authorName` (requeridos);
  `authorName` es +1 sentencia solo para quien ve todo y solo si hay `AUTHOR` ajenos. `mineOnly` («Mis ejercicios») e
  `isMine` usan `gate.viewer.userId` (EJP-EX-D1: sin viewer, `mineOnly` da vacío). Las claves de `getExerciseCached` y
  `loadFilterFacets` llevan `gate.viewerKey` (D-CF6-A16). `getExercise` re-chequea la visibilidad sobre la lectura fresca
  antes de firmar imágenes y devuelve `readOnlyReason` (`notAuthor` / `clinicOwned` / `null`, EJP-T-D2). **Excepción
  medida (W2-REV-3, EJP-PERF-1):** el detalle cuesta +1 cuando un Profesional mira un «Todo el consultorio» con autor
  ajeno (9 → 10 sentencias, 2 tx; `[CF6-EJP-PERF2]`), porque `readOnlyReason` distingue `notAuthor` de `clinicOwned`; lo
  propio, lo sin autor y los globales pagan 0. La biblioteca de un Profesional cuesta lo mismo que la del Titular (14 / 4
  en el fixture de volumen; `[CF6-EJP-PERF1]`).
- **Agregar un privado ajeno (C-EJP7).** Las 6 escrituras rechazan como antes, con copy genérico (un id suelto no es
  oráculo). Solo «Volver a compartir» nombra al autor (`privateOf(nombre)` o `privateOrphan`), porque quien lo hace ya ve
  el ejercicio por el compartido (D-CF6-A14; también con un privado archivado, EJP-USE-D1).
- **Plantillas (C-EJP8, enmendado).** El detalle marca el privado ajeno vivo como «Ejercicio privado» con `privateOf`; el
  drawer lo **conserva** al guardar (`savedExerciseIds`) y el server acepta un id no asignable solo si ya estaba en la fila
  (`existingExerciseIds`, lo llena el server; no está en el zod). El motor no lo carga al crear el plan y el prefill avisa
  `privateDropped`. Enmiendas de sesión:
  - EJP-TPL-D1: `privateOf` de un autor que ya no administra = «alguien que ya no está».
  - EJP-TPL-D2: `droppedExercises` ya no cuenta los privados (cada motivo se avisa aparte, sin contar dos veces).
  - EJP-TPL-D3: un privado ajeno **archivado** no lleva `privateOf`: sale «no disponible» y el drawer lo saca.
  - EJP-U3-D1: quitar un privado ajeno pide `useConfirm` (quien no lo ve no lo puede volver a sumar).
  - EJP-U3-D2: aviso del prefill «La plantilla tenía {n} ejercicio(s) privado(s) de {autores}: no se cargó / no se
    cargaron.». La lectura de ids vive en `lib/plan-exercise-refs-internal.ts` (EJP-TPL-H1: fuera de un módulo que
    escribe turnos, por el guard de realtime).
- **Archivados (C-EJP9, enmienda de C-ARC1).** `archiveScopeFor("ownExercise")` = `all` para Titular y Co-titular, `own`
  para el Profesional, `null` para el resto; `blockedReason` «Lo restaura quien lo creó (<nombre>).» (sin autor que
  administre, `ARCHIVE_COPY.forbidden`, EJP-ARC-D1). **Excepción medida al «UNA sentencia» de `ArchiveArea`** (EJP-ARC-H1,
  EJP-PERF-1): `all` = 1 + 1 solo con filas de otro autor; `own` = 1 (`[CF6-EJP-PERF3]`).
- **Export (C-EJP11).** `customExercises` suma `createdById` y `audience`: el export completo del Titular (con step-up) trae
  los «Solo yo» de todos (D-CF6-A21; soporte no los ve).
- **Guard (C-EJP12).** `tests/unit/cf6-exercise-read-guard.test.ts`: toda lectura de `Exercise` en `lib/` y `app/` lleva
  `gate.visibility` / `assignableExerciseWhere(` o está en la allowlist exacta `(archivo, kind, n, motivo)`; lista
  congelada de lecturas por relación; `resolveCapabilities(` con `exerciseViewerOf(` fuera de `plan-gating`; `createdById`
  nunca en un `update`. **Ampliado:** todo `unstable_cache` de `lib/` y `app/` cuyo fetcher use `gate.visibility` o
  `assignableExerciseWhere(` lleva `gate.viewerKey` en la clave (`[CF6-EJP-G4]`, `[CF6-EJP-G4b]`) **y**
  `cacheTags.exercises(` (o `exerciseFacets(`) en sus tags (`[CF6-ZF1-2]`).
- **Catálogo del diagnóstico (ZA-1 de CF6a, cerrado en ZF1).** `diagnosis:catalog` cachea los ejercicios sugeridos
  (slug, nombre y grupo muscular): su clave suma `gate.viewerKey` (W1-REV-2) y sus tags `cacheTags.exercises(tenantId)`,
  así cerrar o archivar un propio vacía también el slot ya lleno de un colega (antes lo seguía sirviendo hasta 1 h). Hoy
  sin efecto en prod: `ConditionExerciseLink` solo lo escribe el seed (`[CF6-ZF1-1]`).
- **UI (C-EJP13, enmendado).**
  - `AudienceField` («¿Quién lo ve?», dos radios nativos) en el alta (arranca en «Todo el consultorio») y en el editor.
    Hints finales (ZB-2): «Lo ve todo el equipo en la biblioteca y lo puede sumar a sus planes.» / «El resto del equipo
    no lo ve en la biblioteca ni lo puede sumar a sus planes. El Titular y el Co-titular lo ven igual.».
  - Pasar a «Solo yo» confirma con `confirmToAuthor` antes de `save.run`; el alta y abrir no confirman (EJP-U1-D2).
  - **`editorAudienceMode` (INT-W3-D1, W3-REV-1):** `author` (los dos radios), `openOnly` (Titular / Co-titular sobre un
    «Solo yo» de un autor que ya no está: «Solo yo» deshabilitado con `hintAuthorLocked`, «Lo eligió quien lo creó, que ya
    no está en el consultorio. Podés pasarlo a «Todo el consultorio»; después no vas a poder volver a «Solo yo».») y
    `hidden` (no autor sobre un «Todo el consultorio»).
  - Chips de la tarjeta y del detalle: «Catálogo», «Mío», «Del consultorio», más «Solo yo» o «Privado de <nombre>»
    (`components/biblioteca/exercise-audience-chips.ts`). **Enmienda CF6d (ZB-4, decisión de Martin del 18-nov,
    QF-UIX):** un «Solo yo» ajeno (lo ven Titular y Co-titular) lleva **un solo chip «Creado por <nombre>»** (key
    `author`, sin «privado»; huérfano: «Creado por alguien que ya no está»), en lugar de los dos de EJP-U2-D1. Las
    plantillas y los errores para quien **no** lo ve (`privateOf`, C-EJP8 / C-EJP14) siguen diciendo «Privado de X»
    (`[CF6D-UIX1]`).
  - Píldoras: «Mis ejercicios» / «Mis maniobras» = `?mine=1` (`mineOnly`), solo si el viewer puede ser autor
    (`Capabilities.canAuthor`, EJP-U2-D2); «Del consultorio» = `?priv=1` (`privateOnly`, el filtro que antes se llamaba
    «Mis ejercicios», EJP-U2-H1).
  - El detalle sin `canEdit` muestra `readOnlyReason` en un `role="note"` y no ofrece «Editar» ni «Agregar fotos».
  - **404 renderizado (EJP-E2E-H1, ZF2):** `/biblioteca/[slug]` con un slug inexistente o un «Solo yo» ajeno **renderiza**
    `WorkspaceNotFound` (`components/layout/workspace-not-found.tsx`, el mismo componente que `app/(app)/not-found.tsx`) en
    vez de tirar `notFound()`. Con `notFound()` dentro del Suspense de `biblioteca/loading.tsx` el error llegaba en el
    stream y el Router tiraba React #310 («Algo salió mal»). Inexistente y privado se ven idénticos (sin oráculo,
    `[CF6-EJP-E2E1b]`, `[CF6-ZF2-1]`). El status ya era 200 (el shell sale antes). `/agenda` no importa nada de esto.
- **Copy (C-EJP14):** literal en `lib/exercise-audience.ts` (`notAuthor`, `clinicOwned`, `privateOf`, `privateOrphan`,
  `noAuthor`, `confirmToAuthor`).

**Descartados.** Columna `scope` con `'OWNER'` o un booleano (D-CF6-A8); FK `NOT VALID` o índice sobre `createdById`
(A9); pasar los NULL al Titular (A10); que `tenant.sensitive` vea todo (A11); bloquear el cambio de audiencia si otros lo
usan (A13); filtrar fuera del cache en vez de `viewerKey` (A16); trigger de autor inmutable (A20, lo cuida el guard G5);
que soporte vea los privados (A21); que Titular y Co-titular editen los `TENANT` ajenos (A24, una línea en C-EJP3); cerrar
el oráculo del slug (ZA-3: un sufijo `-1` solo confirma que el slug existe en algún lado, sin contenido ni autor; aceptado).

**Consecuencias.**
- **El día del deploy cambia quién edita** (mensaje a TMP antes de la ventana): un Profesional deja de editar, archivar y
  cargar fotos en los ejercicios de un colega y en los propios **sin autor** (EJP-IMG-D2, W2-REV-7); el Titular los ve en
  solo lectura salvo los «del consultorio». Nadie deja de ver nada: todo nace `TENANT`.
- **Rollback de código con M37 aplicada:** los «Solo yo» vuelven a verse en todo el consultorio (el código viejo no nombra
  la columna); nadie pierde datos y, al volver a deployar, se ocultan de nuevo (aceptado, RUNBOOK «M37 en prod»).
- Un Titular puede abrir un «Solo yo» huérfano pero no cerrarlo; si el autor vuelve (RM), recupera la autoría
  (`[CF6-RM-S9]`).
- Presupuestos: `/biblioteca` 154,2 kB (+1,3 %), `/biblioteca/[slug]` 143, `/agenda` 179,9/180 sin código de CF6a en su
  first load; `createPlanTemplate` 7 sentencias, `getTemplatePrefill` +2 con un privado ajeno, `createPlan` desde
  plantilla 35 en la tx (≤ 60). Tabla completa en [PERF «CF6a»](PERF.md).

### Enmiendas de CF6a a ADR-048, ADR-049 y ADR-050

- **ADR-048 · historial de la multa (C-MH1..3, decisión del 15-nov sobre AUS-U3-H4).**
  - `getAbsenceFeeRuleHistory({ practitionerId | null })`: una sola sentencia (`UNION ALL` de dos brazos) y solo al
    abrir. **Enmienda C-MH1 (MH-S-H1, W1-REV-4): «últimas 30» por alcance:** con un profesional vienen hasta 30 suyas +
    30 del consultorio (cada brazo con `LIMIT 31`; el 31 solo prende `truncated`), así 30 cambios del consultorio no
    tapan los del profesional.
  - Gate (C-MH2): `tenant.sensitive` para cualquier alcance; el propio profesional para el suyo. Sin `tenant.sensitive`
    los nombres de las versiones del consultorio salen anulados **en el SQL**. Quien no es miembro sale «Soporte»; un
    miembro archivado o suspendido conserva su nombre (MH-S-H2).
  - «Vigente» se marca por `rulingId`, no por `effectiveTo` (con regla propia hay dos abiertas, MH-S-H3); una versión de
    duración cero se muestra con borde punteado y «No llegó a aplicarse a ningún turno.» (MH-S-H4, ZB-9 c).
  - UI (C-MH3): «Ver cambios» dentro de `AbsenceFeeEditor` (Configuración, drawer del profesional y «Mi agenda»), lista
    **en línea**, no en Drawer (MH-U-D1); chunk por `import()` al tocar, así no hay pedido ni chunk hasta abrir (MH-U-D2);
    con el chunk caído, «Probar de nuevo» (ZB-8); resumen de cada versión sin el plazo de esa época (MH-U-D3). **Enmienda
    C-MH3 (W3-REV-4):** las fechas usan `formatDateAR` de `lib/format.ts` (fija `timeZone` AR), no `lib/datetime-ar.ts`.
    El loader de Configuración no cambió (`[AUS-U3-6]`, `[PF2-d]` y `[CF6-EJP-PERF5]`: 0 sentencias del historial).
- **ADR-048 y ADR-049 · cargos por profesional en Reportes (C-RC1..4, AUS-U3-H4 / REP+U-H4).**
  - **C-RC1 (a), como quedó (RC-S-H1):** la columna `json` de la sentencia de señas pasó de un objeto a un **array por
    profesional** (`json_agg` sobre `BookingFee` ∪ `OnlineCharge`, `pid`, nombre y las cinco cifras generados / a mano /
    MP / con la seña / perdonados, cada una `{ count, cents }`; `'[]'` sin cargos). +0 sentencias (`[CF6-RC-S4]`: (a) en
    1 tx / 4). El total es Σ filas por construcción (`sumFeeMoney`) y `projectFeeMoney` re-proyecta al alcance (doble
    barrera). Es un desglose: no suma a «Cobrado» ni al total (C-REP2).
  - **Columna B20 «Cargos cobrados»** (a mano + MP) en la tabla «Por profesional» de (a), visible solo si alguna fila
    tiene > 0, con la aclaración «Los cargos cobrados (a mano y por Mercado Pago) ya están dentro de «Cobrado».» (RC-U-D1).
    Un profesional con cargos pero sin plata en el período no tiene fila en (a): sí en el desglose y en el Excel (RC-S-H3).
  - **C-RC2 (b):** columna «Cargos» en «Turnos por profesional» con `feeCountsSentence` («3 generados · 2 cobrados»), solo
    si alguien tiene; celda vacía para quien no (RC-U-D2), escondida en la tarjeta apilada a 390 (ZB-10).
  - **C-RC3:** el Profesional ve solo lo suyo; con `?pro`, esa fila; la Secretaria ve los conteos de (b) y nunca (a).
  - **C-RC4 (RC-S-H2):** el Excel suma, después de las 5 filas del total, 5 filas por profesional (sección «Cargos por
    ausencia · <nombre>»). Sumar la columna «Importe» entera cuenta los cargos dos veces (W2-REV-6, ya estaba el aviso).
    `[REP-B1]` y `[REP-Q5]` no se movieron.
  - **C-REPM1:** «Reportes de ingresos, turnos y pacientes, exportables a Excel» entra en `MODULE_BULLETS` después del de
    cobros; Individual Kine queda en 8 bullets (= `MAX_FEATURE_BULLETS`).
- **ADR-050 · M36 (D-ARC-20 cumplido y ZA-1 de CZ).**
  - Trigger **`PatientFile_no_hard_delete`** (`BEFORE DELETE`, reusa `pp_no_hard_delete()` de M27 sin tocarla): un
    `DELETE` directo da P0001 también al owner; la cascada desde `Patient` pasa (`pg_trigger_depth() > 1`). Con el guard
    C-ARC6 en la app y el trigger en la base, `PatientFile` no se borra en duro por ningún camino.
  - Función **`booking_reject_import_undone_reopen()`** (INVOKER, `search_path` fijo) + trigger
    `Booking_reject_import_undone_reopen` (`BEFORE UPDATE OF "status"`, WHEN de reapertura): reabrir un turno CANCELLED /
    NO_SHOW de un «Import deshecho» da P0001 `import-undone`; lee la ficha `FOR KEY SHARE`. Es el **cuarto** trigger de
    `Booking`; M33b no se editó. `lib/booking-import-undone.ts` dice que el texto `import-undone` lo levantan las dos
    funciones con el mismo mapeo (ZA-4).
  - **En la app (C-CZP1..3):** al reactivar un CANCELLED, `applyBookingUpdateInTx` relee el motivo plegado al advisory de
    agenda (`lockAgendaKeysReadingImportUndone`, 0 sentencias; `[CF6-CZP-BK2]` fija 25) y rechaza **antes** de escribir;
    `createBooking` relee el paciente de la fila; «Deshacer Ausente» en Recepción mapea el P0001 al copy (antes, 500). Ni
    `sessions.ts` ni `plans-move-internal.ts` reabren (patch solo `scheduledFor`, CZP-BK-H1).
  - **Plan para un archivado (C-CZP4, CZ-MIG-H5 cerrado).** `createPlanInTx` toma `lockPlanPatientReadingArchive` (el
    advisory `plan-patient` y **después** la ficha `FOR KEY SHARE`, **dos sentencias**, `lib/plan-lock.ts`) y rechaza a
    todo archivado: «Ese paciente está en Archivados (importación deshecha). Restauralo antes de armarle un plan.» / «Ese
    paciente está archivado. Restauralo antes de armarle un plan.» (D-CF6-A7; también desde Diagnóstico). El rechazo va
    después de la búsqueda por `idempotencyKey` (CZP-PLAN-D1). Historia: CF6a puso `FOR SHARE` en la misma sentencia
    que el advisory (CZP-PLAN-H1: con KEY SHARE en la misma sentencia la lectura veía la versión vieja frente al archivado
    a mano, `[CF6-CZP-PLAN5]`), y eso abría dos ciclos 40P01 (ZA-2 de CF6a: el alta del plan contra el trigger
    `Booking_import_autoassign` de M30 y contra el consentimiento de WhatsApp del turnero, que toman claves de agenda y
    después hacen UPDATE de la ficha). **Enmienda CF6d (QF-LK, ZA-2 cerrado):** los dos ciclos se reprodujeron con dos
    conexiones (`tests/integration/cf6d-lk.test.ts`, `[CF6D-LK1/2/4]`) y se cerraron partiendo la primitiva: el advisory
    da el orden y KEY SHARE solo choca con FOR UPDATE, DELETE o un UPDATE de columna clave (`id`, `tenantId`, `userId`).
    El archivado a mano y el «Deshacer importación» se siguen viendo (`[CF6-CZP-PLAN5/6]`, `[CF6D-LK3]`). Costo: +1
    sentencia (`p.createPlan.20` 37 en la tx, techo 60). **No volver a una sola sentencia ni a SHARE.** Los otros caminos
    sobre un plan existente siguen sin mirar el archivo (CZP-PLAN-H3, backlog).
- **ADR-050 · «Restaurar miembro» en Plataforma (C-RM1..5, ARC-TEAM-H7).** `platformRestoreMember`
  (`requirePlatformAdmin("team.manage")`, zod `.strict()`, CAS por `expectedArchivedAt`) llama a `restoreMemberInTx`: la
  membresía sigue archivada, la cuenta no está deshabilitada ni archivada en Plataforma, hay cupo de su tipo (su
  invitación pendiente no cuenta doble y se anula); vuelve con su rol, sin delegaciones ni «Co-titular». Audit
  `platform.membership.restore` + el del consultorio en la misma tx, payload de ids. Los choques 23514 / P2002 se traducen
  con `mapRestoreConflict` (W1-REV-5, `[CF6-RM-U5]`). Lectura: `PlatformTenantTeam.archived` (+1 en la misma
  `$transaction`, tope 200, `blockedReason` espejo exacto del cupo, RM-S-H2/H3). UI: card «Archivados» debajo de
  «Invitaciones» con «Restaurar» por `usePlatformSave` y `useConfirm` (botón de 44 px, ZB-11). El autor de ejercicios
  restaurado recupera su autoría (`[CF6-RM-S9]`). **Enmienda de C-RM5 (CF6d, ZB-12, decisión de Martin del 18-nov):** el
  confirm de archivar un miembro (`archiveMemberConfirm`) dice «… Vuelve si lo restauran ahí, si lo restaurás desde acá o
  si lo invitás de nuevo. …» (`[CF6D-UIX2]`).

### Módulos nuevos de CF6a

| Módulo | Qué es |
| --- | --- |
| `lib/exercise-audience.ts` · `lib/exercise-audience-internal.ts` | Piezas puras (viewer, veredicto, copy C-EJP14) y lectores del autor y de los privados (C-EJP3/C-EJP4) |
| `lib/plan-exercise-refs-internal.ts` | Ids de ejercicios ya guardados en una plantilla y vivos del consultorio (C-EJP8) |
| `lib/absence-fee-history{,-internal,-types}.ts` · `components/configuracion/panels/absence-fee-history.tsx` | Historial de la multa y su lista diferida (C-MH1..3) |
| `lib/platform-team-read.ts` (archivadas) · `lib/platform-team.ts#platformRestoreMember` | «Restaurar miembro» en Plataforma (C-RM1..5) |
| `components/biblioteca/exercise-audience-chips.ts` | Chips, píldoras y URL de la biblioteca, compartidos por la grilla y el detalle (servidor y cliente) |
| `components/layout/workspace-not-found.tsx` | El 404 del workspace, renderizable desde una página (EJP-E2E-H1) |
| `tests/unit/cf6-exercise-read-guard.test.ts` · `tests/integration/cf6-*.test.ts` · `tests/e2e/cf6-mh-rc.spec.ts` · `tests/e2e/support/cf6.ts` · `tests/perf/cf6-ejp.perf.test.ts` | Guard C-EJP12, M36/M37, CZP, EJP, RM, MH, RC, E2E y perf |

## CF6b (18-nov-2026): seña y multa propias del plan (M38, ADR-052)

> En `develop`, **sin push**: `44e5d84` (W0, **M38**) · `4431a10` (W1) · `c306890` (W2) · `0008c8e` (W3) · `ea2264f` (W4)
> + Z (ZA, ZB, ZF1, ZF2, ZG y DOC, sin commit al escribir esto). M38 está aplicada solo en el Docker local y sale con el
> **push único de CF6** al final de CF6c, tercera (M36 → M37 → M38 → M39; [RUNBOOK «M38 en prod»](MIGRACIONES-RUNBOOK.md)).

Diseño con el SQL literal, los contratos C-PSM1..16 y los defaults D-CF6-B1..B20 en `wip-20/cf6-design-psm.md` (§B.0
re-relevamiento con las enmiendas P0-1..P0-19, §B.1-B.6). Hallazgos y decisiones en AUDIT [«Ronda CF6b»](AUDIT.md#ronda-cf6b).
Esta sección asienta el diseño **como quedó**, con las enmiendas de sesión que cambian contratos.

### ADR-052 — Seña y multa propias del plan (status: ACCEPTED, CF6b, 18-nov-2026)

**Contexto.** Decisiones de Martin del 15-nov (CF5-13: «el plan tiene su propia seña y multa, unificadas y configurables;
los turnos del plan no llevan seña ni multa por turno») y del 17-nov (§36.2: seña = pago único al empezar, fija o % del
total, que se descuenta del saldo; multa = cargo fijo o % del precio de la sesión con la misma pregunta; «Aplicar la regla
vigente» por plan). Hasta CF6b `booking_fee_guard` rechazaba todo cargo de un turno de plan (§H-4 de BC3) y un turno de
plan podía pedir seña por turno.

**Decisión.**
- **Regla del plan (C-PSM1, D-CF6-B1, B3, B18; `lib/plan-policy{,-internal,-logic,-types}.ts`).** `PlanPolicyRule` guarda
  juntas la seña (`NONE | FIXED | PERCENT` del total pactado) y la multa (`NONE | FIXED | PERCENT` del precio de la sesión,
  por ausente y/o tarde, con `chargeViaMp`). Versionada y append-only (molde `AbsenceFeeRule`): una vigente por consultorio
  y una por profesional; la propia manda **en bloque** (seña y multa). Cambiar = cerrar y abrir bajo el advisory
  `kinesoft:planpol:<tenant>:<practitionerId|clinic>` tomado **antes** de leer, con CAS por `expectedOpenId` en dos capas
  (decisión pura + `updateMany` con `effectiveTo: null`). Apagar = una versión NONE; «Usar la del consultorio» = cerrar la
  propia. PSM-POL-D2: en el consultorio, sin vigente y NONE/NONE no se escribe nada; en un profesional NONE/NONE **sí** se
  escribe («nada en mis planes», manda en bloque). Edita la del consultorio y la de cualquiera quien tiene
  `tenant.sensitive`; cada profesional la suya en «Mi agenda». Audits `plan_policy_rule.set` / `.inherit` con ids,
  centavos, bps y booleanos. Configuración **+0**: la regla entra como tercer `json_agg` de `loadBookingPolicyConfigInTx`.
- **Foto (C-PSM2, D-CF6-B2).** `TreatmentProgram.planRuleId` apunta a la versión inmutable vigente al crear el plan.
  `createPlanInTx` la resuelve y la escribe en el mismo INSERT, solo si la versión tiene seña o multa distinta de NONE.
  NULL = sin seña ni multa del plan: **todos los planes anteriores a CF6b**. Únicos escritores: el alta y C-PSM16, custodiados
  por `tests/unit/cf6-psm-plan-rule-writers.test.ts` (`[CF6-PSM-RW0..4]`; RW3 exige el null dentro del `where`, W1-REV-4).
  Cambiar la regla no toca los planes que ya existen. ZA: `setPlanPolicyRule` ∥ alta puede dejar como foto una versión
  que se cerró en el medio (el guard no mira `effectiveTo`: es la foto); no hay ciclo de locks.
- **Lectura del alta (P0-14).** `getPlanPolicyForPlan` (gate `plans.manage` o `tenant.sensitive`, PSM-POL-D3; la Secretaria
  y Facturación quedan afuera) da la regla efectiva del responsable y su resumen armado en el server
  (`planPolicySummaryLines`, PSM-POL-D1; la seña FIJA dice «…, sin pasar del total del plan.», ZB-8). El drawer la pide solo
  en el alta, con el responsable elegido (PSM-U-PLAN-D7); sin precio, «Sin precio, este plan no lleva seña.»; sin regla, no
  hay recuadro (ZB-9).
- **Seña del plan (C-PSM3, B4-B6, B17; `lib/plan-deposit-{logic,types}.ts`).** `PlanDeposit`, una viva por plan, nace en la
  tx del alta (clave `plandep:<programId>`) si la foto tiene seña y el plan tiene precio. FIXED tal cual; PERCENT = bps del
  pactado, half-up a pesos con `percentOfCentsHalfUpPesos` (el mismo redondeo de la multa). Tope: el pactado y **$1.000.000**
  (techo del CHECK y de un pago de MP; PSM-K2-H1, default de sesión). Menos de $1 o sin precio = sin fila. El monto no cambia
  nunca; al paciente se le pide `min(monto, falta pagar)`. Pendiente **no bloquea** agendar ni atender (B6); cubre las
  primeras sesiones (B5). Una seña perdonada no se regenera (B17) y ninguna se borra.
- **Seña a mano (C-PSM4; `lib/plan-deposits{,-internal}.ts`).**
  - **Cobrar:** `lockPlanMoneyInTx` (pasos 1, 2, 3 y 5 de C-PSM12) → PENDING → PAID(MANUAL, medio obligatorio C-AS2, quién,
    `paidAt`) → `applyPlanCreditInTx({ locked: true })` → `cancelLivePlanLinksInTx` (`collected`) → audit
    `plan_deposit.collect`. Rechaza con un pago del plan AUTHORIZED (`planPaymentInFlight`), con el plan archivado o
    CANCELLED (`planClosed`; PAUSED sí cobra, PSM-DEP-D2) y **con `covered`**: si `min(seña, falta) < seña` (D-INT-W1-1,
    default hasta que decida Martin; copy ZB-2 «Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo,
    cobralo como pago del plan.»). La seña pasa a PAID por su `amountCents` **entero** (la base no tiene «monto cobrado»):
    sin el bloqueo, el paciente pagaba de más y quedaba «a favor».
  - **Anular cobro:** `loadPlanAllocationInTx` → `planDepositUncollect` (usa `planRefundBlocker`: con una realizada cubierta,
    «La seña ya se usó en sesiones realizadas: no se puede anular»; nunca revierte la asignación de un turno cobrado a mano,
    PSM-DEP-H5) → asignaciones `refunded` → `recheckPlanCoverageInTx` por turno → PENDING. No re-aplica el crédito de otros
    pagos a los turnos liberados (PSM-DEP-D3, decide Martin: queda «a favor» para «Aplicar saldo a favor»).
  - **Perdonar:** pasos 1 y 3 → WAIVED `manual`, y anula con `manual` el link «Seña del plan» ACTIVE (PSM-DEP-D4).
  - **Permisos:** cobrar y anular = `canCollectCopago` sobre el responsable **actual** (`collectOwn` exige además acceso
    full; PSM-DEP-D1). Perdonar = Titular (`account.manage`) o el responsable del plan; sin responsable, solo el Titular
    (W2-REV-3, ZF1: la action ya no cae en `PlanDeposit.practitionerId`). Soporte nunca.
  - CAS por `expectedUpdatedAt` (= `PlanPaymentPanelDeposit.updatedAt`) + `idempotencyKey` opcional por apertura (replay =
    `ok` con `replayed: true`, PSM-DEP-D5). Audits `plan_deposit.collect/uncollect/waive` con ids y centavos, sin PHI. Un
    RAISE de los guards bajo los locks vuelve como `stale` (PSM-DEP-D8). Sentencias: cobrar 20 (3 turnos), anular 17,
    perdonar 9 (`[CF6-PSM-DEP12]`, `[CF6-PSM-PERF5]`).
- **Seña por Mercado Pago (C-PSM5, B15).** Es un pago del plan de M28 (`OnlineCharge.programId`) por `min(seña, falta)`,
  con concepto «Seña del plan» (`PLAN_DEPOSIT_CHARGE_CONCEPT`, sin título ni servicio). Cualquier pago del plan que entra a
  PAID con la seña PENDING la deja PAID(ONLINE, `paidChargeId`, `paidAt = approvedAt`) en la misma tx del webhook
  (`settlePlanDepositForPlanChargeInTx`, +2: UPDATE + audit `plan_deposit.paid_online`); si ese cobro pasa a REFUNDED, la
  seña queda WAIVED `refunded` con el rastro (`plan_deposit.refunded`). También la salda un pago por menos que la seña (letra
  del contrato, W2-REV-6). **Enmienda CF6d (ZA-3 de CF6b, decisión de Martin del 18-nov, QF-PSM):** solo salda la seña un
  pago que entra **desde un link vivo**: `const enters = o.to === "PAID" && (o.from === "ACTIVE" || o.from ===
  "AUTHORIZED");` (`lib/plan-deposit-settle-internal.ts`). Un duplicado de un link anulado (`CANCELLED → PAID`) entra como
  crédito y la seña se sigue pidiendo (`[CF6D-PSM2]`). Un link **vencido** que MP igual cobra (`EXPIRED → PAID`) tampoco
  la salda hoy (ZA-4 de CF6d, decide Martin: la recomendación es sumar `EXPIRED`). El equipo genera el
  link siempre (`createPlanPaymentLink({ purpose: "deposit" })`); el portal ofrece «Pagar la seña» (`sena:<programId>`,
  `startPortalPlanDepositPayment`) con MP prendido, cuenta ACTIVE, política distinta de OFF y `chargeViaMp` de la foto, sin
  mirar `planPaymentMode`. **Un link vivo por plan** (M28): el de la seña reemplaza al del saldo y al revés (PSM-PAY-D2; el
  panel dice de cuál es y avisa antes de reemplazar, ZB-5 con `liveLink.purpose`); el de la seña no anula los links de los
  turnos (PSM-PAY-D1).
- **Saldo sin doble conteo (C-PSM6, B7).** Cada peso está en una de tres partes: dentro del copago de un turno PAID cubierto
  entero, dentro de `onlineDepositCents` de un turno no PAID, o en el crédito sin asignar. `planMoneyByProgramInTx` es la
  única fuente y **una** sentencia que parte de `unnest(ids)` (P0-7: un plan cuya única plata es la seña a mano no tiene
  `OnlineCharge`): suma la seña PAID a mano como fuente acreditable (`creditableCents`, `paidCents`) y devuelve `deposit`
  (sin viva, la última WAIVED, PSM-PAY-D3) y `feesOwedCents`. La seña por MP no suma por sí misma: la cuenta su
  `OnlineCharge`. `planBalance` y `planPaymentView` **no** tienen término de seña; D-CF5-14 sigue literal
  (`lib/plan-pricing.ts:448`, `[CF6-PSM-K2-8]`). «Debe del plan» = `owedCents` = Falta pagar + cargos pendientes. El motor de
  M28 corre con dos fuentes (`OnlineChargeAllocation.depositId`, «exactamente una»): orden por fecha de cobro y, a igual
  fecha, la seña primero (PSM-K2-H2).
- **Turnos de plan sin seña por turno (C-PSM7).** `perBookingDepositAllowed` corta DEPOSIT en `decidePortalBookingPayment`
  y en el link del equipo (`PLAN_BOOKING_NO_DEPOSIT_COPY`, después del replay por key y antes de la cuenta, PSM-BK-D1); el
  drawer del link ya no ofrece «Otro monto» (`PaymentLinkSuggestions.canDeposit`, ZB-7). Con foto o sin ella. Lo existente
  no se migra (seña pagada, link vivo, turno adoptado, imputación de CF5).
- **Multa del plan (C-PSM8, C-PSM9, B7-B11).**
  - Cotiza con la foto sola (B8). Los hechos (`loadFeeFactsInTx`) traen foto, `pricingMode` y cuota
    `COALESCE(Session.priceCents, pricePerSessionCents)` en la **misma** sentencia (3 LEFT JOIN por PK): 1 sentencia con
    foto o sin ella. FIXED tal cual; PERCENT sobre la cuota si el plan tiene precio (cuota NULL o 0 → sin cargo, D-K1-1) y si
    no sobre `particularQuoteCents`; menos de $1, sin cargo.
  - **Solo con el plan vivo** (D-INT-W2-1, default hasta que decida Martin): `CASE WHEN p."archivedAt" IS NULL AND
    p."status" IN ('ACTIVE','PAUSED') THEN p."planRuleId" END`. Un turno que sigue CONFIRMED en un plan CANCELLED,
    COMPLETED o archivado da `none/plan`: ni pregunta, ni cargo, ni «Generar cargo», ni aviso del portal (+0).
  - La pregunta es la de siempre (`feePrompt`, 0 filas); la línea la arma el server (`feePromptOf` con `scope: "plan"`): «Se
    suma a lo que debe del plan: se lo cobrás en Recepción.» (+ «…o lo paga por el link.»), y «La sesión ya está paga: queda
    para el turno que la reemplace.» si la cuota está cobrada con cualquier medio (D-K1-2, en lugar de «El copago ya está
    cobrado.»). El drawer usa `FeeGenerateQuote.line` y no inventa la línea en el cliente.
  - La fila es `BookingFee` con `planRuleId` = la foto, `ruleId` NULL, `depositAppliedCents = 0`, PENDING (lo exige la base);
    cobrar, anular, perdonar, generar (30 días), link y reactivar valen como C-AUS7/C-AUS8: **reactivar un turno de plan
    perdona su cargo** (PSM-T-H1). No toca copago, `paymentStatus`, la sesión ni las asignaciones: la sesión sigue libre
    (B10). Suma `feesOwedCents`; un cargo cobrado no es «Pagado» del plan. Sacar del plan o adoptar rechazan un turno con
    cargo vivo (PENDING o PAID). Un origen del portal tira `BookingFeeWriteError` (PSM-FEE-D1: el paciente no cancela turnos
    de plan, C-AUS4). Sin lock del plan (C-PSM12).
  - El drawer monta la sección del cargo también en turnos de plan (INT-W3, `feeSectionWanted`); «Perdonar» un cargo sin
    seña descontada dice solo «El paciente ya no lo debe.» (ZB-3); el toast del Ausente con cargo suma «Se registró el cargo
    por ausencia de $X.» a la línea del plan (ZB-6). El mail del cargo suma «Se suma a lo que debés de tu plan.» (B14,
    `plan: fee.planRuleId != null`); no hay mail nuevo para la seña.
- **Plata (C-PSM10, B12, B16).** La seña a mano entra una vez, por `paidAt`, fuente `manual`, medio = `paymentMethod`, en la
  fila de `PlanDeposit.practitionerId` con su `appliesManual` (B12, sin «A transferir»), por **un** fragmento:
  `manualPlanDepositCollectedItemsSql` (`lib/caja-collected-sql.ts:171`), que interpolan `collectedLedgerInTx`,
  `revenueAmountsInTx` y `reportCollectedLedgerInTx` (con `active()`). Cuenta el `amountCents` entero (PSM-$-D1). Sus
  asignaciones no son plata nueva: restan del cobro a mano del turno (`collectedInAdvanceCentsSql`, sin cambios) y quedan
  fuera del reparto `plan` de P5 y de «por realizar» (JOIN interno de la allowlist). No entra en «Por cobrar» (B16).
  Paridad Caja = Ingresos = Σ (a) de Reportes (ZA la midió con el escenario real: nada se cuenta dos veces).
- **«Pagado con el plan» (ZA-1, ZF1).** Un turno `pricedByPlan` cubierto **entero** por el crédito del plan (seña a mano o
  pago del plan; `onlineDepositCents ≥ copago`, `MERCADO_PAGO` sin cobrador) dice «Pagado con el plan» sin acción en el
  drawer y en Facturación (`copagoCollectViewFor`, `PLAN_COVERED_LABEL` copiado en `lib/booking-collect.ts`, +0 bytes de
  cable). Antes, una seña cobrada en efectivo salía «Pagado por Mercado Pago». Cubierto en parte y el resto a mano sigue
  «Pagado · Efectivo» con «Deshacer».
- **Ciclo de vida (C-PSM11 + P0-9, B13).** Cancelar o archivar el plan pasa la seña PENDING a WAIVED `plan_closed` en la misma
  tx (`waivedByUserId` NULL; el conteo va en el audit del plan, PSM-PLAN-D1/D2); el predicado «hay plata del plan» suma la
  seña PENDING / PAID, así entra al camino de la plata. La pagada sigue `releaseOnPlanCancel`: lo asignado a futuros vuelve al
  crédito, cubre realizados impagos y el resto queda «a favor»; nunca libera la asignación de un turno con plata propia
  (`moneySafe`). Devolverla = «Anular cobro» o el reintegro total de Cobros (sin parcial hasta M29). **Enmienda CF6d
  (W2-REV-7, decisión de Martin del 18-nov, QF-PSM):** pasar a **Finalizado** (COMPLETED) también la perdona (WAIVED
  `plan_closed`, el mismo `waivePlanDepositsOnCloseInTx`, +1 sentencia solo al finalizar; PAUSED no); reactivar un plan
  finalizado no la regenera (D-CF6-B17) (`[CF6D-PSM1]`). **Y el link vivo de la «Seña del plan» se anula** al cancelar,
  finalizar o archivar (QF-PSM-H1, ZF1: `cancelPlanDepositLinksOnCloseInTx`, `OnlineCharge` ACTIVE con ese concepto →
  CANCELLED `manual` con `cancelledByUserId` = quien cerró, porque `plan_closed` no está en `OnlineCharge_cancel_check` y Z no
  lleva migración; la preferencia de MP se vence después del commit por `expireChargeIds`; el link del saldo no se toca;
  `[CF6D-ZF1-10/11]`). Repreciar a «sin precio»: rechazo con seña pagada; con una pendiente, WAIVED (su link queda vivo:
  ZF1-H1, backlog). El traspaso de responsable no mueve `PlanDeposit.practitionerId`.
- **Locks (C-PSM12).** Orden único: (1) `lockPlanPatient`; (2) `Booking FOR UPDATE` por id; (3) `PlanDeposit FOR UPDATE`; (4)
  `BookingFee FOR UPDATE`; (5) `OnlineCharge FOR UPDATE` por id; (6) `OnlineChargeAllocation`. `lockPlanMoneyInTx` suma el paso
  3 (3 → 4 sentencias). Todo escritor de `PlanDeposit` toma (1) primero (PSM-PLAN-H5). `applyPlanPolicyRule` toma solo la
  fila del plan. Nada de red en la tx. ZA corrió las carreras con dos conexiones (cobrar ∥ webhook, doble cobro, anular ∥
  anular, cerrar turno ∥ cancelar plan): `deadlocks` Δ 0.
- **Portal y PHI (C-PSM13).** Inicio: fila aparte «Tenés que pagar la seña de tu plan: $X.» (no suma a «Te falta pagar»).
  Pagos: «Seña del plan» dentro de la tarjeta del plan con «Pagar la seña», «Se paga en el consultorio» o, con un pago del
  plan en proceso, «Tenés un pago del plan en proceso en Mercado Pago: cuando se acredite, cubre la seña.» (ZB-14; `pay:
  "in-flight"`); con solo la seña pendiente, el estado de cuenta dice «Seña pendiente» y el literal de Inicio (INT-W3-D1). Los
  cargos de plan, una vez, en «Cargos». El detalle de un turno de plan muestra el aviso **del plan**, una sola línea
  (`<PolicyNotice … withWindows={b.isPlanBooking}>`, PSM-E2E-H1 / ZB-4), con `feeQuoteCents = planFeeAmountCents(foto, base)`
  y sin línea si da 0 (PSM-PORT-H6); el invitado no ve aviso (PSM-PORT-D3). El aviso y el cargo leen los mismos hechos
  (PSM-PORT-D4). Las claves nuevas del portal viajan solo si hay algo que pedir (PSM-PORT-D1). Concepto, mail, `/pagar`,
  portal y audits sin título del plan, servicio, profesional ni diagnóstico.
- **Lecturas (C-PSM14, P0-8).** Ninguna sentencia une `BookingFee` con `AbsenceFeeRule` por JOIN interno (LEFT a las dos
  reglas con `COALESCE(r."chargeViaMp", pr."chargeViaMp", false)`); la asignación se une a `OnlineCharge` por JOIN interno
  solo en la allowlist (reparto P5 de Caja y su copia de Reportes, lecturas por `chargeId`). Lo custodia
  `tests/unit/cf6-psm-join-guard.test.ts` (`[CF6-PSM-JG0..5]`); el escáner no ve un ON multilínea (W1-REV-4): un JOIN nuevo
  se mira a ojo.
- **«Aplicar la regla vigente» (C-PSM16; enmienda W1-REV-1).** `applyPlanPolicyRule({ programId, expectedUpdatedAt,
  expectedPlanRuleId })` en `lib/plans-edit.ts` (P0-10): escribe la foto solo si está NULL y la vigente del responsable tiene
  la multa prendida; no genera seña; CAS del plan + `planRuleId: null` en el WHERE, con `UPDATE … RETURNING` (W2-REV-5, ZF1:
  6 sentencias con `getActor`). Gate `account.manage` o el responsable + módulo `planes` (PSM-PLAN-D3). Rechaza plan
  archivado, sin responsable, sin multa vigente y CANCELLED / COMPLETED (`applyRuleClosed`, D-INT-W2-1); `"changed"` →
  `rule-changed` (la UI relee); ya con foto = no-op `ok`. Audit `plan_policy_rule.apply { programId, planRuleId }`. El botón
  sale solo con `canApplyRule` del server (ZB-13). **Enmienda CF6d (ZB-18, decisión de Martin del 18-nov, QF-UIX):** el
  `useConfirm` (`applyRuleConfirmMessage`) se adapta al motivo prendido: «si el paciente falta a una sesión de este plan»
  / «si se cancela tarde una sesión de este plan»; con los dos (o sin regla), el literal de C-PSM16 (`[CF6D-UIX3]`).
- **UI.** «Planes: seña y multa» en Configuración › General (debajo de «Cargo por ausencia») y en la sección del profesional
  de «Mi agenda» / «Por profesional», con `dynamic()` y las actions por `import()` al guardar (PSM-U-CFG-D2); «Cobrar por
  Mercado Pago» solo con cobros online, con aviso si no hay cuenta con qué cobrar (ZB-11). Panel «Pagos del plan»: título
  «Seña del plan» aparte (ZB-1), «Cobrar seña» en Drawer con el medio (el Drawer es la confirmación, PSM-U-PLAN-D1), «Anular
  cobro» y «Perdonar seña» (`tone: "danger"`, «Perdonando…», ZB-19) con `useConfirm` **antes** de la action (flujo puro
  `depositTransition`, W3-REV-6), «Cargos por ausencia pendientes: $X. Se cobran desde el turno, en la agenda.» (ZB-20). Card y
  saldo: chip «Seña pendiente» y «Debe del plan» solo con cargos (PSM-U-PLAN-D5; copy copiado en `plan-balance.tsx` por bytes,
  paridad `[CF6-PSM-U-PLAN5]`).
- **Presupuestos (C-PSM15).** Configuración +0 (`[CF6-PSM-PERF1]`, `[PF2-d]` sin moverse). Cerrar un turno de plan con cargo
  posible: 9 / 19 al cobrar, **1 menos** que un turno suelto (`[CF6-PSM-PERF2]`). `toggleBilling` +0 (8). Alta 34 con regla y
  seña, techo 60 (`[CF6-PSM-PERF4]`). Webhook con la seña PENDING +2 (`[CF6-PSM-PERF6]`). Panel 8 / 11 con la seña PENDING;
  abrir el de un plan sin foto suma `getPlanPolicyForPlan` (2 actions, PSM-PERF-1, aceptado). `/agenda` +0 en el first load
  (`[AUS-U1-8]`, `[CF6-PSM-U-AG3]`); sigue en 179,9/180 (ZG-1). Tabla en [PERF «CF6b»](PERF.md).

**Descartados** (§B.1 y B.4). Columna de ámbito en `AbsenceFeeRule` / `PractitionerBookingPolicy` (con rollback, el código
viejo leería la regla del plan como multa por turno); copiar los valores al plan en vez de la foto por puntero; derivar la
seña de los pagos del plan (sin rastro de quién cobró ni fila para Caja); `OnlineCharge.depositId` (obligaba a redefinir
`online_charge_guard`); una tabla paralela de asignaciones; «la mayor» de C-AUS2 en planes (doble conteo con D-CF5-14);
sumar la seña como término de `planBalance`; recalcular la seña si cambia el precio (B4); bloquear agendar hasta cobrarla
(B6); que con 100 % la sesión se pierda (B10, cambia el motor de sesiones); «Volver a pedir la seña» (B17); pestaña
«Planes» en Configuración (B18).

**Consecuencias.**
- **El día del deploy no cambia nada en la plata:** todos los planes quedan con `planRuleId` NULL y no hay reglas. Lo único
  visible es que un turno de plan deja de ofrecer seña por turno (mensaje a TMP con `pre.M38.planBookingDeposits`; lo ya
  pagado sigue contando).
- **Rollback de código con M38 aplicada** (RUNBOOK «M38 en prod», con ZA-2 y W0-REV-1): el código viejo no escribe nada
  nuevo, pero con señas cobradas a mano subestima «Pagado», deja la seña fuera de Caja / Ingresos / Reportes (el arqueo no
  cierra hasta volver a deployar), puede liberar asignaciones de la seña (`released`), no lista los cargos de plan en el
  portal y el export completo falla.
- El export no trae `PlanPolicyRule`, `PlanDeposit` ni `BookingFee` (backlog de portabilidad desde BC3, P0B-H13); sí
  `depositId` y `planRuleId` (P0-18).

### Enmiendas de CF6b a ADR-044, ADR-048 y ADR-049

- **ADR-044 · cobro por plan.** `OnlineChargeAllocation` tiene **dos fuentes** (`chargeId` o `depositId`, CHECK «exactamente
  una»): `online_charge_allocation_guard` = M28 literal + la rama de la seña a mano (seña PAID(MANUAL) del mismo plan; tope
  por fuente = `amountCents`) y `booking_online_deposit_total` suma el tercer término (asignaciones vivas de una seña a mano).
  El crédito del plan, el cobro a mano (`lib/bookings.ts`, `planAllocatedCents` / `planCreditCents`) y `planCovered` del
  webhook (`consume.ts`) ven las dos fuentes por LEFT JOIN con el predicado `PAID ∧ MANUAL`; `PLAN_COLLECT_COPY.coveredByPlan`
  pasó a copy neutro (sin «Mercado Pago», PSM-BK-H1). El webhook de un pago del plan salda la seña PENDING. El link vivo
  del plan tiene propósito (saldo o seña) y se reusa solo si es del mismo (PSM-PAY-D2). E-1 consume también el crédito de la
  seña al generar turnos (`[CF6-PSM-PAY5]`).
- **ADR-048 · cargos por ausencia.** `booking_fee_guard` = M33 literal salvo la rama del plan: un turno de plan ya no se
  rechaza de entrada; el INSERT exige la foto del plan con la multa prendida para ese motivo (y la regla % igual a la del
  plan), `depositAppliedCents = 0` y PENDING. El primer RAISE perdió «, es de un plan» y conserva «no está cerrado con ese
  motivo» (`bookingFeeDbError` lo sigue mapeando a `stale`). `BookingFee.ruleId` pasó a nullable con `planRuleId` (CHECK
  «exactamente una regla»). `bookingFeeEligibility` sin foto da lo de M33; con foto, `quotePlanAbsenceFee`. Un cargo de plan
  sigue sin tocar copago, `paymentStatus` ni el saldo (`planBalance`), pero suma «Debe del plan» (`feesOwedCents`). El
  portal lee los cargos con LEFT JOIN a las dos reglas (C-PSM14).
- **ADR-049 · Reportes y Caja.** Una rama más en las sentencias de plata: el fragmento `manualPlanDepositCollectedItemsSql`
  (Caja, Ingresos y la copia de Reportes con `active(dm."patientId")`); `[DEC-REP-G2]` pasa de 7 a 8 ramas y `[AUS-$7]`
  exige que los 3 consumidores importen el fragmento. +0 sentencias en los tres (`pf2-dashboard-budget`, `rep-budget`,
  `[CF2-PS2-10]` sin tocar). La seña pendiente no entra en «Por cobrar» (d).

### Módulos nuevos de CF6b

| Módulo | Qué es |
| --- | --- |
| `lib/plan-policy-{types,logic}.ts` · `lib/plan-policy{,-internal}.ts` | Regla del plan: piezas puras (herencia, cotización, decisión de C-PSM16), versionado con lock y CAS, actions de Configuración y lectura del alta |
| `lib/plan-deposit-{types,logic}.ts` · `lib/plan-deposits{,-internal}.ts` · `lib/plan-deposit-settle-internal.ts` | Seña del plan: monto, compuertas, cobrar / anular / perdonar a mano y el paso del webhook (sin importar `plan-payments-internal`, para no hacer ciclo) |
| `lib/caja-collected-sql.ts#manualPlanDepositCollectedItemsSql` | El único lugar donde `"PlanDeposit"` entra a la plata (C-PSM10) |
| `components/configuracion/panels/plan-policy-{card.tsx,logic.ts}` | Tarjeta «Planes: seña y multa» (General y profesional), diferida |
| `components/portal/clinic/home-cards.tsx#HomeDepositRow` · `components/portal/payments/payments-view.tsx#PlanDepositBlock` | La seña en Inicio y en Pagos del portal (server components) |
| `tests/integration/cf6-psm-*.test.ts` · `tests/unit/cf6-psm-*.test.ts` · `tests/unit/render/cf6-psm-*.test.tsx` · `tests/e2e/cf6-psm.spec.ts` · `tests/e2e/support/cf6-psm.ts` · `tests/perf/cf6-psm.perf.test.ts` | M38, suites por sesión, guards C-PSM14 y C-PSM2, render, E2E y perf |

## CF6c (18-nov-2026): supresión a pedido (M39, ADR-054) y legales por versión

> En `develop`, **sin push**: `72a5095` (W0, **M39**) · `50f0261` (W1) · `24550b2` (W2) · `ccff31a` (W3) · `c08682b` (W4)
> + Z (ZA, ZB, ZF1, ZF2, ZG y DOC, sin commit al escribir esto). M39 está aplicada solo en el Docker local y sale con el
> **push único de CF6**, cuarta y última (M36 → M37 → M38 → M39; [RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6)).
> Los flags salen como estaban: `TENANT_RECORD_ERASURE_ENABLED = false`, `LEGAL_VERSION = "2026-10-31"`,
> `LEGAL_NEXT.status = "draft"` (`lib/legal.ts`).

Diseño con el SQL literal, los contratos C-SUP1..12 y C-LEG1..8 y los defaults D-CF6-C1..C18 en
`wip-20/cf6-design-sup-leg.md` (§C.00 re-relevamiento con las enmiendas P0C-1..18, §C.1-C.8). Hallazgos y decisiones en
AUDIT [«Ronda CF6c»](AUDIT.md#ronda-cf6c); informe para el abogado en [LEGALES-ABOGADO.md](LEGALES-ABOGADO.md). Esta
sección asienta el diseño **como quedó**, con las enmiendas que cambian contratos.

### ADR-054 — Supresión a pedido del titular (status: ACCEPTED, CF6c, 18-nov-2026)

**Contexto.** Regla de Martin del 15-nov (§H-3 de BC4): «se borra solo a pedido expreso del paciente; si no, se guarda
siempre». Decisión del 17-nov (§36.2): se borra la cuenta del portal y, en cada consultorio, la ficha sin HC ni cobros; la
que tenga se conserva y se le informa al paciente; el borrado de fichas queda apagado hasta los Términos nuevos. Hasta
CF6c, «Eliminar mi cuenta» (BC4) solo archivaba y la supresión real era un mail a soporte. Los Términos vigentes nos
obligan a «tratar los datos solo según las instrucciones del consultorio» (no podemos borrar una ficha por nuestra cuenta)
y el perfil se recrea al ingresar (`upsert` en los callbacks de Auth): una cuenta viva no se puede suprimir en una tx.

**Decisión** (S1-S12 de §C.1, con las enmiendas de sesión):
- **La cuenta es la unidad (S1, C-SUP1).** Se suprime una cuenta `U` (`UserProfile.id`), nunca un email ni un DNI. Fichas
  en alcance: `Patient.userId = U OR ("portalUnlinkedUserId" = U AND "userId" IS NULL)` (**enmienda SUP-SCOPE-H1**: con el
  `OR` literal, una ficha desvinculada de U y vinculada después a otra cuenta V caía en el alcance de U; `linkPatientCas`
  no limpia el rastro). Ninguna otra ficha se lee ni se toca. Se rechaza sin tocar nada: cuenta inexistente; superadmin o
  con **cualquier** `Membership` (también archivada); con `Practitioner` o `SupportSession` (`staff_history`); pedido no
  `CONFIRMED`.
- **Identidad (S2, C-SUP2).** El pedido pasa a CONFIRMED solo por:
  - `EMAIL_LINK`: 32 bytes de `randomBytes` en base64url canónico; la base guarda solo el sha256 (de los bytes); el link
    va **siempre** a `UserProfile.email`, nunca al `leadEmail` del ticket; 72 h, hasta 3 envíos con 60 s entre envíos, 10
    intentos fallidos → `CLOSED/not_confirmed`. `GET /privacidad/confirmar?r=&t=` no lee la base (solo
    `parseErasureConfirmParams`); el POST compara con `timingSafeEqual`, suma `confirmAttempts` (también el bueno) y hace
    CAS `AWAITING → CONFIRMED`. La respuesta es `{ confirmed: boolean }`, idéntica para inválido, vencido, usado, ajeno o
    cerrado (el motivo va solo al log). Cupo por IP **antes** de leer la base (10 / 10 min; SUP-PUB-H3). La ruta lleva
    `Referrer-Policy: no-referrer` y `X-Robots-Tag: noindex, nofollow` (`next.config.mjs`). **El formulario es una isla de
    cliente** (`confirm-form.tsx` con `useLightSave`), no un `<form action>` del server: con `no-referrer`, un envío nativo
    sale con `Origin: null` y el chequeo CSRF de las actions de Next hace `new URL("null")` → 500 (SUP-PUB-H1, lo mismo que
    midió IAM-2c). Costo: sin JS no se confirma (`<noscript>` lo dice).
  - `PORTAL_SESSION`: `requestAccountErasure` (`lib/portal-erasure.ts`) con el `userId` de `getPortalUser()`; en una tx
    crea el hilo LEAD + PRIVACY (`createdById = U`, `leadEmail` = el de la cuenta) y el pedido CONFIRMED, y después
    archiva la cuenta como «Eliminar mi cuenta». Solo escribe `UserSecurityEvent`. **INT-W2-D1 (default):** si ya hay un
    pedido OPEN / AWAITING de Plataforma, la sesión lo promueve a CONFIRMED / PORTAL_SESSION en la misma tx y bajo el lock
    (CAS por estado, token NULL) y responde `already`. **INT3-ORQ-H1:** una sesión con `denied: "disabled"` entra a la tx
    solo para decidir bajo el lock: cuenta archivada con pedido vivo → `already` sin escribir ni promover; deshabilitada por
    Plataforma sin archivar → «sesión vencida» y 0 escrituras (una cuenta apagada nunca confirma). SUP-PORT-D2: con un
    pedido **nuevo** sale `lead_received` a `PLATFORM_INBOX_EMAIL` (sin el mensaje).
  - Al confirmar: `UserSecurityEvent` `privacy.erasure.confirmed { via, requestId }`. Sin vía manual (D-CF6-C8).
- **Cuenta archivada como precondición (S3).** Si no lo está, la ejecución la archiva antes con `archivePatientAccount(U,
  { reason: "platform", actorId, silent, inTx })` (C-SUP10, sin el mail de baja; `reason: "platform"` exige `actorId` ≠ U
  e `inTx` y relee en la tx que el actor sea superadmin vigente, SUP-ARCH-H1).
- **Lista cerrada (S4, C-SUP3).** La ficha se borra entera solo si da 0 en: `CLINICAL_NOTE`, `DOCUMENT`, `SUMMARY`,
  `GRANT`, `PROGRAM` (cualquier plan; cubre `PlanDeposit` y el cargo de plan), `EVA`, `FILE` (cualquier archivo, S5),
  `CASE`, `LEGACY_TEXT`, `EXERCISE_SHARE`, `ATTENDED` (también un turno pasado sin cerrar, D-CF6-C3), `CHARGE` y `FEE`
  (**por el `patientId` propio de cada tabla**, sin JOIN a `OnlineCharge`: la asignación de la seña a mano tiene
  `chargeId` NULL, P0C-8), `PAYMENT`, `BOOKING_PAID`, `INSURER`, y `TERMS_PENDING` con el flag apagado. Se cuenta en todos
  los consultorios (más conservador). La clasifica `lib/patient-erasure-scope-internal.ts` (canal service, sin escrituras),
  que devuelve códigos y conteos.
- **Alcance firmado (S12).** `erasureScopeHash` = sha256 del alcance canónico (cuenta, rechazo, flag, veredicto, códigos y
  turnos de las borrables; **no** `link`, `accountArchived`, `tenantName` ni conteos de las conservadas, así el archivado de
  S3 no lo cambia). No es HMAC: el server recalcula bajo lock y compara. Distinto → «El alcance cambió desde la vista
  previa: revisalo de nuevo», 0 cambios.
- **Orden de la ejecución (C-SUP4 + C-SUP6, enmiendas SUP-ERASE-H2 y ZA-5).** Vista previa sin efectos bajo REPEATABLE
  READ (equipo o alcance cambiado se cortan **sin banear**) → en Vercel Production sin `PLATFORM_INBOX_EMAIL`, rechazo
  `no_inbox` (ZA-3) → S3 (archivar, que ya banea) → re-chequeo barato del pedido (EXECUTED → `already`; no CONFIRMED →
  `not_confirmed` sin ban) → ban de C-SUP6 (`ok` o `not_found`, si no se aborta sin borrar) → **una tx**
  (`prismaService.$transaction`, `timeout: 30_000`, `maxWait: 5_000`, S9):
  1. `lock_timeout` 5 s; 2. `pg_advisory_xact_lock(hashtextextended(accountLockKey(U), 0))`, la **misma** expresión que
  `patient-user-profile-internal` y `patient-account-archive-internal` (P0C-9 a); 3. `UserProfile FOR UPDATE` y enseguida
  el pedido `FOR UPDATE` (si ya está EXECUTED devuelve su `result` sin tocar nada); 4. re-chequeo de C-SUP1 con
  `archivedAt`; 6-7. `getErasureScopeInTx(…, { forUpdate: true })` (no hay otro SELECT del paso 6) y el hash; 8. por ficha
  borrable, hijo → padre con `tenantId` a mano: `whatsAppInbound`, `whatsAppMessage`, `payment` abandonado, `booking`
  (guardando los refs con `patientNotifiable: false`, P0C-9 b), filas del import a NULL, `auditEvent.updateMany` (payload
  NULL; `ip`/`userAgent` NULL solo con `actorId = U`), campanas, `emailLog`, `patient` (la cascada se lleva cobertura,
  contacto, `PatientTenantLink`, `PatientShare`, `PatientChangeRequest`, `PortalLinkRequest`) y `platform.privacy.record_erased`;
  cada `deleteMany` por ficha tiene que tocar exactamente lo que dijo el alcance (W1-REV-8) o revierte con «busy»; 9. por
  ficha conservada, solo `userId`, `portalUnlinkedUserId` y `portalUnlinkedAt` a NULL + `record_retained`; 10. hilos LEAD
  del pedido, de `createdById = U` o con `leadEmail` = el de la cuenta (**comparación exacta**, INT-W2-H1: con `equals` +
  `insensitive` pelado, Prisma usa ILIKE y `juan_perez@` arrastraba el ticket de `juanXperez@`) → centinelas, `CLOSED`,
  mensajes y notas reemplazados y un mensaje PLATFORM final; 11. `userPreferences`, `favorite`, `dismissedReminder`,
  `notification` y `emailLog` sin consultorio de la cuenta; 12. `privacy.erasure.executed` + `userProfile.delete` (cascada:
  perfil del portal, domicilios, push, pedidos de vínculo, 2FA); 13. CAS `CONFIRMED → EXECUTED` con el `result` (zod
  `.strict()`) y `platform.privacy.erase`. 23503 / P0001 / 40P01 / 55P03 revierten todo: «Hay actividad sobre esa cuenta en
  este momento. Probá de nuevo en un minuto.». Solo delegados de Prisma.
- **Paso 8, enmiendas de ZA (latentes hasta prender el flag; ZA-1 espera el OK de Martin).** Campanas: un SELECT de solo
  lectura elige los ids por link **exacto** a la ficha (`/pacientes/<id>`, `…/`, `…?`) o, solo si la campana no lleva a
  **ninguna** ficha, por el nombre como palabra entera (`~*` con metacaracteres escapados y límite `[^[:alnum:]]`), y se
  borran por id con **un** `deleteMany` (Prisma 5 no escapa `_` ni `%` en `contains` + `insensitive`: el literal borraba
  campanas de homónimos y de «Mariana» por «Ana»). `emailLog`: por `entityId` (ficha y turnos) o por `toHash` solo con
  `entity` NULL o distinta de `Patient`/`Booking` (ZA-2: si no, se llevaba los mails de otra ficha con la misma casilla).
  SUP-ERASE-H6: los mails al email de la cuenta y el audit que cita un turno borrado también entran; nombres de menos de 3
  caracteres no buscan.
- **Después del commit (C-SUP6, `finalizePatientErasure`, idempotente, nunca revierte).** `deleteUser` en Auth y sello
  `authDeletedAt` (si falla: «Falta borrar el acceso» + «Reintentar limpieza»); mail de resultado al email capturado en
  memoria y sello `noticeSentAt` (no se reintenta: la dirección ya no existe); `emailLog` de ese mail y del de confirmación;
  foto del perfil del bucket; por consultorio, `afterBookingsCommitted`, invalidación y campana al Titular; **constancia** a
  `PLATFORM_INBOX_EMAIL` («Supresión ejecutada · pedido <id>», con `userId`, identidad, «Confirmado» y «Ejecutado», sin PHI;
  nombra la sección del RUNBOOK [«Repetir supresiones después de un restore»](MIGRACIONES-RUNBOOK.md#repetir-supresiones)).
  ZA-3 (3): si la constancia no salió (`constancySent: false`), «Reintentar limpieza» la manda **una vez** desde lo guardado
  en el pedido; la tarjeta la marca pendiente. Si el proceso muere entre el commit y `finalize`, se pierden el mail al
  titular, las campanas y el aviso a la agenda (los clientes se ponen al día por el polling de 60 s): SUP-ERASE-H11.
- **Un único módulo borra (S10, C-SUP9).** `lib/patient-erasure-internal.ts` (`server-only`). Bloque ERASURE de
  `tests/unit/arc-no-hard-delete.test.ts`: cantidades **exactas** de sitios por modelo (`userProfile` 1, `patient` 1,
  `booking` 1, `payment` 1, `whatsAppInbound` 1, `whatsAppMessage` 1, `notification` 2, `emailLog` 3, `userPreferences` 1,
  `favorite` 1, `dismissedReminder` 1; `[ARC-G7]`), un solo importador, `lib/platform-privacy.ts` (`[ARC-G8]`, con el regex
  ampliado a rutas relativas, `.ts`, `import()`, re-export y backtick: SUP-G-H1 / ZA-6), único `auditEvent.update*`
  (`[ARC-G9]`, también `upsert` y `UPDATE "AuditEvent"` crudo) y `[ARC-G10]` (sin delegados desestructurados). La
  `ALLOWLIST` general y `ARCHIVABLE` no cambian (29 filas). `[ARC-G2]` excluye el módulo; por eso lo único que frena un
  borrado de HC o de plata adentro es que `[ARC-G7]` sea exacto.
- **Qué queda (C-SUP5 + P0C-10).** `UserSecurityEvent` (con IP y navegador) y `PlatformAuditEvent` con el id huérfano;
  `PatientErasureRequest`; ids huérfanos en el rastro de las fichas conservadas; `PortalOtpChallenge` hasta 2 días;
  `WhatsAppInbound` sin vínculo; en los consultorios que **conservan**, el `AuditEvent` con `actorId = U` y su IP /
  navegador y el `EmailLog` con el `toHash` (y el `toMasked`, W1-REV-2); los backups y los mails enviados. **Prohibido**
  (P0C-10 c): ningún `auditPlatform*InTx` lleva al paciente como actor (`PlatformAuditEvent.actorEmail` es una foto
  append-only); `[CF6-ERASE1]` barre `information_schema` y afirma 0 centinelas fuera de esas excepciones.
- **El borrado de fichas sale apagado (S7, C-SUP12, D-CF6-C1).** `TENANT_RECORD_ERASURE_ENABLED = false` entra como
  `eraseRecords` (lo pasa `executeErasure`): toda ficha borrable sale `RETAINED [TERMS_PENDING]` y lo único que se borra es
  la cuenta. Se prende en el push B de legales (instrucción permanente en los Términos v2), nunca antes. El copy del
  portal, de la tarjeta y de Legales dice la verdad con el flag apagado (`[CF6-ZB1]` obliga a reescribirlo al prenderlo).
- **`PatientErasureRequest` (S8, M39) es SERVICE_ONLY.** Sin `tenantId`, RLS ENABLE + FORCE sin policies (15.ª de
  `SERVICE_ONLY`), `userId` sin FK (sobrevive a la supresión), FK RESTRICT al hilo, 6 CHECK por estado, 3 únicos parciales
  (un vivo por cuenta y por ticket, una supresión por cuenta) y el guard (nunca se borra; identidad inmutable; CLOSED
  congelado; EXECUTED solo los dos sellos, una vez). La base no restringe las transiciones: las hace el CAS de la app con
  `updateMany` + `where: { status }` (nunca `update` ciego: SUP-MIG-H1). La escriben `lib/patient-erasure-*-internal.ts`,
  `lib/portal-erasure.ts` y `lib/platform-privacy.ts`.
- **Plataforma (C-SUP8, C-SUP10, C-SUP11).** `lib/platform-privacy.ts` (`"use server"`): `requirePlatformAdmin(<clave>)`
  como **primera** sentencia, zod `.strict()`, audit del superadmin. `getPrivacyErasure` / `getErasureScope` =
  `privacy.read` (low); `linkPrivacyTicketAccount` / `requestErasureConfirmation` / `closeErasureRequest` = `privacy.manage`
  (medium); `executeErasure` / `retryErasureCleanup` = `privacy.erase` (high, re-verificación + step-up). Solo hilos
  `LEAD` + `PRIVACY` (P0C-7). `executeErasure` compara el email tipeado (`confirmEmailMatches`) antes del ban.
  `getErasureScope` audita `platform.privacy.scope_view` (SUP-PLAT-D2); vincular una cuenta del equipo crea el pedido ya
  `CLOSED staff_account` (SUP-PLAT-D1). `archivePortalAccount` (`lib/platform-users.ts`, `user.disable`) es la baja desde
  Usuarios. UI: tarjeta «Supresión de datos» en `/plataforma/mensajes/[id]` (las actions llegan **por prop** desde la page:
  el cliente importa `lib/platform-privacy` solo como tipo, SUP-UI-D1), con el plazo legal de 5 días hábiles sin feriados
  (SUP-UI-D2) y las plantillas del Anexo D de LEGALES-ABOGADO (`[CF6-SUP-UIL3]`); «Archivar cuenta del portal» en
  Usuarios; la casilla «Además quiero que supriman mis datos» en la hoja «Eliminar mi cuenta» del portal.

**Descartados** (§C.1). Buscar por DNI o email en todos los consultorios; confiar en el email del ticket; borrar una
cuenta viva; solo `COMPLETED` como atención; borrar archivos «Otro»; dejar los turnos sin paciente; aprobación del Titular
caso por caso; guardar el pedido solo en `PlatformAuditEvent`; una tx por consultorio; sumar filas a la `ALLOWLIST`
general; borrar las filas del audit; reclasificar en silencio; una vía manual de identidad (D-CF6-C8); lista de exclusión
contra el reimport (D-CF6-C9); período de enfriamiento (D-CF6-C10); minimizar las fichas conservadas (D-CF6-C12).

**Consecuencias.**
- Desde el push, un paciente puede pedir la supresión de su cuenta desde el portal o por `/contacto?motivo=privacidad`, y
  Plataforma la ejecuta. En Production hace falta `PLATFORM_INBOX_EMAIL` (si no, `no_inbox`).
- Restaurar un backup anterior a una supresión la revive: procedimiento en el RUNBOOK (con la constancia de la bandeja).
- Rollback de código con M39: los pedidos quedan como constancia; lo suprimido no vuelve (ni debe).
- Backlog: el índice de `Patient.portalUnlinkedUserId` si `Patient` crece (P0C-H20, SUP-ERASE-H7, ARC-PERF-5); limpiar
  el rastro en `linkPatientCas` (SUP-SCOPE-H1). (`mapping.header` del lote del import, SUP-ERASE-H3: **hecho en CF6d**,
  ver la enmienda de ADR-054 en «CF6d».)

### Legales por versión: borrador, aviso de 15 días y re-aceptación (CF6c, L1-L7; parte de ADR-054)

**Contexto.** Borrar fichas a pedido directo del paciente necesita una instrucción permanente en los Términos v2, y
el v1 promete «te avisamos por email con 15 días de anticipación» y «se vuelve a pedir la aceptación a todos», sin
mecanismo. Al paciente del portal se le pedía aceptar una sola vez, sin mirar la versión.

**Decisión.**
- **L1 · Contenido por versión.** El v1 no se toca (fijado por sha256 del HTML, `[CF6-LEG-TXT1]`). El v2 vive en
  `components/legal/next/*` (con marcas `// a-confirmar-abogado A<n>`); las páginas importan de
  `components/legal/current.ts`. `LegalDocument` recibe `version`, `versionLabel` y `banner`; sin props, el v2 se ve
  como vigente (está hecho para el push B), así que toda vista previa y `/proxima` le pasa las de `LEGAL_NEXT`
  (W1-REV-5, `[CF6-LEG-P*]`, `[CF6-LEG-U1]`). Las versiones viejas quedan en el repo sin ruta pública (D-CF6-C17).
- **L2 · `LEGAL_NEXT`** (`lib/legal.ts`, puro y sin imports): `draft` = solo la vista previa de Plataforma
  (`/plataforma/legales/vista-previa/{terminos,privacidad}`, `platform.read`, cartel «Borrador · no vigente»); `announced`
  = `/terminos/proxima` y `/privacidad/proxima` públicas (`force-static`, `noindex`, fuera del sitemap; con `draft` o
  `null`, `notFound()`), el aviso habilitado y C-LEG5 en la casilla de las altas («El <fecha> entra en vigencia una
  versión nueva: leela acá.», fuera del `<label>`). `LEGAL_HISTORY` (una fila por versión con `noticeCompletedOn`),
  `LEGAL_NOTICE_MIN_DAYS = 15` (LEG-K-H1), `TENANT_RECORD_ERASURE_ENABLED` y `LegalAcceptVia += "portal_reaccept"`;
  `LEGAL_ENTITY.aaipRegistration` (se muestra apenas se carga, también en el v1, D-CF6-C18).
- **L3 · Dos pushes chicos** (D-CF6-C13): A «publicación» (texto final, `announced`, fecha, `LEGAL_ENTITY`) y B
  «vigencia» (≥ 15 días después del aviso completo: `LEGAL_VERSION`, `LEGAL_NEXT = null`, fila del historial,
  `TENANT_RECORD_ERASURE_ENABLED = true`, `current.ts`). Nunca un cambio automático por fecha. Pasos en
  [RUNBOOK «Después, con el abogado»](MIGRACIONES-RUNBOOK.md#legales-push-ab).
- **L4 · Aviso sin migración** (C-LEG3; `lib/platform-legal.ts` orquesta, `lib/legal-notice-internal.ts` es el núcleo,
  `lib/email/templates-legal.ts` la plantilla). Reserva por persona con `auditPlatformGlobalInTx`
  `platform.legal.notice.sent` (`idempotencyKey = legal-notice:<versión>:<userId>`; con `inserted: false` se saltea);
  la entrega se lee de `EmailLog` (`entity = 'LegalNotice'`, `entityId = <versión>:<userId>`). Tandas de 40 en serie
  (LEG-NOTICE-H1: con 429 de Resend, el reintento a los 10 min). Destinatarios: equipo con membresía aceptada, habilitada
  y sin archivar, en un consultorio no CLOSED; pacientes con legales aceptados, cuenta habilitada y **sin membresías
  habilitadas** (LEG-NOTICE-H2, default); quien es las dos cosas recibe uno, el del equipo; el superadmin sin membresía
  no recibe. Reintento: solo reservas de más de 10 min (LEG-NOTICE-D5), hasta 3 reenvíos por persona (LEG-NOTICE-D4).
  **`completed`** (`payload: { version }` en el primer nivel, LEG-K-H2) se escribe solo con `remaining = 0` **y** 0
  fallidos reintentables (LEG-NOTICE-D3, default; lo escribe también el reintento que deja 0). Con la versión de la
  pantalla distinta de la del deploy → `stale_version`. Plataforma › Legales (`getLegalNoticeStatus`, conteos sin PHI;
  una cuenta suprimida cuenta como entregada, ZA-4): «Enviar aviso» en loop por tandas dentro de un `usePlatformSave`
  (`legal.notice`, high) y «Reintentar los fallidos». **Enmienda CF6d (LEG-UI-D2, decisión de Martin del 18-nov,
  QF-UIX):** un aviso empezado (reservas de la misma versión) y no completo, con la vigencia ya a menos de 15 días, **se
  puede terminar de mandar** con «Seguir mandando» (`noticeAvailability` → `continue_late`) y un `useConfirm` que avisa
  que a los que faltan les llega con menos de 15 días. El primer envío sigue exigiendo ≥ 15 días (`too_soon`, el núcleo
  ya dejaba seguir un aviso empezado: `legal-notice-internal.ts`) y el push B sigue exigiendo `pre.LEG.notice`: la
  protección legal no cambia (`[CF6D-UIX4]`). `continue_late` también aplica con la vigencia ya cumplida (QF-UIX-D2).
- **L5 · Bloqueo del bump prematuro, tres capas:** la acción no avisa si la vigencia < hoy(AR) + 15 en el primer envío;
  `[CF6-LEG-K1..5]` (`LEGAL_VERSION` = última fila del historial, sin fecha futura, ≥ `noticeCompletedOn` + 15,
  `LEGAL_NEXT` posterior, `lib/legal.ts` sin imports); `pre.LEG.notice` contra prod (fechas AR de la base; FAIL sin
  `completed` de la versión, con menos de 15 días o antes de la vigencia).
- **L6 · Gate del portal por igualdad de versión** (`portalLegalState` en `components/portal/auth/onboarding-gate.ts`,
  regla pura de la page y del gate): `missing` → incorporación completa; `outdated` → re-aceptación; `current` → `next`.
  `pre.LEG.portalTerms` (antes del push único) asegura que hoy todas las filas tienen la versión vigente: el gate nace
  inerte. Staff y superadmin ven `PortalDenied`, nunca la re-aceptación (`[CF6-LEG-E7]`).
- **L7 · Re-aceptación liviana** en `/portal/incorporacion` (`LegalUpdateForm`: casilla, «Aceptar y seguir», «Usar otra
  cuenta»; `acceptPortalLegalUpdate` con `updateMany` + `recordLegalAcceptanceInTx({ via: "portal_reaccept" })` en la
  misma tx; el `where` exige `termsAcceptedAt` no nulo, LEG-GATE-D1) y vuelve al link exacto (también con `?desde=mail`).
  **INT-W2-D2 (default):** debajo, «¿No estás de acuerdo con la versión nueva?» con la hoja «Eliminar mi cuenta» (y la
  casilla de supresión), sin pasar por el gate, así «podés dar de baja tu cuenta antes» sigue siendo cierto después de la
  vigencia. `/aceptar-terminos` cambia el copy si hay una aceptación anterior.

### Enmiendas de contratos (P0C-n y de sesión)

- **M39 / precheck (P0C-1..6).** Nombre `20261121120000_cf6_supresion`; `post.M39.checks` son **6** (no 7); molde
  `pre.M38.*`; `SupportThread` al final de `ACTIVITY_LOCK_TABLES`; `pre.LEG.portalTerms` (SUP-MIG) y `pre.LEG.notice`
  (INT-W1) con `c.check` en el grupo `LEG`, que va último en la tabla (SUP-MIG-H3).
- **C-SUP1** alcance con `userId IS NULL` (SUP-SCOPE-H1). **C-SUP2** semántica del contador (SUP-TOK-H2: todo canje
  sobre un AWAITING vigente suma; un token ajeno contra un pedido vivo es intento fallido de **ese** pedido; vencido,
  usado u OPEN = 0 cambios) y promoción por la sesión (INT-W2-D1, INT3-ORQ-H1). **C-SUP3** CHARGE/FEE por `patientId`
  propio (P0C-8). **C-SUP4** pasos 3-5 reordenados (SUP-ERASE-H2), conteo exacto por ficha (W1-REV-8), hilos por email
  exacto (INT-W2-H1), campanas y mails del paso 8 (ZA-1, **se aparta del literal: decide Martin**; ZA-2). **C-SUP5** +
  P0C-10 (a)(b)(c). **C-SUP6** ban después de S3 con re-chequeo (ZA-5), rechazo `no_inbox` en Production y constancia
  reintentable (ZA-3). **C-SUP7** la campana de la ficha conservada con el flag apagado tiene su propio texto (ZB-2,
  ZF1); el mail sigue el literal de C-SUP12 hasta que Martin decida la enmienda. **C-SUP8** suma `archivePortalAccount`
  (`user.disable`) y el audit `scope_view`. **C-SUP9** regex y `[ARC-G10]` (SUP-G-H1, ZA-6). **C-SUP10** `reason:
  "platform"` exige actor e `inTx` (SUP-ARCH-H1).
- **C-LEG3** `completed` con 0 fallidos (LEG-NOTICE-D3), destinatarios «sin membresías habilitadas» (LEG-NOTICE-H2), tope
  = 3 reenvíos (D4), espera de 10 min (D5), párrafo extra para el equipo (ZB-18: el literal no se tocó). **C-LEG4**
  `where` con `termsAcceptedAt` no nulo (LEG-GATE-D1) y la salida de baja (INT-W2-D2). **C-LEG5** una sola regla
  (`legalAcceptWindowNotice`, el portal delega, LEG-PUB-H2).
- **INT3-ORQ-H1** (orquestador, W3): `[CF6-PORT2]` era intermitente con carga. Causa real: en un doble envío desde dos
  pestañas, el segundo leía la sesión con la cuenta ya archivada y cortaba con «Tu sesión venció» antes de la tx que
  respondía «already». Arreglo en `lib/portal-erasure.ts` (arriba, en «Identidad»); `[CF6-INT3-PORT]` (c) y (d).

### Módulos nuevos de CF6c

| Módulo | Qué es |
| --- | --- |
| `prisma/migrations/20261121120000_cf6_supresion` | M39: `PatientErasureRequest` |
| `lib/patient-erasure-{types,logic}.ts` | Piezas puras: códigos, copy, centinelas, `result` (zod), hash del alcance |
| `lib/patient-erasure-scope-internal.ts` | Alcance y clasificación (C-SUP3), canal service, sin escrituras |
| `lib/patient-erasure-confirm-internal.ts` | Emitir y canjear el link de `EMAIL_LINK` |
| `lib/patient-erasure-internal.ts` | **El único módulo que borra**: ejecución y `finalize` |
| `lib/portal-erasure.ts` | `requestAccountErasure` (portal, `PORTAL_SESSION`) |
| `lib/platform-privacy{,-types}.ts` | Las 7 actions de Plataforma y su DTO / copy |
| `lib/patient-account-archive-internal.ts` (opts) · `lib/platform-users.ts#archivePortalAccount` | Baja por Plataforma (C-SUP10) |
| `lib/email/templates-privacy.ts` | Mails de confirmación, resultado y constancia |
| `lib/legal.ts` (`LEGAL_NEXT`, `LEGAL_HISTORY`, flag) · `components/legal/{current.ts,legal-next-route.ts,next/*}` | Legales por versión y rutas `/proxima` |
| `lib/platform-legal.ts` · `lib/legal-notice-internal.ts` · `lib/platform-legal-read.ts` · `lib/email/templates-legal.ts` | Aviso de 15 días y su estado |
| `app/(legal)/privacidad/confirmar/*` · `app/(legal)/{terminos,privacidad}/proxima/page.tsx` | Link público y páginas de la versión próxima |
| `app/(platform)/plataforma/legales/**` · `components/plataforma/legal/*` · `components/plataforma/inbox/privacy-erasure-{card.tsx,logic.ts}` | Plataforma › Legales y la tarjeta «Supresión de datos» |
| `components/portal/auth/{onboarding-gate.ts,legal-update-form.tsx}` · `components/portal/profile/{delete-account.tsx,profile-copy.ts}` | Gate por versión, re-aceptación y la casilla de supresión |
| `tests/integration/cf6-{sup,leg}-*.test.ts` · `tests/unit/cf6-{sup,leg}-*.test.ts(x)` · `tests/unit/render/cf6-{sup,leg}-*.test.tsx` · `tests/e2e/cf6-{sup,leg}.spec.ts` · `tests/helpers/erasure-{cleanup,fixture}.ts` | M39, suites por sesión, guard, render y E2E |

## CF6d (18-nov-2026): QA y feedback del cliente antes del push único (M40, ADR-055)

Cuarta tanda de CF6 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §37; diseño en `wip-20/cf6d-design.md`,
hallazgos en `wip-20/cf6d-hallazgos.md`; AUDIT «Ronda CF6d»). Hace las decisiones de Martin del 18-nov sobre CF6a/b/c y el
feedback del cliente (6 ítems): la «Nota del consultorio» y el import (M40), «Mi perfil», las superficies públicas en
celular, el alta del portal precargada y sin error intermedio. Sale con el push único: **M36 → M37 → M38 → M39 → M40**.

### ADR-055 — «Nota del consultorio» (status: ACCEPTED, CF6d, 18-nov-2026)

**Contexto.** El cliente quería anotar algo por paciente al importar («llamar antes», «paga la hija»). No había ninguna nota
que no fuera historia clínica: `Patient.notes` está congelada desde M32 (ADR-046, C-HCR8) y fuerza la conservación en la
supresión (`LEGACY_TEXT`, C-SUP3); `PatientClinicalSummary` es clínica y por autor.

**Decisión (C-QF-NOTE1..8, M40).**
- **Modelo.** `Patient.officeNote` (TEXT, ≤ 2000 code points con al menos un carácter visible, CHECK) +
  `officeNoteUpdatedAt` / `officeNoteUpdatedByUserId` (la **última** edición; id de `UserProfile` sin FK, rastro; CHECK de
  sello: fecha y autor juntos, nota no nula exige sello, nota NULL con sello = «Borrada por…»). Nombre `officeNote`, no
  `clinicNote` (choca con `ClinicalNote`). Es **interna y no clínica**: no es HC ni `Patient.notes`.
- **Quién la ve y la edita.** Todo el que abre el perfil del paciente, en los tres niveles (`full`, `admin`, `basic`;
  Secretaria incluida, sin `patients.editAdmin`); soporte solo la ve. **El paciente no la ve nunca** (portal, mails,
  documentos, nada que se le entregue), ni la agenda, ni Recepción, ni Reportes, ni el CSV de pacientes, ni la HC exportada.
- **Escritores (C-QF-NOTE1).** Solo `setPatientOfficeNote` (`lib/patient-office-note.ts`, `"use server"`) y el commit del
  import. La action: soporte → «Soporte solo puede ver la nota.» → `writableError` → `rateLimit("pnote:<tenant>:<user>",
  30/min)` → zod (crudo ≤ 4000) + `normalizeOfficeNote` (pura, `lib/patient-office-note-logic.ts`: CRLF y CR sueltos → LF, sin
  controles, sin bidi ni U+200B/U+FEFF, ≤ 2 saltos seguidos, trim, `""` → `null`) → `patientAccessFor ≠ "none"` → **CAS sobre
  `officeNoteUpdatedAt`** (no `updatedAt`): mismo texto = ok sin escribir; `count 0` → «Alguien cambió la nota mientras la
  editabas. Recargá para ver la última versión.». El sello nuevo es siempre mayor que el leído (QF-PAT-D2). Guardar **sí**
  mueve `Patient.updatedAt` (QF-PAT-D1: el deshacer de un import la ve «modificada» y la conserva). Borrar algo que nunca
  existió no escribe (QF-PAT-D6). La nota se puede editar en una ficha archivada (QF-PAT-H4, decisión técnica del
  orquestador; igual que el domicilio).
- **Lectura, solo en el perfil (C-QF-NOTE2).** `patientCoreInTx` (`lib/patients-profile-internal.ts`) arma
  `officeNoteView: { text, stamp, editedAtIso, editedByName } | null` en las tres ramas con `lib/patient-office-note-internal.ts`
  (`OFFICE_NOTE_SELECT`, +1 sentencia solo si hay sello: `Membership JOIN UserProfile` por `{tenantId, userId}`). El nombre
  sale con `displayUserName` («Usuario sin nombre» para cualquier rol, ZB-8 de CF6d: desvío mínimo del `displayMemberName`
  literal, que firmaba «Profesional sin nombre» a una Secretaria); una membresía archivada sigue dando el nombre (es
  historia) y un id sin membresía en este consultorio da `null` («Editada · dd/mm»). La rama `full` **no** manda las 3
  columnas crudas (ZA-2 de CF6d: `PatientCore` las omite por tipo; antes viajaban en el RSC del perfil con el userId del editor).
- **Audit (C-QF-NOTE4).** `patient.officeNote.update { length, cleared, source: "profile" | "import"[, batchId] }`, nunca el
  texto; etiqueta «Nota del consultorio actualizada» en Actividad. Los logs tampoco llevan texto (ver «Redacción del DETAIL
  de Postgres», abajo).
- **UI (C-QF-NOTE5).** `components/patients/profile/office-note.tsx` debajo de la fila de datos del hero (`PatientHero`,
  `PatientAdminHero`) y entre los datos y el «Próximo turno» en `PatientBasicView`; en el celular, fila entera al final del
  hero. Título «Nota del consultorio», texto `pre-wrap` entero (sin recorte: ZB-2 de CF6d, decide Martin) y, en chico,
  «Editada por <nombre> · dd/mm» / «Borrada por…» (fecha AR). El Drawer (`office-note-drawer.tsx`) entra por `next/dynamic`
  (el perfil está a 1,9 kB de su techo): `FormField` textarea con rótulo «Nota del consultorio», contador «n / 2.000» en code
  points, hint «Nota interna del equipo: el paciente no la ve. No es historia clínica: lo clínico va en las fichas.»,
  dirty-guard, `useSaveAction` (`errorTo: "inline"`), borrar = dejarla vacía con `useConfirm` antes de `run`, CAS perdido →
  «Recargar» (`router.refresh()`, `// refresh-ok`) que conserva lo escrito y muestra «Última versión». «Cancelar» cierra
  directo (convención del Drawer; Esc, fondo y X preguntan). `canEditOfficeNote = !actor.support && writableError(actor) ===
  null` lo calcula la página.
- **Export (C-QF-NOTE6).** Solo el export completo del consultorio suma las 3 columnas (al final de `patients`).
- **Supresión (C-QF-NOTE7).** No fuerza la conservación (C-SUP3 es HC y plata); `LEGACY_TEXT` no cambia; se borra con la ficha.
- **Barreras (C-QF-NOTE8).** (a) `tests/unit/cf6d-office-note-allowlist.test.ts` (`[CF6D-LEAK0..6]`, AST): `officeNote*`
  solo en la allowlist con motivo; en `lib/patient-import.ts` solo como `"officeNote" IS [NOT] NULL`; `officeNoteView` solo en
  tipos, loader, la action y los componentes del perfil; ratchet exacto de lecturas de la ficha sin `select` (también
  `update`/`create`/`upsert` cuyo resultado se usa) en el portal, Reportes, el turnero público, `app/(portal|booking|sede)`,
  `app/api/portal`, `lib/email`, `lib/whatsapp` y los exports (`LEAK4_ALLOW = { "lib/public-booking-internal.ts": 3,
  "lib/tenant-export-internal.ts": 1 }`, ZA-3); ratchet de `patient: { include` (`lib/bookings.ts: 1`, QF-LEAK-H1). (b)
  `tests/integration/cf6d-note-leak.test.ts` (`[CF6D-LEAK-B0..B7]`): centinela en la nota y `JSON.stringify` de los símbolos
  reales del portal (19 lecturas), la agenda, el drawer del turno, `/sala`, Reportes, el CSV, el ICS y la HC impresa / PDF;
  B0 = control positivo (el perfil la trae **una** vez).

**Consecuencias.** Una lectura futura de la ficha entera sin `select` que llegue a una superficie del paciente la
filtraría: la custodian los dos guards. `listBookingsInRange` (`lib/bookings.ts`) sigue leyendo la ficha con `include`
(proyecta campo por campo; pasarla a `select` en la próxima sesión serial de `bookings.ts`, QF-LEAK-H1).

### Enmiendas de CF6d a ADR-047 (Importar pacientes, C-QF-IMP1..10)

- **C-IMP5 enmendado (C-QF-IMP5).** «Nunca escribe `notes`, `diagnosis*` ni HC; escribe `officeNote` **solo si está
  vacía**, desde `PatientImportRow.note`, con sello = (T, el que importa)». Nota de cada paciente = la primera no nula de sus
  filas por `rowNumber`. Altas: en el `createManyAndReturn`; existentes: `COALESCE("officeNote", $n)` con el sello en `CASE
  WHEN "officeNote" IS NULL` (también en OVERWRITE: la nota nunca se pisa). Si la ficha ya tenía **otra** nota, queda la suya
  y la fila que traía nota suma `NOTE_KEPT` («La ficha ya tenía una nota del consultorio: no la cambiamos.», QF-COMMIT-D1) en
  la misma sentencia del APPLIED. Un SAME con nota para escribir hace UPDATE y cuenta como «completó vacíos». DISCARD y ERROR
  no escriben. Audit `patient.officeNote.update { source: "import", batchId }` por ficha (`auditInTx` en loop, no
  `createMany`, por `withSupportSession`, QF-COMMIT-D3); `patient.import.fill` / `.reactivate` suman `"officeNote"`.
- **«Ya importado» (C-QF-IMP1/2).** Una unidad FILL o SAME cuyo paciente tiene una fila `APPLIED` en un lote `COMMITTED`
  distinto lleva el aviso `PREV_IMPORTED` en la líder, `data.prevImport = { batchId, committedAtIso }` (el más reciente) y
  `DISCARD` precargado en todas sus filas con `decidedById` NULL («lo propuso el sistema»). Nunca REACTIVATE, CONFLICT, NEW
  ni MERGED. Pestaña «Ya importados» (después de «Completar vacíos», que las excluye); «Errores y advertencias» no lista las
  filas cuyo único aviso es `PREV_IMPORTED`, que tampoco suma a `withWarnings`. Banner en DRAFT: «N pacientes de este archivo
  ya se importaron (el dd/mm/aaaa). No se importan de nuevo salvo que elijas «Completar vacíos».» (tono sky). Se recalcula
  en cada re-mapeo.
  - **Forma de la consulta (enmienda de forma, INT-W2-H1 + QF-STG2).** La `LEFT JOIN LATERAL … LIMIT 1` por paciente del
    contrato elegía, con estadísticas viejas (un lote grande recién confirmado), el índice de M33b recorrido entero por
    paciente: O(N²), medido. Un CTE `DISTINCT ON` + `LEFT JOIN` también cayó (4 s con 6.000: el planner lo ponía del lado
    interno de un Nested Loop). Quedó: un CTE `prev AS MATERIALIZED` que lee **una vez** las filas `APPLIED` (literal, para el
    parcial de M40) con `resultPatientId IS NOT NULL` de lotes `COMMITTED` ≠ el actual del consultorio (`DISTINCT ON` por
    paciente, el `committedAt` más reciente, desempate por `batchId`), lo agrega en un mapa `jsonb` y cada paciente lo busca
    por id con un sub-SELECT no correlacionado (InitPlan: sin join). O(filas) + O(pacientes · log), +0 sentencias
    (`existingSnapshotSql`, `lib/patient-import-stage-internal.ts`). Lo custodia `[CF6D-STG3]` (6.000 + 6.000, sin ANALYZE y
    con estadísticas desfasadas, plan a medida y genérico, 3 roles).
- **Nota por fila (C-QF-IMP3/4).** `setImportRowNote(batchId, rowNumber, note | null, expectedVersion)` (`lib/patient-import.ts`):
  `importGate` → `limited("decide")` → zod → `normalizeOfficeNote` → `lockDraft` (COMMITTING = `closed`) → CAS de versión;
  ERROR → «Esa fila no se importa»; crudo > 4000 → `OFFICE_NOTE_COPY.tooLong` (ZB-7). Sin audit (es staging), sin texto en
  logs. En la UI va con el mismo guardado y la misma versión que las decisiones (`saveNote`); el Drawer
  (`row-note-drawer.tsx`) se ofrece en la líder, en filas SPLIT y de conflicto, y en cualquier fila que ya traiga nota;
  nunca en ERROR. Con la unidad en «No importar» el Drawer avisa que la nota llega a la ficha solo si la vuelven a incluir
  (ZB-1). El re-mapeo guarda `{ rowNumber, note }` antes del `deleteMany` y las repone.
- **«No importar» (C-QF-IMP8/9).** `DISCARD` = «No importar», pastilla «No se importa», vuelta «Volver a incluir» (en «Ya
  importados»: «Completar vacíos»), resultado «Marcado «No importar»»; la opción del mapeo pasa a «Ignorar columna». El
  botón va en la fila líder de cada unidad sin conflicto (QF-UR-D1). La barra de confirmar usa `summary.ready` del server
  (solo DRAFT, `readyCountsFrom` en `lib/patient-import/ready-counts.ts`): «X no se importan» suma «No importar» y «Ya
  importados»; un SAME con nota para escribir cuenta en `filled` (igual que el resultado).
- **Reporte (C-QF-IMP7).** Columna «Con nota» («Sí» o vacío) por una segunda consulta de `rowNumber`; el texto nunca se lee.
- **«Aplicar a todas» (C-QF-IMP10).** `bulkInsurerMaps` (puro, `commit-logic.ts`): «Usar la sugerida» (una sugerida que ya no
  está viva → texto), «Dejar como texto» o «Particular (sin obra social)», con `useConfirm`, un llamado a
  `setImportInsurerMap` por tramo de ≤ 2000 (el server valida todo o nada, no cambió). Las obras sociales archivadas ya no
  vienen en el DTO del lote (QF-UC-H1, preexistente de BC4, `[CF6D-INT3-1]`).
- **Purga, supresión y deshacer (C-QF-IMP6).** Purga y supresión ponen `PatientImportRow.note` en NULL. El deshacer no
  cambia: las notas puestas en fichas existentes no se revierten (lo dice `confirmBody`).

### Enmiendas de CF6d a ADR-054 (supresión) y al logging

- **Mail con el borrado de fichas apagado (ZB-2 de CF6c, enmienda de C-SUP12).** `PRIVACY_ERASURE_TERMS_PENDING_COPY`
  (`lib/email/templates-privacy.ts`) = «En estos consultorios tu ficha no tiene historia clínica ni registros de cobro, pero
  todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.» (`[CF6-TOK-M5]`).
- **El lote del import en la supresión (SUP-ERASE-H3, criterio corregido).** El encabezado guardado es la fila 1 del archivo
  y nunca entra al staging. En el paso 8, por ficha borrada, `clearImportHeadersInTx` (`lib/patient-erasure-internal.ts`)
  lee los lotes **no purgados** del consultorio y compara en memoria: si una celda del encabezado coincide con el DNI
  normalizado (≥ 4 dígitos, también CUIT), un email (de la ficha o de la cuenta), la clave de teléfono, o si las celdas cubren
  el nombre completo (≥ 2 palabras, todas del nombre: criterio estricto, QF-SUP-D1, decisión técnica del orquestador), vacía
  `mapping` (`header` y `fields` en `[]`) **y** `fileName` (NULL). Si solo el nombre del archivo nombra a la persona, se vacía
  solo `fileName` (QF-SUP-H1, ZF1). Siempre `updateMany`, nunca `delete` (`[ARC-G7]`). Un borrador que pierde su encabezado
  no se puede re-mapear: hay que volver a subirlo (QF-SUP-D2). `[CF6D-SUP3]`, `[CF6D-ZF1-9]`.
- **La nota en la supresión.** `officeNote` se va con la ficha; `PatientImportRow.note` de sus filas a NULL (`[CF6-ERASE1]` con
  centinela).
- **Redacción del DETAIL de Postgres (ZA-1 de CF6d, `lib/redact.ts` + `lib/error-report.ts`).** Un error de Prisma sobre
  `Patient` traía la fila entera («Failing row contains (…)», nombre, teléfono, DNI, la HC congelada y ahora la nota) en
  `e.message`, que iba a logs y a Sentry. `STRING_RULES` tapa «Failing row contains» **hasta el final del string**
  (`[\s\S]*$`: el raw P2010 trae saltos de línea reales) y los valores de «Key (cols)=(vals)» de 23505 / 23503 / 23P01 (con
  columnas con paréntesis anidados, `patient_dni_norm("documentId")`). `serializeError().stack` = solo los frames `at …`.
  `redact` corre en el `logger` y en el `beforeSend` de Sentry. El catch del tramo del commit del import loguea solo `{
  tenantId, batchId, err: name, code }` sin Sentry (W2-REV-4). `[CF6D-ZF1-1..4]`.

### «Mi perfil», superficies públicas y alta del portal (CF6d)

- **«Mi perfil» (C-QF-PRF; nota a ADR-038).** La foto de la persona (y la matrícula si atiende) vive desde CF6d en la pestaña
  personal `mi-perfil` de Configuración, **primera de las personales**, para todo miembro (no soporte ni demo; `miPerfilTabFor`,
  `lib/configuracion-page-loader.ts`). El switch «Mostrar mi foto en el turnero y la sede» y la matrícula, solo si atiende.
  «Mi agenda» perdió la tarjeta y termina en «Tu foto y tu matrícula están en [Mi perfil].» (link sin comillas, molde de la
  línea «Avisos»). Entradas «Mi perfil» → `/configuracion?tab=mi-perfil` (`MY_PROFILE_HREF`, `components/layout/my-profile-href.ts`)
  en los tres menús de cuenta: el del topbar (`topbar-account-menu-panel.tsx`), el «Más» de la PWA (`mobile-nav-drawer.tsx`)
  y el **«Menú de perfil» de la barra lateral** (`components/global/profile-menu.tsx`, el chrome default de escritorio;
  QF-E2E-B-H1). `initialConfigTab` no cambió. `<ConfiguracionClient key={rawTab ?? ""}>`: una navegación con otro `?tab=`
  remonta (QF-PRF-H1). La barra superior (`.topbar`) tiene `position: relative; z-index: 40` (debajo del backdrop del Drawer,
  45): antes el contenido de `<main>` tapaba su menú de cuenta y el «Más ▾» (QF-E2E-B-H2, preexistente de MB2).
- **Superficies públicas (C-QF-PUB, solo CSS y markup, 0 kB de JS).** Sede `/<slug>`: profesionales en 2 / 3 / 4 columnas
  (< 768 / 768-1023 / `--k-desktop`; con «modo tablet» forzado, 3), tarjeta vertical con foto arriba (72 en celular por `zoom`,
  96 en desktop), servicios recortados a 3 con «y N más», botón al pie alineado; la barra fija es opaca (`#f7fafd`, sin blur por
  D-VX9). Turnero en < 561 px: header en 2 filas con radio `--r-lg` (nombre con elipsis + «Iniciar sesión»; horario en una
  línea con `title`), sin el eyebrow que repetía el nombre, stepper «Paso N de 4 · Etiqueta» + 4 puntos; paso 1 con `.proGrid`
  de 2 columnas y foto de 64 arriba (`.grid2` intacto); «MN 12345» con espacio duro.
- **Alta del portal (C-QF-PORT).** `/portal/incorporacion` precarga nombre, apellido, DNI y celular desde **la ficha ya
  vinculada** (`Patient.userId = me.id AND archivedAt IS NULL`, `me` de `getPortalUser()`; la del `slug` de `next` o, si no,
  solo si hay exactamente una), campo por campo detrás de `PatientUserProfile` y antes del nombre de Google; nunca por email,
  token, `ks_claim` ni un pedido de vínculo; la fecha de nacimiento no (`lib/portal-onboarding-prefill-internal.ts`). Las
  actions que hacen `redirect()` y devuelven un objeto declaran `Promise<T | undefined>`, y los forms tratan `undefined`
  como «navegando» (`components/portal/auth/redirect-result.ts`): se fue el «Algo falló al guardar» de 1 segundo. Ratchet
  `tests/unit/cf6d-redirect-result.test.ts`.
- **Guardas contra regresiones (C-QF-GRD).** `tests/unit/cf6d-feature-map.test.ts` (mapa por rol de pestañas y entradas de
  los tres menús) y `tests/unit/cf6d-orphans.test.ts` (módulos y exports `"use server"` sin llamador alcanzable desde
  `app/**`, allowlist exacta con motivo; un `import type` hacia un `.tsx` no lo monta, ZA-7). Detalle en TESTING.

### Módulos nuevos de CF6d

| Módulo | Qué es |
| --- | --- |
| `prisma/migrations/20261122120000_cf6d_nota_consultorio` | M40: `Patient.officeNote*`, `PatientImportRow.note`, 3 CHECK y el parcial de «Ya importados» |
| `lib/patient-office-note{,-internal,-logic}.ts` | La nota: action, lectura con sello, normalización y copy |
| `lib/patient-import/ready-counts.ts` | Reductor puro de la barra de confirmar (`summary.ready`) |
| `lib/portal-onboarding-prefill-internal.ts` · `components/portal/auth/redirect-result.ts` | Precarga del alta del portal y «navegando» |
| `components/patients/profile/office-note{.tsx,-drawer.tsx,.module.css}` · `components/patients/import/review/row-note-drawer.tsx` | UI de la nota en el perfil y en la revisión del import |
| `components/configuracion/panels/mi-perfil-{panel.tsx,logic.ts}` · `components/layout/my-profile-href.ts` | «Mi perfil» |
| `tests/{integration,unit,unit/render,e2e}/cf6d-*` · `tests/e2e/support/cf6d{,-ui}.ts` | M40, suites por sesión, guards, render y E2E |

## GA corrida 6 (21-nov-2026): oferta configurable y sitio del consultorio en niveles (M41, M42, ADR-056)

Plan `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §5.3 (SIT) y §5.9 (OFE); diseño `wip-20/ga-c6-design.md`
(contratos C-OFE* / C-SIT* en §5) con los recortes del 21-nov ([brief](plannings-claude/ga-corridas-6-7-brief.md)); AUDIT
«Ronda GA · corrida 6». Sale con el push único después de CF6: **M40 → M41 → M42 → M42b**, todas antes del deploy. M42b
(`UserProfile.sessionsValidAfter`) es solo la columna: su uso (corte de sesiones al cambiar contraseña o email) es de SET
(corrida 7).

### ADR-056 — Sitio del consultorio en niveles (status: ACCEPTED, GA corrida 6, 21-nov-2026)

**Contexto.** La sede `/<slug>` (CF3, ADR-036) publicaba lo mismo para todos. GA vende el sitio en tres niveles: **Base**
(incluido), **Sitio** ($ 149.000 por única vez, o bonificado con el pago anual en Consultorio o Clínica) y **Sitio PRO** (a
presupuesto, sin producto).

**Decisión (C-SIT*, M42).**
- **Modelo.** Tres tablas con `tenantId` y RLS: `TenantSite` (ajustes: `baseLayout` CENTERED/SPLIT, `template`, textos,
  pedido, permiso de `/consultorios`), `TenantSiteGrant` (otorgamientos) y `TenantSiteImage` (imágenes en
  `practice-assets`, claves armadas por el server y atadas al consultorio por CHECK). Más `Location.arrivalNote`,
  `SupportThread.topic` y `Practitioner_bio_check`. **`Tenant` no se altera.** TEXT + CHECK, sin enums.
- **Nivel calculado, sin columna** (`lib/site-tier.ts`, puro). Hay Sitio si hay un otorgamiento vivo; `ANNUAL_BONUS` solo
  cuenta con la suscripción al día (modo efectivo, `publicSurfacesOpenFor`) y fuera de Individual. Fuentes: `LEGACY` (backfill
  de M42 para lo ya publicado), `PLATFORM`, `PURCHASE` y `ANNUAL_BONUS`; `LEGACY` y `PURCHASE` son permanentes (CHECK).
  Nada se «degrada» escribiendo: bajar a Individual o dejar de pagar vuelve a Base con todo guardado, y al volver reaparece
  igual. `siteTierStatus` da lo que pinta la UI, con `paused` = `unpaid` | `cancelled` | `plan` | **`account`** (suspendido o
  dado de baja por Plataforma; C6-ZA-10).
- **Publicación (C-SIT13).** Solo suspendido y dado de baja (modo real) dan 404; **solo lectura ya no despublica**: con
  `enforce` cierra el turnero y lo que sale de él (sin «Sacar turno»), el resto sigue.
- **Render (C-SIT5).** Un despachador en el server (`components/sede/site-view.tsx`) sobre el DTO cerrado: Base →
  «Centrada» o «Partida»; Sitio → `template` NULL = **clásico** (`sede-page.tsx`, congelado: C-SIT14) o «Precisa». El CHECK
  admite `CALIDA` / `PRECISA` / `EDITORIAL`, pero hoy solo «Precisa» está construida y las otras dos caen en ella. Lo que el
  nivel o el estilo no muestran no viaja en el DTO (C-SIT3; la foto del profesional, solo si el estilo la pinta: C6-ZA-11).
  OG por nivel.
- **`/consultorios` (C-SIT17).** Permiso propio (`TenantSite.showcaseListed`, lo prende el Titular; nunca soporte),
  independiente del directorio y de `DIRECTORY_MODE`; Plataforma oculta con motivo. DTO sin mails, teléfonos, precios ni
  profesionales. Visible desde el día 1, indexable con `SHOWCASE_INDEX_MIN` = 3.
- **Pedido y Sitio PRO (C-SIT18).** `SITE_PRO` no entra como valor del enum de origen: es `SupportThread.topic`
  (`SITE_REQUEST` para «Pedir el Sitio», hilo TENANT; `SITE_PRO` para `/contacto?motivo=sitio-pro`, hilo LEAD). Un pedido
  vale mientras su ticket esté abierto (C6-ZA-2). Plataforma › Sitios otorga y revoca con motivo (la auditoría guarda solo
  su largo, C6-ZA-7).

**Diferido (recortes del 21-nov).** Demos y vista previa con link privado (`previewNonce` queda en el SQL sin uso), estilos
«Cálida» y «Editorial», portada y galería. Sitio PRO: dominio propio y tema dedicado, sin producto.

**Oferta configurable (OFE, M41; sin ADR propio: ADR-058 queda para el pago anual de BIL).** Dos tablas globales sin
`tenantId`: `SaasOfferConfig` (una fila `'default'` con lo vigente: % anual, oferta lanzamiento, precio del Sitio, etapa) y
`SaasOfferChange` (historial **solo inserción**, con trigger, y «rige desde»). Los días de prueba siguen en
`SaasPlanConfig.trialDays`, pero sus cambios pasan por el mismo historial. La cara pública lee `getPublicOffer`
(`lib/saas-offer-public.ts`, `unstable_cache` con fallback a `OFFER_DEFAULTS`); el cron diario aplica lo programado
(`runOfferChanges`, etapa `offer`). **Un cambio que rige ya pisa también los pendientes futuros del mismo tipo y plan**
(D-OFE-9, C6-ZA-1). La etapa «lista» / «anual» reemplaza a `PRICING_STAGE` (queda como fallback) y **nace en «lista»**: prenderla es de Martin,
con el cobro del año resuelto (C-OFE4).

## GA corrida 7 (21-nov-2026): Configuración por secciones y seguridad de la cuenta (ADR-061; usa M42b)

Plan `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` (SET); diseño `wip-20/ga-set-design.md` (C-SET1..24,
D-SET-1..27); AUDIT «Ronda GA · corrida 7»; seguridad en [SECURITY §37](SECURITY.md#seguridad-cuenta). Sin migración nueva:
M42b (corrida 6) sale en el push único después de M42.

### ADR-061 — Configuración por secciones y seguridad de la cuenta (status: ACCEPTED, GA corrida 7, 21-nov-2026)

**Contexto.** Configuración era una barra de pestañas planas, con la misma opción editable en dos o tres lugares (contacto,
turnero propio, plazos, matrícula) y la ficha del profesional distinta según la puerta. Cambiar la contraseña o el email
con sesión no existía, y cerrar las otras sesiones «tardaba hasta una hora» (PF-0b, SECURITY §11.1).

**Decisión.**
- **Registro único** (`lib/path-hints.ts`): `CONFIG_TAB_KEYS` (26 claves), `CONFIG_TAB_GROUPS` (8 secciones: Mi cuenta,
  Consultorio, Agenda y turnos, Cobros, Equipo, Suscripción, Datos, Ayuda), rótulos y descripciones. Server, barra,
  path-hints, buscador y tests leen de ahí; quién ve cada pestaña sigue en `components/configuracion/controls.tsx`.
- **Barra** (`components/configuracion/config-nav.tsx`): barra lateral en compu; en el celular, lista → panel con
  «‹ Configuración». Reemplaza a la barra de pestañas planas.
- **Alias** (`CONFIG_TAB_ALIASES`): ninguna URL vieja se rompe. Los que no dependen del hash los resuelve el server con
  `redirect()` (hoy `mis-fichas`); los que dependen del `#`, el cliente al montar. Un alias nunca abre una pestaña que el
  lector no ve.
- **Hogar único:** cada opción se edita en una sola pestaña, marcada con `data-set-home`; las otras puertas muestran el
  estado con un enlace (`data-set-link`). Lo custodia un test. El contacto del consultorio tiene un solo módulo
  (`lib/clinic-contact.ts`) y la ficha del profesional es la misma por Mi agenda y por Profesionales (mismas filas y
  actions).
- **Buscador «¿Dónde cambio…?»:** el índice (`config-search-index`) se pide con `import()` en el primer foco; el JS inicial de
  `/configuracion` no lo lleva.
- **Seguridad de la cuenta:** siete actions en `lib/account-security.ts` sobre el núcleo `lib/account-security-internal.ts`,
  sin `getActor` (sirven a un superadmin sin consultorio). La pestaña `seguridad` y `/cuenta/seguridad` montan las mismas
  piezas de `components/account/`.
- **Corte de sesiones** (`UserProfile.sessionsValidAfter`, `lib/session-cutoff.ts`): todo token con `iat` anterior al corte
  no entra. Se lee en la misma sentencia de las membresías (`getAccessSnapshot`) y, donde no hay foto, con una lectura por
  PK memoizada por request. Falla cerrado.
- **Portal:** «Mi cuenta» (hub, `/portal/perfil`) y «Mis datos en <consultorio>» (`/portal/c/<slug>/perfil`); las URL no
  cambian y `/portal/ajustes` redirige a `/portal/perfil#cuenta`.

**Consecuencias.** Sumar una pestaña = una clave, su grupo y su rótulo en el registro, más su visibilidad en
`controls.tsx`. Mover una opción = mover su `data-set-home` y dejar un alias si cambia la URL. El cambio de email depende de
S20/S21 contra el Supabase real (EXTERNAL-CONFIG §0.23). Si GoTrue no revoca, el corte frena las otras sesiones solo hasta
que renueven el token (`othersClosed: false`, la pantalla ofrece reintentar). «Ayuda» del portal la hace AYU.

## GA WA2 (24/25-nov-2026): WhatsApp v2, teléfonos E.164, modal de turnos, precios y `/condiciones` (M42c, M42d, ADR-062)

Plan `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §13 (decisiones 1-8 de Martin del 24-nov); diseño
`wip-20/ga-wa2-design.md` (C-TEL-1..3, C-WA2-1, defaults D-WA2-*, D-TEL-*, D-BK-*); AUDIT «Ronda GA · WA2»; seguridad en
[SECURITY §38](SECURITY.md#whatsapp-v2). Tanda pre-push: sale en el push único después de M42b, **M42c → M42d**, las dos
antes del deploy y con `WHATSAPP_MODE=off`. M42d (precios, prueba de 30 días, oferta hasta el 31-03-2027 y etapa anual) es
solo datos y no tiene ADR propio: es la oferta de OFE (ADR-056) cargada con el mismo rastro que Plataforma. El modal «Nuevo
turno» (BK) y `/condiciones` (LEGC) tampoco: ver la Ronda.

### ADR-062 — WhatsApp v2 y teléfonos E.164 (status: ACCEPTED, GA WA2, 25-nov-2026)

> Enmienda a ADR-029 (T6): la cuenta deja de ser una por consultorio.

**Contexto.** T6 (ADR-029) dejó WhatsApp completo pero probado solo contra el Meta falso y con **una cuenta por
consultorio** (`WhatsAppAccount_tenant_live_key`). Martin pidió (24-nov): que un consultorio sin número propio pueda avisar
desde el número del profesional, que ese profesional lo siga usando en su celular, aviso cuando el equipo cancela, un solo
recordatorio por turno (el mail/push de las 08:00 se duplicaba con el WhatsApp de las 18:00), respuesta automática editable
(la fija decía «este número no lee los mensajes», falso con coexistencia, y podía publicar el mismo número de la API y
armar un bucle) y la casilla de consentimiento tildada de entrada si el consultorio lo elige. Los teléfonos se guardaban
crudos y mezclados (~22 inputs sin componente común, links `wa.me` con dígitos crudos).

**Decisión.**
- **Remitente por turno (C-WA2-1, `lib/whatsapp/sender.ts`, decisión 1).** `resolveWaSender`: la cuenta del consultorio
  ACTIVE en el modo vigente → si no, la del profesional del turno (ACTIVE, mismo modo, membresía viva) → si no,
  `no_account`. Deciden las llaves y la plantilla **de la cuenta elegida**, sin segunda caída (un consultorio en SETUP o
  REAUTH cae al profesional). Las cuentas vivas salen de `getLiveAccountsCached(tenantId)` → `{ clinic, byPractitioner }`,
  0 sentencias en caliente; el despacho re-chequea en la misma sentencia que el profesional siga activo (ZA-2): un
  suspendido o archivado no envía, aunque su cuenta siga conectada.
- **Cuenta por profesional (M42c, decisión 5).** `WhatsAppAccount.practitionerId` (FK compuesta a `Practitioner(id,
  tenantId)`, RESTRICT), dos parciales vivos (`…_tenant_clinic_live_key`, `…_tenant_practitioner_live_key`) y DROP del índice
  viejo: excepción a «solo aditiva» aprobada por Martin (precedente M6). `phone_live_key` y `waba_live_key` siguen
  **globales**: un número o WABA vive en una sola cuenta de toda la plataforma (D-WA2-2). El consultorio se conecta en
  Configuración › WhatsApp; el número propio, en la pestaña personal «Mi WhatsApp» (`?tab=mi-whatsapp`, molde de «Mi
  Mercado Pago»), siempre el del actor: nadie conecta por otro. Quien conecta paga en Meta (D-WA2-3).
- **Coexistencia.** El alta pide `featureType: "whatsapp_business_app_onboarding"` por pedido (la casilla aparece solo con
  `WHATSAPP_SIGNUP_FEATURE`); acepta `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` con solo `waba_id` y resuelve el único número
  con `/{waba}/phone_numbers`. Sin `/register` ni PIN: se verifica con `is_on_biz_app` y `platform_type`. La cookie del alta
  lleva alcance, profesional y coexistencia (`k`/`p`/`f`). Con coexistencia la respuesta automática nace apagada y **no** se
  sincronizan contactos, historial ni ecos (los campos `smb_*` / `history` se ignoran con 200, D-WA2-6). Supuestos de Meta:
  `diagnose-whatsapp` S14..S19.
- **Consentimiento por defecto (decisión 2).** `Tenant.waConsentDefault*` (M42c, con CHECK que ata fecha, autor y versión).
  Lo prende el Titular o co-titular aceptando la declaración `wa-default-2026-11-v1`. Con eso, la casilla aparece
  **pretildada con el texto legal a la vista** en el alta del staff, el modal de turno con paciente nuevo, el turnero y el
  portal, solo si el paciente no respondió nunca (un REVOKED nunca se pretilda; «Editar paciente» no pretilda, D-WA2-11). Sin
  alta masiva. El audit `patient.whatsapp_consent` suma `preset`, que el server confirma (no le cree al cliente). Texto
  `wa-2026-11-v2` (suma «se cancelan» y «o del profesional que te atiende»); los v1 siguen valiendo. BAJA por cualquier
  cuenta revoca en todo el consultorio y cancela la cola de todas sus cuentas.
- **Aviso de cancelación (D-WA2-7).** `cs_turno_cancelado_v1` (uno, clave `bx:`) y `cs_turnos_cancelados_v1` (lote, `bxs:`
  con `seriesCount`). Sale solo si lo canceló el equipo (`STAFF` / `BLOCK` / `PLAN`), el turno era futuro, hay
  consentimiento con el número actual, el paciente conocía el turno (hubo aviso enviado o no es «recién creado») y la cuenta
  elegida tiene el aviso prendido y la plantilla aprobada al encolar. Nunca con `PATIENT_*`, `ARCHIVE` ni `HOLD_LAPSED`. El
  despacho re-chequea que siga cancelado y en el mismo horario. En un replan, las cancelaciones se encolan antes que «tenés N
  turnos» (ZA-3).
- **Recordatorio único (D-WA2-8/9).** `reminderWillSend` (`lib/whatsapp/logic.ts`) es la única fuente: la usan el cron de
  las 18:00 y la predicción de las 08:00. Los turnos cubiertos por WhatsApp no se reservan ni se mandan por mail ni push
  (solo con `WHATSAPP_MODE ≠ off`, por `import()` dinámico). La hora queda fija a las 18:00.
- **Respuesta automática editable (D-WA2-13).** `lib/whatsapp/auto-reply.ts`: hasta 600 caracteres con `{consultorio}`,
  `{telefono}`, `{email}` y `{turnero}`; NULL = el texto de antes. `{telefono}` nunca es el propio número de la cuenta; un
  mensaje desde otro número vivo del consultorio da `own_number` y no se responde; tope de una cada 24 h por cuenta y número.
- **Plataforma (D-WA2-15).** Una fila por cuenta (consultorio o profesional con iniciales, coexistencia, estado, calidad,
  plantillas n/7), «Forzar desconexión» con motivo y «Resincronizar plantillas»; nunca teléfonos completos. El cron completa
  las plantillas que falten y reintenta una NOT_SUBMITTED una vez por día (ZA-4).
- **Teléfonos E.164 (C-TEL-1..3).** `lib/phone.ts` (puro, sin librerías): `parsePhone` da celular AR `+549…`, fijo AR
  `+54…` o extranjero `+cc…`, con `phoneKey` para comparar (ignora el 9) y `waMeHref` para todo link de WhatsApp.
  `lib/phone-schema.ts` (`phoneField` / `phonePatchField`) es la única forma de validar un teléfono en un schema y siempre
  devuelve E.164. `components/ui/phone-input.tsx` es el único input de teléfono: adorno «+54», «Se guarda como …» con
  «WhatsApp ✓» o «Es un fijo», interruptor Celular / Fijo solo con un número ambiguo (D-TEL-1). Lectura tolerante y E.164 al
  escribir, **sin backfill** (D-TEL-2); un teléfono no tocado no viaja en la edición (D-TEL-4). Extranjeros con `+` aptos
  para WhatsApp (D-TEL-3), salvo `Practitioner.contactWhatsapp` (CHECK `+549`). Los ratchets de inputs y schemas quedaron en
  0; los shims `lib/phone-e164.ts` / `lib/phone-format.ts` quedan `@deprecated` solo por sus tests (ratchet de imports en 0).

**Alternativas descartadas.**
- **Segunda caída** (si la cuenta elegida no tiene la plantilla, probar con la otra): dos remitentes posibles para el mismo
  turno confunden al paciente y duplican llaves. Se elige una y, si no puede, no hay aviso.
- **Mantener una cuenta por consultorio y sumar el número del profesional como «alias»**: Meta factura y aprueba plantillas
  por WABA; cada número es una cuenta con su credencial, su calidad y su medio de pago.
- **Sincronizar contactos, historial y ecos de coexistencia** (`smb_*`, `history`): traería mensajes y contactos personales
  del celular del profesional, que no son del consultorio. Fuera de alcance (plan §13.9).
- **Alta masiva del consentimiento** para los pacientes existentes: el consentimiento tiene que venir de un acto del
  paciente con el texto a la vista; la casilla pretildada aplica solo a cargas nuevas.
- **`libphonenumber-js`**: pesa en el bundle de `/agenda` (179,9/180) y las reglas argentinas (9, 15, áreas de 2-4 dígitos)
  ya estaban en el repo.
- **Backfill de teléfonos en la migración**: tocaría `Patient.phone` de todos los consultorios con datos reales sin forma de
  revisar caso por caso; queda un dry-run para después (`pre.M42c.phoneShapes` cuenta las formas, sin PHI).
- **Recordatorio por los dos canales**: dos avisos del mismo turno con horas distintas.

**Consecuencias.**
- WhatsApp sale apagado (`WHATSAPP_MODE=off`) y se prende cuando Meta apruebe, sin redeploy de código: checklist en
  [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp). Los textos de las 7 plantillas, del consentimiento v2 y de la
  casilla pretildada los revisa el abogado antes de `live` ([LEGALES-ABOGADO](LEGALES-ABOGADO.md) A22-A24).
- Toda superficie nueva con teléfono usa `PhoneInput` + `phoneField`; los ratchets (`ga-tel-input`, `ga-tel-schema`) están
  en 0 y un caso nuevo es un error. Comparar teléfonos = `phoneKey`, nunca los dígitos.
- Archivar o suspender a un profesional corta sus envíos, pero su cuenta queda conectada y sigue reteniendo el número
  hasta que el consultorio o Plataforma la desconecten (pregunta abierta en la Ronda).
- Lo que ya estaba en prod sigue igual: el código viejo escribe cuentas con `practitionerId` NULL, que siguen siendo únicas
  por el parcial del consultorio.

## GA hotfix post-deploy (29/30-nov-2026): enmiendas a ADR-050, ADR-055 y ADR-056 (M42e)

Hotfix con la salida a prod ya hecha (M36 → M42d en prod el 29-nov). Una migración, **M42e** `hf_pasaporte` (solo local,
pendiente en prod: [RUNBOOK «M42e en prod»](MIGRACIONES-RUNBOOK.md#m42e)): `Patient.passport`, `PatientUserProfile.passport` y
`Booking.agendaHiddenAt` / `agendaHiddenByUserId`. **Sin ADR nuevo**: el pasaporte y la X «No mostrar» son campos y reglas de
lectura chicas (AUDIT [«Ronda GA · hotfix post-deploy»](AUDIT.md#ronda-ga-hf)); lo que cambia contratos vigentes son estas tres
enmiendas.

### Enmienda de HF-NOTE a ADR-055 (C-QF-NOTE5: la nota recortada y «Agregar nota» en las acciones)

- **Antes (C-QF-NOTE5, ZB-2 de CF6d):** `pre-wrap` entero, sin recorte, y «Agregar nota» suelto debajo de los datos del hero.
- **Ahora (decisión de Martin, 29-nov).** En el hero, la nota cargada es un recuadro discreto **recortado a 2 renglones**
  (`office-note.module.css:90-92`); con 140 caracteres o más, o con un salto de línea (`officeNoteNeedsMore`,
  `components/patients/profile/office-note.tsx:191-196`), ofrece «Ver todo» / «Ver menos», que la despliega ahí mismo (soporte
  y el modo lectura no abren el Drawer y tienen que poder leerla entera). **Sin nota, el hero no ocupa lugar:** «Agregar nota»
  va en la fila de acciones, junto a «Agregar turno» y fuera del «⋯» del celular (`OfficeNoteAddButton`, `office-note.tsx:245`;
  `hero.tsx:539`), con el aspecto de los secundarios; el recuadro y ese botón comparten un solo estado. En la vista `basic` la
  tarjeta sigue mostrando el vacío con su «Agregar nota».
- **Drawer.** El rótulo «Nota del consultorio» queda solo para el lector (`k-sr-only`, `office-note-drawer.tsx:152`: visible
  repetía el título), el pie se alinea como el de «Editar paciente» y el textarea mide ~7 renglones y crece; ayuda y contador en
  la misma línea. Todo lo demás de ADR-055 (modelo, escritores, CAS, audit, barreras C-QF-NOTE1..4 y 6..8) **no cambia**.
- Test: `tests/unit/render/hf-note.test.tsx` (`[HF-NOTE1..3]`).

### Enmienda de HF-ARC a ADR-050 (C-ARC2: quién archiva pacientes; C-ARC10: copy «Eliminar» para turnos y pacientes)

- **C-ARC2, fila de pacientes.** El gate de archivar (y reactivar) un paciente deja de ser `full` a secas (A2b-S-vis) y pasa a
  `canArchivePatient(caps, access)` (`lib/capabilities.ts:468`): `full`, **o `admin` con `patients.editAdmin`**. Entran la
  Secretaría, el Administrador/a y el Titular que no atiende (`admin`, PD-13 y PL-1b); el co-titular ya estaba (`full`).
  Siguen afuera Facturación (`admin` sin `editAdmin`), soporte (`memberCapabilitiesForActor` le saca `editAdmin`) y el
  profesional con acceso `basic`. Lo usan `setPatientArchived` y `bulkArchivePatients` (`lib/patients.ts:192-204,1742-1756`,
  todo-o-nada con la misma regla en lote) y la UI, así el menú y la action no divergen. Archivar no toca HC (se conserva
  entera), por eso es el mismo nivel que editar los datos administrativos. Rechazos con copy: «Tu rol no archiva pacientes.»
  (`admin` sin `editAdmin`), «No tenés acceso completo a este paciente.» (`basic`). Ratifica la fila de turnos de C-ARC2
  (la Secretaría ya archivaba cualquier turno con `agenda.operateAll`, ARC-BK-H3).
- **C-ARC10, copy.** En **turnos y pacientes** la UI vuelve a decir «Eliminar» (es la palabra que busca quien administra): el
  disparador «Eliminar turno» (`booking-drawer/status-actions.tsx:83-85,149`; «Eliminando…» mientras guarda), el menú «Eliminar»
  de la fila del perfil › Turnos (`views/turnos-view.tsx:177-181`), «Eliminar paciente» en el menú de la fila de Pacientes y en
  el perfil (`patient-archive-flow.tsx:26-30`, `profile/hero.tsx:623`) y los confirms «¿Eliminar este turno?» / «¿Eliminar este
  paciente?». **El resto de los tipos sigue «Archivar»** (archivos, servicios, obras sociales, ejercicios, equipo, sedes). La
  acción no cambia: sigue siendo `archiveBooking` / `setPatientArchived`; los mensajes dicen que va a Archivados / a los
  pacientes archivados y que se restaura, y **Archivados y el vocabulario del server siguen diciendo «archivar» / «restaurar»**
  (nada se borra en duro, C-ARC6). El perfil admin trae `PatientArchiveButton` (`patient-archive-flow.tsx:127`), la fila de
  Pacientes pregunta antes de archivar (con el módulo `planes`, la pregunta L9) y la lista ya no muestra el chip «a cargo».
- Tests: `tests/integration/hf-arc.test.ts` (`[HF-ARC1..7]`, los dos roles de base), `tests/unit/render/hf-arc.test.tsx`.

### Enmienda de HF-WEB a ADR-056 (C-SIT3: la foto del profesional en «Precisa»)

- **Antes (C6-ZA-11, `[GA-C6-ZF-11]`):** en un estilo nuevo la foto del profesional viajaba en el DTO **solo si el estilo pintaba
  fotos** (`templateUsesPhotos`); «Precisa» no, así que nunca llegaba.
- **Ahora (29-nov, pedido de Martin).** La foto del **profesional** viaja también en «Precisa» (`lib/clinic-site-logic.ts:474-481`:
  `!fresh || template === "precisa" || templateUsesPhotos(template)`), siempre solo si el profesional la publicó (opt-in Y foto, ya
  resueltos en `getPublicClinic`) y solo como URL de la ruta pública (`sitePhotoUrl`). La **portada y la galería** siguen
  gobernadas por `templateUsesPhotos` y «Precisa» las sigue sin pintar. En la sede clásica y en «Precisa» la tarjeta del
  profesional es de superficie lisa (sin bordes de color, degradé ni sombra), con la foto a sangre en el tercio superior o las
  iniciales si no hay o no la publica.
- Tests: `tests/unit/render/hf-web.test.tsx` (`[HF-WEB2..3]`). Lo no mostrado sigue sin viajar en el DTO (C-SIT3).

## Cache & cookies (what is implemented — updated 30-sep-2026)

**Data cache** — `unstable_cache` in 9 loaders, **every key carries the
`tenantId`** (no cross-tenant leakage by key), tags from `lib/cache-tags.ts`:
catalog/facets/diagnosis 1 h · services, insurers, practitioners 5 min ·
dashboard counts and month booking-days 60 s. React `cache()` only for
`getActor` and the visibility helpers (it does NOT dedupe inside Server
Actions). Invalidation: ~120 `revalidatePath`, tag helpers (e.g.
`invalidateBookingDerivedCaches`) and ~60 client `router.refresh()`.
Agenda, patients, clinical history and sessions are **not** cached (correct).
Neither is availability (B-pre, `lib/availability-actions.ts`): no
`availability` tag on purpose. The global catalog (B-pre) reads under
`tags.catalog()`; Plataforma writes revalidate it and the import is followed
by "Refrescar catálogo". **Per-user data in a shared key is a leak:** the
dashboard revenue key carries the revenue scope explicitly
(`["dashboard:revenue", tenantId, revenueScopeKey(scope), range, dayKey]`,
`lib/dashboard.ts:679`, SR-D5I), and `monthRevenue` left the counts cache,
which is shared by patient visibility, not by practitioner.

**HTTP** — every page in `(app)`, `(portal)` and booking is dynamic
(`force-dynamic`/cookies) → `Cache-Control: private, no-store`: the CDN never
stores PHI. Exports and `/api/booking/[id]/status` set `no-store` explicitly.

**Session refresh (A3b).** `middleware.ts` refreshes the Supabase session on
every request (`createServerClient` with `getAll`/`setAll`, then
`getSession()` — no authorisation decision is taken there). Refreshed cookies
are written to the request (so the RSC render sees them) and to the response;
if a `Set-Cookie` was written the response is marked `private, no-store`.
`/_next` and `/api/webhooks` bypass it; the `x-tenant-*` strip and
`x-request-id` run on every path. Before A3b the middleware didn't refresh and
RSCs dropped the refreshed cookie, so long sessions logged out.

**Cookies** — `sb-<ref>-auth-token` (Supabase session, chunked) and the PKCE
code-verifier, now **httpOnly**, `Secure` in production and `SameSite=Lax`
(`lib/supabase/cookie-options.ts`; the `@supabase/ssr` default was httpOnly
false). `ks_recovery` (httpOnly, 15 min, HMAC-signed) only during a password
recovery. `kine_tenant` (httpOnly, 1 year, value = tenantId) is written by
`/elegir-consultorio`, the sidebar switcher and invite acceptance, cleared on
every login, and only honoured for a usable membership (IAM, ADR-008). No tracking/analytics cookies → no banner
needed (list them in the privacy policy). `ks_ui` (MB2, ADR-042): not httpOnly (the client writes it),
`Lax`, 400 days, per-device UI prefs (tier, bottom bar, chrome, rail) read by the `(app)` layout for the SSR and the
`bootScript`. `ks_bm` (PP, ADR-043): httpOnly, `Lax`, `Path=/booking/<id>`, ≤ 1 h, the guest's manage cookie for one
booking. `ks_claim` (PP): httpOnly, `Lax`, `Path=/`, ≤ 2 h and never past the booking, proof that this browser created
the patient record in the turnero (C-PP3). Both declared in `/privacidad`. Browser storage: `localStorage['kinesoft:tweaks']` (palette and waiting cue; chrome and rail moved to
`ks_ui` and are only mirrored there for a code rollback), `kinesoft:install-guide` and `kinesoft:ui-tier-suggest`
(MB2: shown once per device) and `kinesoft:agenda-visibility:<userId>` (agenda toggles). Agenda mode/zoom/favourites/location live server-side in
`UserPreferences.agendaPrefs` (B-pre).

**Session-cookie policy («Mantenerme conectado», Tanda B, 18-oct).** One pure module,
`lib/supabase/session-mode.ts`, used by `lib/supabase/server.ts`, the middleware (Edge) and the sign-in route.
Checked (default) = `@supabase/ssr` cookies as before (400 days). Unchecked = the same `sb-*` cookies **without
`maxAge`/`expires`** (die with the browser) plus `kine_session_mode=ephemeral` (httpOnly, itself a session cookie),
so every later rewrite (hourly middleware refresh, `mfa.verify`) stays ephemeral. The policy is applied in each
client's `setAll`, cookie by cookie, because `@supabase/ssr` 0.5 overwrites any `maxAge` passed in `cookieOptions`.
Removals (`maxAge: 0`) pass untouched. OAuth (Google/Facebook) is always persistent; sign-out and a stale preference
without a session clear it. Security notes in SECURITY §11.2.

**Phone normalisation (WA-0, 18-oct).** `lib/phone-e164.ts` (`normalizeArMobile`) turns an Argentine mobile into
E.164 `+549…` for `wa.me` links. Own, dependency-free parser of the AR numbering plan (10-digit NSN, area `11` or
starting with 2/3, `0` + area + `15` national form) instead of `libphonenumber-js` (~140 KB of metadata for one
country, and no new libraries in the tanda). Landlines, missing area code and foreign numbers return a reason
(`landline` / `missing_area_code` / `not_ar` / `invalid` / `empty`), never a guess; the drawer then falls back to
`wa.me/?text=` without recipient. Default: 10 digits without `0`/`15` is taken as a mobile.

**Closed in A2/A3:** the `practitioners` tag is invalidated on accept / remove /
role change; the dashboard resolves patient access **outside** the
`unstable_cache` and re-hydrates `Date`s after a cache hit.

**BO cookies (14-oct):** `kine_support` (httpOnly, `sameSite=lax`, 400 days,
`<sessionId>.<userId>.<hmac>`; only while a superadmin is in support mode,
ADR-012) and `kine_platform_reauth` (httpOnly, `sameSite=strict`,
`path=/plataforma`, 10 min, `<userId>.<exp>.<hmac>`; MFA re-verification,
ADR-014). With `MAINTENANCE_MODE=on` the middleware skips the session refresh
for blocked paths and rewrites them to `/mantenimiento` (ADR-015).

**Known gaps** (C1): public booking / patient creation / MP webhook don't
invalidate dashboard caches; dashboard PHI lives in the Vercel Data Cache
(owner decision); CSP still Report-Only outside `/plataforma` (enforced there
since BO4).

## Build / verify

- `npm run dev:local` — el comando diario: Docker Postgres de `.env.local` + simuladores de MP y Meta, todo lo externo
  pisado con literales. `npm run dev` pelado se niega a arrancar contra un Supabase o una base remotos
  (`scripts/dev-safe.mjs`, SECURITY §25).
- `npm run build` = `prisma generate && next build`. Vercel runs
  `node scripts/vercel-build.mjs`: `prisma migrate deploy` **only** when
  `VERCEL_ENV=production` (A0b), then generate + build.
- Verify: `npx tsc --noEmit` + `npx next build` (clear `.next` on stale
  "Cannot find module for page" cache errors). `scripts/` is excluded from tsc.
  Local: build con el env local explícito (`NODE_ENV=production` y Supabase en loopback con literales de prueba),
  porque `next build` inlinea Supabase del `.env`, que puede ser prod. Comando en TESTING «Build local».
- Migrations + env split: see [DEPLOYMENT.md](DEPLOYMENT.md).

### Chunks por layout de sección (CF5, ZF7, 10-nov)

En el App Router el layout y la página son entradas de webpack separadas que el navegador baja juntas. Con el `minSize`
de 20 kB de splitChunks, un módulo compartido por «layout + páginas» que no llegaba al mínimo se copiaba una vez del lado
del layout y otra del lado de la página: cualquier import nuevo cambiaba qué combinaciones pasaban el mínimo (por eso
`/agenda` saltó a 184,9 kB con cambios que no la tocaban). `next.config.mjs` (`withShellChunks`, solo en el build de
producción del cliente) agrega un cacheGroup nombrado por cada layout de sección (`SHELL_LAYOUTS`) que toma solo los
módulos JS del chunk de ese layout, nunca los del root, y solo de chunks de su sección. Cada ruta baja el mismo conjunto
de módulos, sin copias. **Un layout de primer nivel nuevo se suma a `SHELL_LAYOUTS`** (`tests/unit/cf5-zf7-shell-chunks.test.ts`
falla si falta). Descartados: recortar imports uno a uno (se vuelve a mover), `minSize: 0` global (cientos de chunks).
Los layouts **anidados** con JS debajo de un shell cuyo layout es solo server van en `SHELL_NESTED_LAYOUTS` (PP: `(hub)` y
`c/[slug]` del portal; ver ADR-045, parte de PP).

