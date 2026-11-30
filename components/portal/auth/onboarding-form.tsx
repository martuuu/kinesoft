"use client";

/**
 * PP-UI-AUTH (W4, §5.1, PP0-f) · «Completá tus datos»: la incorporación de una cuenta nueva del portal (prototipo
 * `entrada.html#incorporacion`). Nombre, apellido, DNI, pasaporte (opcional, HF-PASS), celular y la casilla de los Términos; «Crear mi cuenta» corre
 * `completePortalOnboarding` con `useLightSave` (un solo envío, «Guardando…», ningún throw al boundary). Si sale bien,
 * la action redirige a la bienvenida.
 *
 * CF6d QF-PORT (C-QF-PORT, «error de 1 segundo»): el comentario de antes decía «NEXT_REDIRECT re-tirado por el hook» y
 * era falso. En Next 14 la action que redirige RESUELVE `undefined` en el cliente y la navegación llega después; acá se
 * leía `r.ok` → TypeError → `useLightSave` pintaba «Algo falló al guardar» hasta que aparecía la bienvenida. Ahora
 * `undefined` = «navegando» (`redirectResultView`): sin mensaje, «Guardando…» y el botón apagado hasta que la página
 * cambie (este form se desmonta con ella); un segundo envío en ese rato no sale.
 *
 * GA WA2 · TEL-U-PUB (C-TEL-3, fila 7): el celular va con `PhoneInput` en `mobile` (la action lo valida con
 * `phoneField({ mobileOnly: true })` y lo guarda en E.164). Antes era un input de teléfono suelto con «sin 0 ni 15»: quien
 * cargaba `011 15…` recibía un error; ahora se acepta como se dicta y se ve «Se guarda como …». Lo que no sirve viaja
 * tipeado para que la action devuelva su error (mismo texto que el campo, `PHONE_COPY`).
 *
 * Errores por campo con las claves de zod de ACC (`firstName`, `lastName`, `documentId`, `phone`) + `acceptLegal`; con
 * error, lo tipeado queda (inputs controlados). Precarga (la arma el server, `lib/portal-onboarding-prefill-internal.ts`):
 * lo que la cuenta ya tenía → la ficha ya vinculada a la cuenta → el nombre de Google; todo editable.
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { PhoneInput } from "@/components/ui/phone-input";
import { completePortalOnboarding } from "@/app/(portal)/portal/incorporacion/actions";
import { redirectResultView } from "./redirect-result";
import { hubHome } from "@/lib/portal-paths";
import { PASSPORT_LABEL } from "@/lib/passport";
import s from "./auth.module.css";

export type OnboardingInitial = {
  firstName: string;
  lastName: string;
  documentId: string;
  /** HF-PASS (M42e): pasaporte opcional. Opcional en el tipo (fixtures viejos); la precarga del server siempre lo manda. */
  passport?: string;
  phone: string;
  /** Fecha de nacimiento que ya tenía la cuenta (viaja oculta: el schema de ACC es reemplazo completo). */
  dateOfBirth: string | null;
  /** CAS de ACC (`updatedAt` de la fila), si existe. */
  expectedUpdatedAt: string | null;
};

type Field = "firstName" | "lastName" | "documentId" | "passport" | "phone" | "acceptLegal";
const FIELDS = ["firstName", "lastName", "documentId", "passport", "phone", "acceptLegal"] as const satisfies readonly Field[];

