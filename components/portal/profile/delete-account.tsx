"use client";

/**
 * [PP-UI-PERFIL] «Eliminar mi cuenta» (prototipo `hub.html` hoja `sh-eliminar`). BC4 (ARC-U-PORT, C-ARC8, D-ARC-14).
 *
 * Desde BC4 la baja es inmediata: `requestAccountDeletion` ARCHIVA la cuenta de la sesión (perfil, domicilios con motivo
 * `account`, fichas desvinculadas con rastro, push borrados) y la banea; revoca sus sesiones de todos los dispositivos
 * por la API admin (sin tocar cookies, ZA-5) y la de este navegador la cierra «Ir al inicio» (POST a
 * `/api/auth/sign-out`, ARC-E2E-H1). En PP era
 * un ticket al soporte que no tocaba nada (G3), y la hoja lo decía; ahora dice lo que pasa de verdad:
 * - se da de baja en el acto y se cierra la sesión;
 * - no se borra: queda archivada y la recupera solo Plataforma, a pedido por el formulario de privacidad (§H-4, §H-13);
 * - las fichas quedan en cada consultorio (Ley 26.529) y los turnos no se cancelan.
 *
 * - Sin el campo de mensaje de PP: la action lo descarta (no hay ticket), pedirlo sería prometer que alguien lo lee.
 * - La casilla sigue (sin ella zod rechaza: `confirm: true`) y el botón final dice lo que hace («Dar de baja mi
 *   cuenta», distinto de la fila para que nadie confunda «abrir la hoja» con «confirmar»).
 * - Éxito: `{ status: "archived" }` = baja HECHA (era `"requested"` de G3; ARC-PORT-H2). La sesión se cierra al salir de la hoja
 *   (navegación completa por POST, que además limpia las cookies): la action ya no toca cookies porque en Next 14.2
 *   eso re-renderiza /portal/ajustes sin sesión y el paciente caía en el ingreso sin ver el aviso (ARC-E2E-H1). Hasta
 *   el clic, la cookie que queda no sirve: `disabledAt` rebota cada request, Auth ya la baneó y el server ya revocó sus sesiones. Cerrar la hoja hace lo
 *   mismo que «Ir al inicio».
 * - «el formulario de privacidad» es link (ZB-8) en la hoja y en el aviso final: después de la baja no hay menú. Abre
 *   en otra pestaña para no perder el aviso ni el cierre de sesión de «Ir al inicio».
 * - Rechazos (`PORTAL_ACCOUNT_COPY`: cuenta del equipo de un consultorio, ya dada de baja, deshabilitada) quedan en la
 *   hoja con su copy; la cuenta sigue como estaba.
 *
 * CF6c SUP-UI-PORT (C-SUP11, parte del portal; C-SUP2 rama `PORTAL_SESSION`, ADR-054): la casilla «Además quiero que
 * supriman mis datos».
 * - Sin tildar, todo igual que BC4 (`requestAccountDeletion`).
 * - Tildada, el botón llama a `requestAccountErasure` (`lib/portal-erasure.ts`) EN LUGAR de `requestAccountDeletion`, nunca
 *   a las dos: esa action hace la misma baja (archivo `portal_self`, ban, mail, revocación) y deja el pedido de supresión
 *   CONFIRMED (la sesión probó la identidad) para que Plataforma lo ejecute. Responde `erasure: "requested" | "already"`.
 * - La salida es la de BC4 (`data-deletion`, «Ir al inicio» cierra la sesión) + una línea sobre el pedido (`data-erasure`).
 * - El copy tildado (`deleteSheetCopy`) no promete borrar fichas: con `TENANT_RECORD_ERASURE_ENABLED = false` (C-SUP12)
 *   no se borra ninguna, y el mail de resultado dice «pedíselo a tu consultorio».
 * - Cambiar la casilla limpia «Entiendo…»: lo que se confirma es otra cosa (archivada y recuperable / suprimida).
 * - La misma hoja se monta en /portal/ajustes y en la re-aceptación de /portal/incorporacion (W2-REV-2): sin props
 *   nuevas, la casilla llega a las dos.
 * - Superficie liviana (C-F7): `useLightSave`, sin UIProviders ni `components/ui`; el copy sale de `profile-copy.ts` (sin
 *   imports) y no de los módulos de tipos de la cuenta o de la supresión (traen zod a la isla).
 */
