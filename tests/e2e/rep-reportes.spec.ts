import ExcelJS from "exceljs";
import { expect, test } from "@playwright/test";
import type { PrismaClient } from "@prisma/client";
import { ownerClient } from "../helpers/tenant-factory";
import { REPORT_BLOCK_TITLES } from "../../lib/reports/report-types";
import { REPORTS_COPY } from "../../components/reportes/report-view-logic";
import { createImpTenant, deleteImpTenant, impLogin, type ImpTenant, type ImpUser } from "./support/imp";

/**
 * BC1 · IMP-E2E (W4, handoff «REP-U (W3) → E2E (W4)» y «INT-W3 → Para W4/Z» REP-PERF 3) · `/reportes` en la matriz de
 * planes: desde BC1 (C-REP6, decisión 14) el módulo está en TODAS las verticales y planes, así que se abre en General y
 * en Kinesiología con Titular, Profesional y Secretaria. Por rol (C-REP1/C-REP2, decisión 12):
 *   - Titular: vista de equipo con plata → los 4 bloques a nivel 2.
 *   - Profesional: «Tus números» (Ingresos y caja + Por cobrar) y «Consultorio» (Turnos + Pacientes) a nivel 3.
 *   - Secretaria: vista de equipo SIN plata → sin «Ingresos y caja» (ni el bloque ni su hoja del Excel).
 * «Descargar Excel» (botón: pide `/api/reportes/export?…` con `fetch`) baja un .xlsx que ExcelJS abre, con una hoja por
 * bloque visible.
 *
 * Consultorios propios (plan Consultorio, el que tiene Secretaria) armados con la factory: nunca seeds.
 */
type Role = "titular" | "profesional" | "secretaria";

const ALL_BLOCKS = [REPORT_BLOCK_TITLES.money, REPORT_BLOCK_TITLES.bookings, REPORT_BLOCK_TITLES.patients, REPORT_BLOCK_TITLES.receivables];

const EXPECT: Record<Role, { description: string; h2: string[]; h3: string[]; absent: string[]; sheets: string[] }> = {
  titular: {
    description: REPORTS_COPY.description.teamMoney,
    h2: ALL_BLOCKS,
    h3: [],
    absent: [REPORTS_COPY.ownGroup],
    sheets: ALL_BLOCKS,
  },
  profesional: {
    description: REPORTS_COPY.description.practitioner,
    h2: [REPORTS_COPY.ownGroup, REPORTS_COPY.clinicGroup],
    h3: ALL_BLOCKS,
    absent: [],
    sheets: [REPORT_BLOCK_TITLES.money, REPORT_BLOCK_TITLES.receivables, REPORT_BLOCK_TITLES.bookings, REPORT_BLOCK_TITLES.patients],
  },
  secretaria: {
    description: REPORTS_COPY.description.teamNoMoney,
    h2: [REPORT_BLOCK_TITLES.bookings, REPORT_BLOCK_TITLES.patients, REPORT_BLOCK_TITLES.receivables],
    h3: [],
    absent: [REPORT_BLOCK_TITLES.money, REPORTS_COPY.ownGroup],
    sheets: [REPORT_BLOCK_TITLES.bookings, REPORT_BLOCK_TITLES.patients, REPORT_BLOCK_TITLES.receivables],
  },
};

test.describe("[REP-E2E] /reportes en la matriz de planes", () => {
  test.setTimeout(120_000);
  let db: PrismaClient;
  const tenants: Record<"general" | "kine", ImpTenant | null> = { general: null, kine: null };

  test.beforeAll(async () => {
    db = ownerClient();
    tenants.general = await createImpTenant(db, { saasPlan: "CONSULTORIO", vertical: "GENERAL", roles: ["pro", "assistant"] });
    tenants.kine = await createImpTenant(db, { saasPlan: "CONSULTORIO", vertical: "KINESIOLOGY", roles: ["pro", "assistant"] });
  });

  test.afterAll(async () => {
    await deleteImpTenant(db, tenants.general);
    await deleteImpTenant(db, tenants.kine);
    await db?.$disconnect();
  });

  for (const vertical of ["general", "kine"] as const) {
    for (const role of ["titular", "profesional", "secretaria"] as const) {
      test(`[REP-E2E] ${vertical === "general" ? "General" : "Kine"} · ${role}: bloques del rol y «Descargar Excel» abre`, async ({ browser }) => {
        const fx = tenants[vertical]!;
        const u: ImpUser = role === "titular" ? fx.owner : role === "profesional" ? fx.pro! : fx.assistant!;
        const want = EXPECT[role];
        const { ctx, page } = await impLogin(browser, u);
        try {
          // El menú lleva a Reportes (ya no rebota a /dashboard en General: C-REP6).
          await page.goto("/dashboard");
          await page.getByRole("complementary", { name: "Navegación principal" }).getByRole("link", { name: "Reportes" }).click();
          await expect(page).toHaveURL(/\/reportes(\?|$)/);
          await expect(page.getByRole("heading", { level: 1, name: REPORTS_COPY.title })).toBeVisible();
          await expect(page.getByText(want.description)).toBeVisible();
          for (const h of want.h2) await expect(page.getByRole("heading", { level: 2, name: h, exact: true })).toBeVisible();
          for (const h of want.h3) await expect(page.getByRole("heading", { level: 3, name: h, exact: true })).toBeVisible();
          for (const h of want.absent) await expect(page.getByRole("heading", { name: h, exact: true })).toHaveCount(0);
          // Ningún bloque roto (statement_timeout / error se muestran como «No pudimos armar …»).
          await expect(page.getByText(/No pudimos armar/)).toHaveCount(0);

          // Desde `db940a4c` «Descargar Excel» es un `DownloadButton` (`fetch` + blob, «Preparando…» y el error en
          // castellano), no un `<a href>`: no hay `href` que leer. Se afirma lo mismo por el efecto: el clic pide
          // `/api/reportes/export?…` y baja el archivo (patrón `readDownload` de `imp-importar.spec.ts`).
          const btn = page.getByRole("button", { name: REPORTS_COPY.download });
          const req = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/reportes/export" && new URL(r.url()).search.length > 1);
          const wait = page.waitForEvent("download");
          await btn.click();
          await req;
          const dl = await wait;
          expect(dl.suggestedFilename()).toMatch(/^reporte-\d{4}-\d{2}-\d{2}-a-\d{4}-\d{2}-\d{2}\.xlsx$/);
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.readFile((await dl.path())!);
          const names = wb.worksheets.map((w) => w.name);
          expect(names).toEqual(want.sheets);
          for (const ws of wb.worksheets) expect(ws.rowCount, ws.name).toBeGreaterThan(0);
        } finally {
          await ctx.close();
        }
      });
    }
  }
});
