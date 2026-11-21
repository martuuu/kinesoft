"use client";

import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tag } from "@/components/ui/tag";
import { Modal } from "@/components/ui/modal";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { MoneyInput } from "@/components/ui/money-input";
import { formatARS } from "@/lib/format";
import type { InsurerRow } from "@/lib/insurers-types";
import type { PayerOption } from "@/lib/catalog-schemas";
import {
  createInsurer,
  updateInsurer,
  archiveInsurer,
  addInsurerFromCatalog,
  linkInsurerToPayer,
} from "@/lib/insurers";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone } from "@/lib/archive-types";
import { listInsurerPayerSuggestions } from "@/lib/catalog";
import { ErrorBox } from "../controls";
import styles from "../configuracion.module.css";
import { PayerPickerModal } from "../catalog/payer-picker";
import { PayerPlansInfo } from "../catalog/payer-plans-info";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { ARCHIVE_BUSY_TEXT, CATALOG_SAVE_COPY, archiveConfirm, archivedToast, undoRefOf } from "./catalog-save-copy";

// [PF1.1-config · C-PF4] Sin `router.refresh()` después de las actions de este archivo: todas revalidan `/configuracion`
// y la respuesta de la action ya trae el árbol nuevo (un refresh era un segundo render entero, PF-0d).

/**
 * EV1-C2: en Kinesiología la unidad es la sesión; en Clínica general, el turno. CF4 (PRO, decisión de Martin del
 * 09-nov): quien cobra es «el profesional» en las dos (antes «al kine» en Kinesiología, que no le cabe al osteópata).
 */
function usePayeeCopy() {
  const isKine = useTenantModules().vertical === "KINESIOLOGY";
  return { payee: "al profesional", unit: isKine ? "por sesión" : "por turno" };
}

