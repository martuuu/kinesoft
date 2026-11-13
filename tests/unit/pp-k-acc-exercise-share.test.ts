import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXERCISE_SHARE_COPY,
  EXERCISE_SHARE_LIMITS,
  EXERCISE_SHARE_PRESCRIPTION_KEYS,
  ExerciseSharePrescription,
  ListPatientExerciseSharesInput,
  PORTAL_SHARED_EXERCISE_DTO_KEYS,
  RevokeExerciseShareInput,
  STAFF_EXERCISE_SHARE_DTO_KEYS,
  ShareExerciseInput,
  UpdateExerciseSharePrescriptionInput,
  canShareExercises,
  exerciseShareDbErrorCopy,
  portalSharedExercisesVisible,
  toPortalSharedExerciseDTO,
  toStaffExerciseShareDTO,
  type ExerciseShareRowLike,
} from "@/lib/exercise-share-types";
import type { TenantModule } from "@/lib/tenant-modules";

/**
 * [PP-KACC] Ejercicios compartidos fuera del plan (M27 `PatientExerciseShare`, D-PP-19, D-PP-20).
 *
 *   [PP-KACC12] Paridad de la prescripción con `PatientExerciseShare_prescription_check` / `_text_check`.
 *   [PP-KACC13] Permiso: acceso `full` + módulo `ejercicios` (sin `planes`); sección del portal si hay vivos.
 *   [PP-KACC14] DTO por allow-list: el portal no ve ids de ficha/ejercicio, quién compartió ni revocados/archivados.
 *   [PP-KACC15] Los P0001 / 23505 / 23514 de la base → copy (el texto crudo nunca llega a la UI).
 */

const M27 = readFileSync(
  join(__dirname, "..", "..", "prisma", "migrations", "20261111120000_pp_portal_paciente", "migration.sql"),
  "utf8"
);

const charLength = (s: string) => Array.from(s).length;
const btrim = (s: string) => s.replace(/^ +| +$/g, "");
/** Espejo literal de los dos CHECK de la prescripción. */
function prescriptionCheck(p: {
  sets: number | null;
  reps: number | null;
  durationSeconds: number | null;
  frequency: string | null;
  instructions: string | null;
}): boolean {
  const int = (v: number | null, lo: number, hi: number) => v == null || (Number.isInteger(v) && v >= lo && v <= hi);
  const txt = (v: string | null, max: number) => v == null || (charLength(v) <= max && btrim(v) !== "" && !v.includes("\u0000"));
  return (
    int(p.sets, 1, 20) &&
    int(p.reps, 1, 200) &&
    int(p.durationSeconds, 1, 3600) &&
    txt(p.frequency, 80) &&
    txt(p.instructions, 1000)
  );
}

