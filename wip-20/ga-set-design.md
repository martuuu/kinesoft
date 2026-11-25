# GA · SET — Diseño técnico: ordenar Configuración y el perfil, y seguridad de la cuenta

> Bloque **SET** de la corrida 7 del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §6.1 y §9b).
> Diseño de solo lectura del código (20/21-nov-2026). Árbol relevado: `c43c8e6a`, rama
> `refactor-landing-social-manual`, **antes de la corrida 6** (SIT todavía no reescribió `site-panel.tsx`).
> Base: relevamiento `.docs/plannings-claude/ga-set0-configuracion.md` (SET-0, en el repo
> `/Users/martinnavarro/Documents/kinesoft`) y prototipo `brand-kit/prototipos/set-0-configuracion/index.html` (variante **A**, la recomendada y la que
> abre por defecto: `st.v = "a"`). Brief común: `.docs/plannings-claude/ga-corridas-6-7-brief.md` (manda sobre este
> documento en reglas duras y verificación de UI).
>
> **Sin migraciones** (plan §6.1). Todo lo que este diseño guarda de nuevo entra en columnas y tablas que ya existen
> (`UserSecurityEvent.kind` es `String`, `EmailLog.kind` es `String`, `Tenant.phone/whatsapp/publicEmail` ya están).
>
> IDs de este documento: contratos **C-SET1..C-SET24**, defaults **D-SET-1..D-SET-27**, supuestos de GoTrue nuevos
> **S20..S28** (siguen a los S1..S19 de `scripts/diagnose-auth.ts`), tests **`[GA-SET-<sesión>-<n>]`**
> (ej. `[GA-SET-1A-3]`, `[GA-SET-3K-7]`). «SET» no es «Ajustes» del portal ni una sesión de ajustes de otra tanda.
> ADR propuesto: **ADR-061** «Contraseña, email y sesiones desde la cuenta» (056..060 están reservados por GA).

## Resumen

- **Barra nueva:** 8 secciones (Mi cuenta · Consultorio · Agenda y turnos · Cobros · Equipo · Suscripción · Datos ·
  Ayuda) y 26 pestañas, cada una de un solo tema. En compu, columna lateral agrupada; en el celular, lista para entrar
  y volver. 20 claves de URL no cambian, 6 son nuevas y `mis-fichas` se retira con redirección.
- **Un solo hogar por opción** (la tabla de §2.4: 29 filas), con un marcador en el código y un test que lo sostiene.
- **Por rol:** Titular 26 · co-titular 24 · Profesional 10 · Secretaría 6 (12 con «Configuración») · Facturación 4. La
  Secretaría gana sus avisos de la sala; todos ganan Seguridad.
- **Seguridad:** cambiar contraseña y email con la sesión iniciada (contraseña actual, código si hay 2FA, link al
  email nuevo, aviso al viejo, cierre de sesiones, topes de intentos) y la 2FA adentro de Mi cuenta. Sin migraciones.
- **Portal:** «Mi cuenta» junta Perfil y Ajustes; «Mis datos en <consultorio>»; las URL no cambian.
- **Cinco workflows** (SET-1, SET-2a, SET-2b, SET-3, SET-Z), 40 agentes en total, cada uno de ≤ 10.

## Índice

- §0 Relevamiento verificado (y qué cambió respecto de SET-0)
- §1 Decisiones de base y defaults D-SET
- §2 Arquitectura de información final
- §3 Contratos de la barra, el registro y las mudanzas (C-SET1..C-SET10)
- §4 Seguridad de la cuenta (C-SET11..C-SET22)
- §5 Portal del paciente (C-SET23, C-SET24)
- §6 Olas y sesiones
- §7 Tests primero
- §8 Riesgos
- §9 Verificación y cierre
- §10 Preguntas abiertas (con default)
- Anexo A: mapa por rol literal · Anexo B: alias de URL · Anexo C: copy · Anexo D: props que SET-1 deja cableadas

---

## §0 Relevamiento verificado

Método: lectura del código en `c43c8e6a`, más dos corridas de solo lectura con símbolos reales (sin tocar el repo):
el escáner de carga (`tests/helpers/load-scan.ts`) para contar lo pendiente por archivo, y la matriz real de
capacidades (`capabilitiesForMember`, `SUPPORT_CAPS`, `archiveAccessOf`) para calcular el mapa por rol del Anexo A.
No se levantó la app.

### 0.1 Qué sigue igual que en SET-0

`git diff --stat 5f8f5dbb c43c8e6a` sobre la superficie de Configuración: solo `plan-change-drawer.tsx` (±2),
`practitioners/week-drawer.tsx` (±13), `rooms-section.tsx` (±7), `components/account/security-settings.tsx` (+34,
adopción de LOAD), `app/cuenta/layout.tsx` (`NavProgress`) y un `loading`/línea en páginas del portal. **Las líneas que
cita SET-0 §2 siguen valiendo.** Las que usa este diseño, re-verificadas:

| Qué | Dónde |
|---|---|
| 21 pestañas planas (`TAB_DEFS`), visibilidad por capacidad | `components/configuracion/controls.tsx:117-164` |
| `visibleConfigTabs` · `initialConfigTab` (General, si no «Mi agenda», si no la primera) · `parseConfigTab` (desconocida → `general`) | `controls.tsx:167-169` · `:178-183` · `:22-25` |
| `TabsBar`: `role="tablist"` + `select` nativo < 768 («Sección de Configuración») | `controls.tsx:185-290` (select `:241-261`) |
| Claves, rótulos y anclas | `lib/path-hints.ts:25-47` · `:55-77` · `:104-128` (7 anclas) |
| `configTabLocation` saca `tab` de la URL para General · `configTabTarget` (sin `tab` = General) | `lib/path-hints.ts:194-202` · `:173-187` |
| 21 `next/dynamic` y `PANEL_LOADERS` | `components/configuracion/configuracion-client.tsx:54-79`, `:98-144` |
| Armado de `access` (cliente: 9 flags) · dirty-guard con rótulos **literales** · montajes | `configuracion-client.tsx:274-285` · `:316-376` (literales `:335-349`) · `:417-558` |
| «Soporte» junta Mensajes y Accesos en una pestaña | `configuracion-client.tsx:524-551` |
| La página arma 6 flags y remonta con `key={rawTab}` | `app/(app)/configuracion/page.tsx:142-150`, `:135` |
| Gates del loader (`gatesFor`) · «Avisos» = atiende, o Titular / co-titular con VAPID | `lib/configuracion-page-loader.ts:529-556` (`avisos` `:548`) |
| `avisosViewOf` (eventos, «Turnos online») | `lib/configuracion-page-loader.ts:1185-1200` |
| Mapa por rol: `CONSULTORIO`, `ATIENDE`, `MAP`, «todo apagado», anclas | `tests/unit/cf6d-feature-map.test.ts:283-297`, `:317`, `:463`, `:491` |

### 0.2 «General» por dentro (`components/configuracion/panels/general-panel.tsx`, 1.179 líneas)

| Tarjeta | Línea | Estado propio | Destino (§2) |
|---|---|---|---|
| Datos del consultorio (nombre, razón social, CUIT) | `:206-275` | `basicsSave`, CAS con `updatedAt` | `general` |
| Funciones del consultorio (`FeaturesCard`, **no exportada**, ancla `#funciones`) | montaje `:277`, def. `:868`, ancla `:925` | propio | `turnero` (y se reparte) |
| `PortalSettingsCard` (plazos + aviso del día + cargo + plan + por profesional) | montaje `:280` | `portalDirty` | `politica` y `turnero` |
| `HcVisibilityCard` (exportada; el estado `shared` vive en `GeneralPanel`) | montaje `:283`, def. `:1063` | `sharedSave` | `acceso-hc` |
| Logo (`LogoAssetField`, **del chunk de `fichas-panel`**, `dynamic`) | `:61`, montaje `:293-297` | propio | `general` › Marca |
| Horario del consultorio (JSX en línea, **no es un componente**) | `:299-362` | `hoursSave` | `agenda` |
| `BookingCapCard` (no exportada) | montaje `:364`, def. `:485` | `capDirty` | `agenda` |
| `AgendaRulesCard` (no exportada) | montaje `:368`, def. `:658` | `rulesDirty` | `agenda` |
| Mi vista de agenda (JSX en línea; el texto ya dice «También la cambiás desde Apariencia») | `:372-398` | `useTweaks()` | se quita (hogar: Apariencia) |
| `AlertPrefsCard` (exportada; usa el contexto `useAlertPrefs`, sin datos del loader) | montaje `:400`, def. `:436` | contexto | `avisos#sala` |

`PortalWindowsCard` (`portal-settings-card.tsx:101-216`) guarda **los tres valores juntos** (cancelar, cambiar, aviso
del día) con una sola llamada (`savePortalSettings`, `:136`, sin CAS). Partirla en dos tarjetas no pide cambiar el
server: cada mitad manda lo guardado de la otra (C-SET9).

### 0.3 Cobros, ficha del profesional, equipo, lo personal

- **Cobros.** `online-payments-panel.tsx`: `MercadoPagoTab` elige panel por `tab` (`:268`), `PolicyCard` (seña online,
  `:321`, estado en `OnlinePaymentsPanelBody` `:288`), `PractitionersCard` (`:629`), `ClinicMpAccountCard` y
  `PlanPaymentModeCard` importadas (`:54-55`). `AbsenceFeeCard`, `PlanPolicyCard` y `PractitionerPoliciesCard` ya son
  `dynamic` desde `portal-settings-card.tsx:58-61`.
- **Ficha del profesional.** Sub-pestañas de Profesionales `practitioners/practitioner-panel.tsx:86-92`; interruptor del
  turnero `:319`; `subTabFromHash` `:188`. «Mi agenda»: secciones con `id` (`mi-agenda-panel.tsx:186`, `:195`, `:209`,
  `:223`, `:250`), interruptor propio `:224`, las dos líneas de enlace al pie `:261-264`. Los dos montan
  `PractitionerPolicySection` / el mismo editor (`practitioner-policy-editor.tsx:100`, `:355`, `:433`).
- **Equipo.** `users-panel.tsx`: custodia de la HC `:225` (`dynamic` `:66`), interruptor del turnero de cada uno `:660`,
  «Mandar link para nueva contraseña» `:487`.
- **Mi perfil.** `mi-perfil-panel.tsx:74` (`id="foto"`), `:83` (`id="matricula"`). **Mis fichas:** `fichas-panel.tsx:69`
  (honorífico y firma `:84-111`, `OwnDiagnosesCard` `:204`, `LogoAssetField` `:49`).
- **Avisos de la sala.** Aplica la llegada a quien atiende y el llamado a quien tiene `agenda.operateAll`
  (`app/(app)/layout.tsx:252`, `components/providers/arrival-alerts.tsx:221`). En el menú «Vista» de la agenda se
  **esconde** sin canal en vivo (`components/agenda/view-options-panel.tsx:360`); en General se muestra con una nota
  (`general-panel.tsx:436-477`). El comentario de esa tarjeta cita a Martin: «desde SU configuración» (§18.14).
- **Apariencia.** Paleta `components/layout/tweaks-panel.tsx:250`; el modal «Ajustes» repite la paleta
  (`components/global/settings-modal.tsx:82-84`) y suma «Indicadores fijados en Inicio» (`:131`). Se abre con
  `useTweaks().set("minimised", false)` (`components/layout/app-shell.tsx:201`).
- **Menús de cuenta.** Barra superior: `components/layout/topbar-account-menu-panel.tsx:80-148` (interruptor del
  turnero `:107-119`, «Seguridad de la cuenta» → `/cuenta/seguridad` `:148`). Barra lateral del Inicio:
  `components/global/profile-menu.tsx:285-362` («Ajustes» `:285`, seguridad `:317`, interruptor `:349`). Constantes sin
  imports para no engordar `/agenda`: `components/layout/my-profile-href.ts`, `shell-links.ts`.

### 0.4 Links que llegan desde afuera (mails, campana, callbacks)

| Link | Quién lo emite | Queda |
|---|---|---|
| `?tab=facturacion` | `lib/saas-billing-internal.ts:1405`, `lib/mercadopago-saas.ts:379`, `lib/saas-mp-sync-internal.ts:439`, `lib/email/templates-billing.ts:23` | igual |
| `?tab=plan` | `lib/cron-jobs-internal.ts:316`, `lib/email/templates.ts:627`, `lib/team-internal.ts:579` | igual |
| `?tab=exportar` (+ `&tenant=`) | `lib/platform-export-request.ts:68`, `lib/email/templates.ts:720` | igual (rótulo nuevo) |
| `?tab=avisos` | `lib/web-push-actions.ts:204`, `lib/email/templates-bookings.ts:48,106` | igual |
| `?tab=whatsapp` | `lib/whatsapp/account-internal.ts:779,787,854`, `webhook-internal.ts:288,332`, `copy.ts:106` | igual |
| `?tab=cobros-online&mp=…` y `?tab=mercado-pago&mp=…` | `app/api/mp/oauth/callback/route.ts:133`, `lib/mp-connect-types.ts:57-58`, `lib/mp-connect/reauth-notify-internal.ts:56,66` | igual: en `cobros-online` queda la **cuenta** |
| `?tab=soporte` (+ `&nuevo=`) | `lib/platform-inbox.ts:541`, `app/contacto/page.tsx:166`, `lib/email/templates-support.ts:89`, `templates-legal.ts:43`, `lib/tickets-types.ts:86` | igual |
| **`?tab=soporte#accesos`** | `lib/support-session-internal.ts:433`, `lib/email/templates.ts:598,605` | **alias** → `accesos-soporte` (el hash solo lo ve el cliente) |
| **`?tab=general#portal-paciente`** | `components/dashboard/portal-windows-notice.tsx:32`, `portal-settings-card.tsx:63-64` | **alias** → `politica#plazos` |
| **`?tab=general#funciones`** | `components/configuracion/panels/plan-usage-panel.tsx:246`, `lib/path-hints.ts:105` | **alias** → `turnero` |
| `?tab=mis-fichas` | ningún emisor en `app/`, `lib/`, `components/` (solo la barra) | **alias** → `mi-perfil#firma` |
| `?tab=mi-agenda#servicios/#horarios/#excepciones`, `?tab=profesionales#horarios/#excepciones` | `lib/path-hints.ts:106-126`, `components/agenda/booking-modal/services-hint.ts` | igual |
| `/cuenta/seguridad` (+ `?next=`) | menús, `components/account/step-up-modal.tsx:44`, `lib/two-factor.ts` (mail de cambios de 2FA) | igual; la pestaña nueva la reusa |

Las filas de `Notification` ya guardadas y los mails ya enviados llevan estos links: por eso C-SET2.

### 0.5 Seguridad de la cuenta hoy

- **2FA** (ADR-017, SECURITY §20): `/cuenta/seguridad` fuera de `(app)` (`app/cuenta/seguridad/page.tsx:28-59`), pieza
  `components/account/security-settings.tsx:69`; actions en `lib/two-factor.ts` (cada una resuelve la sesión con
  `resolveTwoFactorSession`, verificada contra GoTrue, `lib/two-factor-step-up.ts:104-125`). Step-up:
  `requireStepUp` (`lib/two-factor-step-up.ts:69-83`), cookie `kine_stepup` de 10 min atada al `session_id`. Sin
  ningún método, `requireStepUp` **exige activar la 2FA** (`TwoFactorSetupRequiredError`).
- **Contraseña. Corrección a SET-0 §3.6:** la action `updatePasswordWithRecoverySession` (`lib/auth.ts:353-417`) **ya
  tiene** un modo «cambio común» que pide la contraseña actual, y `/reset` lo pinta con una sesión sin cookie de
  recovery (`app/(auth)/reset/page.tsx:23-33`, modo `"change"`). Lo que falta es otra cosa:
  1. **Nadie llega:** ningún link de la app lleva a `/reset` (solo los mails de recovery).
  2. **Verifica la contraseña actual con el cliente de cookies** (`lib/auth.ts:393`): `signInWithPassword` abre una
     sesión NUEVA y pisa las cookies; cambia el `session_id` y con eso deja sin valor `kine_2fa` y `kine_stepup`. Con la
     2FA prendida, cambiar la clave te manda a `/verificar-acceso`.
  3. **No avisa por mail, no deja evento y no cierra las otras sesiones** (`:403-416`).
- **Email.** No hay camino. `CONFIRM_TYPES` rechaza `email_change` a propósito (`lib/auth-confirm-internal.ts:25`); el
  puerto `updateUserById` no acepta `email` (`lib/identity/auth-admin.ts:54-57`, `:236-247`); el guard
  `tests/unit/email-confirm-guard.test.ts:20-26` limita dónde se puede confirmar un email por admin. `UserProfile.email`
  es único (`prisma/schema.prisma:278`) y los dos callbacks lo pisan con el de GoTrue en cada ingreso
  (`app/auth/callback/route.ts:99-104`, `app/auth/confirm/route.ts:112-120`). Si los dos se desfasan existe una
  reparación de Plataforma (`repairSyncProfileEmail`, `lib/platform-users.ts:526`).
- **Sesiones.** El actor se arma con el access token verificado **localmente** (PF-0b, SECURITY §11.1): un token vale
  hasta su `exp` aunque la sesión se cierre en GoTrue. Los puntos sensibles usan `getStrictSessionUser()`
  (`lib/session-user.ts:137`). El portal tiene «Cerrar sesión en todos lados» (`lib/portal-profile.ts:185-200`,
  `scope: "global"`); el equipo no tiene nada. El puerto admin revoca con el JWT de la persona
  (`lib/identity/auth-admin.ts:228-234`, patrón BC4 ZA-5): **no hay forma de revocar por id sin su token**.
- **Dónde se guarda el rastro.** `UserSecurityEvent` (`kind String`, índice `(userId, createdAt)`, solo inserción):
  un evento nuevo no pide migración. `EmailKind` es una unión de TypeScript (`lib/email/types.ts:9`) y `EmailLog.kind`
  es `String`: un mail nuevo tampoco.
- **Rate limit.** `rateLimit` / `rateLimitAll` / `hashKeyPart` (`lib/rate-limit.ts`), con el patrón IP + usuario +
  hash del email destino (`lib/auth.ts:278-281`, `:364`, `:391`).

### 0.6 Portal del paciente

- Navegación: `lib/portal-nav.ts:152-178`. Consultorio: Inicio · Turnos · Tratamiento · Pagos · **Perfil**. Hub:
  Inicio · Consultorios · **Perfil** · **Ajustes**.
- Hub › Perfil `app/(portal)/portal/(hub)/perfil/page.tsx:38-110` (+ `datos`, `domicilios`, `facturacion`); Hub ›
  Ajustes `(hub)/ajustes/page.tsx:76-131`; consultorio › Perfil `c/[slug]/perfil/page.tsx:36-128` (contacto del
  consultorio `:115`, cerrar sesión `:123`).
- Rutas con alias ya resueltos: `portalLegacyRedirect` (`lib/portal-paths.ts:339-347`).
- La identidad del paciente es el email (ADR-043: código por mail, Google, Facebook; sin contraseña).
- **Hallazgo nuevo:** los textos legales nombran «Ajustes» y la sección «Cuenta» del portal:
  `components/legal/privacidad-content.tsx:268-273` (versión vigente), `components/legal/next/privacidad-content.tsx:339-343`
  y `components/legal/next/terminos-content.tsx:275` (versión en preparación con el abogado). Ver D-SET-23 y §10.

### 0.7 Carga (LOAD) pendiente en Configuración

El plan §5.5 dejó Configuración para SET («Configuración entra con SET»). Hoy, por archivo (escáner real, baseline
`tests/unit/ga-load-ratchets.baseline.json`: `actionWithoutBusy` 74, `rawRouterNav` 11):

