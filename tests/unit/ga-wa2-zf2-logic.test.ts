/**
 * [GA-WA2-ZF2-*] GA WA2 · ZF2 (fixer de UI del cierre de WA2) · lógica pura de los hallazgos ZB-1, ZB-2, ZB-5, ZB-7 y
 * ZB-8 del revisor ZB. Símbolos reales: `lib/slot-picker-state.ts` (tira de días y hora manual) y
 * `components/ui/phone-input-logic.ts` (el `PhoneInput`). El render y los pines de fuente están en
 * `tests/unit/render/ga-wa2-zf2.test.tsx`. Correr con TZ=UTC.
 */
import { describe, expect, it } from "vitest";
import {
  MANUAL_ENTRY_INITIAL,
  OTHER_TIME_CTA,
  dayStripArrowTarget,
  dayStripTabStop,
  manualEntryReducer,
  manualEntryView,
  stripChipVisible,
} from "@/lib/slot-picker-state";
import { stripChips } from "@/components/agenda/booking-modal/day-chips";
import {
  derivePhoneInput,
  initialPhoneInput,
  kindKnownAfterEdit,
  phoneHelpText,
  settlePhoneText,
} from "@/components/ui/phone-input-logic";

const TODAY = "2026-11-10";

describe("[GA-WA2-ZF2-1] tira de días: el chip tabbable y el destino de ←/→ (ZB-1)", () => {
  const chips = stripChips(TODAY, TODAY);

  it("el elegido visible es el tabbable", () => {
    expect(dayStripTabStop(chips, TODAY, 0)).toBe(0);
    expect(dayStripTabStop(chips, "2026-11-19", 1)).toBe(9);
  });

  it("paginado con ‹ › sin elegir: el elegido quedó oculto y el tabbable es el primero de la mitad a la vista", () => {
    // Elegido hoy (mitad 0) y el escritorio mostrando la mitad 1: antes el 0 lo tenía el chip oculto y Tab salteaba la tira.
    const i = dayStripTabStop(chips, TODAY, 1);
    expect(i).toBe(7);
    expect(stripChipVisible(chips[i], 1)).toBe(true);
    expect(stripChipVisible(chips[0], 1)).toBe(false);
    // Y al revés: elegido en la mitad 1, mirando la 0.
    expect(dayStripTabStop(chips, "2026-11-20", 0)).toBe(0);
  });

  it("el «Hoy» antepuesto (desk «all») se ve en las dos mitades", () => {
    const far = stripChips("2026-12-01", TODAY);
    expect(far[0]).toMatchObject({ key: TODAY, desk: "all" });
    expect(dayStripTabStop(far, TODAY, 1)).toBe(0);
    // Elegido un día lejano de la mitad 0 mirando la 1: el primero visible es el «Hoy» antepuesto.
    expect(dayStripTabStop(far, "2026-12-01", 1)).toBe(0);
  });

  it("día que no está en la tira: el primero visible", () => {
    expect(dayStripTabStop(chips, "2027-01-01", 0)).toBe(0);
    expect(dayStripTabStop(chips, "2027-01-01", 1)).toBe(7);
  });

  it("←/→ (y ↑/↓): el vecino acotado; otra tecla, nada. → desde el último de la mitad 0 cruza a la 1 (el efecto lo enfoca)", () => {
    expect(dayStripArrowTarget("ArrowRight", 6, 14)).toBe(7);
    expect(chips[7].desk).toBe(1);
    expect(dayStripArrowTarget("ArrowDown", 0, 14)).toBe(1);
    expect(dayStripArrowTarget("ArrowLeft", 7, 14)).toBe(6);
    expect(dayStripArrowTarget("ArrowUp", 0, 14)).toBe(0);
    expect(dayStripArrowTarget("ArrowRight", 13, 14)).toBe(13);
    expect(dayStripArrowTarget("Enter", 3, 14)).toBeNull();
    expect(dayStripArrowTarget("ArrowRight", 0, 0)).toBeNull();
  });
});

describe("[GA-WA2-ZF2-7] «¿Otro horario?» no se ofrece con el par inválido y el selector «cualquiera» (ZB-7)", () => {
  it("`allowManual: false` saca el botón; plegado igual", () => {
    const v = manualEntryView(MANUAL_ENTRY_INITIAL, true, { allowManual: false });
    expect(v.cta).toBeNull();
    expect(v.collapsed).toBe(true);
    expect(manualEntryView(MANUAL_ENTRY_INITIAL, true).cta).toBe(OTHER_TIME_CTA);
    expect(manualEntryView(MANUAL_ENTRY_INITIAL, true, { allowManual: true }).cta).toBe(OTHER_TIME_CTA);
  });
});