export function OnboardingForm({
  initial,
  email,
  next,
  termsHref,
  privacyHref,
}: {
  initial: OnboardingInitial;
  email: string;
  /** Destino final, ya saneado (`safePortalNext`). */
  next: string;
  termsHref: string;
  privacyHref: string;
}) {
  const save = useLightSave();
  const [v, setV] = useState({ ...initial, passport: initial.passport ?? "", acceptLegal: false });
  const [errs, setErrs] = useState<Partial<Record<Field | "_", string>>>({});
  // La action redirigió y Next está navegando a la bienvenida (QF-PORT): botón apagado hasta que la página cambie.
  const [navigating, setNavigating] = useState(false);

  const set = (k: Field, value: string | boolean) => {
    setV((p) => ({ ...p, [k]: value }));
    setErrs((e) => ({ ...e, [k]: undefined, _: undefined }));
  };

  const submit = () => {
    if (navigating) return;
    save.run("save", async () => {
      const fd = new FormData();
      fd.set("firstName", v.firstName);
      fd.set("lastName", v.lastName);
      fd.set("documentId", v.documentId);
      fd.set("passport", v.passport);
      fd.set("phone", v.phone);
      if (v.dateOfBirth) fd.set("dateOfBirth", v.dateOfBirth);
      if (v.expectedUpdatedAt) fd.set("expectedUpdatedAt", v.expectedUpdatedAt);
      if (v.acceptLegal) fd.set("acceptLegal", "on");
      fd.set("next", next);
      const view = redirectResultView(await completePortalOnboarding(fd), FIELDS);
      if (view.navigating) return setNavigating(true);
      setErrs(view.general ? { ...view.fields, _: view.general } : view.fields);
    });
  };

  const err = (k: Field) =>
    errs[k] ? (
      <p id={`ob-${k}-err`} className={s.err} role="alert">
        {errs[k]}
      </p>
    ) : null;
  const aria = (k: Field) => (errs[k] ? { "aria-invalid": true, "aria-describedby": `ob-${k}-err` } : {});
  const general = errs._ ?? save.thrown;

  return (
    <>
    <form className={s.stack} noValidate action={submit}>
      <div className={s.row2}>
        <div className={s.field}>
          <label htmlFor="ob-firstName">Nombre</label>
          <input id="ob-firstName" className={s.input} autoComplete="given-name" value={v.firstName} onChange={(e) => set("firstName", e.target.value)} {...aria("firstName")} />
          {err("firstName")}
        </div>
        <div className={s.field}>
          <label htmlFor="ob-lastName">Apellido</label>
          <input id="ob-lastName" className={s.input} autoComplete="family-name" value={v.lastName} onChange={(e) => set("lastName", e.target.value)} {...aria("lastName")} />
          {err("lastName")}
        </div>
      </div>
      {/* HF-PASS (M42e): el pasaporte, opcional y aparte del DNI, en la misma fila (como nombre y apellido). */}
      <div className={s.row2}>
        <div className={s.field}>
          <label htmlFor="ob-documentId">DNI</label>
          <input id="ob-documentId" className={s.input} inputMode="numeric" autoComplete="off" placeholder="Sin puntos" value={v.documentId} onChange={(e) => set("documentId", e.target.value)} {...aria("documentId")} />
          {err("documentId")}
        </div>
        <div className={s.field}>
          <label htmlFor="ob-passport">{PASSPORT_LABEL}</label>
          <input id="ob-passport" className={s.input} autoComplete="off" autoCapitalize="characters" value={v.passport} onChange={(e) => set("passport", e.target.value)} {...aria("passport")} />
          {err("passport")}
        </div>
      </div>
      <div className={s.field}>
        <label htmlFor="ob-phone">Celular</label>
        {/* El error del server lo pinta `PhoneInput` (con `role="alert"` y `aria-describedby`), no `err("phone")`. */}
        <PhoneInput
          id="ob-phone"
          inputClassName={s.input}
          mode="mobile"
          value={v.phone}
          onChange={(e164, meta) => set("phone", e164 ?? (meta.empty ? "" : meta.raw))}
          hint="Con código de área."
          error={errs.phone}
          placeholder="11 5023-4417"
        />
      </div>
      <label className={s.check}>
        <input type="checkbox" checked={v.acceptLegal} onChange={(e) => set("acceptLegal", e.target.checked)} {...aria("acceptLegal")} />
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
      {err("acceptLegal")}
      {general && (
        <p className={s.alert} role="alert">
          {general}
        </p>
      )}
      <button type="submit" className={`${s.btn} ${s.primary}`} aria-disabled={save.busy || navigating || undefined}>
        {save.isBusy("save") || navigating ? "Guardando…" : "Crear mi cuenta"}
      </button>
    </form>
    {/* Hallazgo 158 (W4R-4): todo el portal redirige acá hasta completar los datos; quien entró con la cuenta
        equivocada (otro Google / Facebook) necesita salir sin cargar DNI ni borrar cookies. POST nativo a la salida de
        sesión existente (molde `hub-states.tsx`), sin JS; va FUERA del form de los datos porque un form no se anida. */}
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
