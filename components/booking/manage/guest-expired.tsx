/**
 * [PP-UI-RSC] «Este link ya no sirve» (prototipo `turnero.html#gestionar~vencido`; C-PP4). Una sola pantalla para todos
 * los motivos (sin cookie, cookie vencida, de otro turno, link viejo porque el turno se reprogramó, turno que ya no es
 * de esa ficha): al usuario no se le da pista de cuál (K-TOK).
 *
 * Con `clinic` (solo si sale de una cookie firmada para ESTE turno, `guestExpiredClinic`) va la marca del consultorio y
 * sus accesos (WhatsApp y teléfono, E4); sin él, la pantalla genérica sin consultorio.
 */
import { ContactButtons } from "@/components/portal/clinic/booking-blocks";
import { IconClock } from "@/components/portal/clinic/icons";
import c from "@/components/portal/clinic/clinic.module.css";
import type { GuestExpiredClinic } from "./guest-manage-internal";
import { GuestFrame } from "./guest-frame";
import { GUEST_COPY } from "./manage-copy";
import s from "./manage.module.css";

export function GuestExpired({ clinic }: { clinic: GuestExpiredClinic | null }) {
  return (
    <GuestFrame clinic={clinic}>
      <div className={`${c.empty} ${s.expired}`} data-guest-expired="">
        <span className={c.emptyIco} aria-hidden="true">
          <IconClock />
        </span>
        <h1 className={c.title} style={{ fontSize: 24 }}>
          {GUEST_COPY.expiredTitle}
        </h1>
        <p>{GUEST_COPY.expiredText}</p>
      </div>
      {clinic ? <ContactButtons contact={clinic.contact} /> : null}
    </GuestFrame>
  );
}
