/**
 * [GA WEB-2 HOME · plan «GA» §5.2] Copy de la home (`/`). Diseño y textos aprobados por Martin: `brand-kit/prototipos/
 * lab-4-sistema/landing-home.html` (titular 1, §2c). Módulo PURO (sin `next/*`, sin env, sin Prisma en runtime): lo leen
 * los componentes de `components/marketing/home/` y los tests.
 *
 * Reglas:
 *   • **Lo que el producto hace hoy.** Cada afirmación ya tiene su evidencia en `lib/marketing/modulos.ts` (los módulos),
 *     en `components/marketing/security/content.ts` (seguridad) o en el comentario de al lado. Sin cifras, testimonios
 *     ni «el más usado» (guard `public-claims`, que recorre `components/marketing/**`).
 *   • **Dos funciones dependen del deploy (HD-18):** los cobros online con Mercado Pago (`onlinePayments`) y la pantalla
 *     de TV (`tvDisplay`). Todo texto que las nombra sale de una función que recibe los flags: con el flag apagado la
 *     home no las menciona. Cada «Mercado Pago» lleva su `claim-ok` con la evidencia (regla del guard para la landing).
 *   • **Sin días de prueba** (brief de la corrida 5): el CTA es «Creá tu cuenta». Vuelven con BIL.
 *   • **Sin texto repetido entre URLs (§5.7):** los resúmenes de los módulos de acá no son `card.text` del índice de
 *     `/funcionalidades` ni el `lead` de cada página; los de seguridad no son los de `/seguridad`. Lo fija
 *     `[GA-WEB2-HOME9]`.
 *   • Rótulos del producto (planes, tipos de consultorio, medios de pago) importados de sus módulos puros: si el producto
 *     los renombra, este copy cambia solo.
 */
import { PAYMENT_METHOD_LABEL } from "@/lib/payment-method";
import { SAAS_PLAN_LABEL, VERTICAL_LABEL } from "@/lib/tenant-modules";
import { KINE_ONLY_LABEL, planScope, type FeatureFlags, type SceneId } from "@/lib/marketing/modulos";
import type { ModuleSlug } from "@/lib/marketing/routes";

export type HomeFlags = FeatureFlags;

const CLINICA = SAAS_PLAN_LABEL.CLINICA;
const KINE = VERTICAL_LABEL.KINESIOLOGY;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Los medios con los que se registra un cobro en el turno, con el rótulo del producto. «Mercado Pago» es un medio más
 * del cobro en el consultorio (no el cobro online), pero con `onlinePayments` apagado la home no lo nombra en ningún
 * lado: es más simple de sostener que explicar la diferencia (HD-18).
 */
const PAY_METHODS = `${PAYMENT_METHOD_LABEL.CASH}, ${lower(PAYMENT_METHOD_LABEL.TRANSFER)} o ${lower(PAYMENT_METHOD_LABEL.CARD)}`;
// claim-ok: lib/payment-method.ts:25
const PAY_METHODS_MP = `${PAYMENT_METHOD_LABEL.CASH}, ${lower(PAYMENT_METHOD_LABEL.TRANSFER)}, ${lower(PAYMENT_METHOD_LABEL.CARD)} o ${PAYMENT_METHOD_LABEL.MERCADO_PAGO}`;

// ─── Hero ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Titular 1 (decisión de Martin, §2c): «Toda la gestión de tu consultorio, en un solo lugar.» */
export const HOME_HERO = {
  kicker: "Software de gestión para consultorios de salud",
  headline: ["Toda la gestión", "de tu consultorio,", "en un solo lugar"],
  lead: "Agenda, turnos online, historia clínica, cobros y caja. Para atender solo o con un equipo y secretaría.",
  pricing: "Ver precios",
  // `faqItems()`: «Para crear tu cuenta no te pedimos medio de pago.»
  note: "Sin tarjeta para crear la cuenta",
} as const;

export type HomeFact = { title: string; text: string };

