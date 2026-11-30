/**
 * GA WA2 · TEL-UI (C-TEL-3) · Lógica pura de `PhoneInput` (`components/ui/phone-input.tsx`): texto visible ↔ E.164,
 * qué ayuda o error mostrar, cuándo ofrecer el interruptor «Celular / Fijo» y qué viaja en el hidden.
 *
 * Por qué vive aparte: el componente es un `"use client"` sin DOM en los tests (vitest corre en `node`), así que todo lo
 * que decide algo está acá y se testea con el símbolo real (`tests/unit/ga-tel-input-logic.test.ts`). El parseo es el de
 * `lib/phone.ts` (C-TEL-1) y los mensajes de error son los de `lib/phone-schema.ts` (C-TEL-2): la UI y el server dicen
 * lo mismo con las mismas palabras.
 *
 * Reglas (C-TEL-3, D-TEL-1, D-TEL-3):
 *   - El adorno «+54» se ve salvo que el texto arranque con `+` o `00` (la persona está cargando un internacional).
 *   - 10 dígitos sin `0` ni `15` (`11 2345 6789`) es ambiguo: se toma como celular y, SOLO con `mode === "any"`, se
 *     ofrece el interruptor «Celular / Fijo». En `mobile` no hay interruptor: un celular es lo único que sirve.
 *   - Un fijo en `mobile` es error en el acto (el número ya está completo); un incompleto o inválido solo es error al
 *     salir del campo (mientras escribe, «11 23» es un número a medio cargar, no un error).
 *   - Extranjero (con `+`/`00`) se acepta salvo `arOnly` (el CHECK `^\+549…` de `Practitioner.contactWhatsapp`).
 *   - Valor viejo que no parsea (D-TEL-2, lectura tolerante): aviso, no error, mientras no se edite. No bloquea guardar
 *     otra cosa (D-TEL-4: el teléfono no tocado no viaja ni se valida).
 *   - Lo que se manda (hidden): el E.164 si sirve; si parsea pero no sirve para el modo (fijo en `mobile`, extranjero
 *     con `arOnly`), su E.164 igual, para que el server lo rechace con el mismo mensaje (el texto nacional `11 4321-5678`
 *     releído en el server sería un celular ambiguo y pasaría como tal); si no parsea, el texto crudo (así el server
 *     devuelve su error en vez de guardar vacío en silencio); `""` si está vacío.
 */
import { formatPhone, formatPhoneNational, parsePhone, type PhoneKind } from "@/lib/phone";
import { PHONE_COPY } from "@/lib/phone-copy";

export type PhoneInputMode = "any" | "mobile";
/** Lo que eligió la persona con el interruptor (o lo que se dedujo de un número no ambiguo). */
export type PhoneKindChoice = "mobile" | "landline";
export type PhoneHelpTone = "hint" | "ok" | "info" | "warn";

export const PHONE_INPUT_COPY = {
  savedAs: (formatted: string) => `Se guarda como ${formatted}`,
  whatsAppChip: "WhatsApp ✓",
  landlineInAny: "Es un fijo: no sirve para WhatsApp",
  foreign: (e164: string) => `Número del exterior: se guarda como ${e164}`,
  legacy: "Este teléfono está cargado de una forma que no reconocemos. Revisalo cuando puedas.",
  kindGroup: "Tipo de teléfono",
  kindMobile: "Celular",
  kindLandline: "Fijo",
  prefix: "+54",
  /**
   * HF-TRN (pedido de Martin del 29-nov, «queda trabado en +54»): el «+54» como botón (`foreignSwitch`) y la ayuda del
   * turnero. Un número del exterior entraba solo si se tipeaba `+`, y nadie lo adivinaba.
   */
  foreignSwitch: "Código de país +54 (Argentina). Tocá para cargar un número del exterior",
  foreignHint: "¿Número del exterior? Tocá «+54» o escribilo con + y el código del país.",
} as const;

export type PhoneInputOptions = {
  mode: PhoneInputMode;
  arOnly?: boolean;
  kindChoice: PhoneKindChoice;
  /** true = ya salió del campo (o vino así de afuera): un incompleto pasa a ser error. */
  settled: boolean;
  /** true = el texto sigue siendo el valor viejo que no parsea y nadie lo tocó. */
  legacyUntouched?: boolean;
  /**
   * GA WA2 · ZF2 (ZB-2): true = el tipo ya se sabe por el número, aunque el texto visible releído sea ambiguo. Es el
   * caso del valor guardado (`+5491123456789` se muestra «11 2345-6789») y del que se tipeó sin ambigüedad y se
   * normalizó al salir (`011 15 2345-6789` → «11 2345-6789»): sin esto el interruptor «Celular / Fijo» aparecía en
   * toda ficha con celular y al salir del campo, preguntando algo que el número ya contestó. Solo un texto que la
   * persona TIPEA ambiguo lo muestra (`kindKnownAfter`).
   */
  kindKnown?: boolean;
};

