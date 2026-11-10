import { describe, it, expect } from "vitest";
import baseline from "./cf5-save-ratchets.baseline.json";
import {
  formatOffenders,
  jsxAttr,
  loadSaveScanFiles,
  loadScanFiles,
  primaryActionWithoutBusy,
  primaryActionWithoutBusyOffenders,
  readJsxOpenTag,
  saveOffenders,
  unguardedTransitions,
  type ScanFile,
} from "@/tests/helpers/save-scan";

/**
 * [CF5-A9] Ratchets del guardado (§32, diseño UX §1e). Los números solo bajan, como `ui-ratchets`:
 * - subió → falla: alguien sumó un `start(async` sin try o un botón principal sin `busy`. Se usa `useSaveAction` /
 *   `SaveButton` / `Button busy` (AGENTS §5);
 * - bajó → pasa e imprime el conteo para regrabar el baseline (lo regraba el integrador de la ola, no cada sesión,
 *   para que dos sesiones en paralelo no se pisen el JSON). Cada sesión de CF5b deja SUS archivos en cero con su
 *   `cf5-<x>-zero.test.ts` (`saveOffenders(loadScanFiles([...]))`).
 */
const f = (rel: string, text: string): ScanFile => ({ rel, text });

describe("[CF5-A9] scanner: self-test", () => {
  it("unguardedTransitions: sin try en las 2 líneas siguientes cuenta; con try, en la misma línea o con save-ok, no", () => {
    const files = [
      f("a.tsx", ["start(async () => {", "  await save();", "  setOpen(false);", "});"].join("\n")),
      f("b.tsx", ["startTransition(async () => {", "  try {", "    await save();", "  } finally {}", "});"].join("\n")),
      f("c.tsx", ["startSave(async () => {", "  const x = 1;", "  try {", "  } catch {}", "});"].join("\n")),
      f("d.tsx", ["// save-ok: lectura, no escribe", "start(async () => {", "  setRows(await load());", "});"].join("\n")),
      f("e.tsx", ["start(async () => { try { await save(); } catch {} });"].join("\n")),
      f("f.ts", ["startTransition(async() => {", "", "", "  try {", "});"].join("\n")),
      f("g.tsx", ["start(() => {", "  void save();", "});"].join("\n")),
    ];
    expect(unguardedTransitions(files)).toBe(2);
    expect(saveOffenders(files).map((o) => `${o.rel}:${o.line}`)).toEqual(["a.tsx:1", "f.ts:1"]);
  });

  it("readJsxOpenTag cuenta llaves, strings y comentarios (un `>` adentro no cierra)", () => {
    const src = `<Button onClick={() => a > b && go("x>y")} disabled={pending /* it's > */} title='a>b'>Hola</Button>`;
    expect(readJsxOpenTag(src, 0)).toBe(src.slice(0, src.indexOf(">Hola") + 1));
    expect(jsxAttr(`<Button disabled={pending || !dirty} aria-disabled={x}>`, "disabled")).toBe("pending || !dirty");
    expect(jsxAttr(`<Button aria-disabled={x}>`, "disabled")).toBeUndefined();
    expect(jsxAttr(`<Button variant="lime">`, "variant")).toBe("lime");
  });

  it("primaryActionWithoutBusy: principal/submit deshabilitado por pending sin busy; escapes y excepciones", () => {
    const files = [
      f("p.tsx", `<Button disabled={pending} onClick={go}>Guardar</Button>`), // sin variant = primary → cuenta
      f("q.tsx", `<Button variant="ghost" disabled={pending}>Cancelar</Button>`), // ghost → no
      f("r.tsx", `<Button variant="ghost" type="submit" disabled={saving}>Enviar</Button>`), // submit → cuenta
      f("s.tsx", `<Button variant="lime" disabled={busy} busy={busy}>Ok</Button>`), // con busy → no
      f("t.tsx", `<Button variant="dark" disabled={!dirty}>Ok</Button>`), // no es pending → no
      f("u.tsx", ["{/* busy-ok: el texto ya dice «Enviando…» */}", `<Button disabled={submitting}>Enviar</Button>`].join("\n")),
      f("v.tsx", `<Button\n  variant={primary ? "primary" : "ghost"}\n  disabled={isPending || !ok}\n  aria-busy={isPending}\n>x</Button>`),
      f("w.tsx", `<Button variant={primary ? "primary" : "ghost"} disabled={isPending}>x</Button>`), // dinámico con primary → cuenta
      f("x.tsx", `<Button disabled={a || busy || b} busy>x</Button>`), // booleano corto → no
      f("y.ts", `<Button disabled={pending}>x</Button>`), // .ts no tiene JSX → no
    ];
    expect(primaryActionWithoutBusyOffenders(files).map((o) => o.rel)).toEqual(["p.tsx", "r.tsx", "w.tsx"]);
  });

  it("los archivos nuevos de CF5-A quedan en cero", () => {
    const mine = loadScanFiles([
      "components/ui/save-button.tsx",
      "components/ui/button.tsx",
      "components/configuracion/panels/practitioners/inline-save.tsx",
      "components/layout/write-rejection-net.tsx",
      "components/layout/write-rejection-listener.tsx",
      "components/layout/read-only-write-guard.tsx",
      "app/(app)/layout.tsx",
    ]);
    const off = saveOffenders(mine);
    expect(off, formatOffenders(off)).toEqual([]);
  });
});

describe("[CF5-A9] conteos del árbol ≤ baseline (solo bajan)", () => {
  const files = loadSaveScanFiles();

  it("unguardedTransitions", () => {
    const n = unguardedTransitions(files);
    if (n < baseline.unguardedTransitions) console.log(`[cf5-save-ratchets] unguardedTransitions bajó: ${baseline.unguardedTransitions} → ${n} (regrabar el baseline)`);
    expect(n).toBeLessThanOrEqual(baseline.unguardedTransitions);
  });

  it("primaryActionWithoutBusy", () => {
    const n = primaryActionWithoutBusy(files);
    if (n < baseline.primaryActionWithoutBusy) console.log(`[cf5-save-ratchets] primaryActionWithoutBusy bajó: ${baseline.primaryActionWithoutBusy} → ${n} (regrabar el baseline)`);
    expect(n).toBeLessThanOrEqual(baseline.primaryActionWithoutBusy);
  });
});
