/**
 * PP (UI-TRN-BR; H-CLAIM-6, R7, R9/R11): lo que el submit del turnero sabe y el resultado (`/booking/<id>/ok`)
 * necesita, cruzando la navegación dura del wizard (`location.assign`, también la ida y vuelta de Mercado Pago).
 *
 * Mismo mecanismo que `wa-saved-flag` (y por los mismos motivos): el estado público del turno
 * (`/api/booking/<id>/status`, sin auth, por id) NO puede traer el link de gestión, si salió el mail ni si la reserva
 * fue «Para mí»; y nada de esto va en la URL del resultado (el link de gestión es un token: en la URL quedaría en el
 * historial y en el Referer). `sessionStorage` vive en ESA pestaña y se borra al cerrarla. Sin storage (Safari
 * privado, bloqueado) el resultado no muestra el link ni promete el mail: falla callando, del lado seguro (el mail, si
 * salió, trae el link igual).
 *
 * Al leer se revalida la forma de cada campo: un valor que no es el path de gestión / `.ics` de ESTE turno se descarta
 * (nunca se pinta un link a otro lado).
 *
 * Módulo mínimo y sin imports de valor: lo cargan el first load del turnero (techo 135 kB) y `/booking/[id]/*`.
 */
import type { SubmitPublicBookingResult } from "@/lib/public-booking-types";

type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };

/** Quién reservó: anónimo (turnero de siempre), «Para mí» o «Para otra persona» (con sesión de paciente). */
export type TurneroWho = "anon" | "self" | "other";

export type TurneroOutcome = {
  who: TurneroWho;
  /** `/booking/<id>/gestionar?t=…` (R7). Solo con la reserva sin cobro online (`next: "reserved"`). */
  manageLinkPath: string | null;
  /** `/booking/<id>/ics?t=<token .ics>` (R9/R11). Lo manda el server cuando aplique el handoff H-TRN-1. */
  icsLinkPath: string | null;
  /** El mail de confirmación al paciente SALIÓ (`confirmationEmailSent`, `public-claims`). */
  emailSent: boolean;
  /** Dejó un email (si no, el link de gestión es la única forma de volver al turno: R7). */
  emailGiven: boolean;
  /** C-PP3 / R1 (solo «Para mí»): la ficha quedó vinculada, o el pedido al consultorio. */
  portalLink: "linked" | "requested" | null;
};

export const turneroOutcomeKey = (bookingId: string) => `kinesoft:turnero-outcome:${bookingId}`;

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

const TOKEN = "[A-Za-z0-9_.-]+";
const pathRe = (bookingId: string, leaf: "gestionar" | "ics") =>
  new RegExp(`^/booking/${encodeURIComponent(bookingId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${leaf}\\?t=${TOKEN}$`);

/**
 * Lo que el resultado necesita, desde la respuesta del submit. `icsLinkPath` es de `SubmitPublicBookingResult` desde
 * INT-W3 (H-TRN-1); sigue opcional: ausente (no se pudo firmar) = el resultado ofrece solo Google Calendar.
 */
export function outcomeFromSubmit(
  data: SubmitPublicBookingResult,
  ctx: { who: TurneroWho; emailGiven: boolean },
): TurneroOutcome {
  return {
    who: ctx.who,
    manageLinkPath: data.manageLinkPath ?? null,
    icsLinkPath: data.icsLinkPath ?? null,
    emailSent: data.confirmationEmailSent === true,
    emailGiven: ctx.emailGiven,
    portalLink: data.portalLink ?? null,
  };
}

export function rememberTurneroOutcome(
  bookingId: string,
  outcome: TurneroOutcome,
  storage: Storage | null = sessionStore(),
): void {
  if (!storage) return;
  try {
    storage.setItem(turneroOutcomeKey(bookingId), JSON.stringify(outcome));
  } catch {
    // Cuota o storage bloqueado: el resultado no muestra lo que depende de esto (lado seguro).
  }
}

export function readTurneroOutcome(bookingId: string, storage: Storage | null = sessionStore()): TurneroOutcome | null {
  if (!storage) return null;
  let raw: unknown;
  try {
    const s = storage.getItem(turneroOutcomeKey(bookingId));
    if (!s) return null;
    raw = JSON.parse(s);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const who: TurneroWho = o.who === "self" || o.who === "other" ? o.who : "anon";
  const path = (v: unknown, leaf: "gestionar" | "ics") =>
    typeof v === "string" && pathRe(bookingId, leaf).test(v) ? v : null;
  return {
    who,
    manageLinkPath: path(o.manageLinkPath, "gestionar"),
    icsLinkPath: path(o.icsLinkPath, "ics"),
    emailSent: o.emailSent === true,
    emailGiven: o.emailGiven === true,
    // «Para mí» es el único caso con vínculo: cualquier otro valor guardado se ignora.
    portalLink: who === "self" && (o.portalLink === "linked" || o.portalLink === "requested") ? o.portalLink : null,
  };
}
