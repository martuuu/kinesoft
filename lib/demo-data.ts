/**
 * GA WEB-0 D (plan «GA» §5.2) · Elenco ficticio ÚNICO de la cara pública.
 *
 * Lo comparten las escenas de producto (`components/scenes/`), las capturas de la ayuda y el kit de redes: un solo
 * consultorio, los mismos profesionales, los mismos pacientes y los mismos montos en todas las piezas. El prototipo
 * aprobado (`brand-kit/prototipos/lab-4-sistema/_fuente/scenes.mjs`) tenía los nombres sueltos en cada escena, y así
 * se desincronizó el mock anterior (decía «Atendido» donde el producto dice «Hecho»).
 *
 * Reglas:
 *  - **Nadie real.** Consultorio, personas, DNI y teléfonos son inventados (los teléfonos usan el rango 5555-01xx).
 *    Ningún nombre coincide con un consultorio cliente ni con el equipo. Sin mails: no hay dominio ficticio seguro.
 *  - **Ni obras sociales ni DNI verosímiles** (decisión de Martin del 21-nov). La primera versión usaba OSDE, Swiss
 *    Medical, PAMI y Galeno, y DNI de 8 dígitos creíbles: una captura de la landing mostraba una prepaga real y un
 *    documento que podía ser de alguien. Las coberturas son nombres inventados (buscados el 21-nov: no aparecen como
 *    prepagas ni obras sociales argentinas conocidas) y los DNI son `00000xxx`, que el importador acepta como DNI de 8
 *    dígitos (`normalizeImportDni`) y que nadie lee como el documento de una persona. Lo custodia `[GA-WEB1-ESC1]`.
 *  - **Tipos del producto por `import type`.** Cada pieza es un recorte (`Pick`) del DTO real que la pantalla usa: si
 *    el DTO cambia un campo, esto deja de compilar y la escena no puede quedar mostrando algo que el producto ya no
 *    tiene. Solo tipos: este módulo no arrastra Prisma ni nada del server al bundle de quien lo importe.
 *  - **Datos, no rótulos.** Acá no hay «Hecho», «Confirmado» ni «En sala»: los estados viajan como el enum
 *    (`status`, `arrivedAt`, `paymentStatus`) y el rótulo lo pone la escena con las constantes reales
 *    (`BOOKING_STATUS_LABEL`, `receptionCardBadge`, `paymentHoldState`).
 *  - **Plata en centavos** (`*Cents`), como todo el producto; se muestra con `formatARS`.
 *  - **Colores por token** (`var(--sky-700)`), no hex: en el producto el color de un servicio es un hex de la base,
 *    pero las escenas no llevan literales (test de contrato `ga-web0d-scenes`).
 *  - **Fechas fijas en hora de Argentina.** La semana es la del lunes 16 al viernes 20 de noviembre de 2026 y «ahora»
 *    es el jueves 19 a las 09:40. Fijas a propósito: una escena estática que dependiera del reloj cambiaría con cada
 *    build y no se podría comparar contra el diseño.
 *
 * Lo propio de UNA escena (los pasos del turnero, el texto de un mail, las columnas de la planilla) no va acá: va en
 * `components/scenes/<escena>.data.ts`, armado con este elenco.
 */
import type { AgendaBookingRow } from "@/lib/bookings-types";
import type { CashTodayRow, MethodTotal } from "@/lib/caja-types";
import type { LayoutPractitioner } from "@/lib/agenda-layout";
import type { PatientRow } from "@/lib/patients-types";
import type { ServiceRow } from "@/lib/services-types";
import type { Discipline } from "@/lib/plans-constants";
import { AR_OFFSET } from "@/lib/datetime-ar";

// ─── Consultorio ────────────────────────────────────────────────────────────────────────────────────────────────────

export type DemoClinic = {
  name: string;
  /** Dirección pública `/<slug>` (sede) y `/c/<slug>/booking` (turnero). */
  slug: string;
  /** Iniciales del consultorio sin logo (las mismas que arma `clinicInitials`). */
  initials: string;
  /** Línea de especialidades y lugar, como la muestra el sitio del consultorio. */
  tagline: string;
  neighborhood: string;
  city: string;
};

