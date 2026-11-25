"use client";

import type { Role } from "@prisma/client";
import type { TenantModule } from "@/lib/tenant-modules";
import { CONFIG_TAB_KEYS, CONFIG_TAB_LABEL, resolveConfigTabAlias, type ConfigTabKey } from "@/lib/path-hints";

/**
 * CF5-B: la lista de pestañas, su orden y sus rótulos viven en `lib/path-hints.ts` (`ConfigTabKey`), para que los
 * links de los avisos («habilitalo en [Profesionales] de Configuración»), los errores del server y los mails nombren
 * una pestaña con el mismo tipo y el mismo rótulo que la barra. Qué pestaña ve cada uno sigue acá (`TAB_DEFS`).
 */
export type Tab = ConfigTabKey;

/**
 * BO3-F: las pestañas se pueden abrir por URL (`/configuracion?tab=soporte`: el mail `support_access` lleva a
 * «Accesos de soporte»). Lo que no sea una pestaña conocida cae en General. Para qué link existe cada `?tab=`, ver
 * `CONFIG_TAB_KEYS`.
 */
export const CONFIG_TABS: readonly Tab[] = CONFIG_TAB_KEYS;

export function parseConfigTab(raw: string | string[] | null | undefined): Tab {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (CONFIG_TABS as readonly string[]).includes(v ?? "") ? (v as Tab) : "general";
}

