"use client";

/**
 * BC1 · IMP-UI2b · C-IMP7: «Al importar se elige UN profesional para todas las filas O «Consultorio común».»
 *
 * Se guarda al elegir (como un switch: sin toast de éxito; si el server lo rechaza, vuelve a lo guardado y sale el
 * error). Los controles se apagan mientras hay una escritura en vuelo (`save.busy` compartido), así un segundo cambio
 * nunca se pierde contra la compuerta de `useSaveAction`.
 *
 * Optimista con versión: lo elegido se muestra mientras la prop del server siga siendo la de antes del guardado; cuando
 * el refresh trae una versión nueva, manda la prop (que ya es lo guardado, o lo que cambió otra pestaña).
 *
 * También en COMMITTING (`setImportAssignment` lo acepta): si el profesional elegido deja de atender a mitad, el tramo
 * frena con «El profesional elegido ya no atiende…» y la salida es elegir otro acá y retomar.
 */
import { useId, useState } from "react";
import { setImportAssignment } from "@/lib/patient-import";
import { IMPORT_ASSIGN_COPY } from "@/lib/patient-import/copy";
import { COMMIT_COPY } from "./commit-copy";
import { useImportCommit } from "./commit-provider";
import s from "./commit.module.css";

const COMMON = "__common__";

export function AssignmentStep({
  version,
  assignPractitionerId,
  practitioners,
}: {
  version: number;
  assignPractitionerId: string | null;
  practitioners: { id: string; name: string }[];
}) {
  const { batchId, save, version: currentVersion, setVersion, refresh } = useImportCommit();
  const [optimistic, setOptimistic] = useState<{ at: number; value: string } | null>(null);
  const saved = assignPractitionerId ?? COMMON;
  const value = optimistic && optimistic.at === version ? optimistic.value : saved;
  const isCommon = value === COMMON;
  // El profesional guardado puede haber dejado de atender: el select muestra el primero disponible pero el radio
  // sigue en «Un profesional» y el tramo avisa (el server es la barrera).
  const pickedId = isCommon ? (practitioners[0]?.id ?? "") : value;
  const disabled = save.busy;
  const name = useId();
  const selectId = useId();

  function choose(next: string) {
    if (next === value || save.busy) return;
    setOptimistic({ at: version, value: next });
    void save
      .run(
        async () => {
          const r = await setImportAssignment(batchId, next === COMMON ? null : next, currentVersion());
          if (r.ok) {
            setVersion(r.data.version);
            refresh();
          }
          return r;
        },
        { key: "assign" },
      )
      .then((o) => {
        if (o.kind !== "ok") setOptimistic(null);
      });
  }

  const pickedName = practitioners.find((p) => p.id === pickedId)?.name;

  return (
    <fieldset className={s.choices} disabled={disabled}>
      <legend className="k-sr-only">{IMPORT_ASSIGN_COPY.title}</legend>
      <label className={s.choice} data-on={isCommon || undefined}>
        <input type="radio" name={name} checked={isCommon} onChange={() => choose(COMMON)} />
        <span className={s.choiceText}>
          <span className={s.choiceLabel}>{IMPORT_ASSIGN_COPY.common}</span>
          <span className={s.choiceHint}>{IMPORT_ASSIGN_COPY.commonHint}</span>
        </span>
      </label>

      {practitioners.length > 0 ? (
        <div className={s.choice} data-on={!isCommon || undefined}>
          <label className={s.choiceRow}>
            <input type="radio" name={name} checked={!isCommon} onChange={() => choose(pickedId)} />
            <span className={s.choiceText}>
              <span className={s.choiceLabel}>{COMMIT_COPY.assignOnePractitioner}</span>
              <span className={s.choiceHint}>
                {!isCommon && pickedName ? COMMIT_COPY.assignSavedTo(pickedName) : IMPORT_ASSIGN_COPY.practitionerHint}
              </span>
            </span>
          </label>
          <label htmlFor={selectId} className="k-sr-only">
            {COMMIT_COPY.assignPickPractitioner}
          </label>
          <select
            id={selectId}
            className={`k-input ${s.choiceSelect}`}
            value={pickedId}
            onChange={(e) => choose(e.target.value)}
          >
            {practitioners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className={s.note}>{COMMIT_COPY.assignNoPractitioners}</p>
      )}
      <p className={s.note}>{IMPORT_ASSIGN_COPY.existingUntouched}</p>
    </fieldset>
  );
}
