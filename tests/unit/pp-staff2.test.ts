import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ADDRESS_FORM_NAMES,
  ADDRESS_ORIGIN_TOLERANCE_MS,
  CreatePatientAddressInput,
  SetPatientAddressInput,
  addressFieldErrors,
  addressFromForm,
  patientAddressOrigin,
  samePatientAddress,
  validateAddressForm,
} from "@/lib/patient-address";
import {
  addressFromPortalText,
  patientAddressText,
  selfCreatedTooltip,
  SELF_CREATED_CHIP,
} from "@/lib/patient-address-display";
import { AR_PROVINCE_CODES } from "@/lib/ar-provinces";
import { pendingAddressText } from "@/lib/portal-pending-changes";
import {
  prescriptionFromForm,
  prescriptionSummary,
  splitShares,
  validatePrescription,
} from "@/components/patients/profile/exercise-share-logic";
import {
  linkWithMismatchGuard,
  mismatchConfirmMessage,
} from "@/components/patients/profile/portal-link-requests-logic";
import { PORTAL_LINK_REQUEST_COPY } from "@/lib/portal-link-requests-types";
import type { StaffExerciseShareDTO } from "@/lib/exercise-share-types";

/**
 * PP-STAFF2 (W3, plan §33 §5.5; D-PP-13, D-PP-19, R1/fila 101) · piezas puras del perfil del paciente: domicilio de la
 * ficha (schema = `Patient_address_check`), chip «Creado online», panel de ejercicios compartidos y la guarda del email
 * de «Vincular». Se testea el símbolo real que usan el server y los componentes.
 */

const form = (values: Record<string, string>) => ({ get: (k: string) => (k in values ? values[k] : null) });
const full = {
  [ADDRESS_FORM_NAMES.line]: "Thames 1520",
  [ADDRESS_FORM_NAMES.unit]: "4.° A",
  [ADDRESS_FORM_NAMES.city]: "Palermo",
  [ADDRESS_FORM_NAMES.provinceCode]: "C",
  [ADDRESS_FORM_NAMES.postalCode]: "c1414",
};

describe("[PP-STAFF2-1] domicilio de la ficha: schema y form", () => {
  it("todo vacío = sin domicilio (null); algo cargado = se manda y valida todo", () => {
    expect(addressFromForm(form({}))).toBeNull();
    expect(addressFromForm(form({ addressLine: "  ", addressCity: "" }))).toBeNull();
    expect(addressFromForm(form({ addressLine: "Thames 1520" }))).toMatchObject({ line: "Thames 1520", city: "" });
  });

  it("completo: recorta, CP en mayúsculas, unidad opcional", () => {
    const r = validateAddressForm(addressFromForm(form(full)));
    expect(r).toEqual({
      ok: true,
      value: { line: "Thames 1520", unit: "4.° A", city: "Palermo", provinceCode: "C", postalCode: "C1414" },
    });
    const sinOpc = validateAddressForm(addressFromForm(form({ ...full, addressUnit: "", addressPostalCode: "" })));
    expect(sinOpc.ok && sinOpc.value).toMatchObject({ unit: null, postalCode: null });
  });

  it("todo o nada: calle sin localidad ni provincia → errores por campo del form, sin escribir", () => {
    const r = validateAddressForm(addressFromForm(form({ addressLine: "Thames 1520" })));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.fieldErrors).sort()).toEqual(["addressCity", "addressProvinceCode"]);
      expect(r.fieldErrors.addressProvinceCode[0]).toBe("Elegí la provincia.");
    }
  });

  it("rangos = Patient_address_check: calle 3..120, unidad ≤ 40, ciudad 2..80, CP [A-Za-z0-9]{4,8}, 24 provincias", () => {
    const bad = (over: Record<string, string>) => validateAddressForm(addressFromForm(form({ ...full, ...over })));
    expect(bad({ addressLine: "ab" }).ok).toBe(false);
    expect(bad({ addressLine: "x".repeat(121) }).ok).toBe(false);
    expect(bad({ addressLine: "x".repeat(120) }).ok).toBe(true);
    expect(bad({ addressUnit: "x".repeat(41) }).ok).toBe(false);
    expect(bad({ addressCity: "a" }).ok).toBe(false);
    expect(bad({ addressCity: "x".repeat(81) }).ok).toBe(false);
    expect(bad({ addressPostalCode: "123" }).ok).toBe(false);
    expect(bad({ addressPostalCode: "C1414 AB" }).ok).toBe(false);
    expect(bad({ addressProvinceCode: "XX" }).ok).toBe(false);
    for (const code of AR_PROVINCE_CODES) expect(bad({ addressProvinceCode: code }).ok, code).toBe(true);
    expect(AR_PROVINCE_CODES).toHaveLength(24);
    // Paridad con el SQL de M27: la lista del CHECK es la misma que acepta el schema.
    const sql = readFileSync(
      resolve(process.cwd(), "prisma/migrations/20261111120000_pp_portal_paciente/migration.sql"),
      "utf8"
    );
    const m = sql.match(/"addressProvinceCode" IN \(([^)]+)\)/);
    expect(m).not.toBeNull();
    const codes = m![1].split(",").map((s) => s.trim().replace(/'/g, ""));
    expect([...codes].sort()).toEqual([...AR_PROVINCE_CODES].sort());
  });

  it("input de la action: `.strict()`, `address: null` limpia, columnas sueltas no existen", () => {
    expect(SetPatientAddressInput.safeParse({ patientId: "p1", address: null }).success).toBe(true);
    expect(SetPatientAddressInput.safeParse({ patientId: "p1", addressLine: "Thames 1" }).success).toBe(false);
    expect(
      SetPatientAddressInput.safeParse({ patientId: "p1", address: { line: "Thames 1520", city: "Palermo" } }).success
    ).toBe(false);
    expect(CreatePatientAddressInput.safeParse(undefined).success).toBe(true);
    expect(CreatePatientAddressInput.safeParse(null).success).toBe(true);
  });

  it("addressFieldErrors: claves del schema → nombres del form; ignora lo que no es domicilio", () => {
    expect(addressFieldErrors({ line: ["a"], provinceCode: ["b"], patientId: ["c"] })).toEqual({
      addressLine: ["a"],
      addressProvinceCode: ["b"],
    });
  });

  it("samePatientAddress: null vs null igual; unidad/CP null y undefined son lo mismo", () => {
    const a = { line: "Thames 1520", city: "Palermo", provinceCode: "C" as const };
    expect(samePatientAddress(null, null)).toBe(true);
    expect(samePatientAddress(a, null)).toBe(false);
    expect(samePatientAddress(a, { ...a, unit: null, postalCode: null })).toBe(true);
    expect(samePatientAddress(a, { ...a, city: "Belgrano" })).toBe(false);
  });
});

