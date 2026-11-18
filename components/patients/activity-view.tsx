"use client";

/**
 * Patient activity timeline — read-only view of every AuditEvent that
 * touched the patient or any of its child entities (bookings, programs,
 * sessions, files). Grouped by day for a clean timeline.
 *
 * Lazy-loaded: only fetches `getPatientActivity` when the tab opens.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { getPatientActivity } from "@/lib/patients";
import type { ActivityEvent } from "@/lib/patients-types";

export function ActivityView({ patientId }: { patientId: string }) {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getPatientActivity(patientId, { limit: 80 })
      .then((rows) => {
        if (cancelled) return;
        setEvents(rows);
        setLoading(false);
      })
      .catch(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  if (loading) {
    return (
      <Card style={{ padding: 18, textAlign: "center", color: "var(--navy-500)" }}>
        Cargando actividad…
      </Card>
    );
  }
  return <ActivityTimeline events={events} />;
}

/**
 * CZ-HCU (ZA-3 de BC2, PA-10 enmendado): la Actividad filtra los eventos de HC por la visibilidad de su raíz o su autor,
 * así que una lista vacía no quiere decir que no pasó nada; «Todavía no hay actividad registrada» lo afirmaba. Literal del
 * brief de CZ §35.4 (d).
 */
export const ACTIVITY_EMPTY = "Sin movimientos que puedas ver.";

/**
 * EV2-3d: la lista sin el fetch, separada para poder montarla en un render test estático (`renderToStaticMarkup` no
 * corre efectos) con eventos reales de evoluciones e impresión.
 */
