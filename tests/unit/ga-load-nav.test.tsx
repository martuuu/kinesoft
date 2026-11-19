import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-LOAD-NAV1..5] `useNavigate`, la opción `navigateTo` de los hooks de guardado y la cancelación de la barra desde
 * `useConfirm` (relevamiento `.docs/plannings-claude/ga-load0-relevamiento.md` §4.3/§4.4, fila LOAD-NAV de §6; hallazgo
 * M4 del revisor de LOAD-K).
 *
 * vitest corre React 18.3.1 estable y sin DOM: `renderToStaticMarkup` no corre effects y su `useTransition` tira al
 * llamar `startTransition`. Por eso se mockea `useTransition` (React, no el código bajo test) con una transición falsa
 * que dice si algo corre ADENTRO de ella, y `useRouter` con un router doble que anota, en cada `push`/`replace`, si
 * estaba adentro. Que el `router.push` corra adentro de la transición es lo que hace que `pending` / `isBusy(key)` duren
 * hasta el commit de la página nueva (React entrelaza el `startTransition` del router de Next con el nuestro); eso
 * último es semántica de React y no se puede ver sin navegador.
 *
 * `window` falso = un `EventTarget` de Node con `__kNav` opcional: el script real se prueba en `ga-load-k-nav-script`.
 */

const tr = vi.hoisted(() => ({ inside: 0 }));
vi.mock("react", async (importOriginal) => {
  const real = await importOriginal<typeof import("react")>();
  const start = (cb: () => unknown) => {
    tr.inside++;
    let out: unknown;
    try {
      out = cb();
    } finally {
      // Callback async (los hooks de guardado): la transición dura hasta que la promesa termina, como el canary de Next.
      if (out && typeof (out as Promise<unknown>).then === "function") {
        void (out as Promise<unknown>).then(
          () => void tr.inside--,
          () => void tr.inside--
        );
      } else tr.inside--;
    }
  };
  return { ...real, useTransition: () => [false, start] as const };
});

const kNavStartsRef = vi.hoisted(() => ({ v: [] as string[] }));
const nav = vi.hoisted(() => ({
  calls: [] as Array<{ kind: "push" | "replace"; href: string; o?: { scroll?: boolean }; inTransition: boolean; navStarted: string[] }>,
  throwRouter: false,
}));
vi.mock("next/navigation", async (importOriginal) => {
  const real = await importOriginal<typeof import("next/navigation")>();
  const router = {
    push: (href: string, o?: { scroll?: boolean }) =>
      nav.calls.push({ kind: "push", href, o, inTransition: tr.inside > 0, navStarted: [...kNavStartsRef.v] }),
    replace: (href: string, o?: { scroll?: boolean }) =>
      nav.calls.push({ kind: "replace", href, o, inTransition: tr.inside > 0, navStarted: [...kNavStartsRef.v] }),
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  };
  return {
    ...real,
    useRouter: () => {
      if (nav.throwRouter) throw new Error("invariant expected app router to be mounted");
      return router;
    },
    usePathname: () => "/agenda",
  };
});
import { NAV_CANCEL_EVENT } from "@/lib/nav-progress-script";
import { cancelNav, navigateWith, useNavigate, useOptionalRouter, type NavRouter } from "@/hooks/use-navigate";
import { createSaveGate, runSave, type SaveEffects, type Saveable } from "@/lib/save-action-core";
import { useSaveAction, type SaveAction } from "@/hooks/use-save-action";
import { runLightBody, useLightSave, type LightSave } from "@/hooks/use-light-save";
import { ConfirmProvider, loadConfirmDialog, useConfirm } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";

// El panel del diálogo (framer, trap de foco): se reemplaza por uno que expone sus callbacks, que es lo que el usuario
// toca («Cancelar», Escape, backdrop → `onCancel`; el botón de confirmar → `onConfirm`).
const panel = vi.hoisted(() => ({ props: null as null | { onCancel(): void; onConfirm(): void } }));
vi.mock("@/components/ui/confirm-dialog-panel", () => ({
  ConfirmDialog: (p: { onCancel(): void; onConfirm(): void }) => {
    panel.props = p;
    return null;
  },
}));

type FakeWindow = EventTarget & { __kNav?: { start(href: string): boolean; stop(): void }; location: { pathname: string } };
let cancels = 0;
function installWindow(withKNav: boolean, startReturns = true): FakeWindow {
  const w = new EventTarget() as FakeWindow;
  w.location = { pathname: "/agenda" };
  w.addEventListener("k:nav-cancel", () => void cancels++);
  if (withKNav)
    w.__kNav = {
      start: (href) => {
        kNavStartsRef.v.push(href);
        return startReturns;
      },
      stop: () => {},
    };
  (globalThis as { window?: unknown }).window = w;
  return w;
}

