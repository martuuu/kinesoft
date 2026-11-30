"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { AnimatePresence } from "framer-motion";
import { useTweaks } from "@/components/layout/tweaks-context";
import { useToast } from "@/components/ui/toast";
import { useOptionalConfirm } from "@/components/ui/confirm-dialog";
import { useNavigate } from "@/hooks/use-navigate";
import { toARDateKey } from "@/lib/datetime-ar";
import { dayWindow, instantAt } from "@/lib/availability/day";
import {
  DEFAULT_AGENDA_VISIBILITY,
  agendaPlanScopeStorageKey,
  agendaVisibilityStorageKey,
  applyAgendaVisibility,
  countHidden,
  countPlanScope,
  hasTickingPaymentHold,
  hiddenCountLabel,
  parseAgendaPlanScope,
  parseAgendaVisibility,
  planScopeHighlight,
  planScopeOf,
  serializeAgendaPlanScope,
  type AgendaPlanScope,
  type AgendaVisibility,
} from "@/lib/agenda-filters";
import {
  buildPractitionerColumns,
  OTHERS_COLUMN_ID,
  practitionerInitials,
  practitionerOrder,
  type LayoutRange,
  type MinuteWindow,
} from "@/lib/agenda-layout";
import {
  capOfFromAvailability,
  layoutBlocks,
  rangesForDay,
  type AgendaAvailability,
  type AgendaBlockView,
  type AgendaBootstrapProps,
} from "@/lib/availability-actions-types";
import { getAgendaAvailability } from "@/lib/availability-actions";
import { listAgendaBookings } from "@/lib/bookings";
import { useRealtime } from "@/components/providers/realtime-provider";
import { LiveIndicator } from "@/components/realtime/live-indicator";
import { BookingFlashContext } from "./grid/booking-card";
import { AgendaHideContext } from "./grid/hide-cancelled";
import { MoneyViewerContext } from "./grid/money-viewer-context";
import { canCollectCopago } from "@/lib/capabilities";
import { updateAgendaViewPrefs } from "@/lib/preferences";
// [GA-LOAD-BX1] Los VALORES de las prefs de la agenda salen de `lib/agenda-view-prefs` (liviano); de
// `preferences-constants` solo tipos: un import de valor de ahí mete el catálogo y `DEFAULT_PREFERENCES` al first load.
import { DEFAULT_AGENDA_VIEW_PREFS, toggleFavoritePractitioner } from "@/lib/agenda-view-prefs";
import type { AgendaMode, AgendaViewPrefs } from "@/lib/preferences-constants";
import {
  agendaHref,
  aggregateDayLock,
  applyAgendaFilters,
  availableAgendaModes,
  availabilityMatches,
  blockedRows,
  canOpenDayLock,
  capabilitySet,
  changedBookingIds,
  createRefetchCoalescer,
  FLASH_MS,
  messagesTouchRange,
  OWN_ACTION_QUIET_MS,
  pruneBookingOverrides,
  remoteFlashIds,
  weekFetchRange,
  countByPractitioner,
  countByRoom,
  countInsurerAccessHidden,
  dayLockInitialScope,
  dayViewFor,
  effectiveInsurerFilter,
  effectiveRoomFilter,
  insurerAccessHiddenLabel,
  isDayScoped,
  mergeBookingOverrides,
  openOnParamChange,
  roomsInScope,
  scopeHeadingOf,
  segmentOf,
  shiftDayKey,
  shiftMonthDay,
  showModeToggle,
  showInsurerFilter,
  showPractitionerInitials,
  showRoomOnCards,
  viewForSegment,
  visiblePractitioners,
  weekDayKeys,
  type AgendaFilterContext,
  type AgendaFilters,
  type AgendaView,
  type AggregatedDayLock,
  type SelectionSource,
  type ViewSegment,
} from "@/lib/agenda-client-state";
import type { DayLockState } from "@/lib/availability/types";
import type { AgendaMonthSummary } from "@/lib/agenda-month-types";
import type { ReceptionCollect } from "./reception/reception-collect";
import { sameHighlight, toggleHighlight, type AgendaHighlight } from "@/lib/agenda-highlight";
import type { Discipline } from "@/lib/plans-constants";
import {
  agendaGridZoom,
  expandPlanFields,
  serviceDisciplineMap,
  withArchivedRooms,
  zoomChoicePatch,
  type BookingDTO,
} from "./agenda-utils";
import { agendaRowToDTO } from "@/lib/agenda-wire";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { AgendaToolbar } from "./agenda-toolbar";
import { AGENDA_MODE_OPTIONS, ModeToggle } from "./mode-toggle";
import { LocationFilter } from "./location-filter";
import { DayLockButton } from "./day-lock/day-lock-button";
import { TimelineView } from "./views/timeline-view";
import { adjacentVisibleDay, createSwipeTracker } from "@/lib/agenda-swipe";
import viewStyles from "./views/views.module.css";
import { SsrHold } from "./views/ssr-hold";
import { agendaViewChunks, agendaViewChunksReady, type AgendaViewChunk } from "./views/view-chunks";

// ── Bundle de /agenda (handoff de B4.3, integrador final de B-pre) ─────────
// Con B4/B5 el first load de /agenda pasó de 183,8 a 238 kB gz (presupuesto
// 180). Lo que NO está en el camino inicial va en chunks aparte:
//   • modal de turno (y con él SlotPicker, SessionsMode, BlockMode), drawer de
//     edición y diálogo del candado: solo se abren con un click → `ssr: false`
//     y se precargan en idle (`prefetchAgendaChunks`) para que el primer
//     click no espere la red;
//   • vistas Recepción y Por profesional: son un modo entre cinco. Con SSR
//     (default) la vista inicial igual llega renderizada y su chunk se precarga
//     desde el HTML; las demás vistas no pagan su JS.
// Medido con `npm run perf:bundle` (ver reporte del integrador final).
const BookingModal = dynamic(() => import("./booking-modal").then((m) => m.BookingModal), { ssr: false });
const BookingDrawer = dynamic(() => import("./booking-drawer").then((m) => m.BookingDrawer), { ssr: false });
// [HF-HIDE] La confirmación y la escritura de la X «No mostrar» (`useSaveAction` + la action) fuera del first load. CON SSR (default), a
// propósito: la action solo la alcanza este chunk y uno `ssr: false` puede no quedar en el manifiesto (lección CF-RT).
const HideCancelledRun = dynamic(() => import("./grid/hide-cancelled-run").then((m) => m.default));
const DayLockDialog = dynamic(() => import("./day-lock/day-lock-dialog").then((m) => m.DayLockDialog), {
  ssr: false,
});
const ReceptionView = dynamic(() => import("./reception/reception-view").then((m) => m.ReceptionView));
const PractitionerDayView = dynamic(() =>
  import("./views/practitioner-day-view").then((m) => m.PractitionerDayView<BookingDTO>)
);
// SR-U6: la vista "Por sala" (con su layout) y el filtro de sala solo existen
// en consultorios con salas (el cliente vivo no tiene): fuera del first load,
// como Recepción y Por profesional. Con SSR (default) la vista inicial igual
// llega renderizada.
const RoomDayPanel = dynamic(() => import("./views/room-day-panel").then((m) => m.RoomDayPanel));
const RoomFilter = dynamic(() => import("./room-filter").then((m) => m.RoomFilter));
// AS-0d (mbz-roomfilter-cls): mismo patrón que las vistas. Sin `SsrHold`, un re-render del padre antes de que llegue el
// chunk borraba el HTML del server del filtro (chips que desaparecen y vuelven = CLS).
let roomFilterModule: typeof import("./room-filter") | undefined;
const loadRoomFilter = () => import("./room-filter").then((m) => void (roomFilterModule = m));
// PF1-Z (D-PF-B): Semana y Lista también fuera del first load (con SSR: si es la vista inicial llega renderizada y su
// chunk se precarga desde el HTML). Día es la vista por defecto; con esto /agenda baja de 180,9 a ≤ 180 kB gz. Se
// precargan en idle (`prefetchAgendaChunks`) para que el cambio de vista no espere red.
const WeekGridView = dynamic(() => import("./views/week-grid-view").then((m) => m.WeekGridView));
const ListView = dynamic(() => import("./views/list-view").then((m) => m.ListView));
// MB-1a: la Semana del celular (lista por día) en su chunk; con SSR, si la vista inicial es Semana llega renderizada.
const WeekDayList = dynamic(() => import("./views/week-day-list").then((m) => m.WeekDayList));
// CF2 (D-CF2-7, brief A.4): la vista Mes en su chunk y CON SSR (default de `next/dynamic`). Con SSR el módulo entra al
// grafo del server de /agenda y `getAgendaMonthSummary` ("use server") queda registrada en el manifiesto de actions
// (lección CF-RT: una action que solo alcanza un chunk `ssr:false` puede no registrarse y la llamada falla en prod).
const MonthView = dynamic(() => import("./views/month-view").then((m) => m.MonthView));
// MB-Z-F2: los mismos `import()` de las vistas (el bundler los deduplica con los de `dynamic()`), para saber CUÁNDO
// llegó cada chunk y tener el módulo a mano. Hasta entonces `SsrHold` deja quieto el HTML del server (CLS, ver
// `views/view-chunks.ts`). Ya cargado, el cliente dibuja el componente directo (`preferLoaded`): pasar por el
// `React.lazy` de `next/dynamic` recién ahí volvería a suspender un tick (su `import()` es otra promesa) y mostraría
// el `fallback={null}` justo en el cambio, el mismo salto que se quiere evitar.
type ViewModules = {
  practitioner?: typeof import("./views/practitioner-day-view");
  room?: typeof import("./views/room-day-panel");
  "week-grid"?: typeof import("./views/week-grid-view");
  "week-list"?: typeof import("./views/week-day-list");
  list?: typeof import("./views/list-view");
  reception?: typeof import("./reception/reception-view");
  month?: typeof import("./views/month-view");
};
/** Módulos de vista ya cargados en esta pestaña (el registro del bundler también es por página). */
const viewModules: ViewModules = {};
const VIEW_CHUNK_LOADERS: Record<AgendaViewChunk, () => Promise<unknown>> = {
  practitioner: () => import("./views/practitioner-day-view").then((m) => void (viewModules.practitioner = m)),
  room: () => import("./views/room-day-panel").then((m) => void (viewModules.room = m)),
  "week-grid": () => import("./views/week-grid-view").then((m) => void (viewModules["week-grid"] = m)),
  "week-list": () => import("./views/week-day-list").then((m) => void (viewModules["week-list"] = m)),
  list: () => import("./views/list-view").then((m) => void (viewModules.list = m)),
  reception: () => import("./reception/reception-view").then((m) => void (viewModules.reception = m)),
  month: () => import("./views/month-view").then((m) => void (viewModules.month = m)),
};
const loadedViewChunks = new Set<AgendaViewChunk>();
function loadViewChunks(chunks: readonly AgendaViewChunk[]): Promise<void> {
  return Promise.all(
    chunks.map((c) =>
      VIEW_CHUNK_LOADERS[c]().then(() => {
        loadedViewChunks.add(c);
      })
    )
  ).then(() => undefined);
}
/** En el server, `next/dynamic` (SSR); en el cliente, el módulo ya cargado sin Suspense (si no está, `next/dynamic`). */
function preferLoaded<P extends object>(Dyn: ComponentType<P>, pick: () => ComponentType<P> | undefined): ComponentType<P> {
  function PreferLoaded(props: P) {
    const Loaded = typeof window === "undefined" ? undefined : pick();
    return Loaded ? <Loaded {...props} /> : <Dyn {...props} />;
  }
  return PreferLoaded;
}
const ReceptionViewC = preferLoaded(ReceptionView, () => viewModules.reception?.ReceptionView);
const PractitionerDayViewC = preferLoaded(PractitionerDayView, () =>
  viewModules.practitioner ? viewModules.practitioner.PractitionerDayView<BookingDTO> : undefined
);
const RoomDayPanelC = preferLoaded(RoomDayPanel, () => viewModules.room?.RoomDayPanel);
const WeekGridViewC = preferLoaded(WeekGridView, () => viewModules["week-grid"]?.WeekGridView);
const ListViewC = preferLoaded(ListView, () => viewModules.list?.ListView);
const WeekDayListC = preferLoaded(WeekDayList, () => viewModules["week-list"]?.WeekDayList);
const MonthViewC = preferLoaded(MonthView, () => viewModules.month?.MonthView);
const RoomFilterC = preferLoaded(RoomFilter, () => roomFilterModule?.RoomFilter);
// [AS-2o] Select de obra social: mismo patrón que `RoomFilter` (SSR + `SsrHold` + `preferLoaded`). Solo existe con ≥1
// obra social no Particular; diferido para no sumar al first load de /agenda (T3: delta ≤ +0,6 kB por sesión).
const InsurerFilter = dynamic(() => import("./insurer-filter").then((m) => m.InsurerFilter));
let insurerFilterModule: typeof import("./insurer-filter") | undefined;
const loadInsurerFilter = () => import("./insurer-filter").then((m) => void (insurerFilterModule = m));
const InsurerFilterC = preferLoaded(InsurerFilter, () => insurerFilterModule?.InsurerFilter);
// [AS-0z] T3a-0z3: la leyenda «Turnos: De plan · Sueltos» (solo módulo `planes`, abajo de la página) y los chips de
// profesional (solo multi-profesional) salen del first load de /agenda con el mismo patrón que `RoomFilter`: SSR
// (llegan en el HTML del server, su chunk se precarga desde ahí), `SsrHold` deja quieto ese HTML hasta que el chunk
// está (sin CLS) y, cargado, se dibujan directo (`preferLoaded`). Medido standalone min+gz: chips ~1,5 kB, leyenda
// ~0,9 kB. `ModeToggle` (~0,8 kB) queda estático: su `AGENDA_MODE_OPTIONS` arma las opciones en el render de acá y
// diferirlo obligaba a tocar `mode-toggle.tsx` por poco.
// Trade-off aceptado (como `RoomFilter`): hasta que llega el chunk el HTML del server se ve pero no responde (decenas
// de ms; el `import()` arranca en el primer effect).
const PlanLegend = dynamic(() => import("./plan-legend").then((m) => m.PlanLegend));
let planLegendModule: typeof import("./plan-legend") | undefined;
const loadPlanLegend = () => import("./plan-legend").then((m) => void (planLegendModule = m));
const PlanLegendC = preferLoaded(PlanLegend, () => planLegendModule?.PlanLegend);
const PractitionerChips = dynamic(() => import("./practitioner-chips").then((m) => m.PractitionerChips));
let practitionerChipsModule: typeof import("./practitioner-chips") | undefined;
const loadPractitionerChips = () => import("./practitioner-chips").then((m) => void (practitionerChipsModule = m));
const PractitionerChipsC = preferLoaded(PractitionerChips, () => practitionerChipsModule?.PractitionerChips);
// [MB2-AG] E10: la tira de días solo se ve en escritorio alto (`.stripWrap`, ≥ 1024 × 900); en el resto la reemplaza
// el selector de día. Sale del first load de /agenda con el mismo patrón (SSR + `SsrHold` + `preferLoaded`): las hojas
// y el selector nuevos costaban ~2 kB y /agenda no puede pasar 178,5 (medido: 178,8 con la tira estática).
const WeekStrip = dynamic(() => import("./views/week-strip").then((m) => m.WeekStrip));
let weekStripModule: typeof import("./views/week-strip") | undefined;
const loadWeekStrip = () => import("./views/week-strip").then((m) => void (weekStripModule = m));
const WeekStripC = preferLoaded(WeekStrip, () => weekStripModule?.WeekStrip);
const weekStripLoaded = () => !!weekStripModule;
/** `true` cuando el chunk está (o falló la red: se suelta igual, como las vistas). `load` tiene que ser estable. */
function useChunkReady(enabled: boolean, isLoaded: () => boolean, load: () => Promise<unknown>): boolean {
  const [ready, setReady] = useState(isLoaded);
  useEffect(() => {
    if (!enabled || ready) return;
    let on = true;
    load()
      .catch(() => {})
      .finally(() => on && setReady(true));
    return () => {
      on = false;
    };
  }, [enabled, ready, load]);
  return ready;
}
const planLegendLoaded = () => !!planLegendModule;
const practitionerChipsLoaded = () => !!practitionerChipsModule;
const insurerFilterLoaded = () => !!insurerFilterModule;
/** Precarga en idle de los chunks que se abren con un click. Idempotente: el
 *  bundler cachea el `import()`. */
