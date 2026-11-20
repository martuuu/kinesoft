/**
 * [GA WEB-2 PRE · plan «GA» §5.2 y §5.9] Modelo de la página de precios: qué dice cada renglón de plan y cada celda de
 * la comparación. Puro (sin JSX, sin env, sin base): lo arman los componentes de servidor de esta carpeta y lo ejercitan
 * los tests.
 *
 * Por qué un modelo aparte del JSX: todo lo que la página afirma sale de tres fuentes y de ninguna lista de marketing
 * suelta que se pueda desincronizar (el bug de la landing vieja, H-LAND):
 *   - los precios de lista, los cupos y los nombres, del catálogo público (`PublicPlan`, `getPublicPlanCatalog()`);
 *   - qué funciones trae cada plan, de la matriz real (`modulesFor` de `lib/tenant-modules.ts`): si un módulo cambia
 *     de plan (Salas pasó a Consultorio en WEB-0E), el renglón y la celda se mueven solos;
 *   - el descuento anual, el precio del Sitio y la oferta lanzamiento, de `lib/marketing/offer.ts` (defaults en código
 *     hasta M41).
 * Lo que depende de un flag de entorno (cobros online con Mercado Pago, pantalla de TV) llega por `PricingFlags`, igual
 * que en la home (HD-18): apagado en prod, la página no lo nombra.
 */
import type { SaasPlan, TenantVertical } from "@prisma/client";
import type { PublicPlan } from "@/lib/saas-plans-public";
import type { PlanLimits } from "@/lib/saas-plans-types";
import { GA_PLANS, type GaPlan } from "@/lib/analytics/events";
import { formatARS } from "@/lib/format";
import {
  annualMonthlyEquivalentCents,
  annualTotalCents,
  PRICING_STAGE,
  isLaunchOfferOn,
  offerForStage,
  siteBonusApplies,
  type MarketingOffer,
  type PricingStage,
} from "@/lib/marketing/offer";
import { NO_MODULE_OVERRIDES, SAAS_PLAN_LABEL, modulesFor, type TenantModule } from "@/lib/tenant-modules";

/** Lo que la página puede nombrar solo si está prendido en este entorno (los lee la página de `lib/env`). */
export type PricingFlags = {
  /** Cobros online del turnero con la cuenta de Mercado Pago del consultorio (T5, `mpConnectMode() !== "off"`). */
  onlinePayments: boolean;
  /** Pantalla de TV de la sala de espera (T7, necesita `REALTIME_DRIVER=supabase`). */
  tvDisplay: boolean;
};

export const NO_PRICING_FLAGS: PricingFlags = Object.freeze({ onlinePayments: false, tvDisplay: false });

/** El Sitio PRO se pide por contacto (brief de la corrida 5, literal). */
export const SITE_PRO_HREF = "/contacto?motivo=sitio-pro";

/** [GA-5-ZF A1] Rótulo de «Sitio» y «Sitio PRO» en la etapa «lista»: se piden por contacto (`SITE_PRO_HREF`). */
export const SITE_CONSULT_LABEL = "Consultanos";

// ─── Utilidades de texto ─────────────────────────────────────────────────────────────────────────────────────────────

/** Espacio duro entre el número y el signo («10 %»), para que no se parta el renglón ahí. */
export const NBSP = String.fromCharCode(160);

/** «a, b y c» (con «e» delante de «i» o «hi»: «cobros e historia clínica»). */
export function listEs(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  const last = items[items.length - 1];
  const y = /^h?i(?!e)/i.test(last) ? "e" : "y";
  return `${items.slice(0, -1).join(", ")} ${y} ${last}`;
}

const NUMBER_WORDS: Readonly<Record<number, string>> = { 2: "dos", 3: "tres", 4: "cuatro", 5: "cinco", 6: "seis", 7: "siete", 8: "ocho", 9: "nueve", 10: "diez" };

/** Un cupo en palabras dentro de una frase («¿Son más de diez?»); de once en adelante, en cifras. */
export function seatsWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

