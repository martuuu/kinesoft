/**
 * [PP-STAFF3] Tipos y copy del pago del plan en el staff (C-PP-M5; plan §33 §5.5 W4 «STAFF3»): el modo de cobro del
 * plan, el panel «Pagos del plan» del detalle y el detalle de un pago del plan en Cobros. Client-safe y SIN imports de
 * runtime a propósito: lo bajan el chunk diferido de la card del plan, el editor del plan y /cobros, y arrastrar
 * `lib/portal-settings-logic.ts` (zod + autogestión del portal) o `lib/plan-payment-logic.ts` (copy de Mercado Pago +
 * lógica de asignación) a esos chunks costaba kB sin dar nada (molde de `lib/portal-windows-notice.ts`, INT W3).
 *
 * Los rótulos de los 3 modos son COPIA de `PLAN_PAYMENT_MODE_COPY` (Configuración › «Cobro de planes», STAFF1): el
 * test `[PP-STAFF3-U1]` fija que son iguales, así el profesional ve en el plan las mismas palabras que el Titular eligió
 * para el consultorio.
 *
 * CF6b (PSM-PAYR, P0-12): el panel suma la seña del plan (`deposit`) y los cargos pendientes (`feesOwedCents`). Solo
 * imports de TIPOS (0 bytes): el copy de la seña que pinta el server ya viene armado en `label`.
 */
import type { PlanDepositPaidVia, PlanDepositStatus, PlanDepositWaiveReason } from "@/lib/plan-deposit-types";

/** `TreatmentProgram.paymentMode` / `BookingPaymentPolicy.planPaymentMode` (M28: TEXT + CHECK). */
export type StaffPlanPaymentMode = "PER_BOOKING" | "TOTAL" | "BOTH";
export const STAFF_PLAN_PAYMENT_MODES = ["PER_BOOKING", "TOTAL", "BOTH"] as const satisfies readonly StaffPlanPaymentMode[];

/** Copia de `PLAN_PAYMENT_MODE_COPY` (lib/portal-settings-logic.ts); paridad en `[PP-STAFF3-U1]`. */
export const STAFF_PLAN_MODE_LABEL: Readonly<Record<StaffPlanPaymentMode, { label: string; hint: string }>> = {
  PER_BOOKING: {
    label: "Por turno",
    hint: "En el portal, el paciente paga cada turno del plan por separado, con «Pagar» en el turno.",
  },
  TOTAL: {
    label: "Total del plan",
    hint: "En el portal, el paciente paga lo que falta del plan de una vez, con «Pagar el plan». Lo pagado cubre los turnos del plan en orden de fecha.",
  },
  BOTH: {
    label: "Las dos",
    hint: "El paciente elige: pagar turno por turno o lo que falta del plan de una vez.",
  },
};

export const PLAN_MODE_COPY = {
  title: "Cobro desde el portal",
  intro:
    "Qué botones ve el paciente en el portal para pagar este plan. Desde el consultorio siempre podés mandar el link de pago del plan.",
  inheritLabel: "Como el consultorio",
  // Sin «›» (ratchet CF5-B3 de separadores de ruta): se nombra la tarjeta y la pestaña en texto.
  inheritHint: (clinic: StaffPlanPaymentMode) =>
    `Sigue lo que eligió el consultorio en «Cobro de planes» (Configuración, pestaña Cobros online). Hoy: ${STAFF_PLAN_MODE_LABEL[clinic].label}.`,
  inheritHintUnknown: "Sigue lo que eligió el consultorio en «Cobro de planes» (Configuración, pestaña Cobros online).",
  /** Línea del panel: «Por turno (como el consultorio)» o «Total del plan». */
  current: (own: StaffPlanPaymentMode | null, clinic: StaffPlanPaymentMode) =>
    own == null ? `${STAFF_PLAN_MODE_LABEL[clinic].label} (como el consultorio)` : STAFF_PLAN_MODE_LABEL[own].label,
  change: "Cambiar",
  drawerTitle: "Cobro del plan desde el portal",
  save: "Guardar",
  saved: "Listo: guardamos cómo se paga el plan",
  dirty: "Tenés un cambio sin guardar en la forma de cobro del plan. ¿Lo descartás?",
  /** Alta en dos pasos (ver `PlanEditorDrawer`): el plan quedó creado, el modo no. */
  createdWithoutMode: "El plan se creó, pero no pudimos guardar cómo se paga desde el portal: cambialo desde el plan.",
  invalid: "Elegí una forma de cobro.",
  archived: "Este plan está archivado.",
  notFound: "Plan no encontrado.",
} as const;

