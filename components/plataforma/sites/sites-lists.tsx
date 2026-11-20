/**
 * GA · SIT-UP (corrida 6, W2b; §4.9 y §4.10): las dos listas de Plataforma › Sitios. Sin "use client": las pinta la
 * página (server) y el render test con props; las acciones de moderación son la isla `ShowcaseModerationActions`.
 *
 * - «Para revisar» (D-SIT-22 cambiada): bonificaciones que hoy no cuentan y cortesías que vencen en 30 días. Cada fila
 *   lleva a la pestaña Suscripción del consultorio, donde vive la tarjeta «Sitio web» que las resuelve.
 * - «Consultorios listados»: quién prendió el permiso de `/consultorios` o quedó oculto por Plataforma, con su estado.
 */
import Link from "next/link";
import { Tag } from "@/components/ui/tag";
import { Section } from "@/components/plataforma/tenants/detail-ui";
import { tenantTabHref } from "@/components/plataforma/tenants/labels";
import { formatDateAR } from "@/lib/format";
import type { SiteGrantReviewItem } from "@/lib/site-grants-internal";
import { REVIEW_KIND_TEXT, showcaseRowStatus, type ShowcaseAdminRow } from "@/components/plataforma/sites/site-grant-logic";
import { ShowcaseModerationActions } from "@/components/plataforma/sites/showcase-actions";
import h from "@/components/plataforma/hit.module.css";

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  flexWrap: "wrap",
  padding: "10px 0",
  borderTop: "1px solid var(--navy-100)",
};
const linkStyle: React.CSSProperties = { fontSize: 13.5, fontWeight: 700, color: "var(--sky-700)", textDecoration: "none" };
const slugStyle: React.CSSProperties = { fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--navy-400)" };

export function SitesReviewList({ items, error }: { items: SiteGrantReviewItem[]; error?: string | null }) {
  return (
    <Section
      title="Para revisar"
      description="Bonificaciones que hoy no cuentan (el consultorio quedó sin pagar, de baja o en Individual: vuelven solas si se regulariza) y cortesías que vencen en los próximos 30 días, para avisarle al consultorio."
    >
      {error ? (
        <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
          {error}
        </p>
      ) : items.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-400)" }}>Nada para revisar.</p>
      ) : (
        <ul aria-label="Para revisar" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {items.map((it) => (
            <li key={it.grantId} data-review={it.kind} style={rowStyle}>
              <Tag tone={it.kind === "bonus_paused" ? "soft" : "sky"}>
                {it.kind === "bonus_paused" ? "Bonificado · no cuenta" : "Cortesía por vencer"}
              </Tag>
              <Link href={tenantTabHref(it.tenantId, "suscripcion")} className={h.hit} style={linkStyle}>
                {it.tenantName}
              </Link>
              <span style={slugStyle}>/{it.slug}</span>
              <span style={{ fontSize: 13, color: "var(--navy-500)", flexBasis: "100%" }}>
                {it.kind === "bonus_paused" ? REVIEW_KIND_TEXT.bonus_paused(it.reason) : REVIEW_KIND_TEXT.courtesy_ending(it.until)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function ShowcaseAdminList({ rows, truncated }: { rows: ShowcaseAdminRow[]; truncated: boolean }) {
  return (
    <Section
      title="Consultorios listados"
      description="Los consultorios que prendieron «Aparecer en la página de consultorios» desde su «Sitio web», y los que Plataforma ocultó. El permiso es del consultorio: desde acá solo se oculta encima, con un motivo que el consultorio ve."
    >
      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-400)" }}>Ningún consultorio prendió todavía la página de consultorios.</p>
      ) : (
        <ul aria-label="Consultorios listados" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {rows.map((r) => {
            const st = showcaseRowStatus(r);
            return (
              <li key={r.tenantId} data-showcase={r.slug} style={{ ...rowStyle, justifyContent: "space-between" }}>
                <div style={{ display: "grid", gap: 4, minWidth: 0, flex: "1 1 260px" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <Link href={tenantTabHref(r.tenantId, "")} className={h.hit} style={linkStyle}>
                      {r.name}
                    </Link>
                    <span style={slugStyle}>/{r.slug}</span>
                    <Tag tone={st.tone}>{st.text}</Tag>
                  </div>
                  <span style={{ fontSize: 12.5, color: "var(--navy-500)", overflowWrap: "anywhere" }}>
                    {r.label ? `Qué atienden: ${r.label}` : "Qué atienden: el tipo de consultorio"}
                    {r.listedAt ? ` · prendido el ${formatDateAR(r.listedAt, "short")}` : ""}
                  </span>
                  {r.hidden && (
                    <span style={{ fontSize: 12.5, color: "var(--navy-500)", overflowWrap: "anywhere" }}>
                      Oculto desde el {formatDateAR(r.hidden.at, "short")}: {r.hidden.reason}
                    </span>
                  )}
                </div>
                <ShowcaseModerationActions tenantId={r.tenantId} name={r.name} hiddenReason={r.hidden?.reason ?? null} />
              </li>
            );
          })}
        </ul>
      )}
      {truncated && (
        <p style={{ margin: "10px 0 0", fontSize: 12.5, color: "var(--navy-400)" }}>
          Se muestran los primeros 300. Los demás se moderan desde el detalle de cada consultorio.
        </p>
      )}
    </Section>
  );
}
