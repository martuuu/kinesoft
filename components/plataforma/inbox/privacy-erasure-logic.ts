/**
 * CF6c · SUP-UI (W3a) · lógica pura de la tarjeta «Supresión de datos» del ticket (C-SUP11; ADR-054, Ley 25.326 art. 16).
 *
 * PURO: sin React, sin actions y sin `zod`. De `lib/patient-erasure-types.ts` y `lib/platform-privacy-types.ts` importa
 * SOLO tipos (`import type`): el primero arrastra `zod` y la tarjeta vive en el first load de `/plataforma/mensajes/[id]`.
 * Por eso los textos de los códigos de C-SUP3 y el copy de C-SUP1 se re-declaran acá; `tests/unit/cf6-sup-ui-logic.test.ts`
 * afirma que cubren los 17 códigos y que el copy literal de C-SUP1 no divergió del de `ERASURE_COPY`.
 *
 * Lo usan la tarjeta (`privacy-erasure-card.tsx`) y el loader del server (`app/(platform)/plataforma/mensajes/[id]/page.tsx`,
 * que serializa las fechas con `toPrivacyCardData` antes de pasarlas al cliente, como `TicketDetail` con sus ISO).
 *
 * PHI (C-SUP8 / C-SUP11): nada de acá recibe ni arma nombre, DNI, teléfono ni domicilio del paciente. Del alcance, solo
 * consultorio, veredicto, códigos y conteos; de la cuenta, su email (SUP-PLAT-D3), que la tarjeta muestra solo como la
 * casilla a la que va el link y que nunca precarga en «Suprimir».
 */
import { toARDateKey } from "@/lib/datetime-ar";
import { formatDateAR } from "@/lib/format";
import { normalizeEmail } from "@/lib/email-match";
import type {
  ErasureCloseReason,
  ErasureReason,
  ErasureRefusal,
  ErasureResult,
  PublicErasureScope,
} from "@/lib/patient-erasure-types";
import type {
  PrivacyErasureRequestView,
  PrivacyErasureView,
  PrivacyExecuteCode,
  PrivacyExecuteFailureExtra,
} from "@/lib/platform-privacy-types";

// ─── Serialización server → cliente ─────────────────────────────────────────────────────────────────────────────────

/** `Date` → ISO (`string`), el resto igual: lo que cruza de un server component a la tarjeta. */
type Iso<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };

export type PrivacyCardRequest = Iso<PrivacyErasureRequestView>;
export type PrivacyCardData = Omit<PrivacyErasureView, "threadCreatedAt" | "request"> & {
  threadCreatedAt: string;
  request: PrivacyCardRequest | null;
};

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** El DTO de `getPrivacyErasure` con las fechas en ISO (las props de un client component, como `TicketDetail`). */
export function toPrivacyCardData(v: PrivacyErasureView): PrivacyCardData {
  const r = v.request;
  return {
    ...v,
    threadCreatedAt: v.threadCreatedAt.toISOString(),
    request: r
      ? {
          ...r,
          createdAt: r.createdAt.toISOString(),
          confirmSentAt: iso(r.confirmSentAt),
          confirmExpiresAt: iso(r.confirmExpiresAt),
          confirmedAt: iso(r.confirmedAt),
          executedAt: iso(r.executedAt),
          closedAt: iso(r.closedAt),
        }
      : null,
  };
}

// ─── Etapa de la tarjeta ────────────────────────────────────────────────────────────────────────────────────────────

/** Qué muestra la tarjeta: sin pedido, cada estado del pedido (M39) tal cual. */
export type PrivacyCardStage = "none" | "open" | "awaiting" | "confirmed" | "executed" | "closed";

export function privacyCardStage(d: Pick<PrivacyCardData, "request">): PrivacyCardStage {
  switch (d.request?.status) {
    case undefined:
      return "none";
    case "OPEN":
      return "open";
    case "AWAITING":
      return "awaiting";
    case "CONFIRMED":
      return "confirmed";
    case "EXECUTED":
      return "executed";
    case "CLOSED":
      return "closed";
  }
}

export const STAGE_LABEL: Record<PrivacyCardStage, string> = {
  none: "Sin pedido",
  open: "Abierto",
  awaiting: "Esperando confirmación",
  confirmed: "Confirmado",
  executed: "Ejecutado",
  closed: "Cerrado",
};

/** Vivo = se puede ver el alcance y cerrar (los estados de los únicos parciales de M39). */
export function isLiveStage(s: PrivacyCardStage): boolean {
  return s === "open" || s === "awaiting" || s === "confirmed";
}

