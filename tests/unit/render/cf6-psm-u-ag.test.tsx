/**
 * [CF6-PSM-U-AG] CF6b W3 · la multa del plan en el drawer del turno (wip-20/cf6-design-psm.md C-PSM8 / C-PSM9, B.0.5):
 *  - [CF6-PSM-U-AG1] «Generar cargo» de un turno de PLAN (`FeeGenerateQuote.scope === "plan"`) pregunta con la línea que
 *    arma el server (`q.line`, la MISMA que la del cierre: `feePromptOf`), literal de C-PSM8: «Se suma a lo que debe del
 *    plan: se lo cobrás en Recepción.» (+ «… o lo paga por el link.» y «La sesión ya está paga: …»). Nunca la línea de la
 *    seña por turno ni «El copago ya está cobrado.» encima (el server ya lo dice como «La sesión ya está paga»). Un turno
 *    suelto pregunta igual que antes (`[AUS-U4-6b]`, `[CZ-$U3]`).
 *  - [CF6-PSM-U-AG2] render de la sección con un cargo de plan (C-PSM9: `depositAppliedCents` 0, mismas acciones de
 *    `can.*`) y «Generar cargo»: sin «Se descontó la seña» ni «Falta cobrar», con el plazo y los botones de siempre.
 *  - [CF6-PSM-U-AG3] bytes (B.0.5, C-PSM15 «/agenda: 0 bytes»): `fee-section.tsx` y `billing-rows.tsx` no importan nada
 *    que no importaran en `c306890` y nada de la regla, la seña o la plata del plan (`plan-policy*`, `plan-deposit*`,
 *    `plan-payment*`, `plans-*`). Los rótulos del plan los arma el server.
 *
 * Render real con `renderToStaticMarkup` (sin jsdom); se mockean solo las server actions. TZ=UTC: fechas en hora AR.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/booking-fees", () => proxy());

import { FEE_SECTION_COPY, FeeSectionBody, feeRowView, generateLineOf, generatePromptOf } from "@/components/agenda/booking-drawer/fee-section";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { formatARS } from "@/lib/format";
import type { BookingFeeView, BookingFeesData, FeeGenerateQuote } from "@/lib/booking-fees-internal";

const ROOT = process.cwd();
const noop = () => {};
const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

// Literales de C-PSM8 (copiados del contrato, no de BOOKING_FEE_COPY: si el copy del server se mueve, esto avisa).
const PLAN_DEBT = "Se suma a lo que debe del plan: se lo cobrás en Recepción.";
const PLAN_DEBT_LINK = "Se suma a lo que debe del plan: se lo cobrás en Recepción o lo paga por el link.";
const SESSION_PAID = "La sesión ya está paga: queda para el turno que la reemplace.";

/** Cotización de un turno de plan como la manda el server (`generateQuoteOf`): sin pagado de antemano (C-PSM8). */
const planQuote = (o: Partial<FeeGenerateQuote> = {}): FeeGenerateQuote => ({
  kind: "NO_SHOW",
  quoteCents: 4_000_00,
  prepaidCents: 0,
  depositAppliedCents: 0,
  owedCents: 4_000_00,
  scope: "plan",
  line: PLAN_DEBT,
  ...o,
});

