"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { getPatientBookingsAll } from "@/lib/patients";
import { getPatientPlanBalances, getPatientPlans } from "@/lib/plans-read";
import { getPatientClinicalSummary } from "@/lib/clinical-notes-read";
import type { PatientClinicalHome, PatientClinicalSummary } from "@/lib/clinical-notes-types";
import { EvolucionesView, type DeepLinkBooking } from "@/components/patients/profile/views/evoluciones-view";
import { HC_HOME_COPY } from "@/components/fichas/fichas-copy";
import type {
  PatientCore,
  PatientAdminCore,
  PatientBookingSummary,
  PatientBookingFull,
  PatientOfficeNoteField,
} from "@/lib/patients-types";
import type { PatientPlanBalances, PlanDTO } from "@/lib/plans-read-types";
import type { Capability } from "@/lib/capabilities";
import type { ContactPaymentLinkInput } from "@/components/patients/contact-actions-logic";
import type { Role } from "@prisma/client";
import { formatARS } from "@/lib/format";
import { isProfileTabAllowed, type TenantModule } from "@/lib/tenant-modules";
import {
  HC_TAB,
  PLANS_TAB,
  normalizeProfileTab,
  profileTabHref,
  stripPlanIntentParams,
} from "@/lib/plans-deeplink-params";
import type { ProfilePlanIntent } from "@/lib/plans-deeplink";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { useToast } from "@/components/ui/toast";
import {
  PatientHero,
  PatientAdminHero,
  PatientPhoneAction,
  HERO_FLAG_COPY,
  heroSexText,
  type HeroNextBookingData,
} from "@/components/patients/profile/hero";
import { TabsBar } from "@/components/patients/profile/tabs-bar";
import {
  heroPlanChips,
  planUiPermissions,
  type PlanEditorRequest,
  type PlanEditorSaved,
} from "@/components/planes/plan-editor-types";
import { PhoneLabelsProvider, usePhoneLabel, type PhoneLabels } from "@/components/patients/profile/phone-labels";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Detail, Grid2, Section } from "@/components/patients/profile/ui";
import {
  PROFILE_TABS,
  type InsurerOption,
  type PatientWithRelations,
  type PractitionerOption,
  type Tab,
} from "@/components/patients/profile/types";

/**
 * S22b: el editor único de Planes (C10) se monta UNA vez en el shell y se
 * carga recién cuando alguien lo pide (`next/dynamic`, sin SSR): son ~1.300
 * líneas (form, horario, tabla de preview) que la mayoría de las visitas a una
 * ficha no usa. Las superficies (PlanCard, Sesiones, Resumen, hero) solo piden
 * abrirlo con `onOpenEditor(PlanEditorRequest)`.
 */
const PlanEditorDrawer = dynamic(
  () => import("@/components/planes/plan-editor-drawer").then((m) => m.PlanEditorDrawer),
  { ssr: false, loading: () => null }
);

/**
 * P3.Z (gate de bundle de ES3): las pestañas que no se ven al abrir la ficha
 * van lazy. La PlanCard arrastra los diálogos de edición y la tabla de preview
 * (plata, cantidad, renovación) y `/pacientes/[id]` pasó de 194 a 241 kB gz
 * con todo eager; Resumen y Turnos (las de entrada) siguen estáticas.
 */
function TabLoading() {
  return <div aria-busy="true" style={{ minHeight: 120 }} />;
}

/**
 * PF1.1 (C-PF2): un loader por pestaña, compartido entre `dynamic()` y la precarga. `TabsBar` llama
 * `preloadProfileTab` en `pointerenter`/`focus` de la pestaña: el `import()` ya está en vuelo (o resuelto) cuando
 * llega el click, y el skeleton casi no se ve. Turnos pasa a diferida también (antes estática porque la usa la ficha
 * administrativa): sigue con SSR, así un `?tab=turnos` pinta igual en el primer render, pero sale del chunk de la
 * ficha cuando se entra por Resumen (la mayoría de las visitas).
 *
 * FC-3d (§24.2 hallazgo 4, §24.9): se invierte cuál es estática. La HC es la pestaña de entrada con `clinical.read` y
 * el composer tiene que pintarse desde el SSR sin esperar un chunk (lo tipeado antes de hidratar no se pierde), así
 * que `EvolucionesView` es import estático; Resumen pasa a diferida CON SSR (es la de entrada sin `clinical.read`:
 * sigue pintando en el primer render). `check-bundle-budget` no cuenta los chunks de `next/dynamic`: el guard
 * `tests/unit/hc-first-load-guard.test.ts` fija que Resumen no vuelva al first load.
 */
const TAB_LOADERS = {
  resumen: () => import("@/components/patients/profile/views/resumen-view"),
  turnos: () => import("@/components/patients/profile/views/turnos-view"),
  actividad: () => import("@/components/patients/activity-view"),
  archivos: () => import("@/components/patients/archivos-view"),
  sesiones: () => import("@/components/patients/profile/views/sesiones-view"),
  planes: () => import("@/components/patients/profile/views/plan-view"),
  antec: () => import("@/components/patients/profile/views/antecedentes-view"),
  fact: () => import("@/components/patients/profile/views/facturacion-view"),
} satisfies Partial<Record<Tab, () => Promise<unknown>>>;

/** Precarga el chunk de una pestaña (sin await: un fallo de red se reintenta solo al montar). */
export function preloadProfileTab(t: Tab): void {
  const load = (TAB_LOADERS as Partial<Record<Tab, () => Promise<unknown>>>)[t];
  if (load) void load().catch(() => {});
}

/**
 * PP-STAFF2 (D-PP-19): «Ejercicios compartidos» (fuera del plan). Diferido y sin SSR: lee su lista con una action al
 * montar y trae zod (prescripción), el Drawer y la búsqueda de la biblioteca, que no tienen que pesar en el first load
 * de la ficha (≈173 de 180 kB).
 */
const ExerciseSharesPanel = dynamic(
  () => import("@/components/patients/profile/exercise-shares-panel").then((m) => m.ExerciseSharesPanel),
  { ssr: false, loading: () => null }
);
const ResumenView = dynamic(() => TAB_LOADERS.resumen().then((m) => m.ResumenView), { loading: TabLoading });
const TurnosView = dynamic(() => TAB_LOADERS.turnos().then((m) => m.TurnosView), { loading: TabLoading });
const ActivityView = dynamic(() => TAB_LOADERS.actividad().then((m) => m.ActivityView), { loading: TabLoading });
const ArchivosView = dynamic(() => TAB_LOADERS.archivos().then((m) => m.ArchivosView), { loading: TabLoading });
const SesionesView = dynamic(() => TAB_LOADERS.sesiones().then((m) => m.SesionesView), { loading: TabLoading });
const PlanView = dynamic(() => TAB_LOADERS.planes().then((m) => m.PlanView), { loading: TabLoading });
const AntecedentesView = dynamic(() => TAB_LOADERS.antec().then((m) => m.AntecedentesView), { loading: TabLoading });
const FacturacionView = dynamic(() => TAB_LOADERS.fact().then((m) => m.FacturacionView), { loading: TabLoading });

