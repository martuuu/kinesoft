/**
 * [GA WEB-2 «Funcionalidades» · plan «GA» §5.2 y §5.7] Contenido de `/funcionalidades` y de `/funcionalidades/<modulo>`.
 *
 * Por qué vive acá y no en las páginas:
 *   • **SEO (§5.7): la descripción larga de un módulo vive en UNA sola URL.** `about` y los bloques de cada módulo se
 *     rinden solo en su página; el índice (`/funcionalidades`) y los `/para/*` usan resúmenes distintos (`card.text`,
 *     las filas de `FEATURE_GROUPS`) y enlazan. Lo custodia `[GA-WEB2-FUN3]`: ningún párrafo largo ni tirada de diez
 *     palabras se repite entre dos módulos, ni entre un módulo y el índice.
 *   • **Copy público = lo que el producto hace hoy.** Cada afirmación se verificó contra el código (la evidencia va en
 *     el comentario de cada módulo). Donde el producto ya tiene el rótulo en un módulo puro, se importa (medios de pago,
 *     bloques de Reportes, nombres de los planes, «Llegó»): si el producto lo renombra, este copy cambia solo.
 *   • **Dos funciones dependen de un flag del deploy** (mismo criterio que HD-18 de la landing anterior,
 *     `components/landing/features.tsx`): los cobros online con Mercado Pago (`mpConnectMode() !== "off"`) y la pantalla
 *     de TV (`REALTIME_DRIVER === "supabase"`). Lo que las nombra lleva `when` / `unless` y la página lo filtra con
 *     `featureFlags` al generar el estático: con el flag apagado, la página no promete algo que el consultorio no puede
 *     prender.
 *   • **El alcance por plan no se escribe: se calcula** (`planScope` → `minimumPlanFor` de `lib/tenant-modules.ts`).
 *     «Salas desde Consultorio» y «sala de espera en Clínica» salen de la matriz real; si la matriz cambia, el rótulo
 *     cambia con ella (`[GA-WEB2-FUN5]`).
 *
 * Reglas del archivo: módulo PURO (sin `next/*`, sin env, sin Prisma en runtime). Vocabulario del producto: «ficha»
 * para el documento de la historia clínica, «Profesional» para la persona, «seña», «Mercado Pago» completo,
 * «Secretaría» con tilde. Sin cifras de mejora, testimonios ni funciones que no existen (guard `public-claims`, que
 * recorre `lib/marketing/**`). La marca, por `BRAND_NAME`.
 */
import type { TenantVertical } from "@prisma/client";
import { BRAND_NAME } from "@/lib/brand";
import { PAYMENT_METHOD_LABEL } from "@/lib/payment-method";
import { RECEPTION_ACTION_LABEL } from "@/lib/reception-state";
import { REPORT_BLOCK_TITLES } from "@/lib/reports/report-types";
import { SAAS_PLAN_LABEL, VERTICAL_LABEL, minimumPlanFor, type TenantModule } from "@/lib/tenant-modules";
import {
  MODULE_SLUGS,
  PRECIOS_PATH,
  SEGURIDAD_PATH,
  marketingRoute,
  modulePath,
  segmentPath,
  type MarketingPath,
  type ModuleSlug,
} from "@/lib/marketing/routes";

// ─── Flags del deploy ────────────────────────────────────────────────────────────────────────────────────────────────

/** Funciones que existen en el código pero dependen de cómo está configurado el deploy. */
export type FeatureFlag = "onlinePayments" | "tvDisplay";
export type FeatureFlags = Readonly<Record<FeatureFlag, boolean>>;

/** Todo apagado: lo que se ve con los defaults de `lib/env.ts` (`MP_CONNECT_MODE=off`, `REALTIME_DRIVER=off`). */
export const NO_FEATURE_FLAGS: FeatureFlags = { onlinePayments: false, tvDisplay: false };
export const ALL_FEATURE_FLAGS: FeatureFlags = { onlinePayments: true, tvDisplay: true };

/** `when`: solo con el flag prendido. `unless`: solo con el flag apagado (la variante que lo reemplaza). */
type Gate = { when?: FeatureFlag; unless?: FeatureFlag };

const passes = (g: Gate, f: FeatureFlags) => (!g.when || f[g.when]) && (!g.unless || !f[g.unless]);

// ─── Escenas ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Qué escena de producto ilustra cada pieza, por el nombre de la escena (`data-scene`). Cuál componente se monta lo
 * resuelve `components/marketing/features/scene-slot.tsx`, el único que importa `components/scenes/`. `estados` no es
 * una escena: es la leyenda de la agenda (`features/legend.tsx`), contenido que se lee.
 */
export type SceneId =
  | "agenda"
  | "semana"
  | "strip-agenda"
  | "estados"
  | "turnero"
  | "turnero-pick"
  | "mail"
  | "ficha"
  | "plan"
  | "ejercicios"
  | "sesion"
  | "cobro"
  | "cobros-online"
  | "caja"
  | "caja-corta"
  | "reportes"
  | "portal";

// ─── Alcance por plan ────────────────────────────────────────────────────────────────────────────────────────────────

export type PlanTier = "todos" | "consultorio" | "clinica";
export type PlanScope = {
  tier: PlanTier;
  /** El módulo no existe en Clínica general (`minimumPlanFor(m, "GENERAL") === null`). */
  kineOnly: boolean;
  /** Rótulo corto: «Todos los planes», «Desde Consultorio», «Plan Clínica», con la vertical adelante si es de una sola. */
  label: string;
};

const KINE: TenantVertical = "KINESIOLOGY";
const GENERAL: TenantVertical = "GENERAL";

export const TIER_LABEL: Record<PlanTier, string> = {
  todos: "Todos los planes",
  consultorio: `Desde ${SAAS_PLAN_LABEL.CONSULTORIO}`,
  clinica: `Plan ${SAAS_PLAN_LABEL.CLINICA}`,
};

/** «Solo Kinesiología y osteopatía»: la vertical, con el rótulo del producto. */
export const KINE_ONLY_LABEL = `Solo ${VERTICAL_LABEL.KINESIOLOGY}`;

/**
 * Alcance de un módulo del producto según la matriz real. `null` = no depende de un módulo (portal, avisos): todos los
 * planes. Un módulo que ningún plan trae en Kinesiología no se puede anunciar: tira, y rompe el build y el test.
 */
export function planScope(module: TenantModule | null): PlanScope {
  if (module === null) return { tier: "todos", kineOnly: false, label: TIER_LABEL.todos };
  const min = minimumPlanFor(module, KINE);
  if (min === null) throw new Error(`[marketing/modulos] ningún plan trae el módulo: ${module}`);
  const tier: PlanTier = min === "CLINICA" || min === "LIBRE" ? "clinica" : min === "CONSULTORIO" ? "consultorio" : "todos";
  const kineOnly = minimumPlanFor(module, GENERAL) === null;
  const label = kineOnly
    ? tier === "todos"
      ? VERTICAL_LABEL.KINESIOLOGY
      : `${VERTICAL_LABEL.KINESIOLOGY} · ${TIER_LABEL[tier].toLowerCase()}`
    : TIER_LABEL[tier];
  return { tier, kineOnly, label };
}

// ─── Tipos del contenido ─────────────────────────────────────────────────────────────────────────────────────────────

export type ModuloBlock = Gate & {
  title: string;
  text: string;
  scene: SceneId;
  /** Lista corta debajo del texto (el bloque «con sus reglas» del diseño). */
  checks?: readonly string[];
};

export type ModuloPoint = Gate & { text: string };

