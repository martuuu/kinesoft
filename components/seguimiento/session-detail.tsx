"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { SessionExerciseStatus } from "@prisma/client";
import { Card } from "@/components/ui/card";
import { Tag } from "@/components/ui/tag";
import { Button } from "@/components/ui/button";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction, type SaveAction } from "@/hooks/use-save-action";
import { Avatar } from "@/components/ui/avatar";
import { IconArrow, IconCheck, IconPlus, IconX } from "@/components/ui/icons";
import { SortableList } from "@/components/ui/sortable-list";
import {
  addSessionExercise,
  completeSessionFromSeguimiento,
  loadSessionEvolution,
  removeSessionExercise,
  reorderSessionExercises,
  updateSessionExercise,
  updateSessionMeta,
  type getSessionDetail,
} from "@/lib/sessions";
import { DISCIPLINE_TAG_SLUGS } from "@/lib/plans-constants";
import { planDeepLinkHref } from "@/lib/plans-deeplink";
import { ExerciseSearchPicker } from "@/components/ui/exercise-search-picker";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useUnsavedGuard } from "@/components/seguimiento/use-unsaved-guard";
import { DisciplineChip } from "@/components/planes/discipline-chip";
import styles from "./seguimiento.module.css";
import type { FichaDrawerProps, FichaFormCreateMode } from "@/components/fichas/fichas-ui-types";
import {
  AGENDAR_PARAM,
  SEGUIMIENTO_COPY,
  SEGUIMIENTO_SAVE_COPY,
  SESSION_SAVE_OPTIONS,
  createPatchCoalescer,
  dischargeCopy,
  isSessionWithoutEvolution,
  sameSessionMetaDraft,
  sessionClinicalNoteAction,
  sessionMetaDraftFrom,
  sessionMetaPayload,
  sessionCounterLabel,
  sessionHeading,
  sortByOrdinal,
  type SessionClinicalNote,
  type SessionMetaDraft,
} from "@/components/seguimiento/seguimiento-model";
import {
  SESSION_CLINICAL_UI_COPY,
  canRemoveSessionExercise,
  sessionClinicalUi,
  type SessionClinicalMode,
} from "@/components/seguimiento/session-clinical-model";

/**
 * P3.Z (gate de bundle de ES3): "Agendar" (S20) arrastra la tabla de preview
 * del motor; `/seguimiento/[sessionId]` pasó de 177 a 191 kB gz con el modal
 * eager. Lazy: solo se descarga al abrirlo (o con `?agendar=1`).
 */
const ScheduleSessionModal = dynamic(
  () => import("@/components/seguimiento/schedule-session-modal").then((m) => m.ScheduleSessionModal),
  { ssr: false, loading: () => null }
);

/**
 * BC2 W3 (C-HCR6): «Confirmar» la sesión del suplente. Lazy: solo lo ve el equipo con una sesión pendiente, y así el
 * módulo de permisos de HC no entra al primer pintado de /seguimiento/[id].
 */
const SessionConfirmButton = dynamic(
  () => import("@/components/seguimiento/session-confirm-button").then((m) => m.SessionConfirmButton),
  { ssr: false, loading: () => null }
);

/**
 * PF1.2 (C-PF2): el editor de la ficha (Tiptap, diagnósticos) no está en el primer pintado: baja al primer «Cargar
 * ficha» y se precarga en hover/foco del botón. [FC-3h] Es el MISMO `FichaDrawer` de la HC del perfil y de la agenda,
 * con el MISMO especificador que `evoluciones-view.tsx` (un solo chunk: el runtime de webpack no suma entrada y
 * /seguimiento/[sessionId] queda +0). Antes pasaba por el shim de EV2 `note-editor-drawer`.
 */
const loadNoteEditor = () => import("@/components/fichas/ficha-drawer");
const FichaDrawer = dynamic<FichaDrawerProps>(() => loadNoteEditor().then((m) => m.FichaDrawer), {
  ssr: false,
  loading: () => null,
});

/**
 * Con qué `mode` se abre la ficha desde una sesión. Puro y exportado: desde PF1.2 el editor se monta recién al primer
 * click (chunk dinámico), así que el render test fija el contrato acá y no en el HTML inicial.
 * - Contrato A1 (EV2-Z): el editor dice de quién es («Paciente: Apellido, Nombre»).
 * - [FC-3h] `fixedBooking`: el turno activo de la sesión, fijo (el chip no se cambia). El DTO de la sesión no trae
 *   estado ni profesional del turno; el chip no los muestra y la action solo recibe el `bookingId`, así que van
 *   neutros. `hasLiveNote: false`: solo se ofrece con `canCreate` del server. Arranca en «Evolución» (en una sesión de
 *   plan es lo común; el tipo se cambia en el radio).
 */
export function sessionNoteEditorMode(
  session: { program: { patient: { firstName: string; lastName: string } } },
  clinicalNote: Pick<SessionClinicalNote, "patientId" | "booking">
): FichaFormCreateMode {
  return {
    type: "create",
    patientId: clinicalNote.patientId,
    patientName: `${session.program.patient.lastName}, ${session.program.patient.firstName}`,
    patientHasNotes: true,
    fixedBooking: { ...clinicalNote.booking, status: "CONFIRMED", practitionerId: null, hasLiveNote: false },
  };
}

/**
 * El DTO es el de `getSessionDetail` tal cual (no una copia a mano del
 * `include`): S12b le sumó `ordinal`/`totalLive` y `scheduledFor` en las
 * sesiones del plan, y una copia vieja no lo veía.
 */
export type SessionDTO = NonNullable<Awaited<ReturnType<typeof getSessionDetail>>>;

