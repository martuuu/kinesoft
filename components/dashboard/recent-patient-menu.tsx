"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { IconArrow, IconCheck, IconPlus, IconX } from "@/components/ui/icons";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { statusToastPayload } from "@/components/agenda/booking-drawer/status-actions";
import { setBookingStatus } from "@/lib/bookings";
import { classifyThrown } from "@/lib/save-action-core";
import { redactedMessageFor, useWriteNetMode } from "@/components/layout/write-rejection-net";
import {
  forcePromptConfirm,
  nextForcePrompt,
  withForce,
  type ForceFlags,
} from "@/lib/booking-force-flags";
import { feePromptToAsk, isFeePromptLoop, useBookingClose, withFee, type FeeDecision, type FeePrompt } from "@/hooks/use-booking-close";
import { FEE_PROMPT_COPY, feeSuccessText } from "@/components/agenda/booking-drawer/fee-prompt-copy";
import type { DashboardData } from "@/lib/dashboard";
import styles from "./dashboard.module.css";

/**
 * Menú de acciones rápidas de una fila de «Pacientes recientes» (abrir HC, marcar realizado/ausente, nuevo turno).
 * Ver el contrato completo (acceso `basic`, optimistic lock, confirmaciones de forzado) en `recent-patients.tsx`.
 *
 * PF1.1-dashboard (C-PF2): módulo aparte, bajado con `next/dynamic` al abrir el «⋯» (precarga en hover/foco). Trae la
 * action de turnos, `useConfirm` y los flags de forzado, que ninguna carga del tablero necesita hasta el click.
 */
type QuickStatus = "CONFIRMED" | "COMPLETED" | "NO_SHOW";

