/**
 * [PP-UI-CLI] Lógica pura de las pantallas del consultorio del portal (`components/portal/clinic/clinic-format.ts` y
 * `clinic-contact-links.ts`). Corre con `TZ=UTC` (como Vercel): los casos de las 22:30 AR (= 01:30 UTC del día
 * siguiente) son los que se rompían con `getDay`/`getHours` del host.
 *
 *   [PP-UI-CLI1] fechas en palabras con día y hora AR (hoy / mañana / día con mes, otro año, rango, «en N horas»).
 *   [PP-UI-CLI2] agrupado por mes AR y caja de fecha.
 *   [PP-UI-CLI3] rótulo de estado: un CONFIRMED pasado es «Pasado», no «Realizado».
 *   [PP-UI-CLI4] nota de plazos (R10: apagado = no se promete) y franja Mañana/Tarde.
 *   [PP-UI-CLI5] «‹ Volver» del header por pathname (detalle, reprogramar, otras secciones; raíz → marca).
 *   [PP-UI-CLI6] accesos al consultorio (E4): wa.me solo con celular, tel: con ≥ 6 dígitos, mensaje sin PHI; Cómo llegar.
 *   [PP-UI-CLI7] UUID de la hoja: v4 válido también sin `crypto.randomUUID`.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  arTime,
  bookingDayLabel,
  bookingFullDay,
  bookingShortDay,
  bookingStatusTag,
  bookingTimeRange,
  bookingWhenLabel,
  clinicBackTarget,
  dateTile,
  groupByMonth,
  sheetUuid,
  slotPeriod,
  untilLabel,
  windowsNote,
} from "@/components/portal/clinic/clinic-format";
import { BOOKING_CONTACT_MESSAGE, clinicContactHrefs, directionsHref } from "@/components/portal/clinic/clinic-contact-links";

/** Pared AR → instante (AR = UTC−3 todo el año). */
const ar = (local: string) => new Date(`${local}-03:00`);
const NOW = ar("2026-11-10T10:00:00"); // martes 10 de noviembre, 10:00 AR

describe("[PP-UI-CLI1] fechas en palabras (día y hora AR, TZ del host = UTC)", () => {
  it("hoy / mañana / día con mes; 22:30 AR sigue siendo «hoy» aunque en UTC ya sea mañana", () => {
    expect(bookingDayLabel(ar("2026-11-10T22:30:00").toISOString(), NOW)).toBe("Hoy, martes 10");
    expect(bookingWhenLabel(ar("2026-11-10T22:30:00").toISOString(), NOW)).toBe("Hoy, 22:30");
    expect(bookingWhenLabel(ar("2026-11-11T09:00:00").toISOString(), NOW)).toBe("Mañana, 9:00");
    expect(bookingDayLabel(ar("2026-11-12T10:30:00").toISOString(), NOW)).toBe("Jueves 12 de noviembre");
    expect(bookingWhenLabel(ar("2026-11-12T10:30:00").toISOString(), NOW)).toBe("Jueves 12 de noviembre, 10:30");
    expect(bookingDayLabel(ar("2027-01-05T08:00:00").toISOString(), NOW)).toBe("Martes 5 de enero de 2027");
  });
  it("día completo sin «Mañana» (no se confunde con la franja de la mañana)", () => {
    expect(bookingFullDay(ar("2026-11-11T12:00:00").toISOString(), NOW)).toBe("Miércoles 11 de noviembre");
  });
  it("hora sin cero adelante, rango con la duración, día corto", () => {
    expect(arTime(ar("2026-11-12T09:05:00"))).toBe("9:05");
    expect(bookingTimeRange(ar("2026-11-12T10:30:00").toISOString(), 45)).toBe("10:30 a 11:15");
    expect(bookingTimeRange(ar("2026-11-12T23:30:00").toISOString(), 60)).toBe("23:30 a 0:30");
    expect(bookingShortDay(ar("2026-11-12T10:30:00").toISOString())).toBe("Jue 12 nov");
  });
  it("«en N horas» solo dentro de las próximas 24 h", () => {
    expect(untilLabel(ar("2026-11-10T18:00:00").toISOString(), NOW)).toBe("en 8 horas");
    expect(untilLabel(ar("2026-11-10T10:40:00").toISOString(), NOW)).toBe("en 40 minutos");
    expect(untilLabel(ar("2026-11-10T11:00:00").toISOString(), NOW)).toBe("en 1 hora");
    expect(untilLabel(ar("2026-11-12T10:00:00").toISOString(), NOW)).toBeNull();
    expect(untilLabel(ar("2026-11-10T09:00:00").toISOString(), NOW)).toBeNull();
  });
});