export const DEMO_CLINIC: DemoClinic = {
  name: "Consultorio Almagro",
  slug: "almagro",
  initials: "CA",
  tagline: "Kinesiología y osteopatía · Almagro, CABA",
  neighborhood: "Almagro",
  city: "CABA",
};

// ─── Profesionales ──────────────────────────────────────────────────────────────────────────────────────────────────

export type DemoPractitioner = Required<LayoutPractitioner> & {
  firstName: string;
  lastName: string;
  /** Lo que atiende, como texto (sitio del consultorio, turnero). */
  specialty: string;
  discipline: Discipline;
  /** Color del avatar: token, nunca hex. */
  color: string;
};

/** `name` lleva el título, como lo carga un consultorio; `practitionerInitials` lo saltea («Lic. Julia Paredes» → JP). */
export const DEMO_PRACTITIONERS = [
  {
    id: "demo-pr-julia",
    name: "Lic. Julia Paredes",
    firstName: "Julia",
    lastName: "Paredes",
    specialty: "Kinesiología",
    discipline: "KINESIOLOGY",
    color: "var(--sky-700)",
  },
  {
    id: "demo-pr-martin",
    name: "Lic. Martín Sosa",
    firstName: "Martín",
    lastName: "Sosa",
    specialty: "Osteopatía",
    discipline: "OSTEOPATHY",
    color: "var(--lime-700)",
  },
  {
    id: "demo-pr-carla",
    name: "Dra. Carla Benítez",
    firstName: "Carla",
    lastName: "Benítez",
    specialty: "Kinesiología",
    discipline: "KINESIOLOGY",
    color: "var(--sky-800)",
  },
] as const satisfies readonly DemoPractitioner[];

export type DemoPractitionerId = (typeof DEMO_PRACTITIONERS)[number]["id"];

// ─── Servicios ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type DemoService = Pick<ServiceRow, "id" | "name" | "durationMin" | "priceCents" | "discipline"> & {
  /** Color de la barra lateral del turno (AGENTS §5: la barra es el servicio). Token, nunca hex. */
  color: string;
};

/**
 * «Primera consulta» y no «Evaluación inicial»: el vocabulario de evaluaciones salió de la app (LAB-4, NOTAS).
 * Precios enteros y redondos: nadie los va a leer como una tarifa real del mercado.
 */
export const DEMO_SERVICES = [
  { id: "demo-sv-kine", name: "Sesión de kinesiología", color: "var(--sky-700)", durationMin: 60, priceCents: 1_800_000, discipline: "KINESIOLOGY" },
  { id: "demo-sv-osteo", name: "Osteopatía", color: "var(--lime-700)", durationMin: 60, priceCents: 2_200_000, discipline: "OSTEOPATHY" },
  { id: "demo-sv-primera", name: "Primera consulta", color: "var(--lime-500)", durationMin: 45, priceCents: 1_800_000, discipline: null },
  { id: "demo-sv-manual", name: "Terapia manual", color: "var(--sky-500)", durationMin: 60, priceCents: 2_000_000, discipline: "KINESIOLOGY" },
  { id: "demo-sv-consulta", name: "Consulta", color: "var(--sky-700)", durationMin: 60, priceCents: 1_800_000, discipline: null },
] as const satisfies readonly DemoService[];

export type DemoServiceId = (typeof DEMO_SERVICES)[number]["id"];

// ─── Pacientes ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type DemoPatient = Pick<PatientRow, "id" | "firstName" | "lastName" | "phone" | "documentId"> & {
  /** Cobertura como la muestra la agenda: el nombre de la obra social o «Particular». */
  obraSocial: string;
};

/**
 * Trece pacientes. Los cinco primeros tienen DNI, teléfono y cobertura porque son los que aparecen en la planilla de
 * «Importar pacientes» (a Olga le falta el DNI y a Ramiro el teléfono: son los dos casos que el importador marca).
 * Paula Duarte se llamaba distinto en el prototipo: ese nombre era el placeholder de la landing vieja y lo cuenta el
 * ratchet `demoPlaceholders` de `ui-ratchets.test.ts` (la escena de Recepción ya la muestra como Paula).
 */
