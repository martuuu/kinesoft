"use server";

/**
 * CF2 (§29 D-CF2-7, brief A.4) — vista Mes de la agenda: cuántos turnos tiene cada profesional cada día y el candado
 * del día, para las 4-6 semanas de la grilla. Solo LECTURA.
 *
 * CF5-MES (cf5-design-mes §2-3, enmienda D-CF2-7 por D-CF5-MES1): el resumen suma, a pedido (`include`), uno de los
 * dos modos del Mes sobre la MISMA foto de la base:
 *   - «turnos»: hora + nombre CORTO («Martina G.», armado en el server con `shortPatientName`) de los primeros
 *     `MONTH_TURNOS_PER_DAY` turnos de la selección (`pros`, `noShow`) por día;
 *   - «carga»: minutos disponibles / ocupados / sobreturnos por día y profesional (`aggregateMonthLoad`).
 * Y una acción nueva, `getAgendaMonthDayList`, perezosa (mobile / panel del día): hasta `MONTH_DAY_LIST_MAX` turnos de
 * un día con su id, para abrir el Día con `?open=`.
 *
 * Patrón de las dos: `requireCapability("agenda.viewAll")` (la misma puerta que la Semana y `getAgendaAvailability`:
 * hoy la tienen todos los roles, Facturación incluida; falla cerrado para un rol futuro sin ella) → zod → UNA
 * `runWithRls` con el loader de `agenda-month-internal`, que lleva `where: { tenantId }` a mano en cada query (en prod
 * la conexión tiene BYPASSRLS) y valida los `pros` y la sede contra el tenant por construcción (un id ajeno no matchea
 * ninguna fila del tenant).
 *
 * PHI: viajan nombres CORTOS (D-CF5-MES1, la misma información que ya ve en la Semana quien tiene `agenda.viewAll`),
 * nunca el apellido completo, el `patientId`, notas, título ni servicio ([CF5-MES30]). Por eso acá no se loguea NADA
 * del payload ni del pedido. Sin cache en el server: cambia con cada turno.
 */
import { requireCapability } from "@/lib/authz";
import { ForbiddenError, type Actor } from "@/lib/session";
import { runWithRls } from "@/lib/rls";
import type { ActionResult } from "@/lib/validation";
import { AgendaMonthDayQuery, AgendaMonthQuery } from "@/lib/agenda-month-schemas";
import { loadAgendaMonthDayListInTx, loadAgendaMonthSummaryInTx } from "@/lib/agenda-month-internal";
import type {
  AgendaMonthDayList,
  AgendaMonthDayQueryInput,
  AgendaMonthQueryInput,
  AgendaMonthSummary,
} from "@/lib/agenda-month-types";

export async function getAgendaMonthSummary(raw: AgendaMonthQueryInput): Promise<ActionResult<AgendaMonthSummary>> {
  let actor: Actor;
  try {
    ({ actor } = await requireCapability("agenda.viewAll", "No tenés permiso para ver la agenda del equipo."));
  } catch (e) {
    // La vista Mes muestra el error en la celda de estado en vez de tirar el error boundary de /agenda.
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  const parsed = AgendaMonthQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error.flatten().fieldErrors);
  const { from, to, locationId, include, pros, noShow } = parsed.data;
  const q = { from, to, locationId: locationId ?? null, include: include ?? null, pros, noShow };
  const data = await runWithRls(actor.tenantId, (tx) => loadAgendaMonthSummaryInTx(tx, actor, q));
  return { ok: true, data };
}

/** CF5-MES (D-CF5-MES8): la lista completa de un día del Mes. Misma puerta, sede y selección que el resumen. */
export async function getAgendaMonthDayList(raw: AgendaMonthDayQueryInput): Promise<ActionResult<AgendaMonthDayList>> {
  let actor: Actor;
  try {
    ({ actor } = await requireCapability("agenda.viewAll", "No tenés permiso para ver la agenda del equipo."));
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message };
    throw e;
  }
  const parsed = AgendaMonthDayQuery.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error.flatten().fieldErrors);
  const q = parsed.data;
  const data = await runWithRls(actor.tenantId, (tx) => loadAgendaMonthDayListInTx(tx, actor, q));
  return { ok: true, data };
}

/** No exportada: un archivo "use server" solo exporta funciones async (AGENTS §4). */
function invalid(errs: Record<string, string[] | undefined>): {
  ok: false;
  error: string;
  fieldErrors: Record<string, string[]>;
} {
  const fieldErrors: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(errs)) if (v?.length) fieldErrors[k] = v;
  return { ok: false, error: "Datos inválidos", fieldErrors };
}
