import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/platform-actor";
import { LEGAL_NEXT } from "@/lib/legal";
import { LegalPreview } from "@/components/plataforma/legal/legal-preview";

/**
 * CF6c · LEG-UI (C-LEG2): vista previa de la Política de privacidad v2 con el cartel «Borrador · no vigente», detrás de
 * `requirePlatformAdmin` (el layout de `(platform)` es UX y primer filtro; esta llamada es la barrera de la página).
 * `noindex` y fuera del sitemap (además, `/plataforma` está en `disallow` de `app/robots.ts`). Sin versión próxima
 * (`LEGAL_NEXT = null`, después del push B) → 404. Las props del v2 las pasa `LegalPreview` (W1-REV-5).
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Vista previa · Privacidad · Plataforma",
  robots: { index: false, follow: false },
};

export default async function PlataformaLegalesPreviewPrivacidadPage() {
  await requirePlatformAdmin("platform.read");
  const next = LEGAL_NEXT;
  if (!next) notFound();
  return <LegalPreview doc="privacidad" next={next} />;
}
