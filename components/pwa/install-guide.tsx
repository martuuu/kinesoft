"use client";

/**
 * [MB2-PWA · C-MB2-INSTALL] Guía de instalación: encabezado, pestañas por plataforma (la detectada preseleccionada y
 * marcada «Tu equipo»), ilustración, pasos en una lista numerada, nota y pie con «Instalar» (si el navegador lo
 * permite) / «Copiar el link» (si desde acá no se puede) + «Ahora no» / «Ya la instalé». Prototipo aprobado:
 * `design_source/mb2/instalar.html`.
 *
 * SIN contenedor y sin framer/Drawer/Modal/Toast/providers: la reusa el portal del paciente (PP), que es superficie
 * pública (guard `tests/unit/mb2-install-guide-public.test.ts`). En el workspace la envuelve `install-guide-sheet.tsx`
 * (hoja < 768, Modal ≥ 768, diferido). Devuelve un fragmento a propósito: así el pie (`data-drawer-footer`) es hijo
 * directo del cuerpo de la hoja y el Drawer le reserva el alto como a cualquier pie (`.k-sheet-body:has(> …)`).
 *
 * Qué NO decide: si se abre, cómo se cierra ni qué se guarda en el dispositivo. Todo eso entra por props (el launcher
 * del workspace lo hace con `applyInstallGuideChoice`; PP con lo suyo).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { KineLogo } from "@/components/ui/kine-logo";
import {
  INSTALL_COPY,
  INSTALL_TABS,
  centeredTabScrollLeft,
  installSteps,
  installTabOf,
  platformForTab,
  type InstallPlatform,
  type InstallStep,
  type InstallTab,
} from "@/lib/pwa-install";
import { InstallIllustration } from "./install-illustrations";
import { IconCopy, IconDownload, IconNote, StepIcon } from "./install-icons";
import styles from "./install-guide.module.css";

export type InstallGuideProps = {
  /** `detectInstallPlatform(navigator.userAgent, navigator.maxTouchPoints)`. */
  detected: InstallPlatform;
  /** Hay un `beforeinstallprompt` guardado en este navegador (`useCanPromptInstall`). */
  canPrompt: boolean;
  /** El diálogo nativo está abierto (el botón queda «Instalando…»). */
  installing?: boolean;
  onInstall: () => void;
  onLater: () => void;
  onDone: () => void;
  /** false cuando el contenedor ya muestra el título (Drawer/Modal del workspace): queda el logo y la bajada. */
  showTitle?: boolean;
  /** Host que se dibuja en la barra de direcciones de las ilustraciones (el de la página). */
  host?: string;
  /** Copia el link de la página; default `navigator.clipboard` con `location.href`. true = copiado. */
  copyLink?: () => Promise<boolean>;
  /**
   * [MB2-ZF2] ZB-B2: la guía se abrió SOLA (nadie tocó nada). El foco va al panel de pasos y no al primer focuseable
   * del contenedor (la X de cerrar), que con foco programático sin interacción previa muestra el anillo: parecía que
   * la X estaba elegida. Abierta a pedido («Instalar la app») el foco queda como siempre.
   */
  focusPanel?: boolean;
  /**
   * [PP-UI-PERFIL] H-PWA-7: nombre de la app que se instala. En el portal de un consultorio la app se llama como él
   * (manifest del consultorio, D-PP-16) y el título no puede prometer otra. Opcional y retrocompatible: sin la prop,
   * `BRAND_NAME` como siempre (C-MB2-INSTALL).
   */
  appName?: string;
};

// El SSR del portal (PP) renderiza la guía: `useLayoutEffect` en el server avisa. En el cliente sí va layout (centrar
// la pestaña antes de pintar, sin salto).
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

async function copyCurrentLink(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(window.location.href);
    return true;
  } catch {
    // Sin permiso de portapapeles (o navegador embebido que no lo da): el aviso dice que lo copien a mano.
    return false;
  }
}

/** El texto del paso con su ícono donde dice `{i}` (el ícono es decorativo: el texto se entiende sin él). */
function StepText({ step }: { step: InstallStep }) {
  const at = step.text.indexOf("{i}");
  if (at < 0 || !step.icon) return <>{step.text}</>;
  return (
    <>
      {step.text.slice(0, at).trimEnd()}{" "}
      <span className={styles.inlineIcon} aria-hidden="true">
        <StepIcon name={step.icon} />
      </span>{" "}
      {step.text.slice(at + 3).trimStart()}
    </>
  );
}

