/**
 * [GA WEB-1 · Escenas I] Datos de la escena del turnero (plan «GA» §5.2, «escenas de producto»).
 *
 * Dos cosas viven acá, separadas a propósito:
 *  - `SCENE_STORY`: la historia que cuentan estas escenas (Lucía reserva una «Primera consulta» con Julia para el
 *    jueves a las 10:30 y deja la seña), armada con el elenco único de `lib/demo-data.ts`. La comparten las escenas
 *    del portal y de los avisos: son la misma reserva vista desde otro lado.
 *  - Los rótulos, que NO son ficticios: salen del producto. El plan lo pide así porque el mock anterior de la landing
 *    se desincronizó (decía «Atendido» donde la app dice «Hecho»). Hay dos caminos:
 *      1. Módulo puro del producto → se importa (`checkoutCopyFor`, `TURNERO_PAYMENT_COPY`, `practitionerInitials`…).
 *      2. Literal que vive en un archivo `"use client"` (`booking-result.tsx`, los pasos del wizard) → se copia en
 *         `TURNERO_COPIED`. Importarlo desde un server component no sirve: Next cambia cada export de un módulo
 *         cliente por una referencia, y leerla en el server da `undefined`. La paridad la fija
 *         `tests/unit/ga-web1-scenes-a.test.ts` ([GA-WEB-1A-5]) contra el archivo real.
 */
import {
  DEMO_CLINIC,
  DEMO_DAY,
  DEMO_DEPOSIT_CENTS,
  DEMO_PATIENTS,
  DEMO_PRACTITIONERS,
  DEMO_SERVICES,
  demoInstant,
} from "@/lib/demo-data";
import { practitionerInitials } from "@/lib/agenda-layout";
import { checkoutCopyFor } from "@/lib/public-wizard-state";
import { TURNERO_PAYMENT_COPY } from "@/lib/online-payments-copy";
import { bookingWhenAR } from "@/lib/booking-pro-notify-logic";
import { clinicBookingWizard } from "@/lib/portal-paths";
import { formatARS } from "@/lib/format";
import { bookingShortDay } from "@/components/portal/clinic/clinic-format";

const pick = <T extends { id: string }>(rows: readonly T[], id: T["id"]): T => {
  const row = rows.find((r) => r.id === id);
  // El elenco es estático: si alguien renombra un id, que rompa acá (y en el test) y no pinte «undefined».
  if (!row) throw new Error(`demo-data: falta ${id}`);
  return row;
};

export const SCENE_STORY = {
  clinic: DEMO_CLINIC,
  /** Dominio de ejemplo de los links que se muestran como texto (no son `href`). */
  siteHost: "consultorio-online.com",
  julia: pick(DEMO_PRACTITIONERS, "demo-pr-julia"),
  martin: pick(DEMO_PRACTITIONERS, "demo-pr-martin"),
  patient: pick(DEMO_PATIENTS, "demo-pt-lucia"),
  service: pick(DEMO_SERVICES, "demo-sv-primera"),
  /** Seña online del turno (el resto se cobra en el consultorio: escena de cobro). */
  depositCents: DEMO_DEPOSIT_CENTS,
  /** El turno de la historia: jueves 19-nov-2026, 10:30 de Argentina. */
  booking: demoInstant(DEMO_DAY, "10:30"),
  /**
   * «Ahora» del PORTAL: martes 17, 12:00. No es `DEMO_NOW` (jueves 09:40) a propósito: con el turno en el día, el
   * Inicio real dice «Hoy, 10:30»; el diseño aprobado muestra la fecha entera («Jueves 19 de noviembre, 10:30»), que
   * es lo que ve el paciente cualquier otro día. Fijo: el render no lee el reloj.
   */
  portalNow: demoInstant("2026-11-17", "12:00"),
  /** Hora en que entra la reserva (pantalla bloqueada y mail): el reloj de «Un día en tu consultorio». */
  bookedAt: "08:11",
} as const;

/**
 * Literales copiados de archivos `"use client"` (ver arriba). Cada uno dice de dónde sale; si el producto cambia el
 * texto, [GA-WEB-1A-5] se pone rojo y se actualiza acá.
 */
export const TURNERO_COPIED = {
  /** `STEPS` de `components/booking/public-booking-wizard.tsx`: la escena dibuja una barra por paso. */
  steps: ["Profesional", "Servicio", "Fecha y hora", "Tus datos"],
  /** `StepHeader` de `components/booking/wizard/slot-window-step.tsx`. */
  slotTitle: "Elegí día y horario",
  /** `StepHeader` y «Primer turno disponible» de `components/booking/wizard/practitioner-step.tsx`. */
  practitionerTitle: "¿Con quién querés atenderte?",
  anyTitle: "Primer turno disponible",
  anySub: "Con cualquier profesional",
  /** Resumen del wizard (`Summary` de `public-booking-wizard.tsx`). */
  summaryTitle: "Tu turno",
  rowPractitioner: "Profesional",
  rowWhen: "Fecha y hora",
  /** `RESULT_COPY.deposit.title` de `components/booking/booking-result.tsx`. */
  resultTitle: "¡Turno confirmado!",
  /** `RESULT_OUTCOME_COPY.emailSent` de `components/booking/booking-result.tsx` (sale solo si el mail salió de verdad). */
  // claim-ok: components/booking/booking-result.tsx:70
  resultEmailSent: "Te mandamos un email con los datos del turno.",
} as const;

