"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { IconCheck } from "@/components/ui/icons";
import { updateUserPreferences } from "@/lib/preferences";
import type { KpiKey, Preferences } from "@/lib/preferences-constants";
import { effectivePinnedKpis, kpiOptionsFor, type KpiRevenueScope } from "@/lib/dashboard-kpi-options";
import { useTenantModules } from "@/components/layout/tenant-modules-context";
import { useSaveAction } from "@/hooks/use-save-action";

/**
 * «Indicadores de Inicio» (antes «Ajustes») del menú de perfil y del botón del tablero: los indicadores fijados.
 *
 * GA SET-2M (D-SET-12, §2.4 `paleta.app`): la paleta se fue de acá. Era una copia de la de Apariencia (PL-F, BR-P,
 * CF3 ZF4b) con su propio estado y su propio guardado: dos hogares para la misma opción. Su único hogar es Apariencia
 * (`tweaks-panel.tsx`), que además la muestra en vivo. Queda una línea que dice dónde está, sin control.
 *
 * PF1.1-dashboard (C-PF2): módulo aparte para que el menú de perfil y el botón «Indicadores de Inicio» del tablero lo bajen con
 * `next/dynamic` al abrirlo (`SettingsModalLazy` de `profile-menu.tsx`). Antes iba en el JS inicial de `/dashboard`.
 */
/** Exportado para el test de render (tests/unit/render/kpi-picker.test.tsx). */
export function SettingsModal({
  preferences,
  onClose,
  open = true,
  revenueScope = "tenant",
  seesPlans = true,
}: {
  preferences: Preferences;
  onClose: () => void;
  /** Para animar la salida: quien lo monta lo deja montado y baja `open`. */
  open?: boolean;
  revenueScope?: KpiRevenueScope;
  /**
   * CF5-ZF3 (handoff CF5-D punto 4, ZB-11): sin `plans.manage` no se ofrecen las KPIs de planes, igual que el «+ Agregar»
   * de la fila. Antes «Ajustes» (hoy «Indicadores de Inicio») se las ofrecía a la Secretaria y las contaba en el tope de 6, y la fila no las dibujaba.
   */
  seesPlans?: boolean;
}) {
  // EV1-A: el picker de Indicadores de Inicio ofrece y preselecciona lo mismo que la fila del dashboard
  // (`PinKpiModal`): en Clínica general sin las KPIs de planes y con los rótulos de turnos.
  // Antes ofrecía «Planes en curso»/«Cerca del alta», que en General valen 0 siempre.
  const modules = useTenantModules();
  const kpiOptions = kpiOptionsFor(revenueScope, modules, seesPlans);
  const [pinned, setPinned] = useState<KpiKey[]>(() =>
    effectivePinnedKpis(preferences.pinnedKpis, revenueScope, modules, seesPlans)
  );
  // CF5-ZF3 (ZB-3, misma familia): antes la transición async sin try, que sin red tiraba Inicio a «Algo salió mal», y el
  // modal se cerraba sin decir que guardó. El hook no tira nunca; error en el modal, toast al cerrar (diseño §1d).
  const save = useSaveAction({ errorTo: "inline" });

  const togglePinned = (key: KpiKey) => {
    // Tope de 6 también en la UI (el server rechaza la séptima: «Máx 6 KPIs fijados.»).
    setPinned((s) => (s.includes(key) ? s.filter((k) => k !== key) : s.length >= 6 ? s : [...s, key]));
  };

  const onSave = async () => {
    // Solo las KPIs (PL-F ya había sacado la paleta de este guardado; desde SET-2M no hay paleta en el modal).
    const o = await save.run(() => updateUserPreferences({ pinnedKpis: pinned }), { success: "Indicadores guardados" });
    if (o.kind !== "ok") return;
    // C-PF4: `updateUserPreferences` hace `revalidatePath("/dashboard")`: sin `router.refresh()` (doble render).
    onClose();
  };

  return (
    // PF1.1-dashboard: era un overlay a mano (div fijo z 60, sin foco atrapado ni Esc, sin portal): ahora el `Modal`
    // del design system (portal, `--z-modal`, foco atrapado, Esc, scroll-lock y la X de `ModalCloseButton`).
    <Modal open={open} onClose={onClose} width={540} title="Indicadores de Inicio">
        <section style={{ marginBottom: 14 }}>
          <SectionLabel>Indicadores fijados en Inicio</SectionLabel>
          <p style={{ fontSize: 11.5, color: "var(--navy-500)", margin: "0 0 10px" }}>
            Hasta 6. Elegí los que querés ver siempre.
          </p>
          {/* GA SET-2M: la paleta tiene su hogar en Apariencia; acá solo se dice dónde está (C-SET6, sin control). */}
          <p data-set-link="paleta.app" style={{ fontSize: 11.5, color: "var(--navy-500)", margin: "0 0 10px" }}>
            Los colores de la app se cambian en Apariencia.
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
              gap: 6,
            }}
          >
            {kpiOptions.map((opt) => {
              const on = pinned.includes(opt.key);
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={on}
                  disabled={!on && pinned.length >= 6}
                  onClick={() => togglePinned(opt.key)}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: on
                      ? "1px solid var(--sky-700)"
                      : "1px solid rgba(15,30,51,0.08)",
                    background: on ? "rgba(31,79,190,0.06)" : "rgba(255,255,255,0.6)",
                    textAlign: "left",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 5,
                      background: on ? "var(--sky-700)" : "rgba(15,30,51,0.06)",
                      color: "#fff",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                      marginTop: 1,
                    }}
                  >
                    {on && <IconCheck size={10} stroke={3} />}
                  </span>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--navy-900)" }}>
                      {opt.label}
                    </div>
                    <div style={{ fontSize: 10.5, color: "var(--navy-400)" }}>
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {save.error && (
          <div
            role="alert"
            style={{
              padding: 10,
              borderRadius: 10,
              background: "var(--danger-bg)",
              color: "var(--danger-fg)",
              fontSize: 12,
              marginBottom: 12,
            }}
          >
            {save.error}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button variant="ghost" onClick={onClose} disabled={save.busy}>
            Cancelar
          </Button>
          <Button variant="primary" onClick={() => void onSave()} busy={save.isBusy()} busyText="Guardando…">
            Guardar
          </Button>
        </div>
    </Modal>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: "0.06em",
        textTransform: "uppercase",
        color: "var(--navy-400)",
        marginBottom: 8,
      }}
    >
      {children}
    </div>
  );
}
