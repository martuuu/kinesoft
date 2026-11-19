// load-ok: redirect() sin sesión, permanentRedirect() del slug viejo y notFound(); sin test de status no se suma loading propio (#310 AUDIT:3491; 200 en el portal, AUDIT:3601 fila 153). Hereda el de Documentos.
/**
 * T4 (FC-4a, C-FC8) · [PP-UI-TRT] Un documento compartido (prototipo `consultorio.html#documento`), en pantalla desde
 * el SNAPSHOT (`getPortalDocument`), no desde el PDF ni desde la historia clínica. Server, +0 kB de cliente (§24.9).
 *
 * Mismo gate que la lista. Además, `getPortalDocument` devuelve null para un id ajeno, revocado, de otro consultorio
 * o con el snapshot ilegible → 404, el mismo para todo: la página no confirma que el documento exista.
 * La vista en pantalla no se audita (FC-D28); la descarga sí, en la ruta `…/pdf`. El «‹ Volver» lo pone el header del
 * layout (`clinicBackTarget`: `documentos/<id>` → la pestaña con su rótulo).
 */
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { getPortalDocument } from "@/lib/portal-documents-internal";
import { PORTAL_DOCUMENTS_COPY as DOCS, portalDocumentDownloadErrorFrom } from "@/lib/portal-copy";
import { clinicDocument, clinicDocumentPdf, portalSignIn } from "@/lib/portal-paths";
import { HcPrintableView } from "@/components/hc/hc-printable-view";
import { resolveTreatmentPatient } from "@/components/portal/treatment/treatment-data";
import { IconAlert, IconDownload } from "@/components/portal/treatment/icons";
import clinic from "@/components/portal/clinic/clinic.module.css";
import s from "@/components/portal/treatment/treatment.module.css";

export const dynamic = "force-dynamic";
// El título del documento NO va en la pestaña: queda en el historial y en la lista de pestañas compartidas.
export const metadata = { title: "Documento" };

export default async function PortalDocumentPage({
  params,
  searchParams,
}: {
  params: { slug: string; id: string };
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const gate = await resolveTreatmentPatient(params.slug);
  if (gate.kind === "signedOut") redirect(portalSignIn({ slug: params.slug, section: "documentos" }));
  if (gate.kind === "notFound") {
    if (gate.movedSlug) permanentRedirect(clinicDocument(gate.movedSlug, params.id));
    notFound();
  }
  const { ref } = gate;
  const doc = await getPortalDocument(ref, params.id);
  if (!doc) notFound();

  // T4-Z (A3): `?e=` lo pone la ruta `…/pdf` cuando la descarga falla (303). Allow-list: otro valor no pinta nada.
  const downloadError = portalDocumentDownloadErrorFrom(searchParams?.e);

  return (
    <article className={s.doc} data-document="">
      <div>
        <h1 className={s.docTitle}>{doc.title}</h1>
        <p className={s.muted} style={{ marginTop: 4 }}>
          {DOCS.sharedOn(doc.sharedAt)}
        </p>
      </div>
      {/*
        `<a>` y no `<Link>`: un Link de Next prefetchea su destino, y el destino es la ruta que baja el PDF y deja
        `patientDocument.download` en el audit. Una descarga que el paciente no pidió sería un rastro falso.
        `data-nav-ignore`: la ruta responde `attachment` y la URL no cambia; sin él la barra de navegación quedaría
        prendida hasta su tope de 20 s (si falla, el 303 a `?e=` es un documento nuevo y la barra no existe).
      */}
      <a href={clinicDocumentPdf(ref.tenant.slug, doc.id)} className={`${clinic.btn} ${clinic.block}`} data-variant="primary" data-nav-ignore="">
        <IconDownload />
        {DOCS.download}
      </a>
      {/* En línea y no en un componente: la matriz del portal afirma `role="alert"` sobre el árbol sin renderizar. */}
      {downloadError ? (
        <p role="alert" className={s.alert}>
          <IconAlert />
          <span>{DOCS.downloadError[downloadError]}</span>
        </p>
      ) : null}
      <div className={s.paper}>
        <HcPrintableView content={doc.content} verificationCode={doc.verificationCode} />
      </div>
      <p className={clinic.tiny}>{DOCS.verificationHint}</p>
    </article>
  );
}