| Archivo | Casos |
|---|---|
| `components/configuracion/panels/insurers-panel.tsx` | 4 `actionWithoutBusy` |
| `components/configuracion/panels/rooms-section.tsx` | 2 |
| `components/configuracion/panels/fichas-panel.tsx` | 2 |
| `components/configuracion/catalog/payer-picker.tsx` · `panels/plan-change-drawer.tsx` · `panels/push-device-card.tsx` · `panels/whatsapp-panel.tsx` · `practitioners/exceptions-editor.tsx` · `practitioners/schedule-editor.tsx` · `practitioners/services-editor.tsx` | 1 cada uno |
| `components/configuracion/panels/billing-subscription-section.tsx` | 1 `rawRouterNav` |
| `components/portal/profile-change-form.tsx` | 1 `actionWithoutBusy` |

Total: **16 en Configuración + 1 en el portal**. `components/account/**` y los menús ya están en cero.

### 0.8 Bundle

`scripts/bundle-baseline.json`: `/agenda` **178,4** (tope 180; SET-0 decía 179,9: LOAD-BX liberó 1,5), `/configuracion`
**145,4**, `/cuenta/seguridad` 123,2, `/portal/ajustes` 114,7, `/portal/c/[slug]/perfil` 114,5, `/portal/perfil` 104,4
(tope del portal 125). Regla medida en TP-2i: cada chunk diferido nuevo suma ~20 B al runtime de **todas** las rutas
(`configuracion-client.tsx:126-131`). Hoy hay 21 `dynamic(` en el cliente de Configuración y 38 en la carpeta.

### 0.9 Lo que este relevamiento no verificó

- Nada se vio corriendo. Los nueve supuestos de GoTrue (S20..S28) los verifica Martin con `scripts/diagnose-auth.ts`.
- El estado de `site-panel.tsx` **después** de la corrida 6: SIT lo reescribe con el editor (`ga-sit-design.md` §6) y
  deja dicho que «SET mueve el contacto» (línea 768-769). La sesión 2-S re-releva antes de tocar.
- **Los otros dos diseños de la tanda** (`wip-20/ga-c6-design.md` y `wip-20/ga-ayu-design.md`) aparecieron mientras se
  escribía este. Lo que se cruza quedó conciliado así:
  - *Corrida 6:* SIT no mueve pestañas ni el contacto (`ga-c6-design.md:1014`, R-19) y **SIT-BIO suma una sección de
    presentación a `mi-perfil-panel.tsx`** (`:1336`): 2-P la conserva tal cual, después de «Matrícula».
  - *AYU:* nombra las pestañas con `PathHintKey` y las del portal por la clave `perfil` (`ga-ayu-design.md:372-374`),
    que este diseño **no cambia**. Sus handoffs a SET: **H-AYU-1** (sacar los datos del mapa por rol a
    `tests/helpers/feature-map.ts`) lo toma 1-A (C-SET4.5); **H-AYU-6** (anclas que pida la ayuda) entra por
    `SECTION_HINTS`, que queda cerrado en SET-1 y después se toca por handoff; **H-AYU-8** (la pestaña «Ayuda» del
    portal) lo hace AYU-3b, como prevé su propio texto (D-SET-21, C-SET24). Sus lotes que nombran Configuración van
    después de SET.
- Mientras se relevaba, la rama avanzó un commit (`44983058`, SLUG-UX: onboarding y dirección pública). No toca nada
  de lo citado acá.

---

## §1 Decisiones de base y defaults

SET-0 §8 dejó 18 decisiones con recomendación y Martin no las contestó una por una (AUDIT «Ronda GA»: «rec. barra A, 7
secciones + Ayuda con Mi cuenta primera, disolver Mis fichas y Seguridad como pestaña»). Este diseño toma **todas las
recomendadas** y las cierra como defaults. Ninguna bloquea: si Martin cambia una, se ajusta la sesión que la implementa.

| ID | Tema | Default | De dónde sale |
|---|---|---|---|
| **D-SET-1** | Forma de la barra | **A**: columna lateral agrupada (acordeón) en compu; en el celular, **lista agrupada con «entrar y volver»** | SET-0 dec. 1, prototipo |
| **D-SET-2** | Secciones y orden | **Mi cuenta · Consultorio · Agenda y turnos · Cobros · Equipo · Suscripción · Datos**, y **Ayuda** fija al pie. «Mi cuenta» primera (la única que ven todos). La sección se llama «Suscripción» y no «Plan y facturación»: «plan» ya tiene tres sentidos | SET-0 dec. 2 y 8 |
| **D-SET-3** | Claves de URL | Se conservan 20. Nuevas: `agenda`, `turnero`, `politica`, `acceso-hc`, `accesos-soporte` (SET-1) y `seguridad` (SET-3). Se retira `mis-fichas` (alias) | SET-0 §7.1 |
| **D-SET-4** | Rótulos | General → **Datos del consultorio** · Sedes → **Sedes y salas** · Usuarios → **Usuarios y permisos** · Cobros online → **Mercado Pago del consultorio** · Soporte → **Mensajes con soporte** · Exportar datos → **Respaldo y exportación**. «Plan y uso» y «Facturación» no cambian (están en mails) | SET-0 mud. 36 |
| **D-SET-5** | Buscador «¿Dónde cambio…?» del prototipo | **Sí**, en SET-2b (sesión 2-B), con el índice cargado al enfocar. Es la única pieza prescindible: sin ella no cambia nada más | prototipo |
| **D-SET-6** | Etiqueta de alcance en cada tarjeta | **Sí**: *Del consultorio · Por profesional · Tuyo, en todos tus consultorios · Tuyo, en este consultorio · En este dispositivo* (`ScopeTag`, sobre `Tag`) | SET-0 regla 4 |
| **D-SET-7** | Matrícula y título | **Solo la pantalla** (sin migración). Hogar: Mi perfil. La matrícula impresa (`Practitioner.licenseNumber`, pública) se **propone** con un botón «Usar MN 12345», nunca se copia sola: la de la persona es un dato de seguridad que no se publica (CF3b) | SET-0 dec. 4 + CF3b |
| **D-SET-8** | «Aparece en el turnero online» | El propio: Mi agenda › Turnero. El de otro: su ficha en Profesionales. En los dos menús de cuenta y en Usuarios queda **el estado con un enlace** | SET-0 dec. 5 |
| **D-SET-9** | Seña, plazos y cargos | Hogar del consultorio: **Cancelaciones, seña y ausencias** (`politica`). Hogar de cada profesional: su ficha. `cobros-online` queda con las **cuentas** | SET-0 dec. 7 |
| **D-SET-10** | Contacto del consultorio | A **Datos del consultorio**. Instagram se queda en Sitio web (lo dejó dicho SIT) | SET-0 dec. 18, `ga-sit-design.md:768` |
| **D-SET-11** | Avisos de la sala de espera | Hogar: **Avisos** (`#sala`). La Secretaría (y quien opere la agenda de todos) gana la pestaña. En el menú «Vista», estado con enlace | SET-0 dec. 6 y 13 |
| **D-SET-12** | Paleta personal y vista semanal | Hogar: **Apariencia**. El modal «Ajustes» del Inicio pierde la paleta y pasa a llamarse **«Indicadores de Inicio»** | SET-0 dec. 12 |
| **D-SET-13** | Dos catálogos de diagnósticos | Juntos en **Diagnósticos**; la ve también quien atiende (solo su tarjeta) | SET-0 dec. 17 |
| **D-SET-14** | Seguridad | **Pestaña** `seguridad` con la misma pieza de 2FA; `/cuenta/seguridad` sigue para quien no tiene consultorio y para el step-up | SET-0 dec. 9 |
| **D-SET-15** | Cambiar contraseña | Pide la **actual**; si la persona tiene 2FA, además **código fresco**. No exige tener 2FA: todos pueden cambiar su clave | este diseño |
| **D-SET-16** | Cambiar email | Solo equipo. Pide contraseña (+ código si tiene 2FA), **link de confirmación al email nuevo**, aviso al viejo, y la confirmación se hace **con la sesión iniciada** (ver §10 P1). Vence a los **60 minutos** | este diseño |
| **D-SET-17** | Cuentas que entran con Google o Facebook | **No cambian el email** desde la app («Entrás con Google: tu email es el de esa cuenta»). Sin contraseña creada, «Cambiar contraseña» ofrece el link al mail para crearla | este diseño |
| **D-SET-18** | Cerrar sesiones del equipo | Botón **«Cerrar sesión en los otros dispositivos»** (deja esta abierta). Se dice la verdad: puede tardar hasta una hora en un dispositivo en uso. El corte inmediato pide una columna: §10 P2 | SET-0 dec. 11 |
| **D-SET-19** | Invitaciones pendientes al email viejo | No se tocan: el titular vuelve a invitar al email nuevo | este diseño |
| **D-SET-20** | Portal: rutas | **Las URL no cambian** (`/portal/perfil`, `/portal/c/<slug>/perfil`); cambian los rótulos («Mi cuenta», «Mis datos») y `/portal/ajustes` redirige. Cero links rotos y la PWA instalada no se entera | este diseño |
| **D-SET-21** | Portal: «Ayuda» | La crea **AYU**. SET deja el contacto del consultorio en «Mis datos» (con `id="contacto"`) y la barra del hub en tres pestañas hasta entonces | plan §6.2, D-GA-12 |
| **D-SET-22** | Portal: email del paciente | Se muestra («Email de ingreso») y **no se cambia** | SET-0 dec. 10, ADR-043 |
| **D-SET-23** | Portal: nombre de la sección con cerrar sesión y eliminar la cuenta | Sigue llamándose **«Cuenta»**: el paso 2 de Privacidad lo cita. La palabra «Ajustes» del paso 1: §10 P3 | hallazgo 0.6 |
| **D-SET-24** | Presupuesto de bundle | `/configuracion` ≤ baseline vigente + 0,8 kB · `/agenda` ≤ baseline + 0,1 kB · `/portal/perfil` ≤ 118 · `/cuenta/seguridad` ≤ baseline + 3 kB. Cero `dynamic` nuevos netos en SET-1 y SET-2; +1 en SET-3 (Seguridad) | SET-0 dec. 15 |
| **D-SET-25** | Entrada | Con `?tab=` visible, esa. Sin `?tab=`: en compu, `general` → `mi-agenda` → `agenda` → la primera; en el celular, **la lista** | SET-0 §6 |
| **D-SET-26** | Perfil del paciente del lado del equipo (`/pacientes/[id]`) | Fuera de SET | SET-0 dec. 16 |
| **D-SET-27** | Sesión de soporte (superadmin «como soporte») | Nunca ve «Mi cuenta» ni «Accesos de soporte». Sus credenciales las cambia en `/cuenta/seguridad` | regla vigente (`miPerfilTabFor`) |

---

## §2 Arquitectura de información final

### 2.1 Reglas

1. **Dos mundos a la vista:** «Mi cuenta» (lo mío) y el consultorio.
2. **Cada opción tiene un solo hogar** (§2.4). En los demás lugares queda un enlace o el estado de solo lectura.
3. **La ficha del profesional es una sola con dos puertas:** «Mi agenda» (la mía) y «Profesionales» (la de cualquiera),
   con los mismos nombres y el mismo orden para lo que comparten (C-SET7).
4. **Cada tarjeta dice su alcance** (D-SET-6).
5. **Las claves de URL no se tocan** salvo las de §2.5; lo que se mueve deja un alias.
6. **Lo que el lector no puede abrir no se ofrece como link** (regla vigente de `pathHintFor`, falla cerrado).

### 2.2 Secciones y pestañas

Orden = orden de la barra = orden de `CONFIG_TAB_KEYS`. ★ = clave nueva. «Quién» es la regla exacta de C-SET3.
«Chunk» = desde qué módulo diferido se monta (C-SET10: sin `dynamic` nuevos en SET-1 y SET-2).

**MI CUENTA** (`cuenta`) — «Lo tuyo. Lo cambiás vos y nadie más.»

| Clave | Rótulo | Quién | Contenido final | Chunk |
|---|---|---|---|---|
| `mi-perfil` | Mi perfil | todo miembro | **Tu foto** (subir, cambiar, quitar; «Mostrar mi foto en el turnero y en el sitio» si atiende) · **Matrícula** (`id="matricula"`: tipo, número, provincia; «Cómo sale en tus fichas y en el turnero», con «Usar …»; enlace a Mi perfil público) · la **presentación para el sitio** que deje SIT-BIO (corrida 6), sin cambios · **Cómo firmás** (`id="firma"`: Título, Firma; solo si atiende y el consultorio tiene Evoluciones) | `mi-perfil-panel` (+ `fichas-panel`, que ya existe) |
| `seguridad` ★ (SET-3) | Seguridad | todo miembro | **Acceso** (`id="acceso"`: Email de acceso, Cambiar contraseña) · **Verificación en dos pasos** (`id="dos-pasos"`: app, código por email, códigos de recuperación) · **Sesiones y actividad** (`id="sesiones"`: cambios de seguridad, Cerrar sesión en los otros dispositivos) | `security-panel` (el único chunk nuevo) |
| `avisos` | Avisos | atiende, o Titular / co-titular con push, **o quien opera la agenda de todos** | **Dispositivos** (`#dispositivos`) · **Avisos en tus dispositivos** (`#eventos`) · **Turnos online** (`#turnos-online`) · **Avisos de la sala de espera** (`#sala`) | `avisos-panel` (+ `general-panel` para la tarjeta de la sala hasta 2-A) |
| `mi-agenda` | Mi agenda | atiende | Índice arriba · **Servicios y precios** (`#servicios`) · **Días y horarios** (`#horarios`, `#excepciones`) · **Turnero online** (`#turnero`: Aparece en el turnero online — **hogar del propio** —, link, precio, anticipación, contacto) · **Cancelaciones, seña y cargo por ausencia** (`#cancelaciones`, con seña y multa de mis planes) | `mi-agenda-panel` |
| `mercado-pago` | Mi Mercado Pago | tiene ficha y cobros online prendidos | Conectar / Reconectar / Desconectar · delegar links de pago | `online-payments-panel` |
| *(entrada)* | Apariencia | todo miembro | Abre el panel de siempre. No es una pestaña: no tiene clave ni `aria-current` | — |

**CONSULTORIO** (`consultorio`) — «Quiénes son, dónde atienden y cómo se ven por fuera.»

| Clave | Rótulo | Quién | Contenido final | Chunk |
|---|---|---|---|---|
| `general` | Datos del consultorio | «Configuración» **y** lo delicado | **Datos** (Nombre, Razón social, CUIT) · **Contacto** (`id="contacto"`: Teléfono, WhatsApp, Email del consultorio) · **Marca** (`id="marca"`: Logo; Tipo de consultorio, solo lectura) | `general-panel` |
| `sedes` | Sedes y salas | «Configuración» | Igual que hoy | `locations-panel` |
| `sitio-web` | Sitio web | lo delicado | Lo que deje SIT (editor), **sin** los campos de contacto: queda el resumen con enlace a Datos del consultorio. La **Descripción** se edita solo acá | `site-panel` |
| `directorio` | Directorio | «Configuración» + delicado + directorio prendido | Publicar · requisitos · Descripción **de solo lectura** con enlace a Sitio web · Profesionales | `directory-panel` |
| `diagnosticos` | Diagnósticos | «Configuración» con el módulo Diagnóstico, **o** quien atiende con Evoluciones | **Diagnósticos personalizados** (quien tiene «Configuración») · **Diagnósticos propios** (`id="propios"`, quien atiende) | `diagnosticos-panel` (+ `fichas-panel`) |

**AGENDA Y TURNOS** (`agenda-turnos`) — «Cuándo se atiende, qué se ofrece y cómo se piden los turnos.»

| Clave | Rótulo | Quién | Contenido final | Chunk |
|---|---|---|---|---|
| `agenda` ★ | Horarios y reglas | «Configuración» | **Horario del consultorio** (Apertura, Cierre, Vista de agenda) · **Turnos por profesional** (tope) · **Reglas de la agenda** (3) | `general-panel` |
| `servicios` | Servicios | «Configuración» | Igual | `services-panel` |
| `obras-sociales` | Obras sociales | «Configuración» | Igual | `insurers-panel` |
| `profesionales` | Profesionales | «Configuración» | La ficha de cada uno (C-SET7): Servicios · Horarios · Excepciones · **Turnero** (Aparece — **hogar del de otro** —, link, anticipación, intervalos, servicios a la vez, tope) · **Cancelaciones y cobros** (lo que estaba en General › Por profesional; solo con lo delicado) · Coberturas · Especialidades · Reparto | `practitioner-panel` |
| `turnero` ★ | Turnero y portal | «Configuración» y lo delicado | **Turnos online** (`id="funciones"`: interruptor, Copiar link, «3 de 4 profesionales aparecen» con enlace a Profesionales) · **Portal del paciente** (`id="aviso"`: Aviso el día del turno; enlace a los plazos) | `general-panel` |
| `whatsapp` | WhatsApp | lo delicado + WhatsApp habilitado | Igual | `whatsapp-panel` |

**COBROS** (`cobros`) — «Qué se le cobra al paciente, cuándo, y por dónde entra la plata.»

| Clave | Rótulo | Quién | Contenido final | Chunk |
|---|---|---|---|---|
| `politica` ★ | Cancelaciones, seña y ausencias | «Configuración» y lo delicado | En el orden en que pasan: **Cancelar y cambiar turnos** (`id="plazos"`) · **Seña online** (`id="sena"`, solo con cobros online prendidos) · **Cargo por ausencia** (`id="cargo"`, con historial) · **Planes** (`id="planes"`: Cobro de planes — con cobros online —, Planes: seña y multa) · **Por profesional** (`id="por-profesional"`: resumen de quién tiene reglas propias, con enlace a su ficha) | `online-payments-panel` |
| `cobros-online` | Mercado Pago del consultorio | «Configuración» + delicado + cobros online prendidos | **Cuenta del consultorio** (conectar: solo el Titular) · «Usar la cuenta del consultorio para los profesionales sin Mercado Pago» · estado de cada profesional | `online-payments-panel` |

**EQUIPO** (`equipo`) — «Quién entra al consultorio y qué puede ver y hacer.»

| Clave | Rótulo | Quién | Contenido final | Chunk |
|---|---|---|---|---|
| `usuarios` | Usuarios y permisos | equipo legible + delicado | Equipo y acciones · Atiendo pacientes · Co-titular · Permisos · Invitar · Invitaciones · **«En el turnero: Aparece / No aparece»** con enlace a la ficha | `users-panel` |
| `acceso-hc` ★ | Acceso a la historia clínica | «Configuración» y lo delicado | **¿Quién ve los datos de cada paciente?** (`id="datos"`) · **Historia clínica de quien ya no atiende** (`id="custodia"`) | `general-panel` (+ `custody-transfer-card`, que ya existe) |

**SUSCRIPCIÓN** (`suscripcion`) — «Tu plan de Consultorio Online y cómo lo pagás.»

| Clave | Rótulo | Quién | Contenido final |
|---|---|---|---|
| `plan` | Plan y uso | «Planes y pagos», nunca el co-titular | Igual, **sin** la fila «Turnos online» (su hogar es `turnero`; queda el enlace) |
| `facturacion` | Facturación | ídem | Igual |

**DATOS** (`datos`) — «Lo archivado, los respaldos y la salida de tus datos.»

| Clave | Rótulo | Quién | Contenido final |
|---|---|---|---|
| `archivados` | Archivados | ve al menos un tipo | Igual |
| `exportar` | Respaldo y exportación | puede exportar, **o** atiende con Evoluciones | **Respaldo de tus fichas** (`id="respaldo"`, carpeta, este dispositivo; quien atiende) · **Exportar el consultorio** (quien puede exportar) · **Traer datos** (enlace a Importar pacientes; quien tiene «Configuración») |

**AYUDA** (`ayuda`, fija al pie) — «Hablar con nosotros y ver cuándo entró soporte.»

| Clave | Rótulo | Quién | Contenido final |
|---|---|---|---|
| `soporte` | Mensajes con soporte | todos (también el soporte) | Conversaciones · Nuevo mensaje. El enlace al centro de ayuda lo suma AYU |
| `accesos-soporte` ★ | Accesos de soporte | todo miembro (si la página pudo leerlos); nunca el soporte | Qué puede hacer soporte · Accesos · «Terminar» (lo delicado) |