/** Franja de hechos: lo que se puede afirmar sin cifras. */
export function homeFacts(flags: HomeFlags): HomeFact[] {
  return [
    { title: "Obras sociales y copagos", text: "Cada turno con su cobertura y su cobro." },
    flags.onlinePayments
      ? // claim-ok: lib/mp-connect-types.ts:14
        { title: "Cobros con Mercado Pago", text: "Señas y pagos online, a la cuenta de tu consultorio." }
      : { title: "Turnos online", text: "Tus pacientes reservan desde el link de tu consultorio." },
    { title: "En la compu y en el celular", text: "Entrás desde el navegador, sin instalar programas." },
    // Horario aprobado por Martin (§2b, AYU-0); el mismo del pie del sitio.
    { title: "Soporte de lunes a viernes", text: "De 8 a 17." },
  ];
}

// ─── Un día en tu consultorio ────────────────────────────────────────────────────────────────────────────────────────

export const HOME_DAY = {
  kicker: "Un día en tu consultorio",
  /** El segundo renglón va en contorno. */
  headline: ["Un día en tu", "consultorio"],
  lead: "Seguí un turno desde que alguien lo reserva hasta que queda cobrado y en la caja.",
} as const;

export type DayPanelId = "reserva" | "aviso" | "llegada" | "cobro";
export type DayPanel = {
  id: DayPanelId;
  /** Hora del panel, de adorno (el reloj fantasma y la pastilla). */
  time: string;
  label: string;
  title: string;
  text: string;
};

export function homeDayPanels(flags: HomeFlags): DayPanel[] {
  return [
    {
      id: "reserva",
      time: "08:10",
      label: "Reserva online",
      title: "El paciente reserva online",
      text: flags.onlinePayments
        ? // claim-ok: lib/mp-connect-types.ts:14
          "Tu turnero tiene link propio. El paciente elige profesional, servicio y horario, y el turno entra en tu agenda. Si querés, con seña por Mercado Pago."
        : "Tu turnero tiene link propio. El paciente elige profesional, servicio y horario, y el turno entra en tu agenda.",
    },
    {
      // Aviso al profesional por mail y push (ADR-039); mails al paciente con su link de gestión
      // (lib/email/templates-bookings.ts).
      id: "aviso",
      time: "08:11",
      label: "Aviso",
      title: "El aviso llega en el momento",
      text: "A vos te llega una notificación al celular cuando alguien reserva. Al paciente, un mail con los datos de su turno: si no puede venir, lo cambia o lo cancela desde ahí, sin llamar.",
    },
    {
      id: "llegada",
      time: "10:24",
      label: "Llegada y sala",
      title: "Llega, espera y pasa",
      text: flags.tvDisplay
        ? // claim-ok: components/tv/tv-screen.tsx:70
          `Marcás la llegada con un clic y la agenda muestra quién está en atención. En el plan ${CLINICA} se suma la sala de espera: Recepción ve quién llegó, el profesional llama desde su consultorio y el nombre sale en la pantalla de TV.`
        : `Marcás la llegada con un clic y la agenda muestra quién está en atención. En el plan ${CLINICA} se suma la sala de espera: Recepción ve quién llegó y el profesional llama desde su consultorio.`,
    },
    {
      id: "cobro",
      time: "19:40",
      label: "Cobro y caja",
      title: "Cobrás y cerrás la caja",
      text: `${flags.onlinePayments ? PAY_METHODS_MP : PAY_METHODS}: cada cobro queda en su turno. Al cerrar el día ves cuánto entró y cuánto le corresponde a cada profesional.`,
    },
  ];
}

// ─── Para cada rol ───────────────────────────────────────────────────────────────────────────────────────────────────

export const HOME_ROLES = {
  kicker: "Para cada rol",
  headline: ["Cada persona ve", "lo que necesita"],
  lead: "Los permisos ya vienen armados por rol. La historia clínica queda para quien atiende.",
} as const;

export type RoleId = "profesional" | "secretaria" | "titular" | "paciente";
export type HomeRole = { id: RoleId; name: string; title: string; items: string[] };

