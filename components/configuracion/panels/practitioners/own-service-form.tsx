"use client";

/**
 * «Nuevo servicio» / «Editar servicio» PROPIO del profesional, desde «Mi agenda» (CF3 §30, D-CF3-6, sesión AU-U1).
 *
 * Por qué un formulario aparte y no el drawer de Servicios (`services-panel.tsx`): ese drawer es el del catálogo del
 * consultorio (profesional asignado, práctica del catálogo, disciplina, descripción) y vive en el chunk de la pestaña
 * Servicios. Acá el dueño lo pone el server (`createService` sin `practitionerId` = el profesional del Actor) y el
 * profesional ve solo lo que entiende: nombre, duración (grilla de 15), color, precio y cuántos pacientes por horario.
 *
 * Archivar (BC4, §A-7; antes «Borrar», que borraba de verdad o rechazaba si tenía turnos o planes): `archiveService`
 * por la vía «self» archiva aunque esté en uso. Antes del confirm se cuentan los turnos futuros vivos
 * (`getServiceArchiveImpact`) y el confirm los avisa; los turnos y planes que ya lo usan lo siguen mostrando. Toast
 * «Movido a Archivados.» con [Deshacer]: lo corre el `save` de este drawer aunque ya se haya cerrado (la action y el
 * toast no dependen de que siga montado; el error va al toast) y después avisa al editor (`restored`) para que recargue.
 *
 * CF3b · sesión SV (decisión de Martin del 05-nov): el alta suma el checkbox «Para todo el consultorio»
 * (`ForClinicCheckbox`), desmarcado por defecto. Marcado, el server lo deja sin dueño (del consultorio) y, por la
 * vía propia, a los colegas habilitados pero privados en el turnero; después lo edita solo quien tiene
 * «Configuración» (por eso este formulario nunca lo vuelve a abrir: la fila dice «Del consultorio»). Con el tope de
 * propios lleno, el checkbox queda marcado y fijo (el tope cuenta solo los propios). Se manda SIEMPRE el booleano
 * explícito: con `false`, el Titular que crea desde «Mi agenda» se lleva un servicio suyo (antes, sin el campo,
 * «Configuración» lo dejaba compartido aunque el copy dijera «Queda como tuyo»).
 *
 * CF4 · sesión LU (hallazgo M2): al abrir para editar se fija la versión del servicio (`row.serviceUpdatedAt`) y viaja
 * como `expectedUpdatedAt` en «Guardar» y «Archivar». Si otro lo cambió en el medio, el server rechaza: el error queda
 * en el drawer (abierto, con lo tipeado y su dirty-guard), se refresca la página y el editor recarga la lista
 * (`onStale`). La versión fijada NO se actualiza con esa recarga: el próximo guardado desde este drawer sigue
 * rebotando hasta cerrarlo y volver a abrirlo, que es lo que dice el copy («Cerrá y volvé a abrirlo»).
 */
import { useState } from "react";
import { useSaveAction } from "@/hooks/use-save-action";
import { useRouter } from "next/navigation";
import { Drawer, DRAWER_FOOTER_ATTR } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { MoneyInput } from "@/components/ui/money-input";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { archiveService, createService, getServiceArchiveImpact, updateService } from "@/lib/services";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone } from "@/lib/archive-types";
import {
  ARCHIVE_BUSY_TEXT,
  IMPACT_BUSY_TEXT,
  archiveConfirm,
  archivedToast,
  isServiceStaleMessage,
  serviceFutureBookingsLine,
  undoRefOf,
} from "../catalog-save-copy";
import { SERVICES_COPY } from "@/lib/services-types";
import { SERVICE_COLORS } from "@/lib/service-colors";
import { durationOptionsWith } from "@/lib/service-durations";
import { PS_MAX_CONCURRENT_MAX, type PractitionerServiceRow } from "@/lib/practitioner-config-schemas";
import {
  isOwnServiceDirty,
  ownServiceDraftFrom,
  ownServiceToPayload,
  OWN_SERVICE_NAME_MAX,
  type OwnServiceDraft,
  type OwnServiceErrors,
  type OwnServicePayload,
} from "@/lib/practitioner-editors-state";
import { ErrorBox } from "../../controls";

