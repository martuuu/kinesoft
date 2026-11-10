/**
 * MB2-TIER (§33 §4.1, contrato C-MB2-TIER con la enmienda E2): preferencias de UI POR DISPOSITIVO en la cookie `ks_ui`.
 *
 * Por qué una cookie y no `UserPreferences` ni localStorage:
 *   - por dispositivo (D-MB2-2): la PC de recepción con monitor chico quiere el modo tablet y la notebook del mismo
 *     usuario no; `UserPreferences` sigue al usuario entre equipos (`UserPreferences.sidebarCollapsed` sigue sin uso);
 *   - el server la lee en el SSR: `dashChrome` y `sidebarCollapsed` vivían solo en localStorage (`kinesoft:tweaks`) y
 *     se hidrataban después del primer pintado (`tweaks-context.tsx`, en un `startTransition`): quien eligió «Barra
 *     superior» veía el sidebar y después el salto. Con la cookie el HTML del server ya trae el chrome elegido.
 *
 * Formato: `v1:tier=auto|tablet&bar=fixed|floating&hide=0|1&chrome=sidebar|topbar&rail=0|1`. Sin `encodeURIComponent`
 * ni JSON: todos los caracteres son válidos en un cookie-value (RFC 6265) y el parseo es un split. `parseUiCookie` es
 * tolerante a propósito: una cookie vieja, de otra versión, editada a mano o truncada nunca rompe el layout, cae al
 * default clave por clave.
 *
 * Puro (sin DOM ni `server-only`): lo usan el layout `(app)` (server, para el SSR y el script de arranque) y
 * `components/layout/ui-prefs-context.tsx` (cliente).
 */

export const UI_COOKIE = "ks_ui";
const UI_COOKIE_VERSION = "v1";
/** Tope de lectura: el valor real mide ~55; algo de 200+ no es nuestro (o está roto) y no se parsea. */
export const UI_COOKIE_MAX_LENGTH = 200;
/** 400 días: el máximo que aceptan Chrome y Safari (RFC 6265bis); más largo lo recortan igual. */
export const UI_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
/** Lo despacha `set` de `useUiPrefs` después de escribir el atributo: `useUiTier` se re-suscribe con esto. */
export const UI_PREFS_EVENT = "k:ui-prefs";
/**
 * Clave del localStorage de Apariencia (`tweaks-context.tsx`, STORAGE_KEY). Acá solo se LEE para la migración
 * silenciosa del primer load sin cookie. No se renombra (br-brand: se perderían las preferencias).
 */
export const LEGACY_TWEAKS_KEY = "kinesoft:tweaks";

export type UiTierPref = "auto" | "tablet";
export type UiBarStyle = "fixed" | "floating";
export type UiChrome = "sidebar" | "topbar";
/** Lo que resulta en ESTE momento (ancho + forzado). Solo para comportamiento, nunca para markup (`useUiTier`). */
export type UiTier = "phone" | "tablet" | "desktop";

export type UiPrefs = {
  /** «Diseño de pantalla»: automático por ancho o tablet forzado (≥ 1024 se pinta como 768-1023). */
  tier: UiTierPref;
  /** Estilo de la barra inferior del celular (D-MB2-1 enmendada: flotante por defecto). */
  bar: UiBarStyle;
  /** Ocultar la barra al scrollear (default sí; con reduced motion nunca se oculta, lo resuelve el CSS de NAV). */
  hide: boolean;
  /** Barra lateral o superior en escritorio (ex `TweaksState.dashChrome`). */
  chrome: UiChrome;
  /** Sidebar contraído en riel (ex `TweaksState.sidebarCollapsed`, mismo default: contraído). */
  rail: boolean;
};

export const UI_DEFAULTS: UiPrefs = Object.freeze({
  tier: "auto",
  bar: "floating",
  hide: true,
  chrome: "sidebar",
  rail: true,
}) as UiPrefs;

/** Valores válidos por clave. Un `Map` y no un objeto: `__proto__`/`constructor` en la cookie no encuentran nada. */
const ENUMS = new Map<string, readonly string[]>([
  ["tier", ["auto", "tablet"]],
  ["bar", ["fixed", "floating"]],
  ["hide", ["0", "1"]],
  ["chrome", ["sidebar", "topbar"]],
  ["rail", ["0", "1"]],
]);

export function parseUiCookie(raw: string | null | undefined): UiPrefs {
  const out: UiPrefs = { ...UI_DEFAULTS };
  if (!raw || raw.length > UI_COOKIE_MAX_LENGTH || !raw.startsWith(`${UI_COOKIE_VERSION}:`)) return out;
  for (const pair of raw.slice(UI_COOKIE_VERSION.length + 1).split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!ENUMS.get(key)?.includes(value)) continue;
    switch (key) {
      case "tier":
        out.tier = value as UiTierPref;
        break;
      case "bar":
        out.bar = value as UiBarStyle;
        break;
      case "hide":
        out.hide = value === "1";
        break;
      case "chrome":
        out.chrome = value as UiChrome;
        break;
      case "rail":
        out.rail = value === "1";
        break;
    }
  }
  return out;
}

export function serializeUiCookie(p: UiPrefs): string {
  return (
    `${UI_COOKIE_VERSION}:tier=${p.tier}&bar=${p.bar}&hide=${p.hide ? 1 : 0}` +
    `&chrome=${p.chrome}&rail=${p.rail ? 1 : 0}`
  );
}

