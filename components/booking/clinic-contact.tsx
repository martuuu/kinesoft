/**
 * PP (D-PP-4 / E4, gate de Martin): «el acceso directo al consultorio es clave». En el turnero, quien tiene una duda
 * antes de reservar tiene a mano el WhatsApp y el teléfono DEL CONSULTORIO, que abren la consulta directa.
 *
 * Solo los canales que el consultorio publicó (`Tenant.whatsapp` / `Tenant.phone`, los mismos que publican la sede y el
 * directorio): sin ninguno, no se pinta nada (no se promete un canal que no existe). El WhatsApp va con `waMeHref`
 * de `lib/phone.ts` solo si sirve para WhatsApp (`toWhatsAppE164`: un fijo cargado en «WhatsApp» no abre un chat: se
 * omite en vez de llevar a «el número no está en WhatsApp»; GA WA2 TEL-U-SHOW: un extranjero con `+` sí, D-TEL-3). El
 * teléfono se muestra con `formatPhone`. El mensaje precargado no lleva datos del paciente ni del turno.
 *
 * Server-safe (sin hooks): lo pinta el resumen del wizard desde el primer render.
 */
import { WhatsAppIcon } from "@/components/ui/brand-icons"; // claim-ok: prisma/schema.prisma:58
import { formatPhone, toWhatsAppE164, waMeHref } from "@/lib/phone";

export type ClinicContactLinks = { waUrl: string | null; telUrl: string | null; phoneLabel: string | null };

/** Texto precargado del chat: genérico, sin PHI. */
export const CLINIC_CONTACT_MESSAGE = "Hola, tengo una consulta antes de sacar un turno online.";

/** Links ya armados (o null) a partir de lo que publicó el consultorio. Puro. */
// claim-ok: prisma/schema.prisma:58
export function clinicContactLinks(c: { whatsapp?: string | null; phone?: string | null }): ClinicContactLinks {
  const e164 = toWhatsAppE164(c.whatsapp ?? null); // claim-ok: prisma/schema.prisma:58
  const phone = (c.phone ?? "").trim();
  const telDigits = phone.replace(/[^\d+]/g, "");
  return {
    waUrl: e164 ? waMeHref(e164, CLINIC_CONTACT_MESSAGE) : null,
    telUrl: telDigits.replace(/\D/g, "").length >= 6 ? `tel:${telDigits}` : null,
    phoneLabel: telDigits.replace(/\D/g, "").length >= 6 ? formatPhone(phone) : null,
  };
}

function PhoneGlyph() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" />
    </svg>
  );
}

/**
 * «¿Dudas antes de reservar?» con los dos accesos. `className`s del CSS del wizard (`contact*`). El chat abre en otra
 * pestaña (el wizard no se pierde); el teléfono, con el marcador del sistema.
 */
export function ClinicContact({
  clinicName,
  links,
  classes,
}: {
  clinicName: string;
  links: ClinicContactLinks;
  classes: { root: string; title: string; row: string; link: string };
}) {
  if (!links.waUrl && !links.telUrl) return null;
  return (
    <div className={classes.root} data-clinic-contact="">
      <p className={classes.title}>¿Dudas antes de reservar? Consultá con {clinicName}.</p>
      <div className={classes.row}>
        {links.waUrl && (
          <a href={links.waUrl} className={classes.link} target="_blank" rel="noopener noreferrer">
            {/* // claim-ok: prisma/schema.prisma:58 (el WhatsApp DEL CONSULTORIO, `Tenant.whatsapp`) */}
            <WhatsAppIcon size={16} brand />
            {/* // claim-ok: prisma/schema.prisma:58 */}
            WhatsApp
            <span className="k-sr-only"> del consultorio (se abre en otra pestaña)</span>
          </a>
        )}
        {links.telUrl && (
          <a href={links.telUrl} className={classes.link}>
            <PhoneGlyph />
            Llamar
            <span className="k-sr-only"> al consultorio ({links.phoneLabel})</span>
          </a>
        )}
      </div>
    </div>
  );
}
