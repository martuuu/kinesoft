"use client";

/**
 * Configuración › Sedes › Salas (corrida SR, sesión SR-U1).
 *
 * Las salas (consultorios, boxes, gimnasios) viven DENTRO de una sede: esta
 * sección se monta en el disclosure de cada sede activa de `LocationsPanel`.
 * Reglas del server (`lib/rooms.ts`, SR1b) que la UI hace visibles:
 *   • `capacity` = PROFESIONALES a la vez (SR-D1, §17.5), no pacientes: el
 *     cupo de pacientes sigue en el servicio. Por eso el campo se llama
 *     "Profesionales a la vez" y no "Pacientes a la vez" como en el relevamiento;
 *   • nombre único por sede entre las activas (SR-D9): el P2002 vuelve como
 *     `fieldErrors.name` y se muestra en el campo, no en un toast;
 *   • archivar = desactivar (SR-D8). Si la sala tiene franjas vigentes, turnos
 *     futuros o días con horario especial, la action devuelve los 3 conteos y
 *     acá se muestran con el camino para resolver cada uno (mismo patrón que
 *     `ArchiveBlockers` de sedes);
 *   • el orden ("Subir"/"Bajar") es `sortOrder` vía `updateRoom`. No hay
 *     action de reordenar: se parchean solo las filas que cambian (ver
 *     `moveRoomPatches`).
 *
 * Lo usa solo quien tiene `schedule.configure`: la página exige
 * `tenant.admin` (OWNER/ADMIN, que lo incluye) y las actions lo vuelven a
 * exigir. Bundle: `LocationsPanel` carga este módulo con `dynamic()` al abrir
 * el disclosure, así `/configuracion` no paga el form ni la lista.
 *
 * Los helpers puros (borrador, validación, orden, textos) se exportan para el
 * unit test (`tests/unit/render/rooms-section.test.tsx`).
 *
 * PL-2f (C-PL1, PL-D7): las salas son del módulo `salas`, que viene desde el plan Consultorio (GA WEB-0E; antes
 * desde Clínica). Sin el módulo (Individual, o Plataforma se lo sacó) la sección es solo un aviso corto: ni lista ni
 * «Nueva sala» (las actions tiran 403 y `listRooms` da `[]`). Las salas cargadas mientras el consultorio tenía el
 * módulo no se borran: «duermen» y vuelven cuando lo recupera (subir de plan o que Plataforma se lo devuelva).
 */
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { useSaveAction } from "@/hooks/use-save-action";
import { PATH_HINTS, type PathHint } from "@/lib/path-hints";
import {
  ROOM_CAPACITY_DEFAULT,
  ROOM_CAPACITY_HELP,
  ROOM_CAPACITY_LABEL,
  ROOM_CAPACITY_MAX,
  ROOM_CAPACITY_MIN,
  ROOM_KINDS,
  ROOM_KIND_LABEL,
  ROOM_NAME_MAX,
  ROOM_NAME_PLACEHOLDER,
  roomSummary,
  type RoomKind,
} from "@/lib/rooms-constants";
import type { RoomArchiveBlockers as Blockers, RoomRow } from "@/lib/rooms-types";
import { archiveRoom, createRoom, restoreRoom, updateRoom } from "@/lib/rooms";
import { ErrorBox } from "../controls";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { planUpsellCopy } from "@/lib/tenant-modules";

// [PF1.1-config · C-PF4] Sin `router.refresh()` después de las actions de este archivo: todas revalidan `/configuracion`
// y la respuesta de la action ya trae el árbol nuevo (un refresh era un segundo render entero, PF-0d).

// ─── Copy (voseo, literal del relevamiento SR-U1) ───

