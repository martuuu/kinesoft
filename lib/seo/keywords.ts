/**
 * [GA SEO-K · plan «GA» §5.7 y §2c] Intención de búsqueda de cada página del sitio de la marca.
 *
 * Es INSUMO para el copy, no copy: lo leen las sesiones de WEB-2 (Home, Precios, Funcionalidades, Seguridad y tipos) y
 * AYU para escribir títulos, H1, intro y preguntas de cada página. No se renderiza tal cual ni va a `<meta keywords>`
 * (Google la ignora). Foco (§2c): «app / sistema de turnos» para profesionales independientes, consultorios y
 * clínicas, con kinesiología y osteopatía como nichos.
 *
 * Reglas:
 *   • Una intención principal por página, y que no se repita entre dos páginas (canibalización: dos URLs peleando la
 *     misma búsqueda). Lo fija `[GA-SEO-K1]`.
 *   • 3 a 5 términos relacionados, en rioplatense y como los escribe quien busca. Con tildes: Google las normaliza
 *     igual y el copy las necesita.
 *   • Sin cifras, sin promesas («el mejor», «gratis para siempre», «en 5 minutos») y sin nombres de otras marcas (§5.7:
 *     las comparativas quedan afuera). Corre el guard de claims (`[GA-SEO-K5]`).
 *   • La marca, siempre por `BRAND_NAME` (guard `brand-literal`).
 *   • Vocabulario del producto: «Profesional» para la persona (guard `[CF4-PRO1]`) y «ficha» para el documento de la HC
 *     (guard `[FC-3h]`). La única excepción es la búsqueda real de la página de kinesiología («software para
 *     kinesiólogos», «agenda online para kinesiólogos»), en la allowlist de `cf4-profesional-label.test.ts` con su motivo.
 */
import { BRAND_NAME } from "@/lib/brand";
import { MARKETING_ROUTES, type MarketingPath } from "@/lib/marketing/routes";

export type SearchIntent = {
  /** La búsqueda principal que la página tiene que ganar. */
  primary: string;
  /** 3-5 variantes y búsquedas vecinas para el cuerpo, los subtítulos y las preguntas. */
  related: readonly string[];
  /** Qué quiere quien busca: informarse, comparar/decidir, o hacer algo (entrar, contratar). */
  intent: "informacional" | "comercial" | "transaccional" | "navegacional";
};