describe("[GA-WA2-ZF2-8] con la hora manual abierta el botón no se muestra (ZB-8)", () => {
  it("abierta (con o sin editar): sin CTA; al elegir de la lista sin editar se pliega y vuelve", () => {
    const opened = manualEntryReducer(MANUAL_ENTRY_INITIAL, { type: "open" });
    expect(manualEntryView(opened, true)).toMatchObject({ cta: null, collapsed: false, label: "Fecha y hora exacta" });
    const edited = manualEntryReducer(opened, { type: "edit" });
    expect(manualEntryView(edited, true).cta).toBeNull();
    const picked = manualEntryReducer(opened, { type: "picked" });
    expect(manualEntryView(picked, true)).toMatchObject({ cta: OTHER_TIME_CTA, collapsed: true });
  });
});

describe("[GA-WA2-ZF2-2] interruptor «Celular / Fijo» solo si la persona tipea un ambiguo (ZB-2)", () => {
  const view = (text: string, kindKnown: boolean, kindChoice: "mobile" | "landline" = "mobile") =>
    derivePhoneInput(text, { mode: "any", kindChoice, settled: true, kindKnown });

  it("celular guardado: se ve «11 2345-6789» y el interruptor NO aparece", () => {
    const init = initialPhoneInput("+5491123456789");
    expect(init).toEqual({ text: "11 2345-6789", kindChoice: "mobile", legacy: false, kindKnown: true });
    expect(view(init.text, init.kindKnown).showKindToggle).toBe(false);
    // Sin el arreglo (kindKnown false) aparecía.
    expect(view(init.text, false).showKindToggle).toBe(true);
  });

  it("fijo guardado: tampoco (el tipo lo dice el número); sigue la ayuda de fijo", () => {
    const init = initialPhoneInput("+541143215678");
    expect(init.kindKnown).toBe(true);
    const v = view(init.text, init.kindKnown, init.kindChoice);
    expect(v.showKindToggle).toBe(false);
    expect(v.kind).toBe("landline");
    expect(v.help?.text).toMatch(/Es un fijo/);
  });

  it("vacío o viejo que no parsea: tipo no sabido", () => {
    expect(initialPhoneInput("").kindKnown).toBe(false);
    expect(initialPhoneInput("llamar a la tarde").kindKnown).toBe(false);
  });

  it("tipeó `011 15 2345-6789`: sin interruptor mientras escribe NI al salir (el normalizado es ambiguo, el tipo ya se sabe)", () => {
    const typed = "011 15 2345-6789";
    const known = kindKnownAfterEdit(typed, "mobile");
    expect(known).toBe(true);
    expect(view(typed, known).showKindToggle).toBe(false);
    const s = settlePhoneText(typed, "mobile", known);
    expect(s).toEqual({ text: "11 2345-6789", kindChoice: "mobile", kindKnown: true });
    expect(view(s.text, s.kindKnown).showKindToggle).toBe(false);
    // Aunque el estado previo fuera «no sabido», lo no ambiguo lo fija al salir.
    expect(settlePhoneText(typed, "mobile", false).kindKnown).toBe(true);
  });

  it("tipeó un ambiguo (`11 2345 6789`): el interruptor aparece y se queda al salir", () => {
    const typed = "11 2345 6789";
    const known = kindKnownAfterEdit(typed, "mobile");
    expect(known).toBe(false);
    expect(view(typed, known).showKindToggle).toBe(true);
    const s = settlePhoneText(typed, "landline", known);
    expect(s.kindKnown).toBe(false);
    expect(view(s.text, s.kindKnown, s.kindChoice).showKindToggle).toBe(true);
  });

  it("en `mobile` nunca hay interruptor (como antes)", () => {
    expect(derivePhoneInput("11 2345 6789", { mode: "mobile", kindChoice: "mobile", settled: true }).showKindToggle).toBe(false);
  });
});

describe("[GA-WA2-ZF2-5] «Se guarda como…» no pisa la ayuda donde no se guarda nada (ZB-5)", () => {
  const ok = derivePhoneInput("11 2345 6789", { mode: "mobile", kindChoice: "mobile", settled: true });

  it("default: el «Se guarda como…» con el chip (como siempre)", () => {
    expect(phoneHelpText(ok, "Te quedan 3 pruebas.")).toMatchObject({ tone: "ok", text: "Se guarda como +54 9 11 2345-6789", chip: "WhatsApp ✓" });
  });

  it("`showSavedAs: false`: la ayuda propia + el chip; sin ayuda, solo el chip", () => {
    expect(phoneHelpText(ok, "Te quedan 3 pruebas.", false)).toEqual({ tone: "hint", text: "Te quedan 3 pruebas.", chip: "WhatsApp ✓" });
    expect(phoneHelpText(ok, undefined, false)).toEqual({ tone: "ok", text: "", chip: "WhatsApp ✓" });
  });

  it("los avisos (fijo, exterior) no se tocan; sin ayuda del campo, la `hint`", () => {
    const foreign = derivePhoneInput("+34 612 345 678", { mode: "any", kindChoice: "mobile", settled: true });
    expect(phoneHelpText(foreign, "x", false)?.tone).toBe("info");
    const empty = derivePhoneInput("", { mode: "mobile", kindChoice: "mobile", settled: true });
    expect(phoneHelpText(empty, "Te quedan 3 pruebas.", false)).toEqual({ tone: "hint", text: "Te quedan 3 pruebas.", chip: null });
  });
});
