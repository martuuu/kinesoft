"use client";

/**
 * GA SET-2S (C-SET8, D-SET-10): Configuración › «Datos del consultorio» › Contacto (`id="contacto"`). Es el ÚNICO lugar
 * donde se cambian el teléfono, el WhatsApp y el email del consultorio (marcador `data-set-home="contacto"`, C-SET6):
 * «Sitio web» muestra el resumen con un enlace acá (`data-set-link="contacto"`).
 *
 * La tarjeta pide sus datos al montar (`getClinicContact`): `TenantSettings` (el `tenant` del loader de Configuración)
 * no trae el contacto y sumarlo tocaba el select con su test de igualdad (PF2-d) para una sola tarjeta. La monta la
 * vista `datos` de `general-panel.tsx` (sesión SET-2GE) solo con `tenant.sensitive`, el mismo gate de la action.
 *
 * Guardado: los tres campos juntos con `updateClinicContact(input, expectedUpdatedAt)` (CAS de `Tenant.updatedAt`).
 * Antes de mandar se valida con el MISMO zod del server (`ClinicContactInput`). La tarjeta «Datos» de al lado escribe la
 * misma fila: guardar el nombre sube `updatedAt` y el CAS de acá rebotaría sin que nadie tocara el contacto. Por eso,
 * si rebota, se relee: si el contacto guardado sigue siendo el que la tarjeta tiene de base, otro cambio de la fila no
 * pisa nada y se reintenta UNA vez con la versión nueva; si el contacto cambió de verdad, no se pisa: «Cambió en otra
 * sesión» con «Traer lo último».
 *
 * Dirty-guard: «Tenés cambios sin guardar», «Descartar» con `useConfirm`, `beforeunload` y `onDirtyChange` (el shell de
 * Configuración frena el cambio de pestaña). Editor en línea (§1d): sin toast; el pie dice «Guardado ✓».
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EyebrowLabel } from "@/components/ui/eyebrow";
import { FormField } from "@/components/ui/form-field";
import { PhoneInput } from "@/components/ui/phone-input";
import { IconAlert } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { SAVE_BUTTON_COPY } from "@/components/ui/save-button";
import { useSaveAction } from "@/hooks/use-save-action";
import { getClinicContact, updateClinicContact } from "@/lib/clinic-contact";
import {
  CLINIC_CONTACT_COPY,
  CLINIC_CONTACT_KEYS,
  ClinicContactInput,
  type ClinicContact,
  type ClinicContactKey,
} from "@/lib/clinic-site-settings-schemas";
import type { ActionResult } from "@/lib/validation";
import { samePhoneAsInitial } from "@/components/patients/patient-form-payload";
import { ScopeTag } from "../scope-tag";
import styles from "../configuracion.module.css";

// ───────────────────────────── lógica pura (exportada para los tests) ─────────────────────────────

export type ClinicContactForm = Record<ClinicContactKey, string>;
export type ClinicContactErrors = Partial<Record<ClinicContactKey, string>>;

export const CLINIC_CONTACT_CARD_COPY = {
  title: "Contacto",
  lead: "El teléfono y el WhatsApp los ven los pacientes en el sitio, el turnero, el portal y el directorio.",
  phoneHint: "Fijo o celular, con código de área.",
  whatsappHint: "Un celular. El sitio y el turnero arman el botón de WhatsApp con él.",
  emailHint: "No se publica en el sitio.",
  loading: "Cargando el contacto…",
  loadFailed: "No se pudo cargar el contacto. Recargá la página.",
  network: "No se pudo guardar. Revisá la conexión y probá de nuevo.",
  staleTitle: "Cambió en otra sesión.",
  staleBody: "Alguien guardó el contacto del consultorio mientras editabas. Traé lo último y volvé a hacer tu cambio.",
  reload: "Traer lo último",
  dirty: "Tenés cambios sin guardar",
  clean: "Sin cambios",
  save: "Guardar contacto",
} as const;

export function contactFormFrom(c: {
  [K in ClinicContactKey]?: ClinicContact[K] | undefined;
}): ClinicContactForm {
  return { phone: c.phone ?? "", whatsapp: c.whatsapp ?? "", publicEmail: c.publicEmail ?? "" };
}

/** Recortado, como lo compara el server: un espacio al final no es un cambio. */
export function contactFormDirty(a: ClinicContactForm, b: ClinicContactForm): boolean {
  return CLINIC_CONTACT_KEYS.some((k) => a[k].trim() !== b[k].trim());
}

