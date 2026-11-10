"use client";

/**
 * [BO-Z B10] Red de escrituras rechazadas con el consultorio en solo lectura REAL (`enforce` + prueba vencida,
 * impago o baja).
 *
 * Por qué: con `enforce`, `runWithRls`/`assertWritable` tiran `ReadOnlyModeError`; muchas pantallas no atrapan el
 * throw y en producción Next lo redacta a un Error con `digest`, así que «Guardar» no hacía nada visible. Se muestra
 * «No se guardó» con el mismo copy del error (`READ_ONLY_MESSAGE`).
 *
 * CF5-A: el layout ya no la monta; monta SIEMPRE `WriteRejectionNet` (`write-rejection-net.tsx`) con el modo, que en
 * `read-only` hace esto mismo. Queda como wrapper (y con `isReadOnlyWriteRejection`, que fija `boz-ui`) para no
 * romper a quien la importe.
 */
import { READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import { isWriteRejection } from "@/hooks/use-write-rejection-toast";
import { WriteRejectionNet } from "@/components/layout/write-rejection-net";

export function isReadOnlyWriteRejection(reason: unknown): boolean {
  return isWriteRejection(reason, [READ_ONLY_MESSAGE]);
}

export function ReadOnlyWriteGuard() {
  return <WriteRejectionNet mode="read-only" />;
}
