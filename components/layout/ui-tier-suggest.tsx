"use client";

import { useEffect, useState } from "react";
import { useUiPrefsOptional } from "./ui-prefs-context";
import { Button } from "@/components/ui/button";
import { IconMenu } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { TIER_SUGGEST_KEY } from "@/lib/ui-tier-suggest-constants";
import { shouldSuggestTablet, type UiPrefs, type UiTierPref } from "@/lib/ui-tier";

/**
 * MB2-TWK (C-MB2-T «Sugerencia», D-MB2-4: el modo tablet se fuerza solo desde Apariencia + UNA sugerencia).
 *
 * Quién la ve: una pantalla CHICA de escritorio (puntero fino, `screen.width ≤ 1366`) con la ventana en rango de
 * escritorio (≥ 1024; debajo ya es tablet) y «Diseño de pantalla» en Automático (`shouldSuggestTablet`,
 * `lib/ui-tier.ts`). Es el caso de la PC de recepción con monitor de 1366×768: el header de agenda y el sidebar de
 * escritorio se comen media pantalla y el modo tablet existe justamente para eso, pero nadie lo va a ir a buscar.
 *
 * Cuándo: después de 5 s sin tocar nada (no en medio de un clic ni mientras escribe), nunca con un Drawer abierto
 * (taparía su pie), y UNA sola vez por dispositivo (`localStorage` `kinesoft:ui-tier-suggest`, igual que la preferencia
 * misma, que es por dispositivo). La «vez» se gasta al mostrarla, no al contestar: si recarga con la tarjeta abierta,
 * no vuelve. Con el storage bloqueado (Safari privado) no se puede recordar → no se muestra: mejor nunca que cada vez.
 *
 * Por qué una tarjeta propia y no `useToast`: el Toast del repo admite UNA acción y esta pregunta tiene dos
 * («Probar» / «Ahora no»), y un toast se va solo a los 4,5 s (una pregunta no). Mismo aspecto que `ToastCard`
 * (`k-glass-strong k-toast`). La confirmación de después («Listo…» + Deshacer) sí es un toast del repo.
 *
 * La lógica es pura y exportada (`runTierSuggest`, `readTierSuggestEnv`, `tryTabletTier`) y la tarjeta no tiene hooks:
 * el test (`tests/unit/render/mb2-twk.test.tsx`) corre en node sin DOM.
 */

// [MB2-ZF2] fila 55: la clave vive en un módulo sin React para que los E2E la importen desde Node (antes la copiaban).
export { TIER_SUGGEST_KEY };
export const TIER_SUGGEST_IDLE_MS = 5000;
export const TIER_SUGGEST_TEXT =
  "Tu pantalla es chica: probá el diseño tablet, con el menú en riel y barras más compactas.";
export const TIER_TRIED_TEXT = "Listo. Lo cambiás en Apariencia.";

type SuggestStorage = { getItem(k: string): string | null; setItem?(k: string, v: string): void };

/** ¿Ya se mostró en este dispositivo? Sin storage o con storage bloqueado = sí (no se puede cumplir «una vez»). */
export function tierSuggestSeen(storage: SuggestStorage | null | undefined): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(TIER_SUGGEST_KEY) !== null;
  } catch {
    return true;
  }
}

