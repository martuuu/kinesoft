/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG2 y L1) · marco de la vista previa del v2 en Plataforma:
 * `/plataforma/legales/vista-previa/{terminos,privacidad}`.
 *
 * C-LEG2 (literal): «`/plataforma/legales/vista-previa/{terminos,privacidad}` renderiza el v2 con el cartel «Borrador · no
 * vigente», detrás de `requirePlatformAdmin`». La barrera la pone cada página; acá solo se arma el documento.
 *
 * W1-REV-5: sin props, `TerminosNextContent` / `PrivacidadNextContent` muestran el v2 COMO VIGENTE («Versión 1 · vigente
 * desde…» y sin cartel; está hecho para el push B). Por eso este marco SIEMPRE pasa `version` y `versionLabel` de
 * `LEGAL_NEXT` y el cartel de `nextLegalBanner` («Borrador · no vigente» en `draft`; «Entra en vigencia el …» si ya se
 * anunció). `[CF6-LEG-U1]` afirma `data-legal-banner` y el label en las dos.
 *
 * Server component sin JS propio: el documento reusa el marco y el CSS de los legales públicos (`LegalDocument`), adentro
 * del shell de Plataforma, con un link para volver a Legales.
 */
import Link from "next/link";
import { PrivacidadNextContent } from "@/components/legal/next/privacidad-content";
import { TerminosNextContent } from "@/components/legal/next/terminos-content";
import { nextLegalBanner, type LegalNext } from "@/components/legal/next/legal-next";
import { LEGAL_ADMIN_PATH } from "@/components/plataforma/legal/legal-admin-logic";

export function LegalPreview({ doc, next }: { doc: "terminos" | "privacidad"; next: LegalNext }) {
  const props = { version: next.version, versionLabel: next.label, banner: nextLegalBanner(next) };
  return (
    <div style={{ display: "grid", gap: 12 }} data-testid={`legal-preview-${doc}`}>
      <Link href={LEGAL_ADMIN_PATH} className="k-link" style={{ fontSize: 14, justifySelf: "start" }}>
        ← Volver a Legales
      </Link>
      {doc === "terminos" ? <TerminosNextContent {...props} /> : <PrivacidadNextContent {...props} />}
    </div>
  );
}
