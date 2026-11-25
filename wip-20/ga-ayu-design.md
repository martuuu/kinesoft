# GA · AYU — centro de ayuda, FAQ y manual por rol con capturas · diseño técnico

> Corrida 7 del plan «GA» (`~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` §6.2, §2b «Ayuda», §9b, §10),
> brief común `.docs/plannings-claude/ga-corridas-6-7-brief.md`. Escrito el 20-nov-2026 leyendo el código de la rama
> `refactor-landing-social-manual` (entre `c43c8e6a` y `44983058`; el commit del medio, SLUG-UX, no toca ningún archivo
> citado acá salvo `lib/onboarding-logic.ts`, cuya línea se volvió a mirar). **Solo diseño: no se tocó la app, no se
> corrió build ni dev.**
> El diseño de SET (`wip-20/ga-set-design.md`) todavía no existía al escribir esto: lo de Configuración se apoya en
> `.docs/plannings-claude/ga-set0-configuracion.md` (SET-0) y queda marcado «★SET» donde depende de lo que SET cierre.
> IDs: sesiones `AYU-K / AYU-P / AYU-C / AYU-2A..2D / AYU-CAP1..2 / AYU-3a..3c / AYU-ZA…`; tests `[GA-AYU-<sesión><n>]`;
> decisiones con default `D-AYU-n` (§9); contratos `C-AYU1..9` (§1.9).

## Resumen

- **Contenido como datos tipados** en `lib/ayuda/` (un archivo por artículo): cuatro bloques (`p`, `pasos`, `nota`,
  `captura`), tres tokens de texto (`[[lugar:…]]`, `[[ui:…]]`, `[[art:…]]`) y tres banderas (`requiere`, `modulo`,
  `vertical`). Ningún rótulo de la app se escribe a mano si existe una fuente: sale de `PATH_HINTS`, `NAV_ITEMS` o el
  nav del portal.
- **Todo estático.** `/ayuda` (portada Guiada + manual completo al final), `/ayuda/<área>`, `/ayuda/<área>/<slug>`,
  `/ayuda/rol/<rol>` (portada Manual por rol). La «ayuda según quién está logueado» se resuelve con **el link** que arma
  la app (el server ya sabe el rol): `/ayuda/rol/secretaria`, `…?como=secretaria&plan=consultorio&tipo=kine`. La página
  no lee cookies ni sesión.
- **Buscador sin dependencias:** isla de ≤ 3 kB que pide `/ayuda/indice.json` al enfocar; `help_search` manda solo la
  cantidad de resultados.
- **Capturas:** `npm run capturas` sobre el arnés E2E, consultorio demo de `lib/demo-data.ts`, reloj corrido a
  `DEMO_NOW`, Chrome con DPR 2, WebP codificado por el propio Chrome (sin `sharp`), nombre con hash, ≤ 60 kB c/u y
  ≤ 20 MB en total. Cada captura afirma en pantalla los rótulos `[[ui:…]]` del paso antes de disparar.
- **84 artículos en 8 áreas, ~262 capturas.** AYU-1 (modelo → páginas ∥ arnés), AYU-2 en 4 lotes de redacción + 2 de
  capturas, AYU-3 (enlaces y FAQ), AYU-Z. Los lotes que nombran Configuración van **después de SET**.

---

## §0 · Relevamiento (`archivo:línea`)

### 0.1 Lo que ya existe de la ayuda

| Qué | Dónde | Nota |
|---|---|---|
| Layout de la ayuda: `MarketingShell surface="ayuda"` + `GaMount` | `app/(ayuda)/ayuda/layout.tsx:22-29` | Server, sin cookies ni headers; «si la ayuda necesita algo propio adentro, lo define AYU» (`:14-15`) |
| `/ayuda` esqueleto, `force-static`, `robots: { index: false }` literal | `app/(ayuda)/ayuda/page.tsx:11-16` | El literal hay que sacarlo cuando el registro pase a indexable (lo cruza `[GA-LOAD-ZF4-6]`, `tests/unit/ga-seo-k.test.ts:120-146`) |
| 404 estático de la ayuda | `app/(ayuda)/ayuda/not-found.tsx:18-29` | Con `dynamicParams = false` un param no generado lo responde el 404 del root (`:15-16`) |
| Shell: `<main>` sin relleno, `HEADER_ON_CLARO` para abrir sobre fondo claro | `components/marketing/shell.tsx:16-22, 26, 30-43` | Un solo `<h1>` por página |
| Ruta `/ayuda` en el registro: `NOINDEX_UNTIL_BLOCK`, `block: "AYU"`, `ga4: "subtree"`, sitemap anotado `{ priority: 0.7, weekly }` | `lib/marketing/routes.ts:243, 298-310` | «Los artículos los lista AYU-1 desde `lib/ayuda/`» (`:308`) |
| «`indexable` manda sobre el `robots` de la página» | `lib/marketing/routes.ts:21-27` | |
| Migas, sitemap y lista blanca de GA4 desde el registro | `lib/marketing/routes.ts:478-492, 495-502, 505-520` | `breadcrumbTrail` solo conoce rutas registradas |
| `articleJsonLd` (`TechArticle` por defecto, titular ≤ 110, fechas, imagen), `breadcrumbJsonLd`, `faqPageJsonLd`, `itemListJsonLd`, `jsonLdHtml` | `lib/seo/jsonld.ts:186-214, 174-184, 161-171, 217-234, 244-250` | `websiteJsonLd` sin `SearchAction` a propósito (`:100`) |
| `pageMetadata` (canónica absoluta, `ogType: "article"`, `noindex` → `index:false, follow:true`) | `lib/seo/metadata.ts:33-45, 73-110` | Título con « · <marca>»; el registro pide ≤ 44 caracteres (`routes.ts:67`) |
| `faqItems()` (fuente única de la FAQ comercial; ids cortos para GA4) | `components/landing/faq.tsx:26-36, 38-94` | La llama `app/page.tsx:66` |
| GA4: `help_search: { results: int 0..50 }`, `faq_open`, `gaAttrs`, `track()` | `lib/analytics/events.ts:69, 93-95, 149-155`; `lib/analytics/track.ts:19-29` | El `page_location` sale sin consulta salvo `utm_*` (`lib/analytics/inline-script.ts:178`) |
| CSP de GA4 ya cubre `/ayuda` y su subárbol; `SHELL_LAYOUTS` ya tiene `"(ayuda)/ayuda"` | `next.config.mjs:302, 420` | |
| `ayuda` ya es slug reservado de consultorio | `lib/onboarding-logic.ts:54` | |
| Grupo de bundle `public` (≤ 120 kB) incluye `/ayuda(/…)` | `scripts/bundle-groups.mjs:59` | |
| Guards que ya esperan la ayuda: superficie pública (`app/(ayuda)/`, `components/ayuda`, nombra `components/ayuda/search.tsx`) y claims (`app/(ayuda)/`, `components/ayuda`) | `tests/unit/public-surface-imports.test.ts:89-92, 109-114, 200-216`; `tests/unit/public-claims.test.ts:113-117, 145` | **`lib/ayuda/` no está en el alcance de `public-claims`** (ver C-AYU8) |

### 0.2 Lugares y rótulos

| Qué | Dónde |
|---|---|
| 21 pestañas de Configuración y sus rótulos | `lib/path-hints.ts:25-47, 55-77` |
| `PathHint { label, within?, href }`, secciones con ancla, lugares fuera de Configuración, `PathHintKey`, `PATH_HINTS` | `lib/path-hints.ts:92, 110-135, 142-147, 149, 151-155` |
| `pathHintText` («Profesionales, en Configuración»), `pathHintFor` (falla cerrado) | `lib/path-hints.ts:161-163, 177-179` |
| `[CF5-B1]`: cada `href` de `PATH_HINTS` existe (pestaña con el mismo rótulo que la barra, ancla en su panel, página) | `tests/unit/cf5-path-hints.test.ts:99-157` |
| Ratchet de separadores («→», «›» entre palabras) en `app/`, `components/`, **`lib/`**, `hooks/`, en **0** | `tests/unit/cf5-path-separators.test.ts:36` |
| Nav de la app: `NAV_ITEMS` (href, label, `module`, `capability`, `anyCapability`, `onlinePaymentsOnly`, `memberOnly`) y `navFor` (puro) | `lib/nav.ts:83-176, 198-204` |
| Pestañas del perfil del paciente | `components/patients/profile/types.ts:47-69` |
| Nav del portal: consultorio (Inicio · Turnos · Tratamiento/Documentos · Pagos · Perfil) y hub (Inicio · Consultorios · Perfil · Ajustes) | `lib/portal-nav.ts:99-103, 145-166, 169-178` |
| Rutas del portal | `lib/portal-paths.ts:43-268` |
| Rótulo del rol ASSISTANT en la app: «Secretario/a» | `lib/role-label.ts:28` |

### 0.3 Mapa por rol

| Qué | Dónde |
|---|---|
| 12 perfiles (`PROFILES`) y los 7 del contrato | `tests/unit/cf6d-feature-map.test.ts:145-168` |
| `MAP` (pestañas en orden, inicial, menú de cuenta, barra lateral, «Más», `why`): **constante local del test, no exportada** | `tests/unit/cf6d-feature-map.test.ts:272-414` |
| `gatesFor` se compila desde la fuente del loader (es privado) | `tests/unit/cf6d-feature-map.test.ts:99-131` |
| «Todo apagado»: qué cae con el entorno de prod | `tests/unit/cf6d-feature-map.test.ts:463-489` |
| `visibleConfigTabs` vive en un archivo `"use client"` | `components/configuracion/controls.tsx:1, 117, 167` |
| `capabilitiesForMember` (puro) | `lib/capabilities.ts:325` |
| Matriz de módulos por plan y vertical, `modulesFor`, `minimumPlanFor`, rótulos de plan y vertical | `lib/tenant-modules.ts:76-106, 165, 206, 388, 394` |
| El layout de la app ya resuelve el `role` del miembro | `app/(app)/layout.tsx:115-171` |
| Archivo serial de la corrida | brief «Reglas duras»: `tests/unit/cf6d-feature-map.test.ts`, `lib/path-hints.ts`, `lib/marketing/routes.ts`, `app/sitemap.ts`, `next.config.mjs` |

### 0.4 Entradas desde la app y el portal

| Qué | Dónde |
|---|---|
| `PageHeader` (eyebrow, title, description, actions): server-safe, 29 usos | `components/ui/page-header.tsx:12-33` |
| Agenda y Sala **no** usan `PageHeader`: barra propia, `"use client"`, `<h1>` adentro | `components/agenda/agenda-toolbar.tsx:1, 215`; `components/sala/sala-header.tsx:1, 85` |
| `/agenda` en 178,4 kB de 180 (baseline); crecimiento máximo 10 % | `scripts/bundle-baseline.json:2`; `scripts/bundle-groups.mjs:70`; `scripts/check-bundle-budget.mjs:24` |
| «Ayuda y soporte» de los tres menús → `SUPPORT_HELP_HREF = "/configuracion?tab=soporte"` | `components/layout/shell-links.ts:9`; `topbar-account-menu-panel.tsx:104-105`; `components/global/profile-menu.tsx:335`; `components/layout/mobile-nav-drawer.tsx:212-213` |
| Contacto del consultorio en el portal (WhatsApp y Llamar; sin «Cómo llegar») | `components/portal/profile/clinic-contact.tsx:7, 28-54`; montado en `app/(portal)/portal/c/[slug]/perfil/page.tsx:115` |
| Header y barra del consultorio en el portal | `app/(portal)/portal/c/[slug]/layout.tsx:115-124` |
| Portal ≤ 125 kB; perfil del consultorio en 114,5 | `scripts/bundle-groups.mjs:63`; `scripts/bundle-baseline.json:58` |
| Soporte: `supportEmail()`, `contactHref(motivo)` → `/contacto?motivo=…` (siempre termina en ticket) | `lib/support-contact.ts:22-25, 37-43` |
| Motivos de `/contacto` (no hay uno propio de paciente; D-GA-12 lo difiere) | `lib/support-ticket-sources.ts` (`TICKET_MOTIVO`); `app/contacto/page.tsx:31-45, 115-148` |
| Variables públicas de soporte: hoy solo `NEXT_PUBLIC_SUPPORT_EMAIL` | `lib/env.ts:104` |
| El middleware corre sobre todo lo que no excluye el matcher (los estáticos de `public/` incluidos) | `middleware.ts:297` |

### 0.5 Arnés E2E y datos de demo

| Qué | Dónde |
|---|---|
| Config de Playwright: `next build && next start`, server en UTC, browser en AR, `workers: 1`, proyectos `setup` / `chromium` / `mobile-390` / `tablet-1024` / `desk-small` | `playwright.config.ts:19-93` |
| Server del E2E: GoTrue falso por HTTP + build + start en un proceso; **aborta si la base no es local**; pisa todo lo que tiene efecto externo (`MP_CONNECT_MODE=fake`, `WHATSAPP_MODE=fake`, `SAAS_BILLING_MODE=mp`…) | `tests/e2e/support/start-server.mjs:52-69, 249-320, 338-342` |
| `E2E_APP_DIR` (copia aislada) y `E2E_SKIP_BUILD=1` | `tests/e2e/support/start-server.mjs:25-27, 50` |
| Puertos por variable (`E2E_PORT`, `E2E_AUTH_PORT`); **el directorio de estado es fijo** | `tests/e2e/support/e2e-constants.mjs:11-14, 26-28` |
| Datos de la corrida con la factory, nunca seeds; guard de base local | `tests/e2e/global-setup.ts:48-51, 57-69, 191-200` |
| Login por el form real y `storageState` | `tests/e2e/auth.setup.ts:10-19`; `tests/e2e/support/plans.ts:134` (`loginAs`) |
| Factory: `createEphemeralTenant` (slug `test-<s>`, usuarios `test-user-<s>@test.local`, «Kine <s>», «Staff <ROL> <s>»), `addPractitioner`, `addStaff`, `addPatient`, `addService`, `addInsurer`, `addRoom`, `deleteTenantDeep`, `sweepOrphanTestTenants` (solo `test-`) | `tests/helpers/tenant-factory.ts:302-345, 409, 445, 471, 501, 519, 541, 88, 616-640` |
| `tests/helpers/gotrue-fake.ts` es el fake **en memoria** de los unit (S1..S19); el del E2E es el HTTP de `start-server.mjs` | `tests/helpers/gotrue-fake.ts:2-17` |
| El verificador local de sesión **rechaza un token «emitido en el futuro»** | `lib/session-jwt.ts:45, 77` |
| Elenco ficticio: consultorio, 3 profesionales, 5 servicios, 13 pacientes, semana del 16 al 20-nov-2026, «ahora» = jueves 19 a las 09:40, turnos, plan, ejercicios, caja | `lib/demo-data.ts:55-62, 77-105, 120-126, 143-157, 164-176, 262, 329, 371, 398-438` |
| Reglas del elenco: nadie real, coberturas y DNI inventados, **sin mails**, plata en centavos, fechas fijas | `lib/demo-data.ts:9-28` |
| Playwright 1.63.0; **no hay `sharp`** en el proyecto; Vitest solo toma `tests/unit/**`; `tsc` incluye `**/*.ts` | `package.json:87`; `vitest.config.ts`; `tsconfig.json:22-23` |

