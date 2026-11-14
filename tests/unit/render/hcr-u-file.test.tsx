/**
 * [HCR-UFILE1..8] BC2 W3 · U-FILE (`components/patients/archivos-view.tsx`; bc-design-hcr §E W3, C-HCR2/C-HCR5/D-HCR-7).
 *
 * La pestaña Archivos con HC por registro: cada archivo dice quién lo cargó, el autor (o su custodio) elige «Solo yo» /
 * «Compartida con…» por archivo, borra solo lo propio, un archivo ya compartido no ofrece «Eliminar» (el server igual
 * responde «Se compartió: queda en la HC.» y se muestra tal cual) y quien no escribe HC (Secretaria, Titular sin agenda)
 * no ve «Subir archivo».
 *
 * vitest con `renderToStaticMarkup` (sin clics): se renderizan las piezas reales y el cableado se afirma en el fuente.
 */
import { describe, expect, it, vi } from "vitest";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
import { readFileSync } from "node:fs";
import {
  FILE_SHARE_COPY,
  canOfferFileDelete,
  fileAuthorLabel,
  fileGrantsByFile,
} from "@/components/patients/archivos-view";
import type { ClinicalGrantDTO } from "@/lib/clinical-grants-types";

const SRC = () => readFileSync("components/patients/archivos-view.tsx", "utf8");

const grant = (over: Partial<ClinicalGrantDTO>): ClinicalGrantDTO => ({
  id: "g1",
  scope: "FILE",
  source: "MANUAL",
  authorPractitionerId: "p-me",
  grantee: { practitionerId: "p-ana", name: "Ana Ruiz" },
  noteId: null,
  fileId: "f1",
  programId: null,
  createdAt: "2026-11-13T12:00:00.000Z",
  ...over,
});

