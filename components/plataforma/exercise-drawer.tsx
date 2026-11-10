"use client";

/**
 * Global-catalog exercise editor (create / edit) — platform superadmin only.
 *
 * Extracted so BOTH surfaces can open the same editor:
 *   · Plataforma → Ejercicios (the admin table)
 *   · /biblioteca and /terapia-manual (superadmin clicking a catalog card)
 *
 * Edit mode lazily loads the full row (tags + media + article) through
 * `getGlobalExerciseForAdmin`, which is GLOBAL-only (`tenantId: null`) — a
 * tenant-private exercise has no global row, so callers must only open this for
 * catalog items.
 *
 * EV1-D: sin el checkbox «Plan Común/Pro»: desde EV0 `Exercise.isBasic` no
 * decide nada (`catalogScope` en lib/plan-gating.ts) y el server ya no lo
 * acepta. El link «Ver ficha completa» sale solo con `showFichaLink`: en
 * Plataforma el superadmin puede no tener consultorio (o tenerlo en Clínica
 * general, donde /biblioteca redirige), así que solo lo pide Biblioteca.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS } from "@/lib/path-hints";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { TagCombobox, type TagOption } from "@/components/ui/tag-combobox";
import { ensurePlatformTag } from "@/lib/tags-admin";
import {
  createGlobalExercise,
  updateGlobalExercise,
  archiveGlobalExercise,
  restoreGlobalExercise,
  hardDeleteGlobalExercise,
  getGlobalExerciseForAdmin,
} from "@/lib/exercises-admin";
import { MediaManager, type MediaItem } from "@/components/plataforma/media-manager";
import { ArticleEditor, type ArticleData } from "@/components/plataforma/article-editor";

type FullExercise = Awaited<ReturnType<typeof getGlobalExerciseForAdmin>>;

export function ExerciseDrawer({
  mode,
  exerciseId,
  tagOptions,
  onClose,
  showFichaLink = false,
}: {
  mode: "create" | "edit";
  exerciseId?: string;
  tagOptions: TagOption[];
  onClose: () => void;
  /** Muestra «Ver ficha completa → /biblioteca/<slug>». Solo desde Biblioteca (ver cabecera). */
  showFichaLink?: boolean;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  // CF5-Y: crear, guardar, archivar y borrar por el hook (un throw adentro de la transition async tiraba la pantalla al
  // error boundary y se perdía el formulario). §1d: crear/archivar/borrar cierran el drawer → toast; guardar en modo
  // edición deja el drawer abierto → «Guardado ✓» en el botón, sin toast. Re-render: (a) las actions revalidan la
  // lista de Plataforma/Biblioteca; el formulario abierto ya muestra lo que se escribió.
  const save = usePlatformSave({ errorTo: "inline" });
  const pending = save.busy;
  const error = save.error;

  // Full data for edit (media/article/current fields) — loaded lazily.
  const [full, setFull] = useState<FullExercise>(null);
  const [loading, setLoading] = useState(mode === "edit");
  const [tagSlugs, setTagSlugs] = useState<string[]>([]);
  const [kind, setKind] = useState<"EXERCISE" | "MANUAL_THERAPY">("EXERCISE");

  useEffect(() => {
    if (mode !== "edit" || !exerciseId) return;
    let alive = true;
    getGlobalExerciseForAdmin(exerciseId).then((ex) => {
      if (!alive) return;
      setFull(ex);
      setLoading(false);
      if (ex) {
        setTagSlugs(ex.tags.map((t) => t.tag.slug));
        setKind(ex.kind);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exerciseId, mode]);

  // Refetch after a media/article mutation so the (still-open) drawer shows the
  // fresh list. Only touches `full` — preserves the controlled base-form state.
  const reload = () => {
    if (exerciseId) getGlobalExerciseForAdmin(exerciseId).then(setFull);
  };

  const submit = (fd: FormData) => {
    if (save.busy) return;
    save.clearError();
    const base = {
      name: String(fd.get("name") ?? "").trim(),
      kind,
      difficulty: String(fd.get("difficulty") ?? "1"),
      // Send null (not "") for cleared numerics so updateGlobalExercise can
      // NULL a previously-set value (converting reps↔tiempo).
      defaultSets: fd.get("defaultSets") ? Number(fd.get("defaultSets")) : null,
      defaultReps: fd.get("defaultReps") ? Number(fd.get("defaultReps")) : null,
      durationSeconds: fd.get("durationSeconds") ? Number(fd.get("durationSeconds")) : null,
      description: String(fd.get("description") ?? ""),
      instructions: String(fd.get("instructions") ?? ""),
      cues: String(fd.get("cues") ?? ""),
      tagSlugs,
    };
    void save
      .run<unknown>(() => (mode === "create" ? createGlobalExercise(base) : updateGlobalExercise({ ...base, id: exerciseId })), {
        key: "save",
        errorTo: "both",
        errorTitle: "No se pudo guardar",
        success: mode === "create" ? "Ejercicio creado" : undefined,
      })
      .then((o) => {
        if (o.kind === "ok" && mode === "create") onClose();
      });
  };

  const doArchive = (archived: boolean) => {
    if (!exerciseId) return;
    void save
      .run(() => (archived ? archiveGlobalExercise(exerciseId) : restoreGlobalExercise(exerciseId)), {
        key: "archive",
        errorTo: "toast",
        success: archived ? "Archivado" : "Restaurado",
      })
      .then((o) => {
        if (o.kind === "ok") onClose();
      });
  };

  const doDelete = async () => {
    if (!exerciseId) return;
    const ok = await confirm({
      title: "Borrar ejercicio",
      message:
        "Se borra definitivamente. Si está usado en planes o diagnósticos, no se podrá (archivalo en su lugar).",
      confirmLabel: "Borrar",
      tone: "danger",
    });
    if (!ok) return;
    const o = await save.run(() => hardDeleteGlobalExercise(exerciseId), {
      key: "delete",
      errorTo: "toast",
      success: "Ejercicio borrado",
    });
    if (o.kind === "ok") onClose();
  };

  const ex = full;
  // Edit mode where the row didn't resolve = not a global catalog exercise.
  const missing = mode === "edit" && !loading && !ex;

  return (
    <Drawer
      open
      onClose={onClose}
      title={mode === "create" ? "Nuevo ejercicio" : "Editar ejercicio"}
      // Fits the 3-up Series/Reps/Tiempo row plus the media + article editors.
      width={600}
    >
      {loading ? (
        <div style={{ padding: 20, color: "var(--navy-500)", fontSize: 13 }}>Cargando…</div>
      ) : missing ? (
        <div style={{ display: "grid", gap: 12, padding: 4 }}>
          <p style={{ fontSize: 13, color: "var(--navy-700)", margin: 0, lineHeight: 1.5 }}>
            Este ejercicio no pertenece al catálogo global, así que no se edita desde acá.
          </p>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cerrar
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          {showFichaLink && mode === "edit" && ex && (
            <a
              href={`/biblioteca/${ex.slug}`}
              style={{
                justifySelf: "start",
                fontSize: 12,
                fontWeight: 600,
                color: "var(--sky-700)",
                textDecoration: "none",
              }}
            >
              Ver ficha completa →
            </a>
          )}
          <form action={submit} onInput={() => save.markEdited("save")} style={{ display: "grid", gap: 12 }}>
            <FormField label="Nombre" name="name" required defaultValue={ex?.name ?? ""} />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <label style={{ fontSize: 12, display: "grid", gap: 6 }}>
                <span style={{ fontWeight: 600, color: "var(--navy-500)" }}>Tipo</span>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "EXERCISE" | "MANUAL_THERAPY")}
                  style={selectStyle}
                >
                  <option value="EXERCISE">Ejercicio</option>
                  <option value="MANUAL_THERAPY">Terapia manual / maniobra</option>
                </select>
              </label>
              <FormField
                label="Dificultad (1-5)"
                name="difficulty"
                type="number"
                defaultValue={String(ex?.difficulty ?? 1)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
              <FormField
                label="Series"
                name="defaultSets"
                type="number"
                defaultValue={ex?.defaultSets != null ? String(ex.defaultSets) : ""}
                hint="opcional"
              />
              <FormField
                label="Reps"
                name="defaultReps"
                type="number"
                defaultValue={ex?.defaultReps != null ? String(ex.defaultReps) : ""}
                hint="opcional"
              />
              <FormField
                label="Tiempo (s)"
                name="durationSeconds"
                type="number"
                defaultValue={ex?.durationSeconds != null ? String(ex.durationSeconds) : ""}
                hint="opcional"
              />
            </div>

            <div style={{ fontSize: 12, display: "grid", gap: 6 }}>
              <span style={{ fontWeight: 600, color: "var(--navy-500)" }}>Categorías / tags</span>
              <TagCombobox
                suggestions={tagOptions}
                value={tagSlugs}
                onChange={(v) => {
                  setTagSlugs(v);
                  save.markEdited("save");
                }}
                onCreate={async (label) => {
                  // BO3-E: action de Plataforma (`requirePlatformAdmin`), no `ensureTag` del consultorio: un
                  // superadmin sin consultorio propio no tiene Actor y el alta del tag fallaba.
                  const r = await ensurePlatformTag(label);
                  if (!r.ok) {
                    toast.error("No se pudo crear la categoría", { description: r.error });
                    return null;
                  }
                  return r.data;
                }}
              />
              <span style={{ fontSize: 10.5, color: "var(--navy-300)" }}>
                Grupo muscular, elementos, disciplina… Creá categorías nuevas en <PathHintLink hint={PATH_HINTS["plataforma/tags"]} />.
              </span>
            </div>

            <FormField as="textarea" label="Descripción" name="description" defaultValue={ex?.description ?? ""} />
            <FormField
              as="textarea"
              label="Instrucciones (markdown)"
              name="instructions"
              defaultValue={ex?.instructions ?? ""}
            />
            <FormField as="textarea" label="Cues / coaching" name="cues" defaultValue={ex?.cues ?? ""} />

            {error && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 10,
                  background: "var(--danger-bg)",
                  color: "var(--danger-fg)",
                  fontSize: 12,
                }}
              >
                {error}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
                Cancelar
              </Button>
              <Button type="submit" variant="primary" disabled={pending} busy={save.isBusy("save")} busyText="Guardando…">
                {mode === "edit" && save.justSaved("save") ? "Guardado ✓" : mode === "create" ? "Crear" : "Guardar"}
              </Button>
            </div>
          </form>

          {mode === "edit" && ex && (
            <>
              <section style={{ display: "grid", gap: 8 }}>
                <h3 style={sectionH}>Media</h3>
                <MediaManager
                  exerciseId={ex.id}
                  media={ex.media.map(
                    (m): MediaItem => ({
                      id: m.id,
                      type: m.type,
                      url: m.url,
                      caption: m.caption,
                      order: m.order,
                    }),
                  )}
                  onChanged={reload}
                />
              </section>

              <section style={{ display: "grid", gap: 8 }}>
                <h3 style={sectionH}>Ejercicio completo (artículo)</h3>
                <ArticleEditor
                  exerciseId={ex.id}
                  article={
                    ex.article
                      ? ({
                          title: ex.article.title,
                          subtitle: ex.article.subtitle,
                          focus: ex.article.focus,
                          readingMinutes: ex.article.readingMinutes,
                          bodyMarkdown: ex.article.bodyMarkdown,
                          references: ex.article.references,
                        } satisfies ArticleData)
                      : null
                  }
                  onChanged={reload}
                />
              </section>

              <section
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 8,
                  borderTop: "1px solid rgba(15,30,51,0.08)",
                  paddingTop: 14,
                }}
              >
                {ex.archivedAt ? (
                  <Button type="button" variant="ghost" onClick={() => doArchive(false)} disabled={pending} busy={save.isBusy("archive")} busyText="Restaurando…">
                    Restaurar
                  </Button>
                ) : (
                  <Button type="button" variant="ghost" onClick={() => doArchive(true)} disabled={pending} busy={save.isBusy("archive")} busyText="Archivando…">
                    Archivar
                  </Button>
                )}
                <button
                  type="button"
                  onClick={() => void doDelete()}
                  disabled={pending}
                  aria-busy={save.isBusy("delete") || undefined}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--danger-fg)",
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {save.isBusy("delete") ? "Borrando…" : "Borrar definitivamente"}
                </button>
              </section>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

const selectStyle: React.CSSProperties = {
  marginTop: 0,
  padding: "10px 12px",
  borderRadius: 12,
  background: "rgba(255,255,255,0.95)",
  border: "1px solid rgba(15,30,51,0.08)",
  width: "100%",
  fontSize: 14,
  color: "var(--navy-900)",
};

const sectionH: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  color: "var(--navy-300)",
  margin: 0,
};
