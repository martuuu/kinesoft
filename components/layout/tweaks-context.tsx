"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  startTransition,
  useState,
  type ReactNode,
} from "react";
import { updateAgendaViewPrefs, updateUserPreferences } from "@/lib/preferences";
import type { AgendaPrefs, Palette, ReceptionLayout } from "@/lib/preferences-constants";
import { GENERAL_PALETTES, palettesForTenant } from "@/lib/brand-palettes";
import { useToast } from "@/components/ui/toast";
import { useUiPrefsOptional } from "./ui-prefs-context";

// BR-P: el tipo es el de `lib/preferences-constants.ts` (generales + de marca); antes era una copia de la unión.
export type { Palette };
export type DashChrome = "sidebar" | "topbar";
/**
 * [HF-2a] (D-LL1) Cómo avisa la agenda que un paciente está en sala de espera: el punto lima que late (default) o el
 * borde de la card que late. Lo lee el CSS (`data-waiting-cue` de `<html>`, `app/globals.css`), no React: cambiarlo
 * no re-renderiza ninguna card.
 */
export type WaitingCue = "dot" | "border";

/**
 * Lo que guarda «Apariencia» (ex «Tweaks», §20.18: se mantiene y se arreglan sus opciones rotas).
 *
 * PL-F1c: se quitaron `agendaView` («Timeline / Semana / Lista») y `patientCard` («Card de paciente»): eran del
 * prototipo y nadie los leía (la agenda decide la vista por URL y `mode-toggle.tsx`; la ficha no tiene variantes).
 * Si vuelven, que sea con un lector real y su test (`tests/unit/render/pl-f1c-tweaks.test.tsx`).
 */
export type TweaksState = {
  palette: Palette;
  /** MB2-TIER: con `UiPrefsProvider` arriba (layout `(app)`) sale de la cookie `ks_ui` (`chrome`), no de localStorage. */
  dashChrome: DashChrome;
  /** MB2-TIER: ídem, `rail` de la cookie. */
  sidebarCollapsed: boolean;
  /** [HF-2a] «Aviso de espera» de la agenda (D-LL1). Solo localStorage: es una preferencia de esta pantalla. */
  waitingCue: WaitingCue;
  /** Panel cerrado. No se persiste: cada carga arranca cerrado (el panel abierto tapaba contenido). */
  minimised: boolean;
};

const DEFAULTS: TweaksState = {
  palette: "sky",
  dashChrome: "sidebar",
  sidebarCollapsed: true,
  waitingCue: "dot",
  minimised: true,
};

const STORAGE_KEY = "kinesoft:tweaks";
/**
 * BR-P: sin `allowed` explícito, solo las generales. Una paleta de marca (hoy «tmp») se acepta únicamente si el
 * consultorio activo la tiene (`palettesForTenant(Tenant.palette)`, que pasa el layout como `tenantPalette`): un
 * usuario que la eligió en TMP y entra a otro consultorio ve sky, no los colores de TMP.
 */
const GENERAL: readonly Palette[] = GENERAL_PALETTES;

/**
 * Estado inicial desde lo guardado en el navegador. Puro (exportado para el test). Ignora claves viejas
 * (`agendaView`, `patientCard`), valores fuera de rango y `minimised` (siempre arranca cerrado). La paleta del
 * server (`serverPalette`), si viene, gana sobre la del navegador: es la que sigue al usuario entre dispositivos y
 * la misma que guarda Perfil → Ajustes.
 */
export function hydrateTweaks(
  raw: string | null,
  serverPalette?: Palette | null,
  allowed: readonly Palette[] = GENERAL
): TweaksState {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") stored = parsed as Record<string, unknown>;
  } catch {
    /* JSON roto: defaults */
  }
  // BR-P: una paleta del server que este consultorio no ofrece (la de marca de otro) NO cae a la del navegador: se
  // pinta el default. Si no, el localStorage de la misma PC podría traer la de marca por la puerta de atrás.
  const palette = serverPalette
    ? allowed.includes(serverPalette)
      ? serverPalette
      : DEFAULTS.palette
    : allowed.includes(stored.palette as Palette)
      ? (stored.palette as Palette)
      : DEFAULTS.palette;
  return {
    palette,
    dashChrome: stored.dashChrome === "topbar" ? "topbar" : "sidebar",
    sidebarCollapsed: typeof stored.sidebarCollapsed === "boolean" ? stored.sidebarCollapsed : DEFAULTS.sidebarCollapsed,
    waitingCue: stored.waitingCue === "border" ? "border" : "dot",
    minimised: true,
  };
}

