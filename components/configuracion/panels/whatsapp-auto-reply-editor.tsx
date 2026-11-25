"use client";

/**
 * GA WA2 · WA2-U-CLINIC (W3a, D-WA2-13) · Respuesta automática editable de UNA cuenta de WhatsApp.
 *
 * Por qué: con coexistencia (D-WA2-6) alguien SÍ lee los mensajes en la app, y el texto fijo de T6 («este número no lee
 * los mensajes») pasó a ser falso; además cada consultorio quiere decir lo suyo. El texto se guarda por cuenta
 * (`WhatsAppAccount.autoReplyMessage`, NULL = el de siempre) con `updateWhatsAppAutoReply`.
 *
 * Cómo se ve: una tarjeta con lo que recibe el paciente HOY (vista previa con los datos del consultorio) y «Editar
 * respuesta», que abre un Drawer (AGENTS §5: los formularios de carga van en Drawer, con dirty-guard). En el Drawer: el
 * texto (hasta 600 caracteres, contados como el CHECK de M42c), un botón por variable que la inserta donde está el
 * cursor, la vista previa en vivo y «Volver al texto de siempre» (vacía el texto: se guarda NULL). Lo que decide algo
 * está en `whatsapp-panel-logic.ts` y tiene test.
 *
 * Lo reusa «Mi WhatsApp» (WA2-U-MINE) con `accountId` de la cuenta propia: la action deja escribir la propia solo a su
 * profesional, y la del consultorio con `tenant.sensitive`.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Drawer, DRAWER_FOOTER_ATTR } from "@/components/ui/drawer";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { updateWhatsAppAutoReply } from "@/lib/whatsapp-actions";
import { WA_AUTO_REPLY_COPY } from "@/lib/whatsapp/copy";
import { renderAutoReply, type AutoReplyVar } from "@/lib/whatsapp/auto-reply";
import type { WaAccountView } from "@/lib/whatsapp/types";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox } from "../controls";
import {
  AUTO_REPLY_VAR_LIST,
  WA2_PANEL_COPY,
  autoReplyDraftState,
  autoReplyPreviewContext,
  autoReplyPreviewText,
  insertAutoReplyVar,
  type WaAutoReplyPreview,
} from "./whatsapp-panel-logic";

export type WaAutoReplyAccount = Pick<
  WaAccountView,
  "id" | "displayPhone" | "verifiedName" | "coexistence" | "autoReplyMessage" | "autoReplyText"
>;

/** El globo de la vista previa (texto tal cual sale, con sus saltos de línea). */
function PreviewBubble({ text }: { text: string }) {
  return (
    <div
      data-wa-auto-reply-preview=""
      style={{
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        fontSize: 13.5,
        lineHeight: 1.5,
        color: "var(--navy-900)",
        background: "var(--bg-panel)",
        border: "1px solid var(--line)",
        borderRadius: "var(--r-md)",
        padding: "10px 12px",
      }}
    >
      {text}
    </div>
  );
}

export function WhatsAppAutoReplyEditor({
  account,
  accountId,
  preview,
  disabled = false,
}: {
  account: WaAutoReplyAccount;
  /** La cuenta a editar. Sin valor = la del consultorio (la action la busca). «Mi WhatsApp» pasa la propia. */
  accountId?: string;
  /** Datos del consultorio para la vista previa (`autoReplyPreview` del panel); null = solo el nombre. */
  preview: WaAutoReplyPreview | null;
  disabled?: boolean;
}) {
  const [saved, setSaved] = useState<string | null>(account.autoReplyMessage ?? null);
  const [open, setOpen] = useState(false);
  const ctx = autoReplyPreviewContext(preview, account);
  const current = renderAutoReply(saved, ctx);

  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }} data-wa-auto-reply={saved ? "custom" : "default"}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <EyebrowLabel>{WA_AUTO_REPLY_COPY.label}</EyebrowLabel>
        <Tag tone={saved ? "sky" : "soft"}>{saved ? WA2_PANEL_COPY.autoReplyCustom : WA2_PANEL_COPY.autoReplyDefault}</Tag>
      </div>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>{WA_AUTO_REPLY_COPY.hint}</p>
      {!account.autoReplyText && (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-700)" }}>{WA2_PANEL_COPY.autoReplySwitchOff}</p>
      )}
      <div style={{ display: "grid", gap: 6 }}>
        <span style={{ fontSize: 11.5, color: "var(--navy-500)", fontWeight: 600 }}>{WA_AUTO_REPLY_COPY.preview}</span>
        <PreviewBubble text={current} />
        {!preview && <span style={{ fontSize: 12, color: "var(--navy-500)" }}>{WA2_PANEL_COPY.autoReplyNoClinicData}</span>}
      </div>
      {!disabled && (
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
            {WA2_PANEL_COPY.autoReplyEdit}
          </Button>
        </div>
      )}
      {open && (
        <AutoReplyDrawer
          saved={saved}
          accountId={accountId}
          account={account}
          preview={preview}
          onClose={() => setOpen(false)}
          onSaved={(v) => {
            setSaved(v);
            setOpen(false);
          }}
        />
      )}
    </Card>
  );
}

type AutoReplyFormProps = {
  saved: string | null;
  accountId?: string;
  account: WaAutoReplyAccount;
  preview: WaAutoReplyPreview | null;
  onClose: () => void;
  onSaved: (value: string | null) => void;
};

