import { describe, expect, it, vi } from "vitest";
import { buildBookingIcs, bookingIcsUid, icsSequenceFromVersion } from "@/lib/calendar-links";

/**
 * [MB2-ZF2] fila 29 (revisor B1 de W2) · el export semanal de la agenda (`exportBookingsIcs`) y el `.ics` suelto del
 * drawer (C-CAL, route `/agenda/turno/<id>/calendario`) comparten el UID `<id>@kinesoft`: para el calendario son EL
 * MISMO evento. El suelto trae `SEQUENCE` = segundos desde el alta (`icsSequenceFromVersion`); el export no traía
 * ninguna (= 0), así que después de bajar un turno suelto, la agenda exportada quedaba «más vieja» y el calendario la
 * descartaba (una reprogramación no llegaba). Corre el export REAL con la base reemplazada por una tx falsa (mismo
 * molde que [MB2-BOOK4]); lo observable es la línea SEQUENCE del archivo.
 */
const fake = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/lib/rls", () => ({
  runWithRls: async (_t: string, fn: (tx: unknown) => unknown) =>
    fn({
      booking: { findMany: async (args: { select: Record<string, unknown> }) => ((fake as { args?: unknown }).args = args, fake.rows) },
      membership: { findUnique: async () => null },
    }),
}));
vi.mock("@/lib/visibility", () => ({ bulkPatientAccess: async () => new Map() }));
vi.mock("@/lib/agenda-plan-projection-internal", () => ({ loadAgendaPlanProjection: async () => new Map() }));
// BC2 (C-HCR9, R-AG): el export pasa por el resolver único; acá no hay paciente (guests): scope vacío, sin base.
vi.mock("@/lib/clinical-visibility-internal", () => ({
  loadClinicalScope: async () => ({ tenantId: "t1", viewerUserId: "u1", viewerPractitionerId: null, canRead: false, modules: new Set(), patients: new Map() }),
}));

const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
/** Valor de la propiedad `name` del evento con ese UID (el export trae varios VEVENT). */
function eventProp(ics: string, uid: string, name: string): string | undefined {
  const ev = unfold(ics)
    .split("BEGIN:VEVENT")
    .find((chunk) => chunk.includes(`\r\nUID:${uid}\r\n`) || chunk.startsWith(`\r\nUID:${uid}`));
  return ev
    ?.split("\r\n")
    .find((l) => l.startsWith(`${name}:`))
    ?.slice(name.length + 1);
}

const START = new Date("2026-11-10T16:00:00.000Z");
const row = (id: string, createdAt: Date, updatedAt: Date) => ({
  id,
  scheduledFor: START,
  durationMin: 45,
  status: "CONFIRMED",
  patientId: null,
  serviceId: "s1",
  programId: null,
  sessionId: null,
  guestName: "Ana Sosa",
  notes: null,
  title: null,
  description: null,
  createdAt,
  updatedAt,
  patient: null,
  service: { name: "Kinesiología", discipline: null },
});

describe("[MB2-ZF2] fila 29 · SEQUENCE del export semanal = la del .ics suelto", () => {
  it("[MB2-ZF2-4] cada turno del export sale con SEQUENCE = icsSequenceFromVersion(createdAt, updatedAt), igual que el suelto", async () => {
    const { exportBookingsIcs } = await import("@/lib/bookings-export-internal");
    const created = new Date("2026-11-01T10:00:00.000Z");
    fake.rows = [
      row("ckseq_new", created, created), // recién creado: 0
      row("ckseq_moved", created, new Date("2026-11-03T12:34:56.700Z")), // reprogramado después
    ];
    const actor = { tenantId: "t1", userId: "u1" } as Parameters<typeof exportBookingsIcs>[0];
    const exported = await exportBookingsIcs(actor, { from: START, to: new Date(START.getTime() + 86_400_000) });

    // El select pide la versión de la fila (sin ella la SEQUENCE sería siempre 0).
    const sel = (fake as unknown as { args: { select: Record<string, unknown> } }).args.select;
    expect(sel.createdAt).toBe(true);
    expect(sel.updatedAt).toBe(true);

    for (const r of fake.rows as ReturnType<typeof row>[]) {
      const uid = bookingIcsUid(r.id);
      const single = buildBookingIcs({
        uid,
        sequence: icsSequenceFromVersion(r.createdAt, r.updatedAt),
        start: START,
        end: new Date(START.getTime() + 45 * 60_000),
        title: "x",
      });
      const want = String(icsSequenceFromVersion(r.createdAt, r.updatedAt));
      expect(eventProp(exported, uid, "SEQUENCE"), r.id).toBe(want);
      expect(eventProp(single, uid, "SEQUENCE"), r.id).toBe(want);
    }
    expect(eventProp(exported, bookingIcsUid("ckseq_moved"), "SEQUENCE")).toBe(String(2 * 86_400 + 2 * 3_600 + 34 * 60 + 56));
  });
});