export const ROOMS_COPY = {
  title: "Salas",
  lead: "Consultorios, boxes y gimnasios de esta sede. Asigná una sala a cada franja para que nadie se pise.",
  // CF3 (ZF4b): el texto sale de `lib/tenant-modules.ts` (el mismo 403 de las actions), con sus dos cierres: quien ve
  // «Plan y uso» lee dónde se cambia; quien no (co-titular, Admin sin «Planes y pagos»), que se lo pida al titular.
  upsell: planUpsellCopy("salas", true),
  upsellAskOwner: planUpsellCopy("salas", false),
  add: "Nueva sala",
  empty: "Esta sede todavía no tiene salas. Cargalas si querés saber quién atiende dónde.",
  drawerNew: "Nueva sala",
  drawerEdit: "Editar sala",
  created: "Sala creada",
  saved: "Sala guardada",
  archived: (name: string) => `${name} archivada`,
  restored: (name: string) => `${name} restaurada`,
  confirmTitle: (name: string) => `¿Archivar "${name}"?`,
  confirmMessage:
    "Deja de ofrecerse en los horarios y en la agenda. Los turnos pasados siguen mostrando esta sala. Podés restaurarla cuando quieras.",
  blockedTitle: "Todavía no se puede archivar. Tiene:",
  nameRequired: "Poné un nombre.",
  nameTooLong: `Máximo ${ROOM_NAME_MAX} caracteres.`,
  capacityInvalid: `Tiene que ser un número entero entre ${ROOM_CAPACITY_MIN} y ${ROOM_CAPACITY_MAX}.`,
} as const;

// ─── Helpers puros ───

/** Activas (por `sortOrder`, nombre) y archivadas de UNA sede. */
export function roomsOfLocation(rooms: readonly RoomRow[], locationId: string): { active: RoomRow[]; archived: RoomRow[] } {
  const mine = rooms
    .filter((r) => r.locationId === locationId)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "es"));
  return { active: mine.filter((r) => r.active), archived: mine.filter((r) => !r.active) };
}

export function roomScheduleText(n: number): string {
  if (n <= 0) return "Sin franjas asignadas";
  return `${n} franja${n === 1 ? "" : "s"} asignada${n === 1 ? "" : "s"}`;
}

/** Línea de la sede en `LocationsPanel` ("N salas"). */
export function roomCountText(n: number): string {
  if (n <= 0) return "Sin salas";
  return `${n} sala${n === 1 ? "" : "s"}`;
}

/**
 * Parches de `sortOrder` para mover una sala un lugar (`dir` -1 = subir,
 * +1 = bajar) dentro de las activas YA ORDENADAS. Renumera 0..n-1 y devuelve
 * solo las filas cuyo `sortOrder` cambia: con un swap simple de valores, dos
 * salas con el mismo `sortOrder` (o una archivada en el medio) no se movían
 * en pantalla. En el caso normal (0..n-1 sin huecos) son 2 llamadas.
 * Extremo o id ajeno → [].
 */
export function moveRoomPatches(
  active: readonly RoomRow[],
  id: string,
  dir: -1 | 1
): Array<{ id: string; sortOrder: number }> {
  const i = active.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= active.length) return [];
  const next = [...active];
  [next[i], next[j]] = [next[j], next[i]];
  return next.flatMap((r, idx) => (r.sortOrder === idx ? [] : [{ id: r.id, sortOrder: idx }]));
}

/**
 * Un renglón de los bloqueos: `text` y, si el camino es una pestaña de Configuración, `hint` (link) y el punto final.
 * CF5-G (UX §4): antes el camino era texto con un separador entre pestaña y sub-pestaña; ahora es un `PathHintLink` que cambia de
 * pestaña en el lugar (con el dirty-guard).
 */
export type RoomBlockerItem = { n: number; text: string; hint?: PathHint };

/** Renglones de los bloqueos de archivo (SR-D8), con el camino para resolver cada uno. */
export function roomArchiveBlockerItems(b: Blockers): RoomBlockerItem[] {
  const out: RoomBlockerItem[] = [];
  if (b.activeSchedules > 0) {
    out.push({
      n: b.activeSchedules,
      text: `${b.activeSchedules === 1 ? "franja" : "franjas"} de horario. Cambiales la sala en`,
      hint: PATH_HINTS["profesionales#horarios"],
    });
  }
  if (b.futureBookings > 0) {
    out.push({
      n: b.futureBookings,
      text: `${b.futureBookings === 1 ? "turno" : "turnos"} a futuro. Cambiales la sala desde la agenda.`,
    });
  }
  if (b.futureExceptions > 0) {
    out.push({
      n: b.futureExceptions,
      text: `${b.futureExceptions === 1 ? "día" : "días"} con horario especial. Editalos en`,
      hint: PATH_HINTS["profesionales#excepciones"],
    });
  }
  return out;
}