export function QuickMenu({
  patient,
  onClose,
}: {
  patient: DashboardData["recent"][number];
  onClose: () => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const { askFee } = useBookingClose();
  const toast = useToast();
  const netMode = useWriteNetMode();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // CF5-D: qué botón dice «Guardando…». Se marca en el click (sincrónico), no cuando arranca la transición; el ref
  // frena el doble click mientras la action vuela (antes los dos clicks mandaban dos cambios de estado).
  const [busyStatus, setBusyStatus] = useState<QuickStatus | null>(null);
  const inFlight = useRef(false);
  const canEdit = patient.access === "full" && !!patient.nextBookingId;

  // BC3 (C-AUS3, AUS-U1): `fee` = la respuesta a la pregunta del cargo por ausencia, en el reenvío.
  const setStatus = async (status: QuickStatus, fee?: FeeDecision): Promise<void> => {
    if (!canEdit || inFlight.current) return;
    inFlight.current = true;
    setBusyStatus(status);
    setError(null);
    // BC3 (C-AUS3): «Ausente» con multa → el server devuelve la pregunta sin escribir. La transition se resuelve CON la
    // pregunta (no la abre adentro: regla CF5-ZF6) y el diálogo sale acá afuera; después se reenvía con la respuesta
    // (cerrar = «No cobrar», E7). Una multa nueva vuelve a preguntar; la misma ya contestada es error, sin loop.
    const feeAsk = await new Promise<FeePrompt | null>((settle) => {
      // CF5-D (§0 del diseño): un throw adentro de una transición async no es silencioso, tira la pantalla entera al
      // `error.tsx` («Algo salió mal»). Antes no había try: sin red, marcar «Realizado» desde Inicio rompía Inicio.
      start(async () => {
        try {
          let force: ForceFlags = {};
          // Cupo, superposición y (B5.7) bloqueo / fuera de horario: se confirma y se re-llama acumulando el flag
          // (`lib/booking-force-flags.ts`). En un loop y no recursivo, para que el «Guardando…» y el freno de doble
          // click duren hasta el final (cada flag se pide una sola vez: termina).
          for (;;) {
            const r = await setBookingStatus(
              patient.nextBookingId!,
              status,
              patient.nextBookingUpdatedAt ? new Date(patient.nextBookingUpdatedAt).toISOString() : undefined,
              withFee(force, fee)
            );
            if (r.ok) {
              // CF5-D: antes no había confirmación; el menú se cerraba y nada decía que el cambio se guardó.
              const payload = statusToastPayload(status, { description: feeSuccessText(fee ? { decision: fee } : null) });
              toast.success(payload.title, payload.options);
              // C-PF4: el éxito pasa por `updateBooking`, que hace `revalidatePath("/dashboard")`: Next trae el RSC nuevo
              // con la respuesta de la action (KPIs y, desde CF5-D, también el gráfico: `chartSync`).
              onClose();
              return;
            }
            const asked = feePromptToAsk(r, fee);
            if (asked) {
              settle(asked);
              return;
            }
            if (isFeePromptLoop(r, fee)) {
              setError(FEE_PROMPT_COPY.loop);
              return;
            }
            const prompt = nextForcePrompt(r, force);
            if (prompt) {
              if (!(await confirm(forcePromptConfirm(prompt, "edit")))) return;
              force = withForce(force, prompt);
              continue;
            }
            setError(r.error);
            // Un rechazo por lock ("stale") deja el `updatedAt` viejo en pantalla:
            // refrescamos para que el próximo intento use el valor actual.
            // refresh-ok: el rechazo sale de `updateBooking` antes de cualquier `revalidatePath` (no hay RSC nuevo).
            router.refresh();
            return;
          }
        } catch (err) {
          // CF5-ZF3 (ZB-14): el copy sale del núcleo del guardado (`classifyThrown`, el mismo de `useSaveAction`). Antes
          // `thrownActionText` lo repetía con los mismos literales y, si cambiaba `SAVE_COPY`, Inicio quedaba distinto. Con
          // el contexto de la red: un error redactado en modo lectura o en soporte dice lo que es, no el genérico.
          const c = classifyThrown(err, {
            redactedMessage: (e) => redactedMessageFor(netMode, window.location.pathname, e),
          });
          // `redirect()`/`notFound()` de Next (sesión vencida): no es un error de guardado, que lo maneje Next.
          if (c.kind === "rethrow") throw err;
          setError(c.message);
        } finally {
          inFlight.current = false;
          setBusyStatus(null);
          settle(null);
        }
      });
    });
    if (feeAsk) await setStatus(status, await askFee(feeAsk));
  };

  return (
    // PF1.1-dashboard (C-PF1): entrada por CSS (`.menuPop`), sin animación de salida; antes un componente `motion` de framer +
    // `AnimatePresence`, que metían framer completo en el JS inicial del tablero.
    <div
      role="menu"
      aria-label={`Acciones de ${patient.name}`}
      className={`k-glass-strong ${styles.menuPop}`}
      style={{
        position: "absolute",
        top: 44,
        right: 6,
        width: 220,
        borderRadius: 12,
        padding: 6,
        zIndex: 25,
      }}
    >
      <MenuLink
        href={`/pacientes/${patient.id}`}
        icon={<IconArrow size={12} />}
        label={patient.access === "full" ? "Abrir historia clínica" : "Ver ficha"}
      />
      {patient.nextBookingAt && (
        <>
          <Divider />
          <div
            style={{
              padding: "8px 12px",
              fontSize: 10.5,
              color: "var(--navy-400)",
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
            }}
          >
            Próximo turno · {new Date(patient.nextBookingAt).toLocaleString("es-AR", {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "America/Argentina/Buenos_Aires",
            })}
          </div>
          {canEdit && (
            <>
              <MenuButton
                disabled={pending || busyStatus !== null}
                busy={busyStatus === "COMPLETED"}
                icon={<IconCheck size={12} stroke={3} />}
                label="Marcar realizado"
                onClick={() => void setStatus("COMPLETED")}
              />
              <MenuButton
                disabled={pending || busyStatus !== null}
                busy={busyStatus === "NO_SHOW"}
                icon={<IconX size={12} style={{ color: "var(--danger-fg)" }} />}
                label="Marcar ausente"
                onClick={() => void setStatus("NO_SHOW")}
              />
            </>
          )}
        </>
      )}
      {patient.access === "full" ? (
        <>
          <Divider />
          <MenuLink
            href={`/agenda?new=1&patient=${patient.id}`}
            icon={<IconPlus size={12} />}
            label="Nuevo turno"
          />
        </>
      ) : (
        <div style={{ padding: "6px 12px 8px", fontSize: 11, color: "var(--navy-400)" }}>
          Paciente de otro profesional: solo lectura.
        </div>
      )}
      {error && (
        <div
          role="alert"
          style={{
            padding: "6px 12px",
            fontSize: 11,
            color: "var(--danger-fg)",
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}

function MenuLink({
  href,
  icon,
  label,
}: {
  href: string;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <Link
      href={href}
      role="menuitem"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "9px 12px",
        borderRadius: 8,
        fontSize: 13,
        color: "var(--navy-700)",
        textDecoration: "none",
        fontWeight: 500,
      }}
    >
      {icon} {label}
    </Link>
  );
}

/**
 * Ítem del menú. No es `Button` del design system (es un `menuitem` con su propio aspecto), pero sigue su contrato de
 * CF4 BTN: `busy` pone `aria-busy` (lo único que lleva `cursor: progress`) y el texto pasa a «Guardando…» solo en el
 * ítem tocado.
 *
 * CF5-ZF3 (ZB-5): mientras guarda NO lleva `disabled` nativo: un botón con foco que pasa a `disabled` lo suelta y el foco
 * cae al `<body>` (con teclado o lector, había que volver a entrar al menú). Va `aria-disabled` y el clic se corta acá,
 * como `saveButtonGuard` de `SaveButton`. El `setStatus` de arriba igual tiene su freno (`inFlight`).
 */
function MenuButton({
  icon,
  label,
  onClick,
  disabled,
  busy,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const off = !!(disabled || busy);
  return (
    <button
      type="button"
      role="menuitem"
      onClick={(e) => {
        if (off) {
          e.preventDefault();
          return;
        }
        onClick();
      }}
      aria-disabled={off || undefined}
      aria-busy={busy || undefined}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "9px 12px",
        borderRadius: 8,
        fontSize: 13,
        color: "var(--navy-700)",
        background: "transparent",
        border: "none",
        fontWeight: 500,
        cursor: busy ? "progress" : disabled ? "not-allowed" : "pointer",
        textAlign: "left",
      }}
    >
      {icon} {busy ? "Guardando…" : label}
    </button>
  );
}

function Divider() {
  return (
    <div
      style={{
        height: 1,
        background: "rgba(15,30,51,0.06)",
        margin: "4px 0",
      }}
    />
  );
}