export const DEMO_PATIENTS = [
  { id: "demo-pt-lucia", firstName: "Lucía", lastName: "Giménez", documentId: "00000142", phone: "11 5555-0142", obraSocial: "Cobertura Río" },
  { id: "demo-pt-nicolas", firstName: "Nicolás", lastName: "Herrera", documentId: "00000187", phone: "11 5555-0187", obraSocial: "Prestar Salud" },
  { id: "demo-pt-olga", firstName: "Olga", lastName: "Ibáñez", documentId: null, phone: "11 5555-0119", obraSocial: "Mutual Arrayán" },
  { id: "demo-pt-ramiro", firstName: "Ramiro", lastName: "Quiroga", documentId: "00000105", phone: null, obraSocial: "Particular" },
  { id: "demo-pt-valentina", firstName: "Valentina", lastName: "Ruiz", documentId: "00000163", phone: "11 5555-0163", obraSocial: "Salud Ceibo" },
  { id: "demo-pt-sofia", firstName: "Sofía", lastName: "Acosta", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-hector", firstName: "Héctor", lastName: "Molina", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-paula", firstName: "Paula", lastName: "Duarte", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-bruno", firstName: "Bruno", lastName: "Ledesma", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-marta", firstName: "Marta", lastName: "Villalba", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-ivan", firstName: "Iván", lastName: "Peralta", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-rocio", firstName: "Rocío", lastName: "Maidana", documentId: null, phone: null, obraSocial: "Particular" },
  { id: "demo-pt-emilia", firstName: "Emilia", lastName: "Funes", documentId: null, phone: null, obraSocial: "Particular" },
] as const satisfies readonly DemoPatient[];

export type DemoPatientId = (typeof DEMO_PATIENTS)[number]["id"];

// ─── Calendario ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Lunes a viernes de la semana de la demo (`DayKey` AR). */
export const DEMO_WEEK = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"] as const;
export type DemoDay = (typeof DEMO_WEEK)[number];

/** El día que muestran las escenas: jueves 19 de noviembre de 2026. */
export const DEMO_DAY: DemoDay = "2026-11-19";

/** Instante de las `HH:MM` de pared de Argentina de un día de la demo (no depende del huso del host). */
export function demoInstant(day: DemoDay, hhmm: string): Date {
  return new Date(`${day}T${hhmm}:00${AR_OFFSET}`);
}

/** «Ahora» de las escenas: jueves 19, 09:40. Es la línea roja de la agenda y la base de «En sala 4′». */
export const DEMO_NOW: Date = demoInstant(DEMO_DAY, "09:40");

// ─── Turnos de la semana ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Recorte de la fila real de la agenda. Están los campos de los que salen los rótulos (estado, llegada, cobro, reserva
 * pública) para que la escena los calcule con las mismas funciones que el producto, y no los escriba a mano.
 */
export type DemoBooking = Pick<
  AgendaBookingRow,
  | "id"
  | "scheduledFor"
  | "durationMin"
  | "status"
  | "serviceId"
  | "serviceName"
  | "practitionerId"
  | "patientName"
  | "obraSocial"
  | "copagoCents"
  | "paymentStatus"
  | "createdAt"
  | "publicReservation"
  | "arrivedAt"
  | "attendingAt"
  | "calledAt"
> & {
  patientId: DemoPatientId;
  /** Token del servicio (ver `DemoService.color`). */
  serviceColor: string;
};

type BookingExtra = Partial<Pick<DemoBooking, "paymentStatus" | "publicReservation" | "arrivedAt" | "createdAt">>;

function booking(
  day: DemoDay,
  hhmm: string,
  durationMin: number,
  practitionerId: DemoPractitionerId,
  patientId: DemoPatientId,
  serviceId: DemoServiceId,
  status: DemoBooking["status"],
  extra: BookingExtra = {}
): DemoBooking {
  const patient = DEMO_PATIENTS.find((p) => p.id === patientId)!;
  const service = DEMO_SERVICES.find((s) => s.id === serviceId)!;
  return {
    id: `demo-bk-${day}-${hhmm.replace(":", "")}-${practitionerId.slice("demo-pr-".length)}`,
    scheduledFor: demoInstant(day, hhmm),
    durationMin,
    status,
    serviceId,
    serviceName: service.name,
    serviceColor: service.color,
    practitionerId,
    patientId,
    patientName: `${patient.firstName} ${patient.lastName}`,
    obraSocial: patient.obraSocial,
    copagoCents: service.priceCents,
    // Un turno hecho quedó cobrado; el resto, sin cobrar. La reserva online impaga lo pisa con `extra`.
    paymentStatus: status === "COMPLETED" ? "PAID" : "UNPAID",
    // Dados de alta el lunes de la semana anterior a las 10:00: ninguno es una reserva online recién hecha.
    createdAt: new Date(`2026-11-09T10:00:00${AR_OFFSET}`),
    publicReservation: false,
    arrivedAt: null,
    attendingAt: null,
    calledAt: null,
    ...extra,
  };
}