Desaparecen: la pestaña «Mis fichas», la tarjeta «Funciones del consultorio» como tal (queda «Turnos online»), «Mi
vista de agenda» y la fila «Plan» de General.

### 2.3 Por rol (compu y celular)

Calculado con la matriz real de capacidades, módulos de Kinesiología CLINICA y todo prendido. La lista literal y en
orden está en el Anexo A.

| Perfil | Secciones que ve | Pestañas | Entra por (compu, sin `?tab=`) | Con todo apagado cae |
|---|---|---|---|---|
| **Titular que atiende** | las 7 + Ayuda | 26 | `general` | Mi Mercado Pago, Directorio, WhatsApp, Mercado Pago del consultorio |
| **Titular que no atiende** | las 7 + Ayuda (Mi cuenta sin Mi agenda ni Mi Mercado Pago) | 24 | `general` | Directorio, WhatsApp, Mercado Pago del consultorio |
| **Co-titular** | todas menos Suscripción | 24 | `general` | las 4 del Titular que atiende |
| **Profesional** | Mi cuenta (5) · Consultorio (Diagnósticos) · Datos (2) · Ayuda (2) | 10 | `mi-agenda` | Mi Mercado Pago |
| **Profesional con «Configuración»** | todas menos Suscripción | 24 | `general` | las 4 |
| **Secretaría** | Mi cuenta (Mi perfil, Seguridad, Avisos) · Datos (Archivados) · Ayuda | 6 | `mi-perfil` | nada |
| **Secretaría con «Configuración»** | + Consultorio (Sedes y salas, Diagnósticos) · Agenda y turnos (Horarios y reglas, Servicios, Obras sociales, Profesionales) | 12 | **`agenda`** | nada |
| **Admin** (sin delegaciones) | como la Secretaría | 6 | `mi-perfil` | nada |
| **Admin con «Configuración»** | todas menos Suscripción; sin Mi agenda, Mi Mercado Pago ni Respaldo | 21 | `general` | Directorio, WhatsApp, Mercado Pago del consultorio |
| **Facturación** (con o sin «Planes y pagos») | Mi cuenta (Mi perfil, Seguridad) · Ayuda | 4 | `mi-perfil` | nada |
| **Soporte** (no es miembro) | Consultorio · Agenda y turnos · Cobros · Equipo · Datos (Archivados) · Ayuda (Mensajes) | 17 | `general` | Directorio, WhatsApp, Mercado Pago del consultorio |

(Hasta SET-3 todos los miembros tienen una pestaña menos: `seguridad` todavía no existe.)

Cambios de «quién llega a qué», cada uno con su `why` en `MAP`:

1. **Todos los miembros ganan «Seguridad»** (SET-3, D-SET-14).
2. **Secretaría, Admin y el Titular que no atiende sin push ganan «Avisos»** con la tarjeta de la sala de espera
   (D-SET-11): la opción estaba en General, que la Secretaría sin «Configuración» no puede abrir; Martin la pidió «desde
   SU configuración» (§18.14).
3. **La Secretaría con «Configuración» deja de ver «Datos del consultorio»** (`general`): todo lo que queda ahí es
   delicado. Lo operativo que tenía se fue a «Horarios y reglas», que es su entrada nueva. Deja de leer «Algunas
   opciones las maneja el titular o el administrador» (`general-panel.tsx:200-203`).
4. **Quien atiende gana «Diagnósticos»** (su tarjeta «Diagnósticos propios») y **«Respaldo y exportación»** (su carpeta
   de respaldo): antes vivían en «Mis fichas». No gana nada que no tuviera.
5. **Todo miembro tiene «Accesos de soporte» como pestaña propia** (antes, una tarjeta dentro de «Soporte»).
6. **Con el push apagado, «Avisos» ya no se le cae al Titular que no atiende**: le queda la tarjeta de la sala.

**En el celular** (< 768) la misma lista de secciones y pestañas se ve como una pantalla de inicio agrupada (cada fila:
rótulo + una línea + flecha); tocar una fila entra a la pestaña y «‹ Configuración» vuelve. Un link con `?tab=` entra
directo a la pestaña. No hay `select`.

### 2.4 Un solo hogar por opción

`id` = el valor del marcador `data-set-home` (C-SET6). «Enlaces» = dónde queda `data-set-link` con el mismo id.

| id | Opción | Hogar (pestaña · ancla · archivo dueño) | Enlaces o estado de solo lectura desde |
|---|---|---|---|
| `matricula.persona` | Matrícula (tipo, número, provincia) | `mi-perfil#matricula` · `license-section.tsx` | Usuarios (la muestra al dar Co-titular, solo lectura) · Mi perfil público (propone «Usar la de Mi perfil») |
| `matricula.impresa` | Matrícula impresa en fichas y turnero | `mi-perfil#matricula` · `mi-perfil-panel.tsx` | — (salió de Mis fichas) |
| `firma` | Título y Firma | `mi-perfil#firma` · `mi-perfil-panel.tsx` | Mi perfil público (enlace) |
| `turnero.propio` | Aparece en el turnero online (yo) | `mi-agenda#turnero` · `mi-agenda-panel.tsx` | menú de cuenta de la barra superior · menú de la barra lateral · (para el Titular) su propia ficha en Profesionales muestra el mismo interruptor: es la ficha, no un duplicado (regla 3) |
| `turnero.profesional` | Aparece en el turnero online (otro) | `profesionales` › ficha › Turnero · `practitioner-panel.tsx` | Usuarios («En el turnero: Aparece / No aparece») · Turnero y portal («3 de 4 aparecen») |
| `turnero.consultorio` | Turnos online (interruptor del consultorio) | `turnero#funciones` · `general-panel.tsx` | Plan y uso (enlace) · Mercado Pago del consultorio y Seña online (aviso «el turnero está apagado», enlace) |
| `plazos` | Cancelar un turno · Cambiar día y horario | `politica#plazos` · `portal-settings-card.tsx` | Turnero y portal (enlace) · aviso del Inicio (`portal-windows-notice.tsx`) |
| `aviso-dia` | Aviso el día del turno | `turnero#aviso` · `portal-settings-card.tsx` | — |
| `sena` | Seña online del consultorio (4 opciones) | `politica#sena` · `online-payments-panel.tsx` | Mercado Pago del consultorio (enlace) |
| `cargo` | Cargo por ausencia del consultorio + historial | `politica#cargo` · `absence-fee-card.tsx` | — |
| `planes.cobro` | Cobro de planes | `politica#planes` · `plan-payment-mode-card.tsx` | — |
| `planes.regla` | Planes: seña y multa del consultorio | `politica#planes` · `plan-policy-card.tsx` | — |
| `politica.profesional` | Plazos, seña, cargo y regla del plan de un profesional | su ficha: `mi-agenda#cancelaciones` (propia) y `profesionales` › Cancelaciones y cobros (de otro) · `practitioner-policy-editor.tsx` | `politica#por-profesional` (resumen con enlace) |
| `servicios.profesional` · `horarios.profesional` | Servicios y precios · Horarios y excepciones de un profesional | su ficha (las dos puertas) | — |
| `servicios.consultorio` | Catálogo de servicios | `servicios` · `services-panel.tsx` | — |
| `paleta.app` | Paleta personal | panel Apariencia · `tweaks-panel.tsx` | entrada «Apariencia» de Mi cuenta |
| `paleta.publica` | Colores del sitio y del turnero | `sitio-web` · `site-panel.tsx` | — |
| `vista-semanal` | Tira de días, sábado, domingo | panel Apariencia | — (salió de General) |
| `avisos.sala` | Cuando llega un paciente mío · Cuando un profesional llama a un paciente | `avisos#sala` · `general-panel.tsx` (SET-1) → `avisos-panel.tsx` (2-A) | menú «Vista» de la agenda (estado con enlace) |
| `contacto` | Teléfono, WhatsApp, Email del consultorio | `general#contacto` · `clinic-contact-card.tsx` | Sitio web (resumen con enlace) |
| `descripcion` | Descripción pública | `sitio-web` · `site-panel.tsx` | Directorio (solo lectura con enlace) |
| `logo` | Logo del consultorio | `general#marca` · `general-panel.tsx` | Sitio web («Subilo en Datos del consultorio») |
| `hc.visibilidad` | ¿Quién ve los datos de cada paciente? | `acceso-hc#datos` · `general-panel.tsx` | — |
| `hc.custodia` | Historia clínica de quien ya no atiende | `acceso-hc#custodia` · `custody-transfer-card.tsx` | — |
| `diagnosticos.propios` | Diagnósticos propios | `diagnosticos#propios` · `fichas-panel.tsx` | — |
| `respaldo` | Carpeta de respaldo de fichas | `exportar#respaldo` · `fichas-panel.tsx` | — |
| `accesos-soporte` | Accesos de soporte | `accesos-soporte` · `support-access-panel.tsx` | — |
| `dos-pasos` | Verificación en dos pasos | `seguridad#dos-pasos` y `/cuenta/seguridad` (la misma pieza, `security-settings.tsx`) | los dos menús de cuenta |
| `password` · `email-acceso` · `sesiones` | Contraseña · Email de acceso · Otras sesiones | `seguridad#acceso` / `#sesiones` · `components/account/*-card.tsx` | — |

### 2.5 URL

- Forma: `/configuracion?tab=<clave>[#ancla]`. **Siempre con `tab`**, también para `general` (hoy se saca,
  `lib/path-hints.ts:196`): en el celular «sin `tab`» pasa a ser la lista, así que un refresh en `general` tiene que
  volver a `general`.
- Sin `tab`: compu → la inicial del rol (D-SET-25), sin tocar la URL; celular → la lista.
- `tab` desconocida o que el lector no ve → la inicial del rol (como hoy).
- Alias: Anexo B. Los que dependen del `#` los resuelve el cliente al montar; `mis-fichas` lo resuelve la página con
  un `redirect()`.
- `?mp=`, `?nuevo=` y `?tenant=` se conservan en los dos casos.

### 2.6 Path-hints y textos

- `CONFIG_TAB_LABEL` con los rótulos de §2.2: todo mail, error y aviso que nombra una pestaña sale de `PATH_HINTS`, así
  que se actualizan solos.
- Anclas (`SECTION_HINTS`): se quitan `general#funciones` y `soporte#accesos`; quedan las cinco de la ficha; se suman
  `turnero#funciones` («Turnos online, en Configuración»), `politica#plazos` («Plazos para cancelar o cambiar un turno»),
  `politica#por-profesional`, `avisos#sala` («Avisos de la sala de espera»), `mi-perfil#matricula`, `mi-perfil#firma`,
  `general#contacto`, `general#marca`, `exportar#respaldo`, `diagnosticos#propios`. Cada una con su archivo dueño en
  `[CF5-B1]`.
- Literales que nombran un lugar a mano (no pasan por `PATH_HINTS`), con su sesión dueña:
  `SITE_PANEL_COPY.noLogoLink` «Subilo en General» (`site-panel.tsx:90`, 2-S) · `ONLINE_PAYMENTS_COPY.turneroOff` y
  `BOOKING_POLICY_UI_COPY.depositAccountHint` (`lib/online-payments-copy.ts`, 2-C) · `USER_LICENSE_COPY.intro`
  («…se carga en Mis fichas», `lib/user-license-logic.ts`, 2-P) · `PORTAL_SETTINGS_COPY.intro`
  (`lib/portal-settings-logic.ts`, 2-C) · el texto de «Mi vista de agenda» (se va con la tarjeta, 1-D1) · el comentario
  y el copy de `AvisosMenuSection` («…en Configuración → General», 2-A) · `STEP_UP_SETUP_REQUIRED`
  (`step-up-modal.tsx:41`, no cambia: «Seguridad de la cuenta» sigue existiendo). El ratchet `cf5-path-separators`
  está en 0: ninguno puede llevar «→» ni «›».

---

## §3 Contratos de la barra, el registro y las mudanzas

Se copian literal en el prompt de la sesión dueña.

### C-SET1 — Registro único de pestañas (`lib/path-hints.ts`)

```ts
// Orden de la barra. `seguridad` entra en SET-3 (sesión 3-T), después de `mi-perfil`.
export const CONFIG_TAB_KEYS = [
  "mi-perfil", /* "seguridad", */ "avisos", "mi-agenda", "mercado-pago",
  "general", "sedes", "sitio-web", "directorio", "diagnosticos",
  "agenda", "servicios", "obras-sociales", "profesionales", "turnero", "whatsapp",
  "politica", "cobros-online",
  "usuarios", "acceso-hc",
  "plan", "facturacion",
  "archivados", "exportar",
  "soporte", "accesos-soporte",
] as const;

export type ConfigTabGroupId = "cuenta" | "consultorio" | "agenda-turnos" | "cobros" | "equipo" | "suscripcion" | "datos" | "ayuda";
export type ConfigTabGroup = { id: ConfigTabGroupId; label: string; hint: string; pinned?: true; tabs: readonly ConfigTabKey[] };
export const CONFIG_TAB_GROUPS: readonly ConfigTabGroup[];      // los 8 de §2.2, en ese orden; `ayuda` con `pinned`
export const CONFIG_TAB_DESC: Readonly<Record<ConfigTabKey, string>>; // una línea por pestaña (Anexo C)
export function configTabGroupOf(tab: ConfigTabKey): ConfigTabGroup;
```

Invariantes (test `[GA-SET-1A-1]`): (a) cada clave está en **exactamente un** grupo; (b) aplanar los grupos da
`CONFIG_TAB_KEYS` en el mismo orden; (c) hay rótulo y descripción para cada clave, sin «→» ni «›»; (d) `PATH_HINTS`
tiene un hint por clave con `within: "Configuración"`. `lib/path-hints.ts` sigue **puro** (sin React ni Next).

### C-SET2 — Alias: ningún link viejo se rompe

```ts
export type ConfigTabAlias = { from: string; fromHash?: string; to: ConfigTabKey; toHash?: string };
export const CONFIG_TAB_ALIASES: readonly ConfigTabAlias[];   // Anexo B, literal
/** `null` = no es un alias. Con `fromHash`, solo matchea si el hash coincide. Puro. */
export function resolveConfigTabAlias(tab: string | null | undefined, hash: string | null | undefined):
  { tab: ConfigTabKey; hash: string | null } | null;
```

1. **Servidor** (`app/(app)/configuracion/page.tsx`): si `resolveConfigTabAlias(rawTab, null)` devuelve algo, hace
   `redirect()` a `configTabHref(to, toHash)` **conservando** `tenant`, `mp` y `nuevo`. Hoy solo aplica a `mis-fichas`.
2. **Cliente** (`configuracion-client.tsx`): al montar, antes del primer pintado (`useLayoutEffect`), evalúa
   `resolveConfigTabAlias(tabDeLaURL, location.hash)`. Si hay alias y el lector ve el destino, cambia de pestaña con
   `setTab(to, toHash)` (que ya reemplaza la URL y baja al ancla). Si no ve el destino, se queda en su inicial.
3. Un alias **nunca** abre una pestaña que `visibleConfigTabs` no trae.
4. `configTabTarget(href)` aplica el alias: un `PathHintLink` viejo dentro de Configuración cambia a la pestaña nueva.
5. Los emisores (mails, campana, avisos) se actualizan a la clave nueva en la misma sesión que mueve el contenido, pero
   **el alias no se borra**: hay mails enviados y filas de `Notification` guardadas.

Tests: `[GA-SET-1A-2]` (tabla pura, una fila por alias, más «con otro hash no matchea»), `[GA-SET-1C-3]` (render: entra
con la URL vieja y queda en la nueva), `[GA-SET-E2E-4]` (las cuatro URL viejas, por rol).

### C-SET3 — Quién ve cada pestaña (`components/configuracion/controls.tsx`)

`TabDef.visible` pasa a recibir los módulos: `visible: (a: ConfigTabAccess, modules: ReadonlySet<TenantModule>) => boolean`
(se va el campo `module`). `ConfigTabAccess` suma **una** clave: `supportAccess?: boolean` (la arma el cliente:
`props.supportSessions !== null`). Las anclas de `cf6d-feature-map` se actualizan con ella.

| Clave | `visible` |
|---|---|
| `mi-perfil` | `!!a.miPerfil` |
| `seguridad` (SET-3) | `!!a.miPerfil` (mismo gate: todo miembro; nunca el soporte) |
| `avisos` | `!!a.avisos` (el gate cambia en el loader, abajo) |
| `mi-agenda` | `!!a.miAgenda` |
| `mercado-pago` | `!!a.myMp` |
| `general` | `a.tenantAdmin && !!a.sensitive` |
| `sedes` · `agenda` · `servicios` · `obras-sociales` · `profesionales` | `a.tenantAdmin` |
| `sitio-web` | `!!a.sensitive` |
| `directorio` | `a.tenantAdmin && !!a.sensitive && !!a.directory` |
| `diagnosticos` | `(a.tenantAdmin && modules.has("diagnostico")) \|\| (!!a.fichas && modules.has("evoluciones"))` |
| `turnero` · `politica` · `acceso-hc` | `a.tenantAdmin && !!a.sensitive` |
| `whatsapp` | `!!a.sensitive && !!a.whatsapp` |
| `cobros-online` | `!!a.sensitive && !!a.onlinePayments` |
| `usuarios` | `a.team && !!a.sensitive` |
| `plan` · `facturacion` | `a.billing && !a.coOwner` |
| `archivados` | `!!a.archives` |
| `exportar` | `a.canExport \|\| !!a.coOwner \|\| (!!a.fichas && modules.has("evoluciones"))` |
| `soporte` | `true` |
| `accesos-soporte` | `!!a.supportAccess` |

**Inicial** (`initialConfigTab(raw, visible)`): la de `raw` (después del alias) si es visible; si no, la primera
visible de `["general", "mi-agenda", "agenda"]`; si no, `visible[0]`; si no hay ninguna, `"soporte"`.

**Gate de «Avisos»** (`lib/configuracion-page-loader.ts`, `gatesFor`):

```ts
const operatesAll = !actor.support && !!actor.membership && caps.has("agenda.operateAll");
avisos: clinicalSelf || (patientOwner && webPushVapid() !== null) || operatesAll,
```

`avisosViewOf` para quien entra **solo** por `operatesAll` (no atiende y no es Titular / co-titular con push) devuelve
`events: []`, `onlineBooking: null`, `vapidPublicKey: null` y las preferencias por defecto **sin leer nada** (0
sentencias nuevas: `pf2-config-budget` no se mueve). El panel muestra «Dispositivos» y «Avisos en tus dispositivos»
solo con `events.length > 0` y (si no atiende) `pushConfigured`. `[CF4-PNU2]` de `pf2-config-budget.test.ts` cambia:
la Secretaría y el Admin dejan de recibir `null`.

Las **actions no cambian sus permisos**: esto es qué se ve; cada action sigue exigiendo lo suyo.

### C-SET4 — Mapa por rol

`tests/unit/cf6d-feature-map.test.ts` es el contrato. `MAP` queda como el **Anexo A** (literal). Reglas:

1. Lo edita **solo** la sesión que cambia quién llega a qué: 1-A (pestañas), 2-M (menús) y 3-T (`seguridad` y el
   destino de «Seguridad de la cuenta»). Cada fila cambiada lleva en su `why` la decisión («SET-1, D-SET-11: …»).
2. El bloque «todo apagado» pasa a: `OFF_TABS = ["cobros-online", "whatsapp", "directorio", "mercado-pago"]` y **se
   quita** la excepción de «Avisos» (ya no se le cae a nadie que la tenía).
