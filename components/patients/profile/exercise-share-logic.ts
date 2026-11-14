/**
 * PP-STAFF2 (W3; D-PP-19): lógica pura del panel «Ejercicios compartidos» del perfil (fuera del componente para el unit
 * test, AGENTS §3). Las reglas de rango NO se repiten acá: el formulario manda los textos tal cual y valida
 * `ExerciseSharePrescription` (K-ACC, = CHECK de M27) antes de llamar a la action, que lo vuelve a validar.
 */
import {
  EXERCISE_SHARE_LINK_COPY,
  ExerciseSharePrescription,
  type ExerciseSharePrescriptionDTO,
  type ExerciseSharePrescriptionRaw,
  type StaffExerciseShareDTO,
} from "@/lib/exercise-share-types";
import { gramsToKgInput, parseKg, weightRestLine } from "@/lib/exercise-link-logic";
import type { SaveOutcome } from "@/lib/save-action-core";

export const EXERCISE_SHARES_COPY = {
  title: "Ejercicios compartidos",
  intro: "Ejercicios para hacer en casa, fuera del plan. El paciente los ve en el portal.",
  empty: "Todavía no le compartiste ejercicios.",
  share: "Compartir ejercicio",
  edit: "Editar indicación",
  revoke: "Quitar",
  archived: "El ejercicio se archivó: el paciente ya no lo ve.",
  shared: "Ejercicio compartido",
  updated: "Indicación guardada",
  revoked: "Ejercicio quitado",
  /**
   * F1 EJ-US (C-EJ6): revocar también apaga el link público en el mismo UPDATE (EJ-XS). Si había uno, se dice ANTES
   * de confirmar: quien lo tenga (el paciente o a quien se lo reenvió) deja de poder abrirlo.
   */
  // BC4 ZB-14: el mensaje dice dónde queda lo quitado («Compartidos antes», ARC-U-PAT).
  revokeConfirm: (name: string, hasLink = false) => ({
    title: "Quitar el ejercicio",
    message: hasLink
      ? `«${name}» deja de verse en el portal del paciente y el link que compartiste deja de abrirse. Podés volver a compartirlo cuando quieras. Queda en «Compartidos antes».`
      : `«${name}» deja de verse en el portal del paciente. Podés volver a compartirlo cuando quieras. Queda en «Compartidos antes».`,
    confirmLabel: "Quitar",
    tone: "danger" as const,
  }),
  revokedWithLink: { title: "Ejercicio quitado", description: "El link también quedó desactivado." },
  linkActive: "Link activo",
  /** Botón de la fila: abre el cajón directo en «Compartir». */
  send: "Enviar",
  sendLabel: (name: string) => `Enviar «${name}» al paciente`,
  loadFailed: "No pudimos cargar los ejercicios compartidos.",
  pickFirst: "Elegí un ejercicio de la lista.",
  searchLabel: "Buscar en tu biblioteca",
  searchPlaceholder: "Nombre, músculo, descripción…",
  noResults: "Sin resultados en tu biblioteca.",
  prescriptionTitle: "Indicación (opcional)",
  prescriptionHint: "Si dejás series, repeticiones o tiempo vacíos, el paciente ve los del ejercicio.",
  /** F1 (C-EJ5): peso y descanso no caen a los del ejercicio en el portal: se precargan acá y lo guardado manda. */
  weightLabel: "Peso (kg)",
  weightPlaceholder: "Ej: 2,5",
  weightHint: "De a medio kilo. Vacío = sin peso.",
  restLabel: "Descanso (segundos)",
  restPlaceholder: "Ej: 60",
  restHint: "Entre series. Vacío = sin descanso.",
  defaultsFrom: (line: string) => `Precargado del ejercicio: ${line}.`,
} as const;

/**
 * Claves de error del form de la prescripción (= `ExerciseSharePrescription`). El peso se escribe en kg en el campo
 * `weightKg` pero su error viaja con la clave del schema (`weightGrams`).
 */
export const PRESCRIPTION_FIELDS = [
  "sets",
  "reps",
  "durationSeconds",
  "weightGrams",
  "restSeconds",
  "frequency",
  "instructions",
] as const;

/** `name` del campo del peso (en kg, con coma). Distinto de la clave del schema a propósito: lo que viaja son gramos. */
export const WEIGHT_KG_FIELD = "weightKg";

