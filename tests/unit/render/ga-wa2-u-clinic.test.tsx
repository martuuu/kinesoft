import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-WA2-UC*] GA WA2 · WA2-U-CLINIC (W3a; diseño `wip-20/ga-wa2-design.md` §B «Quién conecta», «Embedded Signup con
 * coexistencia», «Consentimiento por defecto (B2)», D-WA2-4/6/10/13) · Configuración → WhatsApp.
 *
 * Render real sin jsdom (`renderToStaticMarkup`): se mockean solo las server actions (red), el confirm y el toast. Los
 * clicks no se disparan: los flujos son funciones exportadas que el botón llama tal cual (mismo patrón que `[WA-U1]`).
 * La interacción real (popup del simulador con coexistencia, el Titular desconecta) la cubre la E2E de W4 (WA2-E2E).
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
}));
vi.mock("@/lib/whatsapp-actions", () => actions);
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

import { WhatsAppPanel, WA_U1_COPY, type WhatsAppTabConfig } from "@/components/configuracion/panels/whatsapp-panel";
import {
  WA2_PANEL_COPY,
  autoReplyDraftState,
  autoReplyPreviewContext,
  autoReplyPreviewText,
  beginWhatsAppConnect,
  consentDefaultRequest,
  disconnectConfirmOptions,
  disconnectPractitionerAccountFlow,
  disconnectWhatsAppFlow,
  insertAutoReplyVar,
  panelAutoReplyPreview,
  practitionerDisconnectConfirm,
  reconnectCoexistence,
  templatesTone,
  type WaAutoReplyPreview,
} from "@/components/configuracion/panels/whatsapp-panel-logic";
import { AutoReplyForm, WhatsAppAutoReplyEditor } from "@/components/configuracion/panels/whatsapp-auto-reply-editor";
import { WhatsAppConsentDefaultCard } from "@/components/configuracion/panels/whatsapp-consent-default-card";
import { WhatsAppPractitionerAccounts } from "@/components/configuracion/panels/whatsapp-practitioner-accounts";
import { signupStatusText } from "@/components/configuracion/panels/whatsapp-connect-block";
import {
  WA_COEXISTENCE_FINISH,
  fakeDialogHref,
  parseSignupMessage,
  startSignupSession,
  type WaDialogTarget,
} from "@/components/configuracion/panels/whatsapp-signup";
import type { RunStepUpAction } from "@/components/account/step-up-modal";
import {
  WA_AUTO_REPLY_COPY,
  WA_COEXISTENCE_COPY,
  WA_CONSENT_DEFAULT_COPY,
  WA_CONSENT_DEFAULT_DECLARATION,
  WA_COPY,
  WA_PRACTITIONER_ACCOUNT_COPY,
} from "@/lib/whatsapp/copy";
import { WA_CONSENT_DEFAULT_VERSION } from "@/lib/whatsapp/types";
import { AUTO_REPLY_VARS, defaultAutoReply } from "@/lib/whatsapp/auto-reply";
import type { WaConnectStart, WaConsentDefaultView, WaPanel, WaPractitionerAccountRow } from "@/lib/whatsapp/account-types";
import type { WaAccountView } from "@/lib/whatsapp/types";

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const FAKE_TARGET: WaDialogTarget = {
  mode: "fake",
  dialogUrl: "http://localhost:3000/api/whatsapp/fake/dialog/signup",
  origin: "http://localhost:3000",
};
const CONFIG: WhatsAppTabConfig = { mode: "fake", dialog: FAKE_TARGET, canManage: true };
const COEX_FEATURE = "whatsapp_business_app_onboarding";
const START: WaConnectStart = {
  mode: "fake",
  appId: "1234567890",
  configId: "9876543210",
  graphVersion: "v23.0",
  feature: null,
  fakeDialogUrl: FAKE_TARGET.dialogUrl,
  nonce: "n".repeat(32),
};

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
  templates: [{ key: "BOOKING_CREATED", name: "cs_turno_agendado_v1", status: "APPROVED", rejectedReason: null }],
  practitionerId: null,
  coexistence: false,
  autoReplyMessage: null,
};
const CONSENT_OFF: WaConsentDefaultView = { on: false, at: null, version: null, canManage: true };
const CONSENT_ON: WaConsentDefaultView = { on: true, at: "2026-11-24T15:00:00.000Z", version: WA_CONSENT_DEFAULT_VERSION, canManage: true };
const ROW: WaPractitionerAccountRow = {
  accountId: "pacc1",
  practitionerId: "pr1",
  practitionerName: "Lucía Gómez",
  status: "ACTIVE",
  phoneLast4: "6789",
  coexistence: true,
  qualityRating: "YELLOW",
  templatesApproved: 5,
  templatesTotal: 7,
  connectedAt: "2026-11-21T13:00:00.000Z",
};
const PREVIEW: WaAutoReplyPreview = {
  clinicName: "Kine Sur",
  // El mismo número de la cuenta (otro formato): `{telefono}` lo saltea y publica el WhatsApp.
  phone: "011 5555-0000",
  whatsapp: "+54 9 11 4444-1111",
  email: "hola@kinesur.com.ar",
  turneroUrl: "https://app.example/c/kine-sur/booking",
};

