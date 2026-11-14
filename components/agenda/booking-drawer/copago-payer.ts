/**
 * F2-U (12-nov) «Lo paga la obra social» / «Cobrar al paciente $X» en la UI: lo puro que comparten el modal de cobro
 * del drawer y de Recepción (`collect-modal.tsx`), el de /sala (`desk-pay-modal.tsx`), la fila Copago del drawer
 * (`billing-rows.tsx`) y Facturación del paciente (`facturacion-view.tsx`). Handoff H3 de F2-S
 * (`wip-20/f2-handoffs.md`): los hechos se arman desde la fila que cada superficie YA tiene y el selector es el de
 * `lib/booking-insurer-defer-logic.ts`, el mismo que usa el server, así lo que la pantalla ofrece y lo que la action
 * acepta no pueden divergir.
 *
 * Archivo aparte (y sin React) porque `billing-rows.tsx` viaja en el chunk del drawer y no puede importar
 * `collect-modal.tsx` de forma estática: ese módulo es un chunk diferido a propósito (T3d-1r, techo de /agenda).
 */
import type { PaymentStatus } from "@prisma/client";
import {
  COPAGO_PAYER_COPY,
  COPAGO_PAYER_FIX_HINT,
  COPAGO_PAYER_POLICY,
  copagoPayerBlock,
  copagoPayerOptionFor,
  type CopagoPayerBlock,
  type CopagoPayerCoverage,
  type CopagoPayerFacts,
} from "@/lib/booking-insurer-defer-logic";
import type { CopagoPayerInput } from "@/lib/booking-insurer-defer-types";
import { INSURER_AMOUNT_REQUIRED_ERROR } from "@/lib/bookings-types";
import { pathHintText } from "@/lib/path-hints";

/** Lo que la fila de la agenda / sala / Recepción (`BookingDTO`, o el `DrawerBooking` que la agenda le pasa) trae. */
export type AgendaPayerRow = {
  patientId: string | null;
  /** `BookingDTO.insurerKey`: id del catálogo, «particular», null (no la ve) o ausente (no se sabe). */
  insurerKey?: string | null;
  status: string;
  paymentStatus?: PaymentStatus | null;
  copagoCents: number;
  onlineDepositCents?: number | null;
  paidOnline?: boolean;
  programId?: string | null;
  sessionId?: string | null;
  pricedByPlan?: boolean;
};

/**
 * Cobertura según `insurerKey` (H3). El cable no trae el arancel (`feeCents: null`: se ofrece y el server decide con
 * el real) ni distingue el texto libre, que `listAgendaBookings` manda como «particular» (`lib/bookings.ts`, regla
 * segura del filtro): por eso en la agenda el texto libre no ve la opción, y está bien (P2 = a lo rechaza igual).
 */
export function coverageFromInsurerKey(row: Pick<AgendaPayerRow, "patientId" | "insurerKey">): CopagoPayerCoverage {
  if (!row.patientId) return { kind: "none" };
  const k = row.insurerKey;
  if (k == null) return { kind: "unknown" };
  if (k === "particular") return { kind: "particular" };
  return { kind: "insurer", feeCents: null };
}

const isPlanRow = (r: { programId?: string | null; sessionId?: string | null; pricedByPlan?: boolean | null }) =>
  !!r.programId || !!r.sessionId || r.pricedByPlan === true;

/**
 * Hechos de una fila de la agenda. `insurerPaid: false` porque la agenda no trae `insurerPaidAt` (H3): solo pesa para
 * pasar a la OS un turno que la OS ya pagó, y eso lo frena el server con su copy (`insurerPaid`).
 */
export function payerFactsFromAgendaRow(row: AgendaPayerRow): CopagoPayerFacts {
  return {
    status: row.status,
    paymentStatus: row.paymentStatus,
    effectiveCopagoCents: row.copagoCents,
    onlineDepositCents: row.onlineDepositCents ?? 0,
    paidOnline: row.paidOnline === true,
    plan: isPlanRow(row),
    insurerPaid: false,
    coverage: coverageFromInsurerKey(row),
  };
}

/** Lo que trae una fila de Facturación (`PatientBookingFull`) que importa acá. */
export type FacturacionPayerRow = {
  status: string;
  paymentStatus: PaymentStatus | null;
  copagoCents: number;
  onlineDepositCents?: number | null;
  programId?: string | null;
  sessionId?: string | null;
  pricedByPlan?: boolean | null;
  insurerPaidAt?: Date | string | null;
  obraSocial: string;
  osAmountCents: number;
};