/** El Drawer de edición. Se monta al abrir: el borrador arranca de lo guardado cada vez. */
export function AutoReplyDrawer(props: AutoReplyFormProps) {
  // El dirty-guard del Drawer necesita saber si el borrador cambió; el borrador vive en el form (que se puede renderizar
  // solo en el test: el Drawer no pinta nada sin hidratar).
  const [dirty, setDirty] = useState(false);
  return (
    <Drawer open onClose={props.onClose} title={WA2_PANEL_COPY.autoReplyDrawerTitle} dirty={dirty} dirtyMessage={WA2_PANEL_COPY.autoReplyDirty}>
      <AutoReplyForm {...props} onDirtyChange={setDirty} />
    </Drawer>
  );
}

/** El cuerpo del Drawer: texto, variables, vista previa y guardar. */
export function AutoReplyForm({
  saved,
  accountId,
  account,
  preview,
  onClose,
  onSaved,
  onDirtyChange,
}: AutoReplyFormProps & { onDirtyChange?: (dirty: boolean) => void }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState(saved ?? "");
  const save = useSaveAction({ errorTo: "inline" });
  const st = autoReplyDraftState(draft, saved);
  const ctx = autoReplyPreviewContext(preview, account);
  const saving = save.busy;

  useEffect(() => {
    onDirtyChange?.(st.dirty);
  }, [st.dirty, onDirtyChange]);

  function insert(v: AutoReplyVar) {
    const el = ref.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const r = insertAutoReplyVar(draft, start, end, v);
    setDraft(r.text);
    // El cursor queda después de la variable (en el próximo cuadro, cuando el textarea ya tiene el texto nuevo).
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(r.caret, r.caret);
    });
  }

  async function onSave() {
    if (!st.canSave || saving) return;
    const value = st.value;
    const o = await save.run(() => updateWhatsAppAutoReply({ ...(accountId ? { accountId } : {}), autoReplyMessage: value }), {
      key: "auto-reply",
      success: () => (value === null ? WA2_PANEL_COPY.autoReplyRestored : WA2_PANEL_COPY.autoReplySaved),
    });
    if (o.kind === "ok") onSaved(o.data.autoReplyMessage);
  }

  return (
    <form
      style={{ display: "grid", gap: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        void onSave();
      }}
    >
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>{WA_AUTO_REPLY_COPY.hint}</p>
      <div style={{ display: "grid", gap: 6 }}>
        <label htmlFor={`${id}-text`} className="k-label">
          {WA2_PANEL_COPY.autoReplyField}
        </label>
        <textarea
          id={`${id}-text`}
          ref={ref}
          className="k-input"
          rows={6}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={saving}
          placeholder={renderAutoReply(null, ctx)}
          aria-invalid={st.error ? true : undefined}
          aria-describedby={`${id}-count ${id}-err`}
        />
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <span id={`${id}-count`} className="k-hint" style={{ color: st.over ? "var(--danger-fg)" : undefined }}>
            {draft.trim() ? WA2_PANEL_COPY.autoReplyCount(st.count) : WA2_PANEL_COPY.autoReplyEmpty}
          </span>
        </div>
        <span id={`${id}-err`} role="alert" style={{ fontSize: 12.5, color: "var(--danger-fg)", minHeight: 0 }}>
          {st.error ?? ""}
        </span>
      </div>

      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
        <legend className="k-label" style={{ padding: 0 }}>
          {WA2_PANEL_COPY.autoReplyVarsLabel}
        </legend>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {AUTO_REPLY_VAR_LIST.map((v) => (
            <li key={v} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-wa-var={v}
                aria-label={WA2_PANEL_COPY.autoReplyInsert(v)}
                onClick={() => insert(v)}
              >
                {`{${v}}`}
              </Button>
              <span style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{WA_AUTO_REPLY_COPY.vars[v]}</span>
            </li>
          ))}
        </ul>
      </fieldset>

      <div style={{ display: "grid", gap: 6 }}>
        <span style={{ fontSize: 11.5, color: "var(--navy-500)", fontWeight: 600 }}>{WA_AUTO_REPLY_COPY.preview}</span>
        <PreviewBubble text={autoReplyPreviewText(draft, ctx)} />
        {!preview && <span style={{ fontSize: 12, color: "var(--navy-500)" }}>{WA2_PANEL_COPY.autoReplyNoClinicData}</span>}
      </div>

      {save.error && <ErrorBox>{save.error}</ErrorBox>}

      <div
        {...{ [DRAWER_FOOTER_ATTR]: "" }}
        style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "space-between", position: "sticky", bottom: 0, background: "var(--bg-panel)", paddingTop: 8 }}
      >
        <Button type="button" size="sm" variant="ghost" onClick={() => setDraft("")} disabled={!draft || saving}>
          {WA2_PANEL_COPY.autoReplyRestore}
        </Button>
        <div style={{ display: "flex", gap: 8 }}>
          <Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={saving}>
            {WA2_PANEL_COPY.cancel}
          </Button>
          <Button type="submit" size="sm" disabled={!st.canSave || saving} busy={saving} busyText="Guardando…">
            {WA2_PANEL_COPY.save}
          </Button>
        </div>
      </div>
    </form>
  );
}