export function homeRoles(flags: HomeFlags): HomeRole[] {
  return [
    {
      id: "profesional",
      name: "Profesional",
      title: "Tu agenda, tus pacientes y tu historia clínica.",
      items: [
        "Tu agenda del día y de la semana, también en el celular.",
        "Una ficha por consulta, con adjuntos, en PDF o Word.",
        "Cobrás en el mismo turno.",
        `En ${KINE}: planes de tratamiento y ejercicios.`,
      ],
    },
    {
      id: "secretaria",
      name: "Secretaría",
      title: "Varias agendas a la vez, en una sola pantalla.",
      items: [
        "Los profesionales lado a lado, por día, semana o mes.",
        "Da turnos, los cambia y marca quién llegó.",
        "Cobra y lleva la caja del día.",
        "Ve los datos de contacto, no la historia clínica.",
      ],
    },
    {
      id: "titular",
      name: "Titular",
      title: "El consultorio completo, en orden y en números.",
      items: [
        "Caja y reparto entre profesionales.",
        "Reportes de ingresos, turnos y pacientes.",
        "Equipo, permisos, servicios y horarios.",
        "El turnero, el sitio web y el plan.",
      ],
    },
    {
      id: "paciente",
      name: "Paciente",
      title: flags.onlinePayments ? "Reserva, cambia y paga sin llamar." : "Reserva y cambia su turno sin llamar.",
      items: [
        "Saca turno desde el link de tu consultorio.",
        "Lo cambia o lo cancela desde el mail o el portal.",
        ...(flags.onlinePayments ? ["Paga la seña online, si la pedís."] : []),
        "Ve los documentos y ejercicios que le compartís.",
      ],
    },
  ];
}

// ─── Módulos ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const HOME_MODULES = {
  kicker: "Módulos",
  headline: ["Ocho módulos,", "un solo sistema"],
  lead: "No son productos sueltos que hay que conectar: el turno que entra por el turnero es el mismo que cobrás, el que suma a la caja y el que aparece en el reporte.",
  all: "Ver todas las funcionalidades",
} as const;

export type HomeModule = {
  slug: ModuleSlug;
  /** Resumen de la home: propio, no es `card.text` del índice ni el `lead` de la página del módulo (§5.7). */
  text: string;
  /** Escena de la lámina (la resuelve `features/scene-slot.tsx`). */
  scene: SceneId;
  /** Qué muestra la lámina, en una línea. */
  caption: string;
  badges: { text: string; kine?: boolean }[];
};

/**
 * Los ocho módulos, en el orden del menú (`MODULE_SLUGS`). El nombre y el link salen del registro de rutas
 * (`moduloViews`); acá va lo propio de la home. El alcance por plan no se escribe: se calcula (`planScope`).
 */
export function homeModules(flags: HomeFlags): HomeModule[] {
  return [
    {
      slug: "agenda",
      text: "Día, semana, mes y lista, con varios profesionales lado a lado. Marcás quién llegó y quién está en atención.",
      scene: "semana",
      caption: "La agenda en vista Semana y el resumen por estado.",
      badges: [
        { text: `Salas · ${planScope("salas").label}` },
        // claim-ok: components/tv/tv-screen.tsx:70
        { text: `${flags.tvDisplay ? "Sala de espera y TV" : "Sala de espera"} · ${planScope("salaEspera").label}` },
      ],
    },
    {
      slug: "turnos-online",
      text: "Un link propio para que tus pacientes reserven solos: eligen profesional, servicio y horario.",
      scene: "turnero-pick",
      caption: "El turnero público: el paciente elige con quién y cuándo.",
      badges: [],
    },
    {
      slug: "historia-clinica",
      text: "La ficha de cada consulta queda a nombre de quien la escribió, que elige con quién compartirla. Se exporta en PDF o Word.",
      scene: "ficha",
      caption: "Cada ficha lleva su autor y con quién está compartida.",
      badges: [],
    },
    {
      slug: "planes-y-ejercicios",
      text: "Planes de tratamiento sesión por sesión y ejercicios con fotos que le compartís al paciente por link.",
      scene: "plan",
      caption: "Un plan sesión por sesión, con sus pagos.",
      badges: [{ text: KINE_ONLY_LABEL, kine: true }],
    },
    flags.onlinePayments
      ? {
          slug: "cobros",
          // claim-ok: lib/mp-connect-types.ts:14
          text: "Señas y pagos con Mercado Pago, a la cuenta de tu consultorio. Y cargos por ausencia cuando alguien falta sin avisar.",
          scene: "cobros-online",
          caption: "Seña, pago completo y un cargo por ausencia pendiente.",
          badges: [],
        }
      : {
          slug: "cobros",
          text: "El copago de cada turno según su cobertura y lo que paga la obra social. Y cargos por ausencia cuando alguien falta sin avisar.",
          scene: "cobro",
          caption: "El cobro se registra en el mismo turno.",
          badges: [],
        },
    {
      slug: "caja",
      text: "La caja del día por medio de pago y el reparto entre profesionales, calculado por el sistema.",
      scene: "caja-corta",
      caption: "La caja del día y cuánto destina cada profesional.",
      badges: [],
    },
    {
      slug: "reportes",
      text: "Ingresos, turnos y pacientes, con descarga a Excel.",
      scene: "reportes",
      caption: "Ingresos por mes, con descarga a Excel.",
      badges: [],
    },
    {
      slug: "portal-del-paciente",
      text: flags.onlinePayments
        ? "Tu paciente cancela, reprograma, paga y ve sus documentos. Lo puede instalar en el celular."
        : "Tu paciente cancela, reprograma y ve sus documentos. Lo puede instalar en el celular.",
      scene: "portal",
      caption: "El inicio del portal, como lo ve el paciente.",
      badges: [],
    },
  ];
}