/** Tamaño de página de turnos del perfil (Turnos + Facturación). */
const BOOKINGS_PAGE = 100;

/** Copy del deep-link (C10): prefill roto/viejo y "nuevo" sin permiso. */
export const PROFILE_PLAN_COPY = {
  prefillInvalid: "El link traía datos del plan que ya no son válidos: completalos en el editor.",
  cannotCreate: "No tenés permiso para crear planes para este paciente.",
  plansUnavailable: "Los planes de tratamiento no están disponibles para tu tipo de consultorio.",
  loadFailed: "No pudimos cargar los planes. Probá de nuevo.",
} as const;

// ─── Helpers puros (testeados en tests/unit/render/patient-profile-plans) ────

/**
 * Pestañas del perfil completo que permite el consultorio (enmienda EV0 de
 * S22b: `isProfileTabAllowed` + rol). El rol ya se resolvió antes: el perfil
 * completo solo se monta con acceso `full`; la Secretaria/BILLING van a
 * `PatientAdminProfile` (Datos y Turnos).
 *
 * EV2-3a: «Evoluciones» exige además `clinical.read` del MIEMBRO (no del consultorio): un Titular sin agenda o un
 * Administrador/a pueden tener acceso `full` a la ficha y no tienen HC (PL-1, §20.17). Falla cerrado: sin el flag, no
 * está.
 *
 * CZ-HCU (HCR-U-FILE-H2): «Archivos» también. Desde BC2 un archivo es HC por registro (C-HCR2): sin `clinical.read` el
 * server no devuelve ninguno y la pestaña quedaba visible y siempre vacía (Titular sin agenda, Administrador/a).
 */
export function profileTabsFor(
  modules: ReadonlySet<TenantModule>,
  opts: { clinicalRead?: boolean } = {}
): Tab[] {
  return PROFILE_TABS.filter(
    (t) => isProfileTabAllowed(t, modules) && ((t !== "evoluciones" && t !== "archivos") || opts.clinicalRead === true)
  );
}

/**
 * Pestaña inicial del viewer (FC-3d, §24.7): la historia clínica si la tiene (módulo + `clinical.read`), si no
 * Resumen. Es también la que la URL no escribe (`profileTabHref`).
 */
export function defaultProfileTab(allowed: readonly Tab[]): Tab {
  return allowed.includes(HC_TAB) ? HC_TAB : "resumen";
}

/**
 * `?tab=` → pestaña inicial. Normaliza el alias (`plan` → `planes`, `hc` → `evoluciones`) y cae a la inicial del
 * viewer (`defaultProfileTab`) si no hay `?tab=`, si la pestaña no existe o si el consultorio/miembro no la tiene (un
 * link a `?tab=planes` en un consultorio General no abre una pestaña oculta). Sin `tab`, un `?turno=` abre la HC
 * porque la HC ya es la inicial (FC-3d: el deep link de la ficha vale sin `tab`, `profileNoteBookingId`).
 */
export function resolveProfileTab(raw: string | null | undefined, allowed: readonly Tab[]): Tab {
  const t = normalizeProfileTab(raw);
  return t && (allowed as readonly string[]).includes(t) ? (t as Tab) : defaultProfileTab(allowed);
}

/**
 * Qué plan muestra Resumen cuando el paciente tiene varios (heredado de
 * P0-S02u-perfil, ahora sobre `PlanDTO`):
 *   - `focusPlan`: el ACTIVE más reciente por `createdAt` (no depende del orden
 *     en que llegue la lista); si no hay, el último plan (se muestra con su
 *     estado, nunca como vigente). Los archivados no cuentan.
 *   - `otherActiveCount`: los otros ACTIVE, para el "+N".
 *   - `sessionCount`: sesiones vivas (no archivadas) de los planes no
 *     archivados, el badge de la pestaña Sesiones.
 */
/**
 * ¿El paciente tiene obra social de verdad? (P3.Z, F2 H2.) Solo con una
 * cobertura vinculada al catálogo del consultorio y que no sea "Particular":
 * un nombre libre sin `insurerId` cobra como particular (ver `Coverage`).
 * La PlanCard lo usa para el "Sin autorización vigente" (falla cerrado).
 */
export function isInsured(
  coverage: { insurerId: string | null; insurerRef?: { isParticular: boolean } | null } | null | undefined
): boolean {
  return !!coverage?.insurerId && coverage.insurerRef?.isParticular !== true;
}

export function pickProfilePlans(plans: readonly PlanDTO[]) {
  const live = plans.filter((p) => p.archivedAt == null);
  const byRecent = [...live].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  const actives = byRecent.filter((p) => p.status === "ACTIVE");
  const focusPlan = actives[0] ?? byRecent[0] ?? null;
  const otherActiveCount = Math.max(actives.length - 1, 0);
  const sessionCount = live.reduce(
    (acc, p) => acc + p.sessions.filter((s) => s.state !== "archived").length,
    0
  );
  return { focusPlan, otherActiveCount, sessionCount, livePlanCount: live.length };
}

export type PatientProfileProps = {
  /**
   * CF6d (C-QF-NOTE2/5): la página pasa el core `full` entero, que trae la vista de la «Nota del consultorio»
   * (`PatientFullCore`). Opcional en el tipo: los fixtures de `PatientCore` de los tests no la necesitan.
   */
  patientCore: PatientCore & Partial<PatientOfficeNoteField>;
  recentBookings: PatientBookingSummary[];
  billableCount: number;
  insurers?: InsurerOption[];
  practitioners?: PractitionerOption[];
  canReassign?: boolean;
  /** Capabilities del actor (array: viaja de Server a Client Component). */
  capabilities?: readonly Capability[];
  role?: Role | null;
  /** `getPatientPlans({patientId})` (data) del server; `[]` sin el módulo `planes`. */
  initialPlans?: PlanDTO[];
  /** `getPatientPlanBalances` (data) del server; `null` sin el módulo o si falló. */
  initialPlanBalances?: PatientPlanBalances | null;
  /** Error de `getPatientPlans` en el server (se muestra en la pestaña). */
  initialPlansError?: string | null;
  /** `?tab=` crudo (la página lo parsea con `parseProfilePlanParams`). */
  initialTab?: string | null;
  /** Intención de Planes del deep-link (C10). Se consume una vez y se limpia la URL. */
  planIntent?: ProfilePlanIntent;
  /**
   * FC-2b/FC-3d: la «clinical home» de la tx 3 (`getPatientClinicalHome`; null sin módulo o sin `clinical.read`). El
   * `summary` es el contador de la pestaña y «Última ficha» de Resumen; el resto va a `EvolucionesView` (primera
   * página, candidatos del composer y deep link: sin fetch al montar).
   */
  clinicalHome?: PatientClinicalHome | null;
  /**
   * FC-3d: usuario + consultorio del viewer (`actor.tenantId`/`actor.userId`): alcance del borrador en memoria del
   * composer y de la carpeta de respaldo. Solo con la HC (la página lo manda junto con `clinicalHome`).
   */
  viewerScope?: { tenantId: string; userId: string } | null;
  /** EV2-3a: `canWriteClinicalNotes(caps, "full", actor.practitionerId)`; solo esconde «Nueva evolución». */
  canWriteNotes?: boolean;
  /** EV2-3a: `?turno=` del deep link de evoluciones (`clinicalNoteDeepLink`) y el turno si es de este paciente. */
  noteBookingId?: string | null;
  noteBooking?: DeepLinkBooking | null;
  /**
   * T3d-1u (handoff H2 de T3c-1c): profesional del VIEWER (`actor.practitionerId`), para que Facturación muestre el
   * toggle de copago solo donde el server lo acepta (`canCollectCopago`: un profesional cobra sus turnos).
   */
  viewerPractitionerId?: string | null;
  /**
   * TP-3f2/TP-3z: el consultorio cobra online (`mpConnectMode() !== "off"`, lo decide la página sin sentencias). Sin
   * esto Facturación no monta la card «Links de pago».
   */
  onlinePayments?: boolean;
  /** WA-U3: el consultorio manda avisos por WhatsApp (la página, sin sentencias con `off`). */
  whatsappActive?: boolean;
  /** GA WA2 (D-WA2-11): pista de «Editar paciente» con los avisos activados por defecto. */
  whatsappConsentDefault?: boolean;
  /** GA WA2 · ZF3: teléfonos ya formateados en el server (`patientPhoneLabels`): el parser no viaja al navegador. */
  phoneLabels?: PhoneLabels;
  /**
   * MB2-PAC (C-MB2-SCR): el próximo turno real que ya carga el loader (`nextBooking`, CF3); lo pinta el hero del
   * celular. Opcional: sin él el hero no muestra la fila.
   */
  nextBooking?: HeroNextBookingData | null;
  /** CF6d (C-QF-NOTE5): `!actor.support && writableError(actor) === null`, calculado en la página. */
  canEditOfficeNote?: boolean;
};

