import { createHmac } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  expect,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
  type Response,
  type Route,
} from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import {
  addPatient,
  addPractitioner,
  addStaff,
  createEphemeralTenant,
  deleteTenantDeep,
  ownerClient,
  uniqueSuffix,
  type EphemeralTenant,
} from "../../helpers/tenant-factory";
import { arAt, arDay } from "./cf";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";
import { INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E } from "./mb2";

/**
 * BC2 W3 · E2E (§E «E2E»; ADR-046, M32) · consultorio propio de `tests/e2e/hcr-*.spec.ts`, armado con la MISMA factory
 * que la integración (nunca seeds) en el `beforeAll` de la spec y borrado en su `afterAll`. Como `support/cf2.ts`: no toca
 * el global-setup ni le cambia nada al consultorio de siempre. Si una corrida se corta, `sweepOrphanTestTenants` lo barre
 * a los 30' (slug `test-`). Solo corre contra el Docker local de la suite (el global-setup ya lo exige).
 *
 * Consultorio CLÍNICA · Kinesiología (evoluciones, planes y Seguimiento prendidos) con:
 *  - «Olga Dueña HCR»: la Titular de la factory (OWNER que ATIENDE). Decisión 7: no ve HC ajena.
 *  - «Tomás Titular HCR»: Titular SIN agenda (OWNER `clinical = false`, nivel `admin`). Transfiere la custodia (C-HCR7).
 *  - «Paula Autora HCR» (P1): a cargo del paciente, escribe las fichas y es la responsable del plan.
 *  - «Pedro Colega HCR» (P2): tiene un turno con el paciente (datos `full` por `HCR_BOOKING_DATA_ACCESS`), nada de HC.
 *  - «Sara Suplente HCR» (P3): turno con el paciente y una sesión del plan de P1 a su nombre (suplente, C-HCR6).
 *  - «Diego Sefue HCR»: profesional que se fue (membresía suspendida) con una ficha sobre el paciente (custodia).
 *  - «Hugo Paciente HCR»: el paciente. Cada ficha lleva un centinela `HCR-SENTINEL-<tipo>-<autor>-<uid>` (brief BC2).
 *
 * Los usuarios se suman al `users.json` del GoTrue falso (lo lee en cada request) y se sacan al borrar.
 */
type User = { id: string; email: string; password: string; fullName: string };
export type HcrPro = User & { practitionerId: string };

export type HcrTenant = {
  tenantId: string;
  slug: string;
  ownerAttending: HcrPro;
  ownerNoAgenda: User;
  p1: HcrPro;
  p2: HcrPro;
  sub: HcrPro;
  departed: HcrPro;
  patient: { id: string; firstName: string; lastName: string };
  /** Plan de P1 (responsable) sobre el paciente y la sesión #1, a nombre de la suplente. */
  programId: string;
  subSessionId: string;
  /** Ficha del que se fue (centinela) para la custodia. */
  departedNote: { id: string; sentinel: string };
};

export const HCR_NAMES = {
  ownerAttending: "Olga Dueña HCR",
  ownerNoAgenda: "Tomás Titular HCR",
  p1: "Paula Autora HCR",
  p2: "Pedro Colega HCR",
  sub: "Sara Suplente HCR",
  departed: "Diego Sefue HCR",
} as const;

export const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Centinela del brief BC2 (`HCR-SENTINEL-<tipo>-<autor>`), con un sufijo único por corrida y proyecto. */
export const sentinel = (tipo: string, autor: string) => `HCR-SENTINEL-${tipo}-${autor}-${uid()}`;

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

async function named(db: PrismaClient, id: string, fullName: string): Promise<User> {
  const u = await db.userProfile.update({ where: { id }, data: { fullName }, select: { email: true } });
  return { id, email: u.email, password: E2E_PASSWORD, fullName };
}

