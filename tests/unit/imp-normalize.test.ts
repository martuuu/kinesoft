/**
 * [IMP-NORM1-12] Normalización pura del import de pacientes (BC1, C-IMP3 = `bc-design-imp.md` §B.3 literal).
 *
 * Datos SINTÉTICOS: nunca el archivo real de `.docs/`. Los formatos imitan lo que trae el export de drapp y la planilla
 * en castellano (CUIT en el campo DNI, `+54 911…`, varios emails en una celda, cobertura «OS - Plan #afiliado», serial
 * de Excel), que es lo que mide §E.
 *
 * Fechas: el nacimiento es la excepción `dateOfBirth` (medianoche UTC). Corré este archivo con `TZ=UTC` y con
 * `TZ=America/Argentina/Buenos_Aires`: tiene que dar lo mismo (el host no interviene).
 */
import { describe, it, expect } from "vitest";
import {
  normalizeImportDni,
  normalizeImportPhones,
  normalizeImportEmails,
  normalizeImportBirthDate,
  birthDateToUtc,
  parseImportCoverage,
  parseImportCoverages,
  normalizePersonName,
  nameKey,
  nameKeyTokens,
  phoneMatchKey,
  normalizeImportPatient,
} from "@/lib/patient-import/normalize";
import { parsePatientSex, PATIENT_SEX_LABELS, PATIENT_SEX_VALUES, isPatientSex } from "@/lib/patient-sex";

const TODAY = "2026-11-12";

describe("[IMP-NORM] DNI", () => {
  it("[IMP-NORM1] CUIT de 11 dígitos con prefijo válido → los 8 del medio, con aviso", () => {
    expect(normalizeImportDni("20-30123456-7")).toEqual({ value: "30123456", warning: "DNI_FROM_CUIT" });
    expect(normalizeImportDni("27301234564")).toEqual({ value: "30123456", warning: "DNI_FROM_CUIT" });
    for (const p of ["23", "24", "30", "33", "34"]) {
      expect(normalizeImportDni(`${p}123456789`).value).toBe("12345678");
    }
    // 11 dígitos con otro prefijo no es CUIT: se guarda tal cual con aviso de largo.
    expect(normalizeImportDni("11123456789")).toEqual({ value: "11123456789", warning: "DNI_UNUSUAL" });
  });

  it("[IMP-NORM2] DNI con puntos, espacios o guiones → solo dígitos, sin aviso (7 u 8)", () => {
    expect(normalizeImportDni("30.123.456")).toEqual({ value: "30123456", warning: null });
    expect(normalizeImportDni(" 30 123 456 ")).toEqual({ value: "30123456", warning: null });
    expect(normalizeImportDni("5.123.456")).toEqual({ value: "5123456", warning: null });
    // Coincide con `normalizeDocumentId` (y con `patient_dni_norm` de M30): misma persona.
    expect(normalizeImportDni("30-123-456").value).toBe("30123456");
  });

  it("[IMP-NORM3] alfanumérico y largos raros se guardan con aviso; < 4 caracteres o vacío → sin DNI", () => {
    expect(normalizeImportDni("aa123456")).toEqual({ value: "AA123456", warning: "DNI_ALPHANUMERIC" });
    expect(normalizeImportDni("123456")).toEqual({ value: "123456", warning: "DNI_UNUSUAL" });
    expect(normalizeImportDni("123456789")).toEqual({ value: "123456789", warning: "DNI_UNUSUAL" });
    expect(normalizeImportDni("1234567890")).toEqual({ value: "1234567890", warning: "DNI_UNUSUAL" });
    expect(normalizeImportDni("1.2")).toEqual({ value: null, warning: "DNI_TOO_SHORT" });
    expect(normalizeImportDni("")).toEqual({ value: null, warning: null });
    expect(normalizeImportDni(null)).toEqual({ value: null, warning: null });
    expect(normalizeImportDni("  -  ")).toEqual({ value: null, warning: null });
  });
});

