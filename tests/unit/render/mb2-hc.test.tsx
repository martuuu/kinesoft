/**
 * [MB2-HC] Ficha rápida del celular y HC del perfil en el celular y el tablet (plan §33 §4.1 C-MB2-HC, C-MB2-T; R-MB-18).
 *
 * Vitest en `node` (sin jsdom, como el resto de `tests/unit/render`): markup real por SSR y los CSS Modules reales; las
 * reglas de tablet (`@media (--k-tablet-down)` / `(--k-tablet)`, E7) pasan por el plugin real de PostCSS
 * (`scripts/postcss-ui-tier.cjs`) y se afirma la salida que llega al navegador (copia natural 768-1023 y forzada ≥ 1024
 * con `html[data-ui-tier="tablet"]`). Se mockean solo las server actions (red) y el router; nunca el componente.
 * Lo que un render estático no puede ver (que TipTap no baje al tipear, el guardado de punta a punta) lo cubren el grafo
 * de imports de `tests/unit/mb2-hc.test.ts` y la verificación con Playwright de la sesión.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { beforeAll, describe, expect, it, vi } from "vitest";
import Loadable from "next/dist/shared/lib/loadable.shared-runtime";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
// BC2 W3 (U-FICHA): «Quién la ve» del form lee/comparte con las actions de permisos de HC (red).
vi.mock("@/lib/clinical-grants", () => ({
  listPatientClinicalGrants: async () => ({ ok: true, data: { grants: [], recipients: [] } }),
  shareClinicalRecord: async () => ({ ok: false, error: "x" }),
  revokeClinicalGrant: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/clinical-notes", () => ({
  createClinicalNote: async () => ({ ok: false, error: "x" }),
  editClinicalNote: async () => ({ ok: false, error: "x" }),
  amendClinicalNote: async () => ({ ok: false, error: "x" }),
  voidClinicalNote: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/diagnoses", () => ({
  searchDiagnoses: async () => null,
  getDiagnosisPickerHome: async () => null,
  toggleDiagnosisFavorite: async () => ({ ok: false, error: "x" }),
  createTenantDiagnosis: async () => ({ ok: false, error: "x" }),
}));
vi.mock("@/lib/patient-documents", () => ({}));
vi.mock("@/lib/patients", () => ({}));
vi.mock("@/lib/clinical-notes-read", () => ({
  getPatientTimeline: vi.fn(async () => null),
  getBookingClinicalNote: vi.fn(async () => null),
  getClinicalNoteHistory: vi.fn(async () => null),
  getPatientClinicalSummary: vi.fn(async () => null),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { FichaDrawer } from "@/components/fichas/ficha-drawer";
import { EvolucionesView } from "@/components/patients/profile/views/evoluciones-view";
import { FICHA_FORM_COPY, HC_HOME_COPY, QUICK_FICHA_COPY } from "@/components/fichas/fichas-copy";
import { modulesFor } from "@/lib/tenant-modules";
import type { FichaBookingOption, FichaDrawerProps } from "@/components/fichas/fichas-ui-types";
import type { ClinicalNoteDTO, PatientClinicalHome, TimelineItem } from "@/lib/clinical-notes-types";

const ROOT = join(__dirname, "..", "..", "..");
const KINE = modulesFor({ vertical: "KINESIOLOGY", plan: "CLINICA", publicBookingEnabled: false, moduleGrants: [], moduleRevokes: [] });
const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <TenantModulesProvider modules={KINE}>
      <ToastProvider>
        <ConfirmProvider>{el}</ConfirmProvider>
      </ToastProvider>
    </TenantModulesProvider>
  );
const noop = () => {};
const NOW = new Date("2026-11-10T13:45:00.000Z"); // 10:45 AR
const PID = "pat_mb2hc";

const booking = (over: Partial<FichaBookingOption> = {}): FichaBookingOption => ({
  id: "bk-hoy",
  scheduledFor: "2026-11-10T13:30:00.000Z", // 10:30 AR
  serviceName: "Kinesiología",
  status: "CONFIRMED",
  practitionerId: "pr-yo",
  hasLiveNote: false,
  ...over,
});
function note(over: Partial<ClinicalNoteDTO> = {}): ClinicalNoteDTO {
  return {
    id: "n-1",
    patientId: PID,
    bookingId: null,
    amendsNoteId: null,
    kind: "EVOLUTION",
    title: "Sesión 4",
    body: "Mejoró la flexión.",
    occurredAt: "2026-11-06T13:30:00.000Z",
    author: { userId: "u1", practitionerId: "pr-yo", name: "Lic. Pérez" },
    revision: 1,
    createdAt: "2026-11-06T14:00:00.000Z",
    updatedAt: "2026-11-06T14:00:00.000Z",
    voided: null,
    booking: null,
    permissions: { canEdit: true, canAmend: true, canVoid: true, editableUntil: "2026-11-11T14:00:00.000Z" },
    bodyDoc: null,
    diagnoses: [],
    authorLicense: null,
    importSource: null,
    lateEntry: false,
    sharedDocument: null,
    ...over,
  };
}
const drawer = (props: Partial<FichaDrawerProps> = {}) =>
  render(
    <FichaDrawer
      open
      onClose={noop}
      mode={{ type: "create", patientId: PID, patientName: "Valentina Herrera", patientHasNotes: true, bookings: [booking()] }}
      viewerPractitionerId="pr-yo"
      onSaved={noop}
      now={NOW}
      {...props}
    />
  );
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());

const req = createRequire(import.meta.url);
const uiTier = req(req.resolve("./scripts/postcss-ui-tier.cjs", { paths: [ROOT] })) as postcss.PluginCreator<unknown>;
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const raw = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const tiered = (rel: string) => strip(postcss([uiTier()]).process(raw(rel), { from: join(ROOT, rel) }).css);
/** Cuerpo de cada bloque `@media <query>` (llaves balanceadas), juntos. */
function blocks(source: string, query: string): string {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(`@media ${query}`, from);
    if (at < 0) break;
    const open = source.indexOf("{", at);
    let depth = 1;
    let i = open + 1;
    while (depth > 0 && i < source.length) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") depth--;
      i++;
    }
    out.push(source.slice(open + 1, i - 1));
    from = i;
  }
  return out.join("\n");
}
const NATURAL_TABLET_DOWN = "(max-width:1023px)";
const NATURAL_TABLET = "(min-width:768px) and (max-width:1023px)";
const FORCED = "(min-width:1024px)";
const FORCED_PREFIX = ':where(html[data-ui-tier="tablet"])';

