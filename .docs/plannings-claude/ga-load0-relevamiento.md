# GA · LOAD-0 · Relevamiento del estado de carga (19-nov)

Sesión de **solo lectura** del plan GA (§38). Pedido de Martin: le encanta **A4 «Órbita»** del logo y quiere usarla para un
arreglo pendiente: casi ningún botón muestra que está cargando, sobre todo los de acción y los que redirigen, y la app
parece colgada.

**IDs:** «LOAD» = estado de carga de la UI. **No** es «ENT-LOAD», la prueba de carga en staging de ENT-0 (P-4,
`ga-ent0-auditoria.md:315`). IDs de test: `[GA-LOAD-<sesión><n>]`.

**Método.** Leí `AGENTS.md` §5, `components/ui/button.tsx`, `save-button.tsx`, `hooks/use-save-action.ts`,
`use-light-save.ts`, los ratchets de CF5 (`tests/unit/cf5-save-ratchets.test.ts`, `tests/helpers/save-scan.ts`), las
rondas CF4 y CF5 de AUDIT y A4 en `brand-kit/prototipos/lab-1-logo/index.html:315-324` (markup en `:693`).
Además corrí un escáner propio de solo lectura sobre `app/`, `components/` y `hooks/`, por etiqueta JSX con llaves
balanceadas, igual que `save-scan.ts`. **Los conteos son heurísticos**: los de (b) tienen unos 20 falsos positivos
(copiar al portapapeles, toggles). LOAD-RT tiene que volver a medirlos con su scanner antes de grabar el baseline.

---

## 0. Diagnóstico en una línea

El **guardado** ya está resuelto (CF5: 0/0). Lo que falta es **todo lo que no es guardar**:

- navegar (sobre todo cuando cambia solo la query, como la semana de la agenda);
- redirigir después de una acción;
- los botones secundarios;
- los forms nativos;
- las descargas.

Y donde sí hay estado de carga, la señal es **débil**: cambia el texto, la opacidad baja a 0,7 y el cursor pasa a
`progress`, que en táctil no se ve (`app/globals.css:917`). La percepción de Martin es correcta.

---

## 1. Qué ya está cubierto

| Pieza | Qué hace | Evidencia |
|---|---|---|
| `Button busy` / `busyText` | `disabled` + `aria-busy`; con `busyText` cambia el texto en el mismo render | `components/ui/button.tsx:31-61` |
| CSS de `aria-busy` | cursor `progress` + opacidad 0,7. Deshabilitado sin `busy` = `not-allowed` + 0,5 (CF4 BTN) | `app/globals.css:912-917` |
| `SaveButton` | Tres estados por texto: «Sin cambios» / «Guardando…» / «Guardado ✓», con región `role="status"` | `components/ui/save-button.tsx:4-28, 88-133` |
| `useSaveAction` | El botón tocado dice «Guardando…» en el mismo clic, sin doble clic, nunca «Algo salió mal» | `hooks/use-save-action.ts:14-24`, **103 archivos** |
| `useLightSave` | Lo mismo en turnero, portal, `/invite`, onboarding y login, sin toast ni framer | `hooks/use-light-save.ts:4-12`, **20 archivos** |
| `usePlatformSave` | Lo mismo en Plataforma | `components/plataforma/use-platform-save.ts`, **14 archivos** |
| `AuthSubmit` | «Ingresando…»: un form nativo escucha `submit` y un form con action usa `useFormStatus` | `components/auth/auth-submit.tsx:7-18` (login, signup, forgot, reset) |
| Ratchets de CF5 | `unguardedTransitions` = 0 y `primaryActionWithoutBusy` = 0, fijados (no se regraban) | `tests/unit/cf5-save-ratchets.baseline.json` |
| Navegación con transición | `useTransition` + `router.push` + aviso propio («Buscando…», «Actualizando…», fieldset `aria-busy`) | `biblioteca-client.tsx:100,137,286` · `reportes/report-filter-form.tsx:32,42,55,64` · `cobros-client.tsx:340,367,138` |
| Redirección dura con el pending puesto | Cambiar de consultorio, conectar Mercado Pago, fin de soporte, aceptar invitación | `tenant-switcher.tsx:198-204` · `my-mp-panel.tsx:186-205` · `support-banner.tsx:81,152` · `invite/[token]/accept-button.tsx:41,80` |
| Esqueletos | 29 `loading.tsx` con `PageSkeleton` (`role="status"` + `aria-busy` + texto para lectores de pantalla) y fade de página en `template.tsx` | `components/ui/skeleton.tsx:26-40` · `app/(app)/template.tsx` |

**Números.** 691 `<Button>`, 486 `<button>` crudos y 13 `<SaveButton>`. Entre los `<Button>`, **252 tienen `busy`**:

