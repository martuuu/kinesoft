import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import ts from "typescript";
import { homesOf, linksOf } from "../../helpers/single-home";

/**
 * GA SET-2C (diseño `wip-20/ga-set-design.md` §2.2 «Cobros», §2.4, §2.6, C-SET6, C-SET7; §7.1 `[GA-SET-2C-1..5]`):
 * orden final de «Cancelaciones, seña y ausencias» (`politica`), la tarjeta «Planes» con sus dos piezas, el resumen «Por
 * profesional» sin controles, el aviso «el turnero está apagado» con enlace y los hogares únicos. Render real
 * (`renderToStaticMarkup`, sin jsdom); se mockean `next/dynamic` (resuelto en `beforeAll`), el router y las server actions.
 *   [GA-SET-2C-1] orden plazos · seña online · cargo · planes · por profesional, con la etiqueta de alcance de cada una;
 *   [GA-SET-2C-2] sin cobros online no hay seña ni cobro de planes (la regla de planes queda); aviso del turnero apagado
 *                 con enlace a «Turnos online» en la seña y en «Mercado Pago del consultorio»;
 *   [GA-SET-2C-3] «Por profesional» (el resumen de 2-F, C-SET7) se monta al final de la pestaña: un enlace a la ficha de
 *                 cada uno y ningún control;
 *   [GA-SET-2C-4] `homesOf` de `plazos`, `aviso-dia`, `sena`, `cargo`, `planes.cobro`, `planes.regla` (C-SET6);
 *   [GA-SET-2C-5] ninguna action ni cálculo de plata cambia contra `14727f1`: el diff de `lib/*.ts` es solo texto
 *                 (huella del AST sin literales), las funciones de plata y de guardado tienen la misma huella, los paneles
 *                 importan las mismas actions y las llaman igual, y el dirty-guard sigue juntando las cuatro piezas.
 */
const { dynamicLoads } = vi.hoisted(() => ({ dynamicLoads: [] as Promise<unknown>[] }));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    let Loaded: React.ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((C) => (Loaded = C)));
    return function DynamicMock(props: Record<string, unknown>) {
      return Loaded ? <Loaded {...props} /> : null;
    };
  },
}));
beforeAll(async () => {
  let n = -1;
  while (n !== dynamicLoads.length) {
    n = dynamicLoads.length;
    await Promise.all(dynamicLoads);
  }
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/portal-settings", () => ({
  savePortalSettings: async () => ({ ok: true, data: undefined }),
  savePlanPaymentMode: async () => ({ ok: true, data: { created: false } }),
}));
vi.mock("@/lib/booking-payment-policy", () => ({
  savePaymentPolicy: async () => ({ ok: true, data: { updatedAt: "2026-11-11T12:00:00.000Z" } }),
}));
vi.mock("@/lib/mp-connect-actions", () => ({
  startMpConnect: async () => ({ ok: true, data: { url: "https://auth.example/x" } }),
  disconnectMpAccount: async () => ({ ok: true, data: { cancelledLinks: 0 } }),
  setMpLinksDelegated: async () => ({ ok: true, data: undefined }),
  getMyMpAccount: async () => null,
}));
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({
  setPractitionerBookingPolicy: async () => ({ ok: true, data: { updatedAt: null } }),
}));
vi.mock("@/lib/plan-policy", () => ({
  setPlanPolicyRule: async () => ({ ok: true, data: { id: "pp_new" } }),
  inheritPlanPolicyRule: async () => ({ ok: true, data: null }),
  getPlanPolicyForPlan: async () => ({ ok: false, error: "no" }),
}));
vi.mock("@/lib/two-factor", () => ({ getStepUpOptions: async () => ({ ok: false, error: "x" }) }));

import { MercadoPagoTab, ONLINE_PAYMENTS_COPY, POLITICA_COPY } from "@/components/configuracion/panels/online-payments-panel";
import { portalPartFields } from "@/components/configuracion/panels/portal-settings-parts";
import { fichaHash } from "@/components/configuracion/panels/practitioners/practitioner-panel-logic";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { TenantModulesProvider } from "@/components/layout/tenant-modules-context";
import { modulesFor } from "@/lib/tenant-modules";
import { CONFIG_SCOPE_LABEL } from "@/components/configuracion/scope-tag";
import { configTabHref } from "@/lib/path-hints";
import type { ConfiguracionBookingPolicyData } from "@/lib/configuracion-page-loader";
import { DEFAULT_PAYMENT_POLICY, type PaymentPolicyInput } from "@/lib/booking-payment-policy-types";
import { MP_ACCOUNT_NONE, type OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";

const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const MODULES = [...modulesFor({ vertical: "GENERAL", plan: "CLINICA", publicBookingEnabled: true, moduleGrants: [], moduleRevokes: [] })];
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <TenantModulesProvider modules={MODULES} vertical="GENERAL">
          {node}
        </TenantModulesProvider>
      </ConfirmProvider>
    </ToastProvider>
  );

