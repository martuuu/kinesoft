import "server-only";
/**
 * [PP-UI-PERFIL] Lo común de las pages del Perfil y los Ajustes del hub: la sesión y la cuenta.
 *
 * - Sin sesión: el layout del hub no pinta marco; la page manda al ingreso (como Consultorios).
 * - Cuenta rechazada (staff, superadmin, deshabilitada; C-PP1, H-ID-4): el mismo «Esta cuenta no puede usar el portal»
 *   del hub, sin leer nada de la cuenta.
 * - Con sesión: `getMyAccount()` de ACC (identidad de la SESIÓN, nunca un userId de la entrada; DTO allow-list C-PP6).
 *   `loadHubContext()` está memoizada por request: el layout ya la leyó (0 sentencias de más).
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { loadHubContext } from "@/components/portal/hub/hub-context";
import { HubDenied } from "@/components/portal/hub/hub-states";
import { getMyAccount } from "@/lib/patient-user-profile";
import type { MyAccountDTO } from "@/lib/patient-user-profile-types";
import { portalSignInHref } from "@/components/portal/auth/auth-paths";
import { hubProfile } from "@/lib/portal-paths";
import { IconChevronLeft } from "./icons";
import s from "./profile.module.css";

export type AccountLoad = { kind: "ok"; account: MyAccountDTO } | { kind: "denied"; node: ReactNode };

/**
 * `back` = la pantalla que se está cargando (W4R-7, fixer W4): sin sesión, el ingreso vuelve ahí con `?next=` (saneado
 * por `portalSignInHref` → `safePortalNext`) y no al Inicio del hub.
 */
export async function loadAccountPage(back: string = hubProfile()): Promise<AccountLoad> {
  const hub = await loadHubContext();
  if (hub.status === "signed-out") redirect(portalSignInHref(back));
  if (hub.status === "denied") return { kind: "denied", node: <HubDenied reason={hub.reason} /> };
  const r = await getMyAccount();
  // Solo sin sesión (o vencida entre el layout y acá): el ingreso.
  if (!r.ok) redirect(portalSignInHref(back));
  return { kind: "ok", account: r.data };
}

/** «‹ Perfil» de las pantallas empujadas (el header del hub no tiene «Volver»: es el mismo para las cuatro pestañas). */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className={s.back}>
      <IconChevronLeft />
      {label}
    </Link>
  );
}