const panelOf = (over: Partial<WaPanel> = {}): WaPanel => ({
  mode: "fake",
  account: ACCOUNT,
  canManage: true,
  canConfigure: true,
  testsLeftToday: 5,
  coexistenceAvailable: false,
  consentDefault: CONSENT_OFF,
  practitionerAccounts: [],
  ...over,
});
const render = (p: WaPanel, config: WhatsAppTabConfig = CONFIG, support = false, preview: WaAutoReplyPreview | null = null) =>
  renderToStaticMarkup(<WhatsAppPanel config={config} initial={p} support={support} preview={preview} />);
const passthrough = (async <T,>(fn: () => Promise<T>) => fn()) as unknown as RunStepUpAction;

beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
});

describe("[GA-WA2-UC1] alta con coexistencia: el mensaje de Meta y el simulador", () => {
  it("[GA-WA2-UC1] FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING con solo `waba_id` = FINISH sin número (lo resuelve el server)", () => {
    const coex = (data: Record<string, unknown>, code?: string) =>
      JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: WA_COEXISTENCE_FINISH, version: 4, data, ...(code ? { code } : {}) });
    expect(WA_COEXISTENCE_FINISH).toBe("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING");
    expect(parseSignupMessage(coex({ waba_id: "102030405060", business_id: "1" }, "FAKECODE"))).toEqual({
      event: "FINISH",
      wabaId: "102030405060",
      phoneNumberId: null,
      code: "FAKECODE",
    });
    // Si Meta (o el simulador con «incluir número») lo manda, viaja.
    expect(parseSignupMessage(coex({ waba_id: "102030405060", phone_number_id: "908070605040" }))).toMatchObject({ phoneNumberId: "908070605040" });
    // Un número con otro formato no se manda (el server no lo aceptaría): se resuelve como si no viniera.
    expect(parseSignupMessage(coex({ waba_id: "102030405060", phone_number_id: "x'" }))).toMatchObject({ event: "FINISH", phoneNumberId: null });
    // Sin WABA válido no hay qué conectar.
    expect(parseSignupMessage(coex({ waba_id: "nope" }))).toEqual({ event: "NO_PHONE" });
    // El FINISH de siempre sigue exigiendo el número (FINISH_ONLY_WABA también).
    expect(parseSignupMessage(JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "102030405060" } }))).toEqual({ event: "NO_PHONE" });
    expect(parseSignupMessage(JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH_ONLY_WABA", data: { waba_id: "102030405060" } }))).toEqual({ event: "NO_PHONE" });
  });

  it("[GA-WA2-UC1] el popup del simulador lleva `feature` con coexistencia (y nada sin ella)", () => {
    expect(fakeDialogHref({ ...START, feature: COEX_FEATURE })).toBe(
      `${FAKE_TARGET.dialogUrl}?app_id=1234567890&config_id=9876543210&feature=${COEX_FEATURE}`
    );
    expect(fakeDialogHref(START)).toBe(`${FAKE_TARGET.dialogUrl}?app_id=1234567890&config_id=9876543210`);
  });
});

