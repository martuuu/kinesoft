import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-GO-WAG1..6] GO-A5 · Instructivo «Cómo configurar WhatsApp» en Configuración, pestaña WhatsApp, y en «Mi WhatsApp».
 * Render real sin jsdom: se mockean solo las server actions (red), el confirm y el toast (patrón de `ga-wa2-u-clinic`).
 */
const actions = vi.hoisted(() => ({
  startWhatsAppConnect: vi.fn(),
  completeWhatsAppConnect: vi.fn(),
  resumeWhatsAppSetup: vi.fn(),
  disconnectWhatsApp: vi.fn(),
  updateWhatsAppSettings: vi.fn(),
  updateWhatsAppAutoReply: vi.fn(),
  setWhatsAppConsentDefault: vi.fn(),
  sendWhatsAppTest: vi.fn(),
  getWhatsAppPanel: vi.fn(),
  getMyWhatsAppPanel: vi.fn(),
}));
vi.mock("@/lib/whatsapp-actions", () => actions);
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true, useOptionalConfirm: () => async () => true }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success: () => "", error: () => "", info: () => "" }) }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import { WhatsAppPanel, type WhatsAppTabConfig } from "@/components/configuracion/panels/whatsapp-panel";
import { MyWhatsAppPanel } from "@/components/configuracion/panels/my-whatsapp-panel";
import { WhatsAppGuide } from "@/components/configuracion/panels/whatsapp-guide";
import {
  WA_GUIDE_FORBIDDEN,
  WA_GUIDE_TITLE,
  whatsappGuide,
  whatsappGuideText,
} from "@/components/configuracion/panels/whatsapp-guide-copy";
import { WA_ACCOUNT_STATUS_LABEL, WA_TEMPLATE_STATUS_LABEL } from "@/lib/whatsapp/copy";
import { WA2_PANEL_COPY, WA_U1_COPY } from "@/components/configuracion/panels/whatsapp-panel-logic";
import type { WaMyPanel, WaPanel } from "@/lib/whatsapp/account-types";
import type { WaAccountView } from "@/lib/whatsapp/types";

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const DIALOG = { mode: "fake" as const, dialogUrl: "http://localhost:3000/api/whatsapp/fake/dialog/signup", origin: "http://localhost:3000" };
const CONFIG: WhatsAppTabConfig = { mode: "fake", dialog: DIALOG, canManage: true };
const ACCOUNT: WaAccountView = {
  id: "acc1",
  mode: "fake",
  status: "ACTIVE",
  setupStep: "DONE",
  displayPhone: "+54 9 11 5555-0000",
  verifiedName: "Consultorio Sur",
  qualityRating: "GREEN",
  messagingLimit: "TIER_1K",
  autoBookingNotice: true,
  autoReminder: true,
  autoReplyText: true,
  paymentIssueAt: null,
  lastErrorCode: null,
  lastErrorAt: null,
  connectedAt: "2026-11-20T13:00:00.000Z",
  templates: [],
  practitionerId: null,
  coexistence: false,
  autoReplyMessage: null,
};
const clinicPanel = (over: Partial<WaPanel> = {}): WaPanel => ({
  mode: "fake",
  account: null,
  canManage: true,
  canConfigure: true,
  testsLeftToday: 5,
  coexistenceAvailable: false,
  consentDefault: null,
  practitionerAccounts: [],
  ...over,
});
const myPanel = (over: Partial<WaMyPanel> = {}): WaMyPanel => ({
  mode: "fake",
  account: null,
  clinicHasActive: false,
  coexistenceAvailable: false,
  canManage: true,
  testsLeftToday: 5,
  ...over,
});
const renderClinic = (p: WaPanel) => renderToStaticMarkup(<WhatsAppPanel config={CONFIG} initial={p} />);
const renderMine = (p: WaMyPanel) => renderToStaticMarkup(<MyWhatsAppPanel config={{ mode: "fake", dialog: DIALOG }} initial={p} />);

