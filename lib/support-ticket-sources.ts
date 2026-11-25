/**
 * PV (§27, contrato de PV-K): origen de un ticket de soporte (`SupportThread.source`, M19 `support_tickets`).
 *
 * Decisión de Martin (literal, 27-oct): «que todos los contactos de formularios y consultas a soporte vayan a la parte
 * de /plataforma de Superadmin, y se abran como "tickets" para resolver desde ahi». Cada entrada (la web, el alta, las
 * pantallas de cuenta, Configuración → Soporte) llega a `/contacto?motivo=<slug>` y el slug decide el origen.
 *
 * PURO y SIN imports a propósito: lo importa la página pública `/contacto` y el form de la landing, y el bundle público
 * no puede arrastrar `@prisma/client` ni nada del server (`tests/unit/pv-k-tickets.test.ts` lo fija). Por eso los
 * valores están copiados del enum de Prisma `SupportTicketSource` y del CHECK `SupportThread_source_check` de M19; el
 * mismo test compara las tres listas para que no se desincronicen.
 */

export const SUPPORT_TICKET_SOURCES = [
  "LANDING",
  "PRICING",
  "PLAN_LIBRE",
  "SIGNUP_ASSISTED",
  "ONBOARDING",
  "TENANT_SUPPORT",
  "PLAN_CHANGE",
  "TENANT_SUSPENDED",
  "ACCOUNT_DISABLED",
  "PRIVACY",
] as const;

export type SupportTicketSourceValue = (typeof SUPPORT_TICKET_SOURCES)[number];

/** Orígenes válidos para un hilo TENANT (espejo del CHECK de M19). */
export const TENANT_TICKET_SOURCES = ["TENANT_SUPPORT", "PLAN_CHANGE", "TENANT_SUSPENDED", "PRIVACY"] as const;

/**
 * Orígenes válidos para un hilo LEAD (espejo del CHECK de M19). PRIVACY está en los dos: un pedido ARCO puede venir de
 * alguien sin cuenta (LEAD) o del Titular desde adentro (TENANT).
 */
export const LEAD_TICKET_SOURCES = [
  "LANDING",
  "PRICING",
  "PLAN_LIBRE",
  "SIGNUP_ASSISTED",
  "ONBOARDING",
  "ACCOUNT_DISABLED",
  "PRIVACY",
] as const;

export type TenantTicketSourceValue = (typeof TENANT_TICKET_SOURCES)[number];
export type LeadTicketSourceValue = (typeof LEAD_TICKET_SOURCES)[number];

export const TICKET_SOURCE_LABEL: Record<SupportTicketSourceValue, string> = {
  LANDING: "Web · contacto",
  PRICING: "Web · precios",
  PLAN_LIBRE: "Plan Libre",
  SIGNUP_ASSISTED: "Alta asistida",
  ONBOARDING: "Alta en curso",
  TENANT_SUPPORT: "Soporte del consultorio",
  PLAN_CHANGE: "Elegir plan",
  TENANT_SUSPENDED: "Consultorio suspendido",
  ACCOUNT_DISABLED: "Cuenta desactivada",
  PRIVACY: "Privacidad",
};

/** Slug de `?motivo=` → origen. Biyectivo: cada origen tiene un único slug (`motivoOfSource`). */
export const TICKET_MOTIVO = {
  contacto: "LANDING",
  precio: "PRICING",
  "plan-libre": "PLAN_LIBRE",
  alta: "SIGNUP_ASSISTED",
  onboarding: "ONBOARDING",
  soporte: "TENANT_SUPPORT",
  plan: "PLAN_CHANGE",
  suspendido: "TENANT_SUSPENDED",
  cuenta: "ACCOUNT_DISABLED",
  privacidad: "PRIVACY",
} as const satisfies Record<string, SupportTicketSourceValue>;

export type TicketMotivo = keyof typeof TICKET_MOTIVO;

