/**
 * [PP-UI-PAY] Lógica pura de la pestaña Pagos (plan §33 §5.1, P3, D-PP-18) y piezas de H-PAY-2.
 *
 * Símbolos reales: `components/portal/payments/payments-logic.ts`, `portalPayErrorMessage` del server de la pestaña y
 * la constante del invitado de `/pagar` (paridad con PAY). TZ=UTC: las fechas tienen que salir en hora AR.
 */
import { describe, it, expect, vi } from "vitest";

// `cache` solo existe en el build react-server de Next; el server de la pestaña lo usa vía la identidad del portal.
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  dayMonth,
  encodePayChoice,
  historyRows,
  isSheetUuid,
  parsePayChoice,
  payableRow,
  paymentReceiptHref,
  paymentStartHref,
  paymentsErrorHref,
  planProgressPct,
  planStatusTag,
  shortWhen,
  turnPhrase,
} from "@/components/portal/payments/payments-logic";
import { clinicPayments } from "@/lib/portal-paths";
import { formatARS } from "@/lib/format";

const ROOT = process.cwd();
const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("[PP-UI-PAY] elección de la hoja (D-PP-18)", () => {
  it("[PP-UI-PAY-U1] ida y vuelta de turno y plan; cualquier otra forma → null", () => {
    const t = { kind: "booking", bookingId: "ck_abc-1", purpose: "DEPOSIT" } as const;
    const p = { kind: "plan", programId: "prog_9" } as const;
    expect(parsePayChoice(encodePayChoice(t))).toEqual(t);
    expect(parsePayChoice(encodePayChoice(p))).toEqual(p);
    expect(parsePayChoice("turno:ck_abc-1:REST")).toEqual({ kind: "booking", bookingId: "ck_abc-1", purpose: "REST" });
    for (const bad of [
      "",
      "plan:",
      "plan:a:b",
      "turno:abc",
      "turno:abc:FULL",
      "turno:abc:DEPOSIT:extra",
      "turno:a/b:REST",
      "plan:../x",
      `plan:${"x".repeat(41)}`,
      "otro:abc",
      null,
      undefined,
      42,
      { kind: "plan" },
      "x".repeat(101),
    ]) {
      expect(parsePayChoice(bad), String(bad)).toBeNull();
    }
    expect(() => encodePayChoice({ kind: "plan", programId: "a:b" })).toThrow(RangeError);
    expect(() => encodePayChoice({ kind: "booking", bookingId: "x", purpose: "FULL" as never })).toThrow(RangeError);
  });

  it("[PP-UI-PAY-U2] sheetUuid: solo un UUID", () => {
    expect(isSheetUuid(UUID)).toBe(true);
    expect(isSheetUuid("no")).toBe(false);
    expect(isSheetUuid(null)).toBe(false);
    expect(isSheetUuid(`${UUID} `)).toBe(false);
  });
});

describe("[PP-UI-PAY] URLs de la pestaña (salen de portal-paths)", () => {
  it("[PP-UI-PAY-U3] POST, comprobante y ?error= cuelgan de clinicPayments, con slug e id codificados", () => {
    expect(paymentStartHref("kine-palermo")).toBe(`${clinicPayments("kine-palermo")}/pagar`);
    expect(paymentReceiptHref("kine-palermo", "ch_1")).toBe(`${clinicPayments("kine-palermo")}/ch_1`);
    expect(paymentReceiptHref("kine-palermo", "a/b?c")).toBe(`${clinicPayments("kine-palermo")}/a%2Fb%3Fc`);
    expect(() => paymentReceiptHref("kine-palermo", "")).toThrow(TypeError);
    expect(paymentsErrorHref("kine-palermo", "plan-in-flight")).toBe(`${clinicPayments("kine-palermo")}?error=plan-in-flight`);
  });
});

