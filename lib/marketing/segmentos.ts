/**
 * [GA WEB-2 SEG · plan «GA» §5.2 y §5.7] Contenido de las páginas `/para/<tipo>`: los cinco segmentos del mapa del SEO
 * (profesionales independientes, consultorios, clínicas, kinesiología y osteopatía).
 *
 * Por qué vive acá y no en la página: el mismo contenido lo leen la página (`app/(marketing)/para/[tipo]/page.tsx`),
 * su JSON-LD de preguntas y el test que cuida que no se repita (`tests/unit/ga-web2-seg.test.tsx`). El `<title>`, la
 * meta descripción y el plan recomendado NO se repiten acá: salen del registro (`lib/marketing/routes.ts`).
 *
 * Reglas del contenido (§5.7, literal: «introducción, plan recomendado, resumen distinto que enlaza a cada módulo y
 * preguntas propias»):
 *   - Cada bloque es un RESUMEN de una o dos frases que **enlaza** a `/funcionalidades/<módulo>` (`modules`). La
 *     descripción larga de un módulo vive solo en su página: acá no se copia (`[GA-WEB2-SEG4]` compara los párrafos
 *     con los de `lib/marketing/modulos.ts` y entre segmentos).
 *   - **Kinesiología y osteopatía (D-GA-16)** comparten el tipo de consultorio «Kinesiología y osteopatía»
 *     (`Tenant.vertical = KINESIOLOGY`), o sea los mismos módulos (`lib/tenant-modules.ts`: `KINE_ALL` en todos los
 *     planes, `KINE_CONSULTORIO_UP` desde Consultorio). Van en dos páginas porque se buscan distinto, y cada una cuenta
 *     lo que de verdad pesa en su práctica: kinesiología, el plan por sesiones, los ejercicios con fotos y lo que suma
 *     Consultorio (plantillas, favoritos y catálogo de ejercicios); osteopatía, la terapia manual, la ficha de cada
 *     sesión y la disciplina de planes y servicios. Ninguna niega lo de la otra: las dos dicen que el tipo es el mismo.
 *   - Solo lo que el producto hace: sin cifras, sin promesas y sin funciones apagadas o que no existen (guard
 *     `public-claims`). Los límites de usuarios de cada plan no se escriben acá: salen del catálogo en `/precios`.
 *   - Vocabulario: «Profesional» para la persona (`[CF4-PRO1]`: la kinesiología se nombra como disciplina), «ficha»
 *     para el documento de la historia clínica (`[FC-3h]`), «pantalla de TV», «tipo de consultorio» para la vertical
 *     y la marca siempre por `BRAND_NAME`.
 *
 * Módulo puro (sin `next/*`, sin env): lo importan la página, el JSON-LD y los tests.
 *
 * Flags del deploy (INT-5, corrida 5; mismo criterio que `/precios` y `/funcionalidades`): la pantalla de TV necesita
 * `REALTIME_DRIVER=supabase` (`tvDisplay`). Con el flag apagado, que es prod hoy, ningún segmento la nombra: el escalón
 * de Clínica, el plan de `/para/clinicas` y su bloque del llamado pasan a la versión sin TV (`applyFlags`). La página
 * lee el flag al generar el estático; sin flags (tests, JSON-LD) vale todo apagado.
 */
import type { SaasPlan } from "@prisma/client";
import { BRAND_NAME } from "@/lib/brand";
import { SAAS_PLAN_LABEL, VERTICAL_LABEL } from "@/lib/tenant-modules";
import { NO_FEATURE_FLAGS, type FeatureFlags } from "@/lib/marketing/modulos";
import {
  SEGMENT_SLUGS,
  marketingRoute,
  segmentPath,
  type MarketingPath,
  type ModuleSlug,
  type SegmentSlug,
} from "@/lib/marketing/routes";

/** Fondo del encabezado de la página: tres de los cuatro fondos de marca (el lima queda para la oferta). */
export type SegmentTone = "sky" | "navy" | "app";
/** Patrón del encabezado (LAB-2): Ondas de la C o Cadena de trazos. La Trama es de `/seguridad`. */
export type SegmentPattern = "ondas" | "cadena";

