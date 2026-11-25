# GA · Tanda pre-push «WA2» — diseño técnico (24/25-nov)

Plan: `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §13 (decisiones de Martin, bloques, olas). Este archivo es el
detalle técnico que se copia literal en los prompts. **MKT (brand-kit) queda AFUERA de esta ejecución: lo hace otro agente
en paralelo; nadie toca `brand-kit/`.** Diffs contra `develop` local (`git diff develop...HEAD`).

---

## A. Teléfonos (TEL)

### Hallazgos que condicionan
- `Patient_tenantId_phone_key` se borró en M30: normalizar no choca con únicos. Nadie busca pacientes por teléfono.
- `useFormDirty` (`components/ui/use-form-dirty.ts`) toma foto del `FormData` en cada `input`: un hidden actualizado por React
  no lo dispara solo (ver C-TEL-3).
- `Patient.phone` mezcla crudo y E.164; `Tenant.whatsapp` mixto (Configuración normaliza; onboarding y Plataforma no);
  `Location.phone` libre; `Practitioner.contactWhatsapp` E.164 con CHECK `^\+549…`.
- Links `wa.me` con dígitos crudos: `components/booking/booking-unavailable.tsx:97-99`, `components/directory/directory-copy.ts:50-52`.

### C-TEL-1 `lib/phone.ts` (puro, client-safe, sin librerías; absorbe `lib/phone-e164.ts` y `lib/phone-format.ts`)
```ts
export type PhoneKind = "mobile" | "landline" | "foreign";
export type PhoneRejectReason = "empty" | "missing_area_code" | "invalid";
export type ParsedPhone =
  | { ok: true; e164: string; kind: PhoneKind; nsn: string | null; ambiguous: boolean; whatsApp: boolean }
  | { ok: false; reason: PhoneRejectReason };
