import { CONFIG_TAB_KEYS, CONFIG_TAB_LABEL, configTabGroupOf, type ConfigTabKey } from "@/lib/path-hints";
import { createElement as h, type ReactNode } from "react";
import styles from "./configuracion.module.css";
import {
  CONFIG_SEARCH_COPY,
  configSearchOptionId,
  configSearchView,
  nextActiveIndex,
  searchConfig,
  type ConfigSearchContext,
  type ConfigSearchEntry,
  type ConfigSearchHit,
  type ConfigSearchTarget,
  type ConfigSearchView,
} from "./config-search-logic";

/**
 * GA SET-2B (D-SET-5): el índice del buscador «¿Dónde cambio…?» y el que lo recorre (`runConfigSearch`). Es lo pesado
 * del buscador (rótulos, sinónimos y la lógica de `config-search-logic.ts`), por eso NO entra al JS inicial de
 * /configuracion: `config-search.tsx` lo pide con `import("./config-search-index")` cuando la persona enfoca el campo
 * (D-SET-24; `[GA-SET-2B-4]` lo afirma sobre el grafo de imports).
 *
 * Dos clases de entrada:
 * 1. **Opciones** con hogar único (tabla §2.4 del diseño): cada una lleva `home` = el id del marcador `data-set-home`
 *    de su control. `[GA-SET-2B-1]` afirma que el id está en §2.4 y que el marcador existe exactamente una vez en
 *    `components/**` (`tests/helpers/single-home.ts`): si alguien muda la opción y se lleva el marcador, el test lo ve.
 *    El destino es la pestaña y el ancla del hogar (§2.2). Las opciones de la ficha del profesional tienen dos puertas
 *    (C-SET7: «Mi agenda» la propia, «Profesionales» la de otro): dos entradas con el mismo `home`.
 * 2. **Pestañas**: una por clave del registro (`CONFIG_TAB_KEYS`), con el rótulo de la barra, su sección y
 *    sinónimos. Así «obras sociales», «sedes» o «facturación» encuentran su pestaña aunque no sean una opción de §2.4.
 *
 * GA SET-3 (3-T): `dos-pasos`, `password`, `email-acceso` y `sesiones` entraron con la pestaña `seguridad` (antes su
 * hogar era `/cuenta/seguridad`, fuera de Configuración, y saltar ahí desde el buscador se salteaba el dirty-guard). Sus
 * marcadores `data-set-home` están en `components/account/` (las mismas piezas que monta la página).
 */
