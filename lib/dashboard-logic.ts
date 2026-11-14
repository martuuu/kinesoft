/**
 * CF5-D · lógica pura de Inicio (dashboard). Sin Prisma ni red: la usan `lib/dashboard.ts` (server) y
 * `components/dashboard/sessions-chart.tsx` (cliente), y la prueban `tests/unit/cf5-d-dashboard-logic.test.ts` con el
 * reloj fijo. Client-safe: solo importa módulos puros (`datetime-ar`, `roles-core`, `directory-constants`).
 *
 * Por qué existe (`wip-20/cf5-design-ux.md` §0 «Dashboard: more broken than the audit said» y §3):
 *   - el resultado de un turno se decidía en dos lugares con la misma regla mal puesta (CONFIRMED futuro contaba como
 *     realizado y CANCELLED como ausente: la adherencia bajaba con cada cancelación);
 *   - el scope de quien no atiende (Secretaria, Facturación, Admin, Titular sin agenda) daba ceros;
 *   - «Próximos» arrancaba a las 12:00 AR y no con el reloj.
 */
import type { BookingStatus } from "@prisma/client";
import { localToARIso, toARDateKey, toARDow, toARMinutes } from "@/lib/datetime-ar";
import { HONORIFIC_OPTIONS } from "@/lib/directory-constants";
import { isClinicalMember, isOversightMember } from "@/lib/roles-core";
import type { MemberAccess } from "@/lib/saas-plans-types";
import { clinicalVisible } from "@/lib/clinical-visibility-logic";
import type { ClinicalScope } from "@/lib/clinical-visibility-types";

export type ChartRange = "week" | "month" | "3m";
export type ChartBar = { label: string; done: number; missed: number };
export type WeekBar = { d: string; c: number; a: number };

const DAY_MS = 86_400_000;

// ──────────────────────────────────────────────────────────────────────
// 1 · Resultado de un turno
// ──────────────────────────────────────────────────────────────────────

/**
 * `done` = realizado, `missed` = ausente, `upcoming` = todavía no pasó (fuera del denominador de la adherencia),
 * `null` = no cuenta (cancelado, o pendiente que ya pasó sin confirmarse).
 */
export type BookingOutcome = "done" | "missed" | "upcoming" | null;

/**
 * Decisión 1 de Martin (10-nov): un CONFIRMED que ya pasó cuenta como realizado, porque nada cierra los turnos solo
 * (si el profesional no marca «Realizado», el turno queda CONFIRMED para siempre) y la adherencia salía baja o vacía.
 * CANCELLED queda fuera de los dos conteos: antes sumaba como ausente y una cancelación con aviso bajaba la adherencia
 * igual que no venir. Un turno futuro no tiene resultado todavía: antes un CONFIRMED del viernes ya contaba como
 * realizado el lunes. COMPLETED y NO_SHOW mandan aunque la fecha sea futura (alguien los marcó a mano).
 *
 * «Pasó» = empezó (`scheduledFor <= now`): el loader no lee la duración y un turno en curso ya es de hoy.
 */
export function bookingOutcome(status: BookingStatus | string, scheduledFor: Date, now: Date): BookingOutcome {
  if (status === "CANCELLED") return null;
  if (status === "COMPLETED") return "done";
  if (status === "NO_SHOW") return "missed";
  if (scheduledFor.getTime() > now.getTime()) return "upcoming";
  if (status === "CONFIRMED") return "done";
  return null;
}

type OutcomeRow = { scheduledFor: Date | string; status: BookingStatus | string };

/** Realizados y ausentes de `[start, end)`. `unstable_cache` serializa a JSON: la fecha puede llegar como string. */
export function countBookings(rows: readonly OutcomeRow[], start: Date, end: Date, label: string, now: Date): ChartBar {
  let done = 0;
  let missed = 0;
  for (const r of rows) {
    const at = r.scheduledFor instanceof Date ? r.scheduledFor : new Date(r.scheduledFor);
    if (at < start || at >= end) continue;
    const o = bookingOutcome(r.status, at, now);
    if (o === "done") done++;
    else if (o === "missed") missed++;
  }
  return { label, done, missed };
}

