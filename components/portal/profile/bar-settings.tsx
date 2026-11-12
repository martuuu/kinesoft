"use client";

/**
 * [PP-UI-PERFIL] PP0-a: la barra de pestañas del portal, flotante y oculta al bajar por defecto; el paciente la cambia
 * acá (H-HUB-2).
 *
 * Escribe la MISMA cookie `ks_ui` que Apariencia del equipo (C-MB2-TIER), sin server: se parte del valor actual (así no
 * se pisan `tier`/`chrome`/`rail` de un dispositivo compartido con el staff) y se cambian solo `bar` y `hide`. Después,
 * `router.refresh()`: los layouts del hub y del consultorio la leen en el SSR y le pasan la barra nueva a
 * `PortalTabBar`, así el HTML siguiente ya llega como la eligió (sin salto al hidratar). Es por dispositivo: no pasa por
 * una action ni por `useLightSave` (no escribe nada en el server).
 *
 * Con reduced motion la barra nunca se oculta (lo resuelve el CSS de la barra): el switch se puede tocar igual.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { UI_COOKIE, parseUiCookie, uiCookieString, type UiBarStyle } from "@/lib/ui-tier";
import { readCookieValue } from "./profile-format";
import s from "./profile.module.css";

export const BAR_COPY = {
  title: "Barra de pestañas",
  style: "Estilo de la barra",
  floating: "Flotante",
  fixed: "Fija",
  hide: "Ocultar al bajar",
  hideSub: "Vuelve a aparecer cuando subís",
  foot: "Vale para este dispositivo.",
} as const;

/** Puro (testeado): el string de `document.cookie` con `bar`/`hide` nuevos, conservando el resto de la preferencia. */
export function nextUiCookie(current: string | undefined, next: { bar: UiBarStyle; hide: boolean }, secure: boolean): string {
  return uiCookieString({ ...parseUiCookie(current), bar: next.bar, hide: next.hide }, { secure });
}

export function BarSettings({ bar, hide }: { bar: UiBarStyle; hide: boolean }) {
  const router = useRouter();
  const [v, setV] = useState({ bar, hide });

  const apply = (next: { bar: UiBarStyle; hide: boolean }) => {
    setV(next);
    document.cookie = nextUiCookie(readCookieValue(document.cookie, UI_COOKIE), next, location.protocol === "https:");
    // refresh-ok: no hay action: la cookie `ks_ui` se escribe en el cliente y los layouts la leen en el SSR.
    router.refresh();
  };

  return (
    <section data-bar-settings="">
      <h2 className={s.boxTitle}>{BAR_COPY.title}</h2>
      <div className={s.box}>
        <div className={s.boxBody}>
          <span className={s.label} id="bar-style-l">
            {BAR_COPY.style}
          </span>
          <div className={s.seg} role="radiogroup" aria-labelledby="bar-style-l">
            {(["floating", "fixed"] as const).map((b) => (
              <label key={b}>
                <input type="radio" name="bar-style" value={b} checked={v.bar === b} onChange={() => apply({ ...v, bar: b })} />
                {b === "floating" ? BAR_COPY.floating : BAR_COPY.fixed}
              </label>
            ))}
          </div>
        </div>
        <label className={s.switchRow}>
          <span className={s.switchMain}>
            <span className={s.switchTitle}>{BAR_COPY.hide}</span>
            <span className={s.switchSub}>{BAR_COPY.hideSub}</span>
          </span>
          <input type="checkbox" className={s.switch} checked={v.hide} onChange={(e) => apply({ ...v, hide: e.target.checked })} aria-label={BAR_COPY.hide} />
        </label>
      </div>
      <p className={s.boxFoot}>{BAR_COPY.foot}</p>
    </section>
  );
}