// ── Panel «Pagos del plan» (detalle del plan) ───────────────────────────────────────────────────────────────────────

export type PlanPaymentPanelAllocation = {
  bookingId: string;
  /** ISO. */
  scheduledFor: string;
  bookingStatus: string;
  /** Σ asignaciones VIVAS de pagos del plan a este turno. */
  cents: number;
  /** El turno quedó PAID (cubierto entero; con el plan o con el plan + otra plata). */
  covered: boolean;
  /**
   * C-PSM15: el rótulo lo arma el server («Pagado con el plan» / «Parte paga con el plan $ X», más «Turno cancelado»),
   * igual para la plata de un pago del plan y la de la seña (las dos son crédito del plan, C-PSM6). Opcional SOLO en el
   * tipo (fixtures de antes de CF6b): `getPlanPaymentPanel` lo manda siempre.
   */
  label?: string;
};

/**
 * CF6b (C-PSM3/4/5, P0-12): la seña del plan en el panel. La viva (PENDING o PAID) o, sin viva, la última perdonada
 * (`PlanMoney.deposit`, D-CF6-B17: una perdonada no se regenera). Las banderas `can*` dicen qué botón mostrar; la
 * decisión final la toma la action de PSM-DEP bajo los locks de C-PSM12 (la del panel puede quedar vieja).
 */
export type PlanPaymentPanelDeposit = {
  id: string;
  status: PlanDepositStatus;
  /** El monto de la fila (fijo desde el alta). */
  amountCents: number;
  paidVia: PlanDepositPaidVia | null;
  /** Lo que se pide = min(seña, falta pagar) si está PENDING (C-PSM3/5); 0 si no. */
  requestedCents: number;
  /** ISO: el `expectedUpdatedAt` de «Cobrar seña», «Anular cobro» y «Perdonar seña». */
  updatedAt: string;
  /** ISO; null si no se pagó. */
  paidAt: string | null;
  /** Medio del cobro a mano (`BookingPaymentMethod`, C-AS2); null por Mercado Pago o sin pagar. */
  paymentMethod: string | null;
  waiveReason: PlanDepositWaiveReason | null;
  /** Estado armado por el server (`PLAN_DEPOSIT_PANEL_COPY.status`). */
  label: string;
  /** «Cobrar seña»: quien cobra el plan, la seña PENDING y sin bloqueo (`collectBlocked` = null). */
  canCollect: boolean;
  /**
   * Por qué no se cobra a mano una seña PENDING (`planDepositCollectBlock`: pago del plan en proceso, o falta pagar menos
   * que la seña —D-INT-W1-1, default hasta que decida Martin—). null = se puede (o no está PENDING).
   */
  collectBlocked: string | null;
  /** «Anular cobro»: quien cobra el plan y la seña cobrada en el consultorio (si ya cubrió sesiones realizadas, rechaza la action). */
  canUncollect: boolean;
  /** «Perdonar seña» (C-PSM4, D-CF6-B11): el responsable del plan o el Titular, con la seña PENDING. */
  canWaive: boolean;
  /** «Link de la seña» (C-PSM5: el equipo lo genera siempre): quien cobra, plan cobrable, seña PENDING y ≥ $ 1 para pedir. */
  canLink: boolean;
};

/**
 * Resultado de `getPlanPaymentPanel`. `code: "no-access"` = quien no cobra ni edita el plan (p. ej. una Secretaría sin
 * cobros): el panel NO aparece. Hallazgo 160 (W4R-6): antes el panel lo detectaba comparando el texto del error, y un
 * cambio de copy lo volvía un error visible; ahora decide por el código.
 */
export type PlanPaymentPanelResult =
  | { ok: true; data: PlanPaymentPanelDTO }
  | { ok: false; error: string; code?: "no-access" };

