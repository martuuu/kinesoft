"use client";

/**
 * HC Archivos tab — uploads, list, signed downloads, delete. Lazy
 * loads on tab open via `listPatientFiles`. Re-fetches on every
 * successful mutation (controlled by a `bump` counter so the effect
 * dep array re-fires).
 *
 * BC2 W3 · U-FILE (HC por registro, ADR-046; bc-design-hcr C-HCR2/C-HCR5/D-HCR-7). Un archivo es de su AUTOR: la lista
 * ya llega filtrada por el resolver del server (lo que no se ve no viaja). Acá solo se pinta:
 *   - quién lo cargó («Cargado por vos» / «Cargado por <nombre>»);
 *   - el autor (o su custodio) = `canDelete` elige «Solo yo» / «Compartida con…» por archivo, y solo él lo borra;
 *   - un archivo compartido no se borra (FK RESTRICT): no se ofrece «Eliminar»; si igual llega al server (otra pestaña,
 *     un grant ya revocado), la copy «Se compartió: queda en la HC.» sale tal cual en el toast de error;
 *   - quien no escribe historia clínica (Secretaria, Facturación, Titular sin agenda) no ve «Subir archivo».
 * La pestaña ya es un chunk diferido del perfil (`TAB_LOADERS.archivos`): nada de esto pesa en el first load.
 */
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { IconFile, IconX } from "@/components/ui/icons";
import styles from "./archivos-view.module.css";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import {
  confirmPatientFileUpload,
  deletePatientFile,
  getDownloadUrl,
  listPatientFiles,
  requestPatientFileUpload,
  uploadPatientFile,
} from "@/lib/files";
import type { PatientFileRow } from "@/lib/files-types";
import type { ClinicalGrantDTO } from "@/lib/clinical-grants-types";
// U-VIS (W3): el panel «Solo yo» / «Compartida con…» es el mismo de las fichas; va lazy (no pesa hasta que hay un archivo
// propio en pantalla) y los grants se leen UNA vez por pestaña con su hook.
import { LazyClinicalRecordSharePanel, LazyClinicalVisibilitySelector } from "@/components/clinical-share/lazy";
import { usePatientClinicalGrants } from "@/components/clinical-share/use-patient-clinical-grants";
import { PRIVATE_VISIBILITY, recordShareState, visibilityGranteeIds } from "@/components/clinical-share/logic";
import { ClinicalShareChip } from "@/components/clinical-share/share-chip";
import type { ClinicalVisibilityValue, PatientClinicalGrantsView } from "@/components/clinical-share/types";
import { shareClinicalRecord } from "@/lib/clinical-grants";
import type { PatientFileCategory } from "@prisma/client";
import {
  UPLOAD_COPY,
  putWithXhr,
  runPatientFileUpload,
  uploadProgressPercent,
  validateUploadFile,
  type UploadDeps,
  type UploadState,
} from "@/lib/files-upload-logic";

/*
 * FC-4b (C-FC10): la subida va directo a Storage con una URL firmada (25 MB reales; antes el body de la action cortaba
 * en 4,5 MB). La máquina de estados y el PUT viven en `lib/files-upload-logic.ts` (con test); acá solo se pinta.
 */
const UPLOAD_DEPS: Omit<UploadDeps, "uploadStub"> = {
  request: requestPatientFileUpload,
  put: putWithXhr,
  confirm: confirmPatientFileUpload,
};

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const FILE_CATEGORIES: { value: string; label: string }[] = [
  { value: "REPORT", label: "Informe / estudio" },
  { value: "DERIVATION", label: "Derivación" },
  { value: "CONSENT", label: "Consentimiento" },
  { value: "IMAGE", label: "Imagen / video" },
  { value: "RECEIPT", label: "Recibo" },
  { value: "OTHER", label: "Otro" },
];

