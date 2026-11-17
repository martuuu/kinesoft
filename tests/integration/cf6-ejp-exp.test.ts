/**
 * CF6a · EJP-EXP (W2) · el export completo del consultorio lleva autor y audiencia de los ejercicios propios
 * (ADR-053; `wip-20/cf6-design-a.md` §A.4).
 *
 * Contrato (literal de §A.4):
 *   - C-EJP11 · export. `customExercises` suma `createdById` y `audience` (`lib/tenant-export-logic.ts:233-239`). El
 *     lector sigue trayendo todos (`tenant-export-internal.ts:155`).
 *   - Default D-CF6-A21: el soporte de Plataforma no ve privados en la app; el export completo SÍ trae los «Solo yo» de
 *     todos (es la salida de los datos del consultorio entero, como la HC completa de BC2).
 *
 *   [CF6-EJP-EXP1] el export del Titular incluye el «Solo yo» de un Profesional (y el propio, y uno de «Todo el
 *                  consultorio») con su `audience` y su `createdById`; las columnas son exactamente las de la allowlist
 *                  (sin `tenantId`); nada de otro consultorio (B tiene su propio «Solo yo»).
 *
 * Símbolo REAL: el route handler `GET /api/consultorio/export` (sesión, OWNER, stream). Se mockea solo la sesión
 * (`asUser`) y lo de integration-setup. Fixtures por el owner. Corre en los 3 roles (`:owner` = BYPASSRLS = prod: ahí
 * el `where: { tenantId }` a mano del lector es la única barrera).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { cookies } from "next/headers";
import type { PrismaClient } from "@prisma/client";
import { GET as exportTenant } from "@/app/api/consultorio/export/route";
import { EXPORT_FIELDS } from "@/lib/tenant-export-logic";
import { __rateLimitInternals } from "@/lib/rate-limit";
import { asUser } from "@/tests/helpers/actor";
import {
  ownerClient,
  createEphemeralTenant,
  addPractitioner,
  uniqueSuffix,
  type EphemeralTenant,
} from "@/tests/helpers/tenant-factory";

// Mismo criterio que tenant-export.test.ts: el step-up de la 2FA de Plataforma no es lo que se prueba acá.
vi.mock("@/lib/two-factor-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/two-factor-step-up")>()),
  requireStepUp: async () => {},
}));

const RUN = process.env.INTEGRATION === "1";
const URL_ = "http://localhost/api/consultorio/export";

type ExportJson = {
  data: Record<string, Array<Record<string, unknown>>>;
  manifest: { counts: Record<string, number>; tenant: { id: string } };
};

describe.skipIf(!RUN)("CF6-EJP-EXP · export completo con autor y audiencia de los ejercicios", () => {
  let db: PrismaClient;
  let A: EphemeralTenant;
  let B: EphemeralTenant;
  let P: { userId: string; practitionerId: string };
  const ex: { privP: string; privOwner: string; tenantP: string; privB: string } = {
    privP: "",
    privOwner: "",
    tenantP: "",
    privB: "",
  };

  const mk = (t: EphemeralTenant, audience: "AUTHOR" | "TENANT", createdById: string, tag: string) =>
    db.exercise
      .create({
        data: {
          tenantId: t.tenantId,
          slug: `ejp-exp-${tag}-${uniqueSuffix()}`.toLowerCase(),
          name: `EJP-EXP ${tag}`,
          audience,
          createdById,
        },
        select: { id: true },
      })
      .then((r) => r.id);

  beforeAll(async () => {
    db = ownerClient();
    A = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    B = await createEphemeralTenant(db, { saasPlan: "CONSULTORIO" });
    P = await addPractitioner(db, A);
    ex.privP = await mk(A, "AUTHOR", P.userId, "priv-p");
    ex.privOwner = await mk(A, "AUTHOR", A.userId, "priv-owner");
    ex.tenantP = await mk(A, "TENANT", P.userId, "tenant-p");
    ex.privB = await mk(B, "AUTHOR", B.userId, "priv-b");
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    for (const t of [A, B]) await t?.cleanup();
    await db.$disconnect();
  });

  beforeEach(() => {
    cookies().delete("kine_tenant");
    __rateLimitInternals.reset();
  });

  it("[CF6-EJP-EXP1] el export del Titular incluye el «Solo yo» de un Profesional con su audience y createdById; nada de B", async () => {
    asUser(A.userId);
    const res = await exportTenant(new Request(URL_));
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = JSON.parse(text) as ExportJson;
    expect(json.manifest.tenant.id).toBe(A.tenantId);

    const rows = json.data.customExercises;
    const byId = Object.fromEntries(rows.map((r) => [r.id as string, r]));
    // El lector trae TODOS los propios (C-EJP11): también el privado de P, que el Titular no creó.
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set([ex.privP, ex.privOwner, ex.tenantP]));
    expect(json.manifest.counts.customExercises).toBe(3);
    expect(byId[ex.privP]).toMatchObject({ audience: "AUTHOR", createdById: P.userId, name: "EJP-EXP priv-p" });
    expect(byId[ex.privOwner]).toMatchObject({ audience: "AUTHOR", createdById: A.userId });
    expect(byId[ex.tenantP]).toMatchObject({ audience: "TENANT", createdById: P.userId });

    // Exactamente la allowlist (ni `tenantId` ni una columna nueva que se cuele sola).
    for (const r of rows) expect(Object.keys(r).sort()).toEqual([...EXPORT_FIELDS.customExercises].sort());
    // El autor se cruza con el equipo exportado (id opaco, como `auditEvents.actorId`).
    expect(json.data.team.map((m) => m.userId)).toContain(P.userId);

    // Nada de B: ni su privado ni su autor.
    expect(text).not.toContain(ex.privB);
    expect(text).not.toContain("EJP-EXP priv-b");
  });
});
