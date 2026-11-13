import "server-only";
/**
 * F1 EJ-PUB (W1; `wip-20/bc-design-f1.md` C-EJ6, C-EJ7, C-EJ8, C-EJ4) · resolución del link público `/e/<code>` de un
 * ejercicio compartido con el paciente (`PatientExerciseShare.publicCode`, M31).
 *
 * Superficie SIN Actor (la abre el paciente, o cualquiera a quien le reenvíen el link, o el crawler de la vista previa
 * de WhatsApp) → canal service (`prismaService`, BYPASSRLS) con el código como única llave, como `/pagar/[token]`
 * (`lib/public-payment-link.ts`). Este módulo NO es una action (server-only, sin action-id): lo llaman la página y la
 * imagen OG de `app/(booking)/e/[code]/` (EJ-UL), que le pasan la IP (`clientIp(headers())`).
 *
 * Reglas (C-EJ6, literal en lo que importa):
 *   - **Sin oráculo.** Desconocido, mal formado, revocado, ejercicio archivado o que dejó de ser `EXERCISE`, ficha del
 *     paciente archivada (a mano o por «Deshacer import»; ZA-1), consultorio
 *     sin el módulo `ejercicios`, suspendido o dado de baja, o rate limit → el MISMO `null` (la página responde 404 con
 *     «Este ejercicio ya no está disponible»). Ningún caso negativo firma ni baja nada de Storage: no hay trabajo
 *     distinto que se pueda medir desde afuera más allá de la lectura de la fila.
 *   - **Revocado ⇒ null aunque el código siga guardado.** La base no exige «revocado ⇒ sin código» (EJ-MIG-H1: el guard
 *     de M27 congela la fila revocada TAL CUAL); XS lo limpia en el mismo UPDATE que revoca y esto es la segunda barrera.
 *   - **El GET nunca escribe.** Los antivirus y las vistas previas de mail/WhatsApp abren los links: leer no marca nada,
 *     no audita, no abre transacción. El rate limit no toca la base (Upstash o memoria).
 *   - **Rate limit 60/min/IP** (`EXERCISE_LINK_RATE`), contado ANTES de validar la forma: un barrido de códigos basura
 *     consume el mismo cupo que uno de códigos bien formados. La página y la imagen OG comparten el cupo (la vista
 *     previa pide las dos: 2 por apertura).
 *   - **Nunca se loguea el código** (ni la clave de Storage: `storage-internal` loguea solo operación y bucket).
 *   - Sin vencimiento mientras el compartido esté vivo (D-EJ-4).
 *
 * DTO (C-EJ7): allow-list `ExercisePublicView` armada por `toExercisePublicView` (EJ-K): ni el paciente, ni quién
 * compartió, ni `tenantId`/`shareId`/`exerciseId`, ni claves. DEC-PUB (13-nov) suma `palette` (la key de
 * `Tenant.palette` validada contra `ALL_PALETTES`), para la página y la OG. Ni siquiera se SELECCIONAN el paciente ni el profesional
 * (lo que no se lee no se puede filtrar en un refactor). Las URLs firmadas llevan la clave del objeto en el path (es como
 * firma Storage), con TTL 600 s (C-EJ4: una URL copiada deja de servir en 10 minutos).
 *
 * Galería, con la MISMA regla que el portal (EJ-PORT, `lib/portal-exercises-internal.ts` `visualsFor`), para que el
 * paciente vea lo mismo por los dos caminos:
 *   - propio → sus `ExerciseImage` por `position`, firmadas por fila + tenant (`listSignedExerciseImages`, EJ-IMG);
 *   - global → sus `ExerciseMedia` de imagen (IMAGE/GIF) por orden, firmadas por `signExerciseMedia` (que exige
 *     ejercicio global), con la medida nominal 4:5 (la tabla no guarda medidas: solo reserva el lugar);
 *   - una firma caída saca ESA imagen (mejor una galería corta que una URL rota).
 * Video (C-EJ11: va aparte, debajo de la galería): solo YouTube como embed nocookie (D-EJ-9). Global: su primera media
 * YOUTUBE; si no, el `videoUrl` del ejercicio. Un `videoUrl` que no es de YouTube no sale (puede ser cualquier link).
 *
 * `React.cache` (C-EJ8): `getExerciseLinkView` lo comparten `generateMetadata` y la página dentro del MISMO request
 * (una lectura, una firma, un cupo de rate limit). La imagen OG es otro request: `getExerciseLinkOg`.
 */
