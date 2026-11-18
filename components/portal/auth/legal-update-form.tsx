"use client";

/**
 * CF6c LEG-GATE (§36 Anexo C, L7 / C-LEG4) · «Actualizamos los Términos y la Política de privacidad»: la re-aceptación
 * liviana del portal para quien ya había aceptado OTRA versión (`portalLegalState` = «outdated»). Casilla y botón, nada
 * más: los datos ya los dio en la incorporación (L7 descartó reusar el formulario completo).
 *
 * Superficie liviana (C-F7): `useLightSave` (un solo envío, «Guardando…», ningún throw al boundary), sin UIProviders ni
 * primitivas de `components/ui/*`; estilos de `auth.module.css` como `OnboardingForm`. Si sale bien, la action redirige
 * al destino: un link directo a un turno vuelve a ese turno.
 *
 * CF6d QF-PORT (C-QF-PORT): al redirigir, la action resuelve `undefined` en el cliente (Next 14) y la navegación llega
 * después. Leer `r.ok` ahí tiraba un TypeError y se veía «Algo falló al guardar» ~1 s. `undefined` = «navegando»
 * (`redirectResultView`): sin mensaje y el botón apagado hasta que cambie la página.
 *
 * `notice` (C-LEG5) llega armado del server (`portalLegalWindowNotice`): strings, sin imports de `lib/legal` acá.
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { acceptPortalLegalUpdate } from "@/app/(portal)/portal/incorporacion/actions";
import { redirectResultView } from "./redirect-result";
import { hubHome } from "@/lib/portal-paths";
import s from "./auth.module.css";

export function LegalUpdateForm({
  email,
  next,
  termsHref,
  privacyHref,
  notice,
}: {
  email: string;
  /** Destino final, ya saneado (`safePortalNext`). */
  next: string;
  termsHref: string;
  privacyHref: string;
  notice?: { date: string; href: string } | null;
}) {
  const save = useLightSave();
  const [accepted, setAccepted] = useState(false);
  const [err, setErr] = useState<{ field?: string; general?: string }>({});
  const [navigating, setNavigating] = useState(false);

  const submit = () => {
    if (navigating) return;
    save.run("save", async () => {
      const fd = new FormData();
      if (accepted) fd.set("acceptLegal", "on");
      fd.set("next", next);
      const view = redirectResultView(await acceptPortalLegalUpdate(fd), ["acceptLegal"] as const);
      if (view.navigating) return setNavigating(true);
      const field = view.fields.acceptLegal;
      setErr(field ? { field } : view.general ? { general: view.general } : {});
    });
  };

  const general = err.general ?? save.thrown;

  return (
    <>
      <form className={s.stack} noValidate action={submit}>
        <label className={s.check}>
          <input
            type="checkbox"
            checked={accepted}
            onChange={(e) => {
              setAccepted(e.target.checked);
              setErr({});
            }}
            {...(err.field ? { "aria-invalid": true, "aria-describedby": "lu-acceptLegal-err" } : {})}
          />
          <span>
            Acepto los{" "}
            <a href={termsHref} target="_blank" rel="noopener noreferrer">
              Términos y condiciones
            </a>{" "}
            y la{" "}
            <a href={privacyHref} target="_blank" rel="noopener noreferrer">
              Política de privacidad
            </a>
            .
          </span>
        </label>
        {err.field && (
          <p id="lu-acceptLegal-err" className={s.err} role="alert">
            {err.field}
          </p>
        )}
        {notice && (
          <p className={s.hint}>
            El {notice.date} entra en vigencia una versión nueva:{" "}
            <a href={notice.href} target="_blank" rel="noopener noreferrer">
              leela acá
            </a>
            .
          </p>
        )}
        {general && (
          <p className={s.alert} role="alert">
            {general}
          </p>
        )}
        <button type="submit" className={`${s.btn} ${s.primary}`} aria-disabled={save.busy || navigating || undefined}>
          {save.isBusy("save") || navigating ? "Guardando…" : "Aceptar y seguir"}
        </button>
      </form>
      {/* Molde W4R-4 (`OnboardingForm`): todo el portal redirige acá hasta aceptar; quien entró con otra cuenta sale
          sin aceptar nada. POST nativo a la salida de sesión, sin JS y FUERA del form (un form no se anida). */}
      <div className={s.stack} style={{ gap: 0, alignItems: "center", marginTop: 4 }}>
        <p className={s.tiny}>Ingresaste como {email}</p>
        <form action={`/api/auth/sign-out?next=${encodeURIComponent(hubHome())}`} method="post">
          <button type="submit" className={s.linkBtn}>
            Usar otra cuenta
          </button>
        </form>
      </div>
    </>
  );
}