/**
 * P3.Z (F3b): `?agendar=1` (bucket "Sin turno") quedaba en la URL después de
 * abrir el modal: recargar, volver atrás o compartir el link lo reabría. Puro:
 * la URL relativa sin el param (conserva el resto y el hash), o `null` si no
 * hay nada que limpiar.
 */
export function urlWithoutAgendarParam(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has(AGENDAR_PARAM)) return null;
  url.searchParams.delete(AGENDAR_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function SessionDetail({
  session,
  scheduledLabel,
  canSchedule = false,
  autoOpenSchedule = false,
  clinicalNote = null,
}: {
  session: SessionDTO;
  /** Pre-formatted on the server — see the note in the page component. */
  scheduledLabel: string;
  /**
   * "Agendar" (S20): la sesión es "sin turno" y el actor puede agendarla
   * (`listSchedulablePlanSessions` en la página: módulo `planes` +
   * `plans.schedule`). La barrera real es `generatePlanBookings`.
   */
  canSchedule?: boolean;
  /** `?agendar=1` desde el bucket "Sin turno": abre el modal al entrar. */
  autoOpenSchedule?: boolean;
  /**
   * EV2-D19: la evolución de HC del turno activo de la sesión, calculada en la
   * página con `getBookingClinicalNote` (null = sin turno, sin acceso o sin el
   * módulo `evoluciones`: no se ofrece nada). La barrera es `createClinicalNote`.
   */
  clinicalNote?: SessionClinicalNote | null;
}) {
  const router = useRouter();
  const completed = !!session.completedAt;
  // Guardada en esta pantalla: hasta que la revalidación traiga la prop nueva, ya
  // no se ofrece crear otra (EV2-D2: una viva por turno).
  const [noteSaved, setNoteSaved] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  // Se monta al primer «Cargar ficha» (así el chunk dinámico no baja con la página) y queda montado para que el
  // Drawer anime el cierre.
  const [noteMounted, setNoteMounted] = useState(false);
  const noteState: SessionClinicalNote | null = clinicalNote
    ? { ...clinicalNote, hasLiveNote: clinicalNote.hasLiveNote || noteSaved }
    : null;
  const noteAction = sessionClinicalNoteAction(noteState);
  // BC2 W3 (C-HCR6): qué de lo clínico de la sesión ve y escribe quien mira (lo decidió el server: `session.clinical`;
  // lo que no se ve ya viene en null). La parte operativa (cerrar, agendar, ejercicios sin nota) no cambia.
  const cui = sessionClinicalUi(session.clinical);
  // Tag "Sin evolución": la cerró la agenda ("Atendido") y no tiene nada cargado
  // (ni la meta de la sesión ni una evolución de HC viva del turno, EV2-D18). BC2: solo si lo clínico se ve (si no,
  // los campos vienen en null y el tag mentiría).
  const withoutEvolution = cui.probeEvolution && isSessionWithoutEvolution(session, { hasClinicalNote: !!noteState?.hasLiveNote });
  // "Registrar sesión" (EV2-D19) depende SOLO de la meta de la sesión, no de la
  // evolución de HC (EV2-Z A2): con la HC cargada y sin registro, el panel tiene que
  // seguir abierto para registrar la sesión del plan. BC2: registrar escribe lo clínico → solo quien lo escribe.
  const unrecorded = cui.canRecord && isSessionWithoutEvolution(session);
  const editable = cui.notes === "edit" && (!completed || unrecorded);
  const diagnosis = session.program.case?.diagnoses?.[0]?.condition?.name ?? null;
  const discipline = session.program.discipline ?? null;
  // CF5-H (§32): un solo hook para «Cerrar sesión», «Registrar sesión» y «Guardar anotaciones» (las tres escriben la
  // meta de la misma sesión: nunca dos a la vez). Antes eran transitions async sin try: un throw (sin red, deploy
  // nuevo) llegaba al error boundary y se perdían las anotaciones sin guardar. Re-render: (a) las tres revalidan
  // /seguimiento/[id] y el borrador vuelve a coincidir con las props.
  const save = useSaveAction({ errorTo: "inline" });
  // C-HCR6: la sesión del suplente queda «Pendiente de confirmar» hasta que la confirma el responsable o el equipo.
  const pendingBlock = cui.pending ? (
    <div
      data-testid="session-pending-confirmation"
      role="status"
      style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
    >
      <Tag tone="sky">{SESSION_CLINICAL_UI_COPY.pendingTag}</Tag>
      <span style={{ fontSize: 12, color: "var(--navy-500)", flex: "1 1 200px" }}>
        {cui.canConfirm
          ? session.clinical?.clinicalAuthorName
            ? SESSION_CLINICAL_UI_COPY.pendingHintTeamBy(session.clinical.clinicalAuthorName)
            : SESSION_CLINICAL_UI_COPY.pendingHintTeam
          : SESSION_CLINICAL_UI_COPY.pendingHintAuthor}
      </span>
      {cui.canConfirm && <SessionConfirmButton sessionId={session.id} disabled={save.busy} />}
    </div>
  ) : null;
  // Dónde se pinta `save.error`: el de «Guardar anotaciones» en la tarjeta de anotaciones (como antes), el resto arriba.
  const [errorAt, setErrorAt] = useState<"top" | "notes">("top");
  // Validación del cliente (antes de llamar al server): no pasa por el hook.
  const [localError, setLocalError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // D22: el cierre devolvió `suggestDischarge` → banner "¿Le das el alta?".
  // Nunca se autocompleta el plan: el alta se da desde la tab Planes.
  const [dischargeSuggested, setDischargeSuggested] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(autoOpenSchedule && canSchedule && !completed);
  // Se limpia al montar (una vez): el modal ya quedó abierto por el estado
  // inicial. `history.replaceState` con el `state` actual no dispara una
  // navegación ni un refetch del RSC (Next 14 lo sincroniza con el router).
  useEffect(() => {
    if (!autoOpenSchedule) return;
    const next = urlWithoutAgendarParam(window.location.href);
    if (next) window.history.replaceState(window.history.state, "", next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const confirm = useConfirm();
  const [draft, setDraft] = useState<SessionMetaDraft>(() => sessionMetaDraftFrom(session));
  // Base = lo persistido (props). Tras guardar, la respuesta de la action (que revalida /seguimiento/[id]) trae las
  // props nuevas y el borrador vuelve a coincidir → deja de estar sucio.
  const dirty = editable && !sameSessionMetaDraft(draft, sessionMetaDraftFrom(session));
  useUnsavedGuard(dirty);
  const counter = sessionCounterLabel(session.ordinal, session.totalLive);
  const heading = sessionHeading({ ordinal: session.ordinal, totalLive: session.totalLive, title: session.title });
  const rail = sortByOrdinal(session.program.sessions);
  const planHref = planDeepLinkHref({
    kind: "program",
    patientId: session.program.patientId,
    programId: session.programId,
  });

  const finish = async () => {
    if (save.busy) return;
    setLocalError(null);
    const ok = await confirm({
      title: "¿Cerrar la sesión?",
      message: cui.sendMetaOnClose ? SESSION_CLINICAL_UI_COPY.closeWithNotes : SESSION_CLINICAL_UI_COPY.closeWithoutNotes,
      confirmLabel: "Cerrar sesión",
    });
    if (!ok) return;
    setErrorAt("top");
    // BC2 (C-HCR6): quien no escribe lo clínico cierra SIN meta (lo que lee en el panel no es suyo para reenviar).
    const meta = cui.sendMetaOnClose ? sessionMetaPayload(draft) : undefined;
    const out = await save.run(() => completeSessionFromSeguimiento(session.id, meta), SESSION_SAVE_OPTIONS.finish);
    // PF1.2 (C-PF4): `completeSessionFromSeguimiento` revalida /seguimiento/[id]: sin `router.refresh()`.
    if (out.kind === "ok" && out.data.suggestDischarge) setDischargeSuggested(true);
  };

  const loadEvolution = async () => {
    // `aria-disabled` no frena un Enter ni un segundo clic en el mismo tick: la guardia va acá también.
    if (save.busy || !dirty) return;
    setLocalError(null);
    setInfo(null);
    const meta = sessionMetaPayload(draft);
    if (Object.values(meta).every((v) => v == null)) {
      setLocalError(SEGUIMIENTO_COPY.evolutionEmpty);
      return;
    }
    setErrorAt("top");
    // `loaded:false` = ya tenía evolución: se avisa abajo, sin toast de éxito (`sessionRecordToast`).
    const out = await save.run(() => loadSessionEvolution(session.id, meta), SESSION_SAVE_OPTIONS.evolution);
    // PF1.2 (C-PF4): `loadSessionEvolution` revalida /seguimiento/[id]: sin `router.refresh()`.
    if (out.kind === "ok" && !out.data.loaded) setInfo(SEGUIMIENTO_COPY.evolutionAlreadyLoaded);
  };

  const saveNotes = async () => {
    if (save.busy || !dirty) return;
    setLocalError(null);
    setErrorAt("notes");
    // Antes un error acá se tragaba: el kine veía sus notas en pantalla y creía que estaban guardadas. PF1.2 (C-PF4):
    // `updateSessionMeta` revalida /seguimiento/[id]: sin refresh. CF5-H: «Guardado ✓» en el botón + toast (diseño §2).
    await save.run(
      () => updateSessionMeta({ sessionId: session.id, ...sessionMetaPayload(draft) }),
      SESSION_SAVE_OPTIONS.notes
    );
  };

  const topError = localError ?? (errorAt === "top" ? save.error : null);
  const notesError = errorAt === "notes" ? save.error : null;

  return (
    // ev2-seguimiento-detalle-1024: la grilla fija 260 / 1fr / 320 dejaba la columna central en ~130 px a 1024 con el
    // sidebar abierto. Ahora responde al ancho del CONTENEDOR (container query: cuenta el sidebar abierto o contraído):
    // una columna, después riel + centro con las anotaciones debajo, y las tres columnas recién desde 1100 px.
    <div className={styles.detailWrap}>
      <div className={styles.detail}>
        {/* Left rail — sessions of the plan */}
        <Card className={styles.rail} style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="k-display" style={{ fontSize: 14, fontWeight: 700 }}>
            {session.program.title}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {discipline && <DisciplineChip discipline={discipline} size="xs" />}
            <span className="k-mono" style={{ fontSize: 11, color: "var(--sky-700)" }}>
              {/* M13: realizadas / vivas (no `totalSessions`, que en un legacy no coincide con las filas). */}
              {rail.filter((x) => x.completedAt).length} / {session.totalLive}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            {rail.map((s, i) => {
              const on = s.id === session.id;
              return (
                <a
                  key={s.id}
                  href={`/seguimiento/${s.id}`}
                  aria-current={on ? "page" : undefined}
                  title={sessionCounterLabel(i + 1, rail.length)}
                  style={{
                    textDecoration: "none",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "8px 10px",
                    borderRadius: 10,
                    background: on ? "var(--sky-700)" : "rgba(246,249,253,0.7)",
                    color: on ? "#fff" : s.completedAt ? "var(--navy-500)" : "var(--navy-700)",
                    border: on ? "none" : "1px solid rgba(15,30,51,0.06)",
                    fontSize: 12,
                    fontWeight: on ? 700 : 500,
                  }}
                >
                  {/* Posición en el riel ordenado por fecha = ordinal (M13), no el `index` crudo. */}
                  <span className="k-mono" style={{ width: 28 }}>
                    #{i + 1}
                  </span>
                  <span style={{ flex: 1 }}>
                    {s.completedAt
                      ? s.completedAt.toLocaleDateString("es-AR", {
                          day: "2-digit",
                          month: "short",
                          timeZone: "America/Argentina/Buenos_Aires",
                        })
                      : "Programada"}
                  </span>
                  {s.completedAt && <IconCheck size={11} stroke={3} />}
                </a>
              );
            })}
          </div>
        </Card>

        {/* Center — exercises */}
        <main className={styles.center} style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          {/* EV2-Z M2: con `flexWrap` los botones bajan antes de aplastar el nombre (a 1024 la columna central queda
              en ~400 px), y «Cargar evolución» / «Ver evolución» van en su propia fila: antes competían con
              «Agendar» y «Cerrar sesión» y el título se partía letra a letra. */}
          <Card glass style={{ padding: 16, display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <Avatar
              name={`${session.program.patient.firstName} ${session.program.patient.lastName}`}
              size={48}
              tone="sky"
            />
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <h1 className="k-display" style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>
                {session.program.patient.firstName} {session.program.patient.lastName} · {heading}
              </h1>
              <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
                {scheduledLabel}
                {diagnosis ? ` · ${diagnosis}` : ""}
              </div>
            </div>
            {completed ? (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
                <Tag tone="lime">
                  <IconCheck size={10} stroke={3} /> Realizada
                </Tag>
                {withoutEvolution && <Tag tone="soft">{SEGUIMIENTO_COPY.sinEvolucionTag}</Tag>}
              </div>
            ) : (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
                {canSchedule && (
                  <Button variant="ghost" onClick={() => setScheduleOpen(true)} disabled={save.busy}>
                    {SEGUIMIENTO_COPY.agendar}
                  </Button>
                )}
                <Button
                  variant="primary"
                  onClick={() => void finish()}
                  disabled={save.busy}
                  busy={save.isBusy(SESSION_SAVE_OPTIONS.finish.key)}
                  busyText={SEGUIMIENTO_SAVE_COPY.closing}
                >
                  Cerrar sesión <IconArrow size={12} />
                </Button>
              </div>
            )}
            {/* ZB-9: «Pendiente de confirmar» + «Confirmar» van en el encabezado de las anotaciones (lo que se confirma);
                acá solo queda si el panel no se pinta. */}
            {cui.notes === "hidden" && pendingBlock && <div style={{ flexBasis: "100%" }}>{pendingBlock}</div>}
            {noteAction && (
              <div
                data-session-note-action=""
                style={{ flexBasis: "100%", display: "flex", justifyContent: "flex-end", alignItems: "center" }}
              >
                {noteAction?.kind === "create" && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setNoteMounted(true);
                      setNoteOpen(true);
                    }}
                    onPointerEnter={() => void loadNoteEditor()}
                    onFocus={() => void loadNoteEditor()}
                    disabled={save.busy}
                  >
                    {SEGUIMIENTO_COPY.cargarEvolucionHc}
                  </Button>
                )}
                {noteAction?.kind === "view" && (
                  <Link
                    href={noteAction.href}
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: "var(--sky-700)",
                      textDecoration: "none",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {SEGUIMIENTO_COPY.verEvolucionHc}
                  </Link>
                )}
              </div>
            )}
          </Card>

          {dischargeSuggested && (
            <Card
              role="status"
              style={{ padding: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}
            >
              <div style={{ flex: 1, minWidth: 180, fontSize: 13, fontWeight: 600, color: "var(--navy-900)" }}>
                {dischargeCopy(session.totalLive)}
              </div>
              {planHref && (
                <Link
                  href={planHref}
                  style={{ fontSize: 12, fontWeight: 700, color: "var(--sky-700)", textDecoration: "none" }}
                >
                  {SEGUIMIENTO_COPY.dischargeAction}
                </Link>
              )}
            </Card>
          )}

          {info && (
            <div role="status" style={{ padding: 10, borderRadius: 12, background: "rgba(31,79,190,0.06)", fontSize: 13 }}>
              {info}
            </div>
          )}

          {topError && (
            <div
              role="alert"
              style={{
                padding: 10,
                borderRadius: 12,
                background: "var(--danger-bg)",
                color: "var(--danger-fg)",
                fontSize: 13,
              }}
            >
              {topError}
            </div>
          )}

          <ExerciseSequencer
            // Keying on the persisted order signature lets us reset the
            // sequencer's local optimistic state whenever the server
            // payload genuinely changes (after refresh / reorder commit).
            // This replaces the `useState(exercises)` + `useEffect` sync
            // anti-pattern that double-rendered on every prop change.
            key={session.exercises.map((e) => e.id).join("|")}
            sessionId={session.id}
            exercises={session.exercises}
            disabled={completed}
            notesMode={cui.exerciseNotes}
            disciplineSlug={discipline ? DISCIPLINE_TAG_SLUGS[discipline] : null}
          />
        </main>

        {cui.notes === "hidden" ? (
          // ZB-10: la tercera columna no queda vacía para quien no es del equipo (genérico, no dice si hay texto).
          <Card className={styles.side} data-testid="session-notes-hidden" style={{ padding: 16, minWidth: 0, alignSelf: "start" }}>
            <div className="k-display" style={{ fontSize: 14, fontWeight: 700, marginBottom: 6 }}>
              Anotaciones del profesional
            </div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--navy-500)", lineHeight: 1.4 }}>{SESSION_CLINICAL_UI_COPY.notesHidden}</p>
          </Card>
        ) : (
        <SessionNotes
          className={styles.side}
          pending={pendingBlock}
          mode={cui.notes}
          session={session}
          draft={draft}
          onChange={(d) => {
            setDraft(d);
            // Volvió a editar: se va el «Guardado ✓» (el botón vuelve a «Guardar anotaciones»).
            save.markEdited(SESSION_SAVE_OPTIONS.notes.key);
          }}
          dirty={dirty}
          disabled={!editable}
          save={save}
          onSave={() => void saveNotes()}
          error={notesError}
          evolution={unrecorded ? { onLoad: () => void loadEvolution() } : null}
        />
        )}

        {clinicalNote && noteAction?.kind === "create" && noteMounted && (
          <FichaDrawer
            open={noteOpen}
            onClose={() => setNoteOpen(false)}
            mode={sessionNoteEditorMode(session, clinicalNote)}
            // Sin el profesional del actor ni `draftScope` a mano (igual que el shim de EV2): el chip es fijo y el
            // borrador en memoria es del composer del perfil; el Drawer conserva su dirty-guard.
            viewerPractitionerId={null}
            onSaved={() => {
              // «Sin evolución» del landing y el tag de acá salen del server (EV2-D18): `createClinicalNote`
              // revalida el layout de /seguimiento si la raíz es de un turno (EV2-Z), y la respuesta de la action ya
              // trae este árbol nuevo. Sin `router.refresh()`: era un segundo render entero.
              setNoteSaved(true);
            }}
          />
        )}

        {canSchedule && !completed && (
          <ScheduleSessionModal
            open={scheduleOpen}
            onClose={() => setScheduleOpen(false)}
            onScheduled={() => {
              setScheduleOpen(false);
              // refresh-ok: `generatePlanBookings` revalida el perfil del paciente, no /seguimiento/[id] (el riel y el
              // estado «Sin turno» de esta página no se enterarían).
              router.refresh();
            }}
            programId={session.programId}
            sessionId={session.id}
            sessionLabel={counter}
          />
        )}
      </div>
    </div>
  );
}

/**
 * BC4 · §A-1 / D-ARC-3: un ejercicio de la sesión con REGISTRO (nota no vacía o estado ≠ PENDING) no se quita ni se
 * sustituye: se marca Salteado y se agrega el nuevo, así nunca se pierde HC. Mismo predicado que `lib/sessions.ts`
 * (`hasSessionExerciseRecord`, interno del server); el server lo rechaza igual con «Este ejercicio tiene registro…».
 */
export function sessionExerciseHasRecord(sx: { notes: string | null; status: SessionExerciseStatus }): boolean {
  return (sx.notes !== null && sx.notes.trim() !== "") || sx.status !== "PENDING";
}

/**
 * «Quitar» se ofrece sin registro (§A-1) y con el gate clínico de BC2 (`canRemoveSessionExercise`, D-HCR-4). Con la nota
 * oculta (`hidden`) la UI no la ve: si había una, el server rechaza con el copy y sale en el error de la lista.
 */
export function canOfferRemoveSessionExercise(
  notesMode: SessionClinicalMode,
  sx: { notes: string | null; status: SessionExerciseStatus }
): boolean {
  return !sessionExerciseHasRecord(sx) && canRemoveSessionExercise({ exerciseNotes: notesMode }, sx.notes);
}

/** BC4 ZB-6: por qué una fila con registro no tiene «Quitar». Texto visible, no tooltip (en tablet no hay hover). */
export const SESSION_EXERCISE_REMOVE_HINT = "Con registro: no se quita. Marcalo con Skip y agregá otro.";

/** BC4 ZB-6: la pista va solo donde «Quitar» desapareció por el registro (no en una sesión de solo lectura). */
export function sessionExerciseRemoveHint(
  disabled: boolean,
  sx: { notes: string | null; status: SessionExerciseStatus }
): string | undefined {
  return !disabled && sessionExerciseHasRecord(sx) ? SESSION_EXERCISE_REMOVE_HINT : undefined;
}

/**
 * ExerciseSequencer — the drag-and-drop list of exercises for a session.
 *
 * Owns the local ordering so the reorder feels instant. The server save
 * happens in the background; on failure we fall back to the server view
 * via `router.refresh()`.
 */
function ExerciseSequencer({
  sessionId,
  exercises,
  disabled,
  notesMode,
  disciplineSlug,
}: {
  sessionId: string;
  exercises: SessionDTO["exercises"];
  disabled: boolean;
  /** BC2 (D-HCR-4): la nota del ejercicio es clínica. */
  notesMode: SessionClinicalMode;
  /** Filtra el picker por la disciplina del plan (S18s · `DISCIPLINE_TAG_SLUGS`). */
  disciplineSlug: string | null;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  // Component is keyed by the order signature in its parent, so on a
  // genuine server refresh we re-mount and `exercises` is the fresh prop.
  // No useEffect-sync anti-pattern needed.
  const [local, setLocal] = useState(exercises);
  const [picker, setPicker] = useState(false);
  // CF5-H (§32): reordenar y quitar son optimistas (§1d: sin toast de éxito, solo error + volver atrás); agregar sale
  // de un picker que se cierra → toast. Re-render: (d) el parche optimista acá, y (a) las tres revalidan
  // /seguimiento/[id] (el componente se re-monta por la `key` del orden).
  const save = useSaveAction({ errorTo: "inline" });

  const reorder = async (nextIds: string[]) => {
    const before = local;
    const next = nextIds
      .map((id) => local.find((sx) => sx.id === id))
      .filter(Boolean) as SessionDTO["exercises"];
    setLocal(next);
    const out = await save.run(() => reorderSessionExercises({ sessionId, orderedIds: nextIds }), { key: "reorder" });
    // Otro guardado en vuelo (`skipped`): no se mandó nada, se vuelve al orden de antes en vez de mentir.
    if (out.kind === "skipped") setLocal(before);
    else if (out.kind === "rejected" || out.kind === "thrown") router.refresh(); // refresh-ok: rollback del optimista; la action falló y no revalidó
  };

  const onRemove = async (id: string) => {
    if (save.busy) return;
    const ok = await confirm({
      title: "¿Quitar este ejercicio de la sesión?",
      confirmLabel: "Quitar",
      tone: "danger",
    });
    if (!ok) return;
    const before = local;
    setLocal((s) => s.filter((x) => x.id !== id));
    const out = await save.run(() => removeSessionExercise(id), { key: `remove:${id}` });
    // BC4: el rechazo (p. ej. «Este ejercicio tiene registro…», §A-1) no cambia el orden, así que la `key` del padre no
    // remonta la lista: sin volver a `before` la fila quedaba escondida aunque el server no la quitó.
    if (out.kind !== "ok") setLocal(before);
    if (out.kind === "rejected" || out.kind === "thrown") router.refresh(); // refresh-ok: rollback del optimista; la action falló y no revalidó
  };

  return (
    <Card style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <div className="k-display" style={{ fontSize: 14, fontWeight: 700 }}>
            Ejercicios de la sesión
          </div>
          <div style={{ fontSize: 11, color: "var(--navy-300)" }}>
            Arrastrá ⋮⋮ para reordenar · click para editar
          </div>
        </div>
        {!disabled && (
          <Button variant="ghost" onClick={() => setPicker(true)} style={{ fontSize: 12, padding: "6px 12px" }}>
            <IconPlus size={12} /> Agregar
          </Button>
        )}
      </header>

      <SortableList
        items={local}
        onReorder={(ids) => void reorder(ids)}
        emptyLabel="Sin ejercicios. Apretá Agregar para sumar uno."
        renderRow={(sx, i) => {
          // `local` solo se re-siembra cuando cambia el ORDEN (la `key` del padre): el estado y la nota frescos (los
          // revalida `updateSessionExercise`) vienen en `exercises`. Sin esto, recién marcado Hecho seguía ofreciendo «Quitar».
          // ARC-U-PAT-H1: la fila también pinta `cur` (Hecho/Skip, la opacidad y la nota en modo lectura); sus `useState`
          // iniciales no cambian.
          const cur = exercises.find((e) => e.id === sx.id) ?? sx;
          return (
            <ExerciseRow
              sx={cur}
              order={i + 1}
              disabled={disabled}
              notesMode={notesMode}
              // BC2 (D-HCR-4 + C-HCR4) y BC4 (§A-1): con registro no se quita (Salteado + agregar el nuevo).
              onRemove={disabled || !canOfferRemoveSessionExercise(notesMode, cur) ? undefined : () => onRemove(sx.id)}
              removeHint={sessionExerciseRemoveHint(disabled, cur)}
            />
          );
        }}
      />

      {save.error && (
        <div
          role="alert"
          style={{
            padding: 10,
            borderRadius: 10,
            background: "var(--danger-bg)",
            color: "var(--danger-fg)",
            fontSize: 12,
          }}
        >
          {save.error}
        </div>
      )}

      <ExerciseSearchPicker
        open={picker}
        existingIds={new Set(local.map((sx) => sx.exerciseId))}
        disciplineSlug={disciplineSlug}
        onClose={() => setPicker(false)}
        onPick={(ex) => {
          // El picker se cierra igual que antes (con éxito o con error, que queda abajo de la lista). PF1.2 (C-PF4):
          // `addSessionExercise` revalida /seguimiento/[id]; la respuesta trae la lista nueva.
          setPicker(false);
          void save.run(() => addSessionExercise({ sessionId, exerciseId: ex.id }), {
            key: "add",
            success: SEGUIMIENTO_SAVE_COPY.exerciseAdded,
          });
        }}
      />

      {save.busy && (
        <div style={{ fontSize: 10.5, color: "var(--navy-300)", textAlign: "right" }}>guardando…</div>
      )}
    </Card>
  );
}

type ExercisePatch = { status?: SessionExerciseStatus; sets?: number; reps?: number; notes?: string };

function ExerciseRow({
  sx,
  order,
  disabled,
  notesMode,
  onRemove,
  removeHint,
}: {
  sx: SessionDTO["exercises"][number];
  order: number;
  disabled: boolean;
  notesMode: SessionClinicalMode;
  onRemove?: () => void;
  /** ZB-6: por qué no está «Quitar» (fila con registro). */
  removeHint?: string;
}) {
  const [sets, setSets] = useState(sx.sets);
  const [reps, setReps] = useState(sx.reps);
  const [notes, setNotes] = useState(sx.notes ?? "");
  const [openNotes, setOpenNotes] = useState(false);
  // CF5-H (§32): edición en línea autoguardada (series/reps por tecla, estado por clic): §1d, sin toast de éxito, solo
  // el error. Re-render: (d) el valor tipeado ya está en pantalla y (a) la action revalida /seguimiento/[id].
  const saver = useSaveAction({ errorTo: "inline" });
  // Antes cada tecla mandaba su request en una transition; con el hook, la que llega con otra en vuelo vuelve
  // `skipped` (sin esto, tipear «12» guardaba «1»). Lo retenido se junta acá y se manda al terminar: gana lo último.
  const queue = useRef(createPatchCoalescer<ExercisePatch>());

  const save = async (patch: ExercisePatch): Promise<void> => {
    // Antes el error se tragaba y el valor tipeado quedaba en pantalla como si se hubiera guardado. PF1.2 (C-PF4):
    // `updateSessionExercise` revalida /seguimiento/[id]: sin refresh.
    const out = await saver.run(() => updateSessionExercise({ sessionExerciseId: sx.id, ...patch }), { key: "row" });
    if (out.kind === "skipped") {
      queue.current.hold(patch);
      return;
    }
    const next = queue.current.take();
    if (next) await save(next);
  };

  const flipStatus = (next: SessionExerciseStatus) => {
    if (disabled) return;
    void save({ status: next });
  };

  return (
    // MB-1d (pf1-seguimiento-ejercicio-390): la grilla va por clase (`.exRow`): igual en escritorio y en 2 líneas
    // < 640. Inline no se podía pisar desde la media query.
    <div className={styles.exRow} style={{ opacity: sx.status === "SKIPPED" ? 0.55 : 1 }}>
      <span className={`k-mono ${styles.exOrder}`} style={{ fontWeight: 700, color: "var(--sky-700)" }}>
        {String(order).padStart(2, "0")}
      </span>
      <div className={styles.exName}>
        <div style={{ fontWeight: 600, color: "var(--navy-900)" }}>{sx.exercise.name}</div>
        {sx.exercise.muscleGroups && (
          <div style={{ fontSize: 11, color: "var(--navy-300)" }}>{sx.exercise.muscleGroups}</div>
        )}
        {notesMode === "read" && sx.notes && (
          <div style={{ marginTop: 4, fontSize: 11.5, color: "var(--navy-700)", whiteSpace: "pre-wrap" }}>{sx.notes}</div>
        )}
        {notesMode === "edit" && (
        <button
          type="button"
          onClick={() => setOpenNotes((v) => !v)}
          style={{
            background: "transparent",
            border: "none",
            color: "var(--sky-700)",
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
            padding: 0,
            marginTop: 4,
          }}
        >
          {sx.notes ? "Editar nota" : openNotes ? "Cancelar" : "+ Nota"}
        </button>
        )}
        {notesMode === "edit" && openNotes && (
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => {
              if (notes !== (sx.notes ?? "")) void save({ notes });
              setOpenNotes(false);
            }}
            rows={2}
            disabled={disabled}
            style={{
              marginTop: 6,
              width: "100%",
              padding: "6px 8px",
              fontSize: 12,
              borderRadius: 8,
              border: "1px solid rgba(15,30,51,0.08)",
              background: "rgba(255,255,255,0.7)",
            }}
          />
        )}
        {removeHint && (
          <div data-remove-hint style={{ marginTop: 4, fontSize: 11, color: "var(--navy-500)" }}>
            {removeHint}
          </div>
        )}
        {saver.error && (
          <div role="alert" style={{ marginTop: 4, fontSize: 11, color: "var(--danger-fg)" }}>
            No se guardó: {saver.error}
          </div>
        )}
      </div>
      <NumberInline
        className={styles.exSets}
        value={sets}
        label="series"
        onChange={(v) => {
          setSets(v);
          void save({ sets: v });
        }}
        disabled={disabled}
      />
      <NumberInline
        className={styles.exReps}
        value={reps}
        label="reps"
        onChange={(v) => {
          setReps(v);
          void save({ reps: v });
        }}
        disabled={disabled}
      />
      <div className={styles.exStatus}>
        <StatusButton
          on={sx.status === "DONE"}
          onClick={() => flipStatus(sx.status === "DONE" ? "PENDING" : "DONE")}
          disabled={disabled || saver.busy}
          tone="done"
        >
          {sx.status === "DONE" ? (
            <>
              <IconCheck size={11} stroke={3} /> Hecho
            </>
          ) : (
            "Marcar"
          )}
        </StatusButton>
        <StatusButton
          on={sx.status === "SKIPPED"}
          onClick={() => flipStatus(sx.status === "SKIPPED" ? "PENDING" : "SKIPPED")}
          disabled={disabled || saver.busy}
          tone="skip"
        >
          Skip
        </StatusButton>
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label="Quitar ejercicio"
          className={`${styles.exRemove} ${styles.exTap}`}
          style={{
            border: "none",
            background: "transparent",
            color: "var(--danger-fg)",
            cursor: "pointer",
            padding: 4,
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          <IconX size={12} />
        </button>
      )}
    </div>
  );
}

function NumberInline({
  value,
  onChange,
  disabled,
  label,
  className,
}: {
  value: number;
  onChange: (v: number) => void;
  disabled: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <label className={className} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
      <input
        type="number"
        value={value}
        min={0}
        max={200}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{
          width: "100%",
          textAlign: "center",
          padding: "6px 8px",
          borderRadius: 8,
          border: "1px solid rgba(15,30,51,0.08)",
          background: "rgba(255,255,255,0.7)",
          fontSize: 13,
          fontWeight: 600,
          color: "var(--navy-900)",
        }}
      />
      {label && (
        <span style={{ fontSize: 9, color: "var(--navy-300)", letterSpacing: "0.04em" }}>
          {label}
        </span>
      )}
    </label>
  );
}

/**
 * Exercise picker — adds an existing exercise to the session via the
 * server action. Debounced search; click to add.
 */
// ExercisePicker — replaced by `<ExerciseSearchPicker>` from
// `components/ui/exercise-search-picker.tsx`, which supports both
// EXERCISE and MANUAL_THERAPY in a single unified search.

function StatusButton({
  on,
  onClick,
  disabled,
  tone,
  children,
}: {
  on: boolean;
  onClick: () => void;
  disabled: boolean;
  tone: "done" | "skip";
  children: React.ReactNode;
}) {
  const onBg = tone === "done" ? "var(--lime-300)" : "rgba(15,30,51,0.1)";
  return (
    <button
      type="button"
      // MB-1d: 44 px de área táctil < 768 (`.exTap`); en escritorio, la píldora de siempre.
      className={styles.exTap}
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: "5px 9px",
        borderRadius: 999,
        border: "none",
        fontSize: 11,
        fontWeight: 700,
        background: on ? onBg : "rgba(255,255,255,0.7)",
        color: "var(--navy-900)",
        cursor: disabled ? "not-allowed" : "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
      }}
    >
      {children}
    </button>
  );
}

/** Exportado para el render test (CF5-H1: estados del botón con un `save` de prueba); lo monta `SessionDetail`. */
export function SessionNotes({
  className,
  pending,
  mode = "edit",
  session,
  draft,
  onChange,
  dirty,
  disabled,
  save,
  onSave,
  error,
  evolution,
}: {
  className?: string;
  /** ZB-9: «Pendiente de confirmar» (+ «Confirmar» para el equipo), pegado al encabezado de lo que se confirma. */
  pending?: React.ReactNode;
  /**
   * BC2 (C-HCR6): `read` = lo ve pero lo edita el equipo (atajo del responsable): sin «Guardar anotaciones» ni
   * «Registrar sesión», campos deshabilitados. `hidden` no llega acá (`SessionDetail` no monta el panel).
   */
  mode?: SessionClinicalMode;
  session: SessionDTO;
  draft: SessionMetaDraft;
  onChange: (d: SessionMetaDraft) => void;
  dirty: boolean;
  disabled: boolean;
  /** El hook de `SessionDetail` (keys `notes` / `evolution` / `finish`): uno solo para la meta de la sesión. */
  save: SaveAction;
  onSave: () => void;
  /** El error de «Guardar anotaciones» (los de cerrar/registrar se pintan arriba). */
  error: string | null;
  /**
   * Sesión realizada "Sin evolución" (S12b): el botón pasa a ser "Registrar
   * sesión" (EV2-D19; antes "Cargar evolución", que ahora es la evolución de
   * HC) con `loadSessionEvolution`, que además marca los ejercicios
   * pendientes como hechos, igual que el cierre.
   */
  evolution?: { onLoad: () => void } | null;
}) {
  const set = <K extends keyof SessionMetaDraft>(k: K, v: SessionMetaDraft[K]) => onChange({ ...draft, [k]: v });
  const readOnly = mode !== "edit";
  const off = disabled || readOnly;

  return (
    <Card className={className} style={{ padding: 16, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div className="k-display" style={{ fontSize: 14, fontWeight: 700 }}>
        {/* CF4 (PRO): «del profesional», también la carga un osteópata. */}
        Anotaciones del profesional
      </div>
      {pending}
      {/* CF-L2: sin EVA pre/post (sale de la app); el RPE queda. Una columna de 1/3 para que el campo no se estire. */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
        <MiniField label="RPE" value={draft.rpe} onChange={(v) => set("rpe", v)} disabled={off} />
      </div>
      <textarea
        value={draft.notes}
        onChange={(e) => set("notes", e.target.value)}
        rows={6}
        maxLength={4000}
        placeholder="Cómo respondió, observaciones, próximos pasos…"
        disabled={off}
        style={{
          padding: 12,
          borderRadius: 12,
          border: "1px solid rgba(15,30,51,0.08)",
          background: "rgba(255,255,255,0.7)",
          fontSize: 13,
          resize: "vertical",
          minHeight: 100,
        }}
      />
      {error && (
        <div
          role="alert"
          style={{
            padding: 10,
            borderRadius: 10,
            background: "var(--danger-bg)",
            color: "var(--danger-fg)",
            fontSize: 12,
          }}
        >
          No se guardó: {error}
        </div>
      )}
      {dirty && !error && !readOnly && (
        <div style={{ fontSize: 11, color: "var(--navy-500)" }}>
          {evolution
            ? `Cambios sin guardar. Se guardan al apretar «${SEGUIMIENTO_COPY.registrarSesion}».`
            : "Cambios sin guardar. También se guardan al cerrar la sesión."}
        </div>
      )}
      {readOnly ? (
        <p data-testid="session-notes-read-only" style={{ margin: 0, fontSize: 11.5, color: "var(--navy-500)" }}>
          {SESSION_CLINICAL_UI_COPY.readOnly}
        </p>
      ) : evolution ? (
        <Button
          variant="primary"
          onClick={evolution.onLoad}
          disabled={save.busy || !dirty}
          busy={save.isBusy(SESSION_SAVE_OPTIONS.evolution.key)}
          busyText="Guardando…"
        >
          {SEGUIMIENTO_COPY.registrarSesion}
        </Button>
      ) : (
        // CF5-H (§32): «Sin cambios» / «Guardando…» / «Guardado ✓» por texto. Antes era «Guardar anotaciones»
        // deshabilitado igual con o sin cambios, y al guardar no quedaba ninguna señal de que se guardó.
        <SaveButton
          variant="ghost"
          dirty={dirty && !off}
          busy={save.isBusy(SESSION_SAVE_OPTIONS.notes.key)}
          justSaved={save.justSaved(SESSION_SAVE_OPTIONS.notes.key)}
          label={SEGUIMIENTO_SAVE_COPY.saveNotes}
          onSave={onSave}
          data-testid="session-notes-save"
        />
      )}
      {session.program.case?.diagnoses?.[0]?.condition && (
        <div
          style={{
            marginTop: 6,
            padding: 10,
            borderRadius: 12,
            background: "rgba(246,249,253,0.7)",
            fontSize: 11.5,
            color: "var(--navy-500)",
          }}
        >
          <div style={{ fontWeight: 700, color: "var(--navy-700)" }}>Diagnóstico de referencia</div>
          {session.program.case.diagnoses[0].condition.name}
        </div>
      )}
    </Card>
  );
}

function MiniField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: number | "";
  onChange: (v: number | "") => void;
  disabled: boolean;
}) {
  return (
    <label style={{ display: "block", fontSize: 11, fontWeight: 600, color: "var(--navy-500)" }}>
      {label}
      <input
        type="number"
        min={0}
        max={10}
        value={value}
        onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
        disabled={disabled}
        style={{
          marginTop: 4,
          width: "100%",
          padding: "8px",
          textAlign: "center",
          borderRadius: 10,
          border: "1px solid rgba(15,30,51,0.08)",
          background: "rgba(255,255,255,0.7)",
          fontWeight: 700,
        }}
      />
    </label>
  );
}
