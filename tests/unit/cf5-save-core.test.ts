import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

/**
 * [CF5-A] Núcleo del guardado (§32, diseño UX §1a/§1c/§5 A).
 *
 * vitest corre React 18.3.1 estable (sin transitions async con `isPending`): por eso TODA la lógica async está en
 * `runSave` (puro) y se prueba acá con el símbolo real; el hook solo la conecta. Se mockea la red (Sentry del route
 * handler) y nada del código bajo test: los efectos (`toast`, error inline, reporte) son espías que afirman qué vio el
 * usuario.
 */
const sentry = vi.hoisted(() => ({ calls: [] as Array<[unknown, unknown]> }));
vi.mock("@sentry/nextjs", () => ({
  captureException: (e: unknown, hint: unknown) => {
    sentry.calls.push([e, hint]);
  },
}));

import {
  SAVE_COPY,
  classifyThrown,
  createSaveGate,
  runSave,
  type SaveEffects,
  type Saveable,
} from "@/lib/save-action-core";
import { READ_ONLY_MESSAGE, ReadOnlyModeError, SUPPORT_READ_ONLY_MESSAGE } from "@/lib/tenant-access";
import {
  NET_READ_ONLY_TITLE,
  NET_TOAST_ID,
  netDescription,
  netMatches,
  netShouldReport,
  netTitle,
} from "@/components/layout/write-rejection-listener";
import { redactedMessageFor } from "@/components/layout/write-rejection-net";
import { isReadOnlyWriteRejection } from "@/components/layout/read-only-write-guard";
import { SUPPORT_CONFIG_ERROR_MESSAGE } from "@/components/layout/support-banner";
import { CLIENT_ERROR_KINDS, buildClientErrorPayload } from "@/lib/client-error-report";
import { POST } from "@/app/api/client-errors/route";
import { __rateLimitInternals } from "@/lib/rate-limit";

function effects(extra: Partial<SaveEffects> = {}) {
  const calls = {
    success: [] as Array<[string, unknown]>,
    error: [] as Array<[string, unknown]>,
    inline: [] as Array<[string | null, unknown]>,
    report: [] as unknown[],
    saved: [] as string[],
  };
  const fx: SaveEffects = {
    toast: {
      success: (t, o) => calls.success.push([t, o]),
      error: (t, o) => calls.error.push([t, o]),
    },
    setInline: (e, fe) => calls.inline.push([e, fe]),
    report: (err) => calls.report.push(err),
    onSaved: (k) => calls.saved.push(k),
    ...extra,
  };
  /** El último estado del error inline (lo que la pantalla pinta). */
  const inline = () => calls.inline.at(-1) ?? [null, undefined];
  return { fx, calls, inline };
}

const ok = <T,>(data: T): Promise<Saveable<T>> => Promise.resolve({ ok: true, data });
const digestError = (digest = "1234567890") => Object.assign(new Error("An error occurred in the Server Components render."), { digest });

describe("[CF5-A1] ok + success → un toast", () => {
  it("string: un toast de éxito, sin error, marca «Guardado» de su key", async () => {
    const { fx, calls, inline } = effects();
    const out = await runSave(createSaveGate(), () => ok({ id: "p1" }), { key: "basics", success: "Datos guardados" }, fx);
    expect(out).toEqual({ kind: "ok", data: { id: "p1" } });
    expect(calls.success).toEqual([["Datos guardados", undefined]]);
    expect(calls.error).toEqual([]);
    expect(inline()[0]).toBeNull();
    expect(calls.saved).toEqual(["basics"]);
  });

  it("función con la data y objeto con descripción/id; null o sin success = sin toast", async () => {
    const a = effects();
    await runSave(createSaveGate(), () => ok(3), { success: (n: number) => ({ title: `${n} pacientes archivados`, id: "bulk" }) }, a.fx);
    expect(a.calls.success).toEqual([["3 pacientes archivados", { id: "bulk" }]]);

    const b = effects();
    await runSave(createSaveGate(), () => ok(0), { success: () => null }, b.fx);
    await runSave(createSaveGate(), () => ok(0), {}, b.fx);
    expect(b.calls.success).toEqual([]);
    expect(b.calls.saved).toEqual(["save", "save"]);
  });

  it("una action que no devuelve nada (void) cuenta como ok", async () => {
    const { fx, calls } = effects();
    const out = await runSave(createSaveGate(), () => Promise.resolve(undefined as unknown as Saveable<void>), { success: "Listo" }, fx);
    expect(out.kind).toBe("ok");
    expect(calls.success).toHaveLength(1);
  });

  it("un bug al armar el toast no convierte el éxito en error (se reporta)", async () => {
    const { fx, calls } = effects();
    const out = await runSave(createSaveGate(), () => ok(1), { success: () => { throw new Error("bug"); } }, fx);
    expect(out.kind).toBe("ok");
    expect(calls.error).toEqual([]);
    expect(calls.report).toHaveLength(1);
  });
});