/**
 * PL-3a: qué pestañas ve cada uno sale de las CAPACIDADES del miembro (C-PL5), no del rol: desde PL-1 un ADMIN sin
 * «Configuración» delegada no tiene `tenant.admin`, y una Secretaria con «Planes y pagos» (`grantBilling`) sí tiene
 * `account.billing`. Lo arma la página con `getCapabilities()` y lo que el server efectivamente le dejó leer.
 *  - `tenantAdmin` (`tenant.admin` = «Configuración»): General, Sedes, Profesionales, Servicios, Obras Sociales,
 *    Diagnósticos.
 *  - `team`: Usuarios (la página lo prende solo si `listTeamMembers` no la rechazó).
 *  - `billing` (`account.billing` = Titular o «Planes y pagos»): Plan y uso y Facturación.
 *  - Soporte (Mensajes + Accesos de soporte): SIEMPRE, cualquier miembro (PL-F1b, decisión de Martin del 16-oct:
 *    «profesionales también, porque pueden necesitar ayuda con algo»; la misma regla que `lib/support-threads.ts` y
 *    `listSupportSessionsForTenant`). Un Profesional sin delegaciones ve solo esta pestaña.
 *  - `fichas` (FC-3i, FC-UI-D3): «Mis fichas» = todo miembro CLÍNICO (atiende y tiene `Practitioner`: honorífico,
 *    matrícula, firma, carpeta de respaldo y diagnósticos propios). Es personal: no depende de «Configuración», así
 *    que un Profesional sin delegaciones la ve (junto con Soporte). Opcional; ausente = no se ve.
 *  - `miPerfil` (CF6d, C-QF-PRF): «Mi perfil» = TODO miembro del consultorio (no una sesión de soporte): la foto, y el
 *    switch «Mostrar mi foto…» y la matrícula si atiende. Lo decide el loader (`miPerfilTabFor`; `miPerfil` null = sin
 *    pestaña). Existe porque la foto quedó al final de «Mi agenda» (CF4) y quien no atiende nunca tuvo dónde subirla.
 *    Opcional; ausente = no se ve (los tests viejos no la ven).
 *  - `miAgenda` (CF2, T.C): «Mi agenda» = el mismo gate que `fichas` (el loader manda sus datos en null a la
 *    Secretaria, a Facturación y al soporte): switch propio del turnero, anticipación, contacto y avisos. Sin módulo:
 *    un consultorio General o con el turnero apagado también la ve (los avisos y la anticipación quedan listos).
 *    Opcional; ausente = no se ve. CF3 (D-CF3-13): es la pestaña inicial de quien no tiene «Configuración».
 *  - `avisos` (CF4 PNU, D-CF4-5/6): «Avisos» = quien tiene al menos un aviso que le puede llegar: quien atiende y el
 *    Titular / co-titular («Paciente nuevo»). Lo decide el loader (`avisos` null = sin pestaña: la Secretaria,
 *    Facturación, un ADMIN que no atiende, el soporte). Personal: no depende de «Configuración». Opcional; ausente = no.
 *  - `sensitive` también abre «Sitio web» (CF3, D-CF3-10).
 *  - `canExport`: Exportar datos (BO5-C: solo el titular, o el de un consultorio suspendido).
 *  - `directory` (DIR-3c, C-DIR9): Directorio = `tenant.sensitive` con `DIRECTORY_MODE` ≠ off (lo decide el loader: la
 *    pestaña existe si llegaron sus datos). Opcional: sin él (tests viejos, `legacyConfigAccess`) no se ve.
 *  - `onlinePayments` (TP-3a, §25.10): «Cobros online» = `tenant.sensitive` con los datos de la pestaña (el loader los
 *    manda en null sin él). La Secretaría y Facturación con «Configuración» no la ven, ni con `?tab=cobros-online`.
 *  - `myMp` (TP-3a, TP-UI-D2): «Mi Mercado Pago» = quien tiene profesional propio (el loader manda su cuenta; null sin
 *    profesional o en soporte). Personal como «Mis fichas»: un Profesional sin delegaciones la ve.
 *  - `myWhatsApp` (GA WA2, W3a WA2-U-MINE, §B «Quién conecta»): «Mi WhatsApp» = quien tiene profesional propio, nunca
 *    una sesión de soporte, con `WHATSAPP_MODE` ≠ off (`myWhatsAppTabFor`, 0 sentencias). Personal como «Mi Mercado
 *    Pago»: un Profesional sin delegaciones la ve. Hogar único de la cuenta propia (Mi agenda solo enlaza). Opcional;
 *    ausente = no se ve.
 *  - `sensitive` (T3d-1g, C-AS1: `tenant.sensitive`): lo delicado. Usuarios y Directorio lo exigen además de sus datos
 *    (el loader ya los manda en null sin él; la pestaña no depende solo de eso). La Secretaria y Facturación con
 *    «Configuración» no lo tienen (corte de staff): ven lo operativo y no el equipo ni el directorio. Opcional para los
 *    tests viejos; ausente = sin lo delicado (deny por default).
 *  - `whatsapp` (WA-U1, C-WA9): «WhatsApp» = `tenant.sensitive` con `WHATSAPP_MODE` ≠ off (el loader manda sus datos en
 *    null sin eso). Conectar y desconectar adentro son solo del Titular; la pestaña la ve también la administración.
 *  - `coOwner` (CF3b, M23, decisión de Martin del 05-nov): quien mira es co-titular (`Membership.grantCoOwner`). Ve lo
 *    del Titular por sus capacidades (CT-K1) salvo la suscripción a la plataforma: «Plan y uso» y «Facturación» NUNCA,
 *    aunque le quede un «Planes y pagos» delegado de antes (el server ya le saca `account.billing`; esto es la misma
 *    regla en la UI). «Exportar datos» SÍ (es profesional y Martin lo pidió). Opcional; ausente = no es co-titular.
 *  - `archives` (BC4 ARC-U-CFG, C-ARC3): «Archivados» = ve al menos uno de los 11 tipos archivables
 *    (`canSeeArchives(archiveAccessOf(actor, caps))`, 0 sentencias; lo arma la página). Facturación no la ve
 *    (ARC-K-H4: ningún tipo le corresponde; sus pacientes archivados siguen en `/pacientes?filter=archived`). Opcional;
 *    ausente = no se ve (deny por default, como `sensitive`).
 *  - `supportAccess` (GA SET-1, C-SET3): «Accesos de soporte» es pestaña propia. La arma el cliente
 *    (`props.supportSessions !== null`): cualquier miembro si la página pudo leerlos; el soporte nunca. Opcional;
 *    ausente = no se ve.
 *
 * GA SET-1 (C-SET3): `avisos` también lo tiene quien opera la agenda de todos (`agenda.operateAll`: Secretaría, Admin,
 * Titular que no atiende), por la tarjeta de la sala de espera (D-SET-11); `fichas` ya no abre una pestaña propia
 * («Mis fichas» se repartió): abre «Diagnósticos» y «Respaldo y exportación» con el módulo Evoluciones.
 */
export type ConfigTabAccess = {
  tenantAdmin: boolean;
  billing: boolean;
  team: boolean;
  canExport: boolean;
  directory?: boolean;
  sensitive?: boolean;
  fichas?: boolean;
  miPerfil?: boolean;
  miAgenda?: boolean;
  avisos?: boolean;
  onlinePayments?: boolean;
  myMp?: boolean;
  myWhatsApp?: boolean;
  whatsapp?: boolean;
  coOwner?: boolean;
  archives?: boolean;
  supportAccess?: boolean;
};