/**
 * PF1.0-a: copias locales de `DEFAULT_PREFERENCES` (los 3 toggles de la semana), `RECEPTION_LAYOUTS` y el default de
 * `receptionLayout`. Antes se importaban como VALORES de `lib/preferences-constants.ts`, que trae zod (los schemas de
 * patch) y los textos de las KPIs del dashboard: este provider monta en el layout de `(app)`, así que zod (~13 kB
 * gz) y el chunk de strings del dashboard («Pacientes activos», «Turnos de hoy»…) iban a TODAS las rutas del
 * workspace. `tests/unit/render/pf1-shell.test.tsx` afirma que estas copias siguen iguales a las de ese módulo.
 */
export const SHELL_DEFAULT_AGENDA: AgendaPrefs = {
  agendaShowWeekHeader: true,
  agendaShowSaturday: true,
  agendaShowSunday: true,
};
export const SHELL_RECEPTION_LAYOUTS: readonly ReceptionLayout[] = ["board", "list", "flow"];
export const SHELL_DEFAULT_RECEPTION_LAYOUT: ReceptionLayout = "board";
const DEFAULT_AGENDA = SHELL_DEFAULT_AGENDA;

/**
 * RX-0 (C-RX2): guarda la cara de `/sala` elegida en Apariencia. Optimista: `apply(next)` ya se hizo antes de
 * llamar; acá se espera al server y, si falla (solo lectura, red caída, patch rechazado), se vuelve a `prev`, pero
 * SOLO si este pedido sigue siendo el último (`isLatest`): con dos clics rápidos (Lista → Flujo) la respuesta tardía
 * de un pedido viejo no puede pisar lo elegido después. Puro y exportado para el test (sin DOM no hay effects).
 * Devuelve si quedó guardado.
 */
export async function persistReceptionLayout(
  next: ReceptionLayout,
  prev: ReceptionLayout,
  deps: {
    save: (v: ReceptionLayout) => Promise<{ ok: boolean }>;
    apply: (v: ReceptionLayout) => void;
    isLatest: () => boolean;
  }
): Promise<boolean> {
  let ok = false;
  try {
    ok = (await deps.save(next)).ok;
  } catch {
    ok = false;
  }
  if (!ok && deps.isLatest()) deps.apply(prev);
  return ok;
}

/**
 * [CF5-F1] (§32, diseño UX §2 «CF5-F»): el guardado de una preferencia (paleta, los toggles de la semana) era
 * fire-and-forget (la action con `void`, sin mirar el resultado): si fallaba (sin red, solo lectura, patch rechazado) el cambio se
 * veía aplicado y al recargar volvía el anterior, sin una palabra. Ahora sigue siendo optimista y sin toast de éxito
 * (§1d: toggles), pero si falla avisa con un toast de advertencia. Todos con el MISMO `id`: varios toggles fallando
 * seguidos (p. ej. sin red) reemplazan el mismo aviso en vez de apilar uno por clic. No se vuelve atrás: el cambio vale
 * en esta pantalla y no molesta trabajar (era la intención de PL-F1c); solo se avisa que no va a sobrevivir.
 */
export const PREFS_SAVE_TOAST_ID = "prefs-save";
export const PREFS_SAVE_WARNING = {
  title: "No pudimos guardar tu preferencia",
  description: "Se ve aplicada en esta pantalla, pero puede volver a la anterior cuando recargues.",
} as const;

type WarnFn = (title: string, opts: { description: string; id: string }) => unknown;

