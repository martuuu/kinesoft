/**
 * [HCR-UFILE1..8] BC2 W3 · U-FILE (`components/patients/archivos-view.tsx`; bc-design-hcr §E W3, C-HCR2/C-HCR5/D-HCR-7).
 *
 * La pestaña Archivos con HC por registro: cada archivo dice quién lo cargó, el autor (o su custodio) elige «Solo yo» /
 * «Compartida con…» por archivo, archiva solo lo propio (BC4: «Eliminar» pasó a «Archivar» y un archivo compartido también
 * se archiva, D-ARC-5; lo fija [ARC-U-PAT1..6]) y quien no escribe HC (Secretaria, Titular sin agenda) no ve «Subir archivo».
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
  canOfferFileArchive,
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
    expect(s).toMatch(/\{!readOnly && f\.canDelete && grantsState\.view && \(\s*<FileVisibility file=\{f\} view=\{grantsState\.view\} onChanged=\{onShareChanged\} \/>/);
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

  it("[HCR-UFILE4] «Archivar» solo con canDelete (autor o custodio); BC4 D-ARC-5: compartido también", () => {
    expect(canOfferFileArchive({ id: "f1", canDelete: true })).toBe(true);
    expect(canOfferFileArchive({ id: "f1", canDelete: false })).toBe(false);
    expect(canOfferFileArchive({ id: "f3", canDelete: true, shared: true })).toBe(true);
    expect(SRC()).toMatch(/canOfferFileArchive\(f\) && \(\s*<FileArchiveButton/);
  });

  it("[HCR-ZB5] BC4 (D-ARC-5): un archivo propio ya compartido ofrece «Archivar»; el «Se compartió: queda…» se fue", () => {
    expect(FILE_SHARE_COPY).not.toHaveProperty("sharedKeeps");
    expect(SRC()).not.toMatch(/sharedKeeps/);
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

  it("[HCR-UFILE7] archivar muestra la copy del server tal cual en el toast de error (BC4: archivePatientFile)", () => {
    const s = SRC();
    // `useSaveAction` pone `r.error` como descripción del toast; acá no se reescribe ni se traga.
    expect(s).toMatch(/save\.run\(\(\) => archivePatientFile\(id\), \{\s*key: `archive:\$\{id\}`,[\s\S]*?errorTitle: ARCHIVO_ARCHIVE_COPY\.errorTitle,\s*\}\)/);
    expect(s).not.toMatch(/["'`]Se compartió: queda en la HC/);
    // Compartir o dejar de compartir solo recarga los permisos (ya no frena «Archivar», D-ARC-5).
    expect(s).toMatch(/const onShareChanged = \(\) => grantsState\.reload\(\);/);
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
