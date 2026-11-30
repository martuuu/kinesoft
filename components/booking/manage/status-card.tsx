/**
 * HF-TRN (pedido de Martin del 29-nov): en «Tu turno» del invitado (`/booking/<id>/gestionar`) el estado que dejó una
 * cancelación o una reprogramación pasaba desapercibido: era una nota chica entre las filas del turno. Ahora va una
 * tarjeta de estado arriba de todo, con el color del caso (tokens `--danger-*` cancelado, `--success-*` reprogramado),
 * ícono, título y lo que sigue. `role="status"`: el lector la anuncia sin robar el foco; el ícono es decorativo (el
 * título ya lo dice en texto).
 *
 * Server component; la única isla es `StatusReveal` (unas líneas: la trae a la vista al montarse, ver ahí). El grupo del
 * turnero tiene techo de 135 kB.
 */
import type { ReactNode } from "react";
import { StatusReveal } from "./status-reveal";
import s from "./manage.module.css";

export type ManageStatusTone = "cancelled" | "rescheduled";

export const MANAGE_STATUS_COPY = {
  cancelledTitle: "Turno cancelado",
  rescheduledTitle: "Turno reprogramado",
  /** «Nuevo día y horario: Martes 2 de diciembre, 10:30, con Lic. X.» (`bookingWhenLabel`, que también dice «Hoy» / «Mañana»). */
  rescheduledLead: (whenLabel: string, practitionerName: string) => `Nuevo día y horario: ${whenLabel}, con ${practitionerName}.`,
} as const;

export function ManageStatusCard({
  tone,
  title,
  children,
  action,
}: {
  tone: ManageStatusTone;
  title: string;
  children: ReactNode;
  /** Lo que sigue (p. ej. «Sacar otro turno»), dentro de la tarjeta. */
  action?: ReactNode;
}) {
  return (
    <section
      id="guest-status"
      className={s.status}
      data-tone={tone}
      role="status"
      aria-labelledby="guest-status-h"
      data-manage-status={tone}
    >
      <StatusReveal targetId="guest-status" />
      <span className={s.statusIcon} aria-hidden="true">
        {tone === "cancelled" ? (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M7 7l10 10M17 7L7 17" />
          </svg>
        ) : (
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.7" />
            <path d="M20 4v4.7h-4.7" />
            <path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.3" />
            <path d="M4 20v-4.7h4.7" />
          </svg>
        )}
      </span>
      <div className={s.statusBody}>
        <h2 id="guest-status-h" className={s.statusTitle}>
          {title}
        </h2>
        <div className={s.statusText}>{children}</div>
        {action ? <div className={s.statusAction}>{action}</div> : null}
      </div>
    </section>
  );
}
