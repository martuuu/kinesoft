/**
 * PP-STAFF2 (W3; D-PP-19): lógica pura del panel «Ejercicios compartidos» del perfil (fuera del componente para el unit
 * test, AGENTS §3). Las reglas de rango NO se repiten acá: el formulario manda los textos tal cual y valida
 * `ExerciseSharePrescription` (K-ACC, = CHECK de M27) antes de llamar a la action, que lo vuelve a validar.
 */
import {
  ExerciseSharePrescription,
  type ExerciseSharePrescriptionDTO,
  type ExerciseSharePrescriptionRaw,
  type StaffExerciseShareDTO,
} from "@/lib/exercise-share-types";

export const EXERCISE_SHARES_COPY = {
  title: "Ejercicios compartidos",
  intro: "Ejercicios para hacer en casa, fuera del plan. El paciente los ve en el portal.",
  empty: "Todavía no le compartiste ejercicios.",
  share: "Compartir ejercicio",
  edit: "Editar indicación",
  revoke: "Quitar",
  revokedSummary: (n: number) => `${n === 1 ? "1 quitado" : `${n} quitados`} (ya no los ve)`,
  archived: "El ejercicio se archivó: el paciente ya no lo ve.",
  shared: "Ejercicio compartido",
  updated: "Indicación guardada",
  revoked: "Ejercicio quitado",
  revokeConfirm: (name: string) => ({
    title: "Quitar el ejercicio",
    message: `«${name}» deja de verse en el portal del paciente. Podés volver a compartirlo cuando quieras.`,
    confirmLabel: "Quitar",
    tone: "danger" as const,
  }),
  loadFailed: "No pudimos cargar los ejercicios compartidos.",
  pickFirst: "Elegí un ejercicio de la lista.",
  searchLabel: "Buscar en tu biblioteca",
  searchPlaceholder: "Nombre, músculo, descripción…",
  noResults: "Sin resultados en tu biblioteca.",
  prescriptionTitle: "Indicación (opcional)",
  prescriptionHint: "Si dejás series, repeticiones o tiempo vacíos, el paciente ve los del ejercicio.",
} as const;

/** Nombres de los campos del form de la prescripción. */
export const PRESCRIPTION_FIELDS = ["sets", "reps", "durationSeconds", "frequency", "instructions"] as const;

type FormLike = { get(name: string): FormDataEntryValue | null };

/** El form → input crudo de la prescripción (los vacíos los vuelve `null` el schema). */
export function prescriptionFromForm(fd: FormLike): ExerciseSharePrescriptionRaw {
  const v = (k: string) => {
    const x = fd.get(k);
    return typeof x === "string" ? x : "";
  };
  return {
    sets: v("sets"),
    reps: v("reps"),
    durationSeconds: v("durationSeconds"),
    frequency: v("frequency"),
    instructions: v("instructions"),
  };
}

/** Valida con el schema de K-ACC; los errores van por nombre de campo (`FormField.error`). */
export function validatePrescription(
  raw: ExerciseSharePrescriptionRaw
): { ok: true; value: ExerciseSharePrescriptionDTO } | { ok: false; fieldErrors: Record<string, string[]> } {
  const r = ExerciseSharePrescription.safeParse(raw);
  if (r.success) {
    return {
      ok: true,
      value: {
        sets: r.data.sets ?? null,
        reps: r.data.reps ?? null,
        durationSeconds: r.data.durationSeconds ?? null,
        frequency: r.data.frequency ?? null,
        instructions: r.data.instructions ?? null,
        // F1 (C-EJ5): peso y descanso viajan con la prescripción; los campos del form los suma EJ-US en W2.
        weightGrams: r.data.weightGrams ?? null,
        restSeconds: r.data.restSeconds ?? null,
      },
    };
  }
  const fe = r.error.flatten().fieldErrors as Record<string, string[] | undefined>;
  const out: Record<string, string[]> = {};
  for (const k of PRESCRIPTION_FIELDS) if (fe[k]?.length) out[k] = fe[k]!;
  return { ok: false, fieldErrors: out };
}

function duration(s: number): string {
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** «3 × 12 · 30 s · 3 veces por semana». Vacío = «Sin indicación propia» (el portal usa los del catálogo). */
export function prescriptionSummary(p: ExerciseSharePrescriptionDTO): string {
  const parts: string[] = [];
  if (p.sets != null && p.reps != null) parts.push(`${p.sets} × ${p.reps}`);
  else if (p.sets != null) parts.push(`${p.sets} ${p.sets === 1 ? "serie" : "series"}`);
  else if (p.reps != null) parts.push(`${p.reps} repeticiones`);
  if (p.durationSeconds != null) parts.push(duration(p.durationSeconds));
  if (p.frequency) parts.push(p.frequency);
  return parts.length ? parts.join(" · ") : "Sin indicación propia";
}

/** Vivos primero (el más nuevo arriba, como los devuelve la action) y los revocados aparte, plegados. */
export function splitShares(rows: readonly StaffExerciseShareDTO[]): {
  live: StaffExerciseShareDTO[];
  revoked: StaffExerciseShareDTO[];
} {
  return {
    live: rows.filter((r) => r.revokedAt == null),
    revoked: rows.filter((r) => r.revokedAt != null),
  };
}
