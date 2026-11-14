/**
 * [AUS-U2] BC3 W3 · Recepción y Sala (C-AUS9, C-AUS3; `wip-20/bc-design-aus.md` §F «[AUS-U*] (render)»):
 * chip «Debe $X» desde `getPatientFeeDues`, FUERA de la grilla de /agenda; modal de cobro diferido (≤ 10 cargos, con
 * medio); «Ausente» desde Recepción/Sala con la pregunta del cargo DESPUÉS de que la llamada vuelve (hook de AUS-U1).
 *
 * Render estático (sin DOM): los clics no se simulan; lo que pasa al tocar se prueba en las funciones que la vista usa.
 * Fechas con offset AR explícito.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

vi.mock("@/lib/booking-fees", () => ({ getPatientFeeDues: vi.fn(), getPatientFeesToCollect: vi.fn(), collectBookingFee: vi.fn() }));
vi.mock("@/lib/bookings", () => ({ markReceptionAction: vi.fn(), setBookingCopagoPaid: vi.fn() }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), show: vi.fn(), dismiss: vi.fn() }),
}));

import {
  FEE_DUES_MAX_PATIENTS,
  FeeDueChip,
  feeDueChipLabel,
  feeDueOf,
  feeDuePatientIds,
  receptionActionWithFee,
  useReceptionFeeAsk,
} from "@/components/agenda/reception/fee-due-chip";
import { ReceptionRow } from "@/components/agenda/reception/reception-row";
import { FeeCollectBody, collectableFees, selectedOwedCents } from "@/components/billing/fee-collect-modal";
import { deskRowSig } from "@/components/sala/desk/desk-list";
import { FEE_PROMPT_COPY } from "@/components/agenda/booking-drawer/fee-prompt-copy";
import { BOOKING_FEE_COPY, FEE_COLLECT_MODAL_MAX, PATIENT_FEE_DUES_MAX, type FeeDecision, type FeePrompt } from "@/lib/booking-fees-types";
import type { BookingFeeView } from "@/lib/booking-fees-internal";
import type { BookingDTO } from "@/components/agenda/agenda-utils";
import type { ReceptionDayEntry } from "@/lib/reception-view-state";
import type { DeskEntry } from "@/lib/reception-desk-state";

const DAY = "2026-11-16";
const iso = (h: string) => new Date(`${DAY}T${h}:00-03:00`).toISOString();
const NOW = new Date(`${DAY}T10:00:00-03:00`);

function dto(over: Partial<BookingDTO> = {}): BookingDTO {
  return {
    id: "b1",
    scheduledFor: iso("09:00"),
    durationMin: 45,
    status: "CONFIRMED",
    serviceId: "s",
    serviceName: "Kinesiología lumbar",
    serviceColor: "#3d74b5",
    practitionerId: "p1",
    patientId: "pat-1",
    patientName: "Ana Gómez",
    patientCondition: null,
    obraSocial: "Particular",
    copagoCents: 0,
    updatedAt: iso("08:00"),
    notes: null,
    title: null,
    description: null,
    patientAccess: "full",
    arrivedAt: null,
    attendingAt: null,
    calledAt: null,
    paymentStatus: "UNPAID",
    ...over,
  } as BookingDTO;
}

function prompt(quoteCents: number, over: Partial<FeePrompt> = {}): FeePrompt {
  return {
    bookingId: "b1",
    kind: "NO_SHOW",
    quoteCents,
    prepaidCents: 0,
    depositAppliedCents: 0,
    owedCents: quoteCents,
    title: BOOKING_FEE_COPY.promptTitle(quoteCents),
    line: null,
    chargeLabel: BOOKING_FEE_COPY.charge,
    skipLabel: BOOKING_FEE_COPY.skip,
    ...over,
  };
}

function fee(id: string, over: Partial<BookingFeeView> = {}): BookingFeeView {
  return {
    id,
    bookingId: `bk-${id}`,
    patientId: "pat-1",
    kind: "NO_SHOW",
    status: "PENDING",
    origin: "STAFF",
    amountCents: 300_000,
    depositAppliedCents: 0,
    owedCents: 300_000,
    paidVia: null,
    paymentMethod: null,
    paidAt: null,
    waivedAt: null,
    waiveReason: null,
    createdAt: iso("09:10"),
    updatedAt: iso("09:10"),
    scheduledFor: iso("09:00"),
    concept: "Cargo por ausencia del turno del lun 16/11 09:00",
    link: null,
    can: { collect: true, uncollect: false, waive: false, resend: false },
    ...over,
  };
}

const ROOT = process.cwd();
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(n)) out.push(p);
  }
  return out;
}
/** Imports ESTÁTICOS de valor (sin `import type` ni `import()`). */
function staticImports(src: string): string[] {
  const out: string[] = [];
  const re = /^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gms;
  for (let m = re.exec(src); m; m = re.exec(src)) out.push(m[1]!);
  return out;
}