3. Se suma el caso «`initialConfigTab` por rol» con D-SET-25 y el caso «toda pestaña pertenece a un grupo».
4. `gatesFor` se sigue compilando desde la fuente; `GATE_DEPS` no cambia (usa `caps`, que ya recibe).
5. **H-AYU-1:** los datos (`PROFILES`, `MAP` y las listas del Anexo A) pasan a `tests/helpers/feature-map.ts`, que
   importan este test y el de la ayuda. Solo datos, sin cambio de comportamiento; lo hace 1-A en la misma edición.

### C-SET5 — La barra (`components/configuracion/config-nav.tsx`)

Reemplaza a `TabsBar`. Marcado (lo que afirman los tests; los selectores son contrato):

```
<nav aria-label="Secciones de Configuración" data-config-nav>
  <div data-config-group="cuenta" data-open="1|0" data-current="1|0">
    <button type="button" aria-expanded="true|false" aria-controls="cfg-g-cuenta">Mi cuenta <span>5</span></button>
    <ul id="cfg-g-cuenta">
      <li><button type="button" data-config-tab="mi-perfil" aria-current="page">Mi perfil</button></li>
      …
      <li><button type="button" data-config-launcher="apariencia">Apariencia</button></li>
    </ul>
  </div>
  …
  <hr />            <!-- antes del grupo `ayuda` -->
</nav>
```

1. **No es un `tablist`**: es navegación. La pestaña activa lleva `aria-current="page"`; ningún `role="tab"` ni
   `aria-selected` en la barra (las sub-pestañas de Profesionales siguen siendo su propio `tablist`).
2. Un grupo sin pestañas visibles no se dibuja. El grupo de la pestaña activa arranca abierto; los demás, cerrados, con
   el conteo. Abrir uno no cierra los otros. El estado de abierto es de memoria (no se guarda).
3. **Compu (≥ 768):** dos columnas, barra de 268 px (220 con `@media (--k-tablet-down)`), pegada arriba con scroll
   propio; contenido con ancho máximo de 880 px.
4. **Celular (< 768), solo CSS** (sin `matchMedia`, ratchet `mb2-tier-ratchets`): el contenedor lleva
   `data-view="home" | "tab"`. En `home` se ve la lista (filas de 56 px: rótulo, descripción de `CONFIG_TAB_DESC`,
   flecha) y no el panel; en `tab`, el panel y arriba `<button data-config-back>‹ Configuración</button>`. En compu
   `data-view` no cambia nada. Valor inicial: `tab` si la URL trae `?tab=`, si no `home`.
5. Encabezado de cada pestaña (lo pinta el cliente, no cada panel): miga «Configuración › <Sección>», `<h2>` con el
   rótulo y la descripción.
6. «Apariencia» abre el panel (`useTweaks().set("minimised", false)`); no cambia de pestaña ni la URL.
7. Precarga del chunk en hover y foco (`onPreload`, C-PF2), igual que hoy.
8. El dirty-guard corre igual al cambiar de pestaña y al tocar «‹ Configuración»; el nombre sale de `CONFIG_TAB_LABEL`
   (se van los literales de `configuracion-client.tsx:335-349`).
9. Foco: `ACTIVE_CONFIG_TAB_SELECTORS` pasa a `['[data-config-tab][aria-current="page"]', '[data-config-back]']`.
10. Áreas de toque ≥ 44 px bajo 768 (regla de `.page` que ya existe). Con movimiento reducido, sin transición.
11. Toda acción nueva usa las primitivas de carga; `ga-load-ratchets` no sube.

### C-SET6 — «Un solo hogar», como test

- El control que **cambia** una opción de §2.4 lleva `data-set-home="<id>"` en su contenedor. Cada id aparece
  **exactamente una vez** en `components/**` (fuente, sin comentarios).
- Un enlace o estado de solo lectura que la nombra desde otro lado lleva `data-set-link="<id>"` y **no** contiene
  `<Switch`, `<input`, `<select` ni `role="switch"` propios de esa opción.
- Helper `tests/helpers/single-home.ts` (lo crea 1-A): `homesOf(id): string[]` y `linksOf(id): string[]` (archivo:línea).
  Cada sesión de SET-2 afirma lo suyo en su test (`expect(homesOf("contacto")).toEqual(["components/configuracion/panels/clinic-contact-card.tsx:…"])`),
  primero como `it.fails`.
- Excepción escrita: `turnero.propio` y `turnero.profesional` comparten componente (`PublicBookingSwitch`); el marcador
  va en el contenedor de cada panel, no en el componente.

### C-SET7 — La ficha del profesional, igual por las dos puertas

- Nombres y orden de lo común: **Servicios · Horarios · Excepciones · Turnero · Cancelaciones y cobros**. En
  Profesionales siguen después **Coberturas · Especialidades · Reparto**.
- En Profesionales las sub-pestañas pasan a ese orden y se suman **Turnero** (lo que hoy está suelto arriba de las
  sub-pestañas: interruptor, link, anticipación, intervalos, «servicios distintos a la vez», tope) y **Cancelaciones y
  cobros** (el mismo `PractitionerPolicySection` de Mi agenda, para el profesional elegido; solo con lo delicado).
  `subTabFromHash` sigue aceptando `#horarios`, `#excepciones`, `#servicios` y suma `#turnero`, `#cancelaciones`.
- En Mi agenda: un índice arriba (enlaces a `#servicios`, `#horarios`, `#excepciones`, `#turnero`, `#cancelaciones`) y
  se quitan las dos líneas del pie (`mi-agenda-panel.tsx:261-264`): «Avisos» y «Mi perfil» ahora son vecinas.
- La tarjeta «Por profesional» de la política deja de editar: pasa a **resumen** (quién tiene reglas propias) con un
  enlace por fila a `profesionales#cancelaciones` de esa persona. Las actions y sus permisos (`tenant.sensitive`) no
  cambian.
- El dato es el mismo por las dos puertas (misma fila, mismas actions): un test de integración afirma que lo guardado
  por una se lee por la otra.

### C-SET8 — Contacto del consultorio (escritura de datos: test primero)

Archivo nuevo `lib/clinic-contact.ts` (`"use server"`, solo funciones async) + la tarjeta
`components/configuracion/panels/clinic-contact-card.tsx`.

```ts
export async function getClinicContact(): Promise<ActionResult<{ phone: string | null; whatsapp: string | null; publicEmail: string | null; updatedAt: string }>>;
export async function updateClinicContact(
  input: { phone: string; whatsapp: string; publicEmail: string },
  expectedUpdatedAt: string
): Promise<ActionResult<{ updatedAt: string; changed: ("phone" | "whatsapp" | "publicEmail")[] }>>;
```

1. Gate `tenant.sensitive` (el mismo de Sitio web). Soporte: lo mismo que `updateTenantBasics` (alta en
   `SUPPORT_WRITABLE_ACTIONS` con el nombre `lib/clinic-contact.ts#updateClinicContact`; el guard estático lo exige).
2. Zod: **los mismos** validadores de hoy (`lib/clinic-site-settings-schemas.ts`: teléfono fijo o celular argentino,
   WhatsApp celular a E.164, email ≤ 120 en minúsculas), exportados de ahí; no se duplican.
3. Escritura por `updateTenantProfileInTx` (`lib/tenant-profile-internal.ts`, `where: { id: tenantId }`, `FOR UPDATE`,
   CAS con `expectedUpdatedAt`) dentro de `runWithRls`. Vencido → el copy de «cambió en otra sesión».
4. Audit en la misma transacción: `tenant.contact.update`, payload **solo las claves** que cambiaron.
5. Después del commit y solo si cambió algo: las mismas revalidaciones que hoy hace Sitio web para el contacto
   (`CLINIC_SITES_TAG`, `tags.directory()`, `/<slug>`, `/c/<slug>/booking`, `/configuracion`).
6. `updateSiteSettings` **deja de escribir** el contacto (y de exigirlo en su input); `getSiteSettings` lo sigue
   devolviendo para el resumen.
7. `withReadOnlyResult` como toda action de Configuración.

Tests de integración con los dos roles: `[GA-SET-2S-1]` guarda y se lee desde Sitio web, el turnero y el portal;
`[-2]` CAS vencido no escribe; `[-3]` Secretaría con «Configuración» → rechazada; `[-4]` otro consultorio no se toca
(`where` a mano); `[-5]` `updateSiteSettings` ya no cambia el contacto aunque se lo manden.

### C-SET9 — Plazos y «Aviso el día del turno» en dos tarjetas, un solo guardado en el server

`PortalSettingsCard` recibe `part: "plazos" | "aviso"` (default = las dos, para no romper a quien no lo pase).
`savePortalSettings` no cambia: cada tarjeta manda **lo guardado** (props) de los campos que no muestra y su borrador
de los que sí. `[GA-SET-1D1-4]`: guardar el aviso no cambia los plazos y al revés; `[-5]` (integración): dos guardados
seguidos desde tarjetas distintas dejan los tres valores correctos.

### C-SET10 — Bundle y carga

1. **Cero `dynamic(` nuevos en SET-1 y SET-2.** Las pestañas nuevas se montan desde chunks que ya existen, con el
   patrón de `MercadoPagoTab` (un `dynamic`, una prop que elige): `general`, `agenda`, `turnero` y `acceso-hc` desde
   `general-panel` (`view`); `politica`, `cobros-online` y `mercado-pago` desde `online-payments-panel` (`tab`);
   `accesos-soporte` desde `support-access-panel` (ya es `dynamic`); `diagnosticos#propios`, `exportar#respaldo` y
   `mi-perfil#firma` desde `fichas-panel` (`view`). El `dynamic` de la pestaña «Mis fichas» se reusa para esas vistas.
2. SET-3 suma **uno** (`security-panel`).
3. Presupuesto: D-SET-24. Lo mide el orquestador en el build aislado (`npm run perf:bundle`) al cerrar SET-1, SET-2b y
   SET-3; si `/agenda` sube más de 0,1 kB, se frena.
4. Constantes de href que usa el shell (first load de todo el equipo): módulos sin imports
   (`components/layout/my-profile-href.ts`), con un test que las ata a `configTabHref`.
5. **LOAD:** cada sesión de SET-2 deja **sus** archivos en cero (`tests/unit/ga-load-set-<sesión>-zero.test.ts` con
   `loadOffenders(loadScanFiles([...]))`). El integrador regraba el baseline: al cerrar SET-2b,
   `actionWithoutBusy` ≤ 59 (74 − 15) y `rawRouterNav` ≤ 10; al cerrar SET-3, `actionWithoutBusy` ≤ 58.

---

## §4 Seguridad de la cuenta

Con el rigor de IAM (ARCHITECTURE «Identidad y acceso», ADR-007, ADR-017; SECURITY §11, §18, §20). Esfuerzo **alto**.

### 4.1 Principios que se heredan (no se rediscuten)

1. **La app manda todos los mails; Supabase solo emite tokens** (ADR-007). No se usan `auth.updateUser({ email })`,
   `reauthenticate()` ni ninguna plantilla de Supabase.
2. **`auth.admin.*` vive solo en el puerto** `lib/identity/auth-admin.ts` (C-IAM3); nunca tira; errores con código
   cerrado; el texto crudo de GoTrue no llega a la pantalla ni lleva emails al log.
3. **Sin oráculo de cuentas** (SECURITY §18): la respuesta no revela si un email ya tiene cuenta.
4. **Los flujos de autenticación validan la sesión contra GoTrue** (`getStrictSessionUser`), no con el JWT local
   (SECURITY §11.1): una sesión cerrada en otro lado no puede pedir nada.
5. **Staff ≠ paciente** (AUDIT §5.22): un email que usa el portal no puede ser el de un miembro del equipo.
6. **Solo un módulo escribe cada cosa**: los eventos `account.*` y el email del perfil los escribe
   `lib/account-security-internal.ts`.

### 4.2 Amenazas que cubre el diseño

| # | Amenaza | Cómo se corta |
|---|---|---|
| T1 | Sesión robada (PC compartida, cookie filtrada), sin la contraseña | Cambiar contraseña o email pide la **contraseña actual** (C-SET12); con 2FA, además código fresco (C-SET13) |
| T2 | Contraseña filtrada: el atacante inicia sesión | Con 2FA no entra. Sin 2FA puede cambiar la clave, pero el dueño recibe el **mail de aviso** con el camino de recuperación; el email no cambia sin el link al buzón nuevo, y el buzón viejo recibe dos avisos (pedido y cambio) |
| T3 | El link de confirmación llega a un buzón ajeno (error de tipeo o a propósito) | Confirmar exige **la sesión de la cuenta** (C-SET17): el link solo no alcanza. Tope de 3 pedidos por hora por buzón destino |
| T4 | Un escáner de correo abre el link | El GET no cambia nada; el cambio es un POST con sesión |
| T5 | Enumerar cuentas preguntando «¿este email está libre?» | Respuesta y tiempos iguales esté libre o no (C-SET15.6) |
| T6 | Tomar una cuenta agregándole un email propio y recuperando la clave | Mismo corte que T1; además todas las sesiones se cierran al cambiar y los dos buzones se enteran |
| T7 | Auth y perfil con emails distintos por una falla a mitad | Orden fijo + compensación (C-SET17.9); detector y reparación de Plataforma ya existen |
| T8 | Token de acceso robado que sigue valiendo después de cerrar sesiones | Las acciones de este módulo validan contra GoTrue (no sirve para cambiar nada). Leer con ese token sigue siendo posible hasta su vencimiento (≤ 1 h): riesgo aceptado desde PF-0b, se dice en pantalla y queda la mejora en §10 P2 |
| T9 | La pausa de 2FA del superadmin (`SUPERADMIN_2FA_BYPASS`) usada para cambiar credenciales | La pausa **no aplica** a este módulo (`allowBypass: false`, mismo criterio que HF-3) |
| T10 | Fuerza bruta de la contraseña actual desde una sesión | Tope por IP y por usuario contado **antes** de verificar |

### C-SET11 — Superficie y dueños

| Archivo | Qué es |
|---|---|
| `lib/account-security.ts` (`"use server"`, solo async) | `getAccountSecurityOverview` · `changeOwnPassword` · `sendOwnPasswordSetupLink` · `requestOwnEmailChange` · `cancelOwnEmailChange` · `confirmOwnEmailChange` · `signOutOtherSessions` |
| `lib/account-security-internal.ts` (`server-only`) | El núcleo: token del cambio de email, libro de pedidos, escritura de eventos, orden de escritura Auth → perfil y su compensación |
| `lib/account-security-types.ts` | Tipos, constantes (`EMAIL_CHANGE_TTL_S = 3600`) y copy |
| `lib/identity/password-check.ts` (`server-only`) | `verifyCurrentPassword` (C-SET12) |
| `lib/identity/auth-admin.ts` | `updateUserById` acepta `email`; `AuthUserLite.providers: string[]` |
| `lib/two-factor-step-up.ts` | `requireStepUpIfEnrolled` (C-SET13) |
| `lib/email/templates-account.ts`, `lib/email/types.ts` | Los mails de C-SET20 |
| `lib/auth.ts` | `updatePasswordWithRecoverySession` pasa por el mismo núcleo (C-SET14.9) |

Ninguna usa `getActor`: tienen que andar para un superadmin sin consultorio y no dependen del consultorio activo.
**Sesión de toda action** = `resolveTwoFactorSession()` (`lib/two-factor-step-up.ts:104`: GoTrue valida el token, perfil
no deshabilitado, `session_id` legible) y además: `state !== "required"` (la 2FA pendiente no cambia credenciales) y
perfil sin `archivedAt`. Si falla: `{ ok: false, error: "Tu sesión venció. Volvé a entrar." }`, sin más detalle.

**Orden fijo de cada action:** sesión → zod → rate limit → step-up (C-SET13) → contraseña actual (C-SET12) → efecto →
evento → mail. El mail y el evento van **después** del efecto y nunca lo deshacen.

### C-SET12 — La contraseña actual se verifica sin tocar la sesión

```ts
export type PasswordCheck = "ok" | "wrong" | "rate_limited" | "unavailable";
export async function verifyCurrentPassword(email: string, password: string): Promise<PasswordCheck>;
```

1. Usa un cliente de supabase-js **propio**, con la anon key y `{ persistSession: false, autoRefreshToken: false,
   detectSessionInUrl: false }`. **Nunca** `getSupabaseServerClient()` (ese escribe las cookies de la sesión).
2. `signInWithPassword` → si entra, cierra **esa** sesión descartable con `signOut({ scope: "local" })` y devuelve
   `"ok"`. Credenciales inválidas → `"wrong"`. 429 → `"rate_limited"`. Cualquier otra cosa → `"unavailable"` (log con
   el código, sin email).
3. **Invariante** (`[GA-SET-3K-1]`): después de llamarla, la respuesta no escribe ninguna cookie `sb-*`, el
   `session_id` de la sesión es el mismo y `kine_2fa` / `kine_stepup` siguen valiendo.
4. `lib/auth.ts:393` deja de usar el cliente de cookies y pasa a esta función (arregla el hallazgo 0.5).
5. Guard estático (`[GA-SET-3K-2]`): `signInWithPassword(` aparece solo en el login (`app/api/auth/sign-in/route.ts`), en
   la activación de una invitación (`app/invite/[token]/activate-action.ts`) y en `lib/identity/password-check.ts`.

### C-SET13 — Código fresco si la persona tiene 2FA

```ts
/** Como `requireStepUp`, pero sin método de 2FA PASA (no exige activarla). La pausa del superadmin no aplica. */
export async function requireStepUpIfEnrolled(actor: { userId: string }): Promise<void>;
```

- Con algún método y sin `kine_stepup` fresco de **esta** sesión → `StepUpRequiredError` (el mismo digest:
  `useStepUpAction` pide el código y reintenta una vez).
- Sin métodos → sigue: tener 2FA no es requisito para cambiar la propia clave o el email.
- Se llama **antes** de verificar la contraseña: un pedido que igual va a pedir código no gasta intentos de clave.

### C-SET14 — Cambiar la contraseña

`changeOwnPassword({ currentPassword, newPassword }): Promise<ActionResult<{ sessionKept: boolean; othersClosed: boolean }>>`

1. Sesión (C-SET11).
2. Zod: `currentPassword` 1..200; `newPassword` = `NewPassword` de `lib/validation.ts` (8..72, una letra y un
   número). Si son iguales: «La contraseña nueva tiene que ser distinta de la actual.»
3. Rate limit (`rateLimitAll`): `pwchange:ip:<ip>` 10 cada 10 min · `pwchange:user:<userId>` 5 cada 10 min.
4. `requireStepUpIfEnrolled`.
5. `verifyCurrentPassword(emailDeLaSesión, currentPassword)`: `"wrong"` → `{ ok: false, error: "La contraseña actual
   no es correcta.", fieldErrors: { currentPassword: ["Incorrecta"] } }`; `"rate_limited"` / `"unavailable"` → error
   genérico.
6. Escritura: `supabase.auth.updateUser({ password })` con el cliente de la sesión. Si GoTrue responde
   `insufficient_aal` (cuenta con app de autenticación y sesión que pasó la 2FA por email, [S28]), se escribe por el
   puerto: `authAdmin().updateUserById(userId, { password })`; ese camino cierra todas las sesiones → `sessionKept:
   false` y la pantalla lleva a `/login?reason=password_changed` («Cambiaste tu contraseña. Entrá de nuevo.»)
7. Otras sesiones (si `sessionKept`): `supabase.auth.signOut({ scope: "others" })` [S23]. Si falla: `othersClosed:
   false`, `logger.warn("account.password.others_not_closed")` y la pantalla lo dice y ofrece el botón de C-SET19.
8. Evento `account.password_changed` con `{ via: "session", othersClosed }`. Mail `password_changed` al email de la
   cuenta (C-SET20). Si el evento o el mail fallan: `logger.error`, la action devuelve `ok` igual (la clave ya cambió).
9. **`updatePasswordWithRecoverySession`** (link de «Olvidé mi contraseña» y `/reset`): mismos pasos 7 y 8 con
   `via: "recovery"` o `"reset_form"`; en modo «change» usa C-SET12 y C-SET13. El modo recovery sigue sin pedir la
   actual (la prueba es el link, cookie `ks_recovery`).
