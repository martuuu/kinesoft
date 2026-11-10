/**
 * CF4 PNU (plan §31.5, diseño A.6, D-CF4-5/6) — lógica PURA de Configuración › «Avisos». Sin React ni `next/*`: la
 * usan `avisos-panel.tsx` y `tests/unit/cf4-pnu-avisos-logic.test.ts`.
 *
 * Qué filas se ven lo decide el loader (`ConfiguracionAvisosData.events`): solo los eventos que le pueden llegar a quien
 * mira. Acá vive el copy (A.6, literal) y la forma del patch que se manda a `updateNotificationPrefs`: UNA clave por
 * toque, así el merge del server (contra la fila, no contra el estado del cliente) no pisa un toggle concurrente de
 * otro dispositivo.
 */
import type { NotificationPrefs, NotificationPrefsPatch, PushEventKey } from "@/lib/notification-prefs";
import type { ConfiguracionAvisosData } from "@/lib/configuracion-page-loader";

export const AVISOS_COPY = {
  title: "Avisos",
  devicesSection: "Dispositivos",
  intro: "Activá los avisos en el celular o la compu donde los quieras recibir.",
  // CF4 ZF2 (ZB-8): «al celular» contradecía la intro («el celular o la compu»): los avisos llegan a cualquier
  // dispositivo activado.
  eventsTitle: "Avisos en tus dispositivos",
  eventsIntro: "Te llegan en los dispositivos que actives arriba. Podés apagar los que no te sirvan.",
  onlineTitle: "Turnos online",
  onlineIntro: "Cuando un paciente reserva un turno con vos desde el turnero, te avisamos.",
  // CF4 ZF2 (ZB-1): el de «Mi agenda» decía «acá abajo», pero desde CF4 los dispositivos están en la PRIMERA tarjeta.
  onlinePushHint: "En los dispositivos que actives arriba.",
  // Pie (A.6; ZF2/ZB-8: sin «al celular», llegan también a la compu). Solo con VAPID: sin push no hay avisos que mostrar.
  footer: "Los avisos no muestran el nombre del paciente: se ven en la pantalla bloqueada.",
  network: "No pudimos guardar. Revisá la conexión y probá de nuevo.",
} as const;

/** Copy de cada evento (A.6, literal). «Paciente nuevo» cambia según si es el de todo el consultorio (Titular). */
export const AVISOS_EVENT_COPY: Record<PushEventKey, { label: string; hint: string }> = {
  bookingForMe: {
    label: "Turno nuevo para vos",
    hint: "Cuando alguien del consultorio te da un turno. Los turnos online van aparte.",
  },
  bookingChanged: {
    label: "Turno cancelado o movido",
    hint: "Cuando otra persona cancela o cambia de horario un turno tuyo.",
  },
  patientArrived: {
    label: "Llegó tu paciente",
    hint: "Cuando en recepción marcan «Llegó» en un turno tuyo.",
  },
  patientNew: {
    label: "Paciente nuevo",
    hint: "Cuando cargan un paciente a tu cargo.",
  },
};
export const PATIENT_NEW_CLINIC_HINT = "Cuando cargan un paciente en el consultorio.";

export type AvisosEventRow = { key: PushEventKey; label: string; hint: string; on: boolean };

/** Las filas de eventos, en el orden del loader (= el de la pantalla), con el estado de `prefs`. */
export function avisosEventRows(
  data: Pick<ConfiguracionAvisosData, "events" | "patientNewScope">,
  prefs: NotificationPrefs
): AvisosEventRow[] {
  return data.events.map((key) => {
    const c = AVISOS_EVENT_COPY[key];
    const hint = key === "patientNew" && data.patientNewScope === "clinic" ? PATIENT_NEW_CLINIC_HINT : c.hint;
    return { key, label: c.label, hint, on: prefs.push[key] };
  });
}

/** Patch de UN toggle (lo que valida `NotificationPrefsPatchSchema`, estricto). */
export function avisosTogglePatch(key: PushEventKey, on: boolean): NotificationPrefsPatch {
  return { push: { [key]: on } };
}

/** Optimista: el estado local después del toque (se revierte si el server lo rechaza). */
export function applyAvisosToggle(prefs: NotificationPrefs, key: PushEventKey, on: boolean): NotificationPrefs {
  return { push: { ...prefs.push, [key]: on } };
}