function settings(over: Partial<OnlinePaymentsSettingsView> = {}, policy: Partial<PaymentPolicyInput> = {}): OnlinePaymentsSettingsView {
  return {
    policy: { ...DEFAULT_PAYMENT_POLICY, ...policy },
    policyUpdatedAt: null,
    connectMode: "fake",
    publicBookingEnabled: true,
    clinicAccount: MP_ACCOUNT_NONE,
    canManageClinicAccount: true,
    practitioners: [{ practitionerId: "p1", name: "Ana Pérez", status: "ACTIVE", linksDelegated: true }],
    withoutMpCount: 0,
    particularCopagoCents: 1_500_000,
    ...over,
  };
}
const PORTAL = { cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: 8 };
const BP: ConfiguracionBookingPolicyData = {
  clinic: { cancelMinMinutes: 1440, rescheduleMinMinutes: null, deposit: null, feeRule: null, planRule: null },
  practitioners: [
    { practitionerId: "pr_1", name: "Bruno Díaz", policy: null, feeRule: null, planRule: null, depositAccountReady: true },
    {
      practitionerId: "pr_2",
      name: "Carla Ruiz",
      policy: { practitionerId: "pr_2", cancelMinMinutes: 2880, rescheduleMinMinutes: null, deposit: null, updatedAt: "2026-11-01T12:00:00.000Z" },
      feeRule: null,
      planRule: null,
      depositAccountReady: true,
    },
  ],
};
const SENA = { mode: "OPTIONAL", chargeKind: "PERCENT", percentBps: 3000 } as const;

/** El HTML de la sección que abre en `id="<id>"` hasta la próxima de la lista (o el final). */
function section(h: string, id: string, ids: readonly string[]): string {
  const start = h.indexOf(`id="${id}"`);
  if (start < 0) return "";
  const ends = ids.map((o) => h.indexOf(`id="${o}"`, start + 1)).filter((p) => p > start);
  return h.slice(start, ends.length ? Math.min(...ends) : undefined);
}
const ORDER = ["plazos", "sena", "cargo", "planes", "por-profesional"] as const;
/** La etiqueta de alcance como la dibuja `ScopeTag` (sobre `Tag`): el texto solo choca con títulos («Por profesional»). */
const scopeTag = (h: string, scope: "consultorio" | "profesional") =>
  new RegExp(`class="k-tag k-tag-${scope === "consultorio" ? "soft" : "sky"}"[^>]*>${CONFIG_SCOPE_LABEL[scope]}<`).test(h);

describe("[GA-SET-2C-1] orden final de «Cancelaciones, seña y ausencias»", () => {
  it("plazos · seña online · cargo · planes · por profesional, cada una con su alcance", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={settings({}, SENA)} previewServicePriceCents={2_000_000} />);
    const pos = ORDER.map((id) => h.indexOf(`id="${id}"`));
    for (const p of pos) expect(p).toBeGreaterThan(-1);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    for (const id of ["plazos", "sena", "cargo", "planes"] as const) expect(scopeTag(section(h, id, ORDER), "consultorio"), id).toBe(true);
    // La seña ya no se titula «Cobros online» (la pestaña de las cuentas es «Mercado Pago del consultorio»).
    expect(text(section(h, "sena", ORDER))).toContain(POLITICA_COPY.senaTitle);
  });

  it("«Planes» es UNA tarjeta con sus dos piezas: cobro de planes y seña y multa de los planes", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={settings({}, SENA)} previewServicePriceCents={null} />);
    const planes = section(h, "planes", ORDER);
    expect(planes).toContain("data-plan-payment-card");
    expect(planes).toContain("data-plan-policy-card");
    expect(text(planes)).toContain(POLITICA_COPY.planesTitle);
    // Las dos piezas van adentro de la misma tarjeta: no son dos tarjetas sueltas.
    expect(planes.indexOf("data-plan-payment-card")).toBeLessThan(planes.indexOf("data-plan-policy-card"));
    expect(h.match(/data-politica-planes=""/g)?.length).toBe(1);
  });
});

