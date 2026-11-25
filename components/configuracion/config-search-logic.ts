import type { ConfigTabKey } from "@/lib/path-hints";

/**
 * GA SET-2B (D-SET-5, §6.3 del diseño `wip-20/ga-set-design.md`): lógica pura del buscador «¿Dónde cambio…?» de
 * Configuración. Sin React ni Next, para el test sin DOM.
 *
 * Por qué está partido en tres archivos (D-SET-24: /configuracion puede subir 0,8 kB en TODA SET-2, y /agenda nada):
 * - `config-search.tsx` (el campo, el popup y el teclado) es lo único que va en el JS inicial. No importa VALORES de
 *   este módulo (solo tipos): si lo hiciera, webpack lo dejaría entero en el chunk inicial (un módulo compartido entre el
 *   chunk inicial y uno diferido vive en el inicial, con la unión de lo que usan los dos). Medido con esbuild el 21-nov:
 *   con este módulo adentro el campo sumaba ~2,8 kB gz; sin él, lo que dice el informe de 2-B.
 * - `config-search-index.ts` (las entradas con sus sinónimos) importa este módulo y expone `runConfigSearch`: los dos
 *   viajan en un chunk aparte que se pide con `import()` recién cuando la persona enfoca el buscador. Quien nunca lo
 *   toca no lo baja. `[GA-SET-2B-4]` afirma que ningún import estático desde el cliente de Configuración los alcanza.
 *
 * El buscador NO decide quién ve qué: recibe la lista de pestañas visibles (`visibleConfigTabs`, C-SET3) y unas pocas
 * banderas que ya calcula el cliente. Una opción que existe pero el lector no ve se nombra («con tu rol no lo ves») y
 * no se ofrece como link: la regla 6 de §2.1 (falla cerrado), la misma que `pathHintFor`.
 */

/** Requisitos de una opción además de ver su pestaña. Cada uno lo calcula `ConfiguracionClient` de sus props. */
export type ConfigSearchFlag =
  /** «Configuración» (`tenant.admin`). */
  | "tenantAdmin"
  /** Lo delicado (`tenant.sensitive`). */
  | "sensitive"
  /** Puede transferir la custodia de la HC (`account.manage`, nunca el soporte). */
  | "custody"
  /** Atiende pacientes (tiene profesional propio: lo que era «Mis fichas»). */
  | "clinical"
  /** Módulo Evoluciones prendido. */
  | "evoluciones"
  /** Cobros online prendidos (el loader manda la política). */
  | "onlinePayments"
  /** Hay panel de Apariencia montado (la entrada de la barra existe). Sin él, las opciones de Apariencia no se listan. */
  | "appearance";

/** Adónde lleva una opción: una pestaña (y su ancla) o el panel de Apariencia (no es pestaña, C-SET5.6). */
export type ConfigSearchTarget = { kind: "tab"; tab: ConfigTabKey; hash?: string } | { kind: "appearance" };

export type ConfigSearchEntry = {
  /** Clave estable (React y `aria-activedescendant`). */
  key: string;
  /** Qué se cambia, como lo diría quien busca. */
  label: string;
  /** Sinónimos y palabras sueltas (sin tildes no hace falta: se normaliza). */
  keywords?: string;
  target: ConfigSearchTarget;
  /** El id de la tabla §2.4 (`data-set-home`) cuando la entrada es una opción con hogar único. Las pestañas no llevan. */
  home?: string;
  requires?: readonly ConfigSearchFlag[];
};

/** Lo que el buscador sabe del lector. */
export type ConfigSearchContext = {
  visible: readonly ConfigTabKey[];
  flags: readonly ConfigSearchFlag[];
};

/** Por qué una opción que matchea no se ofrece (cada motivo tiene su frase en `CONFIG_SEARCH_COPY`). */
export type ConfigSearchHiddenReason = "role" | "clinical" | "off";

export type ConfigSearchHit = {
  entry: ConfigSearchEntry;
  /** «Sección · Pestaña» (o «Mi cuenta · Apariencia»), para la segunda línea del resultado. */
  where: string;
};

