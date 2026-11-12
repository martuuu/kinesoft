/**
 * PP-STAFF2 (W3; D-PP-13, C-PP3): lo que el hero del perfil muestra del domicilio de la ficha y del chip «Creado online».
 * Aparte de `lib/patient-address.ts` a propósito: el hero va en el first load de `/pacientes/[id]` (≈173 de 180 kB) y
 * este módulo no importa zod ni los schemas de la cuenta del portal; solo `lib/ar-provinces` (una tabla de 24 filas).
 */
import { provinceName } from "@/lib/ar-provinces";

/** Las columnas tal como llegan en la ficha (`full`) o, después del handoff H-STAFF2-1, en la proyección `admin`. */
export type PatientAddressColumnsLike = {
  addressLine?: string | null;
  addressUnit?: string | null;
  addressCity?: string | null;
  addressProvinceCode?: string | null;
  addressPostalCode?: string | null;
};

/**
 * Una línea: «Thames 1520, 4.° A · Palermo, Santa Fe · C1414» (el mismo formato que `pendingAddressText` de la bandeja de
 * pedidos, así el «antes → después» y el hero se leen igual). `null` = sin domicilio (el CHECK garantiza todo o nada).
 */
export function patientAddressText(p: PatientAddressColumnsLike): string | null {
  if (!p.addressLine || !p.addressCity || !p.addressProvinceCode) return null;
  const street = p.addressUnit ? `${p.addressLine}, ${p.addressUnit}` : p.addressLine;
  const place = `${p.addressCity}, ${provinceName(p.addressProvinceCode) ?? p.addressProvinceCode}`;
  return [street, place, p.addressPostalCode].filter(Boolean).join(" · ");
}

const AR_DAY: Intl.DateTimeFormatOptions = {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "numeric",
  month: "long",
  year: "numeric",
};

/** Origen del domicilio, debajo del texto: «Lo pidió el paciente desde el portal (aprobado el 10 de noviembre de 2026)». */
export function addressFromPortalText(approvedAt: string | Date): string {
  return `Lo pidió el paciente desde el portal (aprobado el ${new Date(approvedAt).toLocaleDateString("es-AR", AR_DAY)})`;
}

export const SELF_CREATED_CHIP = "Creado online";

/**
 * Tooltip del chip. Fecha en AR (Vercel corre en UTC; AGENTS §4). Sin hora: alcanza con saber que la ficha la armó el
 * propio paciente al sacar un turno online, y desde cuándo.
 */
export function selfCreatedTooltip(selfCreatedAt: Date | string): string {
  const day = new Date(selfCreatedAt).toLocaleDateString("es-AR", AR_DAY);
  return `La ficha la creó el paciente al sacar un turno online el ${day}. Revisá sus datos en el primer turno.`;
}