function prefetchAgendaChunks() {
  void import("./booking-modal");
  void import("./booking-drawer");
  void import("./day-lock/day-lock-dialog");
  void import("./grid/hide-cancelled-run");
  void import("./views/week-grid-view");
  void import("./views/list-view");
  void import("./views/week-day-list");
  // Marca las vistas como listas (el cambio de vista ya no pasa por el `<div>` vacío de `SsrHold`).
  loadViewChunks(["week-grid", "list", "week-list"]).catch(() => {});
}

/**
 * Pantalla de agenda (B4.3 AG-integrate: agenda multi-profesional, plan §11.3).
 *
 * Vistas (`?view=`, resuelta en el server con `resolveAgendaView`):
 *   Día (`timeline`) · Por profesional (`practitioner`, columnas) · Semana ·
 *   Lista · Recepción. "Día" del selector abre el modo guardado
 *   (`agendaPrefs.mode`, toggle Por día ↔ Por profesional).
 *
 * Filtros, todos del lado del cliente (los turnos de la semana vienen enteros
 * de `listAgendaBookings`): un objeto `AgendaFilters` extensible (S19b:
 * profesionales en `?pros=`, vacío = todos; sede en `agendaPrefs.locationId`;
 * sala en `agendaPrefs.roomId`, SR-U6) y los toggles de cancelados/ausentes
 * (localStorage, como siempre). En "Por sala" el filtro de profesionales no
 * aplica (SRZ M2): la ocupación de la sala es de todos.
 *
 * Resaltado (no oculta, atenúa): leyenda de servicios y, con el módulo
 * `planes`, leyenda "Turnos: De plan · Sueltos" (S19b). El alcance de plan se
 * recuerda por usuario en localStorage; el de servicio, no (como siempre).
 *
 * Preferencias de agenda (`agendaPrefs`: modo, zoom, densidad, favoritos,
 * sede) se aplican al instante y se guardan con `updateAgendaViewPrefs`
 * (optimista; si falla, vuelve atrás SOLO el campo tocado y avisa).
 *
 * Disponibilidad (`AgendaAvailability`, B3.3): la de la semana visible llega
 * del server; al cambiar de sede (o si la del server no es la de la sede
 * guardada) se pide de nuevo con `getAgendaAvailability`. Sin disponibilidad
 * (falló la carga) la agenda funciona como antes: sin franjas ni candado.
 *
 * Consultorio de UN profesional (el cliente vivo tiene 1-2): sin chips, sin
 * toggle de modo y sin iniciales en las cards; Día/Semana/Lista se ven y se
 * comportan como antes de B-pre (no-regresión visual pedida para B4.3).
 */
export type Props = {
  view: AgendaView;
  /** Día ancla, DayKey AR "YYYY-MM-DD". */
  dayKey: string;
  /** Lunes AR de la semana del ancla. */
  weekStartKey: string;
  autoCreate?: boolean;
  autoCreatePatientId?: string | null;
  /**
   * Chips elegidos al cargar; vacío = todos. [CF2-AG1] D-CF2-1: la página los resuelve con `initialPractitionerSelection`
   * (URL > guardada > rol); antes eran solo los de `?pros=` / el `?practitioner=` viejo.
   */
  initialSelectedIds?: string[];
  /**
   * [CF2-AG1] De dónde salió `initialSelectedIds`. Con `saved` / `default` la agenda escribe `?pros=` una vez al montar
   * (`withProsParam`) para que un refresh o un link copiado muestren lo mismo. Ausente = `url` (nada que escribir).
   */
  initialSelectionSource?: SelectionSource;
  /**
   * [CF2-AG1] `?open=<id>` (link «Ver turno» de /sala): si el turno está en la semana cargada, el drawer arranca abierto
   * y el parámetro se saca de la URL (como `?new=1`), así un refresh no lo vuelve a abrir.
   */
  openBookingId?: string | null;
  /**
   * [AS-2o] `?os=` crudo de la URL (id de obra social o "particular"). Lo valida el cliente contra `insurers`
   * (`effectiveInsurerFilter`): uno desconocido se ignora y se saca de la URL. Ausente = se lee de la URL al montar.
   */
  initialInsurerFilter?: string | null;
  bookings: BookingDTO[];
  /**
   * `discipline` (P3-C, C9): la disciplina del servicio. Con ella el cliente
   * resuelve `serviceDiscipline` de cada turno (`expandPlanFields`), que ya no
   * viaja por turno (DTO compacto). Opcional: sin ella "Fuera de plan" no se
   * muestra (falla hacia no avisar).
   */
  services: {
    id: string;
    name: string;
    durationMin: number;
    priceCents: number;
    color: string | null;
    discipline?: Discipline | null;
    /**
     * BC4 (ARC-SVC): el loader manda TODOS los servicios y marca los archivados (los turnos viejos los siguen
     * pintando); el alta del modal no los ofrece salvo el ya elegido. Solo tipo (handoff ARC-U-AG → INT-W3).
     */
    archived?: boolean;
  }[];
  practitioners: { id: string; name: string }[];
  patients: { id: string; name: string }[];
  /** Active tenant insurers (Obras Sociales) for the inline new-patient coverage select. */
  insurers: { id: string; name: string }[];
  /**
   * Business-hours window + row granularity from `Tenant`
   * (businessHoursStart/End + agendaSlotMinutes). Controls the row range and
   * how often a row is drawn in the day/week views. `AGENDA_HOURS_FALLBACK`
   * covers the case where the server forgets to pass them.
   */
  businessHours?: AgendaHours;
  /**
   * Quién mira la agenda (A2b-S-ui). `userId` separa los toggles de
   * visibilidad guardados en localStorage por usuario (PC compartida de
   * recepción); `practitionerId` es el profesional por defecto del modal de
   * turno nuevo cuando no hay filtro de profesional. Opcional: sin él, la
   * clave es común y el modal cae al primer profesional de la lista.
   * IAM-4a: `practitionerId` null = el usuario no atiende (Secretaria,
   * Facturación): sin agenda propia ni profesional por defecto.
   */
  viewer?: { userId: string; practitionerId: string | null } | null;
  /** Capabilities del actor (`getCapabilities()` como ARRAY: cruza server→client). */
  capabilities?: string[] | null;
  /**
   * [TP-3c] El consultorio cobra online (lo calcula la página en el server, sin sentencias: `mpConnectMode() !==
   * "off"`). Solo se le pasa al drawer del turno para ofrecer «Generar link de pago»; ausente = no.
   */
  onlineMoney?: boolean;
  /**
   * WA-S7/WA-U2: el consultorio manda WhatsApp (modo ≠ off y cuenta ACTIVE de ese modo; `agendaWhatsAppFor` en el
   * loader, cacheado). Solo se le pasa al drawer: con true baja por `import()` la sección WhatsApp del turno; ausente o
   * false = el drawer de siempre, sin el chunk. El badge «Confirmó» / «Pidió cancelar» de la card no depende de esto.
   */
  whatsapp?: boolean;
  /** GA WA2 (D-WA2-10): la casilla de WhatsApp del paciente nuevo del modal arranca tildada. */
  whatsappConsentDefault?: boolean;
  /**
   * CF2 (brief A.4): resumen de la vista Mes que trajo el loader (`?view=month`, ≤ 2 tx, sin las filas de la semana).
   * null/ausente = la vista lo pide sola (`MonthView` con `getAgendaMonthSummary`). Solo se lee en Mes.
   */
  initialMonth?: AgendaMonthSummary | null;
} & Partial<AgendaBootstrapProps>;

type AgendaHours = { start: number; end: number; slotMinutes: number };

/** Single source of truth for the fallback window (was duplicated inline). */
const AGENDA_HOURS_FALLBACK: AgendaHours = { start: 8, end: 19, slotMinutes: 60 };

/**
 * Reloj de la agenda: un `Date` que se renueva al cambiar el minuto (línea de
 * "ahora", "En sala 12′", reserva pública que vence a los 30 min). Antes solo
 * corría si había una reserva impaga en pantalla; con Recepción, siempre.
 */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let interval: number | undefined;
    const tick = () => setNow(new Date());
    const timeout = window.setTimeout(() => {
      tick();
      interval = window.setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000));
    return () => {
      window.clearTimeout(timeout);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, []);
  return now;
}

const EMPTY: never[] = [];

/** Alta desde una celda de "Por sala" (SR-U4 → SR-U5c): la sala de la columna;
 *  "Sin sala" (`"none"`) abre el modal sin sala. */
export function roomSlotCreating(roomId: string, iso: string): { defaultISO: string; defaultRoomId: string | null } {
  return { defaultISO: iso, defaultRoomId: roomId === "none" ? null : roomId };
}

/** Bloqueo existente del día para el candado (`DayLockDialog.existingBlocks`). */
export type DayLockExistingBlock = Pick<
  AgendaBlockView,
  "id" | "groupId" | "practitionerId" | "startsAt" | "endsAt" | "allDay" | "reason"
> & { roomId?: string };

/**
 * Bloqueos que tocan el día del candado. SR-BU (§17.5): los de SALA viajan
 * aparte (`availability.roomBlocks`, el loader los separa de `blocks`); sin
 * sumarlos acá no se listaban ni se podían desbloquear. Van con
 * `practitionerId: null` + `roomId` y el diálogo los rotula con la sala (nunca
 * "Todo el equipo"). Sin salas el resultado es el de siempre (sin `roomId`).
 */
