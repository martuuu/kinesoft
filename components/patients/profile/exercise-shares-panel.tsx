"use client";

/**
 * PP-STAFF2 (W3, plan §33 §5.5; D-PP-19, D-PP-20): panel «Ejercicios compartidos» del perfil. Ejercicios para hacer en
 * casa FUERA del plan (`PatientExerciseShare`, M27): el paciente los ve en el portal.
 *
 * - Lista: vivos arriba; los quitados (revocados) plegados en un `<details>` (nada se borra: D-PP-20).
 * - «Compartir ejercicio» y «Editar indicación» abren un Drawer con dirty-guard; «Quitar» pide `useConfirm`.
 * - Toda escritura por `useSaveAction` (AGENTS §5). Errores = `result.error` tal cual (ya es copy de XS).
 * - Quién: lo monta el perfil `full` con el módulo `ejercicios` (`canShareExercises`); la barrera es la action.
 * - Picker: `listExercises({ kind: "EXERCISE" })` = el catálogo VISIBLE del consultorio (`gate.visibility`, sin
 *   archivados ni maniobras), el mismo filtro que acepta `shareExercise` (un Kine Individual no ve los globales).
 *   Va en el propio Drawer y no con `ExerciseSearchPicker` (un Modal arriba de un Drawer, y mezcla maniobras).
 *
 * Diferido con `next/dynamic` desde el perfil: zod (schema de la prescripción), el Drawer y la búsqueda no entran al
 * first load de `/pacientes/[id]`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { useSaveAction } from "@/hooks/use-save-action";
import { listExercises } from "@/lib/exercises";
import type { ExerciseRow } from "@/lib/exercises-types";
import {
  listPatientExerciseShares,
  revokeExerciseShare,
  shareExercise,
  updateExerciseSharePrescription,
} from "@/lib/patient-exercise-shares";
import { EXERCISE_SHARE_LIMITS, type StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import { Grid2, Section } from "./ui";
import {
  EXERCISE_SHARES_COPY as COPY,
  prescriptionFromForm,
  prescriptionSummary,
  splitShares,
  validatePrescription,
} from "./exercise-share-logic";

const AR_DAY: Intl.DateTimeFormatOptions = {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "numeric",
  month: "short",
  year: "numeric",
};

type DrawerState = { kind: "share" } | { kind: "edit"; row: StaffExerciseShareDTO } | null;

export function ExerciseSharesPanel({ patientId }: { patientId: string }) {
  const [rows, setRows] = useState<StaffExerciseShareDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<DrawerState>(null);
  const confirm = useConfirm();
  const save = useSaveAction();

  // Re-render después de guardar (diseño §1d (c)): cada escritura recarga la lista.
  const load = useCallback(async () => {
    try {
      const r = await listPatientExerciseShares({ patientId, includeRevoked: true });
      if (r.ok) {
        setRows(r.data);
        setLoadError(null);
      } else {
        setRows([]);
        setLoadError(r.error);
      }
    } catch {
      setLoadError(COPY.loadFailed);
    }
  }, [patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (row: StaffExerciseShareDTO) => {
    if (!(await confirm(COPY.revokeConfirm(row.exerciseName)))) return;
    const out = await save.run(() => revokeExerciseShare({ id: row.id }), {
      key: `revoke:${row.id}`,
      success: COPY.revoked,
    });
    if (out.kind === "ok" || out.kind === "rejected") await load();
  };

  const { live, revoked } = splitShares(rows ?? []);

  return (
    <Card
      glass
      role="region"
      aria-label={COPY.title}
      data-testid="exercise-shares-panel"
      style={{ padding: 18, display: "grid", gap: 12, marginTop: 12 }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 15 }}>{COPY.title}</h2>
          <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--navy-500)" }}>{COPY.intro}</p>
        </div>
        {/* INT-W3: `md` (44 px) y no `sm` (40 px fuera del celular): el audit de MB2 (`mb2-tap-audit`, 768 y tablet
            forzado) marcó «Compartir ejercicio» como target nuevo < 44 px en el perfil. Lo mismo las acciones de la fila. */}
        <Button variant="primary" size="md" onClick={() => setDrawer({ kind: "share" })} disabled={rows === null}>
          {COPY.share}
        </Button>
      </div>

      {loadError && (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
          {loadError}
        </p>
      )}

      {rows !== null && live.length === 0 && !loadError && (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)" }}>{COPY.empty}</p>
      )}

      {live.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {live.map((row) => (
            <li
              key={row.id}
              data-testid="exercise-share-row"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                flexWrap: "wrap",
                padding: "10px 12px",
                borderRadius: 12,
                border: "1px solid var(--navy-100, rgba(15,30,51,0.08))",
              }}
            >
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{row.exerciseName}</div>
                <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
                  {prescriptionSummary(row.prescription)} · desde el {new Date(row.sharedAt).toLocaleDateString("es-AR", AR_DAY)}
                  {row.sharedByName ? ` · ${row.sharedByName}` : ""}
                </div>
                {row.exerciseArchived && (
                  <div style={{ fontSize: 12, color: "var(--warn-fg)" }}>{COPY.archived}</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button variant="ghost" size="md" disabled={save.busy} onClick={() => setDrawer({ kind: "edit", row })}>
                  {COPY.edit}
                </Button>
                <Button
                  variant="ghost"
                  size="md"
                  disabled={save.busy}
                  busy={save.isBusy(`revoke:${row.id}`)}
                  busyText="Quitando…"
                  onClick={() => void revoke(row)}
                >
                  {COPY.revoke}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {revoked.length > 0 && (
        <details data-testid="exercise-shares-revoked">
          <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--navy-500)", minHeight: 32 }}>
            {COPY.revokedSummary(revoked.length)}
          </summary>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 4 }}>
            {revoked.map((row) => (
              <li key={row.id} style={{ fontSize: 12, color: "var(--navy-500)" }}>
                <Tag tone="soft">{row.exerciseName}</Tag>{" "}
                compartido el {new Date(row.sharedAt).toLocaleDateString("es-AR", AR_DAY)}
                {row.revokedAt ? `, quitado el ${new Date(row.revokedAt).toLocaleDateString("es-AR", AR_DAY)}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}

      {drawer && (
        <ExerciseShareDrawer
          patientId={patientId}
          state={drawer}
          liveExerciseIds={new Set(live.map((r) => r.exerciseId))}
          onClose={() => setDrawer(null)}
          onSaved={load}
        />
      )}
    </Card>
  );
}

export function ExerciseShareDrawer({
  patientId,
  state,
  liveExerciseIds,
  onClose,
  onSaved,
}: {
  patientId: string;
  state: Exclude<DrawerState, null>;
  liveExerciseIds: ReadonlySet<string>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const editing = state.kind === "edit" ? state.row : null;
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No se guardó" });
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [clientError, setClientError] = useState<string | null>(null);
  const error = clientError ?? save.error;
  const formRef = useRef<HTMLFormElement | null>(null);
  const { dirty, onFormInput } = useFormDirty(formRef, { picked: picked?.id ?? null });
  const p = editing?.prescription;

  const submit = async (fd: FormData) => {
    if (save.busy) return;
    setClientError(null);
    setFieldErrors({});
    if (!editing && !picked) {
      setClientError(COPY.pickFirst);
      return;
    }
    const checked = validatePrescription(prescriptionFromForm(fd));
    if (!checked.ok) {
      setFieldErrors(checked.fieldErrors);
      return;
    }
    const out = await save.run(
      () =>
        editing
          ? updateExerciseSharePrescription({
              id: editing.id,
              expectedUpdatedAt: editing.updatedAt,
              prescription: checked.value,
            })
          : shareExercise({ patientId, exerciseId: picked!.id, prescription: checked.value }),
      { success: editing ? COPY.updated : COPY.shared }
    );
    if (out.kind === "ok") {
      onClose();
      await onSaved();
    } else if (out.kind === "rejected") {
      // Ya compartido / ya quitado / la indicación cambió: la lista de atrás se pone al día.
      await onSaved();
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      dirty={dirty}
      width={520}
      title={editing ? `${COPY.edit} · ${editing.exerciseName}` : COPY.share}
    >
      <form
        ref={formRef}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
        onInput={onFormInput}
        onChange={onFormInput}
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        {!editing && (
          <ExercisePickerSection
            picked={picked}
            onPick={(ex) => {
              setPicked(ex);
              setClientError(null);
            }}
            liveExerciseIds={liveExerciseIds}
          />
        )}

        <Section title={COPY.prescriptionTitle}>
          <p style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>{COPY.prescriptionHint}</p>
          <Grid2>
            <FormField
              label="Series"
              name="sets"
              type="number"
              min={EXERCISE_SHARE_LIMITS.sets.min}
              max={EXERCISE_SHARE_LIMITS.sets.max}
              defaultValue={p?.sets ?? ""}
              error={fieldErrors.sets?.[0]}
            />
            <FormField
              label="Repeticiones"
              name="reps"
              type="number"
              min={EXERCISE_SHARE_LIMITS.reps.min}
              max={EXERCISE_SHARE_LIMITS.reps.max}
              defaultValue={p?.reps ?? ""}
              error={fieldErrors.reps?.[0]}
            />
          </Grid2>
          <Grid2>
            <FormField
              label="Tiempo (segundos)"
              name="durationSeconds"
              type="number"
              min={EXERCISE_SHARE_LIMITS.durationSeconds.min}
              max={EXERCISE_SHARE_LIMITS.durationSeconds.max}
              defaultValue={p?.durationSeconds ?? ""}
              error={fieldErrors.durationSeconds?.[0]}
            />
            <FormField
              label="Frecuencia"
              name="frequency"
              placeholder="Ej: 3 veces por semana"
              defaultValue={p?.frequency ?? ""}
              error={fieldErrors.frequency?.[0]}
            />
          </Grid2>
          <FormField
            as="textarea"
            label="Indicación para el paciente"
            name="instructions"
            placeholder="Cómo hacerlo, qué evitar…"
            defaultValue={p?.instructions ?? ""}
            error={fieldErrors.instructions?.[0]}
          />
        </Section>

        {error && (
          <div
            role="alert"
            style={{ padding: 10, borderRadius: 10, background: "var(--danger-bg)", color: "var(--danger-fg)", fontSize: 12 }}
          >
            {error}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={save.busy} busy={save.isBusy()} busyText="Guardando…">
            {editing ? "Guardar indicación" : COPY.share}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}

/** Búsqueda en la biblioteca visible del consultorio (solo ejercicios, sin archivados). */
function ExercisePickerSection({
  picked,
  onPick,
  liveExerciseIds,
}: {
  picked: { id: string; name: string } | null;
  onPick: (ex: { id: string; name: string }) => void;
  liveExerciseIds: ReadonlySet<string>;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ExerciseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  useEffect(() => {
    setLoading(true);
    const mine = ++seq.current;
    const t = setTimeout(() => {
      listExercises({ q: q.trim() || undefined, kind: "EXERCISE" })
        .then((rows) => {
          if (mine === seq.current) setResults(rows.slice(0, 30));
        })
        .catch(() => {
          if (mine === seq.current) setResults([]);
        })
        .finally(() => {
          if (mine === seq.current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <Section title="Ejercicio">
      {/* Sin `name`: la búsqueda no es un dato del formulario (no ensucia el dirty-guard). */}
      <FormField label={COPY.searchLabel} value={q} onChange={setQ} placeholder={COPY.searchPlaceholder} />
      {picked && (
        <p style={{ margin: 0, fontSize: 13 }}>
          Elegido: <strong>{picked.name}</strong>
        </p>
      )}
      <div
        role="listbox"
        aria-label="Ejercicios"
        className="k-scroll"
        style={{ display: "grid", gap: 6, maxHeight: 280, overflowY: "auto" }}
      >
        {results.map((ex) => {
          const taken = liveExerciseIds.has(ex.id);
          const on = picked?.id === ex.id;
          return (
            <button
              key={ex.id}
              type="button"
              role="option"
              aria-selected={on}
              disabled={taken}
              onClick={() => onPick({ id: ex.id, name: ex.name })}
              style={{
                textAlign: "left",
                minHeight: 44,
                padding: "8px 12px",
                borderRadius: 12,
                border: `1px solid ${on ? "var(--sky-700)" : "rgba(31,79,190,0.15)"}`,
                background: on ? "rgba(31,79,190,0.08)" : "transparent",
                cursor: taken ? "not-allowed" : "pointer",
                opacity: taken ? 0.55 : 1,
                fontSize: 13,
              }}
            >
              <strong>{ex.name}</strong>
              {taken ? <span style={{ color: "var(--navy-500)" }}> · ya compartido</span> : null}
              {ex.muscleGroups ? (
                <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)" }}>{ex.muscleGroups}</span>
              ) : null}
            </button>
          );
        })}
        {loading && <div style={{ fontSize: 12, color: "var(--navy-500)", textAlign: "center" }}>Buscando…</div>}
        {!loading && results.length === 0 && (
          <div style={{ fontSize: 12, color: "var(--navy-500)", padding: 12, textAlign: "center" }}>{COPY.noResults}</div>
        )}
      </div>
    </Section>
  );
}
