import { expect, test, type BrowserContext, type Locator, type Page, type Request, type Response } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { MB2_TABLET, mb2Page } from "./support/mb2";
import { expectNoHorizontalScroll, portalContext, signInWithPassword } from "./support/pp-e2e-a";
import {
  anonContext,
  cleanupEjFixture,
  createEjFixture,
  fakeLinkCode,
  metaContent,
  normalizedMain,
  serveSignedImages,
  sha256,
  stubWhatsApp,
  syntheticJpeg,
  syntheticPng,
  titleOf,
  unescapeAttr,
  type EjFixture,
} from "./support/ej";
import { E2E_AUTH_URL, E2E_BASE_URL } from "./support/e2e-constants.mjs";
import {
  archiveMember,
  cf6Page,
  createEjpTenant,
  deleteEjpTenant,
  EJP_NAMES,
  seedOwnExercise,
  seedTemplate,
  withDb as withCf6Db,
  type EjpTenant,
} from "./support/cf6";
import { EXERCISE_AUDIENCE_COPY } from "../../lib/exercise-audience";

/**
 * [EJ-E2E1..4] F1 · ejercicios con fotos 4:5, galería y compartir de varias maneras (`wip-20/bc-design-f1.md`,
 * handoff «INT (W2) → W3 / Z: Para W3/Z»), de punta a punta contra el server de la suite (GoTrue y Storage FALSOS del
 * mismo proceso, Docker local; nada contra prod, nada de seeds):
 *
 *   1. el Titular crea un ejercicio propio (YouTube, 2,5 kg, 60 s) → «Agregar fotos» abre el editor → 3 fotos
 *      sintéticas (una apaisada que se recorta a 4:5 con el teclado) suben en serie → bandeja con dirty-guard → orden
 *      («Después», asa con teclado o arrastre) → epígrafe → borrar → el detalle muestra galería, video debajo y chips;
 *   2. lo comparte con la paciente (precarga peso/descanso, los cambia a 5 kg / 90 s) → «Copiar link» y WhatsApp;
 *   3. `/e/<code>` anónimo: galería, dosis, headers `noindex`/`no-store`, OG 1200×630, 404 IDÉNTICO para un código
 *      inventado y uno mal formado, impresión con todas las fotos, sin framer;
 *   4. portal de la paciente con miniatura 4:5, «3 fotos» y la galería en el detalle → «Regenerar link» (el viejo muere
 *      en el acto) → «Desactivar link» → «Quitar» el compartido apaga el link (404 idéntico) y lo saca del portal.
 *
 * Corre dos veces, una por proyecto: `@390` (celular, touch) y `@tablet` (820×1180 con la cookie `ks_ui` en modo tablet;
 * ahí el reorden va con el MOUSE por el asa, el arrastre de framer). Cada corrida arma su consultorio (`support/ej.ts`)
 * y lo borra al final. Serial: cada paso usa lo que dejó el anterior.
 *
 * Storage: el fake guarda los bytes pero NO firma (EJ-E2E-H1 en `f1-hallazgos.md`): las URLs firmadas que ve el
 * navegador salen todas iguales y las sirve `serveSignedImages` con un PNG sintético. Por eso el orden y los epígrafes
 * se afirman por la base y por el DOM (alt, «Paso n de N»), nunca por los píxeles.
 */

type Variant = { tag: "@390" | "@tablet"; vp: { width: number; height: number }; tablet: boolean };
const VARIANTS: Variant[] = [
  { tag: "@390", vp: { width: 390, height: 844 }, tablet: false },
  { tag: "@tablet", vp: { width: 820, height: 1180 }, tablet: true },
];

const YT = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const CAPTION_B = "Paso 2: subí la cadera";
const CAPTION_C = "Paso 1: acostate boca arriba";
const STEPS = "Acostate boca arriba con las rodillas flexionadas.\nApretá los glúteos y subí la cadera.";

async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = ownerClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/** Imágenes del ejercicio en la base, en orden (lo que manda: el DOM puede estar a mitad de una animación). */
function imagesOf(exerciseId: string) {
  return withDb((db) =>
    db.exerciseImage.findMany({
      where: { exerciseId },
      orderBy: { position: "asc" },
      select: { id: true, width: true, height: true, caption: true, storageKey: true, position: true, mime: true },
    })
  );
}

function shareOf(id: string) {
  return withDb((db) =>
    db.patientExerciseShare.findUniqueOrThrow({
      where: { id },
      select: { publicCode: true, publicCodeIssuedAt: true, revokedAt: true, weightGrams: true, restSeconds: true, updatedAt: true },
    })
  );
}

/**
 * Cuenta las subidas en vuelo (C-EJ2 / EJ-UI: la cola sube de a una). `addExerciseImage(form)` es la única action de la
 * pantalla que viaja como multipart (las demás mandan JSON).
 */
function trackUploads(page: Page): { max: () => number; total: () => number; stop: () => void } {
  const open = new Set<Request>();
  let max = 0;
  let total = 0;
  const isUpload = (r: Request) =>
    r.method() === "POST" && !!r.headers()["next-action"] && (r.headers()["content-type"] ?? "").includes("multipart/form-data");
  const onReq = (r: Request) => {
    if (!isUpload(r)) return;
    open.add(r);
    total++;
    max = Math.max(max, open.size);
  };
  // Fin = llegaron los headers de la respuesta (la action ya terminó en el server), no `requestfinished`: el cuerpo de
  // una action es un stream RSC que puede seguir abierto un rato después de que el cliente ya tiene el resultado y
  // arrancó la siguiente (con `requestfinished` daba 2 «en vuelo» de a ratos sin que hubiera dos subidas a la vez).
  const onRes = (res: Response) => void open.delete(res.request());
  const onFail = (r: Request) => void open.delete(r);
  page.on("request", onReq);
  page.on("response", onRes);
  page.on("requestfailed", onFail);
  return {
    max: () => max,
    total: () => total,
    stop: () => {
      page.off("request", onReq);
      page.off("response", onRes);
      page.off("requestfailed", onFail);
    },
  };
}

/** Lo que devuelve el server para `/e/<code>` en un contexto anónimo (HTML crudo + headers + status). */
async function fetchLink(ctx: BrowserContext, code: string) {
  const r = await ctx.request.get(`/e/${code}`, { maxRedirects: 0 });
  return { status: r.status(), headers: r.headers(), html: await r.text() };
}

/** Bytes de la imagen OG de `/e/<code>` (la ruta sale del `og:image` de una página válida; ver `ogPathFor`). */
async function fetchOg(ctx: BrowserContext, path: string) {
  const r = await ctx.request.get(path);
  return { status: r.status(), headers: r.headers(), body: await r.body() };
}

/**
 * Ancho y alto de la OG por sus bytes: PNG (IHDR) o JPEG (primer SOF). DEC-PUB: la OG es el PNG compuesto de `next/og`
 * o, si ese pasa la red de 280 kB, la miniatura JPEG de DEC-OGU tal cual (también 1200×630).
 */
