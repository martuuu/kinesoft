/**
 * [PP-UI-PAY] Copy de la hoja «Pagar» (prototipo `sh-pagar-*` de `design_source/pp0/consultorio.html`). Va en su propio
 * módulo, sin imports, porque lo usa la isla de cliente (`pay-sheet.tsx`): si viviera en `payments-logic.ts` la isla se
 * llevaría `formatARS`, las fechas AR y `portal-paths` (presupuesto de la hoja ≤ 2 kB, brief de W4).
 */
export const PAY_SHEET_TEXT = {
  go: "Ir a Mercado Pago",
  later: "Ahora no",
  busy: "Abriendo Mercado Pago…",
  how: "Pagás en Mercado Pago, con tarjeta, dinero en cuenta o efectivo. Si no terminás, el link de pago sigue activo 24 h.",
  /** Leyenda del grupo de opciones (D-PP-18: modo «Ambos» = una hoja con las dos). */
  pick: "¿Qué querés pagar?",
} as const;
