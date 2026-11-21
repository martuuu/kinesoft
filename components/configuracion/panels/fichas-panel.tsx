"use client";

/**
 * [FC-3i] Configuración → «Mis fichas» (FC-UI-D3): lo PERSONAL de cada profesional para sus fichas. La ve todo miembro
 * clínico (atiende y tiene `Practitioner`), con o sin «Configuración» delegada:
 *   - Cómo firmás: honorífico (LIC/KLGO/KLGA/DR/DRA, FC-D23) y matrícula (`updateOwnSignatureInfo`). Se imprime el
 *     vigente al crear o enmendar cada ficha.
 *   - Firma escaneada propia (≤512 KB, PNG/JPEG; `uploadOwnSignature`). Nadie carga la firma de otro, ni el Titular.
 *   - Carpeta de respaldo (`BackupSetup` de FC-3g, por `next/dynamic` sin SSR: usa IndexedDB y File System Access).
 *     Mismo `import()` que el menú «⋯» de la HC: webpack lo resuelve al MISMO chunk (sin chunk nuevo).
 *   - Diagnósticos propios del consultorio: lista, renombrar y archivar según FC-D22 (`canManage` lo calcula el
 *     server: quien lo creó o `tenant.sensitive`). Se piden al abrir la pestaña (`listTenantDiagnoses`), no en el SSR:
 *     /configuracion no suma una lectura para todos por algo que se mira poco.
 *
 * El honorífico y la matrícula se editan en línea (dos campos): el dirty sube a `ConfiguracionClient` para que el
 * cambio de pestaña pida confirmación, como en Profesionales. Renombrar va en Drawer con dirty-guard.
 *
 * GA SET-1D1 (§2.2, C-SET10.1): «Mis fichas» se disuelve y cada parte se monta, desde este mismo chunk, en su pestaña
 * por `view` (sin `view`, las cuatro tarjetas como siempre):
 *   - `firma` → «Mi perfil» (`id="firma"`): cómo firmás y la firma escaneada;
 *   - `respaldo` → «Respaldo y exportación» (`id="respaldo"`): la carpeta de respaldo de este dispositivo;
 *   - `diagnosticos` → «Diagnósticos» (`id="propios"`): los diagnósticos propios.
 *
 * GA SET-2P (D-SET-7, C-SET6): la matrícula impresa dejó «Cómo firmás»: vive en «Mi perfil › Matrícula»
 * («Cómo sale en tus fichas y en el turnero», `PrintedLicenseForm` de `mi-perfil-panel.tsx`). En la vista `firma` queda
 * el título y la firma escaneada en una sola tarjeta; el título se guarda con la matrícula GUARDADA (la action escribe
 * los dos juntos) y se re-sincroniza cuando el server devuelve el árbol nuevo. Sin `view` (la vista vieja de «Mis
 * fichas», que ya no monta nadie en la app) el formulario sigue con los dos campos. Cada tarjeta lleva su marcador de
 * hogar único (`data-set-home`) y su alcance (`ScopeTag`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { FICHAS_SETTINGS_COPY as COPY } from "./fichas-settings-copy";
import type { FichaBackupScope } from "@/components/fichas/fichas-ui-types";
import { HONORIFIC_OPTIONS, type Honorific } from "@/lib/directory-constants";
import { PRACTICE_ASSET_COPY } from "@/lib/file-sniff";
import { updateOwnSignatureInfo } from "@/lib/practice-assets";
import { archiveTenantDiagnosis, listTenantDiagnoses, updateTenantDiagnosis } from "@/lib/diagnoses";
import type { TenantDiagnosisRow } from "@/lib/diagnoses-types";
import { PracticeAssetField, type PracticeAssetState } from "./practice-asset-field";
import { applyDiagnosisChange, normalizeLicenseInput, splitTenantDiagnoses } from "./mis-fichas-logic";
import { ErrorBox } from "../controls";
import { ScopeTag } from "../scope-tag";

const BackupSetup = dynamic(() => import("@/components/fichas/backup-setup").then((m) => m.BackupSetup), {
  ssr: false,
  loading: () => null,
});

/**
 * Logo del consultorio para General (`tenant.sensitive`). Vive en este módulo para que General lo baje por
 * `next/dynamic` del MISMO chunk que «Mis fichas» (ver `practice-asset-field.tsx`): sin chunk compartido nuevo.
 */
