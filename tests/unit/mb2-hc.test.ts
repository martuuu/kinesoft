/**
 * [MB2-HC] Ficha rápida del celular (plan §33 §4.1, C-MB2-HC, literal): «En el celular `FichaDrawer variant="quick"`:
 * chip del turno + textarea plano (TipTap no se carga), «Más datos» (tipo, título, diagnósticos) y «Dar formato»
 * (carga el editor como hoy), «Guardar ficha» fijo; guarda con la misma action, `bodyDoc = plainTextToHcDoc(text)`
 * (`lib/hc-doc.ts`). Cero cambios de server.»
 *
 * Capa 1 (node, sin DOM): el símbolo real de `lib/hc-doc.ts`, la lógica pura de la rápida y el grafo REAL de imports.
 * El render (markup de la variante) está en `tests/unit/render/mb2-hc.test.tsx`; el guardado de punta a punta (la fila
 * en la base) lo midió la sesión con Playwright sobre el build aislado (reporte de MB2-HC).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hcDocToPlainText, plainTextToHcDoc, validateHcDoc, type HcDoc } from "@/lib/hc-doc";
import {
  fichaDrawerVariant,
  isPlainDoc,
  quickMetaLine,
  quickTextChange,
  wordCount,
} from "@/components/fichas/ficha-quick-logic";
import { buildFichaCreateInput, initialFichaDraft, validateFicha } from "@/components/fichas/ficha-form-logic";
import type { FichaFormMode } from "@/components/fichas/fichas-ui-types";
import { abs, importClosure, packageName, resolveLocal, valueSpecifiers, rel } from "@/tests/helpers/import-graph";

const NOW = new Date("2026-11-10T13:30:00.000Z"); // 10:30 AR

describe("[MB2-HC1] plainTextToHcDoc (lib/hc-doc.ts): lo que guarda la ficha rápida", () => {
  it("un renglón = un párrafo; «\\n» = salto de línea dentro del párrafo", () => {
    expect(plainTextToHcDoc("Dolor 3/10.")).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Dolor 3/10." }] }] });
    expect(plainTextToHcDoc("Llega con dolor.\nSe va sin dolor.")).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Llega con dolor." }, { type: "hardBreak" }, { type: "text", text: "Se va sin dolor." }],
        },
      ],
    });
  });

  it("línea vacía («\\n\\n») = párrafo nuevo; un tercer «\\n» queda como salto al principio del siguiente", () => {
    expect(plainTextToHcDoc("Evaluación\n\nPlan")).toEqual({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Evaluación" }] },
        { type: "paragraph", content: [{ type: "text", text: "Plan" }] },
      ],
    });
    expect(plainTextToHcDoc("A\n\n\nB").content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "A" }] },
      { type: "paragraph", content: [{ type: "hardBreak" }, { type: "text", text: "B" }] },
    ]);
    // Vacío: un párrafo sin contenido (el form no lo deja guardar: `validateHcDoc` → «empty»).
    expect(plainTextToHcDoc("")).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
    expect(validateHcDoc(plainTextToHcDoc("   \n\n  ")).ok).toBe(false);
  });

  it("caracteres especiales: viajan como texto literal (sin HTML, sin listas, sin marcas)", () => {
    const text = "Dolor 6/10 · «rodilla» <b>fuerte</b> & ñandú 😀 — 100 % \"ok\"\n• no es lista\n1. tampoco\n**ni negrita**";
    const doc = plainTextToHcDoc(text);
    expect(doc.content).toHaveLength(1);
    const p = doc.content[0];
    expect(p.type).toBe("paragraph");
    const texts = (p as { content: { type: string; text?: string; marks?: unknown }[] }).content.filter((n) => n.type === "text");
    expect(texts.map((t) => t.text)).toEqual([
      "Dolor 6/10 · «rodilla» <b>fuerte</b> & ñandú 😀 — 100 % \"ok\"",
      "• no es lista",
      "1. tampoco",
      "**ni negrita**",
    ]);
    expect(texts.every((t) => t.marks === undefined)).toBe(true);
    expect(validateHcDoc(doc).ok).toBe(true);
  });

  it("normaliza lo que pega un teclado o el portapapeles: CRLF → LF, tab → espacio, controles fuera", () => {
    expect(plainTextToHcDoc("a\r\nb\rc")).toEqual(plainTextToHcDoc("a\nb\nc"));
    expect(plainTextToHcDoc("a\tb")).toEqual(plainTextToHcDoc("a b"));
    expect(plainTextToHcDoc("a\u0000\u0007b\u007f")).toEqual(plainTextToHcDoc("ab"));
  });

  it("ida y vuelta: lo que se escribió es lo que muestra la ficha (hcDocToPlainText)", () => {
    for (const t of ["uno", "uno\ndos", "uno\n\ndos", "uno\n\n\ndos", "«ñ» <x> & 😀\n\n• a\n1. b", "  con espacios  "]) {
      expect(hcDocToPlainText(plainTextToHcDoc(t))).toBe(t);
    }
  });
});

describe("[MB2-HC2] lógica pura de la ficha rápida", () => {
  it("quickTextChange: el mismo cambio que emite el textarea de HcEditorField (doc plano + texto, sin formato)", () => {
    const text = "Llega con dolor 2/10.\n\nPara casa: caminar.";
    expect(quickTextChange(text)).toEqual({ doc: plainTextToHcDoc(text), text, rich: false });
  });

  it("isPlainDoc: un borrador con formato NO se abre en el textarea plano (el primer tecleo lo aplanaría)", () => {
    expect(isPlainDoc(null, "")).toBe(true);
    expect(isPlainDoc(plainTextToHcDoc("a\nb"), "a\nb")).toBe(true);
    const bold: HcDoc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a", marks: [{ type: "bold" }] }] }] };
    expect(isPlainDoc(bold, "a")).toBe(false);
    const list: HcDoc = {
      type: "doc",
      content: [{ type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }] }],
    };
    expect(isPlainDoc(list, hcDocToPlainText(list))).toBe(false);
  });

  it("fichaDrawerVariant: rápida solo para crear en el teléfono (o si se pide); editar y enmendar, siempre el Drawer de siempre", () => {
    expect(fichaDrawerVariant({ tier: "phone", mode: "create" })).toBe("quick");
    expect(fichaDrawerVariant({ tier: "tablet", mode: "create" })).toBe("full");
    expect(fichaDrawerVariant({ tier: "desktop", mode: "create" })).toBe("full");
    expect(fichaDrawerVariant({ tier: "desktop", mode: "create", requested: "quick" })).toBe("quick");
    expect(fichaDrawerVariant({ tier: "phone", mode: "create", requested: "full" })).toBe("full");
    expect(fichaDrawerVariant({ tier: "phone", mode: "edit" })).toBe("full");
    expect(fichaDrawerVariant({ tier: "phone", mode: "amend", requested: "quick" })).toBe("full");
  });

  it("línea de abajo: pista vacía, palabras mientras escribe y el aviso del tope cerca de los 20.000", () => {
    expect(quickMetaLine("").text).toBe("Se guarda como texto. Sin formato, la ficha abre al instante.");
    expect(quickMetaLine("  hola  ").text).toBe("1 palabra");
    expect(quickMetaLine("Llega con\ndolor 2/10.").text).toBe("4 palabras");
    expect(wordCount("a  b\n\nc")).toBe(3);
    expect(quickMetaLine("x".repeat(19_600))).toEqual({ text: "Te quedan 400 caracteres", tone: "warn" });
    expect(quickMetaLine("x".repeat(20_001))).toEqual({ text: "Te pasaste por 1 carácter", tone: "danger" });
  });
});

describe("[MB2-HC3] guarda con la MISMA action y bodyDoc = plainTextToHcDoc(text)", () => {
  const mode: FichaFormMode = { type: "create", patientId: "p-1", patientHasNotes: true };

  it("el borrador de la rápida pasa por validateFicha + buildFichaCreateInput (los de FichaForm) con el doc plano", () => {
    const text = "Llega con dolor 3/10 (la semana pasada, 6/10).\nTrabajamos movilidad lumbar.\n\nPara casa: caminata «suave» & core.";
    const fresh = initialFichaDraft(mode, { viewerPractitionerId: null, now: NOW, idempotencyKey: "k-1" });
    const draft = { ...fresh, ...quickTextChange(text) };
    const v = validateFicha(mode, draft, NOW);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    const input = buildFichaCreateInput(mode.patientId, draft, v.doc);
    expect(input.bodyDoc).toEqual(plainTextToHcDoc(text));
    expect(input).not.toHaveProperty("body");
    expect(input).toMatchObject({ patientId: "p-1", kind: "EVOLUTION", title: null, occurredAt: null, idempotencyKey: "k-1", diagnoses: [] });
  });

  it("vacío no se manda: el mismo error de cuerpo que el Drawer de siempre", () => {
    const fresh = initialFichaDraft(mode, { viewerPractitionerId: null, now: NOW, idempotencyKey: "k-2" });
    const v = validateFicha(mode, { ...fresh, ...quickTextChange("  \n ") }, NOW);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.body).toBeTruthy();
  });

  it("una sola llamada a createClinicalNote en todo lo que carga FichaDrawer, en el submit de FichaForm; la rápida es una variante de ese form", () => {
    // El import de Word (otro Drawer, otra pantalla) también crea fichas: no entra en el grafo de FichaDrawer.
    const closure = importClosure(["components/fichas/ficha-drawer.tsx"], new Map());
    // Fuera la action misma (`lib/clinical-notes.ts`, "use server": desde el cliente es una referencia RPC).
    const callers = [...closure.keys()].filter(
      (f) => f !== "lib/clinical-notes.ts" && /createClinicalNote\(/.test(readFileSync(abs(f), "utf8"))
    );
    expect(callers).toEqual(["components/fichas/ficha-form.tsx"]);
    const form = readFileSync(abs("components/fichas/ficha-form.tsx"), "utf8");
    expect(form.match(/createClinicalNote\(/g)).toHaveLength(1);
    // El textarea plano cambia el borrador con `quickTextChange` (el doc que llega a `submit`).
    expect(form).toMatch(/onChange=\{\(e\) => onEditorChange\(quickTextChange\(e\.target\.value\)\)\}/);
    // FichaDrawer monta ESE form con `variant="quick"` (no otro componente con su propio guardado).
    const drawer = readFileSync(abs("components/fichas/ficha-drawer.tsx"), "utf8");
    expect(drawer).toMatch(/<FichaForm[\s\S]*?variant=\{quick \? "quick" : "drawer"\}/);
  });
});

describe("[MB2-HC4] TipTap fuera del camino del celular (grafo real de imports)", () => {
  const STATIC_ONLY = (src: string) => src.replace(/\bimport\(\s*["'][^"']+["']\s*\)/g, "");

  it("desde FichaDrawer, ningún import ESTÁTICO llega al editor (components/hc/editor/) ni a @tiptap/*", () => {
    const start = abs("components/fichas/ficha-drawer.tsx");
    const seen = new Set<string>([start]);
    const queue = [start];
    const hits: string[] = [];
    while (queue.length) {
      const file = queue.shift()!;
      for (const spec of valueSpecifiers(STATIC_ONLY(readFileSync(file, "utf8")))) {
        const local = resolveLocal(spec, file);
        if (!local) {
          if (packageName(spec).startsWith("@tiptap") || packageName(spec) === "prosemirror-view") hits.push(`${rel(file)} → ${spec}`);
          continue;
        }
        if (rel(local).startsWith("components/hc/editor/")) hits.push(`${rel(file)} → ${rel(local)}`);
        if (seen.has(local)) continue;
        seen.add(local);
        queue.push(local);
      }
    }
    expect(hits).toEqual([]);
    expect(seen.has(abs("components/fichas/ficha-form.tsx"))).toBe(true);
  });

  it("el ÚNICO archivo del Drawer que pide el editor (por import()) es HcEditorField: si no se monta, TipTap no baja", () => {
    const closure = importClosure(["components/fichas/ficha-drawer.tsx"], new Map());
    const importers = [...closure.keys()].filter((f) =>
      // Los del propio editor se importan entre ellos: interesa quién ENTRA al editor desde afuera.
      !f.startsWith("components/hc/editor/") &&
      valueSpecifiers(readFileSync(abs(f), "utf8")).some((s) => (resolveLocal(s, abs(f)) ?? "").includes("/components/hc/editor/"))
    );
    expect(importers).toEqual(["components/fichas/hc-editor-field.tsx"]);
  });
});
