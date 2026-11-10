import "server-only";
/**
 * CF2 (A.4) — zod de entrada de `getAgendaMonthSummary`. `server-only` por la misma razón que
 * `availability-actions-schemas.ts` (D-PF5): zod no entra al JS inicial de /agenda.
 *
 * `from` tiene que ser LUNES (la grilla del Mes arranca en lunes: `monthGridRange`) y el rango ≤ 42 días
 * (`AGENDA_MONTH_MAX_DAYS`, 6 semanas): sin tope, un `from`/`to` a mano pediría años de turnos en una sentencia.
 */
import { z } from "zod";
import { dayKeyDiff, dowOfDayKey, isDayKey } from "@/lib/availability/day";
import { AGENDA_MONTH_MAX_DAYS, AGENDA_MONTH_MODES, MONTH_MAX_PROS } from "@/lib/agenda-month-types";

const Id = z.string().trim().min(1).max(64);
const DayKeyZ = z.string().refine((s) => isDayKey(s), "Fecha inválida (YYYY-MM-DD)");
// "" = todas (como el `OptId` de availability-actions-schemas).
const LocationZ = Id.nullish().or(z.literal("").transform(() => null));

/**
 * CF5-MES: selección de profesionales de «Turnos». Repetidos = pedido roto (el cliente manda los chips deduplicados):
 * se rechaza en vez de limpiarlo en silencio. Se ORDENA porque el eco `t.pros` y la cache del cliente comparan
 * selecciones sin importar el orden de los chips ([CF5-MES21]). Ausente = `[]` = Todos.
 */
const ProsZ = z
  .array(Id)
  .max(MONTH_MAX_PROS)
  .refine((ids) => new Set(ids).size === ids.length, "Profesional repetido.")
  .transform((ids) => [...ids].sort())
  .default([]);
// D-CF5-MES9: «Turnos» incluye ausentes salvo que la vista los oculte.
const NoShowZ = z.boolean().default(true);

export const AgendaMonthQuery = z
  .object({
    from: DayKeyZ,
    to: DayKeyZ,
    locationId: LocationZ,
    // CF5-MES: extra opcional sobre la base. Ausente/null = el cable de CF2 tal cual.
    include: z.enum(AGENDA_MONTH_MODES).nullish(),
    pros: ProsZ,
    noShow: NoShowZ,
  })
  .superRefine((v, ctx) => {
    if (!isDayKey(v.from) || !isDayKey(v.to)) return;
    // `dowOfDayKey`: 0=Dom … 1=Lun (mediodía AR, sin reloj del host).
    if (dowOfDayKey(v.from) !== 1) {
      ctx.addIssue({ code: "custom", path: ["from"], message: "La grilla del mes arranca en lunes." });
    }
    const span = dayKeyDiff(v.from, v.to);
    if (span < 0) ctx.addIssue({ code: "custom", path: ["to"], message: "La fecha final es anterior a la inicial." });
    else if (span + 1 > AGENDA_MONTH_MAX_DAYS) {
      ctx.addIssue({ code: "custom", path: ["to"], message: `Máximo ${AGENDA_MONTH_MAX_DAYS} días.` });
    }
  });

/**
 * Los tres campos de CF5 son OPCIONALES a propósito: lo que hoy arma un `AgendaMonthQueryParsed` a mano (tests, el
 * loader) sigue compilando, y quien los lee trata ausente como el default (`include` null, `pros` [], `noShow` true).
 */
export type AgendaMonthQueryParsed = {
  from: string;
  to: string;
  locationId: string | null;
  include?: (typeof AGENDA_MONTH_MODES)[number] | null;
  pros?: string[];
  noShow?: boolean;
};

/**
 * CF5-MES: lista completa de un día (`getAgendaMonthDayList`, mobile y panel del día). Misma sede y selección que el
 * Mes; un solo día, así que no hay tope de rango que validar.
 */
export const AgendaMonthDayQuery = z.object({
  dayKey: DayKeyZ,
  locationId: LocationZ.transform((v) => v ?? null),
  pros: ProsZ,
  noShow: NoShowZ,
});
export type AgendaMonthDayQueryParsed = { dayKey: string; locationId: string | null; pros: string[]; noShow: boolean };