export type PlanPaymentPanelDTO = {
  programId: string;
  /** Modo propio del plan (null = hereda), el del consultorio y el efectivo (`effectivePlanPaymentMode`). */
  mode: { own: StaffPlanPaymentMode | null; clinic: StaffPlanPaymentMode; effective: StaffPlanPaymentMode };
  /** `plans.manage` + full + `clinical.read` (el mismo gate que editar el plan): puede cambiar el modo. */
  canEditMode: boolean;
  /** `canCollectCopago` sobre el responsable (+ full si es `collectOwn`): link del plan, «Aplicar crédito», la URL. */
  canCollect: boolean;
  /**
   * ZB-13 (cierre Z de CF6b): puede «Aplicar la regla vigente» (C-PSM16): el responsable del plan o el Titular, el gate de
   * `applyPlanPolicyRuleInTx`. Opcional SOLO en el tipo (fixtures de antes de Z; sin él, la UI cae en `canEditMode`).
   */
  canApplyRule?: boolean;
  /** Crédito del plan SIN aplicar (pagos del plan PAID − asignaciones vivas; E-2, derivado). */
  creditCents: number;
  /** Σ pagos del plan PAID + la seña del plan PAID a mano (CF6b, W2-REV-4; asignado + crédito). La seña por MP ya es un pago. */
  paidCents: number;
  /** Σ pagos del plan AUTHORIZED: Mercado Pago lo está procesando. */
  inProcessCents: number;
  /**
   * El pago del plan vivo (ACTIVE o AUTHORIZED; M28 deja uno por plan). `url` solo para quien cobra (C-TP9: el token es
   * la llave de pago) y solo si está ACTIVE y no venció.
   */
  liveLink: {
    chargeId: string;
    status: "ACTIVE" | "AUTHORIZED";
    amountCents: number;
    expiresAt: string;
    url: string | null;
    /**
     * ZB-5 (cierre Z de CF6b): de qué es el link vivo (`concept` = «Seña del plan» → `deposit`; si no, el del plan).
     * Generar uno anula el del otro propósito: el panel lo avisa. Opcional SOLO en el tipo (fixtures de antes de Z).
     */
    purpose?: "deposit" | "plan";
  } | null;
  /** Turnos con asignaciones vivas de los pagos del plan, en orden de fecha (también de otro profesional: P5). */
  allocations: PlanPaymentPanelAllocation[];
  /** P2/P6: el plan admite un link (ACTIVE o COMPLETED, sin archivar, con precio y responsable). El monto lo pone el server. */
  linkable: boolean;
  /**
   * CF6b: la seña del plan (null = el plan nunca tuvo). Opcional SOLO en el tipo (fixtures de antes de CF6b):
   * `getPlanPaymentPanel` la manda siempre.
   */
  deposit?: PlanPaymentPanelDeposit | null;
  /** C-PSM9: Σ cargos PENDING de los turnos del plan (no son «Pagado»; «Debe del plan» = «Falta pagar» + esto). */
  feesOwedCents?: number;
  /**
   * CF6b (C-PSM16, PSM-PLAN-H2): la foto de la regla del plan (`TreatmentProgram.planRuleId`; null = el plan nació sin
   * regla). PSM-U-PLAN muestra «Aplicar la regla vigente» solo con null y `hasFee` de `getPlanPolicyForPlan`. Opcional SOLO
   * en el tipo (fixtures de antes de CF6b): `getPlanPaymentPanel` la manda siempre (+0, sale de la fila del plan que ya lee).
   */
  planRuleId?: string | null;
};

/**
 * CF6b · copy de la seña en el panel (defaults de PSM-PAYR; los literales de contrato vienen de `PLAN_DEPOSIT_COPY`:
 * «Seña del plan», «Seña pendiente»). Voseo, «Mercado Pago» completo, sin título del plan ni servicio (C-PSM13).
 */
export const PLAN_DEPOSIT_PANEL_COPY = {
  title: "Seña del plan",
  status: {
    pending: (requested: string, amount: string) => (requested === amount ? `Seña pendiente: ${amount}` : `Seña pendiente: se piden ${requested} de ${amount}`),
    pendingNothing: (amount: string) => `Seña pendiente de ${amount}: el plan ya está pago`,
    paidManual: (amount: string) => `Seña cobrada en el consultorio: ${amount}`,
    paidOnline: (amount: string) => `Seña pagada con Mercado Pago: ${amount}`,
    waived: {
      manual: (amount: string) => `Seña de ${amount} perdonada`,
      plan_closed: (amount: string) => `Seña de ${amount} perdonada al cerrar el plan`,
      refunded: (amount: string) => `Seña de ${amount} reintegrada por Mercado Pago`,
    },
  },
  collect: "Cobrar seña",
  uncollect: "Anular cobro",
  waive: "Perdonar seña",
  link: "Link de la seña",
  // ZB-20: la línea sale sin acción al lado; dice dónde se cobran.
  feesOwed: (amount: string) => `Cargos por ausencia pendientes: ${amount}. Se cobran desde el turno, en la agenda.`,
} as const;

