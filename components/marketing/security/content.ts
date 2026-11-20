/**
 * [GA WEB-2 SEG · plan «GA» §5.2] Contenido de `/seguridad`: qué hace hoy el sistema para cuidar los datos del
 * consultorio y de sus pacientes.
 *
 * Regla única: **cada afirmación tiene que poder señalarse en el código o en los docs**. La fuente pública es la
 * Política de privacidad (`components/legal/privacidad-content.tsx`, secciones «Seguridad», «Acceso del equipo de
 * soporte», «Cuánto tiempo guardamos los datos», «Tus derechos», «Proveedores» y «Cambios»), y el detalle técnico,
 * `.docs/SECURITY.md` (al lado de cada bloque va su sección). Lo que NO va, a propósito:
 *   - certificaciones, siglas de normas o sellos: no hay ninguno;
 *   - el algoritmo o el «grado» del cifrado: lo que se puede afirmar es que la conexión va por HTTPS y que el cifrado
 *     de los datos guardados lo provee el proveedor de la base (los claims de la landing vieja, H-LAND);
 *   - detalles internos de cómo está armado el aislamiento, los límites de uso o los permisos de la base: no le sirven
 *     a quien lee y sí a quien busca por dónde entrar. Se dice QUÉ se garantiza, no cómo está configurado;
 *   - frecuencias o plazos que no estén escritos en la Política («copias periódicas», no «cada N horas»).
 * Los únicos números son los plazos que la Política ya publica (90 días para el export después de la baja, 15 días de
 * aviso de un cambio en los legales) y la ley que los pide.
 *
 * `[GA-WEB2-SEG6]` corre el guard de claims prohibidos sobre este archivo y `[GA-WEB2-SEG7]` cruza los proveedores con
 * los de la Política. Módulo puro: lo importan la página y los tests.
 */
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

export type SecurityItem = {
  title: string;
  text: string;
  /**
   * [GA-5-ZF M1] Solo se publica con ese flag del deploy prendido (como en `/funcionalidades`, HD-18): con los cobros
   * online apagados en prod, la página no habla de conectar la cuenta de Mercado Pago.
   */
  flag?: keyof SecurityFlags;
};

/** Flags del deploy que la página lee (los pasa `app/(marketing)/seguridad/page.tsx`, igual que `/funcionalidades`). */
export type SecurityFlags = {
  /** Cobros online del turnero con la cuenta de Mercado Pago del consultorio (`mpConnectMode() !== "off"`). */
  onlinePayments: boolean;
};

export const NO_SECURITY_FLAGS: SecurityFlags = Object.freeze({ onlinePayments: false });

export type SecurityGroup = {
  /** Ancla de la sección (`/seguridad#<id>`). */
  id: string;
  title: string;
  items: readonly SecurityItem[];
  /** El grupo de infraestructura cierra con la tabla de proveedores. */
  providers?: boolean;
};

export const SECURITY_HERO = {
  kicker: "Seguridad y datos",
  headline: ["Cómo cuidamos", "los datos de", "tu consultorio"],
  lead: "La información de salud es un dato sensible. Acá está lo que hacemos para cuidarla, sin siglas ni sellos: solo lo que el sistema hace hoy.",
} as const;

