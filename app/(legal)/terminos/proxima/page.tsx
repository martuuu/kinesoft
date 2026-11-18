import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TerminosNextContent } from "@/components/legal/next/terminos-content";
import { nextLegalBanner } from "@/components/legal/next/legal-next";
import { announcedLegalNext } from "@/components/legal/legal-next-route";
import { BRAND_NAME } from "@/lib/brand";

/**
 * CF6c LEG-PUB (C-LEG2): `/terminos/proxima`, los Términos que vienen. Da `notFound()` salvo `LEGAL_NEXT.status =
 * "announced"` (push A, con el OK del abogado; C-LEG6): con `draft` el v2 es un borrador y solo se ve en la vista previa
 * de Plataforma. Con `announced` muestra el v2 con la versión y el `label` de `LEGAL_NEXT` y el cartel «Entra en
 * vigencia el <fecha>. Hasta entonces rige la versión actual» (W1-REV-5: sin esas props el v2 se presentaría como
 * vigente).
 *
 * `force-static` (lee una constante: cambia solo con un deploy), `noindex` y FUERA de `app/sitemap.ts` (P0C-13): la
 * versión que rige es `/terminos`; esta la linkean el mail de aviso (C-LEG3) y la casilla de aceptación (C-LEG5).
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Términos y condiciones · próxima versión",
  description: `La versión de los Términos y condiciones de ${BRAND_NAME} que entra en vigencia próximamente.`,
  robots: { index: false, follow: false },
};

export default function TerminosProximaPage() {
  const next = announcedLegalNext();
  if (!next) notFound();
  return <TerminosNextContent version={next.version} versionLabel={next.label} banner={nextLegalBanner(next)} />;
}
