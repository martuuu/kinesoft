/**
 * GA WA2 · W1b [GA-WA2-FAKE] El simulador de Meta con coexistencia (diseño `wip-20/ga-wa2-design.md` §B «Fake y
 * diagnose (B8)», D-WA2-6/7). Símbolos reales: el cliente Graph (`lib/whatsapp/graph.ts`) contra `fakeGraphHandle`; lo
 * único reemplazado es la red (`installFakeGraph`), como en `wa-p3-fake`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  COEXISTENCE_FEATURE,
  FAKE_WA,
  FAKE_WA_APP_URL,
  FAKE_WA_PHONES,
  approveFakeTemplates,
  fakeGraphAppEcho,
  fakeGraphPartnerRemoved,
  fakeGraphSignup,
  fakeGraphWaba,
  installFakeGraph,
  type InstalledFakeGraph,
} from "@/tests/helpers/whatsapp-fake";
import {
  createTemplate,
  debugToken,
  exchangeCode,
  getPhone,
  listPhoneNumbers,
  registerPhone,
  sendTemplate,
  signupDialogTarget,
  subscribeApp,
  templateCreateComponents,
  templateSendComponents,
} from "@/lib/whatsapp/graph";
import { fakeGraphHandle, fakeGraphProvision } from "@/lib/whatsapp/fake-graph";
import { verifyMetaSignature } from "@/lib/whatsapp/crypto";
import { buildTemplateParams, TEMPLATE_SPECS } from "@/lib/whatsapp/templates";

const FAKE = `${FAKE_WA_APP_URL}/api/whatsapp/fake`;

let fake: InstalledFakeGraph;
beforeEach(() => {
  fake = installFakeGraph();
});
afterEach(() => {
  fake.uninstall();
});

type Change = { field: string; value: Record<string, unknown> };
const changeOf = (h: { body: Record<string, unknown> }) => (h.body as { entry: { id: string; changes: Change[] }[] }).entry[0];

async function tokenFor(code: string): Promise<string> {
  const ex = await exchangeCode(code);
  if (!ex.ok) throw new Error("canje falló");
  return ex.data.accessToken;
}

/** Recorre el popup (GET + POST) y devuelve el mensaje del `postMessage`. */
async function popup(o: { feature?: string; includePhone?: boolean } = {}) {
  const dialogUrl = (signupDialogTarget() as { dialogUrl: string }).dialogUrl;
  const q = new URLSearchParams({ app_id: FAKE_WA.WHATSAPP_APP_ID, config_id: FAKE_WA.WHATSAPP_CONFIG_ID, ...(o.feature ? { feature: o.feature } : {}) });
  const page = await (await fakeGraphHandle(new Request(`${dialogUrl}?${q}`))).text();
  const form: Record<string, string> = { app_id: FAKE_WA.WHATSAPP_APP_ID, config_id: FAKE_WA.WHATSAPP_CONFIG_ID, grant: "both", decision: "finish" };
  // Lo que el navegador manda: el hidden `feature` solo si la página lo trae, y la casilla solo si se tildó.
  const hidden = /name="feature" value="([^"]+)"/.exec(page);
  if (hidden) form.feature = hidden[1];
  if (o.includePhone) form.include_phone = "1";
  const done = await (
    await fakeGraphHandle(new Request(dialogUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() }))
  ).text();
  const m = /var m=("(?:[^"\\]|\\.)*");var o="([^"]+)"/.exec(done);
  expect(m).not.toBeNull();
  return { page, msg: JSON.parse(JSON.parse(m![1])) as { type: string; event: string; data: Record<string, string>; code: string } };
}

const panelPost = (action: string, fields: Record<string, string>) =>
  fakeGraphHandle(new Request(`${FAKE}/panel/${action}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() }));

describe("[GA-WA2-FAKE] coexistencia en el simulador de Meta", () => {
  it("[GA-WA2-FAKE1] número de coexistencia: registrado de arranque, `GET /{phone}` con `is_on_biz_app=true` y `CLOUD_API`; `listPhoneNumbers` no los trae; uno común da `false`", async () => {
    const c = fakeGraphSignup({ coexistence: true });
    expect(fakeGraphWaba(c.wabaId)!.phones[0]).toMatchObject({ id: c.phoneNumberId, registered: true, onBizApp: true });
    const tok = await tokenFor(c.code);
    expect(await getPhone(tok, c.phoneNumberId)).toMatchObject({ ok: true, data: { id: c.phoneNumberId, isOnBizApp: true, platformType: "CLOUD_API" } });
    // Graph solo devuelve los `fields` pedidos: `listPhoneNumbers` no pide `is_on_biz_app` ni `platform_type`.
    const list = await listPhoneNumbers(tok, c.wabaId);
    expect(list).toMatchObject({ ok: true, data: [{ id: c.phoneNumberId, isOnBizApp: null, platformType: null, qualityRating: "GREEN" }] });

    const n = fakeGraphSignup();
    const tokN = await tokenFor(n.code);
    expect(await getPhone(tokN, n.phoneNumberId)).toMatchObject({ ok: true, data: { isOnBizApp: false, platformType: "NOT_APPLICABLE" } });
    expect((await registerPhone(tokN, n.phoneNumberId, "123456")).ok).toBe(true);
    expect(await getPhone(tokN, n.phoneNumberId)).toMatchObject({ ok: true, data: { isOnBizApp: false, platformType: "CLOUD_API" } });
  });

  it("[GA-WA2-FAKE2] `POST /{phone}/register` sobre coexistencia → error (y no lo des-registra); el número envía sin `/register`", async () => {
    const p = fakeGraphProvision({
      pin: "123456",
      coexistence: true,
      templates: Object.values(TEMPLATE_SPECS).map((s) => ({ name: s.name, language: s.language, body: s.body, header: s.header, buttons: s.buttons.length, status: "APPROVED" as const })),
    });
    const r = await registerPhone(p.token, p.phoneNumberId, "123456");
    expect(r).toMatchObject({ ok: false, code: 100 });
    // El cliente no expone el mensaje de Graph (no se loguea): se mira la respuesta cruda del simulador.
    const rawRes = await fakeGraphHandle(
      new Request(`${FAKE}/${p.phoneNumberId}/register`, { method: "POST", headers: { authorization: `Bearer ${p.token}`, "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", pin: "123456" }) })
    );
    expect(rawRes.status).toBe(400);
    expect(((await rawRes.json()) as { error: { message: string } }).error.message).toMatch(/coexistence/i);
    expect(fakeGraphWaba(p.wabaId)!.phones[0]).toMatchObject({ registered: true, onBizApp: true });
    const built = buildTemplateParams("BOOKING_CANCELLED", { firstName: "Martina", clinicName: "Consultorio Sur", scheduledFor: new Date("2026-10-23T12:30:00Z") });
    const sent = await sendTemplate(p.token, p.phoneNumberId, { to: FAKE_WA_PHONES.ok, name: built.name, language: built.language, components: templateSendComponents(built), callbackData: "m1" });
    expect(sent.ok).toBe(true);
  });

  it("[GA-WA2-FAKE3] popup con `?feature=whatsapp_business_app_onboarding` → `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` sin `phone_number_id` (o con él si se pide); sin feature, el FINISH de siempre", async () => {
    const a = await popup({ feature: COEXISTENCE_FEATURE });
    expect(a.page).toContain("Modo coexistencia");
    expect(a.msg).toMatchObject({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
    expect(a.msg.data.waba_id).toMatch(/^[0-9]{5,25}$/);
    expect(a.msg.data).not.toHaveProperty("phone_number_id");
    expect(a.msg.code).toMatch(/^FAKEWA-CODE-/);
    // El server resuelve el número con `/{waba}/phone_numbers`: hay uno solo, y es de coexistencia.
    const tok = await tokenFor(a.msg.code);
    const list = await listPhoneNumbers(tok, a.msg.data.waba_id);
    expect(list.ok && list.data).toHaveLength(1);
    expect(fakeGraphWaba(a.msg.data.waba_id)!.phones[0]).toMatchObject({ onBizApp: true, registered: true });

    const b = await popup({ feature: COEXISTENCE_FEATURE, includePhone: true });
    expect(b.msg.event).toBe("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING");
    expect(b.msg.data.phone_number_id).toBe(fakeGraphWaba(b.msg.data.waba_id)!.phones[0].id);

    const c = await popup();
    expect(c.page).not.toContain("Modo coexistencia");
    expect(c.msg.event).toBe("FINISH");
    expect(c.msg.data.phone_number_id).toMatch(/^[0-9]{5,25}$/);
    expect(fakeGraphWaba(c.msg.data.waba_id)!.phones[0]).toMatchObject({ onBizApp: false, registered: false });
  });

  it("[GA-WA2-FAKE4] PARTNER_REMOVED desde la app: `account_update` firmado con `disconnection_info`, token revocado; el de siempre no la trae", async () => {
    const p = fakeGraphProvision({ pin: "123456", coexistence: true });
    const h = await fakeGraphPartnerRemoved(p.wabaId, { fromApp: true });
    expect(h.webhookStatus).toBe(200);
    const raw = fake.hooks[0];
    expect(verifyMetaSignature(Buffer.from(raw.raw, "utf8"), raw.headers["x-hub-signature-256"], FAKE_WA.WHATSAPP_APP_SECRET)).toBe(true);
    const ch = changeOf(raw);
    expect(ch.id).toBe(p.wabaId);
    expect(ch.changes[0]).toMatchObject({
      field: "account_update",
      value: { event: "PARTNER_REMOVED", waba_info: { waba_id: p.wabaId }, disconnection_info: { initiated_by: "WHATSAPP_BUSINESS_APP", phone_number_id: p.phoneNumberId } },
    });
    expect(fakeGraphWaba(p.wabaId)!.subscribed).toBe(false);
    const info = await debugToken(p.token);
    expect(info.ok && info.data.isValid).toBe(false);

    const q = fakeGraphProvision({ pin: "123456" });
    await fakeGraphPartnerRemoved(q.wabaId);
    expect(changeOf(fake.hooks[1]).changes[0].value).not.toHaveProperty("disconnection_info");
  });

  it("[GA-WA2-FAKE5] «Eco de la app»: `smb_message_echoes` firmado; solo números de coexistencia y con la app suscripta; panel con los dos botones nuevos solo en coexistencia", async () => {
    const p = fakeGraphProvision({ pin: "123456", coexistence: true });
    const n = fakeGraphProvision({ pin: "123456" });
    const h = await fakeGraphAppEcho({ phoneNumberId: p.phoneNumberId, to: FAKE_WA_PHONES.ok, text: "Te escribo desde el celu" });
    expect(h.webhookStatus).toBe(200);
    const raw = fake.hooks[0];
    expect(verifyMetaSignature(Buffer.from(raw.raw, "utf8"), raw.headers["x-hub-signature-256"], FAKE_WA.WHATSAPP_APP_SECRET)).toBe(true);
    const ch = changeOf(raw).changes[0];
    expect(ch.field).toBe("smb_message_echoes");
    expect(ch.value).toMatchObject({ messaging_product: "whatsapp", metadata: { phone_number_id: p.phoneNumberId } });
    expect((ch.value.message_echoes as Record<string, unknown>[])[0]).toMatchObject({ to: "5491155550100", type: "text", text: { body: "Te escribo desde el celu" } });
    await expect(fakeGraphAppEcho({ phoneNumberId: n.phoneNumberId, to: FAKE_WA_PHONES.ok, text: "x" })).rejects.toThrow("fake_graph:not_found");

    const page = await (await fakeGraphHandle(new Request(`${FAKE}/panel`))).text();
    expect(page.match(/PARTNER_REMOVED desde la app/g)).toHaveLength(1);
    expect(page.match(/Eco de la app/g)).toHaveLength(1);
    expect(page).toContain("coexistencia (sigue en la app)");
    expect(page).not.toContain("5491155550100");

    expect(await (await panelPost("app-echo", { phone_number_id: p.phoneNumberId, text: "Hola" })).text()).toContain("Webhook enviado · respuesta 200");
    expect(changeOf(fake.hooks[1]).changes[0].field).toBe("smb_message_echoes");
    expect(await (await panelPost("partner-removed-app", { waba_id: p.wabaId })).text()).toContain("Webhook enviado · respuesta 200");
    expect(changeOf(fake.hooks[2]).changes[0].value).toHaveProperty("disconnection_info");
    // Sin suscripción (después del PARTNER_REMOVED), Meta no manda ecos: el simulador tampoco.
    expect(await fakeGraphAppEcho({ phoneNumberId: p.phoneNumberId, to: FAKE_WA_PHONES.ok, text: "x" })).toEqual({ webhookStatus: 0, skipped: "not_subscribed" });
  });

  it("[GA-WA2-FAKE6] las 2 plantillas de cancelación (`cs_turno_cancelado_v1`, `cs_turnos_cancelados_v1`): alta → aprobación → envío con sus params", async () => {
    const s = fakeGraphSignup({ coexistence: true });
    const tok = await tokenFor(s.code);
    await subscribeApp(tok, s.wabaId);
    for (const key of ["BOOKING_CANCELLED", "BOOKINGS_CANCELLED"] as const) {
      const spec = TEMPLATE_SPECS[key];
      const c = await createTemplate(tok, s.wabaId, { name: spec.name, language: spec.language, category: spec.category, components: templateCreateComponents(spec) });
      expect(c.ok && c.data.status, spec.name).toBe("PENDING");
    }
    const decided = await approveFakeTemplates({ wabaId: s.wabaId });
    expect(decided.map((d) => d.name).sort()).toEqual(["cs_turno_cancelado_v1", "cs_turnos_cancelados_v1"]);
    const one = buildTemplateParams("BOOKING_CANCELLED", { firstName: "Martina", clinicName: "Consultorio Sur", scheduledFor: new Date("2026-10-23T12:30:00Z") });
    const many = buildTemplateParams("BOOKINGS_CANCELLED", { firstName: "Martina", clinicName: "Consultorio Sur", scheduledFor: new Date("2026-10-27T13:00:00Z"), count: 4 });
    expect(one.bodyParams).toHaveLength(4);
    expect(many.bodyParams).toHaveLength(5);
    for (const [i, b] of [one, many].entries()) {
      const r = await sendTemplate(tok, s.phoneNumberId, { to: FAKE_WA_PHONES.ok, name: b.name, language: b.language, components: templateSendComponents(b), callbackData: `c${i}` });
      expect(r.ok, b.name).toBe(true);
    }
    // Un param de menos se rechaza igual que con las demás.
    const short = { ...many, bodyParams: many.bodyParams.slice(0, 4) };
    expect(await sendTemplate(tok, s.phoneNumberId, { to: FAKE_WA_PHONES.ok, name: many.name, language: many.language, components: templateSendComponents(short), callbackData: "c9" })).toMatchObject({ ok: false, code: 132000 });
  });
});
