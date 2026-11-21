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

import { BRAND_NAME } from "@/lib/brand";

/**
 * Pestañas de Configuración, en el orden de la barra (GA SET-1, C-SET1: 8 secciones, una pestaña = un tema). Se abren por
 * URL (`/configuracion?tab=<key>`, BO3-F): mails, campana, callbacks de Mercado Pago. Vive en lib (y no en
 * `components/configuracion/controls.tsx`, que re-exporta `CONFIG_TABS` y deriva su `Tab` de acá) para que el server y
 * los mails nombren una pestaña con el mismo tipo.
 *  - Las 20 claves de antes NO cambian de nombre (D-SET-3): hay mails enviados y filas de `Notification` guardadas.
 *    `cobros-online` (TP-3a) sigue siendo la vuelta del callback de Mercado Pago; `whatsapp` (WA-U1, C-WA9), `facturacion`
 *    (PL-3a), `exportar` (BO5-C), `archivados` (BC4, C-ARC3), `mi-perfil` (CF6d), `avisos` (CF4 PNU), etc.
 *  - Nuevas de SET-1: `agenda`, `turnero`, `politica`, `acceso-hc` (cortes de lo que era «General») y `accesos-soporte`
 *    (antes una tarjeta dentro de Soporte). `seguridad` entra en SET-3 (sesión 3-T), después de `mi-perfil`.
 *  - Se retiró `mis-fichas` (D-SET-3): su contenido se repartió (firma en Mi perfil, respaldo en Respaldo y exportación,
 *    diagnósticos propios en Diagnósticos). Un link viejo no se rompe: `CONFIG_TAB_ALIASES` (C-SET2).
 */
export const CONFIG_TAB_KEYS = [
  // Mi cuenta
  "mi-perfil",
  /* "seguridad", (SET-3) */
  "avisos",
  "mi-agenda",
  "mercado-pago",
  // Consultorio
  "general",
  "sedes",
  "sitio-web",
  "directorio",
  "diagnosticos",
  // Agenda y turnos
  "agenda",
  "servicios",
  "obras-sociales",
  "profesionales",
  "turnero",
  "whatsapp",
  // Cobros
  "politica",
  "cobros-online",
  // Equipo
  "usuarios",
  "acceso-hc",
  // Suscripción
  "plan",
  "facturacion",
  // Datos
  "archivados",
  "exportar",
  // Ayuda
  "soporte",
  "accesos-soporte",
] as const;

export type ConfigTabKey = (typeof CONFIG_TAB_KEYS)[number];

/**
 * Rótulo de cada pestaña TAL COMO SE LEE en la barra: el link dice el mismo nombre que el lector va a encontrar.
 * [PF1.1-config · C5] sentence case. GA SET-1 (D-SET-4): General → «Datos del consultorio», Sedes → «Sedes y salas»,
 * Usuarios → «Usuarios y permisos», Cobros online → «Mercado Pago del consultorio», Soporte → «Mensajes con soporte»,
 * Exportar datos → «Respaldo y exportación». «Plan y uso» y «Facturación» no cambian (están en mails).
 */
export const CONFIG_TAB_LABEL: Readonly<Record<ConfigTabKey, string>> = {
  "mi-perfil": "Mi perfil",
  avisos: "Avisos",
  "mi-agenda": "Mi agenda",
  "mercado-pago": "Mi Mercado Pago",
  general: "Datos del consultorio",
  sedes: "Sedes y salas",
  "sitio-web": "Sitio web",
  directorio: "Directorio",
  diagnosticos: "Diagnósticos",
  agenda: "Horarios y reglas",
  servicios: "Servicios",
  "obras-sociales": "Obras sociales",
  profesionales: "Profesionales",
  turnero: "Turnero y portal",
  whatsapp: "WhatsApp",
  politica: "Cancelaciones, seña y ausencias",
  "cobros-online": "Mercado Pago del consultorio",
  usuarios: "Usuarios y permisos",
  "acceso-hc": "Acceso a la historia clínica",
  plan: "Plan y uso",
  facturacion: "Facturación",
  archivados: "Archivados",
  exportar: "Respaldo y exportación",
  soporte: "Mensajes con soporte",
  "accesos-soporte": "Accesos de soporte",
};