const J = "demo-pr-julia";
const M = "demo-pr-martin";
const C = "demo-pr-carla";

/**
 * Los 25 turnos de la semana: 11 hechos, 9 confirmados, 4 pendientes y 1 ausente.
 *
 * **El orden del jueves es el orden en que la agenda del hero se va llenando** (el `--i` del prototipo): primero el
 * primer turno de cada profesional, después el segundo y de ahí en adelante por hora. No reordenar por prolijidad.
 *
 * Tres turnos del jueves cuentan algo:
 *  - Héctor Molina llegó a las 09:36 y espera: con `DEMO_NOW` la agenda dice «En sala 4′»;
 *  - Iván Peralta no vino (Ausente): es el caso del cargo por ausencia (`DEMO_ABSENCE_FEE_CENTS`);
 *  - Emilia Funes reservó por el turnero a las 09:31 y todavía no pagó la seña: «Pendiente de pago».
 */
export const DEMO_BOOKINGS: readonly DemoBooking[] = [
  // Jueves 19 (el día de las escenas). Orden = orden de aparición.
  booking(DEMO_DAY, "08:00", 60, J, "demo-pt-lucia", "demo-sv-kine", "COMPLETED"),
  booking(DEMO_DAY, "08:30", 60, M, "demo-pt-sofia", "demo-sv-osteo", "COMPLETED"),
  booking(DEMO_DAY, "08:00", 30, C, "demo-pt-marta", "demo-sv-manual", "COMPLETED"),
  booking(DEMO_DAY, "09:00", 60, J, "demo-pt-nicolas", "demo-sv-kine", "COMPLETED"),
  booking(DEMO_DAY, "09:30", 60, M, "demo-pt-hector", "demo-sv-osteo", "CONFIRMED", { arrivedAt: demoInstant(DEMO_DAY, "09:36") }),
  booking(DEMO_DAY, "08:30", 60, C, "demo-pt-ivan", "demo-sv-consulta", "NO_SHOW"),
  booking(DEMO_DAY, "10:00", 30, J, "demo-pt-olga", "demo-sv-primera", "CONFIRMED"),
  booking(DEMO_DAY, "10:00", 60, C, "demo-pt-rocio", "demo-sv-manual", "CONFIRMED"),
  booking(DEMO_DAY, "10:30", 60, J, "demo-pt-ramiro", "demo-sv-kine", "CONFIRMED"),
  booking(DEMO_DAY, "11:00", 60, M, "demo-pt-paula", "demo-sv-primera", "CONFIRMED"),
  booking(DEMO_DAY, "11:30", 60, C, "demo-pt-emilia", "demo-sv-primera", "PENDING", {
    publicReservation: true,
    createdAt: demoInstant(DEMO_DAY, "09:31"),
  }),
  booking(DEMO_DAY, "12:00", 60, J, "demo-pt-valentina", "demo-sv-manual", "PENDING"),
  booking(DEMO_DAY, "12:00", 30, M, "demo-pt-bruno", "demo-sv-osteo", "CONFIRMED"),
  // Lunes a miércoles: ya pasaron.
  booking("2026-11-16", "09:00", 60, J, "demo-pt-ramiro", "demo-sv-kine", "COMPLETED"),
  booking("2026-11-16", "10:00", 60, M, "demo-pt-sofia", "demo-sv-osteo", "COMPLETED"),
  booking("2026-11-16", "11:00", 60, C, "demo-pt-rocio", "demo-sv-manual", "COMPLETED"),
  booking("2026-11-17", "08:30", 60, J, "demo-pt-valentina", "demo-sv-manual", "COMPLETED"),
  booking("2026-11-17", "09:30", 60, M, "demo-pt-bruno", "demo-sv-osteo", "COMPLETED"),
  booking("2026-11-18", "10:00", 60, J, "demo-pt-nicolas", "demo-sv-kine", "COMPLETED"),
  booking("2026-11-18", "09:00", 60, C, "demo-pt-marta", "demo-sv-manual", "COMPLETED"),
  // Viernes 20: lo que viene.
  booking("2026-11-20", "09:00", 60, J, "demo-pt-lucia", "demo-sv-kine", "CONFIRMED"),
  booking("2026-11-20", "10:00", 60, J, "demo-pt-ramiro", "demo-sv-kine", "PENDING"),
  booking("2026-11-20", "09:30", 60, M, "demo-pt-hector", "demo-sv-osteo", "CONFIRMED"),
  booking("2026-11-20", "11:00", 60, M, "demo-pt-paula", "demo-sv-osteo", "PENDING"),
  booking("2026-11-20", "10:30", 60, C, "demo-pt-emilia", "demo-sv-manual", "CONFIRMED"),
];