/**
 * Fila tal como la pinta la UI = `PatientFileRow` (INT-W3: `listPatientFiles` ya manda `authorPractitionerId`,
 * `authorName`, `mine` y `shared` en la misma sentencia). Se deja el alias para no tocar a los consumidores.
 */
type FileRowView = PatientFileRow;

export const FILE_SHARE_COPY = {
  sharedWithMe: "Compartido con vos",
  uploadShared: "Archivo subido y compartido. Ya no se puede eliminar: queda en la historia clínica.",
  uploadShareErrorTitle: "El archivo se subió, pero no pudimos compartirlo",
  empty: "Sin archivos tuyos ni compartidos con vos.",
  /** ZB-5: un archivo propio ya compartido no ofrece «Eliminar»; sin esto la columna quedaba vacía sin decir por qué. */
  sharedKeeps: "Se compartió: queda en la historia clínica",
  manage: "Quién lo ve",
  manageTitle: "Quién ve este archivo",
  manageAria: (name: string) => `Quién ve el archivo «${name}»`,
} as const;

/** Línea de autor de la fila; `null` si el server todavía no manda el dato. */
export function fileAuthorLabel(row: Partial<Pick<FileRowView, "mine" | "authorName">>): string | null {
  if (row.mine === true) return "Cargado por vos";
  return row.authorName ? `Cargado por ${row.authorName}` : null;
}

/** Grants FILE vivos (los que quien mira puede revocar) agrupados por archivo. AUTHOR/NOTE/PLAN no son «por archivo». */
export function fileGrantsByFile(grants: readonly ClinicalGrantDTO[]): Map<string, ClinicalGrantDTO[]> {
  const m = new Map<string, ClinicalGrantDTO[]>();
  for (const g of grants) {
    if (g.scope !== "FILE" || !g.fileId) continue;
    const list = m.get(g.fileId);
    if (list) list.push(g);
    else m.set(g.fileId, [g]);
  }
  return m;
}

/** «Eliminar» solo para el autor o su custodio y si no se compartió (D-HCR-7). El server es la barrera igual. */
export function canOfferFileDelete(
  row: Pick<FileRowView, "id" | "canDelete"> & Partial<Pick<FileRowView, "shared">>,
  sharedIds: ReadonlySet<string>
): boolean {
  return row.canDelete && row.shared !== true && !sharedIds.has(row.id);
}

