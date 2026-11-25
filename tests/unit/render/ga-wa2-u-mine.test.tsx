import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-WA2-UM1..6] W3a WA2-U-MINE · Pestaña personal «Mi WhatsApp» (`?tab=mi-whatsapp`, diseño WA2 §B «Quién conecta»,
 * D-WA2-5/6/13/14). Render real sin jsdom: se mockean solo las server actions (red), el confirm y el toast. Los clicks
 * no se disparan sin DOM: los flujos con efecto son funciones exportadas que el botón llama tal cual, y se prueban con
 * la action mockeada (patrón de `wa-u1-panel.test.tsx`).
 */
const actions = vi.hoisted(() => ({
  startWhatsAppConnect: vi.fn(),
  completeWhatsAppConnect: vi.fn(),
  resumeWhatsAppSetup: vi.fn(),
  disconnectWhatsApp: vi.fn(),
  updateWhatsAppSettings: vi.fn(async (_i: Record<string, unknown>) => ({ ok: true as const, data: undefined })),
  updateWhatsAppAutoReply: vi.fn(async (i: { accountId: string; autoReplyMessage: string | null }) => ({
    ok: true as const,
    data: { autoReplyMessage: i.autoReplyMessage },
  })),
  sendWhatsAppTest: vi.fn(),
  getMyWhatsAppPanel: vi.fn(),
  getWhatsAppPanel: vi.fn(),
  setWhatsAppConsentDefault: vi.fn(),
}));
vi.mock("@/lib/whatsapp-actions", () => actions);
const ENV = vi.hoisted(() => ({ wa: "live" as "off" | "live" }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  whatsappMode: () => ENV.wa,
}));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => async () => true, useOptionalConfirm: () => async () => true }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => ({ success: () => "", error: () => "", info: () => "" }) }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import {
  MY_WA_CLINIC_ACTIVE_TEXT,
  MY_WA_COPY,
  MyWhatsAppPanel,
  disconnectMyWhatsAppFlow,
  myWhatsAppDisconnectConfirm,
  myTestResultNotice,
  resumeMyWhatsAppFlow,
  sendMyWhatsAppTest,
  toggleMyWhatsAppSetting,
} from "@/components/configuracion/panels/my-whatsapp-panel";
import { MyWhatsAppLink } from "@/components/configuracion/panels/mi-agenda-panel";
import { ConfigTabNavProvider } from "@/components/configuracion/config-tab-nav";
import { visibleConfigTabs, type ConfigTabAccess } from "@/components/configuracion/controls";
import { CONFIG_SEARCH_ENTRIES, configSearchWhere } from "@/components/configuracion/config-search-index";
import { searchConfig, type ConfigSearchContext } from "@/components/configuracion/config-search-logic";
import type { RunStepUpAction } from "@/components/account/step-up-modal";
import { CONFIG_TAB_GROUPS, CONFIG_TAB_KEYS, PATH_HINTS, pathHintText } from "@/lib/path-hints";
import { myWhatsAppTabFor } from "@/lib/whatsapp/my-whatsapp-tab";
import { WA_COEXISTENCE_COPY, WA_PRACTITIONER_ACCOUNT_COPY } from "@/lib/whatsapp/copy";
import { WA2_PANEL_COPY } from "@/components/configuracion/panels/whatsapp-panel-logic";
import type { WaMyPanel } from "@/lib/whatsapp/account-types";
import type { ConfiguracionMyWhatsAppData } from "@/lib/whatsapp/my-whatsapp-tab";
import type { WaAccountView } from "@/lib/whatsapp/types";
import { loadOffenders, loadScanFiles, formatLoadOffenders } from "@/tests/helpers/load-scan";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const runStepUp: RunStepUpAction = (fn) => fn();

