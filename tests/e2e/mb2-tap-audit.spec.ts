import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { ownerClient } from "../helpers/tenant-factory";
import {
  createMb2Tenant,
  deleteMb2Tenant,
  gotoSettled,
  MB2_VIEWPORTS,
  mb2Context,
  measureTapTargets,
  type Mb2Tenant,
  type TapTarget,
} from "./support/mb2";

/**
 * MB2-BASE (§33 §6, `tapTargetsUnder44`) · auditoría de targets táctiles < 44 px sobre las pantallas de trabajo del
 * staff, a 360, 390 y 768, en el consultorio denso de `support/mb2.ts` (3 profesionales, gente en la sala). Mide con
 * `measureTapTargets` (criterio de R-MB) y compara el CONTEO por ruta × ancho contra `mb2-tap-baseline.json`:
 *  - normal: falla si algún conteo SUBE (un botón nuevo de 32 px en la agenda es una regresión de MB2). Si baja, pasa
 *    y lo anota para regrabar;
 *  - `MB2_TAP_UPDATE=1`: mide y reescribe el baseline (solo las claves medidas en esta corrida; el resto queda). Lo
 *    regraba el integrador de cada ola de MB2, no cada sesión, para que dos sesiones no se pisen el JSON.
 * El total queda además con tope fijo en `tests/unit/mb2-tap-ratchet.test.ts`: solo puede bajar.
 *
 * Roles: la Titular (atiende, ve todo) en todas las rutas; la Secretaria en las que usa todo el día (Inicio, Día,
 * Recepción, Sala, Pacientes): la densidad de su agenda es la que manda (AGENTS §5).
 *
 * Los títulos NO llevan `@390`/`@tablet`/`@desk`: el spec fija su propio viewport y corre una sola vez, en `chromium`.
 */
const BASELINE_FILE = resolve(__dirname, "mb2-tap-baseline.json");
const UPDATE = process.env.MB2_TAP_UPDATE === "1";
const WIDTHS = [360, 390, 768] as const;

type Role = "titular" | "secretaria";
type Route = { id: string; role: Role; path: (fx: Mb2Tenant) => string };

type TapBaseline = {
  measuredAt: string;
  criterion: string;
  widths: number[];
  counts: Record<string, Record<string, number>>;
  totals: Record<string, number>;
  total: number;
};

const ROUTES: Route[] = [
  { id: "titular/dashboard", role: "titular", path: () => "/dashboard" },
  { id: "titular/agenda-dia", role: "titular", path: (f) => `/agenda?view=timeline&date=${f.today}` },
  { id: "titular/agenda-semana", role: "titular", path: (f) => `/agenda?view=week&date=${f.today}` },
  { id: "titular/agenda-mes", role: "titular", path: (f) => `/agenda?view=month&date=${f.today}` },
  { id: "titular/agenda-pro", role: "titular", path: (f) => `/agenda?view=practitioner&date=${f.today}` },
  { id: "titular/agenda-recepcion", role: "titular", path: (f) => `/agenda?view=reception&date=${f.today}` },
  { id: "titular/sala", role: "titular", path: () => "/sala" },
  { id: "titular/pacientes", role: "titular", path: () => "/pacientes" },
  { id: "titular/perfil-resumen", role: "titular", path: (f) => `/pacientes/${f.chartPatient.id}?tab=resumen` },
  { id: "titular/perfil-evoluciones", role: "titular", path: (f) => `/pacientes/${f.chartPatient.id}?tab=evoluciones` },
  { id: "titular/config-miagenda", role: "titular", path: () => "/configuracion?tab=mi-agenda" },
  { id: "titular/config-general", role: "titular", path: () => "/configuracion?tab=general" },
  { id: "titular/caja", role: "titular", path: () => "/caja" },
  { id: "secretaria/dashboard", role: "secretaria", path: () => "/dashboard" },
  { id: "secretaria/agenda-dia", role: "secretaria", path: (f) => `/agenda?view=timeline&date=${f.today}` },
  { id: "secretaria/agenda-recepcion", role: "secretaria", path: (f) => `/agenda?view=reception&date=${f.today}` },
  { id: "secretaria/sala", role: "secretaria", path: () => "/sala" },
  { id: "secretaria/pacientes", role: "secretaria", path: () => "/pacientes" },
];