10. La contraseña nunca va a un log, a un evento ni al resultado; el formulario la borra al terminar.

`sendOwnPasswordSetupLink()`: para quien entra con Google o Facebook y nunca creó una clave (D-SET-17). Sesión; rate
limit `pwsetup:user:<userId>` 3 por hora; `issueAccessLink({ email: elDeLaSesión, kind: "recovery", next: "/reset" })`
+ el mail `password_reset` de siempre. No recibe ningún email del cliente.

### C-SET15 — Pedir el cambio de email

`requestOwnEmailChange({ newEmail, currentPassword }): Promise<ActionResult<{ sentTo: string; expiresInS: number }>>`

1. Sesión (C-SET11). Cuenta con identidad de Google o Facebook (`providers` con algo distinto de `"email"`) → error
   fijo «Entrás con Google: tu email de acceso es el de esa cuenta.» (D-SET-17; es información de la propia cuenta, no
   un oráculo).
2. Zod: email en minúsculas, ≤ 120 (`normalizeEmail`). Igual al actual (`sameEmail`) → «Ese ya es tu email.»
3. Rate limit: `emailchange:ip:<ip>` 10 cada 10 min · `emailchange:user:<userId>` 3 por hora ·
   `emailchange:to:<hashKeyPart(newEmail)>` 3 por hora (cuida el buzón de un tercero).
4. `requireStepUpIfEnrolled`.
5. `verifyCurrentPassword`: obligatoria. `"wrong"` → mismo error que C-SET14.5.
6. **¿Está libre?** Se considera tomado si: otro `UserProfile` lo tiene (`emailEqualsFilter` + `sameEmail`), o
   `authAdmin().findUserByEmail` encuentra una cuenta, o es el email de un paciente con portal (`Patient.email` con
   `userId`, la regla de `isPortalPatientEmail`). **La respuesta es la misma en los dos casos:**
   - *Libre:* se arma el token (C-SET16), evento `account.email_change_requested`, mail `email_change_confirm` al
     **nuevo** y mail `email_change_requested` al **actual**.
   - *Tomado:* evento `account.email_change_requested` con `b: 1` (bloqueado), mail `email_change_blocked` al buzón
     pedido («Alguien quiso usar este email como acceso de otra cuenta. No cambió nada.») y el mismo mail
     `email_change_requested` al actual. No se arma token.
7. Respuesta: `{ ok: true, data: { sentTo: maskEmail(newEmail), expiresInS: 3600 } }`. La pantalla muestra «Te mandamos
   un link a j***@dominio. Vence en una hora.» y el pedido como pendiente, **también en el caso tomado**.
8. Un pedido nuevo reemplaza al anterior (C-SET18): el link viejo deja de servir.

`cancelOwnEmailChange()`: sesión; si hay un pedido vivo, evento `account.email_change_cancelled`. Idempotente.

### C-SET16 — El token del cambio de email

- Forma: `v1.<payload>.<firma>`, las tres partes en base64url. `payload` = JSON
  `{ "u": userId, "f": sha256hex(emailActualNormalizado).slice(0, 32), "t": emailNuevoNormalizado, "n": nonce, "x": expEpochS }`,
  con `n` = 16 bytes al azar y `x` = ahora + `EMAIL_CHANGE_TTL_S`.
- Firma: HMAC-SHA256 de `v1.<payload>` con la clave `HMAC-SHA256(SUPABASE_SERVICE_ROLE_KEY, "kinesoft:email-change:v1")`
  (mismo patrón que `lib/recovery-cookie.ts`; sin service key, clave al azar por proceso). Comparación con
  `timingSafeEqual`.
- Link: `${NEXT_PUBLIC_APP_URL}/cuenta/email/confirmar?t=<token>`. Largo máximo aceptado: 1.024 caracteres.
- El token **no se guarda ni se loguea**: `EmailLog` deja solo el host del link (regla vigente), el evento guarda el
  `nonce` (que sin la firma no sirve) y el email enmascarado.
- `f` ata el token al email que la cuenta tenía al pedirlo: después de un cambio, cualquier token anterior muere solo.

### C-SET17 — Confirmar el cambio

**Página** `app/cuenta/email/confirmar/page.tsx` (cuelga del layout de `/cuenta`: proveedores, corte por inactividad;
`/cuenta` ya está en el disallow de `robots`). `metadata.referrer = "no-referrer"`.

- Sin sesión → `/login?next=<esta URL>` (por `safeNext`; el token entra en el tope de 2.048). Con la 2FA pendiente →
  `/verificar-acceso?next=…`.
- El GET **solo valida y muestra**: firma, vencimiento, que `u` sea el usuario de la sesión y que el pedido siga vivo.
  Si algo falla, un único mensaje: «El link venció o ya se usó. Pedí el cambio de nuevo desde Seguridad.»
- Si es válido: «Vas a cambiar tu email de acceso de **j\*\*\*@viejo** a **nuevo@dominio**.» + **[Confirmar el
  cambio]** + «Cancelar». Nada cambia hasta el clic.

**Action** `confirmOwnEmailChange({ token }): Promise<ActionResult<{ redirectTo: string }>>`

1. Sesión (C-SET11). El usuario de la sesión tiene que ser `u`.
2. Rate limit: `emailconfirm:user:<userId>` 10 cada 10 min · `emailconfirm:ip:<ip>` 20 cada 10 min.
3. Firma y vencimiento (C-SET16).
4. `requireStepUpIfEnrolled` (segunda prueba en el momento del cambio: puede ser otro dispositivo que el del pedido).
5. Libro (C-SET18): el último evento del usuario tiene que ser `requested` con el mismo `n` y sin `b`.
6. CAS: `sha256hex(emailActualDeGoTrue).slice(0, 32) === f`.
7. Se vuelve a chequear que el email nuevo esté libre (como C-SET15.6). Si ya no → evento
   `account.email_change_failed { n, reason: "taken" }` y el mensaje único de arriba.
8. **Auth primero:** `authAdmin().updateUserById(u, { email: t, emailConfirm: true })` [S20]. `email_exists` [S21] →
   como el paso 7.
9. **Perfil después**, en una transacción de `prismaService`: `SELECT … FOR UPDATE` de la fila, `UPDATE "UserProfile"
   SET email = t` (solo si el actual es el viejo) y evento `account.email_changed { n, from, to }` (enmascarados).
   Si choca con el único (`P2002`) o falla: **compensación** `updateUserById(u, { email: viejo, emailConfirm: true })`,
   `logger.error("account.email_change.compensated")` y el mensaje único. Si la compensación también falla:
   `logger.error("account.email_change.out_of_sync", { userId })`; lo levanta el detector de «emails distintos» de
   Plataforma y lo arregla `repairSyncProfileEmail`.
10. **Todas las sesiones se cierran**: `authAdmin().signOut(accessTokenDeEstaSesión, "global")` (patrón BC4 ZA-5), se
    borran las cookies propias (`sb-*`, `kine_tenant`, `kine_2fa`, `kine_stepup`, la de inactividad) y `redirectTo =
    "/login?reason=email_changed"` («Listo. Entrá con tu email nuevo.»). `reason` es el parámetro que el login ya lee
    (`app/(auth)/login/page.tsx:42`, hoy solo `idle`); se suman dos valores a su lista cerrada, sin texto reflejado.
11. Mails `email_changed` a los dos buzones (al viejo: «Si no fuiste vos, escribinos»; al nuevo: «Este es tu email de
    acceso»).
12. No se tocan: membresías, consultorios, fichas de profesional, 2FA (los códigos por email pasan a llegar al buzón
    nuevo), invitaciones pendientes (D-SET-19).

El uso es único por construcción: después del paso 9, `f` ya no coincide y el último evento del libro no es `requested`.

### C-SET18 — Libro de pedidos sin tabla nueva

Clases nuevas de `UserSecurityEventKind` (la columna es `String`; el CHECK de M8 pide 1..80 caracteres):
`account.password_changed`, `account.email_change_requested`, `account.email_change_cancelled`,
`account.email_change_failed`, `account.email_changed`, `account.sessions_revoked`.

- **Pedido vivo** = el último evento del usuario entre las cuatro clases `account.email_change*` / `account.email_changed`
  es `requested`, con `x` en el futuro. Una lectura (`take: 1`, índice `(userId, createdAt)`).
- Payload: `{ n, to, x, b? }` con `to` **enmascarado** (`maskEmail`). Nunca el email entero, el token ni la contraseña.
- Los escribe solo `lib/account-security-internal.ts` con `recordUserSecurityEventInTx`.
- «Cambios de seguridad» de la pantalla (`loadTwoFactorOverview`) suma estas clases con su rótulo en castellano
  («Cambiaste tu contraseña», «Pediste cambiar tu email», «Cambió tu email de acceso», «Cerraste las otras sesiones»).

### C-SET19 — Sesiones

- `signOutOtherSessions()`: sesión (C-SET11) → `supabase.auth.signOut({ scope: "others" })` [S23] → evento
  `account.sessions_revoked { scope: "others" }`. Chequea el `{ error }` (supabase-js no tira). Rate limit
  `sessions:user:<userId>` 5 cada 10 min.
- Después de cambiar la contraseña: las otras (C-SET14.7). Después de cambiar el email: todas (C-SET17.10).
- **Lo que se dice en pantalla:** «Cerramos tu sesión en los otros dispositivos. En uno que esté en uso puede tardar
  hasta una hora.» Es la ventana de PF-0b (SECURITY §11.1), no se esconde.
- Cerrar sesión común (`/api/auth/sign-out`) no cambia.

### C-SET20 — Mails

Todos por `sendEmail` (nunca tira), con `import "@/lib/email/log"`, `tenantId: null`, `entity: "UserProfile"`,
`entityId: userId`. Sin datos de pacientes ni de ningún consultorio. Texto en el Anexo C.

| `EmailKind` nuevo | A quién | Cuándo |
|---|---|---|
| `password_changed` | email de la cuenta | cambió la contraseña (por la pantalla o por el link de recuperación) |
| `email_change_confirm` | email **nuevo** | pedido aceptado (lleva el link) |
| `email_change_requested` | email **actual** | cualquier pedido (libre o tomado) |
| `email_change_blocked` | email pedido que ya tiene cuenta | pedido sobre un email tomado |
| `email_changed` | los dos | cambio confirmado (dos textos) |

### C-SET21 — Puerto, guards y supuestos de GoTrue

- `updateUserById(id, { email })`: normaliza con `normalizeEmail`; con `email` siempre va `emailConfirm: true` (un
  email cambiado por el puerto sin confirmar dejaría la cuenta sin poder entrar).
- `tests/unit/email-confirm-guard.test.ts`: `ALLOWED` suma `lib/account-security-internal.ts` con su motivo en la
  cabecera («el link llegó a ese buzón **y** la sesión es de la cuenta»).
- Guard nuevo `[GA-SET-3K-9]`: fuera de `scripts/`, `updateUserById(` con la clave `email` aparece solo en
  `lib/account-security-internal.ts`.
- Fake de GoTrue (`tests/helpers/gotrue-fake.ts`) y `scripts/diagnose-auth.ts` suman:

| Supuesto | Qué se afirma | Si no se cumple |
|---|---|---|
| **S20** | `admin.updateUserById(id, { email, email_confirm: true })` cambia el email en el acto, no manda ningún mail de Supabase y se puede entrar con el nuevo y no con el viejo | El cambio de email no sale a prod; se rediseña sobre `generateLink(email_change_*)` |
| **S21** | El mismo llamado con un email de otra cuenta devuelve un error que el puerto clasifica `email_exists` y no cambia nada | Ídem |
| **S22** | `updateUser({ password })` desde una sesión anda sin `nonce` («Secure password change» apagado en la consola) | Martin lo apaga (EXTERNAL-CONFIG); la app no implementa la reautenticación de Supabase |
| **S23** | `signOut({ scope: "others" })` revoca las otras sesiones y deja viva la actual; `getUser` con el token de una revocada no devuelve usuario | C-SET19 pasa a `global` + volver a entrar |
| **S24** | Con un cliente sin persistencia, `signInWithPassword` + `signOut({ scope: "local" })` no toca las demás sesiones del usuario; clave incorrecta = credenciales inválidas, no 429 con pocos intentos | Se revisa C-SET12 antes de seguir |
| **S25** | Una cuenta creada con Google, sin clave: `signInWithPassword` falla como credenciales inválidas y `app_metadata.providers` no trae `"email"` | D-SET-17 se decide con otro dato |
| **S26** | Después de S20, entrar con Google con esa identidad abre el **mismo** usuario y no le pisa el email | Sostiene D-SET-17 (por eso esas cuentas no cambian el email) |
| **S27** | Informa el vencimiento del access token (`exp − iat`); avisa si es mayor a 3.600 s | Se ajusta el copy de C-SET19 o la consola |
| **S28** | Con un factor TOTP verificado y sesión AAL1, `updateUser({ password })` responde `insufficient_aal`; `admin.updateUserById(id, { password })` cambia la clave y cierra todas las sesiones | C-SET14.6 queda como rama muerta (no rompe nada) |

Los corre **Martin** contra el proyecto real antes del push (el agente no corre nada contra prod). El diseño no
depende de S23, S27 ni S28 para ser seguro: cambian el camino, no la garantía.

### C-SET22 — La pantalla

- **Pestaña `seguridad`** (`components/configuracion/panels/security-panel.tsx`, chunk propio) y **`/cuenta/seguridad`**
  montan las **mismas** piezas de `components/account/`: `PasswordCard`, `EmailCard`, `SessionsCard` (nuevas) y
  `SecuritySettings` (2FA y actividad, con una variante `embedded` sin `AuthShell` ni «Volver»).
- Los datos se piden **al abrir** con `getAccountSecurityOverview()` (0 sentencias nuevas en el render de
  `/configuracion`):

```ts
type AccountSecurityOverview = {
  email: string;                       // el propio, entero
  canChangeEmail: boolean;             // false con Google / Facebook
  oauthProviders: string[];            // para el texto «Entrás con Google»
  pendingEmailChange: { toMasked: string; expiresAt: string } | null;
  twoFactor: TwoFactorOverview;        // el de hoy (`lib/two-factor-internal.ts`)
  bypass: { active: boolean; until: string | null };
};
```

- Todo guardado con `useSaveAction` dentro de `StepUpProvider`/`useStepUpAction`; los formularios en **Drawer** con
  dirty-guard («Cambiar contraseña», «Cambiar email»); confirmaciones con `useConfirm`; botones con `busy`.
- Campos de contraseña: `autocomplete="current-password"` / `"new-password"`, botón de mostrar, sin copiar al estado
  más de lo necesario.
- La pestaña no existe para una sesión de soporte (D-SET-27).
- `/reset` no cambia de lugar; «Cambiar contraseña» de la pestaña es el camino con sesión.

---

## §5 Portal del paciente

### C-SET23 — «Mi cuenta» (hub)

- Barra del hub: **Inicio · Consultorios · Mi cuenta**. `PORTAL_HUB_TABS = ["inicio", "consultorios", "perfil"]`: la
  clave `perfil` y la ruta `/portal/perfil` **no cambian** (D-SET-20); cambian el rótulo («Mi cuenta») y el `title`.
- `/portal/perfil` junta lo que hoy está en Perfil y en Ajustes, en este orden y con estas anclas:
  **Mis datos** (`#datos`: datos personales, domicilios **con los quitados**, facturación) · **Avisos** (`#avisos`) ·
  **App** (`#app`: instalar, barra de pestañas) · **Legales** (`#legales`) · **Cuenta** (`#cuenta`: Email de ingreso
  —solo lectura, D-SET-22—, Cerrar sesión, Cerrar sesión en todos lados, Eliminar mi cuenta).
- `/portal/ajustes` queda como ruta y hace `redirect("/portal/perfil#cuenta")`; `hubSettings()` devuelve ese destino
  (lo usan los textos legales, §0.6). `HUB_SEGMENT_TAB` mapea `ajustes` → `perfil`.
- Las sub-rutas (`/portal/perfil/datos`, `/domicilios`, `/facturacion`) no cambian.
- Las islas (`PushSettings`, `BarSettings`, `InstallRow`, `ArchivedAddresses`, `SignOutEverywhere`, `DeleteAccount`) se
  mudan tal cual: ninguna action del portal cambia. Presupuesto: `/portal/perfil` ≤ 118 kB (hoy `/portal/ajustes` 114,7).
- Sentencias: la suma de las dos páginas de hoy, en paralelo; sin lecturas nuevas.

### C-SET24 — «Mis datos» (dentro de un consultorio) y la frontera con AYU

- Barra del consultorio: **Inicio · Turnos · Tratamiento · Pagos · Mis datos**. Clave `perfil` y ruta
  `/portal/c/<slug>/perfil` iguales; rótulo «Mis datos», título «Mis datos en <consultorio>».
- Contenido: lo que el consultorio tiene y «Pedir un cambio» · consentimiento de WhatsApp · **Contacto del
  consultorio** (`id="contacto"`, se queda hasta que AYU cree «Ayuda») · **Cuenta**: «Cambiar de consultorio» y el
  enlace «Mi cuenta» (→ `/portal/perfil`).
- «Cerrar sesión» **se queda también acá**: la PWA instalada de un consultorio tiene alcance `/portal/c/<slug>/`
  (`clinicPwaScope`) y salir no puede obligar a dejar la app instalada. No es una opción de configuración: la regla
  del hogar único no aplica.
- **Para AYU** (handoff): `ClinicContactList` (`components/portal/profile/clinic-contact.tsx`) queda exportado y sin
  cambios; AYU lo mueve a «Ayuda», suma la pestaña `ayuda` del hub y el botón de la cabecera del consultorio. SET no
  crea nada llamado «Ayuda» en el portal.
- `profile-change-form.tsx` queda en cero en el ratchet de carga (el caso de §0.7).

---

## §6 Olas y sesiones

### 6.0 Cómo está partido y por qué

- El plan pide «SET-1 barra y agrupación → SET-2 mudanzas en paralelo por panel → SET-3 contraseña, email y portal →
  SET-Z». El problema es que **mover una pestaña toca cuatro archivos seriales** (`lib/path-hints.ts`,
  `components/configuracion/controls.tsx`, `components/configuracion/configuracion-client.tsx`,
  `tests/unit/cf6d-feature-map.test.ts`), y en paralelo no puede haber dos dueños.
- Solución: **los cortes a nivel pestaña se hacen todos en SET-1**, con el patrón que el repo ya usa para Mercado Pago
  (`MercadoPagoTab`): cada panel grande recibe una prop (`view` / `tab` / `part`) que elige qué tarjetas muestra, sin
  reescribirlas. Al cerrar SET-1 las 25 pestañas existen, tienen contenido real y **el mapa por rol ya es el final**
  (lo actualiza la misma sesión que mueve las pestañas, 1-A). SET-2 trabaja **adentro** de cada panel (orden final,
  duplicados, enlaces, contacto, ficha, textos, carga) sin tocar quién llega a qué, así que corre en paralelo de
  verdad. `seguridad` nace en SET-3 con su propia sesión de registro (3-T).
- Lo que el cliente de Configuración necesita pasarle a cada panel en SET-2 queda **cableado en SET-1** (Anexo D):
  SET-2 no vuelve a tocar `configuracion-client.tsx`, salvo 2-B (buscador), que es su dueño en esa ola.
- Estado intermedio: entre SET-1 y SET-2 algunas tarjetas quedan en orden provisorio y los duplicados de §2.4 siguen
  ahí. No sale a prod (un solo push al final) y el gate de cada ola pasa igual.

**Precondiciones de toda la tanda:** corrida 6 commiteada; `git status` limpio y `git log -1` = su commit; baselines de
bundle y de carga regrabados por la corrida 6; la sesión 2-S re-releva `site-panel.tsx` como lo dejó SIT.

**Seriales** (un dueño por ola; nadie más los edita, lo ajeno va como handoff al integrador):

