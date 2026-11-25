import { PageHeader } from "@/components/ui/page-header";
import { getPlatformWhatsAppOverview } from "@/lib/platform-whatsapp-read";
import { WhatsAppOverview } from "@/components/plataforma/whatsapp/whatsapp-overview";

// Nunca cacheado: es el modo de ESTE deploy y el estado de las cuentas en este momento.
export const dynamic = "force-dynamic";
export const metadata = { title: "WhatsApp · Plataforma" };

/**
 * WA-U6 · El guard del layout es UX; la barrera real es el `requirePlatformAdmin` de `getPlatformWhatsAppOverview`.
 * Con `WHATSAPP_MODE=off` la lectura no consulta tablas y la vista dice que está apagado.
 * GA WA2 (D-WA2-15): una fila por cuenta y las acciones de `lib/platform-whatsapp-actions.ts` (cada una con su
 * `requirePlatformAdmin`).
 */
export default async function PlataformaWhatsAppPage() {
  const overview = await getPlatformWhatsAppOverview();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <PageHeader
        eyebrow="Plataforma"
        title="WhatsApp"
        description={
          <>
            Cómo está la integración con Meta en este deploy y cada cuenta conectada (la del consultorio y la de cada
            profesional con número propio): estado, calidad, plantillas y mensajes de la última semana. Desde acá podés
            resincronizar las plantillas o forzar la desconexión de una cuenta. Sin teléfonos: ni los de las cuentas ni los
            de los pacientes.
          </>
        }
      />
      <WhatsAppOverview overview={overview} />
    </div>
  );
}