describe("[GA-WA2-UC2] el complete repite target y coexistencia (la cookie del alta los exige)", () => {
  function channel() {
    let fn: ((e: { origin: string; data: unknown }) => void) | null = null;
    return {
      listen: (f: (e: { origin: string; data: unknown }) => void) => ((fn = f), () => (fn = null)),
      post: (origin: string, data: unknown) => fn?.({ origin, data }),
    };
  }

  it("[GA-WA2-UC2] coexistencia sin número: complete con target, coexistence y `phoneNumberId: null`", () => {
    const ch = channel();
    const complete = vi.fn(async () => ({ ok: true as const, data: { status: "ACTIVE" as const, setupStep: "DONE" as const, done: true, errorCode: null } }));
    startSignupSession({
      start: START,
      target: FAKE_TARGET,
      connect: { target: "clinic", coexistence: true },
      listen: ch.listen,
      complete,
      onResult: () => {},
      networkError: "red",
    });
    ch.post(FAKE_TARGET.origin, JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: WA_COEXISTENCE_FINISH, data: { waba_id: "102030405060" }, code: "C" }));
    expect(complete).toHaveBeenCalledWith({ code: "C", wabaId: "102030405060", phoneNumberId: null, nonce: START.nonce, target: "clinic", coexistence: true });
  });

  it("[GA-WA2-UC2] «Conectar» manda `{ target, coexistence }` a startWhatsAppConnect dentro del step-up; sin input = consultorio sin coexistencia", async () => {
    actions.startWhatsAppConnect.mockResolvedValue({ ok: true, data: START });
    const runStepUp = vi.fn(passthrough) as unknown as RunStepUpAction;
    await beginWhatsAppConnect({ runStepUp, start: actions.startWhatsAppConnect, input: { target: "clinic", coexistence: true } });
    expect(actions.startWhatsAppConnect).toHaveBeenLastCalledWith({ target: "clinic", coexistence: true });
    await beginWhatsAppConnect({ runStepUp, start: actions.startWhatsAppConnect });
    expect(actions.startWhatsAppConnect).toHaveBeenLastCalledWith({ target: "clinic", coexistence: false });
    expect(runStepUp).toHaveBeenCalledTimes(2);
  });

  it("[GA-WA2-UC2] volver a conectar repite la coexistencia solo si la cuenta la tenía y sigue habilitada", () => {
    expect(reconnectCoexistence({ coexistence: true }, true)).toBe(true);
    expect(reconnectCoexistence({ coexistence: true }, false)).toBe(false);
    expect(reconnectCoexistence({ coexistence: false }, true)).toBe(false);
    expect(reconnectCoexistence(null, true)).toBe(false);
  });

  it("[GA-WA2-UC2] la línea de estado del alta sigue diciendo lo de siempre", () => {
    expect(signupStatusText({ kind: "starting" }, null)).toBe(WA_U1_COPY.starting);
    expect(signupStatusText({ kind: "idle" }, "listo")).toBe("listo");
    expect(signupStatusText({ kind: "idle" }, null)).toBe("");
  });
});

