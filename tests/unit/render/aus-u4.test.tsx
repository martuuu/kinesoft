/**
 * [AUS-U4] BC3 W3 · UI del cargo por ausencia fuera de la agenda (wip-20/bc-design-aus.md §E W3, C-AUS5 / C-AUS7 / C-AUS8,
 * C-4B) y el POST «Pagar» del cargo (handoff AUS-P → AUS-U4):
 *  - [AUS-U4-1] `PayChoice` del cargo: `cargo:<feeId>` ida y vuelta; cualquier otra forma → null;
 *  - [AUS-U4-2] `?error=fee-<motivo>` del POST → el copy de `portalFeePayFailureCopy`; un motivo desconocido → null;
 *  - [AUS-U4-3] `startPortalPayment` con `{ kind: "fee" }` va a `startPortalFeePayment` (el monto no viaja) y mapea el
 *    rechazo a `fee-<motivo>`;
 *  - [AUS-U4-4] «Cargos» del portal (puro): fila, «Pagar» solo con `pay.kind === "payable"`, «Te falta pagar» con los
 *    cargos y su desglose (AUS-P-H5);
 *  - [AUS-U4-5] render del portal: la lista «Cargos» con la hoja `cargo:<feeId>` y sin servicio ni profesional (C-AUS8);
 *  - [AUS-U4-6] sección del drawer: filas, botones SOLO de `can.*` (C-AUS7), la pregunta de «Generar cargo» = la del
 *    cierre (C-AUS3), y el módulo solo se importa diferido (§G-4, `/agenda` 179/180);
 *  - [AUS-U4-7] Facturación: la línea del cargo (cobrar / anular / perdonar según permisos y `feeWaiveDecision`), el
 *    parche después de una acción, la OS confirmada cuenta `insurerPaidCents` y «Confirmar» abre el modal de 4B;
 *  - [AUS-U4-8] links del paciente: el link de un cargo lleva su rótulo.
 *
 * Render real con `renderToStaticMarkup` (sin jsdom); se mockean solo las server actions (red/DB). TZ=UTC: las fechas
 * tienen que salir en hora AR.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { ReactElement } from "react";

// `cache` solo existe en el build react-server de Next; el server de la pestaña lo usa vía la identidad del portal.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));

const { proxy, feePay } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
  feePay: { calls: [] as unknown[][], result: { ok: true, checkoutUrl: "https://mp.test/checkout/1", payUrl: "/pagar/x", chargeId: "oc1" } as unknown },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/bookings", () => proxy());
vi.mock("@/lib/booking-fees", () => proxy());
vi.mock("@/lib/payment-links", () => proxy());
vi.mock("@/lib/online-charges-read", () => proxy());
vi.mock("@/lib/portal-payments-internal", async (orig) => ({
  ...(await orig<typeof import("@/lib/portal-payments-internal")>()),
  startPortalFeePayment: async (...args: unknown[]) => {
    feePay.calls.push(args);
    return feePay.result;
  },
}));

import { encodePayChoice, parsePayChoice, feeRow, dueWithFees, PAYMENTS_COPY, type FeeInput } from "@/components/portal/payments/payments-logic";
import { FeesList, PaymentsSummary } from "@/components/portal/payments/payments-view";
import { portalPayErrorMessage, startPortalPayment } from "@/lib/portal-payments-page-internal";
import { portalFeePayFailureCopy, PORTAL_FEE_SERVER_COPY } from "@/lib/portal-payments-internal";
import { PORTAL_FEE_COPY } from "@/lib/portal-payments-logic";
import {
  FEE_SECTION_COPY,
  FeeSectionBody,
  arShortDateTime,
  feeRowView,
  generateLineOf,
  shortConcept,
  feeSectionHasContent,
  generatePromptOf,
} from "@/components/agenda/booking-drawer/fee-section";
import { FACT_FEE_COPY, FACT_MONEY_COPY, FacturacionView, FeeCell, depositHeldByFee, factFeeView, feeAfter, rowMoneyWanted } from "@/components/patients/profile/views/facturacion-view";
import { FEE_LINK_TAG, PatientLinksBody, isFeeLink } from "@/components/payments/patient-links-list";
import { ToastProvider } from "@/components/ui/toast";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { BOOKING_FEE_COPY } from "@/lib/booking-fees-types";
import { capabilitiesFor } from "@/lib/capabilities";
import { formatARS } from "@/lib/format";
import type { BookingFeeView, BookingFeesData } from "@/lib/booking-fees-internal";
import type { OnlineChargeView } from "@/lib/online-payments-types";
import type { PortalAccountDTO } from "@/lib/portal-account-types";
import type { PatientBookingFeeView } from "@/lib/patients-profile-internal";
import type { PatientBookingFull } from "@/lib/patients-types";

const ROOT = process.cwd();
const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const noop = () => {};
const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
/** Nombres que nunca pueden aparecer en lo que ve el paciente (C-AUS8). */
const PHI = ["Kinesiología", "Ana Pérez", "Lumbalgia"];