export const PLAN_PAYMENTS_PANEL_COPY = {
  title: "Pagos del plan",
  agreed: "Pactado",
  paid: "Pagado",
  due: "Falta pagar",
  overpaid: "Saldo a favor",
  dueUnknown: "A confirmar",
  inProcess: (amount: string) => `${amount} en proceso en Mercado Pago`,
  loading: "Cargando los pagos del plan…",
  loadError: "No pudimos traer los pagos del plan. Probá de nuevo.",
  retry: "Reintentar",
  creditTitle: "Crédito del plan",
  creditHint:
    "Plata del pago del plan que todavía no cubre ningún turno. Se aplica sola cuando se agenda o se cobra un turno del plan; si hay turnos del plan por cobrar, aplicalo ahora.",
  applyCredit: "Aplicar crédito",
  applyingCredit: "Aplicando…",
  creditApplied: (covered: number) =>
    covered === 0 ? "No había turnos del plan para cubrir: el crédito sigue a favor del plan" : covered === 1 ? "Listo: el crédito cubrió 1 turno" : `Listo: el crédito cubrió ${covered} turnos`,
  link: "Link de pago del plan",
  linkHint: "Cobra lo que falta del plan. Lo pagado cubre los turnos del plan en orden de fecha, de cualquier profesional.",
  linkBusy: "Generando…",
  linkReused: "Ya había un link vivo por el mismo monto: es este.",
  linkNew: "Link de pago del plan listo.",
  liveLink: (amount: string, until: string) => `Link de pago vivo por ${amount} · vence ${until}`,
  liveLinkInFlight: (amount: string) => `Hay un pago del plan de ${amount} en proceso en Mercado Pago.`,
  liveLinkReplace:
    "Si lo que falta pagar cambió, al generar el link de nuevo se anula el anterior y se arma uno por el monto nuevo.",
  copy: "Copiar link",
  copied: "Link copiado",
  copyFailed: "No pudimos copiar el link",
  allocationsTitle: "Turnos cubiertos por el plan",
  allocationCovered: "Pagado con el plan",
  allocationPart: (amount: string) => `Parte paga con el plan ${amount}`,
  allocationDead: "Turno cancelado",
  noAllocations: "Todavía no hay turnos cubiertos por un pago del plan.",
} as const;

// ── Cobros: detalle de un pago del plan ─────────────────────────────────────────────────────────────────────────────

export type PlanChargeDetailAllocation = {
  /** ISO del turno. */
  scheduledFor: string;
  bookingStatus: string;
  practitionerName: string | null;
  cents: number;
  /** null = viva; si no, el motivo (`released` al cancelar el plan, `refunded` al reintegrar). */
  reversed: "released" | "refunded" | "other" | null;
};

export type PlanChargeDetailDTO = {
  chargeId: string;
  amountCents: number;
  /** Σ vivas de ESTE cobro. */
  assignedCents: number;
  /** Lo que de este cobro sigue sin cubrir turnos (amount − asignado vivo; 0 si no está PAID). */
  unassignedCents: number;
  allocations: PlanChargeDetailAllocation[];
};

export const PLAN_CHARGE_DETAIL_COPY = {
  open: "Ver turnos cubiertos",
  close: "Ocultar turnos cubiertos",
  loading: "Cargando…",
  error: "No pudimos traer los turnos cubiertos.",
  empty: "Este pago todavía no cubre ningún turno.",
  assigned: (amount: string) => `Cubre turnos por ${amount}`,
  unassigned: (amount: string) => `${amount} a favor del plan`,
  reversed: {
    released: "Liberado al cancelar el plan",
    refunded: "Revertido por el reintegro",
    other: "Revertido",
  },
} as const;
