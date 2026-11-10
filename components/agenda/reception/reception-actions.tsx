"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatARS } from "@/lib/format";
import { RECEPTION_ACTION_LABEL, type ReceptionAction } from "@/lib/reception-state";
import { undoHint } from "@/lib/reception-view-state";
import type { BookingDTO } from "../agenda-utils";
import type { ReceptionRowPlan, ReceptionStep } from "./reception-next";
import styles from "./reception.module.css";

/**
 * [MB2-REC · D-MB2-10] Las acciones de una fila/card de Recepción: el botón del próximo estado y el «⋯» con el resto
 * (`receptionRowPlan`). Lo usan la fila de la tabla (`ReceptionRow`) y la card de tablet/celular (`ReceptionCard`).
 *
 * Los `aria-label` son los de siempre («Marcar Llamar: María, 10:30», «Deshacer (vuelve a En sala): …», «Cobrar
 * $ 5.000: …»): el lector de pantalla oye lo mismo que antes de MB2, ahora desde el ítem del menú.
 */
export type ReceptionStepContext = {
  b: BookingDTO;
  /** «María, 10:30» (aria-label). */
  who: string;
  now: Date;
  /** Lo que falta cobrar (null = no cobra / no debe). */
  owedCents: number | null;
  onAction: (b: BookingDTO, action: ReceptionAction) => void;
  onCollect?: (b: BookingDTO) => void;
};

function stepAria(step: ReceptionStep, c: ReceptionStepContext): string {
  if (step.kind === "collect") return `Cobrar ${formatARS(c.owedCents ?? 0)}: ${c.who}`;
  if (step.action === "deshacer") {
    // SV10b: el destino sale de `undoTarget` (en atención vuelve a Llamado solo si hubo llamado), no de una tabla local.
    return `Deshacer (${undoHint(c.b, c.now) ?? "vuelve un paso"}): ${c.who}`;
  }
  return `Marcar ${RECEPTION_ACTION_LABEL[step.action]}: ${c.who}`;
}

function run(step: ReceptionStep, c: ReceptionStepContext) {
  if (step.kind === "collect") c.onCollect?.(c.b);
  else c.onAction(c.b, step.action);
}

/** El botón lleno. `null` → nada (la fila queda con su «⋯» o sin acciones). */
export function ReceptionPrimaryButton({ step, ctx, pending }: { step: ReceptionStep | null; ctx: ReceptionStepContext; pending: boolean }) {
  if (!step) return null;
  return (
    <button
      type="button"
      className="rcp-btn rcp-btn-primary"
      data-step={step.kind === "collect" ? "collect" : step.action}
      disabled={pending}
      onClick={() => run(step, ctx)}
      aria-label={stepAria(step, ctx)}
    >
      {step.kind === "collect" ? "Cobrar" : RECEPTION_ACTION_LABEL[step.action]}
    </button>
  );
}

function menuText(step: ReceptionStep, c: ReceptionStepContext): string {
  // Mismos textos que el ⋯ de /sala (`deskMenuItems`): «Cobrar ahora ($X)» y «Deshacer (vuelve a …)».
  if (step.kind === "collect") return `Cobrar ahora (${formatARS(c.owedCents ?? 0)})`;
  if (step.action === "deshacer") {
    const hint = undoHint(c.b, c.now);
    return hint ? `Deshacer (${hint})` : "Deshacer";
  }
  return RECEPTION_ACTION_LABEL[step.action];
}

function DotsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

/**
 * «⋯» de la fila/card. Cerrado, el menú queda en el DOM con `hidden` (fuera del árbol de accesibilidad y del layout):
 * el server lo dibuja igual que el cliente (sin salto al hidratar) y `aria-controls` apunta a algo que existe al
 * abrir. Abierto, va en un portal al body con `position: fixed` contra el botón: la tabla vive en un scroller con
 * `overflow: auto` dentro de una Card con `overflow: hidden`, que lo recortarían (mismo motivo que el ⋯ de /sala,
 * `DeskMenu`).
 *
 * Se cierra con Esc (devuelve el foco al ⋯), clic afuera, al elegir, al scrollear o al cambiar el tamaño (el menú
 * quedaría flotando lejos de su fila). Flechas arriba/abajo recorren los ítems.
 */
export function ReceptionMoreMenu({ plan, ctx, pending }: { plan: ReceptionRowPlan; ctx: ReceptionStepContext; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null);
    if (refocus) btnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const r = btn.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
    const top = r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
    setPos({ left, top });

    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (menu.contains(t) || btn.contains(t))) return;
      close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      if (e.key === "Tab") {
        close(false);
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const list = Array.from(menu.querySelectorAll<HTMLElement>(".rcp-menu-item:not(:disabled)"));
      if (list.length === 0) return;
      e.preventDefault();
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "ArrowDown" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[next]?.focus();
    };
    const onMove = () => close(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, close]);

  // El foco va al primer ítem recién cuando el menú tiene posición: antes está con `visibility: hidden` (se mide sin
  // verse) y un elemento invisible no toma el foco (medido en el navegador: quedaba en el body).
  const placed = pos != null;
  useEffect(() => {
    if (open && placed) menuRef.current?.querySelector<HTMLElement>(".rcp-menu-item:not(:disabled)")?.focus();
  }, [open, placed]);

  // Una acción que sale (pending) o un cambio de la fila desde otra sesión: el menú abierto mostraría pasos viejos.
  const sig = plan.menu.map((s) => (s.kind === "collect" ? "collect" : s.action)).join(",");
  const sigRef = useRef(sig);
  useEffect(() => {
    if (sigRef.current === sig) return;
    sigRef.current = sig;
    setOpen(false);
    setPos(null);
  }, [sig]);

  if (plan.menu.length === 0) return null;

  const menu = (hidden: boolean) => (
    <div
      ref={hidden ? undefined : menuRef}
      id={menuId}
      role="menu"
      aria-label={`Acciones de ${ctx.who}`}
      className={`rcp-menu ${styles.menu}`}
      hidden={hidden || undefined}
      style={hidden ? undefined : pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {plan.menu.map((step) => (
        <button
          key={step.kind === "collect" ? "collect" : step.action}
          type="button"
          role="menuitem"
          className="rcp-menu-item"
          data-step={step.kind === "collect" ? "collect" : step.action}
          aria-label={stepAria(step, ctx)}
          disabled={pending}
          onClick={() => {
            close(true);
            run(step, ctx);
          }}
        >
          {menuText(step, ctx)}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="rcp-btn rcp-more"
        aria-controls={open ? menuId : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Más acciones: ${ctx.who}`}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        <DotsIcon />
      </button>
      {open && typeof document !== "undefined" ? createPortal(menu(false), document.body) : menu(true)}
    </>
  );
}