/** Borrador del form. `capacity` es string porque viene de un `<input>`. */
export type RoomDraft = { name: string; kind: RoomKind; capacity: string };
export type RoomDraftErrors = Partial<Record<"name" | "kind" | "capacity", string>>;

export function emptyRoomDraft(): RoomDraft {
  return { name: "", kind: "CONSULTORIO", capacity: String(ROOM_CAPACITY_DEFAULT) };
}

export function roomDraftFromRow(r: Pick<RoomRow, "name" | "kind" | "capacity">): RoomDraft {
  return { name: r.name, kind: r.kind, capacity: String(r.capacity) };
}

function parseCapacity(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= ROOM_CAPACITY_MIN && n <= ROOM_CAPACITY_MAX ? n : null;
}

/**
 * Mismos topes que el zod del server (`lib/rooms-schemas.ts`) y que los CHECK
 * de M4: el error se ve en el campo antes de ir a la red. El server vuelve a
 * validar (no se confía en esto).
 */
export function validateRoomDraft(d: RoomDraft): RoomDraftErrors {
  const e: RoomDraftErrors = {};
  const name = d.name.trim();
  if (!name) e.name = ROOMS_COPY.nameRequired;
  else if (name.length > ROOM_NAME_MAX) e.name = ROOMS_COPY.nameTooLong;
  if (!ROOM_KINDS.includes(d.kind)) e.kind = "Elegí un tipo.";
  if (parseCapacity(d.capacity) === null) e.capacity = ROOMS_COPY.capacityInvalid;
  return e;
}

/** Payload para `createRoom` (más `locationId`) / `updateRoom` (más `id`). Solo con un borrador válido. */
export function roomDraftToPayload(d: RoomDraft): { name: string; kind: RoomKind; capacity: number } {
  return { name: d.name.trim(), kind: d.kind, capacity: parseCapacity(d.capacity) ?? ROOM_CAPACITY_DEFAULT };
}

function draftFromForm(fd: FormData): RoomDraft {
  return {
    name: String(fd.get("name") ?? ""),
    kind: String(fd.get("kind") ?? "") as RoomKind,
    capacity: String(fd.get("capacity") ?? ""),
  };
}

// ─── UI ───

const linkBtn: React.CSSProperties = {
  background: "transparent",
  border: "none",
  color: "var(--sky-700)",
  cursor: "pointer",
  fontSize: 12.5,
  fontWeight: 700,
  padding: "6px 4px",
  minHeight: 32,
};

type RoomsSectionProps = {
  locationId: string;
  locationName: string;
  /** Todas las salas del consultorio (archivadas incluidas); se filtran por sede acá. */
  rooms: readonly RoomRow[];
  /**
   * CF3 (ZF4b): quien mira ve «Plan y uso» (`account.billing` y no co-titular, la misma regla que la pestaña en
   * `controls.tsx`). Decide el cierre del aviso sin el módulo. Ausente = true (el aviso de siempre).
   */
  seesPlan?: boolean;
};

export function RoomsSection({ seesPlan = true, ...props }: RoomsSectionProps) {
  // PL-2f: el gate va en un componente aparte para no cortar los hooks de la sección.
  if (!useTenantModules().has("salas")) {
    return (
      <section aria-label={`Salas de ${props.locationName}`} style={{ display: "grid", gap: 4, minWidth: 0 }}>
        <EyebrowLabel>{ROOMS_COPY.title}</EyebrowLabel>
        <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
          {seesPlan ? ROOMS_COPY.upsell : ROOMS_COPY.upsellAskOwner}
        </div>
      </section>
    );
  }
  return <RoomsSectionBody {...props} />;
}

