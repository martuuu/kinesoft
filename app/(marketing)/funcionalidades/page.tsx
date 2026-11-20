import type { Metadata } from "next";
import { FeaturesIndex } from "@/components/marketing/features/features-index";
import { env, mpConnectMode } from "@/lib/env";
import { FUNCIONALIDADES_PATH } from "@/lib/marketing/routes";
import type { FeatureFlags } from "@/lib/marketing/modulos";
import { marketingPageMetadata } from "@/lib/seo/metadata";

/**
 * GA WEB-2 «Funcionalidades» · `/funcionalidades` (plan «GA» §5.2 y §5.7): los ocho módulos con su escena y el índice
 * de funciones por tema. El contenido vive en `lib/marketing/modulos.ts` y el marcado en
 * `components/marketing/features/`.
 *
 * - `force-static`: no lee cookies ni headers. Los dos flags (`mpConnectMode()`, `REALTIME_DRIVER`) son env del
 *   server que se leen al generar el estático, igual que en la landing (HD-18): cambiarlos en Vercel implica redeploy,
 *   que regenera la página. Con los dos apagados la página no nombra los cobros online ni la pantalla de TV.
 * - Indexable desde SEO-1 (corrida 5): `indexable` del registro de rutas está prendido y la página no escribe su propio
 *   `robots` (`[GA-LOAD-ZF4-6]` cruza las dos cosas). Toda la metadata (título con la marca, canónica, OG) sale del
 *   registro por `marketingPageMetadata`.
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  ...marketingPageMetadata(FUNCIONALIDADES_PATH),
};

export default function FuncionalidadesPage() {
  const flags: FeatureFlags = {
    onlinePayments: mpConnectMode() !== "off",
    tvDisplay: env.REALTIME_DRIVER === "supabase",
  };
  return <FeaturesIndex flags={flags} />;
}
