"use client";

/**
 * Pestaña Profesionales de Configuración (B3.4 CFG-UI-1, B-pre): shell con la lista de
 * profesionales (con su horario resumido, de `getPractitionerScheduleSummary`)
 * y, para el elegido, las sub-pestañas Horarios, Excepciones, Servicios y
 * Coberturas.
 *
 * Servicios y Coberturas son de B3.5 (`ServicesEditor` / `PayersEditor`,
 * contrato `{ practitionerId, practitionerName, onDirtyChange? }`): se editan
 * en línea, así que el shell frena el cambio de profesional / sub-pestaña (y,
 * vía `onDirtyChange`, el de pestaña de Configuración) si quedaron cambios sin
 * guardar. Horarios y Excepciones editan en Drawer, que tiene su propio
 * dirty-guard y tapa la pantalla mientras está abierto.
 *
 * DIR-3c (C-DIR9): sub-pestaña Especialidades (catálogo global, ≤ 5) cuando el directorio está prendido (`directory`
 * llega del loader; con `DIRECTORY_MODE=off` no existe). Se edita en línea, con el mismo dirty-guard.
 *
 * T3e-2c (C-AS3, plan §23.7): arriba de Horarios, el tope de turnos del profesional («Usar el del consultorio / Sin
 * tope / Propio: N cada X min»). Se edita en línea con el mismo dirty-guard. Llega en la fila del resumen
 * (`bookingCap`, loader de Configuración); sin él (otro caller, fixture viejo) no se muestra.
 *
 * CF-U4 (§28, decisiones 1 y 3): debajo del tope, las reglas de agenda (`PractitionerAgendaRulesEditor`:
 * «Atiende servicios distintos a la vez» y los intervalos de la agenda y del turnero). Mismo patrón: en línea, con el
 * dirty-guard del shell, y solo si la fila trae `agendaRules`.
 *
 * CF2 (§29, T.A/T.B; D-CF2-8/9): debajo de las reglas, la anticipación del turnero del profesional
 * (`PractitionerLeadEditor`, solo si la fila trae `publicLead`; mismo dirty-guard) y, para `tenant.sensitive` con el
 * contacto del profesional prendido (`leadContactShown`), el «Ocultar su contacto del turnero».
 *
 * CF2 (§29 P.3, decisión 4 + D-CF2-18): sub-pestaña «Reparto» (`RevenueShareEditor`) SOLO con `tenant.sensitive`: el %
 * que un profesional le destina a otro es plata del equipo (la action exige lo mismo). Carga lazy al montar
 * (`listRevenueShares`), en línea y con el mismo dirty-guard.
 *
 * CF3 (§30, D-CF3-12; PR-U): arriba de las sub-pestañas, el link directo al turnero del profesional
 * (`bookingHref(slug, practitionerId)` con el origin) con «Copiar» y «Compartir por WhatsApp». Estado honesto: con el
 * turnero del consultorio (`turneroPublico`) o el switch del profesional apagados, el link se ve deshabilitado y dice qué
 * falta. Necesita `turnero` (slug + nombre del consultorio, de `props.tenant` en `configuracion-client`); sin él no se
 * muestra. En Coberturas, para `tenant.sensitive`, «Ocultar su WhatsApp para obras sociales»
 * (`hidePractitionerInsuredContact`): el titular solo apaga, prenderlo es del profesional (consentimiento, Mi agenda).
 *
 * GA SET-2F (C-SET7, «La ficha del profesional, igual por las dos puertas»): las sub-pestañas pasan al orden y los
 * nombres de `FICHA_SECTIONS` (los mismos de Mi agenda): **Servicios · Horarios · Excepciones · Turnero · Cancelaciones y
 * cobros**, y después **Coberturas · Especialidades · Reparto**. «Turnero» junta lo que estaba suelto arriba de las
 * sub-pestañas (interruptor y link) y lo que colgaba de Horarios (anticipación, intervalos, «servicios distintos a la
 * vez», tope): Horarios queda solo con la semana. «Cancelaciones y cobros» es el MISMO `PractitionerPolicySection` de Mi
 * agenda para el profesional elegido, solo con `tenant.sensitive` (`bookingPolicy` llega null sin lo delicado; la action
 * `setPractitionerBookingPolicy` exige lo mismo para la fila de otro): lo que antes se editaba en General › «Por
 * profesional», que pasó a ser un resumen con un enlace a `#cancelaciones:<id>` de cada uno. La primera sub-pestaña
 * (sin `#`) es «Servicios».
 *
 * Layout: tarjetas que se acomodan solas (grid auto-fill) arriba y el detalle
 * abajo; en un celular quedan apiladas sin necesitar un breakpoint.
 */
