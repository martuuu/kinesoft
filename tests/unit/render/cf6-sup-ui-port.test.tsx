/**
 * [CF6-SUP-UIP] CF6c W3 · SUP-UI-PORT: la hoja «Eliminar mi cuenta» del portal gana la casilla «Además quiero que
 * supriman mis datos» (C-SUP11, parte del portal; C-SUP2 rama `PORTAL_SESSION`).
 *
 *   - [CF6-SUP-UIP1] sin la casilla, todo igual que BC4: `requestAccountDeletion` y nunca `requestAccountErasure`;
 *   - [CF6-SUP-UIP2] con la casilla, `requestAccountErasure` EN LUGAR de `requestAccountDeletion` (no las dos), con
 *     `erasure: "requested" | "already"`;
 *   - [CF6-SUP-UIP3] los rechazos vuelven con el copy de la action (cuenta del equipo, actividad, sesión vencida);
 *   - [CF6-SUP-UIP4] el aviso final: la salida de BC4 tal cual (`data-deletion`) + una línea del pedido de supresión;
 *   - [CF6-SUP-UIP5] la hoja sin tildar: la casilla nueva con su ayuda, antes de «Entiendo…», y el copy de BC4;
 *   - [CF6-SUP-UIP6] la hoja tildada: copy veraz con el borrado de fichas apagado (`TENANT_RECORD_ERASURE_ENABLED`);
 *   - [CF6-SUP-UIP7] accesibilidad y foco: casillas nativas dentro de su `<label>`, ayuda por `aria-describedby`,
 *     orden de tabulación casilla → «Entiendo…» → botón, apagadas mientras se manda;
 *   - [CF6-SUP-UIP8] cableado: superficie liviana (`useLightSave`, sin UIProviders), destildar/tildar limpia «Entiendo…»
 *     y la misma hoja sirve en Mi cuenta (/portal/perfil, antes /portal/ajustes) y en /portal/incorporacion (sin props nuevas).
 *
 * Se testean los símbolos reales de `delete-account.tsx` / `profile-copy.ts`; solo se mockean las actions (frontera
 * server) y la navegación. Sin DOM (`renderToStaticMarkup`, como el resto de `tests/unit/render`): la interacción se
 * prueba en `submitAccountDeletion` (lo que corre el botón) y el cableado en el fuente (molde `[ARC-ZF2-5]`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  deletion: vi.fn(),
  erasure: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/patient-user-profile", () => ({ requestAccountDeletion: st.deletion }));
vi.mock("@/lib/portal-erasure", () => ({ requestAccountErasure: st.erasure }));

import { renderToStaticMarkup } from "react-dom/server";
import * as mod from "@/components/portal/profile/delete-account";
import * as copyMod from "@/components/portal/profile/profile-copy";
import { DELETE_COPY } from "@/components/portal/profile/profile-copy";
import { ERASURE_COPY } from "@/lib/patient-erasure-types";
import { PORTAL_ACCOUNT_COPY } from "@/lib/patient-user-profile-types";
import { TENANT_RECORD_ERASURE_ENABLED } from "@/lib/legal";

// Acceso laxo: los símbolos nuevos no existen antes del cambio (nacen `it.fails`) y tsc tiene que cerrar igual.
type AnyFn = (...a: never[]) => unknown;
const M = mod as unknown as Record<string, AnyFn | undefined>;
const C = DELETE_COPY as unknown as Record<string, string | undefined>;
const sheetCopy = (erase: boolean) =>
  (copyMod as unknown as { deleteSheetCopy: (e: boolean) => Record<string, string> }).deleteSheetCopy(erase);
const submit = (erase: boolean) => (M.submitAccountDeletion as unknown as (e: boolean) => Promise<unknown>)(erase);
type FormProps = { erase: boolean; ok: boolean; busy: boolean; error: string | null; infoHref: string; onErase: () => void; onOk: () => void };
const Form = (p: FormProps) => {
  const F = M.DeleteAccountForm as unknown as (p: FormProps) => JSX.Element;
  return <F {...p} />;
};
const Done = (p: { erasure: "requested" | "already" | null }) => {
  const D = M.DeleteAccountDone as unknown as (p: { erasure: "requested" | "already" | null }) => JSX.Element;
  return <D {...p} />;
};

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const text = (out: string) =>
  out.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const base: FormProps = { erase: false, ok: false, busy: false, error: null, infoHref: "/privacidad#eliminar-cuenta", onErase: () => {}, onOk: () => {} };
const form = (over: Partial<FormProps> = {}) => renderToStaticMarkup(<Form {...base} {...over} />);
const ERASE_LABEL = "Además quiero que supriman mis datos";

beforeEach(() => {
  st.deletion.mockReset();
  st.erasure.mockReset();
});

describe("[CF6-SUP-UIP] «Eliminar mi cuenta» + «Además quiero que supriman mis datos»", () => {
  it("[CF6-SUP-UIP1] sin la casilla: la baja de BC4 (requestAccountDeletion), nunca la supresión", async () => {
    st.deletion.mockResolvedValue({ ok: true, data: { status: "archived" } });
    expect(await submit(false)).toEqual({ ok: true, erasure: null });
    expect(st.deletion).toHaveBeenCalledTimes(1);
    expect(st.deletion).toHaveBeenCalledWith({ confirm: true });
    expect(st.erasure).not.toHaveBeenCalled();
  });

  it("[CF6-SUP-UIP2] con la casilla: requestAccountErasure EN LUGAR de requestAccountDeletion (requested / already)", async () => {
    for (const erasure of ["requested", "already"] as const) {
      st.deletion.mockReset();
      st.erasure.mockReset();
      st.erasure.mockResolvedValue({ ok: true, data: { status: "archived", erasure } });
      expect(await submit(true)).toEqual({ ok: true, erasure });
      expect(st.erasure).toHaveBeenCalledTimes(1);
      expect(st.erasure).toHaveBeenCalledWith({ confirm: true });
      expect(st.deletion).not.toHaveBeenCalled();
    }
  });

  it("[CF6-SUP-UIP3] los rechazos vuelven con el copy de la action, sin tocar el otro camino", async () => {
    for (const error of [PORTAL_ACCOUNT_COPY.staff, ERASURE_COPY.busy, "Tu sesión venció. Volvé a ingresar."]) {
      st.erasure.mockResolvedValueOnce({ ok: false, error });
      expect(await submit(true)).toEqual({ ok: false, error });
    }
    expect(st.deletion).not.toHaveBeenCalled();
    st.deletion.mockResolvedValueOnce({ ok: false, error: PORTAL_ACCOUNT_COPY.alreadyArchived });
    expect(await submit(false)).toEqual({ ok: false, error: PORTAL_ACCOUNT_COPY.alreadyArchived });
    // Un rechazo con la casilla tildada sugiere solo dar de baja (SUP-PORT-D4: `staff_history` rechaza la supresión
    // pero no la baja); sin la casilla, no. La hoja lo reconoce por el comienzo del copy de la action (sin importar el
    // módulo de tipos con zod): si el copy cambia, esto cae.
    expect(PORTAL_ACCOUNT_COPY.staff.startsWith(C.staffRefusalLead!)).toBe(true);
    const withErase = form({ erase: true, ok: true, error: PORTAL_ACCOUNT_COPY.staff });
    expect(withErase).toMatch(/role="alert"/);
    // INT-W3 (W3-REV-1): con la casilla tildada, el copy propio va EN LUGAR del de la action («no se puede dar de baja»
    // es falso para esta cuenta: la baja de BC4 sí la acepta). Ya no salen las dos frases que se contradecían.
    // `text()` deja un espacio donde cierra el link de «el formulario de privacidad»: se normaliza antes del punto.
    expect(text(withErase).replace(/ \./g, ".")).toContain(C.eraseRefusedStaff);
    expect(withErase).toMatch(/role="alert"[^>]*>[\s\S]*<a [^>]*href="[^"]+"[^>]*>el formulario de privacidad<\/a>/);
    expect(text(withErase)).not.toContain(PORTAL_ACCOUNT_COPY.staff);
    expect(text(withErase)).not.toContain("no se puede dar de baja");
    expect(C.eraseRefusedStaff).toContain(C.eraseRefusedHint);
    const withoutErase = form({ erase: false, ok: true, error: PORTAL_ACCOUNT_COPY.staff });
    expect(text(withoutErase)).toContain(PORTAL_ACCOUNT_COPY.staff);
    expect(text(withoutErase)).not.toContain(C.eraseRefusedHint);
    // «Hay actividad…» no es un rechazo de la supresión: sin la sugerencia.
    expect(text(form({ erase: true, ok: true, error: ERASURE_COPY.busy }))).not.toContain(C.eraseRefusedHint);
  });

  it("[CF6-SUP-UIP4] aviso final: la salida de BC4 tal cual + la línea del pedido de supresión", () => {
    const plain = renderToStaticMarkup(<Done erasure={null} />);
    expect(plain).toMatch(/role="status"/);
    // El `<p data-deletion>` dice exactamente lo de BC4 (la E2E `[ARC-E2E6b]` hace `toHaveText(DELETE_COPY.done)`).
    const p = /<p[^>]*data-deletion="archived"[^>]*>([\s\S]*?)<\/p>/.exec(plain);
    expect(p && p[1].replace(/<[^>]+>/g, "")).toBe(DELETE_COPY.done);
    expect(plain).toContain(`href="/contacto?motivo=privacidad"`);
    expect(plain).not.toContain("data-erasure");

    const requested = renderToStaticMarkup(<Done erasure="requested" />);
    expect(/<p[^>]*data-deletion="archived"[^>]*>([\s\S]*?)<\/p>/.exec(requested)?.[1].replace(/<[^>]+>/g, "")).toBe(DELETE_COPY.done);
    expect(requested).toContain('data-erasure="requested"');
    expect(text(requested)).toContain(C.doneErase);
    const already = renderToStaticMarkup(<Done erasure="already" />);
    expect(already).toContain('data-erasure="already"');
    expect(text(already)).toContain(C.doneEraseAlready);
    expect(C.doneErase).not.toBe(C.doneEraseAlready);
    for (const t of [C.doneErase!, C.doneEraseAlready!]) expect(t).toMatch(/mail/);
  });

  it("[CF6-SUP-UIP5] sin tildar: la casilla nueva con su ayuda, antes de «Entiendo…», y el resto de BC4 igual", () => {
    const out = form();
    const t = text(out);
    expect(t).toContain(ERASE_LABEL);
    expect(t).toContain(C.eraseHint);
    expect(t.indexOf(ERASE_LABEL)).toBeLessThan(t.indexOf(DELETE_COPY.check));
    // Lo de BC4, literal (arc-u-port lo fija en la page).
    expect(t).toContain(text(DELETE_COPY.archived));
    expect(t).toContain(DELETE_COPY.records);
    expect(t).toContain(DELETE_COPY.bookings);
    expect(t).toContain(DELETE_COPY.check);
    expect(sheetCopy(false)).toMatchObject({ archived: DELETE_COPY.archived, records: DELETE_COPY.records, check: DELETE_COPY.check, send: DELETE_COPY.send });
    expect(out).not.toMatch(/<input[^>]*name="erase"[^>]*checked=""/);
  });

  it("[CF6-SUP-UIP6] tildada: copy veraz con el borrado de fichas apagado (sin prometer borrar fichas hoy)", () => {
    expect(TENANT_RECORD_ERASURE_ENABLED).toBe(false);
    const on = sheetCopy(true);
    expect(on.archived).toBe(C.eraseAccount);
    expect(on.records).toBe(C.eraseRecords);
    expect(on.check).toBe(C.checkErase);
    expect(on.send).toBe(C.sendErase);
    // Se suprime la cuenta; sobre las fichas, el mail (C-SUP12: hoy el mail dice «pedíselo a tu consultorio»).
    expect(on.archived).toMatch(/suprim/);
    expect(on.records).toMatch(/mail/);
    expect(on.records).toContain("Ley 26.529");
    for (const s of Object.values(on)) {
      expect(s).not.toMatch(/borramos tus? fichas?|se borran? tus? fichas?|tu historia clínica se borra/i);
      expect(s).not.toMatch(/no se puede deshacer|Eliminamos tu cuenta|Se borran tu cuenta/);
    }
    // Con la casilla, «queda archivada… la recuperamos» ya no es cierto: no se muestra.
    const out = form({ erase: true });
    const t = text(out);
    expect(out).toMatch(/<input[^>]*name="erase"[^>]*checked=""/);
    expect(t).not.toContain(text(DELETE_COPY.archived));
    expect(t).not.toContain(DELETE_COPY.check);
    expect(t).toContain(on.archived);
    expect(t).toContain(on.records);
    expect(t).toContain(on.check);
    expect(t).toContain(DELETE_COPY.bookings);
    expect(on.send).not.toBe(DELETE_COPY.send);
  });

  // CF6c ZB-1: al prender el flag (push B, C-SUP12) se reescriben `eraseRecords` y `bookings` con la casilla: las fichas
  // sin HC ni cobros se borran con sus turnos. Este guard cae ese día para que la hoja no salga mintiendo.
  it("[CF6-ZB1] el copy de la supresión es el del flag apagado", () => {
    expect(TENANT_RECORD_ERASURE_ENABLED).toBe(false);
    expect(DELETE_COPY.eraseRecords).toContain("no se borran");
  });

  it("[CF6-SUP-UIP7] accesibilidad y foco: casillas nativas en su label, ayuda por aria-describedby, orden y busy", () => {
    const out = form();
    const labels: string[] = out.match(/<label[^>]*>[\s\S]*?<\/label>/g) ?? [];
    expect(labels).toHaveLength(2);
    // Orden de tabulación: la supresión primero, después «Entiendo…» (el botón está en el pie de la hoja).
    expect(labels[0]).toMatch(/<input[^>]*type="checkbox"[^>]*name="erase"/);
    expect(text(labels[0])).toBe(ERASE_LABEL);
    expect(labels[1]).toMatch(/<input[^>]*type="checkbox"/);
    expect(text(labels[1])).toBe(DELETE_COPY.check);
    const described = /<input[^>]*name="erase"[^>]*aria-describedby="([^"]+)"/.exec(out) ?? /<input[^>]*aria-describedby="([^"]+)"[^>]*name="erase"/.exec(out);
    expect(described).not.toBeNull();
    const hint = new RegExp(`<p[^>]*id="${described![1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>([\\s\\S]*?)</p>`).exec(out);
    expect(hint && text(hint[1])).toBe(C.eraseHint);
    // Sin tabindex negativo ni aria-hidden: la casilla se alcanza con el teclado.
    expect(labels[0]).not.toMatch(/tabindex="-1"|aria-hidden/);
    expect(labels[0]).not.toMatch(/disabled=""/);
    // Mientras se manda, las dos casillas quedan apagadas (no se cambia el camino con el pedido en vuelo).
    const busy = form({ busy: true, ok: true, erase: true });
    expect(busy.match(/<input[^>]*type="checkbox"[^>]*disabled=""/g)?.length).toBe(2);
    // El error se anuncia.
    expect(form({ error: ERASURE_COPY.busy })).toMatch(/<p[^>]*role="alert"[^>]*>[\s\S]*Hay actividad/);
  });

  it("[CF6-SUP-UIP8] cableado: liviana, el botón corre submitAccountDeletion y cambiar la casilla limpia «Entiendo…»", () => {
    const src = read("components/portal/profile/delete-account.tsx");
    expect(src).toMatch(/import \{ useLightSave \} from "@\/hooks\/use-light-save";/);
    expect(src).toMatch(/import \{ requestAccountErasure \} from "@\/lib\/portal-erasure";/);
    expect(src).toMatch(/import \{ requestAccountDeletion \} from "@\/lib\/patient-user-profile";/);
    const imports = (src.match(/^import .*$/gm) ?? []).join("\n");
    expect(imports).not.toMatch(/use-save-action|ui-providers|"@\/components\/ui\/|toast|framer-motion|lib\/patient-user-profile-types|lib\/patient-erasure-types|lib\/legal"/);
    expect(src).toMatch(/const r = await submitAccountDeletion\(erase\);/);
    // Tildar o destildar la supresión cambia lo que se confirma: «Entiendo…» se vuelve a pedir.
    expect(src).toMatch(/onErase=\{\(\) => \{\s*setErase\(\(v\) => !v\);\s*setOk\(false\);/);
    // El botón final dice lo que hace en los dos caminos.
    expect(src).toMatch(/busy \? C\.sending : copy\.send/);
    // `profile-copy.ts` sigue sin imports (lo leen las islas de cliente).
    expect(read("components/portal/profile/profile-copy.ts")).not.toMatch(/^import /m);
    // La misma hoja en Mi cuenta (GA SET-3P; antes Ajustes) y en la re-aceptación (W2-REV-2 / INT-W2-D2): sin props nuevas.
    for (const page of ["app/(portal)/portal/(hub)/perfil/page.tsx", "app/(portal)/portal/incorporacion/page.tsx"]) {
      expect(read(page), page).toMatch(/<DeleteAccount infoHref=\{ACCOUNT_DELETION_INFO_HREF\} doneHref=\{hubHome\(\)\} \/>/);
    }
    expect(src).toMatch(/export function DeleteAccount\(\{ infoHref, doneHref \}: \{ infoHref: string; doneHref: string \}\)/);
  });
});