describe("[GA-SET-2C-2] sin cobros online y con el turnero apagado", () => {
  it("sin cobros online: sin seña ni cobro de planes; la regla de planes y los cargos quedan", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={null} previewServicePriceCents={null} />);
    expect(h).not.toContain('id="sena"');
    expect(h).not.toContain("data-plan-payment-card");
    expect(h).toContain('id="planes"');
    expect(h).toContain("data-plan-policy-card");
    expect(h).toContain('id="cargo"');
    expect(h).toContain('id="por-profesional"');
    // Sin regla de planes en el loader (fixture viejo) y sin cobros online: no hay tarjeta «Planes» vacía.
    const old = { ...BP, clinic: { ...BP.clinic, planRule: undefined } };
    expect(wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={old} settings={null} previewServicePriceCents={null} />)).not.toContain(
      'id="planes"'
    );
  });

  it("turnero apagado: la seña lo avisa con enlace a «Turnos online», también con la seña apagada", () => {
    const href = configTabHref("turnero", "funciones");
    for (const policy of [SENA, { mode: "OFF" } as const]) {
      const h = wrap(
        <MercadoPagoTab tab="politica" portal={null} bookingPolicy={null} settings={settings({ publicBookingEnabled: false }, policy)} previewServicePriceCents={null} />
      );
      const sena = section(h, "sena", ORDER);
      expect(text(sena)).toContain(ONLINE_PAYMENTS_COPY.turneroOff);
      expect(sena).toContain(`href="${href}"`);
      expect(sena).toContain('data-set-link="turnero.consultorio"');
    }
    const on = wrap(<MercadoPagoTab tab="politica" portal={null} bookingPolicy={null} settings={settings({}, SENA)} previewServicePriceCents={null} />);
    expect(on).not.toContain('data-set-link="turnero.consultorio"');
  });

  it("«Mercado Pago del consultorio»: el mismo aviso, y la seña se cambia en «Cancelaciones, seña y ausencias»", () => {
    const off = wrap(<MercadoPagoTab tab="cobros-online" settings={settings({ publicBookingEnabled: false })} previewServicePriceCents={null} mpReturn={null} />);
    expect(off).toContain('data-set-link="turnero.consultorio"');
    expect(off).toContain(`href="${configTabHref("turnero", "funciones")}"`);
    expect(off).toContain('data-set-link="sena"');
    expect(off).toContain(`href="${configTabHref("politica", "sena")}"`);
    const on = wrap(<MercadoPagoTab tab="cobros-online" settings={settings()} previewServicePriceCents={null} mpReturn={null} />);
    expect(on).not.toContain('data-set-link="turnero.consultorio"');
    // Las cuentas no editan la seña: sin el formulario.
    expect(on).not.toContain('data-testid="online-payments-save"');
  });
});

describe("[GA-SET-2C-3] «Por profesional» es un resumen con enlace a la ficha", () => {
  it("al final de la pestaña: un enlace por fila a «Cancelaciones y cobros» de cada uno y ningún control", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={PORTAL} bookingPolicy={BP} settings={settings()} previewServicePriceCents={null} />);
    const s = section(h, "por-profesional", ORDER);
    expect(s).toContain('data-set-link="politica.profesional"');
    for (const p of BP.practitioners) {
      expect(text(s)).toContain(p.name);
      expect(s).toContain(`href="${configTabHref("profesionales", fichaHash("cancelaciones", p.practitionerId))}"`);
    }
    // Carla tiene plazo propio; Bruno usa todo lo del consultorio.
    expect(text(s)).toContain("Cancelar: 48 horas antes");
    expect(text(s)).toContain("Todo como el consultorio");
    // Sin controles: ni el editor viejo ni ningún input, select, switch o botón.
    expect(s).not.toMatch(/<input|<select|<textarea|<button|role="switch"/);
  });

  // D-SET-6: el resumen no suma una etiqueta «Por profesional»: su título ya lo es (las dos juntas se leían repetidas).
  it("su título dice el alcance («Por profesional»)", () => {
    const h = wrap(<MercadoPagoTab tab="politica" portal={null} bookingPolicy={BP} settings={null} previewServicePriceCents={null} />);
    expect(text(section(h, "por-profesional", ORDER))).toContain(CONFIG_SCOPE_LABEL.profesional);
  });

  it("sin profesionales que atiendan, lo dice", () => {
    const h = wrap(
      <MercadoPagoTab tab="politica" portal={null} bookingPolicy={{ ...BP, practitioners: [] }} settings={null} previewServicePriceCents={null} />
    );
    expect(text(section(h, "por-profesional", ORDER))).toContain("Todavía no hay profesionales que atiendan.");
  });
});

