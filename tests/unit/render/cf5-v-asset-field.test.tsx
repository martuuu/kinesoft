import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * [CF5-V2] Campo del logo / firma (`PracticeAssetField`, real) mientras sube o quita: el botón que se tocó dice
 * «Subiendo…» / «Quitando…» con `aria-busy` (el único estado con cursor de carga) y el otro queda deshabilitado sin
 * cambiar de texto; el `<input type="file">` también se deshabilita (no se puede elegir otra imagen en el medio).
 *
 * Por qué con el hook mockeado: vitest renderiza con `renderToStaticMarkup` (sin clics, React estable), así que el
 * estado «en vuelo» no se puede alcanzar de verdad. Se mockea SOLO `useSaveAction` (su lógica tiene sus propios tests,
 * [CF5-A1..A5]) para fijar qué `key` está ocupada; el componente, el `Button` y el copy son los reales. Antes de CF5 el
 * campo tenía un único `pending` y un `op` aparte: si se cruzaban, «Quitar» decía «Subiendo…» ([T4-Z]).
 */
const { busyKey } = vi.hoisted(() => ({ busyKey: { current: null as string | null } }));

vi.mock("@/hooks/use-save-action", () => ({
  useSaveAction: () => ({
    run: async () => ({ kind: "skipped" }),
    busy: busyKey.current !== null,
    isBusy: (k = "save") => busyKey.current === k,
    justSaved: () => false,
    markEdited: () => {},
    error: null,
    fieldErrors: undefined,
    clearError: () => {},
  }),
}));
vi.mock("@/lib/practice-assets", () => ({
  getPracticeAssetPreviewUrl: async () => ({ ok: true, data: { url: null } }),
  uploadTenantLogo: async () => ({ ok: true, data: { updatedAt: "2026-11-10T12:00:00.000Z" } }),
  removeTenantLogo: async () => ({ ok: true, data: undefined }),
  uploadOwnSignature: async () => ({ ok: true, data: { updatedAt: "2026-11-10T12:00:00.000Z" } }),
  removeOwnSignature: async () => ({ ok: true, data: undefined }),
}));

import { PracticeAssetField } from "@/components/configuracion/panels/practice-asset-field";
import { FICHAS_SETTINGS_COPY as COPY } from "@/components/configuracion/panels/fichas-settings-copy";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";

const render = (busy: string | null, has = true) => {
  busyKey.current = busy;
  return renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>
        <PracticeAssetField
          kind="logo"
          initial={{ has, updatedAt: has ? "2026-11-01T12:00:00.000Z" : null }}
          label={COPY.logo}
          hint={COPY.logoHint}
          formatHint="PNG o JPG."
        />
      </ConfirmProvider>
    </ToastProvider>
  );
};

/** Los `<button>` del campo (sin los del provider de toasts/confirm, que no pinta nada cerrado). */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]);
const byText = (html: string, text: string) => buttons(html).find((b) => b.includes(`>${text}</button>`));
const fileInput = (html: string) => /<input[^>]*type="file"[^>]*>/.exec(html)?.[0] ?? "";

describe("[CF5-V2] logo del consultorio: estado ocupado del campo de archivo", () => {
  it("en reposo: «Cambiar imagen» y «Quitar» habilitados, sin aria-busy; el input de archivo habilitado", () => {
    const html = render(null);
    const change = byText(html, COPY.replace);
    const remove = byText(html, COPY.remove);
    expect(change).toBeDefined();
    expect(remove).toBeDefined();
    for (const b of [change!, remove!]) {
      expect(b).not.toContain("aria-busy");
      expect(b).not.toContain('disabled=""');
    }
    expect(fileInput(html)).not.toContain('disabled=""');
  });

  it("subiendo: el botón dice «Subiendo…» con aria-busy; «Quitar» deshabilitado sin cambiar de texto; input deshabilitado", () => {
    const html = render("upload");
    const up = byText(html, COPY.uploading);
    expect(up).toBeDefined();
    expect(up).toContain('aria-busy="true"');
    expect(up).toContain('disabled=""');
    expect(up).toContain(`aria-label="${COPY.uploading}: ${COPY.logo}"`);
    const remove = byText(html, COPY.remove);
    expect(remove).toBeDefined();
    expect(remove).toContain('disabled=""');
    expect(remove).not.toContain("aria-busy");
    expect(html).not.toContain(COPY.removing);
    expect(fileInput(html)).toContain('disabled=""');
  });

  it("quitando: «Quitando…» con aria-busy en «Quitar»; el de subir NO dice «Subiendo…» (el bug de [T4-Z])", () => {
    const html = render("remove");
    const rm = byText(html, COPY.removing);
    expect(rm).toBeDefined();
    expect(rm).toContain('aria-busy="true"');
    expect(rm).toContain(`aria-label="${COPY.removing}: ${COPY.logo}"`);
    const change = byText(html, COPY.replace);
    expect(change).toBeDefined();
    expect(change).toContain('disabled=""');
    expect(change).not.toContain("aria-busy");
    expect(html).not.toContain(COPY.uploading);
  });

  it("sin imagen: «Subir imagen» y sin «Quitar»", () => {
    const html = render(null, false);
    expect(byText(html, COPY.upload)).toBeDefined();
    expect(byText(html, COPY.remove)).toBeUndefined();
    expect(html).toContain(COPY.noImage);
  });
});