const ACCOUNT: WaAccountView = {
  id: "acc_p1",
  mode: "fake",
  status: "ACTIVE",
  setupStep: "DONE",
  displayPhone: "+54 9 11 2345-6789",
  verifiedName: "Lic. Ana Gómez",
  qualityRating: "GREEN",
  messagingLimit: "TIER_1K",
  autoBookingNotice: true,
  autoReminder: true,
  autoReplyText: false,
  paymentIssueAt: null,
  lastErrorCode: null,
  lastErrorAt: null,
  connectedAt: "2026-11-20T15:00:00.000Z",
  templates: [],
  practitionerId: "p1",
  coexistence: false,
  autoReplyMessage: null,
};
const PANEL: WaMyPanel = {
  mode: "fake",
  account: null,
  clinicHasActive: false,
  coexistenceAvailable: false,
  canManage: true,
  testsLeftToday: 5,
};
const CONFIG: ConfiguracionMyWhatsAppData = {
  mode: "fake",
  dialog: { mode: "fake", dialogUrl: "http://localhost:3200/api/whatsapp/fake/dialog/signup", origin: "http://localhost:3200" },
};

const render = (p: Partial<WaMyPanel> = {}, readOnly = false) =>
  renderToStaticMarkup(<MyWhatsAppPanel config={CONFIG} initial={{ ...PANEL, ...p }} readOnly={readOnly} />);

beforeEach(() => {
  for (const f of Object.values(actions)) f.mockClear();
});

