/**
 * [MB2-PWA · C-MB2-INSTALL] Ilustraciones de la guía de instalación, una por pestaña, en SVG inline (prototipo aprobado
 * `design_source/mb2/instalar.html`, mismo dibujo).
 *
 * Por qué SVG inline y no capturas: pesan ~1 kB cada una (las capturas de cada navegador, decenas), se ven nítidas en
 * cualquier densidad, el texto sale de `BRAND_NAME` y del host real (nada de la marca escrita a mano), y no hay que
 * regrabarlas cuando un navegador cambia un ícono. El anillo lima marca dónde tocar; su pulso es CSS y se apaga con
 * «reducir movimiento» (el anillo fijo queda: el estado final se ve completo).
 *
 * Colores fijos en hex a propósito: es un dibujo de la interfaz del navegador (gris del sistema), no de la app, y no
 * tiene que cambiar con la paleta. Solo el acento (anillo) sale de los tokens.
 */
import type { ReactNode } from "react";
import { BRAND_NAME } from "@/lib/brand";
import type { InstallTab } from "@/lib/pwa-install";
import styles from "./install-guide.module.css";

const INK = "#0f1e33";
const SOFT = "#3a4d6c";
const MUTED = "#6a7b96";
const FRAME = "#c6cfdd";
const BAR = "#eef2f7";
const PICK = "#ebfac1";
const BLUE = "#1f4fbe";
const MENU_SHADOW = "drop-shadow(0 6px 10px rgba(15,30,51,.12))";

const RING = { stroke: "var(--lime-500)" };
const WARN_INK = { fill: "var(--warn-fg)" };

/** Anillo lima donde hay que tocar + su pulso (decorativo). */
function Ring({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <>
      {/* `style` y no el atributo `stroke`: un atributo de presentación no resuelve `var()` en todos los navegadores. */}
      <circle cx={x} cy={y} r={r} fill="none" strokeWidth={3} style={RING} />
      <circle className={styles.pulse} cx={x} cy={y} r={r} fill="none" strokeWidth={3} style={RING} />
    </>
  );
}

function T({ x, y, size = 11, bold, fill = SOFT, children }: { x: number; y: number; size?: number; bold?: boolean; fill?: string; children: ReactNode }) {
  return (
    <text x={x} y={y} fontSize={size} fontWeight={bold ? 700 : undefined} fill={fill}>
      {children}
    </text>
  );
}

function Svg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 300 190" role="img" aria-label={label}>
      {children}
    </svg>
  );
}

function Android({ host }: { host: string }) {
  return (
    <Svg label="Chrome en Android: el menú de tres puntos arriba a la derecha y la opción Instalar app">
      <rect x="40" y="6" width="220" height="178" rx="22" fill="#fff" stroke={FRAME} strokeWidth="2" />
      <rect x="52" y="22" width="166" height="28" rx="14" fill={BAR} />
      <T x={64} y={40} size={10.5}>{host}</T>
      <g fill="#1b2d4a">
        <circle cx="238" cy="29" r="2.3" />
        <circle cx="238" cy="36" r="2.3" />
        <circle cx="238" cy="43" r="2.3" />
      </g>
      <Ring x={238} y={36} r={13} />
      <rect x="120" y="58" width="132" height="112" rx="12" fill="#fff" stroke="#dfe5ee" strokeWidth="1.5" filter={MENU_SHADOW} />
      <T x={134} y={82}>Nueva pestaña</T>
      <T x={134} y={106}>Favoritos</T>
      <rect x="126" y="117" width="120" height="26" rx="8" fill={PICK} />
      <g stroke={BLUE} strokeWidth="1.8" fill="none" strokeLinecap="round">
        <rect x="133" y="123" width="14" height="10" rx="1.5" />
        <path d="M140 125v5M137.5 128l2.5 2.5 2.5-2.5" />
      </g>
      <T x={153} y={134} bold fill={INK}>Instalar app</T>
      <T x={134} y={160}>Configuración</T>
    </Svg>
  );
}