### 0.6 Prototipo aprobado

`brand-kit/prototipos/ayu-0-ayuda/` (`NOTAS.md`): portadas A «Manual» y B «Guiada», artículo «Dar un turno desde la
agenda» (7 pasos, «Para quién es», «Dónde está», aro lima con el número del paso, pie «Datos ficticios», paso de plan
superior atenuado), página por rol («Lo que ves», «Lo que no ves, y por qué», «Tu primer día»), ayuda del paciente
(pública y dentro del portal) y «¿Cómo funciona?» (A · pestaña nueva, recomendada). Elecciones de Martin (§2b del
plan): **Manual dentro de la app, Guiada en la pública; ayuda por rol según quién está logueado; manual completo al
final; soporte de lunes a viernes de 8 a 17; el teléfono se suma después.** Las dudas 3, 4, 7, 8, 10 y 11 de las NOTAS
siguen abiertas: van como D-AYU con default (§9).

---

## §1 · Modelo de contenido

### 1.1 Archivos de `lib/ayuda/`

```
lib/ayuda/
  tipos.ts                 tipos (este §)
  slugs.ts                 AYUDA_SLUGS: la lista cerrada de áreas y slugs (solo datos; lo importan como TIPO la app y el portal)
  areas.ts                 las 8 áreas: id, número, título, bajada, banderas
  roles.ts                 los 5 roles: rótulo, perfil principal, «Tu primer día», «Lo de todos los días»
  rol-de.ts                ayudaRolDe(membership) → rol de la ayuda (puro; lo usa el server de la app)
  lugares.ts               LugarKey y lugar(k): resuelve el rótulo real desde su fuente
  flags.ts                 ayudaFlags() (lee el entorno, server) + TODO_PRENDIDO / TODO_APAGADO
  inline.ts                parseInline(): tokens [[lugar:…]] [[ui:…]] [[art:…]]
  filtro.ts                publicado(), bloquesVisibles(), chipsDe(), queVe()
  indice.ts                ARTICULOS (junta los 8 índices de área) + articulo(id), porArea(), porRol()
  rutas.ts                 articuloPath(), areaPath(), rolPath(), migas, entradas del sitemap
  href.ts                  helpHref(): SOLO tipos importados (cero bytes en el cliente)
  pantallas.ts             PANTALLA_AYUDA: pantalla de la app → artículo (lo importan páginas server)
  buscar.ts                normalizar(), puntuar(), buildSearchIndex() (puro; la isla importa las dos primeras)
  faq.ts                   ayudaFaq(): faqItems() + preguntas por rol
  contexto-script.ts       buildAyudaContextScript(): el script en línea de «quién mira»
  capturas.ts              lectura tipada del manifest
  capturas.manifest.json   GENERADO por el arnés (se commitea)
  areas/<area>/index.ts    ARTICULOS del área (dueño: la sesión del lote)
  areas/<area>/<slug>.ts   un artículo
```

Por qué `lib/` y no `content/` (plan §6.2): hereda `cf5-path-separators` (0 separadores escritos), `design-tokens`
(sin hex) y el `tsc` del repo. Nada de MDX ni Markdown: no hay parser en el bundle ni en el build.

### 1.2 Tipos

```ts
// lib/ayuda/tipos.ts
import type { SaasPlan, TenantVertical } from "@prisma/client";
import type { TenantModule } from "@/lib/tenant-modules";
import type { LugarKey } from "./lugares";
import type { ArticuloId, AyudaAreaId } from "./slugs";

export const AYUDA_ROLES = ["titular", "profesional", "secretaria", "facturacion", "paciente"] as const;
export type AyudaRol = (typeof AYUDA_ROLES)[number];
export type AyudaRolStaff = Exclude<AyudaRol, "paciente">;

/** Funciones que dependen del ENTORNO del deploy (no del plan del consultorio). Apagada ⇒ no se publica. */
export const AYUDA_REQUIERE = [
  "mercadoPago",     // mpConnectMode() !== "off"            (lib/env.ts:870)
  "whatsapp",        // whatsappMode() !== "off"             (lib/env.ts:831)
  "tv",              // env.REALTIME_DRIVER === "supabase"   (mismo criterio que `tvDisplay` de /funcionalidades)
  "directorio",      // directoryMode() === "public"         (lib/directory-mode.ts:14)
  "avisosPush",      // webPushVapid() !== null              (lib/env.ts:935)
  "suscripcion",     // saasBillingMode() !== "off"          (lib/env.ts:794)
  "suscripcionMp",   // saasMpActive()                       (lib/env.ts:804)
  "portalCodigo",    // portalAuthMode() === "otp"           (lib/env.ts:912)
  "supresionRegistros", // TENANT_RECORD_ERASURE_ENABLED (AYU-K ubica su lector; CF6c)
] as const;
export type AyudaRequiere = (typeof AYUDA_REQUIERE)[number];
export type AyudaFlags = Readonly<Record<AyudaRequiere, boolean>>;

/** Condición de un artículo, un bloque o un paso. Todas opcionales; se combinan con Y. */
export type Cond = {
  /** Entorno. Con una apagada, la pieza NO existe (ni en la página, ni en el índice, ni en el sitemap). */
  requiere?: readonly AyudaRequiere[];
  /** Módulo del consultorio. La pieza se publica igual, con el chip «Desde el plan X» (`minimumPlanFor`). */
  modulo?: TenantModule;
  /** Tipo de consultorio. La pieza se publica igual, con el chip «Kinesiología». */
  vertical?: TenantVertical;
  /** Solo para estos roles (una nota «si sos Secretaría…»). Sin `roles` = todos los del artículo. */
  roles?: readonly AyudaRol[];
};

/** Texto con tokens `[[lugar:…]]`, `[[ui:…]]`, `[[art:…]]` (§1.4). Sin Markdown ni HTML. */
export type Texto = string;

export type CapturaVista = "compu" | "celular";
export type CapturaRef = {
  /** `<area>/<slug>/<nombre>`: la misma clave que dispara el arnés (§4.6). */
  clave: `${ArticuloId}/${string}`;
  /** Texto alternativo: qué se ve, en una oración. Obligatorio. */
  alt: string;
  pie?: Texto;
  /** Por defecto `["compu"]`. `celular` solo si el paso cambia en el celular (D-AYU-13). */
  vistas?: readonly CapturaVista[];
  /** Rótulos `[[ui:…]]` del paso que esa pantalla NO muestra (se nombran, pero aparecen después). Con motivo. */
  omite?: readonly { rotulo: string; porque: string }[];
};

export type Paso = Cond & {
  titulo: Texto;      // «Elegí el profesional y el servicio»
  texto: Texto;
  captura?: CapturaRef;
  /** Aclaración pegada al paso («¿No aparece el servicio?»). */
  nota?: Omit<BloqueNota, "t">;
};

export type BloqueP = Cond & { t: "p"; texto: Texto };
export type BloquePasos = Cond & { t: "pasos"; pasos: readonly Paso[] };
export type BloqueNota = Cond & {
  t: "nota";
  /** info = dato útil · ojo = algo que sale mal si no lo sabés · plan = depende del plan · pedir = no lo ves: pedíselo a… */
  tono: "info" | "ojo" | "plan" | "pedir";
  titulo?: Texto;
  texto: Texto;
};
export type BloqueCaptura = Cond & { t: "captura" } & CapturaRef;
export type Bloque = BloqueP | BloquePasos | BloqueNota | BloqueCaptura;

export type Articulo = Cond & {
  area: AyudaAreaId;
  slug: string;
  /** H1. Verbo en infinitivo, ≤ 60 caracteres, único. */
  titulo: string;
  /** `<title>` cuando el H1 pasa de 44 caracteres (el registro pide ≤ 44 para que entre con la marca). */
  tituloSeo?: string;
  /** Bajada y meta descripción: 50 a 160 caracteres, única en todo el sitio. Texto plano. */
  resumen: string;
  /** Quién lo usa (≥ 1). Los chips «Para quién es». */
  roles: readonly AyudaRol[];
  /** Matiz por rol, texto plano y corto: «sus pacientes», «solo mira». */
  alcance?: Partial<Record<AyudaRol, string>>;
  /** «Dónde está»: el camino de pantallas (≥ 1). Se dibuja como teclas; nunca se escribe con «›». */
  donde: readonly LugarKey[];
  bloques: readonly Bloque[];
  relacionados?: readonly ArticuloId[];
  /** Cómo lo pide la gente: «sobreturno», «plata del día», «excel». Solo para el buscador. */
  buscar?: readonly string[];
  /** Tarjeta «Quiero…» de la portada Guiada: verbo + objeto, ≤ 28 caracteres. */
  tarea?: string;
  /** «Lo más consultado». */
  destacado?: true;
  /** `YYYY-MM-DD`. `actualizado` ≥ `publicado`. Van al `TechArticle`. */
  publicado: string;
  actualizado: string;
};

export type Area = {
  id: AyudaAreaId;
  numero: number;          // 1..8, el del índice de libro
  titulo: string;
  bajada: string;
  /** El área entera es de un tipo de consultorio (Planes y ejercicios → KINESIOLOGY). */
  vertical?: TenantVertical;
};
```

```ts
// lib/ayuda/slugs.ts — solo datos y tipos. Es LA lista: una clave que no esté acá no existe.
export const AYUDA_SLUGS = {
  "primeros-pasos": ["tu-primer-dia", /* … §2.1 */],
  agenda: ["dar-un-turno", /* … */],
  pacientes: [/* … */],
  "planes-y-ejercicios": [/* … */],
  cobros: [/* … */],
  "turnero-y-sitio": [/* … */],
  portal: [/* … */],
  cuenta: [/* … */],
} as const;
export type AyudaAreaId = keyof typeof AYUDA_SLUGS;
export type ArticuloId = { [A in AyudaAreaId]: `${A}/${(typeof AYUDA_SLUGS)[A][number]}` }[AyudaAreaId];
/** Segmentos de `/ayuda/<x>` que no pueden ser un área: tienen ruta o carpeta propia. */
export const AYUDA_RESERVADOS = ["rol", "capturas", "indice.json"] as const;
```

`slugs.ts` separado del registro para que `ArticuloId` no dependa de los artículos (un artículo usa `ArticuloId` en
`relacionados`: con el tipo derivado del registro, la inferencia es circular). `[GA-AYU-K1]` exige que `AYUDA_SLUGS`,
los archivos de `areas/**` y `ARTICULOS` coincidan uno a uno (menos los pendientes del ratchet, §6.3).

Cada artículo exporta `default` con un constructor que no hace nada salvo fijar el tipo:

```ts
// lib/ayuda/areas/agenda/dar-un-turno.ts
import { articulo } from "../../tipos";   // const articulo = <const A extends Articulo>(a: A): A => a
export default articulo({
  area: "agenda", slug: "dar-un-turno",
  titulo: "Dar un turno desde la agenda",
  resumen: "Cargás el turno en un solo paso: profesional, servicio, paciente y horario. Si el paciente es nuevo, lo das de alta ahí mismo.",
  roles: ["titular", "profesional", "secretaria"],
  alcance: { profesional: "sus pacientes" },
  donde: ["app:agenda"],
  tarea: "Dar un turno", destacado: true,
  buscar: ["agendar", "nuevo turno", "reservar", "cita"],
  publicado: "2026-11-24", actualizado: "2026-11-24",
  bloques: [
    { t: "nota", tono: "info", titulo: "Antes de empezar",
      texto: "Para que aparezcan horarios libres, el profesional tiene que tener cargados sus días y horarios y el servicio habilitado. Mirá [[art:agenda/dias-y-horarios]]." },
    { t: "pasos", pasos: [
      { titulo: "Abrí [[ui:Nuevo turno]]",
        texto: "En la [[lugar:app:agenda]], tocá [[ui:Nuevo turno]], arriba a la derecha. Si ya sabés el horario, hacé clic en el hueco libre de la grilla.",
        captura: { clave: "agenda/dar-un-turno/abrir", alt: "La barra de la agenda con el botón Nuevo turno marcado.", vistas: ["compu", "celular"] } },
      { titulo: "Elegí el profesional y el servicio",
        texto: "Arriba está elegido [[ui:Turno]]. Elegí el [[ui:Profesional]] y después el [[ui:Servicio]]: la lista muestra solo lo que ese profesional atiende.",
        captura: { clave: "agenda/dar-un-turno/profesional-y-servicio", alt: "El formulario Nuevo turno con Profesional y Servicio elegidos." },
        nota: { tono: "pedir", roles: ["secretaria"], titulo: "¿No aparece el servicio?",
          texto: "Los servicios de cada profesional se habilitan en [[lugar:profesionales]]. Pedíselo al Titular." } },
      /* … */
      { titulo: "Sede y sala", modulo: "salas",
        texto: "Con salas cargadas aparece [[ui:Sala]], que toma la del horario o la que elijas.",
        captura: { clave: "agenda/dar-un-turno/sede-y-sala", alt: "Los campos Sede y Sala del turno." } },
    ] },
  ],
});
```

### 1.3 Lugares: de la clave al rótulo real