/**
 * Default por rol en abstracto, para quien todavía no pasa `access` (tests viejos): OWNER = todo; ADMIN = el ADMIN
 * legado con «Configuración» (backfill de M8) sin «Planes y pagos»; el resto, solo Soporte (PL-F1b). Un mapa y no comparaciones de rol
 * (guard `tests/unit/pl-ownership-guard.test.ts`).
 */
const LEGACY_ACCESS: Record<Role, ConfigTabAccess> = {
  OWNER: { tenantAdmin: true, billing: true, team: true, canExport: true, sensitive: true },
  ADMIN: { tenantAdmin: true, billing: false, team: true, canExport: false, sensitive: true },
  PRACTITIONER: { tenantAdmin: false, billing: false, team: false, canExport: false },
  ASSISTANT: { tenantAdmin: false, billing: false, team: false, canExport: false },
  BILLING: { tenantAdmin: false, billing: false, team: false, canExport: false },
};

export function legacyConfigAccess(role: Role): ConfigTabAccess {
  return LEGACY_ACCESS[role];
}

type Modules = ReadonlySet<TenantModule>;
type TabDef = { key: Tab; label: string; visible: (a: ConfigTabAccess, modules: Modules) => boolean };

const admin = (a: ConfigTabAccess) => a.tenantAdmin;
/** «Configuración» y lo delicado (`tenant.sensitive`): lo que la Secretaria con «Configuración» no ve (T3d-1g). */
const adminSensitive = (a: ConfigTabAccess) => a.tenantAdmin && !!a.sensitive;
/** Quien atiende con el módulo Evoluciones (lo que era «Mis fichas», FC-3i). */
const fichasEv = (a: ConfigTabAccess, m: Modules) => !!a.fichas && m.has("evoluciones");

/**
 * GA SET-1 (C-SET3, literal): quién ve cada pestaña, en el orden de `CONFIG_TAB_KEYS`. `visible` recibe los módulos
 * del consultorio (se fue el campo `module`): «Diagnósticos» depende de dos módulos distintos según quién mira. Es UX:
 * cada action sigue exigiendo lo suyo (ninguna cambió su permiso).
 */
const VISIBLE: Readonly<Record<Tab, TabDef["visible"]>> = {
  // Mi cuenta. CF6d (C-QF-PRF): «Mi perfil» para todo miembro, nunca el soporte (`miPerfilTabFor`).
  "mi-perfil": (a) => !!a.miPerfil,
  // GA SET-3 (3-T, C-SET3, D-SET-14 y D-SET-27): «Seguridad» con el mismo gate que «Mi perfil»: todo miembro, nunca una
  // sesión de soporte (sus credenciales se cambian en `/cuenta/seguridad`). El panel pide sus datos al abrir.
  seguridad: (a) => !!a.miPerfil,
  // CF4 PNU + SET-1 (D-SET-11): el gate lo decide el loader (atiende, Titular/co-titular con push, u opera la agenda).
  avisos: (a) => !!a.avisos,
  // CF2 (T.C) / CF3 (D-CF3-13): la inicial de quien atiende sin «Configuración».
  "mi-agenda": (a) => !!a.miAgenda,
  // TP-3a (TP-UI-D2): la cuenta propia de Mercado Pago.
  "mercado-pago": (a) => !!a.myMp,
  // GA WA2 (WA2-U-MINE): el número propio de WhatsApp (profesional propio, no soporte, modo ≠ off).
  "mi-whatsapp": (a) => !!a.myWhatsApp,
  // Consultorio. SET-1 (§10 P7): todo lo que queda en «Datos del consultorio» es delicado.
  general: adminSensitive,
  sedes: admin,
  // CF3 (D-CF3-10): la sede pública la prende el Titular (`tenant.sensitive`, lo mismo que `getSiteSettings`).
  "sitio-web": (a) => !!a.sensitive,
  // DIR-3c: con el directorio en `off` la pestaña no existe (un switch sin efecto).
  directorio: (a) => a.tenantAdmin && !!a.sensitive && !!a.directory,
  // SET-1 (D-SET-13): los dos catálogos juntos; quien atiende con Evoluciones ve su tarjeta «Diagnósticos propios».
  diagnosticos: (a, m) => (a.tenantAdmin && m.has("diagnostico")) || fichasEv(a, m),
  // Agenda y turnos.
  agenda: admin,
  servicios: admin,
  "obras-sociales": admin,
  profesionales: admin,
  turnero: adminSensitive,
  // WA-U1: con `WHATSAPP_MODE=off` (default de prod hasta que Meta apruebe) la pestaña no existe.
  whatsapp: (a) => !!a.sensitive && !!a.whatsapp,
  // Cobros. TP-3a: la plata del turnero es lo delicado (decisión 1 de Martin, 19-oct): nunca la Secretaría ni Facturación.
  politica: adminSensitive,
  "cobros-online": (a) => !!a.sensitive && !!a.onlinePayments,
  // Equipo. T3d-1g: Usuarios es lo delicado.
  usuarios: (a) => a.team && !!a.sensitive,
  "acceso-hc": adminSensitive,
  // Suscripción. CF3b: la suscripción es del Titular principal (o de quien él delegue «Planes y pagos»), nunca del
  // co-titular.
  plan: (a) => a.billing && !a.coOwner,
  facturacion: (a) => a.billing && !a.coOwner,
  // Datos. BC4 (ARC-U-CFG, C-ARC3): lo archivado que el actor ve y restaura.
  archivados: (a) => !!a.archives,
  // BO5-C (BO-D4) + CF3b: el export completo, del Titular y del co-titular. SET-1: y quien atiende con Evoluciones
  // (su carpeta de respaldo, que estaba en «Mis fichas»).
  exportar: (a, m) => a.canExport || !!a.coOwner || fichasEv(a, m),
  // Ayuda. PL-F1b: Mensajes para cualquier miembro (también el soporte).
  soporte: () => true,
  // SET-1: pestaña propia (antes una tarjeta dentro de Soporte); la arma el cliente con lo que la página pudo leer.
  "accesos-soporte": (a) => !!a.supportAccess,
};

