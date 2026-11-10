import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

/**
 * [CF4-BTN] «Tu anticipación del turnero se cuelga» (CF4 §31.2). No se colgaba: tras guardar, el «Guardar» quedaba
 * deshabilitado (sin cambios) con el mismo texto y el cursor de «cargando» de `.k-btn:disabled`. Ahora los tres estados
 * se distinguen por texto y atributos:
 * - [CF4-BTN1] sin cambios → «Sin cambios», disabled, SIN aria-busy (cursor not-allowed, no progress);
 * - [CF4-BTN2] guardando → «Guardando…», disabled + aria-busy (el único con cursor de progreso);
 * - [CF4-BTN3] guardado → «Guardado ✓» en el role=status, que se borra al volver a editar.
 *
 * Render real (`renderToStaticMarkup`: no hay jsdom, así que un clic no se puede simular). Los editores se montan
 * enteros en su estado inicial (BTN1); los estados de después de un clic se prueban sobre `InlineSave`, el mismo
 * símbolo que los editores montan, y sobre `Button` con `busy`. Se mockean solo las server actions y `next/*`.
 */
vi.mock("next/navigation", () => ({
  usePathname: () => "/configuracion",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));
vi.mock("@/lib/practitioner-schedule", () => ({
  setPractitionerBookingCap: async () => ({ ok: true, data: undefined }),
  setPractitionerAgendaRules: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-self-settings", () => ({
  setPractitionerPublicLead: async () => ({ ok: true, data: { publicMinLeadMinutes: null } }),
  hidePractitionerLeadContact: async () => ({ ok: true, data: { show: false } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { PractitionerLeadEditor } from "@/components/configuracion/panels/practitioners/lead-editor";
import { PractitionerAgendaRulesEditor } from "@/components/configuracion/panels/practitioners/agenda-rules-editor";
import { BookingCapEditor } from "@/components/configuracion/panels/practitioners/practitioner-panel";
import {
  INLINE_SAVE_COPY,
  InlineSave,
  inlineSaveState,
} from "@/components/configuracion/panels/practitioners/inline-save";
import { Button } from "@/components/ui/button";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";

const wrap = (el: ReactElement) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{el}</ConfirmProvider>
    </ToastProvider>
  );
/** El `<button>` del pie `InlineSave` (el único `<button>` dentro de `data-inline-save`). */
const saveButton = (h: string) => h.match(/<div data-inline-save[^>]*>[\s\S]*?(<button[^>]*>[\s\S]*?<\/button>)/)?.[1] ?? "";
const status = (h: string) => h.match(/<span role="status"[^>]*>([\s\S]*?)<\/span>/)?.[1];
const noop = () => {};

describe("[CF4-BTN1] sin cambios → «Sin cambios», deshabilitado, sin aria-busy", () => {
  it("anticipación (Mi agenda, self): recién montado", () => {
    const h = wrap(<PractitionerLeadEditor practitionerId="p1" practitionerName="Ana" own={180} tenant={60} self />);
    const b = saveButton(h);
    expect(b).toContain(`>${INLINE_SAVE_COPY.noChanges}</button>`);
    // [CF4-ZF2-5] aria-disabled, no el nativo (el foco no se cae al <body> al guardar con teclado).
    expect(b).toMatch(/<button[^>]*aria-disabled="true"/);
    expect(b).not.toMatch(/ disabled=""/);
    expect(b).not.toContain("aria-busy");
    // No dice «Guardar anticipación» deshabilitado (eso era lo que parecía colgado).
    expect(b).not.toContain("Guardar anticipación");
    expect(status(h)).toBe("");
  });

  it("reglas de la agenda (Profesionales › Horarios): recién montado", () => {
    const h = wrap(
      <PractitionerAgendaRulesEditor
        practitionerId="p1"
        practitionerName="Ana"
        rules={{
          allowParallelServices: false,
          agendaSlotStepMin: null,
          publicSlotStepMin: 30,
          tenant: { agendaSlotStepMin: null, publicSlotStepMin: null },
        }}
      />
    );
    const b = saveButton(h);
    expect(b).toContain(`>${INLINE_SAVE_COPY.noChanges}</button>`);
    // [CF4-ZF2-5] aria-disabled, no el nativo (el foco no se cae al <body> al guardar con teclado).
    expect(b).toMatch(/<button[^>]*aria-disabled="true"/);
    expect(b).not.toMatch(/ disabled=""/);
    expect(b).not.toContain("aria-busy");
    expect(b).not.toContain("Guardar reglas");
    expect(status(h)).toBe("");
  });

  // Handoff BTN-1 (aplicado por PNU): el tope de turnos de Profesionales › Horarios con el mismo pie.
  it("tope de turnos (Profesionales › Horarios): recién montado", () => {
    const h = wrap(
      <BookingCapEditor practitionerId="p1" practitionerName="Ana" cap={{ mode: "INHERIT", count: null, intervalMin: null, tenant: null }} />
    );
    const b = saveButton(h);
    expect(b).toContain(`>${INLINE_SAVE_COPY.noChanges}</button>`);
    // [CF4-ZF2-5] aria-disabled, no el nativo (el foco no se cae al <body> al guardar con teclado).
    expect(b).toMatch(/<button[^>]*aria-disabled="true"/);
    expect(b).not.toMatch(/ disabled=""/);
    expect(b).not.toContain("aria-busy");
    expect(b).not.toContain("Guardar tope");
    expect(h).not.toContain("Tope guardado.");
  });

  it("con cambios el botón vuelve a decir la acción y se habilita", () => {
    const h = renderToStaticMarkup(<InlineSave dirty busy={false} justSaved={false} label="Guardar anticipación" onSave={noop} />);
    const b = saveButton(h);
    expect(b).toContain(">Guardar anticipación</button>");
    expect(b).not.toContain("disabled");
    expect(b).not.toContain("aria-busy");
  });
});

describe("[CF4-BTN2] guardando → aria-busy", () => {
  it("InlineSave con busy: «Guardando…», disabled y aria-busy, sin «Guardado ✓»", () => {
    const h = renderToStaticMarkup(<InlineSave dirty busy justSaved label="Guardar reglas" onSave={noop} />);
    const b = saveButton(h);
    expect(b).toContain(`>${INLINE_SAVE_COPY.saving}</button>`);
    // [CF4-ZF2-5] aria-disabled, no el nativo (el foco no se cae al <body> al guardar con teclado).
    expect(b).toMatch(/<button[^>]*aria-disabled="true"/);
    expect(b).not.toMatch(/ disabled=""/);
    expect(b).toMatch(/<button[^>]*aria-busy="true"/);
    expect(status(h)).toBe("");
  });

  it("Button: `busy` deshabilita y pone aria-busy; `disabled` solo, no (API vieja intacta)", () => {
    const busy = renderToStaticMarkup(<Button busy>Ocultando…</Button>);
    expect(busy).toMatch(/disabled=""/);
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain('class="k-btn k-btn-primary"');

    const off = renderToStaticMarkup(<Button disabled>Guardar</Button>);
    expect(off).toMatch(/disabled=""/);
    expect(off).not.toContain("aria-busy");

    const plain = renderToStaticMarkup(<Button busy={false} onClick={noop}>Guardar</Button>);
    expect(plain).not.toContain("disabled");
    expect(plain).not.toContain("aria-busy");
  });
});

describe("[CF4-ZF2-5] InlineSave deshabilitado sin `disabled` nativo: el foco no se pierde", () => {
  // El elemento real que arma InlineSave (sin DOM): el Button del pie y su onClick.
  const footButton = (p: Parameters<typeof InlineSave>[0]) => {
    const root = InlineSave(p) as ReactElement<{ children: ReactElement[] }>;
    return root.props.children[1] as ReactElement<{ onClick: () => void; "aria-disabled"?: boolean; disabled?: boolean }>;
  };
  it("sin cambios o guardando, el clic (o Enter) no llama a onSave; con cambios sí", () => {
    const onSave = vi.fn();
    footButton({ dirty: false, busy: false, justSaved: false, label: "Guardar", onSave }).props.onClick();
    footButton({ dirty: true, busy: true, justSaved: false, label: "Guardar", onSave }).props.onClick();
    expect(onSave).not.toHaveBeenCalled();
    const live = footButton({ dirty: true, busy: false, justSaved: false, label: "Guardar", onSave });
    expect(live.props["aria-disabled"]).toBeUndefined();
    live.props.onClick();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  it("nunca pasa `disabled` ni `busy` (los dos ponen el nativo) al Button", () => {
    const b = footButton({ dirty: true, busy: true, justSaved: false, label: "Guardar", onSave: noop });
    expect(b.props.disabled).toBeUndefined();
    expect((b.props as { busy?: boolean }).busy).toBeUndefined();
    expect(b.props["aria-disabled"]).toBe(true);
  });
});

describe("[CF4-BTN3] guardado → «Guardado ✓» al lado (role=status), hasta volver a editar", () => {
  it("recién guardado y sin cambios: «Guardado ✓» en el status y el botón «Sin cambios»", () => {
    const h = renderToStaticMarkup(<InlineSave dirty={false} busy={false} justSaved label="Guardar anticipación" onSave={noop} />);
    expect(status(h)).toBe(INLINE_SAVE_COPY.saved);
    expect(saveButton(h)).toContain(`>${INLINE_SAVE_COPY.noChanges}</button>`);
  });

  it("al volver a editar (dirty) el «Guardado ✓» se va aunque justSaved no se haya limpiado todavía", () => {
    expect(inlineSaveState({ dirty: true, busy: false, justSaved: true, label: "Guardar" }).showSaved).toBe(false);
  });

  it("un error sin campo reemplaza al status por un alert", () => {
    const h = renderToStaticMarkup(
      <InlineSave dirty busy={false} justSaved={false} label="Guardar reglas" onSave={noop} error="Profesional no encontrado." />
    );
    expect(h).toContain('<span role="alert"');
    expect(h).toContain("Profesional no encontrado.");
    expect(status(h)).toBeUndefined();
  });
});
