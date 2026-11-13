import { describe, it, expect, vi } from "vitest";

/**
 * F1 EJ-US (W2; `wip-20/bc-design-f1.md` C-EJ5, C-EJ6, C-EJ9, §A.4) · lógica pura del cajón «Ejercicios compartidos»:
 * peso y descanso en el form (kg con coma, precarga de los defaults del ejercicio, las dos claves siempre), la pestaña
 * de WhatsApp que se abre en el clic y el portapapeles con el link creado a pedido. Símbolos reales; los navegadores
 * (ventana, portapapeles) se inyectan.
 */
import {
  EXERCISE_SHARES_COPY,
  EXERCISE_SHARE_WAYS_COPY,
  PRESCRIPTION_FIELDS,
  WEIGHT_KG_FIELD,
  copyToClipboard,
  displayLink,
  exerciseDefaultsNote,
  nativeShareVisible,
  navigateWhenReady,
  prescriptionFromForm,
  prescriptionSummary,
  readPrescriptionForm,
  validatePrescription,
  weightRestInputs,
  whatsAppRecipientNotice,
  type PendingWindow,
} from "@/components/patients/profile/exercise-share-logic";
import { EXERCISE_SHARE_LINK_COPY, EXERCISE_SHARE_PRESCRIPTION_KEYS } from "@/lib/exercise-share-types";
import { WEIGHT_COPY } from "@/lib/exercise-link-logic";
import type { SaveOutcome } from "@/lib/save-action-core";

const form = (o: Record<string, string>) => ({ get: (k: string) => (k in o ? o[k] : null) });

describe("[EJ-US1] peso (kg con coma) y descanso en la indicación", () => {
  it("«2,5» kg → 2500 g y 90 s; las 7 claves viajan siempre (vacío = null, el server no precarga encima)", () => {
    const r = readPrescriptionForm(form({ sets: "3", reps: "12", [WEIGHT_KG_FIELD]: "2,5", restSeconds: "90" }));
    expect(r).toEqual({
      ok: true,
      value: { sets: 3, reps: 12, durationSeconds: null, weightGrams: 2500, restSeconds: 90, frequency: null, instructions: null },
    });
    const empty = readPrescriptionForm(form({}));
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(Object.keys(empty.value).sort()).toEqual([...EXERCISE_SHARE_PRESCRIPTION_KEYS].sort());
      expect(empty.value.weightGrams).toBeNull();
      expect(empty.value.restSeconds).toBeNull();
    }
    // Punto y «kg» también valen (se tipea como venga).
    const dot = readPrescriptionForm(form({ [WEIGHT_KG_FIELD]: "10.5 kg" }));
    expect(dot.ok && dot.value.weightGrams).toBe(10500);
  });

  it("el error del peso habla en kg (no en gramos) y va con la clave del schema", () => {
    const step = readPrescriptionForm(form({ [WEIGHT_KG_FIELD]: "2,25" }));
    expect(step).toEqual({ ok: false, fieldErrors: { weightGrams: [WEIGHT_COPY.step] } });
    const junk = readPrescriptionForm(form({ [WEIGHT_KG_FIELD]: "dos", reps: "0" }));
    expect(junk.ok).toBe(false);
    if (!junk.ok) {
      expect(junk.fieldErrors.weightGrams).toEqual([WEIGHT_COPY.invalid]);
      expect(Object.keys(junk.fieldErrors).sort()).toEqual(["reps", "weightGrams"]);
    }
    const big = readPrescriptionForm(form({ [WEIGHT_KG_FIELD]: "301" }));
    expect(big.ok ? null : big.fieldErrors.weightGrams).toEqual([WEIGHT_COPY.range]);
  });

  it("descanso fuera de 1..900 → error en `restSeconds`; los errores de campo cubren las claves nuevas", () => {
    expect(PRESCRIPTION_FIELDS).toEqual(expect.arrayContaining(["weightGrams", "restSeconds"]));
    const r = validatePrescription(prescriptionFromForm(form({ restSeconds: "901" })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fieldErrors)).toEqual(["restSeconds"]);
    const zero = readPrescriptionForm(form({ restSeconds: "0" }));
    expect(zero.ok).toBe(false);
  });

  it("precarga: al compartir, los defaults del ejercicio; al editar, lo guardado", () => {
    expect(weightRestInputs({ weightGrams: 2500, restSeconds: 60 })).toEqual({ weightKg: "2,5", restSeconds: "60" });
    expect(weightRestInputs({ weightGrams: null, restSeconds: null })).toEqual({ weightKg: "", restSeconds: "" });
    expect(weightRestInputs(undefined)).toEqual({ weightKg: "", restSeconds: "" });
    // Lo precargado vuelve idéntico por el form (ida y vuelta sin perder el medio kilo).
    const back = readPrescriptionForm(form({ [WEIGHT_KG_FIELD]: weightRestInputs({ weightGrams: 12500 }).weightKg }));
    expect(back.ok && back.value.weightGrams).toBe(12500);
    expect(exerciseDefaultsNote({ defaultWeightGrams: 2500, defaultRestSeconds: 90 })).toBe(
      "Precargado del ejercicio: 2,5 kg · Descanso 1 min 30 s."
    );
    expect(exerciseDefaultsNote({ defaultWeightGrams: null, defaultRestSeconds: null })).toBeNull();
    expect(exerciseDefaultsNote(null)).toBeNull();
  });

  it("el resumen de la fila suma «2,5 kg · Descanso 60 s» (mismo formato que el portal y el link)", () => {
    const p = { sets: 3, reps: 12, durationSeconds: null, frequency: "3 veces por semana", instructions: null, weightGrams: 2500, restSeconds: 60 };
    expect(prescriptionSummary(p)).toBe("3 × 12 · 2,5 kg · Descanso 60 s · 3 veces por semana");
    expect(prescriptionSummary({ ...p, sets: null, reps: null, frequency: null, weightGrams: null })).toBe("Descanso 60 s");
  });
});

