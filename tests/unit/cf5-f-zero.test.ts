/**
 * CF5-F (§32, diseño UX §2 «CF5-F» y §5) · biblioteca, onboarding, cuenta, global, portal, turnero, `/invite` y Tweaks.
 *
 * - [CF5-F zero] los archivos de la sesión quedan en cero para los dos ratchets del guardado
 *   (`unguardedTransitions`, `primaryActionWithoutBusy`) y sin separadores de ruta. Lista propia (nadie edita una
 *   compartida).
 * - [CF5-F1] Tweaks: el guardado de una preferencia que falla avisa UNA vez (mismo `id` de toast), no en silencio.
 * - [CF5-F2] `light-save` (superficies livianas): clasifica lo que se tiró con el mismo copy que `SAVE_COPY` y deja
 *   pasar el control de flujo de Next.
 * - [CF5-F3] las superficies livianas NO importan `useSaveAction` (trae step-up, modal y la red global): usan
 *   `light-save` (try/catch explícito + busy).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { formatOffenders, loadScanFiles, saveOffenders } from "../helpers/save-scan";
import { findPathSeparators } from "./cf5-path-separators.test";
import { LIGHT_SAVE_COPY, lightThrownMessage } from "@/hooks/use-light-save";
import { SAVE_COPY } from "@/lib/save-action-core";
import { PREFS_SAVE_TOAST_ID, PREFS_SAVE_WARNING, persistPreference } from "@/components/layout/tweaks-context";
import { showToast, type ToastItem } from "@/components/ui/toast";

// `tweaks-context` importa las actions de preferencias ("use server" → sesión): se mockea la red, no la función bajo test.
vi.mock("@/lib/preferences", () => ({
  updateUserPreferences: async () => ({ ok: true }),
  updateAgendaViewPrefs: async () => ({ ok: true }),
}));

export const CF5_F_FILES = [
  // biblioteca
  "components/biblioteca/biblioteca-client.tsx",
  "components/biblioteca/bulk-assign-modal.tsx",
  "components/biblioteca/create-exercise-drawer.tsx",
  // onboarding (try/catch explícito vía `useLightSave`)
  "components/onboarding/onboarding-shell.tsx",
  "components/onboarding/step-nav.tsx",
  "components/onboarding/step-team.tsx",
  "components/onboarding/steps-agenda.tsx",
  "components/onboarding/steps-basic.tsx",
  "components/onboarding/steps-catalog.tsx",
  // cuenta
  "components/account/public-profile-form.tsx",
  "components/account/security-settings.tsx",
  "components/account/two-factor-challenge.tsx",
  "components/account/verify-access-form.tsx",
  // global
  "components/global/command-palette.tsx",
  "components/global/profile-menu.tsx",
  "components/global/settings-modal.tsx",
  // portal (try/catch explícito)
  "components/portal/whatsapp-consent-card.tsx",
  "components/portal/profile-change-form.tsx",
  // turnero (try/catch explícito)
  "components/booking/public-booking-wizard.tsx",
  "components/booking/booking-result.tsx",
  // pantallas (login/alta: try/catch explícito)
  // CF5-ZF5 (hallazgo 62): el hook liviano vive con los demás hooks.
  "hooks/use-light-save.ts",
  "components/screens/resend-verification.tsx",
  "components/screens/login-screen.tsx",
  "components/screens/signup-screen.tsx",
  "components/screens/forgot-screen.tsx",
  "components/screens/reset-screen.tsx",
  // /invite (try/catch explícito)
  "app/invite/[token]/accept-button.tsx",
  "app/invite/[token]/activate-form.tsx",
  // Tweaks
  "components/layout/tweaks-context.tsx",
];

/** Superficies livianas: try/catch explícito (`light-save`), nunca `useSaveAction`. */
const LIGHT_FILES = [
  "components/onboarding/step-team.tsx",
  "components/onboarding/steps-agenda.tsx",
  "components/onboarding/steps-basic.tsx",
  "components/onboarding/steps-catalog.tsx",
  "components/portal/whatsapp-consent-card.tsx",
  "components/booking/public-booking-wizard.tsx",
  "components/screens/resend-verification.tsx",
  "app/invite/[token]/accept-button.tsx",
  "app/invite/[token]/activate-form.tsx",
];

describe("[CF5-F zero] ratchets del guardado y separadores en cero", () => {
  it("biblioteca, onboarding, cuenta, global, portal, turnero, pantallas, /invite y Tweaks", () => {
    const off = saveOffenders(loadScanFiles(CF5_F_FILES));
    expect(off, formatOffenders(off)).toEqual([]);
  });

  it("sin separadores de ruta («Configuración → Profesionales») en esos archivos", () => {
    const hits = CF5_F_FILES.flatMap((f) => findPathSeparators(f, readFileSync(f, "utf8")));
    expect(hits.map((h) => `${h.file}:${h.line} ${h.snippet}`)).toEqual([]);
  });
});

