import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

// BC4 W3 · ARC-U-AG (bc-design-arc §E): «Eliminar turno» → «Archivar turno» en el drawer de la agenda y en el perfil
// (Turnos), con `archiveBooking` (C-ARC10) y el gate de C-ARC2 (la Secretaria archiva; un profesional, sus turnos con
// acceso full). [Deshacer] solo en el perfil (D-ARC-22, §H-12: `/agenda` sin bytes nuevos). IDs `[ARC-U-AG*]`: los
// `[ARC-U1-8]` de §F se reparten entre seis sesiones de W3 y chocarían (bc4-hallazgos ARC-U-AG-H1).
//
// HF-ARC (29-nov, reporte de Martin en prod: «No encuentro, como admin/Secretaría, cómo eliminar un turno»): el
// disparador, el título y el botón del confirm vuelven a «Eliminar» (la palabra que se busca). Lo que NO cambia y estos
// tests siguen fijando: la action es `archiveBooking` (nada se borra en duro), el mensaje del confirm es el de Archivados
// (dice que se restaura) y el toast «Movido a Archivados.».
//
// Las piezas importan tipos/constantes de módulos de server (`lib/bookings` → `lib/session`, React `cache`): el render
// no llama a ninguna action. Mismo stub que `cf5-t-booking-drawer.test.tsx`.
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

import {
  ARCHIVE_BLOCKED_BY_NOTE_HINT,
  ARCHIVE_BOOKING_COPY,
  ARCHIVE_BUSY_TEXT,
  ArchiveBookingButton,
} from "@/components/agenda/booking-drawer/status-actions";
import { bookingDrawerAccess, canArchiveBooking, type DrawerBooking } from "@/components/agenda/booking-drawer/types";
import { ARCHIVE_COPY } from "@/lib/archive-types";
import { capabilitiesFor } from "@/lib/capabilities";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DRAWER_DIR = "components/agenda/booking-drawer";
const DRAWER = `${DRAWER_DIR}/index.tsx`;
const TURNOS = "components/patients/profile/views/turnos-view.tsx";
const MODAL = "components/agenda/booking-modal/index.tsx";

const assistantCaps = capabilitiesFor("ASSISTANT");
const practitionerCaps = capabilitiesFor("PRACTITIONER");

function booking(over: Partial<DrawerBooking> = {}): DrawerBooking {
  return {
    id: "b1",
    scheduledFor: "2026-10-05T12:00:00.000Z",
    durationMin: 45,
    status: "CONFIRMED",
    serviceName: "Kinesio",
    serviceColor: "#3b82f6",
    practitionerId: "p1",
    patientId: "pt1",
    patientName: "Juana Gómez",
    patientCondition: null,
    obraSocial: "OSDE",
    copagoCents: 0,
    updatedAt: "2026-10-05T11:00:00.000Z",
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    ...over,
  };
}

/** Los `import` estáticos con valor (no `import type`) de un archivo. */
function staticValueSpecifiers(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/^import\s+(?!type\b)[\s\S]*?from\s+["']([^"']+)["']/gm)) out.push(m[1]);
  for (const m of src.matchAll(/^import\s+["']([^"']+)["']/gm)) out.push(m[1]);
  return out;
}

describe("[ARC-U-AG1] canArchiveBooking = C-ARC2 de turnos (agenda.operateAll, o los propios con full)", () => {
  it("operateAll archiva cualquiera; sin operateAll solo el propio y con full", () => {
    const own = { practitionerId: "p1", access: "full" as const };
    expect(canArchiveBooking(own, { operateAll: true, viewerPractitionerId: null })).toBe(true);
    expect(canArchiveBooking({ practitionerId: "p2", access: "basic" }, { operateAll: true, viewerPractitionerId: null })).toBe(true);
    expect(canArchiveBooking(own, { operateAll: false, viewerPractitionerId: "p1" })).toBe(true);
    // Turno ajeno con full (paciente compartido): el server da BASIC_ACCESS_ERROR (ARC-BK-H3): no se ofrece.
    expect(canArchiveBooking({ practitionerId: "p2", access: "full" }, { operateAll: false, viewerPractitionerId: "p1" })).toBe(false);
    expect(canArchiveBooking({ practitionerId: "p1", access: "basic" }, { operateAll: false, viewerPractitionerId: "p1" })).toBe(false);
    // Sin profesional del viewer (Facturación, o el prop no llegó): falla cerrado.
    expect(canArchiveBooking(own, { operateAll: false, viewerPractitionerId: null })).toBe(false);
    expect(canArchiveBooking(own, { operateAll: false, viewerPractitionerId: undefined })).toBe(false);
  });
});