/** Una línea por pestaña (Anexo C): la fila de la lista del celular y la bajada del encabezado de la pestaña. */
export const CONFIG_TAB_DESC: Readonly<Record<ConfigTabKey, string>> = {
  "mi-perfil": "Tu foto, tu matrícula y cómo firmás.",
  avisos: "Qué te avisamos y en qué dispositivos.",
  "mi-agenda": "Cómo atendés vos en este consultorio.",
  "mercado-pago": "La cuenta donde entra la plata de tus turnos online.",
  general: "Nombre, datos fiscales, contacto y logo.",
  sedes: "Dónde atienden y qué salas tiene cada sede.",
  "sitio-web": "La página pública del consultorio.",
  directorio: "Aparecer en el directorio público de profesionales.",
  diagnosticos: "Los diagnósticos que el consultorio sumó a los del catálogo.",
  agenda: "El horario del consultorio y las reglas que heredan todos los profesionales.",
  servicios: "Lo que se ofrece en la agenda y en el turnero.",
  "obras-sociales": "Con qué coberturas trabaja el consultorio.",
  profesionales: "La ficha de cada profesional: su agenda, su turnero y sus cobros.",
  turnero: "Los turnos online y lo que el paciente puede hacer solo.",
  whatsapp: "Los avisos automáticos por WhatsApp a los pacientes.",
  politica: "Las reglas del consultorio, en el orden en que pasan: cancelar, señar, faltar.",
  "cobros-online": "Las cuentas por donde entra la plata de los cobros online.",
  usuarios: "Las personas del consultorio, sus roles y sus permisos.",
  "acceso-hc": "Quién ve los datos de los pacientes y qué pasa con la historia clínica de quien se va.",
  plan: "Qué plan tenés, qué incluye y cuánto estás usando.",
  facturacion: "Los cargos de tu suscripción y tus pagos.",
  archivados: "Lo que se archiva no se borra: queda acá y lo podés restaurar.",
  exportar: "Copias de tus fichas y el export completo del consultorio.",
  soporte: "Escribinos y seguí tus conversaciones con el equipo.",
  "accesos-soporte": "Cuándo entró alguien de soporte a tu consultorio y para qué.",
};

export type ConfigTabGroupId = "cuenta" | "consultorio" | "agenda-turnos" | "cobros" | "equipo" | "suscripcion" | "datos" | "ayuda";
export type ConfigTabGroup = { id: ConfigTabGroupId; label: string; hint: string; pinned?: true; tabs: readonly ConfigTabKey[] };

/**
 * Las 8 secciones de la barra (§2.2 del diseño SET, D-SET-2), en orden. «Mi cuenta» primera (la única que ven todos) y
 * «Ayuda» fija al pie (`pinned`). La sección de plan y pagos se llama «Suscripción» y no «Plan y facturación»: «plan» ya
 * tiene tres sentidos en la app (tratamiento, SaaS, obra social). Aplanar los grupos da `CONFIG_TAB_KEYS` en el mismo
 * orden (lo fija `[GA-SET-1A-1]`).
 */
export const CONFIG_TAB_GROUPS: readonly ConfigTabGroup[] = [
  { id: "cuenta", label: "Mi cuenta", hint: "Lo tuyo. Lo cambiás vos y nadie más.", tabs: ["mi-perfil", "avisos", "mi-agenda", "mercado-pago"] },
  {
    id: "consultorio",
    label: "Consultorio",
    hint: "Quiénes son, dónde atienden y cómo se ven por fuera.",
    tabs: ["general", "sedes", "sitio-web", "directorio", "diagnosticos"],
  },
  {
    id: "agenda-turnos",
    label: "Agenda y turnos",
    hint: "Cuándo se atiende, qué se ofrece y cómo se piden los turnos.",
    tabs: ["agenda", "servicios", "obras-sociales", "profesionales", "turnero", "whatsapp"],
  },
  { id: "cobros", label: "Cobros", hint: "Qué se le cobra al paciente, cuándo, y por dónde entra la plata.", tabs: ["politica", "cobros-online"] },
  { id: "equipo", label: "Equipo", hint: "Quién entra al consultorio y qué puede ver y hacer.", tabs: ["usuarios", "acceso-hc"] },
  { id: "suscripcion", label: "Suscripción", hint: `Tu plan de ${BRAND_NAME} y cómo lo pagás.`, tabs: ["plan", "facturacion"] },
  { id: "datos", label: "Datos", hint: "Lo archivado, los respaldos y la salida de tus datos.", tabs: ["archivados", "exportar"] },
  { id: "ayuda", label: "Ayuda", hint: "Hablar con nosotros y ver cuándo entró soporte.", pinned: true, tabs: ["soporte", "accesos-soporte"] },
];

