/**
 * [CF6-EJP-U1-*] CF6a W3 · EJP-U1: «¿Quién lo ve?» en el alta y en el editor de un ejercicio propio (C-EJP13 parte
 * drawers, C-EJP14 `confirmToAuthor`, D-CF6-A13 / A17; INT-W2 W2-REV-2: en el editor solo lo ve el AUTOR).
 *
 * Sin jsdom (molde de `tests/unit/render` y `ej-ue-drawers`): el markup sale de `renderToStaticMarkup` y la secuencia
 * «confirmar ANTES de guardar» se prueba sobre el símbolo real que usa el `submit` del editor
 * (`saveAfterAudienceConfirm`), con un `confirm` y un `run` falsos; un escaneo del fuente fija que el `submit` pasa por
 * ese helper y no llama a `save.run` por fuera. Se mockean el framework, el marco del Drawer y las actions (red).
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/dynamic", () => ({
  default: () =>
    function DynamicStub() {
      return <div data-dynamic-stub="" />;
    },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }) }));
vi.mock("@/lib/exercises", () => ({
  updateOwnExercise: async () => ({ ok: true, data: {} }),
  archiveOwnExercise: async () => ({ ok: true, data: {} }),
  createExercise: async () => ({ ok: true, data: {} }),
  ensureTag: async () => ({ slug: "x", label: "x" }),
}));
vi.mock("@/components/ui/drawer", () => ({
  DRAWER_FOOTER_ATTR: "data-drawer-footer",
  Drawer: ({ title, children }: { title?: string; children: React.ReactNode }) => <div data-drawer={title}>{children}</div>,
}));

import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmProvider, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { ToastProvider } from "@/components/ui/toast";
import {
  AUDIENCE_FIELD_COPY,
  AudienceField,
  ExerciseEditorDrawer,
  buildExercisePatch,
  editorAudienceMode,
  readAudience,
  saveAfterAudienceConfirm,
  type ExerciseEditorDraft,
  type ExerciseEditorExercise,
} from "@/components/biblioteca/exercise-editor-drawer";
import { CreateExerciseDrawer } from "@/components/biblioteca/create-exercise-drawer";
import { EXERCISE_AUDIENCE_COPY, EXERCISE_AUDIENCE_LABEL } from "@/lib/exercise-audience";

const exercise = (over: Partial<ExerciseEditorExercise> = {}): ExerciseEditorExercise => ({
  id: "ex1",
  slug: "puente-gluteo",
  kind: "EXERCISE",
  version: "2026-11-17T10:00:00.000Z",
  name: "Puente de glúteo",
  description: null,
  difficulty: 2,
  defaultSets: 3,
  defaultReps: 12,
  equipment: null,
  muscleGroups: null,
  cues: null,
  instructions: null,
  videoUrl: null,
  defaultWeightGrams: null,
  defaultRestSeconds: null,
  tags: [],
  audience: "TENANT",
  isMine: true,
  ...over,
});

const draft = (over: Partial<ExerciseEditorDraft> = {}): ExerciseEditorDraft => ({
  name: "Puente de glúteo",
  description: "",
  difficulty: "2",
  defaultSets: "3",
  defaultReps: "12",
  equipment: "",
  muscleGroups: "",
  cues: "",
  instructions: "",
  videoUrl: "",
  weight: "",
  rest: "",
  tagSlugs: [],
  ...over,
});

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ToastProvider>
      <ConfirmProvider>{node}</ConfirmProvider>
    </ToastProvider>
  );

/** Los radios del fieldset, en orden: `[value, checked]`. */
function radios(html: string): [string, boolean][] {
  return [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => {
    const tag = m[0];
    return [/value="([^"]+)"/.exec(tag)?.[1] ?? "", /\schecked=""/.test(tag)];
  });
}

const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