| Archivo | SET-1 | SET-2a | SET-2b | SET-3 |
|---|---|---|---|---|
| `lib/path-hints.ts` | 1-A | — | — | 3-T |
| `components/configuracion/controls.tsx` | 1-A | — | — | 3-T |
| `components/configuracion/configuracion-client.tsx` | 1-C | — | 2-B | 3-T |
| `tests/unit/cf6d-feature-map.test.ts` y `tests/helpers/feature-map.ts` | 1-A | — | 2-M (solo menús) | 3-T |
| `tests/unit/cf5-path-hints.test.ts` | 1-A | — | — | 3-T |
| `lib/configuracion-page-loader.ts` | 1-A | — | — | — |
| `components/configuracion/configuracion.module.css` | 1-B | — | 2-B | — |
| `components/configuracion/panels/general-panel.tsx` | 1-D1 | 2-G | 2-A | — |
| `tests/unit/ga-load-ratchets.baseline.json`, `scripts/bundle-baseline.json` | integrador | integrador | integrador | integrador |
| `tests/unit/cf6d-orphans.test.ts` | integrador | integrador | integrador | integrador |
| `lib/bookings.ts` | no se toca en ningún momento | | | |

Modelos (plan §9b y el pedido de esta tanda): **Fable** para UI, seguridad, plata y revisores; **Opus** para lo
mecánico. Esfuerzo alto en 2-S, 2-C y todo SET-3. Tope de ~50 tool calls por agente.

**Agentes por workflow** (se avisa la cantidad y el costo estimado antes de lanzar cada uno): SET-1 = 9 · SET-2a = 7 ·
SET-2b = 8 · SET-3 = 10 · SET-Z = 6. Total 40, en cinco workflows de ≤ 10. Un revisor por ola, nunca uno por hallazgo.

### 6.1 SET-1 — Barra, registro y cortes de pestaña

Orden: **1-A → (1-B ∥ 1-D1 ∥ 1-D2) → 1-C → (1-E1 ∥ 1-E2) → REV-1 → INT-1**.

| Sesión | Modelo | Dueña de | Qué hace | Contratos |
|---|---|---|---|---|
| **1-A** Registro | Fable | `lib/path-hints.ts` · `components/configuracion/controls.tsx` · `lib/configuracion-page-loader.ts` · `tests/unit/cf6d-feature-map.test.ts` · `tests/unit/cf5-path-hints.test.ts` · `tests/integration/pf2-config-budget.test.ts` · nuevos `tests/unit/ga-set-registry.test.ts`, `tests/helpers/single-home.ts`, `tests/helpers/feature-map.ts` (H-AYU-1) | Claves, grupos, rótulos, descripciones, alias, anclas; `TAB_DEFS` con `visible(a, modules)`; `supportAccess`; `initialConfigTab`; `configTabLocation` siempre con `tab`; gate y vista de «Avisos»; `MAP` del Anexo A. Deja `TabsBar` compilando (la borra INT-1) | C-SET1, 2, 3, 4 |
| **1-B** Barra | Fable | nuevos `components/configuracion/config-nav.tsx`, `config-nav-logic.ts`, `scope-tag.tsx` · `configuracion.module.css` · `config-tab-nav.tsx` · `app/(app)/configuracion/loading.tsx` · tests `render/ga-set-nav.test.tsx` (nuevo), `render/configuracion-tabs.test.tsx`, `render/cf2-tl-config-tabs.test.tsx`, `render/mb1e-config.test.tsx`, `render/cf5-path-hint-link.test.tsx` | `ConfigNav` (compu y celular), encabezado de pestaña, entrada «Apariencia», selectores de foco, esqueleto con la forma nueva, `ScopeTag` | C-SET5, D-SET-6 |
| **1-D1** Cortes A | Fable | `panels/general-panel.tsx` · `panels/portal-settings-card.tsx` · `panels/fichas-panel.tsx` · tests `render/cf5-g-config.test.tsx`, `render/pp-staff1-config.test.tsx`, `render/fc3i-config-fichas.test.tsx`, nuevo `render/ga-set-1d1.test.tsx` | `GeneralPanel` con `view: "datos" \| "agenda" \| "turnero" \| "acceso-hc" \| "sala"` (y `tenant` opcional para `sala`); `PortalSettingsCard` con `part: "plazos" \| "aviso" \| "cargos"`; `FichasPanel` con `view: "firma" \| "respaldo" \| "diagnosticos"`; los `id` de §2.2; se quita «Mi vista de agenda». Sin cambiar ninguna action | C-SET9, C-SET10.1 |
| **1-D2** Cortes B | Fable | `panels/online-payments-panel.tsx` · `panels/users-panel.tsx` · `panels/avisos-panel.tsx` · tests `render/tp3a-online-payments.test.tsx`, `render/cf4-pnu-avisos.test.tsx`, `render/ct-u-co-owner.test.tsx`, nuevo `render/ga-set-1d2.test.tsx` | `MercadoPagoTab` suma `tab: "politica"` (plazos · seña online · cobro de planes · cargos, en ese orden provisorio; anda con `settings = null`); `cobros-online` queda con las cuentas; `UsersPanel` con `showCustody`; `AvisosPanel` sin eventos no pinta las secciones de push | C-SET3, C-SET10.1 |
| **1-C** Cliente | Fable | `components/configuracion/configuracion-client.tsx` · `app/(app)/configuracion/page.tsx` · solo la declaración de una prop opcional en `panels/mi-perfil-panel.tsx`, `panels/practitioners/practitioner-panel.tsx` y `panels/export-panel.tsx` (Anexo D) · tests nuevo `render/ga-set-1c.test.tsx`, `render/configuracion-support.test.tsx`, `render/pf1-config.test.tsx`, `render/as1g-config-sensitive.test.tsx` | Monta `ConfigNav`; tabla de montajes del Anexo D; `data-view`; alias en cliente y en servidor; dirty-guard con `CONFIG_TAB_LABEL`; `supportAccess`; `PANEL_LOADERS` con las claves nuevas | C-SET2, C-SET5, C-SET10 |
| **1-E1** E2E de la barra | Opus | nuevo `tests/e2e/support/config-nav.ts` (`openConfigTab(page, key)`, `expectConfigTabs(page, keys)`) · `tests/e2e/cf2-mi-agenda.spec.ts`, `cf2-pacientes.spec.ts`, `cf4.spec.ts`, `cf5-guardado.spec.ts`, `cf6d-ui.spec.ts`, `mb2-smoke.spec.ts`, `mb2-tap-audit.spec.ts` · nuevo `tests/e2e/ga-set-nav.spec.ts` | Todo spec que tocaba `role="tab"` o el `select` pasa al helper; spec nuevo por rol | C-SET5 |
| **1-E2** E2E de lo que cambió de pestaña | Opus | `tests/e2e/cf-config.spec.ts`, `aus-staff.spec.ts`, `cf6-psm.spec.ts`, `cf6-mh-rc.spec.ts`, `cf5-cobros.spec.ts`, `pp-staff3.spec.ts`, `hcr-registro.spec.ts`, `fichas.spec.ts` y los helpers `tests/e2e/support/{aus,arc,mp,pp-e2e-b}.ts` que navegan a Configuración | Cada navegación a una tarjeta mudada va a su pestaña nueva. Sin tocar aserciones de negocio | — |
| **REV-1** | Fable (alto) | — | Diff real contra C-SET1..5, 9 y 10; a11y de la barra; que ninguna pestaña quede sin panel; capturas | — |
| **INT-1** | Fable | handoffs · baselines · `cf6d-orphans` | Borra `TabsBar` y `useScrollFade`; `tsc` en 0; gate de la ola | — |

### 6.2 SET-2a — Mudanzas del consultorio

Paralelo total: **2-G ∥ 2-C ∥ 2-F ∥ 2-E ∥ 2-S → REV-2a → INT-2a**.

| Sesión | Modelo | Dueña de | Qué hace |
|---|---|---|---|
| **2-G** Datos, horarios y turnero | Fable | `panels/general-panel.tsx` · tests `render/cf5-g-config.test.tsx`, nuevos `render/ga-set-2g.test.tsx`, `ga-load-set-2g-zero.test.ts` | Composición final de las vistas `datos` (Datos · Contacto, montando `ClinicContactCard` de 2-S · Marca con logo y tipo de consultorio), `agenda`, `turnero` («N de M profesionales aparecen» con enlace, enlace a los plazos) y `acceso-hc`; se quita la fila «Plan»; etiquetas de alcance; marcadores de §2.4 |
| **2-C** Cobros (alto: plata) | Fable | `panels/online-payments-panel.tsx` · `panels/portal-settings-card.tsx` · `panels/absence-fee-card.tsx` · `panels/plan-payment-mode-card.tsx` · `panels/plan-policy-card.tsx` · `lib/online-payments-copy.ts` · `lib/portal-settings-logic.ts` (solo copy) · tests `render/tp3a-online-payments.test.tsx`, nuevo `render/ga-set-2c.test.tsx` | Orden final de `politica` (§2.2), tarjeta «Planes» con las dos piezas, resumen «Por profesional», avisos «el turnero está apagado» con enlace a `turnero`, literales de §2.6. **Ninguna action ni ningún cálculo de plata cambia**: el diff de `lib/*.ts` es solo texto, y el test lo afirma |
| **2-F** Ficha del profesional | Fable | `panels/practitioners/practitioner-panel.tsx` · `practitioner-panel-logic.ts` · `panels/mi-agenda-panel.tsx` · `panels/mi-agenda-logic.ts` · `panels/practitioner-policy-editor.tsx` · carga (una línea cada uno): `practitioners/exceptions-editor.tsx`, `schedule-editor.tsx`, `services-editor.tsx` · tests `render/cf5-r-inline-editors.test.tsx`, `render/cf2-mi-agenda.test.tsx`, `render/cf3-auu2-mi-agenda.test.tsx`, nuevos `render/ga-set-2f.test.tsx`, `tests/integration/ga-set-2f-ficha.test.ts` | C-SET7 entero |
| **2-E** Equipo y ayuda | Fable | `panels/users-panel.tsx` · `panels/custody-transfer-card.tsx` · `panels/support-messages-panel.tsx` · `panels/support-access-panel.tsx` · `panels/support-draft-logic.ts` · tests `render/ct-u-co-owner.test.tsx`, `render/tk-u3-support-entry.test.tsx`, nuevo `render/ga-set-2e.test.tsx` | «En el turnero: Aparece / No aparece» con enlace (se va el interruptor de `users-panel.tsx:660`); se borra el montaje de custodia; títulos y anclas de `acceso-hc` y `accesos-soporte`; el ancla `#accesos` deja de hacer falta |
| **2-S** Sitio, directorio y contacto (alto: escribe datos) | Fable | nuevos `lib/clinic-contact.ts`, `panels/clinic-contact-card.tsx` · `panels/site-panel.tsx` (y lo que SIT haya partido) · `panels/directory-panel.tsx` · `lib/clinic-site-settings.ts` · `lib/clinic-site-settings-schemas.ts` · `lib/support-writable.ts` · tests nuevos `tests/integration/ga-set-contact.test.ts`, `render/ga-set-2s.test.tsx`, y los de SIT y `render/dir3c-config-directory.test.tsx` | C-SET8; en Sitio web queda el resumen del contacto con enlace y «Subilo en Datos del consultorio»; en Directorio la descripción queda de solo lectura con enlace |
| **REV-2a** | Fable (alto) | — | Diff real; foco en plata (2-C), permisos (2-F, 2-S) y hogar único |
| **INT-2a** | Fable | handoffs · baselines | `tsc` 0, gate |

### 6.3 SET-2b — Mudanzas de lo personal, carga y buscador

Paralelo total: **2-P ∥ 2-A ∥ 2-M ∥ 2-L ∥ 2-X ∥ 2-B → REV-2b → INT-2b**.

| Sesión | Modelo | Dueña de | Qué hace |
|---|---|---|---|
| **2-P** Mi perfil, diagnósticos y respaldo | Fable | `panels/mi-perfil-panel.tsx` · `panels/license-section.tsx` · `panels/fichas-panel.tsx` · `panels/export-panel.tsx` · `panels/diagnosticos-panel.tsx` · `lib/user-license-logic.ts` (copy) · tests `render/fc3i-config-fichas.test.tsx`, `render/cf6d-prf.test.tsx`, `render/ph-u1-photo-section.test.tsx`, `render/boz-ui.test.tsx`, nuevo `render/ga-set-2p.test.tsx` | Matrícula con «Cómo sale en tus fichas» y el botón «Usar …» (D-SET-7); «Cómo firmás» dentro de Mi perfil; respaldo dentro de Respaldo y exportación, con «Traer datos»; «Diagnósticos propios» dentro de Diagnósticos; los 2 casos de carga de `fichas-panel` |
| **2-A** Avisos y menú «Vista» | Fable | `panels/avisos-panel.tsx` · `panels/general-panel.tsx` (saca `AlertPrefsCard` y la vista `sala`) · `components/agenda/view-options-panel.tsx` · `panels/push-device-card.tsx` · tests `render/cf4-pnu-avisos.test.tsx`, `render/arrival-alerts.test.tsx`, `render/mbz-f2-agenda-sala.test.tsx`, `agenda-first-load-guard.test.ts`, nuevo `render/ga-set-2a.test.tsx` | La tarjeta de la sala pasa a ser la sección `#sala` de Avisos; en el menú «Vista», el estado con enlace (constante sin imports: `/agenda` no puede subir); el caso de carga de `push-device-card` |
| **2-M** Menús, Apariencia y perfil público | Fable | `components/global/settings-modal.tsx` · `components/global/profile-menu.tsx` · `components/layout/topbar-account-menu-panel.tsx` · `components/layout/mobile-nav-drawer.tsx` · `components/account/public-profile-form.tsx` · `app/cuenta/perfil-publico/page.tsx` · `tests/unit/cf6d-feature-map.test.ts` (solo los arreglos de menús) · tests `render/plz-fx4-account.test.tsx`, `mb2-bnav-render.test.tsx`, `render/public-profile-form.test.tsx`, nuevo `render/ga-set-2m.test.tsx` | «Ajustes» del Inicio → «Indicadores de Inicio», sin la paleta; en los dos menús, el interruptor pasa a «Turnero online · Aparecés / No aparecés» con enlace; perfil público propone la matrícula de Mi perfil |
| **2-L** Carga en lo que nadie más toca | Opus | `panels/insurers-panel.tsx` · `panels/rooms-section.tsx` · `catalog/payer-picker.tsx` · `panels/plan-change-drawer.tsx` · `panels/billing-subscription-section.tsx` · `panels/whatsapp-panel.tsx` · `panels/plan-usage-panel.tsx` · nuevo `tests/unit/ga-load-set-2l-zero.test.ts` | Los 10 casos del ratchet en esos archivos (cambios de pocas líneas cada uno, por eso son 7 archivos); en Plan y uso se va la fila «Turnos online» y queda el enlace a `turnero#funciones` |
| **2-X** Emisores | Opus | `lib/support-session-internal.ts` · `lib/email/templates.ts` · `components/dashboard/portal-windows-notice.tsx` · tests `tests/integration/support-session.test.ts`, `tests/unit/cron-email-templates.test.ts`, nuevo `tests/unit/ga-set-2x.test.ts` | Los tres emisores que llevaban a un ancla vieja pasan a la clave nueva (`accesos-soporte`, `politica#plazos`). Los alias quedan |
| **2-B** Buscador (D-SET-5) | Fable | nuevos `components/configuracion/config-search.tsx`, `config-search-index.ts`, `config-search-logic.ts` · `configuracion-client.tsx` (montaje) · `configuracion.module.css` · nuevo `tests/unit/ga-set-2b.test.ts` | «¿Dónde cambio…?»: el índice se pide al enfocar; cada entrada apunta a un id de §2.4 que existe; si la opción existe y el rol no la ve: «Eso lo maneja el titular o un administrador: con tu rol no lo ves.» |
| **REV-2b** | Fable (alto) | — | Diff real; `/agenda`; hogar único completo |
| **INT-2b** | Fable | handoffs · baselines | Saca el montaje de la vista `sala`; regraba el ratchet de carga; `tsc` 0, gate |

### 6.4 SET-3 — Seguridad de la cuenta y portal

Orden: **3-K → 3-A → (3-U1 ∥ 3-U2 ∥ 3-P1 ∥ 3-P2) → 3-T → 3-E → REV-3 → INT-3**. Todo en esfuerzo alto.

| Sesión | Modelo | Dueña de | Qué hace | Contratos |
|---|---|---|---|---|
| **3-K** Núcleo | Fable | `lib/identity/auth-admin.ts` · nuevos `lib/identity/password-check.ts`, `lib/account-security-internal.ts`, `lib/account-security-types.ts` · `lib/two-factor-step-up.ts` · `lib/two-factor-internal.ts` · `tests/helpers/gotrue-fake.ts` · `scripts/diagnose-auth.ts` · `tests/unit/email-confirm-guard.test.ts` · tests nuevos `tests/unit/ga-set-3k-*.test.ts` | Puerto, verificación de contraseña, step-up condicional, token, libro, clases de evento, fake y supuestos S20..S28 | C-SET11, 12, 13, 16, 18, 21 |
| **3-A** Actions y mails | Fable | nuevo `lib/account-security.ts` · `lib/auth.ts` · `lib/email/templates-account.ts` · `lib/email/types.ts` · tests nuevos `tests/integration/ga-set-3a-password.test.ts`, `ga-set-3a-email.test.ts`, `ga-set-3a-sessions.test.ts` | Las siete actions y los cinco mails; `/reset` por el mismo núcleo | C-SET14, 15, 17, 19, 20 |
| **3-U1** Pantalla de seguridad | Fable | nuevos `components/account/password-card.tsx`, `email-card.tsx`, `sessions-card.tsx`, `components/configuracion/panels/security-panel.tsx` · `components/account/security-settings.tsx` · `app/cuenta/seguridad/page.tsx` · nuevo `render/ga-set-3u1.test.tsx` | Las tarjetas, la variante `embedded`, el panel | C-SET22 |
| **3-U2** Confirmación y avisos del login | Fable | nuevos `app/cuenta/email/confirmar/page.tsx`, `components/account/confirm-email-change.tsx` · `app/(auth)/login/page.tsx` y la pantalla del login (valores nuevos de `reason`) · nuevo `render/ga-set-3u2.test.tsx` | La página del link y los dos avisos | C-SET17 |
| **3-P1** Portal: Mi cuenta | Fable | `lib/portal-nav.ts` · `lib/portal-paths.ts` · `app/(portal)/portal/(hub)/perfil/page.tsx` · `app/(portal)/portal/(hub)/ajustes/page.tsx` · `components/portal/profile/profile-copy.ts` · `components/portal/hub/hub-shell.tsx` · tests `tests/unit/portal-nav.test.ts`, `pp-k-nav.test.ts`, `portal-copy.test.ts`, `pp-ui-k.test.tsx` | Junta Perfil y Ajustes; redirección; rótulos; copy de las dos pantallas (el de «Mis datos» lo usa 3-P2) | C-SET23 |
| **3-P2** Portal: Mis datos | Fable | `app/(portal)/portal/c/[slug]/perfil/page.tsx` · `components/portal/profile/clinic-contact.tsx` · `components/portal/profile-change-form.tsx` · nuevo `tests/unit/ga-load-set-3p2-zero.test.ts` | Título, `id="contacto"`, enlace a Mi cuenta, el caso de carga | C-SET24 |
| **3-T** Registro de `seguridad` | Fable | `lib/path-hints.ts` · `components/configuracion/controls.tsx` · `components/configuracion/configuracion-client.tsx` · `tests/unit/cf6d-feature-map.test.ts` · `tests/unit/cf5-path-hints.test.ts` · `components/layout/topbar-account-menu-panel.tsx` · `components/global/profile-menu.tsx` · nuevo `components/layout/security-href.ts` | La clave, el montaje, el mapa («todos ganan Seguridad») y el destino de «Seguridad de la cuenta» en los dos menús | C-SET1, 3, 4, 10.2 |
| **3-E** E2E | Fable | nuevos `tests/e2e/ga-set-seg.spec.ts`, `tests/e2e/ga-set-portal.spec.ts`, `tests/e2e/support/ga-set.ts` · `tests/e2e/pp-ui-perfil.spec.ts`, `pp-ui-hub.spec.ts` | Los recorridos de §7.3 con el GoTrue falso | — |
| **REV-3** | Fable (alto) | — | Revisión de seguridad sobre el diff real: T1..T10, sin oráculo, guards, que nada loguee un email o una clave | — |
| **INT-3** | Fable | handoffs · baselines · `cf6d-orphans` | `tsc` 0, gate | — |