import { cache } from "react";
import type { ExerciseMediaType } from "@prisma/client";
import { prismaService as prisma } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { tenantAccessEnforcement } from "@/lib/env";
import { TENANT_ACCESS_SELECT, effectiveMode, publicSurfacesOpen, tenantAccessFor } from "@/lib/tenant-access";
import { modulesFor, parseModuleOverrides } from "@/lib/tenant-modules";
import { EXERCISE_MEDIA_BUCKET, signExerciseMedia, youtubeId } from "@/lib/exercise-media-internal";
import { isExerciseImageKeyFor, listSignedExerciseImages } from "@/lib/exercise-images-internal";
import { storageDownload, type StorageBucket } from "@/lib/storage-internal";
import { readImageInfo } from "@/lib/file-sniff";
import { EXERCISE_IMAGE_BUCKET, EXERCISE_IMAGE_OG, EXERCISE_IMAGE_SIGN_TTL, ogKeyFor } from "@/lib/exercise-images-types";
import { EXERCISE_LINK_RATE, isValidExerciseCode } from "@/lib/exercise-link-logic";
import { exerciseLinkPalette, toExercisePublicView, type ExercisePublicView } from "@/lib/exercise-share-types";
import type { AppPalette } from "@/lib/brand-palettes";

/** C-EJ6: 60 por minuto por IP (`EXERCISE_LINK_RATE` de EJ-K, en la forma de `rateLimit`). */
export const EXERCISE_LINK_PUBLIC_RATE = {
  limit: EXERCISE_LINK_RATE.max,
  windowMs: EXERCISE_LINK_RATE.windowSeconds * 1000,
} as const;

/** Clave del rate limit: la IP, nunca el código (el código no puede quedar en Redis ni en logs). */
const rateKey = (ip: string) => `exercise-link:public:ip:${ip}`;

/** = `PORTAL_NOMINAL_GALLERY_SIZE` (EJ-PORT): medida nominal de las imágenes GLOBALES, que no guardan la suya. */
const NOMINAL_GALLERY_SIZE = { width: 1080, height: 1350 } as const;
/** Tope de media global leída (el catálogo de Plataforma no tiene CHECK de cantidad; = `GLOBAL_MEDIA_MAX` del portal). */
const GLOBAL_MEDIA_MAX = 20;
const IMAGE_MEDIA: readonly ExerciseMediaType[] = ["IMAGE", "GIF"];

/**
 * Tope de bytes que baja la OG. Propia: la MINIATURA de DEC-OGU (`EXERCISE_IMAGE_OG.maxBytes`, 200 KiB; el server de
 * la subida ya la rechaza más grande, esto es la segunda barrera). Global: la carga de Plataforma admite hasta 50 MB,
 * pero una foto para la vista previa no tiene por qué pasar de 5 MB: más grande, la OG va sin imagen (antes que cargar
 * 50 MB en memoria por un crawler).
 */
const OG_GLOBAL_MAX_BYTES = 5 * 1024 * 1024;

/** Los ids de YouTube son `[A-Za-z0-9_-]`: cualquier otra cosa no se interpola en la URL del iframe (= portal). */
const YT_ID = /^[A-Za-z0-9_-]{6,32}$/;
function youtubeEmbedOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const id = youtubeId(url);
  return id && YT_ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
}

// ─── Núcleo: la fila viva o nada ───────────────────────────────────────────────────────────────────────────────────

