import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * CF5-ZF6 (revisión final, `wip-20/cf5-final-review.md` FR-1..FR-6) · el diálogo que no aparecía nunca.
 *
 * En el React canary de Next 14.2, un `setState` hecho ANTES del primer `await` adentro de una transition async (la
 * `fn` de `save.run`, o un `<form action={async…}>`) se pinta recién cuando la transition termina. Si ahí se abre un
 * `useConfirm` y la transition espera su respuesta, se cuelga para siempre: «Desconectando…» sin diálogo (FR-1 Mercado
 * Pago propio, FR-2 del consultorio) o «Guardar» que no hace nada (FR-3, cambiar la obra social con copago propio).
 * Regla: confirmar ANTES de `save.run`; ninguna form action async confirma antes de su primer `await`.
 *
 * vitest corre React estable sin clics ni effects: el ratchet es estático (AST de TypeScript, como el barrido del
 * revisor) y la lógica nueva de FR-4/FR-5 va pura.
 */
vi.mock("@/lib/mp-connect-actions", () => ({
  disconnectMpAccount: vi.fn(),
  setMpLinksDelegated: vi.fn(),
  startMpConnect: vi.fn(),
}));

import {
  confirmBeforeAwaitOffenders,
  confirmScanFiles,
  formatConfirmOffenders,
  scanConfirmBeforeAwait,
} from "../helpers/confirm-before-await-scan";
import { lightBusyKey } from "@/hooks/use-light-save";
import { settleTurnoMutation } from "@/components/patients/profile/views/turnos-view-logic";
import { CLINIC_DISCONNECT_CONFIRM, CLINIC_MP_COPY, disconnectClinicAccount } from "@/components/configuracion/panels/clinic-mp-account-card";

const src = (rel: string) => readFileSync(rel, "utf8");
const MY_MP = "components/configuracion/panels/my-mp-panel.tsx";
const CLINIC_MP = "components/configuracion/panels/clinic-mp-account-card.tsx";
const EDIT_PATIENT = "components/patients/profile/edit-patient-drawer.tsx";

/** Reemplaza `from` por `to` exactamente una vez (si el fuente cambió, la mutación tiene que fallar fuerte). */
function mutate(text: string, from: string, to: string): string {
  expect(text.split(from).length - 1, `la mutación no encontró: ${from}`).toBe(1);
  return text.replace(from, to);
}

describe("[CF5-ZF6-1] ratchet: ningún diálogo antes del primer `await` de una transition", () => {
  it("todo `app/`, `components/` y `hooks/` en 0 (los `run`, `runPlanWrite`, `runRaw`, `runCreate`, `start*` y las form actions)", () => {
    const { offenders, runSites, formSites } = scanConfirmBeforeAwait(confirmScanFiles());
    expect(formatConfirmOffenders(offenders)).toBe("");
    // El barrido no quedó vacío por un cambio de API (el 10-nov: 216 `fn` de `run`/`start*` y 20 form actions con handler local; el revisor contó 248 y 24 con un criterio más ancho).
    expect(runSites).toBeGreaterThan(150);
    expect(formSites).toBeGreaterThan(10);
  });
});

describe("[CF5-ZF6-2] el ratchet ve los tres cuelgues si se revierten (mutación en memoria de los archivos reales)", () => {
  it("FR-1: `disconnectOwnMp(confirm)` adentro de `save.run` (la helper hace `await confirm(…)` en su primera línea)", () => {
    let t = src(MY_MP);
    t = mutate(t, "    if (!(await confirm(DISCONNECT_CONFIRM))) return;\n    await save.run(", "    await save.run(");
    t = mutate(t, "disconnectOwnMp(async () => true)", "disconnectOwnMp(confirm)");
    const off = confirmBeforeAwaitOffenders([MY_MP], { [MY_MP]: t });
    expect(off).toHaveLength(1);
    expect(off[0].call).toMatch(/^disconnectOwnMp\(confirm\) → confirm$/);
  });

  it("FR-2: `{ confirm, runStepUp, … }` a `disconnectClinicAccount` (que hace `await deps.confirm(…)`)", () => {
    const t = mutate(src(CLINIC_MP), "confirm: async () => true, runStepUp", "confirm, runStepUp");
    const off = confirmBeforeAwaitOffenders([CLINIC_MP], { [CLINIC_MP]: t });
    expect(off).toHaveLength(1);
    expect(off[0].call).toBe("disconnectClinicAccount(confirm) → deps.confirm");
  });

  it("FR-3: `<form action={submit}>` con `await confirm(ask)` antes del primer `await` de red", () => {
    const t0 = src(EDIT_PATIENT);
    const from = t0.indexOf("        onSubmit={(e) => {");
    const to = t0.indexOf("        onInput={onFormInput}");
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const t = `${t0.slice(0, from)}        action={submit}\n${t0.slice(to)}`;
    const off = confirmBeforeAwaitOffenders([EDIT_PATIENT], { [EDIT_PATIENT]: t });
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({ site: "action={…}", call: "confirm" });
  });
});

