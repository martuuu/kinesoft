"use client";

import { useFormStatus } from "react-dom";
import { SubmitButtonBase } from "@/components/ui/submit-button";

/**
 * [VX2-a] Botón principal de los forms de auth con estado «enviando» («Ingresando…», «Creando tu cuenta…»).
 *
 * [GA · LOAD-SUB] Desde LOAD es un envoltorio de `SubmitButtonBase` (`components/ui/submit-button.tsx`, el
 * `SubmitButton` sin `useFormStatus`: el login es un form nativo y no depende del hook), que generaliza lo
 * que vivía acá: el listener del submit nativo, `aria-disabled` en vez de `disabled`, el freno del segundo clic y el
 * reset con el bfcache. Cerró el hallazgo M5 del revisor de W0: el `.k-spinner` propio se fue, el indicador es la A4
 * que el CSS dibuja en `.k-btn[aria-busy="true"]` (antes se habrían visto los dos).
 *
 * Dos usos (sin cambios para las pantallas):
 * - Form nativo (login: `action="/api/auth/sign-in"`): `AuthSubmit` sin `pending`, el submit nativo lo marca. Sigue
 *   andando sin JavaScript.
 * - Form con server action vía `useFormState` (signup, forgot, reset; VX-Z FX-auth): `AuthSubmitStatus`.
 */
export function AuthSubmit({
  label,
  busyLabel,
  pending,
}: {
  label: string;
  busyLabel: string;
  pending?: boolean;
}) {
  return (
    <SubmitButtonBase variant="primary" size="lg" block busyText={busyLabel} pending={pending}>
      {label}
    </SubmitButtonBase>
  );
}

/**
 * [VX-Z FX-auth] `AuthSubmit` para forms con server action directa (`useFormState`): el «enviando» sale de
 * `useFormStatus` y se pasa como `pending` controlado (no depende de la heurística del submit nativo). Queda en este
 * archivo para que el ratchet `serverFormWithoutPending` (que reconoce los
 * componentes por el `useFormStatus` de su archivo) lo siga contando como cubierto.
 */
export function AuthSubmitStatus({ label, busyLabel }: { label: string; busyLabel: string }) {
  const { pending } = useFormStatus();
  return <AuthSubmit label={label} busyLabel={busyLabel} pending={pending} />;
}
