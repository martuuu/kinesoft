"use client";

import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useSaveAction } from "@/hooks/use-save-action";
import { Tag } from "@/components/ui/tag";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { ScopeTag } from "../scope-tag";
import { formatDateAR } from "@/lib/format";
import { toARMinutes } from "@/lib/datetime-ar";
import type { SupportSessionRow } from "@/lib/support-session-internal";
import { endSupportAccessForTenant } from "@/lib/support-session-tenant";
import { BRAND_NAME } from "@/lib/brand";

/**
 * Configuración → «Accesos de soporte» (BO3-F; decisión 3 de Martin, literal: «Entrar como soporte» abre el
 * consultorio con banda visible y registro en ese consultorio; sin vencimiento; solo lectura en todo salvo
 * Configuración; sin acceso clínico. Mail al OWNER al empezar. Lista en Configuración).
 *
 * Es la contracara del mail `support_access`: el mail lleva un motivo GENÉRICO a propósito (el que tipea el
 * superadmin es una nota interna que puede nombrar un paciente o un ticket) y remite acá, detrás del login, donde
 * cualquier miembro del consultorio (PL-F1b, decisión de Martin del 16-oct) ve quién entró, cuándo, por qué y cuándo
 * terminó. Los datos llegan de la página (`listSupportSessionsForTenant`, cualquier miembro + RLS del consultorio).
 *
 * T3d-1g (#27, plan §23.5): el consultorio puede TERMINAR un acceso en curso («Terminar acceso», con `useConfirm`) →
 * `endSupportAccessForTenant` (lib/support-session-tenant.ts: `tenant.sensitive`, canal service porque la RLS de M7 es
 * FOR SELECT); el superadmin cae en su próximo request. El botón sale con `canEnd` (= `tenant.sensitive` y no ser el
 * propio soporte): la Secretaria y Facturación ven la lista pero no lo terminan. Antes era solo lectura y el acceso
 * terminaba únicamente cuando soporte salía o cerraba sesión.
 */

/** Cómo terminó cada acceso (`SupportSession.endedReason`). Exportada para el test de render. */
export function supportEndedLabel(reason: string | null): string | null {
  switch (reason) {
    case "exit":
      return "Salió de soporte";
    case "logout":
      return "Cerró sesión";
    case "replaced":
      return "Pasó a otro consultorio";
    case "tenant":
      return "Lo terminó el consultorio";
    default:
      return null;
  }
}

/**
 * «14 oct 2026, 13:27» en hora AR, sea cual sea el TZ del host (Vercel corre en UTC). La hora se arma con
 * `toARMinutes` porque el preset `time` de `formatDateAR` usaba `hour12: false` y el ICU de Node imprimía «24:00» a la
 * medianoche (medido en el test de render). El integrador de BO3 lo pasó a `hourCycle: "h23"`; esto queda igual.
 */
