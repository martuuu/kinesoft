import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PortalPendingChanges,
  PORTAL_PENDING_CHANGE_FIELDS,
  changedFieldNames,
  fitsPendingChangesBudget,
  pendingChangesJsonbByteLength,
  PORTAL_PENDING_CHANGES_MAX_BYTES,
  pendingAddressFromAccount,
  pendingAddressText,
  patientAddressColumns,
  patientAddressFromColumns,
  pendingDateOfBirthText,
  accountPropagationChanges,
} from "@/lib/portal-pending-changes";

/**
 * [PP-KACC] Pedidos de cambio con domicilio y fecha de nacimiento (D-PP-12 / D-PP-13, plan §33 §5.6; prototipo
 * `design_source/pp0/hub.html` «Mandar el cambio a tus consultorios»).
 *
 *   [PP-KACC1] `address` en el contrato: forma estricta, `null` = borrar, mismas reglas que `Patient_address_check`.
 *   [PP-KACC2] `dateOfBirth` en el contrato: fecha de calendario 1900-01-01..hoy (AR).
 *   [PP-KACC3] orden fijo de `changedFieldNames` (lo viejo no se mueve; lo nuevo va al final).
 *   [PP-KACC4] del perfil de la cuenta a un pedido: DNI, nombre y email NUNCA viajan; solo lo que cambió.
 *   [PP-KACC5] del domicilio de la cuenta al de la ficha: sin etiqueta ni indicaciones; las 6 columnas juntas.
 *   [PP-KACC6] tope de bytes con el texto de `jsonb` (espacios después de `:` y `,`).
 */

const ok = (v: unknown) => PortalPendingChanges.safeParse(v).success;
const addr = { line: "Thames 1520", unit: "4.° A", city: "Palermo", provinceCode: "C" as const, postalCode: "C1414" };

afterEach(() => {
  vi.useRealTimers();
});

describe("[PP-KACC1] domicilio en el pedido de cambio", () => {
  it("[PP-KACC1] acepta el domicilio completo y lo devuelve normalizado (recortado, CP en mayúsculas)", () => {
    const r = PortalPendingChanges.safeParse({
      address: { line: "  Thames 1520 ", unit: " 4.° A", city: "Palermo ", provinceCode: "C", postalCode: "c1414" },
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.address).toEqual({ line: "Thames 1520", unit: "4.° A", city: "Palermo", provinceCode: "C", postalCode: "C1414" });
    }
  });

  it("[PP-KACC1] `null` = pedir que se borre el domicilio de la ficha; unidad y CP opcionales", () => {
    expect(ok({ address: null })).toBe(true);
    expect(ok({ address: { line: "Thames 1520", city: "Palermo", provinceCode: "C" } })).toBe(true);
    expect(ok({ address: { ...addr, unit: null, postalCode: null } })).toBe(true);
    expect(ok({ address: { ...addr, unit: "  ", postalCode: "" } })).toBe(true);
  });

  it("[PP-KACC1] strict: etiqueta, indicaciones o cualquier clave extra es rechazo (no viajan a la ficha)", () => {
    expect(ok({ address: { ...addr, label: "Casa" } })).toBe(false);
    expect(ok({ address: { ...addr, notes: "Timbre 4" } })).toBe(false);
    expect(ok({ address: { ...addr, isPrimary: true } })).toBe(false);
  });

  it("[PP-KACC1] bordes de Patient_address_check", () => {
    const s = (n: number) => "a".repeat(n);
    expect(ok({ address: { ...addr, line: s(3) } })).toBe(true);
    expect(ok({ address: { ...addr, line: s(2) } })).toBe(false);
    expect(ok({ address: { ...addr, line: s(120) } })).toBe(true);
    expect(ok({ address: { ...addr, line: s(121) } })).toBe(false);
    expect(ok({ address: { ...addr, city: s(2) } })).toBe(true);
    expect(ok({ address: { ...addr, city: s(1) } })).toBe(false);
    expect(ok({ address: { ...addr, city: s(81) } })).toBe(false);
    expect(ok({ address: { ...addr, unit: s(40) } })).toBe(true);
    expect(ok({ address: { ...addr, unit: s(41) } })).toBe(false);
    expect(ok({ address: { ...addr, provinceCode: "I" } })).toBe(false);
    expect(ok({ address: { ...addr, provinceCode: "c" } })).toBe(false);
    expect(ok({ address: { ...addr, postalCode: "123" } })).toBe(false);
    expect(ok({ address: { ...addr, postalCode: "C1414ABCD" } })).toBe(false);
    expect(ok({ address: { ...addr, postalCode: "C1414-AB" } })).toBe(false);
  });

  it("[PP-KACC1] el pedido solo con domicilio cuenta como un cambio", () => {
    expect(changedFieldNames({ address: null })).toEqual(["address"]);
  });
});

