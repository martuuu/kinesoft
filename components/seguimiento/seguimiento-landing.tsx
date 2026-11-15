import Link from "next/link";
import type { DischargeSuggestionRow, OpenSessionBucket, OpenSessionBuckets, OpenSessionRow } from "@/lib/sessions-types";
import { planDeepLinkHref } from "@/lib/plans-deeplink";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar } from "@/components/ui/avatar";
import { Tag } from "@/components/ui/tag";
import { IconActivity, IconCheck } from "@/components/ui/icons";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import {
  SEGUIMIENTO_COPY,
  dischargeCopy,
  landingLenses,
  sessionCounterLabel,
  sessionHref,
  splitOverdueGroups,
  type PatientGroup,
} from "@/components/seguimiento/seguimiento-model";
import { SESSION_CLINICAL_UI_COPY, openSessionPendingConfirmation } from "@/components/seguimiento/session-clinical-model";
import styles from "./seguimiento.module.css";

/**
 * Landing de Seguimiento (S20, ES3). Presentacional y sin hooks: la página
 * (server) trae los buckets y esto los pinta; así el render test lo cubre con
 * `renderToStaticMarkup` sin mockear la página.
 *
 * Buckets (los arma el server, ver `listOpenSessions`):
 *   - "Para dar el alta" (D22): banner por plan con todas sus sesiones vivas
 *     realizadas. Se SUGIERE, nunca se autocompleta: el alta (con la pregunta
 *     D7 por los turnos que queden) vive en la tab Planes, adonde lleva el
 *     link; acá no hay `expectedUpdatedAt` para hacerla en el lugar;
 *   - "Sin turno" (C4) con "Agendar" (solo con el módulo `planes`): abre el
 *     detalle con el modal de agendar, que verifica `plans.schedule`;
 *   - "Sin evolución" con "Cargar evolución" (S12b);
 *   - los cuatro de siempre, con el tag "Sin evolución" / "Sin turno" en las
 *     tarjetas que también están en esos lentes.
 *
 * PF1.2 (C8 de VX0-b): «Hoy» va primero; «Vencidas sin cerrar» es una lista
 * compacta agrupada por paciente, colapsada a 6 filas con «Ver todas (N)»
 * (`<details>`: sin JS, sigue siendo server-safe).
 */
export function SeguimientoLanding({
  buckets,
  plansEnabled,
}: {
  buckets: OpenSessionBuckets;
  /** Módulo `planes`: sin él no se ofrece "Agendar" (el server igual rechaza). */
  plansEnabled: boolean;
}) {
  const { overdue, today, upcoming, recent, sinTurno, realizadasSinEvolucion, suggestDischarge } = buckets;
  const lenses = landingLenses(buckets);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <PageHeader eyebrow="Seguimiento" title="Sesiones del plan" />

      <Section id="hoy" title="Hoy" bucket={today}>
        <SessionList items={today.rows} variant="today" lenses={lenses} plansEnabled={plansEnabled} />
      </Section>

      {suggestDischarge && suggestDischarge.rows.length > 0 && <DischargeBanner rows={suggestDischarge.rows} />}

      {overdue.total > 0 && (
        <Section
          id="vencidas"
          title="Vencidas sin cerrar"
          hint="Sesiones de planes activos con fecha pasada que nunca se cerraron."
          bucket={overdue}
        >
          <OverdueList rows={overdue.rows} />
        </Section>
      )}
      {sinTurno && sinTurno.total > 0 && (
        <Section id="sin-turno" title={SEGUIMIENTO_COPY.sinTurnoTitle} hint={SEGUIMIENTO_COPY.sinTurnoHint} bucket={sinTurno}>
          <SessionList items={sinTurno.rows} variant="sinTurno" lenses={lenses} plansEnabled={plansEnabled} />
        </Section>
      )}
      {realizadasSinEvolucion && realizadasSinEvolucion.total > 0 && (
        <Section
          id="sin-evolucion"
          title={SEGUIMIENTO_COPY.sinEvolucionTitle}
          hint={SEGUIMIENTO_COPY.sinEvolucionHint}
          bucket={realizadasSinEvolucion}
        >
          <SessionList items={realizadasSinEvolucion.rows} variant="sinEvolucion" lenses={lenses} plansEnabled={plansEnabled} />
        </Section>
      )}
      <Section id="proximas" title="Próximas" bucket={upcoming}>
        <SessionList items={upcoming.rows} variant="upcoming" lenses={lenses} plansEnabled={plansEnabled} />
      </Section>
      <Section id="realizadas" title="Realizadas · últimos 14 días" bucket={recent}>
        <SessionList items={recent.rows} variant="completed" lenses={lenses} plansEnabled={plansEnabled} />
      </Section>
    </div>
  );
}

