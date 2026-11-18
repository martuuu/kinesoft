"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { Role, TenantVertical } from "@prisma/client";
import type { InsurerRow } from "@/lib/insurers-types";
import type { ServiceRow } from "@/lib/services-types";
import type { InvitationRow, TeamMemberRow } from "@/lib/invitations-types";
import type { TenantSettings } from "@/lib/tenant-settings";
import type { PortalSettingsView } from "@/lib/portal-settings-logic";
import type { TenantModule } from "@/lib/tenant-modules";
import type { LocationRow } from "@/lib/locations-schemas";
import type { RoomRow } from "@/lib/rooms-types";
import type { PractitionerScheduleSummaryRow } from "@/lib/practitioner-schedule-schemas";
import type { SupportSessionRow } from "@/lib/support-session-internal";
import type { TenantPlanUsageView } from "@/lib/tenant-plan-usage-logic";
import type { BillingOverview } from "@/lib/saas-billing-types";
import type {
  ConfiguracionAvisosData,
  ConfiguracionBookingPolicyData,
  ConfiguracionDirectoryData,
  ConfiguracionMiAgendaData,
  ConfiguracionMiPerfilData,
  ConfiguracionWhatsAppData,
} from "@/lib/configuracion-page-loader";
import { PageHeader } from "@/components/ui/page-header";
import { SkelForm } from "@/components/ui/skeleton";
import styles from "./configuracion.module.css";
import { TabsBar, initialConfigTab, visibleConfigTabs, type ConfigTabAccess, type Tab } from "./controls";
import { ConfigTabNavProvider, focusActiveConfigTab, scrollToConfigHash, type ConfigTabNav } from "./config-tab-nav";
import { configTabLocation } from "@/lib/path-hints";
import type { SupportDraft } from "./panels/support-messages-panel";
import type { PlanChoice } from "./panels/plan-change-drawer";
import type { ExportBlockedTenant } from "./panels/export-panel";
import type { FichasPanelMe } from "./panels/fichas-panel";
import type { PracticeAssetState } from "./panels/practice-asset-field";
import type { FichaBackupScope } from "@/components/fichas/fichas-ui-types";
import type { MpAccountView, MpConnectReturn, OnlinePaymentsSettingsView } from "@/lib/mp-connect-types";

/**
 * [PF1.1-config · C-PF2] Cada pestaña es un chunk aparte (`next/dynamic`). Antes los 12 paneles viajaban en el JS
 * inicial de /configuracion (260,7 kB gz, el más pesado del workspace) aunque se viera uno solo.
 *
 * Con SSR (el default de `dynamic`, a propósito; NO `ssr: false`): la pestaña inicial sale pintada en el HTML del
 * server (sin hueco ni salto, CLS 0, LCP igual que antes) y su chunk no cuenta en el JS inicial de la ruta (no está en
 * `app-build-manifest`, lo que mide `scripts/check-bundle-budget.mjs`). Las otras se bajan al elegirlas; el esqueleto
 * aparece solo si el chunk todavía no llegó, y casi nunca: `preloadConfigTab` lo pide en hover/foco de la pestaña.
 *
 * Cada `import()` va literal dos veces, en `PANEL_LOADERS` (precarga) y en su `dynamic` (render): webpack resuelve las
 * dos al MISMO chunk, y el `import()` literal dentro de `dynamic` deja que Next registre el módulo para precargar el
 * chunk de la pestaña inicial junto con el HTML del server.
 */
const PANEL_LOADERS = {
  general: () => import("./panels/general-panel"),
  sedes: () => import("./panels/locations-panel"),
  profesionales: () => import("./panels/practitioners/practitioner-panel"),
  servicios: () => import("./panels/services-panel"),
  "obras-sociales": () => import("./panels/insurers-panel"),
  diagnosticos: () => import("./panels/diagnosticos-panel"),
  directorio: () => import("./panels/directory-panel"),
  "sitio-web": () => import("./panels/site-panel"),
  usuarios: () => import("./panels/users-panel"),
  plan: () => import("./panels/plan-tab"),
  facturacion: () => import("./panels/billing-panel"),
  "mis-fichas": () => import("./panels/fichas-panel"),
  "mi-perfil": () => import("./panels/mi-perfil-panel"),
  "mi-agenda": () => import("./panels/mi-agenda-panel"),
  avisos: () => import("./panels/avisos-panel"),
  soporte: () => Promise.all([import("./panels/support-messages-panel"), import("./panels/support-access-panel")]),
  exportar: () => import("./panels/export-panel"),
  "cobros-online": () => import("./panels/online-payments-panel"),
  // TP-3a: el MISMO chunk que «Cobros online» (ver abajo).
  "mercado-pago": () => import("./panels/online-payments-panel"),
  // WA-U1: el panel y el alta embebida (`whatsapp-signup.ts`, importado estático desde el panel) en UN chunk.
  whatsapp: () => import("./panels/whatsapp-panel"),
  // BC4 ARC-U-CFG (C-ARC3): carga sus datos al abrir (`getArchivedSummary`): +0 sentencias en el render de la página.
  archivados: () => import("./panels/archivados-panel"),
} satisfies Record<Tab, () => Promise<unknown>>;

