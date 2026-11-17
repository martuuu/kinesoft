import "server-only";
/**
 * BC1 · Reportes · bloque (a) «Ingresos y caja» (REP-Q1; diseño `bc-design-rep.md` (a), C-REP2 y C-REP7). Server-only.
 *
 * La plata NO se recalcula acá (C-REP2: «Σ bloque (a) = `collectedGroupsInTx` = `revenueAmountsInTx`»). Todo sale de
 * Caja, tal cual, SIN la plata de pacientes archivados (DEC, 13-nov, decisión 5 de Martin; enmienda de C-REP2: la paridad
 * es contra esas sentencias restringidas a pacientes no archivados, `lib/reports/money-ledger-internal.ts`; los cobros
 * sin paciente siguen contando; Caja e Inicio SÍ cuentan archivados, hallazgo DEC-REP-1):
 *   - `collectedLedgerInTx` (`lib/caja-internal.ts`; acá su versión `reportCollectedLedgerInTx`) del período: los grupos
 *     de caja (las 4 fuentes con los predicados que comparte con Ingresos vía `lib/caja-collected-sql.ts`) + el reparto
 *     del pago del plan (PP-PLANPAY-b). Es la MISMA sentencia que `collectedGroupsInTx` (que devuelve solo `.groups`);
 *     se pide el ledger para que la liquidación por profesional (`settleRevenueShares`) incluya la fuente `plan` igual
 *     que `/caja`. Con `collectedGroupsInTx` a secas el neto de un profesional que atendió turnos pagados por un plan
 *     saldría distinto del de Caja.
 *   - `collectedGroupsInTx` (`reportCollectedGroupsInTx`) del período anterior: solo el total (la comparación).
 *   - `settleRevenueShares` + `projectCajaForScope` (bruto, destina, recibe, neto) y `methodBreakdown` (medios), de
 *     `lib/caja-logic.ts`, sin tocar.
 *   - UNA sentencia propia: cuánto del online de Caja fueron SEÑAS. Las cuatro líneas del diseño («Señas online / Pagos
 *     online / Cobrado en el consultorio / Obras sociales (aranceles)») se arman PARTIENDO el online de Caja, nunca con
 *     una suma paralela: `onlinePayments = online de Caja − señas`. Así Σ líneas = Σ grupos por construcción y un cobro
 *     nuevo que Caja empiece a contar (legado, link, pago del plan) cae en «Pagos online» sin tocar este archivo.
 *
 * La sentencia de señas espeja la rama `OnlineCharge` de `collectedLedgerInTx` (PAID por `approvedAt` en el período, la
 * misma unión a `MpAccount` y la misma FILA, `onlineChargeRowSql`: profesional de la carga, o «Consultorio» para un pago
 * del plan con la cuenta del consultorio; y el mismo «paciente no archivado», `reportActivePatientSql`) y agrega «es
 * seña» por el EFECTO efectivo del cobro (`effectiveKindSql`, M26): un cobro imputado como seña de otro turno es una
 * seña aunque haya nacido link. Si Caja cambia esa rama, se cambia acá (lo cubre `[REP-P1]`: señas + pagos = online de
 * Caja, con literales).
 *
 * Alcance (C-REP1; `scope.money` = `revenueScopeFor` tal cual, NUNCA `dashboardScopeToken`):
 *   - `tenant` (Titular, co-titular, Admin, Facturación): todo el consultorio con filas por profesional. Con `?pro`
 *     (`practitionerFilter`, ya validado contra el equipo por `reportScopeFor`) las líneas, los medios y la serie son
 *     los de ESE profesional, y la liquidación se hace con TODOS los grupos (lo que recibe depende de lo que le destinan
 *     los demás) y después se proyecta a su fila.
 *   - `own` (Profesional): la SQL de Caja con su id (lo suyo + los grupos de quien le destina, para calcular lo que
 *     recibe); `projectCajaForScope` deja solo su fila y las líneas/medios/serie se arman solo con SUS grupos: el bruto
 *     de un colega nunca sale del server (`[REP-P3]`).
 *   - `none` (Secretaria, soporte, caps vacías): `null` sin abrir transacción.
 *
 * BC3 · Reportes+ (C-REP+ (a), +0): la sentencia de señas lleva además UNA columna `json` con la plata de los cargos por
 * ausencia del período (`reportFeeMoneyJsonSql`, fila `BookingFee.practitionerId`, sin archivados) → `fees`: generados,
 * cobrados a mano / por MP / con la seña, perdonados. Es un desglose de lo que ya está en las líneas (no se suma).
 * CF6a · RC-S (C-RC1, C-RC3): esa columna trae una fila POR PROFESIONAL (MP con la fila de Caja, `onlineChargeRowSql`);
 * `projectFeeMoney` la acota al alcance (como las filas de la tabla) y el total del desglose es Σ filas. Cada fila de la
 * tabla lleva además `feesCollectedCents` (a mano + MP, default B20). Sigue en 4 sentencias (+0).
 *
 * Presupuesto (C-REP7): UNA `runWithRls` con 4 sentencias (`SET LOCAL statement_timeout = '5s'` + ledger del período +
 * grupos del anterior + señas con la columna de cargos). Un timeout o un error rompen SOLO este bloque (`{ ok: false }`);
 * el log lleva ids y el nombre del error, nunca plata ni pacientes. Sin `unstable_cache` (el Inicio cachea su widget; acá el período es
 * libre y el Excel tiene que decir lo mismo que la página).
 */
