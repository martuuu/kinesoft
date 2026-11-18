"use client";

/**
 * CF6c · SUP-UI (W3a) · tarjeta «Supresión de datos» del ticket (C-SUP11; ADR-054, Ley 25.326 art. 16). Solo en un ticket
 * LEAD con origen PRIVACY: la monta `InboxThreadView` cuando el loader (`/plataforma/mensajes/[id]/page.tsx`) le pasa
 * `getPrivacyErasure`.
 *
 * C-SUP11 (literal): «1. "Buscar la cuenta" por el email del ticket o por otro (el link va siempre a la casilla de la
 * cuenta). Sin cuenta, plantilla de respuesta "Sin cuenta: escribile a tu consultorio". 2. "Pedir confirmación al
 * titular", con estado "Enviado el… vence el…". 3. "Ver alcance": tabla consultorio, "Se borra" / "Se conserva" y motivo,
 * sin nombres del paciente. 4. "Suprimir": `useConfirm`, email tipeado y `usePlatformAction`. 5. Resultado en conteos y
 * "Reintentar limpieza" si falta Auth. Las plantillas se copian al cuadro de respuesta (constantes puras). Vencimiento
 * legal visible: 5 días hábiles desde `createdAt`.»
 *
 * Cómo se mueve: cada escritura pasa por `usePlatformAction` (rate limit legible; «Suprimir» y «Reintentar limpieza» son
 * `privacy.erase`, riesgo high: el molde pide la re-verificación con `PlatformReauthRequiredError` y reintenta). Las
 * actions hacen `revalidatePath("/plataforma", "layout")` y la respuesta trae el árbol nuevo, así que la etapa sale de las
 * props (sin `router.refresh()`, PF-0d); `InboxThreadView` le pone `key` = pedido + estado para que la vista previa y el
 * email tipeado no sobrevivan a un cambio de estado. La vista previa («Ver alcance») es estado local: es una lectura
 * auditada (`platform.privacy.scope_view`, SUP-PLAT-D2) y su `scopeHash` es el que manda «Suprimir» (S12).
 *
 * Las actions llegan por prop (`actions`, las pasa el loader server): este módulo de cliente no importa
 * `lib/platform-privacy.ts` (solo su tipo), así no arrastra el árbol del server a los tests de `InboxThreadView` ni a un
 * ticket que no es de privacidad (mismo criterio que `verifyAction` de `PlatformReauthProvider`).
 *
 * PHI: la tarjeta no recibe nombre, DNI ni contacto del paciente (C-SUP8). El email de la CUENTA (SUP-PLAT-D3) se muestra
 * solo donde hace falta: la casilla a la que va el link (pedido abierto o esperando). En «Suprimir» se tipea y nunca se
 * precarga: escribirlo obliga a mirar A QUIÉN se suprime (molde del slug tipeado de `tenant-lifecycle.tsx`).
 */
import Link from "next/link";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { usePlatformAction } from "@/components/plataforma/reauth-modal";
import { ErrorBox, WarnBox } from "@/components/plataforma/tenants/detail-ui";
import { INBOX_PATH } from "@/components/plataforma/inbox/inbox-logic";
import type * as PlatformPrivacy from "@/lib/platform-privacy";
import type { ErasureCloseReason, ErasureResult, PublicErasureScope } from "@/lib/patient-erasure-types";
import {
  AUTH_PENDING_COPY,
  CONSTANCY_PENDING_COPY,
  ARCHIVED_BY_PLATFORM_COPY,
  CLOSE_ARCHIVED_NOTE,
  CLOSE_REASON_LABEL,
  LEGAL_DEADLINE_HINT,
  RECORD_RESULT_MAIL_FAILED,
  RECORDS_OFF_NOTE,
  REPLY_TEMPLATES,
  STAFF_ACCOUNT_COPY,
  STAGE_LABEL,
  TEMPLATE_LABEL,
  ackTemplate,
  canOfferSuppress,
  confirmState,
  confirmStatusText,
  dayLabel,
  erasureLegalDeadline,
  erasureResultSummary,
  executeFailureView,
  identityText,
  isLiveStage,
  legalDeadlineText,
  manualCloseReasons,
  plural,
  privacyCardStage,
  refusalText,
  runSuppress,
  scopeRows,
  scopeTotals,
  suppressConfirmAsk,
  typedEmailMatches,
  type ExecuteFailureView,
  type PrivacyCardData,
} from "@/components/plataforma/inbox/privacy-erasure-logic";
import { formatDateAR } from "@/lib/format";

