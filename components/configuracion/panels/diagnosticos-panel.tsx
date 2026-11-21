"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { Modal } from "@/components/ui/modal";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import {
  archiveCustomCondition,
  createCustomCondition,
  updateCustomCondition,
  type CustomConditionRow,
} from "@/lib/conditions";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone } from "@/lib/archive-types";
import styles from "../configuracion.module.css";
import { ScopeTag } from "../scope-tag";
import { ARCHIVE_BUSY_TEXT, CATALOG_SAVE_COPY, archiveConfirm, archivedToast, undoRefOf } from "./catalog-save-copy";

// [PF1.1-config · C-PF4] Sin `router.refresh()` después de las actions de este archivo: todas revalidan `/configuracion`
// y la respuesta de la action ya trae el árbol nuevo (un refresh era un segundo render entero, PF-0d).

export function DiagnosticosPanel({ conditions }: { conditions: CustomConditionRow[] }) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CustomConditionRow | null>(null);
  // BC4 W3 (ARC-U-CONF, D-ARC-22): el [Deshacer] del toast corre en el panel (la fila archivada se va con la revalidación).
  const undo = useSaveAction();
  const undoArchive = (done: ArchiveDone) =>
    void undo.run(() => restoreArchived(undoRefOf(done)), { key: "undo", success: ARCHIVE_COPY.restored });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Card style={{ padding: 20 }}>
        {/* GA SET-2P (D-SET-13): esta tarjeta y «Diagnósticos propios» (los que nacen de una ficha) comparten pestaña.
            El texto ya no dice «propios» (era el nombre de la otra) y pasa a voseo. `flexWrap`: a 390 el botón baja. */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 280px", minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <EyebrowLabel as="h2">Diagnósticos personalizados</EyebrowLabel>
              <ScopeTag scope="consultorio" />
            </div>
            <p style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 6, maxWidth: 640, lineHeight: 1.45 }}>
              Creá diagnósticos cuando el catálogo CIE-10 no alcanza. Quedan para todo el consultorio y se asignan
              como diagnóstico del paciente desde su perfil.
            </p>
          </div>
          <Button variant="primary" onClick={() => setCreating(true)}>
            + Nuevo diagnóstico
          </Button>
        </div>
      </Card>

      {conditions.length === 0 ? (
        <Card style={{ padding: 32, textAlign: "center", color: "var(--navy-500)", fontSize: 13 }}>
          Todavía no creaste diagnósticos personalizados.
        </Card>
      ) : (
        <Card style={{ padding: 0, overflow: "hidden" }}>
          {/* C4: a 390 las 5 columnas desbordaban la página; scrolleaban dentro de la card. MB-1e: < 768 cada fila es
              una card sin encabezado, con rótulos propios en CIE-10 y Mecanismo (sin el encabezado, un «—» suelto no
              dice qué falta). Grilla en clases, no inline: un `style` le ganaría al @media. */}
          <div className={styles.tableScroll}>
          <div className={styles.condTable}>
          <div className={styles.condHead}>
            <span>Nombre</span>
            <span>CIE-10</span>
            <span>Mecanismo</span>
            <span>Severidad</span>
            <span style={{ textAlign: "right" }}>Acciones</span>
          </div>
          {conditions.map((c) => (
            <div key={c.id} className={styles.condRow}>
              <div>
                <div style={{ fontWeight: 600, color: "var(--navy-900)" }}>{c.name}</div>
                {c.summary && (
                  <div style={{ fontSize: 11, color: "var(--navy-300)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {c.summary}
                  </div>
                )}
              </div>
              <div className="k-mono" style={{ fontSize: 11.5, color: "var(--navy-500)" }}>
                <span className={styles.cellLabel}>CIE-10 </span>
                {c.cie10 ?? "—"}
              </div>
              <div className={styles.condMech} style={{ fontSize: 12, color: "var(--navy-500)" }}>
                <span className={styles.cellLabel}>Mecanismo: </span>
                {c.mechanism ?? "—"}
              </div>
              <div>
                {c.severity ? (
                  <Tag
                    tone={
                      c.severity === "SEVERE"
                        ? "soft"
                        : c.severity === "MODERATE"
                          ? "sky"
                          : "lime"
                    }
                  >
                    {c.severity === "MILD" ? "Leve" : c.severity === "MODERATE" ? "Mod." : "Severa"}
                  </Tag>
                ) : (
                  <span style={{ fontSize: 12, color: "var(--navy-300)" }}>—</span>
                )}
              </div>
              <div className={styles.condActions}>
                <button
                  type="button"
                  onClick={() => setEditing(c)}
                  style={miniBtn}
                >
                  Editar
                </button>
                <ArchiveConditionButton id={c.id} name={c.name} onUndo={undoArchive} />
              </div>
            </div>
          ))}
          </div>
          </div>
        </Card>
      )}

      {creating && (
        <CustomConditionModal
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
          }}
        />
      )}
      {editing && (
        <CustomConditionModal
          existing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

const miniBtn: React.CSSProperties = {
  background: "transparent",
  border: "1px solid rgba(15,30,51,0.1)",
  borderRadius: 999,
  padding: "5px 12px",
  fontSize: 11.5,
  fontWeight: 600,
  color: "var(--navy-700)",
  cursor: "pointer",
  // ZB-12: sin cortar el texto (a 1024 en tablet «Editar» se partía y quedaba como un círculo).
  whiteSpace: "nowrap",
};

/**
 * BC4 (§A-7 / ARC-CAT, ARC-U-CONF): «Eliminar» → «Archivar», también en uso (antes «No se puede borrar: hay N clínicas
 * usándolo» y «Esta acción es definitiva»). Los diagnósticos de pacientes que ya lo usan lo siguen mostrando; deja de
 * ofrecerse para nuevos. Toast con [Deshacer] (lo corre el panel).
 */
function ArchiveConditionButton({
  id,
  name,
  onUndo,
}: {
  id: string;
  name: string;
  onUndo?: (done: ArchiveDone) => void;
}) {
  // CF5-G: pasa por `useSaveAction` (toast de éxito y de error; un throw, como el `ForbiddenError` sin permiso, no tira
  // la pantalla). La fila desaparece por la revalidación de `/configuracion` (re-render (a) de §1d).
  const save = useSaveAction();
  const confirm = useConfirm();
  const onClick = async () => {
    if (save.busy) return;
    const ok = await confirm(
      archiveConfirm(`¿Archivar «${name}»?`, "Los pacientes que ya lo tienen lo siguen viendo; deja de ofrecerse para nuevos.")
    );
    if (!ok) return;
    await save.run(() => archiveCustomCondition(id), {
      key: "archive",
      success: (done) => (onUndo ? archivedToast(() => onUndo(done)) : ARCHIVE_COPY.archivedToast),
      errorTitle: "No se archivó",
    });
  };
  const archiving = save.isBusy("archive");
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={save.busy}
      aria-busy={archiving || undefined}
      style={miniBtn}
      title={save.error ?? undefined}
    >
      {archiving ? ARCHIVE_BUSY_TEXT : ARCHIVE_COPY.archiveAction}
    </button>
  );
}

function CustomConditionModal({
  existing,
  onClose,
  onSaved,
}: {
  existing?: CustomConditionRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  // CF5-G: alta y edición con `useSaveAction`: «Guardando…» en el botón al instante, error inline (el Modal queda
  // abierto con lo cargado) y toast al cerrar (§1d). La lista se actualiza por la revalidación de `/configuracion`.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  const error = save.error;
  const submit = (formData: FormData) => {
    // Enter envía igual con el botón ocupado: la guardia va acá (diseño §1b).
    if (save.busy) return;
    const payload = {
      name: String(formData.get("name") ?? ""),
      cie10: String(formData.get("cie10") ?? ""),
      summary: String(formData.get("summary") ?? ""),
      severity:
        (formData.get("severity") as "MILD" | "MODERATE" | "SEVERE" | "") ||
        undefined,
      mechanism: String(formData.get("mechanism") ?? ""),
      redFlags: String(formData.get("redFlags") ?? ""),
    };
    void save
      .run<unknown>(() => (existing ? updateCustomCondition(existing.id, payload) : createCustomCondition(payload)), {
        success: existing ? CATALOG_SAVE_COPY.conditionSaved : CATALOG_SAVE_COPY.conditionCreated,
      })
      .then((out) => {
        if (out.kind === "ok") onSaved();
      });
  };
  return (
    <Modal
      onClose={onClose}
      title={existing ? "Editar diagnóstico" : "Nuevo diagnóstico personalizado"}
      width={560}
    >
      <form action={submit} style={{ display: "grid", gap: 12 }}>
        <FormField
          label="Nombre"
          name="name"
          required
          defaultValue={existing?.name ?? ""}
          placeholder="Ej. Tendinopatía rotuliana posquirúrgica"
        />
        <div className={styles.twoCol}>
          <FormField
            label="CIE-10 (opcional)"
            name="cie10"
            defaultValue={existing?.cie10 ?? ""}
            placeholder="M76.5"
          />
          <FormField
            as="select"
            label="Severidad"
            name="severity"
            defaultValue={existing?.severity ?? ""}
            options={[
              { value: "", label: "—" },
              { value: "MILD", label: "Leve" },
              { value: "MODERATE", label: "Moderada" },
              { value: "SEVERE", label: "Severa" },
            ]}
          />
        </div>
        <FormField
          label="Mecanismo (opcional)"
          name="mechanism"
          defaultValue={existing?.mechanism ?? ""}
          placeholder="Sobrecarga / Trauma / Repetitivo / Postural"
        />
        <FormField
          as="textarea"
          label="Resumen clínico (opcional)"
          name="summary"
          defaultValue={existing?.summary ?? ""}
          placeholder="Breve descripción del cuadro y abordaje sugerido."
        />
        <FormField
          as="textarea"
          label="Red flags (opcional)"
          name="redFlags"
          defaultValue={existing?.redFlags ?? ""}
          placeholder="Cuándo derivar al especialista."
        />
        {error && (
          <div
            role="alert"
            style={{ padding: 10, borderRadius: 10, background: "var(--danger-bg)", color: "var(--danger-fg)", fontSize: 12 }}
          >
            {error}
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" busy={save.isBusy()} busyText="Guardando…" disabled={pending}>
            {existing ? "Guardar cambios" : "Crear diagnóstico"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
