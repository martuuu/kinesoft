import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { BookingStatus, PrismaClient } from "@prisma/client";
import { addPatient, addPractitioner, type EphemeralTenant } from "../../helpers/tenant-factory";
import { arAt, arDay } from "./cf";
import { createCf2Tenant, deleteCf2Tenant, type Cf2Tenant } from "./cf2";
import { E2E_BASE_URL, E2E_PASSWORD, E2E_STATE_DIR, E2E_USERS_FILE } from "./e2e-constants.mjs";
import { blockExternal, loginAs } from "./plans";
import { serializeUiCookie, UI_COOKIE, UI_DEFAULTS, type UiPrefs } from "../../../lib/ui-tier";
import { INSTALL_GUIDE_KEY } from "../../../lib/pwa-install-core";
import { TIER_SUGGEST_KEY } from "../../../lib/ui-tier-suggest-constants";

/**
 * MB2-BASE (§33, Ola 0) · helpers de la tanda MB2: el consultorio denso de la Secretaria, el login por rol a cualquier
 * ancho y la medición de targets táctiles (`measureTapTargets`), con el MISMO criterio que el relevamiento R-MB
 * (`wip-20/mb2-relevamiento.md`, «Cómo se capturó»): interactivos visibles con alto o ancho < 44 px.
 *
 * Por qué un consultorio propio y no el de `cf2.ts` tal cual: la pantalla crítica de MB2 es la agenda de la Secretaria
 * con VARIOS profesionales, días y pacientes a la vez (AGENDA §5), y R-MB midió con 2 profesionales y la sala casi vacía.
 * Este arranca de `createCf2Tenant` (plan Clínica, Kinesiología, Titular que atiende + Profesional + Secretaria, reparto,
 * Caja con un cobro) y le suma una tercera profesional, 13 turnos más de hoy (pasados y futuros, con gente en la sala,
 * uno llamado y uno en atención), dos de esta semana y una evolución. Misma factory que la integración (nunca seeds);
 * lo arma el spec en su `beforeAll` y lo borra en su `afterAll` (`deleteMb2Tenant`); si una corrida se corta,
 * `sweepOrphanTestTenants` lo barre a los 30' (slug `test-`).
 */
type User = { id: string; email: string; password: string; fullName: string };
type PatientRef = { id: string; firstName: string; lastName: string };

export type Mb2Tenant = Cf2Tenant & {
  third: User & { practitionerId: string };
  patients: PatientRef[];
  /** Paciente con una evolución (perfil › Evoluciones no vacío). */
  chartPatient: PatientRef;
  /** Turnos de HOY del consultorio (los 2 de `cf2` + los de acá), con su estado y si están en la sala. */
  todayBookings: { id: string; practitionerId: string; at: Date; status: BookingStatus; inSala: boolean }[];
};

export const MB2_THIRD_NAME = "Carla Ruiz";

function readUsers(): User[] {
  try {
    return JSON.parse(readFileSync(E2E_USERS_FILE, "utf8")) as User[];
  } catch {
    return [];
  }
}

const NAMES: ReadonlyArray<[string, string]> = [
  ["Camila", "González"],
  ["Agustín", "Fernández"],
  ["Lucía", "Martínez"],
  ["Joaquín", "Romero"],
  ["Valentina", "Sosa"],
  ["Mateo", "Díaz"],
  ["Florencia", "Álvarez"],
  ["Tomás", "Benítez"],
  ["Micaela", "Herrera"],
  ["Santiago", "Acosta"],
  ["Julieta", "Medina"],
  ["Nicolás", "Castro"],
];

/**
 * Consultorio denso: 3 profesionales (Laura Pérez Titular, Martín Gómez, Carla Ruiz), 15 turnos de hoy, 5 en la sala
 * (1 llamado), 1 en atención. Las horas son fijas (no relativas al reloj): el conteo de targets no depende de a qué
 * hora corre, salvo lo que la propia app decide por «ya pasó» (p. ej. el Inicio).
 */
