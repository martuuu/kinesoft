/**
 * [PP-STAFF1 · INT-W3] Lo que necesita el aviso R10 de Inicio («Configurá los plazos del portal»), SIN dependencias.
 *
 * Por qué un módulo aparte de `lib/portal-settings-logic.ts`: ese módulo arma los schemas de zod al cargar e importa la
 * lógica de autogestión y de cobro de planes; el aviso (`components/dashboard/portal-windows-notice.tsx`, cliente) lo
 * importaba solo por 4 strings y 2 constantes, y medido en el build de INT-W3 metía zod y esa lógica en el first load de
 * `/dashboard`: 145 → 176,2 kB (+21,5 % sobre el baseline, techo 180). Acá no hay imports: el aviso cuesta lo suyo.
 * `portal-settings-logic` re-exporta todo esto (una sola fuente para la tarjeta de Configuración y para el server).
 */

/** Clave de `DismissedReminder` del aviso de R10 (por usuario; la escribe `dismissReminder` de lib/notifications.ts). */
export const PORTAL_WINDOWS_NOTICE_KEY = "pp-portal-windows-setup";
/**
 * Cuánto se esconde al descartarlo: el máximo que acepta `dismissReminder` (30 días). Si a los 30 días los plazos
 * siguen apagados vuelve a aparecer: «aviso único» por consultorio que lo resuelve, no un silencio para siempre de algo
 * que deja a los pacientes sin autogestión.
 */
export const PORTAL_WINDOWS_NOTICE_HOURS = 720;

/**
 * R10 (E9): los dos plazos en NULL = el portal no deja cancelar ni reprogramar y el paciente ve «Escribile al
 * consultorio». Es la condición del aviso único «Configurá los plazos del portal». Con UNO prendido el consultorio ya
 * pasó por la tarjeta: apagar el otro es una decisión, no un olvido.
 */
export function portalWindowsNeedSetup(v: { cancelMinMinutes: number | null; rescheduleMinMinutes: number | null }): boolean {
  return v.cancelMinMinutes == null && v.rescheduleMinMinutes == null;
}

/** Copy del aviso (también lo usa la tarjeta «Portal del paciente» vía `PORTAL_SETTINGS_COPY`). */
export const PORTAL_WINDOWS_NOTICE_COPY = {
  setupTitle: "Configurá los plazos del portal",
  setupBody:
    "Hoy tus pacientes no pueden cancelar ni cambiar sus turnos desde el portal: les pedimos que te escriban. Elegí hasta cuándo pueden hacerlo solos.",
  setupCta: "Configurar plazos",
  dismiss: "Ahora no",
} as const;