export async function createHcrTenant(db: PrismaClient): Promise<HcrTenant> {
  const t: EphemeralTenant = await createEphemeralTenant(db, { role: "OWNER", saasPlan: "CLINICA", vertical: "KINESIOLOGY" });
  const tenantId = t.tenantId;
  const location = await db.location.create({ data: { tenantId, name: "Principal", isPrimary: true }, select: { id: true } });

  const pro = async (name: string): Promise<HcrPro> => {
    const p = await addPractitioner(db, t, "PRACTITIONER");
    return { ...(await named(db, p.userId, name)), practitionerId: p.practitionerId };
  };
  const ownerAttending: HcrPro = { ...(await named(db, t.userId, HCR_NAMES.ownerAttending)), practitionerId: t.practitionerId };
  const p1 = await pro(HCR_NAMES.p1);
  const p2 = await pro(HCR_NAMES.p2);
  const sub = await pro(HCR_NAMES.sub);
  const departed = await pro(HCR_NAMES.departed);
  const noAgenda = await addStaff(db, t, "OWNER");
  const ownerNoAgenda = await named(db, noAgenda.userId, HCR_NAMES.ownerNoAgenda);

  // Un servicio por profesional (el turno y el plan usan el del profesional, como en la app).
  const serviceOf = async (practitionerId: string, name: string) =>
    (
      await db.service.create({
        data: { tenantId, practitionerId, name, durationMin: 45, priceCents: 5000 },
        select: { id: true },
      })
    ).id;
  const p1Service = await serviceOf(p1.practitionerId, "Kinesio Paula HCR");
  const p2Service = await serviceOf(p2.practitionerId, "Kinesio Pedro HCR");
  const subService = await serviceOf(sub.practitionerId, "Kinesio Sara HCR");
  await db.practitionerSchedule.createMany({
    data: [ownerAttending, p1, p2, sub].flatMap((p) =>
      [0, 1, 2, 3, 4, 5, 6].map((dow) => ({ tenantId, practitionerId: p.practitionerId, locationId: location.id, dow, startMin: 8 * 60, endMin: 19 * 60 }))
    ),
  });

  const patient = { firstName: "Hugo", lastName: "Paciente HCR" };
  const patientId = await addPatient(db, t, { ...patient, assignedPractitionerId: p1.practitionerId });

  const booking = (practitionerId: string, serviceId: string, at: Date, key: string, extra: Record<string, unknown> = {}) =>
    db.booking.create({
      data: {
        tenantId,
        patientId,
        practitionerId,
        serviceId,
        locationId: location.id,
        scheduledFor: at,
        durationMin: 45,
        status: "CONFIRMED",
        idempotencyKey: `e2e-hcr-${key}-${tenantId}`,
        ...extra,
      },
      select: { id: true },
    });
  // P2: un turno de AYER con el paciente → datos `full` (C-HCR1, flag prendido al cerrar W2), cero HC (C-HCR2).
  await booking(p2.practitionerId, p2Service, arAt(arDay(-1), 11), "p2");

  // Plan de P1 (responsable). La sesión #1 es de la suplente (turno de hoy 10:00 a su nombre, enlazado a la sesión);
  // la #2 queda de P1.
  const program = await db.treatmentProgram.create({
    data: {
      tenantId,
      patientId,
      title: `Plan rodilla HCR ${uniqueSuffix()}`, // operativo (D-HCR-5): no es centinela
      totalSessions: 2,
      frequency: 2,
      startDate: arAt(arDay(0), 10),
      discipline: "KINESIOLOGY",
      practitionerId: p1.practitionerId,
      serviceId: p1Service,
      pricingMode: "PER_SESSION",
      pricePerSessionCents: 500_000,
    },
    select: { id: true },
  });
  const subSession = await db.session.create({
    data: { programId: program.id, practitionerId: sub.practitionerId, index: 1, scheduledFor: arAt(arDay(0), 10) },
    select: { id: true },
  });
  await db.session.create({
    data: { programId: program.id, practitionerId: p1.practitionerId, index: 2, scheduledFor: arAt(arDay(3), 10) },
  });
  await booking(sub.practitionerId, subService, arAt(arDay(0), 10), "sub", { programId: program.id, sessionId: subSession.id });

  // El que se fue: una ficha suya sobre el paciente y, después, la membresía suspendida (ya no atiende, C-HCR7).
  const departedSentinel = sentinel("note", "departed");
  const departedNote = await db.clinicalNote.create({
    data: {
      tenantId,
      patientId,
      kind: "EVOLUTION",
      title: "Evolución de quien se fue",
      body: `Trabajo de cuádriceps. ${departedSentinel}`,
      occurredAt: new Date(Date.now() - 5 * 86_400_000),
      createdAt: new Date(Date.now() - 5 * 86_400_000),
      authorUserId: departed.id,
      authorPractitionerId: departed.practitionerId,
      authorName: departed.fullName,
      idempotencyKey: `e2e-hcr-departed-${tenantId}`,
    },
    select: { id: true },
  });
  await db.membership.update({
    where: { userId_tenantId: { userId: departed.id, tenantId } },
    data: { disabledAt: new Date(), disabledReason: "MANUAL" },
  });

  const fx: HcrTenant = {
    tenantId,
    slug: t.slug,
    ownerAttending,
    ownerNoAgenda,
    p1,
    p2,
    sub,
    departed,
    patient: { id: patientId, ...patient },
    programId: program.id,
    subSessionId: subSession.id,
    departedNote: { id: departedNote.id, sentinel: departedSentinel },
  };
  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), ownerAttending, ownerNoAgenda, p1, p2, sub], null, 2));
  return fx;
}