export async function createMb2Tenant(db: PrismaClient): Promise<Mb2Tenant> {
  const cf2 = await createCf2Tenant(db);
  // `addPractitioner` solo lee `tenantId` del tenant: el resto del shape es de `createEphemeralTenant`.
  const shim = { tenantId: cf2.tenantId, slug: cf2.slug, userId: cf2.owner.id, practitionerId: cf2.owner.practitionerId } as EphemeralTenant;
  const p3 = await addPractitioner(db, shim, "PRACTITIONER");
  const u3 = await db.userProfile.update({ where: { id: p3.userId }, data: { fullName: MB2_THIRD_NAME }, select: { email: true } });
  const third = { id: p3.userId, email: u3.email, password: E2E_PASSWORD, fullName: MB2_THIRD_NAME, practitionerId: p3.practitionerId };

  await db.practitionerSchedule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
      tenantId: cf2.tenantId,
      practitionerId: third.practitionerId,
      locationId: cf2.locationId,
      dow,
      startMin: 8 * 60,
      endMin: 19 * 60,
    })),
  });

  // Un servicio con color por profesional (la barra lateral de la card es el servicio, AGENTS §5).
  const svc = async (practitionerId: string, name: string, color: string) =>
    (
      await db.service.create({
        data: { tenantId: cf2.tenantId, practitionerId, name, durationMin: 45, priceCents: 1_250_000, color },
        select: { id: true },
      })
    ).id;
  const ownerSvc = await svc(cf2.owner.practitionerId, "Kinesiología", "#BFE3F5");
  const proSvc = await svc(cf2.pro.practitionerId, "Rehabilitación", "#D9F2B4");
  const thirdSvc = await svc(third.practitionerId, "Drenaje linfático", "#F5D3E0");

  const pros = [cf2.owner.practitionerId, cf2.pro.practitionerId, third.practitionerId];
  const patients: PatientRef[] = [];
  for (const [i, [firstName, lastName]] of NAMES.entries()) {
    const id = await addPatient(db, shim, {
      firstName,
      lastName,
      phone: `+54 9 11 5${String(100 + i).padStart(3, "0")}-${String(2000 + i * 37).slice(-4)}`,
      documentId: String(30_100_000 + i * 731_017),
      assignedPractitionerId: pros[i % 3],
    });
    patients.push({ id, firstName, lastName });
  }

  const today = cf2.today;
  const now = Date.now();
  const arrivedFor = (at: Date) => new Date(Math.min(now, at.getTime() - 5 * 60_000));
  type Spec = { p: number; pro: string; svc: string; day: string; hh: number; mm?: number; status?: BookingStatus; sala?: "arrived" | "called" | "attending" };
  const L = cf2.owner.practitionerId;
  const M = cf2.pro.practitionerId;
  const C = third.practitionerId;
  // Martín ya tiene 09:00 (atendido, copago sin cobrar) y 10:00 (cobrado) de `createCf2Tenant`.
  const specs: Spec[] = [
    { p: 0, pro: L, svc: ownerSvc, day: today, hh: 8, status: "COMPLETED" },
    { p: 1, pro: L, svc: ownerSvc, day: today, hh: 11, sala: "attending" },
    { p: 2, pro: L, svc: ownerSvc, day: today, hh: 12, sala: "arrived" },
    { p: 3, pro: L, svc: ownerSvc, day: today, hh: 15 },
    { p: 4, pro: L, svc: ownerSvc, day: today, hh: 17 },
    { p: 5, pro: M, svc: proSvc, day: today, hh: 11, sala: "called" },
    { p: 6, pro: M, svc: proSvc, day: today, hh: 12, mm: 30, sala: "arrived" },
    { p: 7, pro: M, svc: proSvc, day: today, hh: 16 },
    { p: 8, pro: C, svc: thirdSvc, day: today, hh: 9, status: "NO_SHOW" },
    { p: 9, pro: C, svc: thirdSvc, day: today, hh: 11, mm: 30, sala: "arrived" },
    { p: 10, pro: C, svc: thirdSvc, day: today, hh: 13, sala: "arrived" },
    { p: 11, pro: C, svc: thirdSvc, day: today, hh: 14 },
    { p: 0, pro: C, svc: thirdSvc, day: today, hh: 18 },
    // Resto de la semana / el mes: la Semana y el Mes no quedan con un solo día ocupado.
    { p: 3, pro: C, svc: thirdSvc, day: arDay(1), hh: 10 },
    { p: 4, pro: L, svc: ownerSvc, day: arDay(2), hh: 15 },
  ];
  const todayBookings: Mb2Tenant["todayBookings"] = [
    { id: cf2.owed.bookingId, practitionerId: M, at: arAt(today, 9), status: "COMPLETED", inSala: false },
    { id: cf2.paid.bookingId, practitionerId: M, at: arAt(today, 10), status: "CONFIRMED", inSala: false },
  ];
  for (const [i, s] of specs.entries()) {
    const at = arAt(s.day, s.hh, s.mm ?? 0);
    const arrivedAt = s.sala ? arrivedFor(at) : null;
    const b = await db.booking.create({
      data: {
        tenantId: cf2.tenantId,
        patientId: patients[s.p].id,
        practitionerId: s.pro,
        serviceId: s.svc,
        locationId: cf2.locationId,
        scheduledFor: at,
        durationMin: 45,
        status: s.status ?? "CONFIRMED",
        copagoCents: 1_250_000,
        arrivedAt,
        calledAt: s.sala === "called" ? new Date(arrivedAt!.getTime() + 60_000) : null,
        attendingAt: s.sala === "attending" ? new Date(arrivedAt!.getTime() + 60_000) : null,
        idempotencyKey: `e2e-mb2-${i}-${cf2.tenantId}`,
      },
      select: { id: true },
    });
    if (s.day === today) todayBookings.push({ id: b.id, practitionerId: s.pro, at, status: s.status ?? "CONFIRMED", inSala: !!s.sala && s.sala !== "attending" });
  }

  const chartPatient = patients[1];
  await db.clinicalNote.create({
    data: {
      tenantId: cf2.tenantId,
      patientId: chartPatient.id,
      kind: "EVOLUTION",
      title: "Evolución",
      body: "Dolor lumbar 6/10 al ingreso. Se trabajó movilidad lumbopélvica y control motor. Tolera bien la carga.",
      occurredAt: new Date(now - 3 * 86_400_000),
      createdAt: new Date(now - 3 * 86_400_000),
      authorUserId: cf2.owner.id,
      authorPractitionerId: cf2.owner.practitionerId,
      authorName: cf2.owner.fullName,
      idempotencyKey: `e2e-mb2-note-${cf2.tenantId}`,
    },
  });

  writeFileSync(E2E_USERS_FILE, JSON.stringify([...readUsers(), third], null, 2));
  return { ...cf2, third, patients, chartPatient, todayBookings };
}

