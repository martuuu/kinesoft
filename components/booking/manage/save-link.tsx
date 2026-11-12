"use client";

/**
 * [PP-UI-RSC] «Guardá este link» de la gestión del invitado (R7 + R3). Isla mínima: copiar al portapapeles y mostrar la
 * URL entera (sirve pegada en WhatsApp o en notas). Propia y no `SaveManageLink` del resultado del turnero porque esa
 * suma «Gestionar turno», que acá sería un link a la misma página (y volvería a canjear el token).
 *
 * El link lleva el token de gestión (no la cookie): es lo que el invitado guarda. No se pinta en la URL de la página
 * (la página no tiene `t`, C-PP4) y la página va con `Referrer-Policy: no-referrer`.
 */
import { useEffect, useState } from "react";
import { GUEST_COPY } from "./manage-copy";
import { IconCheck } from "@/components/portal/clinic/icons";
import c from "@/components/portal/clinic/clinic.module.css";
import s from "./manage.module.css";

export function SaveLink({ path }: { path: string }) {
  // SSR y primer render: el path; después de hidratar, la URL absoluta con el origen real.
  const [href, setHref] = useState(path);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setHref(new URL(path, window.location.origin).href);
  }, [path]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
    } catch {
      // Sin permiso de portapapeles (http, iframe): la URL queda a la vista para copiarla a mano.
      setCopied(false);
    }
  };
  return (
    <section className={`${c.card} ${c.cardPad}`} aria-labelledby="save-link-h" data-save-link="">
      <h2 className={c.cardH} id="save-link-h">
        {GUEST_COPY.saveTitle}
      </h2>
      <p className={c.tiny}>{GUEST_COPY.saveLead}</p>
      <div className={s.copyRow}>
        <code className={s.copyText}>{href}</code>
        <button type="button" className={`${c.btn} ${c.btnSm}`} data-variant="tinted" onClick={copy}>
          {copied ? <IconCheck /> : null}
          {copied ? GUEST_COPY.copied : GUEST_COPY.copy}
        </button>
      </div>
      <span className="k-sr-only" aria-live="polite">
        {copied ? GUEST_COPY.copied : ""}
      </span>
    </section>
  );
}