import { Prisma } from "@prisma/client";
import type { DbClient } from "@/lib/rls";
import { runReportBlockTx } from "@/lib/reports/report-tx-internal";
import { reportCollectedGroupsInTx, reportCollectedLedgerInTx, reportActivePatientSql } from "@/lib/reports/money-ledger-internal";
import { methodBreakdown, projectCajaForScope, settleRevenueShares } from "@/lib/caja-logic";
import type { CajaRosterEntry, CajaScope, CollectedGroup } from "@/lib/caja-types";
import { onlineChargeRowSql } from "@/lib/caja-collected-sql";
import { effectiveKindSql } from "@/lib/online-charge-effective-sql";
import {
  compareValues,
  feeCollectedCents,
  feeMoneyFromJson,
  projectFeeMoney,
  projectRowsForScope,
  reportSeriesKeys,
  seriesGranularity,
  sumBy,
} from "@/lib/reports/report-logic";
import { reportFeeMoneyJsonSql } from "@/lib/reports/report-fees-sql";
import type {
  ReportBlockResult,
  ReportFeeMoney,
  ReportMoneyBlock,
  ReportMoneyPractitionerRow,
  ReportPeriod,
  ReportScope,
  ReportSeriesPoint,
} from "@/lib/reports/report-types";

export type ReportMoneyRequest = {
  tenantId: string;
  /** De `reportScopeFor`: la plata y el `?pro` validado. */
  scope: Pick<ReportScope, "money" | "practitionerFilter">;
  /** De `reportPeriodFor`: el período (instantes y claves AR) y el anterior de igual largo. */
  period: Pick<ReportPeriod, "start" | "end" | "fromKey" | "toKey" | "days" | "previous">;
  /**
   * Profesionales del equipo para las filas en $0 (lo que ya cargó el caller para `teamPractitionerIds`). Opcional: sin
   * él solo aparecen las filas con movimiento. En `own` se usa solo la entrada del actor.
   */
  roster?: readonly CajaRosterEntry[];
};

/** De quién son las líneas, los medios y la serie: el actor (`own`), el `?pro` (`tenant` filtrado) o todos (`null`). */
function visibleIdOf(scope: ReportMoneyRequest["scope"]): string | null {
  return scope.money.kind === "own" ? scope.money.practitionerId : scope.practitionerFilter;
}

const onlyOf = (groups: readonly CollectedGroup[], id: string | null) => (id ? groups.filter((g) => g.practitionerId === id) : groups);

/**
 * Señas online del período (centavos) de la fila `visibleId` (o de todo el consultorio con `null`). UNA sentencia; ver
 * la cabecera: misma rama, misma fila y mismos bordes que el online de `collectedLedgerInTx`.
 */
