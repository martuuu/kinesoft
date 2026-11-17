"use client";

/**
 * F1 EJ-UE · «Editar ejercicio»: el editor de un ejercicio PROPIO del consultorio (§A.5 REQ3 mínimo, C-EJ1, C-EJ3,
 * C-EJ5, C-EJ12).
 *
 * - Lo baja la página del detalle con `next/dynamic` recién al tocar «Editar» (y lo precarga en hover/foco): arrastra
 *   `TagCombobox`, las actions de edición y, adentro, el cargador de fotos (otro `next/dynamic`: recorte con canvas).
 * - Drawer con dirty-guard (`useFormDirty`) y `useSaveAction`. El guardado es un PARCHE (`updateOwnExercise`): solo
 *   viajan los campos que cambiaron, así dos personas que tocan cosas distintas no se pisan los textos; el CAS
 *   (`expectedUpdatedAt` = `version` de la lectura) igual rebota si alguien guardó en el medio, y ahí se ofrece
 *   «Actualizar la página» en vez de reintentar a ciegas (el server ya dijo que lo que hay es otra versión).
 * - «Fotos» = `<ImageManager>` de EJ-UI (contrato literal de W2) FUERA del `<form>`: guarda cada foto en el momento
 *   con sus propias actions (no entra en el dirty-guard ni en el CAS: las imágenes no mueven `Exercise.updatedAt`) y
 *   sus botones no pueden caer como `submit` del formulario.
 * - «Archivar» confirma con `useConfirm` ANTES de `save.run` (CF5-ZF6: un diálogo abierto adentro de la transition se
 *   cuelga).
 *
 * Las piezas de «Video» y «Peso y descanso por defecto» se exportan para el alta (`create-exercise-drawer.tsx`): mismo
 * copy, mismas reglas y la misma validación en vivo en los dos lugares.
 *
 * CF6a · EJP-U1 (C-EJP13 / C-EJP14, D-CF6-A13 / A17): «¿Quién lo ve?» (`AudienceField`) también se exporta para el
 * alta. En el editor (`editorAudienceMode`): el autor elige libre (`isMine`); un no autor (el Titular o el Co-titular
 * que administra lo de alguien que ya no está) solo ve el campo si el ejercicio es «Solo yo», y únicamente para
 * ABRIRLO («Solo yo» deshabilitado): INT-W2 W2-REV-2 hizo que el server rechace que un no autor lo cierre, y W3-REV-1
 * que sin esto un «Solo yo» huérfano quedaba cerrado para siempre (Bordes de §A.4 y QA (7) de §A: el Titular «lo edita
 * y lo abre»). Pasar a «Solo yo» confirma con `useConfirm` ANTES de `save.run` (`saveAfterAudienceConfirm`).
 */
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Drawer, DRAWER_FOOTER_ATTR } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { TagCombobox, type TagOption } from "@/components/ui/tag-combobox";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { IconAlert, IconCheckCircle } from "@/components/ui/icons";
import { useSaveAction } from "@/hooks/use-save-action";
import { archiveOwnExercise, ensureTag, updateOwnExercise } from "@/lib/exercises";
import {
  EXERCISE_DEFAULT_REST_SECONDS_MAX,
  EXERCISE_EDIT_COPY,
  normalizeExerciseVideoUrl,
  type UpdateOwnExerciseInput,
} from "@/lib/exercises-types";
import type { ExerciseImageDTO } from "@/lib/exercise-images-types";
import { formatRest, gramsToKgInput, parseKg } from "@/lib/exercise-link-logic";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import {
  EXERCISE_AUDIENCE_COPY,
  EXERCISE_AUDIENCE_LABEL,
  isExerciseAudience,
  type ExerciseAudience,
} from "@/lib/exercise-audience";
import tapStyles from "@/components/biblioteca/biblioteca.module.css";
import s from "./exercise-editor-drawer.module.css";

const loadImageManager = () => import("@/components/biblioteca/image-manager");
const ImageManager = dynamic(() => loadImageManager().then((m) => m.ImageManager), {
  ssr: false,
  loading: () => <div className={s.photosLoading} aria-hidden="true" />,
});

// ─── Piezas puras (exportadas para el alta y para [EJ-UE1]) ───────────────────────────────────────────────────────

/** Chips rápidos del descanso (C-EJ5: 1..900 s). Los cuatro que más se indican; cualquier otro se escribe. */
export const REST_PRESETS = [30, 45, 60, 90] as const;