function ogImageSize(b: Buffer, contentType: string | undefined): { width: number; height: number } {
  if (contentType === "image/png") {
    expect(b.subarray(1, 4).toString("ascii"), "la OG PNG es PNG").toBe("PNG");
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  expect(contentType, "la OG es PNG o la miniatura JPEG").toBe("image/jpeg");
  expect([b[0], b[1], b[2]], "magic bytes JPEG").toEqual([0xff, 0xd8, 0xff]);
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    // SOF0..SOF15 salvo DHT (C4), JPG (C8) y DAC (CC): alto en +5, ancho en +7.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error("JPEG sin SOF");
}

async function expectAllGalleryImagesLoaded(gallery: Locator): Promise<void> {
  const imgs = gallery.locator('[role="group"][aria-label^="Paso"] img');
  await expect
    .poll(
      () =>
        imgs.evaluateAll((els) =>
          els.map((e) => {
            const i = e as HTMLImageElement;
            const r = i.getBoundingClientRect();
            return i.complete && i.naturalWidth > 0 && r.width > 0 && r.height > 0 && getComputedStyle(i).visibility !== "hidden";
          })
        ),
      { timeout: 8_000, message: "todas las fotos de la galería visibles y cargadas" }
    )
    .toEqual([true, true, true]);
}

for (const v of VARIANTS) {
  test.describe(`[EJ-E2E] ejercicios con fotos, link y portal ${v.tag}`, () => {
    test.describe.configure({ mode: "serial" });

    let fx: EjFixture | null = null;
    let staff: { ctx: BrowserContext; page: Page } | null = null;
    let anon: { ctx: BrowserContext; page: Page } | null = null;
    const exName = `Puente con banda ${v.tag.slice(1)} ${Date.now() % 100000}`;
    let slug = "";
    let exerciseId = "";
    let shareId = "";
    let code = "";
    let ogPathFor: (c: string) => string = (c) => `/e/${c}/opengraph-image`;
    /** El 404 de referencia (código inventado con formato válido): todo caso negativo tiene que ser IGUAL a este. */
    let ref404: { main: string; title: string | null; og: string } | null = null;

    test.beforeAll(async ({ browser }) => {
      fx = await withDb((db) => createEjFixture(db, v.tag.slice(1)));
      staff = await mb2Page(browser, fx.owner, v.vp, { ui: v.tablet ? MB2_TABLET : undefined });
      await staff.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: E2E_BASE_URL });
      await serveSignedImages(staff.ctx);
      await stubWhatsApp(staff.ctx);
      // El link anónimo: en el celular con touch; en «tablet», con mouse (las flechas de la galería son de puntero fino).
      anon = await anonContext(browser, v.vp, !v.tablet);
    });

    test.afterAll(async () => {
      await staff?.ctx.close().catch(() => {});
      await anon?.ctx.close().catch(() => {});
      await withDb((db) => cleanupEjFixture(db, fx));
    });

    // ── 1 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
    test(`[EJ-E2E1] crea un propio con fotos recortadas en 4:5, ordena, pone epígrafe y borra ${v.tag}`, async () => {
      test.setTimeout(180_000);
      const { page } = staff!;
      await page.goto("/biblioteca");
      await page.getByRole("button", { name: "Nuevo ejercicio" }).first().click();
      const create = page.getByRole("dialog", { name: "Nuevo ejercicio" });
      await expect(create).toBeVisible();
      await create.getByLabel(/^Nombre/).fill(exName);
      await create.getByLabel("Video de YouTube").fill(YT);
      await expect(create.getByText("Video de YouTube listo.")).toBeVisible();
      await create.getByLabel("Peso", { exact: true }).fill("2,5");
      await create.getByRole("group", { name: "Descanso rápido" }).getByRole("button", { name: "60 s" }).click();
      await create.getByRole("button", { name: "Crear ejercicio" }).click();
      await expect(create.getByText(`«${exName}» ya está en tu biblioteca`)).toBeVisible();
      await create.getByRole("button", { name: "Agregar fotos" }).click();

      // `?editar=fotos` abre el editor solo y el parámetro se va de la URL (recargar no lo vuelve a abrir).
      await page.waitForURL(/\/biblioteca\/[^/?]+/);
      const editor = page.getByRole("dialog", { name: "Editar ejercicio" });
      await expect(editor).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.has("editar")).toBe(false);
      slug = decodeURIComponent(new URL(page.url()).pathname.split("/").pop() ?? "");
      const ex = await withDb((db) =>
        db.exercise.findFirstOrThrow({
          where: { tenantId: fx!.tenantId, slug },
          select: { id: true, defaultWeightGrams: true, defaultRestSeconds: true, videoUrl: true },
        })
      );
      exerciseId = ex.id;
      expect(ex).toMatchObject({ defaultWeightGrams: 2500, defaultRestSeconds: 60 });
      expect(ex.videoUrl).toContain("dQw4w9WgXcQ");

      // Tres sintéticas: A 4:5 grande (PNG), B apaisada (PNG, se recorta), C 4:5 (JPEG del canvas).
      const files = [
        { name: "paso-a.png", mimeType: "image/png", buffer: syntheticPng(1200, 1500, [230, 80, 60], [250, 220, 200]) },
        { name: "paso-b.png", mimeType: "image/png", buffer: syntheticPng(1600, 1000, [40, 160, 90], [210, 240, 220]) },
        { name: "paso-c.jpg", mimeType: "image/jpeg", buffer: await syntheticJpeg(page, 960, 1200, "#1f4fbe") },
      ];
      await editor.locator('input[type="file"]').setInputFiles(files);
      await expect(editor.locator("strong", { hasText: "3 fotos para subir" })).toBeVisible();
      for (const f of files) await expect(editor.getByRole("button", { name: new RegExp(`^Ajustar el recorte de «${f.name}»\\. Lista`) })).toBeVisible();

      // Recorte de la apaisada con el teclado: «+» acerca, flechas mueven, «0» vuelve al centro; queda acercada.
      await editor.getByRole("button", { name: /^Ajustar el recorte de «paso-b\.png»/ }).click();
      const crop = editor.getByRole("region", { name: "Ajustar el recorte de «paso-b.png»" });
      const frame = crop.getByRole("group", { name: "Recorte de «paso-b.png»" });
      const zoom = crop.getByRole("slider");
      const zoom0 = await zoom.getAttribute("aria-valuetext");
      await frame.focus();
      await page.keyboard.press("+");
      await expect(zoom).not.toHaveAttribute("aria-valuetext", zoom0 ?? "");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("0");
      await expect(zoom).toHaveAttribute("aria-valuetext", zoom0 ?? "");
      await page.keyboard.press("+");
      await page.keyboard.press("ArrowLeft");
      await crop.getByLabel("Epígrafe (opcional)").fill(CAPTION_B);

      // Subida: en serie (nunca 2 en vuelo) y el Drawer NO se cierra con la primera (W2-REV-1).
      const uploads = trackUploads(page);
      await editor.getByRole("button", { name: "Subir 3 fotos" }).click();
      await expect(editor.getByText("3 de 10", { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(editor.getByText(/fotos? para subir/)).toHaveCount(0);
      uploads.stop();
      expect(uploads.total(), "una action por foto").toBe(3);
      expect(uploads.max(), "la cola sube de a una").toBe(1);
      await expect(editor).toBeVisible();

      let rows = await imagesOf(exerciseId);
      expect(rows.map((r) => r.mime)).toEqual(["image/jpeg", "image/jpeg", "image/jpeg"]);
      for (const r of rows) {
        expect(Math.abs(r.width * 5 - r.height * 4), "4:5 (C-EJ2)").toBeLessThanOrEqual(5);
        expect(r.storageKey.startsWith(`tenants/${fx!.tenantId}/exercises/${exerciseId}/`)).toBe(true);
      }
      // A (1200×1500) sale a 1080×1350; C (960×1200) no se agranda; B (apaisada, acercada) < 1000 de alto.
      expect(rows[0]).toMatchObject({ width: 1080, height: 1350, caption: null });
      expect(rows[1].caption).toBe(CAPTION_B);
      expect(rows[1].height).toBeLessThan(1000);
      expect(rows[2]).toMatchObject({ width: 960, height: 1200, caption: null });
      const [idA, idB, idC] = rows.map((r) => r.id);

      // Bandeja con una foto sin subir (W2-REV-2): «Guardar cambios» avisa y cerrar pide confirmación.
      await editor
        .locator('input[type="file"]')
        .setInputFiles([{ name: "paso-d.png", mimeType: "image/png", buffer: syntheticPng(600, 750, [120, 60, 180], [235, 225, 250]) }]);
      await expect(editor.locator("strong", { hasText: "1 foto para subir" })).toBeVisible();
      await editor.getByRole("button", { name: "Guardar cambios" }).click();
      await expect(editor.getByText("Tenés 1 foto sin subir: tocá «Subir» en «Fotos» o descartala antes de guardar.")).toBeVisible();
      // La X del Drawer (y Esc / el fondo) pasan por el dirty-guard. OJO: «Cancelar» del pie llama a `onClose` directo y
      // descarta la bandeja sin preguntar (EJ-E2E-H3, para ZB).
      await editor.getByRole("button", { name: "Cerrar", exact: true }).first().click();
      const discard = page.getByRole("dialog", { name: "¿Descartar los cambios?" });
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Seguir editando" }).click();
      await expect(editor).toBeVisible();
      await editor.getByRole("button", { name: "Subir la foto" }).click();
      await expect(editor.getByText("4 de 10", { exact: true })).toBeVisible({ timeout: 30_000 });
      rows = await imagesOf(exerciseId);
      const idD = rows[3].id;
      expect(rows[3]).toMatchObject({ width: 600, height: 750 });

      // Orden 1: «Después» en la foto 1 → B, A, C, D.
      await editor.getByRole("button", { name: /^Foto 1: editar epígrafe, orden o borrar/ }).click();
      await editor.getByRole("button", { name: "Mover la foto 1 un lugar después" }).click();
      await expect.poll(async () => (await imagesOf(exerciseId)).map((r) => r.id)).toEqual([idB, idA, idC, idD]);
      await editor.getByRole("region", { name: /^Foto \d de 4$/ }).getByRole("button", { name: "Cerrar", exact: true }).click();

      // Orden 2: C al principio por el asa → C, B, A, D. En tablet con el mouse (arrastre de framer); en el celular,
      // con el teclado del asa («Inicio»): son los dos caminos del mismo control.
      const handle = editor.getByRole("button", { name: /^Mover la foto 3\. Arrastrá/ });
      if (v.tablet) {
        const from = (await handle.boundingBox())!;
        const to = (await editor.getByRole("button", { name: /^Foto 1: editar epígrafe/ }).boundingBox())!;
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        const steps = 14;
        for (let i = 1; i <= steps; i++) {
          await page.mouse.move(
            from.x + from.width / 2 + ((to.x + to.width * 0.3 - from.x - from.width / 2) * i) / steps,
            from.y + from.height / 2 + ((to.y + to.height / 2 - from.y - from.height / 2) * i) / steps
          );
          await page.waitForTimeout(25);
        }
        await page.mouse.up();
      } else {
        await handle.focus();
        await page.keyboard.press("Home");
      }
      await expect.poll(async () => (await imagesOf(exerciseId)).map((r) => r.id), { timeout: 15_000 }).toEqual([idC, idB, idA, idD]);

      // Epígrafe de la foto 1 (C).
      await editor.getByRole("button", { name: /^Foto 1: editar epígrafe, orden o borrar/ }).click();
      const p1 = editor.getByRole("region", { name: "Foto 1 de 4" });
      await p1.getByLabel("Epígrafe (opcional)").fill(CAPTION_C);
      await p1.getByRole("button", { name: "Guardar epígrafe" }).click();
      await expect.poll(async () => (await imagesOf(exerciseId))[0].caption).toBe(CAPTION_C);
      await p1.getByRole("button", { name: "Cerrar", exact: true }).click();

      // Borrar la 3 (A) con confirmación: sale de la base y del Storage (fake).
      const keyA = rows.find((r) => r.id === idA)!.storageKey;
      await editor.getByRole("button", { name: /^Foto 3: editar epígrafe, orden o borrar/ }).click();
      await editor.getByRole("region", { name: "Foto 3 de 4" }).getByRole("button", { name: "Borrar", exact: true }).click();
      const del = page.getByRole("dialog", { name: "¿Borrar esta foto?" });
      await expect(del).toBeVisible();
      await del.getByRole("button", { name: "Borrar", exact: true }).click();
      await expect(editor.getByText("3 de 10", { exact: true })).toBeVisible();
      await expect.poll(async () => (await imagesOf(exerciseId)).map((r) => r.id)).toEqual([idC, idB, idD]);
      const gone = await fetch(`${E2E_AUTH_URL}/storage/v1/object/exercise-media/${keyA}`);
      expect(((await gone.json()) as { statusCode?: string }).statusCode, "el objeto se borró del Storage").toBe("404");

      // «Paso a paso» (lo que el link muestra en «Cómo se hace») y guardar: el CAS del ejercicio.
      await editor.getByLabel("Paso a paso").fill(STEPS);
      await editor.getByRole("button", { name: "Guardar cambios" }).click();
      await expect(editor).toBeHidden({ timeout: 15_000 });

      // Recargar: orden y epígrafes persisten; galería arriba, video nocookie DEBAJO, chips.
      await page.reload();
      const final = await imagesOf(exerciseId);
      expect(final.map((r) => r.caption)).toEqual([CAPTION_C, CAPTION_B, null]);
      expect(final.map((r) => r.position)).toEqual([0, 1, 2]);
      const gallery = page.getByRole("region", { name: `Fotos de ${exName}` });
      await expect(gallery).toBeVisible();
      for (let i = 1; i <= 3; i++) await expect(gallery.getByRole("group", { name: `Paso ${i} de 3` })).toHaveCount(1);
      await expect(gallery.getByRole("img", { name: CAPTION_C }).first()).toBeAttached();
      await expect(gallery.getByRole("img", { name: `${exName}, paso 3` }).first()).toBeAttached();
      const video = page.locator('iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]').first();
      await expect(video).toBeAttached();
      const gBox = (await gallery.boundingBox())!;
      const vBox = (await video.boundingBox())!;
      expect(vBox.y, "el video va debajo de la galería (C-EJ11)").toBeGreaterThanOrEqual(gBox.y + gBox.height - 1);
      await expect(page.getByText("2,5 kg", { exact: true })).toBeVisible();
      await expect(page.getByText("Descanso 60 s", { exact: true })).toBeVisible();
      // CF6a EJP-U2-H2: el detalle cambió «Propio» por los chips de la tarjeta (C-EJP13): el creador ve «Mío» y, como el
      // alta arranca en «Todo el consultorio» (D-CF6-A17), sin «Solo yo».
      await expect(page.getByText("Mío", { exact: true })).toBeVisible();
      await expect(page.getByText("Solo yo", { exact: true })).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    });

    // ── 2 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
    test(`[EJ-E2E2] lo comparte con peso y descanso, copia el link y lo manda por WhatsApp ${v.tag}`, async () => {
      test.skip(!exerciseId, "depende de [EJ-E2E1]");
      const { page, ctx } = staff!;
      await page.goto(`/pacientes/${fx!.patient.id}`);
      // En Kine el perfil abre en «Historia clínica»; los compartidos viven en «Resumen».
      await page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: "Resumen" }).click();
      const panel = page.getByRole("region", { name: "Ejercicios compartidos" });
      await panel.getByRole("button", { name: "Compartir ejercicio" }).click();
      // Al compartir, el mismo cajón pasa a «Editar indicación · <ejercicio>» (sigue abierto en «Compartir»).
      const drawer = page.getByRole("dialog", { name: /^(Compartir ejercicio|Editar indicación · )/ });
      await expect(drawer).toBeVisible();
      await drawer.getByLabel("Buscar en tu biblioteca").fill(exName);
      await drawer.getByRole("listbox", { name: "Ejercicios" }).getByRole("option", { name: new RegExp(exName) }).click();

      // Precarga del ejercicio (C-EJ5) y cambio a 5 kg / 90 s.
      await expect(drawer.getByTestId("exercise-share-defaults")).toHaveText("Precargado del ejercicio: 2,5 kg · Descanso 60 s.");
      await expect(drawer.getByLabel("Peso (kg)")).toHaveValue("2,5");
      await expect(drawer.getByLabel("Descanso (segundos)")).toHaveValue("60");
      await drawer.getByLabel("Peso (kg)").fill("5");
      await drawer.getByLabel("Descanso (segundos)").fill("90");
      await expect(drawer.getByText("= 1 min 30 s")).toBeVisible();
      await drawer.getByRole("button", { name: "Compartir ejercicio" }).click();

      // El cajón queda en «Compartir» con el banner (no se cierra).
      await expect(drawer.getByText("Listo: ya aparece en su portal. Si querés, mandáselo también por WhatsApp o con un link.")).toBeVisible();
      const ways = drawer.getByRole("group", { name: "Compartir", exact: true });
      await expect(ways).toBeVisible();
      const share = await withDb((db) =>
        db.patientExerciseShare.findFirstOrThrow({ where: { tenantId: fx!.tenantId, exerciseId, revokedAt: null }, select: { id: true } })
      );
      shareId = share.id;
      expect(await shareOf(shareId)).toMatchObject({ weightGrams: 5000, restSeconds: 90, publicCode: null });

      // «Copiar link»: crea el link y lo deja en el portapapeles.
      await ways.getByRole("button", { name: "Copiar link" }).click();
      await expect(page.getByText("Link copiado").first()).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const m = copied.match(/^(https?:\/\/[^/]+)\/e\/([1-9A-HJ-NP-Za-km-z]{12})$/);
      expect(m, `link copiado: ${copied.replace(/\/e\/.*/, "/e/…")}`).not.toBeNull();
      expect(m![1]).toBe(E2E_BASE_URL);
      code = m![2];
      expect((await shareOf(shareId)).publicCode).toBe(code);

      // «Enviar por WhatsApp»: la pestaña nueva termina en wa.me con el celular y el texto armado (C-EJ9).
      const popupP = ctx.waitForEvent("page");
      await ways.getByRole("button", { name: "Enviar por WhatsApp" }).click();
      const popup = await popupP;
      await expect.poll(() => popup.url(), { timeout: 10_000 }).toMatch(/^https:\/\/wa\.me\//);
      const wa = new URL(popup.url());
      expect(wa.pathname).toBe("/5491155550199");
      expect(wa.searchParams.get("text")).toBe(
        `Hola Valeria, te comparto el ejercicio «${exName}» de ${fx!.clinicName}: ${E2E_BASE_URL}/e/${code}`
      );
      await popup.close();
      await expect(drawer.getByText("El paciente no tiene un celular válido cargado")).toHaveCount(0);

      // Cerrar: la fila dice «Link activo» y ofrece «Enviar».
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      const row = panel.getByTestId("exercise-share-row").filter({ hasText: exName });
      await expect(row.getByText("Link activo")).toBeVisible();
      await expect(row.getByRole("button", { name: `Enviar «${exName}» al paciente` })).toBeVisible();
      await expect(row).toContainText("5 kg");
    });

    // ── 3 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
    test(`[EJ-E2E3] link anónimo /e/<code>: galería, dosis, headers, OG y 404 sin oráculo ${v.tag}`, async () => {
      test.skip(!code, "depende de [EJ-E2E2]");
      const { page, ctx } = anon!;
      const before = await shareOf(shareId);

      // Headers del documento (C-EJ6).
      const doc = await fetchLink(ctx, code);
      expect(doc.status).toBe(200);
      expect(doc.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(doc.headers["cache-control"]).toMatch(/private/);
      expect(doc.headers["cache-control"]).toMatch(/no-store/);
      expect(metaContent(doc.html, "name", "robots")).toBe("noindex, nofollow");
      expect(unescapeAttr(metaContent(doc.html, "property", "og:title") ?? "")).toBe(`${exName} · ${fx!.clinicName}`);
      expect(titleOf(doc.html)).toBe(`${exName} · ${fx!.clinicName}`);
      const ogUrl = unescapeAttr(metaContent(doc.html, "property", "og:image") ?? "");
      expect(ogUrl.startsWith(`${E2E_BASE_URL}/e/${code}/`), `og:image absoluta con la base del deploy: ${ogUrl.replace(code, "<code>")}`).toBe(true);
      expect(ogUrl).not.toContain("localhost:3000");
      const ogPath = new URL(ogUrl).pathname + new URL(ogUrl).search;
      ogPathFor = (c) => ogPath.replace(code, c);
      // Sin PHI en lo que lee la vista previa (C-EJ7): ni el nombre de la paciente ni ids.
      for (const leak of [fx!.patient.firstName, fx!.patient.lastName, fx!.patient.id, fx!.tenantId, shareId, exerciseId]) {
        expect(doc.html.includes(leak), `el HTML del link no trae «${leak.slice(0, 4)}…»`).toBe(false);
      }

      // Imagen OG 1200×630, `private, no-store`, ≤ 300 kB (EJ-UL-H1). DEC-PUB (C-EJ8 enmendado): el PNG compuesto
      // (foto + nombres + paleta) si entra en la red de 280 kB; si no, la miniatura JPEG que guardó DEC-OGU al subir
      // (con estas fotos sintéticas sale la JPEG: DEC-ZG midió el PNG compuesto por encima de la red).
      const og = await fetchOg(ctx, ogPath);
      expect(og.status).toBe(200);
      expect(["image/png", "image/jpeg"]).toContain(og.headers["content-type"]);
      // Exacto (DEC-ZG-1): el default `public, immutable` de `ImageResponse` no puede quedar pegado delante.
      expect(og.headers["cache-control"]).toBe("private, no-store");
      expect(og.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(ogImageSize(og.body, og.headers["content-type"])).toEqual({ width: 1200, height: 630 });
      const ogMeasure = `OG /e/<code> ${og.headers["content-type"]} ${(og.body.length / 1024).toFixed(1)} kB ${v.tag}`;
      test.info().annotations.push({ type: "ej-medida", description: ogMeasure });
      console.log(`[ej-medida] ${ogMeasure}`);
      expect(og.body.length, "OG ≤ 300 kB (EJ-UL-H1)").toBeLessThanOrEqual(300 * 1024);

      // 404 idéntico (sin oráculo): un código inventado con formato válido y uno mal formado.
      const fake = await fetchLink(ctx, fakeLinkCode());
      const bad = await fetchLink(ctx, "abc");
      for (const r of [fake, bad]) {
        expect(r.status).toBe(404);
        expect(r.headers["x-robots-tag"]).toBe("noindex, nofollow");
        expect(r.html).toContain("Este ejercicio ya no está disponible");
        expect(r.html.includes(fx!.clinicName)).toBe(false);
        expect(r.html.includes(exName)).toBe(false);
      }
      expect(normalizedMain(bad.html)).toBe(normalizedMain(fake.html));
      expect(titleOf(bad.html)).toBe(titleOf(fake.html));
      const ogFake = await fetchOg(ctx, ogPathFor(fakeLinkCode()));
      const ogBad = await fetchOg(ctx, ogPathFor("abc"));
      expect(ogFake.status).toBe(200);
      expect(ogFake.headers["cache-control"], "la genérica (ImageResponse) tampoco lleva el default público").toBe("private, no-store");
      expect(sha256(ogBad.body), "OG genérica idéntica").toBe(sha256(ogFake.body));
      expect(sha256(ogFake.body)).not.toBe(sha256(og.body));
      ref404 = { main: normalizedMain(fake.html), title: titleOf(fake.html), og: sha256(ogFake.body) };

      // La página en el navegador: sin framer en ningún script (C-EJ10).
      const scripts: Promise<string>[] = [];
      page.on("response", (r) => {
        if (r.request().resourceType() === "script" && r.url().startsWith(E2E_BASE_URL)) scripts.push(r.text().catch(() => ""));
      });
      await page.goto(`/e/${code}`);
      await expect(page.getByText(fx!.clinicName).first()).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: exName })).toBeVisible();
      const gallery = page.getByRole("region", { name: `Fotos de ${exName}` });
      await expect(gallery).toBeVisible();
      await expect(gallery.getByRole("group", { name: /^Paso \d de 3$/ })).toHaveCount(3);
      await expect(gallery.getByRole("img", { name: CAPTION_C }).first()).toBeAttached();
      const video = page.locator('iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]');
      await expect(video).toBeAttached();
      expect((await video.boundingBox())!.y).toBeGreaterThanOrEqual((await gallery.boundingBox())!.y + (await gallery.boundingBox())!.height - 1);
      await expect(page.locator('[data-dose="weight"]')).toContainText("5 kg");
      await expect(page.locator('[data-dose="rest"]')).toContainText("1 min 30 s");
      await expect(page.getByRole("heading", { name: "Cómo se hace" })).toBeVisible();
      await expectNoHorizontalScroll(page);

      // Galería: avanzar de paso (flechas con mouse en tablet; en el celular, el swipe = scroll del track con snap).
      const live = gallery.locator('p[aria-live="polite"]');
      if (v.tablet) {
        await gallery.hover();
        const next = gallery.getByRole("button", { name: "Paso siguiente" }).first();
        const prev = gallery.getByRole("button", { name: "Paso anterior" }).first();
        await expect(next).toBeVisible();
        // DEC-GAL-D1 (ZF2-H2): en la 1.ª foto «anterior» se ve apagada (`aria-disabled`, fuera del Tab), no oculta.
        await expect(prev).toBeVisible();
        await expect(prev).toHaveAttribute("aria-disabled", "true");
        await expect(prev).toHaveAttribute("tabindex", "-1");
        await expect(next).toHaveAttribute("aria-disabled", "false");
        await next.click();
        await expect(prev).toHaveAttribute("aria-disabled", "false");
      } else {
        await gallery.getByRole("group", { name: "Pasos", exact: true }).evaluate((el) => el.scrollBy({ left: el.clientWidth * 0.8 }));
      }
      await expect(live).toHaveText("Paso 2 de 3");
      // Teclado en el track (C-EJ11).
      await gallery.getByRole("group", { name: "Pasos", exact: true }).focus();
      await page.keyboard.press("End");
      await expect(live).toHaveText("Paso 3 de 3");
      // DEC-GAL-D1: en la última foto «siguiente» queda apagada y el click no hace nada (antes se veía y no andaba).
      if (v.tablet) {
        const next = gallery.getByRole("button", { name: "Paso siguiente" }).first();
        await expect(next).toHaveAttribute("aria-disabled", "true");
        await next.click({ force: true });
        await expect(live).toHaveText("Paso 3 de 3");
      }

      // Lightbox nativo: abre con la foto y Esc lo cierra.
      await gallery.getByRole("group", { name: "Paso 1 de 3" }).getByRole("link").click();
      const lb = page.locator("dialog[open]");
      await expect(lb).toBeVisible();
      await expect(lb).toHaveAttribute("aria-label", exName);
      if (v.tablet) {
        // DEC-GAL-D1 en el lightbox (ZF2-H2): abierto en la 1.ª foto, «anterior» apagada y su click no cierra el dialog.
        const lbPrev = lb.getByRole("button", { name: "Paso anterior" });
        await expect(lbPrev).toHaveAttribute("aria-disabled", "true");
        await lbPrev.click({ force: true });
        await expect(lb).toBeVisible();
        await expect(lb.getByRole("button", { name: "Paso siguiente" })).toHaveAttribute("aria-disabled", "false");
      }
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog[open]")).toHaveCount(0);

      const bodies = await Promise.all(scripts);
      expect(bodies.length).toBeGreaterThan(0);
      const framer = /framerAppearId|data-framer-appear-id|MotionConfigContext|motionValue/;
      expect(bodies.filter((b) => framer.test(b)).length, "ningún script de /e/ trae framer-motion").toBe(0);

      // El GET nunca escribe (C-EJ6): el compartido quedó igual después de página, OG y 404.
      const after = await shareOf(shareId);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(after.publicCode).toBe(code);
    });

    test(`[EJ-E2E3] imprimir /e/<code>: todas las fotos visibles y cargadas ${v.tag}`, async () => {
      test.skip(!code, "depende de [EJ-E2E2]");
      const { page } = anon!;
      await page.goto(`/e/${code}`);
      await page.emulateMedia({ media: "print" });
      const gallery = page.getByRole("region", { name: `Fotos de ${exName}` });
      // OJO: con el Storage fake todas las fotos tienen la MISMA URL (EJ-E2E-H1), así que la primera que carga deja a las
      // demás en caché: este assert no detecta W2-REV-7 (`loading="lazy"` en las laterales al imprimir). Queda para ZB
      // con Storage real (QA manual).
      await expectAllGalleryImagesLoaded(gallery);
      await page.emulateMedia({ media: "screen" });
    });

    test(`[EJ-E2E3] imprimir /e/<code>: sin flechas ni puntos en el papel ${v.tag}`, async () => {
      test.skip(!code, "depende de [EJ-E2E2]");
      // EJ-E2E-1 (arreglado por ZF2): con mouse (hover + puntero fino, la compu desde la que se imprime) las flechas
      // salían en la hoja porque `.arrow:not([hidden])` (0,2,0) le ganaba al `.arrow` (0,1,0) de `@media print`.
      const { page } = anon!;
      await page.goto(`/e/${code}`);
      await page.emulateMedia({ media: "print" });
      const gallery = page.getByRole("region", { name: `Fotos de ${exName}` });
      const slides = gallery.getByRole("group", { name: /^Paso \d de 3$/ });
      await expect(slides).toHaveCount(3);
      // ZB-1: en papel ninguna foto queda lavada ni achicada (la `animation-timeline: view(inline)` se apaga en print).
      for (const slide of await slides.all()) {
        const st = await slide.evaluate((el) => ({ opacity: getComputedStyle(el).opacity, scale: getComputedStyle(el).scale }));
        expect(st.opacity).toBe("1");
        expect(["none", "1"]).toContain(st.scale);
      }
      await expect(gallery.getByRole("button", { name: "Paso siguiente" })).toBeHidden();
      await expect(gallery.getByRole("button", { name: "Paso anterior" })).toBeHidden();
      // `includeHidden`: en papel los puntos están en `display: none` y `getByRole` solo no los encontraría (el assert
      // de abajo daría verde sin mirar nada). Son ANCLAS `#<slide>` (`gallery-dots.tsx`: andan sin JS), no botones.
      const dots = gallery.getByRole("link", { name: /^Ver paso \d$/, includeHidden: true });
      await expect(dots).toHaveCount(3);
      for (const dot of await dots.all()) await expect(dot).toBeHidden();
      await page.emulateMedia({ media: "screen" });
    });

    test(`[EJ-E2E3] ZA-7: /e/<code>?imprimir=1 imprime sola y saca el parámetro de la URL ${v.tag}`, async () => {
      test.skip(!code, "depende de [EJ-E2E2]");
      const { page } = anon!;
      // «Imprimir» del cajón abre esta URL con `noopener` (no puede llamar a `print()` en otra pestaña): la página imprime
      // sola. Se cuenta en vez de abrir el diálogo real (headless lo ignora y no habría nada que afirmar).
      await page.addInitScript(() => {
        const w = window as unknown as { __ejPrinted: number };
        w.__ejPrinted = 0;
        window.print = () => void w.__ejPrinted++;
      });
      await page.goto(`/e/${code}?imprimir=1`);
      await expect.poll(() => page.evaluate(() => (window as unknown as { __ejPrinted: number }).__ejPrinted), { timeout: 10_000 }).toBe(1);
      await expect(page).toHaveURL(new RegExp(`/e/${code}$`));
      // Recargar ya no vuelve a abrir el diálogo (el parámetro se fue).
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => (window as unknown as { __ejPrinted: number }).__ejPrinted)).toBe(0);
    });

    // ── 4 ──────────────────────────────────────────────────────────────────────────────────────────────────────────
    test(`[EJ-E2E4] portal con galería; regenerar, desactivar y quitar apagan el link ${v.tag}`, async ({ browser }) => {
      test.skip(!code || !ref404, "depende de [EJ-E2E2] y [EJ-E2E3]");
      test.setTimeout(150_000);
      const portal = await portalContext(browser, { ...v.vp, touch: !v.tablet });
      await serveSignedImages(portal.ctx);
      try {
        const pp = portal.page;
        await signInWithPassword(pp, fx!.portalUser, `/portal/c/${fx!.slug}/ejercicios`);
        if (!new URL(pp.url()).pathname.endsWith("/ejercicios")) await pp.goto(`/portal/c/${fx!.slug}/ejercicios`);
        const link = pp.getByRole("link", { name: new RegExp(exName) });
        await expect(link).toBeVisible();
        await expect(link.locator('[data-media="gallery"] img')).toHaveCount(1);
        await expect(link.getByText("3 fotos", { exact: true }).first()).toBeAttached();
        await expectNoHorizontalScroll(pp);
        await link.click();
        await pp.waitForURL(/\/ejercicios\/[^/]+$/);
        const gallery = pp.getByRole("region", { name: `Fotos de ${exName}` });
        await expect(gallery).toBeVisible();
        await expect(gallery.getByRole("group", { name: /^Paso \d de 3$/ })).toHaveCount(3);
        const h1 = pp.getByRole("heading", { level: 1, name: exName });
        await expect(h1).toBeVisible();
        await expect(pp.getByText("5 kg", { exact: true }).first()).toBeVisible();
        await expect(pp.getByText(/Descanso 1 min 30 s/).first()).toBeVisible();
        const video = pp.locator('iframe[src*="youtube-nocookie.com/embed/dQw4w9WgXcQ"]');
        await expect(video).toBeAttached();
        // Orden del detalle: galería → título → video (C-EJ11, EJ-UP).
        const gy = (await gallery.boundingBox())!.y;
        const hy = (await h1.boundingBox())!.y;
        const vy = (await video.boundingBox())!.y;
        expect(gy).toBeLessThan(hy);
        expect(hy).toBeLessThan(vy);
        await expect(pp.getByText("Cómo se hace").first()).toBeVisible();
        await expectNoHorizontalScroll(pp);

        // Staff: «Regenerar link» → el viejo muere en el acto, el nuevo anda.
        const { page } = staff!;
        const { ctx: actx } = anon!;
        await page.goto(`/pacientes/${fx!.patient.id}`);
        await page.getByRole("navigation", { name: "Secciones del perfil del paciente" }).getByRole("button", { name: "Resumen" }).click();
        const panel = page.getByRole("region", { name: "Ejercicios compartidos" });
        await panel.getByRole("button", { name: `Enviar «${exName}» al paciente` }).click();
        const drawer = page.getByRole("dialog", { name: new RegExp(`Editar indicación · ${exName}`) });
        await expect(drawer).toBeVisible();
        const ways = drawer.getByRole("group", { name: "Compartir", exact: true });
        await ways.getByRole("button", { name: "Regenerar link" }).click();
        const rot = page.getByRole("dialog", { name: "Regenerar el link" });
        await rot.getByRole("button", { name: "Regenerar", exact: true }).click();
        await expect(page.getByText("Link nuevo listo").first()).toBeVisible();
        const code2 = (await shareOf(shareId)).publicCode;
        expect(code2).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/);
        expect(code2).not.toBe(code);
        const old = await fetchLink(actx, code);
        expect(old.status).toBe(404);
        expect(normalizedMain(old.html)).toBe(ref404!.main);
        expect(titleOf(old.html)).toBe(ref404!.title);
        expect((await fetchLink(actx, code2!)).status).toBe(200);

        // «Desactivar link» → NULL y el código deja de abrir.
        await ways.getByRole("button", { name: "Desactivar link" }).click();
        const dis = page.getByRole("dialog", { name: "Desactivar el link" });
        await dis.getByRole("button", { name: "Desactivar", exact: true }).click();
        await expect(page.getByText("Link desactivado").first()).toBeVisible();
        expect((await shareOf(shareId)).publicCode).toBeNull();
        expect((await fetchLink(actx, code2!)).status).toBe(404);

        // Un link vivo otra vez, para probar que «Quitar» lo apaga.
        await ways.getByRole("button", { name: "Copiar link" }).click();
        await expect(page.getByText("Link copiado").first()).toBeVisible();
        const code3 = (await shareOf(shareId)).publicCode!;
        expect(code3).toMatch(/^[1-9A-HJ-NP-Za-km-z]{12}$/);
        expect((await fetchLink(actx, code3)).status).toBe(200);
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();

        // «Quitar»: el confirm avisa del link; revocar lo limpia en el mismo UPDATE (C-EJ6).
        const row = panel.getByTestId("exercise-share-row").filter({ hasText: exName });
        await row.getByRole("button", { name: "Quitar", exact: true }).click();
        const q = page.getByRole("dialog", { name: "Quitar el ejercicio" });
        await expect(q).toContainText("el link que compartiste deja de abrirse");
        await q.getByRole("button", { name: "Quitar", exact: true }).click();
        await expect(page.getByText("El link también quedó desactivado.").first()).toBeVisible();
        const revoked = await shareOf(shareId);
        expect(revoked.revokedAt).not.toBeNull();
        expect(revoked.publicCode).toBeNull();
        expect(revoked.publicCodeIssuedAt).toBeNull();

        // El link revocado da el MISMO 404 (HTML, título y OG) que un código que nunca existió.
        const dead = await fetchLink(actx, code3);
        expect(dead.status).toBe(404);
        expect(normalizedMain(dead.html)).toBe(ref404!.main);
        expect(titleOf(dead.html)).toBe(ref404!.title);
        expect(sha256((await fetchOg(actx, ogPathFor(code3))).body)).toBe(ref404!.og);

        // Y el portal ya no lo lista.
        await pp.goto(`/portal/c/${fx!.slug}/ejercicios`);
        await expect(pp.getByRole("link", { name: new RegExp(exName) })).toHaveCount(0);
      } finally {
        await portal.ctx.close();
      }
    });
  });
}

