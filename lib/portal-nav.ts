/**
 * P4-C (ES4, brief §3.5; §20.8 y PLANES §12 enmiendas EV0/SV): secciones del portal por módulos del consultorio. Una sola
 * fuente para las pages (gate server-side) y para el nav, así no se desincronizan (antes de ES4 cada page miraba su
 * módulo por su cuenta).
 *
 *   plan       ⇐ planes
 *   ejercicios ⇐ planes ∧ ejercicios
 *   reservar   ⇐ turneroPublico
 *   cuenta     siempre (los turnos sueltos existen también en General)
 *   inicio     siempre
 *   documentos siempre (T4, C-FC8: la historia clínica es CORE en todas las verticales y planes; sin nada compartido
 *              la página muestra el vacío)
 *
 * NUNCA hay sección de historia clínica en el portal (EV2-D5, enmendada en T4): «documentos» es SOLO lo que el
 * profesional compartió con el paciente (la foto ya impresa de una ficha, `PatientDocument`), nunca la HC ni sus notas.
 * Por eso no hay ni habrá una sección «evoluciones» en el enum (lo fija `tests/unit/portal-nav.test.ts`).
 *
 * CF (30-oct, decisión de Martin §28.1 punto 4): se fue la sección `checkin` (⇐ planes ∧ evaluaciones). Era una EVA
 * 0..10 + notas que el paciente mandaba antes de la sesión; la EVA salió de toda la app. Las `EvaScore` con `source`
 * «checkin-…» que ya existen quedan en la base y en el export; el portal no las lee ni escribe más.
 *
 * Puro: solo `import type` y `./portal-paths` (también puro, sin I/O); lo pueden importar las superficies del portal sin
 * sumar bundle.
 */
import type { TenantModule } from "./tenant-modules";
import {
  clinicBookings,
  clinicHome,
  clinicPayments,
  clinicProfile,
  clinicTreatment,
  hubClinics,
  hubHome,
  hubProfile,
  parsePortalPath,
} from "./portal-paths";

export const PORTAL_SECTIONS = ["inicio", "plan", "cuenta", "documentos", "ejercicios", "reservar"] as const;
export type PortalSection = (typeof PORTAL_SECTIONS)[number];

// `modulesFor` devuelve sets memoizados: con un WeakMap el mismo set de módulos da el mismo set de secciones (identidad
// estable para props y deps de hooks) sin armarlo por request.
const memo = new WeakMap<ReadonlySet<TenantModule>, ReadonlySet<PortalSection>>();

export function portalSectionsFor(modules: ReadonlySet<TenantModule>): ReadonlySet<PortalSection> {
  const hit = memo.get(modules);
  if (hit) return hit;
  const out = new Set<PortalSection>(["inicio", "cuenta", "documentos"]);
  if (modules.has("planes")) {
    out.add("plan");
    if (modules.has("ejercicios")) out.add("ejercicios");
  }
  if (modules.has("turneroPublico")) out.add("reservar");
  memo.set(modules, out);
  return out;
}

/**
 * FC-4i (handoff de FC-4a): `?n=<sección>` en `/portal?c=<slug>` = a qué sección volver después de entrar. El mail
 * «Tenés un documento nuevo» lleva a `/portal/c/{slug}/documentos`; sin sesión esa página manda a `/portal?c=<slug>` y,
 * sin esto, después del login el paciente caía en el inicio del consultorio y tenía que buscar «Documentos».
 * Allow-list cerrada (hoy solo «documentos»): nunca un path libre en la URL (open redirect) ni un id.
 */
export const PORTAL_RETURN_SECTIONS = ["documentos"] as const;
export type PortalReturnSection = (typeof PORTAL_RETURN_SECTIONS)[number];

export function portalReturnSection(raw: unknown): PortalReturnSection | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === "string" && (PORTAL_RETURN_SECTIONS as readonly string[]).includes(v)
    ? (v as PortalReturnSection)
    : null;
}