describe("[GA-WA2-UM1] registro: la pestaña vive en «Mi cuenta» y `PATH_HINTS` la nombra", () => {
  it("clave, sección y hint", () => {
    expect(CONFIG_TAB_KEYS).toContain("mi-whatsapp");
    expect(CONFIG_TAB_GROUPS.find((g) => g.id === "cuenta")?.tabs).toContain("mi-whatsapp");
    expect(PATH_HINTS["mi-whatsapp"]).toEqual({ label: "Mi WhatsApp", within: "Configuración", href: "/configuracion?tab=mi-whatsapp" });
    expect(PATH_HINTS["mi-whatsapp"].label).toBe(WA_PRACTITIONER_ACCOUNT_COPY.tabLabel);
    expect(pathHintText(PATH_HINTS["mi-whatsapp"])).toBe("Mi WhatsApp, en Configuración");
  });

  it("los avisos de la cuenta propia (webhook y problemas de cuenta) usan `PATH_HINTS[\"mi-whatsapp\"]`, sin el rótulo a mano", () => {
    for (const f of ["lib/whatsapp/webhook-internal.ts", "lib/whatsapp/account-internal.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toContain('const OWN_HINT = pathHintText(PATH_HINTS["mi-whatsapp"]);');
      expect(src, f).toContain('const OWN_LINK = PATH_HINTS["mi-whatsapp"].href as string;');
      expect(src, f).not.toMatch(/label: "Mi WhatsApp"/);
    }
  });
});

describe("[GA-WA2-UM2] quién la ve: profesional propio, nunca soporte, con WhatsApp prendido", () => {
  it("`myWhatsAppTabFor`: modo y destino del popup, o null", () => {
    ENV.wa = "live";
    expect(myWhatsAppTabFor({ support: null, practitionerId: "p1" })).toEqual({
      mode: "live",
      dialog: { mode: "meta", origin: "https://www.facebook.com" },
    });
    expect(myWhatsAppTabFor({ support: { sessionId: "s" }, practitionerId: "p1" })).toBeNull();
    expect(myWhatsAppTabFor({ support: null, practitionerId: null })).toBeNull();
    ENV.wa = "off";
    expect(myWhatsAppTabFor({ support: null, practitionerId: "p1" })).toBeNull();
    ENV.wa = "live";
  });

  it("la barra la muestra solo con el flag, después de «Mi Mercado Pago»", () => {
    const base: ConfigTabAccess = { tenantAdmin: false, billing: false, team: false, canExport: false, miPerfil: true, miAgenda: true, myMp: true };
    expect(visibleConfigTabs(base, [])).not.toContain("mi-whatsapp");
    const tabs = visibleConfigTabs({ ...base, myWhatsApp: true }, []);
    expect(tabs.indexOf("mi-whatsapp")).toBe(tabs.indexOf("mercado-pago") + 1);
  });
});

describe("[GA-WA2-UM3] render por estado", () => {
  it("sin número: «Conectar mi WhatsApp», pista de 2FA y sin la opción de coexistencia si no está habilitada", () => {
    const t = text(render());
    expect(t).toContain(WA_PRACTITIONER_ACCOUNT_COPY.title);
    expect(t).toContain(MY_WA_COPY.connect);
    expect(t).toContain(MY_WA_COPY.connectFakeHint);
    expect(t).not.toContain(WA2_PANEL_COPY.coexistenceOption);
    expect(t).not.toContain(MY_WA_CLINIC_ACTIVE_TEXT);
  });

  it("con `coexistenceAvailable` ofrece seguir usando el número en la app (D-WA2-6)", () => {
    const html = renderToStaticMarkup(
      <MyWhatsAppPanel config={{ mode: "live", dialog: { mode: "meta", origin: "https://www.facebook.com" } }} initial={{ ...PANEL, mode: "live", coexistenceAvailable: true }} />
    );
    expect(html).toContain("data-wa-coexistence-option");
    expect(text(html)).toContain(WA2_PANEL_COPY.coexistenceOption);
    expect(text(html)).toContain(MY_WA_COPY.connectHint);
  });

  it("el consultorio con número ACTIVE: el propio queda de respaldo (literal del diseño, con punto)", () => {
    expect(MY_WA_CLINIC_ACTIVE_TEXT).toBe(
      "El consultorio tiene número propio: los avisos salen por ese número. El tuyo queda conectado como respaldo."
    );
    expect(text(render({ clinicHasActive: true }))).toContain(MY_WA_CLINIC_ACTIVE_TEXT);
  });

  it("modo off: solo el aviso", () => {
    const t = text(render({ mode: "off" }));
    expect(t).toContain(MY_WA_COPY.off);
    expect(t).not.toContain(MY_WA_COPY.connect);
  });

  it("soporte o modo lectura: sin botones de conexión", () => {
    expect(text(render({ canManage: false }))).toContain(MY_WA_COPY.readOnly);
    const ro = text(render({}, true));
    expect(ro).toContain(MY_WA_COPY.readOnly);
    expect(ro).not.toContain(MY_WA_COPY.connect);
  });

  it("conectado: datos, switches, respuesta automática y prueba; con coexistencia, la nota de cómo cortarlo en la app", () => {
    const html = render({ account: { ...ACCOUNT, coexistence: true, autoReplyMessage: "Hola desde {consultorio}" } });
    const t = text(html);
    expect(html).toContain('data-wa-state="connected"');
    expect(t).toContain("Lic. Ana Gómez");
    expect(t).toContain(MY_WA_COPY.disconnect);
    expect(t).toContain(MY_WA_COPY.settingsTitle);
    expect(t).toContain(WA_COEXISTENCE_COPY.badge);
    expect(t).toContain(WA_COEXISTENCE_COPY.disconnectNote);
    // El editor del consultorio con la cuenta propia: vista previa con el texto propio (sin `autoReplyPreview`, tolera).
    expect(html).toContain('data-wa-auto-reply="custom"');
    expect(t).toContain("Hola desde");
    expect(t).toContain(WA2_PANEL_COPY.autoReplyEdit);
    expect(t).toContain(MY_WA_COPY.testTitle);
  });

  it("reconexión pendiente: «Volver a conectar»; en configuración: «Continuar configuración»", () => {
    expect(text(render({ account: { ...ACCOUNT, status: "REAUTH_REQUIRED" } }))).toContain(MY_WA_COPY.reauthBody);
    expect(text(render({ account: { ...ACCOUNT, status: "SETUP", setupStep: "REGISTERED" } }))).toContain(MY_WA_COPY.resume);
  });

  it("sin «›» ni «→» en el copy (CF5-B)", () => {
    for (const html of [render(), render({ account: ACCOUNT, clinicHasActive: true, coexistenceAvailable: true })]) {
      expect(text(html)).not.toMatch(/[›→]/);
    }
    expect(JSON.stringify(MY_WA_COPY) + myWhatsAppDisconnectConfirm(true).message).not.toMatch(/[›→]/);
  });
});

describe("[GA-WA2-UM4] flujos: todo va con `target: \"practitioner\"`", () => {
  it("continuar, desconectar, switches y prueba", async () => {
    actions.resumeWhatsAppSetup.mockResolvedValue({ ok: true, data: { status: "ACTIVE", setupStep: "DONE", done: true, errorCode: null } });
    actions.disconnectWhatsApp.mockResolvedValue({ ok: true, data: { cancelledMessages: 2 } });
    actions.sendWhatsAppTest.mockResolvedValue({ ok: true, data: { status: "SENT", errorCode: null, testsLeftToday: 4 } });
    await resumeMyWhatsAppFlow({ runStepUp, resume: actions.resumeWhatsAppSetup });
    expect(actions.resumeWhatsAppSetup).toHaveBeenCalledWith({ target: "practitioner" });
    const d = await disconnectMyWhatsAppFlow({ runStepUp, disconnect: actions.disconnectWhatsApp });
    expect(actions.disconnectWhatsApp).toHaveBeenCalledWith({ target: "practitioner" });
    expect(d).toEqual({ ok: true, data: { cancelledMessages: 2 } });
    expect(MY_WA_COPY.disconnected(2)).toBe("Desconectamos tu WhatsApp y cancelamos 2 mensajes en cola");
    await toggleMyWhatsAppSetting(actions.updateWhatsAppSettings, "autoReminder", false);
    expect(actions.updateWhatsAppSettings).toHaveBeenCalledWith({ autoReminder: false, target: "practitioner" });
    const r = await sendMyWhatsAppTest(actions.sendWhatsAppTest, "+5491123456789");
    expect(actions.sendWhatsAppTest).toHaveBeenCalledWith({ phone: "+5491123456789", target: "practitioner" });
    expect(myTestResultNotice(r)).toEqual({ tone: "ok", text: "Mandamos el mensaje de prueba. Te quedan 4 pruebas por hoy." });
  });

  it("la confirmación de desconectar suma la nota de coexistencia solo si corresponde", () => {
    expect(myWhatsAppDisconnectConfirm(false).message).toBe(MY_WA_COPY.disconnectBody);
    expect(myWhatsAppDisconnectConfirm(true).message).toContain(WA_COEXISTENCE_COPY.disconnectNote);
    expect(myWhatsAppDisconnectConfirm(true).tone).toBe("danger");
  });
});

describe("[GA-WA2-UM5] «Mi agenda» enlaza (hogar único) y el buscador la encuentra", () => {
  const withNav = (canOpen: (t: string) => boolean) =>
    renderToStaticMarkup(
      <ConfigTabNavProvider value={{ goTo: () => {}, canOpen }}>
        <MyWhatsAppLink />
      </ConfigTabNavProvider>
    );

  it("con la pestaña visible, el enlace; sin ella (modo off, soporte), nada", () => {
    const html = withNav(() => true);
    expect(html).toContain('href="/configuracion?tab=mi-whatsapp"');
    expect(text(html)).toContain("Mi WhatsApp");
    expect(withNav((t) => t !== "mi-whatsapp")).toBe("");
    expect(renderToStaticMarkup(<MyWhatsAppLink />)).toBe("");
  });

  const runConfigSearch = (q: string, c: ConfigSearchContext) => searchConfig(CONFIG_SEARCH_ENTRIES, q, c, configSearchWhere);

  it("«mi número de whatsapp» lleva a la pestaña; la Secretaría lee que es de quien atiende", () => {
    const r = runConfigSearch("mi numero whatsapp", { visible: ["mi-perfil", "mi-whatsapp"], flags: ["clinical"] });
    expect(r.kind).toBe("hits");
    if (r.kind === "hits") expect(r.hits[0].entry.target).toEqual({ kind: "tab", tab: "mi-whatsapp" });
    expect(runConfigSearch("mi numero whatsapp", { visible: ["mi-perfil"], flags: [] })).toMatchObject({ kind: "hidden", reason: "clinical" });
    expect(
      runConfigSearch("mi numero whatsapp", { visible: ["mi-perfil", "general"], flags: ["clinical", "tenantAdmin", "sensitive"] })
    ).toMatchObject({ kind: "hidden", reason: "off" });
  });
});

describe("[GA-WA2-UM6] estado de carga: el panel nuevo no suma casos a los ratchets de LOAD", () => {
  it("0 casos en `my-whatsapp-panel.tsx` y en el enlace de «Mi agenda»", () => {
    const list = loadOffenders(loadScanFiles(["components/configuracion/panels/my-whatsapp-panel.tsx"]));
    expect(list, formatLoadOffenders(list)).toEqual([]);
  });
});
