"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { FormField } from "@/components/ui/form-field";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { IconPlus } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { MoneyInput } from "@/components/ui/money-input";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { useSaveAction } from "@/hooks/use-save-action";
import { PATH_HINTS } from "@/lib/path-hints";
import { formatARS } from "@/lib/format";
import { SERVICE_COLORS } from "@/lib/service-colors";
import { DISCIPLINES, type Discipline } from "@/lib/plans-constants";
import { disciplineLabel } from "@/lib/plan-display";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { SERVICES_COPY, type ServiceRow } from "@/lib/services-types";
import {
  archiveService,
  createService,
  getServiceArchiveImpact,
  updateService,
} from "@/lib/services";
import { restoreArchived } from "@/lib/archive";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import type { ArchiveDone } from "@/lib/archive-types";
import { ErrorBox } from "../controls";
import styles from "../configuracion.module.css";
import { PracticePicker, type PickedPractice } from "../catalog/practice-picker";
import { durationOptionsWith } from "@/lib/service-durations";
import {
  ARCHIVE_BUSY_TEXT,
  IMPACT_BUSY_TEXT,
  CATALOG_SAVE_COPY,
  archiveConfirm,
  archivedToast,
  isServiceStaleMessage,
  serviceFutureBookingsLine,
  undoRefOf,
} from "./catalog-save-copy";

// [PF1.1-config · C-PF4] Sin `router.refresh()` después de las actions de este archivo: todas revalidan `/configuracion`
// y la respuesta de la action ya trae el árbol nuevo (un refresh era un segundo render entero, PF-0d).
// CF4 · sesión LU (hallazgo M2): la única excepción es el rechazo por versión («stale»). Ese camino no escribe ni
// revalida, así que sin `router.refresh()` la lista seguiría mostrando lo viejo. El drawer queda abierto con el error
// (y su dirty-guard) y conserva la versión fijada al abrirlo: el próximo guardado sigue rebotando hasta reabrirlo.

// CF3b · sesión SV (decisión de Martin del 05-nov): el alta tiene el checkbox «Para todo el consultorio» cuando quien
// la usa ATIENDE (`ownPractitionerId`, el `Practitioner` del propio usuario). Marcado (default de esta pestaña: es el
// catálogo del consultorio y antes el alta nacía en «Todos los profesionales») → del consultorio; desmarcado →
// aparece el selector de siempre, sin «Todos» y con el propio usuario elegido (asignar a otro sigue andando). En el
// alta el checkbox gana: marcado no se manda profesional. Sin agenda propia (Secretaria o Administrador/a con
// «Configuración») no hay «propio»: ni checkbox, el selector de siempre. La edición tampoco cambia: el selector sigue
// siendo la única forma de reasignar. La regla del dueño la decide el server (`serviceOwnerFor`, services-schemas).

