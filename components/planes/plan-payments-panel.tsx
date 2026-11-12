"use client";

/**
 * [PP-STAFF3] «Pagos del plan» en el detalle del plan (C-PP-M5; P3, P5, P6; plan §33 §5.5 W4). Diferido: lo baja la
 * card por `next/dynamic` recién al abrirse (`PlanPaymentsSection`), y pide su lectura (`getPlanPaymentPanel`) al montar.
 *
 * Qué muestra, de arriba abajo:
 *   1. «Cobro desde el portal»: el modo del plan (o «como el consultorio») y «Cambiar» → drawer con el radio (D-PP-18).
 *      Solo quien edita el plan (`plans.manage`); el modo decide SOLO los botones del portal (P6).
 *   2. El link de pago del plan vivo (si hay) con «Copiar link»; en proceso en Mercado Pago → el aviso, sin botón.
 *   3. «Link de pago del plan» (P6: el staff puede siempre, sin mirar el modo) → drawer: genera o reusa
 *      (`planLinkAction` en el server: mismo monto y vigente = el mismo; otro monto = anula y crea) y comparte.
 *   4. «Crédito del plan» (pagado − asignado, E-2) con «Aplicar crédito» (`applyPlanCredit`).
 *   5. Los turnos cubiertos por el plan («Pagado con el plan» / «Parte paga con el plan $ X», D-PLANPAY-6), de cualquier
 *      profesional (P5).
 *
 * Toda escritura por `useSaveAction` (AGENTS §5). Después de escribir: `onChanged` (la card recarga planes y saldos, así
 * el P3 de arriba se actualiza) + relectura del panel.
 */
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { Drawer, DRAWER_FOOTER_ATTR } from "@/components/ui/drawer";
import { useToast } from "@/components/ui/toast";
import { useSaveAction } from "@/hooks/use-save-action";
import { formatARS } from "@/lib/format";
import { formatArDateTime } from "@/lib/mp-receipt";
import { MAX_ONLINE_CHARGE_CENTS } from "@/lib/online-charge-logic";
import { applyPlanCredit, createPlanPaymentLink } from "@/lib/plan-payments";
import { getPlanPaymentPanel, setPlanPaymentMode } from "@/lib/plan-payments-staff";
import {
  PLAN_MODE_COPY,
  PLAN_PAYMENTS_PANEL_COPY as C,
  type PlanPaymentPanelAllocation,
  type PlanPaymentPanelDTO,
  type PlanPaymentPanelResult,
} from "@/lib/plan-payments-staff-types";
import { PlanPaymentModeField, type PlanPaymentModeValue } from "@/components/planes/plan-payment-mode-field";
import tap from "@/components/planes/planes-mobile.module.css";

// El compartir (WhatsApp, email) ya es diferido en el resto de las superficies (§25.11): acá también.
const PaymentLinkShare = dynamic(() => import("@/components/payments/payment-link-share").then((m) => m.PaymentLinkShare), {
  ssr: false,
});

export type Load = { kind: "loading" } | { kind: "error"; error: string } | { kind: "hidden" } | { kind: "ready"; data: PlanPaymentPanelDTO };

export type PlanPaymentsPanelProps = {
  programId: string;
  /** «Falta pagar» del saldo del plan (P3, `PlanBalanceDTO.dueCents`; null = sin precio). */
  dueCents: number | null;
  archived: boolean;
  /** Después de escribir: la card recarga planes y saldos. */
  onChanged: () => void;
};

/** Texto de cada turno cubierto (puro, para el test). */
export function allocationLine(a: PlanPaymentPanelAllocation): { when: string; label: string } {
  const dead = a.bookingStatus === "CANCELLED" || a.bookingStatus === "NO_SHOW";
  return {
    when: formatArDateTime(a.scheduledFor),
    label: [a.covered ? C.allocationCovered : C.allocationPart(formatARS(a.cents)), dead ? C.allocationDead : null].filter(Boolean).join(" · "),
  };
}

/** ¿Se ofrece «Link de pago del plan»? (puro). P6: sin mirar el modo; el server decide el monto y lo demás. */
export function showPlanLinkButton(d: Pick<PlanPaymentPanelDTO, "canCollect" | "linkable" | "liveLink">, dueCents: number | null, archived: boolean): boolean {
  if (archived || !d.canCollect || !d.linkable) return false;
  if (d.liveLink?.status === "AUTHORIZED") return false; // en proceso: el server lo bloquearía igual (in-flight)
  return (dueCents ?? 0) > 0;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const sectionTitle: CSSProperties = { margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--navy-400)" };
const rowLine: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "space-between" };
const muted: CSSProperties = { margin: 0, fontSize: 12.5, color: "var(--navy-500)", lineHeight: 1.45 };