export async function deleteHcrTenant(db: PrismaClient, fx: HcrTenant | null): Promise<void> {
  if (!fx) return;
  if (process.env.E2E_KEEP_DATA !== "1") await deleteTenantDeep(db, fx.tenantId);
  const ids = new Set([fx.ownerAttending.id, fx.ownerNoAgenda.id, fx.p1.id, fx.p2.id, fx.sub.id, fx.departed.id]);
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => !ids.has(u.id)), null, 2));
  for (const id of ids) rmSync(sessionFile(id), { force: true });
}

/** Una ficha de `who` sobre el paciente, `hoursAgo` atrás (para lo que no es el flujo bajo prueba). */
export async function insertNote(fx: HcrTenant, who: HcrPro, opts: { title: string; body: string; hoursAgo?: number }): Promise<string> {
  const db = ownerClient();
  try {
    const at = new Date(Date.now() - (opts.hoursAgo ?? 1) * 3_600_000);
    const n = await db.clinicalNote.create({
      data: {
        tenantId: fx.tenantId,
        patientId: fx.patient.id,
        kind: "EVOLUTION",
        title: opts.title,
        body: opts.body,
        occurredAt: at,
        createdAt: at,
        authorUserId: who.id,
        authorPractitionerId: who.practitionerId,
        authorName: who.fullName,
        idempotencyKey: `e2e-hcr-${uid()}`,
      },
      select: { id: true },
    });
    return n.id;
  } finally {
    await db.$disconnect();
  }
}

// ── Sesiones ───────────────────────────────────────────────────────────────────────────────────────────────────────

const sessionFile = (userId: string) => resolve(E2E_STATE_DIR, `hcr-session-${userId}.json`);

export type HcrSession = { ctx: BrowserContext; page: Page; leaks: LeakWatch };

/**
 * Contexto propio de `u`, logueado por el form REAL de /login (como `auth.setup.ts`), con el viewport del proyecto que
 * corre (`@390` = 390×844 táctil). UNA vez por usuario y corrida (el /login tiene rate limit por IP, 10/min): la sesión se
 * guarda en `.state/hcr-session-<id>.json` y se reusa. Si igual pega el límite, espera el minuto y reintenta una vez.
 */
export async function hcrLogin(browser: Browser, u: User, viewport: { width: number; height: number } | null): Promise<HcrSession> {
  const statePath = sessionFile(u.id);
  const cached = existsSync(statePath);
  const { ctx, page, leaks } = await hcrContext(browser, viewport, { storageState: cached ? statePath : undefined });
  if (cached) {
    await page.goto("/dashboard");
    if (!/\/(login|verificar-acceso)/.test(new URL(page.url()).pathname)) return { ctx, page, leaks };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto("/login");
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await page.waitForURL((url) => url.pathname.startsWith("/dashboard") || url.searchParams.has("error"));
    const error = new URL(page.url()).searchParams.get("error");
    if (error === "rate_limited" && attempt === 0) {
      await page.waitForTimeout(61_000);
      continue;
    }
    expect(error, `login de ${u.fullName}`).toBeNull();
    break;
  }
  await ctx.storageState({ path: statePath });
  return { ctx, page, leaks };
}

