"use client";

/**
 * Pasos Consultorio, Horario y Listo del alta (A3c-S-signup; B5.5 ONB sumó
 * Sede y Tu horario al resumen). Cada paso es idempotente del lado del
 * server: re-entrar edita, no duplica. Los números salen de `STEP`.
 */
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { FormField } from "@/components/ui/form-field";
import { PhoneInput } from "@/components/ui/phone-input";
import { IconCheck } from "@/components/ui/icons";
import { useFormDirty } from "@/components/ui/use-form-dirty";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { LegalAcceptCheckbox } from "@/components/legal/legal-accept";
import { saveOnboardingClinic, completeOnboarding } from "@/lib/onboarding";
import { setBusinessHours } from "@/lib/tenant-settings";
import { BUSINESS_HOUR_MAX, BUSINESS_HOUR_MIN, AGENDA_SLOT_OPTIONS } from "@/lib/tenant-settings-constants";
import { formatARS } from "@/lib/format";
import { STEP } from "@/lib/onboarding-logic";
import { formatHHMM, summarizeWeek } from "@/lib/schedule-validate";
import type { OnboardingLocation, OnboardingSchedule, OnboardingTenant } from "@/lib/onboarding-internal";
import type { OnboardingClinicInputType } from "@/lib/validation";
import { StepHeader } from "./onboarding-shell";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { PATH_HINTS, pathHintFor } from "@/lib/path-hints";
import { useLightSave } from "@/hooks/use-light-save";
import { InlineError, StepFooter, useOnboardingFlow, useStepNav } from "./step-nav";
import { SlugField, type SlugFieldState, type SlugRejection } from "./slug-field";
import css from "./onboarding.module.css";

// ── Consultorio ────────────────────────────────────────────────────────────

type OnboardingVertical = NonNullable<OnboardingClinicInputType["vertical"]>;

/**
 * EV0 (EV-O): tipo de consultorio. La ayuda resume la matriz de módulos
 * (`modulesFor`, `.docs/VERTICALES.md`): General es agenda + pacientes + cobros
 * sin las herramientas clínicas de Kine.
 */
const VERTICAL_OPTIONS: ReadonlyArray<{ value: OnboardingVertical; label: string; help: string }> = [
  {
    value: "KINESIOLOGY",
    label: "Kinesiología y osteopatía",
    // CF4 ZF2 (ZB-12): salió del menú la PANTALLA de Diagnóstico, no el módulo (diagnóstico en el perfil, Configuración ›
    // Diagnósticos, fichas): la vertical lo sigue teniendo.
    help: "Agenda, pacientes y cobros, más planes de tratamiento, sesiones, diagnóstico y ejercicios.",
  },
  {
    value: "GENERAL",
    label: "Clínica general (otras especialidades)",
    help: "Agenda, pacientes, cobros y obras sociales, sin las herramientas de kinesiología.",
  },
];

/**
 * VX2-e: «¿Atendés pacientes?» (PL-1a, C-PL5). El server ya lo aceptaba (`saveOnboardingClinic({ ownerClinical })`)
 * pero la UI no lo preguntaba: todo Titular nacía profesional. Solo pesa al CREAR (re-entrar al paso no lo cambia: eso
 * es Configuración, `setMemberClinical`), así que se pregunta solo sin tenant. Copy: brief VX §3.3.
 */
const CLINICAL_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: true, label: "Sí, atiendo" },
  { value: false, label: "No, organizo el consultorio" },
];
export const OWNER_CLINICAL_HELP =
  "Si no atendés, no vas a tener agenda propia ni ver historias clínicas. Lo podés cambiar después desde Configuración. " +
  // VX-Z (B4): el alta de un Titular que no atiende arranca la prueba de CONSULTORIO (un Individual sin nadie que
  // atienda no sirve); sin decirlo, el cambio de plan aparecía sin explicación. GA · GO-A1 (26-nov): esa prueba usa los
  // días de la fila Individual (antes los de Consultorio, 0: nacía sin prueba y la frase mentía). Sin el número a
  // propósito: los días son del catálogo y este paso no los recibe.
  "Si no atendés, arrancás con la prueba del plan Consultorio para sumar a quienes atienden.";