describe("[EJ-US2] maneras de compartir: WhatsApp, portapapeles, hoja nativa", () => {
  const win = (): PendingWindow & { closed: boolean } => {
    const w = {
      opener: {} as unknown,
      location: { href: "" },
      closed: false,
      close() {
        w.closed = true;
      },
    };
    return w;
  };

  it("WhatsApp: la pestaña abierta en el clic recibe el wa.me cuando responde la action, sin `opener`", async () => {
    const w = win();
    let resolve!: (o: SaveOutcome<{ waUrl: string }>) => void;
    const pending = new Promise<SaveOutcome<{ waUrl: string }>>((r) => (resolve = r));
    const done = navigateWhenReady(w, pending, (d) => d.waUrl);
    expect(w.location.href).toBe(""); // todavía en blanco: la ventana ya existe (Safari iOS)
    resolve({ kind: "ok", data: { waUrl: "https://wa.me/5491122334455?text=Hola" } });
    await done;
    expect(w.location.href).toBe("https://wa.me/5491122334455?text=Hola");
    expect(w.opener).toBeNull();
    expect(w.closed).toBe(false);
  });

  it("si la action no da ok (rechazo, sin red, doble clic) la pestaña en blanco se cierra", async () => {
    for (const out of [
      { kind: "rejected", error: EXERCISE_SHARE_LINK_COPY.notLive },
      { kind: "thrown", error: "x" },
      { kind: "skipped" },
      { kind: "cancelled" },
    ] as SaveOutcome<{ waUrl: string }>[]) {
      const w = win();
      await navigateWhenReady(w, Promise.resolve(out), (d) => d.waUrl);
      expect(w.closed, out.kind).toBe(true);
      expect(w.location.href).toBe("");
    }
    // Ventana bloqueada por el navegador (null): no explota.
    await expect(navigateWhenReady(null, Promise.resolve({ kind: "ok", data: { waUrl: "u" } }), (d) => d.waUrl)).resolves.toMatchObject({ kind: "ok" });
  });

  it("sin celular válido se avisa; `hidden` no dice nada (no confirma que haya un número)", () => {
    expect(whatsAppRecipientNotice("invalid")).toBe(EXERCISE_SHARE_WAYS_COPY.noPhone);
    expect(whatsAppRecipientNotice("hidden")).toBeNull();
    expect(whatsAppRecipientNotice("ok")).toBeNull();
  });

  it("copiar: link ya creado → writeText; creado a pedido → ClipboardItem con la promesa (arranca en el clic)", async () => {
    const writeText = vi.fn(async () => {});
    expect(await copyToClipboard({ clipboard: { writeText } }, "https://x/e/abc")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://x/e/abc");

    const write = vi.fn(async (items: unknown[]) => {
      // El navegador resuelve la promesa del ítem: acá la esperamos como haría él.
      await (items[0] as { blob: Promise<Blob> }).blob;
    });
    const makeItem = vi.fn((blob: Promise<Blob>) => ({ blob }));
    let resolve!: (t: string | null) => void;
    const text = new Promise<string | null>((r) => (resolve = r));
    const done = copyToClipboard({ clipboard: { writeText, write }, makeItem }, text);
    // `write` se llamó ANTES de que el texto exista (dentro del gesto).
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);
    resolve("https://x/e/new");
    expect(await done).toBe(true);
    const blob = await makeItem.mock.calls[0][0];
    expect(await blob.text()).toBe("https://x/e/new");
  });

  it("copiar: sin ClipboardItem espera el texto; sin link (falló la action) o sin portapapeles → false, nunca tira", async () => {
    const writeText = vi.fn(async () => {});
    expect(await copyToClipboard({ clipboard: { writeText } }, Promise.resolve("https://x/e/z"))).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith("https://x/e/z");
    expect(await copyToClipboard({ clipboard: { writeText } }, Promise.resolve(null))).toBe(false);
    const write = vi.fn(async (items: unknown[]) => {
      await (items[0] as { blob: Promise<Blob> }).blob;
    });
    expect(await copyToClipboard({ clipboard: { write }, makeItem: (blob) => ({ blob }) }, Promise.resolve(null))).toBe(false);
    expect(await copyToClipboard({ clipboard: null }, "u")).toBe(false);
    const denied = vi.fn(async () => {
      throw new DOMException("no", "NotAllowedError");
    });
    expect(await copyToClipboard({ clipboard: { writeText: denied } }, "u")).toBe(false);
  });

  it("«Compartir…» solo con hoja nativa y fuera del escritorio; el recuadro muestra el link sin https://", () => {
    expect(nativeShareVisible({ hasShare: true, tier: "phone" })).toBe(true);
    expect(nativeShareVisible({ hasShare: true, tier: "tablet" })).toBe(true);
    expect(nativeShareVisible({ hasShare: true, tier: "desktop" })).toBe(false);
    expect(nativeShareVisible({ hasShare: false, tier: "phone" })).toBe(false);
    expect(displayLink("https://app.consultorio.online/e/AbCdEfGhJkLm")).toBe("app.consultorio.online/e/AbCdEfGhJkLm");
  });
});