export function InsurersPanel({ insurers }: { insurers: InsurerRow[] }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<InsurerRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [pickingFromCatalog, setPickingFromCatalog] = useState(false);
  // CF5-G: vincular y agregar del catálogo pasan por `useSaveAction` (un throw ya no tira la pantalla; los toasts de
  // siempre ahora los arma el hook). Una sola compuerta: mientras una corre, la otra no arranca.
  const save = useSaveAction();
  const busy = save.busy;
  // BC4 W3 (ARC-U-CONF, D-ARC-22 / C-ARC5): [Deshacer] del toast de archivar y [Restaurar] de una homónima archivada.
  // Corren acá (el modal ya se cerró o se va a cerrar); `restoreArchived` revalida `/configuracion` y la fila vuelve por
  // props. Choque con una viva homónima → el copy de C-ARC5 en el toast (nunca un 500).
  const undo = useSaveAction();
  const undoArchive = (done: ArchiveDone) =>
    void undo.run(() => restoreArchived(undoRefOf(done)), { key: "undo", success: ARCHIVE_COPY.restored });
  const restoreArchivedInsurer = (id: string) =>
    undo.run(() => restoreArchived({ kind: "insurer", id }), { key: "restore", success: ARCHIVE_COPY.restored });
  // Alta desde el catálogo: al volver el refresh con la OS nueva, se abre su
  // editor para cargar copago y monto fijo (nacen en 0).
  const [openAfterRefresh, setOpenAfterRefresh] = useState<string | null>(null);
  const payeeCopy = usePayeeCopy();
  // Sugerencias "Vincular a <Payer>" por matchKey para las OS sin vincular.
  // Nunca se vinculan solas (sin auto-link): el usuario confirma por fila.
  const [suggestions, setSuggestions] = useState<Record<string, PayerOption>>({});

  useEffect(() => {
    if (!openAfterRefresh) return;
    const row = insurers.find((i) => i.id === openAfterRefresh);
    if (row) {
      setEditing(row);
      setOpenAfterRefresh(null);
    }
  }, [insurers, openAfterRefresh]);

  useEffect(() => {
    let alive = true;
    listInsurerPayerSuggestions()
      .then((s) => alive && setSuggestions(s))
      .catch(() => alive && setSuggestions({}));
    return () => {
      alive = false;
    };
  }, [insurers]);

  const linkedPayerIds = useMemo(
    () => new Set(insurers.map((i) => i.payerId).filter((x): x is string => !!x)),
    [insurers]
  );

  const link = (insurer: Pick<InsurerRow, "id" | "name">, payer: PayerOption) =>
    save.run(() => linkInsurerToPayer(insurer.id, payer.id), {
      // GA SET-2L (A4): clave por fila, así el spinner sale solo en el «Vincular a …» que se tocó.
      key: `link:${insurer.id}`,
      errorTitle: "No pudimos vincular",
      success: `«${insurer.name}» quedó vinculada a ${payer.name}`,
    });

  const addFromCatalog = async (payer: PayerOption) => {
    // BC4 (C-ARC5): con el nombre de una ARCHIVADA el server rechaza con «Ya existe en Archivados: restaurala.» y su id en
    // `fieldErrors.archivedInsurerId`: el error se arma acá (`errorTo: "none"`) para sumarle [Restaurar] al toast.
    const out = await save.run(() => addInsurerFromCatalog(payer.id), {
      key: "catalog",
      errorTo: "none",
      success: (d) =>
        d.status === "created" ? { title: `Agregaste ${payer.name}`, description: "Cargá el copago y el monto fijo." } : null,
    });
    if (out.kind === "rejected" || out.kind === "thrown") {
      const archivedId = out.kind === "rejected" ? out.fieldErrors?.archivedInsurerId?.[0] : undefined;
      if (archivedId) {
        toast.error(out.error, {
          action: { label: ARCHIVE_COPY.restoreAction, onClick: () => void restoreArchivedInsurer(archivedId) },
        });
      } else {
        toast.error("No pudimos agregarla", { description: out.error });
      }
      return;
    }
    if (out.kind !== "ok") return;
    const r = out;
    setPickingFromCatalog(false);
    if (r.data.status === "created") {
      setOpenAfterRefresh(r.data.insurerId);
      return;
    }
    // Ya hay una OS con ese nombre (único por consultorio): no se duplica.
    if (r.data.linkedPayerId === payer.id) {
      toast.info(`«${payer.name}» ya está cargada y vinculada al catálogo.`);
      return;
    }
    // El confirm y el vínculo van DESPUÉS de que `run` resolvió: un `run` adentro de otro vuelve `skipped`.
    const ok = await confirm({
      title: `Ya tenés «${payer.name}» cargada`,
      message: r.data.linkedPayerId
        ? "Está vinculada a otra prestadora del catálogo. ¿Querés vincularla a esta? El copago y el monto fijo no cambian."
        : "¿Querés vincularla a la prestadora del catálogo? El copago y el monto fijo no cambian.",
      confirmLabel: "Vincular",
    });
    if (ok) await link({ id: r.data.insurerId, name: payer.name }, payer);
  };

  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <header
        style={{
          padding: "16px 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          borderBottom: "1px solid rgba(15,30,51,0.06)",
        }}
      >
        <div style={{ flex: "1 1 280px", minWidth: 0 }}>
          <EyebrowLabel>Obras sociales y prepagas</EyebrowLabel>
          <div style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 4 }}>
            {`Cada paciente puede tener una cobertura. El copago lo paga el paciente; el monto fijo es lo que le abona la prestadora ${payeeCopy.payee} ${payeeCopy.unit}.`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="ghost" onClick={() => setPickingFromCatalog(true)}>
            Agregar del catálogo
          </Button>
          <Button variant="primary" onClick={() => setCreating(true)}>
            <IconPlus size={14} /> Nueva obra social
          </Button>
        </div>
      </header>
      {insurers.length === 0 ? (
        <div style={{ padding: 28, textAlign: "center", color: "var(--navy-500)" }}>
          No hay obras sociales cargadas.
        </div>
      ) : (
        // C4: a 390 la grilla de 5 columnas desbordaba la página; scrolleaba dentro de la card. MB-1e: < 768 cada fila
        // es una card (`.insurerRow`, configuracion.module.css) y el scroll queda solo para 768-~900 con barra lateral.
        // La grilla va en la clase y no inline: un `style` le ganaría al @media.
        <div className={styles.tableScroll}>
        <ul className={styles.insurerList}>
          {insurers.map((i) => {
            const suggestion = !i.payerId && !i.isParticular ? suggestions[i.id] : undefined;
            return (
              <li
                key={i.id}
                onClick={() => setEditing(i)}
                className={styles.insurerRow}
                style={{ opacity: i.active ? 1 : 0.55 }}
              >
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {/* La fila entera abre la edición con el mouse; el nombre es el botón para el teclado (antes la
                        fila era un <li onClick> sin foco posible). */}
                    <button
                      type="button"
                      className={styles.rowLink}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(i);
                      }}
                    >
                      {i.name}
                    </button>
                    {i.isParticular && <Tag tone="soft">Por defecto</Tag>}
                    {i.payerName && (
                      <span title="Vinculada al catálogo de prestadoras">
                        <Tag tone="sky">Catálogo{i.payerName !== i.name ? `: ${i.payerName}` : ""}</Tag>
                      </span>
                    )}
                  </div>
                  {i.isParticular ? (
                    <div style={{ fontSize: 12, color: "var(--navy-500)" }}>
                      Pacientes sin obra social. Ajustá el copago = precio particular.
                    </div>
                  ) : (
                    i.notes && <div style={{ fontSize: 12, color: "var(--navy-500)" }}>{i.notes}</div>
                  )}
                  {suggestion && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-busy={save.isBusy(`link:${i.id}`) || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void link(i, suggestion);
                      }}
                      style={{
                        marginTop: 4,
                        background: "transparent",
                        border: "none",
                        color: "var(--sky-700)",
                        cursor: busy ? "wait" : "pointer",
                        fontSize: 12,
                        fontWeight: 700,
                        padding: 0,
                      }}
                    >
                      Vincular a {suggestion.name}
                    </button>
                  )}
                </div>
                <Money label="Copago" amount={i.copagoCents} />
                <Money label="Monto fijo" amount={i.fixedFeeCents} />
                <div className={styles.insurerCount}>{i.patientsCount} pac.</div>
                <div className={styles.insurerStatus}>
                  {i.active ? <Tag tone="lime">Activa</Tag> : <Tag tone="soft">Inactiva</Tag>}
                </div>
              </li>
            );
          })}
        </ul>
        </div>
      )}
      {pickingFromCatalog && (
        <PayerPickerModal
          title="Agregar del catálogo"
          description="Elegí la prestadora: la agregamos con su nombre y después cargás el copago y el monto fijo."
          linkedPayerIds={linkedPayerIds}
          busy={busy}
          onPick={(p) => void addFromCatalog(p)}
          onClose={() => setPickingFromCatalog(false)}
        />
      )}
      {creating && <InsurerModal onClose={() => setCreating(false)} onRestoreArchived={restoreArchivedInsurer} />}
      {editing && (
        <InsurerModal
          insurer={editing}
          suggestion={suggestions[editing.id]}
          onClose={() => setEditing(null)}
          onUndoArchive={undoArchive}
          onRestoreArchived={restoreArchivedInsurer}
        />
      )}
    </Card>
  );
}