/**
 * [CF6-EJP-E2E1..4] CF6a · EJP (W4) · ejercicios por profesional: «Solo yo» / «Todo el consultorio» (ADR-053, anexo A
 * §A.4/§A.8 de `wip-20/cf6-design-a.md`, C-EJP2/C-EJP3/C-EJP8/C-EJP13/C-EJP14), de punta a punta con tres personas reales
 * del GoTrue falso en un consultorio PROPIO (`support/cf6.ts`): la Titular (ve todo), la Profesional A (autora) y el
 * Profesional B (colega, con «Configuración» para poder editar la plantilla de A; no es Titular ni Co-titular, así que
 * NO ve lo ajeno). QA «cómo intentar romperlo» del anexo A, ítems 1, 2, 5 y 7 (en lo que es UI):
 *   1. A crea uno «Solo yo» por el alta (el radio arranca en «Todo el consultorio», D-CF6-A17): B no lo encuentra en la
 *      biblioteca, ni con «Del consultorio», ni por la URL del detalle (el 404 es el mismo que el de un slug inventado);
 *      la Titular lo ve con «Del consultorio» + «Privado de A», y en el detalle lee `notAuthor` sin «Editar».
 *   2. (`@390`) A crea uno «Todo el consultorio»: B lo ve «Del consultorio» (sin «Privado») y en el detalle lee
 *      `notAuthor` sin «Editar».
 *   3. Plantilla de A con un «Solo yo» suyo: B la abre, ve «Ejercicio privado · Privado de A» (el nombre real no llega
 *      al DOM), la renombra y guarda: la plantilla conserva el privado (C-EJP8) y al reabrir sigue «Privado de A».
 *   4. (W3-REV-1 / ítem 7) el autor de un «Solo yo» ya no está (membresía archivada): la Titular abre el editor, ve
 *      «Solo yo» deshabilitado con el hint bloqueado, lo pasa a «Todo el consultorio» y B lo ve «Del consultorio» con
 *      `clinicOwned`.
 * Las precondiciones de 3 y 4 (ejercicio sembrado, plantilla, membresía archivada) van por la base local; lo que se prueba
 * va por la UI y se afirma también en la fila (anti-false-green).
 */
