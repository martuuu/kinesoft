/**
 * [MB2-PWA · C-MB2-INSTALL] Lógica pura de la guía de instalación: qué navegador es, qué pasos mostrar, si ya está
 * instalada y cuándo abrir la guía sola. La usan el launcher del workspace (`components/pwa/install-guide-launcher.tsx`),
 * la guía (`components/pwa/install-guide.tsx`) y, en PP, el portal del paciente: por eso no importa nada de React ni
 * del navegador (todo entra por parámetro) y es apta para superficies públicas (guard
 * `tests/unit/mb2-install-guide-public.test.ts`). API congelada al cerrar MB2-W2 (la consume PP).
 *
 * Por qué una guía propia y no el mini-infobar de Chrome: iPhone no tiene prompt (hay que ir a Compartir), y en iPhone
 * los avisos push funcionan solo con la app instalada (ADR-034). En Chromium el `beforeinstallprompt` se captura y el
 * botón «Instalar» de la guía lo dispara (`components/pwa/install-prompt.ts`).
 */
import { BRAND_NAME } from "@/lib/brand";
import { INSTALL_ENTRY_COPY } from "@/lib/pwa-install-core";

// Lo que usa el shell (clave del dispositivo, standalone, host canónico, apertura automática) vive en
// `pwa-install-core.ts` para no arrastrar este módulo al first load; acá se reexporta (API única de C-MB2-INSTALL).
export {
  INSTALL_GUIDE_KEY,
  INSTALL_AUTO_SHOW_QUIET_MS,
  INSTALL_ENTRY_COPY,
  isStandalone,
  canonicalHostOf,
  autoShowVerdict,
  shouldAutoShow,
  safeLocalStorage,
  readInstallGuideState,
  writeInstallGuideState,
} from "@/lib/pwa-install-core";
export type {
  InstallGuideState,
  PwaWindowLike,
  AutoShowInput,
  AutoShowVerdict,
  StorageLike,
} from "@/lib/pwa-install-core";

export type InstallPlatform =
  | "android-chrome"
  | "android-samsung"
  | "android-firefox"
  | "ios-safari"
  | "ios-other"
  | "windows-chromium"
  | "mac-chromium"
  | "mac-safari"
  | "desktop-firefox"
  | "in-app"
  | "unknown";

/**
 * Navegadores embebidos (Instagram, Facebook, WhatsApp, TikTok, LINE, Snapchat, LinkedIn) y el WebView de Android
 * (`; wv)`): ninguno instala. Van primero porque su UA también dice iPhone/Android/Chrome.
 */
const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Line\/|musical_ly|TikTok|BytedanceWebview|Snapchat|LinkedInApp|; wv\)/;
/** Navegadores de iOS que no son Safari (todos WebKit por dentro, pero el «Agregar a inicio» es de Safari). */
const IOS_OTHER = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo|Ddg\//;
const CHROMIUM = /Chrome\/|Chromium\/|Edg\//;

/**
 * `maxTouchPoints`: iPadOS ≥ 13 manda el UA de Safari de Mac; lo único que lo delata es el táctil (> 1, como
 * `isIosDevice` de `lib/web-push-types.ts`). Windows con pantalla táctil sigue siendo Windows (el UA dice Windows).
 */
