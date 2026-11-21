import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { StatusHeading, StatusText } from "@/app/plataforma-mfa/shared";
import { SecuritySettings } from "@/components/account/security-settings";
import { getAccessSnapshot } from "@/lib/session";
import { loadTwoFactorOverview } from "@/lib/two-factor-internal";
import { maskEmail } from "@/lib/email/transport";
import { verifyAccessHref } from "@/app/verificar-acceso/verify-access-logic";
import { safeNext } from "@/lib/safe-next";
import { twoFactorBypassFor } from "@/lib/two-factor-bypass";
import { TwoFactorBypassBand } from "@/components/account/two-factor-bypass-band";
import { getAccountSecurityOverview } from "@/lib/account-security";
import { loginPathForMissingSession } from "@/lib/session-cutoff";

export const dynamic = "force-dynamic";
export const metadata = { title: "Seguridad de la cuenta" };

const SELF = "/cuenta/seguridad";

/**
 * `/cuenta/seguridad` (PL-2a, C-PL6): activar/desactivar la verificación en dos pasos (app y/o email), códigos de
 * recuperación y actividad reciente de seguridad de la cuenta. GA SET-3U1 (C-SET22): también el email de acceso, la
 * contraseña y las otras sesiones, con las MISMAS piezas que la pestaña «Seguridad» de Configuración. Desde SET-3 los
 * menús del equipo llevan a la pestaña; esta página sigue para el superadmin sin consultorio, para el «Activarla» del
 * step-up y para la sesión de soporte (D-SET-14, D-SET-27).
 *
 * FUERA de `(app)` a propósito: sirve también al superadmin sin consultorio (Plataforma la enlaza desde su shell) y
 * no depende de tener un Actor de consultorio. Gate: sin sesión → login; deshabilitado → /cuenta-desactivada; con la
 * 2FA pendiente → /verificar-acceso (que vuelve acá). Cada action vuelve a verificar la sesión contra GoTrue; apagar
 * un método y regenerar códigos piden step-up (modal).
 */
export default async function SeguridadPage({ searchParams }: { searchParams?: { next?: string | string[] } }) {
  // PL-Z M8: el «Activarla» del step-up manda `?next=<pantalla de origen>` para que «Volver» lleve a donde la persona
  // estaba (p. ej. Configuración → Plan y uso) y no al inicio. `safeNext` descarta cualquier destino ajeno.
  const rawNext = typeof searchParams?.next === "string" ? searchParams.next : null;
  const nextParam = rawNext !== null && safeNext(rawNext, "") !== "" ? rawNext : null;
  const self = nextParam ? `${SELF}?next=${encodeURIComponent(nextParam)}` : SELF;

  const snapshot = await getAccessSnapshot();
  if (!snapshot?.profile) redirect(loginPathForMissingSession(self));
  if (snapshot.profile.disabledAt) redirect("/cuenta-desactivada");
  if (snapshot.twoFactor.state === "required") redirect(verifyAccessHref(self));
  // GA SET-3U1 (C-SET22): la vista completa (email de acceso, Google, pedido pendiente, 2FA) sale de la misma action
  // que usa la pestaña de Configuración. Si no se pudo armar (GoTrue no respondió, sesión que GoTrue ya no reconoce),
  // la pantalla queda como antes, solo con la 2FA: nunca se ofrece cambiar credenciales sin la vista verificada.
  const accountRes = await getAccountSecurityOverview().catch(() => null);
  const account = accountRes?.ok ? accountRes.data : null;
  const overview = account?.twoFactor ?? (await loadTwoFactorOverview(snapshot.userId));
  if (!overview) redirect(loginPathForMissingSession(self));

  const fallback = snapshot.usable.length > 0 ? "/dashboard" : snapshot.profile.isPlatformAdmin ? "/plataforma" : "/dashboard";
  const backHref = safeNext(nextParam, fallback);
  // HF-3 (D-HF7): acá se viene a «volver a activarla»; la banda dice hasta cuándo dura la pausa.
  const p = snapshot.profile;
  const bypass = twoFactorBypassFor({ id: snapshot.userId, isPlatformAdmin: p.isPlatformAdmin, disabledAt: p.disabledAt });
  return (
    <AuthShell variant="centered" introAs="p">
      {/* VX2-b1: la h1 vive en la card (en `centered` la intro no se pinta); SecuritySettings sigue con sus h2. */}
      <StatusHeading eyebrow="Tu cuenta" title="Seguridad de la cuenta" />
      {bypass.active && <TwoFactorBypassBand until={bypass.until} />}
      <StatusText muted last>
        Tu email de acceso, tu contraseña y la verificación en dos pasos, que pide, además de tu contraseña, un código de
        tu teléfono o de tu email. Es opcional, salvo para cambiar el plan, los permisos del equipo o la titularidad del
        consultorio.
      </StatusText>
      <SecuritySettings overview={overview} emailMasked={maskEmail(snapshot.profile.email)} backHref={backHref} account={account} />
    </AuthShell>
  );
}
