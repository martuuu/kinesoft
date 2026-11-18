/**
 * CF6c · LEG-UI (W3b; §36 Anexo C §C.4, C-LEG2 / C-LEG3 / L2 / L5, C-SUP12) · `/plataforma/legales`. Sin "use client": es
 * una foto del server al cargar; la única isla es `LegalNoticeActions` (los botones del aviso).
 *
 * Cards:
 *  - «Versión vigente»: `LEGAL_VERSION` + label, con links a `/terminos` y `/privacidad`.
 *  - «Versión próxima»: `LEGAL_NEXT` (versión, label y estado Borrador / Anunciada) con la vista previa de los dos textos
 *    (C-LEG2) y, anunciada, las páginas públicas `/…/proxima`.
 *  - «Aviso de 15 días» (C-LEG3): qué pasa según `noticeAvailability` (sin versión, borrador, tarde, listo, empezado y
 *    tarde —«Seguir mandando», CF6d LEG-UI-D2—, completo), los
 *    conteos de `getLegalNoticeStatus` (reservados, entregados, sin entrega) y la fecha del aviso completo, que es la que
 *    el push B copia a `LEGAL_HISTORY.noticeCompletedOn` (LEG-NOTICE-H3).
 *  - «Historial» (`LEGAL_HISTORY`).
 *  - «Borrado de fichas a pedido» (`TENANT_RECORD_ERASURE_ENABLED`, C-SUP12 / D-CF6-C1).
 * Todo entra por props (la página pasa las constantes del repo): el test simula `announced` sin tocar `lib/legal.ts`.
 * Sin PHI: el DTO del aviso son conteos y una fecha.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { buttonClassName } from "@/components/ui/button";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import { PRIVACY_NEXT_PATH, TERMS_NEXT_PATH } from "@/components/legal/legal-next-route";
import type { LegalNoticeStatus } from "@/lib/platform-legal-read";
import { LegalNoticeActions } from "@/components/plataforma/legal/legal-notice-actions";
import {
  LEGAL_ADMIN_COPY,
  LEGAL_PREVIEW_PATHS,
  completedCopy,
  continueLateCopy,
  dateLong,
  noticeAvailability,
  readyDeadlineCopy,
  tooSoonCopy,
  type LegalNextView,
} from "@/components/plataforma/legal/legal-admin-logic";

type HistoryRow = { readonly version: string; readonly noticeCompletedOn: string | null };

const H2 = { fontSize: 15, fontWeight: 700, margin: 0, color: "var(--navy-900)" } as const;
const P = { margin: 0, fontSize: 14, color: "var(--navy-700)", lineHeight: 1.5 } as const;
const CARD = { padding: 16, display: "grid", gap: 10 } as const;
const LINKS = { display: "flex", gap: 8, flexWrap: "wrap" } as const;

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <Card style={CARD} data-testid={testId}>
      <h2 style={H2}>{title}</h2>
      {children}
    </Card>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div style={{ display: "grid", gap: 2 }}>
      <dt style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "var(--navy-900)", fontVariantNumeric: "tabular-nums" }}>{value}</dd>
    </div>
  );
}

export function LegalAdminView({
  current,
  next,
  history,
  erasureEnabled,
  status,
  today,
}: {
  current: { version: string; label: string };
  next: LegalNextView;
  history: readonly HistoryRow[];
  erasureEnabled: boolean;
  status: LegalNoticeStatus;
  /** Hoy en AR (`YYYY-MM-DD`): la página lo calcula con `toARDateKey`. */
  today: string;
}) {
  const sameVersion = next !== null && status.version === next.version;
  const completedOn = sameVersion ? status.completedOn : null;
  // CF6d · LEG-UI-D2: «empezado» = ya hay reservas de esta versión (las mismas que mira el núcleo para saltear el
  // chequeo de la fecha después del primer envío).
  const started = sameVersion && status.reserved > 0;
  const avail = noticeAvailability({ next, today, completedOn, started });
  const announced = next?.status === "announced";
  const canSend = avail.kind === "ready" || avail.kind === "continue_late";
  const canRetry = Boolean(announced && sameVersion && status.failedPending > 0);

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Section title="Versión vigente" testId="legal-current">
        <p style={P}>
          <strong>{current.label}</strong> <span style={{ color: "var(--navy-500)" }}>({current.version})</span>
        </p>
        <div style={LINKS}>
          <Link href={TERMS_PATH} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
            Ver los Términos
          </Link>
          <Link href={PRIVACY_PATH} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
            Ver la Política de privacidad
          </Link>
        </div>
      </Section>

      <Section title="Versión próxima" testId="legal-next">
        {next ? (
          <>
            <p style={{ ...P, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <strong>{next.label}</strong>
              <span style={{ color: "var(--navy-500)" }}>({next.version})</span>
              {next.status === "draft" ? (
                <Tag tone="soft" variant="outline">
                  Borrador
                </Tag>
              ) : (
                <Tag tone="lime">Anunciada</Tag>
              )}
            </p>
            <p style={P}>
              {next.status === "draft"
                ? "Solo se ve acá, en la vista previa: las páginas públicas de la versión próxima dan 404 hasta que esté anunciada."
                : "Anunciada: las páginas públicas de la versión próxima están en línea (sin indexar) y el aviso se puede mandar."}
            </p>
            <div style={LINKS}>
              <Link href={LEGAL_PREVIEW_PATHS.terminos} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
                Vista previa de los Términos
              </Link>
              <Link href={LEGAL_PREVIEW_PATHS.privacidad} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
                Vista previa de la Política de privacidad
              </Link>
              {announced && (
                <>
                  {/* CF6c ZB-15 (W3-REV-11): el texto del link era la ruta. */}
                  <Link href={TERMS_NEXT_PATH} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
                    Página pública de los Términos nuevos
                  </Link>
                  <Link href={PRIVACY_NEXT_PATH} prefetch={false} className={buttonClassName({ variant: "ghost", size: "sm" })}>
                    Página pública de la Política nueva
                  </Link>
                </>
              )}
            </div>
          </>
        ) : (
          <p style={P}>{LEGAL_ADMIN_COPY.noNext}</p>
        )}
      </Section>

      <Card style={CARD} data-testid="legal-notice" data-notice-state={avail.kind}>
        <h2 style={H2}>Aviso de 15 días</h2>
        {avail.kind === "none" && <p style={P}>{LEGAL_ADMIN_COPY.noNext}</p>}
        {avail.kind === "draft" && <p style={P}>{LEGAL_ADMIN_COPY.draft}</p>}
        {avail.kind === "too_soon" && next && <p style={P}>{tooSoonCopy(next.version, avail.deadline)}</p>}
        {avail.kind === "continue_late" && next && <p style={P}>{continueLateCopy(next.version)}</p>}
        {avail.kind === "ready" && (
          <>
            <p style={P}>{LEGAL_ADMIN_COPY.readyLead}</p>
            <p style={P}>{readyDeadlineCopy(avail.deadline)}</p>
          </>
        )}
        {avail.kind === "completed" && (
          <p style={P} data-notice-completed-on={avail.completedOn}>
            {completedCopy(avail.completedOn, avail.effectiveFrom)}
          </p>
        )}
        {next && sameVersion && (
          <dl style={{ display: "flex", gap: 24, flexWrap: "wrap", margin: 0 }}>
            {/* ZB-15: «Reservados» es vocabulario del núcleo (L4); para quien opera son los intentados. */}
            <Count label="Intentados" value={status.reserved} />
            <Count label="Entregados" value={status.delivered} />
            <Count label="Sin entregar" value={status.failedPending} />
          </dl>
        )}
        {canRetry && <p style={P}>{LEGAL_ADMIN_COPY.retryLead}</p>}
        {next && (canSend || canRetry) && (
          <LegalNoticeActions
            version={next.version}
            canSend={canSend}
            sendMode={avail.kind === "continue_late" ? "continue" : "send"}
            canRetry={canRetry}
          />
        )}
      </Card>

      <Section title="Historial" testId="legal-history">
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
          <thead>
            <tr style={{ textAlign: "left", color: "var(--navy-500)", fontSize: 12.5 }}>
              <th scope="col" style={{ padding: "4px 8px 4px 0", fontWeight: 600 }}>
                Versión
              </th>
              <th scope="col" style={{ padding: "4px 8px", fontWeight: 600 }}>
                Vigente desde
              </th>
              <th scope="col" style={{ padding: "4px 0 4px 8px", fontWeight: 600 }}>
                Aviso completo
              </th>
            </tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.version} data-history-version={h.version} style={{ borderTop: "1px solid var(--navy-100)" }}>
                <td style={{ padding: "6px 8px 6px 0", fontVariantNumeric: "tabular-nums" }}>{h.version}</td>
                <td style={{ padding: "6px 8px" }}>{dateLong(h.version)}</td>
                <td style={{ padding: "6px 0 6px 8px" }}>
                  {h.noticeCompletedOn ? dateLong(h.noticeCompletedOn) : LEGAL_ADMIN_COPY.initialVersion}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Card style={CARD} data-testid="legal-erasure" data-erasure-enabled={String(erasureEnabled)}>
        <h2 style={{ ...H2, display: "flex", gap: 8, alignItems: "center" }}>
          Borrado de fichas a pedido
          {erasureEnabled ? <Tag tone="lime">Habilitado</Tag> : <Tag tone="soft" variant="outline">Apagado</Tag>}
        </h2>
        <p style={P}>{erasureEnabled ? LEGAL_ADMIN_COPY.erasureOn : LEGAL_ADMIN_COPY.erasureOff}</p>
      </Card>
    </div>
  );
}
