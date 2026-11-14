"use client";

/**
 * CF2 (§29, T-U1; brief T.C «Pestaña Mi agenda») — pestaña «Mi agenda» de Configuración: lo PERSONAL de cada profesional. Mismo
 * gate que «Mis fichas» (lo decide el loader: `miAgenda` null = sin pestaña). Todo es del profesional del actor: las
 * actions toman el profesional de la sesión, nunca de un id del input (salvo el turnero, la anticipación, los servicios,
 * la semana y las excepciones, que también edita Configuración › Profesionales con su permiso; AU-S decide «propio o
 * permiso» en el server con `assertSelfOrScheduleConfigure`).
 *
 * CF3 (§30, D-CF3-13): pasa a ser la configuración COMPLETA del profesional y su pestaña inicial sin «Configuración»
 * (`initialConfigTab`). CF4 (§31.4 punto 3, decisión de Martin del 09-nov): «Servicios y precios» vuelve a ser la
 * PRIMERA sección (PH-U1 había subido foto y matrícula arriba y el profesional no encontraba «Nuevo servicio»). Orden:
 *   1. «Servicios y precios»: `ServicesEditor` con `scope="self"` (AU-U1: precio propio, «Nuevo servicio»).
 *   2. «Días y horarios»: `ScheduleEditor` (el mismo de Profesionales, sin tocarlo).
 *   3. «Vacaciones y días especiales»: `ExceptionsEditor` (ídem).
 *      Los dos necesitan sedes y salas: con «Configuración» llegan del loader (`agendaCatalog`); sin ella el loader
 *      no las lee (`g.tenantAdmin`) y se piden acá al montar (`listLocations` = `agenda.viewAll`, que el Profesional
 *      tiene; `listRooms` sin archivadas = cualquier miembro). Así el loader no suma sentencias (pf2-config-budget).
 *   4. «Turnero online»: switch propio, link propio (D-CF3-12: «Copiar» y «Compartir por WhatsApp», deshabilitado con
 *      el motivo si falta el turnero del consultorio o el propio), «Mostrar mi precio» (D-CF3-3), anticipación, el
 *      contacto «Si te piden un turno antes» (D-CF2-9) y el WhatsApp para pacientes con obra social (D-CF3-5). Este
 *      último va DESPUÉS del contacto y no antes (el orden del brief) porque usa el MISMO número guardado ahí: prenderlo
 *      sin número es un error que el usuario no puede resolver sin bajar.
 *   4b. BC3 AUS-U3 «Cancelaciones, seña y cargo por ausencia» (C-AUS1, decisión 33): sus plazos para cancelar y
 *      reprogramar desde la app, su seña y su cargo por ausencia, cada uno con «Usar la del consultorio», más «Así lo ve
 *      el paciente» (`PractitionerPolicySection`, chunk diferido). Solo si el loader manda `bookingPolicy`.
 *   5. «Avisos»: UNA línea con el link a Configuración › «Avisos» (CF4, D-CF4-5). El mail y la notificación de
 *      turnos online y «Este dispositivo» se mudaron a esa pestaña (`avisos-panel.tsx`), junto con los avisos nuevos.
 *   6. «Tu perfil» (al final desde CF4): «Tu foto» (CF3b PH-U1, M24, `PhotoSection`) y «Matrícula» de la PERSONA (CF3b
 *      CT-L, M23, `LicenseSection`, opcional; la ve el Titular en Usuarios antes de dar «Co-titular»). Son datos de la
 *      cuenta, no de cómo se atiende: van juntos y después de la agenda. La matrícula va también con el consultorio en
 *      modo lectura (no es un dato del consultorio; ver la cabecera de `license-section.tsx`).
 *
 * Bundle (techo de `/configuracion`): el panel ya es un chunk diferido; los tres editores pesados son además
 * `next/dynamic` propios (los mismos chunks que usa Profesionales: no se duplica código).
 */