// ─── Plazo legal: 5 días hábiles desde que entró el pedido (C-SUP11) ────────────────────────────────────────────────

export const LEGAL_BUSINESS_DAYS = 5;

const pad = (n: number) => String(n).padStart(2, "0");
const keyOfUtc = (t: Date) => `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
function utcOfKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
const isWeekend = (t: Date) => t.getUTCDay() === 0 || t.getUTCDay() === 6;

/**
 * El día AR («YYYY-MM-DD») que cae `n` días hábiles (lunes a viernes) DESPUÉS del día AR de `from`. El día en que entró no
 * cuenta (un pedido del lunes vence el lunes siguiente; uno del sábado, el viernes). Toda la aritmética es en UTC puro
 * sobre el día AR (molde `arIsoWeekKey`), sin el TZ del proceso: el pedido que entra el viernes a las 22:00 AR (sábado
 * 01:00 UTC) es del VIERNES. No descuenta feriados (el repo no tiene un calendario): el plazo que muestra es igual o MÁS
 * corto que el legal, nunca más largo.
 */
export function addBusinessDaysAR(from: Date | string, n: number): string {
  const t = utcOfKey(toARDateKey(from));
  let left = n;
  while (left > 0) {
    t.setUTCDate(t.getUTCDate() + 1);
    if (!isWeekend(t)) left--;
  }
  return keyOfUtc(t);
}

/** Días hábiles desde el día AR `fromKey` (exclusivo) hasta `toKey` (inclusivo); 0 si `toKey <= fromKey`. */
export function businessDaysBetween(fromKey: string, toKey: string): number {
  if (toKey <= fromKey) return 0;
  const t = utcOfKey(fromKey);
  let n = 0;
  while (keyOfUtc(t) < toKey) {
    t.setUTCDate(t.getUTCDate() + 1);
    if (!isWeekend(t)) n++;
  }
  return n;
}

export type LegalDeadline = { dueKey: string; daysLeft: number; overdue: boolean; dueToday: boolean };

export function erasureLegalDeadline(createdAt: Date | string, now: Date): LegalDeadline {
  const dueKey = addBusinessDaysAR(createdAt, LEGAL_BUSINESS_DAYS);
  const today = toARDateKey(now);
  return { dueKey, daysLeft: businessDaysBetween(today, dueKey), overdue: today > dueKey, dueToday: today === dueKey };
}

/** «mié 25 nov» de un día AR (mediodía AR: ningún TZ lo corre de día). */
export function dayLabel(key: string): string {
  return formatDateAR(new Date(`${key}T12:00:00-03:00`), "weekdayDayMonth");
}

export function legalDeadlineText(d: LegalDeadline): string {
  const due = dayLabel(d.dueKey);
  if (d.overdue) return `El plazo legal venció el ${due}.`;
  if (d.dueToday) return `El plazo legal vence hoy (${due}).`;
  return `Plazo legal: hasta el ${due} (quedan ${d.daysLeft} ${d.daysLeft === 1 ? "día hábil" : "días hábiles"}).`;
}

export const LEGAL_DEADLINE_HINT =
  "5 días hábiles desde que entró el pedido (Ley 25.326, art. 16). No descuenta feriados: si hay uno en el medio, el plazo real es más largo.";

// ─── Confirmación del titular (C-SUP2 `EMAIL_LINK`) ─────────────────────────────────────────────────────────────────

/** Espejo de `ERASURE_CONFIRM_MAX_SENDS` (C-SUP2: reenvío máximo 3; el test afirma que no divergió). */
export const CONFIRM_MAX_SENDS = 3;

export type ConfirmState = { sentLabel: string | null; expiresLabel: string | null; expired: boolean; sendsLeft: number };

export function confirmState(
  r: Pick<PrivacyCardRequest, "confirmSentAt" | "confirmExpiresAt" | "confirmSends">,
  now: Date
): ConfirmState {
  return {
    sentLabel: r.confirmSentAt ? formatDateAR(r.confirmSentAt, "compact") : null,
    expiresLabel: r.confirmExpiresAt ? formatDateAR(r.confirmExpiresAt, "compact") : null,
    expired: r.confirmExpiresAt !== null && new Date(r.confirmExpiresAt).getTime() <= now.getTime(),
    sendsLeft: Math.max(0, CONFIRM_MAX_SENDS - r.confirmSends),
  };
}

/** «Enviado el… vence el…» (C-SUP11 2) y los reenvíos que quedan. */
export function confirmStatusText(s: ConfirmState): string {
  const sent = s.sentLabel && s.expiresLabel ? `Enviado el ${s.sentLabel}, ${s.expired ? "venció" : "vence"} el ${s.expiresLabel}.` : "";
  const left =
    s.sendsLeft === 0
      ? "No quedan reenvíos."
      : `${s.sendsLeft === 1 ? "Queda 1 reenvío" : `Quedan ${s.sendsLeft} reenvíos`} (máximo ${CONFIRM_MAX_SENDS} envíos).`;
  return [sent, left].filter(Boolean).join(" ");
}

/**
 * Cómo se confirmó la identidad. W2-REV-1: un pedido abierto desde Plataforma puede quedar CONFIRMED / `PORTAL_SESSION`
 * (el titular hizo «Eliminar mi cuenta» con la casilla de supresión mientras el pedido esperaba): el origen sale de
 * `identityVia`, nunca solo de `fromPortal` (`openedByUserId`).
 */
export function identityText(r: Pick<PrivacyCardRequest, "identityVia" | "fromPortal">): string | null {
  if (r.identityVia === "EMAIL_LINK") return "El titular confirmó desde el link que le mandamos a la casilla de la cuenta.";
  if (r.identityVia === "PORTAL_SESSION") {
    return r.fromPortal
      ? "Lo pidió el titular desde su sesión del portal («Eliminar mi cuenta»): la sesión es la confirmación."
      : "Lo abrió Plataforma y el titular lo confirmó desde su sesión del portal («Eliminar mi cuenta»).";
  }
  return null;
}

// ─── Alcance (C-SUP11 «Ver alcance»; códigos de C-SUP3 en texto llano) ──────────────────────────────────────────────

export const VERDICT_LABEL = { ERASE: "Se borra", RETAIN: "Se conserva" } as const;

/** Texto llano por código de C-SUP3 (sin datos del paciente). TERMS_PENDING explica el flag de C-SUP12. */
export const REASON_TEXT: Record<ErasureReason, string> = {
  // CF6c ZB-10 (W3-REV-6): en la misma fila «ficha» es el paciente (veredicto); los motivos dicen «fichas clínicas»
  // y «documentos» (= «Documentos» del portal) para no mezclar los dos sentidos.
  CLINICAL_NOTE: "Tiene fichas clínicas",
  DOCUMENT: "Tiene documentos compartidos con el paciente",
  SUMMARY: "Tiene un diagnóstico cargado",
  GRANT: "Su historia clínica se compartió con otro profesional",
  PROGRAM: "Tiene un plan de tratamiento",
  EVA: "Tiene registros de dolor (EVA)",
  FILE: "Tiene archivos en la historia clínica",
  CASE: "Tiene un caso clínico",
  LEGACY_TEXT: "Tiene notas o diagnóstico en los datos del paciente",
  EXERCISE_SHARE: "Tiene ejercicios compartidos",
  ATTENDED: "Tiene turnos atendidos o pasados sin cerrar",
  CHARGE: "Tiene cobros online",
  FEE: "Tiene cargos por ausencia",
  PAYMENT: "Tiene pagos registrados",
  BOOKING_PAID: "Tiene turnos cobrados",
  INSURER: "Tiene turnos facturados a la obra social",
  TERMS_PENDING: "No tiene historia clínica ni cobros, pero el borrado de fichas todavía no está habilitado",
};

/** El motivo genérico de la categoría (el del mail de C-SUP7): historia clínica / registros de cobro / flag. */
export const REASON_KIND_TEXT = {
  HC: "Historia clínica (Ley 26.529)",
  MONEY: "Registros de cobro",
  FLAG: "Borrado de fichas no habilitado",
} as const;

const MONEY: readonly ErasureReason[] = ["CHARGE", "FEE", "PAYMENT", "BOOKING_PAID", "INSURER"];
export function reasonKind(r: ErasureReason): keyof typeof REASON_KIND_TEXT {
  return r === "TERMS_PENDING" ? "FLAG" : MONEY.includes(r) ? "MONEY" : "HC";
}

export type ScopeRow = {
  key: string;
  tenantName: string;
  verdict: "ERASE" | "RETAIN";
  verdictLabel: string;
  kinds: string[];
  reasons: string[];
  bookings: number;
  futureBookings: number;
};

export function scopeRows(scope: Pick<PublicErasureScope, "records">): ScopeRow[] {
  return scope.records.map((r, i) => {
    const kinds = [...new Set(r.reasons.map(reasonKind))].map((k) => REASON_KIND_TEXT[k]);
    return {
      key: `${r.tenantId}:${i}`,
      tenantName: r.tenantName,
      verdict: r.verdict,
      verdictLabel: VERDICT_LABEL[r.verdict],
      kinds,
      reasons: r.reasons.map((c) => REASON_TEXT[c]),
      bookings: r.bookings,
      futureBookings: r.futureBookings,
    };
  });
}

export function scopeTotals(scope: Pick<PublicErasureScope, "records">): { erase: number; retain: number; freed: number } {
  let erase = 0;
  let retain = 0;
  let freed = 0;
  for (const r of scope.records) {
    if (r.verdict === "ERASE") {
      erase++;
      freed += r.futureBookings;
    } else retain++;
  }
  return { erase, retain, freed };
}

/** C-SUP12 apagado: qué se suprime hoy (la vista previa lo dice arriba de la tabla). */
export const RECORDS_OFF_NOTE =
  "Por ahora se suprime solo la cuenta del portal: el borrado de fichas todavía no está habilitado y todas las fichas se conservan (se desvinculan del portal).";

// ─── C-SUP1 (copy literal; el test afirma que es el de `ERASURE_COPY`) ──────────────────────────────────────────────

export const STAFF_ACCOUNT_COPY = "Esta cuenta también es del equipo de un consultorio: no se suprime por esta vía.";

export function refusalText(r: ErasureRefusal): string {
  return r === "not_found" ? "No encontramos esa cuenta." : STAFF_ACCOUNT_COPY;
}

/** W1-REV-9 / SUP-PLAT-H3: solo después de un intento fallido (`archivedNote`). */
export const ARCHIVED_AWAITING_COPY = "La cuenta ya quedó archivada; probá de nuevo.";

/**
 * CF6c ZB-11 (W3-REV-9): el estado de la cuenta archivada sin intento previo (p. ej. después de «Archivar cuenta» de
 * Usuarios): «probá de nuevo» no tenía sentido ahí.
 */
export const ARCHIVED_BY_PLATFORM_COPY = "La cuenta ya está archivada (sin acceso al portal): falta suprimirla.";

/** C-SUP4 paso 7 (literal). */
export const SCOPE_CHANGED_COPY = "El alcance cambió desde la vista previa: revisalo de nuevo.";

// ─── Cierre ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const CLOSE_REASON_LABEL: Record<ErasureCloseReason, string> = {
  not_confirmed: "El titular no confirmó",
  expired: "Venció sin confirmar",
  staff_account: "Es una cuenta del equipo de un consultorio",
  withdrawn: "El titular lo retiró",
  duplicate: "Duplicado de otro pedido",
  account_restored: "La cuenta se restauró",
};

/** Los motivos del CHECK que tienen sentido a mano (los otros los pone el sistema). */
export const MANUAL_CLOSE_REASONS = ["withdrawn", "duplicate", "not_confirmed"] as const satisfies readonly ErasureCloseReason[];

/**
 * CF6c ZB-7 (W3-REV-3): en CONFIRMED el titular ya confirmó: «El titular no confirmó» no se ofrece.
 */
export function manualCloseReasons(stage: PrivacyCardStage): readonly ErasureCloseReason[] {
  return stage === "confirmed" ? ["withdrawn", "duplicate"] : MANUAL_CLOSE_REASONS;
}

/** ZB-7: cerrar un CONFIRMED con la cuenta archivada no la restaura: el confirm lo dice. */
export const CLOSE_ARCHIVED_NOTE =
  "La cuenta sigue archivada: si el titular se arrepintió, restaurala desde Usuarios, en Plataforma.";

// ─── «Suprimir»: email tipeado + `useConfirm` antes de ejecutar ─────────────────────────────────────────────────────

/** Mismo criterio que `confirmEmailMatches` del server (`trim` + minúsculas); vacío nunca coincide. */
export function typedEmailMatches(typed: string, accountEmail: string): boolean {
  const t = normalizeEmail(typed);
  return t !== "" && t === normalizeEmail(accountEmail);
}

export const TYPED_EMAIL_REQUIRED = "Para confirmar, escribí exactamente el email de la cuenta.";

/**
 * C-SUP11 4 / C-SUP1 (d): «Suprimir» se ofrece SOLO con el pedido CONFIRMED, la cuenta presente y sin rechazo (no es del
 * equipo) y la vista previa cargada sin rechazo (su `scopeHash` es el `expectedScopeHash`).
 */
export function canOfferSuppress(p: {
  stage: PrivacyCardStage;
  account: { refusal: ErasureRefusal | null } | null;
  scope: { refusal: ErasureRefusal | null } | null;
}): boolean {
  return p.stage === "confirmed" && !!p.account && !p.account.refusal && !!p.scope && !p.scope.refusal;
}

export type ConfirmAsk = { title: string; message: string; confirmLabel: string; cancelLabel: string; tone: "danger" };

export function suppressConfirmAsk(t: { erase: number; retain: number }, eraseRecords: boolean): ConfirmAsk {
  // CF6c ZB-8 (W3-REV-4): plurales y el caso 0 («Las 0 fichas…», «Las 1 fichas…»).
  const total = t.erase + t.retain;
  const fichas = eraseRecords
    ? `${t.erase === 1 ? "Se borra 1 ficha" : `Se borran ${t.erase} fichas`} y ${t.retain === 1 ? "se conserva 1" : `se conservan ${t.retain}`}.`
    : total === 0
      ? "La cuenta no tiene fichas en ningún consultorio."
      : total === 1
        ? "La ficha se conserva y se desvincula del portal."
        : `Las ${total} fichas se conservan y se desvinculan del portal.`;
  return {
    title: "¿Suprimir los datos del titular?",
    message: `Se borra la cuenta del portal y su acceso. ${fichas} No se puede deshacer.`,
    confirmLabel: "Suprimir",
    cancelLabel: "Volver",
    tone: "danger",
  };
}

export type SuppressOutcome<R> = { kind: "blocked"; error: string } | { kind: "cancelled" } | { kind: "done"; result: R };

/**
 * El orden de «Suprimir» (C-SUP11 4): el email tipeado es obligatorio y tiene que ser el de la cuenta; después
 * `useConfirm`; recién con el «Suprimir» del diálogo corre la action (por `usePlatformAction`, que maneja la
 * re-verificación del riesgo high). Puro sobre sus dependencias: lo testea `[CF6-SUP-UIL*]` sin DOM.
 */
export async function runSuppress<R>(deps: {
  typedEmail: string;
  accountEmail: string;
  ask: ConfirmAsk;
  confirm: (o: ConfirmAsk) => Promise<boolean>;
  /** CF6c ZB-6 (W3-REV-2): corre recién con el «Suprimir» del diálogo (el «Suprimiendo…» no sale con el diálogo abierto). */
  onConfirmed?: () => void;
  execute: () => Promise<R>;
}): Promise<SuppressOutcome<R>> {
  if (!typedEmailMatches(deps.typedEmail, deps.accountEmail)) return { kind: "blocked", error: TYPED_EMAIL_REQUIRED };
  if (!(await deps.confirm(deps.ask))) return { kind: "cancelled" };
  deps.onConfirmed?.();
  return { kind: "done", result: await deps.execute() };
}

export type ExecuteFailureView = {
  message: string;
  /** W1-REV-9: el intento archivó la cuenta (o ya lo estaba) y cortó después: se puede reintentar. */
  archivedNote: string | null;
  /** `scope_changed`: la vista previa ya no vale (se vuelve a pedir). */
  reloadScope: boolean;
  /** C-SUP1 (b)-(c) después de vincular: ofrecer «Cerrar como cuenta del equipo». */
  offerStaffClose: boolean;
};

const RETRYABLE: readonly PrivacyExecuteCode[] = ["scope_changed", "busy", "not_archived", "archive_refused", "ban_failed"];

export function executeFailureView(
  /** La falla de `executeErasure`, o la de `usePlatformAction` (rate limit, verificación cancelada: sin `code`). */
  f: { code?: PrivacyExecuteCode | string; error: string } & Partial<PrivacyExecuteFailureExtra>
): ExecuteFailureView {
  const code = f.code as PrivacyExecuteCode;
  const staff = code === "refused" && (f.refusal === "staff" || f.refusal === "staff_history");
  return {
    message: code === "scope_changed" ? SCOPE_CHANGED_COPY : staff ? STAFF_ACCOUNT_COPY : f.error,
    archivedNote: f.accountArchived && RETRYABLE.includes(code) ? ARCHIVED_AWAITING_COPY : null,
    reloadScope: code === "scope_changed",
    offerStaffClose: staff,
  };
}

// ─── Resultado (C-SUP11 5: conteos) ─────────────────────────────────────────────────────────────────────────────────

export type ResultSummary = {
  erased: number;
  retained: number;
  bookingsDeleted: number;
  freedBookings: number;
  retainedBy: { text: string; n: number }[];
  account: ErasureResult["account"];
  scrubbed: ErasureResult["scrubbed"];
};

export function erasureResultSummary(r: ErasureResult): ResultSummary {
  let erased = 0;
  let retained = 0;
  let bookingsDeleted = 0;
  let freedBookings = 0;
  const by = new Map<string, number>();
  for (const rec of r.records) {
    if (rec.outcome === "ERASED") {
      erased++;
      bookingsDeleted += rec.bookings;
      freedBookings += rec.futureBookings;
    } else {
      retained++;
      for (const k of new Set(rec.reasons.map(reasonKind))) by.set(REASON_KIND_TEXT[k], (by.get(REASON_KIND_TEXT[k]) ?? 0) + 1);
    }
  }
  return {
    erased,
    retained,
    bookingsDeleted,
    freedBookings,
    retainedBy: [...by].map(([text, n]) => ({ text, n })),
    account: r.account,
    scrubbed: r.scrubbed,
  };
}

/** CF6c ZB-12: «1 domicilio» / «2 domicilios» (el resultado de la supresión). */
export function plural(k: number, one: string, many: string): string {
  return `${k} ${k === 1 ? one : many}`;
}

/** CF6c ZB-12: el mail de resultado no salió y no se reintenta: la dirección se borró con la cuenta. */
export const RECORD_RESULT_MAIL_FAILED = "El mail con el resultado no salió y no se puede reenviar: la dirección ya se borró.";

/** C-SUP6.1: un pedido EXECUTED con `authDeletedAt` NULL. */
export const AUTH_PENDING_COPY = "Falta borrar el acceso: la cuenta ya no existe en la base, pero su usuario de ingreso sigue en Supabase.";

/**
 * CF6c ZG (handoff ZF2 → ZG, ZA-3 (3)): un pedido EXECUTED cuya constancia `privacy_erasure_platform` no salió
 * (`constancySent === false`). «Reintentar limpieza» la vuelve a intentar (`retryErasureCleanup`).
 */
export const CONSTANCY_PENDING_COPY = "Falta mandar la constancia de la supresión a la bandeja de Plataforma.";

// ─── Plantillas de respuesta (se copian al cuadro de respuesta; Anexo D de `.docs/LEGALES-ABOGADO.md`) ──────────────

/** Anexo D 1, con la fecha del plazo legal. */
export function ackTemplate(dueLabel: string): string {
  return `Recibimos tu pedido sobre tus datos personales. Te respondemos por este medio antes del ${dueLabel}. Para protegerte, cualquier cambio o borrado lo confirmamos con un link que mandamos a la dirección de tu cuenta.`;
}

export const REPLY_TEMPLATES = {
  /** Anexo D 2 (C-SUP11 1: «Sin cuenta: escribile a tu consultorio»). */
  noAccount:
    "No encontramos una cuenta del portal con ese email. Los datos que tiene un consultorio sobre vos (tu ficha, tus turnos y tu historia clínica) son de ese consultorio: escribile directamente a él. Si querés, contanos en qué consultorio te atendés y le avisamos que nos escribiste.",
  /** Anexo D 5. CF6c ZB-13: también sirve para `staff_history` (sin membresía: no tiene Configuración). */
  staffAccount:
    "Esta cuenta también es (o fue) del equipo de un consultorio, así que no la podemos suprimir por esta vía. Escribinos desde la pestaña Soporte de la Configuración o, si ya no tenés acceso a ningún consultorio, desde el formulario de privacidad, y vemos cómo seguir.",
  /** Anexo D 6. */
  notConfirmed:
    "Cerramos tu pedido porque no recibimos la confirmación desde el link que mandamos a la dirección de tu cuenta. Si querés suprimir tu cuenta, escribinos de nuevo.",
} as const;

export const TEMPLATE_LABEL = {
  ack: "Acuse de recibo",
  noAccount: "Sin cuenta: escribile a tu consultorio",
  staffAccount: "Cuenta del equipo",
  notConfirmed: "Sin confirmación",
} as const;

/** Pega la plantilla en el cuadro de respuesta: si ya había texto, la suma debajo (no pisa lo escrito). */
export function withTemplate(current: string, template: string): string {
  return current.trim() === "" ? template : `${current.replace(/\s+$/, "")}\n\n${template}`;
}