import { useCallback, useEffect, useId, useState } from "react";
import dynamic from "next/dynamic";
import { Button, buttonClassName } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS, pathHintText } from "@/lib/path-hints";
import {
  FICHA_COPY,
  PRACTITIONER_SUB_TABS,
  fichaHash,
  fichaTargetFromHash,
  type PractitionerSubTab,
} from "./practitioner-panel-logic";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { bookingHref } from "@/lib/public-booking-links";
import { turneroInviteText, whatsAppShareUrl } from "@/lib/booking-share";
import { hidePractitionerInsuredContact } from "@/lib/practitioner-self-settings";
import { setPractitionerBookingCap } from "@/lib/practitioner-schedule";
import {
  INTERVAL_CAP_COUNT_MAX,
  INTERVAL_CAP_COUNT_MIN,
  INTERVAL_CAP_MINUTES,
  bookingCapLabel,
  parsePractitionerBookingCap,
  type BookingCapMode,
  type PractitionerBookingCapView,
} from "@/lib/booking-cap-config";
import { Card } from "@/components/ui/card";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { ConfiguracionBookingPolicyData } from "@/lib/configuracion-page-loader";
import type { LocationRow } from "@/lib/locations-schemas";
import type { PractitionerScheduleSummaryRow } from "@/lib/practitioner-schedule-schemas";
import type { RoomCatalogEntry } from "@/lib/schedule-editor-state";
import { ScheduleEditor } from "./schedule-editor";
import { ExceptionsEditor } from "./exceptions-editor";
import { ServicesEditor } from "./services-editor";
import { PayersEditor } from "./payers-editor";
import { PublicBookingSwitch } from "./public-booking-switch";
import { SpecialtiesEditor } from "./specialties-editor";
import { PractitionerAgendaRulesEditor, type PractitionerAgendaRulesView } from "./agenda-rules-editor";
import { PractitionerLeadContactHide, PractitionerLeadEditor, type PractitionerPublicLeadView } from "./lead-editor";
import { RevenueShareEditor } from "./revenue-share-editor";
import { InlineSave } from "./inline-save";
import type { TeamMemberRow } from "@/lib/invitations-types";

type SubTab = PractitionerSubTab;

// GA SET-2F (C-SET7): «Cancelaciones y cobros» es el mismo chunk que monta Mi agenda (`practitioner-policy-editor`, que
// trae `AbsenceFeeEditor` y difiere `PlanPolicyEditor`): diferido, para que la pestaña Profesionales no lo cargue hasta
// que alguien con lo delicado abre esa sub-pestaña. Opciones literales (el transform de Next lo pide). Excepción aceptada
// a C-SET10.1 («sin `dynamic(` nuevos»): no suma un chunk, reusa el que ya existe para Mi agenda y `portal-settings-card`.
const PractitionerPolicySection = dynamic(
  () => import("../practitioner-policy-editor").then((m) => m.PractitionerPolicySection),
  { loading: () => <div aria-busy="true" style={{ minHeight: 160, fontSize: 13, color: "var(--navy-300)" }}>Cargando…</div> }
);

/** DIR-3c: lo que necesita el editor de especialidades (del loader de `/configuracion`). */
export type PractitionerSpecialtiesData = {
  catalog: ReadonlyArray<{ id: string; name: string }>;
  byPractitioner: Readonly<Record<string, readonly string[]>>;
};

/**
 * Fila del resumen con el tope (T3e-2c), las reglas de agenda (CF-U4) y la anticipación del turnero (CF2). Opcionales:
 * el tipo base de `configuracion-client` no los declara (el loader sí los trae, `ConfiguracionScheduleRow`).
 * `leadContactShown`: el profesional muestra su contacto dentro de la anticipación (`showContactInLeadWindow`).
 */
export type PractitionerPanelRow = PractitionerScheduleSummaryRow & {
  bookingCap?: PractitionerBookingCapView;
  agendaRules?: PractitionerAgendaRulesView;
  publicLead?: PractitionerPublicLeadView;
  leadContactShown?: boolean;
  /**
   * CF3 (D-CF3-12): switch «Aparece en el turnero online» del profesional (`Practitioner.publicBookingEnabled`), para el
   * estado del link. Sin él se usa el de `team` (solo `tenant.sensitive`); sin ninguno el link no afirma nada del switch.
   */
  publicBookingEnabled?: boolean;
  /** CF3 (D-CF3-5): el profesional muestra su WhatsApp a pacientes con OS → el titular ve «Ocultar su WhatsApp…». */
  insuredContactShown?: boolean;
};

/** CF3 (D-CF3-12): lo del consultorio que hace falta para el link del turnero (de `TenantSettings`). */
export type PractitionerTurneroInfo = { slug: string; clinicName: string };

