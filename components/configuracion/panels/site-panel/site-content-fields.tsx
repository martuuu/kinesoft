"use client";

/**
 * GA SIT-UE: los ajustes del Sitio (estado «Ya lo tenés»). Recorte del 21-nov: un solo estilo, «Precisa»; sin vista
 * previa con link (diferida): el cambio se ve en «Ver mi sitio» después de guardar.
 *
 * - Estilo: con `template = NULL` (el diseño clásico de los sitios publicados antes de los niveles, D-SIT-2) se ofrece
 *   pasar a «Precisa». Ese paso no tiene vuelta: lo confirma el panel al guardar (`useConfirm`), no este botón.
 * - Secciones: interruptores (los hijos solo se ven con el padre prendido), «Antes de venir» con su texto, e
 *   indicaciones para llegar por sede.
 * - Instagram del consultorio (acepta @usuario, usuario o la URL; el server guarda el usuario).
 *
 * Todo va con el formulario del panel («Guardar», dirty-guard): nada se guarda solo.
 */
import { Switch } from "@/components/ui/switch";
import { FormField } from "@/components/ui/form-field";
import { Button } from "@/components/ui/button";
import { IconAlert } from "@/components/ui/icons";
import { LOCATION_ARRIVAL_NOTE_MAX, SITE_VISIT_NOTE_MAX, type SiteEditor } from "@/lib/clinic-site-settings-schemas";
import type { AvailableSiteTemplate, SiteSectionToggle } from "@/lib/clinic-site-types";
import { SITE_SECTION_ROWS, TEMPLATE_LABEL, sectionRowVisible, type EditorFormState } from "./site-panel-logic";
import styles from "../site-panel.module.css";

export const SITE_CONTENT_COPY = {
  styleTitle: "Estilo del sitio",
  styleHint: "Tipográfico y prolijo, con tus colores. Más estilos, más adelante.",
  classic: "Tu sitio usa el diseño anterior. Elegí el estilo nuevo cuando quieras: el contenido es el mismo.",
  classicPending: "Al guardar, tu sitio pasa al estilo nuevo.",
  switchTo: (name: string) => `Pasar a ${name}`,
  sectionsTitle: "Secciones",
  sectionsLead: "Casi todo se arma solo con lo que ya está en la app. Acá elegís qué se muestra.",
  visitNote: "Antes de venir",
  visitNoteHint: "Un texto corto: qué traer, cómo venir vestido.",
  arrival: (name: string) => `Indicaciones para llegar a ${name}`,
  arrivalHint: "Por ejemplo: «Tocá el timbre 3 A». Una línea.",
  instagram: "Instagram del consultorio",
  instagramHint: "Tu usuario o el link de tu perfil.",
  bios: (written: number, total: number) =>
    total === 0
      ? "Cada profesional escribe su presentación en Mi perfil."
      : `Cada profesional escribe la suya en Mi perfil. La cargaron ${written} de ${total}.`,
} as const;