beforeAll(() => Loadable.preloadAll());

describe("[MB2-HC5] FichaDrawer variant=\"quick\" (C-MB2-HC)", () => {
  it("chip del turno arriba, textarea plano «Ficha» y nada del editor (sin barra reservada, sin contador del editor)", () => {
    const html = drawer({ variant: "quick" });
    expect(html).toContain('role="dialog"');
    expect(html).toContain(">Nueva ficha<");
    expect(html).toContain('data-ficha-variant="quick"');
    // Chip del turno (el de hoy, preseleccionado) ANTES del textarea.
    const chip = html.indexOf('data-testid="ficha-booking-chip"');
    const ta = html.search(/<textarea[^>]*data-ficha-quick-text=""/);
    expect(chip).toBeGreaterThan(-1);
    expect(ta).toBeGreaterThan(chip);
    expect(html).toContain("Turno del 10/11/26 10:30 · Kinesiología");
    // El textarea se llama «Ficha» (mismo nombre accesible que el Drawer de siempre) y trae el placeholder del prototipo.
    const id = /<textarea[^>]*id="([^"]+)"[^>]*data-ficha-quick-text=""/.exec(html)?.[1] ?? /<textarea[^>]*data-ficha-quick-text=""[^>]*id="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<label for="${id}"`);
    expect(html).toMatch(new RegExp(`<label for="${id}"[^>]*>${FICHA_FORM_COPY.bodyLabel}</label>`));
    expect(html).toContain(`placeholder="${QUICK_FICHA_COPY.placeholder}"`);
    // HcEditorField NO está montado: ni la franja que reserva la barra de formato ni su contador (es el único que pide
    // el chunk de Tiptap, ver [MB2-HC4]).
    expect(html).not.toContain("hc-editor-toolbar-skeleton");
    expect(html).not.toContain("hc-editor-counter");
    expect(html).toContain(QUICK_FICHA_COPY.hint);
  });

  it("«Dar formato» y «Más datos» (plegado: ni tipo, ni título, ni fecha, ni diagnósticos en el HTML); «Guardar ficha» fijo en el pie", () => {
    const html = drawer({ variant: "quick" });
    const b = buttons(html);
    expect(b).toContain(QUICK_FICHA_COPY.format);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="[^"]+"[^>]*>[\s\S]*?Más datos[\s\S]*?tipo, título, fecha, diagnósticos y quién la ve/);
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain(FICHA_FORM_COPY.titleLabel);
    expect(html).not.toContain("<fieldset");
    expect(html).not.toContain(FICHA_FORM_COPY.diagnosesLabel);
    // Pie sticky del Drawer (`data-drawer-footer`) con el submit a todo el ancho; sin «Cancelar» (cierra la X, con su
    // dirty-guard).
    const foot = /<div[^>]*data-drawer-footer=""[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(foot).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*class="k-btn k-btn-primary k-btn-lg k-btn-block)[^>]*>Guardar ficha<\/button>/);
    expect(b).not.toContain(FICHA_FORM_COPY.cancel);
  });

  it("turno fijo (agenda, toast «Atendido», Seguimiento): el chip lo dice y no ofrece cambiarlo; el paciente arriba", () => {
    const html = drawer({
      variant: "quick",
      mode: { type: "create", patientId: PID, patientName: "Valentina Herrera", patientHasNotes: true, fixedBooking: booking({ id: "bk-f" }) },
    });
    expect(html).toContain("Turno del 10/11/26 10:30 · Kinesiología");
    expect(html).not.toContain(FICHA_FORM_COPY.changeBooking);
    expect(html).toContain("Paciente: Valentina Herrera");
  });

  it("sin pedir variante el tier decide (en el SSR el snapshot es escritorio → el Drawer de siempre, con el editor)", () => {
    const html = drawer();
    expect(html).toContain('data-ficha-variant="drawer"');
    expect(html).toContain("hc-editor-toolbar-skeleton");
    expect(html).toContain('role="radiogroup"');
  });

  it("editar o enmendar nunca van en la rápida (aplanaría el formato de lo guardado)", () => {
    const html = drawer({ variant: "quick", mode: { type: "edit", note: note() } });
    expect(html).toContain('data-ficha-variant="drawer"');
    expect(html).toContain("hc-editor-toolbar-skeleton");
    expect(buttons(html)).toContain(FICHA_FORM_COPY.saveEdit);
  });
});

describe("[MB2-HC6] R-MB-18: «Nueva ficha» es un FAB, no una barra sticky sobre el buscador", () => {
  const home = (): PatientClinicalHome => ({
    summary: { latest: null, liveCount: 1 },
    firstPage: { items: [{ type: "note", key: "n:n-1", at: note().occurredAt, note: note(), amendments: [], session: null } as TimelineItem], nextCursor: null },
    composer: { candidates: [booking()] },
    deepLink: null,
  });
  const view = () =>
    render(
      <EvolucionesView
        patientId={PID}
        canWrite
        clinicalHome={home()}
        patientName="Valentina Herrera"
        viewerPractitionerId="pr-yo"
        viewerScope={{ tenantId: "t1", userId: "u1" }}
        now={NOW}
      />
    );

  it("el FAB extendido «Nueva ficha» (clase global .k-fab) anuncia el turno por aria-describedby y no hay barra sticky", () => {
    const html = view();
    const fab = /<button[^>]*data-composer-bar=""[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? "";
    expect(fab).toMatch(/class="k-fab [^"]*"/);
    expect(fab).toContain(HC_HOME_COPY.composerBar);
    const describedBy = /aria-describedby="([^"]+)"/.exec(fab)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toMatch(new RegExp(`<span id="${describedBy}" class="k-sr-only">Turno del 10/11/26 10:30 · Kinesiología</span>`));
    expect(html).not.toContain("position: sticky");
    expect(html).not.toContain("<style");
  });

  it("el CSS de la vista vive en el módulo: FAB solo < 640, composer inline desde 640, sin sticky", () => {
    const css = tiered("components/patients/profile/views/evoluciones-view.module.css");
    expect(css).not.toMatch(/position:\s*sticky/);
    expect(blocks(css, "(min-width: 640px)")).toMatch(/\.composerBar\s*\{\s*display:\s*none/);
    expect(blocks(css, "(max-width: 639.98px)")).toMatch(/\.composerInline\s*\{\s*display:\s*none/);
    // ≥ 1024 sin el tablet forzado: tipo, turno y fecha del composer inline en una fila (T4-Z A1). [MB2-ZF2] ZB-M3: cede el
    // chip y la fecha tiene piso (detalle en `tests/unit/mb2-zf2-css.test.ts`).
    expect(css).toMatch(/:where\(html:not\(\[data-ui-tier="tablet"\]\)\) \.composerInline :global\(\.k-ficha-meta\)\s*\{\s*grid-template-columns: auto minmax\(0, 1fr\) minmax\(260px, max-content\)/);
  });
});

describe("[MB2-HC7] tablet (C-MB2-T): targets de 44 y drawer min(580px, 100vw − 64px)", () => {
  it("encabezado y búsqueda de la HC a 44 (y 16 px de letra) en teléfono, tablet natural y tablet forzado", () => {
    const css = tiered("components/patients/profile/views/evoluciones-view.module.css");
    for (const scope of [blocks(css, NATURAL_TABLET_DOWN), blocks(css, FORCED)]) {
      expect(scope).toMatch(/\.search\s*\{[^}]*font-size:\s*16px[^}]*min-height:\s*44px/);
      expect(scope).toMatch(/\.head :global\(\.k-btn\)[^{]*\{[^}]*min-height:\s*44px/);
    }
    expect(blocks(css, FORCED)).toContain(`${FORCED_PREFIX} .search`);
  });

  it("el formulario de la ficha: botones, campos y chip a 44 en tablet; textarea de la rápida a 16 px (iOS no hace zoom)", () => {
    const css = tiered("components/fichas/ficha-form.module.css");
    for (const scope of [blocks(css, NATURAL_TABLET_DOWN), blocks(css, FORCED)]) {
      expect(scope).toMatch(/\.form :global\(\.k-btn\)[^{]*\{[^}]*min-height:\s*44px/);
      expect(scope).toMatch(/\.form :global\(\.k-input\)[^{]*\{[^}]*min-height:\s*44px/);
    }
    expect(strip(raw("components/fichas/ficha-form.module.css"))).toMatch(/\.form \.quickText\s*\{[^}]*font-size:\s*16px/);
  });

  it("el Drawer de la ficha en tablet mide min(580px, 100vw − 64px) (natural y forzado)", () => {
    const css = tiered("components/fichas/ficha-form.module.css");
    for (const scope of [blocks(css, NATURAL_TABLET), blocks(css, FORCED)]) {
      expect(scope).toMatch(/:global\(\.k-drawer-panel\):has\(\.form\)\s*\{[^}]*width:\s*min\(580px, calc\(100vw - 64px\)\)/);
    }
  });
});