const OPTIONS: readonly ConfigSearchEntry[] = [
  // ── Mi cuenta ──────────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "matricula",
    label: "Matrícula",
    keywords: "matricula numero provincia mn mp licencia",
    home: "matricula.persona",
    target: { kind: "tab", tab: "mi-perfil", hash: "matricula" },
    requires: ["clinical"],
  },
  {
    key: "matricula-impresa",
    label: "Cómo sale tu matrícula en las fichas y el turnero",
    keywords: "matricula impresa fichas turnero",
    home: "matricula.impresa",
    target: { kind: "tab", tab: "mi-perfil", hash: "matricula" },
    requires: ["clinical"],
  },
  {
    key: "firma",
    label: "Título y firma",
    keywords: "firma firmar titulo lic licenciado dr honorifico evoluciones fichas",
    home: "firma",
    target: { kind: "tab", tab: "mi-perfil", hash: "firma" },
    requires: ["clinical", "evoluciones"],
  },
  {
    key: "email-acceso",
    label: "Email de acceso",
    keywords: "email mail correo cambiar email acceso usuario ingreso login",
    home: "email-acceso",
    target: { kind: "tab", tab: "seguridad", hash: "acceso" },
  },
  {
    key: "password",
    label: "Contraseña",
    keywords: "contrasena clave password cambiar contrasena crear contrasena",
    home: "password",
    target: { kind: "tab", tab: "seguridad", hash: "acceso" },
  },
  {
    key: "dos-pasos",
    label: "Verificación en dos pasos",
    keywords: "2fa dos pasos verificacion codigo app autenticacion authenticator recuperacion seguridad",
    home: "dos-pasos",
    target: { kind: "tab", tab: "seguridad", hash: "dos-pasos" },
  },
  {
    key: "sesiones",
    label: "Cerrar sesión en los otros dispositivos",
    keywords: "sesiones sesion dispositivos cerrar sesion celular perdido compu ajena actividad",
    home: "sesiones",
    target: { kind: "tab", tab: "seguridad", hash: "sesiones" },
  },
  {
    key: "avisos-sala",
    label: "Avisos de la sala de espera",
    keywords: "llega llegada paciente llamar llamado sonido sala espera recepcion",
    home: "avisos.sala",
    target: { kind: "tab", tab: "avisos", hash: "sala" },
  },
  {
    key: "turnero-propio",
    label: "Aparecer en el turnero online",
    keywords: "turnero online aparezco aparecer mostrarme reservas turnos online mi link",
    home: "turnero.propio",
    target: { kind: "tab", tab: "mi-agenda", hash: "turnero" },
  },
  {
    key: "servicios-propios",
    label: "Mis servicios y precios",
    keywords: "servicios precios precio arancel atiendo prestaciones",
    home: "servicios.profesional",
    target: { kind: "tab", tab: "mi-agenda", hash: "servicios" },
  },
  {
    key: "horarios-propios",
    label: "Mis días y horarios",
    keywords: "horario horarios dias atencion excepciones vacaciones feriado licencia",
    home: "horarios.profesional",
    target: { kind: "tab", tab: "mi-agenda", hash: "horarios" },
  },
  {
    key: "politica-propia",
    label: "Mis plazos, seña y cargo por ausencia",
    keywords: "cancelar cancelaciones sena multa cargo ausencia propios mios",
    home: "politica.profesional",
    target: { kind: "tab", tab: "mi-agenda", hash: "cancelaciones" },
  },
  { key: "paleta-app", label: "Colores de la app", keywords: "paleta colores tema apariencia", home: "paleta.app", target: { kind: "appearance" } },
  {
    key: "vista-semanal",
    label: "Vista semanal de la agenda",
    keywords: "semana sabado domingo tira dias apariencia",
    home: "vista-semanal",
    target: { kind: "appearance" },
  },
  // ── Consultorio ────────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "contacto",
    label: "Teléfono, WhatsApp y email del consultorio",
    keywords: "contacto telefono celular whatsapp email mail correo",
    home: "contacto",
    target: { kind: "tab", tab: "general", hash: "contacto" },
  },
  { key: "logo", label: "Logo del consultorio", keywords: "logo marca imagen", home: "logo", target: { kind: "tab", tab: "general", hash: "marca" } },
  {
    key: "descripcion",
    label: "Descripción pública",
    keywords: "descripcion presentacion texto sitio directorio",
    home: "descripcion",
    target: { kind: "tab", tab: "sitio-web" },
  },
  {
    key: "paleta-publica",
    label: "Colores del sitio y del turnero",
    keywords: "paleta colores sitio turnero marca",
    home: "paleta.publica",
    target: { kind: "tab", tab: "sitio-web" },
  },
  {
    key: "diagnosticos-propios",
    label: "Diagnósticos propios",
    keywords: "diagnosticos propios mios evoluciones",
    home: "diagnosticos.propios",
    target: { kind: "tab", tab: "diagnosticos", hash: "propios" },
    requires: ["clinical", "evoluciones"],
  },
  // ── Agenda y turnos ────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "servicios-consultorio",
    label: "Catálogo de servicios",
    keywords: "servicios prestaciones duracion precio catalogo",
    home: "servicios.consultorio",
    target: { kind: "tab", tab: "servicios" },
  },
  {
    key: "servicios-profesional",
    label: "Servicios y precios de un profesional",
    keywords: "servicios precios precio arancel profesional",
    home: "servicios.profesional",
    target: { kind: "tab", tab: "profesionales", hash: "servicios" },
  },
  {
    key: "horarios-profesional",
    label: "Días y horarios de un profesional",
    keywords: "horario horarios dias atencion excepciones vacaciones feriado profesional",
    home: "horarios.profesional",
    target: { kind: "tab", tab: "profesionales", hash: "horarios" },
  },
  {
    key: "turnero-profesional",
    label: "Que un profesional aparezca en el turnero online",
    keywords: "turnero online aparece mostrar profesional reservas",
    home: "turnero.profesional",
    target: { kind: "tab", tab: "profesionales", hash: "turnero" },
    requires: ["sensitive"],
  },
  {
    key: "turnero-consultorio",
    label: "Turnos online del consultorio",
    keywords: "turnero online prender apagar link reservas turnos",
    home: "turnero.consultorio",
    target: { kind: "tab", tab: "turnero", hash: "funciones" },
  },
  {
    key: "aviso-dia",
    label: "Aviso el día del turno",
    keywords: "recordatorio aviso portal paciente dia",
    home: "aviso-dia",
    target: { kind: "tab", tab: "turnero", hash: "aviso" },
  },
  // ── Cobros ─────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "plazos",
    label: "Plazos para cancelar o cambiar un turno",
    keywords: "cancelar cancelacion reprogramar cambiar dia horario anticipacion plazo",
    home: "plazos",
    target: { kind: "tab", tab: "politica", hash: "plazos" },
  },
  {
    key: "sena",
    label: "Seña online",
    keywords: "sena deposito adelanto pago anticipado mercado pago",
    home: "sena",
    target: { kind: "tab", tab: "politica", hash: "sena" },
    requires: ["onlinePayments"],
  },
  {
    key: "cargo",
    label: "Cargo por ausencia",
    keywords: "multa ausencia ausente falto falta no vino cargo",
    home: "cargo",
    target: { kind: "tab", tab: "politica", hash: "cargo" },
  },
  {
    key: "planes-cobro",
    label: "Cobro de planes",
    keywords: "planes plan tratamiento cobrar pagar online",
    home: "planes.cobro",
    target: { kind: "tab", tab: "politica", hash: "planes" },
    requires: ["onlinePayments"],
  },
  {
    key: "planes-regla",
    label: "Seña y multa de los planes",
    keywords: "planes plan tratamiento sena multa cargo",
    home: "planes.regla",
    target: { kind: "tab", tab: "politica", hash: "planes" },
  },
  {
    key: "politica-profesional",
    label: "Plazos, seña y cargo de un profesional",
    keywords: "cancelar cancelaciones sena multa cargo ausencia profesional",
    home: "politica.profesional",
    target: { kind: "tab", tab: "profesionales", hash: "cancelaciones" },
    requires: ["sensitive"],
  },
  // ── Equipo ─────────────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "hc-visibilidad",
    label: "Quién ve los datos de cada paciente",
    keywords: "historia clinica hc privacidad datos ver acceso pacientes",
    home: "hc.visibilidad",
    target: { kind: "tab", tab: "acceso-hc", hash: "datos" },
  },
  {
    key: "hc-custodia",
    label: "Historia clínica de quien ya no atiende",
    keywords: "custodia transferir baja profesional historia clinica hc",
    home: "hc.custodia",
    target: { kind: "tab", tab: "acceso-hc", hash: "custodia" },
    requires: ["custody"],
  },
  // ── Datos y Ayuda ──────────────────────────────────────────────────────────────────────────────────────────────
  {
    key: "respaldo",
    label: "Carpeta de respaldo de las fichas",
    keywords: "respaldo backup carpeta copia fichas dispositivo",
    home: "respaldo",
    target: { kind: "tab", tab: "exportar", hash: "respaldo" },
    requires: ["clinical", "evoluciones"],
  },
  {
    key: "accesos-soporte",
    label: "Accesos de soporte",
    keywords: "soporte acceso entro terminar",
    home: "accesos-soporte",
    target: { kind: "tab", tab: "accesos-soporte" },
  },
];