function readBaseline(): TapBaseline | null {
  return existsSync(BASELINE_FILE) ? (JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as TapBaseline) : null;
}

function headSha(): string {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: __dirname, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "?";
  }
}

let fx: Mb2Tenant | null = null;
const measured: Record<string, Record<string, number>> = {};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const db = ownerClient();
  try {
    fx = await createMb2Tenant(db);
  } finally {
    await db.$disconnect();
  }
});

test.afterAll(async () => {
  const db = ownerClient();
  try {
    await deleteMb2Tenant(db, fx);
  } finally {
    await db.$disconnect();
  }
  if (!UPDATE || Object.keys(measured).length === 0) return;
  const prev = readBaseline();
  const counts: TapBaseline["counts"] = { ...(prev?.counts ?? {}) };
  for (const [id, byWidth] of Object.entries(measured)) counts[id] = { ...(counts[id] ?? {}), ...byWidth };
  const sorted = Object.fromEntries(Object.keys(counts).sort().map((k) => [k, counts[k]]));
  const totals: Record<string, number> = {};
  for (const byWidth of Object.values(sorted)) for (const [w, n] of Object.entries(byWidth)) totals[w] = (totals[w] ?? 0) + n;
  const next: TapBaseline = {
    measuredAt: `${new Date().toISOString().slice(0, 10)} · HEAD ${headSha()} · MB2_TAP_UPDATE=1`,
    criterion:
      "measureTapTargets (tests/e2e/support/mb2.ts): interactivos visibles de la página entera con alto o ancho < 44 px; " +
      "excluye [data-tap-exempt] y links inline en prosa. Criterio de R-MB (wip-20/mb2-relevamiento.md).",
    widths: [...WIDTHS],
    counts: sorted,
    totals,
    total: Object.values(totals).reduce((a, b) => a + b, 0),
  };
  writeFileSync(BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
});

for (const width of WIDTHS) {
  for (const route of ROUTES) {
    test(`[MB2-BASE] tapTargetsUnder44 · ${route.id} · ${width}px`, async ({ browser }, info) => {
      const user = route.role === "titular" ? fx!.owner : fx!.assistant;
      const s = await mb2Context(browser, user, MB2_VIEWPORTS[width]);
      try {
        await gotoSettled(s.page, route.path(fx!));
        const small: TapTarget[] = await measureTapTargets(s.page);
        (measured[route.id] ??= {})[String(width)] = small.length;
        // El detalle va al reporte (selector, rol, nombre, tamaño): lo que una sesión de MB2 necesita para arreglarlo.
        await info.attach("targets-chicos.json", { body: JSON.stringify(small, null, 2), contentType: "application/json" });
        if (UPDATE) return;
        const base = readBaseline()?.counts[route.id]?.[String(width)];
        expect(base, `${route.id} a ${width}: sin baseline (correr con MB2_TAP_UPDATE=1)`).toBeDefined();
        const detail = small.map((t) => `${t.width}×${t.height} ${t.role} ${t.selector} «${t.name}»`).join("\n");
        expect(small.length, `${route.id} a ${width}: subieron los targets < 44 px (baseline ${base})\n${detail}`).toBeLessThanOrEqual(base!);
        if (small.length < base!) info.annotations.push({ type: "mb2-tap-bajo", description: `${route.id}@${width}: ${base} → ${small.length}` });
      } finally {
        await s.ctx.close();
      }
    });
  }
}

/**
 * [MB2-BASE] 1024 con el modo tablet forzado (C-MB2-TIER): todavía no existe (lo trae MB2-W1, cookie `ks_ui`
 * `tier=tablet`). Queda preparado: cuando exista, se saca el `skip`, se pone la cookie en el contexto (`ctx.addCookies`)
 * y se mide igual que arriba con la clave `<ruta> · 1024t` (§33 §6: «1024 forzado»; C-MB2-T pide targets ≥ 44 también
 * en tablet).
 */
test.skip("[MB2-BASE] tapTargetsUnder44 a 1024 con el modo tablet forzado @tablet", async () => {});