/** Primer mensaje de cada campo (el server manda `string[]`); lo que no es un campo del contacto se ignora. */
export function pickContactErrors(fe: Record<string, string[] | undefined> | undefined): ClinicContactErrors {
  const out: ClinicContactErrors = {};
  for (const k of CLINIC_CONTACT_KEYS) {
    const m = fe?.[k]?.[0];
    if (m) out[k] = m;
  }
  return out;
}

/** Lo que viaja: `phone` / `whatsapp` ausentes = no se tocan (D-TEL-4, `clinicContactPayload`). */
export type ClinicContactPayload = { phone?: string; whatsapp?: string; publicEmail: string };

/**
 * GA WA2 · ZF2 (ZB-3, D-TEL-4): el teléfono o el WhatsApp que no se tocaron NO viajan (ni se validan), como en las sedes
 * (`locationPayloadFrom`) y en la ficha (`patientUpdatePayload`). Antes iban siempre: un número viejo que el zod nuevo
 * ya no acepta (un fijo en el WhatsApp, un texto suelto) impedía guardar el email. «No tocado» = `samePhoneAsInitial`
 * contra la base (el crudo guardado o el E.164 que sale de parsearlo).
 */
export function clinicContactPayload(form: ClinicContactForm, baseline: ClinicContactForm): ClinicContactPayload {
  return {
    ...(samePhoneAsInitial(form.phone, baseline.phone) ? {} : { phone: form.phone }),
    ...(samePhoneAsInitial(form.whatsapp, baseline.whatsapp) ? {} : { whatsapp: form.whatsapp }),
    publicEmail: form.publicEmail,
  };
}

type UpdateFn = (
  input: ClinicContactPayload,
  expectedUpdatedAt: string
) => Promise<ActionResult<{ updatedAt: string; changed: ClinicContactKey[] }>>;
type LoadFn = () => Promise<ActionResult<ClinicContact>>;

export type ClinicContactSaveOutcome =
  | { ok: true; updatedAt: string; saved: ClinicContactForm }
  | { ok: false; error: string; fieldErrors: ClinicContactErrors; stale: boolean };

/**
 * Valida con el zod del server y guarda con CAS. `saved` = lo NORMALIZADO por el mismo zod (WhatsApp en E.164, email en
 * minúsculas): la base nueva sin releer. Si el CAS rebota, la relectura decide (ver la cabecera): mismo contacto de
 * base → un reintento con la versión nueva; contacto distinto (o la relectura falla) → `stale`.
 */
export async function saveClinicContactForm(
  form: ClinicContactForm,
  baseline: ClinicContactForm,
  version: string,
  update: UpdateFn = updateClinicContact,
  load: LoadFn = getClinicContact
): Promise<ClinicContactSaveOutcome> {
  const payload = clinicContactPayload(form, baseline);
  const parsed = ClinicContactInput.safeParse(payload);
  if (!parsed.success) {
    const fieldErrors = pickContactErrors(parsed.error.flatten().fieldErrors as Record<string, string[]>);
    return { ok: false, error: Object.values(fieldErrors)[0] ?? CLINIC_CONTACT_COPY.invalid, fieldErrors, stale: false };
  }
  // Lo que no viajó queda como estaba en la base (no se lo «normaliza» a vacío).
  const saved: ClinicContactForm = {
    phone: "phone" in payload ? parsed.data.phone ?? "" : baseline.phone,
    whatsapp: "whatsapp" in payload ? parsed.data.whatsapp ?? "" : baseline.whatsapp,
    publicEmail: parsed.data.publicEmail ?? "",
  };
  const attempt = async (v: string): Promise<ClinicContactSaveOutcome> => {
    let r: Awaited<ReturnType<UpdateFn>>;
    try {
      r = await update(payload, v);
    } catch {
      return { ok: false, error: CLINIC_CONTACT_CARD_COPY.network, fieldErrors: {}, stale: false };
    }
    if (r.ok) return { ok: true, updatedAt: r.data.updatedAt, saved };
    return { ok: false, error: r.error, fieldErrors: pickContactErrors(r.fieldErrors), stale: r.error === CLINIC_CONTACT_COPY.stale };
  };
  const first = await attempt(version);
  if (first.ok || !first.stale) return first;
  let fresh: Awaited<ReturnType<LoadFn>>;
  try {
    fresh = await load();
  } catch {
    return first;
  }
  if (!fresh.ok || contactFormDirty(contactFormFrom(fresh.data), baseline)) return first;
  return attempt(fresh.data.updatedAt);
}

