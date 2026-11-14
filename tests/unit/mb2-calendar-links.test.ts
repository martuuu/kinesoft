import { describe, expect, it, vi } from "vitest";
import { TextEncoder } from "node:util";

/**
 * [MB2-BOOK] C-CAL (§33 §1b, E6): `lib/calendar-links.ts` puro. Lo usa el drawer del turno del staff («Agregar a mi
 * calendario») y la route `app/(app)/agenda/turno/[id]/calendario`, y lo reusa PP (portal, turnero, mail). Se prueba el
 * símbolo real; el único mock es el de la paridad con el export de la agenda (abajo), que corre `exportBookingsIcs` REAL
 * con la base reemplazada por una tx falsa.
 *
 * Correr con `TZ=UTC`: las horas tienen que salir en UTC `Z` calculadas desde la pared AR, nunca del huso del host.
 */
import {
  bookingIcsUid,
  buildBookingIcs,
  calendarFileName,
  escapeIcsText,
  foldIcsLine,
  googleCalendarUrl,
  icsSequenceFromVersion,
  icsUtc,
  preferredCalendar,
  staffBookingEvent,
} from "@/lib/calendar-links";
import { localToARIso } from "@/lib/datetime-ar";

const ar = (day: string, hhmm: string) => new Date(localToARIso(`${day}T${hhmm}:00`));
const START = ar("2026-11-10", "13:00");
const END = ar("2026-11-10", "13:45");
const STAMP = new Date("2026-11-09T12:00:00.000Z");
const octets = (s: string) => new TextEncoder().encode(s).length;

/** Desplegado RFC 5545 §3.1: CRLF + un espacio o tab = continuación. */
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, "");
const prop = (ics: string, name: string) =>
  unfold(ics)
    .split("\r\n")
    .find((l) => l.startsWith(`${name}:`) || l.startsWith(`${name};`))
    ?.slice(name.length + 1);

const base = {
  uid: bookingIcsUid("ck123booking"),
  sequence: 2,
  start: START,
  end: END,
  title: "María José G. · Kinesiología",
  stamp: STAMP,
};

describe("[MB2-BOOK1] buildBookingIcs: RFC 5545 (CRLF, METHOD:PUBLISH, UID, SEQUENCE, DTSTAMP, horas en UTC)", () => {
  it("estructura mínima válida, todo con CRLF y terminado en CRLF", () => {
    const ics = buildBookingIcs(base);
    expect(ics.endsWith("\r\n")).toBe(true);
    // Ningún LF suelto: cada salto es CRLF.
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const lines = unfold(ics).split("\r\n").filter(Boolean);
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines).toContain("CALSCALE:GREGORIAN");
    expect(lines.find((l) => l.startsWith("PRODID:"))).toMatch(/^PRODID:-\/\/[\x20-\x7E]+\/\/ES\/\/ES$/);
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines.at(-1)).toBe("END:VCALENDAR");
  });

  it("UID estable `<bookingId>@kinesoft` y SEQUENCE entero", () => {
    const ics = buildBookingIcs(base);
    expect(prop(ics, "UID")).toBe("ck123booking@kinesoft");
    expect(prop(ics, "SEQUENCE")).toBe("2");
    // Negativo o fraccionario → entero ≥ 0 (los clientes descartan un SEQUENCE inválido).
    expect(prop(buildBookingIcs({ ...base, sequence: -3 }), "SEQUENCE")).toBe("0");
    expect(prop(buildBookingIcs({ ...base, sequence: 4.9 }), "SEQUENCE")).toBe("4");
  });

  it("13:00 AR = 16:00Z (con TZ=UTC); DTSTAMP en UTC", () => {
    const ics = buildBookingIcs(base);
    expect(prop(ics, "DTSTART")).toBe("20261110T160000Z");
    expect(prop(ics, "DTEND")).toBe("20261110T164500Z");
    expect(prop(ics, "DTSTAMP")).toBe("20261109T120000Z");
    expect(icsUtc(ar("2026-12-31", "22:30"))).toBe("20270101T013000Z");
  });

  it("sin `stamp` usa el reloj (DTSTAMP siempre presente)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-10T03:04:05.678Z"));
    try {
      expect(prop(buildBookingIcs({ ...base, stamp: undefined }), "DTSTAMP")).toBe("20261110T030405Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("escapa `\\ ; ,` y los saltos (CRLF, CR y LF → \\n) en SUMMARY, LOCATION y DESCRIPTION", () => {
    expect(escapeIcsText("a\\b;c,d\r\ne\nf\rg")).toBe("a\\\\b\\;c\\,d\\ne\\nf\\ng");
    const ics = buildBookingIcs({
      ...base,
      title: "Pérez, Juan; control",
      location: "Sede Centro, Av. Corrientes 1234",
      description: "Línea 1\nLínea 2 \\ fin",
    });
    expect(prop(ics, "SUMMARY")).toBe("Pérez\\, Juan\\; control");
    expect(prop(ics, "LOCATION")).toBe("Sede Centro\\, Av. Corrientes 1234");
    expect(prop(ics, "DESCRIPTION")).toBe("Línea 1\\nLínea 2 \\\\ fin");
  });

  it("pliega a 75 octetos sin partir un carácter UTF-8 (y desplegado vuelve al original)", () => {
    const long = "Ñandú ".repeat(40).trim();
    const ics = buildBookingIcs({ ...base, description: long });
    for (const l of ics.split("\r\n")) expect(octets(l), l).toBeLessThanOrEqual(75);
    expect(prop(ics, "DESCRIPTION")).toBe(long);
    // Ninguna línea física queda con un sustituto o un byte suelto: cada trozo es UTF-8 válido por sí mismo.
    for (const l of ics.split("\r\n")) expect(l).not.toMatch(/�/);
    expect(foldIcsLine("X".repeat(75))).toBe("X".repeat(75));
    expect(foldIcsLine("X".repeat(76))).toBe(`${"X".repeat(75)}\r\n X`);
  });

  it("URL solo http(s) y sin escapar comas (valor URI); LOCATION/DESCRIPTION/URL vacíos no salen", () => {
    const ics = buildBookingIcs({ ...base, url: "https://app.example.com/agenda?date=2026-11-10&a=1,2" });
    expect(prop(ics, "URL")).toBe("https://app.example.com/agenda?date=2026-11-10&a=1,2");
    const bare = buildBookingIcs({ ...base, url: "javascript:alert(1)", location: "  ", description: null });
    expect(prop(bare, "URL")).toBeUndefined();
    expect(prop(bare, "LOCATION")).toBeUndefined();
    expect(prop(bare, "DESCRIPTION")).toBeUndefined();
  });

  it("STATUS: el que se pida (default CONFIRMED); un CANCELLED sigue con el mismo UID", () => {
    expect(prop(buildBookingIcs(base), "STATUS")).toBe("CONFIRMED");
    const c = buildBookingIcs({ ...base, status: "CANCELLED", sequence: 3 });
    expect(prop(c, "STATUS")).toBe("CANCELLED");
    expect(prop(c, "UID")).toBe("ck123booking@kinesoft");
  });

  it("fechas inválidas o fin antes del inicio → RangeError (nunca un .ics roto)", () => {
    expect(() => buildBookingIcs({ ...base, start: new Date("x") })).toThrow(RangeError);
    expect(() => buildBookingIcs({ ...base, end: START })).toThrow(RangeError);
  });
});

