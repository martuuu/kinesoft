"use client";

/**
 * CF6d · QF-UP (C-QF-NOTE5, ADR-055): la «Nota del consultorio» (`Patient.officeNote`) en el perfil del paciente.
 *
 * Decisiones de Martin (18-nov) que esto pinta:
 *  - HF-NOTE (29-nov): en el hero, recuadro discreto con la nota recortada a dos renglones («Ver todo») y «Editar»; sin nota
 *    no ocupa lugar y «Agregar nota» va con las acciones, al lado de «Agregar turno» (`OfficeNoteAddButton`).
 *  - Se ve SOLO acá (perfil), debajo de los datos del hero, en los tres niveles: `full` (`PatientHero`), `admin`
 *    (`PatientAdminHero`, Secretaria y Facturación) y `basic` (`PatientBasicView`). La edita todo el que abre el perfil;
 *    soporte (y un consultorio en solo lectura) la ve sin «Editar»: `canEdit` lo calcula la página
 *    (`!actor.support && writableError(actor) === null`) y la action lo vuelve a cortar.
 *  - Debajo, MUY en chico, «Editada por <nombre> · dd/mm» o «Borrada por <nombre> · dd/mm» (`officeNoteStampLabel`,
 *    fecha de Argentina: en Vercel el host es UTC y a la noche un `getDate()` diría el día siguiente).
 *  - Nota interna y NO clínica: lo dice el hint del Drawer, literal.
 *
 * Por qué el Drawer va en otro módulo y por `next/dynamic` (con precarga en hover/foco, como «Editar paciente»):
 *  - `/pacientes/[id]` vive a pocos kB de su techo de 180 (hero.tsx, CF3/FC-3d): el Drawer, el FormField, el
 *    `useSaveAction` y la server action entran recién cuando alguien va a editar. Lo que se ve (la nota y el sello) es
 *    solo texto y sale en el SSR.
 *  - Los render tests que montan el hero no mockean `@/lib/patient-office-note` ("use server" → `lib/session`, que usa
 *    `React.cache`): con el import estático todos esos archivos se caían al importar.
 *
 * C-QF-NOTE8: en `components/**` solo se nombra la VISTA (`officeNoteView`, armada por el server con el nombre ya
 * resuelto), nunca las columnas crudas; y solo en los 4 componentes del perfil. El Drawer recibe `current`.
 */
import dynamic from "next/dynamic";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { IconPlus } from "@/components/ui/icons";
import type { ConfirmOptions } from "@/components/ui/confirm-dialog";
import type { SaveAction } from "@/hooks/use-save-action";
import type { PatientOfficeNoteView, SetPatientOfficeNoteInputRaw } from "@/lib/patients-types";
import type { setPatientOfficeNote } from "@/lib/patient-office-note";
import {
  OFFICE_NOTE_COPY,
  OFFICE_NOTE_MAX_CHARS,
  normalizeOfficeNote,
  officeNoteStampLabel,
} from "@/lib/patient-office-note-logic";
import styles from "./office-note.module.css";

/**
 * `2000` → `2.000` (ZB-2): el contador del Drawer con el mismo formato que el del import y que `OFFICE_NOTE_COPY.tooLong`.
 * Copia del helper de `import/review/review-logic.ts` (importarlo traería la revisión del import al perfil); sin
 * `toLocale*`, que depende del locale del host.
 */
export function thousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Copy de la UI de la nota (lo de la action y el hint viven en `OFFICE_NOTE_COPY`, una sola fuente con el server). */
export const OFFICE_NOTE_UI_COPY = {
  add: "Agregar nota",
  edit: "Editar",
  more: "Ver todo",
  less: "Ver menos",
  // ZB-2: «Nota del consultorio» en los dos Drawers (el del import ya lo dice); un lector anuncia el campo fuera de
  // contexto y «Nota» sola no dice cuál. HF-NOTE: en el Drawer del perfil el rótulo es solo para el lector (`k-sr-only`):
  // visible repetía el título del Drawer.
  label: "Nota del consultorio",
  placeholder: "Ej.: prefiere turnos a la mañana; avisarle por WhatsApp el día anterior.",
  save: "Guardar",
  clear: "Borrar nota",
  busy: "Guardando…",
  cancel: "Cancelar",
  savedToast: "Nota guardada",
  clearedToast: "Nota borrada",
  dirty: "Tenés cambios en la nota sin guardar. Si cerrás, se pierden.",
  clearConfirmTitle: "¿Borrar la nota del consultorio?",
  clearConfirmBody: "Nadie del equipo la va a ver más. Queda registrado quién la borró y cuándo.",
  clearConfirmLabel: "Borrar nota",
  reload: "Recargar",
  reloading: "Recargando…",
  latestTitle: "Última versión",
  latestBody: "Esta es la nota que está guardada ahora. Si guardás, la tuya la reemplaza.",
  latestEmpty: "Ahora no hay nota guardada.",
} as const;