export function ServicesPanel({
  services,
  practitioners,
  ownPractitionerId = null,
}: {
  services: ServiceRow[];
  practitioners: { id: string; name: string }[];
  /** `Practitioner` del usuario si atiende (el de «Mi agenda»); null/ausente = no atiende: el alta queda como antes. */
  ownPractitionerId?: string | null;
}) {
  const [editing, setEditing] = useState<ServiceRow | null>(null);
  const [creating, setCreating] = useState(false);
  // Enmienda EV0 de S13: la disciplina solo existe con `planes`. Esconderla es
  // UX; la barrera es `createService`/`updateService`.
  const hasPlanes = useTenantModules().has("planes");
  // BC4 W3 (ARC-U-CONF, D-ARC-22): el [Deshacer] del toast de archivar corre ACÁ (el drawer ya se cerró y la fila se fue
  // con la revalidación). `restoreArchived` revalida `/configuracion`: la fila vuelve por props.
  const undo = useSaveAction();
  const undoArchive = (done: ArchiveDone) =>
    void undo.run(() => restoreArchived(undoRefOf(done)), { key: "undo", success: ARCHIVE_COPY.restored });
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <header
        style={{
          padding: "16px 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid rgba(15,30,51,0.06)",
        }}
      >
        <div>
          <EyebrowLabel>Servicios del consultorio</EyebrowLabel>
          <div style={{ fontSize: 13, color: "var(--navy-500)", marginTop: 4 }}>
            Aparecen en el modal de nuevo turno y en el turnero público.
          </div>
        </div>
        <Button variant="primary" onClick={() => setCreating(true)}>
          <IconPlus size={14} /> Nuevo servicio
        </Button>
      </header>
      {services.length === 0 ? (
        <div style={{ padding: 28, textAlign: "center", color: "var(--navy-500)" }}>
          Todavía no cargaste servicios. Creá el primero arriba.
        </div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {services.map((s) => (
            // [PF1.1-config · C6] La fila es un <button> (antes un <li onClick>: sin teclado ni foco) con columnas de
            // ancho fijo (antes «Profesional» flotaba al centro) y el conteo en gris AA (antes --navy-300, ilegible).
            // < 768 se apila (configuracion.module.css): a 390 la grilla de 5 columnas desbordaba.
            <li key={s.id}>
              <button type="button" className={styles.serviceRow} onClick={() => setEditing(s)} aria-label={`Editar ${s.name}`}>
                <span className={styles.serviceMain}>
                  <span style={{ fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, color: "var(--navy-900)" }}>
                    <span
                      aria-hidden
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: 999,
                        background: s.color ?? "rgba(15,30,51,0.12)",
                        // El color del servicio es pastel (es la barra de la agenda): el borde lo separa del blanco.
                        boxShadow: "inset 0 0 0 1px rgba(15,30,51,0.18)",
                        flexShrink: 0,
                      }}
                    />
                    <span className={styles.ellipsis} title={s.name}>{s.name}</span>
                  </span>
                  {s.description && (
                    <span className={styles.ellipsis} style={{ fontSize: 12, color: "var(--navy-500)" }} title={s.description}>
                      {s.description}
                    </span>
                  )}
                  {s.practiceName && (
                    <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)" }}>Práctica: {s.practiceName}</span>
                  )}
                  {hasPlanes && s.discipline && (
                    <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)" }}>
                      Disciplina: {disciplineLabel(s.discipline)}
                    </span>
                  )}
                </span>
                <span className={styles.ellipsis} style={{ fontSize: 13, color: "var(--navy-500)" }} title={s.practitionerName ?? undefined}>
                  {s.practitionerName ?? "Todos los profesionales"}
                </span>
                <span className={`k-mono ${styles.num}`} style={{ fontSize: 12, color: "var(--navy-500)" }}>
                  {s.durationMin} min
                  {s.maxConcurrent != null && (
                    <span style={{ display: "block", fontSize: 11, color: "var(--navy-500)" }}>{s.maxConcurrent}/horario</span>
                  )}
                </span>
                <span className={`k-mono ${styles.num}`} style={{ fontSize: 13, fontWeight: 700, color: "var(--navy-900)" }}>
                  {s.priceCents > 0 ? formatARS(s.priceCents) : "—"}
                </span>
                <span className={styles.num} style={{ fontSize: 12, color: "var(--navy-500)" }}>
                  {s.bookingsCount} {s.bookingsCount === 1 ? "turno" : "turnos"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <ServiceModal
          practitioners={practitioners}
          hasPlanes={hasPlanes}
          ownPractitionerId={ownPractitionerId}
          onClose={() => setCreating(false)}
        />
      )}
      {editing && (
        <ServiceModal
          practitioners={practitioners}
          hasPlanes={hasPlanes}
          service={editing}
          onClose={() => setEditing(null)}
          onUndoArchive={undoArchive}
        />
      )}
    </Card>
  );
}

/**
 * De quién es el servicio (exportado para los render tests: el Drawer no pinta nada antes de hidratar). Con
 * `ownPractitionerId` (alta de quien atiende): checkbox «Para todo el consultorio» y, desmarcado, el selector sin
 * «Todos». Sin él (edición, o alta de quien no atiende): el selector de siempre, con «Todos los profesionales».
 */