export function LogoAssetField({ initial, disabled }: { initial: PracticeAssetState; disabled?: boolean }) {
  return (
    // [T4-Z] Sin eyebrow: el título del campo ya dice «Logo del consultorio» (se leía dos veces seguidas).
    <PracticeAssetField
      kind="logo"
      initial={initial}
      label={COPY.logo}
      hint={COPY.logoHint}
      formatHint={PRACTICE_ASSET_COPY.logoFormat}
      disabled={disabled}
    />
  );
}

export type FichasPanelMe = {
  honorific: Honorific | null;
  licenseNumber: string | null;
  signature: PracticeAssetState;
};

export type FichasPanelView = "firma" | "respaldo" | "diagnosticos";

export function FichasPanel({
  view,
  me,
  backupScope,
  readOnly = false,
  onDirtyChange,
}: {
  /** GA SET-1D1: qué parte se monta (sin ella, las cuatro tarjetas de «Mis fichas»). */
  view?: FichasPanelView;
  me: FichasPanelMe;
  backupScope: FichaBackupScope;
  /** Consultorio en modo lectura: se ve todo, no se guarda (las actions lo rechazan igual). */
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const shows = (v: FichasPanelView) => view === undefined || view === v;
  return (
    <div data-fichas-view={view ?? "all"} style={{ display: "grid", gridTemplateColumns: "1fr", gap: 14 }}>
      {shows("firma") && (
        <Card id="firma" style={{ padding: 20, scrollMarginTop: 80, display: "grid", gap: 16 }} data-set-home="firma">
          <div>
            <div style={cardHead}>
              <EyebrowLabel as="h2">{COPY.honorific}</EyebrowLabel>
              <ScopeTag scope="tuyo-aqui" />
            </div>
            <p style={cardIntro}>{COPY.signatureIntro}</p>
            <SignatureInfoForm me={me} readOnly={readOnly} onDirtyChange={onDirtyChange} withLicense={view === undefined} />
          </div>
          <div style={{ borderTop: "1px solid var(--navy-100)", paddingTop: 14 }}>
            <PracticeAssetField
              kind="signature"
              initial={me.signature}
              label={COPY.signature}
              hint={COPY.signatureHint}
              formatHint={PRACTICE_ASSET_COPY.signatureFormat}
              disabled={readOnly}
            />
          </div>
        </Card>
      )}

      {shows("respaldo") && (
        <Card id="respaldo" style={{ padding: 20, scrollMarginTop: 80, display: "grid", gap: 10 }} data-set-home="respaldo">
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <ScopeTag scope="dispositivo" />
          </div>
          <BackupSetup scope={backupScope} variant="panel" />
        </Card>
      )}

      {shows("diagnosticos") && <OwnDiagnosesCard readOnly={readOnly} />}
    </div>
  );
}

const cardHead: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" };
const cardIntro: React.CSSProperties = { fontSize: 13, color: "var(--navy-500)", margin: "6px 0 0", lineHeight: 1.45, maxWidth: 640 };

function SignatureInfoForm({
  me,
  readOnly,
  onDirtyChange,
  withLicense,
}: {
  me: FichasPanelMe;
  readOnly: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * GA SET-2P: false en la vista `firma` (la matrícula impresa se edita en Mi perfil › Matrícula). Sin el campo, se
   * manda la matrícula GUARDADA (la action escribe título y matrícula juntos).
   */
  withLicense: boolean;
}) {
  const [saved, setSaved] = useState({ honorific: me.honorific, licenseNumber: me.licenseNumber });
  const [honorific, setHonorific] = useState<Honorific | "">(me.honorific ?? "");
  const [license, setLicense] = useState(me.licenseNumber ?? "");
  // GA SET-2P · re-render (regla (b)): el árbol nuevo del server (se guardó la matrícula impresa en Mi perfil, otra
  // pestaña) es la base nueva; el borrador se reemplaza solo si no había cambios sin guardar. Sin esto, guardar el
  // título después de cambiar la impresa en Mi perfil la volvía a la de antes.
  const propHonorific = me.honorific;
  const propLicense = me.licenseNumber;
  const touched = useRef(false);
  useEffect(() => {
    setSaved({ honorific: propHonorific, licenseNumber: propLicense });
    if (!touched.current) {
      setHonorific(propHonorific ?? "");
      setLicense(propLicense ?? "");
    }
  }, [propHonorific, propLicense]);
  // CF5-V (§32, §1d): editor en línea que queda abierto → `SaveButton` («Sin cambios» / «Guardando…» / «Guardado ✓»),
  // sin toast; el error de la action, inline. Re-render (regla (d)): lo guardado se copia a `saved`, que es contra lo
  // que se mide el dirty (la action no devuelve la fila; lo que mandamos es lo que quedó, ya normalizado).
  const save = useSaveAction({ errorTo: "inline" });
  const dirty =
    (honorific || null) !== saved.honorific || (withLicense && normalizeLicenseInput(license) !== saved.licenseNumber);
  touched.current = dirty;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // Al desmontar (cambio de pestaña confirmado) no queda un dirty colgado en el padre.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const submit = async () => {
    // Enter envía igual con el botón en `aria-disabled` (§1b): la guardia va acá.
    if (!dirty || save.busy || readOnly) return;
    const next = {
      honorific: (honorific || null) as Honorific | null,
      licenseNumber: withLicense ? normalizeLicenseInput(license) : saved.licenseNumber,
    };
    const out = await save.run(() => updateOwnSignatureInfo(next), { key: "info" });
    if (out.kind !== "ok") return;
    setSaved(next);
    setLicense(next.licenseNumber ?? "");
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      style={{ display: "grid", gap: 12, marginTop: 12 }}
    >
      <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        <FormField
          as="select"
          label={COPY.honorificLabel}
          name="honorific"
          value={honorific}
          onChange={(v) => {
            setHonorific(v as Honorific | "");
            save.markEdited("info");
          }}
          options={[{ value: "", label: COPY.honorificNone }, ...HONORIFIC_OPTIONS.map((o) => ({ value: o.value, label: o.label }))]}
          disabled={readOnly}
        />
        {withLicense && (
          <FormField
            label={COPY.license}
            name="licenseNumber"
            value={license}
            onChange={(v) => {
              setLicense(v);
              save.markEdited("info");
            }}
            hint={COPY.licenseHint}
            disabled={readOnly}
            autoComplete="off"
          />
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        {save.error && (
          <span role="alert" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--danger-fg)" }}>
            {save.error}
          </span>
        )}
        <SaveButton
          type="submit"
          variant="primary"
          size="sm"
          dirty={dirty && !readOnly}
          busy={save.isBusy("info")}
          justSaved={save.justSaved("info")}
          label={COPY.saveInfo}
        />
      </div>
    </form>
  );
}

type ListState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; rows: TenantDiagnosisRow[] };

