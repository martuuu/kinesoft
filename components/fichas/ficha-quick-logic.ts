/**
 * [MB2-HC · C-MB2-HC] Lógica PURA de la ficha rápida del celular (`FichaDrawer variant="quick"`). La testea
 * `tests/unit/mb2-hc.test.ts` (sin React ni DOM).
 *
 * Por qué una variante y no el Drawer de siempre: en el celular el Drawer enfocaba el campo al abrir y el foco bajaba
 * Tiptap+ProseMirror (~100 kB gz, `HcEditorField` lo pide al enfocar): el profesional que entre turno y turno quiere
 * anotar tres líneas esperaba el chunk y el swap a `contenteditable` (que en algunos teclados de Android se lleva mal).
 * La rápida escribe en un `<textarea>` plano y guarda con la MISMA action (`createClinicalNote`, por el mismo `submit`
 * de `FichaForm`), con `bodyDoc = plainTextToHcDoc(text)`: el mismo doc que ya emitía el textarea del editor antes del
 * swap. «Dar formato» monta el editor de siempre con lo escrito.
 */
import { HC_DOC_MAX_CHARS, plainTextToHcDoc, type HcDoc } from "@/lib/hc-doc";
import type { UiTier } from "@/lib/ui-tier";
import type { FichaFormMode, HcEditorChange } from "@/components/fichas/fichas-ui-types";
import { counterText, HC_COUNTER_WARN_LEFT } from "@/components/fichas/hc-editor-field-logic";
import { HC_EDITOR_COPY, QUICK_FICHA_COPY } from "@/components/fichas/fichas-copy";

/** Lo que el textarea plano le pasa al formulario en cada tecla: el mismo cambio que el textarea de `HcEditorField`. */
export function quickTextChange(text: string): HcEditorChange {
  return { doc: plainTextToHcDoc(text), text, rich: false };
}

/**
 * ¿El doc es exactamente lo que daría el texto plano? Un borrador restaurado con negritas o listas (escrito en el
 * editor del tablet o del composer de escritorio, mismo usuario y paciente) NO se abre en el textarea plano: el
 * primer tecleo lo reemplazaría por `plainTextToHcDoc` y el formato se perdería sin aviso. Ahí la rápida arranca con
 * el editor («Dar formato» ya hecho).
 */
export function isPlainDoc(doc: HcDoc | null, text: string): boolean {
  if (!doc) return true;
  return JSON.stringify(doc) === JSON.stringify(plainTextToHcDoc(text));
}

/** Variante pedida por el caller: `quick` / `full` fija; sin pedir, la decide el tier (solo comportamiento). */
export type FichaDrawerVariant = "quick" | "full";

/**
 * Qué formulario monta `FichaDrawer`. La rápida es solo para CREAR: editar o enmendar abre una ficha que puede tener
 * formato, y un textarea plano lo aplanaría. Sin pedido explícito, rápida en el teléfono (< 768, `useUiTier`); en tablet
 * y escritorio el Drawer de siempre. El Drawer no sale en el HTML del server (siempre es `next/dynamic` con
 * `ssr:false` o se monta tras un clic), así que decidir con el tier no cambia ningún markup del SSR.
 */
export function fichaDrawerVariant(input: {
  requested?: FichaDrawerVariant;
  tier: UiTier;
  mode: FichaFormMode["type"];
}): FichaDrawerVariant {
  if (input.mode !== "create") return "full";
  if (input.requested) return input.requested;
  return input.tier === "phone" ? "quick" : "full";
}

/** Palabras del texto (para la línea de abajo del textarea). */
export function wordCount(text: string): number {
  const t = text.trim();
  return t === "" ? 0 : t.split(/\s+/).length;
}

/**
 * Línea de abajo del textarea: la pista mientras está vacío, las palabras mientras escribe y, cerca del tope de
 * caracteres de la ficha (el mismo que valida el server), lo que queda o cuánto se pasó (copy del contador del editor).
 */
export function quickMetaLine(text: string, max: number = HC_DOC_MAX_CHARS): { text: string; tone: "muted" | "warn" | "danger" } {
  const len = text.length;
  if (len > max || max - len <= HC_COUNTER_WARN_LEFT) {
    return counterText(len, max, {
      counter: HC_EDITOR_COPY.counter,
      charsLeft: HC_EDITOR_COPY.charsLeft,
      overBy: HC_EDITOR_COPY.overBy,
    });
  }
  const n = wordCount(text);
  return { text: n === 0 ? QUICK_FICHA_COPY.hint : QUICK_FICHA_COPY.words(n), tone: "muted" };
}