export function ArchivosView({
  patientId,
  readOnly = false,
  canUpload = false,
}: {
  patientId: string;
  /**
   * Acceso ≠ `full` = solo ver la lista: sin subir, borrar ni descargar (las
   * actions de lib/files.ts ya lo rechazan en el server; esto evita ofrecer
   * botones que fallan). Hoy el perfil solo se monta con acceso `full`, así
   * que el default es editable, igual que `TurnosView`.
   */
  readOnly?: boolean;
  /**
   * BC2 (C-HCR10): solo quien escribe HC propia sube (el server exige `full` + profesional, `clinicalWriteError`). Falla
   * cerrado: sin el prop, la Secretaria / Facturación / el Titular sin agenda no ven un botón que el server rechaza.
   */
  canUpload?: boolean;
}) {
  const showUpload = !readOnly && canUpload;
  const [files, setFiles] = useState<FileRowView[]>([]);
  const [loading, setLoading] = useState(true);
  const [listFailed, setListFailed] = useState(false);
  // Solo la descarga (una lectura que abre una pestaña) sigue en una transition; el borrado va por `useSaveAction`.
  const [, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = useSaveAction();
  // CF5-P: qué fila se está borrando. Antes el borrado no mostraba nada hasta que la fila desaparecía (y un error se
  // pintaba en la card de subida, lejos de la fila): ahora la fila dice «Eliminando…» y el resultado sale en un toast.
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const confirm = useConfirm();
  const toast = useToast();

  // Sequence-guarded fetch: a rapid patientId switch can't have a stale
  // response from the previous patient overwrite the current one.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setListFailed(false);
    listPatientFiles(patientId)
      .then((r) => {
        if (cancelled) return;
        setFiles(r);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setListFailed(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patientId, bump]);

  const refresh = () => setBump((b) => b + 1);

  // ── «Solo yo» / «Compartida con…» (C-HCR5) ──────────────────────────────────────────────────────────────────────
  // Una sola lectura por pestaña y solo si hay archivos propios (los ajenos no tienen panel): `listPatientClinicalGrants`
  // devuelve los grants vivos que quien mira puede revocar + los destinatarios (solo ids y nombres de profesionales).
  // Con «Subir archivo» a la vista también: el selector «Solo yo» / «Compartida con…» del alta necesita los destinatarios.
  const anyOwn = !readOnly && files.some((f) => f.canDelete);
  const grantsState = usePatientClinicalGrants(anyOwn || showUpload ? patientId : null);
  // Decisión 8: todo archivo nuevo arranca «Solo yo».
  const [visibility, setVisibility] = useState<ClinicalVisibilityValue>(PRIVATE_VISIBILITY);
  const byFile = fileGrantsByFile(grantsState.view?.grants ?? []);
  // Archivos que se compartieron (o se dejaron de compartir) en esta visita: el grant revocado igual frena el borrado
  // (FK RESTRICT, D-HCR-7), así que «Eliminar» no vuelve aunque ya no quede nadie vivo.
  const [sharedHere, setSharedHere] = useState<ReadonlySet<string>>(() => new Set());
  const sharedIds = new Set<string>([...sharedHere, ...byFile.keys()]);
  const onShareChanged = (fileId: string) => {
    setSharedHere((s) => new Set([...s, fileId]));
    grantsState.reload();
  };

  // Subida en curso: `null` = no hay. Va fuera de `useTransition` para que la barra se actualice en cada evento de
  // progreso (dentro de una transición React difiere los renders y la barra saltaba de 0 a 100).
  const [upload, setUpload] = useState<UploadState | null>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const uploading = upload !== null && upload.phase !== "done";

  // Si se desmonta (cambio de pestaña o de paciente) con un PUT en vuelo, se corta: no queda subiendo en segundo plano
  // un archivo cuya confirmación nadie va a pedir (lo que quede en `pending/` lo barre el cron).
  useEffect(() => () => abortRef.current?.abort(), []);

  const onPick = (file: File | null) => {
    setError(null);
    setChosen(file);
    // Validación previa al elegir: más de 25 MB o un tipo no permitido se avisa antes de apretar «Subir».
    if (file) {
      const v = validateUploadFile(file);
      if (!v.ok) setError(v.error);
    }
  };

  const onUpload = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (uploading) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const file = chosen ?? (fd.get("file") instanceof File ? (fd.get("file") as File) : null);
    if (!file || file.size === 0) {
      setError(file ? UPLOAD_COPY.empty : UPLOAD_COPY.noFile);
      return;
    }
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    const outcome = await runPatientFileUpload(
      {
        ...UPLOAD_DEPS,
        // El camino stub necesita el paciente: `uploadPatientFile(patientId, formData)`.
        uploadStub: (stubFd) => uploadPatientFile(patientId, stubFd),
      },
      {
        patientId,
        file,
        category: String(fd.get("category") ?? "OTHER") as PatientFileCategory,
        description: String(fd.get("description") ?? ""),
      },
      setUpload,
      ac.signal,
    );
    if (abortRef.current === ac) abortRef.current = null;
    if (ac.signal.aborted && outcome.kind !== "done") {
      // Desmontado o cancelado: no se pinta nada sobre un componente que puede no estar.
      setUpload(null);
      return;
    }
    if (outcome.kind === "done") {
      formRef.current?.reset();
      setChosen(null);
      setUpload(null);
      // «Compartida con…» al subir: el archivo ya existe (es del autor, «Solo yo»); se comparte DESPUÉS del alta con su id.
      // Si compartir falla, el archivo queda subido y «Solo yo»: el toast lo dice y se puede compartir desde la fila.
      const grantees = visibilityGranteeIds(visibility);
      setVisibility(PRIVATE_VISIBILITY);
      if (grantees.length > 0) {
        await save.run(() => shareClinicalRecord({ kind: "FILE", recordId: outcome.id, granteePractitionerIds: grantees }), {
          key: `share:${outcome.id}`,
          success: FILE_SHARE_COPY.uploadShared,
          errorTitle: FILE_SHARE_COPY.uploadShareErrorTitle,
        });
        setSharedHere((s) => new Set([...s, outcome.id]));
        grantsState.reload();
      } else {
        toast.success(UPLOAD_COPY.uploaded);
      }
      refresh();
      return;
    }
    setUpload(null);
    if (outcome.kind === "error") setError(outcome.message);
  };

  const onCancel = () => {
    abortRef.current?.abort();
    setError(UPLOAD_COPY.cancelled);
  };

  // A2b-S-ui: `useConfirm` en vez del `window.confirm` nativo (AGENTS §5).
  const onDelete = async (id: string) => {
    const ok = await confirm({
      title: "¿Eliminar este archivo?",
      message: "Se borra de la historia clínica del paciente. Esta acción no se puede deshacer.",
      confirmLabel: "Eliminar",
      tone: "danger",
    });
    if (!ok) return;
    setDeletingId(id);
    const outcome = await save.run(() => deletePatientFile(id), {
      key: `delete:${id}`,
      success: ARCHIVO_DELETE_COPY.success,
      errorTitle: ARCHIVO_DELETE_COPY.errorTitle,
    });
    setDeletingId(null);
    // Re-render (diseño §1d (d)): la lista es estado local de la pestaña; se quita la fila solo si el server borró.
    if (outcome.kind === "ok") setFiles((s) => s.filter((f) => f.id !== id));
  };

  /**
   * T4-Z: la pestaña se abre SINCRÓNICA dentro del click y la URL firmada se asigna después. Antes `window.open` corría
   * después del await de la action: sin activación del usuario, Safari y los bloqueadores de pop-ups lo frenaban sin
   * avisar. Sin `noopener` en el `open` (devolvería null y no se podría asignar la URL): se corta `opener` a mano.
   */
  const onDownload = (id: string) => {
    const win = typeof window !== "undefined" ? window.open("", "_blank") : null;
    if (win) win.opener = null;
    start(async () => {
      let r: Awaited<ReturnType<typeof getDownloadUrl>>;
      try {
        r = await getDownloadUrl(id);
      } catch {
        win?.close();
        setError(UPLOAD_COPY.network);
        return;
      }
      if (!r.ok) {
        win?.close();
        setError(r.error);
        return;
      }
      if (win) win.location.href = r.data.url;
      else window.open(r.data.url, "_blank", "noopener");
    });
  };

  return (
    // MB-1d: grilla por clase (< 768 una columna; ver archivos-view.module.css).
    <div className={`${styles.layout} ${showUpload ? "" : styles.layoutReadOnly}`}>
      {showUpload && (
      <Card glass style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="k-display" style={{ fontSize: 14, fontWeight: 700 }}>
          Subir archivo
        </div>
        <form ref={formRef} onSubmit={onUpload} style={{ display: "grid", gap: 10 }}>
          <label
            style={{
              padding: "20px 14px",
              border: "1.5px dashed var(--sky-300)",
              borderRadius: 14,
              textAlign: "center",
              cursor: "pointer",
              background: "var(--sky-50)",
              fontSize: 12.5,
              color: "var(--navy-700)",
              display: "block",
              position: "relative",
            }}
          >
            <input
              type="file"
              name="file"
              required
              disabled={uploading}
              // `display:none` sacaba el input del orden de foco: con teclado no se podía elegir archivo. Oculto a la
              // vista pero enfocable (el foco se ve en la etiqueta con :focus-within).
              className={styles.fileInput}
              onChange={(e) => onPick(e.currentTarget.files?.[0] ?? null)}
            />
            <IconFile size={20} />
            <div style={{ marginTop: 6, fontWeight: 600, overflowWrap: "anywhere" }}>
              {chosen ? chosen.name : "Elegir archivo"}
            </div>
            <div style={{ fontSize: 11, color: "var(--navy-500)", marginTop: 2 }}>
              {chosen ? formatSize(chosen.size) : "Hasta 25 MB · PDF, imágenes, video, Word, Excel…"}
            </div>
          </label>
          <label style={{ fontSize: 11, fontWeight: 600, color: "var(--navy-500)" }}>
            Categoría
            <select
              name="category"
              defaultValue="REPORT"
              style={{
                marginTop: 4,
                width: "100%",
                padding: "8px 10px",
                borderRadius: 10,
                border: "1px solid rgba(15,30,51,0.08)",
                background: "rgba(255,255,255,0.7)",
                fontSize: 13,
              }}
            >
              {FILE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: 11, fontWeight: 600, color: "var(--navy-500)" }}>
            Descripción (opcional)
            <input
              name="description"
              style={{
                marginTop: 4,
                width: "100%",
                padding: "8px 10px",
                borderRadius: 10,
                border: "1px solid rgba(15,30,51,0.08)",
                background: "rgba(255,255,255,0.7)",
                fontSize: 13,
              }}
            />
          </label>
          {grantsState.view && grantsState.view.recipients.length > 0 && (
            <LazyClinicalVisibilitySelector
              value={visibility}
              onChange={setVisibility}
              recipients={grantsState.view.recipients}
              authorPractitionerId={null}
              subject="FILE"
              disabled={uploading}
              idPrefix="archivo-subir"
            />
          )}
          {upload && upload.phase !== "done" && (
            <UploadProgress state={upload} />
          )}
          {error && (
            <div
              role="alert"
              style={{
                padding: 8,
                borderRadius: 10,
                background: "var(--danger-bg)",
                color: "var(--danger-fg)",
                fontSize: 11.5,
              }}
            >
              {error}
            </div>
          )}
          {uploading ? (
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              // Mientras el server confirma ya no se cancela (ver `runPatientFileUpload`).
              disabled={upload?.phase === "confirming"}
            >
              Cancelar subida
            </Button>
          ) : (
            // CF5-P: ya no se deshabilita con la transition de la descarga/borrado (no tenía que ver con subir); la subida
            // en curso cambia este botón por «Cancelar subida» y `onUpload` corta si ya hay una.
            <Button type="submit" variant="primary">
              Subir
            </Button>
          )}
        </form>
      </Card>
      )}

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div className={styles.tableScroll}>
        <div className={styles.table}>
        <div
          style={{
            padding: "12px 18px",
            display: "grid",
            gridTemplateColumns: "1.5fr 1fr 80px 90px 100px",
            gap: 14,
            fontSize: 10,
            fontWeight: 700,
            color: "var(--navy-500)",
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            borderBottom: "1px solid rgba(15,30,51,0.06)",
          }}
        >
          <span>Nombre</span>
          <span>Categoría</span>
          <span>Tamaño</span>
          <span>Subido</span>
          <span style={{ textAlign: "right" }}>{readOnly ? "" : "Acción"}</span>
        </div>
        {grantsState.status === "error" && (
          // Sin los permisos no se puede pintar «Solo yo» / «Compartida con…» sin mentir: se avisa y la lista sigue.
          <div role="alert" style={{ padding: "8px 18px", fontSize: 11.5, color: "var(--danger-fg)" }}>
            {grantsState.error}
          </div>
        )}
        {loading ? (
          <div role="status" style={{ padding: 24, color: "var(--navy-500)", textAlign: "center", fontSize: 13 }}>
            Cargando archivos…
          </div>
        ) : listFailed ? (
          <div role="alert" style={{ padding: 24, color: "var(--navy-700)", textAlign: "center", fontSize: 13, display: "grid", gap: 10, justifyItems: "center" }}>
            {UPLOAD_COPY.listFailed}
            <Button type="button" variant="ghost" size="sm" onClick={refresh}>
              {UPLOAD_COPY.retry}
            </Button>
          </div>
        ) : files.length === 0 ? (
          <div style={{ padding: 24, color: "var(--navy-500)", textAlign: "center", fontSize: 13 }}>
            {FILE_SHARE_COPY.empty}
          </div>
        ) : (
          files.map((f) => {
            const author = fileAuthorLabel(f);
            return (
            <div key={f.id}>
            <div
              style={{
                padding: "12px 18px",
                display: "grid",
                gridTemplateColumns: "1.5fr 1fr 80px 90px 100px",
                gap: 14,
                alignItems: "center",
                fontSize: 13,
                borderBottom: "1px solid rgba(15,30,51,0.04)",
              }}
            >
              <div>
                <div style={{ fontWeight: 600, color: "var(--navy-900)" }}>{f.name}</div>
                {f.description && (
                  <div style={{ fontSize: 11, color: "var(--navy-500)" }}>{f.description}</div>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 }}>
                  {author && <span style={{ fontSize: 11, color: "var(--navy-500)" }}>{author}</span>}
                  {!readOnly && !f.canDelete && (
                    // Visible sin ser autor ni custodio = lo ve por un grant (atajo o «Compartida con…»): solo lectura.
                    <span className={styles.chip}>{FILE_SHARE_COPY.sharedWithMe}</span>
                  )}
                </div>
                {!readOnly && f.canDelete && grantsState.view && (
                  <FileVisibility file={f} view={grantsState.view} onChanged={() => onShareChanged(f.id)} />
                )}
              </div>
              <span style={{ fontSize: 11.5, color: "var(--navy-500)" }}>
                {FILE_CATEGORIES.find((c) => c.value === f.category)?.label ?? f.category}
              </span>
              <span className="k-mono" style={{ fontSize: 11.5, color: "var(--navy-500)" }}>
                {formatSize(f.sizeBytes)}
              </span>
              <span className="k-mono" style={{ fontSize: 11, color: "var(--navy-500)" }}>
                {f.createdAt.toLocaleDateString("es-AR", { day: "2-digit", month: "short", timeZone: "America/Argentina/Buenos_Aires" })}
              </span>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 4 }}>
                {!readOnly && f.hasDownload && (
                  <button
                    type="button"
                    className={styles.action}
                    onClick={() => onDownload(f.id)}
                    style={{
                      background: "var(--sky-100)",
                      color: "var(--sky-700)",
                      border: "none",
                      padding: "5px 10px",
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Descargar
                  </button>
                )}
                {!readOnly && canOfferFileDelete(f, sharedIds) && (
                  <FileDeleteButton
                    name={f.name}
                    deleting={deletingId === f.id}
                    disabled={deletingId !== null}
                    onClick={() => void onDelete(f.id)}
                  />
                )}
                {!readOnly && f.canDelete && !canOfferFileDelete(f, sharedIds) && (
                  <span style={{ fontSize: 11, color: "var(--navy-500)", textAlign: "right", lineHeight: 1.3 }}>
                    {FILE_SHARE_COPY.sharedKeeps}
                  </span>
                )}
              </div>
            </div>
            </div>
            );
          })
        )}
        </div>
        </div>
      </Card>
    </div>
  );
}

