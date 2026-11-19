import type { ReceptionState } from "@/lib/reception-state-core";
import {
  DEMO_CLINIC,
  DEMO_PATIENTS,
  DEMO_PRACTITIONERS,
  DEMO_SERVICES,
  type DemoPatientId,
  type DemoPractitionerId,
  type DemoServiceId,
} from "@/lib/demo-data";

/**
 * GA WEB-1 · Escenas II · lo propio de la escena de Recepción y de la pantalla de TV, armado con el elenco único
 * (`lib/demo-data.ts`). Datos ficticios (D-GA-8).
 *
 * Es otro momento del mismo jueves que la agenda del hero: las 10:33, cuando Lucía —que reservó a la mañana por el
 * turnero— llega a su primera consulta. Por eso las filas no son `DEMO_BOOKINGS` (la foto de las 09:40) sino las de
 * «Un día en tu consultorio» del diseño, con las mismas personas.
 *
 * Acá van datos, no rótulos: el estado es el `ReceptionState` real y el texto lo arma `stateTagText` en la escena.
 */

export type RecepcionRow = {
  time: string;
  patient: DemoPatientId;
  service: DemoServiceId;
  practitioner: DemoPractitionerId;
  /** Estado con el que termina la escena. */
  state: ReceptionState;
  /**
   * La fila que cuenta la historia: arranca «por llegar», pasa a la sala con estos minutos de espera y termina en
   * `state`. Una sola por escena.
   */
  story?: { waitingMinutes: number };
};

export const RECEPCION_ROWS: readonly RecepcionRow[] = [
  { time: "10:00", patient: "demo-pt-hector", service: "demo-sv-osteo", practitioner: "demo-pr-martin", state: "en-atencion" },
  { time: "10:30", patient: "demo-pt-lucia", service: "demo-sv-primera", practitioner: "demo-pr-julia", state: "llamado", story: { waitingMinutes: 3 } },
  { time: "10:30", patient: "demo-pt-rocio", service: "demo-sv-manual", practitioner: "demo-pr-carla", state: "por-llegar" },
  { time: "11:00", patient: "demo-pt-paula", service: "demo-sv-primera", practitioner: "demo-pr-martin", state: "por-llegar" },
  { time: "09:30", patient: "demo-pt-nicolas", service: "demo-sv-kine", practitioner: "demo-pr-julia", state: "atendido" },
];

const byId = <T extends { id: string }>(list: readonly T[], id: string): T => {
  const found = list.find((x) => x.id === id);
  if (!found) throw new Error(`demo-data: no existe ${id}`);
  return found;
};

export const recepcionPatient = (id: DemoPatientId) => byId(DEMO_PATIENTS, id);
export const recepcionPractitioner = (id: DemoPractitionerId) => byId(DEMO_PRACTITIONERS, id);
export const recepcionService = (id: DemoServiceId) => byId(DEMO_SERVICES, id);

/** Nombre corto de la tele: nombre e inicial del apellido, como lo publica el feed real (nunca el apellido entero). */
const shortName = (id: DemoPatientId) => {
  const p = recepcionPatient(id);
  return `${p.firstName} ${p.lastName.charAt(0)}.`;
};

/** Lo que muestra la tele mientras suena el llamado de la fila de la historia, y quiénes siguen esperando. */
export function tvSceneData() {
  const story = RECEPCION_ROWS.find((r) => r.story);
  if (!story) throw new Error("recepcion.data: falta la fila de la historia");
  return {
    clinic: DEMO_CLINIC.name,
    call: { name: shortName(story.patient), room: "Consultorio 2", practitioner: recepcionPractitioner(story.practitioner).name },
    waiting: RECEPCION_ROWS.filter((r) => r.state === "por-llegar").map((r) => ({ name: shortName(r.patient), time: r.time })),
  };
}