- 215 con `busyText`;
- 25 con un ternario «…» en el texto;
- **12 con `busy` sin cambio de texto**, que solo bajan la opacidad: `fee-section.tsx:326`, `create-footer.tsx:42`,
  `public-booking-wizard.tsx:607`, `export-button.tsx:61`, `steps-catalog.tsx:156,390,471`, `step-team.tsx:139`,
  `tenant-lifecycle.tsx:177`, `resend-verification.tsx:88`, `word-import-drawer.tsx:306` y `export-download.tsx:143`.

**Punto ciego del ratchet de CF5.** `primaryActionWithoutBusy` solo mira `<Button>` primario, lime, dark o submit
(`tests/helpers/save-scan.ts:174-181`). No ve:

- los **secundarios** (`variant="ghost"`);
- los `<button>` **crudos** (portal, turnero, menús);
- los botones que **no se deshabilitan**.

---

## 2. Huecos, clasificados

| Tipo | Cuántos | Lo más usado | Gravedad |
|---|---|---|---|
| **(a) Navegación sin señal** | 376 `<Link>`/`ButtonLink`/`PathHintLink` y 41 `router.push`/`replace` (solo 3 con transición). **0 indicadores globales.** 12 llamadas a `go()` de la agenda | Flechas de semana/día, vista y filtros de la agenda; menú de cuenta, campana y ⌘K; mini calendario | **Alta** |
| **(b) Acciones sin señal** | **~51** botones secundarios con `disabled={pending}` sin `busy`; 12 `busy` sin texto; ~120 en total según la heurística; ~9 «Reintentar/Recargar» | Seguridad (2FA), descartar en Configuración, moderación y suscripción de Plataforma, portal «Cancelar/Reprogramar turno» | Media-alta |
| **(c) Redirección después de una acción** | **~16** `save.run(…).then(router.push)` donde el «Guardando…» se apaga antes de que llegue la página; ~10 `window.location.assign`, casi todos bien | «Cargar paciente», «Crear ejercicio», import (subir y mapear), onboarding, MFA, «Entrar como soporte» | **Alta** |
| **(d) Forms nativos** | 78 `<form action>`. Sin señal: **14** «Cerrar sesión» por POST, **10** filtros GET (recarga completa) y **~8** server actions en server components | «Cerrar sesión» (sidebar, menús, celular); `/elegir-consultorio`; `/aceptar-terminos`; filtros de Caja, Pacientes y Ocupación | Media |
| **(e) Descargas y exportaciones** | **6** sin señal (cubiertas: HC/ficha y export del consultorio) | Exportar CSV de pacientes, Excel de Reportes, `.ics` de la agenda | Media |
| **(f) Superficies públicas** | Portal 15, auth/onboarding 6, turnero 3, público 1 (de la lista de (b) y (d)). 35 páginas sin `loading.tsx` | Portal: cerrar sesión, «Buscar mis fichas», vincular y turno; login con Google; elegir consultorio | Media |

### 2.a Navegación (el hueco principal)

**Por qué hoy no hay señal.**

- **Cambio de query** (semana de la agenda, filtros, `?step=` del onboarding, listas de Plataforma). Next 14 usa como
  key del boundary el segmento **sin** la query: el `loading.tsx` ya montado no se vuelve a mostrar y React deja la
  pantalla vieja congelada hasta que el server termina. Lo dice `app/(app)/template.tsx:15-16`. La agenda es el peor
  caso:
  - `go()` hace `router.push` sin transición (`components/agenda/agenda-client.tsx:1385-1388`);
  - se usa en 12 lugares;
  - es la pantalla crítica de la Secretaria.
- **`router.push`** no prefetchea. El esqueleto llega recién con el primer byte del server (frío en Vercel: cientos de
  ms). Antes no se ve nada. Hay **38 de 41** sin transición, en `agenda-client:1386`, `booking-drawer/index.tsx:966`,
  `multi-section.tsx:170`, `notifications-bell.tsx:265`, `command-palette.tsx:131`, `mini-calendar.tsx:95`,
  `reception-desk.tsx:262,290`, `planes-client.tsx:179`, `use-debounced-search-param.ts:52`, import, onboarding y
  Plataforma.
- **`<Link>`** a una ruta con `loading.tsx` y prefetch: el esqueleto sale rápido. Pero los links que no estaban en
  pantalla (menús, hojas, popovers) o con `prefetch={false}` repiten el caso anterior.

**Links por área:** workspace 175 · Plataforma 71 · portal 62 · público 39 · auth/onboarding 19 · turnero 10.

### 2.b Acciones fuera de los hooks o sin `busy`

