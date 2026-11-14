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
 *
 * F1 EJ-US (W2; C-EJ5, C-EJ6, §A.4):
 * - Peso (kg con coma, paso 0,5) y descanso (s) en la indicación. Al compartir se PRECARGAN los defaults del ejercicio
 *   elegido (mientras no se toquen esos campos) y se mandan SIEMPRE las dos claves: el server solo precarga si la clave
 *   falta, y «vacío» tiene que llegar como `null` (= sin peso / sin descanso).
 * - Sección «Compartir» (`exercise-share-ways.tsx`) en el cajón del compartido: portal, link, WhatsApp, «Compartir…»,
 *   abrir, imprimir, regenerar y desactivar. Al compartir uno nuevo el cajón NO se cierra: pasa a ese compartido y baja
 *   a «Compartir» (lo siguiente que se hace casi siempre es mandárselo).
 * - La fila suma «Link activo» y «Enviar» (abre el cajón directo en «Compartir»). «Quitar» avisa que el link también
 *   se apaga (EJ-XS lo limpia en el mismo UPDATE de la revocación).
 *
 * BC4 W3 · ARC-U-PAT (bc-design-arc §A-2, C-ARC3): los quitados son «Compartidos antes», agrupados por ejercicio (cada
 * revocación deja su fila: se muestra la última y cuántas veces se compartió), con «Volver a compartir» =
 * `reshareExercise({ id })` (una COPIA nueva con la misma indicación y sin link; la revocada queda como rastro). No se
 * ofrece si ya hay uno vivo del mismo ejercicio ni si el ejercicio se archivó: se dice por qué (el server igual lo frena).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { usePrefersReducedMotion } from "@/components/layout/ui-prefs-context";