export function parsePhone(raw: string | null | undefined, o?: { assume?: "mobile" | "landline" }): ParsedPhone;
export function formatPhone(raw: string | null | undefined): string;          // «+54 9 11 2345-6789» / «+54 11 4321-5678» / «+598…» / crudo
export function formatPhoneNational(e164: string | null | undefined): string; // «11 2345-6789»
export function phoneKey(raw: string | null | undefined): string | null;      // "ar:<nsn>" | "+<dígitos>" | "d:<últimos 8>" | null (ignora el 9)
export function isWhatsAppCapable(raw: string | null | undefined): boolean;   // ok && kind !== "landline"
export function toWhatsAppE164(raw: string | null | undefined): string | null;
export function waMeHref(raw: string | null | undefined, text?: string): string;
export function fromWaId(waId: unknown): string | null; // = inboundE164 de lib/whatsapp/reply-internal.ts:99-105
```
Reglas: celular AR → `+549<nsn>`; fijo AR → `+54<nsn>`; extranjero (`+` o `00`) → `+<cc…>` (8-15 dígitos). Reusar `isNsn`/
`strip15` (`lib/phone-e164.ts:43-66`) y `AREAS_3`/`areaLength` (`lib/phone-format.ts:21-32`). 10 dígitos sin 0 ni 15 →
celular con `ambiguous: true` (D-TEL-1). `lib/phone-e164.ts` y `lib/phone-format.ts` quedan como shims `@deprecated` con
**el mismo comportamiento** (`normalizeArMobile` sigue rechazando extranjeros; `tests/unit/phone-e164.test.ts` intacto).

### C-TEL-2 `lib/phone-schema.ts` (cliente y server)
```ts
export function phoneField(o?: { mobileOnly?: boolean; arOnly?: boolean; optional?: boolean }): z.ZodType<string | null>;
export function phonePatchField(o?: Same): z.ZodType<string | null | undefined>; // undefined = no tocar, ""/null = borrar
export const PHONE_COPY: { invalid; missingArea; landlineForWa; foreignNotAllowed; required };
```
Mensajes: fijo con mobileOnly → «Tiene que ser un celular con WhatsApp: el número que cargaste es un fijo.»; falta área →
«Falta el código de área (por ejemplo, 11 o 351).»; inválido → «Revisá el teléfono.». Siempre devuelve E.164.

### C-TEL-3 `components/ui/phone-input.tsx` (molde `components/ui/money-input.tsx`; lógica en `phone-input-logic.ts`)
Props: `value`/`onChange(e164|null, meta)` (controlado) o `defaultValue`+`name` (no controlado); `mode: "any"|"mobile"`,
`arOnly?`, `optional?`, `label`, `hint`, `error`, `disabled`, `required`, `onInvalidChange?`, `variant: "field"|"compact"`.
Adorno «+54» visible (desaparece si el texto empieza con `+`/`00`); `type="tel"`, `inputMode="tel"`,
`autoComplete="tel-national"` (o `off` para terceros), `maxLength=24`. Al salir: formato nacional. Ayuda con
`aria-describedby`: celular → «Se guarda como +54 9 11 2345-6789» + chip «WhatsApp ✓» (texto); fijo en `any` → «Es un fijo:
no sirve para WhatsApp»; fijo en `mobile` → error; extranjero → «Número del exterior: …». Interruptor «Celular / Fijo» solo
con `ambiguous && mode === "any"`. Valor viejo que no parsea: aviso (no error) hasta editarlo. No controlado: `<input
type="hidden" name>` con el E.164 (o el crudo si no parsea, para que el server devuelva el error) y, en un `useEffect`
posterior al cambio, `dispatchEvent(new Event("input", { bubbles: true }))` desde el hidden; el visible no lleva `name`.

### Adopción (input → modo → schema server)
| # | Input | Modo | Schema |
|---|---|---|---|
| 1 | `components/agenda/booking-modal/patient-section.tsx:135` | any | `PatientCreate.phone` `lib/validation.ts:101` |
| 2 | `components/patients/new-patient-drawer.tsx:191` | any | ídem |
| 3 | Otros teléfonos (`patients/profile/patient-extra-fields.tsx`, `contact-list-logic.ts`) | any | `lib/validation.ts:51-90` |
| 4 | `patients/profile/edit-patient-drawer.tsx:630` | any, parche | `PatientUpdate.phone` `:167` → `phonePatchField` |
| 5 | `booking/wizard/data-step.tsx:207` Celular | mobile | `lib/public-booking-types.ts:457` |
| 6 | `data-step.tsx:274` emergencia | any, opcional | `:477` |
| 7 | `portal/auth/onboarding-form.tsx:118` | mobile | `lib/patient-user-profile*.ts` |
| 8 | `portal/profile/details-form.tsx:112` | any | `lib/portal-profile.ts:149` |
| 9 | `portal/profile-change-form.tsx:99,113` | any | `lib/portal-pending-changes.ts:75` |
| 10 | `portal/profile/clinic-change-request.tsx:105` | any | ídem |
| 11 | `configuracion/panels/clinic-contact-card.tsx:296` Teléfono | any | `lib/clinic-site-settings-schemas.ts` |
| 12 | `clinic-contact-card.tsx:307` WhatsApp | mobile | `:132-142` |
| 13 | `configuracion/panels/locations-panel.tsx:523` | any | schema de Sedes |
| 14 | `configuracion/panels/mi-agenda-panel.tsx:709` | mobile, arOnly | `lib/practitioner-self-settings.ts:130` |
| 15-16 | `onboarding/steps-basic.tsx:202,210` | any / mobile | `validation.ts:609-610` (hoy sin normalizar) |
| 17 | `onboarding/steps-agenda.tsx:141` | any | schema de sede del onboarding |
| 18 | `plataforma/tenants/tenant-profile-drawer.tsx:97-98` | any / mobile | `lib/platform-tenants-schemas.ts:206-207` |
| 19 | `landing/contact-form.tsx:209` | any, opcional | `lib/leads.ts:106` |
| 20 | `contact/session-ticket-form.tsx:132` | any, opcional | `lib/tickets.ts:100` |
| 21 | `configuracion/panels/whatsapp-panel.tsx:822` prueba | mobile | `lib/whatsapp-actions.ts:86` |
Visualización: `formatPhone` en `patients/profile/hero.tsx`, `patients/patient-profile.tsx:1129-1150`, lista de pacientes
(mismo push que los schemas). Comparaciones: `lib/public-booking-internal.ts:509,520` pasa de `normalizePhoneForCompare` a
`phoneKey`.

### Datos existentes (D-TEL-2): lectura tolerante + E.164 al escribir, sin backfill. Precheck informativo `pre.M42c.phoneShapes`.

### Ratchets
- `tests/unit/ga-tel-input-ratchet.test.ts` + baseline: en `app/**`/`components/**` `.tsx`, aperturas `<input`/`<FormField`/
  `<Field` con `type="tel"` | `inputMode="tel"` | `autoComplete="tel…"` | `name` `/phone|whatsapp|tel[eé]fono|celular/i`,
  salvo `type="hidden"` y `components/ui/phone-input.tsx`; escape `// phone-input-ok: <motivo>`. Reusar `readJsxOpenTag`/
  `jsxAttr` de `tests/helpers/save-scan`. Solo baja; al cierre, 0.
- `tests/unit/ga-tel-schema-ratchet.test.ts`: en `lib/**`, clave zod `/(phone|whatsapp)\w*\s*:\s*z\.string/i` que no sea
  `phoneField`/`phonePatchField`. Baseline → 0.
- Ratchet de imports de los shims (solo baja).

---

## B. WhatsApp v2 (WA2)

### Hallazgos que condicionan (archivo:línea)
1. Todo el núcleo supone una cuenta por tenant: `lib/whatsapp/account-internal.ts:229-238, 280-286, 568-577, 592-600, 640-651,
   732-772`; `markAccountProblem` (`:802-866`) hace `SELECT … WHERE tenantId … FOR UPDATE` y toma `[acc]`.
2. Coexistencia hoy no anda: `components/configuracion/panels/whatsapp-signup.ts:72-76` exige `phone_number_id` en el
   `FINISH*` (Meta solo documenta `waba_id` para `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`); `runSetupSteps` siempre llama
   `registerPhone` con PIN (`account-internal.ts:423`); el `featureType` es global por env (`lib/whatsapp-actions.ts:131`).
3. La respuesta automática dice «este número no lee los mensajes» (`lib/whatsapp/reply-internal.ts:138`): falso en coexistencia.
   Bucle: `contactLine` (`:130-133`) publica `Tenant.phone ?? Tenant.whatsapp`, que puede ser el mismo número de la API.
4. El hook no recibe `by` (`lib/booking-events-internal.ts:140-151`); `classifyRef` devuelve null para cancelaciones
   (`lib/whatsapp/logic.ts:62-73`).
5. `tests/integration/hd16-wa-cancelled.test.ts` afirma que tras cancelar no le llega nada a Meta: revisarlo con la regla nueva.
6. Elegibilidad usa `normalizeArMobile` (rechaza extranjeros, `logic.ts:87`).
7. El recordatorio de mail/push de las 08:00 (`lib/cron-jobs-internal.ts:181-187` → `lib/patient-push-events-internal.ts:404-421`)
   no sabe del de WhatsApp de las 18:00.
8. El turnero dice «Destildada: el consentimiento tiene que ser un acto del paciente» (`components/booking/wizard/data-step.tsx:305-308`)
   y el texto legal está plegado en `<details>`.
9. `patientNotifiable === false` (`lib/patient-push-logic.ts:357`) no aplica a WhatsApp.
10. Precedente exacto de cuenta por profesional: `MpAccount` (M18, `prisma/migrations/20261022120000_turnero_cobros_mp/migration.sql:132-136`)
    y la pestaña «Mi Mercado Pago» (`components/configuracion/panels/my-mp-panel.tsx`).

### Decisiones con default (D-WA2-n; aprobadas por Martin las de §13.2 del plan)
- D-WA2-1 remitente: consultorio ACTIVE en el modo vigente → si no, profesional del turno (ACTIVE, modo vigente, membresía sin
  `disabledAt`) → si no, `no_account`. Llaves y plantilla de la cuenta elegida; sin segunda caída. Consultorio en SETUP/REAUTH
  cae al profesional.
- D-WA2-2 un número/WABA en una sola cuenta de toda la plataforma (se conservan `phone_live_key` y `waba_live_key` globales).
- D-WA2-3 quien conecta, paga en Meta (tarjeta «Medio de pago» por cuenta).
- D-WA2-4 el Titular ve las cuentas de profesionales (estado, `…6789`, plantillas, calidad) y puede desconectarlas con step-up.
- D-WA2-5 conectar el número propio pide step-up (implica 2FA).
- D-WA2-6 coexistencia: `autoReplyText=false` al conectar; no se sincronizan contactos/historial; campos `smb_message_echoes`/
  `history`/`smb_app_state_sync` → `ignored` con 200, sin filas ni log del cuerpo.
- D-WA2-7 cancelación: `cs_turno_cancelado_v1` (uno) y `cs_turnos_cancelados_v1` (lote).
- D-WA2-8 recordatorio 24 h: si sale por WhatsApp, no sale mail ni push. Para cambios sigue B4 (WhatsApp reemplaza al mail).
- D-WA2-9 hora del recordatorio fija a las 18:00.
- D-WA2-10 consentimiento por defecto a nivel `Tenant`, prendido por Titular/co-titular aceptando la declaración
  `wa-default-2026-11-v1`; casilla pretildada con el texto a la vista en drawer del staff, modal de turno con paciente nuevo,
  turnero y portal, solo si `waConsent` es NULL; un REVOKED nunca se pretilda; sin alta masiva.
- D-WA2-11 en «Editar paciente» con estado NULL no se pretilda: pista «El consultorio tiene los avisos activados por defecto:
  tildala si el paciente acepta».
- D-WA2-12 texto `wa-2026-11-v2` (agrega «se cancelan» y «o del profesional que te atiende»); v1 sigue valiendo.
- D-WA2-13 respuesta automática editable por cuenta: vars `{consultorio}` `{telefono}` `{email}` `{turnero}`, ≤ 600, sin
  `{profesional}`; NULL = texto de hoy.
- D-WA2-14 avisos de problema de una cuenta de profesional → al profesional; del consultorio → titulares; 1/día por cuenta.
- D-WA2-15 Plataforma: una fila por cuenta, «Forzar desconexión» (motivo + audit) y «Resincronizar plantillas».
- D-TEL-3 extranjeros con `+` aceptados y aptos para WhatsApp salvo `Practitioner.contactWhatsapp` (CHECK `+549`).
- D-TEL-4 en ediciones, el teléfono no tocado no viaja ni se valida.

### C-WA2-1 remitente `lib/whatsapp/sender.ts`
```ts
export type WaSenderCandidate = { id: string; status: WaAccountStatus; mode: WaAccountMode; connectedAt: string;
  autoBookingNotice: boolean; autoReminder: boolean; autoReplyText: boolean; practitionerActive?: boolean };
export function resolveWaSender(i: { mode: WaMode; clinic: WaSenderCandidate | null; practitioner: WaSenderCandidate | null }):
  { account: WaSenderCandidate; scope: "clinic" | "practitioner" } | null;
```
Cache `getLiveAccountsCached(tenantId) → { clinic: LiveWaAccount | null; byPractitioner: Record<string, LiveWaAccount> }` con
el tag `tags.whatsappAccount(tenantId)`; 0 sentencias en caliente. `getLiveAccountCached` queda wrapper deprecado (devuelve la
del consultorio) hasta que W2 migre a sus llamadores (`active-internal.ts:43`, `booking-hook-internal.ts:101`,
`document-internal.ts:85`, `whatsapp-booking-actions.ts:115`); Z lo borra. Igual `markAccountProblem(tenantId)` →
`markAccountProblemFor({accountId, tenantId})` y `disconnect({tenantId})` → `disconnect({accountId})`.

### Quién conecta
- Consultorio: Configuración › WhatsApp, `account.owner` + step-up (como hoy).
- Propio: pestaña personal nueva `?tab=mi-whatsapp` «Mi WhatsApp» (molde `my-mp-panel.tsx`), visible con `actor.practitionerId`,
  no en sesión de soporte, con step-up. Hogar único: la cuenta propia se configura solo ahí; desde Mi agenda, enlace. Copy si el
  consultorio tiene ACTIVE: «El consultorio tiene número propio: los avisos salen por ese número. El tuyo queda conectado como
  respaldo».
- Cookie del alta (`lib/whatsapp/crypto.ts:194-200`) suma `k` («c»|«p»), `p` (practitionerId|null), `f` (coexistencia 0/1);
  `readSignupState` exige que coincidan con el `target` del complete.

### Embedded Signup con coexistencia
- `startWhatsAppConnect({ target, coexistence })`; `featureType: "whatsapp_business_app_onboarding"` por pedido; el env
  `WHATSAPP_SIGNUP_FEATURE` pasa a habilitar la opción en la UI.
- `whatsapp-signup.ts` acepta `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` con solo `waba_id`; `CompleteSchema.phoneNumberId`
  opcional; el server resuelve el único número del WABA con `listPhoneNumbers` (0 o >1 → `phone_not_in_waba`).
- `runSetupSteps` con coexistencia: `SUBSCRIBED → REGISTERED` sin `/register`, verificando con
  `GET /{phone}?fields=is_on_biz_app,platform_type` (S15). El PIN aleatorio se sella igual (`pinBox` NOT NULL) y no se usa.
- `persistConnection` estampa `coexistence` y `autoReplyText=false` si es coexistencia. `isTakenElsewhere` pasa a «otra cuenta
  viva cualquiera» (`id: { not }`). El reemplazo de una cuenta anterior (`account-internal.ts:229-238`) se acota al mismo target.
- Copy de desconexión en coexistencia: «Para cortarlo también en la app: WhatsApp Business › Configuración › Cuenta ›
  Plataforma comercial».
- `ensureTemplates(accountId)` (reusa `submitTemplates` `:499-565`, idempotente) se llama en el sync del cron para cuentas
  ACTIVE con menos filas que `WA_TEMPLATE_KEYS.length`, y desde Plataforma «Resincronizar».

### Webhook y respuestas (`lib/whatsapp/webhook-internal.ts`, `reply-internal.ts`)
- Ruteo por `phone_number_id`/WABA ya es por cuenta (`:79-99`). `markAccountProblem(acc.tenantId…)` (`:304`) →
  `markAccountProblemFor({ accountId, tenantId }, …)`. Campos `smb_*`/`history` → `ignored`. En `buttonInTx`
  (`reply-internal.ts:328-331`) se suma `accountId: acc.id` al where.
- `lib/whatsapp/auto-reply.ts` (puro): `AUTO_REPLY_VARS`, `validateAutoReply(text)` (≤ 600 tras trim, sin controles salvo `\n`,
  variable desconocida = error con la lista), `renderAutoReply(text|null, ctx)` (NULL = `WA_REPLY_COPY.autoReply`; variable vacía
  colapsa su conector). `{telefono}` = `contactForAutoReply(tenant, account)`: `Tenant.phone ?? Tenant.whatsapp` excluyendo el
  que tenga el mismo `phoneKey` que `account.displayPhone`. Si el `from` (hash) es otro número vivo del consultorio → outcome
  `own_number`, sin respuesta. Tope 1/24 h por cuenta y número (`reply-internal.ts:431-438` suma `accountId`).
- BAJA vía cualquier cuenta revoca en todo el tenant y cancela la cola de todas sus cuentas.

### Consentimiento por defecto (B2)
- `setWhatsAppConsentDefault({ on, accept })` en `lib/whatsapp-actions.ts`: `account.owner`, `runWithRls`, `tx.tenant.update`
  (molde `lib/clinic-contact.ts`); prender exige `accept: true` de la declaración `wa-default-2026-11-v1`: «Confirmo que el
  consultorio le informa a cada paciente, al cargarlo, que va a recibir avisos de sus turnos por WhatsApp y que puede darse de
  baja respondiendo BAJA». Audit `tenant.whatsapp_consent_default`. UI: tarjeta en Configuración › WhatsApp (solo con modo ≠ off).
- `WhatsAppConsentField` (`components/patients/whatsapp-consent-field.tsx:111-144`) suma `defaultOn` y muestra el texto a la
  vista (fuera del `<details>`) cuando arranca tildada; turnero (`data-step.tsx:310-330` + estado inicial en
  `public-booking-wizard.tsx`); portal (`components/portal/whatsapp-consent-card.tsx`); modal de turno (después de
  `createPatient` en `booking-modal/index.tsx:831-835`).
- Flags `whatsAppPatientUiFlags(tenantId) → { active, consentDefault }` (`lib/whatsapp-patient-ui-internal.ts`); `active` =
  alguna cuenta ACTIVE en el modo vigente; turnero de un profesional: `whatsAppActiveFor(tenantId, practitionerId, purpose)`.
- Audit `patient.whatsapp_consent` (`consent-internal.ts:77-86`) suma `preset: boolean`. Sin columna nueva en `Patient`.
- `WA_CONSENT_VERSION = "wa-2026-11-v2"` (`types.ts:78`), texto nuevo en `copy.ts:155` y su copia literal del turnero.

### Cancelación (B3)
- `afterBookingsCommitted` pasa `by` al hook (`booking-events-internal.ts:144`; la firma pública queda igual). En el hook: ref
  con `notify === "cancelled"` + lectura de `b.status`, `b.cancelSource`, `b.createdAt`.
- Sale si: `by.userId !== null`; `status = 'CANCELLED'`; `cancelSource ∈ {STAFF, BLOCK, PLAN}`; `scheduledFor > now` (sin mínimo
  de 60′; `expiresAt = scheduledFor`); `patientBlock` ok; el paciente conocía el turno (algún aviso WA SENT/DELIVERED/READ de ese
  turno, o `createdAt < max(now−2h, connectedAt)`); la cuenta elegida tiene `autoBookingNotice` y plantilla aprobada.
- No sale con `PATIENT_PORTAL`/`PATIENT_LINK`, `ARCHIVE`, `HOLD_LAPSED`, `UNKNOWN`, ni turno pasado, ni «creado y cancelado» sin
  aviso enviado.
- Claves `bx:<bookingId>:<epoch>` y `bxs:<serieOPlan>:<epoch primero>` con `seriesCount`; `groupSeries` por (remitente, serie).
- Re-chequeo en `dispatch`: sigue CANCELLED (si se reactivó → SKIPPED `reactivated`), mismo horario (`rescheduled`), consentimiento.
- B4: `onNoticed` incluye cancelados → no sale el mail (el push sí).

### Recordatorio único (B4)
- `reminderWillSend({ sender, template, tenant, booking, patient, now })` puro en `logic.ts`: la usan el cron de las 18:00 y la
  predicción de las 08:00.
- `lib/whatsapp/coverage-internal.ts`: `waReminderCoverage(tenantId, rows) → Set<bookingId>`, una query por consultorio.
- En `runReminders("24h")` (`patient-push-events-internal.ts`), antes de `claim` y **solo si `whatsappMode() !== "off"`**
  (`import()` dinámico): los cubiertos no se reservan ni se mandan; contador `waCovered`.

### Plataforma (B7)
`lib/platform-whatsapp-read.ts:112-114` deja de deduplicar por tenant (una fila por cuenta: Consultorio/Profesional con
iniciales, coexistencia, estado, calidad, plantillas n/7, mensajes 7 días, errores). Nuevo `lib/platform-whatsapp-actions.ts`:
`platformDisconnectWhatsApp({ accountId, reason })` (`requirePlatformAdmin`, audit, `disconnect({accountId})`) y
`platformResyncWhatsAppTemplates({ accountId })`. Sin teléfonos completos.

### Fake y diagnose (B8)
Fake (`lib/whatsapp/fake-graph.ts`, `fake-graph-html.ts`, `tests/helpers/whatsapp-fake.ts`): números de coexistencia
(`onBizApp: true`, registrados de arranque); `GET /{phone}` con `is_on_biz_app` y `platform_type`; `/register` sobre coexistencia
→ error; el popup con `?feature=whatsapp_business_app_onboarding` emite `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` con o sin
`phone_number_id`; en `/panel` «PARTNER_REMOVED desde la app» (con `disconnection_info`) y «Eco de la app» (`smb_message_echoes`
firmado); acepta las plantillas nuevas. `scripts/diagnose-whatsapp.ts` suma S14..S19:
S14 el FINISH de coexistencia trae `waba_id` y `/{waba}/phone_numbers` lista uno · S15 sin `/register`, `is_on_biz_app=true` y
`platform_type=CLOUD_API` · S16 operativa sin `smb_app_data` · S17 sin suscribir `smb_*`/`history` · S18 WABA de coexistencia
acepta las 7 plantillas y envía (UTILITY) · S19 desconectar desde la app produce PARTNER_REMOVED y luego `debug_token` inválido.

### M42c `prisma/migrations/20261125130000_ga_wa2_whatsapp_v2/migration.sql` (W0a, sola, esfuerzo alto)
```sql
-- M42c · ga_wa2_whatsapp_v2 (GA · WA2; SOLA; ADR-062). ANTES del deploy.
-- ADITIVA salvo UNA excepción aprobada por Martin (24-nov, D-WA2-M1, precedente M6): DROP INDEX
--   "WhatsAppAccount_tenant_live_key" → la reemplazan dos parciales (consultorio / profesional).
-- Enum: ADD VALUE fuera de la tx (como M15).
-- DRIFT ACEPTADO (no borrar si migrate diff lo propone): parciales *_live_key, FK compuesta, CHECKs.
ALTER TYPE "WhatsAppTemplateKey" ADD VALUE IF NOT EXISTS 'BOOKING_CANCELLED';
ALTER TYPE "WhatsAppTemplateKey" ADD VALUE IF NOT EXISTS 'BOOKINGS_CANCELLED';
ALTER TYPE "WhatsAppMessageKind" ADD VALUE IF NOT EXISTS 'BOOKING_CANCELLED';
ALTER TYPE "WhatsAppMessageKind" ADD VALUE IF NOT EXISTS 'BOOKINGS_CANCELLED';
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "WhatsAppAccount"
  ADD COLUMN "practitionerId"   TEXT,
  ADD COLUMN "coexistence"      BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "autoReplyMessage" TEXT;
ALTER TABLE "WhatsAppAccount"
  ADD CONSTRAINT "WhatsAppAccount_practitioner_tenant_fkey" FOREIGN KEY ("practitionerId","tenantId")
    REFERENCES "Practitioner"("id","tenantId") ON DELETE RESTRICT,
  ADD CONSTRAINT "WhatsAppAccount_autoReply_check" CHECK ("autoReplyMessage" IS NULL
    OR (char_length("autoReplyMessage") BETWEEN 1 AND 600 AND btrim("autoReplyMessage") <> ''));
CREATE INDEX "WhatsAppAccount_practitionerId_idx" ON "WhatsAppAccount"("practitionerId");
CREATE UNIQUE INDEX "WhatsAppAccount_tenant_clinic_live_key" ON "WhatsAppAccount"("tenantId")
  WHERE "practitionerId" IS NULL AND "status" <> 'DISCONNECTED';
CREATE UNIQUE INDEX "WhatsAppAccount_tenant_practitioner_live_key" ON "WhatsAppAccount"("tenantId","practitionerId")
  WHERE "practitionerId" IS NOT NULL AND "status" <> 'DISCONNECTED';
DROP INDEX "WhatsAppAccount_tenant_live_key";
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_cancel_refs_check" CHECK (
      ("kind"::text NOT IN ('BOOKING_CANCELLED','BOOKINGS_CANCELLED') OR ("patientId" IS NOT NULL AND "bookingScheduledFor" IS NOT NULL))
  AND ("kind"::text <> 'BOOKINGS_CANCELLED' OR ("seriesCount" IS NOT NULL AND "seriesCount" BETWEEN 2 AND 500))) NOT VALID;
ALTER TABLE "WhatsAppMessage" VALIDATE CONSTRAINT "WhatsAppMessage_cancel_refs_check";
-- LEGC (decisión 7 de Martin): temas de ticket nuevos WITHDRAWAL y CANCELLATION (superset del CHECK de M42).
--   (la sesión verifica el nombre y la definición actual del CHECK de "SupportThread"."topic" y lo recrea como superset)
ALTER TABLE "Tenant" ADD COLUMN "waConsentDefault" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "waConsentDefaultAt" TIMESTAMP(3), ADD COLUMN "waConsentDefaultByUserId" TEXT,
  ADD COLUMN "waConsentDefaultVersion" TEXT;
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_waConsentDefault_check" CHECK (NOT "waConsentDefault"
  OR ("waConsentDefaultAt" IS NOT NULL AND "waConsentDefaultByUserId" IS NOT NULL
      AND "waConsentDefaultVersion" ~ '^[a-z0-9.-]{1,32}$'));
COMMIT;
```
Prisma: `practitionerId String?` con relación `Practitioner?` (`onDelete: Restrict`), `@@index([practitionerId])`, campos de
`Tenant`, enums al final. Sin RLS nueva.
Prechecks (`scripts/lib/prod-precheck-core.ts`, `PENDING_MIGRATIONS` con sha256): `pre.M42c.absent`, `pre.M42c.oldIndex`
(`pg_get_indexdef` exacto del índice viejo; falta o difiere → FAIL), `pre.M42c.fkTarget` (`Practitioner_id_tenantId_key`),
`pre.M42c.liveAccounts` (gate: ningún tenant con >1 cuenta viva), `pre.M42c.consents` (info), `pre.M42c.phoneShapes` (info sin
PHI: conteos por tabla de E.164 celular, E.164 otro, vacío, crudo); `post.M42c.{columns, indexes (viejo ausente, phone/waba
intactos), checks, fk, enums, rls, rows}`.
Tests `[GA-WA2-MIG1..12]` y `[GA-WA2-PRE1..8]` (ver la lista en el plan §13 o en W0a).

---

## C. Modal «Nuevo turno» (BK)

### Hallazgos
- El modo «cualquier profesional» del `SlotPicker` ya existe (`slot-picker.tsx:75,191-208,470-598`; server
  `lib/availability-actions.ts:476-530`; integración `tests/integration/availability-actions.test.ts:204-340`) y el modal no lo usa.
- El botón «Nuevo turno» también precarga una hora: `agenda-client.tsx:1383-1386` arma `defaultCreateISO` y se pasa en `:1909`.
- El modal es diferido (`agenda-client.tsx:140`, `dynamic`); `lib/booking-modal-state.ts` lo importan solo archivos de
  `booking-modal/`: no pesa en el first load de `/agenda`.
- Con un par profesional–servicio inválido el modal crea la ficha del paciente nuevo antes de que el server rechace el turno
  (`index.tsx:813-858`): la validación nueva va antes, junto a la del profesional (`index.tsx:794-799`).
- Descartar primero H-AS0a (`.docs/AUDIT.md:2502`): el toast tapaba Profesional y Servicio entre 768 y ~968 px.

### Comportamiento
- Servicio nunca sin opciones: con profesional y mapa cargado, `<select>` con `<optgroup>`: «Servicios de Ana Pérez» (los que
  atiende) y «De otros profesionales» (cada opción dice «— lo atiende Luis Gómez» o «— lo atienden 2 profesionales»); los que no
  atiende nadie no se ofrecen salvo el ya elegido. Sin mapa o sin profesional: lista plana. El aviso «X no tiene servicios
  habilitados. Habilitalos en [Profesionales]» se mantiene si el grupo propio está vacío.
- Cambiar de profesional ya NO borra el servicio. Par inválido → tarjeta «Ana Pérez no atiende Osteopatía. Lo atiende Luis Gómez:
  elegí uno de sus horarios abajo, o habilitáselo en [Profesionales de Configuración]» + `SlotPicker` en modo «cualquiera»
  limitado a quienes lo atienden; elegir horario fija el profesional (`index.tsx:472-475`).
- Con servicio elegido, el select de Profesional se agrupa «Atienden X» / «No atienden X». Sin profesional por defecto y servicio
  primero → selector «cualquiera».
- Sin servicio: bloque de fecha y hora plegado «Fecha y hora · Se habilita al elegir el servicio», sin Duración; sigue el
  `<input type="hidden" name="scheduledFor">`. La ayuda bajo Servicio (`service-section.tsx:147-153`) dice «Elegí el servicio
  para ver días y horarios.» una vez.
- Con servicio: días → horas → Duración. La hora manual detrás de «¿Otro horario? Cargalo a mano» (`lib/slot-picker-state.ts:293`),
  se abre al tocarlo y queda abierta una vez editada (D-BK-1). Plegada, muestra «Elegido: lun 05/10 · 09:00» y el aviso en vivo
  (`schedule-section.tsx:166-231`).
- Desde una celda: precarga día y hora, validados contra el servicio. Antes del servicio: «Horario de la celda: lun 05/10 · 09:00.
  Elegí el servicio para confirmarlo». Desde el botón «Nuevo turno» o `?new=1`: solo el día.
- Al guardar, antes de crear la ficha del paciente: sin horario → «Elegí un horario de la lista o cargalo a mano con «¿Otro
  horario?».»; par inválido → «Ana Pérez no atiende Osteopatía: elegí otro servicio o un profesional que lo atienda.»
- No se autoelige el profesional único (D-BK-2).

### Lógica pura (`lib/booking-modal-state.ts`)
`serviceOptionGroups(services, enabledServiceIds, practitionerId, keepServiceId) → { flat: S[] | null; offered: S[]; others: { service; by: string[] }[] }`,
`practitionerOptionGroups(practitioners, map, serviceId) → { flat | null; offering; others }` (sin entrada en el mapa = atiende),
`pairState(map, pid, sid, probe) → incomplete|ok|unknown|notOffered` (el chequeo en vivo gana),
`scheduleGate(sid, pid, pair) → needService|pickPractitioner|notOffered|slots`,
`initialSchedule({ defaultISO, defaultDayKey, today }) → { instantIso, pickerDay, fromCell }`, `scheduleSubmitError(...)`, textos
`SCHEDULE_NEEDS_SERVICE_COPY`, `serviceGroupLabels`, `practitionerGroupLabels`, `offeredByLine`, `otherServiceOptionLabel`,
`notOfferedCopy`, `pickedLine`. `reconcileServiceOnPractitionerChange` conserva siempre el servicio. En `lib/slot-picker-state.ts`:
`manualEntryView` suma `collapsed: hasPicker && !s.manual`; y `nextDayWithFree`.

### Días con libres (fase B, incluida)
`listAvailableDays` en `lib/availability-actions.ts` (zod en `availability-actions-schemas.ts`, tipo en `-types.ts`): profesional,
servicio, `from`, `days ≤ 14`, sede/paciente/duración opcionales → `[{ dayKey, free, status: free|full|closed|locked|past }]`;
una sola carga (molde del modo «any», `:411`), `staffSlots` por día, conteo con `summarizeSlots(...).free`
(`slot-picker-state.ts:209`); `requireCapability("agenda.viewAll")`, `checkTenantIds`, servicio archivado. UI: `DayChips` con
«6 libres» / «Lleno» / «—» en todos los anchos; en escritorio ‹ › de a 7 días; si el día elegido no tiene libres, «Próximo día con
horarios: jue 12/11 →» (no salta solo).

### Integrador
`agenda-client.tsx:1909` → `defaultISO={creating.defaultISO}` y `defaultDayKey={dayKey}`; borrar `defaultCreateISO` (`:1383-1386`);
`perf:bundle`.

### E2E a actualizar
`agenda.spec.ts:19-21`, `cf-agenda-rules.spec.ts:54-56`, `cf5-guardado.spec.ts:314-316`, `whatsapp.spec.ts:176-178`,
`imp-importar.spec.ts:352-354` (clic en «¿Otro horario? Cargalo a mano» antes de cargar la hora); spec nuevo
`ga-bk-nuevo-turno.spec.ts`; `mb2-desk.spec.ts:211` (D6) es la compuerta del alto a 1366×695.

### Tests
`[GA-BK-K1..K9]` (K3 nace `it.fails`: cambiar de profesional no borra el servicio), `[GA-BK-S1..S5]`, `[GA-BK-U1..U6]` (U6: la
validación del guardado va antes de `createPatient(`), `[GA-BK-B1]` (las dos libs fuera de la carga estática de
`app/(app)/agenda/agenda-from-wire.tsx`, con `tests/helpers/import-graph`), `[GA-BK-E2E1..2]`. Se invierten
`tests/unit/booking-modal-state.test.ts:116-122`, `agenda-pf12.test.tsx:66-82`, `cf-u2-slot-picker-render.test.tsx:123-145`,
`mb2-book.test.tsx:219-224`.

---

## D. Precios (PRC) — M42d `20261127120000_ga_precios_lista_anual` (W0b, sola, solo datos)

### Verificado
- Precios NULL desde M8; prueba Individual 14 en la base y 30 en `PLAN_DEFAULTS`; M41 siembra 15 %, $149.000, oferta prendida en
  Consultorio y Clínica sin fechas, `annualPublic = false`.
- Rastro de Plataforma: `updatePlanPrice` (`lib/platform-billing.ts:476-507`) → `schedulePlanPriceInTx`
  (`lib/saas-billing-internal.ts:1004-1038`): fila en `SaasPlanPriceChange` (precio anterior, vigencia desde la medianoche AR,
  `appliedAt` ahora) + UPDATE de `SaasPlanConfig` + audit `platform.billing.plan_price` (`:495-501`). Oferta/días:
  `updateOffer` (`lib/platform-offer.ts:118-158`) → `scheduleOfferChangeInTx` (`lib/saas-offer-internal.ts:151-205`): INSERT
  SQL crudo con NULL explícitos + `previous` con `offerValueJson` (`saas-offer-logic.ts:137-140`) + audit `platform.offer.change`.
  Audit sin usuario: `platform: { actorHomeTenantId }` (`lib/audit.ts:228-231`), el visor muestra «Script o cron».
- Con `SAAS_BILLING_MODE=off`, `runSaasBilling` sale antes de hacer nada (`saas-billing-internal.ts:1578`): sin cargos ni mails.
- Mail «Nuevo precio del plan» cubre cambios de los últimos 40 días (NULL cuenta como distinto, `:1506, 1849-1902`): si BIL
  prende el cobro dentro de 40 días, sale con fecha pasada (paridad con la carga manual; D-PRC-3: lo decide BIL).
- Hallazgo aparte para AUDIT: con `off` no corre la etapa 1 del cron que aplica precios programados a futuro.
- Cache: si M42d corre antes del build, el catálogo y la oferta se regeneran; si corre después, hasta 1-2 h de «Consultá».

### SQL (idempotente; `BEGIN; SET LOCAL lock_timeout='5s'`; bloquea `SaasOfferConfig` y después las filas de `SaasPlanConfig`)
1. Precios INDIVIDUAL 2990000, CONSULTORIO 7990000, CLINICA 13990000 (LIBRE no): solo donde `priceCents IS NULL` y sin cambio
   pendiente de ese plan → UPDATE `SaasPlanConfig` + INSERT `SaasPlanPriceChange` (`id='m42d_price_<plan>'`, anterior NULL, nota
   «Precio de lista inicial (M42d, decisión de Martin del 24-nov)») + INSERT `PlatformAuditEvent` (`platform.billing.plan_price`,
   payload de la action + `source:'M42d'`, `idempotencyKey='m42d:'||id`, `ON CONFLICT DO NOTHING`).
2. `TRIAL_DAYS` de Individual de 14 a 30 (solo si hoy es 14 y sin historial): fila con `previous='{"plan":"INDIVIDUAL","trialDays":14}'`
   y NULL en el resto, más audit.
3. `LAUNCH_OFFER` con fechas: desde el día AR en que corre hasta **2027-03-31** (decisión 6 de Martin), solo si hoy no tiene
   fechas y sin historial; `previous` con `jsonb_build_object` de la fila anterior.
4. `ANNUAL_PUBLIC = true` (último): solo si hoy es false, sin historial y con los tres precios cargados.
No se escriben filas para el 15 % ni el Sitio (ya son la siembra de M41).

### Prechecks
`PENDING_MIGRATIONS` con sha256 y constantes exportadas (precios, días, fecha de fin) que el test compara contra el SQL.
`pre.M42d.{lastMigration (gate), targets, prices (info), pending (aviso), trial (info), audience (info: consultorios activos por
plan sin precio a medida que verían el precio y recibirían el mail)}`; `post.M42d.{prices, offer, trial, audit, noPending}`.

### Tests
`tests/unit/ga-prc-precheck.test.ts` `[GA-PRC-PRE1..4]`; `tests/integration/ga-prc-mig.test.ts` `[GA-PRC-MIG1..9]` (valores e
historial con la forma de la action, audit, re-correr no suma filas, no pisa un precio cargado / pendiente / historial previo,
lecturas reales: `getPublicOffer` → «anual», 25.415 / 67.915 / 118.915 por mes y 304.980 / 814.980 / 1.426.980 por año; con `off`,
ni cargos ni mails). Se actualizan en la misma sesión: `pl-m8.test.ts:175-188`, `saas-billing-cron.test.ts:198-208` (pasar a
LIBRE), `saas-plan-change.test.ts:154`, `ga-c6-mig.test.ts:116-121, 151-159`, `ga-c6-precheck.test.ts:131`,
`inf-prod-precheck.test.ts:101, 354-361`, `tests/unit/ga-c6-precheck.test.ts:52-58`.

---

## E. Legales para publicar el pago anual (LEGC)

Decisión 7 de Martin: página `/condiciones` (en `app/(marketing)`, del registro `lib/marketing/routes.ts`): precios finales
(leídos del catálogo, sin IVA discriminado, D-GA-1), prueba gratis, oferta lanzamiento con su vigencia (de la oferta pública),
pago anual (hasta BIL se coordina con el equipo), cómo se cancela y el derecho de arrepentimiento (10 días corridos, Ley 24.240
art. 34 / Res. 424/2020; revisa el abogado). En el pie de la web (`components/marketing/site-footer.tsx` y el pie de la landing),
links visibles «Botón de arrepentimiento» y «Darme de baja» que llevan a `/contacto?motivo=arrepentimiento` y
`/contacto?motivo=baja`: el ticket entra con tema `WITHDRAWAL` / `CANCELLATION` (CHECK de M42c) y el acuse dice el número de
pedido. Sin claims inventados (guard `public-claims`). Tests `[GA-LEGC-*]`. Pregunta nueva para el abogado en
`.docs/LEGALES-ABOGADO.md`.
