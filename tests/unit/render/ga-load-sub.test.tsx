import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [GA-LOAD-SUB1..5] Primitivas de formulario, filtro y descarga con estado de carga (relevamiento LOAD-0 §4.5, fila
 * LOAD-SUB de §6). La capa unit no tiene jsdom: el markup se afirma con `renderToStaticMarkup` y la conducta (submit
 * nativo, navegación, descarga) con las funciones REALES que usan los componentes, contra dobles mínimos.
 *
 * `useFormStatus` se mockea: el react-dom de `node_modules` es el 18 estable y no lo trae (en la app lo da el React
 * canary de Next), igual que en `contact-form.test.tsx`.
 */
const form = vi.hoisted(() => ({ pending: false }));
vi.mock("react-dom", async (orig) => ({
  ...(await orig<typeof import("react-dom")>()),
  useFormStatus: () => ({ pending: form.pending, data: null, method: null, action: null }),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }) }));

import { SubmitButton, SubmitButtonBase, watchNativeSubmit } from "@/components/ui/submit-button";
import { AuthSubmit, AuthSubmitStatus } from "@/components/auth/auth-submit";
import { NavForm, navFormHref, navFormSubmitHandler } from "@/components/ui/nav-form";
import { ReportFilterForm, omitDefaultPeriod } from "@/components/reportes/report-filter-form";
import { DownloadButton, runDownload, type DownloadRuntime } from "@/components/ui/download-button";
import { downloadErrorMessage, filenameFromDisposition } from "@/components/fichas/ficha-share-download-logic";
import { FICHA_CARD_COPY } from "@/components/fichas/fichas-copy";
import { HC_EXPORT_COPY } from "@/lib/hc-export-logic";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("[GA-LOAD-SUB1] SubmitButton: useFormStatus → aria-busy (A4 por CSS), sin spinner propio", () => {
  it("idle: submit con las clases del botón, sin aria-busy", () => {
    form.pending = false;
    const out = html(<SubmitButton busyText="Entrando…">Entrar</SubmitButton>);
    expect(out).toBe('<button type="submit" class="k-btn k-btn-primary">Entrar</button>');
  });

  it("con la action del form en curso: aria-busy + aria-disabled (no disabled, conserva el foco) y busyText", () => {
    form.pending = true;
    const out = html(<SubmitButton busyText="Entrando…">Entrar</SubmitButton>);
    form.pending = false;
    expect(out).toMatch(/aria-busy="true"/);
    expect(out).toMatch(/aria-disabled="true"/);
    expect(out).not.toMatch(/\sdisabled=""/);
    expect(out).toContain(">Entrando…</button>");
    expect(out).not.toContain("k-spinner");
  });

  it("sin busyText conserva el texto (la A4 dice que trabaja); `pending` controlado manda sobre el form", () => {
    form.pending = true;
    expect(html(<SubmitButton>Vincular</SubmitButton>)).toMatch(/aria-busy="true"[^>]*>Vincular<\/button>/);
    expect(html(<SubmitButton pending={false}>Vincular</SubmitButton>)).not.toContain("aria-busy");
    form.pending = false;
    expect(html(<SubmitButtonBase pending busyText="Guardando…">Guardar</SubmitButtonBase>)).toContain('aria-busy="true"');
  });

  it("M5: AuthSubmit/AuthSubmitStatus enviando = A4 (aria-busy) y sin `.k-spinner`; idle igual que antes", () => {
    const busy = html(<AuthSubmit label="Crear cuenta" busyLabel="Creando tu cuenta…" pending />);
    expect(busy).toMatch(/^<button type="submit" class="k-btn k-btn-primary k-btn-lg k-btn-block" aria-busy="true"/);
    expect(busy).toContain(">Creando tu cuenta…</button>");
    expect(busy).not.toContain("k-spinner");
    expect(html(<AuthSubmit label="Ingresar" busyLabel="Ingresando…" />)).toBe(
      '<button type="submit" class="k-btn k-btn-primary k-btn-lg k-btn-block">Ingresar</button>',
    );
    form.pending = true;
    expect(html(<AuthSubmitStatus label="Enviar" busyLabel="Enviando…" />)).toContain('aria-busy="true"');
    form.pending = false;
    const src = readFileSync(join(process.cwd(), "components/auth/auth-submit.tsx"), "utf8");
    expect(src).not.toMatch(/className="k-spinner"/);
  });
});

