/**
 * [ARC-U-PAT*] BC4 W3 · ARC-U-PAT (M34/M35, ADR-050; `wip-20/bc-design-arc.md` §A-1, §A-2, C-ARC3, D-ARC-5, D-ARC-22):
 *  - Archivos del perfil: «Eliminar» → «Archivar» (confirm de `ARCHIVE_COPY.confirmArchive`, toast con [Deshacer] =
 *    `restoreArchived`); un archivo compartido también se archiva (D-ARC-5: ya no hay «Se compartió: queda en la HC»);
 *    pie «Archivados (n)» que carga `listArchivedPatientFiles` recién al abrirlo, con [Restaurar] o el motivo.
 *  - Detalle de la sesión: «Quitar» un ejercicio con registro (nota no vacía o estado ≠ PENDING) no se ofrece (§A-1; el
 *    server lo rechaza con «Este ejercicio tiene registro…» igual).
 *  - Ejercicios compartidos: «Compartidos antes» agrupados por ejercicio con «Volver a compartir» (`reshareExercise`),
 *    salvo que haya uno vivo del mismo ejercicio o el ejercicio esté archivado.
 *
 * `renderToStaticMarkup` (sin clics): se afirma lo que pinta el componente real y el cableado en el fuente. Las actions
 * ("use server") se reemplazan por un doble: es la red.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        has: () => true,
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("@/lib/files", () => proxy());
vi.mock("@/lib/archive", () => proxy());
vi.mock("@/lib/clinical-grants", () => proxy());
vi.mock("@/lib/patient-exercise-shares", () => proxy());
vi.mock("@/lib/exercises", () => ({ listExercises: async () => [] }));
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/clinical-notes", () => proxy());
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { ARCHIVE_COPY, type ArchivedRow } from "@/lib/archive-types";
import type { StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import * as archivos from "@/components/patients/archivos-view";
import * as sessionDetail from "@/components/seguimiento/session-detail";
import * as sharesPanel from "@/components/patients/profile/exercise-shares-panel";

const src = (rel: string) => readFileSync(rel, "utf8");
const ARCHIVOS = "components/patients/archivos-view.tsx";
const SESSION = "components/seguimiento/session-detail.tsx";
const SHARES = "components/patients/profile/exercise-shares-panel.tsx";

// Tipado laxo: los símbolos nuevos no existen hasta que la sesión los crea (it.fails primero).
const A = archivos as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const S = sessionDetail as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const P = sharesPanel as unknown as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("[ARC-U-PAT] Archivos del perfil: Archivar y «Archivados (n)»", () => {
  it("[ARC-U-PAT1] «Archivar» para el autor o su custodio, compartido o no (D-ARC-5); sin «Se compartió: queda en la HC»", () => {
    expect(A.canOfferFileArchive({ id: "f1", canDelete: true })).toBe(true);
    expect(A.canOfferFileArchive({ id: "f1", canDelete: true, shared: true })).toBe(true);
    expect(A.canOfferFileArchive({ id: "f1", canDelete: false })).toBe(false);
    const s = src(ARCHIVOS);
    expect(s).toMatch(/canOfferFileArchive\(f\) && \(\s*<FileArchiveButton/);
    expect(s).not.toMatch(/sharedKeeps|Se compartió: queda|Ya no se puede eliminar/);
    expect(s).not.toMatch(/deletePatientFile/);
  });

  it("[ARC-U-PAT2] el botón de la fila: «Archivar <nombre>» y «Archivando…» con aria-busy mientras corre", () => {
    const FileArchiveButton = A.FileArchiveButton;
    const idle = renderToStaticMarkup(<FileArchiveButton name="rx.pdf" archiving={false} disabled={false} onClick={() => {}} />);
    expect(idle).toContain('aria-label="Archivar rx.pdf"');
    expect(idle).not.toMatch(/disabled=""/);
    const busy = renderToStaticMarkup(<FileArchiveButton name="rx.pdf" archiving disabled onClick={() => {}} />);
    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain("Archivando…");
    expect(busy).toMatch(/<button[^>]*disabled=""/);
  });

  it("[ARC-U-PAT3] confirm de C-ARC (antes de la action) y toast «Movido a Archivados.» con [Deshacer] = restoreArchived con el archivedAt", () => {
    const s = src(ARCHIVOS);
    // El confirm va ANTES de `save.run` (nunca adentro de la transition).
    expect(s).toMatch(/await confirm\(\{[\s\S]*?message: ARCHIVE_COPY\.confirmArchive[\s\S]*?\}\);[\s\S]*?save\.run\(\(\) => archivePatientFile\(id\)/);
    expect(s).toMatch(/restoreArchived\(\{ kind: "patientFile", id: done\.id, expectedArchivedAt: done\.archivedAt \}\)/);
    const undo = vi.fn();
    const done = { kind: "patientFile" as const, id: "f9", archivedAt: "2026-11-14T13:00:00.000Z" };
    const t = A.fileArchivedToast(done, undo);
    expect(t.title).toBe(ARCHIVE_COPY.archivedToast);
    expect(t.action.label).toBe(ARCHIVE_COPY.undo);
    t.action.onClick();
    expect(undo).toHaveBeenCalledWith(done);
  });

  it("[ARC-U-PAT4] pie «Archivados (n)»: sin cargar no inventa el número; carga recién al abrirlo", () => {
    expect(A.archivedFilesFooterLabel(null)).toBe("Archivados");
    expect(A.archivedFilesFooterLabel(0)).toBe("Archivados (0)");
    expect(A.archivedFilesFooterLabel(3)).toBe("Archivados (3)");
    const s = src(ARCHIVOS);
    expect(s).toMatch(/if \(!open\) return;[\s\S]*?listArchivedPatientFiles\(patientId\)/);
    // Solo quien puede tener archivos propios (sube HC o ya tiene uno): la Secretaria no ve un pie siempre vacío.
    expect(s).toMatch(/!readOnly && \(canUpload \|\| anyOwn\) && \(\s*<ArchivedFilesFooter/);
  });

  it("[ARC-U-PAT5] fila archivada: nombre, «Archivado el dd/mm por X», [Restaurar]; bloqueada → el motivo sin botón; vacía → copy", () => {
    const ArchivedFilesList = A.ArchivedFilesList;
    const rows: ArchivedRow[] = [
      {
        kind: "patientFile",
        id: "f1",
        title: "rx.pdf",
        subtitle: null,
        archivedAt: "2026-11-10T15:00:00.000Z",
        archivedByName: "Ana",
        canRestore: true,
        blockedReason: null,
      },
      {
        kind: "patientFile",
        id: "f2",
        title: "eco.png",
        subtitle: null,
        archivedAt: "2026-11-11T15:00:00.000Z",
        archivedByName: null,
        canRestore: false,
        blockedReason: "No se puede restaurar ahora.",
      },
    ];
    const html = renderToStaticMarkup(
      <ArchivedFilesList rows={rows} restoringId={null} now={new Date("2026-11-14T12:00:00.000Z")} onRestore={() => {}} />
    );
    expect(html).toContain("rx.pdf");
    expect(html).toContain("Archivado el 10/11 por Ana");
    expect(html).toContain('aria-label="Restaurar rx.pdf"');
    expect(html).toContain("eco.png");
    expect(html).toContain("No se puede restaurar ahora.");
    expect(html).not.toContain('aria-label="Restaurar eco.png"');
    const empty = renderToStaticMarkup(<ArchivedFilesList rows={[]} restoringId={null} onRestore={() => {}} />);
    expect(empty).toContain(A.ARCHIVO_ARCHIVE_COPY.footerEmpty);
  });

  it("[ARC-U-PAT6] Restaurar del pie = restoreArchived con el archivedAt de la fila y recarga las dos listas", () => {
    const s = src(ARCHIVOS);
    expect(s).toMatch(/restoreArchived\(\{ kind: "patientFile", id: row\.id, expectedArchivedAt: row\.archivedAt \}\)/);
    expect(s).toMatch(/success: ARCHIVE_COPY\.restored/);
  });
});

describe("[ARC-U-PAT] Detalle de la sesión: un ejercicio con registro no se quita (§A-1)", () => {
  it("[ARC-U-PAT7] sessionExerciseHasRecord = nota no vacía o estado ≠ PENDING (mismo predicado que el server)", () => {
    const has = S.sessionExerciseHasRecord;
    expect(has({ notes: null, status: "PENDING" })).toBe(false);
    expect(has({ notes: "   ", status: "PENDING" })).toBe(false);
    expect(has({ notes: "dolor 3/10", status: "PENDING" })).toBe(true);
    expect(has({ notes: null, status: "DONE" })).toBe(true);
    expect(has({ notes: null, status: "SKIPPED" })).toBe(true);
  });

  it("[ARC-U-PAT8] «Quitar» solo sin registro y con el gate clínico de BC2; el optimista vuelve atrás si el server rechaza", () => {
    const can = S.canOfferRemoveSessionExercise;
    expect(can("edit", { notes: null, status: "PENDING" })).toBe(true);
    expect(can("edit", { notes: "x", status: "PENDING" })).toBe(false);
    expect(can("edit", { notes: null, status: "DONE" })).toBe(false);
    expect(can("hidden", { notes: null, status: "PENDING" })).toBe(true);
    expect(can("read", { notes: null, status: "SKIPPED" })).toBe(false);
    const s = src(SESSION);
    expect(s).toMatch(/canOfferRemoveSessionExercise\(notesMode, cur\)/);
    expect(s).toMatch(/if \(out\.kind !== "ok"\) setLocal\(before\);/);
  });
});

describe("[ARC-U-PAT] Ejercicios compartidos: «Compartidos antes» + «Volver a compartir» (§A-2)", () => {
  const base: StaffExerciseShareDTO = {
    id: "sh_1",
    exerciseId: "ex_1",
    exerciseName: "Puente de glúteos",
    exerciseArchived: false,
    prescription: { sets: 3, reps: 12, durationSeconds: null, frequency: null, instructions: null, weightGrams: null, restSeconds: null },
    sharedAt: "2026-11-01T12:00:00.000Z",
    sharedByName: "Juan Kine",
    revokedAt: "2026-11-02T12:00:00.000Z",
    updatedAt: "2026-11-02T12:00:00.000Z",
    publicLink: null,
  };

  it("[ARC-U-PAT9] agrupa por ejercicio (el más reciente), cuenta las veces y no ofrece volver a compartir con uno vivo o archivado", () => {
    const rows: StaffExerciseShareDTO[] = [
      base,
      { ...base, id: "sh_2", sharedAt: "2026-11-05T12:00:00.000Z", revokedAt: "2026-11-06T12:00:00.000Z" },
      { ...base, id: "sh_3", exerciseId: "ex_2", exerciseName: "Plancha", revokedAt: "2026-11-03T12:00:00.000Z" },
      { ...base, id: "sh_4", exerciseId: "ex_2", exerciseName: "Plancha", revokedAt: null, sharedAt: "2026-11-07T12:00:00.000Z" },
      { ...base, id: "sh_5", exerciseId: "ex_3", exerciseName: "Sentadilla", exerciseArchived: true, revokedAt: "2026-11-04T12:00:00.000Z" },
    ];
    const prev = P.previousShares(rows);
    expect(prev.map((p: { row: { id: string } }) => p.row.id)).toEqual(["sh_2", "sh_5", "sh_3"]);
    const byId = Object.fromEntries(prev.map((p: { row: { id: string } }) => [p.row.id, p]));
    expect(byId.sh_2).toMatchObject({ times: 2, canReshare: true, blocked: null });
    expect(byId.sh_3).toMatchObject({ times: 1, canReshare: false, blocked: "live" });
    expect(byId.sh_5).toMatchObject({ times: 1, canReshare: false, blocked: "archived" });
  });

  it("[ARC-U-PAT10] la lista pinta «Compartidos antes (n)», «Volver a compartir» con nombre accesible y el motivo cuando no se puede", () => {
    const PreviousSharesList = P.PreviousSharesList;
    const prev = P.previousShares([
      base,
      { ...base, id: "sh_5", exerciseId: "ex_3", exerciseName: "Sentadilla", exerciseArchived: true },
    ]);
    const html = renderToStaticMarkup(<PreviousSharesList items={prev} busyId={null} disabled={false} onReshare={() => {}} />);
    expect(html).toContain("Compartidos antes (2)");
    expect(html).toContain('aria-label="Volver a compartir Puente de glúteos"');
    expect(html).not.toContain('aria-label="Volver a compartir Sentadilla"');
    expect(html).toContain(P.PREVIOUS_SHARES_COPY.blockedArchived);
    expect(html).not.toContain("→");
  });

  it("[ARC-U-PAT11] «Volver a compartir» llama a reshareExercise({ id }) con toast y recarga; el ALLOWLIST ya no lo lista", () => {
    const s = src(SHARES);
    expect(s).toMatch(/save\.run\(\(\) => reshareExercise\(\{ id: row\.id \}\), \{[\s\S]*?title: PREVIOUS_SHARES_COPY\.reshared/);
    const guard = src("tests/unit/server-surface-guard.test.ts");
    expect(guard).not.toMatch(/"lib\/patient-exercise-shares\.ts#reshareExercise"/);
    expect(guard).not.toMatch(/"lib\/files\.ts#listArchivedPatientFiles"/);
  });
});