describe("[CF6-PSM-U-AG1] «Generar cargo» de un turno de plan usa la línea del server (C-PSM8)", () => {
  it("el copy del server es el literal del contrato", () => {
    expect(BOOKING_FEE_COPY.promptPlanDebt(false)).toBe(PLAN_DEBT);
    expect(BOOKING_FEE_COPY.promptPlanDebt(true)).toBe(PLAN_DEBT_LINK);
    expect(BOOKING_FEE_COPY.promptPlanSessionPaid).toBe(SESSION_PAID);
  });

  it("título de siempre, `q.line` como mensaje (las tres variantes) y «Cobrar»", () => {
    expect(generatePromptOf(planQuote())).toEqual({
      title: BOOKING_FEE_COPY.promptTitle(4_000_00),
      message: PLAN_DEBT,
      confirmLabel: BOOKING_FEE_COPY.generate,
    });
    expect(generatePromptOf(planQuote({ line: PLAN_DEBT_LINK })).message).toBe(PLAN_DEBT_LINK);
    expect(generatePromptOf(planQuote({ line: `${PLAN_DEBT} ${SESSION_PAID}` })).message).toBe(`${PLAN_DEBT} ${SESSION_PAID}`);
  });

  it("con el copago cobrado no suma «El copago ya está cobrado.» (el server ya dijo «La sesión ya está paga»)", () => {
    const line = `${PLAN_DEBT} ${SESSION_PAID}`;
    expect(generatePromptOf(planQuote({ line }), true).message).toBe(line);
    expect(generatePromptOf(planQuote({ line }), true).message).not.toContain(BOOKING_FEE_COPY.promptCopago);
  });

  it("nunca la línea de la seña por turno, aunque la cotización trajera pagado de antemano (D-CF6-B9)", () => {
    const m = generatePromptOf(planQuote({ prepaidCents: 2_000_00, owedCents: 2_000_00 })).message ?? "";
    expect(m).toBe(PLAN_DEBT);
    expect(m).not.toContain("seña");
  });

  it("plan sin línea del server (fixture viejo o server previo): ninguna línea inventada en el cliente", () => {
    expect(generatePromptOf(planQuote({ line: null })).message).toBeUndefined();
    expect(generatePromptOf(planQuote({ line: undefined }), true).message).toBeUndefined();
  });

  it("un turno suelto pregunta igual que antes (AUS-U4-6b / CZ-$U3), aunque traiga `line`", () => {
    const q = { kind: "NO_SHOW" as const, quoteCents: 5_000_00, prepaidCents: 0, depositAppliedCents: 0, owedCents: 5_000_00 };
    expect(generatePromptOf(q).message).toBeUndefined();
    expect(generatePromptOf({ ...q, scope: "booking", line: "Queda como deuda del paciente: se la cobrás en Recepción." }).message).toBeUndefined();
    expect(generatePromptOf({ ...q, scope: "booking" }, true).message).toBe(BOOKING_FEE_COPY.promptCopago);
    expect(generatePromptOf({ ...q, prepaidCents: 2_000_00, depositAppliedCents: 2_000_00, owedCents: 3_000_00 }).message).toBe(
      BOOKING_FEE_COPY.promptDiscount(2_000_00, 3_000_00)
    );
  });

  it("el componente sigue pasando la cotización (y la nueva de `quoteChanged`) por `generatePromptOf`", () => {
    const src = readFileSync(join(ROOT, "components/agenda/booking-drawer/fee-section.tsx"), "utf8");
    expect(src).toMatch(/generatePromptOf\(quote, data\.copagoCollected/);
    expect(src).toMatch(/quote = r\.quote;/);
  });
});

const view = (o: Partial<BookingFeeView> = {}): BookingFeeView =>
  ({
    id: "fee1",
    bookingId: "bk1",
    patientId: "pat1",
    kind: "NO_SHOW",
    status: "PENDING",
    origin: "STAFF",
    amountCents: 4_000_00,
    depositAppliedCents: 0,
    owedCents: 4_000_00,
    paidVia: null,
    paymentMethod: null,
    paidAt: null,
    waivedAt: null,
    waiveReason: null,
    createdAt: "2026-11-10T14:00:00.000Z",
    updatedAt: "2026-11-10T14:00:00.000Z",
    scheduledFor: "2026-11-10T13:30:00.000Z",
    concept: "Cargo por ausencia del turno del lun 10/11 10:30",
    link: null,
    can: { collect: true, uncollect: false, waive: true, resend: false },
    ...o,
  }) as BookingFeeView;

describe("[CF6-PSM-U-AG2] la sección con un cargo de plan (C-PSM9)", () => {
  const now = new Date("2026-11-12T12:00:00.000Z");
  const props = { busyKey: null, collecting: null, method: null, methodError: null, onAction: noop, onMethod: noop, onCollectConfirm: noop, onCollectCancel: noop, onGenerate: noop };

  it("fila: sin seña descontada ni «Falta cobrar»; las acciones son las del server", () => {
    const v = feeRowView(view(), now);
    expect(v).toMatchObject({ label: BOOKING_FEE_COPY.kindLabel.NO_SHOW, amount: formatARS(4_000_00), status: BOOKING_FEE_COPY.statusLabel.PENDING, tone: "pending" });
    expect(v.details).toEqual([]);
    expect(v.actions).toEqual(["collect", "waive"]);
    expect(v.concept).toBe("Del turno del lun 10/11 10:30");
  });

  it("render: el cargo de plan y, perdonado, «Generar cargo» con el plazo; sin «→» ni copy de la seña", () => {
    const html = wrap(<FeeSectionBody data={{ fees: [view()], generate: null }} now={now} {...props} />);
    expect(html).toContain(esc(FEE_SECTION_COPY.title));
    expect(html).toContain('data-fee-action="collect"');
    expect(html).toContain('data-fee-action="waive"');
    expect(html).not.toContain("seña");
    const generate = { ...planQuote(), deadline: "2026-12-10T13:30:00.000Z" };
    const waived: BookingFeesData = { fees: [view({ status: "WAIVED", owedCents: 0, waiveReason: "manual", waivedAt: "2026-11-11T10:00:00.000Z", can: { collect: false, uncollect: false, waive: false, resend: false } })], generate };
    expect(generateLineOf(waived)).toBe(FEE_SECTION_COPY.generateAgain(formatARS(4_000_00), "10/12"));
    const gen = wrap(<FeeSectionBody data={waived} now={now} {...props} />);
    expect(gen).toContain(esc(FEE_SECTION_COPY.generateAgain(formatARS(4_000_00), "10/12")));
    expect(gen).toContain(`>${BOOKING_FEE_COPY.generate}</button>`);
    expect(gen).not.toContain("→");
  });

  // [CF6-PSM-ZF2-3] ZB-3 / W3-REV-7: perdonar un cargo de plan no habla de la seña por turno (que un turno de plan no tiene).
  it("[CF6-PSM-ZF2-3] perdonar sin seña descontada: «El paciente ya no lo debe.» sin la frase de la seña; con seña, la de siempre", () => {
    const plan = FEE_SECTION_COPY.waiveConfirm("$ 4.000", false);
    expect(plan).toMatchObject({ title: "¿Perdonar el cargo de $ 4.000?", message: "El paciente ya no lo debe.", tone: "danger" });
    expect(FEE_SECTION_COPY.waiveConfirm("$ 4.000").message).toContain("Si había pagado una seña");
    expect(FEE_SECTION_COPY.waiveConfirm("$ 4.000", true).message).toContain("Si había pagado una seña");
    // El llamador decide por la seña descontada del cargo (C-PSM9: 0 en un cargo de plan).
    expect(readFileSync(join(ROOT, "components/agenda/booking-drawer/fee-section.tsx"), "utf8")).toContain(
      "FEE_SECTION_COPY.waiveConfirm(amount, f.depositAppliedCents > 0)"
    );
  });
});

/** Especificadores de import (estáticos, `import type`, `import()` y `dynamic(() => import(...))`) de un archivo. */
function importsOf(rel: string): string[] {
  const src = readFileSync(join(ROOT, rel), "utf8");
  const out = new Set<string>();
  for (const m of src.matchAll(/\bfrom\s+["']([^"']+)["']/g)) out.add(m[1]);
  for (const m of src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) out.add(m[1]);
  for (const m of src.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.add(m[1]);
  return [...out].sort();
}

describe("[CF6-PSM-U-AG3] bytes: el drawer no importa nada nuevo (B.0.5, C-PSM15)", () => {
  const PLAN_MODULE = /plan-(policy|deposit|payment)|\/plans-|plan-pricing/;

  it("fee-section.tsx: los mismos imports que en c306890, nada del plan", () => {
    const got = importsOf("components/agenda/booking-drawer/fee-section.tsx");
    expect(got.filter((s) => PLAN_MODULE.test(s))).toEqual([]);
    expect(got).toEqual(
      [
        "react",
        "@/components/ui/button",
        "@/components/ui/confirm-dialog",
        "@/components/ui/toast",
        "@/hooks/use-save-action",
        "@/components/billing/payment-method-picker",
        "@/lib/booking-fees",
        "@/lib/booking-fees-internal",
        "@/lib/booking-fees-types",
        "@/lib/datetime-ar",
        "@/lib/format",
        "@/lib/payment-method",
        "./styles",
      ].sort()
    );
    // `booking-fees-internal` es server-only: solo se puede importar como tipo.
    const src = readFileSync(join(ROOT, "components/agenda/booking-drawer/fee-section.tsx"), "utf8");
    expect(src).toMatch(/import type \{[^}]*\} from "@\/lib\/booking-fees-internal";/);
  });

  it("billing-rows.tsx: los mismos imports que en c306890, nada del plan", () => {
    const got = importsOf("components/agenda/booking-drawer/billing-rows.tsx");
    expect(got.filter((s) => PLAN_MODULE.test(s))).toEqual([]);
    expect(got).toEqual(
      [
        "react",
        "next/dynamic",
        "@/lib/service-colors",
        "@/lib/format",
        "@/components/layout/tenant-modules-context",
        "@/components/ui/toast",
        "@/components/ui/confirm-dialog",
        "@/components/ui/button",
        "@/lib/bookings",
        "@/lib/capabilities",
        "@prisma/client",
        "@/lib/booking-insurer-defer-logic",
        "@/lib/booking-insurer-defer-types",
        "@/lib/booking-insurer-paid-logic",
        "./copago-payer",
        "@/lib/booking-collect",
        "@/lib/payment-method",
        "@/lib/reception-view-state",
        "./styles",
        "./collect-modal",
        "./types",
        "@/components/billing/insurer-confirm-modal",
      ].sort()
    );
  });
});