describe("[CF5-A2] rejected → error inline y fieldErrors; respeta errorTo", () => {
  const rejected = () => Promise.resolve({ ok: false as const, error: "Revisá los datos.", fieldErrors: { phone: ["Teléfono inválido"] } });

  it("inline: error y fieldErrors en la pantalla, sin toast, sin «Guardado»", async () => {
    const { fx, calls, inline } = effects();
    const out = await runSave(createSaveGate(), rejected, { errorTo: "inline", success: "x" }, fx);
    expect(out).toEqual({ kind: "rejected", error: "Revisá los datos.", fieldErrors: { phone: ["Teléfono inválido"] } });
    expect(inline()).toEqual(["Revisá los datos.", { phone: ["Teléfono inválido"] }]);
    expect(calls.error).toEqual([]);
    expect(calls.success).toEqual([]);
    expect(calls.saved).toEqual([]);
  });

  it("toast (default): un toast con id por key; fieldErrors igual quedan para los campos", async () => {
    const { fx, calls, inline } = effects();
    await runSave(createSaveGate(), rejected, { key: "hours" }, fx);
    expect(calls.error).toEqual([[SAVE_COPY.errorTitle, { description: "Revisá los datos.", id: "save-error:hours" }]]);
    expect(inline()).toEqual([null, { phone: ["Teléfono inválido"] }]);
  });

  it("both: inline + toast con el título pedido; none: nada (lo maneja el caller con el outcome)", async () => {
    const both = effects();
    await runSave(createSaveGate(), rejected, { errorTo: "both", errorTitle: "No se reprogramó" }, both.fx);
    expect(both.inline()[0]).toBe("Revisá los datos.");
    expect(both.calls.error.map((c) => c[0])).toEqual(["No se reprogramó"]);

    const none = effects();
    const out = await runSave(createSaveGate(), rejected, { errorTo: "none" }, none.fx);
    expect(out.kind).toBe("rejected");
    expect(none.calls.error).toEqual([]);
    // Solo la limpieza del arranque (null): el error del caller no se pisa.
    expect(none.calls.inline).toEqual([[null, undefined]]);
  });

  it("al arrancar limpia el error anterior", async () => {
    const { fx, calls } = effects();
    await runSave(createSaveGate(), () => ok(1), {}, fx);
    expect(calls.inline[0]).toEqual([null, undefined]);
  });
});