import Link from "next/link";
import { useId, useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { requestAccountDeletion } from "@/lib/patient-user-profile";
import { requestAccountErasure } from "@/lib/portal-erasure";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { PortalListRow } from "@/components/portal/ui/list";
import { DELETE_COPY as C, deleteSheetCopy } from "./profile-copy";
import { PRIVACY_CONTACT_HREF, PRIVACY_FORM_PHRASE } from "@/components/legal/legal-constants";
import { IconCalendar, IconInfo, IconShield, IconTrash } from "./icons";
import s from "./profile.module.css";

/** ZB-8: el texto con «el formulario de privacidad» hecho link (mismo texto visible; sin la frase, tal cual). */
export function WithPrivacyLink({ text }: { text: string }) {
  const at = text.indexOf(PRIVACY_FORM_PHRASE);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <Link href={PRIVACY_CONTACT_HREF} className={s.link} prefetch={false} target="_blank" rel="noopener noreferrer">
        {PRIVACY_FORM_PHRASE}
      </Link>
      {text.slice(at + PRIVACY_FORM_PHRASE.length)}
    </>
  );
}

export type DeletionErasure = "requested" | "already" | null;
export type DeleteAccountResult = { ok: true; erasure: DeletionErasure } | { ok: false; error: string };

/**
 * Lo que corre el botón final: UNA de las dos actions según la casilla (C-SUP2 `PORTAL_SESSION`). El input es el mismo
 * (`confirm: true`, `.strict()`); el `message` de PP no se manda (BC4 lo descarta).
 */
export async function submitAccountDeletion(erase: boolean): Promise<DeleteAccountResult> {
  if (erase) {
    const r = await requestAccountErasure({ confirm: true });
    return r.ok ? { ok: true, erasure: r.data.erasure } : { ok: false, error: r.error };
  }
  const r = await requestAccountDeletion({ confirm: true });
  return r.ok ? { ok: true, erasure: null } : { ok: false, error: r.error };
}

/** SUP-PORT-D4: con la casilla tildada, el rechazo de «cuenta del equipo» sugiere solo dar de baja. Pura. */
export function eraseRefusedHintFor(erase: boolean, error: string | null): string | null {
  return erase && error?.startsWith(C.staffRefusalLead) ? C.eraseRefusedHint : null;
}

/**
 * CF6c INT-W3 (W3-REV-1): el texto del error que muestra la hoja. Con la casilla tildada y el rechazo de «cuenta del
 * equipo», `C.eraseRefusedStaff` REEMPLAZA al copy de la action (que dice «no se puede dar de baja», falso para esta
 * cuenta: la baja sin la casilla sí la acepta) y ya trae la sugerencia de destildar. El resto, tal cual. Pura.
 */
export function deleteErrorText(erase: boolean, error: string | null): string | null {
  if (!error) return null;
  return eraseRefusedHintFor(erase, error) ? C.eraseRefusedStaff : error;
}

type FormProps = {
  erase: boolean;
  ok: boolean;
  busy: boolean;
  error: string | null;
  infoHref: string;
  onErase: () => void;
  onOk: (checked: boolean) => void;
};