type Handler = (e: Record<string, unknown>) => void;
function fakeWindow() {
  const ls = new Map<string, Set<Handler>>();
  return {
    addEventListener: (t: string, h: Handler) => void (ls.get(t) ?? ls.set(t, new Set()).get(t)!).add(h),
    removeEventListener: (t: string, h: Handler) => void ls.get(t)?.delete(h),
    fire: (t: string, e: Record<string, unknown>) => ls.get(t)?.forEach((h) => h(e)),
    count: () => [...ls.values()].reduce((n, s) => n + s.size, 0),
  };
}

describe("[GA-LOAD-SUB2] submit nativo: marca «enviando» solo si nadie lo frenó; el bfcache lo apaga", () => {
  it("submit nativo de SU form → true; frenado (server action / onSubmit) u otro form → nada", () => {
    const win = fakeWindow();
    const f = {} as EventTarget;
    const set = vi.fn();
    const stop = watchNativeSubmit(f, win as unknown as Window, set);
    win.fire("submit", { target: f, defaultPrevented: true });
    win.fire("submit", { target: {}, defaultPrevented: false });
    expect(set).not.toHaveBeenCalled();
    win.fire("submit", { target: f, defaultPrevented: false });
    expect(set).toHaveBeenLastCalledWith(true);
    win.fire("pageshow", { persisted: false });
    expect(set).toHaveBeenCalledTimes(1);
    win.fire("pageshow", { persisted: true });
    expect(set).toHaveBeenLastCalledWith(false);
    stop();
    expect(win.count()).toBe(0);
  });
});

describe("[GA-LOAD-SUB3] NavForm: navega sin recargar, con la misma URL que el GET", () => {
  it("el submit hace preventDefault y navega a action?campos (vacíos y omitidos fuera, append para repetidos)", () => {
    const go = vi.fn();
    const preventDefault = vi.fn();
    const entries: [string, string][] = [
      ["periodo", "mes"],
      ["fecha", " 2026-02-01 "],
      ["pro", ""],
      ["os", "a"],
      ["os", "b"],
    ];
    const submit = navFormSubmitHandler("/reportes", go, omitDefaultPeriod, () => entries);
    submit({ preventDefault, currentTarget: {} } as never);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith("/reportes?fecha=2026-02-01&os=a&os=b");
    expect(navFormHref("/caja", [["q", "  "]])).toBe("/caja");
    expect(navFormHref("/x?tab=1", [["q", "ana"]])).toBe("/x?tab=1&q=ana");
    expect(navFormHref("/reportes", [["periodo", "anio"]], omitDefaultPeriod)).toBe("/reportes?periodo=anio");
  });

  it("markup: GET sin `method` (el default) con onSubmit, región de estado siempre montada y vacía en reposo", () => {
    const out = html(
      <NavForm action="/caja" className="f" pendingClassName="p">
        <input name="q" />
      </NavForm>,
    );
    expect(out).toMatch(/^<form class="f" action="\/caja">/);
    expect(out).not.toContain("method=");
    expect(out).toContain('<span role="status"></span></form>');
    expect(out).not.toContain("Actualizando");
  });

  it("ReportFilterForm usa NavForm y ya no hace su propio router.push", () => {
    expect(html(<ReportFilterForm action="/reportes">x</ReportFilterForm>)).toContain('<form action="/reportes">x<span role="status">');
    const src = readFileSync(join(process.cwd(), "components/reportes/report-filter-form.tsx"), "utf8");
    expect(src).toMatch(/from "@\/components\/ui\/nav-form"/);
    expect(src).not.toMatch(/router\.push|useRouter/);
  });
});

const realRuntime = (): Promise<DownloadRuntime> =>
  Promise.resolve({ downloadErrorMessage, filenameFromDisposition, networkError: FICHA_CARD_COPY.downloadNetwork });
const resp = (status: number, body = "", headers: Record<string, string> = {}) => new Response(status === 204 ? null : body, { status, headers });