```ts
// lib/ayuda/lugares.ts
import { PATH_HINTS, type PathHintKey } from "@/lib/path-hints";

type Fuente =
  | { fuente: "nav"; href: string }                                  // rótulo, módulo y capability de NAV_ITEMS (lib/nav.ts)
  | { fuente: "perfil"; tab: string }                                // pestaña del perfil del paciente
  | { fuente: "portal-consultorio"; tab: string }                    // portalClinicNav (lib/portal-nav.ts)
  | { fuente: "portal-hub"; tab: string }                            // portalHubNav
  | { fuente: "literal"; label: string; within?: string; href: string | null; evidencia: `${string}:${number}` };

/** Lugares que `PATH_HINTS` no cubre. NUNCA llevan el rótulo escrito, salvo `literal` con su evidencia. */
export const LUGARES_AYUDA = {
  "app:inicio": { fuente: "nav", href: "/dashboard" },
  "app:agenda": { fuente: "nav", href: "/agenda" },
  "app:sala": { fuente: "nav", href: "/sala" },
  "app:pacientes": { fuente: "nav", href: "/pacientes" },
  "app:planes": { fuente: "nav", href: "/planes" },
  "app:seguimiento": { fuente: "nav", href: "/seguimiento" },
  "app:ejercicios": { fuente: "nav", href: "/biblioteca" },
  "app:terapia-manual": { fuente: "nav", href: "/terapia-manual" },
  "app:caja": { fuente: "nav", href: "/caja" },
  "app:cobros": { fuente: "nav", href: "/cobros" },
  "app:reportes": { fuente: "nav", href: "/reportes" },
  "app:configuracion": { fuente: "nav", href: "/configuracion" },
  // Los `literal` van acá abreviados: AYU-K completa `label`, `href` y `evidencia` leyendo cada pantalla.
  "app:importar": { fuente: "literal", /* app/(app)/pacientes/importar */ },
  "app:apariencia": { fuente: "literal", /* components/layout/tweaks-panel.tsx */ },
  "paciente:historia": { fuente: "perfil", tab: "evoluciones" },
  "paciente:resumen": { fuente: "perfil", tab: "resumen" },
  "paciente:turnos": { fuente: "perfil", tab: "turnos" },
  "paciente:planes": { fuente: "perfil", tab: "planes" },
  "paciente:archivos": { fuente: "perfil", tab: "archivos" },
  "paciente:facturacion": { fuente: "perfil", tab: "fact" },
  "portal:inicio": { fuente: "portal-consultorio", tab: "inicio" },
  "portal:turnos": { fuente: "portal-consultorio", tab: "turnos" },
  "portal:tratamiento": { fuente: "portal-consultorio", tab: "tratamiento" },
  "portal:pagos": { fuente: "portal-consultorio", tab: "pagos" },
  "portal:mis-datos": { fuente: "portal-consultorio", tab: "perfil" },     // ★SET: «Mis datos»
  "portal:consultorios": { fuente: "portal-hub", tab: "consultorios" },
  "portal:mi-cuenta": { fuente: "portal-hub", tab: "perfil" },             // ★SET: «Mi cuenta»
  // "portal:ayuda" se suma en AYU-3b, cuando la pestaña exista en el nav del hub (antes, `lugar()` tiraría).
  "publico:turnero": { fuente: "literal", /* «turnero online», sin href */ },
  "publico:sitio": { fuente: "literal", /* «sitio web del consultorio» */ },
  "publico:ingreso": { fuente: "literal", /* /login */ },
} as const satisfies Record<string, Fuente>;

export type LugarKey = PathHintKey | keyof typeof LUGARES_AYUDA;

export type Lugar = {
  label: string; within?: string; href: string | null;
  ambito: "config" | "app" | "paciente" | "portal" | "publico";
  /** Para el mapa por rol y los chips: lo que el lugar exige (sale de la fuente, no se escribe). */
  modulo?: TenantModule; capability?: Capability; anyCapability?: readonly Capability[]; onlinePaymentsOnly?: true;
};
export function lugar(k: LugarKey): Lugar;         // tira si la fuente no lo tiene: rompe el build, no publica vacío
export function lugarTexto(k: LugarKey, corto?: boolean): string;   // pathHintText: «Profesionales, en Configuración»
```

Reglas:

- **`PathHintKey` manda.** Toda pestaña o sección de Configuración se nombra con su clave de `lib/path-hints.ts`. Si
  SET renombra «General» a «Datos del consultorio», la ayuda cambia sola; si SET **retira o muda una clave** (por
  ejemplo `general#funciones`, que SET-0 manda a una pestaña nueva), `tsc` rompe en el artículo: es el aviso.
- Si a la ayuda le falta un lugar de Configuración (una sección con ancla), **no** se inventa en `lugares.ts`: va como
  handoff para `SECTION_HINTS` de `lib/path-hints.ts` (archivo serial), que además obliga a que el ancla exista
  (`[CF5-B1]`).
- `fuente: "perfil"`: el rótulo de la pestaña sale de la constante que use el perfil. Si hoy vive dentro de un
  componente cliente, AYU-K pide por handoff extraerla a un módulo puro; mientras tanto va como `literal` con
  `evidencia`.
- `literal` lleva `evidencia: "archivo:línea"` y `[GA-AYU-K3]` afirma que ese archivo contiene el rótulo tal cual.
- **Sin link a la app en la v1** (D-AYU-7): el lugar se muestra como texto con el rótulo en negrita. La página es
  estática y no sabe si quien lee tiene sesión; un link a `/configuracion?tab=…` manda a un anónimo al login.

### 1.4 Tokens de texto

| Token | Se renderiza como | Lo valida |
|---|---|---|
| `[[lugar:<LugarKey>]]` | «**Profesionales**, en Configuración» (`lugarTexto`) | `[GA-AYU-K2]`: la clave existe; `[GA-AYU-K4]`: el rol del bloque la ve |
| `[[lugar:<LugarKey>\|corto]]` | «**Profesionales**» (cuando la oración ya dijo dónde) | ídem |
| `[[ui:<rótulo>]]` | «**Nuevo turno**» (clase `ui` del prototipo) | El arnés: visible en pantalla antes de la captura del paso (§4.6) |
| `[[art:<ArticuloId>]]` | Link con el **título** del artículo | `[GA-AYU-K2]`: existe y no pide más `requiere` que quien lo enlaza |

`parseInline(texto): Inline[]` es puro (`{ t: "txt" | "ui" | "lugar" | "art", … }`). Un `[[` sin cerrar o un tipo
desconocido es error del test, no texto. No hay negrita libre, ni links externos, ni HTML: si hace falta otra cosa, se
agrega un token con su validación.

### 1.5 Filtros: entorno, plan, tipo de consultorio y rol

Tres mecanismos distintos, porque son tres preguntas distintas.

**(a) Entorno (`requiere`) → se decide al generar el estático.** `ayudaFlags()` lee el entorno una vez por build
(igual que `/funcionalidades/[modulo]`, `app/(marketing)/funcionalidades/[modulo]/page.tsx:44-47`).

```ts
// lib/ayuda/filtro.ts
export const publicado = (c: Cond, f: AyudaFlags) => (c.requiere ?? []).every((r) => f[r]);
/** Artículo listo para pintar: sin los bloques ni los pasos apagados. `null` = el artículo no existe en este deploy. */
export function articuloVisible(a: Articulo, f: AyudaFlags): Articulo | null;
```

Un artículo con `requiere` apagado no entra a `generateStaticParams`, ni al índice del buscador, ni al sitemap, ni a
las listas de área y rol: es un 404. Un bloque o un paso apagado se omite y los pasos se renumeran. Cambiar un flag en
Vercel regenera todo con el redeploy (como `robots.ts`). Con Mercado Pago, WhatsApp, directorio y avisos push
apagados (el «todo apagado» de `cf6d-feature-map.test.ts:463-489`) quedan fuera 9 artículos y varios pasos (§2.9): es
lo esperado.

**(b) Plan y tipo de consultorio (`modulo`, `vertical`) → se publica siempre, con chip.** El chip no se escribe: sale
de `minimumPlanFor(modulo, vertical ?? "GENERAL")` + `SAAS_PLAN_LABEL` («Desde el plan Consultorio») y de
`VERTICAL_LABEL` («Kinesiología»). Un paso con chip se dibuja como el paso 6 del prototipo: número punteado y la nota
de plan debajo. Si `minimumPlanFor` devuelve `null` para la vertical (el módulo no existe ahí), el chip es el de la
vertical.

**(c) Quién mira (rol, plan y tipo) → lo trae el link, lo aplica el navegador.**

- La app arma el link en el server, que ya conoce al actor: `helpHref(id, quienMira)` →
  `/ayuda/agenda/dar-un-turno?como=secretaria&plan=consultorio&tipo=kine`. La portada del rol es
  `/ayuda/rol/secretaria` con los mismos parámetros.
- Un script en línea de la ayuda (`buildAyudaContextScript()`, ≤ 700 B, sin React; mismo patrón y test que el de la
  barra de navegación) valida los tres valores contra listas cerradas, los guarda en `sessionStorage` (`ks_ayuda`), pone
  `data-ayu-rol`, `data-ayu-plan` y `data-ayu-tipo` en `<html>` y limpia la consulta con `history.replaceState`. En las
  páginas siguientes lee el `sessionStorage`. El «Ver como» del artículo son botones `data-ayu-set` que maneja el mismo
  script.
- El CSS hace el resto: una nota con `data-roles="secretaria"` se oculta si `data-ayu-rol` es otro; un paso con
  `data-plan-min="consultorio"` se atenúa y muestra su nota de plan si `data-ayu-plan="individual"`; lo de
  `data-tipo="kine"` se atenúa con `data-ayu-tipo="general"`.
- **Sin JavaScript o sin contexto** se ve todo: cada nota de rol lleva su etiqueta («Si sos Secretaría») y cada paso su
  chip. El contenido es correcto igual; el contexto solo saca ruido.
- Cambian **las notas y los atenuados, nunca los pasos** (contrato del prototipo). Los overrides de módulos de
  Plataforma (`moduleGrants` / `moduleRevokes`) no viajan: el chip habla del plan de lista.
- El `page_location` de GA4 no lleva la consulta (`lib/analytics/inline-script.ts:178`) y la canónica es el path
  pelado.

```ts
// lib/ayuda/rol-de.ts — puro. OWNER, co-titular y ADMIN con «Configuración» → titular; ADMIN sin ella y ASSISTANT →
// secretaria; PRACTITIONER → profesional; BILLING → facturacion. (D-AYU-3)
export function ayudaRolDe(m: MemberAccess): AyudaRolStaff;

// lib/ayuda/href.ts — sin imports de valor (lo fija [GA-AYU-K10]).
import type { ArticuloId } from "./slugs";
import type { AyudaRol } from "./tipos";
export type AyudaHref = `/ayuda/${ArticuloId}`;
export type QuienMira = { rol: AyudaRol; plan?: "individual" | "consultorio" | "clinica" | "libre"; tipo?: "general" | "kine" };
export function helpHref(id: ArticuloId, q?: QuienMira): string;
export function helpRolHref(q: QuienMira): string;
```

### 1.6 Mapa por rol: el par (rol, lugar)

| Rol de la ayuda | Perfil principal del mapa | También cubre (con nota, no con manual propio) |
|---|---|---|
| `titular` | «Titular que atiende» | Titular que no atiende, Co-titular, Administrador/a con «Configuración» |
| `profesional` | «Profesional» | Profesional con «Configuración» |
| `secretaria` | «Secretaria» | Secretaría con «Configuración», Administrador/a sin «Configuración» |
| `facturacion` | «Facturación» | — |
| `paciente` | nav del portal | — |

`queVe(rol, lugar)`:

- **Lugares de la app** (`fuente: "nav"`): se calcula con los símbolos reales y puros,
  `navFor(modulesFor(ENT_MAX), capabilitiesForMember(PERFIL[rol]), { onlinePayments: true })`. Sirve en el test y en
  la página del rol al generar el estático.
- **Pestañas de Configuración** (`PathHintKey`): contra las pestañas del mapa por rol. Como `MAP` es local del test
  (`cf6d-feature-map.test.ts:317`), hace falta **extraer los datos** a `tests/helpers/feature-map.ts` (`PROFILES`,
  `MAP` y los conjuntos `CONSULTORIO` / `ATIENDE`), que importan los dos tests. Es un handoff sobre un archivo serial
  que SET reescribe: lo ideal es que SET lo haga en la misma sesión que actualiza el mapa (H-AYU-1, §5.6). Una sección
  con ancla (`mi-agenda#horarios`) vale lo que su pestaña.
- **Portal y público**: los ve el `paciente` (y cualquiera, en lo público).

Regla que afirma `[GA-AYU-K4]`: **a un rol nunca se le muestra un lugar que no ve**, salvo dentro de una nota
`tono: "pedir"` («Pedíselo al Titular»), donde vale lo contrario: todos sus lugares tienen que ser **invisibles** para
los roles de la nota. Así el «si no ves esta opción…» no se escribe para quien sí la ve.

La página del rol **no** lleva texto a mano para «Lo que ves» ni «Lo que no ves, y por qué»: lo que ve es `navFor`; lo
que no, `NAV_ITEMS` menos eso, con el motivo por `capability` o `module` (una tabla corta en `roles.ts`: `clinical.read`
→ «Planes, Seguimiento, Ejercicios y Terapia manual son de quien atiende»).

### 1.7 Preguntas frecuentes

```ts
// lib/ayuda/faq.ts
export type AyudaFaq = Cond & {
  id: string;                          // token de GA4 (faq_open), nunca el texto
  q: string; a: Texto;
  roles: readonly AyudaRol[];
  /** Cierre de la respuesta en la ayuda del paciente. */
  siNoAlcanza?: "consultorio" | "soporte";
  articulo?: ArticuloId;               // «Ver el paso a paso»
};
export function ayudaFaq(i: { flags: AyudaFlags; comercial: readonly FaqItem[] }): AyudaFaq[];
```

`faqItems()` sigue siendo la fuente de las preguntas comerciales (misma lista que la home y su `FAQPage`): la ayuda las
recibe ya filtradas por la página (`billingMode`, `hasTransfer`) y las muestra para `titular`; `ayudaFaq` suma las
propias por rol. Los `id` no se repiten con los de `faqItems()` (`[GA-AYU-3c2]`). Para el JSON-LD, la respuesta va a
texto plano con `inlineATexto()`.

### 1.8 Capturas en el modelo

`lib/ayuda/capturas.manifest.json` lo escribe el arnés (§4.7): por clave y vista, `{ src, w, h, bytes, sha256 }`, más
`afirma` (los rótulos que se afirmaron al disparar) y `paso`. El render busca la clave: si está, pinta
`<picture>` (celular bajo 640 px si existe, compu si no) con `width`/`height`, `alt`, `loading="lazy"` (la primera del
artículo, `eager` + `fetchpriority="high"`) y el pie «Datos ficticios». Si la clave no está generada, **no pinta
imagen** y el paso queda con su texto; el ratchet de pendientes (§6.3) es el que impide llegar así al cierre.

### 1.9 Contratos

- **C-AYU1** · Tipos de §1.2, literales. Cuatro bloques, tres tokens, tres banderas.
- **C-AYU2** · `AYUDA_SLUGS` es la lista cerrada; un slug publicado no se renombra sin redirección (D-AYU-16).
- **C-AYU3** · Ningún rótulo de pantalla escrito a mano si tiene fuente: `[[lugar:…]]` para lugares, `[[ui:…]]` para
  controles (lo afirma la captura).
- **C-AYU4** · `requiere` apagado ⇒ no existe. `modulo` / `vertical` ⇒ existe con chip derivado.
- **C-AYU5** · Las páginas de la ayuda son `force-static`, sin cookies, sesión ni base. El contexto de quien mira llega
  por el link.
- **C-AYU6** · Ningún módulo `"use client"` importa por valor `lib/ayuda/indice.ts` ni `lib/ayuda/areas/**`. La app
  importa de `lib/ayuda` solo tipos, `href.ts`, `rol-de.ts` y `pantallas.ts`, y estos dos últimos solo desde el server.
- **C-AYU7** · Capturas: solo datos de `lib/demo-data.ts` (y `demo-extra.ts`), base local, nada de Plataforma, las specs
  no guardan datos, ≤ 60 kB c/u (61.440 B) y ≤ 20 MB en total (20.971.520 B).
