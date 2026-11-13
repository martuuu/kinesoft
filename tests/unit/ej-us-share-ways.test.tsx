import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";

/**
 * F1 EJ-US (W2; §A.4, C-EJ6, D-EJ-5, §G) · render de la sección «Compartir» del cajón del compartido y del form con
 * peso y descanso. Componentes reales con `renderToStaticMarkup`; se mockean solo las server actions (en un render
 * estático no se invocan) y el router. Los ratchets de guardado y de `useConfirm` se corren sobre los archivos de EJ-US.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/pacientes/pat_1",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("@/lib/patient-exercise-shares", () => ({
  listPatientExerciseShares: vi.fn(async () => ({ ok: true, data: [] })),
  shareExercise: vi.fn(),
  updateExerciseSharePrescription: vi.fn(),
  revokeExerciseShare: vi.fn(),
  getOrCreateExerciseShareLink: vi.fn(),
  rotateExerciseShareLink: vi.fn(),
  disableExerciseShareLink: vi.fn(),
  getExerciseShareWhatsApp: vi.fn(),
}));
vi.mock("@/lib/exercises", () => ({ listExercises: vi.fn(async () => []) }));

import { ExerciseShareWays } from "@/components/patients/profile/exercise-share-ways";
import { ExerciseShareDrawer } from "@/components/patients/profile/exercise-shares-panel";
import { EXERCISE_SHARE_WAYS_COPY as C } from "@/components/patients/profile/exercise-share-logic";
import { ConfirmProvider } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import { EXERCISE_SHARE_LINK_COPY, type StaffExerciseShareDTO } from "@/lib/exercise-share-types";
import { saveOffenders, primaryActionWithoutBusyOffenders, loadScanFiles, formatOffenders } from "@/tests/helpers/save-scan";
import { confirmBeforeAwaitOffenders, formatConfirmOffenders } from "@/tests/helpers/confirm-before-await-scan";

const wrap = (node: ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );
const unescape = (html: string) => html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

const CODE = "AbCdEfGhJkLm";
const base: StaffExerciseShareDTO = {
  id: "sh_1",
  exerciseId: "ex_1",
  exerciseName: "Puente de glúteos",
  exerciseArchived: false,
  prescription: {
    sets: 3,
    reps: 12,
    durationSeconds: null,
    frequency: "3 veces por semana",
    instructions: "Despacio",
    weightGrams: 2500,
    restSeconds: 90,
  },
  sharedAt: "2026-11-10T12:00:00.000Z",
  sharedByName: "Juan Kine",
  revokedAt: null,
  updatedAt: "2026-11-10T12:00:00.000Z",
  publicLink: null,
};
const withLink: StaffExerciseShareDTO = { ...base, publicLink: { code: CODE, issuedAt: "2026-11-11T12:00:00.000Z" } };

const ways = (share: StaffExerciseShareDTO, extra: { dirty?: boolean; justShared?: boolean } = {}) =>
  unescape(wrap(<ExerciseShareWays share={share} {...extra} />));

describe("[EJ-US2] «Compartir»: las maneras, según haya link o no", () => {
  it("sin link: portal activo, WhatsApp y «Copiar link» (crean el link a pedido); nada de regenerar/desactivar", () => {
    const html = ways(base);
    expect(html).toContain(C.portalTitle);
    expect(html).toContain(C.portalOn);
    expect(html).toContain(C.linkTitle);
    expect(html).toContain(C.linkIntroNone);
    expect(html).toMatch(/data-share="whatsapp"[^>]*>.*Enviar por WhatsApp/);
    expect(html).toMatch(/data-share="copy"[^>]*>.*Copiar link/);
    expect(html).not.toContain('data-share="rotate"');
    expect(html).not.toContain('data-share="disable"');
    expect(html).not.toContain('data-share="open"');
    expect(html).not.toContain('data-testid="exercise-share-link"');
    // «Compartir…» es del celular: el SSR (y el escritorio) no lo pintan.
    expect(html).not.toContain('data-share="native"');
  });

  it("con link: el recuadro con la URL y Copiar, Abrir (pestaña nueva, sin opener), Imprimir, Regenerar y Desactivar", () => {
    const html = ways(withLink);
    expect(html).toMatch(new RegExp(`data-testid="exercise-share-link"`));
    expect(html).toMatch(new RegExp(`value="[^"]*/e/${CODE}"`));
    expect(html).toMatch(new RegExp(`href="[^"]*/e/${CODE}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`));
    for (const k of ["copy", "whatsapp", "open", "print", "rotate", "disable"]) expect(html).toContain(`data-share="${k}"`);
    expect(html).toContain(C.rotate);
    expect(html).toContain(C.disable);
    expect(html).toContain(C.linkIntroLive);
  });

  it("aviso a la vista (D-EJ-5, §G): quien tenga el link lo ve; la vista previa de WhatsApp queda en el chat", () => {
    for (const share of [base, withLink]) {
      const html = ways(share);
      expect(html).toContain(EXERCISE_SHARE_LINK_COPY.warning);
      expect(html).toContain(EXERCISE_SHARE_LINK_COPY.previewStays);
    }
  });

  it("ejercicio archivado: no se emite link (WhatsApp/Copiar/Regenerar apagados) pero se puede desactivar", () => {
    const html = ways({ ...withLink, exerciseArchived: true });
    expect(html).toContain(C.archived);
    expect(html).toContain(C.portalArchived);
    const tag = (k: string) => html.match(new RegExp(`<button[^>]*data-share="${k}"[^>]*>`))?.[0] ?? "";
    expect(tag("whatsapp")).toMatch(/disabled/);
    expect(tag("rotate")).toMatch(/disabled/);
    expect(tag("disable")).not.toMatch(/disabled/);
  });

  it("recién compartido: banner «Listo…»; con cambios sin guardar: avisa que el link muestra lo guardado", () => {
    expect(ways(base, { justShared: true })).toContain(C.justShared);
    expect(ways(base, { dirty: true })).toContain(C.unsaved);
    expect(ways(base)).not.toContain(C.justShared);
  });
});