export const SECURITY_GROUPS: readonly SecurityGroup[] = [
  {
    // SECURITY.md §1.1 (matriz de acceso), §20 (2FA y verificación por paso) y §26 (cierre por inactividad, ADR-031).
    id: "acceso",
    title: "Quién entra y qué ve",
    items: [
      {
        title: "Verificación en dos pasos",
        text: "Cada persona del equipo puede sumar un segundo paso a su contraseña: un código de una aplicación del celular o enviado por email, con códigos de recuperación por si pierde el teléfono.",
      },
      {
        title: "Otra verificación antes de lo delicado",
        text: "Para cambiar permisos, transferir la titularidad, cambiar de plan o descargar el export completo, el sistema vuelve a pedir el código aunque la sesión ya esté abierta.",
      },
      {
        title: "Permisos por rol",
        text: "Titular, profesional, secretaría, administración y facturación. Cada rol ve y hace lo que le corresponde.",
      },
      {
        title: "La historia clínica la ve quien atiende",
        text: "Secretaría y administración manejan la agenda y los datos de contacto, sin entrar a la historia clínica.",
      },
      {
        title: "Cada ficha es de quien la escribe",
        text: "Un profesional ve sus fichas. Para que otro profesional del consultorio las vea, hay que compartirlas.",
      },
      {
        title: "La sesión no queda abierta",
        text: "Si no elegís mantenerla abierta en ese dispositivo, la sesión se cierra sola después de un rato sin uso.",
      },
    ],
  },
  {
    // SECURITY.md §9 (aislamiento), §31 (archivados), §20 y §32 (export) y la sección «Seguridad» de la Política.
    id: "datos",
    title: "Tus datos, separados y completos",
    items: [
      {
        title: "Cada consultorio, aislado",
        // INT-5 (corrida 5): el texto de la Política de privacidad (components/legal/privacidad-content.tsx:205), sin
        // «reglas de acceso por fila»: prod corre todavía con el rol que saltea RLS (AGENTS.md §4; lo cambia ENT-1). Cuando
        // prod cambie de rol, vuelve la mención a las reglas por fila.
        text: "Cada dato pertenece a un solo consultorio y cada consulta se hace dentro de él. Hay aislamiento por consultorio en la base de datos: un consultorio no puede ver los datos de otro.",
      },
      {
        title: "Nada se borra por error",
        text: "Lo que se elimina desde la aplicación se archiva y se puede restaurar desde Configuración.",
      },
      {
        title: "Te llevás tus datos",
        text: "El Titular exporta los datos del consultorio cuando quiera. Si te das de baja, tenés 90 días para descargar el export completo.",
      },
      {
        title: "Registro de auditoría",
        text: "Las acciones sensibles quedan registradas: quién hizo qué y cuándo.",
      },
    ],
  },
  {
    // Política «Tus derechos» y «Cuánto tiempo guardamos los datos»; SECURITY.md §35.1 (supresión a pedido).
    id: "pacientes",
    title: "Los derechos de tus pacientes",
    items: [
      {
        title: "Acceso, rectificación y supresión",
        text: "Un paciente puede pedir ver, corregir o suprimir sus datos (Ley 25.326). El consultorio es el responsable de esos datos y nosotros lo ayudamos a responder.",
      },
      {
        title: "Supresión a pedido",
        text: "Si un paciente pide que se suprima su cuenta del portal, primero confirma que la cuenta es suya. La supresión es real: no es un archivado.",
      },
      {
        title: "Conservación de la historia clínica",
        text: "Conservarla durante el plazo legal es una obligación de cada consultorio. Por eso no se borra con la cuenta del paciente y el export completo está siempre disponible.",
      },
    ],
  },
  {
    // Política «Seguridad» y «Proveedores y transferencias internacionales».
    id: "infraestructura",
    title: "Infraestructura",
    providers: true,
    items: [
      { title: "Conexión cifrada", text: "HTTPS en todo el sitio." },
      {
        title: "Datos guardados cifrados",
        text: "El cifrado de los datos guardados lo provee nuestro proveedor de base de datos.",
      },
      { title: "Contraseñas", text: "Se guardan cifradas, nunca en texto." },
      { title: "Copias de seguridad", text: "Se hacen de forma periódica." },
      {
        // claim-ok: lib/mp-connect/accounts-internal.ts:41
        title: "Credenciales de Mercado Pago",
        text: "Si conectás tu cuenta para cobrar, sus credenciales se guardan selladas, nunca en texto.",
        flag: "onlinePayments",
      },
    ],
  },
  {
    // Política «Acceso del equipo de soporte»; SECURITY.md §19.
    id: "soporte",
    title: "Cuando te damos soporte",
    items: [
      {
        title: "El acceso queda registrado",
        text: "Si para resolver un problema necesitamos entrar a la cuenta de tu consultorio, el acceso queda registrado, le avisamos por email al Titular y se puede ver después en Configuración.",
      },
      {
        title: "Nunca la historia clínica",
        text: "Durante ese acceso vemos datos administrativos y solo cambiamos configuración.",
      },
    ],
  },
  {
    // Política «Para qué los usamos» y «Cambios en esta política»; SECURITY.md §35.2 (legales por versión).
    id: "reglas",
    title: "Las reglas, por escrito",
    items: [
      {
        title: "Legales con versión y fecha",
        text: "Los Términos y la Política de privacidad llevan su versión y su fecha. Si cambia algo importante, avisamos por email con 15 días de anticipación y se vuelve a pedir la aceptación.",
      },
      {
        title: "Sin publicidad con tus datos",
        text: "No usamos los datos para publicidad ni los compartimos con anunciantes.",
      },
    ],
  },
];

export type SecurityProvider = { name: string; what: string; region: string };

/**
 * Proveedores que tratan datos por cuenta nuestra, con su región. Son los de la Política (`SUBPROCESSORS`), que es la
 * lista que manda: acá se repiten el nombre y la región, y `[GA-WEB2-SEG7]` falla si alguno deja de coincidir. No se
 * importa de allá porque ese módulo trae la página legal entera (con sus links de cliente) al grafo de esta página.
 * Queda afuera el proveedor de mensajería, que solo trata datos si el consultorio conecta su número: la Política lo
 * detalla.
 */
export const SECURITY_PROVIDERS: readonly SecurityProvider[] = [
  { name: "Supabase", what: "Base de datos, archivos e ingreso a la cuenta", region: "São Paulo" },
  { name: "Vercel", what: "Servidores donde corre la aplicación", region: "São Paulo" },
  { name: "Upstash", what: "Límites de uso y protección contra abusos", region: "São Paulo" },
  { name: "Resend", what: "Envío de emails", region: "EE. UU." },
  // claim-ok: lib/mp-connect/accounts-internal.ts:41 (subprocesador de los cobros online y de la suscripción, lib/saas-billing-mp.ts)
  { name: "Mercado Pago", what: "Cobros", region: "Argentina" },
  { name: "Sentry", what: "Registro de errores técnicos, sin contenido clínico", region: "EE. UU." },
];

export const SECURITY_PROVIDERS_TITLE = "Dónde están los datos";

/** El pie de la página: adónde ir por el detalle legal. */
export const SECURITY_LEGAL_LINKS = { privacy: PRIVACY_PATH, terms: TERMS_PATH } as const;

/** Los grupos que se publican con esos flags: un ítem con `flag` sale solo con su flag prendido. */
export function securityGroups(flags: SecurityFlags = NO_SECURITY_FLAGS): SecurityGroup[] {
  return SECURITY_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.flag || flags[i.flag]) })).filter(
    (g) => g.items.length > 0
  );
}

/** Todo lo que la página afirma con esos flags, como prosa (para los tests). */
export function securityParagraphs(flags: SecurityFlags = NO_SECURITY_FLAGS): string[] {
  return [SECURITY_HERO.lead, ...securityGroups(flags).flatMap((g) => g.items.map((i) => i.text))];
}