/**
 * Hechos de una fila de Facturación (H3): la fila sí trae el arancel (`osAmountCents`) y si la OS ya pagó. «Particular»
 * (sin cobertura o la fila Particular: la columna los muestra igual) no se distingue de «sin cobertura»; da lo mismo,
 * los dos bloquean. Una OS con nombre libre llega con arancel 0 y cae en `noInsurerFee`: el motivo que se muestra es
 * cargar el arancel, que es donde se arregla igual (la lista de Obras sociales de Configuración).
 */
export function payerFactsFromFacturacion(b: FacturacionPayerRow): CopagoPayerFacts {
  const insured = b.obraSocial.trim() !== "" && b.obraSocial.toLowerCase() !== "particular";
  return {
    status: b.status,
    paymentStatus: b.paymentStatus,
    effectiveCopagoCents: b.copagoCents,
    onlineDepositCents: b.onlineDepositCents ?? 0,
    paidOnline: false,
    plan: isPlanRow(b),
    insurerPaid: !!b.insurerPaidAt,
    coverage: insured ? { kind: "insurer", feeCents: b.osAmountCents } : { kind: "particular" },
  };
}

/**
 * Qué pinta la UI:
 * - `insurer`: el chip «Obra social» en el modal de cobro;
 * - `patient`: «Cobrar al paciente» en la fila con copago $ 0;
 * - `blocked`: el turno debe, la cobertura es real, pero falta el arancel (P2 = a): se dice el motivo con el link a
 *   Obras sociales en vez de esconder la opción sin explicar por qué;
 * - null: no aplica (sin OS, Particular, plan, cobrado, seña…): no se muestra nada.
 */
export type CopagoPayerUi = { kind: "insurer" } | { kind: "patient" } | { kind: "blocked"; block: CopagoPayerFixBlock } | null;

/** Los bloqueos que se arreglan cargando la OS o su arancel (P2): los únicos que la UI explica con link. */
export type CopagoPayerFixBlock = Extract<CopagoPayerBlock, "freeText" | "noInsurerFee" | "noCoverage" | "particular">;
const FIX_BLOCKS: ReadonlySet<string> = new Set<CopagoPayerFixBlock>(["freeText", "noInsurerFee", "noCoverage", "particular"]);

export function isCopagoPayerFixBlock(code: string | null | undefined): code is CopagoPayerFixBlock {
  return code != null && FIX_BLOCKS.has(code);
}

export function copagoPayerUiFor(f: CopagoPayerFacts, can: boolean): CopagoPayerUi {
  const opt = copagoPayerOptionFor(f, can);
  if (opt) return { kind: opt };
  if (!can || !(f.effectiveCopagoCents > 0)) return null;
  // Solo freeText / noInsurerFee se muestran desde la fila: «Particular» o «sin cobertura» es el caso normal de un
  // paciente particular y ofrecerle «Obra social» con un aviso sería ruido en cada cobro. Si el server los devuelve
  // (la fila decía otra cosa), el modal los muestra igual con el link (`isCopagoPayerFixBlock`).
  const block = copagoPayerBlock("insurer", f);
  return block === "freeText" || block === "noInsurerFee" ? { kind: "blocked", block } : null;
}

/**
 * ¿La fila dice «Lo cubre la obra social»? Copago $ 0 con OS real, sin cobrar y suelto (el reverso aplicaría): es cierto
 * tanto si se pasó a la OS como si la OS tiene copago 0 por convenio (3A no los distingue, contra 1 de §3A). Es solo el
 * rótulo: no depende de quién mira.
 */
export function insurerCoversRow(f: CopagoPayerFacts): boolean {
  return f.coverage.kind === "insurer" && copagoPayerBlock("patient", f) == null;
}

/**
 * Gate de F2 cuando la superficie ya resolvió «¿el viewer cobra ESTA fila?» (Recepción `receptionCanCollect`, /sala
 * `canCollectRow`) en vez de tener las capabilities: con P1 = «collect» es el mismo gate; si Martin cambia P1 a
 * «manage», estas superficies (que no tienen `billing.manage` a mano) dejan de ofrecerlo y queda el drawer y
 * Facturación, que sí usan `canSetCopagoPayer` con las caps.
 */