describe("[GA-SET-2C-4] un solo hogar (C-SET6)", () => {
  const P = "components/configuracion/panels/";
  it.each([
    ["plazos", "portal-settings-card.tsx"],
    ["aviso-dia", "portal-settings-card.tsx"],
    ["sena", "online-payments-panel.tsx"],
    ["cargo", "absence-fee-card.tsx"],
    ["planes.cobro", "plan-payment-mode-card.tsx"],
    ["planes.regla", "plan-policy-card.tsx"],
  ])("`%s` tiene un hogar, en %s", (id, file) => {
    const homes = homesOf(id);
    expect(homes).toHaveLength(1);
    expect(homes[0]).toMatch(new RegExp(`^${P}${file.replace(".", "\\.")}:\\d+$`));
  });

  it("los enlaces de Cobros están en su lugar y no editan", () => {
    expect(linksOf("turnero.consultorio").filter((l) => l.startsWith(`${P}online-payments-panel.tsx:`)).length).toBeGreaterThanOrEqual(1);
    expect(linksOf("sena").some((l) => l.startsWith(`${P}online-payments-panel.tsx:`))).toBe(true);
  });

  it("las partes nuevas del portal no tocan la fila de plazos (`savePortalSettings`)", () => {
    for (const part of ["cargo", "plan-regla", "por-profesional"] as const) {
      expect(portalPartFields(part)).toEqual({ windows: false, dayReminder: false });
    }
  });
});

// ── [GA-SET-2C-5] plata: nada cambia contra 14727f1 ─────────────────────────────────────────────────────────────────

/**
 * Huella de un nodo del AST: tipo de cada nodo, nombres e números, y cada literal de texto (string, template, JSX)
 * como «S». Un cambio de copy no la mueve; un cambio de lógica (un operador, un campo, un argumento) sí. Las de abajo se
 * calcularon sobre `git show 14727f1:<archivo>` con esta misma función.
 */
const STRINGY = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);
function fingerprint(file: string, name?: string): string {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let node: ts.Node | null = sf;
  if (name) {
    node = null;
    const visit = (n: ts.Node) => {
      if (node) return;
      if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === name) {
        node = n;
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  if (!node) return "MISSING";
  const out: string[] = [];
  const walk = (n: ts.Node) => {
    if (STRINGY.has(n.kind)) {
      out.push("S");
      return;
    }
    if (ts.isIdentifier(n)) out.push(`I:${n.text}`);
    else if (ts.isNumericLiteral(n)) out.push(`N:${n.text}`);
    else out.push(ts.SyntaxKind[n.kind]);
    ts.forEachChild(n, walk);
  };
  walk(node);
  return createHash("sha256").update(out.join(" ")).digest("hex").slice(0, 16);
}

const AT_14727F1: Record<string, string> = {
  "lib/portal-settings-logic.ts": "543b9bf381766911",
  "lib/online-payments-copy.ts": "77fc4496566f5823",
  "components/configuracion/panels/online-payments-panel.tsx#draftOf": "01a892d211a458ca",
  "components/configuracion/panels/online-payments-panel.tsx#modeOf": "9db5e5b0727075e6",
  "components/configuracion/panels/online-payments-panel.tsx#noteLength": "67b2e7faf2e6f69a",
  "components/configuracion/panels/online-payments-panel.tsx#draftErrors": "55c87297016e538c",
  "components/configuracion/panels/online-payments-panel.tsx#policyOfDraft": "3b44db1a5d623f0b",
  "components/configuracion/panels/online-payments-panel.tsx#samePolicyInput": "843d868162af2e98",
  "components/configuracion/panels/online-payments-panel.tsx#needsRequiredConfirm": "ef21b9dd0ea42a0f",
  "components/configuracion/panels/online-payments-panel.tsx#applyModeChange": "0348379fd85d9247",
  "components/configuracion/panels/online-payments-panel.tsx#previewLine": "5564fc312bb2cb7c",
  "components/configuracion/panels/online-payments-panel.tsx#particularZeroNotice": "ddb992ca51a7d2f1",
  "components/configuracion/panels/online-payments-panel.tsx#withoutMpNotice": "0145d8530b0749b9",
  // El guardado de la seña (PolicyCard): `save`, `changeMode`, `discard` y `set` (marca el borrador para el dirty-guard).
  "components/configuracion/panels/online-payments-panel.tsx#save": "bf6e5923899f1bf1",
  "components/configuracion/panels/online-payments-panel.tsx#changeMode": "9fc3e5d77ad5bcf2",
  "components/configuracion/panels/online-payments-panel.tsx#discard": "722c64b035ee96a3",
  "components/configuracion/panels/online-payments-panel.tsx#set": "d3b64b076835f10b",
  "components/configuracion/panels/portal-settings-card.tsx#onSave": "586f2ccf30ed5a45",
  "components/configuracion/panels/portal-settings-card.tsx#set": "fda16b9789d1fdb4",
  "components/configuracion/panels/portal-settings-parts.ts#portalPartInput": "fd2725055e0e0516",
  "components/configuracion/panels/portal-settings-parts.ts#portalPartDirty": "36125339f2378584",
  "components/configuracion/panels/absence-fee-card.tsx#AbsenceFeeEditor": "e91d00d6a448f471",
  "components/configuracion/panels/plan-policy-card.tsx#PlanPolicyEditor": "59fb0e2acc805f1e",
  "components/configuracion/panels/plan-policy-card.tsx#setRuleAction": "a60db7615571ae89",
  "components/configuracion/panels/plan-policy-card.tsx#inheritRuleAction": "e5993e1caa2d50a8",
  "components/configuracion/panels/plan-payment-mode-card.tsx#choose": "d5abb968cf71d7fa",
};

/** Las server actions que importa cada archivo (mismo criterio que `[GA-SET-1D2-4]`). */
function serverActionImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/^import\s+(?!type)\{([^}]*)\}\s+from\s+"(@\/lib\/[^"]+)"/gm)) {
    const path = `${m[2].replace("@/", "")}.ts`;
    if (!existsSync(path)) continue;
    if (!/^["']use server["']/.test(readFileSync(path, "utf8").trimStart())) continue;
    const names = m[1]
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith("type "));
    out.push(`${m[2]}: ${names.sort().join(",")}`);
  }
  return out.sort();
}
const ACTIONS_AT_14727F1: Record<string, string[]> = {
  "online-payments-panel.tsx": ["@/lib/booking-payment-policy: savePaymentPolicy"],
  "portal-settings-card.tsx": ["@/lib/portal-settings: savePortalSettings"],
  "portal-settings-parts.ts": [],
  "absence-fee-card.tsx": ["@/lib/absence-fee-rules: inheritAbsenceFeeRule,setAbsenceFeeRule"],
  "plan-payment-mode-card.tsx": ["@/lib/portal-settings: savePlanPaymentMode"],
  "plan-policy-card.tsx": [],
};