export const EXERCISE_FORM_COPY = {
  restInvalid: `El descanso va en segundos enteros, de 1 a ${EXERCISE_DEFAULT_REST_SECONDS_MAX} (15 min).`,
  nameRequired: "Poné un nombre.",
  numberInvalid: "Tiene que ser un número entero.",
  videoIdle: "Pegá el link de un video de YouTube. Se ve debajo de las fotos.",
  videoOk: "Video de YouTube listo.",
  defaultsHint: "Se cargan solos cuando lo compartís con un paciente; ahí los podés cambiar.",
} as const;

export type ParseRestResult = { ok: true; seconds: number | null } | { ok: false; error: string };

/** «60», «60 s», «60s» → 60; vacío → null (sin descanso). Enteros 1..900 (CHECK de M31). */
export function parseRestSeconds(raw: string | null | undefined): ParseRestResult {
  const t = (raw ?? "").trim().toLowerCase().replace(/\s*s(eg)?$/, "").trim();
  if (t === "") return { ok: true, seconds: null };
  if (!/^\d{1,4}$/.test(t)) return { ok: false, error: EXERCISE_FORM_COPY.restInvalid };
  const n = Number(t);
  if (n < 1 || n > EXERCISE_DEFAULT_REST_SECONDS_MAX) return { ok: false, error: EXERCISE_FORM_COPY.restInvalid };
  return { ok: true, seconds: n };
}

export type ExerciseDefaultsDraft = { weight: string; rest: string };
export type ExerciseDefaultsResult =
  | { ok: true; defaultWeightGrams: number | null; defaultRestSeconds: number | null }
  | { ok: false; fieldErrors: { defaultWeightGrams?: string; defaultRestSeconds?: string } };

/** Lo que se escribió en «Peso» (kg con coma, paso 0,5) y «Descanso» (s) → lo que espera el server (g y s). */
export function readExerciseDefaults(d: ExerciseDefaultsDraft): ExerciseDefaultsResult {
  const w = parseKg(d.weight);
  const r = parseRestSeconds(d.rest);
  if (w.ok && r.ok) return { ok: true, defaultWeightGrams: w.grams, defaultRestSeconds: r.seconds };
  return {
    ok: false,
    fieldErrors: {
      ...(w.ok ? {} : { defaultWeightGrams: w.error }),
      ...(r.ok ? {} : { defaultRestSeconds: r.error }),
    },
  };
}

export type VideoFieldState =
  | { tone: "idle"; message: string; url: null }
  | { tone: "ok"; message: string; url: string }
  | { tone: "error"; message: string; url: null };

/** Validación en vivo del link (C-EJ1): el mismo `normalizeExerciseVideoUrl` que corre en el server. */
export function videoFieldState(raw: string | null | undefined): VideoFieldState {
  const r = normalizeExerciseVideoUrl(raw);
  if (!r.ok) return { tone: "error", message: r.error, url: null };
  if (r.url === null) return { tone: "idle", message: EXERCISE_FORM_COPY.videoIdle, url: null };
  return { tone: "ok", message: EXERCISE_FORM_COPY.videoOk, url: r.url };
}

/** Lo que el editor necesita del ejercicio (sale de `getExercise`; ver la página del detalle). */
export type ExerciseEditorExercise = {
  id: string;
  slug: string;
  kind: "EXERCISE" | "MANUAL_THERAPY";
  /** Token del CAS (`getExercise().version`). */
  version: string;
  name: string;
  description: string | null;
  difficulty: number;
  defaultSets: number | null;
  defaultReps: number | null;
  equipment: string | null;
  muscleGroups: string | null;
  cues: string | null;
  instructions: string | null;
  videoUrl: string | null;
  defaultWeightGrams: number | null;
  defaultRestSeconds: number | null;
  /** Etiquetas actuales sin las de disciplina (esas las cura Plataforma y el server no las toca). */
  tags: TagOption[];
  /** CF6a · C-EJP6 (`getExercise().audience` / `.isMine`): qué ofrece «¿Quién lo ve?» (`editorAudienceMode`). */
  audience: ExerciseAudience;
  isMine: boolean;
};

/**
 * CF6a · «¿Quién lo ve?» en el editor (W2-REV-2 + W3-REV-1):
 *  - `author`: el autor, los dos radios;
 *  - `openOnly`: un no autor (el editor solo se monta con `canEdit`, o sea Titular/Co-titular frente a un autor que ya
 *    no administra) sobre un «Solo yo»: puede ABRIRLO, no cerrarlo (el server devuelve `noAuthor` al cierre);
 *  - `hidden`: un no autor sobre uno que ya es «Todo el consultorio» (no hay nada que pueda cambiar).
 */
export type EditorAudienceMode = "author" | "openOnly" | "hidden";

