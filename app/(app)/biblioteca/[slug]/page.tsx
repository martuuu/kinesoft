import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import type { ExerciseMediaType } from "@prisma/client";
import { getExercise, listAllTags } from "@/lib/exercises";
import { signExerciseMedia, youtubeId } from "@/lib/exercise-media-internal";
import { toGalleryImage } from "@/lib/exercise-images-types";
import { formatRest, formatWeight } from "@/lib/exercise-link-logic";
import { ExerciseGallery } from "@/components/exercise-gallery/gallery";
import { ExerciseEditLauncher } from "./exercise-edit-launcher";
import type { ExerciseEditorExercise } from "@/components/biblioteca/exercise-editor-drawer";
import { exerciseOwnershipChips } from "@/components/biblioteca/exercise-audience-chips";
import s from "./exercise-detail.module.css";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { Markdown } from "@/components/ui/markdown";
import { PageHeader } from "@/components/ui/page-header";
import { WorkspaceNotFound } from "@/components/layout/workspace-not-found";
import { moduleWall } from "@/lib/module-wall";
import { clinicalSurfaceAllowed } from "@/lib/clinical-wall";

export const dynamic = "force-dynamic";

/**
 * "Ejercicio completo" READER — a blogpost / multimedia long-form page for a
 * single exercise. Server Component: pulls the plan-gated exercise (with its
 * article + ordered media + condition links) and resolves each media item's
 * renderable URL server-side. Degrades gracefully to a rich exercise detail
 * when the article / media are empty.
 */
/** Los ids de YouTube son `[A-Za-z0-9_-]`: cualquier otra cosa no se interpola en el `src` del iframe (= portal). */
const YT_ID = /^[A-Za-z0-9_-]{6,32}$/;

/** F1 (C-EJ1): el video de un PROPIO vive en `Exercise.videoUrl` (canónico); el embed es el nocookie, como el portal. */
function ownVideoEmbed(url: string | null | undefined): string | null {
  if (!url) return null;
  const id = youtubeId(url);
  return id && YT_ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
}