export function SiteContentFields({
  value,
  saved,
  editor,
  disabled,
  errors,
  onToggle,
  onText,
  onArrival,
  onTemplate,
}: {
  value: EditorFormState;
  /** Lo guardado: para saber si el clásico ya se dejó en este formulario. */
  saved: EditorFormState;
  editor: Pick<SiteEditor, "templates" | "locations" | "bios">;
  disabled?: boolean;
  errors: Partial<Record<"instagram" | "visitNote" | "arrivalNotes" | "template", string>>;
  onToggle: (k: SiteSectionToggle, on: boolean) => void;
  onText: (k: "instagram" | "visitNote", v: string) => void;
  onArrival: (locationId: string, v: string) => void;
  onTemplate: (t: AvailableSiteTemplate) => void;
}) {
  const t = value.toggles;
  const style = editor.templates[0] ?? "PRECISA";
  return (
    <>
      <section className={styles.section} aria-labelledby="site-style-title" data-testid="site-style">
        <h3 id="site-style-title" className={styles.sectionTitle}>
          {SITE_CONTENT_COPY.styleTitle}
        </h3>
        {saved.template === null && value.template === null ? (
          <div className={styles.classicRow}>
            <p className={styles.lead}>{SITE_CONTENT_COPY.classic}</p>
            <Button type="button" variant="primary" size="sm" onClick={() => onTemplate(style)} disabled={disabled}>
              {SITE_CONTENT_COPY.switchTo(TEMPLATE_LABEL[style])}
            </Button>
          </div>
        ) : (
          <div className={styles.styleChosen}>
            <span className={styles.layoutName}>{TEMPLATE_LABEL[value.template ?? style]}</span>
            <span className={styles.layoutHint}>
              {saved.template === null ? SITE_CONTENT_COPY.classicPending : SITE_CONTENT_COPY.styleHint}
            </span>
          </div>
        )}
        {errors.template && (
          <div role="alert" className={styles.fieldError}>
            {errors.template}
          </div>
        )}
      </section>

      {/* C6-ZA-5: el diseño clásico (`template` NULL) no pinta secciones, Instagram ni indicaciones (C-SIT14: ahí no
          rigen); se ofrecen recién al pasar a «Precisa» en este formulario. */}
      {value.template !== null && (
        <>
          <section className={styles.section} aria-labelledby="site-sections-title" data-testid="site-sections">
            <h3 id="site-sections-title" className={styles.sectionTitle}>
              {SITE_CONTENT_COPY.sectionsTitle}
            </h3>
            <p className={styles.lead}>{SITE_CONTENT_COPY.sectionsLead}</p>
            <ul className={styles.toggleList}>
              {SITE_SECTION_ROWS.filter((r) => sectionRowVisible(r, t)).map((r) => (
                <li key={r.key} className={`${styles.toggleRow} ${r.parent ? styles.toggleChild : ""}`}>
                  <Switch on={t[r.key]} onChange={() => onToggle(r.key, !t[r.key])} disabled={disabled} aria-label={r.label} />
                  <span>
                    <span className={styles.toggleLabel}>{r.label}</span>
                    {r.hint && <span className={styles.toggleHint}>{r.hint}</span>}
                    {r.key === "showBios" && <span className={styles.toggleHint}>{SITE_CONTENT_COPY.bios(editor.bios.written, editor.bios.total)}</span>}
                  </span>
                </li>
              ))}
              {/* C6-ZA-5 / D-SIT-25: «Antes de venir» solo lo pinta «Cálida» (todavía no se construye). */}
              {value.template === "CALIDA" && (
                <li className={styles.toggleRow}>
                  <Switch
                    on={t.showVisitNote}
                    onChange={() => onToggle("showVisitNote", !t.showVisitNote)}
                    disabled={disabled}
                    aria-label={SITE_CONTENT_COPY.visitNote}
                  />
                  <span>
                    <span className={styles.toggleLabel}>{SITE_CONTENT_COPY.visitNote}</span>
                    <span className={styles.toggleHint}>{SITE_CONTENT_COPY.visitNoteHint}</span>
                  </span>
                </li>
              )}
            </ul>
            {value.template === "CALIDA" && t.showVisitNote && (
              <FormField
                as="textarea"
                rows={2}
                label={`Texto de «${SITE_CONTENT_COPY.visitNote}»`}
                value={value.visitNote}
                onChange={(v) => onText("visitNote", v.replace(/[\r\n]+/g, " "))}
                hint={`Hasta ${SITE_VISIT_NOTE_MAX} caracteres. Una línea.`}
                error={errors.visitNote}
                disabled={disabled}
              />
            )}
            {t.showLocations &&
              editor.locations.map((l) => (
                <FormField
                  key={l.id}
                  label={SITE_CONTENT_COPY.arrival(l.name)}
                  value={value.arrivalNotes[l.id] ?? ""}
                  onChange={(v) => onArrival(l.id, v.replace(/[\r\n]+/g, " "))}
                  hint={`${SITE_CONTENT_COPY.arrivalHint} Hasta ${LOCATION_ARRIVAL_NOTE_MAX} caracteres.`}
                  disabled={disabled}
                />
              ))}
            {errors.arrivalNotes && (
              <div role="alert" className={styles.fieldError}>
                <IconAlert size={14} /> {errors.arrivalNotes}
              </div>
            )}
          </section>

          <FormField
            label={SITE_CONTENT_COPY.instagram}
            value={value.instagram}
            onChange={(v) => onText("instagram", v)}
            placeholder="@tuconsultorio"
            hint={SITE_CONTENT_COPY.instagramHint}
            error={errors.instagram}
            disabled={disabled}
            autoComplete="off"
          />
        </>
      )}
    </>
  );
}
