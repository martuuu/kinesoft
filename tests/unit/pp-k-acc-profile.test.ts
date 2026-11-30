import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AR_PROVINCE_CODES } from "@/lib/ar-provinces";
import {
  ADDRESS_PLAN_COPY,
  AddAddressInput,
  AddressFields,
  BILLING_DATA_LEGEND,
  BILLING_TAX_CONDITIONS,
  BillingDataInput,
  MAX_ACCOUNT_ADDRESSES,
  MY_ACCOUNT_DTO_KEYS,
  MY_ADDRESS_DTO_KEYS,
  MY_BILLING_DTO_KEYS,
  MY_PROFILE_DTO_KEYS,
  MyProfileInput,
  RequestAccountDeletionInput,
  UpdateAddressInput,
  addressCoreChanged,
  billingTaxIdKindOf,
  formatBillingTaxId,
  isValidCuit,
  planAddressMutation,
  sortAccountAddresses,
  sqlCharLength,
  toMyAddressDTO,
  toMyBillingDTO,
  toMyProfileDTO,
  type LiveAddressLite,
  type MyAccountDTO,
} from "@/lib/patient-user-profile-types";

/**
 * [PP-KACC] Contrato de la cuenta del paciente (M27 `PatientUserProfile` / `PatientUserAddress`).
 *
 *   [PP-KACC7]  Paridad zod ↔ CHECK: el SQL de M27 tiene los rangos que usa el schema (si alguien mueve uno, esto
 *               falla) y TODO input de borde que zod acepta cumple un espejo literal del CHECK (char_length en puntos de
 *               código, btrim que recorta solo espacios, regex de Postgres). Un input que pasa zod nunca da 23514.
 *   [PP-KACC8]  Datos de facturación: CUIT 11 con verificador, DNI 7-8 solo con Consumidor final, sin separadores.
 *   [PP-KACC9]  Domicilios: tope de 5 vivos y un principal (D-PP-13), «Quitar» = archivar (D-PP-20).
 *   [PP-KACC10] DTO por allow-list (C-PP6): `userId`, `archivedAt`, `createdAt` y términos no salen.
 *   [PP-KACC11] Perfil: DNI normalizado, fecha de calendario no futura en AR, nunca `userId` en el input.
 */

const M27 = readFileSync(
  join(__dirname, "..", "..", "prisma", "migrations", "20261111120000_pp_portal_paciente", "migration.sql"),
  "utf8"
);

/** Texto de un CONSTRAINT del SQL por nombre (hasta la coma/paréntesis que lo cierra). */
function constraintSql(name: string): string {
  const i = M27.indexOf(`"${name}"`);
  expect(i, `falta ${name} en M27`).toBeGreaterThan(-1);
  return M27.slice(i, M27.indexOf("\n  CONSTRAINT", i + 1) > 0 ? M27.indexOf("\n  CONSTRAINT", i + 1) : i + 600);
}

// ── Espejo literal de los CHECK de M27 (semántica de Postgres) ──────────────────────────────────────────────────────
const charLength = (s: string) => Array.from(s).length;
/** `btrim(x)` sin segundo argumento: recorta SOLO espacios. */
const btrim = (s: string) => s.replace(/^ +| +$/g, "");
const nonBlankMax = (v: string | null, max: number) => v == null || (charLength(v) <= max && btrim(v) !== "");
/** Postgres no guarda U+0000 en text (22021): también es un error del INSERT. */
const storable = (v: string | null) => v == null || !v.includes("\u0000");

function profileCheck(r: {
  firstName: string | null;
  lastName: string | null;
  documentId: string | null;
  dateOfBirth: string | null;
  phone: string | null;
}): boolean {
  return (
    nonBlankMax(r.firstName, 80) &&
    nonBlankMax(r.lastName, 80) &&
    (r.documentId == null || /^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$/.test(r.documentId)) &&
    (r.dateOfBirth == null || r.dateOfBirth >= "1900-01-01") &&
    (r.phone == null || (charLength(r.phone) >= 6 && charLength(r.phone) <= 30)) &&
    [r.firstName, r.lastName, r.documentId, r.phone].every(storable)
  );
}

