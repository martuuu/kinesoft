"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useNavigate } from "@/hooks/use-navigate";
import { Button } from "@/components/ui/button";
import { IconArrow, IconChevL } from "@/components/ui/icons";
import { nextStep, prevStep, stepPosition } from "@/lib/onboarding-logic";

/**
 * VX2-e: datos del alta que cambian el recorrido. Hoy solo `ownerClinical` (¿el Titular atiende?): sin Practitioner
 * no hay «Tu horario», así que «Seguir», «Volver» y el «Paso N» de cada encabezado lo saltean. Lo monta
 * `OnboardingShell`; sin provider (render tests de un paso suelto) rige el default de PL-1a: atiende.
 */
const OnboardingFlowContext = createContext<{ ownerClinical: boolean }>({ ownerClinical: true });

export function OnboardingFlowProvider({ ownerClinical, children }: { ownerClinical: boolean; children: React.ReactNode }) {
  return <OnboardingFlowContext.Provider value={{ ownerClinical }}>{children}</OnboardingFlowContext.Provider>;
}

export function useOnboardingFlow() {
  return useContext(OnboardingFlowContext);
}

/**
 * Navegación entre pasos: el paso vive en `?step=` (el estado se deriva de la DB).
 *
 * GA LOAD-PUB: `go` pasa por `useNavigate` (no `router.push` pelado): cambiar `?step=` no remonta el `loading.tsx`
 * (Next usa el segmento sin la query como key), así que sin la barra global la pantalla quedaba quieta hasta que llegaba
 * el paso. `navigating` es su `pending`: true hasta que se pinta el paso nuevo (solo el de los `go` de ESTE hook).
 */
export function useStepNav() {
  const router = useRouter();
  const { navigate, pending: navigating } = useNavigate();
  const flow = useContext(OnboardingFlowContext);
  return {
    go: (n: number) => navigate(`/onboarding?step=${n}`),
    navigating,
    refresh: () => router.refresh(),
    /** Paso siguiente / anterior de ESTE alta (saltea «Tu horario» si el Titular no atiende). */
    next: (from: number) => nextStep(from, flow),
    prev: (from: number) => prevStep(from, flow),
    /** Número que se muestra en «Paso N · …» (posición en el riel de este alta, no la clave de `?step=`). */
    label: (n: number) => stepPosition(n, flow).index,
  };
}

/**
 * Pie de cada paso: "Volver" + acción principal (+ "Saltear" opcional).
 * `onBack` reemplaza a `back` cuando "Volver" tiene que pasar por el
 * dirty-guard del paso (formularios con cambios sin guardar).
 */
export function StepFooter({
  back,
  onBack,
  primaryLabel,
  onPrimary,
  primaryType = "button",
  pending,
  busy,
  disabled,
  busyText = "Guardando…",
  skip,
}: {
  back?: number;
  onBack?: () => void;
  primaryLabel: string;
  onPrimary?: () => void;
  primaryType?: "button" | "submit";
  /** Algo del paso está guardando: se apagan todos los botones del pie. */
  pending?: boolean;
  /**
   * CF5-F: ¿el que guarda es el botón principal? Default = `pending`. Los pasos con «Agregar» (Servicios, Obras
   * sociales, Equipo) pasan `false` mientras agregan: si no, el «Seguir» decía «Guardando…» por un botón que no tocaste.
   */
  busy?: boolean;
  disabled?: boolean;
  /** Texto del principal mientras `busy` (default «Guardando…»; «Cargando…» si solo navega). */
  busyText?: string;
  /** `busy` (GA LOAD-PUB): el «Saltear» está trabajando (navega o guarda); A4 y `aria-busy` en ese botón. */
  skip?: { label: string; onClick: () => void; busy?: boolean };
}) {
  // «Volver» con `back` navega con el `go` de ESTE hook. [GA-5-ZF B4] Igual se anota que fue él (como `leaving` de
  // `step-team.tsx`): el router de Next entrelaza su transición con las que estén abiertas, y una navegación que
  // disparó otro botón del paso podía dejar este `navigating` en true y mostrar «Volver» ocupado sin haberlo tocado.
  const { go, navigating } = useStepNav();
  const [backClicked, setBackClicked] = useState(false);
  // Terminada la navegación se olvida: si el pie sigue montado, la próxima ajena no lo prende.
  useEffect(() => {
    if (!navigating) setBackClicked(false);
  }, [navigating]);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        marginTop: 26,
        paddingTop: 18,
        borderTop: "1px solid rgba(15,30,51,0.06)",
        flexWrap: "wrap",
      }}
    >
      {(back != null || onBack) && (
        <Button
          type="button"
          variant="ghost"
          onClick={
            onBack ??
            (() => {
              setBackClicked(true);
              go(back!);
            })
          }
          disabled={pending || navigating}
          busy={!onBack && navigating && backClicked}
        >
          <IconChevL size={14} /> Volver
        </Button>
      )}
      <div style={{ flex: 1 }} />
      {skip && (
        <Button type="button" variant="ghost" onClick={skip.onClick} disabled={pending} busy={skip.busy}>
          {skip.label}
        </Button>
      )}
      {/* CF5-F: `busy` (no solo `disabled`): con `disabled` el botón se veía igual que «no se puede» (opacidad 0,5, sin
          `aria-busy`) y la gente volvía a tocar. */}
      <Button
        type={primaryType}
        variant="primary"
        onClick={onPrimary}
        busy={busy ?? pending}
        busyText={busyText}
        disabled={pending || disabled || navigating}
        style={{ padding: "12px 18px" }}
      >
        {primaryLabel} <IconArrow size={14} />
      </Button>
    </div>
  );
}

export function InlineError({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      style={{
        padding: "10px 12px",
        borderRadius: 10,
        background: "var(--danger-bg)",
        color: "var(--danger-fg)",
        fontSize: 13,
        marginTop: 14,
      }}
    >
      {children}
    </div>
  );
}

/** Fila de lista (servicio, obra social, invitación) con acción a la derecha. */
export function ItemRow({ title, meta, action }: { title: React.ReactNode; meta?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "12px 14px",
        borderRadius: 14,
        background: "rgba(255,255,255,0.7)",
        border: "1px solid rgba(15,30,51,0.06)",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: "var(--navy-900)", overflow: "hidden", textOverflow: "ellipsis" }}>
          {title}
        </div>
        {meta && <div style={{ fontSize: 12, color: "var(--navy-500)", marginTop: 2 }}>{meta}</div>}
      </div>
      {action}
    </div>
  );
}
