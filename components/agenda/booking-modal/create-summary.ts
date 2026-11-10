/**
 * MB2-BOOK (C-MB2-SCR «Nuevo turno»): piezas puras de la pantalla del celular, aparte para testearlas sin montar el
 * modal (los rótulos largos y la lógica del alta siguen en `lib/booking-modal-state.ts`, que no es de esta sesión).
 */
import { dowOfDayKey } from "@/lib/availability/day";
import type { BookingModalMode } from "@/lib/booking-modal-state";
import { isoToARLocalInput, toARDateKey } from "@/lib/datetime-ar";

/**
 * Rótulo CORTO del segmentado en el celular (prototipo: «Turno · Sesiones · Bloqueo»). Sin el módulo «sesiones»
 * (vertical General) el largo es «Varios turnos» (`bookingModalModeLabel`) y el corto «Varios».
 */
export function modeShortLabel(mode: BookingModalMode, hasSesiones: boolean): string {
  if (mode === "single") return "Turno";
  if (mode === "sessions") return hasSesiones ? "Sesiones" : "Varios";
  return "Bloqueo";
}

const DOW = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"] as const;
const MONTH = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

export type CreateSummary = { tone: "miss" | "ok"; text: string };

/**
 * La línea de arriba de «Crear turno» en el celular: qué falta («Falta elegir paciente y horario») o qué se va a crear
 * («Martes 10 de noviembre · 13:00 · Kinesiología con Laura Pérez»). Solo informa: el botón NO se deshabilita (el
 * submit valida y explica igual que siempre, y en el escritorio esta línea no se muestra). Fecha y hora en pared AR.
 */
export function createSummary(o: {
  hasPatient: boolean;
  instantIso: string | null;
  serviceName: string | null;
  practitionerName: string | null;
}): CreateSummary {
  const miss: string[] = [];
  if (!o.hasPatient) miss.push("paciente");
  if (!o.instantIso) miss.push("horario");
  if (miss.length > 0 || !o.instantIso) return { tone: "miss", text: `Falta elegir ${miss.join(" y ")}` };
  const key = toARDateKey(o.instantIso);
  const [, m, d] = key.split("-").map(Number);
  const time = isoToARLocalInput(o.instantIso).slice(11, 16);
  const what = o.serviceName ? (o.practitionerName ? `${o.serviceName} con ${o.practitionerName}` : o.serviceName) : null;
  return {
    tone: "ok",
    text: [`${DOW[dowOfDayKey(key)]} ${d} de ${MONTH[m - 1]}`, time, what].filter(Boolean).join(" · "),
  };
}