describe("[PP-STAFF2-2] origen del domicilio y texto del hero", () => {
  const at = new Date("2026-11-10T15:00:00.000Z");
  it("portal solo si un pedido APROBADO con `address` se decidió junto con la última escritura", () => {
    expect(patientAddressOrigin({ addressUpdatedAt: null, approvedAddressRequests: [] })).toBeNull();
    expect(
      patientAddressOrigin({
        addressUpdatedAt: at,
        approvedAddressRequests: [{ decidedAt: new Date(+at - 5), changes: { address: { line: "x" } } }],
      })
    ).toEqual({ source: "portal", approvedAt: new Date(+at - 5).toISOString() });
    // Un pedido aprobado SIN domicilio (cambió el teléfono) en el mismo momento: el domicilio no vino de ahí.
    expect(
      patientAddressOrigin({ addressUpdatedAt: at, approvedAddressRequests: [{ decidedAt: at, changes: { phone: "1" } }] })
    ).toEqual({ source: "staff" });
    // Editado después desde el perfil: deja de ser «del portal».
    expect(
      patientAddressOrigin({
        addressUpdatedAt: at,
        approvedAddressRequests: [
          { decidedAt: new Date(+at - ADDRESS_ORIGIN_TOLERANCE_MS - 1), changes: { address: null } },
        ],
      })
    ).toEqual({ source: "staff" });
  });

  it("texto de una línea igual al de la bandeja de pedidos (`pendingAddressText`)", () => {
    const cols = {
      addressLine: "Thames 1520",
      addressUnit: "4.° A",
      addressCity: "Rosario",
      addressProvinceCode: "S",
      addressPostalCode: "S2000",
    };
    expect(patientAddressText(cols)).toBe("Thames 1520, 4.° A · Rosario, Santa Fe · S2000");
    expect(patientAddressText(cols)).toBe(
      pendingAddressText({ line: "Thames 1520", unit: "4.° A", city: "Rosario", provinceCode: "S", postalCode: "S2000" })
    );
    expect(patientAddressText({ addressLine: null, addressCity: null, addressProvinceCode: null })).toBeNull();
    expect(patientAddressText({})).toBeNull();
  });

  it("fechas en AR aunque el host esté en UTC (00:30 UTC del 11 = 10 de noviembre en AR)", () => {
    expect(selfCreatedTooltip("2026-11-11T00:30:00.000Z")).toContain("10 de noviembre de 2026");
    expect(addressFromPortalText("2026-11-11T00:30:00.000Z")).toContain("10 de noviembre de 2026");
    expect(SELF_CREATED_CHIP).toBe("Creado online");
  });
});

