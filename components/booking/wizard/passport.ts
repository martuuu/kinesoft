/**
 * HF-TRN (M42e, pedido de Martin del 29-nov): la regla del pasaporte del turnero, en un módulo propio y chico porque la
 * usan los dos lados del corte de chunks: el wizard (first load: apaga «Confirmar») y «Tus datos» (`data-step.tsx`,
 * diferido: el error del campo). Si viviera en el wizard, `data-step` lo importaría por valor (ciclo); si viviera en
 * `data-step`, el wizard arrastraría el chunk diferido al first load.
 */
import { isValidPassport, normalizePassport } from "@/lib/passport";

/** ¿El pasaporte tipeado no sirve? Vacío (o solo espacios) = no lo dio = sirve. Misma regla que `PatientHCSchema.passport`. */
export function turneroPassportInvalid(raw: string | null | undefined): boolean {
  const v = normalizePassport(raw);
  return v !== null && !isValidPassport(v);
}
