# GA · Corrida 5 · brief común (21-nov)

Plan: `~/.claude/plans/necesito-que-asumas-el-nifty-flask.md` (§2, §2b, §2c, §5.2, §5.5, §5.7, §5.8, §5.9, §9b). Rama
`refactor-landing-social-manual`, base `db940a4`. Lo leen todas las sesiones de la corrida antes de empezar.

## Reglas duras (AGENTS.md §4, sin excepciones)

- Nada de git que escriba. No leer ni imprimir `.env`. Nada contra prod. Sin seeds, `migrate reset`, `migrate dev` ni
  `next build` (el build aislado lo corre el orquestador).
- **Un dueño por archivo.** Si necesitás cambiar un archivo que no es tuyo, dejá el cambio exacto como *handoff* al
  final del informe. Archivos seriales que **nadie** toca en esta corrida salvo su dueño explícito: `app/globals.css`,
  `next.config.mjs`, `lib/onboarding-logic.ts`, `app/sitemap.ts`, `app/robots.ts`, `lib/marketing/routes.ts`,
  `tests/unit/ga-load-ratchets.baseline.json`, `tests/unit/cf6d-orphans.test.ts`, `lib/saas-plans-public.ts`.
- Al cerrar: `npx tsc --noEmit` = 0, los tests de tu área + `public-claims`, `public-surface-imports`, `cf6d-orphans`,
  `mb2-tier-ratchets`, `design-tokens`, `ga-load-ratchets` en verde (`TZ=UTC npx vitest run <archivos>`). Informe
  corto en castellano: archivos tocados, tests nuevos con su ID, handoffs y lo que quedó afuera.

## Contratos de las páginas públicas (C-F7, ADR-021; copiados del plan)

- Superficies públicas **sin** framer, toast, modal, drawer ni `lib/motion*` (ratchet `public-surface-imports`). Sin
  Google Fonts (fuentes self-hosteadas). Sin `backdrop-filter` (D-VX9). JS inicial ≤ 120 kB (`/` está en 108).
- Todas `force-static`. Los componentes de página son **server**; las únicas islas cliente permitidas son las que ya
  existen (`components/marketing/{mobile-nav,reveal,page-enter}.tsx`, el form de contacto). Movimiento por CSS con el
  sistema de `components/marketing/motion.ts` / `motion.module.css` y `data-rv` + `Reveal`.
- Shell: `MarketingShell` (`components/marketing/shell.tsx`). Escenas: `components/scenes/*` (server, `aria-hidden`,
  `inert`, sin `href`, sin `"use client"`, sin hex; prop `run`). Elenco ficticio único: `lib/demo-data.ts`.
- Guard de claims (`tests/unit/public-claims.test.ts`): **sin cifras ni testimonios inventados**, nada de «+N
  consultorios», «el más usado», porcentajes de mejora ni «líder». Montos ficticios solo dentro de escenas (D-GA-8).
- Copy en español rioplatense (voseo), **claro y profesional, no canchero**. Hero de la home: «Toda la gestión de tu
  consultorio, en un solo lugar.» sobre fondo **azul (Sky)**. Lima solo como acento; un solo bloque lima fuerte por
  página (la oferta). La Bruma sin punto lima sólido.
- CTA principal: **«Creá tu cuenta»** → `/signup` (sin prometer días de prueba hasta BIL). Secundario: «Ver precios» →
  `/precios`. Contacto → `/contacto`; Sitio PRO → `/contacto?motivo=sitio-pro`.
- **Precios (§2b/§2c, literal):** «en grande el **precio mensual equivalente pagando el año** (con el 10 %), y debajo el
  precio regular» · «El precio regular **no se tacha**: va más chico» · interruptor **«Pagar mensual»** que muestra los
  precios de lista y saca el Sitio bonificado, con la leyenda debajo de que **pagando el año el sitio web va
  bonificado** (Consultorio y Clínica) · Sitio **$149.000 por única vez** · Sitio PRO **a presupuesto** · precios
  **finales**, sin IVA discriminado. Los precios de lista salen de `getPublicPlanCatalog()` (`priceCents` null →
  «Consultá»); el % anual (10), el precio del Sitio (14.900.000 centavos) y la oferta lanzamiento viven como **defaults
  en código** hasta M41 (plan §5.9), en `lib/marketing/offer.ts` (lo crea la sesión Precios). Montos con `formatARS`.
- Fuente visual: `brand-kit/prototipos/lab-4-sistema/landing-home.html` y `landing-paginas.html` (y `NOTAS.md`). Se
  reconstruye en la app con los tokens de `app/globals.css`, no se copia el HTML.
- **GA4:** atributos `data-ga-*` según la taxonomía cerrada de `lib/analytics/events.ts` (`cta_click` con
  `data-ga-cta` ∈ `probar_gratis|ver_precios|contacto|ingresar` y `data-ga-loc` token; `pricing_toggle`; `select_plan`;
  `feature_view`; `segment_view`; `faq_open`). Leé el comentario de cabecera del archivo y el de
  `lib/analytics/inline-script.ts` para la sintaxis exacta. GA4 queda inerte sin id (decisión de Martin: lo de consola
  se hace al pushear).
- Las páginas siguen con `robots: { index: false }` hasta WEB-3 (lo saca la sesión SEO-1).
- `reducedMotion`: el estado final se ve completo sin animación; sin JS también.

## Dueños de la ola A

| Sesión | Modelo | Archivos |
|---|---|---|
| WEB-2 PRE (Precios) | Fable | `app/(marketing)/precios/**`, `components/marketing/pricing/**` (nuevo; exporta `PricingSection` con `variant: "full" \| "teaser"` para la home), `lib/marketing/offer.ts` (nuevo), sus tests |
| WEB-2 FUN (Funcionalidades) | Fable | `app/(marketing)/funcionalidades/**`, `components/marketing/features/**`, `lib/marketing/modulos.ts` (nuevo), sus tests |
| WEB-2 SEG (Para y Seguridad) | Fable | `app/(marketing)/para/**`, `app/(marketing)/seguridad/**`, `components/marketing/segments/**`, `components/marketing/security/**`, `lib/marketing/segmentos.ts` (nuevo), sus tests |
| WEB-1c ESC (Escenas III) | Opus | `components/scenes/**` (nuevas: plan, ejercicios, sesion, semana, mi-agenda, strip-agenda, site; y obras sociales/DNI ficticios en los `.data.ts`), `lib/demo-data.ts`, sus tests |
| LOAD-PAC2 + MISC | Opus | los archivos de esas filas en `.docs/plannings-claude/ga-load0-relevamiento.md` §6 |
| LOAD-PLT + PUB | Opus | los archivos de LOAD-PLT1/2 y LOAD-PUB de esa misma tabla (en `onboarding/*` solo carga, nada de GA4) |

Ola B (después): WEB-2 HOME (Fable; `app/page.tsx`, `components/landing/**` se retira o reusa), SEO-1 + GA4-MNT (Opus;
dueño de los seriales `app/sitemap.ts`, `app/robots.ts`, `lib/marketing/routes.ts`, `next.config.mjs`, saca los
`noindex`, monta `GaMount` en público y `/signup`, saca `/onboarding` de la lista blanca). Cierre: revisor + integrador
(dueño de `cf6d-orphans.test.ts` y del baseline de `ga-load-ratchets`).

Las páginas de la ola A importan escenas que **ya existen** (`agenda`, `turnero`, `portal`, `notification`,
`recepcion`, `cobro`, `caja`, `ficha`, `importar`, `reportes`); las nuevas de ESC las suma el integrador o la home.
