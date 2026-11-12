/**
 * T4 (FC-4a, C-FC8) · [PP-UI-TRT] «Documentos»: lo que el profesional compartió con el paciente (la foto ya impresa,
 * nunca la historia clínica). Es la URL del mail «Tenés un documento nuevo» y pertenece a la pestaña Tratamiento; con
 * las primitivas del portal nuevo (el layout de UI-CLI pone marca, barra y «‹ Volver»). Server, +0 kB de cliente
 * (§24.9): la lista son links y nada más.
 *
 * Gate: `requirePortalPatient(slug)` (vínculo por userId; staff, ficha sin vincular o archivada, consultorio ajeno →
 * 404, sin distinguir «no existe» de «no es tuyo»). `documentos` es CORE (`portalSectionsFor`).
 * Sin sesión (o con el email sin verificar) → al ingreso con `?c=<slug>&n=documentos` (FC-4i): después de entrar vuelve
 * acá. Es redirect y no una tarjeta «ok» para que la página nunca devuelva un árbol sin un paciente detrás (matriz del
 * portal). `force-dynamic`: PHI, nada de cache.
 */
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { listPortalDocuments } from "@/lib/portal-documents-internal";
import { PORTAL_DOCUMENTS_COPY } from "@/lib/portal-copy";
import { clinicDocuments, portalSignIn } from "@/lib/portal-paths";
import { resolveTreatmentPatient } from "@/components/portal/treatment/treatment-data";
import { DocumentList, TreatmentEmpty } from "@/components/portal/treatment/treatment-blocks";
import { TREATMENT_COPY as COPY } from "@/components/portal/treatment/treatment-copy";
import clinic from "@/components/portal/clinic/clinic.module.css";

export const dynamic = "force-dynamic";
// Sin títulos de documentos en la pestaña del navegador: quedan en el historial.
export const metadata = { title: PORTAL_DOCUMENTS_COPY.title };

export default async function PortalDocumentsPage({ params }: { params: { slug: string } }) {
  const gate = await resolveTreatmentPatient(params.slug);
  if (gate.kind === "signedOut") redirect(portalSignIn({ slug: params.slug, section: "documentos" }));
  if (gate.kind === "notFound") {
    if (gate.movedSlug) permanentRedirect(clinicDocuments(gate.movedSlug));
    notFound();
  }
  const { ref } = gate;
  const docs = await listPortalDocuments(ref);
  const now = new Date();

  return (
    <div className={`${clinic.page} ${clinic.narrow}`} data-documents="">
      <div>
        <h1 className={clinic.title}>{PORTAL_DOCUMENTS_COPY.title}</h1>
        {/* Un solo vacío (criterio de ES4-Z): sin documentos, el texto va en la tarjeta y no en el encabezado. */}
        {docs.length > 0 ? (
          <p className={clinic.tiny} style={{ padding: "6px 2px 0", fontSize: 14 }}>
            {PORTAL_DOCUMENTS_COPY.lead(ref.tenant.name)}
          </p>
        ) : null}
      </div>
      {docs.length > 0 ? (
        <DocumentList slug={ref.tenant.slug} docs={docs} now={now} />
      ) : (
        <TreatmentEmpty title={COPY.noDocsTitle} text={COPY.noDocsText(ref.tenant.name)} />
      )}
    </div>
  );
}