export type OwnServiceSaved =
  | { kind: "created"; serviceId: string; forClinic: boolean }
  | { kind: "updated"; serviceId: string; draft: OwnServiceDraft; payload: OwnServicePayload }
  /** BC4: archivado (el nombre quedó por el editor, que lo saca de la lista). */
  | { kind: "deleted"; serviceId: string }
  /** BC4: [Deshacer] del archivo; el editor recarga su lista. */
  | { kind: "restored"; serviceId: string };

/**
 * Campos del formulario, sin el Drawer (se testean con `renderToStaticMarkup`: el Drawer no pinta nada antes de
 * hidratar). Controlados: el estado vive en `OwnServiceDrawer`.
 */
export function OwnServiceFields({
  draft,
  original,
  errors,
  disabled,
  onChange,
  onPriceInvalid,
  forClinic = false,
}: {
  draft: OwnServiceDraft;
  /** Al editar: el valor guardado (para mostrar una duración vieja fuera de grilla como «(actual)»). */
  original?: OwnServiceDraft;
  errors: OwnServiceErrors;
  disabled?: boolean;
  onChange: (change: Partial<OwnServiceDraft>) => void;
  onPriceInvalid?: (invalid: boolean) => void;
  /** Alta marcada «Para todo el consultorio»: el precio es el del consultorio (el hint lo dice). */
  forClinic?: boolean;
}) {
  const oldDuration = original ? Number(original.durationMin) : null;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <FormField
        label="Nombre"
        name="name"
        required
        value={draft.name}
        onChange={(v) => onChange({ name: v.slice(0, OWN_SERVICE_NAME_MAX) })}
        placeholder="Ej.: Osteopatía, Drenaje linfático"
        error={errors.name}
        disabled={disabled}
      />
      <FormField
        as="select"
        label="Duración"
        name="durationMin"
        value={draft.durationMin}
        onChange={(v) => onChange({ durationMin: v })}
        options={durationOptionsWith(oldDuration).map((o) => ({ value: String(o.value), label: o.label }))}
        error={errors.durationMin}
        disabled={disabled}
      />
      <MoneyInput
        label="Precio"
        value={draft.priceCents}
        onChange={(c) => onChange({ priceCents: c })}
        onInvalidChange={onPriceInvalid}
        hint={
          forClinic
            ? "Es el precio del consultorio: lo cobra cada profesional que no cargue uno propio. Con obra social se cobra el copago. Vacío: $ 0."
            : "Lo pagan tus pacientes particulares. Con obra social se cobra el copago. Vacío: $ 0."
        }
        error={errors.priceCents}
        disabled={disabled}
      />
      <FormField
        label="Pacientes por horario"
        name="maxConcurrent"
        type="number"
        min={1}
        max={PS_MAX_CONCURRENT_MAX}
        value={draft.maxConcurrent}
        onChange={(v) => onChange({ maxConcurrent: v })}
        placeholder="Sin límite"
        hint="1 = un paciente por turno. Si atendés a varios a la vez, poné cuántos (vacío: sin límite)."
        error={errors.maxConcurrent}
        disabled={disabled}
      />
      <fieldset style={{ border: "none", margin: 0, padding: 0, minWidth: 0 }}>
        <legend className="k-label" style={{ padding: 0, marginBottom: 8 }}>
          Color en la agenda
        </legend>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {SERVICE_COLORS.map((c, i) => {
            const selected = draft.color === c;
            return (
              <button
                key={c}
                type="button"
                className="osf-color"
                onClick={() => onChange({ color: selected ? null : c })}
                aria-pressed={selected}
                aria-label={selected ? `Quitar el color ${i + 1}` : `Color ${i + 1}`}
                disabled={disabled}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: "block",
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    background: c,
                    border: selected ? "2px solid var(--navy-900)" : "1px solid rgba(15,30,51,0.12)",
                    boxShadow: selected ? "0 0 0 2px #fff inset" : undefined,
                  }}
                />
              </button>
            );
          })}
        </div>
      </fieldset>
      <style>{OSF_CSS}</style>
    </div>
  );
}

/**
 * Checkbox «Para todo el consultorio» del alta (CF3b, SV). Exportado para los render tests. `locked` = tope de propios
 * lleno: queda marcado y fijo, y el hint dice por qué. El `<label>` entero es el área táctil (≥ 44 px de alto).
 */