describe("[PP-KACC12] prescripción = CHECK de M27", () => {
  it("[PP-KACC12] el SQL de M27 tiene los mismos topes", () => {
    expect(M27).toContain(`("sets" IS NULL OR "sets" BETWEEN 1 AND 20)`);
    expect(M27).toContain(`("reps" IS NULL OR "reps" BETWEEN 1 AND 200)`);
    expect(M27).toContain(`("durationSeconds" IS NULL OR "durationSeconds" BETWEEN 1 AND 3600)`);
    expect(M27).toContain(`char_length("frequency") <= 80 AND btrim("frequency") <> ''`);
    expect(M27).toContain(`char_length("instructions") <= 1000 AND btrim("instructions") <> ''`);
    expect(EXERCISE_SHARE_LIMITS).toEqual({
      sets: { min: 1, max: 20 },
      reps: { min: 1, max: 200 },
      durationSeconds: { min: 1, max: 3600 },
      frequencyMax: 80,
      instructionsMax: 1000,
      // F1 (M31): peso en gramos y descanso en segundos (`PatientExerciseShare_f1_prescription_check`).
      weightGrams: { min: 1, max: 300_000 },
      restSeconds: { min: 1, max: 900 },
    });
  });

  it("[PP-KACC12] todo lo que zod acepta pasa el CHECK (bordes de cada campo)", () => {
    const nums = [-1, 0, 1, 2, 19, 20, 21, 199, 200, 201, 3599, 3600, 3601, 1.5, "12", " 3 ", "", null, "x", Number.NaN];
    const texts = ["", " ", "\t", "a", " a ", "a".repeat(80), "a".repeat(81), "𝒜".repeat(80), "a".repeat(1000), "a".repeat(1001), "𝒜".repeat(1000), "línea 1\nlínea 2", "a\u0000b"];
    let accepted = 0;
    let rejected = 0;
    const tryOne = (p: Record<string, unknown>) => {
      const r = ExerciseSharePrescription.safeParse(p);
      if (!r.success) return void rejected++;
      accepted++;
      expect(prescriptionCheck(r.data), JSON.stringify(p)).toBe(true);
    };
    for (const n of nums) for (const k of ["sets", "reps", "durationSeconds"]) tryOne({ [k]: n });
    for (const t of texts) for (const k of ["frequency", "instructions"]) tryOne({ [k]: t });
    expect(accepted).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(15);
  });

  it("[PP-KACC12] bordes exactos y normalización de form", () => {
    const ok = (p: Record<string, unknown>) => ExerciseSharePrescription.safeParse(p).success;
    expect([ok({ sets: 1 }), ok({ sets: 0 }), ok({ sets: 20 }), ok({ sets: 21 })]).toEqual([true, false, true, false]);
    expect([ok({ reps: 200 }), ok({ reps: 201 }), ok({ durationSeconds: 3600 }), ok({ durationSeconds: 3601 })]).toEqual([true, false, true, false]);
    expect(ok({ sets: 2.5 })).toBe(false);
    expect(ExerciseSharePrescription.parse({ sets: "3", reps: "", frequency: "  ", instructions: " Despacio \n" })).toEqual({
      sets: 3,
      reps: null,
      durationSeconds: null,
      frequency: null,
      instructions: "Despacio",
      weightGrams: null,
      restSeconds: null,
    });
    // La frecuencia es de una línea; las instrucciones admiten saltos.
    expect(ok({ frequency: "3 veces\npor semana" })).toBe(false);
    expect(ok({ instructions: "Paso 1\nPaso 2" })).toBe(true);
    expect(ok({ extra: 1 })).toBe(false);
  });

  it("[PP-KACC12] inputs de las actions: strict, CAS en la edición, revocar solo con id", () => {
    expect(ShareExerciseInput.parse({ patientId: "p1", exerciseId: "e1" }).prescription).toEqual({
      sets: null,
      reps: null,
      durationSeconds: null,
      frequency: null,
      instructions: null,
      weightGrams: null,
      restSeconds: null,
    });
    expect(ShareExerciseInput.safeParse({ patientId: "p1", exerciseId: "e1", tenantId: "t" }).success).toBe(false);
    expect(UpdateExerciseSharePrescriptionInput.safeParse({ id: "s1", prescription: {} }).success).toBe(false);
    expect(
      UpdateExerciseSharePrescriptionInput.safeParse({ id: "s1", expectedUpdatedAt: "2026-11-11T12:00:00.000Z", prescription: {} }).success
    ).toBe(true);
    expect(RevokeExerciseShareInput.safeParse({ id: "s1", revokedAt: "2026-01-01T00:00:00Z" }).success).toBe(false);
    expect(ListPatientExerciseSharesInput.parse({ patientId: "p1" })).toEqual({ patientId: "p1", includeRevoked: false });
  });
});

describe("[PP-KACC13] permiso (D-PP-19)", () => {
  const mods = (...m: TenantModule[]) => new Set<TenantModule>(m);
  it("[PP-KACC13] comparte solo acceso full con el módulo ejercicios; no hace falta planes", () => {
    expect(canShareExercises({ accessLevel: "full", modules: mods("ejercicios") })).toBe(true);
    expect(canShareExercises({ accessLevel: "full", modules: mods("planes") })).toBe(false);
    for (const lvl of ["admin", "basic", "none"] as const) {
      expect(canShareExercises({ accessLevel: lvl, modules: mods("ejercicios", "planes") })).toBe(false);
    }
  });
  it("[PP-KACC13] el portal ve la sección con el módulo y al menos uno vivo", () => {
    expect(portalSharedExercisesVisible({ modules: mods("ejercicios"), liveCount: 1 })).toBe(true);
    expect(portalSharedExercisesVisible({ modules: mods("ejercicios"), liveCount: 0 })).toBe(false);
    expect(portalSharedExercisesVisible({ modules: mods(), liveCount: 3 })).toBe(false);
  });
});

