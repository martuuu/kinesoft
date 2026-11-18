import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { uniqueSuffix } from "../../helpers/tenant-factory";
import { LEGAL_VERSION } from "../../../lib/legal";
import { blockExternal } from "./plans";
import { addFakeUser } from "./pp-e2e-b";
import { ppOwnIp } from "./pp-e2e-a";
import { isServerActionRequest } from "./hold-action";
import { E2E_BASE_URL, E2E_PASSWORD } from "./e2e-constants.mjs";

/**
 * CF6d · QF-E2E-A (W4, §37.7 y Anexo D) · piezas de `cf6d-import.spec.ts` y `cf6d-portal.spec.ts`. Solo usa (no cambia)
 * helpers de otras tandas: `support/imp.ts` (consultorio del import), `support/hcr.ts` (centinela por cuerpos de
 * respuesta), `support/pp-e2e-a.ts` / `pp-e2e-b.ts` (IP propia, GoTrue falso, limpieza de cuentas del portal).
 *
 * Datos 100% sintéticos con el prefijo «Cfseisd» (apellidos) y `cf6d-` (emails / ids): nunca seeds ni `.docs/*.csv`.
 */

const AR = "America/Argentina/Buenos_Aires";

/** Texto único que no puede aparecer por casualidad en ninguna pantalla (la nota que se busca en el DOM y en la red). */
export const cf6dSentinel = (what: string) => `CF6D-NOTA-${what}-${randomUUID().slice(0, 8)}`;

/** `dd/mm` de Argentina (el sello «Editada por <nombre> · dd/mm» de C-QF-NOTE5). */
export function arDdMm(d: Date = new Date()): string {
  const [, m, dd] = new Intl.DateTimeFormat("en-CA", { timeZone: AR }).format(d).split("-");
  return `${dd}/${m}`;
}

/** `dd/mm/aaaa` de Argentina (el banner de «Ya importados», C-QF-IMP2). */
export function arDdMmYyyy(d: Date): string {
  const [y, m, dd] = new Intl.DateTimeFormat("en-CA", { timeZone: AR }).format(d).split("-");
  return `${dd}/${m}/${y}`;
}

/** CSV mínimo (RFC 4180: comillas dobles, `""` adentro, saltos dentro de comillas). Saca el BOM del reporte. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    out.push(row);
  }
  return out.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** El reporte del import como objetos por encabezado (`Fila`, `Resultado`, `Motivos`, `Con nota`…). */
export function reportRows(text: string): { header: string[]; rows: Record<string, string>[] } {
  const [header, ...rest] = parseCsv(text);
  return { header, rows: rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""]))) };
}

export async function readDownload(page: Page, click: () => Promise<void>): Promise<{ name: string; text: string }> {
  const wait = page.waitForEvent("download");
  await click();
  const d = await wait;
  const path = await d.path();
  return { name: d.suggestedFilename(), text: readFileSync(path!, "utf8") };
}

/** Cuenta los POST de server actions de la página (opcionalmente solo los de una ruta). `stop()` saca el listener. */
export function countActions(page: Page, pathPrefix?: string): { count: () => number; paths: () => string[]; stop: () => void } {
  const seen: string[] = [];
  const onReq = (req: import("@playwright/test").Request) => {
    if (!isServerActionRequest(req)) return;
    const p = new URL(req.url()).pathname;
    if (pathPrefix && !p.startsWith(pathPrefix)) return;
    seen.push(p);
  };
  page.on("request", onReq);
  return { count: () => seen.length, paths: () => [...seen], stop: () => page.off("request", onReq) };
}

// ── Portal: cuentas, invitación y el vigía de `role="alert"` ────────────────────────────────────────────────────────

export type Cf6dPortalUser = { id: string; email: string; password: string; fullName: string };

/**
 * Cuenta del portal con contraseña (sin Membership) en la base y en el GoTrue falso (`users.json`, que el server lee en
 * cada request). `terms`:
 *  - `none`: sin `PatientUserProfile` → la incorporación («Completá tus datos»);
 *  - `current`: incorporada con la versión vigente (entra directo);
 *  - `outdated`: aceptó OTRA versión → la re-aceptación («Actualizamos los Términos…», `portalLegalState` = outdated).
 * Se borra con `cleanupPp(db, …, [email])` de `support/pp-e2e-a.ts`.
 */
export async function createCf6dPortalUser(
  db: PrismaClient,
  o: { email: string; fullName: string; terms: "none" | "current" | "outdated"; firstName?: string; lastName?: string }
): Promise<Cf6dPortalUser> {
  const id = `test-user-cf6d-${uniqueSuffix()}`;
  const u: Cf6dPortalUser = { id, email: o.email.toLowerCase(), password: E2E_PASSWORD, fullName: o.fullName };
  await db.userProfile.create({ data: { id, email: u.email, fullName: u.fullName } });
  if (o.terms !== "none") {
    const version = o.terms === "current" ? LEGAL_VERSION : "2020-01-01";
    // Control positivo: una versión «vieja» igual a la vigente haría pasar la re-aceptación sin probarla.
    expect(version === LEGAL_VERSION, "versión vieja distinta de la vigente").toBe(o.terms === "current");
    await db.patientUserProfile.create({
      data: {
        userId: id,
        firstName: o.firstName ?? "Cuenta",
        lastName: o.lastName ?? "Cfseisd",
        termsVersion: version,
        termsAcceptedAt: new Date(),
      },
    });
  }
  addFakeUser(u);
  return u;
}