describe("[PP-UI-CLI2] agrupado por mes y caja de fecha", () => {
  it("meses AR en el orden de la lista; el 30/11 22:30 AR es noviembre (en UTC ya es diciembre)", () => {
    const rows = [
      { scheduledForIso: ar("2026-11-30T22:30:00").toISOString(), id: "a" },
      { scheduledForIso: ar("2026-12-02T09:00:00").toISOString(), id: "b" },
      { scheduledForIso: ar("2027-01-05T09:00:00").toISOString(), id: "c" },
    ];
    const g = groupByMonth(rows, NOW);
    expect(g.map((x) => x.label)).toEqual(["Noviembre", "Diciembre", "Enero de 2027"]);
    expect(g[0]!.rows.map((r) => r.id)).toEqual(["a"]);
  });
  it("la caja dice «Hoy» el día de hoy y el mes corto si no", () => {
    expect(dateTile(ar("2026-11-10T18:00:00").toISOString(), NOW)).toEqual({ top: "Hoy", day: "10", weekday: "mar" });
    expect(dateTile(ar("2026-11-12T10:30:00").toISOString(), NOW)).toEqual({ top: "Nov", day: "12", weekday: "jue" });
  });
});

describe("[PP-UI-CLI3] rótulo de estado", () => {
  const future = ar("2026-11-12T10:00:00").toISOString();
  const past = ar("2026-11-09T10:00:00").toISOString();
  it("futuro: Confirmado / A confirmar; pasado sin cerrar: Pasado (no se afirma «Realizado»)", () => {
    expect(bookingStatusTag("CONFIRMED", future, NOW)).toEqual({ label: "Confirmado", tone: "info" });
    expect(bookingStatusTag("PENDING", future, NOW)).toEqual({ label: "A confirmar", tone: "warn" });
    expect(bookingStatusTag("CONFIRMED", past, NOW).label).toBe("Pasado");
    expect(bookingStatusTag("COMPLETED", past, NOW).label).toBe("Realizado");
    expect(bookingStatusTag("CANCELLED", future, NOW).label).toBe("Cancelado");
    expect(bookingStatusTag("NO_SHOW", past, NOW).label).toBe("Ausente");
  });
});

describe("[PP-UI-CLI4] plazos y franjas", () => {
  it("con los dos plazos, con uno, con ninguno (R10: apagado no se promete) y plazo 0", () => {
    expect(windowsNote({ cancelMinMinutes: 2880, rescheduleMinMinutes: 1440 })).toBe(
      "Podés cambiar tu turno hasta 24 h antes y cancelarlo hasta 48 h antes."
    );
    expect(windowsNote({ cancelMinMinutes: null, rescheduleMinMinutes: 720 })).toBe("Podés cambiar tu turno hasta 12 h antes.");
    expect(windowsNote({ cancelMinMinutes: 90, rescheduleMinMinutes: null })).toBe("Podés cancelar tu turno hasta 1 h 30 min antes.");
    expect(windowsNote({ cancelMinMinutes: 0, rescheduleMinMinutes: null })).toBe("Podés cancelar tu turno hasta el horario del turno.");
    expect(windowsNote({ cancelMinMinutes: null, rescheduleMinMinutes: null })).toBeNull();
  });
  it("Mañana hasta las 12:59, Tarde desde las 13", () => {
    expect(slotPeriod("8:15")).toBe("morning");
    expect(slotPeriod("12:45")).toBe("morning");
    expect(slotPeriod("13:00")).toBe("afternoon");
  });
});