import { useCallback, useEffect, useId, useState, useTransition } from "react";
import dynamic from "next/dynamic";
import { Card } from "@/components/ui/card";
import { Button, buttonClassName } from "@/components/ui/button";
import { SaveButton } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { FormField } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { SkelForm } from "@/components/ui/skeleton";
import { WhatsAppIcon } from "@/components/ui/brand-icons";
import {
  setOwnInsuredContact,
  setOwnLeadContact,
  setOwnShowPublicPrice,
} from "@/lib/practitioner-self-settings";
import { listLocations } from "@/lib/locations";
import { listRooms } from "@/lib/rooms";
import { LEAD_CONTACT_CONSENT_COPY } from "@/lib/public-lead-contact";
import type { ConfiguracionMiAgendaData } from "@/lib/configuracion-page-loader";
import type { LocationRow } from "@/lib/locations-schemas";
import type { RoomCatalogEntry } from "@/lib/schedule-editor-state";
import { OWN_TURNERO_OFF_HINT, PublicBookingSwitch } from "./practitioners/public-booking-switch";
import { PractitionerLeadEditor } from "./practitioners/lead-editor";
import { LicenseSection } from "./license-section";
import { PhotoSection } from "./photo-section";
import { USER_LICENSE_COPY as LICENSE_COPY } from "@/lib/user-license-logic";
import {
  AVISOS_TAB_HREF,
  BOOKING_POLICY_UI_COPY as POLICY_COPY,
  MI_AGENDA_COPY as COPY,
  PHOTO_COPY,
  insuredContactUiOf,
  insuredErrorOf,
  leadContactDirty,
  leadContactDraftOf,
  leadContactNeedsConsent,
  leadContactSavedOf,
  leadFieldErrorsOf,
  ownBookingLinkOf,
  ownBookingWhatsAppHref,
  scrollToHashSection,
  validateLeadContactDraft,
  type LeadContactDraft,
  type LeadContactErrors,
  type LeadContactSaved,
} from "./mi-agenda-logic";
import { ErrorBox } from "../controls";
import styles from "../configuracion.module.css";

function SectionSkeleton() {
  return (
    <div aria-busy="true" style={{ minHeight: 160 }}>
      <SkelForm fields={2} />
    </div>
  );
}
// Opciones como literal en cada llamada (el transform de Next lo pide). Los mismos módulos que importa Profesionales.
const ServicesEditor = dynamic(() => import("./practitioners/services-editor").then((m) => m.ServicesEditor), {
  loading: SectionSkeleton,
});
const ScheduleEditor = dynamic(() => import("./practitioners/schedule-editor").then((m) => m.ScheduleEditor), {
  loading: SectionSkeleton,
});
const ExceptionsEditor = dynamic(() => import("./practitioners/exceptions-editor").then((m) => m.ExceptionsEditor), {
  loading: SectionSkeleton,
});
// BC3 AUS-U3: plazos, seña y cargo por ausencia propios.
const PractitionerPolicySection = dynamic(
  () => import("./practitioner-policy-editor").then((m) => m.PractitionerPolicySection),
  { loading: SectionSkeleton }
);

const intro: React.CSSProperties = { fontSize: 13, color: "var(--navy-500)", margin: "6px 0 0", lineHeight: 1.45, maxWidth: 640 };
const hintStyle: React.CSSProperties = { fontSize: 11.5, color: "var(--navy-500)", lineHeight: 1.4 };
const rowLabel: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: "var(--navy-900)" };
const subTitle: React.CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--navy-900)", margin: 0 };
const divider: React.CSSProperties = { borderTop: "1px solid rgba(15,30,51,0.08)", paddingTop: 14, display: "grid", gap: 4 };
/**
 * ZB-11: la fila del Switch es un `<label>` que envuelve el botón y el texto (asociación implícita: el `<button>` es
 * etiquetable), así un clic en el texto lo cambia como en cualquier casilla. El `Switch` del design system no recibe
 * `id`, por eso no `htmlFor`. Deshabilitado, el clic en el texto no hace nada (el botón no recibe el click).
 */
const switchRow = (disabled: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 10,
  cursor: disabled ? "default" : "pointer",
});

const personRow: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))",
  gap: 14,
  minWidth: 0,
};