/** Una columna de «¿Qué plan lo incluye?». `module` decide el rótulo del alcance (`planScope`). */
export type ModuloPlanRow = Gate & { module: TenantModule | null; title: string; text: string };

/** `id` = token corto para GA4 (`faq_open.question`): minúsculas, números y guiones; nunca el texto de la pregunta. */
export type ModuloFaq = Gate & { id: string; q: string; a: string };

export type ModuloRelated = { slug: ModuleSlug; text: string };

export type Modulo = {
  slug: ModuleSlug;
  /** Titular del hero, un renglón por elemento (el último lleva el punto). */
  headline: readonly string[];
  /** Bajada del hero. */
  lead: string;
  /** Descripción larga: SOLO en la página del módulo (§5.7). */
  about: readonly string[];
  /** Puntos clave, verificados contra el producto. */
  points: readonly ModuloPoint[];
  /** Escena protagonista del hero. */
  hero: SceneId;
  /** Resumen para el índice (`/funcionalidades`): distinto de `lead` y de `about`. */
  card: { text: string; scene: SceneId };
  blocks: readonly ModuloBlock[];
  /** Tres columnas (con cada combinación de flags quedan exactamente tres: `[GA-WEB2-FUN2]`). */
  plans: readonly ModuloPlanRow[];
  related: readonly ModuloRelated[];
  faqs: readonly ModuloFaq[];
};

// ─── Rótulos del producto que el copy cita ───────────────────────────────────────────────────────────────────────────