/** Sinónimos de cada pestaña (lo que no dicen su rótulo ni su descripción). */
const TAB_KEYWORDS: Partial<Record<ConfigTabKey, string>> = {
  "mi-perfil": "foto perfil",
  seguridad: "seguridad cuenta contrasena email acceso 2fa",
  avisos: "notificaciones push dispositivos celular",
  "mi-agenda": "agenda propia",
  "mercado-pago": "mp cobrar cuenta",
  // GA WA2 (WA2-U-MINE): «whatsapp» solo ya trae la del consultorio; acá lo que dice quien busca su número.
  "mi-whatsapp": "whatsapp numero propio mi celular avisos recordatorios respuesta automatica app business coexistencia",
  general: "nombre razon social cuit datos fiscales contacto logo",
  sedes: "sede sucursal direccion salas consultorios donde atienden",
  "sitio-web": "pagina web sitio",
  directorio: "directorio publico",
  agenda: "apertura cierre horario consultorio reglas tope vista agenda",
  servicios: "prestaciones",
  turnero: "turnos online portal paciente",
  politica: "cancelar cancelaciones sena ausencias cargo multa",
  "acceso-hc": "historia clinica hc privacidad",
  diagnosticos: "catalogo",
  "accesos-soporte": "soporte acceso",
  "obras-sociales": "os obra social prepaga cobertura coberturas",
  profesionales: "profesional ficha equipo",
  whatsapp: "mensajes recordatorios",
  "cobros-online": "mercado pago mp cuenta cobros online",
  usuarios: "equipo invitar invitacion permisos secretaria administrador co titular",
  plan: "suscripcion plan cupos limite cambiar plan",
  facturacion: "factura facturas pago tarjeta suscripcion",
  archivados: "eliminados borrados restaurar papelera",
  exportar: "exportar descargar respaldo importar",
  soporte: "ayuda mensaje consulta contacto",
};