export function ServiceOwnerFields({
  practitioners,
  ownPractitionerId,
  defaultPractitionerId,
  forClinic,
  onForClinicChange,
  disabled,
}: {
  practitioners: { id: string; name: string }[];
  ownPractitionerId: string | null;
  /** Edición: el dueño guardado (null = del consultorio). */
  defaultPractitionerId?: string | null;
  forClinic: boolean;
  onForClinicChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  if (!ownPractitionerId) {
    return (
      <FormField
        as="select"
        label="Profesional asignado"
        name="practitionerId"
        defaultValue={defaultPractitionerId ?? ""}
        options={[
          { value: "", label: "Todos los profesionales" },
          ...practitioners.map((p) => ({ value: p.id, label: p.name })),
        ]}
      />
    );
  }
  const ownListed = practitioners.some((p) => p.id === ownPractitionerId);
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {/* El <label> entero es el área táctil (≥ 44 px). */}
      <label
        style={{
          display: "flex",
          gap: 10,
          alignItems: "flex-start",
          minHeight: 44,
          padding: "10px 12px",
          borderRadius: 12,
          border: "1px solid rgba(15,30,51,0.08)",
          background: "var(--card-bg)",
          cursor: disabled ? "default" : "pointer",
        }}
      >
        <input
          type="checkbox"
          name="forClinic"
          checked={forClinic}
          onChange={(e) => onForClinicChange(e.target.checked)}
          disabled={disabled}
          aria-describedby="svc-scope-hint"
          style={{ marginTop: 2, width: 18, height: 18, flexShrink: 0 }}
        />
        <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--navy-900)" }}>{SERVICES_COPY.forClinicLabel}</span>
          <span id="svc-scope-hint" style={{ fontSize: 12.5, lineHeight: 1.45, color: "var(--navy-500)" }}>
            {forClinic ? SERVICES_COPY.forClinicConfigOn : SERVICES_COPY.forClinicConfigOff}
          </span>
        </span>
      </label>
      {!forClinic && (
        <FormField
          as="select"
          label="Profesional asignado"
          name="practitionerId"
          // El propio usuario por defecto («propio suyo»); si no está en la lista (no es reservable), el primero.
          defaultValue={ownListed ? ownPractitionerId : practitioners[0]?.id ?? ""}
          options={practitioners.map((p) => ({ value: p.id, label: p.id === ownPractitionerId ? `${p.name} (vos)` : p.name }))}
        />
      )}
    </div>
  );
}

