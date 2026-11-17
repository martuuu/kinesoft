"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { TagCombobox, type TagOption } from "@/components/ui/tag-combobox";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { useSaveAction } from "@/hooks/use-save-action";
import { createExercise, ensureTag } from "@/lib/exercises";
import tapStyles from "@/components/biblioteca/biblioteca.module.css";
import {
  AudienceField,
  EXERCISE_FORM_COPY,
  ExerciseDefaultsFields,
  ExerciseVideoField,
  readAudience,
  readExerciseDefaults,
  videoFieldState,
} from "@/components/biblioteca/exercise-editor-drawer";
import type { ExerciseAudience } from "@/lib/exercise-audience";
import s from "@/components/biblioteca/exercise-editor-drawer.module.css";

/**
 * [PF1.2-planes-bib] Alta de ejercicio / maniobra propia.
 *
 * Antes era un overlay armado a mano dentro de `biblioteca-client.tsx` (sin foco atrapado, sin Esc, sin dirty-guard,
 * cada campo con el contorno de foco apagado). AGENTS §5: los formularios de carga van en `Drawer` con dirty-guard, con
 * `FormField` (44 px, foco de `.k-input`). Vive en su archivo para que la página lo baje con `next/dynamic` recién al
 * abrirlo (C-PF2): arrastra `TagCombobox` y las actions de alta.
 *
 * F1 EJ-UE: suma el video de YouTube (validado en vivo, C-EJ1) y el peso y descanso por defecto (C-EJ5; solo
 * ejercicios: una maniobra no se comparte con peso). Las fotos NO van en el alta: se suben contra un ejercicio que ya
 * existe (la clave de Storage lleva su id, C-EJ2). Por eso, al crear, el Drawer no se cierra: muestra «Listo» y ofrece
 * seguir con «Agregar fotos», que abre el editor del ejercicio nuevo en su detalle (`?editar=fotos`).
 *
 * CF6a · EJP-U1 (C-EJP13, D-CF6-A17): «¿Quién lo ve?» arranca en «Todo el consultorio» y viaja como `audience`
 * (también para maniobras, D-CF6-A18). En el alta no se confirma «Solo yo»: todavía nadie más lo ve, no se le saca nada a
 * nadie.
 */