const SHARE_SELECT = {
  tenantId: true,
  revokedAt: true,
  sets: true,
  reps: true,
  durationSeconds: true,
  weightGrams: true,
  restSeconds: true,
  frequency: true,
  instructions: true,
  sharedAt: true,
  exercise: {
    select: {
      id: true,
      tenantId: true,
      name: true,
      kind: true,
      archivedAt: true,
      instructions: true,
      videoUrl: true,
      defaultSets: true,
      defaultReps: true,
      durationSeconds: true,
    },
  },
  // Lo justo para el nombre, los módulos (en la MISMA lectura: sin un segundo SELECT del tenant) y el acceso.
  tenant: {
    select: {
      name: true,
      vertical: true,
      saasPlan: true,
      publicBookingEnabled: true,
      // DEC-PUB (enmienda de C-EJ7): los colores del consultorio; sale validado por `exerciseLinkPalette`.
      palette: true,
      moduleGrants: true,
      moduleRevokes: true,
      ...TENANT_ACCESS_SELECT,
    },
  },
} as const;

type LiveShare = NonNullable<Awaited<ReturnType<typeof readShare>>>;

function readShare(code: string) {
  // Único `PatientExerciseShare_publicCode_key`: una lectura por índice. El código va como parámetro, nunca en el SQL.
  // Vivo, sin archivar y `EXERCISE` van en el WHERE y no solo en el código de abajo: Prisma (sin `relationJoins`) lee
  // ejercicio y consultorio en sentencias aparte SOLO si hay fila, así que con el filtro afuera un revocado, un
  // archivado o una maniobra cuestan lo mismo que un código desconocido (una sentencia, sin fila): no hay oráculo por
  // tiempo de «este código existió». Medido en [EJ-PUB6] (EJ-PUB-H3).
  // Ficha sin archivar (ZA-1 = W1-REV-4 / EJ-XS-H5): archivar al paciente (o el «Deshacer import» de BC1, que lo archiva
  // con `import_undo`) no apaga sus links, y desde el cajón ya no se puede «Regenerar»; sin este filtro la indicación
  // (texto libre) seguía abierta a cualquiera con el link del chat, sin vencimiento. Va SOLO en el WHERE (filtro de
  // relación en la misma sentencia, medido en [EJ-PUB4] ZA-1): el paciente no se SELECCIONA nunca (C-EJ7). Desarchivar
  // la ficha revive el link, igual que desarchivar el ejercicio.
  return prisma.patientExerciseShare.findFirst({
    where: {
      publicCode: code,
      revokedAt: null,
      exercise: { archivedAt: null, kind: "EXERCISE" },
      patient: { archivedAt: null },
    },
    select: SHARE_SELECT,
  });
}

/**
 * La fila del compartido si el link está VIVO (todas las condiciones de C-EJ6), o null. Una sola regla para la página y
 * para la OG: si divergieran, la vista previa podría mostrar un ejercicio que la página ya no.
 */
async function loadLiveShare(code: unknown, ip: string): Promise<LiveShare | null> {
  const rl = await rateLimit(rateKey(typeof ip === "string" && ip ? ip : "unknown"), EXERCISE_LINK_PUBLIC_RATE);
  if (!rl.ok) return null;
  // Mal formado (incluye no-string): no llega a la base.
  if (!isValidExerciseCode(code)) return null;

  const row = await readShare(code);
  if (!row) return null;
  // Repetido del WHERE a propósito (si un refactor lo saca de la query, esto sigue cortando):
  //   - revocado con el código todavía guardado: EJ-MIG-H1, esta es la segunda barrera (la primera es XS);
  //   - el guard de M27 no toma lock sobre el ejercicio: archivarlo o cambiarle el tipo después de compartir es
  //     posible, y «el link no muestra archivados ni maniobras» es la otra mitad (= `loadPortalSharedExercises`).
  if (row.revokedAt) return null;
  const ex = row.exercise;
  if (ex.archivedAt || ex.kind !== "EXERCISE") return null;
  // Defensa: un propio de OTRO consultorio no puede estar compartido (el guard lo rechaza); si apareciera, no se muestra.
  if (ex.tenantId !== null && ex.tenantId !== row.tenantId) return null;

  const t = row.tenant;
  const modules = modulesFor({
    vertical: t.vertical,
    plan: t.saasPlan,
    publicBookingEnabled: t.publicBookingEnabled,
    ...parseModuleOverrides(t),
  });
  if (!modules.has("ejercicios")) return null;
  // Consultorio suspendido o dado de baja → sin superficies públicas (= `publicSurfacesOpenFor` de
  // `lib/public-booking-internal.ts`, compuesto acá para no arrastrar el turnero, los mails y el portal a esta ruta).
  if (!publicSurfacesOpen(effectiveMode(tenantAccessFor(t, new Date()).mode, tenantAccessEnforcement()))) return null;
  return row;
}