export const WEEK_LABELS = ["L", "M", "M", "J", "V", "S", "D"] as const;

/** Las 7 barras lunes→domingo AR desde `weekStart` (lunes 00:00 AR), con la forma de `DashboardData.weeklyBars`. */
export function weekBars(rows: readonly OutcomeRow[], weekStart: Date, now: Date): WeekBar[] {
  return WEEK_LABELS.map((d, i) => {
    const ds = new Date(weekStart.getTime() + i * DAY_MS);
    const { done, missed } = countBookings(rows, ds, new Date(ds.getTime() + DAY_MS), d, now);
    return { d, c: done, a: missed };
  });
}

/** [PF2-a] `null` sin turnos con resultado (nunca «100 %» sobre 0). */
export function adherencePctOf(bars: readonly WeekBar[]): number | null {
  const doneN = bars.reduce((s, b) => s + b.c, 0);
  const total = doneN + bars.reduce((s, b) => s + b.a, 0);
  return total ? Math.round((doneN / total) * 100) : null;
}

// ──────────────────────────────────────────────────────────────────────
// 2 · Ventanas de fecha
// ──────────────────────────────────────────────────────────────────────

export type DashboardWindows = {
  today: Date;
  tomorrow: Date;
  weekStart: Date;
  nextWeekStart: Date;
  monthStart: Date;
  /** Piso de «Próximos turnos» y del próximo turno de «Recientes». */
  upcomingFrom: Date;
};

/**
 * Bordes del día, la semana (lunes→domingo AR) y el mes AR de `dayKey`, anclados a la hora de pared AR para no
 * correrse en un host UTC (AR no tiene DST: los pasos de 24 h son exactos).
 *
 * `upcomingFrom` = el reloj real (`now`). Antes era las 12:00 AR del día («estable dentro del día», para el cache): a
 * las 9:00 un turno de las 10:00 no aparecía en «Próximos», y a las 18:00 aparecía uno de las 13:00 que ya pasó. El
 * cache de los counts dura 60 s (`ttl.micro`), el mismo margen que ya acepta el corte de reservas vencidas
 * (`lapsedCut`, CF4 ZF1): un turno que empieza en ese minuto puede verse hasta el próximo refresco.
 */
export function dashboardWindows(dayKey: string, now: Date): DashboardWindows {
  const today = new Date(localToARIso(`${dayKey}T00:00:00`));
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const mondayOffset = (toARDow(today) + 6) % 7; // 0 = lunes
  const weekStart = new Date(today.getTime() - mondayOffset * DAY_MS);
  const nextWeekStart = new Date(weekStart.getTime() + 7 * DAY_MS);
  const monthStart = new Date(localToARIso(`${dayKey.slice(0, 7)}-01T00:00:00`));
  return { today, tomorrow, weekStart, nextWeekStart, monthStart, upcomingFrom: now };
}

// ──────────────────────────────────────────────────────────────────────
// 3 · Scope de los counts
// ──────────────────────────────────────────────────────────────────────

/**
 * IAM-4a: scope de un actor sin profesional que tampoco «ve todo». Desde CF5-D ningún actor nuevo cae acá (quien no
 * atiende ve todo); queda para un clínico sin `practitionerId`, que el Actor no arma pero que no puede caer en
 * `assignedPractitionerId IS NULL`.
 */
export const NO_PRACTITIONER_SCOPE = "no-practitioner";

/**
 * PF2-a: prefijo del token de un profesional clínico que no es Titular. Si ve todo depende de
 * `Tenant.sharedPatientView`, que no viene en el Actor: se resuelve ADENTRO de la tx de los counts (solo en un miss).
 */
export const SHARED_VIEW_PENDING = "pending-shared:";