describe("[PP-UI-PAY] fechas y filas (hora AR con TZ=UTC)", () => {
  // 02:30Z del 11-nov = 23:30 AR del martes 10-nov.
  const edge = "2026-11-11T02:30:00.000Z";
  const now = new Date("2026-11-12T15:00:00.000Z");

  it("[PP-UI-PAY-U4] shortWhen / dayMonth / turnPhrase usan el día AR", () => {
    expect(shortWhen(edge)).toBe("mar 10/11 23:30");
    expect(dayMonth(edge, now)).toBe("10 nov");
    expect(dayMonth("2025-03-02T15:00:00.000Z", now)).toBe("2 mar 2025");
    expect(turnPhrase(edge, now)).toBe("Turno del martes 10 de noviembre, 23:30.");
    expect(turnPhrase("2026-11-12T21:00:00.000Z", now)).toBe("Turno de hoy, 18:00.");
    expect(turnPhrase("2026-11-13T12:00:00.000Z", now)).toBe("Turno de mañana, 9:00.");
  });

  it("[PP-UI-PAY-U5] historial: el reintegro es otra fila con «+ $», lo más nuevo primero; en proceso se dice", () => {
    const rows = historyRows(
      [
        { id: "a", title: "Seña del turno del vie 10/10 10:00", status: "REFUNDED", amountCents: 600_000, at: "2026-10-08T15:00:00.000Z", refundedAt: "2026-10-13T15:00:00.000Z" },
        { id: "b", title: "Saldo del plan", status: "PAID", amountCents: 1_100_000, at: "2026-10-26T15:00:00.000Z", refundedAt: null },
        { id: "c", title: "Saldo del turno del jue 12/11 10:30", status: "AUTHORIZED", amountCents: 650_000, at: "2026-11-11T15:00:00.000Z", refundedAt: null },
      ],
      now
    );
    expect(rows.map((r) => r.key)).toEqual(["p-c", "p-b", "r-a", "p-a"]);
    expect(rows[0]).toMatchObject({ kind: "payment", sub: "11 nov · Mercado Pago · en proceso", amount: formatARS(650_000) });
    expect(rows[2]).toMatchObject({
      kind: "refund",
      chargeId: "a",
      title: "Reintegro · Seña del turno del vie 10/10 10:00",
      sub: "13 oct · Mercado Pago · hecho",
      amount: `+ ${formatARS(600_000)}`,
    });
    expect(rows[3]).toMatchObject({ kind: "payment", sub: "8 oct · Mercado Pago", amount: formatARS(600_000) });
    for (const r of rows) expect(`${r.title} ${r.sub}`).not.toMatch(/reembolso/i);
  });

  it("[PP-UI-PAY-U7] fila de «Para pagar»: fecha AR, de qué es y el monto mayor que mandó el server", () => {
    const r = payableRow(
      {
        bookingId: "b1",
        scheduledFor: "2026-11-13T13:30:00.000Z",
        isPlan: false,
        options: [
          { purpose: "DEPOSIT", amountCents: 600_000, label: "Pagar la seña" },
          { purpose: "REST", amountCents: 1_250_000, label: "Pagar el turno" },
        ],
      },
      now
    );
    expect(r).toEqual({ title: "Turno del vie 13/11 10:30", sub: "Próximo turno", amount: formatARS(1_250_000) });
    expect(payableRow({ bookingId: "b2", scheduledFor: "2026-11-03T21:00:00.000Z", isPlan: true, options: [{ purpose: "REST", amountCents: 1_100_000, label: "Pagar el turno" }] }, now).sub).toBe(
      "Turno de tu plan · ya atendido"
    );
  });
});

describe("[PP-UI-PAY] plan (P3)", () => {
  it("[PP-UI-PAY-U8] progreso pagado/pactado (entero, tope 100; sin pactado = null) y rótulo del estado", () => {
    expect(planProgressPct(2_200_000, 11_000_000)).toBe(20);
    expect(planProgressPct(0, 11_000_000)).toBe(0);
    expect(planProgressPct(12_000_000, 11_000_000)).toBe(100);
    expect(planProgressPct(100, null)).toBeNull();
    expect(planProgressPct(100, 0)).toBeNull();
    expect(planStatusTag("ACTIVE").label).toBe("En curso");
    expect(planStatusTag("COMPLETED").label).toBe("Terminado");
    expect(planStatusTag("PAUSED").label).toBe("Pausado");
  });
});

