/**
 * CF6d · QF-K (C-QF-IMP8): reductor PURO de la barra de confirmar de «Importar pacientes». Sin Prisma ni server.
 *
 * Por qué existe: `readySummary` (`components/patients/import/commit/commit-logic.ts`) contaba con `counts.byKind`, que
 * es la CLASIFICACIÓN de la subida y no sabe de decisiones. Resultado (hallazgo 1b del §37.1): un paciente marcado
 * «No importar» seguía saliendo como «nuevo» en la barra, SAME no se contaba y los conflictos se mostraban aparte sin
 * saber cuántos se descartaron. Con «Ya importados» (DISCARD precargado) el desfase iba a ser de cientos.
 *
 * Contrato con el server (QF-ACT, `summary.ready`, solo DRAFT): una consulta agrupa las filas POR UNIDAD (kind,
 * conflicto, si la líder trae PREV_IMPORTED y cuántas filas hay con cada decisión) y después agrupa las unidades
 * iguales con su cantidad. Llegan pocas «formas» (decenas, no 10.000 unidades) y este reductor las convierte en los
 * conteos que muestra la barra. SQL de referencia en el handoff «QF-K → W2».
 *
 * Mismas reglas que `planUnit` (`lib/patient-import-commit-internal.ts`), que es lo que de verdad pasa al confirmar:
 *   - DISCARD sale primero (no escribe); ERROR no se importa.
 *   - NEW/MERGED sin decisión crean UNO por unidad; en un MERGED, cada fila «Separar» crea uno y lo que queda del grupo
 *     (si queda algo) crea otro.
 *   - FILL / SAME / REACTIVATE sin decisión completan, quedan igual o se reactivan (uno por unidad). Un SAME con
 *     `noteFill` (trae nota y la ficha no tiene) completa: el commit escribe la nota (C-QF-IMP5, QF-COMMIT-H1).
 *   - Conflictos: solo los DECIDIDOS (ninguna fila en null) y VIVOS (alguna fila que no sea DISCARD) cuentan en
 *     `conflicts`, uno por unidad. No se suman a `created`/`filled`: una misma unidad decidida puede crear y completar
 *     (conflicto del archivo: KEEP + NO_DNI) y la barra los nombra aparte («conflictos decididos», ZB-5 de BC1).
 *   - «No importar»: uno por UNIDAD descartada entera; en un conflicto del ARCHIVO (DNI_NAME_FILE / DOB_FILE) la
 *     decisión es por fila y cada fila descartada es otra persona, así que cuenta una por fila.
 *   - «Ya importados»: una unidad FILL/SAME con PREV_IMPORTED descartada entera va a `prevImportedSkipped` (lo propuso
 *     el sistema, no el usuario); si la vuelven a «Completar vacíos» (decisión null) cuenta como `filled`/`same`.
 * Un conflicto sin decidir no cuenta en nada: lo bloquea `confirmBlocker` (no se puede confirmar).
 */
import type { ImportConflict, ImportDecision, ImportRowKind } from "./types";

/** Clave de decisión de las filas de una unidad: `NONE` = sin decisión (`decision IS NULL`). */
export type ReadyDecisionKey = ImportDecision | "NONE";

/** Una «forma» de unidad y cuántas unidades del lote la tienen (C-QF-IMP8). */
export type ReadyUnitShape = {
  kind: ImportRowKind;
  conflict: ImportConflict | null;
  /** La líder de la unidad trae el aviso PREV_IMPORTED (C-QF-IMP1). */
  prevImported: boolean;
  /**
   * Alguna fila VIVA (sin decisión) trae nota y la ficha matcheada no tiene «Nota del consultorio» (C-QF-IMP5).
   * QF-COMMIT-H1 (INT-W2): el commit escribe esa nota y cuenta el SAME como «completó vacíos»; sin esto la barra decía
   * «sin cambios» y el resultado «completó». Solo importa en SAME (FILL ya completa; NEW/MERGED crean).
   */
  noteFill?: boolean;
  /** Filas de la unidad por decisión (las claves que faltan valen 0). */
  rows: Partial<Record<ReadyDecisionKey, number>>;
  /** Cantidad de unidades con esta misma forma. */
  units: number;
};

/** Lo que la barra de confirmar promete, en UNIDADES (pacientes), salvo lo aclarado arriba para «No importar». */
export type ImportReadyCounts = {
  /** Pacientes que se crean (NEW, MERGED y cada «Separar»). */
  created: number;
  /** Pacientes que ya estaban y se completan (FILL). */
  filled: number;
  /** Pacientes que ya estaban, sin cambios (SAME). */
  same: number;
  /** Pacientes de un «Import deshecho» que se reactivan. */
  reactivated: number;
  /** Conflictos decididos que importan algo. */
  conflicts: number;
  /** Marcados «No importar» por el usuario. */
  notImported: number;
  /** «Ya importados» que quedan afuera (DISCARD propuesto por el sistema). */
  prevImportedSkipped: number;
};

const FILE_CONFLICTS: ReadonlySet<ImportConflict> = new Set<ImportConflict>(["DNI_NAME_FILE", "DOB_FILE"]);

const n = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function emptyReadyCounts(): ImportReadyCounts {
  return { created: 0, filled: 0, same: 0, reactivated: 0, conflicts: 0, notImported: 0, prevImportedSkipped: 0 };
}

export function readyCountsFrom(shapes: readonly ReadyUnitShape[]): ImportReadyCounts {
  const out = emptyReadyCounts();
  for (const s of shapes) {
    const units = n(s.units);
    if (units === 0 || s.kind === "ERROR") continue;
    let total = 0;
    for (const v of Object.values(s.rows)) total += n(v);
    if (total === 0) continue;
    const discard = n(s.rows.DISCARD);
    const live = total - discard;

    if (s.kind === "CONFLICT") {
      if (n(s.rows.NONE) > 0) continue; // sin decidir: lo frena `confirmBlocker`
      const perRow = s.conflict !== null && FILE_CONFLICTS.has(s.conflict);
      if (live > 0) out.conflicts += units;
      if (perRow) out.notImported += discard * units;
      else if (live === 0) out.notImported += units;
      continue;
    }

    if (live === 0) {
      if (s.prevImported) out.prevImportedSkipped += units;
      else out.notImported += units;
      continue;
    }

    switch (s.kind) {
      case "NEW":
        out.created += units;
        break;
      case "MERGED": {
        const split = n(s.rows.SPLIT);
        const rest = live - split;
        out.created += (split + (rest > 0 ? 1 : 0)) * units;
        break;
      }
      case "FILL":
        out.filled += units;
        break;
      case "SAME":
        if (s.noteFill === true) out.filled += units; // C-QF-IMP5: SAME con nota para escribir = «completó vacíos»
        else out.same += units;
        break;
      case "REACTIVATE":
        out.reactivated += units;
        break;
    }
  }
  return out;
}
