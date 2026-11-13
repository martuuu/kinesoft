/**
 * BC1 · IMP-COMMIT: tipos y constantes de «Confirmar importación» (`lib/patient-import-commit.ts`, "use server").
 * PURO: lo lee la UI de la vista previa (IMP-UI2, el loop de tramos) y los tests. AGENTS §4: un "use server" exporta
 * solo funciones async; los DTO viven acá.
 */

/** §B.7: un tramo corta a 250 unidades … */
export const COMMIT_CHUNK_UNITS = 250;
/** … u 8 s (medidos desde que el tramo toma el lock): lo que no entró queda PENDING para el próximo. */
export const COMMIT_CHUNK_BUDGET_MS = 8_000;
/** §B.7: cada tramo es UNA tx `runWithRls` con 20 s de timeout (el corte de 8 s deja margen para el cierre). */
export const COMMIT_TX_OPTS = { timeout: 20_000, maxWait: 5_000 } as const;

/**
 * Lo que devuelve cada tramo. El cliente llama en loop mientras `status === "COMMITTING"` y `pendingUnits > 0`; con
 * `pendingUnits === 0` y `needsReviewUnits > 0` frena y muestra las filas a revisar (después de decidirlas, vuelve a
 * llamar). `COMMITTED` = listo (repetir la llamada devuelve lo mismo y no escribe nada).
 */
export type CommitChunkResult = {
  status: "COMMITTING" | "COMMITTED";
  /** Filas de ESTE tramo por destino. */
  chunk: { created: number; filled: number; reactivated: number; same: number; skipped: number; needsReview: number };
  /** Unidades que quedan para los próximos tramos. */
  pendingUnits: number;
  /** Unidades frenadas que esperan una decisión (alguien cargó ese DNI o la ficha cambió). */
  needsReviewUnits: number;
  /** Hasta cuándo se puede deshacer (solo COMMITTED). */
  undoUntilIso: string | null;
  /** Milisegundos del tramo (para el log del cliente y el presupuesto). */
  ms: number;
};

export type PrepareInsurersResult = { created: number; linked: number };