function billingCheck(r: { billingName: string | null; billingTaxId: string | null; billingTaxCondition: string | null }) {
  return (
    nonBlankMax(r.billingName, 120) &&
    (r.billingTaxId == null || /^([0-9]{7,8}|[0-9]{11})$/.test(r.billingTaxId)) &&
    (r.billingTaxCondition == null ||
      ["CONSUMIDOR_FINAL", "MONOTRIBUTO", "RESPONSABLE_INSCRIPTO", "EXENTO"].includes(r.billingTaxCondition)) &&
    storable(r.billingName)
  );
}

const SQL_PROVINCES = ["C", "B", "K", "H", "U", "X", "W", "E", "P", "Y", "L", "F", "M", "N", "Q", "R", "A", "J", "D", "Z", "S", "G", "V", "T"];

function addressCheck(r: {
  label: string | null;
  line: string;
  unit: string | null;
  city: string;
  provinceCode: string;
  postalCode: string | null;
  notes: string | null;
}): boolean {
  return (
    nonBlankMax(r.label, 40) &&
    charLength(r.line) <= 120 &&
    charLength(btrim(r.line)) >= 3 &&
    nonBlankMax(r.unit, 40) &&
    charLength(r.city) <= 80 &&
    charLength(btrim(r.city)) >= 2 &&
    SQL_PROVINCES.includes(r.provinceCode) &&
    (r.postalCode == null || /^[A-Za-z0-9]{4,8}$/.test(r.postalCode)) &&
    nonBlankMax(r.notes, 200) &&
    [r.label, r.line, r.unit, r.city, r.notes].every(storable)
  );
}

// ── Bordes que intentan colarse (emoji = 2 unidades UTF-16, tabs, NUL, CP en minúscula, 9/10 dígitos…) ────────────
const a = (n: number) => "a".repeat(n);
const astral = (n: number) => "𝒜".repeat(n);
const TEXT_EDGES = [
  "",
  " ",
  "\t",
  " \t a \t ",
  " x ",
  "ab",
  "abc",
  " abc ",
  "\tab\t",
  astral(1),
  astral(2),
  astral(3),
  "a\u0000b",
  "a\nb",
  "\ud800x",
  a(1),
  a(2),
  a(3),
  a(5),
  a(6),
  a(30),
  a(31),
  a(39),
  a(40),
  a(41),
  a(79),
  a(80),
  a(81),
  a(119),
  a(120),
  a(121),
  a(199),
  a(200),
  a(201),
  astral(40),
  astral(41),
  astral(80),
  astral(81),
  astral(120),
  astral(121),
  ` ${a(120)} `,
  ` ${a(80)}\t`,
];

afterEach(() => {
  vi.useRealTimers();
});

