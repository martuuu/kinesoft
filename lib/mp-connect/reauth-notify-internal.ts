import "server-only";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications-internal";
import { MP_CONNECT_COPY } from "@/lib/online-payments-copy";
import { MY_MP_TAB, ONLINE_PAYMENTS_TAB } from "@/lib/mp-connect-types";

/**
 * CF5 MPX · «Reconectá tu Mercado Pago» (cf5-design-mon §3.2, F5, D-CF5-15). HOJA a propósito: solo `prismaService`,
 * `notify` y el copy. **Nunca importa `account-client`**: `account-client` la llama después del commit del refresh que
 * marcó REAUTH, y el cron también; si importara al cliente quedaría un ciclo (cliente → hoja → cliente).
 *
 * Por qué existe: hasta CF4 el aviso vivía en `cron-internal.ts` y SOLO el cron lo mandaba. Un webhook o un pedido que
 * marcaba la cuenta (refresh con `invalid_grant`, o desde CF5 el 401 con token vigente = app revocada en Mercado Pago)
 * la dejaba en REAUTH en silencio: el profesional se enteraba por el turnero que reservaba sin cobro, o nunca.
 *
 * A quién (lo mismo que el cron desde CF3 ZF4a):
 * - cuenta del CONSULTORIO → el Titular PRINCIPAL (membresía OWNER usable). Reconectarla es `account.owner`: el
 *   Administrador/a y el co-titular abrían el link y no tenían el botón. Si el principal está suspendido no cae a nadie
 *   (nadie más puede reconectarla; el estado se ve igual en «Cobros online»).
 * - cuenta de un PROFESIONAL → ese profesional, solo con membresía usable en ESTE consultorio.
 *
 * Idempotencia (dos pedidos a la vez → un aviso): la garantía es de quien llama, que solo avisa con `marked`, y `marked`
 * lo da UNA sola transición ACTIVE → REAUTH (`markAccountReauthRequiredInTx`: la cuenta `FOR UPDATE` y `status =
 * 'ACTIVE'` re-evaluado sobre la fila bloqueada). Acá se suman dos cinturones baratos para llamadas repetidas en serie
 * (un reintento de quien llama, el cron y un pedido sobre la misma marca): (1) si la cuenta ya no está en REAUTH
 * (reconectada o desconectada entre la marca y el aviso) no se avisa nada viejo; (2) si el destinatario ya tiene ese
 * mismo aviso SIN LEER de los últimos 10 minutos, no se repite. Reloj real y no `reauthRequiredAt`: el cron marca con
 * su reloj lógico (`now`), que en los tests puede estar corrido. Lo descartado: un advisory lock para el check+insert
 * (la concurrencia ya la cierra `marked`; sería una tx más en un camino que corre una vez cada 180 días).
 *
 * Nunca tira (lo llama `account-client` después de un commit, y el que pidió el token no tiene que caerse por el
 * aviso). Sin tokens ni datos del paciente: solo ids en el log.
 */
const DEDUPE_WINDOW_MS = 10 * 60_000;

/** Membresía usable: no suspendida, invitación aceptada y usuario no deshabilitado (HD-12, `notifyTenantOwners`). */
const ACTIVE_MEMBER = { disabledAt: null, acceptedAt: { not: null }, user: { disabledAt: null } } as const;

export async function notifyMpReauth(o: { tenantId: string; accountId: string }): Promise<void> {
  try {
    const account = await prismaService.mpAccount.findFirst({
      where: { id: o.accountId, tenantId: o.tenantId },
      select: { kind: true, practitionerId: true, status: true },
    });
    if (!account || account.status !== "REAUTH_REQUIRED") return;

    // Un solo OWNER por consultorio (el co-titular es un PROFESIONAL con `grantCoOwner`); `findMany` como el cron de
    // CF4, que avisaba a cada membresía OWNER usable.
    let recipients: { userId: string; link: string }[] = [];
    if (account.kind === "CLINIC" || !account.practitionerId) {
      const owners = await prismaService.membership.findMany({
        where: { tenantId: o.tenantId, role: "OWNER", ...ACTIVE_MEMBER },
        select: { userId: true },
      });
      recipients = owners.map((m) => ({ userId: m.userId, link: `/configuracion?tab=${ONLINE_PAYMENTS_TAB}` }));
    } else {
      const prac = await prismaService.practitioner.findFirst({
        where: {
          id: account.practitionerId,
          tenantId: o.tenantId,
          user: { disabledAt: null, memberships: { some: { tenantId: o.tenantId, disabledAt: null, acceptedAt: { not: null } } } },
        },
        select: { userId: true },
      });
      if (prac?.userId) recipients = [{ userId: prac.userId, link: `/configuracion?tab=${MY_MP_TAB}` }];
    }

    for (const r of recipients) {
      const already = await prismaService.notification.findFirst({
        where: {
          tenantId: o.tenantId,
          userId: r.userId,
          title: MP_CONNECT_COPY.reauthTitle,
          link: r.link,
          readAt: null,
          createdAt: { gte: new Date(Date.now() - DEDUPE_WINDOW_MS) },
        },
        select: { id: true },
      });
      if (already) continue;
      await notify({
        tenantId: o.tenantId,
        userId: r.userId,
        kind: "SYSTEM",
        title: MP_CONNECT_COPY.reauthTitle,
        body: MP_CONNECT_COPY.reauthBody,
        link: r.link,
      });
    }
  } catch (err) {
    logger.warn("mp_connect.reauth_notify_failed", { tenantId: o.tenantId, accountId: o.accountId, error: (err as Error)?.name ?? "unknown" });
  }
}
