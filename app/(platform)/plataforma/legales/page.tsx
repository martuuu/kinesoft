import { PageHeader } from "@/components/ui/page-header";
import { LEGAL_HISTORY, LEGAL_NEXT, LEGAL_VERSION, LEGAL_VERSION_LABEL, TENANT_RECORD_ERASURE_ENABLED } from "@/lib/legal";
import { getLegalNoticeStatus } from "@/lib/platform-legal-read";
import { toARDateKey } from "@/lib/datetime-ar";
import { LegalAdminView } from "@/components/plataforma/legal/legal-admin-view";

// Nunca cacheado: los conteos del aviso cambian con cada tanda (las actions revalidan esta ruta).
export const dynamic = "force-dynamic";
export const metadata = { title: "Legales · Plataforma", robots: { index: false, follow: false } };

/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG2 / C-LEG3) · Plataforma › Legales: versión vigente, versión próxima con su
 * vista previa, el aviso de 15 días (C-LEG3: «Enviar aviso» solo con `announced` y vigencia ≥ hoy(AR) + 15), el
 * historial y si el borrado de fichas a pedido está habilitado. El layout de `(platform)` es UX; la barrera real es el
 * `requirePlatformAdmin` de `getLegalNoticeStatus`. «Hoy» es el día AR (`toARDateKey`): en Vercel el host es UTC.
 */
export default async function PlataformaLegalesPage() {
  const status = await getLegalNoticeStatus();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <PageHeader
        eyebrow="Plataforma"
        title="Legales"
        description={
          <>
            Qué versión de los Términos y la Política de privacidad rige, cuál viene y el aviso de 15 días a equipos y
            pacientes antes de que la nueva entre en vigencia. El cambio de versión se hace con un deploy, no desde acá.
          </>
        }
      />
      <LegalAdminView
        current={{ version: LEGAL_VERSION, label: LEGAL_VERSION_LABEL }}
        next={LEGAL_NEXT}
        history={LEGAL_HISTORY}
        erasureEnabled={TENANT_RECORD_ERASURE_ENABLED}
        status={status}
        today={toARDateKey(new Date())}
      />
    </div>
  );
}
