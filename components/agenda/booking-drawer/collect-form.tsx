"use client";

/**
 * Cuerpo del modal «Registrar cobro» y lo que comparten sus tres cajas (drawer/Recepción, /sala y Facturación).
 *
 * F2-U (12-nov): separado de `collect-modal.tsx` para que /sala (`desk-pay-modal.tsx`) lo importe SIN `useSaveAction`.
 * El hook trae `step-up-modal`, cuyo `next/dynamic` del challenge de la 2FA los render tests de /sala resuelven en
 * `beforeAll` (mock de `next/dynamic`): eso cargaba `lib/two-factor` → `lib/session` (`cache()` del server) y tiraba 8
 * suites. `collect-modal.tsx` re-exporta todo lo de acá: los imports de siempre siguen andando.
 */
import { useEffect, useRef, useState } from "react";
import { ModalActions } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { PathHintLink } from "@/components/ui/path-hint-link";
import { useToast } from "@/components/ui/toast";
import type { SaveOptions, SaveOutcome, Saveable } from "@/lib/save-action-core";
import { COPAGO_PAYER_COPY, COPAGO_PAYER_FIX_HINT } from "@/lib/booking-insurer-defer-logic";
import type { CopagoPayerErrorCode, CopagoPayerInput, CopagoPayerOk } from "@/lib/booking-insurer-defer-types";
import { COLLECT_COPY, copagoRemainingCents } from "@/lib/booking-collect";
import { formatARS } from "@/lib/format";
import type { PaymentMethod } from "@/lib/payment-method";
import { isStaleError } from "@/lib/reception-view-state";
import { PaymentMethodPicker } from "@/components/billing/payment-method-picker";
import type { DrawerBooking } from "./types";
import type { setBookingCopagoPayer as SetPayerAction } from "@/lib/booking-insurer-defer";
import { copagoPayerArgs, createPayerKeySlot, isCopagoPayerFixBlock, payerBlockParts, type CopagoPayerFixBlock, type CopagoPayerUi } from "./copago-payer";
import styles from "./collect-modal.module.css";

/**
 * F2-U: las actions de F2 se cargan al usarlas (`import()` dinámico, patrón de `use-refund-charge.tsx`). Dos motivos:
 * - este modal lo importan de forma estática Facturación y /sala, y los render tests de esas vistas (as1c, cf5-uim,
 *   sala…) no mockean `lib/booking-insurer-defer`: importarla arriba arrastraba `lib/session` (`cache()` de React
 *   server) y tiraba esas suites enteras;
 * - la referencia de la action baja recién cuando alguien toca «Pasar a la obra social» o «Cobrar al paciente».
 * El guard HD-1 (`server-surface-guard`) cuenta el `import()` dinámico como llamador.
 */
export const setPayer = async (...args: Parameters<typeof SetPayerAction>) =>
  (await import("@/lib/booking-insurer-defer")).setBookingCopagoPayer(...args);
export const payerSuggestion = async (id: string) => (await import("@/lib/booking-insurer-defer")).getCopagoPayerSuggestion(id);

/** Lo que el modal le devuelve a la fila del drawer: la versión nueva del turno y el medio que guardó el server. */
export type CollectResult = { updatedAt: string; method: PaymentMethod | null };

/** Marcar sin medio no existe (decisión 5 del 19-oct): el mismo copy que devuelve el server. Puro, para el test. */
export function validateCollect(
  method: PaymentMethod | null
): { ok: true; method: PaymentMethod } | { ok: false; error: string } {
  return method ? { ok: true, method } : { ok: false, error: COLLECT_COPY.methodRequired };
}

/**
 * [TP-3c] Lo que cobra el modal del drawer: lo que FALTA = copago − seña pagada por Mercado Pago (`onlineDepositCents`,
 * C-TP10). Es la misma cuenta que valida `setBookingCopagoPaid` en el server; antes iba `deposits: []` y con seña el
 * modal ofrecía el copago entero (la seña se cobraba dos veces). Puro, para el test.
 */
