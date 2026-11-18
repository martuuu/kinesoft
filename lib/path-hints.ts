/**
 * CF5-B (E5, UX §1f y §4): «los separadores se quitan». Los caminos escritos con «→» / «›» («Configuración →
 * Profesionales») pasan a ser texto con link: «habilitalo en [Profesionales] de Configuración». Con la flecha el lector
 * tenía que traducir el camino a clicks, y el camino a veces era una pestaña que él no ve (CF4-NAV, «no puedo crear un
 * servicio»). Este módulo es la fuente única de esos lugares: nombre, dónde está y adónde lleva.
 *
 * Puro (sin React ni Next): lo usan la UI (`components/ui/path-hint-link.tsx`), los errores del server y los avisos
 * push (`pathHintText`) y los mails (`pathHintUrl`, URL absoluta). La pieza que existía para un solo aviso
 * (`ServicesFixHint {where, href|null}` de `booking-modal/services-hint.ts`) es este mismo patrón; CF5-M la pasa acá.
 */

/**
 * Pestañas de Configuración, en el orden de la barra. Se abren por URL (`/configuracion?tab=<key>`, BO3-F): mails,
 * campana, callbacks de Mercado Pago. Vive en lib (y no en `components/configuracion/controls.tsx`, que re-exporta
 * `CONFIG_TABS` y deriva su `Tab` de acá) para que el server y los mails nombren una pestaña con el mismo tipo.
 *  - `cobros-online` (TP-3a): vuelta del callback de Mercado Pago (cuenta del consultorio) y la campana «Reconectá…».
 *  - `whatsapp` (WA-U1, C-WA9): link de la campana WHATSAPP_ACCOUNT.
 *  - `directorio` (DIR-3c), `sitio-web` (CF3, D-CF3-10), `facturacion` (PL-3a: los mails de cobro).
 *  - `mi-perfil` (CF6d, C-QF-PRF: el menú de cuenta y el «Más» de la PWA), `mi-agenda` (CF2, T.C; CF4 NAV: `#servicios`),
 *    `avisos` (CF4 PNU, D-CF4-5), `mis-fichas` (FC-3i).
 *  - `mercado-pago` (TP-3a: cuenta propia), `exportar` (BO5-C: mail `tenant_export_request`).
 *  - `archivados` (BC4 ARC-U-CFG, C-ARC3): lo archivado desde cada pantalla, con [Restaurar]. El confirm de «Archivar»
 *    lo nombra como «Archivados, en Configuración» (`pathHintText`, sin «→»).
 */
export const CONFIG_TAB_KEYS = [
  "general",
  "sedes",
  "profesionales",
  "servicios",
  "obras-sociales",
  "cobros-online",
  "whatsapp",
  "diagnosticos",
  "directorio",
  "sitio-web",
  "usuarios",
  "plan",
  "facturacion",
  "mi-perfil",
  "mi-agenda",
  "avisos",
  "mis-fichas",
  "mercado-pago",
  "archivados",
  "soporte",
  "exportar",
] as const;

export type ConfigTabKey = (typeof CONFIG_TAB_KEYS)[number];

/**
 * Rótulo de cada pestaña TAL COMO SE LEE en la barra (`TAB_DEFS` de `controls.tsx` lo usa): el link dice el mismo
 * nombre que el lector va a encontrar. [PF1.1-config · C5] sentence case («Obras sociales», «Plan y uso»).
 */
export const CONFIG_TAB_LABEL: Readonly<Record<ConfigTabKey, string>> = {
  general: "General",
  sedes: "Sedes",
  profesionales: "Profesionales",
  servicios: "Servicios",
  "obras-sociales": "Obras sociales",
  "cobros-online": "Cobros online",
  whatsapp: "WhatsApp",
  diagnosticos: "Diagnósticos",
  directorio: "Directorio",
  "sitio-web": "Sitio web",
  usuarios: "Usuarios",
  plan: "Plan y uso",
  facturacion: "Facturación",
  "mi-perfil": "Mi perfil",
  "mi-agenda": "Mi agenda",
  avisos: "Avisos",
  "mis-fichas": "Mis fichas",
  "mercado-pago": "Mi Mercado Pago",
  archivados: "Archivados",
  soporte: "Soporte",
  exportar: "Exportar datos",
};

export function isConfigTabKey(v: string | null | undefined): v is ConfigTabKey {
  return (CONFIG_TAB_KEYS as readonly string[]).includes(v ?? "");
}

export const CONFIG_PATH = "/configuracion";

/**
 * Un lugar de la app.
 *  - `label`: el nombre que se linkea («Profesionales»). Si es una sección dentro de una pestaña y el nombre solo es
 *    ambiguo, lleva su pestaña («Horarios de Profesionales» ≠ «Días y horarios de Mi agenda»).
 *  - `within`: dónde está («Configuración», «Plataforma»). Sin él, el nombre se lee solo.
 *  - `href`: ruta relativa; `null` = el lector no puede abrirlo (se muestra el texto, sin link).
 */
export type PathHint = { label: string; within?: string; href: string | null };

/** `/configuracion?tab=<tab>[#hash]`. Siempre con `tab` (también General): el link dice adónde va sin depender del default. */
export function configTabHref(tab: ConfigTabKey, hash?: string | null): string {
  return `${CONFIG_PATH}?tab=${tab}${hash ? `#${hash}` : ""}`;
}

const CONFIG = "Configuración";

const tabHint = (tab: ConfigTabKey): PathHint => ({ label: CONFIG_TAB_LABEL[tab], within: CONFIG, href: configTabHref(tab) });

const TAB_HINTS = Object.fromEntries(CONFIG_TAB_KEYS.map((t) => [t, tabHint(t)])) as Record<ConfigTabKey, PathHint>;