/** El string para `document.cookie`. `Secure` solo en HTTPS: en `next dev` por http el navegador la descartaría. */
export function uiCookieString(p: UiPrefs, opts: { secure: boolean }): string {
  return (
    `${UI_COOKIE}=${serializeUiCookie(p)}; Path=/; Max-Age=${UI_COOKIE_MAX_AGE_S}; SameSite=Lax` +
    (opts.secure ? "; Secure" : "")
  );
}

/**
 * Migración silenciosa: el primer load sin cookie toma `dashChrome` y `sidebarCollapsed` de lo que Apariencia guardaba
 * en localStorage (mismas reglas que `hydrateTweaks`); el resto, default. Basura → defaults, nunca tira.
 */
export function uiPrefsFromLegacyTweaks(raw: string | null): UiPrefs {
  let stored: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") stored = parsed as Record<string, unknown>;
  } catch {
    /* JSON roto: defaults */
  }
  return {
    ...UI_DEFAULTS,
    chrome: stored.dashChrome === "topbar" ? "topbar" : "sidebar",
    rail: typeof stored.sidebarCollapsed === "boolean" ? stored.sidebarCollapsed : UI_DEFAULTS.rail,
  };
}

type AttrTarget = { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };

/**
 * Los atributos de `<html>` que manda la cookie (los lee el CSS: barra inferior de NAV, chrome de CHROME, reglas de
 * tier del plugin `scripts/postcss-ui-tier.cjs`). MISMOS nombres y valores que `buildBootScript`.
 */
export function applyUiRootAttributes(el: AttrTarget, p: UiPrefs): void {
  el.setAttribute("data-k-chrome", p.chrome);
  el.setAttribute("data-k-bnav", p.bar);
  if (p.hide) el.setAttribute("data-k-bnav-autohide", "");
  else el.removeAttribute("data-k-bnav-autohide");
  if (p.tier === "tablet") el.setAttribute("data-ui-tier", "tablet");
  else el.removeAttribute("data-ui-tier");
}

/**
 * Al desmontar el AppShell (navegación blanda a una superficie que no es el workspace): ni el tier forzado ni la
 * paleta del usuario tienen que seguir pintando `/plataforma`, el portal o una página pública.
 */
export function clearUiRootAttributes(el: AttrTarget): void {
  for (const a of ["data-palette", "data-k-chrome", "data-k-bnav", "data-k-bnav-autohide", "data-ui-tier"]) {
    el.removeAttribute(a);
  }
}

/** El teléfono gana siempre (forzar tablet en un celular no tiene sentido); 768-1023 es tablet natural. */
export function uiTierFrom(m: { phone: boolean; narrow: boolean; forced: boolean }): UiTier {
  if (m.phone) return "phone";
  if (m.narrow || m.forced) return "tablet";
  return "desktop";
}

/**
 * C-MB2-T: la sugerencia «probá el diseño tablet» solo en una pantalla CHICA de escritorio (puntero fino,
 * `screen.width ≤ 1366`) con la ventana en el rango de escritorio (≥ 1024; debajo ya ES tablet). `screen.width` y no
 * el viewport: una ventana angosta en un monitor grande no es «pantalla chica». Sin dato (0/NaN) → no se sugiere.
 */
export function shouldSuggestTablet(i: { pointerFine: boolean; screenWidth: number; viewportWidth: number }): boolean {
  if (!i.pointerFine) return false;
  if (!(i.screenWidth > 0) || i.screenWidth > 1366) return false;
  return i.viewportWidth >= 1024;
}

/**
 * JSON para meter dentro de un `<script>` inline: `JSON.stringify` NO escapa `</script>` ni `<!--`. Los valores ya son
 * enums validados (`parseUiCookie`, `palettesForTenant`); esto es la segunda barrera por si algún día no lo fueran.
 */
function scriptJson(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Script inline de arranque (ex `paletteScript`, VX F-d): corre antes del primer pintado del shell y pone en `<html>`
 * `data-palette` y los atributos de la cookie. Sin cookie (`ui` null) lee `kinesoft:tweaks` igual que
 * `uiPrefsFromLegacyTweaks` (la cookie la escribe después el cliente, `UiPrefsProvider`). Paleta: la del server gana;
 * si no hay, la de localStorage si está en la lista de ESTE consultorio; si no, sky (misma precedencia que
 * `hydrateTweaks`). Todo en `try/catch`: storage bloqueado (Safari privado) o JSON roto → defaults, nunca un error.
 */
export function buildBootScript(input: {
  allowedPalettes: readonly string[];
  serverPalette: string | null;
  ui: UiPrefs | null;
}): string {
  return (
    "(function(){var d=document.documentElement,P=" +
    scriptJson(input.allowedPalettes) +
    ",p=" +
    scriptJson(input.serverPalette) +
    ",u=" +
    scriptJson(input.ui) +
    ",r=null;if(!p||!u){try{r=JSON.parse(window.localStorage.getItem(" +
    scriptJson(LEGACY_TWEAKS_KEY) +
    ')||"null")}catch(e){}}' +
    "if(!p&&r&&P.indexOf(r.palette)>=0)p=r.palette;" +
    "if(!u){u=" +
    scriptJson(UI_DEFAULTS) +
    ';if(r&&r.dashChrome==="topbar")u.chrome="topbar"}' +
    'try{d.setAttribute("data-palette",p||"sky");d.setAttribute("data-k-chrome",u.chrome);' +
    'd.setAttribute("data-k-bnav",u.bar);' +
    'if(u.hide)d.setAttribute("data-k-bnav-autohide","");else d.removeAttribute("data-k-bnav-autohide");' +
    'if(u.tier==="tablet")d.setAttribute("data-ui-tier","tablet");else d.removeAttribute("data-ui-tier")' +
    "}catch(e){}})();"
  );
}