/**
 * Escena de producto que acompaña un bloque. `plan`, `ejercicios` y `sesion` son las del diseño para kinesiología y
 * osteopatía (`landing-paginas.html`, `/para/kinesiologia`), de WEB-1c (`components/scenes/`); las monta
 * `components/marketing/segments/scene-slot.tsx` desde INT-5 (corrida 5).
 */
export type SegmentScene =
  | "agenda"
  | "turnero"
  | "ficha"
  | "caja"
  | "portal"
  | "recepcion"
  | "tv"
  | "reportes"
  | "plan"
  | "ejercicios"
  | "sesion";

export type SegmentBlock = {
  title: string;
  /** Resumen propio del segmento: una o dos frases, nunca la descripción del módulo. */
  text: string;
  scene: SegmentScene;
  /** Módulos a los que el bloque enlaza (al menos uno). */
  modules: readonly ModuleSlug[];
  /** Lista corta, solo para el bloque «todo lo demás». */
  checks?: readonly string[];
};

/** Plan público de la escalera «Qué suma cada plan» (Libre no se ofrece: lo arma Plataforma). */
export type LadderPlan = Exclude<SaasPlan, "LIBRE">;

export type SegmentLadderStep = { plan: LadderPlan; title: string; text: string };

export type SegmentFaq = {
  /** Id corto para `data-ga-faq` (token de `lib/analytics/events.ts`: minúsculas, números, `-` y `_`). */
  id: string;
  q: string;
  a: string;
};

export type SegmentLink = { path: MarketingPath; label: string };

export type SegmentContent = {
  slug: SegmentSlug;
  tone: SegmentTone;
  pattern: SegmentPattern;
  /** Rótulo chico sobre el titular. */
  kicker: string;
  /** El `<h1>`, en tres renglones (suben de a uno). */
  headline: readonly [string, string, string];
  lead: string;
  /** Plan recomendado: título y por qué. El plan en sí sale del registro (`recommendedPlanOf`). */
  planTitle: string;
  planText: string;
  blocks: readonly [SegmentBlock, SegmentBlock, SegmentBlock, SegmentBlock];
  ladder: readonly [SegmentLadderStep, SegmentLadderStep, SegmentLadderStep];
  /** Aclaración al pie de la escalera, con un link opcional a otra página pública. */
  note: string;
  noteLink?: SegmentLink;
  faqs: readonly SegmentFaq[];
  /** Otros segmentos que se ofrecen al final. */
  related: readonly SegmentSlug[];
};

const KINE_OSTEO = VERTICAL_LABEL.KINESIOLOGY;
const GENERAL = VERTICAL_LABEL.GENERAL;
const { INDIVIDUAL, CONSULTORIO, CLINICA } = SAAS_PLAN_LABEL;

/** Rótulo de cada escalón, como lo dice el producto: el módulo llega «desde» ese plan. */
export const LADDER_KICKER: Record<LadderPlan, string> = {
  INDIVIDUAL: INDIVIDUAL,
  CONSULTORIO: `Desde ${CONSULTORIO}`,
  CLINICA: `Plan ${CLINICA}`,
};

/**
 * El último escalón dice lo mismo en los cinco: es lo único que suma Clínica en las dos verticales (`CLINICA_UP`).
 * Esta es la versión con la pantalla de TV; sin el flag `tvDisplay` la reemplaza `CLINICA_STEP_NO_TV` (`applyFlags`).
 */
const CLINICA_STEP: SegmentLadderStep = {
  plan: "CLINICA",
  title: "Sala de espera y TV",
  text: "La vista Recepción, el llamado desde el consultorio y la pantalla de TV.", // claim-ok: components/tv/tv-screen.tsx:70
};
const CLINICA_STEP_NO_TV: SegmentLadderStep = {
  plan: "CLINICA",
  title: "Sala de espera",
  text: "La vista Recepción y el llamado al paciente desde el consultorio.",
};

/**
 * `/para/clinicas` sin la pantalla de TV. El plan sigue nombrando el llamado (existe sin TV: la Recepción y la sala lo
 * marcan). El bloque del llamado en la TV se cambia por uno del portal: el llamado ya lo cuenta el bloque de Recepción,
 * y la página no puede repetir escena (`[GA-WEB2-SEG5]`), así que va la del portal, que esta página no usa.
 */
const CLINICAS_PLAN_TEXT_NO_TV =
  "Suma la vista Recepción y el llamado de pacientes desde el consultorio. Si el equipo no entra en el plan, armamos uno a medida.";