### 6.5 SET-Z — Cierre

**ZA** (seguridad, permisos y datos; Fable alto) ∥ **ZB** (visual, UX y copy, con capturas en Chrome real y WebKit;
Fable) → **ZF1** (server) ∥ **ZF2** (UI) → **ZG** (gate completo) → **DOC**. Los ZA/ZB/ZF/ZG de SET no son los de
ninguna tanda anterior. DOC escribe: ADR-061 y la sección de Configuración en ARCHITECTURE, SECURITY §37 (cuenta:
contraseña, email, sesiones; S20..S28), EXTERNAL-CONFIG (lo que Martin verifica en la consola de Supabase y corre de
`diagnose-auth`), QA «SET» (recorrido manual por rol), AUDIT «Ronda GA» (hallazgos, D-SET sin confirmar, §10),
ROADMAP fila 25, los IDs en CLAUDE.md, la memoria, y poda de lo que quedó viejo (SET-0 §7 pasa a histórico).

---

## §7 Tests primero

Regla de la tanda: todo lo que cambia quién llega a qué o escribe datos arranca como `it.fails("[GA-SET-…] …")` y la
sesión lo da vuelta. Símbolos reales: se mockean la cookie, la red, `next/cache` y GoTrue (con el fake de siempre),
nunca la función bajo prueba. Se afirma el efecto: la fila quedó así, el mail salió a ese buzón, la cookie no cambió.

### 7.1 Unit y render

| ID | Sesión | Qué afirma |
|---|---|---|
| `[GA-SET-1A-1]` | 1-A | Invariantes del registro (C-SET1) |
| `[GA-SET-1A-2]` | 1-A | Cada alias del Anexo B; con otro hash no matchea; nunca devuelve una clave inexistente |
| `[GA-SET-1A-3]` | 1-A | `visible` de cada pestaña contra fixtures de `ConfigTabAccess` (una fila por regla de C-SET3) |
| `[GA-SET-1A-4]` | 1-A | `initialConfigTab` por rol (D-SET-25) |
| `[GA-SET-1A-5]` | 1-A | `gatesFor`: la Secretaría y el Admin tienen `avisos`; Facturación y el soporte, no |
| `[GA-SET-1A-6]` | 1-A | `configTabLocation` deja `tab=general`; `configTabTarget` aplica el alias |
| `[CF6D-GRD1]` | 1-A | `MAP` nuevo (Anexo A), «todo apagado» sin la excepción de Avisos, anclas con `supportAccess` |
| `[CF5-B1]` | 1-A | Cada ancla nueva existe en su archivo dueño (las que crea 1-D1/1-D2 en la misma ola) |
| `[GA-SET-1B-1..6]` | 1-B | Marcado de C-SET5: sin `role="tab"` en la barra; `aria-current` en la activa; grupos sin pestañas no se dibujan; el grupo activo arranca abierto; «Apariencia» no es pestaña; el esqueleto tiene la forma nueva |
| `[GA-SET-1B-7]` | 1-B | CSS: bajo 768 `data-view="home"` esconde el panel y `data-view="tab"` esconde la lista; ningún `matchMedia` |
| `[GA-SET-1D1-1..3]` | 1-D1 | Cada `view` de `GeneralPanel` pinta exactamente sus tarjetas; `sala` anda sin `tenant`; el dirty de una vista no cuenta el de otra |
| `[GA-SET-1D1-4..5]` | 1-D1 | C-SET9 (partes de `PortalSettingsCard`) |
| `[GA-SET-1D1-6]` | 1-D1 | `FichasPanel` por `view`; «Mi vista de agenda» ya no está en ningún panel |
| `[GA-SET-1D2-1..3]` | 1-D2 | `politica` con y sin cobros online; `cobros-online` sin la política; `UsersPanel` sin custodia con `showCustody={false}`; Avisos sin eventos |
| `[GA-SET-1C-1..4]` | 1-C | Cada clave monta su panel con las props del Anexo D; alias por hash antes del primer pintado; el alias no abre lo que el rol no ve; el dirty-guard nombra la pestaña con su rótulo nuevo |
| `[GA-SET-2G-1..5]` | 2-G | Composición final de las cuatro vistas; conteo «N de M»; sin fila «Plan»; `homesOf` de `turnero.consultorio`, `logo`, `hc.visibilidad` |
| `[GA-SET-2C-1..5]` | 2-C | Orden de `politica`; sin cobros online no hay seña ni cobro de planes; resumen por profesional con enlace y sin controles; `homesOf` de `plazos`, `sena`, `cargo`, `planes.*`; el diff de `lib/` es solo copy |
| `[GA-SET-2F-1..5]` | 2-F | Mismos nombres y orden por las dos puertas; `subTabFromHash` con los hashes viejos y los nuevos; índice de Mi agenda; sin las líneas del pie; el resumen no edita |
| `[GA-SET-2E-1..3]` | 2-E | Usuarios muestra el estado del turnero con enlace y sin interruptor; custodia solo en `acceso-hc`; `accesos-soporte` sin `#accesos` |
| `[GA-SET-2S-6..8]` | 2-S | Sitio web sin campos de contacto y con el resumen; Directorio con la descripción de solo lectura; `homesOf("contacto")` y `homesOf("descripcion")` |
| `[GA-SET-2P-1..5]` | 2-P | «Usar MN …» propone y no guarda solo; firma y título en Mi perfil solo si atiende y hay Evoluciones; respaldo en `exportar`; diagnósticos propios en `diagnosticos`; `homesOf` de los cuatro |
| `[GA-SET-2A-1..4]` | 2-A | La sala en `avisos#sala` para quien atiende y para quien opera; sin canal en vivo, la nota; en «Vista» no hay controles, hay enlace; `/agenda` no importa `lib/path-hints` de más (la constante coincide con `configTabHref("avisos", "sala")`) |
| `[GA-SET-2M-1..4]` | 2-M | «Indicadores de Inicio» sin paleta; los dos menús con «Turnero online» como enlace; `MAP` de menús; perfil público propone la matrícula |
| `[GA-SET-2X-1..3]` | 2-X | Los tres emisores llevan a la clave nueva; el texto del mail nombra «Accesos de soporte, en Configuración» |
| `[GA-SET-2B-1..4]` | 2-B | Cada entrada del índice apunta a un `data-set-home` que existe; filtro por rol; sin resultados; el índice no está en el JS inicial |
| `ga-load-set-<x>-zero` | 2-G, 2-P, 2-A, 2-L, 3-P2 | Sus archivos en cero para los siete escáneres de carga |
| `[GA-SET-3K-1]` | 3-K | `verifyCurrentPassword` no escribe cookies ni cambia el `session_id` |
| `[GA-SET-3K-2]` | 3-K | Guard: dónde puede aparecer `signInWithPassword(` |
| `[GA-SET-3K-3..4]` | 3-K | `requireStepUpIfEnrolled`: sin método pasa; con método y sin cookie fresca tira el digest; la pausa del superadmin no la saltea |
| `[GA-SET-3K-5..7]` | 3-K | Token: firma, vencimiento, manipular un byte lo invalida, `f` con otro email lo invalida, > 1.024 se rechaza |
| `[GA-SET-3K-8]` | 3-K | Libro: pedido vivo, reemplazado, cancelado, usado, bloqueado |
| `[GA-SET-3K-9]` | 3-K | Guard: `updateUserById` con `email` solo en el núcleo; `email-confirm-guard` con su entrada nueva |
| `[GA-SET-3K-10]` | 3-K | El fake de GoTrue cumple S20..S24 y S28 (los mismos casos que corre `diagnose-auth`) |
| `[GA-SET-3U1-1..5]` | 3-U1 | Las tarjetas por estado (con y sin 2FA, con Google, con pedido pendiente); formularios en Drawer con dirty-guard; el modal de código aparece y reintenta; la misma pieza en la pestaña y en `/cuenta/seguridad` |
| `[GA-SET-3U2-1..4]` | 3-U2 | La página no cambia nada en el GET; token inválido, vencido y de otro usuario dan el mismo mensaje; los dos avisos del login |
| `[CF6D-GRD1]` | 3-T | `seguridad` para todo miembro y no para el soporte; `?tab=seguridad` la abre |

### 7.2 Integración (Docker local, con los dos roles: `kinesoft_app` y owner)

| ID | Sesión | Qué afirma |
|---|---|---|
| `[CF4-PNU2]` (cambia) | 1-A | La Secretaría recibe la vista de Avisos sin eventos y **sin sentencias nuevas**; el presupuesto de transacciones de `/configuracion` no se mueve |
| `[GA-SET-1D1-5]` | 1-D1 | Dos guardados seguidos del portal desde tarjetas distintas dejan los tres valores bien |
| `[GA-SET-2S-1..5]` | 2-S | C-SET8 (lectura cruzada, CAS, rechazo de la Secretaría, aislamiento entre consultorios, Sitio web ya no escribe el contacto) |
| `[GA-SET-2F-6]` | 2-F | Lo que guarda el profesional en Mi agenda lo lee el Titular en Profesionales y al revés; un Profesional no puede escribir la política de otro |
| `[GA-SET-3A-1..6]` | 3-A | Contraseña: clave actual mal → no cambia y cuenta el intento; bien → cambia, evento, mail, otras sesiones cerradas, esta sigue; al sexto intento, tope; con 2FA sin código fresco → digest y nada cambia; rama `insufficient_aal`; `/reset` por recuperación también avisa y cierra |
| `[GA-SET-3A-7..14]` | 3-A | Email: pedido libre → dos mails y evento; **tomado → misma respuesta**, sin token, mail de bloqueo; tope por buzón destino; confirmar con sesión de otro usuario → rechazo; confirmar bien → Auth y perfil con el email nuevo, evento, dos mails, sesiones cerradas; segundo uso del link → rechazo; pedido nuevo invalida el anterior; `P2002` en el perfil → Auth vuelve al email viejo |
| `[GA-SET-3A-15]` | 3-A | Email de un paciente con portal → se trata como tomado (staff ≠ paciente) |
| `[GA-SET-3A-16]` | 3-A | Cuenta con Google → no cambia el email; «crear contraseña» manda el mail de recuperación a su propio email |
| `[GA-SET-3A-17..18]` | 3-A | `signOutOtherSessions`: evento y sesión actual viva; ninguna action anda con una sesión que GoTrue ya no reconoce |

### 7.3 E2E (GoTrue falso, `tests/helpers/tenant-factory.ts`; nunca datos reales)

| ID | Sesión | Recorrido |
|---|---|---|
| `[GA-SET-E2E-1]` | 1-E1 | Por cada uno de los 7 perfiles del contrato: las secciones y pestañas de la barra son las del Anexo A y la inicial es la suya (1366 y 390) |
| `[GA-SET-E2E-2]` | 1-E1 | Celular: lista → entrar → «‹ Configuración» → lista; un link con `?tab=` entra directo; el dirty-guard frena la vuelta |
| `[GA-SET-E2E-3]` | 1-E1 | Teclado: se recorre la barra, Enter abre, el foco queda en la pestaña |
| `[GA-SET-E2E-4]` | 1-E1 | Las cuatro URL viejas (Anexo B) llegan a su destino; la Secretaría con «Configuración» con `?tab=general` cae en Horarios y reglas |
| `[GA-SET-E2E-5]` | 3-E | Cambiar contraseña desde la pestaña; salir; entrar con la nueva |
| `[GA-SET-E2E-6]` | 3-E | Cambiar email: pedir, abrir el link del mail capturado, confirmar con sesión, entrar con el email nuevo; el viejo no entra |
| `[GA-SET-E2E-7]` | 3-E | El link de confirmación sin sesión manda al login y vuelve |
| `[GA-SET-E2E-8]` | 3-E | Portal: Mi cuenta tiene todo lo de Perfil y Ajustes; `/portal/ajustes` redirige; Mis datos en el consultorio |
| `[GA-SET-E2E-9]` | 3-E | Mail de «soporte entró» y aviso del Inicio de los plazos: sus links abren la pestaña nueva |

---

## §8 Riesgos

| # | Riesgo | Mitigación |
|---|---|---|
| R1 | **Links viejos**: mails ya enviados, filas de `Notification`, favoritos | 20 claves no cambian; C-SET2 con la tabla del Anexo B; los alias no se borran; `[GA-SET-E2E-4]` y `[-9]` |
| R2 | **Links que dependen del `#`** (`soporte#accesos`, `general#portal-paciente`, `general#funciones`): el servidor no ve el hash | Se resuelven en el cliente antes del primer pintado; los emisores pasan a la clave nueva en 2-X |
| R3 | **Callback de Mercado Pago** vuelve a `?tab=cobros-online&mp=…` | En esa clave queda justo la cuenta; `mp` se conserva en el alias y en la redirección; E2E `mp-connect.spec.ts` sigue igual |
| R4 | **Ratchet de carga**: mover botones de archivo puede sumar casos | Cada sesión deja sus archivos en cero; el integrador regraba; el número global solo baja (C-SET10.5) |
| R5 | **Bundle de `/configuracion` y de `/agenda`** | Cero `dynamic` nuevos en SET-1/2 (C-SET10); constantes del shell sin imports; se mide en el build aislado al cerrar cada ola; `agenda-first-load-guard` |
| R6 | **RLS y aislamiento** | Lo único que escribe datos de consultorio es C-SET8: `where` a mano + `runWithRls` + integración con los dos roles. Las actions de la cuenta usan `prismaService` sobre `UserProfile` y `UserSecurityEvent` (sin `tenantId`, superficie sin Actor, como la 2FA). No hay tablas nuevas: `guard:isolation` no cambia |
| R7 | **El gate de «Avisos»** podría sumar lecturas o abrirle eventos de push a quien no los tiene | Vista sin eventos y sin leer nada (C-SET3); `pf2-config-budget`; las actions de push no cambian su permiso |
| R8 | **Tests acoplados a la barra vieja** (`role="tab"`, el `select`): ~20 de render y 7 de E2E | 1-B y 1-E1 los migran en la misma ola; el helper `openConfigTab` deja un solo lugar que conoce el marcado |
| R9 | **SIT reescribe `site-panel.tsx` antes** | Precondición de la tanda; 2-S re-releva; el contrato del contacto (C-SET8) no depende de cómo quedó el panel |
| R10 | **AYU depende de `PathHintKey`** para sus lugares | SET-1 fija claves y anclas; AYU arranca después de SET-1 (idealmente después de SET-Z) |
| R11 | **Supuestos de GoTrue** (S20..S28) falsos en el proyecto real | Martin corre `diagnose-auth` antes del push; S20/S21 falsos = el cambio de email no sale (queda la contraseña) |
| R12 | **Ventana de hasta una hora** después de cerrar sesiones | Todo lo sensible valida contra GoTrue; se dice en pantalla; mejora en §10 P2 |
| R13 | **Auth y perfil desfasados** si falla el segundo paso del cambio de email | Compensación + log con nombre fijo + reparación de Plataforma que ya existe |
| R14 | **Bloquearse a uno mismo**: email nuevo mal tipeado | Nada cambia sin confirmar con sesión; el pedido vence a la hora y se puede cancelar |
| R15 | **Textos legales nombran «Ajustes»** del portal | La ruta sigue viva y lleva a la sección «Cuenta» (D-SET-23); el cambio de palabra es §10 P3 |
| R16 | **Estado intermedio** entre SET-1 y SET-2 | No hay push hasta el final; cada ola cierra con gate verde; el orden provisorio está escrito en 1-D2 |
| R17 | **Soporte** viendo o perdiendo pestañas | Calculado: 17, las mismas tarjetas de hoy repartidas (Anexo A); nunca Mi cuenta |
| R18 | **Sesión de 2-C tocando plata sin querer** | Solo UI y copy; el test afirma que no cambia ninguna action; revisor con foco en eso |
| R19 | **`cf6d-orphans`**: componentes que dejan de montarse (`TabsBar`, el montaje viejo de Mis fichas) | El integrador de cada ola corre el guard y borra lo que quedó sin entrada (nunca lo suma a la allowlist para pasar) |
| R20 | **PWA del consultorio**: salir de su alcance para cerrar sesión | «Cerrar sesión» se queda en «Mis datos» (C-SET24) |

---

## §9 Verificación y cierre

- **Por sesión** (brief común): `npx tsc --noEmit` · tests del área y ratchets (`public-claims`,
  `public-surface-imports`, `cf6d-orphans`, `mb2-tier-ratchets`, `design-tokens`, `ga-load-ratchets`,
  `cf5-save-ratchets`, `cf5-path-separators`) con `TZ=UTC` · `npm run guard:isolation` · la integración afectada con los
  dos roles · informe corto con archivos, IDs, handoffs y lo que quedó afuera.
- **UI** (toda sesión con pantalla): Chrome real con ventana y WebKit, 1728×960 y 390×844, carga en frío, capturas a
  0,7 s y 3 s, clic por coordenadas, comparación contra `brand-kit/prototipos/set-0-configuracion/` en las mismas
  posiciones (variante A, por rol), con el arnés aislado en `:3100`. Nunca `next build` ni `next dev` en el repo.
- **Por ola** (lo corre el orquestador): build aislado · `npm run perf:bundle` · unit en UTC y AR · integración
  completa con los dos roles · E2E · revisor sobre el diff real.
- **Sin migraciones** en toda la tanda: no hay orden para prod que agregar. Lo que sí queda para Martin antes del push:
  correr `scripts/diagnose-auth.ts` (S20..S28) y revisar en la consola de Supabase «Secure password change» apagado y
  el vencimiento del token de acceso.
- **Git**: como en el resto de GA (un commit local por ola, nunca push). Al cerrar cada ola queda armado el comando con
  el formato de AGENTS §4: `git add -A` (las excepciones como `':!archivo'`), un mensaje corto de una línea, sin co-autor.

---

## §10 Preguntas abiertas (todas con default; ninguna bloquea)

| # | Pregunta | Default | Si Martin dice otra cosa |
|---|---|---|---|
| **P1** | Confirmar el cambio de email, ¿con la sesión iniciada o solo con el link? | **Con sesión** (D-SET-16): un link que llega a un buzón ajeno no sirve solo. Cuesta un paso más si el mail se abre en otro dispositivo | Sin sesión: no se pueden cerrar las sesiones por id (no hay token de la persona) y hay que aceptar un cambio de email con las sesiones viejas vivas hasta una hora |
| **P2** | Cierre de sesiones al instante | **No en SET**: hasta una hora, dicho en pantalla (D-SET-18) | Una columna `UserProfile.sessionsRevokedAt`, leída en la misma sentencia que `disabledAt` (0 lecturas nuevas), que puede viajar en M43 (BIL). Recomendado para ENT-2 |
| **P3** | Los textos legales dicen «abrí Ajustes» | El link sigue llevando al lugar correcto. En el borrador con el abogado (`components/legal/next/*`) 3-P1 cambia la palabra a «Mi cuenta»; el texto **vigente** no se toca y queda anotado en LEGALES-ABOGADO.md para el push A | Cambiar también el vigente (es una indicación de navegación, no cambia derechos) |
| **P4** | Buscador «¿Dónde cambio…?» | **Sí** (sesión 2-B) | Se saca 2-B y nada más cambia |
| **P5** | Cuentas que entran con Google: ¿pueden cambiar el email? | **No** (D-SET-17), hasta verificar S26 | Si S26 da bien y Martin lo quiere, se habilita exigiendo que tengan contraseña |
| **P6** | Nombre de la sección de plan y pagos | **«Suscripción»** | «Plan y facturación» (un cambio en `CONFIG_TAB_GROUPS`) |
| **P7** | La Secretaría con «Configuración» deja de ver «Datos del consultorio» | **Sí**: lo que queda ahí es todo delicado | Se la deja ver en solo lectura (vuelve la nota «Algunas opciones las maneja el titular») |
| **P8** | Invitaciones pendientes al email viejo | **No se tocan** (D-SET-19) | Se pasan al email nuevo al confirmar (escritura extra sobre `Invitation`, con su test) |