describe("[CF5-ZF6-3] el ratchet no marca los patrones correctos (fixtures)", () => {
  const HELPER = "components/__zf6__/helper.ts";
  const VIEW = "components/__zf6__/view.tsx";
  const helper = `
    export async function asksFirst(deps: { confirm: (o: unknown) => Promise<boolean> }) {
      if (!(await deps.confirm({}))) return null;
      return { ok: true as const, data: 1 };
    }
    export async function asksAfterAwait(server: () => Promise<number>, confirm: () => Promise<boolean>) {
      const n = await server();
      return n > 0 && (await confirm()) ? { ok: true as const, data: n } : null;
    }
  `;
  const scan = (body: string) =>
    confirmBeforeAwaitOffenders([VIEW], {
      [HELPER]: helper,
      [VIEW]: `import { asksFirst, asksAfterAwait } from "./helper";\n${body}`,
    });

  it("confirmar ANTES del `run`, pasar `async () => true`, o una helper que pregunta después de su `await` → 0", () => {
    expect(
      scan(`async function a(save: any, confirm: any) {
        if (!(await confirm({}))) return;
        await save.run(() => asksFirst({ confirm: async () => true }));
        await save.run(async () => asksAfterAwait(async () => 1, confirm));
        await save.run(async () => { const r = await fetch("x"); return (await confirm({})) ? r : null; });
      }`)
    ).toEqual([]);
  });

  it("los mismos con el diálogo adentro → cada uno marcado (directo, posicional, en objeto, `useCallback` y `formAction`)", () => {
    const off = scan(`function C({ save, confirm, ask }: any) {
      const onSave = useCallback(async () => { await ask({}); }, []);
      save.run(() => asksFirst({ confirm }));
      save.run(async () => { await confirm({}); });
      startTransition(async () => { ask({}); await fetch("x"); });
      runPlanWrite(onSave);
      return <form action={async () => { if (!(await confirm({}))) return; }}><button formAction={onSave} /></form>;
    }`);
    expect(off.map((o) => o.call)).toEqual(["asksFirst(confirm) → deps.confirm", "confirm", "ask", "ask", "confirm", "ask"]);
  });

  it("`window.open` no es un diálogo y un `<Toast action={…}>` no es una form action", () => {
    expect(
      scan(`function C({ save }: any) {
        save.run(async () => { window.open("x"); await fetch("x"); });
        return <Toast action={async () => { confirm("x"); }} />;
      }`)
    ).toEqual([]);
  });
});