describe("[EJ-US3] lo que deja de andar se dice antes de confirmar", () => {
  it("quitar un compartido con link avisa que el link también se apaga (EJ-XS lo limpia en el mismo UPDATE)", () => {
    const withLink = EXERCISE_SHARES_COPY.revokeConfirm("Puente", true);
    expect(withLink.message).toMatch(/link que compartiste deja de abrirse/);
    expect(withLink.tone).toBe("danger");
    expect(EXERCISE_SHARES_COPY.revokeConfirm("Puente").message).not.toMatch(/link/);
    expect(EXERCISE_SHARES_COPY.revokedWithLink.description).toMatch(/link también/);
  });

  it("regenerar y desactivar dicen que el anterior deja de andar en el acto; desactivar recuerda la vista previa de WhatsApp", () => {
    expect(EXERCISE_SHARE_WAYS_COPY.rotateConfirm.message).toMatch(/el anterior deja de andar en el acto/);
    expect(EXERCISE_SHARE_WAYS_COPY.disableConfirm.message).toMatch(/deja de andar en el acto/);
    expect(EXERCISE_SHARE_WAYS_COPY.disableConfirm.message).toContain(EXERCISE_SHARE_LINK_COPY.previewStays);
    expect(EXERCISE_SHARE_WAYS_COPY.disableConfirm.tone).toBe("danger");
    // El aviso del cajón (D-EJ-5, §G) es el literal del contrato.
    expect(EXERCISE_SHARE_WAYS_COPY.warning).toBe(EXERCISE_SHARE_LINK_COPY.warning);
    expect(EXERCISE_SHARE_WAYS_COPY.previewStays).toBe(EXERCISE_SHARE_LINK_COPY.previewStays);
  });
});
