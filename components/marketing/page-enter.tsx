"use client";

import { useEffect, useState, type ReactNode } from "react";
import s from "./page-enter.module.css";

/**
 * GA WEB-0 D · TRX-W (plan «GA» §5.6) · Entrada de página de la landing: «1 · Entrada» (240 ms, opacidad + 8 px sobre
 * el contenido de cada sección). El movimiento es CSS (`page-enter.module.css`); este componente solo decide SI va.
 *
 * Va solo en navegación interna. En la primera carga del documento (alguien llega desde un buscador) el HTML del
 * servidor sale sin la clase y la hidratación tampoco la pone: la página está quieta y el LCP no se toca. Después de
 * esa primera hidratación, cada `PageEnter` que se monta (el template de `(marketing)` se remonta en cada navegación)
 * nace con la clase y su contenido entra.
 *
 * Cómo distingue las dos cosas sin tocar el `<html>` ni leer cookies:
 *  - `soft`, una bandera de módulo que se prende en el primer efecto: desde ahí, todo montaje es navegación interna;
 *  - y, para quien viene navegando desde una pantalla que no tiene `PageEnter` (el login, el turnero), que todavía no
 *    haya ningún `[data-page-enter]` en el documento. En la hidratación el del servidor ya está: da falso, igual que
 *    en el servidor, así que no hay diferencia de hidratación.
 *
 * Uso: sus hijos directos tienen que ser las `<section>` de la página (se anima el contenido de cada una; el fondo de
 * la sección cambia en el acto). El encabezado y el pie son del layout y quedan afuera.
 */

let soft = false;

type Props = {
  children: ReactNode;
  /** `main` cuando el propio contenedor es el `<main>` de la página. */
  as?: "div" | "main";
  id?: string;
  className?: string;
};

export function PageEnter({ children, as: Tag = "div", id, className }: Props) {
  const [enter] = useState(
    () => soft || (typeof document !== "undefined" && !document.querySelector("[data-page-enter]"))
  );
  useEffect(() => {
    soft = true;
  }, []);
  const cls = [enter && s.enter, className].filter(Boolean).join(" ");
  return (
    <Tag id={id} className={cls || undefined} data-page-enter="">
      {children}
    </Tag>
  );
}