// ─── Página ────────────────────────────────────────────────────────────────────────────────────────────────────────

type GalleryItem = ExercisePublicView["gallery"][number];

async function globalVisuals(exerciseId: string, videoUrl: string | null): Promise<{ gallery: GalleryItem[]; youtube: string | null }> {
  const media = await prisma.exerciseMedia.findMany({
    // `exercise.tenantId: null` repetido a mano: este camino SOLO lee media del catálogo global.
    where: { exerciseId, exercise: { tenantId: null } },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    take: GLOBAL_MEDIA_MAX,
    select: { id: true, type: true, url: true, caption: true },
  });
  const images = await Promise.all(
    media
      .filter((m) => IMAGE_MEDIA.includes(m.type))
      .map(async (m): Promise<GalleryItem | null> => {
        const url = await signExerciseMedia(m.id, { ttlSeconds: EXERCISE_IMAGE_SIGN_TTL.public });
        return url ? { url, ...NOMINAL_GALLERY_SIZE, caption: m.caption } : null;
      })
  );
  const yt = media.find((m) => m.type === "YOUTUBE");
  return {
    gallery: images.filter((x): x is GalleryItem => x !== null),
    youtube: (yt ? youtubeEmbedOf(yt.url) : null) ?? youtubeEmbedOf(videoUrl),
  };
}

/**
 * DTO público del link, o `null` (C-EJ6: el mismo para TODO caso negativo). `code` es `unknown` a propósito: viene de
 * la URL y se valida acá. `ip` = `clientIp(headers())` del caller.
 */
export async function resolveExerciseLink(code: unknown, ip: string): Promise<ExercisePublicView | null> {
  const row = await loadLiveShare(code, ip);
  if (!row) return null;
  const ex = row.exercise;
  let gallery: GalleryItem[];
  let youtube: string | null;
  if (ex.tenantId === null) {
    ({ gallery, youtube } = await globalVisuals(ex.id, ex.videoUrl));
  } else {
    const imgs = await listSignedExerciseImages(row.tenantId, ex.id, "public");
    gallery = imgs.map((i) => ({ url: i.url, width: i.width, height: i.height, caption: i.caption }));
    youtube = youtubeEmbedOf(ex.videoUrl);
  }
  return toExercisePublicView(row, { gallery, youtubeEmbed: youtube });
}

/** Una lectura por request (C-EJ8): `generateMetadata` + la página. React compara los argumentos por identidad. */
export const getExerciseLinkView: (code: string, ip: string) => Promise<ExercisePublicView | null> = cache(
  (code: string, ip: string) => resolveExerciseLink(code, ip)
);

// ─── Imagen Open Graph (C-EJ8) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Imagen de la OG: los bytes tal cual (JPEG o PNG: satori no lee WEBP ni GIF animado), su medida real y de dónde salió:
 *   - `card`: la miniatura de un ejercicio PROPIO (DEC-OGU, `EXERCISE_IMAGE_OG`): JPEG 1200×630 ≤ 200 KiB con la foto
 *     nítida al centro. La ruta la compone con la paleta y, si el PNG pasa su tope, la SIRVE TAL CUAL (foto siempre);
 *   - `catalog`: la primera imagen del catálogo global (Plataforma): solo se compone; si pasa el tope, la OG va sin foto.
 */
export type ExerciseLinkOgImage = {
  bytes: Uint8Array;
  mime: "image/jpeg" | "image/png";
  width: number;
  height: number;
  source: "card" | "catalog";
};
/** Lo que necesita `opengraph-image.tsx`: los dos nombres, la paleta y la imagen (o null → el «mockup»). */
export type ExerciseLinkOg = { exerciseName: string; clinicName: string; palette: AppPalette; image: ExerciseLinkOgImage | null };