/**
 * Motivos ALIAS: entran por `/contacto?motivo=<slug>` y abren un ticket con un origen que ya existe, sin ser el slug
 * propio de ese origen (`motivoOfSource` sigue devolviendo el de `TICKET_MOTIVO`, que es el que usan los filtros de
 * Plataforma y los borradores de Configuración).
 *
 * `sitio-pro` (GA, plan §2c: el Sitio PRO es «a presupuesto» y su CTA de `/precios` y de la home va a
 * `/contacto?motivo=sitio-pro`): hasta la corrida 5 caía en el default (`LANDING`, «Web · contacto») y el pedido de
 * presupuesto se mezclaba con cualquier consulta. Va como `PRICING` («Web · precios»): es un pedido de precio. Un
 * origen propio (`SITE_PRO`) exige sumar el valor al enum `SupportTicketSource` y al CHECK
 * `SupportThread_source_check` de M19, o sea una migración: queda como handoff para la del bloque SIT (M42), con su
 * slug en `TICKET_MOTIVO` y su etiqueta. Lo fija `[GA-GA4-MNT6]`.
 */
export const TICKET_MOTIVO_ALIAS = {
  "sitio-pro": "PRICING",
} as const satisfies Record<string, SupportTicketSourceValue>;

const SOURCE_TO_MOTIVO = Object.fromEntries(
  Object.entries(TICKET_MOTIVO).map(([slug, source]) => [source, slug])
) as Record<SupportTicketSourceValue, TicketMotivo>;

const SOURCE_SET: ReadonlySet<string> = new Set(SUPPORT_TICKET_SOURCES);

export function isSupportTicketSource(v: unknown): v is SupportTicketSourceValue {
  return typeof v === "string" && SOURCE_SET.has(v);
}

/**
 * `?motivo=` crudo → origen. Desconocido, vacío o de otro tipo → `LANDING`: un link viejo o mal armado nunca le muestra
 * un error a quien quiere escribirnos. `hasOwnProperty` y no `in`: `?motivo=constructor` no puede resolver a
 * `Object.prototype.constructor`.
 */
export function ticketSourceFromMotivo(raw: unknown): SupportTicketSourceValue {
  if (typeof raw !== "string") return "LANDING";
  const slug = raw.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TICKET_MOTIVO, slug)) return TICKET_MOTIVO[slug as TicketMotivo];
  if (Object.prototype.hasOwnProperty.call(TICKET_MOTIVO_ALIAS, slug))
    return TICKET_MOTIVO_ALIAS[slug as keyof typeof TICKET_MOTIVO_ALIAS];
  return "LANDING";
}

export function motivoOfSource(source: SupportTicketSourceValue): TicketMotivo {
  return SOURCE_TO_MOTIVO[source];
}

/**
 * Origen efectivo de un hilo. `source` NULL = fila insertada por el código viejo entre M19 y el deploy (el backfill de
 * M19 cubrió las anteriores): se lee con el mismo default que usó el backfill (TENANT → TENANT_SUPPORT, LEAD →
 * LANDING). Un valor fuera del catálogo (código más nuevo que este bundle) cae al mismo default en vez de romper la UI.
 */
export function ticketSourceOf(
  kind: "TENANT" | "LEAD",
  source: SupportTicketSourceValue | string | null | undefined
): SupportTicketSourceValue {
  if (isSupportTicketSource(source)) return source;
  return kind === "TENANT" ? "TENANT_SUPPORT" : "LANDING";
}

/** ¿El CHECK de M19 acepta este origen para este kind? Para validar ANTES de escribir (y no comerse un 23514). */
export function isTicketSourceAllowed(kind: "TENANT" | "LEAD", source: unknown): boolean {
  const list: readonly string[] = kind === "TENANT" ? TENANT_TICKET_SOURCES : LEAD_TICKET_SOURCES;
  return typeof source === "string" && list.includes(source);
}

// ──────────────────────────────────────────────────────────────────────
// GA SIT-TK (corrida 6, M42; C-SIT18, D-SIT-13/32, C6-H1): TEMA del ticket
// ──────────────────────────────────────────────────────────────────────