/**
 * Lo que el paso Consultorio le manda a `saveOnboardingClinic`. Exportado para el render test (el submit no se puede
 * disparar sin DOM). `ownerClinical` va solo al CREAR: re-entrando el server lo ignora, y mandarlo daría a entender
 * que el paso lo cambia.
 *
 * PV (§27, LG-U): `acceptLegal` = la casilla de Términos y Privacidad (checkbox nativo: tildada = "on"). Va siempre:
 * el server la exige solo si la persona no aceptó la versión vigente (alta con Google/Facebook, o /login→Google sin
 * cuenta) y la ignora si ya la aceptó; la casilla se muestra solo en el primer caso.
 */
export function clinicInputFrom(
  fd: FormData,
  o: { vertical: OnboardingVertical; ownerClinical: boolean; creating: boolean }
): Parameters<typeof saveOnboardingClinic>[0] {
  return {
    name: String(fd.get("name") ?? ""),
    phone: String(fd.get("phone") ?? ""),
    whatsapp: String(fd.get("whatsapp") ?? ""),
    publicEmail: String(fd.get("publicEmail") ?? ""),
    vertical: o.vertical,
    // GA · SLUG-UX: «Tu dirección» solo existe al crear (después el slug no se cambia desde el alta).
    ...(o.creating ? { ownerClinical: o.ownerClinical, slug: String(fd.get("slug") ?? "") } : {}),
    acceptLegal: fd.get("acceptLegal") === "on",
  };
}

/** GA · SLUG-UX: ¿la dirección elegida frena el envío? Solo lo que ya se sabe malo; «revisando» o sin respuesta decide el server. */
export function slugBlocksSubmit(s: SlugFieldState | null): boolean {
  return !!s && !!s.slug && (s.status === "taken" || s.status === "reserved" || s.status === "invalid");
}

