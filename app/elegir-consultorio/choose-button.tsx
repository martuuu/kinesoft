"use client";

import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { OrbitMark } from "@/components/ui/orbit-mark";

/**
 * GA · LOAD-PUB (relevamiento LOAD-0 §2.d): la tarjeta de cada consultorio de `/elegir-consultorio` es el botón de un
 * `<form action={chooseTenantAction}>`. Antes no daba ninguna señal mientras el server escribía la cookie y redirigía
 * (en frío, cientos de ms con la pantalla quieta): se tocaba otra vez o parecía colgada.
 *
 * Con `useFormStatus` (el form de afuera tiene la server action): `aria-busy` y la A4 «Órbita» en el lugar de la
 * flecha mientras entra; `aria-disabled` y no `disabled` (criterio de `SubmitButton`: un botón `disabled` pierde el
 * foco y el lector no anuncia el cambio), y el segundo clic se frena en `onClick`. No es `SubmitButton` porque ese pone
 * el look de `.k-btn` y esta es una tarjeta.
 *
 * Isla mínima: `/elegir-consultorio` es superficie pública (C-F7, guard `public-surface-imports`): solo `react-dom` y
 * la A4, que es server-safe.
 *
 * [GA-5-ZF B3] Cada tarjeta es su propio `<form>`, así que `useFormStatus` solo ve el suyo: mientras una entraba, se
 * podía tocar otra y salían dos server actions que escribían la cookie del consultorio en carrera (gana la última). El
 * estado compartido es un contexto mínimo (`ChooseTenantList`, que pinta la `<ul>`): la tarjeta que entra se anota y
 * las demás quedan `aria-disabled`, atenuadas y con el clic frenado en `onClick`. El freno va en `onClick` y no en
 * `pointer-events` porque Enter y Espacio sobre un botón también disparan `click`: así queda bloqueado el teclado.
 */

/** ¿Esta tarjeta queda frenada? Sí si OTRA está entrando (la que entra se maneja con su propio `pending`). Pura. */
export function chooseCardBlocked(o: { pending: boolean; busy: string | null; label: string }): boolean {
  return !o.pending && o.busy != null && o.busy !== o.label;
}

type ChooseCtx = { busy: string | null; setBusy: (key: string | null) => void };
const ChooseContext = createContext<ChooseCtx | null>(null);

/** La lista de tarjetas: lleva el estado «una está entrando» que comparten todas. */
export function ChooseTenantList({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <ChooseContext.Provider value={{ busy, setBusy }}>
      <ul style={style}>{children}</ul>
    </ChooseContext.Provider>
  );
}
export function ChooseTenantButton({
  label,
  style,
  children,
}: {
  /** `aria-label` («Entrar a <consultorio>»). */
  label: string;
  style: CSSProperties;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  const ctx = useContext(ChooseContext);
  const setBusy = ctx?.setBusy;
  // La tarjeta que entra se anota (y se borra si vuelve, p. ej. con `?error=no_disponible`). La clave es el `label`,
  // único por consultorio en la lista.
  useEffect(() => {
    if (!setBusy) return;
    if (pending) setBusy(label);
    else setBusy(null);
  }, [pending, label, setBusy]);
  const blocked = chooseCardBlocked({ pending, busy: ctx?.busy ?? null, label });
  return (
    <button
      type="submit"
      aria-label={label}
      aria-busy={pending || undefined}
      aria-disabled={pending || blocked || undefined}
      style={{
        ...style,
        cursor: pending ? "progress" : blocked ? "not-allowed" : style.cursor,
        opacity: blocked ? 0.55 : style.opacity,
      }}
      onClick={(e) => {
        if (pending || blocked) e.preventDefault();
      }}
    >
      {children}
      <span aria-hidden style={{ display: "inline-flex", color: pending ? "var(--sky-700)" : "var(--navy-300)", fontSize: 18 }}>
        {pending ? <OrbitMark size={20} /> : "→"}
      </span>
    </button>
  );
}