/**
 * CF5-D (decisión 2 de Martin): el token de scope de los counts, sin query.
 *   - Soporte y quien no atiende (Secretaria, Facturación, Admin y Titular sin agenda: `!isClinicalMember`) → `"all"`.
 *     Antes era su token «propio» y, sin profesional, una condición imposible: veían 0 en todo. Pueden compartir la
 *     entrada `"all"` con el Titular porque lo que filtra el dato clínico se aplica por actor FUERA del cache
 *     (`bulkPatientAccess` + `clinical.read` en `loadDashboard`): la Secretaria sigue sin diagnóstico ni OS/copago.
 *   - Titular clínico, co-titular y ADMIN clínico (oversight) → `"all"`. Mismo predicado que `memberTier`
 *     (`lib/visibility.ts`, CT-INT H2).
 *   - Profesional → `"all"` solo con `sharedPatientView` (`SHARED_VIEW_PENDING`, se resuelve adentro).
 * Sin membresía (Actor armado a mano): el default de `memberTier`, PRACTITIONER clínico.
 */
export function dashboardScopeToken(
  member: Pick<MemberAccess, "role" | "clinical" | "grantCoOwner"> | null,
  support: boolean,
  practitionerId: string | null
): string {
  if (support) return "all";
  const m = member ?? { role: "PRACTITIONER" as const, clinical: true };
  if (!isClinicalMember(m)) return "all";
  if (isOversightMember(m)) return "all";
  return `${SHARED_VIEW_PENDING}${practitionerId ?? NO_PRACTITIONER_SCOPE}`;
}

/** ¿El token necesita leer `Tenant.sharedPatientView` para resolverse? */
export function scopeNeedsSharedView(token: string): boolean {
  return token.startsWith(SHARED_VIEW_PENDING);
}

/** Token → scope efectivo: `"all"`, un practitionerId o `NO_PRACTITIONER_SCOPE`. */
export function resolveDashboardScope(token: string, sharedPatientView: boolean): "all" | string {
  if (!scopeNeedsSharedView(token)) return token;
  return sharedPatientView ? "all" : token.slice(SHARED_VIEW_PENDING.length);
}

// ──────────────────────────────────────────────────────────────────────
// 4 · Saludo
// ──────────────────────────────────────────────────────────────────────

/**
 * CF5-D (decisión 3 de Martin): el honorífico del saludo («Hola, Klga. Ana»). Sale de `Practitioner.honorific` (el de la
 * firma de las fichas, FC M14). Sin cargarlo, «Lic.» solo para quien atiende en un consultorio de Kine (`kine` = módulo
 * `sesiones`, lo de siempre). Antes la pantalla le ponía «Lic.» a cualquiera en Kine, también a la Secretaria («Hola,
 * Lic. María»). `null` = sin honorífico.
 */
export function greetingHonorific(o: { honorific: string | null | undefined; clinical: boolean; kine: boolean }): string | null {
  if (!o.clinical) return null;
  const hit = HONORIFIC_OPTIONS.find((h) => h.value === o.honorific);
  if (hit) return hit.label;
  return o.kine ? "Lic." : null;
}

/** El renglón del saludo: «Hola, Klga. Ana», «Hola, María» o «Hola» (DIR-0: sin nombre, sin nombre). */
export function greetingLine(name: string, honorific: string | null | undefined): string {
  if (!name) return "Hola";
  return `Hola, ${honorific ? `${honorific} ` : ""}${name}`;
}

// ──────────────────────────────────────────────────────────────────────
// 5 · Gráfico: qué hacer cuando llegan barras nuevas del server
// ──────────────────────────────────────────────────────────────────────

/**
 * CF5-D (Stale-UI bug 2 de §0): `SessionsChart` copiaba `initialBars` en el estado una sola vez. Marcar un turno
 * realizado/ausente desde «Pacientes recientes» revalida `/dashboard`: los KPIs cambiaban y el gráfico no. Con barras
 * nuevas del server: en Semana se adoptan (son las de ese rango); en Mes o 3 meses se vuelve a pedir el rango.
 */
export function chartSync(range: ChartRange): "adopt" | "refetch" {
  return range === "week" ? "adopt" : "refetch";
}

/** Firma estable de las barras: el padre las rearma en cada render y la identidad del array no sirve de señal. */
export function barsSignature(bars: readonly ChartBar[]): string {
  return bars.map((b) => `${b.label}:${b.done}:${b.missed}`).join("|");
}

// ──────────────────────────────────────────────────────────────────────
// 6 · «Próximos turnos»: la hora con el día cuando no es hoy
// ──────────────────────────────────────────────────────────────────────