describe("[CF6-EJP-U1-1] «¿Quién lo ve?»: dos radios nativos con su hint; el alta arranca en «Todo el consultorio»", () => {
  it("AudienceField: fieldset con la leyenda, los dos labels de EXERCISE_AUDIENCE_LABEL y un hint por radio", () => {
    const html = renderToStaticMarkup(<AudienceField value="TENANT" onChange={() => {}} />);
    expect(html).toMatch(/^<fieldset[^>]*>/);
    expect(html).toContain(`<legend`);
    expect(html).toContain("¿Quién lo ve?");
    expect(radios(html)).toEqual([
      ["TENANT", true],
      ["AUTHOR", false],
    ]);
    expect(html).toMatch(/type="radio"[^>]*name="audience"/);
    // Texto LITERAL de los labels (una sola fuente con los chips) y el hint de cada uno, enlazado por aria-describedby.
    expect(html).toContain(`>${EXERCISE_AUDIENCE_LABEL.TENANT}<`);
    expect(html).toContain(`>${EXERCISE_AUDIENCE_LABEL.AUTHOR}<`);
    for (const a of ["TENANT", "AUTHOR"] as const) {
      expect(html).toContain(AUDIENCE_FIELD_COPY.hint[a]);
      const input = new RegExp(`<input[^>]*value="${a}"[^>]*>`).exec(html)?.[0] ?? "";
      const describedBy = /aria-describedby="([^"]+)"/.exec(input)?.[1];
      expect(describedBy, a).toBeTruthy();
      expect(html).toContain(`id="${describedBy}"`);
    }
  });

  it("con «Solo yo» marca el segundo", () => {
    expect(radios(renderToStaticMarkup(<AudienceField value="AUTHOR" onChange={() => {}} />))).toEqual([
      ["TENANT", false],
      ["AUTHOR", true],
    ]);
  });

  it("el alta (ejercicio y maniobra) arranca en «Todo el consultorio» (D-CF6-A17)", () => {
    for (const kind of ["EXERCISE", "MANUAL_THERAPY"] as const) {
      const html = wrap(<CreateExerciseDrawer tags={[]} onClose={() => {}} kind={kind} />);
      expect(html, kind).toContain("¿Quién lo ve?");
      expect(radios(html), kind).toEqual([
        ["TENANT", true],
        ["AUTHOR", false],
      ]);
      // Adentro del <form> (entra en el dirty-guard por su `name`).
      expect(html.indexOf("¿Quién lo ve?"), kind).toBeGreaterThan(html.indexOf("<form"));
      expect(html.indexOf("¿Quién lo ve?"), kind).toBeLessThan(html.indexOf("</form>"));
    }
  });
});

