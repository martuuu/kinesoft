/**
 * BC2 W3 · U-FICHA · render real (`renderToStaticMarkup`) de «quién la ve» en el formulario de la ficha, la línea de
 * visibilidad de la timeline, «Pendiente de confirmar» de la sesión del suplente y el aviso de historia de otros
 * autores (C-HCR4). Se mockean solo las server actions (red). Centinela clínico en el cuerpo de las fichas ajenas: la
 * línea de visibilidad nunca lo repite (solo el nombre del autor, que el DTO ya trae).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import Loadable from "next/dist/shared/lib/loadable.shared-runtime";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/pacientes/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/clinical-notes", () => ({
  createClinicalNote: async () => ({ ok: false, error: "x" }),
  editClinicalNote: async () => ({ ok: false, error: "x" }),
  amendClinicalNote: async () => ({ ok: false, error: "x" }),
  voidClinicalNote: async () => ({ ok: false, error: "x" }),
}));
const grantsApi = vi.hoisted(() => ({
  listPatientClinicalGrants: vi.fn(async () => ({ ok: true, data: { grants: [], recipients: [] } })),
  shareClinicalRecord: vi.fn(async () => ({ ok: true, data: { created: 1, alreadyShared: 0, grantIds: ["g"] } })),
  revokeClinicalGrant: vi.fn(async () => ({ ok: true, data: { revokedAt: "x" } })),
}));
vi.mock("@/lib/clinical-grants", () => grantsApi);
vi.mock("@/lib/clinical-notes-read", () => ({
  getPatientTimeline: vi.fn(async () => null),
  getBookingClinicalNote: vi.fn(async () => null),
  getClinicalNoteHistory: vi.fn(async () => null),
}));
vi.mock("@/lib/diagnoses", () => ({
  getDiagnosisPickerHome: async () => ({ ok: true, data: { favorites: [], recents: [], icdCatalogLoaded: false } }),
  searchDiagnoses: async () => ({ ok: true, data: { query: "", groups: [], canCreateOwn: false, icdCatalogLoaded: false } }),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { FichaForm } from "@/components/fichas/ficha-form";
import { FichaEditShare } from "@/components/fichas/ficha-visibility-field";
import { FichaVisibilityLine, HiddenHistoryNotice, TimelineSessionBlock } from "@/components/fichas/ficha-timeline-parts";
import { EvolucionesView } from "@/components/patients/profile/views/evoluciones-view";
import { FICHA_VISIBILITY_COPY as C } from "@/components/fichas/ficha-visibility-logic";
import { HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import type { FichaFormMode } from "@/components/fichas/fichas-ui-types";
import type { ClinicalNoteDTO, PatientClinicalHome, TimelineSessionDTO } from "@/lib/clinical-notes-types";

const render = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const noop = () => {};
const NOW = new Date("2026-11-13T15:00:00.000Z");
const ME = "pr-yo";
const SENTINEL = "HCR-SENTINEL-NOTE-pr-otro";

function note(over: Partial<ClinicalNoteDTO> = {}): ClinicalNoteDTO {
  return {
    id: "n-1",
    patientId: "p",
    bookingId: null,
    amendsNoteId: null,
    kind: "EVOLUTION",
    title: null,
    body: SENTINEL,
    occurredAt: "2026-11-10T12:00:00.000Z",
    author: { userId: "u-otro", practitionerId: "pr-otro", name: "Lic. Otro" },
    revision: 1,
    createdAt: "2026-11-10T12:00:00.000Z",
    updatedAt: "2026-11-10T12:00:00.000Z",
    voided: null,
    booking: null,
    permissions: { canEdit: false, canAmend: false, canVoid: false, editableUntil: null },
    bodyDoc: null,
    diagnoses: [],
    authorLicense: null,
    importSource: null,
    lateEntry: false,
    sharedDocument: { status: "none" },
    ...over,
  };
}
const mine = (over: Partial<ClinicalNoteDTO> = {}) =>
  note({
    author: { userId: "u-yo", practitionerId: ME, name: "Lic. Yo" },
    body: "propia",
    permissions: { canEdit: true, canAmend: true, canVoid: true, editableUntil: "2026-11-14T12:00:00.000Z" },
    ...over,
  });
const session = (over: Record<string, unknown> = {}): TimelineSessionDTO =>
  ({
    id: "s-1",
    programId: "tp-1",
    programTitle: "Rodilla",
    completedAt: "2026-11-10T12:00:00.000Z",
    bookingId: null,
    notes: null,
    rpe: 6,
    exercisesDone: 3,
    exercisesTotal: 5,
    ...over,
  }) as TimelineSessionDTO;

const create = (): FichaFormMode => ({ type: "create", patientId: "p", patientHasNotes: true });
const form = (mode: FichaFormMode, variant: "inline" | "drawer" | "quick") =>
  render(<FichaForm mode={mode} variant={variant} viewerPractitionerId={ME} onSaved={noop} now={NOW} />);

describe("[HCR-UF] U-FICHA · «Quién la ve» al crear / editar / enmendar", () => {
  it("[HCR-UF9] Drawer: el selector va a la vista (mientras llegan los destinatarios, «Cargando…» con aria-busy)", () => {
    const html = form(create(), "drawer");
    expect(html).toContain('data-testid="ficha-visibility-loading"');
    expect(html).toMatch(/role="status" aria-busy="true"[^>]*>Quién la ve: Cargando…/);
  });

  it("[HCR-UF10] inline: botón compacto «Quién la ve: Solo yo» en la fila de «Guardar ficha», plegado (aria-expanded/controls)", () => {
    const html = form(create(), "inline");
    // W3-REV-9: plegado = sin `aria-controls` (el selector no está en el DOM).
    expect(html).toMatch(/<button[^>]*data-testid="ficha-visibility-toggle"[^>]*aria-expanded="false"/);
    expect(html).not.toMatch(/<button[^>]*data-testid="ficha-visibility-toggle"[^>]*aria-controls=/);
    expect(html).toMatch(/Quién la ve: <strong[^>]*>Solo yo<\/strong>/);
    // Plegado: el selector no se monta ni pide nada.
    expect(html).not.toContain("ficha-visibility-loading");
  });

  it("[HCR-UF11] rápida del celular: «Quién la ve» adentro de «Más datos» (plegado no aparece; la pista dice el valor, ZB-8)", () => {
    const html = form(create(), "quick");
    expect(html).toMatch(/Más datos<\/span><span[^>]*>·\s*(<!-- -->)?Quién la ve: Solo yo<\/span>/);
    expect(html).not.toContain("ficha-visibility-loading");
    expect(html).not.toContain("ficha-visibility-toggle");
  });

  it("[HCR-UF12] enmendar: hereda de la raíz (solo se avisa, sin selector); editar: sin selector en el form", () => {
    const amend = form({ type: "amend", note: mine() }, "drawer");
    expect(amend).toContain(C.amendInherits);
    expect(amend).not.toContain("ficha-visibility-loading");
    const edit = form({ type: "edit", note: mine() }, "drawer");
    expect(edit).not.toContain("ficha-visibility-loading");
    expect(edit).not.toContain("ficha-visibility-toggle");
  });

  it("[HCR-UF13] editar una propia: «Quién la ve» + «Cambiar» (abre un diálogo), sin afirmar «Solo yo» antes de leer", () => {
    const html = render(<FichaEditShare note={mine()} />);
    expect(html).toContain("Quién la ve");
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Cambiar<\/button>/);
    expect(html).not.toContain("Solo yo");
  });
});

describe("[HCR-UF] U-FICHA · línea de tiempo", () => {
  it("[HCR-UF14] compartida conmigo: «Compartida con vos» (ZB-17), sin «Quién la ve» y sin repetir el contenido", () => {
    const html = render(<FichaVisibilityLine note={note()} viewerPractitionerId={ME} />);
    expect(html).toContain("Compartida con vos");
    expect(html).not.toContain("ficha-visibility-manage");
    expect(html).not.toContain(SENTINEL);
  });

  it("[HCR-UF15] propia: «Quién la ve» (diálogo); el chip recién con los permisos leídos (nunca un «Solo yo» supuesto)", () => {
    const html = render(<FichaVisibilityLine note={mine()} viewerPractitionerId={ME} />);
    expect(html).toMatch(/<button[^>]*data-testid="ficha-visibility-manage"[^>]*aria-haspopup="dialog"/);
    expect(html).not.toContain("Compartida con vos");
    expect(html).not.toContain("Solo yo");
  });

  it("[HCR-UF16] custodio: «De <autor> · a tu cargo» y puede compartir; enmienda y propia anulada: sin línea", () => {
    const custody = note({ permissions: { canEdit: false, canAmend: true, canVoid: true, editableUntil: null } });
    const html = render(<FichaVisibilityLine note={custody} viewerPractitionerId={ME} />);
    expect(html).toContain("De Lic. Otro · a tu cargo");
    expect(html).toContain("ficha-visibility-manage");
    expect(render(<FichaVisibilityLine note={mine({ amendsNoteId: "n-0" })} viewerPractitionerId={ME} />)).toBe("");
    expect(
      render(<FichaVisibilityLine note={mine({ voided: { at: "2026-11-11T10:00:00.000Z", byUserId: "u-yo", reason: "dup" } })} viewerPractitionerId={ME} />)
    ).toBe("");
  });

  it("[HCR-UF17] sesión del suplente: «Pendiente de confirmar» solo si el server lo marca", () => {
    const pending = render(<TimelineSessionBlock session={session({ pendingConfirmation: true })} />);
    expect(pending).toContain("Pendiente de confirmar");
    expect(pending).toContain("data-pending-confirmation");
    expect(render(<TimelineSessionBlock session={session()} />)).not.toContain("Pendiente de confirmar");
    expect(render(<TimelineSessionBlock session={session({ pendingConfirmation: false })} nested />)).not.toContain(
      "Pendiente de confirmar"
    );
  });

  it("[HCR-UF18] historia de otros autores: aviso sin cuántas ni de quién; sin la marca del server, la vista de siempre", () => {
    const hidden = { latest: null, liveCount: 0, hasHiddenHistory: true } as PatientClinicalHome["summary"];
    const html = render(<HiddenHistoryNotice summary={hidden} asEmpty canWrite writeHint="Escribí la primera." fallback={<p>vacío</p>} />);
    expect(html).toContain(C.hiddenEmpty);
    expect(html).toContain(C.hiddenNotice);
    expect(html).toContain("Escribí la primera.");
    expect(html).not.toContain("vacío");
    expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/\d/);
    const none = render(<HiddenHistoryNotice summary={{ latest: null, liveCount: 0, hasHiddenHistory: false }} asEmpty fallback={<p>vacío</p>} />);
    expect(none).toBe("<p>vacío</p>");
  });
});

describe("[HCR-UF] U-FICHA · Evoluciones con las piezas diferidas (SSR)", () => {
  beforeAll(async () => {
    await Loadable.preloadAll();
  });
  const HC_EMPTY = HC_HOME_COPY.empty;
  const home = (summary: Record<string, unknown>, items: PatientClinicalHome["firstPage"]): PatientClinicalHome =>
    ({ summary: { latest: null, liveCount: 0, ...summary }, firstPage: items, composer: null, deepLink: null }) as PatientClinicalHome;

  it("[HCR-UF19] vacía para quien mira pero con historia de otros: el aviso reemplaza «Todavía no hay fichas»", () => {
    const html = render(
      <EvolucionesView patientId="p" canWrite={false} now={NOW} viewerPractitionerId={ME} clinicalHome={home({ hasHiddenHistory: true }, { items: [], nextCursor: null })} />
    );
    expect(html).toContain(C.hiddenNotice);
    expect(html).not.toContain(HC_EMPTY);
    const plain = render(
      <EvolucionesView patientId="p" canWrite={false} now={NOW} viewerPractitionerId={ME} clinicalHome={home({}, { items: [], nextCursor: null })} />
    );
    expect(plain).toContain(HC_EMPTY);
    expect(plain).not.toContain(C.hiddenNotice);
  });

  it("[HCR-UF20] con fichas: la compartida dice de quién y el aviso va al pie (sin más páginas)", () => {
    const item = { type: "note" as const, key: "n:n-1", at: note().occurredAt, note: note(), amendments: [], session: null };
    const html = render(
      <EvolucionesView
        patientId="p"
        canWrite={false}
        now={NOW}
        viewerPractitionerId={ME}
        clinicalHome={home({ hasHiddenHistory: true }, { items: [item], nextCursor: null })}
      />
    );
    expect(html).toContain("Compartida con vos");
    expect(html.indexOf(C.hiddenNotice)).toBeGreaterThan(html.indexOf("Compartida con vos"));
  });
});