function RoomsSectionBody({ locationId, locationName, rooms }: RoomsSectionProps) {
  const confirm = useConfirm();
  // CF5-G: ordenar / archivar / restaurar pasan por `useSaveAction` (un throw ya no tira la pantalla). Una compuerta
  // para las tres: son escrituras sobre la misma lista de la sede.
  const save = useSaveAction();
  const pending = save.busy;
  const [editing, setEditing] = useState<RoomRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [blocked, setBlocked] = useState<{ id: string; error: string; blockers?: Blockers } | null>(null);

  const { active, archived } = roomsOfLocation(rooms, locationId);
  const archivedId = `rooms-archived-${locationId}`;

  const onMove = (r: RoomRow, dir: -1 | 1) => {
    const patches = moveRoomPatches(active, r.id, dir);
    if (patches.length === 0) return;
    // Reordenar: sin toast de éxito (§1d), solo el error.
    void save.run(
      async () => {
        // En serie: cada updateRoom toma el lock exclusivo de sedes; en paralelo
        // solo se harían cola. Si uno falla se corta y se refresca igual, para
        // que la lista muestre lo que quedó guardado.
        for (const p of patches) {
          const res = await updateRoom(p);
          if (!res.ok) return res;
        }
        return { ok: true as const, data: undefined };
      },
      // GA SET-2L (A4): la clave lleva la dirección, así el spinner sale en «Subir» o en «Bajar», el que se tocó.
      { key: `move:${r.id}:${dir}`, errorTitle: "No se pudo cambiar el orden" }
    );
  };

  const onArchive = async (r: RoomRow) => {
    const ok = await confirm({
      title: ROOMS_COPY.confirmTitle(r.name),
      message: ROOMS_COPY.confirmMessage,
      confirmLabel: "Archivar",
      tone: "danger",
    });
    if (!ok) return;
    // El rechazo trae `blockers`, que el `SaveOutcome` no lleva: se guardan acá y el error va a la fila
    // (`errorTo: "none"`). Un throw (sin red) también cae en la fila.
    let blockers: Blockers | undefined;
    const out = await save.run(
      async () => {
        const res = await archiveRoom({ id: r.id });
        if (!res.ok) blockers = res.blockers;
        return res;
      },
      { key: `archive:${r.id}`, errorTo: "none", success: ROOMS_COPY.archived(r.name) }
    );
    if (out.kind === "ok") setBlocked(null);
    else if (out.kind === "rejected" || out.kind === "thrown") setBlocked({ id: r.id, error: out.error, blockers });
  };

  // Nombre tomado por otra activa → el mensaje del server dice qué pasa;
  // hay que renombrar una de las dos (la archivada se puede editar).
  const onRestore = (r: RoomRow) =>
    void save.run(() => restoreRoom({ id: r.id }), {
      key: `restore:${r.id}`,
      errorTitle: "No se pudo restaurar",
      success: ROOMS_COPY.restored(r.name),
    });

  return (
    <section aria-label={`Salas de ${locationName}`} style={{ display: "grid", gap: 10, minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ minWidth: 0, flex: "1 1 220px" }}>
          <EyebrowLabel>{ROOMS_COPY.title}</EyebrowLabel>
          <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 2 }}>{ROOMS_COPY.lead}</div>
        </div>
        {/* CF5-G: sin `disabled={pending}`: abre un Drawer, no escribe. */}
        <Button variant="ghost" onClick={() => setCreating(true)}>
          <IconPlus size={13} /> {ROOMS_COPY.add}
        </Button>
      </div>

      {active.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--navy-500)", padding: "6px 0" }}>{ROOMS_COPY.empty}</div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {active.map((r, idx) => (
            <li
              key={r.id}
              style={{
                padding: "8px 12px",
                borderRadius: "var(--r-sm)",
                border: "1px solid rgba(15,30,51,0.06)",
                background: "var(--card-bg)",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => setEditing(r)}
                  aria-label={`Editar ${r.name}`}
                  style={{
                    flex: "1 1 180px",
                    minWidth: 0,
                    textAlign: "left",
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    color: "inherit",
                  }}
                >
                  <div style={{ fontSize: 13.5, fontWeight: 600, overflowWrap: "anywhere" }}>
                    {r.name}
                    <span style={{ fontWeight: 400, color: "var(--navy-500)" }}> · {roomSummary(r)}</span>
                  </div>
                  <div style={{ fontSize: 11, color: "var(--navy-300)", marginTop: 2 }}>
                    {roomScheduleText(r.scheduleCount)}
                  </div>
                </button>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 2, alignItems: "center" }}>
                  {idx > 0 && (
                    <button
                      type="button"
                      style={linkBtn}
                      onClick={() => onMove(r, -1)}
                      disabled={pending}
                      aria-busy={save.isBusy(`move:${r.id}:-1`) || undefined}
                      aria-label={`Subir ${r.name}`}
                    >
                      Subir
                    </button>
                  )}
                  {idx < active.length - 1 && (
                    <button
                      type="button"
                      style={linkBtn}
                      onClick={() => onMove(r, 1)}
                      disabled={pending}
                      aria-busy={save.isBusy(`move:${r.id}:1`) || undefined}
                      aria-label={`Bajar ${r.name}`}
                    >
                      Bajar
                    </button>
                  )}
                  <button
                    type="button"
                    style={{ ...linkBtn, color: "var(--danger-fg)" }}
                    onClick={() => void onArchive(r)}
                    disabled={pending}
                    aria-busy={save.isBusy(`archive:${r.id}`) || undefined}
                    aria-label={`Archivar ${r.name}`}
                  >
                    {save.isBusy(`archive:${r.id}`) ? "Archivando…" : "Archivar"}
                  </button>
                </div>
              </div>
              {blocked?.id === r.id && (
                <div style={{ marginTop: 8 }}>
                  <RoomArchiveBlockers
                    error={blocked.error}
                    blockers={blocked.blockers}
                    onDismiss={() => setBlocked(null)}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {archived.length > 0 && (
        <div>
          <button
            type="button"
            style={{ ...linkBtn, color: "var(--navy-500)" }}
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            aria-controls={archivedId}
          >
            {showArchived ? "Ocultar" : "Ver"} archivadas ({archived.length})
          </button>
          {showArchived && (
            <ul id={archivedId} style={{ listStyle: "none", margin: "4px 0 0", padding: 0, display: "grid", gap: 6 }}>
              {archived.map((r) => (
                <li
                  key={r.id}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "6px 12px",
                    borderRadius: "var(--r-sm)",
                    background: "rgba(15,30,51,0.04)",
                  }}
                >
                  <div style={{ minWidth: 0, fontSize: 12.5, color: "var(--navy-500)", overflowWrap: "anywhere" }}>
                    <strong>{r.name}</strong> · {roomSummary(r)}
                  </div>
                  <div style={{ display: "flex", gap: 2 }}>
                    <button
                      type="button"
                      style={linkBtn}
                      onClick={() => setEditing(r)}
                      disabled={pending}
                      aria-label={`Editar ${r.name}`}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      style={linkBtn}
                      onClick={() => onRestore(r)}
                      disabled={pending}
                      aria-busy={save.isBusy(`restore:${r.id}`) || undefined}
                      aria-label={`Restaurar ${r.name}`}
                    >
                      {save.isBusy(`restore:${r.id}`) ? "Restaurando…" : "Restaurar"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {creating && <RoomDrawer locationId={locationId} onClose={() => setCreating(false)} />}
      {editing && <RoomDrawer locationId={locationId} room={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

/** Qué impide archivar la sala y dónde se resuelve cada cosa (SR-D8). */
export function RoomArchiveBlockers({
  error,
  blockers,
  onDismiss,
}: {
  error: string;
  blockers?: Blockers;
  onDismiss: () => void;
}) {
  const items = blockers ? roomArchiveBlockerItems(blockers) : [];
  return (
    <ErrorBox>
      {items.length === 0 ? (
        error
      ) : (
        <>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>{ROOMS_COPY.blockedTitle}</div>
          <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 2 }}>
            {items.map((it) => (
              <li key={it.text}>
                <strong>{it.n}</strong> {it.text}
                {it.hint && (
                  <>
                    {" "}
                    <PathHintLink hint={it.hint} />.
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <button
        type="button"
        onClick={onDismiss}
        style={{ ...linkBtn, color: "var(--danger-fg)", padding: "4px 0 0", minHeight: 0 }}
      >
        Entendido
      </button>
    </ErrorBox>
  );
}

const KIND_OPTIONS = ROOM_KINDS.map((k) => ({ value: k, label: ROOM_KIND_LABEL[k] }));

/** Campos del form, en orden: Nombre, Tipo, Profesionales a la vez. No controlado (FormData). */
export function RoomForm({ draft, errors, autoFocus }: { draft: RoomDraft; errors: RoomDraftErrors; autoFocus?: boolean }) {
  return (
    <>
      <FormField
        label="Nombre"
        name="name"
        required
        autoFocus={autoFocus}
        placeholder={ROOM_NAME_PLACEHOLDER}
        defaultValue={draft.name}
        error={errors.name}
      />
      <FormField as="select" label="Tipo" name="kind" defaultValue={draft.kind} options={KIND_OPTIONS} error={errors.kind} />
      <FormField
        label={ROOM_CAPACITY_LABEL}
        name="capacity"
        type="number"
        min={ROOM_CAPACITY_MIN}
        max={ROOM_CAPACITY_MAX}
        step={1}
        required
        defaultValue={draft.capacity}
        hint={ROOM_CAPACITY_HELP}
        error={errors.capacity}
      />
    </>
  );
}

function RoomDrawer({ locationId, room, onClose }: { locationId: string; room?: RoomRow; onClose: () => void }) {
  // CF5-G: `useSaveAction` (antes `useTransition`): «Guardando…» al instante, un throw no tira la pantalla. El error
  // del server lo maneja este form (`errorTo: "none"`): si ya se ve en un campo no se repite abajo.
  const save = useSaveAction();
  const pending = save.busy;
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<RoomDraftErrors>({});
  const formRef = useRef<HTMLFormElement>(null);
  const { dirty, onFormInput } = useFormDirty(formRef);
  const [initial] = useState<RoomDraft>(() => (room ? roomDraftFromRow(room) : emptyRoomDraft()));

  const submit = (fd: FormData) => {
    // Enter envía igual con el botón ocupado: la guardia va acá (diseño §1b).
    if (save.busy) return;
    setError(null);
    const draft = draftFromForm(fd);
    const local = validateRoomDraft(draft);
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    const payload = roomDraftToPayload(draft);
    void save
      .run<unknown>(() => (room ? updateRoom({ id: room.id, ...payload }) : createRoom({ locationId, ...payload })), {
        errorTo: "none",
        success: room ? ROOMS_COPY.saved : ROOMS_COPY.created,
      })
      .then((r) => {
        if (r.kind === "ok") onClose();
        else if (r.kind === "thrown") setError(r.error);
        else if (r.kind === "rejected") {
          const fe = r.fieldErrors ?? {};
          const fieldErrs: RoomDraftErrors = {
            name: fe.name?.[0],
            kind: fe.kind?.[0],
            capacity: fe.capacity?.[0],
          };
          setErrors(fieldErrs);
          // Si el error ya se ve en un campo (p. ej. nombre tomado), no se repite abajo.
          if (!fieldErrs.name && !fieldErrs.kind && !fieldErrs.capacity) setError(r.error);
        }
      });
  };

  return (
    <Drawer open onClose={onClose} dirty={dirty} title={room ? ROOMS_COPY.drawerEdit : ROOMS_COPY.drawerNew} width={420}>
      <form
        ref={formRef}
        action={submit}
        onInput={onFormInput}
        onChange={onFormInput}
        noValidate
        style={{ display: "grid", gap: 12 }}
      >
        <RoomForm draft={initial} errors={errors} autoFocus={!room} />
        {error && <ErrorBox>{error}</ErrorBox>}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
          <Button
            type="submit"
            variant="primary"
            busy={save.isBusy()}
            busyText="Guardando…"
            disabled={pending}
            style={{ width: "100%", justifyContent: "center" }}
          >
            Guardar
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={onClose}
            disabled={pending}
            style={{ width: "100%", justifyContent: "center" }}
          >
            Cancelar
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