/**
 * Qué pinta el panel con la respuesta de `getPlanPaymentPanel`. Sin permiso (ni cobra ni edita el plan) el panel no
 * aparece: no es un error que haya que mostrar. Hallazgo 160 (W4R-6): se decide por `code: "no-access"`, no por el
 * texto del error (antes se comparaba el prefijo del copy de NO_ACCESS, que un cambio de copy rompía). `[PP-ZF4-3]`.
 */
export function planPaymentPanelLoad(r: PlanPaymentPanelResult): Load {
  if (r.ok) return { kind: "ready", data: r.data };
  return r.code === "no-access" ? { kind: "hidden" } : { kind: "error", error: r.error };
}

export function PlanPaymentsPanel({ programId, dueCents, archived, onChanged }: PlanPaymentsPanelProps) {
  const toast = useToast();
  const save = useSaveAction();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [drawer, setDrawer] = useState<"mode" | "link" | null>(null);

  useEffect(() => {
    let alive = true;
    getPlanPaymentPanel({ programId })
      .then((r) => {
        if (!alive) return;
        setLoad(planPaymentPanelLoad(r));
      })
      .catch(() => {
        if (alive) setLoad({ kind: "error", error: C.loadError });
      });
    return () => {
      alive = false;
    };
  }, [programId, reload]);

  const refresh = useCallback(() => {
    setReload((n) => n + 1);
    onChanged();
  }, [onChanged]);

  if (load.kind === "hidden") return null;
  if (load.kind === "loading") {
    return (
      <p aria-busy="true" style={muted}>
        {C.loading}
      </p>
    );
  }
  if (load.kind === "error") {
    return (
      <div role="alert" style={{ ...rowLine, justifyContent: "flex-start" }}>
        <span style={{ fontSize: 12.5, color: "var(--danger-fg)" }}>{load.error}</span>
        <Button type="button" variant="ghost" size="md" onClick={() => setReload((n) => n + 1)}>
          {C.retry}
        </Button>
      </div>
    );
  }

  const d = load.data;
  const live = d.liveLink;
  const applyCredit = async () => {
    const out = await save.run(() => applyPlanCredit({ programId }), {
      key: "credit",
      success: (r) => C.creditApplied(r.coveredBookings),
    });
    if (out.kind === "ok") refresh();
  };

  return (
    <div data-testid="plan-payments-panel" style={{ display: "grid", gap: 12 }}>
      {/* 1. Modo de cobro desde el portal */}
      <div style={rowLine} data-plan-mode={d.mode.own ?? "inherit"}>
        <span style={{ fontSize: 13, color: "var(--navy-700)" }}>
          <strong style={{ fontWeight: 700 }}>{PLAN_MODE_COPY.title}:</strong> {PLAN_MODE_COPY.current(d.mode.own, d.mode.clinic)}
        </span>
        {d.canEditMode && !archived && (
          <Button type="button" variant="ghost" size="md" onClick={() => setDrawer("mode")} disabled={save.busy}>
            {PLAN_MODE_COPY.change}
          </Button>
        )}
      </div>

      {/* 2. Link vivo */}
      {live && live.status === "AUTHORIZED" && (
        <p role="status" style={muted}>
          {C.liveLinkInFlight(formatARS(live.amountCents))}
        </p>
      )}
      {live && live.status === "ACTIVE" && live.url && (
        <LiveLinkRow url={live.url} amountCents={live.amountCents} expiresAt={live.expiresAt} onCopied={(ok) => (ok ? toast.success(C.copied) : toast.error(C.copyFailed))} />
      )}

      {/* 3. Link de pago del plan (P6) */}
      {showPlanLinkButton(d, dueCents, archived) && (
        <div style={{ display: "grid", gap: 4 }}>
          <div>
            {/* busy-ok: solo abre el drawer (que tiene su propio «Generando…»); se apaga mientras «Aplicar crédito» guarda. */}
            <Button type="button" variant="primary" size="md" onClick={() => setDrawer("link")} disabled={save.busy}>
              {C.link}
            </Button>
          </div>
          <p style={muted}>{live?.status === "ACTIVE" ? C.liveLinkReplace : C.linkHint}</p>
        </div>
      )}
      {d.inProcessCents > 0 && !(live && live.status === "AUTHORIZED") && <p style={muted}>{C.inProcess(formatARS(d.inProcessCents))}</p>}

      {/* 4. Crédito del plan */}
      {d.creditCents > 0 && (
        <div data-testid="plan-credit" style={{ display: "grid", gap: 6, padding: 12, borderRadius: "var(--r-sm)", background: "var(--sky-50)", border: "1px solid var(--sky-200)" }}>
          <div style={rowLine}>
            <span style={{ fontSize: 13, color: "var(--navy-900)" }}>
              <strong style={{ fontWeight: 700 }}>{C.creditTitle}:</strong> <span className="k-mono">{formatARS(d.creditCents)}</span>
            </span>
            {d.canCollect && !archived && (
              <Button type="button" variant="ghost" size="md" busy={save.isBusy("credit")} busyText={C.applyingCredit} disabled={save.busy} onClick={() => void applyCredit()}>
                {C.applyCredit}
              </Button>
            )}
          </div>
          <p style={muted}>{C.creditHint}</p>
        </div>
      )}

      {/* 5. Turnos cubiertos */}
      <div style={{ display: "grid", gap: 6 }}>
        <h4 style={sectionTitle}>{C.allocationsTitle}</h4>
        {d.allocations.length === 0 ? (
          <p style={muted}>{C.noAllocations}</p>
        ) : (
          <ul data-testid="plan-allocations" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
            {d.allocations.map((a) => {
              const l = allocationLine(a);
              return (
                <li key={a.bookingId} data-booking={a.bookingId} data-covered={a.covered ? "" : undefined} style={{ ...rowLine, fontSize: 12.5, color: "var(--navy-700)" }}>
                  <span>{l.when}</span>
                  <span style={{ fontWeight: 600, color: a.covered ? "var(--lime-700)" : "var(--navy-700)" }}>{l.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {drawer === "mode" && (
        <PlanPaymentModeDrawer
          programId={programId}
          initial={d.mode.own}
          clinic={d.mode.clinic}
          onClose={() => setDrawer(null)}
          onSaved={() => {
            setDrawer(null);
            setReload((n) => n + 1);
          }}
        />
      )}
      {drawer === "link" && (
        <PlanLinkDrawer
          programId={programId}
          dueCents={dueCents ?? 0}
          onClose={() => setDrawer(null)}
          onCreated={() => setReload((n) => n + 1)}
        />
      )}
    </div>
  );
}

function LiveLinkRow({ url, amountCents, expiresAt, onCopied }: { url: string; amountCents: number; expiresAt: string; onCopied: (ok: boolean) => void }) {
  return (
    <div data-testid="plan-live-link" style={{ display: "grid", gap: 6 }}>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--navy-700)" }}>{C.liveLink(formatARS(amountCents), formatArDateTime(expiresAt))}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", minWidth: 0 }}>
        <input className="k-input" readOnly value={url} aria-label={C.link} onFocus={(e) => e.currentTarget.select()} style={{ flex: "1 1 220px", minWidth: 0 }} />
        <Button type="button" variant="ghost" size="md" onClick={() => void copyText(url).then(onCopied)}>
          {C.copy}
        </Button>
      </div>
    </div>
  );
}

// ── Drawer «Cobro desde el portal» ─────────────────────────────────────────────────────────────────────────────────

function PlanPaymentModeDrawer({
  programId,
  initial,
  clinic,
  onClose,
  onSaved,
}: {
  programId: string;
  initial: PlanPaymentModeValue;
  clinic: PlanPaymentPanelDTO["mode"]["clinic"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const save = useSaveAction({ errorTo: "inline" });
  const [value, setValue] = useState<PlanPaymentModeValue>(initial);
  const dirty = value !== initial;
  const submit = async () => {
    if (save.busy) return;
    if (!dirty) return onClose();
    const out = await save.run(() => setPlanPaymentMode({ programId, mode: value }), { key: "mode", success: PLAN_MODE_COPY.saved });
    if (out.kind === "ok") onSaved();
  };
  return (
    <Drawer open onClose={onClose} title={PLAN_MODE_COPY.drawerTitle} width={460} dirty={dirty && !save.busy} dirtyMessage={PLAN_MODE_COPY.dirty}>
      <div className={tap.tapScope} style={{ display: "grid", gap: 14 }}>
        <PlanPaymentModeField value={value} onChange={setValue} clinic={clinic} disabled={save.busy} />
        {save.error && (
          <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--danger-fg)" }}>
            {save.error}
          </p>
        )}
        <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button type="button" variant="primary" size="md" onClick={() => void submit()} disabled={save.busy || !dirty} busy={save.isBusy("mode")} busyText="Guardando…">
            {PLAN_MODE_COPY.save}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}

// ── Drawer «Link de pago del plan» ─────────────────────────────────────────────────────────────────────────────────

type Created = { chargeId: string; url: string; amountCents: number; expiresAt: string; accountKind: "PRACTITIONER" | "CLINIC"; capped: boolean; reused: boolean };

export const PLAN_LINK_DRAWER_COPY = {
  amount: (amount: string) => `Se cobra lo que falta del plan: ${amount}.`,
  generate: "Generar link",
  account: { CLINIC: "Cobra la cuenta de Mercado Pago del consultorio.", PRACTITIONER: "Cobra la cuenta de Mercado Pago del profesional responsable del plan." },
  readyFor: (amount: string, until: string) => `Link por ${amount} · vence ${until}`,
  /** = `PLAN_PAY_COPY.capped` (lib/plan-payment-logic.ts), sin arrastrar la lógica de asignación a este chunk. */
  capped: (dueCents: number) =>
    `Mercado Pago cobra hasta ${formatARS(MAX_ONLINE_CHARGE_CENTS)} por pago. Faltan ${formatARS(dueCents)}: el resto se paga después.`,
  close: "Listo",
} as const;

/**
 * UUID v4 (el zod de `createPlanPaymentLink` exige `uuid()`, no la clave libre de `newIdempotencyKey`). Sin
 * `crypto.randomUUID` (contexto no seguro) se arma con `getRandomValues`, que existe en todos los navegadores.
 */
function newKey(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function PlanLinkDrawer({ programId, dueCents, onClose, onCreated }: { programId: string; dueCents: number; onClose: () => void; onCreated: () => void }) {
  const save = useSaveAction({ errorTo: "inline" });
  // Una clave por instancia del drawer (AGENTS §4): un reintento tras un error de red manda la MISMA clave y el server
  // devuelve el mismo link en vez de crear dos (`plan:<programId>:<uuid>`, replay).
  const key = useRef(newKey());
  const [created, setCreated] = useState<Created | null>(null);

  const generate = async () => {
    const out = await save.run(() => createPlanPaymentLink({ programId, idempotencyKey: key.current }), {
      key: "link",
      success: (r) => (r.reused ? C.linkReused : C.linkNew),
    });
    if (out.kind === "ok") {
      setCreated(out.data);
      onCreated();
    }
  };

  return (
    <Drawer open onClose={onClose} title={C.link} width={480}>
      <div className={tap.tapScope} style={{ display: "grid", gap: 14 }} data-testid="plan-link-drawer">
        {!created ? (
          <>
            <p style={{ margin: 0, fontSize: 14, color: "var(--navy-900)" }}>{PLAN_LINK_DRAWER_COPY.amount(formatARS(dueCents))}</p>
            <p style={muted}>{C.linkHint}</p>
            {save.error && (
              <p role="alert" className="k-alert" style={{ margin: 0 }}>
                {save.error}
              </p>
            )}
            <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
              <Button type="button" variant="ghost" size="md" onClick={onClose} disabled={save.busy}>
                Cancelar
              </Button>
              <Button type="button" variant="primary" size="md" onClick={() => void generate()} disabled={save.busy} busy={save.isBusy("link")} busyText={C.linkBusy}>
                {PLAN_LINK_DRAWER_COPY.generate}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p role="status" style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>
              {created.reused ? C.linkReused : C.linkNew}
            </p>
            <p style={{ margin: 0, fontSize: 13.5, color: "var(--navy-700)" }}>
              {PLAN_LINK_DRAWER_COPY.readyFor(formatARS(created.amountCents), formatArDateTime(created.expiresAt))}
            </p>
            <p style={muted}>{PLAN_LINK_DRAWER_COPY.account[created.accountKind]}</p>
            {created.capped && <p style={muted}>{PLAN_LINK_DRAWER_COPY.capped(dueCents)}</p>}
            <input className="k-input" readOnly value={created.url} aria-label={C.link} onFocus={(e) => e.currentTarget.select()} />
            <PaymentLinkShare chargeId={created.chargeId} url={created.url} patientName="" />
            <div {...{ [DRAWER_FOOTER_ATTR]: "" }} style={{ display: "flex", justifyContent: "flex-end" }}>
              <Button type="button" variant="primary" size="md" onClick={onClose}>
                {PLAN_LINK_DRAWER_COPY.close}
              </Button>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