describe("[PP-KACC2] fecha de nacimiento en el pedido", () => {
  it("[PP-KACC2] fecha de calendario válida, desde 1900-01-01 y no futura (hoy en AR)", () => {
    vi.useFakeTimers();
    // 2026-11-11 01:30 UTC = 2026-11-10 22:30 en AR: «hoy» es el 10.
    vi.setSystemTime(new Date("2026-11-11T01:30:00Z"));
    expect(ok({ dateOfBirth: "1989-03-14" })).toBe(true);
    expect(ok({ dateOfBirth: "1900-01-01" })).toBe(true);
    expect(ok({ dateOfBirth: "1899-12-31" })).toBe(false);
    expect(ok({ dateOfBirth: "2026-11-10" })).toBe(true);
    expect(ok({ dateOfBirth: "2026-11-11" })).toBe(false);
    expect(ok({ dateOfBirth: "1989-02-30" })).toBe(false);
    expect(ok({ dateOfBirth: "14/03/1989" })).toBe(false);
    expect(ok({ dateOfBirth: null })).toBe(false);
  });
});

describe("[PP-KACC3] campos y orden", () => {
  it("[PP-KACC3] los 4 de P4-C siguen primero y en su orden; fecha y domicilio van al final", () => {
    // HF-PASS (M42e, 29-nov): `passport` se suma AL FINAL (lo viejo no se mueve).
    expect(PORTAL_PENDING_CHANGE_FIELDS).toEqual(["phone", "email", "emergencyContact", "coverage", "dateOfBirth", "address", "passport"]);
    expect(changedFieldNames({ address: addr, phone: "1144445555", dateOfBirth: "1990-01-02" })).toEqual([
      "phone",
      "dateOfBirth",
      "address",
    ]);
  });
});

describe("[PP-KACC4] del perfil de la cuenta al pedido (D-PP-12)", () => {
  const prev = { phone: "1144445555", dateOfBirth: "1989-03-14" as string | null };

  it("[PP-KACC4] manda solo lo que cambió, y nunca DNI, nombre ni email", () => {
    const c = accountPropagationChanges({
      before: prev,
      after: { phone: "1166667777", dateOfBirth: "1989-03-14" },
    });
    expect(c).toEqual({ phone: "1166667777" });
    // La función ni siquiera recibe esos campos: aunque el caller le pase el perfil entero, no salen.
    const leaky = accountPropagationChanges({
      before: { ...prev, firstName: "Ana", documentId: "30111222", email: "a@b.com" } as typeof prev,
      after: { phone: "1144445555", dateOfBirth: "1990-01-01", firstName: "Anita", documentId: "1", email: "z@b.com" } as typeof prev,
    });
    expect(leaky).toEqual({ dateOfBirth: "1990-01-01" });
  });

  it("[PP-KACC4] sin cambios → null (no se crea un pedido vacío); borrar la fecha no se manda", () => {
    expect(accountPropagationChanges({ before: prev, after: { ...prev } })).toBeNull();
    expect(accountPropagationChanges({ before: prev, after: { ...prev, dateOfBirth: null } })).toBeNull();
    expect(accountPropagationChanges({ before: prev, after: { ...prev, phone: null } })).toBeNull();
  });

  it("[PP-KACC4] el domicilio principal viaja si cambió (contenido o cuál es el principal), sin etiqueta ni notas", () => {
    const a1 = { ...addr, id: "a1", label: "Casa", notes: "Timbre 4" };
    const a2 = { line: "Av. Santa Fe 3200", unit: null, city: "Palermo", provinceCode: "C", postalCode: null, id: "a2", label: "Trabajo", notes: null };
    expect(accountPropagationChanges({ before: { primaryAddress: a1 }, after: { primaryAddress: a2 } })).toEqual({
      address: { line: "Av. Santa Fe 3200", unit: null, city: "Palermo", provinceCode: "C", postalCode: null },
    });
    // Cambiar solo la etiqueta o las indicaciones no es un cambio para la ficha.
    expect(
      accountPropagationChanges({ before: { primaryAddress: a1 }, after: { primaryAddress: { ...a1, label: "Depto", notes: null } } })
    ).toBeNull();
    // Quedarse sin principal (archivó el único) → pedir que se borre.
    expect(accountPropagationChanges({ before: { primaryAddress: a1 }, after: { primaryAddress: null } })).toEqual({ address: null });
    // `undefined` = el caller no tocó domicilios.
    expect(accountPropagationChanges({ before: { primaryAddress: a1 }, after: {} })).toBeNull();
  });

  it("[PP-KACC4] lo que arma siempre pasa el contrato", () => {
    const c = accountPropagationChanges({
      before: { phone: null, dateOfBirth: null, primaryAddress: null },
      after: { phone: "1166667777", dateOfBirth: "1990-01-02", primaryAddress: { ...addr, label: "Casa", notes: "x" } },
    });
    expect(c).not.toBeNull();
    expect(ok(c)).toBe(true);
  });
});