/** Mediodía AR de un día de calendario: un instante que cae en ese día en cualquier huso del host. */
const noonAR = (dayKey: string) => `${dayKey}T15:00:00.000Z`;

/** Los días que ofrece la ventana del turnero (jueves, viernes y el lunes siguiente) y los horarios libres del jueves. */
const DAYS = [DEMO_DAY, "2026-11-20", "2026-11-23"] as const;
const SLOTS = ["09:00", "09:30", "10:30", "11:15", "15:00", "16:30"] as const;

/** «Jue 19» (los chips de día): el «Jue 19 nov» del portal sin el mes. */
const dayChip = (dayKey: string) => bookingShortDay(noonAR(dayKey)).split(" ").slice(0, 2).join(" ");

/** El profesional como lo muestra el turnero: iniciales (las de la agenda), nombre público, especialidad y su color (token). */
const option = (p: (typeof DEMO_PRACTITIONERS)[number], chosen: boolean) => ({
  avatar: practitionerInitials(p.name),
  color: p.color as string,
  name: p.name as string,
  sub: p.specialty as string,
  chosen,
});

export type TurneroSceneView = ReturnType<typeof turneroSceneView>;

/**
 * Todo lo que pinta la escena del celular, ya resuelto: el componente solo arma el markup.
 * `deposit: false` (INT-5, corrida 5): la variante sin cobro online, para cuando el deploy tiene los cobros apagados
 * (`mpConnectMode() === "off"`): el botón es el que el producto pone sin cobro y la confirmación no muestra seña.
 */
export function turneroSceneView({ deposit = true }: { deposit?: boolean } = {}) {
  const c = SCENE_STORY;
  const when = bookingWhenAR(c.booking);
  const whenLabel = `${bookingShortDay(c.booking.toISOString())}, ${when.time}`;
  // El rótulo del botón lo decide el producto con los mismos datos: con seña obligatoria es «Pagar y reservar»; sin
  // cobro online sería «Confirmar turno». Así la escena no puede mostrar una seña pagada después de un botón que no cobra.
  const checkout = checkoutCopyFor({
    payment: deposit
      ? { mode: "REQUIRED", quote: { amountCents: c.depositCents, chargeKind: "DEPOSIT" }, cancellationNote: null }
      : null,
    priceCents: c.service.priceCents,
  });
  return {
    clinic: { name: c.clinic.name, initials: c.clinic.initials },
    /** Paso «Fecha y hora» (índice 2): los dos anteriores hechos, este a medias. */
    steps: TURNERO_COPIED.steps.map((_, i) => (i < 2 ? "ok" : i === 2 ? "on" : "todo") as "ok" | "on" | "todo"),
    title: TURNERO_COPIED.slotTitle,
    sub: `${c.julia.name} · ${c.service.name}`,
    days: DAYS.map((d) => ({ label: dayChip(d), on: d === when.dayKey })),
    slots: SLOTS.map((t) => ({ time: t, picked: t === when.time })),
    summary: {
      title: TURNERO_COPIED.summaryTitle,
      practitioner: { label: TURNERO_COPIED.rowPractitioner, value: c.julia.name },
      when: { label: TURNERO_COPIED.rowWhen, value: whenLabel },
    },
    cta: checkout.cta,
    result: {
      title: TURNERO_COPIED.resultTitle,
      lead: TURNERO_COPIED.resultEmailSent,
      rows: [
        { label: TURNERO_COPIED.rowPractitioner, value: c.julia.name },
        { label: TURNERO_COPIED.rowWhen, value: whenLabel },
        ...(deposit ? [{ label: TURNERO_PAYMENT_COPY.depositPaid, value: formatARS(c.depositCents) }] : []),
      ],
    },
  };
}

export type TurneroPickView = ReturnType<typeof turneroPickView>;

/** La tarjeta «con quién y cuándo» (paso Profesional + una fila de horarios), para los módulos de la landing. */
export function turneroPickView() {
  const c = SCENE_STORY;
  const when = bookingWhenAR(c.booking);
  return {
    /** El link real del turnero (`/c/<slug>/booking`), como texto. */
    link: `${c.siteHost}${clinicBookingWizard(c.clinic.slug)}`,
    title: TURNERO_COPIED.practitionerTitle,
    options: [
      option(c.julia, true),
      option(c.martin, false),
      { avatar: "1°", color: "var(--navy-300)", name: TURNERO_COPIED.anyTitle, sub: TURNERO_COPIED.anySub, chosen: false },
    ],
    /** Marca de la opción elegida. En el turnero real es el estado del botón; acá se dice con un chip. */
    chosenLabel: "Elegida",
    slots: SLOTS.slice(0, 4).map((t) => ({ time: t, picked: t === when.time })),
  };
}