/**
 * Contexto del E2E de HCR SIN loguear (lo usa `hcrLogin`; `[CF6D-HCR1]` lo usa solo, con `/login`, que es público): red
 * local únicamente, sin service worker, sin las guías que tapan clics y con `watchLeaks` puesto ANTES de abrir la página.
 * `simulateUnreadable` y `guardMs` existen solo para el test del propio harness (`[CF6D-HCR1]`).
 */
export async function hcrContext(
  browser: Browser,
  viewport: { width: number; height: number } | null,
  opts: { storageState?: string } & LeakWatchOptions = {}
): Promise<HcrSession> {
  const narrow = (viewport?.width ?? 1366) < 640;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: opts.storageState ?? { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: viewport ?? { width: 1366, height: 768 },
    hasTouch: narrow,
    // ZG: con el service worker de la PWA activo, las respuestas que pasan por él (las páginas de la app, incluido
    // /pacientes/<id>) nunca entregan su cuerpo a Playwright: `r.text()` no resolvía y `watchLeaks` las salteaba por
    // timeout (primera corrida de ZG: 99 de /pacientes/<id> sin inspeccionar = verde falso). Bloqueado, cada respuesta
    // llega directa del server y se inspecciona entera. Ninguna spec de HCR prueba la PWA.
    serviceWorkers: "block",
  });
  // Nada sale de la máquina (fuentes, YouTube, Meta, MP real…).
  await ctx.route(
    (url) => url.origin !== new URL(E2E_BASE_URL).origin,
    (route) => route.abort()
  );
  // ZF2: sin esto la guía «Instalá Consultorio Online» (y la sugerencia de vista) se abren a los pocos segundos y tapan
  // los clics (primera corrida: E2E1-3 vencían el timeout con el modal encima). Mismo patrón que `mb2Page`.
  await ctx.addInitScript(
    ([a, b]) => {
      try {
        if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
        localStorage.setItem(b, "1");
      } catch {
        /* sin storage: la guía podría abrirse */
      }
    },
    [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
  );
  const leaks = await watchLeaks(ctx, opts);
  const page = await ctx.newPage();
  return { ctx, page, leaks };
}

// ── Anti-false-green: el centinela no llega NUNCA al cliente ───────────────────────────────────────────────────────

/**
 * Junta el cuerpo de TODAS las respuestas del server local que pide el contexto: documentos (HTML con el payload RSC
 * inline), RSC de las navegaciones del cliente (`text/x-component`), server actions y los `fetch` de la app (JSON).
 * «No aparece en la página» se afirma con `expectNoLeak`: ni en el DOM ni en ningún byte que haya viajado al navegador
 * (C-HCR3: el PHI se nulifica en el server).
 *
 * CF6d · QF-HCR (ZG-5 de CF6a, decisión del 18-nov): los cuerpos se leen en Node ANTES de entregárselos a Chromium
 * (`ctx.route` del mismo origen → `route.fetch` → `route.fulfill`). Antes se leían después con `response.text()` y
 * Chromium no los tenía para casi ningún RSC ni action (una sonda contó 328 lecturas fallidas en una corrida: «No data
 * found for resource»), y el `.catch(() => "")` las contaba como inspeccionadas y LIMPIAS: el chequeo de bodies de
 * C-HCR3 casi no miraba RSC ni actions. Ahora una lectura que falla o vence queda «sin inspeccionar» y hace fallar
 * `expectNoLeak` (`[CF6D-HCR1]`), y `counts()` dice cuántas se leyeron por tipo (`[CF6D-HCR2]`).
 */
