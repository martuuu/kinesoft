/**
 * F1 EJ-K (W1; `wip-20/bc-design-f1.md` C-EJ5, C-EJ6, C-EJ9): piezas PURAS del link público `/e/<code>` y de cómo se
 * muestra la prescripción nueva (peso y descanso). Sin I/O ni `node:crypto`: lo importan el cajón del perfil, el
 * portal y la página pública. El generador con `randomBytes` vive en `lib/exercise-link-code.ts` (server-only).
 *
 * Código (C-EJ6): 12 caracteres base58 (sin 0, O, I, l: se dictan y se copian a mano sin confusión), ~70 bits
 * (58^12 ≈ 1,45·10^21). Se guarda tal cual, como `publicToken` de `/pagar`: alcanza con la entropía (no hay un
 * secreto que proteger del que lee la base; el link ES el permiso). `codeFromBytes` hace rejection sampling: un byte
 * ≥ 232 (= 58·4) se descarta, así cada carácter sale con probabilidad 1/58 exacta. `byte % 58` pelado sesgaría los
 * primeros 24 caracteres del alfabeto (256 no es múltiplo de 58).
 */
import { whatsAppShareUrl } from "@/lib/booking-share";

// ─── Código ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Base58 de Bitcoin. = la clase `[1-9A-HJ-NP-Za-km-z]` de `PatientExerciseShare_public_code_check` (M31). */
export const EXERCISE_CODE_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const EXERCISE_CODE_LENGTH = 12;
/** = el CHECK de M31 (lo fija el test de paridad). */
export const EXERCISE_CODE_RE = /^[1-9A-HJ-NP-Za-km-z]{12}$/;
/** 58·4: el mayor múltiplo de 58 que entra en un byte. */
const REJECT_FROM = 232;

/**
 * Código a partir de una fuente de bytes aleatorios (`randomBytes` en el server; el test inyecta bytes fijos). Pide
 * de a tandas hasta juntar 12 caracteres: con 232/256 de aceptación, 16 bytes alcanzan casi siempre.
 */
export function codeFromBytes(nextBytes: (n: number) => Uint8Array): string {
  let out = "";
  for (let guard = 0; out.length < EXERCISE_CODE_LENGTH; guard++) {
    // Una fuente rota (siempre ≥ 232) colgaría el request: después de 64 tandas es un bug, no mala suerte.
    if (guard > 64) throw new Error("codeFromBytes: la fuente de bytes no produce valores aceptables");
    const bytes = nextBytes(16);
    for (let i = 0; i < bytes.length && out.length < EXERCISE_CODE_LENGTH; i++) {
      const b = bytes[i];
      if (b < REJECT_FROM) out += EXERCISE_CODE_ALPHABET[b % 58];
    }
  }
  return out;
}

/** ¿Tiene forma de código? Se chequea ANTES de ir a la base (un mal formado no consulta, pero responde igual: C-EJ6). */
export function isValidExerciseCode(code: unknown): code is string {
  return typeof code === "string" && EXERCISE_CODE_RE.test(code);
}

/** Ruta pública (bajo `app/(booking)/e/[code]`). */
export function exerciseLinkPath(code: string): string {
  return `/e/${code}`;
}

/** URL absoluta con `NEXT_PUBLIC_APP_URL` (o el origin del navegador). Código inválido → null (no se arma un link roto). */
export function exerciseLinkUrl(appUrl: string, code: string | null | undefined): string | null {
  if (!isValidExerciseCode(code)) return null;
  return `${appUrl.replace(/\/+$/, "")}${exerciseLinkPath(code)}`;
}

/** Rate limit de la página pública (C-EJ6): 60 por minuto por IP. Pasarse responde lo mismo que un código desconocido. */
export const EXERCISE_LINK_RATE = { max: 60, windowSeconds: 60 } as const;

// ─── WhatsApp (C-EJ9) ──────────────────────────────────────────────────────────────────────────────────────────────

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/**
 * Texto LITERAL de C-EJ9: «Hola {nombre}, te comparto el ejercicio «{ejercicio}» de {consultorio}: {url}». Sin datos
 * clínicos a propósito: ni la indicación, ni series, peso o descanso (el chat de WhatsApp no es la ficha, y el link
 * puede reenviarse). La imagen la pone la vista previa (OG). Sin nombre → «Hola, te comparto…».
 */