describe("[GA-WA2-UC3] la opción de coexistencia en «Conectar»", () => {
  it("[GA-WA2-UC3] con `coexistenceAvailable`: la casilla con su explicación a la vista (sigue en la app, respuesta apagada, sin historial)", () => {
    const html = render(panelOf({ account: null, coexistenceAvailable: true }));
    const t = text(html);
    expect(html).toContain('data-wa-coexistence-option="off"');
    expect(html).toContain('type="checkbox"');
    expect(t).toContain("Usar el número que ya tengo en la app WhatsApp Business");
    expect(t).toContain(WA2_PANEL_COPY.coexistenceHint);
    expect(t).toContain(WA_COEXISTENCE_COPY.autoReplyOffNote);
    expect(t).toContain("No se copian tus contactos ni tus conversaciones anteriores.");
    // La explicación está atada a la casilla (aria-describedby), no plegada.
    expect(html).not.toContain("<details");
    const cb = /<input id="([^"]+)" type="checkbox"[^>]*aria-describedby="([^"]+)"/.exec(html);
    expect(cb).not.toBeNull();
    expect(html).toContain(`id="${cb![2]}"`);
    expect(t).toContain(WA_U1_COPY.connect);
  });

  it("[GA-WA2-UC3] sin `coexistenceAvailable` (o sin ser Titular) no hay casilla", () => {
    expect(render(panelOf({ account: null }))).not.toContain("data-wa-coexistence-option");
    expect(render(panelOf({ account: null, coexistenceAvailable: undefined }))).not.toContain("data-wa-coexistence-option");
    const notOwner = render(panelOf({ account: null, coexistenceAvailable: true, canManage: false }), { ...CONFIG, canManage: false });
    expect(notOwner).not.toContain("data-wa-coexistence-option");
    expect(text(notOwner)).toContain(WA_U1_COPY.ownerOnly);
  });

  it("[GA-WA2-UC3] cuenta conectada en coexistencia: «También en la app» y la nota de cómo sigue", () => {
    const html = render(panelOf({ account: { ...ACCOUNT, coexistence: true } }));
    expect(text(html)).toContain(WA_COEXISTENCE_COPY.badge);
    expect(html).toContain("data-wa-coexistence");
    expect(text(render(panelOf()))).not.toContain(WA_COEXISTENCE_COPY.badge);
  });
});

describe("[GA-WA2-UC4] desconectar en coexistencia: cómo cortarlo también en la app", () => {
  it("[GA-WA2-UC4] el aviso suma la nota (sin «›»: «entrá a Configuración, después a Cuenta…»)", () => {
    const plain = disconnectConfirmOptions({ title: "t", message: WA_COPY.disconnectConfirm });
    expect(plain).toEqual({ title: "t", message: WA_COPY.disconnectConfirm, confirmLabel: WA_COPY.disconnect, tone: "danger" });
    const coex = disconnectConfirmOptions({ title: "t", message: WA_COPY.disconnectConfirm, coexistence: true });
    expect(coex.message).toBe(`${WA_COPY.disconnectConfirm} ${WA_COEXISTENCE_COPY.disconnectNote}`);
    expect(coex.message).not.toContain("›");
  });

  it("[GA-WA2-UC4] el flujo del consultorio usa ese aviso", async () => {
    const seen: { message?: string }[] = [];
    await disconnectWhatsAppFlow({ confirm: async (o) => (seen.push(o), false), runStepUp: passthrough, disconnect: actions.disconnectWhatsApp, coexistence: true });
    expect(seen[0].message).toContain(WA_COEXISTENCE_COPY.disconnectNote);
    expect(actions.disconnectWhatsApp).not.toHaveBeenCalled();
  });
});

