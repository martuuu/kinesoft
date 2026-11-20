/**
 * Presupuesto de bundle por grupo de ruta (VX F-e, contrato C-F6).
 *
 * kB gz de JS inicial (root + layouts + page). blocking = `check-bundle-budget.mjs` sale 1 si la ruta excede o crece
 * > 10 % sobre baseline.
 *
 * Por qué grupos y no un número global: hasta F-e había dos cortes (150 kB «públicas» / 180 resto) y el de 150 lo
 * cumplía todo con margen, aunque el root cargaba framer-motion (~35 kB) en superficies que no lo usan (H-BUNDLE). Los
 * números de cada grupo salen de lo medido sin framer en el root (públicas ~105-112 kB) más un margen chico: el turnero
 * suma el selector de horarios y el checkout, el portal su shell. Workspace/Plataforma/onboarding quedaron en reporte
 * hasta PF1-Z (16-oct, D-PF-B): PF1 los bajó (máx. workspace 260,6 → 175,7 en /agenda; ver `.docs/PERF.md` §PF1) y
 * desde ahí bloquean igual que el resto.
 *
 * El orden importa: `groupFor` devuelve el PRIMER match, y `workspace` (/.*\/) es el comodín final. `/plataforma-mfa`
 * cae en `plataforma` porque /^\/plataforma/ también lo matchea. `/cuenta` y `/onboarding` NO son públicas (C-F7: usan
 * modales/toast), por eso no están en `public`.
 */
export const BUNDLE_GROUPS = [
  {
    id: "public",
    budget: 120,
    blocking: true,
    match: [
      /^\/$/,
      /^\/(login|signup|forgot|reset)$/,
      /^\/auth\//,
      /^\/invite\//,
      /^\/(sin-acceso|suspendido|cuenta-desactivada|mantenimiento|verificar-acceso|elegir-consultorio)$/,
      /^\/_not-found$/,
      // DIR-3a: directorio público (mismas reglas que la landing: sin providers ni framer).
      /^\/profesionales/,
      /^\/consultorios(\/|$)/,
      // TP-3i (§25.2 hallazgo 14): link de pago `/pagar/[token]`. Sin el match caía en `workspace` (180): es la página
      // que el paciente abre desde WhatsApp o el mail, server sin providers ni framer (guard de superficies públicas).
      /^\/pagar\//,
      // LG-P (PV §27): `/terminos` y `/privacidad`, `force-static` y sin JS propio. Sin el match caían en `workspace`
      // (180). Anclado con `$`: una ruta futura que empiece con «terminos» no entra acá por accidente.
      // CF6c (P0C-12): más las dos versiones que vienen (`/terminos/proxima`, `/privacidad/proxima`, LEG-PUB) y el link
      // de confirmación de la supresión (`/privacidad/confirmar`, SUP-PUB). Solo esas tres: `/privacidad/otra` no entra.
      /^\/(terminos|privacidad)(\/(proxima|confirmar))?$/,
      // TK-U2 (PV §27): `/contacto`, la entrada única de contacto (lead o ticket de sesión). Sin el match caía en
      // `workspace` (180). Anclado con `$`, como los legales.
      /^\/contacto$/,
      // CF3 (SD-R, §30 D-CF3-10): la sede digital `/<slug>` (`app/(sede)/[slug]/`; `cleanRoute` saca el grupo y queda
      // `/[slug]`). Es la página que el paciente abre desde Google o Instagram: sin el match caía en `workspace` (180).
      // `(\/|$)` y no un prefijo: `/[slug]x` no es la sede. Solo el parámetro `[slug]` literal: otro dinámico de primer
      // nivel (`/[otro]`) tiene que decidir su grupo a propósito.
      /^\/\[slug\](\/|$)/,
      // F1 (EJ-UL, C-EJ10): el link público de un ejercicio compartido `/e/<code>` (`app/(booking)/e/[code]/`). Lo abre
      // el paciente desde WhatsApp, a menudo con datos móviles: sin el match caía en `workspace` (180). Server sin
      // providers ni framer; el JS propio es la galería (≤ 2 kB gz) y el botón «Imprimir». Con la barra: `/e` pelado o
      // `/ejercicios` no son el link (y `/e` no puede ser una sede: `SLUG_RE` pide ≥ 3 caracteres).
      /^\/e\//,
      // GA (WEB-0 A, plan «GA» §5.2): el sitio de la marca y la ayuda (`app/(marketing)/` y `app/(ayuda)/`; `cleanRoute`
      // saca el grupo): `/funcionalidades[/<modulo>]`, `/precios`, `/seguridad`, `/para/<tipo>` y `/ayuda[/…]`. Es la cara
      // pública que llega desde Google y redes: sin el match caían en `workspace` (180). Se suma antes de que existan, así
      // la primera página que se cree ya queda bajo el tope. `(\/|$)` y no un prefijo pelado: `/preciosos` o `/parar` no
      // entran, y `/cuenta/seguridad` o `/plataforma/precios` tampoco (anclado al primer segmento).
      /^\/(funcionalidades|precios|seguridad|para|ayuda)(\/|$)/,
    ],
  },
  { id: "turnero", budget: 135, blocking: true, match: [/^\/c\/\[slug\]\/booking/, /^\/booking\//] },
  { id: "portal", budget: 125, blocking: true, match: [/^\/portal/] },
  { id: "onboarding", budget: 160, blocking: true, match: [/^\/onboarding/] },
  { id: "plataforma", budget: 180, blocking: true, match: [/^\/plataforma/] }, // incluye /plataforma-mfa
  // TV-1c (plan §26.10): pantallas de sala `/tv`. Corren en teles y sticks de gama baja todo el día, sin providers ni
  // framer (guard de superficies de display en public-surface-imports). `(\/|$)` y no un prefijo pelado: `/tvx` no es
  // una pantalla (el brief decía /^\/tv/; se acota para que una ruta futura que empiece con «tv» no caiga acá).
  { id: "display", budget: 125, blocking: true, match: [/^\/tv(\/|$)/] },
  { id: "workspace", budget: 180, blocking: true, match: [/.*/] }, // resto (incluye /cuenta)
];

/** Grupo de una ruta ya limpia (sin `/page` ni grupos `(x)`): el primer match, en orden. */
export function groupFor(route) {
  return BUNDLE_GROUPS.find((g) => g.match.some((re) => re.test(route)));
}