/** Sedes y salas para los editores de semana y excepciones. */
export type MiAgendaCatalog = { locations: LocationRow[]; rooms: ReadonlyArray<RoomCatalogEntry> };

function Section({ id, title, introText, children }: { id: string; title: string; introText: string; children: React.ReactNode }) {
  return (
    // CF4: `id` real para que `?tab=mi-agenda#servicios` (aviso «sin servicios» de la agenda, sesión NAV) baje a la
    // sección. `scrollMarginTop` deja la sección debajo de la barra superior fija.
    <Card id={id} style={{ padding: 20, display: "grid", gap: 14, minWidth: 0, scrollMarginTop: 80 }} data-mi-agenda-section={id}>
      <div>
        <EyebrowLabel as="h2">{title}</EyebrowLabel>
        <p style={intro}>{introText}</p>
      </div>
      {children}
    </Card>
  );
}

export function MiAgendaPanel({
  data,
  readOnly = false,
  onDirtyChange,
  clinicName = "",
  agendaCatalog = null,
  onGoToAvisos,
}: {
  data: ConfiguracionMiAgendaData;
  /** Consultorio en modo lectura: se ve todo, no se guarda (las actions lo rechazan igual). */
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** CF3 (D-CF3-12): para el texto de «Compartir por WhatsApp» («… en {consultorio}: link»). */
  clinicName?: string;
  /** CF3: sedes y salas del loader (quien tiene «Configuración»); null = se piden al montar. */
  agendaCatalog?: MiAgendaCatalog | null;
  /**
   * CF4 PNU: cambia a la pestaña «Avisos» sin recargar (con el dirty-guard del padre). Ausente = el link navega a
   * `?tab=avisos` (la página arma la pestaña de nuevo).
   */
  onGoToAvisos?: () => void;
}) {
  // Formularios en línea con dirty propio (servicios, anticipación, contacto): al padre sube el OR.
  const [servicesDirty, setServicesDirty] = useState(false);
  const [leadDirty, setLeadDirty] = useState(false);
  const [contactDirty, setContactDirty] = useState(false);
  const [licenseDirty, setLicenseDirty] = useState(false);
  const [policyDirty, setPolicyDirty] = useState(false);
  const dirty = servicesDirty || leadDirty || contactDirty || licenseDirty || policyDirty;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  // CF4 ZF2 (ZB-7): `?tab=mi-agenda#servicios` (aviso «sin servicios» de la agenda) no bajaba: este panel es
  // `dynamic()` y cuando el navegador resolvía el ancla el `id` todavía no existía. Al montar, el panel lo resuelve.
  useEffect(() => {
    scrollToHashSection(window.location.hash, (id) => document.getElementById(id));
  }, []);
  const catalog = useAgendaCatalog(agendaCatalog);

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
      <Section id="servicios" title={COPY.sectionServices} introText={COPY.servicesIntro}>
        <ServicesEditor
          practitionerId={data.practitionerId}
          practitionerName={data.name}
          scope="self"
          onDirtyChange={setServicesDirty}
        />
      </Section>

      <Section id="horarios" title={COPY.sectionWeek} introText={COPY.weekIntro}>
        <CatalogGate catalog={catalog}>
          {(c) => (
            <ScheduleEditor
              practitionerId={data.practitionerId}
              practitionerName={data.name}
              locations={c.locations}
              rooms={c.rooms}
              hideIntro
            />
          )}
        </CatalogGate>
      </Section>

      <Section id="excepciones" title={COPY.sectionExceptions} introText={COPY.exceptionsIntro}>
        <CatalogGate catalog={catalog}>
          {(c) => (
            <ExceptionsEditor
              practitionerId={data.practitionerId}
              practitionerName={data.name}
              locations={c.locations}
              rooms={c.rooms}
              hideIntro
            />
          )}
        </CatalogGate>
      </Section>

      <Section id="turnero" title={COPY.cardTurnero} introText={COPY.turneroIntro}>
        <PublicBookingSwitch
          practitionerId={data.practitionerId}
          name={data.name}
          enabled={data.publicBookingEnabled}
          tenantOpen={data.tenantPublicBookingEnabled}
          offHint={OWN_TURNERO_OFF_HINT}
        />
        <OwnBookingLink data={data} clinicName={clinicName} />
        <ShowPriceSwitch data={data} readOnly={readOnly} />
        <PractitionerLeadEditor
          practitionerId={data.practitionerId}
          practitionerName={data.name}
          own={data.publicMinLeadMinutes}
          tenant={data.tenantPublicMinLeadMinutes}
          self
          onDirtyChange={setLeadDirty}
        />
        <div style={divider}>
          <h3 style={subTitle}>{COPY.cardLeadContact}</h3>
          <p style={{ ...intro, margin: 0 }}>{COPY.leadContactIntro}</p>
          <LeadContactForm data={data} readOnly={readOnly} onDirtyChange={setContactDirty} />
        </div>
        <InsuredContactSwitch data={data} readOnly={readOnly} />
      </Section>

      {data.bookingPolicy && (
        <Section id="cancelaciones" title={POLICY_COPY.sectionTitle} introText={POLICY_COPY.sectionIntroSelf}>
          <PractitionerPolicySection
            row={data.bookingPolicy.own}
            clinic={data.bookingPolicy.clinic}
            self
            readOnly={readOnly}
            onDirtyChange={setPolicyDirty}
          />
        </Section>
      )}

      <AvisosLine onGoToAvisos={onGoToAvisos} />

      {/* CF4: «Tu perfil» al final. Foto y matrícula lado a lado desde ~900 px; abajo de eso (mobile 390) una sobre
          otra (PH-U1). `min(100%, …)` evita que la columna mínima desborde a 320. */}
      <Card style={{ padding: 20, display: "grid", gap: 14, minWidth: 0 }} data-mi-agenda-section="perfil">
        <div>
          <EyebrowLabel as="h2">{COPY.sectionProfile}</EyebrowLabel>
          <p style={intro}>{COPY.profileIntro}</p>
        </div>
        <div style={personRow}>
          <div style={{ display: "grid", gap: 10, minWidth: 0 }} data-mi-agenda-subsection="foto">
            <div>
              <h3 style={subTitle}>{PHOTO_COPY.section}</h3>
              <p style={{ ...intro, margin: "4px 0 0" }}>{PHOTO_COPY.intro}</p>
            </div>
            <PhotoSection initial={data.photo} name={data.name} readOnly={readOnly} />
          </div>
          <div style={{ display: "grid", gap: 10, minWidth: 0 }} data-mi-agenda-subsection="matricula">
            <div>
              <h3 style={subTitle}>{LICENSE_COPY.section}</h3>
              <p style={{ ...intro, margin: "4px 0 0" }}>{LICENSE_COPY.intro}</p>
            </div>
            <LicenseSection initial={data.license} onDirtyChange={setLicenseDirty} />
          </div>
        </div>
      </Card>
    </div>
  );
}