export type LeakKind = "document" | "rsc" | "action" | "other";
export type LeakCounts = Record<LeakKind, { inspected: number; uninspected: number }>;
export type LeakEntry = { kind: LeakKind; method: string; path: string; status: number; body: string };
export type LeakWatch = {
  /** Cuerpos leídos desde el último `reset()` (espera los que están en vuelo, con el guard). */
  bodies: () => Promise<string[]>;
  entries: () => Promise<LeakEntry[]>;
  /** Respuestas desde el último `reset()` que NO se pudieron leer: `<tipo> <método> <ruta> (<motivo>)`. */
  uninspected: () => string[];
  /** Leídas / sin leer por tipo desde el último `reset()`. */
  counts: () => LeakCounts;
  /** Lo mismo, de todo el contexto (no lo limpia `reset()`; sale en el log al cerrar el contexto). */
  totals: () => LeakCounts;
  /**
   * CF6d Z (ZA-6): cuerpos leídos desde el último DOCUMENTO de `page` (la última `goto`/`reload`/navegación dura), estén
   * antes o después del `reset()`. Es lo que el router del cliente puede reusar sin volver a pedirlo (prefetch, caché de
   * 30 s de Next 14): un RSC pedido antes del `reset()` y mostrado por un clic después no se vuelve a pedir.
   */
  documentEntries: (page: Page) => Promise<LeakEntry[]>;
  reset: () => void;
};

export type LeakWatchOptions = {
  /** Solo `[CF6D-HCR1]`: simula una lectura que falla (`fail`) o que nunca termina (`hang`). */
  simulateUnreadable?: "fail" | "hang";
  /** Solo `[CF6D-HCR1]`: el guard de la lectura en ms (default `LEAK_GUARD_MS`). */
  guardMs?: number;
};

/**
 * Cuánto se espera el cuerpo de una respuesta antes de darla por «sin terminar» (C-CZP6). Eran 10 s fijos: ZG-4 de CZ
 * (`[HCR-E2E5]`, 1 de 4 corridas con la máquina cargada) encontró RSC y una action de /configuracion sin leer a los
 * 10 s, sin fuga: un body lento. 20 s por defecto; el gate lo puede subir con `HCR_LEAK_GUARD_MS` sin tocar el test.
 * Subirlo no abre un verde falso: lo que no termina sigue fallando en `expectNoLeak`, solo más tarde.
 */
const LEAK_GUARD_MS = Number(process.env.HCR_LEAK_GUARD_MS ?? 20_000);
// Un valor que no es número daría NaN, y `setTimeout(NaN)` dispara al instante: toda respuesta quedaría «sin
// inspeccionar». Falla en rojo igual, pero con un motivo que no es el real.
if (!Number.isFinite(LEAK_GUARD_MS) || LEAK_GUARD_MS <= 0) throw new Error(`HCR_LEAK_GUARD_MS inválido: ${process.env.HCR_LEAK_GUARD_MS}`);

const emptyCounts = (): LeakCounts => ({
  document: { inspected: 0, uninspected: 0 },
  rsc: { inspected: 0, uninspected: 0 },
  action: { inspected: 0, uninspected: 0 },
  other: { inspected: 0, uninspected: 0 },
});

export const formatLeakCounts = (c: LeakCounts): string =>
  (Object.keys(c) as LeakKind[]).map((k) => `${k} ${c[k].inspected}/${c[k].uninspected}`).join(" · ") + " (leídas/sin leer)";

/**
 * Qué se intercepta. Solo lo que puede traer datos de la página: el documento, los RSC (header `RSC: 1`, también los
 * prefetch del router), las actions (`Next-Action`) y los `fetch`/XHR de la app. Scripts, CSS, imágenes y fuentes siguen
 * directo (no traen PHI y leerlos solo agrega memoria). EventSource y WebSocket no se tocan: no terminan por diseño y
 * `route.fetch` los esperaría hasta el guard.
 */
function kindOf(req: Request): LeakKind | null {
  const h = req.headers();
  if (h["next-action"] !== undefined) return "action";
  if (h["rsc"] !== undefined) return "rsc";
  const type = req.resourceType();
  if (type === "document") return "document";
  if (type === "fetch" || type === "xhr") return "other";
  return null;
}

function withGuard<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`sin terminar a los ${ms} ms`)), ms);
  });
  return Promise.race([p, guard]).finally(() => clearTimeout(timer));
}