function OwnDiagnosesCard({ readOnly }: { readOnly: boolean }) {
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [editing, setEditing] = useState<TenantDiagnosisRow | null>(null);
  // CF5-V (§1d): archivar = toast; el error también va a toast (la lista no tiene dónde pintarlo junto a la fila).
  const save = useSaveAction();
  const confirm = useConfirm();

  // GA SET-2PA (carga, C-SET10.5): «Reintentar» deja el error a la vista con el botón en «Reintentando…» (antes la
  // tarjeta saltaba a «Cargando diagnósticos…» y el botón desaparecía bajo el dedo).
  const [retrying, setRetrying] = useState(false);
  const load = useCallback((quiet = false) => {
    if (quiet) setRetrying(true);
    else setList({ status: "loading" });
    return listTenantDiagnoses()
      .then((rows) => setList({ status: "ready", rows }))
      .catch(() => setList({ status: "error" }))
      .finally(() => setRetrying(false));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const { live, archived } = useMemo(() => splitTenantDiagnoses(list.status === "ready" ? list.rows : []), [list]);

  const archive = async (row: TenantDiagnosisRow) => {
    const ok = await confirm({
      title: COPY.archiveTitle(row.title),
      message: COPY.archiveMessage,
      confirmLabel: COPY.archive,
      cancelLabel: COPY.cancel,
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(() => archiveTenantDiagnosis({ id: row.id }), {
      key: `archive:${row.id}`,
      success: COPY.archivedDone,
    });
    // Re-render (regla (d)): parche local de la lista (se pidió al abrir la pestaña, no viene por props).
    if (out.kind === "ok") {
      setList((l) => (l.status === "ready" ? { status: "ready", rows: applyDiagnosisChange(l.rows, { kind: "archived", id: row.id }) } : l));
    }
  };

  return (
    <Card id="propios" style={{ padding: 20, scrollMarginTop: 80 }} data-set-home="diagnosticos.propios">
      <div style={cardHead}>
        <EyebrowLabel as="h2">{COPY.ownDiagnoses}</EyebrowLabel>
        <ScopeTag scope="consultorio" />
      </div>
      <p style={{ fontSize: 13, color: "var(--navy-500)", margin: "6px 0 12px", lineHeight: 1.45, maxWidth: 640 }}>
        {COPY.ownDiagnosesHint}
      </p>
      {list.status === "loading" && (
        <div aria-busy="true" style={{ fontSize: 13, color: "var(--navy-500)" }}>
          {COPY.ownDiagnosesLoading}
        </div>
      )}
      {list.status === "error" && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <ErrorBox>{COPY.ownDiagnosesFailed}</ErrorBox>
          <Button type="button" variant="ghost" size="sm" onClick={() => void load(true)} busy={retrying} busyText="Reintentando…">
            Reintentar
          </Button>
        </div>
      )}
      {list.status === "ready" && live.length === 0 && archived.length === 0 && (
        <div style={{ fontSize: 13, color: "var(--navy-500)" }}>{COPY.ownDiagnosesEmpty}</div>
      )}
      {live.length > 0 && (
        <ul data-own-diagnoses style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {live.map((row) => (
            <DiagnosisRowItem
              key={row.id}
              row={row}
              busy={save.isBusy(`archive:${row.id}`)}
              locked={save.busy}
              readOnly={readOnly}
              onOpenRename={() => setEditing(row)}
              onArchive={() => void archive(row)}
            />
          ))}
        </ul>
      )}
      {archived.length > 0 && (
        <details style={{ marginTop: 12 }}>
          {/* [T4-Z] 44 px de alto (target táctil): 12 + 20 + 12. */}
          <summary style={{ fontSize: 13, lineHeight: "20px", padding: "12px 0", color: "var(--navy-700)", cursor: "pointer", minHeight: 44 }}>
            {COPY.archivedCount(archived.length)}
          </summary>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 6 }}>
            {archived.map((row) => (
              <DiagnosisRowItem key={row.id} row={row} busy={false} readOnly />
            ))}
          </ul>
        </details>
      )}
      {editing && (
        <RenameDiagnosisDrawer
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={(row) => {
            setEditing(null);
            setList((l) => (l.status === "ready" ? { status: "ready", rows: applyDiagnosisChange(l.rows, { kind: "renamed", row }) } : l));
          }}
        />
      )}
    </Card>
  );
}

/** Exportado para el test: los botones dependen solo de `canManage` (FC-D22, del server) y del modo lectura. */
export function DiagnosisRowItem({
  row,
  busy,
  locked = false,
  readOnly,
  onOpenRename,
  onArchive,
}: {
  row: TenantDiagnosisRow;
  /** Archivando ESTA fila: su «Archivar» dice «Archivando…» (CF5-V). */
  busy: boolean;
  /** Hay otra escritura en vuelo en la lista: los botones se deshabilitan sin cambiar de texto. */
  locked?: boolean;
  readOnly: boolean;
  /** Abre el Drawer de renombrar (no escribe: el Drawer tiene su propio botón con `busy`). */
  onOpenRename?: () => void;
  onArchive?: () => void;
}) {
  const manage = row.canManage && !row.archived && !readOnly;
  return (
    <li
      data-diagnosis-row={row.id}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        flexWrap: "wrap",
        padding: "8px 12px",
        borderRadius: 10,
        border: "1px solid var(--navy-100)",
      }}
    >
      <div style={{ flex: "1 1 220px", minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)", overflowWrap: "anywhere" }}>
          {row.code && (
            <span className="k-mono" style={{ fontSize: 12, color: "var(--navy-500)", marginRight: 6 }}>
              {row.code}
            </span>
          )}
          {row.title}
        </div>
        {(row.createdByMe || row.archived) && (
          <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
            {row.createdByMe && <Tag tone="sky">{COPY.createdByMe}</Tag>}
            {row.archived && <Tag tone="soft">{COPY.archived}</Tag>}
          </div>
        )}
      </div>
      {manage && (
        <div style={{ display: "flex", gap: 8 }}>
          {/* [T4-Z] El nombre del diagnóstico en el `aria-label`: en la lista hay un «Renombrar»/«Archivar» por fila. */}
          <Button type="button" variant="ghost" size="sm" onClick={onOpenRename} disabled={busy || locked} aria-label={`${COPY.rename} «${row.title}»`}>
            {COPY.rename}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onArchive}
            disabled={locked}
            busy={busy}
            busyText={COPY.archiving}
            aria-label={`${COPY.archive} «${row.title}»`}
          >
            {COPY.archive}
          </Button>
        </div>
      )}
    </li>
  );
}

