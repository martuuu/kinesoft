/**
 * [CF5-P2] [CF5-P3] (§32, CF5b A-W1) · pacientes: el borrado de un archivo muestra la carga en SU fila, y los toasts de
 * las escrituras de pacientes dicen lo que pasó (diseño §1d: archivar / en lote / Drawer que se cierra / alta → toast).
 *
 * vitest corre React estable con `renderToStaticMarkup` (sin clics): se afirman los estados que pinta el componente
 * real y el copy exportado que usan los `save.run(…, { success })` del componente. El cableado (que cada `save.run` use
 * ese copy) se afirma en el fuente.
 */
import { describe, expect, it, vi } from "vitest";

// Las actions ("use server") se reemplazan por un doble: es la red. Lo que se renderiza es el componente real.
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
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
// Los módulos de server actions (`lib/session`…) envuelven resolvers con `React.cache`, que solo existe en RSC.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { ARCHIVO_ARCHIVE_COPY, FileArchiveButton } from "@/components/patients/archivos-view";
import { bulkArchiveToast } from "@/components/patients/bulk-select";
import { PATIENT_CREATED_TOAST } from "@/components/patients/new-patient-drawer";
import { PATIENT_SAVED_TOAST } from "@/components/patients/profile/edit-patient-drawer";
import { HERO_ARCHIVE_COPY } from "@/components/patients/profile/hero";
import { turnoStatusToast } from "@/components/patients/profile/views/turnos-view-logic";
import { STATUS_TOAST } from "@/components/agenda/booking-drawer/status-actions";

const src = (rel: string) => readFileSync(rel, "utf8");

// BC4 (ARC-U-PAT): «Eliminar» pasó a «Archivar»; la carga en la fila sigue igual.
describe("[CF5-P2] Archivos: archivar muestra la carga en la fila", () => {
  it("la fila que se archiva dice «Archivando…» con aria-busy y queda deshabilitada", () => {
    const html = renderToStaticMarkup(<FileArchiveButton name="rx.pdf" archiving disabled onClick={() => {}} />);
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Archivando…");
    expect(html).toContain('aria-label="Archivando… rx.pdf"');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("otra fila mientras se archiva: deshabilitada, sin aria-busy, con su nombre accesible", () => {
    const html = renderToStaticMarkup(<FileArchiveButton name="eco.png" archiving={false} disabled onClick={() => {}} />);
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain("Archivando…");
    expect(html).toContain('aria-label="Archivar eco.png"');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("sin archivado en curso: habilitada", () => {
    const html = renderToStaticMarkup(<FileArchiveButton name="eco.png" archiving={false} disabled={false} onClick={() => {}} />);
    expect(html).not.toMatch(/disabled=""/);
  });

  it("archivar va por `useSaveAction` con toast (con [Deshacer]) y de error, y la fila sale solo si el server archivó", () => {
    const s = src("components/patients/archivos-view.tsx");
    expect(ARCHIVO_ARCHIVE_COPY.errorTitle).toBe("No pudimos archivar el archivo");
    expect(ARCHIVO_ARCHIVE_COPY.busy).toBe("Archivando…");
    expect(s).toMatch(/save\.run\(\(\) => archivePatientFile\(id\), \{[\s\S]*?success: \(done\) => fileArchivedToast\(done, undoArchive\)/);
    expect(s).toMatch(/if \(outcome\.kind === "ok"\) \{\s*setFiles\(/);
  });
});

describe("[CF5-P3] copy de los toasts de pacientes", () => {
  it("archivar en lote: «3 pacientes archivados» (y singular / reactivar)", () => {
    expect(bulkArchiveToast(3, true)).toBe("3 pacientes archivados");
    expect(bulkArchiveToast(1, true)).toBe("1 paciente archivado");
    expect(bulkArchiveToast(2, false)).toBe("2 pacientes reactivados");
    const s = src("components/patients/bulk-select.tsx");
    expect(s).toContain("success: bulkArchiveToast(n, archived)");
    // El camino del diálogo L9 (con planes) también confirma.
    expect(s).toContain("successToast={bulkArchiveToast(ids.length, true)}");
  });

  it("editar paciente: «Datos guardados»; crear paciente: «Paciente creado»", () => {
    expect(PATIENT_SAVED_TOAST).toBe("Datos guardados");
    expect(PATIENT_CREATED_TOAST).toBe("Paciente creado");
    expect(src("components/patients/profile/edit-patient-drawer.tsx")).toContain("{ success: PATIENT_SAVED_TOAST }");
    expect(src("components/patients/new-patient-drawer.tsx")).toMatch(/success: PATIENT_CREATED_TOAST,/);
  });

  it("archivar desde el hero y desde la fila confirman", () => {
    expect(HERO_ARCHIVE_COPY.archived).toBe("Paciente archivado");
    expect(HERO_ARCHIVE_COPY.restored).toBe("Paciente reactivado");
    expect(src("components/patients/profile/hero.tsx")).toContain("successToast={HERO_ARCHIVE_COPY.archived}");
    // HF-ARC: la fila usa el flujo compartido (`usePatientArchiveFlow`), con el mismo toast.
    expect(src("components/patients/patient-archive-flow.tsx")).toContain("successToast={PATIENT_ARCHIVE_UI_COPY.archived}");
    expect(src("components/patients/patient-archive-flow.tsx")).toContain('archived: "Paciente archivado"');
  });

  it("cambio de estado en Turnos: el título de la agenda (`statusToastPayload`) y el aviso como descripción", () => {
    expect(turnoStatusToast("CANCELLED", { updatedAt: "x", info: null })).toBe(STATUS_TOAST.CANCELLED);
    expect(turnoStatusToast("NO_SHOW", { updatedAt: "x", info: "La sesión 3 queda sin turno para reprogramar." })).toEqual({
      title: STATUS_TOAST.NO_SHOW,
      description: "La sesión 3 queda sin turno para reprogramar.",
    });
  });
});