describe("[PP-KACC14] DTO por allow-list (C-PP6)", () => {
  const row = {
    id: "share1",
    tenantId: "t_secreto",
    patientId: "p_secreto",
    exerciseId: "ex1",
    sets: null,
    reps: 15,
    durationSeconds: null,
    frequency: "3 veces por semana",
    instructions: null,
    sharedByUserId: "u_staff_secreto",
    sharedAt: new Date("2026-11-10T12:00:00.000Z"),
    revokedAt: null,
    revokedByUserId: null,
    updatedAt: new Date("2026-11-10T12:00:00.000Z"),
    weightGrams: null,
    restSeconds: null,
    publicCode: null,
    publicCodeIssuedAt: null,
    exercise: {
      name: "Puente de glúteos",
      archivedAt: null,
      defaultSets: 3,
      defaultReps: 12,
      durationSeconds: null,
      instructions: "Apoyá los pies.",
      tenantId: "t_secreto",
      createdById: "u_autor_secreto",
    },
  };
  // Fila «ancha» (como la trae un select de más): los mappers tienen que descartar lo que no está en la allow-list.
  const _typed: ExerciseShareRowLike = row;
  void _typed;

  it("[PP-KACC14] staff: solo las claves permitidas", () => {
    const dto = toStaffExerciseShareDTO(row, "Lic. Gómez");
    expect(Object.keys(dto).sort()).toEqual([...STAFF_EXERCISE_SHARE_DTO_KEYS].sort());
    expect(Object.keys(dto.prescription).sort()).toEqual([...EXERCISE_SHARE_PRESCRIPTION_KEYS].sort());
    expect(JSON.stringify(dto)).not.toMatch(/secreto/);
    expect(dto.prescription.sets).toBeNull(); // el staff ve lo guardado, no el default
  });

  it("[PP-KACC14] portal: sin ids de ficha ni de ejercicio, sin quién compartió; con los defaults del catálogo", () => {
    const dto = toPortalSharedExerciseDTO(row, null)!;
    expect(Object.keys(dto).sort()).toEqual([...PORTAL_SHARED_EXERCISE_DTO_KEYS].sort());
    expect(JSON.stringify(dto)).not.toMatch(/secreto|ex1/);
    expect(dto).toMatchObject({ name: "Puente de glúteos", sets: 3, reps: 15, instructions: "Apoyá los pies.", frequency: "3 veces por semana" });
  });

  it("[PP-KACC14] portal: revocado o ejercicio archivado → no se muestra", () => {
    expect(toPortalSharedExerciseDTO({ ...row, revokedAt: new Date() }, null)).toBeNull();
    expect(toPortalSharedExerciseDTO({ ...row, exercise: { ...row.exercise, archivedAt: new Date() } }, null)).toBeNull();
  });
});

describe("[PP-KACC15] errores de la base → copy", () => {
  it("[PP-KACC15] los mensajes del guard de M27 (contrato de MIG) y los SQLSTATE", () => {
    expect(exerciseShareDbErrorCopy({ code: "P2002" })).toBe(EXERCISE_SHARE_COPY.alreadyShared);
    expect(exerciseShareDbErrorCopy({ code: "23505", message: 'duplicate key value violates unique constraint "PatientExerciseShare_live_key"' })).toBe(
      EXERCISE_SHARE_COPY.alreadyShared
    );
    expect(
      exerciseShareDbErrorCopy({
        code: "P0001",
        message: "PatientExerciseShare x: el ejercicio y no es un ejercicio vivo del catálogo global ni de este consultorio; INSERT rechazado",
      })
    ).toBe(EXERCISE_SHARE_COPY.notShareable);
    expect(
      exerciseShareDbErrorCopy({ code: "P0001", message: "PatientExerciseShare x: ya está revocado (se revoca una sola vez y queda congelado); UPDATE rechazado" })
    ).toBe(EXERCISE_SHARE_COPY.alreadyRevoked);
    expect(exerciseShareDbErrorCopy({ code: "23514" })).toBe(EXERCISE_SHARE_COPY.outOfRange);
    expect(exerciseShareDbErrorCopy({ code: "P0001", message: "PatientExerciseShare: no se borra en forma definitiva (…)" })).toBe(
      EXERCISE_SHARE_COPY.generic
    );
    expect(exerciseShareDbErrorCopy({ code: "40001", message: "serialization" })).toBeNull();
  });

  it("[PP-KACC15] los textos del guard siguen en el SQL (si MIG los cambia, esto avisa)", () => {
    expect(M27).toContain("no es un ejercicio vivo del catálogo global ni de este consultorio");
    expect(M27).toContain("ya está revocado");
    expect(M27).toContain("no se borra en forma definitiva");
  });
});