function DischargeBanner({ rows }: { rows: DischargeSuggestionRow[] }) {
  return (
    <section aria-labelledby="seg-alta-title">
      <h2 id="seg-alta-title" className="k-display" style={{ fontSize: 16, fontWeight: 700, margin: "0 0 8px" }}>
        {SEGUIMIENTO_COPY.dischargeTitle}
      </h2>
      <div style={{ display: "grid", gap: 8 }}>
        {rows.map((p) => {
          const href = planDeepLinkHref({ kind: "program", patientId: p.patientId, programId: p.programId });
          return (
            <Card
              key={p.programId}
              style={{ padding: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}
            >
              <Avatar name={p.patientName} size={32} tone="lime" />
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>
                  {p.patientName}{" "}
                  <DisciplineChip discipline={p.discipline} size="xs" style={{ marginLeft: 4 }} />
                </div>
                <div role="status" style={{ fontSize: 12.5, color: "var(--navy-700)" }}>
                  {dischargeCopy(p.totalLive)}
                </div>
              </div>
              {href && (
                <Link href={href} style={linkButton}>
                  {SEGUIMIENTO_COPY.dischargeAction}
                </Link>
              )}
            </Card>
          );
        })}
      </div>
    </section>
  );
}

const linkButton: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  display: "inline-flex",
  alignItems: "center",
  minHeight: 32,
  padding: "6px 12px",
  borderRadius: 999,
  border: "1px solid rgba(31,79,190,0.25)",
  color: "var(--sky-700)",
  textDecoration: "none",
  whiteSpace: "nowrap",
};

function Section({
  id,
  title,
  hint,
  bucket,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  bucket: OpenSessionBucket;
  children: React.ReactNode;
}) {
  const truncated = bucket.total > bucket.rows.length;
  const headingId = `seg-${id}`;
  return (
    <section aria-labelledby={headingId}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h2 id={headingId} className="k-display" style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>
            {title}
          </h2>
          {hint && <div style={{ fontSize: 11.5, color: "var(--navy-500)" }}>{hint}</div>}
        </div>
        <Tag tone="soft">{truncated ? `${bucket.rows.length} de ${bucket.total}` : bucket.total}</Tag>
      </div>
      {children}
      {truncated && (
        <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--navy-500)" }}>
          Se muestran las primeras {bucket.rows.length}. Las demás están en la pestaña Planes de cada paciente.
        </div>
      )}
    </section>
  );
}

type Variant = "overdue" | "sinTurno" | "sinEvolucion" | "today" | "upcoming" | "completed";

const EMPTY_COPY: Record<Variant, string> = {
  overdue: "No hay sesiones vencidas.",
  sinTurno: "Todas las sesiones tienen turno.",
  sinEvolucion: "No hay sesiones sin ficha.",
  today: "Hoy no hay sesiones de planes.",
  upcoming: "No hay sesiones próximas.",
  completed: "No hubo sesiones realizadas en los últimos 14 días.",
};

const whenFmt = (d: Date) =>
  d.toLocaleString("es-AR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Argentina/Buenos_Aires",
  });

/** C8: vencidas en filas compactas por paciente; las que pasan de 6 quedan en «Ver todas (N)». */
function OverdueList({ rows }: { rows: OpenSessionRow[] }) {
  const { visible, hidden } = splitOverdueGroups(rows);
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <OverdueGroups groups={visible} />
      {hidden.length > 0 && (
        <details className={styles.more}>
          <summary className={styles.moreSummary}>Ver todas ({rows.length})</summary>
          <OverdueGroups groups={hidden} />
        </details>
      )}
    </Card>
  );
}

