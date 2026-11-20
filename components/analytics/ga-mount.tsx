/**
 * [GA · GA4-K] Montaje de GA4 con consentimiento (plan «GA» §5.8). Server component, 0 JS de React.
 *
 * - Sin `NEXT_PUBLIC_GA_ID` (o con un id que no es `G-…`) devuelve `null`: no hay script, ni banner, ni nada de Google.
 *   Así queda en producción hasta que la versión 2 de los legales esté vigente (§5.8 «Legales»). El id lo da
 *   `gaMeasurementId()` de `lib/env.ts` (GA4-0), que lo lee en cada llamada; `isGaMeasurementId` lo vuelve a mirar
 *   porque va adentro de un `<script>` y de una URL (`buildGaScript` tira con uno inválido).
 * - Con id: el banner de consentimiento como HTML con `hidden` y, DESPUÉS de él, el script en línea
 *   (`lib/analytics/inline-script.ts`), que decide si mostrarlo y que lo encuentra ya parseado. El banner lleva
 *   `suppressHydrationWarning` porque el script le saca `hidden` antes de que React hidrate.
 * - «Aceptar» y «Rechazar» con el mismo peso visual (misma clase) y sin cruz para cerrar: no hay una tercera salida que
 *   cuente como aceptación.
 *
 * Se monta en las superficies de la lista blanca (GA4-MNT, corrida 5: `(marketing)/layout.tsx`, `(ayuda)/ayuda/layout.tsx`,
 * `app/page.tsx`, `/signup` y `/contacto`), nunca en el root. `/onboarding` salió de la lista blanca en GA4-MNT (ya no
 * se monta ahí). El script es idempotente: dos montajes no duplican.
 */
import { buildGaScript, GA_BANNER_ID, isGaMeasurementId } from "@/lib/analytics/inline-script";
import { GA_CONSENT_ATTR } from "@/lib/analytics/events";
import { gaMeasurementId } from "@/lib/env";
import { PRIVACY_PATH } from "@/lib/legal";
import s from "./ga-mount.module.css";

export function GaMount() {
  const id = gaMeasurementId();
  if (!isGaMeasurementId(id)) return null;
  return (
    <>
      <section id={GA_BANNER_ID} className={s.banner} aria-label="Medición del sitio" hidden suppressHydrationWarning>
        <p className={s.text}>
          Si aceptás, usamos Google Analytics para saber qué páginas de este sitio se visitan y qué botones se usan. No
          mide la app ni los datos de tu consultorio o tus pacientes.{" "}
          <a className={s.link} href={PRIVACY_PATH}>
            Política de privacidad
          </a>
        </p>
        <div className={s.actions}>
          <button type="button" className={s.btn} {...{ [GA_CONSENT_ATTR]: "reject" }}>
            Rechazar
          </button>
          <button type="button" className={s.btn} {...{ [GA_CONSENT_ATTR]: "accept" }}>
            Aceptar
          </button>
        </div>
      </section>
      <script dangerouslySetInnerHTML={{ __html: buildGaScript(id) }} />
    </>
  );
}
