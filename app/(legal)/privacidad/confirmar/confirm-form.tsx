"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { IconAlert, IconCheckCircle } from "@/components/ui/icons";
import { useLightSave } from "@/hooks/use-light-save";
import { confirmErasure } from "./actions";

type Result = Awaited<ReturnType<typeof confirmErasure>>;

/** Adónde vuelve a escribir quien tiene un link que no sirve (C.0-8: el formulario de privacidad de `/contacto`). */
const ERASURE_CONTACT_HREF = "/contacto?motivo=privacidad";

/**
 * El aviso final de la página: «confirmado» (`role="status"`) o «el link no sirve» (`role="alert"`, con el camino para
 * volver a pedirlo). Lo usan el GET con parámetros rotos (lo decide la página, sin consultar la base) y la respuesta del
 * POST, así el texto es exactamente el mismo en los dos.
 */
export function ErasureConfirmNotice({ kind, message }: { kind: "confirmed" | "invalid"; message: string }) {
  if (kind === "confirmed") {
    return (
      <div role="status" className="k-alert k-alert-success">
        <IconCheckCircle />
        <span>{message}</span>
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div role="alert" className="k-alert">
        <IconAlert />
        <span>{message}</span>
      </div>
      <p style={{ margin: 0 }}>
        <Link href={ERASURE_CONTACT_HREF} prefetch={false} className="k-link">
          Escribinos desde el formulario de privacidad
        </Link>
      </p>
    </div>
  );
}

/**
 * CF6c SUP-PUB (C-SUP2): el botón «Confirmo que quiero suprimir mi cuenta y mis datos» y el resultado del canje.
 *
 * Por qué una isla de cliente con `useLightSave` y no un `<form action={serverAction}>` pelado en el server component:
 * la ruta va con `Referrer-Policy: no-referrer` (C-SUP2). Con esa política, el envío NATIVO de un form (sin JS, o antes
 * de hidratar) sale con `Origin: null` (Fetch, «append a request Origin header»: modo `navigate` + `no-referrer`), y
 * Next 14.2.35 hace `new URL(req.headers.origin)` en el chequeo CSRF de las actions: `new URL("null")` tira y la persona
 * ve un 500 (es lo que midió IAM-2c en `/auth/confirm/continuar`, que por eso usa `same-origin`). Acá la action se llama
 * desde el cliente (`fetch`, modo `cors`: manda el `Origin` real con cualquier política), y un `<form action={fn}>` de
 * cliente no tiene envío nativo: antes de hidratar el botón no hace nada. Sin JS no se puede confirmar (lo dice el
 * `<noscript>` de la página); a cambio, el token nunca sale como Referer.
 *
 * Superficie pública (C-F7): sin UIProviders ni `useSaveAction`; `useLightSave` da el «Confirmando…», corta el doble
 * clic y convierte un throw de red en mensaje (nunca el error boundary). Un `invalid` o un `confirmed` reemplazan el
 * form (el mismo link no va a cambiar de respuesta); un `retry` lo deja para volver a probar.
 */
export function ErasureConfirmForm({ r, t, prompt }: { r: string; t: string; prompt: string }) {
  const save = useLightSave();
  const [result, setResult] = useState<Result | null>(null);

  if (result && result.status !== "retry") return <ErasureConfirmNotice kind={result.status} message={result.message} />;

  const error = save.thrown ?? (result?.status === "retry" ? result.message : null);
  return (
    <form
      action={() =>
        save.run("confirm", async () => {
          setResult(null);
          setResult(await confirmErasure({ r, t }));
        })
      }
      style={{ display: "grid", gap: 12 }}
    >
      {error && (
        <div role="alert" className="k-alert">
          <IconAlert />
          <span>{error}</span>
        </div>
      )}
      <Button type="submit" variant="primary" size="lg" block busy={save.isBusy("confirm")} busyText="Confirmando…">
        {prompt}
      </Button>
    </form>
  );
}