async function onlineDepositsCentsInTx(
  tx: DbClient,
  tenantId: string,
  range: { start: Date; end: Date },
  visibleId: string | null,
): Promise<{ depositsCents: number; fees: ReportFeeMoney }> {
  const $t = tenantId;
  const $me = visibleId;
  const S = Prisma.sql`(${range.start.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const E = Prisma.sql`(${range.end.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  // BC3 · Reportes+ (C-REP+ (a), +0): la plata de los cargos del período va como UNA columna más de esta sentencia
  // (subconsulta escalar `json`, siempre una fila). Es un DESGLOSE: no se suma a las líneas (ver `reportMoneyInTx`).
  const fees = reportFeeMoneyJsonSql({ tenantId: $t, start: range.start, end: range.end, practitionerId: $me });
  const [row] = await tx.$queryRaw<{ cents: bigint | number | null; fees: unknown }[]>`
    SELECT COALESCE(sum(c."amountCents") FILTER (WHERE ${effectiveKindSql("c", "DEPOSIT")}), 0)::bigint AS "cents",
           ${fees} AS "fees"
      FROM "OnlineCharge" c
      JOIN "MpAccount" ma ON ma."id" = c."mpAccountId" AND ma."tenantId" = c."tenantId"
     WHERE c."tenantId" = ${$t} AND c."status" = 'PAID' AND c."approvedAt" >= ${S} AND c."approvedAt" < ${E}
       AND c."amountCents" > 0 AND ${reportActivePatientSql(Prisma.raw(`c."patientId"`), $t)}
       AND (${$me}::text IS NULL OR ${onlineChargeRowSql("c", "ma")} = ${$me})`;
  // `bigint` para no desbordar en un año de un consultorio grande; a `number` acá (como Caja).
  return { depositsCents: Number(row?.cents ?? 0), fees: feeMoneyFromJson(row?.fees) };
}

/** Serie del período: Σ de los grupos por día AR (≤ 62 días) o por mes, con 0 donde no hubo cobros. */
function moneySeries(groups: readonly CollectedGroup[], period: ReportMoneyRequest["period"]): ReportSeriesPoint[] {
  const byDay = seriesGranularity(period) === "day";
  const acc = new Map<string, number>();
  for (const g of groups) {
    const key = byDay ? g.dayKey : g.dayKey.slice(0, 7);
    acc.set(key, (acc.get(key) ?? 0) + g.amountCents);
  }
  return reportSeriesKeys(period).map((key) => ({ key, value: acc.get(key) ?? 0 }));
}

/**
 * El bloque (a) en la `tx` del caller (sin el `statement_timeout`: lo pone `loadReportMoneyBlock`). `null` = el alcance
 * no ve plata (no consulta nada). 3 sentencias.
 */
export async function reportMoneyInTx(tx: DbClient, req: ReportMoneyRequest): Promise<ReportMoneyBlock | null> {
  const { tenantId, scope, period } = req;
  const money = scope.money;
  if (money.kind === "none") return null;
  const ownId = money.kind === "own" ? money.practitionerId : null;
  const visibleId = visibleIdOf(scope);
  // Las dos fuentes con OS: `tenant` y `own` ven la obra social (`cajaSourcesFor`, D-CF2-16; el widget de Ingresos
  // también la suma en `own`). La Secretaria (`desk` en Caja) ni llega acá: su plata es `none` (decisión 12).
  const cajaScope: CajaScope = ownId ? { kind: "own", practitionerId: ownId } : { kind: "tenant" };

  // DEC-REP (decisión 5): la versión de la sentencia de Caja SIN la plata de pacientes archivados (ver la cabecera).
  const { groups, plan } = await reportCollectedLedgerInTx(tx, tenantId, period, { includeInsurer: true, practitionerId: ownId });
  // Del anterior solo el total: con `visibleId` la SQL ya se acota (lo suyo + quien le destina) y se filtra a lo suyo.
  const previousGroups = await reportCollectedGroupsInTx(tx, tenantId, period.previous, { includeInsurer: true, practitionerId: visibleId });
  const { depositsCents, fees } = await onlineDepositsCentsInTx(tx, tenantId, period, visibleId);

  // Líneas, medios y serie: SOLO los grupos cuyo bruto puede ver el alcance (en `own` la SQL trae también los de quien
  // le destina: nunca se suman acá).
  const visible = onlyOf(groups, visibleId);
  const bySource = (s: CollectedGroup["source"]) => sumBy(visible, (g) => (g.source === s ? g.amountCents : 0));
  const online = bySource("online");
  // Cinturón: las señas son un subconjunto del online de Caja (misma rama y fila). Si alguna vez no lo fueran, se
  // recorta para que la paridad Σ líneas = Caja no se rompa nunca (y `[REP-P1]` lo marca con los literales).
  const onlineDeposits = Math.min(depositsCents, online);
  const lines = {
    onlineDeposits,
    onlinePayments: online - onlineDeposits,
    inClinic: bySource("manual"),
    insurer: bySource("insurer"),
  };
  const current = lines.onlineDeposits + lines.onlinePayments + lines.inClinic + lines.insurer;
  const previous = sumBy(onlyOf(previousGroups, visibleId), (g) => g.amountCents);

  // Liquidación con TODOS los grupos traídos (el receptor necesita los del que destina) → proyección de Caja → `?pro`.
  const roster = ownId ? (req.roster ?? []).filter((e) => e.practitionerId === ownId) : (req.roster ?? []);
  const settled = projectCajaForScope(settleRevenueShares(groups, roster, plan), cajaScope);
  const rows = projectRowsForScope(settled.rows, money, scope.practitionerFilter);
  // CF6a · RC-S (C-RC1 + C-RC3): el desglose de los cargos por profesional, con el MISMO alcance que las filas de la
  // tabla (el Profesional, solo la suya; `?pro`, esa) y sus nombres y su orden; el total del desglose es Σ de esas filas.
  const projectedFees = projectFeeMoney(
    fees,
    money,
    scope.practitionerFilter,
    new Map([...(req.roster ?? []), ...rows].map((r) => [r.practitionerId, r.practitionerName])),
    rows.map((r) => r.practitionerId),
  );
  const feeRowOf = new Map((projectedFees.byPractitioner ?? []).map((f) => [f.practitionerId, f]));
  const byPractitioner: ReportMoneyPractitionerRow[] = rows.map((r) => {
    const fee = feeRowOf.get(r.practitionerId);
    return {
      practitionerId: r.practitionerId,
      practitionerName: r.practitionerName,
      bySource: { ...r.bySource },
      grossCents: r.gross,
      givenCents: r.given,
      receivedCents: r.received,
      netCents: r.net,
      count: r.count,
      // Default B20: «Cargos cobrados» = a mano + MP de SUS cargos (desglose de `bySource`, no se suma).
      feesCollectedCents: fee ? feeCollectedCents(fee) : 0,
    };
  });

  return {
    scope: money.kind,
    lines,
    total: compareValues(current, previous),
    methods: methodBreakdown(visible),
    byPractitioner,
    series: moneySeries(visible, period),
    granularity: seriesGranularity(period),
    // C-REP+ (a): desglose de los cargos de la fila visible (`visibleId`): lo cobrado a mano ya está en «Cobrado en el
    // consultorio» (rama manual de Caja, C-AUS5), lo de MP en «Pagos online» y lo cubierto por la seña ya contó como
    // seña. Nunca se suma a `lines` ni a `total` (paridad C-REP2: Σ (a) = Caja = Ingresos). CF6a · C-RC1: con las filas
    // por profesional (`byPractitioner`) y el total = Σ filas.
    fees: projectedFees,
  };
}

/**
 * El bloque (a) en su propia transacción (lo que llaman la página y el Excel). `null` = el alcance no ve plata, sin
 * abrir transacción. Un error o un timeout devuelven `{ ok: false }` y la página muestra ese bloque roto, no un 500.
 */
export async function loadReportMoneyBlock(req: ReportMoneyRequest): Promise<ReportBlockResult<ReportMoneyBlock> | null> {
  if (req.scope.money.kind === "none") return null;
  // `money` no es `none` (chequeado arriba): `reportMoneyInTx` siempre devuelve el bloque.
  return runReportBlockTx(req.tenantId, "money", async (tx) => (await reportMoneyInTx(tx, req))!);
}