- **C-AYU8** · Menciones con bandera (reemplaza a sumar `lib/ayuda` a `public-claims`, que daría cientos de falsos
  positivos con «matrícula», «porcentaje» o el WhatsApp del consultorio):

  | Si el texto renderizado dice… | Solo vale si la pieza (o su artículo) tiene |
  |---|---|
  | whatsapp (como aviso de la app) | `requiere ∋ whatsapp` |
  | mercado pago · link de pago · seña online · reintegro | `requiere ∋ mercadoPago` |
  | pantalla / tele de la sala | `requiere ∋ tv` y `modulo: salaEspera` |
  | débito automático | `requiere ∋ suscripcionMp` |
  | directorio · perfil público | `requiere ∋ directorio` |
  | notificación · aviso en el celular | `requiere ∋ avisosPush` |
  | afip, factura electrónica, google calendar, aes-256, hipaa, sso, dictado, testimonios, «+N consultorios», IA, EVA, evaluaciones, app store / play store | nunca |

  El WhatsApp **del consultorio** (un link `wa.me` de contacto) se escribe como «el WhatsApp del consultorio» y la
  tabla lo distingue por esa forma exacta. Lo corre `[GA-AYU-K9]` sobre el texto renderizado con todo prendido.
- **C-AYU9** · GA4 en la ayuda: solo `page_view` (automático), `help_search { results }`, `faq_open` y `cta_click`
  (`contacto`). Sin eventos nuevos; nunca el texto buscado, el rol ni el plan.

---

## §2 · Índice del manual completo

Roles: **T** Titular (y co-titular) · **P** Profesional · **S** Secretaría · **F** Facturación · **Pa** Paciente.
Banderas: `[mod: x]` módulo · `[kine]` vertical Kinesiología · `[req: x]` entorno. Capturas: `compu + celular`.
**★** = «Lo más consultado» y primera tanda de enlaces de AYU-3. **★SET** = el lugar cambia de clave o de rótulo con
SET: el artículo se escribe después. Los slugs son contrato desde AYU-K; los títulos los puede afinar quien redacta.
Donde el rol o el lugar vienen del prototipo y no de una lectura del código, la sesión de redacción lo verifica
(columna «verif.»).

### 2.1 Área 01 · `primeros-pasos` — Primeros pasos y equipo (9)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `tu-primer-dia` ★ | Tu primer día en Consultorio Online | T P S F | `app:inicio`, `app:agenda`, `app:configuracion` | — | 3+1 | Enlaza a la portada de cada rol |
| 2 | `entrar-desde-la-invitacion` | Entrar por primera vez desde la invitación | T P S F | `publico:ingreso` | — | 3+0 | |
| 3 | `que-puede-hacer-cada-rol` ★ | Qué puede hacer cada rol | T | `usuarios` | — | 1+0 | La tabla sale de `roles.ts` + `navFor`, no a mano |
| 4 | `invitar-al-equipo` ★ | Invitar a alguien del equipo | T | `usuarios` | — | 3+0 | ★SET («Usuarios y permisos») |
| 5 | `cambiar-rol-o-permisos` | Cambiar el rol o los permisos de alguien | T | `usuarios` | — | 2+0 | ★SET |
| 6 | `dar-de-baja-y-restaurar-del-equipo` | Dar de baja y restaurar a alguien del equipo | T | `usuarios`, `archivados` | — | 3+0 | ★SET |
| 7 | `nombrar-un-co-titular` | Nombrar un co-titular | T | `usuarios` | — | 2+0 | ★SET |
| 8 | `datos-y-logo-del-consultorio` | Datos y logo del consultorio | T | `general` | — | 3+0 | ★SET («Datos del consultorio») |
| 9 | `sedes-y-salas` | Sedes y salas | T | `sedes` | salas: `[mod: salas]` | 3+0 | ★SET («Sedes y salas») |

### 2.2 Área 02 · `agenda` — Agenda y recepción (12)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `dar-un-turno` ★ | Dar un turno desde la agenda | T P S | `app:agenda` | paso de sala: `[mod: salas]` | 7+2 | **Piloto de AYU-K y AYU-C.** Rótulos ya verificados en NOTAS §3 |
| 2 | `cambiar-un-turno` ★ | Cambiar un turno de día u horario | T P S | `app:agenda` | — | 3+1 | |
| 3 | `cancelar-un-turno` | Cancelar un turno | T P S | `app:agenda` | — | 3+0 | Enlaza a `cobros/configurar-el-cargo-por-ausencia` |
| 4 | `cargar-varias-sesiones` | Cargar varias sesiones de una vez | T P S | `app:agenda` | — | 3+0 | |
| 5 | `cargar-un-sobreturno` | Cargar un sobreturno | T P S | `app:agenda` | — | 2+0 | |
| 6 | `bloquear-un-horario` ★ | Bloquear un horario o tomarte el día | T P S | `app:agenda`, `mi-agenda#excepciones` | — | 3+1 | |
| 7 | `vistas-y-filtros-de-la-agenda` | Ver la agenda por día, por profesional o por sala | T P S F | `app:agenda` | «Por sala»: `[mod: salas]` | 4+1 | F: `alcance` «solo mira» |
| 8 | `llego-y-llamar-al-paciente` ★ | Marcar que el paciente llegó y llamarlo | T P S | `app:agenda`, `app:sala` | llamar y Sala: `[mod: salaEspera]` | 4+1 | «Llegó» es de todos los planes |
| 9 | `marcar-ausente` | Marcar un turno como ausente | T P S | `app:agenda` | — | 2+0 | |
| 10 | `dias-y-horarios` | Días y horarios, vacaciones y días especiales | T P | `mi-agenda#horarios`, `mi-agenda#excepciones`, `profesionales#horarios` | — | 4+0 | |
| 11 | `tope-y-reglas-de-la-agenda` | Tope de turnos y reglas de la agenda | T | `general` | — | 3+0 | ★SET (pestaña nueva de horarios y reglas) |
| 12 | `pantalla-de-la-sala-de-espera` | La pantalla de la sala de espera | T S | `sala/pantallas` | `[mod: salaEspera]` `[req: tv]` | 3+0 | La captura es del botón y el drawer, no de `/tv` |

### 2.3 Área 03 · `pacientes` — Pacientes e historia clínica (11)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `alta-de-paciente` ★ | Dar de alta un paciente | T P S | `app:pacientes` | — | 3+1 | |
| 2 | `editar-datos-y-cobertura` | Editar los datos y la cobertura de un paciente | T P S | `paciente:resumen` | — | 3+0 | «Datos del paciente», nunca «ficha» |
| 3 | `importar-pacientes` ★ | Importar pacientes desde una planilla | T | `app:importar` | — | 5+0 | verif.: quién puede importar. Incluye deshacer |
| 4 | `escribir-en-la-historia-clinica` ★ | Escribir en la historia clínica | T P | `paciente:historia` | — | 4+1 | |
| 5 | `fichas-clinicas` | Fichas clínicas: armar, firmar y anular | T P | `paciente:historia`, `mi-perfil` | — | 4+0 | ★SET (la firma muda a Mi perfil) |
| 6 | `compartir-una-ficha-con-el-paciente` | Compartir una ficha con el paciente | T P | `paciente:historia` | — | 2+0 | En el portal es «Documentos» |
| 7 | `compartir-la-historia-clinica-con-un-colega` | Compartir la historia clínica con un colega | T P | `paciente:historia` | — | 3+0 | Vocabulario de BC2 («Compartida con…») |
| 8 | `adjuntar-archivos` | Adjuntar archivos al paciente | T P | `paciente:archivos` | — | 2+0 | «Archivos» no es «Documentos» |
| 9 | `nota-del-consultorio` | Nota del consultorio: qué es y quién la ve | T P S | `paciente:resumen` | — | 2+0 | No es historia clínica (ADR-055) |
| 10 | `archivar-y-restaurar` | Archivar y restaurar | T P S | `archivados` | — | 3+0 | |
| 11 | `quien-ve-los-datos-de-cada-paciente` | Quién ve los datos de cada paciente | T | `general` | — | 2+0 | ★SET (pestaña nueva de acceso a la HC) |

### 2.4 Área 04 · `planes-y-ejercicios` — Planes y ejercicios `[kine]` (8)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `armar-un-plan` ★ | Armar un plan de tratamiento | T P | `app:planes` | `[mod: planes]` | 4+0 | «Plan» = plan de tratamiento; decirlo en la primera oración |
| 2 | `agendar-las-sesiones-de-un-plan` | Agendar las sesiones de un plan | T P S | `app:planes`, `app:agenda` | `[mod: planes]` | 3+0 | verif.: S no ve Planes (CF-NAV); su camino es la agenda |
| 3 | `seguimiento-de-sesiones` | Seguimiento: sesiones hechas y por hacer | T P | `app:seguimiento` | `[mod: sesiones]` | 3+0 | |
| 4 | `sena-y-cargo-de-un-plan` | Seña y cargo por ausencia de un plan | T P | `general`, `mi-agenda` | `[mod: planes]`; cobro online: `[req: mercadoPago]` | 3+0 | ★SET. «Seña del plan» ≠ seña por turno |
| 5 | `cobrar-un-plan` | Cobrar un plan | T P S F | `paciente:planes`, `app:caja` | `[mod: planes]` | 3+0 | verif.: lugar para S y F |
| 6 | `biblioteca-de-ejercicios-y-terapia-manual` | La biblioteca de ejercicios y de terapia manual | T P | `app:ejercicios`, `app:terapia-manual` | `[mod: ejercicios]` | 3+0 | |
| 7 | `crear-un-ejercicio-con-fotos` | Crear un ejercicio con fotos | T P | `app:ejercicios` | `[mod: ejercicios]` | 4+0 | «Solo yo» / «Todo el consultorio» |
| 8 | `compartir-ejercicios-con-un-paciente` | Compartir ejercicios con un paciente | T P | `app:ejercicios`, `paciente:planes` | `[mod: ejercicios]` | 3+1 | verif.: desde dónde se comparte |

### 2.5 Área 05 · `cobros` — Cobros y caja (11)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `cobrar-un-turno` ★ | Cobrar un turno en la caja | T P S F | `app:agenda`, `app:caja` | — | 4+1 | verif.: F cobra o solo mira |
| 2 | `como-se-calcula-el-copago` | Cómo se calcula el copago | T S F | `obras-sociales` | — | 2+0 | La precedencia es la de `lib/copago.ts`; no se inventa |
| 3 | `precio-por-profesional` | Precio por profesional | T | `profesionales`, `mi-agenda#servicios` | — | 2+0 | |
| 4 | `la-caja-del-dia-y-del-mes` | La caja del día y del mes | T P S F | `app:caja` | — | 3+0 | P: «lo suyo». «Caja» no es «Cobros» |
| 5 | `reparto-entre-profesionales` | Reparto entre profesionales | T F | `profesionales`, `app:caja` | — | 3+0 | «Reparto» no es el arancel de la obra social |
| 6 | `conectar-mercado-pago` | Conectar Mercado Pago | T P | `cobros-online`, `mercado-pago` | `[req: mercadoPago]` | 4+0 | ★SET («Mercado Pago del consultorio») |
| 7 | `cobrar-una-sena-con-mercado-pago` ★ | Cobrar una seña con Mercado Pago | T P S | `cobros-online`, `app:cobros` | `[req: mercadoPago]` | 4+0 | ★SET. «Link de pago», nunca «preferencia» |
| 8 | `reintegros` | Reintegros | T F | `app:cobros` | `[req: mercadoPago]` | 2+0 | Nunca «reembolso» |
| 9 | `configurar-el-cargo-por-ausencia` | Configurar el cargo por ausencia | T | `general` | — | 3+0 | ★SET (pestaña nueva de cancelaciones, seña y ausencias) |
| 10 | `por-cobrar-obra-social` | Por cobrar: lo que debe la obra social | T F | `app:caja` | — | 3+0 | verif.: dónde vive «Por cobrar» (F2 / 4B) |
| 11 | `reportes` | Reportes: qué muestra cada uno | T P S F | `app:reportes` | — | 4+0 | S sin plata (C-REP1) |

### 2.6 Área 06 · `turnero-y-sitio` — Turnero y sitio (9)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `prender-el-turnero` ★ | Prender el turnero online y compartir el link | T | `general#funciones` | — | 3+0 | ★SET (la clave se muda: `tsc` avisa) |
| 2 | `aparecer-en-el-turnero` | Que un profesional aparezca en el turnero | T P | `mi-agenda`, `profesionales` | — | 2+0 | ★SET (un solo hogar del interruptor) |
| 3 | `que-ve-el-paciente-al-sacar-turno` | Qué ve el paciente al sacar turno | T S | `publico:turnero` | — | 0+4 | |
| 4 | `pago-obligatorio-15-minutos` | Pago obligatorio: los 15 minutos para pagar | T | `cobros-online` | `[req: mercadoPago]` | 2+0 | ★SET |
| 5 | `publicar-el-sitio-web` | Publicar el sitio web del consultorio | T | `sitio-web` | — | 4+0 | Después de SIT (corrida 6): Base y Sitio |
| 6 | `elegir-el-diseno-del-sitio` | Elegir y editar el diseño del sitio | T | `sitio-web` | — | 3+0 | Depende de lo que entregue SIT; nota de plan con el precio leído del catálogo, nunca escrito |
| 7 | `colores-logo-y-foto` | Colores, logo y foto en el sitio | T P | `sitio-web`, `general`, `mi-perfil` | — | 3+0 | ★SET |
| 8 | `aparecer-en-consultorios` | Aparecer en la página de consultorios | T | `sitio-web` | — | 2+0 | Solo si SIT publicó `/consultorios` y su permiso (M42); si no, queda en pendientes |
| 9 | `avisos-por-whatsapp` | Avisos por WhatsApp a los pacientes | T | `whatsapp` | `[req: whatsapp]` | 3+0 | |

### 2.7 Área 07 · `portal` — Portal del paciente (14)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `invitar-a-un-paciente` | Invitar a un paciente al portal | T P S | `paciente:resumen` | — | 3+0 | |
| 2 | `que-ve-el-paciente-en-el-portal` | Qué ve el paciente en el portal | T P S | `portal:inicio` | — | 0+4 | |
| 3 | `plazos-para-cancelar-y-cambiar` | Plazos para cancelar y cambiar turnos desde el portal | T | `general` | — | 2+0 | ★SET |
| 4 | `entrar-sin-contrasena` | Entrar al portal sin contraseña | Pa | `publico:ingreso` | — | 0+3 | Dos variantes de bloque: con código (`[req: portalCodigo]`) y con link |
| 5 | `no-me-llega-el-codigo` ★ | No me llega el código para entrar | Pa | `publico:ingreso` | `[req: portalCodigo]` | 0+2 | Rótulos ya verificados (NOTAS §3) |
| 6 | `sacar-un-turno` | Sacar un turno | Pa | `portal:turnos`, `publico:turnero` | — | 0+4 | |
| 7 | `cancelar-o-cambiar-un-turno` | Cancelar o cambiar un turno | Pa | `portal:turnos` | — | 0+3 | Los plazos los pone el consultorio |
| 8 | `pagar-un-turno-una-sena-o-un-cargo` | Pagar un turno, una seña o un cargo | Pa | `portal:pagos` | `[req: mercadoPago]` | 0+3 | |
| 9 | `ver-mis-documentos-y-ejercicios` | Ver mis documentos y mis ejercicios | Pa | `portal:tratamiento` | — | 0+3 | El rótulo es «Tratamiento» o «Documentos» según el paciente |
| 10 | `corregir-mis-datos` | Corregir mis datos | Pa | `portal:mis-datos`, `portal:mi-cuenta` | — | 0+3 | ★SET (portal) |
| 11 | `avisos-en-el-celular` | Recibir avisos en el celular | Pa | `portal:mi-cuenta` | `[req: avisosPush]` | 0+2 | ★SET (portal) |
| 12 | `instalar-la-app` | Instalar la app en el celular | Pa | `portal:mi-cuenta` | — | 0+2 | Nunca «App Store» ni «Play Store» |
| 13 | `mas-de-un-consultorio` | Me atiendo en más de un consultorio | Pa | `portal:consultorios` | — | 0+2 | Pide el segundo consultorio de la demo |
| 14 | `eliminar-mi-cuenta-y-supresion` | Eliminar mi cuenta y pedir la supresión | Pa | `portal:mi-cuenta` | supresión de registros: `[req: supresionRegistros]` | 0+2 | ★SET (portal). Sin la casilla se archiva; con ella es supresión |

