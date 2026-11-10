/**
 * T3a-0z1: opciones, rótulos y reglas de los KPIs fijados del tablero — puro, client-safe.
 *
 * Por qué un módulo aparte: vivían en `lib/preferences-constants.ts`, que `/agenda` importa por sus prefs de vista
 * (`AgendaViewPrefs`, defaults). Webpack no sacude por export dentro de un módulo compartido por el chunk de la
 * página, así que la agenda cargaba este copy y estas funciones sin usarlos (con `/agenda` en 178,1/180 kB gz).
 * Lo consumen solo el tablero, el selector de KPIs, «Ajustes» y `lib/preferences.ts` (server).
 * NO re-exportar desde `preferences-constants.ts`: el re-export lo vuelve a meter en `/agenda`.
 */
import type { TenantModule } from "@/lib/tenant-modules";
import { DEFAULT_PREFERENCES, type KpiKey } from "@/lib/preferences-constants";
/**
 * CF5-D (§3.6 del diseño): rótulos y descripciones que dicen lo que se cuenta. Antes: «Pacientes activos» para los que
 * tienen un plan en curso, «Programs ACTIVE» (inglés y jerga), «Altas este mes» para los pacientes NUEVOS (en un
 * consultorio «alta» es el fin del tratamiento) y «Confirmadas + completadas», que contaba también lo que todavía no
 * pasó. Desde CF5-D un turno confirmado que ya pasó cuenta como realizado, los futuros no tienen resultado y los
 * cancelados no son ausentes (`bookingOutcome`, decisión 1).
 */
export const KPI_OPTIONS: { key: KpiKey; label: string; description: string }[] = [
  { key: "activePatients", label: "Pacientes con plan en curso", description: "Con al menos un plan activo" },
  { key: "weekSessions", label: "Sesiones esta semana", description: "Realizadas en lo que va de la semana" },
  { key: "activePrograms", label: "Planes en curso", description: "Planes activos del consultorio" },
  { key: "todayCount", label: "Turnos de hoy", description: "Sin contar cancelados" },
  { key: "monthRevenue", label: "Ingresos del mes", description: "Mercado Pago + copagos cobrados" },
  { key: "adherence", label: "Adherencia semanal", description: "Realizadas sobre realizadas y ausentes" },
  { key: "nearingDischarge", label: "Cerca del alta", description: "Planes cuya última sesión es esta semana" },
  { key: "newPatientsMonth", label: "Pacientes nuevos", description: "Cargados este mes" },
];

/**
 * SR-D5I / SRZ-FX3 (B8): de quién son los ingresos que ve el rol. Mismo dominio
 * que `RevenueScopeKind` de `lib/dashboard-revenue.ts`, repetido acá como unión
 * literal para no arrastrar ese módulo (y `datetime-ar`) al bundle de cada
 * pantalla que lee preferencias; `tsc` chequea que coincidan donde se cruzan
 * (`DashboardData.revenueScope` → props de los pickers).
 */
export type KpiRevenueScope = "tenant" | "own" | "none";

/**
 * Las opciones del selector de KPIs fijados según el scope de ingresos.
 *   - `tenant` (billing.manage): la lista de siempre, sin cambios.
 *   - `own` (PRACTITIONER): la KPI se rotula "Tus ingresos del mes", igual que
 *     la tarjeta fijada del dashboard (antes el picker decía "Ingresos del mes"
 *     y la KPI otra cosa).
 *   - `none` (Secretaria): sin la opción. Antes la podía fijar y la KPI nunca se
 *     dibujaba: si fijaba solo esa, la fila quedaba vacía.
 * El server (`updateUserPreferences`) sigue aceptando la clave para cualquier
 * rol: es una preferencia de pantalla, no un dato; lo que filtra la plata es
 * `revenueScopeFor` en `lib/dashboard.ts`.
 */
export function kpiOptionsFor(scope: KpiRevenueScope, modules?: KpiModules, seesPlans = true): typeof KPI_OPTIONS {
  const byScope =
    scope === "tenant"
      ? KPI_OPTIONS
      : scope === "none"
        ? KPI_OPTIONS.filter((o) => o.key !== "monthRevenue")
        : KPI_OPTIONS.map((o) => (o.key === "monthRevenue" ? { ...o, label: "Tus ingresos del mes" } : o));
  // CF5-ZF3 (ZB-11): con `planes`, «Pacientes con plan en curso» también se va (sin módulos = Kine, como `byModules`).
  const withPlansModule = modules ? modules.has("planes") : true;
  const byPlans = seesPlans
    ? byScope
    : byScope.filter((o) => !PLAN_KPIS.has(o.key) && !(withPlansModule && o.key === "activePatients"));
  return modules ? byModules(byPlans, modules) : byPlans;
}

/**
 * CF5-D (decisión 2 de Martin): los KPIs que son de PLANES. Sin `plans.manage` (Secretaria, Facturación, Titular que no
 * atiende) no se ofrecen ni se dibujan: desde CF5-D esos roles ven los números de todo el consultorio y el loader les
 * manda estos dos en 0 (`DashboardData.seesPlans`).
 *
 * CF5-ZF3 (ZB-11, decisión: ocultar): con el módulo `planes`, «Pacientes con plan en curso» (`activePatients`) también
 * nombra planes y se oculta (el loader lo manda en 0). No va en este set porque en General la misma clave es «Pacientes
 * atendidos» (turnos), que sí se ofrece: el filtro está en `kpiOptionsFor`.
 * `seesPlans` es opcional en las funciones (default `true` = lo de antes); desde ZF3 lo pasan el selector, «Ajustes» y
 * la fila.
 */
