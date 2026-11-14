/**
 * BC4 W3 · ARC-U-CONF (`wip-20/bc-design-arc.md` §E W3, C-ARC3/C-ARC5/C-ARC6, D-ARC-7/8/22) · «Eliminar» → «Archivar» en
 * los catálogos de Configuración (servicios, obras sociales, diagnósticos propios, usuarios, excepciones, plantillas),
 * «Mi agenda» y el alta (onboarding), con el toast «Movido a Archivados.» + [Deshacer] (= `restoreArchived`), y
 * W2-REV-6: los pickers de Planes no ofrecen un servicio archivado salvo el que ya tenía el plan o la plantilla.
 *
 * Por qué así: los render tests corren con `renderToStaticMarkup` (sin clics), así que se prueba (1) el símbolo real de
 * los helpers puros que arman confirm, toast y ref del [Deshacer]; (2) el render real de la fila de plantilla y los
 * helpers de los pickers; y (3) un guard de fuente por pantalla: la action que se llama es la de archivar (nunca un
 * `delete*` deprecado, C-ARC6 punto 5) y el copy visible no dice «Eliminar»/«Borrar».
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

// `useSaveAction` → `step-up-modal` → `lib/two-factor` → `lib/session.ts` (usa `cache` de React, solo server).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
vi.mock("@/lib/plan-templates", () => ({
  listPlanTemplates: async () => [],
  setPlanTemplateArchived: async () => ({ ok: true, data: undefined }),
}));
vi.mock("@/lib/practitioner-schedule", () => ({
  archiveException: vi.fn(),
  upsertException: vi.fn(),
  listExceptions: vi.fn(),
  getPractitionerSchedule: vi.fn(),
}));
vi.mock("@/lib/archive", () => ({ restoreArchived: async () => ({ ok: true, data: {} }) }));

import { ARCHIVE_COPY } from "@/lib/archive-types";
import {
  archiveConfirm,
  archivedToast,
  pickableServices,
  serviceFutureBookingsLine,
  undoRefOf,
} from "@/components/configuracion/panels/catalog-save-copy";
import { TemplateRowItem } from "@/components/planes/templates/template-list";
import { archiveExceptionWithHolds, holdsConfirmOptions } from "@/components/configuracion/panels/practitioners/exceptions-editor";
import type { PlanTemplateRow } from "@/lib/plan-templates-types";

const root = join(__dirname, "..", "..", "..");
const src = (rel: string) => readFileSync(join(root, rel), "utf8");
/** El código sin comentarios (los comentarios cuentan la historia: pueden nombrar «Eliminar» o `deleteX`). */
const code = (rel: string) =>
  src(rel)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "");

const DONE = { kind: "service" as const, id: "svc_1", archivedAt: "2026-11-14T15:00:00.000Z" };

