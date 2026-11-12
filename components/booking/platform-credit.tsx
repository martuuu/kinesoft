/**
 * PP (UI-TRN-BR, decisión 4 de Martin): crédito de la plataforma en TEXTO chico al pie del turnero y de la sede
 * («Turnos online con <marca>», `BRAND_NAME`). Antes iba «Turnos online con» + el sello de la app (y en la sede «Hecho con»
 * + el sello): en el contexto de un consultorio el único logo es el suyo. El nombre de la marca es el link a la home;
 * el `aria-label` («…, inicio») contiene el texto visible (WCAG 2.5.3) y dice adónde lleva.
 *
 * Server-safe (sin hooks): lo montan el wizard (cliente), `BookingFrame` y la sede (server).
 */
import Link from "next/link";
import { BRAND_NAME } from "@/lib/brand";
import { PLATFORM_CREDIT_LEAD } from "@/lib/portal-branding";

export function PlatformCredit({ className }: { className?: string }) {
  return (
    // Texto chico en toda superficie (la sede pinta su pie en `--fs-sm`): el crédito no compite con la marca del consultorio.
    <span className={className} data-platform-credit="" style={{ fontSize: "var(--fs-xs)" }}>
      {PLATFORM_CREDIT_LEAD}{" "}
      <Link href="/" className="k-link" aria-label={`${BRAND_NAME}, inicio`} style={{ fontWeight: 600 }}>
        {BRAND_NAME}
      </Link>
    </span>
  );
}