export type ConfigSearchResult =
  | { kind: "idle" }
  | { kind: "hits"; hits: ConfigSearchHit[] }
  | { kind: "hidden"; reason: ConfigSearchHiddenReason }
  | { kind: "none" };

/** Copy (Anexo C y la fila 2-B de §6.3). Sin «›» ni «→» (ratchet `cf5-path-separators`). */
export const CONFIG_SEARCH_COPY = {
  /** Literal de §6.3 (D-SET-5). */
  hiddenRole: "Eso lo maneja el titular o un administrador: con tu rol no lo ves.",
  hiddenClinical: "Eso lo maneja cada profesional que atiende: con tu rol no lo ves.",
  hiddenOff: "Esa función no está prendida en este consultorio.",
  none: "No encontramos esa opción. Probá con otra palabra.",
  appearanceWhere: "Mi cuenta · Apariencia",
  count: (n: number) => (n === 1 ? "1 opción" : `${n} opciones`),
} as const;

export function hiddenReasonText(reason: ConfigSearchHiddenReason): string {
  return reason === "clinical"
    ? CONFIG_SEARCH_COPY.hiddenClinical
    : reason === "off"
      ? CONFIG_SEARCH_COPY.hiddenOff
      : CONFIG_SEARCH_COPY.hiddenRole;
}

/** Menos de esto no busca (el prototipo de SET-0: con una letra matchea todo). */
export const CONFIG_SEARCH_MIN_CHARS = 2;
/** Tope de resultados a la vista. */
export const CONFIG_SEARCH_MAX_HITS = 8;

/** Minúsculas sin tildes ni signos: «Seña» = «sena», «día» = «dia», «e-mail» = «e mail». */
export function normalizeSearchText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, " ")
    .trim();
}

const ROLE_FLAGS: readonly ConfigSearchFlag[] = ["tenantAdmin", "sensitive", "custody"];
const OFF_FLAGS: readonly ConfigSearchFlag[] = ["evoluciones", "onlinePayments"];
/** Pestañas que se caen por una función apagada (las de `OFF_TABS` del mapa por rol, C-SET4.2). */
const FEATURE_TABS: readonly ConfigTabKey[] = ["cobros-online", "whatsapp", "directorio", "mercado-pago", "mi-whatsapp"];
/** Pestañas personales de quien atiende: si no se ven, es porque no atiende. */
const CLINICAL_TABS: readonly ConfigTabKey[] = ["mi-agenda", "mercado-pago", "mi-whatsapp"];

/**
 * `null` = la opción se ofrece. Si no, el motivo, en este orden: el rol (lo que maneja el titular o un administrador)
 * gana sobre «no atendés», y los dos sobre una función apagada. Así la Secretaría que busca «seña» con los cobros
 * online apagados lee que es del titular (lo es), y el Titular con los cobros apagados lee que la función no está
 * prendida (y no «con tu rol no lo ves», que para él sería falso).
 */
export function hiddenReasonOf(entry: ConfigSearchEntry, ctx: ConfigSearchContext): ConfigSearchHiddenReason | null {
  const req = entry.requires ?? [];
  const missing = (f: ConfigSearchFlag) => req.includes(f) && !ctx.flags.includes(f);
  if (ROLE_FLAGS.some(missing)) return "role";
  if (missing("clinical")) return "clinical";
  if (entry.target.kind === "tab" && !ctx.visible.includes(entry.target.tab)) {
    const t = entry.target.tab;
    if (CLINICAL_TABS.includes(t) && !ctx.flags.includes("clinical")) return "clinical";
    // Quien maneja lo delicado y no ve una de estas pestañas es porque la función está apagada, no por su rol.
    if (FEATURE_TABS.includes(t) && ctx.flags.includes("sensitive") && ctx.flags.includes("tenantAdmin")) return "off";
    return "role";
  }
  if (OFF_FLAGS.some(missing)) return "off";
  return null;
}