- **Secundarios con `disabled={pending}` sin `busy`** (~51). Se ven «no se puede» (`not-allowed`, 0,5), que es justo lo
  contrario de «está trabajando». Ejemplos:
  - `security-settings.tsx:169,179,196,435` (desactivar la 2FA, regenerar códigos);
  - `insurers-panel.tsx:425,540`, `online-payments-panel.tsx:615`, `site-panel.tsx:611`, `directory-panel.tsx:414`;
  - `payers-editor.tsx:281`, `specialties-editor.tsx:225`, `fichas-panel.tsx:427`, `ficha-form.tsx:810`;
  - `portal-windows-notice.tsx:78`, `backup-setup.tsx:196,240,252`, `evoluciones-view.tsx:708`, `rooms-section.tsx:374,385`;
  - `patient-row-actions.tsx:135`, `desk-actions.tsx:466`, `collect-form.tsx:283`;
  - Plataforma: `subscription-mp-card.tsx:193,207,225,245`, `moderation-actions.tsx:205,301,305,314`,
    `health-board.tsx:77,83,115`, `user-actions.tsx:259,608`;
  - portal: `booking-manage.tsx:270,302,458`, `email-code-form.tsx:244,357`.
- **Archivos cliente que llaman server actions fuera de los tres hooks: 90.** La mayoría son **lecturas** (pickers,
  historiales, «Ver anteriores», cargas diferidas). Sus «Reintentar/Recargar» no avisan: `exceptions-editor.tsx:239`,
  `schedule-editor.tsx:117`, `push-device-card.tsx:271`, `site-panel.tsx:596`, `whatsapp-panel.tsx:315`,
  `displays-drawer.tsx:433`, `absence-fee-card.tsx:352` y `absence-fee-history.tsx:216`.

### 2.c Redirecciones después de una acción

En el patrón `save.run(…).then(o => router.push(…))`, `run` resuelve, `busy` pasa a false y el botón vuelve a «Crear»
mientras la página nueva todavía no llegó. Casos:

- `new-patient-drawer.tsx:157-163`, `create-exercise-drawer.tsx:125`;
- `mapping-step.tsx:77`, `upload-panel.tsx:69`, `discard-button.tsx:33`;
- `steps-basic.tsx:411`, `step-team.tsx:199`;
- `mfa-forms.tsx:89,189`, `verify-access-form.tsx:28,40`, `security-settings.tsx:120`;
- `platform-shell.tsx:211`, `support-button.tsx:118`;
- `address-form.tsx:100,114`, `billing-form.tsx:62`.

Los `window.location.assign` de Mercado Pago, el cambio de consultorio y la invitación **ya** mantienen el pending
(precedente `my-mp-panel.tsx:104-114`).

### 2.d Forms nativos

- **Cerrar sesión** (POST a `/api/auth/sign-out`, sin señal):
  - workspace: `sidebar.tsx:592`, `topbar-account-menu-panel.tsx:151`, `mobile-nav-drawer.tsx:243`,
    `profile-menu.tsx:365`, `idle-warning-modal.tsx:46`;
  - Plataforma: `platform-shell.tsx:167`;
  - auth: `onboarding/page.tsx:63`;
  - portal: `ajustes/page.tsx:117`, `c/[slug]/perfil/page.tsx:116`, `vincular/page.tsx:284`,
    `legal-update-form.tsx:111`, `onboarding-form.tsx:152`, `portal-denied.tsx:39`, `hub-states.tsx:139`.
- **Filtros GET** (recarga completa del documento, sin señal):
  - workspace: `caja-view.tsx:154`, `occupancy-view.tsx:53`, `advanced-filters.tsx:134`, `insurer-filter-select.tsx:26`;
  - Plataforma: `audit-view.tsx:84`, `accounts-list.tsx:111`, `directory-lists.tsx:98`, `inbox-list.tsx:76`,
    `tenant-list.tsx:118`;
  - público: `directory-list.tsx:25`.
- **Server action en un server component, sin `useFormStatus`:** `elegir-consultorio/page.tsx:70`,
  `aceptar-terminos/page.tsx:75`, `plataforma-mfa/shared.tsx:79`, `portal/vincular/page.tsx:171`, `hub-states.tsx:63`,
  `social-buttons.tsx:42` y `wizard/data-step.tsx:147` (Google en el turnero).
- **Cubiertos:** login, signup, forgot y reset (`AuthSubmit`); contacto, ticket, TV y cambio de datos del portal
  (`useFormStatus`); ~30 `action={submit}` de cliente que pasan por `useSaveAction`.

### 2.e Descargas

| Sitio | Hoy |
|---|---|
| Pacientes › Exportar CSV (`app/(app)/pacientes/page.tsx:203-211`) | `<a target=_blank>`: pestaña en blanco hasta que llega el CSV |
| Selección en lote › exportar (`bulk-select.tsx:238`) | `window.open` |
| Reportes › Excel (`app/(app)/reportes/page.tsx:130-135`) | `<a download>` |
| Agenda › `.ics` (`agenda-toolbar.tsx:364`, `agenda-toolbar-sheets.tsx:320`) | `<a target=_blank>` (rápido) |
| Import › reporte CSV (`batch-panels.tsx:52`) | `<a download>` |
| **Cubiertos:** HC (`hc-header-actions.tsx:163-211`, `aria-busy`), ficha (`fichas/download.ts`), export del consultorio (`export-download.tsx`) | `fetch` + blob con `busy` |