beforeEach(() => {
  nav.calls = [];
  nav.throwRouter = false;
  kNavStartsRef.v = [];
  cancels = 0;
  tr.inside = 0;
});
afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

function grab<T>(useHook: () => T, wrap?: (c: React.ReactNode) => React.ReactNode): T {
  let out: T | undefined;
  function Probe() {
    out = useHook();
    return null;
  }
  renderToStaticMarkup(<>{wrap ? wrap(<Probe />) : <Probe />}</>);
  return out as T;
}

describe("[GA-LOAD-NAV1] useNavigate: push adentro de la transición (pending hasta el commit), con la señal antes", () => {
  it("navigate(href) avisa al script y después hace `router.push` ADENTRO de `startTransition`", () => {
    installWindow(true);
    const { navigate, pending } = grab(useNavigate);
    expect(pending).toBe(false);
    navigate("/pacientes/p1");
    expect(nav.calls).toEqual([{ kind: "push", href: "/pacientes/p1", o: undefined, inTransition: true, navStarted: ["/pacientes/p1"] }]);
    expect(kNavStartsRef.v).toEqual(["/pacientes/p1"]);
  });

  it("replace y scroll: false llegan al router; misma URL (`start` → false) navega igual, sin esperar nada", () => {
    installWindow(true, false);
    const { navigate } = grab(useNavigate);
    navigate("/agenda?date=2026-11-20", { replace: true, scroll: false });
    expect(nav.calls).toEqual([
      { kind: "replace", href: "/agenda?date=2026-11-20", o: { scroll: false }, inTransition: true, navStarted: ["/agenda?date=2026-11-20"] },
    ]);
  });
});

describe("[GA-LOAD-NAV2] navigateTo: navega adentro de la transición, con la compuerta tomada; nunca con error", () => {
  function effects() {
    const seen = { navigate: [] as Array<{ to: unknown; inFlight: boolean }>, report: [] as unknown[] };
    const gate = createSaveGate();
    const fx: SaveEffects = {
      toast: { success: () => {}, error: () => {} },
      setInline: () => {},
      report: (e) => seen.report.push(e),
      navigate: (to) => seen.navigate.push({ to, inFlight: gate.inFlight }),
    };
    return { gate, fx, seen };
  }
  const ok = <T,>(data: T): Promise<Saveable<T>> => Promise.resolve({ ok: true, data });

  it("ok: navega con la data, ANTES de soltar la compuerta y de resolver el outcome", async () => {
    const { gate, fx, seen } = effects();
    let resolved = false;
    const p = runSave(gate, () => ok({ id: "p9" }), { success: "Paciente creado", navigateTo: (d) => `/pacientes/${d.id}` }, fx).then((o) => {
      resolved = true;
      expect(seen.navigate).toHaveLength(1);
      return o;
    });
    expect(resolved).toBe(false);
    expect(await p).toEqual({ kind: "ok", data: { id: "p9" } });
    expect(seen.navigate).toEqual([{ to: "/pacientes/p9", inFlight: true }]);
    expect(gate.inFlight).toBe(false);
  });

  it("rechazado, tirado o cancelado: no llama a navigateTo ni navega; null = quedarse", async () => {
    const navigateTo = vi.fn(() => "/x");
    for (const fn of [
      () => Promise.resolve({ ok: false as const, error: "Revisá los datos." }),
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(null),
    ]) {
      const { gate, fx, seen } = effects();
      await runSave(gate, fn as () => Promise<Saveable<unknown> | null>, { navigateTo }, fx);
      expect(seen.navigate).toEqual([]);
    }
    expect(navigateTo).not.toHaveBeenCalled();
    const { gate, fx, seen } = effects();
    await runSave(gate, () => ok(1), { navigateTo: () => null }, fx);
    expect(seen.navigate).toEqual([]);
  });

  it("un bug en navigateTo se reporta y el outcome sigue ok; un bug del toast no impide navegar", async () => {
    const a = effects();
    const out = await runSave(a.gate, () => ok(1), { navigateTo: () => { throw new Error("bug"); } }, a.fx);
    expect(out.kind).toBe("ok");
    expect(a.seen.report).toHaveLength(1);
    const b = effects();
    await runSave(b.gate, () => ok(1), { success: () => { throw new Error("toast"); }, navigateTo: () => "/y" }, b.fx);
    expect(b.seen.navigate.map((n) => n.to)).toEqual(["/y"]);
  });

  it("useSaveAction: el `router.push` corre adentro de su transición y solo con ok", async () => {
    installWindow(true);
    const save = grab<SaveAction>(() => useSaveAction(), (c) => <ToastProvider>{c}</ToastProvider>);
    const out = await save.run(() => ok({ id: "b1" }), { key: "create", navigateTo: (d) => ({ href: `/agenda?b=${d.id}`, replace: true }) });
    expect(out.kind).toBe("ok");
    expect(nav.calls).toEqual([{ kind: "replace", href: "/agenda?b=b1", o: undefined, inTransition: true, navStarted: ["/agenda?b=b1"] }]);

    const save2 = grab<SaveAction>(() => useSaveAction(), (c) => <ToastProvider>{c}</ToastProvider>);
    await save2.run(() => Promise.resolve({ ok: false as const, error: "No." }), { errorTo: "none", navigateTo: () => "/nunca" });
    expect(nav.calls).toHaveLength(1);
  });

  it("useLightSave: navega lo que pidió `body` al terminar bien, adentro de la transición; si tira, no", async () => {
    installWindow(true);
    const light = grab<LightSave>(useLightSave);
    light.run("send", async (navigateTo) => {
      await Promise.resolve();
      navigateTo("/portal");
    });
    await vi.waitFor(() => expect(nav.calls).toHaveLength(1));
    expect(nav.calls[0]).toMatchObject({ kind: "push", href: "/portal", inTransition: true });

    const go = vi.fn();
    await expect(
      runLightBody(async (navigateTo) => {
        navigateTo("/a");
        throw new TypeError("Failed to fetch");
      }, go)
    ).rejects.toThrow();
    expect(go).not.toHaveBeenCalled();
    await runLightBody(async () => {}, go);
    expect(go).not.toHaveBeenCalled();
  });
});

