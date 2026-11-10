/**
 * HD-7: `ensureAccessToken` (vía `withAccountToken`) refresca, gana el CAS y llama a `restoreActiveAfterRefresh` (TP-ZF1
 * B5). Eso es best effort (los tokens ya quedaron guardados), pero un `.catch(() => {})` mudo dejaba la cuenta en
 * REAUTH_REQUIRED sin que nada lo contara. Ahora se loguea `mp_connect.refresh.restore_active_failed` con el id y el
 * NOMBRE del error (nunca el mensaje: puede traer datos de la query), y el cobro sigue con el token nuevo.
 *
 * Se mockea lo externo (DB service, MP y el módulo de cuentas); el cliente y el secret-box son los reales.
 * CF4 MPR: el refresh corre en una tx con el advisory lock `mpref` y el restore va en la MISMA tx
 * (`restoreActiveAfterRefreshInTx`, dentro de un SAVEPOINT): la tx falsa ejecuta el callback con el mismo cliente
 * falso y registra el SQL crudo (lock, savepoint, rollback al savepoint).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { findFirst, updateMany, refreshTokens, restoreActiveAfterRefresh, rawSql, client } = vi.hoisted(() => {
  const findFirst = vi.fn();
  const updateMany = vi.fn();
  const rawSql: string[] = [];
  const raw = async (q: TemplateStringsArray) => {
    rawSql.push(q.join("?"));
    return [];
  };
  const client: Record<string, unknown> = { mpCredential: { findFirst, updateMany }, $queryRaw: raw, $executeRaw: raw };
  client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(client);
  return { findFirst, updateMany, refreshTokens: vi.fn(), restoreActiveAfterRefresh: vi.fn(), rawSql, client };
});
vi.mock("@/lib/db", () => ({ prismaService: client }));
vi.mock("@/lib/mp-connect/oauth-client", () => ({ refreshTokens }));
vi.mock("@/lib/mp-connect/accounts-internal", () => ({
  restoreActiveAfterRefreshInTx: restoreActiveAfterRefresh,
  markAccountReauthRequiredInTx: vi.fn(),
}));

import { withAccountToken, type MpAccountRef } from "@/lib/mp-connect/account-client";
import { mpCredentialAad, sealSecret } from "@/lib/secret-box";
import { logger } from "@/lib/logger";

const ACCOUNT: MpAccountRef = {
  id: "acc-hd7",
  tenantId: "tenant-hd7",
  kind: "PRACTITIONER",
  status: "ACTIVE",
  mpUserId: "mp-user-1",
  webhookRef: "ref-hd7",
};

function arrangeExpiringCredential() {
  findFirst.mockResolvedValue({
    id: "cred-1",
    accessTokenBox: sealSecret("old-access", mpCredentialAad(ACCOUNT.id, "accessToken")),
    refreshTokenBox: sealSecret("old-refresh", mpCredentialAad(ACCOUNT.id, "refreshToken")),
    // Vence en 1 minuto: menos que el margen de 5 → refresca.
    accessExpiresAt: new Date(Date.now() + 60_000),
    version: 3,
    mpAccount: { status: "ACTIVE" },
  });
  refreshTokens.mockResolvedValue({ accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 3600, userId: "mp-user-1" });
  updateMany.mockResolvedValue({ count: 1 });
}

afterEach(() => {
  vi.restoreAllMocks();
  findFirst.mockReset();
  updateMany.mockReset();
  refreshTokens.mockReset();
  restoreActiveAfterRefresh.mockReset();
  rawSql.length = 0;
});

describe("[HD-7] account-client · restore tras ganar el CAS", () => {
  it("[HD-7] si restoreActiveAfterRefresh falla, se loguea restore_active_failed con accountId y el nombre del error, y el token nuevo se usa igual", async () => {
    arrangeExpiringCredential();
    class PrismaClientKnownRequestError extends Error {
      name = "PrismaClientKnownRequestError";
    }
    restoreActiveAfterRefresh.mockRejectedValue(new PrismaClientKnownRequestError("detalle con datos que no salen"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    const out = await withAccountToken(ACCOUNT, async (t) => t);

    expect(out).toBe("new-access");
    expect(restoreActiveAfterRefresh).toHaveBeenCalledWith(client, { tenantId: ACCOUNT.tenantId, accountId: ACCOUNT.id, credentialVersion: 4 });
    // El restore que falla vuelve a su SAVEPOINT: no aborta la tx que guardó los tokens nuevos.
    expect(rawSql.some((q) => q.includes("ROLLBACK TO SAVEPOINT mpref_restore"))).toBe(true);
    expect(warn).toHaveBeenCalledWith("mp_connect.refresh.restore_active_failed", {
      accountId: ACCOUNT.id,
      error: "PrismaClientKnownRequestError",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/detalle con datos|new-access|new-refresh/);
  });

  it("[HD-7] si el restore anda, no hay aviso", async () => {
    arrangeExpiringCredential();
    restoreActiveAfterRefresh.mockResolvedValue({ restored: true });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(await withAccountToken(ACCOUNT, async (t) => t)).toBe("new-access");
    expect(warn).not.toHaveBeenCalledWith("mp_connect.refresh.restore_active_failed", expect.anything());
    expect(rawSql.some((q) => q.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(rawSql.some((q) => q.includes("RELEASE SAVEPOINT mpref_restore"))).toBe(true);
  });
});