### 2.f Superficies públicas

| Superficie | Hoy | Hueco |
|---|---|---|
| Login, signup, forgot, reset | `AuthSubmit` ✓ | Botones de Google/redes (`social-buttons.tsx:43`, POST nativo) |
| Turnero | Wizard con `busy` ✓; «Buscando el primer turno libre…» ✓ | Google en `data-step.tsx:148`; sin `loading.tsx` en `c/[slug]/booking`, `booking/[id]/*`, `pagar/[token]` y `e/[code]` |
| Portal | `useLightSave` ✓ y 5 `loading.tsx` | Cerrar sesión ×7, «Buscar mis fichas» (`hub-states.tsx:63`), turno (`booking-manage.tsx`); sin `loading.tsx` en `bienvenida`, `incorporacion`, `me` y `vincular` |
| Elegir consultorio / Aceptar términos / MFA | — | Server action sin pending (2.d) |

---

## 3. Indicador de navegación global

**No existe.** No hay barra superior, ni `useLinkStatus` (es de Next 15.3+; acá estamos en 14.2.35), ni un listener de
navegación. Lo único parecido son tres `useTransition` locales (§1).

**`loading.tsx`: hay 29.**

- `(app)`: 17. Todas las rutas quedan cubiertas, 4 con un esqueleto heredado que no tiene la forma de la página:
  - `seguimiento/[sessionId]`, que es pesada (172,9 kB);
  - `biblioteca/[slug]`;
  - `planes/[discipline]`;
  - `pacientes/[id]/imprimir`.
- Plataforma: 6. Las 23 páginas heredan; `consultorios/[id]/*` (6 páginas) muestra el esqueleto de la **lista**.
- Portal: 5. `cuenta`: 1.

**Sin ninguno (35 páginas):**

- `(auth)` ×4;
- turnero ×8;
- directorio ×3, legales ×5, sede `/<slug>`, landing, `/contacto`, `/tv`;
- `onboarding`, `elegir-consultorio`, `aceptar-terminos`, `verificar-acceso`, `plataforma-mfa` ×2, `invite`,
  `sin-acceso`, `suspendido`, `cuenta-desactivada`, `mantenimiento`, `auth/confirm/continuar`;
- portal `bienvenida`, `incorporacion`, `me`, `vincular` y `[...rest]`.

**Cuidado al sumar `loading.tsx`.** Un `notFound()` o un `redirect()` dentro del stream rompe:

- en `/diagnostico` da React #310 (AUDIT:3491);
- en el portal, un `notFound` responde 200 (AUDIT:3601 fila 153);
- en `biblioteca` también daba #310 (AUDIT:6669).

Solo se suma donde la página no corta el stream, o con su test.

---

## 4. Propuesta de arquitectura (una sola)

**Principio:** la señal la da **CSS sobre un atributo** y la enciende un **script en línea** del layout. Así cuesta
**0 kB** en los chunks de JS. React solo interviene donde ya está: el `busy` existente y un `useNavigate` mínimo.

### 4.1 A4 como primitiva (`components/ui/orbit-mark.tsx`, server-safe, sin `"use client"`)

- El SVG de A4 sobre el Sello C (`mk-a`): C en `currentColor` y punto lima. Las tres animaciones del prototipo
  (`orbita`, `orbita-cola`, `orbita-punto`, 1,5 s, `lab-1-logo/index.html:316-321`) pasan a `app/globals.css` como
  `@keyframes k-orbit*`.
- Props: `size` (14/16/20/40) y `tone` (`ink` | `onFill`: sobre un botón lime el punto va navy, si no desaparece).
  Siempre `aria-hidden="true"`: el texto lo pone quien lo usa.
- Convención del prototipo (`index.html:14-19`): **el estado base es el final**. Sin animación queda el logo quieto,
  que se sigue leyendo con su texto «Cargando…».
- Lo usan: `PageSkeleton` (A4 de 20 px junto al label, que pasa a verse), la pastilla de navegación y una primitiva
  `<Loading label="Cargando…">` para los 38 «Cargando…» sueltos (28 archivos).

### 4.2 Botones: A4 en todo `aria-busy`, sin tocar el JSX

- La regla `.k-btn[aria-busy="true"]::before` dibuja una A4 de 1em **solo con CSS**:
  - un pseudo-elemento con `conic-gradient` + máscara de anillo para la C, y una capa radial lima para el punto;
  - `@property --k-orbit-arc` estira la cola. Sin `@property` el arco queda fijo.