export async function deleteMb2Tenant(db: PrismaClient, fx: Mb2Tenant | null): Promise<void> {
  if (!fx) return;
  await deleteCf2Tenant(db, fx);
  if (existsSync(E2E_USERS_FILE)) writeFileSync(E2E_USERS_FILE, JSON.stringify(readUsers().filter((u) => u.id !== fx.third.id), null, 2));
}

// ── Login por rol a cualquier ancho ───────────────────────────────────────────────────────────────────────────────

export type Mb2Viewport = { width: number; height: number };

/** Los anchos de R-MB: 360×740, 390×844 y 768×1024 con touch e `isMobile`; 1024×768 y 1366×768 de escritorio. */
export const MB2_VIEWPORTS: Readonly<Record<number, Mb2Viewport>> = {
  360: { width: 360, height: 740 },
  390: { width: 390, height: 844 },
  768: { width: 768, height: 1024 },
  1024: { width: 1024, height: 768 },
  1366: { width: 1366, height: 768 },
};

/**
 * Contexto logueado como `u` al tamaño pedido. El login va por el form real UNA vez por usuario y corrida
 * (`loginAs`, que guarda `qa-session-<id>.json`: el /login tiene rate limit por IP) y cada ancho abre un contexto nuevo
 * con esa sesión: `isMobile`/`hasTouch` solo se eligen al crear el contexto. Abajo de 1024 va con touch e `isMobile`,
 * como R-MB.
 */
export async function mb2Context(browser: Browser, u: User, vp: Mb2Viewport): Promise<{ ctx: BrowserContext; page: Page }> {
  const statePath = resolve(E2E_STATE_DIR, `qa-session-${u.id}.json`);
  if (!existsSync(statePath)) {
    const s = await loginAs(browser, u);
    await s.ctx.close();
  }
  const mobile = vp.width < 1024;
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: statePath,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
    viewport: vp,
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: mobile ? 2 : 1,
  });
  await blockExternal(ctx);
  return { ctx, page: await ctx.newPage() };
}

/** Navega y espera a que la pantalla quede quieta (hidratación, chips con `SsrHold`, fuentes). */
export async function gotoSettled(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "load" });
  if (/\/login/.test(new URL(page.url()).pathname)) throw new Error(`${path}: la sesión venció (cayó en /login)`);
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(600);
}

// ── Targets táctiles ──────────────────────────────────────────────────────────────────────────────────────────────

export const TAP_MIN_PX = 44;

export type TapTarget = { selector: string; role: string; name: string; width: number; height: number };

