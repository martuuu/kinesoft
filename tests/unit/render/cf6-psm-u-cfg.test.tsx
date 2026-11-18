import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * [CF6-PSM-U-CFG] CF6b W3 · «Planes: seña y multa» (C-PSM1 UI, C-PSM15, B18; `wip-20/cf6-design-psm.md`) en
 * Configuración › General (debajo de «Cargo por ausencia») y en «Mi agenda» / «Por profesional».
 *
 *   [CF6-PSM-U-CFG1] render: General monta la tarjeta del consultorio DESPUÉS del cargo por ausencia, con los valores de
 *                    la vigente; «Cobrar por Mercado Pago» solo con cobros online; sin `planRule` en el loader (fixture
 *                    viejo) no hay tarjeta; la sección del profesional (Mi agenda, `self`) tiene su editor. Copy en
 *                    voseo, sin «→» ni diagnóstico.
 *   [CF6-PSM-U-CFG2] validación pura con los topes de los CHECK de M38 (fijo $1..$1.000.000, % 0,01..100), motivos de
 *                    la multa, y NONE normalizado (montos null, motivos false): todo lo que sale pasa el zod de la action.
 *   [CF6-PSM-U-CFG3] CAS: `expectedOpenId` = la vigente que se vio (null sin vigente); sin cambios = nada; el consultorio
 *                    sin regla y apagado no escribe; el conflicto del server va abajo del botón y los `fieldErrors` al campo.
 *   [CF6-PSM-U-CFG4] «Usar la del consultorio»: herencia EN BLOQUE; con propia → `inheritPlanPolicyRule` con su id; sin
 *                    propia → nada; render con el resumen de la del consultorio y «Propia» elegida cuando la tiene.
 *
 * Componentes REALES. Se mockean `next/dynamic` (resuelto en `beforeAll`), el router y las server actions (red).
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
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("@/lib/absence-fee-rules", () => ({
  setAbsenceFeeRule: async () => ({ ok: true, data: { id: "r" } }),
  inheritAbsenceFeeRule: async () => ({ ok: true, data: null }),
}));
vi.mock("@/lib/practitioner-booking-policy", () => ({
  setPractitionerBookingPolicy: async () => ({ ok: true, data: { updatedAt: null } }),
}));
vi.mock("@/lib/portal-settings", () => ({ savePortalSettings: async () => ({ ok: true, data: undefined }) }));
vi.mock("@/lib/plan-policy", () => ({
  setPlanPolicyRule: async () => ({ ok: true, data: { id: "pp_new" } }),
  inheritPlanPolicyRule: async () => ({ ok: true, data: null }),
  getPlanPolicyForPlan: async () => ({ ok: false, error: "no" }),
}));

import { PortalSettingsCard } from "@/components/configuracion/panels/portal-settings-card";
import { PractitionerPolicySection } from "@/components/configuracion/panels/practitioner-policy-editor";
import {
  PLAN_POLICY_UI_COPY as COPY,
  planPolicyDraftOf,
  planPolicySaveOf,
  planPolicyServerErrors,
  planPolicySummary,
  type PlanPolicyDraft,
} from "@/components/configuracion/panels/plan-policy-logic";
import { BOOKING_POLICY_UI_COPY as FEE_COPY, practitionerPolicySummary } from "@/components/configuracion/panels/mi-agenda-logic";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { formatARS } from "@/lib/format";
import { percentLabel } from "@/lib/booking-policy-logic";
import { ToastProvider } from "@/components/ui/toast";
import { PLAN_POLICY_COPY, PLAN_POLICY_FIELD_COPY, PlanPolicyRuleSchema, type PlanPolicyRuleView } from "@/lib/plan-policy-types";
import type {
  ConfiguracionBookingPolicyData,
  ConfiguracionClinicBookingPolicy,
  ConfiguracionPractitionerBookingPolicy,
} from "@/lib/configuracion-page-loader";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