- `.k-btn` ya es `inline-flex` con `gap: 8px` (`globals.css:451-466`): el `::before` entra como un ícono antes del
  texto.
- Prende **sola** en los 252 `busy`, en `SaveButton`, en `AuthSubmit` (que pasa a poner `aria-busy`) y en todo
  `.k-btn` que el script marque.
- Los botones con CSS module (portal, turnero) la reciben con la clase opt-in `.k-busy`.
- **`Button` no cambia de API.** `busy`/`busyText` siguen siendo el «loading». Una sola mejora: si viene `busy` sin
  `busyText`, el texto se mantiene y el spinner alcanza. Eso cierra los 12 «solo opacidad».
- La opacidad de `aria-busy` sube de 0,7 a 0,85: ahora la señal es el spinner, no el desvanecido.

### 4.3 Navegación global: script en línea + barra en el server

**`lib/nav-progress-script.ts`** (puro, testeable en jsdom) exporta el string del script. Precedente: el `bootScript`
en línea de `app/(app)/layout.tsx:287`; la CSP actual permite `'unsafe-inline'` (`next.config.mjs:122,179,219`).

**El script, unos 1,2 kB crudos, hace:**

1. **Inicio · links.**
   - Escucha `click` en `document`, en fase de **burbuja**: corre después del handler de React del `<Link>`. Si un
     guard de captura hace `stopPropagation`, el evento ni llega, como en `use-unsaved-guard.ts:31-59`.
   - Ignora clics con modificador o botón ≠ 0, `target=_blank`, `download`, otro origen, solo `#hash` y la misma URL.
   - Si pasa: `html[data-nav="loading"]`, `aria-busy="true"` en el `<a>` tocado (un `ButtonLink` muestra su A4 y un
     ítem del sidebar su punto), y «Cargando…» en una región viva siempre montada.
2. **Inicio · forms nativos.**
   - Escucha `submit` en burbuja. Con `!e.defaultPrevented` es una navegación del navegador: «Cerrar sesión», filtros
     GET, login.
   - Pone `aria-busy` en `e.submitter` y prende la barra. Así cubre **(d)** sin tocar los 24 forms.
   - `pageshow` con `persisted` (volver con bfcache) lo apaga.
3. **Inicio programático.** Expone `window.__kNav.start(href)`. Lo llama `useNavigate`.
4. **Fin.**
   - Envuelve `history.pushState`/`replaceState` y escucha `popstate`.
   - Apaga cuando `location.href` ≠ el href del inicio. El router de Next escribe la URL **en el commit**: con
     `loading.tsx`, la barra se apaga cuando aparece el esqueleto (que pasa a ser la señal); con un cambio de query,
     cuando llega la página entera.
   - Un `replaceState` a la misma URL, como el de una revalidación por server action, **no** apaga.
5. **Cancelación.**
   - El evento `k:nav-cancel` lo despacha `useConfirm` al abrirse (dirty-guards de Drawer y de la fila Plan).
   - Tope de 20 s.
   - La barra entra recién a los **100 ms** (`animation-delay` en CSS): un guard que cancela en el mismo tick no llega
     a mostrar nada.

**`components/layout/nav-progress.tsx`** es un server component (0 JS):

- una barra fija de 3 px arriba, la **«estela A4»**: un punto lima guía y una estela sky lo sigue, con el easing de
  `orbita`;
- una **pastilla A4 «Cargando…»** arriba al centro, si la espera pasa de **1 s** (CSS);
- todo oculto salvo con `html[data-nav="loading"]`.

**Dónde se monta.** El script + `<NavProgress/>` van en los layouts de grupo, **nunca en el root** (C-F3.1,
`app/layout.tsx:27-36`):

- `(app)`, `(platform)`, `cuenta` y `onboarding`;
- portal (`app/(portal)/portal/layout.tsx`);
- un `app/(auth)/layout.tsx` nuevo y un layout de `(booking)`. Solo llevan HTML y el script: el guard de C-F7 no se
  toca.

**`hooks/use-navigate.ts`** (unos 15 líneas): `useTransition` + `router.push|replace` + `__kNav.start`. Devuelve
`{ navigate, pending }`. Reemplaza los 41 `router.push`: el `go()` de la agenda pasa a tenerlo y su grilla se atenúa
con `[data-nav] .grid`.

**Next 16 (NX).** La detección de inicio vive en **un solo archivo**. Con NX se cambia por `onRouterTransitionStart`
de `instrumentation-client` y `useLinkStatus`/`onNavigate`, sin tocar los usos.

### 4.4 Redirecciones después de una acción

- **`useSaveAction`**: nueva opción `navigateTo: (data) => href | null`. El `router.push` corre **dentro** de la misma
  transición, así `isBusy(key)` sigue en «Guardando…» hasta el commit de la página nueva. Es el patrón documentado de
  Next 14, que ya se usa en `cobros-client.tsx:367`.