function ServiceModal({
  practitioners,
  hasPlanes,
  service,
  ownPractitionerId = null,
  onClose,
  onUndoArchive,
}: {
  practitioners: { id: string; name: string }[];
  hasPlanes: boolean;
  service?: ServiceRow;
  /** Solo en el alta: el `Practitioner` del usuario si atiende (habilita «Para todo el consultorio»). */
  ownPractitionerId?: string | null;
  onClose: () => void;
  /** BC4: [Deshacer] del toast de archivar (lo corre el panel, que sigue montado). */
  onUndoArchive?: (done: ArchiveDone) => void;
}) {
  // CF5-G: alta, edición y archivo con `useSaveAction`: «Guardando…»/«Archivando…» en el botón al instante, error
  // inline (el Drawer queda abierto con lo cargado y su dirty-guard) y toast al cerrar (§1d). Un throw (sin red) ya no
  // tira la pantalla entera. La lista se actualiza por la revalidación de `/configuracion`.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  const [checking, setChecking] = useState(false);
  const router = useRouter();
  // CF4 (LU): versión fijada al abrir el drawer; un re-render con la lista refrescada no la cambia (ver arriba).
  const [version] = useState<string | undefined>(() => service?.updatedAt);
  const failed = (message: string) => {
    if (message === SERVICES_COPY.stale || isServiceStaleMessage(message)) router.refresh(); // refresh-ok: stale de versión (CF4 LU): la action no revalidó
  };
  const scopeChoice = !service && !!ownPractitionerId;
  const [forClinic, setForClinic] = useState(true);
  // Error local (precio inválido, antes de llamar al server) o el del guardado.
  const [localError, setError] = useState<string | null>(null);
  const error = localError ?? save.error;
  const [color, setColor] = useState<string | null>(service?.color ?? null);
  // Precio controlado en centavos (MoneyInput). Antes era `type=number
  // step=50` leído con `parseARS`: "1500.5" del input numérico se leía como
  // miles → ×100 (A2b-S-cfg).
  const [priceCents, setPriceCents] = useState<number | null>(service?.priceCents ?? 0);
  const [priceInvalid, setPriceInvalid] = useState(false);
  const priceChanged = !!service && (priceCents ?? 0) !== service.priceCents;
  // Práctica del catálogo (B1.4) y duración controlada: al CREAR, elegir una
  // práctica con `defaultDurationMin` la aplica si el usuario todavía no tocó
  // la duración; si la tocó (o al editar), solo se ofrece como sugerencia.
  const [practice, setPractice] = useState<PickedPractice | null>(
    service?.practiceId ? { id: service.practiceId, name: service.practiceName ?? "Práctica" } : null
  );
  const [durationMin, setDurationMin] = useState<string>(String(service?.durationMin ?? 45));
  const [durationTouched, setDurationTouched] = useState(false);
  const suggestedDuration = practice?.defaultDurationMin ?? null;
  const showDurationSuggestion =
    suggestedDuration != null && String(suggestedDuration) !== durationMin;
  // S13 · PQ-11: disciplina sugerida por el catálogo, igual que la duración:
  // se ofrece y el admin la confirma; nunca se aplica sola. Solo se conoce la
  // de la práctica GUARDADA (viene en la fila): si se elige otra práctica en
  // el drawer, no hay sugerencia hasta guardar.
  const [discipline, setDiscipline] = useState<Discipline | "">(service?.discipline ?? "");
  const suggestedDiscipline =
    service?.suggestedDiscipline && practice?.id === service.practiceId
      ? service.suggestedDiscipline
      : null;
  const showDisciplineSuggestion =
    hasPlanes && suggestedDiscipline != null && suggestedDiscipline !== discipline;
  // CF3b (SV, auditoría de paso): el Drawer no tenía dirty-guard (AGENTS §5) y cerrarlo tiraba lo cargado sin
  // preguntar. Lo que no vive en un input con `name` que dispare `input` (precio, color, práctica) va en `extra`.
  const formRef = useRef<HTMLFormElement>(null);
  const { dirty, onFormInput } = useFormDirty(formRef, { priceCents, color, practiceId: practice?.id ?? null });

  const submit = (formData: FormData) => {
    // Enter envía igual con el botón ocupado: la guardia va acá (diseño §1b).
    if (save.busy) return;
    setError(null);
    if (priceInvalid) {
      setError("Revisá el precio: el monto no es válido.");
      return;
    }
    void save.run<unknown>(async () => {
      const payload = {
        name: String(formData.get("name") ?? ""),
        description: String(formData.get("description") ?? ""),
        durationMin: Number(formData.get("durationMin") ?? 45),
        practiceId: String(formData.get("practiceId") ?? ""),
        priceCents: priceCents ?? 0,
        practitionerId: String(formData.get("practitionerId") ?? ""),
        maxConcurrent: String(formData.get("maxConcurrent") ?? ""),
        color: String(formData.get("color") ?? ""),
        // Sin `planes` el campo no existe y NO se manda: ausente = la action no
        // toca la disciplina (mandar "" la borraría).
        ...(hasPlanes ? { discipline } : {}),
      };
      // CF3b (SV): el checkbox solo viaja en el alta de quien atiende. Marcado, el selector no está en el form
      // (practitionerId "") y el server lo deja del consultorio; desmarcado, el elegido. Sin el campo, como antes.
      const r = service
        ? await updateService(service.id, payload, version)
        : await createService(scopeChoice ? { ...payload, forClinic } : payload);
      return r;
    }, { success: service ? CATALOG_SAVE_COPY.serviceSaved : CATALOG_SAVE_COPY.serviceCreated }).then((out) => {
      if (out.kind === "rejected") failed(out.error);
      else if (out.kind === "ok") onClose();
    });
  };

  const confirm = useConfirm();
  /**
   * BC4 (D-ARC-7, ARC-U-CONF): «Eliminar» → «Archivar». Se archiva aunque esté en uso: antes del confirm se cuentan los
   * turnos futuros vivos (`getServiceArchiveImpact`, solo lectura) y el confirm los avisa; los turnos y planes que ya lo
   * usan lo siguen mostrando. El confirm va ANTES de `save.run` (CF5-E2E2). Si la cuenta falla, se confirma sin el número.
   */
  const onArchive = async () => {
    if (!service || save.busy || checking) return;
    let future = 0;
    // W3-REV-5: la lectura de turnos futuros va antes del confirm (fuera de `save.run`): el botón dice «Revisando…» y
    // un segundo clic no abre otra lectura ni otro confirm.
    setChecking(true);
    try {
      const impact = await getServiceArchiveImpact(service.id);
      if (impact.ok) future = impact.data.futureBookings;
    } catch {
      future = 0;
    } finally {
      setChecking(false);
    }
    const ok = await confirm(archiveConfirm(`¿Archivar el servicio «${service.name}»?`, serviceFutureBookingsLine(future)));
    if (!ok) return;
    setError(null);
    const out = await save.run(() => archiveService(service.id, version), {
      key: "archive",
      success: (done) => (onUndoArchive ? archivedToast(() => onUndoArchive(done)) : ARCHIVE_COPY.archivedToast),
    });
    if (out.kind === "rejected") failed(out.error);
    else if (out.kind === "ok") onClose();
  };

  return (
    <Drawer open onClose={onClose} title={service ? "Editar servicio" : "Nuevo servicio"} width={480} dirty={dirty && !pending}>
      <form ref={formRef} action={submit} onInput={onFormInput} onChange={onFormInput} style={{ display: "grid", gap: 12 }}>
        <FormField label="Nombre" name="name" required defaultValue={service?.name ?? ""} />
        <FormField
          as="textarea"
          label="Descripción"
          name="description"
          defaultValue={service?.description ?? ""}
        />
        <div className={styles.twoCol}>
          {/* T3 (§23.8): la grilla de 15 (lib/service-durations.ts). El valor guardado fuera de grilla (40, 50) se
              muestra tal cual («50 min (actual)») para que guardar sin tocar no le cambie la duración; el de una
              práctica del catálogo, como «sugerida». El server sigue aceptando múltiplos de 5 (5..480). */}
          <FormField
            as="select"
            label="Duración"
            name="durationMin"
            value={durationMin}
            onChange={(v) => {
              setDurationMin(v);
              setDurationTouched(true);
            }}
            options={durationOptionsWith(Number(durationMin), {
              suffix: service && Number(durationMin) === service.durationMin ? "actual" : "sugerida",
            }).map((o) => ({ value: String(o.value), label: o.label }))}
            required
          />
          <MoneyInput
            label="Precio (ARS)"
            value={priceCents}
            onChange={setPriceCents}
            onInvalidChange={setPriceInvalid}
            hint={
              priceChanged
                ? "Solo cambia lo que se cobra en turnos sin cobrar que no tengan copago propio, de la obra social, del precio Particular ni del plan."
                : undefined
            }
          />
        </div>
        <PracticePicker
          value={practice}
          onChange={(p) => {
            setPractice(p);
            if (!service && !durationTouched && p?.defaultDurationMin != null) {
              setDurationMin(String(p.defaultDurationMin));
            }
          }}
        />
        {showDurationSuggestion && (
          <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: -4 }}>
            Duración sugerida para esta práctica: {suggestedDuration} min.{" "}
            <button
              type="button"
              onClick={() => setDurationMin(String(suggestedDuration))}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--sky-700)",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
                padding: 0,
              }}
            >
              Usar {suggestedDuration} min
            </button>
          </div>
        )}
        {hasPlanes && (
          <FormField
            as="select"
            label="Disciplina"
            name="discipline"
            value={discipline}
            onChange={(v) => setDiscipline(v as Discipline | "")}
            options={[
              { value: "", label: "Sin disciplina" },
              ...DISCIPLINES.map((d) => ({ value: d, label: disciplineLabel(d) })),
            ]}
            hint="Los planes de esa disciplina ofrecen este servicio. Sin disciplina, lo ofrecen todos."
          />
        )}
        {showDisciplineSuggestion && suggestedDiscipline && (
          <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: -4 }}>
            Por la práctica, sugerimos {disciplineLabel(suggestedDiscipline)}.{" "}
            <button
              type="button"
              onClick={() => setDiscipline(suggestedDiscipline)}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--sky-700)",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
                padding: 0,
              }}
            >
              Usar {disciplineLabel(suggestedDiscipline)}
            </button>
          </div>
        )}
        <FormField
          label="Cupos simultáneos por horario"
          name="maxConcurrent"
          type="number"
          min={1}
          max={50}
          placeholder="Ilimitado"
          defaultValue={service?.maxConcurrent ?? ""}
          // EV1-C2: el ejemplo de kinesiología/osteopatía solo tiene sentido en esa vertical
          // (`hasPlanes` la distingue: Clínica general no tiene el módulo `planes`).
          // CF-U4 (decisión 1): la segunda oración es la misma línea que `CUPO_SCOPE_HINT` de los servicios del
          // profesional (se repite el literal para no meter ese editor en el chunk de esta pestaña).
          hint={
            (hasPlanes
              ? "Vacío = ilimitado (kinesiología: varios pacientes en paralelo). Poné 1 para osteopatía (un turno por horario)."
              : "Vacío = ilimitado (varios pacientes en paralelo). Poné 1 para un solo turno por horario.") +
            " El cupo es por servicio."
          }
        />
        {/* CF5-G (UX §4): el camino a «Horarios de Profesionales» pasa a link (cambia de pestaña con el dirty-guard). Va
            fuera del `hint` porque `FormField` solo acepta texto ahí. */}
        <div data-cupo-scope-hint style={{ fontSize: 12, color: "var(--navy-500)", marginTop: -6, lineHeight: 1.45 }}>
          Un profesional no atiende servicios distintos a la vez salvo que lo actives en{" "}
          <PathHintLink hint={PATH_HINTS["profesionales#horarios"]} /> («Atiende servicios distintos a la vez»).
        </div>
        <ServiceOwnerFields
          practitioners={practitioners}
          ownPractitionerId={scopeChoice ? ownPractitionerId : null}
          defaultPractitionerId={service?.practitionerId ?? null}
          forClinic={forClinic}
          onForClinicChange={setForClinic}
          disabled={pending}
        />

        <div style={{ fontSize: 12, minWidth: 0 }}>
          <span style={{ fontWeight: 600, color: "var(--navy-500)" }}>Color</span>
          <input type="hidden" name="color" value={color ?? ""} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            {SERVICE_COLORS.map((c) => {
              const selected = color === c;
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(selected ? null : c)}
                  aria-pressed={selected}
                  aria-label={selected ? "Quitar color" : `Elegir color ${c}`}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 999,
                    background: c,
                    cursor: "pointer",
                    padding: 0,
                    border: selected
                      ? "2px solid var(--navy-900)"
                      : "1px solid rgba(15,30,51,0.12)",
                    boxShadow: selected ? "0 0 0 2px #fff inset" : undefined,
                  }}
                />
              );
            })}
          </div>
        </div>

        {error && <ErrorBox>{error}</ErrorBox>}

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            marginTop: 6,
          }}
        >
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
          {service && (
            <button
              type="button"
              onClick={() => void onArchive()}
              disabled={pending || checking}
              aria-busy={save.isBusy("archive") || checking || undefined}
              style={{
                background: "transparent",
                border: "none",
                // BC4 ZB-11: neutro (archivar se restaura; el confirm ya es neutro). Rojo solo lo que cancela turnos.
                color: "var(--navy-700)",
                cursor: "pointer",
                fontSize: 12.5,
                fontWeight: 700,
                width: "100%",
                textAlign: "center",
                padding: "6px 0",
              }}
            >
              {checking ? IMPACT_BUSY_TEXT : save.isBusy("archive") ? ARCHIVE_BUSY_TEXT : ARCHIVE_COPY.archiveAction}
            </button>
          )}
        </div>
      </form>
    </Drawer>
  );
}