/** La sección de una pestaña (toda clave está en exactamente una: `[GA-SET-1A-1]`). */
export function configTabGroupOf(tab: ConfigTabKey): ConfigTabGroup {
  const g = CONFIG_TAB_GROUPS.find((x) => x.tabs.includes(tab));
  if (!g) throw new Error(`Pestaña sin sección: ${tab}`);
  return g;
}

/**
 * C-SET2: ningún link viejo se rompe. Un mail ya enviado, una fila de `Notification` guardada o un favorito pueden
 * traer una clave retirada (`mis-fichas`) o un ancla que se mudó de pestaña (`soporte#accesos`, `general#funciones`,
 * `general#portal-paciente`). Sin `fromHash`, el alias vale con cualquier hash o ninguno; con `fromHash`, solo si el
 * hash coincide (`?tab=general` sin hash sigue siendo «Datos del consultorio»). Los alias NO se borran aunque los
 * emisores ya usen la clave nueva.
 *  - El servidor (la página) resuelve los que no dependen del hash con `redirect()` (hoy solo `mis-fichas`).
 *  - El cliente resuelve los que dependen del hash al montar (el server no ve el `#`).
 *  - Un alias nunca abre una pestaña que el lector no ve: quien no ve el destino cae en su inicial.
 */
export type ConfigTabAlias = { from: string; fromHash?: string; to: ConfigTabKey; toHash?: string };

export const CONFIG_TAB_ALIASES: readonly ConfigTabAlias[] = [
  { from: "mis-fichas", to: "mi-perfil", toHash: "firma" },
  { from: "soporte", fromHash: "accesos", to: "accesos-soporte" },
  { from: "general", fromHash: "funciones", to: "turnero", toHash: "funciones" },
  { from: "general", fromHash: "portal-paciente", to: "politica", toHash: "plazos" },
];