export function CreateExerciseDrawer({
  tags,
  onClose,
  kind = "EXERCISE",
}: {
  tags: TagOption[];
  onClose: () => void;
  kind?: "EXERCISE" | "MANUAL_THERAPY";
}) {
  // CF5-F: el alta pasa por `useSaveAction` (antes una transition async sin try: un throw de red tiraba «Algo salió mal» y se
  // perdía todo lo cargado). Error inline arriba de los botones; éxito = toast y se cierra el Drawer (§1d).
  const save = useSaveAction({ errorTo: "inline" });
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [availableTags, setAvailableTags] = useState(tags);
  const formRef = useRef<HTMLFormElement>(null);
  const [video, setVideo] = useState("");
  const [weight, setWeight] = useState("");
  const [rest, setRest] = useState("");
  const [audience, setAudience] = useState<ExerciseAudience>("TENANT");
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  /** El alta salió: el Drawer pasa a «Listo» con el paso siguiente (fotos). */
  const [created, setCreated] = useState<{ slug: string; name: string } | null>(null);
  const router = useRouter();
  // `rest` en `extra`: los chips rápidos lo cambian sin un `input` que burbujee hasta el form.
  const { dirty, onFormInput } = useFormDirty(formRef, { tags: selectedTags, rest });
  const manual = kind === "MANUAL_THERAPY";
  const noun = manual ? "maniobra" : "ejercicio";
  const fieldError = (k: string): string | undefined => localErrors[k] ?? save.fieldErrors?.[k]?.[0];

  const onCreateTag = async (label: string) => {
    const created = await ensureTag(label, "GOAL");
    setAvailableTags((s) => (s.find((t) => t.slug === created.slug) ? s : [...s, created]));
    return created;
  };

  const submit = (form: FormData) => {
    if (save.busy) return;
    save.clearError();
    // Video, peso y descanso se validan ACÁ (mismas reglas que el server) para marcar el campo sin ir a la red.
    const videoState = videoFieldState(video);
    const defaults = manual
      ? ({ ok: true, defaultWeightGrams: null, defaultRestSeconds: null } as const)
      : readExerciseDefaults({ weight, rest });
    const errs: Record<string, string> = {};
    if (videoState.tone === "error") errs.videoUrl = videoState.message;
    if (!defaults.ok) Object.assign(errs, defaults.fieldErrors);
    setLocalErrors(errs);
    if (!defaults.ok || videoState.tone === "error") return;
    const name = String(form.get("name") ?? "").trim();
    void save
      .run(
        () =>
          createExercise({
            name: String(form.get("name") ?? ""),
            description: String(form.get("description") ?? "") || undefined,
            difficulty: Number(form.get("difficulty")) || 1,
            defaultSets: Number(form.get("defaultSets")) || 3,
            defaultReps: Number(form.get("defaultReps")) || 12,
            equipment: String(form.get("equipment") ?? "") || undefined,
            muscleGroups: String(form.get("muscleGroups") ?? "") || undefined,
            cues: String(form.get("cues") ?? "") || undefined,
            instructions: String(form.get("instructions") ?? "") || undefined,
            tagSlugs: selectedTags,
            kind,
            videoUrl: videoState.url,
            defaultWeightGrams: defaults.defaultWeightGrams,
            defaultRestSeconds: defaults.defaultRestSeconds,
            audience: readAudience(form),
          }),
        // Sin toast: el Drawer queda abierto con la confirmación «Listo» (más visible que un toast, y trae el paso
        // siguiente).
        { key: "create" }
      )
      .then((out) => {
        // EV2-Z (PF-0d): `createExercise` revalida /biblioteca y /terapia-manual (+ tags): la lista nueva llega por
        // props (re-render (a)), sin segundo render.
        if (out.kind === "ok") setCreated({ slug: out.data.slug, name });
      });
  };

  const goToPhotos = () => {
    if (!created) return;
    onClose();
    router.push(`/biblioteca/${encodeURIComponent(created.slug)}?editar=fotos`);
  };

  if (created) {
    return (
      <Drawer open onClose={onClose} title={manual ? "Nueva maniobra" : "Nuevo ejercicio"} width={560}>
        <div className={`${s.done} ${tapStyles.tapScope}`} role="status">
          <div className={s.doneFan} aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <p className={s.doneTitle}>{`«${created.name}» ya está en tu biblioteca`}</p>
          <p className={s.doneText}>
            Sumale fotos verticales con cada paso: tus pacientes las van a ver en el portal y en el link que les compartas.
          </p>
          <div className={s.doneActions}>
            <Button type="button" variant="ghost" onClick={onClose}>
              Listo
            </Button>
            <Button type="button" variant="primary" onClick={goToPhotos} autoFocus>
              Agregar fotos
            </Button>
          </div>
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer open onClose={onClose} title={manual ? "Nueva maniobra" : "Nuevo ejercicio"} dirty={dirty} width={560}>
      <form ref={formRef} action={submit} onInput={onFormInput} onChange={onFormInput} className={tapStyles.tapScope} style={{ display: "grid", gap: 12 }}>
        <FormField
          label="Nombre"
          name="name"
          required
          placeholder={manual ? "Movilización de rótula" : "Sentadilla búlgara"}
          error={fieldError("name")}
        />
        <FormField label="Grupo muscular" name="muscleGroups" placeholder="Cuádriceps, glúteo" />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 10 }}>
          <FormField label="Series" name="defaultSets" type="number" min={1} max={10} defaultValue={3} />
          <FormField label="Repeticiones" name="defaultReps" type="number" min={1} max={100} defaultValue={12} />
          <FormField label="Dificultad" name="difficulty" type="number" min={1} max={5} defaultValue={1} tooltip="De 1 a 5" />
        </div>
        <FormField label="Equipo" name="equipment" placeholder="Banda, foam roller" />
        <FormField label="Descripción" name="description" as="textarea" rows={3} />
        <FormField label="Indicaciones para el paciente" name="cues" as="textarea" rows={2} />
        <ExerciseVideoField value={video} onChange={setVideo} error={fieldError("videoUrl")} />
        {!manual && (
          <div className={s.section}>
            {/* ZB-18: sin título, «Se cargan solos…» quedaba pegado al video y se leía como parte de él. */}
            <span className="k-label">Por defecto al compartir</span>
            <p className={s.sectionHint}>{EXERCISE_FORM_COPY.defaultsHint}</p>
            <ExerciseDefaultsFields
              weight={weight}
              onWeight={setWeight}
              rest={rest}
              onRest={setRest}
              errors={{ defaultWeightGrams: fieldError("defaultWeightGrams"), defaultRestSeconds: fieldError("defaultRestSeconds") }}
            />
          </div>
        )}
        <div className="k-field">
          <span className="k-label">Etiquetas</span>
          <TagCombobox
            suggestions={availableTags}
            value={selectedTags}
            onChange={setSelectedTags}
            onCreate={onCreateTag}
            placeholder="Escribí y tocá Enter para crear una etiqueta"
          />
        </div>
        <AudienceField value={audience} onChange={setAudience} disabled={save.busy} />

        {save.error && (
          <p role="alert" style={{ margin: 0, padding: 10, borderRadius: 10, background: "var(--danger-bg)", color: "var(--danger-fg)", fontSize: 13 }}>
            {save.error}
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" busy={save.isBusy("create")} busyText="Creando…">
            {`Crear ${noun}`}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
