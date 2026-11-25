import Link from "next/link";
import type { ReactNode } from "react";
import { KineLogo } from "@/components/ui/kine-logo";
import { IconClock } from "@/components/ui/icons";
import { BRAND_NAME } from "@/lib/brand";
import { LegalLinks } from "@/components/legal/legal-links";
import { cn } from "@/lib/cn";
import { formatPhone, isWhatsAppCapable, waMeHref } from "@/lib/phone"; // claim-ok: prisma/schema.prisma:58
import { paletteAttr } from "@/lib/brand-palettes";
import type { PublicClinicContact } from "@/lib/public-booking-internal";
import { ClinicMark } from "./clinic-mark";
import { PlatformCredit } from "./platform-credit";
import s from "./booking-result.module.css";

/** Hasta dos iniciales del nombre del consultorio (letras/números), para el monograma de la marca. PP (UI-TRN-BR): la
 *  regla vive en `lib/portal-branding.ts` (turnero, portal y mails); se re-exporta para los llamadores de siempre. */
export { clinicInitials } from "@/lib/portal-branding";

/**
 * [VX2-d2] Marco «centered» del turnero (resultado del pago, turnos apagados, error del segmento). Server-safe (sin
 * hooks ni "use client"): lo montan este server component, `BookingResult` (cliente) y `app/(booking)/error.tsx`.
 *
 * Arriba va la marca DEL CONSULTORIO (monograma + nombre): el paciente llegó por el link del consultorio y no sabe qué
 * es la de la app; la de la app queda chica en el pie. Sin `clinicName` (el error del segmento no lo conoce) va el logo de la
 * app. Una sola h1 por página: la pone el contenido de la card; el nombre del consultorio es un `<p>`.
 */
export function BookingFrame({
  clinicName,
  logoUrl = null,
  palette = null,
  topRight,
  narrow = false,
  children,
}: {
  clinicName?: string | null;
  /** PP (UI-TRN-BR): ruta del logo del consultorio (`clinicLogoPath(slug)`); sin logo o si da 404, las iniciales. */
  logoUrl?: string | null;
  /**
   * PP-ZF3 (ZB-1): `Tenant.palette` del consultorio. El wizard ya iba con su paleta (`data-palette` en su raíz) y al
   * reservar el resultado volvía al Celeste de la plataforma (botón, links, crédito). Sin consultorio (error del
   * segmento) o sky/desconocida: sin atributo, `:root` ya es sky (`paletteAttr`).
   */
  palette?: string | null;
  topRight?: ReactNode;
  /** Card de 460 (estados cortos) en vez de 520 (resultado con detalle). */
  narrow?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={s.page} data-surface="turnero" data-palette={paletteAttr(palette)}>
      <header className={s.top}>
        {clinicName ? (
          <div className={s.brand}>
            <ClinicMark name={clinicName} logoUrl={logoUrl} monoClassName={s.mono} size={40} />
            <p className={s.clinic}>{clinicName}</p>
          </div>
        ) : (
          <KineLogo size={32} />
        )}
        {topRight}
      </header>
      <main id="main" className={s.main}>
        <div className={cn(s.card, "k-enter", narrow && s.cardNarrow)}>{children}</div>
      </main>
      {/* LG-P: `flex-wrap` para que los links legales (LegalLinks `block`) bajen a su propia fila. */}
      <footer className={s.foot} style={{ flexWrap: "wrap" }}>
        {/* PP (decisión 4): con consultorio, el crédito en texto chico (sin el sello de la app al lado de su marca). */}
        {clinicName ? (
          <PlatformCredit />
        ) : (
          <span>© 2026 {BRAND_NAME}</span>
        )}
        <LegalLinks block />
      </footer>
    </div>
  );
}

/** Link «Reservar otro turno» de arriba a la derecha (resultado y error). */
export function BookAgainLink({ slug }: { slug: string }) {
  return (
    <Link href={`/c/${slug}/booking`} className={cn("k-link", s.topLink)}>
      Reservar otro turno
    </Link>
  );
}

/**
 * `/c/[slug]/booking` con los turnos online apagados (EV0, `publicBookingEnabled`
 * opt-in). Server component sin estado: el link del turnero ya puede estar
 * circulando y un 404 parece un link roto, así que se dice qué pasa y por dónde
 * pedir el turno. Solo muestra el contacto que el consultorio publicó; sin
 * contacto cargado, el texto no promete un canal que no existe.
 */
export function BookingUnavailable({ contact }: { contact: PublicClinicContact }) {
  const channels: { label: string; value: string; href: string }[] = [];
  // Es el WhatsApp DEL CONSULTORIO (canal de contacto que cargó el consultorio), no una función de la app (§3.4).
  if (contact.whatsapp) { // claim-ok: prisma/schema.prisma:58
    // GA WA2 TEL-S2: `waMeHref` arma el E.164 sin «+» (antes los dígitos crudos: un «011 15…» viejo abría «el número no
    // está en WhatsApp»). Un valor que no sirve para WhatsApp (fijo o basura vieja, D-TEL-2) no se ofrece como canal.
    if (isWhatsAppCapable(contact.whatsapp)) channels.push({ label: "WhatsApp", value: formatPhone(contact.whatsapp), href: waMeHref(contact.whatsapp) }); // claim-ok: prisma/schema.prisma:58
  }
  if (contact.phone) {
    channels.push({ label: "Teléfono", value: contact.phone, href: `tel:${contact.phone.replace(/[^\d+]/g, "")}` });
  }
  if (contact.email) {
    channels.push({ label: "Email", value: contact.email, href: `mailto:${contact.email}` });
  }

  return (
    <BookingFrame clinicName={contact.name} palette={contact.palette} narrow>
      <div className={cn(s.icon, s.iconPending)} aria-hidden="true">
        <IconClock size={28} />
      </div>
      <h1 className={cn("k-display", s.title)}>Turnos online no disponibles</h1>
      <p className={s.lead}>
        {channels.length > 0
          ? `${contact.name} no está tomando turnos online. Escribiles o llamalos para pedir tu turno.`
          : `${contact.name} no está tomando turnos online. Comunicate directamente con el consultorio para pedir tu turno.`}
      </p>

      {channels.length > 0 && (
        <ul className={s.channels}>
          {channels.map((c) => (
            <li key={c.label}>
              <a
                href={c.href}
                className={s.channel}
                {...(c.href.startsWith("https://") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              >
                <span className={s.channelLabel}>{c.label}</span>
                <span className={s.channelValue}>{c.value}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </BookingFrame>
  );
}
