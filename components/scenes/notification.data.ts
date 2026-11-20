/**
 * [GA WEB-1 · Escenas I] Datos de las escenas de avisos: el celular bloqueado del profesional y el mail al paciente.
 * Misma historia que el turnero (`SCENE_STORY`): son los avisos de ESA reserva.
 *
 * Los textos salen de lo que el producto manda de verdad, y eso cambia dos cosas respecto del prototipo de LAB-4:
 *  - El push «Nuevo turno online» NO nombra al paciente ni el servicio: la notificación se lee en la pantalla
 *    bloqueada (`lib/booking-pro-notify-logic.ts`). La escena usa `bookingPushPayload`, la misma función del envío.
 *  - El mail al paciente NO trae el servicio (puede ser clínico; C-PP6 en `lib/email/templates-bookings.ts`) y tiene un
 *    solo botón, «Cambiar o cancelar mi turno». Sus textos se arman dentro de `patientBookingConfirmedEmail` (no son
 *    constantes exportadas): acá se copian y [GA-WEB-1A-6] los busca en el mail real, generado con estos mismos datos.
 */
import { BRAND_NAME } from "@/lib/brand";
import { formatARS } from "@/lib/format";
import { bookingPushPayload } from "@/lib/booking-pro-notify-logic";
import { ONLINE_PAYMENT_NOTIFICATION_COPY } from "@/lib/online-payments-copy";
import { bookingDayLongAR, bookingTimeAR, windowPhrase } from "@/lib/email/templates-bookings";
import { SCENE_STORY } from "./turnero.data";

/** Plazos del portal del consultorio de la escena, en minutos: cambiar y cancelar hasta 24 h antes. */
export const SCENE_WINDOWS = { rescheduleMinMinutes: 1440, cancelMinMinutes: 1440 } as const;

export type PushNoticeView = { key: "booking" | "deposit"; title: string; body: string };

export type PushSceneView = ReturnType<typeof pushSceneView>;

export function pushSceneView() {
  const c = SCENE_STORY;
  const when = c.booking;
  const push = bookingPushPayload({ tenantName: c.clinic.name, scheduledFor: when });
  const notices: PushNoticeView[] = [
    { key: "booking", title: push.title, body: push.body },
    // OJO, para quien monte la escena: hoy la seña se avisa por la CAMPANA de la app (`lib/mp-connect/consume.ts`:
    // «Seña recibida · $ X» con `<servicio> · <paciente>`), no por push. Título y cuerpo son los de ese aviso. Si la
    // landing no puede mostrarlo como notificación del celular, `<PushScene deposit={false} />` lo saca.
    {
      key: "deposit",
      title: ONLINE_PAYMENT_NOTIFICATION_COPY.depositTitle(formatARS(c.depositCents)),
      body: `${c.service.name} · ${c.patient.firstName} ${c.patient.lastName}`,
    },
  ];
  return {
    /** La reserva entra a las 08:11 del mismo jueves (reloj de «Un día en tu consultorio»). */
    clock: c.bookedAt,
    date: bookingDayLongAR(when),
    app: BRAND_NAME,
    ago: "ahora",
    notices,
  };
}

/** Textos que el mail arma adentro de `patientBookingConfirmedEmail` (paridad: [GA-WEB-1A-6]). */
export const MAIL_COPIED = {
  lead: (clinic: string) => `Tu turno en ${clinic} quedó confirmado.`,
  depositPaid: (amount: string) => `Seña: ${amount} pagada`,
  policy: (reschedule: string, cancel: string) => `Podés cambiar el día y horario ${reschedule} y cancelar ${cancel}.`,
  cta: "Cambiar o cancelar mi turno",
} as const;

const cap = (t: string) => t.charAt(0).toLocaleUpperCase("es-AR") + t.slice(1);

export type MailSceneView = ReturnType<typeof mailSceneView>;

/** `deposit: false` (INT-5): el mail de un turno sin seña (deploy con los cobros online apagados). */
export function mailSceneView({ deposit = true }: { deposit?: boolean } = {}) {
  const c = SCENE_STORY;
  const start = c.booking;
  const end = new Date(start.getTime() + c.service.durationMin * 60_000);
  return {
    clinic: { name: c.clinic.name, initials: c.clinic.initials },
    /** Cabecera del cliente de mail (no es texto del mail). */
    to: `para ${c.patient.firstName} ${c.patient.lastName}`,
    time: c.bookedAt,
    title: MAIL_COPIED.lead(c.clinic.name),
    /** La tarjeta del turno del mail: día, horario, profesional y la seña. */
    box: {
      main: `${cap(bookingDayLongAR(start))} · ${bookingTimeAR(start)} a ${bookingTimeAR(end)}`,
      sub: deposit ? `${c.julia.name} · ${MAIL_COPIED.depositPaid(formatARS(c.depositCents))}` : c.julia.name,
    },
    policy: MAIL_COPIED.policy(windowPhrase(SCENE_WINDOWS.rescheduleMinMinutes), windowPhrase(SCENE_WINDOWS.cancelMinMinutes)),
    cta: MAIL_COPIED.cta,
  };
}
