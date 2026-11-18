import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PrivacidadNextContent } from "@/components/legal/next/privacidad-content";
import { nextLegalBanner } from "@/components/legal/next/legal-next";
import { announcedLegalNext } from "@/components/legal/legal-next-route";
import { BRAND_NAME } from "@/lib/brand";

/**
 * CF6c LEG-PUB (C-LEG2): `/privacidad/proxima`, la Política de privacidad que viene. Mismo criterio que
 * `/terminos/proxima`: `notFound()` salvo `LEGAL_NEXT.status = "announced"`; con `announced`, el v2 con la versión y el
 * `label` de `LEGAL_NEXT` y el cartel de `nextLegalBanner` (W1-REV-5). `force-static`, `noindex` y fuera del sitemap
 * (P0C-13).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Política de privacidad · próxima versión",
  description: `La versión de la Política de privacidad de ${BRAND_NAME} que entra en vigencia próximamente.`,
  robots: { index: false, follow: false },
};

export default function PrivacidadProximaPage() {
  const next = announcedLegalNext();
  if (!next) notFound();
  return <PrivacidadNextContent version={next.version} versionLabel={next.label} banner={nextLegalBanner(next)} />;
}
