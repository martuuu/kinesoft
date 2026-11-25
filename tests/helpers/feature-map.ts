/**
 * GA SET-1 (C-SET4.5, H-AYU-1): los DATOS del mapa de funciones por rol, fuera de `tests/unit/cf6d-feature-map.test.ts`
 * para que los importen ese test y el de la ayuda (AYU, diferida) sin copiar la tabla. Solo datos: perfiles, listas de
 * pestañas (Anexo A del diseño `wip-20/ga-set-design.md`), menús y `MAP`. Sin mocks ni símbolos de la app (los arma el
 * test, que mockea el entorno antes de importar).
 *
 * **Cambiar quién llega a qué obliga a editar `MAP` y a escribir el motivo en su `why`** (con la decisión o el ID de la
 * sesión). Lo editan solo las sesiones que cambian quién llega a qué (C-SET4.1): 1-A (pestañas), 2-M (menús) y 3-T
 * (`seguridad`).
 */
import type { ConfigTabKey } from "@/lib/path-hints";
import type { MemberAccess } from "@/lib/saas-plans-types";

export type Tab = ConfigTabKey;

export const m = (role: MemberAccess["role"], extra: Partial<MemberAccess> = {}): MemberAccess => ({
  role,
  clinical: false,
  grantSettings: false,
  grantBilling: false,
  ...extra,
});

export type Profile = { membership: MemberAccess | null; practitionerId: string | null; support?: true };

/** Los 7 del contrato (C-QF-GRD) + las delegaciones que cambian lo que se ve + el soporte (no es miembro). */
export const PROFILES = {
  "Titular que atiende": { membership: m("OWNER", { clinical: true }), practitionerId: "p_own" },
  "Titular que no atiende": { membership: m("OWNER"), practitionerId: null },
  "Co-titular": { membership: m("PRACTITIONER", { clinical: true, grantCoOwner: true }), practitionerId: "p_co" },
  Profesional: { membership: m("PRACTITIONER", { clinical: true }), practitionerId: "p_pro" },
  "Profesional con «Configuración»": { membership: m("PRACTITIONER", { clinical: true, grantSettings: true }), practitionerId: "p_cfg" },
  Secretaria: { membership: m("ASSISTANT"), practitionerId: null },
  "Secretaria con «Configuración»": { membership: m("ASSISTANT", { grantSettings: true }), practitionerId: null },
  Admin: { membership: m("ADMIN"), practitionerId: null },
  "Admin con «Configuración»": { membership: m("ADMIN", { grantSettings: true }), practitionerId: null },
  "Facturación": { membership: m("BILLING"), practitionerId: null },
  "Facturación con «Planes y pagos»": { membership: m("BILLING", { grantBilling: true }), practitionerId: null },
  Soporte: { membership: null, practitionerId: null, support: true },
} satisfies Record<string, Profile>;
export type Name = keyof typeof PROFILES;

export const CONTRACT_ROLES: readonly Name[] = [
  "Titular que atiende",
  "Titular que no atiende",
  "Co-titular",
  "Profesional",
  "Secretaria",
  "Admin",
  "Facturación",
];

// ─── Pestañas (Anexo A, literal; `seguridad` entró en SET-3, 3-T: todo miembro la tiene, nunca el soporte) ─────────

/** Mi cuenta de quien atiende (con ficha propia). */
/** GA WA2 (WA2-U-MINE): «Mi WhatsApp» = profesional propio, no soporte, `WHATSAPP_MODE` ≠ off (§B «Quién conecta»). */
export const CUENTA_ATIENDE: readonly Tab[] = ["mi-perfil", "seguridad", "avisos", "mi-agenda", "mercado-pago", "mi-whatsapp"];
/** Mi cuenta de quien opera la agenda de todos sin atender (D-SET-11: «Avisos» por la sala de espera). */
export const CUENTA_OPERA: readonly Tab[] = ["mi-perfil", "seguridad", "avisos"];
export const CUENTA_BASE: readonly Tab[] = ["mi-perfil", "seguridad"];

export const CONSULTORIO: readonly Tab[] = ["general", "sedes", "sitio-web", "directorio", "diagnosticos"];
export const AGENDA: readonly Tab[] = ["agenda", "servicios", "obras-sociales", "profesionales", "turnero", "whatsapp"];
export const COBROS: readonly Tab[] = ["politica", "cobros-online"];
export const EQUIPO: readonly Tab[] = ["usuarios", "acceso-hc"];
/** Lo del consultorio que ve quien tiene «Configuración» y lo delicado. */
export const DEL_CONSULTORIO: readonly Tab[] = [...CONSULTORIO, ...AGENDA, ...COBROS, ...EQUIPO];
export const AYUDA: readonly Tab[] = ["soporte", "accesos-soporte"];

