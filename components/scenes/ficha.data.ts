import type { ClinicalNoteKind } from "@prisma/client";
import { DEMO_CLINIC, DEMO_PATIENTS, DEMO_PRACTITIONERS, type DemoPractitionerId } from "@/lib/demo-data";

/**
 * GA WEB-1 · Escenas II · lo propio de la escena de historia clínica, armado con el elenco único
 * (`lib/demo-data.ts`). Datos ficticios (D-GA-8) y sin contenido clínico: la escena muestra quién escribió cada
 * ficha y quién la ve, nunca un texto de consulta, ni siquiera inventado.
 *
 * Quien mira es la Lic. Julia Paredes: su ficha está «Solo yo» y la del Lic. Martín Sosa se la compartieron.
 */

export type FichaRow = {
  kind: ClinicalNoteKind;
  author: DemoPractitionerId;
  date: string;
  /** `own` = la escribió quien mira; `shared` = es de un colega y se la compartió. */
  visibility: "own" | "shared";
};

export const FICHA_ROWS: readonly FichaRow[] = [
  { kind: "FIRST_VISIT", author: "demo-pr-julia", date: "19 nov", visibility: "own" },
  { kind: "EVOLUTION", author: "demo-pr-martin", date: "12 nov", visibility: "shared" },
];

export function fichaSceneData() {
  const patient = DEMO_PATIENTS.find((p) => p.id === "demo-pt-lucia");
  if (!patient) throw new Error("demo-data: falta la paciente de la escena");
  return {
    patient: `${patient.firstName} ${patient.lastName}`,
    clinic: { name: DEMO_CLINIC.name, initials: DEMO_CLINIC.initials },
    rows: FICHA_ROWS.map((r) => {
      const author = DEMO_PRACTITIONERS.find((p) => p.id === r.author);
      if (!author) throw new Error(`demo-data: no existe ${r.author}`);
      return { ...r, author: { name: author.name, color: author.color } };
    }),
  };
}
