/**
 * GA SET-3K · `requireStepUpIfEnrolled` (C-SET13) REAL con la foto del request y la cookie de step-up mockeadas (lo único
 * externo). `[GA-SET-3K-3]` sin método pasa (no exige activar la 2FA); `[GA-SET-3K-4]` con método y sin `kine_stepup`
 * fresco de ESTA sesión tira el digest de siempre, y la pausa del superadmin (`SUPERADMIN_2FA_BYPASS`) no la saltea.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined) }),
  headers: () => new Headers(),
}));
vi.mock("@/lib/session", () => {
  class ForbiddenError extends Error {
    constructor(public reason = "forbidden") {
      super(reason);
    }
  }
  class UnauthenticatedError extends Error {}
  return { ForbiddenError, UnauthenticatedError, getAccessSnapshot: vi.fn() };
});
vi.mock("@/lib/session-user", () => ({ getSessionUser: vi.fn(), getStrictSessionUser: vi.fn() }));

import { StepUpRequiredError, requireStepUp, requireStepUpIfEnrolled } from "@/lib/two-factor-step-up";
import { getAccessSnapshot, UnauthenticatedError } from "@/lib/session";
import { getSessionUser } from "@/lib/session-user";
import { makeTwoFactorProofValue, STEP_UP_COOKIE } from "@/lib/two-factor-cookie";
import { classifyStepUpError } from "@/lib/two-factor-logic";
import { logger } from "@/lib/logger";

const U = "4f7c2a1e-9b3d-4c8e-a2f1-0d5e6b7c8a9f";
const snap = (methods: { totp: boolean; email: boolean }, admin = true) => ({
  userId: U,
  profile: { isPlatformAdmin: admin, disabledAt: null },
  twoFactor: { methods, state: "satisfied" },
});
const inTenDays = () => new Date(Date.now() - 3 * 3600_000 + 10 * 86_400_000).toISOString().slice(0, 10);

beforeEach(() => {
  jar.clear();
  vi.mocked(getSessionUser).mockResolvedValue({ id: U, sessionId: "sess-1" } as never);
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  delete process.env.SUPERADMIN_2FA_BYPASS;
  vi.restoreAllMocks();
});

describe("[GA-SET-3K-3..4] requireStepUpIfEnrolled (C-SET13)", () => {
  it("[GA-SET-3K-3] sin ningún método pasa (requireStepUp, en cambio, exigiría activarla)", async () => {
    vi.mocked(getAccessSnapshot).mockResolvedValue(snap({ totp: false, email: false }, false) as never);
    await expect(requireStepUpIfEnrolled({ userId: U })).resolves.toBeUndefined();
    await expect(requireStepUp({ userId: U })).rejects.toMatchObject({ name: "TwoFactorSetupRequiredError" });
  });

  it("[GA-SET-3K-4] con método: sin cookie → StepUpRequiredError (digest de siempre); cookie de OTRA sesión → igual; fresca de esta → pasa", async () => {
    vi.mocked(getAccessSnapshot).mockResolvedValue(snap({ totp: false, email: true }) as never);
    const err = await requireStepUpIfEnrolled({ userId: U }).catch((e) => e);
    expect(err).toBeInstanceOf(StepUpRequiredError);
    expect(classifyStepUpError(err)).toEqual({ kind: "step_up" });
    jar.set(STEP_UP_COOKIE, makeTwoFactorProofValue("step_up", U, "sess-OTRA"));
    await expect(requireStepUpIfEnrolled({ userId: U })).rejects.toBeInstanceOf(StepUpRequiredError);
    jar.set(STEP_UP_COOKIE, makeTwoFactorProofValue("step_up", U, "sess-1"));
    await expect(requireStepUpIfEnrolled({ userId: U })).resolves.toBeUndefined();
  });

  it("[GA-SET-3K-4] la pausa del superadmin NO la saltea (T9): requireStepUp sí pasaría", async () => {
    vi.mocked(getAccessSnapshot).mockResolvedValue(snap({ totp: true, email: false }) as never);
    process.env.SUPERADMIN_2FA_BYPASS = `${U}@${inTenDays()}`;
    await expect(requireStepUp({ userId: U })).resolves.toBeUndefined();
    await expect(requireStepUpIfEnrolled({ userId: U })).rejects.toBeInstanceOf(StepUpRequiredError);
  });

  it("sin sesión, sesión cortada (foto null) u otra persona → UnauthenticatedError", async () => {
    vi.mocked(getAccessSnapshot).mockResolvedValue(null as never);
    await expect(requireStepUpIfEnrolled({ userId: U })).rejects.toBeInstanceOf(UnauthenticatedError);
    vi.mocked(getAccessSnapshot).mockResolvedValue(snap({ totp: false, email: false }) as never);
    await expect(requireStepUpIfEnrolled({ userId: "otra" })).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});