export function collectAmountFor(booking: Pick<DrawerBooking, "copagoCents" | "onlineDepositCents">): {
  amountCents: number;
  depositCents: number;
} {
  const depositCents = booking.onlineDepositCents ?? 0;
  return {
    amountCents: copagoRemainingCents({ resolvedCopagoCents: booking.copagoCents, onlineDepositCents: depositCents }),
    depositCents,
  };
}

/**
 * F2-U: la opción «Lo paga la obra social» del modal de cobro.
 * - `option`: el chip «Obra social», aparte de los medios (no es un `PaymentMethod`, no entra plata y no va a
 *   `rememberPaymentMethod`). Elegirlo vacía el medio y elegir un medio lo apaga: son excluyentes.
 * - `blocked`: la cobertura es real pero falta cargar algo (P2 = a); se dice qué y dónde, con `PathHintLink`.
 */
export type CollectInsurer =
  | { kind: "option"; selected: boolean; onToggle: () => void }
  | { kind: "blocked"; block: CopagoPayerFixBlock };

/** El motivo del bloqueo P2 con el lugar linkeado (Obras sociales de Configuración). */
export function CopagoPayerBlockNote({ block }: { block: CopagoPayerFixBlock }) {
  const parts = payerBlockParts(block);
  return (
    <p className={styles.blocked} data-testid="collect-insurer-blocked" role="note">
      {parts.before}
      {parts.linked && <PathHintLink hint={COPAGO_PAYER_FIX_HINT} />}
      {parts.after}
    </p>
  );
}

/** Lo que el modal necesita de la fila para pasar el cobro a la OS (o volverlo al paciente). */
export type PayerTarget = { id: string; updatedAt: string | Date };

/** Lo que el hook usa del guardado: el `run` de `useSaveAction` (o `useGuardedSaver`) y si hay uno en vuelo. */
export type PayerSaver = {
  run<T>(fn: () => Promise<Saveable<T> | null>, options?: SaveOptions<T>): Promise<SaveOutcome<T>>;
  busy: boolean;
};

/** = `SAVE_COPY.network` / `.digest` (`lib/save-action-core.ts`); repetido para no importar el módulo con sus deps. */
const GUARDED_COPY = {
  network: "No pudimos conectar. Revisá la conexión y probá de nuevo.",
  digest: "Algo falló al guardar. Probá de nuevo en un momento.",
} as const;

/**
 * El guardado de «Lo paga la obra social» en /sala, con el contrato de `useSaveAction` que usa este modal (compuerta
 * sincrónica sin doble envío, `busy` para «Guardando…», un throw nunca sube al error boundary y vuelve `thrown`), sin
 * importarlo: `useSaveAction` trae `step-up-modal` y su `next/dynamic` de la 2FA, que los render tests de /sala
 * resuelven con su mock de `next/dynamic` y que cargaba `lib/two-factor` → `lib/session` (8 suites rotas). La acción
 * de F2 no pide step-up y el modo lectura vuelve como `{ ok:false }` (`withReadOnlyResult`): lo que suma el hook no
 * aplica acá. Si el integrador suma `vi.mock("@/lib/two-factor")` a esas suites, /sala puede pasar a `useSaveAction`.
 */
export function useGuardedSaver(): PayerSaver {
  const gate = useRef(false);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    async run<T>(fn: () => Promise<Saveable<T> | null>): Promise<SaveOutcome<T>> {
      if (gate.current) return { kind: "skipped" };
      gate.current = true;
      setBusy(true);
      try {
        const r = await fn();
        if (r == null) return { kind: "cancelled" };
        return r.ok ? { kind: "ok", data: r.data } : { kind: "rejected", error: r.error };
      } catch (err) {
        const m = err && typeof err === "object" ? (err as { message?: unknown }).message : null;
        const net = typeof m === "string" && /failed to fetch|load failed|networkerror/i.test(m);
        return { kind: "thrown", error: net ? GUARDED_COPY.network : GUARDED_COPY.digest };
      } finally {
        gate.current = false;
        setBusy(false);
      }
    },
  };
}