describe("[GA-WA2-UC5] respuesta automática: lógica del editor", () => {
  it("[GA-WA2-UC5] borrador: conteo en code points, tope 600, variable desconocida con la lista, vacío = texto de siempre", () => {
    const ok = autoReplyDraftState("Hola {consultorio} 👋", null);
    expect(ok.count).toBe(20);
    expect(ok.error).toBeNull();
    expect(ok.value).toBe("Hola {consultorio} 👋");
    expect(ok.dirty).toBe(true);
    expect(ok.canSave).toBe(true);

    const long = autoReplyDraftState("a".repeat(601), null);
    expect(long.over).toBe(true);
    expect(long.error).toBe(WA_AUTO_REPLY_COPY.errors.too_long);
    expect(long.canSave).toBe(false);

    const bad = autoReplyDraftState("Hola {profesional}", null);
    expect(bad.error).toBe(WA_AUTO_REPLY_COPY.errors.unknown_var(["profesional"]));
    expect(bad.canSave).toBe(false);

    const empty = autoReplyDraftState("   ", "Texto viejo");
    expect(empty.value).toBeNull();
    expect(empty.dirty).toBe(true);
    expect(empty.canSave).toBe(true);
    // Un espacio o un \r\n de más no es un cambio.
    expect(autoReplyDraftState("Hola\r\nchau  ", "Hola\nchau").dirty).toBe(false);
    expect(autoReplyDraftState("", null).canSave).toBe(false);
  });

  it("[GA-WA2-UC5] insertar una variable donde está el cursor (o sobre la selección), con espacio si hace falta", () => {
    expect(insertAutoReplyVar("Escribinos", 10, 10, "telefono")).toEqual({ text: "Escribinos {telefono}", caret: 21 });
    expect(insertAutoReplyVar("Hola . Chau", 5, 5, "consultorio")).toEqual({ text: "Hola {consultorio}. Chau", caret: 18 });
    expect(insertAutoReplyVar("Mail: XXX.", 6, 9, "email")).toEqual({ text: "Mail: {email}.", caret: 13 });
    expect(insertAutoReplyVar("", 0, 0, "turnero")).toEqual({ text: "{turnero}", caret: 9 });
    // Cursor fuera de rango (textarea recién montado): al final.
    expect(insertAutoReplyVar("Hola", 99, 99, "email").text).toBe("Hola {email}");
  });

  it("[GA-WA2-UC5] vista previa con los datos del consultorio; `{telefono}` nunca es el número de la cuenta", () => {
    const ctx = autoReplyPreviewContext(PREVIEW, ACCOUNT);
    expect(ctx).toEqual({
      clinicName: "Kine Sur",
      phone: "+54 9 11 4444-1111",
      email: "hola@kinesur.com.ar",
      turneroUrl: "https://app.example/c/kine-sur/booking",
      coexistence: false,
    });
    expect(autoReplyPreviewText("Escribinos: {telefono} · {email}. Turnos: {turnero}", ctx)).toBe(
      "Escribinos: +54 9 11 4444-1111 · hola@kinesur.com.ar. Turnos: https://app.example/c/kine-sur/booking"
    );
    // Vacío o inválido: el texto de siempre (lo que sale hoy).
    expect(autoReplyPreviewText("", ctx)).toBe(defaultAutoReply(ctx));
    expect(autoReplyPreviewText("{profesional}", ctx)).toBe(defaultAutoReply(ctx));
    // Sin datos del consultorio: el nombre verificado y sin contacto.
    expect(autoReplyPreviewContext(null, { ...ACCOUNT, coexistence: true })).toMatchObject({ clinicName: "Consultorio Sur", phone: null, coexistence: true });
    expect(panelAutoReplyPreview({ autoReplyPreview: PREVIEW })).toBe(PREVIEW);
    expect(panelAutoReplyPreview(panelOf())).toBeNull();
  });
});

describe("[GA-WA2-UC6] respuesta automática: la tarjeta y el formulario", () => {
  it("[GA-WA2-UC6] la tarjeta muestra lo que recibe hoy el paciente, «Texto de siempre» y «Editar respuesta»", () => {
    const html = render(panelOf({ autoReplyPreview: PREVIEW } as Partial<WaPanel>));
    const t = text(html);
    expect(html).toContain('data-wa-auto-reply="default"');
    expect(t).toContain(WA_AUTO_REPLY_COPY.label);
    expect(t).toContain(WA2_PANEL_COPY.autoReplyDefault);
    expect(t).toContain(WA_AUTO_REPLY_COPY.preview);
    expect(t).toContain(defaultAutoReply(autoReplyPreviewContext(PREVIEW, ACCOUNT)));
    expect(t).toContain(WA2_PANEL_COPY.autoReplyEdit);
    expect(t).not.toContain(WA2_PANEL_COPY.autoReplyNoClinicData);
  });

  it("[GA-WA2-UC6] texto propio, switch apagado y sin permiso de configurar", () => {
    const own = renderToStaticMarkup(
      <WhatsAppAutoReplyEditor account={{ ...ACCOUNT, autoReplyMessage: "Hola de {consultorio}", autoReplyText: false }} preview={PREVIEW} />
    );
    expect(own).toContain('data-wa-auto-reply="custom"');
    expect(text(own)).toContain("Hola de Kine Sur");
    expect(text(own)).toContain(WA2_PANEL_COPY.autoReplyCustom);
    expect(text(own)).toContain(WA2_PANEL_COPY.autoReplySwitchOff);
    const ro = renderToStaticMarkup(<WhatsAppAutoReplyEditor account={ACCOUNT} preview={null} disabled />);
    expect(text(ro)).not.toContain(WA2_PANEL_COPY.autoReplyEdit);
    expect(text(ro)).toContain(WA2_PANEL_COPY.autoReplyNoClinicData);
  });

  it("[GA-WA2-UC6] el formulario del Drawer: textarea rotulado, un botón por variable, contador, vista previa y «Volver al texto de siempre»", () => {
    const html = renderToStaticMarkup(
      <AutoReplyForm saved="Hola de {consultorio}" account={ACCOUNT} preview={PREVIEW} onClose={() => {}} onSaved={() => {}} />
    );
    const t = text(html);
    const label = /<label for="([^"]+)" class="k-label">Texto de la respuesta<\/label>/.exec(html);
    expect(label).not.toBeNull();
    expect(html).toMatch(new RegExp(`<textarea id="${label![1]}"`));
    for (const v of AUTO_REPLY_VARS) {
      expect(html).toContain(`data-wa-var="${v}"`);
      expect(html).toContain(`aria-label="${WA2_PANEL_COPY.autoReplyInsert(v).replace(/"/g, "&quot;")}"`);
      expect(t).toContain(WA_AUTO_REPLY_COPY.vars[v]);
    }
    expect(t).toContain(WA2_PANEL_COPY.autoReplyCount(21));
    expect(t).toContain("Hola de Kine Sur");
    expect(t).toContain(WA2_PANEL_COPY.autoReplyRestore);
    // Sin cambios, «Guardar» no se puede tocar.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  });
});