/** `import()` sin await (C-PF2): deja el chunk de la pestaña en camino antes del click. */
export function preloadConfigTab(t: Tab): void {
  void PANEL_LOADERS[t]().catch(() => {
    /* sin red: el click lo vuelve a intentar y muestra el error de la ruta */
  });
}

/** Mismo alto aproximado que una card de formulario: al cambiar de pestaña la página no colapsa y vuelve a crecer. */
function PanelSkeleton() {
  return (
    <div aria-busy="true" aria-label="Cargando la pestaña" style={{ minHeight: 420 }}>
      <SkelForm fields={4} />
    </div>
  );
}
// Opciones como literal en cada llamada: el transform de Next pide un objeto literal en el segundo argumento.

const GeneralPanel = dynamic(() => import("./panels/general-panel").then((m) => m.GeneralPanel), { loading: PanelSkeleton });
const LocationsPanel = dynamic(() => import("./panels/locations-panel").then((m) => m.LocationsPanel), { loading: PanelSkeleton });
const PractitionerPanel = dynamic(() => import("./panels/practitioners/practitioner-panel").then((m) => m.PractitionerPanel), { loading: PanelSkeleton });
const ServicesPanel = dynamic(() => import("./panels/services-panel").then((m) => m.ServicesPanel), { loading: PanelSkeleton });
const InsurersPanel = dynamic(() => import("./panels/insurers-panel").then((m) => m.InsurersPanel), { loading: PanelSkeleton });
const DiagnosticosPanel = dynamic(() => import("./panels/diagnosticos-panel").then((m) => m.DiagnosticosPanel), { loading: PanelSkeleton });
// DIR-3c: pestaña «Directorio» (C-DIR9), su propio chunk como las demás.
const DirectoryPanel = dynamic(() => import("./panels/directory-panel").then((m) => m.DirectoryPanel), { loading: PanelSkeleton });
// CF3 (D-CF3-10, SD-C): «Sitio web» (la sede pública `/<slug>`), su propio chunk. El panel lee sus datos al montar
// (`getSiteSettings`): el loader de la página no suma sentencias por esta pestaña.
const SitePanel = dynamic(() => import("./panels/site-panel").then((m) => m.SitePanel), { loading: PanelSkeleton });
const UsersPanel = dynamic(() => import("./panels/users-panel").then((m) => m.UsersPanel), { loading: PanelSkeleton });
const PlanTab = dynamic(() => import("./panels/plan-tab").then((m) => m.PlanTab), { loading: PanelSkeleton });
const BillingPanel = dynamic(() => import("./panels/billing-panel").then((m) => m.BillingPanel), { loading: PanelSkeleton });
const SupportMessagesPanel = dynamic(() => import("./panels/support-messages-panel").then((m) => m.SupportMessagesPanel), { loading: PanelSkeleton });
const SupportAccessPanel = dynamic(() => import("./panels/support-access-panel").then((m) => m.SupportAccessPanel), {
  loading: () => null,
});
// FC-3i: «Mis fichas» (firma, matrícula, carpeta de respaldo, diagnósticos propios), su propio chunk.
const FichasPanel = dynamic(() => import("./panels/fichas-panel").then((m) => m.FichasPanel), { loading: PanelSkeleton });
// CF2 (T.C): «Mi agenda» (turnero propio, contacto dentro de la anticipación, avisos), su propio chunk.
const MiAgendaPanel = dynamic(() => import("./panels/mi-agenda-panel").then((m) => m.MiAgendaPanel), { loading: PanelSkeleton });
// CF6d (C-QF-PRF): «Mi perfil» (foto y, si atiende, matrícula), su propio chunk. Trae `PhotoSection` y
// `LicenseSection`, que salieron del chunk de «Mi agenda».
const MiPerfilPanel = dynamic(() => import("./panels/mi-perfil-panel").then((m) => m.MiPerfilPanel), { loading: PanelSkeleton });
// CF4 PNU (D-CF4-5): «Avisos» (dispositivos, eventos de push y turnos online), su propio chunk.
const AvisosPanel = dynamic(() => import("./panels/avisos-panel").then((m) => m.AvisosPanel), { loading: PanelSkeleton });
const ExportPanel = dynamic(() => import("./panels/export-panel").then((m) => m.ExportPanel), { loading: PanelSkeleton });
// TP-3a (§25.11, techo de /configuracion +0,5 kB): «Cobros online» y «Mi Mercado Pago» fuera del JS inicial, en UN
// solo chunk (`online-payments-panel` re-exporta `MyMpPanel`). Cada chunk diferido nuevo suma ~20 B al runtime de
// webpack de TODAS las rutas (medido en TP-2i), y /agenda quedó con 0,2 kB de margen: dos pestañas de Mercado Pago no
// valen dos entradas. El costo es que quien abre «Mi Mercado Pago» baja también el formulario de la política (diferido).
// TP-ZF3: y un solo `dynamic()` (`MercadoPagoTab` elige el panel por `tab`): dos sobre el mismo módulo eran dos
// wrappers de carga en el JS inicial para el mismo chunk.
const MercadoPagoTab = dynamic(() => import("./panels/online-payments-panel").then((m) => m.MercadoPagoTab), {
  loading: PanelSkeleton,
});

