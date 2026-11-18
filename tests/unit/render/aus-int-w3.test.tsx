/**
 * [AUS-INT3] BC3 W3 · lo que aplicó el integrador W3 con los handoffs de las sesiones (archivos sin dueño en §E):
 *   [AUS-INT3-1] drawer: `feeSectionWanted` (AUS-U4 → AUS-U1; W3-REV-9): ausente o cancelado, con paciente, también de
 *                plan (CF6b) y un viewer que cobra o decide (C-AUS7).
 *   [AUS-INT3-2] drawer: la sección del cargo se monta DIFERIDA (`dynamic`), nunca con import estático (`/agenda` 179/180).
 *   [AUS-INT3-3] Recepción en tablet/celular: chip «Debe $X» en la card (AUS-U2-H3), solo con la columna de cobro.
 *   [AUS-INT3-4] Sala «Flujo»: la firma del ticket cambia con la deuda y la cara monta el chip y el cobro (AUS-U2-H2).
 *   [AUS-INT3-5] Excel de Reportes: la ruta usa los helpers de Reportes+ de `xlsx-internal` (REP+S-H1).
 *   [AUS-INT3-6] Configuración: `bookingPolicy` viaja de la page a «Portal del paciente» (AUS-U3-H1), +0 sentencias.
 *
 * Render estático (sin DOM) + lectura de fuentes donde lo que importa es el cableado. Se mockean solo las server
 * actions (red/DB) y los hooks de toast/confirm, como `tp3c-drawer-money`.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
vi.mock("@/lib/booking-fees", () => proxy());
vi.mock("@/lib/booking-share-actions", () => ({ getPatientShareContact: async () => ({ status: "hidden" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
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
vi.mock("@/lib/payment-links", () => proxy());
vi.mock("@/lib/online-charges-read", () => proxy());
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn(async () => true), useOptionalConfirm: () => vi.fn(async () => true) }));

import { feeSectionWanted } from "@/components/agenda/booking-drawer";
import { ReceptionCard } from "@/components/agenda/reception/reception-card";
import { flowRowSig, type FlowView } from "@/components/sala/desk/desk-flow";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import type { ReceptionDayEntry } from "@/lib/reception-view-state";
import type { DeskEntry } from "@/lib/reception-desk-state";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const NOW = new Date("2026-11-16T10:00:00-03:00");

function dto(over: Partial<BookingDTO> = {}): BookingDTO {
  return {
    id: "b1",
    scheduledFor: "2026-11-16T12:00:00.000Z",
    durationMin: 45,
    status: "CONFIRMED",
    serviceId: "s",
    serviceName: "Kinesiología lumbar",
    serviceColor: "#3d74b5",
    practitionerId: "p1",
    patientId: "pat-1",
    patientName: "Ana Gómez",
    patientCondition: null,
    obraSocial: "Particular",
    copagoCents: 0,
    updatedAt: "2026-11-16T11:00:00.000Z",
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    arrivedAt: null,
    attendingAt: null,
    calledAt: null,
    paymentStatus: "UNPAID",
    ...over,
  } as BookingDTO;
}

describe("[AUS-INT3] drawer: sección del cargo (AUS-U4 → AUS-U1, W3-REV-9)", () => {
  const sec = { canCollect: true, viewerPractitionerId: null, canManageAccount: false };
  const pro = { canCollect: false, viewerPractitionerId: "p1", canManageAccount: false };

  it("[AUS-INT3-1] solo ausente/cancelado, con paciente (también de plan, CF6b) y con quien cobra o decide", () => {
    const b = { status: "NO_SHOW", patientId: "pat-1", practitionerId: "p1" } as const;
    expect(feeSectionWanted({ ...b, status: "CONFIRMED" }, sec)).toBe(false);
    expect(feeSectionWanted({ ...b, status: "COMPLETED" }, sec)).toBe(false);
    expect(feeSectionWanted({ ...b, patientId: null }, sec)).toBe(false);
    expect(feeSectionWanted({ ...b, programId: "prog1" }, sec)).toBe(true); // CF6b C-PSM9: la multa del plan
    // La Secretaria que cobra; el profesional del turno; el titular con `account.manage`.
    expect(feeSectionWanted(b, sec)).toBe(true);
    expect(feeSectionWanted({ ...b, status: "CANCELLED" }, sec)).toBe(true);
    expect(feeSectionWanted(b, pro)).toBe(true);
    expect(feeSectionWanted(b, { canCollect: false, viewerPractitionerId: null, canManageAccount: true })).toBe(true);
    // Un profesional ajeno sin cobro ni `account.manage`: no.
    expect(feeSectionWanted(b, { ...pro, viewerPractitionerId: "p2" })).toBe(false);
    // Sin C9 (`programId` undefined) decide el server: se monta.
    expect(feeSectionWanted({ ...b, programId: undefined }, sec)).toBe(true);
  });

  it("[AUS-INT3-2] `FeeSection` va por `dynamic` y se monta con la versión del turno; ningún import estático", () => {
    const s = src("components/agenda/booking-drawer/index.tsx");
    expect(s).toMatch(/dynamic\(\(\) => import\("\.\/fee-section"\)\.then\(\(m\) => m\.FeeSection\), \{ ssr: false \}\)/);
    expect(s).not.toMatch(/^import[^;]*["']\.\/fee-section["']/m);
    expect(s).toMatch(/feeSectionWanted\(booking, \{/);
    expect(s).toMatch(/<FeeSection key=\{booking\.id\} bookingId=\{booking\.id\} version=/);
  });
});

describe("[AUS-INT3] chip «Debe $X» en las superficies sin dueño (AUS-U2-H2/H3)", () => {
  it("[AUS-INT3-3] card de Recepción: chip con la columna de cobro; sin cobro, nada", () => {
    const b = dto();
    const entry = { row: b, state: "por-llegar", actions: [], highlight: false, offDay: false } as unknown as ReceptionDayEntry<BookingDTO>;
    const base = {
      entry,
      actions: [],
      practitioner: { name: "Ana Pérez", initials: "AP" },
      now: NOW,
      canOperate: true,
      pending: false,
      onAction: () => {},
      onOpen: () => {},
      collect: { copago: true, owedCents: null, onCollect: () => {} },
    };
    expect(renderToStaticMarkup(<ReceptionCard {...base} />)).not.toContain("data-fee-due");
    const con = renderToStaticMarkup(<ReceptionCard {...base} feeDue={{ due: { owedCents: 300_000, count: 2 }, onOpen: () => {} }} />);
    expect(con).toContain("data-fee-due");
    expect(con).toContain(BOOKING_FEE_COPY.dueChip(300_000));
    expect(con).toMatch(/<button[^>]*class="rcp-fee"/);
    const { collect: _c, ...noCollect } = base;
    void _c;
    expect(renderToStaticMarkup(<ReceptionCard {...noCollect} feeDue={{ due: { owedCents: 300_000, count: 1 }, onOpen: null }} />)).not.toContain(
      "data-fee-due"
    );
    // 44 px en táctil (tier tablet/celular).
    expect(src("components/agenda/reception/reception.module.css")).toMatch(/:global\(\.rcp-fee\)\s*\{\s*min-height: 44px;/);
    expect(src("components/agenda/reception/reception-view.tsx")).toContain("<ReceptionCard key={e.row.id} {...rowProps(e)} feeDue={feeDueProps(e.row)} />");
  });

  it("[AUS-INT3-4] Sala «Flujo»: la firma cambia con la deuda y la cara monta el chip y el cobro diferido", () => {
    const e = { row: dto(), state: "por-llegar", salaActions: [] } as unknown as DeskEntry;
    const v: FlowView = { pro: { name: "Ana Pérez", initials: "AP" }, room: null, minutes: null, late: false, anchor: false, just: false };
    const a = flowRowSig(e, v);
    expect(flowRowSig(e, { ...v, feeDue: null })).toBe(a);
    const b = flowRowSig(e, { ...v, feeDue: { owedCents: 300_000, count: 1 } });
    expect(b).not.toBe(a);
    expect(flowRowSig(e, { ...v, feeDue: { owedCents: 200_000, count: 1 } })).not.toBe(b);
    const s = src("components/sala/desk/desk-flow.tsx");
    expect(s).toContain("useFeeDues(live.rows, canCollect)");
    expect(s).toContain("<FeeCollectHost target={feeTarget}");
    expect(s).toMatch(/className="dl-fee"/);
    expect(s).toMatch(/\.dl-fee \{/);
  });
});

describe("[AUS-INT3] Reportes y Configuración (REP+S-H1, AUS-U3-H1)", () => {
  it("[AUS-INT3-5] la ruta del Excel suma tardías y cargos con los helpers puros de `xlsx-internal`", () => {
    const s = src("app/api/reportes/export/route.ts");
    expect(s).toContain("...moneyFeeXlsxRows(m.fees),");
    expect(s).toContain("...XLSX_BOOKINGS_PLUS_COLUMNS,");
    expect(s).toContain("...bookingsPlusXlsxRows(b),");
    expect(s).toContain("...receivablesFeeXlsxRows(r.fees),");
  });

  it("[AUS-INT3-6] `bookingPolicy`: page → client → General → «Portal del paciente» (soporte en solo lectura)", () => {
    expect(src("app/(app)/configuracion/page.tsx")).toContain("bookingPolicy={bookingPolicy}");
    expect(src("components/configuracion/configuracion-client.tsx")).toContain("bookingPolicy={sensitive ? props.bookingPolicy ?? null : null}");
    expect(src("components/configuracion/panels/general-panel.tsx")).toContain(
      "<PortalSettingsCard portal={portal} bookingPolicy={bookingPolicy} readOnly={support} onDirtyChange={setPortalDirty} />"
    );
  });
});