const mods = (plan: SaasPlan, vertical: TenantVertical = "GENERAL"): ReadonlySet<TenantModule> =>
  // El turnero es un interruptor de todos los planes: se evalúa prendido, como en el catálogo público.
  modulesFor({ vertical, plan, publicBookingEnabled: true, ...NO_MODULE_OVERRIDES });

const isGaPlan = (s: string): s is GaPlan => (GA_PLANS as readonly string[]).includes(s);

/** Rótulo corto de los cupos: «1 usuario», «Hasta 5 usuarios», «A medida». */
export function seatsChip(limits: PlanLimits): string {
  if (limits.maxUsers === null) return "A medida";
  return limits.maxUsers === 1 ? "1 usuario" : `Hasta ${limits.maxUsers} usuarios`;
}

/** Lo mismo, para el encabezado de la comparación: «1 usuario», «hasta 5», «a medida». */
export function seatsShort(limits: PlanLimits): string {
  if (limits.maxUsers === null) return "a medida";
  return limits.maxUsers === 1 ? "1 usuario" : `hasta ${limits.maxUsers}`;
}

// ─── Renglones de plan ───────────────────────────────────────────────────────────────────────────────────────────────

export type PlanPrice =
  /** Libre: se arma con el consultorio. */
  | { kind: "custom" }
  /** Sin precio cargado en Plataforma (`priceCents` null, PL-D19). */
  | { kind: "ask" }
  | {
      kind: "priced";
      /** Precio de lista por mes. */
      list: string;
      /** Mensual equivalente pagando el año (el número grande). */
      equivalent: string;
      /** Total del año en un pago. */
      annualTotal: string;
      /** `false` si el descuento es 0: el equivalente es el de lista y no hay «precio regular» que mostrar. */
      discounted: boolean;
    };

export type PlanRow = {
  plan: SaasPlan;
  label: string;
  /** Plan para `select_plan` de GA4 (`null` en Libre, que no se elige: se consulta). */
  gaPlan: GaPlan | null;
  /** Puntos «uno por persona»; `null` = a medida. */
  seats: number | null;
  chip: string;
  who: string;
  price: PlanPrice;
  /** Pagando el año, el Sitio va bonificado en este plan. */
  siteBonus: boolean;
};

/** Lo que el plan más chico trae, en una línea. Cada palabra sale solo si el plan tiene el módulo. */
const CORE_WORDS: readonly { module: TenantModule; text: string }[] = [
  { module: "agenda", text: "agenda" },
  { module: "turneroPublico", text: "turnos online" },
  { module: "evoluciones", text: "historia clínica" },
  { module: "facturacion", text: "cobros" },
  { module: "reportes", text: "reportes" },
];

/** Lo que un plan suma sobre el anterior, en una línea. */
function stepWords(flags: PricingFlags): readonly { module: TenantModule; text: string }[] {
  return [
    { module: "salas", text: "las salas del consultorio" },
    {
      module: "salaEspera",
      text: flags.tvDisplay ? "la sala de espera con llamado y la pantalla de TV" : "la sala de espera con llamado de pacientes",
    },
  ];
}

function whoFor(plan: PublicPlan, prev: PublicPlan | null, flags: PricingFlags): string {
  const mine = mods(plan.plan);
  if (!prev) {
    const words = CORE_WORDS.filter((w) => mine.has(w.module)).map((w) => w.text);
    return `${plan.limits.maxUsers === 1 ? "Para atender solo" : "Incluye"}: ${listEs(words)}.`;
  }
  const before = mods(prev.plan);
  // «Agenda compartida» no es un módulo: aparece cuando el plan deja de ser de una sola persona.
  const team = prev.limits.maxUsers === 1 && plan.limits.maxUsers !== 1;
  const added = [
    ...(team ? ["la agenda compartida"] : []),
    ...stepWords(flags)
      .filter((w) => mine.has(w.module) && !before.has(w.module))
      .map((w) => w.text),
  ];
  if (added.length === 0) return `Todo lo del plan ${prev.label}, para más personas.`;
  return `${team ? "Para un equipo. " : ""}Suma ${listEs(added)}.`;
}

