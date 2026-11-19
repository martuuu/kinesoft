"use client";

/**
 * PP (UI-TRN-BR; H-CLAIM-6, R7, R9/R11): lo que el resultado del turnero suma con el turno en pie.
 *
 *   - «Agregar al calendario» (R9/R11): Google Calendar (link de plantilla armado en el cliente con `googleCalendarUrl`,
 *     C-CAL) y el `.ics` para Apple / Outlook / Android (la route `/booking/<id>/ics?t=<token .ics>`; solo si el submit
 *     trajo el path firmado, handoff H-TRN-1: sin token la route no tiene con qué autorizar). El de la plataforma
 *     detectada primero (`preferredCalendar`, después de hidratar: el server no ve el user agent del celular). Título
 *     sin PHI: «Turno en <Consultorio>» (C-CAL), sin el servicio.
 *   - «Guardá este link» (R7): el link de gestión del turno con «Copiar». Sobre todo para quien dejó solo el celular:
 *     sin email es la única forma de volver a cambiar o cancelar el turno.
 *   - CTA de cuenta para quien reservó sin sesión: la prueba de reclamo (`ks_claim`, C-PP3) ya quedó en la cookie, así
 *     que al ingresar al portal la ficha nueva se vincula sola.
 *
 * Literales en este archivo (y no en un módulo de copy compartido) por el peso de `/booking/[id]/*` (mismo criterio que
 * `RESULT_MONEY_COPY`).
 */
import { useEffect, useState } from "react";
import { ButtonLink } from "@/components/ui/button";
import { IconArrow, IconCal, IconCheck } from "@/components/ui/icons";
import { googleCalendarUrl, preferredCalendar, type CalendarKind } from "@/lib/calendar-links"; // claim-ok: lib/calendar-links.ts:178
import s from "./booking-result.module.css";

export const RESULT_EXTRAS_COPY = {
  calendarTitle: "Agregar al calendario",
  // claim-ok: lib/calendar-links.ts:178 (el link de plantilla de Google Calendar, C-CAL)
  google: "Google Calendar",
  ics: "Apple, Outlook y otros",
  icsSub: "Descarga un archivo .ics",
  saveTitle: "Guardá este link",
  saveLead: "Es la forma de cambiar o cancelar tu turno online.",
  saveLeadNoEmail: "Es la forma de cambiar o cancelar tu turno online: sin email no te lo podemos mandar.",
  copy: "Copiar",
  copied: "Copiado",
  manage: "Gestionar turno",
  accountTitle: "Creá tu cuenta",
  accountLead: "Podés seguir tus turnos, cancelarlos, modificar datos y tener un seguimiento con tu profesional.",
  accountCta: "Crear mi cuenta",
} as const;

/** Título del evento para el paciente (C-CAL): sin nombre ni servicio. */
export function patientEventTitle(clinicName: string): string {
  return `Turno en ${clinicName}`;
}

/** Link de Google Calendar del turno, o null si las fechas no sirven (nunca un link roto). */
export function resultGoogleUrl(p: {
  clinicName: string;
  practitionerName: string;
  scheduledFor: string;
  durationMin: number;
}): string | null {
  const start = new Date(p.scheduledFor);
  const end = new Date(start.getTime() + p.durationMin * 60_000);
  try {
    return googleCalendarUrl({ title: patientEventTitle(p.clinicName), start, end, details: `Con ${p.practitionerName}` });
  } catch {
    return null;
  }
}

export function ResultCalendar({ googleUrl, icsUrl }: { googleUrl: string | null; icsUrl: string | null }) {
  // SSR y primer render: Google primero (lo más común); después de hidratar, el de la plataforma detectada (R11).
  const [first, setFirst] = useState<CalendarKind>("google");
  useEffect(() => {
    setFirst(preferredCalendar(navigator.userAgent));
  }, []);
  if (!googleUrl && !icsUrl) return null;
  const google = googleUrl && (
    <a key="google" href={googleUrl} className={s.calLink} target="_blank" rel="noopener noreferrer" data-cal="google">
      <IconCal size={16} />
      {RESULT_EXTRAS_COPY.google}
      <span className="k-sr-only"> (se abre en otra pestaña)</span>
    </a>
  );
  const ics = icsUrl && (
    // `data-nav-ignore`: la route `/booking/<id>/ics` responde `attachment` (la URL no cambia, la barra quedaría 20 s).
    <a key="apple" href={icsUrl} className={s.calLink} data-cal="apple" data-nav-ignore="">
      <IconCal size={16} />
      <span>
        {RESULT_EXTRAS_COPY.ics}
        <span className={s.calSub}>{RESULT_EXTRAS_COPY.icsSub}</span>
      </span>
    </a>
  );
  return (
    <section className={s.extra} aria-labelledby="result-cal-h">
      <h2 id="result-cal-h" className={s.extraTitle}>
        {RESULT_EXTRAS_COPY.calendarTitle}
      </h2>
      <div className={s.calRow}>{first === "apple" ? [ics, google] : [google, ics]}</div>
    </section>
  );
}

export function SaveManageLink({ path, emailGiven }: { path: string; emailGiven: boolean }) {
  // El texto visible es la URL absoluta (la que sirve pegada en WhatsApp o en notas); en el SSR, el path.
  const [href, setHref] = useState(path);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setHref(new URL(path, window.location.origin).href);
  }, [path]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
    } catch {
      // Sin permiso de portapapeles (http, iframe): el link queda a la vista para copiarlo a mano.
      setCopied(false);
    }
  };
  return (
    <section className={s.extra} aria-labelledby="result-save-h" data-manage-link="">
      <h2 id="result-save-h" className={s.extraTitle}>
        {RESULT_EXTRAS_COPY.saveTitle}
      </h2>
      <p className={s.extraLead}>{emailGiven ? RESULT_EXTRAS_COPY.saveLead : RESULT_EXTRAS_COPY.saveLeadNoEmail}</p>
      <div className={s.copyRow}>
        <code className={s.copyText}>{href}</code>
        <button type="button" className={s.copyBtn} onClick={copy}>
          {copied ? (
            <>
              <IconCheck size={14} /> {RESULT_EXTRAS_COPY.copied}
            </>
          ) : (
            RESULT_EXTRAS_COPY.copy
          )}
        </button>
      </div>
      <span className="k-sr-only" aria-live="polite">
        {copied ? RESULT_EXTRAS_COPY.copied : ""}
      </span>
      {/* Link plano (no `next/link`): el GET canjea el token por la cookie de gestión; un prefetch no debe hacerlo. */}
      <a href={path} className={s.manageLink}>
        {RESULT_EXTRAS_COPY.manage} <IconArrow size={14} />
      </a>
    </section>
  );
}

export function AccountCta({ href }: { href: string }) {
  return (
    <section className={s.account} aria-labelledby="result-account-h" data-account-cta="">
      <h2 id="result-account-h" className={s.extraTitle}>
        {RESULT_EXTRAS_COPY.accountTitle}
      </h2>
      <p className={s.extraLead}>{RESULT_EXTRAS_COPY.accountLead}</p>
      <ButtonLink href={href} size="lg" block>
        {RESULT_EXTRAS_COPY.accountCta} <IconArrow size={14} />
      </ButtonLink>
    </section>
  );
}
