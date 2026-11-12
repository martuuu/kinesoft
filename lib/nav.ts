/**
 * Nav único (EV0, contrato C-EV2, plan §15.3 / `.docs/VERTICALES.md` §3.2).
 *
 * Puro (sin React, sin DB): **única fuente** de sidebar, topbar y atajos ⌘K.
 * Antes de EV0 la lista estaba copiada en `components/layout/sidebar.tsx`,
 * `components/layout/topbar.tsx` y `SHORTCUTS` de `lib/search.ts`, sin saber
 * nada de módulos: un consultorio General iba a ver Diagnóstico/Seguimiento/
 * Ejercicios (Diagnóstico salió del nav en CF4-NAV). Ahora cada entrada declara su `module` y/o `capability` y
 * `navFor` filtra.
 *
 * Esconder una entrada es UX: la barrera es `assertModule`/`requireModule` en
 * cada action; el layout del segmento usa `moduleWall` (`lib/module-wall.ts`, VX2-b2: muro del plan o redirect).
 *
 * "Planes" (S21, ES3 · PD-11): UNA entrada con pestañas por disciplina
 * (`/planes` lleva a `/planes/kinesiologia` u `/planes/osteopatia`); su guard
 * es `app/(app)/planes/layout.tsx`. "Plataforma" no va acá: depende de
 * `actor.isPlatformAdmin`, no de módulos ni de capabilities del tenant, y la
 * sigue resolviendo el sidebar (EV-S / EV-P2).
 */
import type { Capability } from "@/lib/capabilities";
import type { SearchHit } from "@/lib/search-types";
import type { TenantModule } from "@/lib/tenant-modules";

/**
 * Claves de ícono que el sidebar mapea a componentes de `components/ui/icons`
 * (EV-S cablea el mapa). Strings y no componentes para que este módulo siga
 * puro e importable desde el server.
 */
export type NavIconKey =
  | "home" // IconHome
  | "calendar" // IconCal
  | "users" // IconUsers
  | "clock" // IconClock (Sala de espera)
  | "heart" // IconHeart
  | "activity" // IconActivity
  | "dumbbell" // IconDumbbell
  | "chart" // IconChart (Seguimiento)
  | "settings" // IconSettings
  | "plans" // IconPlans (Planes)
  | "bookmark" // IconBookmark (Plataforma)
  | "tag" // IconTag (Cobros)
  | "wallet" // IconWallet (Caja)
  | "report"; // IconReport (Reportes)