function markTierSuggestSeen(storage: SuggestStorage | null | undefined): boolean {
  try {
    storage?.setItem?.(TIER_SUGGEST_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

export type TierSuggestEnv = {
  tier: UiTierPref;
  pointerFine: boolean;
  screenWidth: number;
  viewportWidth: number;
  /**
   * Hay una capa abierta que no se interrumpe: `<html data-k-drawer-open>` (lo pone el Drawer: un formulario) o
   * cualquier diálogo `[aria-modal="true"]` (Modal, Drawer, la guía de instalación en hoja o modal).
   */
  overlayOpen: boolean;
};

type WinLike = {
  matchMedia?: (q: string) => { matches: boolean };
  screen?: { width: number };
  innerWidth: number;
};

/**
 * Lee el entorno. `pointer: fine` (mouse o trackpad), no el ancho: una tablet de 1024 apaisada con puntero grueso ya
 * tiene su propio tier natural y no necesita la pregunta. Sin `matchMedia` (navegador muy viejo) = no fino.
 */
export function readTierSuggestEnv(
  win: WinLike,
  root: { hasAttribute(a: string): boolean; querySelector?(sel: string): unknown } | null,
  tier: UiTierPref
): TierSuggestEnv {
  let pointerFine = false;
  try {
    pointerFine = win.matchMedia?.("(pointer: fine)").matches === true;
  } catch {
    pointerFine = false;
  }
  return {
    tier,
    pointerFine,
    screenWidth: win.screen?.width ?? 0,
    viewportWidth: win.innerWidth,
    // [MB2-W2 integrador] También cualquier `[aria-modal="true"]`: la guía de instalación se abre sola a los 3 s del
    // primer ingreso y en ≥ 768 es un Modal (sin `data-k-drawer-open`); sin esto, a los 5 s la tarjeta aparecía encima
    // de la guía (dos preguntas a la vez, en el mismo primer ingreso). `fire` no muestra con una capa abierta y espera
    // a la próxima pausa: cerrar la guía es actividad y vuelve a contar los 5 s.
    overlayOpen: root?.hasAttribute("data-k-drawer-open") === true || !!root?.querySelector?.('[aria-modal="true"]'),
  };
}

function eligible(e: TierSuggestEnv): boolean {
  return e.tier === "auto" && shouldSuggestTablet(e);
}

export type TierSuggestDeps = {
  storage: SuggestStorage | null;
  readEnv: () => TierSuggestEnv;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
  /** Se suscribe a la actividad del usuario (puntero, teclado, rueda) y devuelve cómo desuscribirse. */
  onActivity: (fn: () => void) => () => void;
  show: () => void;
};

/**
 * Arma la sugerencia: si ya se vio o el dispositivo no califica, no arma nada (ni escucha eventos). Si no, cuenta 5 s
 * de quietud (cada actividad reinicia) y al cumplirse vuelve a mirar el entorno (pudo cambiar el tier, la ventana o
 * abrirse un Drawer): si sigue valiendo, anota la vez y muestra; si no, espera a la próxima pausa. Devuelve el cleanup.
 */
export function runTierSuggest(d: TierSuggestDeps): () => void {
  if (tierSuggestSeen(d.storage) || !eligible(d.readEnv())) return () => {};
  let timer: unknown = undefined;
  let done = false;
  let off: () => void = () => {};
  const stop = () => {
    done = true;
    off();
    if (timer !== undefined) d.clearTimer(timer);
    timer = undefined;
  };
  const fire = () => {
    timer = undefined;
    if (done) return;
    const e = d.readEnv();
    if (e.overlayOpen || !eligible(e) || tierSuggestSeen(d.storage)) return;
    // Si no se puede anotar, no se muestra: sin memoria volvería en cada carga.
    if (!markTierSuggestSeen(d.storage)) return stop();
    stop();
    d.show();
  };
  const arm = () => {
    if (done) return;
    if (timer !== undefined) d.clearTimer(timer);
    timer = d.setTimer(fire, TIER_SUGGEST_IDLE_MS);
  };
  off = d.onActivity(arm);
  arm();
  return stop;
}

type UiPrefsSetter = { set: (partial: Partial<UiPrefs>) => void };
type ToastSuccess = {
  success: (title: string, opts?: { action?: { label: string; onClick: () => void }; duration?: number }) => string;
};

/**
 * «Probar»: aplica el tier al instante (cookie + `data-ui-tier` en `<html>`, sin recargar: lo hace `set`) y avisa con
 * [Deshacer], que vuelve EXACTO a lo que había (`prev`, no «auto» fijo). 8 s y no los 4,5 del default: el riel le
 * cambia toda la pantalla y necesita un momento para decidir si le gusta.
 */
export function tryTabletTier(ui: UiPrefsSetter, prev: UiTierPref, toast: ToastSuccess): void {
  ui.set({ tier: "tablet" });
  toast.success(TIER_TRIED_TEXT, {
    duration: 8000,
    action: { label: "Deshacer", onClick: () => ui.set({ tier: prev }) },
  });
}

/** La tarjeta, sin hooks (el test la llama como función). */
export function TierSuggestCard({ onTry, onDismiss }: { onTry: () => void; onDismiss: () => void }) {
  return (
    <section
      role="region"
      aria-label="Sugerencia de diseño"
      className="k-glass-strong k-toast"
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        width: "min(380px, calc(100vw - 32px))",
        // Como Apariencia: arriba del contenido, debajo de modales (40), Drawers (45) y toasts (90).
        zIndex: 35,
        padding: 16,
        borderRadius: 16,
        boxShadow: "0 18px 48px rgba(15,30,51,0.18)",
        display: "grid",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <span
          aria-hidden
          style={{
            flex: "none",
            width: 40,
            height: 40,
            borderRadius: 12,
            background: "var(--sky-100)",
            color: "var(--sky-700)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <IconMenu size={20} />
        </span>
        {/* [MB2-W2 revisor B5] Aparece sola a los 5 s: `role="status"` para que el lector de pantalla la anuncie. */}
        <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 14.5, lineHeight: 1.45, color: "var(--navy-900)" }}>
          {TIER_SUGGEST_TEXT}
        </p>
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" size="md" onClick={onDismiss}>
          Ahora no
        </Button>
        <Button type="button" variant="primary" size="md" onClick={onTry}>
          Probar
        </Button>
      </div>
    </section>
  );
}

const ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel"] as const;

/**
 * Lo monta el AppShell en todas las pantallas del workspace. En SSR y hasta que se cumple la quietud no pinta nada (y
 * no usa `useToast`: la tarjeta con el toast se monta recién al mostrarse, así el shell se puede renderizar sin
 * `ToastProvider` en los tests). `onOpenAppearance` queda en la firma (contrato de W1) pero no se usa: el toast de
 * «Listo» ya nombra Apariencia y su única acción es Deshacer.
 */
export function UiTierSuggest(props: { onOpenAppearance?: () => void }) {
  void props.onOpenAppearance;
  const ui = useUiPrefsOptional();
  const tier = ui?.prefs.tier;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // El effect se re-arma si cambia el tier (p. ej. lo forzó desde Apariencia): el closure siempre ve el actual.
    if (tier === undefined) return;
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    return runTierSuggest({
      storage,
      readEnv: () => readTierSuggestEnv(window, document.documentElement, tier),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (id) => window.clearTimeout(id as number),
      onActivity: (fn) => {
        for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, fn, { passive: true });
        return () => {
          for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, fn);
        };
      },
      show: () => setOpen(true),
    });
  }, [tier]);

  // Si en el medio cambió a Tablet desde Apariencia, la pregunta ya no tiene sentido.
  if (!open || !ui || tier !== "auto") return null;
  return <TierSuggestLive ui={ui} prev={tier} onClose={() => setOpen(false)} />;
}

function TierSuggestLive({ ui, prev, onClose }: { ui: UiPrefsSetter; prev: UiTierPref; onClose: () => void }) {
  const toast = useToast();
  // [MB2-W2 revisor B5] Escape = «Ahora no» (como cualquier aviso que pregunta).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <TierSuggestCard
      onDismiss={onClose}
      onTry={() => {
        onClose();
        tryTabletTier(ui, prev, toast);
      }}
    />
  );
}
