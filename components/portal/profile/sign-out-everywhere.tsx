"use client";

/**
 * [PP-UI-PERFIL] «Cerrar sesión en todos lados» (ES4 S24d; vivía en `/portal/me`, que ahora redirige a Perfil). Revoca
 * los refresh tokens de la cuenta en todos los dispositivos (`signOutPortalEverywhere`, `scope: "global"`): para un
 * celular perdido o una computadora compartida. Si sale bien, la action redirige al portal (el `NEXT_REDIRECT` lo deja
 * pasar `useLightSave`); si GoTrue falla, el error queda abajo de la fila.
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { signOutPortalEverywhere } from "@/lib/portal-profile";
import { PortalListRow } from "@/components/portal/ui/list";
import { IconDevices } from "./icons";
import s from "./profile.module.css";

export const SIGN_OUT_ALL_COPY = {
  title: "Cerrar sesión en todos lados",
  sub: "En todos tus dispositivos, por ejemplo si perdiste el celular",
  busy: "Cerrando…",
} as const;

export function SignOutEverywhere() {
  const save = useLightSave();
  const [error, setError] = useState<string | null>(null);
  const busy = save.isBusy("all");
  const err = error ?? save.thrown;
  return (
    <>
      <PortalListRow
        title={busy ? SIGN_OUT_ALL_COPY.busy : SIGN_OUT_ALL_COPY.title}
        subtitle={err ? <span className={s.err} role="alert">{err}</span> : SIGN_OUT_ALL_COPY.sub}
        icon={<IconDevices />}
        iconTone="neutral"
        disabled={save.busy}
        onClick={() =>
          save.run("all", async () => {
            setError(null);
            const r = await signOutPortalEverywhere(null, new FormData());
            if (r?.status === "error") setError(r.error);
          })
        }
      />
    </>
  );
}