/** «a, b, c o d». */
const orList = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} o ${items[items.length - 1]}`;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Medios con los que se registra un cobro en el turno, sin «Otro» (lib/payment-method.ts). «Mercado Pago» conserva la mayúscula. */
const PAY_METHODS = orList(
  (["CASH", "TRANSFER", "CARD", "WALLET"] as const).map((m) => lower(PAYMENT_METHOD_LABEL[m])).concat(PAYMENT_METHOD_LABEL.MERCADO_PAGO),
);

const LLEGO = `«${RECEPTION_ACTION_LABEL.llego}»`;
const EN_ATENCION = `«${RECEPTION_ACTION_LABEL["en-atencion"]}»`;

/** Los cuatro bloques de /reportes, con su nombre real (lib/reports/report-types.ts). */
const REPORT_BLOCKS = (["money", "bookings", "patients", "receivables"] as const).map((b) => `«${REPORT_BLOCK_TITLES[b]}»`);

// ─── Leyenda de la agenda (bloque «El color te dice qué pasa») ───────────────────────────────────────────────────────

/**
 * Filas de la leyenda. El RÓTULO no está acá: lo pone `features/legend.tsx` con las constantes del producto
 * (`BOOKING_STATUS_LABEL`, `PAYMENT_HOLD_LABEL`, «En sala» y «En atención» de `receptionCardBadge`). Acá va solo la
 * explicación de cada estado.
 */
export type LegendKey = "PENDING" | "CONFIRMED" | "en-sala" | "en-atencion" | "COMPLETED" | "NO_SHOW" | "hold";

export const AGENDA_LEGEND: readonly (Gate & { key: LegendKey; text: string })[] = [
  { key: "PENDING", text: "El turno está reservado y falta confirmarlo." },
  { key: "CONFIRMED", text: "El turno está confirmado." },
  { key: "en-sala", text: "Llegó y está esperando." },
  { key: "en-atencion", text: "Está con el profesional." },
  { key: "COMPLETED", text: "El turno se atendió." },
  { key: "NO_SHOW", text: "No vino." },
  // La reserva online impaga solo existe con el cobro del turnero prendido.
  { key: "hold", text: "Reservó online y falta la seña.", when: "onlinePayments" },
];

// ─── Los ocho módulos ────────────────────────────────────────────────────────────────────────────────────────────────

const MODULOS: Record<ModuleSlug, Modulo> = {
  /**
   * Evidencia: vistas Día/Semana/Mes/Lista (`SEGMENT_LABEL`, components/agenda/agenda-toolbar.tsx:22); modo «Por
   * profesional» y «Por sala» (lib/agenda-client-state.ts:99); barra = servicio, fondo = estado (AGENTS §5); «Llegó» y
   * «En atención» en todos los planes y sala de espera en Clínica (lib/tenant-modules.ts, comentario de `CORE`);
   * tiempo real con `REALTIME_DRIVER=supabase` y refresco cada 60 s sin él (components/agenda/agenda-client.tsx:422);
   * tope de turnos del profesional (C-AS3, practitioner-panel.tsx:19) y «Pacientes por horario» del servicio
   * (own-service-form.tsx:135); «Bloquear el día» (components/agenda/day-lock/day-lock-dialog.tsx:109); cambio y
   * cancelación por el paciente con anticipación mínima (`Tenant.portalCancelMinMinutes`, prisma/schema.prisma:134).
   */
  agenda: {
    slug: "agenda",
    headline: ["La agenda de todo", "el consultorio, en", "una sola pantalla"],
    lead: "Todos los profesionales lado a lado, con el estado de cada turno a la vista. Pensada para una secretaría que maneja varias agendas a la vez.",
    about: [
      "Una agenda online para consultorio tiene que resolver lo de todos los días: dar un turno rápido, saber quién llegó y que nadie quede pisado. Acá cada profesional tiene su columna, con sus horarios y sus servicios, y la secretaría las ve juntas para dar turnos sin cambiar de pantalla.",
      "Es una agenda de turnos por profesional y, a la vez, la agenda compartida con la secretaría y con el resto del equipo: lo que carga uno lo ven los demás en el momento. Cuando el paciente llega se marca con un clic, y desde ahí el turno avanza hasta quedar hecho y cobrado.",
    ],
    points: [
      { text: "Das, cambiás y cancelás turnos desde la misma pantalla." },
      { text: "Ves a todos los profesionales juntos o a uno solo, por día o por semana." },
      { text: "Bloqueás un día o un horario cuando no atendés." },
      { text: "Se usa en la computadora, en la tablet y en el celular." },
    ],
    hero: "agenda",
    card: { text: "Día, semana, mes y lista, con cada profesional en su columna.", scene: "agenda" },
    blocks: [
      {
        title: "Cuatro vistas, una sola agenda",
        text: "Día, Semana, Mes y Lista sobre los mismos turnos: el día para atender, la semana para dar turnos, el mes para planificar y la lista para repasar.",
        scene: "semana",
      },
      {
        title: "El color te dice qué pasa",
        text: "La barra de la izquierda es el servicio. El fondo es el estado del turno. Así ves de un vistazo qué falta confirmar y quién no vino.",
        scene: "estados",
      },
      {
        title: "El día, en vivo",
        text: `Marcás ${LLEGO} y la agenda se actualiza para todo el equipo: quién está en sala, quién en atención y a quién le toca.`,
        // El diseño ponía acá la lista del día de un profesional («Mi agenda» en el prototipo). En el producto «Mi
        // agenda» es la pestaña de Configuración, y el día de todos es la tira (WEB-1c «Escenas III»).
        scene: "strip-agenda",
      },
      {
        title: "Cada profesional, con sus reglas",
        text: "La agenda respeta cómo trabaja cada uno.",
        scene: "turnero-pick",
        checks: [
          "Horarios y servicios por profesional.",
          "Un tope de turnos por franja, para no sobrecargar la agenda.",
          "Lo que abrís en la agenda es lo que se ofrece en el turnero.",
        ],
      },
    ],
    plans: [
      {
        module: "agenda",
        title: "Agenda completa",
        text: `Las cuatro vistas, la agenda en vivo y los estados ${LLEGO} y ${EN_ATENCION}.`,
      },
      { module: "salas", title: "Salas", text: "Los turnos organizados por consultorio físico, con su vista «Por sala»." },
      {
        module: "salaEspera",
        title: "Sala de espera y TV",
        text: "La vista Recepción, el llamado desde el consultorio y la pantalla de TV.", // claim-ok: components/tv/tv-screen.tsx:70
        when: "tvDisplay",
      },
      {
        module: "salaEspera",
        title: "Sala de espera",
        text: "La vista Recepción y el llamado al paciente desde el consultorio.",
        unless: "tvDisplay",
      },
    ],
    related: [
      { slug: "turnos-online", text: "Lo que el paciente reserva entra directo en la agenda." },
      { slug: "cobros", text: "Cobrás desde el mismo turno, con su cobertura." },
      { slug: "caja", text: "Cada cobro del día suma a la caja y al reparto." },
    ],
    faqs: [
      {
        id: "agenda-varios-profesionales",
        q: "¿Puedo ver a varios profesionales a la vez?",
        a: "Sí. En la vista Día aparecen lado a lado, cada uno con su columna.",
      },
      {
        id: "agenda-celular",
        q: "¿Funciona en el celular?",
        a: "Sí. Entrás desde el navegador y la agenda se adapta a la pantalla.",
      },
      {
        id: "agenda-cambiar-turno",
        q: "¿Los pacientes pueden cambiar su turno?",
        a: "Sí, si lo habilitás. Lo cambian o lo cancelan desde el mail del turno o desde el portal, con la anticipación que definas, y la agenda se actualiza.",
      },
    ],
  },

  /**
   * Evidencia: pasos «Profesional · Servicio · Fecha y hora · Tus datos» y «Primer turno disponible»
   * (components/booking/public-booking-wizard.tsx, practitioner-step.tsx; copiados en `TURNERO_COPIED` de
   * components/scenes/turnero.data.ts); alcanza con celular O mail, sin cuenta (components/booking/wizard/data-step.tsx:202);
   * mails al paciente de confirmación, cambio y cancelación (lib/email/templates-bookings.ts:353, :437, :487); link de
   * gestión del invitado (components/booking/manage/manage-copy.ts); aviso al profesional por mail y push
   * (templates-bookings.ts:64, ADR-039); el turnero es un switch del consultorio (`publicBookingEnabled`,
   * lib/tenant-modules.ts:185); la seña entra a la cuenta de Mercado Pago del consultorio (lib/mp-connect-types.ts:14).
   */
  "turnos-online": {
    slug: "turnos-online",
    headline: ["Tus pacientes", "reservan solos,", "a cualquier hora"],
    lead: "Un link propio para tu consultorio: el paciente elige profesional, servicio y horario, deja sus datos y listo. Sin llamados ni mensajes para coordinar.",
    about: [
      "Un sistema de turnos online sirve si muestra lo mismo que tu agenda. Este turnero online para consultorio lee los horarios, los servicios y los topes de cada profesional: ofrece solo lo que está libre y, cuando alguien reserva, ese horario deja de ofrecerse.",
      "La reserva de turnos por internet lleva cuatro pasos y no pide crear una cuenta: alcanza con un celular o un mail. Es un link para que los pacientes saquen turno a cualquier hora, y vos ves la reserva en la agenda en el momento, igual que un turno cargado a mano.",
    ],
    points: [
      { text: "Una dirección propia de tu consultorio, para compartir donde quieras." },
      { text: "El paciente elige con quién atenderse o toma el primer turno disponible." },
      { text: "Si deja su mail, recibe los datos del turno y un link para cambiarlo o cancelarlo." },
      { text: "Lo prendés y lo apagás desde Configuración, cuando quieras." },
    ],
    hero: "turnero",
    card: { text: "Tu link para que los pacientes saquen turno sin llamar.", scene: "turnero-pick" },
    blocks: [
      {
        title: "Cuatro pasos y listo",
        text: "Profesional, servicio, fecha y hora, y sus datos. Si le da lo mismo con quién atenderse, elige «Primer turno disponible».",
        scene: "turnero-pick",
      },
      {
        title: "El aviso llega en el momento",
        text: "A vos te llega una notificación cuando alguien reserva. Al paciente que dejó su mail le llegan los datos del turno: si no puede ir, lo cambia o lo cancela desde ahí.",
        scene: "mail",
      },
      {
        title: "Con seña, si la pedís",
        // claim-ok: lib/mp-connect-types.ts:14
        text: "Podés pedir una seña o el pago completo al reservar. Se paga con Mercado Pago y la plata entra a la cuenta de tu consultorio.",
        scene: "cobros-online",
        when: "onlinePayments",
      },
    ],
    plans: [
      {
        module: "turneroPublico",
        title: "Turnero online",
        text: "Tu link de reservas, con todos tus profesionales y sus servicios.",
      },
      {
        module: null,
        title: "Avisos por mail",
        text: "El paciente recibe los datos de su turno y el aviso si cambia o se cancela.",
      },
      {
        module: "turneroPublico",
        title: "Seña online",
        text: "El paciente paga al reservar y la plata entra a tu cuenta de Mercado Pago.", // claim-ok: lib/mp-connect-types.ts:14
        when: "onlinePayments",
      },
      {
        module: null,
        title: "Cambios sin llamar",
        text: "Si lo habilitás, el paciente cambia o cancela su turno desde el link del mail.",
        unless: "onlinePayments",
      },
    ],
    related: [
      { slug: "agenda", text: "El turno reservado aparece en la columna de quien lo va a atender." },
      { slug: "portal-del-paciente", text: "Con su cuenta, el paciente ve todos sus turnos y vuelve a reservar." },
      { slug: "cobros", text: "Lo que falta pagar del turno se cobra en el consultorio." },
    ],
    faqs: [
      {
        id: "turnero-sin-cuenta",
        q: "¿El paciente tiene que crear una cuenta?",
        a: "No. Reserva con sus datos y un celular o un mail. Si después quiere ver todos sus turnos juntos, puede crear su cuenta.",
      },
      {
        id: "turnero-que-ofrece",
        q: "¿Qué horarios se ofrecen?",
        a: "Los que tenés abiertos en la agenda de cada profesional, descontando los turnos ya dados y los bloqueos.",
      },
      {
        id: "turnero-sena",
        q: "¿Puedo pedir una seña?",
        // claim-ok: lib/mp-connect-types.ts:14
        a: "Sí. Conectás la cuenta de Mercado Pago de tu consultorio y elegís si la seña es opcional u obligatoria para reservar.",
        when: "onlinePayments",
      },
      {
        id: "turnero-link",
        q: "¿Dónde pongo el link?",
        a: "Donde tus pacientes te buscan: en tus redes, en la firma de tus mails o en el sitio web de tu consultorio.",
        unless: "onlinePayments",
      },
    ],
  },

  /**
   * Evidencia: una ficha por consulta con tipo, autor y fecha (`CLINICAL_NOTE_KIND_LABEL`, lib/clinical-notes-types.ts:30);
   * «Solo yo» / «Compartida con…» (components/fichas/ficha-visibility-logic.ts:16); se escribe desde el turno o el perfil
   * (`HC_HOME_COPY.emptyHint`, components/fichas/fichas-copy.ts:30); enmienda pasado el plazo (`editWindowAfterHint`, :59);
   * PDF o Word por ficha e historia completa (:157, :19, :23; el Word es `lib/hc-docx-internal.ts`), importar fichas
   * de Word; compartir con el
   * paciente → «Documentos» del portal, en PDF (`SHARE_FICHA_COPY.body`, :185); el portal nunca muestra la historia
   * clínica (lib/portal-nav.ts:16); la secretaría no la ve (lib/visibility.ts).
   */
  "historia-clinica": {
    slug: "historia-clinica",
    headline: ["Una ficha", "por consulta,", "de quien la escribe"],
    lead: "La historia clínica de cada paciente, con sus fichas y sus archivos. La ve quien atiende; la secretaría, no.",
    about: [
      `La historia clínica digital de ${BRAND_NAME} está pensada para el ritmo de un consultorio: escribís la ficha al terminar la consulta, desde el turno o desde el perfil del paciente, y queda con su fecha y tu nombre como autor. No es un formulario interminable: es el texto de la consulta, con formato si lo necesitás.`,
      "Como historia clínica electrónica para consultorio, cuida lo que importa: cada ficha es de quien la escribe y se comparte con un colega solo si vos querés. Pasado el plazo de edición, una corrección se guarda como enmienda debajo del original, que no se toca. Así las fichas de pacientes online se pueden leer años después sabiendo qué se escribió y cuándo.",
    ],
    points: [
      { text: "Escribís la ficha desde el turno en la agenda o desde el perfil del paciente." },
      { text: "Cada ficha se descarga en PDF o en Word, y la historia clínica completa también." },
      { text: "Importás las fichas que ya tenías escritas en Word." },
      { text: "Los estudios y archivos del paciente quedan guardados junto a su historia." },
    ],
    hero: "ficha",
    card: { text: "Cada consulta en su ficha, con autor, fecha y con quién se comparte.", scene: "ficha" },
    blocks: [
      {
        title: "Cada ficha lleva su autor",
        text: "Desde la primera consulta hasta el alta, cada ficha queda con su fecha, su autor y quién la ve: «Solo yo» o compartida con un colega.",
        // [GA WEB-PUL 6] La ficha ya es la escena del hero: acá va la sesión, lo que el profesional anota en cada consulta.
        scene: "sesion",
      },
      {
        title: "Compartís con el paciente lo que elijas",
        text: "Una ficha compartida le queda al paciente en su portal, en «Documentos», como PDF. El resto de la historia clínica no se muestra.",
        scene: "portal",
      },
    ],
    plans: [
      {
        // Núcleo: la historia clínica viene con Pacientes en las dos verticales y en todos los planes.
        module: "pacientes",
        title: "Historia clínica",
        text: "Fichas y archivos de cada paciente, en cualquier tipo de consultorio.",
      },
      {
        module: "pacientes",
        title: "Exportar y compartir",
        text: "El PDF de cada ficha, y lo que elijas compartir en el portal.",
      },
      {
        module: null,
        title: "Permisos por rol",
        text: "La secretaría ve los datos de contacto y los turnos, no las fichas.",
      },
    ],
    related: [
      { slug: "portal-del-paciente", text: "Lo que compartís le aparece al paciente en «Documentos»." },
      { slug: "agenda", text: "Abrís la ficha desde el turno que estás atendiendo." },
      { slug: "planes-y-ejercicios", text: "El plan de tratamiento se arma sobre el mismo paciente." },
    ],
    faqs: [
      {
        id: "hc-quien-la-ve",
        q: "¿Quién puede ver la historia clínica?",
        a: "Quien escribe cada ficha y los profesionales con los que decide compartirla. La secretaría ve los datos de contacto y los turnos, no las fichas.",
      },
      {
        id: "hc-corregir",
        q: "¿Puedo corregir una ficha ya guardada?",
        a: "Sí. Durante el plazo de edición la modificás directamente; después, la corrección se agrega como enmienda debajo de la ficha original.",
      },
      {
        id: "hc-descargar",
        q: "¿Puedo descargar la historia clínica?",
        a: "Sí. Cada ficha se descarga en PDF o en Word, y la historia clínica completa del paciente también.",
      },
    ],
  },

  /**
   * Evidencia: solo vertical Kinesiología (`KINE_ALL`, lib/tenant-modules.ts); plantillas, favoritos y catálogo global
   * desde Consultorio (`KINE_CONSULTORIO_UP`); cada sesión del plan es un turno y el chip cuenta «3/10» (AGENTS §5,
   * lib/plan-display.ts); autorización de la obra social con sus sesiones (`ProgramAuthorization`,
   * prisma/schema.prisma:2214); hasta 10 fotos y video por ejercicio, link público y portal (ADR-051,
   * .docs/ARCHITECTURE.md §F1); Terapia Manual y Seguimiento en el nav (lib/nav.ts:114, :132); el paciente ve «Tu
   * tratamiento» y sus ejercicios (lib/portal-paths.ts:199, :217).
   */
  "planes-y-ejercicios": {
    slug: "planes-y-ejercicios",
    headline: ["El tratamiento,", "sesión por sesión"],
    lead: "Armás el plan con sus sesiones, lo atás a los turnos y le compartís al paciente los ejercicios para hacer en casa. Para consultorios de kinesiología y osteopatía.",
    about: [
      "Los planes de tratamiento de kinesiología suelen llevarse en una planilla aparte: cuántas sesiones autorizó la obra social, cuántas van, cuánto falta. Acá el plan está unido a la agenda: cada sesión es un turno, y el avance se cuenta solo a medida que atendés.",
      "La biblioteca de ejercicios de kinesiología es tuya: cargás cada ejercicio con sus fotos o un video, armás la rutina de ejercicios para pacientes y se la compartís por un link o en su portal. El seguimiento de sesiones del tratamiento queda a la vista de quien atiende, con las maniobras de terapia manual que hiciste en cada una.",
    ],
    points: [
      { text: "El plan lleva la cuenta de las sesiones: cuántas son y por cuál va." },
      { text: "La autorización de la obra social queda cargada en el plan, con las sesiones que cubre." },
      { text: "Cada ejercicio admite hasta diez fotos y un video de YouTube, con tus indicaciones." }, // claim-ok: lib/exercise-images-types.ts:24
      { text: "Compartir ejercicios con el paciente es mandarle un link: lo abre en su celular." },
    ],
    hero: "plan",
    card: { text: "Planes con sus sesiones y ejercicios con fotos para el paciente.", scene: "plan" },
    blocks: [
      {
        title: "Un plan con sus sesiones",
        text: "Definís cuántas sesiones son y de qué servicio, y los turnos quedan atados al plan. En la agenda, cada turno muestra por qué sesión va.",
        // El plan ya es la escena del hero: acá va la agenda, que es donde se ven las sesiones como turnos.
        scene: "semana",
      },
      {
        title: "Ejercicios con fotos, para compartir",
        text: "Armás tu biblioteca una vez y la reusás con cada paciente. Lo que le compartís le llega por un link o le queda en su portal.",
        scene: "ejercicios",
      },
      {
        title: "Terapia manual en cada sesión",
        text: "Tu catálogo de maniobras, para registrar qué hiciste en cada sesión sin escribirlo de nuevo.",
        scene: "sesion",
      },
    ],
    plans: [
      {
        module: "planes",
        title: "Planes y sesiones",
        text: "Planes de tratamiento, seguimiento de sesiones y terapia manual.",
      },
      {
        module: "ejercicios",
        title: "Ejercicios propios",
        text: "Tu biblioteca, con fotos y video, para compartir con el paciente.",
      },
      {
        module: "plantillas",
        title: "Plantillas y catálogo",
        text: "Plantillas para armar un plan más rápido, tus favoritos y el catálogo de ejercicios que ya viene cargado.",
      },
    ],
    related: [
      { slug: "agenda", text: "Cada sesión del plan es un turno en la agenda." },
      { slug: "portal-del-paciente", text: "El paciente ve su tratamiento y sus ejercicios desde el celular." },
      { slug: "historia-clinica", text: "La ficha de cada sesión queda en la historia del paciente." },
    ],
    faqs: [
      {
        id: "planes-tipo-consultorio",
        q: "¿Los planes están en todos los consultorios?",
        a: `Están en los consultorios de ${lower(VERTICAL_LABEL.KINESIOLOGY)}, en todos los planes. Un consultorio de ${lower(VERTICAL_LABEL.GENERAL)} no los ve.`,
      },
      {
        id: "planes-ejercicios-paciente",
        q: "¿Cómo ve el paciente sus ejercicios?",
        a: "Por el link que le compartís, que abre en el navegador de su celular, o desde su portal.",
      },
      {
        id: "planes-obra-social",
        q: "¿Puedo registrar la autorización de la obra social?",
        a: "Sí. La autorización queda cargada en el plan, con su vigencia y las sesiones que cubre.",
      },
    ],
  },

  /**
   * Evidencia: el importe sale de la escalera de copago: cobertura → profesional → servicio (lib/copago.ts:10); medios
   * de pago (`PAYMENT_METHOD_LABEL`, lib/payment-method.ts:20); «Por cobrar» del turno ocurrido y sin pagar
   * (lib/copago-owed.ts); «A cargo de la OS» y lo que la obra social pagó (`insurerPaidCents`, BC3 C-4B); cargo por
   * ausencia o cancelación tarde, con pregunta antes de cobrarlo (`promptTitle`, lib/booking-fees-types.ts:250);
   * bloque «Por cobrar y obras sociales» de Reportes (lib/reports/report-types.ts:142); cobros online a la cuenta del
   * consultorio (lib/mp-connect-types.ts:14).
   */
  cobros: {
    slug: "cobros",
    headline: ["El cobro de", "cada turno,", "con su cobertura"],
    lead: "Cobrás el copago en el momento, registrás lo que paga la obra social y ves quién quedó debiendo. Cada cobro queda en su turno, con su medio de pago.",
    about: [
      "El cobro de copagos y obras sociales es lo que más cuesta llevar al día en un consultorio. Acá el importe ya viene calculado según la cobertura del paciente, el profesional y el servicio, y vos solo confirmás con qué medio te pagaron.",
      "La gestión de obras sociales para consultorio incluye la lista de coberturas con su copago, lo que queda a cargo de cada obra social y lo que ya te pagó. Y para el control de pagos de pacientes, un turno atendido que no se cobró queda marcado «Por cobrar» hasta que lo registres.",
    ],
    points: [
      { text: "El copago sale de la cobertura del paciente; si no tiene, del precio del profesional o del servicio." },
      { text: "Lo que queda a cargo de la obra social se anota aparte, junto con lo que ya te pagó." },
      { text: "El cobro de turnos en el consultorio se registra en el momento, desde la agenda o desde la sala." },
      { text: "Para cobrar las ausencias de los pacientes cargás tu regla una vez: ante una falta o una cancelación tarde, el cargo queda propuesto." },
    ],
    hero: "cobro",
    card: { text: "El copago y la obra social de cada turno, con su medio de pago.", scene: "cobro" },
    blocks: [
      {
        title: "Cobrás desde el turno",
        text: `Elegís el medio (${PAY_METHODS}) y el turno queda pagado. No hay una pantalla aparte para cargar la plata.`,
        // [GA WEB-PUL 6] El cobro ya es la escena del hero: acá va la agenda, que es donde está el turno que se cobra.
        scene: "agenda",
      },
      {
        title: "Señas y pagos online",
        // claim-ok: lib/mp-connect-types.ts:14
        text: "Desde el turnero, el paciente paga la seña o el turno completo con Mercado Pago, a la cuenta de tu consultorio. Al cobrar el resto, la seña ya está descontada.",
        scene: "cobros-online",
        when: "onlinePayments",
      },
      {
        title: "Y al final del día, la caja",
        text: "Todo lo cobrado suma a la caja del día, separado por profesional. No hay que pasar nada en limpio.",
        scene: "caja-corta",
      },
    ],
    plans: [
      { module: "facturacion", title: "Cobros en el turno", text: "El copago de cada turno, con su medio de pago." },
      {
        module: "obrasSociales",
        title: "Obras sociales",
        text: "Coberturas con su copago y lo que queda a cargo de cada obra social.",
      },
      {
        module: "facturacion",
        title: "Cargos por ausencia",
        text: "Tu regla para las faltas y las cancelaciones tarde.",
      },
    ],
    related: [
      { slug: "caja", text: "Lo cobrado en el día, por medio de pago y por profesional." },
      { slug: "reportes", text: "Lo que entró y lo que falta cobrar, mes a mes." },
      { slug: "turnos-online", text: "El turno que entra por el turnero se cobra igual que cualquier otro." },
    ],
    faqs: [
      {
        id: "cobros-medios",
        q: "¿Qué medios de pago puedo registrar?",
        a: `${PAY_METHODS.charAt(0).toUpperCase()}${PAY_METHODS.slice(1)}. Cada cobro queda con su medio, y así aparece después en la caja.`,
      },
      {
        id: "cobros-obra-social",
        q: "¿Cómo llevo lo que paga la obra social?",
        a: "En cada turno marcás lo que queda a cargo de la obra social y, cuando te lo paga, lo registrás. En Reportes ves lo que sigue pendiente.",
      },
      {
        id: "cobros-ausencias",
        q: "¿Se puede cobrar una ausencia?",
        a: "Sí. Definís en Configuración cuánto se cobra por faltar o por cancelar tarde y, cuando pasa, el sistema te pregunta si querés cobrar el cargo.",
      },
    ],
  },

  /**
   * Evidencia: la caja se arma con los cobros (`CAJA_COPY.description`, components/caja/caja-view.tsx:35); Día y Mes,
   * «Por medio de pago», columnas «Destina / Recibe / Neto» y «Reparto vigente» (caja-view.tsx:33-50,
   * `CAJA_SCENE_COPY`); el reparto es un porcentaje entre profesionales (ADR-033); la obra social no tiene medio de pago
   * (`methodsHint`, :47); qué ve cada rol (`description.desk / own / tenant`, :36-38).
   */
  caja: {
    slug: "caja",
    headline: ["La caja del día,", "sin planilla aparte"],
    lead: "Cuánto entró hoy, con qué medio y cuánto le corresponde a cada profesional. Se arma sola con los cobros que registraste.",
    about: [
      "La caja diaria del consultorio no se carga: se arma con cada cobro registrado en un turno. Al terminar el día ves el total, separado por medio de pago y por profesional, sin sumar a mano.",
      "Si en tu consultorio se comparte lo cobrado, el reparto de lo cobrado entre profesionales se define como un porcentaje y la caja muestra cuánto destina y cuánto recibe cada uno. Ese control de caja por profesional también se mira por mes, que es lo que hace falta para el cierre de caja del consultorio.",
    ],
    points: [
      { text: "Dos vistas: el día y el mes." },
      { text: "Cada profesional ve lo que cobró y lo que recibe; el titular, la caja completa." },
      { text: "Lo que paga la obra social se informa aparte: no tiene medio de pago." },
    ],
    hero: "caja",
    card: { text: "Lo cobrado en el día y el reparto entre profesionales.", scene: "caja-corta" },
    blocks: [
      {
        title: "Cada cobro suma solo",
        text: "Registrás el cobro en el turno y ya está en la caja, con su medio de pago y a nombre de quien atendió.",
        scene: "cobro",
      },
      {
        title: "El reparto, calculado",
        text: "Cargás una vez qué porcentaje destina cada profesional y a quién. La caja calcula todos los días cuánto le toca a cada uno.",
        scene: "caja-corta",
      },
    ],
    plans: [
      { module: "facturacion", title: "Caja del día", text: "El total del día, por medio de pago y por profesional." },
      {
        module: "facturacion",
        title: "Reparto",
        text: "Sirve desde que atienden dos profesionales: definís el porcentaje y la caja lo aplica.",
      },
      { module: "facturacion", title: "Vista por mes", text: "El mismo detalle, acumulado en el mes." },
    ],
    related: [
      { slug: "cobros", text: "De cada cobro registrado en un turno sale la caja." },
      { slug: "reportes", text: "Los ingresos de la caja, comparados período a período." },
      { slug: "agenda", text: "El turno atendido es el que se cobra y entra en la caja." },
    ],
    faqs: [
      {
        id: "caja-carga",
        q: "¿Tengo que cargar la caja a mano?",
        a: "No. Se arma con los cobros que registrás en cada turno.",
      },
      {
        id: "caja-reparto",
        q: "¿Cómo se define el reparto?",
        a: "Indicás qué porcentaje de lo que cobra un profesional se destina a otro. Desde ahí la caja lo calcula sola.",
      },
      {
        id: "caja-quien-la-ve",
        q: "¿Quién ve la caja?",
        a: "El titular ve la del consultorio. Cada profesional ve lo que cobró y lo que recibe de otros, y la secretaría, lo cobrado en el día.",
      },
    ],
  },

  /**
   * Evidencia: en todos los planes y verticales (`ALL_PLANS`, lib/tenant-modules.ts); cuatro bloques
   * (`REPORT_BLOCK_TITLES`, lib/reports/report-types.ts:138); períodos Mes / Trimestre / Año / Rango
   * (`REPORT_KIND_LABELS`, components/reportes/report-view-logic.ts:57); filtro por profesional y «Todo el equipo»
   * (:43-44); «Descargar Excel» con una hoja por bloque (:37-38); roles que ven cantidades y no montos (:54); el
   * profesional ve lo suyo y el consultorio sin montos de colegas (:39-42); la lista de pacientes se exporta en CSV
   * (components/patients/bulk-select.tsx:280).
   */
  reportes: {
    slug: "reportes",
    headline: ["Cómo viene", "tu consultorio,", "mes a mes"],
    lead: "Ingresos, turnos, pacientes y lo que falta cobrar, por período y por profesional. Con descarga a Excel.",
    about: [
      "Los reportes para consultorio salen de lo que ya cargaste trabajando: turnos, cobros y pacientes. No hay que preparar nada. Elegís el período (un mes, un trimestre, un año o un rango de fechas) y ves cuánto entró, cómo vinieron los turnos y qué quedó pendiente.",
      `Son cuatro bloques: ${REPORT_BLOCKS.slice(0, -1).join(", ")} y ${REPORT_BLOCKS[REPORT_BLOCKS.length - 1]}. Sirven como estadísticas de turnos y pacientes y como reporte de ingresos del consultorio, y todo se descarga en un solo archivo de Excel.`,
    ],
    points: [
      { text: "Períodos: mes, trimestre, año o un rango de fechas." },
      { text: "Mirás todo el equipo o filtrás por profesional." },
      { text: "Cada rol ve lo que le corresponde: quien no maneja plata ve cantidades, no montos." },
      { text: "La descarga a Excel trae una hoja por bloque, con el período y los filtros que estás viendo." },
    ],
    hero: "reportes",
    card: { text: "Ingresos, turnos y pacientes del período, con descarga a Excel.", scene: "reportes" },
    blocks: [
      {
        title: "Los ingresos, mes a mes",
        text: "El total del período y cómo se reparte en el tiempo, para ver de un vistazo si el mes viene parecido al anterior.",
        scene: "reportes",
      },
      {
        title: "Sale de lo que ya cargaste",
        text: "Cada turno y cada cobro que registrás en el día es el dato del reporte. No hay una carga aparte para tener los números.",
        scene: "caja-corta",
      },
    ],
    plans: [
      { module: "reportes", title: "Reportes", text: "Los cuatro bloques, con sus períodos y filtros." },
      { module: "reportes", title: "Descarga a Excel", text: "Un archivo con una hoja por bloque." },
      { module: "reportes", title: "Vista del profesional", text: "Sus números, y un resumen del consultorio sin montos de colegas." },
    ],
    related: [
      { slug: "caja", text: "El detalle del día detrás de los ingresos del mes." },
      { slug: "cobros", text: "Lo pendiente de cada paciente y de cada obra social." },
      { slug: "agenda", text: "Los turnos dados, atendidos y ausentes salen de la agenda." },
    ],
    faqs: [
      {
        id: "reportes-excel",
        q: "¿Puedo llevarme los datos?",
        a: "Sí. «Descargar Excel» arma un archivo con una hoja por bloque, con el período y los filtros que estás viendo.",
      },
      {
        id: "reportes-quien-los-ve",
        q: "¿Quién ve los reportes?",
        a: "El titular ve todo el consultorio. Cada profesional ve sus números y un resumen general, sin montos ni datos de sus colegas.",
      },
      {
        id: "reportes-exportar-pacientes",
        q: "¿Puedo exportar pacientes a Excel?",
        a: "Sí. Desde Pacientes exportás la lista en un archivo CSV, que se abre con Excel.",
      },
    ],
  },

  /**
   * Evidencia: Inicio con «Tu próximo turno», «Cambiar día y horario», «Mis turnos», «Sacar turno», «Pagos»
   * (`HOME_COPY`, components/portal/clinic/clinic-copy.ts:7; `SELF_SERVICE_COPY`, lib/portal-self-service-copy.ts:37);
   * anticipación mínima para cancelar y reprogramar, apagada por defecto (prisma/schema.prisma:125-135); fuera de plazo,
   * «Escribile al consultorio» (lib/portal-self-service-copy.ts:34); secciones por módulo: documentos siempre, plan y
   * ejercicios con Planes (lib/portal-nav.ts:44); varios consultorios en una cuenta (`hubClinics`, lib/portal-paths.ts:47);
   * se instala con la marca del consultorio (`clinicManifest`, lib/portal-paths.ts:251, ADR-045); gestión sin cuenta por
   * el link del mail (components/booking/manage/manage-copy.ts); pagos online (lib/portal-paths.ts:227).
   */
  "portal-del-paciente": {
    slug: "portal-del-paciente",
    headline: ["Tu paciente", "gestiona solo", "sus turnos"],
    lead: "Ve sus turnos, los cambia o los cancela según tus reglas y encuentra los documentos y ejercicios que le compartís. Desde el celular.",
    about: [
      "El portal del paciente es la parte del sistema que usa quien se atiende con vos. Entra con su cuenta, encuentra su próximo turno y, si lo habilitaste, puede cambiarlo de día o cancelarlo sin escribirte. Que el paciente vea y cancele sus turnos por su cuenta le saca llamados a la secretaría.",
      "Las reglas las ponés vos: con cuánta anticipación se puede reprogramar turnos online o cancelarlos. Además del turno, el portal le da acceso del paciente a sus documentos (las fichas que decidiste compartirle, en PDF) y, en kinesiología y osteopatía, a su tratamiento y a los ejercicios para el paciente en el celular.",
    ],
    points: [
      { text: "Vos definís la anticipación mínima para cancelar y para cambiar un turno." },
      { text: "En «Documentos» ve solo lo que le compartiste; la historia clínica no se muestra." },
      { text: "Un mismo paciente puede tener varios consultorios en su cuenta." },
      { text: "Se puede instalar en el celular, con el nombre y el logo de tu consultorio." },
      // claim-ok: lib/portal-paths.ts:227
      { text: "Si cobrás online, el paciente paga con Mercado Pago desde el portal.", when: "onlinePayments" },
    ],
    hero: "portal",
    card: { text: "El paciente ve sus turnos, los cambia y encuentra lo que le compartís.", scene: "portal" },
    blocks: [
      {
        title: "Su próximo turno, primero",
        text: "Al entrar ve cuándo es su próximo turno y con quién, con los accesos para cambiarlo, ver los demás y sacar otro.",
        scene: "portal",
      },
      {
        title: "También sin cuenta",
        text: "Quien reservó sin registrarse gestiona su turno desde el link del mail. Si después crea su cuenta, ve todos sus turnos juntos.",
        scene: "mail",
      },
      {
        title: "Vuelve a reservar cuando quiere",
        text: "Desde el portal saca otro turno con los horarios libres de su profesional, a cualquier hora y sin pasar por el teléfono.",
        scene: "turnero",
      },
    ],
    plans: [
      { module: null, title: "Portal del paciente", text: "Sus turnos, sus documentos y sus datos." },
      { module: "turneroPublico", title: "Reservar desde el portal", text: "Saca otro turno si tenés el turnero prendido." },
      { module: "planes", title: "Tratamiento y ejercicios", text: "El plan en curso y los ejercicios que le compartiste." },
    ],
    related: [
      { slug: "turnos-online", text: "El mismo turnero, con los datos del paciente ya cargados." },
      { slug: "historia-clinica", text: "De ahí salen las fichas que elegís compartirle." },
      { slug: "planes-y-ejercicios", text: "El tratamiento y los ejercicios que ve en su celular." },
    ],
    faqs: [
      {
        id: "portal-como-entra",
        q: "¿Cómo entra el paciente?",
        a: "Con su mail. Lo podés invitar vos, o crea su cuenta después de reservar un turno.",
      },
      {
        id: "portal-historia-clinica",
        q: "¿El paciente ve su historia clínica?",
        a: "No. Ve solo los documentos que vos decidís compartirle.",
      },
      {
        id: "portal-cancelar-tarde",
        q: "¿Puede cancelar a último momento?",
        a: "Depende de la regla que pongas. Fuera del plazo, el portal le indica que se comunique con el consultorio.",
      },
    ],
  },
};

// ─── Vistas ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ModuloView = Omit<Modulo, "points" | "blocks" | "plans" | "faqs"> & {
  /** Rótulo corto del registro de rutas («Agenda», «Turnos online»…): menú, migas e índice. */
  name: string;
  path: MarketingPath;
  /** El módulo entero es de una sola vertical (planes y ejercicios). */
  kineOnly: boolean;
  points: readonly string[];
  blocks: readonly Omit<ModuloBlock, "when" | "unless">[];
  plans: readonly { title: string; text: string; scope: PlanScope }[];
  faqs: readonly { id: string; q: string; a: string }[];
};

/** Contenido crudo, con las piezas de todos los flags (para los tests y para quien necesite recorrerlo entero). */
export function moduloContent(slug: ModuleSlug): Modulo {
  return MODULOS[slug];
}

/** Lo que la página rinde: el contenido del módulo con los flags del deploy aplicados y el alcance por plan resuelto. */
export function moduloView(slug: ModuleSlug, flags: FeatureFlags = NO_FEATURE_FLAGS): ModuloView {
  const m = MODULOS[slug];
  const route = marketingRoute(modulePath(slug));
  return {
    ...m,
    name: route.label,
    path: route.path,
    kineOnly: route.vertical === KINE,
    points: m.points.filter((p) => passes(p, flags)).map((p) => p.text),
    blocks: m.blocks.filter((b) => passes(b, flags)).map(({ when: _w, unless: _u, ...b }) => b),
    plans: m.plans.filter((p) => passes(p, flags)).map((p) => ({ title: p.title, text: p.text, scope: planScope(p.module) })),
    faqs: m.faqs.filter((q) => passes(q, flags)).map(({ id, q, a }) => ({ id, q, a })),
  };
}

/** Los ocho, en el orden del menú. */
export function moduloViews(flags: FeatureFlags = NO_FEATURE_FLAGS): ModuloView[] {
  return MODULE_SLUGS.map((slug) => moduloView(slug, flags));
}

// ─── Índice de `/funcionalidades` ────────────────────────────────────────────────────────────────────────────────────

export const FEATURES_INDEX_COPY = {
  kicker: "Funcionalidades",
  /** Renglones del titular; el segundo es la marca. */
  headline: ["Todo lo que hace", BRAND_NAME],
  lead: "Las funciones trabajan sobre los mismos datos: un turno es el mismo en la agenda, en el cobro, en la caja y en el reporte.",
  modulesKicker: "Los módulos",
  modulesTitle: ["Ocho partes,", "un solo sistema"],
  modulesLead: "Cada módulo tiene su página, con lo que hace y en qué plan viene.",
  groupsKicker: "Función por función",
  groupsTitle: ["El detalle,", "tema por tema"],
  moduleLink: (name: string) => `Ver ${name}`,
} as const;

export type FeatureRow = Gate & {
  name: string;
  text: string;
  /** A dónde lleva la fila; `null` = la función no tiene página propia todavía (fila sin link). */
  href: MarketingPath | null;
  /** Módulo que decide el distintivo de plan (`planScope`); sin él, no lleva distintivo. */
  module?: TenantModule;
};

export type FeatureGroup = {
  id: string;
  title: string;
  sub: string;
  /** El grupo entero es de una vertical: distintivo y link a su página. */
  kineOnly?: boolean;
  rows: readonly FeatureRow[];
};

const M = (slug: ModuleSlug) => modulePath(slug);

/**
 * El índice por grupos del diseño (`funcionalidades()` de `_fuente/paginas.mjs`), con cada fila enlazada a la página que
 * la cuenta. Textos cortos y propios del índice (no son la descripción del módulo).
 * Evidencia de lo que no cubre un módulo de arriba: importar desde CSV o Excel con revisión y «Deshacer importación»
 * (lib/patient-import/copy.ts:28, :333); sitio del consultorio en `/<slug>` (`Tenant.siteEnabled`,
 * prisma/schema.prisma:122, ADR-036); verificación en dos pasos de las cuentas del consultorio
 * (app/cuenta/seguridad/page.tsx); roles (lib/role-label.ts); archivar y restaurar (ADR-050).
 */
export const FEATURE_GROUPS: readonly FeatureGroup[] = [
  {
    id: "turnos",
    title: "Turnos y agenda",
    sub: "Desde que el paciente reserva hasta que pasa al consultorio.",
    rows: [
      { name: "Agenda", text: "Día, semana, mes y lista, con varios profesionales lado a lado.", href: M("agenda") },
      {
        name: "Turnero online",
        text: "Tu link para que los pacientes reserven solos, con o sin seña.",
        href: M("turnos-online"),
        when: "onlinePayments",
      },
      {
        name: "Turnero online",
        text: "Tu link para que los pacientes reserven solos.",
        href: M("turnos-online"),
        unless: "onlinePayments",
      },
      {
        name: "Salas",
        text: "Organizá los turnos por consultorio físico, para que nadie se pise.",
        href: M("agenda"),
        module: "salas",
      },
      {
        name: "Sala de espera y pantalla de TV",
        // claim-ok: components/tv/tv-screen.tsx:70
        text: "Recepción marca la llegada, el profesional llama y el televisor muestra a quién le toca.",
        href: M("agenda"),
        module: "salaEspera",
        when: "tvDisplay",
      },
      {
        name: "Sala de espera",
        text: "Recepción marca la llegada y el profesional llama al paciente desde el consultorio.",
        href: M("agenda"),
        module: "salaEspera",
        unless: "tvDisplay",
      },
    ],
  },
  {
    id: "pacientes",
    title: "Pacientes e historia clínica",
    sub: "Los datos del paciente y lo que escribe quien lo atiende.",
    rows: [
      { name: "Pacientes", text: "Datos de contacto, obra social y archivos de cada paciente.", href: M("historia-clinica") },
      {
        name: "Historia clínica y fichas",
        text: "Una ficha por consulta, de quien la escribe. Se comparte a elección y se exporta en PDF o Word.",
        href: M("historia-clinica"),
      },
      {
        name: "Portal del paciente",
        text: "Tus pacientes ven sus turnos, los cambian y acceden a lo que les compartís.",
        href: M("portal-del-paciente"),
      },
      {
        name: "Importar pacientes",
        text: "Traé tus pacientes desde Excel o CSV, con revisión previa y la opción de deshacer.",
        href: null,
      },
    ],
  },
  {
    id: "cobros",
    title: "Cobros y números",
    sub: "La plata del consultorio, del turno al cierre del mes.",
    rows: [
      { name: "Cobros y obras sociales", text: "El copago y la cobertura de cada turno, con su medio de pago.", href: M("cobros") },
      {
        name: "Cobros online",
        // claim-ok: lib/mp-connect-types.ts:14
        text: "Señas y pagos con Mercado Pago desde el turnero, a la cuenta de tu consultorio.",
        href: M("cobros"),
        when: "onlinePayments",
      },
      {
        name: "Cargos por ausencia",
        text: "Definís la regla y el sistema te propone el cargo cuando alguien falta o cancela tarde.",
        href: M("cobros"),
      },
      { name: "Caja y reparto", text: "La caja del día y cuánto le corresponde a cada profesional.", href: M("caja") },
      { name: "Reportes", text: "Ingresos, turnos y pacientes, exportables a Excel.", href: M("reportes") },
    ],
  },
  {
    id: "kine",
    title: VERTICAL_LABEL.KINESIOLOGY,
    sub: "Lo que suma este tipo de consultorio.",
    kineOnly: true,
    rows: [
      { name: "Planes de tratamiento", text: "Sesión por sesión, con los turnos atados al plan.", href: M("planes-y-ejercicios") },
      { name: "Ejercicios", text: "Tu biblioteca con fotos, para compartir con el paciente por link.", href: M("planes-y-ejercicios") },
      { name: "Terapia manual", text: "Tu catálogo de maniobras, para sumarlas a cada sesión.", href: M("planes-y-ejercicios") },
      {
        name: "Plantillas y catálogo",
        text: "Plantillas de plan, favoritos y el catálogo de ejercicios incluido.",
        href: M("planes-y-ejercicios"),
        module: "plantillas",
      },
    ],
  },
  {
    id: "internet",
    title: "Tu consultorio en internet",
    sub: "Para que te encuentren y reserven.",
    rows: [
      {
        name: "Sitio web",
        text: "La página de tu consultorio, con tus profesionales, tus servicios y el botón para sacar turno.",
        href: PRECIOS_PATH,
      },
      {
        name: "Avisos",
        text: "Mails al paciente con los datos de su turno y notificaciones al celular para vos.",
        href: M("turnos-online"),
      },
    ],
  },
  {
    id: "equipo",
    title: "Equipo y seguridad",
    sub: "Quién entra, qué ve y qué pasa con lo que se elimina.",
    rows: [
      { name: "Roles y permisos", text: "Titular, profesional, secretaría y administración: cada rol con lo suyo.", href: SEGURIDAD_PATH },
      { name: "Verificación en dos pasos", text: "Un código desde el celular, además de la contraseña.", href: SEGURIDAD_PATH },
      { name: "Archivados", text: "Lo que se elimina se archiva y se puede restaurar.", href: SEGURIDAD_PATH },
    ],
  },
];

export type FeatureGroupView = Omit<FeatureGroup, "rows"> & {
  rows: readonly { name: string; text: string; href: MarketingPath | null; badge: string | null }[];
};

/** Página de la vertical a la que enlaza el grupo de Kinesiología y osteopatía. */
export const KINE_SEGMENT_PATH = segmentPath("kinesiologia");

/** Los grupos con los flags aplicados y el distintivo de plan de cada fila (solo si no es de todos los planes). */
export function featureGroups(flags: FeatureFlags = NO_FEATURE_FLAGS): FeatureGroupView[] {
  return FEATURE_GROUPS.map((g) => ({
    ...g,
    rows: g.rows
      .filter((r) => passes(r, flags))
      .map((r) => {
        const scope = r.module ? planScope(r.module) : null;
        return { name: r.name, text: r.text, href: r.href, badge: scope && scope.tier !== "todos" ? TIER_LABEL[scope.tier] : null };
      }),
  }));
}

/** Cierre común de las dos páginas. Sin días de prueba hasta BIL (brief de la corrida 5). */
export const FEATURES_CLOSING_COPY = {
  headline: ["Tu consultorio,", "en un solo lugar"],
  lead: "Creá tu cuenta y empezá por la agenda.",
  pricing: "Ver precios",
} as const;

/** Rótulos fijos de la página de módulo. */
export const MODULE_PAGE_COPY = {
  crumbRoot: "Funcionalidades",
  aboutKicker: "Cómo funciona",
  plansKicker: "Planes",
  plansTitle: "¿Qué plan lo incluye?",
  relatedKicker: "Trabaja junto con",
  faqKicker: "Preguntas",
  pricing: "Ver precios",
} as const;

/** Título de «Trabaja junto con» y de «Preguntas», por módulo (texto corto, propio de cada página). */
export const MODULE_SECTION_TITLES: Record<ModuleSlug, { about: string; related: string; faq: string }> = {
  agenda: { about: "Una agenda para todo el equipo", related: "La agenda no está sola", faq: "Sobre la agenda" },
  "turnos-online": { about: "Reservas que entran solas", related: "El turnero no está solo", faq: "Sobre los turnos online" },
  "historia-clinica": { about: "Lo que escribís, bien guardado", related: "La historia clínica no está sola", faq: "Sobre la historia clínica" },
  "planes-y-ejercicios": { about: "El plan, unido a la agenda", related: "Los planes no están solos", faq: "Sobre planes y ejercicios" },
  cobros: { about: "La plata de cada turno, en orden", related: "Los cobros no están solos", faq: "Sobre los cobros" },
  caja: { about: "Una caja que se arma sola", related: "La caja no está sola", faq: "Sobre la caja" },
  reportes: { about: "Números sin carga extra", related: "Los reportes no están solos", faq: "Sobre los reportes" },
  "portal-del-paciente": { about: "Menos llamados, mismas reglas", related: "El portal no está solo", faq: "Sobre el portal" },
};
