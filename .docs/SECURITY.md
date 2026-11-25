# KineSoft — Security model

This document captures the authentication + authorisation model. Read it
alongside [ARCHITECTURE.md](ARCHITECTURE.md), [ROADMAP.md](ROADMAP.md) and the
open security items in [AUDIT.md](AUDIT.md).

## 0. Recent hardening (post-Sprint 18)

- **Optimistic concurrency on bookings.** `updateBooking` / `archiveBooking` (BC4, was `deleteBooking`) /
  `setBookingStatus` accept `expectedUpdatedAt` (the `Booking.updatedAt` the
  client loaded) and reject the mutation if the row changed since — a stale
  drawer can't edit/delete a turno that moved or was already modified.
- **`updateBooking` is transactional.** Ownership lookup + patient-rebind
  validation + the write run in one `runWithRls` tx (was a TOCTOU gap).
- **Coverage reads are deterministic** (ordered by `id` desc) and public
  booking no longer appends duplicate coverages; free-form insurer names are
  normalised + linked to the catalogue (`resolveInsurerName`).
- **Generic action catches log** (`logger.error(e.message)`) instead of
  swallowing the cause (createBooking/Patient/Service/Insurer).

**Since closed** (post-baseline rondas):

- **Per-booking payment-amount validation** — ✅ closed in **Ronda 2**
  (`c3-payment-amount`): `Payment.expectedAmountCents` is anchored when the MP
  preference is created, and the webhook compares against that anchored amount
  instead of the live `Service.priceCents` (§4).
- **Wholesale RLS adoption** — ✅ closed in **Ronda 4** (§9): every Actor-facing
  module runs under `runWithRls`, the local app role is `kinesoft_app`
  (NOBYPASSRLS) and the isolation test is green. The **prod connection-role
  flip** remains an owner task.

- **Bloque A2/A3 (30-sep-2026)** — ✅ closed in code: basic access = view only
  (§1.1), public booking never touches an existing patient row (§2), webhook
  no-downgrade/no-revive (§4), open redirects + Origin checks, httpOnly cookies
  and session refresh (§11), hardened rate-limit (§8), staff ≠ patient (§9),
  Sentry/CSP reports/HSTS/PII redaction (§12), Next 14.2.35.
- **Bloque A3c (30-sep-2026)** — ✅ H5 closed: the signup uses `auth.signUp` with
  email verification (`lib/auth.ts:49`); `admin.createUser({ email_confirm: true })`
  and tenant creation at signup are gone. The tenant is created only in
  `/onboarding` (step 2, `lib/tenant-bootstrap.ts`) by a verified identity.
  Requires "Confirm email" ON in Supabase (EXTERNAL-CONFIG §0.1). **Since IAM
  (14-oct)** `auth.signUp` is gone too: `admin.generateLink(signup)` + the app's
  own mail (§18).
- **IAM (14-oct-2026)** — exact email match (ILIKE finding), app-sent mails with
  scanner-proof `/auth/confirm`, own invitation tokens, multi-tenant users,
  membership suspension, actor without practitioner (§18).

- **B-pre (01-oct-2026)** — capabilities per role (§13), global catalog
  read-only under RLS (§9, §10), public booking filtered by PUBLIC practices and
  accepted memberships (§2), cupo-1 TOCTOU closed with an advisory lock in the
  agenda and the public booking, availability responses without PHI.

**Still open** (tracked in AUDIT.md): the
Upstash env (§8 — owner); the
prod RLS role flip (§9, its code prerequisite `p2002-target-null-bajo-rls` is
closed); CSP enforce (C1); GDPR export/retention.

## 1. Identity & tenancy

Every authenticated surface flows through `lib/session.ts`:

```
Supabase auth ──┐
                ├─►  Membership lookup  ──►  Actor { tenantId, practitionerId, userId }
kine_tenant ────┘
   cookie (validated)
```

- **`getActor()`** — returns the active `Actor` or **throws
  `UnauthenticatedError`**. Every mutating server action and every
  authenticated API route calls this.
- **`tryGetActor()`** — same, but returns null instead of throwing. Used
  by server components that render a "please sign in" branch (e.g.
  `app/(app)/layout.tsx`).
- The `kine_tenant` cookie (value = tenantId) chooses *which* tenant to act
  as. It is only honoured when it points to a *usable* `Membership` (accepted,
  not suspended), and it is cleared on every login (§18).
- The `x-tenant-slug` request header is **stripped** by `middleware.ts`
  on every inbound request. The middleware re-sets it for `/c/<slug>/…`
  paths and subdomains so public-tenant surfaces can resolve, but the
  authenticated session lookup never reads it. This closes the
  cross-tenant takeover vector that existed pre-Sprint 11.

### Dev escape hatch

`KINESOFT_ALLOW_DEMO_ACTOR=1` in `.env.local` lets the workspace fall back
to the seeded `movare` tenant + first practitioner when there's no
Supabase session. **Never set this in production** — `lib/session.ts`
also enforces `NODE_ENV !== "production"`.

## 1.1 Access matrix: patient data vs. clinical record (BC2, 14-nov-2026; basic = view only since 30-sep)

Since BC2 (ADR-046, M32) access has **two independent axes**. **The server enforces both; the UI only mirrors them.**

**Axis 1 — patient DATA** (`lib/visibility.ts`: `patientAccessFor` / `bulkPatientAccess`, C-HCR1). Levels
`full | admin | basic | none`:
- `full` = contact, coverage, birth date, address and bookings, operate them (`canOperateBooking`) and write the
  actor's **own** clinical record (`clinicalWriteError`). Sources: clinical Titular or co-titular, tenant flag
  `sharedPatientView` («Todo el consultorio»), the assigned practitioner, **a non-cancelled booking with me** (any date;
  NO_SHOW counts; an expired public hold does not; `HCR_BOOKING_DATA_ACCESS`, on) and **a live `ClinicalAccessGrant`
  towards me** on that patient (any scope).