const AR_DOW_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;
const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * CF5-ZF3 (ZB-7, texto decidido): la lista son los 3 próximos de CUALQUIER día (desde el reloj real, CF5-D5), pero
 * solo llevaba la hora y el subtítulo decía «Hoy»: un turno de mañana a las 09:00 se leía «09:00» bajo «Hoy». Ahora:
 * hoy → «09:00»; mañana → «Mañana 09:00»; otro día → «jue 13/11 09:00». Todo en hora AR (`datetime-ar`), sin
 * `toLocale*` del host. `todayKey` = el `dayKey` AR con el que se armó el cache (la etiqueta vive lo que vive ese día).
 */
export function nextApptTimeLabel(at: Date, todayKey: string): string {
  const min = toARMinutes(at);
  const hhmm = `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
  const key = toARDateKey(at);
  if (key === todayKey) return hhmm;
  const tomorrowKey = toARDateKey(new Date(new Date(localToARIso(`${todayKey}T00:00:00`)).getTime() + DAY_MS));
  if (key === tomorrowKey) return `Mañana ${hhmm}`;
  return `${AR_DOW_SHORT[toARDow(at)]} ${key.slice(8, 10)}/${key.slice(5, 7)} ${hhmm}`;
}

/**
 * CF5-ZF3 (ZB-8): de quién son los números de Inicio. `"all"` = todo el consultorio (quien no atiende, el Titular y
 * el co-titular, el profesional con la vista compartida): el título dice «Hoy hay N …»; `"own"` = los del profesional,
 * «Hoy tenés N …». Antes la Secretaria leía «Hoy tenés 23 sesiones agendadas» sobre la agenda de todos.
 */
export type CountsScope = "own" | "all";

export function todayHeadlineLead(scope: CountsScope | undefined): string {
  return scope === "all" ? "Hoy hay" : "Hoy tenés";
}

// ──────────────────────────────────────────────────────────────────────
// BC2 R-DASH · «Pacientes recientes» sin HC ajena (C-HCR2, C-HCR3; lectura R39 de bc-design-hcr §0.1)
// ──────────────────────────────────────────────────────────────────────

/**
 * Lo que la fila cruda de «Recientes» (la del cache de los counts) trae del caso de Diagnóstico: solo ids. Opcionales
 * porque una entrada cacheada antes del deploy no los tiene (sin autor = la condición no sale).
 */
export type RecentCondRef = { condAuthorId?: string | null; condPatientId?: string | null };

/**
 * Pacientes de «Recientes» para los que hay que resolver el scope clínico: los que traen una condición y que el actor ve
 * con DATOS (`full`). El resto sale sin condición sin preguntarle nada a la base (0 sentencias si la lista queda vacía).
 */
export function recentCondPatientIds(
  rows: ReadonlyArray<{ id: string; cond: string } & RecentCondRef>,
  access: ReadonlyMap<string, string>
): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    // Un caso sin paciente lo ve solo su autor: no hace falta el scope de nadie (el `canRead` sale sin sentencia).
    if (r.cond && r.condAuthorId && r.condPatientId && access.get(r.id) === "full") out.add(r.condPatientId);
  }
  return [...out];
}

/**
 * La condición de una fila de «Recientes», nulificada en el server (C-HCR3) si el actor no ve el caso: el caso es HC de
 * su AUTOR (`ClinicalCase.authorId`; C-HCR2: autor ∪ AUTHOR/CUSTODY hacia mí; ni el rol ni `sharedPatientView` suman).
 * `""` es el «nulo» que la UI ya muestra como «Sin diagnóstico cargado» (contrato de S14). Un caso sin paciente lo ve
 * solo su autor (`clinicalVisible`, `kind: "case"`).
 */
export function recentCondFor(scope: ClinicalScope, r: { id: string; cond: string } & RecentCondRef): string {
  if (!r.cond || !r.condAuthorId) return "";
  const visible = clinicalVisible(scope, { kind: "case", patientId: r.condPatientId ?? null, authorPractitionerId: r.condAuthorId });
  return visible ? r.cond : "";
}