// ─── Importar ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** BC1 (ADR-047): importar desde Excel o CSV, con mapeo de columnas, revisión previa y «Deshacer importación». */
export const HOME_IMPORT = {
  kicker: "¿Venís de otro sistema o de una planilla?",
  headline: ["Importá tus pacientes", "y seguí trabajando"],
  lead: "Subís tu planilla de Excel o CSV, indicás qué columna es cada dato y revisás todo antes de confirmar. El sistema te marca lo que falta y lo que ya estaba cargado.",
  steps: [
    { title: "Subís el archivo.", text: "Una planilla o el export de tu sistema anterior." },
    { title: "Revisás.", text: "Corregís lo que haga falta y decidís qué no importar." },
    { title: "Confirmás.", text: "Si algo no quedó bien, la importación se puede deshacer." },
  ],
} as const;

// ─── Sitio web y oferta lanzamiento ──────────────────────────────────────────────────────────────────────────────────

/**
 * El bloque lima de la página. Los valores (precio del Sitio, planes con la bonificación, vigencia) NO están acá: salen
 * de `lib/marketing/offer.ts` por `buildPricing` (los mismos de `/precios`), y los pone `offer.tsx`.
 *
 * [GA-5-ZF A1] En la etapa «lista» (`PRICING_STAGE`) el bloque cuenta el Base, que es lo que existe hoy (la página
 * pública `/<slug>` con su turnero), y «Sitio» / «Sitio PRO» se consultan: `leadLista`, `sitio.textLista`,
 * `pro.textLista` y `consult`. Sin «tres estilos», sin editor y sin precio.
 */
export const HOME_OFFER = {
  tag: "Oferta lanzamiento",
  headline: ["Pagás el año", "y tu sitio web", "va bonificado"],
  /** Sin oferta vigente el bloque cuenta el sitio y no promete la bonificación. */
  tagOff: "Tu sitio web",
  headlineOff: ["Tu consultorio,", "con su sitio web"],
  /** Etapa «lista»: el texto del bloque, sin precio del Sitio. */
  leadLista:
    "Cada consultorio tiene su página, con su link y el acceso a su turnero. Si querés una página más completa o con dominio propio, escribinos.",
  /** Etapa «lista»: rótulo de «Sitio» y «Sitio PRO» (se piden por contacto). */
  consult: "Consultanos",
  pricing: "Ver los precios",
  levels: {
    base: {
      name: "Base",
      price: "Incluido en todos los planes",
      text: "El nombre y el logo de tu consultorio, con el acceso al turnero y al ingreso.",
    },
    sitio: {
      name: "Sitio",
      // C6-ZA-3: un solo estilo («Precisa», recorte del 21-nov): no se prometen tres.
      text: "La página de tu consultorio: turnos, servicios, profesionales, horarios, sedes y contacto, con un diseño prolijo y tus colores.",
      textLista: "Una página más completa para tu consultorio. Contanos qué necesitás.",
    },
    pro: {
      name: "Sitio PRO",
      price: "A presupuesto",
      text: "Con dominio propio y un diseño hecho a medida para tu consultorio.",
      textLista: "Con dominio propio y un diseño hecho a medida.",
      cta: "Pedí tu presupuesto",
      ctaLista: "Escribinos",
    },
  },
} as const;

