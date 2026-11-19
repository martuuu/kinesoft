/**
 * [GA · GA4-K] Taxonomía de eventos de GA4 (plan «GA» §5.8): la lista CERRADA de eventos y de los parámetros que cada
 * uno puede llevar, con la regla de valor de cada parámetro.
 *
 * Por qué una lista cerrada con reglas de valor (y no solo nombres): el riesgo de §5.8 es mandarle a Google algo que no
 * es del embudo (un email, un nombre, el slug del consultorio, un id de usuario, el texto de una búsqueda de ayuda). Un
 * nombre de parámetro permitido no alcanza: `location: "juan@mail.com"` también tiene un nombre válido. Por eso cada
 * parámetro tiene una regla:
 *   - `enum`: uno de una lista fija (los planes, los módulos, los segmentos, el período);
 *   - `token`: un identificador corto en minúsculas (`^[a-z0-9][a-z0-9_-]{0,39}$`): sin `@`, sin puntos, sin espacios ni
 *     mayúsculas, así un email, un nombre propio o un texto libre NUNCA pasan;
 *   - `int` / `num`: un entero en rango o de una lista (la cantidad de resultados de la ayuda, el % de scroll).
 * Lo que no está en la lista (un evento o un parámetro) no se envía; un valor que no cumple su regla se descarta (el
 * evento sale sin ese parámetro). La validación la hace el script en línea (`lib/analytics/inline-script.ts`), que
 * recibe esta tabla serializada: es el ÚNICO lugar por donde sale un evento, venga de un atributo `data-ga-*` o de
 * `track()` (`lib/analytics/track.ts`).
 *
 * Contratos que fija esta tabla (§5.8, literal): `help_search` lleva la cantidad de resultados y nunca el texto;
 * `sign_up_submit` no lleva parámetros (idéntico exista o no la cuenta: no se abre un oráculo); nunca emails, nombres,
 * slug del consultorio ni id de usuario. `purchase` (desde el servidor, BIL / GA4-SRV) no pasa por acá.
 *
 * Módulo puro (sin `next/*`, sin env): lo importan el script, el montaje y los tests. Una isla cliente que quiera los
 * tipos los importa con `import type` (no suma esta tabla ni `lib/marketing/routes.ts` a su chunk).
 */
import type { SaasPlan } from "@prisma/client";
import { MODULE_SLUGS, SEGMENT_SLUGS, ga4Routes, type MarketingPageKind } from "@/lib/marketing/routes";

// ─── Reglas de valor ─────────────────────────────────────────────────────────────────────────────────────────────────

export type GaRule =
  | { kind: "enum"; values: readonly string[] }
  | { kind: "token" }
  | { kind: "int"; min: number; max: number }
  | { kind: "num"; values: readonly number[] };

/** Identificador corto en minúsculas: sin `@`, puntos, espacios ni mayúsculas (un email o un nombre no pasan). */
export const GA_TOKEN_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const enumOf = (values: readonly string[]): GaRule => ({ kind: "enum", values });
const TOKEN: GaRule = { kind: "token" };

// ─── Valores fijos ───────────────────────────────────────────────────────────────────────────────────────────────────

/** CTAs que se miden (§5.8: «probar gratis, ver precios, contacto, ingresar»). */
export const GA_CTAS = ["probar_gratis", "ver_precios", "contacto", "ingresar"] as const;
export type GaCta = (typeof GA_CTAS)[number];

/** Planes públicos (el `SaasPlan` en minúsculas; `LIBRE` es interno y no se ofrece). */
export const GA_PLANS = ["individual", "consultorio", "clinica"] as const satisfies readonly Lowercase<
  Exclude<SaasPlan, "LIBRE">
>[];
export type GaPlan = (typeof GA_PLANS)[number];

export const GA_PERIODS = ["mensual", "anual"] as const;
export type GaPeriod = (typeof GA_PERIODS)[number];

/** `generate_lead`: el contacto común o el pedido del Sitio (§5.8: «incluye el pedido de Sitio»). */
export const GA_LEAD_TYPES = ["contacto", "sitio", "sitio_pro"] as const;
export type GaLeadType = (typeof GA_LEAD_TYPES)[number];

/** Umbrales de `scroll_depth` (§5.8). */
export const GA_SCROLL_MARKS = [25, 50, 75, 90] as const;
export type GaScrollMark = (typeof GA_SCROLL_MARKS)[number];

/** Páginas que miden `scroll_depth` (§5.8: «solo home y precios»). Las elige el script por el `page_type` de la ruta. */
export const GA_SCROLL_PAGE_TYPES = ["home", "precios"] as const satisfies readonly MarketingPageKind[];

/** Tope de `help_search.results`: más que esto se manda el tope (alcanza para «hubo resultados o no», sin huella). */
export const GA_HELP_RESULTS_MAX = 50;

/** `page_type` posibles: los tipos de las rutas de la lista blanca (`ga4Routes()`), sin repetir. */
export const GA_PAGE_TYPES: readonly MarketingPageKind[] = [...new Set(ga4Routes().map((r) => r.pageType))];

// ─── La tabla ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Evento → parámetros permitidos → regla. `location` es dónde está el control (`hero`, `header`, `footer`, `tabla`,
 * `pagina`…): un token, lo eligen las sesiones de WEB-2 / GA4-MNT.
 */