export function dayLockExistingBlocks(availability: AgendaAvailability, dayKey: string): DayLockExistingBlock[] {
  const { start, end } = dayWindow(dayKey);
  const touches = (b: { startsAt: string; endsAt: string }) => new Date(b.startsAt) < end && new Date(b.endsAt) > start;
  const people = availability.blocks.filter(touches).map((b) => ({
    id: b.id,
    groupId: b.groupId,
    practitionerId: b.practitionerId,
    startsAt: b.startsAt,
    endsAt: b.endsAt,
    allDay: b.allDay,
    reason: b.reason,
  }));
  // `AgendaRoomBlockView` = { id, roomId, startsAt, endsAt, reason }; `allDay`
  // false: el rótulo detecta "Todo el día" por la ventana.
  const rooms = (availability.roomBlocks ?? [])
    .filter(touches)
    .map((b) => ({ ...b, groupId: null, practitionerId: null, allDay: false }));
  return [...people, ...rooms];
}
/**
 * [CF2-AG1] D-CF2-1: espera entre el último clic en los chips y el guardado de la selección. Quien arma «Ana + Bruno»
 * hace 2-3 clics seguidos: sin la espera eran 2-3 escrituras de `UserPreferences` (y la del medio podía llegar
 * última y dejar guardado un estado intermedio).
 */
export const SELECTION_SAVE_DEBOUNCE_MS = 800;

/**
 * [CF2-AG1] Guardado de la selección de profesionales: SOLO lo dispara un clic (`schedule`), con debounce, y en
 * silencio. Silencio a propósito, distinto de `persistPrefs`: la selección ya está aplicada y en la URL, y un fallo
 * (red, soporte en solo lectura) no merece un toast ni volver atrás los chips; en el peor caso la próxima vez abre con
 * la guardada anterior. `flush` guarda ya lo pendiente (al desmontar: un clic y salir de /agenda antes de 800 ms no
 * se pierde). Puro (sin React) para probarlo con timers falsos.
 */
export function createSelectionSaver(save: (ids: string[]) => unknown, delayMs = SELECTION_SAVE_DEBOUNCE_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: string[] | null = null;
  const fire = () => {
    timer = undefined;
    const ids = pending;
    pending = null;
    if (!ids) return;
    try {
      Promise.resolve(save(ids)).catch(() => {});
    } catch {
      /* silencioso: ver arriba */
    }
  };
  return {
    schedule(ids: string[]) {
      pending = ids;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(fire, delayMs);
    },
    flush() {
      if (timer === undefined) return;
      clearTimeout(timer);
      fire();
    },
  };
}

/**
 * [CF2-AG1] La URL con `?pros=` de una selección que NO vino de la URL (guardada o rol), o null si no hay nada que
 * escribir (selección «Todos» o la URL ya dice lo mismo). Toca solo `pros` (y saca el `?practitioner=` viejo, que si
 * estaba era inválido: si no, habría ganado): `?os=`, `?view=`, `?date=` quedan como están.
 */
export function withProsParam(href: string, ids: ReadonlyArray<string>): string | null {
  if (ids.length === 0) return null;
  const url = new URL(href);
  const pros = ids.join(",");
  if (url.searchParams.get("pros") === pros && !url.searchParams.has("practitioner")) return null;
  url.searchParams.set("pros", pros);
  url.searchParams.delete("practitioner");
  return url.toString();
}

/** [CF2-AG1] La URL sin `?open=` (ya se abrió el drawer, o el turno no está en la semana), o null si no lo tenía. */
export function withoutOpenParam(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has("open")) return null;
  url.searchParams.delete("open");
  return url.toString();
}

/**
 * CF2 (brief A.4, guardas obligatorias): ¿la vista vive de los datos de la SEMANA (`initialAvailability` +
 * `listAgendaBookings`)? Todas menos Mes. En Mes el loader no trae ni turnos ni disponibilidad (`bookings` = [],
 * `availability` = null) y `MonthView` pide y escucha su propio resumen: si la agenda siguiera con lo suyo, el effect de
 * disponibilidad vería `null` y pediría `getAgendaAvailability` de la semana en cada visita al Mes, y el canal en vivo
 * re-pediría la semana entera (o haría `router.refresh()` con un candado) por cada cambio, para nada.
 */
export function agendaWeekDataOn(view: AgendaView): boolean {
  return view !== "month";
}

/** Reloj fijo para cálculos sin turnos (filas bloqueadas): el "ahora" solo
 *  importa para la reserva pública vencida, y ahí no hay turnos. */
const NO_CLOCK = new Date(0);