/** Puro (exportado para el test): corre `save` y, si devuelve `ok: false` o tira, avisa. Devuelve si quedó guardado. */
export function persistPreference(save: () => Promise<{ ok: boolean }>, warn: WarnFn): Promise<boolean> {
  const fail = () => {
    warn(PREFS_SAVE_WARNING.title, { description: PREFS_SAVE_WARNING.description, id: PREFS_SAVE_TOAST_ID });
    return false;
  };
  // `save` se llama en el acto (no en un `.then`): el pedido sale en el mismo clic, como antes.
  let pending: Promise<{ ok: boolean }>;
  try {
    pending = save();
  } catch {
    return Promise.resolve(fail());
  }
  return pending.then((r) => (r.ok ? true : fail())).catch(fail);
}

function useToastWarningOrNull(): WarnFn | null {
  try {
    return useToast().warning;
  } catch {
    return null;
  }
}

type Ctx = {
  t: TweaksState;
  set: <K extends keyof TweaksState>(key: K, value: TweaksState[K]) => void;
  /**
   * Per-user agenda preferences. Unlike `t` (localStorage-only chrome
   * tweaks), these are server-backed in `UserPreferences` — seeded from
   * the server at mount and persisted on change so they follow the user
   * across devices and stay in sync with /configuracion.
   */
  agenda: AgendaPrefs;
  setAgenda: <K extends keyof AgendaPrefs>(key: K, value: AgendaPrefs[K]) => void;
  /**
   * RX: cara de `/sala` («Tablero», «Lista y panel», «Flujo»). Server-backed en `agendaPrefs.receptionLayout`
   * (no en localStorage: `/sala` es SSR y la PC de recepción es compartida, brief RX §3). Se llama
   * `receptionLayout` y nunca «view»: la agenda ya tiene `view` por URL y el contexto tenía `agendaView`.
   */
  receptionLayout: ReceptionLayout;
  /** Optimista; si `updateAgendaViewPrefs` falla vuelve al valor anterior (`persistReceptionLayout`). */
  setReceptionLayout: (v: ReceptionLayout) => void;
};

const TweaksContext = createContext<Ctx | null>(null);

function sameTweaks(a: TweaksState, b: TweaksState): boolean {
  return (
    a.palette === b.palette &&
    a.dashChrome === b.dashChrome &&
    a.sidebarCollapsed === b.sidebarCollapsed &&
    a.waitingCue === b.waitingCue &&
    a.minimised === b.minimised
  );
}