export const GA_EVENT_SPEC = {
  /** Lo manda SOLO el script, en cada cambio a una ruta de la lista blanca. */
  page_view: { page_type: enumOf(GA_PAGE_TYPES) },
  cta_click: { cta: enumOf(GA_CTAS), location: TOKEN },
  pricing_toggle: { period: enumOf(GA_PERIODS), location: TOKEN },
  select_plan: { plan: enumOf(GA_PLANS), period: enumOf(GA_PERIODS), location: TOKEN },
  /** También lo manda el script al ver `/funcionalidades/<módulo>` (`location: "pagina"`). */
  feature_view: { feature: enumOf(MODULE_SLUGS), location: TOKEN },
  /** También lo manda el script al ver `/para/<segmento>` (`location: "pagina"`). */
  segment_view: { segment: enumOf(SEGMENT_SLUGS), location: TOKEN },
  /** Lo manda SOLO el script (home y precios). */
  scroll_depth: { percent: { kind: "num", values: GA_SCROLL_MARKS }, page_type: enumOf(GA_PAGE_TYPES) },
  /** `question` = id corto de la pregunta (`data-ga-faq`), nunca su texto. */
  faq_open: { question: TOKEN, location: TOKEN },
  /** Cantidad de resultados; el texto buscado NUNCA (no hay parámetro para él). */
  help_search: { results: { kind: "int", min: 0, max: GA_HELP_RESULTS_MAX } },
  sign_up_start: { location: TOKEN },
  /** Sin parámetros: idéntico exista o no la cuenta (§5.8). */
  sign_up_submit: {},
  /** `step` = nombre corto del paso del onboarding (`clinic`, `hours`, `services`…). */
  onboarding_step: { step: TOKEN },
  trial_start: { plan: enumOf(GA_PLANS) },
  onboarding_complete: {},
  generate_lead: { lead_type: enumOf(GA_LEAD_TYPES), location: TOKEN },
} as const satisfies Record<string, Record<string, GaRule>>;

export type GaEventName = keyof typeof GA_EVENT_SPEC;

/** Eventos que solo puede mandar el script (ni un atributo ni `track()`): el `page_view` saneado y el scroll. */
export const GA_SCRIPT_ONLY_EVENTS = ["page_view", "scroll_depth"] as const satisfies readonly GaEventName[];
export type GaScriptOnlyEvent = (typeof GA_SCRIPT_ONLY_EVENTS)[number];

/** Eventos que se pueden disparar desde una isla (`track()`) o un atributo `data-ga-*`. */
export type GaPublicEventName = Exclude<GaEventName, GaScriptOnlyEvent>;

type ValueOf<R> = R extends { kind: "enum"; values: readonly (infer V)[] }
  ? V
  : R extends { kind: "num"; values: readonly (infer N)[] }
    ? N
    : R extends { kind: "int" }
      ? number
      : string;

/** Parámetros tipados de un evento (todos opcionales: el script descarta lo inválido, no tira). */
export type GaEventParams<E extends GaEventName> = {
  [K in keyof (typeof GA_EVENT_SPEC)[E]]?: ValueOf<(typeof GA_EVENT_SPEC)[E][K]>;
};

/**
 * Nombre del atributo `data-ga-*` de un parámetro: `lead_type` → `data-ga-lead-type`. El script lee exactamente estos
 * (los de la tabla del evento); cualquier otro `data-ga-*` del elemento se ignora.
 */
export function gaParamAttr(param: string): string {
  return `data-ga-${param.replace(/_/g, "-")}`;
}

/** Atributo que dispara un evento al hacer clic (en el elemento o un ancestro): `data-ga-event="cta_click"`. */
export const GA_EVENT_ATTR = "data-ga-event";
/** Atributo de un `<form>` que dispara un evento al enviarse: `data-ga-submit="sign_up_submit"`. */
export const GA_SUBMIT_ATTR = "data-ga-submit";
/** Atributo de un `<details>` de preguntas frecuentes: `data-ga-faq="<id>"` → `faq_open` al abrirlo. */
export const GA_FAQ_ATTR = "data-ga-faq";
/** Botones del banner y el link «Preferencias de medición»: `accept` | `reject` | `open`. */
export const GA_CONSENT_ATTR = "data-ga-consent";

/**
 * Atributos `data-ga-*` para escribir en JSX desde un componente de servidor, tipados contra la tabla:
 * `<a {...gaAttrs("cta_click", { cta: "probar_gratis", location: "hero" })}>`. No suma JS: son atributos.
 */
export function gaAttrs<E extends GaPublicEventName>(event: E, params: GaEventParams<E> = {}): Record<string, string> {
  const out: Record<string, string> = { [GA_EVENT_ATTR]: event };
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (v !== undefined && v !== null) out[gaParamAttr(k)] = String(v);
  }
  return out;
}

/** Mismo formato para un `<form>` (`data-ga-submit`). */
export function gaSubmitAttrs<E extends GaPublicEventName>(event: E, params: GaEventParams<E> = {}): Record<string, string> {
  const out: Record<string, string> = { [GA_SUBMIT_ATTR]: event };
  for (const [k, v] of Object.entries(gaAttrs(event, params))) if (k !== GA_EVENT_ATTR) out[k] = v;
  return out;
}