describe("[ARC-U-CONF1] copy y helpers puros de archivar (catalog-save-copy)", () => {
  it("toast «Movido a Archivados.» con [Deshacer] que llama al callback", () => {
    const onUndo = vi.fn();
    const t = archivedToast(onUndo);
    expect(t.title).toBe(ARCHIVE_COPY.archivedToast);
    expect(t.action.label).toBe(ARCHIVE_COPY.undo);
    t.action.onClick();
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("el ref del [Deshacer] lleva el `archivedAt` que devolvió el archive* como CAS (C-ARC1)", () => {
    expect(undoRefOf(DONE)).toEqual({ kind: "service", id: "svc_1", expectedArchivedAt: "2026-11-14T15:00:00.000Z" });
  });

  it("confirm: título «¿Archivar …?», el copy del brief y «Archivar» (sin tono de peligro: se puede restaurar)", () => {
    const c = archiveConfirm("¿Archivar el servicio «Kinesio»?");
    expect(c).toEqual({
      title: "¿Archivar el servicio «Kinesio»?",
      message: ARCHIVE_COPY.confirmArchive,
      confirmLabel: ARCHIVE_COPY.archiveAction,
    });
    const extra = archiveConfirm("¿Archivar?", "Tiene 2 turnos futuros: siguen en la agenda.");
    expect(extra.message).toBe(`Tiene 2 turnos futuros: siguen en la agenda. ${ARCHIVE_COPY.confirmArchive}`);
    expect(JSON.stringify(c)).not.toContain("→");
  });

  it("servicio en uso (D-ARC-7): el confirm avisa los turnos futuros vivos, en singular y plural; 0 no dice nada", () => {
    expect(serviceFutureBookingsLine(0)).toBeNull();
    expect(serviceFutureBookingsLine(1)).toBe("Tiene 1 turno futuro: sigue en la agenda.");
    expect(serviceFutureBookingsLine(3)).toBe("Tiene 3 turnos futuros: siguen en la agenda.");
  });
});

describe("[ARC-U-CONF2] excepciones: archivar con el aviso de reservas en dos pasos", () => {
  it("el segundo confirm dice «Archivar igual» (antes «Borrar igual»)", () => {
    const o = holdsConfirmOptions({ title: "Hay reservas pagándose", message: "x", count: 1, inFlight: 0, lines: [], overflow: 0 });
    expect(o.confirmLabel).toBe("Archivar igual");
  });

  it("«Volver» no escribe; «Archivar igual» reenvía con `true`", async () => {
    const calls: boolean[] = [];
    const archive = async (_id: string, o: { cancelPaymentHolds: boolean }) => {
      calls.push(o.cancelPaymentHolds);
      return o.cancelPaymentHolds
        ? { ok: true as const, data: { kind: "scheduleException", id: "e1", archivedAt: DONE.archivedAt } }
        : { ok: false as const, needsHoldConfirm: true as const, error: "x", paymentHolds: { count: 1, inFlight: 0, bookings: [] } };
    };
    expect(await archiveExceptionWithHolds("e1", { archive: archive as never, confirm: async () => false })).toBeNull();
    expect(calls).toEqual([false]);
    calls.length = 0;
    await archiveExceptionWithHolds("e1", { archive: archive as never, confirm: async () => true });
    expect(calls).toEqual([false, true]);
  });
});

const AT = new Date("2026-10-05T15:00:00.000Z");
const ROW: PlanTemplateRow = {
  id: "t1",
  name: "Hombro",
  description: null,
  totalSessions: 10,
  frequency: 2,
  exerciseCount: 0,
  discipline: null,
  serviceId: null,
  serviceName: null,
  durationMin: 45,
  schedule: null,
  pricing: null as never,
  hasNotes: false,
  authorId: "pr-1",
  authorName: null,
  canEdit: true,
  archivedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

describe("[ARC-U-CONF3] plantillas: sin «Borrar» (borrar = archivar desde BC4)", () => {
  it("la fila editable ofrece Editar y Archivar, nunca Borrar", () => {
    const html = renderToStaticMarkup(<TemplateRowItem row={ROW} busy={null} onOpen={() => {}} onArchive={() => {}} />);
    expect(html).toContain(">Archivar<");
    expect(html).not.toContain("Borrar");
  });
  it("archivada: Restaurar", () => {
    const html = renderToStaticMarkup(
      <TemplateRowItem row={{ ...ROW, archivedAt: AT }} busy={null} onOpen={() => {}} onArchive={() => {}} />
    );
    expect(html).toContain(">Restaurar<");
  });
});

describe("[ARC-U-CONF4] W2-REV-6: los pickers de Planes no ofrecen servicios archivados (salvo el actual)", () => {
  const rows = [
    { id: "a", archived: false },
    { id: "b", archived: true },
    { id: "c", archived: true },
  ];
  it("sin servicio actual: solo los vivos", () => {
    expect(pickableServices(rows, null).map((s) => s.id)).toEqual(["a"]);
  });
  it("el servicio que ya tenía el plan o la plantilla queda aunque esté archivado", () => {
    expect(pickableServices(rows, "c").map((s) => s.id)).toEqual(["a", "c"]);
  });
  it("los dos drawers usan el helper con el servicio inicial y `listServices` trae `archivedAt`", () => {
    const pe = code("components/planes/plan-editor-drawer.tsx");
    expect(pe).toMatch(/archived:\s*s\.archivedAt\s*!=\s*null/);
    expect(pe).toMatch(/pickableServices\(/);
    const td = code("components/planes/templates/template-drawer.tsx");
    expect(td).toMatch(/archived:\s*s\.archivedAt\s*!=\s*null/);
    expect(td).toMatch(/pickableServices\(/);
  });
});

describe("[ARC-U-CONF5] cada pantalla llama a su archive* (nunca un delete* deprecado) y el copy dice «Archivar»", () => {
  const screens: Array<{ file: string; calls: RegExp[]; gone: RegExp[] }> = [
    {
      file: "components/configuracion/panels/services-panel.tsx",
      calls: [/getServiceArchiveImpact\(/, /archiveService\(/, /restoreArchived\(/],
      gone: [/\bdeleteService\b/, /Eliminar/, /Eliminando/],
    },
    {
      file: "components/configuracion/panels/insurers-panel.tsx",
      calls: [/archiveInsurer\(/, /restoreArchived\(/, /archivedInsurerId/],
      gone: [/\bdeleteInsurer\b/, /Eliminar/, /Eliminando/, /insurerDeleteToast/],
    },
    {
      file: "components/configuracion/panels/diagnosticos-panel.tsx",
      calls: [/archiveCustomCondition\(/, /restoreArchived\(/],
      gone: [/\bdeleteCustomCondition\b/, /Eliminar/, /Eliminando/, /definitiva/],
    },
    {
      file: "components/configuracion/panels/users-panel.tsx",
      calls: [/archiveMember\(/, /restoreArchived\(/],
      gone: [/\bremoveMember\b/, /Quitar del equipo/, /confirmLabel: "Quitar"/],
    },
    {
      file: "components/configuracion/panels/practitioners/exceptions-editor.tsx",
      calls: [/archiveException\b/, /restoreArchived\(/],
      gone: [/\bdeleteException\b/, />\s*Borrar\s*</, /"Borrar"/, /Borrando/],
    },
    {
      file: "components/configuracion/panels/practitioners/own-service-form.tsx",
      calls: [/getServiceArchiveImpact\(/, /archiveService\(/, /restoreArchived\(/],
      gone: [/\bdeleteService\b/, /Borrar servicio/, /Borrando/, /"Borrar"/],
    },
    {
      file: "components/planes/templates/template-list.tsx",
      calls: [/setPlanTemplateArchived\(/],
      gone: [/\bdeletePlanTemplate\b/, /Borrando/, /"Borrar"/],
    },
    {
      file: "components/onboarding/steps-catalog.tsx",
      calls: [/archiveService\(/, /archiveInsurer\(/, /restoreArchived\(/],
      gone: [/\bdeleteService\b/, /\bdeleteInsurer\b/],
    },
  ];
  for (const s of screens) {
    it(s.file, () => {
      const c = code(s.file);
      for (const re of s.calls) expect(c, String(re)).toMatch(re);
      for (const re of s.gone) expect(c, String(re)).not.toMatch(re);
    });
  }

  it("useConfirm ANTES de la transition: ningún `confirm(` adentro de un `save.run(() =>` en las pantallas", () => {
    for (const s of screens) {
      const c = code(s.file);
      expect(c, s.file).not.toMatch(/save\.run\(\s*(async\s*)?\(\)\s*=>\s*\{?\s*(await\s+)?confirm\(/);
    }
  });

  it("catalog-save-copy no dice que `deleteInsurer` desactiva (W2: archiva siempre)", () => {
    expect(src("components/configuracion/panels/catalog-save-copy.ts")).not.toMatch(/deleteInsurer/);
  });
});