const CLINICAS_CALL_BLOCK_NO_TV: SegmentBlock = {
  title: "Menos llamados a Recepción",
  text: "Con mucha gente para atender, cada consulta por teléfono pesa. Desde el portal, el paciente ve sus próximos turnos y los cambia o los cancela con las reglas que fija la clínica.",
  scene: "portal",
  modules: ["portal-del-paciente"],
};

const TOOL_NOTE = `${BRAND_NAME} es una herramienta de gestión: ordena los turnos, los registros y los cobros. Las decisiones clínicas son siempre del profesional.`;

const SEGMENTS: Record<SegmentSlug, Omit<SegmentContent, "slug">> = {
  "profesionales-independientes": {
    tone: "app",
    pattern: "ondas",
    kicker: "Para profesionales independientes",
    headline: ["Turnos, historia clínica", "y cobros para quien", "atiende por su cuenta"],
    lead: `Si atendés por tu cuenta, la agenda, los pacientes y la caja pasan por vos. ${BRAND_NAME} junta todo eso en un solo lugar: tus pacientes reservan desde tu link y vos te ocupás de atender.`,
    planTitle: `Plan ${INDIVIDUAL}`,
    planText:
      "Está pensado para una sola persona que atiende y trae el núcleo completo. Si más adelante sumás a alguien, cambiás de plan y seguís con la misma cuenta.",
    blocks: [
      {
        title: "Los turnos se dan solos",
        text: "Tu turnero tiene link propio: el paciente elige servicio y horario, y el turno entra directo a tu agenda. Vos recibís el aviso y él, un mail con los datos del turno.",
        scene: "turnero",
        modules: ["turnos-online"],
      },
      {
        title: "Tu día, de un vistazo",
        text: "La agenda muestra quién viene, quién llegó y a quién estás atendiendo. Marcás la llegada y el estado de cada turno desde el celular o la computadora.",
        scene: "agenda",
        modules: ["agenda"],
      },
      {
        title: "Una ficha por consulta",
        text: "Cada consulta queda en la historia clínica del paciente, junto a sus antecedentes y archivos. La ficha sale en PDF cuando la necesitás.",
        scene: "ficha",
        modules: ["historia-clinica"],
      },
      {
        title: "Cobros y caja, sin planilla aparte",
        text: "Anotás el copago, la obra social y el medio de pago en cada turno. Al cerrar el día la caja ya está hecha, y los reportes del mes salen a Excel.",
        scene: "caja",
        modules: ["cobros", "caja", "reportes"],
      },
    ],
    ladder: [
      {
        plan: "INDIVIDUAL",
        title: "El núcleo completo",
        text: "Agenda, turnero, pacientes, historia clínica, cobros, caja, reportes y portal del paciente.",
      },
      {
        plan: "CONSULTORIO",
        title: "Cuando sumes gente",
        text: "Agenda compartida con tu equipo y salas para organizar los consultorios físicos.",
      },
      CLINICA_STEP,
    ],
    note: `Si atendés kinesiología u osteopatía, elegí el tipo de consultorio ${KINE_OSTEO} al crear la cuenta: suma planes de tratamiento, ejercicios y terapia manual desde el plan ${INDIVIDUAL}.`,
    noteLink: { path: segmentPath("kinesiologia"), label: "Ver qué suma" },
    faqs: [
      {
        id: "sin-secretaria",
        q: "¿Me sirve si no tengo secretaría?",
        a: `Sí. El turnero online toma las reservas y el aviso de cada turno te llega a vos. El plan ${INDIVIDUAL} está armado para una sola persona.`,
      },
      {
        id: "paciente-sin-cuenta",
        q: "¿Mis pacientes tienen que crear una cuenta para reservar?",
        a: "No. Reservan desde el link de tu turnero, con sus datos. Si después quieren ver o cambiar sus turnos, pueden entrar al portal del paciente.",
      },
      {
        id: "traer-pacientes",
        q: "¿Puedo traer los pacientes que ya tengo en una planilla?",
        a: "Sí. Subís la planilla (Excel o CSV), revisás cómo queda cada columna y confirmás. Si algo salió mal, la importación se puede deshacer.",
      },
      {
        id: "sumar-profesional",
        q: "¿Y si más adelante sumo a otro profesional?",
        a: `Pasás al plan ${CONSULTORIO} y seguís con la misma cuenta, los mismos pacientes y la misma agenda.`,
      },
    ],
    related: ["consultorios", "kinesiologia", "osteopatia"],
  },

  consultorios: {
    tone: "sky",
    pattern: "ondas",
    kicker: "Para consultorios",
    headline: ["Una agenda para todo", "el equipo, y cada", "profesional con lo suyo"],
    lead: "Varios profesionales, una secretaría y los mismos pacientes. La agenda se comparte, la historia clínica la ve quien atiende y la caja dice cuánto cobró cada uno.",
    planTitle: `Plan ${CONSULTORIO}`,
    planText:
      "Es el plan para un equipo: suma usuarios para los profesionales y la secretaría, y las salas para repartir los consultorios físicos.",
    blocks: [
      {
        title: "Todas las agendas, en una pantalla",
        text: "La secretaría ve a todos los profesionales, da turnos, marca llegadas y reprograma. Cada profesional entra y ve su día.",
        scene: "agenda",
        modules: ["agenda"],
      },
      {
        title: "Cada rol ve lo que le corresponde",
        text: "Secretaría y administración manejan los turnos y los datos de contacto, sin entrar a la historia clínica. Cada ficha es de quien la escribe, hasta que la comparte.",
        scene: "ficha",
        modules: ["historia-clinica"],
      },
      {
        title: "La caja de cada profesional",
        text: "Cada cobro queda a nombre de quien atendió, con su medio de pago. Configurás el reparto y la caja muestra cuánto le toca a cada uno.",
        scene: "caja",
        modules: ["cobros", "caja"],
      },
      {
        title: "Turnero y portal, con todo el equipo",
        text: "El paciente elige con quién atenderse, o el primer turno disponible. Desde el portal ve sus turnos y los cambia según las reglas que pongas.",
        scene: "turnero",
        modules: ["turnos-online", "portal-del-paciente"],
      },
    ],
    ladder: [
      {
        plan: "INDIVIDUAL",
        title: "Para empezar solo",
        text: "El mismo núcleo, para una sola persona que atiende.",
      },
      {
        plan: "CONSULTORIO",
        title: "Trabajo en equipo",
        text: "Agenda compartida con secretaría y salas: una sala para cada franja de cada profesional.",
      },
      CLINICA_STEP,
    ],
    note: `El tipo de consultorio se elige al crear la cuenta: ${GENERAL} trae el núcleo y ${KINE_OSTEO} suma planes de tratamiento, ejercicios y terapia manual.`,
    noteLink: { path: segmentPath("kinesiologia"), label: `Ver ${KINE_OSTEO}` },
    faqs: [
      {
        id: "roles",
        q: "¿Qué roles puede tener cada persona del equipo?",
        a: "Titular, profesional, secretaría, administración y facturación. Cada rol ve y hace lo que le corresponde, y el Titular puede ajustar los permisos.",
      },
      {
        id: "secretaria-historia-clinica",
        q: "¿La secretaría puede leer la historia clínica?",
        a: "No. Trabaja con la agenda y los datos de contacto. La historia clínica la ve quien atiende al paciente.",
      },
      {
        id: "reparto",
        q: "¿Cómo se reparte lo que cobra cada profesional?",
        a: "Definís qué parte de lo cobrado destina cada profesional y a quién. La caja del día lo calcula sola, por profesional.",
      },
      {
        id: "salas",
        q: "¿Sirve para organizar los consultorios físicos?",
        a: `Sí, con las salas, desde el plan ${CONSULTORIO}: asignás una sala a cada franja y mirás la agenda por profesional o por sala.`,
      },
    ],
    related: ["clinicas", "profesionales-independientes", "kinesiologia"],
  },

  clinicas: {
    tone: "navy",
    pattern: "cadena",
    kicker: "Para clínicas y centros de salud",
    headline: ["Recepción, sala de espera", "y la agenda de todos", "los profesionales"],
    lead: `Cuando hay mucha gente atendiendo a la vez, lo difícil es coordinar: quién llegó, quién espera y qué consultorio está libre. El plan ${CLINICA} suma la sala de espera con llamado a todo lo que ya trae ${CONSULTORIO}.`,
    planTitle: `Plan ${CLINICA}`,
    planText:
      // Con TV; sin el flag, `CLINICAS_PLAN_TEXT_NO_TV` (`applyFlags`).
      "Suma la vista Recepción, el llamado de pacientes y la pantalla de TV. Si el equipo no entra en el plan, armamos uno a medida.",
    blocks: [
      {
        title: "Recepción sabe quién llegó",
        text: "La vista Recepción ordena el día: quién está por llegar, quién espera y a quién están atendiendo. Con «Llegó», el profesional se entera sin que nadie golpee la puerta.",
        scene: "recepcion",
        modules: ["agenda"],
      },
      {
        // Con TV; sin el flag lo reemplaza `CLINICAS_CALL_BLOCK_NO_TV` (`applyFlags`).
        title: "El llamado, en la pantalla de TV",
        text: "El profesional llama al paciente desde su consultorio y el llamado aparece en la pantalla de TV, con la sala a la que tiene que ir.",
        scene: "tv",
        modules: ["agenda"],
      },
      {
        title: "Cada sala, con su agenda",
        text: "Asignás una sala a cada franja de cada profesional y mirás el día por profesional o por sala, para ver de un vistazo qué consultorio está libre.",
        scene: "agenda",
        modules: ["agenda"],
      },
      {
        title: "Los números de toda la clínica",
        text: "La caja del día por profesional, con su reparto, y reportes de ingresos, turnos y pacientes que salen a Excel.",
        scene: "reportes",
        modules: ["caja", "reportes", "cobros"],
      },
    ],
    ladder: [
      {
        plan: "INDIVIDUAL",
        title: "Para una sola persona",
        text: "El núcleo completo, sin equipo ni salas.",
      },
      {
        plan: "CONSULTORIO",
        title: "Equipo y salas",
        text: "Agenda compartida con secretaría y salas para repartir los consultorios físicos.",
      },
      CLINICA_STEP,
    ],
    note: "La historia clínica sigue siendo de quien atiende, también en un equipo grande: secretaría, administración y facturación no la ven.",
    noteLink: { path: "/seguridad", label: "Ver seguridad y datos" },
    faqs: [
      {
        id: "plan-a-medida",
        q: `¿Y si somos más de los que entran en el plan ${CLINICA}?`,
        a: "Escribinos y armamos el plan con ustedes, a medida.",
      },
      {
        id: "quien-ve-historia-clinica",
        q: "¿Quién ve la historia clínica de un paciente cuando atiende tanta gente?",
        a: "Quien lo atiende. Cada ficha es de quien la escribe y otro profesional la ve solo si se la comparten. Recepción y administración trabajan con la agenda y los datos de contacto.",
      },
      {
        id: "traer-datos",
        q: "¿Podemos traer los pacientes del sistema que usamos hoy?",
        a: "Sí, si los pueden exportar a una planilla (Excel o CSV). Se importa, se revisa columna por columna y recién ahí se confirma.",
      },
      {
        id: "varias-especialidades",
        q: "¿Sirve si conviven varias especialidades?",
        a: "Sí. Cada profesional tiene sus servicios, su agenda y sus precios, y el turnero deja elegir con quién atenderse.",
      },
    ],
    related: ["consultorios", "kinesiologia", "osteopatia"],
  },

  kinesiologia: {
    tone: "sky",
    pattern: "cadena",
    kicker: "Para kinesiología",
    headline: ["Planes por sesiones", "y ejercicios con fotos,", "junto a tu agenda"],
    lead: `El tipo de consultorio ${KINE_OSTEO} suma, sobre la agenda, los cobros y la historia clínica, las herramientas del tratamiento por sesiones.`,
    planTitle: "El plan depende de cuántos atienden",
    planText: `Los planes de tratamiento, las sesiones y tus ejercicios están desde el plan ${INDIVIDUAL}. ${CONSULTORIO} suma las plantillas de plan, los ejercicios favoritos y el catálogo de ejercicios.`,
    blocks: [
      {
        title: "El plan, sesión por sesión",
        text: "Armás el plan de tratamiento y cada turno queda atado a su sesión. Ves cuántas van, cuántas faltan y qué se hizo en cada una.",
        scene: "plan",
        modules: ["planes-y-ejercicios"],
      },
      {
        title: "Ejercicios con fotos, por link",
        text: "Tu biblioteca de ejercicios, con tus fotos y tus indicaciones. Se los compartís al paciente por un link, sin que tenga que crear una cuenta.",
        scene: "ejercicios",
        modules: ["planes-y-ejercicios", "portal-del-paciente"],
      },
      {
        title: "Plantillas, favoritos y catálogo",
        text: `Desde el plan ${CONSULTORIO} guardás un plan como plantilla, marcás tus ejercicios favoritos y contás con el catálogo de ejercicios incluido, para no armar cada tratamiento desde cero.`,
        scene: "sesion",
        modules: ["planes-y-ejercicios"],
      },
      {
        title: "Y todo lo demás",
        text: "El resto del consultorio funciona igual que en cualquier especialidad.",
        scene: "caja",
        modules: ["agenda", "historia-clinica", "cobros", "reportes"],
        checks: [
          "Agenda por profesional y turnero online.",
          "Historia clínica con una ficha por consulta.",
          "Cobros de copago y obra social, caja y reparto.",
          "Reportes, portal del paciente e importación.",
        ],
      },
    ],
    ladder: [
      {
        plan: "INDIVIDUAL",
        title: "Planes y ejercicios propios",
        text: "Planes de tratamiento, sesiones, tu biblioteca de ejercicios y terapia manual.",
      },
      {
        plan: "CONSULTORIO",
        title: "Plantillas y catálogo",
        text: "Plantillas de plan, ejercicios favoritos y el catálogo de ejercicios incluido. Más las salas.",
      },
      CLINICA_STEP,
    ],
    note: TOOL_NOTE,
    faqs: [
      {
        id: "tipo-de-consultorio",
        q: `¿Qué es el tipo de consultorio ${KINE_OSTEO}?`,
        a: "Es la opción que elegís al crear la cuenta para sumar planes de tratamiento, sesiones, ejercicios y terapia manual a la agenda, la historia clínica y los cobros.",
      },
      {
        id: "ejercicios-propios",
        q: "¿Puedo cargar mis propios ejercicios?",
        a: `Sí, en todos los planes: con tus fotos y tus indicaciones. El catálogo de ejercicios ya cargado se suma desde el plan ${CONSULTORIO}.`,
      },
      {
        id: "ejercicios-sin-cuenta",
        q: "¿El paciente necesita una cuenta para ver sus ejercicios?",
        a: "No. Los abre desde el link que le compartís. Si usa el portal del paciente, también los encuentra ahí.",
      },
      {
        id: "equipo-con-osteopatia",
        q: "¿Sirve si en el consultorio también se atiende osteopatía?",
        a: "Sí: es el mismo tipo de consultorio. Cada plan y cada servicio lleva su disciplina, Kinesiología u Osteopatía.",
      },
    ],
    related: ["osteopatia", "consultorios", "profesionales-independientes"],
  },

  osteopatia: {
    tone: "app",
    pattern: "ondas",
    kicker: "Para osteopatía",
    headline: ["Terapia manual, la ficha", "de cada sesión y tus", "turnos, en un lugar"],
    lead: `Para quien trabaja con las manos y necesita dejar registro de cada sesión. El tipo de consultorio ${KINE_OSTEO} suma la terapia manual y los tratamientos por sesiones a la agenda, la historia clínica y los cobros.`,
    planTitle: "El plan depende de cuántos atienden",
    planText: `La terapia manual, los planes de tratamiento y las sesiones están desde el plan ${INDIVIDUAL}. ${CONSULTORIO} suma el trabajo en equipo y las salas.`,
    blocks: [
      {
        title: "Terapia manual, en cada sesión",
        text: "Tu catálogo de maniobras, para dejar anotado en cada sesión lo que trabajaste, junto con los ejercicios que indicás.",
        scene: "sesion",
        modules: ["planes-y-ejercicios"],
      },
      {
        title: "La ficha de cada sesión",
        text: "Lo que escribís de una sesión queda en la historia clínica del paciente. Es tuya: la compartís con un colega cuando hace falta y sale en PDF para el paciente.",
        scene: "ficha",
        modules: ["historia-clinica"],
      },
      {
        title: "Tratamientos por sesiones",
        text: "Si el tratamiento lleva varias sesiones, armás el plan con la disciplina Osteopatía y cada turno queda atado a la suya.",
        scene: "plan",
        modules: ["planes-y-ejercicios", "agenda"],
      },
      {
        title: "Turnos online y cobros",
        text: "Lo demás es lo de cualquier consultorio, y viene en todos los planes.",
        scene: "portal",
        modules: ["turnos-online", "portal-del-paciente", "cobros"],
        checks: [
          "Turnero online con tu link y avisos de cada turno.",
          "Cobro de la consulta, con obra social o particular.",
          "Caja del día y reportes del mes.",
          "Portal del paciente para ver y cambiar turnos.",
        ],
      },
    ],
    ladder: [
      {
        plan: "INDIVIDUAL",
        title: "Sesiones y terapia manual",
        text: "Terapia manual, planes de tratamiento, sesiones y tu biblioteca de ejercicios.",
      },
      {
        plan: "CONSULTORIO",
        title: "Equipo y salas",
        text: "Agenda compartida, salas y, para los tratamientos, plantillas de plan y el catálogo de ejercicios incluido.",
      },
      CLINICA_STEP,
    ],
    note: TOOL_NOTE,
    faqs: [
      {
        id: "mismo-tipo-de-consultorio",
        q: "¿Hay un tipo de consultorio aparte para osteopatía?",
        a: `No. Kinesiología y osteopatía comparten el tipo de consultorio ${KINE_OSTEO}, con las mismas herramientas. Lo que cambia es la disciplina de cada servicio y de cada plan.`,
      },
      {
        id: "maniobras-propias",
        q: "¿Puedo cargar mis propias maniobras?",
        a: "Sí. En Terapia manual armás tu catálogo de maniobras y las usás en las sesiones.",
      },
      {
        id: "sin-plan",
        q: "¿Puedo atender sin armar un plan de tratamiento?",
        a: "Sí. Das el turno y escribís la ficha de la consulta. El plan es para los tratamientos que llevan varias sesiones.",
      },
      {
        id: "quien-ve-la-ficha",
        q: "¿Quién ve lo que escribo de una sesión?",
        a: "Vos. Otro profesional del consultorio lo ve solo si se lo compartís, y la secretaría no entra a la historia clínica.",
      },
    ],
    related: ["kinesiologia", "profesionales-independientes", "consultorios"],
  },
};