function priceFor(p: PublicPlan, offer: MarketingOffer): PlanPrice {
  if (p.priceCents === null) return { kind: "ask" };
  const equivalentCents = annualMonthlyEquivalentCents(p.priceCents, offer.annualDiscountPct);
  return {
    kind: "priced",
    list: formatARS(p.priceCents),
    equivalent: formatARS(equivalentCents),
    annualTotal: formatARS(annualTotalCents(p.priceCents, offer.annualDiscountPct)),
    discounted: equivalentCents < p.priceCents,
  };
}

export type PricingModel = {
  /**
   * [GA-5-ZF A1] Etapa de la presentación (`PRICING_STAGE` de `lib/marketing/offer.ts`). En `"lista"` el modelo ya
   * viene sin descuento ni oferta (`offerForStage`), y los componentes sacan además el interruptor, el total del año y
   * los niveles del Sitio con precio.
   */
  stage: PricingStage;
  /** Planes que se contratan desde el alta (Individual, Consultorio, Clínica), en el orden del catálogo. */
  rows: PlanRow[];
  /** El plan a medida. Está siempre, aunque el catálogo venga vacío: es la salida de contacto de la página. */
  custom: PlanRow;
  /** Algún plan tiene precio cargado: hay algo que alternar entre anual y mensual. */
  hasPrices: boolean;
  /** Cupo del plan más grande que se contrata solo (para «¿son más de N?»). */
  maxSeats: number | null;
  discountPct: number;
  /** Precio del Sitio, formateado. */
  sitePrice: string;
  offerOn: boolean;
  /** Nombres de los planes con el Sitio bonificado, ya unidos: «Consultorio y Clínica». Vacío si no hay oferta. */
  bonusPlans: string;
};

/**
 * Catálogo + oferta → lo que pinta `PricingSection`. `today` (fecha de Argentina, `YYYY-MM-DD`) solo hace falta cuando
 * la oferta tiene fechas; sin fechas (el default de hoy) alcanza con el interruptor.
 */
export function buildPricing(
  plans: readonly PublicPlan[],
  rawOffer: MarketingOffer,
  flags: PricingFlags = NO_PRICING_FLAGS,
  today?: string,
  stage: PricingStage = PRICING_STAGE
): PricingModel {
  const offer = offerForStage(rawOffer, stage);
  const signup = plans.filter((p) => p.cta === "signup");
  const rows = signup.map((p, i): PlanRow => {
    const slug = p.plan.toLowerCase();
    return {
      plan: p.plan,
      label: p.label,
      gaPlan: isGaPlan(slug) ? slug : null,
      seats: p.limits.maxUsers,
      chip: seatsChip(p.limits),
      who: whoFor(p, i > 0 ? signup[i - 1] : null, flags),
      price: priceFor(p, offer),
      siteBonus: siteBonusApplies(offer, p.plan, today),
    };
  });

  // La oferta se anuncia solo si alcanza a algún plan de los que se muestran (si no, la leyenda no tendría a quién nombrar).
  const offerOn = isLaunchOfferOn(offer, today) && rows.some((r) => r.siteBonus);

  const maxSeats = signup.reduce<number | null>((max, p) => {
    const n = p.limits.maxUsers;
    return n !== null && (max === null || n > max) ? n : max;
  }, null);

  const libre = plans.find((p) => p.plan === "LIBRE");
  const custom: PlanRow = {
    plan: "LIBRE",
    label: libre?.label ?? SAAS_PLAN_LABEL.LIBRE,
    gaPlan: null,
    seats: null,
    chip: "A medida",
    who:
      maxSeats !== null
        ? `¿Son más de ${seatsWord(maxSeats)} o necesitan otra cosa? Armamos el plan con ustedes.`
        : "¿Necesitan otra cosa? Armamos el plan con ustedes.",
    price: { kind: "custom" },
    siteBonus: false,
  };

  return {
    stage,
    rows,
    custom,
    hasPrices: rows.some((r) => r.price.kind === "priced"),
    maxSeats,
    discountPct: offer.annualDiscountPct,
    sitePrice: formatARS(offer.sitePriceCents),
    offerOn,
    bonusPlans: listEs(rows.filter((r) => r.siteBonus).map((r) => r.label)),
  };
}

