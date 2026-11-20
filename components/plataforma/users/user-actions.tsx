"use client";

/**
 * Acciones del detalle de un usuario de /plataforma (BO3-D). Cada una llama a su action de `lib/platform-users.ts`
 * (que hace `requirePlatformAdmin` + zod + audit) y después `router.refresh()`: el detalle es un server component
 * y se vuelve a leer entero.
 *
 * - Link de acceso: si el mail salió, solo «Le mandamos el mail» (el superadmin no ve una credencial de un clic de
 *   otra persona); si no salió, la caja con el link copiable que devuelve el server.
 * - Deshabilitar: Modal con motivo opcional. Habilitar: `useConfirm`. Si Auth no sincronizó el bloqueo, aviso
 *   persistente con «Reintentá» (el server lo hace idempotente). A uno mismo no se ofrece (el server igual lo
 *   rechaza con «No podés deshabilitarte a vos mismo»).
 * - Superadmin: Modal que exige tipear el email exacto (hasta BO4/MFA, `confirmEmail` en el server).
 * - Sincronizar email: solo si Auth respondió y difiere.
 * - Resetear la 2FA (PL-2a): `useConfirm` (riesgo high: con MFA en enforce pide el código otra vez). A uno mismo no se
 *   ofrece (lo cambia desde Seguridad de la cuenta, con step-up). Si quedó un factor en el servicio de acceso, aviso
 *   con «Reintentá» (el server es idempotente).
 * - Cuenta archivada (BC4, C-ARC8 / D-ARC-14): «Eliminar mi cuenta» del portal ARCHIVA la cuenta (deshabilitada por
 *   CHECK) y solo Plataforma la restaura, a pedido. Con `archive` (de `getPlatformAccountArchive`, lo lee la página), el
 *   bloque de deshabilitar se reemplaza por «Cuenta archivada · Restaurar cuenta» (`restorePortalAccount`): «Habilitar»
 *   sobre una archivada el server lo rechaza (`ARCHIVE_COPY.accountRestoreFirst`) porque dejaría la cuenta a medias
 *   (sin domicilios ni fichas re-vinculadas). PHI: de las fichas, solo cuántas; nunca de qué consultorio.
 * - Archivar la cuenta del portal (CF6c SUP-UI-USR, C-SUP10 / C-SUP11): el espejo de «Restaurar cuenta», a pedido del
 *   titular (formulario de privacidad). Solo para cuentas del portal vivas (`canOfferPortalArchive`: el mismo corte que
 *   el núcleo); `useConfirm` antes de `usePlatformSave` (`user.disable`, high) y el rechazo del server inline. Al volver
 *   la página con `archive`, el bloque cede su lugar a «Cuenta archivada · Restaurar cuenta».
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { FormField } from "@/components/ui/form-field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
// BO4: todas las actions de usuarios pasan por `runPlatform` (rate limit legible; deshabilitar y superadmin son
// riesgo high y, con MFA en enforce, piden el código otra vez).
import { usePlatformAction } from "@/components/plataforma/reauth-modal";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import type { SaveAction, SaveOutcome } from "@/hooks/use-save-action";
import {
  archivePortalAccount,
  resetPlatformUserTwoFactor,
  restorePortalAccount,
  sendPlatformAccessLink,
  setPlatformSuperadmin,
  setPlatformUserDisabled,
} from "@/lib/platform-users";
import type { PlatformAccessLinkResult, PlatformUserDetail } from "@/lib/platform-health-logic";
// Solo el tipo: `lib/platform-users-read.ts` es `server-only` (el import de tipo se borra al compilar).
import type { PlatformAccountArchive } from "@/lib/platform-users-read";
import { BRAND_NAME } from "@/lib/brand";
// ARC-PERF-2: el hook vive aparte para que Salud no arrastre este archivo entero.
import { useSyncEmail } from "@/components/plataforma/users/use-sync-email";
import {
  accessLinkBlockReason,
  accessLinkMessage,
  ARCHIVED_ACCOUNT_FIRST,
  canOfferEmailSync,
  canOfferPortalArchive,
  formatDateTimeAR,
  ONE_TIME_LINK_COPY,
  portalArchiveConfirm,
  portalArchiveToast,
  superadminConfirmReady,
  superadminCopy,
  toggleMessage,
  type ResultMessage,
} from "@/components/plataforma/users/users-logic";

const GENERIC_ERROR = "Probá de nuevo en unos minutos.";
const REASON_MAX = 500;

const boxTone: Record<ResultMessage["tone"], React.CSSProperties> = {
  success: { background: "rgba(124,184,40,0.10)", borderColor: "rgba(124,184,40,0.35)" },
  info: { background: "rgba(56,150,220,0.08)", borderColor: "rgba(56,150,220,0.3)" },
  warning: { background: "rgba(217,130,0,0.10)", borderColor: "rgba(217,130,0,0.35)" },
};

function ResultBox({ msg, children }: { msg: ResultMessage; children?: React.ReactNode }) {
  return (
    <div
      role="status"
      style={{ border: "1px solid", borderRadius: 14, padding: "10px 12px", fontSize: 13, color: "var(--navy-700)", ...boxTone[msg.tone] }}
    >
      <strong style={{ color: "var(--navy-900)" }}>{msg.title}</strong>
      {msg.description && <div style={{ marginTop: 4, lineHeight: 1.45 }}>{msg.description}</div>}
      {children}
    </div>
  );
}

function ErrorText({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" style={{ fontSize: 12.5, color: "var(--danger-fg)", lineHeight: 1.4 }}>
      {children}
    </div>
  );
}

/** Link copiable (solo cuando el mail no salió), con el aviso de credencial y vencimiento (BO-Z B3). */
export function CopyLinkBox({ url }: { url: string }) {
  const toast = useToast();
  return (
    <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          readOnly
          value={url}
          aria-label="Link de acceso"
          onFocus={(e) => e.currentTarget.select()}
          style={{
            flex: "1 1 200px",
            minWidth: 0,
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid rgba(15,30,51,0.12)",
            background: "#fff",
            fontSize: 12,
            fontFamily: "var(--font-mono)",
            color: "var(--navy-900)",
          }}
        />
        <Button
          type="button"
          variant="ghost"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              toast.success("Link copiado");
            } catch {
              toast.error("No se pudo copiar", { description: "Seleccioná el link y copialo a mano." });
            }
          }}
        >
          Copiar
        </Button>
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.45, color: "var(--navy-700)" }}>{ONE_TIME_LINK_COPY}</div>
    </div>
  );
}