/**
 * `SupportThread.topic` (M42, TEXT + CHECK `SupportThread_topic_check`; NULL = sin tema). Por qué un TEMA y no un
 * origen nuevo del enum (C6-H1): sumar `SITE_PRO` a `SupportTicketSource` pide `ALTER TYPE … ADD VALUE` (no usable en la
 * misma transacción que el CHECK), DROP + ADD de `SupportThread_source_check`, y el cliente de Prisma viejo revienta al
 * leer un valor de enum que no conoce si hay que volver atrás el código. El origen sigue siendo el de siempre:
 *   • `SITE_PRO` = pedido de presupuesto del Sitio PRO (`/contacto?motivo=sitio-pro`): hilo LEAD con origen PRICING.
 *   • `SITE_REQUEST` = «Pedir el Sitio» desde Configuración › «Sitio web»: hilo TENANT con origen PLAN_CHANGE.
 * El enum, el CHECK de orígenes, `TICKET_MOTIVO_ALIAS` y las tres listas de arriba NO cambian ([GA-SIT-TK4]).
 *
 * GA WA2 (M42c, LEGC, decisión 7 de Martin del 24-nov): `WITHDRAWAL` = «Botón de arrepentimiento» y `CANCELLATION` =
 * «Darme de baja», los dos links del pie de la web (`/contacto?motivo=arrepentimiento|baja`). M42c ensancha el CHECK
 * (superset, mismo nombre). Su regla es la que hoy produce `/contacto` con un motivo sin origen propio (LEAD + LANDING,
 * el default de `ticketSourceFromMotivo`); el flujo (motivos, alias, acuse con número de pedido) lo arma LEGC-K.
 */
export const TICKET_TOPICS = ["SITE_PRO", "SITE_REQUEST", "WITHDRAWAL", "CANCELLATION"] as const;
export type TicketTopicValue = (typeof TICKET_TOPICS)[number];

export const TICKET_TOPIC_LABEL: Record<TicketTopicValue, string> = {
  SITE_PRO: "Sitio PRO",
  SITE_REQUEST: "Pedido del Sitio",
  WITHDRAWAL: "Arrepentimiento",
  CANCELLATION: "Baja",
};

/** El origen y el tipo de hilo con los que va cada tema (la regla la aplica el escritor antes de insertar). */
export const TICKET_TOPIC_RULE: Record<TicketTopicValue, { kind: "TENANT" | "LEAD"; source: SupportTicketSourceValue }> = {
  SITE_PRO: { kind: "LEAD", source: "PRICING" },
  SITE_REQUEST: { kind: "TENANT", source: "PLAN_CHANGE" },
  WITHDRAWAL: { kind: "LEAD", source: "LANDING" },
  CANCELLATION: { kind: "LEAD", source: "LANDING" },
};

/**
 * Slug de `?motivo=` → tema. Solo los motivos que lo llevan; el resto no tiene tema.
 *
 * GA WA2 LEGC-K: `arrepentimiento` y `baja` NO están en `TICKET_MOTIVO` ni en `TICKET_MOTIVO_ALIAS`: su origen es el
 * default de `ticketSourceFromMotivo` (LANDING), que es justo el de su regla (`TICKET_TOPIC_RULE`), así la biyección de
 * slugs y el alias de `sitio-pro` no cambian ([GA-SIT-TK4]).
 */
const TICKET_TOPIC_MOTIVO = {
  "sitio-pro": "SITE_PRO",
  arrepentimiento: "WITHDRAWAL",
  baja: "CANCELLATION",
} as const satisfies Record<string, TicketTopicValue>;

// ──────────────────────────────────────────────────────────────────────
// GA WA2 LEGC-K (decisión 7 de Martin, 24-nov): «Botón de arrepentimiento» y «Darme de baja»
// ──────────────────────────────────────────────────────────────────────

/** Los dos pedidos legales del pie de la web y de `/condiciones`. */
export const LEGAL_REQUEST_TOPICS = ["WITHDRAWAL", "CANCELLATION"] as const satisfies readonly TicketTopicValue[];
export type LegalRequestTopic = (typeof LEGAL_REQUEST_TOPICS)[number];

export function isLegalRequestTopic(v: unknown): v is LegalRequestTopic {
  return v === "WITHDRAWAL" || v === "CANCELLATION";
}

/**
 * Destino de cada botón. Van a `/contacto` (la entrada única de tickets) y NO a una página propia: el pedido es un
 * ticket más de Plataforma › Tickets, filtrable por tema (`?tema=arrepentimiento|baja`).
 *
 * Por qué la regla de los dos temas sigue siendo LEAD + LANDING también con sesión (y no un hilo del consultorio): el
 * botón de arrepentimiento tiene que poder usarse sin iniciar sesión ni registrarse (Res. 424/2020, la revisa el
 * abogado), y una baja la puede pedir alguien que ya no entra (la contraseña, la cuenta del Titular). `/contacto`
 * muestra siempre el form público para estos dos motivos; el pedido se identifica por el email y el consultorio que
 * escribe la persona. Un hilo TENANT pediría la sesión de un Titular y dejaría afuera justo a quien no la tiene.
 */
