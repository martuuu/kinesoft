import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { createEphemeralTenant, deleteTenantDeep, ownerClient, uniqueSuffix, type EphemeralTenant } from "../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../lib/legal";
import { arAt, arDay } from "./support/cf";
import { blockExternal } from "./support/plans";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./support/e2e-constants.mjs";

/**
 * [PP-UI-TRT] E2E de «Tratamiento» del portal (W4): pestaña con plan (2 de 4 hechas, próxima sesión con turno),
 * ejercicios del plan, un compartido fuera del plan (D-PP-19) y un documento compartido; detalle del ejercicio y del
 * documento; y un segundo consultorio sin plan ni ejercicios donde la pestaña se llama «Documentos». Capturas a 390 y
 * 1024 para comparar con `design_source/pp0/consultorio.html` (pantallas «tratamiento», «ejercicio», «documento»).
 *
 * Datos: consultorios propios de la factory (nunca seeds). La paciente tiene cuenta del portal (sin Membership), los
 * Términos del portal aceptados y fichas vinculadas por `Patient.userId` en los dos. Ingreso con el form de /login y el
 * GoTrue falso, como `pp-ui-cli.spec.ts`.
 *
 * Capturas: `PP_UI_TRT_SHOTS=<dir>` (default `tests/e2e/.results/pp-ui-trt`).
 */
type User = { id: string; email: string; password: string; fullName: string };

const SHOTS = process.env.PP_UI_TRT_SHOTS ?? resolve("tests/e2e/.results/pp-ui-trt");
const DAY = 86_400_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

let db: PrismaClient;
let k: EphemeralTenant; // Kine con plan
let o: EphemeralTenant; // Osteo sin plan ni ejercicios
let user: User;
let shareId: string;
let docId: string;
const exerciseIds: string[] = [];

async function shareDoc(t: EphemeralTenant, patientId: string, title: string, body: string, agoDays: number): Promise<string> {
  // El documento es la foto ya impresa de una ficha (C-FC8): hace falta la ficha de origen para la FK.
  const note = await db.clinicalNote.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      kind: "EVOLUTION",
      title,
      body: "origen",
      occurredAt: new Date(Date.now() - (agoDays + 1) * DAY),
      authorUserId: t.userId,
      authorPractitionerId: t.practitionerId,
      authorName: "Martín Sosa",
      idempotencyKey: randomUUID(),
    },
    select: { id: true },
  });
  const snap = {
    v: 1,
    content: {
      letterhead: { tenantName: "Kine Palermo E2E", addressLine: null, phone: null, hasLogo: false },
      patient: { fullName: "Lucía Fernández", documentId: null, dateOfBirth: null },
      fichas: [
        {
          main: {
            label: "Indicaciones",
            title,
            occurredAt: new Date(Date.now() - agoDays * DAY).toISOString(),
            dateLabel: "",
            body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: body }] }] },
            diagnoses: [],
            signature: { line: "Lic. Martín Sosa · MN 1234", imageRef: null },
            marks: { lateEntry: null, imported: null, voided: null },
            revisionLabel: "",
          },
          amendments: [],
        },
      ],
      icdAttribution: null,
    },
    meta: { generatedAt: new Date().toISOString(), purpose: "shared", generatedByName: "Martín Sosa", verificationCode: "A1B2-C3D4-E5F6", truncated: false },
  };
  const doc = await db.patientDocument.create({
    data: {
      tenantId: t.tenantId,
      patientId,
      noteId: note.id,
      noteRevision: 1,
      sourceDigest: sha(`src-${note.id}`),
      title,
      occurredAt: new Date(Date.now() - agoDays * DAY),
      snapshot: snap,
      snapshotSha256: sha(JSON.stringify(snap)),
      pdfStorageKey: `stub:${note.id}`,
      pdfSha256: sha(`pdf-${note.id}`),
      pdfSizeBytes: 1000,
      sharedByUserId: t.userId,
      sharedByPractitionerId: t.practitionerId,
      sharedAt: new Date(Date.now() - agoDays * DAY),
      idempotencyKey: randomUUID(),
    },
    select: { id: true },
  });
  return doc.id;
}