/** «Todo apagado» (el entorno de prod de hoy): lo que cae, sin excepciones (C-SET4.2: «Avisos» ya no se cae a nadie). */
export const OFF_TABS: readonly Tab[] = ["cobros-online", "whatsapp", "directorio", "mercado-pago", "mi-whatsapp"];

// ─── Menús (GA SET-2M, Anexo A del diseño: D-SET-8 y D-SET-12) ──────────────────────────────────────────────────────
// «Turnero online» es un enlace con el estado (el interruptor vive en Mi agenda) y «Ajustes» pasa a «Indicadores de
// Inicio», sin la paleta. El «Más» de la PWA no cambia.

export const MENU_ATIENDE = [
  "Apariencia",
  "Mi agenda",
  "Ayuda y soporte",
  "Turnero online",
  "Mi perfil",
  "Mi perfil público",
  "Mi Mercado Pago",
  "Seguridad de la cuenta",
  "Cerrar sesión",
];
export const MENU_NO_ATIENDE = ["Apariencia", "Ayuda y soporte", "Mi perfil", "Seguridad de la cuenta", "Cerrar sesión"];
/** Menú de cuenta de la barra lateral (chrome default de escritorio), QF-E2E-B-H1: «Mi perfil» para todo miembro. */
export const SIDEBAR_ATIENDE = [
  "Indicadores de Inicio",
  "Mi perfil",
  "Seguridad de la cuenta",
  "Mi agenda",
  "Ayuda y soporte",
  "Mi Mercado Pago",
  "Turnero online",
  "Cerrar sesión",
];
export const SIDEBAR_NO_ATIENDE = ["Indicadores de Inicio", "Mi perfil", "Seguridad de la cuenta", "Ayuda y soporte", "Cerrar sesión"];
export const AJUSTES = ["Configuración", "Apariencia", "Ayuda y soporte"];
export const CLINICO = ["Planes", "Seguimiento", "Ejercicios", "Terapia Manual"];
export const MAS_STAFF = ["Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"];

export const OFF_ITEMS = ["Mi perfil público", "Mi Mercado Pago", "Cobros"];

// ─── EL MAPA (con todo prendido). Editarlo = escribir el motivo en `why`. ──────────────────────────────────────────

export type Row = {
  tabs: readonly Tab[];
  initial: Tab;
  menu: readonly string[] | null;
  /** `ProfileMenu` (barra lateral del Inicio). */
  sidebar: readonly string[] | null;
  mas: readonly string[] | null;
  why: string;
};

const SET1_AYUDA = "SET-1: «Accesos de soporte» es pestaña propia (antes una tarjeta dentro de Soporte).";
const SET3_SEG =
  "SET-3 (D-SET-14): «Seguridad» (contraseña, email de acceso, verificación en dos pasos y sesiones) como pestaña de Mi cuenta; «Seguridad de la cuenta» de los dos menús lleva ahí.";
const SET1_SALA =
  "SET-1 (D-SET-11): gana «Avisos» por la tarjeta de la sala de espera (opera la agenda de todos, `agenda.operateAll`); antes estaba en General, que sin «Configuración» no abre.";
/** GA WA2 (W3a, WA2-U-MINE, §B «Quién conecta»): el número propio de WhatsApp, hogar único de la cuenta propia. */
const WA2_MINE = "«Mi WhatsApp» (GA WA2): quien tiene ficha propia conecta su número; nunca el soporte, y con WhatsApp apagado se cae.";
const SET2_MENUS =
  "SET-2 (D-SET-8 y D-SET-12): en los menús de cuenta, quien atiende ve «Turnero online» con su estado y un enlace a Mi agenda (el interruptor salió de los menús), y «Ajustes» del Inicio pasa a «Indicadores de Inicio», sin la paleta.";
const SET1_FICHAS =
  "SET-1 (D-SET-13): «Diagnósticos» (sus diagnósticos propios) y «Respaldo y exportación» (su carpeta) reemplazan a «Mis fichas».";

