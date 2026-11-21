"use client";

/**
 * Configuración → Directorio (DIR-3c, contrato C-DIR9; DIR-D9, DIR-D25).
 *
 * Qué hace el consultorio acá:
 *   • prende/apaga «Mostrar el consultorio en el directorio» (`setDirectoryListed`, de `tenant.admin`; **soporte lo ve
 *     y no lo cambia**: la action lo rechaza con su copy y acá ni se ofrece);
 *   • ve la descripción pública DE SOLO LECTURA, con el enlace a «Sitio web» (GA SET-2S, §2.4 «un solo hogar»): es la
 *     misma columna (`Tenant.publicDescription`) y tenía dos editores; el hogar quedó en Sitio web, que es donde se ve
 *     con el resto de lo que muestra la página. `setPublicDescription` sigue existiendo (sin llamador en la UI);
 *   • ve si de verdad aparece: el directorio pide lo mismo que el turnero (C-DIR4: turnero del consultorio prendido y
 *     al menos un profesional reservable) y que Plataforma no lo haya ocultado. Cada condición se muestra con su
 *     estado en vez de un «no aparece» sin explicación;
 *   • ve el estado del perfil público de cada profesional (publicado / sin perfil publicado / oculto por Plataforma)
 *     SIN poder editarlo: el perfil es de la persona (consentimiento propio, Ley 25.326) y se edita en
 *     «Mi perfil público» de su cuenta;
 *   • link a la vista pública según el modo (`preview`: «vista previa», no indexada; `public`: la página).
 *
 * Los datos llegan del loader de `/configuracion` (misma tx de PF2 + una lectura de estados por el canal service):
 * nada se pide al abrir la pestaña. Las actions revalidan `/configuracion` y su respuesta trae el árbol nuevo (sin
 * `router.refresh()`, PF-0d).
 *
 * Formularios: el switch guarda al toque (como el de «Turnos online»). Sin formularios en línea desde SET-2S:
 * `onDirtyChange` se sigue aceptando (lo pasa el cliente de Configuración) y nunca se levanta.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { IconAlert, IconCheck, IconX } from "@/components/ui/icons";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { useSaveAction } from "@/hooks/use-save-action";
import { setDirectoryListed } from "@/lib/directory-settings";
import { DIRECTORY_SUPPORT_DENIED } from "@/lib/directory-constants";
import { CONFIG_TAB_LABEL, PATH_HINTS } from "@/lib/path-hints";
import { BRAND_NAME } from "@/lib/brand";
import type {
  ConfiguracionDirectoryData,
  DirectoryPractitionerRow,
  DirectoryProfileStatus,
} from "@/lib/configuracion-page-loader";
import { Switch, ErrorBox } from "../controls";

/** `char_length` de Postgres cuenta code points (como la action): un emoji es 1, no 2. */
export function descriptionLength(s: string): number {
  return [...s.trim()].length;
}

export type DirectoryCheck = { key: string; ok: boolean; label: string; hint?: string };

/**
 * Puro: las condiciones para aparecer (C-DIR4), en el orden en que se resuelven. «Profesional en el turnero» es lo
 * que el consultorio controla desde acá; que además tenga un servicio online lo dice el hint (lo exige el turnero).
 */
export function directoryChecks(d: Pick<ConfiguracionDirectoryData, "listed" | "turneroOn" | "hidden" | "practitioners">): DirectoryCheck[] {
  const inTurnero = d.practitioners.filter((p) => p.inTurnero).length;
  return [
    { key: "listed", ok: d.listed, label: "Elegiste mostrar el consultorio" },
    {
      key: "turnero",
      ok: d.turneroOn,
      label: "El turnero online está prendido",
      hint: d.turneroOn ? undefined : `El directorio necesita el turnero prendido. Prendelo en ${CONFIG_TAB_LABEL.turnero}.`,
    },
    {
      key: "pros",
      ok: inTurnero > 0,
      label: "Hay al menos un profesional en el turnero",
      hint:
        inTurnero > 0
          ? undefined
          : "Prendé «Aparece en el turnero online» en Profesionales, con al menos un servicio online.",
    },
    {
      key: "moderation",
      ok: d.hidden === null,
      label: "Sin observaciones de Plataforma",
    },
  ];
}

const STATUS_LABEL: Record<DirectoryProfileStatus, string> = {
  published: "Perfil publicado",
  hidden: "Oculto por Plataforma",
  none: "Sin perfil publicado",
};