export function detectInstallPlatform(ua: string, maxTouchPoints: number): InstallPlatform {
  if (!ua) return "unknown";
  if (IN_APP.test(ua)) return "in-app";
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) {
    return IOS_OTHER.test(ua) ? "ios-other" : "ios-safari";
  }
  if (/Android/.test(ua)) {
    if (/Firefox\//.test(ua)) return "android-firefox";
    if (/SamsungBrowser\//.test(ua)) return "android-samsung";
    return "android-chrome";
  }
  if (/Firefox\//.test(ua)) return "desktop-firefox";
  if (/Windows NT/.test(ua)) return CHROMIUM.test(ua) ? "windows-chromium" : "unknown";
  if (/Macintosh|Mac OS X/.test(ua)) {
    if (CHROMIUM.test(ua)) return "mac-chromium";
    return /Safari\//.test(ua) ? "mac-safari" : "unknown";
  }
  return "unknown";
}

/** Pestañas de la guía (prototipo `design_source/mb2/instalar.html`, en ese orden). */
export type InstallTab = "android" | "ios" | "windows" | "mac-chromium" | "mac-safari" | "firefox" | "in-app";
export const INSTALL_TABS: readonly { id: InstallTab; label: string }[] = [
  { id: "android", label: "Android" },
  { id: "ios", label: "iPhone y iPad" },
  { id: "windows", label: "Windows" },
  { id: "mac-chromium", label: "Mac (Chrome o Edge)" },
  { id: "mac-safari", label: "Mac (Safari)" },
  { id: "firefox", label: "Firefox" },
  { id: "in-app", label: "Desde otra app" },
];

const TAB_OF: Record<InstallPlatform, InstallTab> = {
  "android-chrome": "android",
  "android-samsung": "android",
  "android-firefox": "android",
  "ios-safari": "ios",
  "ios-other": "ios",
  "windows-chromium": "windows",
  "mac-chromium": "mac-chromium",
  "mac-safari": "mac-safari",
  "desktop-firefox": "firefox",
  "in-app": "in-app",
  // Linux/ChromeOS u otro: la pestaña del prototipo por defecto. Sin «Tu equipo» (la guía no sabe cuál es).
  unknown: "android",
};
const TAB_DEFAULT: Record<InstallTab, InstallPlatform> = {
  android: "android-chrome",
  ios: "ios-safari",
  windows: "windows-chromium",
  "mac-chromium": "mac-chromium",
  "mac-safari": "mac-safari",
  firefox: "desktop-firefox",
  "in-app": "in-app",
};

export function installTabOf(p: InstallPlatform): InstallTab {
  return TAB_OF[p];
}

/** La pestaña de la plataforma detectada muestra SUS pasos (Samsung, Firefox de Android); las otras, los del default. */
export function platformForTab(tab: InstallTab, detected: InstallPlatform): InstallPlatform {
  return TAB_OF[detected] === tab ? detected : TAB_DEFAULT[tab];
}

/** Ícono inline dentro del texto de un paso: va donde está `{i}` (ver `stepPlainText`). */
export type InstallStepIcon = "menu-v" | "menu-h" | "menu-lines" | "share" | "install";
export type InstallStep = { text: string; icon?: InstallStepIcon; detail?: string };
export type InstallNote = { tone: "warn" | "info"; text: string };
/** `prompt` = botón «Instalar» del navegador; `copy` = «Copiar el link» (desde acá no se puede instalar). */
export type InstallAction = "prompt" | "copy" | "none";
export type InstallContent = { steps: InstallStep[]; note: InstallNote | null; action: InstallAction };

/** El texto del paso sin el lugar del ícono (lo que lee el test del copy y lo que queda si el ícono no carga). */
export function stepPlainText(step: InstallStep): string {
  return step.text.replace(/\s*\{i\}/g, "").replace(/\s+/g, " ").trim();
}

/** Plataformas donde existe `beforeinstallprompt` (Chromium). Firefox de Android instala pero no lo tiene. */
const PROMPT_CAPABLE = new Set<InstallPlatform>(["android-chrome", "android-samsung", "windows-chromium", "mac-chromium", "unknown"]);

const IOS_NOTE: InstallNote = { tone: "warn", text: "En iPhone, los avisos funcionan solo con la app instalada." };

/** Pasos con el «Instalar» del navegador: el último dice dónde queda la app (cambia por sistema). */
function promptSteps(p: InstallPlatform): InstallStep[] {
  const touch = p === "android-chrome" || p === "android-samsung";
  const where =
    p === "windows-chromium"
      ? "La app queda en el menú Inicio. Para tenerla a mano, anclala a la barra de tareas."
      : p === "mac-chromium"
        ? "La app queda en Aplicaciones y en Launchpad. Para tenerla a mano, dejala en el Dock."
        : touch
          ? "El ícono queda junto a tus otras apps."
          : "La app queda junto a tus otras apps.";
  return [
    { text: touch ? "Tocá «Instalar», acá abajo." : "Hacé clic en «Instalar», acá abajo." },
    { text: "Confirmá en el aviso del navegador." },
    { text: where },
  ];
}

/**
 * Pasos de cada plataforma. `canPrompt` = hay un `beforeinstallprompt` guardado EN ESTE navegador: solo cambia algo en
 * Chromium (en iOS, Safari de Mac y Firefox no existe). Copy del contrato C-MB2-INSTALL literal (iPhone, Mac Safari,
 * Firefox) más las notas de iOS 26 del relevamiento (`wip-20/ola0-hallazgos.md`). Nunca «A → B»: cada paso es un ítem
 * de la lista numerada (ratchet de separadores de CF5 en 0).
 */
export function installSteps(platform: InstallPlatform, canPrompt: boolean): InstallContent {
  if (canPrompt && PROMPT_CAPABLE.has(platform)) {
    return { steps: promptSteps(platform), note: null, action: "prompt" };
  }
  switch (platform) {
    case "ios-safari":
    case "ios-other":
      return {
        steps: [
          { text: "Abrí esta página en Safari." },
          {
            text: "Tocá Compartir {i} (el cuadrado con la flecha).",
            icon: "share",
            detail: "Si no lo ves, tocá ⋯ primero. En iPad está arriba a la derecha.",
          },
          { text: "Elegí «Agregar a inicio».", detail: "Si aparece «Abrir como app web», dejalo prendido." },
          { text: "Tocá «Agregar»." },
        ],
        note: IOS_NOTE,
        action: "none",
      };
    case "android-chrome":
      return {
        steps: [
          { text: "Tocá el menú {i} arriba a la derecha.", icon: "menu-v" },
          { text: "Elegí «Instalar app».", detail: "Si no aparece, elegí «Agregar a la pantalla principal»." },
          { text: "Confirmá con «Instalar». El ícono queda junto a tus otras apps." },
        ],
        note: { tone: "info", text: "¿Usás Samsung Internet? Tocá el menú de abajo, elegí «Agregar página a» y después «Pantalla de inicio»." },
        action: "none",
      };
    case "android-samsung":
      return {
        steps: [
          { text: "Tocá el menú {i} abajo a la derecha.", icon: "menu-lines" },
          { text: "Elegí «Agregar página a»." },
          { text: "Elegí «Pantalla de inicio». El ícono queda junto a tus otras apps." },
        ],
        note: null,
        action: "none",
      };
    case "android-firefox":
      return {
        steps: [
          { text: "Tocá el menú {i}.", icon: "menu-v" },
          { text: "Elegí «Instalar».", detail: "Si no aparece, elegí «Agregar a la pantalla de inicio»." },
          { text: "Confirmá con «Agregar». El ícono queda junto a tus otras apps." },
        ],
        note: null,
        action: "none",
      };
    case "windows-chromium":
      return {
        steps: [
          { text: "Buscá el ícono de instalar {i} a la derecha de la barra de direcciones.", icon: "install" },
          { text: "Hacé clic en «Instalar»." },
          { text: "La app queda en el menú Inicio. Para tenerla a mano, anclala a la barra de tareas." },
        ],
        note: {
          tone: "info",
          text: "¿No ves el ícono? En Edge, abrí el menú ⋯, entrá en «Aplicaciones» y elegí «Instalar este sitio como una aplicación». En Chrome, abrí el menú ⋮, entrá en «Transmitir, guardar y compartir» y elegí «Instalar página como app».",
        },
        action: "none",
      };
    case "mac-chromium":
      return {
        steps: [
          { text: "Hacé clic en el ícono de instalar {i} a la derecha de la barra de direcciones.", icon: "install" },
          { text: "Elegí «Instalar»." },
          { text: "La app queda en Aplicaciones y en Launchpad. Para tenerla a mano, dejala en el Dock." },
        ],
        note: null,
        action: "none",
      };
    case "mac-safari":
      return {
        steps: [
          { text: "Abrí el menú Archivo.", detail: "Está en la barra de menú de arriba de todo." },
          { text: "Elegí «Agregar al Dock».", detail: "Confirmá con «Agregar»: la app queda en el Dock." },
        ],
        note: { tone: "info", text: "Hace falta macOS Sonoma o más nuevo. Si no ves la opción, usá Chrome o Edge." },
        action: "none",
      };
    case "desktop-firefox":
      return {
        steps: [
          { text: "Copiá el link de esta página." },
          { text: "Abrilo en Chrome o Edge." },
          { text: "Seguí los pasos para instalarla desde ahí." },
        ],
        note: { tone: "warn", text: "Firefox no instala apps web: abrila en Chrome o Edge." },
        action: "copy",
      };
    case "in-app":
      return {
        steps: [
          { text: "Tocá el menú {i} arriba a la derecha.", icon: "menu-h" },
          { text: "Elegí «Abrir en el navegador» (Chrome o Safari)." },
          { text: "Seguí los pasos para instalarla desde ahí." },
        ],
        note: {
          tone: "warn",
          text: "Estás dentro de otra app (por ejemplo, Instagram o WhatsApp): desde acá no se puede instalar.",
        },
        action: "copy",
      };
    case "unknown":
      return {
        steps: [
          { text: "Abrí el menú del navegador." },
          { text: "Buscá «Instalar» o «Agregar a la pantalla de inicio»." },
          { text: "Confirmá. La app queda junto a tus otras apps." },
        ],
        note: { tone: "info", text: "Si tu navegador no tiene la opción, abrila en Chrome, Edge o Safari." },
        action: "none",
      };
  }
}

/** Copy de la guía y de sus avisos (uno solo, lo comparten la guía, el launcher y la entrada). */
export const INSTALL_COPY = {
  title: `Instalá ${BRAND_NAME}`,
  lead: "Abrila como una app: con ícono propio y sin la barra del navegador.",
  yourDevice: "Tu equipo",
  install: "Instalar",
  installing: "Instalando…",
  copyLink: "Copiar el link",
  later: "Ahora no",
  done: "Ya la instalé",
  hintPrompt: "Tu navegador la puede instalar directamente.",
  hintSteps: "Seguí los pasos y después tocá «Ya la instalé».",
  copied: "Copiamos el link. Pegalo en Chrome, Edge o Safari.",
  copyFailed: "No pudimos copiar el link: copialo de la barra de direcciones.",
  toastLaterPhone: "Listo. La guía queda en «Más», en «Instalar la app».",
  toastLaterDesk: "Listo. Cuando quieras, la guía está en «Avisos» de Configuración.",
  toastDone: `¡Bien! Abrí ${BRAND_NAME} desde su ícono.`,
  toastInstalled: `${BRAND_NAME} quedó instalada. La encontrás con tus apps.`,
  entryTitle: INSTALL_ENTRY_COPY.title,
  entrySub: INSTALL_ENTRY_COPY.sub,
} as const;

/**
 * [MB2-ZF2] ZB-B2 · `scrollLeft` que deja una pestaña CENTRADA en su tira, acotado a lo que la tira puede scrollear.
 * A 390 la tira de plataformas scrollea a lo ancho y la pestaña detectada (marcada «Tu equipo») podía quedar cortada
 * al borde al abrir: justo la que la persona tiene que tocar. Se calcula a mano y no con `scrollIntoView({ inline:
 * "center" })` porque ese también scrollea los ancestros (la hoja, la página) en vertical. Puro, para el test.
 */
export function centeredTabScrollLeft(m: { tabLeft: number; tabWidth: number; listWidth: number; scrollWidth: number }): number {
  const max = Math.max(0, m.scrollWidth - m.listWidth);
  const want = m.tabLeft + m.tabWidth / 2 - m.listWidth / 2;
  return Math.round(Math.min(max, Math.max(0, want)));
}