/** Lo que pinta el bloque de la nota según la vista y si se puede editar. */
export type OfficeNoteDisplay =
  | { kind: "none" }
  | { kind: "empty" }
  | { kind: "note"; text: string; stamp: string }
  | { kind: "cleared"; stamp: string };

/**
 * `null` = nunca se escribió (sin sello): vacío discreto con «Agregar nota» si puede editar, y nada si no (soporte no
 * ve un bloque vacío). `text: null` con sello = alguien la borró: el «Borrada por…» se ve igual (es un rastro).
 */
export function officeNoteDisplay(view: PatientOfficeNoteView | null, canEdit: boolean): OfficeNoteDisplay {
  if (!view) return canEdit ? { kind: "empty" } : { kind: "none" };
  const stamp = officeNoteStampLabel({
    cleared: view.text === null,
    editedByName: view.editedByName,
    editedAtIso: view.editedAtIso,
  });
  return view.text === null ? { kind: "cleared", stamp } : { kind: "note", text: view.text, stamp };
}

/**
 * Contador del Drawer en code points, como el CHECK de M40 (`char_length`) y `normalizeOfficeNote`: con `.length` un
 * emoji contaba 2 y la UI decía «pasado» con una nota que el server acepta. Cuenta lo que se GUARDARÍA (sin CRLF,
 * invisibles ni espacios de los bordes); si ya se pasó del tope, cuenta el texto recortado tal cual.
 */
export function officeNoteCount(draft: string): { count: number; over: boolean } {
  const n = normalizeOfficeNote(draft);
  const count = n.ok ? [...(n.note ?? "")].length : [...draft.trim()].length;
  return { count, over: count > OFFICE_NOTE_MAX_CHARS };
}

/**
 * Dirty-guard del Drawer: ¿lo escrito cambia la nota guardada? Compara la nota NORMALIZADA (lo que guardaría el server)
 * con la que se abrió: un CRLF pegado o un espacio al final no son un cambio (cerrar no pregunta y «Guardar» sigue
 * apagado). Pasada del tope cuenta como cambio: cerrar tiene que avisar que se pierde.
 */
export function officeNoteDirty(draft: string, baseText: string | null): boolean {
  const n = normalizeOfficeNote(draft);
  if (!n.ok) return true;
  return n.note !== (baseText ?? null);
}

/**
 * Después de «Recargar» (CAS perdido): ¿ya llegó la versión nueva? Llega cuando el sello de la vista del perfil deja de
 * ser el que el Drawer tenía como base (otro guardó, o la borró). Hasta entonces el botón dice «Recargando…».
 */
export function officeNoteStaleResolved(baseStamp: string | null, current: PatientOfficeNoteView | null): boolean {
  return (current?.stamp ?? null) !== baseStamp;
}

/** Lo que devuelve `setPatientOfficeNote` cuando guarda (la vista nueva, con el nombre ya resuelto por el server). */
export type OfficeNoteSaved = Extract<Awaited<ReturnType<typeof setPatientOfficeNote>>, { ok: true }>["data"];

export type OfficeNoteSubmitResult =
  | { next: "close"; data: OfficeNoteSaved }
  | { next: "stay"; stale: boolean }
  | { next: "cancelled" };

