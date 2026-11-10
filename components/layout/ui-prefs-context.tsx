"use client";

import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  LEGACY_TWEAKS_KEY,
  UI_PREFS_EVENT,
  applyUiRootAttributes,
  parseUiCookie,
  serializeUiCookie,
  uiCookieString,
  uiPrefsFromLegacyTweaks,
  uiTierFrom,
  type UiPrefs,
  type UiTier,
} from "@/lib/ui-tier";

/**
 * MB2-TIER (C-MB2-TIER): preferencias de UI por dispositivo (cookie `ks_ui`, `lib/ui-tier.ts`).
 *
 * Lo monta el layout `(app)` ARRIBA de `TweaksProvider` (y no el AppShell): `TweaksProvider` publica `t.dashChrome` y
 * `t.sidebarCollapsed` a pantallas que ya los leen (agenda, Inicio, `/sala`) y ahora los toma de acá; si el provider
 * fuera más adentro, Tweaks no lo vería y esas pantallas pintarían el chrome viejo en el SSR.
 *
 * - `initial` = la cookie parseada en el server: el SSR y la hidratación ven lo mismo (sin salto de chrome).
 * - `hasCookie` false = primer load: migración silenciosa desde `kinesoft:tweaks` (ver `useEffect` de abajo).
 * - `set(partial)` escribe la cookie y los atributos de `<html>` AL INSTANTE (sin recargar ni esperar a React) y
 *   despacha `k:ui-prefs` para `useUiTier`.
 */
type UiPrefsValue = {
  prefs: UiPrefs;
  set: (partial: Partial<UiPrefs>) => void;
};

const UiPrefsContext = createContext<UiPrefsValue | null>(null);

/** Escribe cookie + atributos + evento. Cada paso en su `try`: una cookie bloqueada no impide aplicar el atributo. */
function writeUiPrefs(next: UiPrefs): void {
  if (typeof document === "undefined") return;
  try {
    document.cookie = uiCookieString(next, { secure: window.location.protocol === "https:" });
  } catch {
    /* cookies bloqueadas: vale para esta pantalla */
  }
  try {
    applyUiRootAttributes(document.documentElement, next);
  } catch {
    /* sin <html> (no pasa en el navegador) */
  }
  try {
    window.dispatchEvent(new Event(UI_PREFS_EVENT));
  } catch {
    /* ignore */
  }
}

/** Mezcla y valida: un valor fuera del enum vuelve al default de esa clave (round-trip por el parser tolerante). */
function merge(cur: UiPrefs, partial: Partial<UiPrefs>): UiPrefs {
  return parseUiCookie(serializeUiCookie({ ...cur, ...partial }));
}

function samePrefs(a: UiPrefs, b: UiPrefs): boolean {
  return a.tier === b.tier && a.bar === b.bar && a.hide === b.hide && a.chrome === b.chrome && a.rail === b.rail;
}

