/**
 * BC2 W3 · U-VIS · lógica pura de `components/clinical-share/*` (C-HCR5, D-HCR-2, D-HCR-7). Sin red ni React: lo que
 * deciden los componentes (a quién se manda, qué ve el chip, cuándo se pregunta dos veces) se prueba acá.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import {
  CLINICAL_SHARE_COPY,
  PRIVATE_VISIBILITY,
  recordShareState,
  revokeAllFlow,
  selectableRecipients,
  shareChipLabel,
  visibilityGranteeIds,
} from "@/components/clinical-share/logic";
import type { ClinicalGrantDTO } from "@/components/clinical-share/types";

const ana = { practitionerId: "p-ana", name: "Ana López" };
const beto = { practitionerId: "p-beto", name: "Beto Ruiz" };
const caro = { practitionerId: "p-caro", name: "Caro Paz" };
const ME = "p-me";

function grant(over: Partial<ClinicalGrantDTO> & Pick<ClinicalGrantDTO, "id" | "scope" | "grantee">): ClinicalGrantDTO {
  return {
    source: "MANUAL",
    authorPractitionerId: ME,
    noteId: null,
    fileId: null,
    programId: null,
    createdAt: "2026-11-13T12:00:00.000Z",
    ...over,
  };
}

describe("[HCR-UVIS1] «Solo yo» es el default y no manda a nadie", () => {
  it("[HCR-UVIS1] private → []; shared deduplica, limpia vacíos; shared vacío = privado", () => {
    expect(PRIVATE_VISIBILITY).toEqual({ mode: "private" });
    expect(visibilityGranteeIds(PRIVATE_VISIBILITY)).toEqual([]);
    expect(visibilityGranteeIds({ mode: "shared", practitionerIds: ["p-ana", "p-ana", " ", "p-beto"] })).toEqual([
      "p-ana",
      "p-beto",
    ]);
    expect(visibilityGranteeIds({ mode: "shared", practitionerIds: [] })).toEqual([]);
  });
});

describe("[HCR-UVIS2] cruzar los grants del paciente con UN registro", () => {
  const grants = [
    grant({ id: "g1", scope: "NOTE", noteId: "n1", grantee: ana }),
    grant({ id: "g2", scope: "NOTE", noteId: "n2", grantee: beto }),
    grant({ id: "g3", scope: "FILE", fileId: "n1", grantee: caro }),
    grant({ id: "g4", scope: "AUTHOR", grantee: ana }),
    grant({ id: "g5", scope: "AUTHOR", grantee: caro, authorPractitionerId: "p-otro" }),
    grant({ id: "g6", scope: "PLAN", programId: "pl1", grantee: beto }),
  ];
  it("[HCR-UVIS2] ficha n1: su grant + el atajo de SU autor; sin repetir en el chip", () => {
    const s = recordShareState(grants, "NOTE", "n1", ME);
    expect(s.recordGrants.map((g) => g.id)).toEqual(["g1"]);
    expect(s.viaAuthor).toEqual([ana]);
    expect(s.grantees).toEqual([ana]);
  });
  it("[HCR-UVIS2] archivo n1 no se mezcla con la ficha n1; el atajo de otro autor no cuenta", () => {
    const s = recordShareState(grants, "FILE", "n1", ME);
    expect(s.recordGrants.map((g) => g.id)).toEqual(["g3"]);
    expect(s.grantees.map((p) => p.practitionerId).sort()).toEqual(["p-ana", "p-caro"]);
  });
  it("[HCR-UVIS2] autor desconocido (archivo sin autor): sin atajo", () => {
    expect(recordShareState(grants, "NOTE", "n2", null).viaAuthor).toEqual([]);
  });
});

describe("[HCR-UVIS3] destinatarios: los del server, nunca el autor", () => {
  it("[HCR-UVIS3] saca al autor, deduplica y ordena por nombre", () => {
    const list = selectableRecipients([caro, ana, { practitionerId: ME, name: "Yo" }, ana, beto], ME);
    expect(list.map((p) => p.practitionerId)).toEqual(["p-ana", "p-beto", "p-caro"]);
  });
  it("[HCR-UVIS3] sin autor no inventa nada", () => {
    expect(selectableRecipients([ana], null)).toEqual([ana]);
  });
});

describe("[HCR-UVIS4] chip y copy en voseo, sin jerga", () => {
  it("[HCR-UVIS4] «Solo yo» / «Compartida con 2» / «Compartido con 1»", () => {
    expect(shareChipLabel(0)).toBe("Solo yo");
    expect(shareChipLabel(2)).toBe("Compartida con 2");
    expect(shareChipLabel(1, "FILE")).toBe("Compartido con 1");
    expect(shareChipLabel(3, "PLAN")).toBe("Compartido con 3");
    expect(shareChipLabel(1, "HC")).toBe("Compartida con 1");
  });
  it("[HCR-UVIS4] el copy visible no dice «HC» ni «grant»", () => {
    const texts: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") texts.push(v);
      else if (typeof v === "function") {
        const out = (v as (...a: unknown[]) => unknown)("Ana", 2, "NOTE");
        walk(out);
      } else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(CLINICAL_SHARE_COPY);
    expect(texts.length).toBeGreaterThan(10);
    for (const t of texts) {
      expect(t).not.toMatch(/\bHC\b|grant|permiso AUTHOR|scope/i);
    }
    expect(CLINICAL_SHARE_COPY.fileWarning).toBe(
      "Una vez compartido, el archivo no se puede borrar: queda en la historia clínica."
    );
  });
});

describe("[HCR-UVIS5] «Dejar de compartir todo» (D-HCR-2): confirma ANTES, corta el atajo y OFRECE los de a uno", () => {
  it("[HCR-UVIS5] cancelar la primera pregunta no llama a nada", async () => {
    const revoke = vi.fn();
    const out = await revokeAllFlow({ name: "Ana", confirm: async () => false, revoke });
    expect(out).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
  });
  it("[HCR-UVIS5] sin compartidos de a uno: una sola llamada, sin segunda pregunta", async () => {
    const confirm = vi.fn(async () => true);
    const revoke = vi.fn(async () => ({ kind: "ok" as const, data: { revokedAuthor: 1, revokedRecords: 0, remainingRecords: 0 } }));
    const out = await revokeAllFlow({ name: "Ana", confirm, revoke });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(false);
    expect(out).toEqual({ revokedAuthor: 1, revokedRecords: 0, remainingRecords: 0 });
  });
  it("[HCR-UVIS5] con 3 de a uno: segunda pregunta con el número y, si acepta, includeRecords", async () => {
    const asked: string[] = [];
    const confirm = vi.fn(async (o: { title: string }) => (asked.push(o.title), true));
    const revoke = vi
      .fn()
      .mockResolvedValueOnce({ kind: "ok", data: { revokedAuthor: 1, revokedRecords: 0, remainingRecords: 3 } })
      .mockResolvedValueOnce({ kind: "ok", data: { revokedAuthor: 0, revokedRecords: 3, remainingRecords: 0 } });
    const out = await revokeAllFlow({ name: "Ana", confirm, revoke });
    expect(revoke.mock.calls).toEqual([[false], [true]]);
    expect(asked[1]).toContain("3");
    expect(out).toEqual({ revokedAuthor: 1, revokedRecords: 3, remainingRecords: 0 });
  });
  it("[HCR-UVIS5] si dice «Dejarlos así», queda el resultado del primero (los de a uno siguen)", async () => {
    let n = 0;
    const revoke = vi.fn(async () => ({ kind: "ok" as const, data: { revokedAuthor: 1, revokedRecords: 0, remainingRecords: 2 } }));
    const out = await revokeAllFlow({ name: "Ana", confirm: async () => ++n === 1, revoke });
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ revokedAuthor: 1, revokedRecords: 0, remainingRecords: 2 });
  });
  it("[HCR-UVIS5] un error del primero corta (no pregunta de nuevo)", async () => {
    const confirm = vi.fn(async () => true);
    const revoke = vi.fn(async () => ({ kind: "rejected" as const, error: "x" }));
    expect(await revokeAllFlow({ name: "Ana", confirm, revoke })).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("[HCR-UVIS6] nada de PHI ni de server en `components/clinical-share/*`; lo pesado va lazy", () => {
  const DIR = "components/clinical-share";
  const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f));
  it("[HCR-UVIS6] solo importa lo permitido (ninguna lectura clínica, nada server-only)", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
    const allowed = [
      /^react$/,
      /^next\/dynamic$/,
      /^\.\/[\w-]+$/,
      /^@\/lib\/clinical-grants(-types)?$/,
      /^@\/hooks\/use-save-action$/,
      /^@\/components\/ui\/(confirm-dialog|button|toast)$/,
    ];
    for (const f of files) {
      const src = readFileSync(`${DIR}/${f}`, "utf8");
      const specs = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      for (const s of specs) expect(allowed.some((r) => r.test(s)), `${f} importa ${s}`).toBe(true);
      expect(src, f).not.toMatch(/-internal"|server-only|@prisma|\bconsole\.log/);
    }
  });
  it("[HCR-UVIS6] el chip y los tipos no arrastran nada (entran en el bundle inicial sin costo)", () => {
    const chip = readFileSync(`${DIR}/share-chip.tsx`, "utf8");
    expect([...chip.matchAll(/^import (?!type)[^;]*from\s+"([^"]+)"/gm)].map((m) => m[1])).toEqual(["./logic"]);
    const logic = readFileSync(`${DIR}/logic.ts`, "utf8");
    expect([...logic.matchAll(/^import (?!type)[^;]*from\s+"([^"]+)"/gm)]).toEqual([]);
    const types = readFileSync(`${DIR}/types.ts`, "utf8");
    expect([...types.matchAll(/^import (?!type)/gm)]).toEqual([]);
  });
  it("[HCR-UVIS6] `lazy.tsx` baja con next/dynamic el selector, la lista, el panel y «Dejar de compartir todo»", () => {
    const lazy = readFileSync(`${DIR}/lazy.tsx`, "utf8");
    for (const name of [
      "LazyClinicalVisibilitySelector",
      "LazyClinicalShareList",
      "LazyClinicalRecordSharePanel",
      "LazyRevokeAllClinicalGrantsButton",
    ]) {
      expect(lazy).toMatch(new RegExp(`export const ${name} = dynamic(<\\w+>)?\\(`));
    }
    expect(lazy).not.toMatch(/^import (?!type|dynamic)[^;]*from\s+"\.\//m);
  });
});