/**
 * El submit del Drawer (exportado para el test, que lo corre con `confirm`, `run` y la action falsos):
 *  1. Si lo escrito BORRA una nota que había, pregunta ANTES de `save.run` (CF5-E2E2: un `useConfirm` adentro de la
 *     transition de `useSaveAction` se cuelga). Borrar no se deshace (solo queda el «Borrada por…»).
 *  2. Guarda por `useSaveAction` con el texto crudo (el server normaliza: una sola regla) y el sello de la vista que
 *     se abrió como `expectedStamp` (C-QF-NOTE3: CAS sobre `officeNoteUpdatedAt`; `null` = la ficha nunca tuvo nota).
 *  3. El error va inline (el Drawer queda abierto). Si es el del CAS, el Drawer ofrece «Recargar».
 */
export async function submitOfficeNote(o: {
  patientId: string;
  draft: string;
  baseStamp: string | null;
  hadText: boolean;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  run: SaveAction["run"];
  action: (raw: SetPatientOfficeNoteInputRaw) => ReturnType<typeof setPatientOfficeNote>;
}): Promise<OfficeNoteSubmitResult> {
  const n = normalizeOfficeNote(o.draft);
  const clearing = n.ok && n.note === null;
  if (clearing && o.hadText) {
    const yes = await o.confirm({
      title: OFFICE_NOTE_UI_COPY.clearConfirmTitle,
      message: OFFICE_NOTE_UI_COPY.clearConfirmBody,
      confirmLabel: OFFICE_NOTE_UI_COPY.clearConfirmLabel,
      tone: "danger",
    });
    if (!yes) return { next: "cancelled" };
  }
  const out = await o.run(
    () => o.action({ patientId: o.patientId, note: o.draft, expectedStamp: o.baseStamp }),
    {
      key: "office-note",
      errorTo: "inline",
      success: clearing ? OFFICE_NOTE_UI_COPY.clearedToast : OFFICE_NOTE_UI_COPY.savedToast,
    }
  );
  if (out.kind === "ok") return { next: "close", data: out.data };
  if (out.kind === "rejected") return { next: "stay", stale: out.error === OFFICE_NOTE_COPY.stale };
  return { next: "stay", stale: false };
}

const loadOfficeNoteDrawer = () => import("./office-note-drawer");
function preloadOfficeNoteDrawer() {
  void loadOfficeNoteDrawer().catch(() => {});
}
const OfficeNoteDrawer = dynamic(() => loadOfficeNoteDrawer().then((m) => m.OfficeNoteDrawer), {
  ssr: false,
  loading: () => null,
});

/**
 * HF-NOTE (29-nov, decisión de Martin; reemplaza el «texto entero, sin recorte» de ZB-2 de CF6d): en el hero la nota va
 * recortada a dos renglones. Desde este largo (o con un salto de línea) se ofrece «Ver todo», que la despliega ahí mismo:
 * soporte y el modo lectura no abren el Drawer y tienen que poder leerla entera igual.
 */
export const OFFICE_NOTE_CLAMP_CHARS = 140;
export function officeNoteNeedsMore(text: string): boolean {
  return text.includes("\n") || [...text].length > OFFICE_NOTE_CLAMP_CHARS;
}

/** Estado compartido de la nota: el bloque (en los datos del hero) y «Agregar nota» (en las acciones) son hermanos lejanos. */
export type OfficeNoteState = {
  display: OfficeNoteDisplay;
  canEdit: boolean;
  open: () => void;
  /** El Drawer (porta a `body`): el que usa el hook lo monta en cualquier lado, fuera del Card glass por prolijidad. */
  drawer: ReactNode;
};

/**
 * `officeNoteView` es la del server (`patientCoreInTx`); se copia en estado para pintar la nota nueva apenas guarda (la
 * action devuelve la vista con el nombre resuelto) y se re-sincroniza cuando la revalidación trae otra (por sello y
 * texto: el objeto cambia de identidad en cada render del padre).
 */
export function useOfficeNote({
  patientId,
  officeNoteView = null,
  canEdit,
}: {
  patientId: string;
  officeNoteView?: PatientOfficeNoteView | null;
  canEdit: boolean;
}): OfficeNoteState {
  const [view, setView] = useState<PatientOfficeNoteView | null>(officeNoteView);
  const syncKey = officeNoteView ? `${officeNoteView.stamp}|${officeNoteView.text ?? ""}` : "";
  useEffect(() => {
    setView(officeNoteView);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se sincroniza por contenido (`syncKey`), no por identidad
  }, [syncKey]);
  const [editing, setEditing] = useState(false);
  const drawer =
    editing && canEdit ? (
      <OfficeNoteDrawer
        patientId={patientId}
        current={view}
        onClose={() => setEditing(false)}
        onSaved={(d) => {
          setView(d.officeNoteView);
          setEditing(false);
        }}
      />
    ) : null;
  return { display: officeNoteDisplay(view, canEdit), canEdit, open: () => setEditing(true), drawer };
}

