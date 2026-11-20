import "server-only";
/**
 * [GA OFE · plan «GA» §5.9, diseño §3.2, C-OFE1/C-OFE4/C-OFE5] Lector de la oferta vigente para la cara pública
 * (`/precios`, la home) y la app (Configuración › «Sitio web»).
 *
 * - Sin Actor → `prismaService`. `SaasOfferConfig` es GLOBAL_READONLY (M41): no tiene datos de ningún consultorio.
 * - **Nunca tira** (molde `getPublicPlanCatalog`, `lib/saas-plans-public.ts`): base caída, fila ausente o fila que no
 *   valida → `FALLBACK_PUBLIC_OFFER` (etapa «lista», el render de antes de M41) + `reportError`. El `try` envuelve a
 *   `unstable_cache`, que re-lanza lo que tire la función cacheada (y así un error no queda cacheado).
 * - Cache con clave propia y el tag `saas-plans` (el del catálogo): una sola invalidación refresca precios y oferta.
 *   La función cacheada devuelve el `PublicOffer` ya armado (JSON plano): el data cache serializa, y un `Date` volvería
 *   como texto.
 */
import { unstable_cache } from "next/cache";
import { prismaService } from "@/lib/db";
import { reportError } from "@/lib/error-report";
import { SAAS_PLANS_TAG, ttl } from "@/lib/cache-tags";
import { FALLBACK_PUBLIC_OFFER } from "@/lib/marketing/offer";
import { publicOfferOf } from "@/lib/saas-offer-logic";
import type { PublicOffer } from "@/lib/saas-offer-types";

const cachedOffer = unstable_cache(
  async (): Promise<PublicOffer> => {
    const row = await prismaService.saasOfferConfig.findUnique({
      where: { id: "default" },
      select: {
        annualDiscountPct: true,
        sitePriceCents: true,
        annualPublic: true,
        launchEnabled: true,
        launchStartsOn: true,
        launchEndsOn: true,
        launchPlans: true,
      },
    });
    if (!row) throw new Error("[saas-offer] falta la fila 'default' de SaasOfferConfig");
    const pub = publicOfferOf(row);
    if (!pub) throw new Error("[saas-offer] la fila 'default' de SaasOfferConfig no valida");
    return pub;
  },
  ["saas-offer:public:v1"],
  { tags: [SAAS_PLANS_TAG], revalidate: ttl.long }
);

/** C-OFE5: la oferta vigente. Nunca tira: ante cualquier error, el respaldo «lista» (y queda reportado). */
export async function getPublicOffer(): Promise<PublicOffer> {
  try {
    return await cachedOffer();
  } catch (err) {
    reportError("saas_offer.public_failed", err);
    return { offer: FALLBACK_PUBLIC_OFFER.offer, stage: FALLBACK_PUBLIC_OFFER.stage };
  }
}