async function watchLeaks(ctx: BrowserContext, opts: LeakWatchOptions = {}): Promise<LeakWatch> {
  const guardMs = opts.guardMs ?? LEAK_GUARD_MS;
  let pending: Promise<LeakEntry | null>[] = [];
  let skipped: string[] = [];
  let counts = emptyCounts();
  const totals = emptyCounts();
  // Una respuesta de ANTES del último `reset()` (p. ej. el /dashboard del login) no cuenta para lo que se afirma después:
  // tampoco está en `pending`. Sin esto, una lectura vieja que falla tarde caía en la lista nueva.
  let gen = 0;
  const origin = new URL(E2E_BASE_URL).origin;
  // Los pedidos que pasaron por la ruta. Cualquier otra respuesta del mismo origen de un tipo que la ruta debió tomar se
  // marca «sin inspeccionar» (red de seguridad: si Playwright dejara pasar alguna, no queda como limpia en silencio).
  const routed = new WeakSet<Request>();
  // ZA-6: cada pedido queda anotado con su página y el «documento» en el que se hizo (sube con cada navegación del frame
  // principal). `reset()` no limpia esta lista: el barrido del centinela mira además lo del documento actual.
  const docEpoch = new WeakMap<Page, number>();
  const tagged: { page: Page | null; epoch: number; job: Promise<LeakEntry | null> }[] = [];
  const pageOf = (req: Request): Page | null => {
    try {
      return req.frame().page();
    } catch {
      return null; // pedidos sin frame (service worker): no son del router de ninguna página
    }
  };
  const tag = (req: Request, kind: LeakKind, job: Promise<LeakEntry | null>) => {
    const pg = pageOf(req);
    if (pg && kind === "document") {
      let main = false;
      try {
        main = req.isNavigationRequest() && req.frame().parentFrame() === null;
      } catch {
        main = false;
      }
      if (main) docEpoch.set(pg, (docEpoch.get(pg) ?? 0) + 1);
    }
    tagged.push({ page: pg, epoch: pg ? docEpoch.get(pg) ?? 0 : -1, job });
  };

  const miss = (myGen: number, kind: LeakKind, req: Request, reason: string) => {
    const line = `${kind} ${req.method()} ${new URL(req.url()).pathname} (${reason})`;
    console.warn(`[hcr] respuesta sin inspeccionar: ${line}`);
    totals[kind].uninspected += 1;
    if (myGen !== gen) return;
    counts[kind].uninspected += 1;
    skipped.push(line);
  };

  const fetchBody = (route: Route): Promise<APIResponse> => {
    if (opts.simulateUnreadable === "fail") return Promise.reject(new Error("lectura simulada que falla"));
    if (opts.simulateUnreadable === "hang") return new Promise<APIResponse>(() => {});
    return route.fetch({
      // Las redirecciones las sigue el navegador (la URL de la página y sus cookies quedan como en la app): cada salto
      // vuelve a pasar por acá.
      maxRedirects: 0,
      timeout: guardMs,
      // Sin compresión: el cuerpo se entrega ya decodificado y un `content-encoding: gzip` que quedara en los headers
      // haría que Chromium lo intente descomprimir de nuevo.
      headers: { ...route.request().headers(), "accept-encoding": "identity" },
    });
  };

  await ctx.route(
    (url) => url.origin === origin,
    async (route) => {
      const req = route.request();
      const kind = kindOf(req);
      if (kind === null) return route.continue();
      routed.add(req);
      const myGen = gen;
      const path = new URL(req.url()).pathname;
      const job = (async (): Promise<LeakEntry | null> => {
        const inFlight = fetchBody(route);
        // Si vence el guard, el fetch sigue en Node y puede rechazar después: que no salga como rechazo sin manejar.
        inFlight.catch(() => {});
        let res: APIResponse;
        let buf: Buffer;
        try {
          res = await withGuard(inFlight, guardMs);
          buf = await withGuard(res.body(), guardMs);
        } catch (e) {
          // Sin cuerpo no hay qué entregar: el pedido falla en el navegador (como fallaría sin el harness) y la
          // afirmación de esta página cae en `expectNoLeak` (no se saltea, `[CF6D-HCR1]`).
          miss(myGen, kind, req, e instanceof Error ? e.message.split("\n")[0] : String(e));
          await route.abort("failed").catch(() => {});
          return null;
        }
        totals[kind].inspected += 1;
        if (myGen === gen) counts[kind].inspected += 1;
        const headers = { ...res.headers() };
        delete headers["content-encoding"];
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        // El cuerpo ya está leído e inspeccionado: si el navegador abandonó el pedido (navegó a otra página, el router
        // descartó un prefetch), el `fulfill` falla y no importa.
        await route.fulfill({ status: res.status(), headers, body: buf }).catch(() => {});
        await res.dispose().catch(() => {});
        return { kind, method: req.method(), path, status: res.status(), body: buf.toString("utf8") };
      })();
      tag(req, kind, job);
      pending.push(job);
      await job;
    }
  );

  // Red de seguridad para lo que no pase por la ruta (p. ej. el destino de una redirección que siguió el navegador:
  // Playwright llama al handler solo con la primera URL). Se intenta leer como antes, desde Chromium, pero ahora una
  // lectura que falla o vence queda «sin inspeccionar»: nunca como un cuerpo vacío y limpio.
  ctx.on("response", (r: Response) => {
    const req = r.request();
    if (new URL(r.url()).origin !== origin || routed.has(req)) return;
    const kind = kindOf(req);
    if (kind === null) return;
    const myGen = gen;
    const job = (async (): Promise<LeakEntry | null> => {
      try {
        const body = await withGuard(r.text(), guardMs);
        totals[kind].inspected += 1;
        if (myGen === gen) counts[kind].inspected += 1;
        return { kind, method: req.method(), path: new URL(r.url()).pathname, status: r.status(), body };
      } catch (e) {
        miss(myGen, kind, req, `no pasó por la ruta: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
        return null;
      }
    })();
    tag(req, kind, job);
    pending.push(job);
  });
  ctx.on("close", () => console.log(`[hcr] cuerpos del contexto: ${formatLeakCounts(totals)}`));

  const settled = async () => (await Promise.all(pending)).filter((e): e is LeakEntry => e !== null);
  return {
    bodies: async () => (await settled()).map((e) => e.body),
    entries: settled,
    uninspected: () => [...skipped],
    counts: () => structuredClone(counts),
    totals: () => structuredClone(totals),
    documentEntries: async (page: Page) => {
      const epoch = docEpoch.get(page) ?? 0;
      const mine = tagged.filter((t) => t.page === page && t.epoch === epoch).map((t) => t.job);
      return (await Promise.all(mine)).filter((e): e is LeakEntry => e !== null);
    },
    reset: () => {
      gen += 1;
      pending = [];
      skipped = [];
      counts = emptyCounts();
    },
  };
}

/**
 * Ni en el DOM (texto o atributos) ni en lo que bajó por la red desde el último `leaks.reset()`, ni en lo que bajó antes
 * dentro del documento actual de la página (ZA-6: lo que el router del cliente puede reusar sin pedirlo de nuevo).
 */
export async function expectNoLeak(s: HcrSession, sentinels: readonly string[]): Promise<void> {
  // Como `gotoSettled` (support/mb2.ts): que termine lo diferido (timeline, permisos), sin colgarse si algo sondea.
  await s.page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  const html = await s.page.content();
  const entries = await s.leaks.entries();
  // ZA-6: el centinela se busca también en lo que bajó ANTES del `reset()` dentro del documento actual (lo que el router
  // pudo reusar en un clic sin volver a pedirlo). No en documentos anteriores: un test que mostró el dato a quien SÍ
  // podía verlo y después navega con `goto` (todos los de hoy) no se pone rojo por eso. Leído ≠ limpio sigue por
  // generación (`uninspected`, conteos).
  const swept = [...new Set([...entries, ...(await s.leaks.documentEntries(s.page))])];
  // QF-HCR (ZG-5): CUALQUIER respuesta sin leer desde el `reset()` hace fallar, sea o no de la ruta que se mira. Antes
  // se perdonaban las de otra ruta (una action de /dashboard cortada al navegar), pero ahora el cuerpo se lee en Node
  // aunque el navegador abandone el pedido: lo que queda sin leer es un server que no terminó o un fetch que falló.
  expect(s.leaks.uninspected(), "respuestas del server sin inspeccionar desde el último reset (verde falso)").toEqual([]);
  // Sin ninguna respuesta leída, «no está en ninguna respuesta» sería vacío.
  expect(entries.length, "respuestas del server inspeccionadas desde el último reset").toBeGreaterThan(0);
  for (const x of sentinels) {
    await expect(s.page.getByText(x), `${x} en pantalla`).toHaveCount(0);
    expect(html.includes(x), `${x} en el DOM`).toBe(false);
    expect(
      swept.filter((e) => e.body.includes(x)).map((e) => `${e.kind} ${e.method} ${e.path} ${e.status}`),
      `${x} en una respuesta del server`
    ).toEqual([]);
  }
}

// ── 2FA para el step-up de la custodia (C-HCR7) ────────────────────────────────────────────────────────────────────

/**
 * Mismo molde que `support/subscription.ts` (que lo hace para el Titular del fixture de siempre): el GoTrue falso no
 * hace MFA y el E2E no lee mails (`EMAIL_TRANSPORT=log`), así que se le prende al usuario `twoFactorEmail` y 5 códigos
 * de recuperación conocidos, hasheados como `lib/two-factor-internal.ts` (`recoveryHash`: HMAC con la clave derivada
 * de `SUPABASE_SERVICE_ROLE_KEY`, que en el E2E es el literal `e2e-service-key` de `start-server.mjs`). Duplicado A
 * PROPÓSITO: si cambia uno solo, el código «no es válido» y la spec cae en el primer paso, no en silencio.
 * El código de recuperación pone la cookie de sesión y la de step-up (10'): la transferencia pasa `requireStepUp` sin
 * el modal. El usuario es del consultorio propio de la spec: se borra con él (no hace falta restaurar).
 */
const E2E_SERVICE_ROLE_KEY = "e2e-service-key";
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const HCR_RECOVERY_CODES = ["e2ehcraaaa", "e2ehcrbbbb", "e2ehcrcccc", "e2ehcrdddd", "e2ehcreeee"] as const;

function recoveryHash(userId: string, code: string): string {
  for (const ch of code) if (!RECOVERY_ALPHABET.includes(ch)) throw new Error(`código de recuperación inválido: ${code}`);
  const key = createHmac("sha256", E2E_SERVICE_ROLE_KEY).update("kinesoft:two-factor-codes:v1").digest();
  return createHmac("sha256", key).update(`recovery.${userId}.${code}`).digest("hex");
}

export async function enableRecoveryOnlyTwoFactorFor(userId: string): Promise<void> {
  const db = ownerClient();
  try {
    await db.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await db.twoFactorRecoveryCode.createMany({ data: HCR_RECOVERY_CODES.map((c) => ({ userId, codeHash: recoveryHash(userId, c) })) });
    await db.userProfile.update({ where: { id: userId }, data: { twoFactorEmail: true, twoFactorUpdatedAt: new Date() } });
  } finally {
    await db.$disconnect();
  }
}

/** `/verificar-acceso` (la manda el layout con `?next=`): «Usar un código de recuperación» → «Entrar». */
export async function passTwoFactorWithRecovery(page: Page, code: string): Promise<void> {
  await page.waitForURL(/\/verificar-acceso/);
  await page.getByRole("button", { name: "Usar un código de recuperación" }).click();
  await page.getByLabel("Código de recuperación").fill(code);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/verificar-acceso"));
}

// ── Base (canal owner del Docker local): el efecto observable, no solo el toast ────────────────────────────────────

export async function liveGrants(fx: HcrTenant, where: { scope: "AUTHOR" | "NOTE" | "FILE" | "PLAN" | "CUSTODY"; granteePractitionerId: string; noteId?: string }) {
  const db = ownerClient();
  try {
    return await db.clinicalAccessGrant.findMany({
      where: { tenantId: fx.tenantId, patientId: fx.patient.id, revokedAt: null, ...where },
      select: { id: true, scope: true, authorPractitionerId: true, source: true },
    });
  } finally {
    await db.$disconnect();
  }
}

export async function noteIdByBody(fx: HcrTenant, needle: string): Promise<{ id: string; authorPractitionerId: string | null }> {
  const db = ownerClient();
  try {
    return await db.clinicalNote.findFirstOrThrow({
      where: { tenantId: fx.tenantId, patientId: fx.patient.id, body: { contains: needle } },
      select: { id: true, authorPractitionerId: true },
    });
  } finally {
    await db.$disconnect();
  }
}