// ── Portal ──────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("[AUS-U4] POST «Pagar» del cargo (portal)", () => {
  it("[AUS-U4-1] `cargo:<feeId>` ida y vuelta; formas inválidas → null; un id inválido no se codifica", () => {
    const f = { kind: "fee", feeId: "ck_fee-1" } as const;
    expect(encodePayChoice(f)).toBe("cargo:ck_fee-1");
    expect(parsePayChoice(encodePayChoice(f))).toEqual(f);
    for (const bad of ["cargo:", "cargo:a:b", "cargo:a b", "cargo:" + "x".repeat(41), "fee:ck1", "CARGO:ck1"]) expect(parsePayChoice(bad)).toBeNull();
    expect(() => encodePayChoice({ kind: "fee", feeId: "a:b" })).toThrow(RangeError);
    // Las elecciones de antes no cambian.
    expect(parsePayChoice("plan:prog_9")).toEqual({ kind: "plan", programId: "prog_9" });
    expect(parsePayChoice("turno:bk_1:REST")).toEqual({ kind: "booking", bookingId: "bk_1", purpose: "REST" });
  });

  it("[AUS-U4-2] `?error=fee-<motivo>` → copy del server; motivo desconocido o heredado del prototipo → null", () => {
    for (const r of Object.keys(PORTAL_FEE_SERVER_COPY)) expect(portalPayErrorMessage(`fee-${r}`)).toBe(portalFeePayFailureCopy(r as never));
    for (const r of Object.keys(PORTAL_FEE_COPY.unavailable)) expect(portalPayErrorMessage(`fee-${r}`)).toBe(PORTAL_FEE_COPY.unavailable[r as keyof typeof PORTAL_FEE_COPY.unavailable]);
    expect(portalPayErrorMessage("fee-nope")).toBeNull();
    expect(portalPayErrorMessage("fee-constructor")).toBeNull();
    expect(portalPayErrorMessage("fee-__proto__")).toBeNull();
    // Los códigos de antes siguen iguales.
    expect(portalPayErrorMessage("plan-busy")).toContain("otro pago de este plan");
  });

  it("[AUS-U4-3] `startPortalPayment` con un cargo delega en `startPortalFeePayment` sin monto y mapea el rechazo", async () => {
    feePay.calls.length = 0;
    feePay.result = { ok: true, checkoutUrl: "https://mp.test/checkout/1", payUrl: "/pagar/x", chargeId: "oc1" };
    const now = new Date("2026-11-14T13:00:00Z");
    await expect(startPortalPayment("consultorio", { kind: "fee", feeId: "fee1" }, UUID, now)).resolves.toEqual({ ok: true, checkoutUrl: "https://mp.test/checkout/1" });
    expect(feePay.calls).toEqual([["consultorio", { feeId: "fee1", sheetUuid: UUID }, now]]);
    feePay.result = { ok: false, reason: "in-flight", message: "x" };
    await expect(startPortalPayment("consultorio", { kind: "fee", feeId: "fee1" }, UUID, now)).resolves.toEqual({ ok: false, code: "fee-in-flight" });
    expect(portalPayErrorMessage("fee-in-flight")).toBe(PORTAL_FEE_COPY.unavailable["in-flight"]);
  });
});

const fee = (o: Partial<FeeInput> = {}): FeeInput => ({
  feeId: "fee1",
  title: "Cargo por ausencia del turno del lun 9/11 10:30",
  kind: "NO_SHOW",
  status: "PENDING",
  paidWith: null,
  amountCents: 5_000_00,
  depositAppliedCents: 0,
  owedCents: 5_000_00,
  pay: { kind: "payable", amountCents: 5_000_00, label: PORTAL_FEE_COPY.pay },
  ...o,
});