export function ForClinicCheckbox({
  checked,
  onChange,
  disabled,
  locked,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  locked?: boolean;
}) {
  const hint = locked ? SERVICES_COPY.ownLimit : checked ? SERVICES_COPY.forClinicSelfOn : SERVICES_COPY.forClinicSelfOff;
  return (
    <label className="osf-scope" data-disabled={disabled || locked || undefined}>
      <input
        type="checkbox"
        name="forClinic"
        checked={checked || !!locked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled || locked}
        aria-describedby="osf-scope-hint"
        style={{ marginTop: 2, width: 18, height: 18, flexShrink: 0 }}
      />
      <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--navy-900)" }}>{SERVICES_COPY.forClinicLabel}</span>
        <span id="osf-scope-hint" style={{ fontSize: 12.5, lineHeight: 1.45, color: "var(--navy-500)" }}>
          {hint}
        </span>
      </span>
    </label>
  );
}

/** Drawer con dirty-guard. `row` presente = editar ese servicio propio; ausente = alta. */
export function OwnServiceDrawer({
  row,
  onClose,
  onSaved,
  onStale,
  ownLimitReached = false,
}: {
  row?: PractitionerServiceRow;
  onClose: () => void;
  onSaved: (result: OwnServiceSaved) => void;
  /** CF4 (LU): otro cambió el servicio mientras se editaba; el editor recarga su lista (el drawer queda abierto). */
  onStale?: () => void;
  /** Alta con el tope de propios lleno: solo se puede crear «Para todo el consultorio». */
  ownLimitReached?: boolean;
}) {
  const router = useRouter();
  const [original] = useState<OwnServiceDraft>(() => ownServiceDraftFrom(row));
  // CF4 (LU): versión fijada al abrir (ver la cabecera): un re-render con la fila recargada no la refresca.
  const [version] = useState<string | undefined>(() => row?.serviceUpdatedAt);
  const [draft, setDraft] = useState<OwnServiceDraft>(original);
  // Desmarcado por defecto (servicio propio), salvo con el tope lleno.
  const [initialForClinic] = useState(ownLimitReached);
  const [forClinicChecked, setForClinic] = useState(initialForClinic);
  const forClinic = forClinicChecked || ownLimitReached;
  const [errors, setErrors] = useState<OwnServiceErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [priceInvalid, setPriceInvalid] = useState(false);
  // CF5-R (§32): alta, edición y archivo pasan por `useSaveAction` (un throw ya no llega al error boundary; el botón
  // clickeado dice «Guardando…»/«Archivando…» en el mismo clic). Drawer que se cierra al guardar → toast (§1d); el valor
  // nuevo reaparece por `onSaved` (el editor recarga la lista). `errorTo: "none"`: el error queda en el `ErrorBox` del
  // drawer, que sigue abierto con lo tipeado (y el stale de versión recarga, `failed`).
  const save = useSaveAction({ errorTo: "none" });
  const pending = save.busy;
  const confirm = useConfirm();
  // W3-REV-5: contar los turnos futuros es una lectura ANTES del confirm (fuera de `save.run`): sin estado propio, con
  // red lenta el clic parecía no hacer nada y un segundo clic abría otra lectura y otro confirm.
  const [checking, setChecking] = useState(false);
  const editing = !!row;
  const dirty = isOwnServiceDirty(draft, original) || (!editing && forClinic !== initialForClinic);

  /** Rechazo por versión: error en línea, drawer abierto, página y lista refrescadas. */
  const failed = (message: string) => {
    setError(message);
    if (message === SERVICES_COPY.stale || isServiceStaleMessage(message)) {
      router.refresh(); // refresh-ok: stale de versión (CF4 LU): la action no revalidó, hay que traer lo último guardado
      onStale?.();
    }
  };

  const change = (c: Partial<OwnServiceDraft>) => {
    setDraft((d) => ({ ...d, ...c }));
    setErrors({});
    setError(null);
  };

  const submit = async () => {
    if (save.busy || (editing && !dirty)) return;
    if (priceInvalid) {
      setError("Revisá el precio: el monto no es válido.");
      return;
    }
    const parsed = ownServiceToPayload(draft, editing ? original : undefined);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return;
    }
    if (row) {
      const out = await save.run(() => updateService(row.serviceId, parsed.payload, version), {
        key: "save",
        success: "Servicio actualizado",
      });
      if (out.kind === "rejected") return failed(out.error);
      if (out.kind === "thrown") return setError(out.error);
      if (out.kind === "ok") onSaved({ kind: "updated", serviceId: row.serviceId, draft, payload: parsed.payload });
      return;
    }
    // Sin `practitionerId`: el dueño lo pone el server (el propio usuario, o nadie si es del consultorio).
    // `forClinic` va siempre explícito (ver la cabecera: con «Configuración», ausente = compartido).
    const out = await save.run(() => createService({ ...parsed.payload, forClinic }), {
      key: "save",
      success: {
        title: forClinic ? "Servicio creado para todo el consultorio" : "Servicio creado",
        description: "Ya aparece en tu agenda.",
      },
    });
    if (out.kind === "rejected") return setError(out.error);
    if (out.kind === "thrown") return setError(out.error);
    if (out.kind === "ok") onSaved({ kind: "created", serviceId: out.data.id, forClinic });
  };

  const undoArchive = (done: ArchiveDone) =>
    void save
      .run(() => restoreArchived(undoRefOf(done)), { key: "undo", errorTo: "toast", success: ARCHIVE_COPY.restored })
      .then((out) => {
        if (out.kind === "ok") onSaved({ kind: "restored", serviceId: done.id });
      });

  const archive = async () => {
    if (!row || save.busy || checking) return;
    let future = 0;
    setChecking(true);
    try {
      const impact = await getServiceArchiveImpact(row.serviceId);
      if (impact.ok) future = impact.data.futureBookings;
    } catch {
      future = 0;
    } finally {
      setChecking(false);
    }
    const ok = await confirm(
      archiveConfirm(
        `¿Archivar «${row.serviceName}»?`,
        serviceFutureBookingsLine(future) ?? "Deja de aparecer en tu agenda y en el turnero para turnos nuevos."
      )
    );
    if (!ok) return;
    const out = await save.run(() => archiveService(row.serviceId, version), {
      key: "archive",
      success: (done) => archivedToast(() => undoArchive(done)),
    });
    if (out.kind === "rejected") return failed(out.error);
    if (out.kind === "thrown") return setError(out.error);
    if (out.kind === "ok") onSaved({ kind: "deleted", serviceId: row.serviceId });
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={editing ? "Editar tu servicio" : "Nuevo servicio"}
      width={440}
      dirty={dirty && !pending}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        style={{ display: "grid", gap: 16 }}
      >
        {!editing && (
          <ForClinicCheckbox
            checked={forClinic}
            onChange={(v) => {
              setForClinic(v);
              setError(null);
            }}
            disabled={pending}
            locked={ownLimitReached}
          />
        )}
        <OwnServiceFields
          draft={draft}
          original={editing ? original : undefined}
          errors={errors}
          disabled={pending}
          onChange={change}
          onPriceInvalid={setPriceInvalid}
          forClinic={!editing && forClinic}
        />
        {error && <ErrorBox>{error}</ErrorBox>}
        <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "grid", gap: 8 }}>
          <Button
            type="submit"
            variant="primary"
            busy={save.isBusy("save")}
            busyText="Guardando…"
            disabled={pending || (editing && !dirty)}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {editing ? "Guardar cambios" : "Crear servicio"}
          </Button>
          {editing && (
            <Button
              type="button"
              variant="ghost"
              busy={save.isBusy("archive") || checking}
              busyText={checking ? IMPACT_BUSY_TEXT : ARCHIVE_BUSY_TEXT}
              disabled={pending || checking}
              onClick={() => void archive()}
              // ZB-11: neutro, como el resto de los «Archivar» de catálogos (se restaura; el confirm es neutro).
              style={{ width: "100%", justifyContent: "center", color: "var(--navy-700)" }}
            >
              Archivar servicio
            </Button>
          )}
        </div>
      </form>
    </Drawer>
  );
}

// Swatch de 26 px dentro de un botón de 44×44 (área táctil) sin padding visible extra: la grilla se ve como antes.
const OSF_CSS = `
.osf-color {
  width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center;
  background: transparent; border: none; padding: 0; border-radius: 999px; cursor: pointer;
}
.osf-color:disabled { cursor: not-allowed; opacity: 0.5; }
.osf-color:focus-visible { outline: 2px solid var(--sky-700); outline-offset: 0; }
.osf-scope {
  display: flex; gap: 10px; align-items: flex-start; min-height: 44px; padding: 10px 12px; border-radius: 12px;
  border: 1px solid rgba(15,30,51,0.08); background: var(--card-bg); cursor: pointer;
}
.osf-scope[data-disabled] { cursor: default; }
`;
