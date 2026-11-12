/**
 * PP-UI-AUTH (W4, H-ID-4): pantalla de «cuenta sin acceso al portal». `getPortalUser().denied` /
 * `loadPortalHubContext() → { status: "denied", reason }`:
 *   - `staff` → «Esta cuenta es del equipo» (+ R8: el portal se usa con otro email; link al sistema del equipo);
 *   - `platform-admin` / `disabled` → «Esta cuenta no puede usar el portal de pacientes» (sin decir por qué: no se
 *     le explica a quien tenga la sesión que la cuenta es de Plataforma o que está deshabilitada).
 * Siempre con «Cerrar sesión» (POST, sin JS). Con `palette` va dentro de la marca de un consultorio (invitación).
 */
import Link from "next/link";
import { hubHome } from "@/lib/portal-paths";
import type { PortalDenyReason } from "@/lib/portal-identity-internal";
import { PORTAL_AUTH_COPY as C } from "./auth-copy";
import { PortalAuthFrame } from "./auth-frame";
import { IconLock } from "./auth-icons";
import s from "./auth.module.css";

export const PORTAL_DENIED_COPY = {
  staffTitle: "Esta cuenta es del equipo",
  staffText: "Entraste con una cuenta del equipo de un consultorio. El portal es para pacientes: entrá con tu email personal.",
  otherTitle: "Esta cuenta no puede usar el portal de pacientes",
  otherText: "Cerrá sesión y entrá con otra cuenta.",
  signOut: "Cerrar sesión",
} as const;

/** El cuerpo (sin marco): lo usan esta pantalla y `/portal/vincular`. `back` = a dónde vuelve después de salir. */
export function PortalDeniedBody({ reason, back = hubHome() }: { reason: PortalDenyReason; back?: string }) {
  const staff = reason === "staff";
  return (
    <div className={s.stack}>
      <div className={s.empty}>
        <div className={s.emptyIco}>
          <IconLock />
        </div>
        <h1 className={s.waitTitle} style={{ fontSize: 24 }}>
          {staff ? PORTAL_DENIED_COPY.staffTitle : PORTAL_DENIED_COPY.otherTitle}
        </h1>
        <p>{staff ? PORTAL_DENIED_COPY.staffText : PORTAL_DENIED_COPY.otherText}</p>
      </div>
      <form action={`/api/auth/sign-out?next=${encodeURIComponent(back)}`} method="post">
        <button type="submit" className={`${s.btn} ${s.primary}`}>
          {PORTAL_DENIED_COPY.signOut}
        </button>
      </form>
      {staff && (
        <p className={s.hint} style={{ textAlign: "center" }}>
          {C.staffHint}{" "}
          <Link href="/login" prefetch={false} className={s.linkBtn} style={{ display: "inline", minHeight: 0, padding: 0 }}>
            {C.staffLogin}
          </Link>
          .
        </p>
      )}
    </div>
  );
}

export function PortalDenied({ reason, back }: { reason: PortalDenyReason; back?: string }) {
  return (
    <PortalAuthFrame>
      <PortalDeniedBody reason={reason} back={back} />
    </PortalAuthFrame>
  );
}
