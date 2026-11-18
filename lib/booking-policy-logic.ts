/**
 * BC3 · AUS-POL (W1) · `effectiveBookingPolicy`: EL resolver único de plazos, seña y multa por profesional con herencia del
 * consultorio (C-AUS1, decisión 33, D-AUS-13/14/22; ADR-048). Puro y client-safe: el SQL vive en
 * `lib/booking-policy-internal.ts` (1 sentencia para N profesionales) y le pasa las filas crudas a estas funciones; así la
 * regla de herencia se prueba en unit (`tests/unit/aus-pol-logic.test.ts`) y no hay una segunda copia en otro consumidor.
 *
 * Consumidores (W2/W3, por handoff): turnero y pasarela (`loadPublicChargeContext` / `loadPublicOnlinePayment`), portal
 * (cancelar, reprogramar, identidad, «Pagar»), link de gestión, diálogos del staff (C-AUS3), mails y aviso (C-AUS10),
 * Configuración / Mi agenda y Reportes (el plazo efectivo en SQL: `effectiveCancelMinMinutesSql` del internal).
 *
 * Por qué la seña hereda EN BLOQUE (D-AUS-14) y no campo por campo: un profesional en «FIXED $5.000» con el consultorio en
 * «PERCENT 30 %» mezclado campo a campo daría `chargeKind` de uno y monto del otro (o FIXED sin monto, que
 * `decideOnlineCharge` trata como `off` en silencio). El CHECK `PractitionerBookingPolicy_deposit_check` ya exige «todo o
 * nada» en la fila; acá se respeta igual.
 *
 * Por qué una versión del profesional APAGADA no cae a la del consultorio: §B (D) define «apagar = versión active=false;
 * volver a heredar = cerrar la del profesional». Si `active=false` heredara, un profesional no tendría forma de no cobrar
 * multa en un consultorio que sí la cobra.
 */