import { useSaveAction } from "@/hooks/use-save-action";
import { listExercises } from "@/lib/exercises";
import type { ExerciseRow } from "@/lib/exercises-types";
import {
  listPatientExerciseShares,
  reshareExercise,
  revokeExerciseShare,
  shareExercise,
  updateExerciseSharePrescription,
} from "@/lib/patient-exercise-shares";
import { EXERCISE_SHARE_LIMITS, type StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import { formatRest } from "@/lib/exercise-link-logic";
import { Grid2, Section } from "./ui";
import {
  EXERCISE_SHARES_COPY as COPY,
  EXERCISE_SHARE_WAYS_COPY as WAYS_COPY,
  WEIGHT_KG_FIELD,
  exerciseDefaultsNote,
  prescriptionSummary,
  readPrescriptionForm,
  splitShares,
  weightRestInputs,
} from "./exercise-share-logic";
import { ExerciseShareWays } from "./exercise-share-ways";

const AR_DAY: Intl.DateTimeFormatOptions = {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "numeric",
  month: "short",
  year: "numeric",
};

/** `focus: "share"` = se abrió con «Enviar»: el cajón baja directo a la sección «Compartir». */
type DrawerState = { kind: "share" } | { kind: "edit"; row: StaffExerciseShareDTO; focus?: "share" } | null;

/** Lo que el picker sabe del ejercicio elegido (los defaults de peso y descanso se precargan, C-EJ5). */
type PickedExercise = Pick<ExerciseRow, "id" | "name" | "defaultWeightGrams" | "defaultRestSeconds">;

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
    const hadLink = row.publicLink != null;
    if (!(await confirm(COPY.revokeConfirm(row.exerciseName, hadLink)))) return;
    const out = await save.run(() => revokeExerciseShare({ id: row.id }), {
      key: `revoke:${row.id}`,
      success: hadLink ? COPY.revokedWithLink : COPY.revoked,
    });
    if (out.kind === "ok" || out.kind === "rejected") await load();
  };

  // «Volver a compartir» (§A-2): sin confirm (no apaga nada); la lista se pone al día con o sin éxito (ya había uno
  // vivo, se archivó el ejercicio: el copy del server sale en el toast).
  const reshare = async (row: StaffExerciseShareDTO) => {
    const out = await save.run(() => reshareExercise({ id: row.id }), {
      key: `reshare:${row.id}`,
      // La copia nace sin link: lo siguiente casi siempre es mandárselo, así que el toast ofrece «Enviar» (abre el cajón
      // de la copia directo en «Compartir», como al compartir uno nuevo).
      success: (data) => ({
        title: PREVIOUS_SHARES_COPY.reshared,
        action: { label: COPY.send, onClick: () => setDrawer({ kind: "edit", row: data, focus: "share" }) },
      }),
      errorTitle: PREVIOUS_SHARES_COPY.errorTitle,
    });
    if (out.kind === "ok" || out.kind === "rejected") await load();
  };

  const { live } = splitShares(rows ?? []);
  const previous = previousShares(rows ?? []);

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
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{row.exerciseName}</span>
                  {row.publicLink && <Tag tone="lime">{COPY.linkActive}</Tag>}
                </div>
                <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
                  {prescriptionSummary(row.prescription)} · desde el {new Date(row.sharedAt).toLocaleDateString("es-AR", AR_DAY)}
                  {row.sharedByName ? ` · ${row.sharedByName}` : ""}
                </div>
                {row.exerciseArchived && (
                  <div style={{ fontSize: 12, color: "var(--warn-fg)" }}>{COPY.archived}</div>
                )}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {!row.exerciseArchived && (
                  <Button
                    variant="ghost"
                    size="md"
                    disabled={save.busy}
                    aria-label={COPY.sendLabel(row.exerciseName)}
                    onClick={() => setDrawer({ kind: "edit", row, focus: "share" })}
                  >
                    {COPY.send}
                  </Button>
                )}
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

      {previous.length > 0 && (
        <PreviousSharesList
          items={previous}
          busyId={previous.find((p) => save.isBusy(`reshare:${p.row.id}`))?.row.id ?? null}
          disabled={save.busy}
          onReshare={(row) => void reshare(row)}
        />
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

export const PREVIOUS_SHARES_COPY = {
  title: (n: number) => `Compartidos antes (${n})`,
  intro: "El paciente ya no los ve. «Volver a compartir» lo comparte otra vez con la misma indicación.",
  reshare: "Volver a compartir",
  reshareLabel: (name: string) => `Volver a compartir ${name}`,
  busy: "Compartiendo…",
  reshared: "Ejercicio compartido de nuevo",
  errorTitle: "No pudimos volver a compartirlo",
  blockedLive: "Ya está compartido.",
  blockedArchived: "El ejercicio está archivado.",
  times: (n: number) => (n === 1 ? "" : ` · compartido ${n} veces`),
} as const;

/** Un ejercicio de «Compartidos antes»: el revocado más reciente, cuántas veces se compartió y si se puede volver a compartir. */
export type PreviousShare = {
  row: StaffExerciseShareDTO;
  times: number;
  canReshare: boolean;
  blocked: "live" | "archived" | null;
};

/**
 * Agrupa los revocados por `exerciseId` (cada revocación deja su fila, D-PP-20) y se queda con el último. Orden: el
 * quitado más reciente primero. `blocked`: «live» si hay uno vivo del mismo ejercicio (el server respondería «ya
 * compartido»), «archived» si el ejercicio se archivó (`notShareable`). Puro: lo fija [ARC-U-PAT9].
 */
export function previousShares(rows: readonly StaffExerciseShareDTO[]): PreviousShare[] {
  const liveIds = new Set(rows.filter((r) => r.revokedAt == null).map((r) => r.exerciseId));
  const latest = (r: StaffExerciseShareDTO) => r.revokedAt ?? r.sharedAt;
  const groups = new Map<string, { row: StaffExerciseShareDTO; times: number }>();
  for (const r of rows) {
    if (r.revokedAt == null) continue;
    const g = groups.get(r.exerciseId);
    if (!g) groups.set(r.exerciseId, { row: r, times: 1 });
    else {
      g.times += 1;
      if (latest(r) > latest(g.row)) g.row = r;
    }
  }
  return [...groups.values()]
    .map(({ row, times }): PreviousShare => {
      const blocked = liveIds.has(row.exerciseId) ? "live" : row.exerciseArchived ? "archived" : null;
      return { row, times, canReshare: blocked === null, blocked };
    })
    .sort((a, b) => (latest(a.row) < latest(b.row) ? 1 : latest(a.row) > latest(b.row) ? -1 : 0));
}

/** «Compartidos antes» (plegado, como los quitados de PP: nada se borra). Exportado para el render test. */
export function PreviousSharesList({
  items,
  busyId,
  disabled,
  onReshare,
}: {
  items: readonly PreviousShare[];
  busyId: string | null;
  disabled: boolean;
  onReshare: (row: StaffExerciseShareDTO) => void;
}) {
  return (
    <details data-testid="exercise-shares-revoked">
      <summary style={{ cursor: "pointer", fontSize: 12, color: "var(--navy-500)", minHeight: 32 }}>
        {PREVIOUS_SHARES_COPY.title(items.length)}
      </summary>
      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--navy-500)" }}>{PREVIOUS_SHARES_COPY.intro}</p>
      <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 6 }}>
        {items.map(({ row, times, canReshare, blocked }) => (
          <li
            key={row.id}
            data-testid="exercise-share-previous"
            style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12, color: "var(--navy-500)" }}
          >
            <div style={{ flex: 1, minWidth: 180 }}>
              <Tag tone="soft">{row.exerciseName}</Tag>{" "}
              compartido el {new Date(row.sharedAt).toLocaleDateString("es-AR", AR_DAY)}
              {row.revokedAt ? `, quitado el ${new Date(row.revokedAt).toLocaleDateString("es-AR", AR_DAY)}` : ""}
              {PREVIOUS_SHARES_COPY.times(times)}
            </div>
            {canReshare ? (
              <Button
                variant="ghost"
                size="md"
                disabled={disabled}
                busy={busyId === row.id}
                busyText={PREVIOUS_SHARES_COPY.busy}
                aria-label={PREVIOUS_SHARES_COPY.reshareLabel(row.exerciseName)}
                onClick={() => onReshare(row)}
              >
                {PREVIOUS_SHARES_COPY.reshare}
              </Button>
            ) : (
              <span>{blocked === "live" ? PREVIOUS_SHARES_COPY.blockedLive : PREVIOUS_SHARES_COPY.blockedArchived}</span>
            )}
          </li>
        ))}
      </ul>
    </details>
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
  // Al compartir uno nuevo el cajón sigue abierto sobre ESE compartido (F1 EJ-US): `sharedRow` lo vuelve «editar».
  const [sharedRow, setSharedRow] = useState<StaffExerciseShareDTO | null>(null);
  const editing = state.kind === "edit" ? state.row : sharedRow;
  const save = useSaveAction({ errorTo: "inline", errorTitle: "No se guardó" });
  const [picked, setPicked] = useState<PickedExercise | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [clientError, setClientError] = useState<string | null>(null);
  const error = clientError ?? save.error;
  const formRef = useRef<HTMLFormElement | null>(null);
  const waysRef = useRef<HTMLDivElement | null>(null);
  const { dirty, onFormInput, resetBaseline } = useFormDirty(formRef, { picked: picked?.id ?? null });
  const p = editing?.prescription;
  const reduced = usePrefersReducedMotion();

  // Peso y descanso controlados: al elegir un ejercicio se precargan sus defaults, salvo que ya los hayan escrito.
  const [wr, setWr] = useState(() => weightRestInputs(p));
  const touched = useRef({ weight: false, rest: false });
  const defaultsNote = !editing ? exerciseDefaultsNote(picked) : null;

  const pick = (ex: PickedExercise) => {
    setPicked(ex);
    setClientError(null);
    const d = weightRestInputs({ weightGrams: ex.defaultWeightGrams, restSeconds: ex.defaultRestSeconds });
    setWr((cur) => ({
      weightKg: touched.current.weight ? cur.weightKg : d.weightKg,
      restSeconds: touched.current.rest ? cur.restSeconds : d.restSeconds,
    }));
  };

  // «Enviar» desde la fila o recién compartido: bajar a «Compartir» y dejar el foco ahí (lector de pantalla incluido).
  const focusShare = state.kind === "edit" ? state.focus === "share" : sharedRow != null;
  useEffect(() => {
    if (!focusShare) return;
    // Un frame después: el Drawer ya puso su foco inicial (trap) y la sección ya está en su lugar (portal).
    const raf = window.requestAnimationFrame(() => {
      const el = waysRef.current;
      if (!el) return;
      el.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
      el.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
    // Solo al abrir o al pasar de «compartir» a «editar»: no perseguir el foco en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusShare, sharedRow?.id]);

  const submit = async (fd: FormData) => {
    if (save.busy) return;
    setClientError(null);
    setFieldErrors({});
    if (!editing && !picked) {
      setClientError(COPY.pickFirst);
      return;
    }
    const checked = readPrescriptionForm(fd);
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
      // Compartir uno nuevo no lleva toast: el banner de «Compartir» ya dice «Listo» en el mismo lugar donde se sigue.
      { success: editing ? COPY.updated : undefined }
    );
    if (out.kind === "ok") {
      if (editing) {
        onClose();
        await onSaved();
        return;
      }
      setSharedRow(out.data);
      setWr(weightRestInputs(out.data.prescription));
      await onSaved();
    } else if (out.kind === "rejected") {
      // Ya compartido / ya quitado / la indicación cambió: la lista de atrás se pone al día.
      await onSaved();
    }
  };

  // Después de pasar a «editar», lo guardado es la nueva foto del dirty-guard (el form quedó igual a lo compartido).
  useEffect(() => {
    if (sharedRow) resetBaseline();
  }, [sharedRow, resetBaseline]);

  const restN = /^\d+$/.test(wr.restSeconds.trim()) ? Number(wr.restSeconds.trim()) : null;
  const restHint =
    restN != null && restN > 60 && restN <= EXERCISE_SHARE_LIMITS.restSeconds.max ? `= ${formatRest(restN)}` : COPY.restHint;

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
        {!editing && <ExercisePickerSection picked={picked} onPick={pick} liveExerciseIds={liveExerciseIds} />}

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
            <KgField
              value={wr.weightKg}
              onChange={(v) => {
                touched.current.weight = true;
                setWr((cur) => ({ ...cur, weightKg: v }));
              }}
              error={fieldErrors.weightGrams?.[0]}
            />
            <FormField
              label={COPY.restLabel}
              name="restSeconds"
              type="number"
              min={EXERCISE_SHARE_LIMITS.restSeconds.min}
              max={EXERCISE_SHARE_LIMITS.restSeconds.max}
              placeholder={COPY.restPlaceholder}
              value={wr.restSeconds}
              onChange={(v) => {
                touched.current.rest = true;
                setWr((cur) => ({ ...cur, restSeconds: v }));
              }}
              hint={restHint}
              error={fieldErrors.restSeconds?.[0]}
            />
          </Grid2>
          {defaultsNote && (
            <p data-testid="exercise-share-defaults" style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>
              {defaultsNote}
            </p>
          )}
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
            {editing && !dirty ? "Cerrar" : "Cancelar"}
          </Button>
          <Button type="submit" variant="primary" disabled={save.busy} busy={save.isBusy()} busyText="Guardando…">
            {editing ? "Guardar indicación" : COPY.share}
          </Button>
        </div>
      </form>

      {/* Fuera del <form>: sus botones no envían la indicación ni ensucian el dirty-guard. */}
      {editing && editing.revokedAt == null && (
        <div ref={waysRef} tabIndex={-1} aria-label={WAYS_COPY.title} role="group" style={{ marginTop: 14, scrollMarginTop: 16, borderRadius: 14 }}>
          <Section title={WAYS_COPY.title}>
            <ExerciseShareWays
              share={editing}
              dirty={dirty}
              justShared={sharedRow != null && state.kind === "share"}
              onChanged={() => void onSaved()}
            />
          </Section>
        </div>
      )}
    </Drawer>
  );
}

/**
 * «Peso (kg)»: texto con teclado decimal (`inputMode`), porque `type="number"` no acepta la coma en todos los
 * navegadores y el kine escribe «2,5». Mismas clases que `FormField` (C-F2); el error viaja con la clave del schema.
 */
function KgField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const id = useId();
  const msgId = `${id}-msg`;
  return (
    <div className="k-field" style={{ minWidth: 0 }}>
      <label htmlFor={id} className="k-label" style={{ whiteSpace: "nowrap" }}>
        {COPY.weightLabel}
      </label>
      <input
        id={id}
        className="k-input"
        name={WEIGHT_KG_FIELD}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder={COPY.weightPlaceholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={msgId}
        aria-errormessage={error ? msgId : undefined}
      />
      <span id={msgId} className={error ? "k-field-error" : "k-hint"}>
        {error ?? COPY.weightHint}
      </span>
    </div>
  );
}

/** Búsqueda en la biblioteca visible del consultorio (solo ejercicios, sin archivados). */
function ExercisePickerSection({
  picked,
  onPick,
  liveExerciseIds,
}: {
  picked: PickedExercise | null;
  onPick: (ex: PickedExercise) => void;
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
              onClick={() =>
                onPick({
                  id: ex.id,
                  name: ex.name,
                  defaultWeightGrams: ex.defaultWeightGrams,
                  defaultRestSeconds: ex.defaultRestSeconds,
                })
              }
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
