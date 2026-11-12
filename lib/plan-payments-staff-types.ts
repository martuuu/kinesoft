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
 */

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
  /** Crédito del plan SIN aplicar (pagos del plan PAID − asignaciones vivas; E-2, derivado). */
  creditCents: number;
  /** Σ pagos del plan PAID (asignado + crédito). */
  paidCents: number;
  /** Σ pagos del plan AUTHORIZED: Mercado Pago lo está procesando. */
  inProcessCents: number;
  /**
   * El pago del plan vivo (ACTIVE o AUTHORIZED; M28 deja uno por plan). `url` solo para quien cobra (C-TP9: el token es
   * la llave de pago) y solo si está ACTIVE y no venció.
   */
  liveLink: { chargeId: string; status: "ACTIVE" | "AUTHORIZED"; amountCents: number; expiresAt: string; url: string | null } | null;
  /** Turnos con asignaciones vivas de los pagos del plan, en orden de fecha (también de otro profesional: P5). */
  allocations: PlanPaymentPanelAllocation[];
  /** P2/P6: el plan admite un link (ACTIVE o COMPLETED, sin archivar, con precio y responsable). El monto lo pone el server. */
  linkable: boolean;
};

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