describe("[CF5-F3] superficies livianas sin useSaveAction", () => {
  it.each(LIGHT_FILES)("%s usa light-save y no importa el hook", (f) => {
    const src = readFileSync(f, "utf8");
    expect(src).not.toMatch(/hooks\/use-save-action/);
    // [CF5-ZF5-10] hallazgo 62: `hooks/use-light-save` (antes `components/screens/light-save`).
    expect(src).toMatch(/hooks\/use-light-save/);
    expect(src).not.toMatch(/screens\/light-save/);
  });
});

describe("[CF5-F2] lightThrownMessage", () => {
  it("el copy es el mismo que el del hook (no se separan)", () => {
    expect(LIGHT_SAVE_COPY.network).toBe(SAVE_COPY.network);
    expect(LIGHT_SAVE_COPY.digest).toBe(SAVE_COPY.digest);
  });

  it("red (Chrome, Safari, Firefox) → «No pudimos conectar…»", () => {
    for (const m of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."])
      expect(lightThrownMessage(new TypeError(m))).toBe(SAVE_COPY.network);
  });

  it("redactado (digest) o un bug cualquiera → genérico, nunca el mensaje crudo", () => {
    expect(lightThrownMessage(Object.assign(new Error("secret stack"), { digest: "123" }))).toBe(SAVE_COPY.digest);
    expect(lightThrownMessage(new Error("x is undefined"))).toBe(SAVE_COPY.digest);
    expect(lightThrownMessage("string")).toBe(SAVE_COPY.digest);
    expect(lightThrownMessage(null)).toBe(SAVE_COPY.digest);
  });

  it("redirect()/notFound() de Next → null (se re-tira para que navegue)", () => {
    expect(lightThrownMessage(Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/x;307;" }))).toBeNull();
    expect(lightThrownMessage(Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_NOT_FOUND" }))).toBeNull();
  });
});

describe("[CF5-F1] Tweaks: el guardado de una preferencia avisa si falla, una sola vez", () => {
  /** Toast falso que apila como el real (`showToast`: mismo `id` reemplaza). */
  function fakeToasts() {
    let list: ToastItem[] = [];
    let n = 0;
    const warn = (title: string, opts: { description: string; id: string }) => {
      list = showToast(list, { id: opts.id ?? `t${n++}`, tone: "warning", title, description: opts.description } as ToastItem).toasts;
    };
    return { warn, list: () => list };
  }

  it("ok → sin aviso; devuelve true", async () => {
    const t = fakeToasts();
    await expect(persistPreference(async () => ({ ok: true }), t.warn)).resolves.toBe(true);
    expect(t.list()).toHaveLength(0);
  });

  it("ok:false (solo lectura, patch rechazado) → aviso de advertencia con el copy y el id fijos", async () => {
    const t = fakeToasts();
    await expect(persistPreference(async () => ({ ok: false }), t.warn)).resolves.toBe(false);
    expect(t.list()).toHaveLength(1);
    expect(t.list()[0]).toMatchObject({ id: PREFS_SAVE_TOAST_ID, tone: "warning", title: PREFS_SAVE_WARNING.title });
  });

  it("throw (sin red) → el mismo aviso, y la promesa no rechaza (antes `void` sin catch)", async () => {
    const t = fakeToasts();
    await expect(
      persistPreference(async () => {
        throw new TypeError("Failed to fetch");
      }, t.warn)
    ).resolves.toBe(false);
    expect(t.list()).toHaveLength(1);
  });

  it("varios toggles fallando seguidos → UN solo aviso en pantalla (mismo id)", async () => {
    const t = fakeToasts();
    await Promise.all([
      persistPreference(async () => ({ ok: false }), t.warn),
      persistPreference(async () => {
        throw new TypeError("Load failed");
      }, t.warn),
      persistPreference(async () => ({ ok: false }), t.warn),
    ]);
    expect(t.list()).toHaveLength(1);
    expect(t.list()[0].id).toBe(PREFS_SAVE_TOAST_ID);
  });

  it("los dos guardados del provider (paleta y toggles de la semana) pasan por persistPreference", () => {
    const src = readFileSync("components/layout/tweaks-context.tsx", "utf8");
    expect(src).not.toMatch(/void updateUserPreferences\(/);
    expect(src.match(/persistPreference\(\s*\(\) => updateUserPreferences\(/g)).toHaveLength(2);
  });
});
