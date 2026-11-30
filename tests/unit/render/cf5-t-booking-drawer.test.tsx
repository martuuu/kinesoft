import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Las piezas importan tipos/constantes de módulos de server (`lib/bookings` → `lib/session`, React `cache`): el render
// no llama a ninguna action. Mismo stub que `booking-drawer-reception.test.tsx`.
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
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/session", () => proxy());

// CF5-T (§32, CF5b A-W1) · el drawer del turno con UN `useSaveAction` y una clave por botón. Antes el drawer tenía un
// `useTransition` compartido: los cuatro botones de estado, los de recepción y «Eliminar turno» se apagaban iguales
// (sin decir cuál se había tocado), «Reprogramar» / «Editar» solo avisaban con una línea informativa, y un throw
// tiraba la agenda al error boundary. vitest corre React estable con `renderToStaticMarkup` (sin clics ni
// transitions): el render afirma el estado que recibe cada pieza (`busyStatus`, `busyAction`, `busy`, `saving`) y lo
// async del hook lo cubren los tests de CF5-A (`runSave`) y el E2E.
import {
  ArchiveBookingButton,
  ARCHIVE_BUSY_TEXT,
  STATUS_BUSY_TEXT,
  StatusActions,
} from "@/components/agenda/booking-drawer/status-actions";
import { RECEPTION_BUSY_TEXT, ReceptionActions } from "@/components/agenda/booking-drawer/reception-actions";
import { RoomRow, drawerRoomModel } from "@/components/agenda/booking-drawer/room-row";
import {
  EDIT_DETAILS_TOAST_TITLE,
  RESCHEDULE_TOAST_TITLE,
  editDetailsToast,
  rescheduleToast,
} from "@/components/agenda/booking-drawer/force-outcome";
import type { DrawerBooking } from "@/components/agenda/booking-drawer/types";

const NOW = new Date("2026-10-05T13:50:00.000Z");

function booking(over: Partial<DrawerBooking> = {}): DrawerBooking {
  return {
    id: "b1",
    scheduledFor: "2026-10-05T13:30:00.000Z",
    durationMin: 45,
    status: "CONFIRMED",
    serviceName: "Consulta",
    serviceColor: "#3b82f6",
    practitionerId: "p1",
    patientId: "pt1",
    patientName: "Martina Gómez",
    patientCondition: null,
    obraSocial: "OSDE",
    copagoCents: 0,
    updatedAt: "2026-10-05T11:00:00.000Z",
    notes: null,
    title: null,
    description: null,
    patientAccess: "basic",
    clinicalHidden: true,
    canOperate: true,
    clinicalWritable: false,
    ...over,
  };
}

/** Los `<button …>…</button>` del HTML, con su texto. */
function buttons(html: string): { tag: string; text: string }[] {
  return [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => ({
    tag: m[1],
    text: m[2].replace(/<[^>]+>/g, "").trim(),
  }));
}

const busyOnes = (html: string) => buttons(html).filter((b) => /aria-busy="true"/.test(b.tag));

describe("[CF5-T1] «Cambiar estado»: «Guardando…» solo en el botón que se clickeó", () => {
  it("con `busyStatus` = Ausente, solo Ausente dice «Guardando…» y lleva aria-busy; los otros quedan apagados con su texto", () => {
    const html = renderToStaticMarkup(
      <StatusActions pending busyStatus="NO_SHOW" onSetStatus={() => {}} current="CONFIRMED" />
    );
    const busy = busyOnes(html);
    expect(busy).toHaveLength(1);
    expect(busy[0].text).toBe(STATUS_BUSY_TEXT);
    const texts = buttons(html).map((b) => b.text);
    expect(texts).toEqual(["Realizado", "Guardando…", "Cancelar turno"]);
    // Todos apagados mientras guarda (el `pending` del drawer), pero solo uno «ocupado».
    expect(buttons(html).every((b) => /disabled=""/.test(b.tag))).toBe(true);
  });

  it("la primaria (Realizado) también: «Guardando…» reemplaza el ícono y el texto", () => {
    const html = renderToStaticMarkup(
      <StatusActions pending busyStatus="COMPLETED" onSetStatus={() => {}} current="CONFIRMED" />
    );
    const busy = busyOnes(html);
    expect(busy).toHaveLength(1);
    expect(busy[0].text).toBe(STATUS_BUSY_TEXT);
    expect(html).not.toContain("<svg");
  });

  it("sin `busyStatus` (lo guardado es otra cosa del drawer) ningún botón de estado dice «Guardando…»", () => {
    const html = renderToStaticMarkup(<StatusActions pending onSetStatus={() => {}} current="CONFIRMED" />);
    expect(busyOnes(html)).toHaveLength(0);
    expect(html).not.toContain(STATUS_BUSY_TEXT);
  });
});