/** Destino después del login: el consultorio (y su sección, si vino una válida) o el portal general. */
export function portalReturnPath(slug: string | null, section: PortalReturnSection | null): string {
  // PP-K-NAV: sale de `portal-paths` (D-PP-1). Antes el slug iba sin codificar; los slugs válidos son [a-z0-9-], así que
  // el resultado no cambia para ellos.
  if (!slug) return hubHome();
  return section ? `${clinicHome(slug)}/${section}` : clinicHome(slug);
}

/* ═══════════════════════════════ PP (plan §33, §5.1, D-PP-24) ═══════════════════════════════
 *
 * PP-K-NAV: las pestañas de los dos contextos del portal y cuál está activa. Lo de arriba (`portalSectionsFor`, el gate
 * de cada page por módulo) queda igual: sus consumidores (pages, `portal.ts`, `portal-account*`, `portal-documents*`,
 * `portal-exercises*`) no cambian. Lo nuevo decide la NAVEGACIÓN, que además depende de datos del paciente:
 *
 *   - Consultorio: Inicio · Turnos · Tratamiento · Pagos · Mis datos (D-PP-24; «Perfil» hasta GA SET-3P, C-SET24). Las cinco siempre: los turnos y los pagos
 *     existen en todas las verticales, y Tratamiento siempre tiene al menos los documentos (C-FC8, CORE).
 *   - «Tratamiento» se rotula «Documentos» cuando el paciente no tiene plan ni ejercicios (§5.1; en el prototipo PP0,
 *     «Si te arman un plan o te comparten ejercicios, esta sección pasa a llamarse “Tratamiento”»): decide el DATO, no
 *     solo el módulo. Un consultorio Kine sin plan armado para ese paciente le muestra «Documentos».
 *   - Hub: Inicio · Consultorios · Mi cuenta (GA SET-3P, C-SET23: Perfil y Ajustes se juntaron; la clave y la ruta
 *     siguen siendo `perfil` y `/portal/perfil`, D-SET-20, y `/portal/ajustes` redirige a su sección «Cuenta»). La
 *     pestaña «Ayuda» la suma AYU (D-SET-21): hasta entonces, tres.
 *
 * Los íconos son claves semánticas (las dibuja `components/portal/ui`), así el nav no carga SVG.
 */

export const PORTAL_CLINIC_TABS = ["inicio", "turnos", "tratamiento", "pagos", "perfil"] as const;
export type PortalClinicTab = (typeof PORTAL_CLINIC_TABS)[number];

export const PORTAL_HUB_TABS = ["inicio", "consultorios", "perfil"] as const;
export type PortalHubTab = (typeof PORTAL_HUB_TABS)[number];

export type PortalTabIcon = "home" | "calendar" | "heart" | "file" | "wallet" | "user" | "building" | "sliders";

export type PortalNavItem<K extends string> = { key: K; label: string; href: string; icon: PortalTabIcon };

/** Datos del paciente en ESE consultorio que cambian la navegación (los lee la page; acá no hay I/O). */
export type PortalClinicFlags = {
  /** Tiene un plan de tratamiento (activo o terminado) visible en el portal. */
  hasPlan: boolean;
  /** Tiene ejercicios compartidos vivos (`PatientExerciseShare` sin `revokedAt`, D-PP-19). */
  hasSharedExercises: boolean;
  /**
   * El turnero del consultorio está abierto (consultorio activo, sin suspensión). Sin el dato se asume abierto y manda
   * el módulo `turneroPublico`; el turnero mismo vuelve a chequear al entrar.
   */
  bookingOpen?: boolean;
};

export type PortalTreatmentLabel = "Tratamiento" | "Documentos";

export type PortalClinicNav = {
  tabs: PortalNavItem<PortalClinicTab>[];
  /** Rótulo de la tercera pestaña y título de su página. */
  treatmentLabel: PortalTreatmentLabel;
  /** Dentro de Tratamiento: qué bloques se muestran. `documents` siempre (C-FC8). */
  treatment: { plan: boolean; exercises: boolean; documents: true };
  /** «Sacar turno» (lleva al turnero público). */
  canBook: boolean;
};

