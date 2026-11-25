/**
 * GA · corrida 6 · W0 · sesión C6-MIG (21-nov): lo del precheck de M41 / M42 / M42b que no necesita base. Las consultas las
 * fija `tests/integration/ga-c6-precheck.test.ts` contra el Docker.
 *
 * Por qué: el precheck lleva listas y definiciones LITERALES (corre con `tsx` fuera de Next y es la foto de ESTA salida). Si
 * alguien cambia el SQL de una migración y no el precheck (o al revés), el `--post` del día del push daría FAIL falso o, peor,
 * PASS sobre algo distinto; si alguien saca `v` de `RESERVED_SLUGS`, `pre.SIT.reservedSlugs` buscaría un slug que el código ya
 * no reserva.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatPrecheckTable,
  M22_NEW_RESERVED_SLUGS,
  M41_CHECK_DEFS,
  M41_INDEX_DEFS,
  M41_SEED,
  M41_TRIGGER_DEFS,
  M42_CHECK_DEFS,
  M42_EXISTING_CHECKS,
  M42_INDEX_DEFS,
  M42_PARTIAL_INDEXES,
  PENDING_MIGRATIONS,
  SIT_NEW_RESERVED_SLUGS,
  WEB_NEW_RESERVED_SLUGS,
  type CheckRow,
} from "@/scripts/lib/prod-precheck-core";
import { RESERVED_SLUGS, SLUG_RE } from "@/lib/onboarding-logic";

const DIR = path.join(process.cwd(), "prisma", "migrations");
const read = (name: string) => readFileSync(path.join(DIR, name, "migration.sql"), "utf8");
const M41 = "20261123120000_ga_planes_oferta";
const M42 = "20261124120000_ga_sitio_niveles";
const M42B = "20261125120000_ga_sesiones_revocadas";
/** Nombres de CONSTRAINT … CHECK del archivo (fuera de los comentarios). */
const checkNames = (sql: string) =>
  [...sql.replace(/--[^\n]*/g, "").matchAll(/CONSTRAINT "([A-Za-z_]+)"\s+CHECK/g)].map((m) => m[1]).sort();

