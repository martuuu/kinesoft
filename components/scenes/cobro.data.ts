import type { PaymentMethod } from "@/lib/payment-method";
import type { OnlineChargeKindValue } from "@/lib/online-payments-copy";
import {
  DEMO_ABSENCE_FEE_CENTS,
  DEMO_DEPOSIT_CENTS,
  DEMO_PATIENTS,
  DEMO_SERVICES,
  type DemoPatientId,
  type DemoServiceId,
} from "@/lib/demo-data";

/**
 * GA WEB-1 · Escenas II · lo propio de las escenas de cobro, armado con el elenco y los montos únicos de
 * `lib/demo-data.ts` (D-GA-8: montos de ejemplo dentro de una escena decorativa, nunca una métrica). Plata en
 * centavos enteros (AGENTS §4); el texto lo arma `formatARS` en la escena.
 *
 * La historia sigue a la del turnero: Lucía pagó la seña al reservar y en el consultorio paga lo que falta.
 */

const byId = <T extends { id: string }>(list: readonly T[], id: string): T => {
  const found = list.find((x) => x.id === id);
  if (!found) throw new Error(`demo-data: no existe ${id}`);
  return found;
};
const fullName = (id: DemoPatientId) => {
  const p = byId(DEMO_PATIENTS, id);
  return `${p.firstName} ${p.lastName}`;
};
const service = (id: DemoServiceId) => byId(DEMO_SERVICES, id);

/** El turno que se cobra en «Registrar cobro». Lo que falta lo calcula `copagoRemainingCents` (la regla real). */
export const COBRO_TURNO = {
  patient: fullName("demo-pt-lucia"),
  service: service("demo-sv-primera").name,
  copagoCents: service("demo-sv-primera").priceCents,
  onlineDepositCents: DEMO_DEPOSIT_CENTS,
} as const;

/** Los medios que muestra el selector, en el orden del producto (`PAYMENT_METHODS`), y el que se elige. */
export const COBRO_METHODS = ["CASH", "TRANSFER", "CARD", "MERCADO_PAGO"] as const satisfies readonly PaymentMethod[];
export const COBRO_PICKED: (typeof COBRO_METHODS)[number] = "TRANSFER";

export type CobroOnlineRow =
  | { type: "charge"; kind: OnlineChargeKindValue; patient: string; detail: string; amountCents: number }
  | { type: "fee"; patient: string; detail: string; amountCents: number };

/**
 * «Cobros online»: la seña de Lucía, un turno pagado entero y el cargo por la ausencia de Iván (el ausente de la
 * agenda del hero), todavía sin cobrar. El día y la hora van escritos: son los turnos del jueves de la demo.
 */
export const COBROS_ONLINE_ROWS: readonly CobroOnlineRow[] = [
  {
    type: "charge",
    kind: "DEPOSIT",
    patient: fullName("demo-pt-lucia"),
    detail: `${service("demo-sv-primera").name} · jue 19, 10:30`,
    amountCents: DEMO_DEPOSIT_CENTS,
  },
  {
    type: "charge",
    kind: "FULL",
    patient: fullName("demo-pt-bruno"),
    detail: `${service("demo-sv-osteo").name} · jue 19, 12:00`,
    amountCents: service("demo-sv-osteo").priceCents,
  },
  { type: "fee", patient: fullName("demo-pt-ivan"), detail: "No vino al turno del jue 19, 08:30", amountCents: DEMO_ABSENCE_FEE_CENTS },
];