describe("[GA-WA2-UC7] «Avisos por WhatsApp activados por defecto» (D-WA2-10)", () => {
  it("[GA-WA2-UC7] apagado: la declaración literal a la vista, la casilla y «Activar por defecto» deshabilitado hasta aceptar", () => {
    const html = renderToStaticMarkup(<WhatsAppConsentDefaultCard initial={CONSENT_OFF} />);
    const t = text(html);
    expect(html).toContain('data-wa-consent-default="off"');
    expect(t).toContain(WA_CONSENT_DEFAULT_COPY.title);
    expect(t).toContain(WA_CONSENT_DEFAULT_COPY.body);
    expect(t).toContain(WA_CONSENT_DEFAULT_DECLARATION);
    expect(html).toContain(`data-wa-consent-declaration="${WA_CONSENT_DEFAULT_VERSION}"`);
    expect(html).not.toContain("<details");
    expect(t).toContain(WA_CONSENT_DEFAULT_COPY.acceptLabel);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Activar por defecto<\/button>/);
  });

  it("[GA-WA2-UC7] prendido: desde cuándo y «Desactivar»", () => {
    const t = text(renderToStaticMarkup(<WhatsAppConsentDefaultCard initial={CONSENT_ON} />));
    expect(t).toContain("Activado el 24 de nov de 2026.");
    expect(t).toContain(WA_CONSENT_DEFAULT_COPY.turnOff);
    expect(t).not.toContain(WA_CONSENT_DEFAULT_COPY.turnOn);
  });

  it("[GA-WA2-UC7] prender exige la casilla (y viaja `accept: true`); apagar no pide nada", () => {
    expect(consentDefaultRequest(true, false)).toEqual({ ok: false, error: WA_CONSENT_DEFAULT_COPY.acceptRequired });
    expect(consentDefaultRequest(true, true)).toEqual({ ok: true, input: { on: true, accept: true } });
    expect(consentDefaultRequest(false, false)).toEqual({ ok: true, input: { on: false } });
  });

  it("[GA-WA2-UC7] en el panel: solo con `consentDefault.canManage` y fuera de soporte", () => {
    expect(render(panelOf())).toContain("data-wa-consent-default");
    expect(render(panelOf({ account: null }))).toContain("data-wa-consent-default");
    expect(render(panelOf({ consentDefault: { ...CONSENT_OFF, canManage: false } }))).not.toContain("data-wa-consent-default");
    expect(render(panelOf({ consentDefault: null }))).not.toContain("data-wa-consent-default");
    expect(render(panelOf(), CONFIG, true)).not.toContain("data-wa-consent-default");
    expect(render(panelOf({ mode: "off" }))).not.toContain("data-wa-consent-default");
  });
});

