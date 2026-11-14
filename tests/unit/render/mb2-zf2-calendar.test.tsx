import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [MB2-ZF2] ZA-B3 · paridad de ubicación entre los dos «Agregar a mi calendario» del drawer del turno: el link de
 * Google (armado en el cliente) y el `.ics` de la route (armado en el server, `staffBookingEvent` con nombre + dirección
 * de la sede). Antes Google llevaba solo el nombre de la sede y el `.ics` nombre + dirección: el mismo turno quedaba con
 * dos ubicaciones según el calendario. Render real del drawer (`renderToStaticMarkup`, mismo set de mocks que
 * `mb2-book.test.tsx`: solo server actions y toast/confirm).
 */
const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: {} }),
      }
    ),
}));
vi.mock("@/lib/booking-share-actions", () => ({ getPatientShareContact: async () => ({ status: "hidden" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/plans-move", () => proxy());
vi.mock("@/lib/plans-read", () => proxy());
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/plans-edit", () => proxy());
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/patients", () => proxy());
vi.mock("@/lib/diagnosis", () => proxy());
vi.mock("@/lib/availability-actions", () => proxy());
vi.mock("@/lib/time-blocks", () => proxy());
vi.mock("@/lib/session", () => proxy());
vi.mock("@/lib/search", () => proxy());

import { BookingDrawer } from "@/components/agenda/booking-drawer";
import type { DrawerBooking } from "@/components/agenda/booking-drawer/types";
import { capabilitiesFor } from "@/lib/capabilities";
import { buildBookingIcs, staffBookingEvent } from "@/lib/calendar-links";
import { localToARIso } from "@/lib/datetime-ar";

const booking = (over: Partial<DrawerBooking> = {}): DrawerBooking => ({
  id: "bk_1",
  scheduledFor: new Date(localToARIso("2026-11-10T13:00")).toISOString(),
  durationMin: 45,
  status: "CONFIRMED",
  serviceName: "Kinesiología",
  serviceColor: "#3b82f6",
  practitionerId: "p1",
  patientId: "pt1",
  patientName: "María José González",
  patientCondition: null,
  obraSocial: "OSDE",
  copagoCents: 0,
  updatedAt: "2026-11-09T11:00:00.000Z",
  notes: null,
  title: null,
  description: null,
  patientAccess: "full",
  canOperate: true,
  clinicalWritable: true,
  ...over,
});

const ADDR = { loc_main: "Av. Corrientes 1234, CABA", loc_norte: "Cabildo 500" };

function googleLocation(b: DrawerBooking, addresses: Record<string, string> | null): string | null {
  const html = renderToStaticMarkup(
    <BookingDrawer
      booking={b}
      onClose={() => {}}
      onSaved={() => {}}
      capabilities={[...capabilitiesFor("OWNER")]}
      primaryLocationId="loc_main"
      locationAddresses={addresses}
    />
  );
  const href = /<a href="([^"]+)"[^>]*data-calendar="google"/.exec(html)?.[1];
  if (!href) throw new Error("no está el link de Google");
  return new URL(href.replace(/&amp;/g, "&")).searchParams.get("location");
}

/** LOCATION del `.ics` que arma la route para la misma sede (desescapado). */
function icsLocation(name: string, address: string | null): string | undefined {
  const ev = staffBookingEvent({
    id: "bk_1",
    scheduledFor: booking().scheduledFor,
    durationMin: 45,
    serviceName: "Kinesiología",
    patient: null,
    locationName: name,
    locationAddress: address,
  });
  const ics = buildBookingIcs({ uid: ev.uid, sequence: 0, start: ev.start, end: ev.end, title: ev.title, location: ev.location });
  return ics
    .replace(/\r\n[ \t]/g, "")
    .split("\r\n")
    .find((l) => l.startsWith("LOCATION:"))
    ?.slice("LOCATION:".length)
    .replace(/\\([,;\\])/g, "$1");
}

describe("[MB2-ZF2] ZA-B3 · Google y el .ics con la misma ubicación", () => {
  it("[MB2-ZF2-3] turno sin sede (= la principal): Google lleva nombre + dirección, igual que el .ics", () => {
    const loc = googleLocation(booking({ locationId: null, locationName: "Sede Centro" }), ADDR);
    expect(loc).toBe("Sede Centro, Av. Corrientes 1234, CABA");
    expect(loc).toBe(icsLocation("Sede Centro", ADDR.loc_main));
  });

  it("[MB2-ZF2-3b] turno en otra sede: la dirección de ESA sede, no la de la principal", () => {
    const loc = googleLocation(booking({ locationId: "loc_norte", locationName: "Sede Norte" }), ADDR);
    expect(loc).toBe("Sede Norte, Cabildo 500");
    expect(loc).toBe(icsLocation("Sede Norte", ADDR.loc_norte));
  });

  it("[MB2-ZF2-3c] sin catálogo de direcciones (o sede sin dirección): solo el nombre, como el .ics de una sede sin dirección", () => {
    expect(googleLocation(booking({ locationId: "loc_norte", locationName: "Sede Norte" }), null)).toBe("Sede Norte");
    expect(googleLocation(booking({ locationId: "loc_sur", locationName: "Sede Sur" }), ADDR)).toBe(icsLocation("Sede Sur", null));
  });

  it("[MB2-ZF2-3d] telemedicina: «Telemedicina» en los dos, sin dirección", () => {
    const loc = googleLocation(booking({ locationId: null, locationName: "Sede Centro", isTelemedicine: true }), ADDR);
    expect(loc).toBe("Telemedicina");
  });
});