export function UiPrefsProvider({
  initial,
  hasCookie,
  children,
}: {
  initial: UiPrefs;
  hasCookie: boolean;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState<UiPrefs>(initial);
  // Copia sincrónica: dos `set` seguidos en el mismo tick acumulan sobre el último, no sobre un closure viejo.
  const prefsRef = useRef(prefs);

  const set = useCallback((partial: Partial<UiPrefs>) => {
    const next = merge(prefsRef.current, partial);
    prefsRef.current = next;
    writeUiPrefs(next);
    setPrefs(next);
  }, []);

  // Migración silenciosa (primer load sin cookie): el script de arranque ya pintó con lo de `kinesoft:tweaks`; acá se
  // escribe la cookie (aun si da los defaults: así el próximo load ya no migra) y, si difiere de lo del SSR, se aplica
  // como transición (mismo motivo que la hidratación de Tweaks, MB-Z: un update urgente que llega por contexto a un
  // Suspense todavía deshidratado obliga a React a tirar el HTML del server de toda la página).
  useEffect(() => {
    if (hasCookie) return;
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(LEGACY_TWEAKS_KEY);
    } catch {
      /* storage bloqueado: defaults */
    }
    const migrated = uiPrefsFromLegacyTweaks(raw);
    const prev = prefsRef.current;
    prefsRef.current = migrated;
    writeUiPrefs(migrated);
    if (!samePrefs(prev, migrated)) startTransition(() => setPrefs(migrated));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(() => ({ prefs, set }), [prefs, set]);
  return <UiPrefsContext.Provider value={value}>{children}</UiPrefsContext.Provider>;
}

export function useUiPrefs(): UiPrefsValue {
  const ctx = useContext(UiPrefsContext);
  if (!ctx) throw new Error("useUiPrefs must be used within UiPrefsProvider");
  return ctx;
}

/** Como `useUiPrefs`, pero null fuera del provider (render tests que montan Tweaks o el shell sueltos). */
export function useUiPrefsOptional(): UiPrefsValue | null {
  return useContext(UiPrefsContext);
}

// ── useUiTier ────────────────────────────────────────────────────────────────────────────────────────────────────
// Mismos cortes que el CSS: teléfono = `(max-width:767px)`, tablet natural = 768-1023 (`--k-tablet` del plugin).
const PHONE_QUERY = "(max-width: 767px)";
const NARROW_QUERY = "(max-width: 1023px)";

let queries: { phone: MediaQueryList; narrow: MediaQueryList } | null = null;
function mediaQueries() {
  if (!queries) {
    // Un solo lugar del shell que pregunta el ancho por JS (C-MB2-TIER: los `matchMedia` sueltos que dependen del tier
    // migran a `useUiTier`).
    const mq = (q: string) => window.matchMedia(q);
    queries = { phone: mq(PHONE_QUERY), narrow: mq(NARROW_QUERY) };
  }
  return queries;
}

function subscribeUiTier(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const { phone, narrow } = mediaQueries();
  for (const m of [phone, narrow]) {
    // Safari < 14 solo tiene `addListener`.
    if (typeof m.addEventListener === "function") m.addEventListener("change", onChange);
    else m.addListener(onChange);
  }
  window.addEventListener(UI_PREFS_EVENT, onChange);
  return () => {
    for (const m of [phone, narrow]) {
      if (typeof m.removeEventListener === "function") m.removeEventListener("change", onChange);
      else m.removeListener(onChange);
    }
    window.removeEventListener(UI_PREFS_EVENT, onChange);
  };
}

function readUiTier(): UiTier {
  const forced = document.documentElement.getAttribute("data-ui-tier") === "tablet";
  if (typeof window.matchMedia !== "function") return forced ? "tablet" : "desktop";
  const { phone, narrow } = mediaQueries();
  return uiTierFrom({ phone: phone.matches, narrow: narrow.matches, forced });
}

/**
 * `"phone" | "tablet" | "desktop"` según el ancho y el modo tablet forzado. **Solo para comportamiento** (qué abre un
 * botón, si un panel es hoja o popover), **nunca para markup**: el server no sabe el ancho, así que su snapshot es
 * tablet si está forzado y desktop si no, y un markup distinto por tier saltaría al hidratar. Lo visual va por CSS
 * (`@media (--k-tablet-down)` etc., plugin `scripts/postcss-ui-tier.cjs`).
 */
export function useUiTier(): UiTier {
  const forced = useContext(UiPrefsContext)?.prefs.tier === "tablet";
  return useSyncExternalStore(subscribeUiTier, readUiTier, () => (forced ? "tablet" : "desktop"));
}

// ── usePrefersReducedMotion ──────────────────────────────────────────────────────────────────────────────────────
// [MB2-W2 integrador] La barra inferior usaba `useReducedMotionConfig` de framer solo para LEER esta preferencia: eso la
// sumaba como importador nº 22 de framer-motion (ratchet C-F3.7 de `public-surface-imports.test.ts`, tope 21). Con
// `MotionConfig reducedMotion="user"` (ui-providers) framer responde exactamente esta media query, así que leerla
// nativa da el mismo valor sin arrastrar framer al archivo. Vive acá porque este módulo ya es el único del shell que
// pregunta media queries por JS.
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const m = window.matchMedia(REDUCED_MOTION_QUERY);
  // Safari < 14 solo tiene `addListener`.
  if (typeof m.addEventListener === "function") m.addEventListener("change", onChange);
  else m.addListener(onChange);
  return () => {
    if (typeof m.removeEventListener === "function") m.removeEventListener("change", onChange);
    else m.removeListener(onChange);
  };
}

function readReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/**
 * ¿El sistema pide «reducir movimiento»? Server = false (el SSR no lo sabe; quien lo usa es comportamiento, como el
 * autohide de la barra, nunca markup). Se actualiza en vivo si el usuario cambia la preferencia.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false);
}