/**
 * F2-U · estado y envío de «Lo paga la obra social» en un modal de cobro (drawer, Recepción, /sala y Facturación).
 *
 * - `save` = el `useSaveAction()` de quien lo monta (AGENTS §5: «Guardando…» en el mismo clic, sin doble envío y sin
 *   throw al error boundary); /sala pasa `useGuardedSaver()` (ver su cabecera). `errorTo: "none"`: el copy depende del código (un bloqueo P2 se pinta en el modal con el link, un stale
 *   lo maneja cada superficie con su aviso).
 * - `idempotencyKey` = una por apertura del modal (`createPayerKeySlot`): un reintento de la misma apertura reusa la
 *   clave y el server devuelve `replayed` sin escribir dos veces; abrir de nuevo genera otra.
 * - `expectedUpdatedAt` = el de la fila que se ve (lock optimista, `copagoPayerArgs`).
 */
export function useCopagoPayerChoice(openId: string | null, ui: CopagoPayerUi, save: PayerSaver) {
  const toast = useToast();
  const [selected, setSelected] = useState(false);
  const [serverBlock, setServerBlock] = useState<CopagoPayerFixBlock | null>(null);
  const slot = useRef(createPayerKeySlot()).current;
  useEffect(() => {
    setSelected(false);
    setServerBlock(null);
    slot.reset();
  }, [openId, slot]);

  const insurer: CollectInsurer | null = serverBlock
    ? { kind: "blocked", block: serverBlock }
    : ui?.kind === "insurer"
      ? { kind: "option", selected, onToggle: () => setSelected((v) => !v) }
      : ui?.kind === "blocked"
        ? { kind: "blocked", block: ui.block }
        : null;

  /**
   * Manda «Lo paga la obra social». `onOk` recibe lo que devolvió el server (`withCopagoPayer` lo aplica a la fila);
   * `onStale` = el turno cambió en otra sesión (cada superficie lo avisa a su manera). Devuelve si salió.
   */
  async function submitInsurer(row: PayerTarget, h: { onOk: (d: CopagoPayerOk) => void; onStale: () => void }): Promise<boolean> {
    // En un objeto y no en un `let`: TS no ve la asignación adentro del callback y angostaría el `let` a `null`.
    const seen: { code: CopagoPayerErrorCode | null } = { code: null };
    const input: CopagoPayerInput = { to: "insurer" };
    const out = await save.run(
      async () => {
        const r = await setPayer(...copagoPayerArgs(row, input, slot.keyFor(row.id)));
        if (!r.ok) seen.code = r.code;
        return r;
      },
      { key: "payer", errorTo: "none" }
    );
    if (out.kind === "ok") {
      toast.success(COPAGO_PAYER_COPY.insurerDone);
      h.onOk(out.data);
      return true;
    }
    if (out.kind !== "rejected" && out.kind !== "thrown") return false;
    const code = seen.code;
    if (code === "stale" || isStaleError(out.error)) {
      h.onStale();
      return false;
    }
    if (isCopagoPayerFixBlock(code)) {
      // La fila decía otra cosa (el cable no trae el arancel): el motivo queda en el modal, con el link.
      setServerBlock(code);
      setSelected(false);
      return false;
    }
    toast.error(COPAGO_PAYER_COPY.insurerFailed, { description: out.error });
    return false;
  }

  // F2R-3: si la opción desaparece (cambió la fila), el chip elegido no puede seguir mandando «Pasar a la obra social»
  // mientras el botón ya dice «Marcar pagado».
  return { insurer, selected: selected && insurer?.kind === "option", setSelected, submitInsurer, busy: save.busy };
}

/**
 * Cuerpo del modal (exportado para el render test: el `Modal` monta por portal recién hidratado y en el render de
 * servidor no pinta nada). Mismo layout que «Registrar cobro» de /sala (`desk-pay-modal.tsx`), con `ModalActions`
 * para que bajo 640 px los botones se apilen a 44 px (los chips del picker ya miden 44).
 *
 * `imputation` (T3-Y): la línea «Se imputa a …» de `collectImputationLine`, obligatoria para que ningún caller (drawer
 * o Facturación) la pueda olvidar.
 */