describe("[CF6-EJP-U1-2] el editor confirma el paso a «Solo yo» ANTES de guardar; cancelar no guarda", () => {
  it("TENANT → AUTHOR: pregunta con el copy literal de C-EJP14 y recién después guarda", async () => {
    const calls: string[] = [];
    const seen: ConfirmOptions[] = [];
    const confirm = async (o: ConfirmOptions) => {
      calls.push("confirm");
      seen.push(o);
      return true;
    };
    const out = await saveAfterAudienceConfirm({ audience: "AUTHOR" }, "Puente de glúteo", confirm, async () => {
      calls.push("run");
      return "saved";
    });
    expect(out).toBe("saved");
    expect(calls).toEqual(["confirm", "run"]);
    expect(seen).toHaveLength(1);
    expect(seen[0].message).toBe(EXERCISE_AUDIENCE_COPY.confirmToAuthor);
    expect(seen[0].title).toContain("Puente de glúteo");
    expect(seen[0].tone).not.toBe("danger");
  });

  it("cancelar el diálogo NO guarda (ni llama a la action)", async () => {
    const run = vi.fn(async () => "saved");
    const out = await saveAfterAudienceConfirm({ audience: "AUTHOR", name: "Otro" }, "Puente", async () => false, run);
    expect(out).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("abrir (AUTHOR → TENANT) o un parche sin audiencia guarda sin preguntar", async () => {
    for (const patch of [{ audience: "TENANT" as const }, { name: "Nuevo nombre" }, {}]) {
      const confirm = vi.fn(async () => true);
      const run = vi.fn(async () => "saved");
      expect(await saveAfterAudienceConfirm(patch, "Puente", confirm, run)).toBe("saved");
      expect(confirm).not.toHaveBeenCalled();
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it("el submit del editor pasa por el helper y no llama a `save.run` por fuera (CF5-ZF6: diálogo antes de la transition)", () => {
    const s = src("components/biblioteca/exercise-editor-drawer.tsx");
    const fn = s.slice(s.indexOf("const submit = async"), s.indexOf("const archive = async"));
    expect(fn).toMatch(/saveAfterAudienceConfirm\(/);
    // La única `save.run` del submit es la que se le pasa al helper como `run` (después del confirm).
    expect(fn.match(/save\s*\.run\(/g)).toHaveLength(1);
    expect(fn.indexOf("saveAfterAudienceConfirm(")).toBeLessThan(fn.search(/save\s*\.run\(/));
  });
});

/** Los radios deshabilitados (por valor). */
const disabledRadios = (html: string) =>
  [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].filter((m) => /\sdisabled=""/.test(m[0])).map((m) => /value="([^"]+)"/.exec(m[0])?.[1]);

describe("[CF6-EJP-U1-3] en el editor: el autor elige; un no autor solo ABRE un «Solo yo» (W2-REV-2 + W3-REV-1)", () => {
  it("isMine = true: se muestra con la audiencia actual marcada y los dos radios habilitados", () => {
    expect(editorAudienceMode(exercise({ audience: "AUTHOR" }))).toBe("author");
    expect(editorAudienceMode(exercise())).toBe("author");
    const html = wrap(
      <ExerciseEditorDrawer exercise={exercise({ audience: "AUTHOR" })} images={[]} tagSuggestions={[]} onClose={() => {}} />
    );
    expect(html).toContain("¿Quién lo ve?");
    expect(radios(html)).toEqual([
      ["TENANT", false],
      ["AUTHOR", true],
    ]);
    expect(disabledRadios(html)).toEqual([]);
    expect(html).toContain(AUDIENCE_FIELD_COPY.hint.AUTHOR);
    expect(html).not.toContain(AUDIENCE_FIELD_COPY.hintAuthorLocked);
    expect(html.indexOf("¿Quién lo ve?")).toBeGreaterThan(html.indexOf("<form"));
  });

  it("no autor sobre uno «Todo el consultorio» (Titular/Co-titular que administra lo de alguien que se fue): no se muestra", () => {
    expect(editorAudienceMode(exercise({ isMine: false }))).toBe("hidden");
    const html = wrap(
      <ExerciseEditorDrawer exercise={exercise({ isMine: false })} images={[]} tagSuggestions={[]} onClose={() => {}} />
    );
    expect(html).not.toContain("¿Quién lo ve?");
    expect(radios(html)).toEqual([]);
  });

  it("no autor sobre un «Solo yo» huérfano: se muestra, marcado en «Solo yo», con «Solo yo» deshabilitado y su hint", () => {
    const ex = exercise({ isMine: false, audience: "AUTHOR" });
    expect(editorAudienceMode(ex)).toBe("openOnly");
    const html = wrap(<ExerciseEditorDrawer exercise={ex} images={[]} tagSuggestions={[]} onClose={() => {}} />);
    expect(html).toContain("¿Quién lo ve?");
    expect(radios(html)).toEqual([
      ["TENANT", false],
      ["AUTHOR", true],
    ]);
    // Solo «Todo el consultorio» se puede elegir.
    expect(disabledRadios(html)).toEqual(["AUTHOR"]);
    expect(html).toContain(AUDIENCE_FIELD_COPY.hintAuthorLocked);
    expect(html).not.toContain(AUDIENCE_FIELD_COPY.hint.AUTHOR);
    expect(html).toContain(AUDIENCE_FIELD_COPY.hint.TENANT);
  });

  it("AudienceField `openOnly`: deshabilita solo «Solo yo», también con «Todo el consultorio» elegido", () => {
    const html = renderToStaticMarkup(<AudienceField value="TENANT" onChange={() => {}} openOnly />);
    expect(radios(html)).toEqual([
      ["TENANT", true],
      ["AUTHOR", false],
    ]);
    expect(disabledRadios(html)).toEqual(["AUTHOR"]);
  });
});

describe("[CF6-EJP-U1-4] el payload lleva la audiencia", () => {
  it("editor: el parche suma `audience` solo si el autor la cambió", () => {
    const toAuthor = buildExercisePatch(exercise(), draft({ audience: "AUTHOR" }));
    expect(toAuthor).toEqual({ ok: true, patch: { audience: "AUTHOR" }, changed: true });
    const toTenant = buildExercisePatch(exercise({ audience: "AUTHOR" }), draft({ audience: "TENANT" }));
    expect(toTenant).toEqual({ ok: true, patch: { audience: "TENANT" }, changed: true });
    // Sin cambio: no viaja (el server audita solo si cambia, y un parche vacío cierra sin ir a la red).
    expect(buildExercisePatch(exercise(), draft({ audience: "TENANT" }))).toEqual({ ok: true, patch: {}, changed: false });
    expect(buildExercisePatch(exercise(), draft())).toEqual({ ok: true, patch: {}, changed: false });
  });

  it("editor: un no autor nunca CIERRA (aunque el borrador traiga «Solo yo»)", () => {
    expect(buildExercisePatch(exercise({ isMine: false }), draft({ audience: "AUTHOR" }))).toEqual({
      ok: true,
      patch: {},
      changed: false,
    });
  });

  it("editor (W3-REV-1): un no autor ABRE un «Solo yo» huérfano; dejarlo como está no manda nada", () => {
    const orphan = exercise({ isMine: false, audience: "AUTHOR" });
    expect(buildExercisePatch(orphan, draft({ audience: "TENANT" }))).toEqual({
      ok: true,
      patch: { audience: "TENANT" },
      changed: true,
    });
    expect(buildExercisePatch(orphan, draft({ audience: "AUTHOR" }))).toEqual({ ok: true, patch: {}, changed: false });
    expect(buildExercisePatch(orphan, draft())).toEqual({ ok: true, patch: {}, changed: false });
  });

  it("alta: `readAudience` lee el radio del FormData; ausente o fuera del CHECK = «Todo el consultorio»", () => {
    const fd = (v?: string) => {
      const f = new FormData();
      if (v !== undefined) f.set("audience", v);
      return f;
    };
    expect(readAudience(fd("AUTHOR"))).toBe("AUTHOR");
    expect(readAudience(fd("TENANT"))).toBe("TENANT");
    expect(readAudience(fd())).toBe("TENANT");
    expect(readAudience(fd("OWNER"))).toBe("TENANT");
  });

  it("alta: `createExercise` recibe `audience: readAudience(form)`", () => {
    const s = src("components/biblioteca/create-exercise-drawer.tsx");
    const call = s.slice(s.indexOf("createExercise({"), s.indexOf("{ key: \"create\" }"));
    expect(call).toMatch(/audience: readAudience\(form\)/);
  });
});
