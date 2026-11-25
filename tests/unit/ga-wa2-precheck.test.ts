/**
 * GA · WA2 · W0a · sesión WA2-MIG (25-nov): lo del precheck de M42c que no necesita base. Las consultas las prueba
 * `tests/integration/ga-wa2-precheck.test.ts` contra el Docker.
 *   [GA-WA2-PRE1] M42c va en PENDING justo después de M42b, con el sha256 del archivo y un timestamp posterior.
 *   [GA-WA2-PRE2] las definiciones del precheck cubren EXACTAMENTE lo que crea, borra y reemplaza el archivo (columnas, CHECK,
 *                 FK, índices, valores de enum) y el CHECK de temas es el espejo de `TICKET_TOPICS`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  M42_CHECK_DEFS,
  M42C_CHECK_DEFS,
  M42C_CHECKS,
  M42C_COLUMNS,
  M42C_ENUMS,
  M42C_FK_DEFS,
  M42C_INDEX_DEFS,
  M42C_NEW_CHECKS,
  M42C_NEW_ENUM_VALUES,
  M42C_NEW_INDEXES,
  M42C_OLD_INDEX,
  M42C_OLD_INDEX_DEF,
  M42C_REPLACED_TOPIC_DEF,
  PENDING_MIGRATIONS,
} from "@/scripts/lib/prod-precheck-core";
import { TICKET_TOPICS } from "@/lib/support-ticket-sources";

const DIR = path.join(process.cwd(), "prisma", "migrations");
const NAME = "20261125130000_ga_wa2_whatsapp_v2";
const raw = readFileSync(path.join(DIR, NAME, "migration.sql"), "utf8");
const sql = raw.replace(/--[^\n]*/g, "");

describe("[GA-WA2-PRE] precheck de M42c (sin base)", () => {
  it("[GA-WA2-PRE1] M42c va en PENDING justo después de M42b, con el sha256 del archivo y un timestamp posterior", () => {
    const at = PENDING_MIGRATIONS.findIndex((m) => m.key === "M42c");
    expect(at).toBeGreaterThan(0);
    expect(PENDING_MIGRATIONS[at - 1].key).toBe("M42b");
    expect(PENDING_MIGRATIONS[at].name).toBe(NAME);
    expect(PENDING_MIGRATIONS[at].name > PENDING_MIGRATIONS[at - 1].name).toBe(true);
    expect(PENDING_MIGRATIONS[at].sha256).toBe(createHash("sha256").update(raw).digest("hex"));
  });

  it("[GA-WA2-PRE2] las definiciones cubren EXACTAMENTE lo que el archivo crea, borra y reemplaza; el CHECK de temas = TICKET_TOPICS", () => {
    // Columnas: las 3 de WhatsAppAccount y las 4 de Tenant, con su tabla.
    const added = [...sql.matchAll(/ALTER TABLE "(\w+)"([^;]*);/g)].flatMap(([, t, body]) =>
      [...body.matchAll(/ADD COLUMN "(\w+)"/g)].map((m) => `${t}.${m[1]}`)
    );
    expect(added.sort()).toEqual([...M42C_COLUMNS].sort());
    // CHECK: los 3 nuevos + el de temas, que se recrea (DROP + ADD con el mismo nombre).
    const checks = [...sql.matchAll(/ADD CONSTRAINT "(\w+)" CHECK/g)].map((m) => m[1]).sort();
    expect(checks).toEqual([...M42C_CHECKS].sort());
    expect([...M42C_NEW_CHECKS].sort()).toEqual(checks.filter((n) => n !== "SupportThread_topic_check"));
    expect([...sql.matchAll(/DROP CONSTRAINT "(\w+)"/g)].map((m) => m[1])).toEqual(["SupportThread_topic_check"]);
    // FK: la compuesta nueva (la de tenantId es de M15 y sigue).
    expect([...sql.matchAll(/ADD CONSTRAINT "(\w+)" FOREIGN KEY/g)].map((m) => m[1])).toEqual(["WhatsAppAccount_practitioner_tenant_fkey"]);
    expect(Object.keys(M42C_FK_DEFS).sort()).toEqual(["WhatsAppAccount_practitioner_tenant_fkey", "WhatsAppAccount_tenantId_fkey"]);
    // Índices: los 3 nuevos están en la lista exacta; el borrado no, y es el único DROP INDEX.
    const created = [...sql.matchAll(/CREATE (?:UNIQUE )?INDEX "(\w+)"/g)].map((m) => m[1]).sort();
    expect(created).toEqual([...M42C_NEW_INDEXES].sort());
    for (const n of created) expect(Object.keys(M42C_INDEX_DEFS), n).toContain(n);
    expect([...sql.matchAll(/DROP INDEX "(\w+)"/g)].map((m) => m[1])).toEqual([M42C_OLD_INDEX]);
    expect(Object.keys(M42C_INDEX_DEFS)).not.toContain(M42C_OLD_INDEX);
    expect(M42C_OLD_INDEX_DEF).toContain(`"${M42C_OLD_INDEX}"`);
    // phone/waba de M15 siguen globales (D-WA2-2): están en la lista exacta, sin tenantId.
    expect(M42C_INDEX_DEFS.WhatsAppAccount_phone_live_key).toContain(`("phoneNumberId") WHERE`);
    expect(M42C_INDEX_DEFS.WhatsAppAccount_waba_live_key).toContain(`("wabaId") WHERE`);
    // Enum: los 4 ADD VALUE = los 2 valores nuevos en los 2 enums, que en la lista exacta van al final.
    const values = [...sql.matchAll(/ALTER TYPE "(\w+)" ADD VALUE IF NOT EXISTS '(\w+)'/g)].map((m) => `${m[1]}.${m[2]}`).sort();
    expect(values).toEqual(Object.keys(M42C_ENUMS).flatMap((t) => M42C_NEW_ENUM_VALUES.map((v) => `${t}.${v}`)).sort());
    for (const labels of Object.values(M42C_ENUMS)) expect(labels.slice(-2)).toEqual([...M42C_NEW_ENUM_VALUES]);
    // El CHECK de temas: el reemplazado es el de M42 y el nuevo, su superset con los temas del espejo TS (mismo orden).
    expect(M42C_REPLACED_TOPIC_DEF).toBe(M42_CHECK_DEFS.SupportThread_topic_check);
    expect(M42C_CHECK_DEFS.SupportThread_topic_check).toBe(
      `CHECK (((topic IS NULL) OR (topic = ANY (ARRAY[${TICKET_TOPICS.map((t) => `'${t}'::text`).join(", ")}]))))`
    );
    expect(sql).toContain(`"topic" IN (${TICKET_TOPICS.map((t) => `'${t}'`).join(",")})`);
  });
});
