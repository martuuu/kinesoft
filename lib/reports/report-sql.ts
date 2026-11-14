import "server-only";
/**
 * BC1 · Reportes · fragmentos SQL de los turnos (C-REP4). El ÚNICO lugar que decide qué turno existe para un reporte
 * y qué resultado tiene: lo usan los loaders de `lib/reports/*-internal.ts` (hoy `bookings-internal.ts`, REP-Q2) y es
 * el punto por el que Archivados alcanza a Reportes (BC4, plan §34.8: «los reportes pasan por `reportBookingBaseSql`»). Si
 * un loader de Reportes lee `"Booking"` sin pasar por acá, Archivados no lo alcanza.
 *
 * Por qué fragmentos y no una vista o un CTE compartido: cada bloque agrupa distinto (profesional × día, paciente,
 * mes) y el plan de Postgres sale mejor con el predicado inline sobre el índice `(tenantId, scheduledFor)` que con
 * una vista opaca. Los fragmentos NO llevan el tenant ni la ventana: los pone el caller (`b."tenantId" = ${tenantId}`
 * a mano, porque en prod la conexión es BYPASSRLS y ese `where` es la única barrera).
 *
 * Reloj: `now` lo pasa el caller (el mismo para todo el bloque, así base y resultado no se contradicen). Las
 * columnas `timestamp(3)` sin zona guardan UTC: el instante se pasa como ISO y se convierte igual que
 * `notLapsedPublicHoldSql` y `agenda-occupancy-internal`.
 */
import { Prisma } from "@prisma/client";
import { notLapsedPublicHoldSql } from "@/lib/booking-visibility";

/** Mismo criterio que `notLapsedPublicHoldSql`: el alias se interpola crudo, así que solo un identificador simple. */
function aliasSql(alias: string): Prisma.Sql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error("alias inválido");
  return Prisma.raw(`"${alias}"`);
}