export function editorAudienceMode(ex: Pick<ExerciseEditorExercise, "audience" | "isMine">): EditorAudienceMode {
  if (ex.isMine === true) return "author";
  return ex.audience === "AUTHOR" ? "openOnly" : "hidden";
}

/** Lo que hay en el formulario al guardar (todo texto, como sale del DOM). */
export type ExerciseEditorDraft = {
  name: string;
  description: string;
  difficulty: string;
  defaultSets: string;
  defaultReps: string;
  equipment: string;
  muscleGroups: string;
  cues: string;
  instructions: string;
  videoUrl: string;
  weight: string;
  rest: string;
  tagSlugs: string[];
  /** CF6a: el radio de «¿Quién lo ve?» (solo existe si el editor lo mostró: `editorAudienceMode` ≠ `hidden`). */
  audience?: ExerciseAudience;
};

export type ExercisePatch = Omit<UpdateOwnExerciseInput, "id" | "expectedUpdatedAt">;
export type BuildPatchResult =
  | { ok: true; patch: ExercisePatch; changed: boolean }
  | { ok: false; fieldErrors: Record<string, string> };

const TEXT_FIELDS = ["description", "equipment", "muscleGroups", "cues", "instructions"] as const;

/** «» → null; si no, entero (o NaN si no lo es). */
function intOrNull(raw: string): number | null {
  const t = raw.trim();
  if (t === "") return null;
  return /^-?\d+$/.test(t) ? Number(t) : Number.NaN;
}

/**
 * [EJ-UE1] El parche de `updateOwnExercise`: SOLO lo que cambió respecto de la lectura. Un texto vaciado viaja como
 * `null` (borra); el video viaja canónico (o `null` para sacarlo); `tagSlugs` solo si el conjunto cambió (presente =
 * conjunto completo, y re-mandar el mismo sumaría las automáticas sin que nadie lo pidiera). Los rangos finos (largo
 * de textos, 1..10 series) los valida zod en el server y vuelven por `fieldErrors`.
 */
export function buildExercisePatch(initial: ExerciseEditorExercise, d: ExerciseEditorDraft): BuildPatchResult {
  const fieldErrors: Record<string, string> = {};
  const patch: ExercisePatch = {};

  const name = d.name.trim();
  if (name === "") fieldErrors.name = EXERCISE_FORM_COPY.nameRequired;
  else if (name !== initial.name) patch.name = name;

  for (const k of TEXT_FIELDS) {
    const next = d[k].trim() || null;
    if (next !== ((initial[k] ?? "").trim() || null)) patch[k] = next;
  }

  const difficulty = intOrNull(d.difficulty);
  if (difficulty === null || Number.isNaN(difficulty)) fieldErrors.difficulty = EXERCISE_FORM_COPY.numberInvalid;
  else if (difficulty !== initial.difficulty) patch.difficulty = difficulty;

  for (const k of ["defaultSets", "defaultReps"] as const) {
    const v = intOrNull(d[k]);
    if (v !== null && Number.isNaN(v)) fieldErrors[k] = EXERCISE_FORM_COPY.numberInvalid;
    else if (v !== initial[k]) patch[k] = v;
  }

  const video = videoFieldState(d.videoUrl);
  if (video.tone === "error") fieldErrors.videoUrl = video.message;
  else if (video.url !== initial.videoUrl) patch.videoUrl = video.url;

  const defaults = readExerciseDefaults({ weight: d.weight, rest: d.rest });
  if (!defaults.ok) Object.assign(fieldErrors, defaults.fieldErrors);
  else {
    if (defaults.defaultWeightGrams !== initial.defaultWeightGrams) patch.defaultWeightGrams = defaults.defaultWeightGrams;
    if (defaults.defaultRestSeconds !== initial.defaultRestSeconds) patch.defaultRestSeconds = defaults.defaultRestSeconds;
  }

  const before = new Set(initial.tags.map((t) => t.slug));
  const after = new Set(d.tagSlugs);
  if (before.size !== after.size || [...after].some((x) => !before.has(x))) patch.tagSlugs = [...after];

  // CF6a · la audiencia viaja solo si cambió (el server audita el cambio): el autor, en cualquier sentido (W2-REV-2); un
  // no autor, solo para ABRIR un «Solo yo» (W3-REV-1; cerrarlo el server lo rechaza con `noAuthor`).
  const mode = editorAudienceMode(initial);
  if (d.audience && d.audience !== initial.audience) {
    if (mode === "author" || (mode === "openOnly" && d.audience === "TENANT")) patch.audience = d.audience;
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, patch, changed: Object.keys(patch).length > 0 };
}

