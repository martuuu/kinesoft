"use client";

import { BRAND_NAME } from "@/lib/brand";

/**
 * GA SIT-UE (C-SIT17, diseño de la corrida 6 §4.10): tarjeta «Página de consultorios», al final del panel y en todos
 * los estados. Es un permiso PROPIO (`TenantSite.showcaseListed`), apagado por defecto; no es el directorio.
 *
 * - Prender pide confirmación (`useConfirm`) con lo que se publica y lo que no; apagar va directo (es lo seguro).
 * - «Qué atienden» (opcional, 2..60) se guarda con su botón; vacío = el tipo de consultorio (`defaultLabel`).
 * - Si Plataforma lo ocultó, se muestra el motivo: el interruptor sigue siendo del consultorio, pero no aparece hasta
 *   que Plataforma lo vuelva a mostrar.
 * - `setShowcaseListing` con `useSaveAction` (busy desde el clic, sin doble envío). Soporte no lo puede prender: el
 *   server responde con su mensaje y va al toast.
 */
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FormField } from "@/components/ui/form-field";
import { IconAlert } from "@/components/ui/icons";
import { useConfirm, type ConfirmOptions } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { setShowcaseListing } from "@/lib/clinic-showcase-settings";
import type { ShowcaseSettings } from "@/lib/clinic-showcase-logic";
import { SHOWCASE_LABEL_MAX } from "@/lib/clinic-site-types";
import styles from "../site-panel.module.css";

export const SHOWCASE_CARD_COPY = {
  title: "Página de consultorios",
  switchLabel: "Aparecer en la página de consultorios",
  lead: "Tu consultorio se muestra en consultorios con su nombre, su logo, la ciudad y los accesos a tu sitio y a tu turnero. No mostramos teléfonos, mails ni nombres de profesionales. Lo apagás cuando quieras.",
  label: "Qué atienden",
  labelHint: (fallback: string) => `Opcional, hasta ${SHOWCASE_LABEL_MAX} caracteres. Si lo dejás vacío dice «${fallback}».`,
  saveLabel: "Guardar",
  confirmTitle: "¿Aparecer en la página de consultorios?",
  confirmMessage:
    "Se publica el nombre, el logo, la ciudad y los links a tu sitio y a tu turnero. No mostramos teléfonos, mails ni nombres de profesionales.",
  confirmLabel: "Aparecer",
  on: "Ya aparecés en la página de consultorios",
  off: "Ya no aparecés en la página de consultorios",
  labelSaved: "Guardado",
  hidden: (reason: string | null) =>
    `El equipo de ${BRAND_NAME} ocultó tu consultorio de la página${reason ? `: ${reason}` : "."} Si creés que es un error, escribinos desde Soporte.`,
} as const;

/** Diálogo antes de cambiar el permiso: solo al PRENDER (apagar es lo seguro y va directo). Exportado para el test. */
export function showcaseConfirmFor(next: boolean): ConfirmOptions | null {
  return next
    ? { title: SHOWCASE_CARD_COPY.confirmTitle, message: SHOWCASE_CARD_COPY.confirmMessage, confirmLabel: SHOWCASE_CARD_COPY.confirmLabel }
    : null;
}

export function ShowcaseCard({ initial, disabled }: { initial: ShowcaseSettings; disabled?: boolean }) {
  const confirm = useConfirm();
  const save = useSaveAction();
  const [s, setS] = useState<ShowcaseSettings>(initial);
  const [label, setLabel] = useState(initial.label ?? "");
  const labelDirty = label.trim() !== (s.label ?? "");

  const toggle = async () => {
    const next = !s.listed;
    const dialog = showcaseConfirmFor(next);
    if (dialog && !(await confirm(dialog))) return;
    const out = await save.run(() => setShowcaseListing({ listed: next, label: s.label }), {
      key: "showcase",
      success: next ? SHOWCASE_CARD_COPY.on : SHOWCASE_CARD_COPY.off,
    });
    if (out.kind === "ok") setS(out.data);
  };

  const saveLabel = async () => {
    const out = await save.run(() => setShowcaseListing({ listed: s.listed, label }), {
      key: "showcase-label",
      errorTo: "inline",
      success: SHOWCASE_CARD_COPY.labelSaved,
    });
    if (out.kind === "ok") {
      setS(out.data);
      setLabel(out.data.label ?? "");
    }
  };

  return (
    <Card className={styles.card} data-testid="showcase-card">
      <h3 className={styles.sectionTitle}>{SHOWCASE_CARD_COPY.title}</h3>
      <div className={styles.switchRow}>
        <Switch
          on={s.listed}
          onChange={() => void toggle()}
          disabled={disabled || save.busy}
          aria-label={SHOWCASE_CARD_COPY.switchLabel}
        />
        <span className={styles.switchLabel}>{SHOWCASE_CARD_COPY.switchLabel}</span>
      </div>
      <p className={styles.lead}>{SHOWCASE_CARD_COPY.lead}</p>
      {s.hiddenAt && (
        <div role="note" className={styles.note} data-testid="showcase-hidden">
          <IconAlert size={16} />
          <span>{SHOWCASE_CARD_COPY.hidden(s.hiddenReason)}</span>
        </div>
      )}
      <div className={styles.inlineField}>
        <FormField
          label={SHOWCASE_CARD_COPY.label}
          value={label}
          onChange={(v) => {
            setLabel(v.replace(/[\r\n]+/g, " "));
            save.clearError();
          }}
          placeholder={s.defaultLabel}
          hint={SHOWCASE_CARD_COPY.labelHint(s.defaultLabel)}
          error={save.fieldErrors?.label?.[0] ?? (save.error && !save.isBusy() ? save.error : undefined)}
          disabled={disabled || save.busy}
          autoComplete="off"
        />
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void saveLabel()}
            disabled={disabled || !labelDirty}
            busy={save.isBusy("showcase-label")}
            busyText="Guardando…"
          >
            {SHOWCASE_CARD_COPY.saveLabel}
          </Button>
        </div>
      </div>
    </Card>
  );
}
