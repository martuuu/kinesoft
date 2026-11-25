/**
 * GA WA2 · ZF3: el mapa crudo → texto de los teléfonos del perfil del paciente, armado en el server (la page de
 * `/pacientes/[id]`) para que el parser de `lib/phone.ts` no viaje en la carga inicial (ver
 * `components/patients/profile/phone-labels.tsx`). Clave = el valor recortado, como lo busca `phoneLabelOf`.
 */
import { formatPhone } from "@/lib/phone";

export function patientPhoneLabels(p: { phone?: string | null; otherPhones?: readonly string[] | null }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of [p.phone ?? null, ...(p.otherPhones ?? [])]) {
    const s = (raw ?? "").trim();
    if (s && !(s in out)) out[s] = formatPhone(s);
  }
  return out;
}