describe("[GA-SET-2C-5] ninguna action ni cálculo de plata cambia (contra 14727f1)", () => {
  it("`lib/portal-settings-logic.ts` y `lib/online-payments-copy.ts`: el diff es solo texto", () => {
    for (const f of ["lib/portal-settings-logic.ts", "lib/online-payments-copy.ts"]) expect(fingerprint(f), f).toBe(AT_14727F1[f]);
  });

  it("las funciones de plata y de guardado tienen la misma huella", () => {
    for (const [key, hash] of Object.entries(AT_14727F1)) {
      const [file, name] = key.split("#");
      if (!name) continue;
      expect(fingerprint(file, name), key).toBe(hash);
    }
  });

  it("los seis archivos importan las mismas server actions y las llaman con los mismos argumentos", () => {
    const P = "components/configuracion/panels/";
    for (const [f, expected] of Object.entries(ACTIONS_AT_14727F1)) expect(serverActionImports(`${P}${f}`), f).toEqual(expected);
    const calls: [string, string, number][] = [
      ["online-payments-panel.tsx", "savePaymentPolicy(next, expected)", 1],
      ["portal-settings-card.tsx", "savePortalSettings(parsed.data)", 1],
      ["plan-payment-mode-card.tsx", "savePlanPaymentMode(next)", 1],
      ["plan-policy-card.tsx", '(await import("@/lib/plan-policy")).setPlanPolicyRule(i)', 1],
      ["plan-policy-card.tsx", '(await import("@/lib/plan-policy")).inheritPlanPolicyRule(i)', 1],
    ];
    for (const [f, call, n] of calls) {
      const src = readFileSync(`${P}${f}`, "utf8");
      expect(src.split(call).length - 1, `${f}: ${call}`).toBe(n);
    }
  });

  it("el dirty-guard de la pestaña junta las cuatro piezas con borrador (plazos, seña, cargo, regla de planes)", () => {
    const src = readFileSync("components/configuracion/panels/online-payments-panel.tsx", "utf8");
    const body = src.slice(src.indexOf("function PoliticaPanel("), src.indexOf("function OnlinePaymentsPanelBody("));
    expect(body).toMatch(/const anyDirty = plazosDirty \|\| senaDirty \|\| cargoDirty \|\| planDirty;/);
    for (const setter of ["setPlazosDirty", "setSenaDirty", "setCargoDirty", "setPlanDirty"]) {
      expect(body, setter).toContain(`onDirtyChange={${setter}}`);
    }
  });
});