function OverdueGroups({ groups }: { groups: PatientGroup<OpenSessionRow>[] }) {
  return (
    <ul className={styles.overdueList}>
      {groups.map((g) => (
        <li key={g.patientId} className={styles.overdueGroup}>
          <div className={styles.overduePatient}>
            <Avatar name={g.patientName} size={28} tone="sky" />
            <span className={styles.ellipsis} title={g.patientName}>
              {g.patientName}
            </span>
            {g.rows.length > 1 && <span className={styles.overdueCount}>{g.rows.length}</span>}
          </div>
          <ul className={styles.overdueRows}>
            {g.rows.map((s) => {
              const counter = sessionCounterLabel(s.ordinal, s.totalLive);
              return (
                <li key={s.id}>
                  <Link href={sessionHref(s.id)} className={styles.overdueRow} aria-label={`${g.patientName} · ${counter}`}>
                    <span className={`k-mono ${styles.nowrap}`}>{counter}</span>
                    <span className={styles.ellipsis} title={s.programTitle}>
                      {s.programTitle}
                    </span>
                    {/* CZ-HCU (ZB-21): el Tag va dentro de la 3.ª celda; la fila es una grilla de 3 columnas. */}
                    <span className={styles.nowrap}>
                      {whenFmt(s.scheduledFor)}
                      {openSessionPendingConfirmation(s) && (
                        <>
                          {" "}
                          <Tag tone="sky">{SESSION_CLINICAL_UI_COPY.pendingTag}</Tag>
                        </>
                      )}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function SessionList({
  items,
  variant,
  lenses,
  plansEnabled,
}: {
  items: OpenSessionRow[];
  variant: Variant;
  lenses: ReturnType<typeof landingLenses>;
  plansEnabled: boolean;
}) {
  if (items.length === 0) {
    return <Card style={{ padding: 18, color: "var(--navy-500)", fontSize: 13 }}>{EMPTY_COPY[variant]}</Card>;
  }
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(min(280px, 100%), 1fr))",
        gap: 10,
      }}
    >
      {items.map((s) => (
        <SessionCard key={s.id} s={s} variant={variant} lenses={lenses} plansEnabled={plansEnabled} />
      ))}
    </div>
  );
}

function SessionCard({
  s,
  variant,
  lenses,
  plansEnabled,
}: {
  s: OpenSessionRow;
  variant: Variant;
  lenses: ReturnType<typeof landingLenses>;
  plansEnabled: boolean;
}) {
  const emphasize = variant === "today";
  const completed = variant === "completed" || variant === "sinEvolucion";
  const sinEvolucion = lenses.sinEvolucion.has(s.id);
  const sinTurno = !completed && lenses.sinTurno.has(s.id);
  const canAgendar = sinTurno && plansEnabled;
  const counter = sessionCounterLabel(s.ordinal, s.totalLive);
  const when = whenFmt(s.scheduledFor);

  return (
    <article
      aria-label={`${s.patientName} · ${counter}`}
      style={{
        padding: 14,
        borderRadius: 14,
        background: emphasize ? "linear-gradient(135deg, rgba(31,79,190,0.06), rgba(255,255,255,0.6))" : "#fff",
        border: emphasize ? "1px solid rgba(31,79,190,0.2)" : "1px solid rgba(15,30,51,0.06)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        minWidth: 0,
      }}
    >
      <Link
        href={sessionHref(s.id)}
        style={{ textDecoration: "none", color: "inherit", display: "flex", flexDirection: "column", gap: 8 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Avatar name={s.patientName} size={36} tone={emphasize ? "lime" : "sky"} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className={styles.ellipsis} style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }} title={s.patientName}>
              {s.patientName}
            </div>
            <div className={styles.ellipsis} style={{ fontSize: 11, color: "var(--navy-500)" }} title={s.programTitle}>
              {s.programTitle}
            </div>
          </div>
          {completed && !sinEvolucion && (
            <Tag tone="soft">
              <IconCheck size={10} stroke={3} /> Hecho
            </Tag>
          )}
          {sinEvolucion && <Tag tone="soft">{SEGUIMIENTO_COPY.sinEvolucionTag}</Tag>}
          {sinTurno && variant !== "sinTurno" && <Tag tone="soft">Sin turno</Tag>}
          {/* CZ-HCU (ZB-21): lo cargó un suplente y lo confirma el equipo; antes solo se veía entrando a la sesión. */}
          {openSessionPendingConfirmation(s) && <Tag tone="sky">{SESSION_CLINICAL_UI_COPY.pendingTag}</Tag>}
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 12,
            color: "var(--navy-500)",
          }}
        >
          <span className="k-mono">{counter}</span>
          <span className={styles.nowrap}>{when}</span>
        </div>
        {/* Sin ejercicios cargados no se pinta «0 / 0» ni la barra vacía (C8). */}
        {s.exerciseCount > 0 && (
          <>
            <div aria-hidden style={{ height: 6, borderRadius: 3, overflow: "hidden", background: "rgba(15,30,51,0.06)" }}>
              <div
                style={{
                  width: `${(s.doneCount / s.exerciseCount) * 100}%`,
                  height: "100%",
                  background: "linear-gradient(90deg, var(--sky-500), var(--lime-400))",
                }}
              />
            </div>
            <div className="k-mono" style={{ fontSize: 11, color: "var(--sky-700)" }}>
              <IconActivity size={11} style={{ verticalAlign: -1 }} /> {s.doneCount} / {s.exerciseCount} ejercicios
            </div>
          </>
        )}
      </Link>
      {(canAgendar || sinEvolucion) && (
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {sinEvolucion && (
            <Link href={sessionHref(s.id)} style={linkButton} aria-label={`${SEGUIMIENTO_COPY.registrarSesion} · ${s.patientName}`}>
              {SEGUIMIENTO_COPY.registrarSesion}
            </Link>
          )}
          {canAgendar && (
            <Link
              href={sessionHref(s.id, { agendar: true })}
              style={linkButton}
              aria-label={`${SEGUIMIENTO_COPY.agendar} · ${s.patientName} · ${counter}`}
            >
              {SEGUIMIENTO_COPY.agendar}
            </Link>
          )}
        </div>
      )}
    </article>
  );
}