export function payerGateFromCollect(canCollectThisRow: boolean): boolean {
  return COPAGO_PAYER_POLICY.gate === "collect" && canCollectThisRow;
}

/**
 * Los argumentos EXACTOS de `setBookingCopagoPayer` (H2): id, input, `expectedUpdatedAt` en ISO (la fila puede traer
 * Date, como Facturación) y la clave de la instancia del modal. Puro para que el test fije la firma.
 */
export function copagoPayerArgs(
  row: { id: string; updatedAt: string | Date },
  input: CopagoPayerInput,
  idempotencyKey: string
): [string, CopagoPayerInput, string, string] {
  return [row.id, input, new Date(row.updatedAt).toISOString(), idempotencyKey];
}

/**
 * UUID v4 por instancia del modal (AGENTS.md §4). Copia de `newIdempotencyKey` de `clinical-notes-ui.ts`: importarla
 * de ahí sumaría ese módulo al chunk de la agenda. `randomUUID` exige contexto seguro; fallback a `getRandomValues`.
 */
export function newCopagoPayerKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * La clave de UNA apertura del modal: la misma para todos los envíos de esa apertura (doble clic, reintento después de
 * un error de red: el server devuelve `replayed` y no escribe dos veces) y una nueva al abrirlo otra vez (`reset`, que
 * el modal llama cuando cambia el turno abierto o se cierra). Puro para fijarlo en el test sin montar React.
 */
export function createPayerKeySlot(gen: () => string = newCopagoPayerKey) {
  let cur: { id: string; key: string } | null = null;
  return {
    keyFor(id: string): string {
      if (!cur || cur.id !== id) cur = { id, key: gen() };
      return cur.key;
    },
    reset(): void {
      cur = null;
    },
  };
}

/**
 * El copy del bloqueo partido alrededor del lugar («Obras sociales de Configuración»), para pintar el lugar con
 * `PathHintLink` (CF5-B) sin duplicar el texto: `COPAGO_PAYER_COPY.blocks` lo trae como texto (`pathHintText`).
 * `after` arranca con el resto de la frase (el punto final). Sin el lugar en el texto, todo va en `before`.
 */
export function payerBlockParts(block: CopagoPayerFixBlock): { before: string; after: string; linked: boolean } {
  const text = COPAGO_PAYER_COPY.blocks[block];
  const where = pathHintText(COPAGO_PAYER_FIX_HINT);
  const i = text.lastIndexOf(where);
  if (i < 0) return { before: text, after: "", linked: false };
  return { before: text.slice(0, i), after: text.slice(i + where.length), linked: true };
}

/**
 * BC3 · 4B (C-4B, W1-REV-1): ¿la fila tiene la marca «A cargo de la OS» sin confirmar? Entonces «Confirmar» de la OS va
 * al modal con monto (`components/billing/insurer-confirm-modal.tsx`) y no al toggle viejo, que el server rechaza con
 * `INSURER_AMOUNT_REQUIRED_ERROR`. Facturación trae `copagoInsurerAt` (AUS-P); la agenda no (usa el fallback de abajo).
 */
export function insurerConfirmNeedsAmount(b: { copagoInsurerAt?: Date | string | null; insurerPaidAt?: Date | string | null }): boolean {
  return b.copagoInsurerAt != null && b.insurerPaidAt == null;
}

/** El toggle viejo de la OS rebotó porque el turno pide el monto (la fila no traía la marca): abrir el modal. */
export function isInsurerAmountRequiredError(error: string | null | undefined): boolean {
  return error === INSURER_AMOUNT_REQUIRED_ERROR;
}

/**
 * BC3 · 4B: ¿la fila Copago del drawer ofrece «Confirmar pago de la obra social»? Con el rótulo «Lo cubre la obra
 * social» (copago $ 0, OS real, suelto, sin cobrar) y el gate del server (`canConfirmInsurer` = `billing.manage`,
 * D-4B-5). La agenda no trae `insurerPaidAt`: si ya estaba confirmada, el modal lo dice (`alreadyConfirmed`).
 */
export function insurerConfirmOfferedOnRow(covers: boolean, canConfirm: boolean): boolean {
  return covers && canConfirm;
}
