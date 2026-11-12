"use client";

/**
 * PP-UI-AUTH (W4, §5.1, PP0-f) · «Completá tus datos»: la incorporación de una cuenta nueva del portal (prototipo
 * `entrada.html#incorporacion`). Nombre, apellido, DNI, celular y la casilla de los Términos; «Crear mi cuenta» corre
 * `completePortalOnboarding` con `useLightSave` (un solo envío, «Guardando…», ningún throw al boundary). Si sale bien,
 * la action redirige a la bienvenida (NEXT_REDIRECT re-tirado por el hook).
 *
 * Errores por campo con las claves de zod de ACC (`firstName`, `lastName`, `documentId`, `phone`) + `acceptLegal`; con
 * error, lo tipeado queda (inputs controlados). Precarga: lo que la cuenta ya tenía (o el nombre de Google).
 */
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { completePortalOnboarding } from "@/app/(portal)/portal/incorporacion/actions";
import { hubHome } from "@/lib/portal-paths";
import s from "./auth.module.css";

export type OnboardingInitial = {
  firstName: string;
  lastName: string;
  documentId: string;
  phone: string;
  /** Fecha de nacimiento que ya tenía la cuenta (viaja oculta: el schema de ACC es reemplazo completo). */
  dateOfBirth: string | null;
  /** CAS de ACC (`updatedAt` de la fila), si existe. */
  expectedUpdatedAt: string | null;
};

type Field = "firstName" | "lastName" | "documentId" | "phone" | "acceptLegal";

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
  const [v, setV] = useState({ ...initial, acceptLegal: false });
  const [errs, setErrs] = useState<Partial<Record<Field | "_", string>>>({});

  const set = (k: Field, value: string | boolean) => {
    setV((p) => ({ ...p, [k]: value }));
    setErrs((e) => ({ ...e, [k]: undefined, _: undefined }));
  };

  const submit = () =>
    save.run("save", async () => {
      const fd = new FormData();
      fd.set("firstName", v.firstName);
      fd.set("lastName", v.lastName);
      fd.set("documentId", v.documentId);
      fd.set("phone", v.phone);
      if (v.dateOfBirth) fd.set("dateOfBirth", v.dateOfBirth);
      if (v.expectedUpdatedAt) fd.set("expectedUpdatedAt", v.expectedUpdatedAt);
      if (v.acceptLegal) fd.set("acceptLegal", "on");
      fd.set("next", next);
      const r = await completePortalOnboarding(fd);
      if (r.ok) return;
      const fe = r.fieldErrors ?? {};
      const out: Partial<Record<Field | "_", string>> = {};
      for (const k of ["firstName", "lastName", "documentId", "phone", "acceptLegal"] as const) if (fe[k]?.[0]) out[k] = fe[k][0];
      if (Object.keys(out).length === 0) out._ = r.error;
      setErrs(out);
    });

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
      <div className={s.field}>
        <label htmlFor="ob-documentId">DNI</label>
        <input id="ob-documentId" className={s.input} inputMode="numeric" autoComplete="off" placeholder="Sin puntos" value={v.documentId} onChange={(e) => set("documentId", e.target.value)} {...aria("documentId")} />
        {err("documentId")}
      </div>
      <div className={s.field}>
        <label htmlFor="ob-phone">Celular</label>
        <div className={s.group}>
          <span className={s.pre} aria-hidden="true">
            +54
          </span>
          <input id="ob-phone" className={s.input} type="tel" inputMode="tel" autoComplete="tel-national" placeholder="11 5023-4417" value={v.phone} onChange={(e) => set("phone", e.target.value)} {...aria("phone")} />
        </div>
        <p className={s.hint}>Con código de área, sin 0 ni 15.</p>
        {err("phone")}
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
      <button type="submit" className={`${s.btn} ${s.primary}`} aria-disabled={save.busy || undefined}>
        {save.isBusy("save") ? "Guardando…" : "Crear mi cuenta"}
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