/**
 * ZB-5 (BC2, W3-REV-8): estado y «Quién lo ve» en la fila de un archivo propio, con el panel de U-VIS en un `Modal`
 * (mismo patrón que las fichas). Antes el panel quedaba abierto debajo de cada fila: a 1440 dos archivos llenaban la
 * tabla y a 390 «Dejar de compartir» quedaba fuera de vista, dentro del scroll horizontal de la tabla (`min-width`).
 * El panel sigue lazy: baja recién al abrir el diálogo.
 */
function FileVisibility({
  file,
  view,
  onChanged,
}: {
  file: FileRowView;
  view: PatientClinicalGrantsView;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const author = file.authorPractitionerId ?? null;
  const { grantees } = recordShareState(view.grants, "FILE", file.id, author);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 4 }} data-testid="file-visibility">
      <ClinicalShareChip grantees={grantees} subject="FILE" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={styles.manage}
        data-testid="file-visibility-manage"
        aria-haspopup="dialog"
        aria-label={FILE_SHARE_COPY.manageAria(file.name)}
        onClick={() => setOpen(true)}
      >
        {FILE_SHARE_COPY.manage}
      </Button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={FILE_SHARE_COPY.manageTitle} width={480}>
          <LazyClinicalRecordSharePanel
            kind="FILE"
            recordId={file.id}
            recordLabel={file.name}
            authorPractitionerId={author}
            view={view}
            canShare
            onChanged={onChanged}
          />
        </Modal>
      )}
    </div>
  );
}