export function ActivityTimeline({ events }: { events: ActivityEvent[] }) {
  if (events.length === 0) {
    return (
      <Card style={{ padding: 18, textAlign: "center", color: "var(--navy-500)" }}>
        {ACTIVITY_EMPTY}
      </Card>
    );
  }

  // Group by date for a clean timeline.
  const groups = new Map<string, ActivityEvent[]>();
  for (const ev of events) {
    const k = ev.createdAt.toLocaleDateString("es-AR", {
      day: "2-digit",
      month: "long",
      year: "numeric",
      timeZone: "America/Argentina/Buenos_Aires",
    });
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(ev);
  }

  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <div
        style={{
          padding: "14px 18px",
          borderBottom: "1px solid rgba(15,30,51,0.06)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              color: "var(--navy-300)",
              textTransform: "uppercase",
              letterSpacing: "0.06em",
            }}
          >
            Actividad
          </div>
          <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
            {/* ZB-13: «historia clínica», nunca «HC» suelto en la UI. */}
            {events.length} eventos · todo cambio sobre la historia clínica queda registrado.
          </div>
        </div>
      </div>
      <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 18 }}>
        {Array.from(groups.entries()).map(([date, items]) => (
          <div key={date}>
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "var(--navy-300)",
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                marginBottom: 8,
              }}
            >
              {date}
            </div>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
              {items.map((ev) => (
                <li
                  key={ev.id}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "60px 1fr auto",
                    gap: 12,
                    alignItems: "center",
                    padding: "8px 12px",
                    borderRadius: 10,
                    background: "rgba(246,249,253,0.6)",
                    border: "1px solid rgba(15,30,51,0.04)",
                  }}
                >
                  <span className="k-mono" style={{ fontSize: 11, color: "var(--navy-500)" }}>
                    {ev.createdAt.toLocaleTimeString("es-AR", {
                      hour: "2-digit",
                      minute: "2-digit",
                      hourCycle: "h23",
                      timeZone: "America/Argentina/Buenos_Aires",
                    })}
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>
                      {activityLabel(ev)}
                    </div>
                    <div style={{ fontSize: 11, color: "var(--navy-500)" }}>
                      {entityLabel(ev.entity)}
                      {ev.actorName ? ` · ${ev.actorName}` : ""}
                    </div>
                  </div>
                  {ev.payload && Object.keys(ev.payload).length > 0 && (
                    <details>
                      <summary
                        style={{
                          fontSize: 11,
                          color: "var(--sky-700)",
                          cursor: "pointer",
                          fontWeight: 600,
                        }}
                      >
                        ver detalle
                      </summary>
                      <pre
                        style={{
                          marginTop: 6,
                          padding: 8,
                          background: "rgba(15,30,51,0.05)",
                          borderRadius: 8,
                          fontSize: 11,
                          maxWidth: 280,
                          overflow: "auto",
                        }}
                      >
                        {JSON.stringify(ev.payload, null, 2)}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

/**
 * BC1 (IMP-UI4): el rótulo del evento puede depender del payload, no solo de la acción. `patient.reassign` lo emiten
 * tres caminos (el drawer de un paciente, «Asignar a…» en lote con `bulk: true` y, sin profesional, el pase a
 * «Consultorio común»), y en la línea de tiempo eran todos «Re-asignado a otro profesional». Solo se leen claves
 * booleanas o ids (`bulk`, `to`): el payload no lleva PHI y el rótulo tampoco.
 */
export function activityLabel(ev: Pick<ActivityEvent, "action" | "payload">): string {
  if (ev.action === "patient.reassign") {
    const p = ev.payload ?? {};
    const toCommon = "to" in p && p.to === null;
    if (p.bulk === true) return toCommon ? "Pasado a «Consultorio común» en lote" : "Asignado en lote a un profesional";
    if (toCommon) return "Pasado a «Consultorio común»";
  }
  return humanizeAction(ev.action);
}

function humanizeAction(action: string): string {
  const map: Record<string, string> = {
    "patient.read": "HC consultada",
    "patient.read.basic": "Datos básicos consultados",
    "patient.update": "Datos actualizados",
    "patient.create": "Paciente creado",
    "patient.delete": "Paciente eliminado",
    "patient.archive": "Paciente archivado",
    "patient.unarchive": "Paciente restaurado",
    "patient.coverage.update": "Cobertura actualizada",
    "patient.reassign": "Re-asignado a otro profesional",
    "patient.bulk_archive": "Archivado en lote",
    "patient.bulk_unarchive": "Restaurado en lote",
    "patient.portal_invite": "Invitado al portal",
    "patient.portal_invite.resend": "Invitación al portal reenviada",
    "patient.portal.unlink": "Desvinculado del portal (archivado)",
    // BC4 (C-ARC8): Plataforma restauró la cuenta del portal y la ficha volvió a quedar vinculada (payload `{ userId }`).
    "patient.portal.relink": "Vinculado de nuevo al portal",
    "patient.share.update": "Permisos de acceso actualizados",
    // BC2 (R-PAT / U-PAT): «Compartir mi historia clínica con…» y «Dejar de compartir» escriben grants (payload solo ids).
    "hc.grant": "Compartió su historia clínica",
    "hc.revoke": "Dejó de compartir su historia clínica",
    "hc.confirm": "Confirmó una sesión",
    // PP-STAFF2: domicilio de la ficha (el audit no lleva el domicilio, solo si se borró) y ejercicios compartidos (XS).
    "patient.address.update": "Domicilio actualizado",
    // CF6d (C-QF-NOTE4): la «Nota del consultorio» (perfil o import). El payload es `{ length, cleared, source,
    // batchId? }`: nunca lleva el texto, así que el rótulo tampoco lo dice (ni si se borró: «ver detalle» lo muestra).
    "patient.officeNote.update": "Nota del consultorio actualizada",
    "patient.exerciseShare.share": "Ejercicio compartido",
    "patient.exerciseShare.update": "Indicación del ejercicio compartido cambiada",
    "patient.exerciseShare.revoke": "Ejercicio compartido quitado",
    // F1 (EJ-XS, C-EJ12): payload `{ patientId, exerciseId }` como share/update/revoke → caen en la línea de tiempo.
    "patient.exerciseShare.link.create": "Link público del ejercicio creado",
    "patient.exerciseShare.link.rotate": "Link público del ejercicio regenerado",
    "patient.exerciseShare.link.disable": "Link público del ejercicio desactivado",
    // BC1 (IMP-COMMIT / M30): importación de pacientes. `autoAssign` lo escribe el trigger `Booking_import_autoassign`
    // (sin actor: es el sistema al agendar el primer turno de un importado en «Consultorio común»).
    "patient.import.fill": "Datos completados desde una importación",
    "patient.import.reactivate": "Reactivado por una importación",
    "patient.import.autoAssign": "Asignado al profesional de su primer turno",
    "booking.create": "Turno creado",
    "booking.update": "Turno actualizado",
    // `booking.delete` queda para el historial anterior a BC4: desde M34 un turno se archiva (C-ARC6), no se borra.
    "booking.delete": "Turno eliminado",
    // BC4 (C-ARC4/C-ARC10): archivar deja el turno cancelado y fuera de la agenda; restaurar lo devuelve CANCELLED.
    "booking.archive": "Turno archivado",
    "booking.restore": "Turno restaurado",
    "booking.series.create": "Serie de turnos creada",
    "booking.plan.create": "Plan creado desde la agenda",
    "booking.public.create": "Reserva pública creada",
    "booking.batch.create": "Turnos creados en lote",
    "booking.plan_remove": "Turno sacado del plan",
    "booking.cancel.plan": "Turno cancelado al cambiar el estado del plan",
    "booking.cancel.replan": "Turno cancelado al re-planificar",
    "booking.cancel.plan-session-archive": "Turno cancelado al archivar la sesión",
    "booking.cancel.bulk": "Turno cancelado",
    "program.create": "Plan creado",
    "program.update": "Plan editado",
    "program.delete": "Plan eliminado",
    "program.status": "Estado del plan cambiado",
    // S22b (ES3): acciones de Planes P2 (lib/plans-*.ts). El detalle del
    // payload ya viene por allowlist del server; acá solo el nombre legible.
    "program.archive": "Plan archivado",
    "program.restore": "Plan restaurado",
    "program.generate": "Turnos del plan agendados",
    "program.move_series": "Turnos del plan movidos",
    "program.replan": "Plan re-planificado",
    "plan.replan": "Plan re-planificado",
    "program.reprice": "Precio del plan cambiado",
    "program.sessions.add": "Sesiones agregadas al plan",
    "program.sessions.archive": "Sesiones del plan archivadas",
    "program.session.restore": "Sesión del plan restaurada",
    "program.link_booking": "Turno vinculado a una sesión del plan",
    "program.adopt_series": "Turnos sumados al plan",
    "program.authorization.renew": "Autorización de la obra social renovada",
    "planTemplate.apply": "Plantilla aplicada",
    "session.create": "Sesión agregada",
    "session.complete": "Sesión cerrada",
    // EV2-D19: lo que la sesión llamaba «Cargar evolución» (notas, RPE, EVA) ahora es «Registrar sesión»; «Evolución»
    // queda para la evolución de HC (`clinicalNote.*`), así el historial no muestra dos «Evolución cargada» distintas.
    "session.evolution": "Sesión registrada",
    "session.meta.update": "Sesión editada",
    "session.reschedule": "Sesión reprogramada",
    "session.delete": "Sesión eliminada",
    "sessionExercise.create": "Ejercicio asignado",
    "sessionExercise.update": "Ejercicio editado",
    "sessionExercise.delete": "Ejercicio quitado",
    "sessionExercise.bulkCreate": "Ejercicios asignados en lote",
    "patientFile.upload": "Archivo subido",
    "patientFile.delete": "Archivo eliminado",
    // BC4 (D-ARC-5): «Eliminar» de Archivos pasó a «Archivar» (el objeto queda en Storage); payload solo ids.
    "patientFile.archive": "Archivo movido a Archivados",
    "patientFile.restore": "Archivo restaurado",
    "patientFile.download": "Archivo descargado",
    // EV2 (EV2-D16, EV2-D11): fichas de HC e impresión auditada. El payload trae ids, revisión y tipo; nunca texto.
    // FC-3h2 (Anexo B): «evolución» → «ficha»; «Evolución» queda solo como tipo de ficha (CLINICAL_NOTE_KIND_LABEL).
    "clinicalNote.create": "Ficha cargada",
    "clinicalNote.edit": "Ficha editada",
    "clinicalNote.amend": "Enmienda agregada a una ficha",
    "clinicalNote.void": "Ficha anulada",
    "clinicalRecord.print": "Historia clínica impresa",
    // FC (C-FC7): compartir/dejar de compartir con el paciente (auditInTx) y descargas (auditSecurityEvent). La
    // importación de Word se audita como `clinicalNote.create` con `imported: true` (FC-2a, regla 6).
    "patientDocument.share": "Ficha compartida con el paciente",
    // T4-Z: en frase, con sujeto (antes «Ficha que dejó de compartirse» no se entendía en una lista de eventos).
    "patientDocument.revoke": "Se dejó de compartir una ficha con el paciente",
    "patientDocument.download": "El paciente descargó una ficha compartida",
    "clinicalNote.download": "Ficha descargada",
    "clinicalRecord.download": "Historia clínica descargada",
  };
  return map[action] ?? action;
}

/** Entidad del audit → nombre en castellano (antes se mostraba el modelo de Prisma). */
function entityLabel(entity: string): string {
  const map: Record<string, string> = {
    Patient: "Paciente",
    Booking: "Turno",
    TreatmentProgram: "Plan",
    Session: "Sesión",
    SessionExercise: "Ejercicio de la sesión",
    PatientFile: "Archivo",
    ProgramAuthorization: "Autorización de la OS",
  };
  return map[entity] ?? entity;
}
