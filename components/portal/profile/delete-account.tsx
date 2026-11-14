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
 */
import Link from "next/link";
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { requestAccountDeletion } from "@/lib/patient-user-profile";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { PortalListRow } from "@/components/portal/ui/list";
import { DELETE_COPY as C } from "./profile-copy";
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

export function DeleteAccount({ infoHref, doneHref }: { infoHref: string; doneHref: string }) {
  const save = useLightSave();
  const [open, setOpen] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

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
      const r = await requestAccountDeletion({ confirm: ok as true });
      if (!r.ok) return setError(r.error);
      setDone(true);
    });

  const busy = save.isBusy("delete");
  const err = error ?? save.thrown;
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
                {busy ? C.sending : C.send}
              </button>
              <button type="button" className={`${s.btn} ${s.ghost}`} disabled={busy} onClick={() => setOpen(false)}>
                {C.back}
              </button>
            </div>
          )
        }
      >
        {done ? (
          <p className={`${s.note} ${s.noteOk}`} role="status" data-deletion="archived">
            <WithPrivacyLink text={C.done} />
          </p>
        ) : (
          <div className={s.form}>
            <p className={`${s.note} ${s.noteNeutral}`}>
              <IconInfo />
              <span>
                <WithPrivacyLink text={C.archived} />
              </span>
            </p>
            <p className={`${s.note} ${s.noteNeutral}`}>
              <IconShield />
              <span>{C.records}</span>
            </p>
            <p className={`${s.note} ${s.noteWarn}`}>
              <IconCalendar />
              <span>{C.bookings}</span>
            </p>
            <label className={s.check}>
              <input type="checkbox" checked={ok} disabled={busy} onChange={(e) => setOk(e.target.checked)} />
              <span>{C.check}</span>
            </label>
            <Link href={infoHref} className={`${s.link} ${s.linkRow}`} prefetch={false} target="_blank" rel="noopener noreferrer">
              {C.info}
            </Link>
            {err ? (
              <p className={`${s.note} ${s.noteDanger}`} role="alert">
                {err}
              </p>
            ) : null}
          </div>
        )}
      </PortalSheet>
    </>
  );
}