describe("[PP-KACC7] paridad zod ↔ CHECK de M27", () => {
  it("[PP-KACC7] el SQL de M27 tiene los mismos rangos que el schema", () => {
    expect(constraintSql("PatientUserProfile_names_check")).toContain(`char_length("firstName") <= 80`);
    expect(constraintSql("PatientUserProfile_names_check")).toContain(`char_length("lastName")  <= 80`);
    expect(constraintSql("PatientUserProfile_documentId_check")).toContain(`'^[0-9A-Za-z][0-9A-Za-z. -]{2,18}[0-9A-Za-z]$'`);
    expect(constraintSql("PatientUserProfile_dateOfBirth_check")).toContain(`DATE '1900-01-01'`);
    expect(constraintSql("PatientUserProfile_phone_check")).toContain(`BETWEEN 6 AND 30`);
    expect(constraintSql("PatientUserProfile_billingName_check")).toContain(`char_length("billingName") <= 120`);
    expect(constraintSql("PatientUserProfile_billingTaxId_check")).toContain(`'^([0-9]{7,8}|[0-9]{11})$'`);
    const cond = constraintSql("PatientUserProfile_billingTaxCondition_check");
    for (const c of BILLING_TAX_CONDITIONS) expect(cond).toContain(`'${c}'`);
    expect(cond.match(/'[A-Z_]+'/g)).toHaveLength(BILLING_TAX_CONDITIONS.length);

    expect(constraintSql("PatientUserAddress_label_check")).toContain(`char_length("label") <= 40`);
    expect(constraintSql("PatientUserAddress_line_check")).toContain(`char_length("line") <= 120 AND char_length(btrim("line")) >= 3`);
    expect(constraintSql("PatientUserAddress_unit_check")).toContain(`char_length("unit") <= 40`);
    expect(constraintSql("PatientUserAddress_city_check")).toContain(`char_length("city") <= 80 AND char_length(btrim("city")) >= 2`);
    expect(constraintSql("PatientUserAddress_postalCode_check")).toContain(`'^[A-Za-z0-9]{4,8}$'`);
    expect(constraintSql("PatientUserAddress_notes_check")).toContain(`char_length("notes") <= 200`);
    const prov = constraintSql("PatientUserAddress_provinceCode_check").match(/'([A-Z])'/g)!.map((x) => x[1]);
    expect(prov).toEqual(SQL_PROVINCES);
    // La lista del repo (M11) es la misma que la de M27.
    expect([...AR_PROVINCE_CODES].sort()).toEqual([...SQL_PROVINCES].sort());
  });

  it("[PP-KACC7] sqlCharLength cuenta como char_length (puntos de código)", () => {
    expect(sqlCharLength("𝒜𝒜")).toBe(2);
    expect("𝒜𝒜".length).toBe(4);
    expect(sqlCharLength("ñandú")).toBe(5);
  });

  it("[PP-KACC7] perfil: todo lo que zod acepta pasa el CHECK, y hay aceptados y rechazados en cada campo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
    const base = { firstName: "Ana", lastName: "Pérez", documentId: "30123456", dateOfBirth: "1990-05-01", phone: "1144445555" };
    const docs = ["1234", "123", "34.567.890", "AB-1234", "x y z w", a(20), a(21), "ñ1234", "1234-", "--12", "30 123 456"];
    const dobs = ["1900-01-01", "1899-12-31", "2026-11-11", "2026-11-12", "1990-02-29", "1992-02-29", ""];
    let accepted = 0;
    let rejected = 0;
    const tryOne = (patch: Record<string, unknown>) => {
      const r = MyProfileInput.safeParse({ ...base, ...patch });
      if (!r.success) return void rejected++;
      accepted++;
      const row = { ...r.data, phone: r.data.phone ?? null, dateOfBirth: r.data.dateOfBirth ?? null };
      expect(profileCheck(row), JSON.stringify(patch)).toBe(true);
    };
    for (const t of TEXT_EDGES) {
      tryOne({ firstName: t });
      tryOne({ lastName: t });
      tryOne({ phone: t });
    }
    for (const d of docs) tryOne({ documentId: d });
    for (const d of dobs) tryOne({ dateOfBirth: d });
    expect(accepted).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(20);
  });

  it("[PP-KACC7] facturación: todo lo que zod acepta pasa el CHECK", () => {
    const base = { billingName: "Lucía Fernández", billingTaxIdKind: "CUIT", billingTaxId: "20-12345678-6", billingTaxCondition: "MONOTRIBUTO" };
    const ids = ["20123456786", "20.123.456.786", "2012345678", "201234567", "1234567", "12345678", "123456", "27345678900", "20 12345678 6", "20/12345678/6", "2O123456786"];
    let accepted = 0;
    for (const kind of ["CUIT", "DNI"]) {
      for (const cond of [...BILLING_TAX_CONDITIONS, "consumidor_final", ""]) {
        for (const id of ids) {
          for (const name of TEXT_EDGES) {
            const r = BillingDataInput.safeParse({ ...base, billingTaxIdKind: kind, billingTaxCondition: cond, billingTaxId: id, billingName: name });
            if (!r.success) continue;
            accepted++;
            expect(billingCheck(r.data), JSON.stringify({ kind, cond, id, name })).toBe(true);
          }
        }
      }
    }
    expect(accepted).toBeGreaterThan(50);
  });

  it("[PP-KACC7] domicilio: todo lo que zod acepta pasa el CHECK de PatientUserAddress", () => {
    const base = { line: "Thames 1520", city: "Palermo", provinceCode: "C" };
    const cps = ["C1414", "c1414", "1414", "141", "C1414ABC", "C1414ABCD", "C 1414", " C1414 ", "", "C1414-A"];
    const provs = [...SQL_PROVINCES, "AR-C", "c", "I", ""];
    let accepted = 0;
    const tryOne = (patch: Record<string, unknown>) => {
      const r = AddressFields.safeParse({ ...base, ...patch });
      if (!r.success) return;
      accepted++;
      expect(addressCheck(r.data), JSON.stringify(patch)).toBe(true);
    };
    for (const t of TEXT_EDGES) for (const k of ["line", "unit", "city", "label", "notes"]) tryOne({ [k]: t });
    for (const cp of cps) tryOne({ postalCode: cp });
    for (const p of provs) tryOne({ provinceCode: p });
    expect(accepted).toBeGreaterThan(60);
  });

  it("[PP-KACC7] los bordes exactos: 3/120 en la calle, 2/80 en la localidad, 40 en unidad y etiqueta, 200 en indicaciones", () => {
    const ok = (p: Record<string, unknown>) => AddressFields.safeParse({ line: "Thames 1520", city: "Palermo", provinceCode: "C", ...p }).success;
    expect([ok({ line: a(3) }), ok({ line: a(2) }), ok({ line: a(120) }), ok({ line: a(121) })]).toEqual([true, false, true, false]);
    expect([ok({ line: astral(2) }), ok({ line: astral(3) }), ok({ line: astral(120) })]).toEqual([false, true, true]);
    expect([ok({ city: a(2) }), ok({ city: a(1) }), ok({ city: a(80) }), ok({ city: a(81) })]).toEqual([true, false, true, false]);
    expect([ok({ unit: a(40) }), ok({ unit: a(41) }), ok({ label: a(40) }), ok({ label: a(41) })]).toEqual([true, false, true, false]);
    expect([ok({ notes: a(200) }), ok({ notes: a(201) })]).toEqual([true, false]);
    // Recortado antes de medir y de guardar: « abc » se guarda «abc».
    const r = AddressFields.parse({ line: "  Thames 1520  ", city: " Palermo ", provinceCode: "C", postalCode: " c1414 ", label: "  ", notes: "" });
    expect(r).toEqual({ line: "Thames 1520", city: "Palermo", provinceCode: "C", postalCode: "C1414", unit: null, label: null, notes: null });
  });
});