const PLAN_KPIS: ReadonlySet<KpiKey> = new Set<KpiKey>(["activePrograms", "nearingDischarge"]);

/**
 * EV1-A: lo que hace falta de los módulos del consultorio. Lo cumplen tanto el
 * `ReadonlySet<TenantModule>` del server (`modulesFor`) como el valor de
 * `useTenantModules()` en el cliente. Sin módulos (`undefined`) = la lista de
 * Kine de siempre: los callers que todavía no los pasan no cambian.
 */
export type KpiModules = { has: (m: TenantModule) => boolean };

/**
 * EV1-A: KPIs por módulo. En un consultorio sin `planes` (General) los KPIs de
 * planes valían 0 siempre ("Planes en curso", "Cerca del alta") y "Pacientes
 * activos" (= con plan ACTIVE) también: se sacan del picker. `activePatients`
 * se queda, pero en General el loader lo calcula con turnos (pacientes con un
 * turno COMPLETED en los últimos 30 días, `lib/dashboard.ts`) y se rotula así.
 * Sin `sesiones`, lo que decía "sesiones"/"adherencia" se dice con turnos: el
 * número ya salía de turnos, solo cambia el rótulo.
 */
function byModules(opts: typeof KPI_OPTIONS, modules: KpiModules): typeof KPI_OPTIONS {
  const plans = modules.has("planes");
  const sessions = modules.has("sesiones");
  return opts
    .filter((o) => plans || (o.key !== "activePrograms" && o.key !== "nearingDischarge"))
    .map((o) => {
      if (!plans && o.key === "activePatients") return { ...o, ...GENERAL_KPI_COPY.activePatients };
      if (!sessions && o.key === "weekSessions") return { ...o, ...GENERAL_KPI_COPY.weekSessions };
      if (!sessions && o.key === "adherence") return { ...o, ...GENERAL_KPI_COPY.adherence };
      return o;
    });
}

/** EV1-A: rótulos de General. Los usa también la tarjeta del dashboard (mismo texto en picker y KPI). */
export const GENERAL_KPI_COPY = {
  activePatients: { label: "Pacientes atendidos", description: "Con un turno realizado en los últimos 30 días" },
  weekSessions: { label: "Turnos esta semana", description: "Realizados en lo que va de la semana" },
  adherence: { label: "Asistencia semanal", description: "Realizados sobre realizados y ausentes" },
} as const;

/** EV1-A: la fila por defecto de un consultorio sin `planes` (la de Kine trae dos KPIs de planes). */
export const GENERAL_DEFAULT_PINNED_KPIS: KpiKey[] = ["activePatients", "weekSessions", "todayCount"];

/**
 * CF5-ZF3 (ZB-11): la fila por defecto de quien no tiene `plans.manage` en un consultorio con `planes` (Secretaria,
 * Facturación, Titular que no atiende): ninguna de planes. «Turnos de hoy» primero, que es lo que mira la recepción.
 */
export const NO_PLANS_DEFAULT_PINNED_KPIS: KpiKey[] = ["todayCount", "weekSessions", "newPatientsMonth"];

/**
 * EV1-A: lo que se DIBUJA en la fila de KPIs fijados. Las claves guardadas que
 * no aplican (ingresos sin acceso, planes en General) se ignoran al render; la
 * preferencia guardada no se toca (si el consultorio vuelve a Kine, reaparecen).
 * En General, si el usuario nunca eligió (la fila es la default de Kine) o no
 * le queda ninguna, se usa `GENERAL_DEFAULT_PINNED_KPIS`: la default de Kine
 * dejaba una sola tarjeta.
 */
export function effectivePinnedKpis(
  pinned: readonly KpiKey[],
  scope: KpiRevenueScope,
  modules?: KpiModules,
  seesPlans = true
): KpiKey[] {
  const keep = pinnableKpis(pinned, scope, modules, seesPlans);
  const isKineDefault =
    pinned.length === DEFAULT_PREFERENCES.pinnedKpis.length &&
    pinned.every((k, i) => k === DEFAULT_PREFERENCES.pinnedKpis[i]);
  if (!modules || modules.has("planes")) {
    // CF5-ZF3 (ZB-11): la default de Kine son tres KPIs de planes menos una («Sesiones esta semana»); sin `plans.manage`
    // quedaba una sola tarjeta. Mismo criterio que General: si nunca eligió (o no le queda ninguna), la default sin
    // planes. Lo que eligió a mano se respeta.
    if (seesPlans || (!isKineDefault && keep.length > 0)) return keep;
    return pinnableKpis(NO_PLANS_DEFAULT_PINNED_KPIS, scope, modules, seesPlans);
  }
  if (!isKineDefault && keep.length > 0) return keep;
  return pinnableKpis(GENERAL_DEFAULT_PINNED_KPIS, scope, modules, seesPlans);
}

/**
 * El borrador inicial del picker: lo fijado que el rol puede ver. Una KPI
 * oculta (ingresos para la Secretaria) no cuenta para el "N de 6" ni se
 * re-guarda: al guardar desde el picker se cae, porque ese rol nunca la ve.
 */
export function pinnableKpis(
  pinned: readonly KpiKey[],
  scope: KpiRevenueScope,
  modules?: KpiModules,
  seesPlans = true
): KpiKey[] {
  const keys = new Set(kpiOptionsFor(scope, modules, seesPlans).map((o) => o.key));
  return pinned.filter((k) => keys.has(k));
}