const TAB_DEFS: readonly TabDef[] = CONFIG_TAB_KEYS.map((key) => ({ key, label: CONFIG_TAB_LABEL[key], visible: VISIBLE[key] }));

/** Pestañas visibles, en orden. */
export function visibleConfigTabs(access: ConfigTabAccess, modules: readonly TenantModule[]): Tab[] {
  const set: Modules = new Set(modules);
  return TAB_DEFS.filter((t) => t.visible(access, set)).map((t) => t.key);
}

/** D-SET-25: sin `?tab=` (o con una que no ve), la primera visible de esta lista; si no, la primera que ve. */
const INITIAL_PREFERENCE: readonly Tab[] = ["general", "mi-agenda", "agenda"];

/**
 * Pestaña inicial (C-SET3, D-SET-25): la de `raw` (después del alias de C-SET2: `mis-fichas` → Mi perfil) si la puede
 * ver; si no, la primera visible de «Datos del consultorio» → «Mi agenda» → «Horarios y reglas» (la Secretaria con
 * «Configuración» entra por esta última, §10 P7); si no, la primera visible; sin ninguna, «Mensajes con soporte».
 * En el celular sin `?tab=` se ve la lista de secciones (el cliente, `data-view="home"`), pero la pestaña elegida es
 * esta igual (la que se abre al tocarla y la que marca la barra en la compu).
 */
export function initialConfigTab(raw: string | string[] | null | undefined, visible: readonly Tab[]): Tab {
  const v = Array.isArray(raw) ? raw[0] : raw;
  const aliased = resolveConfigTabAlias(v, null)?.tab ?? v;
  if (aliased && (visible as readonly string[]).includes(aliased)) return aliased as Tab;
  return INITIAL_PREFERENCE.find((t) => visible.includes(t)) ?? visible[0] ?? "soporte";
}

// [PF1.0-b · C-PF6] El `Switch` vive en `components/ui/switch.tsx` (área de toque de 44 px); este re-export deja a los
// llamadores de Configuración como estaban.
export { Switch } from "@/components/ui/switch";

// [T4-Z] `role="alert"`: el error aparece después de un guardado (sin cambio de foco) y sin el rol el lector no se
// entera. Todos los usos lo montan condicionalmente, así que se anuncia una vez al aparecer.
export function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      style={{
        padding: "10px 12px",
        borderRadius: 10,
        background: "var(--danger-bg)",
        color: "var(--danger-fg)",
        fontSize: 12,
      }}
    >
      {children}
    </div>
  );
}