export const ARCHIVO_DELETE_COPY = {
  success: "Archivo eliminado",
  errorTitle: "No pudimos eliminar el archivo",
  busy: "Eliminando…",
} as const;

/**
 * CF5-P: «Eliminar» de una fila. Mientras se borra ESTA fila dice «Eliminando…» con `aria-busy`; con otra fila borrando
 * queda deshabilitado (un borrado por vez, como la compuerta de `useSaveAction`). Exportado para el render test.
 */
export function FileDeleteButton({
  name,
  deleting,
  disabled,
  onClick,
}: {
  name: string;
  deleting: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.action}
      // Era un ícono solo, sin nombre accesible (el lector decía «botón»).
      aria-label={deleting ? `${ARCHIVO_DELETE_COPY.busy} ${name}` : `Eliminar ${name}`}
      aria-busy={deleting || undefined}
      disabled={disabled}
      onClick={onClick}
      style={{
        background: "transparent",
        color: "var(--danger-fg)",
        border: "none",
        padding: "5px 8px",
        borderRadius: 8,
        fontSize: 11,
        fontWeight: 600,
        cursor: disabled ? "default" : "pointer",
        opacity: disabled && !deleting ? 0.5 : 1,
      }}
    >
      {deleting ? ARCHIVO_DELETE_COPY.busy : <IconX size={11} />}
    </button>
  );
}