/** Los turnos de un día de la demo, en el orden de `DEMO_BOOKINGS`. */
export function demoBookingsOn(day: DemoDay): DemoBooking[] {
  const from = demoInstant(day, "00:00").getTime();
  const to = from + 24 * 60 * 60_000;
  return DEMO_BOOKINGS.filter((b) => {
    const t = b.scheduledFor.getTime();
    return t >= from && t < to;
  });
}

// ─── Horarios ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Días y horarios de la Lic. Julia Paredes (la profesional de «Mi agenda»): de lunes a viernes, de 08:00 a 13:00 en la
 * única sede. Todos sus turnos de `DEMO_BOOKINGS` caen adentro (lo afirma `[GA-WEB1-ESC2]`). `weekday` es 0 = lunes,
 * como `DAYS` de la agenda.
 */
export const DEMO_JULIA_HOURS: readonly { weekday: number; from: string; to: string }[] = [0, 1, 2, 3, 4].map((weekday) => ({
  weekday,
  from: "08:00",
  to: "13:00",
}));

// ─── Plan de tratamiento ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * El plan de Lucía Giménez con Julia: 10 sesiones de kinesiología. La del jueves 19 a las 08:00 (`DEMO_BOOKINGS`, Hecho)
 * es la 5.ª y la del viernes 20 a las 09:00 es la 6.ª: la próxima.
 *
 * Plata, en centavos y redonda: pactado = 10 sesiones al precio del servicio; la seña del plan (CF6b, `PlanDeposit`) es
 * el 20 % y la pagó con Mercado Pago al empezar; pagado = las 5 sesiones hechas (la seña es crédito del plan y va
 * adentro). Lo custodia `[GA-WEB1-ESC3]`: pactado − pagado = falta pagar.
 */
export const DEMO_PLAN = {
  id: "demo-plan-lucia",
  title: "Rehabilitación de rodilla",
  patientId: "demo-pt-lucia",
  practitionerId: "demo-pr-julia",
  serviceId: "demo-sv-kine",
  discipline: "KINESIOLOGY",
  totalSessions: 10,
  done: 5,
  /** Turno de la sesión hecha más reciente (la 5.ª) y de la próxima (la 6.ª). */
  lastSessionAt: demoInstant(DEMO_DAY, "08:00"),
  nextSessionAt: demoInstant("2026-11-20", "09:00"),
  agreedCents: 18_000_000,
  depositCents: 3_600_000,
  paidCents: 9_000_000,
} as const satisfies {
  patientId: DemoPatientId;
  practitionerId: DemoPractitionerId;
  serviceId: DemoServiceId;
  discipline: Discipline;
  [k: string]: unknown;
};

// ─── Ejercicios ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Ejercicios y maniobras del plan de Lucía. `photos` = cuántas fotos 4:5 tiene cargadas el ejercicio (F1): las escenas
 * las dibujan como marcos vacíos con su proporción, nunca con una foto (no hay fotos de personas en la cara pública).
 * Las maniobras (`MANUAL_THERAPY`) las hace el profesional: van en la sesión, no se comparten al paciente.
 */