describe("[CF5-T2] recepción: «Guardando…» solo en la acción que se clickeó", () => {
  it("«Llegó» en vuelo: ese botón ocupado, «En atención» apagado con su texto", () => {
    const html = renderToStaticMarkup(
      <ReceptionActions
        booking={booking()}
        actions={["llego", "en-atencion"]}
        pending
        busyAction="llego"
        now={NOW}
        onAction={() => {}}
      />
    );
    const busy = busyOnes(html);
    expect(busy).toHaveLength(1);
    expect(busy[0].tag).toContain('data-reception-action="llego"');
    expect(busy[0].text).toBe(RECEPTION_BUSY_TEXT);
    const other = buttons(html).find((b) => b.tag.includes('data-reception-action="en-atencion"'));
    expect(other?.text).toBe("En atención");
    expect(other?.tag).toContain('disabled=""');
  });

  it("sin acción en vuelo, el texto de siempre y sin aria-busy", () => {
    const html = renderToStaticMarkup(
      <ReceptionActions booking={booking()} actions={["llego"]} pending={false} now={NOW} onAction={() => {}} />
    );
    expect(busyOnes(html)).toHaveLength(0);
    expect(html).not.toContain(RECEPTION_BUSY_TEXT);
  });
});

describe("[CF5-T3] «Eliminar turno» (HF-ARC; BC4 decía «Archivar turno») ocupado", () => {
  it("con `busy`: «Eliminando…», aria-busy y apagado", () => {
    const html = renderToStaticMarkup(
      <ArchiveBookingButton onArchive={() => {}} pending busy blockedByNote={false} />
    );
    const [b] = buttons(html);
    expect(b.text).toBe(ARCHIVE_BUSY_TEXT);
    expect(b.tag).toContain('aria-busy="true"');
    expect(b.tag).toContain('disabled=""');
  });

  it("apagado por otro guardado del drawer (sin `busy`): dice «Eliminar turno», sin aria-busy", () => {
    const html = renderToStaticMarkup(<ArchiveBookingButton onArchive={() => {}} pending blockedByNote={false} />);
    const [b] = buttons(html);
    expect(b.text).toBe("Eliminar turno");
    expect(b.tag).not.toContain("aria-busy");
  });

  it("sala: «Guardar» del cambio de sala dice «Guardando…» con `saving`", () => {
    const html = renderToStaticMarkup(
      <RoomRow
        model={drawerRoomModel(
          booking({ roomId: "r1", locationId: null } as Partial<DrawerBooking>),
          [
            { id: "r1", name: "Box 1", locationId: null },
            { id: "r2", name: "Box 2", locationId: null },
          ] as never,
          null
        )}
        canOperate
        cancelled={false}
        pending
        saving
        editing
        draft="r2"
        onOpen={() => {}}
        onCancel={() => {}}
        onDraftChange={() => {}}
        onSubmit={() => {}}
      />
    );
    const submit = buttons(html).find((b) => b.tag.includes('type="submit"'));
    expect(submit?.text).toBe("Guardando…");
    expect(submit?.tag).toContain('aria-busy="true"');
  });
});

describe("[CF5-T4] toasts de éxito de «Reprogramar» y «Editar» (puros)", () => {
  it("reprogramar: «Turno reprogramado» SIEMPRE (antes, sin línea informativa, no salía nada)", () => {
    expect(rescheduleToast({})).toEqual({ title: RESCHEDULE_TOAST_TITLE });
    expect(RESCHEDULE_TOAST_TITLE).toBe("Turno reprogramado");
  });

  it("editar: «Cambios guardados» SIEMPRE", () => {
    expect(editDetailsToast({ notice: null, intervalCapNotice: null })).toEqual({ title: EDIT_DETAILS_TOAST_TITLE });
    expect(EDIT_DETAILS_TOAST_TITLE).toBe("Cambios guardados");
  });

  it("la línea informativa (`successInfoText`: notice del plan) va como descripción", () => {
    expect(rescheduleToast({ notice: "La sesión 3 queda en la fecha nueva." })).toEqual({
      title: "Turno reprogramado",
      description: "La sesión 3 queda en la fecha nueva.",
    });
    expect(editDetailsToast({ notice: "Aviso del plan." })).toEqual({
      title: "Cambios guardados",
      description: "Aviso del plan.",
    });
  });
});