export function CollectForm({
  amountCents,
  depositCents = 0,
  imputation,
  method,
  onMethod,
  error,
  saving,
  onCancel,
  onConfirm,
  insurer = null,
}: {
  amountCents: number;
  /**
   * [TP-3c] Seña ya pagada por Mercado Pago (`onlineDepositCents`). Con seña, `amountCents` es lo que FALTA y el modal
   * lo dice: sin la línea, «Importe $ 14.000» de un turno de $ 20.000 parecía un error de copago. Opcional: Facturación
   * y /sala lo pasan cuando lo tengan (TP-3f1/3f2).
   */
  depositCents?: number;
  imputation: string;
  method: PaymentMethod | null;
  onMethod: (m: PaymentMethod) => void;
  error: string | null;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /**
   * F2-U: «Lo paga la obra social» (`CollectInsurer`). Ausente/null = la opción no aplica y el modal es el de siempre.
   * Con `selected`, «Confirmar» llama a la action de F2 (lo arma el caller) y no a la del cobro.
   */
  insurer?: CollectInsurer | null;
}) {
  const toInsurer = insurer?.kind === "option" && insurer.selected;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 12,
          padding: "14px 16px",
          borderRadius: 14,
          background: "var(--bg-panel)",
          color: "var(--navy-500)",
          fontSize: 14,
        }}
      >
        <span>Importe</span>
        <b style={{ fontSize: 28, fontWeight: 650, lineHeight: 1, color: "var(--navy-900)", fontVariantNumeric: "tabular-nums" }}>
          {formatARS(amountCents)}
        </b>
      </div>
      {depositCents > 0 && (
        // Literal acá y no `BOOKING_MONEY_COPY` (lib/online-payments-copy.ts): `CollectForm` viaja estático en
        // Facturación (`/pacientes/[id]`, techo +0 en T5) y el objeto de copy entero pesaba más que esta línea.
        <p data-testid="collect-deposit" style={{ margin: 0, fontSize: 13, color: "var(--navy-500)" }}>
          Seña pagada por Mercado Pago · {formatARS(depositCents)}. Se cobra lo que falta.
        </p>
      )}
      <p data-testid="collect-imputation" style={{ margin: 0, fontSize: 14, fontWeight: 600, color: "var(--navy-900)" }}>
        {imputation}
      </p>
      <PaymentMethodPicker value={method} onChange={onMethod} disabled={saving} error={error} />
      {insurer?.kind === "option" && (
        <div className={styles.payer} data-testid="collect-insurer">
          <span className={styles.payerLegend}>¿No lo paga el paciente?</span>
          <button
            type="button"
            className={styles.chip}
            aria-pressed={insurer.selected}
            disabled={saving}
            onClick={insurer.onToggle}
          >
            {COPAGO_PAYER_COPY.insurerOption}
          </button>
        </div>
      )}
      {insurer?.kind === "blocked" && <CopagoPayerBlockNote block={insurer.block} />}
      <p data-testid="collect-note" className={styles.note}>
        {toInsurer
          ? "No entra plata: el turno sale de «Por cobrar» y la parte de la obra social queda pendiente en Facturación."
          : "Queda registrado como pagado en el turno, con el medio que elegiste."}
      </p>
      <ModalActions>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button type="button" variant="primary" onClick={onConfirm} disabled={saving} aria-busy={saving || undefined}>
          {toInsurer
            ? saving
              ? "Guardando…"
              : COPAGO_PAYER_COPY.insurerConfirm
            : saving
              ? "Registrando…"
              : `Marcar pagado · ${formatARS(amountCents)}`}
        </Button>
      </ModalActions>
    </div>
  );
}

/**
 * Elegir «Obra social» vacía el medio (son excluyentes: el cobro va a uno o al otro). El medio lo apaga en `onMethod`.
 * Exportado: /sala y Facturación arman el mismo par con su propio estado del medio.
 */
export function withInsurerToggle(insurer: CollectInsurer | null, clearMethod: () => void): CollectInsurer | null {
  if (insurer?.kind !== "option") return insurer;
  return {
    ...insurer,
    onToggle: () => {
      if (!insurer.selected) clearMethod();
      insurer.onToggle();
    },
  };
}