describe("[ARC-U-AG2] bookingDrawerAccess.canArchive", () => {
  it("la Secretaria (operateAll) archiva un turno ajeno en básico; nunca sin canOperate", () => {
    const row = booking({ patientAccess: "basic", clinicalHidden: true, canOperate: true, clinicalWritable: false });
    expect(bookingDrawerAccess(row, assistantCaps).canArchive).toBe(true);
    expect(bookingDrawerAccess({ ...row, canOperate: false }, assistantCaps).canArchive).toBe(false);
  });

  it("el profesional: su turno con full sí; el de otro profesional o sin saber quién mira, no", () => {
    expect(bookingDrawerAccess(booking({ canOperate: true }), practitionerCaps, "p1").canArchive).toBe(true);
    expect(bookingDrawerAccess(booking({ canOperate: true, practitionerId: "p2" }), practitionerCaps, "p1").canArchive).toBe(false);
    expect(bookingDrawerAccess(booking({ canOperate: true }), practitionerCaps).canArchive).toBe(false);
    // Guest de otro profesional: el server lo rechaza sin operateAll.
    const guest = booking({ patientId: null, patientAccess: "none", practitionerId: "p2" });
    expect(bookingDrawerAccess(guest, practitionerCaps, "p1").canArchive).toBe(false);
    expect(bookingDrawerAccess({ ...guest, practitionerId: "p1" }, practitionerCaps, "p1").canArchive).toBe(true);
  });
});

describe("[ARC-U-AG3] «Eliminar turno» del drawer (HF-ARC; BC4 decía «Archivar turno»)", () => {
  it("dice «Eliminar turno»; ocupado «Eliminando…»; con ficha, apagado con el porqué", () => {
    const free = renderToStaticMarkup(<ArchiveBookingButton onArchive={() => {}} pending={false} blockedByNote={false} />);
    expect(free).toContain("Eliminar turno");
    expect(free).not.toContain("Archivar turno");
    expect(free).not.toContain("disabled");

    const busy = renderToStaticMarkup(<ArchiveBookingButton onArchive={() => {}} pending busy blockedByNote={false} />);
    expect(ARCHIVE_BUSY_TEXT).toBe("Eliminando…");
    expect(busy).toContain(ARCHIVE_BUSY_TEXT);
    expect(busy).toContain('aria-busy="true"');

    const blocked = renderToStaticMarkup(<ArchiveBookingButton onArchive={() => {}} pending={false} blockedByNote />);
    expect(ARCHIVE_BLOCKED_BY_NOTE_HINT).toBe("Tiene una ficha: cancelalo en vez de eliminarlo.");
    expect(blocked).toContain(ARCHIVE_BLOCKED_BY_NOTE_HINT);
    expect(blocked).toMatch(/<button[^>]*disabled=""/);
  });
});

describe("[ARC-U-AG4] el copy del drawer es el de ARCHIVE_COPY (copiado para no sumar `lib/archive-types` al chunk)", () => {
  it("confirm y toast de Archivados; el botón y el título dicen «Eliminar» (HF-ARC)", () => {
    expect(ARCHIVE_BOOKING_COPY.confirmMessage).toBe(ARCHIVE_COPY.confirmArchive);
    expect(ARCHIVE_BOOKING_COPY.success).toBe(ARCHIVE_COPY.archivedToast);
    expect(ARCHIVE_BOOKING_COPY.confirmLabel).toBe("Eliminar");
    expect(ARCHIVE_BOOKING_COPY.confirmTitle).toBe("¿Eliminar este turno?");
    expect(ARCHIVE_BOOKING_COPY.errorTitle).toBe("No pudimos eliminar el turno");
    // Los mensajes (lo que se lee antes de confirmar) dicen que va a Archivados y se restaura; nunca «borrar».
    for (const m of [ARCHIVE_BOOKING_COPY.confirmMessage, ARCHIVE_BOOKING_COPY.confirmMessageLive, ARCHIVE_BOOKING_COPY.confirmMessageClosed]) {
      expect(m).toMatch(/Archivados/);
      expect(m).toMatch(/restaurar/);
    }
    for (const v of Object.values(ARCHIVE_BOOKING_COPY)) {
      expect(v).not.toMatch(/borr|→/i);
    }
  });
});