function Ios({ host }: { host: string }) {
  return (
    <Svg label="Safari en iPhone: el botón Compartir y la opción Agregar a inicio">
      <rect x="40" y="6" width="220" height="178" rx="26" fill="#fff" stroke={FRAME} strokeWidth="2" />
      <rect x="58" y="28" width="184" height="88" rx="14" fill="#f3f6fa" stroke="#e1e7ef" />
      <T x={72} y={50} size={10} bold fill={MUTED}>COMPARTIR</T>
      <rect x="66" y="58" width="168" height="24" rx="7" fill="#fff" />
      <T x={76} y={74}>Copiar</T>
      <rect x="66" y="86" width="168" height="24" rx="7" fill={PICK} />
      <T x={76} y={102} bold fill={INK}>Agregar a inicio</T>
      <g stroke={INK} strokeWidth="1.6" fill="none">
        <rect x="210" y="91" width="14" height="14" rx="3.5" />
        <path d="M217 94.5v7M213.5 98h7" />
      </g>
      <rect x="54" y="134" width="150" height="30" rx="15" fill={BAR} />
      <T x={68} y={153} size={10.5}>{host}</T>
      <g stroke={BLUE} strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M226 141v12M222 145l4-4 4 4" />
        <path d="M221 148h-1.5a1.5 1.5 0 0 0-1.5 1.5v7a1.5 1.5 0 0 0 1.5 1.5h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H231" />
      </g>
      <Ring x={226} y={150} r={15} />
      <g fill={MUTED}>
        <circle cx="241" cy="150" r="1.8" />
        <circle cx="246" cy="150" r="1.8" />
        <circle cx="251" cy="150" r="1.8" />
      </g>
    </Svg>
  );
}

/** Chrome/Edge de escritorio: misma ventana en Windows y Mac; cambian los controles de la ventana. */
function DesktopChromium({ host, mac }: { host: string; mac: boolean }) {
  return (
    <Svg
      label={`Chrome o Edge en ${mac ? "Mac" : "Windows"}: el ícono de instalar a la derecha de la barra de direcciones`}
    >
      <rect x="6" y="14" width="288" height="168" rx="10" fill="#fff" stroke={FRAME} strokeWidth="2" />
      <rect x="6" y="14" width="288" height="26" rx="10" fill={BAR} />
      <rect x="18" y="20" width="96" height="20" rx="6" fill="#fff" />
      <T x={28} y={34} size={9.5}>{BRAND_NAME}</T>
      {mac ? (
        <>
          <circle cx="257" cy="27" r="3.5" fill="#28c840" />
          <circle cx="268" cy="27" r="3.5" fill="#ff5f57" />
          <circle cx="279" cy="27" r="3.5" fill="#febc2e" />
        </>
      ) : (
        <g stroke={MUTED} strokeWidth="1.4" fill="none">
          <path d="M258 27h8" />
          <rect x="270" y="23" width="8" height="8" />
        </g>
      )}
      <rect x="18" y="46" width="250" height="26" rx="13" fill={BAR} />
      <T x={34} y={63} size={10.5}>{host}</T>
      <g stroke={BLUE} strokeWidth="1.8" fill="none" strokeLinecap="round">
        <rect x="241" y="52" width="16" height="11" rx="2" />
        <path d="M245 66h8M249 63v3M249 54.5v5M246.5 57.5l2.5 2.5 2.5-2.5" />
      </g>
      <Ring x={249} y={59} r={14} />
      <rect x="128" y="82" width="152" height="86" rx="10" fill="#fff" stroke="#dfe5ee" strokeWidth="1.5" filter="drop-shadow(0 6px 12px rgba(15,30,51,.14))" />
      <T x={142} y={104} size={11.5} bold fill={INK}>¿Instalar la app?</T>
      <T x={142} y={122} size={10}>{BRAND_NAME}</T>
      <rect x="142" y="134" width="60" height="22" rx="11" fill={BLUE} />
      <T x={154} y={149} size={10.5} bold fill="#fff">Instalar</T>
      <T x={214} y={149} size={10.5}>Cancelar</T>
    </Svg>
  );
}

