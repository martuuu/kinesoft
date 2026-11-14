"use client";

/**
 * BC4 (ARC-U-PORT, C-ARC8, C-ARC2 «Domicilios: el paciente, en Ajustes del portal»): «Domicilios quitados» de Ajustes.
 *
 * - Las filas llegan del server ya armadas (línea, etiqueta y «Quitado el dd/mm/aaaa» en hora AR con
 *   `lib/datetime-ar.ts`): la isla no carga formateadores de fecha ni el DTO entero en el bundle del portal (≤ 125 kB).
 * - Solo los que quitó el paciente (`getMyArchivedAddresses`: motivo `user` o NULL, máx. 20). Los que se fueron con la
 *   cuenta no llegan acá; si igual se intenta, el server responde `addressNotRestorable`.
 * - [Restaurar] = `restoreMyAddress({ id })`, sin propagar a los consultorios: el server lo pasa por el mismo plan que
 *   «Agregar» (tope de 5 vivos → «Quitá uno…»; si vuelve como principal, baja al otro en la tx). Mandar el cambio a un
 *   consultorio sigue siendo opt-in desde Perfil › Domicilios (D-PP-12/13), como cualquier edición.
 * - Al restaurar, la fila sale de la lista en el acto y `router.refresh()` trae el Perfil nuevo; el error queda debajo
 *   de la fila (como «Cerrar sesión en todos lados»). Todo por `useLightSave` (sin doble clic, sin throw al boundary).
 * - BC4 ZG: al restaurar el ÚLTIMO, el `refresh` trae `rows` vacío y la isla devolvía `null`: «Listo: volvió a tus
 *   domicilios.» se veía un instante o nunca (`[ARC-E2E6]` cayó 1 de 3 corridas completas por eso). Ahora, si ya se
 *   restauró alguno, la sección queda con la confirmación como única fila hasta salir de Ajustes.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLightSave } from "@/hooks/use-light-save";
import { restoreMyAddress } from "@/lib/patient-user-profile";
import { PortalList, PortalListRow } from "@/components/portal/ui/list";
import { ARCHIVED_ADDRESSES_COPY as C } from "./profile-copy";
import { IconBuilding } from "./icons";
import s from "./profile.module.css";

export type ArchivedAddressRow = {
  id: string;
  /** «Calle 123, 4.° A». */
  title: string;
  /** «Casa · Quitado el 09/11/2026». */
  subtitle: string;
};

export function ArchivedAddresses({ rows }: { rows: readonly ArchivedAddressRow[] }) {
  const router = useRouter();
  const save = useLightSave();
  const [gone, setGone] = useState<readonly string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const visible = rows.filter((r) => !gone.includes(r.id));
  if (rows.length === 0 && gone.length === 0) return null;

  const restore = (id: string) =>
    save.run(id, async () => {
      setErrors((e) => ({ ...e, [id]: "" }));
      const r = await restoreMyAddress({ id });
      if (!r.ok) return setErrors((e) => ({ ...e, [id]: r.error }));
      setGone((g) => [...g, id]);
      // refresh-ok: `restoreMyAddress` revalida Perfil y Domicilios, no Ajustes (`hubSettings`): sin esto `rows` queda viejo.
      router.refresh();
    });

  return (
    <PortalList title={C.title} footer={visible.length === 0 ? null : gone.length > 0 ? C.restored : C.foot}>
      {visible.length === 0 ? (
        <PortalListRow icon={<IconBuilding />} iconTone="neutral" title={<span role="status">{C.restored}</span>} />
      ) : null}
      {visible.map((r) => {
        const busy = save.isBusy(r.id);
        const err = errors[r.id] || null;
        return (
          <PortalListRow
            key={r.id}
            icon={<IconBuilding />}
            iconTone="neutral"
            title={r.title}
            subtitle={
              err ? (
                <span className={s.err} role="alert">
                  {err}
                </span>
              ) : (
                r.subtitle
              )
            }
            trailing={
              <button
                type="button"
                className={`${s.btn} ${s.btnSm} ${s.tinted}`}
                data-restore-address={r.id}
                aria-label={C.restoreAria(r.title)}
                aria-busy={busy || undefined}
                disabled={save.busy}
                onClick={() => restore(r.id)}
              >
                {busy ? C.restoring : C.restore}
              </button>
            }
          />
        );
      })}
      {save.thrown ? (
        <li>
          <p className={s.errFoot} role="alert">
            {save.thrown}
          </p>
        </li>
      ) : null}
    </PortalList>
  );
}