describe("[PP-KACC8] datos de facturación", () => {
  const ok = (p: Record<string, unknown>) =>
    BillingDataInput.safeParse({ billingName: "Lucía", billingTaxIdKind: "CUIT", billingTaxId: "20123456786", billingTaxCondition: "CONSUMIDOR_FINAL", ...p });

  it("[PP-KACC8] CUIT: 11 dígitos con verificador; acepta guiones, puntos y espacios y guarda sin separadores", () => {
    expect(isValidCuit("20123456786")).toBe(true);
    expect(isValidCuit("27345678900")).toBe(true);
    expect(isValidCuit("20123456787")).toBe(false);
    // Verificador 10: ese CUIT no existe (AFIP cambia el prefijo).
    for (let d = 0; d <= 9; d++) expect(isValidCuit(`2000000001${d}`)).toBe(false);
    const r = ok({ billingTaxId: "20-12345678-6" });
    expect(r.success && r.data.billingTaxId).toBe("20123456786");
    expect(ok({ billingTaxId: "20-12345678-7" }).success).toBe(false);
    expect(ok({ billingTaxId: "2012345678" }).success).toBe(false);
  });

  it("[PP-KACC8] DNI: 7 u 8 dígitos y solo con Consumidor final; 9 y 10 nunca llegan a la base", () => {
    expect(ok({ billingTaxIdKind: "DNI", billingTaxId: "34.567.890" }).success).toBe(true);
    expect(ok({ billingTaxIdKind: "DNI", billingTaxId: "1234567" }).success).toBe(true);
    expect(ok({ billingTaxIdKind: "DNI", billingTaxId: "123456789" }).success).toBe(false);
    expect(ok({ billingTaxIdKind: "DNI", billingTaxId: "1234567890" }).success).toBe(false);
    const ri = ok({ billingTaxIdKind: "DNI", billingTaxId: "34567890", billingTaxCondition: "RESPONSABLE_INSCRIPTO" });
    expect(ri.success).toBe(false);
    if (!ri.success) expect(ri.error.issues[0]?.path).toEqual(["billingTaxIdKind"]);
  });

  it("[PP-KACC8] condición frente al IVA: los 4 valores exactos (minúsculas o vacío dan 23514 en la base)", () => {
    expect(ok({ billingTaxCondition: "consumidor_final" }).success).toBe(false);
    expect(ok({ billingTaxCondition: "" }).success).toBe(false);
    expect(ok({ billingTaxCondition: "EXENTO" }).success).toBe(true);
  });

  it("[PP-KACC8] tipo y formato para mostrar; leyenda R6", () => {
    expect(billingTaxIdKindOf("20123456786")).toBe("CUIT");
    expect(billingTaxIdKindOf("34567890")).toBe("DNI");
    expect(billingTaxIdKindOf(null)).toBeNull();
    expect(formatBillingTaxId("20123456786")).toBe("20-12345678-6");
    expect(formatBillingTaxId("34567890")).toBe("34.567.890");
    expect(formatBillingTaxId("1234567")).toBe("1.234.567");
    expect(BILLING_DATA_LEGEND).toBe("Los usa el consultorio si te hace una factura.");
  });

  it("[PP-KACC8] strict: ni userId ni claves de más", () => {
    expect(ok({ userId: "otro" }).success).toBe(false);
  });
});