export const MAP: Record<Name, Row> = {
  "Titular que atiende": {
    tabs: [...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: `Todo (OWNER + clínico). Entra por Datos del consultorio (D-CF3-13, D-SET-25); «Mi cuenta» primera (D-SET-2). ${SET1_FICHAS} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS} ${WA2_MINE}`,
  },
  "Titular que no atiende": {
    tabs: [...CUENTA_OPERA, ...DEL_CONSULTORIO, "plan", "facturacion", "archivados", "exportar", ...AYUDA],
    initial: "general",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: `Sin lo clínico (decisión 8, H-PL1): sin «Mi agenda», «Mi Mercado Pago» ni Planes/Seguimiento/Ejercicios. «Mi perfil» es su ÚNICO camino a la foto (hallazgo 4 de §37.1). ${SET1_SALA} Con el push apagado ya no se le cae «Avisos». ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  "Co-titular": {
    tabs: [...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "archivados", "exportar", ...AYUDA],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: `Lo del Titular salvo la Suscripción: nunca «Plan y uso» ni «Facturación»; «Respaldo y exportación» sí (CF3b, decisión de Martin del 05-nov, CT-K1). ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS} ${WA2_MINE}`,
  },
  Profesional: {
    tabs: [...CUENTA_ATIENDE, "diagnosticos", "archivados", "exportar", ...AYUDA],
    initial: "mi-agenda",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: `Lo personal + Archivados de lo propio + Ayuda (PL-F1b). Entra por «Mi agenda» (D-CF3-13). Sin «Cobros» (la plata online del consultorio). ${SET1_FICHAS} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS} ${WA2_MINE}`,
  },
  "Profesional con «Configuración»": {
    tabs: [...CUENTA_ATIENDE, ...DEL_CONSULTORIO, "archivados", "exportar", ...AYUDA],
    initial: "general",
    menu: MENU_ATIENDE,
    sidebar: SIDEBAR_ATIENDE,
    mas: [...CLINICO, "Caja", "Reportes", ...AJUSTES, "Mi perfil", "Mi perfil público", "Cerrar sesión"],
    why: `«Configuración» le abre lo del consultorio y lo delicado (T3, decisión 4 del 19-oct); la Suscripción y el export del consultorio, no. ${SET1_FICHAS} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS} ${WA2_MINE}`,
  },
  Secretaria: {
    tabs: [...CUENTA_OPERA, "archivados", ...AYUDA],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: `Sin delegaciones: «Mi perfil» (C-QF-PRF; antes entraba por Soporte, QF-PRF-D3), Archivados de lo que opera (C-ARC3) y Ayuda. ${SET1_SALA} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  "Secretaria con «Configuración»": {
    tabs: [...CUENTA_OPERA, "sedes", "diagnosticos", "agenda", "servicios", "obras-sociales", "profesionales", "archivados", ...AYUDA],
    initial: "agenda",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: `Corte de staff (T3, decisión 3 del 19-oct): lo operativo, nunca lo delicado (cobros, WhatsApp, directorio, sitio web, usuarios). SET-1 (D-SET-25, §10 P7): ya no ve «Datos del consultorio» (todo delicado); entra por «Horarios y reglas». ${SET1_SALA} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  Admin: {
    tabs: [...CUENTA_OPERA, "archivados", ...AYUDA],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: `ADMIN sin «Configuración» delegada (PL-1, C-PL5): como la Secretaria. Nunca atiende (§20.17). ${SET1_SALA} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  "Admin con «Configuración»": {
    tabs: [...CUENTA_OPERA, ...DEL_CONSULTORIO, "archivados", ...AYUDA],
    initial: "general",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: MAS_STAFF,
    why: `El ADMIN de siempre (backfill de M8): lo del consultorio y lo delicado; ni la Suscripción ni el export (BO5-C). ${SET1_SALA} ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  "Facturación": {
    tabs: [...CUENTA_BASE, ...AYUDA],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: ["Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"],
    why: `«Mi perfil» y Ayuda. Sin Archivados (ARC-K-H4: ningún tipo le corresponde) ni Caja; no opera la agenda (sin «Avisos»). ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  "Facturación con «Planes y pagos»": {
    tabs: [...CUENTA_BASE, ...AYUDA],
    initial: "mi-perfil",
    menu: MENU_NO_ATIENDE,
    sidebar: SIDEBAR_NO_ATIENDE,
    mas: ["Cobros", "Reportes", ...AJUSTES, "Mi perfil", "Cerrar sesión"],
    why: `«Planes y pagos» no le abre nada: el corte de staff le saca \`account.billing\` (T3, decisión 3). Ver QF-GRD-H7. ${SET1_AYUDA} ${SET3_SEG} ${SET2_MENUS}`,
  },
  Soporte: {
    tabs: [...DEL_CONSULTORIO, "archivados", "soporte"],
    initial: "general",
    menu: null,
    sidebar: null,
    mas: null,
    why: "No es miembro: sin «Mi cuenta» (su foto no es de este consultorio), sin la Suscripción ni el export (BO-D4); lo del consultorio en solo lectura (SUPPORT_CAPS). SET-1: lo mismo que veía, repartido; sin «Accesos de soporte» ni «Seguridad» (no es miembro; sus credenciales se cambian en `/cuenta/seguridad`, D-SET-27). El chrome no sabe si es soporte (QF-PRF-D2): sus menús no se fijan acá.",
  },
};
