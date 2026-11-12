/**
 * [PP-UI-TRT] Piezas de «Tratamiento» del portal: tarjeta del plan, filas de ejercicio y de documento, la media del
 * ejercicio, el vacío y el error. Server components sin estado: cero JS de cliente (presupuesto del portal ≤ 125 kB);
 * el único `<Link>` es el de Next, que el portal ya carga.
 *
 * Nada de evoluciones ni de historia clínica: acá solo llegan DTOs de allow-list (`PortalPlanDTO` sin notas,
 * `PortalExerciseDTO`/`PortalSharedExerciseDTO` sin notas del profesional, `PortalDocumentListItem` = título y fechas).
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { PortalDocumentListItem } from "@/lib/portal-documents-internal";
import type { PortalPlanDTO } from "@/lib/portal-types";
import { clinicBookings, clinicDocument, clinicExercise } from "@/lib/portal-paths";
import { bookingWhenLabel } from "@/components/portal/clinic/clinic-format";
import { IconFile, IconHeart } from "@/components/portal/clinic/icons";
import clinic from "@/components/portal/clinic/clinic.module.css";
import { IconChevronRight, IconDumbbell, IconPlay } from "./icons";
import {
  dayMonth,
  exerciseSubtitle,
  isRecentlyShared,
  planSummary,
  sessionsDoneTail,
  unscheduledNote,
  type ExerciseMedia,
  type TreatmentExerciseRow,
} from "./treatment-format";
import { TREATMENT_COPY as COPY } from "./treatment-copy";
import s from "./treatment.module.css";

// ─── Plan ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export function PlanCard({
  slug,
  plan,
  now,
  sessionLabel,
}: {
  slug: string;
  plan: PortalPlanDTO;
  now: Date;
  /** «Sesión 4 de 10» según la vertical (`portalSessionOfTotal`). */
  sessionLabel: (ordinal: number, total: number) => string;
}) {
  const sum = planSummary(plan, now);
  const pct = sum.total > 0 ? Math.round((sum.done / sum.total) * 100) : 0;
  const meta = [sum.practitionerName ? `Con ${sum.practitionerName}` : null, `desde el ${dayMonth(plan.startDate, now)}`]
    .filter(Boolean)
    .join(" · ");
  const pending = unscheduledNote(sum.unscheduled);
  return (
    <section className={`${clinic.card} ${s.plan}`} aria-label={COPY.planEyebrow} data-plan="">
      <div className={s.planTop}>
        <span className={s.eyebrow}>{COPY.planEyebrow}</span>
        <span className={clinic.tag} data-tone="info">
          {COPY.planActive}
        </span>
      </div>
      <h2 className={s.planTitle}>{plan.title}</h2>
      <p className={s.muted}>{meta}</p>
      <div className={s.count}>
        <b>{sum.done}</b>
        <span>{sessionsDoneTail(sum.total)}</span>
      </div>
      {sum.pips.length > 0 ? (
        <div className={s.pips} style={{ gridTemplateColumns: `repeat(${sum.pips.length}, 1fr)` }} aria-hidden="true">
          {sum.pips.map((p, i) => (
            <i key={i} data-s={p} />
          ))}
        </div>
      ) : (
        <div className={s.bar} aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
      {sum.upcoming.length > 0 ? (
        <div className={s.next}>
          {sum.upcoming.map((u) => (
            <Link key={`${u.ordinal}-${u.scheduledForIso}`} href={clinicBookings(slug)} className={s.nextRow}>
              <span className={s.rowMain}>
                <span className={s.rowSub}>
                  {sessionLabel(u.ordinal, sum.total)}
                  {u.practitionerName ? ` · ${u.practitionerName}` : ""}
                </span>
                <span className={s.rowTitle}>{bookingWhenLabel(u.scheduledForIso, now)}</span>
              </span>
              <IconChevronRight className={s.chev} />
            </Link>
          ))}
        </div>
      ) : null}
      {pending ? <p className={clinic.tiny}>{pending}</p> : null}
    </section>
  );
}

// ─── Ejercicios ────────────────────────────────────────────────────────────────────────────────────────────────────

function Thumb({ media }: { media: ExerciseMedia }) {
  if (!media) {
    return (
      <span className={s.thumb} data-media="none" aria-hidden="true">
        <IconDumbbell />
      </span>
    );
  }
  if (media.kind === "image") {
    return (
      <span className={s.thumb} data-media="image" aria-hidden="true">
        {/* URL firmada de Storage (10 min): next/image la cachearía. `alt=""`: el nombre ya está en la fila. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={media.url} alt="" loading="lazy" decoding="async" />
      </span>
    );
  }
  // Video o YouTube: no se baja nada en la lista (datos móviles); el video se ve en el detalle.
  return (
    <span className={s.thumb} data-media="video" aria-hidden="true">
      <span className={s.play}>
        <IconPlay />
      </span>
    </span>
  );
}

export function ExerciseList({
  slug,
  rows,
  title,
  className,
}: {
  slug: string;
  rows: readonly TreatmentExerciseRow[];
  title?: ReactNode;
  className?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <div className={className}>
      {title ? <h3 className={s.listH}>{title}</h3> : null}
      <ul className={s.list} role="list">
        {rows.map((r) => {
          const sub = exerciseSubtitle(r);
          return (
            <li key={r.key}>
              <Link href={clinicExercise(slug, r.key)} className={s.row} data-kind="exercise">
                <Thumb media={r.media} />
                <span className={s.rowMain}>
                  <span className={s.rowTitle}>{r.name}</span>
                  {sub ? <span className={s.rowSub}>{sub}</span> : null}
                </span>
                <IconChevronRight className={s.chev} />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Media del detalle: el video/imagen/YouTube que firmó el server (TTL 10 min, la página es `force-dynamic`). */
export function ExerciseMediaView({ media, name }: { media: NonNullable<ExerciseMedia>; name: string }) {
  if (media.kind === "youtube") {
    return (
      <div className={s.media} data-kind="youtube">
        <iframe
          src={media.url}
          title={`${COPY.videoOf} ${name}`}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="accelerometer; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
        />
      </div>
    );
  }
  if (media.kind === "video") {
    return (
      <div className={s.media} data-kind="video">
        {/* `preload="metadata"`: el primer cuadro y la duración, sin bajar el video entero hasta que toque «play». */}
        <video controls playsInline preload="metadata" src={media.url} aria-label={`${COPY.videoOf} ${name}`} />
      </div>
    );
  }
  return (
    <div className={s.media} data-kind="image">
      {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada de Storage (10 min) */}
      <img src={media.url} alt={name} decoding="async" />
    </div>
  );
}

// ─── Documentos ────────────────────────────────────────────────────────────────────────────────────────────────────

export function DocumentList({
  slug,
  docs,
  now,
  title,
}: {
  slug: string;
  docs: readonly PortalDocumentListItem[];
  now: Date;
  title?: ReactNode;
}) {
  if (docs.length === 0) return null;
  return (
    <div>
      {title ? <h2 className={s.secH}>{title}</h2> : null}
      <ul className={s.list} role="list" aria-label={COPY.docsListLabel}>
        {docs.map((d) => (
          <li key={d.id}>
            <Link href={clinicDocument(slug, d.id)} className={s.row}>
              <span className={s.ico} aria-hidden="true">
                <IconFile />
              </span>
              <span className={s.rowMain}>
                <span className={s.rowTitle}>{d.title}</span>
                <span className={s.rowSub}>{COPY.docSub(dayMonth(d.sharedAt, now))}</span>
              </span>
              {isRecentlyShared(d.sharedAt, now) ? <span className={s.new}>{COPY.docNew}</span> : null}
              <IconChevronRight className={s.chev} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Estados ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function TreatmentEmpty({
  title,
  text,
  icon = "file",
}: {
  title: string;
  text?: string;
  icon?: "file" | "heart" | "exercise";
}) {
  return (
    <div className={clinic.card}>
      <div className={s.empty}>
        <span className={s.emptyIco} aria-hidden="true">
          {icon === "heart" ? <IconHeart /> : icon === "exercise" ? <IconDumbbell /> : <IconFile />}
        </span>
        <h2>{title}</h2>
        {text ? <p>{text}</p> : null}
      </div>
    </div>
  );
}