- `admin` = every member without `clinical.read` (Secretaria, Facturación, Titular/ADMIN who doesn't attend, support):
  administrative data of every patient, never clinical content, never more or less (AUDIT §5.6).
- `basic` = name, DNI, next appointment; PHI nulled at the projection.
- `PatientShare` is **frozen** (M32): it no longer grants anything; its rows were backfilled into AUTHOR grants.

**Axis 2 — the CLINICAL RECORD, per record** (`lib/clinical-visibility-*`, C-HCR2/C-HCR3). `full` **never** opens
someone else's record. A note (and its amendments, revisions and patient documents), file, per-author summary
(diagnosis and notes), clinical case and booking text is visible only to: its **author**; the author's **custodian**
(CUSTODY, only while the author no longer attends); whoever holds the author's **AUTHOR** shortcut («Compartir mi
historia clínica con…»); whoever holds a **NOTE/FILE** grant on that root record («Compartida con…»). The clinical part
of a plan (plan notes, session notes, pain and effort, exercise notes) belongs to the **plan team** (responsible, or
the assigned practitioner for a legacy plan, ∪ PLAN grants ∪ the responsible's custodian); a substitute sees and writes
only their own session, which stays «Pendiente de confirmar» until a team member confirms it. Role and
`sharedPatientView` add **nothing**. Requires `clinical.read`, the module and a practitioner on the actor.

| Who | Patient data | Own clinical record | Someone else's clinical record |
| --- | --- | --- | --- |
| Author (any clinical practitioner with data `full`) | `full` | read, write, share, revoke | — |
| Clinical Titular / co-titular | `full` | yes | **no** (only counts in the custody card; the full tenant export has everything, §5.50) |
| Assigned practitioner / «Todo el consultorio» / booking with me | `full` | yes | **no**, unless shared |
| Grantee (AUTHOR / NOTE / FILE) | `full` (the grant gives data) | yes | **read only** what was shared |
| Plan team (PLAN) | `full` | yes | read and write the plan's clinical part, confirm the substitute |
| Custodian (CUSTODY of a departed author) | `full` | yes | read, void, amend and share that author's records |
| Secretaria / Facturación / Titular who doesn't attend / support | `admin` | — | **never** (no grants either, C-HCR10) |
| Patient (portal) | own | — | only what was shared to «Documentos» (unchanged, §23) |

**Writes on someone else's record:** voiding or amending a foreign note = **custodian only** (EV2-D15 amended, PA-4);
sharing a note with the patient = author or custodian (FC-D8 amended); a booking's text is written by its practitioner
or their custodian (an AUTHOR only reads, C-HCR9); re-linking a booking with text to another patient requires being
able to write that text (ZA-5). **Sharing** (author or custodian only) requires the actor's own data `full` and a
grantee who is an active clinical practitioner of the tenant, not the author and not the caller; grants are revoked
once and never deleted (trigger, also for the owner; AUDIT §5.102). **Custody** (Titular/co-titular, `account.manage`
+ step-up) only over someone who no longer attends; it ends (`CUSTODY_ENDED`) when the author attends again.
**Integrity checks** («this booking has a note», undo import) count every author and answer with generic copy (C-HCR4).

**Basic = view only** (owner decision, 30-sep-2026), still in force on the data axis:

| Action | full | basic |
| --- | --- | --- |
| See the booking (name, time, service) | ✅ (title/description/notes only if the booking's text is visible to me, C-HCR9) | ✅ (text nulled; in the agenda's `listAgendaBookings` also for any role without `clinical.read`, §13) |
| Edit / reschedule / change status / delete a booking, toggle copago or OS paid | ✅ | ❌ `BASIC_ACCESS_ERROR` |
| Create a booking (single or batch) for that patient | ✅ (prefill only from the booking practitioner's own summary) | ❌ |
| Guest bookings (no patient) | ✅ | ✅ operable |
| Edit patient, coverage, default copago, portal invite | ✅ | ❌ |
| Sessions (detail, close, reschedule, exercises) | ✅ operational; clinical part only for the plan team / own session | ❌ (`getSessionDetail` → 404) |
| Files, activity, own diagnosis, plans, EVA | ✅ (files and clinical events only if visible) | ❌ (list → `[]`) |
| Archive / bulk archive (all-or-nothing) | ✅ | ❌ |
| Dashboard recent/upcoming | ✅ (diagnosis only if visible) | row without diagnosis/progress/actions |
| ICS / CSV export | ✅ (booking text only if visible) | row masked (no notes/title/description/PHI) |

**Exports are route-only.** `exportBookingsIcs` and `exportPatientsCsv` live in
`lib/bookings-export-internal.ts` / `lib/patients-export-internal.ts`
(`server-only`). As `"use server"` exports they were callable as RPC, skipping
the route's rate-limit and the 90-day cap. The CSV neutralises formula cells
(`= + - @`, TAB/CR — `lib/csv.ts`) and writes an `AuditEvent`
`patient.export`. Per-patient and per-note exports and printing carry only what
the requester sees (C-HCR8).

**Input ids are validated against the tenant** before any write, because FK
checks bypass RLS: `practitionerId` in `createBooking`/batch, `patientId` in the
batch (also in `dryRun`). A client `idempotencyKey` that belongs to another
tenant's row is rejected (the key is globally unique; under BYPASSRLS the upsert
used to overwrite the foreign booking). Known gap (C0): write paths check
practitioner ∈ tenant but not an **accepted** membership.

## 2. The public surface

Public, unauthenticated surfaces (`/c/<slug>/booking`, the booking result
pages, the MP webhook):

- Resolve tenant by slug, not by header.
- Every public server action is rate-limited per IP via `lib/rate-limit.ts`.
- `lib/public-booking.ts#submitPublicBooking` **never modifies an existing
  Patient row** — not even to fill empty fields (H4, closed in A2b,
  30-sep-2026). The match is by normalised DNI only
  (`resolvePublicPatient`, `lib/public-booking-internal.ts:122`); if the typed
  name/email/phone differ from the file, they go to the booking as a snapshot
  (`guestName/guestEmail/guestPhone`) plus the note "Reserva online · datos de
  contacto distintos a la ficha" for the practitioner to review. Before A2 a
  stranger's DNI + the attacker's email took over the patient's portal.
- The wizard sends a per-instance key `pub:<tenantId>:<uuid>`; a reused key with
  different data is rejected and a CANCELLED booking is never revived. The slot
  must belong to the day's grid (`checkPublicSlot`, checked again on submit).
  Since B-pre the grid comes from the availability engine: the
  practitioner's own ranges, exceptions and blocks (blocks are **hard** here),
  lead `minLeadMinutes ?? 60`. The public clinic only exposes practitioners
  with an **accepted** membership and, per practitioner, services whose
  `PractitionerService` is enabled and **PUBLIC** (`lib/public-booking.ts:74-108`);
  a PRIVATE practice is bookable only by staff. The submit takes the capacity
  lock and the shared locations lock inside its tx (`:516,546`), so two
  simultaneous reservations can't both fill a cupo 1. The engine's loader runs
  on `prismaService` here (no Actor) with a hand-written `where: { tenantId }`
  in every query.
- `lib/public-booking.ts#getPublicBookingStatus` returns only initials +
  non-PHI fields. The booking id (25-char CUID) is sufficiently random
  for the polling endpoint, but the payload is minimised regardless.
- `findPatientByEmailForPrefill` is **not** an exported server action. It lives in
  `lib/public-booking-internal.ts` and is only invoked from the page loader
  (`loadPublicBookingPage`) after validating `email_confirmed_at` against
  the Supabase session. **Prefill acotado al consultorio (EV0 V.Z, P2):**
  `tenantId` es obligatorio; criterio ficha con `userId` = el usuario → única
  ficha del consultorio con ese email → nada (dos fichas = ambiguo, sin
  prefill). Antes buscaba por email en todos los consultorios y precargaba DNI,
  nacimiento, cobertura y emergencia de una ficha **ajena** (PD-14: entre
  consultorios no se comparte nada; solo viaja el nombre de la sesión). Con
  los turnos online apagados el loader corta antes de leer la sesión y el
  prefill. Test: `ev0-review-fixes.test.ts` (P2).

## 3. Patient portal

**Desde ES4 (15/16-oct-2026) el portal autoriza por el VÍNCULO, nunca por email.** `lib/portal-identity-internal.ts`
(`getPortalUser`, `requirePortalPatient(slug)`, `listPortalPatients(userId)`) resuelve por `(tenantId, userId)` con
`archivedAt: null`, por el canal service (cada query lleva `tenantId` y `userId` explícitos). Una ficha que solo comparte
el email con la cuenta no muestra nada. Siguen valiendo: email verificado (`email_confirmed_at`) para cualquier acción y
staff (con `Membership`) ≠ paciente.

- **Vínculo** (`lib/portal-link-internal.ts`, AUDIT §5.8): auto-vínculo al entrar solo si hay **exactamente una** ficha
  no archivada con el email exacto en ese consultorio y está libre; 0 → nada, >1 → `ambiguous` (decide la invitación).
  La única escritura es el CAS `linkPatientCas` (count 1; P2002 → `conflict`, nunca 500). «Buscar mis fichas» corre la
  misma regla (5/h por cuenta). Archivar una ficha desvincula la cuenta (audit `patient.portal.unlink` en la tx).
- **Invitación** (`lib/portal-invite-token.ts`, `/portal/vincular?t=`): token HMAC de 7 días con `patientId`,
  `tenantId` y el **hash** del email (no el email). El GET nunca escribe (anti-escáner); vincula el POST, con la sesión
  del mismo email y rate-limit 10/h. El token viaja en la URL (riesgo aceptado, AUDIT B6): `referrer: same-origin`,
  nunca en logs ni en el audit.
- **«Mis datos»** nunca escribe la ficha: crea o actualiza un `PatientChangeRequest` PENDING (allowlist estricta, ≤ 4 KB,
  3/h); lo aprueba el consultorio en una tx con CAS y audit sin valores. Un cambio de OS que borra copago propio o cambia
  el copago de turnos impagos pide confirmación.
- **Estado de cuenta y ejercicios:** DTO por allowlist (sin montos de la OS, aranceles ni notas); el plan es el mismo
  `PORTAL_PROGRAM_WHERE` en todas las vistas. La ficha nunca (guard `clinical-notes-guard`): desde T4 el portal ve solo
  lo **compartido** en «Documentos» (`PatientDocument`, §23).
- **Logs del portal:** slug, motivo y nombres de campo; **nunca** email, token, valores del pedido ni `e.message` de un
  error que pueda traerlos (ES4-Z B5).

El check-in del portal (`submitCheckIn`) se quitó en CF (30-oct): no hay escrituras del paciente sobre la HC.

- ~~Known gap: `getPortalPlan` returns `Session.notes`~~ — cerrado en P0-S02p (el select no las pide).

## 4. Mercado Pago webhook

Pre-Sprint 11, the webhook bypassed signature verification in non-prod
environments. The new model (`lib/mercadopago.ts` +
`app/api/webhooks/mercadopago/route.ts`):

- **Body cap (PV HD-4, 27-oct):** the body is read once, only when the query lacks `data.id`/`type`, with
  `readCappedBody` (`lib/http/capped-body.ts:13`) and a 64 KiB cap → **413** without consuming
  (`app/api/webhooks/mercadopago/route.ts:18,54-57`). AUDIT §5.4 «Enmienda HD-4».
- **Signature is required** when `MP_WEBHOOK_SECRET` is configured. No
  prod-only carve-out. Stale timestamps (>5 min) are rejected to defeat
  replay.
- When the secret is missing, prod **refuses** the request (503) instead
  of falling through.
- `consumeWebhook` is idempotent: a re-fire with the same
  `(externalId, status)` short-circuits without firing notifications.
- The captured MP `transaction_amount` is compared against the amount
  **anchored when the preference was created** (`Payment.expectedAmountCents`,
  Ronda 2) — not the live `Service.priceCents` — before flipping the booking to
  PAID. A mismatch persists `Payment FAILED` instead of losing the trace.
- **No downgrade, no revive** (A2b, 30-sep-2026): `nextPaymentStatus`
  (`lib/mercadopago.ts:184`) only lets a PAID go to REFUNDED; every event is
  kept (redacted, last 20) in `rawPayload.attempts`; the whole update runs in
  one tx with `SELECT … FOR UPDATE` on the booking, and a concurrent P2002 is
  retried as an update. Only PENDING becomes CONFIRMED: a CANCELLED/NO_SHOW/
  COMPLETED booking records the payment and notifies "revisá el reembolso"
  instead of coming back to life. A duplicate payment also notifies.
- Known gap (C): a late payment on an expired public reservation confirms it
  and notifies, without re-checking capacity.
- `rawPayload` is redacted to a known-safe subset before persistence —
  no cardholder name, document, or device fingerprint.
- **T5 (22-oct):** con `?acct=` la ruta va a la rama de cobros con la cuenta del vendedor (§24); sin `acct`, todo lo de
  arriba sigue igual (AUDIT §5.4 enmendado). El checkout legado con la cuenta de la plataforma ya no lo usa nadie.
- **T6 (22-oct):** con `?scope=saas` o un topic de suscripción va a la rama de la suscripción (§25); un pago legado con
  referencia `saas:` se delega ahí. El resto del legado, igual (AUDIT §5.4, segunda enmienda).

## 5. Auth callback (`/auth/callback`)

`auth/callback/route.ts` only links a Supabase identity to a `Patient`
row when:

1. `user.email_confirmed_at` is set, **and**
2. The Patient row has `userId == null` (or already matches this user).

A Patient already linked to a different identity is never re-bound. This
closes the account-takeover vector via mistyped Patient emails (since IAM the
email match is exact, `lib/portal-link-internal.ts`; the link also happens on
magic-link sign-in via `linkPortalPatientsOnSignIn`, driven by `next`). Since A3b
(30-sep-2026) the callback also never links files to an identity that has a
`Membership` (staff ≠ patient), and its `next` goes through `safeNext` (§11).

## 6. File uploads

`lib/files.ts` (since ES1, Storage goes **only through the service role**,
`lib/storage-internal.ts`, §13; since A2b, 30-sep-2026, every file action requires **full**
access to the patient: basic gets an empty list and upload/delete/download are
rejected; the download `AuditEvent` is written **before** the URL is signed,
and, since BC4, `archivePatientFile` never touches Storage: the object stays, unsigned, until restored, §31).

`lib/files.ts#uploadPatientFile`:

- MIME allow-list (PDF / JPG / PNG / WEBP / GIF / HEIC / MP4 / DOCX /
  XLSX / TXT / MP3 / MOV). Anything else is rejected at the server.
- File extension is sanitised against `/^[a-z0-9]{1,8}$/` — no traversal
  characters in the Supabase Storage path.
- `getDownloadUrl` writes an `AuditEvent` for every signed URL minted.
  PHI exfiltration via repeated download is observable.

**Subida firmada (T4, FC-4b, C-FC10; AUDIT §5.61).** Desde T4 los archivos de hasta 25 MB no pasan por el body de la
action (tope de 4,5 MB de Vercel): `requestPatientFileUpload` (`lib/files.ts:377`, acceso `full`, 60 pedidos cada
10 min por usuario) firma una subida a `pending/{tenant}/{fileId}` y devuelve un token HMAC de 15 min (clave derivada de
`SUPABASE_SERVICE_ROLE_KEY` con la etiqueta `kinesoft:patient-file-upload:v1`, sin variable nueva). El navegador sube con
un PUT directo a Storage, y `confirmPatientFileUpload` (`:439`) re-valida todo antes de crear la fila: token, gate,
replay, tamaño por `info()`, magic bytes de los primeros 64 bytes (`lib/file-sniff.ts`; un `.exe` renombrado a `.pdf`
se rechaza) y `move` a la clave final. Si algo falla, se borra el objeto. Lo que queda en `pending/` lo barre el cron
diario a las 24 h. El interruptor `PATIENT_FILES_SIGNED_UPLOAD=off` vuelve al camino viejo de ≤ 4 MB.

## 7. Notification fan-out

`notify()` and `notifyTenantOwners()` accept arbitrary `tenantId` +
`userId` arguments. They live in **`lib/notifications-internal.ts`**, not
`lib/notifications.ts`, so they are not exposed as RPC endpoints. Only
the user-scoped actions (`listNotifications`, `markRead`, …) are
exported from the `"use server"` module.

## 8. Rate limiting (rewritten 30-sep-2026, A3a)

`lib/rate-limit.ts` uses Upstash Redis when `UPSTASH_REDIS_REST_URL` /
`_TOKEN` are set, and an in-memory window otherwise. **In-memory does not
protect anything on Vercel serverless** (one map per isolate, reset on cold
start): the Upstash env is an owner task (EXTERNAL-CONFIG §4).

How the Upstash path behaves since A3a:

- `try/catch` + `AbortSignal.timeout(1500)` + validation of every command's
  result. **Any failure falls back to memory** and logs
  `rate_limit.upstash_fallback` (throttled to 1/min). Before, a network error
  broke login instead of degrading.
- Keys are prefixed `rl:<VERCEL_ENV|dev>:` so preview/staging and production
  never share counters.
- The memory map is swept and capped at 10k keys.
- The client IP comes only from `clientIp(headers)` (`lib/client-ip.ts`; it
  replaced 8 hand-rolled copies). Composite limits go through
  `rateLimitAll([...])`; emails are hashed (`hashKeyPart`, sha256) before being
  used as a key.
- **Uniform 429:** form route handlers redirect 303 to `?error=rate_limited`;
  server actions return "Demasiados intentos. Probá de nuevo en N s."
  (`rateLimitedMessage`).

| Surface | Limit |
| --- | --- |
| `submitPublicBooking` | 5 / 5 min / IP |
| `listPublicSlots` | 60 / min / IP |
| `getPublicBookingStatus` | 120 / min / IP |
| `submitCheckIn` | 4 / min / IP |
| Mercado Pago webhook | 60 / min / IP |
| `/api/auth/sign-in` (login) | 10 / min / IP **+** 10 / 15 min / email hash → 303 `?error=rate_limited` |
| `/api/auth/google` | 10 / min / IP → 303 |
| signup | 3 / 10 min / IP **+** 3 / h / email hash |
| forgot password | 5 / 10 min / IP **+** 3 / h / email hash |
| reset password | 5 / 10 min / IP **+** 5 / 10 min / user (only without `ks_recovery`, when the current password is checked) |
| `createInvitation` / `regenerateInvitationUrl` | 10 / h / actor **+** 1 / 10 min / recipient (shared bucket) |
| `sendPatientPortalInvite` | 10 / h / actor **+** 1 / 10 min / recipient |
| `acceptInvite` | 10 / 10 min / IP |
| `/api/pacientes/export` | 5 / min / user |
| `/api/agenda/export` | 10 / min / user |
| `/api/consultorio/export` (BO5-C) | 3 / h / **tenant** (two owners don't add up) |
| `/api/health` (BO1-D) | 60 / min / IP → 429 |
| `/api/client-errors` (BO1-D) | 20 / min / IP → 429 |
| Plataforma actions (BO) | per superadmin and action key, `PLATFORM_ACTION_POLICY` (`lib/platform-actor.ts:54`), checked before MFA |

Accepted trade-off: the per-email login limit lets someone lock a third party's
account out of password login for up to 15 minutes (Google login and the
recovery flow still work).

## 9. Row-Level Security (RLS) — a real backstop (Ronda 4)

> ⚠️ **One residual, and it is the important one: PROD still connects with a
> BYPASSRLS role.** Everything below is true and verified **locally**. Until the
> owner runs `prisma/roles.supabase.sql` and flips prod's `DATABASE_URL` to
> `kinesoft_app`, `FORCE RLS` does not evaluate in production and the app-layer
> `where: { tenantId }` filter is the only isolation gate *there*. Tracked as a
> bucket-C item in EXTERNAL-CONFIG.md §3.

**Policies.** `prisma/migrations/20260725120000_rls_policies/migration.sql` is
the single source of truth (`prisma/migrations/policies.sql` is now only a
redirect stub, applied by nothing). It does `ENABLE` + `FORCE ROW LEVEL
SECURITY` on **26 tables** (17 original + 7 added in Ola B2 + 2 catalog
tables; later migrations add their own policies — B-pre's
`agenda_foundations` covers Location, PractitionerSchedule, ScheduleException,
TimeBlock, PractitionerService/Payer/Specialty the same way): a generated `tenantId = app_current_tenant_id()` policy for the
direct-`tenantId` ones, `EXISTS`-subquery policies for the tables that reach
tenancy through a parent (`Coverage`/`EmergencyContact` → `Patient`,
`Payment` → `Booking`, `Session` → `TreatmentProgram`, `SessionExercise`,
`EvaScore`), a self-scoped read/update policy on `Tenant` (INSERT/DELETE of
tenants stay off-limits to the app role — they run on the service channel),
and **split policies** on the catalog tables `Condition` / `Exercise`:

```sql
FOR SELECT USING ("tenantId" IS NULL OR "tenantId" = app_current_tenant_id())
FOR ALL    USING ("tenantId" = app_current_tenant_id())
           WITH CHECK ("tenantId" = app_current_tenant_id())
```

— i.e. everyone reads the global catalog, nobody but the owner tenant writes
its own rows, and **no tenant can ever mutate global catalog rows**.
`UserPreferences` and `Favorite` are intentionally left without RLS (they are
userId-scoped, not tenant-owned).

**Global read-only catalog (B-pre).** `Specialty`, `Practice`,
`PracticeSpecialty`, `Payer` and `CatalogImportRun` carry no `tenantId`; they
get `ENABLE` + `FORCE` and **only** `FOR SELECT USING (true)` — no write policy,
so the app role reads and can never insert/update/delete (a GRANT enables the
command, RLS filters the rows). `PayerPlan` is split like `Exercise` (global +
own read, own write: a tenant can propose a plan, never touch a global one).
The guard enforces the `GLOBAL_READONLY` set. Tenant actions that store
`Insurer.payerId`, `Service.practiceId` or `Coverage.payerPlanId` validate the
id (global or own, not archived, plan of that payer) because FKs skip RLS.

**Adoption is wholesale.** `lib/rls.ts#runWithRls(tenantId, fn)` sets the
transaction-local `app.current_tenant_id` GUC (transaction-local is mandatory —
prod pools through Supavisor in transaction mode), and `withTenantDb()` lets a
shared helper either join the caller's transaction or open its own. ~23
Actor-facing `lib/*` modules now read *and* write inside a wrap.
`scripts/guard-tenant-isolation.mjs` (parsing **every** migration since
B-pre) fails the build when a model gains `tenantId` without a matching policy
or a GLOBAL_READONLY table gains a write policy, and prints a soft report of
`prisma.<model>` calls made outside a wrap.

**Verified, not assumed.** Locally the app connects as `kinesoft_app`
(`NOSUPERUSER NOBYPASSRLS`, created by `prisma/roles.local.sql`) while
`DIRECT_URL` stays on the owner role for migrations and the service channel.
`tests/integration/rls-isolation.test.ts` (gated on `RLS_IT=1`, run via
`npm run test:integration`) is green: cross-tenant `INSERT` is rejected by
`WITH CHECK`, and a read that lost its wrap comes back empty — which is exactly
what makes a missed wrap fail loudly instead of leaking.

**Defense in depth stands.** The app-layer `tenantId` filter (`getActor()` +
a hand-written `where: { tenantId }` in every query) is applied everywhere.
(`getTenantPrisma()` was dead code and was deleted in PV HD-17, `lib/db.ts:47`.) RLS is the net under it,
not a replacement for it. Note that **FK checks bypass RLS**: an input id from
another tenant is persisted unless the action validates it against the tenant
first. For bookings this is closed since A2a (§1.1); every new action must do
the same.

**Staff ≠ patient rule** (implemented in A3b, 30-sep-2026): an identity with a
`Membership` is never treated as a patient.

- The portal shows "no files" to a staff identity (`lib/portal.ts:61-63`).
- `/auth/callback` never links patient files to staff.
- `createInvitation` rejects the email of a Patient **with a linked portal** —
  **only within the inviting tenant**. Decision taken in A3b, a deliberate
  deviation from the plan's wording ("a Patient in any tenant"): looking at
  other tenants would turn the rejection into a cross-tenant oracle ("this
  email is a patient somewhere").
- `acceptInvite` rejects when `Patient.userId = user.id` or the email belongs to
  a Patient with a linked portal (service channel, any tenant: the invitee
  already proved the email, so it reveals nothing new).

H5 (auto-confirmed signup) is closed since A3c, so identities are verified; this
rule stays as the barrier between staff and patient identities. A portal
patient's email that tries to sign up as staff gets the same response as a
normal signup, with no mail and no tenant (anti-oracle, `lib/auth.ts:98-104`).


## 10. Platform superadmin (cross-tenant privilege tier)

Rondas 7-8 introduced a privilege **above** tenancy: the platform superadmin,
who authors the **global** exercise catalog (the `tenantId IS NULL` rows every
tenant reads) and its tags.

- **The flag.** `UserProfile.isPlatformAdmin` (boolean, default `false`),
  orthogonal to the tenant-scoped `Role` enum. Surfaced on the session as
  `Actor.isPlatformAdmin`.
- **The gate.** `requirePlatformAdmin()` (`lib/platform-actor.ts`, BO1-A; the
  old `requireSuperAdmin()` is a deprecated alias with no callers) throws
  `UnauthenticatedError` with no session and
  `ForbiddenError("platform_admin_required")` for a non-admin or a disabled
  user. It is the first line of every admin action in `lib/exercises-admin.ts`,
  `lib/tags-admin.ts`, `lib/exercise-media.ts`, `lib/catalog-admin.ts` and every
  `lib/platform-*` (static guard, §19), and it guards the route group via
  `app/(platform)/layout.tsx` (BO3-A: `requirePlatformAdmin`, non-admins get
  `notFound()` so the section is not revealed; no session → `/login`). The sidebar entry only renders for admins — but the layout
  guard, not the hidden link, is the control.
- **Why enforcement is an app-layer chokepoint, not an RLS policy.** Global
  catalog writes go through `prismaService` (`lib/db.ts`), a second Prisma
  client on a **BYPASSRLS** connection. That is not a hole — it is the
  guarantee: under forced RLS the ordinary app role **physically cannot** write
  a `tenantId IS NULL` row (`exercise_write` demands
  `tenantId = app_current_tenant_id()`, and `NULL = <uuid>` is never true), so
  there is exactly one code path into the global catalog and
  `requirePlatformAdmin()` sits at the top of it. An RLS policy could not express
  "is a platform admin" anyway — the GUC carries a tenant, not a role.
- **RLS posture of the new catalog tables.** `ExerciseMedia` and
  `ExerciseArticle` carry **no `tenantId`** (they inherit visibility from the
  parent `Exercise`, gated at the app layer in `getExercise`). Migration
  `20260803022653_exercise_media_and_article` gives them `ENABLE` + `FORCE ROW
  LEVEL SECURITY` with `FOR SELECT USING (true)` and **no write policy at
  all** — the app role reads them under `runWithRls` and can never insert,
  update or delete them; only the service channel writes. Verified: a global
  `INSERT` as `kinesoft_app` is denied.
- **Media uploads** (`lib/exercise-media.ts`) reuse the `lib/files.ts` posture:
  private Supabase bucket `exercise-media`, MIME allow-list (`video/mp4`,
  `video/webm`, `video/quicktime`, `image/png`, `image/jpeg`, `image/webp`,
  `image/gif`), 50 MB cap, extension sanitised against `/^[a-z0-9]{1,5}$/`,
  1-hour signed URLs on read. YouTube links are parsed to a video id and
  re-emitted as a privacy-enhanced `youtube-nocookie` embed — the raw
  user-supplied URL is never used as an embed src.
- **Global reference catalog (B-pre).** `plataforma/catalogo/*` over
  `lib/catalog-admin.ts`: same shape — `requirePlatformAdmin()` first,
  `prismaService` after (the app role physically can't write the
  GLOBAL_READONLY tables, §9). Edit (marks `curatedAt`), archive, merge
  payers/practices (repoints tenant FKs), promote a tenant-proposed plan,
  import runs, "Refrescar catálogo". The CSV import (`scripts/catalog-import.ts`)
  is an owner-run script: `assertSafeTarget` (`KINESOFT_CONFIRM_PROD=<ref>` for
  a remote DB, also for the dry-run), aborts without BYPASSRLS, dry-run by
  default, one transaction.
- **Granting the flag**: the first superadmin is bootstrapped out-of-band with
  `scripts/set-platform-admin.ts` (`<email>` to grant, `--revoke`, `--list`),
  run by the owner against the owner/`DIRECT_URL` connection. Since BO2-C an
  existing superadmin can grant/revoke it from `/plataforma/usuarios`
  (`setPlatformSuperadmin`, risk `high`: MFA re-verification with `enforce`,
  5 / 10 min, platform audit log; the last active superadmin can't be removed).
  No tenant-level role can reach it and there is no self-service.

## 11. Session, cookies & redirects (A3b, 30-sep-2026)

- **Session refresh in the middleware.** `middleware.ts` builds a Supabase
  server client with `getAll`/`setAll` and calls `getSession()` (not
  `getUser()`: no authorisation decision is taken there, it only refreshes).
  Refreshed cookies are copied to the request and to the response, and the
  response gets `Cache-Control: private, no-store` when a `Set-Cookie` was
  written. `/_next` and `/api/webhooks` bypass it. The `x-tenant-*` strip and the
  `x-request-id` run on every path (§1, AUDIT §5.3).
- **Cookie flags.** Supabase cookies are `httpOnly`, `secure` in production and
  `sameSite=lax` (`lib/supabase/cookie-options.ts`); the `@supabase/ssr` default
  was `httpOnly: false`. `lax` is required: the OAuth callback and email links
  arrive as top-level cross-site navigations.
- **Open redirects closed.** Every `next=` goes through `safeNext` /
  `safeNextFromUrl` (`lib/safe-next.ts`): own paths only. `next=@evil.com` in
  the callback and sign-out was a real open redirect
  (`https://app@evil.com`).
- **Login/logout CSRF.** The three auth POSTs (sign-in, sign-out, google) check
  `Origin` / `Sec-Fetch-Site` with `isAllowedOrigin`.
- **Login errors** use a closed map of codes (`rate_limited`,
  `invalid_credentials`, `missing_credentials`, `email_not_confirmed`,
  `oauth_failed`, `missing_code`, `link_invalid`); any other `?error=` shows a
  generic message (no reflected text).
- **Google OAuth** no longer asks for `prompt=consent` / `access_type=offline`
  (KineSoft never needs a Google refresh token).
- **`/auth/confirm`** verifies `token_hash` with `verifyOtp` for signup, email,
  invite, recovery and magiclink. On `recovery` it sets `ks_recovery`: httpOnly,
  15 min, value `<userId>.<exp>.<hmac>` signed and checked with
  `timingSafeEqual` (`lib/recovery-cookie.ts`). The reset (A3c,
  `updatePasswordWithRecoverySession`) skips the current password only with a
  valid cookie of the same user, and deletes it after success (single use);
  without it the current password is required.

### 11.1 Verificación local del access token (PF-0b, 15-oct-2026)

- **Qué cambió.** El actor (`getAccessSnapshot` → `getActor`: toda página, action y /plataforma) ya no llama a
  `auth.getUser()` (HTTP a GoTrue) en cada request. `getSessionUser()` (`lib/session-user.ts`) toma el access token de
  la cookie (`getSession()`, sin red salvo refresh) y lo verifica **local** (`lib/session-jwt.ts`): HS256 con
  `SUPABASE_JWT_SECRET` (`node:crypto`, comparación en tiempo constante) o, con las signing keys asimétricas,
  `getClaims()` de supabase-js (JWKS cacheado 10 min por proceso). Se exige `exp` (±30 s), `iss` =
  `<NEXT_PUBLIC_SUPABASE_URL>/auth/v1`, `aud`/`role` = `authenticated`, `session_id` y un `sub` que no sea el del
  token de realtime (`rt:…`). Memo por request de Next y por token (también dentro de una server action).
- **Fallar cerrado / degradar.** Malformado, vencido o sin `sub` → sin sesión, sin red. Lo que no se puede PROBAR
  localmente (firma con otra clave, `iss` distinto, otro `alg`, sin secreto, claims raros, la API de supabase-js
  cambió) **cae a `getUser()`**: un token falso lo rechaza GoTrue; un error de configuración (secreto rotado, dominio
  propio) deja la app como antes de PF-0b en vez de desloguear a todos. Nunca se acepta un token por descarte. Se
  loguea `session.jwt_local_fallback {reason}` una vez por proceso y motivo (nunca el token): **si aparece en Vercel,
  el camino rápido no está andando** (revisar `SUPABASE_JWT_SECRET` y la URL).
- **Lo que se acepta perder: revocación inmediata (salvo el corte de §37).** Un access token vale hasta su `exp` (≤ 1 h en
  Supabase) aunque la sesión se cierre en GoTrue o se borre el usuario. **No aplica al cambio de contraseña ni de email ni
  a «Cerrar sesión en los otros dispositivos»:** desde GA SET-3K (M42b) cortan en el acto con
  `UserProfile.sessionsValidAfter` ([§37](#seguridad-cuenta)). El resto lo cubren: `UserProfile.disabledAt` (se lee en cada request
  en la misma sentencia de las membresías: deshabilitar corta al instante), las membresías y el estado del
  consultorio (también por request), y `getStrictSessionUser()` (GoTrue) en los puntos sensibles: invitación, alta,
  portal y turnero (piden `email_confirmed_at`, que el JWT no trae), reset/cambio de contraseña, elección de
  consultorio y fin de soporte. **Plataforma** y el 2FA de PL deben sumarlo (handoff de PF-0b a
  `lib/platform-actor.ts`).
- **El secreto.** `SUPABASE_JWT_SECRET` ya existía (realtime). Con él se puede FIRMAR una sesión de cualquier usuario:
  es tan sensible como la service key (server-only, guard (d) de `guard-realtime.mjs`, nunca en logs).

### 11.2 «Mantenerme conectado» y contacto para WhatsApp (Tanda B, 18-oct-2026)

- **«Mantenerme conectado»** (`lib/supabase/session-mode.ts`, ARCHITECTURE «Cache & cookies»). Destildado: las
  cookies `sb-*` salen **sin `maxAge`** (cookies de sesión del navegador) y `kine_session_mode=ephemeral` (httpOnly,
  `secure` en prod, `sameSite=lax`, también sin `maxAge`) hace que cada refresh las reescriba igual; si la preferencia
  venciera antes, el primer refresh volvería a persistir 400 días. Un POST de login sin el campo = persistente (el
  form manda hidden `remember=0` + checkbox `1`). La preferencia se escribe solo con un login exitoso; el sign-out y el
  middleware (preferencia sin sesión, fuera de `/api/auth/*` y `/auth/*`) la borran, así otra persona que entra con
  Google en ese navegador no la hereda. OAuth siempre persistente. **Límite:** Chrome/Edge con «Continuar donde lo
  dejaste» restauran las cookies de sesión; el cierre por inactividad para PCs compartidas queda en el backlog C.
  Tests: `session-mode.test.ts`, `sign-in-session-mode.test.ts`.
- **`getPatientShareContact`** (`lib/booking-share-actions.ts`, WA-0). Lectura de **un** teléfono al abrir el drawer
  (no un campo del DTO de la agenda, que daría el contacto de todos los pacientes del día). Acceso con
  `patientAccessFor` del server, no el `patientAccess` de la fila (que colapsa `admin` en `basic`): `full` y `admin`
  (Secretaria/Facturación, AUDIT §5) ven el número; `basic`/`none`, un id de otro tenant o inexistente → `hidden`, con
  `where: { tenantId }` a mano. `hidden` **no** muestra el aviso «no tiene un celular válido»: confirmaría que hay un
  número cargado. Sin audit a propósito (mismo dato que el perfil). `tests/integration/booking-share-contact.test.ts`.

## 12. Observability & headers (A3b, 30-sep-2026)

- **Next 14.2.35** (from 14.2.18): CVE-2025-29927 (middleware bypass via
  `x-middleware-subrequest`, which would have skipped the header strip),
  plus 56332, 32421, 57822 (SSRF via `Location`), 55183/55184/67779 (RSC).
- **Sentry** (`@sentry/nextjs` 11.1.0) is a **total no-op without
  `SENTRY_DSN`**: `next.config.mjs` is not wrapped and `register()` returns
  early. With a DSN: `sendDefaultPii: false`, and `beforeSend`,
  `beforeSendTransaction` and `beforeBreadcrumb` pass through `redact()`.
  **No client SDK** (bundle budget). Since BO1-D the error boundaries send a
  beacon to `/api/client-errors` (own origin, 20/min/IP, redacted before
  `captureException`), so client-side render errors do reach Sentry (§19).
- **PII redaction** (`lib/redact.ts`, used by the logger and by Sentry): by key
  (password, secret, token, authorization, cookie, apikey, dni, documentId,
  cuit, cuil, phone, whatsapp) and by value (emails, JWTs, Bearer/Basic, MP
  tokens, `?token=` / `code=`, formatted DNI). Audit payloads carry field
  names, not values (e.g. `updatePatient`, `session.meta.update`).
- **CSP** is still **Report-Only** outside Plataforma (enforced on
  `/plataforma/**` and `/plataforma-mfa/**` since BO4, §19); reports go to Sentry (`report-uri` +
  `report-to`, derived from the DSN). Allow-listed: Google Fonts,
  youtube-nocookie, and `form-action` to Supabase + accounts.google.com (the
  portal/wizard POST redirects there). Enforce = C1, after two weeks without
  own violations.
- **HSTS** (`max-age=63072000; includeSubDomains; preload`) only when
  `VERCEL_ENV=production`; server-action `allowedOrigins` drop `localhost` in
  Production. Both are computed at build time, so Vercel must expose System
  Environment Variables to the build.

## 13. Capabilities and the agenda surfaces (B-pre 01-oct, Planes ES1 04-oct-2026)

**Matrix** (`lib/capabilities.ts`, pure; `lib/authz.ts` resolves the role from
the Membership — `Actor` still doesn't carry it):

| Capability | OWNER/ADMIN | PRACTITIONER | ASSISTANT | BILLING |
| --- | --- | --- | --- | --- |
| `agenda.viewAll` | ✅ | ✅ | ✅ | ✅ |
| `agenda.reception` | ✅ | ✅ | ✅ | — |
| `agenda.manageBlocks` (anyone, incl. "everyone") | ✅ | — | ✅ | — |
| `agenda.manageOwnBlocks` | ✅ | ✅ | ✅ | — |
| `clinical.read` | ✅ | ✅ | — | — |
| `schedule.configure` | ✅ | — | — | — |
| `billing.manage` | ✅ | — | — | ✅ |
| `tenant.admin` | ✅ | — | — | — |

- **Fails closed**: unknown role or no membership → empty set. The UI only
  hides; every action calls `requireCapability(...)` / `requireTenantAdmin(...)`
  (`ForbiddenError`). The six copied `role === OWNER|ADMIN` checks are gone.
- **`clinical.read`** gates `title`/`description`/notes in
  `listAgendaBookings` (null + `clinicalHidden`) on top of the per-patient
  basic gate (§1.1): ASSISTANT and BILLING operate the agenda without clinical
  content.
- **`billing.manage`** is not yet required by any charge action; before
  enforcing it the owner decides whether the practitioner charges (ROADMAP).
  Since SR it **does** decide who sees the whole clinic's revenue (§16).
- Known gap (C0): `buildActor` requires a `Practitioner` row
  (`lib/session.ts:91-97`), so a Secretaria (ASSISTANT) can't log in without one.
**Planes ES1 (04-oct-2026, in code; not deployed until block B closes).** Detail in
[PLANES.md](PLANES.md) §2.6/§8 and AUDIT §Ronda 14.

| Capability | OWNER/ADMIN | PRACTITIONER | ASSISTANT | BILLING |
| --- | --- | --- | --- | --- |
| `agenda.operateAll` | ✅ | — | ✅ | — |
| `plans.manage` | ✅ | ✅ (with full, checked in the action) | — | — |
| `plans.schedule` / `plans.authorize` | ✅ | ✅ (with full) | ✅ | — |

Applied since ES2b by `assertPlan*InTx` (§15).

- **Patient access level `admin`** (`lib/visibility.ts`, PD-13): a role without
  `clinical.read` (ASSISTANT, BILLING) always gets exactly `admin` on every
  patient of the tenant — never `full` (not even with `sharedPatientView`, a
  share or an assignment), never less. `admin` sees name, DNI, contact,
  insurance/coverage, emergency contact, bookings and payment status; never
  diagnosis, notes, EVA, plan titles, files, clinical activity or Seguimiento.
  `seesAll` is false for these roles (own-scope dashboard). **Rule:** every
  check that opens clinical data or clinical writes is `=== "full"` (or
  `canWriteClinical`), never `!== "basic"`.
- **Pure predicates** (`lib/capabilities.ts`): `canOperateBooking = full ||
  agenda.operateAll` (create, batch, update, status, cancel) and
  `canWriteClinical = clinical.read && full`. `bookingFieldAccess`
  (`lib/booking-field-access.ts`): a booking field is written iff it can be
  read; disallowed fields are dropped from the patch **before** the write and
  the audit. Guest bookings: operable with `agenda.operateAll || clinical.read`
  (BILLING can't). Deleting bookings and charge toggles still require full.
- **Secretaria creating patients:** `createPatient(raw, {assignTo})` assigns
  the patient to the booking's practitioner (same tenant, accepted clinical
  membership, validated in the tx); BILLING can't create; clinical fields are
  ignored. Shares and `assignPatientToPractitioner` require a clinical role.
- **Storage only via service role** (`lib/storage-internal.ts`, `server-only`,
  every `{ error }` checked): `lib/files.ts` keeps its gates; exercise media is
  signed by `signExerciseMedia(mediaId)` from the DB row
  (`lib/exercise-media-internal.ts`) — nothing signs a client-supplied key.
  Buckets private, no `storage.objects` policies for anon/authenticated (prod:
  precheck 17, MIGRACIONES-RUNBOOK §2.3). Needs `SUPABASE_SERVICE_ROLE_KEY`.
- **No PHI to the portal or the ICS:** `getPortalPlan` drops `Session.notes`;
  the ICS export decides detail with `bookingFieldAccess` (full **and**
  `clinical.read`); `listBookingsInRange` too, and `patientCondition` only with
  `clinical.read` + full.
- **RPC surface:** `getPatient` (ungated, full clinical history) and
  `saveDiagnosisDraft` were deleted; the P0.Z reviewer swept every export of
  `patients`, `bookings`, `sessions`, `diagnosis`, `portal` and
  `exercise-media` that reads Patient/Booking/Session: each one is gated.
- Known gaps → C0: the `admin` profile is read-only (the Secretaria can't edit
  contact/coverage yet) and the directory still uses the basic projection for
  `admin`. (The ⌘K condition search is tenant-filtered since EV0.)

**Availability reads** (`lib/availability-actions.ts`): `agenda.viewAll`, zod,
every input id (practitioner, service, location, patient, insurer) validated
against the tenant **with an explicit error** (an IDOR doesn't look like "no
availability"), loader with `where: { tenantId }` by hand. Responses carry **no
PHI** (BILLING sees them). No cache.

**Reception** (`markReceptionAction`): administrative action with
`agenda.reception` + optimistic lock (`expectedUpdatedAt`) + audit
`booking.reception.<action>`. Access rule: a role with `agenda.manageBlocks`
(admin, Secretaria) operates any booking; a PRACTITIONER only own bookings or
bookings of patients he has **full** access to (guests ok). Undo returns a guest
or an unpaid public reservation to PENDING, not CONFIRMED, so reception can't
confirm an unpaid public slot by accident.(Access rule `lib/bookings.ts:~1748-1750`;
undo `lib/reception-state.ts:40-49` — both from the B-pre review fixer.)

**Day lock / blocks** (`lib/time-blocks.ts`): own agenda with
`agenda.manageOwnBlocks`; another practitioner or "everyone" (a row with
`practitionerId` null) needs `agenda.manageBlocks`. Cancelling affected
bookings goes through `cancelBookingsInTx`, which **skips** bookings with a
recorded payment (H1); the apply aborts with `changed` if the affected set
moved since the preview.

**Schedule / locations / PS / PP writes**: `schedule.configure`, ids validated
against the tenant, location writes behind the locations advisory lock (shared
to use a location, exclusive to archive or change the primary).

## 14. Verticales, módulos y /plataforma de consultorios (EV0, 07-oct-2026)

Diseño en [ARCHITECTURE.md ADR-005](ARCHITECTURE.md); contratos en [VERTICALES.md §3](VERTICALES.md).

- **Módulos = barrera en la action, no en el nav.** `requireModule` / `assertModule` (`lib/authz.ts`) en cada export
  de un área con módulo: escrituras y lecturas de detalle tiran `ForbiddenError` (`MODULE_DENIED_COPY`), lecturas
  compartidas devuelven `[]`. El `layout.tsx` de segmento (`guardModuleSegment`) y el nav son UX. Por eso la
  revisión cerró `lib/programs.ts` (N1) y `createExercise`/`ensureTag` (N2): un consultorio General los podía invocar
  por RPC aunque no viera el botón.
- **Escritor único de entitlements** (`lib/tenant-entitlements-internal.ts`, server-only): después de
  `bootstrapTenant`, nadie más escribe `vertical`, `plan`, `subscriptionStatus`, `trialEndsAt` ni
  `publicBookingEnabled`. Allowlist por `source` (tira ante una key fuera de la lista):
  - `platform`: todo (desde BO también `status`, `statusReason` (se audita solo la clave) y `seatLimitOverride`, con `statusChangedAt`/`subscriptionStatusChangedAt`
    derivadas); exige actor superadmin, cruza tenants por `prismaService`;
  - `tenant-settings`: solo `publicBookingEnabled`; exige `homeTenantId === tenantId`, tx con `runWithRls`;
  - `onboarding`: solo `vertical`, mientras el onboarding siga abierto;
  - `billing`: `plan/subscriptionStatus/trialEndsAt`, para el webhook futuro, que **deriva el `tenantId` del pago
    verificado** contra MP, nunca del body.
  FOR UPDATE + CAS (`expectedUpdatedAt`) y revalidación de `tenantEntitlementTags` solo si hubo cambio. Gate: grep 1
  (excepción: los seeds, que no corren en prod).
- **Audit de plataforma en el tenant afectado.** `auditPlatformInTx` escribe el `AuditEvent` en el consultorio que se
  editó (`action: "platform.*"`, `payload.platform.actorHomeTenantId`) **y**, desde BO, la fila global de
  `PlatformAuditEvent` (§19), no en el del superadmin: el dueño del tenant ve
  quién le cambió el plan, y el tenant del superadmin no acumula eventos ajenos.
- **Lecturas de /plataforma** (`lib/platform-tenants-read.ts`): `import "server-only"` (no son server actions: no se
  pueden invocar por POST), `requirePlatformAdmin()` en **cada** export (desde BO lo fija el guard
  `tests/unit/platform-admin-guard.test.ts` para todo `lib/platform-*`) y **sin PHI**: sobre Patient, Booking,
  Session, etc. solo `count`/`_count` (grep 3); los DTOs de `-types.ts` son el allowlist y el test de integración los
  fija. El superadmin no es equipo clínico de nadie.
- **Data API de Supabase.** M2 revoca a `anon` y `authenticated` todo en `public` (tablas, secuencias, rutinas y
  `DEFAULT PRIVILEGES`), guardado por existencia de los roles. Guard 3c de `npm run guard:isolation`: falla ante un
  `GRANT … TO anon|authenticated` en migraciones o `prisma/roles.*.sql`, o si el bloque REVOKE desaparece. La app
  nunca usa PostgREST. **Pendiente de Martin:** desactivar la Data API en la consola (VERTICALES §1). M5 (SV) lo respeta:
  la función de la policy de realtime tiene EXECUTE a `PUBLIC`, sin GRANT a `anon`/`authenticated` (§17).
- **Turnos online apagados** (`publicBookingEnabled = false`, default de un consultorio nuevo): la página muestra
  "Turnos online no disponibles" (`noindex`) **sin leer la sesión ni el prefill**; slots `[]` y el submit se rechaza
  **sin escribir**. El estado de un turno ya reservado sigue consultable. Portal y turnero leen los módulos con
  `getTenantModulesById` (sin Actor; tenant inexistente = set vacío, falla cerrado).

## 15. Planes (ES2b, 07-oct-2026; en código, sin deploy hasta cerrar B)

Contratos en [PLANES.md §2.6 y §4](PLANES.md); orden de locks en [ARCHITECTURE.md ADR-004](ARCHITECTURE.md). En prod la
conexión tiene BYPASSRLS: el `where: { tenantId }` a mano y las FKs compuestas son la barrera, RLS es la segunda capa.

- **FKs compuestas como red bajo BYPASSRLS** (M1, ADR-001): `Booking_plan_tenant_fkey` (`programId, tenantId`),
  `Booking_plan_patient_fkey` (`programId, patientId`) y `Booking_session_program_fkey` (`sessionId, programId`). Aunque
  una action tuviera un bug, la base no deja vincular un turno a un plan de otro consultorio, de otro paciente ni a una
  sesión de otro plan. Lo que **no** es compuesto (`TreatmentProgram.locationId`/`practitionerId`/`serviceId`, FKs
  simples) se valida a mano contra el tenant en `validatePlanRefsInTx` / `validateBookingRefsInTx` antes de escribir.
  Los tests de esa red corren con el rol owner (`skipIf(!BYPASS)` con aviso; TESTING.md).
- **Capabilities de Planes** (matriz en §13) se aplican **solo** con `assertPlanManageInTx` /
  `assertPlanScheduleInTx` / `assertPlanAuthorizeInTx` (`lib/plan-authz-internal.ts`), dentro de la tx. Orden:
  `assertModule('planes')` → capability → `patientAccessFor` → regla:
  - **`plans.manage`** = capability + acceso `full` + `clinical.read`: crear, título/notas, precio, cantidad, estados,
    archivar, re-planificar, vincular, adoptar, sacar del plan, agregar sesión a medida. La Secretaria y BILLING no.
  - **`plans.schedule`** = capability + (`full` **o** `agenda.operateAll`): generar turnos de sesiones pendientes y
    mover "este y los siguientes". La Secretaria sí.
  - **`plans.authorize`** = capability + (`full` o `agenda.operateAll`): renovar la autorización de la OS.
  - Paciente de otro tenant → `none` → Forbidden. Las primitivas del motor (`*InTx`) **no gatean**: gatea el export.
    Desde ES3 no quedan gates reimplementados: `createProgram` y `applyPlanTemplate` se retiraron y `rescheduleSession`
    usa `assertPlanScheduleInTx` + full (`lib/sessions.ts:649`; AUDIT `gates-reimplementados-legacy`). Un `templateId`
    exige además el módulo `plantillas` (`lib/plans-engine-internal.ts:199`): la barrera se había perdido en el retiro.
- **PHI del título.** El título de un plan o de una sesión es dato clínico. `planTitleFor(caps, access, title)`
  devuelve el real solo con `clinical.read` **y** acceso `full`; si no, `null`. Lo usan lecturas, dashboard y preview
  del motor. La agenda (C9) lleva disciplina, ordinal y total (`Kine · 3/10`), **nunca** el título para la
  Secretaria/BILLING/básico. `listSchedulablePlanSessions` devuelve una **allowlist** literal `{sessionId, ordinal,
  totalLive, discipline, serviceId, practitionerId, locationId, sinTurno, programId}`: sin título, notas, ejercicios ni
  precios. `programId` entró en ES3 (un id, no PHI): sin él la UI elegía mal el plan con 2 planes de la misma disciplina
  (`lib/plans-read-types.ts:220-233`).
- **Autorización de la OS** (código, autorizadas, vencimiento): la ve solo quien cumple
  `canSeePlanAuthorization(caps, access)` = `(full && clinical.read) || (plans.authorize con su regla de acceso) ||
  billing.manage`; nunca con `none`. Sale solo en el detalle del plan (`getPlanDetail`, `getPatientPlans`); **nunca** en
  la agenda (C9), el ICS, el CSV, las notificaciones ni el portal. Un PRACTITIONER en básico no la ve aunque tenga la
  capability.
- **Buscador de pacientes de la agenda** (`searchPatientsForBooking`, `lib/patient-search.ts`, P2-FX1): sin gate de
  módulo (la agenda existe en todas las verticales) y sin filtro por nivel, porque nombre + DNI es lo que ya muestran
  las proyecciones `basic` y `admin`. DTO mínimo `{id, firstName, lastName, documentId}`; **no** busca por email (sería
  un oráculo de un dato que `basic` no ve, como H-b1); archivados fuera; `where: { tenantId }` a mano. Operar el turno
  lo sigue decidiendo el server de turnos. El picker del Plan Builder usa otra búsqueda (`searchPatientsForAssignment`,
  módulo `diagnostico`, solo pacientes con acceso `full`, sin archivados).
- **Tags globales filtrados por uso** (`listAllTags`, B-L1): `Tag` no tiene `tenantId` y un consultorio puede crear
  tags de texto libre; devolverlos todos filtraba el texto de otros consultorios. Ahora solo los usados por ejercicios
  o condiciones globales o propias, `[]` sin el módulo `ejercicios`; el superadmin ve todos. `ensureTag` solo crea
  kinds de la allowlist y reserva los slugs de disciplina.
- **Sincronía turno↔sesión sin gate de módulo** (decisión de S12): es consistencia de datos, no una feature; si un
  consultorio baja de vertical, cancelar un turno de plan sigue dejando la sesión coherente.

## 16. Salas e ingresos por rol (SR, 08-oct-2026; en código, sin deploy hasta cerrar B)

Diseño en [ARCHITECTURE.md §Salas (SR)](ARCHITECTURE.md); orden de locks en ADR-004 (C2 (1b)).

- **Módulo por plan:** todo lo de abajo además exige el módulo `salas` (`assertModule`; lecturas sin él → `[]`), que
  desde GA WEB-0E (19-nov-2026, D-GA-14) viene **desde Consultorio** en las dos verticales (antes Clínica/Libre). La
  sala de espera (`salaEspera`) sigue en Clínica/Libre con sus propios gates. Plataforma puede sacar o dar `salas` a
  mano (`moduleRevokes` / `moduleGrants`).

- **Quién lee las salas:** cualquier miembro del consultorio, **solo las activas** de sedes activas
  (`listRoomOptions`, `lib/rooms.ts:156`, bootstrap de la agenda; `listRooms` sin `includeArchived`, `:111`). Son
  nombres de lugares, no PHI. Con `includeArchived` (Configuración) pide `schedule.configure`.
- **Quién las escribe:** `createRoom`/`updateRoom`/`archiveRoom`/`restoreRoom` piden `schedule.configure`
  (OWNER/ADMIN), toman las sedes en exclusivo y auditan con `auditInTx`. La sede se valida `{id, tenantId, active}`.
- **Sala en turnos, franjas, excepciones y bloqueos:** se valida contra el tenant y la sede (`lockActiveRoomInTx`,
  `lib/booking-rooms-internal.ts:63`) y además lo garantizan las FKs compuestas `(roomId, tenantId)` y
  `(roomId, locationId)` de M4: bajo BYPASSRLS (prod) una sala de otro consultorio o de otra sede no entra aunque la
  action tuviera un bug. `Room` tiene RLS ENABLE + FORCE + policy (test en `rls-isolation`, 2 roles). Cambiar la sala de
  un turno sigue `canOperateBooking` (la Secretaria sí, con `agenda.operateAll`).
- **Bloqueo de sala:** `agenda.manageBlocks` (OWNER/ADMIN/Secretaria; `lib/time-blocks.ts:209`), la misma regla que el
  candado de "todos". El PRACTITIONER no ve el alcance "Una sala" y un bloqueo de sala le sale deshabilitado ("Es un
  bloqueo de sala."). `deleteTimeBlock` exige `manageBlocks`.
- **Ingresos del dashboard por rol (SR-D5I, decisión de Martin del 08-oct).** `revenueScopeFor(caps, practitionerId)`
  (`lib/dashboard-revenue.ts:152`) sale de las **capabilities**, no de `seesAll`:

  | Rol | Capability que decide | Scope | Qué ve |
  |---|---|---|---|
  | OWNER / ADMIN / BILLING | `billing.manage` | `tenant` | "Ingresos del mes/semana" de todo el consultorio |
  | PRACTITIONER | `clinical.read` | `own` | "Tus ingresos del mes/semana": turnos donde es el profesional **actual** |
  | ASSISTANT (Secretaria) | ninguna | `none` | nada: widget y KPI ocultos, el picker de KPI no ofrece ingresos, `getRevenue` → error **sin consultar** Payment |

  - La clave de `unstable_cache` lleva el scope explícito (`revenueScopeKey`, `lib/dashboard.ts:679`): sin él, dos
    profesionales del mismo consultorio compartían la entrada durante el TTL. `monthRevenue` salió del cache de counts
    (que se comparte por visibilidad de pacientes). Test de fuga con cache real (`useRealUnstableCache()`, afirma los
    `keyParts`; TESTING.md).
  - Atribución al profesional **actual** del turno: si un turno cobrado se reasigna, la plata se muda con él (no hay
    "cobrado por" congelado). El desglose por profesional está en `/caja` (CF2).
  - **Enmienda CF2 (02-nov, D-CF2-16):** la Secretaria ve «Cobrado hoy» (Inicio y `/caja` scope `desk`: solo hoy,
    copagos + online, **sin OS**, con «Destina/Recibe»); el widget de Ingresos le sigue oculto. Detalle en §28.
  - Si la Secretaria guarda el picker de KPI, pierde una `monthRevenue` fijada (nunca la vio). `/reportes` es un
    placeholder sin datos; los "próximos turnos" muestran el copago por turno (operativo, no se tocó).
- **Facturación (SR-D4F):** los cancelados/ausentes con cobro se ven siempre y suman en "percibido"
  (`isBillingVisible`, `components/planes/plan-booking-groups.ts:242`). No cambia quién ve la pestaña.

## 17. Realtime (SV, 13/14-oct-2026; prendido en prod el 16-oct; HF-1a, 18-oct)

Diseño en [ARCHITECTURE.md ADR-006](ARCHITECTURE.md); consola y verificación en [EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md).
Con `REALTIME_DRIVER=off` (default) nada de esto corre: ni publish, ni token, ni socket.

- **El payload no lleva PHI ni se confía.** `RealtimeAgendaMessageSchema` (`lib/realtime-events.ts:33`, zod
  `.strict()`) = `{v, kind, bookingId?, practitionerId, day, roomId?, prev?, at}`: ids y un día AR. El cliente lo usa
  como «tocá acá» y **re-pide con sus propias actions** (que aplican su gate y su proyección); los avisos salen del diff
  del refetch, nunca del mensaje. Un mensaje inválido se descarta sin tirar (`parseIncoming`).
- **Token del canal** (`lib/realtime-token-internal.ts`, `server-only`; action `mintRealtimeToken`, `lib/realtime-token.ts`):
  - JWT HS256 con `node:crypto`, header `kid` opcional (`SUPABASE_JWT_KID`, SV-D15). Claims literales (SV-D6)
    `{iss:"kinesoft-realtime", aud:"authenticated", role:"authenticated", sub:"rt:<uuid>", tenant_id, purpose:
    "kinesoft-realtime", iat, exp: iat+600}`. El `tenant_id` sale del actor de la sesión, nunca del cliente.
  - Gate: `getActor()` → acceso del consultorio (BO2-D) → `realtimeAllowed` = **`!actor.support &&
    agenda.reception`** (no `agenda.viewAll`: BILLING lo tiene y quedaría adentro; `lib/realtime-bootstrap.ts`) →
    driver `supabase` → secreto presente →
    `rateLimit("rt:token:<userId>", 30 cada 10 min)`. Nunca tira (`{ok:false}` → el cliente cae a polling). El token
    y el secreto no se loguean.
  - **Por qué no sirve para otra cosa si se filtra** (10 min): `sub` no es UUID (GoTrue lo rechaza y `auth.uid()` no
    matchea), la Data API está apagada y `anon`/`authenticated` sin grants en `public` (M2 + R3), Storage sin policies
    para `authenticated`. V4 de `scripts/realtime-verify.ts` lo comprueba en staging.
  - No se expone el access token de Supabase de la sesión: vive en una cookie httpOnly (§11) y sacarlo al browser
    rompía esa barrera.
- **Policy y función (M5).** `public.kinesoft_realtime_can_read(topic, claims)`: `LANGUAGE sql IMMUTABLE STRICT`,
  INVOKER, `search_path=''`; exige `purpose`, `role`, `tenant_id` con patrón de id y `topic = 'tenant:'||tenant_id||':agenda'`
  (un `tenant_id` con `:` no escapa al topic de otro: hay test). EXECUTE a `PUBLIC` (la policy corre como el rol del
  token), sin GRANT a los roles de la Data API. Policy `kinesoft_agenda_read` **FOR SELECT TO authenticated** sobre
  `realtime.messages`, solo `extension = 'broadcast'`; **sin policy INSERT**: ningún cliente publica (V3). Tabla de
  verdad en `tests/integration/reception-call-m5.test.ts` con stubs de Supabase en ROLLBACK.
- **Service key solo en el publisher server-only** (`lib/realtime-publisher-internal.ts`, `import "server-only"`): 1
  POST a `/realtime/v1/api/broadcast` con `private:true`, tope 1,5 s y breaker. El log (`realtime.publish_failed`, a lo
  sumo 1/min por motivo) lleva tenantId, cantidad, status y motivo; nunca la key, el token ni el body. El logger
  además borra `sb_secret_…`/`sb_publishable_…` y JWT largos de la línea serializada (`scrubSecrets`, `lib/logger.ts`),
  y `lib/redact.ts` cubre `sb_*` para Sentry.
- **Bootstrap client-safe** (`realtimeBootstrap`): `{driver, url?, anonKey?, tenantId}`; solo valores `NEXT_PUBLIC_*`
  que ya viajan en el bundle. Con config incompleta degrada a `off`.
- **SSE solo en `local` y autenticada** (`app/api/realtime/local/route.ts`): con otro driver **404**; sin sesión
  **401**; sin `realtimeAllowed` **403**; el stream es el del `tenantId` del actor. `local` está **prohibido en
  Production** (`lib/env.ts`, fail-fast del build, SV-D11).
- **CSP** (sigue Report-Only): `connect-src` pasó de `wss:` genérico a `wss://<host de NEXT_PUBLIC_SUPABASE_URL>`
  (`realtimeWsOrigin`, `next.config.mjs:55`).
- **`/sala` y PD-13.** La página y el re-pedido en vivo usan `listSalaBookings` (`lib/sala-bookings.ts`): gate
  `agenda.reception` + `salaEspera`, ventana ≤ 36 h, y la proyección `toSalaWire` se hace **en el server**
  (`SALA_HIDDEN_KEYS` = `title`, `description`, `notes`, `patientCondition`, más el título del plan,
  `lib/sala-board-state.ts:78`). Antes de FX2a el refetch del cliente usaba `listAgendaBookings` y a OWNER/PRACTITIONER
  les volvían a viajar esas claves aunque la card no las pintara. BILLING → `redirect("/agenda")`.
- **Avisos por rol:** la llegada solo a roles con `clinical.read` (OWNER/ADMIN/PRACTITIONER) que son el profesional del
  turno; el llamado a quien tiene `agenda.operateAll` y no es ese profesional (`app/(app)/layout.tsx:88-91`).
- **Guards estáticos** (`scripts/guard-realtime.mjs`, corre en `npm run guard:isolation`):
  (a) exactamente una policy sobre `realtime.messages` tras reproducir todas las migraciones, FOR SELECT TO
  authenticated, con la función y `extension = 'broadcast'`, sin WITH CHECK; ninguna `FOR INSERT|UPDATE|DELETE|ALL`
  ni `ALTER POLICY`; (b) la función definida una vez, `LANGUAGE sql`, IMMUTABLE, `SET search_path`, sin SECURITY
  DEFINER ni GRANT a `anon`/`authenticated`; (c) todo write-path de `Booking` emite (`afterBookingsCommitted` o un
  wrapper `after…`; el webhook de MP incluido); (d) secretos: nada JWT/SECRET/SERVICE_ROLE con `NEXT_PUBLIC_`, ni en
  `components/**`/`app/**/*.tsx`/drivers del cliente, `server-only` en publisher y firmador, sin `console.log` ni
  `logger(…token|secret…)` en `lib/realtime-*`; (e) `@supabase/realtime-js` solo por `import()` dinámico en
  `lib/realtime-client-supabase.ts`. Limitación: (c) mira por archivo, no por función (AUDIT `guard-realtime-por-archivo`).
- **Agenda en vivo para todos los planes (HF-1a, D-HF1, 18-oct).** Antes el mint exigía el módulo `salaEspera` (solo
  Clínica/Libre) y un consultorio en plan Consultorio con Secretaria no tenía agenda en vivo (AUDIT H-RT3). Ahora el
  gate es la capability sola; BILLING y soporte siguen afuera. Lo que abre es poco: el canal lleva avisos «cambió
  algo» sin PHI y cada vista re-pide con su propia action y su propio gate. `/sala`, «Llamar», la TV y los avisos de
  llegada siguen exigiendo `salaEspera`.
- **Endurecimiento de HF-1a (H-RT1).** `lib/env.ts` recorta `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_KID` y la anon key
  (un `\n` de Vercel cambiaba la firma); la copia de la anon key que inlinea el build en el navegador **no** pasa por
  ese recorte (AUDIT `anon-key-navegador-sin-recorte`). `/plataforma/sistema` muestra largo, si había espacios al borde
  y una **huella** (sha256 con prefijo propio → 8 hex) del secreto, nunca el valor; la misma huella imprime
  `scripts/realtime-verify.ts`. «Probar desde el servidor» (`lib/platform-realtime-probe{,-internal}.ts`,
  `requirePlatformAdmin`) firma con el mismo código y se une a un tenant **sintético** (`PROBE_TENANT_ID`); el motivo
  se recorta y se le tapan JWT y anon key. Cada rechazo del mint deja `realtime.mint_denied` con un código (una vez por
  usuario, motivo y 10 min), sin token ni secreto.
- **Pendiente de Martin** (EXTERNAL-CONFIG §0.8 y §3.1): el QA de «En vivo» en prod después del re-pegado del secreto;
  Node 22 en Vercel si quiere usar «Probar desde el servidor».

## 18. Identidad y acceso (IAM, 14-oct-2026)

Diseño en [ARCHITECTURE.md §Identidad y acceso + ADR-007/ADR-008](ARCHITECTURE.md); consola en
[EXTERNAL-CONFIG.md §0.4](EXTERNAL-CONFIG.md).

- **Match de email exacto (hallazgo [A] ILIKE, IAM-0a).** Prisma traduce `{ equals, mode: "insensitive" }` a `ILIKE`,
  donde `_` y `%` son comodines: `jpere_@hotmail.com` (verificado) matcheaba la ficha de `jperez@hotmail.com`. Pasaba en
  el portal (fichas ajenas), en el vínculo de `/auth/callback` (`Patient.userId` ajeno = toma de ficha), en la
  precarga del turnero (PHI ajena) y en onboarding. Ahora todo match de email usa `emailEqualsFilter` (escapa `\ % _`)
  **y** `sameEmail` (post-filtro exacto normalizado) de `lib/email-match.ts`; `findUserByEmail` del puerto también
  compara exacto. Guard: `tests/unit/email-match.test.ts` («ningún email con ILIKE pelado» en `lib/` y `app/`).
  Abierto (C, baja): `insurers-internal.ts:26` y `catalog.ts:168` comparan nombre/código con ILIKE sin escapar.
- **Staff ≠ paciente** (AUDIT §5.22): `usedAsPortalPatient` (`lib/invite-activation-internal.ts:139`) en las dos
  puertas de `/invite` (antes de tocar GoTrue en la activación); el portal no le manda link a una identidad con
  membresía; el vínculo de fichas al iniciar sesión tampoco.
- **Tokens de invitación.** En la base solo el hash (sha256); el crudo viaja en el mail. «Reenviar» rota el token y
  el hash anterior va a `priorTokens` (el link del mail anterior sigue valiendo); «Generar link nuevo» vacía
  `priorTokens`; «Anular» = `revokedAt`. Aceptar/activar es CAS `acceptedAt IS NULL AND revokedAt IS NULL`. Suspender a
  un miembro anula sus invitaciones pendientes (aceptar una reactiva la membresía).
- **Activación con `createUser(email_confirm)` solo con token válido** (enmienda AUDIT §5.26, IAM-D1): el email lo fija
  la invitación (el link llegó a ese buzón), no quien activa. Adoptar un zombie (`updateUserById({emailConfirm:true})`)
  solo si `canSafelyDeleteAuthUser` (nunca entró, sin confirmar, sin perfil, membresías ni fichas). Guard:
  `tests/unit/email-confirm-guard.test.ts`.
- **Sin oráculo de cuentas.** Signup, olvidé contraseña, reenviar verificación y el link del portal responden igual
  exista o no la cuenta (o la ficha). Signup sobre una cuenta confirmada → mail «Ya tenés una cuenta» al buzón; sobre una
  sin confirmar → re-manda la verificación **sin pisar la contraseña** (anti pre-account takeover, desvío aceptado de
  IAM-2c). El portal solo pide un magic link si hay ficha con ese email exacto: `generateLink(magiclink)` a un email
  sin cuenta la crea (supuesto S4). Rate limit por IP y por hash del email en todos.
- **`/auth/confirm` resistente a escáneres** (AUDIT §5): el GET valida y redirige a `/auth/confirm/continuar`, **no
  canjea**; el POST (form que se manda solo) exige origen propio (`isConfirmPostAllowed`) y recién ahí `verifyOtp`.
  `next` siempre por `safeNext`. Limpia `kine_tenant` (login nuevo).
- **Reset por admin nunca expone el link.** `sendMemberPasswordReset` (`lib/invitations.ts:869`) manda el mail y
  devuelve solo el estado del envío; ni el resultado, ni el audit, ni el log llevan el link (con verlo, el OWNER o el
  ADMIN tomarían una cuenta que puede ser de otros consultorios). No va al OWNER si lo pide un ADMIN, ni a un
  suspendido, ni si el usuario de Auth no es el de la membresía. 10/h por actor y 1 cada 10 min por destinatario.
- **Suspensión de membresía** (`Membership.disabledAt`): corta el acceso a ese consultorio en `isUsableMembership`
  (no a los demás) y lo saca de lo reservable. Nadie se suspende a sí mismo ni al OWNER; re-invitar a un suspendido se
  rechaza («Usá Reactivar»).
- **Cookie `kine_tenant`** = tenantId, httpOnly; se limpia en cada login y nunca se confía: `chooseActiveTenant` la
  ignora si no es una membresía usable; `switchTenant` responde lo mismo para ajeno, suspendido o basura.
- **Actor sin profesional.** `Actor.practitionerId` es `null` para Secretaria y Facturación; un `where` con ese `null`
  abriría lo «sin asignar» (`IS NULL`). Helpers `ownPatientsWhere` / `isActorPractitioner` y guard estático
  `tests/unit/actor-practitioner-guard.test.ts`. `createBooking` rechaza el id de una Secretaria (IAM-4b).
- **`EmailLog` sin email en claro**: `toHash` (sha256 del email normalizado), `toMasked` (`j***@dominio`) y solo el host
  del link (el link lleva el token). RLS ENABLE + FORCE; escribe `prismaService` (envíos sin Actor). Los logs de
  `issueAccessLink` y `sendEmail` registran el host, nunca el token ni la URL; el rechazo del vínculo del portal ya no
  loguea el email.
- **Puerto único de Auth admin**: `auth.admin.*` solo en `lib/identity/auth-admin.ts` (verificado con grep al cierre de IAM y de BO; todavía sin guard estático, AUDIT `guard-auth-admin-y-getuser`);
  `auth.getUser()` solo en `lib/session-user.ts` (`getStrictSessionUser`, alias `getVerifiedSessionUser`; PF-0b). `lib/invitations.ts` no usa el cliente admin ni
  `inviteUserByEmail` (guard en `tests/integration/invitations-email.test.ts`).

## 19. Back-office de Plataforma (BO, 14-oct-2026)

Diseño en [ARCHITECTURE.md §Back-office de Plataforma + ADR-009..015](ARCHITECTURE.md); consola en
[EXTERNAL-CONFIG.md §0.5](EXTERNAL-CONFIG.md); hallazgos en [AUDIT.md «Hallazgos del bloque BO»](AUDIT.md).

- **Una barrera por export.** Todo `lib/platform-*` corre por `prismaService` (BYPASSRLS) y cruza consultorios: la
  única barrera es `requirePlatformAdmin(action)` al principio de cada export (`lib/platform-actor.ts:197`). Lo fija el
  guard estático `tests/unit/platform-admin-guard.test.ts` (lee el código: cada `export async function` la llama o
  delega en un `*-internal` que la llama; puros exceptuados por lista) y prohíbe `find*` sobre tablas clínicas en esos
  módulos (Plataforma cuenta, nunca lee pacientes, turnos ni HC). Un superadmin deshabilitado (`UserProfile.disabledAt`)
  queda afuera igual que uno sin flag. A quien no es superadmin, `/plataforma` le contesta 404 (`notFound()`).
- **Registro de plataforma** (`PlatformAuditEvent`): solo inserción por trigger (UPDATE/DELETE/TRUNCATE rechazados
  también al owner), SERVICE_ONLY (RLS sin policies), doble escritura con el `AuditEvent` del consultorio afectado.
  Payloads con nombres de campos, no valores (`statusReason` se audita como clave, no como texto).
- **Soporte** (decisión 3 de Martin, ADR-012):
  - cookie `kine_support` firmada con HMAC (clave derivada de `SUPABASE_SERVICE_ROLE_KEY` con etiqueta propia) y ligada
    al `userId`: copiada a otra cuenta no vale; se ignora y borra si la fila está cerrada o el superadmin perdió el flag;
  - **sin vencimiento** por decisión de producto (termina al salir o al cerrar sesión): por eso el MFA y la
    re-verificación de `support.start` (`high`) son la defensa, y **el soporte no se despliega sin MFA en enforce**;
  - capacidades de Secretaria sin `clinical.read` y visibilidad de pacientes de la Secretaria (sin HC);
  - transacciones en solo lectura (`transaction_read_only`) salvo las actions de Configuración de la allowlist estática
    `SUPPORT_WRITABLE_ACTIONS` (`lib/support-writable.ts`, guard `tests/unit/support-writable.test.ts`);
    `setSharedPatientView` queda afuera a propósito;
  - exports (agenda, pacientes, consultorio) → 403 y token realtime rechazado; cada `audit()` lleva `supportSessionId`;
  - el OWNER recibe un mail al empezar (motivo genérico; el texto libre queda en Configuración → «Accesos de soporte»).
- **MFA de superadmin** (BO4, ADR-014): con `PLATFORM_MFA_ENFORCEMENT=enforce`, AAL2 (TOTP de Supabase) para todo
  `requirePlatformAdmin` y re-verificación de 10 min para las acciones `high` (suspender/baja/slug, cortar acceso de un
  miembro, transferir OWNER, deshabilitar usuario, dar superadmin, entrar como soporte, pedir export). La cookie
  `kine_platform_reauth` es `<userId>.<exp>.<hmac>`, httpOnly, `sameSite=strict`, `path=/plataforma`, TTL 10 min, y la
  setean solo las actions de `lib/platform-mfa-actions.ts` después de un `verify` exitoso. `mfaStep` solo vale con
  `mfa.enroll`/`mfa.verify` (`mfa_step_misuse` si no). Si GoTrue no responde, se falla cerrado (`unavailable`).
  **Desde PL-Z**, con `enforce` apagado (el default de PL-2) las acciones `high` no quedan sueltas: piden el step-up de la
  2FA por usuario (§20).
- **CSP enforced en Plataforma** (`next.config.mjs:141`, `/plataforma/:path*` y `/plataforma-mfa/:path*`): sin Mercado
  Pago, sin `unsafe-eval` en prod, `connect-src`/`img-src` sin comodín `https:`, `form-action 'self'`,
  `frame-ancestors 'none'`. Se suma a la Report-Only global (que sigue reportando). Efecto: la toolbar de Vercel no
  carga en Preview dentro de `/plataforma`.
- **Rate limits nuevos:** cada clave de `PLATFORM_ACTION_POLICY` por superadmin (p. ej. `support.start` 10/10 min,
  `user.superadmin.update` 5/10 min, `tenant.export.request` 5/10 min, `mfa.verify` 10/10 min; el cupo corre **antes**
  del MFA para frenar adivinar códigos), `/api/health` 60/min/IP, `/api/client-errors` 20/min/IP,
  `/api/consultorio/export` 3/h **por consultorio** (tabla §8).
- **Export del consultorio** (BO5-C): solo el OWNER aceptado y habilitado (desde PL-Z, además con la 2FA verificada si la
  tiene: §20), también suspendido o dado de baja (BO-D4);
  ADMIN, el resto de los roles y el soporte → 403. Columnas por allowlist (`EXPORT_FIELDS`); **excluye** tokens de
  invitación y `EmailLog`, `Payment.rawPayload` (MP), `PatientFile.storageKey` y binarios, `ip`/`userAgent` de auditoría
  y soporte, ids de Auth (`Practitioner.userId`, `Patient.userId`, `superadminId`), claves de idempotencia, notas internas
  de Plataforma (`statusReason`, `seatLimitOverride`) y `PlatformAuditEvent`. Sale `team.userId` (id opaco, para mapear el
  `actorId` del audit; decisión de Martin). Audit doble `started`/final. `no-store` + `nosniff`. El superadmin solo
  **pide** el export al titular por mail.
- **Cron** (BO5-A): `/api/cron/*` son públicas a nivel red; la única barrera es `Authorization: Bearer CRON_SECRET`,
  comparada en tiempo constante sobre sha256 (`lib/cron-auth.ts`). Sin secreto: 503 en Production (se ve como config
  faltante), 401 fuera; nunca «abierto porque no hay secreto». El log no guarda el header.
- **Mantenimiento** (BO5-B): `MAINTENANCE_MODE=on` cierra todo con 503; el webhook de MP y `/api/health` siguen. El strip
  de `x-tenant-*` y el `x-request-id` corren igual en el 503 (AUDIT §5.3 preservado). `MAINTENANCE_MESSAGE` es público
  (se renderiza como texto, máx. 280). Sin bypass de superadmin.
- **`/plataforma/sistema`** muestra solo **presencia** de la configuración externa (Upstash, Sentry, Resend, MP, realtime,
  cron) y enums re-validados, nunca valores (`lib/platform-system-logic.ts`, test `platform-system.test.ts`).
- **`/api/health`** responde solo `{ ok, db, maintenance, time }`: sin entorno, versión ni mensaje de error.
- **`/api/client-errors`** (beacon de los error boundaries, sin SDK de cliente): origen propio, cuerpo ≤ 16 KB leído como
  texto, `scrubTokenPaths` + `redact()` antes de Sentry, respuestas sin cuerpo.
- **Activación del titular desde Plataforma** (BO2-A): la cuenta se crea **sin confirmar y sin contraseña**
  (`createUser({ emailConfirm: false })`) y el titular recibe un link de recovery a `/reset` para elegir contraseña; el
  link no viaja al navegador si el mail salió (enmienda AUDIT §5.26).

## 20. 2FA por usuario, step-up y escalada a HC (PL-2 / PL-Z, 15-oct-2026)

Hallazgos en [AUDIT.md «Hallazgos de PL-Z»](AUDIT.md); consola en [EXTERNAL-CONFIG.md §0.5-§0.6](EXTERNAL-CONFIG.md).

- **2FA por usuario** (PL-2a, ADR-017): opcional, en `/cuenta/seguridad`. Métodos: TOTP (puerto MFA de BO4), código por
  email (HMAC, 10 min, 5 intentos) y 10 códigos de recuperación. Quien la tiene activa pasa por `/verificar-acceso` antes
  de la app o de Plataforma (`twoFactor.state === "required"` en la foto de acceso).
  - **Una sesión `aal2` de GoTrue cuenta solo si el usuario tiene TOTP en KineSoft** (PL-Z, a2#1,
    `lib/two-factor-logic.ts`). Antes, enrolar un TOTP propio contra la API de GoTrue (con el access token) dejaba la
    sesión en `aal2` y salteaba el código por email.
  - Enrolar un método nuevo con otro ya activo pide step-up (a2#3): con la sesión robada no se suma un segundo factor.
  - Regenerar códigos de recuperación toma el lock del usuario (a2#5); onboarding y aceptar invitación cortan con la 2FA
    pendiente (a2#6).
  - 🟡 **A verificar (a2#7):** si GoTrue rechaza el reuso de un código TOTP dentro de su ventana (anti-replay). Si no, un
    código visto (hombro, captura) sirve ~30 s más.
- **Step-up** (`requireStepUp`, cookie `kine_stepup`, 10 min): re-pide el código antes de las acciones de riesgo del
  consultorio (permisos, «Atiendo pacientes», transferir la titularidad, cambiar de plan). Sin 2FA activa, la UI pide
  activarla.
- **Step-up en Plataforma** (PL-Z, a2#4): con `PLATFORM_MFA_ENFORCEMENT` distinto de `enforce`, `requirePlatformAdmin`
  pide `requireStepUp({ userId })` para toda acción `high` de `PLATFORM_ACTIONS` (`lib/platform-actor.ts`). Con `enforce`
  sigue la re-verificación de BO4 (§19). El superadmin tiene que tener la 2FA activa; un superadmin no resetea la 2FA de
  otro superadmin (a2#8).
- **Export del consultorio** (a2#2): con la 2FA pendiente, `GET /api/consultorio/export` responde 401. El export del
  Titular que no atiende incluye la HC: **excepción de portabilidad** (Ley 25.326), AUDIT §5.50. Desde BC2 es la única
  vía a TODA la HC también para el Titular que atiende, y corta por inactividad (ZA-8). Desde CZ pide además 2FA
  prendida + código fresco (§32).
- **Guard de escalada a HC** (PL-Z, a3#5, `lib/team-internal.ts`): asignar un rol que atiende (invitar, cambiar de rol,
  reactivar) exige ser Titular o miembro clínico. Sin esto, un ADMIN con «Configuración» (que no ve HC) podía invitar a
  una cuenta propia como Profesional y abrirse la HC. Copy: «Solo el titular o un profesional del consultorio pueden
  sumar a alguien que atiende.»
- **ADMIN nunca atiende** (§20.17, PL-Z): `isClinicalMember` y `clinicalMembershipWhere` devuelven `false` para ADMIN
  aunque la fila diga `clinical = true`; ningún camino de lectura le abre la HC por ese flag.
- **Leads** (a4#1): el tope global diario se consume solo si pasan el de IP y el de email: una IP sola ya no agota el cupo
  del día.

### 20.1 Pausa de la 2FA del superadmin (HF-3, 18-oct-2026; D-HF7)

Por qué (AUDIT H-2FA): apagar el TOTP propio no sirve, porque sin ningún método cada step-up pide «Activá la
verificación en dos pasos» y eso bloquea las acciones `high` de Plataforma.

- **Variable** `SUPERADMIN_2FA_BYPASS="<userId>@AAAA-MM-DD[,…]"`, leída de `process.env` en cada llamada
  (`lib/two-factor-bypass.ts`; lógica pura en `lib/two-factor-bypass-logic.ts`). La carga Martin; el agente no lee el env.
- **Falla cerrado.** Aplica solo si: superadmin (`isPlatformAdmin`) no deshabilitado; su id exacto en la lista; la fecha
  no venció (vale hasta el fin de ese día AR); vence a **≤ 30 días** (más lejos se ignora con `2fa.bypass_ignored`);
  `PLATFORM_MFA_ENFORCEMENT` distinto de `enforce`. **Una entrada mal formada invalida toda la variable.**
- **Dónde actúa:** la foto de acceso (`lib/session.ts`) deja la 2FA `satisfied` (no pasa por `/verificar-acceso`);
  `requireStepUp` sale antes y deja `logger.warn("2fa.stepup_bypassed")` por cada salto; `support.start` registra
  `twoFactorBypass: true`.
- **Dónde NO actúa:** `resolveTwoFactorSession` / `assertStepUp` (cambiar o apagar la 2FA sigue pidiendo el código) y
  **enrolar un factor nuevo** en `/plataforma-mfa/configurar` (`requireStepUp(…, { allowBypass: false })`): con la
  contraseña sola alguien podría dejar un TOTP propio que sigue valiendo cuando la pausa vence.
- **Rastro visible:** banda en Plataforma y en `/cuenta/seguridad` («La verificación en dos pasos está en pausa para tu
  usuario hasta el dd/mm…»). Se apaga sola al vencer.
- **Riesgo aceptado por Martin:** mientras dure, **con la contraseña sola se opera Plataforma entera** (las 14 acciones de
  riesgo incluidas). Mitigación: contraseña única, 14 días (tope 30), solo su id. Arreglo de fondo en backlog:
  «Recordar este dispositivo 30 días» + step-up de 60 min para superadmin.

## 21. Evoluciones de HC (EV2, 15/16-oct-2026; desde T4 se llaman «fichas», §23)

Modelo e invariantes en [ARCHITECTURE.md ADR-020](ARCHITECTURE.md); «preservar» en AUDIT §5.50-55; hallazgos en
[AUDIT.md «Hallazgos de EV2»](AUDIT.md). Un solo gate (`clinicalNoteGateInTx`): módulo `evoluciones` + `clinical.read` +
acceso `full` al paciente; además `practitionerId` para escribir. **Desde BC2 (ADR-046) el gate devuelve el scope del
resolver y cada lectura filtra por registro:** `full` es acceso a datos, nunca a fichas ajenas (§1.1). Los rechazos no
distinguen «no existe» de «no podés» (`forbidden` / `notFound` sin pistas).

| Rol | Ver | Crear / enmendar | Editar (24 h) | Anular | Imprimir | Export del consultorio |
|---|---|---|---|---|---|---|
| Autor (profesional con datos `full`) | las propias | sí (enmendar: solo las propias) | solo las propias | solo las propias | sí, lo visible (auditado) | — |
| Titular clínico / co-titular | **solo las propias y las compartidas** (BC2) | las propias | solo las propias | solo las propias (EV2-D15 enmendada) | lo visible | sí, con toda la HC (2FA pendiente → 401) |
| Profesional con grant AUTHOR / NOTE | también las compartidas | no sobre las ajenas (PA-4) | solo las propias | solo las propias | lo visible | — |
| Custodio de un autor que ya no atiende | también las del autor | sí, también las del autor | solo las propias | **las del autor** (EV2-D15 enmendada) | lo visible | — |
| Titular que no atiende | no | no | no | no | no (404) | **sí, con HC** (§5.50, 2FA pendiente → 401) |
| Profesional sin acceso o con acceso básico | no | no | no | no | no (404) | — |
| ADMIN (nunca atiende, §20.17) | no (aunque la fila diga `clinical = true`) | no | no | no | no | — |
| Secretaria (ASSISTANT) / Facturación (BILLING) | no | no | no | no | no | — |
| Soporte de Plataforma | no (SUPPORT_CAPS sin clínico) | no | no | no | no | — |
| Paciente (portal) | **nunca** la ficha (EV2-D5); desde T4, solo la foto que le compartieron en «Documentos» (§23) | — | — | — | — | — |

- **Superficies sin HC** (guard `tests/unit/clinical-notes-guard.test.ts`): portal, ⌘K, turnero público, Plataforma,
  `/sala` y realtime, notificaciones y mails, CSV y exports internos. La sala recibe el toast «Cargar ficha» pero
  ningún texto clínico. El portal ve solo lo compartido (§23).
- **Audit** en la misma tx: `clinicalNote.create|edit|amend|void` y `clinicalRecord.print` con `entity: "Patient"` y
  solo ids/kind/revisión — **nunca** el texto ni el motivo de anulación. La impresión audita **antes** de devolver
  datos: si el audit falla, no hay datos.
- **Fuga cerrada en EV2-Z (a2):** el replay de un doble envío (23505) devolvía la nota aunque al actor le hubieran
  sacado el share entre los dos envíos; ahora la tx de recuperación vuelve a pasar por el gate.
- **Inferencia cerrada (a1):** al cambiar el paciente de un turno con evolución, quien no es clínico recibe el error
  genérico, no «tiene una evolución».
- 🟢 **a6 cerrado en BC2:** un turno no cancelado da datos `full` al profesional que atiende, y la ficha que carga es
  suya (no necesita ver la HC de otros).

## 22. Directorio público (DIR, 16-oct-2026)

Diseño en [ARCHITECTURE.md ADR-023](ARCHITECTURE.md); migración M11 en [RUNBOOK «M11 en prod»](MIGRACIONES-RUNBOOK.md);
hallazgos en [AUDIT.md «DIR y MB (16-oct)»](AUDIT.md). Por default **apagado** (`DIRECTORY_MODE` sin setear = `off`,
[EXTERNAL-CONFIG §0.7](EXTERNAL-CONFIG.md)).

- **Consentimiento por persona (Ley 25.326, DIR-D1/D11).** Aparecer es decisión de cada profesional en
  `/cuenta/perfil-publico`, no del consultorio: el consultorio solo hace opt-in de su propia página. Publicar guarda
  `listed`, `consentAt` y `consentVersion` (`2026-10-v1`, texto literal en `lib/directory-constants.ts`) en la MISMA
  escritura que los campos (lo publicado es lo que se aceptó); retirar = `listed = false` + `consentWithdrawnAt`. El
  CHECK `ProfessionalPublicProfile_listed_consent_check` de M11 impide en la base un `listed` sin consentimiento
  vigente. Revisión legal del texto **antes** de `public` (DIR-D20).
- **SERVICE_ONLY (DIR-D12).** `ProfessionalPublicProfile` no tiene `tenantId` ni hay GUC de usuario: RLS ENABLE + FORCE
  con **cero policies** (patrón de las tablas de 2FA), así que `kinesoft_app` no la ve con ningún GUC. La barrera es que
  el `userId` sale **siempre** de la sesión verificada (`getAccessSnapshot`), nunca del input; las actions exigen cuenta
  no deshabilitada y 2FA no pendiente. Soporte de Plataforma no puede publicar ni retirar por la persona
  (`DIRECTORY_SUPPORT_DENIED`, DIR-D9).
- **Sin PII en lo público (DIR-D15/D18/D21).** El snapshot, el HTML de las 3 rutas, el payload RSC y el JSON-LD no llevan
  emails (ni el público del consultorio), `userId`, `rating`, precios ni datos de pacientes; la matrícula va en el HTML
  solo si está cargada y nunca en el JSON-LD (escapado contra `</script>` y U+2028). Lo fijan
  `tests/integration/directory-no-pii.test.ts`, `directory-snapshot.test.ts` y el revisor A de DIR-Z con `curl` contra
  `next start`. Un consultorio existente sin publicar da un 404 idéntico al de uno inexistente (sin enumeración).
- **Salida inmediata.** Retiro, ocultamiento, cuenta deshabilitada por Plataforma (DIR-Z M2: el snapshot filtra
  `user.disabledAt`) o consultorio fuera de condición → fuera en el próximo request (`revalidateTag("global:directory")`
  después del commit; test `directory-disabled-user`). 404 inmediato, no 410 (DIR-D23).
- **Sin actions anónimas nuevas.** `lib/directory-internal.ts` es `server-only` y NO `"use server"`. Los `"use server"`
  del área exigen identidad: `lib/directory-settings.ts` (actor del consultorio) y `lib/public-profile.ts` (sesión
  verificada, sin actor porque el perfil cruza consultorios), más `lib/platform-directory.ts` (superadmin). El guard
  `directory-writers` fija escritor único para la moderación.
- **Moderación de Plataforma** (`lib/platform-directory.ts`, `requirePlatformAdmin("directory.moderate")`, canal
  service; motivo obligatorio para ocultar). Acciones auditadas en el registro solo inserción de Plataforma:
  `platform.directory.tenant_hide` · `tenant_show` · `profile_hide` · `profile_show` · `license_verify` ·
  `license_unverify`. «Verificada» solo la pone Plataforma, y cambiar la matrícula la borra (trigger de M11).
- 🔴 **Abiertos (baja):** B1 el lookup de alias de slug no tiene caché ni rate limit en el 404 (cada slug nuevo = una
  lectura por PK; el 404 de ficha sí queda en ISR 600 s); B2 las actions de `lib/public-profile.ts` sin rate limit
  (sesión + 2FA, solo abuso); usuario deshabilitado por Plataforma **sigue reservable en el turnero** (pre-DIR,
  `bookablePractitionerWhere` solo mira `Membership.disabledAt`).

## 23. Fichas clínicas y documentos compartidos (T4, 19-oct-2026; local, sin push)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Diseño en [ARCHITECTURE.md ADR-025](ARCHITECTURE.md) (+ enmienda T4 de ADR-020); «preservar» en AUDIT §5.56-61;
hallazgos en [AUDIT «Ronda T4»](AUDIT.md); M14 en [RUNBOOK «M14 en prod»](MIGRACIONES-RUNBOOK.md). Leer y escribir fichas
sigue pasando por el gate único de §21 (`clinicalNoteGateInTx`); desde BC2 «`canRead` sobre el paciente» abre solo las
fichas visibles por registro (§1.1).

**Superficies nuevas**

| Superficie | Quién | Barrera | Audit |
|---|---|---|---|
| `GET /api/pacientes/[id]/fichas/[noteId]/[pdf\|docx]` | equipo con `canRead` sobre el paciente | 401 sin sesión, 403 soporte, 404 ajena o enmienda (se baja por la raíz), 60/10 min por usuario | `clinicalNote.download` **antes del primer byte**; audit caído → 503 sin cuerpo |
| `GET /api/pacientes/[id]/historia-clinica/pdf` | ídem | ídem, 5/10 min por usuario, 300 fichas, 60 s (`vercel.json`) | `clinicalRecord.download` antes de los bytes |
| Portal «Documentos» (`/portal/c/[slug]/documentos`, lista y vista) | el paciente vinculado (`requirePortalPatient`) | solo `PatientDocument` propios y vivos; `select` sin ids de nota ni claves; otro paciente o revocado → 404; staff → 404 | la vista no se audita (FC-D28) |
| `GET /portal/c/[slug]/documentos/[id]/pdf` | ídem | proxeada (nunca una URL firmada al navegador), sha256 verificado, clave **derivada** (`{tenantId}/{patientId}/{id}.pdf`), 30/10 min por IP | `patientDocument.download` con ip/ua explícitos **antes de los bytes**; si falla → 503 |
| `shareClinicalNoteWithPatient` / `revokePatientDocument` / `getPatientPortalShareInfo` (`lib/patient-documents.ts`) | el autor de la raíz o su custodio (FC-D8 enmendada en BC2); nunca BASIC/ASSISTANT/BILLING/soporte/ADMIN | raíz viva, re-gate en tx2, orden nota → documentos, 30/10 min por usuario | `patientDocument.share` / `.revoke` en la tx |
| Subida firmada de archivos (§6) | acceso `full` | token HMAC 15 min + magic bytes + `move` | el de `patient-files` |
| Logo y firma (`lib/practice-assets.ts`) | logo: `tenant.sensitive`; firma: solo la propia | PNG/JPEG con magic bytes y tope de dimensiones; logo ≤ 1 MB, firma ≤ 512 KB; `expectedUpdatedAt` | `tenant.logo.update/remove`, `practitioner.signature.update/remove`, `practitioner.signature_info.update` |
| Diagnósticos (`lib/diagnoses.ts`) | escritura clínica crea propios; editar/archivar quien lo creó o `tenant.sensitive` (FC-D22) | el server re-lee y congela; `DiagnosisCode` GLOBAL_READONLY | — |

**Buckets** (privados, **sin policies**: todo pasa por la service role del server; se crean a mano, EXTERNAL-CONFIG
§0.11): `patient-documents` (PDF compartidos, 10 MB, `application/pdf`), `practice-assets` (logo y firmas, 1 MB,
png/jpeg) y `patient-files` (ya existía; límite de 25 MB). La firma de la subida vale 2 h en Storage, pero el token
propio la corta a 15 min.

**Mail sin PHI.** El aviso `portal_document` dice solo «Tenés un documento nuevo de {Consultorio} en tu portal» (o
«{Consultorio} actualizó un documento en tu portal», `lib/email/templates.ts:714`) con el link a «Documentos». Sin título,
sin tipo ni contenido de la ficha. Va solo al email **verificado** de la cuenta del portal vinculada; sin portal, la UI
ofrece invitar (el mail de invitación de siempre). Tope de 3 avisos por hora por paciente: pasado, se comparte sin mail.
Resend caído → se comparte igual. El diálogo de compartir muestra ese email **enmascarado** (`maskEmail`); el completo
nunca viaja al cliente (M-3 ★).

**Nombre del archivo descargado.** PDF y Word se llaman `{Apellido Nombre} {AAAA-MM-DD} {título de la ficha} [id6]`
(`hcFileBase`, `lib/hc-print-model.ts:432`; la HC completa usa un rótulo fijo en vez de fecha y título). El nombre del
paciente y el título quedan en la carpeta de descargas y en la carpeta de respaldo
(`Pacientes/<Apellido Nombre> (DNI n)/…`). Es intencional (el profesional los tiene que encontrar), pero cuenta como PHI
en la PC: por eso la carpeta de respaldo exige la casilla «Esta computadora la uso solo yo» y el permiso se pide dentro
del gesto. El título lo escribe el profesional: el copy no sugiere poner diagnósticos ahí.

**Rate limits nuevos** (`lib/rate-limit.ts`, Upstash en prod): compartir 30/10 min por usuario; aviso 3/h por paciente;
pedir subida 60/10 min por usuario; descargar ficha 60/10 min por usuario; HC completa 5/10 min por usuario; PDF del
portal 30/10 min por IP.

- 🔴 **Abierto (baja, a medir):** la cola serial de render de react-pdf (un render por proceso) puede encolar descargas
  bajo carga; se mide en Vercel al final (AUDIT B-5).

## 24. Cobros online con la cuenta del vendedor (T5, 22-oct-2026; local, sin push)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Diseño en [ARCHITECTURE.md ADR-026](ARCHITECTURE.md); «preservar» en AUDIT §5.62-68 (+ §5.4 enmendado); hallazgos en
[AUDIT «Ronda T5»](AUDIT.md); M18 en [RUNBOOK «M18 en prod»](MIGRACIONES-RUNBOOK.md); consola en
[EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md). Todo se probó contra el Mercado Pago **falso**.

**Tokens sellados.** Access y refresh token de cada cuenta van en `MpCredential` (SERVICE_ONLY: RLS ENABLE + FORCE **sin
policy**, invisible para `kinesoft_app` con cualquier GUC) sellados con `lib/secret-box.ts`: AES-256-GCM, IV de 96 bits,
claves versionadas en `SECRET_BOX_KEYS` (la primera sella, todas abren) y **AAD** `kinesoft:secret-box:v1|<propósito>|<recordId>|<campo>`:
un sobre copiado a otra fila, a otro campo o a otro propósito no abre. Los errores nunca incluyen la clave. En
Production, `MP_CONNECT_MODE=sandbox|live` sin `SECRET_BOX_KEYS` frena el boot; en Vercel sin claves el sellado falla
(`no_keys`) y nunca usa la clave dev determinista, que solo existe sin `VERCEL_ENV`.
Refresh rotativo con CAS sobre `version`; desconectar programa la purga a 7 días. Rotación con
`scripts/secret-box-rotate.ts` (dry-run → `--apply`), la corre Martin.

**Nada de tokens afuera.** Ni en logs, ni en `AuditEvent` (`mpAccount.connect` y compañía auditan sin tokens), ni en
respuestas de actions, DTOs (`MpAccountView` no los trae), redirects del callback, export del consultorio (`mpAccounts`
sin `webhookRef` ni credenciales; `onlineCharges` sin `publicToken` ni `rawPayload`) ni Plataforma → Sistema (solo kids
y huellas). `rawPayload` del cobro va redactado (sin payer, tarjeta ni identificación; ≤ 20 intentos). `diagnose-mp-connect`
imprime ✓/✗, nunca tokens ni códigos.

**Webhook `?acct=`.** La autenticidad no depende de la firma: siempre se vuelve a pedir el pago a MP con el token de la
cuenta y se verifica `collector_id`, `live_mode`, ARS, `oc:<id>` de esa cuenta y ese consultorio, y el monto (AUDIT
§5.63). La firma se exige según `MP_CONNECT_WEBHOOK_SIGNATURE` (`required` por default: inválida, vieja o ausente → 401
sin llamar a MP; `fetch-only` solo si S3 demuestra que MP no firma esos avisos). `webhookRef` (128 bits) solo elige la
cuenta; uno desconocido da 200 ignorado.

**OAuth.** State en la cookie `kine_mp_oauth` (HMAC `kinesoft:mp-oauth-state:v1`, httpOnly, `SameSite=Lax`, path
`/api/mp/oauth`, 10 min) atado a **usuario + sesión + consultorio + target + nonce**; el callback re-chequea que sea el
mismo actor en el mismo consultorio activo, canjea con PKCE S256 (verifier derivado del nonce) y rechaza un `live_mode`
que no coincide con el modo. Un code reusado, un state alterado o vencido, o la cookie de otra sesión → 0 canjes. Sin
`session_id` en el token, conectar falla cerrado. La cuenta del consultorio: solo el Titular, con step-up
(`lib/mp-connect-actions.ts:94,129`). Soporte nunca conecta ni crea links. La plataforma nunca cobra con su cuenta.

**Simulador bloqueado en Vercel.** `MP_CONNECT_MODE=fake` frena el boot si existe `VERCEL_ENV` **o** `VERCEL` (cualquier
scope) y el getter cae a `off` (`lib/env.ts:250-260`); `app/api/mp/fake/[...path]` da 404 fuera de fake; se guarda por
Vercel y no por `NODE_ENV` porque el E2E corre `next start`. `npm run dev:mpfake` nunca lee `.env*` y pisa todo lo que
tiene efecto externo con literales de prueba. Desde INF-DEV/ZF1 un `npm run dev` pelado ya no arranca contra un Supabase
o una base remotos (§25).

**`/pagar/[token]` sin PHI y GET sin escrituras.** Página server en `app/(booking)/pagar/[token]`: `force-dynamic`,
`no-store`, `noindex` + `Disallow: /pagar/` en robots, `referrer: same-origin` (el token viaja en la URL). Nunca muestra
nombre ni datos del paciente; el **GET no escribe** (los antivirus de mail abren links): el vencimiento por reloj se
calcula y pasarlo a EXPIRED es del cron. Token validado `^[A-Za-z0-9_-]{22}$` antes de tocar la base; rate limit 60/min
por IP que responde igual que un token inexistente; consultorio suspendido → «no disponible». El mail del link
(`payment_link`) no lleva el concepto ni datos clínicos; el concepto (3..120) avisa «No pongas datos clínicos en el
concepto: lo ven el paciente y Mercado Pago.».

**Permisos.** Política de cobro y «Cobros online»: `tenant.sensitive` (la Secretaría y Facturación no la ven, ni con
`?tab=`). Links: `billing.collect`, o `collectOwn` para lo propio, más **delegación** del dueño de la cuenta salvo que el
actor sea su dueño (también para el Titular). Lecturas de cobros con el mismo criterio; matriz en `authz-matrix`.


## 25. TV, WhatsApp y suscripción con Mercado Pago (T6/T7, 22/23-oct-2026; local, sin push)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Diseño en [ARCHITECTURE.md ADR-027/028/029](ARCHITECTURE.md); «preservar» en AUDIT §5.69-81 (+ §5.4 enmendado);
hallazgos en [AUDIT «Ronda T6/T7»](AUDIT.md). Todo se probó contra simuladores: nada contra Meta, Mercado Pago ni prod.

**Dispositivo de TV, una superficie sin Actor.** `/tv` corre en una tele sin usuario logueado. Lo que la ata a un
consultorio es la cookie `kine_tv` (`path=/tv`, Strict, httpOnly, 180 días; `lib/reception-displays-types.ts:34-39`),
emitida al canjear un código de un uso que generó el staff (HMAC con clave derivada `kinesoft:tv-pair:v1`,
`lib/display-pairing-internal.ts:44,64`; 10 + 30 intentos por IP, `lib/display-device.ts:70-73`; un solo mensaje ante
cualquier fallo). Cada request valida cookie → hash del secreto en tiempo constante → no revocada → acceso del
consultorio abierto → módulo `salaEspera` (`lib/display-device-internal.ts:88-133`). Las lecturas y escrituras del
dispositivo van por `prismaService` (BYPASSRLS) con `id` + `tenantId` **a mano** en cada `where`: como en el resto de
las superficies sin Actor (turnero, webhook), es la única barrera. El feed no lleva PHI (solo nombre corto u hora,
sala, profesional, `key` hasheada) y sale por un schema strict. Rate limit del feed 30/min por pantalla y 240/min por
IP; token realtime con los mismos claims y topic que el staff (M5 sin cambios), 30 cada 10 min por pantalla.
Desvincular desde `/sala` corta en el próximo request. CSP **enforced** solo en `/tv` (`next.config.mjs:182-216`):
`frame-src` nocookie, sin imágenes de Storage, `frame-ancestors 'none'`; `noindex` y fuera de robots.

**WhatsApp: canal service y credenciales selladas** (desde WA2, con cuentas por profesional: [§38](#whatsapp-v2)). `WhatsAppAccount`, `WhatsAppTemplate`, `WhatsAppMessage` y
`WhatsAppInbound` son TENANT_READONLY (el consultorio lee, escribe solo el canal service con `tenantId` a mano) y
`WhatsAppCredential` es **SERVICE_ONLY**: ENABLE + FORCE sin policy (M15 `migration.sql:163`), invisible para
`kinesoft_app` con cualquier GUC. Token y PIN van sellados con el secret box (AES-256-GCM, AAD
`waCredentialAad(accountId, campo)`, propósito `wa-credential`, `lib/secret-box.ts:302`; `lib/whatsapp/account-internal.ts:136-137`);
un sobre movido de fila o campo no abre. Desconectar borra la credencial. `scripts/secret-box-rotate.ts --store=wa|mp|all`
rota las dos (la corre Martin). Conectar, retomar y desconectar: solo el Titular con step-up
(`lib/whatsapp-actions.ts:7,112`); los switches y la prueba, `tenant.sensitive`. El alta embebida valida la cookie
`kine_wa_signup` (usuario + sesión + tenant + nonce, 10 min, `path=/configuracion`), `app_id` propio y el WABA en los
`target_ids` de los dos scopes (`:214`). El teléfono se guarda como HMAC (`kinesoft:wa-phone:v1`) + máscara y la cola
no guarda cuerpos; Plataforma → WhatsApp no muestra teléfonos. La CSP de Facebook (SDK y Embedded Signup) va solo en
`/configuracion` (`next.config.mjs:219-229`).

**Webhook de WhatsApp.** `app/api/webhooks/whatsapp/route.ts`: con `off`, 404; tope de **1 MB** (413); firma
`X-Hub-Signature-256` = HMAC-SHA256 del **App Secret** sobre los **bytes crudos** (`:58-68`;
`lib/whatsapp/crypto.ts:23-33`, tiempo constante); inválida o secreto vacío → 401. El ruteo es por
`metadata.phone_number_id` (un número vivo pertenece a una sola cuenta de toda la plataforma: `phone_live_key` de M15). Error de base
procesando `messages` → 500 para que Meta reintente; el claim del `wamid` va en la misma tx que el efecto, así que el
reintento no duplica. El texto libre del paciente nunca se guarda.

**Suscripción con MP: tx service y rama propia del webhook.** La subida de plan con proporcional corre en **una** tx de
`prismaService` (`lib/saas-billing.ts:329`) porque `SaasAdjustment` es TENANT_READONLY; antes de entrar, la action ya
pasó `requireAccountBilling` + `withAccountWritable` (+ step-up en lo que toca plata, `lib/saas-billing-mp.ts:9-15`).
`SaasAdjustment` es solo-inserción por trigger (BYPASSRLS no lo saltea). El webhook SaaS (`?scope=saas` o topic de
suscripción) firma **siempre** con `MP_WEBHOOK_SECRET` leído en vivo (sin secreto → 503, inválida → 401 sin llamar a
MP; `lib/saas-mp-webhook-route.ts:89-103`), valida `data.id` con la regex del topic y re-pide el recurso con el token de
la plataforma; el consumidor exige collector = la plataforma, ARS y un tenant existente. Los logs llevan el `name` del
error, nunca el mensaje (`lib/saas-mp-sync-internal.ts:28`). Re-anclar (`scripts/saas-reanchor.ts`) es dry-run en READ
ONLY por defecto, exige BYPASSRLS y `KINESOFT_CONFIRM_PROD` contra prod; lo corre Martin.

**Simuladores bloqueados en Vercel.** `WHATSAPP_MODE=fake` y `MP_CONNECT_MODE=fake` frenan el boot con `VERCEL_ENV` o
`VERCEL` (cualquier scope) y los getters caen a `off` (`fakeGraphAllowed` / `fakeMpAllowed`, `lib/env.ts:742,785`);
`/api/whatsapp/fake/*` y `/api/mp/fake/*` dan 404 fuera de fake (`app/api/whatsapp/fake/[...path]/route.ts:14`). Se
guarda por Vercel y no por `NODE_ENV` porque el E2E corre `next start`. `WHATSAPP_MODE=live` en Preview se lee como `off`
(`lib/env.ts:733`): Preview nunca manda en vivo (WA-D26). En Production, `sandbox`/`live` sin App Secret, Verify Token o
`SECRET_BOX_KEYS` frena el boot.

**`npm run dev` seguro.** `scripts/dev-safe.mjs` lee solo cuatro claves de los `.env*` (`NEXT_PUBLIC_SUPABASE_URL`,
`PROD_SUPABASE_REF`, `DATABASE_URL`, `DIRECT_URL` y, desde PV, `DATABASE_URL_SERVICE`; `:41`), no imprime valores y no arranca si el Supabase efectivo
no es local o coincide con `PROD_SUPABASE_REF` (salvo `ALLOW_DEV_REMOTE_SUPABASE=1`) ni si la base no es localhost
(salvo `ALLOW_DEV_REMOTE_DB=1`, `:25-28`). Desde PV (HD-17) también lee y frena `DATABASE_URL_SERVICE` remota
(`prismaService` la toma antes que `DIRECT_URL`; `:31-41`). El comando diario es `npm run dev:local`: dotenv-cli trae solo la DB de `.env.local`,
el script verifica que sea localhost y pisa con literales de prueba todo lo que tiene efecto externo, con los dos
simuladores prendidos (`scripts/dev-mp-fake.mjs:8-12`).

## 26. Antes de vender (PV, 27-oct-2026; local, sin push)

> En prod desde el reset del 29/30-oct (historico/RESET-PROD).

Diseño en [ARCHITECTURE.md ADR-030 / ADR-031 y «Legales y renombre»](ARCHITECTURE.md); hallazgos en
[AUDIT «Ronda PV»](AUDIT.md#ronda-pv). El relevamiento (§27.0 del plan) no encontró críticos ni altos en el código.

**Superficie RPC.** Todo export de un archivo `"use server"` es un endpoint POST que cualquiera con sesión puede llamar.
`tests/unit/server-surface-guard.test.ts` exige que cada export tenga un llamador o figure en `ALLOWLIST` con un motivo
de ≥ 20 caracteres (25 al cierre de PV; una entrada que ganó llamador o cuyo export ya no existe falla), y que todo
`*-internal.ts` lleve `import "server-only"`. HD-1: `listBookingsInRange` valida con zod (≤ 62 días; antes se podía pedir
la agenda entera), y se borraron `getDayCounts` e `isReminderDismissed`. HD-3: zod y topes en EVA, diagnóstico,
ejercicios (sin upsert masivo de `Tag` global ni slugs reservados), sesiones, búsqueda, archivos y media; `ensureTag`
con label ≤ 40 y rate limit (ZA B3).

**Tickets (ADR-030).** `submitSessionTicket` (`lib/tickets.ts:142`) toma identidad y consultorio **siempre** de la
sesión (`getAccessSnapshot` + `sessionBlockOf`), nunca del form; escribe por `prismaService` porque el usuario bloqueado
no tiene Actor. Topes 5/h (limitador) y 5/24 h en la base bajo `pg_advisory_xact_lock` por usuario (`:81`). El form
público (`lib/leads.ts:72`) no acepta orígenes de sesión (ACCOUNT_DISABLED, ONBOARDING) y el lead sin usuario se ve en
la bandeja como «Identidad: Sin verificar (formulario web)» (ZA B1: ingeniería social del tipo «reactivame»). Todo
export de `lib/platform-inbox.ts` arranca con `requirePlatformAdmin`. **`SupportTicketNote` es SERVICE_ONLY** (M19:
ENABLE + FORCE, cero policies): invisible para `kinesoft_app` con cualquier GUC. Tomar y anotar auditan solo en el
registro global de Plataforma (`auditPlatformGlobalInTx`, `:635,679`) y sin el texto: antes el `{noteId, length}` salía
en el export del Titular (ZA B2).

**Legales.** La aceptación es una fila `legal.accepted` en `UserSecurityEvent` (`{version, via}`), escrita solo por
`recordUserSecurityEventInTx` vía `recordLegalAcceptanceInTx` (`lib/legal-acceptance-internal.ts:27`), en la misma tx
que el alta, el onboarding o la invitación (el server rechaza sin la casilla: `LEGAL_ACCEPT_ERROR`). El alta asistida
pasa por `/aceptar-terminos` (`lib/legal-accept-action.ts:32`, `next` por `safeNext`). Hueco conocido: el reenvío del
link y «Olvidé mi contraseña» no pasan por esa pantalla (AUDIT `pv za-M1 reenvio-sin-aceptar`).

**Cierre por inactividad (ADR-031).** Solo con «Mantenerme conectado» destildado. `kine_idle` lleva un tag derivado del
`session_id` (no el id crudo, porque la cookie la lee JS; `lib/idle-logout-internal.ts:13-19`), así que una cookie de
otra sesión no cierra la actual, y los minutos se acotan 5..480 al leerla. El server, con la cookie de esa sesión vencida
(+ 60 s de gracia), redirige antes de cualquier loader en `(app)`, `/cuenta` y `/plataforma`, y los exports
`/api/{pacientes,agenda}/export` responden **401** antes de leer datos. Las server actions no la chequean. **Límite:** la
cookie no es httpOnly; protege contra el uso casual de una PC compartida, no contra quien edita cookies. HD-2: con
GoTrue caído el sign-out expira a mano las `sb-*` (`app/api/auth/sign-out/route.ts:38-53`).

**Webhook de MP y logs.** Tope de body de 64 KiB → 413 (HD-4, §4 arriba). HD-5: `scrubTokenPaths`
(`lib/client-error-report.ts:68`) limpia `/invite/<t>`, `/pagar/<t>` y `?t=` / `token=` / `token_hash=` / `code=` en
`PERF_TIMING` (`lib/server-timing.ts`) y en los beacons de errores del cliente. HD-12: los avisos a titulares y admins
excluyen a deshabilitados y no aceptados, y `alsoPractitionerId` ya no se busca sin `tenantId` (era cross-tenant bajo
BYPASSRLS). HD-6: sin `RESEND_API_KEY`/`EMAIL_FROM` el build de Production falla (`lib/env.ts:69`).

**Renombre sin tocar secretos.** Las claves `kinesoft:*` de HMAC, locks y secret-box, las cookies `kine_*`/`ks_*` y los
roles `kinesoft_*` no cambian (`[BR-9]`, `tests/unit/br-brand.test.tsx:213`): renombrarlas rompería secretos sellados,
códigos de vínculo y sesiones.

## 27. Feedback del cliente (CF, 30-oct-2026; commiteada en `476bdf5`, sin push)

> En prod desde el 02-nov (push de `c288e5d`, con M20).

Diseño en [ARCHITECTURE ADR-032 y «Realtime»](ARCHITECTURE.md); hallazgos en [AUDIT «Ronda CF»](AUDIT.md#ronda-cf).
- **Superficies clínicas por capability.** Planes, Diagnóstico, Seguimiento, Ejercicios y Terapia manual piden
  `clinical.read` en el menú (`lib/nav.ts:87-123`), en ⌘K (`shortcutsFor`) y en el **server**: cada `layout.tsx`
  redirige a `/dashboard` sin ella (`app/(app)/diagnostico/layout.tsx:22`) y su `page.tsx` corta temprano
  (`clinicalSurfaceAllowed`, `app/(app)/planes/page.tsx:24`; patrón VX-Z B1, porque layout y página renderizan en
  paralelo). Lo ven solo quienes
  atienden; la Secretaría, Facturación, un Titular/Admin que no atiende y el soporte de Plataforma rebotan. Las actions
  de esas áreas ya tenían su propia barrera; esto saca la UI.
- **Setters de M20.** `setTenantAgendaRules` (`requireTenantAdmin`) y `setPractitionerAgendaRules` (`schedule.configure`
  + profesional del tenant), ambos con `withSupportWritable`, zod + parsers legibles (no el 500 del CHECK), `FOR UPDATE`
  y audit en la tx (`tenant.agenda_rules` / `practitioner.agenda_rules` con `{from,to}`).
- **Turnero.** La regla de otro servicio es bloqueo duro y no revela qué hay: el horario simplemente no se ofrece (el
  turnero no conoce al paciente al listar, así que la excepción «mismo paciente» es solo del staff).
- **Mails.** El motivo técnico del rechazo de la invitación al portal solo lo ven Titular y Admin; el link que se muestra
  es el del portal, nunca un magic link.

## 28. Caja, reparto y avisos al profesional (CF2, 02-nov-2026; en develop, sin push)

> En prod desde el 02-nov (push de `c288e5d`, con M21).

Diseño en [ARCHITECTURE ADR-033 y ADR-034](ARCHITECTURE.md); hallazgos en [AUDIT «Ronda CF2»](AUDIT.md#ronda-cf2).
- **Caja por scope** (`cajaScopeFor`, `lib/caja-logic.ts:50`): `tenant` (`billing.manage`), `desk` (Secretaria: hoy,
  sin OS: la rama de OS ni se evalúa), `own` (su fila y lo que recibe; la SQL trae de quien le destina solo los grupos
  que lo tienen de receptor y `projectCajaForScope` corta el resto: el bruto ajeno no sale del server), `none` (resto y
  soporte). `"tenantId" = $t` a mano en cada rama de la `UNION ALL` y en la regla.
- **Reparto.** Escribe quien tenga `tenant.sensitive`; soporte no lee ni escribe. Ids de profesionales validados contra
  el tenant y receptor reservable; FKs compuestas `(id, tenantId)`; trigger de solo cierre; advisory lock por tenant;
  audit en la tx. Las reglas se cierran solas al suspender, quitar, pasar a no clínico o deshabilitar.
- **Contacto del profesional en el turnero.** Lo carga y lo prende solo el propio profesional (del actor, nunca del
  input), con consentimiento versionado (Ley 25.326); el titular solo puede apagarlo. Sale por action, no en el HTML,
  con rate limit `pub:leadcontact:<ip>` (excedido: se omite en silencio) y nunca se loguea el número.
- **Web Push.** `PushSubscription` SERVICE_ONLY sin `tenantId`; endpoint con allowlist de hosts de push services
  (`isKnownPushServiceHost`, `lib/web-push-types.ts:62`: sin credenciales, sin puerto, solo FCM/Mozilla/Apple/WNS) para
  que nadie use la lambda de proxy contra hosts internos (SSRF ciego). VAPID solo en el server. Payload sin nombre del
  paciente ni datos clínicos; URL del click solo del mismo origen (`public/sw.js`). Cookie httpOnly `ks_push_sub`
  (declarada en `/privacidad`); el sign-out borra solo el dispositivo de esa cookie y de ese usuario.
- **Mail al profesional.** «Juan P.», día, hora, duración y sede; sin servicio ni datos clínicos. El log
  `booking.pro_notify` lleva solo ids y outcomes.

## 29. Mobile completo (MB2, 10/11-nov-2026; en develop, sin push)

> En prod desde el 16-nov (push único M25…M33b).

Diseño en [ARCHITECTURE ADR-042, ADR-045 y C-CAL](ARCHITECTURE.md); hallazgos en [AUDIT «Ronda MB2+PP»](AUDIT.md#ronda-mb2-pp).
MB2 no tiene migración ni actions nuevas: la única pieza de server es una route de lectura.

- **`GET /agenda/turno/<id>/calendario`** (`app/(app)/agenda/turno/[id]/calendario/route.ts`, el `.ics` de un turno para
  «Agregar a mi calendario»). Como el GET no pasa por el layout `(app)`, repite sus barreras, en este orden:
  1. cierre por inactividad vencido → 401;
  2. sin sesión (`tryGetActor`) → 401;
  3. soporte → 404, porque soporte mira en pantalla y no baja datos del consultorio; 404 y no 403 para no confirmar que
     el turno existe;
  4. id con forma de id y rate limit por usuario (`ics:booking:<userId>`, 30 por minuto) → 429 con `Retry-After`;
  5. el turno sale con `where: { id, tenantId }` **a mano** dentro de `runWithRls` (en prod la conexión tiene BYPASSRLS),
     sin la reserva pública vencida (`notLapsedPublicHoldWhere`, como la agenda);
  6. permiso de **ver** el turno con el mismo criterio que la agenda: `agenda.viewAll`, o que el turno sea del
     profesional del actor. Hoy todos los roles tienen `agenda.viewAll`; la otra rama falla cerrado para un rol futuro.

  Turno de otro consultorio, inexistente, vencido o sin permiso dan **el mismo 404**. Respuesta `text/calendar`,
  adjunto y `Cache-Control: private, no-store`.
- **Sin PHI de más en el `.ics`.**
  - Título: «<nombre corto> · <servicio>», el mismo `shortPatientName` que ya ve en la agenda cualquiera que ve el turno.
  - Descripción: «<servicio> con <profesional>» + link a la agenda de ese día.
  - **Nunca** el título, la descripción ni las notas del turno, que pueden ser clínicas.
  - El link sale de `NEXT_PUBLIC_APP_URL` y no del `Host` del request (ZA-B3), así un host de preview o de proxy no
    queda guardado en el calendario de la persona.

  Lo fija `tests/integration/mb2-calendar-route.test.ts` (`[MB2-BOOK5..11]`, `[MB2-ZF2-1/2]`): 401 sin sesión, 404 de
  otro consultorio, invitado «Pérez, Juan» → «Juan P.», reserva vencida → 404 y sin datos clínicos.
- **Cookie `ks_ui`.** Preferencias de pantalla por dispositivo, sin datos personales. No es httpOnly porque la escribe
  el cliente, y el server la lee solo para pintar. `parseUiCookie` acepta solo valores del enum (un `Map`:
  `__proto__`/`constructor` no matchean) y descarta lo que pase de 200 caracteres. El `bootScript` inline mete los
  valores con `scriptJson`, que escapa `<`, `>`, `&` y U+2028/2029, como segunda barrera aunque ya sean enums.
  Declarada en `/privacidad` sin subir `LEGAL_VERSION`: decide Martin, fila 8 de AUDIT «Ronda MB2+PP».
- **Guía de instalación.** Se abre sola solo en el host canónico (`NEXT_PUBLIC_APP_URL`). Es superficie que reusa el
  portal: sin framer ni providers, guard `tests/unit/mb2-install-guide-public.test.ts`.

## 30. Portal del paciente (PP, 11/12-nov-2026; en develop, sin push) y F2

> En prod desde el 16-nov (push único M25…M33b).

Diseño en [ARCHITECTURE ADR-043, ADR-044 y ADR-045](ARCHITECTURE.md) (parte de PP); hallazgos y estado de C-PP1..6 en
[AUDIT «PP ✅»](AUDIT.md#pp-cierre). Tablas nuevas de M27: `PatientUserProfile`, `PatientUserAddress` y
`PortalOtpChallenge` son **SERVICE_ONLY** (ENABLE + FORCE, cero policies, en `scripts/guard-tenant-isolation.mjs`);
`PatientExerciseShare`, `PortalLinkRequest` y `OnlineChargeAllocation` (M28) tienen policy de tenant. Nada se borra en
duro (guard `BEFORE DELETE`, D-PP-20).

- **C-PP1: el email nunca autoriza.** Autorizan `requirePortalPatient(slug)` o la cookie de gestión de **un** turno.
  `portalAccountDenial` (staff, superadmin o deshabilitado) vale para autorizar, vincular, reclamar y emitir códigos o
  links mágicos: un código o un link para esas cuentas abriría una sesión salteando la contraseña y la 2FA. Respuesta
  idéntica y challenge con `issued = false`.
- **C-PP2 / ZA-1: los 5 intentos del código son de la APP.** `verifyPortalCodeCore` cuenta intentos en
  `PortalOtpChallenge` antes de llamar a GoTrue, pero la anon key es pública: `POST <supabase>/auth/v1/verify { type:
  "email", email, token }` canjea el código **directo**, sin pasar por la app. Contra eso la defensa real es **el largo
  del código** (6 dígitos que viven 1 h ≈ 1/3 por hora con 1000 IPs; 8 ≈ 0,4 %) y **el rate limit de «token
  verifications» de GoTrue** por IP. Por eso la app acepta 6 a 8 y Martin pone «Email OTP Length» = 8 y baja ese rate
  limit antes de `PORTAL_AUTH_MODE=otp` ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)). «Email OTP Expiration» no se
  baja: la comparten las invitaciones y los links del staff. El asunto del mail no lleva el código y los logs no llevan
  email, código ni `next`. Respuesta única y piso de ~0,9 s para no ser oráculo de «es paciente» (no cubre un GoTrue o
  Resend más lento que el piso).
- **ZA-6 (nota para el staff, Bloque C).** El `type: "recovery"` o `"magiclink"` de GoTrue también se canjea directo con
  la anon key. Al staff lo frena la 2FA; una cuenta del staff sin 2FA queda expuesta a la misma fuerza bruta mientras
  su link de recovery esté vivo. En C: toda sesión del staff exige la 2FA o la contraseña, no solo la sesión de GoTrue;
  si el OTP queda en 8, el mismo largo para todos. `diagnose-auth` S18 verifica que el código de un link de recovery no
  entra por el canje del portal.
- **C-PP3: reclamo.** Solo con prueba (cookie `ks_claim` del turnero que creó la ficha, o token del mail canjeado en
  `/portal/reclamar`), ficha creada online, sin vínculo, sin HC, documentos ni planes, y **el mismo email** (o la ficha
  sin email → pedido al consultorio). Con la cookie y otro email: rechazo sin pedido ni campana. La cookie no habilita
  pedir códigos para un email ajeno (ZA-2). Un DNI que matchea nunca da acceso. El pedido de vínculo llega con campana
  neutra y «Vincular» pide confirmar si los emails no coinciden.
- **C-PP4: link de gestión, canje por middleware.** `middleware.ts` reescribe `GET /booking/<id>/gestionar?t=` a la route
  del canje, que valida la firma **sin tocar la base**, deja `ks_bm` (HttpOnly, Secure en prod, Lax,
  `Path=/booking/<id>`, ≤ 1 h) y responde **303 sin `t`** desde ese mismo GET. Nunca escribe en un GET. Token atado a
  `scheduledFor`: reprogramar mata el link viejo. Token malo: el mismo 303 sin cookie. El `.ics` desde el mail usa un
  token de solo lectura con dominio propio (un calendario suscripto no guarda el de gestión).
- **`Referrer-Policy: no-referrer` en la config, no en la route.** Next aplica los headers de `next.config.mjs` y después
  **agrega** los de la route: una route que mandaba el suyo salía con dos valores. La gestión (`gestionar`, `canje`,
  `reprogramar`, `ics`; `bookingManageReferrerPaths`) y las routes con token en la URL de entrada (`/portal/reclamar`,
  `/auth/confirm`, callback de OAuth de MP; fila 150, PP-ZF4) lo reciben de una entrada de la config posterior a la
  global; las routes ya no lo mandan. Los tests afirman el valor exacto.
- **C-PP5: matriz.** `tests/integration/portal-authz-matrix.test.ts` `[PP-MTX0..12]`, 3 roles: cada ⛔ compara una foto de
  todo lo escribible de los consultorios y cuentas del test (`[PP-MTX0]` prueba que la foto ve escrituras). Ningún
  agujero. **Dos comportamientos de diseño (W5-MTX-3), no son hallazgos:**
  1. `/portal/perfil/domicilios/<id>` con una cuenta STAFF pinta «esta cuenta no puede usar el portal» (render 200 sin
     la cuenta) en lugar de un 404;
  2. `savePortalPushSubscription` reasigna a la cuenta de la sesión un endpoint que era de otra, con el mismo criterio
     que el staff: el endpoint es una URL-capacidad que solo tiene ese navegador.

  Además (W5-MTX-2): un invitado con la cookie **vieja** de su propio turno recibe `stale` al cancelar o avisar y
  `notAllowed` al reprogramar; no escribe ni es oráculo.
- **C-PP6: PHI.** Logs con ids, slug y `reason`. Push: consultorio + fecha y hora. Mails al paciente sin servicio (fila
  32; un servicio puede ser clínico). `concept` del cobro: «Seña del turno del lun 10/11 10:30» / «Saldo del plan».
  DTOs por allow-list (`PORTAL_BOOKING_DETAIL_KEYS`; el invitado recibe `copagoCents` en `null`), páginas
  `force-dynamic`, sin `unstable_cache` con PHI. `portal-documents-guard` tiene una frontera acotada en el consumidor de
  MP (`consume.ts`): su subárbol puede nombrar el modelo de notas solo en un `EXISTS (SELECT 1 …)`, nunca leerlo ni
  escribirlo por Prisma (filas 104/118, decide Martin).
- **Plata.** El monto lo calcula siempre el server bajo `Booking FOR UPDATE`; el form no lleva montos. Orden de locks
  Booking → OnlineCharge (el del webhook); el webhook del plan toma paciente → turnos → cobros. La key de reintegro es
  `kinesoft-refund-<chargeId>` desde el staff, el portal y el cron: nunca dos reintegros. Los forms POST del portal
  chequean `Origin` (CSRF de otro origen ⛔ en la matriz).
- **Cron horario** (`/api/cron/hourly`, GitHub Actions): reusa `runCronRoute`, `CRON_SECRET` comparado en tiempo
  constante; el workflow lo manda por stdin. Idempotente por la marca de cada turno.
- **Cookies nuevas** `ks_bm` y `ks_claim`, declaradas en `/privacidad` sin subir `LEGAL_VERSION` (decide Martin, AUDIT
  [«Pendientes de decisión de Martin (PP)»](AUDIT.md#pp-decisiones), fila 48).
- **F2 (`setBookingCopagoPayer`).** `getActor` → zod → `Booking FOR UPDATE` con `tenantId` a mano (un id de otro
  consultorio da `notFound` sin bloquear nada) → CAS por `updatedAt` → gate de cobrar con la membresía leída en la tx.
  Idempotencia por el audit, buscado después del lock. La sugerencia de monto pasa por el mismo gate y no lleva PHI.
  Bordes anotados: el replay va antes del gate (F2R-7, inexplotable sin la UUID) y el sentido «al paciente» no mira la
  cobertura (F2R-2, acotado al gate de cobrar y con audit).

## 31. Archivados: en la app nada se borra en duro (BC4, 14-nov-2026; en `dev-bloque-c`, sin push)

> En prod desde el 16-nov (push único M25…M33b).

Diseño en [ARCHITECTURE ADR-050](ARCHITECTURE.md); hallazgos y decisiones en [AUDIT «Ronda BC4»](AUDIT.md#ronda-bc4).
**Cambia el modelo de borrado y de retención:** desde BC4 ninguna acción de usuario borra en duro un turno, archivo,
servicio, obra social, diagnóstico propio, plantilla, ejercicio propio, excepción, bloqueo, miembro del equipo ni la cuenta
del paciente. Se **archivan** (`archivedAt` / `archivedByUserId`) y se restauran.

- **Guard estático C-ARC6** (`tests/unit/arc-no-hard-delete.test.ts`): cero `.delete` / `.deleteMany` sobre los modelos
  archivables en `lib/`, `app/` y `components/` (también anidados), allowlist exacta con motivo y cantidad, `DELETE FROM`
  crudo solo para `PortalOtpChallenge`, `storageRemove` del bucket `patient-files` solo en el rollback del alta y en
  `discardObject`. En BC4 no hubo trigger de DELETE en la base (D-ARC-20); el de `PatientFile` llegó con **M36** (CF6a,
  §33). Un rollback de código a antes de BC4 vuelve a borrar en duro (salvo `PatientFile`, una vez aplicada M36).
- **Archivado = apagado (C-ARC4).** Las 7 CHECK de M34 garantizan turno ⇒ CANCELLED, obra social ⇒ inactiva, miembro y
  cuenta ⇒ deshabilitados: un archivado no da acceso ni aparece en la agenda, el turnero ni el portal. Toda escritura
  sobre un archivado se rechaza (también la 4B, ZA-2). Un archivo archivado **no se firma ni se descarga**
  (`getDownloadUrl` exige `archivedAt: null`); sus grants quedan vivos pero invisibles.
- **Permisos (C-ARC2).** Ver y restaurar = el gate de archivar, re-chequeado en la tx. El Titular **no** ve archivos
  ajenos ni en Archivados (C-HCR2). Restaurar un miembro vuelve a pasar por el cupo y por «usuario no deshabilitado en
  Plataforma», sin «Co-titular» ni delegaciones (no hay escalada por restaurar). Soporte: solo lectura en Archivados
  (`restoreArchived` no es support-writable) y, desde CZ, tampoco archiva miembros (§32).
- **Cuenta del paciente (C-ARC8).** Canal service con el userId **de la sesión**. Rechaza staff y superadmin. Archiva y
  deshabilita en una tx con lock por usuario, desvincula las fichas con rastro y borra los push; después del commit banea
  y **revoca todas las sesiones** por la API admin (`authAdmin().signOut(jwt, "global")`, sin tocar cookies). Si el ban
  falla, `disabledAt` corta el acceso en cada request y el OTP no emite. Restaurar es solo de Plataforma
  (`requirePlatformAdmin("user.disable")`, step-up con 2FA). Las fichas clínicas quedan en cada consultorio (Ley 26.529).
- **Retención: nunca se purga lo archivado** (D-ARC-13). Siguen solo las purgas que ya existían (OTP a los 2 días, PHI del
  import, `pending/` de storage, credenciales de MP vencidas, push 404/410). Los objetos de archivos archivados se quedan
  en el bucket. Regla del 15-nov: **se borra solo a pedido expreso del paciente; si no, se guarda siempre**. La función de
  supresión a pedido está desde CF6c (§35, ADR-054): un único módulo que borra, con su bloque propio en C-ARC6.
- **PHI (C-ARC7).** Audits `<entidad>.archive` / `.restore` con ids, enums y conteos (`ArchiveAuditPayload` `.strict()`:
  una clave con texto libre revierte la escritura). El `patientFile.delete` con el nombre del archivo se fue; desde CZ el de
  **descarga** tampoco: va con `{ patientId }` (ARC-FILE-H2, §32). `patient.portal.unlink` / `.relink` llevan el
  `userId` (es un id). La lista de Archivos muestra nombre de archivo y paciente al autor o custodio aunque haya perdido
  `full` (ZA-6, se mantiene por decisión del 15-nov); restaurar y bajar sí lo exigen.
- **Únicos parciales (M35).** DNI crudo, nombre de la obra social y las 2 claves de excepción cuentan solo vivos. Restaurar
  con un vivo repetido da copy (nunca 500) y la base sigue siendo la barrera (prod conecta con BYPASSRLS).

## 32. Cierre del Bloque C (CZ, 15-nov-2026; en `dev-bloque-c`, sin push)

> En prod desde el 16-nov (push único M25…M33b).

Decisiones de Martin del 15-nov; hallazgos en [AUDIT «Ronda CZ»](AUDIT.md#ronda-cz).

- **Export completo con step-up (decisión 4, ZA-8 de BC2).** `GET /api/consultorio/export` corre, en este orden: la 2FA
  pendiente (401) → `requireStepUp({ userId })` → rate limit → `tryGetActor` → lecturas. Sin 2FA prendida, 403 con
  «configurala»; sin un código fresco de **esta** sesión (cookie de step-up de 10 min, atada al `session_id` del token y
  al usuario), 403. Los dos con `no-store`, sin datos ni audit de inicio, y sin gastar el cupo de 3 por hora. Soporte sigue
  en 403 aunque el superadmin tenga su código. Pegar la URL directo no sirve: la barrera es la ruta, no el botón
  (`[CZ-EXP1..9]`, `[CZ-ZA3]`).
  - **El botón** (`components/configuracion/panels/export-download.tsx`) llama a `confirmTenantExportStepUp`
    (`lib/tenant-export-stepup.ts`, solo `requireStepUp`, sin `getActor` para que ande en `/suspendido`) con
    `useStepUpAction` y recién después navega a la ruta. Texto: «Te pedimos el código por seguridad clínica: el export
    incluye la historia clínica de todo el consultorio.» En `/suspendido` el código se pide en línea (C-F7 no deja
    `Modal` en superficies públicas).
  - **Patrón de import perezoso (INT-W1-H1):** el cliente importa la action **estática** y la action carga
    `lib/session` / `two-factor-step-up` con `import()` adentro. Al revés (el cliente con `import()` de la action), Next
    14.2 no la registra en `server-reference-manifest.json` y en prod da «Failed to find Server Action». Lo vigila
    `check:actions` después del build (`[CZ-EXP-U6]`); molde `lib/realtime-token-action.ts`.
  - Un Titular sin 2FA no puede exportar (tampoco suspendido) hasta activarla en `/cuenta/seguridad`, que sí es
    alcanzable con el consultorio suspendido. Va en el mensaje a TMP.
  - Con `SUPERADMIN_2FA_BYPASS` vigente (HF-3, §20.1), un superadmin que además sea Titular exporta sin código (queda el
    `warn` `2fa.stepup_bypassed`): es la regla de todo step-up mientras dure el bypass, no algo del export (ZA-4).
- **Soporte en solo lectura para archivar miembros (decisión 11).** `#archiveMember` salió de
  `SUPPORT_WRITABLE_ACTIONS` y de `withSupportWritable` (`lib/invitations.ts`): soporte recibe el copy de solo lectura,
  sin escribir ni auditar (`[CZ-SEC1]`, `[CZ-SEC5]`). La allowlist de configuración de BO2 (obras sociales, servicios,
  sedes y salas, horarios, datos, invitaciones, rol, suspender, reset de contraseña) **sigue**: es la ayuda a pedido del
  Titular, con audit y sin HC ni plata. Si Martin quiere «solo lectura en todo» literal, se vacía en CF6 (CZ-SEC-H1).
- **PHI.** El audit de descarga de un archivo va con `{ patientId }` (`[CZ-SEC2]`; los eventos viejos no se reescriben).
  La Actividad muestra `clinicalRecord.print/download` solo a quien lo hizo (`[CZ-SEC3]`). El aviso de HC ajena
  (`hasHiddenHistory`) es un booleano: no dice quién ni qué (`[CZ-HC1..3]`). Borradas `setPatientShares` /
  `getPatientShareList` / `listPatientShares` (INT-W3-H2): ya no hay forma de reemplazar la lista de compartidos entera.
- **M33b en la base (§H-1 y §H-2 de BC3).** `Booking_reject_import_undone` rechaza un turno (alta o cambio de paciente)
  para un «Import deshecho» desde cualquier camino (staff, Planes, turnero, portal), también con BYPASSRLS. El turnero
  muestra el genérico, sin oráculo de DNI (CZ-MIG-H1). `PatientFile` y `PatientClinicalSummary` ya no aceptan reescribir
  el autor clínico (solo NULL → valor): la custodia va por grant.
- **Plata del portal.** El cargo pendiente del Inicio y el del detalle del turno filtran a mano por `tenantId` +
  `patientId` (canal service) y exponen 4 claves, sin regla, profesional ni ids; el invitado del link de gestión ve solo
  el cargo de su turno (`[CZ-ZA1]`, `[CZ-ZA2]`).


## 33. Ejercicios por profesional, guardas de M36 y «Restaurar miembro» (CF6a, 17-nov-2026; en `develop`, sin push)

> M36 y M37 solo en el Docker local: salen con el push único de CF6 al final de CF6c.

Diseño en [ARCHITECTURE «CF6a»](ARCHITECTURE.md) (ADR-053 y enmiendas de ADR-048/049/050); hallazgos en
[AUDIT «Ronda CF6a»](AUDIT.md#ronda-cf6a).

- **Privacidad de los ejercicios propios (ADR-053).** Un «Solo yo» (`Exercise.audience = 'AUTHOR'`, M37) lo ven el autor,
  el Titular principal y el Co-titular; nadie más lo recibe por la biblioteca, el detalle, ⌘K, facetas, favoritos,
  plantillas, el catálogo del diagnóstico ni Archivados. La base no conoce al usuario (las policies de `Exercise` siguen
  por consultorio y prod conecta con BYPASSRLS): la barrera es la app, en un solo punto (`gate.visibility` /
  `assignableExerciseWhere`, default cerrado `NO_VIEWER`), custodiada por el guard estático
  `tests/unit/cf6-exercise-read-guard.test.ts` (C-EJP12). ZA lo verificó con un centinela en nombre, descripción,
  instrucciones, cues, grupo muscular, slug y `storageKey` de una foto: no llega a otro Profesional por ninguna lectura.
  - **Cache:** toda `unstable_cache` que depende del viewer lleva `gate.viewerKey` en la clave y la tag
    `cacheTags.exercises(tenantId)` (ZA-1 de CF6a: `diagnosis:catalog` seguía sirviendo hasta 1 h a un colega el
    ejercicio que el autor cerró; cerrado en ZF1, `[CF6-ZF1-1/2]`).
  - **Sin oráculo:** quien no ve un ejercicio recibe la misma respuesta que con un id inexistente (editar, archivar,
    restaurar, fotos y el detalle, que renderiza el mismo 404). Agregarlo a una sesión, sustituirlo o compartirlo da el copy
    genérico; solo «Volver a compartir» nombra al autor, porque quien lo hace ya ve el ejercicio por el compartido. Queda un
    oráculo débil aceptado: el sufijo `-1` del slug confirma que ese slug existe en algún lado, sin contenido ni autor
    (ZA-3).
  - **Lo ya usado se sigue viendo por relación** (sesión, compartidos, portal, `/e/<code>`): cerrar un ejercicio no lo saca
    de donde ya está (C-EJP10).
  - **Soporte de Plataforma no ve privados** (`NO_VIEWER`); el **export completo** del Titular (con step-up, §32) trae los
    «Solo yo» de todos con `audience` y `createdById` (D-CF6-A21).
  - **Autoría:** `createdById` nunca se actualiza (guard G5); el autor del alta es `actor.userId` después del gate de rol.
    Editar, archivar, restaurar y fotos son del autor; el Titular y el Co-titular solo cuando el autor ya no administra, y
    pueden **abrir** un «Solo yo» huérfano pero no cerrarlo.
  - **Rollback de código con M37 aplicada:** los «Solo yo» vuelven a verse en todo el consultorio (aceptado; RUNBOOK
    «M37 en prod»).
- **M36: borrado duro y reapertura, también en la base.** `PatientFile_no_hard_delete` rechaza un `DELETE` directo de un
  adjunto (P0001) también al owner y con BYPASSRLS; la cascada desde `Patient` pasa. `Booking_reject_import_undone_reopen`
  rechaza reabrir un turno CANCELLED / NO_SHOW de un «Import deshecho» (P0001 `import-undone`, mismo mapeo que M33b). La
  app relee antes de escribir al reactivar y rechaza un plan nuevo para cualquier paciente archivado (C-CZP1..4).
- **«Restaurar miembro» desde Plataforma (C-RM1..5).** `requirePlatformAdmin("team.manage")`, zod `.strict()`, CAS por
  `expectedArchivedAt`, `tenantId` a mano. No restaura una cuenta deshabilitada o archivada en Plataforma ni sin cupo de
  su tipo; vuelve sin delegaciones ni «Co-titular» (no hay escalada por restaurar). Audit en Plataforma y en el
  consultorio, en la misma tx, con ids (sin emails ni nombres). Un 23514 / P2002 sale como copy, no 500.
- **Historial de la multa (C-MH2).** Exige `tenant.sensitive` (o ser el profesional del alcance); sin él, los nombres de
  las versiones del consultorio salen anulados en el SQL. Sin PHI; `tenantId` a mano en los dos brazos.
- **Reportes (C-RC3).** Los cargos por profesional siguen el alcance de Reportes: el Profesional ve solo lo suyo, la
  Secretaria conteos sin montos (nunca el bloque de plata); `Practitioner` y `MpAccount` atados al tenant en el SQL.

## 34. Seña y multa del plan (CF6b, 18-nov-2026; en `develop`, sin push)

> M38 solo en el Docker local: sale con el push único de CF6 al final de CF6c, tercera.

Diseño en [ARCHITECTURE «CF6b»](ARCHITECTURE.md) (ADR-052 y enmiendas de ADR-044/048/049); hallazgos y decisiones en
[AUDIT «Ronda CF6b»](AUDIT.md#ronda-cf6b). ZA revisó el diff entero con un escenario real y carreras de dos conexiones:
sin bloqueantes ni altos, sin doble conteo de plata, `deadlocks` Δ 0.

- **Base (M38).** `PlanPolicyRule` y `PlanDeposit` con RLS ENABLE + FORCE y la policy de tenant; `kinesoft_app` /
  `kinesoft_service` con S/I/U/D por DEFAULT PRIVILEGES, sin TRUNCATE, 0 GRANT a anon / authenticated. FKs compuestas por
  consultorio (y por paciente en la seña y en la asignación de la seña): una fila no puede apuntar a un plan, una regla o un
  profesional de otro consultorio aunque la app se equivoque. Guards INVOKER con `search_path` fijo:
  - `plan_policy_rule_guard`: la regla solo se cierra; DELETE / TRUNCATE → P0001 (también al owner).
  - `plan_deposit_guard`: la seña nace PENDING solo para un plan con **esa** foto con seña, con precio, sin archivar, de ese
    paciente y responsable; transiciones válidas; no sale de PAID(MANUAL) con asignaciones vivas; el reintegro conserva el
    rastro; nunca se borra.
  - `online_charge_allocation_guard` (M28 + rama de la seña): una asignación de la seña exige la seña PAID(MANUAL) del
    mismo plan y no pasa el monto de la seña ni la cuota del turno; «exactamente una fuente» por CHECK.
  - `booking_fee_guard` (M33 + rama del plan): el cargo de un turno de plan exige la foto con la multa prendida para ese
    motivo, `depositAppliedCents = 0` y PENDING; «exactamente una regla» por CHECK.
  - La base no mira `TreatmentProgram.status` (W0-REV-6): que un plan cerrado no genere cargos lo hace la app (D-INT-W2-1).
- **`tenantId` a mano y ids de entrada.** Todas las sentencias nuevas filtran por `tenantId`; `Session` se ata por `programId`
  a un plan ya atado al consultorio. `depositId` se valida con `findFirst({ id, tenantId })`; `programId` contra el
  consultorio (en el portal, además, contra el `patientId` de la ficha del paciente logueado); el `practitionerId` de la
  regla con `practitionerOfTenantInTx`. `expectedOpenId` / `expectedPlanRuleId` solo se comparan: el id que se escribe lo
  lee el server.
- **Permisos.**
  - Regla del consultorio y de cualquier profesional: `tenant.sensitive`; la propia, en «Mi agenda». Leer la regla para el
    alta: `plans.manage` o `tenant.sensitive` (la Secretaria y Facturación no).
  - Seña: cobrar y anular = `canCollectCopago` sobre el responsable actual (`collectOwn` exige acceso full al paciente);
    perdonar = Titular (`account.manage`) o el responsable del plan, sin responsable solo el Titular (W2-REV-3).
  - «Aplicar la regla vigente»: módulo `planes` + `account.manage` o el responsable; el botón sale solo con `canApplyRule`
    del server (ZB-13).
  - El cargo de un turno de plan usa los permisos del cargo de BC3 (C-AUS7). La Secretaría ve la seña y los cargos en el
    saldo del plan (ya veía su plata; PSM-PAYR-D6, decide Martin) y en Reportes solo conteos (C-RC3).
  - Soporte y solo lectura: `writableError` / `runWithRls` en solo lectura en todas las escrituras nuevas.
- **PHI.** El concepto «Seña del plan», el título de los cargos del portal, el mail del cargo de plan (la línea es un
  booleano), `/pagar`, los logs del portal (ids y motivo) y los audits `plan_policy_rule.*`, `plan_deposit.*`,
  `paymentLinkCreate` (`purpose`) y `booking_fee.*` (`planRuleId`) no llevan título del plan, servicio, profesional ni
  diagnóstico (`[CF6-PSM-DEP1]`, `[CF6-PSM-DEP10]`, `[CF6-PSM-POL4]`, `[CF6-PSM-MAIL2]`, `[CF6-PSM-PAY6]`, `[CF6-PSM-PORT1]`, `[CF6-PSM-PORT7]`; ZA lo afirmó en el cobro real). El invitado del
  link de gestión no ve el aviso del plan (le contaría que el turno es de un plan, PSM-PORT-D3).
- **Concurrencia y plata.** Orden de locks único (C-PSM12), CAS por `expectedUpdatedAt` + `idempotencyKey` en la seña,
  advisory `kinesoft:planpol:` en la regla. Un pago del plan en vuelo bloquea cobrar la seña a mano. Nada de red dentro de
  la tx (preferencias, realtime y `revalidatePath` después del commit).
- **Rollback de código con M38 aplicada:** no expone datos; con señas a mano, el código viejo deja la seña fuera de Caja y
  el export completo falla (RUNBOOK «M38 en prod»).
- **Export.** Trae `depositId` y `planRuleId`, pero no `PlanPolicyRule`, `PlanDeposit` ni `BookingFee` (backlog de
  portabilidad, P0B-H13; no es un hueco de acceso).

## 35. Supresión a pedido y legales por versión (CF6c, 18-nov-2026; en `develop`, sin push)

> M39 solo en el Docker local: sale con el push único de CF6, cuarta y última. Flags sin cambios:
> `TENANT_RECORD_ERASURE_ENABLED = false`, `LEGAL_VERSION = "2026-10-31"`, `LEGAL_NEXT.status = "draft"`.

Diseño en [ARCHITECTURE «CF6c»](ARCHITECTURE.md) (ADR-054 y la nota de legales L1-L7); hallazgos y decisiones en
[AUDIT «Ronda CF6c»](AUDIT.md#ronda-cf6c). ZA revisó el diff entero (124 archivos) con mutaciones del guard C-ARC6 y una
suite temporal de concurrencia con varias conexiones: sin bloqueantes; las medias (ZA-1, ZA-3) quedaron arregladas en ZF1.

### 35.1 Supresión

- **Qué es.** El borrado **real** de la cuenta del portal de un paciente a su pedido (Ley 25.326 art. 16) y, cuando se
  prenda el flag (push B de legales), de sus fichas sin HC ni cobros. No es «archivar» (BC4): es la única excepción a «en la
  app nada se borra en duro», y vive en **un** módulo (`lib/patient-erasure-internal.ts`) con cantidades exactas por modelo,
  un solo importador (`lib/platform-privacy.ts`) y el único `auditEvent.update*` del repo (`[ARC-G7..G10]`). Sin SQL crudo.
- **Identidad (C-SUP2).** El pedido se confirma por el control de la casilla **de la cuenta** (link de un uso, 72 h, sha256
  en la base, `timingSafeEqual`, 10 intentos, respuesta neutra idéntica para todo fallo, cupo por IP antes de leer la base,
  `no-referrer` + `noindex`) o por la sesión del portal. Nunca al `leadEmail` del ticket: quien escribe con el email de otra
  persona no logra nada (el link llega a la casilla real y sin confirmación no hay «Suprimir»). El GET no escribe (un
  previsualizador de mails no confirma). Una cuenta deshabilitada por Plataforma no confirma por sesión (INT3-ORQ-H1). Sin
  vía manual: quien perdió la casilla no se verifica en la app (D-CF6-C8).
- **Quién ejecuta (C-SUP8).** Solo un superadmin, en Plataforma: `privacy.read` (low) para ver, `privacy.manage` (medium)
  para vincular / pedir confirmación / cerrar, `privacy.erase` (high: re-verificación TOTP + step-up, 5 cada 10 min) para
  «Suprimir» y «Reintentar limpieza». `requirePlatformAdmin(<clave>)` es la **primera** sentencia de cada export (lo fija
  `[CF6-SUP-ZF1-12]` en `platform-admin-guard`). El email de la cuenta se tipea y se compara en el server antes del ban
  (`confirmEmailMatches`). El núcleo relee en la tx que el actor sea superadmin vigente y distinto de la cuenta. Ningún
  `find*` de PHI en `lib/platform-*` (las lecturas de fichas viven en `lib/patient-erasure-scope-internal.ts`).
- **Riesgos y cómo se cubren.**
  - Borrar la ficha de un tercero (homónimo, familiar con la casilla): solo fichas **vinculadas** a la cuenta, nunca por
    DNI o email; el rastro de desvinculación cuenta solo si la ficha no pasó a otra cuenta (SUP-SCOPE-H1).
  - Borrar de más en el consultorio (latente hasta prender el flag): campanas por id con link exacto o nombre como palabra
    entera, y mails por ficha y turnos (ZA-1, ZA-2). Residual: una campana **sin link** que nombra a un homónimo exacto.
  - Borrar HC: lista cerrada conservadora (C-SUP3), alcance firmado y re-chequeado bajo lock, FK RESTRICT y guards de la
    base como red, y el borrado de fichas apagado.
  - Toma de cuenta: la ejecuta una persona con 2FA reciente y el email tipeado; el resultado va a la casilla.
  - Concurrencia: lock de cuenta con la misma expresión que sus otros dueños, `FOR UPDATE` del perfil, del pedido y de las
    fichas; 23503 / 40P01 / 55P03 revierten todo. ZA corrió dos superadmins a la vez, ejecutar ∥ cerrar, canje ∥ cierre,
    ejecutar ∥ pedido del portal y supresión ∥ alta de una evolución: sin filas dobles ni huérfanas, sin deadlock.
  - Ban sin supresión: el ban va **después** del archivado y de un re-chequeo del pedido (ZA-5); un corte deja la cuenta
    archivada por Plataforma (restaurable), nunca baneada y activa.
  - Restore de un backup: revive lo suprimido. La constancia a `PLATFORM_INBOX_EMAIL` (sin PHI) es la lista para
    repetirlas ([RUNBOOK «Repetir supresiones después de un restore»](MIGRACIONES-RUNBOOK.md#repetir-supresiones)); en
    Production, sin esa variable, «Suprimir» se niega con `no_inbox` (ZA-3).
- **PHI.** Logs, audits (`platform.privacy.*`, `privacy.erasure.*`) y el `result` del pedido con ids, enums y conteos
  (`.strict()`). El paciente **nunca** es actor de un `PlatformAuditEvent` (guarda el email del actor y es append-only,
  P0C-10 c); el camino del portal escribe solo `UserSecurityEvent`. La vista previa muestra consultorio, veredicto y
  códigos, nunca nombre ni DNI; la tarjeta muestra el email de la cuenta solo en OPEN / AWAITING (en «Suprimir» se tipea
  vacío; ZA-9 lo dejó así). El mail de resultado nombra solo los consultorios que **conservan** (A6 del abogado).
- **Qué queda** (C-SUP5 + P0C-10, va al informe del abogado como A4): `UserSecurityEvent` con IP y navegador,
  `PlatformAuditEvent` y `PatientErasureRequest` con ids huérfanos, `PortalOtpChallenge` hasta 2 días, `WhatsAppInbound`
  sin vínculo, y en los consultorios que conservan la ficha el `AuditEvent` del paciente (IP, navegador) y el `EmailLog`
  (hash sin sal + email enmascarado). Fuera de la base: backups, mails enviados y el aviso de un pedido nuevo a la bandeja
  de Plataforma (nombre y email del titular, SUP-PORT-D2).

### 35.2 Legales

- **Bloqueo del bump prematuro (L5).** Subir `LEGAL_VERSION` antes de los 15 días de aviso lo frenan: la acción de aviso
  (no arranca con la vigencia a menos de 15 días), `[CF6-LEG-K1..5]` en la CI y `pre.LEG.notice` contra prod antes del
  push B. El `completed` del aviso exige 0 fallidos reintentables (LEG-NOTICE-D3).
- **Borrador sin publicar.** `draft` = solo la vista previa de Plataforma (`requirePlatformAdmin("platform.read")` antes de
  todo; el Titular recibe 404). `/…/proxima` da 404 hasta `announced` y va `noindex` fuera del sitemap. El v1 queda fijado
  por sha256.
- **Gate del portal por versión.** Compara por igualdad y corre solo para cuentas no denegadas (staff y superadmin no ven
  la re-aceptación). `pre.LEG.portalTerms` antes del push único asegura que nace inerte.
- **Aviso sin PHI.** El mismo texto para todos, sin nombre, consultorio ni email; reserva por persona (un mail por
  persona aunque dos pestañas manden a la vez); el estado de Plataforma › Legales son conteos y una fecha.
- **Ruido de logs (ZA-8, preexistente).** Un no superadmin en `/plataforma/*` deja `ForbiddenError` / `UnauthenticatedError`
  en el log del server (layout y page en paralelo); no hay fuga (la page no renderiza). Filtrarlo en Sentry queda fuera de
  CF6c.

## 36. Nota del consultorio, alta del portal precargada y fugas (CF6d, 18-nov-2026; en `develop`, sin push)

> M40 solo en el Docker local: sale con el push único de CF6, quinta y última (M36 → M40). Flags sin cambios:
> `TENANT_RECORD_ERASURE_ENABLED = false`, `LEGAL_VERSION = "2026-10-31"`, `LEGAL_NEXT.status = "draft"`.

Diseño en [ARCHITECTURE «CF6d»](ARCHITECTURE.md) (ADR-055 y las enmiendas de ADR-047, ADR-052 y ADR-054); hallazgos y
decisiones en [AUDIT «Ronda CF6d»](AUDIT.md#ronda-cf6d). ZA revisó el diff `635d6b3..2ef86cd` con 3 mutaciones temporales
(una lectura sin `select` en el portal, la precarga por email y sin `archivedAt IS NULL`: las tres las atajó un test) y un
barrido AST propio: sin bloqueantes; ZA-1 (media) quedó arreglada en ZF1.

### 36.1 La «Nota del consultorio» (`Patient.officeNote`)

- **Qué es y quién la ve.** Nota **interna y no clínica** del equipo. La ve y la edita todo el que abre el perfil (`full`,
  `admin` y `basic`, Secretaria incluida); soporte solo la ve (la action la corta antes de todo). **El paciente no la ve
  nunca.** No es HC ni `Patient.notes`: no fuerza la conservación en la supresión y se borra con la ficha.
- **Una sola lectura.** `patientCoreInTx` la arma como `officeNoteView` (texto, sello, fecha, nombre del editor). La rama
  `full` ya no manda las columnas crudas en el RSC del perfil (ZA-2: el texto iba dos veces, con el userId del editor). El
  export completo del consultorio es la única otra salida (las 3 columnas al final de `patients`).
- **Barreras (C-QF-NOTE8).** Guard estático por AST (`cf6d-office-note-allowlist`): el token `officeNote*` solo en una
  allowlist con motivo; ratchet exacto de lecturas de la ficha sin `select` (y de `update` / `create` / `upsert` cuyo
  resultado se usa) en el portal, Reportes, el turnero público, `app/(portal|booking|sede)`, `app/api/portal`, `lib/email`,
  `lib/whatsapp` y los exports (ZA-3). Centinela de integración (`cf6d-note-leak`, 3 roles) sobre los símbolos reales del
  portal, la agenda, el drawer del turno, `/sala`, Reportes, el CSV, el ICS y la HC exportada, con control positivo.
- **Escritura.** CAS por el sello (`officeNoteUpdatedAt`), sello estrictamente creciente, rate limit 30/min por persona,
  normalización (sin controles, sin bidi ni caracteres invisibles), audit con largo y `cleared`, nunca el texto. El import la
  escribe solo si la ficha no tiene nota (`COALESCE`), con el sello del que importa.
- **Riesgo residual.** `listBookingsInRange` (`lib/bookings.ts`) y 3 lecturas del turnero público leen la ficha entera
  (proyectan campo por campo; ratchet exacto). Una lectura nueva sin `select` en esas superficies hace caer el guard.

### 36.2 Logs y Sentry sin la fila de Postgres (ZA-1)

- Un error de Prisma por un CHECK, un único o una FK sobre `Patient` traía el `DETAIL` de Postgres con la fila entera
  (nombre, teléfono, DNI, la HC congelada y la nota) en `e.message`, que iba al log y a Sentry. `lib/redact.ts` tapa «Failing
  row contains (…)» hasta el final del string y los valores de «Key (…)=(…)» (23505 / 23503 / 23P01), conservando el código
  y el nombre del constraint; `serializeError().stack` solo lleva los frames. `redact` corre en el `logger` y en el
  `beforeSend` de Sentry. El catch del tramo del commit del import loguea solo `name` y `code`, sin Sentry (W2-REV-4).
  Probado con errores reales del Docker (`[CF6D-ZF1-1..4]`).

### 36.3 Alta del portal precargada (C-QF-PORT)

- **Fuente única.** La precarga de `/portal/incorporacion` (nombre, apellido, DNI, celular) sale **solo** de una ficha ya
  vinculada a la cuenta (`Patient.userId = me.id AND archivedAt IS NULL`, `me` verificado y no denegado). Nunca por email (un
  email compartido no precarga), ni por el token de la invitación, ni por `ks_claim`, ni por un pedido de vínculo PENDING. Con
  dos fichas vinculadas y sin el `slug` del consultorio en `next`, no precarga. La fecha de nacimiento no se precarga. No se
  propaga nada al consultorio (D-PP-12). El log del fallo lleva solo `name`. ZA lo mutó (por email, sin `archivedAt`) y los
  tests cayeron (`[CF6D-PORT2/4]`).

### 36.4 Harness de fugas de HC en E2E (ZG-5 de CF6a, ZA-6 de CF6d)

- `tests/e2e/support/hcr.ts` lee los cuerpos de documento, RSC, actions y fetch en Node (`ctx.route` + `route.fetch` +
  `fulfill`), así Chromium no los pierde. Una lectura que falla o vence cuenta como «sin inspeccionar» y hace fallar
  `expectNoLeak` (antes 410 contaban como limpias). Desde ZF2, el barrido del centinela mira además lo leído desde el último
  documento de la página (`documentEntries`): un RSC prefetcheado antes del `reset()` y mostrado por un clic después también
  se revisa.

## <a id="seguridad-cuenta"></a>37. Seguridad de la cuenta y corte de sesiones (GA corrida 7, 21-nov-2026; en la rama `refactor-landing-social-manual`, sin push)

> Usa M42b (`UserProfile.sessionsValidAfter`, corrida 6), que sale en el push único después de M42. Diseño
> `wip-20/ga-set-design.md` §4 (C-SET11..22); ADR-061; hallazgos en [AUDIT «Ronda GA · corrida 7»](AUDIT.md#ronda-ga-c7).

- **Superficie (C-SET11).** Siete actions en `lib/account-security.ts` (`getAccountSecurityOverview`, `changeOwnPassword`,
  `sendOwnPasswordSetupLink`, `requestOwnEmailChange`, `cancelOwnEmailChange`, `confirmOwnEmailChange`,
  `signOutOtherSessions`); el núcleo en `lib/account-security-internal.ts` (único que cambia el email por el puerto admin,
  guard `[GA-SET-3K-9]`). No usan `getActor`: la sesión sale de `resolveTwoFactorSession()` sin 2FA pendiente ni perfil
  archivado. Orden fijo: sesión → zod → rate limit → step-up → contraseña actual → efecto → evento → mail.
- **Contraseña actual sin tocar la sesión (C-SET12).** `verifyCurrentPassword` (`lib/identity/password-check.ts`) usa un
  cliente sin persistencia y cierra esa sesión descartable; `signInWithPassword(` solo vive en el login, la invitación y
  ese módulo (`[GA-SET-3K-2]`).
- **Step-up (C-SET13).** Con algún método de 2FA, código fresco de esta sesión antes de verificar la clave
  (`requireStepUpIfEnrolled`); sin 2FA, sigue. Cuentas con TOTP y sesión AAL1: `updateUser` da `insufficient_aal` [S28] y
  se escribe por el puerto admin, que corta todas (al login con `reason=password_changed`).
- **Email (C-SET15..18).** Token `v1.<payload>.<firma>` HMAC, una hora, atado al email viejo (`f`) y a un nonce del libro
  de eventos (sin tabla nueva): **un solo uso** por construcción y nunca guardado ni logueado. **Sin oráculo:** libre o
  tomado responden igual (mails distintos a cada buzón), y buscar en GoTrue recorre siempre todas las páginas (C7-ZA-7).
  Auth primero, perfil después en tx con compensación. Al confirmar se revoca en GoTrue antes de la tx y se corta todo
  (al login con `reason=email_changed`). **Sin cambio de email** (`emailLocked`): cuentas con Google o Facebook (`oauth`) y
  pacientes del portal (`portal`); si Auth no responde, `unknown` con «Reintentar».
- **Corte de sesiones (M42b, `lib/session-cutoff.ts`).** Una marca por usuario: todo token con `iat` anterior se trata
  como «sin sesión» (`isIssuedBeforeCutoff`). La estampa solo el núcleo (`now()` de Postgres + 1 s de margen de reloj con
  GoTrue, C7-ZA-10). «Conservar la actual» usa el `iat` del token renovado. **Costo:** 0 sentencias nuevas para el
  equipo y Plataforma (la columna viaja en la sentencia de las membresías de `getAccessSnapshot`); +1 lectura por PK por
  request en portal, turnero, `/invite` y `/onboarding` (memoizada por request). **Falla cerrado:** si la lectura falla, la
  sesión no vale. El middleware (Edge) no lo mira: no decide acceso. Medido en `ga-set-3k-revoke.test.ts`
  (`[GA-SET-3K-REV*]`).
- **Límite: `othersClosed: false`.** Si GoTrue no revoca las otras, el corte las frena en el acto pero solo hasta que su
  refresh token (vivo) les dé un access token nuevo, con `iat` posterior al corte (≤ 1 h). Si el que falla es el sello del
  corte (C7-ZA-2), al revés: siguen entrando hasta el `exp` del token aunque GoTrue haya revocado. En los dos casos la
  pantalla no dice «cerramos» y ofrece reintentar. Cerrar las otras sesiones no borra sus `PushSubscription` (BC4): se
  avisa y se enlaza a «Dispositivos de Avisos».
- **Login (`LOGIN_REASON`).** `session_closed`, `password_changed` y `email_changed`: lista cerrada, sin texto reflejado.
- **Supuestos de GoTrue (C-SET21, `scripts/diagnose-auth.ts` S20..S28).** S20/S21 = el cambio de email por el puerto (en el
  acto, sin mail de Supabase; `email_exists` con otra cuenta), S22 = `updateUser({ password })` sin nonce («Secure password
  change» apagado), S23 = `signOut("others")`, S24 = el cliente sin persistencia, S25/S26 = cuentas de Google, S27 = vida
  del access token, S28 = TOTP + AAL1. Los corre Martin contra su Supabase antes del push
  ([EXTERNAL-CONFIG §0.23](EXTERNAL-CONFIG.md#ga-c7)); **con S20 o S21 en FAIL el cambio de email no sale a prod.**

## <a id="whatsapp-v2"></a>38. WhatsApp v2: cuentas por profesional, consentimiento por defecto y teléfonos (GA WA2, 25-nov-2026; en la rama `refactor-landing-social-manual`, sin push)

> M42c (`ga_wa2_whatsapp_v2`) sale en el push único después de M42b, con `WHATSAPP_MODE=off`. Diseño
> `wip-20/ga-wa2-design.md` §B; ADR-062 (enmienda ADR-029); hallazgos en [AUDIT «Ronda GA · WA2»](AUDIT.md#ronda-ga-wa2).
> Lo de §25 (canal service, credenciales selladas, webhook firmado, simuladores bloqueados) sigue igual; esto es lo que cambia.

- **Dos clases de cuenta, mismo aislamiento.** `WhatsAppAccount` sigue TENANT_READONLY (escribe solo el canal service con
  `tenantId` a mano) y `WhatsAppCredential` SERVICE_ONLY; M42c no suma RLS. La cuenta de un profesional lleva `practitionerId`
  con **FK compuesta** a `Practitioner(id, tenantId)` (no puede apuntar a un profesional de otro consultorio aunque la FK
  saltee RLS) y RESTRICT. `phone_live_key` y `waba_live_key` siguen **globales**: un número o WABA vivo pertenece a una sola
  cuenta de toda la plataforma, y el webhook rutea por `phone_number_id` sin ambigüedad (D-WA2-2).
- **Quién conecta (`lib/whatsapp-actions.ts`).**
  - Consultorio: conectar, retomar y desconectar = Titular (`account.owner`, no se delega) **con step-up**; switches, prueba
    y texto de la respuesta = `tenant.sensitive`.
  - Número propio («Mi WhatsApp»): solo el profesional del actor, **con step-up** para conectar, retomar y desconectar
    (D-WA2-5: ese número también le escribe a pacientes y quien conecta paga en Meta). Nunca en sesión de soporte. **Nadie
    conecta por otro**: el target «practitioner» sale siempre del actor, nunca del input.
  - El Titular ve las cuentas de los profesionales (estado y `…6789`, nunca el número completo) y puede **desconectar** una
    con step-up (D-WA2-4); no le cambia ajustes ni el texto. Administración ve la pestaña, no esa lista.
  - La cookie del alta (`kine_wa_signup`) suma alcance, profesional y coexistencia (`k`/`p`/`f`) y el complete exige que
    coincidan con el target: un alta empezada como «propia» no se completa como del consultorio ni de otro profesional.
- **Profesional inactivo no envía (ZA-2).** El despacho de la cola re-chequea, **en la misma sentencia** que lee la cuenta,
  que el profesional siga activo (usuario no deshabilitado, membresía aceptada y no deshabilitada, que atiende; archivar
  también la deshabilita). Lo que ya estaba en la cola o se encoló durante el TTL del caché de cuentas no sale por el número de
  un ex miembro, que con coexistencia lo vería en su celular. La cuenta **no** se desconecta sola: sigue reteniendo el número
  hasta que el consultorio o Plataforma la corten (pregunta abierta en la Ronda). `revalidateTeam` de invitaciones y de
  Plataforma invalida el caché; `setPlatformUserDisabled` y restaurar desde Archivados todavía esperan el TTL (los frena el
  despacho igual).
- **Plataforma sin teléfonos completos.** Plataforma › WhatsApp muestra una fila por cuenta con iniciales del profesional,
  estado, calidad y plantillas; «Forzar desconexión» (motivo obligatorio, audit de Plataforma y del consultorio) y
  «Resincronizar plantillas» van con `requirePlatformAdmin("repair.run")` (medium, 30 cada 10 min). Ni la respuesta ni los
  payloads del audit llevan teléfonos: solo ids y el tipo de cuenta.
- **Consentimiento por defecto (decisión 2).** Lo prende el Titular o co-titular (`account.manage`) aceptando la declaración
  `wa-default-2026-11-v1`; queda en `Tenant.waConsentDefault*` con fecha, autor y versión (CHECK) y audit
  `tenant.whatsapp_consent_default`. La casilla aparece pretildada **con el texto legal a la vista** solo si el paciente nunca
  respondió: un REVOKED (BAJA) nunca se pretilda y «Editar paciente» no pretilda. El audit `patient.whatsapp_consent` suma
  `preset`, que **el server confirma** (GRANTED, ficha sin respuesta previa y el default prendido leído en la misma tx, no del
  caché): el cliente solo puede afirmarlo. Sin columna nueva en `Patient`. **BAJA siempre:** por cualquier cuenta del
  consultorio revoca en todo el consultorio y cancela lo encolado en todas sus cuentas. El turnero no audita el
  consentimiento (desde T6): pregunta al abogado A24.
- **Respuesta automática sin bucle.** `{telefono}` nunca es el número de la propia cuenta (se compara con `phoneKey`); un
  mensaje que llega desde otro número vivo del consultorio da `own_number` y no se responde; tope de una cada 24 h por cuenta
  y número. El texto que escribe el consultorio se valida en el server (≤ 600, sin caracteres de control salvo `\n`,
  variables de una lista cerrada) y lo ata un CHECK. El texto libre del paciente sigue sin guardarse.
- **Coexistencia sin datos del celular.** Los campos `smb_message_echoes`, `smb_app_state_sync` y `history` no se suscriben
  (S17) y, si llegan, se responden 200 como `ignored`, sin filas ni log del cuerpo (D-WA2-6): los chats personales del
  profesional no entran a la base.
- **Teléfonos E.164.** Todo teléfono que entra pasa por `phoneField` / `phonePatchField` (`lib/phone-schema.ts`) en el server
  y se guarda en E.164; los links de WhatsApp salen de `waMeHref` (antes había `wa.me` armados con dígitos crudos). Los
  ratchets `ga-tel-input` y `ga-tel-schema` están en 0. `pre.M42c.phoneShapes` cuenta formas por columna **sin PHI**.