describe("[PP-UI-CLI5] «‹ Volver» del header según el pathname", () => {
  const slug = "palermo";
  it("raíz de cada pestaña → null (va la marca)", () => {
    for (const p of ["/portal/c/palermo", "/portal/c/palermo/", "/portal/c/palermo/turnos", "/portal/c/palermo/pagos", "/portal/c/palermo/turnos?ver=historial"]) {
      expect(clinicBackTarget(slug, p, "Tratamiento")).toBeNull();
    }
  });
  it("detalle → Turnos; reprogramar → el turno; documento → la tercera pestaña con su rótulo; comprobante → Pagos", () => {
    expect(clinicBackTarget(slug, "/portal/c/palermo/turnos/bk1", "Tratamiento")).toEqual({ href: "/portal/c/palermo/turnos", label: "Turnos" });
    expect(clinicBackTarget(slug, "/portal/c/palermo/turnos/bk1/reprogramar", "Tratamiento")).toEqual({
      href: "/portal/c/palermo/turnos/bk1",
      label: "Turno",
    });
    expect(clinicBackTarget(slug, "/portal/c/palermo/documentos/d1", "Documentos")).toEqual({
      href: "/portal/c/palermo/documentos",
      label: "Documentos",
    });
    expect(clinicBackTarget(slug, "/portal/c/palermo/pagos/plan", "Tratamiento")).toEqual({ href: "/portal/c/palermo/pagos", label: "Pagos" });
  });
  it("otro consultorio u otra superficie → null", () => {
    expect(clinicBackTarget(slug, "/portal/c/belgrano/turnos/bk1", "Tratamiento")).toBeNull();
    expect(clinicBackTarget(slug, "/portal/c/palermo-sur/turnos/bk1", "Tratamiento")).toBeNull();
    expect(clinicBackTarget(slug, null, "Tratamiento")).toBeNull();
  });
});

describe("[PP-UI-CLI6] accesos al consultorio (E4) y Cómo llegar", () => {
  it("wa.me solo con un celular válido; tel: con ≥ 6 dígitos; el mensaje no lleva datos del paciente ni del turno", () => {
    const h = clinicContactHrefs({ whatsapp: "+54 9 11 2222-3333", phone: "011 4444-5555" });
    expect(h.whatsapp).toBe(`https://wa.me/5491122223333?text=${encodeURIComponent(BOOKING_CONTACT_MESSAGE)}`);
    expect(h.phone).toBe("tel:01144445555");
    expect(BOOKING_CONTACT_MESSAGE).toBe("Hola, te escribo por un turno.");
    expect(clinicContactHrefs({ whatsapp: "011 4444-5555", phone: "12" })).toEqual({ whatsapp: null, phone: null });
    expect(clinicContactHrefs(null)).toEqual({ whatsapp: null, phone: null });
  });
  it("Cómo llegar con la dirección de la sede; sin dirección, nada", () => {
    expect(directionsHref("Gorriti 4870, Palermo")).toBe("https://www.google.com/maps/search/?api=1&query=Gorriti%204870%2C%20Palermo");
    expect(directionsHref("  ")).toBeNull();
    expect(directionsHref(null)).toBeNull();
  });
});

describe("[PP-UI-CLI7] UUID de la hoja", () => {
  afterEach(() => vi.unstubAllGlobals());
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  it("con y sin `crypto.randomUUID` (Safari < 15.4) sale un v4 que acepta el `z.string().uuid()` del server", () => {
    expect(sheetUuid()).toMatch(V4);
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => b.fill(7) });
    expect(sheetUuid()).toMatch(V4);
    expect(sheetUuid()).not.toBe("");
  });
});