### 2.8 Área 08 · `cuenta` — Cuenta y seguridad (10)

| # | Slug | Título | Roles | Lugares | Banderas | Capt. | Nota |
|---|---|---|---|---|---|---|---|
| 1 | `mi-perfil` | Mi perfil: foto, matrícula y firma | T P S F | `mi-perfil` | — | 3+0 | ★SET. «Mi perfil» no es «Mi perfil público» |
| 2 | `verificacion-en-dos-pasos` | Activar la verificación en dos pasos | T P S F | (pestaña de seguridad) | — | 3+0 | ★SET-3 (clave nueva) |
| 3 | `cambiar-contrasena-o-email` | Cambiar tu contraseña o tu email | T P S F | (pestaña de seguridad) | — | 3+0 | ★SET-3: la función no existe hasta entonces |
| 4 | `avisos-en-el-celular-y-la-compu` | Avisos en el celular y en la compu | T P S | `avisos` | `[req: avisosPush]` | 3+1 | ★SET (S gana «Avisos») |
| 5 | `apariencia` | Apariencia: colores, vista y barra | T P S F | `app:apariencia` | — | 3+1 | |
| 6 | `instalar-la-app-en-el-celular` | Instalar la app en el celular | T P S F | `app:configuracion` | — | 0+2 | |
| 7 | `plan-uso-y-suscripcion` | Plan, uso y cómo pagar la suscripción | T | `plan`, `facturacion` | pago: `[req: suscripcion]`; débito: `[req: suscripcionMp]` | 4+0 | «Plan» = el de Consultorio Online. El co-titular no lo ve: nota `pedir` |
| 8 | `exportar-los-datos` | Exportar los datos del consultorio | T | `exportar` | — | 2+0 | ★SET («Respaldo y exportación») |
| 9 | `escribirle-a-soporte` | Escribirle a soporte y darle acceso | T P S F | `soporte`, `soporte#accesos` | — | 3+0 | ★SET (accesos pasa a pestaña propia) |
| 10 | `mi-perfil-publico` | Mi perfil público en el directorio | T P | `publico:ingreso` | `[req: directorio]` | 2+0 | verif.: lugar (`/cuenta/perfil-publico`) como `literal` |

### 2.9 Totales

| Área | Artículos | Capturas compu | Capturas celular |
|---|---|---|---|
| 01 Primeros pasos y equipo | 9 | 23 | 1 |
| 02 Agenda y recepción | 12 | 41 | 6 |
| 03 Pacientes e historia clínica | 11 | 33 | 2 |
| 04 Planes y ejercicios | 8 | 26 | 1 |
| 05 Cobros y caja | 11 | 34 | 1 |
| 06 Turnero y sitio | 9 | 22 | 4 |
| 07 Portal del paciente | 14 | 5 | 33 |
| 08 Cuenta y seguridad | 10 | 26 | 4 |
| **Total** | **84** | **210** | **52** |

262 capturas: a 60 kB de techo son 15,7 MB; con el promedio esperado (35 a 45 kB) quedan entre 9 y 12 MB. Tope de
diseño: **300 capturas** (18 MB al techo); pasar de ahí pide sacar alguna antes de sumar.

Sin manual de superadmin: ningún artículo, lugar ni captura de `/plataforma` (los tres `plataforma/*` de `PATH_HINTS`
quedan prohibidos como lugar de la ayuda, `[GA-AYU-K2]`). Con Mercado Pago, WhatsApp, directorio y avisos push
apagados (el «todo apagado» del mapa por rol) no se publican 9 artículos: 05·6, 05·7, 05·8, 06·4, 06·9, 07·8, 07·11,
08·4 y 08·10. Además, 02·12 depende de `REALTIME_DRIVER` y 07·5 de `PORTAL_AUTH_MODE`.

---

## §3 · Páginas, buscador, SEO, medición y entradas

### 3.1 Rutas

| Ruta | Archivo | Qué es |
|---|---|---|
| `/ayuda` | `app/(ayuda)/ayuda/page.tsx` | Portada **Guiada** (B): buscador protagonista, «Soy…» (links a las portadas de rol), «Quiero…» (los artículos con `tarea`), «Lo más consultado», contacto, tarjeta para pacientes y, **al final, «Manual completo»** (`id="manual"`: las 8 áreas como índice de libro, con las iniciales de los roles) |
| `/ayuda/<área>` | `app/(ayuda)/ayuda/[area]/page.tsx` | Índice del área. Existe para que las migas tengan URL (D-AYU-1) |
| `/ayuda/<área>/<slug>` | `app/(ayuda)/ayuda/[area]/[slug]/page.tsx` | Artículo, tal como el prototipo: migas, H1, bajada, «N min de lectura · N pasos», «Para quién es», «Ver como», «Dónde está», índice lateral, pasos con captura, relacionados, contacto |
| `/ayuda/rol/<rol>` | `app/(ayuda)/ayuda/rol/[rol]/page.tsx` | Portada **Manual** (A) del rol: «Lo que ves en el menú», «Lo que no ves, y por qué», «Tu primer día», «Lo de todos los días», todos sus artículos por área y, al final, «Ver el manual completo» → `/ayuda#manual`. `paciente` usa el diseño de `paciente.html`: su consultorio primero, preguntas, soporte |
| `/ayuda/indice.json` | `app/(ayuda)/ayuda/indice.json/route.ts` | Índice del buscador, `force-static`, con `X-Robots-Tag: noindex` |

Todas `dynamic = "force-static"` y `dynamicParams = false`, con `generateStaticParams` desde `lib/ayuda/indice.ts`
filtrado por `ayudaFlags()`. `rol` es un segmento fijo y gana sobre `[area]`; `capturas` e `indice.json` también
(`AYUDA_RESERVADOS`). El layout suma, antes del shell, el script de contexto (§1.5 c).

Cómo se cumple la elección de Martin: **dentro de la app, la entrada es la portada Manual del rol de quien está
logueado** (el link lo arma el server con `ayudaRolDe`); **en el sitio público, la Guiada**; **el manual completo, al
final de las dos**.

Componentes en `components/ayuda/` (todos server salvo el buscador): `portada-guiada.tsx`, `portada-rol.tsx`,
`portada-paciente.tsx`, `area-indice.tsx`, `articulo.tsx`, `bloques.tsx` (los cuatro bloques), `inline.tsx` (tokens),
`donde.tsx`, `para-quien.tsx`, `ver-como.tsx` (botones `data-ayu-set`, sin estado), `captura.tsx`, `contacto-soporte.tsx`,
`manual-indice.tsx`, `search.tsx` (isla), y sus `.module.css`. Base visual: el kit de la marketing
(`components/marketing/kit`), no las primitivas de `components/ui/` que arrastran providers
(`public-surface-imports`).

### 3.2 Buscador

- **Índice:** `buildSearchIndex(flags)` → `{ v: 1, items: [{ i: "agenda/dar-un-turno", t: título, r: resumen, k: [buscar…, tarea], a: "Agenda y recepción", ro: "tps" }] }`.
  Solo lo publicado. 84 artículos ≈ 30 kB sin comprimir (≈ 8 kB gzip). No lleva el cuerpo de los artículos.
- **Isla `components/ayuda/search.tsx`** (`"use client"`, sin dependencias, objetivo ≤ 3 kB gzip):
  - en el server pinta un `<form>` con el `<input type="search">`, su `label` y la lista vacía; sin JS, el envío salta
    a `#manual` y una línea dice «El índice completo está más abajo»;
  - al **enfocar** (o con `/`) pide `/ayuda/indice.json` una sola vez (`fetch` con caché del navegador); si falla,
    muestra el link al manual;
  - busca con `normalizar()` (minúsculas, sin tildes, sin signos) y `puntuar()` de `lib/ayuda/buscar.ts`: prefijo del
    título > palabra del título > `buscar`/`tarea` > resumen; todas las palabras de la consulta tienen que aparecer;
    hasta 8 resultados; con el rol del contexto (`data-ayu-rol`), los artículos de ese rol suben;
  - patrón combobox accesible (`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`), flechas,
    Enter, Escape, y «Sin resultados: probá con otra palabra o escribinos»;
  - cada resultado es un `<a>` común al artículo (navegación de documento, sin router).
- **`help_search`:** cuando la consulta se asienta (800 ms sin teclear y ≥ 2 caracteres normalizados) o al elegir un
  resultado, una vez por consulta distinta: `track("help_search", { results: Math.min(n, 50) })`. Nunca el texto: la
  tabla de eventos no tiene parámetro para él (`lib/analytics/events.ts:94-95`). Sin consentimiento o sin id, `track`
  no hace nada.

### 3.3 SEO

- **Indexable:** `/ayuda`, las 8 áreas y los artículos publicados. `lib/marketing/routes.ts:304-305` pasa de
  `NOINDEX_UNTIL_BLOCK` a `indexable: true` + `sitemap: { priority: 0.7, changeFrequency: "weekly" }` y la página
  pierde su `robots` literal (los cruza `[GA-LOAD-ZF4-6]`). Las portadas de rol del equipo van con `noindex, follow`
  (repiten los títulos de las áreas); la de `paciente`, indexable (D-AYU-6).
- **Metadata:** `pageMetadata({ path, title: tituloSeo ?? titulo, description: resumen, ogType: "article" })` en los
  artículos; título y descripción únicos en todo el sitio (`[GA-AYU-P2]`, junto con las rutas del registro). Imagen para
  compartir: la del root (D-AYU-23).
- **Datos estructurados** (constructores de `lib/seo/jsonld.ts`, sin tocarlos):
  - artículo: `articleJsonLd({ type: "TechArticle", headline, description, datePublished, dateModified, imagePath: primera captura })`
    + `breadcrumbJsonLd` (Inicio › Ayuda › Área › Artículo);
  - área: `breadcrumbJsonLd` + `itemListJsonLd` de sus artículos;
  - `/ayuda` y `/ayuda/rol/paciente`: `breadcrumbJsonLd` + `faqPageJsonLd` con **las mismas** preguntas que se ven;
  - sin `HowTo` (Google dejó de mostrarlo) y sin valoraciones.
- **Migas:** `lib/ayuda/rutas.ts` arma la traza desde `breadcrumbTrail("/ayuda")` y le suma área y artículo (el registro
  no conoce los artículos). En pantalla van como `<nav aria-label="Migas">` con chevron por CSS (el ratchet de
  separadores no deja escribir «›» entre palabras).
- **Sitemap:** `ayudaSitemapEntries(flags)` (áreas 0,6 mensual; artículos 0,5 mensual, con `lastModified` =
  `actualizado`) se suma en `app/sitemap.ts` después de lo fijo. Cambia `[GA-SEO-1-1]`
  (`tests/unit/robots-sitemap.test.ts:234-275`): el sitemap pasa a ser «registro + ayuda» y «ayuda no entra» pasa a
  «ayuda entra».
- **Enlaces internos:** cada artículo cierra con 2 a 4 relacionados y el link a su área; las páginas de módulo de la
  marketing pueden enlazar «Cómo se usa» (AYU-3c, opcional).
- **Capturas:** `Cache-Control: public, max-age=31536000, immutable` para `/ayuda/capturas/:path*` (el nombre lleva el
  hash) y esa carpeta fuera del matcher del middleware (hoy cada imagen pasaría por él, `middleware.ts:297`).

### 3.4 Entrada desde la app

- **«¿Cómo funciona?» en `PageHeader`:** prop nueva `help?: { href: string }`. Pinta un `<a target="_blank"
  rel="noopener">` al lado del título (texto en compu, «?» con `aria-label` bajo 768 px). `PageHeader` sigue
  server-safe. El `href` lo calcula la **página server** con `helpHref(PANTALLA_AYUDA[ruta], quienMira(actor))` y, si el
  artículo no está publicado en este deploy, no pasa la prop.
- **Agenda y Sala** (barra propia y cliente): el link entra como **nodo del server** (`helpSlot?: ReactNode`), que el
  componente cliente solo coloca al lado del `<h1>`. Costo en el bundle de `/agenda`: el nombre de una prop. Si el
  build muestra más de +0,3 kB en `/agenda`, el link se queda fuera de la barra y va en la página server, arriba de la
  agenda. **`/agenda` ≤ 180 kB es condición de cierre de AYU-3a.**
- **`lib/ayuda/pantallas.ts`:** `PANTALLA_AYUDA = { "/agenda": "agenda/dar-un-turno", "/sala":
  "agenda/llego-y-llamar-al-paciente", "/pacientes": "pacientes/alta-de-paciente", "/pacientes/importar":
  "pacientes/importar-pacientes", "/caja": "cobros/cobrar-un-turno", "/cobros": "cobros/cobrar-una-sena-con-mercado-pago",
  "/reportes": "cobros/reportes", "/planes": "planes-y-ejercicios/armar-un-plan", "/seguimiento":
  "planes-y-ejercicios/seguimiento-de-sesiones", "/biblioteca": "planes-y-ejercicios/biblioteca-de-ejercicios-y-terapia-manual",
  "/terapia-manual": (ídem), "/dashboard": "primeros-pasos/tu-primer-dia" } as const satisfies Record<string, ArticuloId>`.
  Lo importan solo páginas server.
- **Centro de ayuda del rol:** en Configuración, sección «Ayuda» de SET (SET-0 §4.2 ya la prevé con «el enlace al
  centro de ayuda cuando exista»): primer bloque «Centro de ayuda para <rol>» → `helpRolHref(quienMira)`, en pestaña
  nueva; debajo, lo de siempre (mensajes con soporte). El `href` baja desde `app/(app)/configuracion/page.tsx` como
  string. Los tres menús «Ayuda y soporte» **no cambian** en la v1 (viajan en el shell de `/agenda`); ver la pregunta
  3 de §10.
- **Muro de módulo** (`components/ui/access-wall.tsx`): sin cambios.

### 3.5 Entrada desde el portal del paciente

Orden fijo (D-GA-12): **su consultorio → preguntas → soporte de la plataforma.**

- **Hub:** pestaña «Ayuda» (★SET la ubica: Inicio · Consultorios · Mi cuenta · Ayuda) → `/portal/ayuda`.
  **Consultorio:** botón «Ayuda» en el header (la barra ya tiene cinco) → `/portal/c/<slug>/ayuda`.