/** `null` = no es un alias. Con `fromHash`, solo matchea si el hash coincide. Puro. */
export function resolveConfigTabAlias(
  tab: string | null | undefined,
  hash: string | null | undefined
): { tab: ConfigTabKey; hash: string | null } | null {
  if (!tab) return null;
  const h = (hash ?? "").replace(/^#/, "") || null;
  const a = CONFIG_TAB_ALIASES.find((x) => x.from === tab && (x.fromHash === undefined || x.fromHash === h));
  return a ? { tab: a.to, hash: a.toHash ?? null } : null;
}

export function isConfigTabKey(v: string | null | undefined): v is ConfigTabKey {
  return (CONFIG_TAB_KEYS as readonly string[]).includes(v ?? "");
}

export const CONFIG_PATH = "/configuracion";

/**
 * GA SET-1 (C-SET2.1): adónde redirige la página una clave retirada (`?tab=mis-fichas`), conservando `tenant`, `mp` y
 * `nuevo`. Solo los alias que no dependen del `#` (el server no lo ve); los otros los resuelve el cliente al montar.
 * `null` = no hay que redirigir.
 */
export function configAliasRedirect(searchParams: {
  tab?: string | string[];
  tenant?: string | string[];
  mp?: string | string[];
  nuevo?: string | string[];
}): string | null {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const alias = resolveConfigTabAlias(first(searchParams.tab), null);
  if (!alias) return null;
  const q = new URLSearchParams({ tab: alias.tab });
  for (const k of ["tenant", "mp", "nuevo"] as const) {
    const v = first(searchParams[k]);
    if (v !== undefined) q.set(k, v);
  }
  return `${CONFIG_PATH}?${q.toString()}${alias.hash ? `#${alias.hash}` : ""}`;
}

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
 * existan. GA SET-1 (§2.6): se suman las anclas de las pestañas nuevas; las cinco de la ficha del profesional quedan.
 */
const SECTION_HINTS = {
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
  "mi-perfil#matricula": { label: "Matrícula de Mi perfil", within: CONFIG, href: configTabHref("mi-perfil", "matricula") },
  "mi-perfil#firma": { label: "Título y firma de Mi perfil", within: CONFIG, href: configTabHref("mi-perfil", "firma") },
  "avisos#sala": { label: "Avisos de la sala de espera", within: CONFIG, href: configTabHref("avisos", "sala") },
  "general#contacto": { label: "Contacto del consultorio", within: CONFIG, href: configTabHref("general", "contacto") },
  "general#marca": { label: "Logo del consultorio", within: CONFIG, href: configTabHref("general", "marca") },
  "diagnosticos#propios": { label: "Diagnósticos propios", within: CONFIG, href: configTabHref("diagnosticos", "propios") },
  "turnero#funciones": { label: "Turnos online", within: CONFIG, href: configTabHref("turnero", "funciones") },
  "politica#plazos": {
    label: "Plazos para cancelar o cambiar un turno",
    within: CONFIG,
    href: configTabHref("politica", "plazos"),
  },
  "politica#por-profesional": {
    label: "Reglas de cada profesional",
    within: CONFIG,
    href: configTabHref("politica", "por-profesional"),
  },
  "exportar#respaldo": { label: "Respaldo de tus fichas", within: CONFIG, href: configTabHref("exportar", "respaldo") },
} satisfies Record<string, PathHint>;

/**
 * GA SET-1: claves VIEJAS que todavía usan emisores de otras sesiones (`plan-usage-panel.tsx` → `general#funciones`, de
 * 2-L; `lib/email/templates.ts` → `soporte#accesos`, de 2-X). El `href` ya es el del lugar NUEVO (un mail o un link
 * nuevo va directo, sin pasar por el alias). Se borran cuando sus emisores pasen a `turnero#funciones` y
 * `accesos-soporte` (SET-2b); el alias de URL (`CONFIG_TAB_ALIASES`) queda para siempre.
 */
const LEGACY_SECTION_HINTS = {
  "general#funciones": { label: "Turnos online", within: CONFIG, href: configTabHref("turnero", "funciones") },
  "soporte#accesos": { label: CONFIG_TAB_LABEL["accesos-soporte"], within: CONFIG, href: configTabHref("accesos-soporte") },
} satisfies Record<string, PathHint>;

/** Las claves de `LEGACY_SECTION_HINTS` (para el test: su clave no dice adónde va). */
export const LEGACY_PATH_HINT_KEYS: readonly string[] = Object.keys(LEGACY_SECTION_HINTS);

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

export type PathHintKey =
  | ConfigTabKey
  | keyof typeof SECTION_HINTS
  | keyof typeof LEGACY_SECTION_HINTS
  | keyof typeof APP_HINTS;

export const PATH_HINTS: Readonly<Record<PathHintKey, Readonly<PathHint>>> = Object.freeze({
  ...TAB_HINTS,
  ...SECTION_HINTS,
  ...LEGACY_SECTION_HINTS,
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
 * ¿El `href` es una pestaña de Configuración? → `{ tab, hash }` (sin `tab` = Datos del consultorio, como
 * `parseConfigTab`). Lo usa `PathHintLink` para cambiar de pestaña en el lugar. C-SET2 (4): aplica el alias, así un link
 * viejo dentro de Configuración (`?tab=soporte#accesos`) cambia a la pestaña nueva. Una pestaña desconocida → `null`
 * (que navegue normal).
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
  const hash = url.hash.replace(/^#/, "") || null;
  const alias = resolveConfigTabAlias(raw, hash);
  if (alias) return alias;
  const tab = raw === null ? "general" : raw;
  if (!isConfigTabKey(tab)) return null;
  return { tab, hash };
}

/**
 * La URL de la barra después de cambiar de pestaña en el lugar (`history.replaceState`, no el router: cambiar de
 * pestaña no re-renderiza el server ni suma historial). GA SET-1 (§2.5): SIEMPRE con `tab`, también «general» (antes se
 * sacaba): en el celular «sin `tab`» es la lista de secciones, así que un refresh en «Datos del consultorio» tiene que
 * volver ahí. `mp` se va (el aviso de la vuelta del callback es de una sola vez, TP-3a); el hash es el del destino o
 * ninguno, para que un refresh vuelva al mismo lugar y una pestaña nueva no herede el ancla de la anterior.
 */
export function configTabLocation(current: string, tab: ConfigTabKey, hash?: string | null): string {
  const url = new URL(current);
  url.searchParams.set("tab", tab);
  url.searchParams.delete("mp");
  url.hash = hash ? `#${hash}` : "";
  return url.toString();
}