- Los ~16 `.then(router.push)` migran a esa opción. `useLightSave` y `usePlatformSave` reciben la misma.

### 4.5 Forms con server action, descargas y esqueletos

- **`components/ui/submit-button.tsx`** generaliza `AuthSubmit`: `useFormStatus` para la action y el listener de submit
  para el form nativo, con `aria-busy` y `busyText`. Va a los ~8 forms con server action de los server components.
  `AuthSubmit` queda como re-export.
- **`components/ui/nav-form.tsx`** generaliza `report-filter-form.tsx`: intercepta el GET y navega con `useNavigate`.
  Los 10 filtros pasan a navegación SPA, sin recargar el shell.
- **`components/ui/download-button.tsx`**: `fetch` + blob con «Preparando…», errores legibles y el código **cargado al
  clic** (`import()`). Sigue el precedente `components/fichas/download.ts:1-12` y va a los 5 de 2.e. El `.ics` queda
  como `<a>` en la allowlist: es instantáneo.
- **`loading.tsx` nuevos:**
  - con forma propia: `seguimiento/[sessionId]`, `biblioteca/[slug]`, `planes/[discipline]`,
    `plataforma/consultorios/[id]`;
  - simples: `elegir-consultorio`, `onboarding`, turnero `c/[slug]/booking` y `pagar/[token]`, después de chequear
    `notFound`/`redirect` (§3).

### 4.6 Accesibilidad y reducir movimiento

- `aria-busy` en el control que trabaja.
- Región `role="status"` **siempre montada**, con el texto puesto por el script (no se monta junto con su texto, por
  lo que dice `save-button.tsx:27-28`).
- A4 `aria-hidden`.
- Con `prefers-reduced-motion: reduce` (bloque de `globals.css:850`):
  - sin rotación ni estela;
  - la barra queda llena y quieta;
  - la pastilla muestra la A4 quieta + «Cargando…»;
  - el botón muestra el logo quieto + `busyText`.

  El estado final dice «Cargando…» igual.

### 4.7 La regla y su ratchet

Nuevo archivo `tests/unit/ga-load-ratchets.test.ts` + `.baseline.json`, al estilo de CF5: los números solo bajan y la
adopción por área deja cada archivo en 0. Escáneres en `tests/helpers/load-scan.ts`, que reusan `readJsxOpenTag` y
`jsxAttr`.