test.beforeAll(async () => {
  db = ownerClient();
  k = await createEphemeralTenant(db, { vertical: "KINESIOLOGY" });
  o = await createEphemeralTenant(db, { vertical: "GENERAL" });
  await db.tenant.update({ where: { id: k.tenantId }, data: { name: "Kine Palermo E2E" } });
  await db.tenant.update({ where: { id: o.tenantId }, data: { name: "Osteo Belgrano E2E" } });

  const id = `test-user-pptrt-${uniqueSuffix()}`;
  user = { id, email: `${id}@test.local`, password: E2E_PASSWORD, fullName: "Lucía Fernández" };
  await db.userProfile.create({ data: { id, email: user.email, fullName: user.fullName } });
  await db.patientUserProfile.create({
    data: { userId: id, firstName: "Lucía", lastName: "Fernández", termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() },
  });
  const mkPatient = (t: EphemeralTenant) =>
    db.patient.create({ data: { tenantId: t.tenantId, firstName: "Lucía", lastName: "Fernández", email: user.email, userId: id }, select: { id: true } });
  const pk = (await mkPatient(k)).id;
  const po = (await mkPatient(o)).id;

  const mkEx = async (name: string, instructions: string | null, durationSeconds: number | null = null) => {
    const ex = await db.exercise.create({
      data: { slug: `pptrt-${uniqueSuffix()}`, name, tenantId: k.tenantId, instructions, durationSeconds, videoUrl: null },
      select: { id: true },
    });
    exerciseIds.push(ex.id);
    return ex.id;
  };
  const puente = await mkEx(
    "Puente de glúteos",
    "Acostate boca arriba con las rodillas dobladas y los pies apoyados al ancho de la cadera.\nApretá los glúteos y subí la cadera hasta formar una línea recta de los hombros a las rodillas.\nSostené 2 segundos arriba y bajá despacio.",
  );
  const pared = await mkEx("Sentadilla en la pared", null, 30);
  const pierna = await mkEx("Elevación de pierna recta", null);
  const tobillo = await mkEx("Movilidad de tobillo con banda", "Con la banda en el antepié, llevá la punta hacia vos.");

  const prog = await db.treatmentProgram.create({
    data: {
      tenantId: k.tenantId,
      patientId: pk,
      title: "Rehabilitación de rodilla izquierda",
      startDate: new Date(Date.now() - 16 * DAY),
      status: "ACTIVE",
      schedule: { v: 1 },
    },
    select: { id: true },
  });
  const svc = await db.service.create({
    data: { tenantId: k.tenantId, practitionerId: null, name: "Kinesiología", durationMin: 45, priceCents: 0, maxConcurrent: 1 },
    select: { id: true },
  });
  const days = [-10, -3, 2, 9];
  for (const [i, d] of days.entries()) {
    const at = arAt(arDay(d), 18);
    const s = await db.session.create({
      data: { programId: prog.id, practitionerId: k.practitionerId, index: i + 1, scheduledFor: at, completedAt: d < 0 ? at : null },
      select: { id: true },
    });
    for (const [order, exId] of [puente, pared, pierna].entries()) {
      await db.sessionExercise.create({ data: { sessionId: s.id, exerciseId: exId, order, sets: 3, reps: order === 2 ? 10 : 12 } });
    }
    if (d === 2) {
      await db.booking.create({
        data: {
          tenantId: k.tenantId,
          patientId: pk,
          practitionerId: k.practitionerId,
          serviceId: svc.id,
          programId: prog.id,
          sessionId: s.id,
          scheduledFor: at,
          durationMin: 45,
          status: "CONFIRMED",
          idempotencyKey: `e2e-pptrt-${k.tenantId}`,
        },
      });
    }
  }
  shareId = (
    await db.patientExerciseShare.create({
      data: { tenantId: k.tenantId, patientId: pk, exerciseId: tobillo, sets: 2, reps: 15, frequency: "antes de caminar", sharedByUserId: k.userId },
      select: { id: true },
    })
  ).id;
  docId = await shareDoc(k, pk, "Indicaciones para la rodilla", "Hielo 15 minutos después de los ejercicios.", 1);
  await shareDoc(k, pk, "Evaluación kinésica inicial", "Rango de movimiento conservado.", 20);
  await shareDoc(o, po, "Informe de evaluación osteopática", "Sin hallazgos de alarma.", 9);

  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), user], null, 2));
  mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  if (process.env.E2E_KEEP_DATA !== "1") {
    if (k) {
      await db.patientExerciseShare.deleteMany({ where: { tenantId: k.tenantId } }).catch(() => {});
      await deleteTenantDeep(db, k.tenantId);
    }
    if (o) await deleteTenantDeep(db, o.tenantId);
    if (exerciseIds.length) await db.exercise.deleteMany({ where: { id: { in: exerciseIds } } }).catch(() => {});
  }
  if (user) {
    await db.patientUserProfile.deleteMany({ where: { userId: user.id } }).catch(() => {});
    await db.userProfile.deleteMany({ where: { id: user.id } }).catch(() => {});
    if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== user.id), null, 2));
    rmSync(resolve(E2E_STATE_DIR, `qa-session-${user.id}.json`), { force: true });
  }
  await db?.$disconnect();
});

async function portalLogin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  await blockExternal(ctx);
  const page = await ctx.newPage();
  await page.goto("/login?next=/portal");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/portal"));
  return { ctx, page };
}

const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });

test("[PP-UI-TRT-E2E] Tratamiento, ejercicio, documento y «Documentos» sin plan (390 y 1024)", async ({ browser }) => {
  test.setTimeout(180_000);
  const { ctx, page } = await portalLogin(browser);
  const kSlug = (await db.tenant.findUniqueOrThrow({ where: { id: k.tenantId }, select: { slug: true } })).slug;
  const oSlug = (await db.tenant.findUniqueOrThrow({ where: { id: o.tenantId }, select: { slug: true } })).slug;

  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });

    // Tratamiento
    await page.goto(`/portal/c/${kSlug}/tratamiento`);
    await expect(page.getByRole("heading", { level: 1, name: "Tratamiento" })).toBeVisible();
    await expect(page.getByText("Rehabilitación de rodilla izquierda")).toBeVisible();
    await expect(page.getByText("de 4 sesiones hechas")).toBeVisible();
    await expect(page.getByText("De tu plan")).toBeVisible();
    await expect(page.getByText("Compartidos por tu profesional")).toBeVisible();
    // Cada ejercicio una vez (está en las 4 sesiones).
    await expect(page.getByRole("link", { name: /Puente de glúteos/ })).toHaveCount(1);
    await expect(page.getByRole("link", { name: /Indicaciones para la rodilla/ })).toBeVisible();
    // La barra dice «Tratamiento» (no «Documentos») en este consultorio.
    await expect(page.getByRole("link", { name: "Tratamiento" }).first()).toBeVisible();
    await shot(page, `tratamiento-${width}`);

    // Detalle de un ejercicio del plan
    await page.getByRole("link", { name: /Puente de glúteos/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Puente de glúteos" })).toBeVisible();
    await expect(page.getByText("Cómo se hace")).toBeVisible();
    await expect(page.locator("ol li")).toHaveCount(3);
    expect(page.url()).toMatch(/\/ejercicios\/plan-\d+-0$/);
    await shot(page, `ejercicio-${width}`);

    // Detalle del compartido
    await page.goto(`/portal/c/${kSlug}/ejercicios/${shareId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Movilidad de tobillo con banda" })).toBeVisible();
    await expect(page.getByText("Antes de caminar")).toBeVisible();
    await shot(page, `ejercicio-compartido-${width}`);

    // Ejercicios por sesión
    await page.goto(`/portal/c/${kSlug}/ejercicios`);
    await expect(page.getByText(/Sesión 3 de 4/)).toBeVisible();
    await shot(page, `ejercicios-${width}`);

    // Documento
    await page.goto(`/portal/c/${kSlug}/documentos/${docId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Indicaciones para la rodilla" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Descargar PDF" })).toHaveAttribute("href", `/portal/c/${kSlug}/documentos/${docId}/pdf`);
    await shot(page, `documento-${width}`);

    // Otro consultorio sin plan ni ejercicios: la pestaña es «Documentos».
    await page.goto(`/portal/c/${oSlug}/tratamiento`);
    await expect(page.getByRole("heading", { level: 1, name: "Documentos" })).toBeVisible();
    await expect(page.getByText("Informe de evaluación osteopática")).toBeVisible();
    await expect(page.getByText(/esta sección pasa a llamarse «Tratamiento»/)).toBeVisible();
    await shot(page, `documentos-sin-plan-${width}`);
  }

  // Una clave que no es suya (o inventada) no muestra nada del ejercicio, y responde IGUAL que un turno inexistente del
  // mismo consultorio (`notFound()` de UI-CLI): misma respuesta = no se revela si existe. Desde el integrador de W4
  // (fila UI-TRT #1) la pantalla es el 404 DEL PORTAL dentro del marco del consultorio (`c/[slug]/not-found.tsx`), no
  // `app/global-error.tsx`. Status: un `notFound()` de una PAGE del consultorio sale con 200 + `noindex`, porque
  // `c/[slug]/loading.tsx` ya empezó a transmitir la respuesta (Next 14: con streaming el status no se puede cambiar);
  // el del LAYOUT (slug desconocido) sí es 404. Hallazgo 153.
  const bad = await page.goto(`/portal/c/${kSlug}/ejercicios/plan-99-0`);
  await expect(page.getByText("Puente de glúteos")).toHaveCount(0);
  await expect(page.getByText("Cómo se hace")).toHaveCount(0);
  await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "No encontramos esta página" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Volver al inicio" })).toHaveAttribute("href", `/portal/c/${kSlug}`);
  await expect(page.getByText("Algo salió mal")).toHaveCount(0);
  await shot(page, "ejercicio-404");
  const ref404 = await page.goto(`/portal/c/${kSlug}/turnos/no-existe-${uniqueSuffix()}`);
  await expect(page.locator('[data-portal-not-found="clinic"]')).toBeVisible();
  await shot(page, "turno-404-referencia");
  expect(bad?.status()).toBe(ref404?.status());
  await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toBeAttached();
  // Slug que no existe: el 404 del layout del consultorio lo atrapa el del portal (marca de la plataforma).
  const noClinic = await page.goto(`/portal/c/no-existe-${uniqueSuffix()}/turnos`);
  await expect(page.locator('[data-portal-not-found="hub"]')).toBeVisible();
  expect(noClinic?.status()).toBe(404);
  await ctx.close();
});