/** Saca la pantalla de TV del contenido cuando el deploy no la tiene (`tvDisplay` apagado). */
function applyFlags(c: SegmentContent, flags: FeatureFlags): SegmentContent {
  if (flags.tvDisplay) return c;
  const ladder = c.ladder.map((st) => (st === CLINICA_STEP ? CLINICA_STEP_NO_TV : st)) as unknown as SegmentContent["ladder"];
  const blocks = c.blocks.map((b) => (b.scene === "tv" ? CLINICAS_CALL_BLOCK_NO_TV : b)) as unknown as SegmentContent["blocks"];
  const planText = c.slug === "clinicas" ? CLINICAS_PLAN_TEXT_NO_TV : c.planText;
  return { ...c, ladder, blocks, planText };
}

/** Contenido de un segmento, con los flags del deploy (default: todo apagado, como prod hoy). */
export function segmentContent(slug: SegmentSlug, flags: FeatureFlags = NO_FEATURE_FLAGS): SegmentContent {
  return applyFlags({ slug, ...SEGMENTS[slug] }, flags);
}

/** Los cinco, en el orden del registro. */
export function allSegmentContent(flags: FeatureFlags = NO_FEATURE_FLAGS): SegmentContent[] {
  return SEGMENT_SLUGS.map((slug) => segmentContent(slug, flags));
}

/**
 * Plan que la página recomienda: el del registro (`null` = depende de cuántos atienden: kinesiología y osteopatía son
 * disciplinas, no tamaños, y la página muestra la escalera sin marcar ningún escalón).
 */
export function recommendedPlanOf(slug: SegmentSlug): LadderPlan | null {
  const plan = marketingRoute(segmentPath(slug)).recommendedPlan ?? null;
  return plan === "LIBRE" ? null : plan;
}

/** Párrafos del contenido (lo que se lee como prosa), para el test de repetidos. */
export function segmentParagraphs(c: SegmentContent): string[] {
  return [
    c.lead,
    c.planText,
    ...c.blocks.map((b) => b.text),
    ...c.faqs.map((f) => f.a),
  ];
}