- Las dos páginas son server y viven dentro del shell del portal:
  1. **Tu consultorio** (en el hub, una tarjeta por consultorio): WhatsApp y Llamar con `clinicContactHrefs`
     (`ClinicContactList` se muda de «Perfil» a acá, mudanza 39 de SET-0). Sin canales, la línea que ya existe. «Cómo
     llegar» queda fuera de la v1 (D-AYU-19).
  2. **Preguntas frecuentes del paciente:** las 5 primeras de `ayudaFaq` con `roles ∋ paciente`, en `<details>`, con su
     cierre («Si no alcanza: tu consultorio» / «…: soporte de la app») y el link «Ver todas» → `/ayuda/rol/paciente`
     (pestaña nueva: sale del portal instalado).
  3. **Soporte de Consultorio Online** («No vemos tus turnos ni tu historia clínica»): «Escribinos» → `/contacto`
     (queda como ticket; hoy con el origen de contacto general, D-GA-12 difiere uno propio), y **solo si la variable
     está cargada y es válida**: «WhatsApp de soporte» (`NEXT_PUBLIC_SUPPORT_WHATSAPP`, con «No mandes datos de salud
     por acá») y «Llamar a soporte» (`NEXT_PUBLIC_SUPPORT_PHONE`). Horario: «lunes a viernes de 8 a 17».
- **Variables nuevas:** `NEXT_PUBLIC_SUPPORT_PHONE` y `NEXT_PUBLIC_SUPPORT_WHATSAPP` en `lib/env.ts` (opcionales) y en
  `lib/support-contact.ts`: `supportPhone()` y `supportWhatsapp()` devuelven `{ texto, href }` o `null` (lectura con el
  nombre literal, como `supportEmail`; solo dígitos y `+`; `wa.me` con celular argentino válido). Sin variable **no se
  muestra el canal**: nunca un número de ejemplo. `SUPPORT_HOURS = "lunes a viernes de 8 a 17"` en el mismo archivo.
  Lo usan el portal, `/ayuda`, `/ayuda/rol/paciente` y el pie de cada artículo. Tarea de Martin en
  `.docs/EXTERNAL-CONFIG.md`.
- Bundle: las páginas del portal no suman islas (lista y `<details>` nativos): quedan en el nivel del resto del portal
  (≈ 108 kB de 125).

### 3.6 Presupuestos

| Superficie | Tope | Objetivo | Cómo |
|---|---|---|---|
| `/ayuda`, áreas, artículos, rol | 120 kB (grupo `public`) | ≤ 112 | Server components; única isla, el buscador |
| Isla del buscador | — | ≤ 3 kB gzip | Sin dependencias; la lógica en `lib/ayuda/buscar.ts` |
| Script de contexto | — | ≤ 0,7 kB | En línea, sin React |
| `/ayuda/indice.json` | — | ≤ 40 kB sin comprimir | No está en la primera carga |
| `/agenda` | 180 kB | +0 a +0,3 kB | Nodo del server; condición de cierre |
| Resto del workspace con `PageHeader` | 180 kB | +0 | Un `<a>` con un string |
| Portal | 125 kB | +0 | Páginas server |
| Capturas | 61.440 B c/u · 20.971.520 B total | 35 a 45 kB c/u | §4 |

---

## §4 · Arnés de capturas

### 4.1 Archivos

```
playwright.capturas.config.ts
tests/capturas/
  global-setup.ts            guards, consultorio demo, usuarios del GoTrue falso
  global-teardown.ts         borra el consultorio demo; escribe manifest y hoja de contacto
  auth.setup.ts              login por el form real de cada rol → storageState
  support/
    guards.ts                base local, sin VERCEL*, copia aislada
    reloj.cjs                reloj corrido a DEMO_NOW (preload de Node)
    demo-consultorio.ts      arma el consultorio con lib/demo-data.ts + la factory
    demo-extra.ts            lo que demo-data no trae (Secretaría, Facturación, 2.º consultorio, mails)
    sesion.ts                contextos por rol y por vista
    captura.ts               captura(): afirma, marca, dispara, codifica, registra
    webp.ts                  PNG → WebP con el canvas de Chrome
    manifest.ts              lectura y escritura del manifest, poda, hoja de contacto
  <area>.capturas.ts         8 archivos, uno por área (dueño: la sesión de capturas del lote)
  .state/  .out/             gitignoreados
public/ayuda/capturas/<area>/<slug>.<nombre>[.cel].<hash8>.webp
```

`npm run capturas` = `dotenv -e .env.local -- playwright test -c playwright.capturas.config.ts`;
`npm run capturas -- --grep agenda` corre un área (los títulos empiezan con `[<área>]`).

### 4.2 Configuración

- `testDir: "./tests/capturas"`, `testMatch: /\.capturas\.ts$/` (ni Vitest ni el E2E los levantan), `workers: 1`,
  `retries: 0`, `fullyParallel: false`.
- `use`: `channel: "chrome"` (Chrome real), `headless: false` por defecto (`CAPTURAS_HEADLESS=1` lo cambia),
  `deviceScaleFactor: 2`, `locale: "es-AR"`, `timezoneId: "America/Argentina/Buenos_Aires"`, `colorScheme: "light"`,
  `reducedMotion: "reduce"`.
- Proyectos: `setup` (logins) → `compu` (1280 × 800) y `celular` (390 × 844, `isMobile`, `hasTouch`; solo los tests
  `@celular`).
- `webServer`: el **mismo** `tests/e2e/support/start-server.mjs`, con `E2E_PORT=3310`, `E2E_AUTH_PORT=3309`,
  `E2E_APP_DIR=$CAPTURAS_APP_DIR` y el reloj precargado (§4.4). No se escribe otro server.
- Estado propio: `tests/capturas/.state/`. Para eso `tests/e2e/support/e2e-constants.mjs:26` pasa a
  `process.env.E2E_STATE_DIR ?? <el de siempre>` (una línea; sin la variable, el E2E queda igual).
- **Nunca construye en el repo.** El brief prohíbe `next build` acá (Martin comparte `.next` con su `next dev`). El
  arnés exige `CAPTURAS_APP_DIR` (una copia aislada sin `.env*`, como la de `scratchpad/iso/app`) y aborta si apunta a
  la raíz del repo. Las imágenes y el manifest sí se escriben **en el repo**.

### 4.3 Guards (abortan antes de tocar nada)

1. `DATABASE_URL`, `DIRECT_URL` y `DATABASE_URL_SERVICE` con host `localhost` / `127.0.0.1` **y puerto 5433** (el del
   Docker de `.env.local`). Se repite en `global-setup` y en `start-server.mjs` (que ya lo hace, `:52-69`).
2. Ninguna variable `VERCEL*` presente.
3. `CAPTURAS_APP_DIR` definido, distinto del repo y sin archivos `.env*`.
4. Si ya hay un consultorio con el slug de la demo: se borra **solo** si todas sus membresías son de usuarios
   `test-user-…` (nacido de la factory); si no, aborta con el mensaje para resolverlo a mano.
5. Ninguna spec navega a `/plataforma` ni crea un superadmin (`[GA-AYU-C5]` lo busca por texto en `tests/capturas/**`).

### 4.4 Reloj (D-AYU-10)

El elenco tiene fechas fijas («ahora» = jueves 19-nov-2026, 09:40, `lib/demo-data.ts:176`). Sin controlar el reloj, la
agenda de «hoy», la Sala y la Caja salen vacías o con la fecha de la corrida, y **cada regeneración cambiaría casi
todas las imágenes** (y sus hashes: megas de binarios nuevos en git cada vez).

- **Procesos de Node** (GoTrue falso, `next start`): `tests/capturas/support/reloj.cjs`, precargado con
  `NODE_OPTIONS=--require`, reemplaza `Date` por una subclase **corrida** (`ahora = reloj real − (arranque −
  DEMO_NOW)`): el tiempo avanza, pero desde el jueves 19 a las 09:40. Va en el proceso padre y lo heredan los hijos
  (`childEnv` copia `process.env`, `start-server.mjs:249-250`). Tiene que estar en los dos: el verificador de sesión
  rechaza un token «emitido en el futuro» (`lib/session-jwt.ts:77`), así que el GoTrue falso y el server comparten
  reloj.
- **Navegador:** `page.clock.setFixedTime(DEMO_NOW)` (Playwright 1.63) en cada contexto.
- **Lo que sigue con el reloj real:** `now()` de Postgres y los `@default(now())` / `@updatedAt` que resuelve el motor
  de Prisma. Por eso el consultorio se siembra con **todas las fechas explícitas** y las specs **no guardan nada**
  (§4.5): ninguna pantalla capturada depende de una fila escrita con el reloj de la base.
- **Primer paso de AYU-C, antes de todo lo demás (máx. 1 hora):** probar que con el reloj corrido (a) el login por el
  form funciona, (b) `/agenda` muestra el jueves 19 con la línea de «ahora» a las 09:40, (c) `/sala` muestra «En sala»
  con minutos razonables, (d) dos corridas seguidas dan los mismos bytes. Si falla algo que no se arregla en esa hora,
  **plan B:** sin reloj corrido, el elenco se siembra con `DEMO_DAY` = el día de la corrida (el arnés no corre sábados
  ni domingos), y el arnés solo reescribe una imagen si cambió más de un 0,5 % de sus píxeles (comparación en el canvas
  de Chrome contra la anterior). Se pierde la reproducibilidad exacta; el resto del diseño no cambia.

### 4.5 Consultorio demo

`demo-consultorio.ts` usa la factory (nunca seeds) y después escribe con el cliente owner lo que la factory no cubre:

- `createEphemeralTenant(db, { role: "OWNER", vertical: "KINESIOLOGY", saasPlan: "CLINICA" })`: con Clínica ·
  Kinesiología se ve todo lo que el manual nombra (el mismo criterio «todo prendido» del mapa por rol). Después:
  nombre y slug de `DEMO_CLINIC`, el Titular pasa a ser «Lic. Julia Paredes».
- `addPractitioner` × 2 (Martín Sosa, Carla Benítez) y `addStaff` para Secretaría y Facturación; los nombres que
  `demo-data` no trae van en `demo-extra.ts`, con sus mismas reglas (nadie real; los revisa `[GA-AYU-C4]`).
- Servicios de `DEMO_SERVICES`; coberturas con los nombres inventados de `DEMO_PATIENTS` (`addInsurer`); los 13
  pacientes; sede principal, 2 salas (`addRoom`), horarios de `DEMO_JULIA_HOURS`; los turnos de `DEMO_BOOKINGS` con sus
  estados y `arrivedAt`; el plan de `DEMO_PLAN`; los ejercicios de `DEMO_EXERCISES`; los cobros de `DEMO_CASH_ROWS`;
  una ficha firmada, un documento compartido, un archivado de cada tipo que se muestra.
- **Estados posteriores sembrados:** «después de guardar» (turno ya creado, paciente ya importado, cobro ya hecho) se
  siembra; la spec captura el formulario lleno **sin enviarlo** y, aparte, el estado ya guardado. Así las specs son de
  solo lectura y la corrida es repetible.
- Portal: una paciente con usuario propio (Lucía Giménez), incorporación hecha, con turno próximo, un pago pendiente,
  un documento y ejercicios compartidos; un **segundo consultorio** chico (en `demo-extra.ts`) donde también se
  atiende, para «Me atiendo en más de un consultorio».
- Mails: `demo-data` no los tiene («no hay dominio ficticio seguro»). En las capturas donde un mail es inevitable
  (Usuarios, cabecera del portal) se usa el TLD reservado `.example` (`julia@consultorio-almagro.example`), definido en
  `demo-extra.ts` (D-AYU-14). Los usuarios del GoTrue falso llevan esos mails.
- Todo con `createdAt` / `updatedAt` explícitos en la semana de la demo.
- El entorno del server es el del E2E: Mercado Pago, WhatsApp y suscripción en modo falso, o sea **todo prendido**: se
  capturan también los artículos con `requiere`, aunque prod no los publique todavía.

### 4.6 Cada captura afirma el rótulo del paso

```ts
// tests/capturas/agenda.capturas.ts
test("[agenda] dar-un-turno · profesional-y-servicio", async ({ page }) => {
  await abrirNuevoTurno(page);                       // navegación propia de la spec
  await captura(page, "agenda/dar-un-turno/profesional-y-servicio", {
    foco: page.getByLabel("Servicio"),               // dónde va el aro con el número del paso
    recorte: page.getByRole("dialog"),               // qué se recorta
  });
});
```

`captura(page, clave, opts)` hace, en orden:

1. **Busca la clave en el contenido** (`lib/ayuda/indice.ts`, con todo prendido). Si ningún paso ni bloque la declara,
   falla: no hay capturas sin dueño.
2. **Afirma los rótulos.** Toma los `[[ui:…]]` del título y el texto de **ese paso** (menos los de `omite`) y exige que
   cada uno esté visible, con coincidencia exacta, como texto, botón, pestaña o etiqueta de campo. Toma también los
   `[[lugar:…]]` de `ambito: "config"` o `"app"` cuyo rótulo la pantalla debería mostrar. Si un rótulo no está, **la
   captura falla y no se escribe**: el manual dice algo que la app ya no dice.
3. **Afirma el foco:** `opts.foco` existe, es visible y entra entero en el recorte.
4. **Sin placeholders de la factory:** el texto visible no puede tener `test-user-`, `@test.local`, `E2E`, «Kine
   <sufijo>» ni «Staff <ROL>» (los nombres por defecto de `tests/helpers/tenant-factory.ts`), ni nada fuera del elenco
   en los campos de nombre.
5. **Marca el paso:** un `<div>` superpuesto con el aro lima y el número (el del paso ya renumerado), posicionado sobre
   el `foco`. Espera `document.fonts.ready`.
6. **Dispara:** `page.screenshot({ clip, animations: "disabled", caret: "hide", scale: "device" })`. Recorte máximo:
   720 × 560 px CSS en compu (1440 × 1120 reales) y 390 × 700 en celular; más grande, falla.
7. **Codifica a WebP** (§4.7), calcula `sha256`, y si cambió reemplaza el archivo y anota en el manifest
   `{ src, w, h, bytes, sha256, afirma, paso }`.

La spec decide cómo llegar a la pantalla; **qué rótulos se afirman lo decide el artículo**. Por eso regenerar las
capturas es el test del manual (plan §6.2).

### 4.7 Salida, hash y presupuestos

- **WebP sin dependencias:** el PNG va a una pestaña auxiliar del mismo Chrome, se dibuja en un canvas y sale con
  `toBlob("image/webp", q)`. Escalera de calidad: 0,82 → 0,74 → 0,66 → 0,58 → 0,50; se queda con la primera que pese
  ≤ 61.440 B. Si ni a 0,50 entra, **falla** («achicá el recorte»): nunca baja la resolución ni la calidad por debajo.
- **Nombre:** `public/ayuda/capturas/<area>/<slug>.<nombre>[.cel].<hash8>.webp`, con `hash8` = los primeros 8 hex del
  `sha256` de los bytes. Imagen igual ⇒ mismo nombre ⇒ no hay diff.
