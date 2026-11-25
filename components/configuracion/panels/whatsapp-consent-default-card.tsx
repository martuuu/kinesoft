"use client";

/**
 * GA WA2 · WA2-U-CLINIC (W3a, B2, D-WA2-10) · Tarjeta «Avisos por WhatsApp activados por defecto».
 *
 * Qué hace: con esto prendido, al cargar un paciente nuevo la casilla de los avisos por WhatsApp aparece TILDADA y con
 * el texto legal a la vista (drawer del staff, modal de turno, turnero y portal); el paciente la puede destildar y darse
 * de baja con BAJA. No toca a los pacientes ya cargados (sin alta masiva) y una baja nunca se pretilda.
 *
 * Por qué la declaración literal a la vista y una casilla: prenderlo es el consultorio diciendo que informa a cada
 * paciente al cargarlo. La action exige `accept: true` y guarda la versión (`wa-default-2026-11-v1`) con quién y cuándo;
 * el texto que se acepta es `WA_CONSENT_DEFAULT_DECLARATION`, tal cual, nunca plegado en un `<details>`.
 *
 * Quién: Titular o co-titular (`account.manage`; la action lo vuelve a exigir). El panel la muestra solo con el modo ≠
 * off y `consentDefault.canManage`.
 */
import { useId, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { setWhatsAppConsentDefault } from "@/lib/whatsapp-actions";
import { WA_CONSENT_DEFAULT_COPY, WA_CONSENT_DEFAULT_DECLARATION } from "@/lib/whatsapp/copy";
import { WA_CONSENT_DEFAULT_VERSION } from "@/lib/whatsapp/types";
import type { WaConsentDefaultView } from "@/lib/whatsapp/account-types";
import { formatDateAR } from "@/lib/format";
import { useSaveAction } from "@/hooks/use-save-action";
import { ErrorBox } from "../controls";
import { WA2_PANEL_COPY, consentDefaultRequest } from "./whatsapp-panel-logic";

export function WhatsAppConsentDefaultCard({ initial }: { initial: WaConsentDefaultView }) {
  const id = useId();
  const [view, setView] = useState(initial);
  const [accepted, setAccepted] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const save = useSaveAction({ errorTo: "inline" });
  const saving = save.busy;
  const error = localError ?? save.error;

  async function onToggle(next: boolean) {
    setLocalError(null);
    const req = consentDefaultRequest(next, accepted);
    if (!req.ok) return setLocalError(req.error);
    const o = await save.run(() => setWhatsAppConsentDefault(req.input), {
      key: next ? "on" : "off",
      success: () => (next ? WA2_PANEL_COPY.consentTurnedOn : WA2_PANEL_COPY.consentTurnedOff),
    });
    if (o.kind === "ok") {
      setView(o.data);
      setAccepted(false);
    }
  }

  return (
    <Card style={{ padding: 18, display: "grid", gap: 12 }} data-wa-consent-default={view.on ? "on" : "off"}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <EyebrowLabel>{WA_CONSENT_DEFAULT_COPY.title}</EyebrowLabel>
        <Tag tone={view.on ? "lime" : "soft"}>{view.on ? "Activado" : "Desactivado"}</Tag>
      </div>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-700)", lineHeight: 1.5 }}>{WA_CONSENT_DEFAULT_COPY.body}</p>

      <figure style={{ margin: 0, display: "grid", gap: 4 }}>
        <figcaption style={{ fontSize: 11.5, color: "var(--navy-500)", fontWeight: 600 }}>{WA2_PANEL_COPY.consentDeclarationTitle}</figcaption>
        <blockquote
          data-wa-consent-declaration={WA_CONSENT_DEFAULT_VERSION}
          style={{
            margin: 0,
            fontSize: 13,
            lineHeight: 1.5,
            color: "var(--navy-900)",
            background: "var(--bg-panel)",
            border: "1px solid var(--line)",
            borderRadius: "var(--r-md)",
            padding: "10px 12px",
          }}
        >
          {WA_CONSENT_DEFAULT_DECLARATION}
        </blockquote>
      </figure>

      {view.on ? (
        <>
          {view.at && (
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>
              {WA_CONSENT_DEFAULT_COPY.onSince(formatDateAR(view.at, "short"))}
            </p>
          )}
          <div>
            <Button type="button" size="sm" variant="ghost" disabled={saving} busy={save.isBusy("off")} busyText="Guardando…" onClick={() => void onToggle(false)}>
              {WA_CONSENT_DEFAULT_COPY.turnOff}
            </Button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor={`${id}-accept`} style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
            <input
              id={`${id}-accept`}
              type="checkbox"
              checked={accepted}
              onChange={(e) => {
                setAccepted(e.target.checked);
                setLocalError(null);
              }}
              disabled={saving}
              style={{ width: 18, height: 18, marginTop: 1, accentColor: "var(--sky-700)", flexShrink: 0 }}
            />
            <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{WA_CONSENT_DEFAULT_COPY.acceptLabel}</span>
          </label>
          <div>
            <Button type="button" size="sm" disabled={!accepted || saving} busy={save.isBusy("on")} busyText="Guardando…" onClick={() => void onToggle(true)}>
              {WA_CONSENT_DEFAULT_COPY.turnOn}
            </Button>
          </div>
        </>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </Card>
  );
}