export type NavItem = {
  href: string;
  label: string;
  icon: NavIconKey;
  /** Sin el módulo, la entrada no aparece. */
  module?: TenantModule;
  /** Sin la capability del rol, la entrada no aparece. */
  capability?: Capability;
  /**
   * CF2 (D-CF2-16): basta UNA de estas capabilities. «Caja» la ven Titular/Admin/Facturación (`billing.manage`), la
   * Secretaria (`billing.collect`) y el Profesional (`billing.collectOwn`, solo lo suyo); con `capability` sola habría
   * que duplicar la entrada por rol.
   */
  anyCapability?: readonly Capability[];
  /**
   * CF2: la entrada existe solo con cobros online prendidos (`MP_CONNECT_MODE` ≠ off, `opts.onlinePayments`). Reemplaza
   * a `shellNavCaps`, que le sacaba `billing.collect` al shell entero: con «Caja» detrás de esa capability, la
   * Secretaria de un consultorio sin Mercado Pago se quedaba sin caja.
   */
  onlinePaymentsOnly?: true;
  /**
   * CF4-NAV: la entrada es de todo miembro (sin capability puntual), pero exige caps CONOCIDAS: sin `caps` (`undefined`)
   * no aparece, igual que una entrada con `capability`. «Configuración» y, desde BC1, «Reportes».
   */
  memberOnly?: true;
  /**
   * Label del atajo en ⌘K; sin `shortcut`, la entrada no es atajo. Igual al
   * `label` del nav: con "Dashboard"/"Biblioteca" el ⌘K nombraba distinto la
   * misma pantalla que el sidebar (revisión EV0).
   */
  shortcut?: string;
  /**
   * MB-0c (C-MB1): rótulo de la barra inferior bajo 768 px, donde cada ítem tiene ~70 px de ancho y «Sala de espera»
   * se cortaba en dos líneas. Sin `shortLabel` la barra usa `label`.
   */
  shortLabel?: string;
};

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/dashboard", label: "Inicio", icon: "home", shortcut: "Inicio" },
  { href: "/agenda", label: "Agenda", icon: "calendar", module: "agenda", shortcut: "Agenda" },
  // Sala de espera en tiempo real (SV10a). Antes apuntaba a
  // `/agenda?view=reception`; SV11a la movió a su ruta propia, así el sidebar
  // ya no compite con Agenda por la misma ruta. Capability = la de Recepción:
  // BILLING ve la agenda pero no recepciona.
  {
    href: "/sala",
    label: "Sala de espera",
    shortLabel: "Sala",
    icon: "clock",
    module: "salaEspera",
    capability: "agenda.reception",
  },
  { href: "/pacientes", label: "Pacientes", icon: "users", module: "pacientes", shortcut: "Pacientes" },
  // CF-NAV (§28, decisión 7 de Martin, 30-oct): Planes, Diagnóstico, Seguimiento, Ejercicios y Terapia manual exigen
  // `clinical.read`. La Secretaria, Facturación y el Titular que no atiende no las ven (antes Planes iba sin capability
  // para que la Secretaria usara el filtro «Sesiones sin turno», PD-13; el cliente pidió sacarle todo lo clínico del
  // menú). Su layout redirige a /dashboard con el mismo criterio (`lib/clinical-wall.ts`); las actions siguen con su
  // propio chequeo. El ⌘K las publica como atajo solo con la capability (`shortcutsFor(modules, caps)`).
  // PF1.0-a (S3 de VX0-b): ícono propio (`plans`, el portapapeles de las pestañas). Reusaba `bookmark`, el mismo de
  // Plataforma en el pie: con el sidebar contraído había dos «marcadores» iguales y no se sabía cuál era cuál.
  { href: "/planes", label: "Planes", icon: "plans", module: "planes", capability: "clinical.read", shortcut: "Planes" },
  // CF4-NAV (§31.4, Martin 09-nov): «Diagnóstico» salió del nav para todos (sidebar, barra inferior, «Más» y ⌘K). Era
  // un «Próximamente» desde CF (decisión 8) y confundía: el diagnóstico se carga en el perfil del paciente. La ruta
  // redirige a /dashboard. El MÓDULO `diagnostico` queda en la matriz: de él dependen el grupo
  // «Kinesiología» de las fichas, el diagnóstico del paciente, Configuración → Diagnósticos y la Biblioteca.
  // Seguimiento = sesiones del plan (en General no hay "Sesiones/Seguimiento").
  // PF1.0-a (S3): `chart` (progreso) y no `activity`, que es el de Terapia Manual: eran dos «pulsos» iguales.
  {
    href: "/seguimiento",
    label: "Seguimiento",
    icon: "chart",
    module: "sesiones",
    capability: "clinical.read",
    shortcut: "Seguimiento",
  },
  {
    href: "/biblioteca",
    label: "Ejercicios",
    icon: "dumbbell",
    module: "ejercicios",
    capability: "clinical.read",
    shortcut: "Ejercicios",
  },
  // Terapia manual = biblioteca de maniobras: es la parte "kine" de la
  // biblioteca, sin módulo propio en la matriz → va con `ejercicios`.
  {
    href: "/terapia-manual",
    label: "Terapia Manual",
    icon: "activity",
    module: "ejercicios",
    capability: "clinical.read",
  },
  // [TP-3g] Cobros online (T5, §25.10; TP-UI-D7): SIEMPRE con `billing.collect`, aunque no haya cobros (la página
  // muestra el estado vacío). Sin módulo: cobrar no depende del plan. El Profesional NO la ve en el nav (Anexo C 3g):
  // con `billing.collectOwn` puede abrir /cobros y ve solo lo suyo, pero sus cobros los encuentra en el turno y en
  // Facturación del paciente. Sin `shortcut` → no es atajo del ⌘K.
  // CF2 (D-CF2-16/17): «Caja» = lo cobrado por profesional (día/mes, reparto). Módulo `facturacion` (CORE: todo plan
  // la tiene; el layout de /caja pone `moduleWall("facturacion")`). Cualquiera de las tres capabilities de cobro: la
  // página decide el alcance (`billing.manage` todo, `billing.collect` hoy sin OS, `billing.collectOwn` lo propio).
  // Va antes de «Cobros» y NO depende de los cobros online: copagos en efectivo hay siempre.
  {
    href: "/caja",
    label: "Caja",
    icon: "wallet",
    module: "facturacion",
    anyCapability: ["billing.manage", "billing.collect", "billing.collectOwn"],
    shortcut: "Caja",
  },
  // TP-3z: ícono propio (`tag`). CF2: sin cobros online (`MP_CONNECT_MODE=off`) no aparece por `onlinePaymentsOnly`
  // (antes `shellNavCaps` sacaba `billing.collect` del shell, y con eso habría escondido «Caja» a la Secretaria).
  { href: "/cobros", label: "Cobros", icon: "tag", capability: "billing.collect", onlinePaymentsOnly: true },
  // BC1 C-REP6: «Reportes» vuelve (PL-F1b lo había sacado cuando era un placeholder). Módulo `reportes` (todas las
  // verticales y planes, revocable por Plataforma) y `memberOnly`: lo ve todo miembro, incluido el Profesional y la
  // Secretaria, porque la página recorta por rol (C-REP1: plata solo con `revenueScopeFor`, la Secretaria sin plata).
  // Va al FINAL, después de Caja y Cobros: `bottomNavFor` completa la barra con los primeros de `navFor`, y antes de
  // Caja le habría quitado su lugar en un General/Individual (sin Sala); acá cae siempre en «Más».
  {
    href: "/reportes",
    label: "Reportes",
    icon: "report",
    module: "reportes",
    memberOnly: true,
    shortcut: "Reportes",
  },
  // El sidebar la ubica en el pie; la entrada es una sola. CF4-NAV (§31.4): la ve TODO miembro. Antes pedía
  // `tenant.admin` y un Profesional sin permisos no tenía cómo llegar a Mi agenda (sus servicios y precios: «no puedo
  // crear un servicio»), solo por «Ayuda y soporte». La página abre en la pestaña personal de cada uno
  // (`initialConfigTab`: Mi agenda para quien atiende, Avisos o Soporte para el resto) y cada pestaña sigue con su
  // propio chequeo. `memberOnly`: sin caps conocidas (render suelto, actor desconocido) falla cerrado como el resto.
  { href: "/configuracion", label: "Configuración", icon: "settings", memberOnly: true },
];