/** Puro: el texto de la fila de un profesional (exportado para el test). */
export function practitionerDirectoryNote(p: Pick<DirectoryPractitionerRow, "status" | "inTurnero">): string {
  if (!p.inTurnero) return "No está en el turnero: no aparece en el directorio aunque publique su perfil.";
  if (p.status === "published") return "Aparece en el directorio con su perfil.";
  if (p.status === "hidden") return "Plataforma ocultó su perfil. Si es un error, escribinos desde Soporte.";
  return "No aparece con perfil propio: los pacientes lo ven al sacar turno. Puede publicar su perfil desde «Mi perfil público».";
}

export function DirectoryPanel({
  directory,
  support = false,
}: {
  directory: ConfiguracionDirectoryData;
  /** Sesión de soporte: todo en solo lectura (DIR-D9). */
  support?: boolean;
  /** Sin formularios en línea desde SET-2S (ver la cabecera): se acepta y no se usa. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const d = directory;
  const checks = directoryChecks(d);
  const visible = checks.every((c) => c.ok);
  const publicPath = `/consultorios/${encodeURIComponent(d.slug)}`;

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {d.hidden && (
        <div
          role="alert"
          style={{
            display: "flex",
            gap: 10,
            alignItems: "flex-start",
            padding: "12px 14px",
            borderRadius: "var(--r-sm)",
            background: "var(--danger-bg)",
            border: "1px solid var(--danger-border)",
            color: "var(--danger-fg)",
            fontSize: 13,
            lineHeight: 1.45,
          }}
        >
          <IconAlert size={16} />
          <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            <strong>Plataforma ocultó el consultorio: {d.hidden.reason}</strong>
            <div style={{ marginTop: 2 }}>Mientras siga oculto no aparece en el directorio. Si querés revisarlo, escribinos desde Soporte.</div>
          </div>
        </div>
      )}

      {support && (
        <div
          role="note"
          style={{
            padding: "10px 12px",
            borderRadius: "var(--r-sm)",
            background: "var(--warn-bg)",
            border: "1px solid var(--warn-border)",
            color: "var(--warn-fg)",
            fontSize: 12.5,
          }}
        >
          {DIRECTORY_SUPPORT_DENIED} Ves todo en solo lectura.
        </div>
      )}

      <ListedCard directory={d} support={support} checks={checks} visible={visible} publicPath={publicPath} />
      <DescriptionCard description={d.description} />
      <PractitionersCard practitioners={d.practitioners} />
    </div>
  );
}

function ListedCard({
  directory: d,
  support,
  checks,
  visible,
  publicPath,
}: {
  directory: ConfiguracionDirectoryData;
  support: boolean;
  checks: DirectoryCheck[];
  visible: boolean;
  publicPath: string;
}) {
  const [on, setOn] = useState(d.listed);
  // CF5-V (§32, §1d): toggle optimista → sin toast de éxito (antes salía «El consultorio se va a mostrar…», que repetía
  // lo que ya dice «Hoy aparece en el directorio» debajo); solo el error, inline, y la vuelta atrás. Pasa por
  // `useSaveAction`: antes un throw de la action (red caída) llegaba al error boundary de la pestaña.
  // Re-render (regla (b)): la copia sigue a `d.listed` cuando llega el árbol revalidado.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  const error = save.error;
  useEffect(() => setOn(d.listed), [d.listed]);

  const toggle = async () => {
    if (support || pending) return;
    const next = !on;
    setOn(next);
    const out = await save.run(() => setDirectoryListed(next), { key: "listed" });
    if (out.kind === "rejected" || out.kind === "thrown") setOn(!next);
  };

  // Lo que el server devolvió manda; mientras tanto, el switch optimista.
  const shown = checks.map((c) => (c.key === "listed" ? { ...c, ok: on } : c));

  return (
    <Card style={{ padding: 18, display: "grid", gap: 14 }}>
      <div>
        <EyebrowLabel>Directorio de profesionales</EyebrowLabel>
        <p style={{ fontSize: 13, color: "var(--navy-500)", margin: "4px 0 0", lineHeight: 1.5 }}>
          Los pacientes buscan en {BRAND_NAME} por especialidad, cobertura y zona. Se muestran el nombre del consultorio,
          la descripción, las sedes, el teléfono y los profesionales que publicaron su perfil. Nunca precios ni datos de
          pacientes.
        </p>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Switch
          on={on}
          onChange={() => void toggle()}
          disabled={support || pending}
          aria-label="Mostrar el consultorio en el directorio"
        />
        <span style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)" }}>
          Mostrar el consultorio en el directorio
        </span>
      </div>
      {error && (
        <div role="alert">
          <ErrorBox>{error}</ErrorBox>
        </div>
      )}

      <div>
        <div style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)", marginBottom: 6 }} aria-live="polite">
          {visible && on ? "Hoy aparece en el directorio." : "Hoy no aparece en el directorio."}
        </div>
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {shown.map((c) => (
            <li key={c.key} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
              <span
                aria-hidden="true"
                style={{
                  flexShrink: 0,
                  marginTop: 1,
                  width: 18,
                  height: 18,
                  borderRadius: 999,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: c.ok ? "var(--success-bg)" : "var(--warn-bg)",
                  color: c.ok ? "var(--success-fg)" : "var(--warn-fg)",
                }}
              >
                {c.ok ? <IconCheck size={11} /> : <IconX size={10} />}
              </span>
              <span style={{ minWidth: 0 }}>
                <span style={{ color: "var(--navy-900)" }}>
                  {c.label}
                  <span className="k-sr-only">{c.ok ? " (listo)" : " (falta)"}</span>
                </span>
                {c.hint && !c.ok && (
                  <span style={{ display: "block", fontSize: 12, color: "var(--navy-500)", marginTop: 2 }}>{c.hint}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {visible && on && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          <a href={publicPath} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700, color: "var(--sky-700)" }}>
            {d.mode === "preview" ? "Ver la vista previa" : "Ver la página pública"}
          </a>
          {d.mode === "preview" && (
            <span style={{ fontSize: 12, color: "var(--navy-500)" }}>
              El directorio está en vista previa: se ve con el link, pero todavía no aparece en buscadores.
            </span>
          )}
          <span style={{ fontSize: 12, color: "var(--navy-300)" }}>Los cambios pueden tardar unos minutos en verse.</span>
        </div>
      )}
    </Card>
  );
}

export const DIRECTORY_DESCRIPTION_COPY = {
  title: "Descripción pública",
  lead: "Es la misma que muestra el sitio del consultorio. Se ve en la página del consultorio en el directorio.",
  empty: "Todavía no hay descripción.",
  where: "La descripción se edita en",
} as const;

/**
 * GA SET-2S (C-SET6, §2.4): la descripción de solo lectura, con el enlace a su hogar (`sitio-web`). Quien abre el
 * Directorio siempre puede abrir Sitio web (las dos piden lo delicado), así que el enlace no se cae por permisos.
 */
function DescriptionCard({ description }: { description: string | null }) {
  const text = (description ?? "").trim();
  return (
    <Card data-set-link="descripcion" style={{ padding: 18, display: "grid", gap: 8 }}>
      <div>
        <EyebrowLabel>{DIRECTORY_DESCRIPTION_COPY.title}</EyebrowLabel>
        <p style={{ fontSize: 12.5, color: "var(--navy-500)", margin: "4px 0 0", lineHeight: 1.45 }}>
          {DIRECTORY_DESCRIPTION_COPY.lead}
        </p>
      </div>
      {text ? (
        <p
          data-directory-description
          style={{ margin: 0, fontSize: 13.5, color: "var(--navy-900)", lineHeight: 1.5, whiteSpace: "pre-line", overflowWrap: "anywhere" }}
        >
          {text}
        </p>
      ) : (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-300)" }}>{DIRECTORY_DESCRIPTION_COPY.empty}</p>
      )}
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)" }}>
        {DIRECTORY_DESCRIPTION_COPY.where}{" "}
        <PathHintLink hint={PATH_HINTS["sitio-web"]} showWithin={false} />.
      </p>
    </Card>
  );
}