describe("[GA-GO-WAG1] sin cuenta conectada: el instructivo arranca abierto", () => {
  it("consultorio sin cuenta: abierto, con las cinco partes y los pasos numerados", () => {
    const html = renderClinic(clinicPanel());
    const t = text(html);
    expect(html).toContain('data-wa-guide="open"');
    expect(html).toContain('data-wa-guide-variant="clinic"');
    expect(html).toContain('aria-expanded="true"');
    for (const s of ["before", "meta", "after", "patients", "problems"]) expect(html).toContain(`data-wa-guide-section="${s}"`);
    expect(html).toContain("<ol");
    expect(t).toContain(WA_GUIDE_TITLE);
    expect(t).toContain("otra cuenta de Consultorio Online");
    expect(t).toContain(`«${WA_ACCOUNT_STATUS_LABEL.ACTIVE}»`);
    expect(t).toContain(`«${WA_TEMPLATE_STATUS_LABEL.PENDING}»`);
    expect(t).toContain(`«${WA_TEMPLATE_STATUS_LABEL.APPROVED}»`);
    expect(t).toContain(`«${WA_U1_COPY.openManager}»`);
    expect(t).toContain(`«${WA_U1_COPY.testSend}»`);
    expect(t).toContain(`«${WA_U1_COPY.openMeta}»`);
    expect(t).toContain("BAJA");
    // Sin la casilla habilitada, no se promete la coexistencia.
    expect(t).not.toContain(WA2_PANEL_COPY.coexistenceOption);
    expect(t).not.toContain("14 días");
  });

  it("configuración en curso o reconexión: también abierto", () => {
    expect(renderClinic(clinicPanel({ account: { ...ACCOUNT, status: "SETUP", setupStep: "TEMPLATES" } }))).toContain('data-wa-guide="open"');
    expect(renderClinic(clinicPanel({ account: { ...ACCOUNT, status: "REAUTH_REQUIRED" } }))).toContain('data-wa-guide="open"');
  });
});

describe("[GA-GO-WAG2] «Conectado»: plegado, solo el título", () => {
  it("consultorio y propio", () => {
    for (const html of [renderClinic(clinicPanel({ account: ACCOUNT })), renderMine(myPanel({ account: { ...ACCOUNT, practitionerId: "p1" } }))]) {
      expect(html).toContain('data-wa-guide="closed"');
      expect(html).toContain('aria-expanded="false"');
      expect(text(html)).toContain(WA_GUIDE_TITLE);
      expect(html).not.toContain("data-wa-guide-section");
    }
  });
});

describe("[GA-GO-WAG3] variante propia con coexistencia: la casilla, el QR y la app cada 14 días", () => {
  it("«Mi WhatsApp» sin número y con la casilla habilitada", () => {
    const html = renderMine(myPanel({ coexistenceAvailable: true }));
    const t = text(html);
    expect(html).toContain('data-wa-guide-variant="own"');
    expect(html).toContain('data-wa-guide="open"');
    expect(t).toContain(`«${WA2_PANEL_COPY.coexistenceOption}»`);
    expect(t).toContain("código QR");
    expect(t).toContain("al menos una vez cada 14 días");
    expect(t).toContain("Plataforma comercial");
    expect(t).toContain("queda de respaldo");
    // «Mi WhatsApp» no tiene la lista de plantillas ni el botón de WhatsApp Manager: no se nombran.
    expect(t).not.toContain(WA_U1_COPY.openManager);
    expect(t).not.toContain("Plantillas de mensajes");
  });

  it("una cuenta ya en coexistencia también lleva los 14 días, aunque la casilla no se ofrezca", () => {
    const g = whatsappGuideText(whatsappGuide({ variant: "own", coexistence: true }));
    expect(g).toContain("cada 14 días");
    const html = renderToStaticMarkup(<WhatsAppGuide variant="own" connected={false} coexistence />);
    expect(text(html)).toContain("cada 14 días");
  });
});

describe("[GA-GO-WAG4] vocabulario: sin jerga ni separadores de ruta", () => {
  it("las cuatro combinaciones", () => {
    for (const variant of ["clinic", "own"] as const) {
      for (const coexistence of [false, true]) {
        const g = whatsappGuideText(whatsappGuide({ variant, coexistence }));
        for (const re of WA_GUIDE_FORBIDDEN) expect(g, `${variant}/${coexistence}: ${re}`).not.toMatch(re);
        expect(g).not.toMatch(/\bAPI\b|WABA|E\.164|[›→]/);
      }
    }
  });
});

describe("[GA-GO-WAG5] modo off: sin instructivo", () => {
  it("los dos paneles", () => {
    expect(renderClinic(clinicPanel({ mode: "off" }))).not.toContain("data-wa-guide");
    expect(renderMine(myPanel({ mode: "off" }))).not.toContain("data-wa-guide");
  });
});

describe("[GA-GO-WAG6] bundle: el instructivo solo lo importan los dos paneles diferidos", () => {
  it("sin otros importadores en components/, app/ ni lib/", () => {
    const out = execSync('grep -rlE "whatsapp-guide(-copy)?\\"" app components lib hooks || true', { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(out).toEqual([
      "components/configuracion/panels/my-whatsapp-panel.tsx",
      "components/configuracion/panels/whatsapp-guide.tsx",
      "components/configuracion/panels/whatsapp-panel.tsx",
    ]);
    // Sin colores literales (ratchet `design-tokens`): todo por tokens.
    const src = readFileSync("components/configuracion/panels/whatsapp-guide.tsx", "utf8");
    expect(src).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