export const SEARCH_INTENTS: Readonly<Record<string, SearchIntent>> = {
  "/": {
    primary: "sistema de turnos para consultorio",
    related: [
      "software de gestión para consultorios",
      "agenda online para profesionales de la salud",
      "programa para consultorio con historia clínica",
      "app de turnos para profesionales",
    ],
    intent: "comercial",
  },
  "/funcionalidades": {
    primary: "funciones de un software para consultorio",
    related: [
      "agenda, turnos e historia clínica en un solo lugar",
      "gestión de pacientes y turnos",
      "sistema para consultorio con turnero online",
    ],
    intent: "comercial",
  },
  "/funcionalidades/agenda": {
    primary: "agenda online para consultorio",
    related: [
      "agenda de turnos por profesional",
      "agenda compartida con la secretaria",
      "sala de espera para consultorio",
      "agenda médica online",
    ],
    intent: "comercial",
  },
  "/funcionalidades/turnos-online": {
    primary: "sistema de turnos online",
    related: [
      "turnero online para consultorio",
      "reserva de turnos por internet",
      "link para que los pacientes saquen turno",
      "turnos online para consultorios de kinesiología",
    ],
    intent: "comercial",
  },
  "/funcionalidades/historia-clinica": {
    primary: "historia clínica digital",
    related: [
      "historia clínica electrónica para consultorio",
      "fichas de pacientes online",
      "ficha de cada sesión del paciente",
      "historia clínica de kinesiología",
    ],
    intent: "comercial",
  },
  "/funcionalidades/planes-y-ejercicios": {
    primary: "planes de tratamiento de kinesiología",
    related: [
      "rutina de ejercicios para pacientes",
      "biblioteca de ejercicios de kinesiología",
      "seguimiento de sesiones del tratamiento",
      "compartir ejercicios con el paciente",
    ],
    intent: "comercial",
  },
  "/funcionalidades/cobros": {
    primary: "cobro de copagos y obras sociales",
    related: [
      "gestión de obras sociales para consultorio",
      "cobro de turnos en el consultorio",
      "control de pagos de pacientes",
      "cobrar las ausencias de los pacientes",
    ],
    intent: "comercial",
  },
  "/funcionalidades/caja": {
    primary: "caja diaria del consultorio",
    related: [
      "reparto de lo cobrado entre profesionales",
      "control de caja por profesional",
      "cierre de caja del consultorio",
    ],
    intent: "comercial",
  },
  "/funcionalidades/reportes": {
    primary: "reportes para consultorio",
    related: [
      "estadísticas de turnos y pacientes",
      "reporte de ingresos del consultorio",
      "exportar pacientes a Excel",
    ],
    intent: "comercial",
  },
  "/funcionalidades/portal-del-paciente": {
    primary: "portal del paciente",
    related: [
      "que el paciente vea y cancele sus turnos",
      "reprogramar turnos online",
      "ejercicios para el paciente en el celular",
      "acceso del paciente a sus documentos",
    ],
    intent: "comercial",
  },
  "/para/profesionales-independientes": {
    primary: "sistema de turnos para profesionales independientes",
    related: [
      "agenda para profesional de la salud independiente",
      "agenda para atender por tu cuenta",
      "turnos online para un solo profesional",
      "organizar los turnos de mi consultorio",
    ],
    intent: "comercial",
  },
  "/para/consultorios": {
    primary: "software para consultorio con varios profesionales",
    related: [
      "agenda compartida con secretaria",
      "gestión de consultorio médico",
      "sistema de turnos para consultorio con equipo",
      "control de cobros por profesional",
    ],
    intent: "comercial",
  },
  "/para/clinicas": {
    primary: "software de gestión para clínicas",
    related: [
      "sistema de turnos para clínicas",
      "agenda para centro de salud",
      "sala de espera con llamado de pacientes",
      "gestión de salas y consultorios físicos",
    ],
    intent: "comercial",
  },
  "/para/kinesiologia": {
    primary: "software para kinesiólogos",
    related: [
      "agenda online para kinesiólogos",
      "sistema para centro de kinesiología",
      "programa de gestión para kinesiología",
      "turnos online para kinesiología",
    ],
    intent: "comercial",
  },
  "/para/osteopatia": {
    primary: "software para osteópatas",
    related: [
      "agenda para osteópatas",
      "turnos online para osteopatía",
      "historia clínica de osteopatía",
      "registro de sesiones de terapia manual",
    ],
    intent: "comercial",
  },
  "/precios": {
    primary: "precio de sistema de turnos para consultorio",
    related: [
      "cuánto cuesta un software para consultorio",
      "planes de software para consultorios",
      "sistema de turnos con prueba gratis",
      "abono mensual de software de gestión",
    ],
    intent: "transaccional",
  },
  "/seguridad": {
    primary: "seguridad de la historia clínica digital",
    related: [
      "protección de datos de pacientes",
      "quién ve la historia clínica",
      "permisos por rol en el consultorio",
      "ley de protección de datos personales en salud",
    ],
    intent: "informacional",
  },
  "/ayuda": {
    primary: `ayuda de ${BRAND_NAME}`,
    related: [
      "cómo configurar el turnero online",
      "cómo usar la agenda del consultorio",
      "manual para la secretaría",
      "preguntas frecuentes",
    ],
    intent: "navegacional",
  },
  "/consultorios": {
    primary: "consultorios con turnos online",
    related: [
      "sacar turno online de kinesiología",
      "consultorios de kinesiología con turnero",
      "buscar consultorio con turnero online",
    ],
    intent: "transaccional",
  },
  "/contacto": {
    primary: `contacto ${BRAND_NAME}`,
    related: ["consultas sobre los planes", "pedir el sitio web del consultorio", "ayuda con mi cuenta"],
    intent: "navegacional",
  },
  "/terminos": {
    primary: `términos y condiciones ${BRAND_NAME}`,
    related: ["condiciones de uso del sistema", "contrato del servicio", "baja del servicio"],
    intent: "navegacional",
  },
  "/privacidad": {
    primary: `política de privacidad ${BRAND_NAME}`,
    related: ["tratamiento de datos de salud", "derechos sobre mis datos", "supresión de datos personales"],
    intent: "navegacional",
  },
  "/condiciones": {
    primary: `condiciones de contratación ${BRAND_NAME}`,
    related: ["cómo cancelar la suscripción", "botón de arrepentimiento", "precio final de los planes", "prueba gratis"],
    intent: "navegacional",
  },
  "/login": {
    primary: `ingresar a ${BRAND_NAME}`,
    related: ["iniciar sesión", "entrar a mi agenda", "recuperar contraseña"],
    intent: "navegacional",
  },
  "/signup": {
    primary: "probar sistema de turnos gratis",
    related: ["crear cuenta de consultorio", "registrar mi consultorio", "empezar a dar turnos online"],
    intent: "transaccional",
  },
  "/onboarding": {
    primary: "configurar mi consultorio",
    related: ["cargar profesionales y servicios", "primeros pasos", "invitar a mi equipo"],
    intent: "navegacional",
  },
};

/** Intención de una ruta del registro (todas tienen: lo exige `[GA-SEO-K1]`). */
export function searchIntentFor(path: MarketingPath): SearchIntent {
  const k = SEARCH_INTENTS[path];
  if (!k) throw new Error(`[seo/keywords] ruta sin intención de búsqueda: ${path}`);
  return k;
}

/** Rutas registradas que no tienen intención cargada (debe ser `[]`). */
export function routesWithoutIntent(): string[] {
  return MARKETING_ROUTES.map((r) => r.path).filter((p) => !SEARCH_INTENTS[p]);
}