function Money({ label, amount }: { label: string; amount: number }) {
  return (
    <div className={styles.money}>
      <div style={{ fontSize: 10, color: "var(--navy-300)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </div>
      <div className="k-mono" style={{ fontSize: 13, fontWeight: 700 }}>
        {amount > 0 ? formatARS(amount) : "—"}
      </div>
    </div>
  );
}

function InsurerModal({
  insurer,
  suggestion,
  onClose,
  onUndoArchive,
  onRestoreArchived,
}: {
  insurer?: InsurerRow;
  suggestion?: PayerOption;
  onClose: () => void;
  /** BC4: [Deshacer] del toast de archivar (lo corre el panel, que sigue montado). */
  onUndoArchive?: (done: ArchiveDone) => void;
  /** BC4 (C-ARC5): [Restaurar] de la homónima archivada que rechazó el alta (el renombre no la busca: ARC-E2E-H2, queda bloqueada en Archivados con el copy de C-ARC5). */
  onRestoreArchived?: (id: string) => Promise<{ kind: string }>;
}) {
  // CF5-G: alta, edición y archivo con `useSaveAction`: botón con «Guardando…»/«Archivando…» al instante, error inline
  // (el Modal queda abierto con lo cargado) y toast al cerrar (§1d). La lista se actualiza por la revalidación.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  // Error local (montos inválidos, antes de llamar al server) o el del guardado.
  const [localError, setError] = useState<string | null>(null);
  const error = localError ?? save.error;
  const [active, setActive] = useState(insurer?.active ?? true);
  const payeeCopy = usePayeeCopy();
  // Montos controlados en centavos (MoneyInput, A2b-S-cfg). Antes eran
  // `type=number step=50` + `parseARS`, con el error ×100 del punto decimal.
  const [copagoCents, setCopagoCents] = useState<number | null>(insurer?.copagoCents ?? 0);
  const [fixedFeeCents, setFixedFeeCents] = useState<number | null>(insurer?.fixedFeeCents ?? 0);
  const [invalid, setInvalid] = useState({ copago: false, fixedFee: false });
  const copagoChanged = !!insurer && (copagoCents ?? 0) !== insurer.copagoCents;

  const submit = (formData: FormData) => {
    // Enter envía igual con el botón ocupado: la guardia va acá (diseño §1b).
    if (save.busy) return;
    setError(null);
    if (invalid.copago || invalid.fixedFee) {
      setError("Revisá los montos: hay uno que no es válido.");
      return;
    }
    const payload = {
      name: String(formData.get("name") ?? ""),
      copagoCents: copagoCents ?? 0,
      fixedFeeCents: fixedFeeCents ?? 0,
      active,
      notes: String(formData.get("notes") ?? ""),
    };
    void save
      .run<unknown>(() => (insurer ? updateInsurer(insurer.id, payload) : createInsurer(payload)), {
        success: insurer ? CATALOG_SAVE_COPY.insurerSaved : CATALOG_SAVE_COPY.insurerCreated,
      })
      .then((out) => {
        if (out.kind === "ok") onClose();
      });
  };

  const confirm = useConfirm();
  /**
   * BC4 (D-ARC-8, ARC-U-CONF): «Eliminar» → «Archivar». Archivar = `archivedAt` + inactiva en el mismo UPDATE; los
   * pacientes que la tienen la conservan (sus coberturas siguen apuntándole) y deja de aparecer en el selector. Antes,
   * sin pacientes se borraba en duro. «Particular» no tiene el botón (y el server la rechaza igual).
   */
  const onArchive = async () => {
    if (!insurer || save.busy) return;
    const ok = await confirm(
      archiveConfirm(
        `¿Archivar «${insurer.name}»?`,
        insurer.patientsCount > 0 ? "Los pacientes que la tienen la conservan; deja de aparecer en el selector de cobertura." : null
      )
    );
    if (!ok) return;
    setError(null);
    const out = await save.run(() => archiveInsurer(insurer.id), {
      key: "archive",
      success: (done) => (onUndoArchive ? archivedToast(() => onUndoArchive(done)) : ARCHIVE_COPY.archivedToast),
    });
    if (out.kind === "ok") onClose();
  };
  // C-ARC5: el alta chocó con una ARCHIVADA homónima: [Restaurar] al lado del error.
  const archivedTwinId = save.fieldErrors?.archivedInsurerId?.[0] ?? null;
  // GA SET-2L (A4): [Restaurar] corre la action del panel (`onRestoreArchived`), no la de este `save`: su propio «en
  // vuelo» para el spinner y para no restaurar dos veces.
  const [restoring, setRestoring] = useState(false);
  const restoreTwin = async () => {
    if (!archivedTwinId || !onRestoreArchived || restoring) return;
    setRestoring(true);
    try {
      const out = await onRestoreArchived(archivedTwinId);
      if (out.kind === "ok") onClose();
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      title={insurer ? "Editar obra social" : "Nueva obra social"}
      width={520}
    >
      <form action={submit} style={{ display: "grid", gap: 12 }}>
        <FormField label="Nombre" name="name" required defaultValue={insurer?.name ?? ""} placeholder="OSDE, Swiss Medical…" />
        <div className={styles.twoCol}>
          <MoneyInput
            label="Copago (paciente, ARS)"
            value={copagoCents}
            onChange={setCopagoCents}
            onInvalidChange={(v) => setInvalid((p) => ({ ...p, copago: v }))}
            hint={
              copagoChanged
                ? "Afecta los turnos no cobrados sin copago propio."
                : `Lo que paga el paciente ${payeeCopy.unit}`
            }
          />
          <MoneyInput
            label="Monto fijo (prestadora, ARS)"
            value={fixedFeeCents}
            onChange={setFixedFeeCents}
            onInvalidChange={(v) => setInvalid((p) => ({ ...p, fixedFee: v }))}
            hint={`Lo que abona la prestadora ${payeeCopy.payee}`}
          />
        </div>
        {insurer && !insurer.isParticular && (
          <CatalogLinkSection insurer={insurer} suggestion={suggestion} onLinked={onClose} />
        )}
        <FormField as="textarea" label="Notas internas" name="notes" defaultValue={insurer?.notes ?? ""} />

        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
          Activa (aparece en el selector de cobertura)
        </label>

        {error && <ErrorBox>{error}</ErrorBox>}
        {archivedTwinId && onRestoreArchived && !localError && (
          <div>
            <Button type="button" variant="ghost" onClick={() => void restoreTwin()} disabled={pending || restoring} busy={restoring}>
              {ARCHIVE_COPY.restoreAction}
            </Button>
          </div>
        )}

        <div
          style={{
            display: "flex",
            justifyContent: insurer && !insurer.isParticular ? "space-between" : "flex-end",
            alignItems: "center",
            marginTop: 6,
          }}
        >
          {insurer && !insurer.isParticular && (
            <button
              type="button"
              onClick={() => void onArchive()}
              disabled={pending}
              aria-busy={save.isBusy("archive") || undefined}
              style={{
                background: "transparent",
                border: "none",
                // BC4 ZB-11: neutro (archivar se restaura; el confirm ya es neutro). Rojo solo lo que cancela turnos.
                color: "var(--navy-700)",
                cursor: "pointer",
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              {save.isBusy("archive") ? ARCHIVE_BUSY_TEXT : ARCHIVE_COPY.archiveAction}
            </button>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <Button type="button" variant="ghost" onClick={onClose} disabled={pending}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" busy={save.isBusy()} busyText="Guardando…" disabled={pending}>
              Guardar
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Vínculo de la OS con el catálogo global (B1.4): vincular / cambiar /
 * desvincular, más los planes de la prestadora como información. Acción
 * propia (no viaja con el submit del form): no toca nombre ni montos.
 */
function CatalogLinkSection({
  insurer,
  suggestion,
  onLinked,
}: {
  insurer: InsurerRow;
  suggestion?: PayerOption;
  onLinked: () => void;
}) {
  const confirm = useConfirm();
  const [picking, setPicking] = useState(false);
  // CF5-G: el vínculo con el catálogo es una action propia (no viaja con el submit): su propio `useSaveAction`.
  const save = useSaveAction();
  const pending = save.busy;

  const setPayer = async (payer: PayerOption | null) => {
    const out = await save.run(() => linkInsurerToPayer(insurer.id, payer?.id ?? null), {
      // GA SET-2L (A4): «Vincular a …» y «Desvincular» con su clave, para que el spinner salga en el que se tocó.
      key: payer ? "link" : "unlink",
      errorTitle: payer ? "No pudimos vincular" : "No pudimos desvincular",
      success: payer ? `Vinculada a ${payer.name}` : "Desvinculada del catálogo",
    });
    if (out.kind !== "ok") return;
    setPicking(false);
    onLinked();
  };

  const unlink = async () => {
    const ok = await confirm({
      title: "¿Desvincular del catálogo?",
      message: "La obra social, sus pacientes, el copago y el monto fijo quedan igual.",
      confirmLabel: "Desvincular",
    });
    if (ok) await setPayer(null);
  };

  const linkStyle = {
    background: "transparent",
    border: "none",
    color: "var(--sky-700)",
    cursor: pending ? "wait" : "pointer",
    fontSize: 12.5,
    fontWeight: 700,
    padding: 0,
  } as const;

  return (
    <div
      style={{
        display: "grid",
        gap: 8,
        padding: "10px 12px",
        borderRadius: 12,
        border: "1px solid rgba(15,30,51,0.08)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}>
        <span style={{ fontWeight: 600, color: "var(--navy-500)" }}>Prestadora del catálogo:</span>
        {insurer.payerId ? (
          <>
            <Tag tone="sky">{insurer.payerName}</Tag>
            <button type="button" disabled={pending} onClick={() => setPicking(true)} style={linkStyle}>
              Cambiar
            </button>
            <button
              type="button"
              disabled={pending}
              aria-busy={save.isBusy("unlink") || undefined}
              onClick={() => void unlink()}
              style={{ ...linkStyle, color: "var(--danger-fg)" }}
            >
              Desvincular
            </button>
          </>
        ) : (
          <>
            <span style={{ color: "var(--navy-300)" }}>sin vincular</span>
            {suggestion && (
              <button
                type="button"
                disabled={pending}
                aria-busy={save.isBusy("link") || undefined}
                onClick={() => void setPayer(suggestion)}
                style={linkStyle}
              >
                Vincular a {suggestion.name}
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => setPicking(true)} style={linkStyle}>
              {suggestion ? "Elegir otra" : "Vincular"}
            </button>
          </>
        )}
      </div>
      {insurer.payerId && <PayerPlansInfo payerId={insurer.payerId} />}
      {picking && (
        <PayerPickerModal
          title={`Vincular «${insurer.name}» al catálogo`}
          busy={pending}
          onPick={(p) => void setPayer(p)}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