export function TweaksProvider({
  children,
  initialAgenda,
  initialPalette = null,
  tenantPalette = null,
  initialReceptionLayout = SHELL_DEFAULT_RECEPTION_LAYOUT,
}: {
  children: ReactNode;
  initialAgenda?: AgendaPrefs;
  /** PL-F1c: `UserPreferences.palette` (lo lee el layout `(app)`). null = sin server (tests, demo). */
  initialPalette?: Palette | null;
  /**
   * BR-P: `Tenant.palette` del consultorio activo (lo lee el layout `(app)`). Decide si una paleta de marca se puede
   * pintar acá (`palettesForTenant`). null/ausente = solo las generales.
   */
  tenantPalette?: string | null;
  /** RX-0: `agendaPrefs.receptionLayout` ya sanitizado (layout `(app)`). Sin server: "board". */
  initialReceptionLayout?: ReceptionLayout;
}) {
  // BR-P: lista estable por consultorio (el layout no cambia `tenantPalette` sin una carga completa: el cambio de
  // consultorio navega con `window.location.assign`).
  const allowed = useMemo(() => palettesForTenant(tenantPalette), [tenantPalette]);
  const allowedRef = useRef(allowed);
  allowedRef.current = allowed;
  // [CF5-F1] `warning` estable para los callbacks memoizados. En `(app)` el provider de toasts está arriba
  // (`UIProviders`, C-F3.3); los render tests montan `TweaksProvider` suelto (sin toasts) y ahí el aviso no se ve.
  // `useToast` llama siempre a su `useContext` antes de tirar: el orden de hooks no cambia.
  const warn = useToastWarningOrNull();
  const warnRef = useRef<WarnFn | null>(warn);
  warnRef.current = warn;
  // MB2-TIER (C-MB2-TIER): `dashChrome` y `sidebarCollapsed` pasan a la cookie `ks_ui` (por dispositivo, la lee el
  // server: el SSR ya trae el chrome elegido y se va el salto). Con el provider presente, el `t` publicado los toma de
  // ahí y `set` los manda ahí; sin él (render tests sueltos) siguen como antes, en el estado local + localStorage.
  const ui = useUiPrefsOptional();
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const uiChrome = ui?.prefs.chrome;
  const uiRail = ui?.prefs.rail;
  const [t, setT] = useState<TweaksState>(() => ({
    ...DEFAULTS,
    palette: initialPalette && allowed.includes(initialPalette) ? initialPalette : DEFAULTS.palette,
    ...(ui ? { dashChrome: ui.prefs.chrome, sidebarCollapsed: ui.prefs.rail } : {}),
  }));
  // Mismo objeto mientras no cambie nada (el effect de persistencia compara por identidad).
  const shown = useMemo<TweaksState>(
    () =>
      uiChrome === undefined || uiRail === undefined || (t.dashChrome === uiChrome && t.sidebarCollapsed === uiRail)
        ? t
        : { ...t, dashChrome: uiChrome, sidebarCollapsed: uiRail },
    [t, uiChrome, uiRail]
  );
  const [agenda, setAgendaState] = useState<AgendaPrefs>(initialAgenda ?? DEFAULT_AGENDA);
  const [receptionLayout, setReceptionLayoutState] = useState<ReceptionLayout>(() =>
    SHELL_RECEPTION_LAYOUTS.includes(initialReceptionLayout) ? initialReceptionLayout : SHELL_DEFAULT_RECEPTION_LAYOUT
  );
  // Copia sincrónica del valor vigente (el «previo» del rollback no puede salir de un closure viejo) y número del
  // último pedido (ver `persistReceptionLayout`).
  const receptionLayoutRef = useRef(receptionLayout);
  const receptionReq = useRef(0);

  // Hydrate from localStorage once (la paleta del server gana: ver `hydrateTweaks`).
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      /* storage bloqueado: defaults */
    }
    const hydrated = hydrateTweaks(raw, initialPalette, allowedRef.current);
    // MB2-TIER: con la cookie, chrome y riel ya vienen del server; lo viejo de localStorage no los pisa (y sin cambios
    // reales no hay update ninguno, ver abajo).
    const cur = uiRef.current?.prefs;
    const next = cur ? { ...hydrated, dashChrome: cur.chrome, sidebarCollapsed: cur.rail } : hydrated;
    // MB-Z (integrador, CLS 0,18 a 360/390 en Semana/Lista/Recepción): este effect corre cuando el layout ya hidrató
    // pero el Suspense de `agenda/loading.tsx` (la página) todavía no. Un update urgente que llega por contexto a un
    // Suspense deshidratado obliga a React 18 a tirar el HTML del server y renderizar TODA la página en el cliente
    // (medido con un MutationObserver: se borraba y recreaba `.agendaRoot` entero; el `SsrHold` de la vista no podía
    // salvar nada). Como transición, React espera a hidratar y aplica después. Y sin cambios (lo más común: nada
    // guardado o lo mismo que el default) no se toca el estado, así no hay update ninguno.
    startTransition(() => setT((prev) => (sameTweaks(prev, next) ? prev : next)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist + apply palette to <html>.
  // Orquestador (16-oct, antes de la demo en `next dev`): el estado inicial (defaults) NO se persiste. Este effect
  // corría en el mismo commit que la hidratación y escribía los defaults en localStorage antes de que se aplicara lo
  // guardado; con StrictMode (dev) el segundo pase de la hidratación ya leía los defaults y la Apariencia elegida se
  // perdía al recargar. Solo se escribe cuando `t` dejó de ser el objeto inicial (un cambio real o la hidratación).
  // MB2-TIER: se persiste lo PUBLICADO (`shown`): chrome y riel de la cookie quedan reflejados en localStorage, así
  // un rollback del código (que vuelve a leer solo localStorage) encuentra lo último elegido.
  const initialTRef = useRef(shown);
  useEffect(() => {
    const t = shown;
    document.documentElement.setAttribute("data-palette", t.palette);
    // [HF-2a] Sin atributo = punto (el default también en el SSR, antes de hidratar).
    if (t.waitingCue === "border") document.documentElement.setAttribute("data-waiting-cue", "border");
    else document.documentElement.removeAttribute("data-waiting-cue");
    if (t === initialTRef.current) return;
    try {
      // `minimised` no se guarda: cada carga arranca con el panel cerrado.
      const persisted = {
        palette: t.palette,
        dashChrome: t.dashChrome,
        sidebarCollapsed: t.sidebarCollapsed,
        waitingCue: t.waitingCue,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
    } catch {
      /* ignore */
    }
  }, [shown]);

  const set: Ctx["set"] = useCallback((key, value) => {
    // BR-P: una paleta que este consultorio no ofrece no se aplica ni se guarda (el panel no la muestra; red).
    if (key === "palette" && !allowedRef.current.includes(value as Palette)) return;
    // MB2-TIER: chrome y riel van a la cookie (`useUiPrefs().set`: cookie + atributo al instante). El estado local
    // se alinea igual, para que `t` no quede con un valor viejo si el provider se fuera.
    const uiNow = uiRef.current;
    if (uiNow && key === "dashChrome") uiNow.set({ chrome: value as DashChrome });
    if (uiNow && key === "sidebarCollapsed") uiNow.set({ rail: value as boolean });
    setT((prev) => ({ ...prev, [key]: value }));
    // PL-F1c (M1 del barrido): la paleta solo iba a localStorage y el dashboard la pisaba con la del server al
    // cargar: elegías «mint» acá y al pasar por Inicio volvía la anterior. Ahora se guarda en el server, como
    // `setAgenda`. [CF5-F1] Si falla (p. ej. en solo lectura) no sobrevive a la recarga y se avisa una vez.
    if (key === "palette")
      void persistPreference(
        () => updateUserPreferences({ palette: value as Palette }),
        (title, opts) => warnRef.current?.(title, opts)
      );
  }, []);

  const setAgenda: Ctx["setAgenda"] = useCallback((key, value) => {
    // Optimistic local update keeps the UI instant…
    setAgendaState((prev) => ({ ...prev, [key]: value }));
    // …then persist server-side. A failure never blocks the user (the toggle just won't survive a reload), but since
    // [CF5-F1] it says so with one deduped warning instead of failing in silence.
    void persistPreference(
      () => updateUserPreferences({ [key]: value } as Partial<AgendaPrefs>),
      (title, opts) => warnRef.current?.(title, opts)
    );
  }, []);

  const setReceptionLayout: Ctx["setReceptionLayout"] = useCallback((v) => {
    const prev = receptionLayoutRef.current;
    if (v === prev) return;
    const apply = (x: ReceptionLayout) => {
      receptionLayoutRef.current = x;
      setReceptionLayoutState(x);
    };
    apply(v);
    const req = ++receptionReq.current;
    void persistReceptionLayout(v, prev, {
      save: (x) => updateAgendaViewPrefs({ receptionLayout: x }),
      apply,
      isLatest: () => receptionReq.current === req,
    });
  }, []);

  const value = useMemo(
    () => ({ t: shown, set, agenda, setAgenda, receptionLayout, setReceptionLayout }),
    [shown, set, agenda, setAgenda, receptionLayout, setReceptionLayout]
  );

  return <TweaksContext.Provider value={value}>{children}</TweaksContext.Provider>;
}

export function useTweaks() {
  const ctx = useContext(TweaksContext);
  if (!ctx) throw new Error("useTweaks must be used within TweaksProvider");
  return ctx;
}

/**
 * RX-0 (C-RX2): como `useTweaks`, pero null fuera del provider en vez de tirar. Lo usa `SalaClient` para elegir la
 * cara (`useTweaksOptional()?.receptionLayout ?? initialLayout`): sus render tests lo montan sin `TweaksProvider`.
 */
export function useTweaksOptional(): Ctx | null {
  return useContext(TweaksContext);
}
