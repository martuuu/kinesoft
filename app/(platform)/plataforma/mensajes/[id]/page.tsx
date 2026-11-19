// load-ok: notFound() del ticket inexistente y en Plataforma no hay 404 en línea para renderizarlo como contenido; sin test de status no se suma loading propio (LOAD-SKL, #310 en AUDIT EJP-E2E-H1). Hereda el esqueleto de la lista.
import { notFound } from "next/navigation";
import { getInboxThread } from "@/lib/platform-inbox";
import {
  closeErasureRequest,
  executeErasure,
  getErasureScope,
  getPrivacyErasure,
  linkPrivacyTicketAccount,
  requestErasureConfirmation,
  retryErasureCleanup,
} from "@/lib/platform-privacy";
import { InboxThreadView } from "@/components/plataforma/inbox/inbox-thread";
import { toPrivacyCardData } from "@/components/plataforma/inbox/privacy-erasure-logic";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ticket · Plataforma" };

/**
 * /plataforma/mensajes/[id] — un ticket (PL-2d; PV §27, TK-U1: etapa, contacto y notas internas). `getInboxThread` llama a `requirePlatformAdmin` y marca el
 * hilo leído: abrirlo ES leerlo (el contador del nav baja en la próxima navegación). Es el link de los mails
 * `support_message_platform` y `lead_received`.
 *
 * CF6c · SUP-UI (C-SUP11): en un ticket LEAD con origen PRIVACY se lee también la tarjeta «Supresión de datos»
 * (`getPrivacyErasure`, `privacy.read`) en el server, con las fechas en ISO (`toPrivacyCardData`). Solo ahí: en el resto de
 * los tickets no se consulta nada más (P0C-7: la action igual rechaza un hilo que no sea LEAD + PRIVACY). Si la lectura
 * falla con un código (no debería: el hilo ya se leyó), el ticket se muestra igual, sin la tarjeta. Las actions de la
 * tarjeta viajan por prop (referencias de server action): los módulos de cliente no importan `lib/platform-privacy.ts`.
 */
const PRIVACY_ACTIONS = {
  getErasureScope,
  linkPrivacyTicketAccount,
  requestErasureConfirmation,
  closeErasureRequest,
  executeErasure,
  retryErasureCleanup,
};

export default async function PlataformaMensajePage({ params }: { params: { id: string } }) {
  const thread = await getInboxThread(params.id);
  if (!thread) notFound();
  let privacy = null;
  if (thread.kind === "LEAD" && thread.source === "PRIVACY") {
    const r = await getPrivacyErasure(thread.id);
    if (r.ok) privacy = toPrivacyCardData(r.data);
  }
  return <InboxThreadView thread={thread} privacy={privacy} privacyActions={privacy ? PRIVACY_ACTIONS : undefined} />;
}