export const LEGAL_REQUEST_HREF: Record<LegalRequestTopic, string> = {
  WITHDRAWAL: "/contacto?motivo=arrepentimiento",
  CANCELLATION: "/contacto?motivo=baja",
};

/** Rótulo visible de cada botón (pie de la web y `/condiciones`). Decisión 7 de Martin, literal. */
export const LEGAL_REQUEST_LABEL: Record<LegalRequestTopic, string> = {
  WITHDRAWAL: "Botón de arrepentimiento",
  CANCELLATION: "Darme de baja",
};

/**
 * Copy de `/contacto` para cada pedido. Sin plazos ni promesas que el producto no cumpla: el reintegro y los plazos los
 * cuenta `/condiciones` (con la revisión del abogado).
 */
export const LEGAL_REQUEST_COPY: Record<
  LegalRequestTopic,
  { title: string; sub: string; messageLabel: string; defaultMessage: string; submit: string; successTitle: string; successText: string }
> = {
  WITHDRAWAL: {
    title: "Botón de arrepentimiento",
    sub: "Si contrataste un plan hace 10 días corridos o menos, podés arrepentirte sin dar explicaciones. Dejanos el email con el que creaste la cuenta y el nombre del consultorio.",
    messageLabel: "Detalle del pedido",
    defaultMessage: "Quiero arrepentirme de la contratación de mi plan.",
    submit: "Enviar pedido",
    successTitle: "Recibimos tu pedido de arrepentimiento.",
    successText: "Te respondemos al email que dejaste.",
  },
  CANCELLATION: {
    title: "Darme de baja",
    sub: "Pedí la baja de la suscripción de tu consultorio. Dejanos el email con el que entrás y el nombre del consultorio.",
    messageLabel: "Detalle del pedido",
    defaultMessage: "Quiero dar de baja la suscripción de mi consultorio.",
    submit: "Enviar pedido",
    successTitle: "Recibimos tu pedido de baja.",
    successText: "Te respondemos al email que dejaste.",
  },
};

/**
 * Número de pedido que ve quien escribe (el acuse de `/contacto` y la constancia del mail a Plataforma). Son los
 * últimos 8 caracteres del id del hilo en mayúsculas: en un cuid son los aleatorios, cortos para dictar por teléfono y
 * para buscarlos en Plataforma (el id completo está en la URL del ticket, `/plataforma/mensajes/<id>`, y termina igual).
 * No es un secreto ni da acceso a nada. Un id raro (más corto, de un test) sale entero.
 */
export function ticketRef(threadId: string): string {
  const clean = threadId.replace(/[^A-Za-z0-9]/g, "");
  return (clean.length > 8 ? clean.slice(-8) : clean).toUpperCase();
}

const TOPIC_SET: ReadonlySet<string> = new Set(TICKET_TOPICS);

export function isTicketTopic(v: unknown): v is TicketTopicValue {
  return typeof v === "string" && TOPIC_SET.has(v);
}

/**
 * `?motivo=` crudo → tema, o null. Mismo criterio que `ticketSourceFromMotivo`: minúsculas, sin espacios, y
 * `hasOwnProperty` (no `in`) para que `?motivo=constructor` no resuelva a `Object.prototype`.
 */
export function ticketTopicFromMotivo(raw: unknown): TicketTopicValue | null {
  if (typeof raw !== "string") return null;
  const slug = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(TICKET_TOPIC_MOTIVO, slug)
    ? TICKET_TOPIC_MOTIVO[slug as keyof typeof TICKET_TOPIC_MOTIVO]
    : null;
}

/** Tema efectivo de una fila: fuera del catálogo (código más nuevo que este bundle) se lee como null, sin romper la UI. */
export function ticketTopicOf(raw: unknown): TicketTopicValue | null {
  return isTicketTopic(raw) ? raw : null;
}

/** ¿Este tema va con este tipo de hilo y este origen? Sin tema siempre sí. Se valida ANTES de escribir. */
export function isTicketTopicAllowed(kind: "TENANT" | "LEAD", source: unknown, topic: unknown): boolean {
  if (topic === null || topic === undefined) return true;
  if (!isTicketTopic(topic)) return false;
  const rule = TICKET_TOPIC_RULE[topic];
  return rule.kind === kind && rule.source === source;
}