describe("[ARC-U-AG5] drawer de /agenda: archiveBooking, sin [Deshacer] y sin imports nuevos (D-ARC-22, §G-5)", () => {
  const src = read(DRAWER);
  it("llama a archiveBooking con el lock; deleteBooking ya no", () => {
    expect(src).toMatch(/archiveBooking\(b\.id, b\.updatedAt\)/);
    expect(src).not.toMatch(/\bdeleteBooking\b/);
    expect(src).not.toMatch(/¿Eliminar este turno\?|Turno eliminado|eliminar el turno/);
  });
  it("sin restoreArchived ni el núcleo de Archivados en el drawer (el [Deshacer] no va en /agenda)", () => {
    expect(src).not.toMatch(/restoreArchived|ARCHIVE_COPY\.undo/);
    for (const file of ["index.tsx", "status-actions.tsx", "types.ts"]) {
      const specs = staticValueSpecifiers(read(`${DRAWER_DIR}/${file}`));
      expect(specs.filter((s) => /@\/lib\/archive(?:-types|-logic|-internal)?$|@\/lib\/archived\//.test(s)), file).toEqual([]);
    }
  });
  it("el gate del drawer pasa el profesional del viewer", () => {
    expect(src).toMatch(/bookingDrawerAccess\(booking, caps, viewerPractitionerId\b/);
  });
});

describe("[ARC-U-AG6] perfil (Turnos): «Archivar» con [Deshacer] (solo si ya estaba cancelado, ZB-1)", () => {
  const src = read(TURNOS);
  it("archiveBooking + restoreArchived con expectedArchivedAt; deleteBooking ya no", () => {
    expect(src).toMatch(/archiveBooking\(b\.id, versionOf\(b\)\)/);
    expect(src).toMatch(/await import\("@\/lib\/archive"\);\s*return m\.restoreArchived\(\{\s*kind: "booking",\s*id: [^,]+,\s*expectedArchivedAt: [^}]+\}\)/);
    expect(src).toMatch(/label: ARCHIVE_COPY\.undo/);
    expect(src).not.toMatch(/\bdeleteBooking\b/);
  });
  it("el confirm va ANTES de save.run (CF5-E2E2) y con el copy de Archivados", () => {
    const body = src.slice(src.indexOf("const archive = async"), src.indexOf("const undoArchive = async"));
    expect(body.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(body.indexOf("await confirm(")).toBeLessThan(body.indexOf("save.run("));
    // ZB-1 (ZF2): el mensaje sale por estado (`archiveBookingCopyFor`; con uno cancelado es `ARCHIVE_COPY.confirmArchive`,
    // lo fija `[ARC-ZF2-1]`).
    expect(body).toMatch(/message: copy\.message/);
    // HF-ARC: el ítem y el botón del confirm dicen «Eliminar» desde una constante (no un literal suelto en el JSX).
    expect(src).toMatch(/label=\{TURNO_ARCHIVE_COPY\.menuLabel\}/);
    expect(src).toMatch(/confirmLabel: TURNO_ARCHIVE_COPY\.confirmLabel/);
    expect(src).not.toMatch(/label="Eliminar"/);
  });
});

describe("[ARC-U-AG7] gate por fila del perfil", async () => {
  const { canArchiveFromProfile } = await import("@/components/patients/profile/views/turnos-view");
  it("turno de plan nunca; sin gate (el perfil no lo pasó) decide el server; con gate, C-ARC2", () => {
    expect(canArchiveFromProfile({ programId: "p", practitionerId: "p1" }, null)).toBe(false);
    expect(canArchiveFromProfile({ programId: null, practitionerId: "p1" }, null)).toBe(true);
    expect(canArchiveFromProfile({ programId: null, practitionerId: "p1" }, { operateAll: false, viewerPractitionerId: "p1" })).toBe(true);
    expect(canArchiveFromProfile({ programId: null, practitionerId: "p2" }, { operateAll: false, viewerPractitionerId: "p1" })).toBe(false);
    expect(canArchiveFromProfile({ programId: null, practitionerId: "p2" }, { operateAll: true, viewerPractitionerId: null })).toBe(true);
  });
});

describe("[ARC-U-AG8] «Nuevo turno» no ofrece servicios archivados (ARC-SVC-H4, W2-REV-6)", () => {
  // GA WA2 (BK-U1): el select ya no filtra con `servicesForPractitioner` (lo dejaba vacío, el bug del 24-nov): agrupa
  // con `serviceOptionGroups`. El filtro de archivados sigue ANTES, sobre `liveServices`.
  it("el picker filtra `archived` (salvo el elegido) antes de serviceOptionGroups", () => {
    const src = read(MODAL);
    expect(src).toMatch(/serviceOptionGroups\(liveServices, enabledServiceIds, practitionerId, serviceId\)/);
    // ZF2: `isArchivedService(s)` pasó a `s.archived` (el tipo de `Props["services"]` ya trae el campo).
    expect(src).toMatch(/services\.filter\(\(s\) => !s\.archived \|\| s\.id === serviceId\)/);
  });
});