describe("[MB2-BOOK2] googleCalendarUrl", () => {
  it("plantilla TEMPLATE con text, dates YYYYMMDDTHHMMSSZ/…, details y location codificados", () => {
    const url = googleCalendarUrl({
      title: "Juan P. · Osteopatía & más",
      start: START,
      end: END,
      details: "Línea 1\nhttps://x.test/?a=1&b=2",
      location: "Sede #2",
    });
    expect(url.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE&")).toBe(true);
    expect(url).toContain("&dates=20261110T160000Z/20261110T164500Z");
    const q = new URL(url).searchParams;
    expect(q.get("text")).toBe("Juan P. · Osteopatía & más");
    expect(q.get("details")).toBe("Línea 1\nhttps://x.test/?a=1&b=2");
    expect(q.get("location")).toBe("Sede #2");
    expect(q.get("dates")).toBe("20261110T160000Z/20261110T164500Z");
  });

  it("sin details ni location no los manda", () => {
    const q = new URL(googleCalendarUrl({ title: "T", start: START, end: END })).searchParams;
    expect(q.has("details")).toBe(false);
    expect(q.has("location")).toBe(false);
  });
});

describe("[MB2-BOOK3] helpers del staff (título sin PHI extra, archivo, SEQUENCE, plataforma)", () => {
  it("staffBookingEvent: nombre CORTO del paciente + servicio; nada clínico; URL a la agenda de ese día", () => {
    const ev = staffBookingEvent({
      id: "bk1",
      scheduledFor: START.toISOString(),
      durationMin: 45,
      serviceName: "Kinesiología",
      practitionerName: "Laura Pérez",
      patient: { patientName: "María José González", patientGivenWords: 2 },
      locationName: "Sede Centro",
      locationAddress: "Av. Corrientes 1234",
      appUrl: "https://app.example.com/",
    });
    expect(ev.uid).toBe("bk1@kinesoft");
    expect(ev.title).toBe("María José G. · Kinesiología");
    expect(ev.start.toISOString()).toBe(START.toISOString());
    expect(ev.end.toISOString()).toBe(END.toISOString());
    expect(ev.location).toBe("Sede Centro, Av. Corrientes 1234");
    expect(ev.description).toBe("Kinesiología con Laura Pérez\nVer en la agenda: https://app.example.com/agenda?date=2026-11-10");
    expect(ev.url).toBe("https://app.example.com/agenda?date=2026-11-10");
    expect(JSON.stringify(ev)).not.toContain("González");
  });

  it("invitado «Pérez, Juan» → «Juan P.»; sin paciente → solo el servicio; telemedicina como lugar", () => {
    const base = { id: "b", scheduledFor: START, durationMin: 30, serviceName: "Consulta" };
    expect(staffBookingEvent({ ...base, patient: "Pérez, Juan" }).title).toBe("Juan P. · Consulta");
    expect(staffBookingEvent({ ...base, patient: null }).title).toBe("Consulta");
    const tele = staffBookingEvent({ ...base, patient: null, telemedicine: true, locationName: "Sede" });
    expect(tele.location).toBe("Telemedicina");
    const noUrl = staffBookingEvent({ ...base, patient: null });
    expect(noUrl.url).toBeNull();
    expect(noUrl.description).toBe("Consulta");
  });

  it("calendarFileName: día AR del turno (21:30 AR del 31-dic sigue siendo el 31)", () => {
    expect(calendarFileName(ar("2026-12-31", "21:30"))).toBe("turno-2026-12-31.ics");
  });

  it("icsSequenceFromVersion: segundos desde el alta, monótono, entero ≥ 0 y dentro de int32", () => {
    const c = new Date("2026-11-01T10:00:00.000Z");
    expect(icsSequenceFromVersion(c, c)).toBe(0);
    expect(icsSequenceFromVersion(c, new Date("2026-11-01T10:00:07.900Z"))).toBe(7);
    expect(icsSequenceFromVersion(c, new Date("2026-10-01T10:00:00.000Z"))).toBe(0);
    expect(icsSequenceFromVersion(c, new Date("2200-01-01T00:00:00.000Z"))).toBe(2147483647);
  });

  it("preferredCalendar: iPhone/iPad/Mac → Apple primero; Android, Windows y desconocido → Google", () => {
    expect(preferredCalendar("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("apple");
    expect(preferredCalendar("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15")).toBe("apple");
    expect(preferredCalendar("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130")).toBe("google");
    expect(preferredCalendar("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130")).toBe("google");
    expect(preferredCalendar("")).toBe("google");
    expect(preferredCalendar(null)).toBe("google");
  });
});

// ─── Paridad con el export de la agenda ─────────────────────────────────────────
// C-CAL pide el mismo UID que `exportBookingsIcs` (`lib/bookings-export-internal.ts:135`) para que el turno bajado
// suelto y el de la agenda exportada sean EL MISMO evento en el calendario. `ics()`/`escapeIcs()` de ese archivo son
// privados y el archivo no es de MB2-BOOK: se duplican acá y este test corre el export REAL (base reemplazada por una
// tx falsa) para afirmar que UID, DTSTART/DTEND y el escape del SUMMARY coinciden. Diferencia a propósito: el export no
// pliega ni normaliza CR (`\r`); C-CAL sí (RFC 5545 §3.1/§3.3.11), así que se compara desplegado y sin `\r` en el texto.
const fake = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/lib/rls", () => ({
  runWithRls: async (_t: string, fn: (tx: unknown) => unknown) =>
    fn({
      booking: { findMany: async () => fake.rows },
      membership: { findUnique: async () => null },
    }),
}));
vi.mock("@/lib/visibility", () => ({ bulkPatientAccess: async () => new Map() }));
vi.mock("@/lib/agenda-plan-projection-internal", () => ({ loadAgendaPlanProjection: async () => new Map() }));
// BC2 (C-HCR9, R-AG): el export pasa por el resolver único; acá no hay lector clínico: scope vacío, sin base.
vi.mock("@/lib/clinical-visibility-internal", () => ({
  loadClinicalScope: async () => ({ tenantId: "t1", viewerUserId: "u1", viewerPractitionerId: null, canRead: false, modules: new Set(), patients: new Map() }),
}));

describe("[MB2-BOOK4] paridad con exportBookingsIcs (UID, horas y escape)", () => {
  it("el mismo turno sale con el mismo UID, DTSTART/DTEND y SUMMARY escapado igual", async () => {
    const { exportBookingsIcs } = await import("@/lib/bookings-export-internal");
    const service = "Kine, rodilla; control \\ semanal";
    fake.rows = [
      {
        id: "ckparity1",
        scheduledFor: START,
        durationMin: 45,
        status: "CONFIRMED",
        patientId: null,
        serviceId: "s1",
        programId: null,
        sessionId: null,
        guestName: null,
        notes: null,
        title: null,
        description: null,
        patient: null,
        service: { name: service, discipline: null },
      },
    ];
    const actor = { tenantId: "t1", userId: "u1" } as Parameters<typeof exportBookingsIcs>[0];
    const exported = await exportBookingsIcs(actor, { from: START, to: END });
    const mine = buildBookingIcs({ ...base, uid: bookingIcsUid("ckparity1"), title: `${service} · Reserva` });
    for (const name of ["UID", "DTSTART", "DTEND", "SUMMARY"]) {
      expect(prop(mine, name), name).toBe(prop(exported, name));
    }
  });
});