describe("[GA-LOAD-NAV3] `k:nav-cancel`: el literal es el del script y `cancelNav` lo despacha en `window`", () => {
  it("los literales de `hooks/use-navigate.ts` son las constantes de `lib/nav-progress-script.ts` (sin importarlo)", () => {
    const src = readFileSync("hooks/use-navigate.ts", "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).toContain(`new Event(${JSON.stringify(NAV_CANCEL_EVENT)})`);
    expect(code).toContain("__kNav");
    expect(readFileSync("lib/nav-progress-script.ts", "utf8")).toContain("w.__kNav={start:");
    // Importarlo metería el string entero del script en el chunk de cada pantalla.
    for (const f of ["hooks/use-navigate.ts", "hooks/use-save-action.ts", "hooks/use-light-save.ts", "components/ui/confirm-dialog.tsx"])
      expect(readFileSync(f, "utf8")).not.toMatch(/from ["']@\/lib\/nav-progress-script["']/);
  });

  it("cancelNav() despacha `k:nav-cancel` en `window`", () => {
    installWindow(true);
    cancelNav();
    expect(cancels).toBe(1);
  });
});

describe("[GA-LOAD-NAV4] sin `__kNav` (o sin `window`) nada se rompe", () => {
  it("navigateWith navega igual sin script, sin window, y si el script tira", () => {
    const router: NavRouter = { push: (h) => nav.calls.push({ kind: "push", href: h, inTransition: false, navStarted: [] }), replace: () => {} };
    navigateWith(router, "/a"); // sin window (node)
    installWindow(false);
    navigateWith(router, "/b");
    const w = installWindow(true);
    w.__kNav = { start: () => { throw new Error("script roto"); }, stop: () => {} };
    navigateWith(router, "/c");
    expect(nav.calls.map((c) => c.href)).toEqual(["/a", "/b", "/c"]);
    expect(() => cancelNav()).not.toThrow();
    delete (globalThis as { window?: unknown }).window;
    expect(() => cancelNav()).not.toThrow();
  });

  it("fuera del App Router: useOptionalRouter da null y useSaveAction se monta igual", () => {
    nav.throwRouter = true;
    expect(grab(useOptionalRouter)).toBeNull();
    expect(() => grab(() => useSaveAction(), (c) => <ToastProvider>{c}</ToastProvider>)).not.toThrow();
  });
});

describe("[GA-LOAD-NAV5] (M4) cancelar el confirm apaga la barra; confirmar no", () => {
  it("Cancelar → resuelve false y emite `k:nav-cancel`; Confirmar → true, sin emitir", async () => {
    installWindow(true);
    await loadConfirmDialog();
    const confirm = grab(useConfirm, (c) => <ConfirmProvider>{c}</ConfirmProvider>);
    expect(panel.props).not.toBeNull();

    const no = confirm({ title: "¿Descartar los cambios?" });
    panel.props!.onCancel();
    expect(await no).toBe(false);
    expect(cancels).toBe(1);

    const yes = confirm({ title: "¿Descartar los cambios?" });
    panel.props!.onConfirm();
    expect(await yes).toBe(true);
    expect(cancels).toBe(1);
  });
});