/** Los errores del server que piden recargar (otra versión, o ya archivado): no tiene sentido reintentar lo mismo. */
export function needsReload(error: string | null | undefined): boolean {
  return (
    error === EXERCISE_EDIT_COPY.stale || error === EXERCISE_EDIT_COPY.archived || error === EXERCISE_EDIT_COPY.alreadyArchived
  );
}

/** El radio «¿Quién lo ve?» de un FormData: ausente o fuera del CHECK de M37 = «Todo el consultorio» (D-CF6-A17). */
export function readAudience(form: FormData): ExerciseAudience {
  const v = form.get("audience");
  return isExerciseAudience(v) ? v : "TENANT";
}

/**
 * C-EJP13 / C-EJP14: si el parche CIERRA el ejercicio («Solo yo»), primero `confirm` con `confirmToAuthor` y, solo si
 * acepta, `run` (el `save.run` del editor). Devuelve `null` si canceló, sin llamar a `run`. Abrirlo («Todo el
 * consultorio») no pregunta: no le saca nada a nadie. El diálogo va ANTES de `save.run` (CF5-ZF6: abierto adentro de
 * la transition se cuelga).
 */
export async function saveAfterAudienceConfirm<T>(
  patch: ExercisePatch,
  exerciseName: string,
  confirm: (o: ConfirmOptions) => Promise<boolean>,
  run: () => Promise<T>
): Promise<T | null> {
  if (patch.audience === "AUTHOR") {
    const ok = await confirm({
      title: `«${exerciseName}» pasa a «${EXERCISE_AUDIENCE_LABEL.AUTHOR}»`,
      message: EXERCISE_AUDIENCE_COPY.confirmToAuthor,
      confirmLabel: "Dejarlo solo para mí",
    });
    if (!ok) return null;
  }
  return run();
}

// ─── Piezas de formulario compartidas con el alta ─────────────────────────────────────────────────────────────────

/** C-EJP13: la leyenda y el hint de cada radio de «¿Quién lo ve?» (los labels son `EXERCISE_AUDIENCE_LABEL`). */
export const AUDIENCE_FIELD_COPY = {
  legend: "¿Quién lo ve?",
  /**
   * ZB-2 (CF6a; W3-REV-2 + EJP-U1-D1): el de «Solo yo» antes decía «Visible solo para vos (y para el Titular…)», que se
   * leía raro cuando lo lee el Titular, y «Nadie más lo puede sumar», que era falso (Titular y Co-titular lo cargan).
   */
  hint: {
    TENANT: "Lo ve todo el equipo en la biblioteca y lo puede sumar a sus planes.",
    AUTHOR: "El resto del equipo no lo ve en la biblioteca ni lo puede sumar a sus planes. El Titular y el Co-titular lo ven igual.",
  },
  /**
   * W3-REV-1 (`openOnly`): el hint de «Solo yo», deshabilitado, para el Titular/Co-titular que administra lo de alguien
   * que se fue. Mismo «ya no está en el consultorio» que `EXERCISE_AUDIENCE_COPY.clinicOwned`; dice que abrir no tiene
   * vuelta para él (el server rechaza el cierre de un no autor). ZB-3: sin «cerrarlo», que era jerga.
   */
  hintAuthorLocked:
    "Lo eligió quien lo creó, que ya no está en el consultorio. Podés pasarlo a «Todo el consultorio»; después no vas a poder volver a «Solo yo».",
} as const satisfies { legend: string; hint: Record<ExerciseAudience, string>; hintAuthorLocked: string };

/** El orden de los radios: primero el default del alta (D-CF6-A17). */
const AUDIENCE_ORDER = ["TENANT", "AUTHOR"] as const satisfies readonly ExerciseAudience[];

/**
 * C-EJP13 · «¿Quién lo ve?»: `fieldset` con dos radios nativos (`name="audience"`, entran al FormData y al dirty-guard
 * del formulario que lo contiene). Controlado: el padre guarda la elección. `openOnly` (W3-REV-1): «Solo yo» queda
 * deshabilitado con su hint propio; solo se puede abrir.
 */