describe("[IMP-NORM] teléfonos", () => {
  it("[IMP-NORM4] `+54 911…`, `+54 9 11…` y `+549…` → el mismo E.164; clave = últimos 8 dígitos", () => {
    const forms = ["+54 911 2345-6789", "+54 9 11 2345 6789", "+5491123456789", "011 15 2345-6789"];
    for (const f of forms) {
      const r = normalizeImportPhones(f);
      expect(r.phones).toEqual([{ value: "+5491123456789", key: "23456789", e164: true }]);
      expect(r.warnings).toEqual([]);
    }
    // Varios en una celda (`;` `,` `/`), deduplicados por clave y en el orden del archivo.
    const many = normalizeImportPhones("+54 9 11 2345 6789; 351 512 3456 / 011 15 2345-6789, +54 9 351 5123456");
    expect(many.phones.map((p) => p.value)).toEqual(["+5491123456789", "+5493515123456"]);
    expect(phoneMatchKey("+54 9 351 512-3456")).toBe("15123456");
  });

  it("[IMP-NORM5] un fijo (o lo que no es celular) queda crudo con aviso; la clave sigue siendo los últimos 8", () => {
    const r = normalizeImportPhones("011 4321-5678");
    expect(r.phones).toEqual([{ value: "011 4321-5678", key: "43215678", e164: false }]);
    expect(r.warnings).toEqual(["PHONE_NOT_MOBILE"]);
    expect(normalizeImportPhones("").phones).toEqual([]);
    expect(normalizeImportPhones(null)).toEqual({ phones: [], warnings: [] });
    // Basura sin dígitos suficientes: no se guarda (no hay clave con la que deduplicar) y avisa.
    expect(normalizeImportPhones("no tiene")).toEqual({ phones: [], warnings: ["PHONE_INVALID"] });
    expect(phoneMatchKey("123")).toBeNull();
  });
});

describe("[IMP-NORM] emails", () => {
  it("[IMP-NORM6] varios emails: split, trim, minúsculas, inválidos fuera con aviso, sin repetidos", () => {
    const r = normalizeImportEmails(" Ana.Perez@Example.com ; ana.perez@example.com, juan@ejemplo.com.ar / malo@ ;sin-arroba");
    expect(r.emails).toEqual(["ana.perez@example.com", "juan@ejemplo.com.ar"]);
    expect(r.warnings).toEqual(["EMAIL_INVALID", "EMAIL_INVALID"]);
    expect(normalizeImportEmails("a@b.co c@d.com").emails).toEqual(["a@b.co", "c@d.com"]);
    expect(normalizeImportEmails(undefined)).toEqual({ emails: [], warnings: [] });
  });
});

describe("[IMP-NORM] nacimiento (dateOfBirth = medianoche UTC)", () => {
  it("[IMP-NORM7] `DD/MM/YYYY` (y `-`/`.`, día y mes de un dígito) e ISO → Y-M-D", () => {
    expect(normalizeImportBirthDate("03/05/1980", TODAY)).toEqual({ ymd: "1980-05-03", warning: null });
    expect(normalizeImportBirthDate("3-5-1980", TODAY).ymd).toBe("1980-05-03");
    expect(normalizeImportBirthDate("31.12.1999", TODAY).ymd).toBe("1999-12-31");
    expect(normalizeImportBirthDate("1980-05-03", TODAY).ymd).toBe("1980-05-03");
    // drapp a veces exporta el ISO con hora: se toma la fecha escrita, sin pasar por el TZ del host.
    expect(normalizeImportBirthDate("1980-05-03T00:00:00.000Z", TODAY).ymd).toBe("1980-05-03");
    expect(birthDateToUtc("1980-05-03").toISOString()).toBe("1980-05-03T00:00:00.000Z");
  });

  it("[IMP-NORM8] serial de Excel (número o texto) y Date de ExcelJS → Y-M-D UTC", () => {
    expect(normalizeImportBirthDate(29344, TODAY).ymd).toBe("1980-05-03");
    expect(normalizeImportBirthDate("29344", TODAY).ymd).toBe("1980-05-03");
    expect(normalizeImportBirthDate(29344.75, TODAY).ymd).toBe("1980-05-03");
    expect(normalizeImportBirthDate(new Date(Date.UTC(1980, 4, 3)), TODAY).ymd).toBe("1980-05-03");
  });

  it("[IMP-NORM9] fuera de 1900..hoy o fecha imposible → null con aviso; vacío → null sin aviso", () => {
    expect(normalizeImportBirthDate("31/12/1899", TODAY)).toEqual({ ymd: null, warning: "DOB_OUT_OF_RANGE" });
    expect(normalizeImportBirthDate("13/11/2026", TODAY)).toEqual({ ymd: null, warning: "DOB_OUT_OF_RANGE" });
    expect(normalizeImportBirthDate("12/11/2026", TODAY).ymd).toBe("2026-11-12");
    expect(normalizeImportBirthDate("01/01/1900", TODAY).ymd).toBe("1900-01-01");
    expect(normalizeImportBirthDate("31/02/1990", TODAY)).toEqual({ ymd: null, warning: "DOB_INVALID" });
    expect(normalizeImportBirthDate("1980", TODAY)).toEqual({ ymd: null, warning: "DOB_INVALID" });
    expect(normalizeImportBirthDate("ayer", TODAY)).toEqual({ ymd: null, warning: "DOB_INVALID" });
    expect(normalizeImportBirthDate("", TODAY)).toEqual({ ymd: null, warning: null });
    expect(normalizeImportBirthDate(null, TODAY)).toEqual({ ymd: null, warning: null });
  });
});