export type PhoneInputView = {
  /** E.164 aceptable para este modo, o null (vacío, incompleto, inválido o fijo en `mobile`). */
  e164: string | null;
  /** Lo que lleva el `<input type="hidden" name>`. */
  submitValue: string;
  kind: PhoneKind | null;
  whatsApp: boolean;
  /** Vacío (solo espacios cuenta como vacío). */
  empty: boolean;
  /** Bloquea el envío (lo que se informa con `onInvalidChange`): no vacío, no viejo intacto y no aceptable. */
  invalid: boolean;
  /** Error visible (rojo, `role="alert"`). */
  error: string | null;
  /** Ayuda visible (debajo del campo), o null para la `hint` de quien lo usa. */
  help: { tone: PhoneHelpTone; text: string; chip: string | null } | null;
  showPrefix: boolean;
  showKindToggle: boolean;
  /** El tipo que muestra el interruptor (solo tiene sentido si `showKindToggle`). */
  kindChoice: PhoneKindChoice;
};

/** ¿El texto arranca como internacional? (`+` o `00`, ignorando espacios adelante). */
export function looksInternational(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("+") || t.startsWith("00");
}

export function derivePhoneInput(text: string, o: PhoneInputOptions): PhoneInputView {
  const raw = text ?? "";
  const trimmed = raw.trim();
  const showPrefix = !looksInternational(raw);
  const base = { showPrefix, kindChoice: o.kindChoice };

  if (!trimmed) {
    return { ...base, e164: null, submitValue: "", kind: null, whatsApp: false, empty: true, invalid: false, error: null, help: null, showKindToggle: false };
  }

  if (o.legacyUntouched) {
    // Se manda tal cual estaba: si el formulario lo envía, el server lo ve igual que antes (y un parche no lo manda).
    return {
      ...base,
      e164: null,
      submitValue: raw,
      kind: null,
      whatsApp: false,
      empty: false,
      invalid: false,
      error: null,
      help: { tone: "warn", text: PHONE_INPUT_COPY.legacy, chip: null },
      showKindToggle: false,
    };
  }

  const p = parsePhone(raw, { assume: o.kindChoice });
  if (!p.ok) {
    const error = o.settled ? (p.reason === "missing_area_code" ? PHONE_COPY.missingArea : PHONE_COPY.invalid) : null;
    return { ...base, e164: null, submitValue: raw, kind: null, whatsApp: false, empty: false, invalid: true, error, help: null, showKindToggle: false };
  }

  const showKindToggle = p.ambiguous && o.mode === "any" && !o.kindKnown;
  const view = { ...base, kind: p.kind, whatsApp: p.whatsApp, empty: false, showKindToggle };

  if (p.kind === "foreign") {
    if (o.arOnly) {
      return { ...view, e164: null, submitValue: p.e164, invalid: true, error: PHONE_COPY.foreignNotAllowed, help: null };
    }
    return { ...view, e164: p.e164, submitValue: p.e164, invalid: false, error: null, help: { tone: "info", text: PHONE_INPUT_COPY.foreign(p.e164), chip: null } };
  }

  if (p.kind === "landline") {
    if (o.mode === "mobile") {
      return { ...view, e164: null, submitValue: p.e164, invalid: true, error: PHONE_COPY.landlineForWa, help: null };
    }
    return {
      ...view,
      e164: p.e164,
      submitValue: p.e164,
      invalid: false,
      error: null,
      help: { tone: "warn", text: `${PHONE_INPUT_COPY.landlineInAny}. ${PHONE_INPUT_COPY.savedAs(formatPhone(p.e164))}`, chip: null },
    };
  }

  return {
    ...view,
    e164: p.e164,
    submitValue: p.e164,
    invalid: false,
    error: null,
    help: { tone: "ok", text: PHONE_INPUT_COPY.savedAs(formatPhone(p.e164)), chip: PHONE_INPUT_COPY.whatsAppChip },
  };
}

/**
 * Estado inicial desde el valor guardado (E.164 o crudo viejo). Un fijo guardado se muestra «11 4321-5678» (nacional,
 * sin el `0`), que releído es ambiguo: por eso el interruptor arranca en «Fijo» y no lo pasa a celular sin querer.
 */