---

## Anexo A — Mapa por rol (literal para `tests/unit/cf6d-feature-map.test.ts`)

Con todo prendido (cobros online, directorio, WhatsApp y VAPID), Kinesiología CLINICA. Calculado con
`capabilitiesForMember`, `SUPPORT_CAPS` y `archiveAccessOf` reales sobre las reglas de C-SET3.

```ts
// `seguridad` entra en SET-3 (3-T): hasta entonces estas tres listas van sin ella.
const CUENTA_ATIENDE: readonly Tab[] = ["mi-perfil", "seguridad", "avisos", "mi-agenda", "mercado-pago"];
const CUENTA_OPERA: readonly Tab[] = ["mi-perfil", "seguridad", "avisos"];
const CUENTA_BASE: readonly Tab[] = ["mi-perfil", "seguridad"];

const CONSULTORIO: readonly Tab[] = ["general", "sedes", "sitio-web", "directorio", "diagnosticos"];
const AGENDA: readonly Tab[] = ["agenda", "servicios", "obras-sociales", "profesionales", "turnero", "whatsapp"];
const COBROS: readonly Tab[] = ["politica", "cobros-online"];
const EQUIPO: readonly Tab[] = ["usuarios", "acceso-hc"];
/** Lo del consultorio que ve quien tiene «Configuración» y lo delicado. */
const DEL_CONSULTORIO: readonly Tab[] = [...CONSULTORIO, ...AGENDA, ...COBROS, ...EQUIPO];
const AYUDA: readonly Tab[] = ["soporte", "accesos-soporte"];
```

| Perfil | `tabs` (en orden) | `initial` | N |
|---|---|---|---|
| Titular que atiende | `[...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA]` | `general` | 26 |
| Titular que no atiende | `[...CUENTA_OPERA, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA]` | `general` | 24 |
| Co-titular | `[...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "archivados", "exportar", ...AYUDA]` | `general` | 24 |
| Profesional | `[...CUENTA_ATIENDE, "diagnosticos", "archivados", "exportar", ...AYUDA]` | `mi-agenda` | 10 |
| Profesional con «Configuración» | `[...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "archivados", "exportar", ...AYUDA]` | `general` | 24 |
| Secretaria | `[...CUENTA_OPERA, "archivados", ...AYUDA]` | `mi-perfil` | 6 |
| Secretaria con «Configuración» | `[...CUENTA_OPERA, "sedes", "diagnosticos", "agenda", "servicios", "obras-sociales", "profesionales", "archivados", ...AYUDA]` | `agenda` | 12 |
| Admin | `[...CUENTA_OPERA, "archivados", ...AYUDA]` | `mi-perfil` | 6 |
| Admin con «Configuración» | `[...CUENTA_OPERA, ...DEL_CONSULTORIO, "archivados", ...AYUDA]` | `general` | 21 |
| Facturación | `[...CUENTA_BASE, ...AYUDA]` | `mi-perfil` | 4 |
| Facturación con «Planes y pagos» | `[...CUENTA_BASE, ...AYUDA]` | `mi-perfil` | 4 |
| Soporte | `[...DEL_CONSULTORIO, "archivados", "soporte"]` | `general` | 17 |

`why` de cada fila: se conserva el de hoy y se le agrega la frase del cambio. Mínimo:

- Secretaria / Admin / Titular que no atiende: «SET-1 (D-SET-11): gana "Avisos" por la tarjeta de la sala de espera
  (opera la agenda de todos, `agenda.operateAll`); antes estaba en General, que sin "Configuración" no abre.»
- Secretaria con «Configuración»: «SET-1 (D-SET-25, §10 P7): ya no ve "Datos del consultorio" (todo delicado); entra
  por "Horarios y reglas".»
- Profesional: «SET-1 (D-SET-13): "Diagnósticos" (sus diagnósticos propios) y "Respaldo y exportación" (su carpeta)
  reemplazan a "Mis fichas".»
- Todos los miembros: «SET-1: "Accesos de soporte" es pestaña propia.» y, en 3-T, «SET-3 (D-SET-14): "Seguridad".»
- Soporte: «SET-1: lo mismo que veía, repartido; sin Mi cuenta ni "Accesos de soporte" (no es miembro).»

Bloque «todo apagado»: `OFF_TABS = ["cobros-online", "whatsapp", "directorio", "mercado-pago"]`, sin excepciones
(`kept = (t) => !OFF_TABS.includes(t)`).

**Menús** (los cambia 2-M; los rótulos de 3-T no cambian, solo el destino de «Seguridad de la cuenta»):

```ts
const MENU_ATIENDE = ["Apariencia", "Mi agenda", "Ayuda y soporte", "Turnero online", "Mi perfil", "Mi perfil público",
  "Mi Mercado Pago", "Seguridad de la cuenta", "Cerrar sesión"];
const MENU_NO_ATIENDE = ["Apariencia", "Ayuda y soporte", "Mi perfil", "Seguridad de la cuenta", "Cerrar sesión"]; // igual
const SIDEBAR_ATIENDE = ["Indicadores de Inicio", "Mi perfil", "Seguridad de la cuenta", "Mi agenda", "Ayuda y soporte",
  "Mi Mercado Pago", "Turnero online", "Cerrar sesión"];
const SIDEBAR_NO_ATIENDE = ["Indicadores de Inicio", "Mi perfil", "Seguridad de la cuenta", "Ayuda y soporte", "Cerrar sesión"];
```

«Turnero online» es un `role="menuitem"` con `data-set-link="turnero.propio"` que lleva a `mi-agenda#turnero` y muestra
el estado («Aparecés» / «No aparecés»); reemplaza al bloque `data-own-public-booking`. El «Más» de la PWA no cambia.
`why`: «SET-2 (D-SET-8 y D-SET-12)».

## Anexo B — Alias de URL (`CONFIG_TAB_ALIASES`, literal)

| `from` | `fromHash` | `to` | `toHash` | Lo resuelve | Quién lo emitía |
|---|---|---|---|---|---|
| `mis-fichas` | (cualquiera o ninguno) | `mi-perfil` | `firma` | servidor (`redirect`) y cliente | la barra vieja; favoritos |
| `soporte` | `accesos` | `accesos-soporte` | — | cliente | mail «soporte entró», `lib/support-session-internal.ts:433` |
| `general` | `funciones` | `turnero` | `funciones` | cliente | Plan y uso; avisos con `PATH_HINTS["general#funciones"]` |
| `general` | `portal-paciente` | `politica` | `plazos` | cliente | aviso del Inicio (`portal-windows-notice.tsx:32`) |

Sin alias y a propósito: `?tab=general` sin hash (sigue siendo una pestaña válida), `?tab=soporte` sin hash (Mensajes),
`?tab=cobros-online` (la cuenta), `?tab=usuarios`. Si el lector no ve el destino, cae en su inicial.

## Anexo C — Copy (rioplatense, sin flechas ni «›» dentro de frases)

**Grupos** (`label` · `hint`): Mi cuenta · «Lo tuyo. Lo cambiás vos y nadie más.» — Consultorio · «Quiénes son, dónde
atienden y cómo se ven por fuera.» — Agenda y turnos · «Cuándo se atiende, qué se ofrece y cómo se piden los turnos.» —
Cobros · «Qué se le cobra al paciente, cuándo, y por dónde entra la plata.» — Equipo · «Quién entra al consultorio y
qué puede ver y hacer.» — Suscripción · «Tu plan de Consultorio Online y cómo lo pagás.» — Datos · «Lo archivado, los
respaldos y la salida de tus datos.» — Ayuda · «Hablar con nosotros y ver cuándo entró soporte.»

**Pestañas** (`CONFIG_TAB_LABEL` · `CONFIG_TAB_DESC`):

| Clave | Rótulo | Descripción |
|---|---|---|
| `mi-perfil` | Mi perfil | Tu foto, tu matrícula y cómo firmás. |
| `seguridad` | Seguridad | Cómo entrás a tu cuenta y cómo la protegés. |
| `avisos` | Avisos | Qué te avisamos y en qué dispositivos. |
| `mi-agenda` | Mi agenda | Cómo atendés vos en este consultorio. |
| `mercado-pago` | Mi Mercado Pago | La cuenta donde entra la plata de tus turnos online. |
| `general` | Datos del consultorio | Nombre, datos fiscales, contacto y logo. |
| `sedes` | Sedes y salas | Dónde atienden y qué salas tiene cada sede. |
| `sitio-web` | Sitio web | La página pública del consultorio. |
| `directorio` | Directorio | Aparecer en el directorio público de profesionales. |
| `diagnosticos` | Diagnósticos | Los diagnósticos que el consultorio sumó a los del catálogo. |
| `agenda` | Horarios y reglas | El horario del consultorio y las reglas que heredan todos los profesionales. |
| `servicios` | Servicios | Lo que se ofrece en la agenda y en el turnero. |
| `obras-sociales` | Obras sociales | Con qué coberturas trabaja el consultorio. |
| `profesionales` | Profesionales | La ficha de cada profesional: su agenda, su turnero y sus cobros. |
| `turnero` | Turnero y portal | Los turnos online y lo que el paciente puede hacer solo. |
| `whatsapp` | WhatsApp | Los avisos automáticos por WhatsApp a los pacientes. |
| `politica` | Cancelaciones, seña y ausencias | Las reglas del consultorio, en el orden en que pasan: cancelar, señar, faltar. |
| `cobros-online` | Mercado Pago del consultorio | Las cuentas por donde entra la plata de los cobros online. |
| `usuarios` | Usuarios y permisos | Las personas del consultorio, sus roles y sus permisos. |
| `acceso-hc` | Acceso a la historia clínica | Quién ve los datos de los pacientes y qué pasa con la historia clínica de quien se va. |
| `plan` | Plan y uso | Qué plan tenés, qué incluye y cuánto estás usando. |
| `facturacion` | Facturación | Los cargos de tu suscripción y tus pagos. |
| `archivados` | Archivados | Lo que se archiva no se borra: queda acá y lo podés restaurar. |
| `exportar` | Respaldo y exportación | Copias de tus fichas y el export completo del consultorio. |
| `soporte` | Mensajes con soporte | Escribinos y seguí tus conversaciones con el equipo. |
| `accesos-soporte` | Accesos de soporte | Cuándo entró alguien de soporte a tu consultorio y para qué. |

**Barra:** «Secciones de Configuración» (nombre accesible) · «Configuración» (botón de volver en el celular, con la
flecha como ícono decorativo) · «Apariencia» con la ayuda «Se abre como panel, para ver el cambio en vivo.»

**Alcance** (`ScopeTag`): «Del consultorio» · «Por profesional» · «Tuyo, en todos tus consultorios» · «Tuyo, en este
consultorio» · «En este dispositivo».

**Enlaces de hogar único** (ejemplos; cada sesión completa los suyos con este molde: qué es + dónde se cambia):
«Los plazos para cancelar o cambiar un turno se cambian en Cancelaciones, seña y ausencias.» · «El teléfono, el
WhatsApp y el email se cambian en Datos del consultorio.» · «La descripción se edita en Sitio web.» · «3 de 4
profesionales aparecen en el turnero. Se cambia en la ficha de cada uno.» · «En el turnero: Aparece.» · «Tu consultorio
todavía no tiene logo. Subilo en Datos del consultorio.» · «Avisos de la sala: prendidos. Se cambian en Avisos.»

**Seguridad:**

- Acceso · «Email de acceso» · «Con este email entrás a tu cuenta.» · botón «Cambiar email». Con Google: «Entrás con
  Google: tu email de acceso es el de esa cuenta.»
- Drawer «Cambiar email»: «Email nuevo» · «Tu contraseña actual» · «Te mandamos un link a ese email para confirmarlo.
  Hasta que lo confirmes, seguís entrando con el de siempre.» · «Mandar link». Después: «Te mandamos un link a
  j\*\*\*@dominio. Vence en una hora.» · «Cancelar el cambio».
- «Contraseña» · botón «Cambiar contraseña». Drawer: «Contraseña actual» · «Contraseña nueva» («Mínimo 8 caracteres,
  con una letra y un número.») · «Guardar contraseña». Después: «Listo, cambiaste tu contraseña. Cerramos tu sesión en
  los otros dispositivos.» Debajo del campo: «¿Entrás con Google y nunca creaste una? Te mandamos un link para
  crearla.»
- Errores: «La contraseña actual no es correcta.» · «La contraseña nueva tiene que ser distinta de la actual.» · «Ese
  ya es tu email.» · «Tu sesión venció. Volvé a entrar.» · «El link venció o ya se usó. Pedí el cambio de nuevo desde
  Seguridad.» · el de `rateLimitedMessage`.
- Sesiones · «Cerrar sesión en los otros dispositivos» · «Por si perdiste el celular o entraste desde una compu ajena.»
  · «Cerramos tu sesión en los otros dispositivos. En uno que esté en uso puede tardar hasta una hora.»
- Confirmación: «Vas a cambiar tu email de acceso de j\*\*\*@viejo a nuevo@dominio.» · «Confirmar el cambio» ·
  «Cancelar». Login: «Listo. Entrá con tu email nuevo.» / «Cambiaste tu contraseña. Entrá de nuevo.»

**Mails** (marca de la plataforma; fecha y hora con `lib/datetime-ar.ts`):

| Kind | Asunto | Cuerpo |
|---|---|---|
| `password_changed` | Cambiaste tu contraseña | «La contraseña de tu cuenta se cambió el {fecha} a las {hora}. Si fuiste vos, no tenés que hacer nada. Si no fuiste vos, creá una contraseña nueva ahora y escribinos.» Botón «Crear una contraseña nueva» (→ `/forgot`) |
| `email_change_confirm` | Confirmá tu email nuevo | «Pediste que este sea el email con el que entrás a Consultorio Online. Para confirmarlo, abrí este link con tu sesión iniciada. Vence en una hora. Hasta que lo confirmes, seguís entrando con tu email de siempre. Si no lo pediste, no hagas nada: sin tu sesión, el link no sirve.» Botón «Confirmar el email» |
| `email_change_requested` | Pidieron cambiar el email de tu cuenta | «Alguien con tu contraseña pidió cambiar el email de acceso a {j\*\*\*@dominio}. Si fuiste vos, confirmalo desde el mail que llegó a esa casilla. Si no fuiste vos, tu contraseña la tiene otra persona: cambiala ahora y cerrá las otras sesiones. El cambio no se hace si nadie lo confirma.» Botón «Ir a Seguridad» |
| `email_change_blocked` | Alguien quiso usar este email | «Alguien pidió usar este email como acceso de otra cuenta de Consultorio Online. No cambió nada y no hace falta que hagas nada.» (sin botón) |
| `email_changed` (al viejo) | Tu email de acceso cambió | «Desde ahora se entra a tu cuenta con {j\*\*\*@dominio}. Si no fuiste vos, escribinos ya.» Botón «Escribirnos» (→ `/contacto`) |
| `email_changed` (al nuevo) | Este es tu email de acceso | «Desde ahora entrás a Consultorio Online con este email. Cerramos la sesión en todos tus dispositivos: volvé a entrar.» Botón «Entrar» |

**Portal:** hub «Mi cuenta» (pestaña y título) · secciones «Mis datos», «Avisos», «App», «Legales», «Cuenta» · «Email
de ingreso» («Con este email entrás al portal. Para cambiarlo, escribinos.»). Consultorio: pestaña «Mis datos», título
«Mis datos en {consultorio}», enlace «Mi cuenta» («Tus datos personales, domicilios, avisos y cerrar sesión.»).

## Anexo D — Montajes y props que SET-1 deja cableados (`configuracion-client.tsx`, sesión 1-C)

Todos con los `dynamic` que ya existen (C-SET10.1). «Precableado» = SET-1 lo pasa aunque el panel todavía no lo use,
para que SET-2 no toque el cliente. Para que compile, 1-C agrega la prop **opcional** (solo el tipo, sin usarla) en
`MiPerfilPanel`, `PractitionerPanel` y `ExportPanel`; las de `GeneralPanel` y `UsersPanel` las declaran 1-D1 y 1-D2.

| Pestaña | Qué monta | Props (además de las de hoy) |
|---|---|---|
| `mi-perfil` | `MiPerfilPanel` y, si hay `fichas` y el módulo Evoluciones, `FichasPanel view="firma"` | precableado: `fichas={fichas?.me ?? null}` en `MiPerfilPanel` (para «Usar …», 2-P) |
| `avisos` | `AvisosPanel` y `GeneralPanel view="sala" tenant={null}` | — (2-A mueve la tarjeta y INT-2b saca el segundo montaje) |
| `mi-agenda` | `MiAgendaPanel` | igual; `onGoToAvisos` / `onGoToPerfil` quedan opcionales hasta 2-F |
| `mercado-pago` | `MercadoPagoTab tab="mercado-pago"` | igual |
| `general` | `GeneralPanel view="datos"` | `tenant`, `admin`, `sensitive`, `support`, `logo`, `seesPlan`, `onDirtyChange` |
| `sedes` · `servicios` · `obras-sociales` · `sitio-web` · `directorio` · `whatsapp` · `plan` · `facturacion` · `archivados` | igual que hoy | — |
| `diagnosticos` | `DiagnosticosPanel` (si tiene «Configuración» y el módulo) y `FichasPanel view="diagnosticos"` (si atiende y hay Evoluciones) | — |
| `agenda` | `GeneralPanel view="agenda"` | `tenant`, `admin`, `onDirtyChange` |
| `profesionales` | `PractitionerPanel` | precableado: `bookingPolicy={sensitive ? props.bookingPolicy ?? null : null}` (2-F) |
| `turnero` | `GeneralPanel view="turnero"` | `tenant`, `sensitive`, `support`, `portal`, `seesPlan`; precableado: `practitioners={props.scheduleSummary}` (conteo de 2-G) |
| `politica` | `MercadoPagoTab tab="politica"` | `portal`, `bookingPolicy`, `settings` (puede ser `null`), `previewServicePriceCents`, `support`, `onDirtyChange` |
| `cobros-online` | `MercadoPagoTab tab="cobros-online"` | igual |
| `usuarios` | `UsersPanel` | `showCustody={false}` |
| `acceso-hc` | `GeneralPanel view="acceso-hc"` | `tenant`, `sensitive`, `support`, `selfPractitionerId` (el propio, de `team`) |
| `exportar` | `ExportPanel` (si puede exportar o tiene consultorios bloqueados) y `FichasPanel view="respaldo"` (si atiende y hay Evoluciones) | precableado: `canImport={props.access.tenantAdmin}` en `ExportPanel` («Traer datos», 2-P) |
| `soporte` | `SupportMessagesPanel` | igual |
| `accesos-soporte` | `SupportAccessPanel` | `sessions`, `canEnd` (igual que hoy) |
| `seguridad` (3-T) | `SecurityPanel` | ninguna: pide sus datos al abrir |

Dirty-guard: se conservan los ocho flags de hoy; cada uno lo levanta la vista que está montada, y el aviso nombra la
pestaña **activa** con `CONFIG_TAB_LABEL[tab]`. `PANEL_LOADERS` suma las claves nuevas apuntando a los mismos módulos
(`agenda`, `turnero`, `acceso-hc` → `general-panel`; `politica` → `online-payments-panel`; `accesos-soporte` →
`support-access-panel`; `seguridad` → `security-panel`).