function RenameDiagnosisDrawer({
  row,
  onClose,
  onSaved,
}: {
  row: TenantDiagnosisRow;
  onClose: () => void;
  onSaved: (row: TenantDiagnosisRow) => void;
}) {
  const [title, setTitle] = useState(row.title);
  const [code, setCode] = useState(row.code ?? "");
  // CF5-V (§1d): Drawer que se cierra al guardar → toast; el error queda inline en el Drawer.
  const save = useSaveAction({ errorTo: "inline" });
  const confirm = useConfirm();
  const dirty = title.trim() !== row.title.trim() || code.trim() !== (row.code ?? "").trim();
  // «Cancelar» pasa por el mismo aviso que Esc, el fondo y la X (el Drawer solo guarda esos tres).
  const cancel = async () => {
    if (dirty && !(await confirm({ title: COPY.discardTitle, message: COPY.dirty, confirmLabel: COPY.discard, cancelLabel: COPY.keepEditing, tone: "danger" }))) return;
    onClose();
  };

  const submit = async () => {
    if (!dirty || save.busy) return;
    const out = await save.run(
      () =>
        updateTenantDiagnosis({
          id: row.id,
          title: title.trim(),
          code: code.trim() || null,
          expectedUpdatedAt: row.updatedAt,
        }),
      { key: "rename", success: COPY.renamedDone }
    );
    // Re-render (regla (d)): la fila que devuelve el server (con su `updatedAt` nuevo) reemplaza a la de la lista.
    if (out.kind === "ok") onSaved(out.data.row);
  };

  return (
    <Drawer open onClose={onClose} title={COPY.renameTitle} dirty={dirty && !save.busy} dirtyMessage={COPY.dirty}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        style={{ display: "grid", gap: 12 }}
      >
        <FormField label={COPY.diagnosisTitle} name="title" value={title} onChange={setTitle} required autoFocus />
        <FormField label={COPY.diagnosisCode} name="code" value={code} onChange={setCode} autoComplete="off" />
        {/* `ErrorBox` ya trae `role="alert"`. */}
        {save.error && <ErrorBox>{save.error}</ErrorBox>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button type="button" variant="ghost" size="sm" onClick={() => void cancel()} disabled={save.busy}>
            {COPY.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!dirty}
            busy={save.isBusy("rename")}
            busyText={COPY.saving}
          >
            {COPY.saveRename}
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
