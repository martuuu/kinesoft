import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getActor } from "@/lib/session";
import { memberCapabilitiesForActor } from "@/lib/authz";
import { listPractitioners } from "@/lib/bookings";
import { moduleWall } from "@/lib/module-wall";
import { displayMemberName } from "@/lib/display-name";
import { toARDateKey } from "@/lib/datetime-ar";
import type { CajaRosterEntry } from "@/lib/caja-types";
import { parseReportSearchParams, reportHref, reportPeriodFor } from "@/lib/reports/report-period";
import { reportScopeFor } from "@/lib/reports/report-scope";
import { loadReportMoneyBlock } from "@/lib/reports/money-internal";
import { loadReportBookingsBlock } from "@/lib/reports/bookings-internal";
import { loadReportPatientsBlock } from "@/lib/reports/patients-internal";
import { loadReportReceivablesBlock } from "@/lib/reports/receivables-internal";
import { PageHeader } from "@/components/ui/page-header";
import { DownloadButton } from "@/components/ui/download-button";
import { IconFile } from "@/components/ui/icons";
import { ReportFilterBar, type ReportFilterBarProps } from "@/components/reportes/report-filter-bar";
import { BlockSkeleton, type HeadingLevel } from "@/components/reportes/report-blocks";
import { BookingsSlot, MoneySlot, PatientsSlot, ReceivablesSlot } from "@/components/reportes/report-slots";
import {
  REPORTS_COPY,
  periodNote,
  reportDescription,
  reportExportHref,
  reportJumpOptions,
  reportKindTabs,
  reportScopeLabel,
  vsLabel,
} from "@/components/reportes/report-view-logic";
import styles from "@/components/reportes/reportes.module.css";

export const metadata = { title: "Reportes" };
export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;

/**
 * Status de `GET /api/reportes/export` → mensaje. La ruta responde 403/429 con cuerpo en inglés y el mapa por default de
 * `DownloadButton` es el de las fichas (un 403 ahí habla de «esta nota»). 401, 500 y 503 quedan con el default.
 */
const EXPORT_STATUS_MESSAGES: Partial<Record<number, string>> = {
  403: "Tu usuario no puede descargar los reportes.",
  429: "Hiciste muchas descargas seguidas. Probá de nuevo en un minuto.",
};

/**
 * /reportes (BC1 · REP-U; diseño `wip-20/bc-design-rep.md` §Página, C-REP1..7, ADR-049).
 *
 * `?periodo=mes|trimestre|anio|rango&fecha=…&desde=…&hasta=…&pro=…` → `parseReportSearchParams` → `reportPeriodFor`
 * (con el día AR del server: nunca el del host) → `reportScopeFor` (C-REP1: plata = `revenueScopeFor`, nunca
 * `dashboardScopeToken`). `view: "none"` (sin caps para ver nada) → /dashboard, como /caja.
 *
 * Costo (C-REP7, ≤ 5 tx): `listPractitioners()` (cacheado por tenant: en caliente 0 sentencias) + UNA tx por bloque
 * visible. Los cuatro loaders arrancan ACÁ, en paralelo, y cada bloque los espera dentro de su `<Suspense>`: el
 * encabezado y los filtros salen en el primer chunk y un bloque lento (o roto: `{ ok: false }`) no frena a los demás.
 * Sin `unstable_cache` (hay PHI en las listas y el período es libre).
 *
 * Caps del MIEMBRO (`memberCapabilitiesForActor`, como /caja): al soporte ya le saca `billing.*`; además
 * `reportScopeFor` mira `actor.support` y le saca listas y Excel.
 *
 * El roster (`listPractitioners`) es a la vez el equipo que valida `?pro` (`bookablePractitionerWhere`, lo que pide
 * `reportScopeFor`), las opciones del selector y los nombres de las filas en $0 (REP-Q2-2: ahorra la sentencia de
 * nombres del bloque (b)).
 *
 * VX-Z B1: el layout y la página corren en paralelo; el corte del muro va primero (`module-wall-page-cut`).
 */