/**
 * Qué muestra el portal de un consultorio para este paciente.
 *
 *   plan       ⇐ módulo `planes` ∧ tiene plan
 *   exercises  ⇐ módulo `ejercicios` ∧ (compartidos (D-PP-19: la sección aparece si hay compartidos) ∨ (`planes` ∧ plan))
 *   label      «Tratamiento» si hay plan o ejercicios; si no, «Documentos»
 *   canBook    ⇐ módulo `turneroPublico` ∧ turnero abierto
 *
 * Un dato sin su módulo no se muestra (la page da 404 con el módulo apagado: el nav no puede ofrecer lo que el gate
 * rechaza).
 */
export function portalClinicNav(slug: string, modules: ReadonlySet<TenantModule>, flags: PortalClinicFlags): PortalClinicNav {
  const plan = modules.has("planes") && flags.hasPlan;
  const exercises = modules.has("ejercicios") && (flags.hasSharedExercises || plan);
  const treatmentLabel: PortalTreatmentLabel = plan || exercises ? "Tratamiento" : "Documentos";
  const tabs: PortalNavItem<PortalClinicTab>[] = [
    { key: "inicio", label: "Inicio", href: clinicHome(slug), icon: "home" },
    { key: "turnos", label: "Turnos", href: clinicBookings(slug), icon: "calendar" },
    {
      key: "tratamiento",
      label: treatmentLabel,
      href: clinicTreatment(slug),
      icon: treatmentLabel === "Tratamiento" ? "heart" : "file",
    },
    { key: "pagos", label: "Pagos", href: clinicPayments(slug), icon: "wallet" },
    { key: "perfil", label: "Mis datos", href: clinicProfile(slug), icon: "user" },
  ];
  return {
    tabs,
    treatmentLabel,
    treatment: { plan, exercises, documents: true },
    canBook: modules.has("turneroPublico") && flags.bookingOpen !== false,
  };
}

const HUB_NAV: readonly PortalNavItem<PortalHubTab>[] = Object.freeze([
  { key: "inicio", label: "Inicio", href: hubHome(), icon: "home" },
  { key: "consultorios", label: "Consultorios", href: hubClinics(), icon: "building" },
  { key: "perfil", label: "Mi cuenta", href: hubProfile(), icon: "user" },
] as const);

export function portalHubNav(): readonly PortalNavItem<PortalHubTab>[] {
  return HUB_NAV;
}

export type PortalActiveTab =
  | { context: "hub"; tab: PortalHubTab | null }
  | { context: "clinic"; slug: string; tab: PortalClinicTab | null };

// Primer segmento del path → pestaña. Incluye las rutas vigentes que viven bajo otra pestaña (documentos y ejercicios
// son de Tratamiento; `cuenta` es el alias viejo de Pagos; `/portal/me` y `/portal/ajustes` los de Mi cuenta) para que no
// queden sin marcar.
const CLINIC_SEGMENT_TAB: Readonly<Record<string, PortalClinicTab>> = {
  turnos: "turnos",
  tratamiento: "tratamiento",
  documentos: "tratamiento",
  ejercicios: "tratamiento",
  pagos: "pagos",
  cuenta: "pagos",
  perfil: "perfil",
};

const HUB_SEGMENT_TAB: Readonly<Record<string, PortalHubTab>> = {
  consultorios: "consultorios",
  perfil: "perfil",
  me: "perfil",
  ajustes: "perfil",
};

/**
 * Pestaña activa según el pathname (sirve con `usePathname()` o con el path que arma la page). `tab: null` = página del
 * contexto que no es de ninguna pestaña (vincular, bienvenida, incorporación, el manifest). `null` = no es del portal.
 */
export function portalActiveTab(pathname: string): PortalActiveTab | null {
  const p = parsePortalPath(pathname);
  if (!p) return null;
  const first = p.segments[0];
  if (p.context === "clinic") {
    const tab = first === undefined ? "inicio" : Object.hasOwn(CLINIC_SEGMENT_TAB, first) ? CLINIC_SEGMENT_TAB[first] : null;
    return { context: "clinic", slug: p.slug, tab };
  }
  const tab = first === undefined ? "inicio" : Object.hasOwn(HUB_SEGMENT_TAB, first) ? HUB_SEGMENT_TAB[first] : null;
  return { context: "hub", tab };
}