// ─── Seguridad ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Resumen que enlaza a `/seguridad`. Solo lo que ya afirma esa página (`security/content.ts`, con su evidencia en la
 * Política de privacidad y en `.docs/SECURITY.md`), dicho más corto y con otras palabras. Se dice QUÉ se garantiza, no
 * cómo está armado por dentro. No nombra ninguna función que dependa de un flag.
 */
export const HOME_SECURITY = {
  kicker: "Seguridad y datos",
  headline: ["Los datos de", "tus pacientes,", "cuidados"],
  lead: "La información de salud es sensible. Te contamos qué hacemos para cuidarla, con palabras simples.",
  more: "Ver seguridad en detalle",
  rows: [
    { title: "Cada consultorio, aislado", text: "Cada dato pertenece a un solo consultorio: los de uno no se mezclan con los de otro." },
    {
      title: "La historia clínica la ve quien atiende",
      text: "Dar turnos o cobrar no abre la historia clínica: cada rol ve lo que le toca.",
    },
    { title: "Verificación en dos pasos", text: "Además de la contraseña, un código desde el celular o por email." },
    { title: "Nada se borra por error", text: "Lo que eliminás queda archivado y lo podés restaurar." },
    { title: "Tus datos son tuyos", text: "Exportás los datos de tu consultorio cuando quieras." },
    { title: "Conexión cifrada y copias de seguridad", text: "HTTPS en todo el sitio y copias de seguridad periódicas." },
  ],
} as const;

// ─── Cómo empezás ────────────────────────────────────────────────────────────────────────────────────────────────────

export const HOME_STEPS = {
  kicker: "Cómo empezás",
  headline: ["Empezás en tres pasos"],
  steps: [
    // [GA-5-ZF M2] El alta no elige el plan (todas las cuentas nacen igual): se cambia después desde Configuración.
    { title: "Creás tu cuenta.", text: "Elegís el tipo de consultorio. El plan lo cambiás después, desde Configuración." },
    { title: "Cargás tu consultorio.", text: "Servicios, horarios y profesionales. Si ya tenés pacientes en una planilla, los importás." },
    { title: "Compartís tu turnero.", text: "Le pasás el link a tus pacientes y empiezan a reservar. Si querés, sumás tu sitio web." },
  ],
} as const;

// ─── Preguntas y cierre ──────────────────────────────────────────────────────────────────────────────────────────────

/** Las preguntas salen de `faqItems()` (`components/landing/faq.tsx`), la misma fuente del `FAQPage`. */
export const HOME_FAQ = {
  kicker: "Preguntas",
  headline: ["Lo que más", "nos preguntan"],
} as const;

export const HOME_CLOSING = {
  title: "Probalo en tu consultorio",
  lead: "La cuenta se crea sin tarjeta. Si venís de otro sistema o de una planilla, importás tus pacientes y seguís trabajando.",
} as const;

/** Todo párrafo de la home con una combinación de flags (para el test de texto repetido entre URLs). */
export function homeParagraphs(flags: HomeFlags): string[] {
  return [
    HOME_HERO.lead,
    ...homeFacts(flags).map((f) => f.text),
    HOME_DAY.lead,
    ...homeDayPanels(flags).map((p) => p.text),
    HOME_ROLES.lead,
    ...homeRoles(flags).flatMap((r) => [r.title, ...r.items]),
    HOME_MODULES.lead,
    ...homeModules(flags).flatMap((m) => [m.text, m.caption]),
    HOME_IMPORT.lead,
    ...HOME_IMPORT.steps.map((s) => s.text),
    HOME_OFFER.levels.base.text,
    HOME_OFFER.levels.sitio.text,
    HOME_OFFER.levels.pro.text,
    HOME_OFFER.levels.sitio.textLista,
    HOME_OFFER.levels.pro.textLista,
    HOME_OFFER.leadLista,
    HOME_SECURITY.lead,
    ...HOME_SECURITY.rows.map((r) => r.text),
    ...HOME_STEPS.steps.map((s) => s.text),
    HOME_CLOSING.lead,
  ];
}