- **Poda:** al reemplazar una clave se borra el archivo viejo; con `--grep <área>` solo se tocan las claves de esa
  área. Al terminar una corrida completa se borran los archivos que el manifest ya no nombra.
- **Hoja de contacto:** `tests/capturas/.out/hoja.html`, todas las capturas agrupadas por artículo con su paso, sus
  rótulos afirmados y su peso. Es lo que Martin revisa («sin datos reales», plan §10).
- **Las capturas se generan en la Mac de Martin o del orquestador** (Chrome real, fuentes del sistema para lo que no
  cubra `next/font`). CI no las regenera: solo corre el test de presupuesto.
- **Test de presupuesto** (`tests/unit/ayuda-capturas.test.ts`, corre en `npm test`): §6.2.

---

## §5 · Partición

Regla de costo (CLAUDE.md global): ≤ 10 agentes por workflow, nunca un agente por artículo ni por captura. Antes de
lanzar cada ola se avisa cuántos agentes son y el costo estimado.

### 5.1 AYU-1 · cimientos (5 agentes: K → P ∥ C → revisor → integrador)

| Sesión | Modelo | Qué hace | Archivos (dueño único) |
|---|---|---|---|
| **AYU-K** (sola, primera) | Fable, esfuerzo alto | Modelo, lugares, filtros, slugs **completos** de §2, áreas, roles, índice, el artículo piloto «Dar un turno desde la agenda» y todos los tests en `it.fails` | `lib/ayuda/**` salvo `contexto-script.ts` · `tests/unit/ayuda-content.test.ts`, `ayuda-modelo.test.ts`, `ayuda-buscar.test.ts`, `ayuda-capturas.test.ts`, `ayuda-pendientes.baseline.json` |
| **AYU-P** | Fable | Páginas, componentes, buscador, script de contexto, SEO; da vuelta `[GA-AYU-P*]` | `app/(ayuda)/ayuda/**` · `components/ayuda/**` · `lib/ayuda/contexto-script.ts` · `tests/unit/render/ga-ayu-*.test.tsx` · `tests/helpers/ayuda-script-dom.ts` |
| **AYU-C** | Opus | Arnés completo, consultorio demo, las 9 capturas del piloto; da vuelta `[GA-AYU-C*]` | `playwright.capturas.config.ts` · `tests/capturas/**` · `public/ayuda/capturas/**` · `lib/ayuda/capturas.manifest.json` (AYU-K lo deja vacío; desde acá lo escribe solo el arnés) · `package.json` (script `capturas`) · `.gitignore` · `tests/e2e/support/e2e-constants.mjs` (una línea) |
| **AYU-1-REV** | Fable | Revisor sobre el diff real: contratos C-AYU1..9, falsos verdes, accesibilidad del buscador | solo lectura |
| **AYU-1-INT** | Opus | Aplica handoffs y deja `tsc` en 0 | `lib/marketing/routes.ts`, `app/sitemap.ts`, `next.config.mjs`, `middleware.ts`, `tests/unit/robots-sitemap.test.ts`, `tests/unit/pwa-manifest.test.ts` (si el matcher lo pide) |

AYU-K son muchos archivos pero chicos y de una sola pieza (tipos + datos + tests); si pasa de ~50 llamadas, el corte
natural es K1 (tipos, slugs, lugares, filtros, tests) → K2 (piloto, roles, FAQ, buscador puro).

### 5.2 AYU-2 · contenido, en cuatro lotes (8 agentes)

| Lote | Áreas | Artículos | Capturas | Depende de |
|---|---|---|---|---|
| **AYU-2A** | 02 Agenda y recepción + 03 Pacientes e historia clínica | 23 | 82 | SET-2 cerrada (claves de `lib/path-hints.ts` firmes) |
| **AYU-2B** | 04 Planes y ejercicios + 05 Cobros y caja | 19 | 62 | SET-2 cerrada |
| **AYU-2C** | 06 Turnero y sitio + 07 Portal del paciente | 23 | 64 | SET-Z (portal) y SIT (corrida 6) |
| **AYU-2D** | 01 Primeros pasos y equipo + 08 Cuenta y seguridad | 19 | 54 | **SET-Z** (es casi todo Configuración; 08·2 y 08·3 piden SET-3) |

Cada lote es **una sesión de redacción (Fable)**, dueña de `lib/ayuda/areas/<sus dos áreas>/**` (los artículos y el
`index.ts` de cada área). No toca `slugs.ts` (ya está completo desde AYU-K): un cambio de slug va como handoff.
Verifica cada rótulo con búsqueda en el código (no leyendo pantallas enteras) y deja en su informe la lista
`rótulo → archivo:línea`, como NOTAS §3. Si una sesión no llega con ~50 llamadas, el orquestador la corta en dos
corridas **por área**, nunca por artículo.

Las capturas van en **dos sesiones de Opus, seriales** (el arnés usa un solo consultorio demo y un solo server: dos
corridas a la vez se pisan):

- **AYU-CAP1** (después de 2A y 2B): `tests/capturas/{agenda,pacientes,planes-y-ejercicios,cobros}.capturas.ts`.
- **AYU-CAP2** (después de 2C y 2D): `tests/capturas/{turnero-y-sitio,portal,primeros-pasos,cuenta}.capturas.ts`.

Cada una amplía `demo-consultorio.ts` con lo que le falte (dueña de ese archivo mientras corre), corre su parte y
entrega la hoja de contacto. Un rótulo que la captura no encuentra es un hallazgo para la redacción (o un bug de copy
de la app): no se «arregla» relajando la afirmación.

Cierran **AYU-2-REV** (Fable: exactitud contra la app, guía de redacción, C-AYU8) y **AYU-2-INT** (Opus).

Orden real: 2A ∥ 2B → CAP1 → (SET-Z) → 2C ∥ 2D → CAP2 → REV → INT. Si SET-Z ya cerró, 2A..2D van las cuatro en
paralelo y las dos de capturas después.

### 5.3 AYU-3 · enlaces desde las pantallas y FAQ (5 agentes)

| Sesión | Modelo | Qué hace | Archivos |
|---|---|---|---|
| **AYU-3a** | Fable | `help` en `PageHeader`; link en las 12 pantallas de `PANTALLA_AYUDA` (Agenda y Sala por nodo del server); «Centro de ayuda para <rol>» en Configuración | `components/ui/page-header.tsx` + `.module.css` · las `page.tsx` de `app/(app)/{agenda,sala,pacientes,pacientes/importar,caja,cobros,reportes,planes,seguimiento,biblioteca,terapia-manual,dashboard,configuracion}` · `components/agenda/agenda-toolbar.tsx` y `components/sala/sala-header.tsx` (solo el hueco del nodo) |
| **AYU-3b** | Fable | Ayuda dentro del portal y variables de soporte | `app/(portal)/portal/(hub)/ayuda/page.tsx` · `app/(portal)/portal/c/[slug]/ayuda/page.tsx` · `components/portal/ayuda/**` · `lib/support-contact.ts` · `lib/env.ts` (dos variables) · `lib/portal-paths.ts`, `lib/portal-nav.ts` y el header del consultorio (**si SET no los dejó ya**; si no, handoff) |
| **AYU-3c** | Fable | FAQ ampliada por rol, `FAQPage` en `/ayuda` y en la del paciente, «Más preguntas en la ayuda» en la FAQ de la home, «Cómo se usa» en las páginas de módulo | `lib/ayuda/faq.ts` · `components/marketing/home/faq.tsx` (un link) · `components/marketing/features/module-page.tsx` (un link) |
| **AYU-3-REV** | Fable | Revisor del diff | solo lectura |
| **AYU-3-INT** | Opus | Handoffs, `tsc`, `perf:bundle` en la copia aislada | lo ajeno |

AYU-3 va **después de SET-Z** (toca páginas y paneles que SET mueve) y después de AYU-2 (enlaza artículos escritos:
`[GA-AYU-3a1]` exige que cada pantalla apunte a un artículo existente).

### 5.4 AYU-Z · cierre (6 agentes)

- **ZA** (Fable, contenido y verdad): cada artículo contra la app, por lote (4 lotes, no 84 artículos sueltos);
  claims; datos reales en la hoja de contacto.
- **ZB** (Fable, UX, copy, accesibilidad y SEO): Chrome real a 1728 × 960 y 390 × 844 y WebKit, contra el prototipo;
  teclado y lector en el buscador; títulos y descripciones.
- **ZF1** (Opus, contenido y server) y **ZF2** (Fable, UI): arreglan lo alto y lo bloqueante; lo medio y bajo lo
  confirma quien lo arregla.
- **ZG** (Opus, gate): build aislado · `perf:bundle` · unit en UTC y AR · ratchets · `npm run capturas` completo **dos
  veces** (la segunda sin diff) · pendientes en cero · Lighthouse de `/ayuda` y de un artículo · E2E `ayuda.spec.ts`.
- **DOC** (Opus): ADR-057, `.docs/TESTING.md` (capa de capturas), `EXTERNAL-CONFIG.md` (las dos variables y el
  horario), QA manual, ROADMAP, AUDIT «Ronda GA» y los IDs nuevos en CLAUDE.md.

### 5.5 Dependencia con SET

| Momento de SET | Qué puede correr de AYU |
|---|---|
| SET en curso | **AYU-1 entera.** No toca Configuración ni `lib/path-hints.ts`; el piloto solo nombra `app:agenda`, `profesionales` y `mi-agenda#servicios`, que SET-0 conserva |
| SET-2 cerrada (mudanzas hechas, claves firmes) | AYU-2A y AYU-2B, y AYU-CAP1 |
| SET-3 cerrada (contraseña, email, portal) | Los artículos 08·2, 08·3 y los ★SET del portal |
| **SET-Z** | AYU-2C, AYU-2D, AYU-CAP2 y todo AYU-3 |

Tres reglas para no pisarse: (1) AYU **no edita** `lib/path-hints.ts` ni `tests/unit/cf6d-feature-map.test.ts`
mientras SET esté abierta: lo que necesite va como handoff; (2) los artículos nombran Configuración **solo** por
`PathHintKey`, así que un rótulo que SET cambie después no los rompe; (3) si SET retira una clave que un artículo ya
usa, lo ve `tsc` y lo arregla el integrador de la ola que esté abierta.

### 5.6 Handoffs previstos

| ID | A quién | Cambio |
|---|---|---|
| H-AYU-1 | SET (la sesión que actualiza el mapa por rol) o AYU-1-INT si SET ya cerró | Extraer `PROFILES`, `MAP`, `CONSULTORIO` y `ATIENDE` de `tests/unit/cf6d-feature-map.test.ts` a `tests/helpers/feature-map.ts` (solo datos); el test los importa. Sin cambio de comportamiento |
| H-AYU-2 | AYU-1-INT | `lib/marketing/routes.ts:304-305`: `/ayuda` indexable con su `sitemap` |
| H-AYU-3 | AYU-1-INT | `app/sitemap.ts`: sumar `ayudaSitemapEntries()`; `tests/unit/robots-sitemap.test.ts:234-275` |
| H-AYU-4 | AYU-1-INT | `next.config.mjs`: `Cache-Control` inmutable para `/ayuda/capturas/:path*` |
| H-AYU-5 | AYU-1-INT | `middleware.ts:297`: `ayuda/capturas/` fuera del matcher (y su test) |
| H-AYU-6 | SET | Secciones con ancla que la ayuda necesite en `SECTION_HINTS` (las pide cada lote en su informe) |
| H-AYU-7 | dueño del perfil del paciente | Rótulos de las pestañas del perfil en un módulo puro, si hoy viven en un componente cliente |
| H-AYU-8 | SET | Ubicar «Ayuda» en el nav del hub y el botón en el header del consultorio (mudanzas 39 y 40 de SET-0); si SET no lo hace, lo hace AYU-3b |

---

## §6 · Tests primero

La ayuda no escribe datos, pero el contrato va igual en rojo primero: AYU-K deja **todos** estos como
`it.fails("[GA-AYU-…] …")` y cada sesión da vuelta los suyos. Símbolos reales: el índice, los lugares, `navFor`,
`capabilitiesForMember`, `PATH_HINTS`, el manifest; se mockea solo el entorno.

### 6.1 `tests/unit/ayuda-content.test.ts` (AYU-K)

| ID | Qué afirma |
|---|---|
| `[GA-AYU-K1]` | `AYUDA_SLUGS`, los archivos de `lib/ayuda/areas/**` y `ARTICULOS` coinciden uno a uno (menos los pendientes del ratchet); cada archivo exporta el `area` y el `slug` de su ruta; ningún área se llama como un reservado; slugs en `[a-z0-9-]`, sin repetir |
| `[GA-AYU-K2]` | Todo token parsea; cada `[[lugar:…]]` y cada `donde` es una `LugarKey` que `lugar()` resuelve; ninguno es de Plataforma; cada `[[art:…]]` y cada `relacionados` existe, no se enlaza a sí mismo y no pide más `requiere` que quien lo enlaza |
| `[GA-AYU-K3]` | Cada lugar existe de verdad: los `nav` están en `NAV_ITEMS` y tienen `page.tsx`; los del portal están en su nav; los `literal` tienen su rótulo, tal cual, en el archivo de `evidencia` (los de `PATH_HINTS` ya los cubre `[CF5-B1]`) |
| `[GA-AYU-K4]` | **Par (rol, lugar):** para cada bloque, cada rol que lo ve y cada lugar que nombra, `queVe(rol, lugar)` es verdadero (nav con los símbolos reales; pestañas con `tests/helpers/feature-map.ts`); en una nota `pedir`, al revés. Ningún artículo de `paciente` nombra un lugar de la app, ni uno del equipo un lugar del portal como propio |
| `[GA-AYU-K5]` | Capturas: toda clave empieza con el id de su artículo; no se repite; tiene `alt`; está en el manifest o en pendientes; **no hay huérfanas** (clave del manifest que ningún artículo declara, archivo que el manifest no nombra); los `afirma` del manifest incluyen los `[[ui:…]]` actuales del paso («captura vieja: regenerá») |
| `[GA-AYU-K6]` | Formas: `titulo` ≤ 60 y único; `tituloSeo ?? titulo` ≤ 44; `resumen` de 50 a 160 y único (también contra las descripciones del registro); `roles` no vacío; `donde` no vacío; fechas válidas y `actualizado ≥ publicado`; al menos un bloque `pasos` salvo los artículos de concepto listados; `tarea` ≤ 28 |
| `[GA-AYU-K7]` | Filtros: con `TODO_APAGADO` no aparece ningún artículo, bloque ni paso con `requiere`, ni en el índice del buscador ni en el sitemap; con `TODO_PRENDIDO`, todos; un artículo que queda sin pasos al filtrar no se publica |
| `[GA-AYU-K8]` | Chips derivados: para cada `modulo` usado, `minimumPlanFor` da un plan o la pieza lleva `vertical`; ningún texto escribe a mano «plan Individual / Consultorio / Clínica» ni un precio (los precios salen del catálogo) |
| `[GA-AYU-K9]` | Menciones con bandera (C-AYU8) sobre el texto renderizado; y la lista «nunca» |
| `[GA-AYU-K10]` | `lib/ayuda/href.ts` y `slugs.ts` no tienen imports de valor; ningún `"use client"` importa por valor el índice ni los artículos (grafo de `tests/helpers/import-graph.ts`) |
| `[GA-AYU-K11]` | Sin datos reales: ningún artículo trae un mail, un teléfono, un CUIT ni un DNI que no sea del elenco; ningún nombre propio fuera de `lib/demo-data.ts` y `demo-extra.ts` |
| `[GA-AYU-K12]` | Ratchet de pendientes: `ayuda-pendientes.baseline.json` (artículos sin escribir, capturas sin generar) solo baja; un pendiente que ya existe hace fallar el test; **en AYU-Z está vacío** |
| `[GA-AYU-K13]` | Roles: los 5 con rótulo; `ayudaRolDe` cubre los 12 perfiles del mapa; «Tu primer día» y «Lo de todos los días» de cada rol son artículos de ese rol y publicados con todo apagado |