/**
 * Interactivos VISIBLES de la página entera (no solo del viewport: R-MB midió la página completa) con alto o ancho
 * < 44 px. Criterio de R-MB más las dos exclusiones del planning (§33 §6):
 *  - interactivo = `a[href]`, `button`, `input` (no hidden), `select`, `textarea`, `summary`, los roles de control
 *    ARIA y `[tabindex]` ≥ 0;
 *  - visible = caja > 1 px por lado, sin `display:none`/`visibility:hidden`, fuera de `[aria-hidden=true]`/`[inert]`,
 *    no recortado a 1 px (el `sr-only`: el target real es su `<label>`) y no corrido fuera del documento (drawers
 *    cerrados);
 *  - NO cuenta: lo que esté dentro de `[data-tap-exempt]` y el link inline dentro de prosa (`display:inline` con texto
 *    hermano en el mismo párrafo: la excepción «inline» de WCAG 2.5.8);
 *  - el tamaño es el del ÁREA TOCABLE: la caja unida con su propio `::before`/`::after` absoluto. Es la única diferencia
 *    con R-MB, que medía la caja sola: el repo ya agranda targets así (`.hit44` y `.calCell` del Inicio, `Switch`) y,
 *    sin esto, ese arreglo nunca bajaría el conteo. Medido el 10-nov sobre 2ac0635: el Inicio a 360 da 34 con la caja
 *    sola y 3 con el área (las 30 celdas del mini-calendario 42×42 llegan a 44 con su `::before`; «Ver todos →» 68×18
 *    → 68×44), y el total del baseline 856 → 767.
 * El tamaño se redondea al px (Chromium da fracciones: 43,9 es 44).
 */