export function PatientProfile({
  patientCore,
  recentBookings,
  billableCount,
  insurers = [],
  practitioners = [],
  canReassign = false,
  capabilities = [],
  role = null,
  initialPlans = [],
  initialPlanBalances = null,
  initialPlansError = null,
  initialTab = null,
  planIntent = { kind: "none" },
  clinicalHome = null,
  viewerScope = null,
  canWriteNotes = false,
  noteBookingId = null,
  noteBooking = null,
  viewerPractitionerId = null,
  onlinePayments = false,
  whatsappActive = false,
  whatsappConsentDefault = false,
  phoneLabels = {},
  nextBooking = null,
  canEditOfficeNote = false,
}: PatientProfileProps) {
  const modules = useTenantModules();
  const toast = useToast();
  const plansEnabled = modules.has("planes");
  const caps = useMemo(() => new Set<Capability>(capabilities), [capabilities]);
  const billingAccess = useMemo(
    () => ({ capabilities, practitionerId: viewerPractitionerId }),
    [capabilities, viewerPractitionerId]
  );
  const clinicalRead = caps.has("clinical.read");
  const allowedTabs = useMemo(
    () => profileTabsFor(modules.list, { clinicalRead }),
    [modules.list, clinicalRead]
  );
  const [tab, setTabState] = useState<Tab>(() => resolveProfileTab(initialTab, allowedTabs));
  const notesEnabled = allowedTabs.includes(HC_TAB);
  const defaultTab = defaultProfileTab(allowedTabs);

  // FC-3d (§24.7): la pestaña elegida queda en la URL con `replaceState` (sin navegación ni re-render del server): un
  // refresh o un link copiado vuelven a la misma pestaña. Va en el handler y no en un efecto sobre `tab`, así el
  // primer render (que ya vino de la URL) no reescribe nada y el `stripPlanIntentParams` del deep link no compite.
  const setTab = useCallback(
    (next: Tab) => {
      setTabState(next);
      try {
        window.history.replaceState(window.history.state, "", profileTabHref(window.location.href, next, defaultTab));
      } catch {
        // Sin history (tests, navegadores raros): la pestaña cambia igual, solo no queda en la URL.
      }
    },
    [defaultTab]
  );

  // FC-3d: punto de «borrador sin guardar» en la pestaña de la HC. Lo prende/apaga el composer (`onDirtyChange`). No
  // se apaga al salir de la pestaña: el borrador sigue en memoria (FC-3c) y el punto es lo que avisa que está ahí.
  const [hcDirty, setHcDirty] = useState(false);
  const onHcDirtyChange = useCallback((dirty: boolean) => setHcDirty(dirty), []);

  // ── Evoluciones (EV2-3a): resumen del server; se relee después de cada escritura de la pestaña ─────────────
  const [summary, setSummary] = useState<PatientClinicalSummary | null>(
    notesEnabled ? (clinicalHome?.summary ?? null) : null
  );
  const summarySeq = useRef(0);
  const reloadSummary = useCallback(async () => {
    if (!notesEnabled) return;
    const seq = ++summarySeq.current;
    try {
      const r = await getPatientClinicalSummary(patientCore.id);
      if (seq === summarySeq.current) setSummary(r);
    } catch (e) {
      // Queda el resumen anterior: el contador puede atrasar uno hasta la próxima visita, nada más.
      console.error("getPatientClinicalSummary failed", e);
    }
  }, [notesEnabled, patientCore.id]);
  const openEvoluciones = useCallback(() => {
    if (notesEnabled) setTab(HC_TAB);
  }, [notesEnabled, setTab]);

  // ── Permisos de Planes (solo esconden; la barrera es el server) ──────────
  const permissions = useMemo(
    () =>
      planUiPermissions({
        caps,
        // El perfil completo solo se monta con acceso `full` (page.tsx).
        access: "full",
        role,
        plansModule: plansEnabled,
        templatesModule: modules.has("plantillas"),
      }),
    [caps, role, plansEnabled, modules]
  );
  // H1 de S22f: el título del plan es HC → full + `clinical.read`.
  const showPlanTitles = caps.has("clinical.read");

  // ── Planes y saldos (S14). Sin el módulo no se piden ni se guardan. ──────
  const [plans, setPlans] = useState<PlanDTO[]>(plansEnabled ? initialPlans : []);
  const [planBalances, setPlanBalances] = useState<PatientPlanBalances | null>(
    plansEnabled ? initialPlanBalances : null
  );
  const [plansError, setPlansError] = useState<string | null>(plansEnabled ? initialPlansError : null);
  const [plansLoading, setPlansLoading] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [focusProgramId, setFocusProgramId] = useState<string | null>(
    planIntent.kind === "program" ? planIntent.programId : null
  );
  // Una respuesta vieja (dos recargas seguidas, o el toggle de archivados) no
  // pisa a una más nueva.
  const plansSeq = useRef(0);
  const balancesSeq = useRef(0);

  const reloadBalances = useCallback(async () => {
    if (!plansEnabled) return;
    const seq = ++balancesSeq.current;
    try {
      const r = await getPatientPlanBalances({ patientId: patientCore.id });
      if (seq !== balancesSeq.current) return;
      // Si falla, queda el saldo anterior: Turnos/Facturación siguen sin agrupar mal.
      if (r.ok) setPlanBalances(r.data);
    } catch (e) {
      console.error("getPatientPlanBalances failed", e);
    }
  }, [plansEnabled, patientCore.id]);

  const reloadPlans = useCallback(
    async (opts: { includeArchived?: boolean } = {}) => {
      if (!plansEnabled) return;
      const includeArchived = opts.includeArchived ?? showArchived;
      const seq = ++plansSeq.current;
      setPlansLoading(true);
      try {
        const [r] = await Promise.all([
          getPatientPlans({ patientId: patientCore.id, includeArchived }),
          reloadBalances(),
        ]);
        if (seq !== plansSeq.current) return;
        if (r.ok) {
          setPlans(r.data);
          setPlansError(null);
        } else {
          setPlansError(r.error);
        }
      } catch (e) {
        console.error("getPatientPlans failed", e);
        if (seq === plansSeq.current) setPlansError(PROFILE_PLAN_COPY.loadFailed);
      } finally {
        if (seq === plansSeq.current) setPlansLoading(false);
      }
    },
    [plansEnabled, patientCore.id, showArchived, reloadBalances]
  );

  const onShowArchivedChange = useCallback(
    (show: boolean) => {
      setShowArchived(show);
      void reloadPlans({ includeArchived: show });
    },
    [reloadPlans]
  );

  // Lazy slice: the full bookings list is only needed for Turnos/Facturación.
  // While not loaded, `recentBookings` (5 rows) covers Resumen's "próxima
  // cita" card. The first time the user opens either tab we fetch the first
  // page and cache it in component state for the rest of the session.
  const [bookingsAll, setBookingsAll] = useState<PatientBookingFull[] | null>(null);
  const [loadingBookings, setLoadingBookings] = useState(false);
  // A2a-S08: el server pagina (`{ rows, hasMore, nextCursor }`). Antes la
  // lista se cortaba en 100 sin aviso y Facturación "perdía" turnos viejos.
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  // Both the Facturación and Turnos tabs work off the same full bookings
  // list — fetched once on the first open of either, cached for the session.
  //
  // NOTE: `loadingBookings` is deliberately NOT a dependency. Setting it
  // inside the effect would re-run the effect, fire this cleanup
  // (`cancelled = true`) before the fetch resolves, and silently drop the
  // result → "Cargando" forever. We gate on `bookingsAll === null` instead.
  const needsBookings = tab === "fact" || tab === "turnos";
  useEffect(() => {
    if (!needsBookings || bookingsAll !== null) return;
    let cancelled = false;
    setLoadingBookings(true);
    getPatientBookingsAll(patientCore.id, BOOKINGS_PAGE)
      .then((page) => {
        if (cancelled) return;
        setBookingsAll(page.rows);
        setNextCursor(page.hasMore ? page.nextCursor : null);
      })
      .catch((e) => {
        console.error("getPatientBookingsAll failed", e);
        // Fall back to an empty list so the tab shows "sin turnos" instead
        // of hanging on the loading skeleton.
        if (!cancelled) setBookingsAll([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingBookings(false);
      });
    return () => {
      cancelled = true;
    };
  }, [needsBookings, bookingsAll, patientCore.id]);

  const loadMoreBookings = useCallback(async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await getPatientBookingsAll(patientCore.id, BOOKINGS_PAGE, nextCursor);
      // Dedupe por id: un patch optimista o un turno nuevo no duplica filas.
      setBookingsAll((prev) => {
        const seen = new Set((prev ?? []).map((b) => b.id));
        return [...(prev ?? []), ...page.rows.filter((b) => !seen.has(b.id))];
      });
      setNextCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      console.error("getPatientBookingsAll (más) failed", e);
      setMoreError("No pudimos cargar más turnos. Probá de nuevo.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, patientCore.id]);

  // Optimistic in-place patch of a booking after a mutation (status change,
  // payment confirmation) so both tabs reflect it instantly without a refetch.
  const patchBooking = useCallback((id: string, partial: Partial<PatientBookingFull>) => {
    setBookingsAll((prev) => (prev ? prev.map((b) => (b.id === id ? { ...b, ...partial } : b)) : prev));
  }, []);
  const dropBooking = useCallback((id: string) => {
    setBookingsAll((prev) => (prev ? prev.filter((b) => b.id !== id) : prev));
  }, []);
  // Rollback del borrado optimista de TurnosView (el server lo rechazó: cobro
  // registrado, lock vencido). Se re-inserta en el orden del server
  // (`scheduledFor desc`): Turnos ordena al render, pero Facturación no.
  const restoreBooking = useCallback((row: PatientBookingFull) => {
    setBookingsAll((prev) => {
      if (!prev || prev.some((x) => x.id === row.id)) return prev;
      return [...prev, row].sort((a, b) => +new Date(b.scheduledFor) - +new Date(a.scheduledFor));
    });
  }, []);

  /**
   * Después de una escritura de Planes: recarga planes + saldos y descarta la
   * lista de turnos cacheada (crear, generar, mover o cancelar un plan crea y
   * cancela turnos); se vuelve a pedir la próxima vez que se abra Turnos o
   * Facturación.
   */
  const onPlansChanged = useCallback(() => {
    setBookingsAll(null);
    setNextCursor(null);
    void reloadPlans();
  }, [reloadPlans]);

  // ── Editor único (C10) ────────────────────────────────────────────────────
  const [editorReq, setEditorReq] = useState<PlanEditorRequest | null>(null);
  const openEditor = useCallback(
    (req: PlanEditorRequest) => {
      if (!plansEnabled) return;
      // Handoff S18: en `generate` va SIEMPRE el `patientId` (la Secretaria no
      // tiene `getPlanDetail` para deducirlo). En esta ficha todo pedido es de
      // este paciente, así que se completa en cualquier modo.
      setEditorReq({ ...req, patientId: req.patientId ?? patientCore.id });
    },
    [plansEnabled, patientCore.id]
  );
  const closeEditor = useCallback(() => setEditorReq(null), []);
  const onEditorSaved = useCallback(
    (saved: PlanEditorSaved) => {
      setEditorReq(null);
      setFocusProgramId(saved.programId);
      setTab(PLANS_TAB);
      onPlansChanged();
    },
    [onPlansChanged, setTab]
  );
  const openPlan = useCallback(
    (programId: string) => {
      if (!plansEnabled) return;
      setFocusProgramId(programId);
      setTab(PLANS_TAB);
    },
    [plansEnabled, setTab]
  );

  // ── Deep-link (C10): se consume UNA vez y se limpia la URL ────────────────
  // `?tab=planes&programa=` ya entró como `focusProgramId` inicial; `nuevo=1`
  // abre el editor. `stripPlanIntentParams` saca `programa/nuevo/turno/prefill`
  // (conserva `tab`) para que un refresh o "atrás" no lo vuelva a disparar
  // (mismo patrón que `/agenda?new=1`).
  const intentConsumed = useRef(false);
  useEffect(() => {
    if (intentConsumed.current) return;
    intentConsumed.current = true;
    if (planIntent.kind === "none") return;
    try {
      window.history.replaceState(window.history.state, "", stripPlanIntentParams(window.location.href));
    } catch {
      // Sin history (tests, navegadores raros): el intent igual se consume una vez.
    }
    if (!plansEnabled) {
      toast.info(PROFILE_PLAN_COPY.plansUnavailable);
      return;
    }
    if (planIntent.kind !== "new") return;
    if (planIntent.prefillInvalid) toast.warning(PROFILE_PLAN_COPY.prefillInvalid);
    if (!permissions.manage) {
      toast.error(PROFILE_PLAN_COPY.cannotCreate);
      return;
    }
    const prefill = planIntent.prefill ?? undefined;
    openEditor({
      mode: "create",
      patientId: patientCore.id,
      prefill,
      fromBookingId: planIntent.fromBookingId ?? prefill?.fromBookingId,
      templateId: prefill?.templateId,
      discipline: prefill?.discipline,
    });
    // Solo al montar: el intent es de la URL con la que se entró.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Synthesize the composite shape used by sub-views. The `bookings` field
  // swaps between recent (initial) and full (after Turnos/Facturación opens).
  const patient: PatientWithRelations = useMemo(
    () => ({
      ...patientCore,
      bookings: bookingsAll ?? recentBookings,
    }),
    [patientCore, bookingsAll, recentBookings]
  );
  // FC-3i1: lo que la tarjeta de ficha necesita para compartir y para el respaldo (memo: el contexto de la HC no cambia
  // cuando cambian los turnos).
  const hcPatientContact = useMemo(
    () => ({ email: patientCore.email, firstName: patientCore.firstName, lastName: patientCore.lastName, dni: patientCore.documentId }),
    [patientCore.email, patientCore.firstName, patientCore.lastName, patientCore.documentId]
  );

  const { focusPlan, otherActiveCount, sessionCount, livePlanCount } = useMemo(
    () => pickProfilePlans(plans),
    [plans]
  );
  const heroChips = useMemo(() => (plansEnabled ? heroPlanChips(plans) : []), [plansEnabled, plans]);
  // El diagnóstico sale del paciente y de ningún otro lado. PF1.1 (D6 de VX0-b): antes caía al título del plan
  // («Plan Sesión kinésica · obra social · 6 sesiones» leído como diagnóstico); sin dato, Resumen dice «Sin
  // diagnóstico cargado» y ofrece cargarlo (abre «Editar paciente» del hero).
  const diagnosisName = patientCore.diagnosisTitle ?? null;
  const [editPatientRequest, setEditPatientRequest] = useState(0);
  const requestEditPatient = useCallback(() => setEditPatientRequest((n) => n + 1), []);
  const age = patient.dateOfBirth
    ? Math.floor((Date.now() - +patient.dateOfBirth) / (365.25 * 86_400_000))
    : null;
  const coverage = patient.coverages[0];

  return (
    <PhoneLabelsProvider labels={phoneLabels}>
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <PatientHero
        patient={patient}
        age={age}
        coverageLabel={coverage ? `${coverage.insurer}${coverage.planName ? " " + coverage.planName : ""}` : "Particular"}
        plans={heroChips}
        plansEnabled={plansEnabled}
        onOpenPlan={openPlan}
        insurers={insurers}
        practitioners={practitioners}
        canReassign={canReassign}
        editRequest={editPatientRequest}
        whatsappActive={whatsappActive}
        whatsappConsentDefault={whatsappConsentDefault}
        // Handoff de CF-MAIL. Pedía `role === "OWNER" || role === "ADMIN" || caps.has("tenant.admin")`, pero el guard
        // PL-1b congela las comparaciones de rol (el rol solo ya no dice qué puede alguien): mismo corte por capabilities
        // del MIEMBRO (`account.owner` = Titular; `tenant.admin` = Admin con «Configuración» o delegado).
        canSeeEmailReason={caps.has("account.owner") || caps.has("tenant.admin")}
        // CF3 (SH-U): link de pago desde el menú del teléfono (a quién, con el mismo filtro que `createPaymentLink`).
        capabilities={capabilities}
        viewerPractitionerId={viewerPractitionerId}
        nextBooking={nextBooking}
        // CF6d (C-QF-NOTE5): la nota va aparte de `patient` (que es el tipo de las pestañas: ninguna la lee).
        officeNoteView={patientCore.officeNoteView ?? null}
        canEditOfficeNote={canEditOfficeNote}
      />

      <TabsBar
        active={tab}
        onChange={setTab}
        onPreload={preloadProfileTab}
        only={allowedTabs}
        marks={notesEnabled && hcDirty ? { evoluciones: HC_HOME_COPY.draftDot } : undefined}
        counts={{
          evoluciones: summary?.liveCount,
          turnos: bookingsAll?.length,
          sesiones: sessionCount,
          planes: livePlanCount,
          // Use the cheap aggregate count for the Facturación badge —
          // accurate even before the full bookings list is loaded.
          fact: billableCount,
        }}
      />

      {/* PF1.1 (C-PF1.2): la entrada de la pestaña es CSS (`.k-page-in`, re-montada por `key`), no framer: con
          `initial={{ opacity: 0 }}` el SSR pintaba la vista inicial invisible hasta hidratar, y framer arrastraba
          su runtime al chunk de la ficha. Solo opacidad y 120 ms (sin `transform`, ver globals.css: un transform
          ancla los `position: fixed` de la vista al wrapper). Se pierde la salida (`mode="wait"`): la vista nueva
          entra sin esperar a la vieja. `prefers-reduced-motion` la apaga. */}
      <div key={tab} className="k-page-in">
          {tab === "resumen" && (
            <ResumenView
              patient={patient}
              plan={plansEnabled ? focusPlan : null}
              otherActiveCount={otherActiveCount}
              diagnosisName={diagnosisName}
              permissions={permissions}
              onOpenEditor={openEditor}
              onOpenPlan={openPlan}
              clinicalSummary={notesEnabled ? summary : null}
              onOpenEvoluciones={notesEnabled ? openEvoluciones : undefined}
              onEditPatient={requestEditPatient}
            />
          )}
          {/* PP-STAFF2: `canShareExercises` = acceso `full` (esta vista ya lo es) + módulo `ejercicios`. Se arma acá con
              `modules.has` para no traer `lib/exercise-share-types` (zod) al first load; la action lo vuelve a chequear. */}
          {tab === "resumen" && modules.has("ejercicios") && <ExerciseSharesPanel patientId={patient.id} />}
          {tab === HC_TAB && notesEnabled && (
            <EvolucionesView
              patientId={patient.id}
              canWrite={canWriteNotes}
              deepLinkBookingId={noteBookingId}
              deepLinkBooking={noteBooking}
              onChanged={reloadSummary}
              // FC-3d: la tx 3 del perfil (primera página, candidatos del composer y deep link) llega del SSR: la vista
              // no lee nada al montar (§24.2 hallazgo 3). Con la pestaña montada, `clinicalHome` nunca es undefined
              // (la página siempre lo manda; null = la lectura negó el acceso → rechazo genérico).
              clinicalHome={clinicalHome}
              patientName={`${patient.firstName} ${patient.lastName}`}
              patientContact={hcPatientContact}
              viewerPractitionerId={viewerPractitionerId}
              viewerScope={viewerScope}
              onDirtyChange={onHcDirtyChange}
            />
          )}
          {tab === "turnos" && (
            <TurnosView
              patientId={patient.id}
              bookings={bookingsAll}
              loading={loadingBookings}
              patchBooking={patchBooking}
              dropBooking={dropBooking}
              restoreBooking={restoreBooking}
              plansEnabled={plansEnabled}
              plans={plans}
              planBalances={planBalances}
              showPlanTitles={showPlanTitles}
              patientFirstName={patient.firstName}
              // CF5-P: cancelar / marcar ausente / borrar un turno cambia «Sesión n de N» y el saldo del plan; los
              // planes y saldos son copia en estado (la revalidación no los toca): se recargan después de un éxito.
              onChanged={() => void reloadPlans()}
              // BC4 ARC-U-AG (C-ARC2): «Archivar» por fila solo con `agenda.operateAll` o el turno propio con acceso
              // full (sin el gate se ofrecía en todas y el server rebotaba los ajenos con BASIC_ACCESS_ERROR).
              archiveGate={{ operateAll: caps.has("agenda.operateAll"), viewerPractitionerId: viewerPractitionerId ?? null }}
              // ARC-U-AG-H2: el [Deshacer] deja el turno CANCELLED con un `updatedAt` que el cliente no conoce; se
              // descarta la lista y el efecto de arriba la vuelve a pedir (sin esto la próxima escritura daba «cambiado»).
              onBookingsStale={() => {
                setBookingsAll(null);
                setNextCursor(null);
              }}
            />
          )}
          {tab === "sesiones" && (
            <SesionesView
              patient={patient}
              plans={plans}
              permissions={permissions}
              onOpenEditor={openEditor}
              onOpenPlan={openPlan}
            />
          )}
          {tab === "planes" && plansEnabled && (
            <PlanView
              patientId={patient.id}
              plans={plans}
              permissions={permissions}
              focusProgramId={focusProgramId}
              loading={plansLoading}
              error={plansError}
              onOpenEditor={openEditor}
              onChanged={onPlansChanged}
              showArchived={showArchived}
              onShowArchivedChange={onShowArchivedChange}
              insured={isInsured(coverage)}
            />
          )}
          {tab === "archivos" && (
            // BC2 W3 (U-FILE, C-HCR10): subir = HC PROPIA (`clinicalWriteError` del server: `full` + profesional del
            // actor). `clinical.read` para que un rol sin HC no vea el botón; `ArchivosView` falla cerrado sin el prop.
            <ArchivosView patientId={patient.id} canUpload={Boolean(viewerPractitionerId) && caps.has("clinical.read")} />
          )}
          {tab === "antec" && <AntecedentesView patient={patient} />}
          {tab === "fact" && (
            <FacturacionView
              patientName={`${patient.firstName} ${patient.lastName}`}
              bookings={bookingsAll}
              loading={loadingBookings}
              patchBooking={patchBooking}
              plansEnabled={plansEnabled}
              plans={plans}
              planBalances={planBalances}
              showPlanTitles={showPlanTitles}
              onBillingChanged={reloadBalances}
              billingAccess={billingAccess}
              patientId={patient.id}
              onlinePayments={onlinePayments}
              linkPractitioners={practitioners}
              // CF5-UIM: imputar o reintegrar un pago de Mercado Pago cambia turnos en el server (destino pagado o con
              // seña, origen fuera de Facturación, turno reabierto): se descarta la lista y se vuelve a pedir con planes y saldos.
              onBookingsChanged={onPlansChanged}
            />
          )}
          {tab === "actividad" && <ActivityView patientId={patient.id} />}
      </div>

      {needsBookings && bookingsAll && nextCursor && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            flexWrap: "wrap",
            fontSize: 12,
            color: "var(--navy-500)",
          }}
        >
          <span>
            Mostrando los últimos {bookingsAll.length} turnos. Hay más anteriores.
          </span>
          <Button
            variant="ghost"
            onClick={loadMoreBookings}
            disabled={loadingMore}
            style={{ fontSize: 12, padding: "6px 12px" }}
          >
            {loadingMore ? "Cargando…" : "Ver más"}
          </Button>
          {moreError && <span style={{ color: "var(--danger-fg)" }}>{moreError}</span>}
        </div>
      )}

      {plansEnabled && editorReq && (
        <PlanEditorDrawer
          {...editorReq}
          open
          onClose={closeEditor}
          onSaved={onEditorSaved}
          permissions={permissions}
        />
      )}
    </div>
    </PhoneLabelsProvider>
  );
}


// ─────────────────────────────────────────────────────────────────────────────
// P0-S07v · Perfil administrativo (nivel `admin`, PD-13 / Planes E1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pestañas del perfil administrativo: datos, turnos y cobros, nada clínico. T3d-1u (plan §23.4): «Facturación» se suma
 * para que la Secretaria y Facturación cobren desde la ficha (antes solo desde /sala o el turno).
 */
export const ADMIN_PROFILE_TABS = ["resumen", "turnos", "fact"] as const satisfies readonly Tab[];
type AdminTab = (typeof ADMIN_PROFILE_TABS)[number];

export type AdminBookingsPage = {
  rows: PatientBookingFull[];
  hasMore: boolean;
  nextCursor: string | null;
};

/**
 * Lo que ve un rol sin `clinical.read` (Secretaria/ASSISTANT, BILLING) en la
 * ficha de un paciente: datos (contacto, cobertura, emergencia, a cargo de
 * quién) y turnos con su estado de cobro. **Nunca** HC: sin Evolución, Plan,
 * Sesiones, Seguimiento, Antecedentes, Archivos ni Actividad (PD-13).
 *
 * Antes de S07v la página mandaba todo lo que no fuera `full` a la vista básica
 * ("Sin acceso"), y la Secretaria no veía ni el teléfono del paciente que tenía
 * que llamar.
 *
 * Decisiones:
 *  - Es un componente aparte de `PatientProfile` (no flags adentro): recibe
 *    `PatientAdminCore`, que no tiene campos clínicos, y no importa ninguna
 *    vista de HC en su árbol de render.
 *  - Los turnos llegan de `getPatientBookingsAll` (S07sp lo habilita para
 *    `admin` con título/descripción/notas redactados). Igual, esta tabla no
 *    renderiza esos campos: si el server los mandara por error, no se ven.
 *  - T3d-1u: con `patients.editAdmin` (Secretaria, Admin) el hero ofrece
 *    «Editar datos» (contacto, cobertura, copago propio; nunca notas ni
 *    diagnóstico) y la pestaña «Facturación» es la `FacturacionView` real con
 *    los toggles que el viewer puede usar (`billingAccess`). Operar un turno
 *    (estado, reprogramar, cancelar) sigue en la agenda: cada fila de Turnos
 *    tiene "Ver en agenda".
 *  - S22b (handoff H1 de S22f): la tabla de turnos es la misma `TurnosView` del
 *    perfil completo en modo `admin` (antes era una copia, `AdminTurnosView`).
 *    Con el módulo `planes` agrupa por plan con la proyección administrativa
 *    de `getPatientPlans` (sin título: `showPlanTitles` queda en false) y el
 *    saldo del server.
 */
export function PatientAdminProfile({
  patient,
  initialBookings,
  canBook,
  initialTab = "resumen",
  plans = null,
  planBalances: initialPlanBalances = null,
  capabilities = [],
  viewerPractitionerId = null,
  insurers = [],
  onlinePayments = false,
  whatsappActive = false,
  whatsappConsentDefault = false,
  phoneLabels = {},
  canEditOfficeNote = false,
}: {
  patient: PatientAdminCore;
  initialBookings: AdminBookingsPage;
  /** `agenda.operateAll` (Secretaria sí, BILLING no): muestra "Agregar turno". */
  canBook: boolean;
  initialTab?: AdminTab;
  /** `getPatientPlans` (proyección `admin`, sin títulos); `null` sin el módulo `planes`. */
  plans?: PlanDTO[] | null;
  /** `getPatientPlanBalances` (data); `null` sin el módulo `planes`. */
  planBalances?: PatientPlanBalances | null;
  /** T3d-1u: capabilities del MIEMBRO (`memberCapabilitiesForActor`, las mismas que chequea el server). */
  capabilities?: readonly Capability[];
  /** T3d-1u: `actor.practitionerId` (Facturación: `canCollectCopago`). */
  viewerPractitionerId?: string | null;
  /** T3d-1u: obras sociales activas para «Editar datos» (la página las pide solo con `patients.editAdmin`). */
  insurers?: InsurerOption[];
  /** TP-3f2/TP-3z: el consultorio cobra online (la card «Links de pago» de Facturación). */
  onlinePayments?: boolean;
  /** WA-U3: consentimiento de WhatsApp en «Editar datos». */
  whatsappActive?: boolean;
  /** GA WA2 (D-WA2-11): pista de «Editar paciente» con los avisos activados por defecto. */
  whatsappConsentDefault?: boolean;
  /** GA WA2 · ZF3: teléfonos ya formateados en el server (`patientPhoneLabels`): el parser no viaja al navegador. */
  phoneLabels?: PhoneLabels;
  /** CF6d (C-QF-NOTE5): la nota la edita todo el que abre el perfil (no es `patients.editAdmin`); lo calcula la página. */
  canEditOfficeNote?: boolean;
}) {
  const plansEnabled = useTenantModules().has("planes");
  const canEdit = capabilities.includes("patients.editAdmin");
  const billingAccess = useMemo(
    () => ({ capabilities, practitionerId: viewerPractitionerId }),
    [capabilities, viewerPractitionerId]
  );
  const [tab, setTab] = useState<AdminTab>(initialTab);
  const [bookings, setBookings] = useState<PatientBookingFull[]>(initialBookings.rows);
  // Facturación patchea la fila después de cada toggle (estado de cobro, medio, `updatedAt` del lock) y Turnos/Datos
  // leen la misma lista: el «Copago pendiente» de Datos baja apenas se cobra.
  const patchBooking = useCallback((id: string, partial: Partial<PatientBookingFull>) => {
    setBookings((prev) => prev.map((b) => (b.id === id ? { ...b, ...partial } : b)));
  }, []);
  // El saldo de cada plan es del server (P7): después de un cobro se vuelve a pedir, como en el perfil completo.
  const [planBalances, setPlanBalances] = useState<PatientPlanBalances | null>(initialPlanBalances);
  // CF3 (SH-U): link de pago desde el teléfono: los profesionales de sus turnos (como Facturación sin lista explícita,
  // `linkPractitionerOptions`); el filtro por `collect`/`collectOwn` lo aplica el panel diferido.
  const phonePaymentLink = useMemo(
    () => ({
      practitioners: bookings.map((b) => ({ id: b.practitionerId, name: b.practitionerName })),
      capabilities,
      viewerPractitionerId,
    }),
    [bookings, capabilities, viewerPractitionerId]
  );
  const balancesSeq = useRef(0);
  const reloadBalances = useCallback(async () => {
    if (!plansEnabled) return;
    const seq = ++balancesSeq.current;
    try {
      const r = await getPatientPlanBalances({ patientId: patient.id });
      if (seq === balancesSeq.current && r.ok) setPlanBalances(r.data);
    } catch (e) {
      // Queda el saldo anterior hasta la próxima visita.
      console.error("getPatientPlanBalances (admin) failed", e);
    }
  }, [plansEnabled, patient.id]);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialBookings.hasMore ? initialBookings.nextCursor : null
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const loadMore = useCallback(async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await getPatientBookingsAll(patient.id, BOOKINGS_PAGE, nextCursor);
      setBookings((prev) => {
        const seen = new Set(prev.map((b) => b.id));
        return [...prev, ...page.rows.filter((b) => !seen.has(b.id))];
      });
      setNextCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      console.error("getPatientBookingsAll (más, admin) failed", e);
      setMoreError("No pudimos cargar más turnos. Probá de nuevo.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, patient.id]);
  // CF5-UIM: después de imputar o reintegrar un pago de Mercado Pago los turnos cambiaron en el server: primera página
  // de nuevo (como el perfil completo, que descarta la lista). Si falla, queda la lista anterior.
  const reloadBookings = useCallback(async () => {
    try {
      const page = await getPatientBookingsAll(patient.id, BOOKINGS_PAGE);
      setBookings(page.rows);
      setNextCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      console.error("getPatientBookingsAll (recarga, admin) failed", e);
    }
    void reloadBalances();
  }, [patient.id, reloadBalances]);

  return (
    <PhoneLabelsProvider labels={phoneLabels}>
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <PatientAdminHero
        patient={patient}
        canBook={canBook}
        canEdit={canEdit}
        insurers={insurers}
        whatsappActive={whatsappActive}
        whatsappConsentDefault={whatsappConsentDefault}
        paymentLink={phonePaymentLink}
        canEditOfficeNote={canEditOfficeNote}
      />

      <TabsBar
        active={tab}
        onChange={(t) => setTab(t as AdminTab)}
        onPreload={preloadProfileTab}
        only={ADMIN_PROFILE_TABS}
        labels={{ resumen: "Datos" }}
        counts={{ turnos: bookings.length, fact: bookings.filter(isBillable).length }}
      />

      {tab === "resumen" && (
        <AdminDatosView
          patient={patient}
          bookings={bookings}
          partial={nextCursor !== null}
          canEdit={canEdit}
          phonePaymentLink={phonePaymentLink}
        />
      )}
      {tab === "turnos" && (
        <TurnosView
          admin
          patientId={patient.id}
          bookings={bookings}
          loading={false}
          patchBooking={patchBooking}
          dropBooking={() => {}}
          plansEnabled={plansEnabled}
          plans={plansEnabled ? plans : null}
          planBalances={plansEnabled ? planBalances : null}
          patientFirstName={patient.firstName}
        />
      )}
      {tab === "fact" && (
        <FacturacionView
          patientName={`${patient.firstName} ${patient.lastName}`}
          bookings={bookings}
          loading={false}
          patchBooking={patchBooking}
          plansEnabled={plansEnabled}
          plans={plansEnabled ? plans : null}
          planBalances={plansEnabled ? planBalances : null}
          // Proyección admin: el grupo muestra la disciplina, nunca el título del plan (HC).
          showPlanTitles={false}
          onBillingChanged={reloadBalances}
          billingAccess={billingAccess}
          patientId={patient.id}
          onlinePayments={onlinePayments}
          onBookingsChanged={() => void reloadBookings()}
        />
      )}

      {(tab === "turnos" || tab === "fact") && nextCursor && (
        <div
          role="status"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            flexWrap: "wrap",
            fontSize: 12,
            color: "var(--navy-500)",
          }}
        >
          <span>Mostrando los últimos {bookings.length} turnos. Hay más anteriores.</span>
          <Button
            variant="ghost"
            onClick={loadMore}
            disabled={loadingMore}
            style={{ fontSize: 12, padding: "6px 12px" }}
          >
            {loadingMore ? "Cargando…" : "Ver más"}
          </Button>
          {moreError && <span style={{ color: "var(--danger-fg)" }}>{moreError}</span>}
        </div>
      )}
    </div>
    </PhoneLabelsProvider>
  );
}


/** Mismo criterio que Facturación: solo los turnos que efectivamente facturan. */
function isBillable(b: PatientBookingFull) {
  return b.status === "CONFIRMED" || b.status === "COMPLETED";
}

/** `dateOfBirth` es fecha civil (excepción de AGENTS §4): se lee el ISO, sin TZ. */
function formatDob(d: Date | string) {
  const [y, m, day] = new Date(d).toISOString().slice(0, 10).split("-");
  return `${day}/${m}/${y}`;
}

function AdminDatosView({
  patient,
  bookings,
  partial,
  canEdit,
  phonePaymentLink = null,
}: {
  patient: PatientAdminCore;
  bookings: PatientBookingFull[];
  /** Hay turnos más viejos sin cargar: el total de cobro es parcial. */
  partial: boolean;
  /** `patients.editAdmin`: el viewer edita los datos desde «Editar datos». */
  canEdit: boolean;
  /** CF3 (SH-U): el mismo menú del teléfono que el hero (link de pago incluido). */
  phonePaymentLink?: ContactPaymentLinkInput | null;
}) {
  const unpaid = bookings.filter((b) => isBillable(b) && b.paymentStatus !== "PAID");
  const unpaidCents = unpaid.reduce((s, b) => s + b.copagoCents, 0);
  const cov = patient.coverage;
  const phoneLabel = usePhoneLabel();
  return (
    <Card glass style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
      <Grid2>
        <Section title="Contacto">
          <Grid2>
            <Detail label="Teléfono">
              {/* CF3 (D-CF3-8, SH-U): el teléfono abre el menú de contacto (diferido), como en el hero. */}
              <PatientPhoneAction
                patientId={patient.id}
                patientName={`${patient.firstName} ${patient.lastName}`}
                phone={patient.phone}
                paymentLink={phonePaymentLink}
              />
            </Detail>
            <Detail label="Email">{patient.email ?? "—"}</Detail>
            {/* ZB-19: la Secretaria veía Sexo y los otros contactos solo en el hero (que en el celular los esconde), y el
                DNI vacío como «—» en vez de la marca «Falta DNI» que usa el resto de la app. Copy del hero (no de
                `lib/patient-import/copy`, que arrastraría todo el copy de Importar al bundle de la ficha). */}
            {patient.otherPhones.length > 0 && (
              <Detail label="Otros teléfonos">
                {patient.otherPhones.map((ph) => (
                  <div key={ph}>{phoneLabel(ph)}</div>
                ))}
              </Detail>
            )}
            {patient.otherEmails.length > 0 && (
              <Detail label="Otros emails">
                {patient.otherEmails.map((em) => (
                  <div key={em}>{em}</div>
                ))}
              </Detail>
            )}
            <Detail label="DNI">{patient.documentId ?? HERO_FLAG_COPY.missingDni}</Detail>
            {/* HF-PASS (M42e): el pasaporte es opcional y casi nadie lo tiene: solo se muestra cargado (sin «—» de más). */}
            {patient.passport && <Detail label="Pasaporte">{patient.passport}</Detail>}
            <Detail label="Nacimiento">{patient.dateOfBirth ? formatDob(patient.dateOfBirth) : "—"}</Detail>
            <Detail label="Sexo">{heroSexText(patient.sex) ?? "—"}</Detail>
          </Grid2>
        </Section>
        <Section title="Cobertura">
          {cov ? (
            <Grid2>
              <Detail label="Obra social">{cov.insurer}</Detail>
              <Detail label="Plan">{cov.planName ?? "—"}</Detail>
              <Detail label="N° de afiliado">{cov.memberId ?? "—"}</Detail>
            </Grid2>
          ) : (
            <span style={{ fontSize: 13, color: "var(--navy-700)" }}>Particular (sin obra social)</span>
          )}
        </Section>
        <Section title="Contacto de emergencia">
          {patient.emergency.length === 0 ? (
            <span style={{ fontSize: 13, color: "var(--navy-500)" }}>Sin contacto de emergencia cargado.</span>
          ) : (
            patient.emergency.map((e, i) => (
              <div key={i} style={{ fontSize: 13, color: "var(--navy-900)" }}>
                <strong>{e.name}</strong>
                {e.relation ? <span style={{ color: "var(--navy-500)" }}> · {e.relation}</span> : null}
                <div className="k-mono" style={{ fontSize: 12, color: "var(--navy-700)" }}>{e.phone}</div>
              </div>
            ))
          )}
        </Section>
        <Section title="Turnos y cobros">
          <Grid2>
            <Detail label="Próximo turno">
              <span style={{ fontSize: 13 }}>
                {patient.nextBookingAt
                  ? new Date(patient.nextBookingAt).toLocaleString("es-AR", {
                      weekday: "short",
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                      hourCycle: "h23",
                      timeZone: "America/Argentina/Buenos_Aires",
                    })
                  : "Sin turnos agendados"}
              </span>
            </Detail>
            <Detail label={partial ? "Copago pendiente (turnos cargados)" : "Copago pendiente"}>
              <span style={{ fontSize: 13 }}>
                {unpaid.length === 0
                  ? "Nada pendiente"
                  : `${formatARS(unpaidCents)} · ${unpaid.length} ${unpaid.length === 1 ? "turno" : "turnos"}`}
              </span>
            </Detail>
          </Grid2>
        </Section>
      </Grid2>
      <p style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>
        Profesional a cargo: <strong>{patient.assignedPractitionerName ?? "Consultorio común"}</strong>.{" "}
        {/* T3d-1u: antes decía que los datos y los cobros los actualizaba el profesional; desde T3 la recepción edita
            los datos y la cobertura, y la Secretaria y Facturación cobran desde la pestaña Facturación. */}
        {canEdit
          ? // ZB-12 (BC2): la HC es de cada autor (C-HCR2), no «del profesional a cargo».
            "La historia clínica la escribe cada profesional que lo atiende y no se ve desde acá."
          : "Los datos del paciente los actualiza la recepción o el profesional a cargo."}
      </p>
    </Card>
  );
}