export function supportWhen(iso: string): string {
  const m = toARMinutes(iso) % 1440;
  const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${formatDateAR(iso, "short")}, ${hhmm}`;
}

export function SupportAccessPanel({
  sessions,
  canEnd = false,
}: {
  sessions: SupportSessionRow[];
  /** `tenant.sensitive` y no es el propio soporte: «Terminar acceso» en los accesos en curso. */
  canEnd?: boolean;
}) {
  return (
    // CF5-V puso acá el ancla `#accesos` (de `PATH_HINTS["soporte#accesos"]`: la tarjeta vivía DENTRO de «Soporte»).
    // GA SET-2GE (§2.2 `accesos-soporte`, C-SET2): desde SET-1 es su propia pestaña y los links viejos
    // (`?tab=soporte#accesos`) los resuelve el alias de `lib/path-hints.ts`: el ancla ya no hace falta y se fue. El
    // título de la pestaña lo pinta el cliente; acá quedan las dos secciones con su nombre. `data-set-home`: §2.4 (C-SET6).
    <div data-support-access data-set-home="accesos-soporte" style={{ display: "grid", gap: 14 }}>
      <Card style={{ padding: 20 }} data-support-access-section="que-puede">
        <SectionHead title="Qué puede hacer soporte" />
        <ul
          style={{
            margin: "10px 0 0",
            paddingLeft: 18,
            display: "grid",
            gap: 6,
            fontSize: 13.5,
            lineHeight: 1.5,
            color: "var(--navy-700)",
          }}
        >
          <li>
            Cuando nos pedís ayuda, el equipo de {BRAND_NAME} puede entrar a tu consultorio <strong>como soporte</strong>.
            Cada vez que entra, le avisamos por mail al titular.
          </li>
          <li>
            Ve lo mismo que el rol Secretario/a: agenda, pacientes y turnos, <strong>sin historia clínica</strong>.
          </li>
          <li>
            Todo es <strong>solo lectura</strong>, salvo Configuración: ahí puede crear y modificar (equipo, obras
            sociales, servicios, sedes, horarios y datos del consultorio) para ayudarte.
          </li>
          {/* T3-Z M4: «lo terminás desde acá» solo para quien ve el botón (`canEnd`); la Secretaria y Facturación ven
              la lista pero no lo terminan, así que el copy no les promete un botón que no tienen. */}
          <li>
            Cada acceso queda registrado acá, con el motivo, y termina cuando soporte sale, cierra sesión o{" "}
            {canEnd ? "lo terminás desde acá." : "lo termina el titular o el administrador."}
          </li>
        </ul>
      </Card>

      <Card style={{ padding: 20 }} data-support-access-section="accesos">
        <SectionHead title="Accesos" />
        {sessions.length === 0 ? (
          <p data-support-empty style={{ margin: "10px 0 0", fontSize: 13.5, color: "var(--navy-500)" }}>
            Soporte todavía no entró a tu consultorio.
          </p>
        ) : (
          <ul style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "grid" }}>
            {sessions.map((s) => {
              const ended = supportEndedLabel(s.endedReason);
              return (
                <li
                  key={s.id}
                  data-support-session={s.id}
                  style={{
                    display: "grid",
                    gap: 4,
                    padding: "12px 0",
                    borderTop: "1px solid rgba(15,30,51,0.06)",
                    minWidth: 0,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--navy-900)",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {s.superadminEmail}
                    </span>
                    {s.open && <Tag tone="lime">En curso</Tag>}
                    {s.open && canEnd && <EndSupportAccessButton id={s.id} email={s.superadminEmail} />}
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--navy-500)" }}>
                    Entró el {supportWhen(s.startedAt)}
                    {s.endedAt && (
                      <>
                        {" · "}terminó el {supportWhen(s.endedAt)}
                        {ended ? ` (${ended.toLowerCase()})` : ""}
                      </>
                    )}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--navy-700)", lineHeight: 1.45, overflowWrap: "anywhere" }}>
                    <span style={{ fontWeight: 600 }}>Motivo:</span> {s.reason}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** GA SET-2GE (D-SET-6): título con su alcance. Los accesos son del consultorio: los ve todo el equipo, igual. */
function SectionHead({ title }: { title: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
      <EyebrowLabel>{title}</EyebrowLabel>
      <ScopeTag scope="consultorio" />
    </div>
  );
}

/**
 * «Terminar acceso» de un acceso en curso. Componente aparte para que los hooks (confirm, toast, router) solo se pidan
 * cuando hay botón: el panel sin `canEnd` se sigue armando sin providers (tests de render y quien solo mira).
 */
function EndSupportAccessButton({ id, email }: { id: string; email: string }) {
  const confirm = useConfirm();
  const router = useRouter();
  // CF5-V (§32, §1d): terminar un acceso = acción que cambia el estado de una fila → toast (ok y error). Pasa por
  // `useSaveAction`: «Terminando…» desde el mismo clic y el `ForbiddenError` que tira la action (sin
  // `tenant.sensitive`, o el propio soporte) no llega al error boundary; sale como toast con este título.
  const save = useSaveAction({ errorTitle: "No pudimos terminar el acceso" });

  const end = async () => {
    if (save.busy) return;
    const ok = await confirm({
      title: "¿Terminar el acceso de soporte?",
      message: `${email} deja de ver tu consultorio en su próxima acción.`,
      tone: "danger",
      confirmLabel: "Terminar acceso",
      cancelLabel: "Cancelar",
    });
    if (!ok) return;
    // T3-Z M4: el ok también avisa; sin esto la fila solo cambiaba de estado tras el refresh, sin confirmación.
    const out = await save.run(() => endSupportAccessForTenant({ id }), { key: "end", success: "Acceso terminado" });
    // Ya terminado (soporte salió, u otro miembro lo cortó): la action devuelve el error SIN revalidar. Si tiró, no
    // cambió nada: no hay qué refrescar.
    if (out.kind !== "ok" && out.kind !== "rejected") return;
    // refresh-ok: el rechazo «ya estaba terminado» no revalida y la fila seguiría «En curso»; en el ok es un render
    // de más en una acción rara (no de alta frecuencia como la agenda), a cambio de un solo camino.
    router.refresh();
  };

  return (
    <Button
      type="button"
      variant="ghost"
      onClick={() => void end()}
      disabled={save.busy}
      busy={save.isBusy("end")}
      busyText="Terminando…"
      style={{ marginLeft: "auto" }}
      data-support-end={id}
    >
      Terminar acceso
    </Button>
  );
}