describe("[AUS-U4] «Cargos» del estado de cuenta del portal", () => {
  it("[AUS-U4-4] fila PENDING con «Pagar» (`cargo:<id>`, monto del server), sin «Pagar» si no se ofrece, PAID por cómo se pagó", () => {
    const p = feeRow(fee({ depositAppliedCents: 2_000_00, owedCents: 3_000_00, pay: { kind: "payable", amountCents: 3_000_00, label: PORTAL_FEE_COPY.pay } }))!;
    expect(p).toMatchObject({ tone: "pending", amount: formatARS(3_000_00), pay: { choice: "cargo:fee1", amount: formatARS(3_000_00), label: PORTAL_FEE_COPY.pay }, note: null });
    expect(p.sub).toContain(PAYMENTS_COPY.feeDiscounted(formatARS(2_000_00)));
    const u = feeRow(fee({ pay: { kind: "unavailable", reason: "no-online", message: PORTAL_FEE_COPY.unavailable["no-online"] } }))!;
    expect(u.pay).toBeNull();
    expect(u.note).toBe(PORTAL_FEE_COPY.unavailable["no-online"]);
    expect(feeRow(fee({ status: "PAID", paidWith: "prepaid", owedCents: 0 }))!.sub).toContain(PORTAL_FEE_COPY.status.prepaid);
    expect(feeRow(fee({ status: "PAID", paidWith: "online", owedCents: 0 }))!).toMatchObject({ tone: "paid", pay: null, amount: formatARS(5_000_00) });
    expect(feeRow(fee({ status: "WAIVED", owedCents: 0 }))).toBeNull();
    // «Te falta pagar» = lo atendido + lo que se debe de cargos (los dos del server); sin cargos, como antes.
    expect(dueWithFees(1_000_00, 3_000_00)).toEqual({ totalCents: 4_000_00, split: true, feesOnly: false });
    expect(dueWithFees(1_000_00, 0)).toEqual({ totalCents: 1_000_00, split: false, feesOnly: false });
    expect(dueWithFees(0, undefined)).toEqual({ totalCents: 0, split: false, feesOnly: false });
    // ZB-12 (ZF2): solo cargos = sin desglose de una fila y con su propio subtítulo.
    expect(dueWithFees(0, 2_000_00)).toEqual({ totalCents: 2_000_00, split: false, feesOnly: true });
  });

  it("[AUS-U4-5] render: «Cargos» con la hoja del cargo, el aviso si no se paga online y el total con su desglose; sin PHI", () => {
    const html = renderToStaticMarkup(
      <FeesList
        action="/portal/c/consultorio/pagos/pagar"
        fees={[fee(), fee({ feeId: "fee2", pay: { kind: "unavailable", reason: "no-account", message: PORTAL_FEE_COPY.unavailable["no-account"] } }), fee({ feeId: "fee3", status: "WAIVED" })]}
      />
    );
    expect(html).toContain(PAYMENTS_COPY.fees);
    expect(html).toContain('data-pay-sheet="fee-fee1"');
    expect(html).not.toContain('data-pay-sheet="fee-fee2"');
    expect(html).toContain(PORTAL_FEE_COPY.unavailable["no-account"]);
    expect(html).not.toContain('data-fee="fee3"');
    for (const w of PHI) expect(html).not.toContain(w);
    expect(renderToStaticMarkup(<FeesList action="/x" fees={[]} />)).toBe("");

    const account = { totals: { pendingCents: 1_000_00, overpaidCents: 0 }, looseBookings: [], plans: [] } as unknown as PortalAccountDTO;
    const sum = renderToStaticMarkup(<PaymentsSummary account={account} onlineOpen feesOwedCents={3_000_00} />);
    expect(sum).toContain(formatARS(4_000_00));
    expect(sum).toContain(PAYMENTS_COPY.feeDueRow);
    expect(sum).toContain(PAYMENTS_COPY.dueSubWithFees);
    const only = renderToStaticMarkup(
      <PaymentsSummary account={{ ...account, totals: { pendingCents: 0, overpaidCents: 0 } } as PortalAccountDTO} onlineOpen feesOwedCents={2_000_00} />
    );
    expect(only).toContain(formatARS(2_000_00));
    expect(only).not.toContain("data-fees-split");
    expect(only).toContain(PAYMENTS_COPY.dueSubFeesOnly);
    // Sin cargos, igual que antes de BC3.
    const old = renderToStaticMarkup(<PaymentsSummary account={account} onlineOpen />);
    expect(old).toContain(formatARS(1_000_00));
    expect(old).not.toContain(PAYMENTS_COPY.feeDueRow);
  });
});