// ───────────────────────────── componente ─────────────────────────────

/** Firma de C-SET8 para el montaje en la vista `datos` de «Datos del consultorio». */
export type ClinicContactCardProps = {
  /** Levanta el dirty-guard del panel (el shell frena el cambio de pestaña con cambios sin guardar). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Solo tests: actions inyectadas y estado inicial (render en node, sin efectos). */
  load?: LoadFn;
  update?: UpdateFn;
  initial?: ClinicContact;
  initialForm?: ClinicContactForm;
  initialErrors?: { error: string; fieldErrors: ClinicContactErrors };
  initialStale?: boolean;
};

export function ClinicContactCard({ onDirtyChange, load = getClinicContact, initial, ...rest }: ClinicContactCardProps) {
  const [contact, setContact] = useState<ClinicContact | null>(initial ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchContact = useCallback(async () => {
    try {
      const r = await load();
      if (!r.ok) {
        setLoadError(r.error);
        return;
      }
      setLoadError(null);
      setContact(r.data);
    } catch {
      setLoadError(CLINIC_CONTACT_CARD_COPY.loadFailed);
    }
  }, [load]);

  useEffect(() => {
    if (!initial) void fetchContact();
  }, [fetchContact, initial]);

  return (
    <Card id="contacto" data-set-home="contacto" data-general-card="contacto" style={{ padding: 20, scrollMarginTop: 80 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <EyebrowLabel>{CLINIC_CONTACT_CARD_COPY.title}</EyebrowLabel>
        <ScopeTag scope="consultorio" />
      </div>
      {contact ? (
        // `key`: al «Traer lo último» el form arranca de cero con la foto nueva (sin mezclar estados viejos).
        <ContactForm key={contact.updatedAt} contact={contact} onReload={fetchContact} onDirtyChange={onDirtyChange} load={load} {...rest} />
      ) : loadError ? (
        <div role="alert" style={noteStyle("danger")}>
          <IconAlert size={16} />
          <span>{loadError}</span>
        </div>
      ) : (
        <p aria-busy="true" style={{ margin: "10px 0 0", fontSize: 13, color: "var(--navy-500)" }}>
          {CLINIC_CONTACT_CARD_COPY.loading}
        </p>
      )}
    </Card>
  );
}

function ContactForm({
  contact,
  onReload,
  onDirtyChange,
  load,
  update = updateClinicContact,
  initialForm,
  initialErrors,
  initialStale = false,
}: Omit<ClinicContactCardProps, "initial"> & { contact: ClinicContact; onReload: () => Promise<void>; load: LoadFn }) {
  const confirm = useConfirm();
  const [baseline, setBaseline] = useState<ClinicContactForm>(() => contactFormFrom(contact));
  const [form, setForm] = useState<ClinicContactForm>(() => initialForm ?? contactFormFrom(contact));
  const [version, setVersion] = useState(contact.updatedAt);
  const [error, setError] = useState<string | null>(initialErrors?.error ?? null);
  const [fieldErrors, setFieldErrors] = useState<ClinicContactErrors>(initialErrors?.fieldErrors ?? {});
  const [stale, setStale] = useState(initialStale);
  // `errorTo: "none"`: `saveClinicContactForm` no tira y arma sus errores por campo y el `stale`.
  const save = useSaveAction({ errorTo: "none" });
  const pending = save.busy;

  const dirty = contactFormDirty(form, baseline);
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyRef.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => onDirtyRef.current?.(false), []);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const set = (k: ClinicContactKey, v: string) => {
    save.markEdited("contact");
    setForm((f) => ({ ...f, [k]: v }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const submit = async () => {
    if (pending || !dirty) return;
    setError(null);
    setFieldErrors({});
    setStale(false);
    const out = await save.run(
      async () => ({ ok: true as const, data: await saveClinicContactForm(form, baseline, version, update, load) }),
      { key: "contact" }
    );
    if (out.kind === "thrown") {
      setError(out.error);
      return;
    }
    if (out.kind !== "ok") return;
    const o = out.data;
    if (!o.ok) {
      setError(o.error);
      setFieldErrors(o.fieldErrors);
      setStale(o.stale);
      return;
    }
    setVersion(o.updatedAt);
    setBaseline(o.saved);
    setForm(o.saved);
  };

  const discard = async () => {
    const ok = await confirm({
      title: "¿Descartar los cambios?",
      message: "El contacto vuelve a como estaba guardado.",
      confirmLabel: "Descartar",
      tone: "danger",
    });
    if (!ok) return;
    setForm(baseline);
    setError(null);
    setFieldErrors({});
  };

  const reload = async () => {
    if (dirty) {
      const ok = await confirm({
        title: "¿Traer lo último?",
        message: "Se pierde lo que cambiaste acá y ves lo que quedó guardado.",
        confirmLabel: "Traer lo último",
        tone: "danger",
      });
      if (!ok) return;
    }
    onDirtyRef.current?.(false);
    await save.run(async () => ({ ok: true as const, data: await onReload() }), { key: "reload" });
  };

  return (
    <div style={{ display: "grid", gap: 12, marginTop: 10 }}>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>{CLINIC_CONTACT_CARD_COPY.lead}</p>
      <div className={styles.twoCol}>
        {/* GA WA2 · TEL-U-CFG (filas 11-12 de «Adopción»): `PhoneInput` muestra el E.164 que devuelve el server en formato
            nacional y emite E.164. Lo que no parsea viaja crudo (`m.raw`) para que el zod del server (el mismo que corre
            `saveClinicContactForm`) lo rechace con su mensaje: con `null` un número a medio cargar se guardaba como «borrar». `autoComplete="off"`:
            es el número del consultorio, no el de quien edita. */}
        <PhoneInput
          label="Teléfono"
          mode="any"
          value={form.phone}
          onChange={(e164, m) => set("phone", e164 ?? (m.empty ? "" : m.raw))}
          placeholder="341 455-1234"
          hint={CLINIC_CONTACT_CARD_COPY.phoneHint}
          error={fieldErrors.phone}
          disabled={pending}
          optional
          autoComplete="off"
        />
        <PhoneInput
          label="WhatsApp"
          mode="mobile"
          value={form.whatsapp}
          onChange={(e164, m) => set("whatsapp", e164 ?? (m.empty ? "" : m.raw))}
          placeholder="341 555-1234"
          hint={CLINIC_CONTACT_CARD_COPY.whatsappHint}
          error={fieldErrors.whatsapp}
          disabled={pending}
          optional
          autoComplete="off"
        />
      </div>
      <FormField
        label="Email del consultorio"
        type="email"
        value={form.publicEmail}
        onChange={(v) => set("publicEmail", v)}
        hint={CLINIC_CONTACT_CARD_COPY.emailHint}
        error={fieldErrors.publicEmail}
        disabled={pending}
        autoComplete="off"
      />

      {stale ? (
        <div role="alert" data-contact-stale style={noteStyle("warn")}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <strong>{CLINIC_CONTACT_CARD_COPY.staleTitle}</strong> {CLINIC_CONTACT_CARD_COPY.staleBody}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void reload()} busy={save.isBusy("reload")} busyText="Trayendo…">
            {CLINIC_CONTACT_CARD_COPY.reload}
          </Button>
        </div>
      ) : error ? (
        <div role="alert" style={noteStyle("danger")}>
          <IconAlert size={16} />
          <span>{error}</span>
        </div>
      ) : null}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          paddingTop: 6,
          borderTop: "1px solid color-mix(in srgb, var(--navy-900) 6%, transparent)",
        }}
      >
        <span role="status" style={{ fontSize: 12, color: dirty ? "var(--warn-fg)" : "var(--navy-300)", fontWeight: dirty ? 600 : 400 }}>
          {dirty ? CLINIC_CONTACT_CARD_COPY.dirty : save.justSaved("contact") ? SAVE_BUTTON_COPY.saved : CLINIC_CONTACT_CARD_COPY.clean}
        </span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {dirty && (
            <Button type="button" variant="ghost" onClick={() => void discard()} disabled={pending}>
              Descartar
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            onClick={() => void submit()}
            disabled={!dirty || pending}
            busy={save.isBusy("contact")}
            busyText="Guardando…"
          >
            {CLINIC_CONTACT_CARD_COPY.save}
          </Button>
        </div>
      </div>
    </div>
  );
}

function noteStyle(tone: "warn" | "danger"): CSSProperties {
  return {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    padding: "10px 12px",
    borderRadius: "var(--r-sm)",
    background: `var(--${tone}-bg)`,
    border: `1px solid var(--${tone}-border)`,
    color: `var(--${tone}-fg)`,
    fontSize: 13,
    lineHeight: 1.45,
  };
}