export default async function ReportesPage({ searchParams }: { searchParams?: SP }) {
  if ((await moduleWall("reportes")) !== "ok") return null;
  const actor = await getActor();
  const [caps, practitioners] = await Promise.all([memberCapabilitiesForActor(actor), listPractitioners()]);

  const now = new Date();
  const todayKey = toARDateKey(now);
  const params = parseReportSearchParams(searchParams ?? {});
  const period = reportPeriodFor(params, todayKey);

  // Mismo filtro que `cajaRoster`: la lista sale del actor de la sesión; se acota al tenant por las dudas.
  const team: CajaRosterEntry[] = practitioners
    .filter((p) => p.tenantId === actor.tenantId)
    .map((p) => ({ practitionerId: p.id, practitionerName: displayMemberName(p.user?.fullName) }));

  const scope = reportScopeFor(
    { caps, practitionerId: actor.practitionerId, support: !!actor.support },
    { requestedPro: params.pro, teamPractitionerIds: team.map((t) => t.practitionerId) }
  );
  if (scope.view === "none") redirect("/dashboard");

  // Profesional suspendido (no reservable): igual tiene «lo suyo», en $0 si no cobró (mismo criterio que /caja).
  const ownId = scope.money.kind === "own" ? scope.money.practitionerId : null;
  const roster =
    ownId && !team.some((t) => t.practitionerId === ownId)
      ? [...team, { practitionerId: ownId, practitionerName: actor.practitionerName }]
      : team;

  const tenantId = actor.tenantId;
  const money = loadReportMoneyBlock({ tenantId, scope, period, roster });
  const bookings = loadReportBookingsBlock({ tenantId, scope, period, now, roster });
  const patients = loadReportPatientsBlock({ tenantId, scope, period, now });
  const receivables = loadReportReceivablesBlock({ tenantId, scope, now });

  const previousLabel = reportPeriodFor(period.navPrev, todayKey).label;
  const vs = vsLabel(previousLabel);
  const pro = scope.practitionerFilter;
  // Los params NORMALIZADOS (el período efectivo): «Reintentar» y el Excel abren exactamente lo que se está viendo.
  const current = {
    period: period.kind,
    date: period.kind === "rango" ? null : period.fromKey,
    from: period.kind === "rango" ? period.fromKey : null,
    to: period.kind === "rango" ? period.toKey : null,
    pro,
  } as const;
  const retryHref = reportHref(current);
  const proName = pro ? (team.find((t) => t.practitionerId === pro)?.practitionerName ?? null) : null;

  const filters: ReportFilterBarProps = {
    kind: period.kind,
    label: period.label,
    note: periodNote(period, previousLabel),
    tabs: reportKindTabs(period, pro),
    // Las flechas llevan el `pro` VALIDADO, no el crudo de `navPrev`: un `?pro` ajeno no se arrastra de link en link.
    prevHref: reportHref({ ...period.navPrev, pro }),
    nextHref: period.navNext ? reportHref({ ...period.navNext, pro }) : null,
    todayHref:
      period.isCurrent || period.kind === "rango"
        ? null
        : reportHref({ period: period.kind, date: null, from: null, to: null, pro }),
    jump:
      period.kind === "rango"
        ? { kind: "range", from: period.fromKey, to: period.toKey, max: todayKey }
        : { kind: "select", value: period.fromKey, label: period.label, options: reportJumpOptions(period.kind, todayKey) },
    practitioners:
      scope.view === "team" && team.length > 1 ? team.map((t) => ({ id: t.practitionerId, name: t.practitionerName })) : null,
    pro,
  };

  // GA · LOAD-MISC: era `<a download>`; el Excel se arma en el server (varios segundos con un período largo) y el clic no
  // mostraba nada hasta que llegaba, y un 429/403 bajaba un archivo roto. `DownloadButton` = fetch + blob con
  // «Preparando…» y el error en castellano.
  const exportLink = scope.canExport ? (
    <DownloadButton
      href={reportExportHref(current, pro)}
      filename="reporte.xlsx"
      size="sm"
      title={REPORTS_COPY.downloadHint}
      statusMessages={EXPORT_STATUS_MESSAGES}
    >
      <IconFile size={16} />
      {REPORTS_COPY.download}
    </DownloadButton>
  ) : undefined;

  const slot = (level: HeadingLevel) => ({ level, vs, retryHref });
  const clinic = scope.view === "practitioner";

  return (
    <div className={styles.page} data-view={scope.view}>
      <PageHeader
        eyebrow={reportScopeLabel(scope, proName)}
        title={REPORTS_COPY.title}
        description={reportDescription(scope)}
        actions={exportLink}
      />
      <ReportFilterBar {...filters} />

      {clinic ? (
        <>
          <section className={styles.group} aria-labelledby="rep-own">
            <header className={styles.groupHead}>
              <h2 id="rep-own" className={styles.groupTitle}>{REPORTS_COPY.ownGroup}</h2>
              <p className={styles.groupHint}>{REPORTS_COPY.ownGroupHint}</p>
            </header>
            <Suspense fallback={<BlockSkeleton block="money" level={3} />}>
              <MoneySlot result={money} {...slot(3)} />
            </Suspense>
            <Suspense fallback={<BlockSkeleton block="receivables" level={3} />}>
              <ReceivablesSlot result={receivables} {...slot(3)} />
            </Suspense>
          </section>
          <section className={styles.group} aria-labelledby="rep-clinic">
            <header className={styles.groupHead}>
              <h2 id="rep-clinic" className={styles.groupTitle}>{REPORTS_COPY.clinicGroup}</h2>
              <p className={styles.groupHint}>{REPORTS_COPY.clinicGroupHint}</p>
            </header>
            <Suspense fallback={<BlockSkeleton block="bookings" level={3} />}>
              <BookingsSlot result={bookings} clinic {...slot(3)} />
            </Suspense>
            <Suspense fallback={<BlockSkeleton block="patients" level={3} />}>
              <PatientsSlot result={patients} clinic {...slot(3)} />
            </Suspense>
          </section>
        </>
      ) : (
        <>
          {/* La Secretaria (y soporte) no ven plata: sin el bloque (a), ni su esqueleto (decisión 12). */}
          {scope.money.kind !== "none" ? (
            <Suspense fallback={<BlockSkeleton block="money" level={2} />}>
              <MoneySlot result={money} {...slot(2)} />
            </Suspense>
          ) : null}
          <Suspense fallback={<BlockSkeleton block="bookings" level={2} />}>
            <BookingsSlot result={bookings} clinic={false} {...slot(2)} />
          </Suspense>
          <Suspense fallback={<BlockSkeleton block="patients" level={2} />}>
            <PatientsSlot result={patients} clinic={false} {...slot(2)} />
          </Suspense>
          <Suspense fallback={<BlockSkeleton block="receivables" level={2} />}>
            <ReceivablesSlot result={receivables} {...slot(2)} />
          </Suspense>
        </>
      )}
    </div>
  );
}