describe("[HCR-UFILE] Archivos con HC por registro", () => {
  it("[HCR-UFILE1] autor de cada archivo: «Cargado por vos» / «Cargado por <nombre>»; sin dato, nada", () => {
    expect(fileAuthorLabel({ mine: true, authorName: "Yo Mismo" })).toBe("Cargado por vos");
    expect(fileAuthorLabel({ mine: false, authorName: "Ana Ruiz" })).toBe("Cargado por Ana Ruiz");
    expect(fileAuthorLabel({})).toBeNull();
    expect(fileAuthorLabel({ mine: false, authorName: null })).toBeNull();
    // Se pinta en la fila, debajo del nombre.
    expect(SRC()).toMatch(/const author = fileAuthorLabel\(f\);[\s\S]*\{author && <span/);
  });

  it("[HCR-UFILE2] compartir por archivo = panel de U-VIS (lazy) en un diálogo «Quién ve este archivo» (ZB-5), solo en archivos propios", () => {
    const s = SRC();
    expect(s).toContain('import { LazyClinicalRecordSharePanel, LazyClinicalVisibilitySelector } from "@/components/clinical-share/lazy";');
    expect(s).toMatch(/\{!readOnly && f\.canDelete && grantsState\.view && \(\s*<FileVisibility file=\{f\} view=\{grantsState\.view\} onChanged=\{\(\) => onShareChanged\(f\.id\)\} \/>/);
    const fv = s.slice(s.indexOf("function FileVisibility("));
    expect(fv).toMatch(/\{open && \(\s*<Modal open onClose=\{\(\) => setOpen\(false\)\} title=\{FILE_SHARE_COPY\.manageTitle\}[\s\S]*?<LazyClinicalRecordSharePanel\s+kind="FILE"\s+recordId=\{file\.id\}/);
    expect(fv).toMatch(/canShare\s+onChanged=\{onChanged\}/);
    // Cada botón con su archivo en el nombre accesible (N filas, N botones distintos).
    expect(fv).toMatch(/aria-label=\{FILE_SHARE_COPY\.manageAria\(file\.name\)\}/);
    expect(FILE_SHARE_COPY.manageAria("estudio.pdf")).toBe("Quién ve el archivo «estudio.pdf»");
    // Ya no hay un panel abierto debajo de cada fila.
    expect(s).not.toContain("styles.sharePanel");
    // Ni el panel ni las actions de compartir entran estáticos a la pestaña.
    expect(s).not.toMatch(/from "@\/components\/clinical-share\/record-share-panel"/);
  });

  it("[HCR-UFILE3] solo los grants FILE vivos cuentan para el archivo (AUTHOR/NOTE/PLAN no)", () => {
    const m = fileGrantsByFile([
      grant({ id: "g1", fileId: "f1" }),
      grant({ id: "g2", fileId: "f1", grantee: { practitionerId: "p-b", name: "Bruno Paz" } }),
      grant({ id: "g3", scope: "AUTHOR", fileId: null }),
      grant({ id: "g4", scope: "NOTE", fileId: null, noteId: "n1" }),
      grant({ id: "g5", fileId: "f2" }),
    ]);
    expect(m.get("f1")?.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(m.get("f2")?.map((g) => g.id)).toEqual(["g5"]);
    expect(m.size).toBe(2);
  });

  it("[HCR-UFILE4] «Eliminar» solo con canDelete y si no se compartió (D-HCR-7)", () => {
    const shared = new Set(["f2"]);
    expect(canOfferFileDelete({ id: "f1", canDelete: true }, shared)).toBe(true);
    expect(canOfferFileDelete({ id: "f1", canDelete: false }, shared)).toBe(false);
    expect(canOfferFileDelete({ id: "f2", canDelete: true }, shared)).toBe(false);
    expect(canOfferFileDelete({ id: "f3", canDelete: true, shared: true }, shared)).toBe(false);
    expect(SRC()).toMatch(/canOfferFileDelete\(f, sharedIds\) && \(\s*<FileDeleteButton/);
  });

  it("[HCR-ZB5] archivo propio ya compartido: en vez de «Eliminar», dice por qué (D-HCR-7, sin «HC»)", () => {
    expect(FILE_SHARE_COPY.sharedKeeps).toBe("Se compartió: queda en la historia clínica");
    expect(SRC()).toMatch(/\{!readOnly && f\.canDelete && !canOfferFileDelete\(f, sharedIds\) && \([\s\S]*?\{FILE_SHARE_COPY\.sharedKeeps\}/);
  });

  it("[HCR-UFILE5] archivo ajeno visible (por un grant): chip «Compartido con vos», sin panel ni «Eliminar»", () => {
    expect(FILE_SHARE_COPY.sharedWithMe).toBe("Compartido con vos");
    expect(SRC()).toMatch(/\{!readOnly && !f\.canDelete && \([\s\S]*?\{FILE_SHARE_COPY\.sharedWithMe\}/);
  });

  it("[HCR-UFILE6] los permisos se leen una vez por pestaña y solo si hay archivos propios; un fallo se avisa", () => {
    const s = SRC();
    expect(s).toMatch(/const anyOwn = !readOnly && files\.some\(\(f\) => f\.canDelete\);/);
    expect(s).toMatch(/usePatientClinicalGrants\(anyOwn \|\| showUpload \? patientId : null\)/);
    expect(s).toMatch(/grantsState\.status === "error" && \([\s\S]*?role="alert"/);
  });

  it("[HCR-UFILE7] el borrado muestra la copy del server tal cual (D-HCR-7 incluida) en el toast de error", () => {
    const s = SRC();
    // `useSaveAction` pone `r.error` como descripción del toast; acá no se reescribe ni se traga.
    expect(s).toMatch(/save\.run\(\(\) => deletePatientFile\(id\), \{\s*key: `delete:\$\{id\}`,\s*success: ARCHIVO_DELETE_COPY\.success,\s*errorTitle: ARCHIVO_DELETE_COPY\.errorTitle,\s*\}\)/);
    // La copy del rechazo no se duplica en el cliente (sale del server, «…queda en la HC.»).
    expect(s).not.toMatch(/["'`]Se compartió: queda en la HC/);
    // Lo que se compartió o se dejó de compartir en esta visita no vuelve a ofrecer «Eliminar» (el grant revocado queda).
    expect(s).toMatch(/const onShareChanged = \(fileId: string\) => \{\s*setSharedHere/);
  });

  it("[HCR-UFILE8] «Subir archivo» solo con canUpload (default false): la Secretaria / el Titular sin agenda no lo ven", () => {
    const s = SRC();
    expect(s).toMatch(/canUpload = false/);
    expect(s).toMatch(/const showUpload = !readOnly && canUpload;/);
    expect(s).toMatch(/\{showUpload && \(\s*<Card glass/);
    expect(s).toContain(FILE_SHARE_COPY.empty);
  });

  it("[HCR-UFILE9] al subir: selector «Solo yo» / «Compartida con…» (default «Solo yo») y se comparte DESPUÉS del alta con el id", () => {
    const s = SRC();
    expect(s).toMatch(/useState<ClinicalVisibilityValue>\(PRIVATE_VISIBILITY\)/);
    expect(s).toMatch(/<LazyClinicalVisibilitySelector[\s\S]*?subject="FILE"[\s\S]*?disabled=\{uploading\}/);
    const done = s.slice(s.indexOf('if (outcome.kind === "done")'), s.indexOf('if (outcome.kind === "done")') + 1400);
    expect(done).toMatch(/const grantees = visibilityGranteeIds\(visibility\);/);
    expect(done).toMatch(/if \(grantees\.length > 0\) \{\s*await save\.run\(\(\) => shareClinicalRecord\(\{ kind: "FILE", recordId: outcome\.id, granteePractitionerIds: grantees \}\)/);
    expect(done).toMatch(/setVisibility\(PRIVATE_VISIBILITY\)/);
  });
});