type FormLike = { get(name: string): FormDataEntryValue | null };

/** El form → input crudo de la prescripción (los vacíos los vuelve `null` el schema). */
export function prescriptionFromForm(fd: FormLike): ExerciseSharePrescriptionRaw {
  const v = (k: string) => {
    const x = fd.get(k);
    return typeof x === "string" ? x : "";
  };
  return {
    sets: v("sets"),
    reps: v("reps"),
    durationSeconds: v("durationSeconds"),
    // F1 (C-EJ5): kg con coma → gramos (texto, sin `Number()*1000`). Uno que no parsea viaja tal cual y lo rechaza el
    // schema; `readPrescriptionForm` le pone el mensaje de `parseKg` («de a medio kilo», «escribí el peso en kilos»).
    weightGrams: weightGramsFrom(v(WEIGHT_KG_FIELD)),
    restSeconds: v("restSeconds"),
    frequency: v("frequency"),
    instructions: v("instructions"),
  };
}

function weightGramsFrom(kg: string): number | string | null {
  const r = parseKg(kg);
  return r.ok ? r.grams : kg;
}

/**
 * El form entero → prescripción validada (lo que usa el cajón). Mismo resultado que
 * `validatePrescription(prescriptionFromForm(fd))`, con el error del peso en el idioma del campo (kg) y no en gramos.
 * Siempre devuelve las 7 claves: `updateExerciseSharePrescription` es reemplazo completo y `shareExercise` precarga los
 * defaults del ejercicio en el server solo si la clave FALTA (handoff de EJ-XS): un «sin peso» tiene que viajar `null`.
 */
export function readPrescriptionForm(
  fd: FormLike
): { ok: true; value: ExerciseSharePrescriptionDTO } | { ok: false; fieldErrors: Record<string, string[]> } {
  const raw = fd.get(WEIGHT_KG_FIELD);
  const kg = parseKg(typeof raw === "string" ? raw : "");
  const checked = validatePrescription(prescriptionFromForm(fd));
  if (kg.ok) return checked;
  return { ok: false, fieldErrors: { ...(checked.ok ? {} : checked.fieldErrors), weightGrams: [kg.error] } };
}

/** Valores de los campos de peso y descanso: los guardados al editar; al compartir, los defaults del ejercicio. */
export function weightRestInputs(
  src: { weightGrams?: number | null; restSeconds?: number | null } | null | undefined
): { weightKg: string; restSeconds: string } {
  return {
    weightKg: gramsToKgInput(src?.weightGrams ?? null),
    restSeconds: src?.restSeconds != null ? String(src.restSeconds) : "",
  };
}

/** «Precargado del ejercicio: 2,5 kg · Descanso 60 s.», o null si el ejercicio no trae defaults. */
export function exerciseDefaultsNote(ex: { defaultWeightGrams: number | null; defaultRestSeconds: number | null } | null): string | null {
  if (!ex) return null;
  const line = weightRestLine({ weightGrams: ex.defaultWeightGrams, restSeconds: ex.defaultRestSeconds });
  return line ? EXERCISE_SHARES_COPY.defaultsFrom(line) : null;
}

/** Valida con el schema de K-ACC; los errores van por nombre de campo (`FormField.error`). */
export function validatePrescription(
  raw: ExerciseSharePrescriptionRaw
): { ok: true; value: ExerciseSharePrescriptionDTO } | { ok: false; fieldErrors: Record<string, string[]> } {
  const r = ExerciseSharePrescription.safeParse(raw);
  if (r.success) {
    return {
      ok: true,
      value: {
        sets: r.data.sets ?? null,
        reps: r.data.reps ?? null,
        durationSeconds: r.data.durationSeconds ?? null,
        frequency: r.data.frequency ?? null,
        instructions: r.data.instructions ?? null,
        // F1 (C-EJ5): peso y descanso viajan con la prescripción; los campos del form los suma EJ-US en W2.
        weightGrams: r.data.weightGrams ?? null,
        restSeconds: r.data.restSeconds ?? null,
      },
    };
  }
  const fe = r.error.flatten().fieldErrors as Record<string, string[] | undefined>;
  const out: Record<string, string[]> = {};
  for (const k of PRESCRIPTION_FIELDS) if (fe[k]?.length) out[k] = fe[k]!;
  return { ok: false, fieldErrors: out };
}

