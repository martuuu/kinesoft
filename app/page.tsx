import type { Metadata } from "next";
import { defaultPublicPlans, getPublicPlanCatalog } from "@/lib/saas-plans-public";
import { toARDateKey } from "@/lib/datetime-ar";
import { env, mpConnectMode, saasBillingMode, saasBillingTransferInfo } from "@/lib/env";
import { getPublicOffer } from "@/lib/saas-offer-public";
import { uniformTrialDays } from "@/lib/saas-offer-logic";
import type { FeatureFlags } from "@/lib/marketing/modulos";
import { PRECIOS_PATH, marketingRoute } from "@/lib/marketing/routes";
import {
  faqPageJsonLd,
  jsonLdHtml,
  organizationJsonLd,
  softwareApplicationJsonLd,
  websiteJsonLd,
} from "@/lib/seo/jsonld";
import { marketingPageMetadata, siteOrigin } from "@/lib/seo/metadata";
import { GaMount } from "@/components/analytics/ga-mount";
import { faqItems } from "@/components/landing/faq";
import { HomeContent } from "@/components/marketing/home/home-page";
import { MarketingShell } from "@/components/marketing/shell";

/**
 * [GA WEB-2 HOME · plan «GA» §5.2] La home del sitio de la marca. Reemplaza a la landing B de VX2-c1; el diseño aprobado
 * es `brand-kit/prototipos/lab-4-sistema/landing-home.html` (titular 1 sobre Sky, §2c) y el contenido vive en
 * `components/marketing/home/`. Acá queda la configuración de la ruta y lo que depende del deploy.
 *
 * - **ISR 1 h + `force-static`** (C-VX-L, D-VX29, DIR-Z): la página no lee cookies, headers ni `searchParams`. El
 *   catálogo de precios trae su propio cache con tag (`SAAS_PLANS_TAG`), que Plataforma revalida al editar un precio;
 *   la hora es la red. Sin `force-static`, el `app/not-found.tsx` del root (que lee la cookie de sesión y se evalúa en
 *   cada render RSC en Next 14.2) volvía dinámica a la ruta pese al `revalidate`.
 * - **Indexable.** A diferencia de las páginas de `(marketing)`, que siguen con `noindex` hasta WEB-3, la home ya está
 *   en Google hoy: no lleva `robots`. Título, descripción, canónica absoluta, OG y Twitter salen del registro único
 *   (`lib/marketing/routes.ts` → `marketingPageMetadata`). La imagen para compartir es la del segmento
 *   (`app/opengraph-image.tsx`): por eso `ogImage: "segment-file"`.
 * - **JSON-LD** (§5.7): Organization + WebSite + SoftwareApplication (una oferta por plan con precio cargado; sin
 *   precios, sin ofertas) + FAQPage con las mismas preguntas que se ven (`faqItems()`). Sin valoraciones ni reseñas, y
 *   sin el email de soporte: el contacto público es `/contacto` (TK-U2).
 * - **Flags del deploy (HD-18):** `onlinePayments` (`mpConnectMode()`) y `tvDisplay` (`REALTIME_DRIVER`). Son env del
 *   server, no APIs dinámicas: se leen en el build y en cada regeneración y no sacan a la página de ISR. Con el flag
 *   apagado la home no nombra esa función. Cambiar el env en Vercel implica redeploy, que regenera la home.
 * - **`startedAt`** = `Date.now()` del render ISR (C-VX-L): el form de contacto lo reemplaza al montar, y sin JS queda
 *   el del render, que siempre tiene más de 3 s de antigüedad (el anti-bot de `leadBotVerdict` lo acepta).
 * - **Oferta y etapa** [GA OFE-WEB, C-OFE1/C-OFE4]: `getPublicOffer()` (fila `'default'` de `SaasOfferConfig`, mismo
 *   tag `saas-plans` que el catálogo) en paralelo con los precios, y `offer` + `stage` van EXPLÍCITOS a `HomeContent`
 *   (lo fija `[GA-OFE-WEB3]`). Con la etapa apagada («lista») el render es el de antes de M41; base caída → respaldo
 *   «lista» (nunca tira). Dato de servidor: no suma JS a la home.
 * - **Días de prueba** (D-OFE-10): el CTA sigue siendo «Creá tu cuenta»; la FAQ recibe `uniformTrialDays(plans)`, que
 *   nombra días solo si son iguales y mayores que 0 en Individual, Consultorio y Clínica.
 * - **GA4** (§5.8): `GaMount` va acá y no en el root. Sin `NEXT_PUBLIC_GA_ID` no renderiza nada (ni script ni banner):
 *   así queda en producción hasta que la versión 2 de los legales esté vigente.
 * - **Superficie pública (C-F7):** sin providers ni framer. El marco es `MarketingShell`, el mismo de `(marketing)`.
 */
export const revalidate = 3600;
export const dynamic = "force-static";

export const metadata: Metadata = marketingPageMetadata("/", { ogImage: "segment-file" });

export default async function HomePage() {
  // Base caída → los cuatro planes sin precio, no un «Libre» suelto (WEB-HOME-R2, `defaultPublicPlans`).
  const [catalog, publicOffer] = await Promise.all([getPublicPlanCatalog(), getPublicOffer()]);
  const plans = catalog.length > 0 ? catalog : defaultPublicPlans();
  const startedAt = Date.now();
  // HD-18: los cobros online solo si el turnero puede cobrar a la cuenta del consultorio (T5), y la pantalla de TV
  // solo con realtime de Supabase (con `local` / `off` la TV no está en prod).
  const flags: FeatureFlags = {
    onlinePayments: mpConnectMode() !== "off",
    tvDisplay: env.REALTIME_DRIVER === "supabase",
  };
  // D-VX17 / MPS-4a: «¿Cómo pago?» aparece con `manual` o `mp` y su respuesta sigue al modo. ZF3: solo el booleano de
  // la transferencia (el alias no se imprime en una página pública).
  const faq = faqItems({
    trialDays: uniformTrialDays(plans),
    billingMode: saasBillingMode(),
    hasTransfer: saasBillingTransferInfo() !== null,
  });

  const origin = siteOrigin();
  const jsonLd = jsonLdHtml(
    organizationJsonLd({ origin }),
    websiteJsonLd({ origin }),
    softwareApplicationJsonLd({ origin, plans, description: marketingRoute("/").description, offersPath: PRECIOS_PATH }),
    faqPageJsonLd(faq)
  );

  return (
    <MarketingShell surface="marketing">
      <HomeContent
        plans={plans}
        flags={flags}
        offer={publicOffer.offer}
        stage={publicOffer.stage}
        today={toARDateKey(new Date())}
        faq={faq}
        startedAt={startedAt}
      />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <GaMount />
    </MarketingShell>
  );
}