/**
 * Token de invitación del portal firmado como `makePortalInviteToken` con la clave del server del E2E
 * (`SUPABASE_SERVICE_ROLE_KEY = "e2e-service-key"` en `start-server.mjs`). Duplicado A PROPÓSITO del de
 * `pp-ui-auth.spec.ts` (no exportado): si cambia el formato, `/portal/vincular` dice «venció» y la spec cae en el primer
 * paso, no en silencio.
 */
export function cf6dInviteToken(o: { patientId: string; tenantId: string; email: string }, expSec = Math.floor(Date.now() / 1000) + 3 * 86400): string {
  const key = createHmac("sha256", "e2e-service-key").update("kinesoft:portal-invite:v1").digest();
  const e = createHash("sha256").update(o.email.trim().toLowerCase()).digest("hex");
  const payload = Buffer.from(JSON.stringify({ p: o.patientId, t: o.tenantId, e, x: expSec })).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}

export type AlertReport = { kind: "alert" | "busy"; text: string; ariaDisabled: string | null; at: number; path: string };

/**
 * El vigía del «error de 1 segundo» (C-QF-PORT, handoff «QF-PORT → QF-E2E-A» 2): un `MutationObserver` sobre todo el
 * documento + un sondeo cada 50 ms reportan a Node (binding, sobrevive a un cambio de documento) todo `[role="alert"]`
 * con texto y cada estado «Guardando…» del botón de enviar. Un `expect(...).toHaveCount(0)` NO alcanza: el aviso viejo
 * duraba ~1 s y un sondeo de Playwright se lo podía perder. Se instala en el contexto ANTES de abrir la página.
 * `arm()` / `disarm()` marcan la ventana que cuenta (entre el clic y la página de destino).
 */
export async function installAlertWatch(ctx: BrowserContext): Promise<{
  arm: () => void;
  disarm: () => void;
  alerts: () => AlertReport[];
  busy: () => AlertReport[];
  reset: () => void;
}> {
  let armed = false;
  const got: AlertReport[] = [];
  await ctx.exposeBinding("__cf6dReport", (_src, r: Omit<AlertReport, "at">) => {
    if (armed) got.push({ ...r, at: Date.now() });
  });
  await ctx.addInitScript(() => {
    // Sin dedupe en el navegador: un aviso que ya estaba antes de `arm()` y sigue después tiene que contar. Reporta en
    // cada barrido (los de antes de `arm()` los descarta Node).
    const w = window as unknown as { __cf6dReport?: (r: unknown) => void };
    const scan = () => {
      if (typeof w.__cf6dReport !== "function") return;
      document.querySelectorAll('[role="alert"]').forEach((el) => {
        const text = (el.textContent ?? "").trim();
        if (text) w.__cf6dReport!({ kind: "alert", text, ariaDisabled: null, path: location.pathname });
      });
      document.querySelectorAll('button[type="submit"]').forEach((el) => {
        const text = (el.textContent ?? "").trim();
        if (text === "Guardando…") {
          w.__cf6dReport!({ kind: "busy", text, ariaDisabled: el.getAttribute("aria-disabled"), path: location.pathname });
        }
      });
    };
    const start = () => {
      new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      setInterval(scan, 50);
      scan();
    };
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
  return {
    arm: () => {
      armed = true;
    },
    disarm: () => {
      armed = false;
    },
    alerts: () => got.filter((g) => g.kind === "alert"),
    busy: () => got.filter((g) => g.kind === "busy"),
    reset: () => {
      got.length = 0;
    },
  };
}

/** Contexto del portal (sin sesión, hora AR, IP propia, sin red externa) con el vigía puesto antes de abrir la página. */
export async function cf6dPortalContext(
  browser: Browser,
  vp: { width: number; height: number }
): Promise<{ ctx: BrowserContext; page: Page; watch: Awaited<ReturnType<typeof installAlertWatch>> }> {
  const ctx = await browser.newContext({
    baseURL: E2E_BASE_URL,
    storageState: { cookies: [], origins: [] },
    locale: "es-AR",
    timezoneId: AR,
    viewport: vp,
    hasTouch: vp.width < 900,
    extraHTTPHeaders: { "x-forwarded-for": ppOwnIp() },
    serviceWorkers: "block",
  });
  await blockExternal(ctx);
  const watch = await installAlertWatch(ctx);
  return { ctx, page: await ctx.newPage(), watch };
}

/** Login del portal con contraseña por el form real de /login; termina en cualquier `/portal…` (incorporación incluida). */
export async function cf6dPortalLogin(page: Page, u: Cf6dPortalUser, next = "/portal"): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel("Email").fill(u.email);
    await page.getByLabel("Contraseña", { exact: true }).fill(u.password);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await page.waitForURL((url) => url.pathname.startsWith("/portal") || url.searchParams.has("error"));
    const error = new URL(page.url()).searchParams.get("error");
    if (error === "rate_limited" && attempt === 0) {
      await page.waitForTimeout(61_000);
      continue;
    }
    expect(error, `login del portal de ${u.email}`).toBeNull();
    return;
  }
}

/** Sin scroll horizontal (C-MB2): ancho del documento ≤ ancho de la ventana (1 px de tolerancia por redondeo). */
export async function expectNoHorizontalScroll(page: Page, what: string): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${what}: sin scroll horizontal`).toBeLessThanOrEqual(1);
}