describe("[PP-KACC9] domicilios: hasta 5 y un principal (D-PP-13)", () => {
  const live = (n: number, primaryIdx = 0): LiveAddressLite[] =>
    Array.from({ length: n }, (_, i) => ({ id: `a${i}`, isPrimary: i === primaryIdx, createdAt: new Date(2026, 0, i + 1) }));

  it("[PP-KACC9] tope de 5 vivos: el sexto es `max`; con 4 entra", () => {
    expect(MAX_ACCOUNT_ADDRESSES).toBe(5);
    expect(planAddressMutation(live(5), { kind: "add", isPrimary: false })).toEqual({ ok: false, reason: "max" });
    expect(planAddressMutation(live(4), { kind: "add", isPrimary: false })).toMatchObject({ ok: true, newIsPrimary: false });
    expect(ADDRESS_PLAN_COPY.max).toContain("Quitá uno");
  });

  it("[PP-KACC9] el primero es principal aunque llegue `false`", () => {
    expect(planAddressMutation([], { kind: "add", isPrimary: false })).toEqual({
      ok: true,
      demoteId: null,
      promoteId: null,
      newIsPrimary: true,
      primaryChanged: true,
    });
  });

  it("[PP-KACC9] agregar como principal baja al anterior ANTES (único parcial del principal vivo)", () => {
    expect(planAddressMutation(live(2), { kind: "add", isPrimary: true })).toEqual({
      ok: true,
      demoteId: "a0",
      promoteId: null,
      newIsPrimary: true,
      primaryChanged: true,
    });
  });

  it("[PP-KACC9] elegir otro principal: baja uno, sube el otro; elegir el que ya es: nada", () => {
    expect(planAddressMutation(live(3), { kind: "setPrimary", id: "a2" })).toMatchObject({ ok: true, demoteId: "a0", promoteId: "a2", primaryChanged: true });
    expect(planAddressMutation(live(3), { kind: "setPrimary", id: "a0" })).toMatchObject({ ok: true, demoteId: null, promoteId: null, primaryChanged: false });
  });

  it("[PP-KACC9] el principal no se des-marca: hay que elegir otro", () => {
    expect(planAddressMutation(live(2), { kind: "update", id: "a0", isPrimary: false, coreChanged: false })).toEqual({ ok: false, reason: "needs_primary" });
    expect(ADDRESS_PLAN_COPY.needs_primary).toMatch(/Elegí otro/);
  });

  it("[PP-KACC9] editar el principal propaga solo si cambió lo que ve el consultorio", () => {
    expect(planAddressMutation(live(2), { kind: "update", id: "a0", isPrimary: true, coreChanged: true })).toMatchObject({ ok: true, primaryChanged: true });
    expect(planAddressMutation(live(2), { kind: "update", id: "a0", isPrimary: true, coreChanged: false })).toMatchObject({ ok: true, primaryChanged: false });
    expect(planAddressMutation(live(2), { kind: "update", id: "a1", isPrimary: false, coreChanged: true })).toMatchObject({ ok: true, primaryChanged: false });
    expect(planAddressMutation(live(2), { kind: "update", id: "a1", isPrimary: true, coreChanged: false })).toMatchObject({ ok: true, demoteId: "a0", promoteId: "a1", primaryChanged: true });
  });

  it("[PP-KACC9] quitar el principal sube el vivo más viejo; quitar el único deja ninguno; quitar otro no toca el principal", () => {
    const rows: LiveAddressLite[] = [
      { id: "p", isPrimary: true, createdAt: "2026-03-01T00:00:00Z" },
      { id: "nuevo", isPrimary: false, createdAt: "2026-05-01T00:00:00Z" },
      { id: "viejo", isPrimary: false, createdAt: "2026-01-01T00:00:00Z" },
    ];
    expect(planAddressMutation(rows, { kind: "archive", id: "p" })).toMatchObject({ ok: true, demoteId: null, promoteId: "viejo", primaryChanged: true });
    expect(planAddressMutation(live(1), { kind: "archive", id: "a0" })).toMatchObject({ ok: true, promoteId: null, primaryChanged: true });
    expect(planAddressMutation(rows, { kind: "archive", id: "nuevo" })).toMatchObject({ ok: true, promoteId: null, primaryChanged: false });
  });

  it("[PP-KACC9] un id que no está entre los vivos (de otra cuenta o ya archivado) es `not_found`", () => {
    for (const op of [
      { kind: "archive", id: "zz" },
      { kind: "setPrimary", id: "zz" },
      { kind: "update", id: "zz", isPrimary: true, coreChanged: true },
    ] as const) {
      expect(planAddressMutation(live(2), op)).toEqual({ ok: false, reason: "not_found" });
    }
  });

  it("[PP-KACC9] etiqueta e indicaciones no son un cambio para el consultorio", () => {
    const x = { line: "Thames 1520", unit: null, city: "Palermo", provinceCode: "C" as const, postalCode: "C1414" };
    expect(addressCoreChanged(x, { ...x })).toBe(false);
    expect(addressCoreChanged(x, { ...x, postalCode: null })).toBe(true);
    expect(addressCoreChanged(x, { ...x, unit: "4 A" })).toBe(true);
  });

  it("[PP-KACC9] inputs de las actions: strict, sin userId; agregar arranca no-principal y sin consultorios", () => {
    const base = { line: "Thames 1520", city: "Palermo", provinceCode: "C" };
    expect(AddAddressInput.parse(base)).toMatchObject({ isPrimary: false, propagateToSlugs: [] });
    expect(AddAddressInput.safeParse({ ...base, userId: "u" }).success).toBe(false);
    expect(UpdateAddressInput.safeParse({ ...base, isPrimary: true }).success).toBe(false); // falta id
    const r = AddAddressInput.parse({ ...base, propagateToSlugs: ["kine", "kine", "otro"] });
    expect(r.propagateToSlugs).toEqual(["kine", "otro"]);
    expect(AddAddressInput.safeParse({ ...base, propagateToSlugs: Array.from({ length: 21 }, (_, i) => `s${i}`) }).success).toBe(false);
  });

  it("[PP-KACC9] orden de la lista: principal primero, después por alta", () => {
    const rows = [
      { id: "b", isPrimary: false, createdAt: new Date("2026-02-01") },
      { id: "p", isPrimary: true, createdAt: new Date("2026-03-01") },
      { id: "a", isPrimary: false, createdAt: new Date("2026-01-01") },
    ];
    expect(sortAccountAddresses(rows).map((r) => r.id)).toEqual(["p", "a", "b"]);
  });
});

