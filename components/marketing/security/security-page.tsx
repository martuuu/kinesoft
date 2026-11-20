import "server-only";
import { rv } from "@/components/marketing/motion";
import { gaAttrs } from "@/lib/analytics/events";
import { Closing, PageHero, Section, cx, kit } from "@/components/marketing/segments/kit";
import { Pattern } from "@/components/marketing/kit/patterns";
import {
  NO_SECURITY_FLAGS,
  SECURITY_HERO,
  SECURITY_LEGAL_LINKS,
  SECURITY_PROVIDERS,
  SECURITY_PROVIDERS_TITLE,
  securityGroups,
  type SecurityFlags,
  type SecurityGroup,
} from "./content";
import s from "./security.module.css";

/**
 * GA WEB-2 SEG (plan «GA» §5.2) · Página `/seguridad`. Diseño aprobado: `brand-kit/prototipos/lab-4-sistema/
 * landing-paginas.html` (`/seguridad`): encabezado Navy con la Trama entera (NOTAS.md, «Patrones en uso») y, debajo, los
 * grupos numerados con el título fijo a la izquierda.
 *
 * El contenido vive en `./content.ts` y solo afirma lo que se puede señalar en el código o en los docs (su cabecera
 * dice qué queda afuera y por qué). Sobre el prototipo suma lo que el producto ganó después: la verificación antes de
 * las acciones delicadas, la supresión a pedido, los legales por versión y la lista completa de proveedores de la
 * Política de privacidad.
 *
 * Toda la página va sobre Navy, sin bloque lima: el lima es el número de cada grupo y el punto de los titulares.
 */

function Providers() {
  return (
    <table className={s.providers}>
      <thead>
        <tr>
          <th scope="col">Proveedor</th>
          <th scope="col">Para qué</th>
          <th scope="col">Región</th>
        </tr>
      </thead>
      <tbody>
        {SECURITY_PROVIDERS.map((p) => (
          <tr key={p.name}>
            <th scope="row">{p.name}</th>
            <td>{p.what}</td>
            <td>{p.region}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Group({ group, index }: { group: SecurityGroup; index: number }) {
  const titleId = `seguridad-${group.id}`;
  return (
    <section id={group.id} className={s.group} aria-labelledby={titleId}>
      <div className={s.groupHead}>
        <p className={cx(kit.mono, s.groupN)} aria-hidden="true">
          {String(index + 1).padStart(2, "0")}
        </p>
        <h2 id={titleId} className={kit.d3}>
          {group.title}
        </h2>
      </div>
      <dl {...rv({ className: s.items })}>
        {group.items.map((item) => (
          <div key={item.title} className={s.item}>
            <dt>{item.title}</dt>
            <dd>{item.text}</dd>
          </div>
        ))}
        {group.providers ? (
          <div className={s.item}>
            <dt>{SECURITY_PROVIDERS_TITLE}</dt>
            <dd className={s.wideCell}>
              <Providers />
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** [GA-5-ZF M1] `flags`: los del deploy (los lee la página); un ítem con `flag` sale solo con su flag prendido. */
export function SecurityPage({ flags = NO_SECURITY_FLAGS }: { flags?: SecurityFlags } = {}) {
  return (
    <>
      <PageHero
        tone="navy"
        kicker={SECURITY_HERO.kicker}
        headline={SECURITY_HERO.headline}
        lead={SECURITY_HERO.lead}
        // [GA WEB-PUL 5] La C de la Trama iba de arriba a abajo del encabezado: pasaba por detrás del menú del sitio (que
        // es blanco sin fondo arriba de todo) y su última fila de círculos quedaba cortada al ras a 1728. Más chica y un
        // poco más abajo, queda entre el menú y el borde inferior. En el celular se corre a la esquina de abajo, lejos
        // de la bajada, que además lleva su velo.
        pattern={
          <>
            <Pattern spec={{ kind: "trama", cx: 0.8, cy: 0.56, R: 0.27, dens: 20 }} width={1600} height={700} uid="sg-d" only="desktop" />
            <Pattern spec={{ kind: "trama", cx: 0.98, cy: 0.9, R: 0.3, dens: 18 }} width={800} height={900} uid="sg-m" only="mobile" />
          </>
        }
      />

      <Section tone="navy" tight>
        {securityGroups(flags).map((group, i) => (
          <Group key={group.id} group={group} index={i} />
        ))}
        <div className={s.legal}>
          <p className={kit.body}>
          El detalle legal está en la{" "}
          <a className={kit.tlink} href={SECURITY_LEGAL_LINKS.privacy}>
            Política de privacidad
          </a>{" "}
          y en los{" "}
          <a className={kit.tlink} href={SECURITY_LEGAL_LINKS.terms}>
            Términos y condiciones
          </a>
          . Si tenés una duda puntual,{" "}
          <a className={kit.tlink} href="/contacto" {...gaAttrs("cta_click", { cta: "contacto", location: "seguridad" })}>
            escribinos
          </a>
          .
          </p>
        </div>
      </Section>

      <Closing lead="La cuenta se crea sin tarjeta y tus datos siguen siendo tuyos." />
    </>
  );
}