// WA-U1 (§26.5 «UI», ~0 kB de primer load): fuera del JS inicial como las demás. El SDK de Facebook ni siquiera viaja
// en el chunk: lo inyecta el panel al tocar «Conectar» (sandbox/live).
const WhatsAppPanel = dynamic(() => import("./panels/whatsapp-panel").then((m) => m.WhatsAppPanel), { loading: PanelSkeleton });

// BC4 ARC-U-CFG (C-ARC3, brief BC4: «el panel de Archivados es `next/dynamic` y carga al abrir»): su propio chunk, sin
// props del loader. Pide el resumen y la primera página al montar (2 sentencias) y nada más hasta «Cargar más».
const ArchivadosPanel = dynamic(() => import("./panels/archivados-panel").then((m) => m.ArchivadosPanel), {
  loading: PanelSkeleton,
});

type Props = {
  role: Role;
  /**
   * PL-3a: qué pestañas ve, por CAPACIDAD (C-PL5): `tenantAdmin` = «Configuración», `billing` = «Planes y pagos»,
   * `team` = la página pudo leer el equipo. `canExport` lo calcula este componente (BO5-C / BO-Z B6). T3d-1g:
   * `sensitive` = `tenant.sensitive` (lo delicado: turnero, «quién ve la HC», datos del consultorio, equipo,
   * directorio, terminar un acceso de soporte); sin él se esconde, no se deshabilita.
   */
  access: Omit<ConfigTabAccess, "canExport">;
  /** Módulos del consultorio (EV0): esconden pestañas sin módulo (solo UI). */
  modules: TenantModule[];
  /** null si no tiene «Configuración» (solo «Planes y pagos»): no ve General. */
  tenant: TenantSettings | null;
  insurers: InsurerRow[];
  services: ServiceRow[];
  team: TeamMemberRow[];
  pending: InvitationRow[];
  practitioners: { id: string; name: string }[];
  customConditions: import("@/lib/conditions").CustomConditionRow[];
  /** Todas las sedes, archivadas incluidas (B3.4). */
  locations: LocationRow[];
  /** Todas las salas, archivadas incluidas (SR-U1): se muestran dentro de cada sede. */
  rooms: RoomRow[];
  scheduleSummary: PractitionerScheduleSummaryRow[];
  /** Plan y uso (`account.billing`). null = la lectura de cupos no lo dejó pasar (se muestra sin el desglose). */
  planUsage: TenantPlanUsageView | null;
  /** PL-3a: Facturación (`getBillingOverview`); null sin `account.billing`. */
  billingOverview?: BillingOverview | null;
  /** PL-3a: precios y cupos de cada plan (catálogo C-PL2) para el drawer de cambio de plan. */
  planChoices?: PlanChoice[];
  vertical?: TenantVertical;
  /** PL-3a: el consultorio está en modo lectura (modo efectivo): «Plan y uso» lo dice. */
  readOnly?: boolean;
  /**
   * BO3-F: Configuración → Accesos de soporte. PL-F1b: la lee cualquier miembro; null = no se pudo leer (el
   * superadmin «como soporte», o el server la rechazó): sin la tarjeta.
   */
  supportSessions: SupportSessionRow[] | null;
  /**
   * BO3-F: el que mira es un superadmin «como soporte». `role` llega como ADMIN (los límites con que el server lo
   * deja gestionar el equipo, lib/invitations.ts) y esto apaga lo que el server no le deja: la vista compartida de la
   * HC y las preferencias personales (su sesión es de solo lectura fuera de Configuración).
   */
  support?: boolean;
  /** `?tab=` de la URL (el mail de soporte abre «Accesos de soporte»). */
  initialTab?: string;
  /**
   * PV (TK-U3): `?nuevo=<motivo>` ya resuelto por la página (`supportDraftFromNuevo`, server): abre «Nuevo mensaje» en
   * Soporte con asunto sugerido y origen. Objeto plano para no sumar lógica al JS inicial de /configuracion.
   */
  initialSupportDraft?: SupportDraft | null;
  /** BO-Z B6: consultorios bloqueados de los que es titular (export desde acá). */
  exportBlocked?: ExportBlockedTenant[];
  /**
   * CT-INT (CF3b, H4): puede bajar el export del consultorio ACTIVO = `account.export` (Titular principal o
   * co-titular), calculado por la página. Reemplaza al `role === "OWNER"`, que no veía al co-titular. Ausente = no.
   */
  exportActive?: boolean;
  /** BO-Z B6: `?tenant=` de la URL (link del mail de pedido de export). */
  exportRequestedTenantId?: string | null;
  /**
   * DIR-3c (C-DIR9): pestaña «Directorio» y especialidades por profesional. null/ausente = `DIRECTORY_MODE=off` o sin
   * «Configuración»: no hay pestaña ni sub-pestaña Especialidades.
   */
  directory?: ConfiguracionDirectoryData | null;
  /**
   * FC-3i (FC-UI-D3): «Mis fichas» del que mira. null/ausente = no es miembro clínico (Secretaria, Facturación, un
   * Titular/Admin que no atiende, soporte): sin pestaña.
   */
  fichas?: { me: FichasPanelMe; backupScope: FichaBackupScope } | null;
  /** FC-3i: logo del consultorio en General (`tenant.sensitive`); null/ausente = sin la tarjeta. */
  logo?: PracticeAssetState | null;
  /** [PP-STAFF1] «Portal del paciente» en General (`tenant.sensitive`); null/ausente = sin la tarjeta. */
  portal?: PortalSettingsView | null;
  /** BC3 AUS-U3: cargo por ausencia y plazos/seña por profesional (General). */
  bookingPolicy?: ConfiguracionBookingPolicyData | null;
  /** TP-3a: «Cobros online» (`tenant.sensitive`). null/ausente = sin pestaña (la Secretaría, Facturación). */
  onlinePayments?: OnlinePaymentsSettingsView | null;
  /** TP-3a: precio de referencia de la vista previa del monto online. */
  previewServicePriceCents?: number | null;
  /** TP-3a: «Mi Mercado Pago» (profesional propio). null/ausente = sin pestaña. */
  myMp?: MpAccountView | null;
  /** TP-3a: `?mp=` con el que volvió el callback de Mercado Pago (solo valores del contrato). */
  mpReturn?: MpConnectReturn | null;
  /**
   * WA-U1: pestaña «WhatsApp» (`tenant.sensitive` con `WHATSAPP_MODE` ≠ off): modo, destino del popup y si conecta
   * (Titular). null/ausente = sin pestaña. Los datos de la cuenta los pide el panel al montar.
   */
  whatsapp?: ConfiguracionWhatsAppData | null;
  /**
   * CF2 (T.C): «Mi agenda» del que mira (mismo gate que «Mis fichas»). null/ausente = sin pestaña (Secretaria,
   * Facturación, un Titular/Admin que no atiende, soporte).
   */
  miAgenda?: ConfiguracionMiAgendaData | null;
  /**
   * CF6d (C-QF-PRF): «Mi perfil» del que mira (todo miembro). null/ausente = sin pestaña (el soporte; tests viejos).
   */
  miPerfil?: ConfiguracionMiPerfilData | null;
  /**
   * CF4 PNU (D-CF4-5/6): «Avisos» de la persona (quien atiende, Titular y co-titular). null/ausente = sin pestaña. Trae
   * su propia clave pública VAPID (del loader).
   */
  avisos?: ConfiguracionAvisosData | null;
  /**
   * @deprecated CF4 PNU: la clave pública VAPID viaja en `avisos.vapidPublicKey` («Este dispositivo» se mudó a
   * «Avisos»). Se ignora; queda para no romper a la página mientras se aplica su handoff.
   */
  webPushPublicKey?: string | null;
  /** CF3 (D-CF3-12): nombre del consultorio para el texto de «Compartir por WhatsApp» de «Mi agenda» (del Actor). */
  clinicName?: string;
};

