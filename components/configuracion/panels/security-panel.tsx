"use client";

/**
 * GA SET-3U1 (C-SET22, C-SET10.2, D-SET-14) · Configuración › Mi cuenta › «Seguridad»: email de acceso, contraseña,
 * verificación en dos pasos y sesiones. Es el ÚNICO chunk nuevo de SET (`dynamic` en `configuracion-client.tsx`).
 *
 * No recibe nada del loader de la página (Anexo D): pide su vista al abrir con `getAccountSecurityOverview()` (0
 * sentencias nuevas en el render de /configuracion, mismo molde que «Archivados»). Monta la MISMA pieza que
 * `/cuenta/seguridad` (`SecuritySettings`, variante `embedded`: cada bloque en una `Card`, sin `AuthShell` ni «Volver»).
 * Después de un cambio vuelve a pedir la vista (la actividad y el pedido pendiente se actualizan).
 *
 * La pestaña no existe para una sesión de soporte (D-SET-27, `controls.tsx`): esto siempre corre con la cuenta propia.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SecuritySettings } from "@/components/account/security-settings";
import { TwoFactorBypassBand } from "@/components/account/two-factor-bypass-band";
import { getAccountSecurityOverview } from "@/lib/account-security";
import type { AccountSecurityOverview } from "@/lib/account-security-types";

export const SECURITY_PANEL_COPY = {
  loading: "Cargando la seguridad de tu cuenta…",
  loadFailed: "No pudimos cargar la seguridad de tu cuenta. Revisá la conexión y probá de nuevo.",
  retry: "Reintentar",
} as const;

export function SecurityPanel({ initial = null }: { initial?: AccountSecurityOverview | null }) {
  const [data, setData] = useState<AccountSecurityOverview | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const inflight = useRef(false);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    try {
      const r = await getAccountSecurityOverview();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setError(null);
      setData(r.data);
    } catch {
      setError(SECURITY_PANEL_COPY.loadFailed);
    } finally {
      inflight.current = false;
    }
  }, []);

  useEffect(() => {
    if (initial === null) void load();
  }, [initial, load]);

  // C7-QA-2: el salto a `#sesiones` / `#dos-pasos` (buscador, menús, links) llega antes de que el panel monte las anclas
  // (chunk + `getAccountSecurityOverview` al abrir): el navegador no encuentra el id y no baja. Al pasar a `ready`, una
  // vez por carga, se reintenta el salto al `location.hash` (sin animación: `reducedMotion` y el estado final igual).
  const ready = data !== null;
  useEffect(() => {
    if (!ready) return;
    const id = typeof window === "undefined" ? "" : decodeURIComponent(window.location.hash.replace(/^#/, ""));
    if (!id) return;
    const raf = window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
    return () => window.cancelAnimationFrame(raf);
  }, [ready]);

  const retry = async () => {
    setRetrying(true);
    try {
      await load();
    } finally {
      setRetrying(false);
    }
  };

  if (!data && error) {
    return (
      <Card style={{ padding: 20, display: "grid", gap: 12 }} data-security-panel="error">
        <p role="alert" style={{ margin: 0, color: "var(--danger-fg)", fontSize: 13 }}>
          {error}
        </p>
        <div>
          <Button variant="ghost" size="sm" onClick={() => void retry()} busy={retrying} busyText="Cargando…">
            {SECURITY_PANEL_COPY.retry}
          </Button>
        </div>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card style={{ padding: 20, minHeight: 260 }} aria-busy="true" data-security-panel="loading">
        <span style={{ fontSize: 13, color: "var(--navy-500)" }}>{SECURITY_PANEL_COPY.loading}</span>
      </Card>
    );
  }
  return (
    <div data-security-panel="ready" style={{ display: "grid", gap: 16 }}>
      {data.bypass.active && data.bypass.until && <TwoFactorBypassBand until={data.bypass.until} />}
      <SecuritySettings embedded account={data} overview={data.twoFactor} emailMasked={data.email} onChanged={() => void load()} />
    </div>
  );
}