describe("[PP-UI-PAY] H-PAY-2 y server de la pestaña", () => {
  it("[PP-UI-PAY-U6] /pagar: la copia de PORTAL_GUEST_CREATOR es la misma de PAY", () => {
    const pay = readFileSync(join(ROOT, "lib/portal-payments-internal.ts"), "utf8");
    const pub = readFileSync(join(ROOT, "lib/public-payment-link.ts"), "utf8");
    const a = /export const PORTAL_GUEST_CREATOR = "([^"]+)"/.exec(pay)?.[1];
    const b = /const PORTAL_GUEST_CREATOR_COPY = "([^"]+)"/.exec(pub)?.[1];
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    // `"use server"`: la copia no se exporta (solo funciones async).
    expect(pub).not.toMatch(/export const PORTAL_GUEST_CREATOR_COPY/);
  });

  it("[PP-UI-PAY-U9] ?error=: solo códigos conocidos tienen copy; texto arbitrario de la URL no se pinta", async () => {
    const { portalPayErrorMessage } = await import("@/lib/portal-payments-page-internal");
    expect(portalPayErrorMessage("in-flight")).toMatch(/pago/i);
    expect(portalPayErrorMessage("changed")).toBe("El monto de este turno cambió. Revisalo y volvé a intentarlo.");
    expect(portalPayErrorMessage("plan-in-flight")).toBeTruthy();
    expect(portalPayErrorMessage("plan-no-account")).toBe("No hay una cuenta de Mercado Pago conectada para cobrar este plan.");
    expect(portalPayErrorMessage("plan-not-payable-status")).toBe("Solo se puede pagar un plan activo o terminado.");
    expect(portalPayErrorMessage("plan-not-found")).toBe("Plan no encontrado.");
    expect(portalPayErrorMessage("plan-busy")).toBeTruthy();
    for (const bad of ["", null, undefined, "<script>", "plan-", "plan-not-payable-x", "constructor", "__proto__", "x".repeat(70)]) {
      expect(portalPayErrorMessage(bad as string), String(bad)).toBeNull();
    }
  });

  /**
   * Lo PROPIO de la isla (la hoja `<dialog>`, `clinic.module.css`, `clinic-format` e íconos ya viajan en las islas del
   * layout del consultorio, `ClinicSwitcher` / `ClinicHeader`, en TODAS sus pantallas: no suman en Pagos). La hoja sola
   * la mide `[PP-UIK16]`; el total de la ruta, `perf:bundle`.
   */
  it("[PP-UI-PAY-U10] la isla de la hoja suma ≤ 2 kB gz propios (sin formatARS, fechas ni portal-paths adentro)", async () => {
    const { build } = await import("esbuild");
    const res = await build({
      entryPoints: [join(ROOT, "components/portal/payments/pay-sheet.tsx")],
      bundle: true,
      minify: true,
      write: false,
      format: "esm",
      outdir: "/tmp/pp-ui-pay-island",
      platform: "browser",
      jsx: "automatic",
      loader: { ".css": "local-css" },
      external: ["react", "react/*", "react-dom", "next", "next/*"],
      alias: { "@": ROOT },
      plugins: [
        {
          name: "shared-with-layout",
          setup(b) {
            b.onResolve({ filter: /^@\/components\/portal\/(ui\/sheet|clinic\/)/ }, (a) => ({ path: a.path, external: true }));
          },
        },
      ],
      logLevel: "silent",
    });
    const js = res.outputFiles.find((o) => o.path.endsWith(".js"))!;
    const gz = gzipSync(Buffer.from(js.contents)).length;
    console.log(`[PP-UI-PAY-U10] pay-sheet ${gz} B gz propios`);
    expect(gz).toBeLessThanOrEqual(2048);
    const src = Buffer.from(js.contents).toString("utf8");
    expect(src).not.toMatch(/Intl\.NumberFormat|es-AR/);
  });
});
