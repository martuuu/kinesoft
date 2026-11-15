/**
 * CZ-SEC (§35.4 nota (b)) · guard estático de soporte en solo lectura sobre lo archivable de BC4 (decisión 11 del
 * 15-nov). El comportamiento real (soporte → copy de solo lectura sin escribir) lo prueba `[CZ-SEC1]` en
 * tests/integration/cz-sec.test.ts; esto corta en el CI que alguien vuelva a sumar a la allowlist una action de
 * archivar/restaurar de BC4 (Archivados: `archivedAt`), o que envuelva `archiveMember` en `withSupportWritable` de nuevo.
 *
 * Fuera a propósito: `archiveLocation`/`restoreLocation`/`archiveRoom`/`restoreRoom` siguen en la lista. Son el
 * «Inactiva» de Sedes y Salas de C-BO4 (`active = false`, anterior a BC4 y fuera de Archivados); el contrato de CZ-SEC
 * saca solo `#archiveMember` (hallazgo CZ-SEC-H1 para Martin).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SUPPORT_WRITABLE_ACTIONS } from "@/lib/support-writable";

const ROOT = join(__dirname, "..", "..");

describe("[CZ-SEC5] soporte no archiva ni restaura lo de Archivados (BC4)", () => {
  it("ninguna action de archivar/restaurar de BC4 está en SUPPORT_WRITABLE_ACTIONS", () => {
    for (const name of [
      "lib/invitations.ts#archiveMember",
      "lib/invitations.ts#removeMember",
      "lib/services.ts#archiveService",
      "lib/insurers.ts#archiveInsurer",
      "lib/practitioner-schedule.ts#archiveException",
      "lib/archive.ts#restoreArchived",
    ]) {
      expect(SUPPORT_WRITABLE_ACTIONS.has(name), name).toBe(false);
    }
  });

  it("archiveMember queda solo con withReadOnlyResult (sin withSupportWritable)", () => {
    const src = readFileSync(join(ROOT, "lib/invitations.ts"), "utf8");
    const at = src.indexOf("export async function archiveMember(");
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf("\n}\n", at));
    expect(body).toContain("withReadOnlyResult(() => archiveMemberImpl(...args))");
    expect(body).not.toContain("withSupportWritable");
  });
});