/** CF2: opciones del shell que no son ni módulos ni capabilities. Sin `onlinePayments` falla cerrado (como sin caps). */
export type NavOpts = { onlinePayments?: boolean };

function allowed(
  it: NavItem,
  modules: ReadonlySet<TenantModule>,
  caps: ReadonlySet<Capability> | undefined,
  opts: NavOpts | undefined
): boolean {
  if (it.module && !modules.has(it.module)) return false;
  // Falla cerrado: sin caps conocidas, una entrada que exige capability no se muestra.
  if (it.capability && !caps?.has(it.capability)) return false;
  if (it.anyCapability && !it.anyCapability.some((c) => caps?.has(c))) return false;
  if (it.memberOnly && !caps) return false;
  // Solo esconde UI: las actions de cobros online chequean el modo y la capability con el actor real.
  if (it.onlinePaymentsOnly && !opts?.onlinePayments) return false;
  return true;
}

/** Entradas visibles para los módulos del tenant (y las capabilities del rol). */
export function navFor(
  modules: ReadonlySet<TenantModule>,
  caps?: ReadonlySet<Capability>,
  opts?: NavOpts
): NavItem[] {
  return NAV_ITEMS.filter((it) => allowed(it, modules, caps, opts));
}

/**
 * Barra de navegación inferior (MB-0c, C-MB1; fija o flotante desde MB2, C-MB2-NAV). Prioridad de los destinos: lo
 * que la Secretaria alterna decenas de veces por hora (Agenda ↔ Sala) más Inicio y Pacientes.
 */
export const BOTTOM_NAV_PRIORITY: readonly string[] = ["/dashboard", "/agenda", "/sala", "/pacientes"];
const BOTTOM_NAV_MAX_LINKS = 4;

export type BottomNavEntry =
  | { kind: "link"; href: string; label: string; icon: NavIconKey }
  | { kind: "more"; label: "Más" };

/**
 * Destinos de la barra inferior: sale de `navFor` (misma fuente que sidebar y ⌘K, nunca una lista aparte). Toma los
 * de `BOTTOM_NAV_PRIORITY` que el actor ve; si falta alguno (sin Sala en General/Individual o para BILLING), completa
 * con los siguientes de `navFor` en su orden hasta 4. El 5.º es siempre «Más», que abre el menú completo
 * (`MobileNavDrawer`, hoja inferior: el resto del nav, `moreNavFor`, más ajustes y cuenta).
 */
