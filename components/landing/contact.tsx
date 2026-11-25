import { IconBuilding, IconHelp, IconTag } from "@/components/ui/icons";
import { CONTACT_LIMITS, CONTACT_PLAN_OPTIONS } from "@/components/contact/contact-options";
import { LazyContactForm } from "./contact-form-lazy";
import styles from "./contact.module.css";

/**
 * Contacto de la landing (VX2-c2, contrato C-VX-L). Server component: arma el texto y monta el formulario cliente.
 *
 * `startedAt` lo pasa `app/page.tsx` (VX2-c1) con `Date.now()` del render ISR; el form lo pone en un hidden y lo
 * reemplaza al montar. Sin él `leadBotVerdict` descarta el lead como bot (PL-Z a4#2), así que es obligatorio.
 *
 * Las etiquetas de plan y los topes de largo se resuelven en el server (`components/contact/contact-options.ts`,
 * compartido con `/contacto`) y viajan como props: así el bundle público no arrastra la matriz de módulos ni
 * `lib/support-threads-types`.
 *
 * Copy de §3.1. Sin «te llega un mail» (PL-D15: no hay respuesta automática al lead).
 *
 * GA WEB-2 HOME: el marcado y el copy son los mismos (C-VX-L); cambió la piel (`contact.module.css`), que ahora es la
 * del sistema de LAB-4 (rótulo en mono, título en 800, columna de 1440) para que el bloque no desentone en la home nueva.
 */
export function LandingContact({ startedAt }: { startedAt: number }) {
  return (
    <section id="contacto" aria-labelledby="contacto-title" className={styles.section}>
      <div className={styles.wrap}>
        <div className={styles.grid}>
          <div className={styles.aside}>
            <span className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              Contacto
            </span>
            <h2 className={styles.h2} id="contacto-title">
              Hablemos
            </h2>
            <p className={styles.lead}>Contanos cómo trabaja tu consultorio. Te respondemos por email.</p>
            <ul className={styles.reasons} role="list">
              <li>
                <span aria-hidden="true" className={styles.reasonIcon}>
                  <IconTag size={22} />
                </span>
                <span>Dudas sobre planes y precios</span>
              </li>
              <li>
                <span aria-hidden="true" className={styles.reasonIcon}>
                  <IconBuilding size={22} />
                </span>
                <span>Equipos de más de 10 usuarios (plan Libre)</span>
              </li>
              <li>
                <span aria-hidden="true" className={styles.reasonIcon}>
                  <IconHelp size={22} />
                </span>
                <span>Ayuda para empezar</span>
              </li>
            </ul>
          </div>
          <div className={styles.card}>
            {/* GA WA2 · ZF3: diferido (`contact-form-lazy.tsx`); el SSR lo pinta igual y su JS no entra en la carga inicial. */}
            <LazyContactForm startedAt={startedAt} planOptions={CONTACT_PLAN_OPTIONS} limits={CONTACT_LIMITS} />
          </div>
        </div>
      </div>
    </section>
  );
}