export function PractitionerPanel({
  summary,
  locations,
  rooms,
  onDirtyChange,
  team,
  specialties,
  support = false,
  sensitive = false,
  turnero = null,
  bookingPolicy = null,
  initialSub,
}: {
  summary: PractitionerPanelRow[];
  locations: LocationRow[];
  /**
   * SR-U2: catálogo de salas (`listRooms({ includeArchived: true })`). Las
   * archivadas solo rotulan franjas viejas; el select y las capacidades usan
   * las activas. Sin salas, Horarios y Excepciones se ven igual que antes.
   */
  rooms?: ReadonlyArray<RoomCatalogEntry>;
  /** Hay cambios sin guardar en una sub-pestaña en línea (para frenar el cambio de pestaña de arriba). */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * PL-3b (H-TURN): el equipo (`listTeamMembers`), de donde sale si cada profesional aparece en el turnero online
   * (`TeamMemberRow.practitionerId` / `publicBookingEnabled`). Sin él, la ficha no muestra el switch.
   */
  team?: ReadonlyArray<Pick<TeamMemberRow, "practitionerId" | "publicBookingEnabled">>;
  /** DIR-3c: sin él (directorio en `off`) no hay sub-pestaña Especialidades. */
  specialties?: PractitionerSpecialtiesData | null;
  /** DIR-3c: sesión de soporte → especialidades en solo lectura. */
  support?: boolean;
  /**
   * T3d-1g (C-AS1): `tenant.sensitive`. El turnero de un profesional ajeno es lo delicado: sin él, la ficha no muestra
   * el switch (el propio se prende desde el menú de perfil, que no pasa por acá). Default `false`: deny por default.
   */
  sensitive?: boolean;
  /** CF3 (D-CF3-12): slug + nombre del consultorio para el link del turnero de cada profesional. Sin él, no hay link. */
  turnero?: PractitionerTurneroInfo | null;
  /**
   * GA SET-2F (C-SET7): plazos, seña, cargo y regla del plan de cada profesional para la sub-pestaña «Cancelaciones y
   * cobros». La página lo pasa SOLO con `tenant.sensitive` (Anexo D); null = sin la sub-pestaña. Se exige además
   * `sensitive`: deny por default si un caller lo pasara sin el permiso.
   */
  bookingPolicy?: ConfiguracionBookingPolicyData | null;
  /** Sub-pestaña inicial (render del server y tests); el `#` de la URL manda al montar. Default: la primera visible. */
  initialSub?: SubTab;
}) {
  const confirm = useConfirm();
  const tenantTurneroOpen = useTenantModules().has("turneroPublico");
  const [selectedId, setSelectedId] = useState<string | null>(summary[0]?.practitionerId ?? null);
  const policyData = sensitive ? bookingPolicy : null;
  const subTabs = PRACTITIONER_SUB_TABS.filter(
    (t) =>
      (t.key !== "especialidades" || !!specialties) &&
      (t.key !== "reparto" || sensitive) &&
      (t.key !== "cancelaciones" || !!policyData)
  );
  const [sub, setSub] = useState<SubTab>(() =>
    initialSub && subTabs.some((t) => t.key === initialSub) ? initialSub : subTabs[0].key
  );
  const [svcDirty, setSvcDirty] = useState(false);
  const [payDirty, setPayDirty] = useState(false);
  const [speDirty, setSpeDirty] = useState(false);
  const [capDirty, setCapDirty] = useState(false);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [leadDirty, setLeadDirty] = useState(false);
  const [shareDirty, setShareDirty] = useState(false);
  const [policyDirty, setPolicyDirty] = useState(false);
  const dirty = svcDirty || payDirty || speDirty || capDirty || rulesDirty || leadDirty || shareDirty || policyDirty;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // CF5-R (handoff 3 de CF5-B): `#horarios` / `#excepciones` («Horarios de Profesionales», `PATH_HINTS`) eligen la
  // sub-pestaña inicial. En un efecto al montar y NO en el inicializador de `useState`: el hash no viaja al server, así
  // que leerlo en el primer render desincronizaba la hidratación cuando la pestaña llega con SSR. `goTo` de
  // Configuración deja el hash en la URL antes de montar este panel. Al montar no hay nada sin guardar: sin guard.
  // GA SET-2F: `#cancelaciones:<id>` (resumen «Por profesional») elige además a esa persona, si está en la lista.
  // `fichaTargetFromHash` es `subTabFromHash` (los mismos hashes: `#horarios`, `#excepciones`, `#servicios`, `#turnero`,
  // `#cancelaciones`) más el profesional; `cf5-path-hints` busca ese nombre para saber que esta pestaña lee el `#`.
  const subKeys = subTabs.map((t) => t.key).join(",");
  const personKeys = summary.map((s) => s.practitionerId).join(",");
  useEffect(() => {
    const target = fichaTargetFromHash(window.location.hash, subKeys.split(",") as SubTab[], personKeys.split(","));
    if (target.sub) setSub(target.sub);
    if (target.practitionerId) setSelectedId(target.practitionerId);
    // Solo al montar (y si cambian las sub-pestañas visibles): después, la sub-pestaña la elige quien la toca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subKeys]);

  // Si la sub-pestaña elegida deja de existir (un refresh sin lo delicado), cae en la primera.
  useEffect(() => {
    if (!subTabs.some((t) => t.key === sub)) setSub(subTabs[0].key);
  }, [subKeys, sub]); // eslint-disable-line react-hooks/exhaustive-deps

  // Después de un router.refresh el profesional elegido puede no estar más
  // (membresía removida en otra pestaña): caer en el primero.
  useEffect(() => {
    if (!summary.some((s) => s.practitionerId === selectedId)) {
      setSelectedId(summary[0]?.practitionerId ?? null);
    }
  }, [summary, selectedId]);

  const guard = useCallback(
    async (go: () => void) => {
      if (dirty) {
        const ok = await confirm({
          title: "¿Descartar los cambios sin guardar?",
          message: "Tenés cambios sin guardar en esta pestaña. Si seguís, se pierden.",
          tone: "danger",
          confirmLabel: "Descartar",
          cancelLabel: "Seguir editando",
        });
        if (!ok) return;
      }
      setSvcDirty(false);
      setPayDirty(false);
      setSpeDirty(false);
      setCapDirty(false);
      setRulesDirty(false);
      setLeadDirty(false);
      setShareDirty(false);
      setPolicyDirty(false);
      go();
    },
    [dirty, confirm]
  );

  const activeLocations = locations.filter((l) => l.active);
  const multiLocation = activeLocations.length > 1;
  const selected = summary.find((s) => s.practitionerId === selectedId) ?? null;
  const selectedTeam =
    selected && sensitive ? team?.find((m) => m.practitionerId === selected.practitionerId) : undefined;
  const selectedPolicy =
    selected && policyData ? policyData.practitioners.find((r) => r.practitionerId === selected.practitionerId) ?? null : null;

  if (summary.length === 0) {
    return (
      <Card style={{ padding: 28, textAlign: "center", color: "var(--navy-500)", fontSize: 13 }}>
        {/* T3d-1g: la pestaña Usuarios es `tenant.sensitive`: a quien no la ve no se le dice que invite desde ahí. */}
        {sensitive
          ? "Todavía no hay profesionales con la invitación aceptada. Invitalos desde la pestaña Usuarios."
          : "Todavía no hay profesionales con la invitación aceptada. Los invita el titular o el administrador."}
      </Card>
    );
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Card style={{ padding: 16 }}>
        <EyebrowLabel>Profesionales</EyebrowLabel>
        <div style={{ fontSize: 13, color: "var(--navy-500)", margin: "4px 0 12px" }}>
          {specialties
            ? "Elegí un profesional para configurar sus servicios, horarios, excepciones, turnero, coberturas y especialidades."
            : "Elegí un profesional para configurar sus servicios, horarios, excepciones, turnero y coberturas."}
        </div>
        <ul
          aria-label="Profesionales"
          style={{
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 240px), 1fr))",
            gap: 8,
          }}
        >
          {summary.map((p) => {
            const on = p.practitionerId === selectedId;
            const locNames = p.locationIds
              .map((id) => locations.find((l) => l.id === id)?.name)
              .filter(Boolean)
              .join(", ");
            return (
              <li key={p.practitionerId}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    if (!on) void guard(() => setSelectedId(p.practitionerId));
                  }}
                  style={{
                    width: "100%",
                    textAlign: "left",
                    padding: "12px 14px",
                    borderRadius: "var(--r-sm)",
                    border: on ? "2px solid var(--navy-900)" : "1px solid rgba(15,30,51,0.1)",
                    background: on ? "var(--sky-50)" : "var(--card-bg)",
                    cursor: "pointer",
                    color: "inherit",
                    display: "grid",
                    gap: 4,
                    minHeight: 64,
                  }}
                >
                  <span style={{ fontSize: 14, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {p.name}
                  </span>
                  <span className="k-mono" style={{ fontSize: 12, color: "var(--navy-500)" }}>
                    {p.summary || "Sin horario"}
                  </span>
                  {(p.isFallback || (multiLocation && locNames)) && (
                    <span style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
                      {p.isFallback && <Tag tone="soft">Horario del consultorio</Tag>}
                      {multiLocation && locNames && (
                        <span style={{ fontSize: 11, color: "var(--navy-300)" }}>{locNames}</span>
                      )}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </Card>

      {selected && (
        // GA SET-2F: `id` = `#<sub>:<id>` del resumen «Por profesional»: `scrollToConfigHash` baja hasta la ficha.
        <Card id={fichaHash(sub, selected.practitionerId)} style={{ padding: 0, overflow: "hidden", scrollMarginTop: 80 }}>
          <header style={{ padding: "14px 18px 0", borderBottom: "1px solid rgba(15,30,51,0.06)" }}>
            <div className="k-display" style={{ fontSize: 18, fontWeight: 700, minWidth: 0 }}>
              {selected.name}
            </div>
            <div
              role="tablist"
              aria-label={`Configuración de ${selected.name}`}
              className="k-scroll"
              style={{ display: "flex", gap: 4, overflowX: "auto", marginTop: 8 }}
              data-ficha-tabs
            >
              {subTabs.map((t) => {
                const on = sub === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    data-ficha-tab={t.key}
                    onClick={() => {
                      if (!on) void guard(() => setSub(t.key));
                    }}
                    style={{
                      padding: "10px 12px",
                      minHeight: 44,
                      border: "none",
                      borderBottom: on ? "2px solid var(--navy-900)" : "2px solid transparent",
                      background: "transparent",
                      color: on ? "var(--navy-900)" : "var(--navy-500)",
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </header>
          {/* `id` = la sub-pestaña: `?tab=profesionales#horarios` (PATH_HINTS) baja hasta acá. */}
          <div role="tabpanel" id={sub} style={{ padding: 18, scrollMarginTop: 80 }} data-ficha-panel={sub}>
            {/* `key`: al cambiar de profesional cada editor arranca de cero (sin estado del anterior). */}
            {sub === "servicios" && (
              <ServicesEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                onDirtyChange={setSvcDirty}
              />
            )}
            {sub === "horarios" && (
              <ScheduleEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                locations={locations}
                rooms={rooms}
              />
            )}
            {sub === "excepciones" && (
              <ExceptionsEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                locations={locations}
                rooms={rooms}
              />
            )}
            {sub === "turnero" && (
              <div style={{ display: "grid", gap: 0, minWidth: 0 }} data-ficha-turnero>
                {/* C-SET6 / §2.4: el interruptor del turnero de OTRO profesional vive acá (hogar único); el propio, en
                    Mi agenda. Solo con lo delicado (T3d-1g): sin él no se muestra. */}
                {selectedTeam && (
                  <div data-set-home="turnero.profesional" style={{ margin: "0 0 16px", maxWidth: 520 }}>
                    <PublicBookingSwitch
                      key={selected.practitionerId}
                      practitionerId={selected.practitionerId}
                      name={selected.name}
                      enabled={selectedTeam.publicBookingEnabled}
                    />
                  </div>
                )}
                {turnero && (
                  <div style={{ margin: "0 0 16px" }}>
                    <PractitionerTurneroLink
                      key={`link-${selected.practitionerId}`}
                      practitionerId={selected.practitionerId}
                      practitionerName={selected.name}
                      slug={turnero.slug}
                      clinicName={turnero.clinicName}
                      tenantOpen={tenantTurneroOpen}
                      practitionerOn={selected.publicBookingEnabled ?? selectedTeam?.publicBookingEnabled}
                    />
                  </div>
                )}
                {/* CF2 (D-CF2-8): anticipación propia del turnero («Usar la del consultorio» = NULL). */}
                {selected.publicLead && (
                  <PractitionerLeadEditor
                    key={`lead-${selected.practitionerId}`}
                    practitionerId={selected.practitionerId}
                    practitionerName={selected.name}
                    own={selected.publicLead.own}
                    tenant={selected.publicLead.tenant}
                    onDirtyChange={setLeadDirty}
                  />
                )}
                {/* CF2 (D-CF2-9): el titular solo apaga el contacto; prenderlo es del profesional (Mi agenda). */}
                {/* CF3 (PR-U, B): soporte no lo ve; la action lo rechazaría. */}
                {sensitive && !support && selected.leadContactShown && (
                  <PractitionerLeadContactHide
                    key={`lead-contact-${selected.practitionerId}`}
                    practitionerId={selected.practitionerId}
                    practitionerName={selected.name}
                  />
                )}
                {/* CF-U4 (decisiones 1 y 3): «Atiende servicios distintos a la vez» y los intervalos de la agenda y del
                    turnero. */}
                {selected.agendaRules && (
                  <PractitionerAgendaRulesEditor
                    key={`rules-${selected.practitionerId}`}
                    practitionerId={selected.practitionerId}
                    practitionerName={selected.name}
                    rules={selected.agendaRules}
                    onDirtyChange={setRulesDirty}
                  />
                )}
                {selected.bookingCap && (
                  <BookingCapEditor
                    key={`cap-${selected.practitionerId}`}
                    practitionerId={selected.practitionerId}
                    practitionerName={selected.name}
                    cap={selected.bookingCap}
                    onDirtyChange={setCapDirty}
                  />
                )}
              </div>
            )}
            {sub === "cancelaciones" && policyData && (
              <div style={{ display: "grid", gap: 12, minWidth: 0 }} data-ficha-cancelaciones>
                <p style={{ fontSize: 13, color: "var(--navy-500)", margin: 0, lineHeight: 1.45, maxWidth: 640 }}>
                  {FICHA_COPY.policyIntroOther(selected.name)}
                </p>
                {selectedPolicy ? (
                  <PractitionerPolicySection
                    key={selected.practitionerId}
                    row={selectedPolicy}
                    clinic={policyData.clinic}
                    readOnly={support}
                    onDirtyChange={setPolicyDirty}
                  />
                ) : (
                  <div style={{ fontSize: 13, color: "var(--navy-500)" }} data-ficha-cancelaciones-empty>
                    {FICHA_COPY.policyNotListed(selected.name)}
                  </div>
                )}
              </div>
            )}
            {/* CF3 (D-CF3-5): el titular solo apaga el WhatsApp para OS; prenderlo es del profesional (Mi agenda). */}
            {sub === "coberturas" && sensitive && !support && selected.insuredContactShown && (
              <PractitionerInsuredContactHide
                key={`insured-${selected.practitionerId}`}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
              />
            )}
            {sub === "coberturas" && (
              <PayersEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                onDirtyChange={setPayDirty}
              />
            )}
            {sub === "especialidades" && specialties && (
              <SpecialtiesEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                catalog={specialties.catalog}
                initial={specialties.byPractitioner[selected.practitionerId] ?? []}
                readOnly={support}
                onDirtyChange={setSpeDirty}
              />
            )}
            {sub === "reparto" && sensitive && (
              <RevenueShareEditor
                key={selected.practitionerId}
                practitionerId={selected.practitionerId}
                practitionerName={selected.name}
                readOnly={support}
                onDirtyChange={setShareDirty}
              />
            )}
          </div>
        </Card>
      )}
    </div>
  );
}

const CAP_SAVE_KEY = "cap";

const CAP_MODE_LABEL: Record<BookingCapMode, string> = {
  INHERIT: "Usar el del consultorio",
  NONE: "Sin tope",
  CUSTOM: "Propio",
};

/**
 * Tope de turnos del profesional (T3e-2c). Tres opciones en radio (no un select: «Propio» abre dos campos y se tiene
 * que ver qué hay en cada una sin abrir nada). La validación es la del server (`parsePractitionerBookingCap`).
 */
export function BookingCapEditor({
  practitionerId,
  practitionerName,
  cap,
  onDirtyChange,
}: {
  practitionerId: string;
  practitionerName: string;
  cap: PractitionerBookingCapView;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  // CF5-R (§32): el guardado pasa por `useSaveAction` (un throw ya no llega al error boundary) y el pie es `InlineSave`
  // («Sin cambios / Guardando… / Guardado ✓», sin toast: §1d). El error de validación local y el del server, abajo.
  const save = useSaveAction({ errorTo: "inline" });
  const pending = save.busy;
  const [mode, setMode] = useState<BookingCapMode>(cap.mode);
  const [count, setCount] = useState(cap.count == null ? "" : String(cap.count));
  const [interval, setIntervalMin] = useState(String(cap.intervalMin ?? cap.tenant?.intervalMin ?? 15));
  const [localErr, setLocalErr] = useState<string | null>(null);
  const errMsg = localErr ?? save.error;
  // Lo guardado (se mueve al guardar; la action revalida y el loader trae lo mismo).
  const [saved, setSaved] = useState(cap);

  const dirty =
    mode !== saved.mode ||
    (mode === "CUSTOM" && (count.trim() !== String(saved.count ?? "") || interval !== String(saved.intervalMin ?? "")));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const inherited = `${CAP_MODE_LABEL.INHERIT} (${cap.tenant ? bookingCapLabel(cap.tenant) : "hoy, sin tope"})`;
  const group = `cap-${practitionerId}`;

  const edited = () => {
    save.markEdited(CAP_SAVE_KEY);
    save.clearError();
    setLocalErr(null);
  };

  const submit = async () => {
    if (save.busy || !dirty) return;
    setLocalErr(null);
    const input = { mode, count: count.trim() === "" ? null : Number(count), intervalMin: Number(interval) };
    const parsed = parsePractitionerBookingCap(input);
    if (!parsed.ok) {
      setLocalErr(parsed.error);
      return;
    }
    const out = await save.run(() => setPractitionerBookingCap(practitionerId, input), { key: CAP_SAVE_KEY });
    if (out.kind !== "ok") return;
    setSaved({
      ...saved,
      mode: parsed.data.bookingCapMode,
      count: parsed.data.bookingCapCount,
      intervalMin: parsed.data.bookingCapIntervalMin,
    });
  };

  return (
    <fieldset
      data-booking-cap-editor
      style={{
        border: "1px solid rgba(15,30,51,0.08)",
        borderRadius: "var(--r-sm)",
        padding: 14,
        margin: "0 0 16px",
        display: "grid",
        gap: 10,
      }}
    >
      <legend style={{ fontSize: 13, fontWeight: 700, padding: "0 4px" }}>Tope de turnos de {practitionerName}</legend>
      <div style={{ fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 }}>
        Cuántos turnos pueden empezar en el mismo intervalo. Pasado el tope, el turno se carga como sobreturno si lo
        confirmás.
      </div>
      <div role="radiogroup" aria-label={`Tope de turnos de ${practitionerName}`} style={{ display: "grid", gap: 8 }}>
        {/* T3-Z B4: toda la fila (label) es el área táctil del radio: 44 px como el resto de los controles táctiles. */}
        {(["INHERIT", "NONE", "CUSTOM"] as const).map((m) => (
          <label key={m} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13, minHeight: 44 }}>
            <input
              type="radio"
              name={group}
              value={m}
              checked={mode === m}
              onChange={() => {
                setMode(m);
                edited();
              }}
              disabled={pending}
            />
            <span>{m === "INHERIT" ? inherited : m === "CUSTOM" ? `${CAP_MODE_LABEL.CUSTOM}:` : CAP_MODE_LABEL[m]}</span>
            {m === "CUSTOM" && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <input
                  type="number"
                  inputMode="numeric"
                  min={INTERVAL_CAP_COUNT_MIN}
                  max={INTERVAL_CAP_COUNT_MAX}
                  step={1}
                  value={count}
                  onChange={(e) => {
                    setCount(e.target.value);
                    setMode("CUSTOM");
                    edited();
                  }}
                  disabled={pending}
                  aria-label={`Máximo de turnos de ${practitionerName}`}
                  style={{
                    width: 64,
                    minHeight: 36,
                    padding: "6px 8px",
                    borderRadius: 8,
                    border: "1px solid rgba(15,30,51,0.12)",
                    font: "inherit",
                  }}
                />
                <span>cada</span>
                <select
                  value={interval}
                  onChange={(e) => {
                    setIntervalMin(e.target.value);
                    setMode("CUSTOM");
                    edited();
                  }}
                  disabled={pending}
                  aria-label={`Intervalo del tope de ${practitionerName}`}
                  style={{
                    minHeight: 36,
                    padding: "6px 8px",
                    borderRadius: 8,
                    border: "1px solid rgba(15,30,51,0.12)",
                    font: "inherit",
                    background: "var(--card-bg)",
                  }}
                >
                  {INTERVAL_CAP_MINUTES.map((x) => (
                    <option key={x} value={x}>
                      {x} min
                    </option>
                  ))}
                </select>
              </span>
            )}
          </label>
        ))}
      </div>
      <InlineSave
        dirty={dirty}
        busy={save.isBusy(CAP_SAVE_KEY)}
        justSaved={save.justSaved(CAP_SAVE_KEY)}
        label="Guardar tope"
        onSave={() => void submit()}
        error={errMsg}
      />
    </fieldset>
  );
}

/** CF3 (D-CF3-12): copy del link del turnero en la ficha del profesional. */
export const TURNERO_LINK_COPY = {
  title: "Link directo a su turnero",
  hint: "Quien entra con este link ve solo los turnos de este profesional.",
  // CF5-R (E5): sin «Configuración › General». El dónde va aparte (`tenantOffWhere` + link a «Turnero y portal», abajo
  // del motivo; hasta GA SET-1 era General).
  tenantOff: "El consultorio tiene los turnos online apagados.",
  tenantOffWhere: "Se prenden en",
  practitionerOff: (name: string) => `Prendé «Aparece en el turnero online» de ${name} para que el link funcione.`,
  copy: "Copiar",
  whatsapp: "Compartir por WhatsApp",
} as const;

export type PractitionerTurneroLinkState = {
  /** Absoluto con `origin`; relativo mientras no se conoce (primer render, server). */
  url: string;
  /** null = se puede usar; si no, el motivo (se muestra y deshabilita Copiar/WhatsApp). */
  disabledReason: string | null;
  /** `wa.me/?text=` sin destinatario (WhatsApp pide elegir el contacto); null si está deshabilitado o sin origin. */
  whatsappHref: string | null;
};

/**
 * CF3 (D-CF3-12): estado del link. Puro (testeado). El consultorio apagado gana sobre el switch del profesional: si el
 * turnero no existe, prender al profesional no alcanza. `practitionerOn` undefined = no se sabe (no se afirma).
 */
export function practitionerTurneroLink(input: {
  origin: string;
  slug: string;
  practitionerId: string;
  practitionerName: string;
  clinicName: string;
  tenantOpen: boolean;
  practitionerOn: boolean | undefined;
}): PractitionerTurneroLinkState {
  const url = `${input.origin}${bookingHref(input.slug, input.practitionerId)}`;
  const disabledReason = !input.tenantOpen
    ? TURNERO_LINK_COPY.tenantOff
    : input.practitionerOn === false
      ? TURNERO_LINK_COPY.practitionerOff(input.practitionerName)
      : null;
  const whatsappHref =
    disabledReason || !input.origin
      ? null
      : whatsAppShareUrl(
          turneroInviteText({ clinicName: input.clinicName, practitionerName: input.practitionerName, url }),
          null
        );
  return { url, disabledReason, whatsappHref };
}

function PractitionerTurneroLink({
  practitionerId,
  practitionerName,
  slug,
  clinicName,
  tenantOpen,
  practitionerOn,
}: {
  practitionerId: string;
  practitionerName: string;
  slug: string;
  clinicName: string;
  tenantOpen: boolean;
  practitionerOn: boolean | undefined;
}) {
  const toast = useToast();
  // El origin solo existe en el cliente: el server (y el primer render) muestran el link relativo, sin acciones.
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const st = practitionerTurneroLink({ origin, slug, practitionerId, practitionerName, clinicName, tenantOpen, practitionerOn });
  const usable = !st.disabledReason && !!origin;
  const reasonId = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(st.url);
      toast.success("Link copiado");
    } catch {
      toast.error("No se pudo copiar", { description: "Seleccioná el link y copialo a mano." });
    }
  };

  return (
    <div data-turnero-link style={{ display: "grid", gap: 6, marginTop: 10 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "var(--navy-700)" }}>{TURNERO_LINK_COPY.title}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input
          readOnly
          value={st.url}
          aria-label={`${TURNERO_LINK_COPY.title} de ${practitionerName}`}
          aria-disabled={!!st.disabledReason}
          aria-describedby={reasonId}
          onFocus={(e) => e.currentTarget.select()}
          style={{
            flex: "1 1 240px",
            minWidth: 0,
            minHeight: 36,
            padding: "6px 10px",
            borderRadius: 8,
            border: "1px solid rgba(15,30,51,0.12)",
            background: st.disabledReason ? "rgba(15,30,51,0.04)" : "var(--card-bg)",
            // CF3 ZF3: `--navy-300` sobre el gris no llegaba a AA (≈4:1 a 12 px); `--navy-500` sí.
            color: st.disabledReason ? "var(--navy-500)" : "var(--navy-900)",
            fontSize: 12,
            fontFamily: "var(--font-mono)",
          }}
        />
        <Button type="button" variant="ghost" onClick={() => void copy()} disabled={!usable}>
          {TURNERO_LINK_COPY.copy}
        </Button>
        {usable && st.whatsappHref ? (
          <a className={buttonClassName({ variant: "ghost" })} href={st.whatsappHref} target="_blank" rel="noopener noreferrer">
            {TURNERO_LINK_COPY.whatsapp}
          </a>
        ) : (
          <Button type="button" variant="ghost" disabled>
            {TURNERO_LINK_COPY.whatsapp}
          </Button>
        )}
      </div>
      {/* CF3 ZF3: el motivo (turnero apagado, profesional sin turnos online) no es un error: navy como en «Mi agenda»
          (`mi-agenda-panel.tsx`), no `--danger-fg`. */}
      <div
        id={reasonId}
        role={st.disabledReason ? "note" : undefined}
        data-turnero-link-reason={st.disabledReason ? "" : undefined}
        style={{ fontSize: 12, lineHeight: 1.45, color: st.disabledReason ? "var(--navy-700)" : "var(--navy-500)", fontWeight: st.disabledReason ? 600 : undefined }}
      >
        {st.disabledReason ?? TURNERO_LINK_COPY.hint}
        {!tenantOpen && (
          <>
            {" "}
            {/* GA C7 INT-1: el interruptor de los turnos online se mudó de General a «Turnero y portal» (§2.4
                `turnero.consultorio`); el link a General ya no llevaba al control. */}
            {TURNERO_LINK_COPY.tenantOffWhere} <PathHintLink hint={PATH_HINTS.turnero} />.
          </>
        )}
      </div>
    </div>
  );
}

/**
 * CF3 (D-CF3-5): el titular (`tenant.sensitive`) APAGA el WhatsApp para pacientes con obra social de otro profesional.
 * Nunca lo prende: mostrarlo requiere el consentimiento del profesional (Mi agenda). Mismo patrón que
 * `PractitionerLeadContactHide`; la barrera es la action.
 */
export function PractitionerInsuredContactHide({
  practitionerId,
  practitionerName,
}: {
  practitionerId: string;
  practitionerName: string;
}) {
  const confirm = useConfirm();
  // CF5-R (§32): pasa por `useSaveAction` (un throw no llega al error boundary). Ocultar = toast (§1d: la fila se va).
  const save = useSaveAction({ errorTo: "toast", errorTitle: "No pudimos ocultar el WhatsApp" });
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  const hide = async () => {
    if (save.busy) return;
    const ok = await confirm({
      title: `¿Ocultar el WhatsApp de ${practitionerName} para obras sociales?`,
      // CF5-R (E5): sin «Configuración › Mi agenda». El titular no puede abrir la «Mi agenda» de otro: texto, sin link.
      message: `Los pacientes con obra social dejan de ver su WhatsApp en el turnero. Volver a mostrarlo lo decide ${practitionerName} desde ${pathHintText(PATH_HINTS["mi-agenda"])}.`,
      tone: "danger",
      confirmLabel: "Ocultar",
      cancelLabel: "Cancelar",
    });
    if (!ok) return;
    const out = await save.run(() => hidePractitionerInsuredContact(practitionerId), {
      key: "hide",
      success: `Ocultaste el WhatsApp de ${practitionerName} para obras sociales`,
    });
    if (out.kind === "ok") setHidden(true);
  };

  return (
    <div
      data-insured-contact-hide
      style={{
        border: "1px solid rgba(15,30,51,0.08)",
        borderRadius: "var(--r-sm)",
        padding: 14,
        margin: "0 0 16px",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <span style={{ fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45, flex: "1 1 240px" }}>
        {practitionerName} muestra su WhatsApp en el turnero a los pacientes con obra social, para que consulten su
        cobertura.
      </span>
      <Button type="button" variant="ghost" onClick={() => void hide()} busy={save.isBusy("hide")} busyText="Ocultando…">
        Ocultar su WhatsApp para obras sociales
      </Button>
    </div>
  );
}
