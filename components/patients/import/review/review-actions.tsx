"use client";

/**
 * BC1 · IMP-UI2a: la isla cliente de la vista previa. Todo lo demás de `import-review.tsx` es server-rendered (tabla,
 * pestañas y paginación por `Link`); acá solo viven los botones que escriben con `setImportDecisions`.
 *
 * Por qué UN `useSaveAction` compartido por contexto y no uno por botón: cada decisión sube `version` del lote y la
 * siguiente tiene que mandar la nueva. Con un hook por tarjeta, mientras la primera decisión todavía se está
 * refrescando, un clic en OTRA tarjeta saldría con la versión vieja y el server respondería «Alguien más cambió esta
 * importación». Con uno solo, `busy` deshabilita todos los botones hasta que se pinta el árbol nuevo (el
 * `router.refresh()` corre adentro de la transition del hook), y la versión que devolvió el server queda en un ref.
 *
 * `router.refresh()`: las actions de import NO hacen `revalidatePath` (el lote no es una ruta cacheada), así que sin
 * refresh la página seguiría mostrando la decisión vieja.
 *
 * CF6d (QF-UR, C-QF-IMP3): la nota de cada fila (`setImportRowNote`) también sube `version` del lote, así que va por
 * el MISMO guardado y la misma versión que las decisiones (`saveNote`). Con un `useSaveAction` propio del Drawer, una
 * nota guardada justo antes de una decisión (o al revés) dejaba a la segunda con la versión vieja → «Alguien más cambió
 * esta importación».
 */
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import type { SaveOutcome } from "@/hooks/use-save-action";
import { setImportDecisions, setImportRowNote } from "@/lib/patient-import";
import { ACCEPT_SUGGESTIONS, type ImportDecisionsInput, type ImportVersionResult } from "@/lib/patient-import-types";
import { IMPORT_COPY } from "@/lib/patient-import/copy";
import type { ImportConflict, ImportDecision } from "@/lib/patient-import/types";
import { useOptionalImportCommit } from "@/components/patients/import/commit/commit-provider";
import { REVIEW_COPY, decisionLabel, toggleItems } from "./review-logic";
import styles from "./import-review.module.css";

type ReviewSave = {
  decide(input: ImportDecisionsInput, key: string, success?: string): void;
  /**
   * Nota de una fila (C-QF-IMP3). `raw` va CRUDO: el server normaliza (`normalizeOfficeNote`) y `""` = borrar.
   * `willClear` (lo que da la normalización en el cliente) solo elige el toast. El error vuelve en el `SaveOutcome`
   * (`errorTo: "none"`): lo pinta el Drawer, que queda abierto.
   */
  saveNote(rowNumber: number, raw: string, willClear: boolean): Promise<SaveOutcome<ImportVersionResult>>;
  busy: boolean;
  isBusy(key: string): boolean;
};

const ReviewSaveContext = createContext<ReviewSave | null>(null);

export function ReviewSaveProvider({
  batchId,
  version,
  children,
}: {
  batchId: string;
  version: number;
  children: ReactNode;
}) {
  const router = useRouter();
  // En la página del lote hay un `ImportCommitProvider` arriba: se comparte su compuerta y su versión (ver
  // `useOptionalImportCommit`). Los hooks se llaman siempre, en el mismo orden; solo cambia cuál se usa.
  const outer = useOptionalImportCommit();
  const ownSave = useSaveAction();
  const save = outer?.save ?? ownSave;
  // La versión más nueva conocida: la del server (prop, después del refresh) o la que devolvió la última decisión.
  const versionRef = useRef(version);
  useEffect(() => {
    if (version > versionRef.current) versionRef.current = version;
  }, [version]);
  const currentVersion = () => (outer ? Math.max(outer.version(), versionRef.current) : versionRef.current);
  const rememberVersion = (v: number) => {
    if (v > versionRef.current) versionRef.current = v;
    outer?.setVersion(v);
  };

  // Sin `useMemo`: `save.busy` cambia en cada guardado y los botones TIENEN que re-pintarse con él.
  const value: ReviewSave = {
    decide(input, key, success) {
      void save.run(
        async () => {
          const r = await setImportDecisions(batchId, input, currentVersion());
          if (r.ok) {
            rememberVersion(r.data.version);
            // refresh-ok: setImportDecisions no revalida (el lote no es una ruta cacheada); sin esto la tabla no cambia.
            router.refresh();
          }
          return r;
        },
        { key, success },
      );
    },
    saveNote(rowNumber, raw, willClear) {
      return save.run(
        async () => {
          const r = await setImportRowNote(batchId, rowNumber, raw, currentVersion());
          if (r.ok) {
            rememberVersion(r.data.version);
            // refresh-ok: setImportRowNote no revalida (staging del lote, sin ruta cacheada); sin esto «Con nota» no cambia.
            router.refresh();
          }
          return r;
        },
        {
          key: noteSaveKey(rowNumber),
          success: willClear ? REVIEW_COPY.noteCleared : REVIEW_COPY.noteSaved,
          errorTo: "none",
        },
      );
    },
    busy: save.busy,
    isBusy: (key) => save.isBusy(key),
  };

  return <ReviewSaveContext.Provider value={value}>{children}</ReviewSaveContext.Provider>;
}

