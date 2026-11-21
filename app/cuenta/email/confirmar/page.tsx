import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { StatusHeading, StatusLink, StatusText } from "@/app/plataforma-mfa/shared";
import { ConfirmEmailChange } from "@/components/account/confirm-email-change";
import { SECURITY_TAB_HREF } from "@/components/layout/security-href";
import { getAccessSnapshot } from "@/lib/session";
import { loginPathForMissingSession } from "@/lib/session-cutoff";
import { verifyAccessHref } from "@/app/verificar-acceso/verify-access-logic";
import { maskEmail } from "@/lib/email/transport";
import { ACCOUNT_COPY, EMAIL_CHANGE_CONFIRM_PATH, EMAIL_CHANGE_TOKEN_MAX_LEN } from "@/lib/account-security-types";
import {
  emailFingerprint,
  isConfirmable,
  loadLiveEmailChange,
  verifyEmailChangeToken,
} from "@/lib/account-security-internal";

export const dynamic = "force-dynamic";
// C-SET17: el token viaja en la URL; sin `Referer` no sale a ningún recurso ni link de la página.
export const metadata: Metadata = {
  title: "Confirmá tu email nuevo",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * GA SET-3U2 (C-SET17) · la página del link del mail `email_change_confirm` (`/cuenta/email/confirmar?t=<token>`).
 * Cuelga del layout de `/cuenta` (proveedores de UI y corte por inactividad); `/cuenta` ya está en el disallow de
 * `robots`.
 *
 * - Sin sesión → login con `next` = esta URL (el token entra en el tope de `safeNext`); con la sesión cortada por un
 *   cambio de credenciales, `?reason=session_closed` (`loginPathForMissingSession`, M42b). Con la 2FA pendiente →
 *   `/verificar-acceso`. Deshabilitado → `/cuenta-desactivada`.
 * - El GET **solo valida y muestra** (T4: un escáner de correo que abre el link no cambia nada): firma y vencimiento,
 *   que el link sea de ESTA cuenta (`u`), que el email de la cuenta siga siendo el del pedido (`f`) y que el pedido
 *   siga vivo en el libro (C-SET18). Cualquier falla da UN único mensaje (`ACCOUNT_COPY.linkInvalid`): vencido, usado,
 *   manipulado o de otra cuenta se ven igual (no se le dice a nadie de quién era el link).
 * - El cambio lo hace el botón (`confirmOwnEmailChange`, un POST con la sesión, T3), que vuelve a chequear todo.
 *
 * El email nuevo se muestra entero: lo tipeó la dueña de la sesión, que es la misma cuenta del link. El actual va
 * enmascarado (como en los mails).
 */
export default async function ConfirmarEmailPage({ searchParams }: { searchParams?: { t?: string | string[] } }) {
  const raw = typeof searchParams?.t === "string" ? searchParams.t : "";
  // Más largo que el tope se rechaza sin parsear (C-SET16) y no viaja al `next` del login.
  const token = raw.length > 0 && raw.length <= EMAIL_CHANGE_TOKEN_MAX_LEN ? raw : "";
  const self = token ? `${EMAIL_CHANGE_CONFIRM_PATH}?t=${encodeURIComponent(token)}` : EMAIL_CHANGE_CONFIRM_PATH;

  const snapshot = await getAccessSnapshot();
  if (!snapshot?.profile) redirect(loginPathForMissingSession(self));
  if (snapshot.profile.disabledAt) redirect("/cuenta-desactivada");
  if (snapshot.twoFactor.state === "required") redirect(verifyAccessHref(self));

  // Con consultorio, «Seguridad» es la pestaña de Configuración (D-SET-14); sin consultorio, la pantalla de la cuenta.
  const securityHref = snapshot.usable.length > 0 ? SECURITY_TAB_HREF : "/cuenta/seguridad";
  const view = await confirmView(token, snapshot.userId, snapshot.profile.email);

  return (
    <AuthShell variant="centered" introAs="p">
      <StatusHeading eyebrow="Tu cuenta" title="Confirmá tu email nuevo" />
      {view ? (
        <>
          <StatusText>
            Vas a cambiar tu email de acceso de <strong>{view.fromMasked}</strong> a{" "}
            <strong style={{ overflowWrap: "anywhere" }}>{view.to}</strong>.
          </StatusText>
          <StatusText muted last>
            Al confirmar, cerramos tu sesión en todos tus dispositivos y entrás de nuevo con el email nuevo.
          </StatusText>
          <ConfirmEmailChange token={token} cancelHref={securityHref} />
        </>
      ) : (
        <>
          <div role="alert" data-confirm-email-invalid>
            <StatusText>{ACCOUNT_COPY.linkInvalid}</StatusText>
          </div>
          <StatusLink href={securityHref}>Ir a Seguridad</StatusLink>
        </>
      )}
    </AuthShell>
  );
}

/** null = el link no sirve (por el motivo que sea: un único mensaje). Solo lee: nunca escribe ni loguea el token. */
async function confirmView(token: string, userId: string, currentEmail: string): Promise<{ fromMasked: string; to: string } | null> {
  if (!token) return null;
  const check = verifyEmailChangeToken(token);
  if (!check.ok) return null;
  const { change } = check;
  if (change.userId !== userId) return null;
  if (emailFingerprint(currentEmail) !== change.fromFingerprint) return null;
  const live = await loadLiveEmailChange(userId).catch(() => null);
  if (!isConfirmable(live, change.nonce)) return null;
  return { fromMasked: maskEmail(currentEmail), to: change.to };
}