type CatalogState = { catalog: MiAgendaCatalog | null; error: string | null; retry: () => void };

/** Sedes y salas: las del loader si llegaron; si no, una lectura al montar (compartida por semana y excepciones). */
function useAgendaCatalog(initial: MiAgendaCatalog | null): CatalogState {
  const [catalog, setCatalog] = useState<MiAgendaCatalog | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const fromLoader = initial !== null;
  // Con «Configuración», el árbol nuevo (una sede creada en otra pestaña) manda.
  useEffect(() => {
    if (initial) setCatalog(initial);
  }, [initial]);
  useEffect(() => {
    if (fromLoader) return;
    let cancelled = false;
    setError(null);
    (async () => {
      try {
        // Archivadas incluidas: una franja vieja en una sede archivada se sigue rotulando. Salas solo activas (las
        // archivadas piden `schedule.configure`): una franja con sala archivada se ve sin el nombre de la sala.
        const [locations, rooms] = await Promise.all([listLocations({ includeArchived: true }), listRooms({})]);
        if (!cancelled) setCatalog({ locations, rooms });
      } catch {
        if (!cancelled) setError(COPY.catalogError);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fromLoader, attempt]);
  return { catalog, error, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

function CatalogGate({ catalog, children }: { catalog: CatalogState; children: (c: MiAgendaCatalog) => React.ReactNode }) {
  if (catalog.catalog) return <>{children(catalog.catalog)}</>;
  if (catalog.error) {
    return (
      <div style={{ display: "grid", gap: 8, justifyItems: "start" }}>
        <ErrorBox>{catalog.error}</ErrorBox>
        <Button type="button" variant="ghost" size="sm" onClick={catalog.retry}>
          {COPY.retry}
        </Button>
      </div>
    );
  }
  return (
    <div aria-busy="true" style={hintStyle}>
      {COPY.catalogLoading}
    </div>
  );
}

/**
 * D-CF3-12: «Tu link para sacar turno». El origin solo existe en el browser: el SSR pinta la ruta relativa y se
 * completa al montar (mismo criterio que el link del consultorio en General). Estado honesto: si el link llevaría a un
 * turnero que no lo muestra, se ve deshabilitado y dice qué falta. Sin QR (sería una librería nueva).
 */
function OwnBookingLink({ data, clinicName }: { data: ConfiguracionMiAgendaData; clinicName: string }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const reasonId = useId();
  useEffect(() => setOrigin(window.location.origin), []);
  const link = ownBookingLinkOf(data, origin);
  const waHref = ownBookingWhatsAppHref(clinicName, data.name, link.url);

  const copy = () => {
    if (!link.enabled) return;
    const done = (r: "ok" | "fail") => {
      setCopied(r);
      if (r === "ok") window.setTimeout(() => setCopied(null), 2000);
    };
    try {
      navigator.clipboard.writeText(link.url).then(
        () => done("ok"),
        () => done("fail")
      );
    } catch {
      done("fail");
    }
  };

  return (
    <div style={divider} data-own-booking-link={link.enabled ? "on" : "off"}>
      <span style={rowLabel}>{COPY.linkTitle}</span>
      <div style={hintStyle}>{COPY.linkHint}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 4, minWidth: 0 }}>
        <input
          className="k-input"
          readOnly
          value={link.url}
          aria-label={COPY.linkTitle}
          aria-describedby={link.reason ? reasonId : undefined}
          disabled={!link.enabled}
          onFocus={(e) => e.currentTarget.select()}
          style={{ flex: "1 1 220px", minWidth: 0, fontSize: 13 }}
        />
        {/* MB2-CFG (R-MB-20): los dos botones van juntos y no se separan (antes, a 360, «Copiar» y «Compartir por
            WhatsApp» quedaban cada uno en su fila). En el celular el rótulo visible es «WhatsApp» (`.shareLong`); el
            nombre accesible sigue completo. */}
        <div style={{ display: "flex", gap: 8, flexWrap: "nowrap", alignItems: "center" }}>
          <Button type="button" variant="ghost" size="sm" onClick={copy} disabled={!link.enabled}>
            {copied === "ok" ? COPY.copied : COPY.copy}
          </Button>
          {link.enabled ? (
            <a
              className={buttonClassName({ variant: "ghost", size: "sm" })}
              href={waHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={COPY.shareWhatsApp}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
            >
              <WhatsAppIcon size={16} brand />
              <ShareLabel />
            </a>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled
              aria-label={COPY.shareWhatsApp}
              style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
            >
              <WhatsAppIcon size={16} />
              <ShareLabel />
            </Button>
          )}
        </div>
      </div>
      {link.reason && (
        <div id={reasonId} data-own-booking-link-reason style={{ ...hintStyle, color: "var(--navy-700)", fontWeight: 600 }}>
          {link.reason}
        </div>
      )}
      {copied === "fail" && (
        <div role="alert" style={{ ...hintStyle, color: "var(--danger-fg)" }}>
          {COPY.copyFailed}
        </div>
      )}
    </div>
  );
}

/** «Compartir por WhatsApp» con el «Compartir por » plegable < 480 (`.shareLong`). */
function ShareLabel() {
  const word = "WhatsApp";
  const long = COPY.shareWhatsApp.endsWith(word) ? COPY.shareWhatsApp.slice(0, -word.length) : "";
  return long ? (
    <>
      <span className={styles.shareLong}>{long}</span>
      {word}
    </>
  ) : (
    <>{COPY.shareWhatsApp}</>
  );
}

/** D-CF3-3: se guarda al tocar (como el switch del turnero); optimista con vuelta atrás si el server lo rechaza. */
function ShowPriceSwitch({ data, readOnly }: { data: ConfiguracionMiAgendaData; readOnly: boolean }) {
  const [on, setOn] = useState(data.showPublicPrice);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const hintId = useId();
  useEffect(() => setOn(data.showPublicPrice), [data.showPublicPrice]);
  const toggle = () => {
    const prev = on;
    const next = !on;
    setOn(next);
    setError(null);
    start(async () => {
      try {
        const r = await setOwnShowPublicPrice(next);
        if (!r.ok) {
          setOn(prev);
          setError(r.error);
        }
      } catch {
        setOn(prev);
        setError(COPY.network);
      }
    });
  };
  return (
    <div style={{ display: "grid", gap: 4 }}>
      <label style={switchRow(readOnly || pending)}>
        <Switch on={on} onChange={toggle} disabled={readOnly || pending} aria-label={COPY.priceLabel} aria-describedby={hintId} />
        <span style={rowLabel}>{COPY.priceLabel}</span>
      </label>
      <div id={hintId} style={hintStyle}>
        {on ? COPY.priceHintOn : COPY.priceHintOff}
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

/**
 * D-CF3-5: «Mostrar mi WhatsApp a pacientes con obra social». Usa el número GUARDADO en «Si te piden un turno antes»
 * (el server lo lee de la base). Prenderlo pide el consentimiento v2 (cubre los dos usos): sin ninguno sellado, la
 * casilla aparece antes de llamar; con uno v1 (CF2, solo hablaba del contacto en la anticipación) lo pide el server y
 * recién ahí aparece. Apagar es directo.
 */
function InsuredContactSwitch({ data, readOnly }: { data: ConfiguracionMiAgendaData; readOnly: boolean }) {
  const ui = insuredContactUiOf(data);
  const [on, setOn] = useState(data.showContactForInsured);
  const [askConsent, setAskConsent] = useState(false);
  const [accept, setAccept] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const hintId = useId();
  const consentId = useId();
  // El server manda (p. ej. borrar el número apaga este switch, AU-C).
  useEffect(() => setOn(data.showContactForInsured), [data.showContactForInsured]);

  const write = (show: boolean, acceptConsent: boolean) => {
    const prev = on;
    setError(null);
    start(async () => {
      try {
        const r = await setOwnInsuredContact(show, acceptConsent ? { acceptConsent: true } : {});
        if (!r.ok) {
          setOn(prev);
          const e = insuredErrorOf(r);
          if (e.needsConsent) setAskConsent(true);
          setError(e.error);
          return;
        }
        setOn(r.data.showContactForInsured);
        setAskConsent(false);
        setAccept(false);
      } catch {
        setOn(prev);
        setError(COPY.network);
      }
    });
  };

  const toggle = () => {
    if (on) {
      setOn(false);
      write(false, false);
      return;
    }
    if (!ui.canEnable) {
      setError(COPY.insuredNeedsPhone);
      return;
    }
    if (ui.needsConsentUpfront) {
      setAskConsent(true);
      return;
    }
    setOn(true);
    write(true, false);
  };

  const disabled = readOnly || pending;
  return (
    <div style={divider}>
      <label style={switchRow(disabled)}>
        <Switch
          on={on}
          onChange={toggle}
          disabled={disabled}
          aria-label={COPY.insuredLabel}
          aria-describedby={hintId}
        />
        <span style={rowLabel}>{COPY.insuredLabel}</span>
      </label>
      <div id={hintId} style={hintStyle}>
        {on ? COPY.insuredHintOn : ui.canEnable ? COPY.insuredHintOff : COPY.insuredNeedsPhone}
      </div>
      {askConsent && !on && (
        <div style={{ display: "grid", gap: 8, marginTop: 6 }}>
          <label
            htmlFor={consentId}
            style={{
              display: "flex",
              gap: 10,
              alignItems: "flex-start",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(15,30,51,0.08)",
              background: "var(--card-bg)",
              cursor: disabled ? "default" : "pointer",
            }}
          >
            <input
              id={consentId}
              type="checkbox"
              name="acceptInsuredConsent"
              checked={accept}
              onChange={(e) => setAccept(e.target.checked)}
              disabled={disabled}
              style={{ marginTop: 3, width: 18, height: 18, flexShrink: 0 }}
            />
            <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 13, lineHeight: 1.45, color: "var(--navy-900)" }}>{LEAD_CONTACT_CONSENT_COPY}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-700)" }}>{COPY.consentLabel}</span>
            </span>
          </label>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                setAskConsent(false);
                setAccept(false);
                setError(null);
              }}
            >
              {COPY.cancel}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              busy={pending}
              busyText={COPY.saving}
              disabled={!accept || disabled}
              onClick={() => {
                setOn(true);
                write(true, true);
              }}
            >
              {COPY.insuredAccept}
            </Button>
          </div>
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

const LEAD_CONTACT_KEY = "lead-contact";

/** Exportado para el render test ([CF5-R2]). */
export function LeadContactForm({
  data,
  readOnly,
  onDirtyChange,
}: {
  data: ConfiguracionMiAgendaData;
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState<LeadContactSaved>(() => leadContactSavedOf(data));
  const [draft, setDraft] = useState<LeadContactDraft>(() => leadContactDraftOf(leadContactSavedOf(data)));
  // El server pidió el consentimiento aunque la UI creía que no hacía falta (texto de versión vieja).
  const [forceConsent, setForceConsent] = useState(false);
  const [errors, setErrors] = useState<LeadContactErrors>({});
  // CF5-R (§32, §1d): editor en línea → `SaveButton` («Sin cambios / Guardando… / Guardado ✓»), sin toast. `errorTo:
  // "none"`: los errores se reparten por campo (`leadFieldErrorsOf`) o van al `ErrorBox` del form.
  const save = useSaveAction({ errorTo: "none" });
  const pending = save.busy;
  const dirty = leadContactDirty(draft, saved);
  const needsConsent = leadContactNeedsConsent(draft, saved, forceConsent);
  const consentId = useId();
  const showHintId = useId();

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const edit = (patch: Partial<LeadContactDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setErrors({});
    save.markEdited(LEAD_CONTACT_KEY);
  };

  const submit = async () => {
    if (save.busy || !dirty || readOnly) return;
    const v = validateLeadContactDraft(draft, saved, forceConsent);
    if (!v.ok) {
      setErrors(v.errors);
      return;
    }
    setErrors({});
    const out = await save.run(() => setOwnLeadContact(v.input), { key: LEAD_CONTACT_KEY });
    if (out.kind === "rejected") {
      const fe = leadFieldErrorsOf({ ok: false, error: out.error, fieldErrors: out.fieldErrors });
      if (fe.acceptConsent) setForceConsent(true);
      setErrors(fe);
      return;
    }
    if (out.kind === "thrown") {
      setErrors({ form: out.error });
      return;
    }
    if (out.kind !== "ok") return;
    // Re-render (§1d, d): lo que devolvió el server pasa a ser lo guardado y el borrador.
    const next: LeadContactSaved = {
      contactWhatsapp: out.data.contactWhatsapp,
      show: out.data.show,
      // Aceptado ahora: el sello lo puso el server (la fecha exacta no se muestra; alcanza con saber que hay).
      consentAt: v.input.acceptConsent ? new Date().toISOString() : saved.consentAt,
    };
    setSaved(next);
    setDraft(leadContactDraftOf(next));
    setForceConsent(false);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // Enter envía aunque el botón esté `aria-disabled`: `submit` chequea `save.busy || !dirty` (§1b).
        void submit();
      }}
      style={{ display: "grid", gap: 12, marginTop: 12 }}
      noValidate
    >
      <div style={{ maxWidth: 360 }}>
        <FormField
          label={COPY.phoneLabel}
          name="contactWhatsapp"
          type="tel"
          value={draft.phone}
          onChange={(phone) => edit({ phone })}
          hint={COPY.phoneHint}
          error={errors.contactWhatsapp}
          autoComplete="tel"
          disabled={readOnly}
        />
      </div>
      <div style={{ display: "grid", gap: 4 }}>
        <label style={switchRow(readOnly || pending)}>
          <Switch
            on={draft.show}
            onChange={() => edit({ show: !draft.show })}
            disabled={readOnly || pending}
            aria-label={COPY.showLabel}
            aria-describedby={showHintId}
          />
          <span style={rowLabel}>{COPY.showLabel}</span>
        </label>
        <div id={showHintId} style={hintStyle}>
          {draft.show ? COPY.showHintOn : COPY.showHintOff}
        </div>
      </div>
      {needsConsent && (
        <div style={{ display: "grid", gap: 4 }}>
          <label
            htmlFor={consentId}
            style={{
              display: "flex",
              gap: 10,
              alignItems: "flex-start",
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid rgba(15,30,51,0.08)",
              background: "var(--card-bg)",
              cursor: readOnly ? "default" : "pointer",
            }}
          >
            <input
              id={consentId}
              type="checkbox"
              name="acceptConsent"
              checked={draft.accept}
              onChange={(e) => edit({ accept: e.target.checked })}
              disabled={readOnly || pending}
              aria-invalid={errors.acceptConsent ? true : undefined}
              style={{ marginTop: 3, width: 18, height: 18, flexShrink: 0 }}
            />
            <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 13, lineHeight: 1.45, color: "var(--navy-900)" }}>{LEAD_CONTACT_CONSENT_COPY}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-700)" }}>{COPY.consentLabel}</span>
            </span>
          </label>
          {errors.acceptConsent && (
            <div className="k-field-error" role="alert">
              {errors.acceptConsent}
            </div>
          )}
        </div>
      )}
      {errors.form && <ErrorBox>{errors.form}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        {/* Antes «Listo, quedó guardado.» al lado de un «Guardar» deshabilitado; ahora el botón dice los tres estados. */}
        <SaveButton
          type="submit"
          size="sm"
          dirty={dirty && !readOnly}
          busy={save.isBusy(LEAD_CONTACT_KEY)}
          justSaved={save.justSaved(LEAD_CONTACT_KEY)}
          label={COPY.save}
        />
      </div>
    </form>
  );
}

/**
 * CF4 PNU (D-CF4-5): la sección «Avisos» de CF2 pasa a ser una línea con el link a la pestaña «Avisos», donde viven el
 * mail y la notificación de turnos online, «Este dispositivo» y los avisos nuevos. `href` real (abre en otra pestaña
 * del navegador, sirve sin JS); con `onGoToAvisos` cambia de pestaña sin recargar.
 */
function AvisosLine({ onGoToAvisos }: { onGoToAvisos?: () => void }) {
  return (
    <Card style={{ padding: "14px 20px", minWidth: 0 }} data-mi-agenda-section="avisos">
      <p style={{ ...intro, margin: 0, color: "var(--navy-700)" }}>
        {/* CF5-R (E5): «… están en [Avisos].» (antes «Configuración › Avisos»: adentro de Configuración sobra). */}
        {COPY.avisosLine}{" "}
        {/* MB2-CFG (R-MB-20): el link medía 17 px de alto. Caja de 44 con margen vertical negativo: se toca en 44 y la
            línea de texto no crece (es el único renglón de la tarjeta, con 14 px de aire arriba y abajo). */}
        <a
          href={AVISOS_TAB_HREF}
          onClick={(e) => {
            if (!onGoToAvisos || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onGoToAvisos();
          }}
          style={{
            color: "var(--sky-700)",
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            minWidth: 44,
            margin: "-12px 0",
            verticalAlign: "middle",
          }}
        >
          {COPY.avisosLink}
        </a>
        .
      </p>
    </Card>
  );
}