// ── Link de acceso ────────────────────────────────────────────────────────────

function AccessLinkAction({ user, archived }: { user: PlatformUserDetail; archived: boolean }) {
  const toast = useToast();
  const runPlatform = usePlatformAction();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PlatformAccessLinkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const block = accessLinkBlockReason({ ...user, archived });

  async function onSend() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await runPlatform(() => sendPlatformAccessLink({ userId: user.id }));
      if (r.ok) {
        setResult(r.data);
        if (r.data.emailSent) toast.success("Le mandamos el mail");
      } else {
        setError(r.error);
      }
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ActionBlock
      title="Link de acceso"
      hint="Le manda un mail para activar la cuenta o elegir una contraseña nueva."
      action={
        <Button variant="ghost" onClick={onSend} disabled={busy || block !== null} busy={busy} busyText="Mandando…">
          Mandar link de acceso
        </Button>
      }
    >
      {block && <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{block}</div>}
      {error && <ErrorText>{error}</ErrorText>}
      {result && <ResultBox msg={accessLinkMessage(result)}>{result.copyUrl && <CopyLinkBox url={result.copyUrl} />}</ResultBox>}
    </ActionBlock>
  );
}

// ── Deshabilitar / habilitar ─────────────────────────────────────────────────

function DisableAction({ user, isSelf }: { user: PlatformUserDetail; isSelf: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const runPlatform = usePlatformAction();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Aviso persistente si la base quedó bien pero Auth no: con qué valor reintentar.
  const [pendingSync, setPendingSync] = useState<{ disabled: boolean; msg: ResultMessage } | null>(null);
  // [GA-LOAD-PLT] Qué botón disparó `run` («Habilitar» o «Reintentá»): la A4 va solo en ese.
  const [retrying, setRetrying] = useState(false);

  async function run(disabled: boolean, why?: string, retry = false): Promise<boolean> {
    setRetrying(retry);
    setBusy(true);
    setError(null);
    try {
      const r = await runPlatform(() => setPlatformUserDisabled({ userId: user.id, disabled, ...(why ? { reason: why } : {}) }));
      if (!r.ok) {
        setError(r.error);
        return false;
      }
      const msg = toggleMessage(r.data, disabled);
      if (!r.data.authSynced) {
        setPendingSync({ disabled, msg });
      } else {
        setPendingSync(null);
        if (msg.tone === "success") toast.success(msg.title);
        else toast.info(msg.title);
      }
      return true;
    } catch {
      setError(GENERIC_ERROR);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onEnable() {
    const ok = await confirm({
      title: "¿Habilitar a este usuario?",
      message: "Vuelve a poder entrar con su cuenta a los consultorios donde tiene acceso.",
      confirmLabel: "Habilitar",
    });
    if (ok) await run(false);
  }

  async function onDisableSubmit(e: React.FormEvent) {
    e.preventDefault();
    const done = await run(true, reason.trim() || undefined);
    if (done) {
      setOpen(false);
      setReason("");
    }
  }

  return (
    <ActionBlock
      title={user.disabled ? "Usuario deshabilitado" : "Habilitado"}
      hint={
        user.disabled
          ? user.disabledReason
            ? `Motivo: ${user.disabledReason}`
            : `No puede entrar a ${BRAND_NAME}.`
          : `Deshabilitarlo le corta el acceso a todo ${BRAND_NAME}, en todos sus consultorios.`
      }
      action={
        user.disabled ? (
          <Button variant="ghost" onClick={onEnable} disabled={busy} busy={busy && !retrying}>
            Habilitar
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => setOpen(true)} disabled={busy || isSelf}>
            Deshabilitar
          </Button>
        )
      }
    >
      {isSelf && !user.disabled && <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>No podés deshabilitarte a vos mismo.</div>}
      {error && !open && <ErrorText>{error}</ErrorText>}
      {pendingSync && (
        <ResultBox msg={pendingSync.msg}>
          <div style={{ marginTop: 8 }}>
            <Button variant="ghost" onClick={() => run(pendingSync.disabled, undefined, true)} disabled={busy} busy={busy && retrying} busyText="Reintentando…">
              Reintentá
            </Button>
          </div>
        </ResultBox>
      )}
      <Modal
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title="Deshabilitar usuario"
        description={`${user.email} no va a poder entrar a ${BRAND_NAME} en ningún consultorio hasta que lo habilites.`}
      >
        <form onSubmit={onDisableSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <FormField
            as="textarea"
            label="Motivo (opcional)"
            value={reason}
            onChange={(v) => setReason(v.slice(0, REASON_MAX))}
            placeholder="Ej.: dejó de trabajar en el consultorio"
            rows={3}
          />
          {error && <ErrorText>{error}</ErrorText>}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" disabled={busy} busy={busy}>
              {busy ? "Deshabilitando…" : "Deshabilitar"}
            </Button>
          </div>
        </form>
      </Modal>
    </ActionBlock>
  );
}

// ── Cuenta del paciente archivada (BC4, C-ARC8) ──────────────────────────────

const fichas = (n: number) => `${n} ficha${n === 1 ? "" : "s"}`;

/** Bajada del bloque «Cuenta archivada»: quién la archivó, cuándo (hora AR) y cuántas fichas se re-vincularían. */
export function accountArchiveHint(a: PlatformAccountArchive): string {
  const when = formatDateTimeAR(a.archivedAt);
  const who =
    a.reason === "portal_self"
      ? `La dio de baja desde el portal el ${when}.`
      : a.reason === "platform"
        ? `La archivó Plataforma el ${when}.`
        : `Archivada el ${when}.`;
  const count =
    a.unlinkedCount > 0 ? `${fichas(a.unlinkedCount)} para volver a vincular.` : "Sin fichas para volver a vincular.";
  return `${who} No puede entrar al portal. ${count}`;
}

/** Toast de «Restaurar cuenta» con lo que devolvió `restorePortalAccount` (solo conteos). */
export function restoreAccountToast(d: { relinked: number; skipped: number }): { title: string; description: string } {
  const relinked =
    d.relinked === 0
      ? d.skipped === 0
        ? "No había fichas para volver a vincular."
        : ""
      : d.relinked === 1
        ? "Se volvió a vincular 1 ficha."
        : `Se volvieron a vincular ${d.relinked} fichas.`;
  const skipped =
    d.skipped > 0
      ? // ZB-10 (d): era «1 no se pudieron vincular».
        `${d.skipped === 1 ? "1 no se pudo vincular" : `${d.skipped} no se pudieron vincular`}: en ese consultorio ya tiene otra ficha vinculada o la ficha está archivada.`
      : "";
  return { title: "Cuenta restaurada", description: [relinked, skipped].filter(Boolean).join(" ") };
}

export const RESTORE_ACCOUNT_CONFIRM = {
  title: "¿Restaurar la cuenta?",
  message:
    "Vuelve a poder entrar al portal, recupera los domicilios que tenía y se vuelven a vincular sus fichas donde se pueda. Hacelo solo si confirmaste que es la persona quien lo pide.",
  confirmLabel: "Restaurar cuenta",
} as const;

function AccountArchiveAction({ user, archive }: { user: PlatformUserDetail; archive: PlatformAccountArchive }) {
  // Sin `router.refresh()`: la action ya hace `revalidatePath("/plataforma", "layout")` y la página vuelve sin archivo.
  const confirm = useConfirm();
  const save = usePlatformSave();

  async function onRestore() {
    // El confirm va ANTES de `save.run` (nunca adentro de la transition del hook).
    const ok = await confirm(RESTORE_ACCOUNT_CONFIRM);
    if (!ok) return;
    await save.run(() => restorePortalAccount({ userId: user.id }), {
      key: "restoreAccount",
      success: restoreAccountToast,
      errorTitle: "No se pudo restaurar",
    });
  }

  return (
    <ActionBlock
      title="Cuenta archivada"
      hint={accountArchiveHint(archive)}
      action={
        <Button variant="ghost" onClick={onRestore} disabled={save.busy} busy={save.isBusy("restoreAccount")} busyText="Restaurando…">
          Restaurar cuenta
        </Button>
      }
    />
  );
}

// ── Archivar la cuenta del portal a pedido (CF6c SUP-UI-USR, C-SUP10 / C-SUP11) ─────

const PORTAL_ARCHIVE_SAVE = {
  key: "archiveAccount",
  success: portalArchiveToast,
  errorTitle: "No se pudo archivar",
  // Inline y no toast: el rechazo del núcleo (cuenta del equipo, ya archivada, no encontrada) es el porqué de que no se
  // pueda, y tiene que quedar a la vista al lado del botón, como «Deshabilitar».
  errorTo: "inline",
} as const;

/**
 * El flujo de «Archivar cuenta» (exportado para el test, que lo corre sobre el núcleo real `runSave`): confirmar ANTES
 * de `run` (la regla de `useSaveAction`: nunca un diálogo adentro de la transition, CF5-ZF6) y recién ahí la action.
 * `run` = `save.run` de `usePlatformSave` (riesgo high: re-verificación de Plataforma + step-up). Cancelar = null.
 */
export async function archivePortalAccountWithConfirm({
  confirm,
  run,
  userId,
  disabled,
}: {
  confirm: (o: ReturnType<typeof portalArchiveConfirm>) => Promise<boolean>;
  run: SaveAction["run"];
  userId: string;
  disabled: boolean;
}): Promise<SaveOutcome<{ unlinked: number }> | null> {
  const ok = await confirm(portalArchiveConfirm(disabled));
  if (!ok) return null;
  return run(() => archivePortalAccount({ userId }), PORTAL_ARCHIVE_SAVE);
}

/** Presentacional (exportado para el render test): el bloque con su botón y el error del server debajo. */
export function PortalArchiveBlock({
  busy,
  pending,
  error,
  onArchive,
}: {
  busy: boolean;
  pending: boolean;
  error: string | null;
  onArchive: () => void;
}) {
  return (
    <ActionBlock
      title="Archivar cuenta del portal"
      // Sin «Restaurar cuenta» en la bajada: ese texto es el del bloque de la cuenta ya archivada (`[ARC-U-PLAT2]`); el
      // cómo se deshace lo dice el confirm.
      hint="Si la persona pidió la baja de su cuenta (por el formulario de privacidad), la archivás desde acá: pierde el acceso al portal y le avisamos por mail. Se puede deshacer."
      action={
        <Button variant="ghost" onClick={onArchive} disabled={busy} busy={pending} busyText="Archivando…">
          Archivar cuenta
        </Button>
      }
    >
      {error && <ErrorText>{error}</ErrorText>}
    </ActionBlock>
  );
}

function PortalArchiveAction({ user }: { user: PlatformUserDetail }) {
  // Sin `router.refresh()`: la action hace `revalidatePath("/plataforma", "layout")` y la página vuelve con `archive`,
  // que reemplaza este bloque por «Cuenta archivada · Restaurar cuenta» (ida y vuelta, QA C.7 (11)).
  const confirm = useConfirm();
  const save = usePlatformSave();
  return (
    <PortalArchiveBlock
      busy={save.busy}
      pending={save.isBusy(PORTAL_ARCHIVE_SAVE.key)}
      error={save.error}
      onArchive={() => void archivePortalAccountWithConfirm({ confirm, run: save.run, userId: user.id, disabled: user.disabled })}
    />
  );
}

// ── Superadmin ────────────────────────────────────────────────────────────────

/**
 * Formulario del Modal de superadmin. Exportado para el render test: el botón de confirmar queda deshabilitado
 * hasta que el email tipeado coincide (el server lo vuelve a exigir).
 */
export function SuperadminForm({
  email,
  grant,
  busy,
  error,
  initialTyped = "",
  onCancel,
  onConfirm,
}: {
  email: string;
  grant: boolean;
  busy: boolean;
  error: string | null;
  initialTyped?: string;
  onCancel: () => void;
  onConfirm: (typed: string) => void;
}) {
  const [typed, setTyped] = useState(initialTyped);
  const ready = superadminConfirmReady(typed, email);
  const copy = superadminCopy(grant);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) onConfirm(typed);
      }}
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
    >
      <FormField
        label={`Escribí ${email}`}
        name="confirmEmail"
        type="email"
        value={typed}
        onChange={setTyped}
        placeholder={email}
        autoFocus
      />
      {error && <ErrorText>{error}</ErrorText>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={!ready || busy} busy={busy} data-testid="superadmin-confirm">
          {busy ? "Guardando…" : copy.confirmLabel}
        </Button>
      </div>
    </form>
  );
}