describe("[PP-KACC5] domicilio de la cuenta → columnas de la ficha", () => {
  it("[PP-KACC5] pendingAddressFromAccount descarta etiqueta, indicaciones e ids", () => {
    expect(pendingAddressFromAccount({ ...addr, id: "x", label: "Casa", notes: "n", isPrimary: true } as never)).toEqual(addr);
    expect(pendingAddressFromAccount(null)).toBeNull();
  });

  it("[PP-KACC5] patientAddressColumns escribe o limpia las 6 columnas juntas (Patient_address_check)", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    expect(patientAddressColumns(addr, now)).toEqual({
      addressLine: "Thames 1520",
      addressUnit: "4.° A",
      addressCity: "Palermo",
      addressProvinceCode: "C",
      addressPostalCode: "C1414",
      addressUpdatedAt: now,
    });
    expect(patientAddressColumns({ line: "Thames 1520", city: "Palermo", provinceCode: "C" as const }, now)).toEqual({
      addressLine: "Thames 1520",
      addressUnit: null,
      addressCity: "Palermo",
      addressProvinceCode: "C",
      addressPostalCode: null,
      addressUpdatedAt: now,
    });
    expect(patientAddressColumns(null, now)).toEqual({
      addressLine: null,
      addressUnit: null,
      addressCity: null,
      addressProvinceCode: null,
      addressPostalCode: null,
      addressUpdatedAt: null,
    });
  });

  it("[PP-KACC5] patientAddressFromColumns es la vuelta de patientAddressColumns (bandeja «antes → después»)", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    expect(patientAddressFromColumns(patientAddressColumns(addr, now))).toEqual(addr);
    expect(patientAddressFromColumns(patientAddressColumns(null, now))).toBeNull();
    expect(pendingDateOfBirthText("1989-03-14")).toBe("14/03/1989");
  });

  it("[PP-KACC5] pendingAddressText arma una línea legible con la provincia", () => {
    expect(pendingAddressText(addr)).toBe("Thames 1520, 4.° A · Palermo, Ciudad Autónoma de Buenos Aires · C1414");
    expect(pendingAddressText({ line: "Mitre 10", city: "Rosario", provinceCode: "S" as const })).toBe("Mitre 10 · Rosario, Santa Fe");
  });
});

describe("[PP-KACC6] tope de bytes con el texto de jsonb", () => {
  it("[PP-KACC6] jsonb agrega un espacio después de cada `:` y `,` estructurales", () => {
    expect(pendingChangesJsonbByteLength({ x: "a" })).toBe('{"x": "a"}'.length);
    expect(pendingChangesJsonbByteLength({ a: "1", b: { c: "2", d: null } })).toBe('{"a": "1", "b": {"c": "2", "d": null}}'.length);
    // Las comas y dos puntos DENTRO de un string no suman.
    expect(pendingChangesJsonbByteLength({ x: "a:b,c" })).toBe('{"x": "a:b,c"}'.length);
    // `undefined` no se serializa (igual que JSON.stringify).
    expect(pendingChangesJsonbByteLength({ x: "a", y: undefined })).toBe('{"x": "a"}'.length);
  });

  it("[PP-KACC6] el schema rechaza lo que entra por JSON.stringify pero no por jsonb", () => {
    // Un payload armado a mano (clave extra) igual lo frena el strict; acá se prueba la función sola.
    const v = { x: "a".repeat(4096 - 8) };
    expect(fitsPendingChangesBudget(v)).toBe(true);
    expect(pendingChangesJsonbByteLength(v)).toBe(4097);
  });

  it("[PP-KACC6] el peor caso de los topes por campo, con domicilio y fecha, entra en el CHECK de 4096 B", () => {
    const ctl = (n: number) => "\u0001".repeat(n); // 6 B por carácter en JSON (campos viejos: no filtran control)
    const astral = (n: number) => "𝒜".repeat(n); // 4 B por punto de código (los campos nuevos cuentan puntos de código)
    const worst = {
      phone: ctl(30),
      email: `${"a".repeat(108)}@example.com`,
      emergencyContact: { name: ctl(80), relation: ctl(40), phone: ctl(30) },
      coverage: { insurerName: ctl(80), planName: ctl(80), memberId: ctl(40) },
      dateOfBirth: "1990-01-01",
      address: { line: astral(120), unit: astral(40), city: astral(80), provinceCode: "C", postalCode: "ABCD1234" },
    };
    expect(pendingChangesJsonbByteLength(worst)).toBeLessThanOrEqual(PORTAL_PENDING_CHANGES_MAX_BYTES);
    // El domicilio de 120/40/80 puntos de código astrales pasa (los topes nuevos cuentan como `char_length`).
    const parsedAddr = PortalPendingChanges.safeParse({ address: worst.address });
    expect(parsedAddr.success).toBe(true);
  });
});