/** Baja y re-lee los bytes: lo que se embebe es lo que dicen los magic bytes, no lo que dice la fila. */
async function downloadImage(
  bucket: StorageBucket,
  key: string,
  maxBytes: number,
  source: ExerciseLinkOgImage["source"]
): Promise<ExerciseLinkOgImage | null> {
  const r = await storageDownload(bucket, key, maxBytes);
  if (!r.ok) return null;
  const info = readImageInfo(r.data);
  return info ? { bytes: r.data, mime: info.mime, width: info.width, height: info.height, source } : null;
}

async function firstOgImage(row: LiveShare): Promise<ExerciseLinkOgImage | null> {
  const ex = row.exercise;
  if (ex.tenantId === null) {
    const m = await prisma.exerciseMedia.findFirst({
      where: { exerciseId: ex.id, type: "IMAGE", exercise: { tenantId: null } },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      select: { url: true },
    });
    // `stub:` = media de dev sin Storage (lib/exercise-media.ts): no hay objeto que bajar.
    if (!m || m.url.startsWith("stub:")) return null;
    return downloadImage(EXERCISE_MEDIA_BUCKET, m.url, OG_GLOBAL_MAX_BYTES, "catalog");
  }
  const img = await prisma.exerciseImage.findFirst({
    where: { tenantId: row.tenantId, exerciseId: ex.id },
    orderBy: { position: "asc" },
    select: { storageKey: true },
  });
  // Segunda barrera del CHECK de M31 (= el firmador de EJ-IMG): la clave es del prefijo de ESTA fila.
  if (!img || !isExerciseImageKeyFor(row.tenantId, ex.id, img.storageKey)) return null;
  // DEC-PUB (decisión 6, enmienda de C-EJ8): la MINIATURA de la primera foto, nunca la foto entera (1080×1350 en el
  // PNG de `next/og` pesaba 854 kB, EJ-E2E-2). La clave se DERIVA de la de la fila (`ogKeyFor`, sin columna nueva) y se
  // vuelve a chequear el prefijo. Falta (foto subida sin miniatura, Storage caído) o no es la tarjeta JPEG 1200×630 que
  // arma DEC-OGU → `null` → el «mockup»: nunca se cae a bajar la foto grande.
  const cardKey = ogKeyFor(img.storageKey);
  if (!isExerciseImageKeyFor(row.tenantId, ex.id, cardKey)) return null;
  const card = await downloadImage(EXERCISE_IMAGE_BUCKET, cardKey, EXERCISE_IMAGE_OG.maxBytes, "card");
  const isCard = card?.mime === EXERCISE_IMAGE_OG.mime && card.width === EXERCISE_IMAGE_OG.width && card.height === EXERCISE_IMAGE_OG.height;
  return isCard ? card : null;
}

/**
 * Datos de la imagen OG, o `null` con la MISMA regla y el mismo cupo que la página (la OG de un código inválido es la
 * genérica, idéntica para todos: la arma EJ-UL). Storage caído o imagen ilegible → `image: null`, nunca un throw.
 */
export async function resolveExerciseLinkOg(code: unknown, ip: string): Promise<ExerciseLinkOg | null> {
  const row = await loadLiveShare(code, ip);
  if (!row) return null;
  return {
    exerciseName: row.exercise.name,
    clinicName: row.tenant.name,
    palette: exerciseLinkPalette(row.tenant.palette),
    image: await firstOgImage(row),
  };
}

export const getExerciseLinkOg: (code: string, ip: string) => Promise<ExerciseLinkOg | null> = cache(
  (code: string, ip: string) => resolveExerciseLinkOg(code, ip)
);

/** `data:` URI para el `<img>` de satori (`next/og` no baja URLs firmadas de forma confiable; precedente de la sede). */
export function exerciseOgImageDataUri(img: Pick<ExerciseLinkOgImage, "bytes" | "mime">): string {
  return `data:${img.mime};base64,${Buffer.from(img.bytes).toString("base64")}`;
}