function SuperadminAction({ user, archived }: { user: PlatformUserDetail; archived: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const runPlatform = usePlatformAction();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Remonta el form en cada apertura: el email tipeado no queda de la vez anterior.
  const [formKey, setFormKey] = useState(0);
  const grant = !user.isPlatformAdmin;
  const copy = superadminCopy(grant);

  async function onConfirm(typed: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await runPlatform(() => setPlatformSuperadmin({ userId: user.id, grant, confirmEmail: typed }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setOpen(false);
      if (r.data.changed) toast.success(grant ? "Ahora tiene acceso a Plataforma" : "Ya no tiene acceso a Plataforma");
      else toast.info(grant ? "Ya tenía acceso a Plataforma" : "Ya no tenía acceso a Plataforma");
      // PF1.2 (C-PF4): con cambio, la action revalida `/plataforma` y su respuesta ya trae el detalle nuevo.
      // refresh-ok: sin cambio no revalida, y la pantalla que ofrecía el cambio estaba vieja.
      if (!r.data.changed) router.refresh();
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ActionBlock
      title={user.isPlatformAdmin ? "Tiene acceso a Plataforma" : "Sin acceso a Plataforma"}
      hint={user.isPlatformAdmin ? "Es superadmin: ve y cambia todos los consultorios." : `Plataforma es solo para el equipo de ${BRAND_NAME}.`}
      action={
        <Button
          variant="ghost"
          onClick={() => {
            setError(null);
            setFormKey((k) => k + 1);
            setOpen(true);
          }}
          disabled={grant && user.disabled}
        >
          {grant ? "Dar acceso a Plataforma" : "Quitar acceso a Plataforma"}
        </Button>
      }
    >
      {grant && user.disabled && (
        <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>
          {/* ZB-10 (b): una cuenta archivada no se habilita, se restaura. */}
          {archived ? ARCHIVED_ACCOUNT_FIRST : "Habilitalo antes de darle acceso."}
        </div>
      )}
      <Modal
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        title={copy.title}
        description={copy.description}
      >
        <SuperadminForm
          key={formKey}
          email={user.email}
          grant={grant}
          busy={busy}
          error={error}
          onCancel={() => setOpen(false)}
          onConfirm={onConfirm}
        />
      </Modal>
    </ActionBlock>
  );
}

// ── Sincronizar email ─────────────────────────────────────────────────────────

function SyncEmailAction({ user }: { user: PlatformUserDetail }) {
  const syncEmail = useSyncEmail();
  const [busy, setBusy] = useState(false);
  if (!canOfferEmailSync(user.auth) || user.auth.status !== "ok") return null;
  const authEmail = user.auth.email;
  return (
    <ActionBlock
      title="Email distinto"
      hint={`El perfil dice ${user.email} y su cuenta de acceso dice ${authEmail ?? "—"}. Se copia el de la cuenta, que es con el que entra.`}
      action={
        <Button
          variant="ghost"
          disabled={busy}
          busy={busy}
          onClick={async () => {
            setBusy(true);
            await syncEmail({ userId: user.id, profileEmail: user.email, authEmail });
            setBusy(false);
          }}
        >
          Sincronizar email con Auth
        </Button>
      }
    />
  );
}

// ── Resetear la verificación en dos pasos (PL-2a) ─────────────────────────────

function TwoFactorResetAction({ user, isSelf }: { user: PlatformUserDetail; isSelf: boolean }) {
  // Sin `router.refresh()`: la action ya hace `revalidatePath("/plataforma", "layout")` (PF-0d).
  const confirm = useConfirm();
  const toast = useToast();
  const runPlatform = usePlatformAction();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingSync, setPendingSync] = useState(false);
  // PL-Z (FX2): el server ya rechaza resetear la 2FA de otro superadmin (`resetPlatformUserTwoFactor`,
  // RESET_OTHER_ADMIN); acá se deshabilita de entrada con el porqué en vez de dejar que choque al confirmar.
  const otherAdmin = !isSelf && user.isPlatformAdmin;
  // [GA-LOAD-PLT] `run(false)` es el «Reintentá»: la A4 va en el botón que se tocó, no en los dos.
  const [retrying, setRetrying] = useState(false);

  async function run(ask: boolean) {
    if (ask) {
      const ok = await confirm({
        title: "¿Resetear la verificación en dos pasos?",
        message: `${user.fullName?.trim() || "Esta persona"} va a poder entrar solo con su contraseña hasta que la vuelva a activar. Se borran su app de autenticación, el código por email y sus códigos de recuperación, se cierran sus sesiones y le avisamos por mail. Hacelo solo si confirmaste que es ella quien lo pide.`,
        confirmLabel: "Resetear",
        tone: "danger",
      });
      if (!ok) return;
    }
    setRetrying(!ask);
    setBusy(true);
    setError(null);
    try {
      const r = await runPlatform(() => resetPlatformUserTwoFactor({ userId: user.id }));
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setPendingSync(!r.data.authSynced);
      if (r.data.authSynced) {
        toast.success(r.data.hadAny || r.data.factorsRemoved > 0 ? "Verificación reseteada" : "No tenía verificación en dos pasos");
      }
    } catch {
      setError(GENERIC_ERROR);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ActionBlock
      title="Verificación en dos pasos"
      hint="Si perdió el teléfono y los códigos de recuperación, la reseteás para que pueda entrar y activarla de nuevo."
      action={
        <Button
          variant="ghost"
          onClick={() => run(true)}
          disabled={busy || isSelf || otherAdmin}
          busy={busy && !retrying}
          busyText="Reseteando…"
        >
          Resetear verificación
        </Button>
      }
    >
      {isSelf && (
        <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>La tuya la cambiás desde Seguridad de la cuenta.</div>
      )}
      {otherAdmin && (
        <div data-reset-other-admin style={{ fontSize: 12.5, color: "var(--navy-500)" }}>
          Es superadmin: su verificación la cambia esa persona desde Seguridad de la cuenta.
        </div>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {pendingSync && (
        <ResultBox
          msg={{
            tone: "warning",
            title: `Quedó reseteada en ${BRAND_NAME}, pero no pudimos borrar su app del servicio de acceso.`,
            description: "Ya puede entrar sin el segundo paso. Reintentá para terminar de limpiar.",
          }}
        >
          <div style={{ marginTop: 8 }}>
            <Button variant="ghost" onClick={() => run(false)} disabled={busy} busy={busy && retrying} busyText="Reintentando…">
              Reintentá
            </Button>
          </div>
        </ResultBox>
      )}
    </ActionBlock>
  );
}

// ── Layout ────────────────────────────────────────────────────────────────────

function ActionBlock({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint: string;
  action: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 8, padding: "14px 0", borderTop: "1px solid rgba(15,30,51,0.06)" }}>
      <div style={{ display: "flex", gap: 12, justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 220px" }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>{title}</div>
          <div style={{ fontSize: 12.5, color: "var(--navy-500)", marginTop: 2, lineHeight: 1.45, overflowWrap: "anywhere" }}>{hint}</div>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function UserActions({
  user,
  actorId,
  archive = null,
}: {
  user: PlatformUserDetail;
  actorId: string;
  /** BC4: `getPlatformAccountArchive(user.id)`; null = la cuenta no está archivada. */
  archive?: PlatformAccountArchive | null;
}) {
  const isSelf = user.id === actorId;
  const archived = archive !== null;
  // ZB-10 (c): con la cuenta archivada, «Restaurar cuenta» va PRIMERO (antes quedaba debajo de un botón apagado).
  return (
    <div>
      {archive && <AccountArchiveAction user={user} archive={archive} />}
      <SyncEmailAction user={user} />
      <AccessLinkAction user={user} archived={archived} />
      {!archive && <DisableAction user={user} isSelf={isSelf} />}
      {canOfferPortalArchive(user, { archived, isSelf }) && <PortalArchiveAction user={user} />}
      <TwoFactorResetAction user={user} isSelf={isSelf} />
      <SuperadminAction user={user} archived={archived} />
    </div>
  );
}