export function InstallGuide({
  detected,
  canPrompt,
  installing = false,
  onInstall,
  onLater,
  onDone,
  showTitle = true,
  host = "",
  copyLink = copyCurrentLink,
  focusPanel = false,
  appName,
}: InstallGuideProps) {
  const uid = useId();
  const detectedTab = installTabOf(detected);
  const [tab, setTab] = useState<InstallTab>(detectedTab);
  const [copied, setCopied] = useState<null | boolean>(null);
  const platform = platformForTab(tab, detected);
  // El prompt capturado es de ESTE navegador: solo vale en la pestaña de la plataforma detectada.
  const content = installSteps(platform, canPrompt && tab === detectedTab);
  const label = INSTALL_TABS.find((t) => t.id === tab)?.label ?? "";
  const tabId = (t: InstallTab) => `${uid}-tab-${t}`;
  const panelId = `${uid}-panel`;
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // [MB2-ZF2] ZB-B2: al abrir, la pestaña elegida (la detectada, «Tu equipo») queda centrada en la tira. A 390 la tira
  // scrollea a lo ancho y «Mac · Safari» o «En una app» quedaban cortadas al borde. Solo al montar: después, la que se
  // toca ya está a la vista y las flechas la enfocan (el navegador la trae al foco).
  useIsoLayoutEffect(() => {
    const list = tabsRef.current;
    const el = list?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!list || !el || list.scrollWidth <= list.clientWidth) return;
    // Por caja y no por `offsetLeft`: ese depende de qué ancestro esté posicionado (hoja, Modal o el portal).
    const l = list.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    list.scrollLeft = centeredTabScrollLeft({
      tabLeft: t.left - l.left + list.scrollLeft,
      tabWidth: t.width,
      listWidth: list.clientWidth,
      scrollWidth: list.scrollWidth,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Este efecto corre ANTES que el del focus trap del Drawer/Modal (los efectos van de hijo a padre): con el foco ya
  // adentro, el trap no lo mueve a la X (`initialFocusTarget`).
  useEffect(() => {
    if (focusPanel) panelRef.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const select = (t: InstallTab) => {
    setTab(t);
    setCopied(null);
  };
  // Pestañas WAI-ARIA: flechas, Inicio y Fin mueven el foco y eligen (foco itinerante: solo la elegida es tabulable).
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = INSTALL_TABS.findIndex((t) => t.id === tab);
    const last = INSTALL_TABS.length - 1;
    const next =
      e.key === "ArrowRight" ? (i === last ? 0 : i + 1) : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    const t = INSTALL_TABS[next].id;
    select(t);
    document.getElementById(tabId(t))?.focus();
  };

  return (
    <>
      <header className={styles.head}>
        <span className={styles.logo} aria-hidden="true">
          <KineLogo size={44} markOnly />
        </span>
        <div className={styles.headText}>
          {showTitle && <h2 className={styles.title}>{appName ? `Instalá ${appName}` : INSTALL_COPY.title}</h2>}
          <p className={styles.lead}>{INSTALL_COPY.lead}</p>
        </div>
      </header>

      <div ref={tabsRef} role="tablist" aria-label="Plataforma" className={styles.tabs} onKeyDown={onTabKey}>
        {INSTALL_TABS.map((t) => {
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={on}
              aria-controls={panelId}
              tabIndex={on ? 0 : -1}
              className={styles.tab}
              data-on={on ? "" : undefined}
              onClick={() => select(t.id)}
            >
              {t.label}
              {detected !== "unknown" && t.id === detectedTab && <span className={styles.you}>{INSTALL_COPY.yourDevice}</span>}
            </button>
          );
        })}
      </div>

      {/* `key`: al cambiar de pestaña el panel se vuelve a montar y su fade (CSS, apagado con reduce motion) corre. */}
      {/* `tabIndex={-1}`: enfocable por script (apertura sola, ver `focusPanel`) sin sumar una parada de Tab. */}
      <div ref={panelRef} role="tabpanel" id={panelId} aria-labelledby={tabId(tab)} className={styles.panel} key={tab} tabIndex={-1}>
        <figure className={styles.illustration}>
          <InstallIllustration tab={tab} host={host} />
        </figure>
        <ol className={styles.steps} aria-label={`Pasos para ${label}`}>
          {content.steps.map((s, i) => (
            <li key={i}>
              <span>
                <StepText step={s} />
                {s.detail && <small>{s.detail}</small>}
              </span>
            </li>
          ))}
        </ol>
        {content.note && (
          <p className={styles.note} data-tone={content.note.tone}>
            <IconNote tone={content.note.tone} />
            <span>{content.note.text}</span>
          </p>
        )}
      </div>

      <footer className={styles.foot} data-drawer-footer="">
        <span className={styles.hint}>{content.action === "prompt" ? INSTALL_COPY.hintPrompt : INSTALL_COPY.hintSteps}</span>
        {content.action === "prompt" && (
          <Button
            size="lg"
            className={styles.primary}
            onClick={onInstall}
            busy={installing}
            busyText={INSTALL_COPY.installing}
            data-install-action=""
          >
            <IconDownload />
            {INSTALL_COPY.install}
          </Button>
        )}
        {content.action === "copy" && (
          <Button size="lg" className={styles.primary} onClick={() => void copyLink().then(setCopied)} data-copy-link="">
            <IconCopy />
            {INSTALL_COPY.copyLink}
          </Button>
        )}
        <div className={styles.secondary}>
          <Button variant="ghost" size="lg" className={styles.later} onClick={onLater} data-later="">
            {INSTALL_COPY.later}
          </Button>
          <Button variant="ghost" size="lg" onClick={onDone} data-done="">
            {INSTALL_COPY.done}
          </Button>
        </div>
        {/* Siempre en el árbol (vacío) para que el lector de pantalla anuncie el cambio. */}
        <p role="status" className={styles.status}>
          {copied === null ? "" : copied ? INSTALL_COPY.copied : INSTALL_COPY.copyFailed}
        </p>
      </footer>
    </>
  );
}