export function ConfiguracionClient(props: Props) {
  const exportBlocked = props.exportBlocked ?? [];
  // BO5-C: solo el titular; soporte (que llega como ADMIN) nunca baja PHI (plan §19.5). BO-Z B6: también quien es
  // titular de un consultorio suspendido aunque en el activo sea ADMIN (ve solo el botón del suspendido). CT-INT
  // (H4): «titular» = `account.export` (principal o co-titular) por `exportActive`, no por el rol.
  const exportActive = !props.support && !!props.exportActive;
  const canExport = !props.support && (exportActive || exportBlocked.length > 0);
  const directory = props.directory ?? null;
  const sensitive = !!props.access.sensitive;
  const fichas = props.fichas ?? null;
  const onlinePayments = props.onlinePayments ?? null;
  const myMp = props.myMp ?? null;
  const whatsapp = props.whatsapp ?? null;
  const miAgenda = props.miAgenda ?? null;
  const miPerfil = props.miPerfil ?? null;
  const avisos = props.avisos ?? null;
  const access: ConfigTabAccess = {
    ...props.access,
    canExport,
    directory: directory !== null,
    fichas: fichas !== null,
    onlinePayments: onlinePayments !== null,
    myMp: myMp !== null,
    whatsapp: whatsapp !== null,
    miAgenda: miAgenda !== null,
    miPerfil: miPerfil !== null,
    avisos: avisos !== null,
  };
  const visible = visibleConfigTabs(access, props.modules);
  const [tab, setTabRaw] = useState<Tab>(() => initialConfigTab(props.initialTab, visible));
  // B3.4: Servicios/Coberturas de un profesional se editan en línea (no en
  // Drawer); cambiar de pestaña desmonta el editor y perdía lo cargado.
  const [practitionerDirty, setPractitionerDirty] = useState(false);
  // DIR-3c: la descripción pública del Directorio también se edita en línea.
  const [directoryDirty, setDirectoryDirty] = useState(false);
  // FC-3i: honorífico y matrícula de «Mis fichas» también se editan en línea.
  const [fichasDirty, setFichasDirty] = useState(false);
  // TP-3a: la política de «Cobros online» es un formulario en línea (monto, nota).
  const [paymentsDirty, setPaymentsDirty] = useState(false);
  // CF-ZF4 (B18): el tope y las reglas de la agenda de General también se editan en línea.
  const [generalDirty, setGeneralDirty] = useState(false);
  // CF2 (T.C): la anticipación propia y el contacto de «Mi agenda» también se editan en línea.
  const [miAgendaDirty, setMiAgendaDirty] = useState(false);
  // CF6d (C-QF-PRF): la matrícula de «Mi perfil» también se edita en línea (antes estaba en «Mi agenda»).
  const [miPerfilDirty, setMiPerfilDirty] = useState(false);
  // CF3 (SD-C): la frase y la descripción de «Sitio web» también se editan en línea.
  const [siteDirty, setSiteDirty] = useState(false);
  // TP-3a: el aviso de `?mp=` es de la vuelta del callback: se ve una vez, en la pestaña a la que volvió, y se apaga al
  // cambiar de pestaña (volver no lo vuelve a mostrar). Sacarlo de la URL (que un refresh no lo repita) lo hacen las
  // dos pestañas de Mercado Pago al montar (`useDropMpReturnParam`, TP-ZF3): acá era una copia en el JS inicial.
  const [mpReturn, setMpReturn] = useState<MpConnectReturn | null>(props.mpReturn ?? null);
  // PL-3a: «Consultanos» del plan Libre abre Soporte con un mensaje prellenado. TK-U3: también `?nuevo=`.
  const [supportDraft, setSupportDraft] = useState<SupportDraft | null>(props.initialSupportDraft ?? null);
  const confirm = useConfirm();
  // CF5-B: `hash` = la sección de destino (`PathHintLink` → `goTo`, «en [Horarios de Profesionales]»). La URL se
  // actualiza ANTES de montar el panel nuevo: el que interpreta su hash al montar (Profesionales, `subTabFromHash`) ya
  // lo encuentra. En la misma pestaña no hay nada que descartar: solo se va a la sección.
  // CF5-ZF2 (ZB-6): devuelve si se fue (false = el dirty-guard lo frenó), para que `goTo` sepa si mover el foco.
  const setTab = useCallback(
    async (t: Tab, hash?: string | null): Promise<boolean> => {
      if (t === tab) {
        if (hash) {
          replaceConfigUrl(t, hash);
          scrollToConfigHash(hash);
        }
        return true;
      }
      if (
        generalDirty ||
        practitionerDirty ||
        directoryDirty ||
        fichasDirty ||
        paymentsDirty ||
        miAgendaDirty ||
        miPerfilDirty ||
        siteDirty
      ) {
        const where = generalDirty
          ? "General"
          : practitionerDirty
            ? "Profesionales"
            : directoryDirty
              ? "Directorio"
              : fichasDirty
                ? "Mis fichas"
                : miAgendaDirty
                  ? "Mi agenda"
                  : miPerfilDirty
                    ? "Mi perfil"
                    : siteDirty
                    ? "Sitio web"
                    : "Cobros online";
        const ok = await confirm({
          title: "¿Descartar los cambios sin guardar?",
          message: `Tenés cambios sin guardar en ${where}. Si cambiás de pestaña, se pierden.`,
          tone: "danger",
          confirmLabel: "Descartar",
          cancelLabel: "Seguir editando",
        });
        if (!ok) return false;
        setGeneralDirty(false);
        setPractitionerDirty(false);
        setDirectoryDirty(false);
        setFichasDirty(false);
        setPaymentsDirty(false);
        setMiAgendaDirty(false);
        setMiPerfilDirty(false);
        setSiteDirty(false);
      }
      // Que la URL siga a la pestaña: un refresh (o el link copiado) vuelve a la misma. `replaceState` y no el router:
      // cambiar de pestaña no tiene que re-renderizar el server ni sumar entradas al historial.
      replaceConfigUrl(t, hash);
      setTabRaw(t);
      setMpReturn(null);
      if (hash) scrollToConfigHash(hash);
      return true;
    },
    [tab, generalDirty, practitionerDirty, directoryDirty, fichasDirty, paymentsDirty, miAgendaDirty, miPerfilDirty, siteDirty, confirm]
  );
  const can = (t: Tab) => visible.includes(t);
  // CF5-B: lo que usan los `PathHintLink` de los paneles. `canOpen` = la misma visibilidad de la barra: un link a una
  // pestaña que el lector no ve queda como texto (y `goTo` tampoco la abre: no hay panel que montar).
  const visibleKey = visible.join(",");
  const tabNav = useMemo<ConfigTabNav>(() => {
    const open = (t: Tab) => visibleKey.split(",").includes(t);
    return {
      // CF5-ZF2 (ZB-6): con `hash`, `scrollToConfigHash` ya lleva vista y foco a la sección. Sin `hash`, la vista va
      // arriba y el foco a la pestaña activa, un frame después de que se pinte (la barra marca la nueva recién ahí).
      // Solo desde un link: el clic en la barra ya deja el foco en la pestaña y no tiene que mover el scroll.
      goTo: (t, hash) => {
        if (!open(t)) return;
        void setTab(t, hash).then((went) => {
          if (!went || hash) return;
          requestAnimationFrame(() =>
            focusActiveConfigTab({ querySelector: (sel) => document.querySelector<HTMLElement>(sel) }, () => window.scrollTo({ top: 0 }))
          );
        });
      },
      canOpen: open,
    };
  }, [visibleKey, setTab]);
  // «Accesos de soporte»: PL-F1b (decisión de Martin, 16-oct), cualquier miembro, si la página pudo leerlos. Antes
  // era solo Titular y Administrador/a; ahora el filtro es solo el del server (`listSupportSessionsForTenant`).
  const supportAccessVisible = props.supportSessions !== null;
  const overview = props.billingOverview ?? null;
  return (
    // MB-1e: `.page` = el mismo flex de antes + el ancla de los 44 px < 768 (configuracion.module.css).
    <ConfigTabNavProvider value={tabNav}>
    <div className={styles.page}>
      <PageHeader eyebrow="Panel del consultorio" title="Configuración" />

      <TabsBar
        tab={tab}
        setTab={(t) => void setTab(t)}
        access={access}
        modules={props.modules}
        onPreload={preloadConfigTab}
      />

      {tab === "general" && can("general") && props.tenant && (
        <GeneralPanel
          tenant={props.tenant}
          admin={props.access.tenantAdmin}
          sensitive={sensitive}
          support={props.support}
          logo={sensitive ? props.logo ?? null : null}
          portal={sensitive ? props.portal ?? null : null}
          bookingPolicy={sensitive ? props.bookingPolicy ?? null : null}
          // CF3b (ZF4b): quien no ve «Plan y uso» (sin `account.billing`: Admin sin «Planes y pagos», co-titular) lee
          // «pedile al titular que amplíe el plan» en vez de un link a una pestaña que no tiene.
          seesPlan={!!props.access.billing}
          onDirtyChange={setGeneralDirty}
        />
      )}
      {tab === "sedes" && can("sedes") && <LocationsPanel locations={props.locations} rooms={props.rooms} seesPlan={!!props.access.billing} />}
      {tab === "profesionales" && can("profesionales") && (
        <PractitionerPanel
          summary={props.scheduleSummary}
          locations={props.locations}
          rooms={props.rooms}
          onDirtyChange={setPractitionerDirty}
          // T3d-1g: el turnero de cada profesional es lo delicado (el propio se prende desde el menú de perfil).
          team={sensitive ? props.team : undefined}
          sensitive={sensitive}
          specialties={
            directory ? { catalog: directory.specialtyCatalog, byPractitioner: directory.specialtiesByPractitioner } : null
          }
          support={props.support}
          // CF3 PR-U (D-CF3-12): link del turnero de cada profesional en Profesionales.
          turnero={props.tenant ? { slug: props.tenant.slug, clinicName: props.tenant.name } : null}
        />
      )}
      {tab === "servicios" && can("servicios") && (
        <ServicesPanel services={props.services} practitioners={props.practitioners} ownPractitionerId={miAgenda?.practitionerId ?? null} />
      )}
      {tab === "obras-sociales" && can("obras-sociales") && <InsurersPanel insurers={props.insurers} />}
      {tab === "diagnosticos" && can("diagnosticos") && <DiagnosticosPanel conditions={props.customConditions} />}
      {tab === "directorio" && can("directorio") && directory && (
        <DirectoryPanel directory={directory} support={props.support} onDirtyChange={setDirectoryDirty} />
      )}
      {tab === "sitio-web" && can("sitio-web") && <SitePanel onDirtyChange={setSiteDirty} />}
      {tab === "usuarios" && can("usuarios") && (
        <UsersPanel team={props.team} pending={props.pending} viewerRole={props.role} seats={props.planUsage?.seats} />
      )}
      {tab === "plan" && can("plan") && overview && (
        // PL-D11: cambiar de plan pide step-up; `PlanTab` monta el provider del modal del código (o el aviso de 2FA).
        <PlanTab
          usage={props.planUsage}
          overview={overview}
          modules={props.modules}
          choices={props.planChoices ?? []}
          vertical={props.vertical}
          readOnly={!!props.readOnly}
          onContactSales={(draft) => {
            setSupportDraft(draft);
            void setTab("soporte");
          }}
          onGoToBilling={() => void setTab("facturacion")}
        />
      )}
      {tab === "facturacion" && can("facturacion") && overview && <BillingPanel initial={overview} />}
      {tab === "mis-fichas" && can("mis-fichas") && fichas && (
        <FichasPanel
          me={fichas.me}
          backupScope={fichas.backupScope}
          readOnly={!!props.readOnly}
          onDirtyChange={setFichasDirty}
        />
      )}
      {tab === "mi-agenda" && can("mi-agenda") && miAgenda && (
        <MiAgendaPanel
          data={miAgenda}
          readOnly={!!props.readOnly}
          onDirtyChange={setMiAgendaDirty}
          clinicName={props.clinicName ?? ""}
          // CF3: quien tiene «Configuración» ya trae sedes (y salas, con `schedule.configure`) en el loader; sin eso
          // (`tenantAdmin` false → `locations` vacío) el panel las pide al montar la semana.
          agendaCatalog={props.access.tenantAdmin ? { locations: props.locations, rooms: props.rooms } : null}
          // CF4 PNU: la línea «Avisos» cambia de pestaña acá (con el dirty-guard), sin recargar la página.
          onGoToAvisos={can("avisos") ? () => void setTab("avisos") : undefined}
          // CF6d (C-QF-PRF): ídem la línea «Tu foto y tu matrícula están en Mi perfil».
          onGoToPerfil={can("mi-perfil") ? () => void setTab("mi-perfil") : undefined}
        />
      )}
      {tab === "mi-perfil" && can("mi-perfil") && miPerfil && (
        <MiPerfilPanel data={miPerfil} readOnly={!!props.readOnly} onDirtyChange={setMiPerfilDirty} />
      )}
      {tab === "avisos" && can("avisos") && avisos && <AvisosPanel data={avisos} readOnly={!!props.readOnly} />}
      {tab === "cobros-online" && can("cobros-online") && onlinePayments && (
        <MercadoPagoTab
          tab="cobros-online"
          settings={onlinePayments}
          previewServicePriceCents={props.previewServicePriceCents ?? null}
          mpReturn={mpReturn}
          support={props.support}
          onDirtyChange={setPaymentsDirty}
        />
      )}
      {tab === "mercado-pago" && can("mercado-pago") && myMp && (
        <MercadoPagoTab tab="mercado-pago" account={myMp} mpReturn={mpReturn} support={props.support} />
      )}
      {tab === "whatsapp" && can("whatsapp") && whatsapp && <WhatsAppPanel config={whatsapp} support={props.support} />}
      {tab === "archivados" && can("archivados") && (
        // C-ARC2: soporte solo mira; modo lectura tampoco restaura (el server los rechaza igual con `writableError`).
        <ArchivadosPanel readOnly={!!props.readOnly} support={!!props.support} />
      )}
      {tab === "soporte" && can("soporte") && (
        // PL-2d (C-PL11): la pestaña «Soporte» junta los Mensajes con el equipo de la plataforma y los Accesos de soporte.
        // PL-F1b: Mensajes y Accesos para cualquier miembro (antes PL-D20: `tenant.admin || account.billing`).
        <div style={{ display: "grid", gap: 16 }}>
          <SupportMessagesPanel
            support={props.support}
            draft={supportDraft}
            onDraftUsed={() => {
              setSupportDraft(null);
              // TK-U3: el borrador ya está en el Drawer; sin `nuevo` en la URL un refresh no lo vuelve a abrir.
              try {
                const url = new URL(window.location.href);
                if (url.searchParams.has("nuevo")) {
                  url.searchParams.delete("nuevo");
                  window.history.replaceState(window.history.state, "", url);
                }
              } catch {
                /* sin history: el borrador vale igual */
              }
            }}
          />
          {supportAccessVisible && (
            // T3d-1g (#27): terminar un acceso es `tenant.sensitive`; el soporte (que lo tiene en `SUPPORT_CAPS`) no se
            // termina a sí mismo desde acá (la action también lo corta: sale con «Salir de soporte»).
            <SupportAccessPanel sessions={props.supportSessions ?? []} canEnd={sensitive && !props.support} />
          )}
        </div>
      )}
      {tab === "exportar" && can("exportar") && (
        <ExportPanel
          blocked={exportBlocked}
          requestedTenantId={props.exportRequestedTenantId}
          showActive={exportActive}
        />
      )}
    </div>
    </ConfigTabNavProvider>
  );
}

function replaceConfigUrl(t: Tab, hash?: string | null): void {
  try {
    window.history.replaceState(window.history.state, "", configTabLocation(window.location.href, t, hash));
  } catch {
    /* sin history: la pestaña vale igual */
  }
}