describe("[PP-STAFF2-3] ejercicios compartidos: prescripción y lista", () => {
  it("form → prescripción: vacíos a null, números del form a enteros; fuera de rango con error por campo", () => {
    const ok = validatePrescription(
      prescriptionFromForm(form({ sets: "3", reps: "12", durationSeconds: "", frequency: " 3 veces por semana ", instructions: "" }))
    );
    expect(ok).toEqual({
      ok: true,
      // F1 (C-EJ5): peso y descanso viajan siempre (null hasta que EJ-US sume los campos al form en W2).
      value: { sets: 3, reps: 12, durationSeconds: null, frequency: "3 veces por semana", instructions: null, weightGrams: null, restSeconds: null },
    });
    const bad = validatePrescription(prescriptionFromForm(form({ sets: "21", reps: "0", durationSeconds: "3601" })));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors).sort()).toEqual(["durationSeconds", "reps", "sets"]);
  });

  it("resumen legible", () => {
    const p = { sets: null, reps: null, durationSeconds: null, frequency: null, instructions: null, weightGrams: null, restSeconds: null };
    expect(prescriptionSummary(p)).toBe("Sin indicación propia");
    expect(prescriptionSummary({ ...p, sets: 3, reps: 12, frequency: "todos los días" })).toBe("3 × 12 · todos los días");
    expect(prescriptionSummary({ ...p, durationSeconds: 90 })).toBe("1 min 30 s");
    expect(prescriptionSummary({ ...p, sets: 1 })).toBe("1 serie");
  });

  it("vivos y quitados por separado (los quitados se pliegan)", () => {
    const row = (id: string, revokedAt: string | null): StaffExerciseShareDTO => ({
      id,
      exerciseId: `e${id}`,
      exerciseName: id,
      exerciseArchived: false,
      prescription: { sets: null, reps: null, durationSeconds: null, frequency: null, instructions: null, weightGrams: null, restSeconds: null },
      sharedAt: "2026-11-10T12:00:00.000Z",
      sharedByName: null,
      revokedAt,
      updatedAt: "2026-11-10T12:00:00.000Z",
      publicLink: null,
    });
    const { live, revoked } = splitShares([row("a", null), row("b", "2026-11-11T00:00:00.000Z"), row("c", null)]);
    expect(live.map((r) => r.id)).toEqual(["a", "c"]);
    expect(revoked.map((r) => r.id)).toEqual(["b"]);
  });
});

describe("[PP-STAFF2-4] «Vincular» con la guarda del email (fila 101, contrato de PP-W2-FIX)", () => {
  it("emails distintos: pregunta ANTES y manda `confirmMismatch: true`; cancelar no manda nada", async () => {
    const send = vi.fn(async () => "done" as const);
    const ask = vi.fn(async () => true);
    expect(await linkWithMismatchGuard({ emailMatches: false, ask, send })).toBe("sent");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([[true]]);

    const send2 = vi.fn(async () => "done" as const);
    expect(await linkWithMismatchGuard({ emailMatches: false, ask: async () => false, send: send2 })).toBe("cancelled");
    expect(send2).not.toHaveBeenCalled();
  });

  it("emails iguales: sin diálogo; si el server pide confirmar, pregunta y reenvía con true", async () => {
    const ask = vi.fn(async () => true);
    const send = vi.fn(async () => "done" as const);
    await linkWithMismatchGuard({ emailMatches: true, ask, send });
    expect(ask).not.toHaveBeenCalled();
    expect(send.mock.calls).toEqual([[false]]);

    const send2 = vi.fn(async (c: boolean) => (c ? ("done" as const) : ("needsConfirm" as const)));
    await linkWithMismatchGuard({ emailMatches: true, ask, send: send2 });
    expect(send2.mock.calls).toEqual([[false], [true]]);

    const send3 = vi.fn(async () => "needsConfirm" as const);
    expect(await linkWithMismatchGuard({ emailMatches: true, ask: async () => false, send: send3 })).toBe("cancelled");
    expect(send3.mock.calls).toEqual([[false]]);
  });

  it("el diálogo nombra los dos emails y usa el copy del server", () => {
    const m = mismatchConfirmMessage("otra@x.com", "ficha@x.com");
    expect(m).toContain(PORTAL_LINK_REQUEST_COPY.needsMismatchConfirm);
    expect(m).toContain("otra@x.com");
    expect(m).toContain("ficha@x.com");
    expect(mismatchConfirmMessage("otra@x.com", null)).toContain("la ficha no tiene email");
  });
});
