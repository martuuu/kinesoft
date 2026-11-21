import "server-only";
/**
 * [PP-UI-PERFIL] Perfil del consultorio: «Contacto del consultorio» y los avisos por WhatsApp del paciente.
 *
 * - Contacto (E4 / D-PP-4): los canales que el consultorio PUBLICÓ (`ctx.contact`), con los mismos links que el detalle
 *   del turno (`clinicContactHrefs`: `wa.me` solo con un celular válido, `tel:` con ≥ 6 dígitos). Sin ninguno, una
 *   línea que lo dice. «Cómo llegar» no va: el contexto del consultorio no trae la dirección de una sede (es del turno).
 * - Avisos por WhatsApp (WA-U4, C-WA9): la tarjeta de siempre (`WhatsAppConsentCard`), que vivía en «Estado de
 *   cuenta» (`/c/<slug>/cuenta`, ahora Pagos). Con `WHATSAPP_MODE=off` (prod hoy) ni se lee: 0 sentencias y sin
 *   tarjeta. Con el canal prendido se ofrece activar solo si el consultorio tiene la cuenta ACTIVE; un GRANTED se
 *   muestra igual para poder revocarlo.
 * GA SET-3P (C-SET24): `ClinicContactList` queda exportado y SIN cambios a propósito. Hoy lo monta «Mis datos en
 * <consultorio>» dentro de `#contacto`; AYU lo muda a la pestaña «Ayuda» del portal (D-SET-21, H-AYU-8) sin tocarlo.
 * Vive en `components/` y no en la page para que el copy con el nombre del canal quede fuera del barrido de claims de
 * `app/(portal)` (es el canal DEL CONSULTORIO, con evidencia en `prisma/schema.prisma`, M15).
 */
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { clinicContactHrefs } from "@/components/portal/clinic/clinic-contact-links";
import type { PortalWaConsent } from "@/components/portal/whatsapp-consent-card";
import { MessagingConsentLazy } from "./messaging-consent-lazy";
import { whatsappMode } from "@/lib/env";
import { requirePortalPatient } from "@/lib/portal-identity-internal";
import { getMyWhatsAppConsent } from "@/lib/portal-whatsapp-consent";
import type { ClinicContactAccess } from "@/lib/portal-self-service-types";
import { tenantWhatsAppActiveFor } from "@/lib/whatsapp/active-internal";
import { CLINIC_PROFILE_COPY as C } from "./profile-copy";
import { IconChat, IconExternal, IconPhone } from "./icons";
import s from "./profile.module.css";

export function ClinicContactList({ contact }: { contact: ClinicContactAccess | null }) {
  const h = clinicContactHrefs(contact);
  // Sin canales: solo el texto (una lista vacía dibujaba una tarjeta sin filas).
  if (!h.whatsapp && !h.phone) {
    return (
      <section>
        <h2 className={s.boxTitle}>{C.contact}</h2>
        <p className={`${s.note} ${s.noteNeutral}`}>{C.noContact}</p>
      </section>
    );
  }
  return (
    <PortalList title={C.contact}>
      {h.whatsapp ? (
        <PortalListRow
          href={h.whatsapp}
          icon={<IconChat />}
          title={C.whatsapp}
          subtitle={contact?.whatsapp ?? undefined}
          chevron={false}
          trailing={<IconExternal className={s.trailIcon} />}
        />
      ) : null}
      {h.phone ? <PortalListRow href={h.phone} icon={<IconPhone />} title={C.call} subtitle={contact?.phone ?? undefined} /> : null}
    </PortalList>
  );
}

/**
 * Datos de la tarjeta de avisos por WhatsApp del paciente en ESTE consultorio, o null (canal apagado, sin ficha o sin
 * nada que mostrar). Lo llama la page (await) y pinta `WhatsAppConsentCard`: un componente async no se puede montar
 * dentro de otro árbol en el render de los tests.
 */
export async function loadClinicMessagingConsent(
  slug: string
): Promise<{ consent: PortalWaConsent; canGrant: boolean } | null> {
  if (whatsappMode() === "off") return null;
  const consent = await getMyWhatsAppConsent(slug);
  if (!consent) return null;
  const ref = await requirePortalPatient(slug);
  if (!ref) return null;
  const canGrant = await tenantWhatsAppActiveFor(ref.tenantId, "channel", { logEvent: "portal.whatsapp_profile_failed" });
  if (!canGrant && consent.status !== "GRANTED") return null;
  return { consent, canGrant };
}

/** La tarjeta, diferida (`import()`): ver `messaging-consent-lazy.tsx` (techo de 125 kB del portal). */
export function ClinicMessagingConsent({ slug, data }: { slug: string; data: { consent: PortalWaConsent; canGrant: boolean } | null }) {
  return <MessagingConsentLazy slug={slug} data={data} />;
}
