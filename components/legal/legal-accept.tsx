import Link from "next/link";
import { legalAcceptWindowNotice } from "@/components/legal/legal-next-route";
import { IconAlert } from "@/components/ui/icons";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";

/**
 * [LG-U] PV (§27, LG): casilla «Acepto los Términos y condiciones y la Política de privacidad.» del alta por email, el
 * paso Consultorio del onboarding y las dos entradas de invitación (activar cuenta / unirse con sesión).
 *
 * Un solo componente porque el server (LG-S) exige lo mismo en los cuatro lugares (`acceptLegal`, valor `"on"` del
 * checkbox nativo → `legalAcceptedFromForm`) y el copy es literal del brief. Server-safe (sin hooks ni "use client"):
 * lo montan pantallas cliente (signup, onboarding, invitación) y no suma nada al bundle público fuera de `next/link`.
 *
 * - NO viene tildada (la aceptación tiene que ser un acto explícito; tildada por defecto no prueba nada).
 * - `required`: el navegador frena el envío sin la casilla (también sin JS en /signup); el error del server queda
 *   como segunda barrera y se muestra abajo, asociado con `aria-describedby` + `aria-invalid` (como `Field`).
 * - Los links abren en pestaña nueva con `noopener noreferrer`: leer los términos no pierde lo tipeado en el form.
 *   Hacer clic en un link dentro del `<label>` no tilda la casilla (contenido interactivo: el navegador no la activa).
 * - Área táctil ≥ 44 px: la fila entera es el `<label>`, con `min-height: 44px`.
 * - CF6c LEG-PUB (C-LEG5): en la ventana de aviso (`LEGAL_NEXT.status = "announced"`) suma, debajo y FUERA del
 *   `<label>`, «El <fecha> entra en vigencia una versión nueva: leela acá.» con link a `/terminos/proxima`: quien se suma
 *   en esos 15 días queda avisado al aceptar (no le llega el mail de C-LEG3, que sale antes). La casilla lo anuncia con
 *   `aria-describedby`. Con `draft` (hoy) no se renderiza nada nuevo: la decisión vive en `legal-next-route.ts`, liviano
 *   (sin el texto del v2; `[CF6-LEG-P3]` vigila los imports).
 */
export const LEGAL_ACCEPT_NAME = "acceptLegal";

export function LegalAcceptCheckbox({ id, error }: { id: string; error?: string }) {
  const errorId = `${id}-error`;
  const notice = legalAcceptWindowNotice();
  const noticeId = `${id}-next`;
  const describedBy = [notice && noticeId, error && errorId].filter(Boolean).join(" ");
  return (
    <div style={{ display: "grid", gap: 4 }}>
      <label
        htmlFor={id}
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 10,
          minHeight: 44,
          paddingBlock: 10,
          fontSize: 14,
          lineHeight: 1.45,
          color: "var(--navy-700)",
          cursor: "pointer",
        }}
      >
        <input
          id={id}
          type="checkbox"
          name={LEGAL_ACCEPT_NAME}
          required
          {...(describedBy ? { "aria-describedby": describedBy } : {})}
          {...(error ? { "aria-invalid": true, "aria-errormessage": errorId } : {})}
          style={{ width: 20, height: 20, margin: 0, flexShrink: 0, accentColor: "var(--sky-700)" }}
        />
        <span>
          Acepto los{" "}
          <Link href={TERMS_PATH} prefetch={false} target="_blank" rel="noopener noreferrer" className="k-link">
            Términos y condiciones
          </Link>{" "}
          y la{" "}
          <Link href={PRIVACY_PATH} prefetch={false} target="_blank" rel="noopener noreferrer" className="k-link">
            Política de privacidad
          </Link>
          .
        </span>
      </label>
      {notice && (
        <p
          id={noticeId}
          data-legal-next-notice=""
          style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: "var(--navy-500)" }}
        >
          El {notice.date} entra en vigencia una versión nueva:{" "}
          <Link href={notice.href} prefetch={false} target="_blank" rel="noopener noreferrer" className="k-link">
            leela acá
          </Link>
          .
        </p>
      )}
      {error && (
        <p id={errorId} className="k-field-error" style={{ margin: 0 }}>
          <IconAlert size={16} />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