// ─── Comparación: qué incluye cada plan ──────────────────────────────────────────────────────────────────────────────

export type CompareCell =
  | { kind: "yes" }
  | { kind: "no" }
  | { kind: "text"; text: string }
  /** Nivel Sitio en un plan con la oferta: bonificado pagando el año; pagando mensual, el precio. */
  | { kind: "bonus"; text: string };

export type CompareRow = { label: string; cells: CompareCell[] };
export type CompareGroup = { title: string; rows: CompareRow[] };
export type CompareColumn = { plan: SaasPlan; label: string; seats: string };
export type CompareModel = { columns: CompareColumn[]; groups: CompareGroup[] };

type RowSpec =
  /** La celda la decide la matriz: el plan tiene alguno de esos módulos en esa vertical. */
  | { label: string; modules: readonly TenantModule[]; vertical?: TenantVertical }
  /** Parte del producto en todos los planes, sin módulo propio. */
  | { label: string; all: true }
  | { label: string; cell: (col: CompareColumn) => CompareCell };

const YES: CompareCell = { kind: "yes" };
const NO: CompareCell = { kind: "no" };

/**
 * Las filas, en el orden del diseño (LAB-4, `landing-paginas.html` «Qué incluye cada plan»). Diferencias con el
 * prototipo, todas por el guard de claims (solo lo que el producto hace hoy):
 *   - sin la fila de la prueba gratis: los días de prueba se igualan entre planes recién con BIL;
 *   - «en PDF para el paciente» y no «en PDF o Word» (es lo que dice el catálogo, `lib/saas-plans-public.ts`);
 *   - cobros online y pantalla de TV, solo con su flag;
 *   - «Soporte…» sin «Centro de ayuda», que todavía no tiene contenido (bloque AYU).
 */
