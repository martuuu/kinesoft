"use client";

/**
 * PP-STAFF2 (W3; R1 del gate de PP, H-CLAIM-7, filas 64 y 101 de pp-hallazgos): bandeja de los pedidos de vínculo del
 * portal en el perfil del paciente. Un pedido existe cuando alguien quiso reclamar ESTA ficha desde el portal y el
 * reclamo automático no se pudo (C-PP3); el consultorio decide «Vincular» o «Descartar». La campana
 * («Una cuenta del portal pidió acceso a la ficha de …») ya lleva a `/pacientes/<id>`.
 *
 * Fila 101: el pedido lo puede haber hecho OTRA cuenta (dispositivo compartido). Por eso cada fila muestra el email de
 * la cuenta que pide AL LADO del email de la ficha y, si no coinciden (`emailMatches`, lo calcula el server con la regla
 * del vínculo por email), lo marca y «Vincular» pide una confirmación explícita antes de mandar `confirmMismatch: true`.
 * Si el server igual contesta `needsMismatchConfirm` (la ficha cambió de email con la pantalla abierta), se pregunta en
 * ese momento y se reenvía. «Descartar» nunca pregunta (no abre nada; el paciente puede volver a pedirlo).
 *
 * Permisos (fila 64; la barrera es la action): «Vincular» = acceso `full` (como invitar al portal); «Descartar» =
 * `full`, o `admin` con `patients.editAdmin` (la Secretaria ve y descarta). Facturación solo ve.
 *
 * Se carga sola al montar (como `PortalRequestBanner`): sin pedidos no pinta nada y no toca las props del perfil.
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { listPortalLinkRequests, resolvePortalLinkRequest } from "@/lib/patient-portal-requests";
import type { PortalLinkRequestRow } from "@/lib/portal-link-requests-types";
import { LINK_REQUESTS_COPY, linkWithMismatchGuard, mismatchConfirmMessage, type LinkSendResult } from "./portal-link-requests-logic";

const AR_DATE: Intl.DateTimeFormatOptions = {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
};

export function PortalLinkRequestsBanner({
  patientId,
  patientEmail,
  canLink,
  canDismiss,
}: {
  patientId: string;
  patientEmail: string | null;
  /** Acceso `full` a la ficha. */
  canLink: boolean;
  /** `full`, o `admin` con `patients.editAdmin`. */
  canDismiss: boolean;
}) {
  const [rows, setRows] = useState<PortalLinkRequestRow[]>([]);
  // Del padre (no de la fila): si el pedido ya lo resolvió otra persona, la fila se va al recargar y el aviso queda.
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await listPortalLinkRequests({ patientId });
      // Sin acceso o error de lectura: la bandeja no se muestra; el resto del perfil sigue.
      setRows(r.ok ? r.data : []);
    } catch {
      setRows([]);
    }
  }, [patientId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (rows.length === 0) {
    return error ? (
      <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
        {error}
      </p>
    ) : null;
  }
  // La lista (y su `useConfirm`) solo se monta con pedidos: el perfil sin pedidos no depende del ConfirmProvider.
  return (
    <PortalLinkRequestsList
      rows={rows}
      patientEmail={patientEmail}
      canLink={canLink}
      canDismiss={canDismiss}
      reload={load}
      error={error}
      setError={setError}
    />
  );
}