export default async function Page({
  params,
  searchParams = {},
}: {
  params: { slug: string };
  searchParams?: { editar?: string | string[] };
}) {
  // VX-Z (B1): el layout y la página se renderizan EN PARALELO; sin el módulo, el layout muestra el muro o redirige,
  // pero la página igual corría sus queries (y `assertModule` tiraba). Mismo veredicto que el layout (actor cacheado).
  if ((await moduleWall("ejercicios")) !== "ok") return null;
  // CF (decisión 7 de Martin): sin `clinical.read` el layout redirige; la página corta igual (layout y página corren en paralelo).
  if (!(await clinicalSurfaceAllowed())) return null;
  const ex = await getExercise(params.slug);
  // CF6a ZF2 (EJP-E2E-H1): el 404 se RENDERIZA acá; no se tira `notFound()`. Con `notFound()` el inexistente y el
  // «Solo yo» de un colega caían en «Algo salió mal» (React #310 en el `useMemo` del Router de Next) en vez de «No
  // encontramos lo que buscás». Causa (trace de la corrida 3 de EJP-E2E): `biblioteca/loading.tsx` es un Suspense
  // entre el shell y esta página; el shell sale primero (200, con el esqueleto) y el `NEXT_NOT_FOUND` llega después en
  // el stream (`$RX` marca el boundary `$!`). En el navegador, React re-renderiza ese boundary del lado del cliente, el
  // error sube hasta el `NotFoundBoundary` de `(app)` (FUERA del Suspense) y esa transición cae justo mientras el Router
  // está suspendido por la server action que el shell dispara al montar (el mismo POST `Next-Action` sale en
  // /dashboard y en /biblioteca sin romper nada): el replay del Router tira #310 (esto último es inferido del trace, no
  // depurado dentro de Next). `/pacientes/[id]` no lo mostró en la sonda; lo probable es que su 404 llegue más tarde
  // (más lecturas antes de decidir) y no coincida con la action. Es el mismo cuadro que el `redirect` dentro del stream de
  // `/diagnostico` (AUDIT «mb2c diagnostico-310»). Renderizando el 404 como contenido, el Suspense resuelve normal, sin
  // ningún error del lado del cliente. El status ya era 200 (el shell sale antes), así que no se pierde el 404 HTTP.
  // `WorkspaceNotFound` es el mismo componente de `app/(app)/not-found.tsx`: idéntico para el inexistente y para el
  // privado ajeno (sin oráculo, C-EJP2).
  if (!ex) return <WorkspaceNotFound />;
  // F1 EJ-UE: las sugerencias de etiquetas solo hacen falta para el editor (C-EJ3: `canEdit`).
  const tagSuggestions = ex.canEdit ? await listAllTags() : [];

  // Resolve every media row to a renderable src (embed URL / signed URL /
  // null in dev-stub). Keeps ordering; nulls fall back to a placeholder.
  // S02m: se firma por id de la fila, en el server, DESPUÉS de que
  // `getExercise` aplicó el plan-gating; el cliente nunca elige qué clave firmar.
  const media: ResolvedMedia[] = await Promise.all(
    ex.media.map(async (m) => ({
      id: m.id,
      type: m.type,
      caption: m.caption,
      src: await signExerciseMedia(m.id),
    })),
  );

  const title = ex.article?.title || ex.name;
  const subtitle = ex.article?.subtitle ?? null;
  const isManual = ex.kind === "MANUAL_THERAPY";
  const backHref = isManual ? "/terapia-manual" : "/biblioteca";
  const backLabel = isManual ? "Volver a Terapia manual" : "Volver a Ejercicios";

  // Meta chips — skip any whose value is null.
  const chips: ReactNode[] = [<Tag key="lvl" tone="soft">Nivel {ex.difficulty}</Tag>];
  if (ex.defaultSets != null && ex.defaultReps != null) {
    chips.push(
      <Tag key="sr" tone="soft">
        {ex.defaultSets}×{ex.defaultReps}
      </Tag>,
    );
  } else if (ex.durationSeconds != null) {
    chips.push(
      <Tag key="dur" tone="soft">
        {ex.durationSeconds >= 60 ? `${Math.round(ex.durationSeconds / 60)} min` : `${ex.durationSeconds}s`}
      </Tag>,
    );
  }
  // F1 (C-EJ5): peso y descanso por defecto de un propio (se precargan al compartir).
  const weight = formatWeight(ex.defaultWeightGrams);
  // ZB-16: el `Tag` va en mayúsculas y «2,5 KG» / «60 S» no son las unidades (kg, s): estos dos, en minúscula.
  if (weight) chips.push(<Tag key="w" tone="soft" className={s.unitTag}>{weight}</Tag>);
  const rest = formatRest(ex.defaultRestSeconds);
  if (rest) chips.push(<Tag key="r" tone="soft" className={s.unitTag}>Descanso {rest}</Tag>);
  if (ex.article?.focus) chips.push(<Tag key="focus" tone="soft">Enfoque: {ex.article.focus}</Tag>);
  if (ex.article?.readingMinutes != null) {
    chips.push(<Tag key="read" tone="soft">{ex.article.readingMinutes} min de lectura</Tag>);
  }
  if (isManual) chips.push(<Tag key="man" tone="lime">Maniobra</Tag>);
  // CF6a · C-EJP13: los mismos chips que la tarjeta de la grilla («Catálogo» / «Mío» (+ «Solo yo») / «Del consultorio»,
  // o «Creado por <nombre>»; CF6d ZB-4); antes era un «Propio» que no decía de quién ni para quién.
  for (const c of exerciseOwnershipChips(ex)) {
    chips.push(
      <Tag key={`own-${c.key}`} tone={c.tone} variant={c.outline ? "outline" : "fill"}>
        {c.label}
      </Tag>,
    );
  }
  // C-EJP13 / C-EJP14: sin `canEdit` por AUTORÍA, el motivo en lugar de «Editar» (y de «Archivar», que vive en el
  // editor). `getExercise` lo deja `null` con `canEdit`, en un global y cuando lo que frena es el rol, el módulo o el
  // modo lectura: ahí no se explica nada nuevo.
  const readOnlyReason = !ex.canEdit ? ex.readOnlyReason : null;

  // F1 EJ-UE: lo que el editor necesita (la fila cacheada + el token del CAS fresco). Las etiquetas de disciplina se
  // dejan afuera: las cura Plataforma y `updateOwnExercise` no las toca.
  // CF6a · C-EJP13: `audience` e `isMine` deciden qué ofrece «¿Quién lo ve?» (`editorAudienceMode`: el autor elige; el
  // Titular/Co-titular que administra lo de alguien que se fue solo abre un «Solo yo», W3-REV-1).
  const editor: ExerciseEditorExercise | null = ex.canEdit
    ? {
        id: ex.id,
        slug: ex.slug,
        kind: ex.kind,
        version: ex.version,
        name: ex.name,
        description: ex.description,
        difficulty: ex.difficulty,
        defaultSets: ex.defaultSets,
        defaultReps: ex.defaultReps,
        equipment: ex.equipment,
        muscleGroups: ex.muscleGroups,
        cues: ex.cues,
        instructions: ex.instructions,
        videoUrl: ex.videoUrl,
        defaultWeightGrams: ex.defaultWeightGrams,
        defaultRestSeconds: ex.defaultRestSeconds,
        audience: ex.audience,
        isMine: ex.isMine,
        tags: ex.tags.filter((t) => t.tag.kind !== "DISCIPLINE").map((t) => ({ slug: t.tag.slug, label: t.tag.label })),
      }
    : null;
  const openEditor = editor !== null && [searchParams.editar].flat().includes("fotos");
  const gallery = ex.images.map(toGalleryImage);
  const ownVideo = ex.isPrivate ? ownVideoEmbed(ex.videoUrl) : null;

  return (
    <div style={{ maxWidth: 820, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
      <Link
        href={backHref}
        style={{ fontSize: 13, fontWeight: 600, color: "var(--sky-700)", textDecoration: "none", alignSelf: "flex-start", borderRadius: 6 }}
      >
        ← {backLabel}
      </Link>

      {/* 2. Header */}
      {/* PF1.2 (C-PF5.3): encabezado con `PageHeader`; los chips de la ficha van debajo. */}
      <div>
        <PageHeader
          eyebrow={isManual ? "Terapia manual" : "Biblioteca de ejercicios"}
          title={title}
          description={subtitle ?? undefined}
          actions={
            editor ? (
              <ExerciseEditLauncher exercise={editor} images={ex.editorImages} tagSuggestions={tagSuggestions} openOnLoad={openEditor} />
            ) : undefined
          }
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 14 }}>{chips}</div>
        {readOnlyReason && (
          <p
            role="note"
            data-testid="exercise-readonly-reason"
            style={{
              margin: "12px 0 0",
              padding: "10px 12px",
              // ZB-9 (a): tokens (`--bg-panel` es el mismo #f6f9fd del rgba de antes, y sigue a la paleta del consultorio).
              borderRadius: "var(--r-sm)",
              background: "var(--bg-panel)",
              border: "1px solid var(--navy-100)",
              fontSize: 13,
              lineHeight: 1.5,
              color: "var(--navy-700)",
              overflowWrap: "anywhere",
            }}
          >
            {readOnlyReason}
          </p>
        )}
      </div>

      {/* 3. F1: fotos 4:5 (galería, C-EJ11) y, aparte y debajo, el video de YouTube del propio. */}
      {(gallery.length > 0 || ownVideo) && (
        <section className={s.media} aria-label="Fotos y video">
          <ExerciseGallery images={gallery} exerciseName={ex.name} />
          {ownVideo && (
            <div>
              <p className={s.videoLabel}>Video</p>
              <div className={s.video}>
                <iframe
                  src={ownVideo}
                  title={`Video: ${ex.name}`}
                  loading="lazy"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              </div>
            </div>
          )}
        </section>
      )}
      {/* W2-REV: montada siempre (solo la invitación depende de «sin fotos»): ver `cta` en el launcher. */}
      {editor && (
        <ExerciseEditLauncher
          exercise={editor}
          images={ex.editorImages}
          tagSuggestions={tagSuggestions}
          variant="photos"
          cta={ex.editorImages.length === 0}
        />
      )}

      {/* 3b. Media del catálogo global (Plataforma) */}
      {media.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <SectionLabel>Media</SectionLabel>
          {renderMediaBlocks(media)}
        </section>
      )}

      {/* 4. Article body */}
      {ex.article?.bodyMarkdown && (
        <article style={{ fontSize: 16, color: "var(--navy-700)" }}>
          <Markdown text={ex.article.bodyMarkdown} />
        </article>
      )}

      {/* 5. Descripción / Cues / Instrucciones */}
      {ex.description && (
        <LabeledCard label="Descripción">
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--navy-700)" }}>{ex.description}</p>
        </LabeledCard>
      )}
      {ex.cues && (
        <LabeledCard label="Cues / coaching">
          <div style={{ fontSize: 14, color: "var(--navy-700)" }}>
            <Markdown text={ex.cues} />
          </div>
        </LabeledCard>
      )}
      {ex.instructions && (
        <LabeledCard label="Instrucciones">
          <div style={{ fontSize: 14, color: "var(--navy-700)" }}>
            <Markdown text={ex.instructions} />
          </div>
        </LabeledCard>
      )}

      {/* 6. Referencias */}
      {ex.article?.references && (
        <LabeledCard label="Referencias" muted>
          <div style={{ fontSize: 13.5, color: "var(--navy-500)" }}>
            <Markdown text={ex.article.references} />
          </div>
        </LabeledCard>
      )}

      {/* 7. Aparece en diagnósticos */}
      {ex.conditions.length > 0 && (
        <LabeledCard label="Aparece en diagnósticos">
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {ex.conditions.map((c) => (
              <div
                key={c.conditionId + c.relation}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  padding: "8px 12px",
                  background: "rgba(255,255,255,0.6)",
                  borderRadius: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>{c.condition.name}</span>
                  <Tag tone={c.relation === "DIRECT" ? "sky" : "lime"}>{c.relation}</Tag>
                </div>
                {c.rationale && (
                  <span style={{ fontSize: 12, color: "var(--navy-500)", lineHeight: 1.5 }}>{c.rationale}</span>
                )}
              </div>
            ))}
          </div>
        </LabeledCard>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────
// Media rendering
// ──────────────────────────────────────────────────────────────────────

type ResolvedMedia = {
  id: string;
  type: ExerciseMediaType;
  caption: string | null;
  src: string | null;
};

const captionStyle: CSSProperties = { fontSize: 12, color: "var(--navy-500)", margin: "6px 0 0", lineHeight: 1.5 };

function MediaPlaceholder() {
  return (
    <div
      style={{
        padding: "18px 14px",
        borderRadius: 12,
        background: "rgba(15,30,51,0.04)",
        color: "var(--navy-500)",
        fontSize: 12,
        textAlign: "center",
      }}
    >
      Media no disponible en este entorno
    </div>
  );
}

/**
 * Walk the ordered media list, coalescing consecutive IMAGE/GIF items into a
 * single expandable grid while VIDEO / YOUTUBE each render full-column. This
 * preserves the authored order and still yields a proper image gallery.
 */
function renderMediaBlocks(media: ResolvedMedia[]): ReactNode[] {
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < media.length) {
    const m = media[i];
    if (m.type === "IMAGE" || m.type === "GIF") {
      const group: ResolvedMedia[] = [];
      while (i < media.length && (media[i].type === "IMAGE" || media[i].type === "GIF")) {
        group.push(media[i]);
        i++;
      }
      blocks.push(
        <div
          key={`imgs-${group[0].id}`}
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 10 }}
        >
          {group.map((g) => (
            <figure key={g.id} style={{ margin: 0 }}>
              {g.src ? (
                <a href={g.src} target="_blank" rel="noopener noreferrer" style={{ display: "block" }}>
                  <Card style={{ padding: 6, overflow: "hidden" }}>
                    <img
                      src={g.src}
                      alt={g.caption ?? ""}
                      loading="lazy"
                      style={{ width: "100%", height: "auto", maxWidth: "100%", borderRadius: 8, display: "block" }}
                    />
                  </Card>
                </a>
              ) : (
                <MediaPlaceholder />
              )}
              {g.caption && <figcaption style={captionStyle}>{g.caption}</figcaption>}
            </figure>
          ))}
        </div>,
      );
      continue;
    }

    // VIDEO or YOUTUBE — full-column block.
    blocks.push(
      <figure key={m.id} style={{ margin: 0 }}>
        {m.src == null ? (
          <MediaPlaceholder />
        ) : m.type === "YOUTUBE" ? (
          <div
            style={{
              position: "relative",
              width: "100%",
              paddingBottom: "56.25%",
              borderRadius: 12,
              overflow: "hidden",
            }}
          >
            <iframe
              src={m.src}
              title={m.caption ?? "Video"}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0 }}
            />
          </div>
        ) : (
          <video
            controls
            preload="metadata"
            src={m.src}
            style={{ width: "100%", maxWidth: "100%", borderRadius: 12 }}
          />
        )}
        {m.caption && <figcaption style={captionStyle}>{m.caption}</figcaption>}
      </figure>,
    );
    i++;
  }
  return blocks;
}

// ──────────────────────────────────────────────────────────────────────
// Layout helpers
// ──────────────────────────────────────────────────────────────────────

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        fontSize: 10.5,
        fontWeight: 700,
        letterSpacing: "0.06em",
        textTransform: "uppercase",
        color: "var(--navy-500)",
      }}
    >
      {children}
    </div>
  );
}

function LabeledCard({ label, muted, children }: { label: string; muted?: boolean; children: ReactNode }) {
  return (
    <Card style={muted ? { padding: 18, background: "rgba(246,249,253,0.7)" } : { padding: 18 }}>
      <SectionLabel>{label}</SectionLabel>
      <div style={{ marginTop: 10 }}>{children}</div>
    </Card>
  );
}