function duration(s: number): string {
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** «3 × 12 · 30 s · 3 veces por semana». Vacío = «Sin indicación propia» (el portal usa los del catálogo). */
export function prescriptionSummary(p: ExerciseSharePrescriptionDTO): string {
  const parts: string[] = [];
  if (p.sets != null && p.reps != null) parts.push(`${p.sets} × ${p.reps}`);
  else if (p.sets != null) parts.push(`${p.sets} ${p.sets === 1 ? "serie" : "series"}`);
  else if (p.reps != null) parts.push(`${p.reps} repeticiones`);
  if (p.durationSeconds != null) parts.push(duration(p.durationSeconds));
  // F1 (C-EJ5): «2,5 kg · Descanso 60 s», con el mismo formato que el portal y el link.
  const wr = weightRestLine({ weightGrams: p.weightGrams ?? null, restSeconds: p.restSeconds ?? null });
  if (wr) parts.push(wr);
  if (p.frequency) parts.push(p.frequency);
  return parts.length ? parts.join(" · ") : "Sin indicación propia";
}

/** Vivos primero (el más nuevo arriba, como los devuelve la action) y los revocados aparte, plegados. */
export function splitShares(rows: readonly StaffExerciseShareDTO[]): {
  live: StaffExerciseShareDTO[];
  revoked: StaffExerciseShareDTO[];
} {
  return {
    live: rows.filter((r) => r.revokedAt == null),
    revoked: rows.filter((r) => r.revokedAt != null),
  };
}

// ─── F1 EJ-US: «Compartir» del cajón (C-EJ6, C-EJ9; §A.4 del diseño) ─────────────────────────────────────────────

export const EXERCISE_SHARE_WAYS_COPY = {
  title: "Compartir",
  portalTitle: "En el portal",
  portalOn: "Aparece en su portal del paciente, con esta indicación.",
  portalArchived: "El ejercicio se archivó: el paciente ya no lo ve en el portal.",
  portalState: "Activo",
  linkTitle: "Link para el paciente",
  linkIntroNone: "Un link que se abre sin iniciar sesión. Mandalo por WhatsApp o pegalo donde quieras.",
  linkIntroLive: "Se abre sin iniciar sesión. Mandalo por WhatsApp o pegalo donde quieras.",
  linkFieldLabel: "Link del ejercicio",
  copy: "Copiar link",
  copied: "Copiado",
  copiedToast: "Link copiado",
  copyFailed: "No pudimos copiar el link",
  copyFailedDetail: "Tocá el link del recuadro y copialo a mano.",
  readyNotCopied: "El link está listo",
  readyNotCopiedDetail: "Copialo desde el recuadro.",
  whatsapp: "Enviar por WhatsApp",
  nativeShare: "Compartir…",
  nativeShareRetry: "El link está listo: tocá «Compartir…» otra vez.",
  open: "Abrir",
  print: "Imprimir",
  rotate: "Regenerar link",
  disable: "Desactivar link",
  rotated: { title: "Link nuevo listo", description: "El anterior ya no abre." },
  disabled: "Link desactivado",
  rotateConfirm: {
    title: "Regenerar el link",
    message:
      "Se crea un link nuevo y el anterior deja de andar en el acto: si ya lo mandaste, vas a tener que mandar el nuevo.",
    confirmLabel: "Regenerar",
  },
  disableConfirm: {
    title: "Desactivar el link",
    message: `El link deja de andar en el acto: quien lo tenga ya no va a poder abrirlo. El paciente lo sigue viendo en su portal. ${EXERCISE_SHARE_LINK_COPY.previewStays}`,
    confirmLabel: "Desactivar",
    tone: "danger" as const,
  },
  noPhone: "El paciente no tiene un celular válido cargado: elegí el contacto en WhatsApp.",
  archived: "Ese ejercicio está archivado: no se puede compartir por link.",
  unsaved: "Tenés cambios sin guardar en la indicación: el link y el portal muestran lo último guardado.",
  justShared: "Listo: ya aparece en su portal. Si querés, mandáselo también por WhatsApp o con un link.",
  /** D-EJ-5 y §G del diseño: lo dice el cajón, a la vista, antes de mandar nada. */
  warning: EXERCISE_SHARE_LINK_COPY.warning,
  previewStays: EXERCISE_SHARE_LINK_COPY.previewStays,
  busyCreating: "Preparando…",
  busyRotating: "Regenerando…",
  busyDisabling: "Desactivando…",
} as const;

/** «https://app.consultorio.online/e/AbC…» → «app.consultorio.online/e/AbC…» (lo que se lee en el recuadro). */
export function displayLink(url: string): string {
  return url.replace(/^https?:\/\//, "");
}

/**
 * ¿Mostrar «Compartir…» (hoja nativa del sistema)? Solo si el navegador la tiene y no es escritorio: en una compu la
 * hoja de macOS/Windows suma un botón que hace lo mismo que «Copiar link» (§A.4: «Compartir…» es del celular).
 */
export function nativeShareVisible(args: { hasShare: boolean; tier: "phone" | "tablet" | "desktop" }): boolean {
  return args.hasShare && args.tier !== "desktop";
}

/** Aviso tras «Enviar por WhatsApp». `hidden` no dice nada: confirmaría que hay un número que este actor no ve. */
export function whatsAppRecipientNotice(recipient: "ok" | "invalid" | "hidden"): string | null {
  return recipient === "invalid" ? EXERCISE_SHARE_WAYS_COPY.noPhone : null;
}

/** Lo mínimo de una ventana que se abrió en el clic (Safari iOS bloquea `window.open` después de un `await`). */
export type PendingWindow = { opener: unknown; location: { href: string }; close(): void };

/**
 * La ventana se abre EN el clic (vacía) y recibe la dirección cuando la action responde; si la action no dio ok
 * (rechazo, error, sin red, doble clic), se cierra para no dejar una pestaña en blanco. `opener = null` antes de
 * navegar: la página de destino (WhatsApp, el link) no tiene por qué poder tocar esta pestaña.
 */
export async function navigateWhenReady<T>(
  win: PendingWindow | null,
  pending: Promise<SaveOutcome<T>>,
  hrefOf: (data: T) => string | null
): Promise<SaveOutcome<T>> {
  let out: SaveOutcome<T>;
  try {
    out = await pending;
  } catch (e) {
    // `save.run` no tira; si igual pasa (un bug), la pestaña en blanco no queda colgada.
    win?.close();
    throw e;
  }
  const href = out.kind === "ok" ? hrefOf(out.data) : null;
  if (!href) {
    win?.close();
    return out;
  }
  if (win) {
    try {
      win.opener = null;
    } catch {
      // Algunos navegadores no dejan escribir `opener`: navegar igual.
    }
    win.location.href = href;
  }
  return out;
}

export type ClipboardEnv = {
  clipboard?: {
    writeText?: (text: string) => Promise<void>;
    write?: (items: unknown[]) => Promise<void>;
  } | null;
  /** `(p) => new ClipboardItem({ "text/plain": p })`, si el navegador lo tiene. */
  makeItem?: ((blob: Promise<Blob>) => unknown) | null;
};

/**
 * Copia un texto que puede llegar DESPUÉS (el link se crea a pedido). Safari exige que la escritura empiece dentro del
 * gesto: con `ClipboardItem` se le pasa la promesa y el navegador espera; sin él, se espera el texto y se usa
 * `writeText` (Chrome y Firefox lo aceptan después de una respuesta corta). Devuelve si quedó copiado; nunca tira.
 */
export async function copyToClipboard(env: ClipboardEnv, text: string | Promise<string | null>): Promise<boolean> {
  const clip = env.clipboard;
  if (!clip) return false;
  try {
    if (typeof text === "string") {
      if (!clip.writeText) return false;
      await clip.writeText(text);
      return true;
    }
    if (clip.write && env.makeItem) {
      const blob = text.then((t) => {
        if (!t) throw new Error("sin link");
        return new Blob([t], { type: "text/plain" });
      });
      // El rechazo lo maneja `write`; esto solo evita el «unhandled rejection» de la rama suelta.
      void blob.catch(() => {});
      await clip.write([env.makeItem(blob)]);
      return true;
    }
    const t = await text;
    if (!t || !clip.writeText) return false;
    await clip.writeText(t);
    return true;
  } catch {
    return false;
  }
}