/**
 * HF-NOTE: «Agregar nota» al lado de «Agregar turno» (antes quedaba suelto en el medio del hero). Solo sin nota y sin
 * sello: con nota (o con el «Borrada por…») el bloque trae su propio «Editar» / «Agregar nota». Mismo aspecto que los
 * secundarios del hero (`className`/`style` los pasa el hero); en el celular, fila entera al final (C-QF-NOTE5).
 */
export function OfficeNoteAddButton({
  note,
  className,
  style,
}: {
  note: OfficeNoteState;
  className?: string;
  style?: CSSProperties;
}) {
  if (!note.canEdit || note.display.kind !== "empty") return null;
  return (
    <Button
      type="button"
      variant="ghost"
      className={[className, styles.addAction].filter(Boolean).join(" ")}
      style={style}
      onClick={note.open}
      onPointerEnter={preloadOfficeNoteDrawer}
      onFocus={preloadOfficeNoteDrawer}
      data-testid="office-note-add"
    >
      <IconPlus size={12} /> {OFFICE_NOTE_UI_COPY.add}
    </Button>
  );
}

/**
 * El bloque de la nota. `hero` = recuadro discreto debajo de los datos (dos renglones, «Ver todo»); sin nota no ocupa
 * lugar (el «Agregar nota» está en las acciones). `card` = vista `basic`: también muestra el vacío con su «Agregar nota»
 * (ahí no hay fila de acciones).
 */
export function OfficeNoteBlock({ note, placement = "hero" }: { note: OfficeNoteState; placement?: "hero" | "card" }) {
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);
  const { display } = note;
  if (display.kind === "none") return null;
  if (display.kind === "empty" && placement === "hero") return null;

  const editButton = note.canEdit ? (
    <button
      type="button"
      className={styles.edit}
      onClick={note.open}
      onPointerEnter={preloadOfficeNoteDrawer}
      onFocus={preloadOfficeNoteDrawer}
    >
      {display.kind === "note" ? OFFICE_NOTE_UI_COPY.edit : OFFICE_NOTE_UI_COPY.add}
    </button>
  ) : null;
  const more = display.kind === "note" && officeNoteNeedsMore(display.text);

  return (
    <section
      className={[styles.note, placement === "card" && styles.noteCard, display.kind === "empty" && styles.noteEmpty]
        .filter(Boolean)
        .join(" ")}
      aria-labelledby={titleId}
      data-testid="office-note"
    >
      <div className={styles.head}>
        <h2 id={titleId} className={styles.title}>
          {OFFICE_NOTE_COPY.title}
        </h2>
        {(display.kind === "note" || display.kind === "cleared") && (
          <p className={styles.stamp} data-testid="office-note-stamp">
            {display.stamp}
          </p>
        )}
        {editButton}
      </div>
      {display.kind === "note" && (
        <p
          className={[styles.text, more && !expanded && styles.clamp].filter(Boolean).join(" ")}
          data-testid="office-note-text"
        >
          {display.text}
        </p>
      )}
      {more && (
        <button type="button" className={styles.more} aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? OFFICE_NOTE_UI_COPY.less : OFFICE_NOTE_UI_COPY.more}
        </button>
      )}
    </section>
  );
}

/** Bloque + Drawer juntos (vista `basic`, donde no hay fila de acciones aparte). */
export function OfficeNote({
  patientId,
  officeNoteView = null,
  canEdit,
  placement = "hero",
}: {
  patientId: string;
  officeNoteView?: PatientOfficeNoteView | null;
  canEdit: boolean;
  placement?: "hero" | "card";
}) {
  const note = useOfficeNote({ patientId, officeNoteView, canEdit });
  return (
    <>
      <OfficeNoteBlock note={note} placement={placement} />
      {note.drawer}
    </>
  );
}