describe("[CF5-A3] thrown → copy correcto, Next re-lanzado, reportado una vez", () => {
  it("red (Chrome, Safari, Firefox) → «No pudimos conectar…»; reporta una vez", async () => {
    for (const msg of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
      const { fx, calls } = effects();
      const err = new TypeError(msg);
      const out = await runSave(createSaveGate(), () => Promise.reject(err), { key: "create" }, fx);
      expect(out).toEqual({ kind: "thrown", error: "No pudimos conectar. Revisá la conexión y probá de nuevo." });
      expect(calls.error).toEqual([[SAVE_COPY.errorTitle, { description: SAVE_COPY.network, id: "save-error:create" }]]);
      expect(calls.report).toEqual([err]);
    }
  });

  it("redactado con digest → «Algo falló al guardar…» (o el del contexto); un TypeError de un bug no es la red", async () => {
    const a = effects();
    expect(await runSave(createSaveGate(), () => Promise.reject(digestError()), {}, a.fx)).toEqual({
      kind: "thrown",
      error: "Algo falló al guardar. Probá de nuevo en un momento.",
    });
    expect(a.calls.report).toHaveLength(1);

    const ro = effects({ redactedMessage: () => READ_ONLY_MESSAGE });
    expect((await runSave(createSaveGate(), () => Promise.reject(digestError()), {}, ro.fx)).kind).toBe("thrown");
    expect(ro.calls.error[0][1]).toMatchObject({ description: READ_ONLY_MESSAGE });

    expect(classifyThrown(new TypeError("Cannot read properties of undefined (reading 'id')"))).toEqual({
      kind: "message",
      message: SAVE_COPY.digest,
    });
  });

  it("un throw sincrónico de fn también se atrapa (no llega al boundary)", async () => {
    const { fx } = effects();
    const out = await runSave(createSaveGate(), () => { throw new TypeError("Failed to fetch"); }, {}, fx);
    expect(out.kind).toBe("thrown");
  });

  it("ReadOnlyModeError → READ_ONLY_MESSAGE (el de soporte si es ese); nunca el message crudo", () => {
    expect(classifyThrown(new ReadOnlyModeError())).toEqual({ kind: "message", message: READ_ONLY_MESSAGE });
    expect(classifyThrown(new ReadOnlyModeError(SUPPORT_READ_ONLY_MESSAGE))).toEqual({ kind: "message", message: SUPPORT_READ_ONLY_MESSAGE });
    expect(classifyThrown(new Error("prisma: connection refused at 10.0.0.1"))).toEqual({ kind: "message", message: SAVE_COPY.digest });
  });

  it("NEXT_REDIRECT / NEXT_NOT_FOUND se re-lanzan sin toast ni reporte, y sueltan la compuerta", async () => {
    for (const digest of ["NEXT_REDIRECT;replace;/pacientes/p1;307;", "NEXT_NOT_FOUND"]) {
      const { fx, calls } = effects();
      const gate = createSaveGate();
      const err = Object.assign(new Error(digest), { digest });
      await expect(runSave(gate, () => Promise.reject(err), {}, fx)).rejects.toBe(err);
      expect(classifyThrown(err)).toEqual({ kind: "rethrow" });
      expect(calls.error).toEqual([]);
      expect(calls.report).toEqual([]);
      expect(gate.inFlight).toBe(false);
    }
  });

  it("si reportar tira, el usuario igual ve el copy", async () => {
    const { fx, calls } = effects({ report: () => { throw new Error("beacon"); } });
    const out = await runSave(createSaveGate(), () => Promise.reject(new TypeError("Failed to fetch")), {}, fx);
    expect(out.kind).toBe("thrown");
    expect(calls.error).toHaveLength(1);
  });
});