export type DemoExercise = {
  id: string;
  name: string;
  kind: "EXERCISE" | "MANUAL_THERAPY";
  muscleGroups: string;
  sets: number;
  reps: number;
  frequency: string | null;
  restSeconds: number | null;
  photos: number;
};

export const DEMO_EXERCISES = [
  { id: "demo-ex-movilizacion", name: "Movilización de rótula", kind: "MANUAL_THERAPY", muscleGroups: "Rodilla", sets: 1, reps: 10, frequency: null, restSeconds: null, photos: 0 },
  { id: "demo-ex-sentadilla", name: "Sentadilla asistida", kind: "EXERCISE", muscleGroups: "Cuádriceps · glúteos", sets: 3, reps: 12, frequency: "todos los días", restSeconds: 60, photos: 3 },
  { id: "demo-ex-puente", name: "Puente de glúteos", kind: "EXERCISE", muscleGroups: "Glúteos · isquiotibiales", sets: 3, reps: 10, frequency: "todos los días", restSeconds: 45, photos: 2 },
  { id: "demo-ex-elevacion", name: "Elevación de pierna recta", kind: "EXERCISE", muscleGroups: "Cuádriceps", sets: 3, reps: 15, frequency: "día por medio", restSeconds: 45, photos: 1 },
] as const satisfies readonly DemoExercise[];

/**
 * Código del link corto `/e/<code>` del ejercicio compartido con Lucía. Tiene la forma de uno real
 * (`isValidExerciseCode`: 12 caracteres del alfabeto sin 0, O, I ni l) pero no apunta a nada: la escena no lleva `href`.
 */
export const DEMO_EXERCISE_CODE = "7KQ2Mxp4aRtW";

// ─── Montos ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Seña de un turno online (pago parcial por Mercado Pago). La «Primera consulta» queda en seña + resto. */
export const DEMO_DEPOSIT_CENTS = 600_000;
/** Lo que queda por cobrar en el consultorio de una «Primera consulta» señada. */
export const DEMO_BALANCE_CENTS = 1_200_000;
/** Cargo por ausencia (la mitad de la consulta a la que Iván Peralta no fue). */
export const DEMO_ABSENCE_FEE_CENTS = 900_000;

/**
 * Caja del jueves AL CIERRE del día (no a las 09:40 de `DEMO_NOW`: las escenas de caja muestran el día terminado).
 * Julia y Martín destinan el 30 % a Carla, que es la titular: Σ destina = Σ recibe y Σ neto = Σ bruto, como en
 * `settleRevenueShares`. Lo custodia `ga-web0d-scenes.test.ts`.
 */
export const DEMO_CASH_ROWS: readonly CashTodayRow[] = [
  {
    practitionerId: J,
    practitionerName: "Julia Paredes",
    grossCents: 16_800_000,
    givenCents: 5_040_000,
    givenTo: [{ practitionerId: C, practitionerName: "Carla Benítez", cents: 5_040_000 }],
    receivedCents: 0,
    netCents: 11_760_000,
  },
  {
    practitionerId: M,
    practitionerName: "Martín Sosa",
    grossCents: 14_000_000,
    givenCents: 4_200_000,
    givenTo: [{ practitionerId: C, practitionerName: "Carla Benítez", cents: 4_200_000 }],
    receivedCents: 0,
    netCents: 9_800_000,
  },
  {
    practitionerId: C,
    practitionerName: "Carla Benítez",
    grossCents: 10_400_000,
    givenCents: 0,
    givenTo: [],
    receivedCents: 9_240_000,
    netCents: 19_640_000,
  },
];

/** «Por medio de pago», de mayor a menor. */
export const DEMO_CASH_BY_METHOD: readonly MethodTotal[] = [
  { method: "TRANSFER", cents: 14_800_000, count: 8 },
  { method: "CASH", cents: 12_600_000, count: 7 },
  { method: "MERCADO_PAGO", cents: 9_600_000, count: 5 },
  { method: "CARD", cents: 4_200_000, count: 3 },
];

/** «Cobrado hoy»: el total y la cantidad de cobros del día. */
export const DEMO_CASH_TOTAL_CENTS = 41_200_000;
export const DEMO_CASH_COUNT = 23;