const GENERIC_ERROR = "No pudimos guardar. Probá de nuevo en unos minutos.";
const muted = { margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 } as const;
const body = { margin: 0, fontSize: 13.5, color: "var(--navy-900)", lineHeight: 1.5 } as const;

/** Las 6 actions de escritura/lectura diferida de C-SUP8 (la lectura inicial, `getPrivacyErasure`, la hace el loader). */
export type PrivacyCardActions = Pick<
  typeof PlatformPrivacy,
  | "getErasureScope"
  | "linkPrivacyTicketAccount"
  | "requestErasureConfirmation"
  | "closeErasureRequest"
  | "executeErasure"
  | "retryErasureCleanup"
>;

type Run = <T>(fn: () => Promise<T>) => Promise<T | { ok: false; error: string }>;
type PendingKey = "link" | "confirm" | "scope" | "close" | "execute" | "retry";

function TemplateButton({ label, text, onTemplate }: { label: string; text: string; onTemplate: (t: string) => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => onTemplate(text)}>
      {/* CF6c ZB-20: la pega en el cuadro de respuesta (no al portapapeles): «Usar», no «Copiar». */}
      Usar plantilla «{label}»
    </Button>
  );
}

function SubTitle({ children }: { children: React.ReactNode }) {
  return <h3 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>{children}</h3>;
}

// ── «Ver alcance» ─────────────────────────────────────────────────────────────