import { DEFAULT_PAYMENT_POLICY, type PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import { formatARS } from "@/lib/format";
import { windowDuration } from "@/lib/window-duration";
import type { AbsenceFeeRuleVersion } from "@/lib/absence-fee-logic";
import type { AbsenceFeeAmountKind } from "@/lib/practitioner-booking-policy-types";
import type { PlanFeeRule } from "@/lib/plan-policy-types";
import {
  type AbsenceRuleAt,
  type BookingPolicyNotice,
  type BookingPolicySet,
  type ClinicBookingPolicy,
  type EffectiveAbsenceFee,
  type EffectiveBookingPolicy,
} from "@/lib/booking-policy-types";

// ── Filas crudas (las arma el internal; acá solo se validan y se combinan) ──────────────────────────────────────────

/** Columnas de una versión de `AbsenceFeeRule` con prefijo `rule*` (NULL en todas = no hay versión que cubra el instante). */
export type RawRuleColumns = {
  ruleId: string | null;
  rulePractitionerId: string | null;
  ruleActive: boolean | null;
  ruleAmountKind: string | null;
  ruleFixedCents: number | null;
  rulePercentBps: number | null;
  ruleOnNoShow: boolean | null;
  ruleOnLateCancel: boolean | null;
  ruleChargeViaMp: boolean | null;
  ruleEffectiveFrom: Date | null;
  ruleEffectiveTo: Date | null;
};

/** Fila del consultorio: `Tenant` (plazos) + `BookingPaymentPolicy` (NULL si no hay fila) + su versión de la multa de hoy. */
export type RawClinicPolicyRow = RawRuleColumns & {
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  depositMode: string | null;
  depositKind: string | null;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
  useClinicAccount: boolean | null;
  cancellationNote: string | null;
};

/** Fila de un profesional: su override (NULL en todo si no tiene fila) + su PROPIA versión de la multa de hoy. */
export type RawPractitionerPolicyRow = RawRuleColumns & {
  practitionerId: string;
  cancelMinMinutes: number | null;
  rescheduleMinMinutes: number | null;
  depositMode: string | null;
  depositKind: string | null;
  depositFixedCents: number | null;
  depositPercentBps: number | null;
};

const DEPOSIT_MODES: ReadonlySet<string> = new Set(["OFF", "OPTIONAL", "REQUIRED"]);
const DEPOSIT_KINDS: ReadonlySet<string> = new Set(["COPAGO", "FIXED", "PERCENT"]);
// Literales de los CHECK de M18/M33 (sin importar los valores del módulo con zod de AUS-CFG: este archivo va al turnero).
const AMOUNT_KINDS: ReadonlySet<string> = new Set(["FIXED", "PERCENT"] satisfies AbsenceFeeAmountKind[]);

/**
 * Un valor fuera de la lista es imposible con los CHECK de M18/M33; si apareciera (base tocada a mano) se tira con ids y
 * sin datos: cobrar una seña o una multa con una forma inventada sería peor que un 500 visible.
 */
function corrupt(what: string): never {
  throw new Error(`[booking-policy] ${what}: valor fuera de los CHECK de la base`);
}

function ruleFromRaw(r: RawRuleColumns): AbsenceFeeRuleVersion | null {
  if (r.ruleId == null) return null;
  const amountKind = r.ruleAmountKind ?? "";
  if (!AMOUNT_KINDS.has(amountKind) || r.ruleEffectiveFrom == null) corrupt(`AbsenceFeeRule ${r.ruleId}`);
  return {
    id: r.ruleId,
    practitionerId: r.rulePractitionerId,
    active: r.ruleActive === true,
    amountKind: amountKind as AbsenceFeeAmountKind,
    fixedCents: r.ruleFixedCents,
    percentBps: r.rulePercentBps,
    onNoShow: r.ruleOnNoShow === true,
    onLateCancel: r.ruleOnLateCancel === true,
    chargeViaMp: r.ruleChargeViaMp === true,
    effectiveFrom: r.ruleEffectiveFrom,
    effectiveTo: r.ruleEffectiveTo,
  };
}

/** La versión que rige HOY, si está activa, para mostrar (fechas ISO). null = sin multa. */
function activeFee(v: AbsenceFeeRuleVersion | null, scope: EffectiveAbsenceFee["scope"]): EffectiveAbsenceFee | null {
  if (!v || !v.active) return null;
  return {
    ...v,
    effectiveFrom: v.effectiveFrom.toISOString(),
    effectiveTo: v.effectiveTo ? v.effectiveTo.toISOString() : null,
    scope,
  };
}

/** La política del consultorio desde su fila cruda. Sin `BookingPaymentPolicy` = `DEFAULT_PAYMENT_POLICY` (OFF). */
export function clinicBookingPolicy(row: RawClinicPolicyRow): ClinicBookingPolicy {
  let deposit: PaymentPolicyInput = DEFAULT_PAYMENT_POLICY;
  if (row.depositMode != null) {
    if (!DEPOSIT_MODES.has(row.depositMode) || !DEPOSIT_KINDS.has(row.depositKind ?? "")) corrupt("BookingPaymentPolicy");
    deposit = {
      mode: row.depositMode as PaymentPolicyInput["mode"],
      chargeKind: row.depositKind as PaymentPolicyInput["chargeKind"],
      fixedCents: row.depositFixedCents,
      percentBps: row.depositPercentBps,
      useClinicAccount: row.useClinicAccount === true,
      cancellationNote: row.cancellationNote,
    };
  }
  return {
    cancelMinMinutes: row.cancelMinMinutes,
    rescheduleMinMinutes: row.rescheduleMinMinutes,
    deposit,
    absenceFee: activeFee(ruleFromRaw(row), "clinic"),
  };
}

/**
 * `effectiveBookingPolicy` (C-AUS1): la política de UN profesional con la herencia del consultorio.
 *   - plazos: campo por campo (`own.x ?? clinic.x`);
 *   - seña: EN BLOQUE si `own.depositMode` no es NULL (cuenta y nota siempre del consultorio);
 *   - multa: la versión PROPIA que cubre hoy (activa o apagada) manda; sin versión propia, la del consultorio.
 * `own` null = el profesional no tiene fila de override NI versión propia de la multa.
 */
export function effectiveBookingPolicy(
  clinic: ClinicBookingPolicy,
  practitionerId: string,
  own: RawPractitionerPolicyRow | null
): EffectiveBookingPolicy {
  const cancelOwn = own?.cancelMinMinutes ?? null;
  const rescheduleOwn = own?.rescheduleMinMinutes ?? null;
  const depositOwn = own?.depositMode ?? null;
  let deposit = clinic.deposit;
  if (depositOwn != null) {
    if (!DEPOSIT_MODES.has(depositOwn) || !DEPOSIT_KINDS.has(own?.depositKind ?? "")) {
      corrupt(`PractitionerBookingPolicy ${practitionerId}`);
    }
    deposit = {
      mode: depositOwn as PaymentPolicyInput["mode"],
      chargeKind: own!.depositKind as PaymentPolicyInput["chargeKind"],
      fixedCents: own!.depositFixedCents,
      percentBps: own!.depositPercentBps,
      useClinicAccount: clinic.deposit.useClinicAccount,
      cancellationNote: clinic.deposit.cancellationNote,
    };
  }
  const ownRule = own ? ruleFromRaw(own) : null;
  return {
    practitionerId,
    cancelMinMinutes: cancelOwn ?? clinic.cancelMinMinutes,
    rescheduleMinMinutes: rescheduleOwn ?? clinic.rescheduleMinMinutes,
    deposit,
    absenceFee: ownRule ? activeFee(ownRule, "practitioner") : clinic.absenceFee,
    inherits: {
      cancel: cancelOwn == null,
      reschedule: rescheduleOwn == null,
      deposit: depositOwn == null,
      absenceFee: ownRule == null,
    },
  };
}

/** El set completo (consultorio + cada profesional pedido que es del consultorio) desde las filas de UNA sentencia. */
export function bookingPolicySetFromRows(
  clinicRow: RawClinicPolicyRow,
  practitionerRows: readonly RawPractitionerPolicyRow[]
): BookingPolicySet {
  const clinic = clinicBookingPolicy(clinicRow);
  const byPractitioner = new Map<string, EffectiveBookingPolicy>();
  for (const r of practitionerRows) byPractitioner.set(r.practitionerId, effectiveBookingPolicy(clinic, r.practitionerId, r));
  return { clinic, byPractitioner };
}

/** Las dos versiones de un cargo desde las filas crudas de `absenceRuleAtInTx`. */
export function absenceRuleAtFromRows(atRow: RawRuleColumns | null, nowRow: RawRuleColumns | null): AbsenceRuleAt {
  return { atVersion: atRow ? ruleFromRaw(atRow) : null, nowVersion: nowRow ? ruleFromRaw(nowRow) : null };
}

/**
 * Las versiones para `resolveAbsenceRule({ versions, practitionerId, bookingCreatedAt, now, kind })` de
 * `lib/absence-fee-logic.ts` (AUS-K), que es la ÚNICA regla de «rige o no» (activa al crear, activa hoy, motivo prendido
 * en las dos). Sin repetidos: si la de `createdAt` es también la de hoy va una vez.
 */
export function absenceRuleVersions(r: AbsenceRuleAt): AbsenceFeeRuleVersion[] {
  const out: AbsenceFeeRuleVersion[] = [];
  if (r.atVersion) out.push(r.atVersion);
  if (r.nowVersion && r.nowVersion.id !== r.atVersion?.id) out.push(r.nowVersion);
  return out;
}

// ── Consultas sobre la política efectiva (las usan los consumidores de W2 para no repetir la regla) ──────────────────

/** La seña efectiva para el turnero, o null si no cobra (= `readActivePolicy` de hoy: OFF corta las lecturas de cuenta). */
export function activeDepositPolicy(p: Pick<EffectiveBookingPolicy, "deposit">): PaymentPolicyInput | null {
  return p.deposit.mode === "OFF" ? null : p.deposit;
}

/**
 * ¿Algún profesional del set cobra seña online? (portal, identidad: «hay cobro» = algún modo efectivo ≠ OFF). Con
 * `practitionerIds` vacío mira solo el consultorio (= el comportamiento de antes de BC3).
 */
export function anyDepositCharges(set: BookingPolicySet): boolean {
  if (set.byPractitioner.size === 0) return set.clinic.deposit.mode !== "OFF";
  for (const p of set.byPractitioner.values()) if (p.deposit.mode !== "OFF") return true;
  return false;
}

// ── Aviso al paciente (C-AUS10): copy ÚNICO ─────────────────────────────────────────────────────────────────────────

/** «10 %», «12,5 %», «0,01 %» (bps = centésimos de punto). Sin `toLocaleString`: no depende del locale del host. */
export function percentLabel(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole},${frac} %` : `${whole} %`;
}

/** «hasta 24 h antes» / «hasta el horario del turno» (plazo 0). */
function untilPhrase(minutes: number): string {
  return minutes === 0 ? "hasta el horario del turno" : `hasta ${windowDuration(minutes)} antes`;
}

/** «cancelás con menos de 24 h de anticipación» / «cancelás después del horario del turno» (plazo 0). */
function lateCancelPhrase(minutes: number): string {
  return minutes === 0
    ? "cancelás después del horario del turno"
    : `cancelás con menos de ${windowDuration(minutes)} de anticipación`;
}

function windowsLine(cancel: number | null, reschedule: number | null): string {
  if (cancel != null && reschedule != null) {
    return cancel === reschedule
      ? `Podés cancelar o cambiar el día y horario desde la app ${untilPhrase(cancel)}.`
      : `Podés cancelar desde la app ${untilPhrase(cancel)} y cambiar el día y horario ${untilPhrase(reschedule)}.`;
  }
  if (cancel != null) return `Podés cancelar desde la app ${untilPhrase(cancel)}.`;
  if (reschedule != null) return `Podés cambiar el día y horario desde la app ${untilPhrase(reschedule)}.`;
  return "Para cancelar o cambiar el turno, escribile al consultorio.";
}

/** «no venís» / «no venís o cancelás con menos de 24 h de anticipación» (sin plazo no hay tardía: D-AUS-6). */
function conditionClause(noShow: boolean, lateMinutes: number | null): string | null {
  const late = lateMinutes != null ? lateCancelPhrase(lateMinutes) : null;
  if (noShow && late) return `no venís o ${late}`;
  if (noShow) return "no venís";
  return late;
}

/**
 * El aviso de la política DEL PROFESIONAL (C-AUS10) para el turnero, la confirmación (pantalla y mail), el detalle del turno
 * y el link de gestión. Nunca menciona servicio, profesional ni diagnóstico (C-AUS8): solo plazos, seña y multa.
 *
 * `feeQuoteCents`: la multa PERCENT en pesos cuando el precio es público (§H-8: lo calcula quien llama con
 * `lib/absence-fee-logic.ts`, la ÚNICA cuenta del monto). Sin él, «X % del precio de la sesión».
 */
export function bookingPolicyNotice(
  p: Pick<EffectiveBookingPolicy, "cancelMinMinutes" | "rescheduleMinMinutes" | "deposit" | "absenceFee">,
  opts: { feeQuoteCents?: number | null } = {}
): BookingPolicyNotice {
  const lines = [windowsLine(p.cancelMinMinutes, p.rescheduleMinMinutes)];
  const deposit = p.deposit.mode !== "OFF";
  // COPAGO = el pago completo (FULL): «lo que pagaste», no «la seña» (D-AUS-10: lo pagado de antemano incluye FULL).
  const full = p.deposit.chargeKind === "COPAGO";
  if (deposit) {
    const cond = conditionClause(true, p.cancelMinMinutes)!;
    lines.push(
      p.deposit.mode === "OPTIONAL"
        ? `Si ${full ? "pagaste online" : "pagaste la seña"} y ${cond}, ${full ? "perdés lo que pagaste" : "la perdés"}.`
        : `Si ${cond}, perdés ${full ? "lo que pagaste" : "la seña"}.`
    );
  }
  const fee = p.absenceFee;
  if (fee) {
    const cond = conditionClause(fee.onNoShow, fee.onLateCancel ? p.cancelMinMinutes : null);
    if (cond) {
      const amount =
        fee.amountKind === "FIXED"
          ? formatARS(fee.fixedCents)
          : opts.feeQuoteCents != null && opts.feeQuoteCents >= 100
            ? formatARS(opts.feeQuoteCents)
            : null;
      const what = amount ? `un cargo de ${amount}` : `un cargo del ${percentLabel(fee.percentBps ?? 0)} del precio de la sesión`;
      lines.push(`Si ${cond}, se cobra ${what}.`);
      // Decisión 31 (la mayor): lo pagado se pierde entero y, si el cargo es mayor, se cobra solo la diferencia.
      // ZB-2: «la perdés» + «se descuenta» se leía como si se sumaran; la seña es PARTE del cargo (C-AUS2).
      if (deposit) lines.push(`Ese cargo incluye ${full ? "lo que pagaste" : "la seña"}: no se suman.`);
    }
  }
  return { lines };
}

// ── Aviso de un turno de PLAN (CF6b, C-PSM13) ───────────────────────────────────────────────────────────────────────

/**
 * «avisás con menos de 24 h» / «avisás después del horario del turno» (plazo 0). En un turno de plan el paciente no
 * cancela desde la app (C-AUS4 sigue): avisa al consultorio, y el plazo que cuenta es el efectivo del profesional del turno
 * (C-AUS3 / E13), el mismo que decide «tarde» en el cierre.
 */
function planLatePhrase(minutes: number): string {
  return minutes === 0 ? "avisás después del horario del turno" : `avisás con menos de ${windowDuration(minutes)}`;
}

/**
 * El aviso de política de un turno de PLAN (C-PSM13, literal): «Si no venís o avisás con menos de 24 h, se cobra un cargo
 * de $X, que se suma a lo que debés del plan.». Es el de la FOTO del plan (`TreatmentProgram.planRuleId`, D-CF6-B8) y
 * REEMPLAZA a `bookingPolicyNotice` en ese turno: nunca la seña ni la multa por turno, ni los plazos de autogestión (el
 * paciente no cancela turnos de plan desde la app). Sin foto o sin multa → sin líneas (el caller no muestra el aviso).
 * Sin plazo efectivo no hay tardía (D-AUS-6): con solo «tardía» prendida y sin plazo, tampoco hay línea.
 *
 * `feeQuoteCents`: la multa PERCENT en pesos cuando quien llama la pudo calcular (`planFeeAmountCents` de
 * `lib/plan-policy-logic.ts`, la ÚNICA cuenta del monto). Sin él, «un cargo del X % del precio de la sesión». Sin PHI.
 */
export function planPolicyNotice(
  rule: Pick<PlanFeeRule, "feeKind" | "feeFixedCents" | "feePercentBps" | "feeOnNoShow" | "feeOnLateCancel"> | null,
  cancelMinMinutes: number | null,
  opts: { feeQuoteCents?: number | null } = {}
): BookingPolicyNotice {
  if (!rule || rule.feeKind === "NONE") return { lines: [] };
  const late = rule.feeOnLateCancel && cancelMinMinutes != null ? planLatePhrase(cancelMinMinutes) : null;
  const cond = rule.feeOnNoShow && late ? `no venís o ${late}` : rule.feeOnNoShow ? "no venís" : late;
  if (!cond) return { lines: [] };
  const amount =
    rule.feeKind === "FIXED"
      ? rule.feeFixedCents != null && rule.feeFixedCents >= 100
        ? formatARS(rule.feeFixedCents)
        : null
      : opts.feeQuoteCents != null && opts.feeQuoteCents >= 100
        ? formatARS(opts.feeQuoteCents)
        : null;
  if (rule.feeKind === "FIXED" && !amount) return { lines: [] };
  const what = amount ? `un cargo de ${amount}` : `un cargo del ${percentLabel(rule.feePercentBps ?? 0)} del precio de la sesión`;
  return { lines: [`Si ${cond}, se cobra ${what}, que se suma a lo que debés del plan.`] };
}