describe("[GA-LOAD-SUB4] DownloadButton: fetch + blob, errores legibles", () => {
  it.each([
    [413, "", HC_EXPORT_COPY.fichaTooLarge],
    [429, "Descargaste muchos reportes. Esperá 10 minutos.", "Descargaste muchos reportes. Esperá 10 minutos."],
    [429, "", HC_EXPORT_COPY.rateLimited],
    [503, "", FICHA_CARD_COPY.downloadUnavailable],
  ])("%i → %s", async (status, body, msg) => {
    const save = vi.fn();
    const r = await runDownload("/api/x/export", "x.csv", { fetch: async () => resp(status, body), save, load: realRuntime });
    expect(r).toEqual({ ok: false, error: msg });
    expect(r.ok ? "" : r.error).toBe(downloadErrorMessage(status, body || null));
    expect(save).not.toHaveBeenCalled();
  });

  it("ok: guarda el blob con el nombre del Content-Disposition (o el de respaldo); sin red: mensaje de conexión", async () => {
    const save = vi.fn();
    const fetchSpy = vi.fn(async () => resp(200, "a,b", { "Content-Disposition": `attachment; filename*=UTF-8''pacientes%20nov.csv` }));
    const r = await runDownload("/api/pacientes/export", "pacientes.csv", { fetch: fetchSpy as unknown as typeof fetch, save, load: realRuntime });
    expect(r).toEqual({ ok: true, filename: "pacientes nov.csv" });
    expect(fetchSpy).toHaveBeenCalledWith("/api/pacientes/export", { credentials: "same-origin", cache: "no-store" });
    expect(save.mock.calls[0][1]).toBe("pacientes nov.csv");
    expect(await (save.mock.calls[0][0] as Blob).text()).toBe("a,b");

    const r2 = await runDownload("/api/x", "x.csv", { fetch: async () => resp(200, "z"), save, load: realRuntime });
    expect(r2).toEqual({ ok: true, filename: "x.csv" });
    const r3 = await runDownload("/api/x", "x.csv", { fetch: async () => Promise.reject(new TypeError("offline")), save, load: realRuntime });
    expect(r3).toEqual({ ok: false, error: FICHA_CARD_COPY.downloadNetwork });
  });

  it("render: un <button> (no un <a> ni window.open) con el texto; «Preparando…» es el default de busyText", () => {
    const out = html(<DownloadButton href="/api/reportes/excel" filename="reporte.xlsx">Descargar Excel</DownloadButton>);
    expect(out).toBe('<button class="k-btn k-btn-ghost" type="button">Descargar Excel</button>');
    const src = readFileSync(join(process.cwd(), "components/ui/download-button.tsx"), "utf8");
    expect(src).toContain('busyText = "Preparando…"');
    expect(src).not.toMatch(/window\.open\(/);
  });
});

describe("[GA-LOAD-SUB5] DownloadButton: el código de la descarga se carga al clic", () => {
  it("no hay import estático de la lógica ni de los copys de fichas; solo `import()`", () => {
    const src = readFileSync(join(process.cwd(), "components/ui/download-button.tsx"), "utf8");
    const staticImports = [...src.matchAll(/^import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(staticImports).toEqual(["react", "@/components/ui/button"]);
    expect(src).toContain('import("@/components/fichas/ficha-share-download-logic")');
    expect(src).toContain('import("@/components/fichas/fichas-copy")');
  });

  it("el runtime se pide recién al descargar (una vez por clic), y si el import falla hay un mensaje legible", async () => {
    const load = vi.fn(realRuntime);
    html(<DownloadButton href="/api/x" filename="x.csv">Bajar</DownloadButton>);
    expect(load).not.toHaveBeenCalled();
    await runDownload("/api/x", "x.csv", { fetch: async () => resp(200, "z"), save: vi.fn(), load });
    expect(load).toHaveBeenCalledTimes(1);
    const r = await runDownload("/api/x", "x.csv", { fetch: vi.fn(), load: () => Promise.reject(new Error("ChunkLoadError")) });
    expect(r).toEqual({ ok: false, error: FICHA_CARD_COPY.downloadNetwork });
  });
});