`ayuda-modelo.test.ts`: `parseInline` (tokens, `|corto`, mal cerrados), `articuloVisible` (renumera pasos),
`inlineATexto`. `ayuda-buscar.test.ts` `[GA-AYU-K14]`: `normalizar` (tildes, mayúsculas, ñ), orden de `puntuar`,
«todas las palabras», tope de 8, y que el índice no lleve cuerpos ni nada sin publicar.

### 6.2 `tests/unit/ayuda-capturas.test.ts` (presupuesto; AYU-K lo escribe, AYU-C lo da vuelta)

| ID | Qué afirma |
|---|---|
| `[GA-AYU-C1]` | Cada archivo de `public/ayuda/capturas/**` es `.webp` y pesa ≤ 61.440 B |
| `[GA-AYU-C2]` | La suma es ≤ 20.971.520 B y hay ≤ 300 archivos |
| `[GA-AYU-C3]` | El `hash8` del nombre es el del contenido; `bytes`, `w` y `h` del manifest coinciden con el archivo; ancho ≤ 1440 (compu) u 780 (celular) |
| `[GA-AYU-C4]` | El elenco extra (`demo-extra.ts`) cumple las reglas de `lib/demo-data.ts` (rango de teléfonos, DNI `00000xxx`, coberturas inventadas, mails `.example`) |
| `[GA-AYU-C5]` | Ninguna spec navega a `/plataforma`, ni usa `page.route` para inventar datos, ni envía un formulario fuera de la lista corta permitida (con motivo); `guards.ts` rechaza una base que no sea local (se prueba con URLs falsas, sin conectar) |
| `[GA-AYU-C6]` | `reloj.cjs`: con `CAPTURAS_NOW` fijo, `Date.now()` arranca ahí y avanza; `new Date(iso)` no se toca |

### 6.3 Páginas, buscador y enlaces

| ID | Sesión | Qué afirma |
|---|---|---|
| `[GA-AYU-P1]` | AYU-P | Render del piloto: un `<h1>`, migas, «Para quién es», «Dónde está» sin separadores escritos, pasos numerados, el paso con `modulo` con su chip, la nota `pedir` con `data-roles` |
| `[GA-AYU-P2]` | AYU-P | Metadata: canónica absoluta sin consulta, título y descripción únicos, `og:type` `article`; JSON-LD: `TechArticle` + `BreadcrumbList` válidos y sin vacíos; `FAQPage` igual a lo que se ve |
| `[GA-AYU-P3]` | AYU-P | Páginas `force-static`, `dynamicParams = false`, sin `cookies()` ni `headers()`; `generateStaticParams` = lo publicado; `/ayuda` sin `robots` literal |
| `[GA-AYU-P4]` | AYU-P | `help_search`: se llama con `{ results }` y nada más; `results` ≤ 50; una vez por consulta asentada; el archivo de la isla no pasa el texto a `track` |
| `[GA-AYU-P5]` | AYU-P | Script de contexto (DOM simulado): valores fuera de lista se ignoran; guarda en `sessionStorage`; limpia la consulta; sin `storage` no rompe; pesa ≤ 700 B |
| `[GA-AYU-P6]` | AYU-P | Sin JS se ve todo: ninguna pieza nace con `hidden` ni `display:none` en el HTML del server |
| `[GA-AYU-P7]` | AYU-P | Portada del rol: «Lo que ves» = `navFor` del perfil; «Lo que no ves» = el resto con su motivo; ninguna lista escrita a mano |
| `[GA-AYU-3a1]` | AYU-3a | Cada entrada de `PANTALLA_AYUDA` apunta a un artículo existente; con `TODO_APAGADO`, una pantalla cuyo artículo no se publica no muestra el link |
| `[GA-AYU-3a2]` | AYU-3a | `PageHeader` con `help` pinta un `<a target="_blank" rel="noopener">` con nombre accesible; sin `help`, el HTML es el de antes |
| `[GA-AYU-3a3]` | AYU-3a | `agenda-toolbar.tsx` y `sala-header.tsx` no importan nada de `lib/ayuda` |
| `[GA-AYU-3b1]` | AYU-3b | `supportPhone` / `supportWhatsapp`: `null` sin variable o con basura; con valor válido, `tel:` y `wa.me` correctos; el portal no pinta el canal sin variable |
| `[GA-AYU-3b2]` | AYU-3b | Ayuda del portal: orden consultorio → preguntas → soporte; el contacto del consultorio usa `clinicContactHrefs` |
| `[GA-AYU-3c1]` | AYU-3c | Las preguntas de `faqItems()` aparecen en la ayuda con el mismo texto e `id` |
| `[GA-AYU-3c2]` | AYU-3c | Ids de FAQ únicos y con forma de token de GA4; cada pregunta del paciente tiene `siNoAlcanza` |

E2E `tests/e2e/ayuda.spec.ts` (AYU-Z): `[GA-AYU-E1]` buscar «turno» y abrir el artículo con teclado; `[GA-AYU-E2]`
«¿Cómo funciona?» desde Pacientes abre la ayuda con el rol; `[GA-AYU-E3]` cero pedidos a Google en app → ayuda sin
consentimiento; `[GA-AYU-E4]` la ayuda del portal en 390.

Ratchets que cada sesión corre al cerrar: `public-claims`, `public-surface-imports`, `cf5-path-separators`,
`design-tokens`, `cf6d-orphans`, `ga-load-ratchets`, `mb2-tier-ratchets`, `cf5-save-ratchets`.

---

## §7 · Guía de redacción

1. **Voseo rioplatense, segunda persona, presente.** «Tocá», «elegí», «vas a ver». Sin «usted», sin «debes», sin
   «haz clic».
2. **Título = lo que la persona quiere hacer**, con verbo en infinitivo: «Cobrar un turno en la caja». No el nombre de
   la pantalla.
3. **Un paso, una acción.** Empieza con el verbo, nombra el control con `[[ui:…]]` y dice qué pasa después. Máximo 8
   pasos; si son más, son dos artículos.
4. **El nombre exacto de la pantalla.** Los lugares con `[[lugar:…]]`, los controles con `[[ui:…]]`. Nada de «el botón
   azul de arriba» ni de caminos con flechas.
5. **Primero lo común, después la excepción.** El caso raro va en una nota («¿No aparece el servicio?»), no en el paso.
6. **No prometas lo que está apagado.** Lo que depende del entorno lleva `requiere`; lo que depende del plan o del tipo
   de consultorio lleva `modulo` o `vertical`. Nunca escribas el nombre de un plan ni un precio: salen solos.
7. **Decí quién puede.** Si un rol no ve una opción, una nota `pedir` con a quién pedírsela. Nunca mandes a alguien a
   una pestaña que no tiene.
8. **Sin datos reales.** Ejemplos solo del elenco de `lib/demo-data.ts`. Ningún nombre de cliente, obra social real,
   DNI verosímil, mail ni teléfono.
9. **Vocabulario del producto:** Secretaría (con tilde) · seña · link de pago · reintegro · Mercado Pago completo ·
   historia clínica y ficha clínica (los datos de contacto son «datos del paciente») · «Documentos» del portal no es
   «Archivos» · «Caja» no es «Cobros» · archivar y restaurar, no «borrar» · supresión solo para el pedido del paciente.
   «Plan» siempre con apellido la primera vez: plan de tratamiento, plan de Consultorio Online, plan de la obra social.
10. **Sin jerga ni marketing.** Ni «potente», ni «fácil», ni «simplemente». Oraciones cortas. Sin signos de admiración.
11. **En la ayuda del paciente**, cada respuesta cierra con con quién hablar: su consultorio (turnos, pagos, salud) o
    soporte de la app (cuenta e ingreso). Nunca consejos de salud.
12. **Plata y fechas** como en la app: `formatARS`, hora de Argentina.

---

## §8 · Verificación y cierre de sesión

- Toda sesión con UI (AYU-P, 3a, 3b, ZF2): Chrome real con ventana a 1728 × 960 y 390 × 844 (DPR 2) y WebKit, en frío,
  capturas a 0,7 s y 3 s, contra `brand-kit/prototipos/ayu-0-ayuda/` en las mismas posiciones; copia aislada en
  `:3100` (brief «Verificación obligatoria»). Además: navegación sin JS y con movimiento reducido.
- Cierre de cada sesión: `npx tsc --noEmit` · `TZ=UTC npm test` del área y los ratchets de §6 · `npm run
  guard:isolation` · informe con archivos, tests por ID, handoffs y lo que quedó afuera.
- Sin migraciones en todo el bloque. Sin escrituras de datos de la app.

---

## §9 · Decisiones con default (no bloquean)

| ID | Tema | Default |
|---|---|---|
| D-AYU-1 | Página de área `/ayuda/<área>` | Sí: hace falta para las migas y ordena el índice |
| D-AYU-2 | «Según quién está logueado» | Lo resuelve el link que arma la app (`?como=`, `plan`, `tipo`) y un script en línea; la ayuda sigue estática. Se recuerda en `sessionStorage` (por pestaña: no queda en una compu compartida de recepción) |
| D-AYU-3 | Roles de la ayuda | Cinco. Co-titular y Administrador/a con «Configuración» leen el manual del Titular (con notas); Administrador/a sin «Configuración», el de Secretaría |
| D-AYU-4 | Nombre del rol | «Secretaría» en la ayuda; en «Qué puede hacer cada rol» se aclara cómo figura en Usuarios, leyendo `roleLabel` (hoy «Secretario/a») |
| D-AYU-5 | Función apagada en el entorno | No se publica (404, fuera del buscador y del sitemap). Plan y tipo de consultorio: se publica con chip |
| D-AYU-6 | Qué se indexa | `/ayuda`, áreas y artículos, sí. Portadas de rol del equipo, `noindex`. La del paciente, sí |
| D-AYU-7 | Lugares como link a la app | No en la v1: texto con el rótulo real |
| D-AYU-8 | «¿Te sirvió?» | Fuera de la v1 (pide evento nuevo o migración) |
| D-AYU-9 | Panel lateral dentro de la app (variante B) | Descartado por ahora; queda anotado en el Bloque C |
| D-AYU-10 | Reloj de las capturas | Corrido a `DEMO_NOW` en Node y fijo en el navegador, con la prueba de una hora al empezar AYU-C; plan B en §4.4 |
| D-AYU-11 | Las specs de capturas | No guardan datos: el «después» se siembra |
| D-AYU-12 | WebP | Lo codifica Chrome (canvas). Sin `sharp` ni otra dependencia |
| D-AYU-13 | Celular | Compu por defecto; celular solo si el paso cambia. `<picture>` por ancho de pantalla, sin conmutador |
| D-AYU-14 | Mails en capturas | Se evitan; donde no se puede, dominio `.example` |
| D-AYU-15 | Elenco que falta (Secretaría, Facturación, segundo consultorio) | En `tests/capturas/support/demo-extra.ts`, no en `lib/demo-data.ts` (ese es de la cara pública) |
| D-AYU-16 | Slugs | Congelados al publicar; renombrar pide una redirección en `next.config.mjs` |
| D-AYU-17 | Claims en `lib/ayuda` | Tabla de menciones con bandera (C-AYU8), no el guard de `public-claims` |
| D-AYU-18 | Canales de soporte | Formulario siempre; WhatsApp y teléfono solo con su variable cargada; horario fijo «lunes a viernes de 8 a 17» |
| D-AYU-19 | «Cómo llegar» en la ayuda del portal | Fuera de la v1 (el contexto del consultorio no trae la dirección) |
| D-AYU-20 | «Tu primer día» con tildes | Sí, guardadas en `localStorage` por rol, con el mismo script en línea |
| D-AYU-21 | Menús «Ayuda y soporte» | No cambian; el centro de ayuda entra por Configuración › Ayuda y por «¿Cómo funciona?» |
| D-AYU-22 | Chrome del arnés | Con ventana por defecto; `CAPTURAS_HEADLESS=1` para correrlo sin ella |
| D-AYU-23 | Imagen para compartir de un artículo | La del sitio; una por artículo queda para la fase de guías |
| D-AYU-24 | Tope de capturas | 300 archivos (18 MB al techo de 60 kB) |
| D-AYU-25 | Mapa por rol compartido | `tests/helpers/feature-map.ts` (H-AYU-1) |
| D-AYU-26 | Artículos que dependen de SIT (06·6 y 06·8) | Se escriben si SIT los entregó; si no, quedan en pendientes y no frenan el cierre de AYU (se cierran con SIT) |

---

## §10 · Preguntas abiertas para Martin (con default)

1. **¿El WhatsApp de soporte se le muestra también al paciente?** Default: sí, con «No mandes datos de salud por acá».
   Alternativa: solo al equipo; al paciente, formulario y teléfono.
2. **«Secretaría» o «Secretario/a».** La ayuda dice «Secretaría»; la app, «Secretario/a» (`lib/role-label.ts:28`).
   Default: la ayuda queda como está y aclara una vez el nombre de la app. Recomendación: que SET cambie el rótulo de
   la app a «Secretaría» y quede uno solo.
3. **¿«Ayuda y soporte» del menú de cuenta abre el centro de ayuda?** Default: no, sigue yendo a Configuración (donde
   el primer bloque pasa a ser «Centro de ayuda para <tu rol>»). Cambiarlo cuesta bytes en el shell de `/agenda`.
4. **Administrador/a.** Default: sin manual propio (D-AYU-3). ¿Alcanza?
5. **Portadas de rol en Google.** Default: las del equipo no se indexan; la del paciente sí.
6. **Teléfono y WhatsApp de soporte:** hasta que cargues las dos variables, esos canales no aparecen (queda solo el
   formulario). ¿Los cargás antes del push o después?
7. **Artículos con Mercado Pago, WhatsApp, avisos y directorio:** se escriben y se capturan ahora (el arnés los tiene
   prendidos), pero **no se publican** hasta que el entorno de prod los prenda. Default: así. Alternativa: publicarlos
   con un cartel «todavía no disponible» (no lo recomiendo: es prometer una función apagada).

Hallazgo suelto para el Bloque C (de NOTAS §5.10, sigue vigente): «Sólo este turno» con tilde
(`components/agenda/controls.tsx:146`) cuando el resto de la app escribe «solo».
