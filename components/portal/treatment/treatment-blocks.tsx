/**
 * [PP-UI-TRT] Piezas de «Tratamiento» del portal: tarjeta del plan, filas de ejercicio y de documento, la media del
 * ejercicio, el vacío y el error. Server components sin estado: cero JS de cliente (presupuesto del portal ≤ 125 kB);
 * el único `<Link>` es el de Next, que el portal ya carga.
 *
 * F1 (EJ-UP): la fila del ejercicio muestra la primera foto 4:5 de la galería con la insignia «N fotos», y el detalle
 * (`ExerciseDetail`) pone la galería arriba y el video como bloque aparte debajo (C-EJ11). La galería (`"use client"`,
 * ≤ 2 kB gz) NO se importa acá: llega como `gallery` desde la página del detalle. Un client component importado por este
 * módulo entraría al bundle de TODAS las pages que usan las filas (Tratamiento, Ejercicios), aunque no lo pinten.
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
  exerciseChips,
  exerciseSubtitle,
  instructionSteps,
  isRecentlyShared,
  photoCountLabel,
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

function Thumb({ media, gallery }: Pick<TreatmentExerciseRow, "media" | "gallery">) {
  const first = gallery[0];
  if (first) {
    return (
      <span className={s.thumb} data-media="gallery" aria-hidden="true">
        {/* La primera foto 4:5 de la galería (URL firmada, 10 min: next/image la cachearía). `alt=""`: el nombre ya
            está en la fila y la cantidad la dice `photoCountLabel` en texto para lectores. width/height reales: el
            navegador reserva la proporción antes de bajarla. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={first.url} width={first.width} height={first.height} alt="" loading="lazy" decoding="async" />
        {gallery.length > 1 ? <span className={s.thumbCount}>{photoCountLabel(gallery.length)}</span> : null}
      </span>
    );
  }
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
          const photos = r.gallery.length;
          return (
            <li key={r.key}>
              <Link href={clinicExercise(slug, r.key)} className={s.row} data-kind="exercise">
                <Thumb media={r.media} gallery={r.gallery} />
                <span className={s.rowMain}>
                  <span className={s.rowTitle}>{r.name}</span>
                  {sub ? <span className={s.rowSub}>{sub}</span> : null}
                  {/* La miniatura es decorativa (aria-hidden): la cantidad de fotos se dice en texto. */}
                  {photos > 0 ? <span className="k-sr-only">{`${sub ? ", " : ""}${photoCountLabel(photos)}`}</span> : null}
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

/**
 * F1 (EJ-UP) · Detalle de un ejercicio del portal. Orden (C-EJ11):
 *   - con fotos: galería arriba → título y chips (dosis, peso, descanso, frecuencia) → el video como bloque aparte
 *     debajo → «Cómo se hace». El título va antes del video para que el paciente sepa qué mira sin bajar dos medios;
 *   - sin fotos: como antes de F1 (el video o la imagen arriba, después el título).
 * `gallery` es el `<ExerciseGallery>` ya armado por la página (ver la cabecera: no se importa acá); `null` = sin fotos.
 */
export function ExerciseDetail({
  row,
  foot,
  gallery,
}: {
  row: TreatmentExerciseRow;
  foot: string;
  gallery: ReactNode;
}) {
  const chips = exerciseChips(row);
  const steps = instructionSteps(row.instructions);
  const hasGallery = row.gallery.length > 0 && gallery != null;
  const media = row.media ? <ExerciseMediaView media={row.media} name={row.name} /> : null;
  return (
    <article className={s.detail} data-exercise="" data-gallery={hasGallery ? "" : undefined}>
      {hasGallery ? gallery : media}
      <h1 className={s.detailTitle}>{row.name}</h1>
      {chips.length > 0 ? (
        <ul className={s.chips} role="list" aria-label="Indicación">
          {chips.map((c) => (
            <li key={c} className={s.chip}>
              {c}
            </li>
          ))}
        </ul>
      ) : null}
      {hasGallery ? media : null}
      {steps.length > 0 ? (
        <section className={`${clinic.card} ${clinic.cardPad}`} aria-label={COPY.howTo}>
          <h2 className={s.howH}>{COPY.howTo}</h2>
          {steps.length > 1 ? (
            <ol className={s.steps}>
              {steps.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ol>
          ) : (
            <p className={s.para}>{steps[0]}</p>
          )}
        </section>
      ) : null}
      <p className={s.quote}>{COPY.safety}</p>
      <p className={clinic.tiny}>{foot}</p>
    </article>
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