describe("[CF5-ZF6-4] FR-1/FR-2: Mercado Pago confirma antes del guardado, con el mismo copy", () => {
  it("las dos cards confirman ANTES de `save.run` y le pasan a la helper `async () => true`", () => {
    const my = src(MY_MP);
    const myFn = my.slice(my.indexOf("async function disconnect()"), my.indexOf("async function toggleDelegation()"));
    expect(myFn.indexOf("await confirm(DISCONNECT_CONFIRM)")).toBeGreaterThan(0);
    expect(myFn.indexOf("await confirm(DISCONNECT_CONFIRM)")).toBeLessThan(myFn.indexOf("save.run("));
    expect(myFn).toContain("disconnectOwnMp(async () => true)");
    const clinic = src(CLINIC_MP);
    const cFn = clinic.slice(clinic.indexOf("async function onDisconnect()"), clinic.indexOf("async function onToggleDelegation()"));
    expect(cFn.indexOf("await confirm(CLINIC_DISCONNECT_CONFIRM)")).toBeGreaterThan(0);
    expect(cFn.indexOf("await confirm(CLINIC_DISCONNECT_CONFIRM)")).toBeLessThan(cFn.indexOf("save.run("));
    expect(cFn).toContain("confirm: async () => true");
  });

  it("`CLINIC_DISCONNECT_CONFIRM` es lo que pregunta la helper (el copy de la card y el de la helper no se separan)", async () => {
    expect(CLINIC_DISCONNECT_CONFIRM).toEqual({
      title: CLINIC_MP_COPY.disconnectTitle,
      message: CLINIC_MP_COPY.disconnectMessage,
      confirmLabel: CLINIC_MP_COPY.disconnect,
      tone: "danger",
    });
    const asked: unknown[] = [];
    const disconnect = vi.fn();
    const r = await disconnectClinicAccount({
      confirm: async (o) => (asked.push(o), false),
      runStepUp: (async () => ({ ok: true })) as never,
      disconnect: disconnect as never,
    });
    expect(r).toBeNull();
    expect(asked).toEqual([CLINIC_DISCONNECT_CONFIRM]);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("el JSDoc de `useTrackedConfirm` ya no describe el patrón prohibido (confirmar adentro del `run`)", () => {
    const t = src("components/configuracion/panels/use-tracked-confirm.ts");
    expect(t).not.toMatch(/confirman ADENTRO de la función exportada que corre en `save\.run`/);
    expect(t).toMatch(/se confirma ANTES de `save\.run`/);
  });
});

describe("[CF5-ZF6-5] FR-3: Editar paciente envía por `onSubmit`, no por form action", () => {
  it("`onSubmit` con `preventDefault` + `submit(new FormData(…))`, guarda de doble envío y ningún `action=` en el form", () => {
    const t = src(EDIT_PATIENT);
    expect(t).not.toMatch(/action=\{submit\}/);
    expect(t).toMatch(/onSubmit=\{\(e\) => \{\s*e\.preventDefault\(\);[\s\S]*?void submit\(new FormData\(e\.currentTarget\)\)/);
    expect(t).toMatch(/if \(submitting\.current\) return;\s*submitting\.current = true;/);
    // `submit` sigue mirando la compuerta del hook y el drawer sigue con su dirty-guard.
    expect(t).toMatch(/const submit = async \(formData: FormData\) => \{\s*\/\/[^\n]*\n\s*if \(save\.busy\) return;/);
    expect(t).toMatch(/<Drawer[^>]*dirty=\{dirty\}/);
  });
});

describe("[CF5-ZF6-6] FR-4: `useLightSave` lee la clave del botón de un ref (form action del «Invitar»)", () => {
  it("con `activeKey` retenido por la transition del form (null) y `isPending`, la clave sale del ref", () => {
    expect(lightBusyKey(null, true, "invite")).toBe("invite");
    expect(lightBusyKey("invite", true, "invite")).toBe("invite");
    expect(lightBusyKey("accept:1", true, "invite")).toBe("accept:1");
    // Terminado (sin pending): ningún botón trabaja aunque el ref guarde la última clave.
    expect(lightBusyKey(null, false, "invite")).toBeNull();
  });

  it("`lastKey` es un `useRef` (no estado) y `isBusy` pasa por `lightBusyKey`", () => {
    const t = src("hooks/use-light-save.ts");
    expect(t).toContain("const lastKey = useRef<string | null>(null);");
    expect(t).toContain("lastKey.current = key;");
    expect(t).not.toMatch(/setLastKey/);
    expect(t).toContain("lightBusyKey(activeKey, isPending, lastKey.current) === key");
  });
});

describe("[CF5-ZF6-7] FR-5: Turnos de la ficha vuelve a ser optimista (el parche va antes del `run`)", () => {
  it("`skipped` deshace el parche (ya no es «nada») y no recarga planes ni saldos ([CF5-P1])", () => {
    const log: string[] = [];
    const h = { commit: () => log.push("commit"), rollback: () => log.push("rollback"), onChanged: () => log.push("reload") };
    settleTurnoMutation({ kind: "skipped" }, h);
    expect(log).toEqual(["rollback"]);
    log.length = 0;
    settleTurnoMutation({ kind: "ok", data: undefined }, h);
    expect(log).toEqual(["commit", "reload"]);
    log.length = 0;
    settleTurnoMutation({ kind: "rejected", error: "x" }, h);
    settleTurnoMutation({ kind: "cancelled" }, h);
    expect(log).toEqual(["rollback", "rollback"]);
  });

  // BC4 (ARC-U-AG): «Eliminar» pasó a «Archivar» (`archive`, seguido del [Deshacer] `undoArchive`); misma regla.
  it("en la vista, `if (save.busy) return` y el parche (estado / archivado) van ANTES de `save.run`, fuera de `fn`", () => {
    const t = src("components/patients/profile/views/turnos-view.tsx");
    const setStatus = t.slice(t.indexOf("const setStatus = async"), t.indexOf("const archive = async"));
    const run1 = setStatus.indexOf("save.run(");
    expect(setStatus.indexOf("if (save.busy) return;")).toBeGreaterThan(0);
    expect(setStatus.indexOf("if (save.busy) return;")).toBeLessThan(setStatus.indexOf("patchBooking(b.id, { status });"));
    expect(setStatus.indexOf("patchBooking(b.id, { status });")).toBeLessThan(run1);
    expect(setStatus.slice(run1)).not.toContain("patchBooking(b.id, { status });");
    const remove = t.slice(t.indexOf("const archive = async"), t.indexOf("const undoArchive = async"));
    const run2 = remove.indexOf("save.run(");
    expect(remove.indexOf("if (save.busy) return;")).toBeLessThan(remove.indexOf("if (restoreBooking) dropBooking(b.id);"));
    expect(remove.indexOf("if (restoreBooking) dropBooking(b.id);")).toBeLessThan(run2);
  });
});

describe("[CF5-ZF6-8] FR-6: el error inline del intento anterior se limpia en el mismo clic", () => {
  it("`run` limpia `error`/`fieldErrors` ANTES de `startTransition` (salvo `errorTo: \"none\"`)", () => {
    const t = src("hooks/use-save-action.ts");
    const run = t.slice(t.indexOf("const run = useCallback("), t.indexOf("const isBusy = useCallback("));
    const clear = run.indexOf('if (o.errorTo !== "none") {\n      setError(null);\n      setFieldErrors(undefined);');
    expect(clear).toBeGreaterThan(0);
    expect(clear).toBeLessThan(run.indexOf("startTransition(async"));
  });
});
