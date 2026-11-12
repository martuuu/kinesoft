/**
 * [PP-UI-RSC-U1] El link de gestión que arma el E2E (`tests/e2e/support/pp-rsc.ts`, sin `server-only` ni `lib/env`) es
 * EL MISMO que firma el server (`signBookingManageToken` + `bookingManageLinkPath`) con la clave del E2E. Sin esta
 * paridad el E2E podía probar un link que el producto nunca emite (o quedar verde con un formato viejo).
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { SUPABASE_SERVICE_ROLE_KEY: "e2e-service-key" } }));

import { bookingManageLinkPath, signBookingManageToken, verifyBookingManageToken } from "@/lib/booking-manage-token";
import { E2E_SERVICE_KEY, e2eManageLink } from "@/tests/e2e/support/pp-rsc";

describe("[PP-UI-RSC-U1] link de gestión del E2E = el del server", () => {
  it("mismo path byte a byte (turno cercano y turno a más de 90 días) y verifica como link de ESE turno", () => {
    const now = Date.UTC(2026, 10, 12, 13, 0, 0);
    for (const days of [3, 120]) {
      const input = {
        bookingId: "cmbk000000000000000000001",
        patientId: "cmpt000000000000000000001",
        tenantId: "cmtn000000000000000000001",
        scheduledFor: new Date(now + days * 86_400_000),
        now,
      };
      const real = bookingManageLinkPath(input.bookingId, signBookingManageToken(input));
      expect(e2eManageLink(input, E2E_SERVICE_KEY)).toBe(real);
      const t = new URL(real, "http://x").searchParams.get("t");
      expect(verifyBookingManageToken(t, { expectedBookingId: input.bookingId, now }).status).toBe("ok");
    }
  });
});

/**
 * [PP-INT-W4-1] H-RSC-UI-1 (C-PP4 literal: «`GET /booking/<id>/gestionar?t=` responde 303 sin `t`»): el middleware real
 * reescribe la entrada con token a la route del canje (que es la que responde el 303), sin redirect intermedio. Sin `t`,
 * con otra subruta o con un id que no emitimos, no toca nada. Sin las variables de Supabase el refresh no corre.
 */
describe("[PP-INT-W4-1] middleware · el link de gestión entra directo al canje", () => {
  async function observe(url: string) {
    const { NextRequest } = await import("next/server");
    const { middleware } = await import("@/middleware");
    const res = await middleware(new NextRequest(url, { headers: { host: new URL(url).host } }));
    return { status: res.status, location: res.headers.get("location"), rewrite: res.headers.get("x-middleware-rewrite") };
  }

  it("con `t` → rewrite a `/gestionar/canje?t=` (mismo GET, sin 3xx del middleware)", async () => {
    const o = await observe("http://localhost:3000/booking/cmbk000000000000000000001/gestionar?t=abc.def");
    expect(o.status).toBe(200);
    expect(o.location).toBeNull();
    const to = new URL(o.rewrite ?? "");
    expect(to.pathname).toBe("/booking/cmbk000000000000000000001/gestionar/canje");
    expect(to.searchParams.get("t")).toBe("abc.def");
  });

  it("sin `t`, el canje mismo, otra subruta o un id con caracteres raros → sin rewrite", async () => {
    for (const u of [
      "http://localhost:3000/booking/cmbk000000000000000000001/gestionar",
      "http://localhost:3000/booking/cmbk000000000000000000001/gestionar/canje?t=abc",
      "http://localhost:3000/booking/cmbk000000000000000000001/reprogramar?t=abc",
      "http://localhost:3000/booking/cm%2Fbk/gestionar?t=abc",
    ]) {
      expect((await observe(u)).rewrite).toBeNull();
    }
  });
});
