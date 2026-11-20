"use client";

/**
 * GA SIT-UE (C-SIT15, SIT-D §6.1 y §6.5): la variante de Base, «Centrada» o «Partida», con miniaturas (botones con
 * `aria-pressed` y el nombre escrito: el dibujo solo no alcanza, WCAG 1.4.1). Está en TODOS los estados: Base es de
 * todos, y con el Sitio vuelve a valer si el Sitio cae. Va con el resto del formulario («Guardar», dirty-guard).
 *
 * En «Partida» se suma la imagen lateral (`BaseSideImage`, de SIT-UI), que se guarda al subirla y no ensucia el form.
 */
import type { SiteBaseLayout } from "@/lib/clinic-site-types";
import type { SiteImageDTO } from "@/lib/clinic-site-images-internal";
import dynamic from "next/dynamic";
import styles from "../site-panel.module.css";

/** `next/dynamic`: la imagen, el recortador y `uploadSiteImage` bajan solo con «Partida» elegida, en el navegador. */
const BaseSideImage = dynamic(() => import("../site-images/base-side-image").then((m) => m.BaseSideImage), { ssr: false });

export const BASE_LAYOUT_COPY = {
  legend: "Diseño de tu página Base",
  siteNote: "Con el Sitio, tu página usa el estilo del Sitio. Este diseño vale si algún día vuelve al Base.",
  options: {
    CENTERED: { label: "Centrada", hint: "El logo al centro, con el nombre, la frase y la dirección." },
    SPLIT: { label: "Partida", hint: "El nombre en grande sobre tu color o tu imagen, y los botones aparte." },
  } satisfies Record<SiteBaseLayout, { label: string; hint: string }>,
} as const;

export function BaseLayoutField({
  value,
  onChange,
  disabled,
  isSite,
  image,
  logoBoxed,
  hasLogo,
  onImageChange,
}: {
  value: SiteBaseLayout;
  onChange: (v: SiteBaseLayout) => void;
  disabled?: boolean;
  isSite: boolean;
  image: SiteImageDTO | null;
  logoBoxed: boolean;
  hasLogo: boolean;
  onImageChange: (i: SiteImageDTO | null) => void;
}) {
  return (
    <fieldset className={styles.paletteField} data-testid="base-layout">
      <legend className={styles.paletteLegend}>{BASE_LAYOUT_COPY.legend}</legend>
      {isSite && <div className={styles.state}>{BASE_LAYOUT_COPY.siteNote}</div>}
      <div className={styles.layoutGrid}>
        {(["CENTERED", "SPLIT"] as const).map((k) => {
          const o = BASE_LAYOUT_COPY.options[k];
          const on = k === value;
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              data-layout-option={k}
              className={`${styles.layoutOption} ${on ? styles.layoutOptionOn : ""}`}
              onClick={() => onChange(k)}
              disabled={disabled}
              aria-busy={disabled || undefined}
            >
              <span className={`${styles.layoutThumb} ${k === "SPLIT" ? styles.layoutThumbSplit : ""}`} aria-hidden="true">
                <span />
                <span />
              </span>
              <span className={styles.layoutName}>{o.label}</span>
              <span className={styles.layoutHint}>{o.hint}</span>
            </button>
          );
        })}
      </div>
      {value === "SPLIT" && (
        <BaseSideImage image={image} logoBoxed={logoBoxed} hasLogo={hasLogo} disabled={disabled} onChange={onImageChange} />
      )}
    </fieldset>
  );
}