export async function measureTapTargets(page: Page): Promise<TapTarget[]> {
  return page.evaluate((min) => {
    const SEL = [
      "a[href]",
      "button",
      'input:not([type="hidden"])',
      "select",
      "textarea",
      "summary",
      ...["button", "link", "tab", "checkbox", "radio", "switch", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "combobox", "slider", "spinbutton", "treeitem"].map(
        (r) => `[role="${r}"]`
      ),
      '[tabindex]:not([tabindex="-1"])',
    ].join(",");
    const docW = document.documentElement.scrollWidth;
    const docH = document.documentElement.scrollHeight;
    const out: { selector: string; role: string; name: string; width: number; height: number }[] = [];

    const describe = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : "";
      const cls = Array.from(el.classList)
        .filter((c) => !/^(css-|_)/.test(c))
        .slice(0, 2)
        .map((c) => `.${c}`)
        .join("");
      const data = Array.from(el.attributes)
        .filter((a) => a.name.startsWith("data-") && a.name !== "data-state")
        .slice(0, 1)
        .map((a) => `[${a.name}]`)
        .join("");
      return `${tag}${id}${cls}${data}`;
    };
    const isProseInline = (el: Element, cs: CSSStyleDeclaration): boolean => {
      if (cs.display !== "inline") return false;
      const parent = el.parentElement;
      if (!parent) return false;
      return Array.from(parent.childNodes).some((n) => n !== el && n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim().length > 0);
    };

    // Caja unida con el `::before`/`::after` absoluto del propio elemento (su bloque contenedor, si no es `static`).
    const hitBox = (el: Element, r: DOMRect, cs: CSSStyleDeclaration): { w: number; h: number } => {
      let L = r.left;
      let T = r.top;
      let R = r.right;
      let B = r.bottom;
      if (cs.position !== "static") {
        const cbL = r.left + (parseFloat(cs.borderLeftWidth) || 0);
        const cbT = r.top + (parseFloat(cs.borderTopWidth) || 0);
        for (const pe of ["::before", "::after"]) {
          const ps = getComputedStyle(el, pe);
          if (ps.content === "none" || ps.content === "normal" || ps.display === "none" || ps.position !== "absolute") continue;
          const [t, l, w, h] = [ps.top, ps.left, ps.width, ps.height].map((v) => (v.endsWith("px") ? parseFloat(v) : NaN));
          if (![t, l, w, h].every(Number.isFinite)) continue;
          L = Math.min(L, cbL + l);
          T = Math.min(T, cbT + t);
          R = Math.max(R, cbL + l + w);
          B = Math.max(B, cbT + t + h);
        }
      }
      return { w: Math.round(R - L), h: Math.round(B - T) };
    };

    for (const el of Array.from(document.querySelectorAll(SEL))) {
      if (el.closest("[data-tap-exempt]")) continue;
      if (el.closest('[aria-hidden="true"], [inert]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") continue;
      // `sr-only` de Tailwind/propio: clip rect(0 0 0 0) o clip-path inset(50%) dejan la caja pero no se ve.
      if ((cs.clip && cs.clip !== "auto" && /rect\(0(px)?,? 0(px)?,? 0(px)?,? 0(px)?\)/.test(cs.clip)) || cs.clipPath === "inset(50%)") continue;
      const absLeft = r.left + window.scrollX;
      const absTop = r.top + window.scrollY;
      if (absLeft + r.width <= 0 || absTop + r.height <= 0 || absLeft >= docW || absTop >= docH) continue;
      if (isProseInline(el, cs)) continue;
      const { w, h } = hitBox(el, r, cs);
      if (w >= min && h >= min) continue;
      const name = (el.getAttribute("aria-label") ?? (el as HTMLElement).innerText ?? el.getAttribute("title") ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
      out.push({ selector: describe(el), role: el.getAttribute("role") ?? el.tagName.toLowerCase(), name, width: w, height: h });
    }
    return out;
  }, TAP_MIN_PX);
}

// ── MB2-E2E (W3): contexto con preferencias de UI y medidas de layout ───────────────────────────────────────────────

/**
 * Cookie `ks_ui` (C-MB2-TIER) armada con el MISMO serializador que la app (`lib/ui-tier.ts`): si el formato cambia, el
 * spec no queda escribiendo una cookie que el server ya no entiende (y que caería en silencio a los defaults).
 */
export function ksUi(partial: Partial<UiPrefs> = {}): string {
  return serializeUiCookie({ ...UI_DEFAULTS, ...partial });
}

export const MB2_TABLET: Partial<UiPrefs> = { tier: "tablet" };

/**
 * `mb2Context` + lo que cada spec de MB2-E2E necesita antes del primer pintado:
 *  - `ui`: la cookie `ks_ui` (el bootScript la lee en el SSR: ponerla después del `goto` no prueba nada);
 *  - `quiet` (default sí): marca como vistas la guía de instalación y la sugerencia de tablet, que se abren solas
 *    a los 3 s / 5 s quietos y taparían lo que se mide. El spec de la guía la prueba con `quiet: false`;
 *  - `reducedMotion`: `prefers-reduced-motion: reduce` desde el primer request.
 */
export async function mb2Page(
  browser: Browser,
  u: User,
  vp: Mb2Viewport,
  opts: { ui?: Partial<UiPrefs>; quiet?: boolean; reducedMotion?: boolean } = {}
): Promise<{ ctx: BrowserContext; page: Page }> {
  const s = await mb2Context(browser, u, vp);
  if (opts.ui) await s.ctx.addCookies([{ name: UI_COOKIE, value: ksUi(opts.ui), url: E2E_BASE_URL }]);
  if (opts.quiet !== false) {
    await s.ctx.addInitScript(
      ([a, b]) => {
        try {
          if (localStorage.getItem(a) === null) localStorage.setItem(a, "shown");
          localStorage.setItem(b, "1");
        } catch {
          /* sin storage: la guía podría abrirse; el spec que lo necesite lo ve en su propio assert */
        }
      },
      [INSTALL_GUIDE_KEY_E2E, TIER_SUGGEST_KEY_E2E] as const
    );
  }
  if (opts.reducedMotion) await s.page.emulateMedia({ reducedMotion: "reduce" });
  return s;
}

export const INSTALL_GUIDE_KEY_E2E = INSTALL_GUIDE_KEY;
/** [MB2-ZF2] fila 55: la MISMA constante que usa la sugerencia (`lib/ui-tier-suggest-constants.ts`, sin React, se importa
 *  desde Node). Antes era una copia del string: si cambiaba allá, la sugerencia tapaba lo que miden los specs `@desk`. */
export const TIER_SUGGEST_KEY_E2E = TIER_SUGGEST_KEY;

export type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };

/** Caja en coordenadas del viewport, redondeada a 0,5 px (Chromium da fracciones). */
export async function box(page: Page, selector: string): Promise<Box | null> {
  return page.evaluate((sel) => {
    const el = Array.from(document.querySelectorAll(sel)).find((e) => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const h = (n: number) => Math.round(n * 2) / 2;
    return { top: h(r.top), bottom: h(r.bottom), left: h(r.left), right: h(r.right), width: h(r.width), height: h(r.height) };
  }, selector);
}

/** Cuánto scrollea el DOCUMENTO (C-MB2-D: 0 en agenda, Recepción y sala), en vertical y horizontal. */
export async function documentOverflow(page: Page): Promise<{ y: number; x: number }> {
  return page.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    return { y: Math.max(0, se.scrollHeight - window.innerHeight), x: Math.max(0, se.scrollWidth - window.innerWidth) };
  });
}

/**
 * Un número medido (C-MB2-D, alto del hero…): va como anotación del test (reporte HTML) y por stdout con prefijo fijo,
 * así el integrador lo levanta del `list` sin abrir el reporte.
 */
export function measured(description: string): void {
  test.info().annotations.push({ type: "mb2-medida", description });
  console.log(`[mb2-medida] ${description}`);
}