/** `key` del botón «Guardar» del Drawer de la nota de la fila `rowNumber` («Guardando…» en ese y en ningún otro). */
export function noteSaveKey(rowNumber: number): string {
  return `note:${rowNumber}`;
}

export function useReviewSave(): ReviewSave {
  const ctx = useContext(ReviewSaveContext);
  if (!ctx) throw new Error("ReviewSaveProvider falta arriba de los controles de la vista previa");
  return ctx;
}

/**
 * Elegir una opción entre varias (conflictos, filas para revisar). La elegida queda marcada (`aria-pressed`) y
 * volver a tocarla no hace nada: borrar la decisión de un conflicto lo devolvería a «Sin decidir», que nunca es lo
 * que alguien quiere al tocar la opción que ya eligió.
 */
export function DecisionChoices({
  label,
  options,
  current,
  suggested,
  conflict,
  rowNumbers,
  keyPrefix,
}: {
  label: string;
  options: ImportDecision[];
  current: ImportDecision | null;
  suggested: ImportDecision | null;
  conflict: ImportConflict | null;
  rowNumbers: number[];
  keyPrefix: string;
}) {
  const s = useReviewSave();
  return (
    <div role="group" aria-label={label} className={styles.choices}>
      {options.map((d) => {
        const on = current === d;
        const key = `${keyPrefix}:${d}`;
        const isSuggested = current === null && suggested === d;
        return (
          <Button
            key={d}
            type="button"
            size="sm"
            variant={on ? "dark" : "ghost"}
            aria-pressed={on}
            className={styles.choice}
            busy={s.isBusy(key)}
            busyText="Guardando…"
            disabled={s.busy}
            data-suggested={isSuggested ? "" : undefined}
            onClick={() => {
              if (on) return;
              s.decide(
                rowNumbers.map((rowNumber) => ({ rowNumber, decision: d })),
                key,
              );
            }}
          >
            {decisionLabel(d, conflict)}
            {isSuggested && <span className={styles.suggestedMark}>{REVIEW_COPY.suggested}</span>}
          </Button>
        );
      })}
    </div>
  );
}

/**
 * Un interruptor de una sola decisión con su vuelta atrás: «No importar» ↔ «Volver a incluir» (unidad; en «Ya
 * importados» la vuelta atrás es «Completar vacíos») o «Separar» ↔ «Volver a unificar» (fila de un unificado). La
 * vuelta atrás manda `null` para TODAS las filas en juego (`toggleItems`): en un unificado borrar la decisión es por fila
 * (`setImportDecisions`), así que mandar solo la líder dejaría el resto sin importar.
 */
export function DecisionToggle({
  decision,
  active,
  activeLabel,
  undoLabel,
  rowNumbers,
  keyPrefix,
  ariaLabel,
}: {
  decision: ImportDecision;
  active: boolean;
  activeLabel: string;
  undoLabel: string;
  rowNumbers: number[];
  keyPrefix: string;
  ariaLabel: string;
}) {
  const s = useReviewSave();
  const key = `${keyPrefix}:${active ? "undo" : decision}`;
  return (
    <span className={styles.toggle}>
      {active && <span className={styles.pillMuted}>{activeLabel}</span>}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={`${active ? undoLabel : decisionLabel(decision, null)} · ${ariaLabel}`}
        busy={s.isBusy(key)}
        busyText="Guardando…"
        disabled={s.busy}
        onClick={() => s.decide(toggleItems(rowNumbers, decision, active), key)}
      >
        {active ? undoLabel : decisionLabel(decision, null)}
      </Button>
    </span>
  );
}

/** «Aceptar sugerencias»: el server copia la sugerencia a cada conflicto sin decidir (sin mandar filas). */
export function AcceptSuggestionsButton() {
  const s = useReviewSave();
  const key = "accept-suggestions";
  return (
    <Button
      type="button"
      size="sm"
      variant="lime"
      busy={s.isBusy(key)}
      busyText="Guardando…"
      disabled={s.busy}
      onClick={() => s.decide(ACCEPT_SUGGESTIONS, key, REVIEW_COPY.acceptedSuggestions)}
    >
      {IMPORT_COPY.acceptSuggestions}
    </Button>
  );
}