export function AudienceField({
  value,
  onChange,
  disabled,
  openOnly,
}: {
  value: ExerciseAudience;
  onChange: (v: ExerciseAudience) => void;
  disabled?: boolean;
  openOnly?: boolean;
}) {
  const id = useId();
  return (
    <fieldset className={s.audience} disabled={disabled}>
      <legend className="k-label">{AUDIENCE_FIELD_COPY.legend}</legend>
      <div className={s.audienceOptions}>
        {AUDIENCE_ORDER.map((a) => {
          const hintId = `${id}-${a}`;
          const locked = openOnly === true && a === "AUTHOR";
          return (
            <label key={a} className={s.audienceOption} data-locked={locked ? "" : undefined}>
              <input
                type="radio"
                name="audience"
                value={a}
                checked={value === a}
                disabled={locked || undefined}
                onChange={() => onChange(a)}
                aria-describedby={hintId}
              />
              <span className={s.audienceText}>
                <span className={s.audienceLabel}>{EXERCISE_AUDIENCE_LABEL[a]}</span>
                <span id={hintId} className={s.audienceHint}>
                  {locked ? AUDIENCE_FIELD_COPY.hintAuthorLocked : AUDIENCE_FIELD_COPY.hint[a]}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Link de YouTube con validación en vivo. Controlado: el padre guarda el texto (entra en el FormData por `name`). */
export function ExerciseVideoField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Error del server (gana sobre el estado en vivo). */
  error?: string;
}) {
  const id = useId();
  const state = videoFieldState(value);
  const message = error ?? state.message;
  const tone = error ? "error" : state.tone;
  return (
    <div className="k-field" style={{ minWidth: 0 }}>
      <label htmlFor={id} className="k-label">
        Video de YouTube
      </label>
      <input
        id={id}
        name="videoUrl"
        type="url"
        inputMode="url"
        className="k-input"
        placeholder="https://www.youtube.com/watch?v=…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={tone === "error" ? true : undefined}
        aria-describedby={`${id}-state`}
      />
      <p
        id={`${id}-state`}
        className={`${s.videoState} ${tone === "ok" ? s.videoOk : tone === "error" ? s.videoErr : s.videoIdle}`}
        aria-live="polite"
      >
        {tone === "ok" && <IconCheckCircle size={16} />}
        {tone === "error" && <IconAlert size={16} />}
        <span>{message}</span>
      </p>
    </div>
  );
}

/** «Peso» (kg con coma) y «Descanso» (s, con chips rápidos). Controlados; entran al FormData como `weight` / `rest`. */
export function ExerciseDefaultsFields({
  weight,
  onWeight,
  rest,
  onRest,
  errors,
}: {
  weight: string;
  onWeight: (v: string) => void;
  rest: string;
  onRest: (v: string) => void;
  errors?: { defaultWeightGrams?: string; defaultRestSeconds?: string };
}) {
  const wid = useId();
  const rid = useId();
  const w = parseKg(weight);
  const r = parseRestSeconds(rest);
  // El error se muestra recién cuando el texto ya no puede ser un número a medio escribir («2,» todavía no es error).
  const weightErr = errors?.defaultWeightGrams ?? (!w.ok && !/[.,]$/.test(weight.trim()) ? w.error : undefined);
  const restErr = errors?.defaultRestSeconds ?? (!r.ok ? r.error : undefined);
  const restHint = r.ok && r.seconds !== null && r.seconds > 60 ? `= ${formatRest(r.seconds)}` : "Entre series.";
  return (
    <div className={s.grid2}>
      <div className="k-field" style={{ minWidth: 0 }}>
        <label htmlFor={wid} className="k-label">
          Peso
        </label>
        <div className={s.suffixWrap}>
          <input
            id={wid}
            name="weight"
            className="k-input"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Ej.: 2,5"
            value={weight}
            onChange={(e) => onWeight(e.target.value)}
            aria-invalid={weightErr ? true : undefined}
            aria-describedby={`${wid}-msg`}
          />
          <span className={s.suffix} aria-hidden="true">
            kg
          </span>
        </div>
        {weightErr ? (
          <p id={`${wid}-msg`} className="k-field-error" role="alert">
            {weightErr}
          </p>
        ) : (
          <p id={`${wid}-msg`} className="k-hint">
            De a medio kilo. Vacío = sin peso.
          </p>
        )}
      </div>

      <div className="k-field" style={{ minWidth: 0 }}>
        <label htmlFor={rid} className="k-label">
          Descanso
        </label>
        <div className={s.suffixWrap}>
          <input
            id={rid}
            name="rest"
            className="k-input"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Ej.: 60"
            value={rest}
            onChange={(e) => onRest(e.target.value)}
            aria-invalid={restErr ? true : undefined}
            aria-describedby={`${rid}-msg`}
          />
          <span className={s.suffix} aria-hidden="true">
            s
          </span>
        </div>
        <div className={s.chips} role="group" aria-label="Descanso rápido">
          {REST_PRESETS.map((sec) => {
            const on = r.ok && r.seconds === sec;
            return (
              <button
                key={sec}
                type="button"
                className={s.chip}
                aria-pressed={on}
                // Tocar el que ya está elegido lo saca (vuelve a «sin descanso»).
                onClick={() => onRest(on ? "" : String(sec))}
              >
                {sec} s
              </button>
            );
          })}
        </div>
        {restErr ? (
          <p id={`${rid}-msg`} className="k-field-error" role="alert">
            {restErr}
          </p>
        ) : (
          <p id={`${rid}-msg`} className="k-hint">
            {restHint}
          </p>
        )}
      </div>
    </div>
  );
}

// ─── El Drawer ─────────────────────────────────────────────────────────────────────────────────────────────────────

function readDraft(form: HTMLFormElement, tagSlugs: string[], audience: ExerciseAudience | undefined): ExerciseEditorDraft {
  const fd = new FormData(form);
  const v = (k: string) => String(fd.get(k) ?? "");
  return {
    name: v("name"),
    description: v("description"),
    difficulty: v("difficulty"),
    defaultSets: v("defaultSets"),
    defaultReps: v("defaultReps"),
    equipment: v("equipment"),
    muscleGroups: v("muscleGroups"),
    cues: v("cues"),
    instructions: v("instructions"),
    videoUrl: v("videoUrl"),
    weight: v("weight"),
    rest: v("rest"),
    tagSlugs,
    audience,
  };
}

export function ExerciseEditorDrawer({
  exercise,
  images,
  tagSuggestions,
  onClose,
}: {
  exercise: ExerciseEditorExercise;
  /** `getExercise().editorImages`: el conjunto COMPLETO (con `url: ""` en las que no se pudieron firmar). */
  images: ExerciseImageDTO[];
  tagSuggestions: TagOption[];
  onClose: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const save = useSaveAction({ errorTo: "inline" });
  const formRef = useRef<HTMLFormElement>(null);
  const manual = exercise.kind === "MANUAL_THERAPY";
  const noun = manual ? "maniobra" : "ejercicio";

  const [selectedTags, setSelectedTags] = useState<string[]>(() => exercise.tags.map((t) => t.slug));
  const [availableTags, setAvailableTags] = useState<TagOption[]>(() => {
    const seen = new Set(tagSuggestions.map((t) => t.slug));
    return [...tagSuggestions, ...exercise.tags.filter((t) => !seen.has(t.slug))];
  });
  const [video, setVideo] = useState(exercise.videoUrl ?? "");
  const [weight, setWeight] = useState(gramsToKgInput(exercise.defaultWeightGrams));
  const [rest, setRest] = useState(exercise.defaultRestSeconds ? String(exercise.defaultRestSeconds) : "");
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  // CF6a · W2-REV-2 + W3-REV-1: el autor elige libre; un no autor solo abre un «Solo yo» (`editorAudienceMode`).
  const audienceMode = editorAudienceMode(exercise);
  const showAudience = audienceMode !== "hidden";
  const [audience, setAudience] = useState<ExerciseAudience>(exercise.audience);
  /** Mientras el diálogo de «Solo yo» está abierto `save.busy` todavía es false: esto frena el segundo submit. */
  const confirming = useRef(false);
  // `rest` también en `extra`: los chips lo cambian sin un `input` que burbujee hasta el form; el effect de `extra`
  // recalcula después del commit (con el valor nuevo ya en el DOM).
  const { dirty: formDirty, onFormInput } = useFormDirty(formRef, { tags: selectedTags, rest });

  // W2-REV (EJ-UI-H1): la BANDEJA de fotos (elegidas, todavía sin subir, o subiendo) se pierde al cerrar. El contrato
  // literal de `ImageManager` no tiene cómo avisarlo, así que se lee su `data-pending` (lo expone para esto) con un
  // MutationObserver. Sin esto, cerrar con la X o «Guardar cambios» sin otros cambios descartaba la bandeja en
  // silencio (y desmontaba la cola a medio subir).
  const photosRef = useRef<HTMLDivElement>(null);
  const [trayCount, setTrayCount] = useState(0);
  useEffect(() => {
    const root = photosRef.current;
    if (!root || typeof MutationObserver === "undefined") return;
    const read = () => {
      const n = Number(root.querySelector("[data-image-manager]")?.getAttribute("data-pending") ?? 0);
      setTrayCount(Number.isFinite(n) && n > 0 ? n : 0);
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-pending"] });
    return () => mo.disconnect();
  }, []);
  const [trayNotice, setTrayNotice] = useState(false);
  useEffect(() => {
    if (trayCount === 0) setTrayNotice(false);
  }, [trayCount]);
  const dirty = formDirty || trayCount > 0;

  // Error por campo: el local (antes de mandar) o el primero que devolvió zod en el server.
  const fieldError = (k: string): string | undefined => localErrors[k] ?? save.fieldErrors?.[k]?.[0];
  const reload = needsReload(save.error);

  const onCreateTag = async (label: string) => {
    const created = await ensureTag(label, "GOAL");
    setAvailableTags((cur) => (cur.find((t) => t.slug === created.slug) ? cur : [...cur, created]));
    return created;
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy || confirming.current || !formRef.current) return;
    save.clearError();
    // W2-REV: «Guardar cambios» cierra el Drawer; con fotos en la bandeja se perderían. Primero se suben o se descartan.
    if (trayCount > 0) {
      setTrayNotice(true);
      return;
    }
    const built = buildExercisePatch(exercise, readDraft(formRef.current, selectedTags, showAudience ? audience : undefined));
    if (!built.ok) {
      setLocalErrors(built.fieldErrors);
      return;
    }
    setLocalErrors({});
    // Nada cambió (p. ej. solo se tocaron las fotos, que se guardan solas): cerrar sin ir al server.
    if (!built.changed) {
      onClose();
      return;
    }
    // C-EJP13: pasar a «Solo yo» confirma ANTES de `save.run`; cancelar deja el Drawer como estaba, sin guardar.
    confirming.current = true;
    const out = await saveAfterAudienceConfirm(built.patch, exercise.name, confirm, () =>
      save.run(() => updateOwnExercise({ id: exercise.id, expectedUpdatedAt: exercise.version, ...built.patch }), {
        key: "save",
        success: manual ? "Maniobra guardada" : "Ejercicio guardado",
      })
    ).finally(() => {
      confirming.current = false;
    });
    // `updateOwnExercise` revalida /biblioteca/<slug>: la página nueva llega con la respuesta (re-render (a)).
    if (out?.kind === "ok") onClose();
  };

  const archive = async () => {
    if (save.busy) return;
    // CF5-ZF6: el diálogo ANTES de `save.run` (adentro de la transition se cuelga).
    // BC4 ZB-7: dice dónde queda (la Biblioteca no tiene [Restaurar]: alcanza Archivados, ARC-U-CFG-H5) y sin «danger»
    // (se restaura).
    const ok = await confirm({
      title: `¿Archivar «${exercise.name}»?`,
      message: `Deja de verse en la biblioteca, en el portal del paciente y en los links que compartiste. Los planes que ya lo incluyen no cambian. ${ARCHIVE_COPY.confirmArchive}`,
      confirmLabel: ARCHIVE_COPY.archiveAction,
    });
    if (!ok) return;
    const out = await save.run(() => archiveOwnExercise({ id: exercise.id }), {
      key: "archive",
      success: {
        title: manual ? "Maniobra archivada" : "Ejercicio archivado",
        description: manual
          ? "La restaurás desde Archivados, en Configuración."
          : "Lo restaurás desde Archivados, en Configuración.",
      },
    });
    if (out.kind === "ok") {
      onClose();
      // El detalle ya no existe (archivado = invisible): volver a la lista donde estaba.
      router.push(manual ? "/terapia-manual" : "/biblioteca");
    }
  };

  const reloadPage = () => {
    onClose();
    // refresh-ok: lo pide el usuario («Actualizar la página») después de un CAS rebotado; la action NO revalidó nada.
    router.refresh();
  };

  return (
    <Drawer open onClose={onClose} title={manual ? "Editar maniobra" : "Editar ejercicio"} dirty={dirty} width={600}>
      <div className={`${s.body} ${tapStyles.tapScope}`}>
        <section className={s.section} aria-labelledby="ex-ed-photos">
          {/* ZB-7: el contador («3 de 10») y la explicación del 4:5 ya los muestra el `ImageManager`; acá se repetían
              («3 fotos» + «3 de 10», «Verticales (4:5)…» + «…formato vertical 4:5»). Queda solo lo que él no dice. */}
          <div className={s.sectionHead}>
            <h3 id="ex-ed-photos" className={s.sectionTitle}>
              Fotos
            </h3>
          </div>
          <p className={s.sectionHint}>
            Se guardan al instante y se ven en la biblioteca, en el portal del paciente y en los links que compartas.
          </p>
          <div ref={photosRef}>
            <ImageManager
              exerciseId={exercise.id}
              exerciseName={exercise.name}
              images={images}
            />
          </div>
        </section>

        <form
          ref={formRef}
          onSubmit={(e) => void submit(e)}
          onInput={onFormInput}
          onChange={onFormInput}
          className={s.body}
          noValidate
          aria-label={`Datos del ${noun}`}
        >
          <section className={s.section} aria-labelledby="ex-ed-data">
            <h3 id="ex-ed-data" className={s.sectionTitle}>
              Datos
            </h3>
            <FormField label="Nombre" name="name" required defaultValue={exercise.name} error={fieldError("name")} />
            <div className={s.grid2}>
              <FormField
                label="Grupo muscular"
                name="muscleGroups"
                defaultValue={exercise.muscleGroups ?? ""}
                placeholder="Cuádriceps, glúteo"
                error={fieldError("muscleGroups")}
              />
              <FormField
                label="Equipo"
                name="equipment"
                defaultValue={exercise.equipment ?? ""}
                placeholder="Banda, foam roller"
                error={fieldError("equipment")}
              />
            </div>
            <FormField
              label="Descripción"
              name="description"
              as="textarea"
              rows={3}
              defaultValue={exercise.description ?? ""}
              error={fieldError("description")}
            />
            <FormField
              label="Indicaciones para el paciente"
              name="cues"
              as="textarea"
              rows={3}
              defaultValue={exercise.cues ?? ""}
              hint="Se ven en el portal y en el link que compartas."
              error={fieldError("cues")}
            />
            <FormField
              label="Paso a paso"
              name="instructions"
              as="textarea"
              rows={3}
              defaultValue={exercise.instructions ?? ""}
              error={fieldError("instructions")}
            />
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
          </section>

          {showAudience && (
            <section className={s.section}>
              <AudienceField
                value={audience}
                onChange={setAudience}
                disabled={save.busy}
                openOnly={audienceMode === "openOnly"}
              />
            </section>
          )}

          <section className={s.section} aria-labelledby="ex-ed-video">
            <h3 id="ex-ed-video" className={s.sectionTitle}>
              Video
            </h3>
            <ExerciseVideoField value={video} onChange={setVideo} error={fieldError("videoUrl")} />
          </section>

          <section className={s.section} aria-labelledby="ex-ed-dose">
            <div className={s.sectionHead}>
              <h3 id="ex-ed-dose" className={s.sectionTitle}>
                Por defecto
              </h3>
            </div>
            <p className={s.sectionHint}>{EXERCISE_FORM_COPY.defaultsHint}</p>
            <div className={s.grid3}>
              <FormField
                label="Series"
                name="defaultSets"
                type="number"
                min={1}
                max={10}
                defaultValue={exercise.defaultSets ?? ""}
                error={fieldError("defaultSets")}
              />
              <FormField
                label="Repeticiones"
                name="defaultReps"
                type="number"
                min={1}
                max={100}
                defaultValue={exercise.defaultReps ?? ""}
                error={fieldError("defaultReps")}
              />
              <FormField
                label="Dificultad"
                name="difficulty"
                type="number"
                min={1}
                max={5}
                defaultValue={exercise.difficulty}
                tooltip="De 1 a 5"
                error={fieldError("difficulty")}
              />
            </div>
            {!manual && (
              <ExerciseDefaultsFields
                weight={weight}
                onWeight={setWeight}
                rest={rest}
                onRest={setRest}
                errors={{ defaultWeightGrams: fieldError("defaultWeightGrams"), defaultRestSeconds: fieldError("defaultRestSeconds") }}
              />
            )}
          </section>

          {trayNotice && trayCount > 0 && (
            <p className={s.alert} role="alert">
              {trayCount === 1
                ? "Tenés 1 foto sin subir: tocá «Subir» en «Fotos» o descartala antes de guardar."
                : `Tenés ${trayCount} fotos sin subir: tocá «Subir» en «Fotos» o descartalas antes de guardar.`}
            </p>
          )}

          {save.error &&
            (reload ? (
              <div className={s.stale} role="alert">
                <p>{save.error}</p>
                <div>
                  <Button type="button" variant="dark" size="sm" onClick={reloadPage}>
                    Actualizar la página
                  </Button>
                </div>
              </div>
            ) : (
              <p className={s.alert} role="alert">
                {save.error}
              </p>
            ))}

          <div className={s.danger}>
            <div className={s.dangerText}>
              <p className={s.dangerTitle}>{manual ? "Archivar maniobra" : "Archivar ejercicio"}</p>
              <p className={s.dangerHint}>Sale de la biblioteca y de lo compartido. Los planes que lo usan no cambian.</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={s.dangerBtn}
              onClick={() => void archive()}
              busy={save.isBusy("archive")}
              busyText="Archivando…"
              disabled={save.busy}
            >
              {manual ? "Archivar maniobra" : "Archivar ejercicio"}
            </Button>
          </div>

          <div className={s.footer} {...{ [DRAWER_FOOTER_ATTR]: "" }}>
            {dirty && <span className={s.footerNote}>Cambios sin guardar</span>}
            <Button type="button" variant="ghost" onClick={onClose} disabled={save.busy}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" busy={save.isBusy("save")} busyText="Guardando…" disabled={save.busy}>
              Guardar cambios
            </Button>
          </div>
        </form>
      </div>
    </Drawer>
  );
}
