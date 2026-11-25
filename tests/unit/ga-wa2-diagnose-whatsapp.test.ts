/**
 * GA WA2 · W4 [GA-WA2-DIAG] El diagnóstico de WhatsApp (`scripts/diagnose-whatsapp.ts`) verifica contra el Meta FALSO
 * los supuestos de coexistencia S14..S19 (diseño `wip-20/ga-wa2-design.md` §B «Fake y diagnose (B8)») además de los
 * S1..S13 de T6, y el simulador atiende el pedido nuevo que usa S17 (`GET /{app-id}/subscriptions`).
 *
 * Por qué un test: el script es lo que Martin corre contra el sandbox de Meta con los MISMOS pedidos. Si deja de pasar
 * contra el fake, el contrato entre el simulador y la app se rompió y hay que mirarlo antes del sandbox. Corre el script
 * de verdad (proceso aparte, `tsx`), sin red, sin base y sin `.env*`: el modo fake lo pone el propio script. Molde:
 * `cf5-mpx-diagnose.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { FAKE_WA, FAKE_WA_APP_URL, installFakeGraph, type InstalledFakeGraph } from "@/tests/helpers/whatsapp-fake";
import { FAKE_APP_WEBHOOK_FIELDS, fakeGraphHandle } from "@/lib/whatsapp/fake-graph";

const ROOT = resolve(__dirname, "../..");
const TSX = resolve(ROOT, "node_modules/.bin/tsx");
// Entorno mínimo: sin `WHATSAPP_MODE` heredado (con `sandbox`/`live` el script NO corre contra el fake) ni nada del `.env`.
const BASE_ENV: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", TZ: "UTC" };
const line = (out: string, id: string) => out.split("\n").filter((l) => new RegExp(`^.\\s+${id}\\s`).test(l));

describe("[GA-WA2-DIAG] diagnose-whatsapp contra el Meta falso", () => {
  it("[GA-WA2-DIAG1] S1..S19 pasan (S14..S19 de coexistencia), ninguno manual, y sale con 0", () => {
    const out = execFileSync(TSX, ["--conditions=react-server", "scripts/diagnose-whatsapp.ts"], {
      cwd: ROOT,
      env: BASE_ENV,
      encoding: "utf8",
      timeout: 90_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (let i = 1; i <= 19; i++) {
      const ls = line(out, `S${i}`);
      expect(ls.length, `S${i}\n${out}`).toBe(1);
      expect(ls[0], `S${i}\n${out}`).toMatch(/^✓/);
    }
    expect(out).toMatch(/19 ✓ · 0 ✗ · 0 manuales/);
    // Nunca tokens ni codes en la salida (el fake los emite con el prefijo FAKEWA-).
    expect(out).not.toMatch(/FAKEWA-/);
  }, 120_000);

  it("[GA-WA2-DIAG2] --coexistence en sandbox exige WHATSAPP_MODE=sandbox y los flags; sin ellos sale con 2 sin tocar la red", () => {
    const run = (env: Record<string, string>, args: string[]) =>
      spawnSync(TSX, ["--conditions=react-server", "scripts/diagnose-whatsapp.ts", "--sandbox", "--coexistence", ...args], {
        cwd: ROOT,
        env: { ...BASE_ENV, ...env },
        encoding: "utf8",
        timeout: 60_000,
      });
    const noMode = run({}, ["--code", "x", "--waba", "123", "--to", "+5491100000000"]);
    expect(noMode.status).toBe(2);
    expect(noMode.stderr).toMatch(/WHATSAPP_MODE=sandbox Y --sandbox/);
    const noFlags = run({ WHATSAPP_MODE: "sandbox" }, []);
    expect(noFlags.status).toBe(2);
    expect(noFlags.stderr).toMatch(/Coexistencia: faltan --code --waba --to/);
    expect(noFlags.stdout).not.toMatch(/^[✓✗]/m);
    const live = run({ WHATSAPP_MODE: "live" }, []);
    expect(live.status).toBe(2);
    expect(live.stderr).toMatch(/Nunca contra live/);
  }, 120_000);
});

describe("[GA-WA2-DIAG] simulador: campos del webhook de la app (S17)", () => {
  let fake: InstalledFakeGraph;
  beforeEach(() => {
    fake = installFakeGraph();
  });
  afterEach(() => {
    fake.uninstall();
  });
  const url = `${FAKE_WA_APP_URL}/api/whatsapp/fake/v23.0/${FAKE_WA.WHATSAPP_APP_ID}/subscriptions`;

  it("[GA-WA2-DIAG3] GET /{app-id}/subscriptions con el app token lista los 4 campos, ninguno smb_* ni history", async () => {
    const res = await fakeGraphHandle(new Request(url, { headers: { authorization: `Bearer ${FAKE_WA.WHATSAPP_APP_ID}|${FAKE_WA.WHATSAPP_APP_SECRET}` } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { object: string; active: boolean; callback_url: string; fields: { name: string }[] }[] };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ object: "whatsapp_business_account", active: true });
    expect(body.data[0].callback_url).toBe(`${FAKE_WA_APP_URL}/api/webhooks/whatsapp`);
    const names = body.data[0].fields.map((f) => f.name).sort();
    expect(names).toEqual(["account_update", "message_template_status_update", "messages", "phone_number_quality_update"]);
    expect(names.some((n) => n.startsWith("smb_") || n === "history")).toBe(false);
    expect([...FAKE_APP_WEBHOOK_FIELDS].sort()).toEqual(names);
  });

  it("[GA-WA2-DIAG4] sin el app token (otro bearer o ninguno) → 190, como Meta", async () => {
    const cases: HeadersInit[] = [{ authorization: "Bearer FAKEWA-token-de-un-waba" }, {}];
    for (const headers of cases) {
      const res = await fakeGraphHandle(new Request(url, { headers }));
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: number } };
      expect(body.error.code).toBe(190);
    }
  });
});