const TABS: readonly ConfigSearchEntry[] = CONFIG_TAB_KEYS.map((tab) => ({
  key: `tab-${tab}`,
  label: CONFIG_TAB_LABEL[tab],
  // Sin la descripción de la barra a propósito: nombra contenido que depende del rol («Tu foto, tu matrícula…») y la
  // Secretaría que busca «matrícula» terminaba en Mi perfil, donde no tiene matrícula. Lo que importa va en
  // `TAB_KEYWORDS`; la opción concreta, con su requisito, está arriba.
  keywords: `${configTabGroupOf(tab).label} ${TAB_KEYWORDS[tab] ?? ""}`,
  target: { kind: "tab", tab },
}));

/** Opciones primero (es lo que se busca: «¿dónde cambio X?»), después las pestañas. */
export const CONFIG_SEARCH_ENTRIES: readonly ConfigSearchEntry[] = [...OPTIONS, ...TABS];

/** «Sección · Pestaña» desde el registro (lo mismo que dice la barra). */
export function configSearchWhere(target: ConfigSearchTarget): string {
  if (target.kind === "appearance") return CONFIG_SEARCH_COPY.appearanceWhere;
  return `${configTabGroupOf(target.tab).label} · ${CONFIG_TAB_LABEL[target.tab]}`;
}

/** Lo único que llama el campo (después de bajar este chunk). */
export function runConfigSearch(query: string, ctx: ConfigSearchContext): ConfigSearchView {
  return configSearchView(searchConfig(CONFIG_SEARCH_ENTRIES, query, ctx, configSearchWhere));
}

export { nextActiveIndex, configSearchOptionId };

/**
 * Las opciones del popup. Viaja en ESTE chunk (no en `config-search.tsx`) para que el JS inicial de /configuracion
 * cargue solo el campo: por eso `createElement` y no JSX (el archivo es `.ts`, con el nombre que fija el diseño).
 * El `<ul role="listbox">` lo pinta el campo (tiene que estar en el DOM antes de bajar esto: `aria-controls`).
 */
export function configSearchOptions(
  hits: readonly ConfigSearchHit[],
  active: number,
  onChoose: (entry: ConfigSearchEntry) => void,
  onHover: (i: number) => void
): ReactNode {
  return hits.map((x, i) =>
    h(
      "li",
      {
        key: x.entry.key,
        id: configSearchOptionId(x.entry.key),
        role: "option",
        "aria-selected": i === active,
        "data-search-home": x.entry.home,
        className: styles.searchOption,
        // El foco se queda en el campo: sin esto, el `blur` cerraba el popup antes del `click`.
        onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(),
        onMouseEnter: () => onHover(i),
        onClick: () => onChoose(x.entry),
      },
      h("span", { className: styles.searchOptionLabel }, x.entry.label),
      h("span", { className: styles.searchOptionWhere }, x.where)
    )
  );
}