export function AgendaClient(props: Props) {
  const router = useRouter();
  // GA · LOAD-AG: las flechas de semana/día, la vista y los filtros (`go()`) navegan con transición y prenden la barra
  // global (`data-nav`). Antes era `router.push` pelado: un cambio de solo query no vuelve a mostrar el `loading.tsx` y
  // la grilla vieja quedaba congelada sin señal hasta que el server respondía (relevamiento LOAD-0 §2.a). `router` sigue
  // para los `refresh()` del realtime.
  const { navigate } = useNavigate();
  const toast = useToast();
  // [HF-HIDE] Sin `ConfirmProvider` (render tests sueltos) no hay X: no se esconde nada sin preguntar.
  const canConfirm = useOptionalConfirm() != null;
  const now = useMinuteClock();
  const { dayKey, weekStartKey } = props;
  // SR-U6: "Por sala" sin catálogo de salas (se archivaron todas con la página
  // abierta, o un link viejo) es el Día de siempre. El server ya lo resuelve
  // así (`resolveAgendaView` con `roomCount`); esto cubre lo que llega igual.
  // PL-2f (C-PL1, PL-D6/D7): salas (desde Consultorio, GA WEB-0E) y Sala de Espera (Clínica / Libre) son módulos
  // aparte y se miran por separado: un Consultorio tiene «Por sala» sin Recepción. Sin `salas` no hay «Por sala» ni
  // filtro de sala (el server ya manda el catálogo vacío; esto cubre un layout que no se re-renderizó tras un
  // cambio de plan); sin `salaEspera` no hay Recepción (el server ya no la resuelve: un link viejo cae al Día).
  // Esconder es UX: la barrera es la action (`markReceptionAction` «Llamar», `lib/rooms.ts`).
  const modules = useTenantModules();
  const roomsOn = modules.has("salas");
  const waitingRoomOn = modules.has("salaEspera");
  // CF2 (A-K): el Mes es de quien ve la agenda de todos (`agenda.viewAll`, la puerta de `getAgendaMonthSummary`). La
  // página ya lo resuelve así; esto cubre lo que llega igual (como «Por sala» y Recepción de arriba).
  const canMonth = (props.capabilities ?? []).includes("agenda.viewAll");
  const view: AgendaView =
    (props.view === "room" && (!roomsOn || !props.rooms?.length)) ||
    (props.view === "reception" && !waitingRoomOn) ||
    (props.view === "month" && !canMonth)
      ? "timeline"
      : props.view;
  const weekDataOn = agendaWeekDataOn(view);
  const [creating, setCreating] = useState<null | {
    defaultISO?: string;
    defaultPatientId?: string | null;
    /** Alta rápida desde una columna: ese profesional. */
    practitionerId?: string | null;
    /** SR-U5c: alta desde una columna de "Por sala": esa sala (null = "Sin sala"). */
    defaultRoomId?: string | null;
  }>(null);
  // SV09: el drawer guarda QUÉ turno abrió (id + la versión que vio) y el turno
  // se deriva de la lista viva (abajo, `editingBooking`). Antes guardaba una
  // copia fija: con la agenda en vivo, un turno movido por otra sesión seguía
  // mostrando la hora vieja.
  // [CF2-AG1] `?open=<id>`: arranca abierto si el turno está en la semana cargada (`props.bookings` es la semana
  // entera, sin filtros). En el estado inicial y no en un effect: el primer render ya lo trae (el drawer es `ssr:false`,
  // así que el HTML del server no cambia) y no hay un render intermedio con el drawer cerrado.
  const [editing, setEditingState] = useState<{ id: string; updatedAt: string } | null>(() => {
    const b = props.openBookingId ? props.bookings.find((x) => x.id === props.openBookingId) : undefined;
    return b ? { id: b.id, updatedAt: b.updatedAt } : null;
  });
  const setEditing = useCallback(
    (b: BookingDTO | null) => setEditingState(b ? { id: b.id, updatedAt: b.updatedAt } : null),
    []
  );
  // MB-Z-F2 (CLS): la vista dinámica se suelta cuando su chunk está (`SsrHold`). Si falla la red se suelta igual:
  // `next/dynamic` reintenta y, si vuelve a fallar, el error sale como siempre (antes no quedaba el HTML congelado).
  const [releasedView, setReleasedView] = useState<string | null>(null);
  const viewReady = releasedView === view || agendaViewChunksReady(view, loadedViewChunks);
  useEffect(() => {
    if (agendaViewChunksReady(view, loadedViewChunks)) return;
    let alive = true;
    const release = () => {
      if (alive) setReleasedView(view);
    };
    loadViewChunks(agendaViewChunks(view)).then(release, release);
    return () => {
      alive = false;
    };
  }, [view]);
  // Chunks diferidos (modal/drawer/candado): precarga cuando el navegador
  // está ocioso. Safari no tiene requestIdleCallback → setTimeout.
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(prefetchAgendaChunks);
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(prefetchAgendaChunks, 1500);
    return () => window.clearTimeout(t);
  }, []);
  // Color legend "filter": clicking a service highlights (lifts) all its cards.
  // Single-select; clicking the active one clears. Purely visual (no filtering).
  // P3-C: `AgendaHighlight` (servicio, plan o suelto; `lib/agenda-highlight.ts`).
  const [highlight, setHighlightState] = useState<AgendaHighlight | null>(null);
  // S19b: leyenda/filtro de plan solo con el módulo `planes` (VERTICALES §5).
  const plansEnabled = modules.has("planes");
  // El alcance De plan / Sueltos se recuerda por usuario (como los toggles de
  // cancelados/ausentes): primer render sin resaltado (hidratación) y lo
  // guardado se aplica después de montar. Sin el módulo no se lee.
  const planScopeKey = agendaPlanScopeStorageKey(props.viewer?.userId);
  useEffect(() => {
    if (!plansEnabled) return;
    try {
      const stored = planScopeHighlight(parseAgendaPlanScope(window.localStorage.getItem(planScopeKey)));
      if (stored) setHighlightState((prev) => prev ?? stored);
    } catch {
      /* storage no disponible: sin resaltado */
    }
  }, [plansEnabled, planScopeKey]);
  const setHighlight = (next: AgendaHighlight | null) => {
    setHighlightState(next);
    if (!plansEnabled) return;
    // Se guarda el alcance de plan que queda (elegir un servicio = "Todos").
    try {
      const v = serializeAgendaPlanScope(planScopeOf(next));
      if (v == null) window.localStorage.removeItem(planScopeKey);
      else window.localStorage.setItem(planScopeKey, v);
    } catch {
      /* no persiste, pero el resaltado funciona en esta pestaña */
    }
  };
  const toggleLegend = (own: AgendaHighlight) => setHighlight(toggleHighlight(highlight, own));
  const planScope: AgendaPlanScope | null = plansEnabled ? planScopeOf(highlight) : null;
  const setPlanScope = (scope: AgendaPlanScope) => setHighlight(planScopeHighlight(scope));
  // Server-backed per-user agenda preferences, controlled from the Tweaks
  // panel + /configuracion. [CF2-AG1] D-CF2-6: `agendaShowWeekHeader` («Tira de días») solo prende o
  // apaga la tira picker de arriba en las vistas de un día. La Semana tiene UN encabezado, el de su grilla (la tira en
  // variante `columns`, sticky y alineada con las columnas), y siempre está: antes eran dos (esta tira afuera y la fila
  // propia de la grilla, desalineada) y la pref apagaba los dos.
  const tweaks = useTweaks();
  const { agenda } = tweaks;
  // CF2 (A.4): en Mes tampoco (la grilla del mes ya es el selector de días; la tira hablaría de otra semana).
  const showDayHeader = agenda.agendaShowWeekHeader && view !== "month";
  // MB-1a (C-MB4): el alto fijo de la agenda descuenta el chrome de Apariencia (sidebar o barra superior).
  const chrome = tweaks.t?.dashChrome === "topbar" ? "topbar" : undefined;

  // ── Preferencias de agenda (B4.2), optimistas ──────────────────────────────
  const [prefs, setPrefs] = useState<AgendaViewPrefs>(props.agendaPrefs ?? DEFAULT_AGENDA_VIEW_PREFS);
  const persistPrefs = useCallback(
    (patch: Partial<AgendaViewPrefs>) => {
      const before = Object.fromEntries(
        Object.keys(patch).map((k) => [k, prefs[k as keyof AgendaViewPrefs]])
      ) as Partial<AgendaViewPrefs>;
      setPrefs((p) => ({ ...p, ...patch }));
      // Si falla, vuelve atrás SOLO lo tocado (otro toggle pudo cambiar el resto).
      const rollback = () => {
        setPrefs((p) => ({ ...p, ...before }));
        toast.error("No se pudo guardar la preferencia de la agenda.");
      };
      updateAgendaViewPrefs(patch).then((r) => (r.ok ? undefined : rollback()), rollback);
    },
    [prefs, toast]
  );

  // Toggles "Mostrar cancelados" / "Mostrar ausentes" (A2b-S-ui ítem 4).
  // Primer render con los defaults (= conducta de siempre, todo visible) para
  // no romper la hidratación; lo guardado se lee después de montar. Todo acceso
  // a localStorage va en try/catch: modo privado / storage bloqueado → defaults.
  const storageKey = agendaVisibilityStorageKey(props.viewer?.userId);
  const [visibility, setVisibilityState] = useState<AgendaVisibility>(DEFAULT_AGENDA_VISIBILITY);
  useEffect(() => {
    try {
      setVisibilityState(parseAgendaVisibility(window.localStorage.getItem(storageKey)));
    } catch {
      /* storage no disponible: quedan los defaults */
    }
  }, [storageKey]);
  const setVisibility = (v: AgendaVisibility) => {
    setVisibilityState(v);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(v));
    } catch {
      /* no persiste, pero el toggle funciona en esta pestaña */
    }
  };

  // Deep-link from "Nuevo turno" quick action: /agenda?new=1&patient=<id>
  // opens the create modal pre-filled with that patient. We clear the
  // query string after opening so a refresh doesn't re-trigger.
  useEffect(() => {
    if (!props.autoCreate) return;
    setCreating({ defaultPatientId: props.autoCreatePatientId ?? null });
    const next = new URL(window.location.href);
    next.searchParams.delete("new");
    next.searchParams.delete("patient");
    window.history.replaceState(null, "", next.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // [CF2-AG1] `?open=<id>` (mismo criterio que `?new=1`): el drawer ya arrancó abierto (estado inicial de `editing`); el
  // parámetro se saca SIEMPRE, también si el turno no estaba en la semana (otro día, borrado): un refresh no tiene que
  // reintentar ni abrir un turno viejo.
  // [CF5-MES26] Y cuando la prop CAMBIA sin remontar (Mes mobile → Día con `?open=`, D-CF5-8: `router.push` no remonta la
  // agenda), abre acá. `openSeen` arranca en el id del montaje (ese lo abrió el estado inicial) y sigue a la prop, así el
  // mismo turno se reabre después de pasar por una URL sin `open` (`openOnParamChange`).
  const openSeen = useRef(props.openBookingId);
  useEffect(() => {
    const id = props.openBookingId;
    const show = openOnParamChange(openSeen.current, id);
    openSeen.current = id;
    const b = props.bookings.find((x) => x.id === show);
    if (b) setEditing(b);
    if (!id) return;
    try {
      const next = withoutOpenParam(window.location.href);
      if (next) window.history.replaceState(null, "", next);
    } catch {
      /* sin history: queda el parámetro, el drawer ya se abrió */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.openBookingId]);

  // ── Capabilities y profesionales ───────────────────────────────────────────
  const caps = useMemo(() => capabilitySet(props.capabilities), [props.capabilities]);
  const ownPractitionerId = props.viewer?.practitionerId ?? null;
  const canReception = caps.has("agenda.reception") && waitingRoomOn;
  const canLockAny = caps.has("agenda.manageBlocks") || caps.has("agenda.manageOwnBlocks");
  // Quién puede cargar salas (Configuración › Sedes): copy del vacío de "Por sala" (SRZ B3).
  const canConfigureRooms = caps.has("tenant.admin") || caps.has("schedule.configure");
  // [CF2-AG1] D-CF2-3: quién ve el tag de cobro del copago («Pagado · Efectivo» / «Por cobrar») en tarjetas, Semana y
  // Lista: quien puede cobrar ESE turno, con la misma regla que el server (`canCollectCopago`, T3: la Secretaria todo,
  // el profesional lo suyo). Lo leen los `MoneyBadge` por `MoneyViewerContext` (no se baja por cada vista). Mostrar es
  // UX: la barrera sigue siendo `toggleBilling`.
  const canSeeMoney = useMemo(
    () => (practitionerId: string) => canCollectCopago(caps, ownPractitionerId, practitionerId),
    [caps, ownPractitionerId]
  );
  const practitionerCount = props.practitioners.length;
  // [CF2-RC] Viewer del cobro en Recepción (handoff A-RC): estable por identidad para no re-renderizar las filas.
  const receptionCollect = useMemo<ReceptionCollect | null>(
    () =>
      caps.has("billing.collect")
        ? { all: true, practitionerId: ownPractitionerId }
        : caps.has("billing.collectOwn")
          ? { all: false, practitionerId: ownPractitionerId }
          : null,
    [caps, ownPractitionerId]
  );

  const badges = useMemo(
    () =>
      props.practitionerBadges ??
      props.practitioners.map((p) => ({ id: p.id, name: p.name, initials: practitionerInitials(p.name) })),
    [props.practitionerBadges, props.practitioners]
  );
  // Favoritos primero, en vivo (la estrella reordena sin recargar).
  const ordered = useMemo(() => practitionerOrder(badges, prefs), [badges, prefs]);
  // Estable para el `DayLockDialog`: un `ordered.map(...)` inline era un array nuevo en cada render y su `ctx`/`initial`
  // cambiaban tras el `revalidatePath` de «Bloquear N días» → el diálogo volvía al form sin mostrar «Listo» (E2E
  // cf-day-lock). El diálogo ya compara por valor; esto evita recalcular su `ctx` en cada render.
  const lockPractitioners = useMemo(() => ordered.map((p) => ({ id: p.id, name: p.name })), [ordered]);

  // ── Obra social (AS-2o, plan §23.9) ─────────────────────────────────────────
  // En la URL (`?os=`) como los profesionales: un refresh, la navegación de día/semana (`go`) o un link compartido
  // conservan el filtro. Solo aplica si el select se ve (≥1 obra social no Particular): nunca se esconde un turno
  // por un filtro que no está en pantalla.
  const [rawInsurer, setRawInsurer] = useState<string | null>(props.initialInsurerFilter ?? null);
  const insurerKey = effectiveInsurerFilter(rawInsurer, props.insurers);
  useEffect(() => {
    // Una vez al montar: sin el valor de la página, se lee de la URL; uno desconocido (OS archivada, de otro
    // consultorio, basura) se ignora y se saca de la URL, así un refresh no lo arrastra.
    try {
      const url = new URL(window.location.href);
      const raw = url.searchParams.get("os");
      if (props.initialInsurerFilter === undefined && raw) setRawInsurer(raw);
      if (raw != null && effectiveInsurerFilter(raw, props.insurers) == null) {
        url.searchParams.delete("os");
        window.history.replaceState(null, "", url.toString());
      }
    } catch {
      /* sin history: el filtro vale igual para esta pestaña */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setInsurer = (next: string | null) => {
    setRawInsurer(next);
    try {
      const url = new URL(window.location.href);
      if (next) url.searchParams.set("os", next);
      else url.searchParams.delete("os");
      window.history.replaceState(null, "", url.toString());
    } catch {
      /* sin history: el filtro vale para esta pestaña */
    }
  };
  const insurerFilterOn = showInsurerFilter(props.insurers);
  const insurerFilterReady = useChunkReady(insurerFilterOn, insurerFilterLoaded, loadInsurerFilter);

  const [selectedIds, setSelectedIdsState] = useState<string[]>(props.initialSelectedIds ?? []);
  // [CF2-AG1] D-CF2-1: la selección se recuerda por usuario (`agendaPrefs.selectedPractitionerIds`), pero SOLO la que
  // el usuario eligió con un clic: ni la inicial (URL / guardada / rol), ni un link compartido, ni «Por sala» (que
  // esconde los chips y no llama al setter) la escriben. Si no, abrir un link con `?pros=` de otro pisaba la guardada.
  const selectionSaver = useMemo(
    () => createSelectionSaver((ids) => updateAgendaViewPrefs({ selectedPractitionerIds: ids })),
    []
  );
  useEffect(() => () => selectionSaver.flush(), [selectionSaver]);
  // Vino de la guardada o del rol: `?pros=` una vez, así un refresh, «Hoy» o un link copiado muestran lo mismo aunque
  // la guardada cambie en otra pestaña. Una de la URL ya está ahí.
  useEffect(() => {
    if (props.initialSelectionSource !== "saved" && props.initialSelectionSource !== "default") return;
    try {
      const next = withProsParam(window.location.href, props.initialSelectedIds ?? []);
      if (next) window.history.replaceState(null, "", next);
    } catch {
      /* sin history: la selección vale igual para esta pestaña */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Clic en los chips (o en el select de respaldo del toolbar): aplica, va a la URL y se guarda con debounce. */
  const setSelectedIds = (ids: string[]) => {
    setSelectedIdsState(ids);
    // En la URL (sin navegar): un refresh o un link conserva la selección.
    try {
      window.history.replaceState(null, "", agendaHref({ view, dayKey, selectedIds: ids, insurerKey }));
    } catch {
      /* sin history: la selección vale para esta pestaña */
    }
    selectionSaver.schedule(ids);
  };
  const visiblePracs = useMemo(() => visiblePractitioners(ordered, selectedIds), [ordered, selectedIds]);
  const initialsById = useMemo(
    () =>
      showPractitionerInitials(visiblePracs.length)
        ? Object.fromEntries(visiblePracs.map((p) => [p.id, { initials: p.initials, name: p.name }]))
        : null,
    [visiblePracs]
  );
  // "Por sala" (SRZ M1): iniciales de TODOS los profesionales. `initialsById`
  // es null con un solo profesional visible y trae solo los elegidos, así que
  // el header decía "Asignada: ? 14–18" para la sala de otro profesional.
  const roomPractitionerById = useMemo(
    () => Object.fromEntries(ordered.map((p) => [p.id, { initials: p.initials, name: p.name }])),
    [ordered]
  );

  // ── Disponibilidad (franjas, candado, bloqueos) ────────────────────────────
  const [availability, setAvailability] = useState<AgendaAvailability | null>(props.initialAvailability ?? null);
  const requested = useRef<string | null>(null);
  useEffect(() => {
    // Datos nuevos del server (cambio de semana, router.refresh): mandan.
    setAvailability(props.initialAvailability ?? null);
    requested.current = null;
  }, [props.initialAvailability]);
  const locationId = prefs.locationId;
  useEffect(() => {
    // CF2: en Mes no hay semana que pedir (ver `agendaWeekDataOn`).
    if (!weekDataOn) return;
    const want = { from: weekStartKey, locationId };
    if (availabilityMatches(availability, want)) return;
    const key = `${weekStartKey}|${locationId ?? ""}`;
    // Un pedido por combinación: si falló, no se reintenta en loop.
    if (requested.current === key) return;
    requested.current = key;
    let cancelled = false;
    getAgendaAvailability({ from: weekStartKey, to: shiftDayKey(weekStartKey, 6), locationId })
      .then((res) => {
        if (cancelled) return;
        if (res.ok) setAvailability(res.data);
        else setAvailability(null);
      })
      .catch(() => {
        if (!cancelled) setAvailability(null);
      });
    return () => {
      cancelled = true;
      // Si este efecto se descarta antes de responder, el próximo puede volver a pedir.
      if (requested.current === key) requested.current = null;
    };
  }, [availability, weekStartKey, locationId, weekDataOn]);

  const primaryLocationId =
    availability?.primaryLocationId ?? props.locations?.find((l) => l.isPrimary)?.id ?? null;
  // [MB2-ZF2] ZA-B3: direcciones por sede para «Agregar a mi calendario» (Google con la misma ubicación que el .ics).
  const locationAddresses = useMemo(
    () => Object.fromEntries((props.locations ?? []).flatMap((l) => (l.address ? [[l.id, l.address] as const] : []))),
    [props.locations]
  );

  // ── Salas (SR) ─────────────────────────────────────────────────────────────
  // Catálogo del bootstrap (activas de sedes activas); el nombre de `roomId` se
  // resuelve acá, no viaja por turno (C9 compacto). Sin salas: todo lo de abajo
  // da vacío/null y la agenda es la de antes de SR.
  const rooms = (roomsOn && props.rooms) || EMPTY;
  // D4: con "Todas las sedes", las salas de la sede principal.
  const scopeRooms = useMemo(
    () => roomsInScope(rooms, locationId, primaryLocationId),
    [rooms, locationId, primaryLocationId]
  );
  const roomCount = scopeRooms.length;
  const [roomFilterReady, setRoomFilterReady] = useState(() => !!roomFilterModule);
  useEffect(() => {
    if (roomCount < 2 || roomFilterReady) return;
    let on = true;
    loadRoomFilter()
      .catch(() => {})
      .finally(() => on && setRoomFilterReady(true));
    return () => {
      on = false;
    };
  }, [roomCount, roomFilterReady]);
  // [AS-0z] Mismas condiciones con las que se dibujan abajo (sin el `view !== "room"` de los chips: pedir el chunk de
  // más en «Por sala» no cuesta nada y deja los chips listos al volver).
  const planLegendReady = useChunkReady(plansEnabled, planLegendLoaded, loadPlanLegend);
  const weekStripReady = useChunkReady(
    agenda.agendaShowWeekHeader && view !== "month" && view !== "week",
    weekStripLoaded,
    loadWeekStrip
  );
  const practitionerChipsReady = useChunkReady(practitionerCount > 1, practitionerChipsLoaded, loadPractitionerChips);
  // SRZ B4: parado en "Por sala" en una sede sin salas (se cambió de sede con
  // la página abierta), el toggle igual ofrece "Por sala" marcado y la salida
  // a "Por día"; si no, quedaban opciones sin marcar (o ningún toggle con un
  // solo profesional). Al elegir "Por día", `dayViewFor` lleva al Día.
  const toggleRoomCount = view === "room" ? Math.max(roomCount, 1) : roomCount;
  // D3: sala ajena/archivada/de otra sede, o menos de 2 salas → todas.
  const roomId = effectiveRoomFilter(prefs.roomId, scopeRooms);
  const roomCatalog = useMemo(
    () => Object.fromEntries(rooms.map((r) => [r.id, { name: r.name }])) as Record<string, { name: string }>,
    [rooms]
  );

  // ── Turnos: recepción optimista + filtros ──────────────────────────────────
  // `ReceptionView` avisa cada cambio con la fila nueva (o la vieja si "cambió
  // en otra sesión"); se pisa acá al instante. En el OK la respuesta de la
  // action (que revalida) re-lista; en "cambió en otra sesión", `router.refresh()`.
  const [overrides, setOverrides] = useState<Readonly<Record<string, BookingDTO>>>({});
  useEffect(() => setOverrides({}), [props.bookings]);
  // [HF-HIDE] X «No mostrar» de un cancelado: `HideCancelledRun` confirma y escribe; el turno sale con el árbol nuevo
  // del server (la action revalida /agenda y `listAgendaBookings` ya no lo lista; las otras agendas, por el realtime).
  // Sin parche optimista a propósito: cada byte del first load cuenta y la respuesta trae la agenda nueva.
  const [hideReq, setHideReq] = useState<BookingDTO | null>(null);

  // ── Agenda en vivo (SV09, plan §18.5) ──────────────────────────────────────
  // Un lote del canal que toca la semana visible → se re-pide la semana con
  // `listAgendaBookings` DIRECTO, no con `router.refresh()`: el refresh
  // re-ejecuta la página entera (`listPatients()` de todo el consultorio,
  // servicios, obras sociales, settings, disponibilidad) para cambiar una
  // fila, y con varias recepciones operando eso es un refresh cada pocos
  // segundos por pestaña. `listAgendaBookings` no está cacheado: trae filas
  // frescas sin invalidar nada. Mismos parámetros que la página
  // (`weekFetchRange`: la semana entera, todos los profesionales y sedes; los
  // filtros son del cliente) para que la lista viva sea intercambiable con
  // `props.bookings`.
  // `liveBookings` reemplaza a `props.bookings` SOLO mientras `props.bookings`
  // sea el mismo array con que salió el refetch: una navegación o un
  // `router.refresh()` (acción propia) traen datos del server más nuevos y la
  // lista viva se descarta sola, sin un effect (que dejaría un render con la
  // lista vieja de otra semana).
  const rt = useRealtime();
  const [live, setLive] = useState<{ base: BookingDTO[]; weekStartKey: string; rows: BookingDTO[] } | null>(null);
  const rawBookings =
    live && live.base === props.bookings && live.weekStartKey === weekStartKey ? live.rows : props.bookings;
  // Lo último visto, para los callbacks del canal (se registran una vez).
  const liveRef = useRef({ bookings: props.bookings, weekStartKey, shown: rawBookings });
  useEffect(() => {
    liveRef.current = { bookings: props.bookings, weekStartKey, shown: rawBookings };
  });
  // Acciones propias recientes: su eco en el canal no titila (`remoteFlashIds`).
  const ownRef = useRef<{ ids: Map<string, number>; quietUntil: number }>({ ids: new Map(), quietUntil: 0 });
  const markOwn = useCallback((id: string | null, opts: { quiet?: boolean } = {}) => {
    const until = Date.now() + OWN_ACTION_QUIET_MS;
    const own = ownRef.current;
    for (const [k, exp] of own.ids) if (exp <= Date.now()) own.ids.delete(k);
    if (id) own.ids.set(id, until);
    if (opts.quiet) own.quietUntil = until;
  }, []);
  // Cards que cambiaron por otra sesión (`BookingFlashContext` → `k-flash`).
  // Los ids se SUMAN y se limpian juntos `FLASH_MS` después del último lote:
  // sacar la clase a mitad de la animación cortaría el fade (un salto de color).
  const [flashIds, setFlashIds] = useState<ReadonlySet<string> | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const refetchLive = useCallback(async () => {
    const { bookings: base, weekStartKey: wk } = liveRef.current;
    const range = weekFetchRange(wk);
    const rows = await listAgendaBookings({ from: range.from, to: range.to });
    const cur = liveRef.current;
    // Mientras volaba, el usuario navegó o llegó un `router.refresh()`: lo del
    // server manda y esta respuesta ya no corresponde.
    if (cur.bookings !== base || cur.weekStartKey !== wk) return;
    // [AS-2o] Mismo DTO que el loader (`insurerKey` incluido): la lista viva es intercambiable con `props.bookings`.
    const next = rows.map(agendaRowToDTO);
    const changed = changedBookingIds(cur.shown, next);
    setLive({ base, weekStartKey: wk, rows: next });
    // Los overrides optimistas que el server ya superó, afuera (si no, el mapa
    // solo se vaciaba al cambiar `props.bookings`).
    setOverrides((o) => pruneBookingOverrides(o, next));
    const lit = remoteFlashIds(changed, ownRef.current, Date.now());
    if (lit.length > 0) {
      setFlashIds((prev) => new Set([...(prev ?? []), ...lit]));
      window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlashIds(null), FLASH_MS);
    }
  }, []);
  const { subscribe, onResync } = rt;
  useEffect(() => {
    // CF2: en Mes el canal lo escucha `MonthView` (re-pide su resumen); acá ni se suscribe (ver `agendaWeekDataOn`).
    if (!weekDataOn) return;
    // A lo sumo un refetch en vuelo y uno pendiente, por más lotes que lleguen.
    const coalescer = createRefetchCoalescer(refetchLive);
    const offBatch = subscribe((batch) => {
      if (!messagesTouchRange(batch, weekFetchRange(liveRef.current.weekStartKey))) return;
      // Candado / bloqueos: cambian franjas y bloqueos, que vienen del server
      // component (`initialAvailability`), no de `listAgendaBookings`. Ahí sí
      // `router.refresh()`; trae también los turnos, así que no se re-pide aparte.
      // refresh-ok: evento de realtime (otra sesión cambió franjas/bloqueos); no hay action propia que traiga el árbol.
      if (batch.some((m) => m.kind === "availability")) router.refresh();
      else coalescer.request();
    });
    // Reconexión, pestaña que vuelve, red que vuelve o polling de 60 s: se
    // pudieron perder mensajes → la semana entera otra vez.
    const offResync = onResync(() => coalescer.request());
    return () => {
      offBatch();
      offResync();
      coalescer.dispose();
    };
  }, [subscribe, onResync, refetchLive, router, weekDataOn]);
  // C9 compacto en el cable (`toBookingDTO`): acá vuelven los neutros y la
  // disciplina del servicio, así las vistas y el drawer leen `programId: null`
  // (suelto) y no `undefined` ("esta proyección no trae C9").
  const disciplineByService = useMemo(() => serviceDisciplineMap(props.services), [props.services]);
  const serverBookings = useMemo(
    () => rawBookings.map((b) => expandPlanFields(b, disciplineByService)),
    [rawBookings, disciplineByService]
  );
  // Handoff de S19a: la fila que devuelve la action (Recepción, drawer) viene
  // SIN expandir; pisarla tal cual hacía que un suelto perdiera `programId:
  // null`/`serviceDiscipline` hasta el `router.refresh()` y se apagara "Fuera
  // de plan" (y el resaltado De plan / Sueltos). Se expande igual que lo del server.
  const allBookings = useMemo(
    () => mergeBookingOverrides(serverBookings, overrides, (b) => expandPlanFields(b, disciplineByService)),
    [serverBookings, overrides, disciplineByService]
  );
  // [HF-HIDE] La X monta `HideCancelledRun` con el turno (uno a la vez): confirma, esconde y escribe.
  const hideCancelled = useMemo(() => (canConfirm ? (b: BookingDTO) => setHideReq((r) => r ?? b) : null), [canConfirm]);
  // SV09: el turno del drawer sale de la lista viva (hora, sala, estado
  // nuevos), pero con el `updatedAt` que el usuario VIO al abrirlo: guardar
  // sobre datos viejos tiene que seguir dando "cambió en otra sesión" (CAS),
  // como antes de la agenda en vivo. Pasarle la versión nueva haría que el
  // form (que se inicializó con los valores viejos) pise el cambio del otro.
  const editingRow = useMemo(
    () => (editing ? (allBookings.find((b) => b.id === editing.id) ?? null) : null),
    [editing, allBookings]
  );
  const editingBooking = useMemo(
    () =>
      editing && editingRow
        ? editingRow.updatedAt === editing.updatedAt
          ? editingRow
          : { ...editingRow, updatedAt: editing.updatedAt }
        : null,
    [editing, editingRow]
  );
  // El turno abierto desapareció de la semana (se movió a otra o se borró en
  // otra sesión): el drawer no puede seguir operando sobre algo que no se ve.
  useEffect(() => {
    if (editing && !editingRow) {
      setEditingState(null);
      toast.info("El turno cambió en otra sesión");
    }
  }, [editing, editingRow, toast]);
  // S19b: un solo objeto de filtros. SR-U6: la sala se filtra en el CLIENTE,
  // igual que la sede: `listAgendaBookings` trae la semana entera (todas las
  // sedes y salas) y cambiar de sala no vuelve al server; los conteos del
  // filtro (`except: ["roomId"]`) salen de lo mismo. `listAgendaBookings`
  // acepta `roomId`, pero usarlo acá sumaría un viaje por cambio de chip.
  const filters: AgendaFilters = useMemo(
    () => ({ practitionerIds: selectedIds, locationId, roomId, insurerKey }),
    [selectedIds, locationId, roomId, insurerKey]
  );
  const filterCtx: AgendaFilterContext = useMemo(() => ({ primaryLocationId }), [primaryLocationId]);
  // Base de los chips de profesionales: todos los filtros menos el de profesionales.
  const locBookings = useMemo(
    () => applyAgendaFilters(allBookings, filters, filterCtx, { except: ["practitionerIds"] }),
    [allBookings, filters, filterCtx]
  );
  // SRZ M2 (decisión del orquestador): en "Por sala" la base es la de los
  // chips (todos los profesionales): la ocupación de una sala no puede
  // depender de qué chips están puestos. Por eso ahí no se muestran los chips
  // (no hay "resaltado" por profesional) y el conteo de ocultos y la leyenda
  // cuentan lo mismo que se ve. Sin salas la vista "room" no existe.
  const filteredBookings = useMemo(
    () => (view === "room" ? locBookings : applyAgendaFilters(allBookings, filters, filterCtx)),
    [view, locBookings, allBookings, filters, filterCtx]
  );
  // Sala archivada (SRZ B5): el `roomId` de un turno que no está en el
  // catálogo se rotula "Sala archivada" en tarjetas, Lista y Recepción (antes,
  // nada o "—", igual que un turno sin sala). Sin salas, el catálogo vacío de
  // siempre (y Recepción/tarjetas no lo reciben).
  const roomById = useMemo(
    () => (rooms.length > 0 ? withArchivedRooms(roomCatalog, allBookings) : roomCatalog),
    [rooms.length, roomCatalog, allBookings]
  );
  const visibleBookings = useMemo(
    () => applyAgendaVisibility(filteredBookings, visibility),
    [filteredBookings, visibility]
  );

  // Reloj de la GRILLA (B4.6): el tick de cada minuto no recalcula columnas.
  // Solo avanza si hay una reserva pública impaga que puede vencer (cambia
  // qué ocupa cupo) o cuando llegan turnos nuevos. La línea de "ahora" y
  // "En sala 12′" usan `now` directo (barato).
  const holdTicking = useMemo(() => hasTickingPaymentHold(allBookings, now), [allBookings, now]);
  const [layoutNow, setLayoutNow] = useState(now);
  useEffect(() => {
    if (holdTicking) setLayoutNow(now);
  }, [holdTicking, now]);
  useEffect(() => setLayoutNow(new Date()), [allBookings]);

  const bookingsByDay = useMemo(() => {
    const map = new Map<string, BookingDTO[]>();
    for (const b of visibleBookings) {
      const k = toARDateKey(b.scheduledFor);
      map.set(k, [...(map.get(k) ?? []), b]);
    }
    return map;
  }, [visibleBookings]);

  const todayList = useMemo(
    () => [...(bookingsByDay.get(dayKey) ?? [])].sort((a, b) => +new Date(a.scheduledFor) - +new Date(b.scheduledFor)),
    [bookingsByDay, dayKey]
  );

  // Conteo de ocultos en el header, sobre lo que abarca la vista actual (el día
  // en Día/Lista, la semana en Semana): un turno filtrado nunca tiene que
  // parecer un hueco libre.
  const hiddenLabel = useMemo(() => {
    const scope = isDayScoped(view)
      ? filteredBookings.filter((b) => toARDateKey(b.scheduledFor) === dayKey)
      : filteredBookings;
    return hiddenCountLabel(countHidden(scope, visibility));
  }, [filteredBookings, view, dayKey, visibility]);
  // [AS-2o] Con filtro de obra social, los turnos cuya cobertura el actor no ve (`insurerKey` null) se ocultan y se
  // cuentan: con los demás filtros (en «Por sala», sin el de profesionales, como `filteredBookings`) y la visibilidad
  // puestos, en el alcance de la vista. Sin filtro no se calcula nada.
  const insurerHiddenLabel = useMemo(() => {
    if (insurerKey == null) return null;
    const except: Array<keyof AgendaFilters> =
      view === "room" ? ["insurerKey", "practitionerIds"] : ["insurerKey"];
    const base = applyAgendaVisibility(applyAgendaFilters(allBookings, filters, filterCtx, { except }), visibility);
    const scope = isDayScoped(view) ? base.filter((b) => toARDateKey(b.scheduledFor) === dayKey) : base;
    return insurerAccessHiddenLabel(countInsurerAccessHidden(scope, insurerKey));
  }, [insurerKey, allBookings, filters, filterCtx, visibility, view, dayKey]);

  // Conteo de la leyenda "Turnos" (S19b): lo que se ve en la vista (el día, o
  // la semana en Semana), sin cancelados.
  const planCounts = useMemo(() => {
    if (!plansEnabled) return null;
    const scope = isDayScoped(view)
      ? visibleBookings.filter((b) => toARDateKey(b.scheduledFor) === dayKey)
      : visibleBookings;
    return countPlanScope(scope);
  }, [plansEnabled, visibleBookings, view, dayKey]);

  // CF2 (A.4): en Mes los conteos de los chips son los del mes y los devuelve `MonthView` (`onCounts`): acá no hay
  // turnos del mes (el loader solo trae el resumen). Hasta que llegan, 0 (igual en el server y al hidratar).
  const [monthCounts, setMonthCounts] = useState<Record<string, number> | null>(null);
  // Conteo de los chips: el día (o la semana en Semana), en la sede elegida.
  const chipCounts = useMemo(() => {
    if (view === "month") return monthCounts ?? {};
    const scope = isDayScoped(view) ? locBookings.filter((b) => toARDateKey(b.scheduledFor) === dayKey) : locBookings;
    return countByPractitioner(scope);
  }, [locBookings, view, dayKey, monthCounts]);
  // Conteos del filtro de sala: todos los filtros menos el de sala, con el
  // mismo alcance que los chips (el día, o la semana en Semana).
  // B1 (SRZ): "Todas las salas" = los no cancelados de esa base, no la suma
  // de las opciones (con "Todas las sedes" hay turnos en salas de otra sede).
  const roomCounts = useMemo(() => {
    if (roomCount < 2) return null;
    const base = applyAgendaFilters(allBookings, filters, filterCtx, { except: ["roomId"] });
    const scoped = isDayScoped(view) ? base.filter((b) => toARDateKey(b.scheduledFor) === dayKey) : base;
    return { counts: countByRoom(scoped), total: scoped.filter((b) => b.status !== "CANCELLED").length };
  }, [roomCount, allBookings, filters, filterCtx, view, dayKey]);
  // Sala en las tarjetas: solo si aporta (2+ salas visibles, fuera de "Por
  // sala" y sin filtro de sala). Con "Todas las sedes" se ven turnos de todas.
  const cardRooms = showRoomOnCards({
    view,
    roomCount: locationId == null ? rooms.length : roomCount,
    roomFilter: roomId,
  })
    ? roomById
    : null;

  // ── Grilla: ventana, franjas y bloqueos ────────────────────────────────────
  const tenantHours = props.businessHours ?? AGENDA_HOURS_FALLBACK;
  // [AS-2g] Filas de Día/Semana: `zoomSet ? zoom : agendaSlotMinutes` (plan §23.8; antes `=== 30 ? 30 : 60`, que
  // leía un 15 como 60). Las vistas reciben la ventana con la fila ya resuelta, así las filas rayadas
  // (`blockedRowsOf`) y las que dibujan Día/Semana son las mismas.
  const rowStep = agendaGridZoom("timeline", prefs, tenantHours.slotMinutes);
  const hours = useMemo(
    () => ({ start: tenantHours.start, end: tenantHours.end, slotMinutes: rowStep }),
    [tenantHours.start, tenantHours.end, rowStep]
  );
  const tenantWindow: MinuteWindow = useMemo(
    () => availability?.tenantHours ?? { startMin: hours.start * 60, endMin: hours.end * 60 },
    [availability?.tenantHours, hours.start, hours.end]
  );
  const blocks = useMemo(() => (availability ? layoutBlocks(availability) : []), [availability]);
  const capOf = useMemo(() => (availability ? capOfFromAvailability(availability) : () => null), [availability]);
  const rangesOf = useCallback(
    (key: string): Record<string, LayoutRange[]> => {
      if (availability) return rangesForDay(availability, key, "working");
      // Sin disponibilidad: el horario del consultorio para todos (como antes).
      return Object.fromEntries(visiblePracs.map((p) => [p.id, [{ ...tenantWindow }]]));
    },
    [availability, visiblePracs, tenantWindow]
  );
  const lockStatesOf = useCallback(
    (key: string): Record<string, DayLockState | undefined> => {
      const day = availability?.days.find((d) => d.dayKey === key);
      return Object.fromEntries(visiblePracs.map((p) => [p.id, day?.byPractitioner[p.id]?.dayLockState]));
    },
    [availability, visiblePracs]
  );
  const dayLockOf = useCallback(
    (key: string): AggregatedDayLock | null => {
      if (!availability) return null;
      return aggregateDayLock(Object.values(lockStatesOf(key)));
    },
    [availability, lockStatesOf]
  );
  /** Filas bloqueadas para todos los visibles (vista Día/Semana, filas del tenant). */
  const blockedRowsOf = useCallback(
    (key: string): Map<number, string | null> | null => {
      if (!availability || blocks.length === 0) return null;
      const { start, end } = dayWindow(key);
      const touching = blocks.filter((b) => new Date(b.startsAt) < end && new Date(b.endsAt) > start);
      if (touching.length === 0 || hours.end <= hours.start) return null;
      const layout = buildPractitionerColumns(
        visiblePracs.map((p) => ({ id: p.id, name: p.name })),
        EMPTY,
        {
          dayKey: key,
          zoom: rowStep,
          ranges: rangesOf(key),
          blocks: touching,
          capOf,
          now: NO_CLOCK,
          window: { startMin: hours.start * 60, endMin: hours.end * 60 },
          locationId,
        }
      );
      return blockedRows(layout.columns);
    },
    [availability, blocks, hours.start, hours.end, visiblePracs, rowStep, rangesOf, capOf, locationId]
  );

  const weekDays = useMemo(() => weekDayKeys(weekStartKey), [weekStartKey]);
  // [CF2-AG1] D-CF2-6: también en las vistas de un día, para que la tira picker muestre qué días de la semana están
  // bloqueados (solo lo muestra; el candado interactivo sigue junto al título). Siete `aggregateDayLock` por render.
  const weekLocks = useMemo(
    () =>
      view === "week" || isDayScoped(view)
        ? Object.fromEntries(weekDays.map((k) => [k, dayLockOf(k) ?? undefined]))
        : {},
    [view, weekDays, dayLockOf]
  );
  const weekBlocked = useMemo(
    () => (view === "week" ? Object.fromEntries(weekDays.map((k) => [k, blockedRowsOf(k) ?? undefined])) : {}),
    [view, weekDays, blockedRowsOf]
  );
  const todayLock = useMemo(() => (isDayScoped(view) ? dayLockOf(dayKey) : null), [view, dayKey, dayLockOf]);
  const todayBlocked = useMemo(
    () => (view === "timeline" ? blockedRowsOf(dayKey) : null),
    [view, dayKey, blockedRowsOf]
  );

  const practitionerLayout = useMemo(() => {
    if (view !== "practitioner") return null;
    return buildPractitionerColumns(
      visiblePracs.map((p) => ({ id: p.id, name: p.name })),
      visibleBookings,
      {
        dayKey,
        zoom: prefs.zoom,
        ranges: rangesOf(dayKey),
        blocks,
        capOf,
        now: layoutNow,
        fallback: tenantWindow,
        locationId,
        // IAM-4b: los turnos de quien no tiene columna (turnos viejos de la
        // Secretaria, profesional suspendido) van a «Otros» en vez de
        // desaparecer de la vista. Con chips elegidos no llegan acá (los
        // filtra `applyAgendaFilters`).
        othersColumn: true,
      }
    );
  }, [view, visiblePracs, visibleBookings, dayKey, prefs.zoom, rangesOf, blocks, capOf, layoutNow, tenantWindow, locationId]);

  // ── Candado del día (B4.4) ─────────────────────────────────────────────────
  const [lockDialog, setLockDialog] = useState<null | { dayKey: string; initial: string[] | null }>(null);
  const dayScopeIds = selectedIds.length > 0 ? selectedIds : null;
  const openDayLock = (key: string, columnPractitionerId?: string) => {
    const target = columnPractitionerId ? [columnPractitionerId] : dayScopeIds;
    if (!canOpenDayLock(caps, ownPractitionerId, target)) {
      toast.info("Solo podés bloquear tu propia agenda.");
      return;
    }
    setLockDialog({
      dayKey: key,
      initial: dayLockInitialScope({ caps, ownPractitionerId, selectedIds, columnPractitionerId }),
    });
  };
  /** Botón de candado de un día (header de Día/Lista/Por profesional y de cada día de la Semana). */
  const renderDayLock = (key: string, lock: AggregatedDayLock | null, compact: boolean) => {
    if (!lock || lock.status === "off") return null;
    const allowed = canLockAny && canOpenDayLock(caps, ownPractitionerId, dayScopeIds);
    // Sin permiso y abierto: no hay nada que decir.
    if (!allowed && lock.status === "open") return null;
    return (
      <DayLockButton
        state={lock.status}
        reason={lock.detail}
        onClick={() => openDayLock(key)}
        disabled={!allowed}
        compact={compact}
      />
    );
  };
  const lockDialogBlocks = useMemo(
    () => (lockDialog && availability ? dayLockExistingBlocks(availability, lockDialog.dayKey) : []),
    [lockDialog, availability]
  );

  // ── Turno nuevo ────────────────────────────────────────────────────────────
  // Profesional por defecto: el de la columna clickeada; si no, el único chip
  // elegido; si no, el del usuario (si está entre los elegidos o no hay
  // filtro); si no, el primero elegido.
  // IAM-4a/4b: el usuario que no atiende (Secretaria, Facturación) no tiene
  // `ownPractitionerId`: sin filtro queda null y el modal OBLIGA a elegir
  // (`initialPractitionerId`), en vez de caer en silencio al primero.
  const defaultPractitionerId =
    selectedIds.length === 1
      ? selectedIds[0]
      : selectedIds.length > 1
        ? ownPractitionerId && selectedIds.includes(ownPractitionerId)
          ? ownPractitionerId
          : selectedIds[0]
        : ownPractitionerId;

  // ── Navegación (DayKeys AR, `lib/agenda-client-state`) ─────────────────────
  const go = (next: { view?: AgendaView; dayKey?: string; open?: string }) =>
    navigate(
      agendaHref({ view: next.view ?? view, dayKey: next.dayKey ?? dayKey, selectedIds, insurerKey, open: next.open })
    );
  const segment = segmentOf(view);
  // CF2 (A.4, A-K): Día / Semana / Mes / Lista / Recepción. «Mes» solo con `agenda.viewAll` (la puerta del resumen).
  const segments: ViewSegment[] = [
    "day",
    "week",
    ...(canMonth ? (["month"] as const) : []),
    "list",
    ...(canReception ? (["reception"] as const) : []),
  ];
  // CF2 (D-CF2-2): QUÉ agenda se mira, como título («Tu agenda · …», «Agenda de …», «Todos los profesionales (N)»).
  // null con un solo profesional: el toolbar queda byte a byte como antes (la fecha es el h1).
  const scopeHeading = useMemo(
    () => scopeHeadingOf({ view, selectedIds, ordered, ownPractitionerId }),
    [view, selectedIds, ordered, ownPractitionerId]
  );
  // CF2 (A.4): sin turnos de la semana no hay filtros de obra social ni de sala (filtran filas que el Mes no tiene) ni
  // leyenda de servicios/plan (resalta tarjetas). La sede sí: el resumen se pide por sede.
  const isMonth = view === "month";
  const onModeChange = (mode: AgendaMode) => {
    if (mode !== prefs.mode) persistPrefs({ mode });
    go({ view: dayViewFor(mode, practitionerCount, roomCount) });
  };
  const onLocationChange = (id: string | null) => {
    // D2: el server limpia la sala al cambiar de sede; acá también, para el
    // estado optimista. Sin sala guardada el patch es el de siempre.
    persistPrefs(prefs.roomId != null ? { locationId: id, roomId: null } : { locationId: id });
  };

  // «En vivo» completo en desktop y solo el punto en mobile (el texto largo de
  // «Sin conexión en vivo · se actualiza cada 60 s» rompía la fila del
  // título). Reusa el par `diag-desktop`/`diag-mobile` de globals.css (1023 px)
  // en vez de sumar CSS; el que no se ve tiene `display: none` y los lectores
  // de pantalla no lo anuncian dos veces.
  const liveIndicator =
    rt.state === "off" ? null : (
      <>
        <span className="diag-desktop">
          <LiveIndicator state={rt.state} />
        </span>
        <span className="diag-mobile">
          <LiveIndicator state={rt.state} compact />
        </span>
      </>
    );

  // ── Swipe de día (MB-1a, C-MB3 / MB-D11) ───────────────────────────────────
  // Solo en Día (`timeline`) y solo con el dedo: deslizar a la izquierda = día siguiente, a la derecha = anterior
  // (salteando los días que la agenda no muestra). No es el único camino: la tira de días y las flechas siguen. La
  // decisión (umbral, dirección, cancelaciones) es `lib/agenda-swipe.ts`; acá solo se navega. El tracker se crea una
  // vez y lee la navegación vigente por ref (un handler nuevo por render cortaría un gesto a mitad de camino).
  const swipeNavRef = useRef<(delta: 1 | -1) => void>(() => {});
  useEffect(() => {
    swipeNavRef.current = (delta) =>
      go({
        dayKey: adjacentVisibleDay(dayKey, delta, {
          showSaturday: agenda.agendaShowSaturday,
          showSunday: agenda.agendaShowSunday,
        }),
      });
  });
  const swipe = useMemo(() => createSwipeTracker((d) => swipeNavRef.current(d)), []);
  // C-MB4: alto fijo (≥ 768) solo en las vistas de grilla, que scrollean adentro; Lista y Recepción son listas y
  // siguen creciendo con la página.
  const fitsViewport = view === "timeline" || view === "practitioner" || view === "room" || view === "week";

  const hasServiceLegend = props.services.some((s) => s.color);
  const anchorDate = useMemo(() => instantAt(dayKey, 12 * 60), [dayKey]);
  // [MB2-AG] La leyenda (servicios + plan) es un nodo: abajo de la grilla en tablet/escritorio y en la hoja de «⋯» en el
  // celular. Es el mismo resaltado en los dos lugares (`toggleLegend`).
  const legendContent =
    hasServiceLegend || plansEnabled ? (
      <>
      {hasServiceLegend && (
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            color: "var(--navy-300)",
            marginRight: 4,
          }}
        >
          Servicios
        </span>
      )}
      {props.services
        .filter((s) => s.color)
        .map((s) => {
          const own: AgendaHighlight = { kind: "service", serviceId: s.id };
          const active = sameHighlight(highlight, own);
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => toggleLegend(own)}
              title={active ? "Quitar resaltado" : "Resaltar estos turnos"}
              className={viewStyles.legendBtn}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "4px 10px",
                borderRadius: 999,
                border:
                  "1px solid " + (active ? "var(--navy-900)" : "rgba(15,30,51,0.12)"),
                background: active ? "rgba(15,30,51,0.06)" : "transparent",
                fontSize: 11.5,
                fontWeight: 600,
                color: "var(--navy-700)",
                cursor: "pointer",
              }}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 999,
                  background: s.color ?? "rgba(15,30,51,0.2)",
                  flexShrink: 0,
                }}
              />
              {s.name}
            </button>
          );
        })}
      {plansEnabled && (
        <>
          {hasServiceLegend && (
            <span
              aria-hidden="true"
              style={{ width: 1, height: 16, background: "rgba(15,30,51,0.12)", margin: "0 4px" }}
            />
          )}
          <SsrHold ready={planLegendReady}>
            <PlanLegendC highlight={highlight} onToggle={toggleLegend} counts={planCounts} />
          </SsrHold>
        </>
      )}
      </>
    ) : null;
  // [MB2-AG] Turnos por día de la semana cargada, para el calendario del selector de día.
  const dayCounts = useMemo(
    () => Object.fromEntries(weekDays.map((k) => [k, bookingsByDay.get(k)?.length ?? 0])),
    [weekDays, bookingsByDay]
  );
  const multi = practitionerCount > 1;

  return (
    // MB-1a (C-MB4): antes un `minHeight` inline de 100vh menos 60 px; ahora `.agendaRoot` (alto fijo ≥ 768 con
    // `data-fit`, `dvh` con respaldo `vh`). Ver `views.module.css`.
    <div className={viewStyles.agendaRoot} data-fit={fitsViewport || undefined} data-chrome={chrome}>
      <AgendaToolbar
        anchor={anchorDate}
        segment={segment}
        segments={segments}
        onSegmentChange={(s) => go({ view: viewForSegment(s, { mode: prefs.mode, practitionerCount, roomCount }) })}
        hiddenLabel={hiddenLabel}
        onShowAll={() => setVisibility(DEFAULT_AGENDA_VISIBILITY)}
        onNavigateWeeks={(w) => go({ dayKey: shiftDayKey(dayKey, w * 7) })}
        // [MB2-AG] E5: sin la tira de días (celular, tablet y escritorio bajo), las flechas de las vistas de un día
        // mueven de a un día, salteando los que la agenda no muestra (mismo criterio que el swipe).
        onNavigateDays={(d) =>
          go({
            dayKey: adjacentVisibleDay(dayKey, d, {
              showSaturday: agenda.agendaShowSaturday,
              showSunday: agenda.agendaShowSunday,
            }),
          })
        }
        // [MB2-AG] E3: el selector de día dice cuántos turnos tiene el día (los mismos que contaba la tira) y su hoja
        // muestra el calendario con los conteos de la semana cargada.
        dayCount={bookingsByDay.get(dayKey)?.length ?? 0}
        dayCounts={dayCounts}
        todayKey={toARDateKey(now)}
        onPickDay={(k) => go({ dayKey: k })}
        // [MB2-ZF1] (ZA-M2) Los candados de la semana en el calendario del selector (sin tira, era el único lugar).
        dayLocks={weekLocks}
        // [MB2-ZF1] (ZB-M5) El puente a /sala va en la 2.ª fila de la barra y no en la fila de chips de Recepción.
        deskLink={view === "reception" && canReception}
        // CF2 (A.4): ±1 mes con el día acotado al último del mes de destino (31-ene + 1 = 28-feb, `shiftMonthDay`).
        onNavigateMonths={(d) => go({ dayKey: shiftMonthDay(dayKey, d) })}
        scopeHeading={scopeHeading}
        onToday={() => go({ dayKey: toARDateKey(new Date()) })}
        // SRZ M2: en "Por sala" ni chips ni el select de respaldo (filtrarían
        // lo que la sala tiene que mostrar entero).
        practitioners={view === "room" ? EMPTY : props.practitioners}
        practitionerFilterId={selectedIds.length === 1 ? selectedIds[0] : null}
        onPractitionerFilterChange={(val) => setSelectedIds(val ? [val] : [])}
        density={prefs.density}
        onDensityChange={(density) => persistPrefs({ density })}
        visibility={visibility}
        onVisibilityChange={setVisibility}
        exportFromKey={weekStartKey}
        onCreate={() => setCreating({})}
        modeToggle={
          showModeToggle(view, practitionerCount, toggleRoomCount) ? (
            <ModeToggle
              mode={view === "room" ? "room" : view === "practitioner" ? "practitioner" : "day"}
              // Sin salas: las 2 opciones de siempre (markup idéntico).
              options={
                toggleRoomCount > 0
                  ? availableAgendaModes(practitionerCount, toggleRoomCount).map((m) => AGENDA_MODE_OPTIONS[m])
                  : undefined
              }
              onChange={onModeChange}
            />
          ) : null
        }
        modeState={
          showModeToggle(view, practitionerCount, toggleRoomCount)
            ? {
                mode: view === "room" ? "room" : view === "practitioner" ? "practitioner" : "day",
                options:
                  toggleRoomCount > 0
                    ? availableAgendaModes(practitionerCount, toggleRoomCount).map((m) => AGENDA_MODE_OPTIONS[m])
                    : [AGENDA_MODE_OPTIONS.day, AGENDA_MODE_OPTIONS.practitioner],
                onChange: onModeChange,
              }
            : null
        }
        practitionersCount={multi && view !== "room" ? (selectedIds.length > 0 ? selectedIds.length : practitionerCount) : null}
        practitionerChips={
          multi && view !== "room" ? (
            <SsrHold ready={practitionerChipsReady}>
              <PractitionerChipsC
                // CF2 (D-CF2-2): alto 36 y scroll horizontal. [MB2-AG] En la hoja de «Profesionales (n)» bajan de
                // renglón (CSS de la hoja); en línea solo en escritorio alto.
                layout="heading"
                practitioners={ordered.map((p) => ({ ...p, count: chipCounts[p.id] ?? 0 }))}
                selectedIds={selectedIds}
                onChange={setSelectedIds}
                favoriteIds={prefs.favoritePractitionerIds}
                onToggleFavorite={(id) =>
                  persistPrefs({ favoritePractitionerIds: toggleFavoritePractitioner(prefs.favoritePractitionerIds, id) })
                }
              />
            </SsrHold>
          ) : null
        }
        locationFilter={
          <>
            <LocationFilter locations={props.locations ?? EMPTY} value={locationId} onChange={onLocationChange} />
            {roomCount >= 2 && !isMonth && (
              <SsrHold ready={roomFilterReady}>
                <RoomFilterC
                  rooms={scopeRooms}
                  value={roomId}
                  onChange={(id) => persistPrefs({ roomId: id })}
                  counts={roomCounts?.counts}
                  total={roomCounts?.total}
                />
              </SsrHold>
            )}
          </>
        }
        // `dayLock` es el slot junto al título: ahí va también el «En vivo»
        // (SV09). Con realtime `off` el indicador no dibuja nada y el header
        // es el de SR byte a byte (golden en el render test).
        dayLock={
          view === "timeline" || view === "list" || view === "practitioner" || view === "room"
            ? renderDayLock(dayKey, todayLock, false)
            : null
        }
        live={liveIndicator}
        legend={isMonth ? null : legendContent}
        // [AS-2g] La «Franja» se ve en todos los modos (antes solo Por profesional/sala) y marca la de la vista:
        // en Día/Semana, la del consultorio hasta que el usuario elige una (`zoomSet`, que escribe esta elección).
        // CF2 (A.4): en Mes no hay filas ni tarjetas: sin «Franja» ni alcance de plan en el menú Vista.
        zoom={isMonth ? null : agendaGridZoom(view, prefs, tenantHours.slotMinutes)}
        onZoomChange={(zoom) => persistPrefs(zoomChoicePatch(zoom))}
        planScope={isMonth ? null : planScope}
        onPlanScopeChange={setPlanScope}
        insurerFilter={
          insurerFilterOn && !isMonth ? (
            <SsrHold ready={insurerFilterReady}>
              <InsurerFilterC insurers={props.insurers} value={insurerKey} onChange={setInsurer} />
            </SsrHold>
          ) : null
        }
        insurerHiddenLabel={insurerHiddenLabel}
      />

      {/* [CF2-AG1] D-CF2-6: en Semana no va la tira de afuera; el encabezado es el de la grilla (ver `weekLocks`). */}
      {/* [MB2-AG] E3/E5: la tira solo en escritorio alto (≥ 1024 y ≥ 900 de alto, `.stripWrap`). En el celular, la
          tablet y el escritorio bajo la reemplaza el selector de día con su conteo (cada píxel de cabecera es grilla
          que no se ve: R-MB-03/R-MB-12). La opción «Tira de días» de Apariencia sigue mandando donde se dibuja. */}
      {showDayHeader && view !== "week" && (
        <div className={viewStyles.stripWrap}>
          <SsrHold ready={weekStripReady}>
            <WeekStripC
              weekDays={weekDays}
              dayKey={dayKey}
              bookingsByDay={bookingsByDay}
              showSaturday={agenda.agendaShowSaturday}
              showSunday={agenda.agendaShowSunday}
              onPick={(k) => go({ dayKey: k })}
              dayLocks={weekLocks}
            />
          </SsrHold>
        </div>
      )}

      {/* G5 (PF1.1): en Lista el contenedor no estira hasta el pie de la pantalla, así la leyenda queda pegada a la
          tabla (antes flotaba ~150 px abajo). Día/Semana/columnas sí estiran: su card scrollea adentro. */}
      <div
        style={{ flex: view === "list" ? "0 1 auto" : 1, minHeight: 0 }}
        className={view === "timeline" ? viewStyles.swipeDay : undefined}
        onPointerDown={view === "timeline" ? swipe.onPointerDown : undefined}
        onPointerUp={view === "timeline" ? swipe.onPointerUp : undefined}
        onPointerCancel={view === "timeline" ? swipe.onPointerCancel : undefined}
      >
        {/* SV09: las cards leen el flash del contexto (no se pasa por cada vista). */}
        <BookingFlashContext.Provider value={flashIds}>
          <AgendaHideContext.Provider value={hideCancelled}>
          <MoneyViewerContext.Provider value={canSeeMoney}>
            {/* PF1.1 (C-PF1.2): la entrada de la vista es CSS (`.k-page-in`, 120 ms, sin animación con movimiento
                reducido). Antes era `motion.div` con `AnimatePresence mode="wait"`: además de meter framer completo en
                el first load, el `initial={{ opacity: 0 }}` dejaba la vista SSR invisible hasta hidratar (LCP) y el
                «wait» demoraba cada cambio de día/vista lo que duraba la salida. El `key` remonta igual que antes.
                GA · LOAD-AG (handoff de TRX-A): en Semana va `.k-swap`: mientras `html[data-nav]` (lo prende `go()`)
                la grilla vieja se atenúa al 50 % y la semana nueva sube desde 50 %, en vez de quedar congelada. */}
            <div key={`${view}-${dayKey}`} className={view === "week" ? "k-swap" : "k-page-in"} style={{ height: "100%" }}>
              {/* MB-Z-F2: congela el HTML del server de la vista dinámica hasta su chunk (CLS; `views/view-chunks.ts`). */}
              <SsrHold ready={viewReady} wrap={agendaViewChunks(view).length > 0}>
                {view === "timeline" && (
                  <TimelineView
                    bookings={todayList}
                    dayKey={dayKey}
                    onCreate={(iso) => setCreating({ defaultISO: iso })}
                    onEdit={setEditing}
                    density={prefs.density}
                    businessHours={hours}
                    highlight={highlight}
                    practitionerById={initialsById}
                    now={now}
                    blockedRows={todayBlocked}
                    dayLocked={todayLock?.status === "locked" ? { detail: todayLock.detail } : null}
                    roomById={cardRooms}
                  />
                )}
                {view === "practitioner" && practitionerLayout && (
                  <PractitionerDayViewC
                    dayKey={dayKey}
                    layout={practitionerLayout}
                    practitioners={visiblePracs}
                    zoom={prefs.zoom}
                    density={prefs.density}
                    now={now}
                    // IAM-4b: la columna «Otros» no es un profesional: el turno nuevo
                    // sale sin profesional de columna (cae al default o hay que elegir).
                    onSlotClick={(practitionerId, iso) =>
                      setCreating(
                        practitionerId === OTHERS_COLUMN_ID ? { defaultISO: iso } : { defaultISO: iso, practitionerId }
                      )
                    }
                    onBookingClick={setEditing}
                    highlight={highlight}
                    lockStateByPractitioner={availability ? lockStatesOf(dayKey) : undefined}
                    onDayLockClick={
                      canLockAny && availability
                        ? (pid) =>
                            pid === OTHERS_COLUMN_ID
                              ? toast.info("«Otros» junta turnos de quien no tiene agenda: no se bloquea.")
                              : openDayLock(dayKey, pid)
                        : undefined
                    }
                    roomById={cardRooms}
                  />
                )}
                {view === "room" && (
                  <RoomDayPanelC
                    dayKey={dayKey}
                    scopeRooms={scopeRooms}
                    roomId={roomId}
                    bookings={visibleBookings}
                    availability={availability}
                    blocks={blocks}
                    locationId={locationId}
                    primaryLocationId={primaryLocationId}
                    zoom={prefs.zoom}
                    density={prefs.density}
                    now={now}
                    layoutNow={layoutNow}
                    fallback={tenantWindow}
                    onSlotClick={(id, iso) => setCreating(roomSlotCreating(id, iso))}
                    onBookingClick={setEditing}
                    highlight={highlight}
                    practitionerById={roomPractitionerById}
                    canConfigureRooms={canConfigureRooms}
                    fallbackLocationName={
                      locationId == null ? (props.locations?.find((l) => l.id === primaryLocationId)?.name ?? null) : null
                    }
                  />
                )}
                {view === "week" && (
                  <WeekGridViewC
                    weekDays={weekDays}
                    onPickDay={(k) => go({ view: dayViewFor(prefs.mode, practitionerCount, roomCount), dayKey: k })}
                    now={now}
                    bookings={visibleBookings}
                    onEdit={setEditing}
                    businessHours={hours}
                    showSaturday={agenda.agendaShowSaturday}
                    showSunday={agenda.agendaShowSunday}
                    highlight={highlight}
                    practitioners={initialsById ? visiblePracs : null}
                    dayLocks={weekLocks}
                    blockedByDay={weekBlocked}
                    renderDayLock={(k) => renderDayLock(k, weekLocks[k] ?? null, true)}
                    roomById={cardRooms}
                  />
                )}
                {/* MB-1a (C-MB3 / MB-D10): < 768 la Semana es una lista por día (la grilla se oculta por CSS). */}
                {view === "week" && (
                  <WeekDayListC
                    weekDays={weekDays}
                    showSaturday={agenda.agendaShowSaturday}
                    showSunday={agenda.agendaShowSunday}
                    bookings={visibleBookings}
                    onEdit={setEditing}
                    highlight={highlight}
                    practitionerById={initialsById}
                    roomById={cardRooms}
                    dayLocks={weekLocks}
                    renderDayLock={(k) => renderDayLock(k, weekLocks[k] ?? null, true)}
                    anchorDayKey={dayKey}
                    now={now}
                  />
                )}
                {view === "list" && (
                  <ListViewC
                    bookings={todayList}
                    onEdit={setEditing}
                    highlight={highlight}
                    practitionerById={initialsById}
                    now={now}
                    roomById={cardRooms}
                  />
                )}
                {view === "month" && (
                  <MonthViewC
                    initial={props.initialMonth ?? null}
                    anchorDayKey={dayKey}
                    todayKey={toARDateKey(now)}
                    selectedPractitionerIds={selectedIds}
                    practitioners={ordered}
                    locationId={locationId}
                    hideNoShow={!visibility.showNoShow}
                    showSaturday={agenda.agendaShowSaturday}
                    showSunday={agenda.agendaShowSunday}
                    density={prefs.density}
                    initialMode={prefs.monthMode}
                    // [CF5-MES25] Un turno de la lista del día (mobile) abre el Día con su drawer (`?open=`).
                    onPickDay={(k, o) =>
                      go({ view: dayViewFor(prefs.mode, practitionerCount, roomCount), dayKey: k, open: o?.open })
                    }
                    onCounts={setMonthCounts}
                  />
                )}
                {view === "reception" && (
                  <ReceptionViewC
                    dayKey={dayKey}
                    bookings={todayList}
                    practitioners={visiblePracs}
                    now={now}
                    canOperate={canReception}
                    // [MB2-ZF1] (ZB-M5) El link a /sala lo dibuja la barra de la agenda (`deskLink`).
                    deskLink={false}
                    // [CF2-RC] D-CF2-3: «Cobrar» en la fila, con la misma regla que el server (`canCollectCopago`): la
                    // Secretaria (`billing.collect`) todo, el profesional (`billing.collectOwn`) lo suyo; sin cobro, null
                    // (el markup de antes).
                    collect={receptionCollect}
                    // EV2-3c: toast «Cargar evolución» al marcar «Atendido» un turno propio.
                    clinicalNoteViewer={{ practitionerId: ownPractitionerId, canReadClinical: caps.has("clinical.read") }}
                    // La columna "Sala" depende solo de que haya salas (la Secretaria
                    // deriva al paciente aunque haya un solo consultorio).
                    roomById={rooms.length > 0 ? roomById : null}
                    onOpenBooking={setEditing}
                    onChanged={(b, opts) => {
                      markOwn(b.id);
                      setOverrides((o) => ({ ...o, [b.id]: b }));
                      // PF-0d: en el OK `markReceptionAction` hace `revalidatePath`
                      // y la respuesta de la action ya trae el árbol RSC nuevo de
                      // /agenda (`props.bookings` cambia solo): un `router.refresh()`
                      // acá era un segundo render entero (+203 ms, PERF.md §PF-0).
                      // refresh-ok: "cambió en otra sesión" — la action NO revalida, hay que traer la versión vigente.
                      if (opts?.stale) router.refresh();
                    }}
                  />
                )}
              </SsrHold>
            </div>
          </MoneyViewerContext.Provider>
          </AgendaHideContext.Provider>
        </BookingFlashContext.Provider>
        {hideReq && (
          <HideCancelledRun key={hideReq.id} booking={hideReq} onConfirmed={() => markOwn(hideReq.id)} onDone={() => setHideReq(null)} />
        )}
      </div>

      {/* [MB2-AG] < 768 la leyenda va en la hoja de «⋯» (G1): abajo de la grilla quedaba lejos y empujaba la página. */}
      {legendContent && !isMonth && (
        <div
          className={viewStyles.legendRow}
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            padding: "10px 4px 2px",
            alignItems: "center",
          }}
        >
          {legendContent}
        </div>
      )}

      <AnimatePresence>
        {creating && (
          <BookingModal
            key="booking-create"
            // GA WA2 (BK): el botón «Nuevo turno» precarga solo el día; la hora la da la celda o el servicio (orden servicio → días → horas).
            defaultISO={creating.defaultISO}
            defaultDayKey={dayKey}
            whatsappConsent={props.whatsapp ? { active: true, consentDefault: props.whatsappConsentDefault === true } : null}
            defaultPatientId={creating.defaultPatientId ?? null}
            defaultPractitionerId={creating.practitionerId ?? defaultPractitionerId}
            services={props.services}
            practitioners={props.practitioners}
            patients={props.patients}
            insurers={props.insurers}
            enabledServiceIds={availability?.enabledServiceIds ?? null}
            locations={props.locations ?? null}
            capabilities={props.capabilities ?? null}
            viewerPractitionerId={ownPractitionerId}
            defaultLocationId={locationId}
            rooms={roomsOn ? (props.rooms ?? null) : null}
            defaultRoomId={creating.defaultRoomId}
            onClose={() => setCreating(null)}
            onSaved={() => {
              // El id del alta lo decide el server: silencio general unos segundos.
              markOwn(null, { quiet: true });
              setCreating(null);
              // PF-0d: sin `router.refresh()`. `createBooking`/`createBookingsBatch`
              // (y `setPatientDefaultCopago`) hacen `revalidatePath` en todo OK,
              // así que la respuesta de la action ya trajo la agenda nueva.
            }}
          />
        )}
      </AnimatePresence>

      <BookingDrawer
        booking={editingBooking}
        // T3-Y: «Se imputa a …» del modal de cobro. El nombre público ya viene en el bootstrap (`displayMemberName`):
        // ni cable nuevo ni lista nueva, solo el string del profesional del turno abierto.
        practitionerName={editingBooking ? props.practitioners.find((p) => p.id === editingBooking.practitionerId)?.name ?? null : null}
        capabilities={props.capabilities ?? null}
        viewerPractitionerId={ownPractitionerId}
        onlineMoney={props.onlineMoney}
        whatsapp={props.whatsapp === true}
        rooms={rooms}
        primaryLocationId={primaryLocationId}
        locationAddresses={locationAddresses}
        onClose={() => setEditing(null)}
        onSaved={() => {
          // Mover en serie / re-planificar tocan otros turnos del plan: silencio general.
          markOwn(editing?.id ?? null, { quiet: true });
          setEditing(null);
          // PF-0d: sin `router.refresh()`. Todas las actions que terminan en
          // `onSaved` revalidan en su OK (`updateBooking`, `setBookingStatus`,
          // `archiveBooking` → "/agenda"; `removeBookingFromPlan`,
          // `linkBookingToSession`, `generatePlanBookings`, `movePlanSeries` →
          // `/pacientes/<id>` + tags). En Next 14.2 CUALQUIER revalidación en la
          // action devuelve el árbol de la página actual (revalidate.js:
          // `pathWasRevalidated = true` sin mirar la ruta; action-handler.js:
          // `skipFlight: !pathWasRevalidated`); el canario está en
          // tests/unit/refresh-ratchet.test.ts.
        }}
      />

      {lockDialog && (
        <DayLockDialog
          open
          dayKey={lockDialog.dayKey}
          practitioners={lockPractitioners}
          initialPractitionerIds={lockDialog.initial}
          locations={(props.locations ?? EMPTY).map((l) => ({ id: l.id, name: l.name }))}
          canBlockAll={caps.has("agenda.manageBlocks")}
          ownPractitionerId={ownPractitionerId}
          existingBlocks={lockDialogBlocks}
          rooms={roomsOn ? props.rooms : undefined}
          onClose={() => setLockDialog(null)}
          onDone={() => {
            markOwn(null, { quiet: true });
            setLockDialog(null);
            // PF-0d: sin `router.refresh()`. `onDone` solo corre si hubo
            // escritura (`wrote`), y `applyDayLock`/`removeDayLock` con algo
            // borrado hacen `revalidatePath("/agenda")`: el árbol ya llegó con la
            // respuesta de la action, mientras el diálogo seguía abierto.
          }}
        />
      )}
    </div>
  );
}
