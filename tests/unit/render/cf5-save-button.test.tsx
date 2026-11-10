import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

/**
 * [CF5-A6/A7] Botones del guardado (§32, diseño UX §1b). Render real con `renderToStaticMarkup` (sin jsdom: un clic no
 * se simula; la guardia del clic se prueba llamando el `onClick` del elemento que arma `SaveButton`).
 */
import { SAVE_BUTTON_COPY, SaveButton, saveButtonState } from "@/components/ui/save-button";
import { INLINE_SAVE_COPY, inlineSaveState } from "@/components/configuracion/panels/practitioners/inline-save";
import { Button } from "@/components/ui/button";

const button = (h: string) => h.match(/<button[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
const status = (h: string) => h.match(/<span role="status"[^>]*>([\s\S]*?)<\/span>/)?.[1];

describe("[CF5-A6] SaveButton: «Sin cambios» / «Guardando…» / «Guardado ✓»", () => {
  it("sin cambios: «Sin cambios», aria-disabled (no el nativo), sin aria-busy", () => {
    const h = renderToStaticMarkup(<SaveButton dirty={false} busy={false} label="Guardar horarios" onSave={() => {}} />);
    const b = button(h);
    expect(b).toContain(">Sin cambios</button>");
    expect(b).toContain('aria-disabled="true"');
    expect(b).not.toMatch(/ disabled=""/);
    expect(b).not.toContain("aria-busy");
    expect(b).toContain('data-save-state="clean"');
    expect(status(h)).toBe("");
  });

  it("guardando: «Guardando…» (o el propio), aria-busy, gana sobre «Guardado»", () => {
    const h = renderToStaticMarkup(<SaveButton dirty busy justSaved label="Guardar" />);
    const b = button(h);
    expect(b).toContain(">Guardando…</button>");
    expect(b).toContain('aria-busy="true"');
    expect(b).toContain('aria-disabled="true"');
    expect(b).not.toMatch(/ disabled=""/);
    const own = renderToStaticMarkup(<SaveButton busy savingText="Eliminando…" label="Eliminar" />);
    expect(button(own)).toContain(">Eliminando…</button>");
  });

  it("recién guardado: «Guardado ✓» en el botón y en la región viva oculta (siempre montada)", () => {
    const h = renderToStaticMarkup(<SaveButton dirty={false} busy={false} justSaved label="Guardar" />);
    expect(button(h)).toContain(">Guardado ✓</button>");
    expect(button(h)).toContain('data-save-state="saved"');
    expect(status(h)).toBe("Guardado ✓");
    expect(h).toContain('class="k-sr-only"');
  });

  it("con cambios: la acción, habilitado; un alta (dirty por default) también; submit conserva el type", () => {
    const h = renderToStaticMarkup(<SaveButton dirty busy={false} justSaved label="Guardar horarios" />);
    expect(button(h)).toContain(">Guardar horarios</button>");
    expect(button(h)).not.toContain("disabled");
    expect(button(h)).not.toContain("aria-busy");
    const create = renderToStaticMarkup(<SaveButton busy={false} type="submit" variant="lime" label="Crear paciente" />);
    expect(button(create)).toContain('type="submit"');
    expect(button(create)).toContain("k-btn-lime");
    expect(button(create)).toContain(">Crear paciente</button>");
  });

  it("la guardia del clic: deshabilitado o guardando no llama a onSave ni deja seguir al submit", () => {
    const onSave = vi.fn();
    const btnOf = (el: ReactElement) =>
      (SaveButton(el.props as Parameters<typeof SaveButton>[0]) as ReactElement<{ children: ReactElement[] }>).props.children[0] as ReactElement<{
        onClick: (e?: { preventDefault(): void }) => void;
      }>;
    const prevent = vi.fn();
    btnOf(<SaveButton dirty={false} busy={false} label="G" onSave={onSave} />).props.onClick({ preventDefault: prevent });
    btnOf(<SaveButton busy label="G" onSave={onSave} />).props.onClick({ preventDefault: prevent });
    expect(onSave).not.toHaveBeenCalled();
    expect(prevent).toHaveBeenCalledTimes(2);
    btnOf(<SaveButton busy={false} label="G" onSave={onSave} />).props.onClick({ preventDefault: prevent });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(prevent).toHaveBeenCalledTimes(2);
  });

  it("InlineSave (CF4) usa la misma lógica y el mismo copy", () => {
    expect(INLINE_SAVE_COPY).toBe(SAVE_BUTTON_COPY);
    for (const s of [
      { dirty: false, busy: false, justSaved: true, label: "G" },
      { dirty: true, busy: true, justSaved: false, label: "G" },
      { dirty: true, busy: false, justSaved: true, label: "G" },
    ]) {
      expect(inlineSaveState(s)).toEqual(saveButtonState(s));
    }
  });
});

describe("[CF5-A7] Button busyText", () => {
  it("con busy reemplaza el texto; sin busy, el children de siempre", () => {
    const busy = renderToStaticMarkup(
      <Button busy busyText="Guardando…" onClick={() => {}}>
        Guardar
      </Button>
    );
    expect(busy).toContain(">Guardando…</button>");
    expect(busy).toContain('aria-busy="true"');
    expect(busy).not.toContain("busyText");
    const idle = renderToStaticMarkup(
      <Button busy={false} busyText="Guardando…">
        Guardar
      </Button>
    );
    expect(idle).toBe('<button class="k-btn k-btn-primary">Guardar</button>');
  });

  it("sin busyText, busy no cambia children (API de CF4 intacta) y el orden de atributos es el de antes", () => {
    expect(renderToStaticMarkup(<Button busy>Ocultando…</Button>)).toBe(
      '<button class="k-btn k-btn-primary" disabled="" aria-busy="true">Ocultando…</button>'
    );
    expect(renderToStaticMarkup(<Button type="submit" disabled={false} busy>Guardar</Button>)).toBe(
      '<button class="k-btn k-btn-primary" type="submit" disabled="" aria-busy="true">Guardar</button>'
    );
  });
});