// ── Drawer ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const view = (o: Partial<BookingFeeView> = {}): BookingFeeView => ({
  id: "fee1",
  bookingId: "bk1",
  patientId: "pat1",
  kind: "NO_SHOW",
  status: "PENDING",
  origin: "STAFF",
  amountCents: 5_000_00,
  depositAppliedCents: 0,
  owedCents: 5_000_00,
  paidVia: null,
  paymentMethod: null,
  paidAt: null,
  waivedAt: null,
  waiveReason: null,
  createdAt: "2026-11-10T13:30:00.000Z",
  updatedAt: "2026-11-10T13:30:00.000Z",
  scheduledFor: "2026-11-10T13:30:00.000Z",
  concept: "Cargo por ausencia del turno del lun 10/11 10:30",
  link: null,
  can: { collect: false, uncollect: false, waive: false, resend: false },
  ...o,
});

describe("[AUS-U4] sección del cargo del drawer", () => {
  const now = new Date("2026-11-11T12:00:00Z");

  it("[AUS-U4-6a] fila: título, estado, lo descontado, lo que falta, el link (hora AR) y SOLO los botones de `can.*`", () => {
    const v = feeRowView(
      view({
        depositAppliedCents: 2_000_00,
        owedCents: 3_000_00,
        // 17/11 23:30 AR = 18/11 02:30 UTC.
        link: { chargeId: "oc1", status: "ACTIVE", url: "https://app.test/pagar/t", expiresAt: "2026-11-18T02:30:00.000Z" },
        can: { collect: true, uncollect: false, waive: true, resend: true },
      }),
      now
    );
    expect(v.title).toBe(`${BOOKING_FEE_COPY.kindLabel.NO_SHOW} · ${formatARS(5_000_00)}`);
    expect(v.status).toBe(BOOKING_FEE_COPY.statusLabel.PENDING);
    expect(v.details).toEqual([
      FEE_SECTION_COPY.discounted(formatARS(2_000_00)),
      FEE_SECTION_COPY.owed(formatARS(3_000_00)),
      FEE_SECTION_COPY.linkUntil("17/11 23:30"),
    ]);
    expect(v.actions).toEqual(["collect", "waive", "resend", "copy"]);
    expect(arShortDateTime("2026-11-18T02:30:00.000Z")).toBe("17/11 23:30");
    // Link vencido: lo dice y ofrece reenviar (si el server lo habilita), sin «Copiar».
    const exp = feeRowView(view({ link: { chargeId: "oc1", status: "EXPIRED", url: null, expiresAt: "2026-11-10T00:00:00.000Z" }, can: { collect: false, uncollect: false, waive: false, resend: true } }), now);
    expect(exp.details).toContain(FEE_SECTION_COPY.linkExpired);
    expect(exp.actions).toEqual(["resend"]);
    // Cobrado a mano: medio y día AR; perdonado: el motivo.
    const paid = feeRowView(view({ status: "PAID", owedCents: 0, paidVia: "MANUAL", paymentMethod: "CASH", paidAt: "2026-11-11T02:00:00.000Z", can: { collect: false, uncollect: true, waive: false, resend: false } }), now);
    expect(paid).toMatchObject({ tone: "paid", status: BOOKING_FEE_COPY.statusLabel.PAID, actions: ["uncollect"] });
    expect(paid.details[0]).toMatch(/^En el consultorio · .+, el 10\/11$/); // ZB-18e
    const waived = feeRowView(view({ status: "WAIVED", owedCents: 0, waiveReason: "reactivated", waivedAt: "2026-11-11T10:00:00.000Z" }), now);
    expect(waived).toMatchObject({ tone: "waived", status: BOOKING_FEE_COPY.waiveReasonLabel.reactivated, actions: [] });
  });

  it("[AUS-U4-6b] «Generar cargo» pregunta lo mismo que el cierre (C-AUS3) y la sección sin nada no ocupa lugar", () => {
    const q = { kind: "NO_SHOW" as const, quoteCents: 5_000_00, prepaidCents: 0, depositAppliedCents: 0, owedCents: 5_000_00 };
    expect(generatePromptOf(q)).toEqual({ title: BOOKING_FEE_COPY.promptTitle(5_000_00), message: undefined, confirmLabel: BOOKING_FEE_COPY.generate });
    expect(generatePromptOf({ ...q, prepaidCents: 2_000_00, depositAppliedCents: 2_000_00, owedCents: 3_000_00 }).message).toBe(BOOKING_FEE_COPY.promptDiscount(2_000_00, 3_000_00));
    expect(generatePromptOf({ ...q, quoteCents: 1_000_00, prepaidCents: 2_000_00, depositAppliedCents: 1_000_00, owedCents: 0 }).message).toBe(BOOKING_FEE_COPY.promptRetained(2_000_00));
    expect(feeSectionHasContent(null)).toBe(false);
    expect(feeSectionHasContent({ fees: [], generate: null })).toBe(false);
    expect(feeSectionHasContent({ fees: [], generate: { ...q, deadline: "2026-12-10T13:30:00.000Z" } })).toBe(true);
  });

  it("[AUS-U4-6c] render: botones solo de `can.*`, «Generar cargo» con su plazo, el picker de medio al cobrar", () => {
    const data: BookingFeesData = {
      fees: [view({ can: { collect: true, uncollect: false, waive: false, resend: false } }), view({ id: "fee0", status: "WAIVED", owedCents: 0, waiveReason: "manual" })],
      generate: null,
    };
    const props = { busyKey: null, collecting: null, method: null, methodError: null, onAction: noop, onMethod: noop, onCollectConfirm: noop, onCollectCancel: noop, onGenerate: noop };
    const html = wrap(<FeeSectionBody data={data} now={now} {...props} />);
    expect(html).toContain(FEE_SECTION_COPY.title);
    expect(html).toContain('data-fee-action="collect"');
    for (const a of ["uncollect", "waive", "resend", "copy"]) expect(html).not.toContain(`data-fee-action="${a}"`);
    expect(html).toContain(BOOKING_FEE_COPY.waiveReasonLabel.manual);
    expect(html).not.toContain("→");
    const open = wrap(<FeeSectionBody data={data} now={now} {...props} collecting="fee1" />);
    expect(open).toContain('data-fee-collect="fee1"');
    expect(open).toContain(`${FEE_SECTION_COPY.collectConfirm} · ${formatARS(5_000_00)}`);
    const gen = wrap(
      <FeeSectionBody
        data={{ fees: [], generate: { kind: "NO_SHOW", quoteCents: 5_000_00, prepaidCents: 0, depositAppliedCents: 0, owedCents: 5_000_00, deadline: "2026-12-10T13:30:00.000Z" } }}
        now={now}
        {...props}
      />
    );
    expect(gen).toContain(BOOKING_FEE_COPY.generate);
    expect(gen).toContain(FEE_SECTION_COPY.generateNone(formatARS(5_000_00), "10/12"));
    // ZB-8: el botón de la fila REGISTRA el cobro («Cobrar» es el del diálogo que crea la deuda).
    expect(html).toContain(`>${FEE_SECTION_COPY.collectConfirm}</button>`);
  });

  it("[AUS-ZF2-1] ZB-9/18: después de perdonar no vuelve a preguntar «¿Cobrar…?»; concepto corto, «Falta cobrar» solo con seña, mono solo en el monto", () => {
    const generate = { kind: "NO_SHOW" as const, quoteCents: 5_000_00, prepaidCents: 0, depositAppliedCents: 0, owedCents: 5_000_00, deadline: "2026-12-10T13:30:00.000Z" };
    const waivedData: BookingFeesData = { fees: [view({ status: "WAIVED", owedCents: 0, waiveReason: "manual" })], generate };
    expect(generateLineOf(waivedData)).toBe(FEE_SECTION_COPY.generateAgain(formatARS(5_000_00), "10/12"));
    expect(generateLineOf({ fees: [], generate })).toBe(FEE_SECTION_COPY.generateNone(formatARS(5_000_00), "10/12"));
    expect(generateLineOf({ fees: [], generate: null })).toBeNull();
    const props = { busyKey: null, collecting: null, method: null, methodError: null, onAction: noop, onMethod: noop, onCollectConfirm: noop, onCollectCancel: noop, onGenerate: noop };
    const html = wrap(<FeeSectionBody data={waivedData} now={now} {...props} />);
    expect(html).not.toContain(BOOKING_FEE_COPY.promptTitle(5_000_00));
    const plain = feeRowView(view({ can: { collect: true, uncollect: false, waive: false, resend: false } }), now);
    expect(plain.concept).toBe("Del turno del lun 10/11 10:30");
    expect(shortConcept("Cargo por ausencia del turno del lun 10/11 10:30")).toBe("Del turno del lun 10/11 10:30");
    expect(plain.details).toEqual([]);
    expect(plain).toMatchObject({ label: BOOKING_FEE_COPY.kindLabel.NO_SHOW, amount: formatARS(5_000_00) });
    const row = wrap(<FeeSectionBody data={{ fees: [view({})], generate: null }} now={now} {...props} />);
    expect(row).toContain(`<span class="k-mono">${formatARS(5_000_00)}</span>`);
    expect(FEE_SECTION_COPY.waiveConfirm("$ 1").message).not.toMatch(/reglas de siempre/);
  });

  it("[AUS-U4-6d] presupuesto: `fee-section` es cliente y NADIE la importa estático (solo `import()` / `next/dynamic`)", () => {
    const src = readFileSync(join(ROOT, "components/agenda/booking-drawer/fee-section.tsx"), "utf8");
    expect(src.startsWith('"use client";')).toBe(true);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (name === "node_modules" || name.startsWith(".")) continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|mjs)$/.test(name)) {
          const text = readFileSync(p, "utf8");
          if (/^\s*import\s[^;]*from\s+["'][^"']*booking-drawer\/fee-section["']/m.test(text) || /^\s*import\s[^;]*from\s+["']\.\/fee-section["']/m.test(text)) {
            // `import type` no baja código.
            if (!/^\s*import\s+type\s/m.test(text.match(/^\s*import\s[^;]*fee-section["'];?/m)?.[0] ?? "")) offenders.push(relative(ROOT, p));
          }
        }
      }
    };
    for (const d of ["app", "components", "hooks", "lib"]) walk(join(ROOT, d));
    expect(offenders).toEqual([]);
  });
});

// ── Facturación ─────────────────────────────────────────────────────────────────────────────────────────────────────

const pfee = (o: Partial<PatientBookingFeeView> = {}): PatientBookingFeeView => ({
  id: "fee1",
  kind: "NO_SHOW",
  status: "PENDING",
  origin: "STAFF",
  amountCents: 5_000_00,
  depositAppliedCents: 0,
  owedCents: 5_000_00,
  paidVia: null,
  paymentMethod: null,
  paidAt: null,
  waivedAt: null,
  waiveReason: null,
  practitionerId: "pr_1",
  createdAt: new Date("2026-11-10T13:30:00Z"),
  updatedAt: "2026-11-10T13:30:00.000Z",
  ...o,
});

let seq = 0;
function booking(over: Partial<PatientBookingFull> & { fee?: PatientBookingFeeView | null } = {}): PatientBookingFull & { fee?: PatientBookingFeeView | null } {
  seq += 1;
  return {
    id: `bk_${seq}`,
    tenantId: "t1",
    patientId: "pat_1",
    serviceId: "svc_1",
    practitionerId: "pr_1",
    practitionerName: "Ana Pérez",
    status: "NO_SHOW",
    paymentStatus: "UNPAID",
    copagoPaymentMethod: null,
    copagoCollectedById: null,
    onlineDepositCents: 0,
    insurerPaidAt: null,
    insurerPaidCents: null,
    copagoInsurerAt: null,
    copagoInsurerCents: null,
    durationMin: 45,
    programId: null,
    sessionId: null,
    serviceName: "Kinesiología",
    obraSocial: "Particular",
    copagoCents: 600_000,
    osAmountCents: 0,
    updatedAt: new Date("2026-11-10T13:30:00Z"),
    scheduledFor: new Date("2026-11-10T13:30:00Z"),
    title: null,
    notes: null,
    idempotencyKey: `idem_${seq}`,
    ...over,
  } as unknown as PatientBookingFull & { fee?: PatientBookingFeeView | null };
}
const access = (role: "ASSISTANT" | "BILLING" | "PRACTITIONER" | "OWNER", practitionerId: string | null = null) => ({
  capabilities: [...capabilitiesFor(role)],
  practitionerId,
});

describe("[AUS-U4] Facturación del perfil: cargo por ausencia y OS con monto", () => {
  it("[AUS-U4-7a] la línea del cargo según permisos (C-AUS7) y `feeWaiveDecision`", () => {
    const all = { canCollect: true, canDecide: true };
    expect(factFeeView(pfee(), all)).toMatchObject({ tone: "pending", actions: ["collect", "waive"], detail: FACT_FEE_COPY.owed(formatARS(5_000_00)) });
    expect(factFeeView(pfee(), { canCollect: true, canDecide: false }).actions).toEqual(["collect"]);
    expect(factFeeView(pfee(), { canCollect: false, canDecide: true }).actions).toEqual(["waive"]);
    expect(factFeeView(pfee({ depositAppliedCents: 2_000_00, owedCents: 3_000_00 }), all).detail).toBe(FACT_FEE_COPY.discountedOwed(formatARS(2_000_00), formatARS(3_000_00)));
    // Cobrado a mano: «Anular cobro» (perdonar exige anular antes); por la seña: perdonar; por MP: nada (Cobros).
    expect(factFeeView(pfee({ status: "PAID", owedCents: 0, paidVia: "MANUAL", paymentMethod: "CASH" }), all).actions).toEqual(["uncollect"]);
    expect(factFeeView(pfee({ status: "PAID", owedCents: 0, paidVia: "DEPOSIT", depositAppliedCents: 5_000_00 }), all).actions).toEqual(["waive"]);
    const online = factFeeView(pfee({ status: "PAID", owedCents: 0, paidVia: "ONLINE" }), all);
    expect(online.actions).toEqual([]);
    expect(online.detail).toContain(FACT_FEE_COPY.onlineRefund);
    expect(factFeeView(pfee({ status: "WAIVED", owedCents: 0, waiveReason: "refunded" }), all)).toMatchObject({ tone: "waived", status: BOOKING_FEE_COPY.waiveReasonLabel.refunded, actions: [] });
    expect(factFeeView(pfee({ kind: "LATE_CANCEL" }), all).label).toBe(FACT_FEE_COPY.label("LATE_CANCEL", formatARS(5_000_00)));
  });

  it("[AUS-U4-7b] el parche después de una acción no mueve montos", () => {
    const now = new Date("2026-11-11T12:00:00Z");
    expect(feeAfter(pfee(), "collect", { updatedAt: "u2", method: "CASH", now })).toMatchObject({ status: "PAID", paidVia: "MANUAL", paymentMethod: "CASH", owedCents: 0, amountCents: 5_000_00, updatedAt: "u2" });
    expect(feeAfter(pfee({ status: "PAID", paidVia: "MANUAL", owedCents: 0, depositAppliedCents: 1_000_00 }), "uncollect", { updatedAt: "u3" })).toMatchObject({ status: "PENDING", paidVia: null, owedCents: 4_000_00 });
    expect(feeAfter(pfee(), "waive", { updatedAt: "u4", now })).toMatchObject({ status: "WAIVED", waiveReason: "manual", owedCents: 0 });
  });

  it("[AUS-U4-7c] render: el ausente con cargo aparece con su línea; la Secretaria cobra pero no perdona; el profesional del cargo perdona", () => {
    const b = booking({ fee: pfee() });
    const sec = wrap(<FacturacionView bookings={[b]} loading={false} patchBooking={noop} billingAccess={access("ASSISTANT")} />);
    expect(sec).toContain('data-testid="fact-fee"');
    expect(sec).toContain(FACT_FEE_COPY.label("NO_SHOW", formatARS(5_000_00)));
    expect(sec).toContain('data-fee-action="collect"');
    expect(sec).not.toContain('data-fee-action="waive"');
    const own = wrap(<FacturacionView bookings={[b]} loading={false} patchBooking={noop} billingAccess={access("PRACTITIONER", "pr_1")} />);
    expect(own).toContain('data-fee-action="waive"');
    const other = wrap(<FacturacionView bookings={[b]} loading={false} patchBooking={noop} billingAccess={access("PRACTITIONER", "pr_2")} />);
    expect(other).not.toContain('data-fee-action="waive"');
    // Sin cargo, la fila del ausente sin plata no se lista (como antes).
    const none = wrap(<FacturacionView bookings={[booking()]} loading={false} patchBooking={noop} billingAccess={access("ASSISTANT")} />);
    expect(none).not.toContain('data-testid="fact-fee"');
    // El cargo cobrado suma en «Cargos percibidos».
    const paid = wrap(
      <FacturacionView bookings={[booking({ fee: pfee({ status: "PAID", owedCents: 0, paidVia: "MANUAL", paymentMethod: "CASH" }) })]} loading={false} patchBooking={noop} billingAccess={access("ASSISTANT")} />
    );
    expect(paid).toContain(FACT_FEE_COPY.summary);
    const cell = renderToStaticMarkup(<FeeCell view={factFeeView(pfee(), { canCollect: true, canDecide: true })} pending onAction={noop} />);
    expect(cell).toContain("disabled");
  });

  it("[AUS-U4-7d] 4B: la OS confirmada con monto muestra lo que pagó; «Confirmar» va al modal (no al toggle viejo)", () => {
    const os = booking({ status: "COMPLETED", obraSocial: "OSDE", osAmountCents: 20_000_00, insurerPaidAt: new Date("2026-11-11T12:00:00Z"), insurerPaidCents: 18_000_00 } as Partial<PatientBookingFull>);
    const html = wrap(<FacturacionView bookings={[os]} loading={false} patchBooking={noop} billingAccess={access("OWNER", "pr_1")} />);
    expect(html).toContain(formatARS(18_000_00));
    const src = readFileSync(join(ROOT, "components/patients/profile/views/facturacion-view.tsx"), "utf8");
    // Diferido (trae MoneyInput y las actions de 4B) y montado al primer «Confirmar».
    expect(src).toMatch(/dynamic\(\(\) => import\("@\/components\/billing\/insurer-confirm-modal"\)/);
    expect(src).not.toMatch(/^import[^;]*insurer-confirm-modal/m);
    expect(src).toMatch(/if \(next\) \{\s*setInsurerMounted\(true\);\s*setInsurerFor\(b\);/);
  });
});

// ── Links del paciente ──────────────────────────────────────────────────────────────────────────────────────────────

describe("[AUS-U4] links del paciente", () => {
  it("[AUS-U4-8] el link de un cargo lleva el rótulo «Cargo por ausencia»; los demás, como antes", () => {
    const base: OnlineChargeView = {
      id: "oc1",
      origin: "LINK",
      kind: "FREE",
      status: "ACTIVE",
      statusLabel: "Pendiente de pago",
      amountCents: 5_000_00,
      concept: "Cargo por ausencia del turno del lun 10/11 10:30",
      createdAt: "2026-11-10T13:30:00.000Z",
      expiresAt: "2026-11-17T13:30:00.000Z",
      practitionerName: "Ana Pérez",
      accountKind: "PRACTITIONER",
      receipt: null,
      link: { url: "https://app.test/pagar/t", canCancel: true, canResend: true },
      notices: [],
    };
    const fee = { ...base, source: "fee" } as unknown as OnlineChargeView;
    expect(isFeeLink(fee)).toBe(true);
    expect(isFeeLink({ ...base, source: "link" })).toBe(false);
    expect(isFeeLink(base)).toBe(false);
    const props = { loading: false, error: null, canCreate: false, busyId: null, onNew: noop, onCopy: noop, onResend: noop, onCancel: noop, onReceipt: noop };
    const html = renderToStaticMarkup(<PatientLinksBody rows={[fee, { ...base, id: "oc2", concept: "Sesión de octubre" }]} {...props} />);
    expect(html.split("data-fee-link").length - 1).toBe(1);
    expect(html).toContain(FEE_LINK_TAG);
  });
});

describe("[AUS-ZF2-10] Facturación: la seña retenida por el cargo no ofrece «Imputar o reintegrar» (ZB-6)", () => {
  const row = { status: "CANCELLED", paymentStatus: "UNPAID", onlineDepositCents: 3_000_00, copagoPaymentMethod: null, copagoCollectedById: null } as const;
  it("con un cargo vivo (o cobrado) que descontó la seña: no; perdonado o sin descuento: como antes", () => {
    expect(rowMoneyWanted(row)).toBe(true);
    expect(rowMoneyWanted({ ...row, fee: { status: "PENDING", depositAppliedCents: 3_000_00 } })).toBe(false);
    expect(rowMoneyWanted({ ...row, fee: { status: "PAID", depositAppliedCents: 3_000_00 } })).toBe(false);
    expect(rowMoneyWanted({ ...row, fee: { status: "WAIVED", depositAppliedCents: 3_000_00 } })).toBe(true);
    expect(rowMoneyWanted({ ...row, fee: { status: "PENDING", depositAppliedCents: 0 } })).toBe(true);
    expect(depositHeldByFee({ fee: { status: "PENDING", depositAppliedCents: 1 } })).toBe(true);
    expect(depositHeldByFee({ fee: null })).toBe(false);
    expect(FACT_MONEY_COPY.depositHeld).toBe("Seña retenida por el cargo por ausencia");
  });
});