export function PortalLinkRequestsList({
  rows,
  patientEmail,
  canLink,
  canDismiss,
  reload,
  error,
  setError,
}: {
  rows: PortalLinkRequestRow[];
  patientEmail: string | null;
  canLink: boolean;
  canDismiss: boolean;
  reload: () => Promise<void>;
  error: string | null;
  setError: (e: string | null) => void;
}) {
  const confirm = useConfirm();
  // `errorTo: "none"`: el error se pinta en la tarjeta (estado del padre), como el banner de «Mis datos».
  const save = useSaveAction({ errorTo: "none" });

  /** Un envío por `useSaveAction`. Devuelve `needsConfirm` si el server pide confirmar el email (sin feedback: se pregunta). */
  const send = async (row: PortalLinkRequestRow, decision: "LINK" | "DISMISS", confirmMismatch: boolean): Promise<LinkSendResult> => {
    let needsConfirm = false;
    const outcome = await save.run(
      async () => {
        const r = await resolvePortalLinkRequest({
          id: row.id,
          decision,
          ...(confirmMismatch ? { confirmMismatch: true } : {}),
        });
        if (!r.ok && "code" in r && r.code === "needsMismatchConfirm") {
          // `null` = cancelado sin feedback; la pregunta va DESPUÉS de que `run` resuelve (un diálogo adentro de la
          // transition se cuelga: CF5-E2E2).
          needsConfirm = true;
          return null;
        }
        return r;
      },
      {
        key: `${decision}:${row.id}`,
        success: decision === "LINK" ? LINK_REQUESTS_COPY.linked : LINK_REQUESTS_COPY.dismissed,
      }
    );
    if (needsConfirm) return "needsConfirm";
    if (outcome.kind === "skipped" || outcome.kind === "cancelled") return "done";
    if (outcome.kind !== "ok") setError(outcome.error);
    // Siempre se recarga: vinculado, los otros pedidos de la ficha quedan descartados por el sistema; stale, muestra lo
    // que hay ahora.
    await reload();
    return "done";
  };

  const link = async (row: PortalLinkRequestRow) => {
    setError(null);
    await linkWithMismatchGuard({
      emailMatches: row.emailMatches,
      ask: () =>
        confirm({
          title: LINK_REQUESTS_COPY.confirmTitle,
          message: mismatchConfirmMessage(row.account.email, patientEmail),
          confirmLabel: LINK_REQUESTS_COPY.confirmLabel,
          tone: "danger",
        }),
      send: (confirmMismatch) => send(row, "LINK", confirmMismatch),
    });
  };

  // «Descartar» nunca pregunta: no abre nada y el paciente puede volver a pedirlo.
  const dismiss = async (row: PortalLinkRequestRow) => {
    setError(null);
    await send(row, "DISMISS", false);
  };

  return (
    <Card
      role="region"
      aria-label={LINK_REQUESTS_COPY.region}
      style={{ padding: 16, borderLeft: "4px solid var(--sky-500)", display: "grid", gap: 12 }}
    >
      {rows.map((row) => (
        <div key={row.id} data-testid="link-request" style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Tag tone="sky">Portal del paciente</Tag>
            <strong style={{ fontSize: 14 }}>
              {row.account.fullName ? `${row.account.fullName} · ` : ""}
              {LINK_REQUESTS_COPY.title}
            </strong>
            <span style={{ fontSize: 12, color: "var(--navy-500)" }}>
              {new Date(row.createdAt).toLocaleString("es-AR", AR_DATE)}
            </span>
          </div>
          <dl
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(140px, max-content) 1fr",
              gap: "6px 16px",
              margin: 0,
              fontSize: 13,
            }}
          >
            <dt style={{ color: "var(--navy-500)" }}>{LINK_REQUESTS_COPY.accountEmail}</dt>
            <dd style={{ margin: 0, overflowWrap: "anywhere" }}>
              <strong>{row.account.email}</strong>
            </dd>
            <dt style={{ color: "var(--navy-500)" }}>{LINK_REQUESTS_COPY.patientEmail}</dt>
            <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{patientEmail ?? LINK_REQUESTS_COPY.noPatientEmail}</dd>
            {row.booking && (
              <>
                <dt style={{ color: "var(--navy-500)" }}>{LINK_REQUESTS_COPY.booking}</dt>
                <dd style={{ margin: 0 }}>{new Date(row.booking.scheduledFor).toLocaleString("es-AR", AR_DATE)}</dd>
              </>
            )}
          </dl>
          {!row.emailMatches && (
            <p
              data-testid="link-request-mismatch"
              style={{
                margin: 0,
                padding: "6px 10px",
                borderRadius: 8,
                background: "var(--warn-bg)",
                color: "var(--warn-fg)",
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {LINK_REQUESTS_COPY.mismatch}
            </p>
          )}
          {canLink || canDismiss ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {canLink && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={save.busy}
                  busy={save.isBusy(`LINK:${row.id}`)}
                  busyText="Vinculando…"
                  onClick={() => void link(row)}
                >
                  {LINK_REQUESTS_COPY.link}
                </Button>
              )}
              {canDismiss && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={save.busy}
                  busy={save.isBusy(`DISMISS:${row.id}`)}
                  busyText="Descartando…"
                  onClick={() => void dismiss(row)}
                >
                  {LINK_REQUESTS_COPY.dismiss}
                </Button>
              )}
              {!canLink && (
                <span style={{ fontSize: 12, color: "var(--navy-500)", alignSelf: "center" }}>
                  {LINK_REQUESTS_COPY.cantLink}
                </span>
              )}
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 12, color: "var(--navy-500)" }}>{LINK_REQUESTS_COPY.readOnly}</p>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
          {error}
        </p>
      )}
    </Card>
  );
}