export function initialPhoneInput(value: string | null | undefined): {
  text: string;
  kindChoice: PhoneKindChoice;
  legacy: boolean;
  /** ZB-2: el guardado decide el tipo (no se ofrece el interruptor hasta que la persona tipee un ambiguo). */
  kindKnown: boolean;
} {
  const v = (value ?? "").trim();
  if (!v) return { text: "", kindChoice: "mobile", legacy: false, kindKnown: false };
  const p = parsePhone(v);
  if (!p.ok) return { text: v, kindChoice: "mobile", legacy: true, kindKnown: false };
  return {
    text: formatPhoneNational(p.e164),
    kindChoice: p.kind === "landline" ? "landline" : "mobile",
    legacy: false,
    kindKnown: !p.ambiguous,
  };
}

/**
 * Al salir del campo: formato nacional (`11 2345-6789`; extranjero en E.164) y el tipo fijado por lo que se cargó.
 * Sin fijar el tipo, `+54 11 4321-5678` (fijo, no ambiguo) pasaría a «11 4321-5678» y releído sería celular.
 * Lo que no parsea queda como está (con su error), para que la persona lo corrija.
 */
export function settlePhoneText(
  text: string,
  kindChoice: PhoneKindChoice,
  kindKnown: boolean = false
): { text: string; kindChoice: PhoneKindChoice; kindKnown: boolean } {
  const p = parsePhone(text, { assume: kindChoice });
  if (!p.ok) return { text, kindChoice, kindKnown };
  const nextKind: PhoneKindChoice = p.kind === "landline" ? "landline" : p.kind === "mobile" ? "mobile" : kindChoice;
  // ZB-2: lo que se cargó sin ambigüedad (`011 15 …`, `+54 9 …`) fija el tipo aunque el texto nacional que queda sea
  // ambiguo; si se tipeó ambiguo, el interruptor sigue (la persona eligió o tiene que elegir).
  return { text: formatPhoneNational(p.e164), kindChoice: nextKind, kindKnown: kindKnown || !p.ambiguous };
}

/**
 * ZB-2: tras escribir, ¿el tipo lo sabe el número? Sí si lo tipeado no es ambiguo (`011 15 …`, `+54 9 …`, un fijo con
 * `0`); un texto ambiguo tipeado por la persona (`11 2345 6789`) vuelve a ofrecer el interruptor.
 */
export function kindKnownAfterEdit(text: string, kindChoice: PhoneKindChoice): boolean {
  const p = parsePhone(text, { assume: kindChoice });
  return p.ok && !p.ambiguous;
}

/**
 * GA WA2 · ZF2 (ZB-5): la ayuda que se ve. Con `showSavedAs: false` (la prueba de envío de WhatsApp, donde no se
 * guarda nada) el «Se guarda como …» de un número que sirve no pisa la ayuda de quien lo usa (el «te quedan N pruebas»):
 * queda la ayuda propia con el «WhatsApp ✓». Lo demás (fijo, exterior, viejo) sigue igual: son avisos, no un «se
 * guarda».
 */
export function phoneHelpText(
  view: Pick<PhoneInputView, "help">,
  hint: string | undefined,
  showSavedAs: boolean = true
): { tone: PhoneHelpTone; text: string; chip: string | null } | null {
  const own = hint ? { tone: "hint" as const, text: hint, chip: null } : null;
  if (!view.help) return own;
  if (!showSavedAs && view.help.tone === "ok") return own ? { ...own, chip: view.help.chip } : { tone: "ok", text: "", chip: view.help.chip };
  return view.help;
}

/**
 * Tras escribir: si el número dejó de ser ambiguo (`011 4321-5678`, `+54 9 …`), el tipo lo decide el número y el
 * interruptor se alinea; si sigue ambiguo, manda lo que eligió la persona.
 */
export function kindAfterEdit(text: string, kindChoice: PhoneKindChoice): PhoneKindChoice {
  const p = parsePhone(text, { assume: kindChoice });
  if (!p.ok || p.ambiguous || p.kind === "foreign") return kindChoice;
  return p.kind;
}

/** Meta que acompaña a `onChange` (lo que el padre necesita para bloquear o explicar). */
export type PhoneChangeMeta = {
  valid: boolean;
  empty: boolean;
  kind: PhoneKind | null;
  whatsApp: boolean;
  /** El texto tal cual lo escribió la persona. */
  raw: string;
};

export function phoneChangeMeta(text: string, v: PhoneInputView): PhoneChangeMeta {
  return { valid: !v.invalid, empty: v.empty, kind: v.kind, whatsApp: v.whatsApp, raw: text };
}

/**
 * `useFormDirty` (components/ui/use-form-dirty.ts) toma la foto del `FormData` en cada `input` que burbujea hasta el
 * `<form>`. El hidden lo actualiza React después del `input` del visible, así que esa foto sale con el hidden VIEJO: hay
 * que avisar de nuevo desde el hidden, ya actualizado. Se llama en un efecto posterior al cambio.
 */
export function notifyHiddenInput(el: EventTarget | null | undefined): void {
  el?.dispatchEvent(new Event("input", { bubbles: true }));
}