describe("[PP-KACC10] DTO por allow-list (C-PP6)", () => {
  const profileRow = {
    userId: "u_secreto",
    firstName: "Lucía",
    lastName: "Fernández",
    documentId: "34567890",
    dateOfBirth: new Date("1989-03-14T00:00:00.000Z"),
    phone: "1150234417",
    billingName: "Lucía Fernández",
    billingTaxId: "27345678900",
    billingTaxCondition: "CONSUMIDOR_FINAL",
    termsVersion: "2026-10-27",
    termsAcceptedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date("2026-11-10T12:00:00.000Z"),
  };

  it("[PP-KACC10] perfil: solo las claves permitidas; la fecha como fecha de calendario", () => {
    const dto = toMyProfileDTO(profileRow);
    expect(Object.keys(dto).sort()).toEqual([...MY_PROFILE_DTO_KEYS].sort());
    expect(dto.dateOfBirth).toBe("1989-03-14");
    expect(JSON.stringify(dto)).not.toContain("u_secreto");
    // HF-PASS (M42e): el DTO suma el pasaporte opcional de la cuenta.
    expect(toMyProfileDTO(null)).toEqual({ firstName: null, lastName: null, documentId: null, passport: null, dateOfBirth: null, phone: null, updatedAt: null });
  });

  it("[PP-KACC10] facturación: solo las claves permitidas; una condición fuera de la lista no se inventa", () => {
    const dto = toMyBillingDTO(profileRow);
    expect(Object.keys(dto).sort()).toEqual([...MY_BILLING_DTO_KEYS].sort());
    expect(dto).toEqual({ billingName: "Lucía Fernández", billingTaxId: "27345678900", billingTaxIdKind: "CUIT", billingTaxCondition: "CONSUMIDOR_FINAL" });
    expect(toMyBillingDTO({ ...profileRow, billingTaxCondition: "OTRA" }).billingTaxCondition).toBeNull();
  });

  it("[PP-KACC10] domicilio: sin userId, archivedAt ni createdAt; con el nombre de la provincia", () => {
    const row = {
      id: "addr1",
      userId: "u_secreto",
      label: "Casa",
      line: "Thames 1520",
      unit: "4.° A",
      city: "Palermo",
      provinceCode: "C",
      postalCode: "C1414",
      notes: null,
      isPrimary: true,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date("2026-11-10T12:00:00.000Z"),
    };
    const dto = toMyAddressDTO(row);
    expect(Object.keys(dto).sort()).toEqual([...MY_ADDRESS_DTO_KEYS].sort());
    expect(dto.provinceName).toBe("Ciudad Autónoma de Buenos Aires");
    expect(JSON.stringify(dto)).not.toContain("u_secreto");
  });

  it("[PP-KACC10] la cuenta: las claves del tipo son exactamente las de la allow-list", () => {
    // Si alguien suma una clave al tipo sin sumarla a la lista (o al revés), esto no compila o no da igual.
    const sample: Record<keyof MyAccountDTO, true> = {
      email: true,
      signInProvider: true,
      onboarded: true,
      profile: true,
      billing: true,
      addresses: true,
      canAddAddress: true,
      clinics: true,
    };
    expect(Object.keys(sample).sort()).toEqual([...MY_ACCOUNT_DTO_KEYS].sort());
  });
});

