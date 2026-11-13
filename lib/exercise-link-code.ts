import "server-only";
/**
 * F1 EJ-K (C-EJ6): el ÚNICO lugar que genera códigos del link público `/e/<code>`. Separado de
 * `lib/exercise-link-logic.ts` para que `node:crypto` no entre al bundle del cliente (esa lógica la importa el cajón
 * del perfil y la página pública). La parte pura (alfabeto, rejection sampling) está allá y tiene su test.
 *
 * `randomBytes` (CSPRNG del SO), nunca `Math.random`: el código es el único permiso para leer el ejercicio.
 * Una colisión (≈ 0 con ~70 bits) la detecta el único `PatientExerciseShare_publicCode_key` (P2002): EJ-XS genera otro
 * y reintenta.
 */
import { randomBytes } from "node:crypto";
import { codeFromBytes } from "@/lib/exercise-link-logic";

export function generateExerciseLinkCode(): string {
  return codeFromBytes((n) => randomBytes(n));
}