/** Puntaje de una entrada para la búsqueda ya normalizada (0 = no matchea: alguna palabra no está). */
export function scoreEntry(entry: ConfigSearchEntry, words: readonly string[]): number {
  const label = normalizeSearchText(entry.label);
  // Sin la segunda línea («Sección · Pestaña»): con ella, «seña» traía todo lo de «Cancelaciones, seña y ausencias»
  // (el cobro de planes, el cargo) por el nombre de la pestaña y no por la opción. La pestaña tiene su propia entrada.
  const hay = `${label} ${normalizeSearchText(entry.keywords ?? "")}`;
  const labelWords = label.split(" ");
  const hayWords = hay.split(" ");
  let score = 0;
  // Por comienzo de palabra, nunca por pedazo del medio: «logo» no tiene que encontrar «catálogo».
  for (const w of words) {
    if (labelWords.some((lw) => lw.startsWith(w))) score += 3;
    else if (hayWords.some((hw) => hw.startsWith(w))) score += 1;
    else return 0;
  }
  // Empate: la que empieza con lo que se escribió primero.
  if (label.startsWith(words.join(" "))) score += 2;
  return score;
}

/**
 * Busca en el índice. `whereOf` arma la segunda línea («Sección · Pestaña») desde el registro (`lib/path-hints.ts`):
 * lo inyecta quien llama para que este módulo no cargue los rótulos.
 */
export function searchConfig(
  entries: readonly ConfigSearchEntry[],
  query: string,
  ctx: ConfigSearchContext,
  whereOf: (target: ConfigSearchTarget) => string
): ConfigSearchResult {
  const q = normalizeSearchText(query);
  if (q.length < CONFIG_SEARCH_MIN_CHARS) return { kind: "idle" };
  const words = q.split(" ").filter(Boolean);
  const shown: { hit: ConfigSearchHit; score: number; i: number }[] = [];
  let hidden: { reason: ConfigSearchHiddenReason; score: number } | null = null;
  entries.forEach((entry, i) => {
    // Sin panel de Apariencia (sin provider: un test, el soporte) la entrada no existe: no hay nada que abrir ni a quién
    // pedírselo.
    if (entry.target.kind === "appearance" && !ctx.flags.includes("appearance")) return;
    const score = scoreEntry(entry, words);
    if (score === 0) return;
    const where = whereOf(entry.target);
    const reason = hiddenReasonOf(entry, ctx);
    if (reason === null) shown.push({ hit: { entry, where }, score, i });
    else if (!hidden || score > hidden.score) hidden = { reason, score };
  });
  if (shown.length > 0) {
    shown.sort((a, b) => b.score - a.score || a.i - b.i);
    return { kind: "hits", hits: shown.slice(0, CONFIG_SEARCH_MAX_HITS).map((s) => s.hit) };
  }
  const h = hidden as { reason: ConfigSearchHiddenReason } | null;
  return h ? { kind: "hidden", reason: h.reason } : { kind: "none" };
}

/** Lo que pinta el popup: los resultados (si hay) y la frase de la región viva / del popup sin resultados. */
export type ConfigSearchView = { hits: readonly ConfigSearchHit[]; message: string };

export function configSearchView(result: ConfigSearchResult): ConfigSearchView {
  switch (result.kind) {
    case "hits":
      return { hits: result.hits, message: CONFIG_SEARCH_COPY.count(result.hits.length) };
    case "hidden":
      return { hits: [], message: hiddenReasonText(result.reason) };
    case "none":
      return { hits: [], message: CONFIG_SEARCH_COPY.none };
    default:
      return { hits: [], message: "" };
  }
}

/** Flechas con vuelta; `-1` = ninguna opción activa (el foco sigue en el campo). Inicio y Fin quedan para el cursor. */
export function nextActiveIndex(current: number, key: "ArrowDown" | "ArrowUp", count: number): number {
  if (count <= 0) return -1;
  if (key === "ArrowDown") return current < 0 || current >= count - 1 ? 0 : current + 1;
  return current <= 0 ? count - 1 : current - 1;
}

/** `id` de cada opción (`aria-activedescendant`). Las claves del índice ya son minúsculas con guiones. */
export const configSearchOptionId = (key: string) => `cfg-search-o-${key}`;