function PractitionersCard({ practitioners }: { practitioners: DirectoryPractitionerRow[] }) {
  return (
    <Card style={{ padding: 18, display: "grid", gap: 10 }}>
      <div>
        <EyebrowLabel>Profesionales</EyebrowLabel>
        <p style={{ fontSize: 13, color: "var(--navy-500)", margin: "4px 0 0", lineHeight: 1.5 }}>
          Cada profesional decide si publica su perfil (nombre, matrícula, presentación) desde «Mi perfil público», en
          el menú de su cuenta. Es un dato personal: el consultorio lo ve, pero no lo puede editar. Sus especialidades
          se cargan en Profesionales.
        </p>
      </div>
      {practitioners.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--navy-500)" }}>
          Todavía no hay profesionales con la invitación aceptada.
        </div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {practitioners.map((p) => (
            <li
              key={p.practitionerId}
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "6px 12px",
                padding: "10px 12px",
                borderRadius: "var(--r-sm)",
                border: "1px solid rgba(15,30,51,0.08)",
              }}
            >
              <span style={{ fontSize: 14, fontWeight: 700, color: "var(--navy-900)", minWidth: 0, overflowWrap: "anywhere" }}>
                {p.name}
              </span>
              <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                <Tag tone={p.status === "published" ? "lime" : "soft"}>{STATUS_LABEL[p.status]}</Tag>
                {!p.inTurnero && <Tag tone="soft">No está en el turnero</Tag>}
              </span>
              <span style={{ flexBasis: "100%", fontSize: 12, color: "var(--navy-500)" }}>{practitionerDirectoryNote(p)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