describe("[GA-WA2-UC8] «Números de los profesionales» (D-WA2-4)", () => {
  it("[GA-WA2-UC8] cada fila: nombre, •••• últimos 4, estado, plantillas n/7, coexistencia, calidad y «Desconectar»", () => {
    const html = renderToStaticMarkup(<WhatsAppPractitionerAccounts rows={[ROW]} onChanged={async () => {}} />);
    const t = text(html);
    expect(t).toContain(WA_PRACTITIONER_ACCOUNT_COPY.clinicListTitle);
    expect(html).toContain('data-wa-practitioner-account="pacc1"');
    expect(t).toContain("Lucía Gómez");
    expect(t).toContain("•••• 6789");
    expect(t).toContain("Conectado");
    expect(t).toContain("Plantillas 5/7");
    expect(t).toContain(WA_COEXISTENCE_COPY.badge);
    expect(t).toContain("Calidad: Media");
    expect(html).toContain(`aria-label="${WA_PRACTITIONER_ACCOUNT_COPY.ownerDisconnect}: Lucía Gómez"`);
    expect(templatesTone(ROW)).toBe("soft");
    expect(templatesTone({ templatesApproved: 7, templatesTotal: 7 })).toBe("lime");
    expect(WA2_PANEL_COPY.phoneMasked(null)).toBe("Sin número");
  });

  it("[GA-WA2-UC8] vacía: «Ningún profesional conectó su número»; solo la ve el Titular", () => {
    expect(text(render(panelOf()))).toContain(WA_PRACTITIONER_ACCOUNT_COPY.clinicListEmpty);
    expect(render(panelOf({ practitionerAccounts: [ROW] }))).toContain('data-wa-practitioner-accounts="1"');
    expect(render(panelOf({ canManage: false }), { ...CONFIG, canManage: false })).not.toContain("data-wa-practitioner-accounts");
    expect(render(panelOf(), CONFIG, true)).not.toContain("data-wa-practitioner-accounts");
  });

  it("[GA-WA2-UC8] «Desconectar»: useConfirm con el nombre (y la nota de coexistencia), después la action por `accountId` con step-up", async () => {
    const opts = practitionerDisconnectConfirm(ROW);
    expect(opts.title).toBe("¿Desconectar el número de Lucía Gómez?");
    expect(opts.message).toBe(`${WA_PRACTITIONER_ACCOUNT_COPY.ownerDisconnectConfirm} ${WA_COEXISTENCE_COPY.disconnectNote}`);
    expect(opts.tone).toBe("danger");

    const no = await disconnectPractitionerAccountFlow({ row: ROW, confirm: async () => false, runStepUp: passthrough, disconnect: actions.disconnectWhatsApp });
    expect(no).toBeNull();
    expect(actions.disconnectWhatsApp).not.toHaveBeenCalled();

    actions.disconnectWhatsApp.mockResolvedValue({ ok: true, data: { cancelledMessages: 1 } });
    const runStepUp = vi.fn(passthrough) as unknown as RunStepUpAction;
    const yes = await disconnectPractitionerAccountFlow({ row: ROW, confirm: async () => true, runStepUp, disconnect: actions.disconnectWhatsApp });
    expect(yes).toEqual({ ok: true, data: { cancelledMessages: 1 } });
    expect(actions.disconnectWhatsApp).toHaveBeenCalledWith({ accountId: "pacc1" });
    expect(runStepUp).toHaveBeenCalledTimes(1);
    expect(WA2_PANEL_COPY.practitionerDisconnected("Lucía Gómez", 1)).toBe("Desconectamos el número de Lucía Gómez y cancelamos 1 mensaje en cola");
  });
});

describe("[GA-WA2-UC9] la prueba usa PhoneInput (adopción #21 de TEL)", () => {
  it("[GA-WA2-UC9] celular en modo `mobile` con el adorno +54; nada de `<input type=\"tel\">` suelto", () => {
    const html = render(panelOf());
    expect(html).toContain("data-phone-prefix");
    expect(html.match(/type="tel"/g)).toHaveLength(1);
    expect(text(html)).toContain("Te quedan 5 pruebas por hoy.");
  });
});