const CLINIC_PLAN: PlanPolicyRuleView = {
  id: "pp_c",
  practitionerId: null,
  effectiveFrom: "2026-11-20T12:00:00.000Z",
  depositKind: "PERCENT",
  depositFixedCents: null,
  depositPercentBps: 2000,
  feeKind: "FIXED",
  feeFixedCents: 500_000,
  feePercentBps: null,
  feeOnNoShow: true,
  feeOnLateCancel: true,
  chargeViaMp: true,
};
const OWN_PLAN: PlanPolicyRuleView = {
  ...CLINIC_PLAN,
  id: "pp_p",
  practitionerId: "pr_2",
  depositKind: "NONE",
  depositPercentBps: null,
  feeKind: "PERCENT",
  feeFixedCents: null,
  feePercentBps: 5000,
  feeOnLateCancel: false,
  chargeViaMp: false,
};
const CLINIC: ConfiguracionClinicBookingPolicy = {
  cancelMinMinutes: 1440,
  rescheduleMinMinutes: null,
  deposit: { mode: "OPTIONAL", chargeKind: "PERCENT", fixedCents: null, percentBps: 3000, useClinicAccount: false, cancellationNote: null },
  feeRule: null,
  planRule: CLINIC_PLAN,
};
const PR1: ConfiguracionPractitionerBookingPolicy = {
  practitionerId: "pr_1",
  name: "Ana Gómez",
  policy: null,
  feeRule: null,
  planRule: null,
  depositAccountReady: true,
};
const PR2: ConfiguracionPractitionerBookingPolicy = { ...PR1, practitionerId: "pr_2", name: "Bruno Díaz", planRule: OWN_PLAN };
const BP: ConfiguracionBookingPolicyData = { clinic: CLINIC, practitioners: [PR1, PR2] };
const PORTAL = { cancelMinMinutes: 1440, rescheduleMinMinutes: null, dayReminderHour: null };

const clinicCtx = (own: PlanPolicyRuleView | null) => ({ practitionerId: null, own, clinic: own });
const draft = (p: Partial<PlanPolicyDraft> = {}): PlanPolicyDraft => ({
  ...planPolicyDraftOf(null, { scope: "clinic", clinic: null, mpEnabled: true }),
  ...p,
});