/** `now` como literal `timestamp` UTC, comparable con las columnas sin zona. */
function utcInstant(now: Date): Prisma.Sql {
  return Prisma.sql`(${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/**
 * Los turnos que cuentan en un reporte (C-REP4), como predicado sobre la fila `alias` de `"Booking"`:
 *
 *   1. **No es una reserva del turnero vencida sin pagar** (`notLapsedPublicHoldSql`, CF4 E2, decisión 16 de Martin:
 *      «sin pago no hay turno»). Es la misma regla de la agenda, el Mes y la Ocupación: un reporte no puede contar
 *      un turno que la agenda no muestra.
 *   2. **No es una reserva `pub:` cancelada que nunca se cobró** (diseño C-REP (b)): la reserva que el paciente
 *      abandonó en la pasarela la cancela `releaseLapsedPublicHoldInTx` o el webhook; no fue un turno que alguien
 *      canceló, y contarla inflaba «cancelados» con cada carrito abandonado. Se considera cobrada (y cuenta como
 *      cancelada) si el turno quedó con un pago que no es UNPAID/FAILED (reintegrado, acreditado) o si tuvo un cobro
 *      online acreditado o en curso (`OnlineCharge` AUTHORIZED/PAID, o REFUNDED / con `approvedAt`: el que se
 *      reintegró también se había cobrado). El webhook que cancela por pago tardío deja el turno UNPAID con el cobro
 *      PAID → ese caso cuenta.
 *   3. **El paciente no está archivado** (`Patient.archivedAt IS NULL`, C-REP4; «Import deshecho» también archiva).
 *      Un invitado de la recepción (`patientId` null) cuenta. El turno ARCHIVADO no cuenta (D-REP-3 enmendado por BC4,
 *      D-ARC-23: «el turno borrado desaparece» pasó a «el archivado no cuenta»; ya no hay borrado en duro). No hace
 *      falta un predicado acá: viene solo por `notLapsedPublicHoldSql` (punto 1, C-ARC4 (a)). Un turno archivable
 *      nunca tiene plata (las guardas de archivar), así que la paridad de plata no cambia.
 *
 * Los alias internos (`rep_oc`, `rep_p`) son raros a propósito: el caller no puede pisarlos con el suyo.
 */
export function reportBookingBaseSql(alias: string, now: Date): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`(${notLapsedPublicHoldSql(now, alias)}
    AND NOT (${a}."status" = 'CANCELLED' AND ${a}."idempotencyKey" LIKE 'pub:%'
      AND ${a}."paymentStatus"::text IN ('UNPAID', 'FAILED')
      AND NOT EXISTS (SELECT 1 FROM "OnlineCharge" rep_oc
                       WHERE rep_oc."bookingId" = ${a}."id" AND rep_oc."tenantId" = ${a}."tenantId"
                         AND (rep_oc."status"::text IN ('AUTHORIZED', 'PAID', 'REFUNDED') OR rep_oc."approvedAt" IS NOT NULL)))
    AND (${a}."patientId" IS NULL
      OR EXISTS (SELECT 1 FROM "Patient" rep_p
                  WHERE rep_p."id" = ${a}."patientId" AND rep_p."tenantId" = ${a}."tenantId" AND rep_p."archivedAt" IS NULL)))`;
}

/**
 * Resultado del turno en SQL: espeja `bookingOutcome` (`lib/dashboard-logic.ts`, decisión 1 del 10-nov) rama por rama,
 * más `'cancelled'` aparte (el reporte cuenta los cancelados; el Inicio los descarta). Devuelve `text`:
 * `'done' | 'missed' | 'upcoming' | 'cancelled' | NULL` (NULL = PENDING que ya pasó sin confirmarse: no cuenta).
 *
 *   CANCELLED → cancelled · COMPLETED → done · NO_SHOW → missed (aunque sea futuro: alguien lo marcó a mano) ·
 *   empieza después de `now` → upcoming · CONFIRMED pasado → done · el resto (PENDING pasado) → NULL.
 *
 * «Pasó» = empezó (`scheduledFor <= now`), igual que en JS. La paridad la fija `[REP-Q1]` contra `bookingOutcome` en la
 * matriz estado × pasado/presente/futuro: si una de las dos cambia, el test se pone rojo.
 */
export function reportBookingOutcomeSql(alias: string, now: Date): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`(CASE
      WHEN ${a}."status" = 'CANCELLED' THEN 'cancelled'
      WHEN ${a}."status" = 'COMPLETED' THEN 'done'
      WHEN ${a}."status" = 'NO_SHOW' THEN 'missed'
      WHEN ${a}."scheduledFor" > ${utcInstant(now)} THEN 'upcoming'
      WHEN ${a}."status" = 'CONFIRMED' THEN 'done'
      ELSE NULL END)`;
}

/**
 * Día AR del turno como `YYYY-MM-DD`. −3 FIJO, como `agenda-occupancy-internal` y `lib/datetime-ar.ts` (`AR_OFFSET`):
 * Argentina no tiene horario de verano desde 2009 y, si algún día cambiara, tiene que cambiar todo junto. El día de la
 * semana se saca después en JS de esta clave (`dowOfDayKey`), así hay UNA conversión y no dos que puedan divergir.
 */
export function reportArDayKeySql(alias: string): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`to_char(${a}."scheduledFor" - INTERVAL '3 hours', 'YYYY-MM-DD')`;
}

/** Ventana semiabierta `[start, end)` sobre `scheduledFor` (las del período: medianoche AR). */
export function reportBookingWindowSql(alias: string, start: Date, end: Date): Prisma.Sql {
  const a = aliasSql(alias);
  return Prisma.sql`${a}."scheduledFor" >= ${utcInstant(start)} AND ${a}."scheduledFor" < ${utcInstant(end)}`;
}

/**
 * C-REP7: cada bloque corre en su transacción con este techo. Una consulta que se pasa rompe SU bloque
 * (`ReportBlockResult` `timeout`), no la página. Sin parámetros a propósito: `SET` no acepta binds.
 */
export const REPORT_STATEMENT_TIMEOUT_SQL = Prisma.sql`SET LOCAL statement_timeout = '5s'`;

/**
 * ¿El error es el `statement_timeout` de Postgres (SQLSTATE 57014)? Prisma lo envuelve distinto según la API
 * (`$queryRaw` → P2010 con `meta.code`; el engine a veces solo deja el mensaje), así que se miran las dos cosas.
 */
export function isReportStatementTimeout(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (e.code === "57014" || e.meta?.code === "57014") return true;
  return typeof e.message === "string" && /statement timeout|57014/i.test(e.message);
}
