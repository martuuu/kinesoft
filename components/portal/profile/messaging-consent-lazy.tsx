"use client";

/**
 * [PP-UI-PERFIL] La tarjeta de avisos por mensaje del paciente (`WhatsAppConsentCard`, WA-U4) baja con `import()` y
 * solo cuando hay algo que mostrar. Por qué: con el import estático la tarjeta (y el `Button`/`Card`/`Tag` del
 * workspace que trae) sumaba 5,6 kB gz al first load del Perfil del consultorio y lo dejaba en 129,2 kB, arriba del techo
 * del portal (125). Con el canal apagado (`WHATSAPP_MODE=off`, prod hoy) el server pasa `data: null` y no se pide nada.
 * Si la red falla, no se muestra la tarjeta (el paciente la ve en la próxima carga).
 */
import { useEffect, useState, type ComponentType } from "react";
import type { PortalWaConsent } from "@/components/portal/whatsapp-consent-card";

type CardProps = { slug: string; consent: PortalWaConsent; canGrant: boolean };

export function MessagingConsentLazy({ slug, data }: { slug: string; data: { consent: PortalWaConsent; canGrant: boolean } | null }) {
  const [Card, setCard] = useState<ComponentType<CardProps> | null>(null);
  useEffect(() => {
    if (!data || Card) return;
    import("@/components/portal/whatsapp-consent-card").then(
      (m) => setCard(() => m.WhatsAppConsentCard),
      () => undefined
    );
  }, [data, Card]);
  return data && Card ? <Card slug={slug} consent={data.consent} canGrant={data.canGrant} /> : null;
}
