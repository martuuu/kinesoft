/**
 * [CF4-ZF1-3] (ZA-3 del revisor ZA, cierre de CF4): el canje del refresh token va ADENTRO de la tx con el advisory lock
 * (CF4 MPR). Si Mercado Pago ya rotó el refresh (respondió con tokens nuevos) y la tx se aborta antes del COMMIT
 * (P2028 con la base lenta, deadlock con «desconectar», la lambda cortada), el refresh guardado ya no sirve: el próximo
 * refresh da `invalid_grant` adentro del lock y la cuenta queda REAUTH («Reconectá» falso). No se puede deshacer el
 * canje, así que:
 *   - se achica la ventana: `lock_timeout` 5 s (antes 10), así lock + HTTP (≤ 8 s) + escrituras quedan holgados bajo
 *     el `timeout` de 20 s de la tx;
 *   - se loguea `mp_connect.refresh.tx_aborted_after_exchange` (id de la cuenta y el NOMBRE del error, nunca tokens ni
 *     el mensaje), para que un «Reconectá» falso se pueda diagnosticar;
 *   - el cobro en curso usa el access token NUEVO que devolvió MP (vale igual; el viejo puede estar por vencer).
 * Se mockea lo externo (DB service, MP y el módulo de cuentas), como `hd7-account-client-restore`; la tx falsa corre el
 * callback y después falla como fallaría el COMMIT.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const { findFirst, updateMany, refreshTokens, rawSql, rawVals, client, txFails } = vi.hoisted(() => {
  const findFirst = vi.fn();
  const updateMany = vi.fn();
  const rawSql: string[] = [];
  const rawVals: unknown[] = [];
  const raw = async (q: TemplateStringsArray, ...vals: unknown[]) => {
    rawSql.push(q.join("?"));
    rawVals.push(...vals);
    return [];
  };
  const txFails: { err: unknown } = { err: null };
  const client: Record<string, unknown> = { mpCredential: { findFirst, updateMany }, $queryRaw: raw, $executeRaw: raw };
  client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    const out = await fn(client);
    if (txFails.err) throw txFails.err;
    return out;
  };
  return { findFirst, updateMany, refreshTokens: vi.fn(), rawSql, rawVals, client, txFails };
});
vi.mock("@/lib/db", () => ({ prismaService: client }));
vi.mock("@/lib/mp-connect/oauth-client", () => ({ refreshTokens }));
vi.mock("@/lib/mp-connect/accounts-internal", () => ({
  restoreActiveAfterRefreshInTx: vi.fn().mockResolvedValue({ restored: false }),
  markAccountReauthRequiredInTx: vi.fn(),
}));

import { MP_REFRESH_LOCK_TIMEOUT_MS, withAccountToken, type MpAccountRef } from "@/lib/mp-connect/account-client";
import { mpCredentialAad, sealSecret } from "@/lib/secret-box";
import { logger } from "@/lib/logger";

const ACCOUNT: MpAccountRef = {
  id: "acc-zf1",
  tenantId: "tenant-zf1",
  kind: "PRACTITIONER",
  status: "ACTIVE",
  mpUserId: "mp-user-1",
  webhookRef: "ref-zf1",
};

function arrange(expiresInMs: number) {
  findFirst.mockResolvedValue({
    id: "cred-1",
    accessTokenBox: sealSecret("old-access", mpCredentialAad(ACCOUNT.id, "accessToken")),
    refreshTokenBox: sealSecret("old-refresh", mpCredentialAad(ACCOUNT.id, "refreshToken")),
    accessExpiresAt: new Date(Date.now() + expiresInMs),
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
  rawSql.length = 0;
  rawVals.length = 0;
  txFails.err = null;
});

describe("[CF4-ZF1-3] refresh de MP: tx abortada después del canje", () => {
  it("[CF4-ZF1-3] lock_timeout de 5 s en la tx del refresh", async () => {
    arrange(60_000);
    expect(MP_REFRESH_LOCK_TIMEOUT_MS).toBe(5_000);
    expect(await withAccountToken(ACCOUNT, async (t) => t)).toBe("new-access");
    expect(rawVals).toContain("5000ms");
  });

  it("[CF4-ZF1-3] P2028 después de que MP devolvió tokens: log con id y nombre del error (sin tokens) y se usa el access nuevo", async () => {
    // Vencido: sin el token nuevo, el camino de contención devolvería «network».
    arrange(-60_000);
    txFails.err = new Prisma.PrismaClientKnownRequestError("Transaction already closed: detalle con datos", {
      code: "P2028",
      clientVersion: "5",
    });
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});

    const out = await withAccountToken(ACCOUNT, async (t) => t);

    expect(out).toBe("new-access");
    expect(error).toHaveBeenCalledWith("mp_connect.refresh.tx_aborted_after_exchange", {
      accountId: ACCOUNT.id,
      error: "prisma:P2028",
    });
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/new-access|new-refresh|old-refresh|detalle con datos/);
  });

  it("[CF4-ZF1-3] contención SIN canje (el lock no se consiguió): no hay log de tx abortada", async () => {
    arrange(60_000);
    refreshTokens.mockImplementation(async () => {
      throw new Error("no debería llamarse");
    });
    // El lock falla antes del canje.
    const lockErr = new Prisma.PrismaClientKnownRequestError("lock timeout", { code: "P2010", clientVersion: "5", meta: { code: "55P03" } });
    (client as { $executeRaw: unknown }).$executeRaw = async () => {
      throw lockErr;
    };
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(await withAccountToken(ACCOUNT, async (t) => t)).toBe("old-access");
    } finally {
      (client as { $executeRaw: unknown }).$executeRaw = (client as { $queryRaw: unknown }).$queryRaw;
    }
    expect(error).not.toHaveBeenCalledWith("mp_connect.refresh.tx_aborted_after_exchange", expect.anything());
  });
});