describe("[IMP-NORM] coberturas", () => {
  it("[IMP-NORM10] « - » parte OS y plan (en el primero); «#» → número de afiliado sin espacios", () => {
    expect(parseImportCoverage("OSDE - 210 #123 456 78")).toEqual({
      insurerName: "OSDE",
      planName: "210",
      memberId: "12345678",
    });
    expect(parseImportCoverage("Galeno - Plata - 220")).toEqual({
      insurerName: "Galeno",
      planName: "Plata - 220",
      memberId: null,
    });
    expect(parseImportCoverage("IOMA #12345/01")).toEqual({ insurerName: "IOMA", planName: null, memberId: "12345/01" });
    // Un guion sin espacios es parte del nombre.
    expect(parseImportCoverage("  Unión   Personal-Classic ")).toEqual({
      insurerName: "Unión Personal-Classic",
      planName: null,
      memberId: null,
    });
    expect(parseImportCoverage("#999")).toBeNull();
    expect(parseImportCoverage("")).toBeNull();
    expect(parseImportCoverages("OSDE - 210 #1; Swiss Medical | PAMI").map((c) => c.insurerName)).toEqual([
      "OSDE",
      "Swiss Medical",
      "PAMI",
    ]);
  });
});

describe("[IMP-NORM] sexo", () => {
  it("[IMP-NORM11] female/F/Femenino/Mujer → FEMALE; male/M/Masculino/Hombre → MALE; resto null", () => {
    for (const v of ["female", "F", " femenino ", "MUJER", "Female"]) expect(parsePatientSex(v)).toBe("FEMALE");
    for (const v of ["male", "m", "Masculino", "hombre", "MALE"]) expect(parsePatientSex(v)).toBe("MALE");
    for (const v of ["", null, undefined, "otro", "x", "unknown", 1]) expect(parsePatientSex(v)).toBeNull();
    expect(PATIENT_SEX_VALUES).toEqual(["FEMALE", "MALE", "X", "UNDISCLOSED"]);
    expect(PATIENT_SEX_LABELS).toEqual({
      FEMALE: "Femenino",
      MALE: "Masculino",
      X: "X",
      UNDISCLOSED: "Prefiero no decir",
    });
    expect(isPatientSex("X")).toBe(true);
    expect(isPatientSex("OTHER")).toBe(false);
  });
});

describe("[IMP-NORM] nombres y fila completa", () => {
  it("[IMP-NORM12] nombres, clave de comparación y la fila normalizada", () => {
    expect(normalizePersonName("  JUAN   CARLOS ")).toBe("Juan Carlos");
    expect(normalizePersonName("maría josé")).toBe("María José");
    expect(normalizePersonName("de la PEÑA")).toBe("de la PEÑA"); // mezcla: se respeta
    expect(normalizePersonName("O'BRIEN-SMITH")).toBe("O'Brien-Smith");
    expect(nameKeyTokens("María José", "de la Peña y Gómez")).toEqual(["maria", "jose", "pena", "gomez"]);
    expect(nameKey("Peña, María José")).toBe(nameKey("MARIA JOSE", "pena"));

    const row = normalizeImportPatient(
      {
        firstName: "ANA",
        lastName: "pérez",
        documentId: "27-30123456-4",
        birthDate: "03/05/1980",
        sex: "F",
        phones: "+54 9 11 2345 6789; 011 4321-5678",
        emails: "Ana@Example.com; malo",
        coverage: "OSDE - 210 #123",
        externalId: " abc123 ",
      },
      { today: TODAY },
    );
    expect(row).toEqual({
      firstName: "Ana",
      lastName: "Pérez",
      nameKey: "ana perez",
      documentId: "30123456",
      dateOfBirth: "1980-05-03",
      sex: "FEMALE",
      phones: [
        { value: "+5491123456789", key: "23456789", e164: true },
        { value: "011 4321-5678", key: "43215678", e164: false },
      ],
      emails: ["ana@example.com"],
      coverages: [{ insurerName: "OSDE", planName: "210", memberId: "123" }],
      externalId: "abc123",
      warnings: ["DNI_FROM_CUIT", "PHONE_NOT_MOBILE", "EMAIL_INVALID"],
    });

    const empty = normalizeImportPatient({ firstName: "  ", lastName: null }, { today: TODAY });
    expect(empty.warnings).toEqual(["NAME_MISSING"]);
    expect(empty.documentId).toBeNull();
    expect(empty.nameKey).toBe("");
  });
});
