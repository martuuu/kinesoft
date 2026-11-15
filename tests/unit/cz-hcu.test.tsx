/**
 * [CZ-HCU] Cierre del Bloque C · la UI de BC2 + R-W0-3 (brief de CZ §35.4 (d)). Copys LITERALES del brief.
 *
 * Render estático (`renderToStaticMarkup`) de los componentes REALES; se mockean solo las server actions y
 * `next/navigation` (red y router), nunca lo que se prueba. Los campos del server (`hasHiddenHistory`,
 * `pendingConfirmation`) los agrega CZ-HC en paralelo: acá se arman a mano en el DTO, con su nombre exacto.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/pacientes/pat-1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/plans-lifecycle", () => ({
  previewPlanStatusChange: async () => ({ ok: false, error: "x" }),
  changePlanStatus: async () => ({ ok: false, error: "x" }),
  updatePlanDetails: async () => ({ ok: false, error: "x" }),
  archivePlan: async () => ({ ok: false, error: "x" }),
  restoreProgram: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-read", () => ({
  getPlanHistory: async () => ({ ok: false, error: "x" }),
  getPatientPlans: async () => ({ ok: false, error: "x" }),
  getPlanDetail: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/plans-edit", () => ({
  previewAddPlanSessions: async () => ({ ok: false, error: "x" }),
  addPlanSessions: async () => ({ ok: false, error: "x" }),
  archivePlanSessions: async () => ({ ok: false, error: "x" }),
  restoreSession: async () => ({ ok: false, error: "x" }),
  previewRepricePlan: async () => ({ ok: false, error: "x" }),
  repricePlan: async () => ({ ok: false, error: "x" }),
  renewPlanAuthorization: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/sessions", () => ({ rescheduleSession: async () => ({ ok: false, error: "x" }) }));
// `React.cache` solo existe en el runtime de RSC (lo usan lib/session, lib/authz, que llegan por patient-profile).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import {
  FICHA_VISIBILITY_COPY,
  firstRecipientBox,
  hasHiddenHistory,
  sharedWithoutRecipients,
} from "@/components/fichas/ficha-visibility-logic";
import { FICHA_CARD_COPY } from "@/components/fichas/fichas-copy";
import { IMPORT_ASSIGN_COPY } from "@/lib/patient-import/copy";
import { ACTIVITY_EMPTY, ActivityTimeline } from "@/components/patients/activity-view";
import { PlanCard, planPendingConfirmCount, planPendingConfirmLabel } from "@/components/planes/plan-card";
import { SeguimientoLanding } from "@/components/seguimiento/seguimiento-landing";
import { SESSION_CLINICAL_UI_COPY, openSessionPendingConfirmation } from "@/components/seguimiento/session-clinical-model";
import { profileTabsFor } from "@/components/patients/patient-profile";
import type { PlanPermissions } from "@/components/planes/plan-editor-types";
import type { PlanDTO, PlanSessionDTO } from "@/lib/plans-read-types";
import type { OpenSessionBuckets, OpenSessionRow } from "@/lib/sessions-types";
import type { PatientClinicalHome } from "@/lib/clinical-notes-types";
import type { TenantModule } from "@/lib/tenant-modules";

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};
const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("[CZ-HCU1] W3-REV-6: aviso de historia clínica ajena, con acción y sin decir quién ni qué", () => {
  it("copy literal del brief", () => {
    expect(FICHA_VISIBILITY_COPY.hiddenNotice).toBe("Este paciente tiene historia clínica con otros profesionales.");
    expect(FICHA_VISIBILITY_COPY.hiddenHint).toBe("Si la necesitás, pediles que te la compartan.");
  });

  it("lee `hasHiddenHistory` del resumen (campo de CZ-HC); sin el campo, o en false, no hay aviso", () => {
    const summary = (extra: Record<string, unknown>) => ({ ...extra }) as unknown as PatientClinicalHome["summary"];
    expect(hasHiddenHistory(summary({ hasHiddenHistory: true }))).toBe(true);
    expect(hasHiddenHistory(summary({ hasHiddenHistory: false }))).toBe(false);
    expect(hasHiddenHistory(summary({}))).toBe(false);
    expect(hasHiddenHistory(null)).toBe(false);
  });
});

// ── ZB-21 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

type PendingSession = PlanSessionDTO & { pendingConfirmation: boolean };
function session(over: Partial<PendingSession> & { id: string; index: number }): PendingSession {
  return {
    ordinal: over.index,
    state: "done",
    sinTurno: false,
    scheduledFor: new Date("2026-10-12T12:00:00.000Z"),
    completedAt: new Date("2026-10-12T13:00:00.000Z"),
    archivedAt: null,
    booking: null,
    title: null,
    notes: null,
    priceCents: null,
    exerciseCount: null,
    pendingConfirmation: false,
    ...over,
  };
}
function plan(sessions: PendingSession[], over: Partial<PlanDTO> = {}): PlanDTO {
  return {
    id: "prog-1",
    patientId: "pat-1",
    level: "full",
    discipline: "KINESIOLOGY",
    status: "ACTIVE",
    archivedAt: null,
    linked: true,
    title: "Plan lumbar",
    practitionerId: "pr-1",
    practitionerName: "Lic. Pérez",
    serviceId: "svc-1",
    serviceName: "Sesión kinésica",
    locationId: "loc-1",
    totalLive: 10,
    done: 3,
    sinTurno: 0,
    nextSession: null,
    updatedAt: new Date("2026-10-05T15:00:00.000Z"),
    createdAt: new Date("2026-09-01T15:00:00.000Z"),
    notes: null,
    pricingMode: "PER_SESSION",
    balance: {
      agreedCents: 0,
      accruedCents: 0,
      collectedCents: 0,
      inProcessCents: 0,
      pendingCents: 0,
      creditCents: 0,
      dueCents: 0,
      overpaidCents: 0,
      insurerPaidBookings: 0,
    },
    sessions,
    ...over,
  } as PlanDTO;
}
const PRO: PlanPermissions = { manage: true, schedule: true, authorize: true, restore: false, templates: true };

describe("[CZ-HCU2] ZB-21: «N sesiones de suplente para confirmar» en la tarjeta del plan", () => {
  it("rótulo literal en singular y plural; 0 = nada", () => {
    expect(planPendingConfirmLabel(1)).toBe("1 sesión de suplente para confirmar");
    expect(planPendingConfirmLabel(3)).toBe("3 sesiones de suplente para confirmar");
    expect(planPendingConfirmLabel(0)).toBeNull();
  });

  it("cuenta solo las vivas con `pendingConfirmation === true` (una archivada o un DTO sin el campo no cuentan)", () => {
    const s = [
      session({ id: "a", index: 1, pendingConfirmation: true }),
      session({ id: "b", index: 2, pendingConfirmation: true }),
      session({ id: "c", index: 3 }),
      session({ id: "d", index: 4, pendingConfirmation: true, archivedAt: new Date(), state: "archived", ordinal: null }),
    ];
    expect(planPendingConfirmCount(s)).toBe(2);
    const { pendingConfirmation: _drop, ...legacy } = session({ id: "e", index: 5, pendingConfirmation: true });
    expect(planPendingConfirmCount([legacy])).toBe(0);
  });

  it("la tarjeta (plegada) lo muestra en el encabezado; sin pendientes o con el plan archivado, no", () => {
    const base = { patientId: "pat-1", permissions: PRO, onOpenEditor: noop, onChanged: noop };
    const one = render(<PlanCard {...base} plan={plan([session({ id: "a", index: 1, pendingConfirmation: true })])} />);
    expect(one).toContain("1 sesión de suplente para confirmar");
    const two = render(
      <PlanCard
        {...base}
        plan={plan([session({ id: "a", index: 1, pendingConfirmation: true }), session({ id: "b", index: 2, pendingConfirmation: true })])}
      />
    );
    expect(two).toContain("2 sesiones de suplente para confirmar");
    const none = render(<PlanCard {...base} plan={plan([session({ id: "a", index: 1 })])} />);
    expect(none).not.toContain("de suplente para confirmar");
    const archived = render(
      <PlanCard {...base} plan={plan([session({ id: "a", index: 1, pendingConfirmation: true })], { archivedAt: new Date() })} />
    );
    expect(archived).not.toContain("de suplente para confirmar");
  });
});

describe("[CZ-HCU3] ZB-21: Tag «Pendiente de confirmar» en la lista de Seguimiento", () => {
  const row = (over: Partial<OpenSessionRow> & { id: string }): OpenSessionRow => ({
    index: 7,
    scheduledFor: new Date("2026-10-06T12:00:00.000Z"),
    completedAt: null,
    patientId: "pat1",
    patientName: "Ana Pérez",
    programTitle: "Lumbalgia",
    totalSessions: 12,
    exerciseCount: 0,
    doneCount: 0,
    ordinal: 3,
    totalLive: 10,
    pendingConfirmation: false,
    ...over,
  });
  const EMPTY = { rows: [], total: 0 };
  const buckets = (over: Partial<OpenSessionBuckets>): OpenSessionBuckets => ({
    overdue: EMPTY,
    today: EMPTY,
    upcoming: EMPTY,
    recent: EMPTY,
    ...over,
  });

  it("es el Tag que ya existe (mismo literal que el detalle)", () => {
    expect(SESSION_CLINICAL_UI_COPY.pendingTag).toBe("Pendiente de confirmar");
    expect(openSessionPendingConfirmation(row({ id: "x", pendingConfirmation: true }))).toBe(true);
    expect(openSessionPendingConfirmation(row({ id: "x" }))).toBe(false);
    expect(openSessionPendingConfirmation({})).toBe(false);
  });

  it("tarjetas (Realizadas) y filas compactas (Vencidas): con el flag aparece; sin él, no", () => {
    const pend = row({ id: "s1", completedAt: new Date("2026-10-06T13:00:00.000Z"), pendingConfirmation: true });
    const card = render(<SeguimientoLanding buckets={buckets({ recent: { rows: [pend], total: 1 } })} plansEnabled />);
    expect(card).toContain("Pendiente de confirmar");
    const overdue = render(
      <SeguimientoLanding buckets={buckets({ overdue: { rows: [row({ id: "s2", pendingConfirmation: true })], total: 1 } })} plansEnabled />
    );
    expect(overdue).toContain("Pendiente de confirmar");
    const plain = render(
      <SeguimientoLanding
        buckets={buckets({ recent: { rows: [row({ id: "s3", completedAt: new Date() })], total: 1 }, overdue: { rows: [row({ id: "s4" })], total: 1 } })}
        plansEnabled
      />
    );
    expect(plain).not.toContain("Pendiente de confirmar");
  });
});

describe("[CZ-HCU4] HCR-U-FICHA-H1: el chip «Compartida» (con el paciente) pasa a «Con el paciente»", () => {
  it("copy literal", () => {
    expect(FICHA_CARD_COPY.shared).toBe("Con el paciente");
  });
});

describe("[CZ-HCU5] W3-REV-5: «Compartida con…» con 0 elegidos frena el guardado y lleva el foco a la primera casilla", () => {
  it("decide con lo mismo que se manda al server", () => {
    expect(sharedWithoutRecipients({ mode: "private" })).toBe(false);
    expect(sharedWithoutRecipients({ mode: "shared", practitionerIds: [] })).toBe(true);
    expect(sharedWithoutRecipients({ mode: "shared", practitionerIds: ["  "] })).toBe(true);
    expect(sharedWithoutRecipients({ mode: "shared", practitionerIds: ["pr-2"] })).toBe(false);
  });

  it("busca la primera casilla HABILITADA del selector por su prefijo de ids", () => {
    const box = { focus: noop } as unknown as HTMLInputElement;
    let asked = "";
    const root = { querySelector: (sel: string) => ((asked = sel), box) } as unknown as ParentNode;
    expect(firstRecipientBox(root, "archivo-subir")).toBe(box);
    expect(asked).toBe('input[type="checkbox"][id^="archivo-subir-r-"]:not(:disabled)');
    expect(firstRecipientBox(null, "x")).toBeNull();
  });

  it("fichas y archivos frenan ANTES de escribir, con el aviso que ya pinta el selector", async () => {
    const { CLINICAL_SHARE_COPY } = await import("@/components/clinical-share/logic");
    expect(CLINICAL_SHARE_COPY.pickAtLeastOne).toBe("Elegí al menos un profesional.");
    // Guard de fuente: el chequeo va antes de `createClinicalNote` / `runPatientFileUpload` (no después de guardar).
    const form = src("components/fichas/ficha-form.tsx");
    expect(form.indexOf("sharedWithoutRecipients(visibility)")).toBeGreaterThan(0);
    expect(form.indexOf("sharedWithoutRecipients(visibility)")).toBeLessThan(form.indexOf("await createClinicalNote("));
    const files = src("components/patients/archivos-view.tsx");
    expect(files.indexOf("sharedWithoutRecipients(visibility)")).toBeGreaterThan(0);
    expect(files.indexOf("sharedWithoutRecipients(visibility)")).toBeLessThan(files.indexOf("await runPatientFileUpload("));
  });
});

describe("[CZ-HCU6] HCR-U-FILE-H2: la pestaña Archivos se oculta sin clinical.read", () => {
  const KINE = new Set<TenantModule>(["planes", "sesiones"] as TenantModule[]);
  it("sin clinical.read no está; con clinical.read sí", () => {
    expect(profileTabsFor(KINE)).not.toContain("archivos");
    expect(profileTabsFor(KINE, { clinicalRead: true })).toContain("archivos");
  });
});

describe("[CZ-HCU7] ZA-3: vacío de la Actividad", () => {
  it("«Sin movimientos que puedas ver.» (los eventos de HC se filtran por visibilidad)", () => {
    expect(ACTIVITY_EMPTY).toBe("Sin movimientos que puedas ver.");
    expect(render(<ActivityTimeline events={[]} />)).toContain("Sin movimientos que puedas ver.");
  });
});

describe("[CZ-HCU8] R-W0-3: hint de «Consultorio común» en Importar", () => {
  it("copy literal del brief", () => {
    expect(IMPORT_ASSIGN_COPY.commonHint).toBe(
      "Quedan en «Consultorio común», sin profesional. Cuando cada paciente saque su primer turno, queda asignado al " +
        "profesional de ese turno. Si ya sabés de quién son, elegí «Un profesional»."
    );
  });
  it("el panel de un import ya hecho usa la versión sin la acción (no hay selector después de importar)", () => {
    expect(IMPORT_ASSIGN_COPY.commonSaved).not.toContain("elegí");
    expect(IMPORT_ASSIGN_COPY.commonSaved).toContain("«Consultorio común»");
  });
});