describe("[EJ-US1] el cajón: peso y descanso en la indicación + «Compartir» solo sobre un compartido", () => {
  it("editar: peso en kg con coma (teclado decimal), descanso en s, y la sección «Compartir» debajo del form", () => {
    const html = unescape(
      wrap(
        <ExerciseShareDrawer
          patientId="pat_1"
          state={{ kind: "edit", row: withLink }}
          liveExerciseIds={new Set()}
          onClose={() => {}}
          onSaved={async () => {}}
        />
      )
    );
    expect(html).toMatch(/name="weightKg"[^>]*inputMode="decimal"|inputMode="decimal"[^>]*name="weightKg"/);
    expect(html).toMatch(/name="weightKg"[^>]*value="2,5"|value="2,5"[^>]*name="weightKg"/);
    expect(html).toMatch(/name="restSeconds"[^>]*value="90"|value="90"[^>]*name="restSeconds"/);
    expect(html).toContain("= 1 min 30 s");
    expect(html).toContain("Peso (kg)");
    expect(html).toContain('data-testid="exercise-share-ways"');
    // La sección va FUERA del <form>: sus botones no envían la indicación.
    expect(html.indexOf("</form>")).toBeLessThan(html.indexOf('data-testid="exercise-share-ways"'));
  });

  it("compartir uno nuevo: sin «Compartir» todavía (no hay compartido) y los campos vacíos hasta elegir", () => {
    const html = unescape(
      wrap(
        <ExerciseShareDrawer
          patientId="pat_1"
          state={{ kind: "share" }}
          liveExerciseIds={new Set()}
          onClose={() => {}}
          onSaved={async () => {}}
        />
      )
    );
    expect(html).not.toContain('data-testid="exercise-share-ways"');
    expect(html).toMatch(/name="weightKg"[^>]*value=""|value=""[^>]*name="weightKg"/);
  });
});

const MINE = [
  "components/patients/profile/exercise-share-ways.tsx",
  "components/patients/profile/exercise-shares-panel.tsx",
  "components/patients/profile/exercise-share-logic.ts",
];

describe("[EJ-US3] ratchets y contratos de escritura en los archivos de EJ-US", () => {
  it("guardado en cero (useSaveAction, botones con busy) y ningún diálogo después de un `await` de la escritura", () => {
    const files = loadScanFiles(MINE);
    const off = [...saveOffenders(files), ...primaryActionWithoutBusyOffenders(files)];
    expect(off, formatOffenders(off)).toEqual([]);
    expect(formatConfirmOffenders(confirmBeforeAwaitOffenders(MINE))).toBe("");
  });

  it("regenerar/desactivar/quitar confirman ANTES de la action; WhatsApp abre la pestaña en el clic; el código no se loguea", () => {
    const src = readFileSync(MINE[0], "utf8");
    const at = (needle: string) => {
      const i = src.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    expect(at("await confirm(C.rotateConfirm)")).toBeLessThan(at("rotateExerciseShareLink({ id: share.id })"));
    expect(at("await confirm(C.disableConfirm)")).toBeLessThan(at("disableExerciseShareLink({ id: share.id })"));
    expect(at('window.open("", "_blank")')).toBeLessThan(at("getExerciseShareWhatsApp({ id: share.id })"));
    // ZA-7: «Imprimir» abre la página pública aislada (sin `opener` hacia la ficha del paciente) y ella imprime sola.
    expect(src).toContain('window.open(`${url}?imprimir=1`, "_blank", "noopener,noreferrer")');
    expect(src).not.toMatch(/window\.open\(url, "_blank"\)/);
    expect(src).not.toMatch(/console\.|logger\.|reportClientError/);
    expect(src).not.toMatch(/window\.(confirm|alert)\(/);
    const panel = readFileSync(MINE[1], "utf8");
    expect(panel).toMatch(/confirm\(COPY\.revokeConfirm\(row\.exerciseName, hadLink\)\)/);
    expect(panel).toMatch(/success: hadLink \? COPY\.revokedWithLink : COPY\.revoked/);
  });
});