function MacSafari() {
  return (
    <Svg label="Safari en Mac: el menú Archivo y la opción Agregar al Dock">
      <rect x="6" y="10" width="288" height="24" rx="6" fill={BAR} />
      <path
        d="M22 16.5c1.5-1.4 3.5-.9 3.8 0-1.3.3-2 1.6-1.6 2.7.3 1 1.2 1.4 2 1.3-.5 1.6-1.6 3-2.6 3-.8 0-1-.5-2-.5s-1.3.5-2 .5c-1.2 0-2.9-2.5-2.9-4.8 0-2 1.3-3.1 2.5-3.1.9 0 1.4.5 2 .5"
        fill={INK}
      />
      <T x={38} y={27} bold fill={INK}>Safari</T>
      <rect x="78" y="13" width="52" height="18" rx="5" fill={BLUE} />
      <T x={87} y={26} fill="#fff">Archivo</T>
      <Ring x={104} y={22} r={18} />
      <T x={142} y={27} fill="#1b2d4a">Edición</T>
      <T x={190} y={27} fill="#1b2d4a">Visualización</T>
      <rect x="78" y="36" width="176" height="128" rx="10" fill="#fff" stroke="#dfe5ee" strokeWidth="1.5" filter="drop-shadow(0 8px 14px rgba(15,30,51,.14))" />
      <T x={92} y={58}>Nueva ventana</T>
      <T x={92} y={80}>Nueva pestaña</T>
      <rect x="84" y="90" width="164" height="24" rx="6" fill={PICK} />
      <T x={92} y={106} bold fill={INK}>Agregar al Dock…</T>
      <T x={92} y={132}>Compartir</T>
      <T x={92} y={154}>Cerrar ventana</T>
    </Svg>
  );
}

function Firefox({ host }: { host: string }) {
  return (
    <Svg label="Firefox en la computadora: copiá el link y abrilo en Chrome o Edge">
      <rect x="6" y="14" width="288" height="110" rx="10" fill="#fff" stroke={FRAME} strokeWidth="2" />
      <rect x="18" y="26" width="264" height="26" rx="13" fill={BAR} />
      <T x={34} y={43} size={10.5}>{host}</T>
      {/* El cartel «no instala» con los tokens de aviso (ratchet de literales de estado de ui-ratchets). */}
      <rect x="18" y="66" width="118" height="44" rx="12" style={{ fill: "var(--warn-bg)", stroke: "var(--warn-border)" }} />
      <text x={30} y={84} fontSize={10} fontWeight={700} style={WARN_INK}>
        Firefox
      </text>
      <text x={30} y={99} fontSize={10} style={WARN_INK}>
        no instala apps
      </text>
      <path d="M146 88h22M162 82l6 6-6 6" stroke={MUTED} strokeWidth="2" fill="none" strokeLinecap="round" />
      <rect x="178" y="66" width="104" height="44" rx="12" fill={PICK} />
      <T x={190} y={84} size={10} bold fill={INK}>Chrome</T>
      <T x={190} y={99} size={10} fill={INK}>o Edge</T>
      <rect x="88" y="138" width="124" height="34" rx="17" fill={BLUE} />
      <T x={112} y={159} size={11.5} bold fill="#fff">Copiar el link</T>
      <Ring x={150} y={155} r={22} />
    </Svg>
  );
}

function InApp({ host }: { host: string }) {
  return (
    <Svg label="Navegador dentro de otra app: el menú arriba a la derecha y Abrir en el navegador">
      <rect x="40" y="6" width="220" height="178" rx="22" fill="#fff" stroke={FRAME} strokeWidth="2" />
      <g stroke="#1b2d4a" strokeWidth="2" strokeLinecap="round">
        <path d="M56 25l8 8M64 25l-8 8" />
      </g>
      <T x={74} y={27} size={10} bold fill={INK}>{BRAND_NAME}</T>
      <T x={74} y={40} size={9} fill={MUTED}>{host}</T>
      <g fill="#1b2d4a">
        <circle cx="230" cy="31" r="2.2" />
        <circle cx="237" cy="31" r="2.2" />
        <circle cx="244" cy="31" r="2.2" />
      </g>
      <Ring x={237} y={31} r={15} />
      <rect x="100" y="54" width="150" height="88" rx="12" fill="#fff" stroke="#dfe5ee" strokeWidth="1.5" filter={MENU_SHADOW} />
      <T x={114} y={76}>Copiar link</T>
      <rect x="106" y="86" width="138" height="26" rx="8" fill={PICK} />
      <T x={114} y={103} bold fill={INK}>Abrir en el navegador</T>
      <T x={114} y={130}>Compartir</T>
    </Svg>
  );
}

/** `host`: el de la página (lo que el usuario ve en su barra de direcciones). */
export function InstallIllustration({ tab, host }: { tab: InstallTab; host: string }) {
  switch (tab) {
    case "android":
      return <Android host={host} />;
    case "ios":
      return <Ios host={host} />;
    case "windows":
      return <DesktopChromium host={host} mac={false} />;
    case "mac-chromium":
      return <DesktopChromium host={host} mac />;
    case "mac-safari":
      return <MacSafari />;
    case "firefox":
      return <Firefox host={host} />;
    case "in-app":
      return <InApp host={host} />;
  }
}