function groupSpecs(o: {
  stage: PricingStage;
  offer: MarketingOffer;
  flags: PricingFlags;
  sitePrice: string;
  bonus: (plan: SaasPlan) => boolean;
  team: (plan: SaasPlan) => boolean;
}): { title: string; rows: RowSpec[] }[] {
  const pct = o.offer.annualDiscountPct;
  const siteOnce = `${o.sitePrice} por única vez`;
  const isCustom = (c: CompareColumn) => c.plan === "LIBRE";
  // [GA-5-ZF A1] En «lista» el Sitio y el Sitio PRO todavía no se venden con precio: se consultan.
  const consult: CompareCell = { kind: "text", text: SITE_CONSULT_LABEL };
  const siteRows: RowSpec[] =
    o.stage === "lista"
      ? [
          { label: "Nivel Base: la página del consultorio con su turnero", all: true },
          { label: "Nivel Sitio", cell: () => consult },
          { label: "Sitio PRO", cell: () => consult },
        ]
      : [
          { label: "Nivel Base", all: true },
          {
            label: "Nivel Sitio",
            cell: (c) =>
              isCustom(c)
                ? { kind: "text", text: "Lo vemos con vos" }
                : o.bonus(c.plan)
                  ? { kind: "bonus", text: siteOnce }
                  : { kind: "text", text: siteOnce },
          },
          { label: "Sitio PRO", cell: () => ({ kind: "text", text: "A presupuesto" }) },
        ];
  return [
    {
      title: "Para empezar",
      rows:
        pct > 0
          ? [{ label: `Pago anual con ${pct}${NBSP}% de descuento`, cell: (c) => (isCustom(c) ? NO : YES) }]
          : [],
    },
    {
      title: "Agenda y turnos",
      rows: [
        { label: "Agenda por profesional: día, semana, mes y lista", modules: ["agenda"] },
        { label: "Turnero online con tu link", modules: ["turneroPublico"] },
        { label: "Agenda compartida con tu equipo", cell: (c) => (o.team(c.plan) ? YES : NO) },
        { label: "Salas: turnos por consultorio físico", modules: ["salas"] },
        {
          label: o.flags.tvDisplay ? "Sala de espera con llamado y pantalla de TV" : "Sala de espera con llamado de pacientes",
          modules: ["salaEspera"],
        },
      ],
    },
    {
      title: "Pacientes e historia clínica",
      rows: [
        { label: "Pacientes, antecedentes y archivos", modules: ["pacientes"] },
        { label: "Fichas de cada consulta, en PDF para el paciente", modules: ["evoluciones"] },
        { label: "Portal del paciente", all: true },
        { label: "Importar pacientes desde Excel o CSV", all: true },
      ],
    },
    {
      title: "Cobros y números",
      rows: [
        { label: "Cobros de copago y obra social", modules: ["facturacion", "obrasSociales"] },
        // claim-ok: lib/mp-connect-types.ts:14 (solo con `onlinePayments`, el flag de `mpConnectMode()`)
        ...(o.flags.onlinePayments ? [{ label: "Señas y pagos online con Mercado Pago", all: true as const }] : []),
        { label: "Cargos por ausencia", all: true },
        { label: "Caja del día y reparto entre profesionales", all: true },
        { label: "Reportes exportables a Excel", modules: ["reportes"] },
      ],
    },
    {
      title: "Solo en consultorios de Kinesiología y osteopatía",
      rows: [
        { label: "Planes de tratamiento con seguimiento de sesiones", modules: ["planes", "sesiones"], vertical: "KINESIOLOGY" },
        { label: "Biblioteca con tus propios ejercicios y terapia manual", modules: ["ejercicios"], vertical: "KINESIOLOGY" },
        {
          label: "Plantillas de plan, favoritos y catálogo de ejercicios incluido",
          modules: ["plantillas", "favoritos", "ejerciciosGlobales"],
          vertical: "KINESIOLOGY",
        },
      ],
    },
    {
      title: "Sitio web",
      rows: siteRows,
    },
    {
      title: "Ayuda",
      rows: [{ label: "Soporte de lunes a viernes, de 8 a 17", all: true }],
    },
  ];
}

export function buildCompare(
  plans: readonly PublicPlan[],
  rawOffer: MarketingOffer,
  flags: PricingFlags = NO_PRICING_FLAGS,
  today?: string,
  stage: PricingStage = PRICING_STAGE
): CompareModel {
  const offer = offerForStage(rawOffer, stage);
  const pricing = buildPricing(plans, offer, flags, today, stage);
  const signup = plans.filter((p) => p.cta === "signup");
  const columns: CompareColumn[] = [
    ...signup.map((p) => ({ plan: p.plan, label: p.label, seats: seatsShort(p.limits) })),
    { plan: pricing.custom.plan, label: pricing.custom.label, seats: "a medida" },
  ];
  const seatsOf = new Map(signup.map((p) => [p.plan, p.limits.maxUsers]));

  const specs = groupSpecs({
    stage,
    offer,
    flags,
    sitePrice: pricing.sitePrice,
    bonus: (plan) => siteBonusApplies(offer, plan, today),
    // Libre no está en el mapa (cupos a medida): es de equipo.
    team: (plan) => seatsOf.get(plan) !== 1,
  });

  const groups = specs
    .map(({ title, rows }): CompareGroup => ({
      title,
      rows: rows
        .map((spec): CompareRow => {
          const cells = columns.map((col): CompareCell => {
            if ("cell" in spec) return spec.cell(col);
            if ("all" in spec) return YES;
            const mine = mods(col.plan, spec.vertical ?? "GENERAL");
            return spec.modules.some((m) => mine.has(m)) ? YES : NO;
          });
          return { label: spec.label, cells };
        })
        // Una fila que ningún plan tiene (un módulo que salió de la matriz) no se ofrece.
        .filter((row) => row.cells.some((c) => c.kind !== "no")),
    }))
    .filter((g) => g.rows.length > 0);

  return { columns, groups };
}
