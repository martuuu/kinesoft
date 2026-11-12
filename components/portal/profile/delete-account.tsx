"use client";

/**
 * [PP-UI-PERFIL] «Eliminar mi cuenta» (G3, D-PP-20; prototipo `hub.html` hoja `sh-eliminar`).
 *
 * En PP NO se borra nada: la hoja explica qué pasa (las fichas quedan en cada consultorio por la Ley 26.529; los turnos
 * siguen en pie), enlaza las instrucciones públicas (`/privacidad#eliminar-cuenta`, las que exige Meta para el ingreso
 * con Facebook) y deja el pedido al soporte con `requestAccountDeletion` (un ticket PRIVACY abierto por cuenta: el
 * segundo pedido responde `already_requested`). El archivado real llega con «Archivados» del Bloque C.
 *
 * Por eso el copy del prototipo («Se borran tu cuenta…», «no se puede deshacer», pantalla «Eliminamos tu cuenta») se
 * cambió: prometía una baja inmediata que no existe. La casilla sigue (sin ella zod rechaza: `confirm: true`).
 */
import Link from "next/link";
import { useState } from "react";
import { useLightSave } from "@/hooks/use-light-save";
import { requestAccountDeletion } from "@/lib/patient-user-profile";
import { PortalSheet } from "@/components/portal/ui/sheet";
import { PortalListRow } from "@/components/portal/ui/list";
import { DELETE_COPY as C } from "./profile-copy";
import { IconCalendar, IconShield, IconTrash } from "./icons";
import s from "./profile.module.css";

export function DeleteAccount({ infoHref }: { infoHref: string }) {
  const save = useLightSave();
  const [open, setOpen] = useState(false);
  const [ok, setOk] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"requested" | "already_requested" | null>(null);

  const send = () =>
    save.run("delete", async () => {
      setError(null);
      const r = await requestAccountDeletion({ confirm: ok as true, message: message.trim() || null });
      if (!r.ok) return setError(r.error);
      setDone(r.data.status);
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
        onClose={() => setOpen(false)}
        title={C.title}
        description={done ? undefined : C.lead}
        dismissible={!busy}
        footer={
          done ? (
            <button type="button" className={`${s.btn} ${s.primary}`} onClick={() => setOpen(false)}>
              {C.back}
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
          <p className={`${s.note} ${s.noteOk}`} role="status" data-deletion={done}>
            {done === "requested" ? C.requested : C.already}
          </p>
        ) : (
          <div className={s.form}>
            <p className={`${s.note} ${s.noteNeutral}`}>
              <IconShield />
              <span>{C.records}</span>
            </p>
            <p className={`${s.note} ${s.noteWarn}`}>
              <IconCalendar />
              <span>{C.bookings}</span>
            </p>
            <div className={s.field}>
              <label htmlFor="del-msg">
                {C.messageLabel} <span className={s.opt}>{C.optional}</span>
              </label>
              <textarea id="del-msg" className={s.input} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
            </div>
            <label className={s.check}>
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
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
