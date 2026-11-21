"use client";

import { USER_NO_NAME } from "@/lib/display-name";
import { useState, useTransition } from "react";
import { Card } from "@/components/ui/card";
import { Avatar } from "@/components/ui/avatar";
import { Button, ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import {
  IconActivity,
  IconArrow,
  IconBookmark,
  IconCal,
  IconSearch,
  IconUsers,
  IconChart,
  IconHeart,
  IconSettings,
} from "@/components/ui/icons";
import { useTweaks } from "@/components/layout/tweaks-context";
import { openCommandPalette, preloadCommandPalette } from "@/components/layout/command-palette-launcher";
import type { DashboardData } from "@/lib/dashboard";
import { dismissReminder, restoreReminder } from "@/lib/notifications";
import type { KpiKey, Preferences } from "@/lib/preferences-constants";
import { effectivePinnedKpis } from "@/lib/dashboard-kpi-options";
import { greetingLine, todayHeadlineLead, type CountsScope } from "@/lib/dashboard-logic";
import { SAVE_COPY, classifyThrown } from "@/lib/save-action-core";
import { useToast } from "@/components/ui/toast";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { MiniCalendar } from "@/components/dashboard/mini-calendar";
import { SessionsChart } from "@/components/dashboard/sessions-chart";
import { RecentPatients } from "@/components/dashboard/recent-patients";
import { PinKpiButton } from "@/components/dashboard/pin-kpi-button";
import { RevenueCard } from "@/components/dashboard/revenue-card";
import { CashTodayCard } from "@/components/dashboard/cash-today-card";
import { PortalWindowsNotice } from "@/components/dashboard/portal-windows-notice";
import { KPI_STAGGER_MS, dashboardKpis, type KpiIcon, type KpiView } from "@/components/dashboard/kpi-view";
import styles from "@/components/dashboard/dashboard.module.css";
import { HOME_INDICATORS_LABEL, ProfileMenu, SettingsModalLazy, preloadSettingsModal } from "@/components/global/profile-menu";

/**
 * PF1.1-dashboard (C-PF1/C-PF2/C-PF5): sin framer en el primer render (las entradas de KPIs, barras e ingresos son CSS
 * de `dashboard.module.css`), «Indicadores de Inicio», el «+ Agregar» y el menú «⋯» de recientes se bajan al abrirlos, y el layout
 * es un CSS Module con una columna bajo 768 (D1) y container queries para 1024×768 con el sidebar abierto.
 *
 * Gráfico y calendario quedan ESTÁTICOS (no `next/dynamic`): el calendario está arriba del pliegue a 1366×768 (primero
 * del aside) y el gráfico asoma en el borde; con `ssr: false` dejarían un hueco en el primer pintado (C-PF2 lo prohíbe)
 * y ninguno trae dependencias pesadas (sin framer desde esta sesión).
 *
 * El contador animado de los KPIs (`useCountUp`, 600 ms desde 0) se fue: el SSR pintaba «0» y el número real recién
 * llegaba con JS (C-PF1.2: lo visible en el primer render no depende de JS; con reduce motion igual arrancaba en 0
 * hasta hidratar).
 */
const KPI_ICONS: Record<KpiIcon, typeof IconUsers> = {
  users: IconUsers,
  cal: IconCal,
  activity: IconActivity,
  chart: IconChart,
  heart: IconHeart,
};

export function DashboardScreen({
  data,
  preferences,
  initialBookingDays,
}: {
  data: DashboardData;
  preferences: Preferences;
  initialBookingDays: number[];
}) {
  const { t } = useTweaks();
  const useSidebar = t.dashChrome === "sidebar";
  // EV1-A: el dashboard se arma por módulos (`useTenantModules`, lo publica el
  // AppShell). Sin `planes` (consultorio General) no hay recordatorio de altas
  // ni KPIs de planes; sin `sesiones`, lo que decía "sesiones" son "turnos" y
  // la tarjeta "Últimas sesiones registradas" (siempre vacía ahí) no se monta.
  // Fuera del provider el default es Kine PRO: lo de siempre.
  const modules = useTenantModules();
  const hasSessions = modules.has("sesiones");
  // CF5-D (decisión 2): sin `plans.manage` (Secretaria, Facturación, Titular que no atiende) no hay KPIs de planes ni
  // recordatorio de altas. Ausente en el DTO (fixtures viejos) = lo de antes.
  const seesPlans = data.seesPlans ?? true;
  const hasPlans = modules.has("planes") && seesPlans;
  const pinnedKpis = effectivePinnedKpis(data.pinnedKpis, data.revenueScope, modules, seesPlans);

  // PL-F1c: acá había un efecto que, al montar, pisaba la paleta de Tweaks con `preferences.palette`: elegías otra
  // en Tweaks (que solo iba a localStorage) y al pasar por Inicio volvía la anterior. Ahora la paleta del server la
  // siembra el layout `(app)` en `TweaksProvider` y Tweaks la guarda en el server: no hay nada que sincronizar acá.

  return (
    <div className={styles.root}>
      <div className={styles.main}>
        <DashHeader
          name={data.greetingName}
          honorific={data.greetingHonorific ?? null}
          todayCount={data.todayCount}
          countsScope={data.countsScope}
          kine={hasSessions}
          withSearch={useSidebar}
        />
        {/* PP-STAFF1 (R10): «Configurá los plazos del portal». Lo decide el server (`portalWindowsNotice`). */}
        {data.portalWindowsNotice && <PortalWindowsNotice />}
        {/* CF5-D: con 0 no hay recordatorio (ni la píldora «Recordatorio oculto · 0 pacientes»). */}
        {hasPlans && data.pinned.nearingDischarge > 0 && (
          <ReminderSlot
            initiallyDismissed={data.reminderDismissed}
            nearingDischarge={data.pinned.nearingDischarge}
            reminderKey={data.reminderKey}
          />
        )}
        <PinnedRow
          kpis={dashboardKpis({
            pinned: data.pinned,
            pinnedKpis,
            weeklyBars: data.weeklyBars,
            todayCount: data.todayCount,
            monthRevenue: data.monthRevenue,
            revenueScope: data.revenueScope,
            hasPlans,
            hasSessions,
          })}
          pinnedKpis={pinnedKpis}
          revenueScope={data.revenueScope}
          seesPlans={seesPlans}
        />
        <BottomRow bars={data.weeklyBars} recent={hasSessions ? data.recent : null} />
      </div>

      <aside className={styles.aside} aria-label="Resumen del día">
        {useSidebar ? (
          <div className={`${styles.accountRow} ${styles.oAccount} ${styles.accountMenuRow}`}>
            {/* CF-NOT: con la barra lateral la campana la monta el AppShell en el Sidebar y, bajo 768 px, en la barra móvil
                (ZF3 A1: pide solo la que se ve). Acá sería una segunda campana visible.
                [MB2-DASH] (R-MB-22, C-MB2-T) `accountMenuRow`: bajo 1024 y en tablet forzado el avatar ya está en el
                shell (barra de arriba o riel); esta fila se oculta por CSS (era la «burbuja suelta» con la inicial). */}
            <ProfileMenu
              name={data.greetingName || USER_NO_NAME}
              preferences={preferences}
              revenueScope={data.revenueScope}
              seesPlans={seesPlans}
              ownPublicBooking={data.ownPublicBooking}
            />
          </div>
        ) : (
          // PL-F (handoff 8): con la barra superior el `ProfileMenu` no se monta (lo reemplaza el menú de cuenta del
          // topbar), y «Ajustes» (paleta y KPIs fijadas) quedaba sin entrada. Este botón abre el mismo modal. GA SET-2M
          // (D-SET-12): el modal es «Indicadores de Inicio» (la paleta se fue a Apariencia) y el botón dice lo mismo.
          <div className={`${styles.accountRow} ${styles.oAccount}`}>
            <DashSettingsButton preferences={preferences} revenueScope={data.revenueScope} seesPlans={seesPlans} />
          </div>
        )}
        <MiniCalendar initialBookingDays={initialBookingDays} className={styles.oCalendar} />
        <NextAppts items={data.next} />
        {/* SR-D5I: `revenue` null = el rol no ve ingresos (Secretaria): sin widget. */}
        {data.revenue && data.revenueScope !== "none" && (
          <RevenueCard
            initial={data.revenue}
            month={data.monthRevenue ?? undefined}
            scope={data.revenueScope}
            className={styles.oRevenue}
          />
        )}
        {/* CF2 (D-CF2-17): la Secretaria no tiene widget de Ingresos; en su slot va «Cobrado hoy» (scope `desk` de la
            caja). `cashToday` es null para cualquier otro rol (`loadDashboard`), así que nunca se ven los dos. */}
        {data.cashToday && <CashTodayCard summary={data.cashToday} className={styles.oRevenue} />}
      </aside>
    </div>
  );
}

function DashSettingsButton({
  preferences,
  revenueScope,
  seesPlans,
}: {
  preferences: Preferences;
  revenueScope: DashboardData["revenueScope"];
  /** CF5-ZF3 (handoff CF5-D 4): el mismo filtro de KPIs de planes que la fila y el «+ Agregar». */
  seesPlans: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        type="button"
        aria-haspopup="dialog"
        onPointerEnter={preloadSettingsModal}
        onFocus={preloadSettingsModal}
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
      >
        <IconSettings size={14} /> {HOME_INDICATORS_LABEL}
      </Button>
      {mounted && (
        <SettingsModalLazy
          open={open}
          preferences={preferences}
          revenueScope={revenueScope}
          seesPlans={seesPlans}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * Encabezado de Inicio con `PageHeader` (C-PF5.3): eyebrow con el saludo, h1 con los turnos de hoy y el buscador ⌘K
 * como acción (solo con sidebar: el topbar y la barra mobile tienen el suyo). Antes era un `<div>` a mano con un emoji
 * en el saludo y, con la barra superior, la página no tenía `<h1>`.
 *
 * `kine` = el consultorio tiene `sesiones` (Kinesiología): lo que se agenda son «sesiones»; en General, turnos.
 *
 * CF5-D (decisión 3): el honorífico lo decide el server (`DashboardData.greetingHonorific`: el de la ficha del
 * profesional, o «Lic.» de respaldo solo para quien atiende en Kine). Antes acá se le ponía «Lic.» a cualquiera en un
 * consultorio de Kine, también a la Secretaria.
 *
 * CF5-ZF3 (ZB-8): con números de todo el consultorio (`countsScope: "all"`) el título dice «Hoy hay N …»; «Hoy tenés N
 * …» solo cuando son los del profesional. Antes la Secretaria leía «Hoy tenés 23 sesiones agendadas».
 */
function DashHeader({
  name,
  honorific,
  todayCount,
  countsScope,
  kine,
  withSearch,
}: {
  name: string;
  honorific: string | null;
  todayCount: number;
  countsScope: CountsScope | undefined;
  kine: boolean;
  withSearch: boolean;
}) {
  const unit = kine ? (todayCount === 1 ? "sesión" : "sesiones") : todayCount === 1 ? "turno" : "turnos";
  const verb = kine ? (todayCount === 1 ? "agendada" : "agendadas") : todayCount === 1 ? "agendado" : "agendados";
  return (
    <div className={styles.oHeader}>
      <PageHeader
        // DIR-0: sin nombre cargado el saludo va sin nombre (`greetingName` = ""), nunca con el email.
        eyebrow={greetingLine(name, honorific)}
        title={
          <>
            {todayHeadlineLead(countsScope)}{" "}
            <span className={styles.titleAccent}>
              {todayCount} {unit}
            </span>{" "}
            {verb}
          </>
        }
        actions={
          withSearch ? (
            <button
              type="button"
              onClick={openCommandPalette}
              onPointerEnter={preloadCommandPalette}
              onFocus={preloadCommandPalette}
              aria-label="Abrir búsqueda rápida"
              className={`k-glass ${styles.search}`}
            >
              <IconSearch size={15} /> {kine ? "Buscar paciente, ejercicio…" : "Buscar paciente…"}
              <span className={styles.searchSpacer} />
              <span className={`k-mono ${styles.kbd}`}>⌘K</span>
            </button>
          ) : undefined
        }
      />
    </div>
  );
}

/**
 * Owns the local "dismissed" flag so the banner hides instantly when the
 * user clicks "Más tarde" — the server write is fire-and-forget. While
 * hidden, a small pill renders in place so the user can bring it back.
 */
function ReminderSlot({
  initiallyDismissed,
  nearingDischarge,
  reminderKey,
}: {
  initiallyDismissed: boolean;
  nearingDischarge: number;
  reminderKey: string;
}) {
  const [hidden, setHidden] = useState(initiallyDismissed);
  const toast = useToast();
  // CF5-ZF3 (ZB-10): optimista, y si falla vuelve atrás CON aviso (diseño §1d: error + volver). Antes volvía en silencio
  // y parecía que «Más tarde» no hacía nada. Mismo `id`: dos fallas seguidas no apilan toasts.
  const failed = (backToHidden: boolean, description: string) => {
    setHidden(backToHidden);
    toast.error(SAVE_COPY.errorTitle, { description, id: "dash-reminder" });
  };

  return (
    <div className={styles.oHero}>
      {hidden ? (
        <RestoreReminderPill
          nearingDischarge={nearingDischarge}
          reminderKey={reminderKey}
          onRestore={() => setHidden(false)}
          onFail={(d) => failed(true, d)}
        />
      ) : (
        <HeroReminder
          nearingDischarge={nearingDischarge}
          reminderKey={reminderKey}
          onDismiss={() => setHidden(true)}
          onFail={(d) => failed(false, d)}
        />
      )}
    </div>
  );
}

/**
 * Lo que se le dice por un throw de la action del recordatorio (sin red, redactada). `redirect()`/`notFound()` de Next
 * (sesión vencida) se re-tira para que navegue: no es un error de guardado. Mismo copy que el núcleo del guardado.
 */
function thrownText(err: unknown): string {
  const c = classifyThrown(err);
  if (c.kind === "rethrow") throw err;
  return c.message;
}

/**
 * CF5-D: «Mostrar» y «Más tarde» son optimistas (§1d del diseño: sin toast de éxito; si falla, vuelve al estado
 * anterior). Antes no había try y un throw de la action (sin red) tiraba Inicio entero al `error.tsx`.
 */
function RestoreReminderPill({
  nearingDischarge,
  reminderKey,
  onRestore,
  onFail,
}: {
  nearingDischarge: number;
  reminderKey: string;
  onRestore: () => void;
  /** Volvió atrás: `description` es el porqué para el toast (el error de la action o el de `classifyThrown`). */
  onFail: (description: string) => void;
}) {
  const [pending, start] = useTransition();
  const restore = () => {
    onRestore();
    start(async () => {
      try {
        const r = await restoreReminder(reminderKey);
        if (!r.ok) onFail(r.error);
      } catch (err) {
        onFail(thrownText(err));
      }
    });
  };
  return (
    <div className={styles.restorePill}>
      <span>
        Recordatorio oculto · {nearingDischarge}{" "}
        {nearingDischarge === 1 ? "paciente" : "pacientes"} cerca del alta
      </span>
      <Button variant="primary" type="button" onClick={restore} disabled={pending} busy={pending} style={{ padding: "6px 14px" }}>
        {pending ? "Restaurando…" : "Mostrar"}
      </Button>
    </div>
  );
}

/**
 * D3 de VX0-b: fuera el `PhotoSlot` «kine c/paciente» (un placeholder gris de 220×160 con ese texto, que en prod se
 * veía como una foto que no cargó). El hero queda con el texto y las acciones; sin el alto mínimo de 180 px.
 */
function HeroReminder({
  nearingDischarge,
  reminderKey,
  onDismiss,
  onFail,
}: {
  nearingDischarge: number;
  reminderKey: string;
  onDismiss: () => void;
  /** Volvió atrás: `description` es el porqué para el toast (el error de la action o el de `classifyThrown`). */
  onFail: (description: string) => void;
}) {
  const [pending, start] = useTransition();
  const dismiss = () => {
    // Optimistic — hide immediately, persist in the background (si falla, vuelve: ver `RestoreReminderPill`).
    onDismiss();
    start(async () => {
      try {
        const r = await dismissReminder({ key: reminderKey, hours: 24 * 7 });
        if (!r.ok) onFail(r.error);
      } catch (err) {
        onFail(thrownText(err));
      }
    });
  };
  return (
    <section className={styles.hero} aria-labelledby="dash-reminder-title">
      <div aria-hidden className={styles.heroGlow1} />
      <div aria-hidden className={styles.heroGlow2} />
      <div className={styles.heroBody}>
        <span className={`k-tag ${styles.heroTag}`}>Recordatorio</span>
        <h2 id="dash-reminder-title" className={`k-display ${styles.heroTitle}`}>
          {nearingDischarge} {nearingDischarge === 1 ? "paciente termina" : "pacientes terminan"} su plan esta semana
        </h2>
        <p className={styles.heroText}>Revisá su evolución y dejá programada el alta o la continuidad.</p>
        <div className={styles.heroActions}>
          <ButtonLink href="/planes" variant="ghost" className={styles.heroPrimary}>
            Revisar planes <IconArrow size={14} />
          </ButtonLink>
          <button
            type="button"
            onClick={dismiss}
            disabled={pending}
            className={`k-btn ${styles.heroSecondary}`}
          >
            {pending ? "Ocultando…" : "Más tarde"}
          </button>
        </div>
      </div>
    </section>
  );
}

function PinnedRow({
  kpis,
  pinnedKpis,
  revenueScope,
  seesPlans,
}: {
  kpis: KpiView[];
  pinnedKpis: KpiKey[];
  revenueScope: DashboardData["revenueScope"];
  seesPlans: boolean;
}) {
  return (
    <section className={styles.oKpis} aria-labelledby="dash-kpis-title">
      <div className={styles.kpiHead}>
        <h2 id="dash-kpis-title" className={styles.kpiHeadLabel} style={{ margin: 0 }}>
          <IconBookmark size={14} /> Indicadores fijados
        </h2>
        <PinKpiButton currentPinned={pinnedKpis} revenueScope={revenueScope} seesPlans={seesPlans} />
      </div>
      <div className={styles.kpiGrid}>
        {kpis.length === 0 ? (
          <div className={styles.kpiEmpty}>No tenés indicadores fijados. Sumalos con «Agregar».</div>
        ) : (
          kpis.map((it, i) => <KpiCard key={it.key} it={it} index={i} />)
        )}
      </div>
    </section>
  );
}

function KpiCard({ it, index }: { it: KpiView; index: number }) {
  const I = KPI_ICONS[it.icon];
  return (
    <div className={`k-glass ${styles.kpi}`} style={{ animationDelay: `${index * KPI_STAGGER_MS}ms` }}>
      <div className={styles.kpiTop}>
        <span className={styles.kpiIcon} data-tone={it.tone}>
          <I size={16} />
        </span>
        <span className={styles.kpiDelta}>{it.delta}</span>
      </div>
      <div className={styles.kpiValue}>{it.n}</div>
      <div className={styles.kpiLabel}>{it.l}</div>
    </div>
  );
}

function BottomRow({
  bars,
  recent,
}: {
  bars: DashboardData["weeklyBars"];
  /** `null` = sin `sesiones` (General): no hay "Últimas sesiones registradas" y el gráfico ocupa la fila. */
  recent: DashboardData["recent"] | null;
}) {
  // Adapt the legacy `weeklyBars` shape ({d,c,a}) to the new `ChartBar`
  // shape ({label,done,missed}) for the imported SessionsChart.
  const initialBars = bars.map((b) => ({ label: b.d, done: b.c, missed: b.a }));
  return (
    <div className={`${styles.bottom} ${recent ? "" : styles.bottomSingle} ${styles.oBottom}`}>
      <SessionsChart initialBars={initialBars} unit={recent ? "sessions" : "bookings"} />
      {recent && <RecentPatients items={recent} className={styles.oRecent} />}
    </div>
  );
}

/**
 * CF5-ZF3 (ZB-7): `time` llega armado del server («09:00», «Mañana 09:00», «jue 13/11 09:00»,
 * `nextApptTimeLabel`). El día va arriba, chico, y la hora abajo: la columna es angosta y así los nombres siguen
 * alineados. El espacio queda adentro del texto (un lector lee «Mañana 09:00», no «Mañana09:00»).
 */
function NextTime({ label }: { label: string }) {
  const cut = label.lastIndexOf(" ");
  const day = cut > 0 ? label.slice(0, cut) : null;
  const hour = cut > 0 ? label.slice(cut + 1) : label;
  return (
    <div className={`k-mono ${styles.nextTime}`}>
      {day && <span className={styles.nextDay}>{day} </span>}
      {hour}
    </div>
  );
}

function NextAppts({ items }: { items: DashboardData["next"] }) {
  return (
    <Card className={styles.oNext} style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div>
          <h2 className="k-display" style={{ fontSize: 15, fontWeight: 600, margin: 0 }}>
            Próximos turnos
          </h2>
          {/* CF5-ZF3 (ZB-7, texto decidido): son los 3 próximos de cualquier día, no «Hoy». Sin el chip «N turnos»: contaba
              solo lo listado (`take: 3`) y no informaba. */}
          <div style={{ fontSize: 11, color: "var(--navy-500)" }}>Desde ahora</div>
        </div>
      </div>
      {items.length === 0 && (
        <div style={{ fontSize: 12.5, color: "var(--navy-500)", padding: 8 }}>No hay turnos próximos.</div>
      )}
      {items.map((a) => (
        <div key={a.id} className={styles.nextRow}>
          <NextTime label={a.time} />
          <Avatar name={a.name} size={30} tone="sky" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className={styles.ellipsis} title={a.name} style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-900)" }}>
              {a.name}
            </div>
            <div className={styles.ellipsis} title={a.tag} style={{ fontSize: 11, color: "var(--navy-500)" }}>
              {a.tag}
            </div>
          </div>
        </div>
      ))}
      {/* Antes `<Link><Button/></Link>` (un botón dentro de un link: dos paradas de tab). Ratchet linkWrappingButton. */}
      <ButtonLink
        href="/agenda"
        variant="ghost"
        block
        style={{ fontSize: 12.5, padding: 10, marginTop: 4 }}
      >
        Ver agenda completa <IconArrow size={13} />
      </ButtonLink>
    </Card>
  );
}