/** El cuerpo de la hoja antes de mandar (sin estado propio: lo cablea `DeleteAccount`). */
export function DeleteAccountForm({ erase, ok, busy, error, infoHref, onErase, onOk }: FormProps) {
  const hintId = useId();
  const copy = deleteSheetCopy(erase);
  const errorText = deleteErrorText(erase, error);
  return (
    <div className={s.form}>
      <p className={`${s.note} ${s.noteNeutral}`}>
        <IconInfo />
        <span>
          <WithPrivacyLink text={copy.archived} />
        </span>
      </p>
      <p className={`${s.note} ${s.noteNeutral}`}>
        <IconShield />
        <span>{copy.records}</span>
      </p>
      <p className={`${s.note} ${s.noteWarn}`}>
        <IconCalendar />
        <span>{C.bookings}</span>
      </p>
      {/* Antes de «Entiendo…»: primero se elige qué se pide, después se confirma (orden de tabulación). */}
      <div>
        <label className={s.check}>
          <input type="checkbox" name="erase" checked={erase} disabled={busy} aria-describedby={hintId} onChange={onErase} />
          <span>{C.eraseCheck}</span>
        </label>
        <p id={hintId} className={s.hint}>
          {C.eraseHint}
        </p>
      </div>
      <label className={s.check}>
        <input type="checkbox" checked={ok} disabled={busy} onChange={(e) => onOk(e.target.checked)} />
        <span>{copy.check}</span>
      </label>
      <Link href={infoHref} className={`${s.link} ${s.linkRow}`} prefetch={false} target="_blank" rel="noopener noreferrer">
        {C.info}
      </Link>
      {errorText ? (
        <p className={`${s.note} ${s.noteDanger}`} role="alert">
          <WithPrivacyLink text={errorText} />
        </p>
      ) : null}
    </div>
  );
}

/** El aviso final: el de BC4 tal cual (`data-deletion`, lo mira la E2E) + la línea del pedido de supresión. */
export function DeleteAccountDone({ erasure }: { erasure: DeletionErasure }) {
  return (
    <div className={s.form} role="status">
      <p className={`${s.note} ${s.noteOk}`} data-deletion="archived">
        <WithPrivacyLink text={C.done} />
      </p>
      {erasure ? (
        <p className={`${s.note} ${s.noteNeutral}`} data-erasure={erasure}>
          {erasure === "already" ? C.doneEraseAlready : C.doneErase}
        </p>
      ) : null}
    </div>
  );
}

export function DeleteAccount({ infoHref, doneHref }: { infoHref: string; doneHref: string }) {
  const save = useLightSave();
  const [open, setOpen] = useState(false);
  const [ok, setOk] = useState(false);
  const [erase, setErase] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ erasure: DeletionErasure } | null>(null);

  // ARC-E2E-H1: «Ir al inicio» (y cerrar la hoja) cierra la sesión con la ruta de siempre y vuelve al inicio del portal
  // (`/api/auth/sign-out` exige Origin propio y pasa `next` por `safeNext`; así sale el resto del portal:
  // `hub-states.tsx`, `portal-denied.tsx`, `onboarding-form.tsx`).
  const leave = () => {
    const f = document.createElement("form");
    f.method = "post";
    f.action = `/api/auth/sign-out?next=${encodeURIComponent(doneHref)}`;
    document.body.appendChild(f);
    f.submit();
  };

  const send = () =>
    save.run("delete", async () => {
      setError(null);
      const r = await submitAccountDeletion(erase);
      if (!r.ok) return setError(r.error);
      setDone({ erasure: r.erasure });
    });

  const busy = save.isBusy("delete");
  const err = error ?? save.thrown;
  const copy = deleteSheetCopy(erase);
  return (
    <>
      <PortalListRow
        title={C.row}
        icon={<IconTrash />}
        iconTone="danger"
        tone="danger"
        onClick={() => setOpen(true)}
      />
      <PortalSheet
        open={open}
        onClose={done ? leave : () => setOpen(false)}
        title={C.title}
        description={done ? undefined : C.lead}
        dismissible={!busy}
        footer={
          done ? (
            <button type="button" className={`${s.btn} ${s.primary}`} onClick={leave}>
              {C.home}
            </button>
          ) : (
            <div className={s.actions}>
              <button type="button" className={`${s.btn} ${s.danger}`} disabled={!ok || save.busy} aria-busy={busy || undefined} onClick={send}>
                {busy ? C.sending : copy.send}
              </button>
              <button type="button" className={`${s.btn} ${s.ghost}`} disabled={busy} onClick={() => setOpen(false)}>
                {C.back}
              </button>
            </div>
          )
        }
      >
        {done ? (
          <DeleteAccountDone erasure={done.erasure} />
        ) : (
          <DeleteAccountForm
            erase={erase}
            ok={ok}
            busy={busy}
            error={err}
            infoHref={infoHref}
            onErase={() => {
              setErase((v) => !v);
              setOk(false);
              setError(null);
            }}
            onOk={setOk}
          />
        )}
      </PortalSheet>
    </>
  );
}