describe("[GA-C6-PRE] precheck de M41 · M42 · M42b (sin base)", () => {
  it("[GA-SIT-PRE3] la lista literal es `v`, está dentro de RESERVED_SLUGS y fuera de las de M22 y WEB; no pasa SLUG_RE (solo un alias o un slug viejo la pueden tener)", () => {
    expect([...SIT_NEW_RESERVED_SLUGS]).toEqual(["v"]);
    for (const s of SIT_NEW_RESERVED_SLUGS) {
      expect(RESERVED_SLUGS.has(s), s).toBe(true);
      expect((M22_NEW_RESERVED_SLUGS as readonly string[]).includes(s), s).toBe(false);
      expect((WEB_NEW_RESERVED_SLUGS as readonly string[]).includes(s), s).toBe(false);
      expect(SLUG_RE.test(s), s).toBe(false);
    }
  });

  it("[GA-C6-PRE1] M41, M42 y M42b son las 3 últimas pendientes, en orden de timestamp, con el sha256 del archivo", () => {
    // GA WA2 (WA2-MIG) suma M42c detrás de M42b: las tres de GA corrida 6 se fijan por posición desde M40, no por la cola.
    const at = PENDING_MIGRATIONS.findIndex((m) => m.key === "M41");
    const tail = PENDING_MIGRATIONS.slice(at, at + 3);
    expect(tail.map((m) => m.key)).toEqual(["M41", "M42", "M42b"]);
    expect(tail.map((m) => m.name)).toEqual([M41, M42, M42B]);
    expect(PENDING_MIGRATIONS[at - 1].key).toBe("M40");
    for (const m of tail) expect(m.sha256, m.key).toBe(createHash("sha256").update(readFileSync(path.join(DIR, m.name, "migration.sql"))).digest("hex"));
  });

  it("[GA-C6-PRE2] las definiciones del precheck cubren EXACTAMENTE los CHECK, índices y triggers que crean los archivos", () => {
    const m41 = read(M41);
    const m42 = read(M42);
    expect(Object.keys(M41_CHECK_DEFS).sort()).toEqual(checkNames(m41));
    expect(Object.keys(M42_CHECK_DEFS).sort()).toEqual(checkNames(m42));
    expect([...M42_EXISTING_CHECKS].sort()).toEqual(["Location_arrivalNote_check", "Practitioner_bio_check", "SupportThread_topic_check"]);
    // Índices: los CREATE [UNIQUE] INDEX del archivo + una PK por tabla nueva.
    const idx = (sql: string) => [...sql.matchAll(/CREATE (?:UNIQUE )?INDEX "([A-Za-z_]+)"/g)].map((m) => m[1]);
    const pks = (sql: string) => [...sql.matchAll(/CONSTRAINT "([A-Za-z_]+_pkey)" PRIMARY KEY/g)].map((m) => m[1]);
    expect(Object.keys(M41_INDEX_DEFS).sort()).toEqual([...idx(m41), ...pks(m41)].sort());
    expect(Object.keys(M42_INDEX_DEFS).sort()).toEqual([...idx(m42), ...pks(m42)].sort());
    expect([...M42_PARTIAL_INDEXES].sort()).toEqual(["TenantSiteGrant_live_key", "TenantSiteImage_single_key"]);
    expect(Object.keys(M41_TRIGGER_DEFS).sort()).toEqual([...m41.matchAll(/CREATE TRIGGER "([A-Za-z_]+)"/g)].map((m) => m[1]).sort());
    // M42b no crea nada que el precheck tenga que listar (solo la columna).
    expect(read(M42B)).not.toMatch(/CONSTRAINT|CREATE INDEX|CREATE TRIGGER/);
  });

  it("[GA-C6-PRE3] la siembra que informa post.M41.seed es la del archivo: 15 % (decisión de Martin del 21-nov), $ 149.000, etapa «lista», oferta prendida en Consultorio y Clínica", () => {
    const m41 = read(M41);
    expect(M41_SEED).toEqual({ annualDiscountPct: 15, sitePriceCents: 14900000, annualPublic: false, launchEnabled: true, launchPlans: ["CONSULTORIO", "CLINICA"] });
    expect(m41).toContain(`"annualDiscountPct" INTEGER NOT NULL DEFAULT 15,`);
    expect(m41).toContain(`"sitePriceCents"    INTEGER NOT NULL DEFAULT 14900000,`);
    expect(m41).toContain(`"annualPublic"      BOOLEAN NOT NULL DEFAULT false,`);
    expect(m41).toContain(`"launchPlans"       TEXT[] NOT NULL DEFAULT ARRAY['CONSULTORIO','CLINICA']::TEXT[],`);
    expect(m41).toContain(`INSERT INTO "SaasOfferConfig" ("id") VALUES ('default');`);
    // Los días de prueba NO se tocan en la migración (los confirma Martin desde Plataforma › Precios).
    expect(m41.replace(/--[^\n]*/g, "")).not.toMatch(/UPDATE "|"SaasPlanConfig" SET|"trialDays" =/);
  });

  it("[GA-C6-PRE4] la tabla impresa pone `SIT` en un bloque propio después de WEB, sin partir Base", () => {
    const row = (id: string, group: string, status: CheckRow["status"] = "PASS"): CheckRow => ({ id, group, title: id, status, detail: "-" });
    const out = formatPrecheckTable({
      mode: "pre",
      failed: true,
      rows: [
        row("pre.server.version", "base"),
        row("pre.state.M41", "M41"),
        row("pre.state.M42b", "M42b"),
        row("pre.SIT.reservedSlugs", "SIT", "FAIL"),
        row("pre.WEB.reservedSlugs", "WEB"),
        row("pre.activity.longTx", "base"),
      ],
    });
    const headers = out.split("\n").filter((l) => l.startsWith("── "));
    expect(headers).toEqual(["── Base ──", "── M41 ──", "── M42b ──", "── WEB ──", "── SIT ──"]);
    const lines = out.split("\n");
    expect(lines.indexOf("[FAIL] pre.SIT.reservedSlugs")).toBe(lines.indexOf("── SIT ──") + 1);
  });
});