test.describe("[CF6-EJP-E2E] «Solo yo» / «Todo el consultorio» con Titular, autora y colega", () => {
  let fx: EjpTenant | null = null;
  const tag = `${Date.now() % 100000}`;

  test.beforeAll(async () => {
    fx = await withCf6Db((db) => createEjpTenant(db, tag));
  });
  test.afterAll(async () => {
    await withCf6Db((db) => deleteEjpTenant(db, fx));
  });

  /** Tarjeta de la grilla de /biblioteca con ese nombre (`data-testid="exercise-card"`). */
  const cardOf = (page: Page, name: string) => page.getByTestId("exercise-card").filter({ hasText: name });

  test("[CF6-EJP-E2E1] A crea uno «Solo yo»: B no lo ve ni por la URL; la Titular lo ve «Privado de A» y sin «Editar»", async ({ browser }) => {
    test.setTimeout(180_000);
    const f = fx!;
    const name = `Plancha privada ${tag}`;

    // ── A: alta con «¿Quién lo ve?» → «Solo yo» (en el alta no se confirma, EJP-U1-D2) ──
    const a = await cf6Page(browser, f.authorA);
    let slug = "";
    try {
      await a.page.goto("/biblioteca");
      await a.page.getByRole("button", { name: "Nuevo ejercicio" }).first().click();
      const create = a.page.getByRole("dialog", { name: "Nuevo ejercicio" });
      await expect(create).toBeVisible();
      await create.getByLabel(/^Nombre/).fill(name);
      const who = create.getByRole("group", { name: "¿Quién lo ve?" });
      // Anclados: el hint de cada radio entra en su nombre accesible ([CZ-ZG1]).
      await expect(who.getByRole("radio", { name: /^Todo el consultorio/ })).toBeChecked();
      await who.getByRole("radio", { name: /^Solo yo/ }).check();
      await create.getByRole("button", { name: "Crear ejercicio" }).click();
      await expect(create.getByText(`«${name}» ya está en tu biblioteca`)).toBeVisible();
      const row = await withCf6Db((db) =>
        db.exercise.findFirstOrThrow({ where: { tenantId: f.tenantId, name }, select: { slug: true, audience: true, createdById: true } })
      );
      expect(row).toMatchObject({ audience: "AUTHOR", createdById: f.authorA.id });
      slug = row.slug;
      await create.getByRole("button", { name: "Listo", exact: true }).click();
      await expect(create).toBeHidden();

      // A lo ve como «Mío» + «Solo yo», también en «Mis ejercicios» (`?mine=1`, D-CF6-A19).
      await a.page.goto(`/biblioteca?mine=1&q=${encodeURIComponent(name)}`);
      const mine = cardOf(a.page, name);
      await expect(mine).toHaveCount(1);
      await expect(mine.getByText("Mío", { exact: true })).toBeVisible();
      await expect(mine.getByText("Solo yo", { exact: true })).toBeVisible();
    } finally {
      await a.ctx.close();
    }

    // ── B: ni en la lista, ni en «Del consultorio», ni por la URL (sin oráculo: igual a un slug inventado) ──
    const b = await cf6Page(browser, f.colleagueB);
    try {
      for (const path of [`/biblioteca?q=${encodeURIComponent(name)}`, `/biblioteca?priv=1`, `/biblioteca?priv=1&q=${encodeURIComponent(name)}`]) {
        await b.page.goto(path);
        await expect(b.page.getByRole("button", { name: "Nuevo ejercicio" }).first()).toBeVisible();
        await expect(cardOf(b.page, name), path).toHaveCount(0);
        // Con `?q=` el nombre vuelve en el buscador y en la URL (lo tipeó B): ahí se mira el SLUG, que solo sale de la
        // fila. Sin `?q=`, ni el nombre.
        const html = await b.page.content();
        expect(html, `${path}: ningún byte del slug del privado`).not.toContain(slug);
        if (!path.includes("q=")) expect(html, `${path}: ningún byte del nombre del privado`).not.toContain(name);
      }
      // Por la URL: sin oráculo (lo MISMO que un slug inventado) y sin un byte del privado. Que eso sea el 404 del
      // workspace y no el error boundary es `[CF6-EJP-E2E1b]` (EJP-E2E-H1, arreglado en ZF2).
      const h1Of = async () => (await b.page.getByRole("heading", { level: 1 }).first().textContent({ timeout: 15_000 }))?.trim();
      await b.page.goto(`/biblioteca/cf6-e2e-no-existe-${tag}`);
      const invented = await h1Of();
      await b.page.goto(`/biblioteca/${encodeURIComponent(slug)}`);
      expect(await h1Of(), "slug del privado ajeno = slug inventado (sin oráculo)").toBe(invented);
      expect(await b.page.content(), "el detalle por URL no filtra el nombre").not.toContain(name);
      await expect(b.page.getByRole("button", { name: /^Editar (ejercicio|maniobra)$/ })).toHaveCount(0);
    } finally {
      await b.ctx.close();
    }

    // ── La Titular: lo ve («Del consultorio» + «Privado de A»), lee `notAuthor` y no tiene «Editar» ──
    const t = await cf6Page(browser, f.titular);
    try {
      await t.page.goto(`/biblioteca?q=${encodeURIComponent(name)}`);
      const card = cardOf(t.page, name);
      await expect(card).toHaveCount(1);
      await expect(card.getByText("Del consultorio", { exact: true })).toBeVisible();
      await expect(card.getByText(`Privado de ${EJP_NAMES.authorA}`, { exact: true })).toBeVisible();
      await t.page.goto(`/biblioteca/${encodeURIComponent(slug)}`);
      await expect(t.page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(t.page.getByText(`Privado de ${EJP_NAMES.authorA}`, { exact: true })).toBeVisible();
      await expect(t.page.getByTestId("exercise-readonly-reason")).toHaveText(EXERCISE_AUDIENCE_COPY.notAuthor);
      await expect(t.page.getByRole("button", { name: /^Editar (ejercicio|maniobra)$/ })).toHaveCount(0);
      await expect(t.page.getByRole("button", { name: "Agregar fotos" })).toHaveCount(0);
    } finally {
      await t.ctx.close();
    }
  });

  /**
   * EJP-E2E-H1 (`wip-20/cf6a-hallazgos.md`, handoff «EJP-E2E → ZF2»): `notFound()` en `/biblioteca/[slug]` (slug que no
   * existe, o «Solo yo» ajeno: `getExercise` → null) NO muestra el 404 del workspace (`app/(app)/not-found.tsx`, «No
   * encontramos lo que buscás») sino el error boundary «Algo salió mal»: el AppRouter de Next tira React #310 («Rendered
   * more hooks than during the previous render») en `useMemo` del cliente. Pasa con cualquier viewer y con un slug
   * inventado, así que NO es una filtración (E2E1 afirma que privado e inventado se ven igual y sin bytes del privado).
   * Este caso afirma lo CORRECTO. ZF2 de CF6a lo dio vuelta: la página ya no tira `notFound()` (el error llegaba en el
   * stream, dentro del Suspense de `biblioteca/loading.tsx`) y renderiza `WorkspaceNotFound`, el mismo componente de
   * `app/(app)/not-found.tsx` (ver el porqué en `app/(app)/biblioteca/[slug]/page.tsx`; render test `[CF6-ZF2-1]`).
   */
  test("[CF6-EJP-E2E1b] EJP-E2E-H1: el detalle de un slug que no existe (o de un «Solo yo» ajeno) muestra el 404 del workspace", async ({ browser }) => {
    const f = fx!;
    const priv = await withCf6Db((db) =>
      seedOwnExercise(db, f, { name: `Privado para el 404 ${tag}`, createdById: f.authorA.id, audience: "AUTHOR" })
    );
    const b = await cf6Page(browser, f.colleagueB);
    try {
      for (const path of [`/biblioteca/cf6-e2e-no-existe-${tag}`, `/biblioteca/${encodeURIComponent(priv.slug)}`]) {
        await b.page.goto(path);
        await expect(b.page.getByRole("heading", { level: 1, name: "No encontramos lo que buscás" }), path).toBeVisible();
        await expect(b.page.getByRole("heading", { level: 1, name: "Algo salió mal" }), path).toHaveCount(0);
      }
    } finally {
      await b.ctx.close();
    }
  });

  test("[CF6-EJP-E2E2] A crea uno «Todo el consultorio»: B lo ve «Del consultorio», sin «Editar» y con el motivo @390", async ({ browser }) => {
    test.setTimeout(150_000);
    const f = fx!;
    const vp = { width: 390, height: 844 };
    const name = `Sentadilla compartida ${tag}`;
    let slug = "";

    const a = await cf6Page(browser, f.authorA, vp);
    try {
      await a.page.goto("/biblioteca");
      await a.page.getByRole("button", { name: "Nuevo ejercicio" }).first().click();
      const create = a.page.getByRole("dialog", { name: "Nuevo ejercicio" });
      await expect(create).toBeVisible();
      await create.getByLabel(/^Nombre/).fill(name);
      // Default del alta (D-CF6-A17): sin tocar el radio queda para todo el consultorio.
      await expect(create.getByRole("group", { name: "¿Quién lo ve?" }).getByRole("radio", { name: /^Todo el consultorio/ })).toBeChecked();
      await create.getByRole("button", { name: "Crear ejercicio" }).click();
      await expect(create.getByText(`«${name}» ya está en tu biblioteca`)).toBeVisible();
      const row = await withCf6Db((db) =>
        db.exercise.findFirstOrThrow({ where: { tenantId: f.tenantId, name }, select: { slug: true, audience: true, createdById: true } })
      );
      expect(row).toMatchObject({ audience: "TENANT", createdById: f.authorA.id });
      slug = row.slug;
    } finally {
      await a.ctx.close();
    }

    const b = await cf6Page(browser, f.colleagueB, vp);
    try {
      await b.page.goto(`/biblioteca?q=${encodeURIComponent(name)}`);
      const card = cardOf(b.page, name);
      await expect(card).toHaveCount(1);
      await expect(card.getByText("Del consultorio", { exact: true })).toBeVisible();
      await expect(card.getByText(/^Privado de /)).toHaveCount(0);
      await expect(card.getByText("Mío", { exact: true })).toHaveCount(0);
      await expectNoHorizontalScroll(b.page);
      // Tocar la tarjeta abre la vista rápida (no navega): el detalle se abre por su URL.
      await b.page.goto(`/biblioteca/${encodeURIComponent(slug)}`);
      await expect(b.page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(b.page.getByTestId("exercise-readonly-reason")).toHaveText(EXERCISE_AUDIENCE_COPY.notAuthor);
      await expect(b.page.getByRole("button", { name: /^Editar (ejercicio|maniobra)$/ })).toHaveCount(0);
      await expect(b.page.getByRole("button", { name: "Agregar fotos" })).toHaveCount(0);
      await expectNoHorizontalScroll(b.page);
    } finally {
      await b.ctx.close();
    }
  });

  test("[CF6-EJP-E2E3] B edita y guarda la plantilla de A con un «Solo yo» de A: el privado se conserva y sigue «Privado de A»", async ({ browser }) => {
    test.setTimeout(150_000);
    const f = fx!;
    const privName = `Puente privado de Ana ${tag}`;
    const pubName = `Estocada para todos ${tag}`;
    const { priv, pub, templateId } = await withCf6Db(async (db) => {
      const priv = await seedOwnExercise(db, f, { name: privName, createdById: f.authorA.id, audience: "AUTHOR" });
      const pub = await seedOwnExercise(db, f, { name: pubName, createdById: f.authorA.id, audience: "TENANT" });
      const templateId = await seedTemplate(db, f, {
        name: `Lumbalgia de Ana ${tag}`,
        authorPractitionerId: f.authorA.practitionerId,
        exerciseIds: [priv.id, pub.id],
      });
      return { priv, pub, templateId };
    });
    const renamed = `Lumbalgia (revisada por Bruno) ${tag}`;

    const b = await cf6Page(browser, f.colleagueB);
    try {
      const openTemplate = async (tplName: string) => {
        await b.page.goto("/planes/kinesiologia");
        const list = b.page.getByTestId("template-list");
        await expect(list).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
        await list.getByRole("button", { name: `Editar ${tplName}` }).click();
        const drawer = b.page.getByRole("dialog", { name: "Editar plantilla" });
        await expect(drawer).toBeVisible();
        await expect(drawer.getByTestId("template-exercises").locator("li")).toHaveCount(2);
        return { drawer };
      };

      const { drawer } = await openTemplate(`Lumbalgia de Ana ${tag}`);
      const privRow = drawer.locator(`li[data-exercise-id="${priv.id}"]`);
      await expect(privRow).toHaveAttribute("data-private", "true");
      await expect(privRow).toContainText("Ejercicio privado");
      await expect(privRow.getByText(`Privado de ${EJP_NAMES.authorA}`, { exact: true })).toBeVisible();
      await expect(drawer.locator(`li[data-exercise-id="${pub.id}"]`)).toContainText(pubName);
      await expect(drawer.getByText("1 ejercicio es privado: no lo ves, pero se conserva al guardar.")).toBeVisible();
      // Ni el nombre real del privado ni su slug llegan al DOM de B.
      const html = await b.page.content();
      expect(html.includes(privName), "el nombre del privado no viaja").toBe(false);
      expect(html.includes(priv.slug), "el slug del privado no viaja").toBe(false);

      await drawer.getByLabel(/^Nombre/).fill(renamed);
      await drawer.getByRole("button", { name: "Guardar", exact: true }).click();
      await expect(drawer).toBeHidden({ timeout: 15_000 });
      await expect
        .poll(() => withCf6Db((db) => db.planTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { name: true, exerciseIds: true } })))
        .toEqual({ name: renamed, exerciseIds: [priv.id, pub.id] });

      // Reabrir: el privado sigue ahí y sigue siendo «Privado de A».
      const again = await openTemplate(renamed);
      const privAgain = again.drawer.locator(`li[data-exercise-id="${priv.id}"]`);
      await expect(privAgain).toHaveAttribute("data-private", "true");
      await expect(privAgain.getByText(`Privado de ${EJP_NAMES.authorA}`, { exact: true })).toBeVisible();
    } finally {
      await b.ctx.close();
    }
    // El ejercicio no cambió de dueño ni de audiencia por guardar la plantilla.
    expect(
      await withCf6Db((db) => db.exercise.findUniqueOrThrow({ where: { id: priv.id }, select: { audience: true, createdById: true } }))
    ).toEqual({ audience: "AUTHOR", createdById: f.authorA.id });
  });

  test("[CF6-EJP-E2E4] W3-REV-1: con el autor fuera del equipo, la Titular abre su «Solo yo» y B lo ve «Del consultorio»", async ({ browser }) => {
    test.setTimeout(150_000);
    const f = fx!;
    const name = `Rotación huérfana ${tag}`;
    const ex = await withCf6Db(async (db) => {
      const row = await seedOwnExercise(db, f, { name, createdById: f.gone.id, audience: "AUTHOR" });
      // «Quitar del equipo» deja la membresía archivada (y deshabilitada): el autor ya no administra (C-EJP4).
      await archiveMember(db, f.tenantId, f.gone.id, f.titular.id);
      return row;
    });

    const t = await cf6Page(browser, f.titular);
    try {
      await t.page.goto(`/biblioteca/${encodeURIComponent(ex.slug)}`);
      await expect(t.page.getByRole("heading", { level: 1, name })).toBeVisible();
      // Lo administra la Titular (D-CF6-A12): hay «Editar» y no hay motivo de solo lectura.
      await expect(t.page.getByTestId("exercise-readonly-reason")).toHaveCount(0);
      await t.page.getByRole("button", { name: "Editar ejercicio", exact: true }).click();
      const editor = t.page.getByRole("dialog", { name: "Editar ejercicio" });
      await expect(editor).toBeVisible();
      const who = editor.getByRole("group", { name: "¿Quién lo ve?" });
      const onlyMe = who.getByRole("radio", { name: /^Solo yo/ });
      const everyone = who.getByRole("radio", { name: /^Todo el consultorio/ });
      await expect(onlyMe).toBeChecked();
      await expect(onlyMe).toBeDisabled();
      await expect(everyone).toBeEnabled();
      await expect(
        // ZG-3 de CF6a: el copy de ZB-3 (ZF2) reemplazó «…, pero no volver a cerrarlo.».
        who.getByText("Lo eligió quien lo creó, que ya no está en el consultorio. Podés pasarlo a «Todo el consultorio»; después no vas a poder volver a «Solo yo».")
      ).toBeVisible();
      await everyone.check();
      // Abrir no pide confirmación (EJP-U1-D2): guarda directo.
      await editor.getByRole("button", { name: "Guardar cambios" }).click();
      await expect(editor).toBeHidden({ timeout: 15_000 });
      await expect
        .poll(() => withCf6Db((db) => db.exercise.findUniqueOrThrow({ where: { id: ex.id }, select: { audience: true, createdById: true } })))
        .toEqual({ audience: "TENANT", createdById: f.gone.id });
    } finally {
      await t.ctx.close();
    }

    const b = await cf6Page(browser, f.colleagueB);
    try {
      await b.page.goto(`/biblioteca?q=${encodeURIComponent(name)}`);
      const card = cardOf(b.page, name);
      await expect(card).toHaveCount(1);
      await expect(card.getByText("Del consultorio", { exact: true })).toBeVisible();
      await expect(card.getByText(/^Privado de /)).toHaveCount(0);
      await b.page.goto(`/biblioteca/${encodeURIComponent(ex.slug)}`);
      await expect(b.page.getByTestId("exercise-readonly-reason")).toHaveText(EXERCISE_AUDIENCE_COPY.clinicOwned);
      await expect(b.page.getByRole("button", { name: /^Editar (ejercicio|maniobra)$/ })).toHaveCount(0);
    } finally {
      await b.ctx.close();
    }
  });
});