/** Barra de la subida. Sin total (camino stub) es indeterminada: sin `aria-valuenow`, como pide ARIA. */
function UploadProgress({ state }: { state: UploadState }) {
  const known = state.phase === "uploading" && state.total > 0;
  const pct = known ? uploadProgressPercent(state.loaded, state.total) : state.phase === "confirming" ? 100 : 0;
  const label =
    state.phase === "requesting"
      ? "Preparando la subida…"
      : state.phase === "confirming"
        ? "Verificando el archivo…"
        : known
          ? `Subiendo… ${pct}%`
          : "Subiendo…";
  return (
    <div style={{ display: "grid", gap: 4 }}>
      <div
        role="progressbar"
        aria-label="Progreso de la subida"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={known || state.phase === "confirming" ? pct : undefined}
        aria-valuetext={label}
        className={styles.progress}
      >
        <div
          className={`${styles.progressFill} ${known || state.phase === "confirming" ? "" : styles.progressIndeterminate}`}
          style={known || state.phase === "confirming" ? { width: `${pct}%` } : undefined}
        />
      </div>
      <div aria-hidden="true" style={{ fontSize: 11, color: "var(--navy-500)" }}>
        {label}
      </div>
      {/* El lector anuncia la FASE (no cada %: sería un anuncio por evento de progreso). */}
      <span role="status" className="k-sr-only">
        {state.phase === "requesting" ? "Preparando la subida…" : state.phase === "confirming" ? "Verificando el archivo…" : "Subiendo…"}
      </span>
    </div>
  );
}