| Contador | Qué cuenta | Baseline estimado | Escape |
|---|---|---|---|
| `actionWithoutBusy` | Cualquier `<Button>`/`<button>` (**todas** las variantes) con `disabled`/`aria-disabled` por pending y sin `busy`/`aria-busy`; o con `onClick` que contiene `.run(` sin `busy` | ~55 | `busy-ok:` |
| `rawRouterNav` | `router.push(`/`router.replace(` fuera de `hooks/use-navigate.ts` | 41 | `nav-ok:` |
| `navAfterSave` | `.then(` con `router.push` después de un `run(` | ~16 | — |
| `serverFormWithoutPending` | `<form action={fn}>` sin `SubmitButton`/`useFormStatus`/hook | ~8 | — |
| `nativeGetForm` | `<form method="get" action="/…">` | 10 | — |
| `downloadWithoutBusy` | `<a … download>`, `href="/api/…export"`, `window.open("/api/` | 6 | allowlist con motivo (`.ics`) |
| `pageWithoutLoading` | `page.tsx` de `(app)`, `(platform)`, portal, `cuenta` y `onboarding` sin `loading.tsx` propio o heredado | 0 (fijado) | allowlist con motivo (#310, 404) |

El ratchet de CF5 `primaryActionWithoutBusy` queda: es un subconjunto. Se fija en 0 cuando los conteos llegan a 0,
como en CF5b.

---

## 5. Presupuesto de bundle

`/agenda` = **179,9/180** (AUDIT:5119, ARCHITECTURE:4806). Solo cuentan los `.js` del first load
(`scripts/check-bundle-budget.mjs:46-50`): **el CSS y el HTML no cuentan**.

| Pieza | Dónde vive | JS gz en `/agenda` |
|---|---|---|
| Keyframes A4, `::before` del botón, barra y pastilla | `app/globals.css` | **0** (≈0,7 kB gz de CSS global) |
| Script de navegación | En línea en el layout (HTML) | **0** (≈0,6 kB gz por documento) |
| `<NavProgress/>` + `<OrbitMark/>` en server components | Layouts y `loading.tsx` | **0** |
| `useNavigate` (`go()` de la agenda) | `hooks/use-navigate.ts` | +0,1 |
| `navigateTo` en `useSaveAction` | `lib/save-action-core.ts` | +0,1 |
| `k:nav-cancel` en `useConfirm` | 1 línea | ~0 |
| `DownloadButton` | Import al clic | 0 en el first load |
| **Total `/agenda`** | | **≈ +0,2 kB → 180,1: se pasa** |

**Cómo no pasarse.**

1. **LOAD-BX** corre `npm run perf:bundle -- --explain /agenda` y libera **≥ 0,5 kB** con un `import()` diferido de
   algo que no pinta en el primer cuadro (como ZF4 con la campana y `useConfirm`, AUDIT:2934).
2. Nada nuevo en el root (C-F3) ni componentes cliente en la barra.
3. `OrbitMark` nunca en un client component del shell. Dentro de botones va solo por CSS.
4. Si `--explain` no encuentra 0,5 kB, la alternativa es subir el tope del workspace a 181 (decisión 3).

`/pacientes/[id]` está en 178,1: entra. Turnero ≤ 135 (máx. 123,9), portal ≤ 125 (máx. 114,7) y públicas ≤ 120: el
script en línea no les suma JS.

---

## 6. Partición en sesiones

Reglas (AGENTS §2, CLAUDE.md): **un dueño por archivo y por ola**, ≤ 3 sub-tareas y ≤ ~6 archivos por sesión, tests
primero.

**Archivos seriales (un solo dueño en toda la tanda):** `app/globals.css` (LOAD-K), `components/ui/button.tsx` (LOAD-K),
`hooks/use-save-action.ts` + `lib/save-action-core.ts` (LOAD-NAV) y los layouts (LOAD-MNT). **Sin migración.**

**Costo.** Son 2 corridas de ≤ 10 agentes cada una (regla global). Antes de lanzar se avisa la cantidad y un costo
estimado.

### Ola W0 · cimientos (en paralelo)

| Sesión | Archivos | Tests primero |
|---|---|---|
| **LOAD-K** | `components/ui/orbit-mark.tsx` (nuevo) · `app/globals.css` · `components/ui/button.tsx` · `components/ui/skeleton.tsx` · `lib/nav-progress-script.ts` (nuevo) · `components/layout/nav-progress.tsx` (nuevo) | `[GA-LOAD-K1]` el script ignora modificadores, `_blank`, `download`, otro origen, `#hash` y la misma URL · `K2` marca `data-nav` y `aria-busy` en el `<a>` · `K3` apaga con push/replace a otra URL y no con un `replaceState` a la misma · `K4` `k:nav-cancel` y tope de 20 s · `K5` submit nativo sí, con `defaultPrevented` no; `pageshow` lo resetea · `K6` `OrbitMark` con `aria-hidden` y `PageSkeleton` con label visible · `K7` bloque de reduce motion apaga `k-orbit*` y `k-navprog*` · `K8` `Button busy` sin `busyText` conserva el texto (render) |
| **LOAD-RT** | `tests/helpers/load-scan.ts` · `tests/unit/ga-load-ratchets.test.ts` · `.baseline.json` | `[GA-LOAD-RT1..7]` self-test de cada escáner (positivos, negativos y escapes) y baseline medido |
| **LOAD-BX** | Lo que diga `--explain /agenda` (no toca layouts, `globals.css` ni `button.tsx`) | `[GA-LOAD-BX1]` el módulo diferido no está en el first load (al estilo de `cf5-zf7-shell-chunks`) |

### Ola W1 · montaje y primitivas

| Sesión | Archivos | Tests primero |
|---|---|---|
| **LOAD-MNT** | `app/(app)/layout.tsx` · `app/(platform)/layout.tsx` · `app/cuenta/layout.tsx` · `app/onboarding/layout.tsx` · `app/(portal)/portal/layout.tsx` · `app/(auth)/layout.tsx` (nuevo); el de `(booking)` va como handoff si pasa de 6 | `[GA-LOAD-MNT1]` cada layout monta script + `NavProgress` una vez · `MNT2` el root no lo monta (C-F3) · `MNT3` `public-surface-imports` sigue verde |
| **LOAD-NAV** | `hooks/use-navigate.ts` (nuevo) · `hooks/use-save-action.ts` · `lib/save-action-core.ts` · `hooks/use-light-save.ts` · `components/plataforma/use-platform-save.ts` · `components/ui/confirm-dialog.tsx` | `[GA-LOAD-NAV1]` `pending` hasta el commit (router doble) · `NAV2` `navigateTo` mantiene `isBusy(key)` hasta navegar y no navega con error · `NAV3` `useConfirm` despacha `k:nav-cancel` · `NAV4` `__kNav` ausente no rompe |
| **LOAD-SUB** | `components/ui/submit-button.tsx` · `components/auth/auth-submit.tsx` · `components/ui/nav-form.tsx` · `components/reportes/report-filter-form.tsx` · `components/ui/download-button.tsx` | `[GA-LOAD-SUB1..5]` `useFormStatus`, submit nativo, NavForm sin recarga, descarga con errores 413/429/503 legibles (reusa `downloadErrorMessage`) y import al clic |
| **LOAD-SKL** | 6 `loading.tsx` nuevos (§4.5) | `[GA-LOAD-SKL1]` ninguna de esas páginas llama `notFound`/`redirect` en el stream, o tiene su test de status |

### Ola W2 · adopción por área (cada sesión deja sus archivos en 0)

| Sesión | Área y archivos principales |
|---|---|
| **LOAD-AG** | `agenda-client.tsx` (`go()` → `useNavigate`, grilla atenuada) · `booking-drawer/index.tsx:966` · `multi-section.tsx` · `collect-form.tsx` · `occupancy-view.tsx` (NavForm) · `reception-desk.tsx` |
| **LOAD-PAC1** | `pacientes/page.tsx` (descarga) · `bulk-select.tsx` · `advanced-filters.tsx` · `insurer-filter-select.tsx` · `patient-row-actions.tsx` · `new-patient-drawer.tsx` |
| **LOAD-PAC2** | import: `mapping-step`, `upload-panel`, `discard-button`, `batch-panels` · `exercise-share-ways` · `evoluciones-view` |
| **LOAD-CFG** | Configuración, ~12 archivos de 2.b: en **dos** sesiones, o **dentro de SET** (decisión 6) |
| **LOAD-SHL** | `security-settings` · `two-factor-challenge` · `verify-access-form` · `command-palette` · `notifications-bell` · `mini-calendar` |
| **LOAD-PLT1/2** | Plataforma: `subscription-mp-card`, `moderation-actions`, `health-board`, `user-actions`, `platform-shell`, `support-button`, `catalog-admin`, `exercise-admin`, `user-search` y 5 listas (NavForm) |
| **LOAD-PUB** | `elegir-consultorio`, `aceptar-terminos`, `plataforma-mfa/shared`, `vincular`, `hub-states`, `booking-manage`, `email-code-form`, `address-form`, `billing-form`, onboarding (`step-nav`, `steps-basic`, `step-team`): en dos sesiones |
| **LOAD-MISC** | `caja-view` (NavForm) · `reportes/page.tsx` (descarga) · `fichas` (`backup-setup`, `ficha-form`) · `sala` (`desk-actions`) · `dashboard` (`portal-windows-notice`) |

### Ola W3 y cierre

- **LOAD-E2E** (Playwright, red lenta emulada). `[GA-LOAD-E2E1..6]`:
  1. clic en el sidebar → barra en < 150 ms → esqueleto;
  2. flechas de semana → barra hasta el cambio de semana;
  3. «Cargar paciente» → «Guardando…» hasta la ficha;
  4. cerrar sesión;
  5. con reduce motion emulado, «Cargando…» visible y sin animación;
  6. un dirty-guard que cancela no deja la barra prendida.
- **LOAD-PERF**: `perf:bundle` sin excesos.
- **Cierre Z** (ZA/ZB/ZG/DOC de LOAD).

---

## 7. Decisiones para Martin

| # | Decisión | Recomendación |
|---|---|---|
| 1 | Forma del indicador global | **Barra «estela A4»** arriba (punto lima que guía) y **pastilla A4 «Cargando…»** si pasa 1 s |
| 2 | A4 dentro de los botones que cargan | **Sí, en todos y automático por CSS** (los 252 `busy` + lo que marque el script), sin cambiar la API de `Button` |
| 3 | `/agenda` en 179,9/180 | **Liberar ≥ 0,5 kB con `--explain` (LOAD-BX)**; subir el tope del workspace a 181 solo si no aparece |
| 4 | Filtros GET (Caja, Pacientes, Ocupación y 5 de Plataforma) | **Pasarlos a navegación SPA con `NavForm`**: hoy recargan el documento entero |
| 5 | Descargas CSV/Excel | **`fetch` + blob con «Preparando…»**, salvo el `.ics` (instantáneo, en la allowlist) |
| 6 | Cuándo | **Núcleo (W0-W1) + agenda, pacientes y shell ya, antes de SET**; la adopción de Configuración entra en SET, con el ratchet que la vigila |
| 7 | Next 16 (NX) | **No esperar**: la detección vive en un solo archivo y con NX pasa a `onRouterTransitionStart`/`useLinkStatus` |
| 8 | Geometría de A4 | **Construirla sobre el Sello C** (`mk-a`). Si D-GA-15 elige el monograma CO, se cambia solo `orbit-mark.tsx` y los keyframes |
| 9 | Superficies públicas | **Script en línea en `(auth)`, turnero y portal** (0 JS); la landing y la sede no (C-F3, son estáticas) |
| 10 | IDs | **Sumar a CLAUDE.md** que «LOAD-*» / `[GA-LOAD-*]` no es «ENT-LOAD» (prueba de carga, P-4) |
