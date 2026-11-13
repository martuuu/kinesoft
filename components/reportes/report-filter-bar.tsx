import Link from "next/link";
import { Button } from "@/components/ui/button";
import { IconChevL, IconChevR } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { DayKey } from "@/lib/availability/types";
import { REPORTS_PATH, type ReportPeriodKind } from "@/lib/reports/report-types";
import { ReportFilterForm } from "./report-filter-form";
import { REPORTS_COPY, REPORT_KIND_LABELS, type ReportJumpOption, type ReportKindTab } from "./report-view-logic";
import styles from "./reportes.module.css";

/**
 * BC1 · REP-U · barra de período y profesional de `/reportes`. Server-safe (sin hooks): las pestañas y las flechas son
 * links que arma el server (`reportKindTabs` / `navPrev` / `navNext` con `reportHref`) y el form es GET con los nombres
 * de la URL. La isla cliente (`ReportFilterForm`) solo lo envía como navegación suave y aplica los `<select>` al instante.
 */
export type ReportFilterBarProps = {
  kind: ReportPeriodKind;
  label: string;
  note: string | null;
  tabs: ReportKindTab[];
  prevHref: string;
  nextHref: string | null;
  /** «Este mes» / «Este trimestre»… cuando el período no es el actual (null si ya lo es o es un rango). */
  todayHref: string | null;
  /** Campo del form según el tipo: mes (`<input type=month>`), trimestre / año (select), rango (dos fechas). */
  jump:
    | { kind: "month"; value: string; max: string }
    | { kind: "select"; value: DayKey; label: string; options: ReportJumpOption[] }
    | { kind: "range"; from: DayKey; to: DayKey; max: DayKey };
  /** Equipo para filtrar (solo vista de equipo); null = sin selector. */
  practitioners: { id: string; name: string }[] | null;
  /** `?pro` validado. */
  pro: string | null;
};

export function ReportFilterBar(p: ReportFilterBarProps) {
  const unit = REPORT_KIND_LABELS[p.kind];
  return (
    <section className={styles.filters} aria-label="Período del reporte">
      <div className={styles.filtersRow}>
        <nav className={styles.segmented} aria-label="Tipo de período">
          {p.tabs.map((t) => (
            <Link key={t.kind} href={t.href} className={styles.segment} aria-current={t.current ? "page" : undefined}>
              {t.label}
            </Link>
          ))}
        </nav>

        <div className={styles.stepper}>
          <Link href={p.prevHref} className={styles.step} aria-label={`${unit} anterior`}>
            <IconChevL size={18} />
          </Link>
          <div className={styles.periodBlock}>
            <h2 className={styles.periodLabel}>{p.label}</h2>
            {p.note ? <p className={styles.periodNote}>{p.note}</p> : null}
          </div>
          {/* Al futuro no se avanza: todavía no pasó nada ahí (`navNext` null). */}
          {p.nextHref ? (
            <Link href={p.nextHref} className={styles.step} aria-label={`${unit} siguiente`}>
              <IconChevR size={18} />
            </Link>
          ) : (
            <span className={cn(styles.step, styles.stepOff)} aria-hidden="true">
              <IconChevR size={18} />
            </span>
          )}
        </div>

        {p.todayHref ? (
          <Link href={p.todayHref} className={styles.todayLink}>
            {REPORTS_COPY.today[p.kind]}
          </Link>
        ) : null}
      </div>

      <ReportFilterForm action={REPORTS_PATH} className={styles.form} pendingClassName={styles.pending}>
        {/* `mes` es el default: no se manda (misma URL que `reportHref`), pero sin JS va igual y el server lo lee bien. */}
        <input type="hidden" name="periodo" value={p.kind} />
        <JumpFields jump={p.jump} />
        {p.practitioners ? (
          <label className={styles.field}>
            <span className={styles.fieldLabel}>{REPORTS_COPY.proLabel}</span>
            <select name="pro" defaultValue={p.pro ?? ""} className={cn("k-input", styles.input)} data-autosubmit="">
              <option value="">{REPORTS_COPY.allTeam}</option>
              {p.practitioners.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button type="submit" variant="ghost" size="sm">
          {REPORTS_COPY.see}
        </Button>
      </ReportFilterForm>
    </section>
  );
}

function JumpFields({ jump }: { jump: ReportFilterBarProps["jump"] }) {
  if (jump.kind === "month") {
    return (
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Mes</span>
        <input type="month" name="fecha" defaultValue={jump.value} max={jump.max} className={cn("k-input", styles.input)} />
      </label>
    );
  }
  if (jump.kind === "select") {
    return (
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Período</span>
        <select name="fecha" defaultValue={jump.value} className={cn("k-input", styles.input)} data-autosubmit="">
          {/* El período abierto puede ser más viejo que las opciones (URL a mano): se agrega para no mentir. */}
          {jump.options.some((o) => o.value === jump.value) ? null : <option value={jump.value}>{jump.label}</option>}
          {jump.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Desde</span>
        <input type="date" name="desde" defaultValue={jump.from} max={jump.max} className={cn("k-input", styles.input)} />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Hasta</span>
        <input type="date" name="hasta" defaultValue={jump.to} max={jump.max} className={cn("k-input", styles.input)} />
      </label>
    </>
  );
}