describe("[AUS-U2] chip «Debe $X» (C-AUS9)", () => {
  it("[AUS-U2-1] el rótulo literal del chip es BOOKING_FEE_COPY.dueChip y el tope es el del server", () => {
    for (const c of [100, 300_000, 1_234_550]) expect(feeDueChipLabel(c)).toBe(BOOKING_FEE_COPY.dueChip(c));
    expect(FEE_DUES_MAX_PATIENTS).toBe(PATIENT_FEE_DUES_MAX);
  });

  it("[AUS-U2-2] pacientes pedidos: sin invitados ni repetidos, ordenados y ≤ 200; deuda < $1 o sin paciente = sin chip", () => {
    expect(feeDuePatientIds([{ patientId: "b" }, { patientId: null }, { patientId: "a" }, { patientId: "b" }])).toEqual(["a", "b"]);
    const many = Array.from({ length: 250 }, (_, i) => ({ patientId: `p${String(i).padStart(3, "0")}` }));
    expect(feeDuePatientIds(many)).toHaveLength(200);
    const dues = new Map([
      ["a", { owedCents: 300_000, count: 1 }],
      ["z", { owedCents: 0, count: 1 }],
    ]);
    expect(feeDueOf(dues, "a")).toEqual({ owedCents: 300_000, count: 1 });
    expect(feeDueOf(dues, "z")).toBeNull();
    expect(feeDueOf(dues, null)).toBeNull();
    expect(feeDueOf(dues, "x")).toBeNull();
  });

  it("[AUS-U2-3] el chip y el modal están FUERA de la grilla de /agenda: nada del first load los importa estático", () => {
    const agendaFiles = walk(join(ROOT, "components/agenda")).filter(
      (f) => !f.includes(`${join("components", "agenda", "reception")}`)
    );
    for (const f of agendaFiles) {
      const imps = staticImports(readFileSync(f, "utf8"));
      // (La sección del cargo del drawer, de AUS-U4, es otra cosa: diferida y con sus propias actions.)
      const bad = imps.filter((s) => /fee-due-chip|fee-collect-modal/.test(s));
      expect(bad, relative(ROOT, f)).toEqual([]);
    }
    // La vista de Recepción (la única de /agenda que lo usa) baja en su propio chunk.
    const client = readFileSync(join(ROOT, "components/agenda/agenda-client.tsx"), "utf8");
    expect(staticImports(client).some((s) => s.endsWith("reception/reception-view"))).toBe(false);
    expect(client).toMatch(/dynamic\(\(\) => import\("\.\/reception\/reception-view"\)/);
    // El modal de cobro: ningún import estático de valor en todo el árbol (solo `import()` en el chip).
    for (const f of [...walk(join(ROOT, "components")), ...walk(join(ROOT, "app")), ...walk(join(ROOT, "hooks"))]) {
      const imps = staticImports(readFileSync(f, "utf8"));
      expect(imps.filter((s) => s.endsWith("billing/fee-collect-modal")), relative(ROOT, f)).toEqual([]);
    }
    const chip = readFileSync(join(ROOT, "components/agenda/reception/fee-due-chip.tsx"), "utf8");
    expect(chip).toContain('import("@/components/billing/fee-collect-modal")');
    // El chip no arrastra zod: `booking-fees-types` solo como tipo.
    expect(staticImports(chip).filter((s) => s === "@/lib/booking-fees-types")).toEqual([]);
  });

  it("[AUS-U2-4] Recepción: la fila pinta «Debe $X» en la columna «Cobro» (botón con onOpen; texto sin él); sin PHI", () => {
    const b = dto();
    const entry = { row: b, state: "por-llegar", actions: [], highlight: false, offDay: false } as unknown as ReceptionDayEntry<BookingDTO>;
    const base = {
      entry,
      actions: [],
      practitioner: { name: "Ana Pérez", initials: "AP" },
      now: NOW,
      canOperate: true,
      pending: false,
      onAction: () => {},
      onOpen: () => {},
      collect: { copago: true, owedCents: null, onCollect: () => {} },
    };
    const wrap = (el: JSX.Element) => renderToStaticMarkup(<table><tbody>{el}</tbody></table>);
    const sin = wrap(<ReceptionRow {...base} />);
    expect(sin).not.toContain("data-fee-due");
    const con = wrap(<ReceptionRow {...base} feeDue={{ due: { owedCents: 300_000, count: 2 }, onOpen: () => {} }} />);
    const cell = con.slice(con.indexOf('data-label="Cobro"'), con.indexOf("</td>", con.indexOf('data-label="Cobro"')));
    expect(cell).toContain("data-fee-due");
    expect(cell).toContain(BOOKING_FEE_COPY.dueChip(300_000));
    expect(cell).toMatch(/<button[^>]*class="rcp-fee"/);
    expect(cell).toContain("2 cargos por ausencia. Cobrar");
    // El chip no nombra servicio ni profesional.
    const chip = renderToStaticMarkup(<FeeDueChip className="x" due={{ owedCents: 300_000, count: 1 }} patientName="Ana Gómez" />);
    expect(chip).not.toContain("Kinesiología");
    expect(chip).not.toContain("Ana Pérez");
    expect(chip).toMatch(/^<span/);
    // Sin columna «Cobro» (viewer sin cobro) no hay chip aunque venga la deuda.
    const { collect: _c, ...noCollect } = base;
    void _c;
    expect(wrap(<ReceptionRow {...noCollect} feeDue={{ due: { owedCents: 300_000, count: 1 }, onOpen: null }} />)).not.toContain("data-fee-due");
  });

  it("[AUS-U2-5] Sala: la firma de la fila cambia con la deuda (la fila memoizada repinta el chip)", () => {
    const e = { row: dto(), state: "por-llegar", salaActions: [] } as unknown as DeskEntry;
    const v = { pro: { id: "p1", name: "Ana Pérez", initials: "AP" }, room: null, late: false, wait: null, anchor: false, just: false };
    const a = deskRowSig(e, v);
    expect(deskRowSig(e, { ...v, feeDue: null })).toBe(a);
    const b = deskRowSig(e, { ...v, feeDue: { owedCents: 300_000, count: 1 } });
    expect(b).not.toBe(a);
    expect(deskRowSig(e, { ...v, feeDue: { owedCents: 200_000, count: 1 } })).not.toBe(b);
  });
});

describe("[AUS-U2] «Ausente» desde Recepción y Sala con la pregunta del cargo (C-AUS3)", () => {
  type R = { ok: true; data: { id: string } } | { ok: false; error: string; feePrompt?: FeePrompt };

  it("[AUS-U2-6] sin decisión → `feePrompt` → se pregunta DESPUÉS de que la llamada volvió → reenvía la MISMA acción con { fee }", async () => {
    const log: string[] = [];
    const sent: Array<{ fee: FeeDecision } | undefined> = [];
    const call = async (extra: { fee: FeeDecision } | undefined): Promise<R> => {
      sent.push(extra);
      log.push(`call:${extra ? extra.fee.decision : "none"}`);
      await Promise.resolve();
      log.push("returned");
      return extra ? { ok: true, data: { id: "b1" } } : { ok: false, error: "x", feePrompt: prompt(300_000) };
    };
    const ask = async (p: FeePrompt): Promise<FeeDecision> => {
      log.push(`ask:${p.quoteCents}`);
      return { decision: "charge", quoteCents: p.quoteCents };
    };
    const out = await receptionActionWithFee(call, ask);
    expect(out.res.ok).toBe(true);
    expect(out.fee).toEqual({ decision: "charge", quoteCents: 300_000 });
    expect(sent).toEqual([undefined, { fee: { decision: "charge", quoteCents: 300_000 } }]);
    expect(log).toEqual(["call:none", "returned", "ask:300000", "call:charge", "returned"]);
  });

  it("[AUS-U2-7] sin pregunta, una sola llamada; otra multa → pregunta de nuevo; la misma ya contestada → error sin loop", async () => {
    let n = 0;
    const once = await receptionActionWithFee(async () => {
      n += 1;
      return { ok: true, data: { id: "b1" } } as R;
    }, async () => {
      throw new Error("no tiene que preguntar");
    });
    expect(n).toBe(1);
    expect(once.fee).toBeUndefined();

    const quotes = [300_000, 350_000];
    const asked: number[] = [];
    const twice = await receptionActionWithFee(
      async (extra): Promise<R> => {
        if (!extra) return { ok: false, error: "x", feePrompt: prompt(quotes[0]!) };
        if (extra.fee.quoteCents === quotes[0]) return { ok: false, error: "x", feePrompt: prompt(quotes[1]!) };
        return { ok: true, data: { id: "b1" } };
      },
      async (p) => {
        asked.push(p.quoteCents);
        return { decision: "skip", quoteCents: p.quoteCents };
      }
    );
    expect(asked).toEqual([300_000, 350_000]);
    expect(twice.res.ok).toBe(true);
    expect(twice.fee).toEqual({ decision: "skip", quoteCents: 350_000 });

    const loop = await receptionActionWithFee(
      async (): Promise<R> => ({ ok: false, error: "x", feePrompt: prompt(300_000) }),
      async (p) => ({ decision: "charge", quoteCents: p.quoteCents })
    );
    expect(loop.res).toEqual({ ok: false, error: FEE_PROMPT_COPY.loop });
  });

  it("[AUS-U2-8] sin ConfirmProvider la pregunta contesta «No cobrar» (= cerrar, D-AUS-9): nunca cobra sin confirmar", async () => {
    let ask: ((p: FeePrompt) => Promise<FeeDecision>) | null = null;
    function Probe() {
      ask = useReceptionFeeAsk();
      return null;
    }
    renderToStaticMarkup(<Probe />);
    expect(ask).not.toBeNull();
    await expect(ask!(prompt(300_000))).resolves.toEqual({ decision: "skip", quoteCents: 300_000 });
  });

  it("[AUS-U2-9] Recepción y Sala usan la pregunta (no llaman a markReceptionAction sin pasar por receptionActionWithFee)", () => {
    for (const f of ["components/agenda/reception/reception-view.tsx", "components/sala/use-sala-live.ts"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      const calls = src.match(/markReceptionAction\(/g) ?? [];
      expect(calls.length, f).toBe(1);
      expect(src, f).toMatch(/receptionActionWithFee\(\s*\(extra\) => markReceptionAction\(b\.id, action, b\.updatedAt, extra\)/);
    }
  });
});

describe("[AUS-U2] modal de cobro del cargo (diferido, ≤ 10, con medio)", () => {
  it("[AUS-U2-10] solo PENDING que el server deja cobrar y con algo por cobrar; tope 10; total = lo tildado", () => {
    const list = [
      fee("a"),
      fee("b", { can: { collect: false, uncollect: false, waive: false, resend: false } }),
      fee("c", { status: "PAID" }),
      fee("d", { owedCents: 0, depositAppliedCents: 300_000 }),
      fee("e", { owedCents: 100_000, depositAppliedCents: 200_000 }),
    ];
    expect(collectableFees(list).map((f) => f.id)).toEqual(["a", "e"]);
    const many = Array.from({ length: 14 }, (_, i) => fee(`f${i}`));
    expect(collectableFees(many)).toHaveLength(FEE_COLLECT_MODAL_MAX);
    expect(selectedOwedCents(list, new Set(["a", "e"]))).toBe(400_000);
    expect(selectedOwedCents(list, new Set(["e"]))).toBe(100_000);
  });

  it("[AUS-U2-11] cuerpo: cada cargo con su concepto y monto, el medio obligatorio y «Cobrar $X»; vacío y cargando", () => {
    const fees = [fee("a"), fee("e", { owedCents: 100_000, depositAppliedCents: 200_000 })];
    const noop = () => {};
    const html = renderToStaticMarkup(
      <FeeCollectBody
        fees={fees}
        loadError={null}
        selected={new Set(["a", "e"])}
        onToggle={noop}
        method={null}
        onMethod={noop}
        error={null}
        saving={false}
        totalCents={400_000}
        onCancel={noop}
        onConfirm={noop}
      />
    );
    expect(html).toContain("Cargo por ausencia del turno del lun 16/11 09:00");
    expect(html).toContain("Se descontó la seña de");
    expect(html).toContain('type="radio"');
    expect(html).toContain("Cobrar $");
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(2);
    expect(renderToStaticMarkup(<FeeCollectBody fees={[]} loadError={null} selected={new Set()} onToggle={noop} method={null} onMethod={noop} error={null} saving={false} totalCents={0} onCancel={noop} onConfirm={noop} />)).toContain(
      "No hay cargos por cobrar."
    );
    expect(renderToStaticMarkup(<FeeCollectBody fees={null} loadError={null} selected={new Set()} onToggle={noop} method={null} onMethod={noop} error={null} saving={false} totalCents={0} onCancel={noop} onConfirm={noop} />)).toContain(
      "Buscando los cargos"
    );
  });
});