export function StepClinic({
  tenant,
  patientIdentity,
  legalAccepted,
  siteHost = "",
}: {
  tenant: OnboardingTenant | null;
  patientIdentity: boolean;
  /** LG-U: `OnboardingContext.legalAccepted` (¿aceptó la versión vigente?). false → se muestra la casilla. */
  legalAccepted: boolean;
  /** GA · SLUG-UX: host público para mostrar «Tu dirección» entera (`NEXT_PUBLIC_APP_URL`, lo pasa la página). */
  siteHost?: string;
}) {
  const { go, refresh, label } = useStepNav();
  const flow = useOnboardingFlow();
  // CF5-F: `useLightSave` (try/catch + busy, sin el step-up ni la red de `useSaveAction`: onboarding tiene presupuesto
  // propio de 160 kB). Antes una transition async sin try: sin red, «Algo salió mal» y se perdía lo cargado.
  const save = useLightSave();
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});
  const [vertical, setVertical] = useState<OnboardingVertical>(tenant?.vertical ?? "KINESIOLOGY");
  const [ownerClinical, setOwnerClinical] = useState(true);
  // GA · SLUG-UX: el nombre se sigue en vivo (el slug sale de ahí mientras no se edite) y el estado de la dirección
  // frena el envío si ya se sabe tomada.
  const [clinicName, setClinicName] = useState(tenant?.name ?? "");
  const [slugState, setSlugState] = useState<SlugFieldState | null>(null);
  const [slugRejection, setSlugRejection] = useState<SlugRejection | null>(null);
  const onSlugState = useCallback((st: SlugFieldState) => setSlugState(st), []);
  const slugRef = useRef<HTMLDivElement>(null);

  const onSubmit = (fd: FormData) => {
    // Enter envía aunque el botón esté ocupado: la compuerta del hook ignora el segundo envío, y acá no se borra el
    // error de un envío que sigue en vuelo.
    if (save.busy) return;
    setError(null);
    setFieldErrors({});
    if (!tenant && slugBlocksSubmit(slugState)) {
      // El aviso ya está en el campo, con las sugerencias: se lleva el foco ahí en vez de mandar algo que va a rebotar.
      slugRef.current?.querySelector("input")?.focus();
      return;
    }
    save.run("clinic", async () => {
      const input = clinicInputFrom(fd, { vertical, ownerClinical, creating: !tenant });
      const r = await saveOnboardingClinic(input);
      if (!r.ok) {
        setError(r.fieldErrors?.slug ? null : r.error);
        setFieldErrors(r.fieldErrors ?? {});
        if (r.fieldErrors?.slug && slugState) {
          // Carrera (otra alta se la ganó entre el aviso y el INSERT) o tomada sin aviso previo: el campo lo dice con las
          // sugerencias que mandó el server.
          setSlugRejection({
            slug: slugState.slug,
            message: r.fieldErrors.slug[0],
            suggestions: r.fieldErrors.slugSuggestions ?? [],
          });
          slugRef.current?.querySelector("input")?.focus();
        }
        return;
      }
      // Re-render (a): el paso siguiente lee de la DB (`refresh`), sin copia local.
      go(STEP.location);
      refresh();
    });
  };

  return (
    <>
      <StepHeader
        eyebrow={`Paso ${label(STEP.clinic)} · Consultorio`}
        title={tenant ? "Datos del consultorio" : "Contanos de tu consultorio"}
        blurb="El nombre y los datos de contacto que van a ver tus pacientes, y qué tipo de consultorio es. El teléfono, el WhatsApp y el email público son opcionales."
      />
      {patientIdentity ? (
        <InlineError>
          Esta cuenta se usa en el portal de pacientes, así que no puede crear un consultorio. Registrate como
          profesional con otro email.
        </InlineError>
      ) : (
        <form action={onSubmit} style={{ display: "grid", gap: 14 }}>
          <FormField
            label="Nombre del consultorio"
            name="name"
            required
            autoFocus={!tenant}
            defaultValue={tenant?.name ?? ""}
            onChange={setClinicName}
            placeholder="Nombre de tu consultorio"
            error={fieldErrors.name?.[0]}
          />
          {!tenant && (
            <div ref={slugRef}>
              <SlugField
                name={clinicName}
                vertical={vertical}
                siteHost={siteHost}
                rejection={slugRejection}
                onState={onSlugState}
              />
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
            {/* GA WA2 · TEL-U-CFG (filas 15-16): los hidden `phone` y `whatsapp` llevan el E.164 (C-TEL-3); el WhatsApp
                tiene que ser un celular (el server lo exige con `mobileOnly`). Autocompletar queda prendido: en el alta suele
                ser el número de quien se registra. */}
            <PhoneInput
              label="Teléfono"
              name="phone"
              mode="any"
              optional
              defaultValue={tenant?.phone ?? ""}
              placeholder="11 4555-1234"
              error={fieldErrors.phone?.[0]}
            />
            <PhoneInput
              label="WhatsApp"
              name="whatsapp"
              mode="mobile"
              optional
              defaultValue={tenant?.whatsapp ?? ""}
              placeholder="11 5555-1234"
              error={fieldErrors.whatsapp?.[0]}
            />
          </div>
          <FormField
            label="Email público"
            name="publicEmail"
            type="email"
            defaultValue={tenant?.publicEmail ?? ""}
            placeholder="turnos@tuconsultorio.com.ar"
            hint="Opcional. Si lo dejás vacío, no se muestra ningún email."
            error={fieldErrors.publicEmail?.[0]}
          />
          <fieldset className={css.fieldset}>
            <legend className={css.legend}>Tipo de consultorio</legend>
            {/* Radios nativos (mismo patrón que "Turnos cada"): flechas y foco
                del navegador gratis. El activo se marca también por borde y
                por el radio tildado, no solo por color. */}
            <div className={css.choices}>
              {VERTICAL_OPTIONS.map((o) => {
                const on = vertical === o.value;
                return (
                  <label key={o.value} className={`${css.choice} ${on ? css.choiceOn : ""}`}>
                    <input type="radio" name="vertical" value={o.value} checked={on} onChange={() => setVertical(o.value)} />
                    <span className={css.choiceText}>
                      <span className={css.choiceTitle}>{o.label}</span>
                      <span className={css.choiceHelp}>{o.help}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            <p className={css.note}>
              {/* PV (§27, LG-U): a `/contacto?motivo=onboarding` (ticket en Plataforma, origen «Alta en curso»), no a un
                  link de mail: decisión de Martin del 27-oct, todo contacto entra como ticket. */}
              Lo podés cambiar hasta terminar el alta. Después,{" "}
              <Link href="/contacto?motivo=onboarding" className="k-link">
                escribinos
              </Link>
              .
            </p>
            {fieldErrors.vertical?.[0] && <InlineError>{fieldErrors.vertical[0]}</InlineError>}
          </fieldset>
          {!tenant ? (
            <fieldset className={css.fieldset} aria-describedby="onb-owner-clinical-help">
              <legend className={css.legend}>¿Atendés pacientes?</legend>
              <div className={css.choices}>
                {CLINICAL_OPTIONS.map((o) => {
                  const on = ownerClinical === o.value;
                  return (
                    <label key={String(o.value)} className={`${css.choice} ${on ? css.choiceOn : ""}`}>
                      <input
                        type="radio"
                        name="ownerClinical"
                        value={o.value ? "yes" : "no"}
                        checked={on}
                        onChange={() => setOwnerClinical(o.value)}
                      />
                      <span className={css.choiceText}>
                        <span className={css.choiceTitle}>{o.label}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p id="onb-owner-clinical-help" className={css.note}>
                {OWNER_CLINICAL_HELP}
              </p>
              {fieldErrors.ownerClinical?.[0] && <InlineError>{fieldErrors.ownerClinical[0]}</InlineError>}
            </fieldset>
          ) : (
            !flow.ownerClinical && (
              // Re-entrando no se cambia acá (el server lo ignora): se dice dónde, para que no lo busque en este paso.
              <p className={css.note}>
                Elegiste no atender pacientes: no tenés agenda propia. Lo podés cambiar después desde Configuración.
              </p>
            )
          )}
          {tenant && (
            // EV-D2: los turnos online nacen apagados; mostrar la URL como si ya
            // funcionara llevaba a compartir un link que no acepta reservas.
            <p style={{ fontSize: 12, color: "var(--navy-500)", margin: 0 }}>
              {/* CF5-F (UX §4): sin separador. Sin link: hasta terminar el alta, Configuración devuelve al onboarding.
                  GA C7 INT-1: el interruptor vive en «Turnero y portal» desde SET-1 (antes, General). */}
              Los turnos online arrancan apagados. Activalos en{" "}
              <strong>
                <PathHintLink hint={pathHintFor(PATH_HINTS.turnero, false)} />
              </strong>{" "}
              cuando termines el alta.
            </p>
          )}
          {(!legalAccepted || fieldErrors.acceptLegal) && (
            // PV (§27, LG-U): quien llegó por Google/Facebook (o /login→Google) nunca vio la casilla del alta por
            // email; `saveOnboardingClinic` la exige y la registra (`via: "onboarding"`). Quien ya aceptó no la ve,
            // salvo que el server la pida igual (versión nueva de los textos con la página ya abierta): sin esto el
            // error quedaba sin casilla para tildar.
            <LegalAcceptCheckbox id="onb-legal" error={fieldErrors.acceptLegal?.[0]} />
          )}
          {error && error !== fieldErrors.acceptLegal?.[0] && <InlineError>{error}</InlineError>}
          {save.thrown && <InlineError>{save.thrown}</InlineError>}
          <StepFooter primaryType="submit" primaryLabel={tenant ? "Guardar y seguir" : "Crear consultorio"} pending={save.busy} />
        </form>
      )}
    </>
  );
}

// ── Horario del consultorio ────────────────────────────────────────────────────────────

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function StepHours({ tenant }: { tenant: OnboardingTenant }) {
  const { go, refresh, next, prev, label } = useStepNav();
  const { ownerClinical } = useOnboardingFlow();
  const confirm = useConfirm();
  const formRef = useRef<HTMLFormElement>(null);
  const { dirty, onFormInput } = useFormDirty(formRef);
  // CF5-F: try/catch + busy (`useLightSave`, ver StepClinic).
  const save = useLightSave();
  const [error, setError] = useState<string | null>(null);

  const starts = Array.from({ length: BUSINESS_HOUR_MAX - BUSINESS_HOUR_MIN }, (_, i) => BUSINESS_HOUR_MIN + i);
  const ends = Array.from({ length: BUSINESS_HOUR_MAX - BUSINESS_HOUR_MIN }, (_, i) => BUSINESS_HOUR_MIN + 1 + i);

  const onSubmit = (fd: FormData) => {
    if (save.busy) return;
    setError(null);
    const s = Number(fd.get("start"));
    const e = Number(fd.get("end"));
    if (s >= e) {
      setError("El cierre tiene que ser después de la apertura.");
      return;
    }
    save.run("hours", async () => {
      const r = await setBusinessHours({ start: s, end: e, slotMinutes: Number(fd.get("slot")) });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      // refresh: "Tu horario" arranca de la plantilla que `setBusinessHours`
      // acaba de mover; sin esto el router podría servir la página cacheada.
      // VX2-e: sin «Tu horario» (Titular que no atiende) el siguiente es Servicios.
      go(next(STEP.hours));
      refresh();
    });
  };

  const onBack = async () => {
    if (dirty && !(await confirm({ title: "¿Salir sin guardar?", message: "Perdés los cambios del horario.", confirmLabel: "Salir" }))) return;
    go(prev(STEP.hours));
  };

  return (
    <>
      <StepHeader
        eyebrow={`Paso ${label(STEP.hours)} · Horario`}
        title="¿En qué horario abre el consultorio?"
        blurb={
          ownerClinical
            ? "Es el marco general: lo que muestra la agenda y el horario con el que arranca cada profesional. En el paso siguiente ajustás el tuyo día por día."
            : "Es el marco general: lo que muestra la agenda y el horario con el que arranca cada profesional que sumes."
        }
      />
      <form ref={formRef} action={onSubmit} onInput={onFormInput} onChange={onFormInput} style={{ display: "grid", gap: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12 }}>
          <FormField
            as="select"
            label="Abre"
            name="start"
            defaultValue={String(tenant.businessHoursStart)}
            options={starts.map((h) => ({ value: String(h), label: hourLabel(h) }))}
          />
          <FormField
            as="select"
            label="Cierra"
            name="end"
            defaultValue={String(tenant.businessHoursEnd)}
            options={ends.map((h) => ({ value: String(h), label: hourLabel(h) }))}
          />
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, color: "var(--navy-500)", marginBottom: 8 }}>
            Turnos cada
          </legend>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {AGENDA_SLOT_OPTIONS.map((m) => (
              <label
                key={m}
                style={{
                  display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", borderRadius: 12,
                  background: "rgba(255,255,255,0.8)", border: "1px solid rgba(15,30,51,0.08)", cursor: "pointer", fontSize: 14,
                }}
              >
                <input type="radio" name="slot" value={m} defaultChecked={tenant.agendaSlotMinutes === m} />
                {m === 60 ? "1 hora" : `${m} minutos`}
              </label>
            ))}
          </div>
        </fieldset>
        {error && <InlineError>{error}</InlineError>}
        {save.thrown && <InlineError>{save.thrown}</InlineError>}
        <StepFooter primaryType="submit" primaryLabel="Guardar y seguir" pending={save.busy} onBack={onBack} />
      </form>
    </>
  );
}

// ── Listo ────────────────────────────────────────────────────────────

export function StepDone({
  tenant,
  location,
  schedule,
  servicesCount,
  insurers,
  invitationsCount,
}: {
  tenant: OnboardingTenant;
  location: OnboardingLocation | null;
  schedule: OnboardingSchedule | null;
  servicesCount: number;
  insurers: { name: string; isParticular: boolean; copagoCents: number }[];
  invitationsCount: number;
}) {
  const { label } = useStepNav();
  const { ownerClinical } = useOnboardingFlow();
  // CF5-F: try/catch + busy (`useLightSave`, ver StepClinic).
  const save = useLightSave();
  const [error, setError] = useState<string | null>(null);
  const particular = insurers.find((i) => i.isParticular);
  const others = insurers.filter((i) => !i.isParticular);

  const finish = () => {
    setError(null);
    // GA LOAD-PUB: `navigateTo` (no `router.replace` después): el botón sigue en «Guardando…» hasta que se pinta la
    // agenda o el panel (antes volvía a «Ir a mi agenda» con la pantalla todavía quieta).
    save.run("finish", async (navigateTo) => {
      const r = await completeOnboarding();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      // VX2-e: sin agenda propia (y todavía sin profesionales), la agenda abriría vacía: va al panel.
      navigateTo({ href: ownerClinical ? "/agenda" : "/dashboard", replace: true });
    });
  };

  // Lo que rige para la agenda del OWNER: sus franjas, o (sin franjas) el
  // horario del consultorio lun-sáb que le aplica el motor.
  const myWeek = schedule
    ? schedule.view.isFallback
      ? `Lun-Sáb ${formatHHMM(schedule.view.tenantHours.startMin)} a ${formatHHMM(schedule.view.tenantHours.endMin)}`
      : summarizeWeek(schedule.view.ranges)
    : "";
  const place = location ? [location.address, location.city, location.province].filter(Boolean).join(", ") : "";

  // `pending` = el paso no tiene dato propio todavía (se puede terminar igual:
  // la sede existe y el horario por defecto rige), se marca para que se vea.
  const allItems: { label: string; value: string; step: number; pending?: boolean }[] = [
    { label: "Consultorio", value: tenant.name, step: STEP.clinic },
    {
      label: "Sede",
      value: place ? `${location!.name} · ${place}` : "Sin dirección cargada",
      step: STEP.location,
      pending: !location?.address,
    },
    { label: "Horario del consultorio", value: `${hourLabel(tenant.businessHoursStart)} a ${hourLabel(tenant.businessHoursEnd)} · turnos cada ${tenant.agendaSlotMinutes} min`, step: STEP.hours },
    {
      label: "Tu horario",
      value: schedule?.custom ? myWeek : `${myWeek || "El del consultorio"} (sin ajustar)`,
      step: STEP.myHours,
      pending: !schedule?.custom,
    },
    { label: "Servicios", value: `${servicesCount} cargado${servicesCount === 1 ? "" : "s"}`, step: STEP.services },
    {
      label: "Obras sociales",
      value:
        (others.length ? others.map((o) => o.name).join(", ") + " + " : "") +
        `Particular${particular && particular.copagoCents > 0 ? ` (${formatARS(particular.copagoCents)})` : ""}`,
      step: STEP.insurers,
    },
    {
      label: "Equipo",
      value: invitationsCount
        ? `${invitationsCount} invitación${invitationsCount === 1 ? "" : "es"} enviada${invitationsCount === 1 ? "" : "s"}`
        : ownerClinical
          ? "Solo vos, por ahora"
          : "Todavía nadie atiende: invitá a tus profesionales",
      step: STEP.team,
      // VX2-e: un Titular que no atiende sin invitaciones deja un consultorio sin quién atienda (se puede terminar
      // igual: se marca para que se vea, como Sede o Tu horario).
      pending: !ownerClinical && invitationsCount === 0,
    },
  ];
  // VX2-e: sin Practitioner propio «Tu horario» no existe (ni el link a ese paso).
  const items = ownerClinical ? allItems : allItems.filter((it) => it.step !== STEP.myHours);

  return (
    <>
      <StepHeader
        eyebrow={`Paso ${label(STEP.done)} · Listo`}
        title="Tu consultorio está listo"
        blurb="Revisá el resumen. Sedes, horarios, servicios, obras sociales y equipo se ajustan después desde Configuración."
      />
      <div style={{ display: "grid", gap: 8 }}>
        {items.map((it) => (
          <div
            key={it.label}
            style={{
              display: "flex", alignItems: "center", gap: 12, padding: "12px 14px", borderRadius: 14,
              background: "rgba(255,255,255,0.7)", border: "1px solid rgba(15,30,51,0.06)",
            }}
          >
            {/* Hecho = tilde lima; sin dato propio = punto hueco + "Completar"
                (no cromático solo: cambia el ícono y el texto del link). */}
            <span
              aria-hidden
              style={{
                width: 22, height: 22, borderRadius: 7, flexShrink: 0,
                background: it.pending ? "transparent" : "var(--lime-300)",
                border: it.pending ? "2px dashed rgba(15,30,51,0.2)" : "none",
                display: "inline-flex", alignItems: "center", justifyContent: "center",
              }}
            >
              {!it.pending && <IconCheck size={11} stroke={3} />}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: "var(--navy-500)", fontWeight: 600 }}>{it.label}</div>
              <div style={{ fontSize: 14, color: it.pending ? "var(--navy-500)" : "var(--navy-900)", overflowWrap: "anywhere" }}>
                {it.value}
              </div>
            </div>
            <Link
              href={`/onboarding?step=${it.step}`}
              style={{ fontSize: 12, color: "var(--sky-700)", fontWeight: 600, padding: "10px 4px", flexShrink: 0 }}
            >
              {it.pending ? "Completar" : "Editar"}
            </Link>
          </div>
        ))}
      </div>
      {error && <InlineError>{error}</InlineError>}
      {save.thrown && <InlineError>{save.thrown}</InlineError>}
      <StepFooter
        back={STEP.team}
        primaryLabel={ownerClinical ? "Ir a mi agenda" : "Ir al panel"}
        onPrimary={finish}
        pending={save.busy}
      />
    </>
  );
}
