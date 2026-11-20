"use client";

/**
 * GA · SIT-UP (corrida 6, W2b; diseño §4.9, SIT-D §7.2): tarjeta «Sitio web» de la pestaña Suscripción del detalle del
 * consultorio en Plataforma. Muestra el nivel calculado hoy (C-SIT1) con su origen y, si una bonificación no cuenta,
 * el porqué («Bonificado · hoy no cuenta: el consultorio está en Individual»); el historial de otorgamientos; y las
 * acciones a mano antes de BIL:
 *   - «Otorgar el Sitio» (Drawer): cortesía con o sin fecha, compra registrada con su monto, o bonificación. Nota
 *     obligatoria en la pantalla (es el rastro del porqué).
 *   - «Poner fecha de fin» / «Cambiar la fecha» (Drawer) y «Quitar la fecha» (`useConfirm`): solo cortesía y
 *     bonificación; lo comprado y lo de antes no vencen.
 *   - «Revocar» (Drawer con motivo obligatorio): reintegro o error. El contenido del sitio no se toca (C-SIT2).
 *
 * Por qué la tarjeta pide sus datos ella misma (`getTenantSiteGrants` al montar) en lugar de recibirlos de la página: la
 * vista de Suscripción es un server component que se prueba con `renderToStaticMarkup`, que no admite hijos async; y
 * así el montaje es una sola línea. Después de cada cambio se vuelve a pedir la foto (el CAS viaja con `updatedAt`).
 *
 * Escrituras por `usePlatformSave`: las tres actions son `billing.write` (riesgo alto), así que pasan por la
 * re-verificación de Plataforma (y el step-up de la 2FA) que compone ese hook. Las confirmaciones van ANTES de
 * `save.run` (CF5-E2E2).
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Drawer } from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Tag } from "@/components/ui/tag";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Skel } from "@/components/ui/skeleton";
import { usePlatformSave } from "@/components/plataforma/use-platform-save";
import { ErrorBox, Facts, Section } from "@/components/plataforma/tenants/detail-ui";
import { formatDayKeyAR } from "@/components/plataforma/tenants/labels";
import {
  getTenantSiteGrants,
  grantTenantSite,
  revokeTenantSiteGrant,
  setTenantSiteGrantEnd,
} from "@/lib/platform-site-grants";
import { SITE_GRANT_REASON_MAX, type TenantSiteGrantDTO, type TenantSiteGrantsView } from "@/lib/platform-site-grants-schemas";
import { formatDateAR } from "@/lib/format";
import { toARDateKey } from "@/lib/datetime-ar";
import {
  EMPTY_GRANT_FORM,
  GRANT_SOURCE_OPTIONS,
  GRANT_STATE_LABEL,
  buildGrantPayload,
  endDateError,
  grantState,
  grantSummary,
  grantTakesEndDate,
  isGrantFormDirty,
  reasonError,
  siteStatusLines,
  validateGrantForm,
  type GrantForm,
} from "@/components/plataforma/sites/site-grant-logic";

type LoadState = { kind: "loading" } | { kind: "error"; error: string } | { kind: "ok"; view: TenantSiteGrantsView };

const LOAD_ERROR = "No pudimos leer el Sitio de este consultorio. Recargá la página.";

export function TenantSiteCard({ tenantId }: { tenantId: string }) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const load = useCallback(async () => {
    try {
      const r = await getTenantSiteGrants(tenantId);
      setState(r.ok ? { kind: "ok", view: r.data } : { kind: "error", error: r.error });
    } catch {
      setState({ kind: "error", error: LOAD_ERROR });
    }
  }, [tenantId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === "loading") {
    return (
      <Section title="Sitio web">
        <div aria-busy="true" aria-label="Cargando el Sitio" style={{ display: "grid", gap: 8 }}>
          <Skel w="40%" h={14} />
          <Skel w="70%" h={14} />
        </div>
      </Section>
    );
  }
  if (state.kind === "error") {
    return (
      <Section title="Sitio web">
        <ErrorBox>{state.error}</ErrorBox>
      </Section>
    );
  }
  return <TenantSiteCardView view={state.view} now={new Date()} onChanged={load} />;
}

/** La tarjeta con datos (render test con props). */
export function TenantSiteCardView({
  view,
  now,
  onChanged,
}: {
  view: TenantSiteGrantsView;
  now: Date;
  onChanged: () => Promise<void> | void;
}) {
  const st = siteStatusLines(view.status);
  const todayKey = toARDateKey(now);
  return (
    <Section
      title="Sitio web"
      description="El nivel se calcula con los otorgamientos: no se guarda. Revocar o vencer no borra el contenido del sitio; el consultorio vuelve al Base con todo guardado."
      action={<GrantSiteDrawer tenantId={view.tenant.id} onDone={onChanged} />}
    >
      <Facts
        items={[
          [
            "Nivel hoy",
            <span key="tier" style={{ display: "grid", gap: 4 }}>
              <span style={{ fontWeight: 700 }}>{st.tier}</span>
              {st.detail && <span style={{ fontSize: 12.5, color: "var(--navy-500)" }}>{st.detail}</span>}
            </span>,
          ],
          [
            "Página",
            <a
              key="page"
              href={`/${encodeURIComponent(view.tenant.slug)}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 12.5, fontWeight: 600, color: "var(--sky-700)" }}
            >
              /{view.tenant.slug} ↗
            </a>,
          ],
        ]}
      />
      {st.paused && (
        <p data-site-paused style={{ margin: "12px 0 0", fontSize: 13, color: "var(--danger-fg)", lineHeight: 1.45 }}>
          {st.paused} Vuelve sola cuando se regularice; no hace falta ponerle fecha.
        </p>
      )}
      <h3 style={{ margin: "18px 0 8px", fontSize: 13.5, fontWeight: 700, color: "var(--navy-900)" }}>Otorgamientos</h3>
      {view.grants.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--navy-400)" }}>Nunca se le otorgó el Sitio.</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {view.grants.map((g) => (
            <GrantRow key={g.id} tenantId={view.tenant.id} grant={g} now={now} todayKey={todayKey} onDone={onChanged} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function GrantRow({
  tenantId,
  grant: g,
  now,
  todayKey,
  onDone,
}: {
  tenantId: string;
  grant: TenantSiteGrantDTO;
  now: Date;
  todayKey: string;
  onDone: () => Promise<void> | void;
}) {
  const confirm = useConfirm();
  const save = usePlatformSave();
  const state = grantState(g, now, todayKey);
  const open = state === "live" || state === "scheduled";

  const restore = async () => {
    const ok = await confirm({
      title: "¿Quitar la fecha de fin?",
      message: "El Sitio queda sin vencimiento hasta que alguien le ponga una fecha o lo revoque.",
      confirmLabel: "Quitar la fecha",
      cancelLabel: "Volver",
    });
    if (!ok) return;
    const out = await save.run(
      () => setTenantSiteGrantEnd({ tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt, endsOn: null }),
      { key: "restore", success: (d) => (d.changed ? "Fecha de fin quitada" : "Ya estaba sin fecha: no hubo cambios.") }
    );
    if (out.kind === "ok" || out.kind === "rejected") await onDone();
  };

  return (
    <li
      data-grant={g.id}
      style={{
        display: "grid",
        gap: 6,
        padding: "10px 12px",
        borderRadius: "var(--r-md)",
        border: "1px solid var(--navy-100)",
        opacity: open ? 1 : 0.85,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Tag tone={state === "live" ? "lime" : state === "scheduled" ? "sky" : "soft"}>{GRANT_STATE_LABEL[state]}</Tag>
        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--navy-900)", minWidth: 0, overflowWrap: "anywhere" }}>
          {grantSummary(g)}
        </span>
        <span style={{ fontSize: 12, color: "var(--navy-400)" }}>desde el {formatDateAR(g.startsAt, "short")}</span>
      </div>
      {g.note && <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", overflowWrap: "anywhere" }}>Nota: {g.note}</p>}
      {g.revokedAt && (
        <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-500)", overflowWrap: "anywhere" }}>
          Revocado el {formatDateAR(g.revokedAt, "short")}
          {g.revokedReason ? `: ${g.revokedReason}` : ""}
        </p>
      )}
      {open && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {grantTakesEndDate(g.source) && (
            <EndDateDrawer tenantId={tenantId} grant={g} todayKey={todayKey} onDone={onDone} />
          )}
          {grantTakesEndDate(g.source) && g.endsOn && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void restore()}
              disabled={save.busy}
              busy={save.isBusy("restore")}
            >
              Quitar la fecha
            </Button>
          )}
          <RevokeDrawer tenantId={tenantId} grant={g} onDone={onDone} />
        </div>
      )}
    </li>
  );
}

// ─── Otorgar ───

/** Cuerpo controlado del Drawer «Otorgar el Sitio» (render test con props). */
export function GrantSiteForm({
  form,
  errors,
  serverError,
  pending,
  dirty,
  onChange,
  onSubmit,
  onCancel,
}: {
  form: GrantForm;
  errors: Record<string, string>;
  serverError: string | null;
  pending: boolean;
  dirty: boolean;
  onChange: (k: keyof GrantForm, v: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  const purchase = form.source === "PURCHASE";
  const hint = GRANT_SOURCE_OPTIONS.find((o) => o.value === form.source)?.hint;
  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: 14 }} noValidate>
      <FormField
        as="select"
        label="Cómo se otorga"
        value={form.source}
        onChange={(v) => onChange("source", v)}
        options={GRANT_SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        hint={hint}
        disabled={pending}
      />
      {purchase ? (
        <FormField
          label="Monto que pagó"
          required
          value={form.amount}
          onChange={(v) => onChange("amount", v)}
          placeholder="149.000"
          hint="En pesos. Lo reconoce el cobro automático cuando llegue."
          error={errors.amount}
          disabled={pending}
        />
      ) : (
        <FormField
          type="date"
          label="Último día (opcional)"
          value={form.endsOn}
          onChange={(v) => onChange("endsOn", v)}
          hint="Vacío = sin fecha de fin. El Sitio sigue publicado hasta ese día inclusive, en hora de Argentina."
          error={errors.endsOn}
          disabled={pending}
        />
      )}
      <FormField
        as="textarea"
        rows={3}
        label="Nota"
        required
        value={form.note}
        onChange={(v) => onChange("note", v)}
        hint="Por qué se otorga. Queda en el historial y en Auditoría; el consultorio no la ve."
        error={errors.note}
        disabled={pending}
      />
      {serverError && <ErrorBox>{serverError}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={pending || !dirty} busy={pending}>
          {pending ? "Otorgando…" : "Otorgar"}
        </Button>
      </div>
    </form>
  );
}

function GrantSiteDrawer({ tenantId, onDone }: { tenantId: string; onDone: () => Promise<void> | void }) {
  const save = usePlatformSave({ errorTo: "inline" });
  const busy = save.isBusy("grant");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<GrantForm>(EMPTY_GRANT_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dirty = isGrantFormDirty(form);
  const serverErrors = Object.fromEntries(Object.entries(save.fieldErrors ?? {}).map(([k, m]) => [k, m[0]]));

  const openDrawer = () => {
    setForm(EMPTY_GRANT_FORM);
    setErrors({});
    save.clearError();
    setOpen(true);
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy) return;
    const v = validateGrantForm(form, toARDateKey(new Date()));
    setErrors(v);
    if (Object.keys(v).length > 0) return;
    const out = await save.run(() => grantTenantSite(buildGrantPayload(tenantId, form)), {
      key: "grant",
      success: (d) => (d.changed ? "Sitio otorgado" : "Ya tenía ese otorgamiento: no hubo cambios."),
    });
    if (out.kind === "ok") {
      setOpen(false);
      await onDone();
    }
  };

  return (
    <>
      <Button type="button" variant="ghost" onClick={openDrawer}>
        Otorgar el Sitio
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Otorgar el Sitio" dirty={dirty} width={480}>
        <GrantSiteForm
          form={form}
          errors={{ ...serverErrors, ...errors }}
          serverError={save.error}
          pending={busy}
          dirty={dirty}
          onChange={(k, val) => {
            setForm((f) => ({ ...f, [k]: val }) as GrantForm);
            if (errors[k]) setErrors((e) => ({ ...e, [k]: "" }));
          }}
          onSubmit={(e) => void onSubmit(e)}
          onCancel={() => setOpen(false)}
        />
      </Drawer>
    </>
  );
}

// ─── Fecha de fin ───

function EndDateDrawer({
  tenantId,
  grant: g,
  todayKey,
  onDone,
}: {
  tenantId: string;
  grant: TenantSiteGrantDTO;
  todayKey: string;
  onDone: () => Promise<void> | void;
}) {
  const save = usePlatformSave({ errorTo: "inline" });
  const busy = save.isBusy("end");
  const [open, setOpen] = useState(false);
  const [endsOn, setEndsOn] = useState(g.endsOn ?? "");
  const [error, setError] = useState<string | null>(null);
  const dirty = endsOn !== (g.endsOn ?? "");

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy) return;
    const err = endDateError(endsOn, todayKey);
    setError(err);
    if (err) return;
    const out = await save.run(
      () => setTenantSiteGrantEnd({ tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt, endsOn }),
      { key: "end", success: (d) => (d.changed ? "Fecha de fin guardada" : "Ya tenía esa fecha: no hubo cambios.") }
    );
    if (out.kind === "ok") {
      setOpen(false);
      await onDone();
    } else if (out.kind === "rejected") {
      await onDone();
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setEndsOn(g.endsOn ?? "");
          setError(null);
          save.clearError();
          setOpen(true);
        }}
      >
        {g.endsOn ? "Cambiar la fecha" : "Poner fecha de fin"}
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Fecha de fin del Sitio" dirty={dirty} width={440}>
        <form onSubmit={(e) => void onSubmit(e)} style={{ display: "grid", gap: 14 }} noValidate>
          <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>
            {grantSummary(g)}. El Sitio sigue publicado hasta ese día inclusive; después la página vuelve al Base y el
            contenido queda guardado.
          </p>
          <FormField
            type="date"
            label="Último día"
            required
            value={endsOn}
            onChange={(v) => {
              setEndsOn(v);
              if (error) setError(null);
            }}
            hint={endsOn ? `Sigue hasta el ${formatDayKeyAR(endsOn)}, en hora de Argentina.` : undefined}
            error={error ?? save.fieldErrors?.endsOn?.[0]}
            disabled={busy}
          />
          {save.error && <ErrorBox>{save.error}</ErrorBox>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !dirty} busy={busy}>
              {busy ? "Guardando…" : "Guardar la fecha"}
            </Button>
          </div>
        </form>
      </Drawer>
    </>
  );
}

// ─── Revocar ───

/** Cuerpo controlado del Drawer «Revocar» (render test con props). */
export function RevokeSiteForm({
  summary,
  reason,
  error,
  serverError,
  pending,
  onChange,
  onSubmit,
  onCancel,
}: {
  summary: string;
  reason: string;
  error: string | null;
  serverError: string | null;
  pending: boolean;
  onChange: (v: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: 14 }} noValidate>
      <p style={{ margin: 0, fontSize: 13, color: "var(--navy-500)", lineHeight: 1.45 }}>
        <strong style={{ color: "var(--navy-900)" }}>{summary}</strong>. Revocar es para un reintegro o un error: la fila
        queda en el historial, la página vuelve al Base si no tiene otro otorgamiento y el contenido queda guardado.
      </p>
      <FormField
        as="textarea"
        rows={4}
        label="Motivo"
        required
        value={reason}
        onChange={onChange}
        hint={`Lo ve el consultorio en «Sitio web». Sin datos de pacientes. ${reason.trim().length}/${SITE_GRANT_REASON_MAX}`}
        error={error ?? undefined}
        disabled={pending}
        autoFocus
      />
      {serverError && <ErrorBox>{serverError}</ErrorBox>}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" disabled={pending} busy={pending}>
          {pending ? "Revocando…" : "Revocar"}
        </Button>
      </div>
    </form>
  );
}

function RevokeDrawer({
  tenantId,
  grant: g,
  onDone,
}: {
  tenantId: string;
  grant: TenantSiteGrantDTO;
  onDone: () => Promise<void> | void;
}) {
  const confirm = useConfirm();
  const save = usePlatformSave({ errorTo: "inline" });
  const busy = save.isBusy("revoke");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (save.busy) return;
    const err = reasonError(reason);
    setError(err);
    if (err) return;
    const ok = await confirm({
      title: "¿Revocar el Sitio?",
      message: `${grantSummary(g)}. No se puede deshacer: para volver a darlo hay que otorgarlo de nuevo.`,
      confirmLabel: "Revocar",
      cancelLabel: "Volver",
      tone: "danger",
    });
    if (!ok) return;
    const out = await save.run(
      () => revokeTenantSiteGrant({ tenantId, grantId: g.id, expectedUpdatedAt: g.updatedAt, reason: reason.trim() }),
      { key: "revoke", success: (d) => (d.changed ? "Sitio revocado" : "Ya estaba revocado: no hubo cambios.") }
    );
    if (out.kind === "ok") {
      setOpen(false);
      await onDone();
    } else if (out.kind === "rejected") {
      setError(out.fieldErrors?.reason?.[0] ?? null);
      await onDone();
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          setReason("");
          setError(null);
          save.clearError();
          setOpen(true);
        }}
      >
        Revocar
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Revocar el Sitio"
        dirty={reason.trim() !== ""}
        dirtyMessage="Tenés un motivo sin guardar. ¿Lo descartás?"
        width={460}
      >
        <RevokeSiteForm
          summary={grantSummary(g)}
          reason={reason}
          error={error}
          serverError={save.error}
          pending={busy}
          onChange={(v) => {
            setReason(v);
            if (error) setError(null);
          }}
          onSubmit={(e) => void onSubmit(e)}
          onCancel={() => setOpen(false)}
        />
      </Drawer>
    </>
  );
}