/**
 * Secciones con ancla. Los `id` (o el hash que la pestaña interpreta) los pone el panel dueño; [CF5-B1] verifica que
 * existan. Al 10-nov faltan `general#funciones` (CF5-G), `profesionales#horarios` / `#excepciones` (CF5-R,
 * `subTabFromHash`) y `soporte#accesos` (CF5-V): el link ya abre la pestaña correcta, el ancla suma el scroll.
 */
const SECTION_HINTS = {
  "general#funciones": { label: "Funciones del consultorio", within: CONFIG, href: configTabHref("general", "funciones") },
  "profesionales#horarios": {
    label: "Horarios de Profesionales",
    within: CONFIG,
    href: configTabHref("profesionales", "horarios"),
  },
  "profesionales#excepciones": {
    label: "Excepciones de Profesionales",
    within: CONFIG,
    href: configTabHref("profesionales", "excepciones"),
  },
  // Los títulos de las secciones de Mi agenda (`COPY.section*` de `mi-agenda-logic.ts`).
  "mi-agenda#servicios": {
    label: "Servicios y precios de Mi agenda",
    within: CONFIG,
    href: configTabHref("mi-agenda", "servicios"),
  },
  "mi-agenda#horarios": { label: "Días y horarios de Mi agenda", within: CONFIG, href: configTabHref("mi-agenda", "horarios") },
  "mi-agenda#excepciones": {
    label: "Vacaciones y días especiales de Mi agenda",
    within: CONFIG,
    href: configTabHref("mi-agenda", "excepciones"),
  },
  "soporte#accesos": { label: "Accesos de soporte", within: CONFIG, href: configTabHref("soporte", "accesos") },
} satisfies Record<string, PathHint>;

/**
 * Fuera de Configuración. «Pantallas» es el botón de la Sala de espera (`sala-header.tsx`, abre un Drawer): el link
 * lleva a la Sala, donde está el botón. Los de Plataforma, con el rótulo de su nav (`platform-nav.tsx`: «Tickets» es
 * `/plataforma/mensajes`).
 */
const APP_HINTS = {
  "sala/pantallas": { label: "Pantallas", within: "Sala de espera", href: "/sala" },
  "plataforma/usuarios": { label: "Usuarios", within: "Plataforma", href: "/plataforma/usuarios" },
  "plataforma/mensajes": { label: "Tickets", within: "Plataforma", href: "/plataforma/mensajes" },
  "plataforma/tags": { label: "Tags", within: "Plataforma", href: "/plataforma/tags" },
} satisfies Record<string, PathHint>;

export type PathHintKey = ConfigTabKey | keyof typeof SECTION_HINTS | keyof typeof APP_HINTS;

export const PATH_HINTS: Readonly<Record<PathHintKey, Readonly<PathHint>>> = Object.freeze({
  ...TAB_HINTS,
  ...SECTION_HINTS,
  ...APP_HINTS,
});

/**
 * El lugar como texto, sin separadores: «Profesionales, en Configuración». Para lo que no lleva link: errores del
 * server, avisos push (su `link` ya abre el lugar), mensajes de la pantalla de TV.
 */
export function pathHintText(h: Pick<PathHint, "label" | "within">): string {
  return h.within ? `${h.label}, en ${h.within}` : h.label;
}

/** URL absoluta para los mails (`appUrl` = la base de la app, con o sin barra final). `null` si no hay link. */
export function pathHintUrl(h: PathHint & { href: string }, appUrl: string): string;
export function pathHintUrl(h: PathHint, appUrl: string): string | null;
export function pathHintUrl(h: PathHint, appUrl: string): string | null {
  if (!h.href) return null;
  return `${appUrl.replace(/\/+$/, "")}${h.href.startsWith("/") ? "" : "/"}${h.href}`;
}

/**
 * El lugar para un lector concreto: sin `canOpen === true` (no la ve, o no se sabe) el link se cae y queda el texto.
 * Falla cerrado como `servicesFixHint`: nunca ofrecer una pestaña que quizá no existe para quien lee.
 */
export function pathHintFor(h: PathHint, canOpen: boolean | null | undefined): PathHint {
  return canOpen === true ? { ...h } : { ...h, href: null };
}

/**
 * ¿El `href` es una pestaña de Configuración? → `{ tab, hash }` (sin `tab` = General, como `parseConfigTab`). Lo usa
 * `PathHintLink` para cambiar de pestaña en el lugar. Una pestaña desconocida → `null` (que navegue normal).
 */
export function configTabTarget(href: string | null | undefined): { tab: ConfigTabKey; hash: string | null } | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, "http://x.invalid");
  } catch {
    return null;
  }
  if (url.pathname !== CONFIG_PATH) return null;
  const raw = url.searchParams.get("tab");
  const tab = raw === null ? "general" : raw;
  if (!isConfigTabKey(tab)) return null;
  const hash = url.hash.replace(/^#/, "");
  return { tab, hash: hash || null };
}

/**
 * La URL de la barra después de cambiar de pestaña en el lugar (`history.replaceState`, no el router: cambiar de
 * pestaña no re-renderiza el server ni suma historial). General sin `tab` (como siempre); `mp` se va (el aviso de la
 * vuelta del callback es de una sola vez, TP-3a); el hash es el del destino o ninguno, para que un refresh vuelva al
 * mismo lugar y una pestaña nueva no herede el ancla de la anterior.
 */
export function configTabLocation(current: string, tab: ConfigTabKey, hash?: string | null): string {
  const url = new URL(current);
  if (tab === "general") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  url.searchParams.delete("mp");
  url.hash = hash ? `#${hash}` : "";
  return url.toString();
}
