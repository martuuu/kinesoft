"use client";

/**
 * [PP-UI-PERFIL] «Eliminar mi cuenta» (prototipo `hub.html` hoja `sh-eliminar`). BC4 (ARC-U-PORT, C-ARC8, D-ARC-14).
 *
 * Desde BC4 la baja es inmediata: `requestAccountDeletion` ARCHIVA la cuenta de la sesión (perfil, domicilios con motivo
 * `account`, fichas desvinculadas con rastro, push borrados), la banea y cierra la sesión (`signOut global`). En PP era
 * un ticket al soporte que no tocaba nada (G3), y la hoja lo decía; ahora dice lo que pasa de verdad:
 * - se da de baja en el acto y se cierra la sesión;
 * - no se borra: queda archivada y la recupera solo Plataforma, a pedido por el formulario de privacidad (§H-4, §H-13);
 * - las fichas quedan en cada consultorio (Ley 26.529) y los turnos no se cancelan.
 *
 * - Sin el campo de mensaje de PP: la action lo descarta (no hay ticket), pedirlo sería prometer que alguien lo lee.
 * - La casilla sigue (sin ella zod rechaza: `confirm: true`) y el botón final dice lo que hace («Dar de baja mi
 *   cuenta», distinto de la fila para que nadie confunda «abrir la hoja» con «confirmar»).
 * - Éxito: `{ status: "requested" }` = baja HECHA (el nombre viene de G3, ARC-PORT-H2). La sesión ya no existe, así que
 *   la hoja muestra el aviso y lleva al inicio del portal con navegación COMPLETA (`location.assign`): un
 *   `router.push` reusaría el layout del hub ya pintado con la sesión vieja. Cerrar la hoja hace lo mismo.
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
import { IconCalendar, IconInfo, IconShield, IconTrash } from "./icons";
import s from "./profile.module.css";

export function DeleteAccount({ infoHref, doneHref }: { infoHref: string; doneHref: string }) {
  const save = useLightSave();
  const [open, setOpen] = useState(false);
  const [ok, setOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const leave = () => window.location.assign(doneHref);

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
            {C.done}
          </p>
        ) : (
          <div className={s.form}>
            <p className={`${s.note} ${s.noteNeutral}`}>
              <IconInfo />
              <span>{C.archived}</span>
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
