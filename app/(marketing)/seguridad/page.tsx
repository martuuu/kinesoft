import type { Metadata } from "next";
import { Reveal } from "@/components/marketing/reveal";
import { SecurityPage } from "@/components/marketing/security/security-page";
import { SEGURIDAD_PATH, breadcrumbTrail } from "@/lib/marketing/routes";
import { breadcrumbJsonLd, jsonLdHtml } from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";
import { mpConnectMode } from "@/lib/env";
import type { SecurityFlags } from "@/components/marketing/security/content";

/**
 * GA WEB-2 SEG · `/seguridad` (plan «GA» §5.2). La página es `components/marketing/security/security-page.tsx` y su
 * contenido, `components/marketing/security/content.ts`: solo afirmaciones que se pueden señalar en el código o en los
 * docs (la Política de privacidad y `.docs/SECURITY.md`), sin certificaciones ni adjetivos sobre el cifrado.
 *
 * Indexable desde SEO-1 (corrida 5): en el sitemap y con `indexable` prendido en el registro, sin `robots` propio
 * (`[GA-LOAD-ZF4-6]` cruza las dos cosas). `Reveal` se monta acá porque el layout del grupo todavía no la monta.
 *
 * [GA-5-ZF M1] Flags del deploy, como `/funcionalidades` (HD-18): `mpConnectMode()` es env del server leído en el build,
 * no una API dinámica, así que la página sigue estática. Con los cobros online apagados no se nombran las credenciales
 * de Mercado Pago.
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  ...marketingPageMetadata(SEGURIDAD_PATH),
};

export default function SeguridadPage() {
  const flags: SecurityFlags = { onlinePayments: mpConnectMode() !== "off" };
  const jsonLd = jsonLdHtml(breadcrumbJsonLd(breadcrumbTrail(SEGURIDAD_PATH), siteOrigin()));
  return (
    <>
      <SecurityPage flags={flags} />
      {jsonLd ? <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} /> : null}
      <Reveal />
    </>
  );
}