describe("[PP-KACC11] perfil y baja de la cuenta", () => {
  const base = { firstName: "Lucía", lastName: "Fernández", documentId: "34.567.890", phone: "+54 11 5023-4417" };

  it("[PP-KACC11] el DNI se guarda normalizado (sin puntos, espacios ni guiones, en mayúsculas)", () => {
    expect(MyProfileInput.parse(base).documentId).toBe("34567890");
    expect(MyProfileInput.parse({ ...base, documentId: "aa-123 456" }).documentId).toBe("AA123456");
    expect(MyProfileInput.safeParse({ ...base, documentId: "ñ1234567" }).success).toBe(false);
    expect(MyProfileInput.safeParse({ ...base, documentId: "1.2.3" }).success).toBe(false);
  });

  it("[PP-KACC11] fecha opcional: vacía = null; hoy en AR, no en el host", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-11T01:30:00Z")); // 10/11 22:30 en AR
    expect(MyProfileInput.parse({ ...base, dateOfBirth: "" }).dateOfBirth).toBeNull();
    expect(MyProfileInput.parse(base).dateOfBirth).toBeNull();
    expect(MyProfileInput.safeParse({ ...base, dateOfBirth: "2026-11-10" }).success).toBe(true);
    expect(MyProfileInput.safeParse({ ...base, dateOfBirth: "2026-11-11" }).success).toBe(false);
  });

  it("[PP-KACC11] strict: userId, email o términos en el input son rechazo (C-PP1: la identidad sale de la sesión)", () => {
    for (const k of ["userId", "email", "termsVersion", "billingName"]) {
      expect(MyProfileInput.safeParse({ ...base, [k]: "x" }).success, k).toBe(false);
    }
  });

  it("[PP-KACC11] «Eliminar mi cuenta» (G3): solo con la casilla; el mensaje es opcional y acotado", () => {
    expect(RequestAccountDeletionInput.safeParse({}).success).toBe(false);
    expect(RequestAccountDeletionInput.safeParse({ confirm: false }).success).toBe(false);
    expect(RequestAccountDeletionInput.parse({ confirm: true })).toEqual({ confirm: true, message: null });
    expect(RequestAccountDeletionInput.parse({ confirm: true, message: "Gracias\npor todo" }).message).toBe("Gracias\npor todo");
    expect(RequestAccountDeletionInput.safeParse({ confirm: true, message: a(1001) }).success).toBe(false);
  });
});