describe("[CF6-PSM-U-CFG] «Planes: seña y multa» en Configuración y Mi agenda", () => {
  it("[CF6-PSM-U-CFG1] General la monta debajo del cargo por ausencia; Mi agenda en la sección; MP solo con cobros online", () => {
    const html = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={BP} />);
    const t = text(html);
    expect(html).toContain("data-plan-policy-card");
    expect(html).toContain('data-plan-policy-editor="clinic"');
    // B18: debajo de «Cargo por ausencia» (y antes de «Por profesional»).
    const iFee = html.indexOf("data-absence-fee-card");
    const iPlan = html.indexOf("data-plan-policy-card");
    const iPros = html.indexOf("data-practitioner-policies");
    expect(iFee).toBeGreaterThan(-1);
    expect(iPlan).toBeGreaterThan(iFee);
    expect(iPros).toBeGreaterThan(iPlan);
    expect(t).toContain(COPY.title);
    expect(t).toContain(COPY.clinicNote);
    expect(t).toContain(COPY.depositPercent);
    expect(html).toContain('value="20"'); // 2000 bps
    expect(t).toContain(COPY.feeFixed);
    expect(t).toContain("Si cancela tarde (con menos de 24 h)");
    expect(t).toContain(COPY.viaMp);
    // Sin cambios todavía: el botón dice «Sin cambios» (InlineSave), no «Guardar seña y multa».
    expect(t).not.toContain(COPY.save);
    expect(t).not.toContain("→");
    expect(t).not.toMatch(/diagn[oó]stico/i);

    // Sin cobros online: sin «Cobrar por Mercado Pago».
    const noMp = text(wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={{ ...BP, clinic: { ...CLINIC, deposit: null } }} />));
    expect(noMp).toContain(COPY.title);
    expect(noMp).not.toContain(COPY.viaMp);

    // El consultorio sin regla: la tarjeta se monta apagada (sin seña, sin cargo).
    const off = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={{ ...BP, clinic: { ...CLINIC, planRule: null } }} />);
    expect(off).toContain('data-plan-policy-off="on"');
    expect(text(off)).not.toContain(COPY.viaMp);

    // Loader/fixture sin la regla (`undefined`): sin tarjeta.
    const { planRule: _pr, ...oldClinic } = CLINIC;
    const old = wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={{ ...BP, clinic: oldClinic }} />);
    expect(old).toContain("data-absence-fee-card");
    expect(old).not.toContain("data-plan-policy-card");

    // «Mi agenda»: la sección del profesional (self) suma el editor después del cargo por ausencia.
    const mi = wrap(<PractitionerPolicySection row={PR1} clinic={CLINIC} self />);
    expect(mi).toContain('data-plan-policy-editor="practitioner"');
    expect(mi.indexOf('data-plan-policy-editor="practitioner"')).toBeGreaterThan(mi.indexOf('data-fee-editor="practitioner"'));
    expect(text(mi)).toContain(FEE_COPY.feeTitle);
  });

  it("[CF6-PSM-U-CFG2] validación: topes de los CHECK, motivos y NONE normalizado (pasa el zod de la action)", () => {
    const ctx = clinicCtx(null);
    const err = (d: PlanPolicyDraft) => {
      const r = planPolicySaveOf(d, ctx);
      return r.kind === "invalid" ? r.errors : null;
    };
    // Seña fija: falta, menos de $1, más de $1.000.000; en el borde, ok.
    expect(err(draft({ depositKind: "FIXED", depositFixedCents: null }))).toEqual({ depositFixedCents: PLAN_POLICY_FIELD_COPY.depositFixed });
    expect(err(draft({ depositKind: "FIXED", depositFixedCents: 99 }))).toEqual({ depositFixedCents: COPY.fixedRange });
    expect(err(draft({ depositKind: "FIXED", depositFixedCents: 100_000_001 }))).toEqual({ depositFixedCents: COPY.fixedRange });
    expect(planPolicySaveOf(draft({ depositKind: "FIXED", depositFixedCents: 100 }), ctx).kind).toBe("set");
    expect(planPolicySaveOf(draft({ depositKind: "FIXED", depositFixedCents: 100_000_000 }), ctx).kind).toBe("set");
    // Porcentajes: vacío, 0, más de 100, basura; 0,01 y 100 entran.
    expect(err(draft({ depositKind: "PERCENT", depositPercentText: "" }))).toEqual({ depositPercentBps: PLAN_POLICY_FIELD_COPY.depositPercent });
    expect(err(draft({ feeKind: "PERCENT", feePercentText: "0" }))).toEqual({ feePercentBps: COPY.percentRange });
    expect(err(draft({ feeKind: "PERCENT", feePercentText: "100,01" }))).toEqual({ feePercentBps: COPY.percentRange });
    expect(err(draft({ feeKind: "PERCENT", feePercentText: "abc" }))).toEqual({ feePercentBps: COPY.percentRange });
    const low = planPolicySaveOf(draft({ depositKind: "PERCENT", depositPercentText: "0,01" }), ctx);
    expect(low.kind === "set" && low.input.depositPercentBps).toBe(1);
    const high = planPolicySaveOf(draft({ feeKind: "PERCENT", feePercentText: "100" }), ctx);
    expect(high.kind === "set" && high.input.feePercentBps).toBe(10_000);
    // Multa sin motivo.
    expect(err(draft({ feeKind: "FIXED", feeFixedCents: 500_000, feeOnNoShow: false, feeOnLateCancel: false }))).toEqual({
      feeOnNoShow: PLAN_POLICY_FIELD_COPY.feeTriggers,
    });
    // NONE normaliza: el monto a medias y los motivos no viajan (CHECK de M38); lo que sale pasa el zod de la action.
    const r = planPolicySaveOf(
      draft({ depositKind: "FIXED", depositFixedCents: 2_000_000, feeKind: "NONE", feeFixedCents: 7, feePercentText: "12", feeOnNoShow: true }),
      ctx,
    );
    expect(r.kind).toBe("set");
    if (r.kind !== "set") return;
    expect(r.input).toMatchObject({
      depositKind: "FIXED",
      depositFixedCents: 2_000_000,
      depositPercentBps: null,
      feeKind: "NONE",
      feeFixedCents: null,
      feePercentBps: null,
      feeOnNoShow: false,
      feeOnLateCancel: false,
    });
    expect(PlanPolicyRuleSchema.safeParse(r.input).success).toBe(true);
  });

  it("[CF6-PSM-U-CFG3] CAS por la vigente que se vio; sin cambios = nada; errores del server al campo o abajo del botón", () => {
    // Con vigente: `expectedOpenId` = su id.
    const fromOpen = planPolicyDraftOf(CLINIC_PLAN, { scope: "clinic", clinic: CLINIC_PLAN, mpEnabled: true });
    expect(planPolicySaveOf(fromOpen, clinicCtx(CLINIC_PLAN))).toEqual({ kind: "none" });
    const changed = planPolicySaveOf({ ...fromOpen, feeFixedCents: 600_000 }, clinicCtx(CLINIC_PLAN));
    expect(changed.kind).toBe("set");
    expect(changed.kind === "set" && changed.input).toMatchObject({ practitionerId: null, expectedOpenId: "pp_c", feeFixedCents: 600_000 });
    // Apagar con vigente es una versión NONE/NONE (no un borrado).
    const offed = planPolicySaveOf({ ...fromOpen, depositKind: "NONE", feeKind: "NONE" }, clinicCtx(CLINIC_PLAN));
    expect(offed.kind === "set" && offed.input).toMatchObject({ expectedOpenId: "pp_c", depositKind: "NONE", feeKind: "NONE" });
    // Sin vigente: `expectedOpenId` null; el consultorio sin regla y apagado no escribe nada (PSM-POL-D2).
    const first = planPolicySaveOf(draft({ feeKind: "FIXED", feeFixedCents: 300_000 }), clinicCtx(null));
    expect(first.kind === "set" && first.input.expectedOpenId).toBeNull();
    expect(planPolicySaveOf(draft({ chargeViaMp: false }), clinicCtx(null))).toEqual({ kind: "none" });
    // El conflicto del CAS va abajo del botón; los `fieldErrors` del zod, al campo.
    expect(planPolicyServerErrors({ error: PLAN_POLICY_COPY.conflict })).toEqual({ form: PLAN_POLICY_COPY.conflict });
    expect(
      planPolicyServerErrors({ error: "x", fieldErrors: { feePercentBps: [PLAN_POLICY_FIELD_COPY.feePercent], other: ["y"] } }),
    ).toEqual({ feePercentBps: PLAN_POLICY_FIELD_COPY.feePercent });
  });

  it("[CF6-PSM-U-CFG4] «Usar la del consultorio»: en bloque; con propia cierra la suya, sin propia no hace nada", () => {
    const ctxOwn = { practitionerId: "pr_2", own: OWN_PLAN, clinic: CLINIC_PLAN };
    const ctxNone = { practitionerId: "pr_1", own: null, clinic: CLINIC_PLAN };
    // Sin propia: arranca heredando, con los valores del consultorio de base para «Propia».
    const d1 = planPolicyDraftOf(null, { scope: "practitioner", clinic: CLINIC_PLAN, mpEnabled: true });
    expect(d1.inherit).toBe(true);
    expect(d1.depositKind).toBe("PERCENT");
    expect(planPolicySaveOf(d1, ctxNone)).toEqual({ kind: "none" });
    // «Propia» sin tocar nada = una versión propia con los valores del consultorio (se separa del consultorio).
    const own1 = planPolicySaveOf({ ...d1, inherit: false }, ctxNone);
    expect(own1.kind === "set" && own1.input).toMatchObject({ practitionerId: "pr_1", expectedOpenId: null, depositPercentBps: 2000 });
    // Con propia: arranca en «Propia» y volver a heredar cierra SU versión (CAS por su id).
    const d2 = planPolicyDraftOf(OWN_PLAN, { scope: "practitioner", clinic: CLINIC_PLAN, mpEnabled: true });
    expect(d2.inherit).toBe(false);
    expect(planPolicySaveOf(d2, ctxOwn)).toEqual({ kind: "none" });
    expect(planPolicySaveOf({ ...d2, inherit: true }, ctxOwn)).toEqual({
      kind: "inherit",
      input: { practitionerId: "pr_2", expectedOpenId: "pp_p" },
    });
    // Resumen de la del consultorio en el rótulo.
    const clinicSummary = `seña del ${percentLabel(2000)} del total · cargo de ${formatARS(500_000)} si falta o cancela tarde`;
    expect(planPolicySummary(CLINIC_PLAN)).toBe(clinicSummary);
    expect(planPolicySummary(null)).toBe(COPY.summaryOff);

    const inh = text(wrap(<PractitionerPolicySection row={PR1} clinic={CLINIC} self />));
    // `text()` colapsa el espacio duro de `formatARS` / `percentLabel`.
    expect(inh).toContain(text(`${COPY.inheritPrefix} (${clinicSummary})`));
    expect(inh).toContain(COPY.own);
    // Con propia: el form se ve (cargo % por ausente, sin seña) y «Propia» está elegida.
    const ownHtml = wrap(<PractitionerPolicySection row={PR2} clinic={CLINIC} self />);
    expect(ownHtml).toContain("data-plan-policy-form");
    expect(ownHtml).toContain('value="50"');
    expect(text(ownHtml)).toContain(COPY.feePercent);
    // Heredando, el form no se muestra.
    expect(wrap(<PractitionerPolicySection row={PR1} clinic={CLINIC} self />)).not.toContain("data-plan-policy-form");
  });

  it("[CF6-PSM-ZF2-5] ZB-11: «Cobrar por Mercado Pago» sin cuenta con qué cobrar avisa que el portal dirá «Se paga en el consultorio»", () => {
    expect(COPY.viaMpHint).toBe(
      "El paciente puede pagar la seña y los cargos del plan desde el portal o con un link. Sin una cuenta de Mercado Pago con la que cobrar, se paga en el consultorio."
    );
    // Sin cuenta, heredando la del consultorio (con MP): el aviso en segunda persona en «Mi agenda».
    const self = wrap(<PractitionerPolicySection row={{ ...PR1, depositAccountReady: false }} clinic={CLINIC} self />);
    expect(self).toContain("data-plan-policy-no-account");
    expect(text(self)).toContain(COPY.noAccountSelf);
    // En General › «Por profesional», en tercera.
    const other = wrap(<PractitionerPolicySection row={{ ...PR1, depositAccountReady: false }} clinic={CLINIC} />);
    expect(text(other)).toContain(COPY.noAccountOther);
    // Con cuenta, sin saber (null), con la propia SIN MP o sin cobros online: nada.
    expect(wrap(<PractitionerPolicySection row={PR1} clinic={CLINIC} self />)).not.toContain("data-plan-policy-no-account");
    expect(wrap(<PractitionerPolicySection row={{ ...PR1, depositAccountReady: null }} clinic={CLINIC} self />)).not.toContain("data-plan-policy-no-account");
    expect(wrap(<PractitionerPolicySection row={{ ...PR2, depositAccountReady: false }} clinic={CLINIC} self />)).not.toContain("data-plan-policy-no-account");
    expect(
      wrap(<PractitionerPolicySection row={{ ...PR1, depositAccountReady: false }} clinic={{ ...CLINIC, deposit: null }} self />)
    ).not.toContain("data-plan-policy-no-account");
    // El consultorio (General) no avisa: la cuenta es de cada profesional.
    expect(wrap(<PortalSettingsCard portal={PORTAL} bookingPolicy={BP} />)).not.toContain("data-plan-policy-no-account");
  });

  it("[CF6-PSM-ZF2-6] ZB-12: el resumen de «Por profesional» dice la regla de planes propia; ZB-10: el error del monto fijo, una vez", () => {
    expect(practitionerPolicySummary({ policy: null, feeRule: null, planRule: null }, true)).toBe(FEE_COPY.allInherited);
    expect(practitionerPolicySummary({ policy: null, feeRule: null, planRule: OWN_PLAN }, true)).toBe("Planes: seña y multa propias");
    expect(practitionerPolicySummary({ policy: null, feeRule: null, planRule: { ...OWN_PLAN, feeKind: "NONE" } }, true)).toBe(
      "Planes: sin seña ni multa"
    );
    // Sin la clave (fixture de antes de CF6b): como antes.
    expect(practitionerPolicySummary({ policy: null, feeRule: null }, true)).toBe(FEE_COPY.allInherited);
    // ZB-10: `MoneyInput` compact ya pinta el error con `role="alert"`; la tarjeta no lo repite.
    const card = readFileSync(join(process.cwd(), "components/configuracion/panels/plan-policy-card.tsx"), "utf8");
    expect(card).not.toMatch(/\{fixedErr\}\s*<\/span>/);
    expect(card).toContain("error={fixedErr ?? undefined}");
  });
});
