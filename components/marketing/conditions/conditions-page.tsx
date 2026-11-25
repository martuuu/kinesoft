import "server-only";
import { cx, kit, PageHero, Section } from "@/components/marketing/segments/kit";
import { Pattern } from "@/components/marketing/kit/patterns";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import type { ConditionsModel, ConditionsSection } from "./content";
import s from "./conditions.module.css";

/**
 * GA WA2 LEGC-K (decisión 7 de Martin, 24-nov) · Página `/condiciones`: encabezado Navy con la Trama (como
 * `/seguridad`) y, debajo, las secciones numeradas sobre Claro. El contenido sale entero de `buildConditions`
 * (`./content.ts`), que lee precios, prueba y oferta del catálogo público: acá no hay ni un número escrito.
 *
 * Superficie pública (C-F3 / C-F7): server, sin estado, sin JS propio, sin framer / toast / modal / drawer. Los dos
 * botones de pedido son anclas planas a `/contacto?motivo=…` (navegación dura: `/contacto` es dinámica y lee la
 * sesión en las otras ramas).
 */

function Prices({ rows }: { rows: NonNullable<ConditionsSection["prices"]> }) {
  const annual = rows.some((r) => r.annual !== null);
  return (
    <table className={s.prices}>
      <thead>
        <tr>
          <th scope="col">Plan</th>
          <th scope="col">Por mes</th>
          {annual ? <th scope="col">Pagando el año</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.plan}>
            <th scope="row">{r.plan}</th>
            <td>{r.monthly}</td>
            {annual ? <td>{r.annual ? `${r.annual.total} por año (${r.annual.equivalent} por mes)` : "—"}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Group({ section, index }: { section: ConditionsSection; index: number }) {
  const titleId = `condiciones-${section.id}`;
  return (
    <section id={section.id} className={s.group} aria-labelledby={titleId}>
      <div className={s.groupHead}>
        <p className={cx(kit.mono, s.groupN)} aria-hidden="true">
          {String(index + 1).padStart(2, "0")}
        </p>
        <h2 id={titleId} className={s.title}>
          {section.title}
        </h2>
      </div>
      <div className={s.content}>
        {section.prices && section.prices.length > 0 ? <Prices rows={section.prices} /> : null}
        {section.paragraphs.map((p) => (
          <p key={p} className={kit.body}>
            {p}
          </p>
        ))}
        {section.actions && section.actions.length > 0 ? (
          <div className={s.actions}>
            {section.actions.map((a) => (
              <a key={a.href} className={s.action} href={a.href}>
                {a.label}
              </a>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function ConditionsPage({ model }: { model: ConditionsModel }) {
  return (
    <>
      <PageHero
        tone="navy"
        kicker="Condiciones"
        headline={["Condiciones", "de contratación"]}
        lead="Lo que pagás, cómo probás, cómo das de baja la suscripción y cómo te arrepentís, en un solo lugar."
        pattern={
          <>
            <Pattern spec={{ kind: "trama", cx: 0.8, cy: 0.56, R: 0.27, dens: 20 }} width={1600} height={700} uid="cd-d" only="desktop" />
            <Pattern spec={{ kind: "trama", cx: 0.98, cy: 0.9, R: 0.3, dens: 18 }} width={800} height={900} uid="cd-m" only="mobile" />
          </>
        }
      />
      <Section tone="claro">
        {model.sections.map((section, i) => (
          <Group key={section.id} section={section} index={i} />
        ))}
        <p className={cx(kit.body, s.entity)}>
          Ver también los{" "}
          <a className={kit.tlink} href={TERMS_PATH}>
            Términos y condiciones
          </a>{" "}
          y la{" "}
          <a className={kit.tlink} href={PRIVACY_PATH}>
            Política de privacidad
          </a>
          .
        </p>
      </Section>
    </>
  );
}