export function bottomNavFor(
  modules: ReadonlySet<TenantModule>,
  caps?: ReadonlySet<Capability>,
  opts?: NavOpts
): BottomNavEntry[] {
  const items = navFor(modules, caps, opts);
  const picked: NavItem[] = [];
  for (const href of BOTTOM_NAV_PRIORITY) {
    const it = items.find((x) => x.href === href);
    if (it) picked.push(it);
  }
  for (const it of items) {
    if (picked.length >= BOTTOM_NAV_MAX_LINKS) break;
    if (!picked.includes(it)) picked.push(it);
  }
  // Orden final = orden de `navFor` (el mismo del sidebar): el dedo encuentra cada destino donde lo espera.
  const order = (it: NavItem) => items.indexOf(it);
  return [
    ...picked
      .slice(0, BOTTOM_NAV_MAX_LINKS)
      .sort((a, b) => order(a) - order(b))
      .map((it): BottomNavEntry => ({ kind: "link", href: it.href, label: it.shortLabel ?? it.label, icon: it.icon })),
    { kind: "more", label: "Más" },
  ];
}

const CONFIG_NAV_HREF = "/configuracion";

/**
 * MB2-NAV (C-MB2-NAV, prototipo `design_source/mb2/shared.js` `moreSheet`): las secciones de la hoja «Más» = el nav
 * del actor menos lo que ya está en la barra inferior y menos Configuración (va en el grupo de ajustes de la hoja,
 * con Apariencia e «Instalar la app»). Antes «Más» repetía el nav entero (el `SidebarBody`): con la barra abajo, la
 * mitad de la lista eran destinos que ya estaban a un toque. Unión con la barra (+ Configuración) = `navFor`, en su
 * orden; sale de `bottomNavFor`, así nunca se desincronizan.
 */
export function moreNavFor(
  modules: ReadonlySet<TenantModule>,
  caps?: ReadonlySet<Capability>,
  opts?: NavOpts
): NavItem[] {
  const inBar = new Set(bottomNavFor(modules, caps, opts).flatMap((e) => (e.kind === "link" ? [e.href] : [])));
  return navFor(modules, caps, opts).filter((it) => !inBar.has(it.href) && it.href !== CONFIG_NAV_HREF);
}

/** `nav:dashboard` para `/dashboard`, `nav:agenda` para `/agenda?view=…`. */
function shortcutId(href: string): string {
  return `nav:${href.replace(/^\//, "").split(/[/?#]/)[0]}`;
}

/**
 * Atajos de navegación del ⌘K (reemplazo de `SHORTCUTS` de `lib/search.ts`).
 * Mismo filtro que `navFor` (módulo + capability): CF-NAV le pasó las caps del actor (`lib/search.ts`). Antes el ⌘K no
 * conocía el rol y una entrada con capability nunca era atajo; con Planes/Seguimiento/Ejercicios detrás de
 * `clinical.read` eso los habría sacado para todos. Sin caps falla cerrado, igual que `navFor`.
 */
export function shortcutsFor(
  modules: ReadonlySet<TenantModule>,
  caps?: ReadonlySet<Capability>,
  opts?: NavOpts
): SearchHit[] {
  return NAV_ITEMS.filter((it) => it.shortcut !== undefined && allowed(it, modules, caps, opts)).map((it) => ({
    id: shortcutId(it.href),
    category: "shortcut" as const,
    label: it.shortcut as string,
    href: it.href,
  }));
}

/**
 * Cuántas entradas entran en `available` px a lo largo de un eje (ancho en la barra superior, alto en el riel de
 * tablet): todas si entran; si no, las primeras que entran dejando lugar a «Más» (`moreSize`). Lo que se muda a «Más»
 * es el final de la lista (lo menos usado: el orden de `NAV_ITEMS`).
 *
 * [MB2-ZF1] (ZB-A1, hallazgo 9): la usan el «Más ▾» de la barra superior (`topbarFit`, C-MB2-D) y el «Más» del riel de
 * tablet (sidebar.tsx). Antes vivía en topbar.tsx y el riel cortaba los ítems de abajo («Caja» a medias, «Cobros» fuera
 * de la pantalla) sin forma de llegar a ellos a 1024×625.
 */
export function navFit(sizes: readonly number[], available: number, gap: number, moreSize: number): number {
  const total = sizes.reduce((sum, w, i) => sum + w + (i > 0 ? gap : 0), 0);
  if (total <= available) return sizes.length;
  let used = moreSize;
  let n = 0;
  for (const w of sizes) {
    const next = used + gap + w;
    if (next > available) break;
    used = next;
    n++;
  }
  return n;
}