describe("[CF5-A4] segundo run en vuelo → skipped, fn no se llama", () => {
  it("doble clic en el mismo tick y mientras espera; al terminar (ok o throw) se puede volver a guardar", async () => {
    const gate = createSaveGate();
    const { fx, calls } = effects();
    let release!: () => void;
    const fn = vi.fn(() => new Promise<Saveable<number>>((r) => (release = () => r({ ok: true, data: 1 }))));
    const first = runSave(gate, fn, { success: "Guardado" }, fx);
    const second = runSave(gate, fn, { success: "Guardado" }, fx);
    expect(gate.inFlight).toBe(true);
    await Promise.resolve();
    const third = runSave(gate, fn, {}, fx);
    expect(await second).toEqual({ kind: "skipped" });
    expect(await third).toEqual({ kind: "skipped" });
    expect(fn).toHaveBeenCalledTimes(1);
    release();
    expect((await first).kind).toBe("ok");
    expect(calls.success).toHaveLength(1);
    expect(gate.inFlight).toBe(false);

    await runSave(gate, () => Promise.reject(new TypeError("Failed to fetch")), {}, fx);
    expect(gate.inFlight).toBe(false);
    expect((await runSave(gate, () => ok(2), {}, fx)).kind).toBe("ok");
  });

  it("el hook toma la compuerta antes de startTransition (fuente)", () => {
    const src = readFileSync("hooks/use-save-action.ts", "utf8");
    expect(src).toMatch(/if \(gate\.current\.inFlight\) return Promise\.resolve\(\{ kind: "skipped" \}\);/);
    // `setActiveKey` sincrónico en el clic, ANTES del startTransition (el botón cambia en el mismo clic).
    expect(src.indexOf("setActiveKey(key)")).toBeGreaterThan(-1);
    expect(src.indexOf("setActiveKey(key)")).toBeLessThan(src.indexOf("startTransition(async"));
    // runSave adentro de un try/finally dentro de la transition (nada llega al boundary salvo redirect/notFound).
    expect(src).toMatch(/startTransition\(async \(\) => \{\s*try \{\s*resolve\(await runSave\(/);
    // CF5-ZF2 (ZB-9): el step-up va por `withStepUp` (cancelar la 2FA = `cancelled`, sin toast; ver cf5-zf2-ui.test.tsx).
    // CF5 Z (ZB2-2): sin `stepUp`, igual traduce el «Cancelaste la verificación…» de un step-up propio a `cancelled`.
    expect(src).toMatch(/o\.stepUp\s*\?\s*withStepUp\(stepUp, fn\)/);
  });
});

describe("[CF5-A5] fn devuelve null → cancelled, sin feedback", () => {
  it("ni toast, ni error, ni «Guardado», ni reporte", async () => {
    const { fx, calls } = effects();
    const out = await runSave(createSaveGate(), () => Promise.resolve(null), { success: "Guardado", errorTo: "both" }, fx);
    expect(out).toEqual({ kind: "cancelled" });
    expect(calls.success).toEqual([]);
    expect(calls.error).toEqual([]);
    expect(calls.saved).toEqual([]);
    expect(calls.report).toEqual([]);
  });
});

describe("[CF5-A8] red global: matchers y modos", () => {
  const net = new TypeError("Failed to fetch");
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/x;303;" });

  it("normal: redactado, modo lectura y red; no un bug sin digest ni el control de flujo de Next", () => {
    expect(netMatches("normal", digestError())).toBe(true);
    expect(netMatches("normal", new ReadOnlyModeError())).toBe(true);
    expect(netMatches("normal", net)).toBe(true);
    expect(netMatches("normal", new Error("x is undefined"))).toBe(false);
    expect(netMatches("normal", redirect)).toBe(false);
    expect(netMatches("normal", null)).toBe(false);
  });

  it("off (soporte): nada (la banda tiene su red)", () => {
    for (const r of [digestError(), net, new ReadOnlyModeError()]) expect(netMatches("off", r)).toBe(false);
  });

  it("títulos, copy y dedupe", () => {
    expect(netTitle("normal")).toBe("No pudimos completar la acción");
    expect(netTitle("read-only")).toBe(NET_READ_ONLY_TITLE);
    expect(NET_TOAST_ID).toBe("action-failure");
    expect(netDescription("normal", net)).toBe(SAVE_COPY.network);
    expect(netDescription("normal", digestError())).toBe(SAVE_COPY.digest);
    expect(netDescription("normal", new ReadOnlyModeError())).toBe(READ_ONLY_MESSAGE);
    expect(netDescription("read-only", digestError())).toBe(READ_ONLY_MESSAGE);
    // En lectura real un «Failed to fetch» es la red, no el modo lectura.
    expect(netDescription("read-only", net)).toBe(SAVE_COPY.network);
  });

  it("reporta solo en normal y nunca el rechazo esperado del modo lectura", () => {
    expect(netShouldReport("normal", digestError())).toBe(true);
    expect(netShouldReport("normal", net)).toBe(true);
    expect(netShouldReport("normal", new ReadOnlyModeError())).toBe(false);
    expect(netShouldReport("read-only", digestError())).toBe(false);
  });

  it("copy de un redactado para el hook según el modo (soporte: mismo criterio que la banda)", () => {
    expect(redactedMessageFor("normal", "/agenda", digestError())).toBeNull();
    expect(redactedMessageFor(null, "/agenda", digestError())).toBeNull();
    expect(redactedMessageFor("read-only", "/agenda", digestError())).toBe(READ_ONLY_MESSAGE);
    expect(redactedMessageFor("off", "/agenda", digestError())).toBe(SUPPORT_READ_ONLY_MESSAGE);
    expect(redactedMessageFor("off", "/configuracion", digestError())).toBe(SUPPORT_CONFIG_ERROR_MESSAGE);
  });

  it("ReadOnlyWriteGuard sigue exportando su matcher de siempre (BO-Z B10)", () => {
    expect(isReadOnlyWriteRejection(digestError())).toBe(true);
    expect(isReadOnlyWriteRejection(net)).toBe(false);
  });

  it("[CF5-ZF4] el provider no arrastra el clasificador: el listener baja con import() diferido (bundle de /agenda)", () => {
    const net = readFileSync("components/layout/write-rejection-net.tsx", "utf8");
    expect(net).not.toMatch(/from\s*["']@\/lib\/save-action-core["']/);
    expect(net).not.toMatch(/from\s*["']@\/components\/layout\/write-rejection-listener["']/);
    expect(net).toMatch(/import\("@\/components\/layout\/write-rejection-listener"\)/);
    // Si el chunk no baja, sin red (nunca «Algo salió mal» en todo (app)): el import() tiene su catch.
    expect(net).toMatch(/import\("@\/components\/layout\/write-rejection-listener"\)[\s\S]*?\.catch\(/);
  });

  it("el layout de (app) monta la red SIEMPRE con mode = soporte ? off : lectura ? read-only : normal", () => {
    const src = readFileSync("app/(app)/layout.tsx", "utf8");
    expect(src).not.toMatch(/<ReadOnlyWriteGuard/);
    expect(src).toMatch(/<WriteRejectionNet mode=\{netMode\}>/);
    expect(src).toMatch(/actor\.support\s*\?\s*"off"\s*:\s*!canWrite\(effectiveMode\(actor\.access\.mode, enforcement\)\)\s*\?\s*"read-only"\s*:\s*"normal"/);
  });
});

describe("[CF5-A10] la route acepta kind «action»", () => {
  let out: string[] = [];
  beforeEach(() => {
    sentry.calls = [];
    out = [];
    __rateLimitInternals.reset();
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      out.push(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("204 y llega a Sentry con kind action (el payload lo arma buildClientErrorPayload)", async () => {
    vi.stubEnv("SENTRY_DSN", "https://pk@o1.ingest.sentry.io/42");
    expect(CLIENT_ERROR_KINDS).toContain("action");
    const payload = buildClientErrorPayload(new TypeError("Failed to fetch"), "action", "/configuracion?tab=general");
    expect(payload).toMatchObject({ message: "Failed to fetch", kind: "action", path: "/configuracion" });
    const res = await POST(
      new Request("http://localhost:3000/api/client-errors", {
        method: "POST",
        headers: { "content-type": "text/plain;charset=UTF-8", origin: "http://localhost:3000", "x-forwarded-for": "10.7.7.7" },
        body: JSON.stringify(payload),
      })
    );
    expect(res.status).toBe(204);
    expect(sentry.calls).toHaveLength(1);
    const [, hint] = sentry.calls[0] as [Error, { extra: Record<string, unknown> }];
    expect(hint.extra).toMatchObject({ source: "client", kind: "action", path: "/configuracion" });
  });
});
