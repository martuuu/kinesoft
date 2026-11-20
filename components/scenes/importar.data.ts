import type { ImportFieldKey, ImportTabKey } from "@/lib/patient-import/copy";
import { DEMO_PATIENTS, type DemoPatientId } from "@/lib/demo-data";
import { formatDocumentId } from "@/components/portal/profile/profile-format";

/**
 * GA WEB-1 · Escenas II · lo propio de «Importá tus pacientes», armado con el elenco único (`lib/demo-data.ts`).
 * Datos ficticios (D-GA-8).
 *
 * La planilla es el archivo TAL CUAL llega: desprolijo, como los de verdad (mayúsculas mezcladas, DNI con y sin
 * puntos, celdas vacías). Por eso sus celdas van escritas a mano y no salen de `DEMO_PATIENTS`; son las mismas cinco
 * personas, en el mismo orden, y el test afirma que el DNI y el teléfono de cada fila son los del elenco.
 * La revisión, en cambio, muestra los datos ya ordenados: esos sí salen del elenco.
 *
 * Los números cierran: las filas de la planilla son la suma de los tres grupos del resumen.
 */

export const PLANILLA = {
  file: "pacientes-2026.xlsx",
  /** Encabezados tal como vienen en el archivo. */
  columns: ["APELLIDO Y NOMBRE", "DOC", "TEL", "OS"],
  /** `null` = celda vacía; `flag` marca las celdas que el import va a señalar. */
  rows: [
    [{ v: "GIMENEZ LUCIA" }, { v: "00.000.142" }, { v: "11 5555-0142" }, { v: "COBERTURA RIO" }],
    [{ v: "Herrera, Nicolás" }, { v: "00000187" }, { v: "1155550187" }, { v: "Prestar Salud" }],
    [{ v: "ibañez olga" }, { v: null, flag: true }, { v: "011 5555 0119" }, { v: "mutual arrayan" }],
    [{ v: "Quiroga Ramiro" }, { v: "00.000.105" }, { v: "s/d", flag: true }, { v: "particular" }],
    [{ v: "RUIZ VALENTINA" }, { v: "00.000.163" }, { v: "11 5555-0163" }, { v: "Salud Ceibo" }],
  ] as { v: string | null; flag?: boolean }[][],
} as const;

/** Qué columna del archivo va a qué dato del paciente (los nombres de los datos salen de `IMPORT_FIELD_LABELS`). */
export const IMPORTAR_MAPPING: readonly { column: string; fields: readonly ImportFieldKey[] }[] = [
  { column: "APELLIDO Y NOMBRE", fields: ["lastName", "firstName"] },
  { column: "DOC", fields: ["documentId"] },
  { column: "TEL", fields: ["phone"] },
  { column: "OS", fields: ["coverage"] },
];

/**
 * Los tres pacientes que muestra la revisión: `tab` = en qué pestaña cae. El color del avatar es de la escena (los
 * pacientes del elenco no llevan color); va como token entero.
 */
const REVIEW: readonly { patient: DemoPatientId; color: string; tab: Extract<ImportTabKey, "new" | "imported"> }[] = [
  { patient: "demo-pt-lucia", color: "var(--sky-700)", tab: "new" },
  { patient: "demo-pt-olga", color: "var(--sky-500)", tab: "new" },
  { patient: "demo-pt-nicolas", color: "var(--lime-700)", tab: "imported" },
];

export type ImportarRow = {
  initials: string;
  color: string;
  /** «Apellido, Nombre», como lo ordena la revisión. */
  name: string;
  /** Con puntos de miles; `null` = le falta el DNI (la fila lleva «Falta DNI»). */
  dni: string | null;
  coverage: string;
  tab: Extract<ImportTabKey, "new" | "imported">;
};

export function importarRows(): ImportarRow[] {
  return REVIEW.map((r) => {
    const p = DEMO_PATIENTS.find((x) => x.id === r.patient);
    if (!p) throw new Error(`demo-data: no existe ${r.patient}`);
    return {
      initials: p.firstName.charAt(0) + p.lastName.charAt(0),
      color: r.color,
      name: `${p.lastName}, ${p.firstName}`,
      // `formatDocumentId` es el formato del producto (perfil del portal): «00.000.142». `Number(…).toLocaleString` se
      // comía los ceros de adelante de los DNI de ejemplo (`00000142` → «142»).
      dni: p.documentId ? formatDocumentId(p.documentId) : null,
      coverage: p.obraSocial,
      tab: r.tab,
    };
  });
}

/** Resumen antes de importar. `PLANILLA_ROW_COUNT` es la suma (lo afirma el test). */
export const IMPORTAR_SUMMARY = { new: 198, review: 11, imported: 5 } as const;
export const PLANILLA_ROW_COUNT = IMPORTAR_SUMMARY.new + IMPORTAR_SUMMARY.review + IMPORTAR_SUMMARY.imported;