export function exerciseWhatsAppText(input: {
  firstName?: string | null;
  exerciseName: string;
  clinicName: string;
  url: string;
}): string {
  const name = clean(input.firstName);
  const hello = name ? `Hola ${name}` : "Hola";
  return `${hello}, te comparto el ejercicio «${clean(input.exerciseName)}» de ${clean(input.clinicName)}: ${input.url}`;
}

/** `wa.me` al celular del paciente (E.164 de `getPatientShareContact`) o, sin celular válido, `wa.me/?text=`. */
export function exerciseWhatsAppUrl(input: Parameters<typeof exerciseWhatsAppText>[0] & { e164: string | null }): string {
  return whatsAppShareUrl(exerciseWhatsAppText(input), input.e164);
}

// ─── Peso y descanso (C-EJ5) ───────────────────────────────────────────────────────────────────────────────────────

export const WEIGHT_STEP_GRAMS = 500;
export const WEIGHT_MAX_GRAMS = 300_000;
export const REST_MAX_SECONDS = 900;

/**
 * Gramos → «2,5 kg» (coma decimal, sin ceros de más; hasta 3 decimales porque la base guarda gramos). Con aritmética
 * entera: `grams / 1000` en float daría «0,30000000000000004» en algún caso.
 */
export function formatWeight(grams: number | null | undefined): string {
  if (grams == null || !Number.isFinite(grams) || grams <= 0) return "";
  const g = Math.round(grams);
  const kg = Math.floor(g / 1000);
  const frac = String(g % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${kg},${frac} kg` : `${kg} kg`;
}

/** Segundos → «45 s», «60 s», «1 min 30 s», «2 min». Hasta un minuto en segundos (es como se cuenta un descanso). */
export function formatRest(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.round(seconds);
  if (s <= 60) return `${s} s`;
  const min = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${min} min ${rest} s` : `${min} min`;
}

export type ParseKgResult = { ok: true; grams: number | null } | { ok: false; error: string };

export const WEIGHT_COPY = {
  invalid: "Escribí el peso en kilos, por ejemplo 2,5.",
  step: "El peso va de a medio kilo (0,5 kg).",
  range: "El peso puede ser de 0,5 a 300 kg.",
} as const;

/**
 * Lo que se escribe en el campo «Peso (kg)» → gramos. Acepta coma o punto («2,5», «2.5»), con o sin «kg»; vacío → null
 * (sin peso). Paso 0,5 (C-EJ5, D-EJ-3: las bandas elásticas van en la indicación). Parseo por texto, sin
 * `Number(x) * 1000`: «0,1» + float no siempre da 100 exacto (misma regla que la plata, AGENTS §4).
 */
export function parseKg(input: string | null | undefined): ParseKgResult {
  const raw = (input ?? "").trim().toLowerCase().replace(/\s*kg$/, "").trim();
  if (raw === "") return { ok: true, grams: null };
  const m = /^(\d{1,3})(?:[.,](\d{1,3}))?$/.exec(raw);
  if (!m) return { ok: false, error: WEIGHT_COPY.invalid };
  const grams = Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0") || "0");
  if (grams < WEIGHT_STEP_GRAMS || grams > WEIGHT_MAX_GRAMS) return { ok: false, error: WEIGHT_COPY.range };
  if (grams % WEIGHT_STEP_GRAMS !== 0) return { ok: false, error: WEIGHT_COPY.step };
  return { ok: true, grams };
}

/** Gramos → lo que va en el campo al editar («2,5»; vacío si no hay). */
export function gramsToKgInput(grams: number | null | undefined): string {
  return formatWeight(grams).replace(/ kg$/, "");
}

/** Línea de la prescripción con peso y descanso, para la tarjeta del portal y del link: «2,5 kg · Descanso 60 s». */
export function weightRestLine(p: { weightGrams: number | null; restSeconds: number | null }): string {
  const parts: string[] = [];
  const w = formatWeight(p.weightGrams);
  if (w) parts.push(w);
  const r = formatRest(p.restSeconds);
  if (r) parts.push(`Descanso ${r}`);
  return parts.join(" · ");
}
