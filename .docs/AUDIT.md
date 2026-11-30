# KineSoft — Auditoría de estado (checklist de severidad vivo)

> **Qué es este documento.** La fuente única de verdad de "¿qué sigue abierto?" para KineSoft,
> siguiendo el proceso E1-E2 y el meta-modelo de documentación del
> [ENGINEERING-MANUAL.md](ENGINEERING-MANUAL.md) (Parte 5). Cada finding tiene severidad
> verificable, un estado (ABIERTO/CERRADO) y una sesión del [ROADMAP.md](ROADMAP.md) que lo
> resuelve. Es un documento **vivo**: se actualiza el estado a medida que cada sesión cierra.
>
> **Metodología.** Auditoría E1 (documental) + E2 (sweep verificado en código) corrida el
> 2026-07-22 sobre 9 áreas del baseline, con verificación adversarial de cada finding
> crítico/alto (se refutó lo que no resistió lectura del código real). 24 findings confirmados,
> 63 menores, 2 refutados. El código es el árbitro: donde un doc decía una cosa y el código otra,
> mandó el código.
>
> **Estado global:** MVP funcional, desplegado (desde el reset del 29/30-oct prod está **viva con un cliente**: datos reales, sin reset posible). El núcleo (auth/tenancy, flujo de
> booking, visibilidad de pacientes, billing de copago, webhook MP) está **genuinamente sólido**
> (ver §Inventario de preservar). Los gaps de abajo son la distancia entre "anda para mi hermano"
> y "SaaS vendible a consultorios".

## Estado de ejecución

**Ronda 1 — Ola 1 (2026-07-23):** cerrada la tanda de fixes de código sin migraciones (bugs QA de
agenda + barrido de timezone + login + boundaries + CI capa-1). Gate: `tsc` ✅ · `next build` ✅ ·
`vitest` 16/16 ✅. QA manual pendiente del dueño en [QA.md](QA.md).

- 🟢 **Cerrados:** timeline-oncreate-wrong-day-hour, agenda-client-emptyslot-sethours,
  turnos-fuera-de-horario-o-media-hora-no-visibles, statustag-no-exhaustivo, statustag-label-drift,
  public-booking-slots-host-tz, public-booking-wizard-today-utc, public-slots-ratelimit-vacio,
  suggest-next-free-slot-host-tz, getdaycounts-utc-slice, booking-overlap-race-no-cas-no-unique,
  conflict-findfirst-sin-orderby, seguimiento-today-bucket-and-display, search-booking-toLocale-no-tz,
  portal-session-date-no-tz, dashboard-buckets-utc, mini-calendar-days-getdate-utc,
  dashboard-page-getmonth-utc, mini-calendar-today-browser-tz, notifications-bell-no-tz,
  pacientes-lastvisit-no-tz, session-detail-no-tz, ics-export-week-window-host-tz,
  login-sin-feedback-error, sin-error-loading-boundaries, sin-not-found-403-custom (404; 403 diferido),
  no-ci-triple-gate.
- 🟡 **Parcial:** no-test-suite / c2-no-tests-ci (solo capa-1 sobre datetime-ar+format; suite
  completa = Ola 2.1) · formateadores-moneda-duplicados (solo agenda; resto = Ola 2.0) ·
  batch-create-overlap-race-and-no-rls (idempotencia ✅; parte RLS = Ola 2.2) ·
  plan-startdate-utc-midnight (diagnosis.ts ✅; plan-templates.ts + patients.ts = próxima ronda).
**Ronda 2 — Olas A3+A4 (2026-07-23):** Fase A **completa**. Gate: `tsc` ✅ · `next build` ✅ ·
`vitest` 19/19 ✅. Migración `payment_expected_amount_and_delete_restrict` aplicada al Docker local.
QA manual pendiente del dueño en [QA.md](QA.md) (los de pago requieren sandbox de MP).

- 🟢 **Cerrados:** c3-payment-amount, booking-hard-delete-payment-cascade (crítica),
  mp-webhook-idempotency-check-outside-tx, checkout-practitionerid-sin-validar,
  patient-hard-delete-cascades-hc (gate de rol), program-session-hard-delete (gate),
  session-totalsessions-read-modify-write, coverage-sin-schema-zod, money-input-sin-parser-ar,
  plan-startdate-utc-midnight (las 3 instancias: diagnosis, patients, plan-templates + ProgramCreate),
  sin-headers-seguridad-csp (CSP en Report-Only), serveractions-allowedorigins-localhost,
  m2-silent-catches, audit-fire-and-forget, password-sin-complejidad, invitation-token-en-claro.
- 🟡 **Parcial / listo-para-activar:** m1-sentry-no-wired / sentry-no-cableado (shim no-op cableado en
  `lib/observability.ts`; activación = instalar `@sentry/nextjs` + `SENTRY_DSN`, bucket C) · CSP
  (Report-Only; activar como bloqueante tras 2 semanas sin violaciones propias).
- 🔴 **Diferido menor:** booking-paid-toggles-no-optimistic-lock. **Próxima fase (B):** todo Etapa 2
  (ver [ROADMAP.md](ROADMAP.md) + [FASE-B-PLAN.md](historico/FASE-B-PLAN.md)).

**Ronda 3 — Fase B, olas B0+B1 (2026-07-24):** splits + tests. Gate: `tsc` ✅ · `next build` ✅ ·
`vitest` 35/35 ✅. Sin migración (cero-cambio conductual).

- 🟢 **Cerrados:** h2-oversized-components + deuda-archivos-grandes (los 4 archivos gigantes troceados:
  configuracion-client 1636→52, patient-profile 2341→181, agenda-client 2180→338, diagnostico-screen
  1627→231; sub-componentes en módulos por feature) · formateadores-moneda-duplicados (consolidados en
  `formatARS`; `Money`/`fmtMoney` que eran componentes se preservaron) · provider-value-inline-bulk-select
  (no reapareció en el split). **B1:** `resolveBookingCopagoCents` extraído a `lib/copago.ts` puro +
  test (cierra el test de copago diferido de Fase A); `agenda-utils.ts` puro + test de `layoutBookings`
  (**helper y tests eliminados en la Ronda 9**, cuando el timeline dejó de calcular grupos de solape);
  fábrica de tenant efímero en `tests/helpers/tenant-factory.ts` (lista para capa 3).
- 🔴 **Próxima (gated en el rol sin BYPASSRLS que arma el dueño):** B2 RLS wholesale, B3 multi-profesional,
  B4 realtime — ver [FASE-B-PLAN.md](historico/FASE-B-PLAN.md). Diferido menor: test de `diagnosis-engine`
  (puro, listo para cuando se retome Etapa 3).

**Ronda 4 — Wave features + RLS local (2026-08-02):** Gate: `tsc` 0 · `next build` 0 · `vitest`
39/39 (+4 RLS). Todo en **local Docker** (sin tocar prod).
- 🟢 **B2b RLS activado en local:** rol `kinesoft_app` (sin BYPASSRLS) creado, `.env.local` apuntando
  la app a ese rol (`DIRECT_URL`=owner para migraciones + canal service); test de aislamiento
  `rls-isolation` en verde (cross-tenant INSERT rechazado por WITH CHECK). **Prod sigue en BYPASSRLS**
  hasta que el dueño corra `prisma/roles.supabase.sql` + flip de env en Supabase. `rls-bypassed-by-superuser-role`
  y `runwithrls-solo-en-2-modulos` → cerrados en código; el flip prod es bucket C.
- 🟢 **Features:** color por servicio (16 pastel, `Service.color`, barra de la card de agenda);
  agenda día = 5 columnas full-width + wrap (tope 10) + "+N" con expansión (**reemplazado por el layout
  en flujo de la Ronda 9**); mini-diagnóstico por turno
  (`Booking.title/description`, default a nivel paciente `Patient.diagnosisTitle/diagnosisNote` con
  propagación); modales de carga (paciente/turno/servicio/plan) → **drawers**; preview de últimos 2
  turnos en el drawer; animaciones framer-motion (sidebar, ruta, agenda vista/día, tabs del perfil,
  stagger de pacientes) + pulido del dashboard (count-up, chart animado, dropdowns, PinKpiModal→primitivo).
- Migración local aplicada: `20260802220514_wave_service_color_booking_title_patient_diagnosis` (aditiva).

**Ronda 5 — Wave agenda/portal/compartir + QA fixes (2026-08-02):** Gate: `tsc` 0 · `next build` 0 ·
`vitest` 39/39 (+4 RLS). Local Docker (migración aislada del enum `PATIENT_SHARED`; prod intacta).
- 🟢 **QA fixes wave 1:** autocomplete del navegador desactivado en el patient-picker (pisaba nuestro
  typeahead); card de agenda ahora muestra `title || description` (antes solo `title` → quedaba vacía si
  el diagnóstico se cargó en descripción).
- 🟢 **Features:** leyenda de colores de servicio en la agenda + "filtro" de resaltado (lift sutil,
  single-select, sin IA; `serviceId` threadeado al DTO); campos Diagnóstico+descripción en el portal
  público de turnos; notificación al profesional cuando le comparten un paciente (`setPatientShares` →
  `notify(PATIENT_SHARED)`); "Compartir turno" en el booking-drawer (link `wa.me` + recordatorio
  imprimible/PDF client-side, sin lib).
- 🔴 **Diferido (tracked):** 2(b) ejercicios+multimedia en portal, 2(c) export PDF/JPEG completo con
  links, envío por email/WhatsApp-API (**bucket C** — falta sumar entrada WhatsApp a EXTERNAL-CONFIG).
  Gap: la landing publicita WhatsApp sin implementación (alinear cuando (d) esté real).

**Ronda 6 — QA fixes: turnos que se pisaban + confirmación mismo-día + autofill (2026-08-02):** Gate:
`tsc` 0 · `next build` 0 · `vitest` 45/45 (+6 nuevos de `patientDayStatus`). Local Docker, sin migraciones.
- 🟢 **Pérdida de datos (crítico funcional) CERRADO:** la `idempotencyKey` determinística
  (`tenant:prof:slot:paciente` + upsert) sobrescribía silenciosamente un turno existente al re-bookear
  el mismo paciente en el mismo instante. Reemplazada por **key del cliente** (`crypto.randomUUID()` por
  instancia del modal, fallback random) en `createBooking` y `createBookingsBatch`. Repro DB confirma:
  misma key → dedup; keys distintas → filas distintas.
- 🟢 **Guard de paciente (nuevo):** `createBooking` bloquea el solape con el propio turno del paciente
  (cualquier profesional, con look-back de 240min para cruces de medianoche AR) y pide **confirmación
  suave** para un 2º turno el mismo día (helper puro testeable `patientDayStatus` en `lib/booking-capacity.ts`).
  El guard excluye la propia fila por `idempotencyKey` → un reintento idempotente no se auto-bloquea.
- 🟢 **Autofill de Chrome** (sugería el email de la cuenta Google sobre el typeahead de paciente):
  `autoComplete="new-password"` + aria/opt-outs en `patient-picker` y 4 typeahead más (search-bar,
  diagnóstico-wizard, assign-plan, command-palette).
- 🟢 **CERRADO · `booking-same-patient-slot-toctou` (era el residual del review, bajo):** el guard de app
  es best-effort (TOCTOU); ahora tiene **backstop race-free a nivel DB**. Migración aislada
  `20260803002623_booking_patient_slot_active_unique`: índice único parcial
  `CREATE UNIQUE INDEX ... ON "Booking" ("tenantId","patientId","scheduledFor") WHERE "patientId" IS NOT NULL AND status <> 'CANCELLED'`.
  Dos submits genuinamente concurrentes al mismo slot → uno gana el INSERT, el otro recibe `P2002`,
  manejado en **todos** los paths de escritura → mensaje de solape amable: `createBooking`
  (`e.meta.target` = `["tenantId","patientId","scheduledFor"]`), `updateBooking` (reprogramar sobre slot
  propio, `.catch` P2002), `createBookingsBatch` (skip existente), portal `submitPublicBooking`
  ("Ya tenés un turno reservado en ese horario"). Respeta el predicado parcial: guests (patientId null) y
  turnos CANCELLED no colisionan (se puede re-bookear un slot liberado). Verificado por repro DB. NOTA
  Prisma: el índice parcial no se expresa en el schema (5.22) y se maneja solo por la migración; probado
  que un `migrate dev` posterior NO lo dropea (genera migración vacía, sin drift).

**Ronda 7 — Wave "Plataforma" (superadmin) + CRUD del catálogo de ejercicios (2026-08-02):**
Gate del backend: `tsc` 0 · `next build` 0 · guard verde · prueba RLS OK. Local Docker, prod intacta.
- 🟢 **Fundación (4 migraciones aisladas):** `UserProfile.isPlatformAdmin`; `TagKind += MUSCLE_GROUP, DISCIPLINE`
  (aislada); `Exercise` reps/sets **opcionales** + `durationSeconds` + `archivedAt` (soft-delete);
  `ExerciseMedia` (1:N) + `ExerciseArticle` (1:1) con RLS `ENABLE/FORCE` + `SELECT USING(true)` **sin write**
  (rol app lee, solo el canal service escribe — verificado: `INSERT` global denegado por RLS).
- 🟢 **Identidad superadmin:** `Actor.isPlatformAdmin` + `requireSuperAdmin()`/`ForbiddenError` (lib/session.ts);
  script `scripts/set-platform-admin.ts`. Cierra el gap `sin-panel-owner` (parcial: falta la UI + cross-tenant).
- 🟢 **Backend CRUD (canal `prismaService` BYPASSRLS + `requireSuperAdmin`):** `lib/exercises-admin.ts`
  (create/update/archive/restore/hardDelete-guardado + upsertArticle), `lib/tags-admin.ts`
  (create/rename/delete + counts), `lib/exercise-media.ts` (upload Supabase bucket `exercise-media` + YouTube
  nocookie + signed URLs + stub local), `lib/catalog-tags.ts` (helpers). Zod en `lib/validation.ts`.
- 🟢 **Tags estructurados:** backfill de 73 ejercicios (135 links; free-text→MUSCLE_GROUP/EQUIPMENT), seed
  actualizado, ambos paths de create linkean tags, facets/filtros de /biblioteca leen tags, columnas
  free-text conservadas (denormalizadas para las cards). Blindaje nullable de reps/sets en ~8 sitios.
- 🟢 **UI (Fase D) COMPLETA:** sidebar "Plataforma" (solo superadmin, threadeado layout→app-shell→sidebar) +
  guard `app/(app)/plataforma/layout.tsx`; `plataforma/ejercicios` (lista + drawer editor con Común/Pro,
  reps/tiempo opcional, tags, media manager + article editor) y `plataforma/tags` (CRUD de categorías por
  kind); lector `app/(app)/biblioteca/[slug]` (blogpost: header + media grid + markdown seguro
  `components/ui/markdown.tsx`, sin HTML crudo) + botón "Ejercicio completo" y display reps/tiempo opcional
  en biblioteca-client. Fan-out: 3 agentes (media/article, tag-admin, lector) con contratos exactos.
- 🟢 **Review adversarial (Fase E):** 4 dimensiones × verify; **seguridad/RLS/authz LIMPIA** (sin holes).
  5 hallazgos confirmados (0 refutados) **todos corregidos**: (HIGH) `updateGlobalExercise` no podía LIMPIAR
  reps/tiempo — cliente ahora manda `null`, schema `optionalCount` preserva null (verificado con zod);
  (MEDIUM) el drawer no refrescaba media/artículo tras mutar — callback `onChanged`→refetch de `full`;
  (LOW×3) duración `<60s` mostraba "0 min" en lector + "×" pelado en el picker de sesión (guards de null +
  fallback a segundos). Gate: `tsc` 0 · `next build` 0 · `vitest` 45/45 · guard verde.
- 🔴 **PENDIENTE (dueño, prod, al cierre de sesiones):** aplicar migraciones + `set-platform-admin` (vos +
  cliente) + confirmar `prismaService`→`kinesoft_service` (BYPASSRLS). QA manual del panel. Diferidos de la
  wave: dropear columnas free-text; owner-panel completo (tickets/impersonación/multi-tenant); planes/
  ejercicios-en-turno; billing.

**Ronda 8 — Tabla admin del catálogo + edit-in-place + fix de hidratación (2026-08-03):** Gate: `tsc` 0 ·
`next build` 0 · `vitest` 45/45 · guard verde. Local Docker, prod la aplica el dueño al cierre.
- 🟢 **Tabla de Plataforma → Ejercicios:** `listGlobalExercisesForAdmin` pasó de "traer todo" a
  `{rows,total}` con search + filtros (tipo/plan/dificultad/archivados + tags por kind, AND entre kinds) +
  sort por columna + `skip/take` (primer paginado offset del repo, `Promise.all(findMany,count)`).
  Cliente: toolbar con búsqueda debounced y multiselects (`tag-filter-menu.tsx`), headers sortables, chips
  agrupados, **acciones inline** (toggle Común↔Pro, archivar/restaurar) y pager con tamaño configurable.
- 🟢 **Preferencias por usuario:** columna `UserPreferences.catalogPrefs Json?` (migración
  `user_prefs_catalog`) + `sanitizeCatalogPrefs` (coerción total: blob hostil/viejo → defaults, verificado).
  La URL manda; sin params se restaura la vista guardada. Round-trip verificado contra la DB.
- 🟢 **Edit-in-place:** `ExerciseDrawer` extraído a `components/plataforma/exercise-drawer.tsx`; biblioteca
  y terapia-manual pasan `isPlatformAdmin` (leído del actor en el Server Component) y un superadmin que
  clickea una card **del catálogo global** edita ahí mismo (privadas del tenant → detalle read-only; el
  drawer además tiene estado explícito "no pertenece al catálogo global"). Drawer cargado con
  `next/dynamic` → `/biblioteca` bajó de 160 kB a **153 kB** para los no-admin.
- 🟢 **Hidratación (Planes/seguimiento) CERRADO:** `session-detail.tsx` formateaba la fecha en el cliente
  sin `hour12` → el "a. m." con espacio U+202F difería entre el ICU de Node y el del browser. Ahora se
  formatea en el server (`scheduledLabel`) y el preset `longDateTime` de `lib/format.ts` fija `hour12:false`
  (alineado con el resto de la app, que ya usaba 24h).
- 🟢 **Review adversarial:** 16 hallazgos confirmados (6 distintos, el resto duplicados entre dimensiones),
  **todos corregidos**: (HIGH) closure obsoleto en el debounce de búsqueda que resucitaba filtros recién
  limpiados y los persistía; (MED) input de búsqueda desincronizado con Back/Forward; (MED) el multiselect
  de tags perdía la selección previa al clickear rápido (ahora estado optimista local); (LOW) página fuera
  de rango mostraba "catálogo vacío" (ahora auto-clamp al último page con filas); (LOW) `?muscle=a&muscle=b`
  tiraba 500 (`csv` tolera arrays); (LOW) sort sin desempate único podía duplicar/ocultar filas homónimas al
  paginar (ahora `{id:"asc"}` en todos los órdenes, verificado con dos ejercicios del mismo nombre).
- 🟡 **Aceptado por diseño:** volver con el botón Back a la URL sin parámetros re-muestra la vista guardada
  (es la persistencia pedida, no un bug).

**Ronda 9 — Agenda: refactor del timeline a layout en flujo + anchos de drawers (2026-08-03):** Local
Docker, sin migraciones.
- 🟢 **Timeline reescrito:** `components/agenda/views/timeline-view.tsx` pasó de posicionamiento
  **absoluto** (`top` = hora×56px, ancho = % del strip repartido por grupos de solape) a **layout en
  flujo**: una fila por hora que **crece con su contenido**, cards en flex-wrap con
  `flexBasis: calc((100% - 32px) / 5)`, `minWidth 186` / `maxWidth 280`, `flexGrow 0`. Cierra tres
  síntomas de QA a la vez: cards que se cruzaban entre franjas horarias, filas que no crecían al
  acumularse turnos, y cards estiradas a lo ancho cuando la hora tenía 1-2 turnos. Hasta 5 por fila; el
  texto **trunca con ellipsis + tooltip** en vez de ensanchar la card. "+N más" por hora (límite 10).
- 🟢 **Código muerto eliminado:** `layoutBookings` + el tipo `BookingLayout` borrados de
  `components/agenda/agenda-utils.ts` (el nuevo timeline no calcula grupos de solape, así que ya no se
  usan) junto con sus **3 tests** en `tests/unit/agenda-utils.test.ts`.
- 🟢 **Anchos de drawers** (había scroll lateral): `components/ui/drawer.tsx` default 420→**480**;
  `components/agenda/booking-modal.tsx` 460→**580** (para que los avisos de sobreturno / 2º turno el
  mismo día entren sin scrollear); `components/plataforma/exercise-drawer.tsx` 480→**600**;
  `components/patients/new-patient-button.tsx` 480→**560**; `components/patients/profile/hero.tsx`
  520→**560**.
- Gate: `tsc` 0 · `next build` 0 · `vitest` **42/42** (bajaron 3 por los tests borrados, no por
  regresión) · guard verde.

> **Nota — conteo de tests vigente (2026-08-03).** Las líneas de gate de las Rondas 4-8 (`39/39`,
> `45/45`) eran correctas **en su momento**; no se reescriben. El conteo real de hoy es **42 unit + 4
> integration (RLS)**: `booking-capacity` 10, `agenda-utils` 4, `copago` 9, `datetime-ar` 10, `format` 9.
> La caída 45→42 es exactamente la eliminación de los 3 tests de `layoutBookings` en la Ronda 9 (código
> borrado), no una pérdida de cobertura. El integration (`tests/integration/rls-isolation.test.ts`) corre
> aparte con `npm run test:integration` (`RLS_IT=1`), por eso no entra en el `42/42` de `npm test`.

**Ronda 10 — Feedback del cliente: agenda 30 min + batch con preflight + solape confirmable (2026-08-16):**
Gate: `tsc` 0 · `next build` 0 · `vitest` 54/54 · guard verde. Local Docker; prod la aplica el dueño
(ver [MIGRACIONES-RUNBOOK.md](MIGRACIONES-RUNBOOK.md)).
- 🟢 **Agenda con granularidad configurable:** `Tenant.agendaSlotMinutes` (30|60, migración
  `20260816014954`) editable en Configuración → "Horario del consultorio". Helpers puros nuevos en
  `agenda-utils.ts` (`buildSlots`/`slotLabel`/`slotOf`/`coveredSlots`) + `toARMinutes` en `datetime-ar.ts`
  (minutos exactos: `toARHour()*60` perdía precisión, 08:20 → 499.99…). **12 tests capa-1 nuevos**
  (reemplazan a los de `layoutBookings` borrados en la Ronda 9). Día y Semana comparten el grid; se
  corrigió que la Semana usaba `Math.round` (un 13:30 caía en la fila de las **14**, contradiciendo al Día).
- 🟢 **5 hallazgos del review interrumpido de la Ronda 9, cerrados:** duración que el ellipsis se comía
  (ahora va primero y en el tooltip), turnos largos que dejaban ver "libres" las franjas siguientes (hint
  «· continúa X»), franja invisible de creación (acotada a `CARD_MAX`), gutter de la hora que era zona
  muerta (ahora crea), y turnos fuera de banda que competían por el "+N" (ahora filas propias
  "Antes/Después del horario").
- 🟢 **Batch multi-turno con preflight:** `createBookingsBatch` gana `dryRun`/`allowOverbooking` y devuelve
  `BatchOutcome` (por fecha: `libre`/`sobreturno`/`duplicado`). El modal avisa **antes** de crear y ofrece
  «Crear todos» / «Crear solo los libres». Los forzados se tagean `[SOBRETURNO]` (paridad con el single) y
  los P2002 del índice se reportan como "ya existían" en vez de "omitidos por conflicto" mudos. Una sola
  query para todo el rango (antes 2 por slot). Ahora también mira el solape del **propio paciente**.
- 🟢 **Solape del paciente confirmable:** el bloqueo duro pasa a prompt («dos servicios en paralelo es
  normal»); el **instante exacto** queda como error terminal con texto accionable ("movelo unos minutos"),
  porque el índice único lo rechaza siempre. Los dos flags (`allowPatientOverlap`/`allowSamePatientDay`) son
  independientes — antes confirmar "mismo día" salteaba también la regla de solape. Todos los avisos hacen
  `scrollIntoView` (renderean debajo del formulario en un drawer con scroll).
- 🟢 **CI:** se agregó el paso `npm run guard:isolation` al workflow. El guard existía y se corría a mano —
  cierra de verdad `no-static-security-guard`, que el checklist §2 daba por abierto con razón.
- 🟢 **Docs unificados:** eliminado el árbol duplicado `docs/` (congelado en Ronda 3; recuperable del
  historial) y `roadmap.md` → `ROADMAP.md` registrado con `git mv` (10 links lo esperaban; rompía en hosts
  case-sensitive). Rondas 3-9 documentadas en QA.md, ROADMAP con marcadores de avance reales,
  ARCHITECTURE/SECURITY al día (RLS ya no "inerte", tier superadmin), EXTERNAL-CONFIG con WhatsApp
  (bucket C, **pendiente del dueño**) y el bucket `exercise-media`.
- 🟢 **Review adversarial:** 2 hallazgos confirmados (5 refutados), ambos corregidos: (MED) el prompt de
  solape se ofrecía también para el instante exacto, que la DB nunca acepta → la confirmación no "pegaba";
  (LOW) en Semana a 30 min un turno de 45/60 min tapaba y robaba los clicks del chip de la media hora
  siguiente → el span ahora se corta antes de la siguiente celda ocupada.

**Ronda 11 — Auditoría pre-producción + Bloque A0 (2026-09-23 / 2026-09-29):**
Auditoría completa de solo lectura (14 auditores + 181 votos de verificación adversarial + crítico de
completitud + 3 áreas extra): 161 hallazgos, deduplicados en ~45 grupos. El trabajo pendiente se reorganizó en
**bloques por urgencia** (ver [ROADMAP.md §Plan vigente](ROADMAP.md)). El detalle completo (file:line, votos,
diseño de Planes) está en el plan del 23-sep, referenciado desde el ROADMAP.

- **Altos de la auditoría (Bloque A)** — estado al 30-sep-2026 (detalle y evidencia en §Ronda 12):
  - 🟢 **H1** `deleteBooking` borraba en duro turnos con copago cobrado a mano u OS confirmada (el guard solo
    miraba el `Payment` de MP). Cerrado en A2a-S06.
  - 🟢 **H2** editar paciente descartaba Plan / N° de afiliado y, con OS "Otra", borraba `Coverage.copagoCents`
    en cada guardado. Cerrado en A2a-S08.
  - 🟢 **H3** "Cerrar sesión" en Seguimiento descartaba EVA/notas no guardadas. Cerrado en A2a-S03.
  - 🟢 **H4** la reserva pública con DNI ajeno escribía el email del atacante en la ficha (takeover del
    portal). Cerrado en A2b-S-pub.
  - 🟢 **H5** el signup auto-confirmaba cualquier email (`admin.createUser({ email_confirm: true })`) y rompía
    el gate `email_confirmed_at` del portal. Cerrado en A3c-S-signup: signup con email verificado y el tenant
    se crea recién en `/onboarding`. Evidencia en §Ronda 12. Desde IAM-2c (Ronda 21) el signup ya no usa
    `auth.signUp`: `admin.generateLink(signup)` + mail propio (`lib/auth.ts:114`).
  - 🟢 **H6** los Preview de Vercel aplicaban migraciones en la DB de prod: cerrado en código en A0b (ver
    abajo); falta el staging aislado (A0d, dueño).
- 🟢 **A0b `ops-hardening` (2026-09-29):**
  - `vercel.json` → `node scripts/vercel-build.mjs`: `prisma migrate deploy` **solo** con
    `VERCEL_ENV=production` (verificado: en Preview no migra; en Production migra y corta el build si falla).
  - CI (`ci.yml`) en todas las PR y en push a `main`/`develop`/`feat/**`/`fix/**`.
  - `scripts/lib/assert-safe-target.ts` (+9 tests): `prisma/seed.ts`, `seed-santiago` y `seed-sprint13` son
    **solo locales** (abortan contra un destino remoto); `set-platform-admin`, `backfill-exercise-tags` y
    `create-tenant` exigen `DATABASE_URL` explícita (sin fallback a localhost) y
    `KINESOFT_CONFIRM_PROD=<project ref>` para prod. `create-tenant` normaliza el email y ya no imprime el
    password; `seed-santiago` ya no imprime la pista del password.
  - `prisma/roles.supabase.sql` sin passwords literales: se pasan con `psql -v`, y re-correrlo **rota** los
    passwords (verificado en un Postgres descartable).
  - `package.json`: `db:deploy` (leía el `.env` ambiente) → `db:prod:status|deploy|backup`, que leen solo
    `.env.prod.local` (gitignored).
  - `lib/env.ts`: fail-fast **solo en Production** (`VERCEL_ENV`) para DB/Supabase/`NEXT_PUBLIC_APP_URL` no
    localhost y `MP_WEBHOOK_SECRET` si hay token de MP; aviso por consola si faltan `DATABASE_URL_SERVICE`,
    Upstash o Sentry (+7 tests).
  - Eliminada la ruta huérfana `app/api/booking/checkout/route.ts`.
  - Gate: `tsc` 0 · `next build` 0 · `vitest` 70/70 (+16) en TZ=UTC y TZ=AR · guard verde.
- 🟢 **A1 red de tests + baseline de performance (2026-09-30):**
  - **A1.1:**
    - Harness de integración con las server actions reales y `getActor()` real; solo se mockean la
      cookie/headers, la red de Supabase (y el admin client: ningún test manda mails reales) y el runtime de
      cache de Next.
    - Fábrica de tenant con limpieza ordenada. **Cierra `test-infra-factory-cleanup`**: `Service`, `Patient`,
      `Booking` y `TreatmentProgram` no cascadean desde `Tenant`, así que la limpieza vieja fallaba siempre en
      silencio y dejaba tenants huérfanos.
    - 37 tests de integración: turnos, paciente/cobertura/copago, matriz cross-tenant y el tripwire RLS. Los
      bugs conocidos quedan como `it.fails` con la sesión de A2 que los cierra (contrato en TESTING.md).
    - Job `integration` en CI: Postgres efímero, migraciones desde cero, rol app **y** owner. Simulado en local:
      las 24 migraciones aplican limpias en una base vacía. Unit también en TZ=AR.
  - **A1.2:** baseline en [PERF.md](PERF.md), con contador de queries/tx sobre loaders reales, fixture de volumen
    efímero, `EXPLAIN` automático, presión de pool y reporte de bundle en CI. Solo medición.
  - **Hallazgos nuevos de A1:**
    - (MED, A2-S06) **`p2002-target-null-bajo-rls`**: con RLS aplicada, Postgres no expone qué índice violó un
      INSERT (`meta.target === null`), así que `createBooking` y el batch caen al mensaje genérico en vez del
      accionable. Latente en prod hasta el flip de RLS.
    - (MED, C1) **`session-exercise-count-full-scan`**: el `_count` de ejercicios del perfil agrega la tabla
      `SessionExercise` entera (todos los tenants) con RLS fila por fila: 250-380 ms con 24k filas, y crece con la
      plataforma.
    - Con datos, `runwithrls-interactive-tx-per-read` pasa de (P) a **confirmado**, y el "dashboard ~1 s" se
      **refuta** (era un artefacto de estadísticas vacías).
  - Gate: `tsc` 0 · unit 70/70 (UTC y AR) · integración 37/37 (app) y 33 + 4 skip (owner) · guard ✓ ·
    `next build` ✓.
- ⚠️ **Nota operativa:** `@prisma/client` carga el `.env` del proyecto al importarse, antes de que corra
  cualquier script. Por eso los guards de A0b leen el destino **real** y lo imprimen, en vez de confiar en la
  intención de quien corre el comando.

**Ronda 12 — Bloque A2 + A3a + A3b + A3c (30-sep-2026):** cero pérdida de datos, reserva pública, paridad de
UI, visibilidad, montos, rate-limit, sesión/cookies/identidad, observabilidad, signup verificado y stepper de
alta. **Cierra el Bloque A (A0-A3).** La única migración del bloque es la de A3c
(`20260930120000_tenant_onboarding`); A2, A3a y A3b no tienen. Orden de prod:
[MIGRACIONES-RUNBOOK.md §Deploy del Bloque A](MIGRACIONES-RUNBOOK.md). QA manual:
[QA.md §Bloque A — A2/A3](QA.md). Todos los `it.fails` del contrato A2 dados vuelta (ver
[TESTING.md](TESTING.md)).

Gate final del Bloque A: `tsc` 0 · unit 252/252 en 19 archivos (TZ=UTC y TZ=AR) · guard ✓ · integración
175/175 en 13 archivos (`kinesoft_app`) y 171 + 4 skip (owner) · `next build` ✓ · perf sin regresiones graves
(re-medición en [PERF.md](PERF.md)).

- 🟢 **A2a-S06 · turnos:**
  - **H1:** `deleteBooking` rechaza si `paymentStatus ∈ {PAID, AUTHORIZED, REFUNDED}` o `insurerPaidAt ≠ null`
    ("tiene un cobro registrado (copago u OS): cancelalo…") — `lib/bookings.ts:1046`, mensaje en `:1115`.
  - Toggles de cobro (`setBookingInsurerPaid` `:1191`, `setBookingCopagoPaid` `:1210`) con lock atómico
    (`updatedAt` en el WHERE) y devuelven el `updatedAt` nuevo. Cierra `booking-paid-toggles-no-optimistic-lock`.
  - Paridad de `updateBooking` (`:818`): capacidad al cambiar horario/duración o reactivar un CANCELLED,
    solape del paciente y los mismos flags que `createBooking`.
  - **IDOR de turnos:** `practitionerId ∈ tenant` en create (`:565-595`) y batch (`:1295-1317`); `patientId ∈
    tenant` también en el batch (incluido `dryRun`). El conflicto nombra al profesional del tenant, nunca su
    email (`:82-86`).
  - **Filtración cerrada (encontrada en la sesión):** la `idempotencyKey` es `@unique` global; bajo BYPASSRLS
    una key de OTRO tenant hacía que el upsert pisara el turno ajeno. `createBooking` la rechaza (`:712-720`).
  - **P2002 bajo RLS (`p2002-target-null-bajo-rls`):** `resolveUniqueViolation` (`:234`) resuelve en una tx
    nueva: éxito idempotente si la key existe viva; si no, el mensaje de "exactamente a esa hora". **Era
    prerrequisito del flip de RLS en prod: cerrado.**
  - **Acceso básico = solo ver** en servidor: update/estado/delete/toggles/create/batch rechazan
    (`BASIC_ACCESS_ERROR` `:64`); los guest se operan; `listBookingsInRange` oculta `title`/`description` a
    basic (`:366-372`).
  - **ICS:** `exportBookingsIcs` salió del `"use server"` a `lib/bookings-export-internal.ts:19` (`server-only`);
    la única puerta es `app/api/agenda/export/route.ts:64` (rate-limit + tope de 90 días), y enmascara basic.
  - Drawer de turno: solo lectura para basic, manda solo los campos cambiados, "Cambiar" paciente exige
    elegir, "Cancelar edición" resetea.
- 🟢 **A2a-S08 · paciente/cobertura/copago:**
  - **H2:** `setPatientCoverage` (`lib/patients.ts:1091`) actualiza en el lugar si la OS no cambia; con OS
    distinta el copago propio se borra solo con `resetCopago: true` (`:1168-1169`), que la UI pide con
    `useConfirm` mostrando el monto (`hero.tsx:334-343`).
  - `updatePatient` (`:823`): vaciar opcionales, `notes` ≤ 4000, optimistic lock, audit solo con los nombres de
    los campos (sin PHI). Email normalizado (trim + lowercase) en alta y edición (`lib/validation.ts:25`).
  - Script `scripts/normalize-patient-emails.ts` (dry-run por defecto, `--apply`, `assertSafeTarget`, aborta sin
    BYPASSRLS, reporta colisiones): lo corre el dueño en prod después del deploy.
  - `getPatientBillingPreview(patientId, serviceId?)` (`:1258`) = el resolver real, con la fuente.
  - `sendPatientPortalInvite` (`:1609`) chequea `{ error }` en las dos ramas y exige `full`.
  - **`deletePatient` eliminado** (`lib/patients.ts:996`): solo Archivar.
  - `getPatientBookingsAll` (`:584`) paginado con cursor; "Ver más" en el perfil (antes cortaba en 100 sin aviso).
- 🟢 **A2a-S03 · Seguimiento:**
  - **H3:** `completeSessionFromSeguimiento` (`lib/sessions.ts:462`) en una tx, idempotente (`updateMany … WHERE
    completedAt IS NULL`, `:481`), con EVA/notas del cierre y autocompletado del plan **por conteo**
    (solo ACTIVE/PAUSED → COMPLETED). Notificación post-commit.
  - `session-detail`: borrador subido al padre, `useConfirm`, guard de cambios sin guardar
    (`components/seguimiento/use-unsaved-guard.ts`), errores visibles, notas vaciables.
  - **Heurística ±2 h eliminada:** `rescheduleSession` (`:319`) mueve solo la sesión e informa `bookingOnDay`
    con link a la agenda; rechaza reprogramar una sesión realizada.
  - `listOpenSessions` (`:157`): buckets Vencidas sin cerrar / Hoy / Próximas / Realizadas, día AR, solo ACTIVE y
    solo pacientes `full`. `getSessionDetail` → 404 a basic. `completeSession` muerto de `lib/patients.ts`
    (tenía el bug H3) eliminado.
- 🟢 **A2b-S-pub · reserva pública + webhook MP:**
  - **H4:** `resolvePublicPatient` (`lib/public-booking-internal.ts:122`) matchea solo por DNI normalizado y
    **nunca** modifica una ficha existente (ni completa vacíos); contacto distinto → snapshot
    `guestName/guestEmail/guestPhone` + nota "Reserva online · datos de contacto distintos a la ficha" (`:62`).
  - P2002 familiar (teléfono/email compartido): ficha nueva sin el campo que choca, retry ×2.
  - Key por instancia del wizard `pub:<tenantId>:<uuid>`; key reusada con otros datos → rechazo; un CANCELLED ya
    no revive. `releaseOwnExpiredPublicHold` (`:260`) deja re-reservar el propio slot vencido.
  - Grilla pura en `lib/public-booking-slots.ts` (`buildPublicSlots` `:68`, `checkPublicSlot` `:114`): horario,
    domingo y 1 h de anticipación también en el submit. Cierra en parte `logica-en-use-server-y-cliente`.
  - **Webhook:** `nextPaymentStatus` (`lib/mercadopago.ts:184`: un PAID solo baja a REFUNDED), historial
    `rawPayload.attempts` (redactado, 20), `FOR UPDATE` sobre el turno (`:283`) + retry de P2002, solo
    PENDING → CONFIRMED; un CANCELLED/NO_SHOW/COMPLETED registra el pago y avisa "revisá el reembolso" (`:419-425`).
- 🟢 **A2b-S-ui · paridad de UI:** alta inline sin duplicar ficha; profesional por defecto = filtro → usuario →
  primero; Múltiples turnos aplica "actualizar copago"; preview por servicio con fuente; rama muerta
  `mode="edit"` borrada; turnos-view con lock, rollback del borrado y solo lectura; `Drawer.dirty` +
  `ConfirmDialog` que frena el Esc; toggles "Mostrar cancelados/ausentes" con conteo (`lib/agenda-filters.ts`);
  rótulo "Pendiente de pago" / "· vencida". Cierra `native-confirm-alert`.
- 🟢 **A2b-S-vis · visibilidad de HC + export:** gates `full` en archivos (audit **antes** de firmar), actividad
  y 9 mutaciones de HC; dashboard con acceso resuelto fuera del `unstable_cache` y `Date` rehidratadas; export
  CSV con `archived: exclude|include|only`, audit `patient.export`, escape de fórmulas (`lib/csv.ts:24`) y basic
  enmascarado, movido a `lib/patients-export-internal.ts:33` (`server-only`; única puerta
  `app/api/pacientes/export/route.ts:49`). Decisión: archivar exige `full`. **Enmendada el 29-nov por HF-ARC** (la premisa «OWNER/ADMIN siempre tienen `full`» dejó de valer con PD-13 y PL-1b): archiva `full`, o `admin` con `patients.editAdmin` (`canArchivePatient`, `lib/capabilities.ts:468`); ver [«Ronda GA · hotfix post-deploy»](#ronda-ga-hf).
- 🟢 **A2b-S-cfg · montos + equipo:** `MoneyInput` (`components/ui/money-input.tsx`, string math sin float)
  cierra el copago de $50 bloqueado y el error ×100; audit antes/después en servicios y OS; `removeMember`
  rechaza con conteo si hay turnos futuros o pacientes asignados; `listPractitioners` (`lib/bookings.ts:421`)
  solo membresías aceptadas; tag `practitioners` invalidado.
- 🟢 **Fixes de la revisión de A2:** discriminante de reserva pública **por key** (`isPublicReservation`,
  `lib/booking-capacity.ts:97`: reconoce `pub:<tenant>:<uuid>` y el formato pre-A2; ante la duda retiene);
  `isHoldingCapacity` (`:132`) vence UNPAID **y** FAILED; un guest al que se le asigna paciente pasa a CONFIRMED
  y `BookingUpdate` ya no acepta PENDING.
- 🟢 **A3a-S-rl · rate-limit:** Upstash con try/catch + `AbortSignal.timeout(1500)` (`lib/rate-limit.ts:177`) +
  validación de respuesta + fallback a memoria con log `rate_limit.upstash_fallback` (`:145`) + prefijo
  `rl:<VERCEL_ENV|dev>:` (`:58`) + purga del `Map` (10k claves, `:45`). `clientIp` único (`lib/client-ip.ts`),
  `rateLimitAll`, `hashKeyPart`; límites nuevos en invitaciones, portal invite, `acceptInvite` y login/forgot por
  hash de email; 429 uniforme. Tabla en [SECURITY.md §8](SECURITY.md).
- 🟢 **A3b-S-auth · sesión, cookies, identidad:**
  - El middleware refresca la sesión (`getAll`/`setAll` + `getSession()`, `middleware.ts:69-87`) y marca
    `private, no-store` si hubo Set-Cookie (`:129`); el strip de `x-tenant-*` y el `x-request-id` siguen
    (`:109-119`).
  - Cookies de Supabase httpOnly + secure (prod) + lax (`lib/supabase/cookie-options.ts:23-27`).
  - **Open redirects cerrados:** `safeNext`/`safeNextFromUrl` (`lib/safe-next.ts:29,91`) en sign-in, sign-out,
    google, callback y login (`next=@evil.com` en callback/sign-out era explotable). `isAllowedOrigin` en los 3
    POST de auth (`app/api/auth/sign-in/route.ts:31`).
  - Login con mapa cerrado de códigos de error; Google sin `prompt=consent`/`access_type=offline`; wizard y
    portal por form POST (antes 405).
  - `/auth/confirm` (`verifyOtp`) y cookie `ks_recovery` httpOnly de 15 min firmada HMAC
    (`lib/recovery-cookie.ts:28-49`).
  - **Staff ≠ paciente:** portal (`lib/portal.ts:61-63`), callback (`app/auth/callback/route.ts:62`),
    `createInvitation` (`lib/invitations.ts:148`, solo el propio tenant) y `acceptInvite`
    (`app/invite/[token]/accept-action.ts:64`).
  - **Check-in que pisaba notas:** `submitCheckIn` (`lib/portal.ts:196`) ya no escribe `Patient.notes`: EvaScore +
    notificación al asignado (u OWNER/ADMIN) + audit `portal.checkin`. Portal con email case-insensitive.
  - Invitaciones: re-invitar actualiza datos; el token no se loguea; "Crear mi cuenta para unirme".
- 🟢 **A3b-S-obs · Sentry, CSP, headers, Next:** Next 14.2.18 → **14.2.35** (CVE-2025-29927 bypass de
  middleware, y 56332, 32421, 57822, 55183/55184/67779); `@sentry/nextjs` 11.1.0, **no-op sin `SENTRY_DSN`**
  (`instrumentation.ts:10`), `sendDefaultPii:false` + `beforeSend*` por `redact()`
  (`lib/observability-config.ts:42-51`), sin SDK de cliente; `lib/redact.ts` en logger y Sentry; CSP (sigue
  Report-Only) con report-uri/report-to → Sentry, Google Fonts, youtube-nocookie, form-action Supabase +
  Google (`next.config.mjs:77-96`); HSTS con preload solo en Production (`:113`); `allowedOrigins` sin
  localhost en Production.
- 🟢 **A3c · signup verificado + stepper de alta (cierra H5):**
  - **Signup** (`signUpPractitioner`, `lib/auth.ts:114`): en A3c era `auth.signUp` con
    `emailRedirectTo=<APP_URL>/auth/confirm?next=/onboarding`; **desde IAM-2c** es `admin.generateLink(signup)` +
    mail propio de verificación (ver abajo «Reset»). Las líneas citadas a continuación son de A3c. Se eliminaron
    `admin.createUser({ email_confirm: true })` y la creación de tenant en el signup. Rate-limit 3/10 min por IP
    + 3/h por hash del email (`:82-85`). Un email de paciente con portal recibe la **misma respuesta** sin mail
    ni tenant (anti-oráculo, `:98-104`). Si Supabase devuelve sesión (Confirm email OFF) se loguea
    `signup.confirm_email_disabled` (`:131-133`).
  - **Gate de la app** (`app/(app)/layout.tsx` → `decideAppGate`, `lib/onboarding-logic.ts:100`): sin sesión →
    `/login?next=` (el path sale de `x-pathname`, que setea el middleware en `middleware.ts:123-124`, y pasa por
    `safeNext`); sin membresía → `/onboarding`; OWNER con `Tenant.onboardingCompletedAt == null` → `/onboarding`.
  - **Stepper `/onboarding`, pasos 2-7** (`lib/onboarding.ts`, `lib/onboarding-internal.ts`,
    `components/onboarding/**`): el paso 2 (`saveOnboardingClinic`, `:35`) crea Tenant + Practitioner + OWNER +
    Insurer "Particular" + audit en una tx vía `bootstrapTenant` (`lib/tenant-bootstrap.ts:64`), con slug
    derivado del nombre y estable al re-editar; repetir el paso 2 edita sin duplicar. Los pasos 3-6 reusan
    `setBusinessHours`, servicios, OS e invitaciones. El paso 7 (`completeOnboarding`, `:161`) exige ≥1 servicio
    y es idempotente (`updateMany … onboardingCompletedAt: null`). Una invitación pendiente se ofrece en
    `/onboarding` (`openPendingInvitation`, `:195`).
  - **Unión por invitación (IAM-2b, 14-oct):** el invitado sin cuenta la activa en `/invite/<token>` mismo
    (nombre + contraseña → `activateInvitation`, `lib/invite-activation-internal.ts`: `createUser` confirmado +
    perfil + membresía + profesional con agenda + invitación aceptada con CAS en una tx; compensa con
    `deleteUser`; adopta zombies; «ya tenés cuenta» → login con `next`). Antes iba a `/signup?invite=` y `signUp`
    sobre el usuario que ya había creado `inviteUserByEmail` no mandaba nada (punto 4 del QA). El
    `/signup?invite=` → `/invite` lo redirige IAM-2d.
  - **Reset** (`updatePasswordWithRecoverySession`, `lib/auth.ts:206`): con cookie `ks_recovery` válida del mismo
    usuario no pide la contraseña actual (cookie de un solo uso: se borra tras el éxito); sin cookie exige la
    actual, con 5/10 min por usuario. Desde IAM-2c (14-oct) `sendPasswordReset` y el signup ya no usan
    `resetPasswordForEmail` ni `auth.signUp`: el token sale de `admin.generateLink` (`lib/identity/access-link.ts`)
    y el mail lo manda la app por Resend; `/auth/confirm` es resistente a escáneres (GET no canjea, POST desde
    `/auth/confirm/continuar` con chequeo de origen).
  - `scripts/create-tenant.ts` usa `bootstrapTenant`: ahora crea "Particular". Desde M6 (IAM-1, 14-oct)
    `Practitioner` es único por consultorio y el alta usa un advisory lock por usuario (`OpenOnboardingExistsError`).
  - Tests: unit `onboarding-logic` (13), integración `signup` (10) y `onboarding` (8).
- **Hallazgos nuevos de A2/A3** (clasificados; filas en §2 "Hallazgos 23-sep y A2/A3"):
  - [C0] los write-paths validan practitioner ∈ tenant pero **no membresía aceptada**.
  - [C] el batch no rechaza una `idempotencyKey` de otro tenant (usa `update: {}`, no escribe).
  - [C] TOCTOU de cupo 1 entre chequeo e INSERT (agenda y pública); el pago tardío sobre una reserva vencida
    confirma y avisa sin revalidar el cupo.
  - [C1] `formatARS` no muestra centavos en listados; destildar el copago de una reserva pública la vuelve
    UNPAID y puede quedar vencida (aceptado); /seguimiento pasó de 1 a ~7 queries en 1 tx.
  - [C1 · portal v2] `getPortalPlan` expone `Session.notes` del kine al paciente.
  - [ops] `.env.local` define `NODE_ENV` → `next build` local falla en el prerender (ver TESTING.md).
  - **[A · cerrado 30-sep]** **`signup-confirm-doble-salto`** (hallado al documentar el cierre de A3c): el
    `emailRedirectTo` era `<APP_URL>/auth/confirm?next=/onboarding` y la plantilla pone `next={{ .RedirectTo }}`,
    así que `/auth/confirm` redirigía a sí mismo sin `token_hash` → "link inválido" con la cuenta ya verificada
    (igual en unión por invitación). Fix: `emailRedirectTo = <APP_URL><destino>` y `redirectTo = <APP_URL>/reset`
    (`lib/auth.ts`), más `unwrapConfirmNext` en `/auth/confirm` para links viejos (`lib/safe-next.ts`,
    `app/auth/confirm/route.ts`). Test: `tests/unit/safe-next.test.ts` "unwrapConfirmNext" recorre el link de la
    plantilla.
  - [C0] (A3c) `phone`/`whatsapp`/`publicEmail` del tenant solo se editan en el stepper: faltan en Configuración
    (`updateTenantBasics`).
  - [C] (A3c) un OWNER con el alta sin terminar que además acepta la invitación de otro tenant: en los pasos
    3-6 `getActor` puede elegir el otro tenant. Caso raro.

**Ronda 13 — B-pre: fundaciones de agenda y catálogo (30-sep / 01-oct-2026):** catálogo global, agenda por
profesional × sede, motor de disponibilidad único, capabilities, agenda multi-profesional de Secretaria
(Por profesional, Recepción, candado por día) y modal de turno nuevo. **Código completo; pendiente commit,
deploy y QA de Martin, más el import del catálogo.** ⚠️ **DOS migraciones nuevas:**
`20260930200000_catalog_global` y `20261001090000_agenda_foundations` (orden de prod en
[MIGRACIONES-RUNBOOK.md §2.2](MIGRACIONES-RUNBOOK.md)). Arquitectura en
[ARCHITECTURE.md §Agenda profesional y catálogo](ARCHITECTURE.md) (ADR-003). QA en [QA.md §B-pre](QA.md).

Gate de cierre (01-oct): `tsc` 0 · unit **1156/1156 en 51 archivos** (TZ=UTC y TZ=AR, incluye render tests) ·
guard ✓ · integración **395/395 en 28 archivos** (`kinesoft_app`) y 379 + 16 skip (owner) · `next build` ✓ ·
perf B4.6 en [PERF.md](PERF.md). Las líneas de `lib/bookings.ts` de abajo son del 01-oct; el fixer final seguía
editando el archivo (las marcadas `~`).

- 🟢 **B1 · catálogo global:**
  - Migración `catalog_global`: 6 tablas + 2 enums, punteros nullable `Insurer.payerId`, `Coverage.payerPlanId`,
    `Service.practiceId` (FK SET NULL), RLS **GLOBAL_READONLY** (solo policy SELECT) y PayerPlan split, índices
    parciales de PayerPlan con comentario (`prisma/migrations/20260930200000_catalog_global/migration.sql:1-40`).
  - Guard de aislamiento: parsea **todas** las migraciones y exige el contrato GLOBAL_READONLY
    (`scripts/guard-tenant-isolation.mjs:37,52,84,188-209`). Antes leía solo `20260725120000_rls_policies`.
  - Import `scripts/catalog-import.ts` + `lib/catalog/{normalize,csv,import-core}.ts`: dry-run por defecto, una tx,
    no pisa curado (`lib/catalog/import-core.ts:590`) ni desarchiva, seed create-only, `CatalogImportRun`,
    exige BYPASSRLS. Datos oficiales en `prisma/catalog/` (780 prestadoras SSS RNOS/RNEMP/COSSPRA, 71 planes,
    91 especialidades REFEPS, 70 prácticas PMO/curadas + seed del benchmark; `SOURCES.md` CC BY 4.0).
  - Plataforma → Catálogo (`lib/catalog-admin.ts`): buscar, editar (`curatedAt`), archivar, merge de
    prestadoras/prácticas, promover planes propuestos, importaciones y "Refrescar catálogo" (`:494`).
  - Adopción en el consultorio (`lib/catalog.ts`, `lib/catalog-validate.ts`): Obras sociales del catálogo,
    práctica en el servicio, plan del paciente con "Otro plan…". Ids validados (global o propio, no archivado).
  - **Capabilities** `lib/capabilities.ts:56` + `lib/authz.ts` reemplazan los 6 chequeos de admin copiados.
  - Refactors sin cambio de comportamiento: `lib/booking-schedule.ts` (S07, hoy oráculo congelado), modal y
    drawer partidos en carpetas, `agenda-toolbar`, `grid/booking-card`.
- 🟢 **B2 · M-agenda + motor + APIs de configuración:**
  - Migración `agenda_foundations`: Location, PractitionerSchedule, ScheduleException, TimeBlock,
    PractitionerService, PractitionerPayer, PractitionerSpecialty, Booking expand, `UserPreferences.agendaPrefs`,
    RLS + CHECKs + índices parciales, **backfill idempotente** con `SET LOCAL row_security = off`
    (`prisma/migrations/20261001090000_agenda_foundations/migration.sql:353-487`), incluido el paso 3b
    (`:427-449`).
  - Motor puro `lib/availability/*` con paridad contra el turnero y el suggest viejos; loader único
    `lib/availability-loader.ts` (dos canales, `where tenantId`, fallback, `NO_LOCATION_ID`).
  - APIs `lib/locations.ts`, `lib/practitioner-schedule.ts` (+ `lib/schedule-validate.ts`),
    `lib/practitioner-services.ts`, `lib/practitioner-payers.ts`, `lib/time-blocks.ts`; altas que nacen con sede,
    franjas, PS y PP (`lib/agenda-defaults.ts`); `setBusinessHours` sincroniza la plantilla por defecto.
  - **Bug de reloj cerrado:** `toARMinutes`/`toARHour` devolvían 1440/24 a la medianoche AR
    (`lib/datetime-ar.ts:77-83`, `% 24`).
- 🟢 **B3 · motor conectado:**
  - `lib/bookings.ts` sobre el motor: el suggest ve turnos en curso (240 min atrás) y bloqueos; avisos blandos
    `blocked`/`outOfHours` forzables; batch con `frequency` y `count` validado con zod (antes NaN reventaba);
    escribe `isOverbooked` (+ prefijo), `locationId`, telemedicina; PS deshabilitado → rechazo
    (`SERVICE_DISABLED_ERROR`, `:313`).
  - **`cupo-1-toctou` cerrado en agenda y turnero:** lock de cupo por (profesional, servicio, día AR) dentro de
    la tx que cuenta y escribe (`lib/booking-cap-lock.ts`; `lib/bookings.ts:1136,1432,~2237`;
    `lib/public-booking.ts:516`). Test de carrera determinístico con `pg_locks`
    (`tests/integration/bookings-availability.test.ts:441`). Queda abierto el pago tardío del webhook (ver §2).
  - Turnero público sobre el motor: franjas por profesional, excepciones, bloqueos duros, solo PS PUBLIC y
    habilitado, solo profesionales con membresía aceptada (`lib/public-booking.ts:74-108`), sede,
    `findFirstPublicSlot`.
  - `lib/availability-actions.ts`: lecturas sin PHI y sin cache. Configuración: pestañas Sedes y Profesionales.
- 🟢 **B4 · agenda multi-profesional:**
  - `listAgendaBookings` (`lib/bookings.ts:673`): proyección sin el grafo paciente → coberturas → programas +
    gate `clinical.read`. Medido en B4.6: 60 ms vs 78 ms de la vieja, pero el payload de la semana de 6
    profesionales es ~1 MB (1.036 kB vs 786 kB: suma sede, recepción y telemedicina por fila) → C1.
  - Recepción (`markReceptionAction`, `lib/bookings.ts:~1706`), candado por día con preview, mantener/cancelar
    y carrera detectada (`lib/time-blocks.ts:567`, `cancelBookingsInTx` respeta H1), vista Por profesional,
    chips con favoritos, filtro de sede, prefs `agendaPrefs`, badges en las cards.
  - Re-chequeo de bloqueos **dentro** de la tx de alta/edición/batch, después del lock de cupo
    (`lib/bookings.ts:1136-1159`).
  - Carga diferida en /agenda (`components/agenda/agenda-client.tsx:89-95`): bundle 238 → 195 kB.
- 🟢 **B5 · modal y superficies:** modos Turno / Varias sesiones / Bloquear horario, slot picker con "cualquier
  profesional", estado en vivo, sede y telemedicina; drawer, turnos del paciente y dashboard manejan los avisos
  nuevos; turnero con filtros de sede y cobertura y fix mobile 375 px; onboarding de 9 pasos (Sede, Tu horario,
  práctica, OS del catálogo).
- 🟢 **Fixes de la revisión de B-pre** (los marcados *fixer* ya están en el código al 01-oct; el fixer todavía podía
  ajustar líneas):
  1. [MEDIA] rechazo "servicio no habilitado" = regresión para el cliente vivo con 2 profesionales → paso 3b
     del backfill (PRIVATE para todo par con turnos no cancelados) y copy del slot picker "No atiende este
     servicio — habilitalo en Configuración → Profesionales" (`components/agenda/booking-modal/slot-picker.tsx:341`).
  2. [MEDIA-BAJA] al asignar un servicio compartido a un profesional, los demás quedan PRIVATE
     (`lib/services.ts:229-241`, *fixer*).
  3. [MEDIA-BAJA] `markReceptionAction`: un PRACTITIONER (sin `agenda.manageBlocks`) solo opera turnos propios o
     de pacientes con acceso completo; guest ok (`lib/bookings.ts:~1748-1750`, *fixer*).
  4. [BAJA-MEDIA] "Deshacer" de recepción vuelve a PENDING para guest o reserva pública impaga, no a CONFIRMED
     (`lib/reception-state.ts:40-49`, *fixer*).
  5. Runbook: UPDATE post-deploy de `isOverbooked` y precheck del rol de `DIRECT_URL` (MIGRACIONES-RUNBOOK §2.2).
- **Hallazgos nuevos de B-pre** (clasificados; filas en §2 "Hallazgos de B-pre"):
  - [C1 perf] `weekOccupancy` O(n+filas); batch en 1 tx; `createBooking` 34 statements; `previewRecurrence`
    mensual 106; payload /agenda ~1 MB/semana; harness de EXPLAIN de A1 con params tipados; índice
    `Coverage.patientId`; bundles por encima del presupuesto.
  - [C1] zoom 15/30/60 en Día/Semana; `StatusTag`/`fmtMoney` duplicados (`formatARS` sin centavos ya estaba).
  - [C] regla `.booking-body` de `globals.css`; texto fijo "lun-sáb 8 a 19hs" del turnero;
    `PUBLIC_OVERLAP_LOOKBACK_MS` sin uso.
  - [C0] login de Secretaria sin fila Practitioner (`lib/session.ts:91-97`).
  - [catálogo] 37 siglas ambiguas sin alias (OSPA no se busca por sigla); Sancor 1000/1500 y especialidades de
    Mendoza por verificar.

**Ronda 14 — Planes P0 (ES1): fugas E0, Secretaria (E1), fixes de planes y cimientos (04-oct-2026):** ejecutada en
develop según [PLANES.md §8](PLANES.md). **Sin migraciones.** Pendiente: commit de Martin y QA de staging
([QA.md §Planes P0](QA.md)). Nada se despliega hasta cerrar B (decisión del 04-oct): las fugas E0 siguen vivas en
prod salvo hotfix (PLANES.md, "Abierto para Martin" (1)). Filas cerradas en §2 "Hallazgos del planning de Planes";
los cimientos (motor y plata puros, loader por días, locks, `auditInTx`, dedupe) no tienen callers hasta ES2b.

- 🟢 **E0 (fugas vivas, bloque A):**
  - `getPatient` borrada: era una server action sin gate que devolvía la HC completa por RPC
    (`tests/integration/patients-rpc-surface.test.ts:66-68` afirma que el export no existe).
  - Firmador de media: `lib/exercise-media.ts` ya no exporta firmadores (`:10-12`); `signExerciseMedia(mediaId)`
    carga la fila y firma su clave (`lib/exercise-media-internal.ts:56`). Nada firma una clave que mande el cliente.
  - Storage por service role: `lib/storage-internal.ts:68,86,104` (upload/sign/remove chequeando `{error}`), usado
    por `lib/files.ts:39` con los gates de hoy. **Lado prod = precheck (17)** (buckets privados, sin policies
    anon/authenticated) y `SUPABASE_SERVICE_ROLE_KEY` en Vercel.
  - `listBookingsInRange` con `bookingFieldAccess` (`lib/bookings.ts:727`) y `patientCondition` solo con
    `clinical.read` + full (`:744-777`); programas con `orderBy createdAt desc` (`:697`).
- 🟢 **E1 (Secretaria):**
  - Nivel de acceso **`admin`** (PD-13): un rol sin `clinical.read` tiene siempre exactamente `admin` sobre todos los
    pacientes del tenant, también con "Consultorio común", share o asignación (`lib/visibility.ts:138,153-155,200,249`).
    Campo nuevo `Visibility.adminView` (`:90`). Cambio visible: `seesAll=false` para esos roles → el dashboard de
    Secretaria/Facturación queda con alcance propio y Seguimiento vacío.
  - Predicados puros `canOperateBooking` = `full || agenda.operateAll` y `canWriteClinical` = `clinical.read &&
    full` (`lib/capabilities.ts:182,192`), en forma positiva: con `admin`, la forma `!== "basic"` dejaría operar a
    BILLING. `bookingFieldAccess` (`lib/booking-field-access.ts:34`): un campo se escribe si y solo si se lee.
  - Turnos: gate `canOperateBooking` en create/batch/update/status/cancel y los campos clínicos se sacan del patch
    **antes** del write y del audit (`lib/bookings.ts:162-212`); `AgendaBookingRow.canOperate`/`clinicalWritable`
    calculados en el server (`:943`); `admin` ve obra social, cobertura y estado de cobro, nunca texto clínico
    (`:745,904,945`). Borrar turnos y cobros siguen pidiendo full (matriz de cobros → C0).
  - Pacientes: `createPatient(raw, {assignTo})` deja la ficha a cargo del profesional del turno, validado en la tx
    (`lib/patients.ts:757-857`); BILLING no crea; `getPatientCore` devuelve la proyección `admin` (`:332-402`);
    `setPatientDiagnosis` exige `canWriteClinical` (`:1026-1036`). Audits nuevos: `patient.create`
    `{assignedPractitionerId, clinicalIgnored?}` y `patient.read.admin`.
  - UI: drawer opera con `canOperate` y edita texto con `clinicalWritable`; "Usar como diagnóstico" ya no borra el
    diagnóstico (`components/agenda/booking-drawer/index.tsx:18-21,163,265`); perfil administrativo sin pestañas
    clínicas y "Agregar turno" solo con `agenda.operateAll` (`components/patients/patient-profile.tsx:356-397`,
    `app/(app)/pacientes/[id]/page.tsx:56`); la Secretaria crea pacientes solo desde el modal del turno.
- 🟢 **Fixes de planes:** gates full en `createProgram` (`lib/programs.ts:164-187`, zod + día AR), Diagnóstico
  (`lib/diagnosis.ts:208-280`) y plantillas (`lib/plan-templates.ts:172-224`); ejercicios `assignableExerciseWhere`;
  dosis `?? 3/12`; tope 60; días elegidos en Diagnóstico; portal sin `Session.notes` y con el ACTIVE más reciente
  (`lib/portal.ts:150-168`); ICS con `bookingFieldAccess` (`lib/bookings-export-internal.ts:68-84`); `addCustomSession`
  con `FOR UPDATE` del programa (`lib/sessions.ts:~745`); fechas de plan en día AR en las 4 superficies; StatusTag
  único (`components/ui/status-tag.tsx`); tokens (`app/globals.css:26,34,51-52,63+`); perfil con el ACTIVE más
  reciente + "+N" (`pickProfilePrograms`, `patient-profile.tsx:63`).
- 🟢 **Cimientos sin callers (ES2b los consume):** `runWithRls(..., {timeout, maxWait})` + `auditInTx`;
  `lockCapacityMany` y `lockPlanPatient` (`lib/booking-cap-lock.ts`, `lib/plan-lock.ts`); motor puro
  `lib/availability/plan.ts` + `patientConflictsAt` + `nextFreeSlot({until})`; `lib/plan-schedule.ts`;
  `loadAvailabilityInputsForDays` (`lib/availability-loader.ts`); `lib/plan-pricing.ts` y `lib/plan-display.ts`;
  `lib/sessions-internal.ts` (`completeSessionInTx:67`, `reopenSessionIfUntouchedInTx:152`); dedupe de
  `(programId, index)` (`scripts/plans-dedupe-session-index.ts`, dry-run local: 0 duplicados); `tests/perf/compare.ts`
  y `PERF_OUT_DIR`; `tests/helpers/advisory-wait.ts`.
- **Revisión P0.Z:** revisor (a) 0 altos, revisor (b) 0 fugas nuevas. Sus ítems (A1, A3-A5, H-b1..H-b4) están en §2
  como "cerrado en P0.Z (fixer)" (verificados en el archivo y con tests `[P0-Z]`: `tests/unit/plan-pricing.test.ts`,
  `tests/unit/availability-plan.test.ts`, `tests/integration/sessions.test.ts`, `tests/integration/es1-review-fixes.test.ts`).
- **Gate de ES1 (04-oct, en solitario sobre el Docker):** `tsc` 0 (app y `tsconfig.scripts.json`); unit 1451/1451 en UTC
  y en AR; guard OK; `next build` OK; `perf:bundle` sin excesos; integración completa 572 + 1 skip (`kinesoft_app`) y
  555 + 18 skip (owner BYPASSRLS); perf + `compare.ts` sin regresiones (28 escenarios); 0 `it.fails` pendientes.
- **Perf (fixer 3):** las 7 "regresiones" que dio `compare.ts` ya estaban en HEAD `3ff2e50` (medido con `git archive`
  de HEAD contra el mismo Docker): `agenda-multi.json` se grabó antes de `liveBlocksInTx` (re-lectura de bloqueos con el
  lock de cupo, +1 por tx de escritura) y las filas A1 `createBooking`/`createBookingsBatch.20` se emparejaban por nombre
  con un camino sin motor. `compare.ts` lleva `REFERENCE_ERRATA` documentada; **al regrabar los JSON, borrarla en el
  mismo cambio**. Deltas de ES1 solo informativos: `listBookingsInRange` y el perfil leen Membership una vez más
  (`getMembershipRole` en tx propia). Pendientes perf (C1): batch con `create` + catch P2002 en vez de `upsert`
  (~40 sentencias menos en 20 turnos; cambia la semántica de un write-path), rol duplicado en `listBookingsInRange` y
  perfil, `bulkPatientAccess` re-lee tenant/membership ya leídos por `visibilityForActor`; la regla `plus10` de
  `listOpenSessions*` no matchea ninguna fila (loaders lo mide como `seguimiento`).
- **Hallazgos nuevos** (filas en §2 "Hallazgos del planning de Planes"): `lib/search.ts` (C); edición de contacto y
  cobertura por la Secretaria, selector "Profesional a cargo", proyección `admin` del directorio y filtros/selector de UI
  sin `clinical.read` (C0); "Deshacer
  Atendido" no reabre una sesión a medida (B, ES2b/S12b); wizard mobile sin días (S23); tooltip de `edit-toggles`
  (P3); `--app-bg` del invite (C); `lockCapacityScope` → `lockCapacityMany` (C1).

**Ronda 15 — Planes P1 (ES2a): migración M1 `plans_booking_link` (04-oct-2026):** ejecutada en develop según
[PLANES.md §9](PLANES.md). **1 migración nueva**, aplicada y verificada **solo en el Docker local**; staging y prod
van en el deploy único del cierre de B (desde el 07-oct, desde vacío: [MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md)).
Commit `0edb0c8`. sha256 de `migration.sql` = `7a0e279799547192c135e70f5e87dbe28db873406de67efee7ec9872300445cd`; el bloque SQL de
PLANES §3 es idéntico al archivo.

- 🟢 **M1 escrita (S10a/b/c):** FK turno↔plan/sesión + 3 FKs compuestas (la red bajo BYPASSRLS), 4 únicos parciales
  (`Session_programId_index_live_key`, `Booking_session_active_key`, `ProgramAuthorization_programId_current_key`,
  `PatientChangeRequest_patient_pending_key`), precio por sesión/paquete, disciplina, responsable (backfill con guarda
  sin-BYPASSRLS), `archivedAt`, idempotencia por tenant, tags DISCIPLINE, `ProgramAuthorization` y `PatientChangeRequest`
  con RLS ENABLE + FORCE + policy (guard OK), `Patient_userId_key` → `Patient_tenantId_userId_key` (DROP INDEX aprobado
  el 03-oct). Schema con `map:` a los nombres del SQL; `UserProfile.patients` 1:n. ADR-001 → ACCEPTED.
- 🟢 **Revisión P1.Z (cerrados por el fixer):**
  - **F1 `pricing-check-null-mode`:** `TreatmentProgram_pricing_check` y `PlanTemplate_pricing_check` usaban `=`; con
    `pricingMode` NULL el disyunto da NULL (lógica de 3 valores) y el CHECK aceptaba un precio sin modo. Ahora `IS NOT
    DISTINCT FROM`. **Enmienda de C1** (decisión del orquestador, avisada a Martin). Una base que haya aplicado la
    versión vieja se arregla con la nota de RUNBOOK §2.4.
  - **F2 `dedupe-agrupa-archivadas`:** el dedupe agrupaba sesiones archivadas con vivas. Ahora filtra `"archivedAt" IS
    NULL` si la columna existe (`lib/plans-dedupe-internal.ts:72-85`); post-M1 el dry-run da 0 y sigue siendo una
    herramienta pre-M1.
  - Comentario del SQL corregido: el `DROP INDEX` toma ACCESS EXCLUSIVE sobre Patient (también lecturas) hasta el
    COMMIT. El RUNBOOK pide ventana sin uso para todo M1, no solo para el dedupe.
- **Notas de la revisión** (sin cambio de código):
  - `Booking_patientId_fkey` es `ON DELETE SET NULL` desde `init` (`prisma/migrations/20260518134107_init/migration.sql:614`);
    si un día se borrara un paciente con turno de plan, el SET NULL violaría `Booking_plan_patient_check`. Hoy no pasa
    porque `TreatmentProgram→Patient` es RESTRICT y frena antes. Tenerlo en cuenta si se toca el borrado de pacientes.
  - Un RESTRICT de FK llega como SQLSTATE **23503** (`foreign_key_violation`), no 23001: los tests y los mapeos de
    error de ES2b tienen que esperar 23503 / P2003.
- **Gate de ES2a (04-oct, en solitario sobre el Docker):** M1 aplicada en local con `migrate deploy`, `migrate status` al día (28 migraciones), sha256 `7a0e2797…45cd` = checksum, SQL idéntico a PLANES §3; `migrate diff` = solo las 3 FKs compuestas de Booking (drift aceptado); integración con el cliente VIEJO sobre el schema nuevo en verde (568+5 skip app, 552+21 skip owner); `tsc` 0 (app y scripts); unit 1451/1451 UTC y AR; guard OK (30 modelos con tenantId); `next build` OK; `perf:bundle` sin excesos; integración completa 632+19 skip (`kinesoft_app`) y 625+26 skip (owner); perf + `compare.ts` sin regresiones; 0 `it.fails` pendientes.
- **Hallazgos nuevos para ES2b** (bloque B; filas en §2 "Hallazgos del planning de Planes"):
  `delete-service-sin-contar-planes` y `hard-delete-plan-session` ahora con la causa concreta post-M1 (P2003 → 500).

**Ronda 16 — EV0: verticales, /plataforma de consultorios y Data API (07-oct-2026) ✅ (commit `ddfdff3`):** ejecutada
en develop según [VERTICALES.md](VERTICALES.md) (decisiones de Martin del 07-oct: reset de prod, verticales General /
Kine base / Kine PRO, Sala de Espera realtime). **1 migración nueva**, M2 `20261007120000_tenant_verticals`, aplicada
y verificada **solo en el Docker local** (sha256 en [MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md));
va desde vacío en el deploy único de B. Olas V.0 (M2 sola) → V.0b → V.1 → V.2 → V.Z (integrador, 2 revisores de solo
lectura, fixer). Orden siguiente: **ES2b** → ES3 → SV → ES4 → EV1 → reset + deploy único.

- 🟢 **Cerrados** (filas en §2 «Hallazgos y filas de EV0»): `tenant-verticals`, `plataforma-consultorios`,
  `turnero-sin-switch`, `entitlements-escritor-unico`, `audit-plataforma-en-tenant-afectado`; en código,
  `data-api-anon-sin-rls` (REVOKE en M2 + guard 3c; **la acción de consola de Martin sigue pendiente**).
- 🟢 **Bugs vivos cerrados en la corrida:**
  - **EV-G:** el ⌘K buscaba condiciones sin filtro de tenant (con BYPASSRLS mostraba nombres de condiciones custom de
    otros consultorios). Ahora `OR [{tenantId:null},{tenantId}]` y solo con el módulo `diagnostico` (`lib/search.ts:76-83`).
  - **V.Z P1 (bloque A, preexistente):** `loadFilterFacets` (`lib/exercises.ts:137`) listaba las condiciones custom de
    todos los tenants; ahora filtra por tenant y devuelve `[]` sin `diagnostico` (el módulo va en la clave de cache).
  - **V.Z P2 (bloque B, preexistente, PD-14):** el prefill del turnero buscaba la ficha por email en **todos** los
    consultorios (`findPatientByEmailForPrefill` sin `tenantId`): un paciente de A que abría `/c/B/booking` veía DNI,
    nacimiento, cobertura y contacto de emergencia cargados por A, y B los recibía al reservar. Ahora `tenantId` es
    obligatorio y el criterio es ficha con `userId` = usuario → única ficha con ese email → nada
    (`lib/public-booking-internal.ts:146-185`). Entre consultorios solo viaja el nombre de la sesión. **Corrige** la nota
    vieja de SECURITY §2 que lo daba por intencional.
- 🟢 **Revisión V.Z (cerrados por el fixer):**
  - **N1:** `lib/programs.ts` sin gate de módulo → escrituras con `requireModule('planes')`, lecturas `[]`.
  - **N2:** `createExercise` devuelve `ActionResult` con `MODULE_DENIED_COPY.ejercicios` y `ensureTag` tira sin
    `gate.canCreate` (`lib/exercises.ts:229,275`).
  - **B1-B8 (UX):** `Switch` con `aria-label`; el Drawer de /plataforma refresca ante stale; copy "Turnos online" /
    "Activo" / "Apagado" / "Titular"; lista de consultorios sin Miembros/Creado (quedan en el detalle); atajos ⌘K
    "Inicio"/"Ejercicios" iguales al nav; comentario de `lib/authz.ts` corregido; tests de `BookingUnavailable` y
    `TabsBar` de Configuración.
- **Enmiendas nuevas a sesiones pendientes** (VERTICALES §5, copiadas en PLANES §10-§11): `searchPatientsForAssignment`
  → S17d; `recordEvaScore`/`getPatientEvaScores` → S22b; `getSessionsChart` y la clave de cache del dashboard → S14;
  sobrevivientes de `programs.ts` → S15/S27a; función de la policy de realtime sin GRANT a `authenticated` → SV01.
- **Aceptado:** el nav del layout no se repinta en navegación suave después de un cambio desde /plataforma (los guards
  sí redirigen): recargar.
- **Gate de EV0 (07-oct, en solitario sobre el Docker):** M2 aplicada en local (`migrate status` al día, 29 migraciones); `tsc` 0 (app y scripts); unit 1577/1577 en TZ=UTC y TZ=AR; guard OK (incluido 3c de grants); `next build` OK (sin Suspense extra para `useSearchParams`: `(app)` es dinámico); `perf:bundle` sin excesos; integración completa 706 + 19 skip (`kinesoft_app`) y 699 + 26 skip (owner); perf + `compare.ts` sin regresiones; greps §15.9: entitlements solo por el escritor único (más seeds dev), 4/4 `requireSuperAdmin` en `lib/platform-tenants*`, 0 lecturas de PHI; 0 `it.fails` pendientes.

**Ronda 17 — Planes P2 (ES2b): core de turnos y dominio server de Planes (07-oct-2026) ✅ (commit `58ec36f`):**
ejecutada en develop sobre `ddfdff3` según [PLANES.md §10](PLANES.md), con las enmiendas EV0/SV. **Sin migraciones
nuevas** (M1 re-aplicada como no-op en el gate). Olas P2.0.0 (P2-C1) → P2.0 (S07c, S13, S13g, S13x, S14) → P2.1 (S11e,
S11v, S12, S12p) → P2.2.0 (P2-C2) → P2.2 (S12b, S15, S16a, S16b, S17d, S25a, S11x) + P2-FX1 → P2.Z (integrador, 2
revisores de solo lectura, 3 fixers: motor, Seguimiento, plata). Todo es server: la UI llega con ES3 (handoffs en
PLANES §10 «Handoffs para ES3»). Arquitectura en [ARCHITECTURE.md §Módulos de Planes ES2b y ADR-004](ARCHITECTURE.md).

- 🟢 **Cerrados del planning** (filas en §2 «Hallazgos del planning de Planes»): `updateProgram-desincroniza-total`,
  `hard-delete-plan-session` (S15), `delete-service-sin-contar-planes` (S13), `ensureTag-kind-libre` (S13x),
  `reception-p2002-500`, `upsert-holder-pisa-turno-de-plan` (S12), `dashboard-session-index-crudo` (lado server, S14;
  la página de Seguimiento es P3-S20), `deshacer-atendido-no-reabre-sesion-a-medida` (S12b: `Session.title`).
  `retroactive-copago-on-coverage-replace` queda 🟡 **parcial** (Q8 de S12: el copago se congela al marcar Cobrado); el
  resto → C0.
- 🟢 **Hallazgos de la revisión, cerrados en P2.Z** (filas en §2 «Hallazgos de ES2b»): bug `moved/currentAt` del motor,
  H-a1 (sesión realizada con turno activo), H-a2 (deadlock Seguimiento ↔ re-planificar/adoptar), `addCustomSession`
  sin motor (H-a3 = B-M1), P2002 de `rescheduleSession` (H-a4), reprecio PACKAGE con filas sin precio → 500 (B-M2),
  cobro previo desincronizado por `toggleBilling` (B-M3), `listAllTags` sin gate (B-L1), `listPlanTemplates` sin gate
  (B-L2), "usadas" de la autorización con dos criterios (B-L3), buscador de pacientes de la agenda roto por H-b4
  (P2-FX1), `searchPatientsForAssignment` con archivados, `deleteTenantDeep` con planes ajenos.
- **Nuevos abiertos** (clasificados en el momento; filas en §2): `applyDayLock`/`createTimeBlock`/`createBooking` sin
  reintento P2034 (C0/C1); turnero, webhook MP y bloqueos sin `afterBookingsCommitted` (SV06); gates reimplementados
  en `rescheduleSession`/`createProgram`/`applyPlanTemplate` (S27a); `onCreateTag` no muestra el error (C1); aviso de
  autorización por vencer (C1); OS pagada en el saldo (C0); payload C9 (DTO compacto en ES3).
- **Decisiones de las sesiones** (resumen en PLANES §10 «Decisiones de ES2b»): la sincronía turno↔sesión corre sin
  gate de módulo (es consistencia de datos); el verificador corre solo en el motor; `addCustomSession` pasa por el
  motor y exige `plans.manage` (la Secretaria ya no agrega sesiones a medida); la OS pagada no suma en "cobrado".
- **Gate de ES2b (orquestador, en solitario sobre el Docker):** `migrate deploy` re-aplicado = no-op y `migrate status` al día (29); `tsc` 0 (app y scripts); unit 1667/1667 en TZ=UTC y TZ=AR; guard OK; `next build` OK; `perf:bundle` sin excesos; integración completa 1025 + 19 skip (`kinesoft_app`) y 1018 + 26 skip (owner); perf + `compare.ts` sin regresiones (agenda 16 statements, techo 16); 0 `it.fails` pendientes. La carrera "cierre ∥ generar" está cubierta en los dos órdenes (`plans-engine-fixes.test.ts` cierre primero; `plans-sync-sessions.test.ts` turno primero).

**Ronda 18 — Planes P3 (ES3): UI de Planes, ingresos reales y retiro de las altas viejas (08-oct-2026) ✅ (commit `ad50059`):**
ejecutada en develop sobre `58ec36f` según [PLANES.md §11](PLANES.md), con las enmiendas EV0/SV y las del 08-oct.
**1 migración nueva**, M3a `20261008120000_billing_paid_at` (`Booking.copagoPaidAt` + `UserPreferences.dashboardPrefs`
con CHECK de objeto), aplicada y verificada **solo en el Docker local**; va desde vacío en el deploy único de B
([MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md)). Olas P3.0.0 (M3a sola) → P3.0 (P3-C) → P3.1 (10) →
P3.2 (10) → P3.Z.0 (retiro: S27a, S27b) → P3.Z (2 revisores de solo lectura, 4 fixers: F1 server, F2 editor/Planes, F3a
agenda, F3b perfil; integrador). Decisiones que cambiaron el contrato en PLANES §11 «Decisiones de ES3».

- 🟢 **Cerrados del planning** (filas en §2): `plantillas-sin-crud` (S17t + S21t), `plan-status-sin-confirm` (S22a),
  `hero-plan-activo-falso` (S22h), `statustag-fmtmoney-duplicados`, `dashboard-session-index-crudo` (la página de
  Seguimiento, S20), `wizard-mobile-sin-dias` (S23: el wizard abre el editor), `gates-reimplementados-legacy`
  (S27a/S27b), `payload-c9-agenda` (P3-C), `ingresos-dashboard-solo-mp` (M3a + S14r; era P11 de C0).
- 🟢 **Retiro (P3.Z.0):** `createProgram`, `updateProgram`, `getPatientProgramsLite/Full`, `lib/plan-form-defaults.ts`
  (S27a); `assignDiagnosisAndCreateProgram`, `applyPlanTemplate` viejo, `addCustomSession`, `AssignInput`,
  `AddCustomSessionInput` (S27b). Cada caso de ES1 se re-afirmó sobre la puerta nueva antes de borrar. Gate grep = 0
  (excepción: `tests/perf/baseline.json`, versionado, clave `createProgram.16`). `rescheduleSession` →
  `assertPlanScheduleInTx` + full (`lib/sessions.ts:649`). Sobreviven en `lib/programs.ts` `setProgramStatus`,
  `deleteProgram` y `deleteSession`, sin callers de app (decisión 2 de abajo).
- 🟢 **Bugs de la revisión, cerrados en P3.Z** (filas en §2 «Hallazgos de ES3»): **ALTA** barrera del módulo
  `plantillas` perdida en el retiro; dosis de plantilla; ejercicio de plantilla archivado después; "a medida" sin fecha
  stale para siempre; re-marcar copago/OS ya cobrado mudaba la fecha de cobro; plantilla de un colega validada con el
  actor; ordinal en la tabla de preview; editor trabado en "Buscando turnos…"; loops de stale en D7 y Vincular;
  Resumen en General con Planes/Diagnóstico; EVA sin el módulo `evaluaciones`; `programId` en
  `SchedulablePlanSession`; `authorization` en el prefill de URL; aviso L11 genérico; "Cancelalo" en cualquier estado;
  Links de la fila Plan sin dirty-guard; conteo de Semana ≠ leyenda; a11y; mobile; `?agendar=1` sin limpiar; copy
  "Completado"/"Finalizado"; tests que no podían fallar (títulos secretos).
- **Nuevos abiertos** (clasificados en el momento, filas en §2 «Hallazgos de ES3»): `ingresos-visibles-a-todo-rol` y
  `facturacion-cancelados-con-cobro` (cerrados en SR, Ronda 19); C1 `bulk-exercises-rango-por-index`, `recordatorio-whatsapp-sin-ordinal`,
  `slot-cell-helpers-bundle`, `plan-template-prefill-doble`, `label-codigo-de-la-orden`,
  `tabs-perfil-patron-incompleto`, `diagnosis-name-en-plandto`, `renovar-autorizacion-sin-os`,
  `bundle-es3-sobre-criterio`; ES4 `archivar-paciente-lista-sin-L9`; EV1 `programs-sobrevivientes`; nota
  `bookings-conflict-literal`.
- **Decisiones de Martin (08-oct, al cerrar ES3; PLANES §11):** (1) bundle aceptado, sigue en C1; (2) los
  sobrevivientes de `programs.ts` se quedan; (3) R-LEGACY sin "a medida" se deja; (4) cancelados con cobro siempre
  visibles y (5) ingresos por rol → **ejecutadas en SR** (Ronda 19); (6) `diagnosisName` en `PlanDTO` → C1;
  (7) "Renovar autorización" sin saber si el plan tiene OS → C1 si molesta. Aceptada por el orquestador: la concurrencia de "a medida" es "stale-preview limpio + entra al
  reintentar".
- **Gate de ES3 (en solitario, Docker local):** `migrate deploy` re-aplicado sin pendientes, `migrate status` al día
  (30 migraciones); `tsc` 0 (app y `tsconfig.scripts.json`); `next build` OK; unit 102 archivos / 2114 tests en TZ=UTC y
  TZ=AR; guard OK; integración completa `kinesoft_app` 84 archivos / 1074 ✓ (19 skip) y owner 83 ✓ + 1 skip / 1067 ✓
  (26 skip), 0 fallas; 0 `it.fails` de ES3 sin dar vuelta; perf + `compare.ts` sin regresiones fuera de umbral (28
  escenarios, 1 nuevo); bundle en [PERF.md §ES3](PERF.md).

**Ronda 19 — SR: Salas/Consultorios, Facturación con cancelados cobrados e ingresos por rol (08-oct-2026) ✅ (pendiente commit):**
ejecutada en develop sobre `ad50059` según el plan vigente §17 + §17.5 (respuestas de Martin). **1 migración nueva**, M4
`20261009120000_rooms` (sola en SR0), aplicada y verificada **solo en el Docker local** (31 migraciones); va en la
cadena del deploy único después de M3a y antes de M5 ([MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md)).
Olas SR0 (SR-M) → SR1.0 (SR-C, contratos) → SR1 (SR1a motor, SR1b CRUD, SR1c horarios, SR1d ocupación, SR-D4F, SR-D5I)
→ SR2 (SR2a core, SR2b Planes + turnero, SR-B bloqueos, SR-U1..U4) → SR3 (SR3a `lib/bookings.ts`, SR-U5a/b/c, SR-BU) →
SR4 (SR-U6 agenda) → SRZ (2 revisores de solo lectura, fixers FX1/FX2a/FX2b/FX3, gate en solitario). Arquitectura en
[ARCHITECTURE.md §Salas (SR)](ARCHITECTURE.md); locks C2 (1b) en ADR-004.

- 🟢 **Qué entró:**
  - **Server:** CRUD de salas (`lib/rooms.ts`); horarios con sala y vigencia y choque duro entre profesionales
    (`lib/practitioner-schedule.ts`, `lib/room-schedule-validate.ts`, lock `room-schedule` condicional); motor puro
    (`lib/availability/rooms.ts`) y loader con `roomBlocks` aparte; ocupación server-only en una sentencia
    (`lib/booking-rooms-internal.ts`); core con sala (`applyBookingUpdateInTx` recalcula, valida y cuenta;
    `room-busy`/`bad-room`); alta, batch, agenda y clasificación con sala; Planes y turnero estampan sin chequear (SR-D3);
    bloqueos de sala (`lib/time-blocks*.ts`).
  - **UI:** Configuración › Sedes › Salas; editor de horarios con sala y vigencia; agenda con filtro de sala, vista
    "Por sala", sala en tarjetas, lista, semana y Recepción; drawer (fila Sala, "Asignar igual"); modal (select Sala,
    "Agendar igual", batch con casilla aparte); candado "Una sala"; PlanCard "Moverlo igual (sala ocupada)". Sin salas,
    todo igual que en `ad50059` (agenda 15/15 byte a byte, editor verificado contra HEAD).
  - **Decisiones 4 y 5 de Martin del cierre de ES3:** SR-D4F y SR-D5I (filas abajo).
- 🟢 **Cerrados** (filas en §2): `salas-inexistentes`, `ingresos-visibles-a-todo-rol` (SR-D5I),
  `facturacion-cancelados-con-cobro` (SR-D4F).
- 🟢 **Bugs de la revisión, cerrados en SRZ** (filas en §2 «Hallazgos de SR»). Revisor (a) server: 0 altos; MEDIA
  reprogramar una sesión de plan a una sala ocupada no tenía salida (FX2b: "Moverlo igual (sala ocupada)",
  `components/planes/plan-card.tsx:260-270`); lookback de sala 240 → 480; franjas vencidas con sala archivada
  impedían guardar; test flaky del índice único y test de fuga de cache que no fijaba la clave. Revisor (b) UI: 0 altos;
  MEDIA "Asignada: ?", ocupación de "Por sala" filtrada por los chips, vigencia visible sin salas, "Sin sala" mezclando
  sedes; bajas de total del filtro, foco, copy del vacío por rol, toggle sin opción marcada, sala archivada, select de
  sala sin salas en la sede, `aria-describedby` del candado, picker de KPI de la Secretaria.
- 🟢 **Fixes del gate** (orquestador):
  - **Fuga de conexiones en tests:** `tests/helpers/query-counter.ts` creaba 2 clientes Prisma por archivo sin
    cerrarlos; con los tests de SR la integración completa agotaba las 100 conexiones. Ahora reusa un singleton por
    proceso (`:31-50`); pico medido 60.
  - **Pool del dashboard (riesgo real en prod):** `getDashboardData` abría 6 tx interactivas de ingresos en paralelo
    con las de los counts → "Unable to start a transaction in the given time" intermitente. `loadRevenue` es ahora
    **una** tx con las lecturas en serie (`revenueAmountsInTx`, `lib/dashboard.ts:585,642`): 19 → 15 tx, mismas
    sentencias.
  - **`todaySlot` de Recepción** (tests de ES2b `plans-sync-bookings`, `plans-sync-sessions`): "una hora antes de
    ahora" caía AYER entre 00:00 y 01:30 AR; ahora con piso en el inicio del día AR.
  - **`liveBlocksInTx`** (`lib/bookings-core.ts:534-550`) suma `roomId: null`: un bloqueo de sala bloqueaba el alta de
    **todos** los profesionales. Test que falla sin el fix (`day-lock.test`, «[SR-B] un bloqueo de sala no bloquea el
    alta…»).
- **Nuevos abiertos** (clasificados en el momento, filas en §2 «Hallazgos de SR»): C1 `copy-sala-ocupada-genero`,
  `delete-exception-sin-reaviso`, `golden-sin-salas`, `room-filter-densidad`, `por-sala-filtro-sin-sala`,
  `aviso-sala-sin-profesional`, `bundle-sr-sobre-criterio` (WeekDrawer lazy); C1 perf `dashboard-counts-tx-paralelas`;
  C0 `ingresos-filtro-owner-por-profesional`.
- **Decisiones de las sesiones** (firmadas por Martin el 08-oct o con default; ARCHITECTURE §Salas): SR-D1..D9 +
  §17.5; elegir sala no cambia la sede (otra sede → `bad-room`); sala por defecto archivada → sin sala; "Por sala" sin
  filtro de profesionales; "Sin sala" por sede del alcance; la Secretaria que guarda el picker de KPI pierde
  `monthRevenue` fijada (nunca la ve); ingresos atribuidos al profesional **actual** del turno; la vigencia de la franja
  solo se ve con salas o si ya está cargada.
- **Decisión para Martin** (con recomendación): **bundle** — el criterio "≤ +1 kB" no se cumplió en `/agenda`
  (~202 → 204,5 kB) ni en `/configuracion` (~212,5 → 216,2 kB) (PERF §SR). Recomendado: **aceptar** (el bundle
  bloqueante está en C1) y, como mejora concreta, cargar el `WeekDrawer` del editor de horarios con `dynamic` (C1).
- **Gate de SR (en solitario, Docker local):** `migrate status` al día (31); `tsc` 0 (app y `tsconfig.scripts.json`);
  `next build` OK; guard OK; unit 114 archivos / 2417 tests en TZ=UTC y TZ=AR; integración completa `kinesoft_app` 95
  archivos / 1228 ✓ (19 skip) y owner 94 + 1 skip / 1214 ✓ (33 skip), 0 fallas; perf + `compare.ts` sin regresiones
  fuera de umbral (28 escenarios; `f.createBooking` 35 = base); bundle en [PERF.md §SR](PERF.md).

**Ronda 20 — SV: Sala de Espera en tiempo real (13/14-oct-2026) ✅ (sin commit todavía):**
ejecutada en develop sobre `5811ea2` según el plan vigente §18 (decisiones SV-D1..D16, contratos C-SV1..10). **1
migración nueva**, M5 `20261013120000_reception_call_realtime` (sola en SV0), aplicada y verificada **solo en el Docker
local** (32 migraciones); va última en la cadena del deploy único (`… → M3a → M4 → M5`,
[MIGRACIONES-RUNBOOK «Go-live con reset»](MIGRACIONES-RUNBOOK.md)). Olas SV0 (SV01) → SV1.0 (SV02 contratos y env,
SV03 estado «Llamado», SV03u motion/tokens/toast) → SV1.1 (SV04a publisher y hook, SV04b token y verificación, SV07a
drivers) → SV1.2 (SV05 `lib/bookings.ts`, SV06a turnero y webhook, SV06b candado, SV07b provider/SSE/CSP, SV08 emisión,
guard y perf) → SV2 (SV09 agenda, SV10a `/sala`, SV10b Recepción, SV11a nav, SV11b avisos) → SVZ (integrador, 2
revisores de solo lectura, fixers FX1a/FX1b server y FX2a/FX2b UI, gate en solitario). Arquitectura en
[ARCHITECTURE.md §Sala de Espera realtime + ADR-006](ARCHITECTURE.md); seguridad en [SECURITY.md §17](SECURITY.md).

- 🟢 **Qué entró:** publish post-commit sin PHI desde `afterBookingsCommitted` (drivers `off`/`local`/`supabase`,
  timeout 1,5 s, breaker); token HS256 de 10 min con `kid` opcional; policy + función de M5; estado «Llamado» con
  «Llamar» y «Deshacer»; `/sala` (tablero de hoy por profesional o por sala, con proyección en el server); agenda y
  Recepción en vivo; avisos «Llegó» / «Pase …» (toast con acción, sonido opcional, título de pestaña) y Card «Avisos
  de la sala de espera»; nav «Sala de espera» → `/sala`; CSP `wss://<host>`; redact de `sb_*`; `guard-realtime`
  (a)-(e) en `guard:isolation`; `scripts/realtime-verify.ts` (V1-V7). devDependencies nuevas: `ws`, `@types/ws` (solo
  para el script). Con `REALTIME_DRIVER=off` (default) la agenda es la de SR (snapshot) y sin polling.
- 🟢 **Cerrados** (filas en §2): `no-realtime-agenda-compartida`, `after-commit-fuera-de-planes`.
- 🟢 **Bugs encontrados y cerrados en la corrida** (filas en §2 «Hallazgos de SV»): early return del hook con
  `invalidateCaches:false` (Recepción «llegó» no emitía); write-paths sin emitir (turnero, webhook, candado, bloqueos);
  refs incompletos de Planes (sin `roomId`, y el turno adoptado con el profesional del plan); `amount_mismatch` del
  webhook que escribía FAILED sin emitir; bloqueo de varios días con un POST por día; mover a otro día arrastraba las
  estampas de sala; `mintRealtimeToken` que tiraba con errores no tipados; `/sala` congelada con `off`; PD-13 en el
  re-pedido de `/sala`; banda «Pase …» que movía el tablero; foco perdido al remontar card o toast; indicador que
  anunciaba cada vaivén al lector de pantalla; contadores distintos entre Recepción y `/sala`.
- **Desvíos aceptados del plan:** capability del canal = `salaEspera` + `agenda.reception` (BILLING afuera aunque tenga
  `agenda.viewAll`; desde HF-1a, 18-oct, solo `agenda.reception`: agenda en vivo en todos los planes, H-RT3); más de 20 profesionales en un commit → un solo mensaje `{practitionerId:null, day:null}`;
  `afterAvailabilityCommitted(tenantId, {practitionerId, day: string|null}, opts?)` (`day:null` y `opts` son aditivos a
  C-SV3); la llegada solo a roles con `clinical.read`; en `/sala` el llamado no da toast (lo anuncia la banda); la
  Card de avisos se ve con `off`, con nota; el submit del turnero conserva `revalidatePath("/agenda","/dashboard")`.
- **Nuevos abiertos** (clasificados en el momento, filas en §2 «Hallazgos de SV»): B `turnero-revalidatepath-doble`;
  C0 `sala-canoperate-ui-vs-server`; C1 `guard-realtime-por-archivo`, `flash-agenda-rerender`, `flash-solo-bookingcard`,
  `realtime-leader-election`, `arrival-alerts-refetch-por-pestana`; EV1 `horarios-config-en-vivo`; D `sala-tv-y-campana`.
- **Bundle:** todas las rutas de `(app)` pagan el provider realtime y el de avisos: Δ **+4,5 kB gz** (`/dashboard` 184,6 → 189,1). `/agenda` 204,5 → **212,3** (tope previsto 208), `/configuracion` 216,2 → 220,8, `/pacientes/[id]` 205,3 → 209,3, `/sala` (nueva) 198,7. Primera medición +11 kB: FX3 pasó el motor de avisos, los controles y el hub a `import()` dinámico (en prod arranca con `REALTIME_DRIVER=off` y no se cargan). Lo que queda es el mínimo de los dos contextos (~1,8 kB) más el toast extendido (`components/ui/toast.tsx`, ~2,7 kB). `@supabase/realtime-js` fuera de todo first-load (chunk async). **Decisión de Martin:** aceptar (recomendado; bundle bloqueante sigue en C1) o una sesión que difiera la variante `arrival` del toast. Fila nueva 🔴 C1 `bundle-sv-toast` si no se acepta.
- **Gate de SV:** tsc 0 (app y scripts); unit 2762 en UTC y en AR; `guard:isolation` + `guard-realtime` verdes; `migrate status` al día (32), `migrate deploy` idempotente; integración `kinesoft_app` 100 archivos / 1323 + 19 skip, owner 99 + 1 skip / 1309 + 33 skip; perf `compare.ts` sin regresiones (estrictos iguales: `f.createBooking` 35, `f.createBookingsBatch.20` 186; `rt.*` nuevos); `next build` OK.
- **Pendiente de Martin:** R1-R4 y V1-V7 en staging ([EXTERNAL-CONFIG.md §3.1](EXTERNAL-CONFIG.md)); deploy en escalones
  `off → env → staging → supabase` (RUNBOOK «Deploy de SV»).

**Ronda 21 — Bloque IAM: Identidad y acceso (14-oct-2026) ✅ (commiteado; IAM-4 `d83efa8`):**
ejecutado en develop sobre `73a0752` según el plan vigente §19.4 (decisiones IAM-D1..D12 y 2/6 de Martin del 14-oct,
contratos C-IAM1..7). Commits: IAM-0 `f53de55` (hotfix ILIKE, mails con Resend, roles, puerto de Auth admin), IAM-1
`972359f` (**M6** `20261014120000_identity_access`, sola), IAM-2 `67521e7` (invitaciones y activación propias, auth
con mails propios, Secretaria fuera de agenda), IAM-3 `b8762a8` (acceso sin bucles, elegir consultorio, selector,
portal con magic link), IAM-4 `d83efa8` (actor sin profesional, superficies, administración del equipo). **1 migración
nueva**, M6, aplicada y verificada **solo en el Docker local**; en prod va sobre la base viva (sin reset ni staging,
decisiones del 14-oct): [MIGRACIONES-RUNBOOK «M6 en prod»](MIGRACIONES-RUNBOOK.md). Arquitectura en
[ARCHITECTURE.md §Identidad y acceso + ADR-007/ADR-008](ARCHITECTURE.md); seguridad en [SECURITY.md §18](SECURITY.md);
consola en [EXTERNAL-CONFIG.md §0.4](EXTERNAL-CONFIG.md); QA en [QA.md §Identidad y acceso](QA.md).

- 🟢 **Qué entró:** mails propios por Resend (`lib/email/*`, transporte por entorno, `blocked` con links a localhost
  en prod, 8 plantillas en voseo, `EmailLog`); puerto de Auth admin (`lib/identity/*`) y fake de GoTrue; afuera
  `inviteUserByEmail`, `auth.signUp` y `resetPasswordForEmail`; `/auth/confirm` en dos pasos (GET no canjea);
  invitación con link propio `/invite/<token>` (reenviar / generar link nuevo / anular) y activación con nombre +
  contraseña; etiquetas únicas de rol (Secretario/a); `Practitioner` único por consultorio; acceso con lógica pura
  (`/sin-acceso`, `/elegir-consultorio`, selector del sidebar); `getVerifiedSessionUser` único; portal con magic link;
  `Actor.practitionerId` nullable con helpers y guard; Secretaria y Facturación fuera de agenda, turnero,
  disponibilidad y `createBooking`; suspender / reactivar / link de contraseña / cambio de rol que crea o frena el
  profesional.
- 🟢 **Cerrados** (filas en §2 y en «Hallazgos de IAM»): `email-ilike-sin-escapar` [A], `bucle-redireccion-sin-practitioner`
  [A], `portal-vinculo-nunca-ocurria`, `practitioner-userid-unique-blocks-multitenant` (F-A9), `secretaria-sin-practitioner`,
  `roles-assistant-billing-cosmeticos`, `sin-suspension-de-membresia`, `createbooking-acepta-secretaria`,
  `invitacion-link-localhost`, `invitacion-signup-colgado`, `reenvio-portal-vinculado-falla`, `reset-admin-no-existe`.
  🟡 `write-paths-sin-membresia-aceptada` (turnos y reasignar paciente ya filtran por membresía aceptada y rol clínico).
- **Desvíos aceptados:** signup sobre una cuenta sin confirmar re-manda la verificación **sin pisar la contraseña**
  (anti pre-account takeover; decide Martin); suspender anula las invitaciones pendientes de ese email; re-invitar a un
  suspendido → «Usá Reactivar»; nadie suspende al OWNER; `UserPreferences.tenantId` no evita la pregunta de consultorio
  (solo la cookie); el dashboard de un actor sin profesional muestra sus KPIs propios en 0; una Secretaria vieja
  conserva su fila `Practitioner` (no se borra; deja de ser reservable y sus turnos viejos caen en «Otros»).
- **Nuevos abiertos** (filas en «Hallazgos de IAM»): C `insurers-catalog-ilike-nombre`; BO
  `cuentas-auth-huerfanas-sin-reparacion`, `guard-auth-admin-y-getuser`, `email-log-sin-webhook-entrega` (IAM-5
  opcional); VX `formfield-sin-autocomplete-new-password`; C0 `invitedat-membresia-preexistente`; poda
  `comentarios-viejos-iam`.
- **Pendiente de Martin:** dominio + Resend + variables y URL Configuration de Supabase ([EXTERNAL-CONFIG §0.4](EXTERNAL-CONFIG.md));
  correr `scripts/diagnose-email.ts` y `scripts/diagnose-auth.ts` (S4/S6/S7/S8/S11); prechecks de prod de M6, de turnos
  futuros de Secretaria/Facturación y de slugs reservados (RUNBOOK «M6 en prod»).
- **Gate de IAM (cierre de IAM-4, 14-oct):** tsc 0 (app y scripts); unit 3099 en UTC y en AR; guards OK; integración
  app 114 archivos / 1498 + 19 skip y owner 113 + 1 skip / 1478 + 39 skip; `next build` OK; perf sin regresiones (techo
  estricto de `createBooking` 34 intacto). Intermitente bajo carga: `locations-schedule-rooms` (hook; pasa solo 8/8).

**Ronda 22 — Bloque BO: Back-office de Plataforma y preparación para producción (14-oct-2026) ✅ (commiteado):**
ejecutado en develop sobre `d83efa8` según el plan vigente §19.5 (decisión 3 de Martin para el soporte, defaults
BO-D1..D11 de §19.10, contratos C-BO1..9). Commits: BO0 `a02137e` (**M7** `20261015120000_platform_backoffice`, sola),
BO1 `0d058bb` (acceso del consultorio y solo lectura, `PlatformActor`, registro de plataforma, catálogo de planes,
health, robots/sitemap, beacon de errores), BO2 `39299b1` (alta de consultorio, equipo y cupos, usuarios y salud, ciclo de
vida y alias de slug, soporte, catálogo al registro de plataforma), BO3-A `b97da5b` (grupo `(platform)` y shell), BO3
`280c96f` (UI de Plataforma, banda de soporte, «Plan y uso»), BO4-BO5 `c60014f` (MFA de superadmin, CSP enforced en
Plataforma, cron, mantenimiento, export). **1 migración nueva**, M7, aplicada y verificada **solo en el Docker local**;
en prod va sobre la base viva: [MIGRACIONES-RUNBOOK «M7 en prod» y «Deploy de BO»](MIGRACIONES-RUNBOOK.md). Arquitectura
en [ARCHITECTURE.md §Back-office + ADR-009..015](ARCHITECTURE.md); seguridad en [SECURITY.md §19](SECURITY.md); consola en
[EXTERNAL-CONFIG.md §0.5](EXTERNAL-CONFIG.md); QA en [QA.md §BO](QA.md).

- 🟢 **Cerrados:** `sin-panel-owner`, `plan-fields-inert-no-upgrade-no-enforcement`, `no-seat-usage-limits`,
  `sin-sitemap-robots`, `cuentas-auth-huerfanas-sin-reparacion` (detector + reparación) y los de «Hallazgos del bloque
  BO» marcados 🟢 (superadmin sin consultorio, health, error de solo lectura en agenda/pacientes, medianoche «24:xx»).
- **Desvíos aceptados:** con `banner` se respetan suspendido y baja (C-BO1 decía «off/banner → full»); alias de slug con
  **308** (`permanentRedirect`) en vez de 301; reactivar vale desde CLOSED; el job `invitations-expire` no escribe
  («vencida» se deriva de `expiresAt`); el alta desde Plataforma audita al final de la tx (FK a Tenant) con lock por
  `idempotencyKey`; el replay del alta no reenvía el mail; `maxDuration` del export en 60 s (entra en Hobby), no 300.
- **Nuevos abiertos** (filas en «Hallazgos del bloque BO»): `readonly-residual-actions` (A, operación),
  `cron-vs-salud-criterios-duplicados`, `format-compact-12h` (VX), `danger-hex-sin-token` (VX),
  `export-error-como-archivo`, `invitacion-plataforma-sin-idempotency`. Siguen abiertos de IAM con destino BO:
  `guard-auth-admin-y-getuser` y `email-log-sin-webhook-entrega`.
- **Pendiente de Martin:** M7 en prod (precheck → backup → deploy), variables nuevas con los flags en default, enrolar
  MFA y pasar a `enforce` antes de usar soporte, `CRON_SECRET`, plan o `seatLimitOverride` del cliente vivo antes del
  deploy (los cupos rigen también en Configuración) ([EXTERNAL-CONFIG §0.5](EXTERNAL-CONFIG.md)).
- **Gate de BO (cierre de BO4-BO5, 14-oct):** tsc 0; unit 179 archivos / 3540 en UTC y en AR; guards OK; integración
  app 137 archivos / 1748 + 19 skip y owner 136 + 1 skip / 1724 + 43 skip; `next build` OK (middleware 124 kB).

**Ronda 23 — EV1 · Clínica general + ajustes pendientes (14-oct-2026) ✅ (commit `d2092e6`):**
ejecutado en develop sobre `7c28705` según el plan vigente §19.6, en 7 sesiones paralelas (A dashboard, B listado de
pacientes, C1 agenda, C2 pacientes/Configuración/portal/turnero/onboarding, D Plataforma `isBasic` + ILIKE, E1 solo
lectura clínica + ILIKE, E2 solo lectura de Configuración + varios) y un integrador. **Sin migraciones.** En Kinesiología
no cambia nada (los render tests de Kine siguen iguales); en Clínica general ya no queda copy de kinesiología en
dashboard, agenda, pacientes, perfil, Configuración, onboarding, turnero ni portal. QA en [QA.md §EV1](QA.md).

- 🟢 **Cerrados** (filas en «Hallazgos de EV1» y en las tablas de EV0, IAM y BO): bug del gráfico del dashboard en
  General (al cambiar de rango se vaciaba: contaba `Session` en vez de turnos); fuga chica de conteos del gráfico por
  rango para PRACTITIONER (ahora el mismo alcance que la carga inicial); ILIKE sin escapar en pacientes (lista, filtro
  de obra social, buscador de la agenda, ⌘K), ejercicios, Diagnóstico, catálogo, obras sociales («O_DE» linkeaba a
  OSDE) y Plataforma; `readonly-residual-actions` (todo salvo `ensureTag`, que tiene contrato de tirar);
  `format-compact-12h`; `isbasic-muerto-en-plataforma`; `exercise-drawer-link-en-general`;
  `copy-kinesiologo-en-general`; alias `requireSuperAdmin` borrado; tests de guard de `/planes` y `/sala`.
- **Integrador:** sacó `tier` de las prefs del catálogo (una pref o URL vieja cae a «Nombre»); picker de KPIs de Ajustes
  por módulos; `vertical` real en `useTenantModules()` (antes los paneles la deducían de `has("sesiones")`);
  `PublicClinic.vertical` y `PortalPatient.tenantVertical`; escape de ILIKE también en `lib/search.ts` (⌘K) y
  `lib/patient-search.ts` (buscador de la agenda), que no estaban en el reparto.
- **Abiertos nuevos / que siguen:** ver «Hallazgos de EV1».
- **Gate de EV1:** tsc 0 (app y scripts); unit 184 archivos / 3623 en UTC y en AR; guards OK;
  integración app 142 archivos / 1789 + 19 skip y owner 141 + 1 skip / 1765 + 43 skip; `next build` OK (middleware 124 kB,
  shared 88.4 kB). Perf: `compare.ts` sin regresiones fuera de umbral (31 escenarios; contra IAM-4b, igual o mejor).
  Bundle vs BO4-BO5 (First Load): `/configuracion` 210 → 214 kB (+4, sobre el criterio de +1 kB), `/agenda` 197 → 198,
  `/dashboard` 180 → 181, `/pacientes` 160 → 161; el resto igual.

**Ronda 24 — relevamiento §20 (15-oct-2026), solo lectura:** 3 Explore + 3 diseños sobre `d2092e6` para el planning
de §20 del plan vigente (PL, EV2, VX, ES4, PF, DIR; resumen en [ROADMAP.md «Plan vigente (15-oct)»](ROADMAP.md)).
Sin código. Los hallazgos van en la tabla «Hallazgos del relevamiento §20» (abajo, en §2) con su destino; los dos
**A** inmediatos son DIR-0 (hotfix en el bloque 0) y H-SLOW (PF-0, antes de PL). H-DOC se cierra en el Paso 0.

**Ronda 25 — PL-Z: cierre del bloque PL (15-oct-2026) (sin commitear):** 4 sub-revisores + el revisor del diff sobre
PL-0..PL-3 y 5 fixers. Sin migraciones nuevas (M8 y M8b ya escritas). Tabla «Hallazgos de PL-Z» en §2. Abiertos:
**a1#3** (bajar de plan entre cargos, decide Martin: recomendado que la bajada rija desde el próximo período),
**a2#7** (anti-replay del TOTP de GoTrue, a verificar; el step-up al subir a ADMIN ya está), el `Switch` de 52×30 (PF/MB) y **a3#12** (permisos de los ADMIN
que M8b convierte, decide Martin caso por caso). Excepción nueva en §5.50 (export del Titular sin agenda).

**Ronda 26 — RX: escritorio de Recepción (15/16-oct-2026):** RX-0 (`a762130`), RX-1 (`ee97af3`) y RX-2 + RX-Z
(caras «Lista y panel» y «Flujo», revisor con 14 hallazgos, 3 fixers, integrador; `a5ca20a`) commiteados. **Sin
migración** (`agendaPrefs.receptionLayout`). Tabla «Hallazgos y filas de RX» en §2. Abiertos: nombres cortados en «Por
cobrar» a 1024 con sidebar (PF/MB) y sidebar sin modo móvil a 390 (MB); `toggleBilling` sin `billing.manage` quedó en
C0 (`plf-toggle-billing-sin-cap`) hasta T3c-1c `f8b739f`, donde el server pasó a exigir `billing.collect`/`collectOwn`.

**Ronda 27 — EV2: evoluciones de HC (15/16-oct-2026):** EV2-0 M9 (`8e3e9f6`), EV2-1 (`5e11c95`), EV2-2 (`1597903`) y
EV2-3 (`55042c5`) commiteados; EV2-Z (2 revisores + 3 fixers + integrador) sin commitear. Tabla «Hallazgos de EV2» en
§2; §5.51-55 nuevos («preservar» de M9) y §5.50 ampliado. H-EV2 cerrado. Abiertos: a6 (cerrado en BC2, «Ronda BC2»), detalle de Seguimiento a 1024 (PF/MB), Drawer/Modal sin portal (PF), escenario
`updateBooking` en perf (PF). El borde de `KindTag` lo cerró VX F-b2.
- **Gate de EV2-Z:** tsc 0 (app y scripts); unit 228 archivos / 4405 en UTC y en AR; guards OK (refresh-ratchet ≤ 88);
  integración app 173 archivos / 2144 + 19 skip y owner 172 + 1 skip / 2120 + 43 skip (la primera corrida completa
  dio rojo `clinical-notes-timeline-perf` en los 2 roles: 8 vs 7 sentencias por una sentencia ajena en la primera
  medición; se agregó una medición de calentamiento, TESTING «EV2». Con la máquina cargada, 2 timeouts ajenos
  —`tags-admin-platform-tag` y `tenant-export`— que pasan solos y en la corrida siguiente); `next build` OK; smoke 10
  rutas 200. Perf: `compare.ts` sin regresiones fuera de umbral (31 escenarios, 4 nuevos); `seguimiento` 17 sentencias
  vs 8 del baseline A1, pero era 20 en EV1 (antes de EV2): no viene de EV2. `paciente` 64 → 53. Bundle (First Load) vs
  PF-0b: `/pacientes/[id]` 199 → **204 kB** (+5: pestaña Evoluciones, editor, historial), `/agenda` 198 → 199,
  `/seguimiento/[sessionId]` 189, `/pacientes/[id]/imprimir` (nueva) 95,8. M9 re-verificada objeto por objeto
  (RLS ENABLE+FORCE, 2 policies, 5 triggers, 9 FKs, parcial); `migrate status` al día (38).

**Ronda 28 — VX: cara pública y cimientos visuales (15/16-oct-2026):** Ola F (`f80a6f3`), F2 (`31fcc91`), VX2.1
(`4203e93`) y VX2.2 + VX-Z (1) (`30ed858`) commiteados; VX-Z (2) (2 revisores de solo lectura, 3 fixers, integrador)
sin commitear. **Sin migración.** ADR-021. Cerrados H-LAND, H-LOGIN, H-BUNDLE y las filas VX de §0.4 del brief
(autocomplete, tokens de peligro, «escribinos» del onboarding, login kine, `startedAt`, candado, borde de `KindTag`,
horario fijo y `revalidatePath` doble del turnero; DIR-0 podada). Tabla «Hallazgos de VX» en §2. Abiertos: el cobro del
turnero con la cuenta MP de la plataforma (**D, decide Martin**), cargar precios, B8 (CSP de Facebook antes del
enforce) y lo de PF1 (bundle del workspace, colores no exactos, densidad de `FormField`, `note-card`).
- **Gate de VX-Z:** tsc 0 (app y scripts); unit 252 archivos / 4715 en UTC y en AR; `guard:isolation` OK; integración
  app 173 / 2147 + 19 skip y owner 172 + 1 skip / 2123 + 43 skip; `next build` OK; smoke 10 rutas 200. Bundle
  (`check-bundle-budget.mjs`, kB gz, verde): públicas máx. `/forgot` 114,8 (+3,6 % por `useFormState`), `/signup`
  113,7, `/` 108,9, `/login` 107,9, `/_not-found` 88,1 (≤ 120) · turnero `/c/[slug]/booking` 117,3 (≤ 135) · portal
  `/portal` 107,3 (≤ 125) · onboarding 148,8 (≤ 160) · Plataforma máx. 167,2 · workspace sobre 180 solo en reporte
  (`/configuracion` 260,7). Ratchets de UI sin cambios (4 / 29 / 2; literales exactos en 0).

**Ronda 29 — DIR + MB: directorio público y mobile/PWA (16-oct-2026):** DIR-1 (M11, `b45be05`), DIR-2 + MB-0
(`86337d9`), DIR-3 + MB-1 (`943ea90`), DIR-Z/MB-Z parte 1 (`74ff0f9`) commiteados; fixers F1/F2/F3 e integrador sin
commitear. **Única migración: M11** (aplicada solo en local). Tabla «DIR y MB (16-oct)» en §2; ADR-022/023; SECURITY §22.
- **Gate del integrador (en solitario):** tsc 0 (app y scripts); unit 300 archivos / 5370 en UTC y en AR;
  `guard:isolation` OK; integración app 197 archivos / 2624 + 19 skip y owner 196 + 1 skip / 2593 + 50 skip; `migrate
  status` al día (40); perf `compare.ts` sin regresiones fuera de umbral (48 escenarios, 18 nuevos; payload de agenda
  317 049 ≤ 400 000); `NODE_ENV=production next build` OK y `check-bundle-budget.mjs` exit 0 (baseline regrabado);
  `smoke-directory.mjs` 8/8 en `preview` y en `off` contra `next start`; `/sw.js` 200 `no-store`, ícono 200.

**Ronda 30 · Tanda A (18-oct-2026):** feedback del 17-oct del cliente principal (plan §22; orden de §22.13). **Sin
migración.** Commiteados sobre `54e744c`: HF-2c (`59ca0a7`), TP-0b (`0469f10`), HF-3 (`eead8fc`), HF-2a (`5921d62`),
TP-0a (`acb8792`), HF-1b (`fb65ad8`), HF-1a (`d1f08df`), TP-1s (`6facb80`), TP-1u (`841c67d` + `4e504ee`). Tabla
«Hallazgos de la Tanda A» en §2: H-TP0..3, H-RT1..3, H-LL1..2, H-2FA cerrados; H-YT queda para TV (T7, cerrado en TV-1a/TV-2p); `turnero-mp-
cuenta-plataforma` pasa a 🟡 (mitigado con `TURNERO_CHECKOUT=off`, se cierra en T5). Hallazgos nuevos clasificados
en la misma tabla. QA en [QA «Tanda A»](QA.md); tareas de consola en [EXTERNAL-CONFIG §0.8](EXTERNAL-CONFIG.md).
(El número de ronda sigue a la 29: «Ronda 25» ya es PL-Z.) **Gate (18-oct, sobre `4e504ee`):** tsc app y scripts 0 ·
unit 5499/5499 en UTC y AR · guards OK · integración `kinesoft_app` 2645 (+19 skip) · owner 2614 (+50 skip) · perf 52/52,
`compare` sin regresiones (50 escenarios) · `next build` OK · bundle dentro de topes (`/agenda` 177,8/180, turnero 114,8/135).

**Ronda 31 · Tanda B (18-oct-2026):** OPS-1 · AS-0 · WA-0 · «Mantenerme conectado» · pulido mobile · E2E (plan §22.13
punto 2). **Sin migración.** Commiteados sobre `5c0ada3`: OPS-1a/1d (`7e71aa7`), AS-0d (`70f2ef9`), mobile AS-3
(`051d601`), WA-0 + «Mantenerme conectado» (`279d4a2`), AS-0a/0c (`915ac90`), integración (`1270505`), OPS-1b/1c
(`641fea5`), OPS-6 (`bde089c`), WA-0 import estático (`b1272b8`). Tabla «Hallazgos de la Tanda B» en §2. Falta de la
tanda: **logo elegido por Martin → renombrado (OPS-4)**. QA en [QA «Tanda B»](QA.md); consola en
[EXTERNAL-CONFIG §0.9](EXTERNAL-CONFIG.md). **Gate (18-oct, sobre `b1272b8`):** tsc app y scripts 0 · unit 5643/5643 en
UTC y AR · guards OK · integración `kinesoft_app` 2650 (+26 skip) · owner 2619 (+57 skip) · perf 52/52 sin regresiones ·
`next build` OK · bundle OK, **`/agenda` 178,1/180: al límite, riesgo para T3** (AS-1/AS-2 suman UI a la agenda: medir
antes de sumar y mover a chunk diferido lo que no sea de la primera pintura) · E2E 15/15 (Playwright, no bloqueante).

**Ronda 32 · T3 (19-oct-2026):** agenda, Secretaria, cobros y módulos (plan §23; C-AS1..3). **Con migración M12**
(`20261020120000_agenda_secretaria_config`, solo en local; orden para prod en RUNBOOK «M12 en prod»). Commits
`fd5e6af`..`d25c5a7` sobre `3159539` (T3a bundle, T3b M12 + contratos, T3c server, T3d write paths y UI, T3e tope,
OS y Ocupación), **sin push**. Tabla «Ronda T3» en §2; §5.27, §5.28, §5.35 y §5.40 enmendados. Abiertos: Hallazgo B (cerrado en PV, HD-13)
(lookback 240 vs 480, C1), invitar como ADMIN sin step-up y contacto sin audit (deciden Martin). El gate de T3-Z (suite
completa, bundle final de `/agenda`) se anota al cerrarlo.

**Rondas 33-35** (T4, T5, T6/T7): tablas en §2. **Ronda 36 · PV (27-oct-2026):** antes de vender (plan §27). **Con
migración M19** (`20261027120000_support_tickets`, solo en local). Tickets, legales, cierre por inactividad, renombre a
«Consultorio Online» y HD-1..18; tabla [«Ronda PV»](#ronda-pv) en §2; §5.4 y §5.27 enmendados.

**Ronda 37 · CF (30-oct-2026):** feedback del primer cliente en producción (plan §28). **Con migración M20**
(`20261030120000_cf_agenda_rules`, solo en local; orden para prod en RUNBOOK «M20 en prod»). Commiteada en `476bdf5`,
**sin push**. Regla «no atiende servicios distintos a la vez» (ADR-032), pasos y anticipación, realtime que
nunca anduvo, EVA fuera, menú de la Secretaría, candado de varios días; tabla [«Ronda CF»](#ronda-cf) en §2; §5.27,
§5.28, §5.40 y §5.43 enmendados. Gate final (ZG) ✅ 30-oct (detalle en la Ronda CF).

**Ronda 38 · CF2 (02-nov-2026):** feedback de los clientes, 2.ª ronda (plan §29). **Con migración M21**
(`20261102120000_cf2_profesional_caja`). **En prod desde el 02-nov** (`c288e5d`, junto con CF; M20 y M21 aplicadas antes
del push). Título y selección de la agenda, cobro visible en agenda,
Recepción y `/sala`, encabezado único de Semana, vista Mes, anticipación y contacto del profesional en el turnero, avisos
de turno online por mail y Web Push (ADR-034), Pacientes sin plan y con profesionales, caja por profesional y reparto de %
(ADR-033); tabla [«Ronda CF2»](#ronda-cf2) en §2. Enmiendas: SR-D5I (la Secretaria ve «Cobrado hoy») y criterio de
«Última visita».

**Ronda 39 · CF3 (04-nov-2026):** feedback de los clientes, 3.ª ronda (plan §30). **Con migración M22**
(`20261104120000_cf3_precios_sede`). **En prod desde el 05-nov** (commiteada junto con CF3b; M22-M24 aplicadas antes
del push). Precio por profesional
(ADR-035, enmienda §5.5), autoconfiguración del profesional en «Mi agenda», link propio del turnero, compartir desde
el perfil del paciente, sede digital `/<slug>` (ADR-036); tabla [«Ronda CF3»](#ronda-cf3) en §2; §5.5 enmendado y
§5.82-87 nuevos.

**Ronda 40 · CF3b (05-nov-2026):** decisiones y pedidos de Martin del 05-nov sobre CF3. **Con migraciones M23**
(`20261105120000_cf3_co_titular`) **y M24** (`20261105130000_cf3_practitioner_photo`), en prod desde el 05-nov con M22
(RUNBOOK «M23 en prod» y «M24 en prod»). Marca TMP (paleta `tmp`, logo en la app, encabezado
con foto en la sede), servicios con «Para todo el consultorio», co-titular (ADR-037), matrícula de la persona y foto de
la persona (ADR-038); tabla [«Ronda CF3b»](#ronda-cf3b) en §2; §5.86 enmendado y §5.88-90 nuevos.

**Ronda 41 · CF4 (09-nov-2026):** bug del guardado, riesgos medios, Mercado Pago listo, avisos push y roles de base (plan
§31). **Con migración M25** (`20261109120000_cf4_version_servicios_avisos`, solo en local; orden para prod en RUNBOOK
«M25 en prod»). Commits `e91db22`..`d92736b`, **sin push**. Cursor de los botones deshabilitados, M1-M4 y M6, pasarela de
15 min (D-CF4-11, reemplaza TP-D24), avisos push por evento (ADR-039, enmienda D-CF2-20), «Profesional», Diagnóstico
afuera, «Configuración» para todo miembro, herramientas de roles; tabla [«Ronda CF4»](#ronda-cf4) en §2.

**Ronda 42 · CF5a (10-nov-2026):** guardado que responde y Mercado Pago sin huecos (plan §32). **Con migración M26**
(`20261110120000_cf5_cobros_imputacion`, solo en local; orden para prod en RUNBOOK «M26 en prod»). Commits
`458c87c`..`bec01de` + fixers del cierre, **sin push**. Núcleo del guardado (`useSaveAction`), núcleo de links, Inicio por
rol, imputar y reintegrar cobros (ADR-040), bloqueos que anulan reservas en pasarela, `/pagar` sin doble cobro, aviso
«Reconectá»; tabla [«Ronda CF5»](#ronda-cf5) en §2; §5.4/62/65 enmendados, §5.91-93 nuevos.

**Ronda 43 · CF5b y CF5c (10-nov-2026):** sin migración. **CF5b** (`9f1d819`, `b2dd0cc`, `a607566`): el resto del
guardado área por área sobre el núcleo (`useSaveAction`, `useLightSave` en superficies públicas, `usePlatformSave` en
Plataforma), ratchets del guardado y separadores fijados en **0**, Ficha › Turnos recarga planes y saldos, mails sin
separadores. **CF5c** (`d62fed2`, `ac336c3`, `8e4b497`, `57907c6`): Mes con «Turnos» y «Carga» (enmienda D-CF2-7). Tabla
en [«Ronda CF5»](#ronda-cf5); gate ✅ (10-nov).

**Ronda 44 · MB2 (10/11-nov-2026):** mobile completo (plan §33a). **Sin migración.** Commits `58ad790`/`00ae0d5` (Ola 0),
`7fd8342`, `737d9b9`, `bb07cf6` y `572d0dd`, **sin push** (va después del Bloque C, decisión de Martin del 11-nov). Modo
tablet por dispositivo (ADR-042), barra flotante, riel con «Más», guía de instalación y logo del consultorio en el shell
(ADR-045, parte de MB2), «Agregar a mi calendario» (C-CAL), ficha rápida, R-MB-01..33 y targets < 44 de 767 a 329; tabla,
decisiones pendientes y Bloque C en [«Ronda MB2+PP»](#ronda-mb2-pp) en §2.

**Ronda 45 · PP (11/12-nov-2026):** portal del paciente (plan §33b). **Con migraciones M27 y M28.** Commits `9128c60`
(W0a, M27) .. `96ea521` (Z) + PP-ZF4/DOC, **sin push**. Identidad del paciente con código por email + Google + Facebook
(ADR-043), autogestión con reintegro automático y cobro por plan (ADR-044), PWA por consultorio (ADR-045, parte de PP);
tabla, decisiones pendientes y Bloque C en [«PP ✅»](#pp-cierre) dentro de «Ronda MB2+PP».

**Ronda 46 · F2 (12-nov-2026):** «Por cobrar → Obra social» del feedback del 12-nov (commit `36aa612`). **Sin
migración**: versión 3A (copago del turno en $ 0, «Cobrar al paciente»); la 4B entró con BC3 dentro de **M33**
(«Ronda BC3»). F1 (fotos de ejercicios) → Bloque C con **M31**. Tabla en [«Ronda F2»](#ronda-f2).

**Ronda 47 · BC1 (12/13-nov-2026):** Bloque C, tanda 1: Importar pacientes ∥ Reportes base (plan
`necesito-que-asumas-el-prancy-rossum.md` §34.4). **Con migración M30** (`20261112120000_bc_import_pacientes`, solo en
local; orden para prod en RUNBOOK «M30 en prod»). Rama `dev-bloque-c`: `20938e4` (W0) .. `05bd2d7` (W3) → `13ab07b`
(W4 + Z), **sin push**. Import de drapp o cualquier planilla con un paciente por DNI normalizado, contacto no
único, staging, tramos, deshacer que archiva y auto-asignación por trigger (ADR-047); Reportes con 4 bloques, plata por
rol, paridad con Caja y Excel en el server (ADR-049). Tabla, defaults revertibles y decisiones en
[«Ronda BC1»](#ronda-bc1); §5.94-97 nuevos.

**Ronda 48 · F1 (13-nov-2026):** ejercicios con imágenes 4:5, galería y compartir de varias maneras (feedback del 12-nov,
`wip-20/bc-design-f1.md`). **Con migración M31** (`20261113120000_bc_ejercicios`, solo en local; orden para prod en
RUNBOOK «M31 en prod», después de M30, con el bucket `exercise-media` verificado antes). Rama `dev-bloque-c`: `6378c44`
(W0) · `e1be006` (W1) · `829fbda` (W2) + W3/Z sin commit al cierre, **sin push**. `ExerciseImage` aparte de
`ExerciseMedia`, link `/e/<code>` sin oráculo ni PHI, peso y descanso, REQ3 mínimo (ADR-051). Tabla, defaults y
decisiones en [«Ronda F1»](#ronda-f1); §5.98-100 nuevos.

**Ronda 49 · BC2 (13/14-nov-2026):** HC por registro (decisiones 1 y 7-10 de Martin, `wip-20/bc-design-hcr.md`). **Con
migración M32** (`20261114120000_bc_hc_por_registro`, solo en local; orden para prod en RUNBOOK «M32 en prod», después de
M31, fuera del horario del turnero y con el mensaje a TMP antes). Rama `dev-bloque-c`: `192146c` (W0) · `55efc3a` (W1) ·
`c6045c4` (W2) · `1b701de` (W3) + Z sin commit al cierre, **sin push**. `full` = datos, resolver único por registro,
`ClinicalAccessGrant`, resumen por autor, custodia y suplente con confirmación (ADR-046). Tabla, PA-1..14, D-HCR-1..8 y
decisiones abiertas en [«Ronda BC2»](#ronda-bc2); §5.6, §5.50 y §5.54 enmendados, §5.101-104 nuevos.

**Ronda 50 · BC3 (14-nov-2026):** cargos por ausencia, plazos y seña por profesional, regla del portal tarde, Reportes+
y la 4B de F2 (decisiones 15-18, 29 y 31-34 de Martin, `wip-20/bc-design-aus.md`).
- **Con migración M33** (`20261115120000_bc_cargos_ausencia`), solo en local. El orden para prod está en RUNBOOK «M33 en
  prod»: después de M32, fuera del horario del turnero y con `pre.M33.liveHolds` = 0.
- Rama `dev-bloque-c`: `31e1275` (W0) · `a4c109c` (W1) · `61cd1c6` (W2) · `1df2f1d` (W3), más W4 y Z sin commit al cierre,
  **sin push**.
- Qué entra (ADR-048):
  - rastro de cierre que estampa la base;
  - `PractitionerBookingPolicy` con herencia;
  - `AbsenceFeeRule` versionada;
  - `BookingFee` con guard;
  - la mayor entre la seña y la multa;
  - `feePrompt`;
  - el link de MP con `feeId`;
  - la regla del portal tarde;
  - Reportes+ y la 4B.
- Tabla, §H, D-AUS / D-4B y decisiones abiertas en [«Ronda BC3»](#ronda-bc3). ADR-040 y ADR-044 enmendadas, nota en
  ADR-033, §5.105-108 nuevos.

**Ronda 51 · BC4 (14-nov-2026):** Archivados, «en la app nada se borra en duro» (§34.8, `wip-20/bc-design-arc.md`).
- **Con migraciones M34** (`20261116120000_bc_archivados`, aditiva) **y M35** (`20261116130000_bc_archivados_unicos`, 4
  `DROP INDEX` aprobados), solo en local. El orden para prod está en RUNBOOK «M34+M35 en prod»: después de M33, juntas,
  fuera del horario del turnero y con `pre.M35.collisions` = 0.
- Rama `dev-bloque-c`: `b1ca7f9` (W0) · `3e7429e` (W1) · `b0daf16` (W2) · `211dc02` (W3), más W4 y Z sin commit al
  cierre, **sin push**. Con BC4 el Bloque C queda completo.
- Qué entra (ADR-050): helper único con permisos por rol y tipo, pestaña «Archivados», únicos parciales de vivos, turnos
  que se archivan cancelando (`cancelSource = 'ARCHIVE'`), archivos sin tocar el bucket, equipo y cuenta del paciente
  archivables, guard estático C-ARC6 y retención sin purga de lo archivado.
- Tabla, §A, §H, D-ARC y decisiones abiertas en [«Ronda BC4»](#ronda-bc4). Enmiendas de C-IMP1, D-IMP-5, D-REP-3 /
  C-REP4, D-HCR-7, HCR-ZF1-H1 y G3 / D-PP-20; §5.109-111 nuevos.

**Ronda 52 · CZ (15-nov-2026):** cierre del Bloque C (§35): las decisiones del 15-nov con código y **M33b**
(`20261117120000_bc_guardas_import_autor`). Commits `e2644d2` · `19e8f37` · `2a91254` · `dc18dd3` · `f843f84`; **en prod
desde el 16-nov** con el push único M25 → M35 + M33b. Tabla y decisiones en [«Ronda CZ»](#ronda-cz).

**Ronda 53 · CF6a (17-nov-2026):** ejercicios por profesional («Solo yo» / «Todo el consultorio», ADR-053), guardas de
M36, pendientes de CZ (ZA-1, CZ-MIG-H5, ZG-3/4), «Restaurar miembro» en Plataforma, historial de la multa, cargos por
profesional en Reportes y Reportes en los planes (§36, `wip-20/cf6-design-a.md` y `cf6-design-psm.md` §B.7).
- **Con migraciones M36** (`20261118120000_cf6_guardas`) **y M37** (`20261119120000_cf6_ejercicios_autor`), aditivas, solo
  en local. Salen con el push único de CF6 al final de CF6c (M36 → M37 → M38 → M39; RUNBOOK «M36 en prod» y «M37 en
  prod»).
- `develop`: `24167af` (Paso 0) · `45e9353` (W0a) · `13276e4` (W0b) · `4aaee8b` (W1) · `dc6f07a` (W2) · `d0317bd` (W3) ·
  `05884eb` (W4), más Z sin commit al cierre, **sin push**. Gate ZG ✅ salvo `[HCR-E2E5]` intermitente (ZG-4/ZG-5).
- Tabla, decisiones y cierres en [«Ronda CF6a»](#ronda-cf6a). Enmiendas de C-EJP1/5/6/8/9/13, C-CZP4, C-MH1/3, C-RC1/4 y
  C-ARC1; ADR-048/049/050 enmendadas; §5.112-115 nuevos.

**Ronda 54 · CF6b (18-nov-2026):** seña y multa propias del plan (ADR-052; §36, `wip-20/cf6-design-psm.md` §B.0-B.6).
- **Con migración M38** (`20261120120000_cf6_plan_sena_multa`), aditiva, solo en local. Sale con el push único de CF6 al
  final de CF6c, tercera (M36 → M37 → M38 → M39; RUNBOOK «M38 en prod»).
- `develop`: `44e5d84` (W0) · `4431a10` (W1) · `c306890` (W2) · `0008c8e` (W3) · `ea2264f` (W4), más Z sin commit al
  cierre, **sin push**. Gate ZG ✅ a la primera (E2E 310 ✓ · 0 ✗).
- Tabla, decisiones de plata y cierres en [«Ronda CF6b»](#ronda-cf6b). Enmiendas de C-PSM4, C-PSM8, C-PSM13 y C-PSM16;
  ADR-044/048/049 enmendadas; §5.116-122 nuevos.

**Ronda 55 · CF6c (18-nov-2026):** supresión a pedido del titular (ADR-054) y legales listos para el abogado (§36,
`wip-20/cf6-design-sup-leg.md` §C.00-C.8).
- **Con migración M39** (`20261121120000_cf6_supresion`), aditiva, solo en local. Sale con el push único de CF6, cuarta y
  última (M36 → M37 → M38 → M39; RUNBOOK «Push único de CF6» y «M39 en prod»).
- `develop`: `72a5095` (W0) · `50f0261` (W1) · `24550b2` (W2) · `ccff31a` (W3) · `c08682b` (W4), más Z sin commit al
  cierre, **sin push**. Gate ZG ✅ (gate final de CF6 entero; E2E 327 ✓, el único ✗ fue un assert del propio gate).
- Tabla, decisiones y cierres en [«Ronda CF6c»](#ronda-cf6c). Enmiendas de C-SUP1/2/3/4/5/6/7/8/9/10 y C-LEG3/4/5; ADR-054
  nueva y ADR-050 enmendada; §5.123-130 nuevos.

**Ronda 56 · CF6d (18-nov-2026):** QA y feedback del cliente antes del push único (ADR-055; §37, `wip-20/cf6d-design.md`).
- **Con migración M40** (`20261122120000_cf6d_nota_consultorio`), aditiva, solo en local. Sale con el push único de CF6,
  quinta y última (M36 → M40), sin importaciones abiertas; RUNBOOK «Push único de CF6» y «M40 en prod».
- `develop`: `2cb370b` (W0) · `ad054c4` (W1) · `e40feae` (W2) · `a53ef31` (W3) · `2ef86cd` (W4), más Z sin commit al
  cierre, **sin push**. Gate ZG ✅ (gate final de CF6 + CF6d; E2E 349 ✓ · 0 ✗ · 0 flaky).
- Tabla, decisiones del 18-nov, lo que decide Martin y el [recap de pendientes de CF6](#cf6-recap) en [«Ronda
  CF6d»](#ronda-cf6d). ADR-055 nueva; ADR-047/052/054 y C-CZP4, C-EJP13, C-RM5, C-PSM16 enmendadas; §5.113 reescrito y
  §5.131-137 nuevos.

**Ronda 57 · GA (19-nov-2026):** arranque del plan §38 («GA»: cara pública, marca, ayuda, cobros y nivel enterprise;
`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`) en la rama `refactor-landing-social-manual`.
- **Sin migración** (M41-M45 reservadas, renumeradas el 20-nov, ninguna escrita). Commits locales `4c88899` (tanda 1) ·
  `1ff0d31` (WEB-0) · `0f567ec` (SIT-0) · `2292b8c` (ronda 2: LAB-4, landing v2, planes v2, SIT-D y LOAD-0), **sin push**.
- Prototipos e informes para elegir (LAB-1/2/3, SET-0, AYU-0, BIL-0, SIT-0, MKT-0, TRF-0), la auditoría enterprise ENT-0 y
  el único código: WEB-0 (slugs reservados con su precheck, `brand-kit/` fuera del build, Salas desde Consultorio).
- Decisiones del 19-nov y del 20-nov, hallazgos de WEB-0, resumen de ENT-0 y lo que falta decidir en [«Ronda GA»](#ronda-ga).

**Ronda 58 · GA corrida 6 (21-nov-2026):** OFE (oferta configurable desde Plataforma › Precios) y SIT (sitio del consultorio
en niveles, `/consultorios`). **Tres migraciones solo en local:** M41 `ga_planes_oferta`, M42 `ga_sitio_niveles` y M42b
`ga_sesiones_revocadas` (salen en el push único después de M40). Commits `b2fe601` (W0) · `4f230bb` (W1a) · `af55aa1` (W1b)
· `3d1b76f` (W2a) · `cc6045b` (W2b) · `ac2ae32` (Z), sin push. ADR-056. Hallazgos C6-ZA-1..11 y C6-QA-1..3 ✅, defaults
sin confirmar y pendientes en [«Ronda GA · corrida 6»](#ronda-ga-c6).

**Ronda 59 · GA corrida 7 (21-nov-2026):** SET (Configuración en 8 secciones, hogar único, buscador, portal «Mi cuenta» /
«Mis datos» y seguridad de la cuenta con corte de sesiones en el acto) + MKT-3 (videos). **Sin migración nueva:** usa M42b
de la corrida 6. Commits `14727f1` (SET-1 + MKT-3) · `b760182` (SET-2) · `fff3a04` (SET-3a) · `43efb03` (SET-3b) ·
`5828c67` (Z), sin push. ADR-061. Hallazgos C7-ZA-1..11 y C7-QA-1..6 ✅; defaults, pendientes y el
[recap de decisiones de las corridas 6 y 7](#ga-c67-recap) en [«Ronda GA · corrida 7»](#ronda-ga-c7).

**Ronda 60 · GA tanda WA2 (24/25-nov-2026):** WhatsApp v2 (remitente por turno, «Mi WhatsApp» con coexistencia,
cancelación, recordatorio único, respuesta propia, consentimiento por defecto), teléfonos E.164 con `PhoneInput`, modal
«Nuevo turno» servicio → días → horas, precios de lista, `/condiciones` con los botones del pie y redes sin montos. **Dos
migraciones solo en local:** M42c `ga_wa2_whatsapp_v2` y M42d `ga_precios_lista_anual` (salen en el push único después de
M42b). Commits `446ae0cb` (W0) … `b821e5ec` (Z), sin push. ADR-062. Hallazgos ZA-1..4 y ZB-1..9 ✅; defaults, pendientes y
preguntas en [«Ronda GA · WA2»](#ronda-ga-wa2).

**Ronda 61 · GA salida a prod (26-nov-2026):** guía del push único M36 → M42d desde la rama `refactor-landing-social-manual`
(plan §14 de `…-nifty-flask.md`): runbook, `KINESOFT_CONFIRM_PROD` en todo precheck, tareas de consola de Martin
([EXTERNAL-CONFIG «Salida a prod GA · 26-nov»](EXTERNAL-CONFIG.md#salida-ga-26nov) y [«GA4, Search Console y Bing»](EXTERNAL-CONFIG.md#ga4-gsc)),
checklist de QA en prod con consultorios de QA ([QA «Salida a prod GA · 26-nov»](QA.md#salida-ga-26nov)) y pregunta A25 de analítica
al abogado. El hallazgo del alta (Titular que no atiende con prueba de 0 días, `lib/onboarding.ts`) lo corrige A1 de esa guía (plan §14.3), con `[GA-GO-ALTA1..2]`.

**Ronda 62 · GA hotfix post-deploy (29/30-nov-2026):** reportes de Martin y del cliente con la salida a prod ya hecha: pasaporte
opcional en todo lo del paciente, turnero (barra «Continuar», «+54» para extranjeros, «Más datos…», tarjeta de estado de la
gestión), mails al email tipeado, agenda (sin «1 de 1» de más, tarjetas por ancho), precios («Pago anualizado» / «Pago mensual»),
sitio (tarjetas de profesionales con foto), nota del consultorio recortada, «Eliminar» turno y paciente (también para la
Secretaría) y la X «No mostrar» de un cancelado. **Una migración, solo en local:** M42e `hf_pasaporte`
(`20261130120000_hf_pasaporte`, sha `dcb6d079…`), pendiente en prod. Sin commit al escribir esto (working tree). Sesiones
`HF-MIG/PASS/TRN/MAIL/AG/WEB/NOTE/ARC/HIDE`, tests `[HF-*]`. Tabla, defaults sin confirmar y lo que quedó afuera en
[«Ronda GA · hotfix post-deploy»](#ronda-ga-hf).

> **Estado en prod (26-nov):** T3..PV desde el reset del 29/30-oct (M12..M19), CF y CF2 desde el 02-nov (M20, M21), CF3 y
> CF3b desde el 05-nov (M22-M24), y CF4 → CZ desde el 16-nov (push único M25 → M35 + M33b; 63 migraciones en prod,
> `origin/main` = `f843f84`). Los «solo en local / sin push» de las rondas de arriba son del día en que cerraron.
> **CF6 + CF6d** (§36 y §37 del plan maestro): CF6a, CF6b, CF6c y CF6d ✅ en `develop` (M36 → M40 solo en local). **GA**
> (§38, 19-nov) corre en la rama `refactor-landing-social-manual` (HEAD `59ebedac`; `develop` es su ancestro): corridas 1-7 y la
> **tanda WA2** (25-nov) ✅ en local, con M41, M42 y M42b (corridas 6 y 7), **M42c** `ga_wa2_whatsapp_v2` y **M42d**
> `ga_precios_lista_anual` (WA2); local 73, prod 63. M43-M45 reservadas (BIL y TRF). **Falta el push único M36 → M42d** (diez
> migraciones, guiado por chat, [RUNBOOK](MIGRACIONES-RUNBOOK.md#push-ga-26nov)), y después los pushes A y B de legales con el
> abogado.
>
> **Estado en prod (30-nov), manda sobre el de arriba:** el push único **M36 → M42d** salió el **29-nov** (prod con 73
> migraciones, `main` = `17473858`; paso A de la salida en `579fbbf3`; precios 23.400 / 78.900 / 136.900 ya en M42d). El hotfix
> del 29/30-nov vive en el working tree con **M42e** `hf_pasaporte` (local 74, **pendiente en prod**,
> [RUNBOOK «M42e en prod»](MIGRACIONES-RUNBOOK.md#m42e)). M43-M45 siguen reservadas; los pushes A y B de legales siguen con el abogado.

## Cómo leer la severidad

| Severidad | Criterio |
|---|---|
| **crítica** | Fuga/pérdida de datos, pérdida de dinero, o corrupción silenciosa alcanzable en prod |
| **alta** | Bug de lógica que el usuario ve, o deuda que bloquea escalar / vender |
| **media** | Riesgo latente (hoy mitigado por otra capa) o inconsistencia acotada |
| **baja** | Pulido, consistencia cosmética, deuda sin impacto inmediato |

Bucket (quién resuelve): **A** código directo · **B** hardening con decisión de alcance ·
**C** config externa del dueño · **D** legal/negocio · **E** marca.

---

## 0. Causa raíz arquitectónica (el hallazgo que orienta todo el plan)

> **Actualización 2026-09-29:** esta sección describe el estado del 2026-07-22. Desde la Ronda 4 RLS está
> **completa en código** (`runWithRls` en ~22 módulos, canal dual `prisma`/`prismaService`, policies en
> `20260725120000_rls_policies`) y **aplicada en local** con el rol `kinesoft_app`. **En PROD sigue sin
> aplicarse** hasta que el dueño haga el flip del rol: allí el `where tenantId` a mano sigue siendo la única
> barrera, y los chequeos de FK saltean RLS (los ids de entrada se validan contra el tenant). Se conserva el
> texto original como historia.

**La segunda capa de aislamiento multi-tenant (RLS) es estructuralmente inerte.** No es un bug
suelto: es una condición de fondo que explica varios findings a la vez.

- Las policies existen y están `ENABLE + FORCE` en 17 tablas (`prisma/migrations/policies.sql`),
  pero la aplicación se conecta con un rol que tiene **BYPASSRLS** (dev: superuser `kinesoft` del
  Docker; prod: rol `postgres.<ref>` de Supabase). Un rol con BYPASSRLS/SUPERUSER **ignora RLS
  incluso con FORCE** → ninguna policy se evaluó jamás en runtime.
- `runWithRls` (que setea el GUC `app.current_tenant_id`) solo está cableado en `lib/patients.ts`
  y `lib/bookings.ts`. Las demás mutaciones usan `prisma` plano.
- 9 tablas con `tenantId` no figuran ni en las policies ni en el auto-filtro de `lib/db.ts`.

**Consecuencia:** hoy el aislamiento depende **100% del filtro `where: { tenantId }` a mano** en
cada query (que sí está presente y es correcto — ver preserve). La "defensa en dos capas" que
describen ARCHITECTURE.md y SECURITY.md es, a día de hoy, **una sola capa**. Activar RLS de verdad
es un workstream **acoplado y todo-o-nada** (rol sin BYPASSRLS + GUC en todos los módulos +
policies faltantes), no tres fixes sueltos → ver Ola 2.2 del ROADMAP. Findings:
[F-B3](#f-b3), [F-B4](#f-b4), [F-B2](#f-b2), y los menores `batch-fuera-de-runwithrls`,
`gettenantprisma-dead-code`, `rls-coverage-gaps`.

> **Enmarcado para no-técnicos:** las primeras olas de hardening (higiene de entorno, recableo del
> flujo crítico, RLS real, tests) son "fundación invisible" — trabajo sin impacto visual que
> habilita todo lo demás. No es estancamiento; es secuencia deliberada.

---

## 1. Findings confirmados (crítico / alto) — detalle

Formato por finding: ubicación · clase del catálogo · bucket · severidad (→ ajuste de la
verificación adversarial si hubo) · descripción · acción. El **slug** es el ancla que referencia
el ROADMAP.

### <a id="f-b1"></a>F-B1 — `booking-hard-delete-payment-cascade` · Borrar un turno destruye su registro de pago
- **Ubicación:** `lib/bookings.ts:594` (`deleteBooking`) + `prisma/schema.prisma:853` (`Payment.onDelete: Cascade`)
- **Clase:** C-INT (soft-delete con evidencia) · **Bucket:** B · **Severidad:** alta → **crítica** (escalada en verificación)
- **Descripción:** `deleteBooking` hace `tx.booking.delete` físico, sin flag de soft-delete
  (`Booking` no tiene `archivedAt`). El FK `Payment.booking` es `onDelete: Cascade`, así que borrar
  un turno **pagado** destruye en silencio el `Payment` asociado (`amountCents`, `externalId` de MP,
  `rawPayload` de conciliación) además del `copagoCents`/`insurerPaidAt` del propio turno. No queda
  rastro para auditar ni reconciliar el cobro. Cableado desde la agenda, el booking-drawer y el
  perfil de paciente.
- **Acción:** (1) `Payment.onDelete → Restrict` + migración del FK; (2) `deleteBooking` carga el
  `Payment`/`paymentStatus` antes de borrar y **rechaza** (o soft-delete) si existe pago o
  `paymentStatus ∈ {AUTHORIZED, PAID, REFUNDED}`. → sesión `delete-guard-booking`.

### <a id="f-a1"></a>F-A1 — `c3-payment-amount` · El webhook valida el monto contra el precio vivo, no contra un monto anclado
- **Ubicación:** `lib/mercadopago.ts:183`; checkouts en `app/api/booking/checkout/route.ts:~72` y `lib/public-booking.ts:~330`
- **Clase:** C-INT · **Bucket:** A · **Severidad:** crítica → **alta**
- **Descripción:** `consumeWebhook` compara `capturedCents` contra `booking.service.priceCents`
  **vivo**. El `Payment` se crea recién dentro del webhook, no en el checkout, así que un cambio de
  precio o de `copagoCents` entre el inicio del checkout y el settlement no queda anclado: un pago
  legítimo al precio viejo puede rechazarse, o uno menor pasar. (Este es el ítem **C3** que
  AUDIT.md de junio dejó abierto.)
- **Acción:** migración `Payment.expectedAmountCents Int`; crear la fila `Payment` en **ambos**
  checkouts al generar la preferencia con `expectedAmountCents`; comparar el webhook contra ese
  monto y persistir `Payment FAILED` en caso de mismatch (no perder traza). → sesión
  `payment-amount-anclado`.

### <a id="f-a2"></a>F-A2 — `public-booking-slots-host-tz` · La reserva pública genera y guarda turnos en la timezone del host
- **Ubicación:** `lib/public-booking.ts:113` (`new Date(input.date+"T00:00:00")`), `:117` (`getDay`), `:135` (`setHours`)
- **Clase:** C-UX-03 (fecha de negocio en UTC crudo) · **Bucket:** A · **Severidad:** crítica → **alta**
- **Descripción:** en prod (Vercel/Supabase = UTC) el paciente elige un slot rotulado p.ej. "08:00"
  pero el turno queda guardado a las 08:00 UTC = **05:00 AR**; la agenda del kine (que sí renderiza
  en AR) lo muestra a las 05:00. Además solo aparecen slots de mañana y el chequeo de choques usa
  una ventana corrida 3h. Es el flujo que **cobra por Mercado Pago**, así que el bug toca dinero.
  Se oculta en dev AR-local y solo explota en prod UTC.
- **Acción:** construir cada slot como instante AR con `localToARIso`; derivar `dayStart`/`dayEnd`
  y el dow con los helpers de `lib/datetime-ar.ts`; label con `timeZone` AR. → sesión
  `fix-public-booking-tz`.

### <a id="f-a3"></a>F-A3 — `timeline-oncreate-wrong-day-hour` · Click en el timeline precarga el turno en HOY y con la hora desfasada
- **Ubicación:** `components/agenda/agenda-client.tsx:737-743` (TimelineView)
- **Clase:** C-UX-03 · **Bucket:** A · **Severidad:** **alta** — *causa raíz dominante del síntoma QA "los turnos se crean en cualquier día"*
- **Descripción:** `const baseIso = new Date(new Date(bookings[0]?.scheduledFor ?? new Date()).setHours(h,0,0,0)).toISOString()`.
  Dos fallas: (1) **DÍA** — si el día visible no tiene ningún turno, `bookings[0]` es `undefined` y
  cae en `new Date()` = **HOY real**, no el día que el kine está mirando; (2) **HORA** — `setHours`
  usa wall-clock del host, así que en prod UTC el turno queda **-3h**. Es el único punto del
  pipeline de fechas de la agenda que sobrevivió sin migrar a AR (el resto —parseDate, startOfWeek,
  navigate, batch— ya está correcto).
- **Acción:** threadear `todayKey` (ya disponible en el padre) a TimelineView y construir `baseIso`
  con `localToARIso(\`${todayKey}T${hh}:00\`)`; eliminar el patrón `bookings[0] ?? new Date()` +
  `setHours` + `toISOString`. → sesión `fix-timeline-oncreate` (cubre también el menor
  `agenda-client-emptyslot-sethours`).

### <a id="f-a4"></a>F-A4 — `suggest-next-free-slot-host-tz` · La sugerencia de "próximo turno libre" evalúa horario en el host
- **Ubicación:** `lib/bookings.ts:246-251` (`suggestNextFreeSlot`)
- **Clase:** C-UX-03 · **Bucket:** A · **Severidad:** **alta**
- **Descripción:** el walker usa `cursor.getDay()`/`getHours()` (host-tz) contra
  `businessHoursStart/End` que son horas **AR**. En host UTC evalúa con 3h de corrimiento y puede
  saltear el sábado o incluir domingos. Inconsistencia dentro del mismo archivo, que ya importa y
  usa `toARDow` correctamente en `createRecurringBookings`.
- **Acción:** `toARDow`/`toARHour` para el gate de dow y horario; dejar el redondeo a 15 min tal
  cual (AR no tiene DST). → sesión `fix-bookings-tz` (con el menor `getdaycounts-utc-slice`).

### <a id="f-a5"></a>F-A5 — `seguimiento-today-bucket-and-display` · El bucket "Hoy" de Seguimiento y su display están en host-tz
- **Ubicación:** `app/(app)/seguimiento/page.tsx:13-17` y `:147`
- **Clase:** C-UX-03 · **Bucket:** A · **Severidad:** **alta**
- **Descripción:** Server Component (host UTC): `todayStart/End` se calculan con `new Date()` +
  `setHours` en host-tz, así que la ventana "Hoy" es `[21:00 AR ayer, 21:00 AR hoy)`; una sesión de
  las 22:00 AR de hoy salta a "Próximas" y una de anoche cuenta como hoy. El display usa
  `toLocaleString` sin `timeZone`.
- **Acción:** anclar límites al día AR con `toARDateKey`/`localToARIso`; `timeZone` AR en el
  display. → sesión `tz-vistas`.

### <a id="f-a6"></a>F-A6 — `search-booking-toLocale-no-tz` · La búsqueda global formatea el horario del turno sin timezone AR
- **Ubicación:** `lib/search.ts:140` y `:148`
- **Clase:** C-UX-03 · **Bucket:** A · **Severidad:** **alta**
- **Descripción:** `search.ts` es `"use server"` (host UTC). El sublabel usa `toLocaleString('es-AR')`
  sin `timeZone`, y el href de "ver en agenda" usa `toISOString().slice(0,10)` (fecha UTC) → para
  turnos de la noche apunta al día equivocado.
- **Acción:** `timeZone` AR en el formateo; `toARDateKey` para el date-link. → sesión `tz-vistas`.

### <a id="f-a7"></a>F-A7 — `portal-session-date-no-tz` · El portal del paciente muestra la fecha de sesión sin timezone AR
- **Ubicación:** `app/(portal)/portal/c/[slug]/page.tsx:193`
- **Clase:** C-UX-03 · **Bucket:** A · **Severidad:** alta → **media**
- **Descripción:** Server Component (host UTC): `toLocaleDateString('es-AR', {...})` sin `timeZone`
  para sesiones de tarde/noche; inconsistente con el bloque hermano `nextSession` del mismo archivo
  (línea 129) que sí usa AR.
- **Acción:** espejar el bloque hermano con `timeZone` AR (o formatter AR reutilizable). → sesión `tz-vistas`.

### <a id="f-a8"></a>F-A8 — `login-sin-feedback-error` · El login nunca muestra el error de credenciales
- **Ubicación:** `app/(auth)/login/page.tsx` + `components/screens/login-screen.tsx:189`
- **Clase:** C-UX (error accionable) · **Bucket:** A · **Severidad:** **alta**
- **Descripción:** el form postea a `/api/auth/sign-in` que redirige a `/login?error=...`, pero
  `LoginPage` renderiza `<LoginScreen/>` sin props y `LoginScreen` no lee `searchParams`. El query
  se pierde y el usuario reintenta a ciegas. Es la única pantalla de auth así (signup y forgot sí
  manejan error). El texto de error ya está en español.
- **Acción:** threadear `searchParams.error` a `LoginScreen` y renderizar un banner condicional.
  → sesión `login-error-feedback`.

### <a id="f-a9"></a>F-A9 — `practitioner-userid-unique-blocks-multitenant` · Un kine no puede pertenecer a dos consultorios

> 🟢 **Cerrado en IAM-1 (Ronda 21, 14-oct-2026):** M6 lo hace único por `(tenantId, userId)`. Ver ADR-008.
- **Ubicación:** `prisma/schema.prisma:123` (`Practitioner.userId String @unique`) + `lib/session.ts:75-81`
- **Clase:** C-SEC-07 (unicidad global vs tenant-scoped) · **Bucket:** A · **Severidad:** **alta**
- **Descripción:** `Membership` es N:N y `session.ts` documenta "switch between tenants", pero
  `Practitioner.userId` es `@unique` **global**: un kine invitado a un 2º consultorio queda
  bloqueado — accept-action no le crea `Practitioner` en el 2º tenant, y `buildActor` exige un
  `Practitioner` en el tenant elegido → `throw Unauthenticated`. Es la **única línea** que bloquea
  el modelo multi-profesional; el resto del schema ya lo soporta. Regla de dominio del dueño: *un
  kine puede ocupar silla en N consultorios* → esto hay que arreglarlo.
- **Acción:** `@@unique([tenantId, userId])` (quitar el `@unique` global); `UserProfile.practitioner`
  → array; accept-action crea **siempre** el `Practitioner` del tenant; fix de `scripts/create-tenant.ts`.
  → sesión `practitioner-multi-tenant` (Etapa 2, requiere migración).

### <a id="f-b2"></a>F-B2 — `tenant-tables-sin-rls-ni-filtro` · 9 tablas tenant-scoped sin RLS ni auto-filtro
- **Ubicación:** `prisma/migrations/policies.sql` + `lib/db.ts:29` (`TENANT_SCOPED_MODELS`)
- **Clase:** C-DB-07 · **Bucket:** B · **Severidad:** crítica → **media** (mitigado por el `where` a mano)
- **Descripción:** `Insurer` (dinero), `PatientFile` (PHI), `PatientShare` (control de acceso),
  `Invitation`, `Notification`, `Favorite`, `PlanTemplate`, `UserPreferences` y `DismissedReminder`
  tienen `tenantId` pero no están ni en `policies.sql` (sin RLS) ni en `TENANT_SCOPED_MODELS`. El
  aislamiento depende 100% del `where: { tenantId }` manual. Se agregaron en sprints 13-18 y nadie
  las sumó a ninguna de las dos capas (no había guard que lo detectara — ver F-B11).
- **Acción:** prioridad por drift real: PatientFile (PHI), PatientShare (acceso), Insurer (pricing)
  primero. → sesión `policies-tablas-faltantes` (Ola 2.2, después del rol sin BYPASSRLS).

### <a id="f-b3"></a>F-B3 — `rls-bypassed-by-superuser-role` · El rol de conexión bypassea RLS
- **Ubicación:** prod `.env` `DATABASE_URL` (rol `postgres.<ref>`, BYPASSRLS); dev `docker-compose.yml:18` (`POSTGRES_USER: kinesoft`, superuser)
- **Clase:** C-DB-08 · **Bucket:** B · **Severidad:** alta → **media** (porque hoy el `where` a mano protege)
- **Descripción:** ver §0. `FORCE RLS` no anula BYPASSRLS ni SUPERUSER; `runWithRls` setea un GUC
  que ninguna policy llega a consultar porque el motor no aplica RLS a ese rol.
- **Acción:** provisionar un rol de login dedicado **sin** SUPERUSER/BYPASSRLS en dev y prod
  (parte del dueño en Supabase); GRANT DML; verificar con `pg_roles`. → sesión `rol-db-sin-bypassrls`
  (Ola 2.2). **Ojo:** activar esto sin cablear el GUC en todos los módulos (F-B4) rompe la app.

### <a id="f-b4"></a>F-B4 — `runwithrls-solo-en-2-modulos` · El GUC de tenant solo se setea en 2 módulos
- **Ubicación:** `lib/rls.ts:19` + `lib/db.ts:76` (`getTenantPrisma`)
- **Clase:** C-DB · **Bucket:** B · **Severidad:** alta → **media**
- **Descripción:** `runWithRls` solo se usa en `patients.ts`/`bookings.ts`. Si se corrige el rol
  (F-B3) sin migrar el resto, esas queries verían `app.current_tenant_id = NULL` → toda policy
  evalúa `FALSE` → cero filas / escrituras bloqueadas. `getTenantPrisma` (backstop app-layer) era
  además **código muerto** (menor `gettenantprisma-dead-code`; borrado en PV HD-17). La aislación en dos capas es
  estructuralmente inalcanzable en el estado actual.
- **Acción:** plegar el `SET LOCAL app.current_tenant_id` en un único cliente tenant-scoped por
  request y enrutar **todos** los módulos de dominio. → sesión `cliente-tenant-unico-guc` (Ola 2.2).

### <a id="f-b5"></a>F-B5 — `booking-overlap-race-no-cas-no-unique` · Doble-submit de turno sin defensa
- **Ubicación:** `lib/bookings.ts:301-314` (clash-check) y `:352-370` (create)
- **Clase:** C-INT-08 · **Bucket:** B · **Severidad:** alta → **media**
- **Descripción:** el clash-check y el create no comparten transacción (el propio comentario dice
  "safe outside the tx"), no hay unique compuesto ni exclusion sobre `(practitionerId, scheduledFor)`,
  y el `idempotencyKey` se genera con `randomBytes(16)` en cada llamada → el `@unique` de la columna
  nunca colisiona. Dos requests concurrentes (doble-click / reintento de red) crean dos turnos
  solapados. **No** conviene un unique/exclusion duro: rompería el sobreturno intencional.
- **Acción:** `idempotencyKey` **determinística** `${tenantId}:${practitionerId}:${slotISO}:${patientId}`
  + `upsert` (replicando `lib/public-booking.ts:314-328`); `orderBy` en el `findFirst` del
  clash-check. → sesión `booking-concurrencia` (cubre menores `conflict-findfirst-sin-orderby`,
  `booking-paid-toggles-no-optimistic-lock`, y la parte de idempotencia de `batch-create-overlap-race-and-no-rls`).

### <a id="f-b6"></a>F-B6 — `patient-hard-delete-cascades-hc` · Borrar un paciente destruye su historia clínica
- **Ubicación:** `lib/patients.ts:863-875` (`deletePatient`)
- **Clase:** C-INT (soft-delete) · **Bucket:** B · **Severidad:** alta → **media**
- **Descripción:** `deletePatient` hace `tx.patient.delete` físico y cascada `EvaScore`/`PatientFile`/
  `Coverage`/`EmergencyContact`/`PatientShare`, dejando turnos huérfanos (`SetNull`) y rompiendo la
  facturación histórica — **conviviendo** con `setPatientArchived` (`archivedAt`) que ya provee
  borrado lógico. Son dos caminos deliberados co-presentados en el mismo modal ("Archivar" vs
  "Eliminar definitivamente"). **No** eliminar la función: falta un **gate de rol**.
  Legal AR (Ley 26.529, retención de HC) hace esto sensible (bucket D).
- **Acción:** gate de rol OWNER/ADMIN en `deletePatient` (y en `deleteProgram`/`deleteSession`,
  menor `program-session-hard-delete`), reusando el patrón de `assignPatientToPractitioner`. → sesión
  `patients-integridad` (gate mínimo E1) → residual soft-delete wholesale en `soft-delete-wholesale` (E2).

### <a id="f-b7"></a>F-B7 — `sin-error-loading-boundaries` · No existe ningún error/loading boundary en toda la app
- **Ubicación:** `app/` (0 archivos `error.tsx`/`loading.tsx`/`global-error.tsx`/`not-found.tsx`; 0 `Suspense`/`ErrorBoundary`)
- **Clase:** C-UX-05 · **Bucket:** B → A (creación) · **Severidad:** alta → **media**
- **Descripción:** un fallo de datos en un Server Component (permiso, timeout, Prisma) explota en la
  pantalla default de Next ("Application error", en inglés, sin retry). El tercer estado
  (error-con-retry) no está cubierto a nivel de ruta. Skeleton solo en `patient-profile.tsx`.
- **Acción:** boundaries por route-group + `not-found.tsx`/403 en español con retry. → sesión
  `error-loading-boundaries`.

### <a id="f-b8"></a>F-B8 — `h2-oversized-components` · Componentes gigantes
- **Ubicación:** `patient-profile.tsx` (2341), `agenda-client.tsx` (2157), `diagnostico-screen.tsx` (1627), `configuracion-client.tsx` (1581), `public-booking-wizard.tsx` (1064), `biblioteca-client.tsx` (1042)
- **Clase:** deuda estructural · **Bucket:** B · **Severidad:** **alta** (bloquea testeo/mantenimiento y el trabajo paralelo)
- **Descripción:** difíciles de testear y de tocar en paralelo. Son el **cuello de botella de
  ownership** de todo el plan: muchos findings tocan `agenda-client.tsx` y `patient-profile.tsx`.
- **Acción:** trocear por tab/modal ANTES de que multi-profesional/realtime/soft-delete los toquen
  en paralelo. → Ola 2.0 (`split-agenda-client`, `split-patient-profile`, `split-diagnostico-screen`,
  `split-configuracion-y-wizard`). Cubre menores `deuda-archivos-grandes`, `provider-value-inline-bulk-select`.

### <a id="f-b9"></a>F-B9 — `no-test-suite` / `no-ci-triple-gate` / `c2-no-tests-ci` · Cero tests, cero CI
- **Ubicación:** `package.json` (sin runner ni script `test`); sin `.github/workflows/`
- **Clase:** C-TEST · **Bucket:** B · **Severidad:** crítica → **alta**
- **Descripción:** la única verificación es `tsc` + `next build` a mano. Regresiones en
  booking/copago/auth/RLS —justo las costuras de dinero y PHI— llegan a prod sin red. La pirámide de
  4 capas del manual está vacía.
- **Acción:** paso 1 barato y de alto valor (Etapa 1): CI `typecheck` + `build` como required check
  + vitest capa-1 sobre helpers YA correctos (`datetime-ar`, `format`, `resolveBookingCopagoCents`)
  para congelar la fundación **antes** de los fixes de tz. Suite completa en Ola 2.1. → sesiones
  `ci-gate-minimo` (E1) y `suite-integracion`/`ci-pipeline-completo-y-guard` (E2).

### <a id="f-b11"></a>F-B11 — `no-static-security-guard` · Falta el guard estático de seguridad en CI
- **Ubicación:** `lib/db.ts:29`, `policies.sql`, `schema.prisma` (3 listas de tablas mantenidas a mano que ya divergieron)
- **Clase:** C-SEC-08 / C-DB-07 · **Bucket:** B · **Severidad:** **alta** (pieza de mayor apalancamiento del estándar de testing)
- **Descripción:** schema (20 modelos con `tenantId`), `TENANT_SCOPED_MODELS` (9) y `policies.sql`
  (17) deben sincronizarse a mano y ya divergieron (F-B2). Nada mecánico falla el build cuando una
  tabla nueva con `tenantId` queda fuera de RLS/auto-filtro, ni cuando el admin client aparece fuera
  de allowlist.
- **Acción:** `scripts/guard-tenant-isolation.mjs` (Node, sin deps) que parsea las 3 fuentes y falla
  ante drift. → sesión `ci-pipeline-completo-y-guard` (Ola 2.1). Detalle en [TESTING.md](TESTING.md).

### <a id="f-b12"></a>F-B12 — `no-saas-billing-charge-clinic` · No existe billing SaaS para cobrarle al consultorio
- **Ubicación:** `lib/mercadopago.ts` (solo checkout de turnos del paciente)
- **Clase:** gap de producto · **Bucket:** B · **Severidad:** **alta** (sin esto no hay SaaS vendible)
- **Descripción:** MP se usa exclusivamente para el copago del paciente. No hay modelo `Subscription`,
  ni preapproval/pago recurrente del tenant, ni facturas de suscripción, ni webhook que active/
  desactive el plan del consultorio. Regla de dominio del dueño: *cada consultorio paga su plan; los
  profesionales no son quienes pagan.*
- **Acción:** modelo `Subscription(tenantId, plan, mpPreapprovalId, status, currentPeriodEnd, seats)`
  + integración MP Preapproval separada del checkout de turnos. → Ola 2.4 (`subscription-entitlements`,
  `mp-preapproval-webhook`, `paywall-trial-ui`, `seats-limits`).
- **Estado (15-oct, PL):** 🟢 en local con **cobro manual** (PL-2b, ADR-016): `SaasCharge`/`SaasPayment` (M8), cargos
  por período, vencidos → `PAST_DUE` con gracia, comprobantes y aprobación desde Plataforma, Configuración → Facturación
  (PL-3a). Mercado Pago (preapproval) **diferido** por decisión de Martin; la Ola 2.4 quedó superada por PL. Falta prod.

### <a id="f-b13"></a>F-B13 — `plan-fields-inert-no-upgrade-no-enforcement` · Los campos de plan del tenant están inertes
- **Ubicación:** `prisma/schema.prisma:28-30` (`plan`/`subscriptionStatus`/`trialEndsAt`)
- **Clase:** gap de producto · **Bucket:** B · **Severidad:** alta → **media**
- **Descripción:** cero escrituras a esos campos: sin upgrade, sin paywall, sin lectura de
  `PAST_DUE`/`CANCELLED`/`trialEndsAt` para bloquear acceso. Todo tenant queda en `FREE` para
  siempre; `SubscriptionStatus` es decorativo. El único consumidor del plan es el catálogo de
  ejercicios (`lib/plan-gating.ts`).
- **Acción:** al implementar billing, cablear upgrade/downgrade + `tenantEntitlements()` +
  gate en layout que degrade/bloquee. → Ola 2.4.
- **Estado:** 🟢 BO (Ronda 22) + PL (15-oct): plan SaaS con módulos, cupos, cambio de plan con preview y estados de
  cobro que leen `PAST_DUE`/vencimiento (`tenantAccessFor`). Ver la fila del checklist.

### <a id="f-c1"></a>F-C1 — `c1-ratelimit-inmemory` · El rate-limit cae a in-memory en Vercel
- **Ubicación:** `lib/rate-limit.ts:32-38`; env de Vercel
- **Clase:** C-SEC-09 · **Bucket:** C (config del dueño, sin cambio de código) · **Severidad:** crítica → **alta**
- **Descripción:** sin `UPSTASH_REDIS_REST_URL/_TOKEN`, `rateLimit()` usa `memory()`: cada isolate de
  Vercel tiene su propio `Map` y los cold starts resetean contadores → las superficies públicas
  (booking, slots, webhook, check-in) quedan **sin protección real**. El código ya rutea a Upstash
  correctamente cuando las env están; el fallback a memory ante error de transporte **debe
  preservarse**.
- **Acción:** setear las env de Upstash en Vercel prod. → [EXTERNAL-CONFIG.md](EXTERNAL-CONFIG.md) ítem Upstash.

---

## 2. Checklist maestro (todos los findings) — estado vivo

Estado: 🔴 ABIERTO · 🟡 PARCIAL · 🟢 CERRADO · ⏸ DIFERIDO-CON-GATE.
La columna **Sesión** referencia el [ROADMAP.md](ROADMAP.md). Estado re-verificado contra el código al
**2026-09-29** (Ronda 11), con los cierres de A2/A3 del **30-sep-2026** marcados en línea: sin evidencia
clara de cierre, la fila queda en 🔴. Los hallazgos de la auditoría del 23-sep que tocó el Bloque A y los
nuevos de A2/A3 están en la tabla "Hallazgos de la auditoría 23-sep y de A2/A3", más abajo.

### Confirmados (24 + 2 hallazgos posteriores)

| Slug | Sev | Bkt | Ubicación | Estado | Sesión / cierre |
|---|---|---|---|---|---|
| booking-hard-delete-payment-cascade | crítica | B | lib/bookings.ts:594 | 🟢 | Ronda 2 — `Payment.onDelete: Restrict` + guard de pago en `deleteBooking` |
| c3-payment-amount | alta | A | lib/mercadopago.ts:183 | 🟢 | Ronda 2 — `Payment.expectedAmountCents` anclado en ambos checkouts |
| public-booking-slots-host-tz | alta | A | lib/public-booking.ts:113 | 🟢 | Ronda 1 (fix-public-booking-tz) |
| timeline-oncreate-wrong-day-hour | alta | A | agenda-client.tsx:738 | 🟢 | Ronda 1 (fix-timeline-oncreate) |
| suggest-next-free-slot-host-tz | alta | A | lib/bookings.ts:246 | 🟢 | Ronda 1 (fix-bookings-tz) |
| seguimiento-today-bucket-and-display | alta | A | seguimiento/page.tsx:15 | 🟢 | Ronda 1 (tz-vistas) |
| search-booking-toLocale-no-tz | alta | A | lib/search.ts:140 | 🟢 | Ronda 1 (tz-vistas) |
| portal-session-date-no-tz | media | A | portal/c/[slug]/page.tsx:193 | 🟢 | Ronda 1 (tz-vistas) |
| login-sin-feedback-error | alta | A | login-screen.tsx:189 | 🟢 | Ronda 1 (login-error-feedback) |
| practitioner-userid-unique-blocks-multitenant | alta | A | schema.prisma (Practitioner) | 🟢 | **IAM-1** (Ronda 21) — M6: único `(tenantId, userId)`, DROP del global (IAM-D2); advisory lock por usuario en `bootstrapTenant`; ADR-008 |
| tenant-tables-sin-rls-ni-filtro | media | B | prisma/migrations/20260725120000_rls_policies | 🟢 | Ronda 4 — la migración cubre PatientShare/PatientFile/Insurer/Invitation/PlanTemplate/Notification/DismissedReminder; Favorite/UserPreferences quedan user-scoped a propósito (allowlist del guard). Re-verificado 2026-09-29 con `npm run guard:isolation` ✓ |
| rls-bypassed-by-superuser-role | media | B | .env / docker-compose | 🟢 | Ronda 4 — **cerrado en código** (rol `kinesoft_app` sin BYPASSRLS en local + test de aislamiento). **El flip de PROD sigue pendiente del dueño** (bucket C) |
| runwithrls-solo-en-2-modulos | media | B | lib/rls.ts:19 | 🟢 | Ronda 4 — **cerrado en código**: `runWithRls` cableado en ~22 módulos de `lib/` (verificado). Depende del mismo flip prod |
| booking-overlap-race-no-cas-no-unique | media | B | lib/bookings.ts:301 | 🟢 | Ronda 1 (idempotencia + `orderBy`) → revisado en Ronda 6 (key del cliente + índice único parcial) |
| patient-hard-delete-cascades-hc | media | B | lib/patients.ts:996 | 🟢 | Ronda 2 (gate de rol) → A2a-S08 (30-sep): **`deletePatient` eliminado**, solo Archivar (decisión del dueño) |
| sin-error-loading-boundaries | media | B | app/ | 🟢 | Ronda 1 — `global-error` + `error.tsx` por route-group + `loading.tsx` (verificado) |
| h2-oversized-components | alta | B | components varios | 🟢 | Ronda 3 — los 4 archivos gigantes troceados |
| no-test-suite | alta | B | package.json | 🟢 | Ronda 1 (capa-1) → Ronda 3 (copago/agenda-utils) → Ronda 4 (integration RLS) |
| no-ci-triple-gate | alta | B | package.json | 🟢 | Ronda 1 — `.github/workflows/ci.yml`: typecheck → test → build |
| c2-no-tests-ci | alta | B | package.json | 🟢 | Ronda 1 + Ronda 3 (mismo cierre que `no-test-suite`) |
| no-static-security-guard | alta | B | .github/workflows/ci.yml | 🟢 | Ronda 10 — step `npm run guard:isolation` en CI; desde A0b (Ronda 11) el CI corre en todas las ramas, no solo `main` |
| no-saas-billing-charge-clinic | alta | B | lib/saas-billing*.ts · lib/saas-receipts-internal.ts · lib/platform-billing.ts | 🟢 local | **PL-2b** (cobros manuales, ADR-016): cargos por período, comprobantes, imputación y aprobación desde Plataforma, Configuración → Facturación (PL-3a). Sin Mercado Pago por decisión de Martin (16-oct): el débito automático (preapproval) queda **diferido**; `lib/mercadopago.ts` sigue siendo solo el checkout de turnos. Ya no es Ola 2.4 (superada por PL). PL-Z: pago a cuenta aplicado al cargo nuevo, excedente a cuenta, datos para transferir por env. 🟡 hasta prod (M8 + deploy, `SAAS_BILLING_MODE`) |
| plan-fields-inert-no-upgrade-no-enforcement | media | B | schema.prisma:28 | 🟢 | **BO (Ronda 22)** — el plan tiene efecto: módulos (EV0), cupos de profesionales (`PLAN_CATALOG`, `lib/plan-catalog.ts:34`; `checkSeatForJoinInTx`), trial 14 días PRO y vencimiento calculado (`tenantAccessFor`, `lib/tenant-access.ts:68`, con `TENANT_ACCESS_ENFORCEMENT`); se cambia desde /plataforma por el escritor único y se ve en Configuración → «Plan y uso». El cobro (billing SaaS con MP) sigue en `no-saas-billing-charge-clinic` (D) · **PL (15-oct):** el plan SaaS nuevo (`Tenant.saasPlan`: Individual / Consultorio / Clínica / Libre) manda sobre `Tenant.plan`; cupos por `SaasPlanConfig` (Consultorio 5 y Clínica 10 de cualquier tipo, §20.17; overrides solo en Libre, PL-Z), cambio de plan desde el consultorio y desde Plataforma (PL-3), cobro manual en `no-saas-billing-charge-clinic` (🟢 local) |
| c1-ratelimit-inmemory | alta | C | lib/rate-limit.ts:38 | 🟡 | Código endurecido en A3a (30-sep: timeout, fallback con log, prefijo por entorno, purga). **Falta la env de Upstash** (EXTERNAL-CONFIG §4, dueño) |
| booking-same-patient-slot-toctou | baja | B | lib/bookings.ts (create/update/batch) | 🟢 | Ronda 6 — guard de app + **backstop DB**: índice único parcial `("tenantId","patientId","scheduledFor") WHERE patientId IS NOT NULL AND status <> 'CANCELLED'`, `P2002` manejado en los 4 paths de escritura |
| sin-panel-owner | alta | B | lib/platform-actor.ts · app/(platform)/** | 🟢 | **BO (Ronda 22)** — `/plataforma` completa: alta de consultorio + titular, equipo, usuarios y reparación, ciclo de vida, soporte, auditoría, salud, sistema; superadmin sin consultorio (`PlatformActor`) con MFA. Tickets/feedback y formulario de contacto quedan para C2 |

### Menores (63) — agrupados por tema

**Timezone (bucket A, sweep de fechas):**

| Slug | Sev | Ubicación | Estado | Sesión |
|---|---|---|---|---|
| dashboard-buckets-utc | media | lib/dashboard.ts:371 | 🟢 | tz-dashboard (Ronda 1) |
| mini-calendar-days-getdate-utc | media | lib/dashboard.ts:514 | 🟢 | tz-dashboard (Ronda 1) |
| dashboard-page-getmonth-utc | baja | dashboard/page.tsx:13 | 🟢 | tz-dashboard (Ronda 1) |
| mini-calendar-today-browser-tz | baja | mini-calendar.tsx:18 | 🟢 | tz-dashboard (Ronda 1) |
| notifications-bell-no-tz | baja | notifications-bell.tsx:250 | 🟢 | tz-dashboard (Ronda 1) |
| pacientes-lastvisit-no-tz | media | pacientes/page.tsx:326 | 🟢 | tz-vistas (Ronda 1) |
| session-detail-no-tz | baja | session-detail.tsx:121 | 🟢 | tz-vistas (Ronda 1) + hidratación en Ronda 8 |
| public-booking-wizard-today-utc | baja | public-booking-wizard.tsx:606 | 🟢 | fix-public-booking-tz (Ronda 1) |
| agenda-client-emptyslot-sethours | baja | agenda-client.tsx:738 | 🟢 | fix-timeline-oncreate (Ronda 1) |
| getdaycounts-utc-slice | baja | lib/bookings.ts:163 | 🟢 | fix-bookings-tz (Ronda 1) |
| plan-startdate-utc-midnight | media | lib/programs.ts:164-187 · lib/plan-form-defaults.ts:32 | 🟢 | Reabierto en Ronda 11; **cerrado en ES1** (Ronda 14): `createProgram` con zod `ProgramCreate` y día AR (P0-S02a), Tab Plan y plantilla con hoy AR (P0-S02u-plan, P0-S02t). Ver `plan-dates-utc-host` |
| ics-export-week-window-host-tz | media | agenda/export/route.ts:17 | 🟢 | tz-server-exports (Ronda 1) |

**Integridad / concurrencia (bucket A/B):**

| Slug | Sev | Ubicación | Estado | Sesión |
|---|---|---|---|---|
| conflict-findfirst-sin-orderby | media | lib/bookings.ts:301 | 🟢 | booking-concurrencia (Ronda 1) |
| batch-fuera-de-runwithrls | media | lib/bookings.ts:755 | 🟢 | Ronda 4 — `createBookingsBatch` corre bajo `runWithRls` (verificado) |
| batch-create-overlap-race-and-no-rls | media | lib/bookings.ts:734 | 🟢 | idempotencia Ronda 1 + parte RLS Ronda 4 |
| booking-paid-toggles-no-optimistic-lock | baja | lib/bookings.ts:1191,1210 | 🟢 | A2a-S06 (30-sep) — lock atómico con `updatedAt` en el WHERE; devuelven el `updatedAt` nuevo |
| mp-webhook-idempotency-check-outside-tx | baja | lib/mercadopago.ts:193 | 🟢 | payment-amount-anclado (Ronda 2) |
| session-index-no-unique-constraint | baja | prisma/migrations/20261004120000_plans_booking_link | 🟢 | Planes P1-S10 (ES2a, Ronda 15) — único parcial `Session_programId_index_live_key` (`WHERE "archivedAt" IS NULL`), test en `plans-m1-schema.test.ts`; dedupe previo P0-S02x para prod. Absorbe `soft-delete-wholesale` (el "archivar en vez de borrar" de las actions es P2-S15) |
| program-session-hard-delete | media | lib/patients.ts:1316 | 🟢 | patients-integridad — gate de rol (Ronda 2) |
| session-totalsessions-read-modify-write | baja | lib/patients.ts:1347 | 🟢 | patients-integridad (Ronda 2) |
| retroactive-copago-on-coverage-replace | media | lib/patients.ts:1091 | 🟡 parcial → C0 | Planes P2-S12 (Ronda 17, Q8): al marcar Cobrado con `copagoCents` null se congela el copago resuelto. El resto (impagos pasados, `insurerPaidAt`) → **C0**. A2a-S08 cortó la parte de pérdida: misma OS actualiza en el lugar y el copago propio solo se borra con `resetCopago` confirmado |
| coverage-sin-schema-zod | media | lib/patients.ts:1015 | 🟢 | patients-integridad (Ronda 2) |

**Seguridad / config / observabilidad:**

| Slug | Sev | Ubicación | Estado | Sesión / Gate |
|---|---|---|---|---|
| sin-headers-seguridad-csp | media | next.config.mjs | 🟡 | headers-seguridad — CSP en **Report-Only** (Ronda 2), con reportes a Sentry y HSTS solo en Production desde A3b (30-sep); falta activarla como bloqueante (C1) |
| serveractions-allowedorigins-localhost | baja | next.config.mjs | 🟢 | headers-seguridad (Ronda 2) |
| checkout-practitionerid-sin-validar | media | ~~booking/checkout/route.ts~~ | 🟢 | Ronda 2; la ruta huérfana `/api/booking/checkout` se **eliminó** en A0b (Ronda 11): sin callers, creaba turnos sin validar |
| upload-sin-magic-bytes | media | lib/files.ts:118 | 🔴 | files-magic-bytes — sin sniffing de firma en el código |
| password-sin-complejidad | baja | lib/auth.ts:53 | 🟢 | password-policy (Ronda 2; el lado Supabase es del dueño) |
| rate-limit-inmemory-activo-prod | media | lib/rate-limit.ts | 🟡 | Código listo (A3a, 30-sep); EXTERNAL-CONFIG: Upstash (dueño) |
| m1-sentry-no-wired | media | instrumentation.ts | 🟡 | A3b-S-obs (30-sep): `@sentry/nextjs` 11.1.0 instalado, no-op sin DSN, PII redactada. **Falta `SENTRY_DSN`** (dueño). Sin SDK de cliente: desde BO1-D los error boundaries mandan un beacon a `/api/client-errors` (redactado) |
| sentry-no-cableado | media | instrumentation.ts | 🟡 | mismo estado que `m1-sentry-no-wired` |
| m2-silent-catches | media | notifications-internal.ts:37 | 🟢 | sentry-observabilidad (Ronda 2) |
| audit-fire-and-forget | media | audit-extension.ts:74 | 🟢 | sentry-observabilidad (Ronda 2) |
| m3-no-apm | media | — | ⏸ | gate: ≥5 tenants o incidente p95 |
| l2-no-virus-scan | baja | lib/files.ts:33 | ⏸ | gate: antes de upload de pacientes |
| public-slots-ratelimit-vacio | media | lib/public-booking.ts:95 | 🟢 | fix-public-booking-tz (Ronda 1) |
| gettenantprisma-dead-code | media | lib/db.ts:47 | 🟢 | PV HD-17 `60a0483`: `getTenantPrisma` borrado (no tenía call sites; la barrera sigue siendo `where: { tenantId }` + RLS) |
| rls-coverage-gaps | media | policies.sql:32 | 🟢 | cerrado junto con `tenant-tables-sin-rls-ni-filtro` (Ronda 4, re-verificado 2026-09-29) |
| sin-test-tripwire-aislamiento | media | schema.prisma:19 | 🟢 | Ronda 4 — `tests/integration/rls-isolation.test.ts` (4 casos, cross-tenant INSERT rechazado) |

**UX / forms / calidad de código:**

| Slug | Sev | Ubicación | Estado | Sesión |
|---|---|---|---|---|
| native-confirm-alert | media | turnos-view · plan-view · archivos-view · session-detail | 🟢 | A2 (30-sep): todo `useConfirm`; el `prompt()` de «Sesión a medida» pasó a Drawer. Re-verificado sin `confirm/alert/prompt` nativos en `components/` y `app/` |
| basics-sin-feedback-exito | media | general-panel.tsx:83 | 🟢 | configuracion-ux ("Guardado ✓", verificado 2026-09-29) |
| statustag-no-exhaustivo | media | agenda-client.tsx:1266 | 🟢 | agenda-visibilidad-statustag (Ronda 1) |
| statustag-label-drift | baja | agenda-client.tsx:1271 | 🟢 | agenda-visibilidad-statustag (Ronda 1) |
| turnos-fuera-de-horario-o-media-hora-no-visibles | media | agenda-client.tsx:1046 | 🟢 | agenda-visibilidad-statustag (Ronda 1) |
| formateadores-moneda-duplicados | media | agenda-client.tsx:95 | 🟢 | consolidados en `formatARS` (Ronda 1 parcial → Ronda 3) |
| export-type-en-use-server | baja | lib/dashboard.ts:32 | 🔴 | extraccion-logica-pura |
| logica-en-use-server-y-cliente | media | lib/public-booking.ts | 🟡 | A2b-S-pub extrajo la grilla pública a `lib/public-booking-slots.ts` (puro + test); el resto sigue en extraccion-logica-pura |

**Deuda estructural / SaaS / docs:**

| Slug | Sev | Ubicación | Estado | Sesión / Gate |
|---|---|---|---|---|
| deuda-archivos-grandes | media | components varios | 🟢 | split-* (Ronda 3) |
| role-gating-disperso-sin-matriz-central | media | lib/capabilities.ts · lib/authz.ts | 🟡 | capabilities-matrix — B-pre B1.7 (matriz única, los 6 chequeos copiados reemplazados); falta que `Actor` lleve el rol (C0) |
| roles-assistant-billing-cosmeticos | media | lib/roles.ts · lib/session.ts · lib/practitioner-scope.ts | 🟢 | **IAM-0c/2e/4a** (Ronda 21) — etiquetas únicas (`roleLabel`: Secretario/a, Facturación), no reservables (`bookablePractitionerWhere` mira rol clínico), entran sin `Practitioner` (`Actor.practitionerId` null) |
| no-seat-usage-limits | media | lib/plan-catalog.ts · lib/team-internal.ts | 🟢 | **BO1-C/BO2-B** (Ronda 22) — Free 1 · Base 3 · PRO 10 · Enterprise sin tope, `seatLimitOverride`; rige al invitar, subir de rol y aceptar (`lib/team-internal.ts:269`); Secretaria/Facturación no ocupan |
| no-realtime-agenda-compartida | media | lib/booking-events-internal.ts · lib/realtime-*.ts · components/providers/realtime-provider.tsx | 🟢 | **SV** (Ronda 20, 14-oct) — Broadcast privado por tenant publicado desde el hook post-commit; agenda, Recepción y `/sala` re-piden en vivo (ADR-006) · **HF-1a (18-oct):** la agenda en vivo es de todos los planes (H-RT3) |
| portal-auth-por-email-no-userid | media | lib/portal-identity-internal.ts | 🟢 | **ES4 S24a** — el portal autoriza por `(tenantId, userId)` (`requirePortalPatient`, `listPortalPatients`), nunca por email; vínculo automático con UNA ficha libre del email exacto o invitación (PD-15) |
| patient-tenancy-single-home-row | baja | schema.prisma:250 | 🟢 | P1-S10 (M1: `Patient.userId` único por consultorio, PD-14) + **ES4 S24a** (una cuenta, una ficha por consultorio, sin compartir nada clínico) |
| l1-portal-minimo | baja | lib/portal.ts:1 | 🟢 | **ES4** — portal ampliado: varios consultorios, plan y turnos, estado de cuenta, «Mis datos», ejercicios, invitación |
| scripts-adhoc-como-tests | baja | scripts/create-tenant.ts:1 | 🔴 | suite-integracion |
| no-qa-checklist-versionado | baja | — | 🟢 | TESTING.md |
| roadmap-vacio | media | docs/roadmap.md | 🟢 | ROADMAP.md |
| doc-memory-inexistente | baja | CLAUDE_CODE_SKILLS.md:61 | 🔴 | docs-baseline |
| doc-rls-adopcion-stale | baja | AUDIT.md:44 | 🟢 | reescrito en §0 |
| doc-falta-checklist-seguridad | media | SECURITY.md | 🟢 | este AUDIT.md |
| doc-falta-catalogo-bugs | baja | — | ⏸ | gate: catálogo propio post-Etapa 1 |
| doc-falta-qa-conv-testing | baja | — | 🟡 | TESTING.md (convenciones aún diferidas) |

### Ítems nuevos de esta pasada (features + hallazgos incidentales)

| Slug | Sev | Ubicación | Estado | Sesión |
|---|---|---|---|---|
| invitation-token-en-claro | media | lib/invitations.ts:161 | 🟢 | invitation-token-hash — `hashInviteToken` en `lib/invitations-tokens.ts` (Ronda 2, verificado) |
| money-input-sin-parser-ar | media | configuracion-client.tsx:565, agenda-client.tsx:218 | 🟢 | money-input-parser — `parseARS` en `lib/format.ts` + call sites migrados (Ronda 2) |
| dicom-fuera-de-allowlist | baja | lib/files.ts:33 | 🔴 | booking-adjuntos |
| sin-not-found-403-custom | baja | app/ | 🟡 | error-loading-boundaries — `app/not-found.tsx` ✅ (Ronda 1); **403 custom sigue diferido** |
| sin-sitemap-robots | baja | app/robots.ts · app/sitemap.ts | 🟢 | **BO1-D** (Ronda 22) — `robots.ts` y `sitemap.ts`; test `tests/unit/robots-sitemap.test.ts` |

### Hallazgos de la auditoría 23-sep y de A2/A3 (30-sep-2026)

Solo los grupos que tocó el Bloque A (el resto de los ~45 grupos vive en el plan vigente, con su bloque).
Evidencia de cada cierre en §Ronda 12.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| H1 delete-booking-con-cobro-manual | alta | A | lib/bookings.ts:1046 | 🟢 | A2a-S06 |
| H2 editar-paciente-borra-cobertura-copago | alta | A | lib/patients.ts:1091 · hero.tsx:334 | 🟢 | A2a-S08 |
| H3 cerrar-sesion-descarta-eva-notas | alta | A | lib/sessions.ts:462 | 🟢 | A2a-S03 |
| H4 reserva-publica-takeover-por-dni | alta | A | lib/public-booking-internal.ts:122 | 🟢 | A2b-S-pub |
| H5 signup-autoconfirma-email | alta | A | lib/auth.ts:114 | 🟢 | A3c-S-signup — signup verificado; el tenant se crea en `/onboarding`. Desde IAM-2c sin `auth.signUp`: `generateLink(signup)` + mail propio |
| H6 preview-migra-prod | alta | A | scripts/vercel-build.mjs | 🟢 | A0b (staging aislado: A0d, dueño) |
| booking-idor-practitioner-patient | alta | A | lib/bookings.ts:565-595,1295-1317 | 🟢 | A2a-S06 |
| booking-idempotency-key-cross-tenant | alta | A | lib/bookings.ts:712-720 | 🟢 | A2a-S06 (hallado en la sesión) |
| p2002-target-null-bajo-rls | media | A | lib/bookings.ts:234 | 🟢 | A2a-S06 — prerrequisito del flip de RLS cerrado |
| basic-access-puede-escribir | alta | A | lib/bookings.ts:64 · lib/sessions.ts · lib/files.ts | 🟢 | A2a-S06/S03/S08, A2b-S-vis (acceso básico = solo ver) · archivar paciente: `canArchivePatient` desde HF-ARC (29-nov) |
| ics-export-invocable-como-rpc | media | A | lib/bookings-export-internal.ts:19 | 🟢 | A2a-S06 |
| csv-export-invocable-como-rpc | media | A | lib/patients-export-internal.ts:33 | 🟢 | A2 (revisión) + escape de fórmulas y audit |
| reschedule-heuristica-2h | alta | A | lib/sessions.ts:319 | 🟢 | A2a-S03 — mueve solo la sesión |
| mp-webhook-downgrade-y-revive | alta | A | lib/mercadopago.ts:184,247 | 🟢 | A2b-S-pub |
| public-booking-fuera-de-grilla | media | A | lib/public-booking-slots.ts:114 | 🟢 | A2b-S-pub |
| public-pending-retiene-cupo-para-siempre | media | A | lib/booking-capacity.ts:132 | 🟢 | A2 — vence a los 30 min (UNPAID y FAILED) |
| money-input-step-100-y-x100 | media | A | components/ui/money-input.tsx | 🟢 | A2b-S-cfg |
| remove-member-con-turnos | media | A | lib/invitations.ts | 🟢 | A2b-S-cfg |
| rate-limit-sin-timeout-y-gaps | alta | A | lib/rate-limit.ts:177 | 🟢 | A3a-S-rl (falta la env de Upstash, dueño) |
| open-redirect-next | alta | A | lib/safe-next.ts:29 | 🟢 | A3b-S-auth |
| session-sin-refresh-y-cookies-no-httponly | media | A | middleware.ts:69-87 · lib/supabase/cookie-options.ts | 🟢 | A3b-S-auth |
| staff-igual-paciente | alta | A | lib/portal.ts:61 · lib/invitations.ts:148 | 🟢 | A3b-S-auth (solo propio tenant en `createInvitation`; ver SECURITY §9) |
| checkin-trunca-notas-del-kine | media | A | lib/portal.ts:196 | 🟢 | A3b-S-auth |
| next-cves-14.2.18 | alta | A | package.json | 🟢 | A3b-S-obs → 14.2.35 |
| logs-y-sentry-con-pii | media | A | lib/redact.ts | 🟢 | A3b-S-obs |
| write-paths-sin-membresia-aceptada | media | C0 | lib/bookings.ts (create/batch) · lib/patients.ts (reasignar) · lib/services.ts · lib/sessions.ts (sesión a medida) | 🟡 | C0 — validan practitioner ∈ tenant pero no membresía aceptada; los pickers ya no ofrecen removidos | · **IAM-2e/4b (Ronda 21):** turnos (create/batch/mover, `bookings-core.ts:731`) y reasignar paciente (`patients.ts:1922`) validan con `bookablePractitionerWhere` (membresía aceptada, rol clínico, sin suspender); falta revisar `services.ts` y la sesión a medida (C0)
| batch-key-otro-tenant-no-rechaza | baja | C | lib/bookings.ts:1465 | 🔴 | C — usa `update: {}` (no escribe nada ajeno), pero debería rechazar como `createBooking` |
| cupo-1-toctou | media | C | lib/booking-cap-lock.ts · lib/bookings.ts · lib/public-booking.ts · lib/mercadopago.ts | 🟢 B-pre + CF4 (MPW/TPX) | **B-pre cerró agenda y turnero** (lock de cupo por profesional+servicio+día AR dentro de la tx; test con `pg_locks`). **CF4 cerró el pago tardío:** pasarela de 15 min (D-CF4-11): el webhook y `/ok` confirman solo si `paidWithinHold` y el horario sigue libre, re-chequeado con los locks de agenda antes del lock de fila (orden C2, `lateConfirmVerdictInTx`, bloqueos incluidos); si no, `cancel-lapsed`, cobro PAID para conciliar y aviso «Pago recibido fuera de término». `[CF4-MPW1..3]`, `[CF4-TPX1..4]`. Ver «Ronda CF4» |
| formatars-sin-centavos-en-listados | baja | C1 | lib/format.ts | 🔴 | C1 — $1.500,50 se ve "$1.501" |
| destildar-copago-publica-la-vence | baja | C1 | components/agenda | ⏸ | aceptado: vuelve UNPAID y puede quedar vencida |
| seguimiento-7-queries | baja | C1 | app/(app)/seguimiento/page.tsx | 🔴 | C1 perf — medido al cierre de A: 8→28 statements en 1 tx, 15→47 ms (PERF.md) |
| portal-plan-expone-notas-de-sesion | media | B | lib/portal.ts:150-168 | 🟢 | P0-S02p (ES1) — `getPortalPlan` sin `notes` y con el ACTIVE más reciente; test en `portal.test.ts` |
| signup-confirm-doble-salto | alta | A | lib/auth.ts · lib/safe-next.ts `unwrapConfirmNext` · app/auth/confirm/route.ts | 🟢 | cerrado 30-sep: `emailRedirectTo` = destino final + unwrap de `next` autorreferente; test en safe-next.test.ts |
| tenant-contacto-solo-en-stepper | baja | C0 | lib/onboarding.ts · Configuración | 🔴 | C0 — `phone`/`whatsapp`/`publicEmail` no se editan en `updateTenantBasics` |
| onboarding-actor-otro-tenant | baja | C | lib/onboarding.ts (pasos 3-6) | 🔴 | C — OWNER con alta sin terminar que acepta invitación de otro tenant: `getActor` puede elegir el otro |
| env-local-node-env-rompe-build | baja | ops | .env.local | 🟡 | documentado en TESTING.md (build con `-v NODE_ENV=production`) |

### Hallazgos de B-pre (01-oct-2026)

Evidencia en §Ronda 13. Ninguno bloquea el deploy de B-pre.

| Slug | Sev | Bloque | Ubicación | Estado | Destino |
|---|---|---|---|---|---|
| servicio-deshabilitado-regresion-multi-pro | media | B-pre | lib/bookings.ts:313 · migración agenda_foundations paso 3b | 🟢 | fix de la revisión: backfill 3b (PRIVATE) + copy del slot picker |
| servicio-asignado-sigue-publico-para-otros | media-baja | B-pre | lib/services.ts | 🟢 | fixer — los demás profesionales quedan PRIVATE (`lib/services.ts:229-241`) |
| recepcion-practitioner-sobre-ajenos | media-baja | B-pre | lib/bookings.ts `markReceptionAction` | 🟢 | fixer — propio o acceso completo (`lib/bookings.ts:~1748-1750`) |
| recepcion-deshacer-confirma-guest-impago | baja-media | B-pre | lib/reception-state.ts | 🟢 | fixer — vuelve a PENDING (`lib/reception-state.ts:40-49`) |
| toarminutes-medianoche-1440 | media | B-pre | lib/datetime-ar.ts:77-83 | 🟢 | `% 24` + test |
| batch-count-sin-zod | baja | B-pre | lib/validation.ts:216 | 🟢 | zod 1..60 |
| perf-week-occupancy-on | baja | C1 | lib/agenda-layout.ts `weekOccupancy` | 🔴 | C1 perf — ~10 ms por semana de 6 profesionales (presupuesto de frame 16 ms) |
| perf-batch-una-tx | baja | C1 | lib/bookings.ts `createBookingsBatch` | 🔴 | C1 perf — 166 statements / 22 tx para 20 turnos |
| perf-create-booking-34-statements | baja | C1 | lib/bookings.ts `createBooking` | 🔴 | C1 perf — 34 statements / 5 tx (A1: 12/7) |
| perf-preview-recurrence-mensual | baja | C1 | lib/availability-actions.ts `previewRecurrence` | 🔴 | C1 perf — 106 statements para 20 fechas mensuales |
| perf-agenda-payload-1mb | media | C1 | lib/agenda-page-loader.ts · lib/agenda-wire.ts | 🟢 PF2-c | Cable compacto: 802.569 → **317.049 bytes** (fixture de volumen); regla estricta ≤ 400 kB en `tests/perf/compare.ts` (PF-Z) |
| perf-harness-explain-params-tipados | baja | C1 | tests/perf/loaders.perf.test.ts | 🟢 | **PF-M (16-oct)** — `explainSlowest` inlinea literales sin tipo (`inlineParams`, mismo criterio que `agenda-multi.perf.test.ts`); con literales, los Seq Scan de la query más lenta del baseline de A1 se **mantienen** (Booking en `agenda.bookings`, Session en agenda/dashboard, SessionExercise en paciente): en el fixture de A1 (un tenant con todo el volumen) son elección del planner, no el artefacto de tipos. [PERF.md §PF-M](PERF.md) |
| missing-fk-indexes (`Coverage.patientId`) | baja | C1 | prisma/schema.prisma · `prisma/migrations/20261018120000_perf_fk_indexes` | 🟢 local (prod con M10) | **PF-M (16-oct)** — M10: 13 índices btree de una columna sobre FKs sin índice (C-PF7); la query de FKs sin índice del catálogo local pasó de 47 a 34 filas (las 34 restantes son compuestas con `tenantId` o tienen el índice con tenant adelante, a propósito). El EXPLAIN de `Coverage` por paciente usa `Coverage_patientId_idx`. Orden para prod: [RUNBOOK «M10 en prod»](MIGRACIONES-RUNBOOK.md) |
| bundle-sobre-presupuesto-bpre | media | C1 | /agenda 195 · /configuracion 209 · /pacientes/[id] 194 · /onboarding 185 · /plataforma/ejercicios 184 · /diagnostico 180 · /c/[slug]/booking 153 kB | 🟢 | **PF1-Z (16-oct)** — todas las rutas entran y workspace/Plataforma/onboarding son bloqueantes (D-PF-B): `/agenda` 175,7 · `/configuracion` 140,7 · `/pacientes/[id]` 171,7 · `/onboarding` 153 · `/plataforma/ejercicios` 149,9 · `/diagnostico` 152,4 · `/c/[slug]/booking` 118,6 kB. [PERF.md §Bundle](PERF.md) |
| zoom-dia-semana | baja | C1 | lib/preferences.ts · components/agenda/agenda-utils.ts | 🔴 | C1 — el zoom 15/30/60 solo aplica a Por profesional; decidir zoom por usuario vs `Tenant.agendaSlotMinutes` |
| statustag-fmtmoney-duplicados | baja | B | components/ui/status-tag.tsx · components/agenda/booking-drawer/billing-rows.tsx:4,68 | 🟢 | P0-S04b (un `StatusTag`, `formatARS` en `billing-rows`); cierre formal en P3.Z (Ronda 18) |
| booking-body-css-regla-muerta | baja | C | app/globals.css | 🔴 | C — regla `.booking-body` (≤1024 px) |
| turnero-texto-fijo-lun-sab | baja | C | nav del turnero público | 🟢 | **VX2-d1** — horario real por `lib/opening-hours-summary.ts` (puro, sobre `PractitionerSchedule` con `validFrom/validUntil` en `lib/datetime-ar.ts`; tests UTC y AR); DTO `openingSummary`, afirmado en `tests/integration/public-booking.test.ts` |
| public-overlap-lookback-sin-uso | baja | C | lib/public-booking-slots.ts | 🟢 | PV HD-13 `501e5e2`: `PUBLIC_OVERLAP_LOOKBACK_MS` borrada; todo usa `BOOKING_LOOKBACK_MIN` (480) |
| agenda-listpatients-in-1000 | baja | C1 | app/(app)/agenda/page.tsx | 🟢 PF2-c | Cierra también `agenda-loads-full-patient-directory`: `/agenda` no lee el directorio; el picker busca en el server y `?patient=` se lee por id |
| secretaria-sin-practitioner | media | C0 | lib/session.ts · lib/access-logic.ts | 🟢 | **IAM-4a** (Ronda 21) — `isUsableMembership` solo exige `Practitioner` a roles clínicos; `Actor.practitionerId` null + `ownPatientsWhere`/`isActorPractitioner` + guard `actor-practitioner-guard.test.ts`; la activación ya no le crea profesional |
| catalogo-siglas-ambiguas | baja | catálogo | prisma/catalog/payers.csv (`aliases`) · lib/catalog/normalize.ts `matchKey` | 🔴 | curado en Plataforma — 37 siglas ambiguas sin alias (p. ej. OSPA no se encuentra por sigla) |
| catalogo-datos-por-verificar | baja | catálogo | prisma/catalog/payer-plans.csv · specialties.csv | 🔴 | curado — planes Sancor 1000/1500 y especialidades de Mendoza |

### Hallazgos del planning de Planes y de su verificación (02/03-oct-2026)

Planning en [PLANES.md](PLANES.md) (firmado por Martin el 03-oct). Los de bloque A eran fugas vivas o permisos de la
Secretaria (enmiendas E0/E1, verificadas por `wf_bf603f14-cb7`). **ES1 los cerró en código** (Ronda 14); por la
decisión del 04-oct ("nada se despliega hasta cerrar B") **siguen vivos en prod** hasta el deploy final. Desde el
07-oct no hay hotfix: prod se resetea y el código nuevo sale en el deploy único. Las líneas de 🟢 son del working tree al cierre de ES1.

| Slug | Sev | Bloque | Ubicación | Estado | Sesión dueña / cierre |
|---|---|---|---|---|---|
| getpatient-rpc-sin-gate | alta | A | ~~lib/patients.ts:647~~ | 🟢 | P0-S02a — borrada; `tests/integration/patients-rpc-surface.test.ts:66-68` afirma que el export no existe. El revisor (b) barrió las exports que leen Patient/Booking/Session: 0 fugas nuevas |
| exercise-media-firmador-abierto | alta | A | lib/exercise-media.ts:10-12 · lib/exercise-media-internal.ts:56 | 🟢 | P0-S02m — `lib/exercise-media.ts` sin firmadores; `signExerciseMedia(mediaId)` firma solo la clave de la fila (solo media global; scoping por tenant → C1 si aparece media de tenant) |
| storage-policies-sin-verificar | alta | A | lib/storage-internal.ts:68,86,104 · lib/files.ts:39 · storage.objects | 🟢 | **Lado código** (P0-S02m: Storage solo por service role, `{error}` chequeado). **Prod pendiente:** precheck (17) de Martin; si hay bucket público o policy anon/authenticated, se saca en el go-live (MIGRACIONES-RUNBOOK «Go-live con reset», paso 10). Requiere `SUPABASE_SERVICE_ROLE_KEY` en Vercel |
| listbookingsinrange-rpc-sin-clinical | media | A | lib/bookings.ts:663,727,744-777 | 🟢 | P0-S07k — `bookingFieldAccess` + `patientCondition` solo con `clinical.read` y full; test `bookings-range-clinical.test.ts` (borrarla sigue en C1) |
| secretaria-autoasigna-pacientes | alta | A | lib/patients.ts:757-857 | 🟢 | P0-S07sp — `createPatient(raw, {assignTo})` al profesional del turno, validado en la tx. Prod: precheck (15) antes del deploy |
| secretaria-ve-hc-con-shared | alta | A | lib/visibility.ts:138,153-155,200,249 · lib/patients.ts:332-402,1026-1036 · booking-drawer/index.tsx:163 · patient-profile.tsx:356 | 🟢 | P0-S02p (nivel `admin`) + P0-S07sp (proyección `admin`, `setPatientDiagnosis` con `canWriteClinical`) + P0-S07u (drawer; "Usar como diagnóstico" ya no borra) + P0-S07v (perfil) |
| portal-userid-unique-500 | media | B | prisma/schema.prisma (Patient) · lib/portal-link-internal.ts · app/auth/{callback,confirm}/route.ts | 🟢 | Índice en P1-S10 (ES2a) + **ES4 S24a/S24v/P4.Z**: CAS `linkPatientCas` (count 1; P2002 → `conflict`), el callback y `/auth/confirm` capturan el P2002 del `UserProfile` (signOut + redirect, nunca 500) |
| plan-creation-sin-gate-basic | alta | B | ~~lib/programs.ts:164-187~~ · lib/plans-engine-internal.ts (`createPlanInTx`) | 🟢 | P0-S02a — `createProgram` con `hcAccessError` en la tx. Desde ES3 (S27a) `createProgram` no existe: toda alta va por el motor (`plans.manage`) |
| diagnosis-ejercicios-y-condicion-sin-gate | alta | B | lib/diagnosis.ts:208-280 | 🟢 | P0-S02d — gate full en la tx, ejercicios `assignable`, condición global o del tenant |
| apply-plan-template-null-sets-reps | media | B | lib/plans-engine-internal.ts:249-277 | 🟢 | P0-S02t — dosis `?? 3/12`. Desde ES3 el `applyPlanTemplate` viejo no existe (S27b): la plantilla va por `createPlan` con `templateId` y el motor usa `defaultSets ?? 3` / `defaultReps ?? 12` del ejercicio (P3.Z F1) |
| varios-planes-activos-take1 | media | B | lib/patients.ts:186 · lib/bookings.ts:697 · lib/diagnosis.ts:435 · lib/portal.ts:168 · patient-profile.tsx:63 | 🟢 | P0-S02a / S07k / S02d / S02p / S02u-perfil — `orderBy createdAt desc`; el perfil elige el ACTIVE más reciente y muestra "+N" |
| session-index-race-addCustomSession | media | B | ~~lib/sessions.ts:~745~~ · motor (`addPlanSessions`) | 🟢 | P0-S02s — `SELECT … FOR UPDATE` del programa. `addCustomSession` se retiró en ES3 (S27b); la carrera de 2 altas "a medida" sobre `addPlanSessions` sigue en `tests/integration/sessions.test.ts:320` |
| gating-ejercicios-incluye-archivados | media | B | lib/plan-gating.ts:88 · lib/sessions.ts:646,810,959 | 🟢 | P0-Ck (`assignableExerciseWhere`) + P0-S02s/S02d/S02t; el bulk no toca sesiones realizadas |
| statustag-tres-paletas | baja | B | components/ui/status-tag.tsx:83 | 🟢 | P0-S04b — un solo `StatusTag` con `--st-*`; drawer, Lista, perfil y Recepción lo re-exportan |
| tokens-inexistentes | baja | B | app/globals.css:26,34,51-52,63 | 🟢 | P0-S04a — `--lime-700`, `--navy-400`, `--disc-kine`/`--disc-osteo` (hex AA) y `--st-*` definidos; `tag.tsx` no necesitó cambios |
| saveDiagnosisDraft-rpc-muerta | baja | B | lib/diagnosis.ts:14 | 🟢 | P0-S02d — borrada (sin callers) |
| ics-ignora-clinical-read | media | B | lib/bookings-export-internal.ts:68-84 | 🟢 | P0-S02p — detalle solo con `bookingFieldAccess` (full **y** `clinical.read`); test `ics-export.test.ts` |
| plan-dates-utc-host | media | B | diagnostico-wizard.tsx:60 · assign-plan-modal.tsx:103 · plan-template-apply.tsx:10 · lib/plan-form-defaults.ts:32 | 🟢 | P0-S02u-diag + P0-S02u-plan — hoy AR con `toARDateKey` (`plan-view.tsx:346` no era bug). Absorbe `plan-startdate-utc-midnight` |
| updateProgram-desincroniza-total | alta | B | lib/plans-lifecycle.ts | 🟢 | P2-S15 (Ronda 17) + P3-S27a (Ronda 18): `updateProgram` se retiró entero; queda `updatePlanDetails` (título y notas, CAS). Cantidad y fechas solo por `addPlanSessions`/`archivePlanSessions`/`replanPlan` |
| hard-delete-plan-session | media | B | lib/programs.ts:328 (`deleteProgram`) · :344 (`deleteSession`) | 🟢 | P2-S15 (Ronda 17) — `deleteProgram` archiva (solo CANCELLED/COMPLETED); `deleteSession` rechaza (*"archivala desde el plan"*); archivar/restaurar por `archivePlan`/`archivePlanSessions`/`restoreSession`. Nada vinculado se borra (§5.39) |
| delete-service-sin-contar-planes | media | B | lib/services.ts:315-318 (`deleteService`) | 🟢 | P2-S13 (Ronda 17) — cuenta `bookings` y `programs` → mensaje, no P2003. Test `plan-refs-guards-services.test.ts` |
| ensureTag-kind-libre | media | B | lib/exercises.ts:268,277 | 🟢 | P2-S13x (Ronda 17) — allowlist `TENANT_CREATABLE_TAG_KINDS` (sin DISCIPLINE) y slugs `kinesiologia`/`osteopatia` reservados (`isReservedTagSlug`), también en los tags de `createExercise`. Test `exercises-discipline.test.ts` |
| reception-p2002-500 | media | B | lib/bookings.ts:1285 (`markReceptionAction`) | 🟢 | P2-S12 (Ronda 17) — "Deshacer Ausente" con otro turno activo de la sesión atrapa P2002 → mensaje. Test `plans-sync-bookings.test.ts` |
| upsert-holder-pisa-turno-de-plan | alta | B | lib/bookings.ts:759 (`createBooking`, upsert del holder) | 🟢 | P2-S12 (Ronda 17) — un reintento de alta sobre un turno adoptado (`programId` no nulo) devuelve éxito idempotente sin update (C3) |
| dashboard-session-index-crudo | baja | B | lib/dashboard.ts · app/(app)/seguimiento/[sessionId]/page.tsx:17-18,48 | 🟢 | P2-S14 (server, Ronda 17) + P3-S20 (página, Ronda 18) — "Sesión n de N" por ordinal entre vivas (M13); título/condición nulos sin `clinical.read` |
| limites-sesiones-divergentes | baja | B | lib/validation.ts:318 · diagnosis · plantillas · plan-view.tsx:419 | 🟡 | tope 60 (`PLAN_MAX_SESSIONS`) aplicado en P0 (S02a/S02d/S02t/S02u-plan). ES4: portal, chip e ICS cuentan sesiones VIVAS (V1-D18, «Sesión n de N»); el editor sigue sin verificar → **PF1** |
| plantillas-sin-crud | media | B | lib/plan-templates.ts · components/planes/templates/ | 🟢 | P3-S17t + P3-S21t (Ronda 18) — CRUD con disciplina, servicio, horario, precio y archivo; CAS opcional; autor o admin; `getTemplatePrefill` abre el editor; solo con el módulo `plantillas` |
| plan-status-sin-confirm | baja | B | components/planes/plan-lifecycle-dialogs.tsx:158 (`PlanStatusDialog`) | 🟢 | P0-S02u-plan + P3-S22a (Ronda 18) — cambio de estado por diálogo D7 (cancelar/mantener futuros), "cancelar" en variante danger |
| hero-plan-activo-falso | baja | B | components/patients/profile/hero.tsx:41-45 | 🟢 | P0-S02u-perfil + P3-S22h (Ronda 18) — chips por disciplina (`heroPlanChips`: ACTIVE antes que PAUSED), sin título; `HeroPlanState` retirado |
| service-duration-mayor-lookback | baja | C1 | lib/services.ts:70 (5..480) vs lookback 240 | 🔴 | C1 — Planes valida la duración efectiva 15..240 (`validatePlanRefsInTx`) y exige override |
| perf-baseline-se-regraba | baja | B | tests/perf/loaders.perf.test.ts:77-80 · pool-pressure:40 · agenda-multi:23 · tests/perf/compare.ts | 🟢 | P0-Cs + P0-Ct — `PERF_OUT_DIR` (medir fuera del árbol) + `compare.ts` contra el baseline versionado |

**Revisión de cierre de ES1 (P0.Z).** Revisor (a) (locks, dedupe, sesiones, TZ): 0 altos. Revisor (b) (seguridad,
E0/E1): 0 fugas nuevas; los H-b son preexistentes.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre |
|---|---|---|---|---|---|
| A1 prior-paid-cuenta-refunded | media | B | lib/plan-pricing.ts:309 (`priorPaidStamp`) | 🟢 | cerrado en P0.Z (fixer) — el reemplazo salía en $0 con un previo REFUNDED/AUTHORIZED. Ahora "cobro previo" = `bookingWasCollected` (`PAID`, `insurerPaidAt` o Payment `PAID`, `lib/plan-pricing.ts:89`); `bookingHasMoney` sigue para la fila bloqueada del reprecio. PLANES C5 |
| A3 sugerencia-ultima-fila-mismo-dia | baja | B | lib/availability/plan.ts (`classifyPlanRows`, última fila) | 🟢 | cerrado en P0.Z (fixer) — la última fila usaba `addDays(día,1)` y nunca sugería otro día; ahora pasa `null` (horizonte de `nextFreeSlot`) |
| A4 autocompletar-carrera-ultimas-sesiones | baja | B | lib/sessions.ts (`completeSessionFromSeguimiento`) | 🟢 | cerrado en P0.Z (fixer) — dos cierres concurrentes de las últimas sesiones nunca autocompletaban; ahora toma Session → `TreatmentProgram` `FOR UPDATE` antes del conteo (PLANES C2 (3)) |
| A5 reschedule-session-check-then-write | baja | B | lib/sessions.ts (`rescheduleSession`) | 🟢 | cerrado en P0.Z (fixer) — check-then-write sin lock; ahora toma Session → `TreatmentProgram` `FOR UPDATE` en la tx (PLANES C2 (3)) |
| H-b1 listpatients-oraculo-diagnostico | media | B | lib/patients.ts (`listPatients`) | 🟢 | cerrado en P0.Z (fixer) — era un oráculo de diagnóstico. Decisión: con filtros clínicos (diagnóstico / con plan / sin plan) un rol sin `clinical.read` recibe lista vacía; con obra social / edad / última visita se descartan las filas basic y se conservan las `admin`. Cerrado también el oráculo de email en `q` para filas basic. Test: `tests/integration/es1-review-fixes.test.ts` para `admin`/basic |
| H-b2 share-authority-secretaria | baja-media | B | lib/patients.ts (`requireShareAuthority`, `assignPatientToPractitioner`) | 🟢 | cerrado en P0.Z (fixer) — la Secretaria asignada manejaba shares y `assignPatientToPractitioner` no exigía `CLINICAL_ROLES`. Test: `es1-review-fixes.test.ts` |
| H-b3 guest-full-abre-billing | baja | B | lib/bookings.ts (turnos guest) | 🟢 | cerrado en P0.Z (fixer) — guest = full le abría a BILLING operar, borrar y cobrar turnos guest. Ahora `guestOperable` = `agenda.operateAll || clinical.read`; la Secretaria sigue fijando el copago de un guest (intencional). Test: `es1-review-fixes.test.ts` |
| H-b4 search-assignment-edad-plan | baja | B | lib/diagnosis.ts:404 (`searchPatientsForAssignment`) | 🟢 | cerrado en P0.Z (fixer) — devolvía edad y plan activo a cualquier rol (el picker del Plan Builder queda en propios + compartidos). Test: `es1-review-fixes.test.ts` |

**Hallazgos nuevos de ES1** (clasificados en el momento):

| Slug | Sev | Bloque | Ubicación | Estado | Destino |
|---|---|---|---|---|---|
| search-condition-sin-tenant-y-email-basic | baja | C | lib/search.ts:76-83,126 | 🟡 condiciones 🟢 en EV0 (EV-G) | C (queda el email) — la búsqueda de `condition` no filtra por tenant (con BYPASSRLS ve los nombres de condiciones privadas de otros consultorios; sin PHI) y a nivel basic muestra el email del paciente si no hay DNI |
| secretaria-edita-contacto-cobertura | media | C0 → T3 | lib/patients.ts (`updatePatient`, cobertura) · perfil `admin` | 🟢 T3c-1b `287ce14` + T3d-1u `bae6c00` | Era: el perfil `admin` solo leía (celdas `it.fails` de ES4 S26b). T3: rama `admin` + `patients.editAdmin` con lista cerrada (`.strict()`), clave clínica → rechazo sin escribir; alta con «Profesional a cargo» desde /pacientes; `getPatientBillingPreview` con `admin`; celdas de `authz-matrix.test.ts` dadas vuelta en T3c-1i. Ver «Ronda T3» |
| ui-filtros-y-selector-sin-clinical | baja | C0 | profile/hero.tsx (selector "Profesional a cargo") · PatientsSearchBar | 🔴 | C0 — el selector del hero debería listar solo roles clínicos (el server ya rechaza los otros) y la barra del directorio debería ocultar "Con plan/Sin plan" y el filtro de diagnóstico sin `clinical.read` (el server ya devuelve vacío) |
| directorio-admin-sin-contacto | baja | C0 | lib/patients.ts (`listPatients`) · patients-list.tsx:44 · recent-patients.tsx | 🔴 | C0 (no entró en ES3) — el directorio para `admin` sigue con la proyección básica (sin contacto); al sumar `admin` a `PatientRow`, los chequeos de UI pasan a la forma positiva `=== "full"` |
| deshacer-atendido-no-reabre-sesion-a-medida | media | B | lib/sessions.ts (`addCustomSession`) | 🟢 | P2-S12b (Ronda 17) — el título va a `Session.title` (M1), no a `notes`: la sesión a medida queda "untouched" y "Deshacer Atendido" la reabre. Desde P2.Z `addCustomSession` delega en el motor (H-a3) |
| wizard-mobile-sin-dias | baja | B | components/diagnostico/assign-plan-modal.tsx:10,39-40 | 🟢 | P3-S23 (Ronda 18) — el modal y el wizard abren el editor único prellenado, que tiene el horario por día |
| edit-toggles-tooltip-secretaria | baja | B | components/agenda/booking-drawer/edit-toggles.tsx:67 | 🔴 | P3 (o integrador) — "Editar duración + notas del turno" no aplica a la Secretaria |
| invite-app-bg-token | baja | C | app/invite/[token]/page.tsx:67 | 🔴 | C — `var(--app-bg, …)`: reemplazar por el fallback literal cuando se toque |
| time-blocks-lockcapacityscope | baja | C1 | lib/time-blocks.ts:152,340 | 🔴 | C1 perf — pasar `lockCapacityScope` a `lockCapacityMany` (1 sentencia) |

**Hallazgos de ES2a (P1.Z)** (Ronda 15):

| Slug | Sev | Bloque | Ubicación | Estado | Cierre |
|---|---|---|---|---|---|
| F1 pricing-check-null-mode | media | B | M1: `TreatmentProgram_pricing_check` · `PlanTemplate_pricing_check` | 🟢 | cerrado en P1.Z (fixer) — `=` → `IS NOT DISTINCT FROM`: con modo NULL el CHECK aceptaba precio (3VL). Enmienda de C1, avisada a Martin |
| F2 dedupe-agrupa-archivadas | baja | B | lib/plans-dedupe-internal.ts:72-85 | 🟢 | cerrado en P1.Z (fixer) — filtra `"archivedAt" IS NULL` si la columna existe; test "archivada + viva = 0" en `plans-dedupe.test.ts` |
| booking-patient-setnull-vs-plan-check | baja | B | init `Booking_patientId_fkey` (SET NULL) · M1 `Booking_plan_patient_check` | 🔴 | nota — latente: hoy lo frena `TreatmentProgram→Patient` RESTRICT. Revisar si se cambia el borrado de pacientes |

**Hallazgos de ES2b (P2.Z)** (Ronda 17). Revisor (a): concurrencia, locks C2, sincronía C4, extracción del core.
Revisor (b): plata C5, I6/I8, PHI del título, gates, autorización de la OS, contratos C7/C9. Todo lo marcado FIX quedó
cerrado por los fixers de P2.Z (motor, Seguimiento, plata) y verificado en el archivo.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| motor-moved-currentAt | media | B | lib/plans-engine-internal.ts:269,588,837 | 🟢 | P2.Z (fixer motor) — en modo `replan`, `commitPlanRowsInTx` comparaba la fecha nueva contra sí misma (`moved` siempre falso) y no movía la sesión existente cuya fila quedó libre (I3). Ahora `PlanEngineRow.currentAt` = fecha actual de la sesión; se borraron los 2 workarounds (S16a, S25a). Test `plans-engine-fixes.test.ts` |
| H-a1 sesion-realizada-con-turno-activo | media-alta | B | lib/sessions.ts:949-964 · lib/plans-engine-internal.ts:737 | 🟢 | P2.Z (fixers motor + Seguimiento) — el cierre en Seguimiento leía el turno activo antes del claim y el motor creaba/adoptaba turnos sin re-chequear `completedAt` → sesión realizada con turno futuro (cobro doble). Ahora el motor lockea las sesiones que escribe (`lockWrittenSessionsInTx`, stale si ya se cerró) y Seguimiento re-cuenta después del claim (rollback + *"La sesión cambió mientras la cerrabas: reintentá."*) |
| H-a2 deadlock-seguimiento-replan | media | B | lib/sessions.ts:706,996 · lib/plans-move-internal.ts:719 | 🟢 | P2.Z — Seguimiento/`rescheduleSession` (Session → Program `FOR UPDATE`) contra re-planificar/vincular/adoptar (Program antes que Session; la FK de Booking pide `FOR KEY SHARE` sobre el plan). Ahora `FOR NO KEY UPDATE` sobre el plan, replan lockea sesiones antes de escribir refs, Session antes de los INSERT de Booking y `withTxConflictRetry` en cierre y reschedule. ADR-004 |
| H-a3 / B-M1 addCustomSession-sin-motor | media | B | ~~lib/sessions.ts:1233~~ (retirada en ES3, S27b) | 🟢 | P2.Z — creaba la sesión sin cuota, sin chequear estado/tope ni el verificador (PACKAGE vinculado quedaba trabado por I6) y con gate propio. Ahora delega en `addSessionsInTx` (`plans.manage`: la Secretaria ya no puede; PACKAGE sin `packagePricing` → rechazo con copy; COMPLETED → rechazo) |
| H-a4 reschedule-session-p2002-500 | baja | B | lib/sessions.ts (`rescheduleSession`) | 🟢 | P2.Z — P2002 → mensaje (`UPDATE_SAME_INSTANT_ERROR`), como `updateBooking` |
| B-M2 reprecio-package-sin-precio-500 | media | B | lib/plan-pricing.ts:196,242 · `rejection()` de plans-edit/move/plans/diagnosis | 🟢 | P2.Z (fixer plata) — pasar a PACKAGE con filas bloqueadas sin cuota: preview OK y commit tiraba I6 → 500. Ahora `repricePlan` devuelve `locked-unpriced` (preview y commit) y `ProgramInvariantViolation` se mapea a error de dominio en los 4 `rejection()` |
| B-M3 toggleBilling-cobro-previo | media | B | lib/bookings.ts:1488-1498,1581 | 🟢 | P2.Z — marcar/desmarcar Cobrado en un turno de plan CANCELLED/NO_SHOW no re-sincronizaba el reemplazo ($0 para siempre, o cobro doble). Ahora re-estampa el turno activo de la sesión con CAS en la misma tx y devuelve `notice` (stale → rollback). `setBookingCopagoPaid`/`InsurerPaid` devuelven `notice?` → toast en ES3 |
| B-L1 listAllTags-sin-gate | baja | B | lib/exercises.ts:316 | 🟢 | P2.Z — sin gate de módulo ni filtro: devolvía el texto libre de Tags de otros consultorios. Ahora `[]` sin `ejercicios` y solo tags usados por ejercicios/condiciones globales o propios; el superadmin ve todo |
| B-L2 listPlanTemplates-sin-gate | baja | B | lib/plan-templates.ts:36 | 🟢 | P2.Z — `[]` sin el módulo `plantillas` |
| B-L3 autorizacion-usadas-dos-criterios | baja | B | lib/plans-load-internal.ts:319 | 🟢 | P2.Z — el motor contaba "usadas" con otro día que el detalle; ahora ambos con `sessionDayKey` |
| P2-FX1 buscador-agenda-roto-por-H-b4 | alta | B | lib/patient-search.ts:55 · components/patients/patient-picker.tsx:30 | 🟢 | P2.2 — el `PatientPicker` de la agenda usaba `searchPatientsForAssignment` (desde H-b4 solo `full`, desde S17d con módulo `diagnostico`): la Secretaria, un PRACTITIONER en básico y un consultorio General no encontraban pacientes (rompía PD-09). Ahora `searchPatientsForBooking` (nombre + DNI, sin gate de módulo) y prop `source` del picker. Test `patient-search-booking.test.ts` |
| search-assignment-archivados | baja | B | lib/diagnosis.ts:484 | 🟢 | S17d — `searchPatientsForAssignment` devolvía pacientes archivados; ahora `archivedAt: null` |
| tenant-factory-planes-ajenos | baja | B (tests) | tests/helpers/tenant-factory.ts (`deleteTenantDeep`) | 🟢 | S12b/orquestador — el sweep fallaba con planes de otro tenant que apuntaban a sede/servicio/profesional del tenant (FKs simples); ahora los borra antes |
| retry-p2034-agenda | media | C0/C1 | lib/time-blocks.ts (`applyDayLock`, `createTimeBlock`) · lib/bookings.ts (`createBooking`) | 🔴 | **C0/C1** — no reintentan P2034/40P01 (C2 lo pide) y tapan la excepción con un error genérico ("No pudimos …"). Los tests de carrera de S11x pasan, pero un deadlock real llega al usuario como error opaco |
| after-commit-fuera-de-planes | media | B (SV) | lib/time-blocks.ts · lib/public-booking*.ts · lib/mercadopago.ts | 🟢 | **SV06a/SV06b + FX1a/FX1b** (Ronda 20) — turnero (alta y hold reemplazado), webhook de MP (todo write de `Booking`, incluido `amount_mismatch` impago; desde T5 también la rama `?acct=`), candado y bloqueos llaman al hook; `guard-realtime` (c) y `realtime-emission.test.ts` lo fijan |
| gates-reimplementados-legacy | baja | B | lib/sessions.ts:649 (`rescheduleSession`) | 🟢 | P3-S27a/S27b (Ronda 18) — `createProgram` y `applyPlanTemplate` retirados; `rescheduleSession` → `assertPlanScheduleInTx` + full |
| onCreateTag-sin-error | baja | C1 | components/biblioteca/biblioteca-client.tsx:969 | 🔴 | **C1** — no atrapa el Error de `ensureTag`; en prod Next enmascara el mensaje y el usuario no ve por qué no se creó |
| autorizacion-por-vencer-dashboard | baja | C1 | lib/dashboard.ts | 🔴 | **C1** — S14 no sumó el aviso "autorización por vencer" (era opcional) |
| os-pagada-en-saldo | baja | C0 | lib/plans-read-internal.ts (`balanceOf`) | 🔴 | **C0** — decisión S14: la OS pagada (`insurerPaidAt`) no suma en "cobrado" (es copago vs OS); el saldo expone `insurerPaidBookings` (conteo). Borde: turno cancelado con OS pagada |
| payload-c9-agenda | baja | B | components/agenda/agenda-utils.ts:131-176 (`compactPlanFields` / `expandPlanFields`) | 🟢 | **P3-C (Ronda 18)** — DTO compacto: omite los neutros C9 y `serviceDiscipline` sale del catálogo en el cliente. Statements de la agenda = ES2b (16). El +5 % sobre turnos sueltos no se midió aparte (PERF §ES3) |

**Diferidos del planning de Planes** (sin fila propia hasta que se planifique su bloque):
- **D:** prepago o seña con MP (D6); cargo por ausencia; **cargo por cancelación tardía** (fila `cargo-cancelacion-tardia`); pagar online desde el portal.
- **C0:** "Cobrar paquete" (salvo PQ-08); arancel de OS retroactivo y turnero que cobra `service.priceCents` (P11; los ingresos del
  dashboard que solo cuentan MP se cerraron en ES3: fila `ingresos-dashboard-solo-mp`); resto de `retroactive-copago-on-coverage-replace`; matriz fina de cobros (la
  Secretaria marcando cobros o borrando turnos) y BILLING; BILLING en "cualquier profesional". La Secretaria sobre
  turnos de plan **ya no es diferido**: entra en P0 (S07sb) y P2 (PD-09).
- **C1:** condiciones custom en Diagnóstico; BK-01/03/04/05/08/09; dosis por tiempo; único anti-carrera del check-in de
  EVA; perf del batch y de `createBooking`; borrar `listBookingsInRange`; zoom por usuario; ~~aviso del candado si exige
  tocar `time-blocks.ts`~~ (hecho en ES3: `DayLockAffected.inPlan`); presupuesto de bundle bloqueante; duraciones > 240 min; **ejercicios del portal fuera de un
  plan** (los del plan entran en P4-S24e); adjunto de la orden médica de la OS; aviso "autorización por vencer" en el
  dashboard (no entró en S14: fila `autorizacion-por-vencer-dashboard`); FKs compuestas opcionales hacia Service/Practitioner/Location; sub-ramas de disciplina.
- **C2:** plan abierto. (`no-realtime-agenda-compartida` pasó a la corrida SV del bloque B el 07-oct.)
- **Contract de B-pre:** después de P4.

**Modelo de permisos (E1), vigente desde ES1:** nivel de acceso `admin` en `lib/visibility.ts` (datos administrativos,
nunca HC) y capabilities `agenda.operateAll` (OWNER, ADMIN, ASSISTANT), `plans.manage`, `plans.schedule` y
`plans.authorize` (aplicadas desde ES2b por `lib/plan-authz-internal.ts`, SECURITY §13). §5.6 y §5.35 quedaron enmendados.

### Hallazgos y filas de EV0 · verticales y /plataforma (07-oct-2026)

Contexto y contratos en [VERTICALES.md](VERTICALES.md) (plan vigente §15). Corrida **EV0** con la migración M2
`20261007120000_tenant_verticals`.

| Slug | Sev | Bloque | Ubicación | Estado | Sesión dueña / cierre |
|---|---|---|---|---|---|
| data-api-anon-sin-rls | **crítica** | A | 9 tablas de `public` sin RLS (`UserProfile`, `UserPreferences`, `Favorite`, `Tag`, `ExerciseTag`, `ConditionTag`, `ConditionExerciseLink`, `AnatomicalRegion`, `ConditionAnatomy`) + policies sin `TO <rol>` + grants por defecto de Supabase a `anon`/`authenticated` | 🟡 REVOKE en M2 ✅ + acción de Martin en consola: **pendiente** | Si la Data API (PostgREST) expone `public`, la **anon key** (pública) podría leer emails y **escribir `UserProfile.isPlatformAdmin`**. La app nunca usa PostgREST. **Acción de Martin en consola** (Settings → API → Data API: desactivarla o sacar `public`; precheck de solo lectura en VERTICALES.md §1) **+ REVOKE guardado en M2 (EV0)** (`REVOKE ALL … FROM anon, authenticated` + `ALTER DEFAULT PRIVILEGES`, solo si los roles existen) y guard que falla ante un GRANT a `anon`/`authenticated`. No lo resuelve el reset de prod. **EV0:** M2 con el REVOKE guardado (`tenant-verticals-m2.test.ts` con roles temporales) + guard 3c en `guard:isolation`; post-check en RUNBOOK |
| tenant-verticals | media | B | `Tenant` · `lib/tenant-modules.ts`* · `lib/authz.ts` · `lib/session.ts` | 🟢 EV0 | EV-M (M2) + EV-C1: tipo de consultorio (General / Kinesiología), matriz de módulos `modulesFor`, `assertModule`/`guardModuleSegment`, nav único `lib/nav.ts`. Cubre el gap "no hay gating por tenant" y los segmentos `/diagnostico`, `/seguimiento`, `/biblioteca`, `/terapia-manual` sin guard (EV-Gd). Avanza `plan-fields-inert-no-upgrade-no-enforcement` (el plan pasa a tener efecto) sin billing |
| plataforma-consultorios | media | B | `lib/platform-tenants*.ts`* · `app/(app)/plataforma/**` | 🟢 EV0 | EV-P1/P2/P3: el superadmin ve y configura todos los consultorios (vertical, plan, estado de suscripción, trial, turnero). `prismaService` + `requireSuperAdmin` por export; solo `count`/`_count` sobre modelos con PHI |
| turnero-sin-switch | media | B | `lib/public-booking*.ts` · `app/(booking)/c/[slug]/booking/page.tsx` | 🟢 EV0 | EV-T: `Tenant.publicBookingEnabled` (opt-in, EV-D2); apagado → página "Turnos online no disponibles" `noindex` (EV-D4), slots `[]` y submit rechazado sin escribir. Switch en Configuración (EV-K) y en /plataforma |
| entitlements-escritor-unico | alta | B | `lib/tenant-entitlements-internal.ts`* | 🟢 EV0 | EV-C2 (C-EV5): único escritor de `vertical/plan/subscriptionStatus/trialEndsAt/publicBookingEnabled` después de `bootstrapTenant`, con allowlist por `source`, FOR UPDATE + CAS. Gate: grep 1 de VERTICALES.md §4 |
| audit-plataforma-en-tenant-afectado | media | B | `lib/audit.ts` | 🟢 EV0 | EV-C2 (C-EV6): `auditPlatformInTx` audita en el tenant **afectado** (`action: "platform.*"`, `payload.platform.actorHomeTenantId`), no en el del superadmin |
| facetas-condiciones-cross-tenant | media | A | `lib/exercises.ts` (`loadFilterFacets`) | 🟢 EV0 V.Z (P1) | Preexistente: `condition.findMany` sin `where` → con BYPASSRLS listaba condiciones custom de todos los consultorios. Ahora tenant + globales y `[]` sin `diagnostico`. Test con el rol owner en `ev0-review-fixes.test.ts` |
| turnero-prefill-cross-tenant | media | B | `lib/public-booking-internal.ts` (`findPatientByEmailForPrefill`) | 🟢 EV0 V.Z (P2) | Preexistente (PD-14): prefill con PII de una ficha de **otro** consultorio. Ahora `tenantId` obligatorio; `userId` → ficha única por email → nada. Test: ficha en A, sesión en `/c/B` → prefill null |
| search-conditions-cmdk-sin-tenant | baja | C | `lib/search.ts:76-83` | 🟢 EV0 (EV-G) | ⌘K de condiciones sin filtro de tenant. Cerrado; ver la fila `search-condition-sin-tenant-y-email-basic` (queda el email a nivel basic) |
| copy-kinesiologo-en-general | baja | B | users-panel, step-team, steps-catalog (placeholder), hero "Kinesiólogo asignado"; "Título (diagnóstico)" en modal/drawer de turno | 🟢 EV1 | **EV1-C1/C2** — «Profesional», «turnos», «Motivo de consulta» y sin «Usar como diagnóstico» en General; Kine igual |
| isbasic-muerto-en-plataforma | baja | B | `biblioteca/[slug]:64` (tag Común/Pro), exercise-admin-client / exercise-drawer (toggle), `validation.ts:401` | 🟢 EV1 | **EV1-D** + integrador — sin tag, toggle, filtro ni orden «Plan»; zod ya no acepta `isBasic`; `tier` fuera de `CatalogPrefs`. La columna queda en la DB (sin migración) |
| soporte-escribinos-sin-canal | baja | B | `components/booking/booking-unavailable.tsx`, mensajes "escribinos" | 🟢 | **BO-Z B4** — `SupportContact` (mailto real) en banda de acceso, «Plan y uso», cuenta desactivada; el turnero muestra solo el contacto del consultorio. El onboarding lo cerró **VX2-e** |
| exercise-drawer-link-en-general | baja | B | exercise-drawer (link a `/biblioteca`) | 🟢 EV1 | **EV1-D** — el link «Ver ficha completa» sale solo con `showFichaLink`, que pide Biblioteca (`biblioteca-client.tsx`), no Plataforma |

**Notas:**
- `no-realtime-agenda-compartida` (C2) se adelantó a la corrida **SV** (M5) y se cerró en la Ronda 20
  ([VERTICALES.md §7](VERTICALES.md)).
- Cambio de comportamiento aceptado: Kine FREE/STARTER dejan de ver los ejercicios globales `isBasic` (solo PRO ve el
  catálogo de Plataforma).
- Reset de prod (07-oct): el hotfix de E0 se cae y los prechecks de datos de Planes también (PLANES.md §16).

### Hallazgos y decisiones del 08-oct (post-ES2b, antes de ES3)

Fuente: plan vigente §16 (decisiones de Martin en [PLANES.md «Estado»](PLANES.md)). Orden: ES3 ✅ (M3a) → SR ✅ (M4) → SV (M5) → ES4 → EV1.

| Slug | Sev | Bloque | Ubicación | Estado | Sesión dueña / cierre |
|---|---|---|---|---|---|
| ingresos-dashboard-solo-mp | media | B (era C0, P11) | `lib/dashboard.ts:525-619` (`getRevenue`) · `lib/dashboard-revenue.ts` · `components/dashboard/revenue-card.tsx` · `lib/bookings.ts:1549,1554,1727` | 🟢 ES3 (Ronda 18) | Sumaba **solo** los `Payment` de MP. **M3a + S14r:** MP + copagos marcados a mano por `copagoPaidAt` (sin duplicar los de MP), OS aparte por `insurerPaidAt`, selector Mes/Semana en `dashboardPrefs`; pactado de un plan CANCELLED = devengado. Re-marcar un copago u OS ya cobrado no muda la fecha de mes (P3.Z). Los copagos marcados antes de M3a quedan con fecha NULL y no cuentan (irrelevante con el reset). Quién lo ve: cerrado en SR (fila `ingresos-visibles-a-todo-rol`, SR-D5I) |
| salas-inexistentes | media | B (SR) | `lib/rooms.ts` · `lib/availability/rooms.ts` · `lib/booking-rooms-internal.ts` · M4 | 🟢 SR (Ronda 19) | **SR** (M4 `rooms`, decisión 7): salas por sede, sala por franja con vigencia (la UI ahora usa `validFrom`/`validUntil`), choque duro entre profesionales en Configuración, conflicto de sala en el turno con aviso y forzado, bloqueo de sala, vista "Por sala". [ARCHITECTURE §Salas](ARCHITECTURE.md) |
| cargo-cancelacion-tardia | baja | D | saldo del plan (`planBalance`) | 🔴 | **D**, junto con el cargo por ausencia (decisión 3): cancelar no genera cargo; hay que modelar "cargos" en el saldo para que no aparezcan como plata a favor del paciente |

### Hallazgos de ES3 (P3.Z, 08-oct-2026)

Ronda 18. Revisor (a): UI, contratos C9/C10/C13, densidad de la Secretaria, a11y y PHI. Revisor (b): server de ES3 y que
no queden puertas que salteen el motor (sin bypass: los sobrevivientes de `programs.ts` y `sessions`/`diagnosis` tienen
gate; `searchPatientsForAssignment` sí tiene caller, `components/patients/patient-picker-search.ts:27`). Todo lo 🟢 lo
cerraron los fixers F1-F3b o el integrador, con test primero, y se verificó en el archivo.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| plantillas-modulo-perdido-en-retiro | **alta** | B | lib/plans-engine-internal.ts:193-200 (`validatePlanRefsInTx`) | 🟢 | F1 — al retirar `applyPlanTemplate` (que lo cortaba con `[P0-S02t] FREE no aplica`) se perdió la barrera: un consultorio FREE creaba un plan con `templateId` por RPC. Ahora `templateId` exige `canBuildTemplates` con el copy de módulo. `it.fails` dado vuelta en `tests/integration/plan-templates-authz.test.ts` |
| dosis-plantilla-fija | media | B | lib/plans-engine-internal.ts:249-277 | 🟢 | F1 — con plantilla y sin `exercises`, la dosis era 3×12 fija; ahora `defaultSets ?? 3` / `defaultReps ?? 12` del ejercicio (C8) |
| ejercicio-plantilla-archivado-mata-alta | media | B | lib/plans-engine-internal.ts:244-264 | 🟢 | F1 — un ejercicio de la plantilla archivado después rechazaba el alta entera. Los ids **de la plantilla** se filtran por asignables; solo se rechazan los que manda el cliente |
| a-medida-sin-fecha-stale | media | B | lib/plans-edit-internal.ts:370-381 (`buildAdd`) | 🟢 | F1 — "a medida" sin fecha en un plan sin horario usaba `now + 7d` con milisegundos → `stateToken` distinto entre preview y commit → stale siempre. Anclado al día AR. Test endurecido (`plans-sync-sessions.test.ts:669`) |
| remarcar-cobro-muda-fecha | baja | B | lib/bookings.ts:1549,1554 (`toggleBilling`) | 🟢 | Revisor (b) B1 + integrador — re-marcar un copago u OS ya cobrado reescribía `copagoPaidAt`/`insurerPaidAt` y el cobro se mudaba de mes en el widget. Desmarcar sigue limpiando `copagoPaidAt` |
| plantilla-colega-valida-con-actor | baja | B | lib/plan-templates.ts:505-511 (`updatePlanTemplate`) | 🟢 | F1 — un admin editando la plantilla de un colega validaba el servicio con él mismo como responsable; ahora con `cur.authorId` |
| schedulable-sin-programId | media | B | lib/plans-read-types.ts:220-233 | 🟢 | Integrador (S19c H1) + revisor (b) M1 — sin `programId` la UI adivinaba el plan por disciplina y total y elegía mal con 2 planes de la misma disciplina. La allowlist suma `programId` (un id, no PHI) |
| authorization-en-prefill-url | media | B | lib/plans-deeplink.ts:60-87 | 🟢 | F1 — el código de la autorización de la OS (texto libre) viajaba en `?prefill=`. Fuera del schema; un link viejo abre igual |
| day-lock-aviso-generico | baja | B | lib/time-blocks.ts:247 · components/agenda/day-lock/day-lock-dialog.tsx:74-108 | 🟢 | F1 + F3a — L11: `DayLockAffected.inPlan`; el aviso cuenta solo sesiones de plan y suma un chip "Plan" por fila |
| preview-index-no-ordinal | media | B | components/planes/plan-preview-table.tsx:433 | 🟢 | F2 — la columna "#" mostraba `row.index`; ahora `ordinalOf` en generar/re-planificar/agregar |
| editor-buscando-turnos-trabado | media | B | components/planes/plan-editor-drawer.tsx:367 | 🟢 | F2 — `runPreview` sin manejo de error dejaba el editor en "Buscando turnos…" con la red caída; ahora *"No pudimos revisar la agenda. Probá de nuevo."* |
| stale-loops-d7-vincular | media | B | components/planes/plan-lifecycle-dialogs.tsx:230 · components/agenda/booking-drawer/plan-row.tsx:389 | 🟢 | F2 + F3a — `PlanStatusDialog` y "Vincular a una sesión" no se recuperaban de un stale |
| resumen-general-con-planes | media | B | components/patients/profile/views/resumen-view.tsx:69-71 | 🟢 | F3b — en un consultorio General el Resumen mostraba "Plan de tratamiento" y "Diagnóstico principal" |
| eva-sin-modulo-evaluaciones | media | B | lib/patients.ts:763-765,1158-1159 · resumen-view.tsx:266-273 | 🟢 | Integrador (S22b H1/H2, enmienda EV0) — `getPatientEvaScores` → `[]` y `recordEvaScore` tira sin `evaluaciones`; la UI no monta el slot |
| drawer-plan-ux-es3 | baja | B | components/agenda/booking-drawer/index.tsx:725 · plan-row.tsx:279 · grid/booking-card.tsx:71 | 🟢 | F3a — "Cancelalo" solo en PENDING/CONFIRMED; los links de la fila Plan pasan por el dirty-guard; el conteo de Semana excluye cancelados como la leyenda; `aria-label` de la leyenda en el botón |
| perfil-seguimiento-ux-es3 | baja | B | turnos-view / facturacion-view · tabs-bar.tsx · components/seguimiento/session-detail.tsx:149 | 🟢 | F3b — tablas de Turnos/Facturación con scroll interno en mobile; pestañas del perfil como `nav` + `aria-current`; `?agendar=1` se limpia al montar |
| copy-completado-finalizado | baja | B | components/planes/plan-booking-groups.ts:193 | 🟢 | F2 — "Completado" vs "Finalizado": unificado en "Finalizado" (PLANES C13) |
| tests-titulo-no-podian-fallar | baja | B (tests) | plan-card.test · planes.test · facturacion-plan.test | 🟢 | F2 + F3b — los tests de "sin título" para la Secretaria usaban fixtures sin título; ahora con un título secreto que no tiene que aparecer |
| ingresos-visibles-a-todo-rol | baja | B (SR; era C0) | lib/dashboard-revenue.ts:152 (`revenueScopeFor`) · lib/dashboard.ts:679 | 🟢 SR (Ronda 19) | **SR-D5I** (decisión 5 de Martin): `billing.manage` ve todo el consultorio, PRACTITIONER lo suyo, la Secretaria nada (widget, KPI y picker ocultos; `getRevenue` → error sin consultar). Clave de cache con el scope; test de fuga con cache real que afirma los `keyParts`. Filtro del OWNER por profesional: `/caja` (CF2). **Enmienda CF2 (02-nov, D-CF2-16):** la Secretaria ve «Cobrado hoy» (Inicio y `/caja` solo hoy, copagos + online, sin OS ni mes, con «Destina/Recibe»); el widget de Ingresos le sigue oculto |
| facturacion-cancelados-con-cobro | baja | B (SR; era C0) | components/planes/plan-booking-groups.ts:242 (`isBillingVisible`) · facturacion-view.tsx | 🟢 SR (Ronda 19) | **SR-D4F** (decisión 4 de Martin): cancelados y ausentes con cobro visibles **siempre**, agrupada o no, y en "percibido" (REFUNDED/AUTHORIZED visibles) |
| programs-sobrevivientes | baja | B | lib/programs.ts (`setProgramStatus`, `deleteProgram`, `deleteSession`) | ⚪ decidido | Decisión 2 de Martin (08-oct): **se quedan** (gate `planes`, sin bypass del motor, sin callers de app); no se retiran en EV1 |
| bulk-exercises-rango-por-index | baja | C1 | lib/sessions.ts (`bulkAddSessionExercises`) | 🔴 | **C1** — el rango filtra por `index`, no por ordinal (`fromOrdinal`); `firstSinTurno` de `PlanListRow` ya no hace falta |
| recordatorio-whatsapp-sin-ordinal | baja | C1 | share-actions (WhatsApp) · `recordatorioSessionLabel` | 🔴 | **C1** — el recordatorio impreso dice "Sesión n de N"; el de WhatsApp todavía no |
| slot-cell-helpers-bundle | baja | C1 | components/agenda/grid/slot-cell.tsx | 🔴 | **C1** — separar los helpers para bajar el bundle de la agenda |
| plan-template-prefill-doble | baja | C1 | components/patients/plan-template-apply.tsx | 🔴 | **C1** — pide `getTemplatePrefill` dos veces |
| label-codigo-de-la-orden | baja | C1 | form del editor (autorización de la OS) | 🔴 | **C1** — label "Código de la orden" (F2 H3, opcional, no aplicado) |
| tabs-perfil-patron-incompleto | baja | C1 | components/patients/profile/tabs-bar.tsx | 🔴 | **C1** — hoy `nav` + `aria-current` (correcto); el patrón tabs completo con flechas queda para C1 |
| diagnosis-name-en-plandto | baja | C1 | lib/plans-read-types.ts (`PlanDTO`) · resumen-view | 🔴 | **C1** (decisión 6) — el Resumen muestra `diagnosisTitle ?? título del plan`; la condición requiere `diagnosisName` |
| renovar-autorizacion-sin-os | baja | C1 | booking-drawer (fila Plan) | 🔴 | **C1** (decisión 7) — "Renovar autorización" aparece en todo turno de plan con `plans.authorize`; C9 no dice si el plan tiene OS |
| bundle-es3-sobre-criterio | baja | C1 | `/planes` 184,5 kB · `/agenda` 202 · `/pacientes/[id]` 205 | 🟢 | **PF1-Z (16-oct)** — `/planes` 170,6 · `/agenda` 175,7 · `/pacientes/[id]` 171,7 kB; bundle bloqueante ≤ 180. [PERF.md §Bundle](PERF.md) |
| archivar-paciente-lista-sin-L9 | baja | B (ES4) | patient-row-actions · bulk-select | 🟢 | **ES4 S32a** — la fila y el bulk pasan por `ArchivePatientDialog` (`rowArchiveStep`; sin `livePlanCount` se pregunta siempre con `planes`) |
| bookings-conflict-literal | baja | B | lib/bookings.ts:1075 | 🔴 | nota — el literal del conflicto → `PRACTITIONER_CONFLICT_ERROR` (`lib/bookings-constants.ts`) cuando se reabra el archivo |
| r-legacy-sin-a-medida | baja | B | motor (`addPlanSessions`) | ⚪ decidido | Decisión 3 de Martin (08-oct): un plan sin responsable/servicio no acepta "a medida" ("Plan inválido."). **Se deja** (prod se resetea) |

### Hallazgos de SR (SRZ, 08-oct-2026)

Ronda 19. Revisor (a): server (locks C2 (1b), RLS, FKs compuestas, M4, SR-D1..D8 + §17.5, plata). Revisor (b): UI densa
de la Secretaria, a11y, PHI y "sin salas = igual". Todo lo 🟢 lo cerraron los fixers (FX1 server/tests, FX2a agenda,
FX2b drawer/modal/PlanCard, FX3 editor y KPI) o el orquestador en el gate, y se verificó en el archivo.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| reprogramar-plan-sala-ocupada-sin-salida | media | B | components/planes/plan-card.tsx:260-270 (`rescheduleForceFor`) | 🟢 | FX2b — el server devolvía `ROOM_BUSY_ERROR`/`ROOM_BLOCKED_ERROR` y aceptaba `allowRoomConflict`, pero la UI no ofrecía forzar. Ahora "Moverlo igual (sala ocupada)", sin decir "sobreturno" (SR-D2) |
| room-lookback-240 | media | B | lib/booking-rooms-internal.ts:23 (`ROOM_LOOKBACK_MIN`) | 🟢 | FX1 — heredaba 240 min del cupo; un turno de > 4 h de otro profesional (gimnasio) no contaba. 480 = máximo de `Service.durationMin`, solo en la carga de sala (con índice) |
| franja-vencida-sala-archivada | media | B | lib/practitioner-schedule.ts:244 (`badRoomErrors`) · editor de horarios | 🟢 | FX1 + FX3 — una franja vieja con sala archivada impedía guardar la semana; server y cliente ignoran las vencidas (`validUntil` < hoy AR) |
| dashboard-revenue-flaky-unique | baja | B (tests) | tests/integration/dashboard-revenue-scope.test.ts:90-104 | 🟢 | FX1 — 3 turnos del mismo paciente con `new Date()` chocaban con el índice único parcial en el mismo ms; ahora escalonados (los ingresos no cuentan por `scheduledFor`) |
| test-fuga-cache-sin-clave | media | B (tests) | tests/helpers/integration-setup.ts:43 · dashboard-revenue-scope.test.ts | 🟢 | FX1 — el test seguía verde si se borraba el scope de los `keyParts` (el mock armaba la clave con los argumentos). `useRealUnstableCache()` devuelve los `keyParts` y el test afirma `own:<pid>`/`tenant` (mutación detectada) |
| por-sala-asignada-interrogacion | media | B | components/agenda/agenda-client.tsx:445 (`roomPractitionerById`) | 🟢 | FX2a — "Asignada: ? 9–13" con un solo profesional o con un chip puesto; ahora con todos los profesionales |
| por-sala-ocupacion-filtrada-por-chips | media | B | components/agenda/agenda-client.tsx:551,817 | 🟢 | FX2a — con un chip, una sala ocupada por otro profesional se veía libre y la Secretaria forzaba sin saber por qué. "Por sala" no aplica el filtro de profesionales y oculta los chips |
| vigencia-visible-sin-salas | media | B | components/configuracion/panels/practitioners/schedule-editor.tsx | 🟢 | FX3 — el cliente vivo (sin salas) veía una línea más por franja; ahora solo con salas o si la franja ya tiene vigencia (nunca se esconde un dato cargado) |
| sin-sala-mezcla-sedes | media | B | components/agenda/views/room-day-panel.tsx | 🟢 | FX2a — con "Todas las sedes", "Sin sala" mostraba turnos de otras sedes; ahora filtra a la sede del alcance |
| sr-ui-bajas | baja | B | room-filter.tsx · room-row.tsx · room-day-view.tsx · agenda-client.tsx · telemedicine-section.tsx · day-lock-dialog.tsx | 🟢 | FX2a/FX2b — total de "Todas las salas"; foco del drawer y del modal; copy del vacío según capability; toggle siempre con opción marcada; "Sala archivada" en tarjetas/Recepción (`withArchivedRooms`, `components/agenda/agenda-utils.ts:253-274`); select de sala solo con salas en la sede; `aria-describedby` del error del candado |
| kpi-picker-secretaria-ingresos | baja | B | lib/preferences-constants.ts:206,217 (`kpiOptionsFor`, `pinnableKpis`) | 🟢 | FX3 — el picker le ofrecía "Ingresos del mes" a la Secretaria (fijarla dejaba la fila vacía); el PRACTITIONER ve "Tus ingresos del mes" |
| tests-conexiones-agotadas | media | B (tests) | tests/helpers/query-counter.ts:31-50 (`installQueryCounter`) | 🟢 | Gate — 2 clientes Prisma por archivo sin cerrar agotaban las 100 conexiones; singleton por proceso (pico 60) |
| dashboard-revenue-pool | media | B | lib/dashboard.ts:585,642 (`revenueAmountsInTx`, `loadRevenue`) | 🟢 | Gate — 6 tx interactivas de ingresos en paralelo con los counts → timeout de pool intermitente (riesgo real en prod). Una tx en serie; 19 → 15 tx |
| today-slot-ayer | baja | B (tests) | tests/integration/plans-sync-bookings.test.ts:74 · plans-sync-sessions | 🟢 | Gate — "una hora antes de ahora" caía ayer entre 00:00 y 01:30 AR; piso en el inicio del día AR |
| bloqueo-sala-bloquea-a-todos | media | B | lib/bookings-core.ts:534-550 (`liveBlocksInTx`) | 🟢 | Gate — un bloqueo de sala (con `practitionerId` null por CHECK) se leía como "todo el equipo" en el alta y el batch. `roomId: null` + test que falla sin el fix (§5.42) |
| copy-sala-ocupada-genero | baja | C1 | lib/bookings-constants.ts:62 (`ROOM_BUSY_ERROR`) · booking-force-flags · booking-modal-state | 🔴 | **C1** — "Sala A está ocupado/bloqueado": concordancia de género; salida neutra "Ya hay alguien en X a esa hora." |
| aviso-sala-sin-profesional | baja | C1 | outcome `room-busy` | 🔴 | **C1** — el aviso no dice con quién está ocupada ("turno con Ana Pérez"): el server no manda el profesional |
| delete-exception-sin-reaviso | baja | C1 | lib/practitioner-schedule.ts (`deleteException`) | 🔴 | **C1** — borrar un CLOSED rehabilita una plantilla con sala que puede chocar con la excepción de otro; SR-D4 dice aviso, hoy no avisa |
| golden-sin-salas | baja | C1 (tests) | tests/unit/render/agenda-client.test.tsx | 🔴 | **C1** — "sin salas = igual" compara `rooms` ausente contra `[]` con el código nuevo; la comparación contra HEAD se hizo con un test temporal. Dejar un golden fijo de las 5 vistas |
| room-filter-densidad | baja | C1 | components/agenda/room-filter.tsx | 🔴 | **C1** — con > 4 salas los chips parten el toolbar en 2 líneas; pasar a `<select>` como el fallback de profesionales |
| por-sala-filtro-sin-sala | baja | C1 | components/agenda/views/room-day-panel.tsx | 🔴 | **C1** — con el filtro "Sin sala", "Por sala" dibuja las salas vacías más "Sin sala"; mostrar solo esa columna |
| bundle-sr-sobre-criterio | baja | C1 | `/agenda` 204,5 kB · `/configuracion` 216,2 kB | 🟢 | **PF1-Z (16-oct)** — `/agenda` 175,7 · `/configuracion` 140,7 kB (paneles y `WeekDrawer` diferidos en PF1.1). [PERF.md §Bundle](PERF.md) |
| dashboard-counts-tx-paralelas | baja | C1 (perf) | lib/dashboard.ts (`getDashboardPageData`) | 🟢 PF2-a | 15-16 tx en frío → **2** (≤ 1 caliente): los counts en una tx propia dentro de `unstable_cache` (`pf2-dashboard-budget`) |
| ingresos-filtro-owner-por-profesional | baja | C0 | dashboard (widget de ingresos) · app/(app)/caja/ | 🟢 CF2 (`/caja`) | El widget sigue con el total del consultorio; el desglose por profesional (Día/Mes, 3 fuentes, reparto) está en `/caja` (ADR-033, «Ronda CF2») |

### Hallazgos de SV (SVZ, 13/14-oct-2026)

Ronda 20. Revisor (a): token, policy, PHI del payload, service key, CSP, SSE autenticado, write-paths sin emitir.
Revisor (b): coalescer, reconexión, densidad de la Secretaria, a11y, reduced motion, copy. Lo 🟢 lo cerraron las
sesiones (SV04a, SV06a/b, SV08), los fixers (FX1a/FX1b server, FX2a `/sala`, FX2b avisos/toast/indicador) o el
integrador, y se verificó en el archivo.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| hook-early-return-sin-publish | alta | B | lib/booking-events-internal.ts:74 | 🟢 | SV04a — con `invalidateCaches:false` el hook hacía `return` y Recepción «llegó» no avisaba a nadie. El flag apaga solo la invalidación; `it.fails("[SV04a]…")` dado vuelta |
| write-paths-sin-emitir | media | B | lib/public-booking*.ts · lib/mercadopago.ts · lib/time-blocks.ts | 🟢 | SV06a/SV06b — ver `after-commit-fuera-de-planes`. Guard (c) los vigila |
| refs-planes-sin-sala | media | B | lib/plans-lifecycle-internal.ts · lib/plans-adopt-internal.ts · lib/sessions.ts | 🟢 | FX1a (SV08-gap) — cancelar plan, adoptar serie y reprogramar sesión publicaban sin `roomId`: «Por sala» no se enteraba |
| ref-adoptado-profesional-del-plan | media | B | lib/plans-engine-internal.ts (adopción en `commitPlanRowsInTx`) | 🟢 | FX1a (SV08-gap) — el turno adoptado se avisaba con `program.practitionerId` (agenda equivocada; `null` sin responsable). Ahora profesional y sala del turno, del pool ya cargado (0 sentencias) |
| webhook-mismatch-sin-emitir | media | B | lib/mercadopago.ts:417-436 | 🟢 | FX1a — `amount_mismatch` sobre un turno impago escribe `paymentStatus=FAILED` y no emitía; ahora emite siempre que escribió `Booking` (replay no) |
| bloqueo-multidia-n-posts | baja | B | lib/time-blocks.ts:120-138 | 🟢 | FX1b — un bloqueo de una semana hacía 7 POST + 7 `revalidateTag`; ahora 1 con `day:null` |
| mover-dia-arrastra-estampas | media | B | lib/bookings-core.ts:1363,1732 | 🟢 | FX1b — un turno «llamado» movido a mañana aparecía mañana como llegado. Cambiar de día AR limpia `arrivedAt/calledAt/attendingAt` en el mismo UPDATE |
| mint-token-tira | baja | B | lib/realtime-token.ts:68 | 🟢 | FX1b — un error no tipado salía como excepción de la action; ahora `{ok:false, error:"realtime-error"}` y el cliente degrada a polling |
| env-supabase-sin-anon | baja | B | lib/env.ts:95 | 🟢 | FX1b — con `supabase` en Production faltaba exigir `NEXT_PUBLIC_SUPABASE_ANON_KEY` (sin ella la sala cae a polling en silencio) |
| sala-congelada-con-off | media | B | lib/sala-board-state.ts:546 · components/sala/sala-client.tsx:190 | 🟢 | FX2a · A1 — con `off` el provider no pollea y `/sala` quedaba fija. Pollea sola cada 60 s y al volver la pestaña |
| sala-refetch-phi | media | B | lib/sala-bookings.ts | 🟢 | FX2a — el re-pedido en vivo usaba `listAgendaBookings` desde el cliente y a OWNER/PRACTITIONER les viajaban `title/description/notes`. `listSalaBookings` proyecta en el server (PD-13), ventana ≤ 36 h |
| banda-pase-mueve-tablero | baja | B | components/sala/sala-css.ts:20 | 🟢 | FX2a · A2 — la banda «Pase …» empujaba el tablero ~70 px y a los 8 s lo devolvía; ahora es overlay, y «Nadie en la sala» tiene su hueco reservado |
| foco-teclado-sala-y-toast | media | B | components/sala/sala-card.tsx:42 · components/ui/toast.tsx:486 | 🟢 | FX2a · M1 / FX2b — remontar la card (anillo de llegada) o el texto del toast le sacaba el foco a quien operaba con teclado |
| contadores-sala-vs-recepcion | baja | B | lib/sala-board-state.ts:274 | 🟢 | FX2a · M3 — «En sala» incluye a los llamados en las dos vistas |
| sala-densidad-rerender | baja | B | components/sala/sala-board.tsx:20 · sala-card.tsx:151 | 🟢 | FX2a · M5 — columnas y cards `memo` por firma |
| live-indicator-anuncia-vaiven | baja | B | components/realtime/live-indicator.tsx:33 | 🟢 | FX2b — solo se anuncian `live` y `polling` |
| avisos-sin-card-con-off | baja | B | components/configuracion/panels/general-panel.tsx:292 | 🟢 | FX2b · M4 — la Card se ve con `off`, con nota; el menú de la agenda la oculta |
| short-name-duplicado | baja | B | lib/patient-short-name.ts | 🟢 | Integrador — fuente única para tablero y avisos (sin deps en el bundle del provider) |
| turnero-revalidatepath-doble | baja | B | lib/public-booking.ts (submit) | 🟢 | **VX2-d1** — `lib/public-booking.ts` ya no llama `revalidatePath("/agenda","/dashboard")`: alcanza el hook de invalidación |
| reset-borra-biblioteca-global | baja | **A** | `DROP SCHEMA public` del go-live; `prisma/seed.ts` | 🟡 | **No bloquea (Martin, 14-oct): todo el catálogo clínico de prod es demo y por ahora no hay reset.** Vuelve a ser alto el día que haya contenido real cargado desde Plataforma. El reset borra ejercicios globales, condiciones de Diagnóstico, tags, regiones y media; el único loader es `prisma/seed.ts` (solo local, se niega a correr contra una base remota). `scripts/catalog-import.ts` cubre obras sociales y prácticas, no lo clínico. Fix: script `catalog-global export/restore` de las tablas globales (filas con `tenantId IS NULL`) con tests, o no resetear y migrar la base viva. Paso 1 de [GO-LIVE-PASO-A-PASO.md](historico/GO-LIVE-PASO-A-PASO.md) |
| sala-canoperate-ui-vs-server | baja | C0 | components/agenda/reception/reception-operable.ts · lib/sala-board-state.ts | 🟢 AS-0d `70f2ef9` + `1270505` | `receptionRowOperable` = misma regla que `markReceptionAction`: el turno **propio** es operable aunque el paciente sea `basic`. SV-D2 se mantiene: el profesional opera solo sus filas; quien opera la agenda, todas |
| guard-realtime-por-archivo | baja | C1 | scripts/guard-realtime.mjs:340-370 | 🔴 | **C1** — la regla (c) mira por archivo, no por función: una action nueva que escriba sin emitir en un archivo que ya emite pasa. Hoy lo cubre `realtime-emission` caso por caso |
| flash-agenda-rerender | baja | C1 | components/agenda/grid/booking-card.tsx:~204 | 🔴 | **C1** — un segundo cambio de la misma card mientras sigue marcada no reinicia el flash; cada cambio re-renderiza todas las `BookingCard` por `useContext` |
| flash-solo-bookingcard | baja | C1 | components/agenda/views/* | 🔴 | **C1** — el flash está en Día / Por profesional / Por sala; Semana, Lista y Recepción no titilan |
| realtime-leader-election | baja | C1 | components/providers/realtime-provider.tsx | 🔴 | **C1** (SV-D14) — un socket y un mint por pestaña; chime en dos pestañas visibles del mismo usuario |
| arrival-alerts-refetch-por-pestana | baja | C1 (perf) | components/providers/arrival-alerts.tsx | 🔴 | **C1** — cada pestaña re-pide hoy por lote relevante (coalescido). Medir con el tenant perf |
| horarios-config-en-vivo | baja | C | lib/practitioner-schedule.ts | 🔴 | **C** (SV-D12) — cambios de horarios en Configuración no publican `availability`. No entró en el reparto de EV1 |
| sala-tv-y-campana | baja | D | lib/realtime-display-token.ts:67 · lib/notifications.ts | 🟢 T7 + PL-F | La TV de sala salió en T7 (ADR-028) con el **mismo** topic y claims que el staff (TV-D12: M5 sin cambios), no un topic propio. La campana con avisos persistidos existe desde PL-F (H3) y AS-0c |

### Hallazgos de IAM (IAM-Z, 14-oct-2026)

Ronda 21. Los 🟢 se cerraron en las sesiones IAM-0a..4c y se verificaron en el archivo.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| email-ilike-sin-escapar | alta | **A** | lib/portal.ts · app/auth/callback · lib/public-booking-internal.ts · lib/onboarding*.ts | 🟢 | **IAM-0a** — `{equals, mode:"insensitive"}` = `ILIKE`: `jpere_@hotmail.com` veía/vinculaba fichas de `jperez@…` y precargaba PHI ajena en el turnero. `lib/email-match.ts` (escape + `sameEmail`) + guard |
| bucle-redireccion-sin-practitioner | alta | **A** | lib/session.ts · app/(app)/layout.tsx | 🟢 | **IAM-1 + IAM-3a** — membresía sin `Practitioner` → `no_membership` → `/onboarding` → `/dashboard` → … (kine de A que acepta B, removido que acepta otra). Acceso con `resolveAccessState` (saltea consultorios rotos, `/sin-acceso` con motivo). El callejón «escribinos a soporte» de `PractitionerElsewhereError` ya no existe |
| portal-vinculo-nunca-ocurria | media | B | app/auth/callback/route.ts · lib/portal-link-internal.ts | 🟢 | **IAM-3c** — el callback vinculaba solo con `?tenant=` y nadie lo armaba: `Patient.userId` nunca se escribía y «staff ≠ paciente» en signup/invitaciones no tenía con qué comparar. Vínculo por `next` en callback y `/auth/confirm` (§5.8) |
| invitacion-link-localhost | alta | A | lib/invitations.ts | 🟢 | **IAM-2a** — `inviteUserByEmail` (flujo implícito + Site URL localhost) → link propio `/invite/<token>` por Resend (§19.1 #3) |
| invitacion-signup-colgado | alta | A | lib/auth.ts · app/invite/[token]/* | 🟢 | **IAM-2b/2c** — `signUp` sobre el usuario que ya creó `inviteUserByEmail` no mandaba nada; activación en `/invite/<token>` (§19.1 #4) |
| reenvio-portal-vinculado-falla | baja | B | lib/patients.ts (`sendPatientPortalInvite`) | 🟢 | **IAM-3c** — reenviar a un paciente vinculado daba siempre «already registered» |
| sin-suspension-de-membresia | media | C0 | lib/invitations.ts · lib/access-logic.ts | 🟢 | **IAM-4c** — no había forma de cortar el acceso sin «Quitar» (que exige reasignar todo). `suspendMember`/`reactivateMember` con `Membership.disabledAt` |
| createbooking-acepta-secretaria | media | B | lib/bookings-core.ts:731 · lib/availability-loader.ts:270 | 🟢 | **IAM-4b** — con el id de la Secretaria, `createBooking`, el batch y el loader con `practitionerIds` explícitos la aceptaban. Ahora `bookablePractitionerWhere`; reprogramar un turno viejo de ella se rechaza, cancelarlo sigue andando |
| reset-admin-no-existe | baja | C0 | lib/invitations.ts:869 | 🟢 | **IAM-4c** — «Mandar link para nueva contraseña» sin exponer el link (§5.47) |
| insurers-catalog-ilike-nombre | baja | C | lib/insurers-internal.ts:31 · lib/catalog.ts:106,173 | 🟢 | **EV1-E1/E2** — `escapeLike`: «O_DE» u «OS%» linkeaban la cobertura a «OSDE» |
| cuentas-auth-huerfanas-sin-reparacion | media | BO | lib/platform-health-{logic,read}.ts · lib/platform-users.ts | 🟢 | **BO2-C/BO3-D** (Ronda 22) — `/plataforma/salud`: detectores (huérfanos de Auth, consultorios sin OWNER, miembros clínicos sin `Practitioner`, altas trabadas, invitaciones vencidas, email de perfil ≠ Auth) y reparaciones (`repairDeleteAuthOrphan`, `repairCreatePractitioner`, `repairSyncProfileEmail`; sin OWNER → transferir desde el equipo) |
| guard-auth-admin-y-getuser | baja | BO | scripts/guard-* | 🔴 | **BO** (invariantes §19.5) — `auth.admin.` solo en el puerto y `auth.getUser()` solo en `getVerifiedSessionUser` se cumplen hoy (grep), pero sin guard estático |
| email-log-sin-webhook-entrega | baja | BO | lib/email/log.ts | 🔴 | **IAM-5 (opcional) / BO** — `EmailLog` registra «Resend lo aceptó», no entregado/rebote/queja |
| formfield-sin-autocomplete-new-password | baja | VX | components/ui/form-field.tsx | 🟢 | **VX2-a/b1** — `PasswordInput` con `autoComplete="new-password"` en reset (`components/screens/reset-screen.tsx:118,121`) y activación (`app/invite/[token]/activate-form.tsx:95,98`); `current-password` en login |
| invitedat-membresia-preexistente | baja | C0 | lib/invite-activation-internal.ts (`joinTenantInTx`) | 🔴 | **C0** — al aceptar una invitación nueva sobre una membresía existente no se actualiza `invitedAt` |
| comentarios-viejos-iam | baja | poda | lib/supabase/admin.ts:12 | 🔴 | **Poda** — el comentario todavía dice que el admin client se usa para `auth.admin.inviteUserByEmail` (`lib/practitioner-scope.ts:30-31` ya se corrigió) |

### Hallazgos del bloque BO (BO-Z, 14-oct-2026)

Ronda 22. Los 🟢 se verificaron en el archivo al cierre.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| superadmin-necesita-consultorio-casa | alta | BO | lib/platform-actor.ts:197 · app/(platform)/layout.tsx:35 | 🟢 | **BO1-A/BO3-A** — `requirePlatformAdmin` no pasa por `buildActor`; grupo `(platform)` con `notFound()` para no admins (§19.1) |
| sin-health-endpoint | media | BO | app/api/health/route.ts | 🟢 | **BO1-D** — `{ ok, db, maintenance, time }`, `SELECT 1` con timeout 2 s (`lib/db-ping.ts`), 60/min/IP, sin detalles. Falta el monitor externo (Martin, §19.9) |
| readonly-error-redactado-agenda-pacientes | media | A | lib/bookings.ts · lib/patients.ts · lib/read-only-result.ts:17 | 🟢 | **BO3-F** — en prod Next redacta los errores de server actions: el `ReadOnlyModeError` se veía como error genérico. `readOnlyFailure(e)` lo devuelve como resultado en los write-paths de agenda y pacientes |
| medianoche-24-horas | baja | C | lib/format.ts:41,56 | 🟢 | **BO3-F** — `hour12:false` imprimía «24:30»; ahora `hourCycle:"h23"` (00:30) |
| readonly-residual-actions | media | **A** (operación) | actions de diagnóstico, evaluaciones, ejercicios, plantillas de plan, plans-adopt y Configuración | 🟢 | **EV1-E1/E2** — `withReadOnlyResult`/`readOnlyFailure` en todas; los `catch` genéricos dejan pasar primero el copy de solo lectura (`readonly-residual.test.ts`, `readonly-config.test.ts`). Única excepción a propósito: `ensureTag` (lib/exercises.ts), que devuelve `{slug,label}` y su contrato es tirar (C-EV4) |
| cron-vs-salud-criterios-duplicados | baja | C | lib/cron-jobs-internal.ts:263 (`healthCountsCore`) · lib/platform-health-read.ts | 🟡 | **C** — el resumen diario y `/plataforma/salud` arman sus conteos por separado (comparten solo `authOrphansFrom`, `emailMismatchesFrom`, `stalledOnboardingCutoff`). Mover los criterios a `lib/platform-health-logic.ts` y usarlos en los dos |
| format-compact-12h | baja | VX | lib/format.ts:48 (preset `compact`) | 🟢 | **EV1-E2** — `hourCycle: "h23"` (00:30), test en `format.test.ts` |
| danger-hex-sin-token | baja | VX | components/plataforma/** (`#9F1F1F`, `#9A5B00`) | 🟢 | **Ola F + F2** — tokens `--danger-*`/`--warn-*`/`--success-*` en `app/globals.css` (C-F1); el codemod F2 pasó los 10 literales exactos a token (237 reemplazos, ratchet en 0). Lo no exacto (`#9A5B00`, `#4F8A10`…) → `vx-colores-no-exactos` (PF1) |
| export-error-como-archivo | baja | C | components/configuracion/panels/export-panel.tsx:70 · app/suspendido/page.tsx:66 | 🟡 | **C** — el export es un `<a download>` (streaming sin `fetch`): un 403/429 de la ruta baja como archivo de texto con el mensaje en vez de mostrarse en pantalla |
| invitacion-plataforma-sin-idempotency | baja | C | components/plataforma/team/invite-drawer.tsx | 🟡 | **C** — el schema strict de la invitación no acepta `idempotencyKey`: un doble click re-invita (el reinvite por email es idempotente; sale un mail más) |

### Hallazgos de EV1 (14-oct-2026)

Ronda 23. Los 🟢 se verificaron en el archivo al cierre.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| dashboard-grafico-general-vacio | media | B | lib/dashboard.ts (`getSessionsChart`) | 🟢 | **EV1-A** — al cargar contaba turnos y al cambiar de rango contaba `Session`: en General (sin sesiones) el gráfico se vaciaba. Ahora cuenta turnos en los dos caminos |
| dashboard-grafico-rango-alcance-practitioner | baja | A | lib/dashboard.ts (`getSessionsChart`) | 🟢 | **EV1-A** — el cambio de rango contaba turnos de todo el consultorio para un PRACTITIONER (solo números, sin PHI); ahora el mismo alcance que la carga inicial |
| dashboard-kpis-de-planes-en-general | baja | B | lib/preferences-constants.ts · components/screens/dashboard-screen.tsx · components/global/profile-menu.tsx | 🟢 | **EV1-A** + integrador — KPIs por módulos (`kpiOptionsFor`/`effectivePinnedKpis`), «Pacientes atendidos» por turnos en General; el picker de Ajustes usa la misma regla. Plural «1 turno»/«1 sesión» |
| ilike-sin-escapar-busquedas | media | A | lib/patients.ts · lib/diagnosis.ts · lib/exercises.ts · lib/catalog*.ts · lib/insurers-internal.ts · lib/exercises-admin.ts · lib/platform-*-read.ts · lib/search.ts · lib/patient-search.ts | 🟢 | **EV1-B/D/E1/E2** + integrador — Prisma no escapa `%`/`_` en `contains`/`equals` con `mode: "insensitive"`: «%» traía todo. `escapeLike` en todas; tests con «%» y «_» |
| pacientes-lista-plan-en-general | baja | B | components/patients/* · lib/patients.ts | 🟢 | **EV1-B** — sin columna/filtros de plan ni «Último diagnóstico» en General (se superponía con S32 de ES4: resuelto acá) |
| vertical-por-proxy-de-modulos | baja | B | components/layout/tenant-modules-context.tsx | 🟢 | **Integrador** — `useTenantModules().vertical` real (layout → AppShell); los paneles dejaron de deducirla de `has("sesiones")` |
| require-superadmin-alias | baja | poda | lib/session.ts | 🟢 | **EV1-E2** — alias `requireSuperAdmin` borrado (sin callers desde BO2-F) |
| guard-planes-sala-sin-test | baja | B | app/(app)/planes/layout.tsx · app/(app)/sala/layout.tsx | 🟢 | **EV1-E2** — `module-segment-guard.test.ts` cubre `/planes` (General → `/dashboard`) y `/sala` (CORE: nadie rebota) |
| sessions-mode-unidad-por-regex | baja | C | components/agenda/booking-modal/sessions-mode.tsx (`asTurnos`) · lib/availability/recurrence.ts (`summarizeRange`) · lib/sessions-mode-state.ts | 🔴 | **C** — en General el resumen «N sesiones · …» se reescribe a «turnos» con regex en el cliente. Limpio sería una `unit` en `summarizeRange`/`localSummary`/`shortfallNote`, pero el resumen lo arma también el server (`availability-actions.ts`, `previewRecurrence`): hay que pasar la unidad por la action. No se hizo en la integración |
| onboarding-escribinos-sin-canal | baja | VX | components/onboarding/steps-basic.tsx:169 | 🟢 | **VX2-e** — `SupportContact` real (`components/onboarding/steps-basic.tsx:184`) |
| login-hero-kine | baja | VX | components/screens/login-screen.tsx (titular «la recuperación de tus pacientes, sesión a sesión», «planes de ejercicios») | 🟢 | **VX2-a** — login C con `AuthShell variant="product"`: titular neutral «Ingresá a tu consultorio» y mock de agenda sin copy de kinesiología |

### Hallazgos del relevamiento §20 (15-oct-2026)

Ronda 24. Evidencia y diseño en §20.2 del plan vigente; la ola de destino se copia en el brief de cada sesión.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| DIR-0 email-como-nombre-publico | alta | **A** | lib/public-booking.ts:208,810 · lib/portal.ts:139 (+ barrido) | 🟢 | **DIR-0** (bloque 0) — `publicPractitionerName` (`lib/display-name.ts`) en turnero, estado de reserva y portal; guard `tests/unit/no-email-as-name.test.ts`. Fila podada en VX-Z (el fix ya estaba) |
| H-PL1 titular-no-clinico-ve-hc | alta | **A** | lib/visibility.ts:160,231-232,284,289 | 🟢 | **PL-1b + integrador PL-1** — `patientAccessFor`/`bulkPatientAccess`/`visibilityForActor` resuelven por miembro (no clínico ⇒ `admin` antes del rol); `capabilitiesForMember` le saca `clinical.read`/`plans.manage`; §5.6 enmendado. El integrador pasó los 18 `capabilitiesFor(rol)` sobre un actor (bookings, bookings-core/export, planes ×6, plantillas, realtime ×3, dashboard, time-blocks, layout de `(app)`, `pacientes/[id]`) a `memberCapabilitiesForActor`/`capabilitiesForMembership` + `MEMBER_ACCESS_SELECT`; el responsable de un plan se valida con `isClinicalMember`. Quedan 2 por rol abstracto (soporte = Secretaria en `lib/authz.ts`; rol destino en `team-internal`), congelados en `tests/unit/pl-ownership-guard.test.ts`. Tests `visibility-member.test.ts`, `pl-member-access.test.ts` |
| PL-admin-nunca-atiende | media | **B** | lib/team-internal.ts (`invitationClinical`, `changeMemberRoleInTx`, `setMemberClinicalInTx`) · lib/roles.ts | 🟢 local (M8b) | **Integrador PL-1** (decisión de Martin 15-oct noche, plan §20.17) — ninguna escritura deja un ADMIN clínico: la invitación de ADMIN entra sin `Practitioner` (`clinical=false`, «Configuración» tildada), pasar a ADMIN tiene los bloqueos de un rol no clínico, «¿Atiende?» es solo del Titular, y al transferir la titularidad el Titular anterior queda Profesional con «Configuración» (si atendía) o ADMIN. Sin migración `Invitation.clinical`. 🟡 hasta **M8b** (inicio de PL-2): las filas ADMIN existentes (backfill M8 `clinical=true`) se siguen leyendo como clínicas para no quitarles la agenda antes de normalizarlas (ADMIN con agenda en uso → PRACTITIONER + `grantSettings`; el resto `clinical=false`). **M8b escrita** (`20261015200000_pl_admin_consultorio`, 15-oct, aplicada solo en local; `tests/integration/pl-m8b.test.ts`). Queda 🟡 hasta M8b en prod + el recorte en lib/roles.ts `isClinicalMember` (ADMIN → `false` siempre), que va con o después del deploy que sigue a M8b en prod · **Integrador PL-2:** 🟢 en local con M8b aplicada; prod: M8b → deploy → recorte de `isClinicalMember` (ADMIN → `false`) en PL-Z · **PL-Z (sin commitear):** recorte hecho (`lib/roles.ts` `isClinicalMember` y `clinicalMembershipWhere` de `lib/practitioner-scope.ts`: ADMIN nunca atiende); M8b corre en el build antes del deploy, así que no hay ventana con ADMIN sin normalizar |
| PL-consultorio-5-cualquier-tipo | media | **B** | lib/saas-plans-logic.ts (`PLAN_DEFAULTS`) · fila `SaasPlanConfig` CONSULTORIO | ✅ local (prod con M8b) | **Integrador PL-1** (§20.17) — `PLAN_DEFAULTS.CONSULTORIO` = 5 usuarios sin tope por tipo. La fila sembrada por M8 todavía dice 4 + 1 (manda sobre el default): la corrige **M8b**. **M8b** (`20261015200000_pl_admin_consultorio`, 15-oct) pone la fila en 5 / NULL / NULL; los 3 `[M8b]` de `tests/integration/seats.test.ts` quedaron dados vuelta. Falta solo aplicarla en prod (RUNBOOK «M8b en prod») |
| VX0-b plataforma-email-como-nombre | media | **A** (decisión 19) | components/plataforma/tenants/tenant-detail.tsx · tenant-list.tsx · platform-shell.tsx · app/(platform)/layout.tsx | 🟢 | **Integrador PL-1** — «Titular» muestra el nombre (`ownerNames`, `displayUserName`) y el email va en «Email del titular»; la barra de Plataforma muestra el nombre del superadmin (email en el tooltip «Email: …»). El guard `tests/unit/no-email-as-name.test.ts` suma el chequeo de rótulos de persona con email y de la barra |
| PL-1-pendientes-chicos | baja | PL-Z | lib/platform-actor.ts (`requirePlatformAdmin`) · lib/tenant-entitlements-internal.ts (allowlist `platform`) | 🟡 | (1) 🟢 **PL-2a + integrador PL-2**: `requirePlatformAdmin` corta con `UnauthenticatedError("two_factor")` y el layout de `(platform)` y `app/plataforma-mfa/guard.ts` mandan a `/verificar-acceso?next=` (sin bucle, `verify-access-logic.test.ts`). (2) 🔴 `seatLimitOverride` sigue en la allowlist `platform` del escritor aunque ninguna UI lo escribe → con el DROP de la columna |
| H-PL2 facebook-sin-email | alta | **A** (si se prende Facebook) | app/auth/callback/route.ts · lib/identity/oauth-profile.ts | 🟢 | **PL-2e** — sin email del proveedor → `/login?error=oauth_no_email`, nunca un perfil con `""`; nombre y avatar por `oauth-profile.ts` (avatar solo de `OAUTH_AVATAR_HOSTS`, = `remotePatterns`/`img-src` de `next.config.mjs`). Tests `tests/integration/auth-callback.test.ts`, `tests/unit/oauth-profile.test.ts`. Resto: `lib/session-user.ts` lee `avatar_url` sin filtro de hosts → VX usa el avatar de `UserProfile` |
| H-PL3 body-size-server-actions | baja | C1 | next.config.mjs · lib/files.ts:149 | 🟡 | **PL-2b** 🟢 `serverActions.bodySizeLimit: "4.5mb"` (tope de Vercel; comprobantes ≤ 4 MB). 🔴 el copy de 25 MB de la UI de archivos → C |
| H-PL4 tres-crons | baja | simplificación | vercel.json · app/api/cron/daily/route.ts | 🟢 | **PL-2b** — un solo cron (`/api/cron/daily`, 11:00 UTC, etapas idempotentes: precios → cargos → vencidos → mails → invitaciones, recordatorios de prueba, digest). Las rutas viejas quedan como disparo manual con `CRON_SECRET` |
| H-TURN turnero-por-profesional | media | B | prisma/schema.prisma (`Practitioner.publicBookingEnabled`) · lib/public-booking*.ts · lib/practitioner-public.ts | 🟢 | **M8 + PL-2f** — el turnero solo ofrece profesionales con `publicBookingEnabled` (backfill `true` en M8); `setPractitionerPublicBooking` (en `SUPPORT_WRITABLE_*`). **PL-3b**: switch por profesional en Configuración → Profesionales y en Plataforma (el propio profesional sin «Configuración» → PL-Z) |
| PL-2a 2fa-por-usuario | media | PL | lib/two-factor*.ts · lib/mfa-port.ts · app/verificar-acceso · app/cuenta/seguridad · lib/platform-users.ts | 🟢 | **PL-2a** — TOTP (puerto MFA de BO4) + código por email (HMAC, 10 min, 5 intentos) + 10 códigos de recuperación; corte en la foto de acceso → `/verificar-acceso` (app y Plataforma); step-up `kine_stepup` 10 min; reset por superadmin (auditado + mail); el sign-out borra las cookies. Se quitó el corte «soporte sin MFA en prod» de `lib/platform-support.ts` (decisión de Martin) |
| PL-2b cobros-manuales | alta | PL (plata) | lib/saas-billing*.ts · lib/saas-receipts-internal.ts · lib/platform-billing.ts · app/api/cron/daily | 🟢 | **PL-2b** — sin Mercado Pago (decisión de Martin 16-oct): cargos por período (UNIQUE tenant+período), vencidos → `PAST_DUE` + 10 días de gracia, comprobantes en bucket privado `billing-receipts` (magic bytes, ≤ 4 MB, URL firmada 60 s), imputación/aprobación/rechazo desde Plataforma. `SAAS_BILLING_MODE=off` por defecto; `mp` era `manual` hasta T6 (desde ahí prende MP, ADR-027). Webhook de MP y `lib/mercadopago.ts` intactos en PL (§5.4; T6 sumó la rama SaaS). **PL-3a**: Configuración → Facturación (`?tab=facturacion`, comprobantes con compresión de fotos) |
| PL-2d mensajes-y-leads | media | PL | lib/support-threads*.ts · lib/platform-inbox.ts · lib/leads.ts | 🟢 | **PL-2d** — Configuración → «Soporte» (Mensajes + Accesos de soporte) y /plataforma → Mensajes; `submitLead` público con honeypot y límites (5/h IP, 3/día email, 200/día global), sin respuesta automática. Los mails al consultorio y a Plataforma no llevan el texto del mensaje. El formulario de la landing lo armó **VX2-c2** (`components/landing/contact-form.tsx`, sin JS, honeypot + `startedAt`) |
| PL-2f salas-y-sala-de-espera-por-plan | media | PL | lib/availability-loader.ts · lib/bookings*.ts · lib/rooms.ts · lib/availability-actions.ts (`classifyBookingInstant`) | 🟢 | **PL-2f + integrador** — sin `salas` las salas «duermen» (el motor ignora `roomId`, datos intactos); sin `salaEspera` no hay Recepción ni «Llamar»; «Llegó»/«En atención» quedan en el núcleo. El aviso del modal tampoco mira salas dormidas (integrador). Tests escritos después del código (no tests-first) |
| PL-2-emails-un-layout | baja | poda | lib/email/templates.ts (`compose` exportado) · templates-account/-billing/-support.ts | 🟢 | **Integrador PL-2** — las tres plantillas nuevas usan `compose` (antes cada sesión copió un layout); `compose` acepta `ctas: []` (el mail del código no lleva links) y `bodyBlocksHtml`. Todas registradas en `scripts/diagnose-email.ts` (menos `billing_auto_debit_changed`: es de MP) |
| PL-3 transferir-titularidad-sin-step-up | alta | PL | lib/invitations.ts (`transferOwnershipImpl`) · components/configuracion/panels/users-panel.tsx | 🟢 | **PL-3b** — transferir la titularidad pide `requireStepUp` en el server (y `useStepUpAction` en la UI), como permisos y «Atiendo pacientes»; sin 2FA, el modal pide activarla. En Plataforma, «¿Atiende?» y permisos pasan a `team.grants` (riesgo alto, re-verificación) — **integrador PL-3** |
| PL-3 configuracion-500-con-configuracion-delegada | alta | PL | lib/invitations.ts (`requireTeamManager`) · app/(app)/configuracion/page.tsx · lib/tenant-plan-usage.ts | 🟢 | **PL-3b + integrador PL-3** — `requireTeamManager` exigía rol OWNER/ADMIN y la página leía el equipo por `tenant.admin`: un delegado con «Configuración» rompía /configuracion. Ahora los dos usan `tenant.admin` (y la lectura va con `unlessForbidden`); «Plan y uso» acepta `account.billing` o `tenant.admin` (`tests/integration/tenant-plan-usage.test.ts`) |
| PL-3 switch-turnero-sin-ui-propia | baja | PL-Z | components/configuracion/panels/practitioners/public-booking-switch.tsx · lib/practitioner-public.ts · components/global/profile-menu.tsx | 🟢 PL-Z (sin commitear) | **PL-Z** — el switch de su propio turnero va en el menú de perfil para el profesional sin «Configuración»; `setPractitionerPublicBooking` devuelve `{ ok: false, error }` en vez de tirar `ForbiddenError` (a3#15) |
| PL-3 assign-patient-sin-zod | media | PL-Z | lib/patients.ts (`assignPatientToPractitioner`) | 🟢 PL-Z (sin commitear) | **PL-Z** — zod estricto sobre la entrada y todo en una sola tx |
| H-SLOW lentitud-general | alta | **A** (operación) | vercel.json:3 · lib/session-user.ts · lib/rls.ts:43 · .docs/PERF.md | 🟡 | **PF-0a..d + PF2** — sesión local, esqueletos, sin doble render y una tx por loader (dashboard 2, perfil 3, agenda 3, configuración 3). Queda `layout-app-tx-en-serie` (PF-Z); `pf2-perfil-metadata-bloquea-esqueleto` cerrado con título genérico. Falta confirmar Supabase en `sa-east-1` (Martin) |
| H-EV2 pestana-evolucion-es-eva | baja | B | components/patients/profile/tabs-bar.tsx · components/seguimiento/seguimiento-model.ts | 🟢 | **EV2** — la pestaña de la curva pasa a «EVA» (id `evol`, EV2-D10/D20) y la nueva «Evoluciones» (`evoluciones`) es la HC; en Seguimiento la meta de sesión se llama «Registrar sesión» y «Cargar evolución» abre la evolución de HC del turno (EV2-D19) |
| H-LAND landing-claims-inexistentes | media | VX | components/screens/landing-screen.tsx | 🟢 | **VX2-c1/c2 + VX-Z** — landing B nueva (`app/page.tsx`, `components/landing/**`), `landing-screen.tsx` borrado; solo claims con evidencia (brief §3) y guard `tests/unit/public-claims.test.ts` (incluye «no cobrar turnos con Mercado Pago», VX-Z) |
| H-LOGIN login-layout-roto | media | VX | components/screens/login-screen.tsx · app/globals.css:384-390 · auth-shell.tsx | 🟢 | **Ola F (F-b1/F-b2) + VX2-a/b1** — `AuthShell` v2 (`product`/`split`/`centered`, contenedor máximo, apila < 1024), sin «Matrícula» ni «recordarme», foco global `--focus-ring`; los 13 consumidores migrados y el shim borrado |
| H-BUNDLE framer-en-root | media | VX / PF | app/layout.tsx:26-33 · components/providers/ui-providers.tsx | 🟢 | **Ola F (F-a/F-d/F-e)** — root sin `UIProviders` ni `<link>` (fuentes por `next/font`); presupuesto bloqueante por grupo (`scripts/bundle-groups.mjs`): públicas ≤ 120, turnero ≤ 135, portal ≤ 125; onboarding ≤ 160, Plataforma ≤ 180 y workspace ≤ 180 bloqueantes desde PF1-Z |
| H-DOC docs-cliente-vivo-y-reset | baja | docs | AGENTS.md:8 · .docs/PLANES.md · .docs/MIGRACIONES-RUNBOOK.md | 🟢 | **Paso 0** (15-oct) — prod con datos demo; ES4 sin E2E, sin legacy, sin reset; orden incremental y M8-M11 reservadas |


### Hallazgos de PL-Z (15-oct-2026)

Cierre del bloque PL: 4 sub-revisores (a1 plata · a2 2FA/OAuth · a3 plan, cupos y roles · a4 leads, soporte y
auditoría) + el revisor del diff (b). Commiteado en 74642cf; sin migraciones nuevas (M8 y M8b ya estaban).
«a1#3» = hallazgo 3 del sub-revisor a1; «b-M1» = M1 del revisor.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| a1#1 pago-a-cuenta-no-se-aplica | alta | PL (plata) | lib/saas-billing-internal.ts (`applyCreditInTx`, `createPeriodChargeInTx`) | 🟢 PL-Z | Un pago a cuenta (`chargeId` null) nunca se imputaba a un cargo nuevo: el consultorio quedaba `PAST_DUE` con saldo a favor. `applyCreditInTx` imputa los pagos APPROVED sin cargo, del más viejo, partiendo el pago (pago hermano a cuenta por el resto); corre después de crear el cargo del período y al registrar/aprobar un pago que queda a cuenta con cargos abiertos. Test `it.fails` dado vuelta |
| a1#2 excedente-se-pierde | media | PL (plata) | lib/saas-billing-internal.ts · lib/saas-receipts-internal.ts | 🟢 PL-Z | Si el monto superaba lo que faltaba del cargo, el resto se perdía. Ahora se imputa lo que falta y el excedente queda como pago hermano APPROVED a cuenta, en la misma tx |
| a1#3 bajar-de-plan-entre-cargos | media | PL (plata) | lib/saas-plan-change-internal.ts | 🟡 decidido (16-oct), ⏳ sin implementar | Subir/bajar de plan entre dos cargos hace que el período se cobre al precio del plan vigente al generar el cargo. **Decisión de Martin (ADR-016):** bajada desde el próximo período; subida cobra el proporcional del resto del período; fecha de cobro fija. Se implementa antes de prender el cobro (`SAAS_BILLING_MODE=off` hoy) |
| a1#4 precio-viejo-pisa-nuevo | baja | PL (plata) | lib/platform-billing.ts (`schedulePlanPriceInTx`) · `applyPriceChangeInTx` | 🟢 PL-Z | Un cambio de precio inmediato deja aplicados los pendientes del mismo plan con `effectiveFrom <= now`; el cron saltea un cambio si ya hay otro aplicado creado después con `effectiveFrom` igual o posterior |
| a1#5 aviso-de-precio-superado | baja | PL (plata) | lib/platform-billing.ts | 🟢 PL-Z | «Superado» solo si hay otro cambio del mismo plan con la misma `effectiveFrom` y creado después |
| a1#6 montos-sobre-int | baja | PL (plata) | lib/platform-billing.ts (`MAX_PRICE_CENTS`) · lib/saas-receipts-internal.ts (`parsePaymentForm`) | 🟢 PL-Z | Tope `2_147_483_647` centavos (Int de Postgres) en precios y pagos |
| a1#7 pending-review-count | baja | PL | lib/platform-billing.ts | 🟢 PL-Z | `pendingReviewCount` con `count` real (antes contaba la página) |
| a1#8 body-size-global | baja | docs | next.config.mjs · .docs/ARCHITECTURE.md (ADR-016) | 🟢 PL-Z | `bodySizeLimit: "4.5mb"` vale para todas las server actions, no solo comprobantes: queda dicho en ADR-016 |
| a2#1 aal2-sin-totp-saltea-email | alta | **A** (seguridad) | lib/two-factor-logic.ts | 🟢 PL-Z | Una sesión `aal2` contaba como 2FA cumplida aunque el usuario no tuviera TOTP en KineSoft: enrolando un TOTP propio contra la API de GoTrue se salteaba el código por email. Ahora `aal2` solo vale con `m.totp` + test |
| a2#2 export-sin-2fa | alta | **A** (seguridad) | app/api/consultorio/export/route.ts | 🟢 PL-Z | El export completo no miraba la 2FA: con `twoFactor.state === "required"` responde 401 + test |
| a2#3 enrolar-totp-sin-step-up | media | PL (seguridad) | lib/two-factor.ts (start/confirm) · /plataforma-mfa/configurar | 🟢 PL-Z | Con un método de 2FA ya activo, enrolar otro TOTP pide step-up (antes lo enrolaba cualquiera con la sesión y además emitía `kine_stepup`) |
| a2#4 plataforma-high-sin-step-up | alta (config) | **A** (seguridad) | lib/platform-actor.ts (`requirePlatformAdmin`) · components/plataforma/reauth-modal.tsx | 🟢 PL-Z | Con `PLATFORM_MFA_ENFORCEMENT` distinto de `enforce`, las acciones de riesgo alto de Plataforma corrían sin re-verificar. Ahora piden el código de la 2FA por usuario (`requireStepUp`); la UI maneja el pedido de código. El superadmin tiene que tener la 2FA activa (EXTERNAL-CONFIG §0.5) |
| a2#5 recovery-codes-sin-lock | baja | PL | lib/two-factor*.ts (`replaceRecoveryCodesInTx`, `ensureRecoveryCodes`) | 🟢 PL-Z | `lockUser(tx, userId)` antes de regenerar: dos pedidos a la vez dejaban dos juegos |
| a2#6 onboarding-sin-2fa | baja | PL | lib/onboarding.ts · app/invite/[token]/accept-action.ts | 🟢 PL-Z | Con la 2FA requerida y sin verificar, el onboarding y aceptar una invitación cortan |
| a2#7 subir-a-admin-sin-step-up | baja | PL | lib/invitations.ts (`changeMemberRoleImpl`) · components/configuracion/panels/users-panel.tsx | 🟡 **a verificar** (step-up 🟢) | Pasar a ADMIN pide `requireStepUp` (lib/invitations.ts:390) y la fila de Usuarios lo corre con `runStepUp` (abre el modal y reintenta; antes el digest llegaba crudo como error). Queda **a verificar** si GoTrue tiene anti-replay del código TOTP (si no, un código visto se reusa dentro de su ventana de 30 s) |
| a2#8 / a4#3 reset-2fa-entre-superadmins | baja | PL (seguridad) | lib/platform-users.ts | 🟢 PL-Z | Un superadmin no puede resetear la 2FA de otro superadmin |
| a3#1 cupos-a-medida-sobreviven | media | PL | lib/saas-plan-change-internal.ts · lib/saas-plans-logic.ts (`effectiveLimits`) | 🟢 PL-Z | Los overrides de cupo solo valen en Libre (M8 había copiado `seatLimitOverride` y dejaba legados trabados). Desde el consultorio, con overrides → «Tu consultorio tiene cupos a medida: escribinos para cambiar el plan.» |
| a3#2 billing-solo-deshabilita | baja | PL | lib/saas-billing.ts (`applyPlanChange`) | 🟢 PL-Z | Con solo `account.billing`, elegir a quién deshabilitar/reactivar exige además `tenant.admin` |
| a3#4 poda-4-mas-1 | baja | docs | lib/plan-catalog.ts · lib/tenant-plan-usage-logic.ts · lib/saas-plan-change-internal.ts · components/plataforma/tenants/labels.ts | 🟢 PL-Z | Comentarios que todavía decían «4 profesionales + 1 no clínico»: Consultorio es 5 de cualquier tipo (§20.17). Brief PL-D3 podado |
| a3#5 escalada-a-hc | media | **A** (seguridad) | lib/team-internal.ts (`createInvitationInTx`, `changeMemberRoleInTx`, `reactivateMemberInTx`) | 🟢 PL-Z | Quien gestiona el equipo sin atender ni ser Titular podía invitar, cambiar de rol o reactivar a alguien con rol clínico (y así abrirse la HC). Asignar un rol que atiende exige Titular o miembro clínico: «Solo el titular o un profesional del consultorio pueden sumar a alguien que atiende.» |
| a3#7 export-titular-sin-agenda | media | PL | app/api/consultorio/export/route.ts | 🟢 (excepción §5.50) | El Titular que no atiende baja la HC en el export completo: excepción de **portabilidad** (Ley 25.326) documentada en §5.50; el export pide la 2FA (a2#2). Martin puede revertirla |
| a3#9 capacidad-por-rol | baja | PL | lib/programs.ts · lib/plans-lifecycle-state.ts · app/(app)/pacientes/[id]/page.tsx | 🟢 PL-Z | Quedaban chequeos por rol: pasan a `memberCapabilitiesForActor(actor).has("tenant.admin")`. `canRestoreProgram(caps)` ya no acepta un `Role`: sus tres callers (`plans-lifecycle-internal`, `plans-edit-internal`, `plan-editor-types`) pasan las capabilities del miembro |
| a3#10 / b-M1 admin-clinico-en-lectura | media | PL | lib/roles.ts (`isClinicalMember`) · lib/practitioner-scope.ts (`clinicalMembershipWhere`) | 🟢 PL-Z | ADMIN → `false` siempre (ver `PL-admin-nunca-atiende`) + tests |
| a3#12 m8b-admin-pierde-permisos | media | PL (migración) | prisma/migrations/20261015200000_pl_admin_consultorio | 🟢 decidido 19-oct (§23.1 #2) | Los ADMIN con agenda que M8b pasa a PRACTITIONER + `grantSettings` pierden cobros (`billing.manage`), operar turnos de otros, bloqueos y ver todos los pacientes. Aviso y opciones en el precheck (b) de RUNBOOK «M8b en prod» · M12 backfillea «Planes y pagos» a los ADMIN; el precheck (b) de M8b sigue antes de migrar |
| a3#13 runbook-frase-compat | baja | docs | .docs/MIGRACIONES-RUNBOOK.md | 🟢 PL-Z | Frase de compatibilidad hacia atrás de M8b corregida |
| a3#15 switch-turnero-forbidden | baja | PL | lib/practitioner-public.ts | 🟢 PL-Z | Ver `PL-3 switch-turnero-sin-ui-propia` |
| a4#1 lead-global-por-una-ip | media | PL | lib/leads.ts | 🟢 PL-Z | El contador `lead:global` se consumía aunque cortara el de la IP: una IP sola bloqueaba los leads del día. `lead:global` salió del limitador; el tope global es el conteo de leads guardados en la base (200 en 24 h) |
| a4#2 lead-sin-startedAt | baja | VX | lib/support-threads-types.ts | 🟢 VX2-c2 | El form de la landing manda `startedAt`; sin él (o basura) = bot. VX-Z B7: un `startedAt` más de 24 h en el futuro también es bot (`lib/support-threads-types.ts:44`, `tests/unit/lead-bot-verdict.test.ts`) |
| b-A1 titular-sin-turnero | alta | PL | lib/tenant-bootstrap.ts:214 (alta del `Practitioner` del Titular) · components/configuracion/panels/general-panel.tsx | 🟢 PL-Z | El `Practitioner` del Titular nacía con `publicBookingEnabled: false`: al prender el turnero no aparecía nadie. Nace en `true` (el consultorio igual nace con el turnero apagado) + aviso en General |
| b-A2 sin-datos-para-transferir | alta | PL (plata) | lib/env.ts (`saasBillingTransferInfo`) · lib/saas-billing.ts (`canSubmitReceipt`) | 🟢 PL-Z | Con cobro manual el consultorio no tenía a dónde transferir. Los datos salen de `SAAS_BILLING_TRANSFER_INFO`; sin ella no se ofrece «Informar pago» ni Plataforma puede pasar a `manual` (EXTERNAL-CONFIG §0.6) |
| b-M2 descripcion-rol-facturacion | baja | PL | lib/roles.ts | 🟢 PL-Z | La pestaña sigue llamándose «Facturación» (PL-D21); se corrige la descripción del rol |
| b-M10 audit-billing-viejo | baja | docs | .docs/AUDIT.md | 🟢 PL-Z | `no-saas-billing-charge-clinic`, F-B12 y `plan-fields-inert…` decían «Ola 2.4 / MP»: actualizados a PL-2b manual con MP diferido |
| b-M11 roadmap-viejo | baja | docs | .docs/ROADMAP.md | 🟢 PL-Z | M11 / Ola 2.4: pagos manuales (ADR-016) y cupos «Consultorio 5 y Clínica 10 de cualquier tipo»; Ola 2.4 superada por PL |
| b-M12 qa-viejo | baja | docs | .docs/QA.md | 🟢 PL-Z | «Informar pago», «Pasar a Consultorio» y la ruta del turnero (`/c/<slug>/booking`) corregidos + checklist PL-Z |
| b-B8 labels-4-mas-1 | baja | docs | components/plataforma/tenants/labels.ts | 🟢 PL-Z | = a3#4 en la UI de Plataforma |
| b-B9 vencidos-tono-apagado | baja | UI | components/plataforma/billing/billing-logic.ts (`accountStateOf`) | 🟢 PL-Z | «N cargos vencidos» salía con el tono más apagado, por debajo de «Con deuda». Ahora `urgent: true` y `accounts-list.tsx` lo pinta como aviso (ámbar, negrita, `role="status"`; sin token `--warn-*`, va el literal); «Con deuda» baja a `soft` |
| b-M3 usuarios-copy-lugar | baja | UI | components/configuracion/panels/users-panel.tsx:55-63 | 🟢 PL-Z | Sin «lugar de profesional / no clínico»: el plan muestra un solo cupo. «Atiende pacientes: tiene agenda propia y ocupa un lugar del plan.» y el copy de «Atiendo / No atiendo» |
| b-M4 usuarios-targets | baja | UI (a11y) | components/configuracion/panels/users-panel.tsx (menú «⋯», `GrantCheckbox`) | 🟢 PL-Z | «⋯» de 28×28 → 44×44; permisos delegados con `minHeight: 44` |
| b-M5 2fa-te-mandamos | baja | UI | components/account/two-factor-challenge.tsx:143-146 | 🟢 PL-Z | Antes de mandar el código decía «Te mandamos»: ahora «Te vamos a mandar un código… a <email>» y «Te mandamos» solo después del envío |
| b-M6 2fa-links-sin-foco | baja | UI (a11y) | components/account/two-factor-challenge.tsx:113-125 | 🟢 PL-Z | Los links de cambio de camino usaban `all: unset` (sin outline de foco, < 44 px). Ahora foco visible y `minHeight: 44` |
| b-M7 seguridad-copy | baja | UI | app/cuenta/seguridad/page.tsx · components/account/security-settings.tsx · components/account/step-up-modal.tsx | 🟢 PL-Z | La 2FA «es opcional, salvo para cambiar el plan, los permisos del equipo o la titularidad del consultorio»; al desactivar el único método se avisa que esas acciones quedan trabadas |
| b-M8 activarla-vuelve | baja | UI | components/account/step-up-modal.tsx · app/cuenta/seguridad/page.tsx | 🟢 PL-Z | «Activarla» lleva a `/cuenta/seguridad?next=<pantalla>` y «Volver» regresa ahí (`safeNext`, nunca afuera) |
| b-M9 mail-fin-de-prueba | baja | email | lib/email/templates.ts:555-563 | 🟢 PL-Z | El mail de fin de prueba manda a elegir el plan en Configuración → Plan y uso (sin precios ni planes inventados) |
| b-B1 toast-invitaciones-anuladas | baja | UI | components/configuracion/panels/plan-change-drawer.tsx:536 | 🟢 PL-Z | El toast del cambio de plan nombra las invitaciones anuladas aunque nadie pierda ni recupere acceso |
| b-B2 salas-planes | baja | UI | components/configuracion/panels/plan-change-drawer.tsx:413 | 🟢 PL-Z | «si volvés a un plan con salas (Clínica o Libre)» |
| b-B3 plan-uso-sin-detalle | baja | UI | components/configuracion/panels/plan-usage-panel.tsx:169 | 🟢 PL-Z | Si falla la lectura de cupos: plan y estado igual, sin desglose y «No pudimos cargar el detalle de usuarios. Recargá la página.» |
| b-B4 aviso-primer-cargo | baja | UI | components/configuracion/panels/billing-panel.tsx:125 | 🟢 PL-Z | No promete un aviso «antes» del primer cargo: «te avisamos por mail cuando se genere el primer cargo.» |
| b-B5 mp-en-pagos | baja | docs | components/configuracion/panels/billing-panel.tsx | 🟢 superado por PL-F B1 | La rama «· Mercado Pago» se quitó; se muestra el medio de pago (M8c) |
| b-B6 salas-upsell | baja | UI | components/configuracion/panels/rooms-section.tsx:67 · components/configuracion/panels/practitioners/schedule-editor.tsx:71 · lib/tenant-modules.ts:166 | 🟢 PL-Z | «Las salas vienen con los planes Clínica y Libre. El plan se cambia en Configuración → Plan y uso.» (antes solo «en el plan Clínica», sin salida) |
| b-B7 reseteo | baja | UI | components/account/security-settings.tsx:44 | 🟢 PL-Z | «El equipo de KineSoft restableció tu verificación» (no «reseteó») |
| b-B11 candado-seguridad | baja | UI | components/global/profile-menu.tsx («Seguridad de la cuenta») | 🟢 VX-Z | `IconShield` (`components/ui/icons.tsx:244`) en «Seguridad de la cuenta» (`components/global/profile-menu.tsx:184`) |
| b-FX2 reset-2fa-otro-admin-ui | baja | UI | components/plataforma/users/user-actions.tsx | 🟢 PL-Z | = a2#8 en la UI: con destino superadmin, «Resetear verificación» queda deshabilitado con el porqué (el server ya lo rechazaba) |
| b-FX4 turnero-propio-en-menu | media | PL | lib/dashboard.ts (`ownPublicBooking`) · components/screens/dashboard-screen.tsx · components/global/profile-menu.tsx · lib/practitioner-public.ts | 🟢 PL-Z | El Profesional (sin Configuración) prende/apaga su propio «Aparece en el turnero online» desde el menú de perfil del dashboard. El dato se lee fuera del `unstable_cache` de los counts y el toggle revalida `/dashboard`. Desde PL-F también está en el menú de cuenta de la barra superior (el layout lee `ownPublicBooking`) |
| PF/MB switch-config-chico | baja | PF/MB (a11y) | components/configuracion/controls.tsx (`Switch`) | 🟢 PF1.0-b | `components/ui/switch.tsx`: dibujo 52×30, área de toque 44×44 por pseudo-elemento; Configuración lo re-exporta |
| b-B10 nombres-de-modulo-distintos | baja | UI | components/plataforma/billing/plan-change-drawer.tsx | 🟢 PL-Z | El drawer de Plataforma decía «Facturación», «Sesiones», «Evoluciones»…; ahora usa `moduleLabels` (`MODULE_UI_LABEL`), lo mismo que ve el consultorio |
| b-leads-jerga | baja | UI | components/plataforma/inbox/** | 🟢 PL-Z | «Leads» → «Consultas de la web» en la bandeja (el slug `?origen=leads` queda) |
| b-B12 external-config-checkout | baja | docs | .docs/EXTERNAL-CONFIG.md | 🟢 PL-Z | «Bloquea:» de MP corregido a «checkout de turnos» (MP ya no cobra el plan) |

### Hallazgos y filas de PL-F (15/16-oct-2026)

PL-F = recorte de UI sin funcionalidad (regla de Martin del 16-oct: «todo lo que quede sin funcionalidad, se quita»;
barrido de 14 ítems) + medio de pago del pago SaaS (**M8c** `saas_payment_method`, migración nueva, ver RUNBOOK) +
Soporte para todos. Commiteado (`cb99c06` M8c, `7e97ba5` UI). H/M/B = ítems del barrido.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| M8c saas-payment-method | media | PL (plata, migración) | prisma/migrations/…_saas_payment_method · lib/saas-billing-types.ts · receipt-upload-drawer.tsx · record-payment-drawer.tsx · billing-panel.tsx · ledger-view.tsx | 🟢 PL-F (M8c `cb99c06`, UI `7e97ba5`) | Medio de pago en columna (ADR-016), obligatorio en «Informar pago» y «Registrar pago»; pagos viejos «Sin informar»; cargo sugerido = último impago. 🟡 hasta prod (M8c + deploy) |
| H1 reportes-placeholder | alta (visibilidad) | PL-F | lib/nav.ts · app/(app)/reportes/page.tsx · components/plataforma/tenants/labels.ts | 🟢 PL-F | Fuera del nav/⌘K; `/reportes` redirige a `/dashboard`; Plataforma no muestra el chip |
| H2 cobrar-proximamente | alta (visibilidad) | PL-F | components/agenda/reception/reception-row.tsx | 🟢 PL-F | Botón «Cobrar» deshabilitado quitado (conectarlo es C0/RX) |
| H3 topbar-de-mentira | alta (visibilidad) | PL-F | components/layout/topbar.tsx · topbar-account-menu.tsx · app-shell.tsx · app/(app)/layout.tsx | 🟢 PL-F | Búsqueda abre ⌘K, campana real, avatar del usuario de la sesión con menú (Apariencia, Ayuda y soporte, turnero propio, Seguridad, Cambiar de consultorio, Cerrar sesión). En el dashboard con barra superior, botón «Ajustes» |
| H4 tweaks-vista-agenda | alta (visibilidad) | PL-F | components/layout/tweaks-panel.tsx · tweaks-context.tsx | 🟢 PL-F | «Timeline / Semana / Lista» quitado (nadie lo leía) |
| H5 tweaks-card-paciente | alta (visibilidad) | PL-F | components/layout/tweaks-panel.tsx · tweaks-context.tsx | 🟢 PL-F | «Card de paciente» quitado |
| M1 paleta-no-persiste | media | PL-F | components/layout/tweaks-context.tsx · app/(app)/layout.tsx · components/global/profile-menu.tsx | 🟢 PL-F | La paleta se guarda en el server y la siembra el layout; el dashboard ya no la pisa; Ajustes la guarda una sola vez y con los mismos rótulos que Apariencia |
| M2 tweaks-en-ingles | media | PL-F | components/layout/tweaks-panel.tsx | 🟢 PL-F | «Apariencia», arranca minimizada sin engranaje flotante; rótulos en castellano |
| M3 telemedicina-despues | media | PL-F | components/agenda/booking-modal/telemedicine-section.tsx | 🟢 PL-F | Copy: «Si ya tenés el link, pegalo acá (es opcional).» |
| M4 cancelas-gratis-6hs | media | PL-F (VX2) | components/booking/public-booking-wizard.tsx | 🟢 PL-F | Quitado (dos lugares); VX2 no lo reintroduce |
| M5 te-mandamos-un-email | media | PL-F | components/booking/booking-result.tsx | 🟢 PL-F | Copy sin email prometido (el mail de confirmación es C1) |
| B1 mp-en-pagos | baja | PL-F | components/configuracion/panels/billing-panel.tsx | 🟢 PL-F | Rama «· Mercado Pago» quitada; en su lugar, el medio de pago |
| B2 origen-mp-en-ledger | baja | PL-F | components/plataforma/billing/billing-logic.ts · ledger-view.tsx · lib/email/types.ts | 🟢 PL-F | La columna muestra el medio de pago; `billing_auto_debit_changed` salió del union (sin plantilla ni emisor) |
| B3 aviso-llega-mas-adelante | baja | PL-F | components/agenda/day-lock/day-lock-dialog.tsx | 🟢 PL-F | «El paciente no recibe aviso: avisale vos.» |
| B4 nueva-plantilla-muerta | baja | PL-F | components/planes/templates/template-list.tsx | 🟢 PL-F | Sin botón deshabilitado: queda solo el aviso del plan |
| plf-soporte-para-todos | media | PL | components/global/profile-menu.tsx · configuracion-client.tsx · support-access-panel.tsx · lib/support-threads*.ts | 🟢 PL-F | Decisión de Martin (16-oct): Mensajes y Accesos de soporte para cualquier miembro (desde el menú de perfil / del topbar); los accesos son solo lectura. Riesgo aceptado: cualquier miembro ve el email del superadmin y el motivo del acceso (sin datos de pacientes) |
| plf-terminar-acceso-soporte | media | PL (soporte) | components/configuracion/panels/support-access-panel.tsx | 🟢 T3c-1s `0914a9b` + T3d-1g `2fbb471` | Desde el consultorio no se puede terminar un acceso de soporte abierto (termina cuando soporte sale o cierra sesión; la RLS de M7 es FOR SELECT). Recomendado: action con `tenant.admin` que llame a `closeOpenSessionsInTx` · `endSupportAccessForTenant` con `tenant.sensitive` por el canal service (ARCHITECTURE ADR-024) |
| plf-toggle-billing-sin-cap | alta | **C0** → T3 (permisos, plata) | lib/bookings.ts:1869 (`toggleBilling`) | 🟢 T3c-1c `f8b739f` (C-AS2) | Era: `toggleBilling` solo miraba `hasFullAccess` (cualquier profesional con acceso full marcaba cobros). Ahora: copago con `canCollectCopago` (`billing.collect` / `collectOwn`), obra social con `billing.manage`, sin `hasFullAccess`. Ver «Ronda T3» |

### Hallazgos y filas de RX (15/16-oct-2026)

RX = `/sala` con tres caras elegibles en Apariencia → Recepción (Tablero, Lista y panel, Flujo; ADR-019) y los hallazgos
de VX0-b que tocaban Recepción. RX-Z = revisor del diff con capturas a 1366/1024/764/390 × 680 de alto; sus 14 hallazgos
los cerraron los fixers FX-A (Lista), FX-B (Flujo) y FX-C (shell) y el integrador. Sin migración.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| G1 recepcion-demora-dia-pasado | alta | RX | components/agenda/reception/reception-view.tsx · reception-row.tsx · lib/reception-view-state.ts | 🟢 RX-1f | Fuera de hoy no hay demora: estado neutro y contadores sin `warn` (test de `reception-view-state`); link «Abrir escritorio de Recepción» → `/sala` |
| R1 sala-fecha-De-capitalizado | media | RX | components/sala/sala-day-label.ts | 🟢 RX-1a + RX-Z | `salaDayLabel` capitaliza solo la primera letra; desde RX-Z es un solo módulo que usan el Tablero y el escritorio (el header del escritorio tenía su copia) |
| R2 sala-vacio-pobre | media | RX | components/sala/sala-client.tsx · sala-header.tsx | 🟢 RX-1a | Vacío con acciones; el contador «Llamados» se resalta solo con valor > 0 (`data-active`) |
| S2 engranaje-tapa-contenido | alta | PL-F | components/layout/tweaks-panel.tsx | 🟢 PL-F | Apariencia arranca minimizada y sin engranaje flotante; en `/sala` se abre con «Vista» del header del escritorio |
| rxz-lista-paciente-desaparece | alta | RX-Z | components/sala/desk/desk-list.tsx | 🟢 FX-A | `box-sizing` en celdas y columnas compactas (profesional a la sublínea): el nombre del paciente ya no se pierde a 1024 |
| rxz-lista-390-tag-tapado | alta | RX-Z | components/sala/desk/desk-list.tsx | 🟢 FX-A | A 390 el estado va en su fila y las acciones abajo |
| rxz-llamado-0-espera | alta | RX-Z | lib/reception-desk-state.ts (`minutesSince`) · desk-list.tsx · desk-flow.tsx | 🟢 FX-A + integrador | La espera del llamado se mide desde `arrivedAt`; `minutesSince` es uno solo para Lista y Flujo (con test); «esperó 0'» → «—» |
| rxz-flujo-strip-recortada | alta | RX-Z | components/sala/desk/desk-flow.tsx | 🟢 FX-B | La tira de profesionales no se encoge |
| rxz-panel-680 / chips / stack sala | media | RX-Z | components/sala/desk/desk-list.tsx | 🟢 FX-A | Panel en tres filas proporcionales a 680 de alto, total de «Por cobrar» en el header, chips que envuelven, acciones de la sala en su fila |
| rxz-busqueda-todo-lima / compacto-764 / memo-filas | media | RX-Z | components/sala/desk/desk-flow.tsx | 🟢 FX-B | Sin `data-hit`; avatar chico oculto y timeline de 200 px en contenedores ≤ 860; filas memoizadas por firma |
| rxz-atajos-con-apariencia / contexto-por-tick / menu-44 | media | RX-Z | components/sala/desk/reception-desk.tsx · desk-actions.tsx · desk-css.ts | 🟢 FX-C | Los atajos solo con foco en el body o en el escritorio; contexto estable separado del vivo; ítems del menú de 44 px en puntero grueso o < 720 px |
| rxz-now-line-contraste | media | RX-Z | app/globals.css (`--now-line`) · components/agenda/grid/now-line.tsx · desk-list/desk-flow | 🟢 FX-C | Token único `--now-line: #c2410c` (5,2:1 con blanco; el anterior #E4572E daba 3,6:1); ningún otro archivo usa el hex como color |
| rxz-blancos-literales | baja | RX-Z | components/sala/desk/desk-css.ts · reception-view.tsx | 🟢 FX-C | Los fondos `#fff` de `desk-css.ts` y del link de `reception-view` → `var(--card-bg)`; el verde `rgba(27,112,75,…)` → token. Quedan grises `rgba(15,30,51,…)` de bordes, como en el resto de la app |
| rx-por-cobrar-nombres-1024 | baja | **PF/MB** | components/sala/desk/desk-list.tsx | 🟢 PF1.1 | Nombres largos de «Por cobrar» en 2 líneas / apellido + inicial con `title` (PF1.1-sala). Verificación visual: revisor B de PF1-Z |
| rx-sidebar-sin-movil-390 | media | **MB** | components/layout (sidebar) | 🟢 MB-0c/0d | Bajo 768 el sidebar se esconde y quedan la barra inferior fija (C-MB1) y «Menú» → Drawer (`mobile-nav-drawer.tsx`); ver «DIR y MB (16-oct)» |
| rx-toggle-billing-sin-cap | alta | **C0** | lib/bookings.ts (`toggleBilling`) | 🟢 T3c-1c `f8b739f` | RX esconde «Cobrar» y «Por cobrar» a quien no tiene `billing.manage`; el server todavía no lo exige |

### Hallazgos de EV2 (EV2-Z, 15/16-oct-2026)

EV2 = evoluciones de HC por consulta (M9 `clinical_notes`, ADR-020). EV2-Z = 2 revisores de solo lectura sobre el diff
real — (a) seguridad/RLS/PHI: 0 altos ni medios; (b) UX/copy — + 3 fixers + integrador. «a2» = hallazgo 2 de (a);
«b-M4» = M4 de (b).

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| a1 secretaria-infiere-evolucion | baja | EV2 (PHI) | lib/bookings-core.ts (`clinical-note-patient`) · lib/bookings.ts | 🟢 EV2-Z | Al cambiar el paciente de un turno con evolución, quien no es clínico recibe el error genérico de re-vínculo (`CLINICAL_RELINK_ERROR`), no «tiene una evolución» (`BOOKING_CLINICAL_NOTE_PATIENT_ERROR` solo con `clinical`) |
| a2 replay-23505-sin-share | baja | EV2 (PHI) | lib/clinical-notes.ts (crear y enmendar, recuperación del 23505) | 🟢 EV2-Z | **Fuga real confirmada:** el replay del doble envío devolvía la nota aunque al actor le hubieran sacado el share entre los dos envíos. Re-gate `if (!gate.canRead)` en la tx nueva; 2 tests de integración `[EV2-Z a2]` |
| a3 carrera-borrar-turno | baja | EV2 | lib/bookings.ts (`deleteBookingImpl`) · lib/clinical-notes.ts (`createImpl`) | 🟢 EV2-Z | Turno borrado entre el chequeo y el INSERT de la nota → `bookingNotFound` (23503/P2003); nota creada entre el chequeo y el DELETE del turno → «tiene una evolución» (P2003 de esa FK), no un 500. Test `[EV2-Z a3]` con `pg_blocking_pids` |
| a4 exists-sin-tenant | baja | EV2 | lib/sessions.ts · lib/sessions-internal.ts (EXISTS de «Sin evolución») | 🟢 EV2-Z | `b."tenantId"` y `cn."tenantId"` = `tp."tenantId"` en la misma sentencia (prod es BYPASSRLS) |
| a5 guard-superficies-corto | baja | EV2 | tests/unit/clinical-notes-guard.test.ts | 🟢 EV2-Z | El guard «sin HC» cubre también Plataforma, turnero público, realtime, notificaciones, email, CSV, exports internos, `lib/sala-*` y `components/sala/**` |
| b-A1 editor-sin-paciente | media | EV2 | components/clinical-notes/note-editor-drawer.tsx | 🟢 EV2-Z | El editor abierto desde la agenda dice «Paciente: Apellido, Nombre» |
| b-A2 registrar-sesion-bloqueado | media | EV2 | components/seguimiento/session-detail.tsx · lib/sessions-internal.ts | 🟢 EV2-Z (decisión para Martin) | EV2-D18 solo decide el bucket y el tag «Sin evolución»: una evolución de HC **no** bloquea «Registrar sesión» (el EXISTS sale del lock de `recordSessionEvolutionInTx`, queda en el de reabrir) |
| b-M1..M10 copy-y-layout | media | EV2 | components/clinical-notes/** · components/seguimiento/** · components/patients/profile/views/evoluciones-view.tsx · components/planes/plan-history.tsx | 🟢 EV2-Z | Hint de «Sin evolución»; header que envuelve; deep link con nota existente = scroll + resaltado `[data-note-id]` sin abrir el editor; la enmienda copia el borrador; fecha redondeada a 5 min y el picker muestra el minuto fuera de grilla; contador accesible (aria-live solo cerca del límite), fieldset de fecha, tipo con 44 px y roving tabindex; Alta/Anulada con borde; `session.evolution` → «Sesión registrada» |
| b-bajos impresion-y-copy | baja | EV2 | app/(app)/pacientes/[id]/imprimir/** · lib/bookings-constants.ts · booking-drawer/** | 🟢 EV2-Z | Impresión (shell con `display:none`, anulada sin tachar con quién y motivo, «Turno: …», aviso de corte a 2000, pie con paciente y DNI, sin botón si no hay notas, «Cerrar» = `window.close`); «Eliminar turno» deshabilitado con hint si hay evolución; error de red ≠ sin acceso; búsqueda 16 px en mobile; copy de acciones y `SESSION_KEPT_DONE_NOTICE` |
| ev2z-future-sin-turno | baja | EV2 | lib/clinical-notes-types.ts (`futureNoBooking`) · lib/clinical-notes.ts · components/clinical-notes/clinical-notes-ui.ts | 🟢 integrador EV2-Z | «Todavía no llegó la hora del turno…» salía también en notas sin turno: sin turno el copy es «La fecha de la evolución no puede ser más de 12 h en el futuro.» (cliente y server, crear y editar; tests unit + integración) |
| a6 kine-atiende-paciente-ajeno | media | **C0** | lib/clinical-notes-internal.ts (gate) · components/agenda/reception/** (toast) | 🟢 BC2 (ADR-046): el turno da datos `full` y el profesional carga su propia ficha; (b) en T3c-1s `0914a9b` | Un profesional que atiende un turno de un paciente asignado a otro kine, sin share, recibe `forbidden` al cargar la evolución (falla cerrado, correcto) pero el toast «Cargar evolución» se le ofrece igual. Opciones: share automático al atender (C0), o esconder el toast si no hay `canCreate`. *Recomendado:* C0 con el modelo de visibilidad por registro (EV2-D7) · el toast pide `patientAccess === "full"` (`components/agenda/reception/attended-note-toast.ts:15`); el share automático (a) sigue en C0 |
| ev2-seguimiento-detalle-1024 | baja | **PF/MB** | components/seguimiento/session-detail.tsx | 🟢 PF1.2 + MB-1d | Grilla del detalle responsive a 1024 con sidebar abierto (PF1.2-planes-bib); la fila de ejercicio a 390 va en 2 líneas por clase (`.exRow`, MB-1d) |
| ev2-drawer-modal-sin-portal | baja | **PF** | components/ui/Drawer · components/ui/Modal | 🔴 abierto | Sin portal: el «Historial» abierto desde el drawer del turno queda dentro del panel. Evaluar portal en las primitivas (toca todo) |
| ev2-perf-update-booking | baja | **PF** | tests/perf | 🟢 | **PF-M (16-oct)** — `loaders.perf.test.ts`: `updateBooking.patientChange` (sin evolución, re-vincula) y `updateBooking.patientChange.withNote` (con evolución, se rechaza sin escribir), regla estricta de `compare.ts` con referencia en `tests/perf/pf.json` (además del techo de S26s en `plans.perf`). [PERF.md §PF-M](PERF.md) |
| ev2-kindtag-borde-inline | baja | **VX (Ola F)** | components/clinical-notes/kind-tag.tsx | 🟢 VX F-b2 | `<Tag variant="outline">` para Alta/Anulada (`components/clinical-notes/kind-tag.tsx:15`). Queda `note-card.tsx:117` → `vx-note-card-tag` (PF1) |

### Hallazgos de VX (VX-Z, 15/16-oct-2026)

VX = cara pública y cimientos visuales (Ola F, F2, VX2.1, VX2.2; ADR-021). VX-Z = 2 revisores de solo lectura sobre el
diff real — (a) a11y/responsive/copy-claims; (b) seguridad y contratos: 0 altos de seguridad — + 3 fixers + integrador.
«a-…» = hallazgo de (a), «B1..B8» = de (b), «F2-…» = remanente del codemod, «h-…» = handoffs que siguen abiertos.

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| a-landing-mp-turnero | alta | VX (copy) | components/landing/features.tsx · components/landing/faq.tsx | 🟢 VX-Z | La landing decía «pagan el turno con Mercado Pago al reservar»; el cobro entra a la cuenta MP **de la plataforma**, no del consultorio (ver `turnero-mp-cuenta-plataforma`). Copy sin MP + caso en `public-claims.test.ts` |
| turnero-mp-cuenta-plataforma | alta | **T5** (TP-2, M18) | lib/mercadopago.ts · lib/public-booking.ts · lib/public-booking-charge-internal.ts · lib/mp-connect/* | 🟢 T5 (`a0c3104` TP-2c + `d6463f4` TP-2b, 22-oct) | El turnero cobra con la cuenta MP **del profesional imputado** (o la del consultorio con `useClinicAccount`) por OAuth; nunca con `MP_ACCESS_TOKEN` (test «Plataforma: `MP_ACCESS_TOKEN` + `TURNERO_CHECKOUT=platform` → 0 llamadas al SDK»). ADR-026, §5.62-68 |
| a-pricing-precio-null | media | VX | components/landing/pricing.tsx | 🟢 VX-Z | Con `priceCents` null el precio grande decía «Consultá»: ahora «Pedinos el precio» como link a `#contacto`, sin estilo de monto. **Martin:** cargar los precios en Plataforma → Precios (recomendado antes de mostrar la landing) |
| a-turnero-iniciar-sesion | media | VX | components/booking/public-booking-wizard.tsx · public-booking.module.css | 🟢 VX-Z | «Iniciar sesión» siempre a `/portal`; `.pillButton` 44 px; Google oculto si está apagado (D-VX16, `visibleOAuthProviders`) |
| a-forms-sin-js | media | VX | signup/forgot/reset · app/(portal)/portal/portal-email-form.tsx | 🟢 VX-Z | `useFormState` con server action directa (`components/auth/auth-form-actions.ts`, `app/(portal)/portal/portal-link-action.ts`): funcionan antes de hidratar. Test `auth-form-actions.test.ts` |
| a-foco-cambio-de-estado | media | VX | signup «Revisá tu email» · portal · pasos del turnero | 🟢 VX-Z | Foco al heading nuevo (`tabIndex=-1`) en el éxito del signup y del portal y al cambiar de paso en el turnero |
| a-bajos-a11y-copy | baja | VX | login · password-input · portal · onboarding · landing · globals.css | 🟢 VX-Z | Login: link «¿Olvidaste…?» después del input en el DOM y `aria-describedby` al aviso; `PasswordInput` con `aria-label` fijo + `aria-pressed`; portal «Mi cuenta» solo con sesión y copy de la ficha; onboarding sin blur y «(completo)» para lector; turnero con la marca del consultorio adelante; chips de la landing que no parecen tabs; signup a 1366×768 más compacto; placeholder `--navy-400` (AA, `input-placeholder-contrast.test.ts`); footer «Escribinos» a `#contacto` |
| B1 pagina-corre-tras-el-muro | baja | VX | app/(app)/{biblioteca,diagnostico,planes,seguimiento,terapia-manual,sala}/**/page.tsx | 🟢 VX-Z | Layout y página corren en paralelo: sin módulo la página consultaba y logueaba `ForbiddenError`. Corte al inicio de cada `page.tsx`; guard `module-wall-page-cut.test.ts` |
| B2 plan-rank-duplicado | baja | VX | lib/module-wall.ts · lib/tenant-modules.ts | 🟢 VX-Z | `PLAN_ORDER`/`planRank` exportados de `tenant-modules.ts`; fuera la copia `PLAN_RANK` |
| B3 rodeo-prueba-consultorio | baja | PL — **decide Martin** | lib/onboarding.ts · setMemberClinical | 🟡 aceptado (default) | Quien contesta «No atiendo» arranca en prueba Consultorio (decisión 24) y después puede marcarse como que atiende y conservarla. Aceptado: es una prueba, se ve en Plataforma. Alternativa: re-evaluar el plan al marcarse clínico |
| B4 trial-del-alta | baja | PL | lib/onboarding.ts:218-231 · steps-basic.tsx:60-63 | 🟢 VX-Z | El alta lee `trialDays` del catálogo como el signup (fila `isPublic`, fallback default); copy «Si no atendés, arrancás con la prueba del plan Consultorio…»; test de integración del onboarding |
| B5 oauth-cache-negativo | baja | VX | lib/oauth-start.ts:61 | 🟢 VX-Z | `isProviderEnabled` cachea 15 s el fallo (catch o `!res.ok`) y devuelve `null` (= mostrar): un Supabase lento no frena cada render del login |
| B6 portal-google-apagado | baja | VX | app/(portal)/portal/page.tsx | 🟢 VX-Z | Google solo si `visibleOAuthProviders()` lo incluye; postea a `/api/auth/oauth/google`. El alias `/api/auth/google` queda sin llamadores (solo por páginas cacheadas) |
| B7 startedat-isr | baja | VX | lib/support-threads-types.ts:44 · app/page.tsx | 🟡 limitación aceptada | `startedAt` > 24 h en el futuro = bot. Límite: la landing es ISR (1 h) y sin JS el hidden queda con el `Date.now()` del render (con JS el form lo reemplaza al montar), así que para un bot sin JS el filtro de «muy rápido» mide desde el render cacheado y casi nunca dispara. Se acepta: siguen honeypot y rate limits (IP, email, global) |
| B8 csp-facebook-enforce | baja | C (config) | next.config.mjs (CSP report-only) | 🔴 abierto — Martin | Antes de pasar la CSP pública a enforce, sumar `web.facebook.com` a `form-action` (el OAuth de Facebook redirige por ahí) |
| vx-404-dinamico | baja | VX — **decide Martin** | app/not-found.tsx | 🟡 aceptado (default) | El 404 lee la sesión para elegir el CTA: deja de ser estático (una verificación JWT local por request). Recomendado aceptar |
| vx-incidente-git-rm-cached | — | proceso | components/screens/landing-screen.tsx | 🟢 asentado | VX2-c1 corrió `git rm --cached` (prohibido: git es de Martin). Efecto = el del `git add -A` del commit; no se perdió nada. Reforzado en las reglas de los agentes |
| vx-bundle-workspace | media | **PF1** | /configuracion · /sala · /pacientes/[id] · /agenda | 🟢 PF1-Z | **PF1-Z (16-oct)** — `/configuracion` 260,6 → 140,7 · `/sala` 230,7 → 157,2 · `/pacientes/[id]` 227,3 → 171,7 · `/agenda` 226,7 → 175,7 kB gz; workspace bloqueante ≤ 180 (`scripts/bundle-groups.mjs`) |
| F2-colores-no-exactos | baja | **PF1** | app/** · components/** | 🟡 PF1-Z | **PF1-Z (16-oct)** — `#9A5B00` 14 → 0 y `#4F8A10` 8 → 0 (ratchet en 0). Quedan 7 no exactos en `components/ui` (`node scripts/codemod-status-colors.mjs --dry`): `rgba(159,31,31,0.3)` ×2 (void-note-dialog, confirm-dialog), `rgba(225,75,75,0.5)` (money-input) y en `toast.tsx` las barras/fondos del ícono (`#E14B4B`, `rgba(54,179,126,0.16)`, `rgba(228,70,70,0.16)`, `rgba(255,176,32,0.18)`) → PF-Z |
| vx-formfield-densidad | baja | **PF1** | components/ui/form-field.tsx (49 llamadores) | 🟢 cerrado (MB2-BOOK + MB2-E2E) | D-VX13: `.k-input` pasó a 44 px / 16 px y textarea `min-height: 120`. MB2-BOOK: el token queda igual (`app/globals.css:932`, fijado por `[MB2-BOOK16]`); «Nuevo turno» gana ~140 px por layout en el escritorio chico (`@media (min-width: 1024px) and (max-height: 820px)` de `booking-modal.module.css`: Profesional y Servicio lado a lado, grilla de horarios topada en 156 px, pie en una fila). Medido a 1366×695 en `[MB2-E2E-D6]` (`tests/e2e/mb2-desk.spec.ts:211`): horarios a y=402 y «Crear turno» a 620-659, sin scroll del panel |
| vx-note-card-tag | baja | **PF1** | components/clinical-notes/note-card.tsx:117 | 🟢 PF1.1 | `<Tag tone="soft" variant="outline">` en `note-card.tsx:127` |
| vx-guard-module-segment | baja | C | lib/authz.ts:230 | 🟢 PF1.0-a | `guardModuleSegment` se retiró (D-PF-K); queda solo el comentario en `lib/authz.ts:230` y en `tests/integration/module-guards.test.ts:139` |
| vx-visual-pendiente | baja | **PF1** | components/landing/pricing.tsx · components/auth/product-panel.tsx | 🔴 abierto | Tarjetas de precios desbalanceadas (Individual con más bullets); mock del login con filas bajas y texto recortado. (La parte MB, el muro a 390 con el sidebar de escritorio, quedó cerrada: bajo 768 el sidebar no se monta visible y manda la barra inferior.) |

### PF1-Z (16-oct-2026): cierre de PF1

PF1 = bundle y pulido (PF1.0 shell y primitivas, PF1.1 áreas con framer, PF1.2 resto; PF1-Z integrador). Bundle antes y
después en [PERF.md §Bundle](PERF.md).

- **Cerrado por las sesiones** (según sus reportes; la verificación visual a 390/1024/1366 es del revisor B):
  VX0-b **G6** (orden del modal, «Detalles» colapsable, sin blur del drawer), **G7** (footer sticky, una primaria),
  **G8** (Recepción mobile en 2 líneas), **C1** (card sin `<button>` anidado), **C2** (filtros en `Drawer` < 1024),
  **C8** (Vencidas agrupadas), **C9** (CTA «Configurar servicios»), **D9** (`plan-card` con la misma estructura),
  **VX3-f** («sesión → turno» según el módulo, `lib/copy/booking-unit.ts`), C3-C7 de Configuración y P2-P5 de
  Plataforma.
- **PF1-Z aplicó:** `LazyMotion strict` (`components/providers/ui-providers.tsx`) y ratchet `motion.` = 0, framer 26 →
  21 importadores; ratchets de UI y de `router.refresh()` regrabados hacia abajo con el árbol entero (`outlineNone`
  29 → 8, `#9A5B00` 14 → 0, `#4F8A10` 8 → 0, `linkWrappingButton` 4 → 3, refresh sin marcar 88 → 3); zod fuera del
  cliente en los módulos compartidos (D-PF5); `hideHistory` y `.k-skel-aside` borrados; `router.refresh()` de
  `assign-plan-modal.tsx` sacado (las actions revalidan `/pacientes/[id]`); `PageHeader` en `/diagnostico`.
- **Abierto:**

| Hallazgo | Sev | Bloque | Ubicación | Estado | Nota |
|---|---|---|---|---|---|
| pf1-outline-none-8 | baja | PF-Z | app/** · components/** | 🔴 abierto | Meta del brief ≤ 5; quedan 8 `outline: none` (ratchet en 8). Revisar si cada uno pinta otro foco |
| pf1-refresh-sin-marca-3 | baja | PF-Z | components/onboarding/step-nav.tsx:30 · step-team.tsx:183 · components/portal/check-in-form.tsx:57 | 🔴 abierto | Sin `// refresh-ok:` (ratchet en 3, meta ≤ 30 cumplida): marcar o sacar según C-PF4 |
| pf1-shell-137 | baja | PF-Z | app/(app)/layout.tsx · tailwind-merge | 🟢 MB-Z | `lib/cn.ts` sin `twMerge`: piso del shell `/reportes` 137,7 → **134,9 kB** (meta ~130-135). La dependencia queda en `package.json` sin usos (sacarla pide `npm install`) |
| pf1-publicas-suben | baja | PF-Z | superficies públicas | 🟡 | +1-5 kB en PF1 (`/forgot` 110,8 → 116,3), dentro de 120 y del 10 %: medir con `--explain` qué entró |
| pf1-zod-planes-seguimiento | baja | C | lib/plans-deeplink.ts (`planDeepLinkHref` → `encodePlanPrefill`) | 🔴 abierto | Zod (12,9 kB) sigue en `/planes*` y `/seguimiento/[sessionId]` (170-172 kB, entran). Separar el validador del prefill como `realtime-message-guard` (TS puro, test de equivalencia) |
| pf1-seguimiento-ejercicio-390 | baja | MB | components/seguimiento/session-detail.tsx | 🟢 MB-1d | Fila de ejercicio en 2 líneas a 390 (`.exRow`) |

### PF2 y PF-Z (16-oct-2026): cierre del bloque PF

PF2 = una tx por loader + actor memoizado (PF2-a dashboard, b perfil, c agenda, d configuración, e actor); fixers F1/F2
del revisor B de PF1-Z; PF-Z integrador. Números en [PERF.md §PF2](PERF.md).

- **Cerrado:** `dashboard-counts-tx-paralelas`, `agenda-loads-full-patient-directory` / `agenda-listpatients-in-1000`,
  `perf-agenda-payload-1mb` (filas de arriba); **`runwithrls-interactive-tx-per-read` en las lecturas de página**
  (dashboard 2, perfil 3, agenda 3, configuración 3; write-paths de turnos → C, D-PF4);
  **`react-cache-no-deduplica-en-server-actions`** (PF2-e: memo por `requestAsyncStorage` + token + `kine_tenant`,
  `lib/session.ts`; N `getActor()` en una action = 1 resolución, `actor-memo` y `pf2-tx-budget` en los dos roles);
  «Pacientes recientes» con el mismo paciente repetido (PF2-a, uno por paciente, `lib/dashboard.ts:343`);
  `previewRecurrence` mensual 106 → 18 sentencias en 1 tx (PF2-c).
- **PF-Z aplicó:** escenarios `agenda.page` y `paciente` de `loaders.perf` sobre los loaders reales; regla estricta
  `agendaPayloadBytes ≤ 400 000` en `compare.ts`; orden de salas único (`ROOM_ORDER` de `lib/rooms-read.ts` también en
  `lib/agenda-page-loader.ts`); ratchet `linkWrappingButton` 3 → 0; `AsyncLocalStorage` global en
  `tests/helpers/integration-setup.ts` (12 fallas de `actor-memo`/`pf2-tx-budget` solo en `test:integration:owner`, por
  orden de archivos en el fork único); conteo de sentencias de `availability-loader.test.ts` («no suma statements»)
  delimitado con marcadores (los eventos `query` de Prisma llegan asincrónicos: 11 vs 10 intermitente; preexistente, ni
  el loader ni el test cambiaron desde PL-Z).
- **Abierto:**

| Hallazgo | Sev | Bloque | Ubicación | Estado | Nota |
|---|---|---|---|---|---|
| pf2-perfil-metadata-bloquea-esqueleto | media | PF / C | app/(app)/pacientes/[id]/page.tsx (`metadata`) | 🟢 cerrado (PF-Z, default del orquestador) | El título esperaba la carga entera del perfil y en Next 14 la metadata bloquea el primer byte (TTFB 54 → 194 ms misma región). **Decisión con default (16-oct):** título genérico «Paciente · KineSoft» sin leer el paciente: vuelve el esqueleto, el perfil queda en 3 tx y el nombre no queda en la pestaña ni en el historial de PCs compartidas. Martin puede pedir el nombre (lectura liviana = 4 tx) |
| layout-app-tx-en-serie | media | PF / C | app/(app)/layout.tsx:131 (`ownPublicBooking`, PL-F) | 🟡 mitigado (PF-Z: en paralelo con las preferencias; sigue siendo 1 tx más por página) | Una tx en serie antes de pintar en TODAS las páginas: +4 RT (≈ +12 ms misma región, +480 ms cruzado) en el TTFB desde PF-0b. Arreglo: el dato en la foto de acceso o la tx en paralelo con el gate |
| pf2-dedupe-generatemetadata-sin-test | baja | PF / C | app/(app)/pacientes/[id]/page.tsx · lib/patient-profile-loader.ts (`cache()`) | 🟡 | Que `generateMetadata` y la página compartan la carga por `cache()` no está probado (en vitest `cache` es pass-through); el TTFB de arriba sugiere que se comparte (3 tx), sin test |
| pf2-config-lectores-copiados | baja | C | lib/configuracion-page-loader.ts:120/148/164/188 | 🔴 abierto | Copias en tx de `getTenantSettings`, `getPractitionerScheduleSummary`, `listCustomConditions`, `listSupportSessionsForTenant`: mudarlas a variantes `*InTx` en sus módulos para no divergir |
| pf2-perfil-planes-copiados | baja | C | lib/patient-profile-loader.ts:174-189 (`patientPlansAndBalancesInTx`) | 🔴 abierto | Réplica en tx de `getPatientPlans` + `getPatientPlanBalances` (`lib/plans-read.ts`, "use server"); la paridad la fija `pf2-profile-budget`. Mudar a `plans-read-internal.ts` |
| session-exercise-count-full-scan | media | C1 | lib/plans-read-internal.ts:114 (`_count: { exercises }`) | 🔴 re-verificar | El lector nuevo de planes sigue con `_count` de ejercicios por sesión; falta medir si el plan agrega `SessionExercise` entera como el retirado (A1) |
| pf2-seguimiento-2-tx | baja | PF / C | /seguimiento (request entero) | 🟡 | `ttfb.mjs`: 1 → 2 tx por request desde PF-0b (la página no cambió desde VX-Z: probablemente el layout). Presupuesto «no sube» |
| pf2-agenda-bundle-176 | baja | PF | /agenda | ↪ T3 | 176,9 kB (presupuesto 180, +0,7 % sobre baseline): poco margen · T3a recortó el first load (meta ≤173,1 tras T3a, ≤174,5 al cierre de T3; guard `tests/unit/agenda-first-load-guard.test.ts`); medida final en el gate de T3-Z |
| pf1z-toast-tapa-drawer | baja | MB | components/ui/toast.tsx (`ToastRegion`) | 🟢 MB (resto abierto abajo) | Con un Drawer abierto (marca `data-k-drawer-open` de drawer.tsx) el toast va arriba a la izquierda ≥ 768 y sobre el pie del drawer < 768. Queda `mbz-toast-drawer-768-880` en «DIR y MB» |
| pf1z-cls-390 | baja | MB | agenda Semana 390 | 🟢 integrador MB-Z | CLS **0** en Semana/Lista/Recepción y drawer a 360/390 (causa y medición en «DIR y MB (16-oct)», `mbz-cls-hidratacion`) |

### DIR y MB (16-oct)

DIR = directorio público (DIR-1 M11 `b45be05`, DIR-2 `86337d9`, DIR-3 `943ea90`); MB = mobile 100 % + PWA (MB-0 con
DIR-2, MB-1 con DIR-3); cierre conjunto DIR-Z/MB-Z: revisor A de DIR (privacidad), revisor de código de MB, revisor B
visual de MB, fixers DIR-Z-F1 y MB-Z-F2/F3, orquestador (`74ff0f9` = parte 1) e integrador (WIP). **Única migración: M11**
(orden de prod en el [RUNBOOK](MIGRACIONES-RUNBOOK.md): M8 → M8b → M8c → M9 → M10 → M11 → deploy). Diseño en ADR-022
(PWA) y ADR-023 (directorio); seguridad en [SECURITY §22](SECURITY.md); QA en [QA «DIR» y «MB»](QA.md).

- **Cerrado (con evidencia):**
  - **M1 de DIR** (alias `/consultorios/<viejo>` daba 500 por leer `searchParams` en ISR): `permanentRedirect` sin
    query (`app/(directory)/consultorios/[slug]/page.tsx`), test de render actualizado.
  - **M2 de DIR** (usuario deshabilitado por Plataforma seguía publicado y no podía retirarse): el snapshot filtra
    `user.disabledAt` (`lib/directory-internal.ts`) y `setPlatformUserDisabled` revalida `tags.directory()`
    (`lib/platform-users.ts`). Test nuevo `tests/integration/directory-disabled-user.test.ts` con el `unstable_cache`
    real: dentro → deshabilitar → fuera → habilitar → dentro, en los 2 roles; **falla** si se saca el `revalidateTag`
    (verificado).
  - **404 de fichas ISR con 500** (el `not-found` raíz lee la cookie): fichas `force-static` + `not-found` propio del
    grupo + layout sin marco en `off` (DIR-Z-F1). `scripts/smoke-directory.mjs` contra `next start` (NODE_ENV=production)
    en `preview` y `off`: 8/8 rutas con el código esperado en los dos modos; 404 de ficha con `x-nextjs-cache: HIT`.
  - **Landing `ƒ`** por la misma causa: `force-static` (default del orquestador) → `○` en el build y `x-nextjs-cache:
    HIT`, `s-maxage=3600` en `next start`. Ver `dir-landing-force-static` abajo (decisión).
  - **Tipo exportado desde `"use server"`** (`lib/public-profile.ts:57`, `MyPublicProfile`) → `lib/public-profile-types.ts`.
  - **`honorificLabel` duplicaba la lista**: ahora sale de `HONORIFIC_OPTIONS` (`lib/directory-logic.ts`).
  - **Swipe de Día** sobre la lista (Chrome Android, `touch-action` en `.k-scroll`) y **SW sin navigation preload**
    (`ks-sw-v2`, `Response.error()`): M1 y L2 del revisor de código de MB, aplicados con tests.
  - **`mbz-cls-hidratacion`** (CLS 0,16-0,18 a 360/390 en Semana/Lista/Recepción y en el drawer; antes `pf1z-cls-390`):
    la causa real era que el `setT` urgente del effect de `TweaksProvider` llegaba por contexto al Suspense de
    `agenda/loading.tsx` todavía deshidratado y React 18 tiraba TODO el HTML del server (MutationObserver: `.agendaRoot`
    borrado y recreado; el `SsrHold` de MB-Z-F2 no podía evitarlo). Fix del integrador: la hidratación de Apariencia en
    `startTransition` y sin update si no cambió nada (`components/layout/tweaks-context.tsx`). Medido en el navegador
    (Playwright, dev, `?date=2026-07-27`): **CLS 0** en Semana, Lista, Recepción y drawer a 360 y 390, también con
    Apariencia no default; `/dashboard`, `/pacientes`, `/sala` y `/configuracion` a 390 en 0; cero avisos de
    hidratación; cambiar de vista (Semana → Lista → Recepción → Día → Semana → Lista) dibuja cada vista a 390 y 1366.
  - **`mbz-topbar-alto-fijo`** (L1 del revisor de código + medición del integrador): con «Barra superior», `/sala` y
    Recepción de la agenda scrolleaban **41 px** a 1366/1024 × 625/695 porque el descuento era un fijo de 112 (barra de
    una línea) y a esos anchos el menú va en dos líneas (barra de 135). `AppShell` publica `--k-topbar-h` medido
    (ResizeObserver; default 94 en `globals.css`) y agenda y sala descuentan `var(--k-topbar-h) + 18`. Medido: scroll
    del documento **0** en las 16 combinaciones (4 tamaños × agenda/sala × sidebar contraído / expandido / barra
    superior); la tira de KPIs de `/sala` queda a la vista. `reception-fit` mide el hueco de abajo en el DOM (MB-Z-F2).
  - **Targets de la toolbar de la agenda a 390:** «Día» medía 39 de ancho; `min-width: 44px` bajo 768
    (`agenda-toolbar.module.css`). Medido: 0 interactivos < 44 en la toolbar, la tira, los filtros y la leyenda (20
    con el menú cerrado, 22 abierto). `.k-tap-m` (globals) en chips, filtros de sala/sede, menú de vista, modos,
    leyenda y candado compacto.
  - Token **`--line`** creado (`globals.css`) y usado por la barra inferior; los literales iguales se migran al tocarlos.
  - Ratchets de UI sin cambios (`outlineNone` 8, `linkWrappingButton` 0, `demoPlaceholders` 2, literales 0): no subieron
    con MB ni bajaron (no hubo nada que regrabar). El ratchet `tapTargetsUnder44` del brief no se creó: el conteo sale
    del navegador (no del unit) y quedó medido acá.
- **Abierto:**

| Hallazgo | Sev | Bloque | Ubicación | Estado | Nota |
|---|---|---|---|---|---|
| dir-alias-ficha-sin-datos | media | DIR (QA) | consultorios/[slug] · profesionales/[nombreId] | 🔴 QA | Alias 308 y ficha 200 en ISR sin verificar en runtime: la base local no tiene consultorios publicados (no se siembra). En `preview` con datos: `node scripts/smoke-directory.mjs <url> --mode=preview --alias=<slugViejo> --listed=<slug>` |
| dir-landing-force-static | baja | DIR (decide Martin) | app/page.tsx | 🟢 default | **Decisión con default:** `force-static` en la landing (no lee sesión) → vuelve a ser ISR de 1 h. Alternativa: 404 raíz estático, que pierde el CTA según sesión de VX2-b1. Recomendado: así |
| mbz-tap-backlog-44 | baja | MB/C | configuracion (segmentado de avisos) · services-editor (switch 38×22) · dashboard («Ver todos →», filas de recientes) · timeline (botón de pliegue ~26 px) · mini-calendario (celdas) | 🟢 T3a-3t (< 768) + MB2-CFG/DASH (tablet) | T3a-3t los llevó a 44 bajo 768 sin cambiar lo visual (`tests/unit/render/t3a-3t-tap44.test.tsx`; el pliegue del timeline ya estaba en MB-Z-F2); MB2 extendió el área a tablet natural y forzado (`dashboard.module.css:443`, `configuracion.module.css:376`, `[MB2-CFG*]`). Auditoría de targets del cierre de MB2: Inicio (las dos cuentas) y Configuración › Mi agenda y General en **0** a 360, 390, 768 y 1024 forzado (`tests/e2e/mb2-tap-baseline.json`) |
| mbz-plataforma-tablas-scroll | baja | C | components/plataforma (catálogo, ejercicios, importaciones, propuestas) | 🟢 `051d601` | Tablas de Plataforma como tarjetas a 390 (`responsive-table.module.css`), sin scroll horizontal |
| mbz-diagnostico-wizard-390 | baja | MB/C | components/diagnostico (wizard) | 🟢 `051d601` | Wizard de diagnóstico a 390 con targets de 44 |
| mbz-roomfilter-cls | baja | MB | components/agenda/agenda-client.tsx (filtro de salas) | 🟢 `1270505` (sin medir) | Filtro de salas dentro de `SsrHold` + `preferLoaded`, como las vistas: un re-render antes del chunk ya no borra el HTML del server. **Sin medir con salas** (el demo local no tiene): medirlo en el QA |
| mbz-toast-drawer-768-880 | baja | MB | components/ui/drawer.tsx (`drawerToasterPlacement`) · app/globals.css | 🟢 AS-0a `915ac90` | Era la causa del bug del modal (H-AS0a, Tanda B): la pila se angosta al lado del panel o baja sobre su pie |
| mbz-plan-editor-test-fragil | baja | C | tests/unit/render/plan-editor.test.tsx:168 | 🔴 | `toContain("width:600px")` pasa por la subcadena `--k-drawer-width:600px`: afirmar la variable o el ancho real |
| mbz-recepcion-plegable-390 | baja | MB | components/agenda/reception (`reception-sections.ts`) | 🟢 AS-0d `70f2ef9` | Secciones plegables por estado a 390; targets de 44 en sala |
| mbz-perfil-tabs-tablas-390 | baja | MB/C | components/patients/profile (Turnos, Facturación, Sesiones) | 🟢 `051d601` | Tarjetas a 390 (`profile-table.module.css`), sin scroll horizontal |
| mbz-sala-total-columna | baja | MB (decide Martin) | components/sala | ✅ decidido: queda como está | Decisión a mostrar (MB-1c): en el celular el header de columna del Tablero lleva un solo número (R-MB-33). Martin confirmó D-MB2-11 «queda como está» en el gate de MB2 (10-nov, plan §33.1b) |
| dir-b1-alias-sin-rate-limit | baja | C | app/(directory)/consultorios/[slug]/page.tsx (`resolveSlugAlias`) | 🔴 | Cada slug nuevo inexistente hace una lectura por PK (el 404 sí queda en ISR 600 s). Opción: cache por slug o rate limit |
| dir-b2-public-profile-sin-rate-limit | baja | C | lib/public-profile.ts | 🔴 | Actions sin rate limit (exigen sesión + 2FA; riesgo de abuso, no de fuga). Opción: limiter por usuario de `/cuenta/seguridad` |
| turnero-usuario-deshabilitado-reservable | media | C0 | lib/practitioner-scope.ts (`bookablePractitionerWhere`) | 🟢 T3c-1s `0914a9b` | Pre-DIR: un usuario deshabilitado por Plataforma sigue reservable en el turnero (solo se mira `Membership.disabledAt`) · `bookablePractitionerWhere` filtra `user.disabledAt` siempre (`lib/practitioner-scope.ts:21`) |
| dir-ver-mi-perfil-link | baja | DIR | components/account/public-profile-form.tsx | 🔴 | Falta el link «Ver mi perfil público» (`MyPublicProfile` no trae `profileId`) |
| dir-menu-perfil-otro-consultorio | baja | DIR | layout de `/cuenta` (`TenantOption` sin `clinical`) | 🔴 | La entrada «Perfil público» no aparece para un Titular/Admin que atiende solo en otro consultorio |
| dir-tagcombobox-aria | baja | C | components (TagCombobox de especialidades) | 🔴 C | Sin roles ARIA `combobox`/`listbox` |
| pf1-outline-none-8 | baja | C | app/** · components/** | 🔴 | Sigue en 8 (meta ≤ 5), sin cambios en DIR/MB |
| tailwind-merge-sin-uso | baja | C | package.json | 🔴 | Sin importadores desde MB-Z; sacarlo pide `npm install` (lockfile), no se hizo en el cierre |

### Hallazgos de ES4 (P4.Z, 15/16-oct-2026)

ES4 = portal del paciente (P4) + listado y archivado de pacientes (S32/S32a) + matrices de permisos, soak y perf
(S26a/b/p/s). P4.Z = 2 revisores de solo lectura (a: seguridad, 0 altos; b: UX, 0 altos) + fixer/integrador en dos
tandas. «M*/B*» = hallazgos de (a), «b-*» = de (b). Decisiones con default en ROADMAP («ES4-D* para Martin»).

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| auth-confirm-p2002-500 | media | ES4 | app/auth/confirm/route.ts | 🟢 P4.Z (1) | El upsert de `UserProfile` en el magic link no capturaba el P2002 (email de otro perfil) → 500. Mismo patrón que el callback: signOut + `/login?error=oauth_failed`; `auth-confirm.test.ts` |
| diagnostico-sin-gate-de-modulo | media | ES4 | lib/patients.ts (`setPatientDiagnosisImpl`) · EVA | 🟢 P4.Z (1) | Un consultorio GENERAL escribía diagnóstico por RPC; ahora exige el módulo `diagnostico` y devuelve `{ ok:false }`. `recordEvaScore` en GENERAL también devuelve `{ ok:false }` en vez de tirar `ForbiddenError` |
| portal-cuenta-sin-sesion-404 | baja | ES4 | app/(portal)/portal/c/[slug]/cuenta/page.tsx | 🟢 P4.Z (1) | Sin sesión verificada daba 404; ahora el CTA a `/portal?c=<slug>` (como Ejercicios). Tabs montadas en Cuenta y Ejercicios |
| perf-s26s-agenda-portal | media | ES4 | lib/agenda-plan-projection-internal.ts · lib/bookings.ts · lib/portal-identity-internal.ts · lib/portal.ts | 🟢 P4.Z (1) | Agenda con planes sin las 5 sentencias extra (`pricedByPlan` en el select y un solo `bulkPatientAccess`); `requirePortalPatient` 4 → 3 (entitlements en la lectura del tenant); home del portal en lote (no 2 por consultorio). `listOpenSessions` (18) → EXPLAIN en **PF** |
| M1 ficha-archivada-bloquea-vinculo | media | ES4 | lib/portal-link-internal.ts · lib/portal-vincular.ts · lib/patients.ts | 🟢 P4.Z (2) | Una ficha archivada con `userId` ocupaba el único `(tenantId, userId)`: la cuenta no podía vincular la ficha nueva. Candidatas y `already` sin archivadas; el CAS libera la archivada en la misma tx; **archivar desvincula** (`setPatientArchived`/`bulkArchivePatients`, audit `patient.portal.unlink` en la tx; decisión con default) |
| M2 copago-propio-sin-confirmar | media | ES4 (plata) | lib/patient-portal-requests.ts · portal-request-banner.tsx | 🟢 P4.Z (2) | Aprobar un cambio de OS sin turnos impagos borraba el copago propio sin preguntar. `previewPortalRequestImpact` devuelve `ownCopagoCents`; el banner confirma si cambia la OS y hay turnos impagos o copago propio |
| B1 email-choque-mayusculas | baja | ES4 | lib/patient-portal-requests-internal.ts | 🟢 P4.Z (2) | Aprobar un email que solo difería en mayúsculas de otra ficha pasaba (el único distingue) y dejaba el auto-vínculo en `ambiguous`. Pre-check con `emailEqualsFilter` + `sameEmail` |
| B2 telefono-1-caracter | baja | ES4 | lib/portal-pending-changes.ts | 🟢 P4.Z (2) | Teléfono (raíz y contacto de emergencia) de 6 a 30 caracteres; error por campo |
| B3 refunded-reabre-deuda | baja | ES4 (plata) | lib/portal-account-internal.ts · components/portal/account-statement.tsx | 🟢 P4.Z (2) | REFUNDED **no** reabre la deuda (decisión con default); cobrado = turno PAID o `Payment` PAID; AUTHORIZED = «Pago en proceso»; DTO con `pending`/`inProcess`/`cancelled` |
| B4 ejercicios-otro-plan | baja | ES4 | lib/plan-predicates.ts (`PORTAL_PROGRAM_WHERE`) · lib/portal-exercises-internal.ts | 🟢 P4.Z (2) | Ejercicios usaba otro where (sin «vinculado») y podía mostrar un plan legacy distinto del de «Tu plan». Una sola fuente + mismo orden; numeración «Sesión n de N» por fecha (M13) |
| B5 log-con-mensaje | baja | ES4 (PHI) | lib/patient-portal-requests.ts | 🟢 P4.Z (2) | `decide.failed` logueaba `e.message` (puede traer valores del pedido): ahora `name` + `code` |
| B6 token-en-query | baja | ES4 | /portal/vincular?t= | 🟡 riesgo aceptado | El token de invitación viaja en la URL (lo exige el link del mail). Mitigado: `referrer: same-origin`, nunca en logs ni audit, vence a 7 días, atado al hash del email y a una ficha |
| b-portal-ux | media/baja | ES4 | app/(portal)/** · components/portal/** · lib/portal-copy.ts | 🟢 P4.Z (2) | «Buscar mis fichas» (ES4-D2, 5/h); General ve sus próximos turnos en «Tu consultorio»; «← Mis consultorios» unificado; estado real del turno (Confirmado / A confirmar); «Próxima sesión · Sesión n de N»; aviso de pedidos también a quien tiene `agenda.operateAll`; vincular sin form cuando no hay arreglo; error del callback con destino portal vuelve a `/portal?error=`; esqueleto `loading.tsx`; «Mis datos» |
| portal-vincular-consultorio-suspendido | baja | ES4 — **decide Martin** | lib/portal-vincular.ts | 🟡 default: vincula | Vincular con el consultorio suspendido **vincula** (solo habilita lecturas, que la suspensión permite); el `it` lo afirma |
| aviso-pedido-a-secretaria | baja | ES4 — **decide Martin** | lib/notifications-internal.ts · lib/portal-profile.ts | 🟢 default | El aviso del pedido de «Mis datos» llega también a quien tiene `agenda.operateAll` (Secretaria, activa) |
| billing-aprueba-cobertura | baja | ES4 — **decide Martin** | lib/patient-portal-requests.ts (`canDecide`) | 🟢 T3c-1b `287ce14` (decidido 19-oct, #26) | BILLING aprueba pedidos de cobertura del portal (contrato §3.6) pero no edita cobertura a mano. Recomendado: restringir `decidePatientPortalRequest` a ASSISTANT/OWNER/ADMIN (C0 o ya) · `canDecide = full || (admin && patients.editAdmin)`: Facturación afuera |
| patientUniqueError-sin-campo | baja | C | lib/patients.ts (`patientUniqueError`) | 🔴 abierto | Tras `updateMany` el P2002 llega con `meta.target = null` y el mensaje no nombra el campo. El portal ya hace pre-check; falta en `updatePatient` |
| p2002-reintento-ruido-log | baja | C | lib/portal-profile-internal.ts | 🟡 aceptado | El P2002 del INSERT de la PENDING (carrera) se reintenta como UPDATE, pero Prisma lo loguea como `prisma:error`: ruido, no falla |
| portal-checkin-sin-js | baja | PF | components/portal/check-in-form.tsx | ⚪ obsoleto | El check-in se quitó del portal en CF (30-oct); cerrado en la Ronda MB2+PP |

### Hallazgos de la Tanda A (§22, 18-oct-2026)

Ronda 30. HF = hotfixes (no son H1-H6); TP = turnero y cobro de turnos. Evidencia de origen en §22.2 del plan; lo
cerrado se verificó en el diff de cada commit. Decisiones con default en §22.10 (D-HF*, D-LL1, TP-D*).

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| H-TP0 turnero-no-deja-terminar | alta | **A** | lib/public-booking.ts · lib/public-booking-payment.ts · lib/public-booking-internal.ts | 🟢 TP-0a `acb8792` + TP-0b `0469f10` | `decidePublicCheckout`: solo cobra con `TURNERO_CHECKOUT=platform` + MP configurado + monto ≥ $1 (`MIN_ONLINE_CHARGE_CENTS = 100`). Si no, el turno nace **CONFIRMED/UNPAID sin `Payment`** (retiene el cupo; no vence a los 30 min); replay sin escribir; PENDING vigente se promueve una vez, vencido → «Tu reserva venció…»; preferencia caída → degradado con `booking.public.checkout_degraded`. Wizard: «Confirmar turno», resultado «¡Turno reservado!». `tests/integration/tp0-turnero-sin-cobro.test.ts`, `public-booking-payment.test.ts` |
| H-TP1 turnero-cuenta-plataforma | alta | **A** → T5 | lib/env.ts (`TURNERO_CHECKOUT`) | 🟢 T5 (22-oct) | Cerrado con `turnero-mp-cuenta-plataforma`: `TURNERO_CHECKOUT` ya no lo lee nadie (`platform` solo loguea un aviso al boot) |
| H-TP2 estado-muestra-cero | media | B | lib/public-booking-payment.ts (`publicStatusAmountCents`) | 🟢 TP-0a | Con el pago pendiente muestra el monto esperado (`expectedAmountCents`), no `Payment.amountCents` (0 hasta el webhook); sin pago, el precio del servicio |
| H-TP3 reserva-sin-aviso | media | B | lib/public-booking.ts:499 · lib/notifications-internal.ts:70 | 🟢 TP-0a | `BOOKING_CREATED` una vez después del commit que deja el turno CONFIRMED (alta o promoción), con `alsoAgendaOperators: true` (la Secretaria); nunca en replay |
| H-RT1 realtime-nunca-suscribe | alta | **A** | lib/env.ts · lib/realtime-token{,-internal}.ts · lib/realtime-client-*.ts · components/realtime/* | 🟢 HF-1a `d1f08df` + HF-1b `fb65ad8` (falta el QA de prod) | Causa: `SUPABASE_JWT_SECRET` con `\n` final en Vercel (Martin lo re-pegó). `lib/env.ts` recorta secreto, `kid` y anon key; huella sha256 → 8 hex en `/plataforma/sistema` y en `scripts/realtime-verify.ts`; «Probar desde el servidor»; `realtime.mint_denied` con motivo (1 por usuario/motivo/10 min); tipo `realtime` en el reporte de errores del cliente. Cliente: `diag` por paso, 3 rechazos de auth → estacionado con un intento cada 5 min (+ «Reconectar»), `importWithRetry` (`lib/chunk-retry.ts`) → «Hay una versión nueva · Recargá», «Ver detalle» |
| H-RT2 driver-off-congela | media | B | components/providers/realtime-provider.tsx | 🟢 HF-1b | Con driver `off` (o el chunk del hub que no cargó) polling de 60 s solo con la pestaña visible (`createVisiblePoller`); el comentario falso de `realtime-bootstrap.ts` se corrigió |
| H-RT3 realtime-solo-salaEspera | media | B | lib/realtime-bootstrap.ts · lib/realtime-token.ts · lib/tenant-modules.ts | 🟢 HF-1a (D-HF1) | `realtimeAllowed = !actor.support && caps.has("agenda.reception")`, sin `assertModule("salaEspera")` en el mint: agenda en vivo en **todos los planes**. BILLING y soporte siguen afuera. `/sala`, «Llamar», TV y avisos de llegada siguen con `salaEspera` (`app-shell` monta `ArrivalAlerts` solo con el módulo) |
| H-LL1 llego-sin-lugar | media | B | components/agenda/booking-drawer/reception-actions.tsx · app/(app)/agenda/page.tsx | 🟢 HF-2c `59ca0a7` | Llegó · En atención · Deshacer en el drawer, solo turnos de hoy AR, con `agenda.reception` + `canOperate`; «Llamar» solo con `salaEspera`. Toast «Marcaste la llegada de …» con «Deshacer»; «En sala de espera desde las …». Integración `bookings-reception.test.ts` (plan CONSULTORIO → ok) |
| H-LL2 reflejo-recepcion | baja | C | lib/agenda-client-state.ts · lib/agenda-slot-helpers.ts · components/agenda/grid/* · views/* · app/globals.css | 🟢 HF-2a `5921d62` | `waitingPulse` (solo en-sala y hoy AR; `long` ≥ 15′); punto lima `--rc-insala-dot` (≥ 3:1) sobre `.k-live-dot`, o «Borde que late» en Apariencia (D-LL1, `data-waiting-cue`); `now` hasta `SlotCell`; `denseOverflow` promueve a los que esperan; tope 12 puntos animados (D-HF5); «En sala» solo hoy; Semana y lista mobile con punto de 6 px; reduced motion = punto fijo |
| H-2FA bypass-superadmin | — | HF | lib/two-factor-bypass{,-logic}.ts · lib/session.ts · lib/two-factor-step-up.ts · lib/platform-mfa-actions.ts | 🟢 HF-3 `eead8fc` | `SUPERADMIN_2FA_BYPASS="<userId>@AAAA-MM-DD"`, falla cerrado (superadmin activo, id exacto, fecha AR vigente a ≤ 30 días, nunca con `enforce`, una entrada mal formada invalida todas). Foto de acceso → `satisfied`; `requireStepUp` sale con `2fa.stepup_bypassed`; **no** aplica a sumar un factor (`allowBypass: false`) ni a `resolveTwoFactorSession`. Banda en Plataforma y `/cuenta/seguridad`. Ver SECURITY §20.1 |
| H-YT youtube-tv | — | **TV (T7)** | lib/youtube.ts:23,58 · lib/youtube-player-protocol.ts:14 · next.config.mjs:182-216 | 🟢 TV-1a `ea82e82` + TV-2p `1dd97cf` | `parseYouTubeUrl` entiende videos, shorts, vivos, listas y vivos de canal, siempre nocookie; `MEDIA_REF_RE` = el CHECK de M17. Los videos de ejercicios siguen con su `youtubeId` (`lib/exercise-media-internal.ts:33`) |
| webhook-pago-sin-operadores | baja | **T5** | lib/mercadopago.ts:467 · lib/mp-connect/consume.ts | 🟢 TP-2a `ba640c3` | La rama legada suma `alsoAgendaOperators: true` (única línea tocada, §5.4 intacto; `mp-webhook.test.ts` sin cambios) y la rama `?acct=` avisa a titulares, profesional, Secretaría y creador del link |
| slot-window-seq-scan-booking | baja | PF | lib/public-booking-slots.ts (`PUBLIC_WINDOW_SCAN_DAYS = 42`) · loader del turnero | 🔴 abierto | La ventana carga 6 semanas en una sola lectura (≤ 14 sentencias, `turnero.slotWindow` en `loaders.perf.test.ts`), pero el reporte de TP-1s vio un Seq Scan de `Booking` sobre el rango de 42 días. Con pocos datos puede ser lo más barato; revisar con volumen de prod (PF) |
| realtime-probe-node22 | baja | OPS | lib/platform-realtime-probe-internal.ts:21,117 | 🟡 consola | «Probar desde el servidor» usa el `WebSocket` global: en Node 20 (runtime de hoy en Vercel) dice «no disponible en este runtime». Se habilita con Node 22 en Vercel (EXTERNAL-CONFIG §0.8); no se agrega `ws` a prod |
| anon-key-navegador-sin-recorte | baja | OPS | lib/env.ts · bundle del cliente | 🟡 aceptado | El recorte de `NEXT_PUBLIC_SUPABASE_ANON_KEY` es del lado server; la copia que inlinea el build en el bundle no pasa por `lib/env.ts`. Un `\n` ahí rompería el `apikey` del socket: re-pegarla limpia en Vercel (EXTERNAL-CONFIG §0.8) |
| slot-disabled-sin-uso | baja | C | components/booking/public-booking.module.css:453 | 🔴 abierto | `.slot:disabled` (tachado) quedó sin uso: desde TP-1 la ventana muestra solo horarios libres. Podar en el próximo pase de CSS del turnero |
| 2fa-no-editable-en-pausa | baja | HF | lib/two-factor-step-up.ts · lib/two-factor.ts | 🟡 por diseño | Con la pausa activa, cambiar, apagar o sumar un factor sigue pidiendo el código. Si Martin pausó por no tener el TOTP a mano, no puede editar la 2FA hasta recuperarlo (o vencer la pausa). Arreglo de fondo en backlog: «Recordar este dispositivo 30 días» + step-up de 60 min para superadmin (§22.4) |

### Hallazgos de la Tanda B (§22.13, 18-oct-2026)

Ronda 31. Lo cerrado se verificó en el diff de cada commit; las filas `mbz-*` y `sala-canoperate-ui-vs-server` se
cerraron en su tabla de origen («DIR y MB», «SV»).

| Slug | Sev | Bloque | Ubicación | Estado | Cierre / destino |
|---|---|---|---|---|---|
| H-AS0a modal-servicio-tapado | alta | B | components/ui/drawer.tsx (`drawerToasterPlacement`, `applyDrawerToasterMark`) · app/globals.css · components/ui/toast.tsx | 🟢 AS-0a `915ac90` | «Servicio solo anda después de elegir Sala». **Causa:** la pila de toasts (360 px fijos, arriba a la izquierda con un drawer abierto, MB-0d) suponía drawers ≤ 480; «Nuevo turno» mide 580 y entre 768 y ~968 px de ancho el toast tapaba Profesional y Servicio, y con el mouse encima no se iba. Ahora la pila se angosta al lado del panel (≥ 260) o baja sobre el pie del drawer. `tests/unit/render/as0a-drawer-toaster.test.tsx` |
| H-AS0a profesional-sin-servicios | baja | B | components/agenda/booking-modal/service-section.tsx (`noServicesCopy`) | 🟢 AS-0a | El select vacío parecía roto: ahora dice «<Profesional> no tiene servicios habilitados · Configuración → Profesionales» |
| H-AS0c campana-estatica | media | B | lib/notifications-live.ts · components/dashboard/notifications-bell.tsx · lib/notifications.ts (`countUnreadNotifications`) | 🟢 AS-0c `915ac90` | El contador se pedía una vez al montar. Ahora: cada 60 s con la pestaña visible (`createVisiblePoller`), al volver el foco y con cada lote de la agenda en vivo (debounce 1,5 s); solo el `count` salvo con el desplegable abierto. `tests/unit/notifications-live.test.ts` |
| H-OPS1a resend-sin-motivo | media | OPS | lib/email/transport.ts (`emailLogReason`) · lib/platform-system-{logic,read}.ts · components/plataforma/system/system-view.tsx · scripts/diagnose-email.ts | 🟢 OPS-1a/1d `7e71aa7` | El rechazo de prod quedaba como `provider_error` pelado. `EmailLog.reason` = `<reason>:<name>:<status>` (sin mensaje ni direcciones); tarjeta «Últimos mails que no salieron» en `/plataforma/sistema` (10, solo dominio del destinatario, motivo en castellano); `diagnose-email.ts --from-name --expect-domain`; guard de marca `tests/unit/brand-literal.test.ts` |
| H-OPS1b pooler-sin-test | media | OPS | tests/integration/pooler.test.ts · docker-compose.yml (perfil `pooler`) · scripts/diagnose-db.ts | 🟢 OPS-1b `641fea5` | Test en modo transacción contra pgbouncer local (`npm run test:pooler`); `npm run diagnose:db` de solo lectura (rol, BYPASSRLS, modo de pool) para verificar OPS-3 |
| H-OPS1c preview-a-prod | alta | OPS | lib/env.ts (`previewTargetsProd`) | 🟢 OPS-1c `641fea5` (falta la variable) | Con `PROD_SUPABASE_REF` cargado, un build de Preview cuyas URLs de base (host **o** usuario `postgres.<ref>` del pooler) o `NEXT_PUBLIC_SUPABASE_URL` apunten a prod **falla**. Sin la variable solo avisa: Martin la carga en todos los scopes ([EXTERNAL-CONFIG §0.9](EXTERNAL-CONFIG.md)) |
| H-WA0 whatsapp-sin-destinatario | media | B | lib/phone-e164.ts · lib/booking-share{,-actions}.ts · components/agenda/booking-drawer/share-actions.tsx | 🟢 WA-0 `279d4a2` + `b1272b8` | `wa.me/<E.164>` al celular del paciente (normalizador AR propio, sin librería); fijo / sin área / extranjero → aviso y link sin destinatario. El número lo trae `getPatientShareContact` con el nivel de acceso del server (SECURITY §11.2) |
| H-SESS mantenerme-conectado | media | B | lib/supabase/session-mode.ts · lib/supabase/server.ts · middleware.ts · app/api/auth/{sign-in,sign-out}/route.ts · app/auth/callback/route.ts | 🟢 `279d4a2` | Destildado = cookies de sesión sin `maxAge` + `kine_session_mode=ephemeral` para que los refresh no vuelvan a 400 días; OAuth siempre persistente (SECURITY §11.2, ARCHITECTURE «Cache & cookies») |
| H-E2E sin-e2e | media | OPS | playwright.config.ts · tests/e2e/* · .github/workflows/ci.yml | 🟢 OPS-6 `bde089c` | 9 specs con GoTrue falso y tenant efímero, job de CI no bloqueante por 2 semanas (TESTING.md) |
| perfil-volver-listado-44 | baja | MB | components/patients/profile (link «← Volver al listado») | 🟢 MB2-PAC (R-MB-19) | Las migas salieron del `style` inline de la página a `components/patients/profile/breadcrumbs.tsx` + `.module.css`: en `@media (--k-tablet-down)` «← Volver» y «Pacientes» miden 44 de alto de caja real (`breadcrumbs.module.css:44-57`; antes 73×32 y 55×18). Escritorio igual |
| bell-doble-en-dashboard | baja | C | components/dashboard/dashboard-screen.tsx · components/layout/topbar.tsx:136 | 🟢 CF-NOT | La campana del dashboard salió: queda una sola por pantalla (la de la topbar, o la de la barra lateral). Ver «Ronda CF» |
| bell-sin-barra-superior | baja | C | components/layout/app-shell.tsx:191 | 🟢 CF-NOT + ZF (mobile, ZB A1) | Con «Barra lateral» la campana va en la barra (`placement="side"`); en mobile la barra lateral se oculta y la campana va en la barra de arriba. Ver «Ronda CF» |
| emaillog-status-createdat-idx | baja | C/PF | prisma/schema.prisma (`EmailLog`) | 🔴 | La tarjeta de Sistema filtra por `status` y ordena por `createdAt` sin índice. Con pocos mails da igual; sumar `EmailLog(status, createdAt)` en la próxima migración de PF |
| env-service-url-heredada-local | media | OPS/C1 | `.env` (Prisma lo lee siempre) · `DATABASE_URL_SERVICE` | 🟡 parcial (PV) | Si `.env` tiene la `DATABASE_URL_SERVICE` de prod y `.env.local` no la define, Prisma la hereda en local (carga `.env` además de `.env.local`): un test o script del canal service escribiría en prod. Hoy latente: ninguno de los dos la define (verificado solo por nombre de clave). Fix: guard en `lib/env.ts` o en los scripts que falle si local apunta a un host remoto. **PV HD-17:** `npm run dev` ya frena con `DATABASE_URL_SERVICE` remota (`scripts/dev-safe.mjs:31-41`); los scripts sueltos y los tests todavía no |
| server-action-import-dinamico | **alta** (CF) | C (convención) | components/agenda/booking-drawer/share-actions.tsx · components/realtime/realtime-hub.ts · scripts/check-server-actions.mjs | 🟢 `b1272b8` (regla) + CF-RT (guard) | `import()` dinámico de un módulo `"use server"` desde un client component falla en build («Failed to find Server Action»). **Regla:** las server actions se importan estático; diferir el componente, no la action. **CF:** la regla no tenía guard y el hub del realtime la violaba (la action del token): el realtime nunca anduvo en prod. Ahora la verifica `npm run check:actions` después de cada build («Ronda CF») |
| sesion-restaurada-por-chrome | baja | C | navegador · lib/idle-logout.ts · app/(app)/layout.tsx:79 | 🟢 PV IN-S `df444a2` + ZF1b | Cierre por inactividad (15 min + aviso 60 s) con «Mantenerme conectado» destildado; el server redirige a `/login?reason=idle` antes de cualquier loader (ARCHITECTURE ADR-031) |

### Ronda T3 (19-oct): agenda, Secretaria, cobros y módulos

Ronda 32. T3 = AS (§23 del plan; contratos C-AS1 permisos, C-AS2 cobros, C-AS3 tope por intervalo), commits
`fd5e6af`..`d25c5a7` sobre `3159539`, **local, sin push**; M12 `20261020120000_agenda_secretaria_config` aplicada solo en
el Docker local (orden para prod en RUNBOOK «M12 en prod»). Lo cerrado se verificó en el diff de cada commit; los
hallazgos de origen (§23.2) que ya tenían fila en otra tabla se cerraron en su lugar (`plf-toggle-billing-sin-cap`,
`rx-toggle-billing-sin-cap`, `secretaria-edita-contacto-cobertura`, `billing-aprueba-cobertura`,
`plf-terminar-acceso-soporte`, `turnero-usuario-deshabilitado-reservable`, `a3#12`, `a6`). Enmiendas de §5: 27, 28, 35
y 40. Revisores de T3-Z: (a) seguridad/plata/concurrencia, (b) UX/copy/a11y; sus fixes van en los fixers Z-* (B10 de
(b) → C2).

**Cerrado por T3 (§23.2)**

| Slug | Sev | Bloque | Ubicación | Estado | Cierre |
|---|---|---|---|---|---|
| H-AS nadie-no-clinico-cobra | alta | B | lib/bookings.ts:1869 (`toggleBilling`) · lib/capabilities.ts:92,198 · lib/booking-collect.ts | 🟢 T3b-1k1 `ca62b11` + T3c-1c `f8b739f` + T3d-1r `7735e60` | `billing.collect` (Titular, Admin, Secretaria, Facturación) y `billing.collectOwn` (profesional, solo sus turnos) vía `canCollectCopago`; obra social con `billing.manage`; sin `hasFullAccess`. Un cobro por turno con medio (`setBookingCopagoPaid`, `CopagoMarkInput`); re-marcar corrige solo el medio (audit `booking.copago_method_change`); turno pagado por MP → «Este turno se pagó por Mercado Pago: el cobro no se cambia a mano.» (`lib/booking-collect.ts:50`). Drawer, /sala, Facturación y la ficha cobran |
| H-AS delicado-en-tenant-admin | alta | B | lib/capabilities.ts:112,131-140 · lib/authz.ts:150 · lib/invitations.ts · lib/tenant-settings.ts · lib/practitioner-public.ts · lib/conditions.ts | 🟢 T3c-1t `e267d2a` + T3d-1g `2fbb471` | `tenant.sensitive` (Titular; quien tenga Configuración salvo Secretaria y Facturación: corte de staff `STAFF_ROLES`). Turnero, directorio, «quién ve la HC», datos del consultorio, equipo, diagnósticos propios y terminar soporte pasan a `requireTenantSensitive`. Configuración esconde lo delicado por capability, no por rol |
| H-AS sin-gate-diagnosticos-planes-os | media | B | lib/conditions.ts:58 · lib/catalog.ts:292 | 🟢 T3c-1t + T3c-1b `287ce14` | Diagnósticos propios con `tenant.sensitive`; `proposePayerPlan` con `patients.editAdmin` o `clinical.read` |
| H-AS updatePatient-borra-notas | alta | B | lib/patients.ts (`updatePatient`) · components/patients/edit-patient-drawer.tsx | 🟢 T3c-1b + T3d-1u `bae6c00` | Rama `admin` con lista cerrada `.strict()`; cualquier clave clínica → rechazo sin escribir («Las notas y el diagnóstico los edita el profesional a cargo.»); el drawer en modo admin no manda `notes`/`diagnosis*` |
| H-AS check-medio-refunded | media | B | prisma/migrations/20261020120000_agenda_secretaria_config | 🟢 T3b-1m `12bb08b` | CHECK `Booking_copago_method_check`: medio ⇒ `PAID` o `REFUNDED` (el webhook de MP de T5 no rompe) |
| H-AS soporte-sin-cierre | media | B | lib/support-session-tenant{,-internal}.ts | 🟢 T3c-1s `0914a9b` + T3d-1g | Canal service con `where {id, tenantId, endedAt:null}`, audit doble (ARCHITECTURE ADR-024) |
| H-AS write-paths-sin-reservable | media | B | lib/services.ts:88,180 · lib/practitioner-services.ts:52,138 · lib/practitioner-schedule.ts · lib/practitioner-payers.ts · lib/patients.ts | 🟢 T3c-1s | Validan profesional reservable (`bookablePractitionerWhere` con `user.disabledAt`, `lib/practitioner-scope.ts:21`) |
| H-AS cupo-por-servicio | media | B | lib/booking-cap-lock.ts:295,347 · lib/bookings-core.ts:301,335 · lib/availability/interval-cap.ts | 🟢 T3b-2k `73909c4` + T3c-2e `68c35d6` + T3c-2l `9b39fc6` + T3d-2w `b8503c9` | Tope «N turnos cada X min» de cualquier servicio con la clave `kinesoft:phour:` (enmienda §5.28/§5.40); `countAgendaOccupancy` con 0 sentencias nuevas, `countCapacityOverlaps` byte a byte igual (§5); `RescheduleForce` suma `allowIntervalCap`. UI de aviso/sobreturno en T3e-2u1 `e815e45` y 2u2 `7c06642`; configuración en T3e-2c `698d020`. **CF (ADR-032):** el cupo sigue siendo por servicio, pero desde M20 un profesional con `allowParallelServices = false` (el default) **no** atiende otro servicio a la vez: el staff avisa y deja forzar como sobreturno, el turnero no lo ofrece; lock `kinesoft:pday:` (C2 1d) |
| H-AS filas-15-a-60 | media | B | lib/agenda-utils.ts · components/agenda/views/week-grid-view.tsx | 🟢 T3d-2g `bdee4e1` | `normalizeSlotMinutes`/`effectiveRowMinutes`; el zoom por usuario cambia la grilla solo si lo eligió (`zoomSet`) |
| H-AS bundle-agenda-178 | media | PF | /agenda | 🟢 T3a `fd5e6af` `a880ffa` `a2c84af` (meta) | KPIs, diálogo del candado, roles e `INSTANT_CLASS_LABEL` fuera del first load; guard `tests/unit/agenda-first-load-guard.test.ts`. Meta ≤173,1 tras T3a y ≤174,5 al cierre: el número final lo da el gate de T3-Z |
| H-AS filtro-os | baja | B | lib/bookings.ts:474 · lib/patients.ts:195 · lib/patients-os-filter.ts | 🟢 T3e-2o `d25c5a7` + T3e-2p `f9be4a5` | `insurerKey` en la agenda (`null` nunca matchea y se cuenta); /pacientes por `insurerId` de la cobertura vigente (reemplaza el ILIKE) |
| H-AS toast-evolucion-sin-acceso | baja | B | components/agenda/reception/attended-note-toast.ts:15 | 🟢 T3c-1s | `attendedNoteHref` exige `patientAccess === "full"` (cierra a6 (b)) |
| H-AS modulos-a-medida | — | B (feature) | lib/tenant-modules.ts:52-58,137 · lib/tenant-entitlements-internal.ts · lib/platform-tenant-modules.ts · lib/tenant-module-deps.ts | 🟢 T3b-1k2 `3070d42` + T3c-1p `25bdcd4` | `moduleGrants`/`moduleRevokes` obligatorios; escritor único con dependencias; `tenant.modules.update` con step-up; muro «no está habilitado» (ARCHITECTURE ADR-005, enmienda T3) |
| H-AS ocupacion | — | B (feature) | app/(app)/agenda/ocupacion/* · lib/agenda-occupancy.ts | 🟢 T3e-3h `29f770d` + `4519ddb` | «Lo que pasó» (4/8/12 semanas) y «Lo que viene» (1/2/4), una sentencia, sin claves de paciente, scope por rol |

**Abiertos y para decidir**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| Hallazgo B cupo-lookback-240 | media | **C1** | lib/availability/types.ts:95 (`BOOKING_LOOKBACK_MIN = 480`) | 🟢 PV HD-13 `501e5e2` | Lookback 240 → 480 (= tope de `Service.durationMin`) en loader, cupo y solape del paciente; oráculo sin editar (enmienda §5.27, «Ronda PV»). Test `hd13-long-booking-lookback` |
| t3z-a1 email-autovinculo-portal | alta | B | lib/patients.ts (`updatePatientImpl`, rama admin) | ⚪ revertido por decisión de Martin 19-oct (T3-Y) | T3-Z `9f0c8f3` rechazaba en la rama admin cambiar o vaciar el email de una ficha **sin** portal vinculado (el auto-vínculo del portal es por email). Martin (19-oct, plan §24.17): «Justamente es labor de la secretaria poder cargar y modificar emails». T3-Y lo revierte: la rama admin vuelve a la lista cerrada `PatientAdminUpdate` con email (normalizado), sin `PATIENT_EMAIL_LOCKED_COPY` ni `portalLinked`; el drawer lo deja editable. La red es PD-15: el auto-vínculo exige email **verificado** y **exactamente una** ficha (`linkPortalPatientOnCallback`, lib/portal-link-internal.ts) |
| t3z-m2 compartir-reasignar-con-admin | media | B | lib/patients.ts (`requireShareAuthority`, `assignPatientToPractitioner`) | 🟢 fix T3-Z `9f0c8f3` (default, confirma Martin) | Compartir y reasignar pacientes colgaban de `tenant.admin`: una Secretaria con Configuración decidía quién ve la HC de un paciente. Default: `tenant.sensitive`; `createPatient` con `assignTo` sigue igual |
| t3z-m1 export-csv-contactos | media | C1 | lib/patients-export-internal.ts:39-75,89 | 🟢 `9f0c8f3` | El CSV de la Secretaria traía email/teléfono de las filas `admin` y el audit `basicCount` no las contaba. Fix: contactos solo con `full` o `patients.editAdmin` (Facturación sin contactos) y audit con `adminCount` |
| invite-admin-sin-step-up | media | C0 | lib/invitations.ts:183 (`createInvitationImpl`) vs :282 (`changeMemberRole`) | ⚪ en pausa por decisión de Martin (19-oct, plan §24.17: el step-up al invitar un Admin no se agrega; la 2FA sigue a elección App o email) | Pasar a alguien a Administrador/a pide step-up (PL-Z a2#7), pero **invitar** directamente como ADMIN no. Con T3 el ADMIN trae «Planes y pagos» (decisión 2), así que una sesión robada del Titular invita una cuenta propia como ADMIN sin código. Recomendado: `requireStepUp` en `createInvitation` con rol ADMIN |
| contacto-sin-audit | baja | C1 | lib/patients.ts (`updatePatient`, ramas full y admin) | ⚪ aceptado por Martin (19-oct, §24.17: «Ediciones de contacto sin audit: OK») | Las ediciones de contacto y DNI no dejan audit (igual que la rama full desde PL-A). Ahora la Secretaria también edita: recomendado auditar `patient.contact_update` con los nombres de campo, sin valores |
| os-texto-libre-es-particular | baja | C2 | lib/bookings.ts:474 · lib/patients.ts:195 | 🟡 por diseño | Una cobertura de texto libre sin vincular (`insurerId` null) cae en «Particular» en los dos filtros, igual que cobra (`resolveBookingCopagoCents`). Se arregla vinculando la cobertura; si molesta, un ítem «Sin vincular» en el filtro |
| t3z-b4 plan-sin-clave-de-hora | baja | B (riesgo aceptado) | lib/plans-engine-internal.ts · lib/booking-cap-lock.ts | 🟡 aceptado | Planes no toman `kinesoft:phour:` (el tope es aviso, precedente SR-D3): un turno de plan y uno del turnero concurrentes en el mismo intervalo pueden pasar el tope **duro** del turnero. Sin sentencias nuevas en Planes; se revisa si aparece en la agenda real |
| dashboard-filas-admin-basico | baja | C2 | lib/dashboard.ts:95 | 🔴 | Las filas `admin` se rotulan «Acceso básico» (copy) |
| t3z-b10 franja-del-consultorio | baja | C2 | franja de la agenda | 🔴 | Volver a «Del consultorio» (revisor (b) B10) |
| t3z-b-ux-fixes | baja | B | components/billing/* · facturacion-view · week-grid-view · occupancy-view · access-wall | 🟢 `84b53c1` `0dc1645` `37fa0ce` (B10 → C2; el profesional en el modal del drawer lo cerró T3-Y: «Se imputa a …» en los tres modales de cobro) | Revisor (b) A1-A3, M1-M9, B1-B9: Semana 15' (`WEEK_ROW_PX[15]`), deshacer cobro con `useConfirm` en Facturación, vista de cobro MP compartida, copy único de cobro, targets de 44, copy del tope y del muro |
| t3z-a-bajos | baja | B | lib/team-internal.ts:~1000 · lib/bookings-core.ts:~1755 · lib/bookings.ts:~1882 | 🟢 `c86b92d` (+1 sentencia en el cobro, techo 12) | Revisor (a) B1 (carrera de grants en `changeMemberRoleInTx`), B2 (alargar un turno no lo marca sobreturno por un intervalo ya lleno), B3 (`FOR UPDATE` del turno antes de leer el pago, serializa con el webhook) |

### Ronda T4 (19-oct): fichas clínicas (FC, M14)

Ronda 33. T4 = FC (§24 del plan, brief `wip-20/brief-t4.md`; contratos C-FC1..C-FC11), con T3-Y antes (`59b6181`) y los
commits `5d07636`..`a2d1dcd` (T4a → T4b → T4c → T4c-2 → T4d0 → T4d → T4e → T4-Z), **local, sin push**. M14
`20261021120000_fichas_clinicas` (`fc97be9`) aplicada solo en el Docker local (orden para prod en RUNBOOK «M14 en
prod»). Diseño en ARCHITECTURE ADR-025 + enmienda T4 de ADR-020; «preservar» nuevos §5.56-61 y enmienda de §5.54.
Revisores de T4-Z de solo lectura: (a) seguridad/PHI/RLS/audit/portal/respaldo (sin altos), (b) UX/a11y/mobile/copy
(capturas a 390/1024/1366). Sus fixes van en ZF1..ZF5 (`007ef3f` `0822eb3` `e0f9ecb` `a0cf925` `a2d1dcd`).

**Cerrado por T4 (§24.2 y T3-Y)**

| Slug | Sev | Bloque | Ubicación | Estado | Cierre |
|---|---|---|---|---|---|
| H-FC1 licencia-oms | alta | B | prisma/migrations/20261021120000_fichas_clinicas · lib/diagnoses-types.ts:16-17 · lib/diagnoses-import-core.ts | 🟢 FC-0 `fc97be9` + FC-1d `b528fd5` + FC-2c `4ed070a` + ZF2 `0822eb3` | `DiagnosisCode.uri` obligatoria con CHECK; snapshot con código + título + URI; atribución en el selector, el PDF, el Word y el portal (URI junto al código); `searchText` nuestro; archivo de la OMS fuera del repo (`/data/icd11/`). §5.57 |
| H-FC2 guard-portal-literal | alta | B | tests/unit/clinical-notes-guard.test.ts · tests/helpers/import-graph.ts · tests/unit/portal-documents-guard.test.ts | 🟢 FC-1e `65044d2` + FC-2h `c2fa291` | El guard literal no cambia; allow-list de módulos HC + BFS del grafo de imports; el portal lee solo `PatientDocument` con `select` sin ids de nota. §5.59 |
| H-FC3 perfil-3-tx | media | PF | lib/patient-profile-loader.ts · tests/integration/pf2-profile-budget.test.ts:63,185 | 🟢 FC-2b `c75bbee` | La tx 3 es la «clinical home» (primera página, candidatos, deep link, documento compartido por `LEFT JOIN LATERAL`): siguen 3 tx, techo de 11 sentencias en la tx 3 |
| H-FC4 bundle-dynamic-no-cuenta | media | PF | scripts/check-bundle-budget.mjs · components/patients/profile/views/hc-ssr-parts.ts | 🟢 FC-3d `3f558f1` + FC-3i1 `739ed6d` | HC estática e inicial, Resumen diferido; tarjeta y composer diferidos con SSR (ver abajo); `/pacientes/[id]` 172,2 tras T4d (tope 175) |
| H-FC5 matricula-honorifico | media | B | prisma/schema.prisma (`Practitioner.honorific`) · components/configuracion/panels/fichas-panel.tsx | 🟢 FC-0 + FC-3i `1063a41` | «Mis fichas» edita honorífico, matrícula y firma propios; `authorLicense` congelada en la ficha |
| H-FC6 sin-subida-firmada-25mb | alta | B | lib/files.ts:377,439 · lib/patient-file-upload-token.ts · lib/storage-internal.ts | 🟢 FC-2f `71eae4c` + FC-4b `a43caac` + ZF1 `e0f9ecb` | Subida firmada con token HMAC, `pending/`, magic bytes, barrido paginado; buckets nuevos. §5.61 |
| H-FC7 audit-cerrado-portal-sin-ip | media | B | lib/audit.ts · tests/unit/audit-guard.test.ts | 🟢 FC-1b2 `69029a2` + FC-2i `209ccfc` | +3 acciones de seguridad; el portal pasa ip/ua explícitos; la descarga del portal se audita sobre el paciente (aparece en Actividad) |
| H-FC8 deadlock-compartir-anular | alta | B | lib/patient-documents-internal.ts:151-159 · tests/integration/fichas-m14.test.ts | 🟢 FC-2d `2f516d8` | Orden nota → documentos en los dos caminos; test de dos conexiones con `pg_locks`. §5.58 |
| H-FC9 build-migra-prod | alta | ops | scripts/vercel-build.mjs:29-34 | 🟢 por procedimiento | Sin spike en Vercel; `db:prod:deploy` antes del push (RUNBOOK «M14 en prod») |
| H-FC10 diagnosis-ya-existe | baja | B | lib/diagnoses-*.ts · lib/tenant-export-logic.ts | 🟢 FC-2c + FC-2i `be59ec9` | Prefijo plural `lib/diagnoses-*`; export `tenantDiagnoses`, con fichas y documentos |
| H-FC11 adr-024-usado | — | docs | .docs/ARCHITECTURE.md | 🟢 FC-ZD | FC = ADR-025; MPS → siguiente libre; AUDIT §5.56-61 |
| H-FC12 orden-m18-viejo | — | docs | .docs/ROADMAP.md · .docs/MIGRACIONES-RUNBOOK.md | 🟢 FC-ZD | Orden real M12 → M14 → M18 → M17 → M15/M16 |
| H-FC13 copy-falso-quien-ve-hc | media | B | components/configuracion/panels/general-panel.tsx · fichas-settings-logic.ts | 🟢 FC-3i + ZF5 `007ef3f` | «El Titular y los administradores que atienden ven…; si no atienden, no la ven»; error del radio con su propio estado |
| H-FC14 compartir-doble-sentido | baja | B | share-patient-button.tsx · hero.tsx | 🟢 FC-3h2 `ef42749` | «Compartir con un profesional» ≠ «Compartir con el paciente» |
| H-FC15 drawer-en-first-load | baja | PF | hero.tsx · tests/unit/render/pf1-shell.test.tsx | 🟢 FC-3d | Drawer de ficha y `ArchivePatientDialog` dinámicos |
| fc3h1 ficha-doble-sentido | baja | B | hero.tsx:247 · new-patient-drawer.tsx:84 · lib/portal-copy.ts · portal/vincular | 🟢 ZF5 `007ef3f` + ZF2 `0822eb3` | «Datos administrativos», «Cargar paciente», «tu cuenta con el consultorio», «Paciente: {name}» (revisor (b) A4 y «Perfil y copy») |
| T3-Y secretaria-email + cobro-imputa | alta | B | lib/patients.ts · components/billing/* | 🟢 T3-Y `59b6181` | Decisiones del 19-oct (§24.17): la Secretaria carga y cambia emails (revierte t3z-a1) y el modal de cobro dice a quién se imputa |
| t4z-a M-2 / B-2 / B-3 / B-4 / B-6 | media/baja | B | lib/patient-documents.ts:137-139,172,333,372 · lib/files.ts:351,412 · lib/storage-internal.ts:322-326 · scripts/diagnosis-import.ts:238-240 | 🟢 ZF1 `e0f9ecb` | Rate limit al compartir y al pedir subida; barrido de `pending/` paginado; freno al retiro masivo de CIE-11; el replay después de anular responde `voided` |
| t4z-a B-1 | baja | B | lib/hc-pdf/render-internal.tsx · lib/hc-docx-internal.ts · components/hc/hc-printable-view.tsx | 🟢 ZF2 `0822eb3` | URI CIE-11 junto al código |
| t4z-b A1-A4 + medias/bajas | alta/media | B | composer, tarjeta, menús, portal, Archivos, Configuración | 🟢 ZF2..ZF5 | Composer compacto a 768 de alto (ZF3); compartir honesto sin portal ni email (ZF4); errores de descarga del portal sin página en blanco (ZF2); menús con foco y targets de 44; copy «ficha» sin doble sentido (ZF5) |
| hidratacion-hero | media | PF | components/patients/profile/hero.tsx:480-486 | 🟢 FC-4i `966463b` | La hora del hero con reloj de 12 h daba «p. m.» con distinto espacio en Node y Chrome → React #425/#422 en cada carga del perfil (se descartaba el SSR). `hourCycle: "h23"` |

**Abiertos y para decidir** (★ = default aplicado, lo confirma Martin)

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| t4z-a M-1 ★ anular-enmienda-revoca | media | B | lib/clinical-notes.ts:460-496 | 🟢 fix ZF1 `e0f9ecb` · **confirmado por Martin 22-oct** (+ aviso al paciente, T4-Y `6f56c03`) | Anular una ENMIENDA dejaba vivo el documento de la raíz (el paciente seguía viendo la enmienda anulada). Default: revocar también (`NOTE_VOIDED`, `FOR NO KEY UPDATE` sobre la raíz) y avisarlo en el diálogo de anular. Enmienda el Anexo C del brief (ADR-020 enmienda T4). Si Martin prefiere que no, se saca el bloque y vuelve la línea del contrato |
| t4z-a M-3 ★ email-enmascarado | media | B | lib/patient-documents.ts:109-127 · components/fichas/share-ficha-dialog.tsx:65 | 🟢 fix ZF4 `a0cf925` · **confirmado por Martin 22-oct** | El diálogo de compartir muestra el email **enmascarado** de la cuenta del portal vinculada (`j***@gmail.com`, `maskEmail`) antes de confirmar; el email completo nunca viaja al cliente |
| t4z-rate-limits-nuevos | baja | B | lib/patient-documents.ts:137-139 · lib/files.ts:351 · rutas de descarga | 🟡 defaults | Compartir 30/10 min por usuario; aviso 3/h por paciente (pasado el tope comparte sin mail, `skipped`); pedir subida 60/10 min; ficha 60/10 min; HC completa 5/10 min; PDF del portal 30/10 min por IP. Revisar con uso real |
| t4z-a B-5 cola-de-render | baja | PF | lib/hc-pdf/render-internal.tsx (renders serializados por proceso + `freshFonts()`) | 🔴 a medir | Sin código: medir en Vercel (`gru1`, frío y en caliente, HC de 300 fichas: 6-7 s local) en el checklist final (EXTERNAL-CONFIG §0.11) |
| t4z-fallbacks-zf4 | baja | B | components/fichas/diagnosis-field.tsx:32 · diagnosis-picker.tsx:48 · hc-editor-field.tsx:51 · ficha-form.tsx:69 | 🔴 limpieza | Copy con fallback `// handoff ZF4` (`favorite`, `overBy`, `amendOf`, `addExtras`): pasarlos a `fichas-copy.ts` y borrar los fallbacks en la próxima tanda que toque esos archivos |
| t4-composer-diferido-ssr | — | PF | components/patients/profile/views/hc-ssr-parts.ts | 🟢 confirmado por Martin 22-oct | El composer también quedó diferido con SSR + precarga (más allá del fallback de §24.9, que era solo la timeline). El budget no lo cuenta: JS total antes de interactuar ~190 kB en `/pacientes/[id]` |
| t4-agenda-171 | — | PF | /agenda | 🟢 FC-4i `966463b` | `/agenda` 171,3 (tope ≤ cierre de T3, +0), con el shim `note-editor-drawer` borrado; el número final es el del gate FC-ZG |
| fc3c enmienda-con-cie11-retirado | baja | C1 | lib/clinical-notes.ts (enmendar) · components/fichas/ficha-form.tsx | 🔴 abierto | `DiagnosisSnapshot` no dice si el código se retiró después: una enmienda que precarga un CIE-11 retirado se rechaza con `DIAGNOSIS_COPY.retired` y hay que quitar el chip a mano. Recomendado: `retired` por diagnóstico en el DTO de lectura. Solo pasa después de un re-import que retire códigos |
| fc2h pdf-respaldo-sin-logo | baja | B | lib/portal-documents-internal.ts | 🟡 default para Martin | Si falta el PDF guardado, el portal re-renderiza desde la foto, sin logo ni firma escaneada |
| t4z-a compartir-automatico-a6 | — | C0 | — | 🟢 superado por BC2 (no hace falta: la ficha es de quien atiende) | a6 (a), compartir automático al atender, sigue en C0 (la (b) la cerró T3c-1s) |

**Incidente de FC-4i (19-oct).** Durante la integración se corrió un `next build` + E2E en una **copia del árbol que
tenía el `.env`**. Next inlineó `NEXT_PUBLIC_SUPABASE_URL` del `.env` (que puede ser PROD) y el E2E hizo **un intento de
login de un usuario de prueba inexistente** contra ese Supabase. Supabase lo rechazó: **sin lecturas ni escrituras** de
datos, sin cuentas creadas. Regla nueva en las reglas de sesión (`wip-20/t4-common.md` «Regla nueva») y en TESTING:
**nunca** `next build`/`next start`/E2E en una copia del árbol que tenga `.env` o `.env.prod.local`. Las copias
aisladas se hacen con `rsync --exclude '.env*'` y los builds de medición, con las variables del E2E/fake. El gate
oficial usa los scripts npm.

### Ronda T5 (22-oct): cobros online (TP, M18) · Hallazgos de T5-Z

Ronda 34. T5 = TP (§25 del plan, brief `wip-20/brief-t5.md`; contratos C-TP1..C-TP14), con T4-Y antes (`6f56c03`) y los
commits `a31337c`..`92c600c` (T5a → T5b → T5c → T5d → T5e → T5f → T5-Z), **local, sin push**. M18
`20261022120000_turnero_cobros_mp` (`0a8e551`) aplicada solo en el Docker local (orden para prod en RUNBOOK «M18 en
prod»). Diseño en ARCHITECTURE ADR-026; «preservar» nuevos §5.62-68 y enmienda de §5.4. Revisores de T5-Z de solo
lectura: TP-ZA (plata, secretos, webhook, RLS, concurrencia, fuga del simulador) y TP-ZB (UX, a11y, mobile, bundle, copy;
capturas a 390/1024/1366). Sus fixes van en TP-ZF (`92c600c`). Todo se probó contra el **Mercado Pago falso**: nada
contra Mercado Pago real ni contra prod.

**Cerrado por T5:** `turnero-mp-cuenta-plataforma` / H-TP1 y `webhook-pago-sin-operadores` (filas de arriba); T4-Y
(`6f56c03`: anular una ficha compartida, raíz o enmienda, le avisa al paciente por mail sin título ni motivo y comparte el
tope de 3/h por paciente con compartir, `PATIENT_NOTIFY_RATE_LIMIT`).

**Arreglado en T5-Z (TP-ZF `92c600c`)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| t5z M1 ingresos-sena-reintegrada | media | lib/dashboard.ts:803 · tests/integration/tp2r-revenue-online.test.ts | 🟢 TP-ZF | Una seña reintegrada después del cobro a mano dejaba de restarse y el manual sumaba el copago entero. Enmienda de C-TP11 (abajo) |
| t5z M2 cobrar-a-mano-anula-turnero | media | lib/bookings.ts:2012-2033 · lib/payment-links-internal.ts:52 | 🟢 TP-ZF | Marcar «Pagado» anulaba los links pero dejaba vivo el cobro del TURNERO (OPTIONAL «Pagar ahora») → el paciente podía pagar dos veces. Enmienda de C-TP10 |
| t5z M3 cancelar-anula-cobros | media | lib/bookings.ts · lib/mp-connect/cron-internal.ts | 🟢 TP-ZF | Cancelar / Ausente (drawer y Sala) anula en la misma tx los ACTIVE LINK y TURNERO (`booking_cancelled`); el cron anula también los TURNERO de turnos CANCELLED/NO_SHOW |
| t5z B1 duplicado-tras-reintegro | baja | lib/online-charge-logic.ts · lib/mp-connect/consume.ts | 🟢 TP-ZF | Un pago nuevo después de un reintegro se trata como «Pago duplicado», no revive el cobro |
| t5z B2 cas-link-exige-active | baja | lib/payment-links-internal.ts | 🟢 TP-ZF | El CAS de anular / reenviar el link exige `status = ACTIVE` |
| t5z B3 sena-authorized-sostiene-hold | baja | lib/public-booking-charge-internal.ts · lib/online-charge-logic.ts | 🟢 TP-ZF | Una seña AUTHORIZED sostiene el hold del turnero (no se libera el horario con un pago en proceso) |
| t5z B5 carrera-refresh-reauth | baja | lib/mp-connect/accounts-internal.ts:381,441 · cron-internal.ts:82 | 🟢 TP-ZF | Un refresh que ganó otro no marca REAUTH; `restoreActiveAfterRefresh` |
| t5z B6 idempotency-key-100 | baja | lib/payment-links-types.ts | 🟢 TP-ZF | `idempotencyKey` ≤ 100 caracteres en el schema |
| t5z A1 turnero-avisa-sin-cobro | alta | components/booking/public-booking-wizard.tsx · wizard/payment-choice.tsx · lib/public-wizard-state.ts · components/configuracion/panels/online-payments-panel.tsx | 🟢 TP-ZF | El turnero prometía un cobro que el server no hacía (monto cotizado ≠ cobrado, p. ej. Particular en $ 0): ahora avisa en el resultado; Configuración avisa «Particular en $ 0» |
| t5z UI cobros-off / red / a11y / copy | media/baja | app/(app)/cobros/page.tsx · cobros-client.tsx · my-mp-panel.tsx · clinic-mp-account-card.tsx · profile-menu.tsx · desk-actions.tsx · payment-link-share.tsx | 🟢 TP-ZF | `/cobros` con `MP_CONNECT_MODE=off` redirige; errores de red con aviso y «Reintentar»; foco, nombres accesibles y regiones en vivo; copy |

**Pendiente (para Martin o Bloque C)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| t5z B4 authorized-sin-vencimiento | baja | C | lib/platform-system-logic.ts:67,98 | 🟢 PEND-b `2a05d51` | Plataforma → Sistema lista los AUTHORIZED con más de 7 días desde `expiresAt` (tope 20). El cobro sigue sin vencer solo (a propósito: hay un pago en proceso) |
| t5z facturacion-percibido-de-mas | media | C | components/planes/plan-booking-groups.ts:220-223 · lib/patients-profile-internal.ts:342 | 🟢 PEND-b `2a05d51` | `refundedDepositAfterCollectCents` con el mismo criterio que el LATERAL de `manualNet` (C-TP11) |
| t5z cancelled-authorized-aprobado | baja | C | lib/online-charge-logic.ts (`bookingEffectFor`) · lib/booking-copago-internal.ts | 🟢 CF4 MPW (D-CF4-8) | Un turno CANCELLED con copago AUTHORIZED que después se aprobaba quedaba AUTHORIZED. Ahora, turno muerto + cobro completo → `mark-paid` (PAID · Mercado Pago, sin reactivar el turno); seña AUTHORIZED → `revert-authorized` («Por cobrar»); sigue el aviso «Pago de un turno cancelado… reintegralo». `[CF4-MPW6..8]` |
| t5z particular-en-cero-cotiza | media | T5 (enmienda C-TP8) | lib/public-booking-types.ts:97,116 · lib/public-booking.ts:268 | 🟢 PEND-a `6249d2c` (default §26.1 #5) | El wizard cotiza con `particularCopagoCents`; con obra social dice «El monto final depende de tu cobertura» |
| t5z tenant-modules-3-chunks | baja | C (PF) | `/agenda` | 🔴 abierto | `tenant-modules-context` queda duplicado en 3 chunks de `/agenda` |
| t5z copy-no-la-cierres | baja | C | components/booking/booking-result.tsx | 🟢 WA-U4 `4c00f08` | La frase salió (la sacó WA-U4, no PEND-b como decía el plan) |
| tp3j dev-pelado-supabase-env | **alta** | OPS | package.json:6-9 · scripts/dev-safe.mjs:8,25-28 | 🟢 INF-DEV `be68e16` + ZF1 `98cdd36` | `npm run dev` se niega a arrancar si el Supabase **o la base** efectivos no son locales (o el ref es `PROD_SUPABASE_REF`), salvo `ALLOW_DEV_REMOTE_SUPABASE=1` / `ALLOW_DEV_REMOTE_DB=1`; no imprime valores. Comando diario: `npm run dev:local` (= `dev:mpfake` = `dev:wafake`, con los simuladores) |
| t5-bundle-agenda-sala | — | PF | /agenda · /sala | 🔀 T6/T7 | Rigió el default «tope = lo medido» (§26.1 #5). Lo reemplaza `t6t7-bundle-rebase` (Ronda T6/T7) |
| t5-s3-s5 sandbox | — | T5 (final) | lib/mp-connect/consume.ts · scripts/diagnose-mp-connect.ts | 🔴 al final | S3 (¿el pago con token de vendedor llega firmado con nuestro secreto?) decide `MP_CONNECT_WEBHOOK_SIGNATURE`; S5 (¿MP también notifica la URL del panel sin `acct`?) decide un pre-despacho por `user_id`. Sandbox con túnel, lo corre Martin ([EXTERNAL-CONFIG §0.12](EXTERNAL-CONFIG.md)) |
| t5-csp-com-ar | baja | **T7** | next.config.mjs:43-47 | 🟢 TV-1c `20cb351` | `MP_FRAME` suma `https://*.mercadopago.com.ar` en el Report-Only (frame-src y form-action) |
| t5-secret-box-rotate-cabecera | — | docs | lib/secret-box-rotate-internal.ts (cabecera) | 🔴 limpieza | Dice «el cliente Prisma de T5a no la conoce»: ya la conoce (M18 generada). Corregir en la próxima sesión que toque el archivo |
| t5-bajos-c | baja | C | varios | 🔴 abierto (cuatro cerrados) | ~~`notifyTenantOwners` no filtra `disabledAt`~~ (🟢 PV HD-12: solo miembros activos y aceptados); ~~`deleteTenantDeep` rama `foreignPrograms` no limpia `OnlineCharge`~~ (🟢 CF4 MPW, `[CF4-MPW9]`); `casUpdate` usa `CURRENT_TIMESTAMP` en columna sin zona; ~~saldo P7 de planes no cuenta la seña~~ (🟢 CF5a, D-CF5-14) y `patientBillableCountInTx` todavía no la cuenta; ~~Esc cierra los dos drawers a la vez~~ (🟢 CF5a ZF2, pila de drawers); Semana mobile sin badge; `actorCapsInTx` duplicado en `lib/payment-links.ts` (mover a un módulo de capabilities); `X-Robots-Tag`/`Cache-Control` explícitos para `/pagar`; `data.id` alfanumérico en minúsculas en el manifiesto de firma (hoy ids numéricos); `setBookingCopagoPaid` no devuelve `copagoCollectedById`; REFUNDED legado ofrece «Comprobante» vacío |

**Enmiendas de contrato (T5-Z, texto literal; mandan sobre el Anexo B del brief)**

- **C-TP10**: «`liveLinkIds` = cobros ACTIVE del turno con `origin = 'LINK'`, más `origin = 'TURNERO'` cuando el turno
  (leído sobre la fila ya bloqueada) no está PENDING; misma sentencia (CTE `k."turneroToo"`). Marcar →
  `cancelLiveLinksForBookingInTx(..., includeTurnero)` → CANCELLED(`collected`). Cancelar / Ausente (drawer y Sala) → los
  ACTIVE LINK y TURNERO → CANCELLED(`booking_cancelled`) en la misma tx (+1 sentencia solo en esa transición);
  `expirePreferencesBestEffort` después del commit. El cron anula también los TURNERO ACTIVE de turnos
  CANCELLED/NO_SHOW.»
- **C-TP11**: en el LATERAL de `manualNet`,
  `AND (c."status" = 'PAID' OR (c."status" = 'REFUNDED' AND c."refundedAt" > b."copagoPaidAt")) AND c."settledAt" <= b."copagoPaidAt"`
  — «una seña reintegrada después del cobro a mano se sigue restando del manual: la recepción cobró solo el resto».

**Decisiones con default de T5 que siguen abiertas** (las lista [decisiones pendientes](plannings-claude/decisiones-pendientes-18-oct.md) §13): con `MP_CONNECT_MODE=off` se esconden «Cobros»,
«Mi Mercado Pago» y «Cobros online»; el profesional BASIC ve los cobros online de su propio turno; delegar la cuenta del
consultorio no pide step-up (desconectar sí); «Cobros» en el nav solo con `billing.collect`. El tope de bundle y
Particular en $ 0 se cerraron con el default de §26.1 #5 (ver «Ronda T6/T7»).

### Ronda T6/T7 (22/23-oct): TV (M17), WhatsApp (M15) y suscripción con Mercado Pago (M16)

Ronda 35. Plan §26 (brief `wip-20/brief-t6t7.md`; olas X0-X9), commits `b019d7c` (MIG) .. `609da3c` (ZF3), **local, sin
push**. M17, M15 y M16 aplicadas solo en el Docker local, en ese orden (después de M12, M14 y M18); orden para prod en
[PUSH-DIA](historico/PUSH-DIA.md) y el RUNBOOK. Diseño en ARCHITECTURE ADR-027 (MPS), ADR-028 (TV) y ADR-029 (WA), más ADR-016
enmendado; «preservar» nuevos §5.69-81 y enmienda de §5.4. Revisores de solo lectura: **ZA** (seguridad, plata, PHI,
webhooks, simuladores, RLS) y **ZB** (UX, a11y, mobile, bundle, copy, routing por plan); fixers ZF1 (MPS + `dev`),
ZF2 (WA) y ZF3 (UI). Todo contra simuladores: nada contra Meta, Mercado Pago, una TV real ni prod.

**Cerrado por T6/T7:** H-YT, `t5-csp-com-ar`, `sala-tv-y-campana`, `tp3j dev-pelado-supabase-env` y los pendientes de T5
B4, `facturacion-percibido-de-mas`, `particular-en-cero-cotiza` y `copy-no-la-cierres` (filas de arriba, con su commit).
`vx-guard-module-segment` ya estaba resuelto desde PF1.0-a (se podó la fila). También:
- MIG, hallazgo A: tres CHECKs de los Anexos pasaban con NULL (`breakdown`, `proration`, `refs seriesCount`); se
  corrigieron con `IS NOT NULL` antes de aplicar.
- WA-P3/WA-S1, hallazgo 1: Meta exige `example.header_handle` para la plantilla con header DOCUMENT. Resuelto con
  `uploadHeaderSample` (Resumable Upload, `lib/whatsapp/graph.ts:405`) en WA-S6 `69c87f5`.
- X5 `84a05e2`: el turnero no revierte una BAJA de WhatsApp.

**Arreglado en el cierre (ZF1 `98cdd36`, ZF2 `6c8b370` + `bfb831d`, ZF3 `609da3c`)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| zf1 reanchor-desbloquea-debito | alta | lib/saas-reanchor-internal.ts:17 · lib/platform-billing.ts:827 | 🟢 ZF1 | Re-anclar ponía `autoDebitAllowed = true` y lo contaba para «ya anclada»: desbloqueaba un débito que Plataforma bloqueó. Ahora no lo toca; el script imprime el valor |
| zf1 void-waive-credito-de-mas | alta | lib/saas-billing-internal.ts:880 | 🟢 ZF1 | Las copias de ajustes al anular/perdonar salían sin `splitFromId`: un WAIVE posterior devolvía el crédito entero (saldo a favor de más) |
| zf1 reactivar-doble-cobro | media | lib/saas-billing-schedule-internal.ts:524 | 🟢 ZF1 | Reactivar una baja de Plataforma a mitad de un período pago cobraba otra vez esos días: se factura desde hoy o desde el fin del último período cobrado |
| zf1 autorizacion-tardia | media | lib/saas-billing-mp-internal.ts:511 | 🟢 ZF1 | Un preapproval autorizado después de bloquear el débito o de la baja ya no se promueve: se limpia y se cancela en MP |
| zf1 preapproval-pendiente | media | lib/saas-billing-mp.ts:174,240 · lib/saas-mp-sync-internal.ts:597,702 | 🟢 ZF1 + ZF3 | «Cancelar» de la banda «Falta autorizar…» cancela el pendiente en MP (`cancelPendingAutoDebit`); elegir otro método lo abandona |
| zf1 debito-monto | media | lib/saas-mp-sync-internal.ts:210,257 | 🟢 ZF1 | El saldo a favor se descuenta solo después de la deuda vieja; los días de reintento (5..) el débito es el saldo del cargo del 4, no la base |
| zf1 mail-debito-rechazado | baja | lib/saas-billing-mp-internal.ts:328 · lib/saas-billing-mail-internal.ts:82 | 🟢 ZF1 | Un mail por preapproval y período (no por intento) y con `effectiveOn`: sin la fecha la plantilla no se armaba |
| zf1 cancel-pending-plan-unico | baja | lib/saas-billing-schedule-internal.ts:411-415 | 🟢 ZF1 | `cancelPendingPlanInTx` en un solo lugar (estaba duplicado en `saas-billing-mp` y `platform-billing`) |
| zf1 logs-sin-mensaje | baja | lib/saas-mp-sync-internal.ts:28 | 🟢 ZF1 | Los logs llevan el `name` del error, nunca el mensaje (puede traer la URL de conexión) |
| zf1 dev-db-remota | alta | scripts/dev-safe.mjs:25-28 | 🟢 ZF1 | `npm run dev` también frena con `DATABASE_URL`/`DIRECT_URL` no locales (`ALLOW_DEV_REMOTE_DB=1`, override aparte) |
| zf2 webhook-wa-500 | media | app/api/webhooks/whatsapp/route.ts:21,83 · lib/whatsapp/webhook-internal.ts:25,60 | 🟢 ZF2 | Un error de base procesando `messages` respondía 200 y se perdía la respuesta del paciente. Ahora 500 y Meta reintenta (el claim del `wamid` va en la misma tx: sin duplicados) |
| zf2 turnero-pisa-consentimiento | alta | lib/public-booking-wa-consent.ts:39 · lib/public-booking.ts:968,1047 | 🟢 ZF2 | Un anónimo con el DNI de otro pisaba `waPhoneE164` y el consentimiento de esa ficha. Ahora solo se ancla en una ficha nueva o con el mismo celular; si no, `not_saved` |
| zf2 regla-wa-activo | media | lib/whatsapp/active-internal.ts:29-45 | 🟢 ZF2 | La regla estaba triplicada y el turnero prometía avisos con los dos automáticos apagados. Una sola, con `channel` / `notices` |
| zf2 baja-por-destinatario | baja | lib/whatsapp/outbox-internal.ts:625 · lib/whatsapp/reply-internal.ts:399 | 🟢 ZF2 | La BAJA cancela lo encolado por `cancelQueuedInTx` con alcance por destinatario (escritor único) |
| zf2 cron-sin-bajas | baja | lib/whatsapp/reminders-internal.ts:219 | 🟢 ZF2 | El cron no manda recordatorios de un consultorio con la suscripción CANCELLED |
| zf2 portal-consentimiento | baja | app/(portal)/portal/c/[slug]/cuenta/page.tsx | 🟢 ZF2 `bfb831d` | El portal ofrece el consentimiento con la cuenta activa aunque los avisos automáticos estén apagados (vale para documentos y avisos manuales) |
| zf2 phone-e164-en-turnero | baja | lib/public-booking-wa-consent.ts | 🟢 ZF2 | `decideTurneroWaConsent` pasó a un módulo server: el normalizador de celulares salió del first load del turnero |
| zf3 transferencia-sin-datos | alta | lib/saas-billing-view.ts:396 | 🟢 ZF3 | Sin `SAAS_BILLING_TRANSFER_INFO` no se ofrece «Transferencia» como método |
| zf3 ui-copy-a11y | media/baja | components/tv/* · components/configuracion/panels/{billing-subscription-section,whatsapp-panel}.tsx · components/portal/whatsapp-consent-card.tsx · components/landing/faq.tsx · lib/whatsapp/copy.ts | 🟢 ZF3 | TV legible a distancia; objetivos de 44 px; avisos con `role="status"`; URL de vuelta de MP limpia con `router.replace` (`billing-subscription-section.tsx:125`); FAQ «¿Cómo pago?» según el modo; «Última sincronización»; turnero en 113,7 (≤ 115) |

**Pendiente (para Martin o Bloque C)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| t6t7 mail-debito-cancelado-mp | baja | C | lib/saas-billing-mp-internal.ts · lib/email/templates-billing.ts | 🟢 PV HD-11 `02d1668` | Mail propio `billing_debit_cancelled` (antes no salía nunca y la plantilla reusada decía algo falso) |
| t6t7 hook-wa-cancelled | baja | C | tests/integration/hd16-wa-cancelled.test.ts | 🟢 PV HD-16 `74c92ff` | Test de integración (con `createBooking` real) fija que un turno cancelado no manda lo encolado: el re-chequeo de `dispatch` (`eligibility` exige CONFIRMED) queda cubierto |
| t6t7-bundle-rebase | — | PF | /configuracion · /sala · /agenda | 🟡 **decide Martin** | Build seguro final: `/configuracion` **142,0** (tope 141,8), `/sala` **156,1** (155,6), `/agenda` **172,4** (172,1). El copy de WhatsApp no está en el first load; diferir «Pantallas» ahorra 0,2-0,3. Recomendado: re-basar a lo medido ([PERF «T6/T7»](PERF.md)) |
| t6t7 not-saved-privacidad | baja | — | lib/public-booking-types.ts:257-262 | 🟡 **decide Martin** | `not_saved` deja ver que ese DNI tiene ficha con otro celular o con baja. Se eligió no prometer avisos que no van a salir. Alternativa: devolver `saved` sin escribir (promete de más) |
| t6t7 debito-bloqueado-pre-m16 | media | OPS | lib/saas-reanchor-internal.ts:17-20 | 🟡 Martin | Las suscripciones de antes de M16 nacieron con `autoDebitAllowed = false` y re-anclar ya no lo cambia: se desbloquean desde Plataforma («Permitir débito») antes de prender `mp` |
| t6t7 textos-borrador | — | Martin | lib/whatsapp/templates.ts · lib/whatsapp/copy.ts · lib/whatsapp/reply-internal.ts | 🟡 **decide Martin** | Las 5 plantillas, el texto del consentimiento (`WA_CONSENT_TEXT`, Ley 25.326), las respuestas automáticas y la campana son borradores. Confirmar antes de mandar las plantillas a Meta |
| t6t7 supuestos-sin-consola | — | final | scripts/diagnose-whatsapp.ts · scripts/diagnose-mp-subscriptions.ts | 🔴 al final | Meta S1-S13 (Embedded Signup v4, firma, plantillas, estados `failed` asíncronos de 131026/131042, `wa_id` AR sin el 9) y MP S1-S10 (firma de preapproval, mínimo de débito, `billing_day`). Corren contra el simulador; el sandbox lo corre Martin |
| t6t7 spike-tv-real | — | QA | components/tv/* | 🔴 al QA | Navegadores de Smart TV sin probar. Spike después del push (Chromecast / Fire TV / Chrome `--kiosk`); si YouTube no toma los comandos, sumar `id` + `channel:"widget"` en `ytCommand` |
| t6t7 tv-spec-flaky | baja | QA | tests/e2e/tv.spec.ts:25 | 🟡 vigilar | Falló una vez en la suite completa (Server Action con id viejo / 20 s). Si vuelve: subir la constante `TV_LATENCY_MS` a 25 s |
| t6t7 duplicado-tras-timeout | baja | — | lib/whatsapp/outbox-internal.ts:441 | 🟡 aceptado | Un timeout de Graph cuyo estado no llega antes de que venza el lock (10′) se reenvía: el paciente puede recibir el aviso dos veces. Graph no deja preguntar por el `biz_opaque_callback_data` |
| t6t7 sin-precio-sin-debito | — | Martin | lib/saas-mp-sync-internal.ts | 🟡 Martin | Con `SaasPlanConfig.priceCents` en null el débito solo funciona con precio a medida (queda pausado, `no_price`). Cargar precios antes de `manual` |
| t6t7 wa-guard-fuera-de-isolation | baja | C | tests/unit/whatsapp-guard.test.ts · package.json:26 | 🔴 abierto | El guard de WhatsApp corre en la unit, no dentro de `npm run guard:isolation` |

### <a id="ronda-pv"></a>Ronda PV (27-oct): antes de vender (tickets M19, legales, inactividad, renombre y HD-1..18)

Ronda 36. Plan §27 (brief `wip-20/brief-pv.md`; olas Q0..Q5 y Z), commits `f9099b1` (Q0, M19) .. `dcec562` (ZF2),
**local, sin push**. M19 `20261027120000_support_tickets` aplicada solo en el Docker local, última del orden M12 → M14 →
M18 → M17 → M15 → M16 → M19 ([PUSH-DIA](historico/PUSH-DIA.md), [RUNBOOK «M19 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en
ARCHITECTURE ADR-030 (tickets), ADR-031 (inactividad) y «Legales y renombre»; §5.4 y §5.27 enmendados (abajo). El
relevamiento de §27.0 no encontró críticos ni altos en el código (SQL injection, cache por tenant, firmas de webhooks y
crons, `safeNext`: limpios). Revisores de solo lectura **ZA** (seguridad, plata, PHI, concurrencia, tickets, legales) y
**ZB** (UI, a11y, copy, mobile 390 / 1024×768 / 1366×768); fixers ZF1a, ZF1b y ZF2.

**Cerrado por PV (filas de arriba):** `sesion-restaurada-por-chrome` (IN, ADR-031), `gettenantprisma-dead-code` y la
mención de F-B4 (HD-17, `lib/db.ts:47`), `public-overlap-lookback-sin-uso` y «Hallazgo B cupo-lookback-240» (HD-13),
`t6t7 mail-debito-cancelado-mp` (HD-11) y `t6t7 hook-wa-cancelled` (HD-16, test). `env-service-url-heredada-local`
pasa a 🟡: `npm run dev` ya frena con `DATABASE_URL_SERVICE` remota (HD-17), los scripts sueltos no.

**Endurecimiento HD-1..18 (Q1-Q4)**

| ID | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| HD-1 superficie-rpc | media | lib/bookings.ts · lib/bookings-schemas.ts · tests/unit/server-surface-guard.test.ts | 🟢 W1a `a54a204` + Q3 `4d148c1` | `listBookingsInRange` con zod (`BookingsRangeQuery`, ≤ 62 días); `getDayCounts` e `isReminderDismissed` borradas; zod en notificaciones. Guard: todo export de `"use server"` tiene llamador o motivo en el allowlist (25 al cierre) y todo `*-internal.ts` lleva `server-only` |
| HD-2 sign-out-gotrue-caido | media | app/api/auth/sign-out/route.ts:38-53 | 🟢 IN-S `df444a2` | Con `{ error }` de `signOut()` se expiran a mano las `sb-*` y se loguea (test `hd2-sign-out`, POST real) |
| HD-3 zod-y-topes | baja | lib/patients.ts · lib/patients-profile-internal.ts · lib/exercises.ts · lib/sessions{,-schemas}.ts · lib/search.ts · lib/files.ts · lib/diagnosis.ts · lib/clinical-notes-read.ts · lib/exercise-media.ts · lib/notifications.ts · lib/dashboard.ts | 🟢 W1c `6c654da` · W1h `368f9e3` · W1a | EVA 0..10, diagnóstico, `take` de perfil y actividad, `createExercise` sin upsert masivo de `Tag` global ni slugs reservados (vinculaba el tag de disciplina), `listExercises` ≤ 1000, sesiones, `dismissReminder`, `getMonthBookingDays`, `globalSearch` (`?q=a&q=b` tiraba `/biblioteca`), archivo y descripción de `uploadPatientFile`, búsquedas de diagnóstico, timeline y media |
| HD-4 webhook-mp-body | media | app/api/webhooks/mercadopago/route.ts:18,54-57 · lib/http/capped-body.ts:13 | 🟢 W1b `4cc2018` | Body leído una vez con tope de 64 KiB → 413. Enmienda §5.4 (abajo); `mp-webhook.test.ts` sin tocar |
| HD-5 tokens-en-logs | baja | lib/client-error-report.ts:68 · lib/server-timing.ts | 🟢 W1b | `scrubTokenPaths` cubre `/invite/<t>`, `/pagar/<t>` y `?t=` / `token=` / `token_hash=` / `code=` en `PERF_TIMING` y en los beacons |
| HD-6 resend-obligatorio | media | lib/env.ts:69 | 🟢 W1g `60a0483` | `RESEND_API_KEY` + `EMAIL_FROM` en `REQUIRED_IN_PRODUCTION` (solo `VERCEL_ENV=production`). **Martin las carga antes del push o el build falla** ([PUSH-DIA](historico/PUSH-DIA.md) B) |
| HD-7 catch-mudo | baja | lib/mp-connect/account-client.ts:156 | 🟢 W1g | El `.catch(()=>{})` loguea |
| HD-8 error-boundary-raiz | baja | app/error.tsx · app/(app)/terapia-manual/loading.tsx · app/cuenta/loading.tsx | 🟢 W1i `27aefc3` | `/cuenta`, `/sin-acceso`, `/suspendido`, `/verificar-acceso`, `/elegir-consultorio` y la landing tenían solo `global-error` sin CSS |
| HD-9 perfil-publico-off | baja | app/cuenta/perfil-publico/page.tsx · components/layout/* | 🟢 IN-S + W1i | Con `DIRECTORY_MODE=off` «Mi perfil público» se oculta y la página da 404 |
| HD-10 pacientes-paginado | media | lib/patients-list-internal.ts:68,323 · lib/patients-types.ts:70 · components/patients/patients-pagination.tsx | 🟢 W2a `795fd9a` + W3a `74c92ff` | 50 por página (`?page=`), dos fases en una tx (liviana → acceso/visibilidad/orden con `groupBy`; hidratación de ≤ 50). Conserva la proyección `admin`, `?os=`, totales y el export completo. `listPatients` sigue en 10 sentencias ([PERF «PV»](PERF.md)) |
| HD-11 mail-debito-cancelado | baja | lib/email/templates-billing.ts · lib/saas-billing-mp-internal.ts · lib/saas-billing-mail-internal.ts | 🟢 W1e `02d1668` | Kind nuevo `billing_debit_cancelled` (EmailLog String, sin migración). Antes no salía nada (`billing.mp_mail_incomplete`) y la plantilla vieja decía algo falso |
| HD-12 avisos-cross-tenant | media | lib/notifications-internal.ts | 🟢 W1d `501e5e2` | Avisos a titulares/admins solo a miembros activos y aceptados. `alsoPractitionerId` iba por `findUnique` sin `tenantId` (cross-tenant bajo BYPASSRLS): cerrado |
| HD-13 lookback-480 | media | lib/availability/types.ts:95 · lib/bookings-core.ts · lib/booking-cap-lock.ts | 🟢 W1d | `BOOKING_LOOKBACK_MIN` 240 → 480 (= tope de `Service.durationMin`). Enmienda §5.27 (abajo); test `hd13-long-booking-lookback` |
| HD-14 fechas-host | baja | lib/dashboard.ts · lib/datetime-ar.ts · app/api/{agenda,pacientes}/export/route.ts · lib/patients-list-logic.ts | 🟢 W1f `a9487d7` + W2a | Semana ISO del dashboard, edad y última visita, nombres de export en hora AR |
| HD-15 centavos | baja | lib/format.ts:97 | 🟢 W1f | `formatARS` muestra centavos solo si no son cero ($ 1.500,50; proporcionales de MPS $ 27.096,77) |
| HD-16 wa-cancelado | baja | tests/integration/hd16-wa-cancelled.test.ts | 🟢 W3a | Fija que un turno cancelado no manda el WhatsApp encolado (`createBooking` real) |
| HD-17 limpieza | baja | lib/db.ts:47 · lib/plan-catalog.ts · lib/capabilities.ts · scripts/dev-safe.mjs:31-41 · tests/helpers/query-counter.ts | 🟢 W1g | Borrados `getTenantPrisma`, legado de `plan-catalog` e `isTenantAdminRole`; `dev-safe` frena `DATABASE_URL_SERVICE` remota; `query-counter` falla cerrado |
| HD-18 landing-login | baja | components/landing/{pricing,features}.tsx · components/auth/product-panel.tsx · app/page.tsx | 🟢 W1j `69560ba` | Tarjetas parejas, mock del login sin cortes; tiles de cobros con MP y de la pantalla solo con su flag; WhatsApp no se menciona |

**Revisores (ZA / ZB) → fixers ZF1a `0f6ddc7`, ZF1b `01586fa`, ZF2 `dcec562`**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| za M1 alta-asistida-sin-legales | media | lib/platform-provisioning-schemas.ts:148 · app/aceptar-terminos/page.tsx · lib/legal-accept-action.ts:32 | 🟢 ZF1a + LG-G | El titular creado en el alta de Plataforma pasa por `/reset` → `/aceptar-terminos` → `/dashboard` (`via: "platform_activation"`) |
| za M2 idle-fuera-de-app | media | app/api/{pacientes,agenda}/export/route.ts · app/cuenta/layout.tsx:20 · app/(platform)/layout.tsx:44 | 🟢 ZF1b | Exports → 401 y `/cuenta` y `/plataforma` redirigen con la `kine_idle` de esa sesión vencida |
| za B1 lead-con-origen-de-sesion | baja | lib/leads.ts:72 · components/plataforma/inbox/inbox-logic.ts | 🟢 ZF1a | El form público no acepta ACCOUNT_DISABLED / ONBOARDING; lead sin usuario = «Identidad: Sin verificar (formulario web)» |
| za B2 nota-en-audit-del-consultorio | baja | lib/platform-inbox.ts:635,679 | 🟢 ZF1a | Tomar y anotar solo por `auditPlatformGlobalInTx` (antes salían en el export del Titular) |
| za B3 ensuretag-sin-tope | baja | lib/exercises.ts | 🟢 ZF1b | Label ≤ 40 y rate limit por usuario |
| za B4 matcher-apple-icon | baja | middleware.ts:246 | 🟢 ZF1b | El matcher excluía `apple-icon.png`; ahora es `/apple-icon` (BR-a) |
| za B5 tope-diario-no-atomico | baja | lib/tickets.ts:81 | 🟢 ZF1a | `pg_advisory_xact_lock` por usuario antes del count, en la tx del insert (`tk-s1-ticket-cap-race`) |
| zb M1-M6, B8-B18 | media/baja | components/landing/site-header.module.css · components/auth/auth-shell.{tsx,module.css} · components/landing/contact-form.tsx · app/(app)/pacientes/page.tsx · app/contacto/page.tsx · app/suspendido/page.tsx · components/layout/idle-warning-modal.tsx · components/patients/patients-pagination.tsx · components/plataforma/inbox/* · lib/saas-plans-public.ts | 🟢 ZF2 | Cabecera de la landing a 1024 sin partir; login 1366×768 sin scroll y pie legal sin «·» huérfano; éxito del lead sin doble envío; paginación también arriba; objetivos de 44 px; aviso idle arriba de los sociales; «Volver» en `/contacto` con sesión; StatusLink en `/suspendido`; `aria-live` y `aria-current` corregidos; copy «Catálogo de ejercicios incluido». M4 (opacidad del aviso en E2E): no se puede afirmar con `page.clock` (el fade de framer no termina bajo el reloj falso, ni con `clock.resume()`); queda como P0 del QA manual |

**Decisiones con default de PV** (§27.7; rigen si Martin no dice otra cosa): D-TK1 M19 · D-TK2 `/plataforma/mensajes`
«Tickets» · D-TK3 mail de soporte solo como segunda opción en `/contacto` · D-TK5 suspendido = hilo TENANT · D-LG2/3
CABA, export 90 días, logs 12 meses · D-LG4 sin banner «borrador» · D-LG5 OAuth acepta en el onboarding · D-IN1/2/3
ligada a «Mantenerme conectado», 15 min + 60 s, todo `(app)` · D-BR1/2 `short_name` «Consultorio», `KineLogo` sin
renombrar · D-HD1 480 · D-HD2 centavos si no son cero · D-HD3 MP y TV con su flag · D-HD4/5/6 · D-HD7 50 por página.
Más dos de LG-S: **las cuentas existentes nunca reciben el pedido de aceptar** (rec.: dejar así) y el evento del signup
queda ligado a una cuenta sin confirmar (rec.: aceptar). De W1j: el tile de TV va con `REALTIME_DRIVER=supabase`
aunque la TV también anda con polling, y el chip «Plan Clínica» (sala de espera = Clínica y Libre).

**Pendiente (backlog de PV)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| pv za-M1 reenvio-sin-aceptar | media | C0 | lib/platform-provisioning-internal.ts · app/(auth)/forgot | 🟢 LG-G | Cerrado con un gate para TODOS en `app/(app)/layout.tsx` (decisión de Martin 27-oct: prod se resetea, no hay cuentas viejas que cuidar): sin la aceptación vigente → `/aceptar-terminos?next=…&via=app_gate` (`lib/legal-gate.ts`, `lib/legal-gate-internal.ts`). Exentos: acceso de soporte y actor demo. +1 sentencia por carga completa (`UserSecurityEvent_userId_createdAt_idx`). Límite: server actions y API routes no pasan por el layout |
| pv zb-M7 topbar-1366 | baja | VX | components/layout/topbar* | 🟢 MB2-CHROME (C-MB2-D) | La barra ya no se parte en dos filas a 1024 ni a 1366 (medía 135 px): lo que no entra va a «Más ▾» (`topbarFit`, `components/layout/topbar.tsx:34`, `shell.module.css:327`); contrato en `[MB2-CHROME]` (`tests/unit/render/mb2-chrome.test.tsx:271`) y medida en `@desk` (`tests/e2e/mb2-desk.spec.ts`) |
| pv online-payments-settings-rpc | baja | C | lib/online-payments-settings-internal.ts | 🟢 CF4 MPR | `getOnlinePaymentsSettings` salió de los dos `"use server"` hacia `lib/online-payments-settings-internal.ts` (server-only) y se borró su entrada del allowlist del guard RPC |
| pv eva-coerce | baja | C | lib/validation.ts:324 (`EvaScoreCreate`) | 🟢 sin escritor (CF) | `recordEvaScore` se borró con la EVA (CF-EVA1, decisión 4): el schema quedó sin uso. Borrarlo en la próxima limpieza |
| pv tag-combobox-sin-catch | baja | C | components/exercises/tag-combobox · create-exercise-drawer | 🔴 abierto | No atrapan el error de `ensureTag` (> 40 / rate limit): `maxLength` 40 + try/catch con toast |
| pv og-por-middleware | baja | C | middleware.ts:246 | 🔴 abierto | `/opengraph-image` pasa por el middleware: con mantenimiento prendido el 503 rompe la vista previa |
| pv idx-supportthread-createdby | baja | C/PF | prisma/schema.prisma (`SupportThread`) | 🔴 abierto | El tope diario cuenta por `(createdById, createdAt)` sin índice. Pocas filas hoy; sumar en la próxima migración |
| pv seatlimit-solo-tests | baja | C | lib/plan-catalog.ts (`seatLimitFor`, `PLAN_CATALOG`) | 🔴 abierto | Solo los usan tests: limpiable |
| pv fake-mp-put | baja | C (tests) | lib/mp-connect/fake-mp-saas.ts | 🔴 abierto | El simulador no notifica en el PUT de cancelación (MP real sí): HD-11 se probó llamando al consumidor |
| pv amountcents-cancelled | — | C | lib/saas-billing-mp-internal.ts:460,583 | 🔴 cosmético | `amountCents` sin uso en `cancelled_by_mp` |
| pv server-actions-sin-idle | — | — | server actions | 🟡 aceptado | No chequean `kine_idle`; dependen de que el cliente cierre a T (ADR-031) |
| pv legal-entity | — | Martin | lib/legal.ts:27 | 🟡 Martin | Razón social, CUIT, domicilio + revisión del abogado antes de vender ([EXTERNAL-CONFIG §0.16](EXTERNAL-CONFIG.md#marca-pv)) |
| pv 2fa-nombre-viejo | — | Martin | lib/two-factor.ts:190 | 🟡 aviso | Las apps ya enroladas siguen mostrando «KineSoft»; los códigos funcionan |

### <a id="ronda-cf"></a>Ronda CF (30-oct): feedback del primer cliente en producción (M20, ADR-032)

Ronda 37. Plan §28 (brief `wip-20/brief-cf.md`; olas CF-0..CF-5 y Z), commiteada en `476bdf5`, **sin push**. M20 `20261030120000_cf_agenda_rules` aplicada solo en el Docker local; en prod va **antes** del push
([RUNBOOK «M20 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-032, enmienda C2 (1d) de ADR-004 y
«Realtime: la action del token no estaba registrada». Auditoría de solo lectura (3 Explore + 1 Plan) sobre los 14 puntos
del cliente; revisores **ZA** (locks, concurrencia, TZ, `where tenantId`, realtime) y **ZB** (UI, copy, a11y a 390 y
1366×768); fixers ZF1..ZF4. **Gate ZG (30-oct) ✅: tsc app+scripts 0 · unit 8197/8197 en UTC y AR · guard:isolation · migrate status 48 al día · integración app 3927 ✓ / owner 3876 ✓ · perf sin regresiones (55 escenarios; `updateBooking.patientChange` 14→16 con errata) · build seguro + `perf:bundle` ok (/agenda 175,9 · turnero 114,7 · públicas ≤105,6 kB) · `check:actions` 421/421 en el manifest · 0 `supabase.co` en `.next/static` · E2E 86/86 · `prod-precheck --post` 47 PASS contra el Docker.**

**Hallazgos de la auditoría (§28.0/§28.3)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf servicios-a-la-vez | alta | lib/availability/exclusive-service.ts:43,55 · lib/bookings-core.ts:362 · lib/public-booking-slots.ts:191,324 · lib/booking-cap-lock.ts:354 | 🟢 CF-K/L/E/W1/W2/P/PL/A/U1..U4 | **Al revés de lo reportado:** el cupo era solo profesional + servicio, así que otro servicio del mismo profesional nunca bloqueaba; lo que vio el cliente («bloqueado 16:15 a 18») era el cupo del mismo servicio. Ahora `Practitioner.allowParallelServices` (default false): staff avisa y deja forzar como sobreturno, turnero no lo ofrece, mismo paciente no cuenta; lock `pday` (ADR-032) |
| cf intervalo-de-horarios | media | lib/availability/agenda-rules.ts:40 · lib/availability-actions.ts:409 · components/agenda/booking-modal/slot-picker.tsx | 🟢 CF-A/U2/U4 | Paso por consultorio y por profesional (agenda 15/30/45/60, turnero automático o 15/30/45/60); «Horarios cada N min» y la hora manual más visible |
| cf anticipacion-turnero | media | lib/availability/agenda-rules.ts:57 · lib/public-booking-slots.ts:230 · lib/lead-time.ts · lib/practitioner-config-schemas.ts:30 | 🟢 CF-P/U4/U5 | Por consultorio en horas/días/semanas; PS > consultorio > 60; tope 8 semanas; la ventana recarga desde el primer día posible |
| cf realtime-nunca-anduvo | **alta** | lib/realtime-token-action.ts:20 · components/providers/realtime-provider.tsx:59,300 · lib/realtime-client-state.ts:283 · scripts/check-server-actions.mjs | 🟢 CF-RT | La action del token solo se alcanzaba por `import()` dinámico: Next no la registraba («Failed to find Server Action») y el hub lo llamaba `stale_build`. Import estático, `server_error` en vez de `stale_build`, build id por `x-build-id`, guard post-build `npm run check:actions` |
| cf notificaciones | media | components/dashboard/notifications-bell.tsx:41,168,392 · lib/patients.ts:449 · components/layout/app-shell.tsx:191 | 🟢 CF-NOT + ZF3 | El popover mostraba ~4 con el scroll oculto: más alto, pie con cuántas hay, desvanecido y «Ver anteriores» (hasta 50). Paciente nuevo avisa a titulares y admins (`notifyTenantOwners`), no solo a quien lo creó. Filas refrescan con el panel cerrado; «Cargando…» trabado y `.catch` arreglados. Campana también con barra lateral |
| cf mails-portal | media | lib/patients.ts (`sendPatientPortalInvite`) · components/patients/profile/hero.tsx:95,108 | 🟢 CF-MAIL + ZF (ZB M6) | Sin bug de payload. El error distingue «no pudimos generar el link» de un rechazo del proveedor, muestra el link del portal y el motivo a Titular/Admin. **Martin:** consulta a `EmailLog` y arreglar Resend |
| cf slug-tmp | baja | components/plataforma/tenants/new-tenant-drawer.tsx:105 | 🟢 CF-MAIL (aviso) · 🟢 cerrado CF3 | Es un dato: el consultorio se creó como «tmp» y el slug no cambia al renombrar. Aviso en el alta de Plataforma si el slug es tmp, test, prueba o demo. **CF3 (decisión 3 de Martin, 04-nov): TMP es el nombre real** y el slug se queda (la sede sale en `/tmp`) |
| cf favicon | baja | app/favicon.ico · app/manifest.ts:37 · public/offline.html · public/sw.js | 🟢 CF-UI1 | Faltaba `/favicon.ico` (navegadores y Google seguían con el viejo). Sello C, `offline.html` sin el SVG viejo, íconos `?v=2` (el `VERSION` del SW no se tocó, §5) |
| cf menu-secretaria | media | lib/nav.ts:87,95,105,113,123 · app/(app)/{diagnostico,planes,biblioteca,seguimiento,terapia-manual}/layout.tsx · lib/search.ts | 🟢 CF-NAV | Planes, Diagnóstico, Seguimiento, Ejercicios y Terapia manual piden `clinical.read`; layout y página redirigen a `/dashboard`; ⌘K sin esos atajos. La Secretaría pierde «Sesiones sin turno» de /planes (PLANES PD-13). Soporte de Plataforma también rebota |
| cf moneyinput | baja | components/ui/money-input.tsx:172,211 | 🟢 CF-UI1 | La variante `field` usa `.k-field`/`.k-input` (44 px, 16 px, foco visible) con el «$» posicionado. Test `[CF-K1]` |
| cf eva-fuera | media | components/patients/profile/* · components/seguimiento/session-detail.tsx · components/portal/check-in-form.tsx (borrado) · lib/patients.ts:270 · lib/tenant-modules.ts:245 | 🟢 CF-EVA1..3 | Fuera de perfil, Seguimiento (pre/post y curva), check-in del portal, línea «EVA a → b» de la HC y claims. Datos y `EvaScore` quedan; `recordEvaScore`, `getPatientEvaScores` y la action del check-in, borradas |
| cf diagnostico-proximamente | baja | app/(app)/diagnostico/page.tsx:3,23 · components/ui/coming-soon.tsx | 🟢 CF-UI1 | «Próximamente» después del muro de módulo; no carga el wizard |
| cf formulario-turnero | media | lib/public-booking-types.ts:285,303 · lib/public-wizard-state.ts · components/booking/wizard/data-step.tsx | 🟢 CF-FORM + ZF (ZB M5) | Fecha de nacimiento opcional; diagnóstico obligatorio (Kine `title` «Diagnóstico»; General `notes` «Motivo de consulta») |
| cf hc-24h | baja | components/clinical-notes/clinical-notes-ui.ts · components/fichas/fichas-copy.ts:54 | 🟢 CF-UI1 | «Después se puede editar, pero queda como enmienda.» debajo de «Podés editar hasta…» |
| cf bloquear-dias | media | lib/time-blocks.ts:757,848,1068 · lib/time-blocks-schemas.ts:329,346 · components/agenda/day-lock/* | 🟢 CF-LOCK | El candado del día suma «Hasta el día» (≤ 31 días, filas por día con `groupId`, una sentencia `lockCapacityMany`); quitar un día suelto o todo el rango; botón «Bloquear días». `DAY_LOCK_MAX_AFFECTED` 2000 → 5000 |

**Revisores (ZA / ZB) → fixers ZF1..ZF4** (verificados en el archivo y en el gate ZG)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| za M1 cambio-paciente-saltea-regla | media | lib/bookings-core.ts (patientChanged / windowChanged) | 🟢 ZF1 | Cambiar el paciente de un turno (sin mover horario) no tomaba `pday` ni contaba otro servicio: dos pacientes en servicios distintos a la vez sin aviso. Ahora `patientOtherService` toma `pday` y cuenta con el paciente final; `updateBooking.patientChange` 14 → 16 sentencias (errata en `tests/perf/compare.ts`). Default ZF1-D1: re-pregunta también conflictos previos con terceros |
| za B1 comentario-partido | baja | lib/tenant-settings.ts:229,303 · lib/bookings-core.ts (practitionerLabel) | 🟢 ZF1 | Bloques CF insertados en medio de comentarios ajenos |
| za B2 precheck-fecha-utc | baja | scripts/lib/prod-precheck-core.ts:698 | 🟢 ZF1 | El WARN `pre.M20.crossService` imprimía el día UTC; ahora `toARDateKey` (test 21:30 AR) |
| za (resto) | — | locks, turnero, setters, realtime, Secretaría, EVA, notificaciones | ✅ sin hallazgos | Revisado en el diff real: pday en alta / lote / edición / turnero / Planes en la misma sentencia y orden C2 (1d); sin deadlock; `countCapacityOverlaps` byte a byte |
| zf2 extra esc-dia-bloqueado | baja | components/agenda/day-lock/day-lock-dialog.tsx (requestClose) | 🟢 ZF2 | Esc y la X no cerraban ~1 s en «Día bloqueado» (`pending` de `useTransition`); lo encontró el E2E |
| zb A1 campana-mobile | alta | components/dashboard/dashboard-screen.tsx:119 · components/layout/shell.module.css:162 | 🟢 ZF | Con barra lateral la campana desaparecía en mobile (el aside oculto seguía poleando) |
| zb A2 claims-diagnostico | alta | components/landing/specialty.tsx:58-60 · lib/saas-plans-public.ts:65 · lib/saas-billing-view.ts:51-52 (M10) | 🟢 ZF | Landing, precios y Plan y uso prometían Diagnóstico y Evaluaciones; ids nuevos en `public-claims.test.ts` |
| zb M3 foco-otro-horario | media | components/agenda/booking-modal/index.tsx:1168 | 🟢 ZF | El foco buscaba un `datetime-local` que ya no existe |
| zb M4 hora-manual-desalinea | media | components/agenda/booking-modal/booking-modal.module.css:11 | 🟢 ZF | `align-items: end` → `start` (Duración desalineada con la ayuda) |
| zb M5 turnero-orden-campos | media | components/booking/wizard/data-step.tsx:141-172 · public-booking-wizard.tsx:283,491 | 🟢 ZF | Diagnóstico obligatorio primero y el faltante visible |
| zb M6 mail-culpa-proveedor | media | components/patients/profile/hero.tsx:533-539 | 🟢 ZF | Copys propios para `invalid_to`, `rate_limited`, `timeout`, `network_error`, `no_api_key` |
| zb M7 ficha-mal-usado | media | services-editor.tsx:51 · services-panel.tsx:355 · general-panel.tsx:668 · diagnostico/page.tsx:25 | 🟢 ZF | «Ficha» es la ficha clínica (CLAUDE.md) |
| zb M8/M9, B11..B22 | media/baja | slot-picker{,-state}.tsx · notifications-bell.tsx · booking-modal-state.ts · agenda-rules-{editor,config}.ts(x) · general-panel.tsx · slot-window-step.tsx · day-lock-{dialog,form}.ts(x) · hero.tsx:556 | 🟢 ZF | Densidad del chip «otro servicio», teclado de la campana lateral, «Cargar como sobreturno», leyenda, «Cargalo a mano», selects de 44, dirty-guard de «Reglas de la agenda», anticipación dicha una vez, rótulos del rango del candado, `Copiar` chico |
| cf day-lock-dialog-reset | media | components/agenda/agenda-client.tsx:1627 · components/agenda/day-lock/day-lock-dialog.tsx:392,399,446 | 🟢 ZF2 | **Anterior a CF** (`026f937`): tras «Bloquear N días» el diálogo volvía al form sin «Listo» (`practitioners` nuevo en cada render → `initial` nuevo → el efecto de reset). El spec E2E con `test.fail` se da vuelta |

**Decisiones con default de CF** (§28.2; rigen si Martin no dice otra cosa): CF-D1..12. Más, de las sesiones:
`firstFree` sigue en 15 (con paso 30 puede sugerir 10:15; rec.: aceptar, CF-A) · el update forzado no escribe el prefijo
`[SOBRETURNO]`, solo `isOverbooked`, como siempre (CF-W2) · se muestra el link del portal, no el magic link (CF-MAIL) ·
el cliente omite las claves de EVA del cierre (null borraría la EVA vieja, CF-EVA2) · hint Kine del diagnóstico «Si no
tenés un diagnóstico médico, contanos qué te pasa (ej. dolor de rodilla).» (CF-FORM) · candado: domingos también, quitar
un día = solo ese día (CF-LOCK D2/D3) · ⌘K sin `clinical.read` no busca ejercicios ni condiciones (CF-NAV).

**Pendiente (backlog de CF)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| cf mp-connect-withaccounttoken-carrera | media | **B** (plata) | lib/mp-connect/account-client.ts · lib/mp-connect/cron-internal.ts | 🟢 CF4 MPR + ZF1 | Era una carrera real: dos refresh a la vez (y el cron por su propio `refreshOne`, con un falso «Reconectá»). Ahora la renovación va serializada por cuenta con `pg_advisory_xact_lock(kinesoft:mpref:<tenant>:<cuenta>)` y doble chequeo después del lock; el cron delega en el mismo camino y avisa solo si esa llamada marcó REAUTH. ZF1 (ZA-3): `lock_timeout` 5 s y log `mp_connect.refresh.tx_aborted_after_exchange`. `[CF4-MPR1..4]` (reemplaza el flaky `tp2o:583-605`) |
| cf candado-max-locks | baja | C1 (perf) | lib/time-blocks.ts (`lockCapacityMany` del candado) | 🔴 abierto | El candado de 31 días toma un advisory lock por profesional × servicio × día: con muchos profesionales y servicios puede agotar `max_locks_per_transaction` (64 × conexiones). Medir; si hace falta, lock por (profesional, día) |
| cf plans-perf-sin-json | baja | C1 (perf) | tests/perf/plans.perf.test.ts · tests/perf/compare.ts | 🔴 abierto | No tiene JSON de referencia: `compare.ts` no lo vigila (CF-PL lo verificó a mano: mismas sentencias) |
| cf sessions-mode-copy | baja | C | lib/sessions-mode-state.ts:285 (`describeSessionDate`) | 🟡 tapado en el render | Dice «El cupo de ese horario está completo» también para otro servicio; arreglar el helper con `otherServiceBusy` |
| cf display-live-stale | baja | C | components/tv/use-display-live.ts (`onStaleBuild` del feed) | 🔴 abierto | La TV sigue recargando ante una respuesta no-`{ok}` (tope 1 cada 5 min) |
| cf export-reglas | baja | C | export del consultorio | 🔴 abierto | Las columnas de M20 no van al export (CF-D10) |
| cf limpieza-eva | — | C | lib/validation.ts:324 · components/landing/specialty.module.css (`.eva`) · comentarios del check-in (tenant-access:109, platform-tenant-lifecycle:120, public-booking-internal:82, portal-identity-internal:7,54, sessions-internal:132) | 🔴 cosmético | Restos sin uso de la EVA |
| cf firstfree-paso-15 | — | Martin | lib/availability/next-free.ts | 🟡 decide Martin | Ver decisiones (rec.: aceptar) |

### <a id="ronda-cf2"></a>Ronda CF2 (02-nov): feedback de los clientes, 2.ª ronda (M21, ADR-033/034)

Ronda 38. Plan §29 (brief `wip-20/brief-cf2.md`; olas W0..W6, INT y Z). **En prod desde el 02-nov** (`c288e5d`; M20 y
M21 `20261102120000_cf2_profesional_caja` aplicadas antes del push, [RUNBOOK «M21 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en
ARCHITECTURE ADR-033 (caja y reparto), ADR-034 (avisos mail + Web Push) y la enmienda de anticipación de ADR-032.
Relevamiento de solo lectura (3 Explore + 3 Plan) sobre los 9 pedidos; revisores **ZA** (plata, reparto, RLS en 2 roles,
TZ, `where tenantId`, carreras, consentimiento, PHI en mail/push, cookie, rate limits) y **ZB** (UI, densidad de la
Secretaria, a11y, copy, 390 y 1366×768); fixers ZF1..ZF4. **Gate ZG (02-nov) ✅: tsc app+scripts 0 · unit 8780/8780 en UTC y AR · guard:isolation · migrate status 49 al día · integración app 4079 ✓ / owner 4024 ✓ (el `pf2-config-budget` del Titular se corrigió al cierre; `tp2o-mp-connect` falló 1 vez con el rol app y pasa solo 16/16: carrera intermitente conocida de MP Connect) · perf sin regresiones (62 escenarios, 32 nuevos; `listPatients` ≤9) · build seguro + `perf:bundle` ok (/agenda 177,4 · /sala 157,8 · /dashboard 148,9 · /caja 137,7 · turnero 115,0 kB) · `check:actions` 434 en el manifest (448) · 0 `supabase.co` en `.next/static` · E2E 88 ✓ / 5 skip.**

**Lo implementado (§29.0/§29.3)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf2 agenda-de-quien-es | media | lib/agenda-client-state.ts (`initialPractitionerSelection`, `scopeHeadingOf`) · components/agenda/agenda-scope-heading.tsx · agenda-toolbar.tsx · practitioner-chips.tsx | 🟢 A-K/A-P/A-HD/A-AG1/A-AG2 | Título «Tu agenda · Laura Pérez» / «Agenda de …» / «Todos los profesionales (N)» con la fecha de subtítulo; chips «Profesionales» debajo; la selección se guarda en `agendaPrefs` (URL > guardada > rol, D-CF2-1/2) |
| cf2 cobro-invisible | media | lib/copago-tag.ts · lib/copago-owed.ts · components/agenda/grid/money-badge.tsx · reception-view/row.tsx · components/sala/* | 🟢 A-$/A-MU/A-RC/A-SB/A-SD + ZF1 | «Pagado · Efectivo» / «Por cobrar» / «Retenido» en tarjeta, Semana, Lista, Recepción y los 3 layouts de `/sala`, para quien puede cobrar ese turno (D-CF2-3). Recepción cobra (`CollectModal` lazy) con chip «Por cobrar · N · $X»; el Tablero de `/sala` tiene «Por cobrar» + drawer |
| cf2 recepcion-vs-sala | media | lib/sala-location-filter.ts · components/sala/sala-location.tsx · desk-header.tsx | 🟢 A-SL/A-SB/A-SD | `/sala`: filtro de sede (≥2 sedes), «Llamados» en Lista/Flujo, link al turno (`/agenda?…&open=`, D-CF2-4), «¿Otro día? → Recepción» (sigue siendo solo de hoy, D-CF2-5) |
| cf2 semana-dos-encabezados | baja | components/agenda/views/week-strip.tsx · week-grid-view.tsx | 🟢 A-WS/A-AG1 | Un solo encabezado (la tira, con candado, «hoy» y columnas alineadas, sticky); clic en el día → Día (D-CF2-6). `[CF2-W6]` dado vuelta |
| cf2 vista-mes | media | lib/agenda-month{,-internal}.ts · components/agenda/views/month-view.tsx · lib/agenda-page-loader.ts | 🟢 A-MS/A-MV/A-LD/A-AG2 | Celdas con cantidad, iniciales y estado del día; clic → Día (D-CF2-7). Una tx, ≤12 sentencias; `/agenda?view=month` en ≤2 tx sin `listAgendaBookings`; chunk lazy con SSR |
| cf2 anticipacion-por-profesional | media | lib/availability/agenda-rules.ts:64 · lib/practitioner-self-settings.ts:50 · lead-editor.tsx | 🟢 T-K/T-S3/T-U2 | PS > profesional > consultorio > 60 (D-CF2-8; enmienda de ADR-032) |
| cf2 contacto-profesional | media | lib/public-lead-contact.ts · lib/public-booking.ts:480 · lib/public-booking-slots.ts (`publicLeadWindowHasFree`) · slot-window-step.tsx | 🟢 T-K/T-S1/T-S3/T-U3 + ZF3 | WhatsApp/llamar al profesional solo con lugar libre hoy dentro de la anticipación, opt-in con consentimiento versionado (D-CF2-9/10); por action con rate limit `pub:leadcontact` |
| cf2 avisos-turno-online | **alta** | lib/booking-pro-notify-internal.ts · lib/web-push-{types,internal,actions}.ts · public/sw.js · app/api/auth/sign-out/route.ts | 🟢 T-P/T-SE/T-S1/T-S4/T-S2X/T-U1 | Mail + Web Push al profesional del turno (ADR-034). **Bug de orden:** la campana se escribía después del realtime (submit y webhook) → ahora antes |
| cf2 avisarme-muerto | baja | components/configuracion/panels/practitioners/services-editor.tsx | 🟢 T-U2 | El «Avisarme» por servicio sale de la UI (nadie lo leía); la columna queda para una tanda de *contract* (D-CF2-13) |
| cf2 pacientes-profesional-y-plan | media | lib/patients-list-{internal,logic}.ts · lib/practitioner-names-internal.ts · components/patients/* | 🟢 P-PL/P-S1/P-U1 | Columna «Kinesiólogo»/«Profesional» (a cargo + turnos próximos o del último mes, decisión 2 de Martin); fuera la columna y los filtros de plan (decisión 3); `listPatients` 10 → 9 sentencias |
| cf2 secretaria-sin-ultima-visita | media | lib/patients-list-logic.ts (`patientActivity`, `lastVisitBookingWhere`) | 🟢 P-S1 + INT-P | La Secretaria ve «Última visita» y «Estado» (D-CF2-14/15, criterio abajo) |
| cf2 caja-y-reparto | **alta** (plata) | lib/caja-{logic,internal}.ts · lib/revenue-share*.ts · app/(app)/caja/ · cash-today-card.tsx · revenue-share-editor.tsx | 🟢 P-K/P-X/P-S2/P-S3/P-NAV/P-U2/P-U4/P-D + ZF3 | `/caja` Día/Mes por profesional, «Cobrado hoy» en el Inicio de la Secretaria, reparto de % por regla con vigencia por instante (ADR-033). Paridad Σ grupos = Ingresos |

**Enmiendas**
- **SR-D5I** (fila `ingresos-visibles-a-todo-rol`): la Secretaria ve «Cobrado hoy» (Inicio y `/caja` solo hoy, copagos +
  online, **sin OS**, con «Destina/Recibe»); **sin** widget de Ingresos ni mes (D-CF2-16).
- **«Última visita»** (D-CF2-15 + INT-P): el último turno **pasado** que no fue cancelado, ausente ni **pendiente** (una
  reserva online impaga no es visita); no exige «Atendido». Mismo criterio en la columna, el filtro y el orden, para todos
  los roles. El filtro también exige el `tenantId` del turno (hallazgo A de INT-P: con owner, una FK cruzada podía
  colarse; arreglado con test). Precheck opcional en prod, cuántas visitas cambian por excluir PENDING:
  `SELECT count(*) FROM "Booking" WHERE status='PENDING' AND "patientId" IS NOT NULL AND "scheduledFor" < now() AND "idempotencyKey" NOT LIKE 'pub:%';`
- **Estado del paciente** (D-CF2-14): Activo = turno próximo o visita en 90 días; Inactivo = ninguna; Archivado = la
  vista de archivados. Sale de los turnos, no de la HC. Con acceso básico: «Kinesiólogo» visible (a cargo + turno próximo,
  ZF3), «Última visita» y «Estado» ocultos.

**Revisores (ZA / ZB) → fixers ZF1..ZF4** (verificados en el archivo)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| za-1 reparto-con-receptor-inactivo | media | lib/revenue-share-internal.ts:236,297 · lib/team-internal.ts:1016,1101,1210,1302 · lib/saas-plan-change-internal.ts:363 · lib/platform-users.ts:221 | 🟢 ZF3 (`[CF2-ZF3-1a..f]`) | Suspender, quitar, pasar a rol que no atiende, deshabilitar al bajar de plan o desde Plataforma cierra en `now` las reglas donde destina o recibe; reactivar no las reabre. **Queda abierto** el aviso en editor/caja (abajo) |
| za-2 consentimiento-version | baja | lib/public-booking.ts:485 | 🟢 ZF3 (`[CF2-ZF3-2]`) | El número solo se publica con `contactConsentVersion` = `LEAD_CONTACT_CONSENT_VERSION` |
| za-3 webhook-vence-tarde | baja | lib/mp-connect/consume.ts:429 | 🟢 ZF3 (`[CF2-ZF3-3]`) | La preferencia se vence antes del aviso al profesional (hasta 3 s) |
| za-4 soporte-lee-reparto | baja | lib/revenue-share.ts:16 | 🟢 ZF3 (`[CF2-ZF3-4]`) | Soporte no lee el reparto, como no ve la caja |
| za-5 creada-por-sin-membresia | baja | lib/caja-internal.ts:187 | 🟢 ZF3 (`[CF2-ZF3-5]`) | «Creada por» null si ya no es miembro, igual que `listRevenueSharesInTx` |
| za-6 basic-infiere-visita | baja | lib/patients-list-internal.ts:403 · lib/patients-list-logic.ts:221 | 🟢 ZF3 (`[CF2-ZF3-6]`) | Fila basic: solo a cargo + turno próximo (el «visto en el último mes» delataba la visita) |
| za-7 reintegro-reescribe-caja | baja | lib/caja-internal.ts (paridad con `revenueAmountsInTx`) | 🟡 documentado | Un reintegro cambia días ya cerrados de la caja, igual que Ingresos. Aceptado por paridad (ADR-033) |
| za-8 conflicto-23514 | baja | lib/revenue-share-internal.ts:193 | 🟢 ZF3 (`[CF2-ZF3-8]`) | Solo el trigger de solo cierre (o el único) es «Cambió mientras lo editabas»; otro CHECK no |
| zb-1 por-cobrar-tres-criterios | **alta** | lib/copago-owed.ts · lib/reception-desk-state.ts:145 · sala-cash-drawer.tsx | 🟢 ZF1 (`[CF2-ZF1-1*]`) | Un solo predicado (`copagoOwedCents`): llegó o fue atendido y debe, para tag, chip, contador y drawer de `/sala`; la primaria «Cobrar» del atendido no cambió |
| zb-2 header-tablero-800 | **alta** | components/sala/sala-css.ts · sala-header.tsx:181 | 🟢 ZF1 (`[CF2-ZF1-2a..e]`) | `order` a cobro, Sede y «¿Otro día?»; `.sala-tools` hace wrap; el link no se parte y se oculta < 1280 |
| zb-3 glifo-retenido | media | components/agenda/grid/money-badge.tsx:19 | 🟢 ZF1 | «Retenido» ya no usa el `$` de «Por cobrar» en Semana compacta |
| zb-4 turnero-copy-llamar | media | slot-window-step.tsx:291 | 🟢 ZF2 | «escribile o llamá para coordinar»; «Llamar» con aria-label «Llamar a {nombre}» |
| zb-5 rotulo-kinesiologo | media | components/patients/patients-grid.ts:22 | 🔴 **decide Martin** | La columna dice «Kinesiólogo» también a osteópatas (rec.: «Profesional») |
| zb-6 caja-tactil-44 | media | components/caja/caja.module.css:277 | 🟢 ZF2 | Controles del período a 44 px en táctil |
| zb-7 por-cobrar-dos-formatos | media | lib/copago-owed.ts:57 · reception-view.tsx:337 · sala-header.tsx:24 | 🟢 ZF1 (`[CF2-ZF1-4a..d]`) | Rótulo único «Por cobrar · N · $X», visible y deshabilitado en 0; «Cobrar» primario cuando es lo único que queda |
| zb-8..13 copy-y-aa | baja | tweaks-panel.tsx:199 · agenda-toolbar.tsx:157 · month-view.module.css:37,197 · mi-agenda-panel.tsx:48 · revenue-share-editor.tsx:528 · cash-today-card.tsx:71 | 🟢 ZF2 | «Tira de días» con un solo nombre; eyebrow «Agenda» oculto con título de alcance; Mes AA y glifo de «Sin atención» también en mobile; switches de «Mi agenda» con `<label>`; «Sin cambios» navy-400; vacío del Inicio = el de `/caja` |
| zf4 first-load | — | components/dashboard/notifications-panel.tsx · components/ui/confirm-dialog-panel.tsx · components/ui/icon-wallet.tsx · topbar-account-menu.tsx · next.config.mjs:303 | 🟢 ZF4 | Para el tope de bundle: panel de la campana, diálogo de `useConfirm` y switch del turnero del menú en chunks diferidos (idle + al abrir); `NEXT_PUBLIC_PWA` siempre definido en el build (sin él entraba el polyfill de `process`, ~0,8 kB) |

**Decisiones con default de CF2** (D-CF2-1..20 en §29.2; rigen si Martin no dice otra cosa). Más, de las sesiones: la
regla nueva arranca con las 3 fuentes marcadas y quien recibe no puede destinar (P-U4) · guardar una regla idéntica no
abre otra; a un suspendido se le puede cerrar o cambiar la regla (P-S3) · cobros de $0 no forman grupo; la OS cuenta solo
si el `Insurer` es del tenant (P-S2) · reasignar atribuye copago manual y OS al profesional actual (P-X) · `/caja` no
avanza al futuro y «Día» desde Mes lleva a hoy (P-U2) · «Recibe $X» sin decir de quién en la tarjeta del Inicio (P-D) ·
activar un dispositivo prende la preferencia de push (T-U1) · consentimiento del teléfono al prender, al cambiar el número
prendido o con versión vieja; apagar conserva número y sello; soporte cambia la anticipación pero no el contacto ni los
avisos (T-S3) · «Ocultar su contacto del turnero» del titular es un botón que solo apaga (T-U2) · en el turnero WhatsApp
es el botón principal (T-U3) · «Mi agenda» se ve aunque el turnero esté apagado o en General (T-L) · el contacto suma 1
query solo cuando se muestra (T-S1) · «Por cobrar» también en FAILED, REFUNDED sin tag, AUTHORIZED «Retenido» (A-$) ·
«Cobrar» en Recepción también en días que no son hoy (A-RC) · en `/sala` el «Pagado · medio» pasa a un tag junto al
estado (A-SD) · con «Todas las sedes» la banda «Pase…», el anuncio y el anillo de llegada no filtran por sede (A-SL) ·
«hoy» en la tira de Semana con anillo sky (A-WS) · selección guardada que queda vacía = «nunca eligió» (A-P) · título
con 3+: primer nombre + inicial del apellido (A-K) · glifo nuevo de «Sin atención» en el Mes (ZF2) · el tag de cobro
suma ~0,6 kB al first load de `/agenda` (objetivo 0,4; rec.: aceptarlo, hay margen hasta 180) (A-MU).

**Abierto (backlog de CF2)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| cf2 aviso-receptor-inactivo | baja | C | revenue-share-editor.tsx · caja-view.tsx | 🔴 abierto | La regla se cierra sola (ZF3), pero el editor y la caja no explican por qué dejó de descontarse (ZA-1, parte UI) |
| cf2 reintegro-reescribe-dias | — | — | lib/caja-internal.ts | 🟡 aceptado | Paridad con Ingresos (ZA-7). Congelar la caja por día = otra tanda, junto con congelar el arancel de OS (D-CF2-19) |
| cf2 rotulo-kinesiologo | media | Martin | components/patients/patients-grid.ts:22 | 🟢 CF4 PRO | Martin (09-nov): «Profesional» en toda la app. Ver «Ronda CF4» |
| cf2 reparto-autoasignado | — | Martin | lib/revenue-share.ts (gate `tenant.sensitive`) | 🟡 decide Martin | Un Profesional con «Configuración» puede crear una regla donde otro le destine el 100 % a él: permitido por D-CF2-18 y auditado. Alternativa: exigir `billing.manage` u OWNER |
| cf2 texto-consentimiento | — | Martin | lib/public-lead-contact.ts:28 | 🟡 revisar | Redacción del consentimiento del teléfono (`cf2-lead-contact-v1`); cambiarla = subir la versión (re-aceptar) |
| cf2 avisarme-contract | baja | C | `PractitionerService.notifyOnBooking` | 🔴 abierto | La columna queda sin lector: se dropea en una tanda de *contract* (D-CF2-13) |
| cf2 sala-tools-anchos-medios | baja | QA | components/sala/sala-css.ts | 🟡 QA visual | Con 2 sedes, `.sala-tools` tiene 6 elementos: revisar en anchos medios (A-SB) |
| cf2 wa-sms-profesional | — | B | — | ⏸ siguiente | WhatsApp y SMS al profesional: diferidos por Martin a la semana que viene |

### <a id="ronda-cf3"></a>Ronda CF3 (04-nov): precio por profesional, autoconfiguración, compartir y sede digital (M22, ADR-035/036)

Ronda 39. Plan §30 (brief `wip-20/brief-cf3.md`; olas W0..W5 y Z), en `develop` sobre `c288e5d`; la corrida no
commiteó y el commit (CF3 + CF3b juntas) lo hizo el agente a pedido de Martin el 05-nov. **En prod desde el 05-nov**: M22
`20261104120000_cf3_precios_sede` aplicada antes del push ([RUNBOOK «M22 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-035 (precio por
profesional) y ADR-036 (sede digital). Revisores **ZA** (plata y paridad de la escalera, propio vs. ajeno, PHI en
mensajes, consentimiento, slugs y rutas) y **ZB** (UI, densidad, 390 y 1366×768, copy, a11y); fixers ZF1 (plata y
permisos), ZF2 (lecturas, logo, copy) y ZF3 (UI). **Gate ZG (05-nov) ✅:** `tsc` app y scripts 0 · unit 9013/9013 en UTC y AR · `guard:isolation` OK · `migrate status` 50 al día · integración completa app 4189 ✓ / owner 4133 ✓ (el único rojo, `pf2-config-budget`, era el test sin los campos nuevos del loader: arreglado, 11/11 en los dos roles) · perf sin regresiones (62 escenarios, 32 nuevos) · build seguro + `perf:bundle` OK (`/pacientes/[id]` 176/180, `/agenda` 177,4, `/configuracion` 143,7, turnero 116,4/135, `/<slug>` 101 grupo public) · `check:actions` 442 ids en el manifest · 0 `supabase.co` en `.next/static` · E2E 93 ✓ (sin specs nuevas de CF3: lo cubren integración y render).

**Lo implementado (§30.0-§30.5)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf3 precio-por-profesional | **alta** (plata) | lib/copago.ts · lib/bookings.ts:159,2206 · lib/billing-internal.ts · lib/patients.ts (`getPatientBillingPreview`) · lib/dashboard.ts · lib/payment-links-internal.ts · lib/public-booking-charge-internal.ts · lib/public-booking.ts | 🟢 MIG/PR-K/PR-C1/PR-C2/PR-P/PR-U + ZF1 | `PractitionerService.priceCents` en la escalera (D-CF3-1, §5.5 enmendado); paridad agenda = modal = link de pago = turnero = congelado; sigue al profesional actual hasta cobrar (D-CF3-2) |
| cf3 particular-en-cero-vs-turnero | media | lib/public-wizard-state.ts · public-booking-wizard.tsx | 🟢 PR-T/PR-W | El turnero cotiza con `particularQuoteCents` (lo que el server cobra), no con `Service.priceCents` |
| cf3 precio-oculto | media | lib/public-booking.ts (`buildPublicPricing`) · `Practitioner.showPublicPrice` | 🟢 PR-T/PR-P/AU-C | Apagado → el server no manda su precio (D-CF3-3); «Cualquier profesional» sin precio en el paso de servicio (D-CF3-4). §5.82 |
| cf3 os-whatsapp | media | lib/public-insured-contact.ts · `getInsuredContact` · insured-contact.tsx | 🟢 PR-P/PR-W/AU-C + ZF2/ZF3 | Con OS: sin precio, «Consultá tu cobertura con {Profesional}» + WhatsApp por action con rate limit; opt-in `showContactForInsured` con consentimiento `cf3-lead-contact-v2` (D-CF3-5) |
| cf3 autoconfiguracion | **alta** (permisos) | lib/practitioner-self-scope.ts · practitioner-services.ts · practitioner-schedule.ts · lib/services.ts · mi-agenda-panel.tsx · controls.tsx | 🟢 AU-S/AU-C/AU-U1/AU-U2 + ZF1 | El profesional edita lo suyo (servicios, precio, semana, vacaciones, switches) y crea servicios propios (tope 30); «Mi agenda» inicial con 5 secciones (D-CF3-6/7/13). §5.83 |
| cf3 link-propio | baja | mi-agenda-panel.tsx · practitioner-panel.tsx · lib/public-wizard-state.ts (`entryPractitionerHeading`) | 🟢 AU-U2/PR-U/PR-W + ZF3 | «Tu link para sacar turno» con estado honesto; link de cada profesional en Profesionales; `?pro=` → «Turnos con {Nombre}» + «Ver otros profesionales» (D-CF3-12) |
| cf3 compartir-perfil | media | lib/booking-share{,-actions}.ts · lib/patient-share-types.ts · components/patients/contact-actions*.tsx · hero.tsx · turnos-view.tsx | 🟢 SH-L/SH-S/SH-U + ZF2/ZF3 | Menú del teléfono (chat, llamar, copiar, recordatorio, próximos 5, link del turnero, link de pago, portal) y por fila en Turnos; `WhatsAppIcon` (D-CF3-8) |
| cf3 sede-digital | media | app/(sede)/[slug]/ · lib/clinic-site-*.ts · components/sede/ · site-panel.tsx · tenant-lifecycle.tsx | 🟢 SD-P/SD-K/SD-S/SD-C/SD-U + ZF2/ZF3 | `/<slug>` ISR con DTO cerrado, logo versionado, «Sitio web» en Configuración y Plataforma (D-CF3-9/10, ADR-036). §5.85-86 |
| cf3 slugs-reservados | media | lib/onboarding-logic.ts · tests/unit/cf3-reserved-slugs.test.ts · app/robots.ts | 🟢 SD-R | 22 slugs nuevos derivados del árbol `app/` (+ `sede` de `public/sede`, BR-H); robots exactos; precheck `pre.M22.reservedSlugs`. §5.84 |
| cf3 subdominio-vercel-app | baja | middleware.ts · lib/site-host.ts | 🟢 SD-M | La regla de 3 etiquetas tomaba `*.vercel.app` como slug; ahora solo `<slug>.<SITE_ROOT_DOMAIN>`, dormido sin la variable (D-CF3-11) |
| cf3 unit-contra-env | media | vitest.config.ts | 🟢 SD-U | Los unit apuntan a un puerto muerto: Prisma no carga `.env` (que puede ser prod). §5.87 |

**Revisores (ZA / ZB) → fixers ZF1..ZF3** (verificados en el archivo y en los tests `[CF3-ZF*]`)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| za-m1 invitado-dos-precios | media (plata) | lib/bookings.ts:191,251,524 · lib/dashboard.ts | 🟢 ZF1 (`[CF3-ZF1-1/2]`) | El invitado se mostraba al precio del servicio y se congelaba con la escalera del particular; ahora agenda y dashboard cotizan con `particularQuoteCents` (o el monto propio del turno) |
| za-m2 capacidad-por-via-propia | media | lib/practitioner-services.ts | 🟢 ZF1 (`[CF3-ZF1-3]`) | «Mi agenda» no cambia capacidad, anticipación ni horizonte del servicio; «Configuración» sí |
| za-m3 logo-v-al-azar | media | app/(sede)/[slug]/logo/route.ts:75 | 🟢 ZF2 (`[CF3-ZF2-1]`) | `?v` ajeno → 308 sin bajar de Storage |
| za-b1 cotizacion-compartida | baja | lib/public-booking.ts (`buildPublicPricing`) | 🟡 documentado | Oculto y visible con el mismo fallback: la cotización del visible es ese número. Aceptado (ADR-035); el oculto carga su precio propio |
| za-b2..b5 lecturas | baja | lib/public-booking.ts:190 (`select` sin la fila entera) · lib/dashboard.ts:446,557 (`select`, Particular por `isParticular`) · reasignación concurrente · copy de permisos | 🟢 ZF1 (`[CF3-ZF1-4/5]`) | `select` de lo usado (el `include` traía `contactWhatsapp` y la fila del paciente a un snapshot cacheado); el propio no pisa el servicio ajeno tras una reasignación; rechazos en voseo |
| zf2 lecturas-y-copy | baja | lib/patients-profile-internal.ts · lib/patients.ts (`sendPatientPortalInvite`) · practitioner-schedule.ts (`listExceptions`) · clinic-site-settings.ts · practitioner-self-settings-logic.ts:32 | 🟢 ZF2 (`[CF3-ZF2-2..8]`) | Próximo turno sin ausentes ni cancelados (admin/basic); lecturas del invite en 1 tx; rango inválido → `ok:false` con copy (antes 500); rechazo de «Sitio web» = el del gate; «Si te piden un turno antes»; el fallback no nombra al profesional |
| za-b6 os-oculto-online-cero (pasó a ZB) | media (plata) | lib/public-wizard-state.ts | 🟢 ZF3 (`[CF3-ZF3-1]`) | OS + cobro online + precio del servicio en 0: el cobro sigue online sin número y el interstitial va siempre; paridad con el server |
| zb contacto-fallback | baja | insured-contact.tsx | 🟢 ZF3 (`[CF3-ZF3-2]`) | Con la action en `none` / `rate_limited` / error se veían dos textos contradictorios |
| zb dos-precios-propio | baja | services-editor.tsx:575 | 🟢 ZF3 (`[CF3-ZF3-3]`) | Un servicio propio en «Mi agenda» tenía dos precios editables |
| zb tactil-44-y-teclado | baja | contact-actions.module.css · turnos-view.tsx (`TurnoActionsMenu`) · sede.module.css | 🟢 ZF3 (`[CF3-ZF3-4..6]`) | Teléfono, «Opciones ▾», «⋯» y «Ver en el mapa» a 44 px en táctil; menú por fila con flechas/Esc y foco devuelto; «en sus datos», no «en la ficha» |
| zb aa-y-copy | baja | practitioner-panel.tsx · services-editor.tsx:891 · site-panel.tsx · components/sede/sede-page.tsx · lib/rooms.ts · lib/practitioner-payers.ts | 🟢 ZF3 (`[CF3-ZF3-7..11]`) | Motivo del link deshabilitado en navy con `aria-describedby`; hint AA; contadores sin `aria-live`; la sede sin datos no linkea secciones vacías; permisos sin «OWNER/ADMIN» |

**Decisiones con default de CF3** (D-CF3-1..13 en §30.2; rigen si Martin no dice otra cosa). Más, de las sesiones: el
precio del profesional aplica aunque su servicio esté deshabilitado (PR-C1) · audit de lo propio siempre, por
Configuración solo el precio (AU-S) · el camino propio no habilita un servicio de otro; la lectura de servicios es propia
o `schedule.configure` (AU-S) · servicio propio nace con 1 paciente por horario y con dos precios (servicio + el suyo),
uno solo editable en «Mi agenda» (AU-U1, ZF3-3) · borrar el número con el switch de OS prendido lo apaga (AU-C) · la
anticipación acepta el consentimiento v1, la OS exige v2 (PR-P) · `mapsUrl` null sin dirección; `/TMP` → `/tmp`; turnero
apagado = sede sin profesionales (SD-K) · soporte no publica la sede; `publicEmail` se edita pero no se publica (SD-S) ·
slug reservado: «Sitio web» avisa y no bloquea (SD-C) · sede con la dirección A + grilla «Quién atiende cada día» de la B
(SD-U). **Confirmadas por Martin el 05-nov:** diseño A, consentimiento v2, precio oculto (con cobro online el monto
aparece en el interstitial) y soporte (no publica la sede). D-CF3-6 (quién crea servicios y de quién quedan) lo
reemplaza la sesión SV de CF3b ([«Ronda CF3b»](#ronda-cf3b)).

**Abierto (backlog de CF3)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| cf3 services-editor-closure | baja | C | components/configuracion/panels/practitioners/services-editor.tsx:288 | 🔴 abierto | `save` lee `rows` del closure: dos guardados seguidos pueden usar una fila vieja (AU-U1). Leer del `setRows` funcional |
| cf3 own-service-form-estatico | baja | C1 (perf) | services-editor.tsx:77 | 🟡 vigilar | `own-service-form` entra estático en `/configuracion`; pasarlo a `next/dynamic` si aprieta el tope |
| cf3 slug-reservado-no-bloquea | baja | C | lib/clinic-site-settings.ts:101 · site-panel.tsx:368 | 🟡 default | Se avisa y no se publica, pero se puede prender; bloquear en server si confunde |
| cf3 comentario-onboarding | — | C | lib/onboarding-logic.ts:20-23 | 🔴 cosmético | El comentario de `RESERVED_SLUGS` habla del subdominio `<slug>.kinesoft.app` y de `/c/<slug>`; ahora el motivo es la sede `/<slug>` (ADR-036) |
| cf3 monto-oculto-online | — | Martin | lib/public-wizard-state.ts (`amountHidden`) | 🟢 OK de Martin (05-nov) | Precio oculto + cobro online: el monto aparece recién en el interstitial antes de Mercado Pago (se deja, D-CF3-3) |
| cf3 status-cotiza-con-os | — | Martin | lib/public-booking.ts:1565 | 🟡 decide Martin | El status sin cobro muestra la cotización particular también con OS (rec.: dejarlo; antes mostraba el precio del servicio) |
| cf3 texto-consentimiento-v2 | — | Martin | lib/public-lead-contact.ts (`cf3-lead-contact-v2`) | 🟢 OK de Martin (05-nov) | Redacción de «mostrar mi WhatsApp en el turnero» (§30.7 punto 2); cambiarla = subir la versión |
| cf3 prototipo-sede | — | Martin | design_source/sede/ · components/sede/sede-page.tsx (`SEDE_SECTIONS`) | 🟢 A confirmada (05-nov) | A + grilla «Quién atiende cada día» de la B; colores por `Tenant.palette` (paleta `tmp` en CF3b) y encabezado con foto (BR-H) |
| cf3 wa-sms-profesional | — | B | — | ⏸ siguiente | Sigue diferido desde CF2 |

### <a id="ronda-cf3b"></a>Ronda CF3b (05-nov): marca TMP, servicios del consultorio, co-titular, matrícula y foto (M23/M24, ADR-037/038)

Ronda 40. Decisiones y pedidos de Martin del 05-nov sobre CF3 (handoffs en `wip-20/cf3-handoffs.md`, «CF3b»). Sesiones
BR-L (logo en la app), BR-P (paletas), BR-H (encabezado de la sede), SV (servicios), MIG2 (**M23**
`20261105120000_cf3_co_titular`), MIG3 (**M24** `20261105130000_cf3_practitioner_photo`), CT-K1/CT-K2/CT-U/CT-L
(co-titular y matrícula), CT-I (integrador), PH-S/PH-U1/PH-U2 (foto); revisor **ZA2**; fixers ZF4a, ZF4b y ZF5. M23 y
M24 **en prod desde el 05-nov** (con M22, en un solo `db:prod:deploy` antes del push de CF3 + CF3b; [RUNBOOK «M23 en
prod» y «M24 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-036 (enmendado), ADR-037 (co-titular y matrícula) y ADR-038 (foto y marca). **Gate de
CF3b ✅:** unit 9199/9199 en UTC y AR · integración completa app 4343 ✓ / owner 4287 ✓ · perf sin regresiones · build
seguro + `perf:bundle` OK con `/agenda` 179/180 y `/pacientes/[id]` 178,4/180 (**margen casi agotado**: lo próximo en
esas dos rutas va lazy o se recorta antes) · `check:actions` 448 · E2E: ver el mensaje del commit.

**Lo implementado**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf3b paleta-tmp | media | lib/brand-palettes.ts · app/globals.css (`[data-palette="tmp"]`) · components/layout/tweaks-context.tsx · site-panel.tsx · tenant-lifecycle.tsx · lib/platform-tenants.ts | 🟢 BR-P + ZF4b/ZF5 | Paleta de marca `tmp` (`#1A436C` / `#53A0AA`) que asigna solo Plataforma (`Tenant.palette`); la pintan la sede y el turnero; Apariencia la ofrece solo a los miembros de ese consultorio; «Sitio web» ofrece las 4 generales + la asignada (ADR-038). Se activa después del deploy: Plataforma → TMP → Ciclo de vida → «TMP (de marca)» |
| cf3b logo-en-la-app | baja | app/api/consultorio/logo/route.ts · lib/tenant-logo.ts · components/layout/tenant-logo.tsx · tenant-brand-context.tsx · tenant-switcher*.tsx · mobile-bar.tsx · topbar-account-menu.tsx · app/elegir-consultorio/page.tsx | 🟢 BR-L + ZF4a | Logo del consultorio en el selector del sidebar, la barra móvil, el menú de cuenta y `/elegir-consultorio`; ruta privada inmutable por `?t&v`, 308 a la canónica sin bajar bytes |
| cf3b sede-encabezado | baja | components/sede/sede-hero.tsx · sede.module.css · sede-og.ts · app/(sede)/[slug]/opengraph-image.tsx · public/sede/ · next.config.mjs | 🟢 BR-H | Foto + velo en el color del consultorio + animación CSS (quieta con reduced-motion), logo grande, OG con la foto (tracing del jpg), `/sede/:path*` una semana de cache, `sede` reservado (22 slugs) |
| cf3b servicios-para-todo-el-consultorio | media (permisos) | lib/services-schemas.ts (`serviceOwnerFor`) · lib/services.ts · lib/agenda-defaults.ts (`publicOnlyFor`) · services-panel.tsx · own-service-form.tsx · services-editor.tsx | 🟢 SV | Reemplaza D-CF3-6: Titular y profesionales crean servicios genéricos o propios con el checkbox «Para todo el consultorio» (desmarcado en «Mi agenda», marcado en Servicios). El tope de 30 cuenta solo los propios |
| cf3b co-titular | **alta** (permisos) | M23 · lib/capabilities.ts · lib/roles-core.ts · lib/team-internal.ts · lib/invitations.ts · lib/authz.ts · lib/visibility.ts · lib/dashboard.ts · lib/saas-billing-internal.ts · lib/saas-plan-change-internal.ts · lib/tenant-plan-usage.ts · users-panel.tsx · users-co-owner-logic.ts | 🟢 MIG2/CT-K1/CT-K2/CT-U/CT-I + ZF4a/ZF5 | `Membership.grantCoOwner` (solo PRACTITIONER); `account.owner` partido en owner/manage/export; nunca `account.billing`; protecciones del principal releídas en la tx; bajar de plan no deshabilita a un co-titular (fix M de CT-K2 en CT-I). ADR-037. §5.88 |
| cf3b matricula | baja | M23 · lib/user-license{,-internal,-logic,-schemas}.ts · license-section.tsx · lib/two-factor-internal.ts · security-settings.tsx | 🟢 MIG2/CT-L + ZF5 | MN + número o MP + número + provincia, en «Mi agenda» → «Matrícula»; `license.updated/cleared` en la actividad de seguridad; no se publica |
| cf3b foto-de-la-persona | **alta** (dato personal público) | M24 · lib/user-photo{,-internal,-logic}.ts · lib/photo-resize.ts · app/api/me/photo/ · app/api/public/pro-photo/ · photo-section.tsx · user-photo-context.tsx · components/ui/practitioner-photo.tsx | 🟢 MIG3/PH-S/PH-U1/PH-U2 + ZF4a/ZF4b/ZF5 | Foto por persona, opt-in por consultorio (`showPhotoPublic`), metadatos limpiados en el server, 1 día de cache pública, marco único con el logo del consultorio. ADR-038. §5.89 |

**Revisor ZA2 y auditoría de paso → fixers ZF4a / ZF4b / ZF5** (todos verificados en el archivo y en los tests
`[CF3-ZF4a*]`, `[CF3-ZF4b*]`, `[CF3-ZF5-*]`)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| za2 foto-publica-inmutable | media | app/api/public/pro-photo/[practitionerId]/route.ts | 🟢 ZF4a (`[CF3-ZF4a1]`) | El 200 iba `immutable` un año: apagar el opt-in no dejaba de mostrarla (Ley 25.326). Ahora `public, max-age=86400, s-maxage=86400` |
| za2 logo-app-query | media | app/api/consultorio/logo/route.ts | 🟢 ZF4a (`[CF3-ZF4a2]`) | `?t&v` vigentes con un parámetro de más bajaban el objeto en cada request; ahora toda query no canónica → 308 |
| za2 avatar-sentencia | baja (perf) | lib/session.ts (`loadAccessMemberships`) · app/(app)/layout.tsx | 🟢 ZF4a (`[CF3-ZF4a3]`) | `photoUpdatedAt` viaja en la foto de acceso: 0 sentencias para el avatar |
| za2 servicios-fila-entera | baja | lib/public-booking.ts:218 | 🟢 ZF4a | `select` de lo usado en el snapshot del turnero |
| za2 aviso-mp-consultorio | baja | lib/mp-connect/cron-internal.ts | 🟢 ZF4a (`[CF3-ZF4a5]`) | El REAUTH de la cuenta del consultorio iba también a Admin/co-titular, que no pueden reconectar: solo al principal |
| za2 oversight-duplicado | baja | lib/roles-core.ts (`isOversightMember`) · lib/visibility.ts · lib/dashboard.ts | 🟢 ZF4a (`[CF3-ZF4a6]`) | Un solo predicado de supervisión |
| za2 foto-sin-evento | baja | lib/user-photo-internal.ts · lib/two-factor-internal.ts · security-settings.tsx | 🟢 ZF4a (`[CF3-ZF4a7]`) | `photo.updated` / `photo.removed` en `UserSecurityEvent`, como la matrícula |
| za2 tintes-turnero | baja | components/booking/public-booking.module.css | 🟢 ZF4b (`[CF3-ZF4b1]`) | Los `rgba(31,79,190,…)` fijos pasan a `color-mix(var(--sky-700) …)`: el turnero toma la paleta TMP |
| za2 iniciales-duplicadas | baja | lib/person-initials.ts · components/ui/avatar.tsx · practitioner-photo.tsx · lib/clinic-site-logic.ts · lib/directory-logic.ts · tenant-switcher.tsx · app/elegir-consultorio/page.tsx | 🟢 ZF4b (`[CF3-ZF4b2/3]`) | 4 copias de la regla («LA» vs «AP») → `personInitials` y `tenantInitials` |
| za2 ajustes-paleta | baja | components/global/settings-modal.tsx:44 | 🟢 ZF4b (`[CF3-ZF4b4]`) | «Ajustes» arrancaba con `preferences.palette`, no con la que se ve |
| za2 upsell-a-quien-no-ve | baja | lib/tenant-modules.ts · general-panel.tsx · rooms-section.tsx · configuracion-client.tsx | 🟢 ZF4b (`[CF3-ZF4b5]`) | Quien no ve «Plan y uso» (co-titular, Admin sin «Planes y pagos») lee «Pedile al titular…» (`seesPlan`) |
| za2 logo-sede-cdn | media | app/(sede)/[slug]/logo/route.ts | 🟢 ZF5 (`[CF3-ZF5-1a/1b/1c]`) | Sin `s-maxage` el CDN no guardaba nada y cada visitante bajaba el objeto; + rate limit por IP solo en el camino que baja bytes |
| za2 co-titular-heredado | baja | lib/invite-activation-internal.ts · scripts/lib/qa-tenants-core.ts | 🟢 ZF5 (`[CF3-ZF5-2/2b]`) | Volver por invitación (o re-sembrar QA) dejaba el `grantCoOwner` viejo o chocaba con el CHECK de M23 |
| za2 dejar-paleta-de-marca | baja | components/configuracion/panels/site-panel.tsx | 🟢 ZF5 (`[CF3-ZF5-3]`) | Dejar la de marca en «Sitio web» pide confirmación: solo Plataforma la vuelve a poner (default de Martin pendiente) |
| za2 revalidacion-foto | baja (perf) | lib/user-photo.ts · lib/user-photo-internal.ts | 🟢 ZF5 (`[CF3-ZF5-4]`) | `revalidatePath("/", "layout")` purgaba todo el sitio; ahora solo la sede y el turnero de los consultorios con opt-in |
| za2 foto-cdn-404 | baja | app/api/public/pro-photo/[practitionerId]/route.ts | 🟢 ZF5 (`[CF3-ZF5-5]`) | El 308 y el 404 con `s-maxage`; test del rate limit por IP |
| za2 logo-metadatos | baja | lib/practice-assets.ts | 🟢 ZF5 (`[CF3-ZF5-6]`) | El logo es público desde CF3: se guarda sin EXIF/GPS, XMP ni bytes después del final (`stripImageMetadata`) |
| za2 reparto-del-principal | baja | lib/revenue-share.ts · lib/revenue-share-internal.ts | 🟢 ZF5 (`[CF3-ZF5-7]`) | Las reglas donde destina el principal las crea o cierra solo él (default de Martin pendiente) |
| za2 lector-sin-llamador | — | lib/user-license-internal.ts | 🟢 ZF5 | `licensesForTenantMembersInTx` borrado (sin llamadores) |

**Decisiones de Martin del 05-nov y defaults de CF3b.** Martin: diseño A de la sede, consentimiento v2, precio oculto y
soporte OK; servicios con checkbox (reemplaza D-CF3-6); marca TMP (paleta, logo en la app, encabezado con foto);
co-titular aprobado sin nada de la suscripción y con export; matrícula opcional como dato de seguridad; foto de la
persona. Defaults (rigen si Martin no dice otra cosa): un compartido creado por la vía propia queda habilitado PRIVATE
para los demás, uno por Configuración PUBLIC para todos, sin tope para compartidos; edita/borra un compartido solo
«Configuración» (SV) · en mobile, con logo, la marca del producto pasa a baldosa (BR-L) · al co-titular lo gestionan
solo el principal y Plataforma; el ex-Titular de una transferencia no queda co-titular; sin acción de Plataforma para
dar/quitar co-titular (CT-K2 D1-D3) · la matrícula vive en «Mi agenda», no en `/cuenta/seguridad` (CT-L); foto y
matrícula en la primera fila de «Mi agenda» (PH-U1) · el logo público también con el turnero abierto (PH-S, opción b) ·
reglas del principal en el reparto y confirmación al dejar la paleta de marca (ZF5) · una foto que no carga deja el
disco vacío (PH-U2, el marco no es componente de cliente) · el fondo del turnero (`--bg-public`) no cambia con la paleta
(C-F1). Recomendación de BR-H: subir el isotipo de TMP como logo.

**Abierto (backlog de CF3b)**

| Slug | Sev | Bloque | Ubicación | Estado | Detalle / destino |
|---|---|---|---|---|---|
| cf3b copy-salas-semana | baja | C | components/configuracion/panels/practitioners/week-drawer.tsx:47 | 🔴 abierto | `ROOMS_UPSELL` literal manda a «Configuración → Plan y uso» a quien no la ve → `moduleDeniedCopy(…, { seesPlan })` |
| cf3b 403-salas-plan-y-uso | baja | C | lib/authz.ts:235 (`assertModule`) | 🔴 abierto | El 403 de salas / sala de espera usa el copy por default («Plan y uso») aunque quien lo lee no tenga esa pestaña |
| cf3b iniciales-agenda | baja | C | lib/agenda-layout.ts:564 · lib/arrival-alert-state.ts:179 · lib/public-booking.ts:1494 | 🔴 abierto | Tres reglas de iniciales más (chips de la agenda, aviso de llegada, status del turnero) fuera de `lib/person-initials.ts` |
| cf3b iniciales-apellido-doble | baja | C | components/patients/profile/hero.tsx:84 | 🔴 abierto | Con apellido doble da «MG» en vez de nombre + primer apellido |
| cf3b editor-reparto-principal | baja | C | components/configuracion/panels/practitioners/revenue-share-editor.tsx | 🔴 abierto | El editor no conoce la regla del principal (ZF5): ofrece crear/cerrar y el server rechaza con su copy. Esconderlo con un booleano del loader |
| cf3b firma-metadatos | baja | C | lib/practice-assets.ts:98 | 🔴 abierto | La firma no se limpia (es privada), pero va dentro del PDF que se comparte con el paciente: pasarla por `stripImageMetadata` |
| cf3b alta-profesional-public | baja | C | lib/agenda-defaults.ts:196 (`provisionPractitionerAgenda`) | 🔴 abierto | Un profesional que entra después recibe PUBLIC (default de la tabla) un compartido que creó un colega por la vía propia (debería ser PRIVATE, como `publicOnlyFor`) |
| cf3b revoke-update-persona | baja | C | migración futura | 🔴 abierto | `REVOKE UPDATE` de `license*` y `photo*` de `UserProfile` para `kinesoft_app` (`UserProfile` no tiene RLS; hoy la barrera es el `where: { id: <sesión> }` de la app) |
| cf3b post-m24-texto | baja | INF | scripts/lib/prod-precheck-core.ts:1380 (`post.M24.checks`) | 🟡 vigilar | Compara el texto exacto de `pg_get_constraintdef` (local PG16, prod PG17): un FAIL ahí con nombre y `convalidated` OK puede ser falso → SQL manual del RUNBOOK «M24 en prod» |
| cf3b menores | baja | C | scripts/lib/qa-tenants-core.ts:485 · lib/platform-export-request.ts:43 · lib/public-profile-logic.ts:51 | 🔴 abierto | El sembrado de QA deja fotos huérfanas en el bucket; el mail del export pedido por Plataforma va solo al principal; la regex de matrícula del directorio acepta «.» o «-» solos |
| cf3b bundle-al-tope | — | C1 (perf) | `/agenda` 179/180 · `/pacientes/[id]` 178,4/180 | 🟡 vigilar | Lo próximo en esas rutas entra lazy (`next/dynamic`) o se recorta antes |

### <a id="ronda-cf4"></a>Ronda CF4 (09-nov): bug del guardado, riesgos medios, Mercado Pago listo, avisos push y roles de base (M25, ADR-039)

> En prod desde el 16-nov (push único M25…M33b).

Ronda 41. Plan §31 (brief `wip-20/brief-cf4.md` con las enmiendas E1-E4; hallazgos en `wip-20/cf4-hallazgos.md`,
revisores en `cf4-za.md` y `cf4-zb.md`). Olas: Paso 0 → W0 (MIG, **M25** `20261109120000_cf4_version_servicios_avisos`)
→ W1 (BTN, OPS, PUB, MPR, MPW, LU, PRO, PNK) → W2 (PNB, PNW, PNP, PNU, NAV, R-DR) → W3 (TPX) → W4 (E2E) → INT → Z (ZA,
ZB → ZF1, ZF2 → ZG → DOC → R-MB). Commits `e91db22`..`d92736b` en `develop`, **sin push**; **M25 solo en el Docker
local**, va sola y **antes** del push ([RUNBOOK «M25 en prod»](MIGRACIONES-RUNBOOK.md)). Diseño en ARCHITECTURE ADR-039
(avisos push por evento) y «Pasarela de pago de 15 min» (enmienda de ADR-026). **Gate ZG (10-nov) ✅:** tsc app+scripts 0 · unit 9314/9314 en UTC y AR · guard:isolation · migrate status 53 al día · integración app 4434 ✓ / owner 4378 ✓ / **service (`kinesoft_service` no-superusuario) 4434 ✓, sin GRANTs faltantes** · perf sin regresiones (62 escenarios) · build seguro + `perf:bundle` ok (/agenda 179,1/180 · /pacientes/[id] 178,5/180 · turnero ≤107,2/135) · `check:actions` 445/445 · 0 `supabase.co` en `.next/static` · E2E 100/100.

**Lo implementado (cerrado)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf4 cursor-boton-deshabilitado | media (el bug reportado) | app/globals.css · components/ui/button.tsx · practitioners/lead-editor.tsx · practitioners/inline-save.tsx · CSS locales de sala, recepción, turnero, foto y sitio | 🟢 BTN + ZF2 | «Tu anticipación del turnero» no se colgaba: desde VX F todo `.k-btn:disabled` tenía `cursor: progress` (en Windows, la flecha de «cargando») y opacidad 0,85. Ahora deshabilitado = `not-allowed` + 0,5; `progress` solo con `[aria-busy=true]` (prop `busy` de `Button`). Los editores en línea de Mi agenda dicen «Sin cambios» / «Guardado ✓». Guard en `ui-ratchets`. ZF2: `aria-busy` en el mostrador (ZB-4) y foco que no se cae al guardar (ZB-5). `[CF4-BTN1..3]` |
| cf4 m1 estado-publico-del-turno | media | lib/public-booking-read-internal.ts · app/api/booking/[id]/status/route.ts | 🟢 PUB | Solo responde para reservas del turnero (`isPublicReservation`); id validado con zod antes del rate limit y de la query; un turno del staff da 404 como uno inexistente. Sin token en la URL (D-CF4-9). `[CF4-PUB1..2]` |
| cf4 m6 getPublicClinic-rpc | media | lib/public-booking-read-internal.ts (server-only) | 🟢 PUB | `getPublicClinic`, `publicPractitionerWhere` y `getPublicBookingStatus` salieron de `"use server"`: ya no son invocables como action anónima. `[CF4-PUB3]` |
| cf4 m2-m3 servicios-que-se-pisan | media | lib/services.ts · lib/practitioner-services.ts · services-editor.tsx · M25 (`Service.updatedAt`) | 🟢 LU | Lock optimista con `expectedUpdatedAt` en `upsertPractitionerService`, `updateService` y `deleteService` (el upsert se parte en create + `updateMany` con la versión en el WHERE). Opcional: `undefined` = sin chequeo (D-CF4-10). Copy «Alguien más cambió este servicio…» y recarga. `[CF4-LU1..8]`, `[CF4-MIG1..3]` |
| cf4 m4 cron-secret-obligatorio | media | lib/env.ts (`REQUIRED_IN_PRODUCTION`) | 🟢 OPS | Sin `CRON_SECRET` el build de Production no arranca. **M5 (Upstash obligatorio) no entró** (E1: diferido por Martin); `UPSTASH_*` siguen recomendadas. `[CF4-OPS1..2]` |
| cf4 mp-a renovacion-del-token | media (plata) | lib/mp-connect/account-client.ts · cron-internal.ts | 🟢 MPR + ZF1 | Ver la fila original `cf mp-connect-withaccounttoken-carrera` (Ronda CF). `[CF4-MPR1..4]`, `[CF4-ZF1…]` |
| cf4 mp-b pasarela-de-15-min | **alta** (plata) | lib/booking-capacity.ts · lib/online-charge-logic.ts (`paidWithinHold`) · lib/booking-late-confirm-internal.ts · lib/mp-connect/consume.ts · lib/public-booking-return-internal.ts · lib/booking-visibility.ts · lib/booking-lapsed-hold-internal.ts | 🟢 MPW + TPX + ZF1 | Cobro obligatorio = sin pago no hay turno (D-CF4-11). Cierra `cupo-1-toctou` (C). Detalle en ARCHITECTURE «Pasarela de pago de 15 min». `[CF4-MPW1..3]`, `[CF4-TPX1..4]` |
| cf4 mp-c pago-de-turno-cancelado | baja (plata) | lib/online-charge-logic.ts | 🟢 MPW | Ver `t5z cancelled-authorized-aprobado` (Ronda T5). D-CF4-8 |
| cf4 mp-d deleteTenantDeep-onlinecharge | baja | lib/tenant-factory.ts | 🟢 MPW | La rama de programas ajenos borra `OnlineCharge` (solo tests y QA). `[CF4-MPW9]` |
| cf4 mp-e online-payments-settings-rpc | baja | lib/online-payments-settings-internal.ts | 🟢 MPR | Ver `pv online-payments-settings-rpc` (Ronda PV) |
| cf4 avisos-push-por-evento | media | lib/notification-prefs.ts · lib/push-events-{logic,internal}.ts · lib/booking-events-internal.ts · lib/bookings*.ts · lib/patients.ts · avisos-panel.tsx | 🟢 PNK/PNB/PNW/PNP/PNU | 4 eventos por persona, un push por destinatario y commit, sin PHI, 0 sentencias sin VAPID. ADR-039. `[CF4-PNK1..16]`, `[CF4-PNB1..5]`, `[CF4-PNW1..3]`, `[CF4-PNP1..4]` |
| cf4 profesional | baja | lib/role-label.ts y consumidores | 🟢 PRO | «Kinesiólogo» → «Profesional» donde nombra a la persona (cierra ZB-5 de CF2). Quedan la vertical, la disciplina y la landing |
| cf4 diagnostico-fuera | baja | lib/nav.ts · app/(app)/diagnostico/page.tsx | 🟢 NAV + ZF2 | Fuera del menú, la barra inferior, «Más» y ⌘K; `/diagnostico` → `/dashboard`. El módulo y el código quedan. ZF2 devolvió «diagnóstico» a la ayuda de la vertical en el alta (ZB-12) |
| cf4 nuevo-servicio-inalcanzable | media (UX) | lib/nav.ts · profile-menu · topbar-account-menu · service-section.tsx · slot-picker.tsx · mi-agenda-panel.tsx · services-editor.tsx | 🟢 NAV + LU + PNU + ZF2 | «Configuración» para todo miembro (abre en su pestaña personal); «Mi agenda» en el menú de cuenta; avisos «sin servicios» según el rol (`?tab=mi-agenda#servicios`); «Servicios y precios» primera sección; «Crear mi primer servicio». ZF2: el ancla baja después de cargar (ZB-7) y un solo primario con 0 servicios (ZB-6) |
| cf4 roles-de-base-herramientas | media (seguridad) | lib/platform-system-*.ts · system-view · scripts/prod-precheck* (`--roles`) · prisma/roles.local.sql · `test:integration:service` · CI · lib/db.ts | 🟢 OPS + ZF1 | Sistema → «Base de datos» muestra con qué rol entra cada conexión; `db:prod:precheck -- --roles` (solo lectura); `kinesoft_service` local no-superusuario y su corrida de integración. ZF1 (fila 5): `DATABASE_URL_SERVICE=""` ya no cae al rol de la app (`||` + `trim`). El cambio en prod lo hace Martin ([DEPLOYMENT §1](DEPLOYMENT.md)) |
| za-1 reserva-vencida-bloquea | media | lib/booking-lapsed-hold-internal.ts · lib/bookings{,-core}.ts · lib/plans-engine-internal.ts | 🟢 ZF1 | La reserva vencida oculta seguía bloqueando el alta del staff para ese paciente en ese instante: el alta suelta, el lote y el motor de planes la liberan en la misma tx (orden C2) y `checkPatientOverlap` la ignora. `cf4-zf1-lapsed-holds` |
| za-2 superficies-sin-ocultar | media | lib/dashboard.ts · lib/patients-list-internal.ts · lib/search.ts | 🟢 ZF1 | Inicio, lista de Pacientes («Próximo turno») y ⌘K ya no muestran reservas vencidas (`notLapsedPublicHoldWhere/Sql`) |
| za-3 refresh-abortado | baja | lib/mp-connect/account-client.ts | 🟢 ZF1 | `lock_timeout` 5 s y log `mp_connect.refresh.tx_aborted_after_exchange` (fila 32: mirar si aparece) |
| za-4/5 ok-y-reintento-sin-tope | baja | lib/public-booking-return-internal.ts · lib/public-booking-charge-internal.ts | 🟢 ZF1 | Tope por reserva (`pub:return:b:<id>`) además del de IP; corta si el cobro no está ACTIVE/AUTHORIZED; la preferencia del reintento se guarda con CAS. `cf4-zf1-public-return` |
| zb-1/2/8/9/10/11/13 copys | baja | avisos-panel/logic · mi-agenda-logic · configuracion-page-loader · booking-result.tsx · status-tag.tsx · services-hint.ts | 🟢 ZF2 | «Avisos» sin dispositivos contradictorios ni pestaña vacía sin VAPID; copys del resultado del pago y del tooltip sin afirmar que el horario «se liberó» a los 15 min; separador «›» en los caminos nuevos |

**Decisiones con default (rigen si Martin no dice otra cosa; plan §31.12):** D-CF4-1 preferencias por persona, todo
prendido (`NULL`) · D-CF4-2 destinatarios de «Paciente nuevo» · D-CF4-3 qué no avisa (turnos de hace > 1 h, ausente,
reactivar, «Llamar», «En atención», lo propio, las `pub:` al crearse) · **D-CF4-4: enmienda D-CF2-20** (un turno cargado
por el staff ahora manda push al profesional; mail no) · D-CF4-5 pestaña «Avisos» · D-CF4-6 cualquier miembro (menos
soporte) registra dispositivos · D-CF4-7 la campana no cambia · D-CF4-8 turno muerto + pago (`mark-paid` /
`revert-authorized`) · D-CF4-9 sin token en la URL de estado · D-CF4-10 `expectedUpdatedAt` opcional · **D-CF4-11:
pasarela de 15 min + 10 de margen para el cupo; reemplaza TP-D24** (hold de 30 min y «confirmar aunque haya vencido»).

**Abierto y decisiones** (numeración de `wip-20/cf4-hallazgos.md`)

| # | Sev | Bloque | Qué | Recomendación | Estado |
|---|---|---|---|---|---|
| 1 | media | INF | Upstash diferido: `UPSTASH_*` siguen recomendadas, el rate limit es por lambda | Volverlas obligatorias cuando Martin las cargue | ⏸ diferido (Martin) |
| 2 | — | INF | El `--pre` da M22-M24 por aplicadas en prod | Confirmarlo con el primer `--pre` de Martin | 🟡 vigilar |
| 3 | — | INF | `post.M25.checks` compara texto de PG16 local contra PG17 de prod | Un FAIL solo por definición, con el CHECK presente y convalidado, se revisa a ojo (RUNBOOK) | 🟡 vigilar |
| 4, 26, 29 | baja | C (pulido) | Otros «Guardar» sin «Sin cambios» (general, directorio, matrícula, prestadoras, especialidades, reparto, «Reglas de la agenda»); ~128 archivos deshabilitan mientras guardan sin `busy` y muestran `not-allowed` (ZB-3) | Tanda de pulido: `busy` en los submit + ratchet | 🟢 CF5: núcleo en CF5a (`[CF5-A*]`), adopción en CF5b; ratchets en 0 / 0 |
| **6** | — | INF | CI: la corrida con RLS usa también `DATABASE_URL_SERVICE=kinesoft_service` | Aprobar (no suma minutos) | 🟢 aprobado por Martin (10-nov, decisión 5 de CF5) |
| 7 | — | INF | Antes de `test:integration:service` hay que re-aplicar `prisma/roles.local.sql` en cada máquina | — | informativa |
| 10 | — | — | Con la pasarela, el webhook sostiene los locks de agenda: un alta del staff en ese horario espera (ms; bajo carga extrema puede pasar 5 s) | El invariante se cumple | informativa |
| 12 | media (plata) | B | Si un pedido o el webhook (no el cron) marca la cuenta de MP como «reconectá», nadie avisa al profesional (ya pasaba) | Encolar el aviso post-commit cuando `marked`, o que el cron avise a las REAUTH sin aviso | 🟢 CF5a MPX (ver «Ronda CF5», `cf5 aviso-reconecta`) |
| 13 | — | — | Tests que espían el `prismaService` global (`wa-s3-webhook`, `wa-s4-reminders`) pueden contaminar en `singleFork` | Revisar si aparecen fallas cruzadas | informativa |
| 19 | — | — | Si el turnero crea la ficha y el turno falla después, esa ficha no avisa «Paciente nuevo» | Aceptar | informativa |
| 20, 21, 22, 27 | — | — | Sin VAPID la tarjeta de eventos se oculta · `updateNotificationPrefs` acepta a cualquier miembro · ⌘K sigue mostrando condiciones · el E2E no tiene VAPID (los 4 interruptores van por render + QA) | Dejar así | default |
| **23** | baja | — | Bloqueo creado mientras la reserva todavía retiene el cupo: un pago a tiempo confirma igual; el bloqueo solo frena el camino tardío | Dejar así (la alternativa suma ~6 sentencias por pago) | 🟢 Martin (10-nov): avisar y anular; CF5a HOLD/BLK/EXC (`cf5 bloqueos-anulan-reservas`) |
| **24** | baja (plata) | — | «Intentar de nuevo» en `/pending` con un pago que MP todavía procesa puede dar un segundo pago (entra como «Pago duplicado») | Dejar así | 🟢 Martin (10-nov): sin cobro duplicado; CF5a PUB (`cf5 pagar-sin-doble-cobro`) |
| 25 | — | — | Reservas con la key pre-A2 no se ocultan como vencidas (en prod no hay desde el reset) | — | informativa |
| **28** | baja (plata) | — | Dos reglas para «turno sin vida + pago completo»: cancelado por el staff → PAID (se ve en Caja, D-CF4-8); pagado fuera de término → CANCELLED + UNPAID (solo en Cobros) (ZA-6) | Unificar con D-CF4-8 (`cancel-lapsed` + `mark-paid`) o anotarlo como intencional | 🟢 Martin (10-nov): unificar; CF5a K (D-CF5-1) |
| 30 | baja | C (pulido) | Separadores mezclados: «→» en 158 lugares, «›» en 41 (`lib/bookings-constants.ts:48`) | Unificar a «›» | 🟢 superada: Martin (10-nov) decidió quitar los separadores de ruta (links); núcleo en CF5a, adopción en CF5b, separadores en 0 |
| 31 | baja | INF | Reintento de pago: dos instancias a la vez todavía pueden crear dos preferencias (el CAS guarda una y vence la otra) | Hasta Upstash (o claim con columna = migración) | ⏸ Upstash |
| 32 | — | — | Refresh de MP: no se agregó «no marcar REAUTH ante `invalid_grant` con un refresh de < 1 min» | Mirar el log en prod antes | informativa |
| 33 | — | — | Inicio cachea 60 s: una reserva que vence en ese minuto puede verse hasta el próximo refresco | Aceptable | informativa |
| 34 | baja | C | `suggestNextFreeSlot` con paciente trata una reserva vencida como duplicado (no sugiere ese instante; el alta anda) | Pulido | 🔴 abierto |

Cerradas en la corrida: 5 (ZF1), 8 y 9 (TPX: el pago tardío cancela la reserva y el veredicto mira bloqueos), 11 (TPX),
14 (dato local), 15 (el camino no existe), 16 (PNU), 17 y 18 (se mantienen). Revisado sin hallazgos por ZA y ZB: M1/M6,
CAS de servicios, orden de locks del webhook y `/ok`, PHI y destinatarios del push, `--roles` READ ONLY, «Profesional»,
menú, cuenta regresiva y bundle (`/agenda` solo suma ~1 kB dentro del modal diferido).

### <a id="ronda-cf5"></a>Ronda CF5 (10-nov): guardado que responde, Mercado Pago sin huecos y Mes con Turnos y Carga (M26)

> En prod desde el 16-nov (push único M25…M33b).

Ronda 42. Plan §32 (brief `wip-20/brief-cf5.md` con las enmiendas E1-E9; diseños literales en
`wip-20/cf5-design-{ux,mon,mes}.md`; hallazgos en `wip-20/cf5-hallazgos.md`). Tres tandas con su cierre: **CF5a** (A-W0 →
MON-W0 **M26** `20261110120000_cf5_cobros_imputacion` → MON-W1..W3 → E2E → Z), **CF5b** (UX W1, W2) y **CF5c** (Mes).
**CF5a ✅ en develop** (commits `458c87c`..`bec01de` sobre `eccd10e`, más los fixers ZF1-ZF3 del cierre en el working
tree), **sin push**; **M26 solo en el Docker local**, va con su runbook y **antes** del push
([RUNBOOK «M26 en prod»](MIGRACIONES-RUNBOOK.md)). Revisores de solo lectura `wip-20/cf5-za.md` (plata, concurrencia,
RLS, M26) y `cf5-zb.md` (UI, copy, a11y, bundle). Diseño en ARCHITECTURE ADR-040 y la enmienda C2 (1e) de ADR-004.
**CF5b ✅ y CF5c ✅ en develop** (CF5b: `9f1d819` A-W1, `b2dd0cc` A-W2, `a607566` Z; CF5c: `d62fed2` MES-W0, `ac336c3`
MES-W1, `8e4b497` MES-W2, `57907c6` Z), sin migración y **sin push**. Revisores de solo lectura `wip-20/cf5-zb.md` (ZB2:
guardado, 2FA, links, bundle de CF5b) y `wip-20/cf5c-zm.md` (ZM: PHI, server, UX y a11y del Mes). **Gate ZG de CF5b/CF5c (10-nov) ✅:** tsc app+scripts 0 · unit 9941 en UTC y AR (ratchets de guardado, separadores y `cf5-confirm-before-await` en 0) · guard:isolation · migrate status 54 al día · integración app 4582 ✓ / owner 4526 ✓ / service 4582 ✓ · perf sin regresiones (66 escenarios; Mes: Turnos +1 sentencia, 14 ms de DB) · build seguro + `perf:bundle` sin excesos (/agenda 175,0/180 · /seguimiento/[sessionId] 170,0 · /pacientes/[id] 169,1 · /cobros 152,6) · `check:actions` 449/449 · 0 `supabase.co` · E2E 120/120. Revisor final (FR-1..6) y correctores ZF6/ZF7 aplicados: el «Desconectar» de Mercado Pago (propio y del consultorio) se colgaba (confirm dentro de la transition del guardado), y cambiar la obra social con copago propio no hacía nada (bug en prod desde el 16-oct, `<form action>` → `onSubmit`); ratchet estático nuevo. Bundle: chunk nombrado por layout de sección (`next.config.mjs` `withShellChunks`) para que layout y página no bajen dos veces los mismos módulos (/agenda había llegado a 184,9). **Gate ZG de CF5a (10-nov) ✅:** tsc app+scripts 0 · unit 9583 en UTC y AR · guard:isolation · migrate status 54 al día · integración app 4564 ✓ / owner 4508 ✓ / service 4564 ✓ · perf sin regresiones (62 escenarios) · build seguro + `perf:bundle` sin excesos (/agenda 179,4/180 · /pacientes/[id] 178,9/180 · /cobros 162,6 · turnero ≤107,9/135) · `check:actions` 448/448 · 0 `supabase.co` en `.next/static` · E2E 107/107.

**Decisiones de Martin (10-nov), cierran las 6 abiertas de CF4 (filas 6, 23, 24, 28 de la Ronda CF4):**

| # | Tema | Decisión |
|---|---|---|
| 1 | Guardado | Todo guardar/crear: carga al instante, aviso cuando corresponde y refresco del cambio; «Sin cambios»; **los separadores de ruta se quitan** (pasan a links) |
| 2 | Pago tardío / cobro sin turno | **Unificar** (visible en Caja y Facturación) e **imputar un cobro a un turno impago**, exacto o **parcial**, siempre del **mismo profesional**; de otro profesional, se reintegra |
| 3 | Bloqueo durante la pasarela | **Avisar antes y anular** la reserva temporal; el paciente ve «El profesional bloqueó ese horario. Elegí otro.» |
| 4 | Reintento | Segundo intento sí, **sin cobro duplicado**: se consulta Mercado Pago antes de reabrir y un duplicado se **reintegra solo** |
| 5 | CI con el rol service | Aprobado |
| 6 | Aviso «Reconectá tu Mercado Pago» | También desde un pedido o el webhook, no solo el cron |
| 7 | Pulido | Botones y separadores; **la Secretaria ve su nombre** en el Inicio |
| 8 | Reintegrar | Lo hace **el dueño de la cuenta** (el profesional; la del consultorio, el Titular con 2FA) |
| 9 | Inicio sin agenda propia | **Números de todo el consultorio**; confirmado pasado = realizado; cancelado ≠ ausente |
| 10 | Mes «Turnos» | «10:30 Martina G.» para **quien ve la Semana**; el apellido completo no sale del server (enmienda D-CF2-7) |
| 11 | Mes | Dos modos, **Turnos** y **Carga** |
| 12 | Orden | Núcleo de A → B → resto de A → C |

**Lo implementado en CF5a (cerrado)**

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf5 nucleo-del-guardado | media (el bug de «Algo salió mal») | lib/save-action-core.ts · hooks/use-save-action.ts · components/ui/save-button.tsx · components/ui/button.tsx (`busyText`) · components/layout/write-rejection-net.tsx · app/(app)/layout.tsx | 🟢 A + INT + ZF2/ZF3 | `useSaveAction`: el botón tocado pasa a «Guardando…» en el mismo clic (compuerta sincrónica: el doble clic no manda dos veces), `runSave` nunca tira (red caída, action redactada o modo solo lectura dan un mensaje, no el error boundary), aviso o «Guardado ✓» según la regla del JSDoc, «Sin cambios» con `aria-disabled`. Red global `WriteRejectionNet` en el layout para lo que escapa del hook (dedupe por id de toast). ZF2: cancelar la 2FA no es error (ZB-9). Ratchets que solo bajan (`unguardedTransitions` 142 → 127, `primaryActionWithoutBusy` 136 → 128) y archivos de UI nuevos en cero. Ver ARCHITECTURE «Núcleo del guardado». `[CF5-A*]`, `[CF5-ZF2-9]` |
| cf5 links-en-lugar-de-separadores | baja | lib/path-hints.ts · components/ui/path-hint-link.tsx · components/configuracion/config-tab-nav.tsx · configuracion-client.tsx · controls.tsx | 🟢 B (núcleo) + ZF2 | El núcleo: `PathHint` con texto sin «→/›», link que cambia de pestaña en Configuración sin recargar (respeta el dirty-guard) y texto sin link si el lector no puede abrir la pestaña (falla cerrado). ZF2: el foco y el scroll van al destino (ZB-6). Adoptado en todas las pantallas en CF5b (filas 6 y 8, abajo). `[CF5-B*]`, `[CF5-ZF2-6]` |
| cf5 inicio-numeros-reales | media | lib/dashboard.ts · lib/dashboard-logic.ts · lib/dashboard-kpi-options.ts · components/screens/dashboard-screen.tsx · kpi-view.ts · sessions-chart.tsx · pin-kpi-* · settings-modal.tsx · recent-patient-menu.tsx | 🟢 D + ZF3 | Quien no tiene agenda propia ve los números de todo el consultorio (decisión 9); confirmado pasado = realizado, cancelado ≠ ausente (`bookingOutcome`); saludo con `Practitioner.honorific` («Hola, María» para la Secretaria); «Pacientes con plan en curso»; KPIs y recordatorio de planes solo con `plans.manage` (también en «Ajustes» y el selector, ZB-11); «Próximos turnos» desde ahora (ZB-7, cierra la fila 1); «Hoy hay N…» con números del consultorio (ZB-8); fijar indicadores, recordatorio y menú rápido sin tirar Inicio (ZB-3/5/10/14). `[CF5-D*]`, `[CF5-ZF3-*]` |
| cf5 m26 imputacion-de-cobros | **alta** (plata) | prisma/migrations/20261110120000_cf5_cobros_imputacion · lib/online-charge-imputation-{logic,internal}.ts · lib/online-charge-actions.ts · components/payments/impute-charge-drawer.tsx | 🟢 MIG + K + IMP + ACT + UIM | Un cobro PAID sin turno vivo (pago tardío, turno cancelado o ausente, link libre) se imputa a un turno impago del **mismo paciente y profesional**, exacto (FULL: el turno queda PAID por Mercado Pago) o parcial (cuenta como seña), sin excedente. Columnas `imputed*` write-once (M26); el guard valida destino vivo, paciente y profesional; FK compuesta. Todos los chequeos antes de la primera escritura (desvío del diseño, anotado en ADR-040). Quien cobra para ese profesional; soporte nunca. ADR-040. `[CF5-MIG1..6]`, `[CF5-K*]`, `[CF5-IMP*]`, `[CF5-ACT*]`, `[CF5-UIM*]` |
| cf5 pago-tardio-visible | media (plata) | lib/online-charge-logic.ts (`bookingEffectFor`) | 🟢 K (D-CF5-1) | Cierra la fila 28 de CF4: un FULL pagado fuera de término queda `cancel-lapsed` + `mark-paid` (se ve en Caja y Facturación), igual que «turno muerto + pago» (D-CF4-8). La seña sigue igual |
| cf5 reintegro-desde-la-app | **alta** (plata) | lib/online-charge-refund-internal.ts · lib/online-charge-actions.ts · lib/mp-connect/account-client.ts · components/payments/use-refund-charge.tsx · cobros-client · facturacion-view · booking-money-section | 🟢 MPX + MPW + ACT + UIM + ZF1 + ZF2 | Reintegro **total** por el dueño de la cuenta: el profesional la suya; la del consultorio, el Titular con step-up (`StepUpProvider` en las 3 superficies: ZB-1, **alta**, ZF2). Marca `requested` y commitea; el POST a MP va después, con clave fija `kinesoft-refund-<id>`; el estado lo escribe el consumidor con un solo aviso «Reintegro registrado». ZF1 (ZA-1): un `requested` de más de 15 min se puede reintentar con la misma clave (no reintegra dos veces). `[CF5-MPW*]`, `[CF5-ACT*]`, `[CF5-ZA1]`, `[CF5-ZF2-1]` |
| cf5 reintegro-automatico-de-duplicados | media (plata) | lib/mp-connect/consume.ts · lib/online-charge-refund-internal.ts (`autoRefundDuplicates`, `retryPendingDuplicateRefunds`) · cron-internal.ts | 🟢 MPW + ZF1 | Solo el aprobado de **otro** pago sobre un cobro que ya tiene comprobante (D-CF5-8), con clave `kinesoft-dup-<cobro>-<pago>`, después del commit y con presupuesto de tiempo; lo que falla lo barre el cron. «Turno ya cobrado a mano» sigue con aviso + «Reintegrar» a mano. ZF1 (ZA-2): pagar un link que anuló una imputación parcial cuenta como duplicado (aviso con «Reintegrar»). `[CF5-MPW*]`, `[CF5-ZA2]` |
| cf5 bloqueos-anulan-reservas | media (plata/agenda) | lib/slot-holds-{logic,internal}.ts · lib/time-blocks.ts · lib/practitioner-schedule.ts · lib/bookings-cancel-internal.ts · lib/payment-holds-confirm.ts · payment-holds-warning.tsx · block-mode.tsx · day-lock-dialog.tsx · exceptions-editor.tsx | 🟢 HOLD + BLK + EXC + UIB + ZF2 | «Bloquear horario», el candado del día, el día cerrado y el horario especial **avisan antes** si hay reservas del turnero pagándose y, con «Bloquear igual», las anulan (`slot_blocked`); un AUTHORIZED no se anula (lo cubre el respaldo de la confirmación). La confirmación mira bloqueos y excepciones con los locks de cupo tomados, también con la reserva reteniendo cupo (cierra la fila 23 de CF4). `upsertException` toma el cupo primero (C2 (1e)). El bloqueo de sala no anula. ZF2: foco en «Volver» (ZB-5) y rótulos «Borrar igual» / «Guardar igual» (ZB-13). `[CF5-HOLD*]`, `[CF5-BLK*]`, `[CF5-EXC*]`, `[CF5-UIB*]` |
| cf5 pagar-sin-doble-cobro | **alta** (plata) | app/(booking)/booking/[id]/pagar/route.ts · lib/public-booking-retry-internal.ts · lib/public-booking-payment.ts · components/booking/booking-result.tsx | 🟢 PUBK + PUB + UIP + RACE | «Intentar de nuevo» es un form POST a `/pagar` (antes un `next/link` que prefetcheaba): vence la preferencia, **busca en MP** si ya hubo un pago, lo consume y recién ahí reabre; si la búsqueda falla, no reabre (falla cerrado → `verify`). Tope propio `pub:pay:b:<id>`. **H-RACE-1 (doble cobro real)**: el webhook del primer pago podía entrar entre la relectura y la reapertura; ahora relee después de reabrir y la vuelve a vencer (`[CF5-RACE6]`, 3 roles). El paciente ve «El profesional bloqueó ese horario. Elegí otro.»; un AUTHORIZED que vuelve por `/failed` dice «Procesando» (fila 32). Cierra la fila 24 de CF4. `[CF5-PUB*]`, `[CF5-UIP*]`, `[CF5-RACE*]` |
| cf5 webhook-turno-efectivo | media (plata) | lib/mp-connect/consume.ts | 🟢 MPW | La rama `?acct=` lockea el turno **efectivo** (relock con 2 reintentos y después 503), escribe `rawPayload.flags` y `duplicates` en la misma escritura del intento (antes `flags` se leía y nunca se escribía: «Monto distinto» casi nunca salía), y corre `slotBlockedInTx` con los locks de cupo. Firma, anti-replay, redact y la rama legada sin cambios (§5.4, enmienda abajo). `[CF5-MPW*]` |
| cf5 aviso-reconecta | media (plata) | lib/mp-connect/account-client.ts · lib/mp-connect/reauth-notify-internal.ts · consume.ts | 🟢 MPX + MPW | Cierra la fila 12 de CF4: un 401 con token vigente fuerza **un** refresh; `invalid_grant` marca REAUTH y avisa «Reconectá tu Mercado Pago» también desde un pedido o el webhook (no solo el cron), sin repetirlo si hay uno igual sin leer de los últimos 10 min. Un 403 (sin scope `write`) se muestra como «reconectá» sin marcar la cuenta. `[CF5-MPX*]` |
| cf5 lecturas-efectivas | media (plata) | lib/online-charge-effective-sql.ts · caja-internal.ts · dashboard.ts (Ingresos) · patients-profile-internal.ts (Facturación) · bookings.ts (`toggleBilling`) · payment-links.ts · tenant-export-logic.ts · plan-pricing.ts · cobros-view.ts · online-charges-{read,view}.ts | 🟢 EFF + BK + RD | Toda lectura de plata por turno usa el turno y el efecto **efectivos** (`COALESCE(imputedBookingId, bookingId)` / `COALESCE(imputedKind, kind)`) con los helpers únicos; ratchet de EFF contra `"bookingId" =` crudos. Los EXISTS «¿tiene cobro?» (borrar turno, cambiar paciente) miran las dos columnas (fila 14). Chips nuevos en Cobros (fila 12). **P7 enmendado (D-CF5-14):** el saldo del plan cuenta la seña de turnos impagos (abajo). `[CF5-EFF*]`, `[CF5-BK*]`, `[CF5-RD*]` |
| cf5 drawers-apilados | media | components/ui/drawer.tsx | 🟢 ZF2 (ZB-2) | Esc cierra solo el drawer de arriba (pila a nivel de módulo, como `modal.tsx`): el de imputar dentro del del turno ya no se saltea el dirty-guard. Cierra también el «Esc cierra los dos drawers» de `t5-bajos-c` |

**Lo implementado en CF5b (cerrado)** (sesiones A-W1: T, M, P, H, G, U, V, R; A-W2: L, S, F, X, Y; cierre Z con ZB2)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf5b guardado-area-por-area | media (el bug de «Algo salió mal») | components/agenda/booking-drawer/* · booking-modal/* (`create-footer.tsx` nuevo) · day-lock/* · components/patients/** · seguimiento/* · clinical-notes/* · configuracion/panels/** · planes/** (`plan-save.ts`) · sala/cobros/caja/payments · fichas, biblioteca, cuenta, layout/tweaks-context | 🟢 T + M + P + H + G + U + V + R + L + S + F + Z | Toda escritura del cliente de `(app)` pasa por `useSaveAction`: solo el botón tocado dice «Guardando…» (keys por acción: `status:<S>`, `reception:<a>`, `delete`…), un throw nunca llega al error boundary, toasts según §1d (drawer o modal que cierra, borrar, lote, crear y navegar) y «Guardado ✓» sin toast en los editores en línea (`SaveButton` con «Sin cambios»). Cancelar la 2FA es silencioso también en Usuarios, plan y Facturación (fila 55) y en el step-up propio de MP del consultorio y WhatsApp (ZB2-2, `[CF5-ZB2-2]`). Plantillas recargan dentro del guardado (ZB2-3). Cada sesión deja sus archivos en cero (`tests/unit/cf5-<sesión>-zero.test.ts`) |
| cf5b superficies-livianas | media | hooks/use-light-save.ts · onboarding · portal · turnero · `/invite` · login/alta | 🟢 F + ZF5 | `useLightSave`: lo mismo que el hook en lo que importa (sin throw al boundary, botón ocupado, sin doble envío) sin `step-up-modal`/framer/toast, prohibidos en superficies públicas (C-F3.5) y fuera de sus presupuestos (turnero ≤135, portal ≤125, onboarding ≤160). El copy repite `SAVE_COPY` y `[CF5-F2]` fija que no se separen; `[CF5-F3]`: no importa `use-save-action`. ZF5 (fila 62): de `components/screens/light-save.ts` a `hooks/`. `hero.tsx`, `share-patient-button.tsx` y `public-booking-switch.tsx` usan try/catch + `busy` explícito porque cargan estáticos en `/pacientes/[id]` o en el menú de todas las rutas (fila 52) |
| cf5b plataforma | baja | components/plataforma/use-platform-save.ts · components/plataforma/** · app/(platform)/** | 🟢 Y | `usePlatformSave`: el hook con `fn` envuelta en `usePlatformAction()` (re-verificación TOTP de Plataforma + step-up por usuario ya compuestos), así que **no** usa el `stepUp` del hook (si no, dos veces el mismo step-up). Cancelar cualquiera de los dos modales = sin aviso. `[CF5-Y*]` |
| cf5b ficha-recarga-planes-y-saldos | media (**el bug pedido por Martin**) | components/patients/profile/views/turnos-view-logic.ts · turnos-view · perfil | 🟢 P | Ficha › Turnos: un cambio de estado o un borrado exitoso llama `onChanged`, que recarga planes y saldos (antes quedaban viejos hasta recargar la página). Toast con `statusToastPayload`. `[CF5-P*]` (fila 51) |
| cf5b ratchets-en-cero | — | tests/unit/cf5-save-ratchets{.test.ts,.baseline.json} · tests/unit/cf5-path-separators.test.ts | 🟢 INT + Z | `unguardedTransitions` / `primaryActionWithoutBusy`: 142 / 136 (`eccd10e`) → 127 / 128 (CF5a) → **0 / 0**; separadores de ruta 70 → 49 (A-W1) → **0** (A-W2). **Fijados en cero:** ya no se regraban; un caso nuevo es un error (usar el hook o, en superficies livianas, `useLightSave` / try-catch + `busy`) (fila 65) |
| cf5b links-adoptados | baja | lib/path-hints.ts · PathHintLink en cada panel · general-panel (`#funciones`) · support-access-panel (`#accesos`) · practitioner-panel (`subTabFromHash`, `#horarios`/`#excepciones`) · day-lock-form.ts | 🟢 G + R + V + M + Z | Todos los «X → Y» de ruta son links (afuera de Configuración «… de Configuración», adentro solo el destino); anclas que faltaban (cierra filas 6 y 8). Los caminos fuera de la app (Supabase, iOS «Compartir», Tweaks) se reescribieron en prosa. ZB2-1: `PLAN_CHANGE_HINT` es literal en `lib/tenant-modules.ts` y `lib/path-hints` ya no entra al first-load de todo `(app)` (`[CF5-ZB2-1a/b]`). Candado: con «Mantener» el resumen nombra las reservas anuladas una sola vez (cierra la fila 35) |
| cf5b mails-y-copy-del-server | baja | lib/email/templates{,-bookings,-billing,-support}.ts · lib/whatsapp/* · lib/{bookings-constants,tenant-modules,team-internal,tickets-types,plan-editor-state,reception-displays-types}.ts · legales · faq | 🟢 X | Mails sin «Configuración → …»: el lugar va en texto («Facturación, en Configuración») y el botón lleva con **URL absoluta** a la misma pestaña; «Nuevo turno online» suma «Configurar mis avisos» (fila 61). En texto plano (errores, push) `pathHintText`. Legales: solo cambió cómo se nombra el camino, sin subir `LEGAL_VERSION` (fila 59). Enmienda C13 de Planes (fila 60, abajo). `[CF5-X*]` |

**Lo implementado en CF5c (cerrado)** (MES-W0 contratos → MES-W1 L, T, V, AC → MES-W2 S, LD, UI, PF → Z con ZM y ZF5)

| Slug | Sev | Ubicación | Estado | Cierre |
|---|---|---|---|---|
| cf5c mes-turnos | media (PHI) | lib/agenda-month{,-types,-schemas,-internal}.ts · lib/agenda-month-turnos.ts · components/agenda/views/month-view.tsx | 🟢 MES-T + S + UI + ZF5 | Modo «Turnos»: hasta 3 por día (2 en compacta) de los profesionales elegidos, «10:30 Martina G.» + «+N más»; ausentes ocultos (D-CF5-MES9). **Nombre corto armado en el server** con `shortPatientName` (D-CF5-MES1, **enmienda D-CF2-7**): el apellido completo no viaja, solo lo ve quien tiene `agenda.viewAll` (la misma información que la Semana). ZF5 (ZM-3): un invitado «Apellido, Nombre» se normaliza antes de acortar. «Pendiente» y «Sobreturno» se ven además de oírse (ZM-4). +1 sentencia (pacientes de los elegidos). `[CF5-MES*]` |
| cf5c mes-carga | media | lib/agenda-month-load.ts · month-view.tsx · month-view.module.css | 🟢 MES-L + S + UI | Modo «Carga»: **% ocupado = minutos ocupados / minutos disponibles** (D-CF5-MES3). Disponibles = franjas del día después de excepciones y bloqueos en la sede elegida (`workingRanges`); ocupados por profesional: con tope N/X cada intervalo aporta min(1, turnos que empiezan / N) × su parte en la franja, sin tope el tiempo cubierto por al menos un turno. Nunca pasa de 100 %: sobreturnos y fuera de franja van a «▲». Varios profesionales = Σ/Σ. Sin tope se mide por tiempo (D-CF5-MES4); día sin atención o bloqueado entero sin % (MES5); tope de hoy para todo el mes (MES6). 5 niveles fijos por quintil con el «62 %» siempre visible, resumen por semana ISO («sem 46 · 62 % ocupado») y total del mes. +0 sentencias |
| cf5c mes-contrato-include | — | lib/agenda-month.ts (`getAgendaMonthSummary`, `getAgendaMonthDayList`) · lib/agenda-page-loader.ts · lib/preferences-constants.ts (`agendaPrefs.monthMode`) | 🟢 MES-W0 + S + LD | Una sola acción con `include: "turnos" \| "carga"`: la base viaja siempre y los extras salen de la misma fila de Booking (conteos y turnos coinciden por construcción). `getAgendaMonthDayList` (lista completa del día, ≤60, para mobile) con la misma puerta, sede y selección. El loader pide el modo guardado (default «Turnos», D-CF5-MES7). Presupuestos medidos en ARCHITECTURE «Mes con Turnos y Carga» |
| cf5c mes-abre-el-dia | media | components/agenda/agenda-client.tsx · lib/agenda-client-state.ts | 🟢 MES-AC | Tocar un turno (mobile) lleva al Día con el drawer abierto por `?open=`: un efecto nuevo en `agenda-client`, porque un `router.push` dentro de `/agenda` no remonta la página (Next arma la key sin search params). Δ first-load de `/agenda` +0,12 kB (techo 0,15) |
| cf5c mes-mobile | media | components/agenda/views/month-day-panel.tsx · month-mode-toggle.tsx | 🟢 UI + ZF5 | <768: tocar un día lo elige y abajo va su lista o el detalle de la carga. ZF5: el panel ya no parpadea ni re-anuncia con cada aviso del canal (ZM-1), la falla del modo muestra «Reintentar» (ZM-2), toggle de 44 px (ZM-5) y precarga del modo inactivo después de un aviso (ZM-6) |
| cf5c contraste-por-paleta | baja (a11y) | month-view.module.css · components/agenda/occupancy/occupancy.module.css | 🟢 UI + ZF5 | El mapa de calor no llegaba a AA en violet/coral: overrides por paleta (violet 400 y coral 500 aclarados, violet 500 con texto blanco); el mismo arreglo en **Ocupación** y su lista mobile a navy-900 (filas 70 y 79, `[CF5-ZF5-*]`) |
| cf5c chunk-del-mes | — | tests/unit/cf5-mes-month-chunk-guard.test.ts | 🟢 MES-AC + ZF5 | Chunk del Mes +6,2 kB gz (tope 9); ratchet 9.810 / 9.850 B. ZM-7: el first-load se mide desde `agenda-client.tsx` (la frontera `"use client"`), no desde `page.tsx` |

**Hallazgos de la corrida** (numeración de `wip-20/cf5-hallazgos.md`; las ✅ tomadas y cerradas no se repiten)

| # | Sev | Bloque | Qué | Recomendación | Estado |
|---|---|---|---|---|---|
| 3 | — | perf | `tests/perf/baseline.json` es anterior a PF2 (15 sentencias en Inicio; hoy 2) | Regrabarlo en el gate | 🟡 sin regrabar: `compare.ts` usa los JSON de PF2 (`pf.json`), sin regresiones |
| 6, 8 | baja | CF5b | Caminos fuera de la app con separador y anclas faltantes (`#funciones`, `#accesos`, `#horarios`/`#excepciones`) | Reescribirlos en CF5b | 🟢 CF5b (G, R, V, X): en prosa, anclas creadas, separadores en 0 |
| **11** | — | prod | M25 y M26 en un solo deploy, o CF4 primero con M25 sola | Pushear CF4 con M25 sola primero (cada deploy con una migración) | ❓ **decide Martin** |
| **13** | media (plata) | B | D-CF5-14 cuenta la seña de cualquier turno del plan que no esté PAID (también cancelado o ausente) hasta reintegrarla o imputarla; AUTHORIZED con seña = «en proceso» copago − seña. Mueve también el saldo del portal | Mantener y avisar a TMP | ❓ **confirma Martin** |
| 19 | — | consola | Scope `write` en la app OAuth de MP + diagnóstico S12-S16 en sandbox | Antes del push de CF5a | 🔴 tarea de Martin |
| 25 → 47 | — | plata | Riesgo 9: reasignar el turno destino a otro profesional después de imputar | **No aplica hoy**: `BookingUpdate` no acepta `practitionerId` y ningún UPDATE de `Booking` lo escribe (ZA-4). Ratchet `[CF5-ZA4]` (`tests/unit/cf5-za4-ratchet.test.ts`): el día que exista «reasignar turno», ese action lleva el chequeo de cobros efectivos en la misma sentencia | 🟢 cerrada |
| 30 | baja (plata) | — | Un pago que entra como `in_process` (AUTHORIZED) después de la relectura de `/pagar` deja la preferencia abierta mientras MP revisa | Respaldo: reintegro automático del duplicado | informativa |
| **33** | baja | UX | La imputación se ve en el comprobante y en «Links de pago», no en la fila del turno de Facturación (`PatientBookingFull` no la trae) | Mantener; si Martin la quiere en la fila, un campo nuevo en el lector | ❓ **decide Martin** |
| 34 | baja | contrato | El duplicado con reintegro fallido se deduce de los avisos (`duplicate` + `refund-failed`) en la UI | Sumar `actions.duplicateRefundFailed` a la vista | 🔴 abierto (no entró en CF5b; pasa a C) |
| 35 | baja | UX | «Mantener» del candado no mencionaba las reservas anuladas en el resumen | `day-lock-form.ts` | 🟢 CF5b M (`applySummary` las nombra una sola vez, también con «Cancelar») |
| **37** | baja (plata) | B | (ZA-3) Un pago imputado **en parte** a un turno que después se cancela queda en un turno muerto y solo sale reintegrando (guard write-once de M26, D-CF5-5); una seña nativa en un turno cancelado sí se imputa | **(a) vigente:** documentado en QA y copy, sin tocar M26. (b) re-imputar solo si el destino está CANCELLED/NO_SHOW: ya sería **M27** (`CREATE OR REPLACE` del guard), no editar M26. Recomiendo (a) y (b) solo si TMP lo pide | ✅ **decidido (a)** (Martin, 10-nov): si el turno se cancela, el paciente no viene y la plata se reintegra; no hay M27 |
| 42 | — | perf | `WriteRejectionNet` siempre en el layout suma `save-action-core` y `client-error-report` al first-load de `(app)` (/agenda estaba en 179,1/180) (ZB-4) | Si ZG mide > 180: cargar el reporte por `import()` al primer rechazo | ✅ ZF4: listener diferido por `import()` con catch (provider chico estático); /agenda 180,5 → 179,4 |
| **44** | baja | UX | «Hoy hay N…» para quien ve números del consultorio (también el Titular clínico y la vista compartida); sin `plans.manage` se oculta «Pacientes con plan en curso» y el default sin planes es hoy / semana / nuevos | Mantener | ✅ **decidido: se mantiene** (Martin, 10-nov) |
| 48 | baja (plata) | B | Duplicado de un link anulado por imputación: el copy no lo distingue y «Reintegrar» ahí deja el turno REFUNDED con la seña imputada | Copy propio que diga «reintegrar la seña» | 🟡 no entró en CF5b; pasa a C |
| 49 | baja | B | El cron no barre un `rawPayload.refund` viejo (se destraba a mano con «Reintegrar», ZA-1) | Mejora futura | informativa |
| 50 | — | test | E2E «Titular reintegra con la cuenta del consultorio → 2FA» (H-ZF2-1): falta un fixture de 2FA en el GoTrue falso y una cuenta en modo consultorio; hoy lo fija el render test `[CF5-ZF2-1]` | E2E en una tanda futura | 🟡 abierto (sin cambios en CF5b) |
| 53 | baja | núcleo | El hook descarta (`skipped`) un guardado en vuelo: el autoguardado por tecla de Seguimiento usa `createPatchCoalescer` aparte | Subirlo a `useSaveAction().runCoalesced` | 🟡 abierto (no entró en Z; C pulido) |
| **54** | baja | UX | Editores en línea sin toast de éxito (§1d literal): se quitaron «Matrícula guardada», «Sitio web guardado», «Descripción guardada», «Guardaste tu anticipación», «Guardamos los cobros online»; queda «Guardado ✓» en el botón | Mantener | ✅ **decidido: se mantiene** (Martin, 10-nov): editor en línea con «Guardado ✓» donde corresponda |
| 57 | — | — | `router.refresh()` del switch de turnos online (`general-panel.tsx`) sobraría como el de la decisión 7 | Dejarlo (cambia el shell) | informativa |
| 58 | baja | copy | `PathHintLink` arma «Servicios y precios de Mi agenda de Configuración» (pesado) | `showWithin={false}` en ese hint | 🟢 ZF5 (`servicesHintShowWithin`, `services-hint.ts`) |
| **59** | — | legal | Legales: solo cambió cómo se nombra el camino; no se subió `LEGAL_VERSION` (nadie re-acepta) | Mantener | ✅ **decidido: se mantiene** (Martin, 10-nov) |
| 68, 69 | — | perf | La tx del Mes en Turnos queda justo en el techo de 9 sentencias (sin la del paciente); la base del Mes (MS18) está a 912 B del tope de 24 kB | Mantener los techos; nada más entra a la base | informativa |
| **76** | baja (PHI) | CF5c | Un invitado cargado con una sola palabra se ve tal cual en el Mes (no hay apellido que acortar) | Dejarlo | ✅ **decidido: se deja** (Martin, 10-nov) |
| **77** | — | perf | Ratchet del chunk del Mes con 40 B de aire (9.810 / 9.850) | No subirlo sin decisión: lo próximo del Mes va diferido o se recorta antes | ❓ **Martin** (informativa) |
| **78** | baja | UX | `shortPatientName` con nombre compuesto («María José González») daba «María J.» (Sala, Pantalla y Mes) | Nombre de pila completo + inicial del apellido; la agenda manda `patientGivenWords` (`gw`, compacto) solo con nombre compuesto o vacío; la TV agrega la hora del turno si dos nombres cortos chocan; el mail del profesional usa la misma regla | 🟢 **arreglado** (Martin, 10-nov: «que no confunda a los pacientes cuando son llamados»). `lib/patient-short-name.ts`, `[CF5-SN1..5]` |

Cerradas en la corrida: 1 y 43 (ZF3), 14 (BK: dos columnas), 20 (copy «desde Mercado Pago, no desde Cobros» y UIM sin
«Reintegrar» con el duplicado fallido), 21, 28 (ACT resuelve `MpAccount.status` al reintegrar), 29 (H-RACE-1), 31 (INT:
2FA por import dinámico), 38-41, 45, 46 (ZF1-ZF3) y las ✅ tomadas. Revisado sin hallazgos por ZA: M26 (guard de M18
literal + bloque nuevo, CHECK, FK RESTRICT, trigger de la seña), locks de imputar y reintegrar, webhook (relock,
`slotBlockedInTx`, `KEEP`/`redactPayment`), `/pagar` (204 del prefetch, `no-store`, fail closed, logs con ids), bloqueos
y excepciones (AUTHORIZED nunca se anula, preferencias vencidas después del COMMIT), lecturas efectivas e Inicio (cache
por tenant, token, día y planes: sin fuga entre roles). ZB: `runSave`, compuerta y dedupe de toasts, Enter con
`aria-disabled`, sin separadores nuevos, turnero sin `useSaveAction`, drawers por `next/dynamic`.

Cerradas en CF5b/CF5c: 6, 8 y 35 (arriba), 51 (el bug de la ficha), 52, 55, 56, 60-65 (fila 62 con ZF5), 66, 67, 70-75
(ZB2-1..3 en `a607566`; ZM-1..6 con ZF5), 79. ZB2 revisó sin hallazgo el resto de CF5b (runSave en cada área, toasts
§1d, `aria-disabled`, separadores en 0); ZB2-4 (el hook entra estático en `/seguimiento/[sessionId]`, `/pacientes`,
`/biblioteca` y Plataforma, todas con margen contra 180) queda para medir en ZG. ZM revisó sin hallazgo la puerta
`agenda.viewAll`, RLS y `tenantId` a mano en las dos acciones, la ausencia del apellido completo en el payload y los
presupuestos de sentencias (corrió 224 unit + 27 de integración app y 8 owner).

**Decisiones con default (rigen si Martin no dice otra cosa; diseño MON §1):** D-CF5-1 unificar el pago tardío
(`cancel-lapsed` + `mark-paid`) · D-CF5-2 sin excedente ni saldo a favor fuera de planes · D-CF5-3 destino = CONFIRMED o
COMPLETED, impago, sin AUTHORIZED ni `Payment` legado, mismo paciente y profesional (los PENDING del turnero no) · D-CF5-4
origen = PAID sin imputar con turno CANCELLED/NO_SHOW o link libre; sin reclamo, reintegro parcial ni cobro a mano ·
D-CF5-5 imputación write-once · D-CF5-6 imputa quien cobra para ese profesional · **D-CF5-7 reintegra el dueño de la
cuenta, siempre total** · **D-CF5-8 automático solo duplicados de MP** · **D-CF5-9 los bloqueos anulan reservas** (no el
bloqueo de sala) · D-CF5-10 `slot_blocked` en el CHECK · D-CF5-11 el respaldo mira bloqueos y excepciones, no la
plantilla semanal · D-CF5-12 reintento por el server, falla cerrado · D-CF5-13 un bundle viejo anula sin aviso previo ·
**D-CF5-14 saldo P7 con seña** · D-CF5-15 un refresh forzado ante 401 · D-CF5-16 `cancelBookingsInTx` anula cobros solo
si se le pide (Planes sigue con el cron). Las negritas las confirmó Martin el 10-nov (brief E4).

**Defaults de UX y del Mes (plan §32.5; `wip-20/cf5-design-{ux,mes}.md`):** D-CF5-UX1..10 (confirmado pasado =
realizado, números del consultorio, honorific, red global, spinner opcional, regla de los links, sin el refresh
redundante, regla de AGENTS §5, toast en Ficha › Turnos, `nearingDischarge`) · **D-CF5-MES1** nombre corto armado en el
server (confirmada, decisión 10) · MES2 tope de 3 por día (2 en compacta) · **MES3** fórmula del % · MES4 sin tope se mide
por tiempo · MES5 día sin atención o bloqueado entero sin % · MES6 semana ISO de días visibles, tope de hoy para todo el
mes · MES7 «Turnos» por defecto, recordado en `agendaPrefs.monthMode` · MES8 desktop: la celda es un solo botón al Día;
mobile: tocar elige el día y un turno abre el Día con `?open=` · MES9 ausentes ocultos en Turnos, contados en Carga ·
MES10 quintiles fijos con `--sky-*` · MES11 Carga visible para todo el que ve el Mes (distinto de Ocupación; alternativa
para Martin: «como Ocupación»).

**Enmiendas de CF5a a otros documentos:**
- **§5.4 / §5.62 / §5.65** (webhook y `OnlineCharge`; §5.63 no cambia): ver las enmiendas CF5 en cada ítem; «preservar» nuevos
  §5.91-93.
- **P7** ([PLANES «Saldo (P7)»](PLANES.md)): D-CF5-14, el cobrado suma `onlineDepositCents` de los turnos no PAID
  (`lib/plan-pricing.ts`, `planBalance`). Cierra el «saldo P7 de planes no cuenta la seña» de `t5-bajos-c`.
- **ADR-004 / C2 (1e)** y **ADR-040** en ARCHITECTURE; la pasarela de CF4 ya no tiene la fila 28 pendiente.

**Enmiendas de CF5b y CF5c:**
- **D-CF2-7** (Mes v1 «sin nombres de pacientes»): enmendada por D-CF5-MES1 (decisión 10 de Martin). El modo «Turnos»
  muestra «10:30 Martina G.» a quien tiene `agenda.viewAll`; el nombre corto se arma en el server y el apellido completo
  no viaja. El header de `lib/agenda-month.ts` ya no dice «Sin PHI».
- **C13 de Planes** ([PLANES «C13 · UX literal»](PLANES.md)): `PLAN_EDITOR_COPY.serviceHint` pasa a «Asigná la disciplina
  desde Servicios, en Configuración» (`pathHintText`, sin flecha) (fila 60, enmienda E5).
- **AGENTS.md §5:** la regla del guardado ya está («Toda escritura del cliente pasa por `useSaveAction`…»). Falta que
  nombre `useLightSave` (superficies públicas) y `usePlatformSave` (Plataforma) y que diga que los ratchets están **en
  cero** (hoy dice «solo bajan»): lo edita Martin (AGENTS.md no es de las sesiones de docs).

### <a id="ronda-mb2-pp"></a>Ronda MB2+PP (10/12-nov): mobile completo (MB2 ✅) y portal del paciente (PP ✅, M27 + M28)

> En prod desde el 16-nov (push único M25…M33b).

Ronda 44. Plan §33 (copia en `wip-20/plan-33-mb2-pp.md`; brief de la Ola 0 `wip-20/brief-ola0.md`; diseños
`wip-20/pp-design.md` y `wip-20/pp-design-planpay.md`). Orden: Ola 0 (prototipos + diseño del cobro por plan + spikes)
→ gate de Martin → **MB2** (sin migración; ✅ en develop, push después del Bloque C) → **PP** (M27 `pp_portal_paciente`,
M28 `pp_cobro_plan`; ✅ en develop el 12-nov, [abajo](#pp-cierre)).
Insumo: relevamiento R-MB (`wip-20/mb2-relevamiento.md`, 33 hallazgos R-MB-01..33; los A son Recepción a 1024×768 y
Pacientes a 768).

**Decisiones de Martin (10-nov):**

| # | Decisión |
|---|---|
| 1 | Email del paciente = código de 6 dígitos sin contraseña (+ Google y Meta). **Enmienda técnica de PP-Z (ZA-1, 12-nov):** el código mide de 6 a 8 según Supabase y se recomienda 8 (ADR-043) |
| 2 | Cancelación del paciente dentro del plazo con seña pagada → reintegro automático total por Mercado Pago; fuera de plazo «Avisar que no puedo ir»; al reprogramar, la seña viaja con el turno |
| 3 | Domicilio = dato de contacto; **atención a domicilio → planning aparte** (config del consultorio/profesional) |
| 4 | Solo el logo del consultorio en su contexto; crédito en texto chico solo en turnero, sede y mails |
| 5 | Barra inferior fija / flotante / oculta al scrollear en Tweaks; default según prototipo |
| 6 | Prototipo antes del código |
| 7 | Turnos de plan: reprogramar sí, cancelar no («Avisar que no puedo ir») |
| 8 | Pago desde el portal por turno **y por plan**; el plan se paga total o por turno según lo configure el consultorio/profesional |
| 9 | Orden: prototipos → MB2 → PP. **Enmienda (11-nov):** el push de MB2 no va antes de PP sino después del Bloque C |

**Dominio (10-nov, captura de Vercel de Martin):** host canónico `www.consultorio-online.com`; `consultorio-online.com`
y `consultorio-online.com.ar` → 308 a www, `www.consultorio-online.com.ar` → 307 a www. `kinesoft.vercel.app` **sigue
sirviendo producción sin redirigir** (abierto `dominio-vercel-app-sin-redirect`, 🟡: recomendación redirigir a www;
PWA, push y cookies quedan atados al origen). MB-D9 («no promocionar instalar hasta cambiar el dominio») queda retirado.

**Gate de la Ola 0 (10-nov):** Ola 0 ✅ (prototipos `design_source/mb2/` y `design_source/pp0/`, gitignored;
plugin `scripts/postcss-ui-tier.cjs`; auditoría de targets con baseline 767; diseño del cobro por plan
`wip-20/pp-design-planpay.md`). Martin aprobó MB2 entero con lo recomendado y PP con «Va», con estas enmiendas
(detalle literal en plan §33.1b): barra **flotante + oculta al scrollear** por defecto (dos ejes en Apariencia); agenda
del celular en **una fila** sin tira de días, vistas dentro de «⋯»; **diagnóstico obligatorio** en el turnero (se
mantiene CF-FORM); WhatsApp y teléfono del consultorio en todo lo que requiera al consultorio; una sola instalación
(paciente y profesional en dos consultorios); aviso del mismo día con hora del consultorio (cron horario por GitHub
Actions, D-PP-26); **«Archivados» completo diferido al Bloque C** (`wip-20/anexo-bloque-c-archivados.md`; en PP solo baja
lógica); R1 pedido de vínculo al consultorio (`PortalLinkRequest`, M27); R9/R11 «Agregar al calendario» (Google y
Apple) para pacientes y profesionales (C-CAL); R10 plazos apagados al deploy; P1 reintegro parcial del plan en **M29**
aparte (Bloque C arranca en M30); P5 el pago del plan cubre turnos de cualquier profesional del plan (Caja = cuenta que
cobró, Reparto = quien atendió + «A transferir»); P7 cancelar el plan libera lo asignado al crédito.

**Enmiendas que asienta esta ronda:** D15 «portal sin precios» quedó superada por el estado de cuenta de ES4 (montos
por allow-list) · el check-in del portal se quitó en CF: `portal-checkin-sin-js` 🔴 → ⚪ (obsoleto) y SECURITY.md lo
poda · ADR-022/MB-D4 «push = roadmap» superado por ADR-034/039.

#### MB2 ✅ en develop (10/11-nov): mobile completo, sin migración

> En prod desde el 16-nov (push único M25…M33b).

Commits `58ad790` y `00ae0d5` (Ola 0), `7fd8342` (W1), `737d9b9` (W2), `bb07cf6` (W3) y `572d0dd` (Z), sobre `2ac0635`.
**Sin migración y sin push.** Por decisión de Martin (11-nov), el push va **después del Bloque C** y no antes de PP, como
decía la decisión 9. Brief `wip-20/brief-mb2.md` (enmiendas E1-E10) y `brief-mb2-w3.md`; hallazgos en
`wip-20/mb2-hallazgos.md` (67 filas); revisores ZA (código, a11y, motion y bundle) y ZB (visual contra el prototipo) en
`wip-20/mb2-z-findings.md`; handoffs en `wip-20/mb2-handoffs.md`. Diseño en ARCHITECTURE ADR-042 (UI tier), ADR-045
(la parte de MB2: instalación y marca) y C-CAL.

| Ola | Commit | Qué entró |
|---|---|---|
| Ola 0 | `58ad790` · `00ae0d5` | Plugin `scripts/postcss-ui-tier.cjs` (MB2-SPIKE), proyectos Playwright `tablet-1024` y `desk-small` y helper `tests/e2e/support/mb2.ts` (MB2-BASE), auditoría de targets < 44 con baseline **767**, prototipos aprobados (`design_source/mb2/`) y el gate de Martin |
| W1 | `7fd8342` | **TIER:** cookie `ks_ui` por dispositivo, `bootScript` en el layout `(app)`, `UiPrefsProvider` y `useUiTier`, `grepInvert` en `chromium` (E9). **PRIM:** `Drawer side="bottom"` (hoja), tokens de la barra, del FAB y del toast. **BRAND:** logo del consultorio en el riel, el topbar y la barra del celular (`shell-brand-mark.tsx`) |
| W2 | `737d9b9` | **NAV:** barra fija o flotante, oculta al scrollear (default flotante + oculta) y «Más» como hoja. **CHROME:** riel de 64 en tablet, topbar que no se parte (zb-M7) y `PageHeader` en una fila. **TWK:** Apariencia con los dos ejes de la barra, «Diseño de pantalla» y la sugerencia de tablet. **PWA:** guía de instalación (C-MB2-INSTALL). **AG:** una fila de controles en el celular, selector de día, «⋯» y escritorio compacto. **REC:** Recepción en cards y `/sala`. **PAC:** Pacientes y perfil. **BOOK:** «Nuevo turno» a pantalla completa y «Agregar a mi calendario» (C-CAL). Targets 767 → 401 |
| W3 | `bb07cf6` | **HC:** ficha rápida en el celular. **CFG**, **PLAT** y **DASH:** Configuración, Plataforma, Inicio y Caja en tablet; `ProfileMenu` opaco. **E2E:** `mb2-phone`, `mb2-tablet`, `mb2-desk`, `mb2-pwa` y `mb2-smoke`. Targets 401 → 230 |
| Z | `572d0dd` | **ZF1:** «Más» al pie del riel (ZB-A1, el único alto); orden de tabulación del riel (ZA-M3); bundle de la campana y del menú de cuenta (ZA-M1); días bloqueados en el selector de día (ZA-M2); hoja «⋯» con `aria-pressed` y leyenda de estados (ZA-B2, ZB-M2); link a `/sala` fuera de los chips (ZB-M5); nombre corto en la Semana (filas 10/48); Apariencia en tablet (ZB-M6); el autohide ignora el scroll de la app (ZB-M1); FAB oculto con un modal (ZB-B1); Lista a 390 (ZB-M4). **ZF2:** `/sala` a 44 en tablet (ZA-M4); barra de TipTap, X del Drawer y «Editar» de la nota a 44 (filas 41/42); cards de 64 de Profesionales (fila 52); fecha de la ficha a 1024 (ZB-M3); flechas de Plataforma (fila 57); `.ics` con `NEXT_PUBLIC_APP_URL`, la dirección de la sede y la SEQUENCE del export (ZA-B3, fila 29); guía centrada y con foco en el panel (ZB-B2); `ProfileMenu` con `allSettled` (fila 54); constante de la sugerencia (fila 55); `lib/pwa-storage.ts`. **ZG:** clave `1024t` del tap audit, ratchets de tier y los 5 E2E viejos actualizados (fila 67) |

**Gate ZG de MB2 (11-nov) ✅:**
- unit **10 348** en UTC y en AR;
- integración ~**4 590** por rol en los 3 roles (app, owner y service);
- `perf:bundle` sin excesos: /agenda **178,6/180**, /pacientes/[id] 172,8, /dashboard 152,7, /configuracion 144,9, /sala
  158,6, portal 105,8 y turnero 119,1;
- E2E: suite completa 230 (225 en verde en la primera corrida del gate; los 5 anteriores a MB2 que fallaron eran tests desactualizados y quedaron en verde tras ZF3, fila 67), incluidos los `mb2-*` (114 en la recorrida final de ZF3 en todos los proyectos);
- targets < 44 de **767 → 329** (`TOTAL_CAP = 329`, `tests/unit/mb2-tap-ratchet.test.ts:19`): 360 = 12, 390 = 12,
  768 = 134, más la medición nueva de 1024 con el modo tablet forzado (`1024t`) = **171**.

Quedan dos E2E que fijan bugs conocidos, con techo y sin `test.fail`: `[MB2-E2E-D3]` (fila 58) y `[MB2-E2E-T6]` (CLS,
fila 47).

**Estado de R-MB-01..33** (relevamiento `wip-20/mb2-relevamiento.md`, reparto en plan §33.4.1; cada arreglo lleva su
`R-MB-nn` en el comentario del código):

| R-MB | Pantalla | Estado | Cómo quedó |
|---|---|---|---|
| 01 (A) | Recepción a 1024/768 | 🟢 REC | En tablet, cards (2 columnas desde 900); en escritorio, próximo estado + «⋯» (D-MB2-10). Acciones a la vista sin scroll X y ≥ 6 filas a 625 / ≥ 8 a 695 (`@desk`, `@tablet`) |
| 02 (A) | Pacientes a 768 | 🟢 PAC | Cards en tablet |
| 03 | Agenda Día y Por profesional | 🟢 AG | Encabezado ≤ 120 px (C-MB2-D), botón de fecha + «‹ Hoy ›», «Por día / Por profesional» a menú bajo 1100; Día ≥ 6 h a 1366×625 y ≥ 5 h a 1024×625 (`@desk`) |
| 04 | Día con cards de ancho fijo | 🟢 AG | Ancho fluido (`components/agenda/views/timeline-view.tsx:79`) |
| 05 | Semana a 1024 | 🟡 AG + ZF1 | Nombre corto en la línea: 14 de 15 enteros a 1024×625. Queda una línea («12:30 Fl…»): decisión 58, abajo |
| 06 | Datos administrativos a 360 | 🟢 PAC | Grilla del perfil a una columna (`components/patients/profile/ui.module.css:2`) |
| 07 | Recepción a 360/390 | 🟢 REC | Chips en lugar de la grilla de KPIs y card compacta |
| 08 | FAB que tapa | 🟢 PRIM + NAV | `main` reserva la franja de la barra (+72 px con `.k-fab`); el FAB sube sobre el toast y se va con el teclado |
| 09 | Por profesional a 390 | 🟢 AG | Sin scroll anidado (`components/agenda/views/views.module.css:418`) |
| 10 | `/sala` vacía | 🟢 REC | El estado vacío envuelve (`components/sala/sala-css.ts:99`) |
| 11 | Caja a 768 | 🟢 DASH | Cards en tablet (`components/caja/caja.module.css:364`) |
| 12 | Toolbar del celular | 🟢 AG (E3) | Una sola fila de controles; primer turno en y≈170 a 360×740 (ZB) |
| 13 | Candado del día 68×20 | 🟢 AG | 44 px |
| 14 | Menú de perfil translúcido | 🟢 BRAND + DASH | Opaco, ítems de 44 |
| 15 | Plataforma › Usuarios | 🟢 PLAT | Cards en tablet (`components/plataforma/responsive-table.module.css:123`) |
| 16 | Hero del perfil (550 px) | 🟢 PAC | Hero ≤ 200 a 390 (`@390`) |
| 17 | Segmentado de «Nuevo turno» | 🟢 BOOK | «Turno · Sesiones · Bloqueo» parejo, a pantalla completa |
| 18 | Barra de la HC que tapa el buscador | 🟢 HC | Ficha rápida (C-MB2-HC) |
| 19 | «← Volver» del perfil | 🟢 PAC | Ver `perfil-volver-listado-44` |
| 20 | Configuración › Mi agenda | 🟢 CFG | 44 en tablet y celular; 0 targets < 44 en el cierre |
| 21 | Configuración › General a 360 | 🟢 CFG | Sin overflow; 0 targets < 44 |
| 22 | Inicio | 🟢 DASH + 🔵 C | «Ver todos» con ícono y 44; sin avatar ni buscador duplicados. Los textos < 12 px (38 Titular / 36 Secretaria; antes 49) pasan a C (fila 33) |
| 23 | Nombre-link de `/sala` (20 px) | 🟢 REC | Área de 44 (`components/sala/sala-card.tsx:125`) |
| 24 | Filtros de Pacientes | 🟢 PAC | 44 y fade en la fila de orden (`components/patients/scroll-fade.ts`) |
| 25 | Drawer «Nuevo paciente» | 🟢 PAC | Pie fijo y título en el encabezado (`components/patients/new-patient-drawer.tsx:227`) |
| 26 | «Crear plan desde este turno» | 🟢 BOOK | 44 en el celular (`components/agenda/booking-drawer/plan-row.tsx:287`) |
| 27 | Rótulo «1/∞» | 🟢 AG | Rótulo nuevo y detalle en el tooltip (`components/agenda/grid/slot-cell.tsx:93`) |
| 28 | Segmentado del Mes a 360 | 🟢 AG (E3/G1) | La vista está dentro de «⋯» en el celular |
| 29 | Encabezado de Plataforma a 360 | 🟢 PLAT | Una fila y 44 (`components/plataforma/platform-shell.module.css:1`) |
| 30 | Encabezado del portal | ➡️ PP | Lo rehace PP |
| 31 | Resumen del turnero a 768 | ➡️ PP | Lo rehace PP |
| 32 | Ilustración del login | ⚪ afuera | Decorativa (D-MB2-16) |
| 33 | Total de columna de `/sala` | ✅ queda como está | D-MB2-11, confirmada en el gate (`mbz-sala-total-columna`) |

**Filas de AUDIT cerradas por MB2:**
- `vx-formfield-densidad` (BOOK + E2E, «VX-Z»);
- `mbz-tap-backlog-44` (T3a-3t + CFG/DASH) y `mbz-sala-total-columna` (D-MB2-11), en «DIR y MB»;
- `perfil-volver-listado-44` (PAC, «Tanda B»);
- `pv zb-M7 topbar-1366` (CHROME, «Ronda PV»).

**Hallazgos de la corrida** (`wip-20/mb2-hallazgos.md`, filas 1-67):
- **Cerradas en la corrida o «dejarlo así» por recomendación:** 1, 3-6, 9-11, 14-24, 26-29, 31, 32, 34-38, 40-46, 48, 50-55, 57,
  64, 65 y 67.
  - 15, 22, 36 y 50 las cerró ZB: ZB-M6; ZB-M5; fila 36 queda y se aplica la 52; y ZB-M5, sin acortar el monto.
  - 24: el foco del `DeskMenu` espera a que el menú tenga posición (`components/sala/desk/desk-actions.tsx`, W2).
- **A PP:** 12. PP no sumó el contador de reprogramaciones: la SEQUENCE del `.ics` sigue saliendo de
  `updatedAt − createdAt` en las dos routes (staff y `/booking/<id>/ics`), así que cada reprogramación la sube igual
  (fila 29).
- **Pendientes:** las de decisión (8, 56 y 58), la de QA (30) y las de Bloque C, abajo.

#### <a id="mb2-decisiones"></a>Pendientes de decisión de Martin (MB2)

| Fila | Qué | Recomendación |
|---|---|---|
| **8** | La cookie nueva `ks_ui` (preferencias de pantalla por dispositivo) se declaró en `/privacidad` (`components/legal/privacidad-content.tsx:54`, exigido por LG-2), sin subir `LEGAL_VERSION` (`lib/legal.ts:12`, `2026-10-31`): nadie vuelve a aceptar | **No subirla.** Es una cookie técnica de preferencia, sin datos personales ni seguimiento, igual que la decisión 59 de CF5. Si Martin prefiere que todos re-acepten, se sube la fecha y listo |
| **56** | Un celular en horizontal (844 px) es tier tablet: «Nueva ficha» abre el Drawer completo y no la ficha rápida (C-MB2-T) | **Dejarlo así.** En horizontal hay lugar para el editor, y la ficha rápida vuelve al girar el celular |
| **58** | Semana a 1024×625 (Secretaria): 14 de 15 nombres se leen enteros. Queda una línea, «12:30 Fl…»: un turno a la media con `$`, el punto de «En sala» y las iniciales deja ~20 px al nombre. `[MB2-E2E-D3]` lo fija con techo | **Dejarlo así.** Las alternativas son mostrar «:30» en vez de «12:30» en celdas angostas o sacar el `$` de la línea (sigue en el modal de la celda) |
| 30 (QA) | «Apple / otro calendario» en la PWA instalada del iPhone navega a un adjunto en la misma ventana: si iOS no muestra la hoja, no hay barra para volver. No se pudo verificar sin dispositivo | **Probarlo en el iPhone** ([QA «MB2»](QA.md)). Si falla, `Content-Disposition: inline` o `target="_blank"` en la route (`app/(app)/agenda/turno/[id]/calendario/route.ts:147`) |

#### <a id="mb2-bloque-c"></a>Bloque C (de MB2)

| Slug | Origen | Qué | Ubicación |
|---|---|---|---|
| mb2c logo-cuadrado | fila 2 | En el riel de 40×40 un logo horizontal se lee chico. Propuesta: «versión cuadrada del logo» opcional y `logoWidth/logoHeight` en `Tenant` (migración) | `components/layout/shell-brand-mark.tsx:35` · `prisma/schema.prisma:107` |
| mb2c configuracion-chunk | fila 7 | El chunk async de `/configuracion` incluye `lib/ui-tier` (bytes de más, sin doble contexto) | `components/layout/ui-prefs-context.tsx` (PF) |
| mb2c n-libres | fila 13 | Chips de día de «Nuevo turno» sin «N libres» (se dejó por bundle) | `components/agenda/booking-modal/slot-picker.tsx:311` (PF) |
| mb2c diagnostico-310 | fila 25 | React #310 en `/diagnostico`: redirige a `/dashboard` dentro del stream por su `loading.tsx`. Ya estaba antes de MB2 | Arreglo barato: borrar `app/(app)/diagnostico/loading.tsx` |
| mb2c inicio-textos-12 | fila 33 · R-MB-22 | Textos < 12 px del Inicio: 38 (Titular) / 36 (Secretaria). «Hoy hay N…» de la Secretaria ya lo decidió Martin (decisión 44 de CF5: se mantiene) | `components/screens/dashboard-screen.tsx` |
| mb2c plataforma-sin-platform-save | fila 39 | Dos escrituras de Plataforma sin `usePlatformSave`: «Salir de soporte» y las acciones del tablero de salud | `components/plataforma/platform-shell.tsx:198` · `components/plataforma/health/health-board.tsx:47` |
| mb2c cls-recepcion-lista | fila 47 | CLS al cargar Recepción (~0,024) y Lista (~0,05) en tablet y escritorio (antes de MB2: 0,12-0,25 y 0,06-0,07). Al hidratar `/agenda` la frontera de Suspense se repinta y `SsrHold` deja las vistas vacías hasta su chunk | `app/(app)/agenda/loading.tsx` y contextos del layout · `[MB2-E2E-T6]` en `tests/e2e/mb2-tablet.spec.ts:219` (PF o C) |
| mb2c e2e-composer-1366 | fila 49 | Con `grepInvert: /@390\|@tablet\|@desk/` en `chromium`, los `@390` de FC-E (`fichas.spec.ts` «ficha nueva», `ficha-share.spec.ts`) ya no corren a 1366: el composer inline de escritorio está sin E2E desde W1. **No se aplicó en ZF** | `playwright.config.ts:47` → `grepInvert: /@tablet\|@desk\|@390 \[MB2-/` y ajustar `[MB2-TIER15]` (`tests/unit/render/mb2-ui-prefs.test.tsx:252`) |
| mb2c semana-otra-semana | fila 59 | Semana a 390: elegir en el calendario un día de OTRA semana remonta la lista y arranca arriba, sin traer el día a la vista | `components/agenda/views/week-day-list.tsx:91-99` |
| mb2c leyenda-confirmado | fila 60 | En la leyenda de «⋯», «Confirmado» y «Por confirmar» van en una sola fila porque la card usa el mismo fondo | Distinguirlos por fondo (`components/agenda/agenda-toolbar-sheets.tsx`) |
| mb2c targets-1024t | fila 61 | 171 targets < 44 a 1024 forzado: agenda Semana 34, Día 29-32, Recepción 14, Mes 11 y Pacientes 10+10. Quedan en el baseline (tope 329, solo baja) | `tests/e2e/mb2-tap-baseline.json` (PF o C) |
| mb2c sala-css-modulos | fila 62 · ZA C1 | `/sala` a 1366 de escritorio sigue con botones de 28 px. Migrar a `.module.css` con reglas de tier el CSS en strings: `sala-css.ts`, `desk-css.ts`, `desk-flow.tsx`, `desk-list.tsx` y `RECEPTION_CSS` | `components/sala/sala-css.ts:204` · `components/sala/desk/desk-css.ts:197` · `desk-flow.tsx:185` · `desk-list.tsx:786` · `components/agenda/reception/reception-view.tsx:529` (C1) |
| mb2c bordes-ics-y-flecha | fila 63 | Se conserva `{l.label} →` en el resumen del consultorio de Plataforma. En un turno en sede inactiva, Google va con el nombre y el `.ics` con nombre + dirección (las sedes inactivas no vienen en el catálogo de la agenda) | `components/plataforma/tenants/tenant-overview.tsx:273` · `lib/agenda-page-loader.ts` |
| mb2c aviso-inactividad-z | fila 66 | El aviso de inactividad comparte `--z-modal` (70) con los demás modales: en una carrera la guía de instalación quedó encima (solo visto con el reloj falso del E2E) | Subirlo a `--z-confirm` (80, `app/globals.css:221`) en `components/layout/idle-warning-modal.tsx` (usa el `Modal` de `components/ui/modal.tsx:125`) |
| mb2c evoluciones-matchmedia | ZA C2 | Los 4 `window.matchMedia?.(` de Evoluciones → `useUiTier` / `usePrefersReducedMotion` (el ratchet de tier los cuenta) | `components/patients/profile/views/evoluciones-view.tsx:240,525,527,557` |
| mb2c pulso-guia | ZA C3 | Pulso infinito de 1,6 s en la guía de instalación (el plan pide ≤ 300 ms; con reduced motion ya está apagado) | `components/pwa/install-guide.module.css:92` |
| mb2c mes-hoja-dia | ZA C4 | En la vista Mes, la hoja del día rotula «Elegir mes» y muestra conteos solo de la semana cargada | `components/agenda/agenda-toolbar.tsx:233` · `agenda-toolbar-sheets.tsx` |
| mb2c sala-celular-encabezado | ZB C | `/sala` en el celular: el encabezado ocupa ~410 px (chips de Recepción bajo 768; «Por cobrar» en mono) | `components/sala/sala-header.tsx` |
| mb2c recepcion-numeros | ZB C | Recepción de escritorio: KPIs y chips repiten números que no coinciden («En sala ahora 5» vs chip «En sala 6») | `components/agenda/reception/reception-view.tsx:338` |
| mb2c dia-390-estados | ZB C | Día a 390: «Atendido» y «Ausente» se distinguen solo por color; «Hecho» vs «Atendido» | `components/agenda/views/timeline-view.tsx` |
| mb2c drawer-turno | ZB C | Drawer del turno: «Confirmar» en un turno atendido; «Cancelar turno» en 2 líneas a 360/390 | `components/agenda/booking-drawer/status-actions.tsx:152` · `index.tsx:545` |
| mb2c perfil-390-acciones | ZB C | Perfil a 390: «Imprimir HC» y «Descargar PDF» como píldoras grandes (llevar al «⋯»); migas + «← Volver» duplican; falta llamar desde el hero | `components/patients/profile/hero.tsx` · `breadcrumbs.tsx` |
| mb2c ficha-rapida-chip | ZB C | Ficha rápida: el chip del turno en 3 filas (el prototipo tiene una card «Turno de hoy ⌄»); «Dar formato» con ícono | `components/fichas/ficha-drawer.tsx:42` |
| mb2c nuevo-turno-copy | ZB C | «Nuevo turno»: hoy con todo pasado muestra la grilla tachada; «45m» vs «45′»; «Elegí» vs «Seleccioná» | `components/agenda/booking-modal/slot-picker.tsx` · `service-section.tsx:133` · `index.tsx:766` |
| mb2c apariencia-celular | ZB C | Apariencia en el celular: paletas sin nombre visible; «Escritorio de recepción» se ve en el celular, donde no aplica | `components/layout/tweaks-panel.tsx` |
| mb2c toolbar-jerga | ZB C | Toolbar: el chip «.ics» es jerga; «Vista ·» | `components/agenda/agenda-toolbar.tsx:367` |
| mb2c logo-fondo-blanco | ZB C | Un logo JPG/PNG con fondo blanco queda como un parche blanco sobre el glass | `components/layout/shell-brand-mark.tsx` |
| mb2c topbar-celular | ZB C | El topbar flotante del celular deja asomar el contenido por arriba | `components/layout/mobile-bar.tsx` · `shell.module.css` |
| mb2c ajustes-vs-apariencia | ZB C | «Ajustes» del `ProfileMenu` convive con «Apariencia» | `components/global/profile-menu.tsx:284` |
| mb2c profesionales-360 | ZB C | «Profesionales (n)» entre 360 y 419 queda como ícono + «(3)» | `components/agenda/agenda-toolbar.module.css:253` |

#### <a id="pp-cierre"></a>PP ✅ en develop (11/12-nov): portal del paciente, M27 + M28

> En prod desde el 16-nov (push único M25…M33b).

Plan §33b (`wip-20/plan-33-mb2-pp.md` §5, contratos literales en §5.2 y §5.3). Briefs `wip-20/brief-pp*.md`; diseños
`pp-design.md` y `pp-design-planpay.md`; hallazgos `wip-20/pp-hallazgos.md` (filas 1-195); handoffs `pp-handoffs.md`;
revisores `pp-w4-review.md` (W4R-1..7) y `pp-z-findings.md` (ZA-1..6, ZB-1..17). **Sin push.** Diseño en ARCHITECTURE
ADR-043, ADR-044 y ADR-045 (parte del portal); seguridad en SECURITY §30; tareas de Martin en
[EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp); orden a prod en [RUNBOOK](MIGRACIONES-RUNBOOK.md) (M25 → M26 → M27 → M28).

| Ola | Commit | Qué entró |
|---|---|---|
| W0a | `9128c60` | **M27** `pp_portal_paciente`: cuenta del paciente (`PatientUserProfile`, `PatientUserAddress`), `PortalOtpChallenge` (las 3 SERVICE_ONLY), `PatientExerciseShare`, `PortalLinkRequest`, plazos del portal, aviso del mismo día y guard `BEFORE DELETE` (D-PP-20, revisor M-1) |
| W0b | `87ac7f6` | **M28** `pp_cobro_plan`: modo de cobro del plan, pago del plan como link FREE con `programId`, `OnlineChargeAllocation` con topes bajo lock y la seña con una sola fórmula |
| W1 | `9a9b4f4` | Piezas puras y puertos: rutas (`lib/portal-paths.ts`), autogestión, tokens de gestión y de reclamo, pagos de turno y de plan, cuenta, puerto de OTP, mails con marca del consultorio y primitivas `components/portal/ui/*` |
| W2 | `f3999be` | Server en los 3 roles: identidad, OTP, reclamo, cuenta, cancelar con reintegro, reprogramar, pago de turno y núcleo del pago del plan (PLANPAY-a) + integrador y fixer (A1 del cron, M1..M4) |
| W3 | `c418ff5` | Plata del plan en Caja, Ingresos y Reparto (PLANPAY-b), ejercicios compartidos, turnos del portal (MGA), PWA, push al paciente y cron horario, Configuración y perfil del staff, turnero con marca |
| W4 | `7263315` | Páginas: ingreso, hub, perfil y ajustes, consultorio, tratamiento, pagos, gestión del invitado y modo de pago del plan (STAFF3) + integrador (canje por middleware, 404 del portal) y fixer W4R-1/2/3/7 |
| W5 | `1072e46` | E2E `pp-e2e-a` y `pp-e2e-b`, matriz C-PP5 (`[PP-MTX0..12]`), shells anidados (`SHELL_NESTED_LAYOUTS`), saludo del hub y `test:e2e:otp` |
| Z | `96ea521` | **ZF1:** código de 6 a 8 (ZA-1), cookie de reclamo atada al email (ZA-2), foco del código, bienvenida y avatar (ZB-2/7/8/16). **ZF2:** `error.tsx` y catch-alls del consultorio, filas con rótulo arriba, «Continuar» fijo, Inicio con plan y deuda, «Valor del turno» (ZB-3/4/5/6/9/10/13/15/17). **ZF3:** cron de reintegros en dos lecturas (ZA-4), replay sin `superseded` (ZA-5), paleta y 24 h en el turnero (ZB-1/12/14), ZB-11. **ZG:** gate |
| ZF4 + DOC | (con este cierre) | Filas 150 (`Referrer-Policy` doble en `reclamar`, `auth/confirm` y el callback de MP), 158 («Usar otra cuenta» en la incorporación) y 160 (panel de pagos del plan por código y no por texto); docs |

**Gate ZG (12-nov) ✅:** unit completa en verde en UTC y en AR (741 archivos); E2E del portal en el build, con código
de 6 y de 8 dígitos (`E2E_OTP_LENGTH`), más `[PP-ZG-1/4/10/11]`; `perf:bundle`: portal ≤ 114,7 (antes hasta 124,9),
turnero ≤ 123,3, catch-alls nuevos `/portal/[...rest]` 91,2 y `/portal/c/[slug]/[...rest]` 108,1 (sin baseline, fila
195). Sin rojos de producto. La matriz C-PP5 corrió verde en los 3 roles en W5.

**Estado de los contratos** (texto literal en plan §5.2/§5.3):

| Contrato | Estado | Cómo quedó |
|---|---|---|
| C-PP1 · Identidad | 🟢 | `requirePortalPatient` o la cookie de **un** turno. Una sola regla de cuenta, `portalAccountDenial` (staff, superadmin o deshabilitado), para autorizar, vincular y reclamar (filas 91, 100, 113). El link mágico viejo también la usa (fila 74, `[PP-OTP16]`) |
| C-PP2 · OTP | 🟢 app · 🔴 Supabase | Topes en base (3/h por email, 10/h por IP, lock por `emailKey`), `UPDATE` de intentos antes de GoTrue, solo challenges `issued` (fila 51), piso de ~0,9 s (fila 72). **ZA-1:** los 5 intentos son de la app y no cubren el canje directo contra GoTrue → código de 6 a 8 (8 recomendado) y copy sin el número. Falta la consola de Martin |
| C-PP3 · Reclamo | 🟢 | Regla estricta: con prueba por cookie hace falta el mismo email, o la ficha sin email va a pedido (filas 53, 117); ZA-2: la cookie no habilita códigos para un email ajeno. Footprint aislado en una línea `EXISTS` (fila 96). Pedido de vínculo con `confirmMismatch` (fila 112) |
| C-PP4 · Gestión del invitado | 🟢 | Canje en el mismo GET por rewrite del middleware, cookie `ks_bm` con `Path=/booking/<id>`, 303 sin `t`; `Referrer-Policy` desde `next.config.mjs` (fila 150) |
| C-PP5 · Matriz | 🟢 | `[PP-MTX0..12]` en `tests/integration/portal-authz-matrix.test.ts`, 3 roles, con foto de lo escribible. **Ningún agujero.** Dos comportamientos de diseño (W5-MTX-2/3) en SECURITY §30 |
| C-PP6 · PHI | 🟢 | Mails sin servicio (fila 32), push con consultorio + fecha y hora, `concept` sin servicio. Frontera acotada de `portal-documents-guard` en `consume.ts` (filas 104/118, decide Martin) |
| C-PP-M1 · Pago de un turno | 🟢 | Key `portal:<bookingId>:<DEPOSIT\|REST>:<uuid>`, invitado `portal-guest` (fila 59), otro monto → anular y crear (fila 38), anulados del portal cuentan como duplicado (fila 52), consultorio suspendido → no (fila 115) |
| C-PP-M2 · Cancelar con reintegro | 🟢 | Reintegro total por cobro con `kinesoft-refund-<chargeId>`. Reprogramar fuera del plazo de cancelar pierde el reintegro (fila 50, A1). El cron no re-postea si la seña se imputó a otro turno (fila 110) y no se traba con 50 de una cuenta (ZA-4). «Llegó» corta la autogestión (fila 83) |
| C-PP-M3 · Reprogramar | 🟢 | Misma fila con grilla pública, máx. 2, duración del turno (fila 85). Turno de plan sin servicio online → «Escribile» (fila 84, decide Martin) |
| C-PP-M4 · Avisar que no puedo ir | 🟢 | Como la respuesta de WhatsApp, sin cancelar ni reintegrar |
| C-PP-M5 · Pago del plan | 🟢 | M28 + P1-P7 (§1b). ZA verificó Caja, Ingresos y Reparto consumidor por consumidor. `plan-consumed` bloquea el reintegro (filas 102/107); reintegro parcial de MP fail-closed (fila 114); cancelar el plan anula sus links (fila 133); desmarcar un turno muerto libera la asignación (fila 138) |

**Revisores de PP-Z** (`pp-z-findings.md`; ZA = seguridad y plata, ZB = UI contra el prototipo):

| ID | Sev. | Estado | Qué |
|---|---|---|---|
| ZA-1 | media | 🟢 app (ZF1 + ZG) · 🔴 Martin | Canje directo del código contra GoTrue con la anon key, sin los 5 intentos de la app. Código de 6 a 8 en verify, form, mail (`.slice(0, 8)`), GoTrue falsos y `diagnose-auth` S13/S19. Falta «Email OTP Length» = 8 y bajar «token verifications» en Supabase (pp-hallazgos 175) |
| ZA-2 | baja | 🟢 ZF1 | La cookie `ks_claim` solo emite si la ficha no tiene email o tiene el mismo |
| ZA-3 | baja | 🟢 DOC | RUNBOOK: M28 commiteada en `87ac7f6` |
| ZA-4 | baja | 🟢 ZF3 | `retryPendingPatientRefunds` en dos lecturas: 50 trabados de una cuenta no tapan a las otras |
| ZA-5 | baja | 🟢 ZF3 | El replay de cancelar no promete un reintegro `superseded` |
| ZA-6 | nota | 🔵 C | `recovery`/`magiclink` también se canjean directo; al staff lo frena la 2FA. En C: toda sesión del staff con 2FA o contraseña |
| ZB-1 | media | 🟢 ZF3 | Resultado del turnero con la paleta del consultorio (`[PP-ZG-1]`) |
| ZB-2, 7, 8, 16 | media/baja | 🟢 ZF1 | Foco en el código, iniciales con la paleta, avatar con 2 iniciales, pista del staff una vez |
| ZB-3, 4 | media | 🟢 ZF2 | `c/[slug]/error.tsx` con marca y catch-alls del portal (`[PP-ZG-4]`) |
| ZB-5, 6, 9, 13, 15, 17 | baja | 🟢 ZF2/ZF3 | Rótulo arriba (`labelFirst`), sede sin «Principal / Principal», «Continuar» fijo, barra a 360 y accesos 2×2, una sola copia de la hoja de pago, «Valor del turno» |
| ZB-10 | media | 🟢 ZF2 | Inicio con «Tu tratamiento» y «Te falta pagar», como el prototipo (`[PP-ZG-10]`) |
| ZB-11 | baja | 🟢 ZF3 + ZG | Server correcto (`[PP-ZF3-11]`); subtítulo `dueSubWithPlan` cuando hay plan (`[PP-ZG-11]`) |
| ZB-12, 14 | baja | 🟢 ZF3 | Turnero en 24 h y con tokens |

Revisión de W4 (`pp-w4-review.md`): W4R-1 (slug viejo con la sub-ruta, `clinicPathWithSlug`), W4R-2 (la incorporación
vuelve a la pantalla pedida), W4R-3 (`pagos/plan` como route) y W4R-7 (`?next=` sin sesión) 🟢 en el fixer de W4; W4R-4
(fila 158) y W4R-6 (fila 160) 🟢 PP-ZF4; W4R-5 (fila 159, comentarios a archivos borrados) → C.

**Hallazgos de la corrida** (filas 1-195): las que no se nombran abajo cerraron en su ola (código con test, handoff
aplicado o default «dejarlo así» de la recomendación).

<a id="pp-decisiones"></a>**Pendientes de decisión de Martin (PP).** Todas tienen el default aplicado; si Martin no
contesta, queda así.

| Fila | Qué | Recomendación |
|---|---|---|
| 48 (+ MB2 fila 8) | Cookies `ks_bm`, `ks_claim` y `ks_ui` declaradas en `/privacidad` sin subir `LEGAL_VERSION`. Además, la plataforma pasa a guardar datos de la cuenta del paciente (plan §7) | **No subirla** por las cookies. Por los datos de la cuenta, decidirlo con el abogado junto con la fila 146 |
| 64 | «Vincular» un pedido de acceso pide acceso `full`: la Secretaria ve el pedido y lo descarta, pero no vincula | Dejarlo (igual que invitar al portal) |
| 84 | Reprogramar usa la grilla pública: un turno de plan cuyo servicio no se ofrece online no tiene horarios y va a «Escribile al consultorio» | Dejarlo. Alternativa: grilla sin `publicOnly` solo para turnos de plan |
| 104 / 118 | Frontera acotada del guard de PHI en el consumidor de MP (`consume.ts`), para que la cancelación reintegre en el momento | Aceptarla. La alternativa cambia C-PP-M2 (el paciente vería «pedido») |
| 117 | Reclamo con cookie y ficha con OTRO email → `refused`, sin pedido ni campana | Dejarla |
| 119 | P7-a: cancelar un plan cancela también los turnos futuros con plata propia («Plata a resolver») | Dejarlo (P7 literal) |
| 135 | Aviso del mismo día con `≤`: un turno sacado hoy después de la hora del aviso lo recibe en la próxima corrida (hasta las 12 AR) | Dejarlo |
| 142 | Si el cambio del staff se avisa por WhatsApp, no sale también el mail (el push sí) | Dejarlo |
| 146 | «Eliminar mi cuenta» dice «damos de baja», no «se borran» (D-PP-20). Meta y la Ley 25.326 hablan de suprimir | Desde BC4 la baja es inmediata y la cuenta queda **archivada** (no se borra); la supresión definitiva sigue por soporte (§H-3 de BC4). Revisar con el abogado |
| 153 | El `notFound()` de una page dentro del consultorio responde 200 + `noindex` (el `loading.tsx` ya transmitió); el del layout, 404 | Dejarlo: páginas privadas, sin filtración. Un 404 real exige sacar `c/[slug]/loading.tsx` |
| 11-16, 18, 19, 37, 40, 121, 122 | Defaults de plata del plan (fila «Consultorio» en Caja, «A transferir» solo entre profesionales, fecha del reparto, regla de quien atendió con `appliesOnline`, tope de $ 1.000.000 por cobro) | Dejarlos; están en ADR-044 |

**Bloqueante para prender el código (no para el push):** fila 143. Con Node 20 el canje del código falla en silencio en
el server (supabase-js necesita el `WebSocket` nativo de Node 22). Antes de `PORTAL_AUTH_MODE=otp`: Node 22 en Vercel y
`engines.node` en `package.json` ([EXTERNAL-CONFIG §0.20](EXTERNAL-CONFIG.md#pp)). Con `PORTAL_AUTH_MODE=link` (el
default del push) el portal entra por el link mágico de siempre.

<a id="pp-bloque-c"></a>**Bloque C (de PP):**

| Slug | Origen | Qué |
|---|---|---|
| ppc node-22 | filas 41, 143, 156, 172 | Todo a Node 22 (Vercel, `engines`, `.nvmrc`, CI y Playwright); `test:e2e:otp` y su doble Node desaparecen |
| ppc tests-intermitentes | filas 5, 49, 90, 131, 173 | `[CF5-MIG3]`, `pf2-config-budget`, `cf2-lead-contact`, `[PH-S-14]` y `[CF2-PS3-7]` (audits del test de carrera del reparto en el rol owner) bajo carga; tx de 5 s en la máquina compartida |
| ppc e2e-ip-propia | fila 174 | `portal`, `pp-ui-cli`, `pp-ui-trt` y `ficha-share` siguen en 127.0.0.1: pasarlas a `ppOwnIp()` si vuelve el `rate_limited` |
| ppc pagos-en-el-consultorio | filas 62, UI-PAY | La pestaña Pagos muestra solo Mercado Pago; sumar lo cobrado a mano. Sin PDF del comprobante del paciente |
| ppc pedido-withdrawn | fila 63 | «Anular pedido» de cambio: `WITHDRAWN` en `PatientChangeRequestStatus` (migración) |
| ppc vincular-una-tx | fila 69 | `linkPatientCasInTx` para vincular en una sola tx |
| ppc footprint-sql | fila 96 | Función SQL `patient_has_clinic_footprint()` en lugar de la línea `EXISTS` exceptuada del guard |
| ppc link-turno-anulado-plan | fila 103 | En `consume.ts`, un link de turno anulado cuyo turno tiene asignaciones vivas del plan → duplicado + «Reintegrar» |
| ppc mail-dto-unico | fila 106 (H-RSC-3) | Las 3 copias de `PatientBookingMailDto` divergen (teléfono, ciudad, destinatario): `loadPatientBookingMailDto` único |
| ppc pausar-links | fila 133 | Pausar un plan con «cancelar turnos» no anula los links vivos (pre-existente) |
| ppc perf-portal | filas 72, 94, 127, 163, 164 | Sentencias por página del consultorio, `dayReminderHour` en el hub, +2 post-commit del push en la agenda, piso del OTP con GoTrue lento; `/agenda` 179,0/180 (diferir cajones y vistas con `import()`) |
| ppc copy-y-codigo-muerto | filas 159, 166, 168, H-CLI-1/2, H-PERFIL-2, H-PAY-UI-4 | Comentarios a archivos borrados; invitado con cookie vieja `stale` vs `notAllowed`; copy muerto de la isla de cancelar; `getPortalAuth`, `ProfileChangeForm`, `exercise-list.tsx` (borrado en F1), `portal-tabs.tsx`, `PortalLinkFormState`; íconos y `.btn` duplicados del portal |
| ppc reintegro-parcial-plan | P1 | **M29** reservada (reintegro parcial del plan); el Bloque C arranca en M30 |
| ppc archivados | G3, D-PP-20 | 🟢 **Hecho en BC4** (14-nov, M34 + M35, ADR-050): cuenta del paciente archivada en el acto y recuperable por Plataforma, pestaña «Archivados» con «Restaurar» ([«Ronda BC4»](#ronda-bc4)) |
| ppc staff-2fa | ZA-6 | Toda sesión del staff con 2FA o contraseña, no solo la de GoTrue |
| ppc bundle-baseline | fila 195 | Sumar `/portal/[...rest]` y `/portal/c/[slug]/[...rest]` con `perf:bundle:baseline` en el próximo cierre |

### <a id="ronda-f2"></a>Ronda F2 (12-nov): «Por cobrar → Obra social» sin migración, y F1 al Bloque C

> En prod desde el 16-nov (push único M25…M33b).

Feedback del socio y del cliente del 12-nov (`wip-20/feedback-12nov.md`), durante PP-W4. Investigación
`wip-20/f2-obra-social-investigacion.md`; handoffs `f2-handoffs.md`; revisión del diff `f2-review.md` (sin altos). Commit
`36aa612`. **Sin migración**; no toca `lib/copago.ts` ni `lib/bookings.ts`. Nota de diseño en ARCHITECTURE «F2».

- **F2 = 3A ✅.** En «Cobrar» (agenda, Recepción, `/sala` y Facturación del paciente) aparece el chip «Obra social»:
  «Pasar a la obra social» escribe `copagoCents = 0` (override de nivel 1 de la escalera) y el turno sale de «Por
  cobrar»; la parte de la OS sigue «Pendiente» hasta que se confirma. «Cobrar al paciente $ X» lo vuelve a poner con el
  monto que pague la diferencia. Gate = el de cobrar (P1 = a). Sin arancel, texto libre o Particular → rechazo con el
  motivo (P2 = a). La diferencia la carga la recepción (P3 = a ahora).
- **4B → hecha en BC3 dentro de M33** (ADR-048, C-4B, [«Ronda BC3»](#ronda-bc3)). Marca propia
  `copagoInsurerAt`, lo que pagó la OS (`insurerPaidCents`), diferencia automática (P4, rec.: arancel + copago) y listado
  «Pendiente de la OS» entre pacientes. SQL propuesto en la investigación §4B.
- **F1 → Bloque C.** Ejercicios con hasta 10 fotos ordenables, peso y descanso (`PatientExerciseShare` no los tiene),
  ejercicios propios del profesional (REQ3), link corto público y envío por WhatsApp con imagen. Lleva migración
  (**M31** `bc_ejercicios`, ADR-051); va después de BC1. **Hecha el 13-nov:** [«Ronda F1»](#ronda-f1).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| F2R-1 | media | `lib/booking-insurer-defer-logic.ts:184` · `lib/validation.ts:238` | 🟡 borde conocido (C, 4B) | Se pasa a la OS y después se **cambia el paciente** a uno Particular (o pierde la OS): el override 0 persiste, el turno queda sin «Por cobrar» ni OS pendiente y la UI no ofrece «Cobrar al paciente» (exige cobertura de OS). La plata se pierde de vista. En [QA «F2»](QA.md). 4B lo cierra con la marca propia |
| F2R-2 | baja | `lib/booking-insurer-defer-logic.ts:167-169` | 🟡 borde conocido | El sentido `patient` no mira la cobertura: por RPC, quien cobra puede poner un copago X en cualquier turno suelto impago con copago $ 0. Acotado (gate de cobrar, desde 0, con audit). Es el escape de F2R-1: se deja así a propósito |
| F2R-3 | baja | `components/agenda/booking-drawer/collect-form.tsx:205` | 🟢 F2-U | `selected` se apaga si la opción desaparece |
| F2R-4 | baja | `components/agenda/booking-drawer/index.tsx:306` | 🟢 integrador | El drawer adopta `copagoCents` del cambio |
| F2R-5 | baja | `collect-form.tsx` (`useGuardedSaver`) | 🔵 C | `/sala` usa `useGuardedSaver` y no `useSaveAction` (sin control de flujo de Next, telemetría ni `netMode`). Pasar a `useSaveAction` mockeando `@/lib/two-factor` en las 8 suites de `/sala` |
| F2R-6 | baja | `components/agenda/booking-drawer/billing-rows.tsx:129` | 🔵 C | `<=` en vez de `<` para el override local de la fila |
| F2R-7 | baja | `lib/booking-insurer-defer.ts:199-210` | 🔵 C | El replay y el stale van antes del gate: mover `actorCapsInTx` + `canSetCopagoPayer` antes del paso 3 |
| F2R-8 | baja | `tests/unit/render/f2-insurer-defer-ui.test.tsx` | 🔵 C | Render tests estáticos: falta un test de hook (`renderHook`) de `submitInsurer` y de la compuerta |
| F2R-9 | baja | `components/agenda/booking-drawer/copago-payer.ts:95,104` | 🔵 C | En Facturación una OS de texto libre con arancel 0 dice «Lo cubre la obra social»; además, el cable de la agenda no distingue texto libre de catálogo (el server lo rechaza con `freeText`) |

### <a id="ronda-bc1"></a>Ronda BC1 (12/13-nov): Importar pacientes (M30, ADR-047) y Reportes base (ADR-049)

> En prod desde el 16-nov (push único M25…M33b).

Bloque C, tanda 1 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §34.4; resumen en el §34 del plan
maestro). Rama `dev-bloque-c`, commits `20938e4` (W0, M30) · `9b7125a` (W1) · `38e7ff6` (W2) · `05bd2d7` (W3) · `13ab07b`
(W4: IMP-E2E, REP-PERF · Z: ZA, ZB, ZF1, ZF2, ZG, DOC), **sin push**. Detalle sesión por sesión en
`wip-20/bc1-hallazgos.md` y `wip-20/bc1-handoffs.md`. Contratos C-IMP1..9 y C-REP1..7 en `wip-20/bc-design-{imp,rep}.md`.

**Gate ZG (13-nov) ✅:** `tsc` 0 · `guard:isolation` OK · `check:actions` 498 ids en el manifest · unit 760 archivos /
11.558 en UTC (11.557 + 1 skip en AR) · integración 416 archivos por rol: kinesoft_app 5.111 ✓ (2 rojos intermitentes de
`[CF5-MIG3]`, no de BC1, 3/3 verde al re-correr), owner 5.057 ✓, service 5.113 ✓ · M30 re-verificada objeto por objeto
en el Docker · `perf:bundle` 0 fuera de presupuesto (`/agenda` 179,2/180; `/pacientes` 155,1; `/pacientes/[id]` 175,3;
`/pacientes/importar` 153,1; `/pacientes/importar/[batchId]` 156,5; `/reportes` 140,4) · `exceljs` en el `.nft.json` de la
ruta del Excel y en ningún archivo de `.next/static` · E2E 263 ✓ + 9 skip (PP con código, solo en `test:e2e:otp`).

<a id="bc1-dec"></a>**Decisiones de Martin del 13-nov (literales, aplicadas en la ola DEC, sin migración).**
1. BC1 · migración aditiva (trigger `Booking_reject_import_undone` + índice `("batchId","resultPatientId")`, ZA-2/REP-PERF-1):
   **diferida** al cierre del Bloque C (todavía no hay push). NO se hace en DEC.
4. BC1 · `/reportes` 140,4 kB vs meta 140: **se ajusta la meta a 141** (con el porqué en la baseline/presupuesto).
5. BC1 · defaults revertibles: importan **solo Titular y co-titular** (queda como está; confirmar con test); el criterio
   «tocado» de Deshacer queda igual, pero **en todo lo visible se dice «modificado»** (copy de la UI, del reporte CSV y de
   los motivos); la vista previa queda como está; **la plata de pacientes archivados SALE de Reportes** (todos los bloques
   con plata: (a) ingresos y caja, (d) por cobrar; y el Excel), enmienda de C-REP2; el registro de la descarga del Excel
   queda como está.

(Las decisiones 2, 3, 6 y 7 son de F1: [«Ronda F1»](#f1-dec).) Al cierre del Bloque C se exponen juntas las decisiones
que falten y el push.

<a id="bc1-defaults"></a>**Defaults revertibles: decididos por Martin el 13-nov (decisión 5).** El integrador de W3 los
aplicó con la recomendación de cada sesión; Martin confirmó 4 y dio vuelta REV-W2-3.

| ID | Qué quedó | Por qué | Cómo se revierte |
|---|---|---|---|
| IMP-UP-1 ✅ confirmado (`[IMP-UP1/1b]`, `[IMP-U4-1]` en los 3 roles) | Importar (subir, ver la vista previa, confirmar, deshacer, reporte, botón de `/pacientes`) = `canImportPatients` = `tenant.sensitive` **y** `account.export` (Titular o co-titular), sin soporte | La decisión 24 dice «solo Titular y co-titular», pero desde T3 `tenant.sensitive` también llega al Administrador/a y al Profesional con «Configuración». Importar miles de fichas es el espejo de exportarlas | `canImportPatients` = `caps.has("tenant.sensitive")` en `lib/patient-import/access.ts` y dar vuelta `[IMP-UP1b]` y `[IMP-U1-3]` |
| IMP-UNDO-2 ✅ confirmado | `ClinicalCase` («Tiene un caso de diagnóstico») y `PortalLinkRequest` («Pidió vincularse desde el portal») cuentan como modificados: el deshacer no los archiva. El criterio no cambió; desde DEC todo lo visible (UI, motivos y reporte CSV) dice «modificado», no «tocado» ni «editado» (`[DEC-MIN3/4]`) | §B.8 no los listaba; archivar a un paciente que tiene un caso o pidió vincularse pierde contexto | Sacar las 2 líneas de `UNDO_RELATIONS` |
| IMP-COMMIT-2 ✅ confirmado | La cobertura «Particular» de una ficha se reemplaza por la del archivo **solo si está vacía** (sin copago propio, plan, afiliado, plan del catálogo ni vigencia), en la vista previa y en el tramo | Un copago propio es un dato del consultorio; la vista previa no puede prometer lo que el tramo no hace | Sacar la condición `empty` de `computeFill` y de `covEmpty` |
| REV-W2-3 🔄 **dado vuelta** (DEC-REP) | La plata de un paciente archivado **ya no cuenta** en Reportes: ni en (a) Ingresos y caja (período y anterior, reparto, medios, señas) ni en (d) Por cobrar (que ya los excluía), ni en el Excel; los cobros sin paciente siguen. `/caja` y el Inicio la siguen contando (DEC-REP-1). La página y la hoja del Excel lo avisan | Enmienda de C-REP2: Σ(a) = Caja/Ingresos **restringidos a pacientes no archivados** (`lib/reports/money-ledger-internal.ts`; `[DEC-REP1..8]`, `[DEC-REP-G1..2]`, `[REP-P1..3]` enmendados, P3 dado vuelta) | Volver a `collectedLedgerInTx` en `money-internal.ts`, sacar el predicado de señas y el aviso, y dar vuelta `[REP-P3]` |
| REP-R-1 ✅ confirmado | El Excel se audita con `auditSecurityEvent('report.export')` y no con `auditInTx` (enmienda de C-REP5) | En un consultorio en solo lectura la tx read-only rebotaba el INSERT del audit (25006) y el Excel daba 503, justo a quien se va | Volver a `auditInTx` y dar vuelta `[REP-X6b]` |

<a id="bc1-decisiones"></a>**Decisiones de Martin** (las no decididas el 13-nov siguen con su default y se exponen al cierre del
Bloque C):

| ID | Pregunta | Recomendación |
|---|---|---|
| ZA-2 (A) + REP-PERF-1 (A) | **Una migración aditiva nueva**: trigger `Booking_reject_import_undone` (cierra el turnero y Planes, que hoy dejan una ventana de ms para dar turno a un «Import deshecho») + índice `PatientImportRow("batchId","resultPatientId")` | **Diferida al cierre del Bloque C** (decisión 1, 13-nov: todavía no hay push). Sigue haciendo falta antes del primer import real de TMP. SQL en `wip-20/bc1-hallazgos.md` «## ZA» y handoff «REP-PERF (W4) → ZF1» |
| REP-PERF-3 | `/reportes` mide 140,4 kB contra la meta 140 de C-REP7 (el mapa de clases del CSS module) | ✅ **Decidido (decisión 4, 13-nov): meta ≤ 141** (ADR-049 «Bundle.»; la baseline guarda 140,4 medido, no la meta) |
| R-W0-3 | El trigger asigna con el **primer turno insertado**, también uno del turnero que vence sin pagar o se cancela enseguida | Dejarlo (C-IMP7 literal); si se quiere «primer turno confirmado», es un cambio de M30 antes de prod |
| IMP-RPT-4 | Deshacer una reimportación no vuelve a archivar a los que ese lote **reactivó** (quedan con motivo `not_created`) | Dejarlo |
| IMP-MAP-4 | No hay campo «Nombre y apellido» en una sola columna para planillas genéricas | Esperar al primer import real |
| IMP-UI2a-1 | «Aplicar a todos» por tipo de conflicto no está (sí «Aceptar sugerencias») | Dejarlo afuera salvo pedido |
| ZB-24 | «Asignar a…» en lote no existe en tablet ni en el celular (las casillas son de escritorio, MB2-PAC) | Dejarlo; el «⋯» de cada fila reasigna de a uno |
| REP-M | El catálogo público (`lib/saas-plans-public.ts`) no promete Reportes (tope de 8 bullets) | Sumarlo cuando BC1 esté en prod, fusionando un bullet |
| D-REP-K1 | El período en curso se compara contra el anterior **completo** (como el Inicio) | Dejarlo; la página aclara «hasta hoy» |
| REP-Q2-2 | «≤ 4 sentencias por bloque» se lee como lo propio del bloque; (b) suma el motor de disponibilidad tal cual (10 con roster) | Dejarlo: re-implementar las franjas rompería la paridad con el Mes |

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| R-W0-1 | baja | `prisma/migrations/20261112120000_bc_import_pacientes/migration.sql:46-47` | 🟢 IMP-UNQ | El comentario decía que el turnero guarda el contacto repetido cuando todavía lo dejaba afuera; IMP-UNQ lo volvió cierto (el SQL no se tocó: cambiar el comentario cambia el checksum) |
| R-W0-2 | baja | CLAUDE.md, ARCHITECTURE, AUDIT, ROADMAP | 🟢 DOC | «4B con M30» corregido: 4B va con BC3 con número a asignar; M31 = F1 |
| R-W0-4 | baja | M30 `PatientImportBatch_assign_fkey` | 🟡 aceptado | Sin índice del lado del lote: el borrado duro de un profesional haría seq scan de los lotes. No hay borrado duro de profesionales y son pocos lotes |
| IMP-MIG-2 · IMP-UNDO-1 · IMP-UNDO-1b | media | `lib/bookings-core.ts` | 🟢 INT-W3 + ZF1 | Carrera deshacer ↔ turno nuevo: `validateBookingRefsInTx` y la tx que inserta (`createBooking`, `createBookingsBatch`) releen `archivedReason` `FOR KEY SHARE` junto con las claves de agenda (0 sentencias nuevas) y rechazan «Restauralo para darle un turno». `[IMP-UNDO14]`, `[IMP-UNDO-1b]` ×3 |
| ZA-2 | media | `lib/bookings-core.ts:~1657` · `lib/public-booking-internal.ts` · Planes | 🟡 (b) ZF1 · (c)(d) → migración | Editar un turno cambiándole el paciente: rechazo `import-undone` (ZF1). Turnero y Planes leen la ficha en otra tx que el INSERT: ventana de ms; la cierra el trigger de la migración nueva (decisión de Martin, arriba) |
| REP-PERF-1 | alta | `lib/patient-import-undo-internal.ts` | 🟢 ZF1 (alt. B) · índice → Martin | El deshacer de un lote grande era cuadrático (8-12 s por tramo con 6.231 filas; con 10.000 pasaba el timeout de 20 s y no avanzaba). Ahora parte de las filas APPLIED y busca la ficha por PK: < 0,5 s por tramo (`[IMP-UNDO-PERF]`) |
| ZA-1 / ZA-1b | media | `lib/patient-import-undo{,-internal}.ts` · `batch-panels.tsx` | 🟢 ZF1 + ZF2 | «Deshacer» con otro lote abierto chocaba con el único `_open_key` (23505 → toast genérico). Ahora el server responde «Hay otra importación abierta…» y la página lo dice antes, con «Ir a la importación abierta» |
| ZA-3 | media | `undoRelationExistsSql` | 🟢 ZF1 | Los EXISTS de «tocado» no filtraban por consultorio (seq scan de las tablas de todos los consultorios en prod BYPASSRLS). `x."tenantId" = $N` en las 12 tablas que lo tienen; una sola función para deshacer y confirmar. `[ZA-3]` |
| ZA-4 | baja | `lib/patient-import-purge-internal.ts` | 🟢 ZF1 | La purga dejaba el encabezado del mapeo (en una planilla sin encabezado es el primer paciente) y `externalId` del staging. `[ZA-4]` |
| ZA-5 | baja | `lib/patient-import/xlsx-read-internal.ts` | 🟢 ZF1 | .xlsx sin tope de descompresión: `zip-guard.ts` rechaza > 64 MB sin comprimir o > 500 entradas antes de cargar ExcelJS. Límite: un zip que miente en el directorio central pasa. `[ZA-5]` |
| ZA-6 | baja | `lib/patients.ts` `assignPatientToPractitioner` | 🟢 ZF1 | Pasar uno a «Consultorio común» desde la ficha no apagaba la auto-asignación. `[ZA-6]` |
| ZA-7 | baja | `lib/patient-import.ts` | 🟢 ZF1 | 7 `patientImportBatch.update` sin `tenantId` en el where (regla AGENTS §4). Guard `[ZA-7]` |
| REV-W2-1 | media | `lib/patients.ts` `updatePatientImpl` | 🟢 REV-W2 | Editar cualquier campo reescribía el DNI normalizado y chocaba con el único crudo de un archivado. `[IMP-PAT2]` |
| REV-W2-2 | baja | `lib/public-booking-internal.ts` | 🟢 INT-W2 | El turnero guarda el DNI normalizado, como el alta manual y el import |
| REV-W2-4 | baja | `lib/patients-bulk-assign.ts` | 🔵 C | 200 `auditInTx` secuenciales en «Asignar a…»: bien en local; si se ve lento contra Supabase, `auditEvent.createMany` |
| REV-W2-5 | baja | `[IMP-PAT5]` | 🟢 IMP-UI4 | Soporte de Plataforma contra «Asignar a…»: rechazo sin escribir en los 3 roles |
| IMP-COMMIT-1 | baja | `lib/patient-import-commit-internal.ts` | 🟡 aceptado | El tramo lockea las fichas por bloques de 50: deadlock teórico con otra tx que tome varias fichas en otro orden; Postgres aborta una y el tramo se reintenta sin duplicar. ZA lo dio por aceptable |
| IMP-UNDO-3 | baja | purga | 🟡 aceptado | Un lote trabado en COMMITTING/UNDOING ocupa el único lote abierto; la UI ofrece «Retomar» en los dos. Sin herramienta de Plataforma |
| IMP-RPT-1 | baja | `lib/patient-import/{normalize,types,copy}.ts` | 🟢 REV-W1 | Códigos de aviso duplicados entre sesiones: unificados en `types.ts` |
| REP-Q1-4 / REP-Q2-3 | baja | `lib/reports/report-tx-internal.ts` | 🟢 INT-W2 | Tres envoltorios de tx distintos → uno (`runReportBlockTx`, 15 s de tx, 5 s por sentencia) |
| REP-T-3 | baja | `tests/integration/rep-money.test.ts` | 🔵 C | `[REP-P1..P3]` repetidos en `rep-money` y `rep-parity` (miden cosas distintas): renombrar los de `rep-money` a `[REP-Q1-P*]` |
| REP-PERF-2 | media | `components/patients/*` | 🟢 ZF1 + ZG | `/pacientes` arrastraba todo `copy.ts` del import por `IMPORT_BADGES`: `badges.ts` aparte, baseline 158,3 → 155 |
| REP-PERF-4 | info | `prepareImportInsurers` | ⚪ benigno | `created` 0 vs 1 según el rol: sale del estado del catálogo global de `Payer` del Docker entre corridas, no del rol |
| ZB-1..23 | media/baja | pantallas de Importar, Reportes y la ficha | 🟢 ZF1 + ZF2 | Revisión visual con capturas a 1440 / tablet / 390: select de obra social que cortaba el nombre, conflictos apilados, pestañas fuera de pantalla a 390, barra de «Importar» que tapaba el 28 %, conteos de la barra, «Se mantuvieron» con motivos duplicados, «Agregar turno» en un archivado, filtros que se abrían solos, montos partidos, mes en `<input type=month>` (Safari), axe `scrollable-region-focusable` y `link-in-text-block`, colores de «Falta DNI», copy. Sin overflow horizontal; detalle en `bc1-hallazgos.md` «## ZB» y «## ZF2» |
| ZB-23 (e) | baja | `lib/patient-import/copy.ts` | 🔵 C | «Descartar» por fila choca con «Descartar importación»: opción «No importar» (arrastra el E2E) |
| IMP-UI2a-3 · IMP-UI2b-2 | baja | vista previa | 🔵 C | NEEDS_REVIEW sin pestaña propia (la página abre la del `kind` y el banner cuenta); si cuesta, filtro `?revisar=1` |
| IMP-E2E-4 | info | `tests/e2e/support/imp.ts` | 🟡 conocido | Los specs del import suman ~9 logins; con la suite entera el `/login` (10/min por IP) puede frenar: `impLogin` reintenta una vez a los 61 s |
| ZG-1 | media | `app/(app)/pacientes/page.tsx` · `patients-directory.module.css` | 🟢 ZG | El link «Importar pacientes» medía 42 px y rompía `[MB2-BASE] tapTargetsUnder44` en 360/390/768/1024t: 44 px en tablet y abajo |
| ZG-2 | baja | `tests/e2e/{pacientes,whatsapp}.spec.ts` | 🟢 ZG | `getByLabel("Teléfono")` matcheaba también «Otros teléfonos» y «Agregar teléfono»: `{ exact: true }`. No era un bug de producto |
| INT-W2-1 | baja | `tests/integration/pl3b-team.test.ts` `[BO-Z B1]` | 🟢 CF6a (ZG-2) | Dos transferencias de titularidad simultáneas: el perdedor tiró `ForbiddenError` en vez de `{ ok: false }` 1 vez en `:service`. Si se repite, que el perdedor devuelva el copy |
| CF5-MIG3 | baja | `tests/integration/cf5-mig.test.ts` | 🔵 C (flaky, `ppc tests-intermitentes`) | Compara un `updatedAt` del reloj del host (Prisma) con uno del trigger (`clock_timestamp()` de la DB): si la VM de Docker va unos ms atrás, falla (8-17 ms). Leer el `before` de la DB o comparar con margen |

### <a id="ronda-f1"></a>Ronda F1 (13-nov): ejercicios con imágenes 4:5, galería y compartir (M31, ADR-051)

> En prod desde el 16-nov (push único M25…M33b).

Pedido de Martin del 12-nov: «que los Profesionales carguen formato 4:5 y quede prolijo, con carousel y unas animaciones
buenas […] y que se pueda compartir de varias maneras con sus pacientes». Diseño `wip-20/bc-design-f1.md` (SQL de M31,
C-EJ1..12, D-EJ-1..11); detalle sesión por sesión en `wip-20/f1-hallazgos.md` y `wip-20/f1-handoffs.md`. Rama
`dev-bloque-c`: `6378c44` (W0, M31) · `e1be006` (W1) · `829fbda` (W2) · `1594162` (W3 EJ-E2E y Z: ZA, ZB, ZF1, ZF2, ZG,
DOC) + la ola **DEC** (abajo), **sin push**. Sin altos ni bloqueantes en ningún revisor (W0-REV, W1-REV, W2-REV, ZA, ZB).

**Gate ZG (13-nov) ✅:** `tsc` 0 · `guard:isolation` OK · `check:actions` OK (475 en el manifest) · `next lint` 0 errores ·
unit 772 archivos / 11.724 en UTC (11.723 + 1 skip en AR) · integración por rol: kinesoft_app 5.177 ✓ (1 rojo por P1001
del Postgres local con el build en paralelo, `[PP-MTX0]`, 84/84 ×3 al re-correr), owner 5.122 ✓, service 5.178 ✓ ·
M31 re-verificada objeto por objeto en el Docker (58 migraciones, ninguna pendiente) · `perf:bundle` 0 fuera de presupuesto
(`/e/[code]` 103,0/120 · portal del ejercicio 111,0/125 · `/biblioteca/[slug]` 142,4 · `/pacientes/[id]` 175,4 ·
`/agenda` 179,2/180, que F1 no movió) · isla de la galería 2.038/2.048 B gz · E2E 276 ✓ + 9 skip (1 rojo por el mismo
P1001 en `cf-turnero`, 7/7 ×3 al re-correr); `ej-ejercicios` 14/14 en `@390` y `@tablet`.

<a id="f1-dec"></a>**Decisiones de Martin del 13-nov (literales) y ola DEC.**
2. F1 · EJ-MIG-H1: **se agrega el CHECK** `("revokedAt" IS NULL OR "publicCode" IS NULL)` en `PatientExerciseShare`.
   Va en la próxima migración aditiva = **M32 (W0 de BC2)**, con su precheck. NO se hace en DEC.
3. F1 · ZA-5: **la Secretaria NO crea ejercicios**. Gate `canEditOwnExercises` en el alta (server) + la UI no ofrece «Nuevo
   ejercicio» a quien no puede.
6. F1b, se hace AHORA: **vista previa (OG) con foto siempre** (miniatura JPEG generada y guardada al subir la foto; sin foto,
   una OG de diseño «mockup» prolija con el nombre del ejercicio y del consultorio; enmienda de C-EJ8; sin PHI ni
   `frequency`; ≤ 300 kB siempre, meta ≤ 200) · **los colores elegidos por el consultorio** (`Tenant.palette`) en
   `/e/<code>` y en su OG · **las flechas del lightbox** se corrigen (deshabilitadas u ocultas con ARIA correcto; mismo
   criterio en la galería).
7. Las fotos de ejercicios en el export del consultorio: **queda para F1b** (no se hace).
8. Nuevo: **inputs de búsqueda y selects con flecha/ícono pegados al borde derecho** (captura de Martin): revisar todos y
   dejar un aire consistente, con un guard que impida volver atrás.

(Las decisiones 1, 4 y 5 son de BC1: [«Ronda BC1»](#bc1-dec).) **La ola DEC** (13-nov, sin migración; sesiones DEC-MIN,
DEC-REP, DEC-OGU, DEC-PUB, DEC-GAL, DEC-SEL, revisor DEC-REV, integrador DEC-INT; detalle en `wip-20/dec-hallazgos.md` y
`wip-20/dec-handoffs.md`) aplicó 3, 4, 5, 6 y 8; **F1b quedó hecho salvo las fotos en el export** (decisión 7) y lo
diferido de antes (D-EJ-7/8, 1:1, etc.). Decisión 8: una regla compartida en `app/globals.css`
(`select:not([multiple]):not([size])`, chevron a 16 px del borde, 14 en controles chicos, padding derecho 38-40 px, con
`!important` solo en appearance/background-image/posición/padding-right para ganarle a ~40 selects con estilo inline); el ✕
nativo de `input[type=search]` y el ojo de la contraseña a ≥ 14 px; guard `[DEC-SEL1..7]`.

<a id="f1-defaults"></a>**Defaults D-EJ (rigen; Martin los confirma).**

| ID | Qué quedó | Cómo se revierte |
|---|---|---|
| D-EJ-1 | Crear (desde DEC, decisión 3), editar y archivar propios y sus fotos, y crear etiquetas desde el combo: Titular, Profesional o co-titular (con audit); Secretaria, Facturación y Administrador/a no (EJ-EX-H3 f) | `canEditOwnExercises` |
| D-EJ-2 | Solo 4:5 | 1:1 en F1b (recorte con otra proporción + CHECK de la ingesta) |
| D-EJ-3 | Peso numérico en kg con decimales, paso 0,5 en la UI (EJ-K-D1); bandas en las instrucciones | `WEIGHT_STEP_GRAMS` = 250 para 1,25 kg, sin tocar la base |
| D-EJ-4 | El link no vence mientras el compartido esté vivo; se regenera o desactiva | Vencimiento = columna nueva |
| D-EJ-5 | El link muestra la indicación en texto libre; el cajón avisa al compartir | — |
| D-EJ-6 | El link no muestra al profesional, solo el consultorio | Sumar al DTO de C-EJ7 |
| D-EJ-7 | «Duplicar como propio» desde un global → F1b | — |
| D-EJ-8 | Peso y descanso en las sesiones del plan → F1b | — |
| D-EJ-9 | Sin subir video ni GIF: solo YouTube | — |
| D-EJ-10 | Sin QR: se imprime la página | — |
| D-EJ-11 | Sin tope por consultorio más allá de 10 fotos por ejercicio | — |

<a id="f1-sesion"></a>**Decisiones de sesión con default (revertibles; Martin las confirma).**

| ID | Qué quedó | Recomendación |
|---|---|---|
| EJ-K-D2 · EJ-XS-H3 · EJ-PUB-H4 | Peso y descanso se precargan del ejercicio al compartir y se guarda lo efectivo; el portal y el link **no** caen al default después (series/reps sí, como antes) | Dejarlo: cambiar el default no cambia indicaciones ya dadas |
| EJ-K-D3 | «Descanso» en segundos hasta 60 («60 s»), después «1 min 30 s» | Dejarlo |
| EJ-XS-H4 | «Regenerar» sin link vivo emite uno (audita `link.create`); «Desactivar» sin link = ok sin audit | Dejarlo |
| EJ-XS-H5 | Un ejercicio o ficha archivados no **emiten** link; uno que ya existía se puede desactivar. Desde ZA-1 la ficha archivada tampoco **abre** (404 idéntico) y desarchivarla lo revive | Dejarlo |
| EJ-XS-H7 | Rate limit de emisión: 60 / 10 min por usuario (C-EJ6 no lo pedía) | Dejarlo |
| EJ-EX-H3 | Video guardado canónico, el `slug` no cambia al renombrar, editar es parche y audita solo nombres de campos | Dejarlo |
| EJ-IMG-H1 · H2 | Las fotos no mueven el CAS del formulario; borrar compacta las posiciones | Dejarlo |
| EJ-GAL-D1..D4 | `object-fit: contain`; una sola foto no es carrusel; «Paso n de N» sobre cada foto; swipe dentro del lightbox | Dejarlo |
| EJ-UP-H2 · H3 | En el portal la miniatura pasa a 4:5 para todas las filas; detalle = galería → título → chips → video → pasos | Dejarlo |
| EJ-UE-H4 | El editor muestra «Fotos» primero | Dejarlo |
| EJ-UI-H2 | Botones de orden «Antes / Después» (← →) en vez de ↑↓; el teclado toma las cuatro flechas | Dejarlo |
| EJ-US-H2 · H3 · H5 | Al compartir uno nuevo el cajón no se cierra (pasa a editarlo); el link se crea a pedido desde cualquier manera; «Aparece en su portal del paciente» | Dejarlo |
| EJ-E2E-H3 | «Cancelar» del pie del editor descarta la bandeja sin preguntar (X, Esc y fondo sí preguntan) | Dejarlo (convención del Drawer) |

<a id="f1-decisiones"></a>**Decisiones de Martin** (decididas el 13-nov, arriba; lo que no se decidió sigue con su default):

| ID | Pregunta | Recomendación |
|---|---|---|
| ZA-5 (= EJ-EX-H1 = W1-REV-8) | El **alta** de un ejercicio propio no tenía gate de rol: por RPC la Secretaria podía crear uno que después no podía editar | ✅ **Aplicado en DEC** (decisión 3): `createExerciseImpl` y `ensureTag` (DEC-REV-1) con `canEditOwnExercises`; la UI no ofrece «Nuevo ejercicio»/«Nueva maniobra» sin `canCreateOwnExercises()`. `[DEC-MIN1/2]`, `[DEC-REV1]` |
| EJ-MIG-H1 (= W0-REV-4) | La base no exige «revocado ⇒ sin link»; hoy lo cubren dos barreras de código (revocar limpia en el mismo UPDATE, `[EJ-XS5]`; el resolver solo acepta vivos) | ✅ **Decidido (decisión 2): se agrega el CHECK** `("revokedAt" IS NULL OR "publicCode" IS NULL)` en **M32** (W0 de BC2), con su precheck. No en DEC |
| EJ-UL-H4 | `/e/` no usaba la paleta del consultorio | ✅ **Hecho en DEC** (DEC-PUB, enmienda de C-EJ7): `palette` en el DTO público, `/e/` y su OG con los colores del consultorio. El logo sigue diferido (F1b) |
| EJ-UL-H1 · EJ-E2E-2 | La OG era PNG (`next/og`): con una foto real pesaba ~850 kB y, si pasaba 280 kB, salía sin foto | ✅ **Hecho en DEC** (DEC-OGU + DEC-PUB, enmienda de C-EJ8): miniatura JPEG al subir, OG con foto siempre o «mockup» con la paleta, < 300 kB. Queda DEC-PUB-H1 |
| EJ-EX-H2 | El export del consultorio no incluye las fotos (las columnas nuevas de `Exercise` sí) | **F1b** (decisión 7), con el resto de los adjuntos; tampoco las miniaturas OG |
| EJ-PUB-H1 | Un global compartido por link muestra la media del catálogo sin login | Dejarlo (paridad con el portal; no es PHI) |

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| EJ-MIG-H2 | baja | M31 `ExerciseImage_exercise_position_key` | 🟢 EJ-IMG | El único diferible no sirve para `ON CONFLICT` y falla recién al COMMIT (P2002): la ingesta toma el advisory lock y re-cuenta. `[EJ-MIG3]` |
| EJ-MIG-H3 | media | bucket `exercise-media` en prod | 🔴 Martin | Tarea de consola antes del push: privado, acepta `image/jpeg`, límite ≥ 1,5 MB. Lo verifica `pre.M31.storage` (FAIL bloqueante, W0-REV-5). [EXTERNAL-CONFIG §0.21](EXTERNAL-CONFIG.md#f1) |
| EJ-MIG-H5 | baja | `tests/integration/pp-mig.test.ts` | 🟢 EJ-MIG | `[PP-MIG1]` fijaba columnas e índices exactos de M27: filtra lo de M31 con el porqué |
| EJ-MIG-H7 | info | M31 | 🟡 drift aceptado | `migrate diff` propone borrar solo el único diferible (y fallaría): no se acepta |
| W0-REV-1..3 | baja | precheck, RUNBOOK, `schema.prisma` | 🟢 W0-REV | Conteos de `Exercise` y `PatientExerciseShare` en el precheck, cadena del RUNBOOK, comentario de C-EJ3 |
| EJ-XS-H6 · ZA-3 | baja | `lib/patient-exercise-shares-internal.ts` | 🟢 EJ-XS + ZF1 | Colisión del código: `SELECT EXISTS` previo + reintento de la tx; el código nunca sale en un log (owner lo imprimía en el DETAIL del 23505). `[EJ-XS4]` |
| ZA-1 (= W1-REV-4) | media | `lib/public-exercise-link-internal.ts` | 🟢 ZF1 | El link de un paciente archivado (a mano o por «Import deshecho») seguía abriendo: `patient.archivedAt IS NULL` en el WHERE, mismo 404 y mismo costo. `[EJ-PUB4] ZA-1` |
| ZA-2 (= EJ-IMG-H3 = W1-REV-7) | baja | `lib/exercise-images-internal.ts` | 🟢 ZF1 | Un PNG por RPC se guardaba con clave `.jpg`: el server acepta solo JPEG («La imagen tiene que ser JPEG. Volvé a recortarla.»). `[EJ-IMG1] ZA-2` |
| ZA-4 | baja | `lib/redact.ts` | 🟢 ZF1 | `redact()` tapa `/e/`, `/invite/` y `/pagar/` en los logs. `[F1-ZA4]` |
| W2-REV-4 | media | `lib/client-error-report.ts` | 🟢 W2-REV | El boundary reportaba el pathname con el código de `/e/`: `scrubTokenPaths` lo tapa |
| ZA-6 | baja | `components/exercise-link/view-logic.ts` | 🟢 ZF2 | El `og:description` llevaba la frecuencia (texto libre, puede tener PHI) y queda en el chat aunque se revoque: fuera |
| ZA-7 · W2-REV-7 · ZB-3 | media | `exercise-share-ways.tsx` · `print-button.tsx` · `gallery.tsx` | 🟢 ZF2 · 🟡 iOS | «Imprimir» abre `/e/<code>?imprimir=1` con `noopener` e imprime cuando cargó (fotos lazy pasadas a eager + decode, tope 3 s). Falta probar el auto-print en iOS y las laterales en Safari/Firefox ([QA «F1»](QA.md)) |
| W2-REV-1 | alta | `app/(app)/biblioteca/[slug]/page.tsx` | 🟢 W2-REV | El Drawer abierto desde «Agregar fotos» se desmontaba con la primera foto subida y cortaba la cola |
| W2-REV-2 | media | `exercise-editor-drawer.tsx` | 🟢 W2-REV | La bandeja de fotos sin subir no entraba al dirty-guard |
| W2-REV-3 | media | `image-manager.tsx` | 🟢 W2-REV | Reorden con teclado: el asa perdía el foco |
| W2-REV-8 · W2-REV-9 | baja | `app/(booking)/e/[code]/error.tsx` · `image-manager.tsx` | 🟢 INT-W2 | Error propio de `/e/` («No pudimos cargar el ejercicio»); «Borrar» bloqueado mientras viaja un reorden |
| W2-REV-10 · EJ-PUB-H2 | baja | rate limit de `/e/` | 🟡 aceptado | Página y OG comparten 60/min/IP: a escala, alguna vista previa de WhatsApp saldría genérica (no filtra nada) |
| EJ-E2E-1 · ZB-1 | media | `gallery.module.css` | 🟢 ZF2 | En el papel salían flechas y fotos lavadas o achicadas |
| EJ-E2E-2 | media | `app/(booking)/e/[code]/opengraph-image.tsx` | 🟢 ZF2 + DEC | OG de ~850 kB con una foto real: tope 280 kB (ZF2); desde DEC usa la miniatura JPEG de la primera foto y nunca la foto entera. `[EJ-UL3]`, `[DEC-PUB2..8]` |
| ZB-2 | media | `gallery.module.css` | 🟢 ZF2 | A 390 el vecino asomaba 2 px (la pista de «deslizá»): ahora 16 |
| ZB-4 · ZB-5 · ZB-18 | media/baja | copy de `/e/`, epígrafe y alta | 🟢 ZF2 | «Cuánto hacer» / «Cómo se hace»; el epígrafe ya no invita a «Paso 1:» (el número lo pone la galería); «Por defecto al compartir» como título |
| ZB-6..10 · ZB-12..16 · ZB-22 | baja | editor, recorte, lightbox, detalle | 🟢 ZF2 | Ficha «Descanso» partida, doble contador de fotos, epígrafe de la miniatura, tarjeta «No sirve» con el nombre, pie del editor a 390, fotos del lightbox del mismo tamaño, lugar para las flechas, slider de zoom de 28 px, copy del recorte con mouse, unidades en minúscula, botones del link mitad y mitad |
| ZB-11 · ZB-17 | baja | `gallery.*` | 🟢 ZF2 | Contraste de la píldora (≈ 6,3:1) y de los puntos; Tab ya no cae en las fotos de los costados |
| EJ-UP-H1 | baja | `components/portal/exercise-list.tsx` | 🟢 ZF2 + DOC | Componente sin uso desde ES4: borrado (también su `[EJ-UP6]`) |
| INT-W2-H1 | media | suite completa | 🟢 INT-W2 | 10 rojos que ninguna sesión vio por correr solo su área |
| ZF2-H1 | info | `components/exercise-gallery/*` | 🟡 DEC | La isla mide 2.060 de **2.112** B (tope subido +64 en DEC-GAL por las flechas): lo próximo que se sume sale de otro lado primero |
| ZF2-H2 | info | lightbox | 🟢 DEC-GAL | En la primera/última foto la flecha queda atenuada, `aria-disabled` + `tabIndex -1`, el click no hace nada y no cierra el lightbox; mismo criterio en la tira. `[DEC-GAL1..5]` |
| ZB-19 · ZB-20 | info | — | ⚪ | Swipe lento en el umbral (celular real); en Chromium `fullPage`/`emulateMedia` prenden `(hover: hover)` en un contexto móvil |
| ZB-21 | info | `.k-drawer-panel [data-drawer-footer]` | 🔵 C | El pie sticky de los Drawer deja ver ~22 px de contenido (también en otros cajones) |
| ZG-1 | info | Docker local | ⚪ | P1001 intermitente con build e integración en paralelo: no correrlos juntos en el gate |
| ZG-2 | info | `/agenda` 179,2 / 180 | 🔵 PF / C | F1 no la movió; el próximo agregado al workspace la pasa |

<a id="f1-dec-hallazgos"></a>**Ola DEC (13-nov) · integración DEC-INT:** `tsc` 0 · `guard:isolation` OK · `check:actions` OK (461 ids, 475 en
el manifest) · unit 778 archivos / 11.759 en UTC (11.758 + 1 skip en AR) · integración `ej-`/`exercise`/`rep-`/`report`/
`imp-`/`patient-import` (26 archivos) en los 3 roles: kinesoft_app 286 ✓, owner 286 ✓, service 286 ✓. Sin build ni E2E
(los corre el gate DEC-ZG).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| DEC-REV-1 | alta | `lib/exercises.ts` `ensureTag` | 🟢 DEC-REV | El «crear etiqueta» del combo escribe en la tabla GLOBAL `Tag` y solo cortaba por módulo: por RPC la Secretaria seguía creando etiquetas. Mismo gate C-EJ3 después de solo lectura y módulo. `[DEC-REV1]` |
| DEC-REP-1 | media | `/caja` e Inicio vs Reportes | 🔵 cierre C | Con un archivado que cobró en el mes, Reportes da menos que `/caja` e Ingresos del Inicio (y el reparto). Avisado en la página y el Excel. Recomendación: dejar Caja e Inicio como están (son la caja real) |
| DEC-PUB-H1 | media | `opengraph-image.tsx` | 🔵 cierre C | El PNG compuesto (foto + nombres + paleta) solo entra en 280 kB con fotos lisas; con una de cámara sale la miniatura JPEG sola, sin nombres ni paleta en la imagen (van en `og:title`). Opciones: (a) así, (b) siempre la miniatura, (c) hornear la paleta al subir. Recomendación: (a), y (b) si el QA real de WhatsApp se ve raro |
| DEC-REP-2 | baja | `lib/reports/money-ledger-internal.ts` | 🟡 deuda | Copia de ~130 líneas de la sentencia de Caja (`lib/caja-*` no era de DEC); la vigilan `[DEC-REP-G1]` y `[DEC-REP1]`. Cuando se toque Caja: `opts.excludeArchivedPatients` en `collectedLedgerInTx` y borrar la copia |
| DEC-REP-4 | info | Reportes | 🔵 cierre C | La regla mira el estado de HOY: archivar saca la plata también de meses cerrados y del período anterior; restaurar la devuelve (`[DEC-REP6]`). Recomendación: dejarlo |
| DEC-OGU-H1 | info | miniatura OG | 🟡 aceptado | La tarjeta con foto no lleva paleta ni nombre (se quedarían viejos al renombrar o cambiar la paleta) |
| DEC-PUB-H2 · DEC-REV-6 | baja | `opengraph-image.tsx` | 🟡 QA | Cuando sale la miniatura, `og:image:type` dice png y el cuerpo es JPEG (`contentType` es estático en Next). Verificar en el QA en celular real |
| DEC-PUB-H3 | baja | logs | 🔵 C | Una foto sin miniatura loguea `storage.failed "Object not found"` en cada pedido de la OG. Si molesta, tratar el 404 como `null` |
| DEC-PUB-H5 · DEC-GAL-H2 | info | `/e/` · galería | 🟡 gate/QA | Sin mirar en navegador: `/e/` en coral/violeta/tmp y las flechas apagadas con mouse, reduced motion y foco al llegar al extremo |
| DEC-REV-5 | baja | `lib/exercise-image-crop.ts` `renderOgThumb` | 🟡 QA iPhone | No libera sus 2 canvas (~3 MB): con muchas fotos en Safari iOS puede pegar en el tope de memoria; si el QA falla, `width = 0` en un `finally` |
| DEC-SEL-H1 | baja | selects de ancho automático (`datetime-24-picker`, `schedule-slots-editor`, `day-lock`, `block-mode`) | 🟡 gate | Quedan ~10-12 px más anchos con el chevron nuevo («00»: 50 → 61 px): mirarlos a 360 px |
| DEC-SEL-H2 | info | `components/sala/sala-css.ts:93-97` `.sala-search-clear` | 🔵 cierre C | Círculo de 32 px a 2 px adentro de una píldora de 36 (diseño de píldora anidada, dejado a propósito). Si Martin lo quiere con aire: `padding: 0 4px 0 12px` |
| DEC-SEL-H3 · DEC-REV-3 | baja | `app/globals.css` · `[DEC-SEL3]` | 🟡 aceptado | El `!important` es deliberado: un select que necesite la flecha nativa se excluye a mano. El guard no ve una regla ≥ 0,3,0 con `!important` aplicada a un select por clase (hoy no hay ninguna) |
| DEC-SEL-H4 | info | `components/sala/desk/desk-css.ts:111` | ⚪ | `.desk-search kbd` a 10 px del borde: es un atajo de teclado, no un chevron |
| DEC-MIN-H3 | baja | toast de deshacer | 🟡 aceptado | Sigue «se mantuvieron N (ver motivos)» sin «modificados»: los mantenidos incluyen «ya estaba» y «ya estaba archivado», que no son modificaciones |
| DEC-INT-1 | info | dueños | ⚪ | `app/(app)/terapia-manual/page.tsx` (DEC-MIN) y `lib/exercise-share-types.ts` (DEC-PUB) no tenían dueño en DEC: cambios mínimos y revisados por DEC-REV |


### <a id="ronda-bc2"></a>Ronda BC2 (13/14-nov): HC por registro (M32, ADR-046)

> En prod desde el 16-nov (push único M25…M33b).

Decisiones 1 y 7-10 de Martin (10-nov): un paciente por consultorio; la HC es de quien la escribe y se comparte a mano
(«Solo yo» / «Compartida con…» / «Compartir mi historia clínica con…»); estricto + custodia; el suplente carga y el
responsable confirma. Diseño `wip-20/bc-design-hcr.md` (SQL de M32, C-HCR1..10 literales, D-HCR-1..8, PA-1..14); detalle
sesión por sesión en `wip-20/bc2-hallazgos.md` y `wip-20/bc2-handoffs.md`. Rama `dev-bloque-c`: `192146c` (W0, M32) ·
`55efc3a` (W1) · `c6045c4` (W2) · `1b701de` (W3) · Z (ZA, ZB, ZF1, ZF2, ZG, DOC) **sin commit**; **sin push** (el push va
al final del Bloque C). Modelo en [ARCHITECTURE ADR-046](ARCHITECTURE.md), matriz en [SECURITY §1.1](SECURITY.md), QA en
[QA «HCR»](QA.md), prod en [RUNBOOK «M32 en prod»](MIGRACIONES-RUNBOOK.md). IDs: los `ZA/ZB/ZF/ZG` de esta ronda son de
BC2 (no los de BC1, F1 ni PP).

**Gate ZG (14-nov) ✅** (árbol = `1b701de` + ZF1 + ZF2 + ZG; build y E2E en copia aislada sin `.env*`): `tsc` 0 ·
`guard:isolation` OK · `next lint` 0 errores (3 warnings previos a BC2) · `next build` OK · `perf:bundle` exit 0 (`/agenda`
179,4/180 · `/pacientes/[id]` 175,6/180 · `/seguimiento/[sessionId]` 174,0/180 · `/reportes` 140,7/141 · portal máx.
114,9/125 · turnero máx. 123,5/135 · públicas máx. 114,3/120 · `/tv` 116,9/125) · `check:actions` OK (518 ids, 532 en el
manifest; primera vez en BC2) · surface guard (b) verde · unit 794 archivos / 11.961 en UTC (11.960 + 1 skip en AR) ·
integración completa kinesoft_app 5.717 + 27 skip, owner 5.661 + 83 skip (`rls-isolation` y `pooler` se saltean con
BYPASSRLS), service 5.717 + 27 skip · `tests/perf` 65/65 (`plans.perf` 16/16 con los techos 27/28 sin tocar) · `migrate
deploy` sin pendientes (59) y M32 re-verificada objeto por objeto · E2E 282 ✓ + 9 skip (OTP) con el harness final;
`hcr-registro` 7/7 en 3 corridas seguidas; `mb2-tap-audit` verde.

<a id="bc2-enmiendas"></a>**Enmiendas y cierres** (los escribe DOC; el código ya los cumple):
- **§5.6 enmendado:** `full` = DATOS, nunca HC ajena (ver el texto de §5.6). `PatientShare` congelada.
- **§5.50 ampliado:** el export completo trae además grants (vivos y revocados), resúmenes por autor, autor de archivos,
  confirmaciones de sesión y ejercicios compartidos sin `publicCode`; corta por inactividad (ZA-8).
- **§5.54 enmendado:** el gate devuelve también el `scope` del resolver y los custodios; leer = filtrar por registro.
- **EV2-D15 enmendada:** anular una ficha ajena = solo el custodio (el Titular y el co-titular ya no). **EV2-D14 derogada
  en lo ajeno (PA-4):** enmendar una raíz ajena = solo el custodio; con grant solo se lee.
- **FC-D8 enmendada** (HCR-K-CAP-H2): compartir una ficha con el paciente y retirarla = autor o custodio.
- **A2a-S03 enmendado** (Seguimiento exigía `full` para todo): `full` = operativo; lo clínico de la sesión = C-HCR6.
- **C-HCR6 enmendado (W2-REV-3, default):** lo operativo del plan lo ve quien tiene datos `full` ∪ equipo ∪ turno del plan.
- **C-HCR7 ampliado (ZA-2):** una CUSTODY vale solo mientras su autor no atiende; volver a atender la revoca
  (`CUSTODY_ENDED`).
- **PA-10 enmendado (ZA-3):** en la Actividad, los eventos de HC con `entity: "Patient"` siguen la visibilidad de su raíz
  o su autor.
- **Cerrados:** **EV2-D7** (visibilidad por registro) y **a6** (el profesional con un turno tiene datos `full` y carga su
  propia ficha; ya no hace falta el compartido automático, t4z-a). **EJ-MIG-H1** cerrado por M32
  (`PatientExerciseShare_revoked_no_code_check`). Plan maestro (`~/.claude/plans/necesito-que-asumas-el-piped-engelbart.md:861`,
  fila «Visibilidad de HC por profesional»): «Privada (yo + admins)» pasa a **estricto** (yo + a quien comparta + mi custodio;
  el Titular no). El plan vive fuera del repo: se corrige ahí al próximo planning.
- **«Preservar» nuevos:** §5.101-104.

<a id="bc2-pa"></a>**Preguntas abiertas del diseño (PA-1..14): lo que quedó.**

| ID | Pregunta | Quedó | Estado |
|---|---|---|---|
| PA-1 | `Session` sin `tenantId` | Trigger `session_clinical_guard` (autor y confirmante del consultorio del plan); `[HCR-MIG12]` | 🟢 |
| PA-2 | Sesiones viejas de suplente | Confirmadas por el backfill (fecha, sin quién); local 0; R7 da el número de prod | 🟢 |
| PA-3 | Autor de `PatientExerciseShare` | Sin columna: `sharedByUserId` → profesional al leer (`authorUserIds` del scope) | 🟢 |
| PA-4 | Enmendar una raíz ajena | Solo el autor o el custodio; con grant solo se lee (`[HCR-CAP2/3/8]`) | 🟢 default (Martin confirma) |
| PA-5 | Largos del resumen | CHECK 4000/80/2000 + gate `pre.M32.summaryLengths` = 0 | 🟢 |
| PA-6 | CHECK de F1 | Validado en el acto (sin NOT VALID); gate `pre.M32.revokedWithCode` = 0, con las 2 salidas en el RUNBOOK | 🟢 |
| PA-7 | Índice de turnos | `Booking_hcr_mine_idx` dentro de la tx, sin CONCURRENTLY, fuera del horario del turnero | 🟢 |
| PA-8 | Destinatario en la base | El trigger exige que atienda; que esté activo lo exige la app (`[HCR-G4]`, `[HCR-X5]`) | 🟢 |
| PA-9 | `PatientShare` | Congelada; `setPatientShares` escribe grants AUTHOR; `[HCR-NODEL5]` prohíbe escribirla. `setPatientShares` / `getPatientShareList` borradas en [CZ](#ronda-cz); la tabla se borra en *contract* | 🟢 |
| PA-10 | Actividad | Paciente, turnos y planes siempre; sesiones y archivos si visibles; eventos de HC por raíz/autor (ZA-3) | 🟢 |
| PA-11 | `plans-move-internal.ts` | Dueño R-PLAN: `PLAN_HANDOFF` en `replanInTx` | 🟢 |
| PA-12 | REVOKE DELETE de grants | No (rompería `collectRolesChecks`); la barrera es el trigger, también para el owner | 🟢 |
| PA-13 | Archivos con autor NULL | Nadie los ve en la app (solo el export) hasta una custodia o BC4; local 0 | 🟢 default |
| PA-14 | ADMIN | Sigue en `admin` (nunca atiende) | 🟢 |

<a id="bc2-defaults"></a>**Defaults D-HCR (rigen; Martin los confirma al cerrar el Bloque C).**

| ID | Qué quedó | Cómo se revierte |
|---|---|---|
| D-HCR-1 | Quien tiene `full` por un turno opera los turnos de ese paciente igual que el a cargo (`canOperateBooking`; INT-W2-H1: reprograma, cancela, ve WhatsApp y la fila completa del directorio) | — |
| D-HCR-2 | «Dejar de compartir» el atajo ofrece, en un 2.º confirm, revocar también lo compartido uno por uno | `includeRecords` siempre `true` o `false` |
| D-HCR-3 | El responsable anterior de un plan conserva un PLAN revocable (`PLAN_HANDOFF`) si sigue atendiendo | Sacar el paso de `replanInTx` |
| D-HCR-4 | `SessionExercise.notes` es clínico (también al quitar o sustituir un ejercicio con nota) | — |
| D-HCR-5 | El título del plan es operativo para los profesionales y oculto para los no clínicos (`planTitleFor`) | — |
| D-HCR-6 | `PatientExerciseShare` es clínico del lado del equipo (lista visibles; corregir, quitar y link = autor o custodio); el portal no cambia | — |
| D-HCR-7 | Un archivo compartido (aun revocado) no se borra en duro: «Se compartió: queda en la historia clínica» | Archivados (BC4) |
| D-HCR-8 | Sin flag de runtime: `HCR_BOOKING_DATA_ACCESS = true` desde INT-W2 | Poner la constante en `false` (y el tripwire `[HCR-V12]`) |

<a id="bc2-decisiones"></a>**Decisiones de Martin** (**resueltas el 15-nov**, [Ronda CZ](#cz-decisiones-15nov): lo marcado ✅ lo hizo CZ, lo demás quedó con su default o va a CF6; texto original: se deciden al cerrar
el Bloque C, antes del push):

| ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|
| ZA-8 · HCR-R-EXP-H3 | El export completo es la única vía a TODA la HC: ¿exigir 2FA prendida + step-up? Hoy corta solo la 2FA pendiente (y, desde ZA-8, la inactividad) | Sin 2FA obligatoria | **Exigirla** (como la custodia) y avisarlo en el mensaje a TMP · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (2FA + código, `[CZ-EXP*]`) |
| ZA-7 | Una reserva pública atada a una ficha existente solo por DNI da datos `full` al profesional elegido (nunca HC) | Literal de C-HCR1 (cuenta) | Contar un `pub:%` solo CONFIRMED/COMPLETED/NO_SHOW por el staff, o excluir los que tienen `PUBLIC_CONTACT_MISMATCH_NOTE` · **15-nov:** se mantiene como hoy (decisión 5) |
| ZA-2 (excepción) · W1-REV-1 · INT-W1-H1 · HCR-U-CFG-H5 | ¿El Titular puede ser custodio de sí mismo? | Solo si es el único que atiende | Dejarla: con el corte al volver (ZA-2) ya no sirve para leer la HC de alguien activo |
| ZA-6 · HCR-R-HC-H3 | Escrituras y compartir sobre una ficha que no veo responden «anulada» / «no es tuya» (oráculo por cuid, no enumerable) | Sin cambio | Estricta solo si Martin la quiere (mover `canActAsAuthor` antes en `shareClinicalRecord`) |
| W3-REV-6 · HCR-E2E-H2 · HCR-U-FICHA-H7 | Aviso «Otros profesionales tienen fichas propias de este paciente que no están compartidas con vos» (`hasHiddenHistory`) | **No se agregó** el campo (la UI lo soporta) | Aceptarlo (booleano genérico que orienta) o descartarlo; si se acepta, el handoff está escrito · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (texto con acción, `[CZ-HC1..3]`) |
| W2-REV-3 · HCR-R-PLAN-H1 · HCR-R-DASH-H3 | Lo operativo del plan (y el progreso en Inicio/CSV) para todo `full` además del equipo y el turno | Lectura amplia (enmienda de C-HCR6) | Mantenerla |
| W2-REV-4 · INT-W2-H2 · HCR-R-DASH-H1 | C-HCR3 «≤ 1 sentencia extra por request»: perfil +3 (42), filtro por diagnóstico +2 con grant ajeno | Techos aceptados | Aceptar; −1 en el perfil si el gate recibe el scope cargado (Z o BC3) |
| INT-W2-H1 | D-HCR-1 abre la operación de turnos y la fila del directorio a quien tiene un turno | Contrato aplicado | Mantener; mirarlo en el QA con TMP · **15-nov:** se mantiene (D-HCR-1, decisión 6) |
| INT-W3-H2 | `setPatientShares` / `getPatientShareList` sin llamador (reemplazan la lista entera) | En el allowlist del surface guard | Borrarlas antes del push (con sus 6 tests) y endurecer `[HCR-NODEL5]` · **15-nov:** ✅ borradas en [CZ](#ronda-cz) (`[CZ-SEC4]`) |
| HCR-MIG-H5 | Ventana deploy → push | Deploy, `--post` y push en la misma ventana, sin uso | Así; alternativa: script de re-backfill idempotente (con `NOT EXISTS`, W0-REV-5) |
| W0-REV-1 | El autor de un archivo, resumen o sesión se puede reescribir por SQL | Guard estático `[HCR-AUT2]` + el resolver mira el autor actual | Guard en la base (BEFORE UPDATE solo NULL → valor): no entró en M33 (§H-2 de BC3); bloque listo para M33b |
| HCR-R-FILE-H1 | ¿Un registro propio da datos `full` (que el autor vea sus archivos sin datos)? | No: listar y bajar exigen datos `full` | Con la ampliación por turno prendida casi no se nota; dejarlo |
| HCR-R-FILE-H3 | `payload.name` del archivo en el audit de descargar/borrar (puede llevar PHI) | Sin cambio (la Actividad lo filtra por visibilidad) | Pasar a solo ids (`fileId`, `mime`, `sizeBytes`) en BC4 · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`{ patientId }`, `[CZ-SEC2]`) |
| HCR-R-HC-H2 | La timeline deja afuera la sesión cuya parte clínica no veo | Afuera | Así (lo operativo está en Planes) |
| HCR-R-SES-H1 · H2 · H3 | Quién escribe lo clínico de la sesión; quien reescribe pasa a ser autor; diagnóstico del plan para el PLAN y el suplente | Equipo ∪ profesional de la sesión sobre lo suyo; sí; solo el nombre del caso | Así; H3 lo decide Martin |
| HCR-R-AG-H1 | ¿El atajo AUTHOR escribe el texto del turno? | Solo lee | Así |
| HCR-R-EXP-H2 | Retirar un documento que compartió un NO autor antes de M32 | Solo autor o custodio | Sumar a `sharedByUserId` (retirar reduce exposición) si TMP lo pide |
| HCR-R-PAT-H3 · HCR-R-PAT-H6 | Compartir mi HC sin datos `full`; un único vivo por (ficha, ejercicio) con autores separados | No; sí | Así |
| HCR-K-CAP-H2 · HCR-K-CAP-H4 | Compartir una ficha ajena con el paciente; texto de un turno propio cancelado sin `full` | Autor o custodio; exige `full` | Así; H4 es 1 línea si se quiere |
| HCR-K-GRANT-H3 | ¿El destinatario puede renunciar a un compartido? | No | No por ahora |
| HCR-K-SCOPE-H1 · H2 · H5 | «∧ módulo» por tipo; EVA sin sesión; anular una raíz no corta sus grants NOTE | Módulos de hoy; lo ve quien ve al a cargo; no corta | Así |
| HCR-R-PLAN-H6 · H7 | Plan legacy al cambiar el a cargo; bitácora para todo lector | Sin traspaso; bitácora operativa | Así |
| HCR-U-CFG-H2 · H3 | Confirmar al ampliar «Todo el consultorio» (ahora son datos); «Cortar custodia» en la UI | Confirma; no hay botón | Así |
| HCR-U-FILE-H2 | Pestaña Archivos vacía para Titular sin agenda / Administrador/a | Visible y vacía | Ocultarla sin `clinical.read` · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-HCU6]`) |
| HCR-U-PAT-H3 · HCR-U-PAT-H5 · HCR-U-AG-H2 | Custodio que comparte desde el perfil; «Todavía no cargaste tu diagnóstico» (Resumen) vs «Sin diagnóstico» (Inicio) | Sin UI; dos copys | No por ahora; unificar si molesta |
| HCR-U-FICHA-H1 · H4 | Chip «Compartida» (con el paciente) junto a «Compartida con Ana»; crear + compartir no atómico | Sin cambio; ficha queda «Solo yo» con aviso | Renombrar a «Con el paciente»; atómico más adelante si molesta (BC3 no lo tocó) · **15-nov:** ✅ «Con el paciente» en [CZ](#ronda-cz) (`[CZ-HCU4]`); lo atómico, como está |
| W3-REV-5 | «Compartida con…» con 0 elegidos guarda «Solo yo» sin frenar | Guarda privado | Frenar el submit con el error y foco en la primera casilla · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-HCU5]`) |
| ZB-3 (server) | ¿Rechazar una ficha propia sobre el turno de otro profesional? | Sin cambio (el composer ya no lo elige solo) | Dejarlo |
| ZB-21 · HCR-U-PLAN-H6 · HCR-R-SES-H6 | «Pendiente de confirmar» en la PlanCard y en la lista de Seguimiento | Solo en el detalle y la timeline | Sumarlo si TMP lo pide (misma sentencia) · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-HC4..7]`, +1 condicional: W1-REV-2) |
| ZA-3 (copy) | Vacío de Actividad | Sin cambio | «Sin movimientos que puedas ver» · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-HCU7]`) |
| HCR-ZF1-H2 | `clinicalRecord.print/download` en la Actividad con el conteo de quien imprimió | Visibles | Solo si `actorId` = yo · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-SEC3]`) |
| W0-REV-2 (opcional) | ¿El footprint del reclamo (C-PP3) cuenta el resumen? | No | No (tampoco contaba `Patient.notes`) |
| HCR-U-PLAN-H2 · H7 | Equipo completo solo para quien lo maneja; selector propio en «Seguir el plan con…» | Así | Así |

<a id="bc2-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 abierto · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| HCR-MIG-H1 | media | `tests/helpers/tenant-factory.ts` | 🟢 W0 | `deleteTenantDeep` borra grants (en réplica) y resúmenes; `[HCR-MIG15]` |
| HCR-MIG-H2 · H3 | info | trigger de M32 | 🟢 K-GRANT | El trigger (BEFORE ROW) responde P0001 antes que CHECK/FK y, con RLS de otro consultorio, antes del 42501: K-GRANT mapea los 8 textos a copy |
| HCR-MIG-H4 | baja | `ej-m31` / `ej-pub` · 3 comentarios de `lib/` | 🟢 tests · 🔴 comentarios | Tests dados vuelta por el CHECK de F1. Quedan los comentarios «la base no exige revocado ⇒ sin código» en `lib/exercise-share-types.ts:313`, `lib/patient-exercise-shares-internal.ts:62` y `lib/public-exercise-link-internal.ts:17` (DOC no toca código): pasarlos a «la base lo exige desde M32; esto es la segunda barrera» en la próxima tanda |
| HCR-MIG-H5 | media | RUNBOOK | 🔵 | Ventana deploy → push (arriba) |
| HCR-MIG-H6 · H7 · H8 | info | precheck | 🟢 W0 | R2 cuenta 4 motivos (incluido «compartido»); `post.M32.backfill` fila por fila (`[HCR-MIG14]`); tests extra `[HCR-MIG13..15]` |
| HCR-MIG-H9 | info | G4 | ⚪ | `clinicalConfirmedAt = now()` según el TimeZone de la sesión (UTC) |
| W0-REV-1 | media | M32 | 🔵 · 🟡 | Autor reescribible por SQL (arriba). Defensa en dos capas: `[HCR-SC4]` y `[HCR-AUT2]` |
| W0-REV-2 | media | deshacer import | 🟢 INT-W2 | Contaba `PatientShare` pero no grants ni resúmenes: los cuenta (`[HCR-IMP1]`) |
| W0-REV-3 | baja | grant PLAN / CUSTODY | 🟢 K-GRANT | PLAN solo del responsable o su custodio (`[HCR-G3]`); CUSTODY solo sobre quien no atiende (`[HCR-X5]`) |
| W0-REV-4 | baja | FKs sin índice completo | ⚪ | `Session_clinicalConfirmedBy_fkey` y grantee: índice si alguna vez se borran profesionales |
| W0-REV-5 · W0-REV-7 · W0-REV-8 | info | backfills, R2 | ⚪ | G2/G3 no re-ejecutables tal cual; sesiones con solo EVA quedan sin autor (~0); R2 cuenta solo raíces de fichas |
| W0-REV-6 | media | RUNBOOK | 🟢 W0-REV | El mensaje a TMP decía que el compartido seguía viendo «tu» HC: es la del a cargo |
| HCR-K-CAP-H1 | media | 4 tests de UI sin dueño | 🟢 K-CAP | Dados vuelta a «custodio» (`[HCR-CAP7]`) |
| HCR-K-CAP-H2 · H4 | media/info | compartir con el paciente; `bookingFieldAccess` | 🔵 | Arriba |
| HCR-K-CAP-H3 | baja | impresión de anulada | 🟢 INT-W3 | «Anulada por otra persona del equipo» |
| HCR-K-CAP-H5 | info | `bookingPractitionerVisible` | 🟢 ZF1 (ZA-9) | Obligatorio |
| HCR-K-CAP-H6 · H7 · H8 | info | `amendDecision`, `capabilities.ts` | 🟢 | Actor obligatorio; sin cambio de lógica en capacidades |
| HCR-K-VIS-H1 | info | `lib/visibility.ts` | 🟡 | Override de tests de la constante (`__setHcrBookingDataAccessForTests`) |
| HCR-K-VIS-H2 · H3 · H6 | info | tests sin dueño, `listPatientShares` | 🟢 | Fixtures de «compartido» pasados a grants; `listPatientShares` = AUTHOR vivos |
| HCR-K-VIS-H4 · W1-REV-3 | alta si se pusheaba | W1 | 🟢 W2 | Estado intermedio (un grant abría toda la HC en lectores viejos): cerrado con la matriz `[HCR-R*]` en verde y el ratchet en 0 |
| HCR-K-VIS-H5 · H7 | info | — | ⚪ | W1 solo achicó `full`; «turno no cancelado» incluye COMPLETED, PENDING y la reserva pública viva |
| HCR-K-VIS-H8 | baja | `hcAccessError` | 🔴 limpieza | Es gate de datos con nombre viejo: renombrar en una limpieza |
| HCR-K-GRANT-H1 | baja | `planTeamInTx` | 🟡 | Equipo del plan escrito dos veces; la paridad la cubre la matriz |
| HCR-K-GRANT-H2 · H7 · H9 | info | — | 🟢 | `clinical-grants-logic` en K-GRANT; audit `hc.confirm`; `[HCR-G6b]` |
| HCR-K-GRANT-H3 | info | revocar | 🔵 | Arriba |
| HCR-K-GRANT-H4 · H5 · H6 | info | compartir, custodia | 🟡 | No con uno mismo; qué pacientes entran en una custodia; un `hc.grant` por paciente |
| HCR-K-GRANT-H8 · HCR-U-PAT-H2 | media | aviso al destinatario | 🟢 INT-W3 | `shareAuthorClinicalRecord` avisa «Te compartieron un paciente» (`[HCR-G12]`) |
| HCR-K-SCOPE-H1 · H2 · H5 | info | resolver | 🔵 · 🟡 | Arriba |
| HCR-K-SCOPE-H3 · H4 · H6 | info | resolver | 🟡 · 🟢 | Lectores del plan; PLAN sin mirar su autor (sobrevive al handoff); W0-REV-1 en dos capas |
| HCR-K-SCOPE-H7 · W1-REV-4 · INT-W1-H5 | info | ratchet | 🟢 | Baseline 28 → 26 → **0**; una lectura sale del baseline solo con su `[HCR-R*]` |
| HCR-K-SCOPE-H8 · H9 | info | harness, casos sin paciente | ⚪ | `asActor` antes de cada lectura; caso sin paciente = solo su autor |
| W1-REV-1 · W1-REV-2 | media | custodia | 🟢 INT-W1 + ZF1 · 🔵 | Auto-custodia rechazada salvo único (`[HCR-X6]`); el corte al volver lo hizo ZA-2 |
| W1-REV-5 | baja | `[HCR-V12]` | 🟢 | Tripwire de la constante (hoy `true`) |
| INT-W1-H2 · H3 · H4 · H7 | info | tests | 🟢 W2 | `it.fails` de W2 dados vuelta; `[HCR-NODEL3]` → `[HCR-AUT2]` |
| INT-W1-H6 | info | `check:actions` | 🟢 ZG | Corrido sobre el build real |
| HCR-R-FILE-H1 · H3 | media | archivos | 🔵 | Arriba |
| HCR-R-FILE-H2 | baja | carrera compartir ↔ borrar | 🟢 BC4 (archivar no borra; [CZ](#ronda-cz)) | Fila sin objeto (P2003 → copy + `reportError`); lo cierra el borrado lógico de Archivados |
| HCR-R-FILE-H4 · H5 · H6 | info | archivos | 🟡 | Revocado tampoco se borra (D-HCR-7); borrar = autor o custodio |
| HCR-R-DASH-H1 · H3 | media | directorio, Inicio | 🔵 | Arriba |
| HCR-R-DASH-H2 · HCR-U-AG-H2 | baja | copy de Inicio | 🟢 W3 · 🔵 | Inicio dice «Sin diagnóstico»; queda la diferencia con el Resumen (HCR-U-PAT-H5) |
| HCR-R-DASH-H4 | baja | `PatientRow.notes` | 🔴 *contract* | `listPatients` ya devuelve `notes: null`; el campo del tipo se borra con las columnas congeladas |
| HCR-R-DASH-H5 | info | cache de Inicio | ⚪ | La proyección es por request |
| HCR-R-SES-H1 · H2 · H3 · H6 | media | Seguimiento | 🔵 | Arriba |
| HCR-R-SES-H4 · H5 | info | ejercicios con nota, vaciar | 🟡 | Quitar uno con nota exige escribir lo clínico; vaciar no hace autor |
| HCR-R-SES-H7 · H8 | info | — | ⚪ | Sesión con solo EVA; mutación probada |
| HCR-R-HC-H1 | info | `ClinicalNoteGate` | 🟢 · 🔴 limpieza | §5.54 enmendado. Queda el campo `@deprecated isClinicalOwner` de `NoteActor`/`permissionsFor` (`lib/clinical-notes-logic.ts:89,157`), ignorado: sacarlo con sus tests |
| HCR-R-HC-H2 · H3 | media | timeline, escrituras | 🔵 | Arriba (H3 = ZA-6) |
| HCR-R-HC-H4 · W2-REV-5 | baja | drawer del turno, `bookingTaken` | 🟢 INT-W3 | Copy genérica «Este turno ya tiene una ficha.» |
| HCR-R-HC-H5 · H6 · H7 · H8 | info | resumen, presupuesto, harness | 🟢 | «Diagnóstico activo» → resumen del autor; techos; suplente con turno en `hcr-r-hc`; mocks |
| HCR-R-PLAN-H1 · H6 · H7 | media | Planes | 🔵 | Arriba |
| HCR-R-PLAN-H2 · H8 | info | «turno del plan», PLAN_HANDOFF | 🟡 | Qué cuenta como turno del plan; doble clic puede dar 23505 y el usuario reintenta |
| HCR-R-PLAN-H3 · H5 | info | perf, tests | 🟢 | `getPlanDetail` 15 |
| HCR-R-PLAN-H4 · W2-REV-2 · ZA-1 | medio-alta | `updateProgramDetailsFlow` | 🟢 INT-W2 + ZF1 | Las notas del plan las pisaba quien no las ve; después, oráculo de igualdad por RPC: gate del equipo por la presencia de `notes` (`[HCR-R-PLAN7]`, `[HCR-ZA1]`) |
| HCR-R-EXP-H1 | info | export completo | 🟡 | Suma ejercicios compartidos sin `publicCode` (C-HCR8); Martin confirma |
| HCR-R-EXP-H2 · H3 | media | documentos, export | 🔵 | Arriba |
| HCR-R-EXP-H4 · H7 | baja | copy, `fc2i-signature-cross` | 🟢 INT-W2 | `PATIENT_DOCUMENT_COPY.notAuthor`; test con custodia |
| HCR-R-EXP-H5 · H6 · H8 | info | entrega, sentencias, E2E | ⚪ | Mail/WhatsApp con el scope de quien comparte; 0 sentencias nuevas |
| HCR-R-AG-H1 | info | texto del turno | 🔵 | Arriba |
| HCR-R-AG-H2 · H4 · H5 · H7 | info | `bookings-core`, flag, tests, I1/I2 | 🟢 | Espejo SQL del custodio (allowlist con motivo); turno propio visible con la constante prendida |
| HCR-R-AG-H3 · H6 | info | chip de diagnóstico, sentencias | ⚪ | Sigue al autor del caso; +1 por request, no por fila |
| HCR-R-PAT-H1 · H2 · H7 · H10 | info | archivos y tests sin dueño | 🟢 | `patient-clinical-summary-*` en R-PAT; tests caracterizados de nuevo |
| HCR-R-PAT-H3 · H6 | media | compartir, ejercicios | 🟢 default · 🔵 | Arriba (H3 aplicado también en K-GRANT, `[HCR-G11]`, y en ZA-4) |
| HCR-R-PAT-H4 | baja | «Usar como diagnóstico» | 🟢 W3 | Recorta a 80/2000 con «…» |
| HCR-R-PAT-H5 · H8 · H11 | info | Actividad, `updatedAt`, aviso | 🟡 | Actividad enmendada por ZA-3; las notas mueven `Patient.updatedAt`; el aviso lleva el nombre en el cuerpo (como antes) |
| HCR-R-PAT-H9 | media | perfil | 🟢 INT-W2 | `FULL_PROFILE_STATEMENTS` 42 |
| W2-REV-1 | alta | grafo del portal | 🟢 INT-W2 | `plans-read-internal` metía el resolver en el portal: carga cruda a `lib/plans-read-load-internal.ts` |
| W2-REV-3 · W2-REV-4 | media | contrato | 🔵 | Arriba |
| W2-REV-6 | info | gates de UI | 🟡 | `getPatientWhatsAppShareInfo` / `getPatientPortalShareInfo` pagan el scope sin usarlo |
| W2-REV-7 | info | tests | 🟢 INT-W2 | Rojos conocidos aplicados |
| INT-W2-H1 · H2 | media | D-HCR-1, presupuesto | 🔵 | Arriba |
| INT-W2-H3 · INT-W3-H1 | media | `tests/perf/plans.perf` | 🟢 ZF1 | No era BC2 (PP-W3 `c418ff5`, +2 fuera de la tx): `BookingChangeRef.patientNotifiable` corta sin leer; 16/16 con 27/28 |
| INT-W2-H4 | baja | comentario de `clinicalWritable` | 🟢 INT-W3 | — |
| HCR-U-CFG-H1 · H4 · H6 | info | custodia | 🟢 | Tarjeta diferida; el corte al reactivar lo hizo ZA-2 |
| HCR-U-CFG-H2 · H3 · H5 | info | Configuración | 🔵 · 🟡 | Arriba |
| HCR-U-FILE-H1 · H3 · W3-REV-4 | medio | Archivos | 🟢 INT-W3 | Autor, «mío» y «ya compartido» en una `$queryRaw` (`[HCR-R-FILE1c]`); «Subir archivo» y `PlanDTO.clinical` cableados |
| HCR-U-FILE-H2 | baja | pestaña Archivos | 🟢 [CZ](#ronda-cz) | Arriba |
| HCR-U-FILE-H4 | info | subir y compartir | 🟡 | Un grant FILE redundante con el atajo es posible (y el archivo ya no se borra) |
| HCR-E2E-H1 · H5 | info | `hcr-registro` | 🟢 ZG | Corrida; `expectNoLeak` mira pantalla, DOM y el cuerpo de todas las respuestas |
| HCR-E2E-H3 | baja | `tests/e2e/support/hcr.ts` | 🔴 | Tercera copia del hash de los códigos de recuperación: exportar `recoveryHash(userId, code)` de `support/subscription.ts` |
| HCR-E2E-H4 · H6 | info | E2E | 🟡 | 5 logins con reintento a los 61 s; PLAN y FILE cubiertos por render e integración |
| HCR-U-PAT-H1 · H4 · H6 · H7 | info | perfil | 🟢 · 🟡 | Panel diferido; dos confirms; copys de los formularios; bundle |
| HCR-U-PLAN-H1 | medio | `PlanDTO.clinical` | 🟢 INT-W3 | `[HCR-R-PLAN8]` |
| HCR-U-PLAN-H3 · H4 · H5 · H8 | info | Planes, Seguimiento | 🟡 | Legacy sin fila del responsable; quitar con nota oculta revierte el optimista; cerrar sin lo clínico |
| HCR-U-FICHA-H2 · H3 | info | fichas | 🟡 | Custodia deducida de los permisos; +1 lectura por visita |
| HCR-U-FICHA-H5 · H6 · H8 | info | fichas | ⚪ | Chunk `hc-ssr-parts`; editar comparte en el acto |
| HCR-U-FICHA-H9 | baja | `NoteCard` | 🔴 C | Slot `footer` para «Compartida con…» en el drawer del turno y en Seguimiento |
| HCR-U-VIS-H2 · HCR-U-AG-H1 | info | copy, alta de turno | ⚪ | «Compartir mi historia clínica con…» (sin «HC»); alta para otro profesional sin campos de texto |
| HCR-U-VIS-H4 | baja | `use-ficha-grants` | 🔴 C | Unificar con `usePatientClinicalGrants` |
| W3-REV-1 · W3-REV-2 | medio/baja | fichas | 🟢 W3-REV | El modal «Quién ve esta ficha» parpadeaba; la línea quedaba debajo de la sesión |
| W3-REV-3 | medio | tests sin dueño | 🟢 INT-W3 | `agenda-client`, `pf1-config` |
| W3-REV-5 · W3-REV-6 | medio | fichas | 🟢 [CZ](#ronda-cz) | Arriba |
| W3-REV-7 · ZB-14 | baja | `components/clinical-share/` | 🟢 ZF2 | Código muerto borrado (`revoke-all-button.tsx`, dos lazies, `revokeAllFlow`) y una sola copy de D-HCR-2 |
| W3-REV-8 · W3-REV-9 | baja | a11y | 🟢 INT-W3 + ZF2 | Región «Quién lo ve: <archivo>»; `aria-controls` solo abierto |
| ZA-2 | alta | custodia | 🟢 ZF1 + ZF2 + ZG | Suspender → transferirse → reactivar dejaba al Titular leyendo la HC de un colega activo: (a) volver a atender revoca la custodia (5 caminos) y (b) el resolver cuenta una CUSTODY solo si el autor no atiende (`[HCR-ZA2]`, `[HCR-ZA2b]`); aviso en «Reactivar», cambio de rol y «Atiendo pacientes» (`[HCR-ZA2-UI]`) |
| ZA-3 | medio | Actividad | 🟢 ZF1 | Listaba «Ficha cargada · <autor>» de fichas ajenas: filtra por raíz/autor visible (`[HCR-ZA3]`, `[HCR-ZA3b]`) |
| ZA-4 | medio-bajo | compartir | 🟢 ZF1 | Compartir un registro o el plan sin datos `full` abría la ficha a un colega: `clinicalWriteError` (`[HCR-ZA4]`, `[HCR-ZA4b]`) |
| ZA-5 | medio-bajo | re-vincular turno | 🟢 ZF1 | Arrastraba texto ajeno a otra HC: exige escribir ese texto (`[HCR-ZA5]`) |
| ZA-6 · ZA-7 | bajo / decide | — | 🔵 | Arriba |
| ZA-8 | decide | export completo | 🟢 inactividad · 🟢 2FA en [CZ](#ronda-cz) | Corte por inactividad como los otros exports (`[ZA-8]` en `zf1b-idle-surfaces`) |
| ZA-9 | bajo | `booking-field-access.ts` | 🟢 ZF1 | `bookingPractitionerVisible` obligatorio |
| ZB-1 · ZB-2 | alto | panel del hero | 🟢 ZF2 | Tapado a ≥ 768 y roto a 390 (`[HCR-ZB1]`, `[HCR-ZB2]`) |
| ZB-3 | medio-alto | `lib/hc-composer-logic.ts` | 🟢 ZF1 · 🔵 server | El composer elegía el turno de otro profesional por defecto (dejaba a la autora sin poder cargar la suya) |
| ZB-4 · ZB-11 · ZB-12 · ZB-13 · ZB-17 · ZB-18 · ZB-19 · ZB-20 | medio/bajo | copys | 🟢 ZF2 | Vacíos que no mienten, «Descargar historia clínica (PDF)», vista administrativa, «historia clínica» sin «HC», «Compartida con vos», Configuración, Exportar, select de custodia (`tests/unit/hcr-zf2.test.ts`) |
| ZB-5 · ZB-6 · ZB-7 · ZB-8 | medio | Archivos, chip, selector, ficha rápida | 🟢 ZF2 | Modal «Quién ve este archivo»; «Compartida con Ana y Beto»; concordancia; «Más datos · Quién la ve: Solo yo» (pliegue con el valor: 🟡 recomendado) |
| ZB-9 · ZB-10 | medio | Seguimiento | 🟢 ZF1 + ZF2 + ZG | «Confirmar» junto a las anotaciones y «La cargó <nombre>…» (solo el equipo); tarjeta genérica para quien no es del equipo |
| ZB-15 · ZB-16 | bajo | a11y | 🟢 ZF2 | Foco del panel del hero; `aria-label` por ficha |
| ZB-21 | bajo | PlanCard | 🟢 [CZ](#ronda-cz) | Arriba |
| HCR-ZF2-H1 · ZG-3 | alto (anti verde falso) | `tests/e2e/support/hcr.ts` | 🟢 ZG | El timer de 10 s nunca se cancelaba y daba por limpias respuestas sin leer: `serviceWorkers: "block"`, timer cancelado, generaciones y `expectNoLeak` falla si queda una respuesta de la página sin leer. Intermitente visto 1 vez en `[HCR-E2E5]` (falla en rojo, no en verde) |
| HCR-ZF2-H2 · ZG-5 | info | bundle | 🟡 riesgo | `/agenda` a 0,6 kB del techo: lo próximo que entre a su first load lo rompe (mirar `@next/bundle-analyzer` antes) |
| HCR-ZF1-H1 | baja | `lib/platform-users.ts` | 🔴 | «Habilitar usuario» desde Plataforma no pasa por el corte de custodia: el grant sigue vivo y da datos `full` al custodio (nunca HC). Llamar `endCustodyOfReturningAuthorInTx` por consultorio |
| HCR-ZF1-H2 | baja | Actividad | 🟢 [CZ](#ronda-cz) | Arriba |
| HCR-ZF1-H3 | info | Actividad | ⚪ | Secretaria y Titular sin agenda ya no ven eventos de HC ahí (C-HCR10) |
| ZG-1 · ZG-2 | medio | «Quién la ve» a 768 · `[HCR-E2E4]` | 🟢 ZG | 44 px en tablet (`ficha-timeline-parts.module.css`, también Archivos); spec alineada al hint de ZB-9 |
| ZG-4 | baja | git | 🔴 Martin | `Screenshot 2026-11-13 at 5.23.10 PM.png` sin trackear en la raíz: excluirlo o borrarlo antes del `git add -A` |
| ZG-6 | info | copy | ⚪ | «Atiendo pacientes» = sí: «Si tu historia clínica quedó a cargo de otro profesional, vuelve a ser solo tuya.» |

### <a id="ronda-bc3"></a>Ronda BC3 (14-nov): cargos por ausencia, plazos y seña por profesional, regla del portal, Reportes+ y 4B (M33, ADR-048)

> En prod desde el 16-nov (push único M25…M33b).

Decisiones 15-18, 29 y 31-34 de Martin (§34.2):
- multa del consultorio con override por profesional, fija o en %, por ausente y/o por tardía, con Mercado Pago o sin él;
- se pregunta cada vez y contesta quien marca;
- la penalidad es la mayor entre la seña y la multa;
- si el paciente cancela tarde con multa, el cargo se crea solo;
- plazos, seña y multa son del profesional y heredan del consultorio;
- en el portal, una cancelación tarde va a WhatsApp o a «Cancelar igual»;
- la 4B de F2 va dentro de M33.

El diseño está en `wip-20/bc-design-aus.md`: SQL de M33, C-AUS1..10, C-4B y C-REP+ literales, D-AUS-1..22, D-4B-1..9,
E1-E15 y §H. El detalle sesión por sesión está en `wip-20/bc3-hallazgos.md` y `wip-20/bc3-handoffs.md`.

Rama `dev-bloque-c`:
- `31e1275` (W0, M33)
- `a4c109c` (W1)
- `61cd1c6` (W2)
- `1df2f1d` (W3)
- `73b8e7f` (W4: AUS-E2E, AUS-PERF; y Z: ZA, ZB, ZF1, ZF2, ZG, DOC)

**Sin push:** el push va al final del Bloque C. Modelo en [ARCHITECTURE ADR-048](ARCHITECTURE.md), QA en
[QA «BC3»](QA.md) y prod en [RUNBOOK «M33 en prod»](MIGRACIONES-RUNBOOK.md). Los `ZA/ZB/ZF/ZG`, `W*-REV` e `INT-W*-H` de
esta ronda son de BC3, no los de BC1, F1, BC2 ni PP.

**Gate ZG (14-nov) ✅.** Árbol = `1df2f1d` + W4 + ZF1 + ZF2 + ZG. Build y E2E en copia aislada sin `.env*`.
- `tsc` 0 y `guard:isolation` OK.
- `next lint` 0 errores, con 2 warnings previos a BC3. `eslint .` del repo entero da 9 errores viejos fuera de BC3
  (ZG-3).
- `next build` OK y `perf:bundle` exit 0:

  | Ruta o grupo | kB | Techo |
  |---|---|---|
  | `/agenda` | 179,7 | 180 |
  | `/reportes` | 140,9 | 141 |
  | Portal (máx.) | 115,3 | 125 |
  | Turnero (máx.) | 123,9 | 135 |
  | Públicas (máx.) | 114,5 | 120 |
  | `/planes` | 167,4 | – |
  | `/sala` | 162 | – |

- `check:actions` OK (531 ids, 545 en el manifest). Surface guard (b) en verde.
- Unit: 815 archivos, 12.231 en UTC; 12.230 + 1 skip en AR.
- Integración completa, sin rojos ni re-corridas: kinesoft_app 5.882 + 27 skip, owner 5.826 + 83 skip, service 5.882 + 27
  skip.
- `tests/perf` 65/65, sin regresiones (66 escenarios).
- `migrate deploy`: 60, nada pendiente.
- `prod-precheck --post` contra el Docker: 136 PASS · 0 FAIL, con todos los `post.M33.*` en verde. md5 y sha256 = los del
  RUNBOOK.
- E2E completa: 288 ✓ + 9 skip (OTP) y 1 rojo (ZG-1), arreglado y re-corrido 2/2. Los 6 `aus-*` en verde.

<a id="bc3-enmiendas"></a>**Enmiendas y cierres** (los escribe DOC; el código ya los cumple):
- **E1-E15 del diseño, aplicadas:**
  - E1: M32 → **M33** (`20261115120000_bc_cargos_ausencia`).
  - E2: el guard se copia de **M28** (md5 `ddcd83cd…`; M29 no existe).
  - E3: la 4B va **dentro de M33**, con el backfill antes del lock.
  - E4: el trigger **congela** el rastro.
  - E5: Reportes+ sin tx nueva ((a) +0, (b) +0, (d) 3 → 4).
  - E6: son 8 llamadas en 6 archivos, más 2 escrituras directas y 2 de reserva vencida.
  - E7: cerrar el diálogo = «No cobrar».
  - E8: la «seña» es lo pagado online de antemano, sin el plan.
  - E9: los turnos de plan, de invitado y los que no estaban CONFIRMED no generan cargo.
  - E10: se reusan `collected` / `manual` y no se toca `OnlineCharge_cancel_check`.
  - E11: el cargo guarda instantáneas y suma «Anular cobro».
  - E12: un link creado por un invitado usa `PORTAL_GUEST_CREATOR`.
  - E13: «tarde» se mide contra `patientCancelRequestedAt` solo para el mismo horario.
  - E14: «Avisar que no puedo ir» queda solo para los turnos de plan.
  - E15: Configuración +1 y `getPublicClinic` +1; además, el mail de confirmación +1 declarado (W2-REV-1).
- **Enmiendas de ADRs:**
  - **ADR-040 enmendada** (`fee-applied`): lo pagado que consume un cargo vivo no se imputa ni se reintegra.
  - **ADR-044 enmendada** (regla del portal tarde): `whatsapp` / `forfeit` / `contact`; «Avisar» solo en plan; plazos del
    profesional.
  - **ADR-033 con nota:** rama manual de cargos en Caja = Ingresos = Reportes; la OS con `insurerPaidCents`.
- **Enmiendas de contratos anteriores:**
  - **C-REP2 / C-REP7 enmendados** (C-REP+): tardías, cargos y «Pendiente de la OS» con el copago de la OS; (d) pasa a 4
    sentencias.
  - **C-PP-M4 acotado** (E14).
  - **C-AS2:** el cobro a mano de un cargo usa el mismo medio de pago.
  - **TP-D8 sigue:** un profesional REQUIRED sin cuenta cae a «sin cobro», con aviso.
- **Cerrados con BC3:**
  - la 4B de F2 (AUDIT «Ronda F2» la dejaba con número a asignar: es M33);
  - AUS-MIG-H10: el plan §34.7 decía «M29» / «M32» para BC3; DOC lo corrigió a **M28** / **M33**.
- **«Preservar» nuevos:** §5.105-108.

<a id="bc3-h"></a>**Preguntas abiertas del diseño (§H): lo que quedó.**

| ID | Pregunta | Quedó | Estado |
|---|---|---|---|
| H-1 | `Booking_reject_import_undone` + índice de REP-PERF-1 dentro de M33 | **No**: `Booking` queda con 2 triggers y el precheck lo exige. El bloque está listo para una M33b (es la migración de BC1 que quedó diferida al cierre del Bloque C) | 🔵 Martin |
| H-2 | Guard del autor clínico (W0-REV-1 de BC2) | **No**; sigue el test estático `[HCR-AUT2]`. El bloque está listo para M33b | 🔵 Martin |
| H-3 | ¿Lo pagado de antemano incluye FULL? | Sí (D-AUS-10), menos los cobros con reintegro pedido o parcial. El copy dice «la seña» también con FULL (aceptado por ZB) | 🟢 default |
| H-4 | ¿Cargo en turnos de plan? | No. La base lo impide: habilitarlo pide cambiar el guard | 🟢 default · **reemplazado en CF6b**: la multa propia del plan (M38 cambió el guard; [Ronda CF6b](#ronda-cf6b)) |
| H-5 | ¿El plazo del profesional prende el portal con el consultorio en NULL? | Sí (`COALESCE`, D-AUS-13) en el portal, el detalle, reprogramar y el turnero | 🟢 default |
| H-6 | ¿Cerrar el diálogo = «No cobrar»? | Sí (D-AUS-9): Esc, el fondo, un chunk que no baja y la falta de provider | 🟢 default |
| H-7 | ¿Reintegro automático del pago duplicado de un cargo? | No, cuando el cargo ya estaba saldado por otro camino. El 2.º checkout del mismo link sigue D-CF5-8 (AUS-MP-H3, ZA lo confirmó) | 🟢 default |
| H-8 | ¿La multa en % va en pesos o en %? | En pesos si el precio es público (wizard); si no, «X % del precio de la sesión» (detalle, invitado, mail, Configuración) | 🟢 default |
| H-9 | 4B: ¿la diferencia arranca tildada? | Sí (`INSURER_PAID_POLICY.differenceCheckedByDefault`), y se puede destildar | 🟢 default |
| H-10 | ¿Caja e Inicio sacan a los archivados? | No: solo Reportes, también en las ramas de cargos. Con el fragmento único es 1 línea | 🟢 default |

<a id="bc3-defaults"></a>**Defaults D-AUS y D-4B** (rigen; Martin los confirma al cerrar el Bloque C).

| ID | Qué quedó | Cómo se revierte |
|---|---|---|
| D-AUS-1 | Facturación y Admin no perdonan ni generan (`canDecideFee`) | Sumar la capacidad al gate |
| D-AUS-2 | «Generar cargo» hasta 30 días (instantes UTC) desde el cierre | Constante de AUS-K |
| D-AUS-3 | El link del cargo dura 7 días (el de «Pagar» del portal, 24 h: AUS-P-H3) | Constante |
| D-AUS-4 | Sin push al paciente por el cargo (solo mail) | — |
| D-AUS-5 | El plazo para reprogramar también es por profesional | — |
| D-AUS-6 | Sin plazo efectivo no hay cancelación tardía | — |
| D-AUS-7 | Con «No cobrar», lo pagado queda retenido como hoy | — |
| D-AUS-8 | Plan, invitado y no CONFIRMED no generan cargo (la base, para el plan) | Plan: cambiar el guard (migración) |
| D-AUS-9 | Cerrar = «No cobrar» | Confirm de 3 vías (componente compartido, bundle) |
| D-AUS-10 | Lo pagado incluye FULL | Filtrar `kind = DEPOSIT` en `loadFeeFactsInTx` |
| D-AUS-11 | El % redondea a pesos half-up | — |
| D-AUS-12 | Cargo mínimo $1; una diferencia < $1 no lleva link | — |
| D-AUS-13 | El portal se prende con el plazo efectivo (`COALESCE`) | 1 línea en `effectiveBookingPolicy` |
| D-AUS-14 | La seña hereda en bloque | — |
| D-AUS-15 | El profesional edita su override en «Mi agenda»; `tenant.sensitive`, todo en Configuración | `account.manage` (AUS-CFG-H6) |
| D-AUS-16 | Link vencido → «Reenviar link» desde la sección del cargo | — |
| D-AUS-17 | Pago duplicado de un cargo saldado → campana, sin reintegro automático | — |
| D-AUS-18 | La seña reintegrada por fuera no cambia el cargo; campana con la salida manual (ZA-3) | — |
| D-AUS-19 | Se reusan `collected` / `manual` para anular el link del cargo | — |
| D-AUS-20 | «Se registran desde» = `min(cancelledAt)` del consultorio (se corre si se reactiva el primero, REP+K-H5) | Fecha de M33 en `_prisma_migrations` |
| D-AUS-21 | `UNKNOWN` cuenta como cancelación del consultorio en Reportes y no habilita cargo (AUS-K-H5) | — |
| D-AUS-22 | La multa nace apagada: sin fila no hay multa | — |
| D-4B-1..4 | P1 = (a) quien cobra; P2 = (a) catálogo + arancel > 0; P3 = (b) diferencia tildada que se destilda; P4 = arancel vigente + copago que tomó la OS | `INSURER_PAID_POLICY` / `COPAGO_PAYER_POLICY` |
| D-4B-5..6 | Confirmar con monto = `billing.manage`; desconfirmar limpia `insurerPaidCents` (pregunta si había monto) | — |
| D-4B-7..9 | Backfill desde el audit de 3A (sin `insurerPaidAt`); lo confirmado antes de M33 sigue con el arancel resuelto; volver al paciente después del pago de la OS conserva la marca | — |
| AUS-4BK-H5 | Bordes de la diferencia: se ofrece solo con la marca y si 3A la admitiría; < $1 no; tope de copago; R5 `differenceChanged`; invitado `noPatient`; pagar 0 vale | Política pura |

<a id="bc3-decisiones"></a>**Decisiones de Martin** (**resueltas el 15-nov**, [Ronda CZ](#cz-decisiones-15nov): lo marcado ✅ lo hizo CZ, lo demás quedó con su default o va a CF6; texto original: se deciden al
cerrar el Bloque C, antes del push).

| ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|
| ZF1-1 · ZA-1 | ¿Quien creó el cargo puede deshacer su marca reactivando el turno, sin poder perdonar? | Sí (el error de dedo de Recepción) | Dejarla. Si no, se borra la primera condición de `mayWaive` (`lib/bookings-core.ts`) · **15-nov:** se deja (recomendación aceptada) |
| ZB-13 · AUS-U4-H3 · AUS-PORT-H4 · ZG-2 (1) | Inicio del portal con el cargo pendiente (hoy puede decir «al día») y nota «los plazos dependen de tu profesional» | No se muestra (+1 sentencia); Pagos sí lo muestra | **Aprobar el +1** (lectura `SUM(owed)` en `lib/portal-payments-internal.ts` + fila «Tenés un cargo de $X para pagar») · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-$9]`, `[CZ-$U1]`) |
| ZA-5 · ZF1-10 | El copago cobrado a mano antes del turno no descuenta la multa (C-AUS2 = `OnlineCharge`) | Contrato literal | Sumar al `feePrompt` la línea «El copago ya está cobrado» (+0; `feePromptOf` tiene que recibir `paymentStatus`) · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-$1]`, `[CZ-BK1..4]`) |
| ZA-3 · AUS-MP-H6 · D-AUS-18 | La seña reintegrada por el panel de MP deja el cargo «cubierto» y Caja más baja | El cargo no cambia; la campana dice cómo salir (perdonar y generar, ≤ 30 días) | Mantener · **15-nov:** se mantiene y ✅ [CZ](#ronda-cz) suma la línea fija en la sección del cargo (`[CZ-$U4]`) |
| AUS-K-H1 · AUS-POL-H3 | ¿El motivo tiene que estar prendido en la versión del turno **y** en la de hoy? | En las dos (conservador) | Mantener; «solo `active` hoy» es 1 línea en `resolveAbsenceRule` |
| AUS-4BK-H2 · AUS-BK-H7 | Desconfirmar la OS no revierte la diferencia D ni avisa | No revierte; reconfirmar recorta lo que excede (ZA-2) | Mantener; el aviso cuesta +1 en `toggleBilling` (11/12) |
| AUS-CFG-H6 | ¿Quién edita plazos, seña y multa de otros? | `tenant.sensitive` (como `savePaymentPolicy`) | Mantener; `account.manage` es 1 línea por action · **15-nov:** sin cambio; CF6 arma el inventario de configuraciones |
| AUS-PORT-H1 | Multa del portal con E13 (`late: "check"`): si avisó a tiempo por WhatsApp, «Cancelar igual» solo pierde la seña | Así | Mantener |
| AUS-FEE-H4 | «Reenviar link» no exige `chargeViaMp` | No lo exige | Mantener |
| AUS-MP-H3 | 2.º checkout del mismo link del cargo → reintegro automático (D-CF5-8) | Así (ZA lo confirmó) | Mantener; «nunca automático» = `!c.feeId` en `autoRefund` |
| AUS-P-H3 · AUS-P-H4 · AUS-U4-H4 | Link de «Pagar» del portal de 24 h; `chargeViaMp` de la versión que generó el cargo; «Pagar» aunque el consultorio no cobre turnos online | Así | Mantener |
| REP+S-H5 · REP+K-H4 · REP+K-H6 | Tardías por el día del turno; reprogramado tarde fuera de Reportes; (d) con el corte de 12 meses | Así | Mantener |
| AUS-U3-H6 | Un profesional no puede apagar un plazo que hereda | Sin «Apagado» | Si se pide, un valor centinela en una migración nueva · **15-nov:** hereda del consultorio, como hoy |
| AUS-ZF2-H2 · ZB-10 | El drawer oculta «Generar link de pago» del turno en todo Ausente con la sección del cargo | Oculto | Aceptar |
| AUS-MAIL-H3 | Un solo concepto para ausencia y tardía («Cargo por ausencia del turno…») | Literal C-AUS8 | Mantener |
| AUS-T-H1 · W2-REV-3 | Nombre del paciente en las campanas de los otros pagos y en la de «Cancelar igual» | Las del cargo van sin nombre; las demás, como antes | Mantener |
| AUS-U3-H4 · REP+U-H4 | Historial de versiones de la multa en la UI; cargos por profesional en la tabla de (b) | No (Excel sí trae los cargos) | Después del Bloque C, si TMP lo pide · **15-nov:** se agrega en CF6 · ✅ CF6a |
| H-1 · H-2 | M33b con `Booking_reject_import_undone` + índice y/o el guard del autor clínico | Fuera de M33 | H-1 sí (es la migración de BC1 diferida); H-2 según la decisión de BC2 (W0-REV-1) · **15-nov:** ✅ las dos, en M33b ([CZ](#ronda-cz)) |

<a id="bc3-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 abierto · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| AUS-MIG-H1 | media | `tests/helpers/tenant-factory.ts` | 🟢 W0 | `deleteTenantDeep` borra cargos, reglas y políticas (`[AUS-MIG14]`) |
| AUS-MIG-H2 · H3 | media/info | precheck | 🟢 W0 | `--f2-deferred=<n>` para `post.M33.f2Backfill` (fila por fila contra el audit); `pre.M33.f2Deferred` = el SQL real del backfill (`[AUS-MIG10]`, `[AUS-MIG13]`) |
| AUS-MIG-H4 · H5 · H6 | info | guards de M33 | ⚪ | TRUNCATE pelado frenado por la FK (0A000) antes que el trigger; `absence_fee_rule_guard` da 23514 en UPDATE; los guards corren antes que CHECK/FK (mapeos de AUS-K/AUS-MP) |
| AUS-MIG-H7 | info | `tpm-m18`, `inf-prod-precheck`, `as-m12`, `plans-m1-backfill` | 🟢 W0 | Tests viejos ajustados por el esquema (CHECK de `feeId`, md5, 28 CHECK de M18, segundo trigger) |
| AUS-MIG-H8 | info | schema | 🟡 | Drift aceptado: las 2 FKs compuestas (documentado en el SQL, el schema y el RUNBOOK) |
| AUS-MIG-H9 | media | `updateBooking` / `deleteBooking` | 🟢 W2 | 23503 con cargo: regex `BookingFee_` y `has-fee` en la misma sentencia |
| AUS-MIG-H10 | baja | plan §34.7 | 🟢 DOC | «M29» / «M32» → **M28** / **M33** |
| W0-REV-1 | media | `booking_fee_guard` | 🟢 M33 re-aplicada | Perdonar un PENDING podía inventar un rastro de cobro: rechazado (`[AUS-MIG7]`). Nuevo md5 `4ef2180f…` y sha256 `34f36465…` |
| W0-REV-2 | baja | backfill 4B | 🟢 M33 | `SET LOCAL row_security = off` (falla fuerte sin BYPASSRLS) |
| W0-REV-3 | info | `Booking_close_stamp` | ⚪ | Solo UPDATE: un INSERT de un turno ya cerrado acepta un rastro a mano (ningún camino lo hace) |
| W0-REV-4 | info | `post.M33.f2Backfill` | ⚪ | Ventana ínfima entre el corte y la foto de B0: si da FAIL, mirar ese id a mano |
| AUS-MAIL-H1 · AUS-CFG-H1 · REP+K-H1 · AUS-4BK-H7 · AUS-K-H7 · AUS-POL-H1 · AUS-TRN-H2 · AUS-FEE-H1 · REP+U-H1 · REP+S-H2 · AUS-4BU-H4 · AUS-U3-H2 · INT-W1-H3 | info | tests nuevos fuera de §E | 🟢 | Cada test nuevo es de la sesión que lo creó; prefijos en `CLAUDE.md` (DOC) |
| AUS-MAIL-H2 | media | `lib/email/types.ts` | 🟢 INT-W1 | `booking_fee_patient` en `EmailKind` |
| AUS-MAIL-H3 | info | concepto | 🔵 | Arriba |
| AUS-MAIL-H4 · AUS-FEE-H5 | info | mail cubierto | 🟢 | El mail sale también cuando el cargo nace PAID(DEPOSIT) (`[AUS-FEE3]`) |
| AUS-MAIL-H5 | info | copy | ⚪ | «ni por mensaje»; el día de la semana sale real |
| AUS-CFG-H2 · AUS-POL-H2 | info | dónde viven zod y literales | 🟡 · 🟢 INT-W1 | Zod de la multa en `practitioner-booking-policy-types.ts`; una sola fuente de literales |
| AUS-CFG-H3 · AUS-K-H8 · W1-REV-4 · AUS-FEE-H2 · W2-REV-2 · AUS-U1-H4 · AUS-U2-H7 · AUS-U4-H1 · REP+U-H6 | media (gate) | `server-surface-guard` | 🟢 W3 + W3-REV-1 | Actions sin llamador en el ALLOWLIST temporal hasta W3; al cierre no queda ninguna de BC3 |
| AUS-CFG-H4 · AUS-TRN-H4 | info | REQUIRED sin cuenta | 🟢 W3 | Cae a «sin cobro» (TP-D8, `[AUS-POL10]`); aviso en Configuración y «Mi agenda» |
| AUS-CFG-H5 · AUS-U3-H7 | info | override de quien se fue | 🟡 | Sigue rigiendo solo sobre sus turnos y no se lista |
| AUS-CFG-H6 | info | permiso | 🔵 | Arriba |
| AUS-CFG-H7 · AUS-U3-H3 | info | multa apagada | 🟡 | El CHECK exige monto también apagada (queda $1 si nunca se escribió); apagar vale para los ya dados |
| REP+K-H2 · REP+S-H6 | baja | `report-types.ts` | 🟢 INT-W3 | Campos de Reportes+ obligatorios |
| REP+K-H3 | baja | (a) a mano | 🟢 W3 | Usa el fragmento único de AUS-$ |
| REP+K-H4 · H6 · REP+S-H5 | info | Reportes | 🔵 | Arriba |
| REP+K-H5 · H7 · H8 · H9 | info | Reportes | 🟡 · ⚪ | La leyenda se puede correr hacia adelante; 4B con arancel 0 sin monto; cobrados y perdonados con el estado de hoy; (a) por MP cuenta `OnlineCharge` (incluye un duplicado) |
| AUS-4BK-H1 | media | `toggleBilling` | 🟢 W2 | Desconfirmar limpia los 2 nulos (`[AUS-4B5]`) |
| AUS-4BK-H2 · AUS-BK-H7 | media | desconfirmar | 🔵 | Arriba (ZA-2 recorta al reconfirmar) |
| AUS-4BK-H3 · H4 · H6 | info | 4B | ⚪ | Corregir = desconfirmar + confirmar; actions en `booking-insurer-defer.ts`; la sugerencia de 3A lee la marca |
| AUS-4BK-H5 | info | política de la diferencia | 🟡 | Arriba (defaults) |
| AUS-K-H1 · AUS-POL-H3 | info | versión que rige | 🔵 | Arriba |
| AUS-K-H2 · AUS-FEE-H3 | info | «Generar» sin estado previo | 🟢 W2 | CONFIRMED salvo la huella de una reserva del turnero nunca pagada → `noFee` |
| AUS-K-H3 | info | `quoteCents` | 🟡 | Compara solo la multa; si lo pagado cambia, el cargo nace bien |
| AUS-K-H4 | info | copy con FULL | 🟡 ZB | «Seña» también con FULL |
| AUS-K-H5 | info | UNKNOWN | ⚪ | No habilita cargo |
| AUS-K-H6 | media | lo pagado | 🟢 W2 | Sin cobros con reintegro pedido o parcial |
| AUS-POL-H4 · H5 | info | resolver | ⚪ | La versión «vigente» de Configuración es la abierta; con RLS, otro consultorio da null |
| AUS-POL-H6 | info | `windowDuration` | 🟢 ZF1 | En `lib/window-duration.ts` (AUS-PERF-2) |
| AUS-T-H1 · W2-REV-3 | info | campanas | 🔵 | Arriba |
| AUS-T-H2 · H5 | info | suites | ⚪ | `[AUS-4B1..4,8]` nacieron `it`; Reportes se dio vuelta en W3 |
| AUS-T-H3 · AUS-T-H4 | info | copy y `expected` | 🟢 INT-W1 / W2 | `copagoHasFee`; rama `mode: "forfeit"` |
| W1-REV-1 | media | toggle de la OS | 🟢 W2 | Rechaza confirmar un turno con la marca 4B («Confirmalo con el monto…», `[AUS-4B9]`) |
| W1-REV-2 · W1-REV-3 | baja | 4B | 🟡 | El replay corre antes del gate (no escribe); la sugerencia usa el arancel de hoy |
| INT-W1-H1 | media | `[AUS-CXL1-6]` | 🟢 W2 | `tests/integration/aus-cxl.test.ts` |
| INT-W1-H2 | baja | IDs | 🟢 | `[AUS-FEE*]` / `[AUS-P*]` |
| INT-W1-H4 | baja | tests sin rojo previo | 🔴 | Faltan las mutaciones de control sobre AUS-MAIL (PHI) y AUS-4BK (diferencia y CAS) que pedía antes de Z |
| AUS-$-H1 | media | Ingresos | 🟢 W2 | `::int` desbordaba sobre $21,4 M por período → `::bigint` |
| AUS-$-H2 · H3 | info | tests | ⚪ | La huella `[AUS-$7]` distingue mayúsculas; `[REP+5]` se dio vuelta en W2 |
| AUS-$-H4 · H5 | info | filas | 🟡 | La fila del cargo es la instantánea; Ingresos `own` = solo lo propio |
| AUS-TRN-H1 | info | fixture | 🟢 W2 | `[AUS-POL10]` no podía cobrar (Particular $0) |
| AUS-TRN-H3 · ZF1-7 | info | `byPractitioner` | 🟡 | Queda opcional (12 archivos de fixtures sin ganancia) |
| AUS-TRN-H5 · H6 | info | aviso | 🟡 | La seña sale solo si se cobra de verdad; % en pesos solo donde ya está la cotización |
| AUS-TRN-H7 | info | `/ok` | 🟢 W3 | `policyNotice` opt-in, solo en `/ok` |
| AUS-TRN-H8 · AUS-P-H9 · AUS-FEE-H11 · AUS-CXL-H4 · AUS-PORT-H10 · AUS-BK-H6 · INT-W3-H1 | info | infra | ⚪ | Rojos de base saturada en las corridas paralelas; ZG corrió todo en serie sin rojos |
| AUS-MP-H1 | baja | Cobros | 🟡 | «Imputar» y «Reintegrar» habilitados sobre una seña retenida; la action responde con el copy |
| AUS-MP-H2 · AUS-P-H1 · AUS-FEE-H9 | info | helpers | 🟢 W2 | `createFeeLinkInTx`, `markFeePaidOnlineInTx` y `waiveFeeRefundedInTx` borrados; `createFeeInTx` tira (no devuelve error) |
| AUS-MP-H3 | info | 2.º checkout | 🔵 | Arriba |
| AUS-MP-H4 · H5 | info | webhook | ⚪ | Un link anulado viejo salda el cargo PENDING; `fee-applied` bloquea a nivel turno |
| AUS-MP-H6 · ZA-3 | baja | D-AUS-18 | 🟢 copy ZF1 · 🟢 [CZ](#ronda-cz) | El aviso dice la salida manual (`[AUS-ZA3]`) |
| AUS-P-H2 | baja | `templates-bookings.ts` | 🟢 INT-W2 | `policyLines` y `penaltyLines` |
| AUS-P-H3 · H4 | info | portal | 🔵 | Arriba |
| AUS-P-H5 | baja | Pagos del portal | 🟢 W3 | «Te falta pagar» suma los cargos (`dueWithFees`); el inicio → ZB-13 |
| AUS-P-H6 · H7 · H8 | info | perfil y portal | ⚪ | Facturación con cargos en la misma sentencia; el portal no lista perdonados; `portal:fee:` reconocido |
| AUS-FEE-H4 | info | reenviar | 🔵 | Arriba |
| AUS-FEE-H6 · H7 | baja | copy | 🟢 ZF1 | `feeInFlight`; `COPY_EXTRA` → `BOOKING_FEE_COPY` |
| AUS-FEE-H8 · H10 | info | link, realtime | ⚪ | El vencimiento usa el reloj real; las acciones emiten realtime sin push |
| AUS-FEE-H12 | info | `tsc` | 🟢 INT-W2 | Completo con la máquina libre |
| AUS-CXL-H1 · AUS-BK-H1 · AUS-PORT-H6 | baja | tests viejos sin dueño | 🟢 | `cancelSource` en 4 archivos; `[F2-7/8]` con el monto; PP al contrato nuevo (mismo ID) |
| AUS-CXL-H2 | info | `closeSourceFor` | 🟢 ZF1 | Genérico; el throw queda como cinturón |
| AUS-CXL-H3 | info | `cancelledByUserId` de lote | ⚪ | No se muestra como «lo canceló X» |
| AUS-PORT-H1 | info | E13 | 🔵 | Arriba |
| AUS-PORT-H2 | info | bloqueos | 🟢 ZA | Con pérdida, los de C-PP-M2 salvo `mp-off`/`account-inactive` → `contact` |
| AUS-PORT-H3 · ZF1-6 | info | «¿hay cobro?» en SQL | 🟡 | No hay fragmento que compartir; la paridad la fijan `aus-port` y `pp-portal-identity` |
| AUS-PORT-H4 | info | home del portal | 🟢 [CZ](#ronda-cz) | Con ZB-13 |
| AUS-PORT-H5 | baja | DTO | 🟢 INT-W3 | `policyNotice` obligatorio |
| AUS-PORT-H7 · ZF1-8 | baja | `notify` | 🔴 limpieza | Acotar a `plan-booking` junto con los fixtures de PP y las ramas `rescheduled-late` |
| AUS-PORT-H8 · H9 | info | sentencias, error | ⚪ | +1/+2 solo si es tarde; un error al crear el cargo revierte la cancelación |
| AUS-BK-H2 · ZA-6 | baja | NO_SHOW ↔ CANCELLED con cargo | 🟡 | Aceptado: la plata queda bien. Efecto: cuenta como tardía del consultorio en Reportes (b) |
| AUS-BK-H3 · H4 | info | `[AUS-R1]` / `[AUS-R2]` | 🟢 W2-REV | `feePrompt ?? stale`; dado vuelta |
| AUS-BK-H5 · W2-REV-1 | media | `submitPublicBooking` | 🟢 INT-W2 | +1 declarado (C-AUS10 en el mail), `PATIENT_MAIL_STATEMENTS` 6 |
| AUS-BK-H8 | info | costo | ⚪ | +1 +2 en la pregunta; el resto +0 |
| W2-REV-4 · AUS-PERF-4 · ZF1-9 | baja | latencia de «Ausente» + «Cobrar» | 🟡 | El staff espera la preferencia y el mail; sin medir (MP falso). `after()` si se nota en prod; el `import()` sobrante, borrado |
| W2-REV-5 | info | pendientes del integrador | 🟢 INT-W2 / W3 | — |
| INT-W2-H1 | baja | dueños cruzados | 🟢 INT-W3 | `portal-payments-page-internal`, `/ok`, `guest-booking` |
| INT-W2-H2 | info | `[WA-S8]` | ⚪ | Contador con eventos asíncronos; ZG no lo vio |
| REP+U-H2 · W3-REV-2 | media | (b) del Profesional | 🟢 W3-REV | `fees` = los suyos en `clinic` |
| REP+U-H3 · H5 | info | Reportes | 🟡 | Comparación de tardías solo con los dos tramos `full`; secciones de cargos ocultas sin movimiento |
| AUS-4BU-H1 | media | `withInsurerPaid` | 🟢 ZF1 | Ya no pisa `copagoCents` con null |
| AUS-4BU-H2 | baja | drawer | 🟡 | Confirmar la OS solo en «Lo cubre la obra social»; con copago > 0, desde Facturación |
| AUS-4BU-H3 · H5 | info | cobro | ⚪ | La diferencia se cobra con el «Cobrar» de siempre; el modal sin CSS propio |
| AUS-UP-H1 · W3-REV-11 | media | detalle del portal | 🟢 INT-W3 | Un solo WhatsApp y `PolicyNotice` (`[AUS-UP2b/2c]`) |
| AUS-UP-H2 · H5 · H6 | info | — | ⚪ | Ruta real de `guest-booking`; dónde sale el aviso; «Copiar mensaje» sin toast |
| AUS-UP-H3 | baja | línea 0 del aviso | 🟡 ZB | Omitida en el detalle |
| AUS-UP-H4 | baja | copy | 🟢 ZB-4 | — |
| AUS-UP-H7 · INT-W3-H4 | info | bundle | 🟢 W4 | Medido |
| REP+S-H1 · W3-REV-13 | media | Excel | 🟢 INT-W3 | `route.ts` usa los helpers de `xlsx-internal.ts` |
| REP+S-H3 · W3-REV-3 | media | `rep-receivables` | 🟢 W3-REV | `copagoInsurerCents: 0` |
| REP+S-H4 | info | (d) | 🟢 ZA | Pendiente = sesiones × arancel + `copagoInsurerCents` |
| REP+S-H7 · W3-REV-16 · ZA-7 | info | (b) del Profesional | 🟡 | Plata y cargos: solo lo suyo; conteos (tardías incluidas), los del consultorio, como en BC1 |
| AUS-U1-H1 · AUS-U4-H2 · W3-REV-9 | alta (gate) | drawer | 🟢 INT-W3 | `FeeSection` diferida montada (sin ella no existían «Generar» ni «Reenviar») |
| AUS-U1-H2 | baja | doble diálogo al cancelar con seña | 🟡 ZB | — |
| AUS-U1-H3 | baja | chunk que no baja | 🟡 | «No cobrar» (D-AUS-9) |
| AUS-U2-H1 · W3-REV-14 · INT-W3-H2 | media | `useConfirm` en try/catch | 🟢 ZF2 | `useOptionalConfirm` + las 52 factories de `vi.mock` |
| AUS-U2-H2 · H3 · W3-REV-12 | media | chip en cards y «Flujo» | 🟢 INT-W3 | — |
| AUS-U2-H4 · H5 | baja | chip y modal | 🟡 | Se pide de nuevo con cada lista (coalescido); cobra de a uno |
| AUS-U2-H6 · AUS-U4 (proceso) · W3-REV-17 · INT-W3-H3 | info | tests primero | ⚪ | U2, U4, 4BU e INT-W3 escribieron los tests después del código |
| AUS-U4-H3 | info | Pagos del portal | 🟢 · 🟢 [CZ](#ronda-cz) | Pagos ✅; el inicio → ZB-13 |
| AUS-U4-H4 | info | «Pagar» sin `onlineOpen` | 🔵 | Arriba |
| AUS-U4-H5 | baja | tres UIs de cobro del cargo | 🟡 | Las tres llaman a la misma action con el mismo CAS |
| AUS-U4-H6 · H7 | info | Facturación | ⚪ | Actions por `import()`; «Desconfirmar» pregunta si había monto |
| AUS-U4-H8 | baja | `patient-profile.tsx` | 🔴 limpieza | Tipar el estado como `PatientBookingWithFee[]` (solo tipos) |
| AUS-U3-H1 · W3-REV-10 | media | Configuración | 🟢 INT-W3 | `bookingPolicy` llega a General |
| AUS-U3-H4 · H6 | info | UI | 🟢 CF6a (H4) · 🔵 (H6) | Arriba; H4 hecho en CF6a ([Ronda CF6a](#cf6a-cierres)) |
| AUS-U3-H5 | info | aviso TP-D8 | 🟡 | El Profesional sin «Configuración» no sabe si la cuenta del consultorio está ACTIVE; el Titular sí |
| W3-REV-1 · 3..8 | baja/media | tests, CSS, snapshot | 🟢 W3-REV | ALLOWLIST, `busy` en «Registrar cobro», `--surface-2`, `vi.mock` de red, snapshot `[SV09]`, timeout de `[WA-U1]` |
| W3-REV-15 | baja | doble toast | 🟢 ZB | No se reproduce |
| INT-W3-H5 | info | Excel 4B | 🟢 ZB | Sin columna nueva |
| AUS-PERF-1 | media | `/planes` +4,2 kB | 🟢 ZF2 | `plan-booking-groups.ts` sin `booking-insurer-paid-logic` (167,4) |
| AUS-PERF-2 | baja | reprogramar +1,3 kB | 🟢 ZF1 + ZF2 | `lib/window-duration.ts` (114 / 110,5) |
| AUS-PERF-3 | info | `/sala` +2,4 · `/dashboard` +0,9 | 🟡 | Es la funcionalidad; baseline regrabada en 5 rutas |
| AUS-E2E-H1 | info | drawer | 🟡 | Se cierra al «Cobrar» (patrón de siempre); «Ver el cargo» en el toast, sin hacer y sin urgencia |
| AUS-E2E-H2 | info | realtime | 🔴 QA | La sección pasa a «Cobrado» sin recargar: solo se ve con Supabase real (QA «BC3») |
| AUS-E2E-H3 · ZB-5 | media | «Por cobrar · 0» con un cargo | 🟢 ZF2 | Recepción y /sala cuentan los cargos, una vez por paciente; el chip de filtro de la lista de /sala, no (ZG-2) |
| AUS-E2E-H4 | info | precondiciones | ⚪ | Marca 4B y horario armados en la base; la seña por Pagos del portal |
| ZA-1 | media | reactivar | 🟢 ZF1 · 🔵 | Perdonaba sin el permiso de perdonar: exige `canDecideFee` o ser el creador (`[AUS-ZA1]`, `[AUS-ZA1b]`), `reactivateForbidden` |
| ZA-2 | media | 4B | 🟢 ZF1 + ZF2 | Desconfirmar + reconfirmar por el total cobraba la diferencia dos veces: recorte `insurerPendingDifferenceTrim` (`[AUS-ZA2]`, `[AUS-ZA2b]`) y la línea en el modal |
| ZA-4 · ZB-7 | baja | `/pagar/<token>` | 🟢 ZF1 | Sin «A nombre de <profesional>» en el link de un cargo (`[AUS-ZA5]`) |
| ZA-5 | info | copago a mano previo | 🟢 [CZ](#ronda-cz) | Arriba |
| ZA-8 | info | abiertas de W2/W3 | 🟢 ZA | Confirmadas con su default |
| ZB-1 | alta | Configuración › «Portal del paciente» | 🟢 ZF1 | Describía la regla vieja de la tardía |
| ZB-2 | alta | aviso de la política | 🟢 ZF1 | «Ese cargo incluye la seña: no se suman» |
| ZB-3 | media-alta | turnero | 🟢 ZF1 | No promete la seña en un servicio sin pago online (más angosto que lo propuesto, ZF1-3) |
| ZB-4 · ZB-22 | media | después de «Cancelar igual» | 🟢 ZF1 + ZF2 · 🟢 duradero en [CZ](#ronda-cz) | Lo dice y lleva a Pagos; al recargar se pierde (AUS-ZF2-H1, ZG-2 (2): cargo vivo en `PortalBookingDetailDTO`) |
| ZB-6 | media | Facturación | 🟢 ZF2 | Sin «Imputar o reintegrar» sobre una seña retenida; sin «Por cobrar» del copago en un cancelado o ausente |
| ZB-8 | media | «Cobrar» con dos sentidos | 🟢 ZF1 + ZF2 | Línea «Queda como deuda…»; botón «Registrar cobro» |
| ZB-9 · ZB-19 | media/baja | sección del cargo | 🟢 ZF2 | «Sin cargo. Podés generar uno…»; «Perdonar» sin jerga |
| ZB-10 | media | link del turno | 🟢 ZF2 · 🔵 | Oculto en un Ausente con la sección (AUS-ZF2-H2) |
| ZB-11 | media | total de la pérdida | 🟢 ZF1 | «En total, $X» |
| ZB-12 · ZB-14 | media/baja | Pagos del portal, Cobros | 🟢 ZF1 + ZF2 | Subtítulo con solo cargos; «Cargo del turno» en Cobros; el título de la fila es el turno |
| ZB-13 | media | Inicio del portal | 🟢 [CZ](#ronda-cz) | Arriba |
| ZB-15 · 16 · 17 · 18 · 20 · 21 · 23 | baja | Reportes, Configuración, sección, Recepción, /sala, 4B | 🟢 ZF2 | Hints, radios a 390, aviso de MP único, densidad y color, «· Debe $X» plegado, chip de 44 px, «Esperado $X» |
| ZB-24 | info | pendientes | 🟡 · 🟢 WhatsApp en [CZ](#ronda-cz) | Aceptados: AUS-K-H4, AUS-U1-H2, AUS-UP-H3, AUS-U3-H3, INT-W3-H5. Abierto: **WhatsApp crudo** («+5491122223333») → ZG-2 (3). Fuera de BC3: el encabezado de /sala a 1440 superpone «Recepción» y la fecha |
| ZF1-2 · 3 · 4 · 11 | info | fixes | 🟢 · ⚪ | ZA-2 solo achica; ZB-3 más angosto; ZB-8 sin prometer mail; tests de copy tocados |
| ZF1-5 | info | ZB-13 | 🟢 [CZ](#ronda-cz) | +1 sentencia |
| AUS-ZF2-H3 · H5 | info | — | ⚪ | Radios con `center`; `MoneyInput` ya formatea al salir |
| ZG-1 | media (test viejo) | `tests/e2e/cf2-mi-agenda.spec.ts:81` | 🟢 ZG | Fijaba el orden de «Mi agenda» sin la sección `cancelaciones` |
| ZG-2 | info | 4 de lib | 🟢 [CZ](#ronda-cz) (las 4) | (1) Inicio del portal → Martin; (2) ZB-4 duradero; (3) WhatsApp crudo (no hay formateador de E.164 de AR); (4) contador del chip «Por cobrar» de la lista de /sala (`lib/reception-desk-state.ts`). Ninguno es de plata ni de seguridad: a un fixer de lib antes del push o a BC4 |
| ZG-3 | info | `eslint .` | 🔴 limpieza | 9 errores viejos fuera de BC3; el gate es `npm run lint` (0) |
| (git) | baja | raíz del repo | 🟢 | La captura sin trackear ya no está (verificado al cierre de BC4) |

### <a id="ronda-bc4"></a>Ronda BC4 (14-nov): Archivados, «en la app nada se borra en duro» (M34 + M35, ADR-050)

> En prod desde el 16-nov (push único M25…M33b).

Decisión de Martin (§34.8): **en la app nada se elimina en forma definitiva**. «Eliminar» pasa a «Archivar» en turnos,
archivos, servicios, obras sociales, diagnósticos propios, plantillas, ejercicios propios, excepciones, bloqueos y
equipo; pestaña «Archivados» en Configuración con «Restaurar» por rol; la cuenta del paciente se da de baja en el acto y
la recupera Plataforma. El diseño está en `wip-20/bc-design-arc.md`: §0 relevamiento, §A decisiones, §B SQL de M34/M35,
C-ARC1..12 literales, D-ARC-1..25, §G riesgos y §H. El detalle sesión por sesión está en `wip-20/bc4-hallazgos.md` y
`wip-20/bc4-handoffs.md`.

Rama `dev-bloque-c`:
- `b1ca7f9` (W0, M34 + M35 y precheck)
- `3e7429e` (W1, núcleo, guard C-ARC6, lectores de turnos y suites `it.fails`)
- `b0daf16` (W2, server por área)
- `211dc02` (W3, UI)
- W4 (ARC-E2E, ARC-PERF) y Z (ZA, ZB, ZF1, ZF2, ZG, DOC), **sin commit** al cierre

**Sin push:** con BC4 el **Bloque C queda completo** y el push va ahora, con las decisiones de todas sus rondas. Modelo
en [ARCHITECTURE ADR-050](ARCHITECTURE.md), QA en [QA «BC4»](QA.md) y prod en [RUNBOOK «M34+M35 en prod»](MIGRACIONES-RUNBOOK.md).
Los `ZA/ZB/ZF/ZG`, `W*-REV` e `INT-W*-H` de esta ronda son de BC4, no los de BC1, F1, BC2, BC3 ni PP.

**Gate ZG (14-nov) ✅.** Árbol = `211dc02` + W4 + ZF1 + ZF2 + ZG, todo en serie. Build y E2E en copia aislada sin `.env*`
ni `.docs` (`node_modules` con `cp -cR`), con los locks.
- `tsc` 0, `guard:isolation` OK, `lint` 0 errores (3 warnings viejos), `check:actions` OK (540 ids, todos en el
  manifest). Ninguna entrada del ALLOWLIST de `server-surface-guard` tiene llamador.
- `perf:bundle` exit 0:

  | Ruta o grupo | kB | Techo |
  |---|---|---|
  | `/agenda` | 179,8 | 180 |
  | `/reportes` | 141,0 | 141 |
  | Portal (máx., `/portal/ajustes`) | 115,6 | 125 |
  | Turnero (máx.) | 124 | 135 |
  | Públicas (máx., `/forgot`) | 114,6 | 120 |
  | `/onboarding` | 151 | 160 |
  | `/configuracion` | 146,2 | – |
  | `/plataforma/salud` | 134,1 (−4,6 %) | – |

- Unit: 827 archivos, 12.402 en UTC; 12.401 + 1 skip en AR.
- Integración completa (466 archivos): kinesoft_app 6.018 + 27 skip, owner 5.962 + 83 skip, service 6.018 + 27 skip.
- `tests/perf` 70/70 (con `PERF_OUT_DIR` en el scratchpad: los `.json` versionados intactos), `compare.ts` sin
  regresiones (73 escenarios, 43 nuevos).
- `migrate deploy`: 62, nada pendiente. `prod-precheck --post` contra el Docker: 144 PASS · 0 FAIL · 1 SKIP (Data API: no
  es Supabase), con todos los `post.M34.*` y `post.M35.*` en verde. sha256 = checksum = `PENDING_MIGRATIONS` (M34
  `bdb0a534…312fe`, M35 `dc31f084…701f7`).
- E2E completa (3.ª corrida, después de ZG-2..4): 297 ✓ + 9 skip (OTP y condicionales de entorno), 0 rojos, con
  `arc-archivados` (`[ARC-E2E1..7]` + `[ARC-E2E6b]`), `pp-ui-perfil`, 32 `@390` y 14 `@tablet`.

<a id="bc4-enmiendas"></a>**Enmiendas y cierres** (los escribe DOC; el código ya los cumple):
- **C-IMP1 (copy del DNI):** «Ya existe un paciente con ese DNI en este consultorio.», sin «puede estar en Archivados».
- **D-IMP-5 cerrado:** el DNI crudo total pasó a parcial de vivos en M35 (`Patient_tenantId_documentId_live_key`).
- **D-REP-3 y C-REP4 punto 3:** el turno archivado no cuenta en Reportes (antes «el turno borrado desaparece»); entra por
  `notLapsedPublicHoldSql` (D-ARC-23).
- **D-HCR-7 resuelto:** un archivo compartido se archiva; los grants quedan vivos e invisibles hasta restaurarlo.
- **HCR-ZF1-H1 cerrado:** habilitar un usuario desde Plataforma corta la custodia de su HC (`[ARC-TEAM10]`).
- **G3 / D-PP-20:** «Eliminar mi cuenta» deja de ser un pedido a soporte: baja inmediata, cuenta archivada, la restaura
  Plataforma. Cierra la fila `ppc archivados` de PP. La fila 146 de PP (texto contra la Ley 25.326) queda con §H-3.
- **C-BO4 acotado (decide Martin):** soporte ya no archiva servicios, obras sociales ni excepciones (W3-REV-7).
- **UserProfile_archived_check con COALESCE** (ARC-MIG-H1): desvío de §B a favor del contrato; sin él, una cuenta
  archivada sin motivo pasaba.
- **«Preservar» nuevos:** §5.109-111.

<a id="bc4-a"></a>**§A del diseño: cómo quedó cada borde de §34.8.**

| # | Borde | Quedó | Estado |
|---|---|---|---|
| 1 | Reemplazos por edición | Internos, en la allowlist con motivo, sin audit con valores. El ejercicio de sesión **con registro** no se quita ni se sustituye (con la precondición en el WHERE, ZA-1); sin registro sigue siendo edición | 🟢 default |
| 2 | «Dejar de compartir» | `PatientShare` fuera; los `PatientExerciseShare` revocados en «Compartidos antes» con «Volver a compartir» (fila nueva) | 🟢 default |
| 3 | Logos, firma y foto | Como hoy (el reemplazo borra el objeto viejo) | 🟢 default |
| 4 | DNI crudo único | Parcial de vivos en M35 | 🟢 default |
| 5 | Turnos | Archivar = CANCELLED + `cancelSource='ARCHIVE'` en el mismo UPDATE, mismas guardas; restaurar deja CANCELLED | 🟢 default |
| 6 | Archivos | Sin tocar el bucket; el compartido se archiva | 🟢 default |
| 7 | Servicios en uso | Se archivan con aviso de turnos futuros; los existentes lo siguen mostrando | 🟢 default |
| 8 | Obras sociales | `archivedAt` + inactiva; «Particular» no se archiva; las inactivas de hoy siguen «Inactivas» | 🟢 default |
| 9 | Equipo | Archivar = quitar (deshabilitada `MANUAL`); único total; restaurar sin «Co-titular» ni delegaciones, con cupo | 🟢 default |
| 10 | Excepciones | Restaurar solo futuras y sin otra viva, por la misma validación del alta | 🟢 default |
| 11 | Bloqueos | Restaurar por grupo (la quita), solo futuros, sin cancelar turnos | 🟢 default |
| 12 | Cuenta del paciente | Baja inmediata; restaura solo Plataforma; staff → rechazo | 🟢 default |
| 13 | Retención | No se purga nada archivado | 🟢 default |
| 14 | Plataforma | Sin «Borrar» de ejercicios globales; Media y Categorías en la allowlist; quitar un miembro archiva | 🟢 default |
| 15 | Pacientes en la vista | Link a `/pacientes?filter=archived` | 🟢 default |
| 16 | Reportes, Caja e Inicio | Reportes saca los turnos archivados; Caja e Inicio sin cambios con pacientes archivados | 🟢 default |
| 17 | Guard en la base | Sin trigger de DELETE en BC4; `PatientFile_no_hard_delete` listo para después del deploy (§H-2) | 🔵 Martin (cuándo) |

<a id="bc4-h"></a>**Preguntas abiertas del diseño (§H): lo que quedó.**

| ID | Pregunta | Quedó | Estado |
|---|---|---|---|
| H-1 | ¿Archivar `SessionExercise` en vez del guard? | No: guard de registro (D-ARC-3), con la precondición de ZA-1. Bloque SQL listo | 🟢 default |
| H-2 | Trigger `PatientFile_no_hard_delete` | En la primera migración **después** de que BC4 esté en prod (D-ARC-20) | 🔵 Martin (rec.: sí, en la migración siguiente) |
| H-3 | ¿Purga real a pedido del titular (Ley 25.326)? | No en BC4; sigue por soporte | 🟢 [CF6c](#ronda-cf6c) (M39, ADR-054; el borrado de fichas, apagado hasta los Términos v2) |
| H-4 | ¿Auto-restaurar la cuenta al volver a entrar? | No; restaura Plataforma | 🟢 default |
| H-5 | ¿Caja e Inicio excluyen pacientes archivados? | No (DEC-REP-1) | 🟢 default |
| H-6 | «Contract» de `PatientShare` y borrar `setPatientShares` / `getPatientShareList` | Fuera de BC4, en la tanda *contract* | 🔵 Martin (rec. de BC2: antes del push) |
| H-7 | ¿Índice parcial de turnos archivados? | No: 12-15 ms con 50.000 turnos y 5.000 archivados (ARC-PERF-4) | 🟢 cerrada |
| H-8 | ¿Archivar Categorías y Media de Plataforma? | No (allowlist) | 🟢 default |
| H-9 | ¿Versionar logo, firma y foto? | No | 🟢 default |
| H-10 | ¿Archivar un servicio con turnos futuros sin bloquear? | Sí, con aviso | 🟢 default |
| H-11 | ¿Revocar los grants al archivar un archivo compartido? | No (quedan invisibles) | 🟢 default |
| H-12 | ¿[Deshacer] en `/agenda`? | No (bundle) | 🟢 default |
| H-13 | ¿Plazo de recuperación de la cuenta en la privacidad? | «A pedido, sin plazo» | 🟢 default |
| H-14 | ¿Listado propio de pacientes en Archivados? | Link | 🟢 default |
| H-15 | ¿Audit con el valor anterior en los reemplazos por edición? | No (PHI) | 🟢 default |

<a id="bc4-defaults"></a>**Defaults D-ARC** (rigen; Martin los confirma al cerrar el Bloque C).

| ID | Qué quedó | Cómo se revierte |
|---|---|---|
| D-ARC-1 | Archivar turno = cancelar (`ARCHIVE`) + archivar en el mismo UPDATE; restaurar deja CANCELLED | — (la CHECK de M34 lo exige) |
| D-ARC-2 | Mismas guardas que el delete (plata y HC nunca se esconden); gate de C-ARC2 (la Secretaria archiva) | Gate en `canArchiveBooking` / `bookingArchivableInTx` |
| D-ARC-3 | Ejercicio de sesión con registro: no se quita ni se sustituye | §H-1 (migración) |
| D-ARC-4 | Reemplazos por edición internos, sin audit con valores | — |
| D-ARC-5 | Archivo compartido: se archiva, grants vivos e invisibles | Revocar en `archivePatientFile` (§H-11) |
| D-ARC-6 | Archivo archivado: no se descarga; el objeto queda | — |
| D-ARC-7 | Servicio en uso: se archiva con aviso | Bloquear en `archiveService` |
| D-ARC-8 | Obras sociales inactivas de hoy siguen «Inactivas» (sin backfill) | — |
| D-ARC-9 | Equipo: único total, reinvitar reusa la fila; restaurar sin «Co-titular» ni delegaciones | — |
| D-ARC-10 | Excepción: restaurar solo futuras y sin otra viva | — |
| D-ARC-11 | Bloqueos: restaurar solo futuros, por grupo, sin cancelar turnos | — |
| D-ARC-12 | DNI crudo: parcial (no se borra) | — |
| D-ARC-13 | Retención: no se purga nada archivado | Purga de Plataforma a pedido (§H-3) |
| D-ARC-14 | Cuenta: self-service inmediato; restaura solo Plataforma | Auto-restaurar al entrar (§H-4) |
| D-ARC-15 | Cuenta que también es del equipo: rechazo con copy | — |
| D-ARC-16 | `UserProfile.email`: único total | — |
| D-ARC-17 | Restaurar una ficha no re-vincula el portal; restaurar la cuenta sí | — |
| D-ARC-18 | Pacientes en Archivados = link | — |
| D-ARC-19 | Plataforma sin «Borrar» de ejercicios globales; Media y Categorías en la allowlist | — |
| D-ARC-20 | Sin trigger de DELETE en BC4 | §H-2 en la migración siguiente: ✅ M36 (CF6a) |
| D-ARC-21 | Sin índice nuevo en `Booking` | §H-7 si un consultorio pasa ~200k turnos |
| D-ARC-22 | Toast «Movido a Archivados» con [Deshacer] en listas de Configuración y el perfil; en `/agenda`, sin | — |
| D-ARC-23 | Reportes sin turnos archivados; Caja e Inicio sin cambios con pacientes archivados | 1 línea por fragmento |
| D-ARC-24 | Logos, firma y foto como hoy | §H-9 |
| D-ARC-25 | `PatientShare` y su código muerto fuera de BC4 | §H-6 |

<a id="bc4-decisiones"></a>**Decisiones de Martin** (**resueltas el 15-nov**, [Ronda CZ](#cz-decisiones-15nov): lo marcado ✅ lo hizo CZ, lo demás quedó con su default o va a CF6; texto original: se deciden con el
push del Bloque C).

| ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|
| W3-REV-7 · ZA-7 · ZF1-H1 · ARC-U-CONF-H1 · ARC-SVC-H1 · ARC-AG-H2 · ARC-K-H7 · INT-W2-H2 | ¿Soporte archiva y restaura? Hoy: solo lectura en Archivados, sin archivar servicios, obras sociales ni excepciones (cambia C-BO4), pero **sí** archiva miembros (y su [Deshacer] rebota) | Como está | Coherente: sacar `#archiveMember` de `SUPPORT_WRITABLE_ACTIONS` (soporte en solo lectura para todo lo archivable). Si se quiere C-BO4 completo, envolver los 3 `archive*` y abrir `restoreArchived` para esos tipos · **15-nov:** ✅ soporte ya no archiva miembros ([CZ](#ronda-cz), `[CZ-SEC1]`); la allowlist de configuración de BO2 queda (CZ-SEC-H1) |
| ARC-U-PORT-H3 | `/privacidad#eliminar-cuenta` cambió de texto (baja inmediata, archivada, recuperación por soporte) sin subir `LEGAL_VERSION` | Sin subir | No subirla: no cambia qué datos se tratan ni para qué. Es la URL cargada en Meta · **15-nov:** no se sube (decisión 14); los datos de la cuenta del paciente, con el abogado (CF6) |
| ZA-6 · ARC-FILE-H5 | La lista «Archivos» de Archivados muestra nombre del archivo + paciente al autor o custodio aunque haya perdido el acceso `full` al paciente (restaurar y bajar sí lo exigen) | Como está (no se reprodujo; filtrar rompe el presupuesto de C-ARC1) | Dejarlo; si molesta, +1 sentencia con `patientAccessFor` sobre las 50 filas · **15-nov:** como está (recomendación aceptada) |
| ZA-8 | La búsqueda de huecos acepta un servicio archivado (solo lectura; el alta lo rechaza) | Como está (reprogramar un turno con servicio archivado la usa) | Dejarlo · **15-nov:** ✅ solo para reprogramar ([CZ](#ronda-cz), `[CZ-BK5..8]`) |
| ARC-BK-H3 · W2-REV-10 · ARC-U-AG-H3/H4 · ARC-CAT-H3 | Gate de archivar turnos = C-ARC2: la Secretaria archiva; un profesional ya no archiva turnos de colegas; plantilla exige `plans.manage` | Contrato literal | Mantener (archivar = ver y restaurar, y el [Deshacer] siempre anda) · **15-nov:** se mantiene (decisión 12; va al mensaje a TMP) |
| ARC-BK-H5 | Archivar un turno futuro vivo ¿le avisa al paciente? | **Sí, igual que cancelar** (verificado 14-nov: `lib/archived/booking.ts` arma el ref con `notify: "cancelled"` y `patientChangeCandidates` lo toma; el texto original de esta fila decía lo contrario y estaba mal) | Mantener: coincide con el confirm («con los mismos avisos que al cancelarlo») y con el mensaje a TMP del RUNBOOK · **15-nov:** se mantiene: push con VAPID o mail (decisión 13) |
| ARC-SES-H4 | «Volver a compartir» no exige ser el autor del compartido revocado (sí el gate de compartir y ver la HC) | Así | Mantener |
| ARC-PORT-H3 | Restaurar la cuenta re-vincula también fichas con rastro viejo de la misma cuenta | Literal de C-ARC8 | Mantener |
| ARC-U-PORT-H4 | Plataforma no puede **archivar** una cuenta (`archivedReason='platform'` sin escritor): quien pide la baja por el formulario solo queda deshabilitado | Así | Después del push: `archivePortalAccount` de Plataforma que reuse `archivePatientAccount` · **15-nov:** CF6 (ítem 3) |
| ARC-TEAM-H7 · ARC-U-PLAT-H3 | Plataforma no tiene «Restaurar miembro» | Vuelve si el consultorio lo restaura o si se lo reinvita | Mantener · **15-nov:** CF6, si el email no se usó · ✅ CF6a |
| ARC-FILE-H3 | `Patient.portalUnlinkedUserId` entra en el export completo | Adentro (id opaco de la cuenta que estaba vinculada) | Mantener |
| ARC-FILE-H2 | El audit de **descarga** de un archivo lleva el nombre (previo a BC4, §5.9) | Como está | Sacarlo (`{ patientId }`) en una tanda chica; revisar `activity-view.tsx` · **15-nov:** ✅ hecho en [CZ](#ronda-cz) (`[CZ-SEC2]`) |
| ARC-K-H3 | Ejercicios propios archivados: los ve y restaura cualquier profesional con el módulo (el gate no mira autor) | Fiel a hoy | Mantener · **15-nov:** solo el autor: CF6, con el modelo de ejercicios · ✅ CF6a |
| W1-REV-3 | Plataforma cuenta turnos archivados en «últimos 30 días / próximos» | Métrica de uso | Mantener |
| H-2 · H-3 · H-6 | Trigger de DELETE de archivos, supresión por Ley 25.326, *contract* de `PatientShare` | Arriba (§H) | H-2 en la migración siguiente al deploy; H-3 con el abogado; H-6 antes del push · **15-nov:** H-2 en CF6 (ítem 6); H-3: se borra solo a pedido expreso del paciente (regla en el §9, función en CF6); H-6 ✅ [CZ](#ronda-cz) |

<a id="bc4-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 abierto · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| ARC-MIG-H1 | media | `UserProfile_archived_check` | 🟢 W0 | COALESCE: el `IN` con motivo NULL daba NULL y la CHECK lo aceptaba (`[ARC-MIG5]`) |
| ARC-MIG-H2 | info | precheck | 🟢 W0 | `pre.M35.lastMigration`, `Booking_archived_check` dentro de `pre.M35.oldUniques`, choques solo de vivos si M34 ya está |
| ARC-MIG-H3 | info | DNI | 🟢 ARC-PORT | Para dos vivos salta el normalizado de M30; el crudo solo con textos que normalizan a NULL. Los dos dan el copy |
| ARC-MIG-H4 | baja | `scripts/prod-precheck.ts` | 🟢 DOC | Cabecera con la cadena hasta M35 |
| ARC-MIG-H5 · W0-REV-2 | info | `Condition` global | 🟢 W2 | Bajo `kinesoft_app` RLS corre antes que la CHECK (INSERT 42501; UPDATE 0 filas): el CAS con 0 filas es «no encontrado» |
| ARC-MIG-H6 | info | tests viejos | 🟢 W0 | `[IMP-PAT1]`, `[PP-MIG1]`, `[FC-0]` al esquema nuevo |
| W0-REV-1 | baja | `migrate diff` | 🟡 | Lo corrió ARC-MIG (nada por M34/M35); W0-REV no pudo re-correrlo. Volver a mirarlo antes del push |
| W0-REV-3 | media | import por nombre de OS | 🟢 ARC-SVC | El respaldo por nombre podía vincular una archivada (`[ARC-SVC10]`) |
| W0-REV-4 | info | `UserProfile` sin RLS | ⚪ | Postura previa; ZA verificó que solo la cuenta y Plataforma escriben esas columnas |
| ARC-G-H1 | info | C-ARC6 punto 4 | 🟢 INT-W2 | `[ARC-G4a]` activo desde W1; `[ARC-G4b]` dado vuelta al archivar archivos |
| ARC-G-H2 | info | ratchet | 🟢 | `[ARC-G1r]` y la cantidad `n` por fila de la allowlist |
| ARC-G-H3 · ZA-1 | media (HC) | `lib/sessions.ts` | 🟢 ZF1 | Allowlist con motivo; ZA-1 encontró que el borrado sin precondición perdía un ejercicio recién marcado Hecho: `deleteMany` con `PENDING` + nota vacía y `count !== 1` → rechazo (`[ARC-ZA1]`) |
| ARC-G-H4 | info | `lib/web-push-internal.ts:256` | 🟢 DOC | Tope de dispositivos en la allowlist y en ADR-050 |
| ARC-G-H5 | info | `storageSweepPending` | 🟡 | Primitiva exenta, fijada: solo `pending/` |
| ARC-G-H6 | info | `authAdmin().deleteUser` | ⚪ | Reparación y compensaciones; fuera del guard |
| ARC-VIS-H1 · ARC-T-H1 · ARC-T-H2 | info | lectores de turnos con base | 🟢 ARC-T · ARC-PERF | `[ARC-BK-VIS1..3]` y el EXPLAIN con 50k (sigue `Booking_hcr_mine_idx`, 0,4 ms) |
| ARC-VIS-H2 · ARC-BK-H7 | media | lectores por id | 🟢 ARC-BK · ZA | Escrituras sobre un archivado rechazadas; ZA recorrió los `find` sin `archivedAt` (encontró ZA-2) |
| ARC-VIS-H3 | info | Inicio | 🟢 DOC | Deja de listar turnos archivados (ya excluía cancelados) |
| ARC-VIS-H4 | baja | textos de D-REP-3 | 🟢 INT-W1 · DOC | Comentarios de Reportes y ARCHITECTURE |
| ARC-K-H1 | baja | copy del confirm | 🟢 ZB | «Se mueve a Archivados, en Configuración. Lo podés restaurar.» (sin «→», ratchet en 0) |
| ARC-K-H2 | info | excepciones | 🟡 | Gate real `schedule.configure` (C-ARC2 decía `tenant.admin`); hoy vienen juntas |
| ARC-K-H3 | info | ejercicios propios | 🟢 CF6a | Arriba ([Ronda CF6a](#cf6a-cierres)) |
| ARC-K-H4 | info | Facturación | 🟡 | No ve la pestaña |
| ARC-K-H5 | info | C-ARC1 | 🟢 DOC | `tenantId`/`actorId` y claves de ids en el payload (ADR-050) |
| ARC-K-H6 · W1-REV-4 | info | choques sin target | 🟢 | Decide por el tipo; un único ajeno a C-ARC5 se re-tira (nunca se disfraza) |
| ARC-K-H7 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ARC-T-H3 · ZG-1 | baja | `[PP-ACC7]` | 🟢 INT-W2 · ZG | Reescrito para la baja inmediata; ZG le puso `status: "archived"` |
| ARC-T-H4 · ARC-SES-H2 | baja | `hardDeleteGlobalExercise` | 🟢 INT-W2 | Export, botón y tests fuera |
| ARC-T-H5 | baja | `lib/patient-import/copy.ts` | 🟢 INT-W2 | Copy del DNI de C-IMP1 |
| ARC-T-H6 | info | nombres | 🟢 | `restorePortalAccount`, `reshareExercise`, `{ unlinked }` |
| ARC-T-H7 | info | `[ARC-SES1]` | 🟢 ARC-SES | El autor podía borrar un ejercicio con nota |
| W1-REV-1 | media | guard C-ARC6 | 🟢 W1-REV | Detecta borrados anidados y `DELETE FROM ${…}` / `TRUNCATE` (`[ARC-G6]`, `[ARC-G3]`) |
| W1-REV-2 | info | guard C-ARC6 | 🟡 | Residual: delegado en variable o `tx[model]` (hoy 0, documentado en el test) |
| W1-REV-3 | info | métricas de Plataforma | 🟡 se mantiene | Arriba |
| INT-W1-H1 | media (gate) | `server-surface-guard` | 🟢 W3 | Actions sin llamador en el ALLOWLIST temporal; al cierre, ninguna |
| INT-W1-H2 | info | `archiveAccessFor` | ⚪ | Es `async` (0 sentencias) |
| INT-W1-H3 | info | vitest | ⚪ | `--maxWorkers=4 --minWorkers=1` para correr la unit con menos RAM |
| ARC-SES-H1 | baja | `[HCR-R38]` | 🟢 INT-W2 | Al contrato de §A-1 |
| ARC-SES-H3 | info | «registro» | 🟢 ZA-1 | Nota `""` no cuenta; desde ZA-1, una de solo espacios sí cuenta (más seguro) |
| ARC-SES-H4 | info | volver a compartir | 🟡 se mantiene | Arriba |
| ARC-SES-H5 | info | zod | 🟡 | Reusa `RevokeExerciseShareInput` |
| ARC-FILE-H1 · ARC-BK-H2 · ARC-AG-H5 · W2-REV-1 · INT-W2-H5 | alta | ciclo núcleo ↔ áreas | 🟢 W2-REV · INT-W2 | `AREAS` quedaba en `undefined` y la unit se colgaba: áreas por `import()` en `archiveAreaFor` |
| ARC-FILE-H2 | media | audit de descarga | 🟢 [CZ](#ronda-cz) | Arriba (previo a BC4) |
| ARC-FILE-H3 | info | export | 🟡 se mantiene | Arriba |
| ARC-FILE-H4 | baja | `authz-matrix` | 🟢 INT-W2 | El «no tocado» mira `archivedAt: null` |
| ARC-FILE-H5 · ZA-6 | baja | lista de Archivos | 🟡 se mantiene | Arriba |
| ARC-AG-H1 | info | `[ARC-AG8]` | 🟢 | La Secretaria sí gestiona bloqueos; otro profesional y Facturación como «sin permiso» |
| ARC-AG-H2 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ARC-AG-H3 | info | restaurar con reservas pagándose | 🟡 | Rechaza con conteo (nada se anula sin verlo) |
| ARC-AG-H4 · W2-REV-2 | media | `slotBlockedInTx` | 🟢 W2-REV | El respaldo del webhook ignoraba que la excepción estaba archivada |
| ARC-AG-H6 · H7 | info | bloqueos | 🟡 | «Grupo» = la quita; los que quitó `archiveRoom` rebotan mientras la sala esté archivada |
| ARC-TEAM-H1 | info | `[ARC-TEAM5]` | 🟢 | Fixture con `maxUsersOverride` en Libre |
| ARC-TEAM-H2 · INT-W2-H2 | info | soporte | 🟢 INT-W2 · 🟢 [CZ](#ronda-cz) | `#archiveMember` en la lista; el resto, arriba |
| ARC-TEAM-H3 | info | guardas | 🟡 | El Titular nunca se archiva |
| ARC-TEAM-H4 | info | invitaciones | 🟡 | Archivar y restaurar anulan las pendientes a ese email (+1 sentencia) |
| ARC-TEAM-H5 · H6 · W2-REV-9 | media | `/pacientes`, `lib/session.ts` | 🟢 INT-W2 | El archivado sale `removed`; el LEFT JOIN de membresías filtra archivadas (INT-W2-H4: sin consultorios = como antes) |
| ARC-TEAM-H7 | info | Plataforma | 🟢 CF6a | Arriba ([Ronda CF6a](#cf6a-cierres)) |
| ARC-TEAM-H8 | info | `[ARC-TEAM10]` | 🟢 | Lo implementó ARC-PORT; `[ARC-TEAM10b]` |
| ARC-TEAM-H9 | baja | «Archivado por» | 🟡 | Muestra el nombre del superadmin cuando archiva Plataforma |
| ARC-TEAM-H10 | baja | comentarios | 🔴 limpieza | Quedan 2 «`removeMember` borra la membresía»: `lib/bookings.ts:752` y `lib/availability-loader.ts:333` (solo comentario) |
| ARC-PORT-H1 | info | tipos cerrados | 🟢 INT-W2 | `UserSecurityEventKind` y `EmailKind` sin casts |
| ARC-PORT-H2 | baja | tipo de la baja | 🟢 ZF1 | `{ status: "archived" }` |
| ARC-PORT-H3 | info | re-vincular | 🟡 se mantiene | Arriba |
| ARC-PORT-H4 | info | cuenta deshabilitada | 🟡 | Archivar se rechaza (no limpiar un deshabilitado ajeno) |
| ARC-PORT-H5 | info | `portal-auth-internal` | ⚪ | Sin cambios: archivada ⇒ deshabilitada |
| ARC-PORT-H6 · ZA-5 | media (sesiones) | revocación | 🟢 ZF1 | Revoca global por la API admin sin tocar cookies (`AuthAdminPort.signOut`, `[ARC-PORT8b]`) |
| ARC-PORT-H7 | info | tests viejos | 🟢 INT-W2 | — |
| ARC-CAT-H1 · W2-REV-5 | media | choque de TenantDiagnosis con el owner | 🟢 W2-REV | El target de expresión daba 500 solo en `:owner` (= prod) |
| ARC-CAT-H2 · W2-REV-3 | media | mover/re-planificar | 🟢 W2-REV | `existingServiceId` |
| ARC-CAT-H3 | info | gate de plantilla | 🟢 se mantiene | Arriba |
| ARC-CAT-H4 | info | audit | 🟢 DOC | Sin `byAdmin` |
| ARC-CAT-H5 | info | copy | 🟡 | «Plantilla inválida.» en `createPlan` |
| ARC-CAT-H6 | info | `[ARC-CAT9]` | 🟢 | ID nuevo |
| W2-REV-4 | baja | `findConditionInTx` | 🟢 W2-REV | Sin condiciones archivadas |
| ARC-SVC-H1 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ARC-SVC-H2 · ZA-8 | info | loader por id | 🟡 · 🟢 [CZ](#ronda-cz) | Trae el archivado pedido por id (mover no se rompe); toda alta rechaza por su cuenta |
| ARC-SVC-H3 · H4 · W2-REV-6 | media | pickers | 🟢 W3 | Planes, plantillas y «Nuevo turno» no ofrecen archivados salvo el ya elegido |
| ARC-SVC-H5 · H6 · H8 · H9 | info | OS e import | 🟡 | El import crea una viva homónima; el id de la archivada va en `fieldErrors`; editar un archivado se rechaza; restaurar la OS la habilita a todos |
| ARC-SVC-H7 | info | tope de servicios propios | 🟢 INT-W2 | Cuenta solo vivos; copy sin «Borrá» |
| ARC-BK-H1 | baja | carrera inversa de guardas | 🟡 | Si archivar llega primero, una evolución o cobro puede quedar en un turno archivado (no se pierde nada) |
| ARC-BK-H3 | info | gate | 🟢 se mantiene | Arriba |
| ARC-BK-H4 | baja | `Payment` UNPAID/FAILED | 🟡 | Queda colgado del archivado (no es plata) |
| ARC-BK-H5 | info | aviso al paciente | 🟢 se mantiene (push con VAPID o mail) | Arriba |
| ARC-BK-H6 | info | `.ics` del paciente | 🟡 | «Este turno fue cancelado.» |
| ARC-BK-H8 | info | `[ARC-BK-VIS3]` | 🟢 | Acepta «Bitmap Index Scan» |
| W2-REV-7 · W2-REV-8 | baja | copago sin servicio, onboarding | 🟢 INT-W2 | Sin archivados |
| INT-W2-H1 | baja (copy falso) | `lib/patient-import/copy.ts:282` | 🟢 BC4 Z (`85c1088`) | `IMPORT_UNDO_COPY.dniBlocksManual` dice que un «Import deshecho» sigue ocupando su DNI: falso desde M35. Texto propuesto (ZB de W2): «Un paciente con «Import deshecho» queda en Archivados: para recuperarlo, restauralo desde ahí (si lo cargás a mano, se crea otro).». A un fixer de lib antes del push |
| INT-W2-H3 · H7 | baja | tests viejos | 🟢 INT-W2 | `membership.archive`; `[EV1-E2]` con la fila archivada |
| INT-W2-H4 | info | sesión | ⚪ | Única membresía archivada = «sin consultorios», como antes |
| INT-W2-H6 | baja | acople | 🔴 limpieza | Sellos y audit en un módulo sin sesión (`lib/archive-stamp-internal.ts`); opcional, sin bug |
| INT-W2-H8 · INT-W3-H6 (b) | info | `[PP-MIG2-6]`, `[PP-MTX1]` | ⚪ ZG | No se reprodujeron en 5 corridas completas |
| ARC-U-PLAT-H1 · W3-REV-3 | media | detalle de Plataforma | 🟢 INT-W3 | «Restaurar cuenta» cableado |
| ARC-U-PLAT-H2 | info | Plataforma | 🟡 | «Cuenta archivada» reemplaza Deshabilitar/Habilitar |
| ARC-U-PLAT-H3 | info | — | 🟢 CF6a | Con ARC-TEAM-H7 |
| ARC-U-PLAT-H4 | info | guard compartido | 🟢 INT-W3 | — |
| ARC-U-PORT-H1 | info | archivo nuevo | 🟢 | `archived-addresses.tsx` |
| ARC-U-PORT-H2 · ARC-E2E-H1 | media | «Dar de baja mi cuenta» | 🟢 ZF1 + ZF2 | Sin `revalidatePath` ni cookies en la action; «Ir al inicio» cierra la sesión por POST (`[ARC-E2E6b]`) |
| ARC-U-PORT-H3 | info | `LEGAL_VERSION` | 🟢 no se sube | Arriba |
| ARC-U-PORT-H4 | info | Plataforma | ⏸ CF6 | Arriba |
| ARC-U-PORT-H5 | info | brief | ⚪ | Manda C-ARC8 |
| ARC-U-PORT-H6 | info | domicilio restaurado | 🟡 | No propaga a los consultorios (opt-in, D-PP-12/13) |
| ARC-U-PORT-H7 · ARC-U-AG-H5 | info | bundle | 🟢 ARC-PERF | Medido |
| ARC-U-CFG-H1 · H2 · W3-REV-2 | media (gate) | pestaña, `[CF5-B1]`, ratchets | 🟢 INT-W3 · W3-REV | `access.archives`, `ALL_ACCESS`, `refresh-ok` |
| ARC-U-CFG-H3 | info | un [Restaurar] a la vez | 🟡 | — |
| ARC-U-CFG-H4 · ZB-9 | media | restaurar sin confirm | 🟢 ZF2 | Errores debajo de la fila; el equipo pide confirm |
| ARC-U-CFG-H5 · INT-W3-H2 · ZB-7 | baja | `restoreOwnExercise` | 🟢 ZF1 | Borrada: alcanza Archivados |
| ARC-U-CFG-H6 | info | soporte y modo lectura | 🟡 | Lista sin [Restaurar] con la línea que lo explica |
| ARC-U-AG-H1 · W3-REV-8 · ARC-E2E-H4 | info | IDs de test | 🟢 DOC | Prefijos en `CLAUDE.md` y TESTING |
| ARC-U-AG-H2 | info | `updatedAt` tras [Deshacer] | 🟡 | El perfil recarga la lista (`onBookingsStale`) |
| ARC-U-AG-H3 · H4 | info | gate de la UI | 🟢 se mantiene | Con ARC-BK-H3 |
| ARC-U-PAT-H1 | media | `ExerciseSequencer` | 🟢 ZF2 | Pinta el ejercicio fresco (`sx={cur}`) |
| ARC-U-PAT-H2 | baja | nota oculta | 🟡 | El server rechaza y el optimista vuelve; opcional `hasRecord` en el DTO |
| ARC-U-PAT-H3 | baja | «Archivados (n)» | 🟡 ZB | Número solo abierto |
| ARC-U-PAT-H4 | baja | copy | 🟢 INT-W3 | `fileWarning` |
| ARC-U-PAT-D1 · ARC-U-CONF-D1 | info | decisiones de sesión | ⚪ | Pie de Archivos, «Volver a compartir», [Deshacer] por panel, confirms neutros |
| ARC-U-CONF-H1 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ARC-U-CONF-H2 · H3 · H4 | baja | stale, «Archivando…», `[HD-1]` | 🟢 INT-W3 · W3-REV | — |
| W3-REV-1 · INT-W3-H1 | alta / media | zod en `/onboarding` y 9 componentes | 🟢 W3-REV · INT-W3 | `ARCHIVE_COPY` en `lib/archive-copy.ts` sin imports (`[ARC-INT3-1]`) |
| W3-REV-4 · ZB-1 | alta (UX) | archivar un turno vivo | 🟢 ZF2 | El confirm dice que se cancela con avisos y que vuelve cancelado; sin [Deshacer] si no estaba cancelado (ZF2-D1: también Atendido/Ausente) |
| W3-REV-5 | baja | «Archivar servicio» | 🟢 ZF2 | «Revisando…» mientras cuenta turnos futuros |
| W3-REV-6 | baja | «×» del onboarding | 🟡 ZB | Queda (nombre accesible «Archivar…») |
| W3-REV-7 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| INT-W3-H3 | baja | historial del paciente | 🟢 ZB | Rótulos de archivar, restaurar y re-vincular |
| INT-W3-H4 · ZF2-H2 | baja | copy viejo | 🟢 ZF2 · ZG | Borrados los sin uso; `deleteWithOnlineCharge` y `hasFeeDelete` → «…cancelalo en vez de archivarlo.» |
| INT-W3-H5 · ZB-10 | baja | Plataforma › cuenta archivada | 🟢 ZF2 · ZF1 | Sin la línea roja, sin salidas muertas, [Restaurar cuenta] primero, plural, `accountRestoreFirst` |
| INT-W3-H6 (a) · ZG-2 | info | `[WA-S8]` | 🟢 ZG | El evento de la última sentencia llegaba tarde: drena el event loop adentro de lo medido; assert exacto intacto |
| ARC-E2E-H2 | baja | renombrar a una archivada | 🟡 ZB | Se permite; la archivada queda bloqueada con el copy al restaurar |
| ARC-E2E-H3 | info | «Restaurar cuenta» pide 2FA | ⚪ QA | Step-up de `user.disable` |
| ARC-PERF-1 | media | `/reportes` 141,1 | 🟢 ZG | 141,0 después de ZF1/ZF2 (era solo runtime) |
| ARC-PERF-2 | baja | `/plataforma/salud` +4 | 🟢 ZF2 | `use-sync-email.ts`: 134,1 |
| ARC-PERF-3 | info | `/plataforma/usuarios/[id]`, `/onboarding` | 🟡 | Es la funcionalidad; baseline regrabada en 4 rutas |
| ARC-PERF-4 | info | §H-7 | 🟢 | Sin índice (12-15 ms) |
| ARC-PERF-5 | info | Plataforma › usuario | 🟢 ZF2 · ⚪ | Comentario corregido; índice parcial de `portalUnlinkedUserId` si `Patient` crece (migración futura) |
| ZA-2 | media (plata) | `confirmInsurerPaidInTx` | 🟢 ZF1 | Estampaba el pago de la OS en un turno archivado (`[ARC-ZA2]`) |
| ZA-3 | baja-media | `resolveInsurerName` | 🟢 ZF1 | Vinculaba una OS archivada (`[ARC-ZA3]`) |
| ZA-4 | baja | `getTemplatePrefill` | 🟢 ZF1 | Pre-cargaba un servicio archivado (`[ARC-ZA4]`) |
| ZA-7 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ZA-8 | baja | huecos | 🟢 [CZ](#ronda-cz) | Arriba |
| ZA-9 | info | carreras conocidas | ⚪ | Archivar miembro o servicio mientras se da un turno (D-ARC-7) |
| ZB-2 | media | restaurar un turno | 🟢 ZF1 | «Quedó cancelado: si hace falta, reactivalo desde la agenda.» |
| ZB-3 | media | alta de OS con viva y archivada homónimas | 🟢 ZF1 | La viva primero (`[ARC-ZF1-*]`) |
| ZB-4 · ZB-5 | media | Archivados a 390 y fila bloqueada | 🟢 ZF2 | Salta a la lista al elegir un chip (ZF2-D2: sin `matchMedia`); motivo debajo |
| ZB-6 | media | Seguimiento | 🟢 ZF1 + ZF2 | «Con registro: no se quita. Marcalo con Skip…» |
| ZB-8 | media | portal | 🟢 ZF2 | «¿Dar de baja tu cuenta?» y link al formulario (ZF2-D4: `legal-constants.ts`) |
| ZB-11 · ZB-12 | baja | color y tablet | 🟢 ZF2 | Disparadores neutros (ZF2-D5 también en «Mi agenda»); Diagnósticos a 1024 |
| ZB-13 | baja | dos chips de diagnósticos | 🟢 ZF1 | Subtítulo con el origen |
| ZB-14 · ZB-15 | baja | «Compartidos antes», domicilios | 🟢 ZF2 | Dicen dónde queda (ZF2-D3: el pie de Domicilios siempre) |
| ZF2-D6 | info | `getServiceArchiveImpact` | ⚪ | Estado local, no key de `useSaveAction` (la lectura va antes del confirm) |
| ZF2-H1 | info | E2E sin correr en ZF2 | 🟢 ZG | — |
| ZF1-H1 | info | soporte | 🟢 [CZ](#ronda-cz) | Arriba |
| ZG-3 | info | E2E | 🟢 ZG | `loginAs` reintenta una vez a los 61 s ante `rate_limited` |
| ZG-4 | media (UI) | «Domicilios quitados» | 🟢 ZG | Restaurar el último domicilio hacía desaparecer la confirmación |
| ZG-5 | info | `:owner` | ⚪ | Corte del port-forward de Docker; re-corrido verde |
| (git) | info | árbol | ⚪ | 121 modificados + 8 nuevos de BC4, nada raro |


### <a id="ronda-cz"></a>Ronda CZ (15-nov): cierre del Bloque C, arreglos de las decisiones del 15-nov y M33b

> En prod desde el 16-nov (push único M25…M33b).

El 15-nov Martin contestó las 16 decisiones ★ y las 71 que podían esperar del Bloque C, y pidió **un solo push**
(M25 → M35 + M33b). CZ es la tanda chica que hace el código que piden esas decisiones, más M33b. Lo nuevo que pidió va en
**CF6** (se planifica a pedido, después del push). Plan en `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md`
§35 (resumen en el §35 del plan maestro). El detalle sesión por sesión está en `wip-20/cz-hallazgos.md` y
`wip-20/cz-handoffs.md`.

Rama `dev-bloque-c`:
- `e2644d2` (Paso 0, `"engines": { "node": "22.x" }`)
- `19e8f37` (W0, CZ-MIG = M33b y su precheck)
- `2a91254` (W1: CZ-EXP, CZ-SEC, CZ-HC, CZ-HCU, CZ-$, CZ-BK, CZ-$U, CZ-T, revisor W1-REV e integrador INT-W1)
- `dc18dd3` (Z: ZA, ZG y DOC)
- después de Z: las decisiones de abajo y [CZ-SA] (el superadmin ya no cae en el alta desde la PWA)

**Push único ✅ ejecutado el 16-nov** por Martin, paso a paso ([RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md)):
M25 → M35 + M33b aplicadas en prod (63 migraciones), `--post` 147 PASS, `origin/main` = `f843f84`. QA en [QA «CZ»](QA.md). Los `ZA/ZG/DOC`, `W0-REV/W1-REV` e `INT-W1-H` de esta ronda son de CZ, no los de BC1-BC4, F1,
PP ni anteriores.

**Gate ZG (15-nov) ✅.** Árbol = `2a91254` + los 2 tests de ZA + el arreglo de ZG en `tests/e2e/imp-importar.spec.ts`,
todo en serie, un comando pesado por vez. Build y E2E en copia aislada (rsync sin `.env*`, `.docs`, `.next`,
`node_modules` ni `.git`; `node_modules` con `cp -cR`), con los locks. Node local v20.19.4 (prod corre 22.x por
`engines`; `test:e2e:otp` no corrió: está entre los 9 skip).
- `tsc` 0, `guard:isolation` OK, `lint` 0 errores (3 warnings viejos), `check:actions` OK (539 ids del cliente, todos en
  el manifest de 553; `confirmTenantExportStepUp` registrada: **INT-W1-H1 cerrado**).
- `perf:bundle` exit 0:

  | Ruta o grupo | kB | Techo |
  |---|---|---|
  | `/agenda` | 179,8 | 180 |
  | `/reportes` | **141,1** | 141 (meta C-REP7; el script impone 180) → ZG-1, decide Martin |
  | Portal (máx., `/portal/ajustes`) | 115,7 | 125 |
  | Turnero (máx., `/c/[slug]/booking`) | 124,1 | 135 |
  | Públicas (máx., `/forgot`) | 114,7 | 120 |
  | `/onboarding` | 151,1 | 160 |
  | `/configuracion` | 146,3 | – |
  | `/suspendido` | 104,3 (+3,9 %) | 120 |
  | `/tv` | 117,3 | 125 |

- Unit: 832 archivos, 12.465 en UTC; 12.464 + 1 skip en AR.
- Integración completa (473 archivos): kinesoft_app 6.071 + 27 skip (2 rojos por `Can't reach database server`, el
  intermitente conocido: re-corridos 77/77), owner 6.017 + 83 skip, service 6.073 + 27 skip. `[CF5-MIG3]` no falló.
- `tests/perf` 70/70 (con `PERF_OUT_DIR` en el scratchpad: los `.json` versionados intactos), `compare.ts` sin
  regresiones (73 escenarios, 43 nuevos); `agendaPayloadBytes` 327.617 / 400.000.
- `migrate deploy`: 63, nada pendiente; `migrate status` al día. `prod-precheck --post` contra el Docker (con
  `KINESOFT_CONFIRM_PROD` fuera del entorno y las 2 URLs a `localhost:5433`): **147 PASS · 0 WARN · 0 FAIL · 1 SKIP**
  (Data API: no es Supabase). `post.M33b.*` en verde (índice, los 3 triggers con su WHEN, los md5 de las 2 funciones,
  INVOKER con `search_path` fijo) y `post.M33.bookingTriggers` / `post.M34.bookingTriggers` con la lista acumulada.
  Checksums de M12..M35 + M33b verificados. M33b: sha256 = checksum = `PENDING_MIGRATIONS` = `f11bfff9…4546`.
- Drift (`migrate diff` del schema contra la base local): 38 sentencias, todas drift ya aceptado: 37 `DROP CONSTRAINT`
  de FKs compuestas (M1 3, M4 6, M9 5, M14 4, M18 6, M17 1, M16 3, M26 1, M28 5, M32 1, M33 2) y el único diferible de
  M31 (EJ-MIG-H7). Nada de M33b.
- E2E completa (2.ª corrida, después de ZG-2): 297 ✓ + 9 skip (OTP y condicionales de entorno), 0 rojos, con 32 `@390`,
  14 `@tablet` y 15 `desk-small`.

<a id="cz-decisiones-15nov"></a>**Decisiones de Martin del 15-nov: cómo quedó cada una** (también en el §9 del plan maestro; 🟢 hecho o decidido sin
código · 🔵 pendiente de Martin · ⏸ diferido a CF6).

| # | Decisión | Quedó | Estado |
|---|---|---|---|
| 1 | M33b: sí, las dos partes | `20261117120000_bc_guardas_import_autor`: trigger del «Import deshecho» + índice (§H-1) y autor clínico inmutable (§H-2). `[CZ-MIG1..9]` | 🟢 W0 |
| 2 | R-W0-3: se mantiene la asignación al primer turno | Solo el texto: `commonHint` / `commonSaved` (`[CZ-HCU8]`) | 🟢 W1 |
| 3 | DEC-REP-1/4: Reportes saca los archivados; Caja e Inicio, no | Sin código; va al mensaje a TMP | 🟢 decidido |
| 4 | ZA-8 (BC2): el export completo pide 2FA y el código | Ruta con `requireStepUp`, botón con step-up, aviso «por seguridad clínica» (`[CZ-EXP1..9]`, `[CZ-EXP-U1..7]`, `[CZ-ZA3]`) | 🟢 W1 |
| 5 | ZA-7 (BC2): como hoy | Sin cambio (datos de perfil, nunca HC) | 🟢 decidido |
| 6 | D-HCR-1: se mantiene | Sin cambio | 🟢 decidido |
| 7 | INT-W3-H2: borrar `setPatientShares` / `getPatientShareList` | Borradas con `PatientSharesInput`, `SHARE_COPY` y `listPatientShares`; `[HCR-NODEL5]` las prohíbe (`[CZ-SEC4]`) | 🟢 W1 |
| 8 | ZB-13 (BC3): cargo pendiente en el Inicio del portal | «Tenés un cargo pendiente de $X para pagar.» con link a Pagos (+1 sentencia; `[CZ-$9]`, `[CZ-$U1]`, `[CZ-ZA1]`) | 🟢 W1 |
| 9 | ZA-5 (BC3): línea del copago en la pregunta de la multa | «El copago ya está cobrado.» en la pregunta del drawer, de Recepción y en «Generar cargo» (+0; `[CZ-$1/2/6]`, `[CZ-BK1..4]`, `[CZ-$U3]`) | 🟢 W1 |
| 10 | D-AUS-1..22 y D-4B-1..9 confirmados | Sin código | 🟢 decidido |
| 11 | Soporte en solo lectura en todo | Sale `#archiveMember` de la allowlist (`[CZ-SEC1]`, `[CZ-SEC5]`). La allowlist de configuración de BO2 queda: CZ-SEC-H1, abajo | 🟢 W1 · 🔵 alcance |
| 12 | ARC-BK-H3: se mantiene | Sin código; va al mensaje a TMP | 🟢 decidido |
| 13 | ARC-BK-H5: archivar avisa, también por push | **Ya era así** (`lib/patient-push-events-internal.ts:645-728`): push si el paciente tiene un dispositivo registrado y, si no, mail. Necesita las VAPID en prod | 🟢 (consola: VAPID) |
| 14 | `LEGAL_VERSION`: no se sube | Los datos de la cuenta del paciente en `/privacidad` quedan diferidos, con el abogado (CF6 ítem 8) | 🟢 decidido · ⏸ abogado |
| 15 | Un solo push, M25 → M35 + M33b | [RUNBOOK «Push único del Bloque C»](MIGRACIONES-RUNBOOK.md) y la lista de lo delicado en [QA «CZ»](QA.md) | ✅ ejecutado el 16-nov |
| 16 | CF5-13: se mantiene y se le avisa a TMP | La seña y la multa propias del plan van a CF6 | 🟢 decidido · ✅ CF6b ([Ronda CF6b](#ronda-cf6b), M38) |

**Excepciones de «lo que puede esperar».**

| Ítem | Decisión | Quedó | Estado |
|---|---|---|---|
| F1: ejercicios por profesional | «Solo yo» o «Todo el consultorio»; el Titular ve todo, lo ajeno en solo lectura | CF6a (M37, ADR-053) | 🟢 CF6a |
| W3-REV-6 (BC2): aviso de HC ajena | Texto con acción | «Este paciente tiene historia clínica con otros profesionales. Si la necesitás, pediles que te la compartan.» (`hasHiddenHistory`, +0; `[CZ-HC1..3]`, `[CZ-HCU1]`) | 🟢 W1 |
| ZB-21 (BC2): «Pendiente de confirmar» | Sumarlo ahora | Tarjeta del plan («N sesiones de suplente para confirmar») y Tag en Seguimiento (`[CZ-HC4..7]`, `[CZ-HCU2/3]`) | 🟢 W1 (+1 condicional: W1-REV-2) |
| ZA-3 · AUS-MP-H6 (BC3): seña reintegrada por el panel de MP | Que el consultorio quede avisado | Además de la campana, línea fija en la sección del cargo: «La seña de $X se reintegró desde Mercado Pago el dd/mm: el cargo no cambió.» (`[CZ-$8]`, `[CZ-$U4]`) | 🟢 W1 |
| AUS-CFG-H6: quién edita la configuración de otros | Casi todo por usuario, salvo lo estricto del consultorio | Sin cambio; CF6 arma el inventario | ⏸ CF6 |
| AUS-U3-H6: plazo heredado | Hereda del consultorio | Es como hoy | 🟢 decidido |
| AUS-U3-H4 · REP+U-H4: historial de la multa y cargos por profesional en Reportes | Se agrega | CF6a (sin migración) | 🟢 CF6a |
| ZA-8 (BC4): huecos con un servicio archivado | Solo para reprogramar | `listAvailableSlots` y `suggestNextFreeSlot` lo rechazan salvo un turno del consultorio con ese servicio (`[CZ-BK5..8]`) | 🟢 W1 |
| ARC-TEAM-H7: «Restaurar miembro» en Plataforma | Si el email no se usó; no urge | CF6a | 🟢 CF6a |
| ARC-K-H3: restaurar ejercicios ajenos | Solo el autor | CF6a, con el modelo de ejercicios (M37) | 🟢 CF6a |
| §H-3 (BC4): supresión real | Se borra solo a pedido expreso del paciente; si no, se guarda siempre | Regla en el §9 del plan maestro; la función, en CF6c (ADR-054) | 🟢 regla · 🟢 [CF6c](#ronda-cf6c) |
| Resto | Se aceptan las recomendaciones | Las de BC2 con código entraron en CZ: HCR-R-FILE-H3 / ARC-FILE-H2, HCR-U-FILE-H2, HCR-U-FICHA-H1, W3-REV-5, ZA-3, HCR-ZF1-H2. Quedan confirmados D-HCR-2..8 y D-ARC-1..25 | 🟢 W1 |

<a id="cz-cierres"></a>**Cierres de filas de rondas anteriores** (la fila vieja queda como historia, con su estado apuntando acá).

| ID (ronda) | Qué cerró | Evidencia |
|---|---|---|
| ZA-8 · HCR-R-EXP-H3 (BC2) | El export completo exige 2FA prendida + código fresco de esta sesión; sin 2FA, 403 con «configurala»; pegar la URL directo, 403. Soporte sigue en 403. En `/suspendido` el código se pide en línea (W1-REV-4) | `app/api/consultorio/export/route.ts:69-79`, `[CZ-EXP1..9]`, `[CZ-EXP-U1..7]`, `[CZ-ZA3]` |
| INT-W3-H2 (BC2) · H-6 / D-ARC-25 (BC4) | Borradas `setPatientShares`, `getPatientShareList`, `PatientSharesInput`, `SHARE_COPY` y `listPatientShares`; salieron del allowlist de `server-surface-guard`. La notificación `PATIENT_SHARED` la sigue mandando `shareAuthorClinicalRecord` | `[HCR-NODEL5][CZ-SEC4]` |
| HCR-R-FILE-H3 (BC2) · ARC-FILE-H2 (BC4) | El audit de descarga pasa a `{ patientId }`, sin el nombre. Los eventos viejos no se reescriben (CZ-SEC-H2) | `lib/files.ts:426`, `[CZ-SEC2]` |
| HCR-ZF1-H2 (BC2) | `clinicalRecord.print/download` en la Actividad solo si `actorId` = quien mira | `lib/patients.ts:1987-1989`, `[CZ-SEC3]` |
| W3-REV-6 · HCR-E2E-H2 · HCR-U-FICHA-H7 (BC2) | Aviso de HC ajena con acción, sin decir quién ni qué | `[CZ-HC1..3]`, `[CZ-HCU1]` |
| ZB-21 · HCR-U-PLAN-H6 · HCR-R-SES-H6 (BC2) | «Pendiente de confirmar» en la tarjeta del plan y en Seguimiento, solo para el equipo del plan | `[CZ-HC4..7]`, `[CZ-HCU2/3]` |
| HCR-U-FICHA-H1 (BC2) | El chip «Compartida» (con el paciente) pasa a «Con el paciente» | `[CZ-HCU4]` |
| W3-REV-5 (BC2) | «Compartida con…» con 0 elegidos frena con «Elegí al menos un profesional.» y foco en la primera casilla (fichas y archivos). El foco se prueba a mano (CZ-HCU-H4) | `[CZ-HCU5]` |
| HCR-U-FILE-H2 (BC2) | La pestaña Archivos se oculta sin `clinical.read` | `[CZ-HCU6]` |
| ZA-3 copy (BC2) | Vacío de la Actividad: «Sin movimientos que puedas ver.» | `[CZ-HCU7]` |
| HCR-R-FILE-H2 (BC2) | Lo cerró BC4: archivar no borra la fila, así que la carrera compartir ↔ borrar ya no deja un grant sin objeto | ADR-050, guard C-ARC6 |
| W3-REV-7 · ZA-7 · ZF1-H1 · INT-W2-H2 · ARC-TEAM-H2 (BC4) | Soporte ya no archiva miembros: solo lectura en todo lo archivable | `lib/support-writable.ts`, `[CZ-SEC1]`, `[CZ-SEC5]` |
| ZB-13 · AUS-U4-H3 · AUS-PORT-H4 · ZF1-5 · ZG-2 (1) (BC3) | Cargo pendiente en el Inicio del portal, aparte del estado de cuenta (sin doble conteo) | `[CZ-$9]`, `[CZ-$U1]`, `[CZ-ZA1]` |
| ZA-5 · ZF1-10 (BC3) | La pregunta de la multa suma «El copago ya está cobrado.» si el copago se cobró a mano (enmienda de C-AUS3, ADR-048) | `[CZ-$1/2/6]`, `[CZ-BK1..4]`, `[CZ-$U3]` |
| ZB-4 · ZB-22 · AUS-ZF2-H1 · ZG-2 (2) (BC3) | El turno cancelado sigue diciendo la pérdida después de recargar (`PortalBookingDetailDTO.fee`, también para el invitado) | `[CZ-$5]`, `[CZ-$10]`, `[CZ-$U2]`, `[CZ-ZA2]` |
| ZG-2 (3) · ZB-24 (BC3) | WhatsApp con formato «+54 9 11 2222-3333» (`lib/phone-format.ts`) | `[CZ-$3/4]` |
| ZG-2 (4) (BC3) | El chip «Por cobrar» de la lista de /sala cuenta también los cargos, como `cashWithFees` | `[CZ-$U5]` |
| INT-W1-H4 (BC3) | Mutaciones de control de AUS-MAIL / AUS-4BK: 19/20, 24/24 y las de integración muertas; las que sobreviven son equivalentes (CZ-T-H2) | `[CZ-T1..14]` |
| ZA-8 · ARC-SVC-H2 (BC4) | Servicio archivado solo para reprogramar | `[CZ-BK5..8]` |
| ARC-BK-H5 (BC4) | Archivar un turno futuro avisa como cancelar: push con VAPID o mail | `lib/patient-push-events-internal.ts:645-728` |
| INT-W2-H1 (BC4) | El copy de «Import deshecho» ya no dice que ocupa el DNI (se corrigió en el cierre de BC4, `85c1088`) | `lib/patient-import/copy.ts:291-293` |
| §H-1 · §H-2 (BC3) · ZA-2 · REP-PERF-1 (BC1) · W0-REV-1 (BC2) | M33b | `[CZ-MIG1..9]` |
| F2R-1 (F2) | Pasa a QA: pasar a la OS y después cambiar a Particular → el turno queda «Por cobrar» | [QA «CZ»](QA.md) ítem 15 |

<a id="cz-decisiones"></a>**Decisiones de Martin (15-nov, después de Z).** Contestó W1-REV-2/3 («Consultas extra: ok»), CZ-SEC-H1
(«Soporte: ok»), CZ-BK-H2 («Perfecto») y ZG-1 («lo aceptamos»). CZ-MIG-H1 y CZ-$U-H2 no los nombró: rige su regla del
15-nov (lo que no menciona se acepta con la recomendación). **Todas quedan con la recomendación.** Solo CZ-BK-H2 cambió
código: la pista ahora es «Este servicio está archivado: no se pueden dar turnos nuevos.»

| ID | Pregunta | Default aplicado | Decisión |
|---|---|---|---|
| W1-REV-2 · CZ-HC-H1 | El contrato pedía +0 para «Pendiente de confirmar» en la tarjeta del plan: `getPlanDetail` / `getPatientPlans` suman **+1 sentencia** solo si quien mira es del equipo y hay una sesión de suplente candidata (nunca por plan ni por sesión; `[CZ-HC6]`, `[HCR-R-PLAN6]` a `+1 +1`) | +1 condicional | **Aceptado.** El +0 estricto mete los grants PLAN/CUSTODY ajenos en `loadClinicalScope` y suma un subquery a toda carga de scope |
| W1-REV-3 · CZ-BK-H3 | `suggestNextFreeSlot` con `excludeBookingId` suma +1 sentencia siempre, no solo con servicio archivado (solo en el aviso de conflicto de una edición) | Así | **Aceptado.** Si molesta, +0 en CF6 leyendo `archivedAt` en la fase 1 del loader |
| CZ-SEC-H1 | La decisión 11 dice «soporte en solo lectura en todo»; el contrato sacó solo `#archiveMember`. Soporte sigue escribiendo la configuración de la allowlist de BO2 (obras sociales, servicios, sedes y salas, horarios, datos del consultorio, invitaciones, rol, suspender, reset de contraseña) | Se aplicó lo aprobado; la allowlist de BO2 queda | **Queda para el push** (es la ayuda de configuración a pedido del Titular, con audit y sin HC ni plata). Si «en todo» es literal, vaciarla en CF6 |
| CZ-BK-H2 | La pista «Este servicio está archivado: solo se puede reprogramar este turno.» sale en el modal de **alta** (solo si el servicio se archiva con el modal abierto), donde no hay turno que reprogramar | El literal del contrato | **Cambiada** a «Este servicio está archivado: no se pueden dar turnos nuevos.» (1 string, sin bundle; `components/agenda/booking-modal/index.tsx`) |
| CZ-MIG-H1 · W0-REV-3 | El turnero no muestra el copy del staff ante el P0001 de M33b: muestra el genérico «No pudimos registrar la reserva…» | Genérico (sin oráculo de DNI; solo se llega en una carrera, porque el turnero reactiva la ficha antes) | **Se mantiene el genérico** |
| ZG-1 | `/reportes` mide 141,1 kB contra la meta de 141 (C-REP7). CZ no toca Reportes: el +0,1 es del runtime compartido y sube todas las rutas | Sin recorte | **Aceptado** (anotado en ADR-049 que la meta es sobre la base compartida de BC4). Si se quiere, recortar 0,1 kB del runtime en CF6 |
| CZ-$U-H2 | Después de recargar, el turno cancelado dice lo que se debe, no cuánto de la seña quedó retenido | Solo lo que se debe | **Aceptado.** Si se quiere, sumar el campo al DTO en CF6 |

<a id="cz-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 abierto · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| CZ-MIG-H1 · W0-REV-3 | media | `lib/public-booking.ts:1153-1161` | 🟡 | Arriba: se mantiene el genérico |
| CZ-MIG-H2 · W0-REV-4 · CZ-BK-H4 | baja | `lib/bookings.ts` (catch de alta, edición y lote) | 🟢 CZ-BK | Respaldo del P0001 en los catch del staff (hoy inalcanzable: la app relee la ficha `FOR KEY SHARE` antes) |
| CZ-MIG-H3 · W0-REV-2 | baja | copy de BC1 | 🟢 W0 | El copy nuevo reemplazó al de BC1 en 3 fijaciones y 2 comentarios de `hero.tsx` |
| CZ-MIG-H4 · W0-REV-5 · W0-REV-6 | media | 5 tests de integración | 🟢 W0 · 🟡 | Ajustados sin bajar lo que prueban. El filtro por autor del scope quedó sin test directo (ya no se llega a ese estado); el DISABLE comiteado de `[IMP-UNDO13]` lo vigila `post.M33b.triggers` |
| CZ-MIG-H5 | baja | `lib/plans-engine-internal.ts:207-270` | 🟢 CF6a (CZP-PLAN) | Un plan **sin turnos** para un «Import deshecho» todavía se crea (con turnos, M33b lo rechaza, `[CZ-MIG8]`). No es plata ni HC. Cerrado: `createPlanInTx` rechaza a todo archivado ([Ronda CF6a](#ronda-cf6a), `[CF6-CZP-PLAN1..6]`, `[CZ-MIG8]` con el caso sin turnos) |
| CZ-MIG-H6 | baja | `schema.prisma` | 🟢 | `@@index` del índice nuevo, así `migrate diff` no lo propone borrar |
| CZ-MIG-H7 · H9 | info | migración, `[CZ-MIG6]` | ⚪ | SQL literal envuelto en `BEGIN` / `lock_timeout` / `COMMIT`; «re-aplicar es no-op» probado en la base, no con el CLI pelado (lee `.env`) |
| CZ-MIG-H8 · W0-REV-1 | info | RUNBOOK | 🟢 DOC | Estado, orden y tabla de migraciones al día; el paso 6 de «M33b en prod» corregido (el turnero reactiva la ficha) |
| W0-REV-7 · W0-REV-8 | info | `importUndoneDbRejection`, `m33bBookingTriggersCheck` | ⚪ | Probado con el error real de Prisma; el precheck descuenta los triggers de M30/M33 si van en el mismo deploy |
| CZ-SEC-H1 | media | `lib/support-writable.ts:37-79` | 🟡 | Arriba: la allowlist de BO2 queda |
| CZ-SEC-H2 | baja | AuditEvent `patientFile.download` viejos | ⚪ | Siguen con el nombre (el audit no se reescribe); solo los ve quien ve el archivo |
| CZ-SEC-H3 | info | `[HCR-V14]` | 🟢 W1-REV | Las 4 aserciones de `listPatientShares` salieron; la cobertura sigue en `[HCR-G*]` y `[HCR-R-PAT6]` |
| CZ-HC-H1 · W1-REV-2 | media | `lib/plans-read*.ts` | 🟡 | Arriba: +1 condicional aceptado |
| CZ-HC-H2 · H3 · CZ-HCU-H3 | media / baja | `lib/patient-profile-loader.ts`, `PLAN_READ_SELECT` | 🟢 INT-W1 | Handoffs aplicados: la tarjeta del perfil y `getPatientPlans` dan lo mismo |
| CZ-HC-H4 · H5 · H6 | info | resumen de la HC, criterio compartido, fixtures | ⚪ | Sin raíces visibles el resumen ahora devuelve fila; la timeline sigue marcando «Pendiente de confirmar» a lectores no-equipo (como en BC2) |
| CZ-$-H1 | info | `PortalBookingFee` | 🟡 | Suma `owedCents` al literal (4 claves, sin PHI) |
| CZ-$-H2 · H3 | info | `bookingFeesInTx`, Inicio del portal | ⚪ | $X = `LEAST(Σ reintegrado, depositAppliedCents)` (+0); Inicio +1 sentencia, detalle +1 solo con turno cerrado |
| CZ-$-H4 | baja | `lib/phone-format.ts` | 🟡 | Áreas de 4 dígitos con prefijo de 3 se agrupan como de 3 (solo cosmético) |
| CZ-$-H5 · CZ-HC-H6 | info | `tsc` cruzado entre sesiones | 🟢 INT-W1 | — |
| CZ-HCU-H1 | baja | `batch-panels.tsx:121` | 🟢 INT-W1 | «Importado» con `commonSaved` (sin la acción) |
| CZ-HCU-H2 | info | AUDIT W3-REV-6 | 🟢 DOC | Fila de BC2 cerrada |
| CZ-HCU-H4 | info | foco de W3-REV-5 | ⚪ QA | Efecto de DOM: va al [QA «CZ»](QA.md) |
| CZ-$U-H1 | info | `matchesDeskFilter` | 🟡 | El 3.er parámetro es opcional: una cara que no lo pase cuenta solo copago |
| CZ-$U-H2 | info | turno cancelado tras recargar | 🟡 | Arriba |
| CZ-$U-H3 | info | sección del cargo | 🟡 | Con la seña reintegrada, la línea reemplaza a «Se descontó la seña…» |
| CZ-BK-H1 | info | `listAvailableSlots` | 🟡 | `bookingId` listo en el server; ninguna cara del staff lo manda hoy (la reprogramación del drawer va sin grilla y su «próximo libre» sí lo pasa) |
| CZ-BK-H2 | baja | `ARCHIVED_SERVICE_HINT` | 🟢 | Arriba: copy cambiado |
| CZ-BK-H3 · W1-REV-3 | info | sentencias | 🟡 | Arriba: aceptado |
| CZ-BK-H5 · INT-W1-H6 | info | `ListSlotsQueryCz` | 🟡 | `.extend` local del zod; moverlo es opcional |
| CZ-EXP-H1 · W1-REV-4 | media | `/suspendido` | 🟡 | El código se pide en línea (`TwoFactorChallenge` con `next/dynamic`): C-F7 prohíbe `Modal` en superficies públicas. La barrera es la ruta |
| CZ-EXP-H2 | baja | `step-up-modal.tsx` | 🟢 INT-W1 | El modal repite el porqué (`stepUpReason`, `[CZ-EXP-U7]`) |
| CZ-EXP-H3 · W1-REV-5 | info | mocks de `requireStepUp` | 🟢 | No tapan el símbolo bajo test; el corte real lo prueba `cz-exp` con la cookie firmada |
| CZ-EXP-H4 | info | Titular sin 2FA | ⚪ QA · TMP | No puede exportar (tampoco desde `/suspendido`) hasta activarla en `/cuenta/seguridad`. Va al mensaje a TMP |
| CZ-T-H1 | info | `[CZ-T14]` | ⚪ | S20 fija las dos barreras (coherente y con drift simulado) |
| CZ-T-H2 | baja | `lib/booking-insurer-paid.ts` (`updateMany` del confirmar) | 🟡 defensa intencional | Las precondiciones del CAS (S3/S4/S25) son inobservables con el `FOR UPDATE`: hoy son cinturón. **No se borran**: si alguien saca el lock, son lo que queda |
| CZ-T-H3 | info | proceso | 🟢 | Un SIGKILL dejó aplicada una mutación en lib; la revirtió el orquestador. Lección en TESTING |
| W1-REV-1 | baja | `[CZ-$8]` | 🟢 W1-REV | Intermitente por reloj del host contra el del contenedor: el helper pone el reintegro en `now() + 1 s` |
| W1-REV-6 | info | revisión | ⚪ | Sin hallazgos en PHI, `tenantId`, doble conteo, step-up, borrados y bundle |
| INT-W1-H1 | alta | `export-download.tsx` | 🟢 INT-W1 · ZG | La action del export se alcanzaba solo por `import()`: Next 14.2 no la registra en el manifest y **en prod el botón «Descargar export» habría dado «Failed to find Server Action»**, en Configuración y en `/suspendido`. Import estático + `import()` adentro de la action; `check:actions` en ZG la encontró en el manifest |
| INT-W1-H2 | media | `lib/public-booking.ts` | 🟢 INT-W1 | Regresión de W0: el import de `bookings-core` arrastraba `react.cache` y 2 suites render no colectaban (W0 se commiteó sin la unit completa). Hoja `lib/booking-import-undone.ts` |
| INT-W1-H3 | baja | `cf4-webhook-late.test.ts` | 🟢 INT-W1 | `nextSlot()` caía domingo; ahora salta el fin de semana |
| INT-W1-H4 | baja | `[CF5-MIG3]` | ⚪ | Intermitente de reloj (~12 ms); ZG no lo vio |
| INT-W1-H5 | info | tests | 🟢 | Ajustados por comportamiento decidido, con su ID |
| ZA-1 | baja | trigger de M33b; `lib/bookings-core.ts:2112-2119` | 🟢 CF6a (M36 + CZP-BK) | La **reactivación** de un turno (cancelado → activo) de un «Import deshecho» no se mira: solo si el deshacer lo cerró en una carrera (`[IMP-UNDO13]`). CF6: trigger con `UPDATE OF "status"` (migración nueva) o releer el motivo con `FOR KEY SHARE` |
| ZA-2 | info | `copagoCollectedByHand` | ⚪ | No excluye el `Payment` legado PAID (Caja sí): diría «El copago ya está cobrado.», que es cierto. No cambia plata |
| ZA-3 | info | Inicio vs Pagos | ⚪ | Con más de 20 cargos pendientes los números difieren (Pagos lista 20) |
| ZA-4 | info | `SUPERADMIN_2FA_BYPASS` | ⚪ | Un superadmin que además es Titular exporta sin código mientras dure el bypass de HF-3 (anotado en SECURITY) |
| ZG-1 | baja | `/reportes` | 🟡 | Arriba: aceptado |
| CZ-SA | baja | `lib/onboarding-logic.ts` (`decideAppGate`), `app/(app)/layout.tsx`, `app/onboarding/page.tsx`, `components/onboarding/onboarding-shell.tsx` | 🟢 | Pedido de Martin (15-nov): el superadmin abría la PWA (`start_url: /dashboard`) y caía en el alta del consultorio, sin barra de direcciones para salir. Ahora el gate manda al superadmin sin consultorio usable a `/plataforma` (después del bloqueo y de la 2FA), y el alta muestra «Ir a Plataforma» si la sesión es de un superadmin. `[CZ-SA1..3]` en `tests/unit/onboarding-logic.test.ts`; el test «sin bucle» suma la dimensión `platformAdmin` |
| ZG-2 | baja | `[IMP-E2E-1]` | 🟢 ZG | Strict mode: el `commonHint` nuevo nombra «Un profesional»; selectores anclados (`[CZ-ZG1]`) |
| ZG-3 | baja | `[IMP-E2E-4/8]` | 🟡 CF6a | 1 de 4: el modal pierde el paciente tras el deshacer en otra pestaña (hipótesis: refresh del bootstrap). CF6a (C-CZP5) le puso un discriminador («armado» / «tras el deshacer») y el gate de CF6a lo corrió 4 veces: 9/9 las 4. Si vuelve, el mensaje dice cuándo se perdió |
| ZG-4 | baja | `[HCR-E2E5]` | 🔵 CF6a ZG-4/ZG-5 | 1 de 4: `expectNoLeak` con la máquina cargada; no es una fuga. CF6a (C-CZP6) le sumó la espera de la action y `HCR_LEAK_GUARD_MS`; sigue intermitente y la causa es del harness (ZG-5 de CF6a) |
| ZG-5 | info | rol app | ⚪ | 2 cortes de conexión al Docker; re-corridos verdes |

**Para CF6:** ZA-1 y CZ-MIG-H5 ✅ en CF6a; ZG-3 sin reproducirse en CF6a y ZG-4 sigue intermitente (ver
[Ronda CF6a](#ronda-cf6a), ZG-4/ZG-5). CZ-SEC-H1, ZG-1 y CZ-$U-H2 quedaron aceptados el 15-nov: solo vuelven si Martin lo
pide.

### <a id="ronda-cf6a"></a>Ronda CF6a (17-nov): ejercicios por profesional, guardas, pendientes de CZ, «Restaurar miembro», historial de la multa y cargos por profesional (M36 + M37, ADR-053)

Primera tanda de CF6 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §36, resumen en el §36 del plan
maestro; diseño en `wip-20/cf6-design-a.md` §A.1-A.8 y `wip-20/cf6-design-psm.md` §B.7). El detalle sesión por sesión
está en `wip-20/cf6a-hallazgos.md` y `wip-20/cf6a-handoffs.md`. Los `W*-REV`, `INT-W*`, `ZA/ZB/ZF1/ZF2/ZG/DOC` de esta
ronda son **de CF6a**: no son los de BC1-BC4, F1, PP, CZ ni de las otras tandas de CF6.

En `develop`, **sin push**:
- `24167af` (Paso 0: precheck con M25…M33b aplicadas y docs de estado)
- `45e9353` (W0a, GD-MIG = **M36** `cf6_guardas`)
- `13276e4` (W0b, EJP-MIG = **M37** `cf6_ejercicios_autor`)
- `4aaee8b` (W1: CZP-E2E, CZP-BK, EJP-G, CZP-PLAN, EJP-K, RM-S, MH-S, EJP-T)
- `dc6f07a` (W2: EJP-ARC, EJP-IMG, EJP-USE, EJP-EX, EJP-EXP, RM-U, EJP-TPL, RC-S)
- `d0317bd` (W3: EJP-U1, EJP-U2, EJP-U3, REPM, RC-U, MH-U)
- `05884eb` (W4: EJP-E2E, MHRC-E2E, EJP-PERF)
- Z (ZA, ZB, ZF1, ZF2, ZG y DOC) sin commit al escribir esto.

M36 y M37 están aplicadas solo en el Docker local (65 migraciones) y salen con el **push único de CF6** al final de
CF6c, en orden M36 → M37 → M38 → M39 ([RUNBOOK «M36 en prod» y «M37 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en
ARCHITECTURE «CF6a» (ADR-053 y las enmiendas de ADR-048/049/050); QA en [QA «CF6a»](QA.md).

**Gate ZG (17-nov) ✅.** HEAD `05884eb` + el árbol de ZF1/ZF2 + 3 arreglos de test de ZG, en serie, un comando pesado por
vez. Build y E2E en copia aislada (sin `.env*`, verificado con `find`; `node_modules` con `cp -cR`; los dos locks). La
máquina estaba cargada (otro proyecto corría 3 `tsc`, load ~10).
- `tsc` 0, `guard:isolation` 0, `next lint` 0 errores (3 warnings viejos), `check:actions` OK (541 ids del cliente, todos
  en el manifest de 555).
- Unit: 840 archivos, 12.599 en UTC; 12.598 + 1 skip en AR.
- Integración: app 6.158 + 27 skip (484 archivos), owner 6.102 + 83 skip, service 6.156 + 2 rojos por carga (38 min contra
  10,5 del rol app: ZG-1 y ZG-2; re-corridos 3 veces, 18/18).
- `migrate deploy` / `status`: 65, al día. `--post` local: **152 PASS · 0 WARN · 0 FAIL · 3 SKIP** (M37: 74 TENANT, 0
  AUTHOR). `migrate diff`: 38 sentencias, el drift aceptado de siempre (37 FKs compuestas + el DEFERRABLE de M31), nada de
  M36 ni M37 (ZG-6).
- `perf:bundle` 0: `/agenda` **179,9**/180 (ZG-7) · `/pacientes/[id]` 176,1 · `/planes` 167,6 · `/biblioteca` 154,2 (+1,3 %)
  · `/biblioteca/[slug]` 143 · `/configuracion` 146,3 · `/reportes` 141,1 (sigue la decisión ZG-1 de CZ) · portal máx.
  115,7/125 · `/tv` 117,3/125.
- E2E completa (4 proyectos): 303 ✓ · 9 skip · 2 ✗ (`[CF6-EJP-E2E4]`, ZG-3, arreglado; `[HCR-E2E5]`, ZG-4). Re-corridas:
  `ej-ejercicios` + `cf6-mh-rc` 23/23 con `[CF6-EJP-E2E1b]` sin `fixme`; `imp-importar` ×4: 9/9 las 4.
- `tests/perf` (7 archivos, `PERF_OUT_DIR` en el scratchpad): 76 verdes; `compare.ts` sin regresiones (91 escenarios, 61
  nuevos); `agendaPayloadBytes` 327.633 / 400.000.

<a id="cf6a-decisiones"></a>**Lo que decide Martin** (con recomendación; si no contesta, queda la recomendación).

| ID | Pregunta | Recomendación |
|---|---|---|
| ZG-5 · ZG-4 ✅ CF6d (QF-HCR) | El harness de HCR (`tests/e2e/support/hcr.ts`, `watchLeaks`) da por «inspeccionada y limpia» una respuesta cuyo cuerpo Chromium no pudo leer: en una corrida fueron 328 (casi todos los RSC, las actions y 5 documentos de `/pacientes/<id>`). O sea, el chequeo de bodies de C-HCR3 casi no mira RSC ni actions (los de DOM y pantalla sí corren). Cuando la lectura cuelga, `[HCR-E2E5]` cae (2 de 4) | **No bloquear el push de CF6** (es del harness de BC2/CZ, no de código de CF6a). Sigue abierto después de CF6b (el gate de CF6b no lo vio caer). Ítem aparte: una lectura fallida cuenta como «sin inspeccionar», y los bodies se capturan con `ctx.route` del mismo origen + `route.fetch` + `fulfill` |
| ZB-4 · EJP-U2-D1 ✅ CF6d (QF-UIX, «Creado por X») | Un «Solo yo» de un colega (solo lo ven Titular y Co-titular) muestra dos chips: «Del consultorio» + «Privado de X», que se leen como contradictorios (a 390, con «Maniobra» y «2 fotos», son 4) | **Un solo chip «Privado de X»** (enmienda de C-EJP13; un cambio en `exerciseOwnershipChips` y sus tests). Si prefiere el literal, queda como está |
| ZB-12 ✅ CF6d (QF-UIX) | «Vuelve si lo restauran ahí o desde acá» (confirmación de archivar un miembro en Plataforma) mezcla sujetos y perdió «o si lo invitás de nuevo», que sigue siendo cierto | **«… Vuelve si lo restauran ahí, si lo restaurás desde acá o si lo invitás de nuevo. …»** (enmienda de C-RM5, 1 string). Si no se quiere tocar el contrato, queda |
| ZA-2 ✅ CF6d (QF-LK, repro + arreglo) | El `FOR SHARE` de C-CZP4 abre dos ciclos de locks raros (alta de plan contra el primer turno de un importado común, o contra el turnero con consentimiento de WhatsApp, mismo paciente y profesional/día a la vez) → 40P01; `createPlan` reintenta, `createBooking` y el turnero muestran el error genérico. Sin datos corruptos, deducido por lectura | **Aceptado como está** para el push; CF6b no lo empeora (P0B-H17) y sigue en backlog (partir la primitiva en advisory + `FOR KEY SHARE`, +1 sentencia, con un test de concurrencia que lo reproduzca primero) |
| P0-DOC2-H1 | El bucket `exercise-media` de prod solo acepta JPEG/PNG de ≤ 2 MB: la media del catálogo de Plataforma (video, GIF, WebP, hasta 50 MB) no sube | **Ampliarlo en la consola** (7 tipos, 50 MB), sin código ([EXTERNAL-CONFIG §0.21](EXTERNAL-CONFIG.md#f1)) |
| P0-PRE-H4 | Con el `PATH` por defecto, `pg_dump` es la 14 y el `--pre` da FAIL en `pre.pgdump.version` (prod es 16/17) | Antes del backup de la ventana de CF6: `export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"` |

**Decidido por Martin el 18-nov** (se ejecuta en CF6d, plan §37.2): **ZG-5** se arregla ahora (harness de HCR: lectura
fallida = sin inspeccionar; bodies con `route.fetch`); **ZB-4** un solo chip **«Creado por X»** (sin «privado»; cambia el
literal de C-EJP13); **ZB-12** texto completo; **ZA-2** se arregla ahora con esfuerzo alto y repro primero (los planes
todavía no se usan en prod); **P0-DOC2-H1** y **P0-PRE-H4**: los hace Martin en la consola antes del push.

<a id="cf6a-cierres"></a>**Cierres de filas de rondas anteriores.**

| ID (ronda) | Qué cerró | Evidencia |
|---|---|---|
| ZA-1 (CZ) | Reabrir un turno CANCELLED / NO_SHOW de un «Import deshecho» se rechaza en la base (M36, cuarto trigger de `Booking`) y, al reactivar un CANCELLED, la app lo rechaza antes de escribir (0 sentencias); «Deshacer Ausente» da copy, no 500 | `Booking_reject_import_undone_reopen`, `lib/bookings-core.ts` (`lockAgendaKeysReadingImportUndone`), `[CF6-GD-MIG3]`, `[CF6-CZP-BK1..5]` |
| CZ-MIG-H5 (CZ) | Plan nuevo para un paciente archivado (a mano o «Import deshecho»), con o sin turnos, desde Planes o Diagnóstico → rechazo con copy | `lib/plan-lock.ts` (`lockPlanPatientReadingArchive`), `[CF6-CZP-PLAN1..6]`, `[CZ-MIG8]` |
| ZG-3 (CZ) | `[IMP-E2E-4/8]` con discriminador; 4 de 4 verdes en el gate de CF6a | C-CZP5, `tests/e2e/imp-importar.spec.ts` |
| D-ARC-20 · §H-2 (BC4) | `PatientFile_no_hard_delete` en M36 | `[CF6-GD-MIG4]`, `post.M27.noHardDelete` acumulado |
| ARC-TEAM-H7 (BC4) | «Restaurar miembro» en Plataforma | `[CF6-RM-S1..9]`, `[CF6-RM-U1..5]` |
| ARC-K-H3 (BC4) | Restaurar un ejercicio propio: solo el autor (Titular y Co-titular, si el autor ya no está) | `[CF6-EJP-ARC1..4]`, `[CF6-INT3-ARC1]` |
| AUS-U3-H4 · REP+U-H4 (BC3) | Historial de la multa («Ver cambios») y cargos por profesional en Reportes | `[CF6-MH-S1..4]`, `[CF6-MH-U1..3]`, `[CF6-RC-S1..5]`, `[CF6-RC-U1..3]`, `[CF6-MHRC-E2E1..3]` |
| F1 «ejercicios por profesional» (CZ, excepción) | «Solo yo» / «Todo el consultorio» (M37, ADR-053) | `[CF6-EJP-*]` |

<a id="cf6a-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 backlog · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| P0-DOC3-H1..H3 · P0-DOC1-H3/H4 · P0-REV-1..3 | baja | docs de estado | 🟢 Paso 0 / DOC | Sellos «en prod desde el 16-nov» con la fecha real de cada tanda; filas #38..#48 del RUNBOOK en «✅ en prod»; EXTERNAL-CONFIG §0.21 sin `pre.M31.storage`; «§36 del plan maestro» ya existe |
| P0-DOC1-H1 | info | ROADMAP «Lo que sigue» | 🔵 Martin | Pendientes del push del 16-nov (humo de QA «CZ», P6, `git push origin develop`): sale del brief, no de un registro de Martin |
| P0-DOC1-H2 | baja | «Estado de ejecución» | 🟢 DOC | Suma las líneas de CZ y CF6a |
| P0-DOC2-H1 | media | bucket `exercise-media` | 🔵 consola (decidido 18-nov: Martin lo amplía antes del push) | Arriba |
| P0-DOC2-H2 | baja | precheck | 🟢 P0-REV | `exercise-media` volvió a `BUCKETS` (existe y es privado); MIME y límite, a mano |
| P0-DOC2-H3 | info | rama | 🟢 | Se trabajó en `develop` (la rama `dev-cf6` no existe); el RUNBOOK dice `develop` |
| P0-DOC2-H4 · P0-PRE-H1..H3 · P0-MIGT-H1..H4 · P0-REV-4 | info | precheck y tests de migración | ⚪ | Helpers `pre` que siguen probados con ROLLBACK, cobertura podada a propósito (los únicos y guards de M30..M35 ya están en prod), backfills sellados con `BACKFILL_SEAL` |
| P0-PRE-H4 | baja | `pg_dump` 14 en el `PATH` | 🔵 ambiente (decidido 18-nov: Martin, antes del push) | Arriba |
| P0-PRE-H5 · P0-MIGT-H5 · P0-REV-5 | baja | títulos de gates y de `it` | 🟡 | Cosméticos; se dejaron para no cambiar IDs citados |
| P0-REV-6 | baja | `scripts/diagnose-email.ts:109` | 🔴 backlog | `tsc -p tsconfig.scripts.json` da 1 error (faltan 8 `EmailKind`); viene de antes de CF6 |
| GD-MIG-H1 · W0a-REV-1 · EJP-MIG-H1 · W0b-REV-1 | media | `aus-mig`, `plans-m1-backfill`, `cf6-gd-mig` | 🟢 INT-W0a/W0b | Aserciones que M36 / M37 daban vuelta (cuarto trigger, segunda pendiente); `cf6-gd-mig` deriva la lista de `PENDING_MIGRATIONS` (no vuelve a caer con M38/M39) |
| GD-MIG-H2 · CZP-BK-H1 | info | `sessions.ts`, `plans-move-internal.ts` | 🟢 | El «no verificado» de §A.8: ninguno manda `status`; el trigger de M36 no dispara ahí (ZA lo re-confirmó) |
| GD-MIG-H3 · W0a-REV-2 · EJP-MIG-H2 · W0b-REV-2 | baja | `[CF6-GD-MIG1]`, `[CF6-EJP-MIG1]` | 🟡 | Las cadenas prohibidas se buscan sin comentarios (la cabecera literal dice «ningún DROP»); el bloque `BEGIN…COMMIT` se compara byte a byte |
| GD-MIG-H4..H6 · EJP-MIG-H3..H6 · W0a-REV-3/4 · W0b-REV-3 | info / baja | precheck de M36/M37 | 🟡 | `PENDING_MIGRATIONS` con `as const satisfies`; `pre.M36.undoneOpen` cuenta PENDING/CONFIRMED (WARN, nunca FAIL); `pre.M37.authors` informativo (solo números); `post.M37.checks` exige EXACTAMENTE 2 CHECK en `Exercise` (una migración futura que sume uno lo acumula); sin caso negativo de `pre.M36.targets` ni del PASS de `pre.M37.lastMigration` con las dos juntas (correcto por inspección) |
| GD-MIG-H7 · W0a-REV-5 · EJP-MIG-H7 | baja | RUNBOOK, ROADMAP | 🟢 DOC | Estado vivo al día |
| GD-MIG-H8 · EJP-MIG-H8 | info | sha256 / md5 | ⚪ | M36 `0f419e88…`, función `a0c88e30…`; M37 `0ca37a6c…` (RUNBOOK) |
| CZP-E2E-H1 | info | `[IMP-E2E-4/8]` | 🟡 | Discriminador «armado» / «tras el deshacer»; 4/4 verdes en ZG (ZG-3 de CZ) |
| CZP-E2E-H2..H4 | info / baja | `support/hcr.ts`, `[HCR-E2E5]` | 🟢 | `HCR_LEAK_GUARD_MS` con `throw` si no es numérico; espera de la action de custodia (ZG la cambió, ZG-4) |
| CZP-BK-H2/H3 | info | `cf6-czp-bk` | ⚪ | La suite distingue «rechaza la app» de «rechaza el trigger» por la sentencia que falla; `[CF6-CZP-BK2]` fija 25 sentencias medidas |
| CZP-PLAN-H1 · W1-REV-1 | alta → aceptado | `lib/plan-lock.ts:83` | 🟡 | `FOR SHARE` en vez del `FOR KEY SHARE` literal de C-CZP4 (con KEY SHARE el plan se creaba para un archivado en la carrera, `[CF6-CZP-PLAN5]`). Enmienda de C-CZP4 en ARCHITECTURE «CF6a» |
| ZA-2 | baja | `lib/plan-lock.ts` | 🟢 CF6d QF-LK | Ciclos del `FOR SHARE`: reproducidos con dos conexiones y cerrados partiendo la primitiva (advisory + `FOR KEY SHARE`, 2 sentencias; `[CF6D-LK1..4]`) |
| CZP-PLAN-D1 · W1-REV-8 | info | `plans-engine-internal.ts` | 🟡 | El rechazo va después de la idempotencia (un reintento de un plan ya creado no se contradice) |
| CZP-PLAN-H2 | info | suites de planes | 🟢 | Ninguna crea planes para archivados (24 archivos + 15 fuera del patrón) |
| CZP-PLAN-H3 | media | generar, re-planificar, agregar sesiones, mover, adoptar | 🔴 backlog | C-CZP4 cubre solo el plan **nuevo**; «agregar sesiones» sin turno a un archivado sigue pasando (en la práctica el archivado a mano cierra sus planes) |
| EJP-K-D1 · W1-REV-3 | baja | `exerciseViewerOf` | 🟡 | `userId` solo si el rol crea (enmienda de C-EJP1) |
| EJP-K-H1 · RM-S-H1 · W1-REV-7 | baja | tipos opcionales | 🟢 INT-W2/W3 | Requeridos con sus fixtures (`ExerciseRow`, `PlatformTenantTeam.archived`, `privateOf`, `feesCollectedCents`, `byPractitioner`, `ExerciseEditorExercise`) |
| EJP-K-H2 · W1-REV-2 | media | `lib/diagnosis.ts` | 🟢 INT-W1 | Clave de `diagnosis:catalog` con `viewerKey` y guard `[CF6-EJP-G4b]` |
| EJP-K-H3 · EJP-T-H1 | media | W1 sin W2 | 🟢 | W1 no salía sola: el push es único |
| EJP-K-H4..H6 · EJP-G-H1/H5 · EJP-T-H2..H5 | info | `plan-gating`, guard, suites `it.fails` | ⚪ | `plan-gating` importa `lib/authz` (mockear `react.cache`); 7 guardas como `it` y 17 `it.fails` dados vuelta en W2 (no queda ningún `it.fails` de CF6a) |
| EJP-G-H2/H3 | media | guard C-EJP12 | 🟢 INT-W2 | Fila de C-EJP8 en la allowlist; el `notFound` de B lo prueban `[CF6-EJP-EX*]` |
| EJP-G-H4 | baja | guard C-EJP12 | 🟡 | Residuales que el guard no ve (`where` en variable, delegado en variable, `select` en constante): los revisó ZA con grep y centinela |
| RM-S-H2..H5 · RM-U-H3/H4 | info / baja | `platform-team*` | 🟡 | Espejo exacto del cupo; tope de 200 archivadas en Plataforma (Configuración pagina); copy de CAS y de no encontrada como en Archivados |
| W1-REV-5 · RM-S-H4 | baja | `platformRestoreMember` | 🟢 RM-U | 23514 / P2002 mapeados con `mapRestoreConflict` (`[CF6-RM-U5]`) |
| RM-U-H1 | info | «Archivado el … por …» | 🟡 | Con el año siempre (`formatARDate`), no el `archivedByLine` de Configuración |
| RM-U-H2 | baja | `mapRestoreConflict` | 🔴 backlog | Un P2002 con un target ajeno a C-ARC5 se re-tira (500), igual que en Configuración; si se quiere copy, va en `restoreConflictCopy` para los dos lados |
| MH-S-H1 · W1-REV-4 | baja | `absence-fee-history-internal.ts` | 🟡 | «Últimas 30» por alcance (enmienda de C-MH1) |
| MH-S-H2..H4 | info | historial de la multa | 🟢 MH-U | «Soporte» = no miembro; «Vigente» por `rulingId`; duración cero marcada |
| MH-S-H5 | info | cobertura | ⚪ | Sin sesión de soporte real en `cf6-mh` (no hay fixture); mismo camino que el Titular |
| INT-W1-H1 | media | `pl-ownership-guard` | 🟢 INT-W1 | `roleCreates` delega en `canEditOwnExercises` (la unit completa no se había corrido) |
| INT-W1-H2 · EJP-TPL-H5 | baja | `[SV06b]`, `[CF6-EJP-ENT2]` | ⚪ intermitente | Una vez cada uno bajo carga; ZG no los vio |
| EJP-ARC-H1 · W2-REV-3 (b) · EJP-PERF-1 (b) | baja | `own-exercise.ts:61` | 🟡 medido | Archivados `all` = 1 + 1 con filas de otro autor (enmienda de C-ARC1, `[CF6-EJP-PERF3]`) |
| EJP-ARC-H2/H3 · EJP-ARC-D1 | info | `own-exercise.ts`, guard G5 | 🟡 | Lectura previa + CAS; sin autor que administre, `forbidden` |
| EJP-IMG-D1 | info | fotos | 🟡 | Sin oráculo: la misma respuesta que un id inexistente en esa action |
| EJP-IMG-D2 · W2-REV-7 | media | fotos de un propio sin autor | 🟡 → QA y mensaje a TMP | Un Profesional ya no carga fotos a un propio **sin autor** (el Titular sí): cambia lo que pasa en prod |
| EJP-IMG-D3 · EJP-IMG-H1 | info | sentencias, borrar foto | 🟡 | +1/+2 solo para Titular/Co-titular sobre otro autor; borrar decide en la tx de lectura (Storage primero, como F1) |
| EJP-USE-D1 · EJP-USE-H1 | info | «Volver a compartir» | 🟡 | Nombra al autor también con el privado archivado; el rechazo por audiencia va después de los chequeos de acceso |
| EJP-EX-D1..D3 · EJP-EX-H1/H4 · EJP-T-D2 | info | `lib/exercises.ts` | 🟡 | `mineOnly`/`isMine` por `viewer.userId`; veredicto del Titular en la tx que escribe (las etiquetas globales de un rechazo quedan creadas, inocuo); +1 del detalle medido (`[CF6-EJP-PERF2]`); revalida la fila fresca; 23514 → `noAuthor` |
| EJP-EX-H2 · W2-REV-4 · ZA-1 | baja | `lib/diagnosis.ts` | 🟢 ZF1 | El slot `u:<colega>` de `diagnosis:catalog` seguía sirviendo hasta 1 h el ejercicio que A cerró o archivó (no solo al autor: ZA lo midió con centinela). Tag `cacheTags.exercises(tenantId)` y comentario corregido; `[CF6-ZF1-1]` y `[CF6-ZF1-2]`. Hoy sin efecto en prod (solo el seed vincula ejercicios a condiciones) |
| EJP-EX-H3 · W2-REV-2 | media | `updateOwnExercise` | 🟢 INT-W2 | Solo el autor cierra; enmienda de C-EJP5 |
| W2-REV-5 · ZA-3 | info | slug del alta | 🟡 | El sufijo `-1` confirma que el slug existe en algún lado (ya pasaba entre consultorios); sin contenido ni autor. Aceptado |
| EJP-EXP-H1..H3 | info / baja | export | 🟡 → QA | El export completo trae los «Solo yo» de todos con `audience` y `createdById` (D-CF6-A21); `[CF6-EJP-ENT2]` evita el falso verde por acceso clínico |
| EJP-TPL-H1..H4 · EJP-TPL-D1..D3 | info | plantillas | 🟡 | Archivo nuevo por el guard de realtime; huérfano, `droppedExercises` sin privados, privado archivado sin `privateOf` (enmiendas de C-EJP8); `existingExerciseIds` lo llena solo el server |
| RC-S-H1..H5 | info / baja | Reportes | 🟡 | JSON por profesional, Excel en formato largo, B20 en las filas de (a), doble barrera de alcance (enmiendas de C-RC1/C-RC4) |
| W2-REV-1 | alta (gate) | 3 suites | 🟢 INT-W2 | Rojas esperadas de la ola, con sus handoffs |
| W2-REV-6 | info | Excel de Ingresos | 🟡 → QA | «Cargos por ausencia» trae el total y las filas por profesional: sumar la columna entera cuenta dos veces |
| EJP-U1-D1/D2 · EJP-U1-H1 · ZB-2 | baja | `AudienceField` | 🟢 ZF2 | Hints finales de ZB-2; el alta y abrir no confirman; doble submit frenado con un ref |
| EJP-U2-D2 · EJP-U2-H1/H2 | info | biblioteca | 🟡 | «Mis …» solo con `canAuthor`; `?mine=1` y `?priv=1` («Del consultorio»); el detalle cambió «Propio» por los chips |
| EJP-U2-D1 · ZB-4 | baja | chips | 🟢 CF6d QF-UIX | Un solo chip «Creado por X» (`[CF6D-UIX1]`) |
| EJP-U3-D1/D2 · EJP-U3-H1 | info | plantillas | 🟡 → QA | Quitar un privado pide confirmación; aviso del prefill por autor |
| EJP-U3-H2 · ZB-5 | baja | `template-drawer.tsx` | 🟢 ZF2 | «1 ejercicio … se saca al guardar.» |
| REPM | — | `lib/saas-plans-public.ts` | 🟢 | Sin hallazgos; `[CF6-REPM1]` |
| RC-U-D1/D2 | info | Reportes | 🟡 | Aclaración bajo (a); celda vacía en (b) |
| RC-U-H1 · ZB-10 | info | 390 px | 🟢 ZF2 → QA | La celda vacía no deja el rótulo «Cargos» solo en la tarjeta apilada |
| RC-U-H2 · W3-REV-3 · ZB-9 | baja | tokens | 🟢 ZF2 | `numWrap` en el module, `--bg-panel` / `--r-sm` en la nota del detalle, `--line` y borde punteado en el historial |
| MH-U-D1..D3 | info | «Ver cambios» | 🟡 | En línea, `import()` al tocar, sin el plazo de la época |
| MH-U-H1 · EJP-PERF-3 | info | red del cliente | ⚪ QA | Que no haya pedido antes de «Ver cambios» lo fija el server (`[CF6-EJP-PERF5]`); la red del navegador, a mano |
| MH-U-H2 · ZB-8 | baja | chunk caído | 🟢 ZF2 | «Probar de nuevo» reintenta la misma carga (`[CF6-ZF2-3]`) |
| W3-REV-1 | media | editor | 🟢 INT-W3 | El Titular / Co-titular abre el «Solo yo» de un autor que ya no está (`openOnly`, `[CF6-EJP-U1-3/4]`, `[CF6-EJP-E2E4]`) |
| W3-REV-2 · W3-REV-4 | baja / info | copy, C-MH3 | 🟢 ZF2 / DOC | Hint de «Solo yo» (ZB-2); fechas con `formatDateAR` (enmienda de C-MH3) |
| W3-REV-5 | info | `[CF6-MH-U1]` | 🔴 backlog | El test es estático: no hace clic ni cuenta pedidos al reabrir. Lo cubren el QA y `[CF6-MHRC-E2E1]` (abre y cierra); un caso con jsdom queda pendiente |
| W3-REV-6 | info | `template-drawer.tsx` | 🟢 ZF2 | `remove` saca la fila del borrador actual (ref), no del capturado antes del `confirm` |
| INT-W3-D1 · ZB-3 | baja | `hintAuthorLocked` | 🟢 ZF2 | «…; después no vas a poder volver a «Solo yo».» (sin «cerrarlo») |
| `?? []` / `?? 0` de Reportes | info | `xlsx-internal.ts`, `report-logic.ts` | 🔴 backlog | Inocuos desde que los campos son requeridos; limpieza |
| EJP-PERF-1 · EJP-PERF-2 | info | perf | 🟢 DOC | Excepciones medidas y asentadas (C-EJP6 / C-ARC1); la biblioteca CLINICA cuesta 16 y la del fixture 14 por relaciones vacías, no por CF6 |
| EJP-E2E-H1 | media | `/biblioteca/[slug]` | 🟢 ZF2 | `notFound()` caía en el error boundary (React #310). Ahora la página **renderiza** `WorkspaceNotFound`; inexistente y privado idénticos (`[CF6-EJP-E2E1b]`, `[CF6-ZF2-1]`) |
| 404 en stream de `seguimiento/[sessionId]` y `planes/[discipline]` | baja | `page.tsx:42`, `page.tsx:51` | 🔴 backlog (PF) | Mismo patrón que EJP-E2E-H1; sin probar |
| EJP-E2E-H2 | info | `[EJ-E2E1]` | 🟢 | Assert «Propio» viejo de F1; W3 no corrió esa E2E |
| EJP-E2E-H3 · ZB-16 · EJP-E2E-D1 | info | biblioteca, plantillas | ⚪ QA | Tocar la tarjeta abre la vista rápida (sin chips de audiencia); editar la plantilla de un colega pide «Configuración»; «Ver ficha completa» usa «ficha» (glosario: es la clínica) → PF/MB |
| ZB-1 · ZB-6 · ZB-7 · ZB-11 · ZB-13 | baja | UI de CF6a | 🟢 ZF2 | Hint bloqueado a contraste pleno; `privateKept` sin «de un colega»; chip de la plantilla con borde; «Restaurar» de Plataforma de 44 px; aviso de no disponibles con «no se cargó» |
| ZB-12 | baja | `team-panel.tsx` | 🟢 CF6d QF-UIX | Texto completo (`[CF6D-UIX2]`) |
| ZB-14 · ZB-15 | info | chips, `clinicOwned` | 🟡 | «Del consultorio» como píldora incluye lo «Mío» (literal de C-EJP13); a un ejercicio sin autor también le dice «Quien lo creó ya no está» (en prod casi no hay) |
| ZB-17 | info | revisión | ⚪ | Literales de contrato, `formatARS`, hora AR, `useSaveAction` / `usePlatformSave` / `useConfirm` verificados |
| ZA-4 | info | `lib/booking-import-undone.ts` | 🟢 ZF1 | El texto `import-undone` lo levantan las funciones de M33b y de M36, con el mismo mapeo |
| ZG-1 | info | `[AUS-R2]`, rol service | ⚪ intermitente | Webhook 500 por una tx de 8,3 s (timeout 5 s) con la máquina cargada; CF6a no toca ese camino. TESTING «Intermitentes» |
| ZG-2 | baja | `[BO-Z B1]` | 🟢 ZG | Con carga, la transferencia perdedora sale con `ForbiddenError` antes de la tx: `Promise.allSettled` y las dos salidas; sigue afirmando un solo Titular |
| ZG-3 | baja | `[CF6-EJP-E2E4]` | 🟢 ZG | Copy viejo de `hintAuthorLocked` en el E2E (ZF2 no corrió E2E) |
| ZG-4 · ZG-5 | media | `[HCR-E2E5]`, `support/hcr.ts` | 🟢 CF6d QF-HCR | Cuerpos leídos en Node; lectura fallida = sin inspeccionar (`[CF6D-HCR1..2]`); `[HCR-E2E5]` verde 5 corridas seguidas (ZG-5 de CF6d) |
| ZG-6 | info | `migrate diff` | 🟢 DOC | 38 sentencias, todas drift aceptado; el RUNBOOK decía «exactamente 3 líneas» (era de M1) |
| ZG-7 | info | `/agenda` 179,9/180 | 🟢 CF6b | 0,1 kB de margen: CF6b midió en el gate y quedó en 179,9 (+0; ZG-1 de CF6b) |

### <a id="ronda-cf6b"></a>Ronda CF6b (18-nov): seña y multa propias del plan (M38, ADR-052)

Segunda tanda de CF6 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §36; diseño en
`wip-20/cf6-design-psm.md` §B.0-B.6, con las enmiendas P0-1..P0-19 del re-relevamiento). El detalle sesión por sesión está en
`wip-20/cf6b-hallazgos.md` y `wip-20/cf6b-handoffs.md`. Los `P0B-Hn`, `W*-REV`, `INT-W*`, `ZA/ZB/ZF1/ZF2/ZG/DOC` de esta ronda
son **de CF6b**: no son los de CF6a, BC1-BC4, F1, PP ni CZ.

En `develop`, **sin push**:
- `44e5d84` (W0, PSM-MIG = **M38** `cf6_plan_sena_multa`, y su precheck)
- `4431a10` (W1: PSM-K1, PSM-K2, PSM-T, PSM-POL)
- `c306890` (W2 en tres tandas: PSM-PAY ∥ PSM-FEE ∥ PSM-$ → PSM-DEP ∥ PSM-BK ∥ PSM-PAYR → PSM-PLAN ∥ PSM-PORT)
- `0008c8e` (W3: PSM-U-CFG, PSM-U-PLAN, PSM-U-AG, PSM-U-PORT, PSM-MAIL)
- `ea2264f` (W4: PSM-E2E, PSM-PERF)
- Z (ZA, ZB, ZF1, ZF2, ZG y DOC) sin commit al escribir esto: 39 archivos modificados + `tests/unit/cf6-psm-zf1.test.ts`.

M38 está aplicada solo en el Docker local (66 migraciones) y sale con el **push único de CF6** al final de CF6c, tercera
(M36 → M37 → M38 → M39; [RUNBOOK «M38 en prod»](MIGRACIONES-RUNBOOK.md)). El modelo está en ARCHITECTURE «CF6b» (ADR-052 y las
enmiendas de ADR-044/048/049); QA en [QA «CF6b»](QA.md).

**Gate ZG (18-nov) ✅, a la primera.** HEAD `ea2264f` + el árbol de ZF1/ZF2, en serie, un comando pesado por vez. Build y
E2E en copia aislada (`git archive` + rsync sin `.env*`, `.env.example` y `.env.offline.example` borrados, `find` = 0;
`node_modules` con `cp -cR`; los dos locks). ZG no tocó ningún archivo.
- `tsc` 0, `guard:isolation` OK, `next lint` 0 errores (los 3 warnings viejos), `check:actions` OK (548 ids, manifest 562).
- Unit: 850 archivos, 12.738 en UTC; 12.737 + 1 skip en AR.
- Integración: app 6.246 + 27 skip (494 archivos), owner 6.190 + 83 skip, service 6.246 + 27 skip. Ningún intermitente.
- `migrate deploy` / `status`: 66, al día. `--post` local: **164 PASS · 0 WARN · 0 FAIL · 3 SKIP** (M38: md5 de las 5
  funciones, 0 turnos con drift, 0 filas fuera de «exactamente una» fuente). `migrate diff`: 41 sentencias = las 38 de
  siempre + las 3 FK compuestas de M38 (ZG-4).
- `perf:bundle` 0 rutas pasadas: `/agenda` **179,9**/180 (ZG-1) · `/pacientes/[id]` 176,2 · `/planes` 167,6 ·
  `/configuracion` 146,4 · `/reportes` 141,2 · portal máx. 115,7/125 · `/tv` 117,4/125 · turnero 124,2/135.
- E2E completa (4 proyectos): **310 ✓ · 9 skip · 0 ✗ · 0 flaky** (17,8 min); `cf6-psm` 5/5 con `[CF6-PSM-E2E5]` activo.
- `tests/perf` (8 archivos, `PERF_OUT_DIR` en el scratchpad): 84 verdes; `compare.ts` sin regresiones fuera de umbral (118
  escenarios, 88 nuevos); `agendaPayloadBytes` 327.633 / 400.000.

<a id="cf6b-decisiones"></a>**Lo que decide Martin** (plata y copy de plata; cada fila tiene un default **ya aplicado en
el código**; si no contesta, queda el default salvo donde la recomendación dice otra cosa).

| ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|
| **D-INT-W1-1** (W1-REV-2, PSM-K2-H6) | Cobrar la seña a mano cuando al plan le falta pagar **menos** que la seña (p. ej. plan de $100.000 con $90.000 pagados y seña de $20.000). La seña pasa a PAID por su monto entero: cobrarla deja $10.000 «a favor» | **Bloqueado** con `covered`: «Al plan le falta pagar menos que la seña: perdoná la seña y, si falta algo, cobralo como pago del plan.»; el panel ofrece «Perdonar seña» al lado (`[CF6-PSM-DEP9]`) | **Mantener.** No se le cobra de más al paciente. La alternativa (cobrarla entera, «a favor» y aviso en el `useConfirm`) no cambia Caja (PSM-$-D1) |
| **D-INT-W2-1** (W2-REV-2, PSM-FEE-H6) · **ZA-4** | ¿La multa del plan rige con el plan cancelado, finalizado o archivado? (un turno que sigue CONFIRMED en un plan cerrado «dejando los turnos»). ZA-4: Ausente con «Cobrar» ∥ cancelar el plan deja un cargo PENDING en un plan CANCELLED (orden serial «cargo → cancelar», no es anomalía) | **Solo con el plan vivo** (ACTIVE / PAUSED sin archivar): en un plan cerrado no hay pregunta, cargo, «Generar cargo» ni aviso del portal; «Aplicar la regla vigente» rechaza un plan cerrado (`applyRuleClosed`). Cancelar un plan **no** perdona sus cargos PENDING | **Mantener las dos.** El paciente que faltó con el plan vivo debe el cargo; un plan cerrado no genera cargos nuevos. Volver atrás son 2 líneas (`booking-fees-internal.ts:281`, `plans-edit-internal.ts:345`) |
| **W2-REV-7 · PSM-PLAN-H4** ✅ CF6d (QF-PSM) | Pasar el plan a **Finalizado** (COMPLETED) con la seña PENDING: ¿se perdona? | **No** (letra de C-PSM11: solo cancelar y archivar). La seña queda pendiente y el portal la sigue pidiendo (`min(seña, falta)`) hasta archivar o perdonar | **Sumar COMPLETED al cierre** (WAIVED `plan_closed`, 1 línea en `applyProgramTransitionInTx` + un caso en `cf6-psm-plan`), coherente con D-INT-W2-1. Lo que falte del plan se sigue pidiendo como «Pagar el plan» |
| **PSM-DEP-D3** | «Anular cobro» de la seña libera turnos: ¿se les re-aplica el crédito de **otros** pagos del plan? | **No**: ese crédito queda «a favor» y se aplica con «Aplicar saldo a favor», como hoy | **Mantener.** Anular es devolver la seña; mezclar dos acciones cuesta +3 sentencias y esconde de dónde sale la plata |
| **PSM-PAYR-D6** | La Secretaría ve la seña, «Cargos por ausencia pendientes» y «Debe del plan» en el saldo del plan (proyección `admin`) | **Sí** (ya veía `pendingCents` y `collectedCents`; ZB lo revisó: coherente) | **Mantener.** Ojo: «Secretaria ve conteos, nunca montos» (QA 14 de §B.6) es de **Reportes** (C-RC3), no del plan |
| **ZA-3** (con C-PSM5 y D-CF6-B17) ✅ CF6d (QF-PSM) | Un pago del plan **anulado** que igual se paga (`CANCELLED → PAID`, duplicado de un link reemplazado) salda la seña PENDING y anula el link de la seña; si se reintegra como duplicado, la seña queda WAIVED `refunded` **para siempre**: el plan pierde el pedido de la seña (sin doble conteo de plata) | **Así** (letra de C-PSM5: «cualquier pago del plan que entra a PAID») | **Aplicar la línea de ZA:** `const enters = o.to === "PAID" && (o.from === "ACTIVE" \|\| o.from === "AUTHORIZED");` en `lib/plan-deposit-settle-internal.ts:92` + un caso en `cf6-psm-pay`. Un duplicado entra como crédito y la seña se sigue pidiendo |
| **ZB-18 · W3-REV-10** (copy de plata) ✅ CF6d (QF-UIX) | El `useConfirm` de «Aplicar la regla vigente» dice «si el paciente falta **o** se cancela tarde» aunque la regla cobre un solo motivo: con solo Ausente, promete un cobro por cancelación tardía que no existe | **El literal de C-PSM16** (aprobado el 17-nov) | **Adaptar solo la condición al motivo prendido** (ZB): «si el paciente falta a una sesión de este plan» / «si se cancela tarde una sesión de este plan»; con los dos, el literal |
| PSM-K2-H1 (default de sesión) | Tope de la seña del plan | $1.000.000 (techo de `PlanDeposit_amount_check` y de un pago de MP; antes un 50 % de $3.000.000 abortaba el **alta** del plan con 23514), además del tope del pactado | **Mantener** |
| D-K1-1 · PSM-K1-H3 (default de sesión) | Multa PERCENT en un plan con precio cuya sesión no tiene cuota (NULL, o 0 en una de cortesía) | Sin cargo (no cae al precio Particular; letra de C-PSM8) | **Mantener**; el aviso del portal tampoco promete nada (PSM-PORT-H6) |

**Decidido por Martin el 18-nov** (plan §37.2): se mantienen D-INT-W1-1, D-INT-W2-1 + ZA-4, PSM-DEP-D3, PSM-PAYR-D6,
PSM-K2-H1 y D-K1-1. Cambian en CF6d: **W2-REV-7** (Finalizado perdona la seña PENDING, «el usuario interno que lo
finaliza ya sabe que la seña se cae»), **ZA-3** (la línea de ZA: solo ACTIVE/AUTHORIZED → PAID salda la seña) y
**ZB-18** (el confirm según el motivo prendido).

<a id="cf6b-cierres"></a>**Cierres de filas de rondas anteriores.**

| ID (ronda) | Qué cerró | Evidencia |
|---|---|---|
| CF5-13 · decisión 16 (CZ) | Seña y multa propias del plan; los turnos de plan dejan de ofrecer seña por turno | M38, ADR-052, `[CF6-PSM-*]` |
| H-4 (BC3) | El cargo de un turno de plan existe ahora como multa del plan (el guard de M38 lo exige con la foto) | `[CF6-MIG38-4]`, `[CF6-PSM-FEE1..7]` |
| ZG-7 (CF6a) | `/agenda` medido en el gate: 179,9/180, +0 | ZG de CF6b |

<a id="cf6b-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 backlog · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| P0B-H1 · H2 | media | tests de M28/M33, `prod-precheck-core.ts` | 🟢 PSM-MIG (P0-3, P0-5) | Formas exactas de M28/M33 y 4 gates `post.*` que caían con M38: expectativa acumulada «M28/M33 + M38 si está aplicada» |
| P0B-H3 | media | `planMoneyByProgramInTx` | 🟢 PSM-PAY (P0-7) | Un plan sin `OnlineCharge` no entraba al mapa: perdía la seña a mano. Ahora parte de `unnest(ids)`, una sentencia |
| P0B-H4 | media | `plans-lifecycle-internal.ts` | 🟢 PSM-PLAN (P0-9) | Cancelar / archivar con la seña PENDING no tomaba el camino de la plata |
| P0B-H5..H12 | baja | precheck, dueños, firmas | 🟢 (P0-1, P0-2, P0-4, P0-10..P0-15) | `lastMigrationGate("M38")`, `M38_REPLACED_MD5`, tablas de `pre.activity.locks`, action de C-PSM16 en `plans-edit.ts`, `ruleId` aditivo, W2 en tres tandas, rutas de U-PLAN, suites de PSM-T |
| P0B-H13 · PSM-$-H3 | info | export del consultorio | 🔴 backlog | `PlanPolicyRule`, `PlanDeposit`, `BookingFee` y `AbsenceFeeRule` no se exportan (portabilidad, desde BC3); sí `depositId` y `planRuleId` |
| P0B-H14 · H15 · H16 · H18 · H19 · H20 | info | bytes, RAISE, md5, rama, C-PSM5 | ⚪ | Grafo del first load de `/agenda` sin PSM; md5 predichos = medidos; se trabajó en `develop` |
| P0B-H17 | info | ZA-2 de CF6a | 🟢 CF6d QF-LK | CF6b no lo empeoraba; ZA-2 quedó cerrado en CF6d |
| PSM-MIG-H1 · W0-REV-4 | baja | `post.M38.sources` | 🟡 | FAIL solo si una fila viola «exactamente una»; los conteos son informativos (con prod viva darían FAIL falso). La fila de §B.2 del anexo quedó vieja (el RUNBOOK dice lo aplicado) |
| PSM-MIG-H2..H5 | info | tests y precheck | ⚪ | TRUNCATE con CASCADE para llegar al guard; `[CF6-GD-MIG6/7]` se curan con la lista acumulada; `deleteTenantDeep` borra seña y cargo de planes ajenos; `pg_dump` 14 local |
| PSM-MIG-H6 · W0-REV-1 · ZA-2 | media | RUNBOOK | 🟢 DOC | Estado vivo (66, #51) y el rollback de M38 completo: Caja / Ingresos / Reportes sin la seña a mano, asignaciones `released`, `planCovered` viejo y el export |
| W0-REV-2 | baja | `prod-precheck-core.ts` (título de `post.M38.fks`) | 🔴 backlog | Dice «12 FK (6 compuestas)»: son **8**. Cosmético; ningún test afirma el título. El RUNBOOK dice 8 |
| W0-REV-3 · W0-REV-5 | info | `post.M28/M33.functions`, `[AUS-MIG6]` | ⚪ | Un `--post` con M38 sin aplicar da FAIL en esos dos (el camino de 55P03 corre `--pre`) |
| W0-REV-6 · W2-REV-2 | media | estado del plan en seña y cargo | 🔵 → D-INT-W2-1 | La base no mira `TreatmentProgram.status`; DEP y PLAN lo cumplían, FEE no. Arriba |
| PSM-K1-H1 · H2 · PSM-FEE-H1 · PSM-T-H1 | media | `bookings-core.ts`, `booking-fees-internal.ts` | 🟢 PSM-BK / PSM-FEE | Salida temprana sin la foto, hechos e INSERT sin `planRuleId`, reactivar sin perdonar el cargo de plan |
| PSM-K1-H3 (D-K1-1) | baja | `planFeeAmountCents` | 🔵 | Arriba |
| PSM-K1-H4 (D-K1-2) · H5 (D-K1-3) | baja | `feePromptOf`, `planPolicyNotice` | 🟡 | «La sesión ya está paga…» reemplaza a «El copago ya está cobrado.»; el aviso del plan es una línea sin plazos |
| PSM-K1-H6..H8 | info | C-PSM16, copy, `kind-off` | 🟢 / ⚪ | CAS por `expectedPlanRuleId` (quedó en el input, W1-REV-1); el resumen lo arma el server (PSM-POL-D1) |
| PSM-K2-H1 | baja | tope de la seña | 🔵 | Arriba |
| PSM-K2-H2 · H5 · H7 | info | motor, `canPayPlanDeposit`, `[PP-KPAY22]` | 🟡 | Orden entre fuentes; plan PAUSED no paga la seña online; simulador con la fuente seña (mutación de control: 4 caen) |
| PSM-K2-H3 · PSM-DEP-D6 · PSM-PLAN-D5 · PSM-PAYR-D4 · PSM-PORT-D5 · PSM-U-CFG-D1 · PSM-U-PLAN-D2/D3 | baja | copy sin literal de contrato | 🟢 ZB / ZF1 / ZF2 | Revisados por ZB; ajustados los de ZB-1, 2, 8, 15, 16, 17 y 20 |
| PSM-K2-H4 · PSM-T-H2 · PSM-PAY-H1 | media | `loadPlanAllocationInTx` | 🟢 PSM-PAY | El loader no leía `depositId` y el motor tiraba `RangeError` |
| PSM-K2-H6 · W1-REV-2 | media | cobrar la seña con falta < seña | 🔵 → D-INT-W1-1 | Arriba |
| PSM-T-H3 · H4 · D1..D6 · W1-REV-6 | info | suites `it.fails` | ⚪ | API fijada por las suites; guardas como `it`; `PSM_T_SHOW=1`; 42 `it.fails` + 3 guardas. No queda ningún `it.fails` de CF6b |
| PSM-POL-H1 · H2 · PSM-DEP-H1 · PSM-PLAN-H1 · PSM-U-CFG-H1 · PSM-U-PLAN-H2 · W3-REV-4 | media / baja | `[CF2-TL1]`, `server-surface-guard` | 🟢 INT-W1 / INT-W2 / INT-W3 | Forma de `miAgenda` y ALLOWLIST de las 7 actions nuevas; hoy sin entradas de CF6b (todas con llamador) |
| PSM-POL-D1..D3 · H3..H5 | info | regla del plan | 🟡 | Resumen del server, NONE/NONE propio sí se escribe, gate de lectura `plans.manage` o `tenant.sensitive`, audit `.inherit` con 2 claves |
| W1-REV-1 | media | input de C-PSM16 | 🟢 INT-W1 | Un input `{ programId, expectedUpdatedAt, expectedPlanRuleId }` (enmienda de C-PSM16) |
| W1-REV-3 · PSM-PORT-H6 | baja | `planPolicyNotice` | 🟢 PSM-PORT | El caller pasa siempre `feeQuoteCents`; en 0, sin aviso |
| W1-REV-4 | baja | guards JG / RW | 🟢 / 🟡 | RW3 exige el null en el `where` (RW4 nuevo); JG no ve un ON multilínea: W2-REV los miró a ojo, todos LEFT |
| W1-REV-5 | info | `lib/absence-fee-logic.ts:131` | 🔴 backlog | El comentario dice «base ≤ 1e8»; la seña lo usa sobre el pactado, exacto hasta ~9e11 |
| W1-REV-7 | info | `getPlanPolicyForPlan` sin responsable | 🟢 PSM-U-PLAN | Se llama siempre con el responsable del form |
| INT-W1-H1 | media | `[AS-1m]` (`as-m12`) | 🟢 INT-W1 | El `DROP TYPE "BookingPaymentMethod"` del test chocaba con `PlanDeposit.paymentMethod` |
| INT-W1-H2 | info | `[CF5-MIG3]` | ⚪ intermitente | El de siempre (reloj del host) |
| PSM-$-D1 · H1 · H2 · H4 | info | Caja | 🟢 / 🟡 | `amountCents` entero; la seña fuera de P5; PSM-$-H2 cerrado por `planRefundBlocker` y `moneySafe`; `[DEC-REP-G2]` 8 ramas |
| PSM-FEE-H2 · H3 | baja | presupuesto | 🟡 | Reactivar un turno de plan +2; cerrar uno viejo sin foto +2 (dentro de C-PSM15); medidos en PERF |
| PSM-FEE-D1..D3 · H4 · H5 | info | cargo | 🟡 / ⚪ | Origen del portal → error; `scope` / `line`; `feeKind` raro = NONE; `[AUS-PT7]` / `[CZ-$10]` por tiempo una vez |
| PSM-FEE-H6 | baja | «Generar cargo» en plan cerrado | 🔵 → D-INT-W2-1 | Cubierto por el default |
| PSM-PAY-H2 · H3 | media / info | `createPlanPaymentLink`, `[CF6-MIG38-3/9]` | 🟢 PAYR / ⚪ | `purpose: "deposit"` en el zod; MIG38-9 cuenta filas globales: correrlo solo |
| PSM-PAY-D1 · D2 · D4 · D5 | info | link y webhook | 🟡 ZA | El link de la seña no anula los de turnos; reuso por propósito; audits `paid_online` / `refunded`; `lockPlanDepositsInTx` en el módulo de la seña |
| PSM-PAY-D3 | info | `PlanMoney.deposit` | 🟡 | Sin viva, la última WAIVED |
| PSM-BK-H1 | media | `PLAN_COLLECT_COPY.coveredByPlan` | 🟢 INT-W2 | Copy neutro (la seña a mano no es «Mercado Pago») |
| PSM-BK-H2 · H4 · D1 | info | FEE / JG5, desmarcar, orden del rechazo | 🟢 / 🟡 | Dados vuelta en INT-W2 / PSM-PORT |
| PSM-BK-H3 · ZB-7 | baja | drawer del link en turno de plan | 🟢 ZF1 | No ofrece «Otro monto» (`canDeposit`, `[CF6-PSM-ZF1-6/12]`) |
| PSM-PAYR-H1..H4 · PSM-PLAN-H2 · H3 · H6 · PSM-PORT-H1 · H3 · H4 · H5 · PSM-DEP-H4 | media / info | tests ajenos y fixtures | 🟢 INT-W2 | PAY6, `plans-read`, fixture de `[PP-W3F1/F7]`, `planRuleId` en el DTO, MP prendido en `cf6-psm-port`, `depositDueCents` en `ALLOWED_KEYS` |
| PSM-PAYR-D1..D3 · D5 | info | DTO del panel | 🟡 | Claves opcionales solo en el tipo; +1 / +3 con la seña; `canWaive`; `getPlanChargeDetail` por `chargeId` |
| PSM-PAYR-D6 | info | saldo `admin` | 🔵 | Arriba |
| PSM-DEP-H2 | baja | `planDueLockedInTx` | 🟢 INT-W2 | Copia borrada; `planDueInTx` exportada |
| PSM-DEP-H3 · W2-REV-1 | media | `[IAM-4a]` | 🟢 INT-W2 | `canWaive` con `isActorPractitioner` |
| PSM-DEP-H5 · H6 | info / media | anular, `updatedAt` | 🟢 | Anular no resta plata que salió de Caja; `PlanPaymentPanelDeposit.updatedAt` |
| PSM-DEP-D1 · D2 · D4 · D5 · D7 · D8 | info | seña a mano | 🟡 ZA | Responsable actual; PAUSED cobra; perdonar anula el link de la seña; CAS + `idempotencyKey`; audits; RAISE → `stale` |
| PSM-DEP-D3 | info | anular | 🔵 | Arriba |
| W2-REV-3 | baja | gate de perdonar | 🟢 ZF1 | La action se alineó con el panel: sin responsable, solo el Titular (`[CF6-PSM-ZF1-9]`) |
| W2-REV-4 | info | JSDoc de `paidCents` | 🟢 INT-W2 | «… + la seña PAID a mano» |
| W2-REV-5 | info | `applyPlanPolicyRuleInTx` | 🟢 ZF1 | `UPDATE … RETURNING`, 7 → 6 (`[CF6-PSM-ZF1-10]`) |
| W2-REV-6 | info | C-PSM5 | ⚪ | Un pago por menos que la seña la salda: letra, sin doble conteo |
| W2-REV-7 · PSM-PLAN-H4 | baja | COMPLETED | 🟢 CF6d QF-PSM | Finalizar perdona la seña PENDING (`[CF6D-PSM1]`) |
| PSM-PORT-H2 | media | `PayChoice` sin «sena:» | 🟢 PSM-U-PORT | La hoja ya despacha `{ kind: "deposit" }` |
| PSM-PORT-D1 · D3 · D4 | info | portal | 🟡 | Claves solo con algo que pedir; invitado sin aviso; aviso y cargo con los mismos hechos |
| PSM-PORT-D2 · ZB-14 | baja | seña con un pago en proceso | 🟢 ZF1 + ZF2 | `pay: "in-flight"` y «Tenés un pago del plan en proceso en Mercado Pago: cuando se acredite, cubre la seña.» (`[CF6-PSM-ZF1-11]`, `[CF6-PSM-ZF2-7]`) |
| PSM-PLAN-H5 | info | orden de locks al repreciar | ⚪ | Todo escritor de la seña toma `lockPlanPatient` antes: no se cruzan |
| PSM-PLAN-D1..D4 | info | ciclo de vida, C-PSM16 | 🟡 | `waivedByUserId` NULL = el sistema; conteos en el audit del plan; gate de C-PSM16; «cargo vivo» = PENDING o PAID |
| PSM-U-AG-H1 · W3-REV-1 | alta | `feeSectionWanted` | 🟢 INT-W3 | La sección del cargo nunca se montaba en un turno de plan |
| PSM-U-AG-H2 · ZB-21 · ZA-1 | media | «Pagado por Mercado Pago» con la seña en efectivo | 🟢 ZF1 + ZF2 | «Pagado con el plan» en `copagoCollectViewFor` (`PLAN_COVERED_LABEL`, sin el bit `pp`, que ya existía para `pricedByPlan`; `[CF6-PSM-ZF1-1]`, `[CF6-PSM-ZF2-8/9]`) |
| PSM-U-AG-H3 · W3-REV-7 · ZB-3 | baja | «Perdonar» un cargo de plan | 🟢 ZF2 | «El paciente ya no lo debe.» sin la frase de la seña (`[CF6-PSM-ZF2-3]`) |
| PSM-U-AG-D1 | info | turno suelto | 🟡 | Sigue armando su línea en el cliente |
| PSM-U-CFG-H2 · ZB-12 | info | «Por profesional» | 🟢 ZF2 | «Planes: seña y multa propias» / «Planes: sin seña ni multa» (`[CF6-PSM-ZF2-6]`) |
| PSM-U-CFG-D2..D4 · H3 | info | tarjeta | 🟡 | `import()` al guardar; montaje con `planRule !== undefined`; sin `useConfirm` (la regla no toca planes existentes) |
| PSM-U-PORT-D1..D3 | info | portal | 🟡 | «Pagar la seña» por `PaySheet`; bloque dentro de la tarjeta del plan; sin POST → «Se paga en el consultorio» |
| PSM-U-PORT-D4 · W3-REV-5 · INT-W3-D1 | media | «Estás al día» con la seña pendiente | 🟢 INT-W3 | «Seña pendiente» + «Tenés que pagar la seña de tu plan: $X.» (`[CF6-PSM-U-PORT5]`) |
| PSM-U-PORT-H1 | baja | comentarios | 🟢 INT-W3 | — |
| PSM-MAIL-H1 · W3-REV-3 | media | `sendFeeMail` | 🟢 INT-W3 | Línea B14 cableada (`[CF6-PSM-MAIL4]`) |
| PSM-MAIL-D1 | info | cargo cubierto | 🟡 | Sin la línea «se suma» si no hay nada que deber |
| PSM-U-PLAN-H1 · W3-REV-2 | media | C-PSM16 apagado | 🟢 INT-W3 | La card pasa `{ status, practitionerId, updatedAt }` (`[CF6-PSM-U-PLAN7]`) |
| PSM-U-PLAN-H3 · ZB-13 | baja | botón de C-PSM16 a quien no puede | 🟢 ZF1 + ZF2 | `canApplyRule` del server (`[CF6-PSM-ZF1-8]`, `[CF6-PSM-ZF2-11]`) |
| PSM-U-PLAN-D1 · D4..D7 | info | panel, card, alta | 🟡 | Drawer = confirmación; copy copiado por bytes; chip en el encabezado; banderas del server; línea del alta solo con responsable |
| W3-REV-6 | baja | `depositTransition` | 🟢 ZF2 | Flujo puro con el `useConfirm` antes y «Volver» sin escribir (`[CF6-PSM-ZF2-13]`) |
| W3-REV-8 · PSM-PERF-1 | baja | panel de un plan sin foto | 🟡 | 2 actions al abrir (+1 sentencia de datos); medido y fijado (`[CF6-PSM-PERF7]`). Aceptado |
| W3-REV-9 · ZB-8 | baja | línea del alta con seña FIJA | 🟢 ZF1 | «…, sin pasar del total del plan.» (`[CF6-PSM-ZF1-3]`) |
| W3-REV-10 · ZB-18 | baja | literal de C-PSM16 | 🟢 CF6d QF-UIX | Confirm según el motivo prendido (`[CF6D-UIX3]`) |
| W3-REV-11 | info | formato | 🟢 INT-W3 | — |
| INT-W2-H1 | info | `availability-loader` (SR1a), `[WA-S2]` | ⚪ intermitente | Una vez en la integración completa de W2, rol app; solos 36/36. ZG no los vio (TESTING «Intermitentes») |
| INT-W2-H2 | info | `tests/perf/plans.json` | 🟢 | Salida de perf sin `PERF_OUT_DIR`; ZG: ningún JSON suelto |
| INT-W3-H1 | info | `feeSectionWanted` | 🔴 backlog | `programId` quedó en el tipo del parámetro sin leerse |
| PSM-PERF-2 · 3 | info | presupuestos | ⚪ | Cerrar un turno de plan cuesta 1 menos que uno suelto; alta 34 (bajo el 38 estimado) |
| PSM-PERF-4 | media | bytes | 🟢 ZG | Medidos en el gate |
| PSM-E2E-H1 · ZB-4 | media | aviso del plan en el detalle del portal | 🟢 ZF2 | `withWindows={b.isPlanBooking}`: antes se descartaba la única línea (`[CF6-PSM-E2E5]` activo, `[CF6-PSM-ZF2-1]`) |
| PSM-E2E-H2 · ZB-6 | baja | toast del Ausente con cargo | 🟢 ZF2 | Línea del plan + «Se registró el cargo…» (`/agenda` +0) |
| PSM-E2E-H3 · ZB-11 | baja | «Cobrar por Mercado Pago» sin cuenta | 🟢 ZF2 | Sigue prendido por default (molde BC3) con el aviso de que el portal dirá «Se paga en el consultorio» (`[CF6-PSM-ZF2-5]`) |
| ZB-1 | media | `PlanDepositRow` | 🟢 ZF2 | Título «Seña del plan» aparte (antes «Seña del plan: Seña pendiente: $X») |
| ZB-2 | media | `collectCovered` | 🟢 ZF1 | Un literal cierto con falta 0 y con falta < seña (`[CF6-PSM-ZF1-2]`) |
| ZB-5 | media | un link vivo por plan | 🟢 ZF1 + ZF2 | `liveLink.purpose` y los avisos «… al generar el de la seña, ese se anula» (`[CF6-PSM-ZF2-10]`) |
| ZB-9 · ZB-10 · ZB-17 · ZB-19 · ZB-20 | baja | alta, tarjeta, panel | 🟢 ZF1 / ZF2 | Sin recuadro sin regla; error del monto una vez; hint de C-PSM16; «Perdonar seña» `danger`; «Se cobran desde el turno, en la agenda.» |
| ZB-15 · ZB-16 | baja | copy del paciente y del server | 🟢 ZF1 | Rechazos de «Pagar la seña» en lenguaje del paciente; «finalizado»; `removeWithFee`; `stale` / `notFound` sin «recargá» (`[CF6-PSM-ZF1-4/5]`) |
| ZA-2 | media | rollback del RUNBOOK | 🟢 DOC | Arriba (PSM-MIG-H6) |
| ZA-3 | baja | `plan-deposit-settle-internal.ts` | 🟢 CF6d QF-PSM | La línea literal (`[CF6D-PSM2]`); `EXPIRED → PAID` queda como ZA-4 de CF6d |
| ZA-4 | info | cargo ∥ cancelar el plan | 🔵 → D-INT-W2-1 | Arriba |
| ZA-5 | info | seña a mano ∥ pago del plan vivo | ⚪ | La plata entró dos veces de verdad: el pago sale como duplicado con «Reintegrar»; Caja cuenta cada una una vez |
| ZG-1 | info | `/agenda` 179,9/180 | ⚪ | Lo próximo que entre a su first load tiene que restar antes de sumar |
| ZG-2 | info | `cf6-psm.spec.ts` | ⚪ | Tiene 5 tests, no 6 (conteo del reporte de ZF2) |
| ZG-3 | info | `error.jpeg` en la raíz | 🔵 Martin | Captura del turnero de prod sin seguimiento, no la generó el gate: sacarla o `':!error.jpeg'` en el commit |
| ZG-4 | info | `migrate diff` | 🟢 DOC | 41 sentencias en el RUNBOOK «Drift esperado» |
| DOC-H1 | baja | IDs `[CF6-ZF2-1..4]` | 🟢 orquestador | ZF2 de CF6b había reusado `[CF6-ZF2-n]` (1..13), que chocaba con los `[CF6-ZF2-1..4]` de CF6a. Renombrados a `[CF6-PSM-ZF2-n]` en los 7 render de CF6b y en los docs antes del commit de Z |


### <a id="ronda-cf6c"></a>Ronda CF6c (18-nov): supresión a pedido del titular (M39, ADR-054) y legales listos para el abogado

Tercera y última tanda de CF6 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §36; diseño en
`wip-20/cf6-design-sup-leg.md` §C.00-C.8, con las enmiendas P0C-1..18 del re-relevamiento). El detalle sesión por sesión
está en `wip-20/cf6c-hallazgos.md` y `wip-20/cf6c-handoffs.md`. Los `P0C-Hn`, `SUP-*` / `LEG-*`, `W0..W3-REV`, `INT-W1..W3`,
`INT3-ORQ-H1` y `ZA/ZB/ZF1/ZF2/ZG/DOC` de esta ronda son **de CF6c**: no son los de CF6a, CF6b, BC1-BC4, F1, PP ni CZ.

En `develop`, **sin push**:
- `72a5095` (W0, SUP-MIG = **M39** `cf6_supresion`, su precheck y `pre.LEG.portalTerms`)
- `50f0261` (W1: SUP-SCOPE, SUP-G, SUP-ARCH, SUP-TOK, LEG-K, LEG-TXT, LEG-FIX, LEG-DOC)
- `24550b2` (W2a: SUP-ERASE ∥ SUP-PUB ∥ LEG-GATE → W2b: SUP-PLAT ∥ SUP-PORT ∥ LEG-NOTICE)
- `ccff31a` (W3a: SUP-UI ∥ SUP-UI-USR ∥ SUP-UI-PORT → W3b: LEG-UI ∥ LEG-PUB; INT3-ORQ-H1)
- `c08682b` (W4: SUP-E2E, LEG-E2E)
- Z (ZA, ZB, ZF1, ZF2, ZG y DOC) sin commit al escribir esto: 32 archivos modificados + `tests/unit/cf6-sup-zf1.test.ts`.

M39 está aplicada solo en el Docker local (67 migraciones) y sale con el **push único de CF6**, cuarta y última
(M36 → M37 → M38 → M39; [RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6) y «M39 en prod»). Flags sin cambios:
`TENANT_RECORD_ERASURE_ENABLED = false`, `LEGAL_VERSION = "2026-10-31"`, `LEGAL_NEXT.status = "draft"`. El modelo está en
ARCHITECTURE «CF6c» (ADR-054 y legales L1-L7), la seguridad en SECURITY §35, el QA en [QA «CF6c»](QA.md) y el informe
para el abogado en [LEGALES-ABOGADO.md](LEGALES-ABOGADO.md).

**Gate ZG (18-nov) ✅ — gate final de CF6a + CF6b + CF6c.** HEAD `c08682b` + el árbol de ZF1/ZF2 + lo de ZG, en serie, un
comando pesado por vez. Build y E2E en copia aislada (`git archive` + rsync sin `.env*`, `find` = 0, `diff -rq` idéntica,
`node_modules` con `cp -cR`, los dos locks, borrados al final).
- `tsc` 0, `guard:isolation` OK (SERVICE_ONLY 15), `next lint` 0 errores (los 3 warnings viejos), `check:actions` OK (554 ids,
  manifest 575).
- Unit: 862 archivos, 12.908 en UTC; 12.907 + 1 skip en AR.
- Integración: app 6.356 + 27 skip (505 archivos), owner 6.300 + 83 skip, service 1 rojo intermitente fuera de CF6
  (`[PP-OTP6]`, ZG-1; solo, 3 de 3 en verde).
- `migrate deploy` / `status`: 67, al día. `--post` local: **170 PASS · 0 WARN · 0 FAIL · 3 SKIP**. `--pre` local
  informativo: `pre.LEG.portalTerms` y `pre.LEG.notice` PASS. `migrate diff`: las 41 aceptadas (M39 no suma).
- `perf:bundle` 0 rutas pasadas: `/agenda` **179,9**/180 · portal máx. 117,4/125 (`/portal/incorporacion` 111,5) · públicas
  máx. 115,2/120 (`/privacidad/confirmar` 104,3) · turnero 124,2/135 · Plataforma máx. 156,7/180 (`/plataforma/legales` 135,8).
- E2E completa (4 proyectos): **327 ✓ · 9 skip · 1 ✗ · 0 flaky** (20,4 min); el ✗ fue un assert de ZG (ZG-2), corregido:
  `cf6-sup` + `arc-archivados` 19/19. `cf6-leg`, `cf6-psm`, `cf6-mh-rc`, `ej-ejercicios` pasaron a la primera.
- `tests/perf`: 84 verdes; `compare.ts` sin regresiones fuera de umbral (118 escenarios); `agendaPayloadBytes` 327.633.

<a id="cf6c-decisiones"></a>**Lo que decide Martin** (cada fila tiene un default **ya aplicado en el código**; si no
contesta, queda el default salvo donde la recomendación dice otra cosa).

| ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|
| **INT-W2-D1** (W2-REV-1, SUP-PORT-D1) | Un pedido OPEN / AWAITING abierto por Plataforma desde el ticket de `/contacto`, y el paciente pide la supresión desde el portal con su sesión | La sesión **lo confirma**: pasa a CONFIRMED / PORTAL_SESSION en la misma tx y bajo el lock (CAS por estado, token muerto, `openedByUserId` intacto) y responde «already»; una cuenta deshabilitada por Plataforma nunca promueve (INT3-ORQ-H1) | **Mantener.** La sesión es la identidad de C-SUP2; sin esto, Plataforma tenía que mandar el link a una cuenta ya dada de baja |
| **INT-W2-D2** (W2-REV-2, LEG-GATE-H2, LEG-NOTICE-H4) | Después del push B, quien no acepta los legales nuevos queda frenado en la pantalla: ¿cómo da de baja su cuenta? | La re-aceptación (`/portal/incorporacion`) monta «¿No estás de acuerdo con la versión nueva?» con la hoja «Eliminar mi cuenta» (y la casilla de supresión), sin pasar por el gate ni escribir la versión | **Mantener.** Es lo mínimo para que el «podés dar de baja tu cuenta antes» del mail siga siendo cierto después de la vigencia |
| **LEG-NOTICE-H2** | ¿Le llega el aviso de 15 días a un paciente que tiene una membresía que no cuenta como equipo (invitación sin aceptar, suspendida, archivada, consultorio CLOSED)? | **Sí**: la rama «paciente» es «sin membresías **habilitadas**» (`[CF6-LEG-N5]` con `pausedStaff` e `invitedPatient`) | **Mantener.** Todo el que va a tener que re-aceptar recibe el aviso; volver al literal es una línea |
| **LEG-NOTICE-D3** | ¿El aviso queda «completo» (y corren los 15 días) con mails fallidos pendientes de reintento? | **No**: `completed` solo con `remaining = 0` **y** 0 fallidos reintentables; lo escribe también el reintento que deja 0 | **Mantener.** Así nadie recibe el aviso con menos de 15 días hasta la vigencia |
| **ZA-1** (con W2-REV-5, INT-W2-H3) | Las campanas del paso 8 se apartan del literal de C-SUP4 (que borraba por `contains` del nombre en todo el consultorio y se llevaba homónimos y «Mariana» por «Ana») | Aplicado en ZF1: ids por link **exacto** a la ficha o, sin link, por el nombre como palabra entera; un solo `deleteMany` (`[CF6-SUP-ZF1-1]`). Latente: con el flag apagado el paso 8 no corre | **Aprobar** (es lo que cumple la última frase de C-SUP1). Residual para A4 del abogado: una campana sin link con un homónimo exacto entra igual |
| **ZA-3** | En Production, ¿«Suprimir» puede ejecutarse sin `PLATFORM_INBOX_EMAIL` (sin la constancia para repetir supresiones tras un restore)? | **No**: `no_inbox` antes de tocar nada, solo en Vercel Production (`[CF6-SUP-ZF1-3]`); la constancia trae identidad y fechas y se reintenta desde la tarjeta | **Setear `PLATFORM_INBOX_EMAIL` en Production antes del push** (paso 1 del RUNBOOK). Alternativa: pedir que se quite el rechazo (no recomendado) |
| **ZB-2** ✅ CF6d (QF-SUP) | Con el flag apagado, el mail le dice al paciente «le avisamos a tu consultorio; pedíselo a él», pero el consultorio no puede borrar una ficha (solo archivarla) | El mail sigue el **literal de C-SUP12**; la campana al Titular ya dice la verdad («…por ahora solo podés archivarla.», ZF1) | **Enmendar C-SUP12** al texto de ZB: «En estos consultorios tu ficha no tiene historia clínica ni registros de cobro, pero todavía no la podemos borrar: se conserva hasta que habilitemos el borrado y le avisamos a tu consultorio.» (cambian `PRIVACY_ERASURE_TERMS_PENDING_COPY` y `[CF6-TOK-M5]`). Va también como A6 al abogado |
| **SUP-ERASE-H3** (antes del push B) ✅ CF6d (QF-SUP, por contenido) | El lote de un import guarda `fileName` y `mapping.header` (la primera fila de la planilla) hasta la purga de 7 días: la supresión de esa persona dentro de la ventana deja su nombre ahí | Sin cambio (C-SUP4 literal; el lote es del consultorio) | **Vaciar `mapping.header` en la misma tx si la ficha borrada fue la `rowNumber` mínima del lote** (sin migración), antes de prender el flag. Hoy es latente |
| LEG-NOTICE-D4 (default de sesión) | «Tope de 3» del reintento del aviso | 3 **reenvíos** por persona (4 intentos en total) | **Mantener** (es una constante si se prefiere 3 en total) |
| LEG-UI-D2 (default de sesión) ✅ cambiado en CF6d (QF-UIX) | Un aviso empezado y no completo, con la vigencia ya a menos de 15 días | No se ofrece «Enviar aviso»: hay que mover la vigencia (un push A nuevo) | **Mantener.** Seguir mandando daría menos de 15 días a los que faltan |
| ZG-5 | `error.jpeg` (captura del turnero de prod) en la raíz, sin seguimiento | Sin tocar | Excluirlo del commit (`':!error.jpeg'`) o sacarlo del repo |

**Decidido por Martin el 18-nov** (plan §37.2): se mantienen INT-W2-D1, INT-W2-D2, LEG-NOTICE-H2, LEG-NOTICE-D3 y
LEG-NOTICE-D4; **ZA-1 aprobado**; **ZA-3**: Martin setea `PLATFORM_INBOX_EMAIL` en Production antes del push. Cambian en
CF6d: **ZB-2** (enmienda de C-SUP12, el texto de ZB), **SUP-ERASE-H3** (ahora, por contenido del encabezado: el
encabezado es la fila 1 y nunca entra al staging) y **LEG-UI-D2** (un aviso empezado se puede terminar de mandar aunque
falten menos de 15 días, con confirmación; el primer envío y el push B conservan los 15 días).

<a id="cf6c-cierres"></a>**Cierres de filas de rondas anteriores.**

| ID (ronda) | Qué cerró | Evidencia |
|---|---|---|
| §H-3 (BC4) · fila 146 (PP) | Supresión real a pedido del titular (regla del 15-nov) | M39, ADR-054, `[CF6-ERASE*]`, `[CF6-PLAT*]`, `[CF6-PORT*]` |
| Decisión 14 de AUDIT (legales) | Aviso de 15 días y nueva aceptación del paciente, con el gate por versión | L4-L7, `[CF6-LEG-N*]`, `[CF6-LEG-G*]`, `[CF6-LEG-E6]` |
| Ítem 3 y 8 de §35.8 (CF6) | Supresión + archivar una cuenta desde Plataforma; legales listos para el abogado | Esta ronda y LEGALES-ABOGADO.md |

<a id="cf6c-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 backlog · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| P0C-H1 · H2 · H3 · H5 · H6 · H10 | media / baja | precheck, tests de M38, guard de aislamiento, calientes | 🟢 SUP-MIG / INT-W1 (P0C-2..6, P0C-12) | 6 CHECK (no 7), expectativa acumulada con M39, `PatientErasureRequest` en el repo de juguete (SERVICE_ONLY 15), dueños de `pre.LEG.*`, uniones cerradas antes de W2, molde `pre.M38.*` |
| P0C-H4 | media | `scripts/bundle-groups.mjs` | 🟢 LEG-TXT (P0C-12) | `/terminos/proxima`, `/privacidad/proxima` y `/privacidad/confirmar` en el grupo `public` (≤ 120) |
| P0C-H7 · H8 | media | `PlatformAuditEvent.actorEmail`; `AuditEvent` / `EmailLog` de los que conservan | 🟢 (P0C-10) | El paciente nunca es actor de Plataforma; lo que queda en los que conservan va a C-SUP5 y a A4 |
| P0C-H9 | media | C-SUP3 con M38 | 🟢 SUP-SCOPE (P0C-8) | CHARGE / FEE por `patientId` propio (`[CF6-SCOPE23]`) |
| P0C-H11 · H12 · H13 | baja | hilos TENANT, lock, avisos | 🟢 (P0C-7, P0C-9) | Ligadura LEAD + PRIVACY en el código; misma expresión del lock; `patientNotifiable: false` (`[CF6-ERASE13]`) |
| P0C-H14 · H15 · H16 | baja | escáneres públicos, `platform-admin-guard`, render de BC4 | 🟢 (P0C-13, 15, 17) | `claim-ok` y cookies en el v2; el guard ya recorre `lib/platform-*`; dueños de los render de la hoja |
| P0C-H17 · LEG-DOC-H1 | info / media | export del consultorio | 🔴 backlog (A14) | Sin `BookingFee`, reglas, `PlanDeposit` ni los binarios de los archivos; los Términos prometen «export completo» |
| P0C-H18 · H19 · H21 · H22 | info | cookies, WhatsApp, guard de M39, bytes | ⚪ | Cookies ya declaradas en el v1; transiciones por CAS de la app; bytes medidos por ZG |
| P0C-H20 · SUP-SCOPE-H2 · SUP-ERASE-H7 | info | paso 6 y paso 8 sin índice | 🔴 backlog (sin migración en CF6c) | Seq scan de `Patient` por `portalUnlinkedUserId` (0,047 ms con 9 fichas) y del `AuditEvent` del consultorio (0,16 ms); índice parcial si crece (= ARC-PERF-5) |
| SUP-MIG-H1 | media | `updatedAt` de Prisma vs el guard | 🟢 W1/W2 | CAS con `updateMany` + `where: { status }`, sellos con `where: { authDeletedAt: null }` |
| SUP-MIG-H2..H7 | baja / info | TRUNCATE del service, grupo LEG, fixtures `"e2e"`, `pg_dump` 14, `prisma format`, título de `post.M39.rls` | 🟢 / ⚪ | `[CF6-MIG39-4]` fija 42501; LEG al final; LEG-FIX curó las fixtures; no correr `prisma format` (reformatea 730 líneas) |
| W0-REV-1..3 | baja | `cf6-sup-mig`, guard de aislamiento | 🟢 INT-W1 | Nombre del CHECK y rama del guard en cada rechazo; caso «sin el modelo»; 42501 fijo |
| W0-REV-4 | info | fechas de M39 | 🟢 DOC | «Aplicada en local el 18-nov (timestamp 21-nov)» en el RUNBOOK |
| SUP-ARCH-H1 · H3..H5 | media / info | `archivePatientAccount(…, opts)` | 🟢 | `platform` exige actor e `inTx`; reusa `portal_account_archived`; copy propio para staff |
| SUP-ARCH-H2 · SUP-UI-USR-H1 | baja | restaurar una cuenta deshabilitada antes | 🟡 | Queda habilitada (`archived_check`); el confirm de archivar lo avisa; el de «Restaurar cuenta» no (el DTO no lo trae) |
| SUP-G-H1 · ZA-6 | media / baja | `arc-no-hard-delete` | 🟢 SUP-G / ZF1 | Regex del importador ampliado; `[ARC-G10]`, `tx["x"].delete`, `upsert` y `UPDATE "AuditEvent"` crudo (`[CF6-SUP-ZF1-11]`) |
| SUP-G-H2..H5 | info | guard | 🟢 | Tablas exportadas para las mutaciones; G7..G9 dados vuelta en INT-W2; sitios ≠ ejecuciones; `ALLOWLIST` = 29 |
| SUP-G-H6 | baja | residual del guard | 🟡 ZA | Delegado en variable o acceso dinámico, `$executeRaw` armado: ZA lo miró con grep (0) |
| LEG-K-H1..H6 | info / media | `lib/legal.ts`, `pre.LEG.notice` | 🟢 | `LEGAL_NOTICE_MIN_DAYS`; `completed` con `payload.version`; tipo ancho del historial; `aaipRegistration` |
| SUP-TOK-H1..H3 · H5..H7 | media / info | link de confirmación | 🟢 | Respuesta neutra; contador; token canónico; `EmailLog` con `entity` del pedido; mail sin el consultorio que borró |
| SUP-TOK-H4 | baja | `issueErasureConfirmation` | 🔴 backlog | Re-chequeo de cuenta escrito inline (duplica el rechazo de SCOPE); ERASE vuelve a chequear bajo lock |
| SUP-SCOPE-H1 | media | C-SUP1 / `linkPatientCas` | 🟢 SUP-SCOPE (+ 🔴 limpiar el rastro al revincular) | Con el `OR` literal, la supresión de U borraba la ficha de V (`[CF6-SCOPE22]`) |
| SUP-SCOPE-H3..H6 | baja / info | alcance | 🟢 | Seña asignada = BOOKING_PAID; hash sin HMAC; copy de SCOPE revisado en ZB; DOCUMENT ⇒ CLINICAL_NOTE |
| LEG-FIX-H1..H3 | baja / info | fixtures E2E | 🟢 | `termsVersion: LEGAL_VERSION` también en la rama `update`; Docker sin filas `"e2e"` |
| LEG-TXT-H1 · H4..H6 · H9 | info | v2 | 🟢 / ⚪ | Microsoft entre los push; cartel; `nextLegalBanner`; TXT1 se reescribe en el push B |
| LEG-TXT-H2 · H7 · H8 | media / baja | v2 | 🔵 abogado (A9, A10, A18) | Push y YouTube como «subencargados»; retención sin número; desde cuándo corren los plazos |
| LEG-TXT-H3 | info | rótulos citados en el v2 | 🟢 ZF2 (ZB-5) | El v2 cita «Dar de baja y suprimir» |
| LEG-DOC-H2 · H3 | media | incidentes; backups locales | 🔴 Martin / abogado (A15, Anexo E) | Sin procedimiento escrito de incidentes; copias `db:prod:backup` sin retención ni cifrado definidos |
| LEG-DOC-H4..H8 · H10 | baja / info | informe | 🟢 / ⚪ | Upstash, menores (A16), baja con 2FA, sin purgas, A14-A17 sumadas, A6 |
| LEG-DOC-H9 · ZB-19 | info | Anexos B, C y D | 🟢 DOC | Anexo B como quedó el v2; Anexo C = plantilla final literal; Anexo D 1, 2, 5, 6 = constantes (`[CF6-SUP-UIL3]`) |
| W1-REV-1 · W1-REV-2 · W1-REV-4 | media / baja | «Lo que queda» del v2 e informe; lista de los Términos v2 | 🟢 INT-W1 | Dos grupos (base vs backups / mails); `toMasked`; EVA, caso clínico y OS |
| W1-REV-3 | baja | `next/privacidad-content.tsx` «retención» | 🔴 push A | «No borramos datos por el paso del tiempo» es un universal que la misma lista desmiente: se ajusta con el texto final del abogado (Anexo B lo dice) |
| W1-REV-5 | baja | v2 sin props | 🟢 LEG-PUB / LEG-UI | `/proxima` y vistas previas con `version`, `versionLabel` y `banner` de `LEGAL_NEXT` |
| W1-REV-6 · SUP-ERASE-H8 | baja | mail de resultado | 🟢 SUP-ERASE | Un consultorio que borró y conservó va solo entre los que conservan (`[CF6-ERASE12]`) |
| W1-REV-7 | info | `bundle-groups.mjs` | 🔴 backlog | La regex también clasifica `/terminos/confirmar` (no existe) |
| W1-REV-8 · W1-REV-9 · SUP-ERASE-H9 · SUP-PLAT-H3 | info | conteo por ficha; corte después de S3 | 🟢 | `deleteMany.count` exacto o «busy»; la tarjeta dice «La cuenta ya quedó archivada; probá de nuevo» |
| W1-REV-10 · W1-REV-11 | info | reenvíos; `[CF6-ARCH3]` | ⚪ | — |
| INT-W1-H1 | media | `[FC-3h]`, `[HCR-RAT3]` | 🟢 INT-W1 | «fichas clínicas» y fila con motivo en `HCR_READ_ALLOWLIST` (la suite entera, no por patrón) |
| INT-W1-H2 · H3 | info | `[CF6-MIG39-3]` | ⚪ | Orden de los CHECK por nombre; mensaje de 23502 |
| LEG-GATE-D1 | media | `acceptPortalLegalUpdate` | 🟢 `[CF6-LEG-G4]` | El `where` exige `termsAcceptedAt` no nulo (un POST armado no incorpora sin datos) |
| LEG-GATE-H1 · H3 · H5..H7 | media / info | gate y re-aceptación | 🟢 INT-W2 / INT-W3 | Render sin `termsVersion`; C-LEG5 en una regla; vuelve al link exacto; bytes medidos |
| LEG-GATE-H2 | media | baja después de la vigencia | 🔵 → INT-W2-D2 | Arriba |
| LEG-GATE-H4 · ZB-21 | info | `<title>` estático de la re-aceptación | 🟡 ZB | Se cierra así (el `<h1>` lo dice; `generateMetadata` suma una lectura por request) |
| SUP-PUB-H1 | media | `/privacidad/confirmar` | 🟢 | Isla de cliente: el envío nativo con `no-referrer` sale con `Origin: null` y Next da 500 |
| SUP-PUB-H2..H6 | media / info | `[LG-3]`, cupo, copy, headers | 🟢 INT-W2 / ZF1 / SUP-E2E | `CLIENT_ISLANDS`; cupo antes de leer; copy de ZB-16/17; headers reales en `[CF6-SUP-E2E3]` |
| SUP-ERASE-H1 · H2 · H4 · H6 · H10 · H12 | media / info | núcleo | 🟢 | Firma con `PlatformActorRef`; vista previa sin efectos antes del ban; más conservador en el paso 8; `[CF6-SUPG3]`; deshacer un import con la ficha borrada no falla (`[CF6-ERASE14]`) |
| SUP-ERASE-H3 | media | lote del import | 🟢 CF6d QF-SUP + ZF1 | Encabezado y nombre del archivo vaciados por contenido (`[CF6D-SUP3]`, `[CF6D-ZF1-9]`) |
| SUP-ERASE-H5 | info | copy de la ejecución | 🟢 ZB / ZF1 | Revisado; la campana con el flag apagado cambió con ZB-2 |
| SUP-ERASE-H11 | info | proceso que muere entre commit y `finalize` | 🟡 (constancia 🟢 ZA-3) | La constancia se reconstruye y reintenta; el mail al titular, las campanas y el aviso a la agenda se pierden |
| SUP-PORT-D1 · W2-REV-1 | media | pedido vivo de Plataforma | 🔵 → INT-W2-D1 | Arriba |
| SUP-PORT-D2 | media | aviso `lead_received` a la bandeja | 🟡 (A4) | Residuo fuera de la base con nombre y email del titular |
| SUP-PORT-D3 · D4 · H2..H4 | baja / info | hilo del portal, staff, doble envío, busy | 🟢 / 🟡 | Mensaje fijo sin datos; `staff_history` rechaza todo; doble envío por el lock; 55P03 → busy (sin test propio) |
| SUP-PORT-H1 | info | pedido commiteado antes del archivado | 🟡 | Por el orden literal del contrato; el reintento entra por `already` |
| SUP-PLAT-D1 · D2 · D4 · H2 · H5 | media / info | Plataforma | 🟢 | `staff_account` al vincular; `scope_view`; EXECUTED devuelve el resultado; 8 filas en el guard; cierre con los 6 motivos |
| SUP-PLAT-D3 · SUP-UI-D3 · ZA-9 | media | email de la cuenta en el DTO | 🟡 ZA | Se deja: el server re-verifica; minimizar con `emailHash` es opcional |
| SUP-PLAT-H1 · W2-REV-7 | baja | conteos de `PlatformAuditEvent` sin filtrar por acción | 🔴 backlog (tests) | `[CF6-ERASE8]` y `cf6-sup-archive` pueden dar 1 si corren con `cf6-leg-notice`; no salió en ningún gate |
| SUP-PLAT-H4 · SUP-UI-D4 · SUP-UI-USR-D3 · SUP-UI-PORT-D1 · INT-W2-D2 · INT-W3-D1/D2 · SUP-PUB-H4 | baja | copy sin literal de contrato | 🟢 ZB / ZF1 / ZF2 | Revisados por ZB; ajustados con ZB-1, 3, 4, 8, 10-17, 20 |
| LEG-NOTICE-D1 · D2 · D5 · D6 · H6 · H7 | media / info | aviso | 🟢 | Destinatarios; reserva; espera de 10 min; `stale_version`; tests con cuentas propias; simulación del completo |
| LEG-NOTICE-H2 · D3 · D4 | media | aviso | 🔵 | Arriba |
| LEG-NOTICE-H1 | media | 40 mails en serie | 🟡 ZA | Con 429 de Resend, los toma el reintento; si pasa en prod, espaciar por `retryAfterSec` |
| LEG-NOTICE-H3 | baja | estado del aviso | 🟢 LEG-UI | `getLegalNoticeStatus` (`lib/platform-legal-read.ts`) |
| LEG-NOTICE-H4 · ZB-18 | baja | «dar de baja tu cuenta» al equipo | 🟢 ZF1 | Párrafo solo para el equipo después del literal (`[CF6-LEG-ZF1-2]`); va a A13 |
| LEG-NOTICE-H5 | info | viñetas del mail | 🟢 DOC | Anexo C con el texto final |
| W2-REV-2 | media | baja después de la vigencia | 🔵 → INT-W2-D2 | Arriba |
| W2-REV-3 | baja | `linkPrivacyTicketAccount` con una cuenta del equipo | 🔴 backlog | Cada clic crea otro pedido `CLOSED staff_account` (no idempotente) |
| W2-REV-4 | baja | `executeErasure` sin perfil | 🔴 backlog | Saltea `confirmEmailMatches` (el núcleo igual responde `not_found`) |
| W2-REV-5 · INT-W2-H3 | baja | campanas por `contains` | 🟢 ZF1 → ZA-1 | Arriba |
| W2-REV-6 · ZA-5 | baja | ban sin supresión | 🟢 ZF1 | Ban después de S3 con re-chequeo (`[CF6-SUP-ZF1-5]`) |
| W2-REV-8 | info | paso 11 vs `entityId` del aviso | 🔴 backlog | Con email cambiado, queda el `EmailLog` del aviso con la casilla vieja (A4) |
| W2-REV-9 · W2-REV-10 | info | orden; mocks | ⚪ | — |
| INT-W2-H1 | media | hilos del paso 10 por `leadEmail` | 🟢 INT-W2 | ILIKE con `_` / `%` arrastraba el ticket de otra persona; `emailEqualsFilter` + filtro exacto (`[CF6-ERASE11]`) |
| INT-W2-H2 | baja | `whatsapp-guard` | 🟢 INT-W2 | Fila con motivo para los `deleteMany` del paso 8 |
| INT-W2-H4 · SUP-UI-PORT-H3 · SUP-UI-H5 · LEG-PUB-H1 · LEG-UI-H4 · W3-REV-12 | info | bytes | 🟢 ZG | Medidos en el gate |
| SUP-UI-USR-D1 · D2 · H2 | baja / info | «Archivar cuenta del portal» | 🟢 | Corte del núcleo; error inline; mock en `platform-users` |
| SUP-UI-PORT-H1 · H2 · H4 · H5 · D2 · D3 | info / media | hoja del portal | 🟢 INT-W3 / SUP-E2E | Filas del guard; checkbox por nombre en `arc-archivados`; mocks; «fichas clínicas»; casillas que se limpian |
| SUP-UI-D1 · D2 · H1..H4 | info / baja | tarjeta | 🟢 | Actions por prop; plazo sin feriados (A18); `accountBusy`; resultado en conteos; `scope_view` a pedido |
| LEG-PUB-D1 · D2 · H2..H4 | info | `/proxima` y casilla | 🟢 INT-W3 | Aviso fuera del `<label>`; rutas literales; una sola regla; meta `noindex` |
| LEG-UI-D1 · D3 · D4 · H3 · H5 | info | Plataforma › Legales | 🟢 / ⚪ | Completo sin botón; loop en un `run`; `platform.read`; seq scan aceptable; QA |
| LEG-UI-D2 | media | aviso empezado con < 15 días | 🟢 CF6d QF-UIX | «Seguir mandando» con confirm (`[CF6D-UIX4]`) |
| LEG-UI-H1 · ZA-4 · INT-W3-H2 | baja | «Sin entrega» fantasma | 🟢 ZF1 (cuenta suprimida) · 🔴 backlog (destinatario que dejó de serlo) | `[CF6-LEG-ZF1-1]` |
| LEG-UI-H2 | baja | «Faltan N» antes del primer envío | 🔴 backlog | Exportar un conteo del núcleo |
| W3-REV-1 | media | copy falso con la cuenta `staff_history` | 🟢 INT-W3 + ZF2 (ZB-4) | `eraseRefusedStaff` reemplaza al error (`[CF6-SUP-UIP3]`, `[CF6-SUP-E2E8]`) |
| W3-REV-2..W3-REV-9 · W3-REV-11 | baja / info | tarjeta, hoja, Legales | 🟢 ZF2 (ZB-6..9, 10, 3, 14, 11, 15) | Confirmar antes de «Suprimiendo…»; cierre en CONFIRMED; plurales; hint del email; vocabulario; progreso con rechazo; IDs internos fuera |
| W3-REV-10 | info | ejecución real de la tarjeta | 🟢 SUP-E2E | `[CF6-SUP-E2E4]` afirma el POST con el `scopeHash` y el email tipeado |
| INT-W3-H1 | baja | `[BO3-A]` | 🟢 INT-W3 | «Legales» en el orden del shell |
| INT3-ORQ-H1 | media | `lib/portal-erasure.ts` | 🟢 orquestador | Doble envío con la cuenta ya archivada respondía «sesión vencida»; ahora decide bajo el lock (`[CF6-INT3-PORT]`) |
| LEG-E2E-D1 | info | gate en E2E | 🟢 | Fila con versión vieja en la base; el `beforeAll` exige `draft` |
| LEG-E2E-H1 · ZA-8 | info | `ForbiddenError` en logs de `/plataforma/*` | 🔴 backlog (fuera de CF6c) | Ruido sin fuga; filtrar en Sentry solo los de las pages de `/plataforma` |
| SUP-E2E-H1 · H2 | info | fixture y `route.fetch` | 🟢 DOC (TESTING) | Ids UUID para Auth; leer el body de una action con `page.route` |
| SUP-E2E-H3 · ZG-2 | info | GoTrue falso / constancia en E2E | ⚪ QA manual | Login real tras la supresión (id nuevo) y la constancia con Resend o Mailpit: [QA «CF6c»](QA.md) |
| SUP-E2E-H4 · ZG-4 | info | `bundle-baseline.json` | 🟢 ZG | Solo `/portal/incorporacion` regrabado a mano (102,4 → 111,5); `/plataforma/mensajes/[id]` +6,5 % sobre la base vieja, bajo el ratchet |
| SUP-E2E-D1 · D2 | info | E2E | ⚪ | Token sembrado; step-up con código de recuperación |
| ZB-1 | media | copy de la hoja con el flag | 🟢 ZF2 | «Hoy tus fichas no se borran…»; `[CF6-ZB1]` obliga a reescribirlo al prender el flag |
| ZB-2 | media | mail y campana con el flag apagado | 🟢 CF6d QF-SUP (mail) · 🟢 ZF1 (campana) | `[CF6-TOK-M5]` con el texto nuevo |
| ZB-3..ZB-17 · ZB-20 | baja | copy y UX | 🟢 ZF1 / ZF2 | `[CF6-SUP-ZF1-8..10]`, `[CF6-ZB14]` y los render de CF6c |
| ZA-1 | media | campanas del paso 8 | 🟢 ZF1 · ✅ aprobado por Martin el 18-nov | Arriba |
| ZA-2 | baja-media | `emailLog` del paso 8 | 🟢 ZF1 | `[CF6-SUP-ZF1-2]` |
| ZA-3 | media | constancia | 🟢 ZF1 + ZG + DOC · 🔵 consola (decidido 18-nov: Martin setea `PLATFORM_INBOX_EMAIL` antes del push) | `no_inbox`, constancia con identidad y fechas, reintentable; RUNBOOK «Repetir supresiones después de un restore» |
| ZA-7 | baja | `platform-admin-guard` | 🟢 ZF1 | Primera sentencia y clave exacta (`[CF6-SUP-ZF1-12]`) |
| ZA-10 | info | canje ∥ cierre | ⚪ QA | Al cerrar un CONFIRMED por link, avisarle al titular por el ticket |
| ZG-1 | info | `[PP-OTP6]` rol service | ⚪ intermitente | Fuera de CF6 (TESTING «Intermitentes») |
| ZG-3 | info | `/agenda` 179,9/180 | ⚪ | Lo próximo que entre a su first load resta antes de sumar |
| ZG-5 | info | `error.jpeg` | 🔵 Martin | Arriba |

### <a id="ronda-cf6d"></a>Ronda CF6d (18-nov): QA y feedback del cliente antes del push único (M40, ADR-055)

Cuarta tanda de CF6 (plan `~/.claude/plans/necesito-que-asumas-el-prancy-rossum.md` §37; diseño en `wip-20/cf6d-design.md`,
brief en `wip-20/brief-cf6d.md`). El detalle sesión por sesión está en `wip-20/cf6d-hallazgos.md` y `wip-20/cf6d-handoffs.md`.
Las sesiones `QF-*` (no son las «QA-M/QA-E» de T6/T7), los `W0..W3-REV`, `INT-W1..W3` y `ZA/ZB/ZF1/ZF2/ZG/DOC` de esta ronda
son **de CF6d**: no son los de CF6a, CF6b, CF6c, BC1-BC4, F1, PP ni CZ.

Qué hizo: las decisiones de Martin del 18-nov sobre CF6a/b/c (asentadas en sus tablas, arriba) y los 6 ítems del cliente
(§37.1): «Nota del consultorio» (M40, ADR-055) y el import (nota por fila, «No importar», «Ya importados», «Aplicar a
todas»), «Mi perfil», sede y turnero en el celular (contra `error.jpeg`), alta del portal precargada y sin el error de 1 s.

En `develop`, **sin push**:
- `2cb370b` (W0, QF-MIG = **M40** `cf6d_nota_consultorio`, sus gates y las decisiones del 18-nov en AUDIT)
- `ad054c4` (W1: QF-K, QF-LK, QF-PSM, QF-PORT, QF-PUB, QF-HCR, QF-PRF, QF-UIX)
- `e40feae` (W2: QF-STG, QF-ACT, QF-COMMIT, QF-PAT, QF-SUP, QF-LEAK)
- `a53ef31` (W3: QF-UR, QF-UC, QF-UP, QF-GRD, más QF-STG2)
- `2ef86cd` (W4: QF-E2E-A, QF-E2E-B)
- Z (ZA, ZB, ZF1, ZF2, ZG y DOC) sin commit al escribir esto: 44 archivos modificados + `tests/integration/cf6d-zf1-redact.test.ts`.

M40 está aplicada solo en el Docker local (68 migraciones) y sale con el **push único de CF6, quinta y última** (M36 → M37 →
M38 → M39 → M40; [RUNBOOK «Push único de CF6»](MIGRACIONES-RUNBOOK.md#push-cf6) y «M40 en prod»): antes del deploy y **sin
importaciones abiertas** (`pre.M40.activity`). Flags sin cambios: `TENANT_RECORD_ERASURE_ENABLED = false`, `LEGAL_VERSION =
"2026-10-31"`, `LEGAL_NEXT.status = "draft"`. El modelo está en ARCHITECTURE «CF6d» (ADR-055 y las enmiendas de ADR-047,
ADR-052, ADR-054, C-CZP4, C-EJP13, C-RM5, C-PSM16 y legales), la seguridad en SECURITY §36 y el QA en [QA «CF6d»](QA.md).

**Gate ZG (18-nov) ✅ — gate final de CF6 + CF6d.** HEAD `2ef86cd` + el árbol de ZF1/ZF2 + lo de ZG, en serie, un comando
pesado por vez. Build y E2E en copia aislada (`git archive` + rsync sin `.env*`, `find` = 0, `diff -rq` idéntica,
`node_modules` con `cp -cR`, los dos locks, todo borrado al final).
- `tsc` 0, `guard:isolation` OK, `next lint` 0 errores (los 3 warnings viejos), `check:actions` OK (556 ids, manifest 577).
- Unit: 873 archivos, 13.110 en UTC y 13.110 en AR.
- Integración: app 6.431 + 27 skip (516 archivos), owner 6.374 + 83 skip con **1 rojo** (`[CF6D-STG3]` (a) plan genérico:
  falso rojo del matcher, ZG-1, arreglado en el test; después 2/2 ×3 en owner y 2/2 en app y service), service 6.431 + 27
  skip a la primera.
- `migrate deploy` / `status`: 68, al día. `--post` local: **174 PASS · 0 WARN · 0 FAIL · 3 SKIP**. `--pre` local
  informativo: 56 PASS · 5 WARN (M36-M40 ya aplicadas) · 1 FAIL (`pg_dump` 14.18, del entorno) · 29 SKIP; `pre.LEG.portalTerms`
  y `pre.LEG.notice` PASS. `migrate diff`: las 41 aceptadas (M40 no suma).
- `perf:bundle` 0 rutas pasadas (117): `/agenda` **179,9**/180 · `/pacientes/[id]` **178,1**/180 · `/pacientes/importar/[batchId]`
  164,6 · `/dashboard` 159,4 · portal máx. 117,4/125 · públicas máx. 115,1/120 · turnero 124,3/135 · Plataforma máx. 156,7 ·
  `/tv` 117,4/125.
- E2E completa (4 proyectos): **349 ✓ · 9 skip · 0 ✗ · 0 flaky** (20 min), a la primera; `cf6d-ui` 14/14 con `[CF6D-E2E5g]`
  y `[CF6D-E2E5i]` activos; `mb2-desk`, `mb2-tablet`, `brand` y `mb2-tap-audit` verdes sin subir conteos; `[HCR-E2E5]` e
  `[IMP-E2E-4/8]` verdes a la primera.
- `tests/perf`: 84 verdes; `compare.ts` sin regresiones fuera de umbral (118 escenarios, 88 nuevos); `agendaPayloadBytes`
  327.633 / 400.000.

<a id="cf6d-18nov"></a>**Decisiones de Martin del 18-nov (asentadas en las tablas de CF6a, CF6b y CF6c; qué hizo CF6d).**

| ID (ronda) | Decisión | Hecho en CF6d |
|---|---|---|
| ZA-2 (CF6a) | Arreglar ahora, con repro primero | QF-LK: los dos ciclos 40P01 reproducidos con dos conexiones y cerrados (advisory + `FOR KEY SHARE`, 2 sentencias), `[CF6D-LK1..4]` |
| ZG-5 · ZG-4 (CF6a) | Arreglar el harness de HCR ahora | QF-HCR: cuerpos leídos en Node; lectura fallida = sin inspeccionar (`[CF6D-HCR1..2]`) |
| ZB-4 (CF6a) | Un solo chip «Creado por X» | QF-UIX (`[CF6D-UIX1]`) |
| ZB-12 (CF6a) | Texto completo del confirm | QF-UIX (`[CF6D-UIX2]`) |
| P0-DOC2-H1 · P0-PRE-H4 (CF6a) | Los hace Martin antes del push | Consola: bucket `exercise-media` ampliado y `pg_dump` 17 (RUNBOOK paso 1) |
| D-INT-W1-1, D-INT-W2-1 + ZA-4, PSM-DEP-D3, PSM-PAYR-D6, PSM-K2-H1, D-K1-1 (CF6b) | Se mantienen | — |
| W2-REV-7 (CF6b) | Finalizar perdona la seña PENDING | QF-PSM (`[CF6D-PSM1]`) |
| ZA-3 (CF6b) | Solo ACTIVE/AUTHORIZED → PAID salda la seña | QF-PSM, línea literal (`[CF6D-PSM2]`) |
| ZB-18 (CF6b) | Confirm según el motivo prendido | QF-UIX (`[CF6D-UIX3]`) |
| INT-W2-D1, INT-W2-D2, LEG-NOTICE-H2, LEG-NOTICE-D3, LEG-NOTICE-D4 (CF6c) | Se mantienen; **ZA-1 aprobado** | — |
| ZA-3 (CF6c) | Martin setea `PLATFORM_INBOX_EMAIL` antes del push; el `no_inbox` queda | Consola (RUNBOOK paso 1) |
| ZB-2 (CF6c) | Texto nuevo del mail con el borrado apagado | QF-SUP (`[CF6-TOK-M5]`); A6 de LEGALES-ABOGADO |
| SUP-ERASE-H3 (CF6c) | Ahora, por contenido del encabezado | QF-SUP + ZF1 (`[CF6D-SUP3]`, `[CF6D-ZF1-9]`) |
| LEG-UI-D2 (CF6c) | «Seguir mandando» un aviso empezado, con confirm | QF-UIX (`[CF6D-UIX4]`) |

<a id="cf6d-orquestador"></a>**Decisiones técnicas del orquestador en Z** (sobre lo que dejaron INT-W1/W2; se aplicaron, pero
Martin no las confirmó: van también al recap de abajo): W2-REV-4 **sí** (el catch del tramo del commit loguea solo `name` y
`code`) · W2-REV-5 + QF-SUP-D1: **criterio estricto** por nombre en la supresión (se mantiene) · QF-SUP-H1 **sí** (`fileName`
del lote en NULL en la misma tx) · QF-PAT-H4: la nota **se puede editar** en una ficha archivada (se mantiene) · QF-PSM-H1
**sí** (al cerrar el plan se anula el link vivo de «Seña del plan») · QF-PRF-H1 **sí** (`key={rawTab ?? ""}`) · QF-E2E-B-H1 y
H2 **sí** (ZF2) · W1-REV-5 aceptado («… en [Mi perfil].» sin comillas).

<a id="cf6d-decisiones"></a>**Lo que decide Martin** (cada fila tiene un default **ya aplicado en el código**; si no
contesta, queda el default).

| # | ID | Pregunta | Default aplicado | Recomendación |
|---|---|---|---|---|
| 1 | **ZA-4** (media, plata; QF-PSM-H2) | Un link del plan (o el de «Seña del plan») que **venció** y Mercado Pago igual cobró (`EXPIRED → PAID`): ¿salda la seña? | ✅ **Hecho antes del push (decidido por Martin el 18-nov: «si cobró, se saldó»):** `EXPIRED → PAID` también salda (`o.from === "EXPIRED"` en `lib/plan-deposit-settle-internal.ts:102`), con `[CF6D-PSM3]`. *(El default original decía que no; quedó superado.)* | Hecho |
| 2 | ZB (1) | Turnero en la compu, paso 1: hoy 2 profesionales por fila con la foto al costado; §37.1 decía «2 / 4» y C-QF-PUB solo fijó el celular | Así | **Dejarlo así**: al lado del resumen «Tu turno» la columna mide ~800 px y 4 tarjetas verticales cortan el nombre |
| 3 | ZB (2) · QF-UP-H3 | Una «Nota del consultorio» larga (hasta 2.000) en el hero a 390 empuja las pestañas | Entera | **Entera en CF6d**; recorte a ~6 líneas con «Ver toda» en una tanda de pulido si el cliente carga notas largas (exige una variante por tier) |
| 4 | ZB-5 · D-VX9 | La barra fija de la sede dejaba ver el texto del hero por debajo; ZB propuso blur, pero D-VX9 prohíbe `backdrop-filter` en superficies públicas | ZF2 la dejó **opaca** (`#f7fafd`, el fondo de la página) | **Dejarla opaca**; pedir una excepción a D-VX9 solo si la quiere translúcida |
| 5 | **ZF1-H1** (baja, plata) | Repreciar un plan a «sin precio» perdona la seña PENDING pero dejaba vivo su link (el mismo caso de QF-PSM-H1) | ✅ **Hecho antes del push:** `repricePlanInTx` anula el link vivo con el molde de QF-PSM-H1 (`cancelPlanDepositLinksOnCloseInTx` en `lib/plans-edit-internal.ts:279`), con `[CF6D-ZF1-12]` | Hecho |
| 6 | QF-GRD-H1..H6 | Diagnóstico dormido (4 componentes + 2 pantallas + `getPatientName`), código muerto de UI (`coming-soon`, `read-only-write-guard`, `portal-tabs`, `profile-change-form`) y 12 endpoints `"use server"` sin UI (cada uno con su gate, sin fuga) | En las allowlists de `cf6d-orphans` con motivo; nada borrado | **Conservar Diagnóstico** (decisión vigente de CF4); el resto en una tanda de limpieza (borrar el muerto, pasar los endpoints a no exportados; `adoptBookingSeries` solo si «adoptar una serie a un plan» sale del planning) |

<a id="cf6d-cierres"></a>**Cierres de filas de rondas anteriores** (además de las decisiones del 18-nov, arriba).

| ID (ronda) | Qué cerró | Evidencia |
|---|---|---|
| P0B-H17 (CF6b) | ZA-2 de CF6a | QF-LK |
| QF-UC-H1 = preexistente de BC4 (C-ARC4) | Obras sociales archivadas en el DTO del lote del import | INT-W3, `[CF6D-INT3-1]` |
| QF-E2E-B-H2 = preexistente de MB2-W2 (`737d9b9`) | Con la barra superior, el menú de cuenta y el «Más ▾» quedaban debajo del contenido | ZF2, `[CF6D-E2E5i]` |
| ZG-4 (CF6a) · `[HCR-E2E5]` | Ya no es intermitente: 5 corridas seguidas verdes | ZG-5 de CF6d |
| Ítems 1-6 del feedback del cliente (§37.1) | Nota al importar, «No importar», «Ya importado», «Aplicar a todas», 2 / 4 por fila, la foto («Mi perfil»), el turnero en el celular, el alta del portal precargada y sin el error de 1 s | Esta ronda, QA «CF6d» |

<a id="cf6d-hallazgos"></a>**Hallazgos** (🟢 cerrado · 🟡 aceptado o default · 🔵 decide Martin, arriba · 🔴 backlog · ⚪ info).

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| QF-MIG-H1 | media | foto de «Ya importados» | 🟢 QF-STG2 (`[CF6D-STG3]`) | Con estadísticas viejas el planner recorría el índice de M33b entero por paciente |
| QF-MIG-H2 | baja | `[CF6D-MIG4]` | ⚪ | El ANALYZE dentro de la tx con ROLLBACK actualiza `reltuples` (no transaccional); solo el Docker local |
| QF-MIG-H3 | baja | `pg_dump` 14 | 🔵 ambiente | = P0-PRE-H4: `pg_dump` 17 en el `PATH` antes del push |
| QF-MIG-D1..D3 | info | precheck de M40 | 🟡 | `pre.M40.activity` WARN con lotes en curso o borradores de < 30 min; `pre.M40.targets` exige las 21 columnas exactas de M30; `post.M30.*` acumulan con `m40Applied` |
| W0-REV-1 · W0-REV-2 | baja | `m40ColumnsCheck`, `[CF6D-MIG5/6]` | 🟢 INT-W1 | Índice hecho a mano sobre las columnas nuevas → FAIL; casos «sin M40» de los acumulados |
| W0-REV-3 | baja | RUNBOOK, reintento de M36..M40 | 🟢 DOC | Antes del `resolve`, `pre.migrations.failed` da FAIL esperado: el procedimiento del push lo dice |
| W0-REV-4 | info | dueños, `[CF6D-MIG4]` | ⚪ | Cambios previstos fuera de la lista; MIG4 prueba que el índice es elegible, no que el planner lo elija |
| QF-PSM-H1 · W1-REV (apoyo) | baja | cerrar el plan con link vivo de la seña | 🟢 ZF1 (decisión del orquestador) | Cancelar, finalizar o archivar anula el link de «Seña del plan» (`manual`, la preferencia se vence después del commit; `[CF6D-ZF1-10/11]`) |
| QF-PSM-H2 → ZA-4 | media | `EXPIRED → PAID` | 🟢 hecho antes del push | Arriba |
| QF-PSM-H3 · QF-PSM-D1 | info | duplicado del plan, lector del portal | ⚪ | Coherentes con la decisión; sin cambio |
| QF-PORT-D1..D5 | baja | precarga del alta | 🟡 | Celular AR sin 0 ni 15, DNI como lo cargó el consultorio; `slug` ajeno → regla «exactamente una»; campo por campo; «navegando» sin timer; si la lectura falla, sin precarga y log sin PHI |
| QF-PORT-H1 | baja | `hooks/use-light-save.ts` | 🔴 backlog | El hook no sabe de «navegando»: hoy lo garantizan el ratchet y `tsc` |
| QF-PORT-H2 · H3 | info | barrido, bundle | 🟢 / ⚪ | 6 actions que redirigen, las 3 del contrato tenían el bug; isla de 3.739 B gz |
| QF-PUB-D1..D5 | baja | sede y turnero | 🟡 | Foto de 72 por `zoom` (Firefox < 126 la deja en 96); un bloque `max-width: 560px`; colores del stepper; «y N más» en `sede-page.tsx`; tarjeta centrada con botón a todo el ancho |
| QF-PUB-H1 · H2 | baja / info | bundle, orden del header | 🟢 ZG / ⚪ | 0 kB de JS (turnero 124,3, `/[slug]` 101,6) |
| QF-LK-H1 | media | `lib/plan-lock.ts` | 🟢 QF-LK | ZA-2 de CF6a confirmado por repro y cerrado |
| QF-LK-H2 · H3 | info | familia de ciclos | ⚪ | KEY SHARE cierra la familia; forma residual teórica sin caso en el repo |
| QF-LK-D1 · D2 | info | primitiva, `[CF6D-LK4]` | 🟡 | Advisory por `lockPlanPatient`; deadlocks por `pg_stat_database` (toda la base) |
| QF-LK-H4 | info | `plans-move` (service) | ⚪ intermitente | Errores de conexión con otra sesión en el Docker; no salió en ZG |
| QF-UIX-H1 · H2 | info | núcleo del aviso, «Seguir mandando» | ⚪ | El núcleo ya dejaba seguir; con todos reservados y fallidos corre una vuelta vacía (inocuo) |
| QF-UIX-D1 · ZB-9 | baja | copy de «Seguir mandando» | 🟢 ZF2 | La tarjeta ya no se contradice («la vigencia prevista (el …) está a menos de 15 días…») |
| QF-UIX-D2 | baja | `continue_late` con la vigencia ya cumplida | 🟡 | Se ofrece igual; el push B sigue frenado por `pre.LEG.notice` (cortar el día de la vigencia es una línea) |
| QF-HCR-H1 · H2 | info | harness | 🟢 | Antes 410 lecturas fallidas contadas como limpias; después 0 sin inspeccionar en 567 cuerpos; `[HCR-E2E5]` 43 s → 5 s |
| QF-HCR-D1..D4 | info | harness | 🟡 | `expectNoLeak` estricto con ≥ 1 leída; qué se intercepta; lectura fallida aborta el pedido; seam de test |
| QF-PRF-H1 | baja | «Ayuda y soporte» estando en `/configuracion` | 🟢 ZF2 (decisión del orquestador) | `key={rawTab ?? ""}` en `<ConfiguracionClient>` |
| QF-PRF-H2 | baja | `MI_AGENDA_COPY.sectionProfile`, `photo` / `license` | 🔴 backlog | Sin uso; borrar con `ct-l-user-license` y `ph-s-user-photo` |
| QF-PRF-H3 · W1-REV-1 | media | `sede.module.css` breakpoint crudo | 🟢 INT-W1 | `@media (--k-desktop)`; con «modo tablet» forzado la sede va en 3 columnas (INT-W1-H2) |
| QF-PRF-D1 · W1-REV-5 | baja | «… en [Mi perfil].» | 🟢 aceptado (orquestador) | El link no lleva comillas (molde de «Avisos») |
| QF-PRF-D2..D4 | baja | menús, entrada, intro de la foto | 🟡 | «Mi perfil» en el menú del topbar para todos (soporte cae en otra pestaña); Secretaria sin delegaciones entra por «Mi perfil»; intro «Es tu avatar en la app…» |
| QF-K-D1 | baja | `normalizeOfficeNote` | 🟡 | Un CR suelto también es salto de línea (`[CF6D-K1]`) |
| QF-K-D2 · W1-REV-6 | baja | resultado del reporte | 🟡 / 🟢 DOC | «Marcado «No importar»» (literal de C-QF-IMP9) y no «No importado» de §37.1; el QA quedó alineado |
| QF-K-D3 · QF-K-D4 | info | copy sin literal, forma de `summary.ready` | 🟢 ZB-11 / 🟡 | Revisados por ZB; el server agrupa por unidad y reduce |
| QF-K-H1 · W1-REV-3 | baja | fixture con `imported` | 🟢 INT-W1 | `tsc` 0 |
| QF-K-H2 | baja | textos viejos fuera de dueño | 🟢 QF-UR + ZF2 (ZB-10) | «No se importa» / «Volver a incluir»; comentarios del mapeo a «Ignorar columna» |
| W1-REV-2 | alta | `configuracion/page.tsx` sin `miPerfil` | 🟢 INT-W1 | Sin eso la pestaña no existía |
| W1-REV-4 | media | `ej-ejercicios.spec.ts` con los chips viejos | 🟢 INT-W1 + ZG | Verde en la E2E completa |
| W1-REV-7 | baja | ratchet `[CF6D-PORT-R2]` | 🔴 backlog | No ve `redirect` con alias ni dentro de un helper (0 casos hoy) |
| W1-REV-8 · INT-W1-H1 · INT-W2-H2 | info | `[CF6D-LK4]`, intermitentes | 🟢 DOC | TESTING: `cf6d-lk` se corre solo (~30 s, deadlocks de toda la base); `public-booking` y otros por corte de conexión |
| W1-REV-9 | info | proceso | ⚪ | Algunos tests no nacieron `it.fails` (con evidencia de rojo) |
| INT-W1-H2 | info | sede con «modo tablet» | 🟢 DOC | 3 columnas a ≥ 1024 con `ks_ui` tablet (ARCHITECTURE «CF6d») |
| QF-COMMIT-D1..D3 | baja | commit con nota | 🟡 | `NOTE_KEPT` solo en filas que traían nota y con otro texto; `.reactivate` también suma `officeNote`; audit con `auditInTx` en loop |
| QF-COMMIT-H1 · W2-REV-1 | media | barra vs resultado (SAME con nota) | 🟢 INT-W2 | `noteFill` en SQL con el alias corregido (`[CF6D-ACT3]`) |
| QF-COMMIT-H2 | baja | perf del commit con nota en todas las filas | 🔴 backlog | Sin medir (estimado < 1 s por tramo, techo 8 s) |
| QF-COMMIT-H3 | info | tramo en filas vs barra en unidades | ⚪ | Ya era así |
| QF-ACT-D1..D4 | baja | actions del import | 🟡 | `prevImported` de `data.prevImport` (+0); la nota de fila sube la versión aunque sea igual y vale en una descartada; forma Prisma de «Errores…»; coincidencias por `$queryRaw` con el booleano |
| QF-ACT-H1 | baja | `needsReview.tab` | 🟢 QF-ACT | Un «ya importado» frenado mandaba a la pestaña equivocada |
| QF-ACT-H2 · QF-PAT · QF-UR-H1 · QF-UP-H2 · W3-REV-3 | baja | `server-surface-guard` | 🟢 INT-W2 / INT-W3 | Entradas puestas y sacadas al montar la UI |
| QF-ACT-H3 | info | tests que simulan la subida | 🟢 INT-W2 | `cf6d-act` + `cf6d-stg` juntos en los 3 roles |
| QF-STG-H1 · QF-STG2-H1 · ZA-8 | info | plan de la foto | ⚪ | Con cientos de lotes confirmados (o miles sin ANALYZE), mirar el plan; hoy decenas |
| QF-STG-H2 | media | re-subidas después de confirmar | 🟢 ZG | `imp-importar` y `ficha-import` no re-suben; `[CF6D-E2E2]` lo cubre |
| QF-STG-H3 · QF-UR-H2 · ZB-10 | baja | re-mapeo y «Ya importados» | 🟢 ZB | El re-mapeo solo se ofrece con `needsMapping` (todas ERROR): no hay decisiones que perder |
| QF-STG-D1..D3 | info | re-mapeo | 🟡 | La nota vuelve aunque la fila quede ERROR; `prevImport` ausente fuera de la líder; +1 sentencia en el re-mapeo |
| INT-W2-H1 · QF-STG2-D1 | media | forma de C-QF-IMP1 | 🟢 QF-STG2 | CTE + mapa `jsonb` vía InitPlan (enmienda de forma en ARCHITECTURE; el `LEFT JOIN` al CTE dio 4 s) |
| QF-STG2-H2 | info | ANALYZE de `[CF6D-STG3]` (b) | 🟢 DOC | Persiste en el Docker compartido: correrlo solo |
| QF-PAT-D1..D4 · D6 | baja | la nota en el perfil | 🟡 | Guardar mueve `updatedAt` (otro «Editar datos» abierto ve «La ficha cambió…»); sello monotónico; > 4.000 crudos = `tooLong`; copys; borrar lo inexistente no escribe |
| QF-PAT-D5 · ZB-8 | baja | nombre del editor | 🟢 ZF1 | «Usuario sin nombre» para cualquier rol (desvío mínimo del literal de C-QF-NOTE2) |
| QF-PAT-H1 · W3-REV-7 · ZA-2 | baja | columnas crudas en el RSC del perfil | 🟢 ZF1 | `PatientCore` las omite; `[CF6D-ZF1-5]` |
| QF-PAT-H2 · H3 | baja | fixtures, `PatientFullCore` | 🟢 INT-W2 | `tsc` 0 |
| QF-PAT-H4 | baja | nota en una ficha archivada | 🟡 (decisión del orquestador) | Se puede editar (como el domicilio) |
| QF-SUP-D1 · W2-REV-5 | baja | criterio por nombre del encabezado | 🟡 (decisión del orquestador) | Estricto: las celdas cubren el nombre completo; una ficha de 3 palabras con «Ana» y «Paz» en dos celdas no entra (sí por DNI, email o teléfono); la clave de teléfono puede coincidir con el DNI de otro (costo: re-subir un borrador) |
| QF-SUP-D2 | baja | borrador sin encabezado | 🟡 | No se puede re-mapear: hay que volver a subirlo |
| QF-SUP-H1 | baja | `fileName` del lote | 🟢 ZF1 (decisión del orquestador) | NULL cuando el encabezado o el nombre del archivo nombran a la persona (`[CF6D-ZF1-9]`) |
| QF-SUP-H2 · W2-REV-8 | info | lock del import en la supresión | ⚪ | Ventana de ms con un re-mapeo; un 40P01 con un tramo del commit cae en «busy» y se reintenta |
| QF-SUP-H3 · H4 | info | `result.scrubbed`, función privada | ⚪ | Los encabezados vaciados no se cuentan en la constancia; la comparación la cubre `[CF6D-SUP3]` |
| QF-LEAK-D1..D5 | info | guard de la nota | 🟡 | La action nombra la vista; la supresión = los 2 módulos; más estricto que el literal; sin `it.fails` (LEAK0 y B0 son el rojo); exime solo `"patient.officeNote.update"` |
| QF-LEAK-H1 | baja | `lib/bookings.ts` `listBookingsInRange` | 🔴 backlog | Lee la ficha con `include` (proyecta campo por campo): a `select` en la próxima sesión serial de `bookings.ts` |
| QF-LEAK-H2 · H3 | info | intermitente, componentes | ⚪ / 🟢 | No se reprodujo; QF-UP no nombra la vista en la página |
| W2-REV-2 | baja | allowlist de quién importa `patient-office-note-internal` | 🔴 backlog | `OFFICE_NOTE_SELECT` lee la nota sin nombrarla: un importador nuevo pasaría LEAK1/LEAK3 |
| W2-REV-3 · ZA-3 | baja | ratchet de lecturas sin `select` | 🟢 ZF1 | Turnero, `app/(portal)`, `app/(booking)`, `app/(sede)`, `app/api/portal`, mails, WhatsApp y exports; `update/create/upsert` usados (`[CF6D-ZF1-6]`) |
| W2-REV-4 | baja | `reportError` del commit | 🟢 ZF1 (decisión del orquestador) | Solo `name` y `code`, sin Sentry (`[CF6D-ZF1-4]`) |
| W2-REV-6 | info | texto de QF-ACT-D2 | 🟢 DOC | Con `needsMapping` todas las filas son ERROR: `setImportRowNote` las rechaza (el código está bien) |
| W2-REV-7 · ZB-7 | baja | > 4.000 crudos en `setImportRowNote` | 🟢 ZF1 | `OFFICE_NOTE_COPY.tooLong` (`[CF6D-ZF1-7]`) |
| W2-REV nit · ZF1-H3 | info | `noteLength` duplicado | ⚪ | No cambia nada |
| QF-UC-D1 · D2 | baja | barra y «Aplicar a todas» | 🟢 aceptado (ZB-11) | Una sola cifra «X no se importan»; «Aplicar a todas» con ≥ 2 y manda todos los grupos |
| QF-UC-D3 | info | `readySummary` exportada | 🔴 backlog | Volverla privada |
| QF-UC-H1 | media | obras sociales archivadas en el DTO | 🟢 INT-W3 | Preexistente de BC4 (`[CF6D-INT3-1]`) |
| QF-UC-H2 | info | tope 2.000 duplicado | 🔴 backlog | A un `*-constants.ts` |
| QF-UC-H3 · W3-REV-2 | media | la página pasaba la barra vieja | 🟢 INT-W3 | `readyBarCounts(summary)` |
| QF-UR-D1..D6 | baja | revisión del import | 🟡 (D3 y D6 aceptados por ZB) | «No importar» en la líder; «Nota» también en filas que ya traen nota; copy; aviso «la tuya no la reemplaza»; texto crudo al server; banner sky |
| QF-UR-H3 | info | render con `useTransition` | 🟢 DOC | TESTING |
| QF-UP-D1..D6 | baja | la nota en el perfil | 🟡 (D6 con el rótulo de ZB-2) | Drawer por `next/dynamic`; debajo de la fila de datos; borrar = vaciar con confirm; «Recargar» conserva el borrador; sin nota y sin poder editar no se pinta; copy |
| QF-UP-H1 | media | `patient-profile-admin` (mock) | 🟢 INT-W3 | `writableError` en el mock |
| QF-UP-H3 | baja | nota larga a 390 | 🔵 | Arriba (#3) |
| QF-UP-H4 · W3-REV-10 | info | bundles | 🟢 ZG | `/pacientes/[id]` 178,1 y el import 164,6, baseline regrabada a mano |
| QF-GRD-H1 | baja | Diagnóstico dormido | 🔵 | Arriba (#6; conservar) |
| QF-GRD-H2..H6 | baja | código muerto y endpoints sin UI | 🔵 | Arriba (#6; limpieza) |
| QF-GRD-H7 | baja | `controls.tsx:30` | 🔴 backlog | Comentario viejo sobre «Planes y pagos» de la Secretaria |
| QF-GRD-D1 · D2 | info | mapa por rol | 🟡 | `gatesFor` compilado con esbuild; soporte sin fila de menús |
| W3-REV-1 | alta | `refresh-ratchet` | 🟢 INT-W3 | `// refresh-ok` en el «Recargar» del Drawer |
| W3-REV-4 · ZA-7 | baja | `[CF6D-GRD2]` y `import type` | 🟢 ZF2 | Un `import type` a un `.tsx` no lo monta; caso sintético |
| W3-REV-5 | baja | `accessOf` copia el pegamento | 🔴 backlog | `configAccessFor` puro compartido y `gatesFor` exportado |
| W3-REV-6 | baja | `.then((m) => …)` en el analizador | 🔴 backlog | Cortar la búsqueda en el `)` del `.then` (solo puede esconder, nunca inventar) |
| W3-REV-8 · ZB-2 | baja | los dos Drawers de la nota | 🟢 ZF2 | Toasts sin punto, contador «2.000», rótulo «Nota del consultorio», «Cancelar» cierra directo |
| W3-REV-9 · ZB-1 | media | nota en una unidad en «No importar» | 🟢 ZF2 | El Drawer avisa que la nota llega a la ficha solo si la incluyen |
| INT-W3-H1 | info | QF-UC-H1 en INT-W3 | 🟢 DOC | `cf6d-act` 10 casos |
| QF-E2E-A-H1 | info | `getByRole("alert")` | 🟢 DOC | El anunciador de rutas de Next cuenta siempre 1 (TESTING) |
| QF-E2E-A-H2 | info | `ErrorsTable` sin `data-row` | 🔴 backlog (opcional) | Sin efecto para el usuario |
| QF-E2E-B-H1 | media | «Mi perfil» en la barra lateral | 🟢 ZF2 | `ProfileMenu` (chrome default de escritorio), avatar de 18 (ZB-6); en el mapa por rol; `[CF6D-E2E5g]` |
| QF-E2E-B-H2 | **alta** | menú de cuenta y «Más ▾» del topbar tapados | 🟢 ZF2 | Preexistente de MB2-W2, en prod: `.topbar { position: relative; z-index: 40 }` (debajo del backdrop del Drawer, 45); `[CF6D-E2E5i]`; `mb2-desk`, `mb2-tablet`, `brand`, `mb2-tap-audit` verdes |
| QF-E2E-B-D1 · D2 | info | `cf6d-ui` | 🟡 | Sin tag `@390` (fija sus anchos); la sede se publica por la UI |
| ZB-3 · ZB-4 · ZB-6 | baja | «MN 12345», pestaña bajo el degradé, avatar | 🟢 ZF2 | Espacio duro; `scroll-margin-inline: 44px`; avatar de 18 |
| ZB-5 | baja | barra fija de la sede | 🟢 ZF2 · 🔵 | Opaca por D-VX9 (desvío de la propuesta de blur): arriba (#4) |
| ZB-11 | info | revisión de copy | ⚪ | Aceptados QF-UC-D1/D2, QF-UR-D3/D6, QF-UP-D6, QF-PAT-D4, QF-K-D3, QF-PUB-D4, W1-REV-5 y las observaciones de QF-E2E-B |
| ZB (1) | info | turnero en la compu | 🔵 | Arriba (#2) |
| ZA-1 | media | DETAIL de Postgres en logs y Sentry | 🟢 ZF1 | `lib/redact.ts` («Failing row contains» hasta el final, «Key (…)=(…)» con paréntesis anidados) y `serializeError().stack` solo frames (`[CF6D-ZF1-1..3]`, errores reales del Docker) |
| ZA-4 | media | `EXPIRED → PAID` | 🟢 hecho antes del push | Arriba (#1) |
| ZA-5 | baja | RUNBOOK «Push único de CF6» | 🟢 DOC | M36 → M40, `pre.M40.activity` / `info`, «las 5», QA «CF6d» |
| ZA-6 | baja | harness HCR y RSC prefetcheado | 🟢 ZF2 | Desvío de la propuesta: en vez de `allEntries`, `documentEntries` (lo leído desde el último documento de la página) |
| ZA-9 | info | SUP-ERASE-H3 por contenido | ⚪ | Falso positivo residual: una celda numérica de otra persona igual al DNI de la borrada (costo: re-subir un borrador) |
| ZF1-H1 | baja | repreciar a «sin precio» | 🟢 hecho antes del push | Arriba (#5) |
| ZF1-H2 | info | Sentry | ⚪ | El error del tramo del commit ya no va a Sentry; los demás `reportError` sobre `Patient` sí, redactados |
| ZG-1 | baja | `[CF6D-STG3]` (a) genérico, owner | 🟢 ZG | Falso rojo del matcher: el recorrido por lote dentro del CTE (loops 1) no es por paciente; el lib no cambió |
| ZG-2 | info | `/pacientes/[id]` 178,1/180 | ⚪ | Con `/agenda` (179,9), lo próximo que entre a su first load resta antes |
| ZG-3 | info | `bundle-baseline.json` | 🟢 DOC | `/plataforma/mensajes/[id]` +6,5 %, `/suspendido` +3,9 %, `/portal/ajustes` +2,4 % siguen con la base vieja (PERF) |
| ZG-4 | info | `error.jpeg` | 🔵 Martin | Excluirlo del commit (`':!error.jpeg'`) o sacarlo |
| ZG-5 | info | `[HCR-E2E5]` | 🟢 | Quinta corrida seguida verde: ZG-4 de CF6a cerrado |

### <a id="cf6-recap"></a>Recap de pendientes (CF6a..CF6d): defaults que Martin todavía no confirmó

Insumo del recap final con Martin. Están **todas** las decisiones de severidad media o baja de las Rondas CF6a, CF6b, CF6c
y CF6d que quedaron con un default o una recomendación **ya aplicados** y que Martin no confirmó explícitamente. Las que
contestó el 18-nov (tabla de arriba) **no** van. Si no contesta, queda el default. «Técnico» = sin efecto para el usuario.

**Recap con Martin (18-nov, después del cierre Z de CF6d):**
- **ZA-4 · ✅ hecho antes del push:** «si cobró, se saldó». `EXPIRED → PAID` también salda la seña («vencido» es nuestro
  estado del link; un pago diferido —Rapipago, Pago Fácil— o un checkout abierto antes del vencimiento se aprueba
  después). `lib/plan-deposit-settle-internal.ts` (`enters`), `[CF6D-PSM3]` (rojo con el código viejo, verde después).
- **ZF1-H1 · ✅ hecho antes del push:** repreciar a «sin precio» con la seña PENDING anula en la misma tx el link vivo de
  «Seña del plan» y vence su preferencia (molde QF-PSM-H1). `lib/plans-edit-internal.ts` (`repricePlanInTx`),
  `[CF6D-ZF1-12]` (rojo antes, verde después); `cf6-psm pp-planpay plans-reprice plans-edit` 140/140 en los 3 roles;
  `plans.perf` y `cf6-psm.perf` verdes.
- **EJP-IMG-D2 · se mantiene:** hoy no hay ningún ejercicio propio sin autor en TMP; no hace falta avisar.
- **SUP-PORT-D2, SUP-PLAT-D3 · SUP-UI-D3 · ZA-9 y LEG-NOTICE-H1 · ⏸ diferidas a legales:** quedan como están hasta revisarlas
  con el abogado (Martin las mira con calma; a priori sin complejidad).
- **El resto de esta lista (CF6d, CF6a, CF6b y CF6c) queda con la recomendación** salvo que Martin diga otra cosa.

**CF6d · lo que decide Martin** (la tabla [«Lo que decide Martin»](#cf6d-decisiones), arriba): **ZA-4** ✅ hecho (`EXPIRED → PAID` y
la seña) · **turnero en la compu** 2 por fila (rec. dejarlo) · **nota larga** a 390 (rec. entera
ahora, «Ver toda» después) · **barra de la sede opaca** por D-VX9 (rec. dejarla) · **ZF1-H1** ✅ hecho (repreciar a «sin precio») · **QF-GRD** Diagnóstico y código muerto (rec. conservar Diagnóstico, limpiar el resto en otra tanda).

**CF6d · decisiones del orquestador y defaults de sesión con efecto visible.**

| ID | Sev. | Qué es, en simple | Default aplicado | Recomendación |
|---|---|---|---|---|
| QF-PAT-H4 | baja | ¿Se puede editar la nota de un paciente archivado? | Sí (como el domicilio) | Mantener |
| QF-SUP-D1 · W2-REV-5 | baja | Al suprimir a alguien, ¿cuándo se considera que el encabezado de una planilla importada lo nombra por su nombre? | Solo si las celdas cubren el nombre completo (≥ 2 palabras); DNI, email y teléfono valen solos | Mantener (borrar de menos el encabezado de otro es peor que dejar un nombre de pila) |
| QF-SUP-H1 | baja | ¿Se borra también el nombre del archivo importado cuando nombra a la persona suprimida? | Sí (NULL en la misma tx) | Mantener |
| QF-PSM-H1 | baja | Al cerrar un plan, ¿se anula el link de pago de la seña que seguía vivo? | Sí, como «anulado a mano» por quien cerró (no hay motivo `plan_closed` sin migración) | Mantener |
| W2-REV-4 | baja | Un error al confirmar un tramo del import, ¿va a Sentry? | No: solo al log, con nombre y código | Mantener (Sentry ya redacta; el resto de los errores de la ficha sí va) |
| W1-REV-5 · QF-PRF-D1 | baja | Texto «Tu foto y tu matrícula están en Mi perfil.» con o sin comillas | Sin comillas (es un link, como «Avisos») | Mantener |
| QF-K-D2 · W1-REV-6 | baja | El reporte del import dice «Marcado «No importar»» (contrato) o «No importado» (resumen del 18-nov) | «Marcado «No importar»» | Mantener (es lo que dice el botón) |
| QF-UIX-D2 | baja | «Seguir mandando» un aviso de legales también si la vigencia ya pasó | Se ofrece igual (el push B sigue frenado) | Mantener |
| QF-UC-D1 | baja | La barra del import junta «No importar» y «Ya importados» en una cifra «X no se importan» | Una cifra | Mantener |
| QF-UC-D2 | baja | «Aplicar a todas» las obras sociales: cuándo aparece y qué manda | Con ≥ 2 obras sociales; manda todas, con confirmación | Mantener |
| QF-UR-D1 · D2 | baja | «No importar» en la fila (líder) y «Nota» también en filas que ya traen nota | Así | Mantener |
| QF-UR-D6 | baja | Color del aviso «ya se importaron» | Celeste (informativo), no ámbar | Mantener |
| QF-UP-D2 · D3 · D5 | baja | Dónde va la nota en el perfil; borrar = dejarla vacía con confirmación; sin nota y sin permiso, no se muestra nada | Así | Mantener |
| QF-PAT-D1 | baja | Guardar la nota cuenta como edición de la ficha (otro «Editar datos» abierto en otra pestaña avisa «La ficha cambió…») | Sí | Mantener (así el deshacer de un import no la pierde) |
| QF-PAT-D5 | baja | El «Editada por» de alguien que ya no está en el equipo | Sigue mostrando su nombre; sin membresía en este consultorio, «Editada · dd/mm» | Mantener |
| QF-COMMIT-D1 · D2 · D3 | baja | Aviso «la ficha ya tenía nota» solo en la fila que traía nota; reactivar también registra la nota; un audit por ficha | Así | Mantener |
| QF-ACT-D2 | baja | Se puede escribir la nota de una fila descartada (vuelve si la incluyen) | Sí | Mantener (ZB-1 avisa en el Drawer) |
| QF-STG-D1 | baja | Al re-mapear, la nota vuelve aunque la fila quede con error | Sí (la purga la limpia igual) | Mantener |
| QF-SUP-D2 | baja | Un borrador del import que pierde su encabezado por una supresión no se puede re-mapear | Hay que volver a subirlo | Mantener |
| QF-PORT-D1..D4 | baja | Precarga del alta del portal: formato del celular y del DNI, slug ajeno, campo por campo, «Guardando…» hasta cambiar de página | Así | Mantener |
| QF-PRF-D2 · D3 · D4 | baja | «Mi perfil» en el menú del topbar para todos; la Secretaria sin delegaciones entra a Configuración por «Mi perfil»; texto de la foto para quien no atiende | Así | Mantener |
| QF-PUB-D1 · D3 · D5 | baja | Foto de 72 en la sede del celular (Firefox viejo la deja en 96); colores del stepper; tarjeta centrada con botón a todo el ancho | Así | Mantener |
| Técnicos de CF6d | info / baja | QF-MIG-D1..D3, QF-LK-D1/D2, QF-HCR-D1..D4, QF-K-D1/D4, QF-ACT-D1/D3/D4, QF-STG-D2/D3, QF-STG2-D1, QF-LEAK-D1..D5, QF-GRD-D1/D2, QF-E2E-B-D1/D2, QF-PAT-D2..D4/D6, QF-UR-D3..D5, QF-UP-D1/D4/D6, QF-PUB-D2/D4, QF-PORT-D5 | Así | Mantener |

**CF6a.**

| ID | Sev. | Qué es, en simple | Default aplicado | Recomendación |
|---|---|---|---|---|
| EJP-IMG-D2 · W2-REV-7 | media | Un Profesional ya no puede cargar fotos a un ejercicio propio **sin autor** (los viejos); el Titular sí | Así | Mantener y avisarle a TMP en el mensaje del push |
| EJP-K-D1 · W1-REV-3 | baja | Solo los roles que crean ejercicios cuentan como posible autor | Así (enmienda de C-EJP1) | Mantener |
| MH-S-H1 · W1-REV-4 | baja | «Ver cambios» de la multa muestra las últimas 30 versiones, por alcance | Así (enmienda de C-MH1) | Mantener |
| EJP-ARC-H1 · W2-REV-3 (b) | baja | Archivados de ejercicios cuesta una consulta más si hay de otro autor | Medido y aceptado | Mantener |
| RM-S-H2..H5 · RM-U-H3/H4 | baja | «Restaurar miembro» en Plataforma: tope de 200 archivados y copys | Así | Mantener |
| EJP-EXP-H1..H3 | baja | El export completo trae también los «Solo yo» de todos | Así (D-CF6-A21: el dato es del consultorio) | Mantener |
| RC-S-H1..H5 | baja | Cargos por profesional en Reportes: JSON por profesional, Excel en formato largo | Así | Mantener |
| EJP-G-H4 · técnicos | baja | Guard de ejercicios con residuales revisados a mano; títulos cosméticos de gates (P0-PRE-H5, P0-MIGT-H5, P0-REV-5); cadenas prohibidas sin comentarios (GD-MIG-H3 y otros); gates de M36/M37 (GD-MIG-H4..H6, EJP-MIG-H3..H6) | Así | Mantener |

**CF6b.**

| ID | Sev. | Qué es, en simple | Default aplicado | Recomendación |
|---|---|---|---|---|
| PSM-K1-H4 (D-K1-2) | baja | Al cerrar un turno de plan ya pago, dice «La sesión ya está paga…» en vez de «El copago ya está cobrado.» | Así | Mantener |
| PSM-K1-H5 (D-K1-3) | baja | El aviso de la multa del plan en el portal es una línea, sin los plazos | Así | Mantener |
| PSM-FEE-H2 · H3 | baja | Reactivar un turno de plan o cerrar uno viejo sin regla cuesta +2 consultas | Medido, dentro del techo | Mantener |
| W3-REV-8 · PSM-PERF-1 | baja | Abrir el panel de pagos de un plan sin regla hace 2 pedidos | Medido y aceptado | Mantener |
| PSM-MIG-H1 · W0-REV-4 | baja | El postcheck de M38 da FAIL solo si una fila rompe la regla; los conteos son informativos | Así | Mantener |
| W1-REV-4 | baja | El guard de JOIN no ve un `ON` en varias líneas (revisados a ojo) | Así | Mantener |
| Defaults info de plata (para mirar) | info | Un plan en pausa no paga la seña online (PSM-K2-H5); el link de la seña no anula los de los turnos (PSM-PAY-D1); perdonar la seña anula su link y la seña a mano se cobra con el plan en pausa (PSM-DEP-D2/D4) | Así | Mantener |

**CF6c.**

| ID | Sev. | Qué es, en simple | Default aplicado | Recomendación |
|---|---|---|---|---|
| SUP-PORT-D2 | media | El aviso a la casilla de Plataforma de un pedido de supresión nuevo trae nombre y email del titular (queda en el mail) | Así; va a A4 del abogado | Mantener hasta la respuesta del abogado |
| SUP-PLAT-D3 · SUP-UI-D3 · ZA-9 | media | La tarjeta de supresión en Plataforma muestra el email de la cuenta mientras el pedido está abierto | Así (el server re-verifica; en «Suprimir» se tipea vacío) | Mantener; minimizar con hash es opcional |
| LEG-NOTICE-H1 | media | El aviso de legales manda 40 mails seguidos por tanda; si Resend frena (429), van al reintento | Así | Mantener; si pasa en prod, espaciar |
| SUP-ARCH-H2 · SUP-UI-USR-H1 | baja | Restaurar una cuenta del portal que ya estaba deshabilitada la deja habilitada | Así (el confirm de archivar lo avisa; el de restaurar no) | Mantener |
| SUP-PORT-D3 · D4 · H2..H4 | baja | Mensaje fijo en el hilo del portal; una cuenta del equipo no puede pedir supresión; doble envío frenado por lock; un lock ocupado responde «probá de nuevo» (sin test propio) | Así | Mantener |
| SUP-G-H6 | baja | El guard de «nada se borra» no ve un acceso dinámico raro (revisado con grep: 0) | Así | Mantener |

**Backlog sin decisión (media / baja; no son defaults, quedan para una tanda).**
- **CF6d:** QF-PRF-H2, QF-PORT-H1, W1-REV-7, QF-COMMIT-H2, QF-LEAK-H1, W2-REV-2, QF-UC-D3, QF-UC-H2, QF-GRD-H7, W3-REV-5,
  W3-REV-6, QF-E2E-A-H2 (tabla de hallazgos, arriba).
- **CF6a:** CZP-PLAN-H3 (media: agregar sesiones a un plan de un archivado sigue pasando), RM-U-H2, P0-REV-6, el 404 dentro
  del stream en `seguimiento/[sessionId]` y `planes/[discipline]`; info: W3-REV-5 (caso jsdom de «Ver cambios»), `?? []`
  de Reportes, P0-DOC1-H1 (pendientes del push del 16-nov: humo «CZ», P6, `git push origin develop`).
- **CF6b:** W0-REV-2 (título «6 compuestas» de `post.M38.fks`); info: P0B-H13 (export sin regla, seña ni cargos = A14),
  W1-REV-5, INT-W3-H1.
- **CF6c:** P0C-H17 · LEG-DOC-H1 (media, export incompleto = A14), LEG-DOC-H2 · H3 (media: procedimiento de incidentes y
  retención de los backups locales = A15 y Anexo E, Martin con el abogado), SUP-SCOPE-H1 (limpiar el rastro al revincular),
  W1-REV-3 (frase del v2, push A), SUP-TOK-H4, W2-REV-3, W2-REV-4, SUP-PLAT-H1, LEG-UI-H1 (residual), LEG-UI-H2; info:
  P0C-H20, W1-REV-7, W2-REV-8, LEG-E2E-H1. Las preguntas del abogado (LEG-TXT-H2/H7/H8 = A9/A10/A18) son de él.

### <a id="ronda-ga"></a>Ronda GA (19/20-nov): arranque del plan §38 — prototipos, auditoría enterprise, WEB-0 y las elecciones de Martin (sin migración)

Primera corrida del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`, que sigue la numeración de
`…-prancy-rossum.md`) en la rama `refactor-landing-social-manual`, creada por Martin desde `5f8f5db`. Los bloques LAB, WEB,
LOAD, TRX, SEO, GA4, OFE, SIT, MKT, SET, AYU, ENT, BIL y TRF, los «M1/M2» y «B1..B8» del revisor de WEB-0 y las brechas
«S-n / D-n / O-n / P-n / L-n / B-n / X-n» de ENT-0 son **de GA**: no son los de ninguna ronda anterior (CLAUDE.md, bullet
«§38»).

Commits locales, **sin push** y **sin migración**:
- `4c88899` (tanda 1): LAB-1, LAB-2 y LAB-3 (prototipos), SET-0 (inventario y prototipo), ENT-0 (auditoría) y MKT-0
  (investigación de redes).
- `1ff0d31`: WEB-0 A, C y E con su revisor y su fixer (ZF), los prototipos AYU-0 y BIL-0 y el spike TRF-0.
- `0f567ec`: SIT-0 (prototipos del sitio) y el handoff de comentarios de `lib/bookings.ts` que dejó WEB-0 ZF.
- `2292b8c` (ronda 2): LAB-4 (sistema visual) y landing v2, patrones ajustados, planes v2 (BIL-0), el diseño técnico
  SIT-D y el relevamiento LOAD-0 ([informes](#ga-informes)).

Martin eligió el 20-nov ([abajo](#ga-20nov)). Lo que sigue va por corridas (plan §38.9b): la 3 es LOAD W0-W1, SEO-0,
TRX-0 y el ajuste de la Bruma; WEB-0 B y D pasan a la 4. El push único de CF6 (M36 → M40) sigue pendiente en `develop` y
va antes de cualquier migración de GA (M41-M45, reservadas, ninguna escrita).

**Lo único con código es WEB-0:**
- **0-A:** cinco slugs reservados (`funcionalidades`, `precios`, `seguridad`, `ayuda`, `para`) en `RESERVED_SLUGS`
  (`lib/onboarding-logic.ts`), el grupo `public` de `scripts/bundle-groups.mjs`, los ratchets de superficie pública y de
  claims, y el chequeo `pre.WEB.reservedSlugs` del `--pre` (FAIL frena). La reserva rige desde el deploy de este código,
  no desde el de las páginas.
- **0-C:** `brand-kit/` aislada del build: `exclude` de `tsconfig.json`, `.vercelignore` nuevo, `ignorePatterns` de
  eslint y `brand-kit/out/` en `.gitignore` (`[GA-WEB-0C-1..6]`).
- **0-E (decisión 8, D-GA-14):** el módulo `salas` rige desde Consultorio (`CONSULTORIO_UP` en `lib/tenant-modules.ts`) y
  `salaEspera` queda en Clínica; `MATRIX_KEY` entra en la clave del cache de precios públicos (`lib/saas-plans-public.ts`).
  ARCHITECTURE «Salas», SECURITY, VERTICALES y QA, al día.
- **ZF:** el chequeo informativo `pre.WEB.dormantRooms` (M1) y el procedimiento en el [RUNBOOK «GA ·
  WEB-0»](MIGRACIONES-RUNBOOK.md#ga-web0) (M2).

**Gate de WEB-0 (19-nov) ✅.** `tsc` 0 · unit 13.136 en UTC y 13.135 + 1 skip en AR · `guard:isolation` OK · integración
del área (`inf-prod-precheck`, `pl2f-rooms-plan`) con `kinesoft_app` y con owner · build aislado OK · `perf:bundle` OK
(`/agenda` 179,9/180). **Antes de pushear la rama** (lo corre Martin): `db:prod:precheck -- --pre` y mirar el bloque
`WEB`: `pre.WEB.reservedSlugs` tiene que dar PASS y `pre.WEB.dormantRooms` puede avisar (WARN).

<a id="ga-19nov"></a>**Decisiones de Martin del 19-nov** (plan §38.2; los defaults «D-GA-1..18» están en §38.11 y se
confirman al aprobar el brief de cada tanda).

| # | Decisión |
|---|---|
| 1 | Precios de lista por mes: Individual **$29.900** · Consultorio **$79.900** · Clínica **$139.900** · Libre a medida (**el 29-nov, $23.400 · $78.900 · $136.900**, en M42d) |
| 2 | Pago anual adelantado con **10 % off** ($322.920 · $862.920 · $1.510.920 por año) |
| 3 | **Prueba gratis de 14 días** en todos los planes, sin tarjeta |
| 4 | Sitio del consultorio en tres niveles: **Base** (incluido) · **Sitio** ($149.000 por única vez) · **Sitio PRO** (a presupuesto: dominio propio, tema dedicado también en el portal, desarrollo a medida) |
| 5 | **Oferta lanzamiento:** pagando el año entero al empezar, en Consultorio o Clínica, el Sitio va bonificado; se promociona en la landing y en redes |
| 6 | Configuración se ordena **antes** de escribir el manual |
| 7 | Orden: lo visual y las redes → Configuración y ayuda → los cobros |
| 8 | **Salas desde Consultorio** (antes, Clínica); la sala de espera con llamado y la TV siguen en Clínica (D-GA-14). Hecho en WEB-0 E |
| 9 | Todo diseño pasa primero por **prototipos**, con libertad para experimentar (animaciones, logo o sigla **CO**, patrones con movimiento); los assets de más sirven para las redes |

<a id="ga-20nov"></a>**Decisiones del 20-nov** (plan §38.2 filas 10-11, §38.2b y §38.2c; el detalle manda en
el plan, `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md`). Resumen:
- **Logo (LAB-1):** se mantiene el **«Sello C»** (D-GA-15 cerrada). Fondos de marca Claro, App, Sky y Navy. Animaciones
  oficiales: A1 (entrada), A2 (latido), **A4 (carga)**, A5 y A6 (video) y los wordmarks, C1 preferido.
- **Patrones (LAB-2):** Sky profundo y Navy principales, App claro de apoyo, sin lima pleno. Aprobados Ondas de la C,
  Trama de puntos, Bruma con grano (afinar el grano; **sin el punto lima sólido**, solo el difuminado) y Cadena de trazos;
  de reserva Grilla de agenda, CO a escala y Retícula de sellos.
- **Landing (LAB-3):** base **B «Audaz»** con el lima de acento; copy más claro y profesional. Titular: «Toda la gestión
  de tu consultorio, en un solo lugar.»; hero azul. Además de la home: funcionalidades (una por módulo), precios,
  seguridad, por tipo de consultorio, ayuda y **`/consultorios`** (clientes, con **permiso propio**, no el del
  directorio; D-GA-17). A y C quedan como bases del Sitio PRO.
- **Sitio (SIT-0):** Base con las dos variantes a elección («Centrada» con la dirección; «Partida» con imagen propia a la
  izquierda); Sitio con los tres estilos A, B y C a elección, también como **demo con links privados**, y el editor del
  prototipo aprobado. En solo lectura por falta de pago, quien tiene el Sitio lo sigue mostrando; la bonificación cae con
  la baja, la falta de pago o al bajar a Individual, no al pasar a mensual.
- **Ayuda (AYU-0):** portada «Manual» en la app y «Guiada» en la pública; la ayuda por rol se muestra según quién está
  logueado y el manual completo al final; soporte de lunes a viernes de 8 a 17 (el teléfono, después).
- **Planes y precios (BIL-0):** «Plan y uso», bandas, avisos y facturación aprobados. En todos lados, en grande el
  **precio equivalente** (mensual pagando el año) y el regular más chico, **sin tachar**; interruptor «Pagar mensual» con
  la leyenda del sitio bonificado. Quien ya paga mensual abre «Cambiar de plan» con el interruptor prendido. El Sitio
  (bonificado o comprado) se mantiene mientras haya suscripción paga. El % anual, las fechas de la oferta, el precio del
  Sitio y los días de prueba **se configuran en Plataforma** (bloque OFE, M41). Precios finales sin IVA discriminado
  mientras Martin sea monotributista (D-GA-1).
- **Carga (LOAD-0):** aprobada la propuesta; el indicador de navegación es **solo la barra que se va llenando** (sin el
  sello que orbita). Núcleo, agenda, pacientes y barra superior van antes de SET; Configuración entra con SET.
- **Bloques nuevos:** LOAD, TRX (transiciones), SEO a fondo, GA4 (sitio público y alta, con consentimiento; nada de Google
  en la app ni en el portal; apagado en prod hasta la versión 2 de los legales; D-GA-6 cerrada) y OFE. D-GA-16..18 nuevas.
- **Migraciones renumeradas** (plan §38.9): **M41** `ga_planes_oferta` (OFE) → **M42** `ga_sitio_niveles` (SIT, con el
  permiso de `/consultorios`) → **M43** `ga_billing_anual_sitio` (BIL, con la columna del identificador de cliente de
  GA4) → **M44** `ga_transfer_saas` → **M45** `ga_transfer_pacientes`. Mandan sobre los informes de las corridas 1-2.
- **Operación:** backups vacíos borrados; antes de pushear, `pre.WEB.*`.

<a id="ga-cierres"></a>**Cierres de filas de rondas anteriores.** AUS-CFG-H6 (BC3) e ítem 7 de §35.8: el inventario de
configuraciones que CF6 dejaba aparte quedó en [SET-0](plannings-claude/ga-set0-configuracion.md) §2-§3; la
reorganización es SET-1..3, después de la elección de Martin.

<a id="ga-web0-hallazgos"></a>**Hallazgos del revisor de WEB-0** (solo lectura, sobre el diff de 0-A + 0-C y de 0-E; sin
bloqueantes ni altos). 🟢 cerrado · 🔵 decide Martin.

| ID | Sev. | Dónde | Estado | Qué |
|---|---|---|---|---|
| M1 | media | `lib/tenant-modules.ts` (`CONSULTORIO_UP`), `lib/availability-loader.ts` | 🟢 ZF (`[GA-WEB-ZF-1]`, unit e integración) | Un Consultorio que cargó salas siendo Clínica/Libre: con el deploy sus salas despiertan solas (el motor vuelve a estampar la sala de la franja y a chequear capacidad; las franjas guardadas mientras dormían no se chequearon contra choques de sala). Sin riesgo de datos. Cierre: `pre.WEB.dormantRooms` (WARN si alguno despierta, nunca FAIL; los que tienen `salas` en `moduleGrants` o `moduleRevokes` salen aparte) y una línea en QA |
| M2 | media | `.docs/MIGRACIONES-RUNBOOK.md` | 🟢 ZF · 🔵 el alias | `pre.WEB.reservedSlugs` no estaba en ningún doc operativo y la reserva pega desde el deploy del código. Cierre: bullet [«GA · WEB-0»](MIGRACIONES-RUNBOOK.md#ga-web0). Desvío: renombrar un consultorio deja un `TenantSlugAlias` con el slug viejo, que Plataforma no quita (ver [decisiones](#ga-decisiones)) |
| B1 | baja | `tests/integration/pl2f-rooms-plan.test.ts` | 🟢 ZF (`[GA-WEB-ZF-2]`) | Faltaba el caso positivo de Consultorio en integración: crear la sala, la franja con sala y el turno con `roomId`, con las actions reales |
| B2 | baja | `tests/unit/render/cf3-zf4b.test.tsx` | 🟢 ZF | Una regex común `(Consultorio, )?` para los dos módulos: ahora cada módulo afirma su frase exacta |
| B3 | baja | `tests/unit/saas-billing-view.test.ts`, `tests/unit/render/platform-billing.test.tsx` | 🟢 ZF | Fixtures a mano con la matriz vieja (no fallaban, documentaban lo viejo) |
| B4 | baja | `[GA-WEB-0A-5]` | 🟢 ZF | Solo detectaba que sacaran uno de los cinco: ahora todo slug reservado fuera de la base anterior al reset tiene que estar en la lista de M22 o en la de WEB |
| B5 | baja | `[GA-WEB-0C-5]` | 🟢 ZF | Exigía `dependencies` vacías en `brand-kit/package.json` (ahí van Playwright y Remotion): ahora exige que la raíz no la declare como workspace ni dependa de ella |
| B6 | baja | comentarios de `lib/tenant-modules.ts`, `rooms-section.tsx` y `lib/bookings.ts`; QA §1.1 | 🟢 ZF + `0f567ec` | Comentarios y números de línea con la matriz vieja. Lo de `lib/bookings.ts` (serial) entró como handoff en el commit de SIT-0 |
| B7 | baja | `brand-kit/README.md` | 🟢 ZF | No listaba `prototipos/sit-0-sitio/` |
| B8 | baja | raíz del repo | 🟢 | Los `_tmp-*.mjs` que `git add -A` iba a sumar: no entraron en ningún commit de GA y ya no están |

<a id="ga-ent0"></a>**Auditoría enterprise (ENT-0, solo lectura).** Detalle, evidencia y costos en
[`plannings-claude/ga-ent0-auditoria.md`](plannings-claude/ga-ent0-auditoria.md).
- El **código** está cerca de enterprise (aislamiento escrito y testeado, auditoría, 2FA, tokens sellados, webhooks
  firmados e idempotentes, límites por plan en el server, nada se borra en duro, export y supresión); la **operación**
  no: un solo entorno, sin monitoreo ni alertas, copias a mano y una sola persona con todas las llaves (O-7).
- **16 bloqueantes** (bloquean vender con alta abierta): S-1 prod con BYPASSRLS · S-2 **Next 14 fuera de soporte desde
  oct-2025**, con avisos de 2026 sin parche · S-3 2FA del superadmin sin exigir · D-1 copias manuales a la laptop, 4 de 8
  en 0 bytes · D-2 sin PITR · D-3 nunca se ensayó restaurar · O-1 Sentry sin DSN · O-2 sin monitor externo · L-1
  `LEGAL_ENTITY` vacío · L-2 textos publicados que prometen lo que el producto no hace · L-3 inscripción en la AAIP ·
  L-4 no se emiten comprobantes de la suscripción · B-1 sin staging · B-2 `main` sin protección · X-1 rate limit en
  memoria · X-2 sin tope global de altas. Además (media): dos archivos con datos reales de pacientes en `.docs/`,
  ignorados por git (S-9).
- Backlog: ENT-1 (W0 consola de Martin; W1 código en 8 sesiones; W2 simulacro de restauración y cambio de roles, staging
  primero) y ENT-2 (11 sesiones en dos olas). Propone una tanda **«NX»** (Next 16 + React 19) entre ENT-1 y abrir el alta,
  y «PLAT» (Prisma 7, ESLint 9, Node 24) antes de abril de 2027.
- Consolas en orden en su §4 (18 pasos; los 1 a 6 no dependen de código), costos ≈ USD 85-90 por mes sin PITR y
  ≈ 185-190 con PITR (§5) y 26 preguntas de sí o no que se contestan mirando las consolas (§6).
- La «Ronda ENT» que nombra el plan (§38.8) queda para el cierre de ENT-1: acá va solo este resumen.

<a id="ga-informes"></a>**Informes de la corrida (`plannings-claude/`).** Son de solo lectura y no se reescriben: si
chocan con el plan, **manda el plan** (§38).

| Informe | Sesión | Qué deja | Nota |
|---|---|---|---|
| [`ga-ent0-auditoria.md`](plannings-claude/ga-ent0-auditoria.md) | ENT-0 (19-nov) | Brechas enterprise, consolas en orden (§4), costos (§5), preguntas (§6) | Resumen arriba |
| [`ga-set0-configuracion.md`](plannings-claude/ga-set0-configuracion.md) | SET-0 (19-nov) | Inventario de Configuración y 18 decisiones (§8) | Abierto (abajo) |
| [`ga-trf0-spike.md`](plannings-claude/ga-trf0-spike.md) | TRF-0 (19-nov) | Talo para (S) y (P), con condiciones; enmienda §38.7.3 | Su «M44» (`mpAccountId` nullable, TRF-P) hoy es **M45** |
| [`ga-load0-relevamiento.md`](plannings-claude/ga-load0-relevamiento.md) | LOAD-0 (19/20-nov) | Huecos de carga por tipo, arquitectura (A4 por CSS, barra en el layout, `useNavigate`, `NavForm`, `DownloadButton`), ratchet `ga-load-ratchets`, olas W0..W3 y 10 decisiones (§7) | Aprobado; su decisión 1 (barra «estela A4» + pastilla) quedó en **solo la barra**, sin sello ni pastilla |
| [`ga-sit-design.md`](plannings-claude/ga-sit-design.md) | SIT-D (20-nov) | Diseño técnico del sitio en niveles: tablas `TenantSite` / `TenantSiteGrant` / `TenantSiteImage`, ciclo de vida, render y cache, demo con links privados, editor, olas SIT-W0..W4, «C-SIT1..12» y «D-SIT-1..27» | Usa la numeración vieja (**M41 = sitio**): manda la del plan, **M42** `ga_sitio_niveles`. No trae el permiso de `/consultorios` (D-GA-17, va en M42) y su D-SIT-15 / D-SIT-23 chocan con §38.2c y OFE (abajo) |

<a id="ga-decisiones"></a>**Decisiones de Martin (GA): resueltas y abiertas.** Una línea por tema; el detalle, en el
`NOTAS.md` o el informe enlazado. Nada se construye sin la elección asentada en el brief (decisión 9).

- **Resueltas el 20-nov** ([arriba](#ga-20nov)):
  - ✅ **Logo, D-GA-15** ([LAB-1](../brand-kit/prototipos/lab-1-logo/NOTAS.md)): Sello C con movimiento; el monograma
    queda descartado.
  - ✅ **Patrones** ([LAB-2](../brand-kit/prototipos/lab-2-patrones/NOTAS.md)): Ondas, Trama, Bruma (sin punto lima) y
    Cadena; el ajuste de la Bruma va en la corrida 3.
  - ✅ **Landing** ([LAB-3](../brand-kit/prototipos/lab-3-landing/NOTAS.md)): B «Audaz», hero azul, titular nuevo,
    precios abiertos en anual (equivalente) con «Pagar mensual», `/consultorios`.
  - ✅ **Sitio** ([SIT-0](../brand-kit/prototipos/sit-0-sitio/NOTAS.md)): las dos variantes de Base y los tres estilos a
    elección, demo con links privados, editor aprobado, fotos en la migración del sitio (M42), Sitio vigente en solo
    lectura y qué hace caer la bonificación (cierran D-SIT-14 y, en contra del default del diseño, **D-SIT-15**: no pasa
    a Base). El 21-nov Martin recortó los estilos a uno («Precisa») y difirió los demos ([corrida 6](#ronda-ga-c6)).
  - ✅ **Ayuda** ([AYU-0](../brand-kit/prototipos/ayu-0-ayuda/NOTAS.md)): portadas, ayuda por rol según quién está
    logueado, horario de soporte.
  - ✅ **Planes y precios** ([BIL-0](../brand-kit/prototipos/bil-0-planes/NOTAS.md)): «Plan y uso», bandas, avisos y
    facturación; presentación de precios; oferta configurable en Plataforma (OFE; deja sin efecto **D-SIT-23**, el precio
    del Sitio como constante hasta BIL).
  - ✅ **Carga** ([LOAD-0](plannings-claude/ga-load0-relevamiento.md) §7): propuesta aprobada, solo la barra, núcleo +
    agenda + pacientes + barra superior antes de SET; geometría de A4 sobre el Sello C; IDs en CLAUDE.md.
  - ✅ **Analítica, D-GA-6:** GA4 con consentimiento en el sitio público y el alta, apagado en prod hasta la versión 2.
  - ✅ **Transiciones, D-GA-18** (20-nov, noche): A «Sutil» con el esqueleto «suave» (plan, «Corrida 3, elecciones»).
  - ✅ **Sitio y oferta, defaults de los diseños** (21-nov): todos aprobados con el brief de las corridas 6 y 7, más los
    recortes (un estilo, sin demos). Los defaults nuevos de la corrida 6 están [sin confirmar](#ga-c6-defaults).
- **Abiertas:**
  - **Carga (LOAD-0 §7):** con default y sin respuesta punto por punto: filtros GET a navegación SPA con `NavForm` (4),
    descargas con «Preparando…» (5) y no esperar a NX (7). `/agenda` en 179,9/180: LOAD-BX libera ≥ 0,5 kB.
  - **SEO, D-GA-16:** una o dos páginas para kinesiología y osteopatía, según el contenido. Tareas de Martin: Search
    Console por DNS, Bing y dominio canónico `www`. GA4: crear la propiedad (14 meses) y pasar el id.
  - **Configuración (SET)** ([SET-0](plannings-claude/ga-set0-configuracion.md) §8, 18 decisiones): rec. **barra A**
    (lateral agrupada; en el celular, lista con «entrar y volver»), 7 secciones + Ayuda con «Mi cuenta» primera, disolver
    «Mis fichas» y Seguridad como pestaña. Va en la corrida 7.
  - **Ayuda:** teléfono y WhatsApp de soporte (después) y «Secretaría» o «Secretario/a» (rec. «Secretaría»).
  - **Planes y pago (BIL):** los defaults y dudas de BIL-0 que no tocó el 20-nov (proporcional, anual desde la prueba,
    cargos en solo lectura, centavos, orden de las formas de pago, reintegro del saldo a favor).
  - **Con el contador y el abogado:** cómo se factura la suscripción y el tope del monotributo (D-GA-1, bloquea pasar a
    `mp`), condiciones y fechas de la oferta (D-GA-4), arrepentimiento y renovación, y el texto de analítica para la
    versión 2 de los legales (GA4-LEG).
  - **Transferencias (TRF)** ([TRF-0](plannings-claude/ga-trf0-spike.md)): Talo sirve para (S) con la **cuenta de
    comercio** de la plataforma (la de partner no recibe pagos) y para (P) con condiciones (homologación, vencimiento por
    cuenta, token sin vida documentada, reintegros con doble factor y topes, avisos sin firma); en el turnero con cobro
    obligatorio, no en la primera versión. Martin abre el sandbox y escribe a Talo (§7).
  - **Redes (MKT)** ([MKT-0](../brand-kit/guidelines/investigacion-redes.md) §0.1): antes de publicar planes u oferta,
    precios cargados, BIL, fechas de la oferta, página de condiciones, IVA, **botón de arrepentimiento y de baja** (Disp.
    954/2025, A13 del abogado) y usuario de Instagram. Rec.: la grilla y las funcionalidades se pueden publicar antes.
  - **Enterprise (ENT)** ([ENT-0](plannings-claude/ga-ent0-auditoria.md)): aprobar la tanda **«NX»** antes de
    `SIGNUP_MODE=open`, arrancar las consolas de §4 en orden y contestar §6.
  - **WEB-0 · alias con slug reservado** (desvío de M2): si `pre.WEB.reservedSlugs` da FAIL por un `TenantSlugAlias`,
    aceptar el FAIL (solo se pierde la redirección de los links viejos) o un arreglo puntual. Solo si aparece; vale
    también para los slugs nuevos de SEO-0.

### <a id="ronda-ga-c6"></a>Ronda GA · corrida 6 (21-nov): OFE y SIT (M41, M42, M42b; ADR-056)

Diseño `wip-20/ga-c6-design.md` (§1, §5 contratos C-OFE* / C-SIT*, §6 defaults), con los recortes de Martin del 21-nov
([brief](plannings-claude/ga-corridas-6-7-brief.md)): AYU diferido, un solo estilo de Sitio («Precisa»), sin demos ni
vista previa con link, **15 %** anual y **30 días** de prueba en Individual. Commits locales, sin push: `b2fe601` W0
(migraciones y precheck) · `4f230bb` W1a · `af55aa1` W1b · `3d1b76f` W2a · `cc6045b` W2b · `ac2ae32` Z (E2E, revisor y
fixer).

- **Migraciones (solo local, 71 aplicadas; `--post` local 188 PASS · 0 FAIL):** M41 `ga_planes_oferta` (`SaasOfferConfig`
  + `SaasOfferChange`, historial solo inserción), M42 `ga_sitio_niveles` (`TenantSite`, `TenantSiteGrant` con backfill
  LEGACY, `TenantSiteImage`, `Location.arrivalNote`, `SupportThread.topic`, `Practitioner_bio_check`) y M42b
  `ga_sesiones_revocadas` (solo `UserProfile.sessionsValidAfter`; la usa la corrida 7). Van en el push único **M36 → M40 →
  M41 → M42 → M42b, todas antes del deploy**, con `--pre` / `--post` ([RUNBOOK](MIGRACIONES-RUNBOOK.md) «M41/M42/M42b en
  prod»).
- **OFE:** la oferta sale de la base (`getPublicOffer`, con fallback a `OFFER_DEFAULTS`) y sus cambios se programan con
  «rige desde» y los aplica el cron diario (`runOfferChanges`). La etapa nace en **«lista»** (anual apagado; **M42d, 25-nov, la pasa a «anual»**). Plataforma ›
  Precios edita etapa, % anual, oferta lanzamiento, precio del Sitio ($ 149.000) y días de prueba.
- **SIT:** nivel calculado (`lib/site-tier.ts`, sin columna): Sitio con un otorgamiento vivo (`TenantSiteGrant`); la
  bonificación anual solo cuenta con la suscripción al día y fuera de Individual. Lo publicado antes de M42 recibe LEGACY y
  sigue en el **diseño clásico** idéntico. Base «Centrada» / «Partida», Sitio «Precisa», solo lectura ya no despublica
  (solo suspendido y baja dan 404), `/consultorios` con permiso propio (`showcaseListed`) e indexación desde 3 listados,
  «Pedir el Sitio» como ticket con tema, Plataforma › Sitios, presentación del profesional y OG por nivel.

<a id="ga-c6-hallazgos"></a>**Hallazgos del revisor (C6-ZA) y del QA (C6-QA)**, todos ✅ en `ac2ae32` (tests `[GA-C6-ZF-n]`):

| ID | Sev. | Qué | Estado |
|---|---|---|---|
| C6-ZA-1 | media | Un cambio de oferta que rige ya no pisaba los pendientes futuros del mismo tipo y plan (mañana reponía el viejo); Plataforma mostraba como «próximo» uno que no iba a regir | ✅ pisa los pendientes (D-OFE-9); el próximo es el de vigencia más temprana y, empatados, el último (`[GA-C6-ZF-1]`, `-1b`) |
| C6-ZA-2 | media | Un pedido del Sitio cuyo ticket Plataforma cerró sin otorgar seguía «Pedido enviado» para siempre | ✅ solo cuenta el ticket abierto; se puede volver a pedir |
| C6-ZA-3 | baja | El editor, el upgrade y la home prometían fotos y tres estilos; «Precisa» no pinta fotos | ✅ copy |
| C6-ZA-4 | media | «Bonificado con el pago anual» se ofrecía sin oferta vigente y con los planes escritos fijos | ✅ solo si la oferta rige hoy para el plan; los planes salen de la oferta (`-4`, `-4u`) |
| C6-ZA-5 | baja | Con el diseño clásico el editor ofrecía Secciones, Instagram e indicaciones que no se pintan | ✅ ocultos; «Antes de venir» solo con «Cálida» |
| C6-ZA-6 | baja | Servicios y Horarios en el editor no reflejaban de dónde salen | ✅ Servicios cuelga de Profesionales; Horarios avisa que sin ellos queda el resumen |
| C6-ZA-7 | media | La auditoría de otorgar/revocar guardaba el motivo (texto libre) | ✅ solo su largo; el motivo vive en la fila |
| C6-ZA-8 | baja | `/consultorios/<slug>` pasaba el canónico a `/<slug>` también en Base | ✅ solo con nivel Sitio |
| C6-ZA-9 | baja | Con la bonificación en pausa, «Recuperar mi Sitio» abría la compra | ✅ lleva a la suscripción |
| C6-ZA-10 | media | Suspendido o dado de baja por Plataforma se rotulaba «pago pendiente» y aparecía en «Para revisar» | ✅ motivo propio `"account"` en el nivel |
| C6-ZA-11 | media | La foto del profesional viajaba en el DTO aunque el estilo no la pinte (C-SIT3) | ✅ viaja solo si el estilo la pinta |
| C6-QA-1 | baja (test) | `platformLogin` del E2E gastaba siempre el mismo código de recuperación: el segundo login rebotaba en la 2FA | ✅ 16 códigos con rotación (`tests/e2e/support/arc.ts`) |
| C6-QA-2 | baja (test) | El server del E2E no tenía `CRON_SECRET` | ✅ literal local en `e2e-constants.mjs`; la mitad del cron de `[GA-OFE-E2E3]` queda opt-in (`E2E_RUN_DAILY_CRON=1`) |
| C6-QA-3 | baja (datos) | En la base, `SaasPlanConfig.trialDays` de Individual es 14: Plataforma › Precios muestra 14 aunque `PLAN_DEFAULTS` diga 30 (el recorte del 21-nov cambia el código, no la fila) | ✅ lo pasa a 30 M42d (WA2, 25-nov), con su historial |

<a id="ga-c6-defaults"></a>**Decisiones con default tomadas en la corrida (sin confirmar por Martin):**
- Quitar la foto del sitio borra el puntero (no archiva; M42 no tiene `archivedAt` en `TenantSiteImage`).
- «Pedir el Sitio» bloqueado en solo lectura; la compra del Sitio tiene que ser > $ 0.
- «Precisa» sin la fila «Ahora»; sin obras sociales no hay sección de coberturas.
- OG de Base y de «Precisa» sobre color.
- La tarjeta del Sitio en Plataforma va en la pestaña Suscripción del consultorio.
- «Ingresar» del sitio lleva a `/portal/c/<slug>` y se ve solo con el turnero abierto.
- Con la etapa en «lista», el editor no ofrece la bonificación anual.
- Horarios no se cuelga de Profesionales en el editor (sin ellos queda el resumen).

<a id="ga-c6-pendientes"></a>**Pendientes:**
- QA en **WebKit con sesión**: el login del script falló en WebKit. Reintentar en la corrida 7.
- La segunda mitad de `[GA-OFE-E2E3]` (cron diario) queda en skip por diseño: el diario corre todas sus etapas sobre la
  base local entera; el efecto sobre la oferta lo cubren `[GA-OFE-S2]` y `[GA-C6-ZF-1]` (integración).
- `[GA-SIT-SNAP7]` (conteo de sentencias) se vio inestable una vez con el rol owner corriendo junto a otros archivos;
  pasa solo. Mirar si vuelve.
- ~~Tarea de Martin después del deploy: días de prueba de Individual a 30, etapa anual y precios de lista~~ → los carga M42d
  (WA2, decisiones 3 y 6 del 24-nov).
- Diferidos (recortes del 21-nov): demos y vista previa con link (`previewNonce` queda sin uso), estilos «Cálida» y
  «Editorial», portada y galería, manual (AYU).

### <a id="ronda-ga-c7"></a>Ronda GA · corrida 7 (21-nov): SET y MKT-3 (sin migración nueva; usa M42b; ADR-061)

Diseño `wip-20/ga-set-design.md` (contratos C-SET1..24, defaults D-SET-1..27, supuestos S20..S28) con la enmienda de Martin
del 21-nov: **cierre de sesiones en el acto** (M42b) en vez de «hasta una hora» (C-SET19). Commits locales, sin push:
`14727f1` SET-1 + MKT-3 · `b760182` SET-2 · `fff3a04` SET-3a · `43efb03` SET-3b · `5828c67` Z (E2E, specs viejos
migrados a la barra nueva, revisor, QA y fixer).

- **Configuración (SET-1/2).** 8 secciones (Mi cuenta, Consultorio, Agenda y turnos, Cobros, Equipo, Suscripción, Datos,
  Ayuda) y 26 pestañas (con `seguridad`), registro único en `lib/path-hints.ts` (`CONFIG_TAB_KEYS` / `CONFIG_TAB_GROUPS`).
  `ConfigNav`: barra lateral en compu, lista → panel en el celular. Los links viejos siguen andando (`CONFIG_TAB_ALIASES`;
  `mis-fichas` se resuelve en el server, los que dependen del `#` en el cliente). Cada opción tiene **un solo hogar**
  (`data-set-home`, test del diseño §2.4); el contacto del consultorio vive en `lib/clinic-contact.ts`; la ficha del
  profesional es la misma por Mi agenda y por Profesionales (C-SET7). Buscador «¿Dónde cambio…?» con el índice diferido (se
  pide en el primer foco), «Indicadores de Inicio» (antes «Ajustes», sin la paleta) y «Turnero online · Aparecés / No
  aparecés» en los dos menús de cuenta.
- **Portal (SET-3P).** «Mi cuenta» (hub, `/portal/perfil`: Mis datos · Avisos · App · Legales · Cuenta) y «Mis datos en
  <consultorio>» (`/portal/c/<slug>/perfil`). Las URL no cambian; `/portal/ajustes` redirige a `/portal/perfil#cuenta`.
- **Seguridad de la cuenta (SET-3K/3A/3U).** Cambio de contraseña y de email con la sesión iniciada, «Cerrar sesión en los
  otros dispositivos» y la pestaña Seguridad (también en `/cuenta/seguridad`). Corte de sesiones con
  `UserProfile.sessionsValidAfter` (`lib/session-cutoff.ts`). Detalle en [SECURITY §37](SECURITY.md#seguridad-cuenta).
- **MKT-3.** 10 videos MP4 sin audio en `brand-kit/out/video/` (3 reels de 26-28 s y promos de 16 s en 9:16 y 4:5), con
  los puntos de corte para la música (`brand-kit/video/cortes/`); textos a 30 días y 15 % ([README](../brand-kit/video/README.md)).

<a id="ga-c7-hallazgos"></a>**Hallazgos del revisor (C7-ZA) y de la QA (C7-QA)**, todos ✅ en `5828c67` (tests
`[GA-C7-ZF-1..12]` y los E2E de abajo):

| ID | Qué | Arreglo |
|---|---|---|
| C7-ZA-1 | La pestaña no decía por qué no se puede cambiar el email: un paciente del portal o un Auth caído se pintaban como «Entrás con …» | `emailLocked` = `oauth` / `portal` / `unknown` con su texto; `unknown` ofrece «Reintentar» (amplía C-SET22; `-3`, `-10`) |
| C7-ZA-2 | Sin el sello del corte (`cutoff: null`) la pantalla igual decía «cerramos las otras sesiones» | `othersClosed: false` y se ofrece reintentar (`-1`, `-2`) |
| C7-ZA-3 | `/reset` por la rama de [S28] (puerto admin) no revocaba en GoTrue | Pasa el token de la sesión y revoca con `signOut(jwt, "global")` (`-8`) |
| C7-ZA-4 | Al confirmar el email, el evento del corte no sabía si GoTrue revocó | Se revoca en GoTrue (con reintento) **antes** de la tx del perfil y el evento dice `othersClosed` de verdad (`-5`) |
| C7-ZA-5 | La actividad duplicaba «Cerraste las otras sesiones» en cada cambio de contraseña o email | Ese renglón solo sale por el botón (`-6`) |
| C7-ZA-6 | Sin esta sesión (corte global) no había destino claro | Al login con `reason=session_closed` (`-11`) |
| C7-ZA-7 | Buscar el email en GoTrue cortaba en el acierto: «tomado» tardaba menos que «libre» (oráculo por tiempo) | Recorre siempre todas las páginas (`-9`) |
| C7-ZA-8 | Cerrar las otras sesiones no quita sus avisos al celular y no se decía | La tarjeta lo dice y enlaza a «Dispositivos de Avisos» (`-11`) |
| C7-ZA-9 | El resumen de seguridad no tenía tope y el tope del pedido de email contaba después de leer GoTrue | 30 por minuto al resumen; el tope del pedido va antes de la elegibilidad (`-7`) |
| C7-ZA-10 | Margen de reloj entre Postgres (corte) y GoTrue (`iat`) | Corte = `now()` + 1 s, documentado en `lib/account-security-internal.ts` |
| C7-ZA-11 | Comentarios internos que todavía daban `/portal/ajustes` como lugar de «Eliminar mi cuenta» | Corregidos (incorporación del portal, `lib/portal-paths.ts`) |
| C7-QA-1 | El GoTrue falso del E2E no aplicaba el cambio de contraseña ni de email por el puerto admin | Implementado en `start-server.mjs`; `[GA-SET-E2E-5b]` ✅ (el de email sigue en fixme, abajo) |
| C7-QA-2 | `?tab=seguridad#sesiones` no bajaba: el ancla aparece después de cargar el panel | El panel reintenta el salto al pasar a `ready` (`[GA-SET-SEG-3]`) |
| C7-QA-3 | Texto bajo el email con el proveedor vacío (portal o Auth caído) | Igual que C7-ZA-1 |
| C7-QA-4 | Con 2FA, después de «Guardar contraseña» la sesión caía en «Confirmá que sos vos» | Era del GoTrue falso del E2E (emitía un `session_id` nuevo al renovar), no de la app (`-4`, `[GA-SET-SEG-2]`) |
| C7-QA-5 | Cambiar de pestaña con el nombre del consultorio a medio tipear lo perdía sin avisar | «Datos del consultorio» cuenta para el dirty-guard |
| C7-QA-6 | Recién llegado a la lista del celular, «Datos del consultorio» se veía marcada sin abrirla | Ninguna marcada hasta entrar a una pestaña (`-12`) |

<a id="ga-c7-defaults"></a>**Decisiones con default tomadas en la corrida (sin confirmar por Martin):**
- Una sesión de soporte que abre `?tab=seguridad` va a `/cuenta/seguridad` (D-SET-27).
- Cambiar la contraseña o el email anda aun con el consultorio en solo lectura y en sesión de soporte (es la cuenta de la
  persona, no del consultorio).
- `/reset` en modo cambio con 2FA responde «cambiá la contraseña desde Seguridad de la cuenta».
- Al confirmar un email se revoca en GoTrue **antes** de la tx del perfil: si la tx falla y se compensa, las sesiones ya
  quedaron revocadas (lado seguro: la persona vuelve a entrar).
- El interruptor «Usar la cuenta del consultorio para los profesionales sin Mercado Pago» quedó en la seña online
  (`politica#sena`), no en `cobros-online`.
- El `dynamic(` de la ficha del profesional reusa el chunk que ya existía (excepción a C-SET10.1).
- «Mis datos» del portal con `<title>` fijo.
- El texto legal vigente sigue enlazando `/portal/ajustes` (redirige): cambiarlo rompe su sha256 y es versión nueva con el
  abogado.
- Reels con «Tus datos, cuidados» en vez de «seguros» («seguros» promete de más).
- Cerrar las otras sesiones no borra sus `PushSubscription` (nada se borra en duro, BC4): se indica en pantalla con el
  enlace a «Dispositivos de Avisos».

**Baseline de bundle regrabado en el gate (21-nov, orquestador):** `/portal/perfil` 104,4 → 118,2 kB (tope 125: absorbió
lo de Ajustes, que medía 114,7, al volverse «Mi cuenta») y `/cuenta/seguridad` 123,2 → 140 kB (tope 180: tarjetas de
contraseña, email y sesiones con sus Drawers). Si se quiere bajar `/cuenta/seguridad`, los Drawers pueden ir diferidos.
Dos tests de integración se actualizaron a reglas de la corrida: `[CF4-ZF2-2]` (el Titular que no atiende ve «Avisos»
solo con la sala, D-SET-11) y `[TK-10]` (la pestaña se llama «Mensajes con soporte»).

<a id="ga-c7-pendientes"></a>**Pendientes:**
- `[GA-SET-E2E-6]` y `-6b` (cambio de email de punta a punta) en `test.fixme`: el fixture crea usuarios con ids
  `test-user-<sufijo>` y supabase-js rechaza un id que no es UUID antes del pedido. No es bug de la app (en Supabase son
  UUID); lo cubre la integración (`ga-set-3a-email.test.ts`, `[GA-C7-ZF-5]`). Se da vuelta cuando el fixture use UUID.
- QA en **WebKit con sesión**: imposible sobre http (las cookies `Secure` de `next start` no se guardan). Sigue de la
  corrida 6; va con staging (ENT-1).
- La suite E2E entera no se corrió: solo los specs de la corrida y los migrados a la barra nueva.
- **Tareas de Martin antes del push** ([EXTERNAL-CONFIG §0.23](EXTERNAL-CONFIG.md#ga-c7)): `diagnose-auth` S20..S28 y
  «Secure password change» apagado (S22). **Si S20 o S21 fallan, el cambio de email no sale a prod.** (Los precios
  de las guías de redes y las fechas de la promo se resolvieron en WA2: redes sin montos y promo hasta el 31-03-2027.)

### <a id="ga-c67-recap"></a>Decisiones pendientes de Martin · corridas 6 y 7

Martin pidió resolverlas todas juntas. Cada una tiene su default ya implementado; confirmar o cambiar:
- **Corrida 6** (OFE y SIT): las ocho de [«Ronda GA · corrida 6» › defaults](#ga-c6-defaults) (foto del sitio, pedido en
  solo lectura, «Precisa» sin «Ahora», OG sobre color, tarjeta del Sitio en Suscripción, «Ingresar» al portal, sin
  bonificación anual en «lista», Horarios suelto).
- **Corrida 7** (SET y MKT-3): las diez de [«Ronda GA · corrida 7» › defaults](#ga-c7-defaults) (soporte a
  `/cuenta/seguridad`, credenciales en solo lectura y soporte, `/reset` con 2FA, orden revocar → tx del email, interruptor de
  la cuenta del consultorio en la seña, chunk de la ficha, `<title>` de «Mis datos», link legal a `/portal/ajustes`, «Tus
  datos, cuidados», `PushSubscription` sin borrar).
- **Datos y textos de Martin:** ya resueltos por WA2 (24-nov): los 30 días de Individual (C6-QA-3), los precios y la vigencia
  de la oferta los carga M42d; las redes van sin montos (decisión 4) y la promo dice «hasta el 31 de marzo de 2027».
- **WA2:** sus defaults y preguntas en [«Ronda GA · WA2»](#ga-wa2-defaults).

### <a id="ronda-ga-wa2"></a>Ronda GA · WA2 (24/25-nov): WhatsApp v2, teléfonos E.164, modal «Nuevo turno», precios, `/condiciones` y redes (M42c, M42d; ADR-062)

Tanda pre-push pedida por Martin el 24-nov (plan §13, decisiones 1-8 en §13.2; diseño `wip-20/ga-wa2-design.md`). Commits
locales, sin push: `446ae0cb` W0 (M42c + M42d) · `6c3177cc` W1a · `7acbd6ce` MKT-4 (Martin) · `b97fd0e2` W1b · `379cc440` W2a ·
`d9b2a592` W2b · `a2ca1246` W3a · `ed6fc083` W3b · `37ee57fb` W4 · `b821e5ec` Z (fixers).

- **Migraciones (solo local, 73 aplicadas):** M42c `ga_wa2_whatsapp_v2` (cuenta por profesional con FK compuesta, coexistencia,
  respuesta propia, dos parciales de cuenta viva y **DROP de `WhatsAppAccount_tenant_live_key`**, excepción aprobada en la
  decisión 5; CHECK de cancelaciones; temas WITHDRAWAL / CANCELLATION; `Tenant.waConsentDefault*`) y M42d
  `ga_precios_lista_anual` (solo datos: $ 23.400 / $ 78.900 / $ 136.900 desde el ajuste de Martin del 29-nov, editado en el
  mismo archivo porque no corrió en prod —antes $ 29.900 / $ 79.900 / $ 139.900—; Individual 30 días, oferta hasta el 31-03-2027 y
  etapa anual, con el rastro de Plataforma; idempotente). Van en el push único **M36 → … → M42b → M42c → M42d**, todas antes del
  deploy, con `WHATSAPP_MODE=off` ([RUNBOOK «M42c/M42d en prod»](MIGRACIONES-RUNBOOK.md#m42cd)).
- **WA2:** remitente por turno (consultorio → profesional, C-WA2-1), «Mi WhatsApp» con coexistencia, aviso de cancelación
  (una y lote), recordatorio único (el WhatsApp de las 18:00 reemplaza el mail/push de las 08:00), respuesta automática
  editable sin bucle, consentimiento por defecto con la casilla pretildada y el texto a la vista, Plataforma con una fila por
  cuenta, fake y `diagnose-whatsapp` S14..S19. ADR-062, [SECURITY §38](SECURITY.md#whatsapp-v2), checklist de Meta en
  [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp).
- **TEL:** `lib/phone.ts` + `phoneField` + `PhoneInput` en las 21 superficies; E.164 al escribir, lectura tolerante, sin
  backfill. Ratchets de inputs, schemas e imports de los shims en **0**.
- **BK:** el modal «Nuevo turno» va servicio → días con libres → horas; el servicio nunca queda sin opciones al elegir
  profesional; la hora manual detrás de «¿Otro horario?».
- **LEGC:** `/condiciones` y, en el pie, «Botón de arrepentimiento» y «Darme de baja» con ticket (decisión 7; texto al
  abogado, [LEGALES-ABOGADO §9b](LEGALES-ABOGADO.md)). **MKT:** redes sin montos ni % (decisión 4), test
  `brand-kit-no-prices`.

<a id="ga-wa2-hallazgos"></a>**Hallazgos de los revisores (ZA = server, ZB = UI) y del relevamiento**, con su estado al cierre
(`b821e5ec`):

| ID | Sev. | Qué | Estado |
|---|---|---|---|
| ZA-1 | media | Una serie creada y cancelada en menos de 2 h avisaba una sola cancelación | ✅ ZF1 `[GA-WA2-ZF1-1]` |
| ZA-2 | media | Un profesional suspendido o archivado seguía enviando por su número (lo encolado y lo que entraba durante el TTL del caché de cuentas) | ✅ ZF1 `[GA-WA2-ZF1-3/4]`: re-chequeo en el despacho, en la misma sentencia, y `revalidateTag` en `revalidateTeam` de invitaciones y de Plataforma. **Quedan sin revalidar** `setPlatformUserDisabled` y restaurar desde Archivados: los frena el despacho y esperan el TTL |
| ZA-3 | baja | En un replan, «tenés N turnos» salía antes que «se cancelaron N» | ✅ ZF1 `[GA-WA2-ZF1-2]` (las cancelaciones se encolan primero) |
| ZA-4 | baja | Una plantilla NOT_SUBMITTED no se reintentaba nunca | ✅ ZF1 `[GA-WA2-ZF1-5]` (una vez por día) |
| ZB-1..9 | baja | Teclado de la tira de días, interruptor Celular / Fijo de más, contacto del consultorio (D-TEL-4), alto del `PhoneInput` en portal, landing y ticket, «Se guarda como» en la prueba, error que no se limpiaba, «¿Otro horario?» con par inválido, `aria-expanded`, texto legal en el modal; más la nota de `optionHint` | ✅ ZF2 `[GA-WA2-ZF2-1..10]` |
| Relevamiento | info | Con `SAAS_BILLING_MODE=off` los precios **programados** nunca se aplican (el cron sale antes) | Por eso M42d escribe directo con `appliedAt` = ahora. Vale para cualquier cambio programado desde Plataforma mientras siga en `off` |
| E2E previo | baja (test) | `[IMP-E2E-1]` y `cf6d-import.spec.ts:286/:463` buscaban «Descargar reporte» como link; es `DownloadButton` desde la corrida 5 de GA (roto antes de WA2) | ✅ arreglado en W4 |
| Proceso | — | Varias sesiones (REM, HOOK, SHOW, ZF1) escribieron los tests junto al código en vez de `it.fails` primero | Los rojos previos se verificaron contra el código viejo en HOOK y WH. Anotado para las próximas tandas |

<a id="ga-wa2-pendientes"></a>**Pendientes (para después, no frenan el push):**
- **Copy del bloqueo del día (GO-A3c, 26-nov):** `components/agenda/day-lock/day-lock-dialog.tsx:664` dice «El paciente no recibe aviso: avisale vos», pero con WhatsApp activo y el paciente con avisos aceptados la cancelación por bloqueo (`cancelSource` BLOCK) **sí** manda «Turno cancelado» (`lib/whatsapp/logic.ts:155`). Hoy es verdad (WhatsApp `off`); corregir el texto antes de prender WhatsApp. El manual lo marca con `> ojo`.
- **Gate (ZG/ZG2, 25-nov):** build aislado OK; E2E del gate 368 ✓ / 14 ✗ → arreglados (ZF3 app: modal a 390 sin desborde, Duración junto a «¿Otro horario?», celular formateado en el portal, copy de `/precios`, bundle bajo el tope en `/`, `/onboarding` y `/pacientes/[id]`; ZF4 specs) y re-corrida final 101 ✓ / 0 ✗. Bundle: `/agenda` 179,3 y `/pacientes/[id]` 179,4 de 180 (menos de 1 kB libre). Vigilar `[MB2-E2E-T6]` (CLS de la vista Lista 0,0496 una vez en la corrida completa, `views_legendRow`; solo pasó 7/7 con 0,0000). `[GA-PRC-MIG2]` se ajustó: la base local compartida con los E2E de Plataforma deja `updatedById` en los planes.
- Hora del recordatorio configurable (con ENT-1); hoy fija a las 18:00 (D-WA2-9).
- Backfill de teléfonos viejos, con dry-run (`pre.M42c.phoneShapes` da el tamaño, sin PHI).
- `consentPhoneError` de `components/patients/whatsapp-consent-field.tsx` sin uso.
- El turnero con un teléfono viejo ilegible precargado responde «Datos inválidos» genérico (`lib/public-booking.ts:579-585`).
- `ContactFormLimits.phone` y `SessionTicketLimits.phone` sin uso.
- El recordatorio de las 18:00 por cron no tiene E2E (sí integración).
- Con el alta en línea abierta a 1366×695, los horarios del modal piden scroll (por los campos del alta).
- Etiquetas del visor de Auditoría de Plataforma para `platform.whatsapp.*`.
- Meta real: todo el checklist de [EXTERNAL-CONFIG §0.13](EXTERNAL-CONFIG.md#whatsapp), después del push.

<a id="ga-wa2-defaults"></a>**Decisiones con default (sin confirmar por Martin).** Las decisiones 1-8 del 24-nov están en el
plan §13.2. Estas otras tienen su default implementado; confirmar o cambiar:

| # | Default | Recomendación |
|---|---|---|
| D-WA2-2 | Un número o WABA vive en una sola cuenta de toda la plataforma | Confirmar (el webhook rutea por número) |
| D-WA2-3 | Quien conecta, paga en Meta | Confirmar |
| D-WA2-4 | El Titular ve las cuentas de los profesionales y puede desconectarlas con step-up | Confirmar |
| D-WA2-5 | Conectar el número propio pide step-up (implica 2FA) | Confirmar |
| D-WA2-6 | Con coexistencia, la respuesta automática nace apagada; no se sincronizan contactos, historial ni ecos | Confirmar |
| D-WA2-7 | Dos plantillas de cancelación: una y lote | Confirmar |
| D-WA2-8 | Si el recordatorio sale por WhatsApp, no sale ni mail ni push | Confirmar |
| D-WA2-9 | Recordatorio fijo a las 18:00 (configurable con ENT-1) | Confirmar |
| D-WA2-11 | «Editar paciente» no pretilda la casilla (muestra una pista) | Confirmar |
| D-WA2-12 | Consentimiento `wa-2026-11-v2`; los v1 siguen valiendo | Confirmar; el texto va al abogado (A23) |
| D-WA2-13 | Respuesta editable con `{consultorio}` `{telefono}` `{email}` `{turnero}`, hasta 600 caracteres | Confirmar |
| D-WA2-14 | Los avisos de problema de una cuenta van a su dueño (profesional o titulares), 1 por día | Confirmar |
| D-WA2-15 | Plataforma: forzar desconexión y resincronizar plantillas | Confirmar |
| D-TEL-1 | 10 dígitos sin 0 ni 15 = celular; interruptor Celular / Fijo solo si es ambiguo | Confirmar |
| D-TEL-2 | Lectura tolerante y E.164 al escribir, sin backfill | Confirmar; backfill con dry-run más adelante |
| D-TEL-3 | Extranjeros con `+` aceptados y aptos para WhatsApp en todo el consentimiento (staff, portal, turnero), `wa.me`, mails y «Compartir»; el import y el contacto de «Mi agenda» siguen solo celular AR | Confirmar |
| D-TEL-4 | Un teléfono no tocado no viaja en la edición | Confirmar |
| D-BK-1 | La hora manual se pliega detrás de «¿Otro horario?» | Confirmar |
| D-BK-2 | No se autoelige el profesional, salvo que haya uno solo en todo el consultorio (IAM-4b); «Bloquear horario» desde el botón arranca a las 09:00; servicio sin quien lo atienda → «Ningún profesional lo atiende todavía» | Confirmar |
| D-PRC-3 | El mail de cambio de precio queda en paridad con la carga manual; lo decide BIL | Confirmar |
| D-MKT-1 | Montos ficticios dentro de escenas rotuladas «Datos ficticios» se permiten | Confirmar |
| ACT-1 | Prender los avisos por defecto exige `account.manage` (Titular o co-titular), no `account.owner` | Confirmar (el co-titular tiene lo del Titular salvo suscripción y titularidad) |
| ACT-2 | Un documento compartido sale por el remitente del autor de la ficha | Confirmar |
| ACT-3 | Sin step-up para los switches, la prueba y el texto de respuesta del número propio (sí para conectar, retomar y desconectar) | Confirmar (paridad con el consultorio) |
| HOOK-1 | Una cancelación exige la plantilla APPROVED en la cuenta elegida **al encolar**; si no, no hay aviso (evita sacar el mail y no mandar nada) | Confirmar |
| WH-1 | `{turnero}` = el turnero del consultorio (no el `?pro=` del profesional) | Confirmar |
| WH-2 | `own_number` corta solo la respuesta automática (BAJA y botones siguen) | Confirmar |
| WH-3 | PARTNER_REMOVED de un profesional inactivo no avisa a nadie | Confirmar |
| REM-1 | El cron de las 18:00 lee del caché de cuentas (atraso ≤ TTL; la cola re-chequea). Cambios entre las 08:00 y las 18:00 quedan sin cubrir, como el mail | Confirmar |
| U-PLAT-1 | Forzar desconexión y resincronizar con `repair.run` (medium), sin re-verificación | Confirmar; sumar las etiquetas del visor de Auditoría (pendiente) |
| U-CLINIC-1 | Editor de respuesta en Drawer; la tarjeta del default no tiene versión de solo lectura; «Volver a conectar» repite la coexistencia si la tenía | Confirmar |
| U-MINE-1 | El destino del popup viaja con el flag del loader; el flag usa el gate de `getMyWhatsAppPanel` (`practitionerId`, sin exigir `clinical`) | Confirmar |
| TEL-UI-1 | El error de «incompleto» aparece al salir del campo (el del fijo en el celular, al instante); un valor viejo que no parsea es aviso, no bloquea | Confirmar |
| TEL-S-1 | El onboarding siempre manda los dos teléfonos: uno viejo ilegible obliga a corregirlo para avanzar | Confirmar |
| PAT1-1 | Casilla tildada sin celular (o con un fijo) → el alta sigue sin registrar consentimiento; el modal usa el flag del consultorio, no el del profesional del turno; `preset` es un latch (destildar una vez = false) | Confirmar |
| PUB-1 | Sin el mapa por profesional no hay casilla en el turnero (regla estricta) | Confirmar |
| ZF2-1 | El interruptor Celular / Fijo solo aparece cuando la persona tipea un número ambiguo; el texto legal del alta en línea del modal, topado a 3 renglones con scroll | Confirmar |
| ZF1-1 | En un replan, las cancelaciones se encolan antes que «tenés N turnos» | Confirmar |

<a id="ga-wa2-preguntas"></a>**Preguntas abiertas para Martin:**
1. **¿Se desconecta sola la cuenta de WhatsApp de un profesional al archivarlo?** Hoy deja de enviar (ZA-2) pero retiene el
   número (`phone_live_key`): no lo puede conectar otro consultorio ni el mismo profesional en otro lado hasta que alguien lo
   desconecte. **Recomendación:** desconectar solo al archivar, no al suspender (una suspensión suele ser temporal).
2. **Abogado, antes del push** ([LEGALES-ABOGADO](LEGALES-ABOGADO.md) §9b): `/condiciones` y los botones (A19-A21), la casilla
   pretildada (A22), los textos de las plantillas de cancelación y del consentimiento v2 (A23) y si el turnero tiene que
   auditar el consentimiento con `preset` (A24; hoy no audita, desde T6). **Recomendación:** mandarle el informe con las seis
   juntas; si A22 sale negativa, apagar el default no pide código (es un interruptor del consultorio).
3. **Defaults de arriba**, junto con los de las corridas 6 y 7 ([recap](#ga-c67-recap)).

### <a id="ronda-ga-hf"></a>Ronda GA · hotfix post-deploy (29/30-nov): pasaporte, turnero, mails, agenda, sitio, «Eliminar» y «No mostrar» (M42e)

Con la salida a prod hecha (push único M36 → M42d el 29-nov, `main` = `17473858`), Martin y el cliente reportaron en prod una
tanda de fallas y pedidos chicos. Se corrieron como sesiones `HF-*` en paralelo (un dueño por archivo; `lib/bookings.ts` solo
con el handoff de HF-HIDE), cada una con sus tests `[HF-<sesión><n>]`. **Una migración, solo en local: M42e**
`20261130120000_hf_pasaporte` (sha `dcb6d079…`, sesión HF-MIG, que también abrió HF-HIDE en el mismo archivo porque no corrió en
prod). Sin commit al escribir esto: el comando lo arma Martin. Los precios (23.400 / 78.900 / 136.900) ya habían salido en prod
con M42d y no son parte de este hotfix.

- **M42e (aditiva).** 4 `ADD COLUMN` NULL sin DEFAULT y 3 CHECK, sin índice, FK, trigger ni policy nueva (las tres tablas ya
  tienen RLS): `Patient.passport` y `PatientUserProfile.passport` (NULL o 3..30 caracteres alfanuméricos, `.`, `-` y espacio en
  el medio; **sin único a propósito**: un duplicado no puede frenar un alta) y `Booking.agendaHiddenAt` /
  `agendaHiddenByUserId` (las dos juntas o ninguna, `Booking_agenda_hidden_check`; sin atarlo al estado, para que reactivar no
  dé 23514). Cabecera y locks en `prisma/migrations/20261130120000_hf_pasaporte/migration.sql`; objetos y gates con
  `[HF-MIG1..5]` (`tests/integration/hf-mig-pasaporte.test.ts`). Orden para prod:
  [RUNBOOK «M42e en prod»](MIGRACIONES-RUNBOOK.md#m42e) (precheck → backup → `migrate deploy` **antes** del deploy del código;
  compatible con el código viejo).

<a id="ga-hf-hallazgos"></a>**Reportes y su arreglo** (todo ✅ en el working tree; `[HF-…]` = test que lo custodia):

| ID | Sev. | Qué reportaron | Arreglo | Estado |
|---|---|---|---|---|
| HF-PASS | media | Un extranjero con pasaporte quedaba con el pasaporte metido en el DNI (único normalizado de M30) | Campo opcional «Pasaporte (opcional)», aparte del DNI, en el alta del staff (`components/patients/new-patient-drawer.tsx:207-208`), «Editar paciente» / «Editar datos» (`edit-patient-drawer.tsx:673-679`; no viaja si no se tocó, D-TEL-4), el alta en línea del modal «Nuevo turno» (`booking-modal/patient-section.tsx:94-101`), la incorporación del portal (`onboarding-form.tsx:124-127`) y «Datos personales» de «Mi cuenta» (`details-form.tsx:123-129`). Una sola regla para la app y la base: `lib/passport.ts` (`PASSPORT_RE` = el CHECK; guarda recortado y en MAYÚSCULAS; vacío = NULL; copy «Revisá el pasaporte: de 3 a 30 letras o números.»). Schemas `passportCreateField` / `passportPatchField` (`lib/validation.ts:99-105,196`). Se ve en el hero (`profile/hero.tsx:1122-1128`, «Pasaporte AB123»), en «Perfil» del consultorio del portal (`lib/portal-profile-internal.ts:241,272`) y en el export del consultorio (`lib/tenant-export-logic.ts:123-124`) | ✅ `[HF-PASS1..9]`, `[HF-PASS-U1..4]`, `[HF-PASS-F1..5]` |
| HF-PASS (propagación) | media | «Mi cuenta» → «Mandar el cambio a tus consultorios» no sabía del pasaporte | Viaja como **pedido** que aprueba el consultorio (`lib/portal-pending-changes.ts:29-77,281`; aprobarlo nunca da 23514), a diferencia del DNI, que sigue sin viajar. Vaciarlo no pide nada. **Default de la sesión, sin confirmar** (D-HF-1) | ✅ `[HF-PASS8]`, `[HF-PASS-F4]` |
| HF-TRN | media | Turnero: «Continuar» quedaba al pie de una tarjeta larga y no se veía; el «+54» trababa a los extranjeros; Celular y Email desalineados; «Más datos (opcional)» no decía qué había adentro; la gestión del turno no decía en qué estado quedó | «Continuar» en una barra pegada al pie en los pasos de elegir (`public-booking-wizard.tsx:624-628`, `public-booking.module.css:201`); el «+54» es un botón que pasa a número del exterior, con ayuda («¿Número del exterior? Tocá «+54» o escribilo con + y el código del país.», `components/ui/phone-input-logic.ts:43-47`, `phone-input.tsx:208`); `.grid2` con `align-items: start`; «Más datos: obra social, afiliado, etc. (opcional)» (`wizard/data-step.tsx:75-78`); Pasaporte opcional junto al DNI (`data-step.tsx:267-283`, ayuda «Si sos de otro país.»); tarjeta de estado «Turno cancelado» / «Turno reprogramado» con `role="status"` (`components/booking/manage/status-card.tsx:17-19`, `guest-booking.tsx:113,235`). En el server (`lib/public-booking-internal.ts:592-593,629`): ficha nueva guarda el pasaporte; ficha existente (matcheó por DNI) no se escribe (H4) y un pasaporte distinto va a la nota del turno («Pasaporte declarado online: …») | ✅ `[HF-TRN1..6]`, `[HF-TRN-U1..6]` |
| HF-MAIL | alta | «Saqué un turno en el turnero de TMP sin cuenta, con celular y email, y no me llegó el mail; tampoco al reprogramar desde el link de gestión» | **Causa:** la reserva matcheó por DNI una ficha de TMP **sin email**; por H4 el turnero no la escribe y el email tipeado quedó solo en `Booking.guestEmail`, así que no había destinatario. **Decisión de Martin (29-nov):** ese mail va al email tipeado, **sin escribirlo en la ficha**. `patientMailRecipient` (`lib/booking-guest-mail.ts:53`): manda la cuenta, después la ficha; el tipeado **solo** si no hay ninguno de los dos, con el nombre tipeado en el saludo y sin link de reclamo de cuenta (`viaGuest`). Lo usan la confirmación (`public-booking-internal.ts:1035`), la reprogramación (`portal-booking-reschedule-internal.ts:663`) y la cancelación (`portal-booking-cancel-internal.ts:878`) desde el link de gestión | ✅ `[HF-MAIL1..5]`, `[HF-TRN-M1..3]` |
| HF-AG | media | «Por profesional» con un solo profesional: el «1 de 1» sumaba una línea a cada fila y la card ocupaba todo el ancho | El rótulo solo con cupo ≠ 1 o sobreturno (`showOccupancy`, `components/agenda/grid/slot-cell.tsx:112`); tarjetas con ancho máximo en columnas 1/3, 50/50, 33/33/33 y 25 % según cuántas hay y el ancho **de la celda** (container query, `slot-cell.module.css:1-20,66-110`; `cardColumns`, `slot-cell.tsx:117`); CSS puro por el tope de bundle de `/agenda` | ✅ `[HF-AG1..5]` |
| HF-WEB | baja | El interruptor de precios decía «Pagar mensual» en los dos modos; las tarjetas de profesionales del sitio tenían bordes, degradé y sombras «de IA» | Rótulo visible «Pago anualizado» / «Pago mensual» según el modo (`components/marketing/pricing/pricing-section.tsx:91,93`; el nombre accesible sigue «Pagar mensual» y el estado lo da el checkbox nativo); sede clásica y «Precisa»: superficie lisa, foto a sangre en el tercio superior o iniciales (`sede-page.tsx`, `sede.module.css`, `precisa-site.tsx`, `precisa.module.css`). **«Precisa» ahora sí recibe la foto del profesional** (`lib/clinic-site-logic.ts:474-481`; enmienda de C6-ZA-11 / C-SIT3, ver ADR-056). **Default sin confirmar** (D-HF-2) | ✅ `[HF-WEB1..3]` |
| HF-NOTE | baja | «Agregar nota» quedaba suelto en el medio del hero; el Drawer repetía el título, con una banda blanca de pie y un textarea enorme | «Agregar nota» en la fila de acciones, junto a «Agregar turno» (`profile/office-note.tsx:245-250`, `hero.tsx:539`); la nota cargada, en un recuadro recortado a 2 renglones con «Ver todo» desde 140 caracteres o con un salto de línea (`office-note.tsx:191-196`, `office-note.module.css:90-92`); el Drawer sin el título repetido (rótulo solo para el lector, `office-note-drawer.tsx:152`) y con el pie alineado. **Enmienda de ADR-055 / C-QF-NOTE5** (antes: texto entero sin recorte, ZB-2 de CF6d) | ✅ `[HF-NOTE1..3]` |
| HF-ARC | alta | «Como admin / Secretaría no encuentro cómo eliminar un turno ni un paciente» | **Turno:** el server ya dejaba a la Secretaría (C-ARC2 / ARC-BK-H3, `agenda.operateAll`) y el botón existía, pero se llamaba «Archivar turno» y quedaba abajo de todo. **Paciente:** el server la frenaba: `setPatientArchived` / `bulkArchivePatients` exigían `full` (A2b-S-vis), premisa que PD-13 y PL-1b volvieron falsa. Gate nuevo `canArchivePatient` (`lib/capabilities.ts:468`): `full`, o `admin` con `patients.editAdmin` (Secretaría, Administrador/a, Titular sin agenda; el co-titular ya podía). Facturación y soporte siguen afuera («Tu rol no archiva pacientes.», `lib/patients.ts:192-204,1742-1756`). Copy «Eliminar turno» / «Eliminar paciente» (`status-actions.tsx:83-85,149`, `patient-archive-flow.tsx:26-30`, `hero.tsx:623`); la lista de pacientes sin el chip «a cargo» (`patients-list.tsx:106`) y con confirmación antes de archivar (antes archivaba sin preguntar si no había módulo de planes). Nada se borra en duro: sigue siendo archivar (ADR-050) | ✅ `[HF-ARC1..7]`, `[HF-ARC-U1..6]` |
| HF-HIDE | media | Los cancelados se acumulan en el día | X «No mostrar» en la tarjeta de un turno cancelado (Día, Por profesional, Por sala, Semana y Lista; `components/agenda/grid/hide-cancelled.tsx:19`): lo oculta de la agenda y sigue en la ficha, Archivados, Reportes, Caja y exports. Action `hideCancelledBookingFromAgenda` (`lib/agenda-hide-actions.ts:30`, `lib/agenda-hide-internal.ts:66-90`): permiso de operar el turno (el de cancelar), CAS, idempotente, auditada `booking.agenda_hidden`, hora de la base. Regla de lectura única en `lib/agenda-hidden.ts` (aplicada en `lib/bookings.ts:510`): oculto = CANCELLED y `agendaHiddenAt` ≥ `cancelledAt`; **vuelve si se reactiva o si se cancela de nuevo** (cancelación nueva = decisión nueva). Confirma con «¿Ocultar este turno cancelado de la agenda? Lo seguís viendo en la ficha del paciente.» (`hide-cancelled-run.tsx:10-16`, en un chunk diferido por el bundle) | ✅ `[HF-HIDE1..8]`, `[HF-HIDE-U1..6]`, `[HF-HIDE-B1..2]` |

**Estado de ejecución.** Prod: M36 → M42d desde el 29-nov (73 migraciones). **M42e pendiente en prod**; local 74. El código del
hotfix **no puede deployarse antes de M42e**: el cliente de Prisma nuevo lee las columnas nuevas.

<a id="ga-hf-defaults"></a>**Decisiones con default (sin confirmar por Martin).** La del mail es de Martin (29-nov, tabla de arriba); estas son de las sesiones:

| # | Default | Recomendación |
|---|---|---|
| D-HF-1 | El pasaporte de la cuenta del portal se propaga a las fichas **como pedido que aprueba el consultorio**, no directo y no bloqueado como el DNI (no es único ni identifica) | Confirmar |
| D-HF-2 | «Precisa» muestra la foto del profesional en su tarjeta (opt-in y foto ya resueltos en el DTO); la portada y la galería siguen sin fotos | Confirmar |
| D-HF-3 | «Eliminar turno» / «Eliminar paciente» como rótulo de la UI de turnos y pacientes, aunque la acción y Archivados sigan diciendo «archivar» / «restaurar»; el resto de los tipos (archivos, servicios, obras sociales, equipo) sigue «Archivar» | Confirmar (la palabra que busca la Secretaría; el confirm aclara que se restaura) |
| D-HF-4 | Archivan pacientes `full` y `admin` con `patients.editAdmin`; Facturación, soporte y el profesional sin relación (`basic`) no | Confirmar (archivar no toca HC) |
| D-HF-5 | El pasaporte se guarda en MAYÚSCULAS, recortado y sin quitar separadores del medio, **sin único ni índice**: un duplicado no puede frenar un alta | Confirmar |
| D-HF-6 | «No mostrar» lo hace quien puede operar el turno (el permiso de cancelar); reactivar no limpia las columnas | Confirmar |
| D-HF-7 | «Ver todo» de la nota desde 140 caracteres o con un salto de línea | Confirmar |

**Lo que quedó afuera (a propósito o para después):**
- **Pasaporte:** CSV de pacientes, vista de imprimir, «Pedir un cambio» del portal e import. El **DNI sigue obligatorio** en el
  turnero y en el alta del staff.
- **Mails:** los avisos de cambios hechos por el **equipo** no usan el `guestEmail`; solo la confirmación del turnero y la
  reprogramación y cancelación desde el link de gestión.
- **Pendiente técnico:** `diagnose-auth` S21 contra el Supabase real da `500 unexpected_failure` en vez de `email_exists`
  (el email no cambia: la app ya chequea antes y lo trata como error reintentable): corregir el fake
  (`tests/helpers/gotrue-fake.ts`) en otra sesión (supuesto S21 en `scripts/diagnose-auth.ts:60`).
  `tests/integration/saas-billing-cron.test.ts:230` depende de la fecha (frágil).
- **Copy que quedó mezclado:** con el módulo `planes`, «Eliminar paciente» abre el cuadro L9 que sigue diciendo «¿Eliminar este paciente?» (alineado el 30-nov); sin planes el confirm dice «¿Eliminar este paciente?». Decidir si el L9 también pasa a «Eliminar» (D-HF-3).
- **Doc fuera de esta tanda:** `.docs/TESTING.md:1510` («archivar exige acceso completo») quedó vieja con HF-ARC.
- **Nombre:** «HF» ya era la Tanda A (HF-1a/1b/2a/2c/3); estas son sesiones del hotfix post-deploy, con IDs `[HF-<sesión><n>]`
  (ver CLAUDE.md).

### Resumen del checklist (al 2026-09-29)

> **Histórico.** Los conteos son del 29-sep y no se recuentan: el estado vivo está en cada tabla de ronda (la última,
> «Ronda GA»).

93 filas en total (26 confirmados + 62 menores + 5 ítems nuevos). No incluye los hallazgos de la
auditoría del 23-sep ni los de A2/A3 (tabla de arriba). *Los conteos de abajo son del 29-sep; los cierres
del 30-sep (toggles de cobro, `native-confirm-alert`, y los 🟡 de rate-limit/Sentry/`logica-en-use-server`) no
se recontaron.*

| Estado | Confirmados | Menores | Nuevos | **Total** |
|---|---|---|---|---|
| 🟢 CERRADO | 21 | 36 | 2 | **59** |
| 🟡 PARCIAL | 1 | 5 | 1 | **7** |
| ⏸ DIFERIDO-CON-GATE | 0 | 4 | 0 | **4** |
| 🔴 ABIERTO | 4 | 17 | 2 | **23** |

Confirmados que siguen 🔴 al 30-sep: `practitioner-userid-unique-blocks-multitenant` (C0; 🟢 en IAM-1, 14-oct),
`no-saas-billing-charge-clinic` y `plan-fields-inert-no-upgrade-no-enforcement` (C2).
`c1-ratelimit-inmemory` pasó a 🟡: el código se endureció en A3a y falta solo la env de Upstash (dueño). El
**flip prod** de `rls-bypassed-by-superuser-role` (🟢 solo en código) sigue siendo del dueño; su prerrequisito
de código (`p2002-target-null-bajo-rls`) se cerró en A2a-S06.

---

## 3. Ítems del audit anterior (2026-06-18) — CERRADOS 🟢

Verificados como resueltos en el código actual (no vuelven como findings):

- **Optimistic concurrency** (`expectedUpdatedAt`) en `lib/bookings.ts` (6 usos) — update/delete/setStatus.
- **`updateBooking` transaccional** bajo `runWithRls` (TOCTOU cerrado).
- **Coverage reads deterministas** (order by `id` desc) y `resolveInsurerName` para free-form.
- **Catches genéricos de acción loguean** (`logger.error`): createBooking, createPatient, updatePatient,
  createService, createInsurer. (El residual de M2 son solo los catches de `notifications-internal.ts`
  y `audit-extension.ts` → menor `m2-silent-catches`.)
- **Webhook MP:** firma requerida siempre que `MP_WEBHOOK_SECRET` esté seteado, prod 503 sin secret,
  replay 5 min, consumo idempotente, payload redactado.
- **Middleware** strippea `x-tenant-slug` **y** `x-tenant-id`; auth callback gatea `email_confirmed_at`
  + no re-bind (anti-takeover).
- **RLS avanzó** respecto del snapshot de junio: `patients.ts` migrado a `runWithRls` (H1 sigue
  abierto solo para sessions/exercises/conditions/services/insurers → absorbido por
  `cliente-tenant-unico-guc`).

---

## 4. Findings refutados (verificación adversarial)

- **`h1-rls-optin`** (enunciado original: "sessions/exercises/conditions/services/insurers no usan
  `runWithRls`"). **Refutado como estaba redactado**: sobre-alcanzado y con severidad inflada. Tiene
  un núcleo real (esos módulos no tienen backstop RLS) que se absorbe en `cliente-tenant-unico-guc`,
  pero el problema de fondo no es "opt-in" sino que **RLS está globalmente inerte** (§0) — cambia el
  diagnóstico, no solo el scope.
- **`h3-etapa2-stub`** (enunciado: "módulo Etapa-2 parcialmente stub"). **Refutado**: 2 de 4 síntomas
  son falsos contra el código real y la severidad alta está inflada — es un **feature-gap
  planificado**, no un bug. El residual real (falta UI de autoría condición↔ejercicio) se planifica
  como épica `guia-diagnostico-completa` (Etapa 3), no como finding de auditoría.

---

## 5. Inventario de "preservar" (patrones correctos — NO regresar en el hardening)

Estos patrones están bien hechos. Todo prompt de sesión que toque su área debe incluir el preserve
correspondiente: el riesgo mayor de sesiones chicas en paralelo es que un agente "arregle" algo que
era intencional.

1. **`lib/rls.ts`** — `runWithRls` setea `app.current_tenant_id` vía `set_config(..., true)` local a
   la transacción. No romper la semántica local-a-tx.
2. **`lib/session.ts`** — `getActor()` throws / `tryGetActor()` null; demo actor gateado por
   `KINESOFT_ALLOW_DEMO_ACTOR` + `NODE_ENV !== "production"` + tenant `movare`. No relajar el gate.
3. **`middleware.ts:109-189`** — borra `x-tenant-slug` y `x-tenant-id` de cada request (`:127-128`) y solo re-setea
   `x-tenant-slug` para `/c/<slug>` y subdominios (`:176-186`, anti-smuggling). Preservar el orden delete-then-set.
   Desde A3b (30-sep) el mismo middleware **refresca la sesión de Supabase** (`refreshSupabaseSession`, `getAll`/`setAll`
   + `getSession()`, `:77-107`), copia las cookies al request y a la respuesta, marca `private, no-store` si hubo
   Set-Cookie (`:151-154`) y deja pasar `/_next` y `/api/webhooks` sin tocarlos (`:113-115`). El strip y el
   `x-request-id` (`:132-137`) corren en **todos** los caminos, también cuando hubo refresh: no separarlos.
   **Nota BO5-B (14-oct):** el modo mantenimiento (`lib/maintenance.ts`; `:117-119` y `:158-174`) va **después** del
   bypass de webhooks (MP nunca se corta) y **después** del strip y del `x-request-id`, que corren igual en el 503; con
   el modo prendido lo bloqueado no refresca la sesión. Con `off` el camino es idéntico al de antes.
4. **`lib/mercadopago.ts`** — firma HMAC-SHA256 con `timingSafeEqual`, ventana de replay 5 min,
   `consumeWebhook` idempotente por `(externalId, status)`, `redactPayload` allow-list; prod 503 sin
   `MP_WEBHOOK_SECRET`. No reintroducir carve-out por `NODE_ENV` en la firma. **Desde A2b (30-sep):**
   `nextPaymentStatus` (`:184`) nunca baja un PAID salvo a REFUNDED; cada evento queda en
   `rawPayload.attempts` (redactado, últimos 20); todo corre en una tx con `SELECT … FOR UPDATE` sobre el turno
   (`:283`) + reintento como update ante P2002; solo PENDING pasa a CONFIRMED y **nunca se reactiva** un turno
   CANCELLED/NO_SHOW/COMPLETED (se registra el pago y se avisa "revisá el reembolso").
   **Enmienda T5 (22-oct, ADR-026):** la ruta suma una rama **aditiva**: con `?acct=` va a `handleConnectWebhook`
   (`app/api/webhooks/mercadopago/route.ts:45-47`); sin `acct`, la rama legada es **byte a byte igual** (firma, replay,
   `consumeWebhook`, texto «revisá el reembolso»; `tests/integration/mp-webhook.test.ts` intacto y en verde). Lo único
   que cambió en `lib/mercadopago.ts` es `alsoAgendaOperators: true` en el aviso (`:467`). La rama nueva no relaja nada
   de esto: ver §5.63.
   **Enmienda T6 (22-oct, ADR-027, C-MPS6):** una segunda rama aditiva, **después** de `?acct=`
   (`app/api/webhooks/mercadopago/route.ts:49-50`): `?scope=saas` o un topic de suscripción (`isSaasTopic`) →
   `handleSaasWebhook`, que firma **siempre** con `MP_WEBHOOK_SECRET` y re-pide el recurso (§5.79). En el legado,
   `consumeWebhook` suma dos líneas: un pago con referencia `saas:` delega en el consumidor SaaS (`lib/mercadopago.ts:261`)
   y, con el MP falso, el SDK no sale a api.mercadopago.com (`:257`; `fakeMpAllowed()` es false en Vercel). Sin `saas:`
   y fuera del simulador, el legado sigue byte a byte (`mp-webhook.test.ts` sin cambios).
   **Enmienda HD-4 (PV, 27-oct):** el cuerpo del webhook de MP ya no se lee con `req.clone().json()`. Se lee una sola
   vez, y solo si a la query le falta `data.id`/`id` o `type`/`topic`, con `readCappedBody` (`lib/http/capped-body.ts`,
   compartido con el webhook de WhatsApp) y un tope de 64 KiB (`MP_WEBHOOK_MAX_BYTES`; Content-Length declarado de más
   o chunked que se pasa → 413 sin consumir). Mismos fallbacks; JSON inválido = null. Siguen iguales: HMAC con
   `MP_WEBHOOK_SECRET`, anti-replay 5', redact, orden rate limit → query → `?acct=` → SaaS → legado;
   `mp-webhook.test.ts` sin tocar. Test: `tests/unit/hd4-mp-webhook-cap.test.ts`.
   **Enmienda CF5a (10-nov, ADR-040):** la ruta y la rama legada **no cambian** (`app/api/**` fuera del diff,
   `mp-webhook.test.ts` intacto). Cambia solo el consumidor de la rama `?acct=` (`lib/mp-connect/consume.ts`): lockea el
   turno **efectivo** (`COALESCE(imputedBookingId, bookingId)`, relock con 2 reintentos y después 503), escribe
   `rawPayload.flags` (duplicado, monto distinto, motivo de lapso) y `rawPayload.duplicates` (tope 10) **en la misma
   escritura** del intento, corre `slotBlockedInTx` con los locks de cupo tomados y, **después del commit**, reintegra
   solo los duplicados de MP (`autoRefundDuplicates`, clave `kinesoft-dup-<cobro>-<pago>`, con presupuesto de tiempo;
   lo que falla lo barre el cron). Siguen iguales: HMAC con `MP_WEBHOOK_SECRET`, anti-replay 5', tope de 64 KiB, `KEEP` /
   `redactPayment` y el re-pedido del pago con el token del vendedor (§5.63). No mover el reintegro adentro de la tx.
5. **`lib/copago.ts`** (re-exportado por `lib/billing-internal.ts`) — `resolveBookingCopagoCents` con precedencia estricta nullable
   (`Booking.copagoCents` → `Coverage.copagoCents` → insurer → Particular → service); 0 es
   intencional. Fuente única de copago. No duplicar el cálculo.
   **Enmienda CF3 (04-nov, D-CF3-1, ADR-035):** entra `PractitionerService.priceCents` (inputs `practitionerPriceCents?` e
   `insurerIsParticular?`). Turno → con OS real: copago propio → OS → **profesional** → servicio; particular sin
   cobertura: **profesional** → Particular → servicio (`particularQuoteCents`); cobertura a la fila «Particular»: copago
   propio → **profesional** → copago de esa fila → servicio (sin `particularCopago`). Con el precio del profesional en
   NULL el resultado es **idéntico** al anterior (barrido en `cf3-copago-ladder.test.ts`; los 9 casos de
   `copago.test.ts` intactos). Todo caller que pase el precio del profesional **tiene que** seleccionar
   `insurerRef.isParticular` y pasar `insurerIsParticular`. Se congela al cobrar con el profesional **actual** del turno.
6. **`lib/visibility.ts`** — `patientAccessFor`/`bulkPatientAccess`; PHI **nulificado en la
   proyección**, no solo oculto en UI; sin N+1. No mover el corte de acceso a la capa de UI.
   **Enmienda ES1 (PD-13, nivel `admin`) + PL-1b (H-PL1, decisión 8):** `AccessLevel` = `full | admin | basic | none`.
   Un **miembro** sin `clinical.read` (ASSISTANT, BILLING y el Titular/Admin que no atiende: `!isClinicalMember`, la
   misma regla de `capabilitiesForMember`) tiene **siempre exactamente** `admin` sobre todos los pacientes del tenant:
   nunca `full` (ni por ser OWNER/ADMIN, ni con "Consultorio común", share o asignación) y nunca menos. Se resuelve
   **antes** de mirar el rol (`memberTier`, `lib/visibility.ts:160,231-232,284,289`); soporte sigue como ASSISTANT.
   `admin` ve datos
   administrativos (nombre, DNI, contacto, OS/cobertura, emergencia, turnos, estado de cobro), nunca HC. **Regla:**
   todo chequeo que habilita HC o escritura clínica es `=== "full"` (o `canWriteClinical`), **nunca** `!== "basic"`:
   con `admin` la forma negativa abre de más.
   **Enmienda BC2 (C-HCR1, ADR-046, 14-nov): `full` = DATOS, nunca HC ajena.** Abre contacto, cobertura, nacimiento,
   domicilio y turnos, operar según `canOperateBooking` y escribir HC **propia** (`clinicalWriteError`). Fuentes: Titular
   o co-titular que atiende, `sharedPatientView`, a cargo, grant vivo hacia mí (cualquier scope) y turno no cancelado
   conmigo (`HCR_BOOKING_DATA_ACCESS`, prendida). Ver una ficha, archivo, resumen o nota de plan/sesión ajenos sale
   **solo** del resolver por registro (`lib/clinical-visibility-*`, §5.101). `PatientShare` congelada (M32): no se lee.
7. **`lib/bookings.ts`** — `expectedUpdatedAt` (optimistic concurrency, 6 usos); mutaciones bajo
   `runWithRls`. No quitar el chequeo de `updatedAt`.
8. **`app/auth/callback/route.ts`** — linkea `Patient` solo si `email_confirmed_at` y (`userId==null`
   o ya coincide); nunca re-bindea un `Patient` ya linkeado (anti-takeover). Desde A3b tampoco vincula
   fichas a una identidad con Membership (staff ≠ paciente, `:62`).
   **Enmienda IAM (14-oct):** la regla vive en `lib/portal-link-internal.ts` (testeable contra Postgres). Match de email
   **exacto** (`emailEqualsFilter` + `sameEmail`, hallazgo ILIKE). El vínculo lo dispara `linkPortalPatientsOnSignIn`
   según el `next` (`/portal` = cada consultorio con ese email; `/portal/c/<slug>` = solo ese), tanto en `/auth/callback`
   (Google) como en `/auth/confirm` (magic link): antes dependía de un `?tenant=` que nadie armaba y no ocurría nunca.
   ~~Con dos fichas del mismo email en un consultorio vincula siempre la más vieja (determinístico).~~ El log de rechazo
   no lleva el email.
   **Enmienda ES4 (15/16-oct):** con dos o más fichas del mismo email en el consultorio el resultado es `ambiguous` y
   no vincula: lo decide la invitación del consultorio (token firmado a UNA ficha, `/portal/vincular`; PD-15). La
   autorización del portal es el vínculo `(tenantId, userId)` (`lib/portal-identity-internal.ts`), y la única escritura
   es el CAS `linkPatientCas` (count 1). Las fichas archivadas no son candidatas ni cuentan para `ambiguous`; archivar
   desvincula (ES4-Z M1).
9. **`lib/files.ts`** — `ALLOWED_MIME`, `SAFE_EXT_RE /^[a-z0-9]{1,8}$/` contra traversal,
   `getDownloadUrl` audita cada URL firmada. Mantener el audit por descarga.
10. **`lib/insurers-internal.ts`** — `resolveInsurerName` normaliza y linkea free-form al catálogo
    (server-only).
11. **`lib/datetime-ar.ts`** — helpers AR fijos UTC−3 sin DST (`localToARIso`, `toARDateKey`,
    `toARDow`, `toARHour`). **Correcto en su totalidad.** Toda lógica wall-clock debe pasar por acá.
    **Excepción a respetar:** el round-trip UTC-midnight de `dateOfBirth` (`<input type="date">`) NO
    debe recibir tz AR.
12. **`lib/*-internal.ts`** — billing/insurers/public-booking/notifications con `import "server-only"`;
    no exponerlos como RPC (`"use server"`).
13. **`lib/rate-limit.ts`** — ruta Upstash con `INCR`+`PEXPIRE NX`; desde A3a (30-sep) con try/catch +
    `AbortSignal.timeout(1500)` + validación de la respuesta, y **ante cualquier falla cae a `memory()` con log**
    `rate_limit.upstash_fallback` (un Upstash caído no rompe el login). Claves con prefijo
    `rl:<VERCEL_ENV|dev>:` (preview y prod no comparten contadores) y purga del `Map` a 10k claves. La IP sale
    **solo** de `clientIp()` (`lib/client-ip.ts`); no volver a parsear `x-forwarded-for` a mano.
14. **Auditoría (`lib/audit.ts`)** — enmendado en PL-A (15-oct, plan §20.5.9): `lib/audit-extension.ts` y
    `getAuditedPrisma` se **borraron** (nunca estuvieron cableados) y `audit()` suelto ya no existe. Las lecturas de
    PHI no se auditan. Queda: seguridad/acceso, plata e integridad de HC con `auditInTx` **en la tx del write**;
    exports y descarga de adjunto con `auditSecurityEvent()` (tx propia del canal service, allowlist
    `SECURITY_EVENT_ACTIONS`, funciona en solo lectura, no traga el error); Plataforma con `auditPlatform*InTx`.
    Guard: `tests/unit/audit-guard.test.ts` (sin `audit(` ni `console.error` en `lib/`; errores con `reportError`).
15. **`vercel.json` + `scripts/vercel-build.mjs`** — auto-migración en deploy **solo en Production**
    (`VERCEL_ENV=production`, desde A0b) + región `gru1`; `directUrl=env("DIRECT_URL")`. No volver a
    migrar en Preview.
16. **`package.json`** — scripts `prisma:*` envueltos con `dotenv -e .env.local` (evitan el footgun de
    pegarle a Supabase prod); la operación de prod va por `db:prod:*`, que lee solo `.env.prod.local`.
    Seeds/scripts con `assertSafeTarget` (A0b). `tsconfig` strict sin `noUnusedLocals`, excluye
    `scripts`.
17. **Anticipos de diseño ya presentes** — `Booking.seriesId` poblado para regrupar series sin
    migración destructiva; enum `Role` con ASSISTANT/BILLING/ENTERPRISE mirando al futuro; schema
    100% dinero en `*Cents Int`. No revertir.
18. **`lib/booking-capacity.ts` — contrato de `isHoldingCapacity` (A2, 30-sep).** Puro, sin reloj propio
    (`now` lo pasa el caller). Deja de contar para el cupo **solo** la reserva pública impaga y vencida:
    `isPublicReservation` && `status = PENDING` && `paymentStatus ∈ {UNPAID, FAILED}` && `now - createdAt >
    PUBLIC_HOLD_CAPACITY_MS` (exactamente en el límite todavía retiene). **Enmienda CF4 (D-CF4-11):** el plazo era 30 min;
    ahora son 25 = la pasarela de pago de 15 (`PENDING_PUBLIC_HOLD_MS`) + 10 de margen invisible para la confirmación de
    MP (`PUBLIC_HOLD_CONFIRM_GRACE_MS`). Una reserva así vencida además se **oculta** en toda lectura del staff y del
    portal (`lib/booking-visibility.ts`) y se libera en la misma tx si ese paciente vuelve a tener turno en ese instante
    (`lib/booking-lapsed-hold-internal.ts`). El filtro de CANCELLED es del caller. Lo consumen el motor de
    disponibilidad (`lib/availability/classify.ts`, `next-free.ts`, `slots.ts`; B-pre), create/update/batch de
    `lib/bookings.ts`, el turnero público y el webhook. **El discriminante es la
    key, no `patientId != null`:** `isPublicReservation({idempotencyKey, patientId})` (`:97`) reconoce
    `pub:<tenantId>:<uuid>` y el formato pre-A2 `<tenant>:<prof>:<ISO>:<patientId>` (último segmento = el
    `patientId` de la fila); ante la duda **retiene**. Por eso `createBooking` descarta toda key de cliente
    con prefijo `pub:`. No simplificar a "PENDING con paciente": un guest de la recepción al que se le asigna
    paciente quedaría idéntico y liberaría el cupo.
19. **`lib/safe-next.ts`** — `safeNext`/`safeNextFromUrl` aceptan solo paths propios (empieza con `/`, sin `//`,
    sin `\`, sin caracteres de control, y el origin no cambia al resolverlo contra un centinela) y `isAllowedOrigin` chequea Origin/Sec-Fetch-Site en los POST de auth. Todo `next=` de
    sign-in, sign-out, google, callback, confirm y login pasa por acá; no concatenar `${APP_URL}${next}`.
20. **`lib/recovery-cookie.ts`** — cookie `ks_recovery` httpOnly de 15 min, valor `<userId>.<exp>.<hmac>`
    firmado y verificado con `timingSafeEqual`. Solo la setea `/auth/confirm` en `type=recovery`; el reset
    (A3c) la exige para no pedir la contraseña actual y la borra tras el éxito (un solo uso). No reemplazarla por
    un flag sin firma ni alargar el TTL.
21. **`lib/supabase/cookie-options.ts`** — cookies de Supabase `httpOnly`, `secure` en prod y `sameSite=lax`.
    `lib/supabase/browser.ts` hoy no tiene importadores: si se usa para auth del lado cliente, revisar el
    httpOnly antes (el cliente no podría leer la sesión).
22. **Staff ≠ paciente (A3b)** — una identidad con Membership no se trata como paciente en el portal, el
    callback no le vincula fichas, `createInvitation` rechaza un email de Patient con portal vinculado **del
    propio tenant** (no consultar otros tenants: sería un oráculo cross-tenant) y `acceptInvite` rechaza si
    `Patient.userId = user.id` o el email es de un Patient con portal. **Desde IAM-2b** la regla vive en
    `usedAsPortalPatient` (`lib/invite-activation-internal.ts`) y la aplican las dos puertas de `/invite`:
    `acceptInvite` (con sesión) y `activateInvitation` (crea la cuenta), esta última ANTES de tocar GoTrue.
23. **`lib/redact.ts` + Sentry sin cliente** — logger y `beforeSend*` de Sentry pasan por `redact()`
    (claves sensibles + emails, JWT, Bearer/Basic, tokens MP, `?token=`/`code=`, DNI con formato);
    `sendDefaultPii: false`; Sentry es **no-op total sin `SENTRY_DSN`**. No agregar el SDK de cliente sin
    pasar por C1 (presupuesto de bundle).
24. **Exports solo por ruta** — `exportBookingsIcs` y `exportPatientsCsv` viven en `lib/*-export-internal.ts`
    (`server-only`); la única puerta es su ruta (`/api/agenda/export`, `/api/pacientes/export`) con rate-limit,
    tope de rango y audit. No re-exportarlos desde un `"use server"`. **Desde ES1** el ICS decide el detalle con
    `bookingFieldAccess` (acceso full **y** `clinical.read`, `lib/bookings-export-internal.ts:68-84`): no volver a
    gatear solo por nivel.
25. **Gate de onboarding (A3c)** — `app/(app)/layout.tsx` decide con `decideAppGate`
    (`lib/onboarding-logic.ts:100`, pura y testeada): sin sesión → `/login?next=` (vía `x-pathname` del
    middleware + `safeNext`), sin membresía → `/onboarding`, OWNER con `onboardingCompletedAt == null` →
    `/onboarding`. La migración backfilleó `onboardingCompletedAt = createdAt`, así que los tenants existentes
    (el cliente vivo) no ven el stepper. No mover el gate a la UI ni saltearlo para "acelerar" un alta.
26. **`lib/tenant-bootstrap.ts` es el único camino de alta de tenant** — `bootstrapTenant` crea Tenant +
    Practitioner + Membership OWNER (aceptada) + Insurer "Particular" en una tx, con slug libre derivado del
    nombre, y rechaza un Practitioner de otro tenant. Lo usan `/onboarding` (paso 2) y
    `scripts/create-tenant.ts`. El signup **no** crea tenant: no volver a crearlo ahí ni con
    `admin.createUser({ email_confirm: true })` (era H5).
    **Enmienda IAM-2b (14-oct, IAM-D1):** `createUser({ email_confirm: true })` (en el puerto,
    `authAdmin().createUser({ emailConfirm: true })`) se permite **solo** en la activación de una invitación con
    token válido (`lib/invite-activation-internal.ts`: el link llegó a ese email y el email lo fija la invitación,
    no quien activa) y en el script `create-tenant`. La adopción de un usuario zombie en la misma activación
    (`updateUserById({ emailConfirm: true })`, solo si `canSafelyDeleteAuthUser`) entra en la misma excepción. Lo
    vigila `tests/unit/email-confirm-guard.test.ts` (fuera de esos archivos, del puerto y de
    `scripts/diagnose-auth.ts`, un `email_confirm: true` / `emailConfirm: true` rompe el test).
    **Enmienda BO2-A (14-oct):** el alta desde Plataforma (`lib/platform-provisioning-internal.ts`) es un segundo
    llamador de `bootstrapTenant` (con la vertical, los servicios iniciales y el plan/trial por el escritor único). Crea
    la cuenta del titular **sin confirmar y sin contraseña** (`createUser({ emailConfirm: false })`, `:163`; no entra en
    la excepción de IAM-D1) y le manda un link de recovery a `/reset` (`issueAccessLink`, `:365`): el email lo confirma
    ese link, que llega a esa casilla. El signup sigue sin crear tenant.

27. **Motor de disponibilidad y su paridad (B-pre).** `lib/availability/*` es puro (sin DB, `now` inyectado,
    reloj por `lib/datetime-ar.ts`); el único punto de DB es `lib/availability-loader.ts`, con `db` inyectado (tx
    de `runWithRls` o `prismaService` en el turnero) y `where: { tenantId }` a mano en cada query. El contrato es
    `lib/availability/types.ts`: `classifyInstant`/`nextFreeSlot` reciben **`scheduledRanges`** (no
    `workingRanges`); `RecurrenceInput.daysOfWeek` es 0=Lun y `dow` es 0=Dom; mensual = mismo día ajustado al
    último del mes; paso 15 / 14 días; turnos cargados desde 480 min atrás (240 hasta PV, ver enmienda HD-13). **Paridad:** con el backfill aplicado
    la salida es idéntica a la de ef3281f (`tests/unit/availability-*.test.ts` contra el oráculo congelado
    `lib/booking-schedule.ts`, más `tests/unit/public-slots.test.ts` sin cambios). Un cambio de comportamiento
    va al motor con su propio test de paridad, nunca editando el oráculo. **ES1 (aditivo, sin cambiar la paridad):**
    `patientConflictsAt` exportado desde `lib/availability/classify.ts` y `nextFreeSlot({until?})` (cota exclusiva);
    `availability-*.test.ts` y `public-slots.test.ts` siguen sin cambios. **Fallback permanente:** profesional
    sin franjas = horario del tenant lun-sáb en la sede principal; `Booking.locationId` null = principal. Sin
    cache de disponibilidad a propósito. **Enmienda T3 (AS-D9, T3c-2l `9b39fc6`):** el paso del turnero es por servicio,
    `publicSlotStepFor(d) = clamp(ceil15(d), 15, 60)` (`lib/public-booking-slots.ts:66-79`: 15→15, 20→30, 50→60, 90→60);
    el paso fijo `PUBLIC_SLOT_STEP_MIN = 45` queda solo para `buildPublicSlots` (envoltorio de A2b, oráculo de paridad,
    `:56`) y `public-booking-engine.test.ts` se reescribió
    con el paso nuevo. El paso del staff sigue en 15. **T3 (aditivo):**
    `SlotUnavailableReason`/`InstantClass` suman `"tope-intervalo"` y `BuildSlotsInput.intervalCap?`; sin tope la salida
    es la de antes.
    **Enmienda PV (HD-13, W1d):** lookback 240→480 (`BOOKING_LOOKBACK_MIN`, `lib/availability/types.ts`) = tope
    `Service.durationMin`; lo comparten loader, `countCapacityOverlaps`/`countAgendaOccupancy` y `checkPatientOverlap`;
    en el preservado §5 solo cambia la cota `gte` (misma sentencia; perf `f.createBooking` 31/5, lote 182/22, agenda 12).
    Locks por día AR. Oráculo `booking-schedule.ts` (240) NO se edita. Cierra «Hallazgo B cupo-lookback-240» y
    `public-overlap-lookback-sin-uso`. Test `hd13-long-booking-lookback`.
    **Enmienda CF (ADR-032, carve-out de paridad):** `AvailabilityInput.agendaRules` / `publicMinLeadMinutes`,
    `ClassifyInstantInput.exclusiveService`, `BuildSlotsInput.exclusive` y la clase `"otro-servicio"` son aditivos: **sin
    `exclusiveService` la salida es la de antes, sin claves nuevas**. Los fijados `availability-classify.test.ts:372` y
    `booking-schedule.test.ts:434` pasan sin editarse; la regla nueva tiene su test (`[CF-E1..7]`). Los oráculos no cambian:
    `buildPublicSlots` sigue con paso **45** y `nextFreeSlot` / `firstFree` con **15**. El paso del selector lo resuelve el
    server (staff: profesional → consultorio → 15; turnero: profesional → consultorio → `publicSlotStepFor`). Con regla
    exclusiva `nextFreeSlot` conserva todos los turnos del profesional (como con tope). El lookback sigue en 480 y lo
    comparte la consulta de «otro servicio» (misma sentencia de `countAgendaOccupancy`).
28. **Orden de locks en escrituras de agenda (B-pre).** Siempre **cupo → sedes (compartido) → filas**: (1)
    `lockCapacityWindow` (`lib/booking-cap-lock.ts`: `pg_advisory_xact_lock` por tenant + profesional + servicio
    + **día AR**, todos los días que toca el turno, en orden ascendente), (2) `lockTenantLocationsShared` y
    **recién después** validar la sede `where {id, tenantId, active}` (`lib/location-lock.ts`), (3) contar,
    re-chequear bloqueos y escribir, todo en la misma tx. Lo cumplen create/update/batch (`lib/bookings.ts`), el
    submit del turnero (`lib/public-booking.ts:516,546`) y `applyDayLock` (`lib/time-blocks.ts:468,608-617`,
    claves ordenadas por profesional, servicio). El batch usa una tx por fecha. No invertir el orden ni contar
    fuera de la tx (reabre el TOCTOU de cupo y abre deadlocks). **Enmienda ES2b (§5.40, ADR-004):** el invariante es
    el **orden global**, no "un turno por tx": una tx puede tomar los cupos de N turnos si los ordena
    (`lockCapacityMany`); Planes antepone `lockPlanPatient` y fija el orden de filas Booking → Session →
    TreatmentProgram. **Enmienda SR (C2 (1b), ADR-004):** la sala va entre cupo y sedes, en la misma sentencia que el
    cupo (`lockCapacityAndRoomsMany`). **Enmienda T3 (C2 (1c), ADR-004, C-AS3):** **cupo → hora del profesional → sala →
    sedes → filas**. La clave `kinesoft:phour:<t>:<profesional>:<hora AR>` (`lib/booking-cap-lock.ts:295`; la hora contiene
    cualquier intervalo de 15/30/60, así que no depende de la config) va **en la misma sentencia** que el cupo y las salas
    (`lockAgendaKeysMany`, `:347`: todo el cupo, después todas las horas, después todas las salas, cada grupo ordenado);
    `lockCapacityMany`/`Window`/`AndRoomsMany` quedan como envoltorios con su firma. La toman siempre altas, lote, edición
    que cambia de intervalo o reactiva y el submit del turnero; no la toman bloqueos, candado, promoción del hold ni
    Planes (B4, riesgo aceptado).
    **Enmienda C2 (1d), CF (30-oct; regla «no atiende servicios distintos a la vez», ADR-032):** paciente → cupo → **día del
    profesional** → hora → sala → sedes → filas. Clave `kinesoft:pday:<t>:<profesional>:<día AR>` (`practitionerDayLockKey`):
    dos turnos que se pisan comparten al menos un día AR de los que cubren; la de cupo lleva el servicio y la de hora solo la
    hora de inicio (09:30 + 60' y 10:00 no la comparten), así que sin ésta dos altas de servicios distintos leían «0 de otro
    servicio» y entraban las dos. Va en la MISMA sentencia (`lockAgendaKeysMany`: todo el cupo → todos los días → todas las
    horas → todas las salas, cada grupo ordenado, `WITH ORDINALITY … ORDER BY o`): 0 sentencias nuevas. Se toma SIEMPRE (no
    depende de `allowParallelServices`) en altas, lote, edición que cambia la ventana o reactiva, submit del turnero y Planes
    (motor y «este y los siguientes», en el superconjunto junto al cupo, sin hora). No la toman bloqueos/candado
    (`lockCapacityScope` ya toma el cupo de todos los servicios del día) ni la promoción del hold. `capLocksHeld` = «el caller
    ya tomó cupo y día (y hora, salvo Planes)».
29. **`Booking.isOverbooked` + prefijo `[SOBRETURNO]` hasta el contract.** `isOverbooked` es la fuente; los
    write-paths **siguen escribiendo** el prefijo en `notes` (el código viejo que convive durante el deploy y las
    notas que ve el usuario lo usan) hasta la migración contract posterior a B-pre. No dejar de escribirlo ni borrarlo de las notas existentes.
30. **Backfill de `agenda_foundations` idempotente y re-ejecutable.** Bloque entre `>>> BACKFILL
    agenda_foundations BEGIN` y `<<< … END`: `WHERE NOT EXISTS` + ids md5 determinísticos (`agenda_foundations:…`,
    los mismos que usa `lib/agenda-defaults.ts`) + `ON CONFLICT DO NOTHING`; los UPDATE de Booking filtran lo ya
    hecho y **no tocan `updatedAt`** (es el optimistic lock); `SET LOCAL row_security = off` para que un rol sin
    BYPASSRLS falle en vez de backfillear 0 filas; GUC `kinesoft.backfill_tenants` acota el alcance; sin `;`
    dentro de una sentencia (`tests/integration/agenda-backfill.test.ts` lee el bloque literal del archivo y lo
    parte por `;`). El paso 3b va **después** del 3 para no pisar PUBLIC. No editar el bloque sin re-correr ese
    test, y no cambiar los ids.
31. **Catálogo GLOBAL_READONLY.** Specialty, Practice, PracticeSpecialty, Payer y CatalogImportRun: ENABLE +
    FORCE + **solo** `FOR SELECT USING (true)`, ninguna policy de escritura (`scripts/guard-tenant-isolation.mjs`
    lo exige). PayerPlan: split (lectura global + propia, escritura propia). Escriben solo el import (conexión
    owner, verifica `rolbypassrls`) y Plataforma (`prismaService` detrás de `requirePlatformAdmin`, BO). Las actions del
    consultorio validan `payerId`/`practiceId`/`payerPlanId` (global o propio, no archivado, plan de esa
    prestadora): las FK saltean RLS. No agregar una policy de escritura "para simplificar".
32. **`curatedAt` protegido por el import.** `scripts/catalog-import.ts` / `lib/catalog/import-core.ts` nunca
    pisan una fila con `curatedAt` (solo le suman alias), no desarchivan, los `*.seed-*.csv` son create-only y
    la segunda corrida da 0 cambios. Toda edición de Plataforma marca `curatedAt`. El import no revalida el cache
    de Next: después va "Refrescar catálogo".
33. **Defaults sin fila PS/PP.** Servicio sin `PractitionerService` = habilitado y PUBLIC si
    `Service.practitionerId` es null o es ese profesional; deshabilitado si es de otro. Cobertura sin
    `PractitionerPayer` = aceptada. "Particular" siempre activa (no destildable). Las altas nuevas nacen con sus
    filas (`lib/agenda-defaults.ts`). Mismo criterio en loader, `listPractitionerServices`, turnero y
    `eligiblePractitioners`: no divergir.
34. **`NO_LOCATION_ID = ""`** (`lib/availability/types.ts:64`): id sintético de un tenant sin sede principal.
    Un TimeBlock de una sede concreta no le resta; uno global (`locationId` null) sí. Los write-paths lo
    traducen a `locationId` null. No reemplazarlo por null en el motor (las claves por sede lo necesitan).
35. **Capabilities fallan cerrado.** `capabilitiesFor` (`lib/capabilities.ts`) con rol desconocido o sin
    membresía devuelve el set vacío; la UI solo esconde y la barrera es `requireCapability` /
    `requireTenantAdmin` en cada action. ASSISTANT no tiene `clinical.read` (`listAgendaBookings` anula
    title/description/notes). No volver a chequear `role === "OWNER"` a mano. **Enmienda ES1 (E1):**
    `agenda.operateAll` (OWNER, ADMIN, ASSISTANT; positiva, sin chequeos negativos) habilita operar cualquier turno
    (crear, reprogramar, estado, cancelar) sin campos clínicos. Se consume **solo** por los predicados puros
    `canOperateBooking` = `full || agenda.operateAll` y `canWriteClinical` = `clinical.read && full`
    (`lib/capabilities.ts:182,192`), más `bookingFieldAccess` (un campo se escribe si y solo si se lee). Borrar turnos
    sigue pidiendo full. **Enmienda T3 (C-AS1/C-AS2):** los cobros **no** piden full: el copago con `billing.collect`
    (OWNER, ADMIN, ASSISTANT, BILLING; cualquier turno, invitado incluido) o `billing.collectOwn` (PRACTITIONER, solo sus
    turnos) por el predicado puro `canCollectCopago`, y la obra social con `billing.manage` (`canConfirmInsurer`);
    `toggleBilling` sin `hasFullAccess` (`lib/bookings.ts:1869`). Lo delicado de Configuración es `tenant.sensitive`
    (corte de staff: ASSISTANT y BILLING nunca, ni con `grantSettings`) y la edición de contacto y cobertura del perfil
    `admin` es `patients.editAdmin`. `plans.manage`/`plans.schedule`/`plans.authorize` están en la matriz y se usan desde
    ES2b (el "con full" va en la action, no en la matriz): `assertPlan*InTx` de `lib/plan-authz-internal.ts`, nunca un
    gate reimplementado.
36. **Keys de turno de plan `plan:<generationId>:<index>` (ES2b, PLANES C3).** Las escribe solo el motor
    (`commitPlanRowsInTx`), con `seriesId = generationId`. Nunca terminan en `:<ISO>:<patientId>`, así que
    `isPublicReservation(...) === false` (§5.18, con test en `plans-create.test.ts`). `createBooking` y el batch
    **rechazan** keys de cliente con `pub:` o `plan:`. Un CANCELLED conserva su key; regenerar usa otro
    `generationId`. Un reintento de alta sobre un turno adoptado devuelve éxito idempotente sin update. No reutilizar
    keys ni aceptar el prefijo desde el cliente.
37. **"Sin turno" es derivado, no una columna (ES2b, C4).** Sesión viva, no completada y sin turno con `sessionId` y
    `status ∉ {CANCELLED, NO_SHOW}`: un único predicado (`sessionWithoutActiveBookingWhere`, `lib/plan-predicates.ts`)
    que usan lecturas, Seguimiento, generar y la proyección. Cancelar o marcar Ausente un turno de plan **no toca** la
    sesión: queda "sin turno" con su cuota y su fecha. No agregar un flag ni duplicar el predicado.
38. **I8: el único escritor de `pricedByPlan = true` (y de `programId`/`sessionId`) es el motor** (ES2b, C4/C5).
    `createBooking`, el batch, el turnero y el webhook nunca escriben el vínculo (`buildBookingCreateData` no lo
    acepta). La sincronía del core solo propaga (I3, re-estampado al reactivar). `Session.priceCents` es la fuente y
    `Booking.copagoCents` su espejo; `lib/copago.ts` no cambia (§5.5). El verificador
    (`assertProgramInvariantsInTx`, I1-I8) corre al final de cada tx del motor: no sacarlo "por perf".
39. **Nada vinculado se borra (ES2b, ADR-001).** Plan y sesión se **archivan** (`archivedAt`) y se restauran;
    `deleteProgram` archiva y `deleteSession` rechaza; un turno de plan no se borra (*"cancelalo y la sesión queda sin
    turno"*); sacar del plan con cobro → rechazo. La red es la FK RESTRICT (P2003/23503) y las FKs compuestas: no
    cambiar a CASCADE ni mapear el P2003 a un borrado.
40. **Orden de locks de Planes (ES2b, ADR-004 = PLANES C2; enmienda de §5.28).** `lockPlanPatient` primero (solo
    operaciones de estructura del plan) → cupos `lockCapacityMany` (una sentencia, claves ordenadas; desde T3, C2 (1c),
    seguido de las horas `kinesoft:phour:` y las salas en esa misma sentencia cuando el write-path las toma:
    `lockAgendaKeysMany`; el motor de Planes no toma la de hora; desde CF, C2 (1d), también el **día del profesional**
    `kinesoft:pday:` entre cupo y hora, y Planes sí lo toma: `lockAgendaKeysMany(tx, { cap, pday:
    pdayKeysFromCapacityKeys(cap) })` en `lockPlanWindowsInTx` y en los superconjuntos de `plans-move-internal.ts:448,745`;
    ver §5.28) → sedes
    compartidas → `Booking` `FOR UPDATE` id asc → `Session` → `TreatmentProgram` (CAS al final). Seguimiento y
    `rescheduleSession` lockean el plan con `FOR NO KEY UPDATE`; el motor lockea las sesiones que escribe; un
    reintento de la tx ante P2034/40P01. No invertir Program/Session ni escribir `Session` después de un INSERT de
    `Booking` con FK al plan (era el deadlock H-a2).
41. **Forzar sala ≠ sobreturno (SR-D2).** El conflicto de sala se fuerza con su propio flag `allowRoomConflict`
    (`lib/booking-force-flags.ts:36`), que **no** toca `isOverbooked` ni escribe `[SOBRETURNO]`
    (`lib/bookings-core.ts:1395,1712`). Copy "Asignar igual" / "Agendar igual" / "Moverlo igual (sala ocupada)", nunca
    "sobreturno". No unificarlo con `allowOverbooking`: el sobreturno es del cupo del profesional; la sala, del lugar.
42. **Un bloqueo de sala nunca es "todos" (§17.5).** `TimeBlock.roomId` lleva `practitionerId` null por CHECK
    (`TimeBlock_room_scope_check`), y `practitionerId` null también significa "todo el equipo". Todo lector de
    `TimeBlock` excluye los de sala: `liveBlocksInTx` (`lib/bookings-core.ts:534-550`), el loader (`roomBlocks`
    aparte), `listTimeBlocks`, `removeDayLock` y el reuso del candado (`NOT_ROOM_BLOCK`,
    `lib/time-blocks-schemas.ts:201`). Un bloqueo de sala no cambia los slots de nadie: para la ocupación cuenta como
    sala llena. Un lector nuevo de `TimeBlock` suma el filtro (el gate de SR encontró uno que bloqueaba a todos).
43. **El mismo profesional no ocupa su sala dos veces (SR-D1).** `capacity` = profesionales a la vez; `roomOccupancyAt`
    (`lib/availability/rooms.ts:107-140`) cuenta profesionales **distintos** del que pide. Los pacientes simultáneos
    siguen en el cupo del servicio. No contar turnos: un kine con varios pacientes chocaría consigo mismo.
    **CF (ADR-032):** esto es la sala. La regla «no atiende servicios distintos a la vez» es aparte: compara turnos del
    mismo profesional de **otro servicio** (no del mismo, que sigue en su cupo) y no mira salas.
44. **Planes, serie y turnero no chequean sala (SR-D3).** El motor de Planes, "este y los siguientes"
    (`capLocksHeld`) y el turnero **estampan** la sala por defecto (`defaultRoomFor`; archivada → sin sala) sin contar
    ocupación ni tomar clave de sala. La barrera es la validación dura de Configuración (SR-D4). No sumarles el chequeo:
    toca C6/C7 y agrega riesgo de deadlock. `rescheduleSession` y las ediciones sueltas sí chequean.
45. **La app manda los mails; Supabase solo emite tokens (IAM, ADR-007).** Todo mail sale por `sendEmail`
    (`lib/email/index.ts`, nunca tira, deja `EmailLog`) y todo link de acceso por `issueAccessLink`
    (`admin.generateLink` → link propio a `/auth/confirm`). No volver a `inviteUserByEmail`, `auth.signUp`,
    `resetPasswordForEmail` ni a las plantillas de Supabase. `auth.admin.*` solo en `lib/identity/auth-admin.ts`.
46. **`/auth/confirm`: GET no consume, POST con origen (IAM-2c).** El GET valida y redirige a
    `/auth/confirm/continuar`; solo el POST (chequeo de origen, `isConfirmPostAllowed`) llama a `verifyOtp`. Outlook
    Safe Links abre los links antes que la persona: si el GET canjeara, el escáner gastaría el token. No «simplificar» a
    un GET que canjea.
47. **Reset por admin nunca expone el link (IAM-4c).** `sendMemberPasswordReset` devuelve solo el estado del envío; el
    link no va al resultado, al audit ni al log. No sumar «copiar link» acá (sí existe en la invitación, que todavía no
    tiene cuenta detrás).
48. **Match de email exacto (IAM-0a, C-IAM4).** Todo `where` por email usa `emailEqualsFilter` + post-filtro `sameEmail`
    (`lib/email-match.ts`). `mode: "insensitive"` pelado es `ILIKE` con comodines `_`/`%`. Guard en
    `tests/unit/email-match.test.ts`.
49. **`Actor.practitionerId` puede ser `null` (IAM-4a).** Nunca usarlo crudo en un `where`, en `===` contra otra cosa que
    `null` ni en SQL: `ownPatientsWhere`, `isActorPractitioner`, `requireActorPractitionerId`. Guard en
    `tests/unit/actor-practitioner-guard.test.ts`.
50. **Export completo del Titular que no atiende incluye la HC (PL-Z, a3#7) — excepción a §5.6.** El Titular es el
    responsable del consultorio frente a sus pacientes: `GET /api/consultorio/export` le da la base completa, HC
    incluida, aunque no atienda (portabilidad, Ley 25.326 art. 14/19: el consultorio se puede ir con sus datos). Es la
    **única** puerta a la HC para un no clínico; no se extiende a la UI ni a otros roles. Compensación: el export pide la
    2FA (con `twoFactor.state === "required"` responde 401, a2#2) y queda auditado. Si Martin la revierte, el export
    del Titular sin agenda sale sin HC.
    **EV2 (D22):** ahora incluye `clinicalNotes` y `clinicalNoteRevisions` (evoluciones, enmiendas, anuladas y versiones
    anteriores): es la misma portabilidad, no se recorta.
    **BC2 (C-HCR8, ampliado):** desde la HC por registro es la **única** vía a toda la HC también para el Titular que
    atiende. Suma `clinicalAccessGrants` (vivos y revocados), `patientClinicalSummaries`, `PatientFile.authorPractitionerId`,
    las 6 columnas `Session.clinical*`, `Patient.notes/diagnosis*` congeladas y `patientExerciseShares` **sin**
    `publicCode` (en `EXPORT_FORBIDDEN_FIELDS`); corta por inactividad como los otros exports (ZA-8).
    **CZ (15-nov, decisión 4):** pide 2FA prendida + código fresco de la sesión (`requireStepUp` en la ruta, antes de
    leer nada); sin eso, 403. Ver [Ronda CZ](#ronda-cz).
51. **La evolución de HC es inalterable en la base (M9, ADR-020).** `ClinicalNote` nunca se borra (DELETE y TRUNCATE
    rechazados por trigger **también para el owner BYPASSRLS**); la identidad (paciente, turno, autor, `createdAt`,
    `idempotencyKey`) es inmutable; anulada = congelada; el contenido se edita solo dentro de 24 h + 10 min (la regla
    fina de 24 h y «solo el autor» la aplica la app). Corregir después = **enmienda** (nota nueva enlazada a la raíz) o
    **anulación con motivo**. No agregar un «borrar evolución», ni un `ON DELETE CASCADE` hacia `ClinicalNote`, ni bajar
    los triggers para «arreglar» datos: el backup es la única red.
52. **La revisión la escribe el trigger (M9).** `clinical_note_guard()` copia la versión anterior en
    `ClinicalNoteRevision` (solo inserción, `kinesoft_append_only()`) y pone `revision = OLD.revision + 1`. **La app
    nunca escribe `revision`** (ni en el `data` de un update ni en un INSERT a `ClinicalNoteRevision`): el CAS va en el
    `where` (`revision: expectedRevision`). Guard estático en `tests/unit/clinical-notes-guard.test.ts`.
53. **Una evolución viva por turno (EV2-D2).** Índice único **parcial** `ClinicalNote_bookingId_live_key` (raíz, no
    anulada). No se expresa en Prisma: si `migrate dev`/`diff` propone borrarlo, no se borra. Una anulada libera el
    turno; las enmiendas no cuentan. La app da el copy antes (`bookingTaken`) y traduce el 23505 (replay o rechazo).
54. **Un solo gate de HC (C-EV2-3).** Toda superficie que lee o escribe evoluciones pasa por `clinicalNoteGateInTx`
    (`lib/clinical-notes-internal.ts`): módulo `evoluciones` + `clinical.read` + acceso `full` al paciente (+ ser
    profesional para escribir). Ninguna superficie decide por su cuenta (la Secretaria tiene acceso `admin` a todos
    los pacientes: el error clásico). Nunca en el portal, ⌘K, la sala, realtime, mails ni CSV (guard de superficies).
    **T4:** el portal ve solo lo **compartido** (`PatientDocument`, §5.59), nunca la ficha.
    **Enmienda BC2 (ADR-046):** el gate devuelve además el `scope` del resolver (`loadClinicalScope`, solo con `canRead`) y
    los custodios; `full` es acceso a datos y cada lectura filtra por registro con `gate.scope`. `isClinicalOwner` ya no
    decide nada.
55. **Un turno con evolución no se borra ni cambia de paciente (EV2-D21/D23).** FKs compuestas RESTRICT
    (`(bookingId, tenantId, patientId)`); la app rechaza antes con «cancelalo» / «no se puede cambiar el paciente» y
    traduce el P2003/23503 de la carrera. Aun anulada, bloquea. No mapear ese P2003 a un borrado ni pasar la FK a CASCADE.
56. **El `body` de la ficha es derivado (M14, ADR-025).** Con formato, el server guarda `bodyDoc` re-armado por
    `validateHcDoc` (`lib/hc-doc.ts:256`: allow-list, topes, idempotente) y deriva `body = hcDocToPlainText(bodyDoc)`
    (`lib/clinical-notes-write-internal.ts:31-35`). Tope de 20.000, CHECK, búsqueda, impresión, export y guards siguen
    sobre `body`. Exactamente uno de `body | bodyDoc` por escritura. Nunca se guarda HTML ni se confía en el `body` que
    manda el cliente junto a un doc. No agregar marcas, links, imágenes ni tablas sin pasar por la allow-list.
57. **Diagnósticos congelados con la licencia de la OMS (M14, FC-D17/D25/D27).** La ficha guarda un snapshot
    `{v, source, refId, code, title, uri, release}` que el server re-lee (`resolveDiagnosesInTx`,
    `lib/diagnoses-internal.ts:55`). El título del cliente se ignora y nunca se acorta un título CIE-11 en la ficha
    (`diagnosisTitle` del paciente sí, a 80 con «…», FC-D32). CC BY-ND 3.0 IGO: código + título oficial + URI (CHECK en
    `DiagnosisCode` y en `ClinicalNote_diagnoses_check`), sin traducciones propias, `searchText` marcado como nuestro y la
    atribución (`ICD11_ATTRIBUTION`, `lib/diagnoses-types.ts:16-17`) en el selector, el PDF, el Word y el portal.
    `DiagnosisCode` es GLOBAL_READONLY: lo escribe solo `scripts/diagnosis-import.ts`, que nunca borra (retira y
    reactiva) y frena el retiro masivo. Kine va sin `cie10`. No editar títulos ni «limpiar» códigos retirados de
    fichas viejas.
58. **`PatientDocument` es inalterable y lo revoca la base (M14).** `patient_document_guard()` rechaza DELETE y TRUNCATE
    (también al owner BYPASSRLS), solo deja nacer documentos vigentes de una raíz viva (`FOR SHARE`) y solo permite
    revocar una vez (`REPLACED | NOTE_VOIDED | MANUAL`). Un único vivo por ficha (parcial `PatientDocument_noteId_live_key`,
    no se borra si `migrate dev` lo propone). Anular una raíz revoca en la misma sentencia (trigger) y anular una enmienda
    revoca el de su raíz desde la action con `FOR NO KEY UPDATE` sobre la raíz (`lib/clinical-notes.ts:465-496`, ADR-020
    enmienda T4). **Orden de locks nota → documentos** en compartir (`FOR SHARE` primero,
    `lib/patient-documents-internal.ts:151-159`) y en anular. No invertirlo ni revocar fuera de esa tx.
59. **El portal lee solo `PatientDocument` (C-FC8; enmienda acotada de EV2-D5 y de §5.54).** `lib/portal-documents-internal.ts`
    filtra por `tenantId` + `patientId` del ref, con `select` explícito sin `noteId`, `sourceDigest`, `pdfStorageKey`,
    `idempotencyKey` ni `sharedBy*`, y **deriva** la clave del PDF (`{tenantId}/{patientId}/{documentId}.pdf`,
    `:15-16,163`) verificando el sha256. La foto lleva `label` (texto), nunca el enum. Ningún archivo del portal nombra
    el modelo de notas (guard literal, comentarios incluidos) ni importa fuera de la allow-list `lib/hc-*`/`components/hc/*`
    (grafo de imports). Solo lo compartido y vivo: otro paciente o un documento revocado dan 404.
60. **Las descargas se auditan antes del primer byte (C-FC7, FC-D28).** Rutas del equipo y del portal:
    `auditSecurityEvent` (`clinicalNote.download` / `clinicalRecord.download` / `patientDocument.download`, con
    `entity: "Patient"` para que se vea en Actividad) **después del render y antes de devolver bytes**. Si el audit
    falla → 503 sin cuerpo (`lib/hc-export-internal.ts:16-18,199`). Headers `no-store`, `nosniff` y `attachment` con
    `filename*`. No streamear antes del audit ni «auditar después si salió bien». La vista en pantalla del portal no se
    audita (decisión).
61. **Subida firmada y assets (C-FC10, FC-D29).** Ningún archivo del paciente entra a su clave final sin pasar por
    `confirmPatientFileUpload` (`lib/files.ts:439`): token HMAC de 15 min → re-gate → replay → `info()` con el tamaño →
    64 bytes por `Range` → magic bytes contra la allow-list → `move`. Si algo falla, se borra el objeto y no se crea la
    fila. Lo que no se confirma queda en `pending/` y lo barre el cron (> 24 h). Logo y firma (`lib/practice-assets.ts`):
    PNG/JPEG con magic bytes y tope de dimensiones; logo con `tenant.sensitive`, firma solo la propia. El PDF lleva la
    firma del **autor** de la ficha. Los buckets `patient-documents`, `practice-assets` y `patient-files` son privados y
    sin policies: todo pasa por la service role del server.
62. **`OnlineCharge` nunca se borra y sus reglas viven en la base (M18, ADR-026).** `online_charge_guard()` rechaza
    DELETE y TRUNCATE (también al owner), solo deja nacer cobros ACTIVE sobre una cuenta ACTIVE del profesional imputado
    o del consultorio y con turno de ese profesional, congela identidad y monto, fija las transiciones y deja escribir
    comprobante y anulación una sola vez. Un pago aprobado **siempre** se registra (un link anulado o vencido puede pasar
    a PAID: la app avisa). Los parciales `OnlineCharge_bookingId_turnero_key`, `OnlineCharge_bookingId_live_link_key`,
    `OnlineCharge_tenantId_approvedAt_paid_idx`, `MpAccount_tenant_practitioner_live_key`, `MpAccount_tenant_clinic_live_key`
    y `MpCredential_purgeAfter_idx` no están en Prisma: no se borran si `migrate dev` lo propone. No mover estas reglas a
    la app ni «limpiar» cobros con DELETE.
    **Enmienda CF5a (M26):** el guard suma un bloque de imputación (las 4 columnas `imputed*` nacen NULL, se escriben
    **una vez**, solo sobre PAID con destino vivo del mismo paciente y profesional) y `slot_blocked` en el CHECK de
    anulación; `OnlineCharge_imputedBookingId_idx` (parcial), `OnlineCharge_imputation_check` y la FK compuesta
    `OnlineCharge_imputed_booking_tenant_patient_fkey` tampoco están en Prisma. Cambiar el guard = migración nueva
    (`CREATE OR REPLACE`), nunca editar M26 (fila 37 de CF5).
63. **La rama connect siempre vuelve a pedir el pago (C-TP6/C-TP7).** `consumeConnectWebhook`
    (`lib/mp-connect/consume.ts:157`) nunca confía en el cuerpo del aviso ni solo en la firma: busca la cuenta por
    `webhookRef`, hace GET del pago con **el token del vendedor** y exige `collector_id` de esa cuenta, `live_mode` según el
    modo, ARS, `external_reference` `oc:<id>` de un cobro de esa cuenta y ese consultorio, y monto ±5 centavos. Nunca
    escribe `Payment`. No agregar atajos («si viene firmado, aplicar»), no resolver el cobro por `metadata` y no relajar
    `MP_CONNECT_WEBHOOK_SIGNATURE=required` sin el resultado de S3.
64. **Tokens de Mercado Pago solo sellados (C-TP1).** Access y refresh van en `MpCredential` (SERVICE_ONLY, sin policy)
    sellados con `lib/secret-box.ts` y AAD por cuenta y campo (`mpCredentialAad`); el refresh es CAS sobre `version`; al
    desconectar se purgan a los 7 días. Nunca en logs, audit, respuestas, DTOs, redirects, export ni Sistema (que muestra
    kids y huellas). No guardar un token en claro «para debug» ni derivar la clave de otra cosa que `SECRET_BOX_KEYS`.
65. **La plata online no se pisa a mano y la seña la escribe solo la base (C-TP10).** Un copago pagado por Mercado Pago
    (método MP sin quién cobró) no se marca, desmarca ni cambia de medio a mano; un AUTHORIZED bloquea («en proceso»). La
    seña **no** marca el copago (TP-D7): «Pagado» cobra lo que falta. `Booking.onlineDepositCents` lo escribe **solo** el
    trigger `online_charge_sync_booking()` (que además mueve `updatedAt`). Orden de locks **Booking → OnlineCharge** en el
    webhook (`consume.ts:211-213`) y en el cobro a mano (`lib/bookings.ts:2012-2033`, una sola sentencia que también
    trae los cobros vivos a anular). No escribir la columna desde la app ni invertir el orden.
    **Enmienda CF5a (M26):** el trigger suma la seña al turno **efectivo** con el efecto **efectivo** y dispara también con
    `UPDATE OF "imputedBookingId"` (al imputar recalcula origen y destino). Imputar: Booking origen/destino (id asc) →
    OnlineCharge; registrar un reintegro: solo OnlineCharge (nunca Booking después). ARCHITECTURE C2 (1e).
66. **Ingresos netos de señas, lo online por `approvedAt` (C-TP11).** `lib/dashboard.ts` suma en **una** sentencia el
    legado (`Payment.createdAt`), lo online (`OnlineCharge` PAID por `approvedAt`) y lo manual neto
    (Σ max(0, copago − señas que la recepción vio al cobrar), `:803`), excluyendo lo pagado por MP con `COALESCE` para
    medios previos a M12. Una seña reintegrada **después** del cobro a mano se sigue restando (la recepción cobró solo el
    resto). No volver a dos sentencias ni sacar el filtro del manual (duplica).
67. **State OAuth ligado y cuenta del consultorio con 2FA (C-TP4).** La cookie `kine_mp_oauth` (HMAC
    `kinesoft:mp-oauth-state:v1`, 10 min, `SameSite=Lax`, path `/api/mp/oauth`) ata usuario, sesión, consultorio, target y
    nonce; el callback re-chequea al actor y canjea con PKCE S256. Sin `session_id` conectar falla cerrado. La cuenta del
    consultorio la conecta y desconecta **solo el Titular con step-up**; soporte nunca; la plataforma nunca cobra con su
    cuenta. No aflojar la ligadura ni ofrecer «conectar» desde un form POST (la CSP no cubre `.com.ar`).
68. **La realidad de Mercado Pago nunca rompe una constraint.** Sin único sobre PAID, sin tope superior en
    `onlineDepositCents`, sin CHECK que un pago real (duplicado, monto distinto, tardío, sobre un turno cancelado) pueda
    violar: un CHECK violado sería un webhook en 500 reintentado durante días. Lo anómalo se registra y se avisa
    («Pago duplicado», «Pago con monto distinto», «si corresponde, reintegralo desde Mercado Pago»).
69. **El dispositivo de TV no tiene Actor (M17, ADR-028).** Vínculo, feed y latido van por `prismaService` con `id` +
    `tenantId` a mano (`lib/display-device-internal.ts:26`), después de validar cookie → hash → no revocada → acceso
    abierto → módulo `salaEspera` (`:88-133`). Las escrituras del dispositivo (vínculo, `lastSeenAt`) son SQL crudo y
    **no mueven `updatedAt`**: es el CAS del drawer del staff (`lib/display-device.ts:20-21`). No pasar a `updateMany`.
70. **Código de vínculo de un uso y cookie de dispositivo.** Código Crockford de 8 guardado como HMAC con clave derivada
    (`kinesoft:tv-pair:v1`; un sha256 pelado de 40 bits se revierte offline); el CAS exige `count === 1`; cualquier fallo
    da el mismo mensaje. Cookie `kine_tv` `path=/tv`, Strict, httpOnly, secreto guardado como sha256 y comparado con
    `timingSafeEqual`. No loguear ni auditar el código.
71. **El feed de la TV nunca lleva PHI.** Solo nombre corto u hora del turno, sala, profesional y una `key` hasheada; sin
    apellido, DNI, teléfono, servicio, notas ni ids. `DisplayFeedSchema` strict tira antes que dejar pasar una clave de más
    (`lib/display-feed-state.ts:130-133`). No «enriquecer» el feed.
72. **La TV usa el mismo token y el mismo topic de realtime (TV-D12).** `mintDisplayRealtimeToken` firma con
    `signRealtimeToken({tenantId})` (`lib/realtime-display-token.ts:67`): M5 no cambia. No crear un topic ni claims
    propios sin tocar el SQL de M5 y el guard-realtime.
73. **CSP enforced en `/tv` sin pisar el Referrer.** `frame-src` solo `https://www.youtube-nocookie.com`, `connect-src`
    same-origin + Supabase (`next.config.mjs:182-216`). No poner `referrer: same-origin` (YouTube da error 153) y la
    `Permissions-Policy` de `/tv` repite las globales (en Next la última entrada pisa). El reproductor acepta mensajes
    solo del origen exacto (`lib/youtube-player-protocol.ts:14`).
74. **WhatsApp en `off` cuesta cero (C-WA8).** El paso 3 de `afterBookingsCommitted` corta con `whatsappMode() === "off"`
    **antes** del `import()` (`lib/booking-events-internal.ts:103-107`): 0 sentencias y el módulo ni se carga
    (`tests/integration/wa-s2-hook.test.ts:145`). La regla «activo» también corta con `off` antes de leer
    (`lib/whatsapp/active-internal.ts:40-41`). No mover lecturas de la cuenta antes del corte.
75. **La cola es el único escritor de `WhatsAppMessage` (WA-D24).** Todo pasa por `lib/whatsapp/outbox-internal.ts`:
    encolar idempotente, CAS QUEUED → SENDING con lock, re-chequeo completo antes de enviar, Graph **fuera de tx** y
    `biz_opaque_callback_data` = nuestro id. Desconectar, PARTNER_REMOVED y la BAJA cancelan por `cancelQueuedInTx`
    (`:636`), no con un UPDATE a mano. La cola no guarda cuerpo y el teléfono va como HMAC + máscara.
76. **El webhook de WhatsApp firma sobre los bytes crudos.** Tope de 1 MB, `X-Hub-Signature-256` con el **App Secret**
    sobre el cuerpo tal cual llegó (`app/api/webhooks/whatsapp/route.ts:58-68`), comparación en tiempo constante; un
    secreto vacío no valida nada. Error interno con `messages` → 500 (Meta reintenta: el claim del `wamid` va en la
    misma tx que el efecto). No parsear antes de firmar.
77. **La respuesta del paciente no mueve `updatedAt` ni cancela (WA-D22, WA-D7).** «Confirmo» / «No puedo ir» son un
    UPDATE SQL de las columnas de M15 con `patientReplyFor` = el horario vigente y el WHERE que lo vuelve a exigir
    (`lib/whatsapp/reply-internal.ts:361-368`); si el turno se movió, `stale`. «No puedo ir» avisa, nunca cancela.
78. **Consentimiento anclado al número (WA-D17).** GRANTED exige el celular actual y ancla `waPhoneE164`; si cambia el
    teléfono, no se manda más; REVOKED conserva el número (`lib/whatsapp/consent-internal.ts:16-18`). El turnero anónimo
    no pisa una ficha existente con otro número ni revierte una BAJA (`lib/public-booking-wa-consent.ts:39`); una BAJA
    se revierte solo por ALTA, el portal o la Secretaría.
79. **La rama SaaS del webhook de MP firma siempre y re-pide (C-MPS6/C-MPS7).** `handleSaasWebhook`
    (`lib/saas-mp-webhook-route.ts:89-103`): `MP_WEBHOOK_SECRET` leído en vivo (sin secreto → 503, inválida → 401 sin
    llamar a MP), `data.id` con la regex del topic y re-fetch con el token de la plataforma; el consumidor exige collector
    = la plataforma, ARS y tenant existente. El legado de §5.4 sigue intacto.
80. **Ajustes solo-inserción y MP nunca dentro de una tx (M16, ADR-027).** `saas_adjustment_guard()` solo deja la
    imputación `appliedChargeId` NULL → valor; VOID/WAIVE re-penden con **copias** que conservan `splitFromId`
    (`lib/saas-billing-internal.ts:880`). El hermano de un sobrepago apunta a la raíz y el reintegro va por el árbol. El
    puerto (`lib/mercadopago-saas.ts:16-18`) y la sync (`lib/saas-mp-sync-internal.ts:14`) nunca llaman a MP con una tx
    abierta; la subida con proporcional va en una tx del canal service. El re-anclaje no toca `autoDebitAllowed`.
81. **Los simuladores nunca corren en Vercel.** `fakeGraphAllowed()` y `fakeMpAllowed()` miran `VERCEL_ENV` **o**
    `VERCEL` (no `NODE_ENV`: el E2E corre `next start`; `lib/env.ts:742,785`); `fake` en Vercel frena el boot y las rutas
    `/api/whatsapp/fake/*` y `/api/mp/fake/*` dan 404. `npm run dev` se niega a arrancar contra un Supabase o una base
    remotos (`scripts/dev-safe.mjs`). No relajar a `NODE_ENV`.
82. **El precio oculto no viaja (CF3, D-CF3-3/5).** `buildPublicPricing` (puro, `cf3-public-pricing.test.ts`) decide qué
    números de plata salen de `getPublicClinic`: cotización por profesional solo de quien muestra su precio, y
    `services[].priceCents` / `particularCopagoCents` en 0 / null cuando podrían ser el precio de un oculto; el status
    sin cobro pone 0. El WhatsApp para pacientes con OS llega **solo** por `getInsuredContact` (rate limit, opt-in +
    consentimiento v2 + CHECK de M22); en el HTML va un booleano. No mandar el número ni el precio «para que el cliente
    decida». Límite aceptado: si oculto y visible heredan el mismo fallback, la cotización del visible es ese número
    (ADR-035, ZA B1).
83. **«Lo propio» sale del Actor, nunca del input (CF3, D-CF3-7).** `lib/practitioner-self-scope.ts`: el permiso
    `schedule.configure` se mira primero; si no, el `practitionerId` del Actor tiene que coincidir, y dentro de la tx
    `writablePractitionerWhere` exige que el profesional sea del usuario, del tenant y reservable. La capacidad, la
    anticipación y el horizonte del servicio, el tope por intervalo y los pasos **siguen del consultorio**
    (`[CF3-ZF1-3]`). Un servicio propio no se habilita solo a otros.
84. **Slugs reservados = árbol de `app/` (CF3, SD-R).** `tests/unit/cf3-reserved-slugs.test.ts` deriva los segmentos de
    primer nivel (route groups, metadata, `public/`) y exige que ninguno sea un slug válido. Toda carpeta nueva de primer
    nivel entra a `RESERVED_SLUGS` (`lib/onboarding-logic.ts`); no se saltea el test.
85. **La sede es ISR estática con DTO cerrado (CF3, ADR-036).** `app/(sede)/[slug]`: `force-static`, `revalidate 600`,
    404 estático propio y **sin** `dynamicParams = false`; el snapshot `clinic-site:snapshot:v2` no lee cookies ni
    headers. `ClinicSite` (`clinicSiteSchema`) no tiene emails ni el WhatsApp de ningún profesional. Robots exactos
    (`/<seg>$`, `/<seg>/`, `/<seg>?`), nunca por prefijo.
86. **El logo público baja bytes solo con el `?v` vigente (CF3 ZF2).** Cualquier otro `?v` → 308 sin tocar Storage
    (`app/(sede)/[slug]/logo/route.ts`). El subdominio solo matchea `<slug>.<SITE_ROOT_DOMAIN>` exacto y nunca
    `*.vercel.app` (`lib/site-host.ts`). **Enmienda CF3b (ZF5):** también con el turnero abierto (no solo con la sede),
    las respuestas públicas llevan `s-maxage` (sin él el CDN no guarda la respuesta de una función) y el camino que baja
    bytes tiene rate limit por IP. Lo mismo vale para `/api/public/pro-photo` y, con cache privada, para
    `/api/consultorio/logo` (query no canónica → 308). No sacar el `s-maxage` ni el 308.
87. **Los unit no ven una base real (CF3).** `vitest.config.ts` fija `DATABASE_URL`, `DIRECT_URL` y
    `DATABASE_URL_SERVICE` a un puerto muerto local: sin eso Prisma Client cargaba `.env` (que puede ser prod) cuando un
    unit llegaba a una query. No sacarlo.
88. **El co-titular nunca toca la suscripción ni al principal (CF3b, ADR-037).** `capabilitiesForMember` le corta
    `account.billing` y `account.owner` aunque la fila tenga `grantBilling`; `actsAsOwner` sale del **rol** OWNER, nunca
    de capacidades, y `teamStandingInTx` relee en la tx. Toda escritura que cambie `Membership.role` (cambio de rol,
    transferencia, invitación aceptada) escribe `grantCoOwner: false` en la misma sentencia (CHECK de M23). Un «solo el
    Titular» nuevo elige `account.owner` o `account.manage`; nunca `role === "OWNER"` a mano.
89. **La foto pública es opt-in, limpia y de un día (CF3b, ADR-038).** Sale en turnero y sede solo con
    `Practitioner.showPhotoPublic` de ese consultorio y una foto subida; nunca `avatarUrl`. El server limpia metadatos
    (`stripImageMetadata`) aunque el cliente ya los saque, y el 200 público es `max-age=86400` sin `immutable` (retirar
    el consentimiento tiene que surtir efecto). La clave vive bajo `users/<id de la fila>/` (CHECK de M24): no aflojarlo.
90. **La paleta de marca la asigna Plataforma (CF3b, BR-P).** `Tenant.palette = "tmp"` solo desde
    `setPlatformTenantSite`; «Sitio web» ofrece las generales + la asignada y nunca otra de marca; un usuario con la de
    otro consultorio guardada ve la de siempre (`effectivePalette`). Los colores de marca van como `--sky-*` del bloque
    `[data-palette]`, nunca como hex en un componente.
91. **Turno y efecto efectivos de un cobro, por un solo helper (CF5a, ADR-040).** Toda lectura de plata por turno (Caja,
    Ingresos, Facturación, `toggleBilling`, links, export, P7, Cobros) usa `lib/online-charge-effective-sql.ts` /
    `effectiveChargeTarget` (`COALESCE(imputedBookingId, bookingId)`, `COALESCE(imputedKind, kind)`). Un `"bookingId" =`
    crudo nuevo cuenta mal lo imputado; los que quedan miran solo ACTIVE, AUTHORIZED o CANCELLED (nunca imputados) y los
    EXISTS «¿tiene cobro?» miran las **dos** columnas (FK RESTRICT). Ratchet en `tests/unit/cf5-eff-sql.test.ts`.
92. **Mercado Pago nunca dentro de la tx de plata (CF5a).** Imputar, reintegrar, bloquear y `/pagar` deciden y escriben
    bajo lock, commitean y **después** llaman a MP (reintegro, vencer preferencias) con clave de idempotencia fija
    (`kinesoft-refund-<id>`, `kinesoft-dup-<cobro>-<pago>`); el estado final lo escribe el consumidor del webhook. Todo
    `blocked` vuelve antes de la primera escritura. `/pagar` busca el pago antes de reabrir y falla cerrado; después de
    reabrir relee y, si ya está pagado, vuelve a vencer (H-RACE-1). No reabrir sin buscar ni «optimizar» la relectura.
93. **El profesional de un turno existente no cambia (CF5a, `[CF5-ZA4]`).** `BookingUpdate` no acepta `practitionerId` y
    ningún UPDATE de `Booking` lo escribe; por eso un cobro imputado nunca queda apuntando a otro profesional (riesgo 9).
    Si algún día existe «reasignar turno», ese action rechaza el cambio con cobros efectivos en la misma sentencia que lee
    el turno, y el ratchet se actualiza a conciencia.
94. **Un paciente por DNI normalizado (BC1, M30, ADR-047).** Toda búsqueda o choque por DNI pasa por
    `patient_dni_norm()` (sin `SET`, para que el índice de expresión parcial `Patient_tenantId_documentIdNorm_key` la
    use); el alta, la edición, el turnero y el import guardan el DNI normalizado, y editar con el mismo DNI en otro formato
    no lo reescribe. El único crudo queda hasta BC4. Email y teléfono **no** son únicos (decisión 3): no volver a
    deduplicar por contacto ni sumar `otherEmails` a un match de identidad; el auto-vínculo del portal sigue pidiendo
    exactamente una ficha.
95. **El import nunca pisa ni borra (BC1, C-IMP5/C-IMP6).** Confirmar solo crea, completa vacíos (`WHERE campo IS
    NULL`; la «Particular» solo si está vacía) o reactiva; nunca escribe HC, notas, diagnóstico ni la asignación de un
    existente. Deshacer solo **archiva** (`archivedReason='import_undo'`) a los creados que nadie tocó; la lista de
    «tocado» (`UNDO_RELATIONS`) solo crece y sus EXISTS filtran por `tenantId`. Orden de locks: advisory `pimport:` →
    lote → fichas por id, sin locks de agenda.
96. **La auto-asignación del importado es de la base (BC1, C-IMP7).** `Booking_import_autoassign` y
    `Patient_import_guard` cubren todo camino de alta y de reasignación sin tocar `lib/bookings.ts`; INVOKER con
    `search_path` fijo. Cualquier reasignación apaga la marca (también a «Consultorio común»). Un turno sobre un
    «Import deshecho» se rechaza releyendo `archivedReason` `FOR KEY SHARE` en la misma sentencia de las claves de agenda
    (nunca un `SELECT … FOR` en una tx de solo lectura: 25006).
97. **Reportes: alcance propio, plata de Caja y sin HC (BC1, ADR-049).** `reportScopeFor`, nunca `dashboardScopeToken`;
    el bloque de plata reusa las funciones de `/caja` tal cual (paridad C-REP2); `lib/reports/**` no lee campos clínicos
    (`[REP-C1]`); los turnos pasan por `reportBookingBaseSql`; una tx por bloque con `statement_timeout`; sin
    `unstable_cache`. ExcelJS solo en el server (`[REP-X-G]`) y los exports se auditan con `auditSecurityEvent`.
98. **Fotos de ejercicios propios solo en `ExerciseImage` (F1, M31, ADR-051).** Nunca reusar `ExerciseMedia` (su SELECT
    `USING (true)` es del catálogo global). La FK compuesta `(exerciseId, tenantId)`, el CHECK del prefijo de la clave y
    el único **DIFERIBLE** de posición son a propósito (si `migrate dev`/`diff` proponen borrarlo, no). La clave la arma
    el server; se firma por id con `tenantId` a mano; el server acepta solo JPEG; las fotos no mueven
    `Exercise.updatedAt`.
99. **`/e/<code>` sin oráculo y sin PHI (F1, C-EJ6/C-EJ7).** Todo negativo (desconocido, mal formado, revocado, ficha o
    ejercicio archivados, consultorio cortado, rate limit) da la misma página 404; el GET no escribe; el DTO es una
    allow-list sin paciente, profesional, ids ni claves (la paleta sí, desde DEC, validada contra la allow-list de paletas);
    el código nunca se loguea (`scrubTokenPaths`, `redact()`); el
    `og:description` no lleva texto libre. Revocar el compartido limpia `publicCode` **en el mismo UPDATE** (el guard de
    M27 congela la fila revocada).
100. **La galería pública es solo CSS (F1, C-EJ10/C-EJ11).** `/e/` sin framer, `lib/motion*`, Drawer, Modal ni Toast
    (`public-surface-imports`); la isla de la galería ≤ 2.112 B gz (`[EJ-GAL4]`, subido de 2.048 en DEC); con reduced motion, sin transform ni
    smooth y el estado final completo.
101. **Toda lectura clínica pasa por el resolver (BC2, C-HCR3, ADR-046).** `lib/clinical-visibility-{logic,internal}.ts`:
    `loadClinicalScope` una vez por request (1 sentencia, nunca por fila), fragmentos Prisma/SQL con paridad `[HCR-P1]`,
    PHI nulificado en el server. El ratchet `hcr-clinical-read-ratchet` está en **0**: un archivo nuevo que lee HC sin el
    resolver es un error (o va al allowlist con motivo: portal, export completo, integridad). Ni el rol ni
    `sharedPatientView` abren HC ajena. Los chequeos de integridad cuentan todo con copy genérica (C-HCR4).
102. **`ClinicalAccessGrant` nunca se borra (M32, C-HCR5).** El trigger rechaza DELETE y TRUNCATE también al owner;
    revocar es un UPDATE único (`revokedAt` + quién + motivo); la identidad es inmutable. No bajar el trigger para
    «limpiar», no agregar `ON DELETE CASCADE` hacia el grant ni un REVOKE DELETE al rol de la app (PA-12). Guard
    `hcr-no-grant-delete`; audit `hc.grant`/`hc.revoke`/`hc.confirm` solo con ids.
103. **El autor de un registro no se reescribe (M32, W0-REV-1).** `PatientFile.authorPractitionerId` y
    `PatientClinicalSummary.authorPractitionerId` se fijan al crear; `[HCR-AUT2]` lo prohíbe en `lib/`, `app/` y
    `scripts/`; el resolver resuelve NOTE/FILE por el autor actual. La custodia se da con un grant, nunca reasignando.
104. **`Patient.notes/diagnosis*` y `PatientShare` congeladas (M32).** Las lee solo el export completo; nadie las
    escribe (`[HCR-NODEL5]` para `PatientShare`). Se borran en una tanda *contract*, no antes.
105. **El rastro de cierre lo pone la base (BC3, M33, ADR-048).**
    - Nadie escribe `cancelledAt` ni `noShowAt`: los estampa `Booking_close_stamp`. Tampoco en un alta (W0-REV-3).
    - Cada camino pone `cancelSource` y `cancelledByUserId` / `noShowByUserId` **solo** en la transición y en el MISMO
      UPDATE (`closeTrailPatch` / `closeSourceFor`).
    - `cancelBookingsInTx` exige una fuente del sistema.
    - Un camino de cierre nuevo sin fuente queda `UNKNOWN`: es un bug.
    - `Booking` tiene exactamente 2 triggers y el precheck lo exige.
106. **Ni `BookingFee` ni `AbsenceFeeRule` se borran (M33).**
    - Los guards rechazan DELETE y TRUNCATE, también al owner.
    - La multa solo se cierra.
    - Monto, regla y seña aplicada del cargo son inmutables, y las transiciones las valida la base.
    - No bajar los triggers para «limpiar», no agregar `ON DELETE CASCADE` hacia el turno y no escribir «perdonar» con
      datos de un cobro.
    - Audits `booking_fee.*` solo con ids y centavos.
107. **La plata del cargo entra una vez y por un fragmento (BC3, C-AUS5).**
    - Caja, Ingresos y la copia de Reportes interpolan el mismo `manualFeeCollectedItemsSql` e `insurerCollectedCentsSql`.
    - `"BookingFee"` aparece solo en `lib/caja-collected-sql.ts` (`[AUS-$7]`).
    - Por MP, solo por la rama online; cubierto por la seña, 0.
    - Un cargo **nunca** toca `copagoCents`, `paymentStatus`, `copagoPaidAt` ni el saldo del plan, y `toggleBilling` no
      deja marcar el copago con un cargo vivo.
    - Mientras haya un cargo vivo con `depositAppliedCents > 0`, lo pagado del turno no se imputa ni se reintegra
      (`fee-applied`, app + guard de M33).
108. **Orden de locks del cargo y nada de HTTP con el turno tomado (C-AUS6).**
    - El orden es `Booking FOR UPDATE` → `BookingFee FOR UPDATE` → `OnlineCharge`, en el staff, las acciones, el webhook,
      reactivar y el portal.
    - La preferencia de MP y el mail del cargo van después del commit.
    - El diálogo del cargo se abre **después** de que vuelve `run`, nunca con `useConfirm` dentro de la transition.
    - Sin decisión, el server responde `feePrompt` sin escribir nada.
109. **En la app nada se borra en duro (BC4, C-ARC6).**
    - Los modelos archivables se archivan con `archiveStamp` / `restoreStamp`, CAS y `auditArchiveInTx` en la misma tx; un
      CAS con 0 filas es «no encontrado».
    - `tests/unit/arc-no-hard-delete.test.ts` custodia la regla: allowlist exacta `(archivo, modelo, motivo, n)` con
      ratchet. Agregar un borrado = cambiar el test con su motivo; no se «arregla» la allowlist para pasar el gate.
    - Archivar nunca llama a `storageRemove`; lo archivado no se purga (D-ARC-13).
    - Única excepción, desde CF6c: la supresión a pedido del titular, en su propio bloque del guard (§5.123).
110. **Archivado = apagado, en la base y en los lectores (C-ARC4).**
    - Las 7 CHECK de M34 (turno ⇒ CANCELLED, OS ⇒ inactiva, miembro y cuenta ⇒ deshabilitados) no se relajan.
    - Los lectores de turnos excluyen archivados **solo** por `lib/booking-visibility.ts`, siempre en un `AND` (nunca dentro
      de un `OR` / `NOT`). Servicios, condiciones, excepciones y archivos filtran `archivedAt: null` en cada lector, salvo
      `agenda-page-loader`, que carga todos y marca `archived`.
    - Los 4 únicos parciales `_live_key` de M35 son drift aceptado: no se recrean totales ni se aceptan si `migrate dev`
      los propone.
111. **Restaurar con choques da copy y re-chequea el gate en la tx (C-ARC2, C-ARC5).**
    - `restoreArchived` pasa por `writableError` → gate del tipo → área; un 23505/23514 sale como copy, nunca 500, y un
      único ajeno a C-ARC5 se re-tira.
    - Las áreas se cargan con `import()` en `archiveAreaFor`: el núcleo no importa estático a sus áreas (el ciclo colgaba
      la suite y dejaba áreas en `undefined`).
112. **La visibilidad de los ejercicios propios vive en un punto y cierra por default (CF6a, C-EJP1/C-EJP2, ADR-053).**
    - Toda lectura de `Exercise` en `lib/` y `app/` pasa por `gate.visibility` / `assignableExerciseWhere(` o está en la
      allowlist exacta de `tests/unit/cf6-exercise-read-guard.test.ts` con su motivo; regrabarla es del integrador.
    - `resolveCapabilities` sin viewer = `NO_VIEWER` (solo `TENANT`); `exerciseViewerOf` da `userId` solo a un rol que crea.
      No se «abre» el default para que un caso nuevo ande: se le pasa el viewer.
    - Todo `unstable_cache` que dependa del viewer lleva `gate.viewerKey` en la clave **y** `cacheTags.exercises(tenantId)`
      en las tags (`diagnosis:catalog` incluido): sin la tag, un slot ya lleno sigue sirviendo el ejercicio que se cerró.
    - `createdById` nunca se actualiza; quien no ve un ejercicio recibe la misma respuesta que un id inexistente.
113. **`createPlanInTx` lee la ficha `FOR KEY SHARE` en una sentencia APARTE, después del advisory (CF6a C-CZP4, enmendado
    en CF6d QF-LK por ZA-2).** En la misma sentencia que el advisory, KEY SHARE veía la versión vieja frente al archivado a
    mano (`[CF6-CZP-PLAN5]`); `FOR SHARE` (CF6a) abría dos ciclos 40P01 con el trigger `Booking_import_autoassign` y con el
    consentimiento de WhatsApp del turnero (`[CF6D-LK1..4]`). No volver a una sola sentencia ni a SHARE.
114. **M36: `PatientFile` sin borrado duro y sin reabrir turnos de un «Import deshecho», también en la base.** Los triggers
    `PatientFile_no_hard_delete` y `Booking_reject_import_undone_reopen` son drift aceptado; las listas acumuladas del
    precheck (`post.M27.noHardDelete`, `bookingTriggersExpected`) se amplían, no se reemplazan. Un test que necesite el
    estado viejo usa ROLLBACK, nunca `DISABLE TRIGGER` comiteado.
115. **`/biblioteca/[slug]` renderiza el 404 en vez de tirar `notFound()` (CF6a ZF2, EJP-E2E-H1).** Bajo el Suspense de
    `biblioteca/loading.tsx`, `notFound()` llegaba en el stream y caía en «Algo salió mal» (React #310). `WorkspaceNotFound`
    es el mismo componente de `app/(app)/not-found.tsx`: inexistente y privado ajeno se ven idénticos. No «limpiarlo» a
    `notFound()`.
116. **La seña del plan es crédito, no un término del saldo (CF6b, C-PSM6, ADR-052).** `planBalance` y `planPaymentView`
    no suman nada por la seña y D-CF5-14 (`lib/plan-pricing.ts:448`) queda **literal** (`[CF6-PSM-K2-8]`). La seña PAID a
    mano entra como fuente acreditable en `planMoneyByProgramInTx`, que es la **única** fuente de la plata del plan y una
    sola sentencia que parte de `unnest(ids)` (un plan sin `OnlineCharge` también entra). La seña por MP no suma por sí
    misma: la cuenta su `OnlineCharge`. «Sumar la seña al saldo» o un lector con su propio término la cuenta dos veces.
117. **`"PlanDeposit"` entra a la plata por un solo fragmento (CF6b, C-PSM10).** `manualPlanDepositCollectedItemsSql`
    (`lib/caja-collected-sql.ts`) lo interpolan Caja, Ingresos y Reportes (este con `active()`); `"PlanDeposit"` no aparece
    en otra sentencia de plata (`[AUS-$7]`, `[DEC-REP-G2]` con 8 ramas, `[CF6-PSM-$5]`). Cuenta el `amountCents` entero por
    `paidAt`; sus asignaciones no son plata nueva y quedan **fuera** del reparto `plan` de P5 y de «por realizar» (el JOIN
    interno a `OnlineCharge` de la allowlist las deja afuera a propósito).
118. **Las dos fuentes de la asignación se leen con LEFT JOIN (CF6b, C-PSM14).** Ninguna sentencia une `BookingFee` con
    `AbsenceFeeRule` por JOIN interno, y la asignación se une a `OnlineCharge` por JOIN interno solo en la allowlist de
    `tests/unit/cf6-psm-join-guard.test.ts` (reparto P5, lecturas por `chargeId`). El guard no ve un ON en otra línea: un
    JOIN nuevo a `PlanDeposit`, `PlanPolicyRule`, `AbsenceFeeRule` u `OnlineCharge` se revisa a ojo. Un «arreglo» a JOIN
    interno deja afuera la seña a mano o los cargos de plan sin error.
119. **La foto `TreatmentProgram.planRuleId` la escriben solo el alta y C-PSM16 (CF6b, C-PSM2).** Lo custodia
    `tests/unit/cf6-psm-plan-rule-writers.test.ts` (C-PSM16 solo con `planRuleId: null` en el `where`). Los planes
    anteriores a CF6b quedan en NULL = sin seña ni multa del plan: **no se rellenan** (ni con la regla de hoy ni en lote; la
    única vía es el botón por plan, que no genera seña).
120. **Orden de locks del plan con la seña (CF6b, C-PSM12).** `lockPlanPatient` → `Booking` → `PlanDeposit` → `BookingFee` →
    `OnlineCharge` → asignaciones, y todo escritor de `PlanDeposit` toma `lockPlanPatient` primero. El cargo de un turno de
    plan **no** toma el lock del plan (no mueve asignaciones). Nada de red dentro de la tx. Saltear un paso «para ahorrar una
    sentencia» abre el doble cobro que fijan `[CF6-PSM-PAY7]` y `[CF6-PSM-DEP6]`.
121. **«Pagado con el plan» se decide en `copagoCollectViewFor` con una constante copiada (CF6b ZF1, ZA-1).**
    `PLAN_COVERED_LABEL` vive en `lib/booking-collect.ts` (first load de `/agenda`, a 0,1 kB del techo) y no importa
    `plan-payment-logic`; la paridad con `PLAN_PAY_COPY.coveredByPlan` la fija `[CF6-PSM-ZF1-1]`. El bit `pp` del cable ya es
    `pricedByPlan`: no se reusa para otra cosa.
122. **El aviso del plan en el detalle del portal es una sola línea (CF6b ZF2, PSM-E2E-H1).** `<PolicyNotice
    lines={b.policyNotice} withWindows={b.isPlanBooking} />`: sin `withWindows`, `PolicyNotice` corta la línea 0 (la de plazos
    de un turno suelto) y en un turno de plan se perdía el único aviso (`[CF6-PSM-E2E5]`, `[CF6-PSM-ZF2-1]`). Un turno de plan no
    ofrece seña por turno (C-PSM7): lo ya pagado o el link vivo de antes **no** se migran.
123. **La supresión es el ÚNICO borrado duro de la app y vive en un módulo (CF6c, C-SUP9, ADR-054).**
    `lib/patient-erasure-internal.ts`: cantidades exactas por modelo (`[ARC-G7]`), un solo importador
    (`lib/platform-privacy.ts`, `[ARC-G8]`), el único `auditEvent.update*` (`[ARC-G9]`) y sin delegados desestructurados
    (`[ARC-G10]`); solo delegados de Prisma, sin SQL crudo. Partir una llamada en dos, sumar un modelo o importarlo desde
    otro archivo rompe el guard **a propósito**. La `ALLOWLIST` general no se abre para la supresión (29 filas).
124. **El borrado de fichas sale apagado (`TENANT_RECORD_ERASURE_ENABLED = false`, C-SUP12).** Se prende **solo** en el
    push B de legales, con los Términos v2 vigentes (instrucción permanente). Antes de prenderlo: el OK de Martin a ZA-1 y
    la decisión de SUP-ERASE-H3; `[CF6-ZB1]` obliga a reescribir el copy de la hoja del portal y de la re-aceptación.
125. **Identidad de la supresión (C-SUP2).** El link va solo a `UserProfile.email` (nunca al `leadEmail`), la base guarda
    el sha256, el GET no lee la base, la respuesta es idéntica para todo fallo y el cupo por IP va antes de leer. El
    formulario de `/privacidad/confirmar` es una **isla de cliente** con `useLightSave`: un `<form action>` del server con
    `Referrer-Policy: no-referrer` sale con `Origin: null` y Next da 500 (SUP-PUB-H1). No «simplificarlo».
126. **El paciente nunca es actor de un `PlatformAuditEvent` (P0C-10 c).** Guarda el email del actor y es append-only: el
    camino del portal escribe solo `UserSecurityEvent`, y todo `auditPlatform*` de la supresión y del aviso lleva al
    superadmin, que el núcleo relee en la tx. `[CF6-ERASE1]` barre la base y lo afirma.
127. **Alcance y orden de la supresión (C-SUP1, C-SUP4, C-SUP6).** Fichas = `userId = U OR (portalUnlinkedUserId = U AND
    userId IS NULL)` (SUP-SCOPE-H1); el paso 6 no tiene SELECT propio (`getErasureScopeInTx` con `forUpdate`); el hash
    del alcance se re-chequea bajo lock; el lock de cuenta es `hashtextextended(accountLockKey(U), 0)`, la misma
    expresión que sus otros dos dueños. Orden: vista previa → `no_inbox` → archivado (S3) → re-chequeo → ban → tx →
    `finalize` idempotente (ZA-5). Las campanas del paso 8 se eligen por id (link exacto o nombre como palabra entera,
    ZA-1) y los mails por `entityId` (ZA-2): volver al `contains` del literal borra datos de otros pacientes.
128. **`PatientErasureRequest` (M39) es SERVICE_ONLY y nunca se borra.** Sin `tenantId`, RLS sin policies, `userId` sin
    FK; los 6 CHECK, los 3 únicos parciales, la función y los 2 triggers son drift aceptado. Toda escritura es CAS con
    `updateMany` + `where: { status }` (un `update` ciego de Prisma pisa `updatedAt` y choca con el guard, SUP-MIG-H1).
    Los tests limpian con `tests/helpers/erasure-cleanup.ts` en modo réplica, nunca con `DISABLE TRIGGER`.
129. **Legales por versión (L1-L7).** El v1 no se toca (`[CF6-LEG-TXT1]`, sha256); el v2 vive en `components/legal/next/*` y
    toda vista previa o `/proxima` le pasa `version` / `versionLabel` / `banner` de `LEGAL_NEXT` (sin props se ve como
    vigente). `LEGAL_VERSION` sube solo en el push B, con `pre.LEG.notice` en PASS (aviso completo hace ≥ 15 días); nunca
    por fecha. El gate del portal compara por **igualdad** de versión y `pre.LEG.portalTerms` se corre antes de cada push.
    `platform.legal.notice.completed` lleva `payload: { version }` en el primer nivel (lo lee el gate) y sale solo con 0
    fallidos reintentables (LEG-NOTICE-D3).
130. **Plantillas del Anexo D = constantes de la tarjeta (`[CF6-SUP-UIL3]`).** `REPLY_TEMPLATES` (1, 2, 5 y 6) tiene que
    aparecer literal en `.docs/LEGALES-ABOGADO.md`: si el abogado cambia el anexo, se cambia la constante en el mismo
    cambio (y al revés). La sección del RUNBOOK «Repetir supresiones después de un restore» la nombra el mail de
    constancia: el título no se cambia solo.
131. **La «Nota del consultorio» se lee solo en el perfil (CF6d, C-QF-NOTE2/8, ADR-055).** `officeNote*` solo en la
    allowlist de `cf6d-office-note-allowlist`; `officeNoteView` solo en tipos, loader, la action y los componentes del
    perfil; ninguna lectura de la ficha entera sin `select` en el portal, Reportes, el turnero, mails, WhatsApp ni exports
    (ratchet exacto). No es HC ni `Patient.notes`: no fuerza la conservación en la supresión. No se «arregla» sumándola a
    otra superficie.
132. **CAS de la nota por su sello, no por `Patient.updatedAt` (CF6d, C-QF-NOTE3).** Cambiar los datos de la ficha no
    invalida una nota abierta; el sello nuevo es siempre mayor que el leído. Guardar la nota sí mueve `updatedAt` (el
    deshacer de un import la ve «modificada» y la conserva).
133. **El import escribe la nota solo si la ficha no tiene (`COALESCE`) y nunca escribe HC (CF6d, C-QF-IMP5).** Si ya tenía
    otra, queda la suya y la fila suma `NOTE_KEPT`. El sello va con `CASE WHEN "officeNote" IS NULL` en la misma sentencia.
134. **«Ya importado» por un CTE materializado y un mapa `jsonb`, nunca por paciente (CF6d, QF-STG2).** Una `LATERAL` o un
    `LEFT JOIN` al CTE dejan al planner recorrer `PatientImportRow` por paciente con estadísticas viejas (O(N²), medido: 1,4 s
    y 4 s con 6.000). `'APPLIED'` va literal (habilita el parcial de M40). Lo custodia `[CF6D-STG3]`.
135. **Solo un pago desde un link vivo salda la seña del plan (CF6d, ZA-3 de CF6b).** `enters = to PAID && from ∈
    {ACTIVE, AUTHORIZED}`: un duplicado de un link anulado entra como crédito. Cerrar el plan (cancelar, finalizar,
    archivar) perdona la seña PENDING y anula el link vivo de «Seña del plan» en la misma tx.
136. **Los logs y Sentry no llevan la fila de Postgres (CF6d, ZA-1).** `lib/redact.ts` corta «Failing row contains» hasta
    el final del string y los valores de «Key (…)=(…)»; `serializeError().stack` solo frames. No aflojar la regla a una
    línea (`.*$`): el raw P2010 trae saltos reales.
137. **Una action que hace `redirect()` y devuelve un objeto declara `| undefined` (CF6d, C-QF-PORT).** El cliente trata
    `undefined` como «navegando»; lo custodia `cf6d-redirect-result`. Sin eso vuelve el «Algo falló al guardar» de 1 s.

---

## 6. Anexo — Estado de superficies para las features nuevas

Inventario factual (EXISTE-COMPLETO / EXISTE-PARCIAL / NO-EXISTE) de lo que ya hay para las 5
features grandes que el dueño sumó. Alimenta las olas 2.6-2.8 del ROADMAP.
**Revisado al 2026-08-03** contra las Rondas 1-9 (lo cerrado quedó marcado 🟢 en línea).

**A · Cuentas de paciente + Portal — EXISTE-PARCIAL**
- Invitación de **profesional** (Membership): completa (`lib/invitations.ts`, `app/invite/[token]`).
  Token válido 7 días, un solo uso (`acceptedAt`), email debe coincidir. 🟢 **Token hasheado**
  (`hashInviteToken` en `lib/invitations-tokens.ts`; la fila guarda el hash y el raw solo viaja en la
  URL — rotar el invite mintea uno nuevo porque el original es irrecuperable) — cerrado en Ronda 2.
- Invitación de **paciente** al portal: `sendPatientPortalInvite` (`lib/patients.ts`) manda el mail propio
  `portal_invite` con link a `/auth/confirm` (IAM-3c; antes `inviteUserByEmail`), sin fila `Invitation`; además el
  paciente pide su link en `/portal` (`requestPortalLink`). El vínculo `Patient.userId` lo hace el inicio de sesión
  (`linkPortalPatientsOnSignIn`).
- **Signup self-serve de paciente: NO-EXISTE** (solo entra por Google + email pre-cargado por el kine).
- **OAuth: solo Google** (`app/api/auth/google`). Apple/Meta: NO-EXISTE.
- CRUD de miembros en panel del tenant: completo. Reset de password admin→otro miembro: **existe desde IAM-4c** (`sendMemberPasswordReset`, mail sin exponer el link); suspender/reactivar también.
- Portal actual (mobile-first, <150kB): home con próximos turnos, `/me` solo-lectura, `/c/[slug]` con
  plan activo + check-in EVA + timeline de sesiones. Auth **por email match, no por `Patient.userId`**.
  NO existe: confirmar/cancelar/reagendar, cambio de contraseña, HC visible, datos personales
  editables, historial de planes.
- **Ejercicios/guías — matiz (Ronda 7):** el **lector** existe *app-side* (`app/(app)/biblioteca/[slug]`:
  header + grid de media + markdown seguro), pero **el portal del paciente sigue sin esa sección**: no hay
  ruta equivalente bajo `(portal)` ni link desde `/c/[slug]`. Sigue siendo el diferido 2(b) de la Ronda 5.

**B · Adjuntos en booking — EXISTE-PARCIAL**
- Mensaje descriptivo: **existe** (`Booking.notes`, textarea "Motivo de consulta" en el wizard,
  `z.string().max(1000)`).
- **Upload de archivos en el wizard: NO-EXISTE.** El upload (`lib/files.ts`, 25 MB, MIME allow-list)
  es solo del lado profesional (`archivos-view.tsx`). **DICOM/.dcm NO está** en el allow-list.

**C · Timeline de HC — EXISTE-PARCIAL**
- Perfil de paciente (profesional): 9 tabs (Resumen, Turnos, Sesiones, Plan, Archivos, Antecedentes,
  Evolución/EVA, Facturación, Actividad). **No hay vista timeline cronológica unificada.**
- Notas clínicas: campo libre `Patient.notes` (no hay modelo de nota por evento). EVA: `EvaScore`.
  El único timeline cronológico vive en el **portal**, no en el perfil profesional.

**D · Tickets / owner panel / contacto — EXISTE-PARCIAL** (era "mayormente NO-EXISTE" antes de la Ronda 7)
- Sin formulario de contacto en la landing (`landing-screen.tsx` tiene copy pero ningún `<form>`).
- 🟢 **Boundaries: cerrado en Ronda 1.** Existen `app/global-error.tsx`, `app/not-found.tsx`, `error.tsx`
  por route-group (`(app)`, `(booking)`, `(portal)`) y `loading.tsx` en agenda/dashboard/pacientes. El
  residual es la **403 custom**, que quedó explícitamente diferida.
- 🟢 **Panel de plataforma: EXISTE (parcial), entregado en Rondas 7-8.** La identidad de superadmin ya no
  es tenant-scoped: `UserProfile.isPlatformAdmin` (`prisma/schema.prisma:87`) + `Actor.isPlatformAdmin` y
  `requireSuperAdmin()`/`ForbiddenError` (`lib/session.ts:196`) + `scripts/set-platform-admin.ts`. Rutas
  entregadas: `app/(app)/plataforma/layout.tsx` (guard), `plataforma/ejercicios` (tabla paginada con
  search/filtros/sort + drawer editor + media/artículo) y `plataforma/tags` (CRUD de categorías), con la
  entrada "Plataforma" del sidebar visible solo para superadmin. Las escrituras van por el canal
  `prismaService` (BYPASSRLS) detrás de `requireSuperAdmin`.
- **Lo que del bloque D sigue faltando:** modelo `Ticket`/`Report`/`Feedback` y su bandeja, formulario de
  contacto, **impersonación / vistas cross-tenant** (el panel administra el *catálogo global*, no los
  tenants), métricas de plataforma. Sin analytics (GA/Vercel). SEO parcial (`metadata` sí; sin
  `sitemap.ts`/`robots.ts`/`manifest`).

**E · Dinero — EXISTE-PARCIAL**
- Schema 100% `*Cents Int` (sin `Float`/`Decimal`). ✅
- 🟢 **Inputs con parser AR: cerrado en Ronda 2.** `parseARS` vive en `lib/format.ts:102` y los call
  sites que hacían `Number(...) * 100` ya lo usan (`configuracion/panels/services-panel.tsx`,
  `configuracion/panels/insurers-panel.tsx`, `agenda/controls.tsx`), así que `"1.500,50"` ya no produce
  `NaN`. Queda como precondición **satisfecha** del módulo contable de Etapa 3.

---

## Bottom line

El núcleo está bien construido y las áreas de riesgo son **conocidas y acotadas**. La causa raíz es
arquitectónica (RLS inerte, §0), no una lista de bugs sueltos. **Antes de abrir a clientes que
pagan:** cerrar los bugs QA de agenda (F-A2/A3/A4), anclar el pago (F-A1/F-B1), rate-limit real
(F-C1), CI + tests capa-1 (F-B9), y el checklist de corte a producción del [ROADMAP.md](ROADMAP.md).
Todo lo demás escala incrementalmente por olas.

> **Estado al 2026-08-03 (Rondas 1-9).** De esa lista de corte ya están cerrados **en código** los bugs
> QA de agenda (F-A2/A3/A4), el anclaje del pago (F-A1/F-B1) y CI + tests (F-B9). Lo que falta para el
> corte es **bucket C (config del dueño)**: env de Upstash en Vercel (F-C1) y el flip del rol de DB sin
> BYPASSRLS en Supabase (F-B3, ya listo en local). Ver §2 para el desglose fila por fila.