/** C-SUP11 3: consultorio, «Se borra» / «Se conserva» y motivo. Sin nombres del paciente (`PublicErasureScope`). */
export function ErasureScopeTable({ scope }: { scope: PublicErasureScope }) {
  const rows = scopeRows(scope);
  if (scope.refusal) return <ErrorBox>{refusalText(scope.refusal)}</ErrorBox>;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {!scope.eraseRecords && <WarnBox>{RECORDS_OFF_NOTE}</WarnBox>}
      {rows.length === 0 ? (
        <p style={muted}>La cuenta no tiene fichas en ningún consultorio: se suprime solo la cuenta del portal.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <caption style={{ textAlign: "left", ...muted, paddingBottom: 6 }}>Fichas vinculadas a la cuenta, por consultorio</caption>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--navy-500)" }}>
                <th scope="col" style={{ padding: "6px 8px 6px 0", fontWeight: 600 }}>Consultorio</th>
                <th scope="col" style={{ padding: "6px 8px", fontWeight: 600 }}>Qué pasa</th>
                <th scope="col" style={{ padding: "6px 8px", fontWeight: 600 }}>Motivo</th>
                <th scope="col" style={{ padding: "6px 0 6px 8px", fontWeight: 600, whiteSpace: "nowrap" }}>Turnos</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} style={{ borderTop: "1px solid var(--navy-100)", verticalAlign: "top" }}>
                  <td style={{ padding: "8px 8px 8px 0", overflowWrap: "anywhere" }}>{r.tenantName}</td>
                  <td style={{ padding: 8 }}>
                    <Tag tone={r.verdict === "ERASE" ? "lime" : "soft"}>{r.verdictLabel}</Tag>
                  </td>
                  <td style={{ padding: 8 }}>
                    {r.reasons.length === 0 ? (
                      <span style={{ color: "var(--navy-500)" }}>Sin historia clínica ni cobros</span>
                    ) : (
                      <>
                        <span style={{ fontWeight: 600 }}>{r.kinds.join(" · ")}</span>
                        <ul style={{ margin: "4px 0 0", paddingLeft: 18, color: "var(--navy-700)" }}>
                          {r.reasons.map((t) => (
                            <li key={t}>{t}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </td>
                  <td style={{ padding: "8px 0 8px 8px", whiteSpace: "nowrap" }}>
                    {r.bookings}
                    {r.futureBookings > 0 && <span style={{ color: "var(--navy-500)" }}> ({r.futureBookings} por venir)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── «Suprimir» ────────────────────────────────────────────────────────────────

export type SuppressDone = {
  result: ErasureResult;
  already: boolean;
  authDeleted: boolean;
  noticeSent: boolean;
  /** CF6c ZG (ZA-3 (3)): la constancia a la bandeja de Plataforma salió (`false` = «Reintentar limpieza» la reintenta). */
  constancySent?: boolean;
};

/**
 * C-SUP11 4: el email de la cuenta tipeado (obligatorio, nunca precargado) → `useConfirm` → `executeErasure` por
 * `usePlatformAction`. El orden vive en `runSuppress` (puro, con test). Se ofrece solo con el pedido CONFIRMED y la vista
 * previa cargada (su `scopeHash` viaja como `expectedScopeHash`).
 */
export function SuppressPanel({
  requestId,
  scope,
  accountEmail,
  executeErasure,
  run,
  onDone,
  onFailure,
  pending,
  setPending,
}: {
  requestId: string;
  scope: PublicErasureScope;
  accountEmail: string;
  executeErasure: PrivacyCardActions["executeErasure"];
  run: Run;
  onDone: (d: SuppressDone) => void;
  onFailure: (f: ExecuteFailureView) => void;
  pending: PendingKey | null;
  setPending: (k: PendingKey | null) => void;
}) {
  const confirm = useConfirm();
  const [typed, setTyped] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const matches = typedEmailMatches(typed, accountEmail);

  async function onSuppress() {
    if (pending) return;
    setFieldError(null);
    // CF6c ZB-6 (W3-REV-2): «Suprimiendo…» recién con el «Suprimir» del diálogo (`onConfirmed`), no con el diálogo abierto.
    try {
      const out = await runSuppress({
        typedEmail: typed,
        accountEmail,
        ask: suppressConfirmAsk(scopeTotals(scope), scope.eraseRecords),
        confirm,
        onConfirmed: () => setPending("execute"),
        execute: () => run(() => executeErasure({ requestId, expectedScopeHash: scope.scopeHash, confirmEmail: typed })),
      });
      if (out.kind === "blocked") setFieldError(out.error);
      if (out.kind !== "done") return;
      const r = out.result;
      if (r.ok) onDone(r.data);
      else onFailure(executeFailureView(r));
    } catch {
      onFailure({ message: GENERIC_ERROR, archivedNote: null, reloadScope: false, offerStaffClose: false });
    } finally {
      setPending(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10, paddingTop: 4 }}>
      <SubTitle>Suprimir</SubTitle>
      <p style={muted}>
        Borra la cuenta del portal y su acceso{scope.eraseRecords ? ", y las fichas marcadas «Se borra»" : ""}. Las fichas que se
        conservan quedan en su consultorio, desvinculadas del portal. No se puede deshacer.
      </p>
      <FormField
        label="Para confirmar, escribí el email de la cuenta"
        name="confirmEmail"
        type="email"
        autoComplete="off"
        value={typed}
        onChange={(v) => {
          setTyped(v);
          setFieldError(null);
        }}
        // CF6c ZB-9 (W3-REV-5): «Suprimir» se apaga en silencio si no coincide; el hint dice cuál es (sin precargarlo).
        // (sin «Plataforma › Usuarios»: el ratchet [CF5-B3] pide el lugar como texto, `pathHintText`).
        hint="El de la cuenta del portal: puede no ser el del ticket. Si no lo tenés a mano, buscalo en Usuarios, en Plataforma."
        error={fieldError ?? undefined}
        disabled={pending !== null}
      />
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button
          type="button"
          onClick={() => void onSuppress()}
          disabled={pending !== null || !matches}
          busy={pending === "execute"}
          busyText="Suprimiendo…"
        >
          Suprimir
        </Button>
      </div>
    </div>
  );
}

// ── Resultado ─────────────────────────────────────────────────────────────────

/**
 * C-SUP11 5: el resultado en conteos y, si falta borrar el usuario de ingreso o mandar la constancia a la bandeja de
 * Plataforma (CF6c ZG, ZA-3 (3)), «Reintentar limpieza».
 */
export function ErasureResultView({
  result,
  authDeleted,
  noticeSent,
  platformNoticePending = false,
  executedAt,
  onRetry,
  retrying,
}: {
  result: ErasureResult | null;
  authDeleted: boolean;
  noticeSent: boolean;
  platformNoticePending?: boolean;
  executedAt: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  const s = result ? erasureResultSummary(result) : null;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <p style={body}>
        {executedAt ? `Supresión ejecutada el ${formatDateAR(executedAt, "compact")}.` : "Supresión ejecutada."}{" "}
        {noticeSent ? "Le mandamos el resultado al titular." : RECORD_RESULT_MAIL_FAILED}
      </p>
      {s && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13.5, color: "var(--navy-900)", lineHeight: 1.6 }}>
          <li>
            Fichas borradas: {s.erased} · fichas conservadas: {s.retained}
          </li>
          {s.erased > 0 && (
            <li>
              Turnos borrados: {s.bookingsDeleted} ({s.freedBookings} por venir, ya liberados)
            </li>
          )}
          {s.retainedBy.length > 0 && <li>Se conservaron por: {s.retainedBy.map((r) => `${r.text} (${r.n})`).join(", ")}</li>}
          {/* CF6c ZB-12: plurales («1 domicilios») y «avisos» → «notificaciones de la campana» («Avisos» es el push). */}
          <li>
            De la cuenta: {plural(s.account.addresses, "domicilio", "domicilios")},{" "}
            {plural(s.account.devices, "dispositivo con avisos", "dispositivos con avisos")} y{" "}
            {plural(s.account.linkRequests, "pedido de vínculo", "pedidos de vínculo")}
          </li>
          <li>
            Limpiamos: {plural(s.scrubbed.threads, "ticket", "tickets")},{" "}
            {plural(s.scrubbed.notifications, "notificación de la campana", "notificaciones de la campana")},{" "}
            {plural(s.scrubbed.emailLogs, "registro de mail", "registros de mail")},{" "}
            {plural(s.scrubbed.auditEvents, "registro de actividad", "registros de actividad")} y{" "}
            {plural(s.scrubbed.importRows, "fila de importación", "filas de importación")}
          </li>
        </ul>
      )}
      {(!authDeleted || platformNoticePending) && (
        <WarnBox>
          <div style={{ display: "grid", gap: 8 }}>
            {!authDeleted && <span>{AUTH_PENDING_COPY}</span>}
            {platformNoticePending && <span>{CONSTANCY_PENDING_COPY}</span>}
            <div>
              <Button type="button" onClick={onRetry} disabled={retrying} busy={retrying} busyText="Reintentando…">
                Reintentar limpieza
              </Button>
            </div>
          </div>
        </WarnBox>
      )}
    </div>
  );
}

// ── La tarjeta ────────────────────────────────────────────────────────────────

export function PrivacyErasureCard({
  data,
  actions,
  leadEmail,
  onTemplate,
  now,
}: {
  data: PrivacyCardData;
  actions: PrivacyCardActions;
  /** El email del ticket (el que escribió quien consultó): solo el valor inicial de «Buscar la cuenta». */
  leadEmail: string | null;
  /** Pega una plantilla en el cuadro de respuesta del hilo. */
  onTemplate: (text: string) => void;
  /** Para los tests (el plazo legal y el vencimiento del link dependen del día). */
  now?: Date;
}) {
  const runPlatform = usePlatformAction();
  const run: Run = runPlatform;
  const confirm = useConfirm();
  const toast = useToast();
  const [pending, setPending] = useState<PendingKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorExtra, setErrorExtra] = useState<{ noAccount?: boolean; otherThreadId?: string; staffClose?: boolean; archivedNote?: string }>({});
  const [email, setEmail] = useState(leadEmail ?? "");
  const [scope, setScope] = useState<PublicErasureScope | null>(null);
  const [closeReason, setCloseReason] = useState<ErasureCloseReason>("withdrawn");
  const [done, setDone] = useState<SuppressDone | null>(null);
  const [authDeletedNow, setAuthDeletedNow] = useState<boolean | null>(null);
  const [constancySentNow, setConstancySentNow] = useState<boolean | null>(null);

  const clock = now ?? new Date();
  const req = data.request;
  const stage = done ? "executed" : privacyCardStage(data);
  const live = isLiveStage(stage);
  const account = data.account;
  const deadline = erasureLegalDeadline(data.threadCreatedAt, clock);
  // CF6c ZB-7 (W3-REV-3): en CONFIRMED no se ofrece «El titular no confirmó». Si el pedido pasó a CONFIRMED con ese
  // motivo elegido, cae al primero válido (el `<select>` nunca muestra un valor fuera de sus opciones).
  const closeReasons = manualCloseReasons(stage);
  const effectiveCloseReason = closeReasons.includes(closeReason) ? closeReason : closeReasons[0];

  function clearError() {
    setError(null);
    setErrorExtra({});
  }

  async function guarded(key: PendingKey, fn: () => Promise<void>) {
    if (pending) return;
    setPending(key);
    clearError();
    try {
      await fn();
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setPending(null);
    }
  }

  const onLink = () =>
    guarded("link", async () => {
      const r = await run(() => actions.linkPrivacyTicketAccount({ threadId: data.threadId, email }));
      if (!r.ok) {
        setError(r.error);
        const code = "code" in r ? r.code : null;
        setErrorExtra({
          noAccount: code === "no_account",
          otherThreadId: "otherThreadId" in r && typeof r.otherThreadId === "string" ? r.otherThreadId : undefined,
        });
        return;
      }
      if (r.data.status === "CLOSED") toast.warning("Es una cuenta del equipo", { description: STAFF_ACCOUNT_COPY, duration: 0 });
      else if (r.data.already) toast.info("Ese pedido ya estaba abierto");
      else toast.success("Cuenta encontrada: pedido abierto");
    });

  const onRequestConfirm = () =>
    guarded("confirm", async () => {
      if (!req) return;
      const r = await run(() => actions.requestErasureConfirmation({ requestId: req.id }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.data.mail === "sent") toast.success("Le mandamos el link a la casilla de la cuenta");
      else toast.warning("El envío se registró pero el mail no salió", { description: "Probá reenviar el link en un minuto.", duration: 0 });
    });

  const onScope = () =>
    guarded("scope", async () => {
      if (!req) return;
      const r = await run(() => actions.getErasureScope({ requestId: req.id }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setScope(r.data);
    });

  async function onClose(reason: ErasureCloseReason) {
    if (pending || !req) return;
    const ok = await confirm({
      title: "¿Cerrar el pedido de supresión?",
      // ZB-7: cerrar no restaura la cuenta archivada (p. ej. un CONFIRMED del portal): el confirm lo dice.
      message: `Motivo: ${CLOSE_REASON_LABEL[reason]}. El pedido queda como constancia y no se suprime nada. El ticket sigue abierto hasta que lo marques resuelto.${data.account?.archived ? ` ${CLOSE_ARCHIVED_NOTE}` : ""}`,
      confirmLabel: "Cerrar pedido",
      cancelLabel: "Volver",
    });
    if (!ok) return;
    await guarded("close", async () => {
      const r = await run(() => actions.closeErasureRequest({ requestId: req.id, reason }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      toast.success(r.data.changed ? "Pedido cerrado" : "El pedido ya estaba cerrado");
    });
  }

  const onRetry = () =>
    guarded("retry", async () => {
      if (!req) return;
      const r = await run(() => actions.retryErasureCleanup({ requestId: req.id }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      // CF6c ZG (ZA-3 (3)): el reintento cubre el acceso Y la constancia; el toast dice lo que de verdad faltaba.
      const authBefore = authDeletedNow ?? done?.authDeleted ?? req.authDeleted ?? true;
      setAuthDeletedNow(r.data.authDeleted);
      setConstancySentNow(r.data.constancySent);
      if (!r.data.authDeleted) setError("Todavía no pudimos borrar el acceso. Probá de nuevo en unos minutos.");
      else if (!r.data.constancySent) setError("Todavía no pudimos mandar la constancia. Probá de nuevo en unos minutos.");
      else toast.success(authBefore ? "Listo: se mandó la constancia" : "Listo: se borró el acceso");
    });

  function onExecuteFailure(f: ExecuteFailureView) {
    setError(f.message);
    setErrorExtra({ staffClose: f.offerStaffClose, archivedNote: f.archivedNote ?? undefined });
    if (f.reloadScope) setScope(null);
  }

  function onExecuteDone(d: SuppressDone) {
    setDone(d);
    if (d.already) toast.info("Esta supresión ya se había ejecutado");
    else toast.success("Supresión ejecutada");
  }

  const ack = ackTemplate(dayLabel(deadline.dueKey));
  const staffRefused = !!account?.refusal && account.refusal !== "not_found";
  const canSuppress = canOfferSuppress({ stage, account, scope });

  return (
    <Card style={{ padding: 20, display: "grid", gap: 14 }} aria-labelledby="privacy-erasure-title">
      <div style={{ display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <h2 id="privacy-erasure-title" className="k-display" style={{ fontSize: 18, margin: 0 }}>
          Supresión de datos
        </h2>
        <Tag tone={stage === "confirmed" ? "lime" : stage === "executed" || stage === "closed" ? "soft" : "sky"}>{STAGE_LABEL[stage]}</Tag>
      </div>

      {(stage === "none" || live) && (
        <div style={{ display: "grid", gap: 6 }}>
          <p style={{ ...body, fontWeight: 600, color: deadline.overdue ? "var(--danger-fg)" : "var(--navy-900)" }} data-legal-deadline={deadline.dueKey}>
            {legalDeadlineText(deadline)}
          </p>
          <p style={muted}>{LEGAL_DEADLINE_HINT}</p>
          <div>
            <TemplateButton label={TEMPLATE_LABEL.ack} text={ack} onTemplate={onTemplate} />
          </div>
        </div>
      )}

      {data.previousRequests > 0 && (
        <p style={muted}>
          {data.previousRequests === 1 ? "Hubo 1 pedido anterior" : `Hubo ${data.previousRequests} pedidos anteriores`} en este ticket.
        </p>
      )}

      {/* ── Ejecutado ── */}
      {stage === "executed" && (
        <ErasureResultView
          result={done?.result ?? req?.result ?? null}
          authDeleted={authDeletedNow ?? done?.authDeleted ?? req?.authDeleted ?? true}
          noticeSent={done?.noticeSent ?? req?.noticeSent ?? false}
          platformNoticePending={(constancySentNow ?? done?.constancySent ?? (req?.status === "EXECUTED" ? req.constancySent : undefined)) === false}
          executedAt={req?.executedAt ?? null}
          onRetry={() => void onRetry()}
          retrying={pending === "retry"}
        />
      )}

      {/* ── Cerrado ── */}
      {stage === "closed" && req && (
        <div style={{ display: "grid", gap: 8 }}>
          <p style={body}>
            Cerrado{req.closedAt ? ` el ${formatDateAR(req.closedAt, "compact")}` : ""}
            {req.closeReason ? `: ${CLOSE_REASON_LABEL[req.closeReason]}.` : "."}
          </p>
          {req.closeReason === "staff_account" && (
            <>
              <ErrorBox>{STAFF_ACCOUNT_COPY}</ErrorBox>
              <div>
                <TemplateButton label={TEMPLATE_LABEL.staffAccount} text={REPLY_TEMPLATES.staffAccount} onTemplate={onTemplate} />
              </div>
            </>
          )}
          {(req.closeReason === "not_confirmed" || req.closeReason === "expired") && (
            <div>
              <TemplateButton label={TEMPLATE_LABEL.notConfirmed} text={REPLY_TEMPLATES.notConfirmed} onTemplate={onTemplate} />
            </div>
          )}
        </div>
      )}

      {/* ── 1. Buscar la cuenta (sin pedido, o para abrir otro después de uno cerrado) ── */}
      {(stage === "none" || stage === "closed") && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void onLink();
          }}
          style={{ display: "grid", gap: 10 }}
        >
          <SubTitle>{stage === "closed" ? "Abrir un pedido nuevo" : "Buscar la cuenta"}</SubTitle>
          <FormField
            label="Email de la cuenta del portal"
            name="accountEmail"
            type="email"
            autoComplete="off"
            value={email}
            onChange={setEmail}
            hint="Arranca con el email del ticket; podés buscar por otro. El link de confirmación va siempre a la casilla de la cuenta, no a este email."
            disabled={pending !== null}
          />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <Button type="submit" disabled={pending !== null || email.trim() === ""} busy={pending === "link"} busyText="Buscando…">
              Buscar la cuenta
            </Button>
          </div>
        </form>
      )}

      {/* ── Pedido vivo: la cuenta ── */}
      {live && req && (
        <div style={{ display: "grid", gap: 10 }}>
          {!account ? (
            <ErrorBox>No encontramos la cuenta de este pedido. Cerralo y, si hace falta, abrí uno nuevo.</ErrorBox>
          ) : staffRefused ? (
            <>
              <ErrorBox>{STAFF_ACCOUNT_COPY}</ErrorBox>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button
                  type="button"
                  onClick={() => void onClose("staff_account")}
                  disabled={pending !== null}
                  busy={pending === "close"}
                  busyText="Cerrando…"
                >
                  Cerrar como cuenta del equipo
                </Button>
                <TemplateButton label={TEMPLATE_LABEL.staffAccount} text={REPLY_TEMPLATES.staffAccount} onTemplate={onTemplate} />
              </div>
            </>
          ) : stage !== "confirmed" ? (
            <p style={body}>
              El link de confirmación va a la casilla de la cuenta: <strong style={{ overflowWrap: "anywhere" }}>{account.email}</strong>
            </p>
          ) : null}

          {/* ── 2. Pedir confirmación al titular ── */}
          {stage === "open" && account && !staffRefused && (
            <div>
              <Button type="button" onClick={() => void onRequestConfirm()} disabled={pending !== null} busy={pending === "confirm"} busyText="Mandando…">
                Pedir confirmación al titular
              </Button>
            </div>
          )}
          {stage === "awaiting" &&
            (() => {
              const cs = confirmState(req, clock);
              return (
                <div style={{ display: "grid", gap: 8 }}>
                  <p style={body}>{confirmStatusText(cs)}</p>
                  {cs.expired && <WarnBox>El link venció sin que el titular confirmara.</WarnBox>}
                  {account && !staffRefused && (
                    <div>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => void onRequestConfirm()}
                        disabled={pending !== null || cs.sendsLeft === 0}
                        busy={pending === "confirm"}
                        busyText="Mandando…"
                      >
                        Reenviar el link
                      </Button>
                    </div>
                  )}
                </div>
              );
            })()}
          {stage === "confirmed" && (
            <div style={{ display: "grid", gap: 8 }}>
              {identityText(req) && <p style={body}>{identityText(req)}</p>}
              {req.confirmedAt && <p style={muted}>Confirmado el {formatDateAR(req.confirmedAt, "compact")}.</p>}
              {/* CF6c ZB-11 (W3-REV-9): sin intento previo «probá de nuevo» no aplica; ARCHIVED_AWAITING_COPY queda para `archivedNote`. */}
              {data.archivedAwaitingErasure && <WarnBox>{ARCHIVED_BY_PLATFORM_COPY}</WarnBox>}
            </div>
          )}

          {/* ── 3. Ver alcance ── */}
          {account && !staffRefused && (
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
                <SubTitle>Alcance</SubTitle>
                <Button type="button" variant="ghost" size="sm" onClick={() => void onScope()} disabled={pending !== null} busy={pending === "scope"} busyText="Cargando…">
                  {scope ? "Volver a cargar el alcance" : "Ver alcance"}
                </Button>
              </div>
              {scope ? (
                <ErasureScopeTable scope={scope} />
              ) : (
                <p style={muted}>
                  {stage === "confirmed"
                    ? "Mirá el alcance antes de suprimir: «Suprimir» usa esta vista previa y se frena si cambió."
                    : "Qué fichas se borrarían y cuáles se conservan, por consultorio."}
                </p>
              )}
            </div>
          )}

          {/* ── 4. Suprimir (solo CONFIRMED, con la vista previa cargada) ── */}
          {canSuppress && account && scope && (
            <SuppressPanel
              requestId={req.id}
              scope={scope}
              accountEmail={account.email}
              executeErasure={actions.executeErasure}
              run={run}
              onDone={onExecuteDone}
              onFailure={onExecuteFailure}
              pending={pending}
              setPending={setPending}
            />
          )}

          {/* ── Cerrar el pedido ── */}
          {!staffRefused && (
            <div style={{ display: "grid", gap: 8, paddingTop: 6, borderTop: "1px solid var(--navy-100)" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                <div style={{ flex: "1 1 220px" }}>
                  <FormField
                    as="select"
                    label="Cerrar el pedido sin suprimir"
                    name="closeReason"
                    value={effectiveCloseReason}
                    onChange={(v) => setCloseReason(v as ErasureCloseReason)}
                    options={closeReasons.map((r) => ({ value: r, label: CLOSE_REASON_LABEL[r] }))}
                    disabled={pending !== null}
                  />
                </div>
                <Button type="button" variant="ghost" onClick={() => void onClose(effectiveCloseReason)} disabled={pending !== null} busy={pending === "close"} busyText="Cerrando…">
                  Cerrar pedido
                </Button>
              </div>
              {stage === "awaiting" && (
                <div>
                  <TemplateButton label={TEMPLATE_LABEL.notConfirmed} text={REPLY_TEMPLATES.notConfirmed} onTemplate={onTemplate} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div style={{ display: "grid", gap: 8 }}>
          <ErrorBox>
            {error}
            {errorExtra.archivedNote && <> {errorExtra.archivedNote}</>}
          </ErrorBox>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {errorExtra.noAccount && <TemplateButton label={TEMPLATE_LABEL.noAccount} text={REPLY_TEMPLATES.noAccount} onTemplate={onTemplate} />}
            {errorExtra.otherThreadId && (
              <Link
                href={`${INBOX_PATH}/${errorExtra.otherThreadId}`}
                style={{ fontSize: 13, color: "var(--sky-700)", display: "inline-flex", alignItems: "center", minHeight: 44 }}
              >
                Ver el otro ticket
              </Link>
            )}
            {errorExtra.staffClose && req && (
              <Button type="button" onClick={() => void onClose("staff_account")} disabled={pending !== null} busy={pending === "close"} busyText="Cerrando…">
                Cerrar como cuenta del equipo
              </Button>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}
