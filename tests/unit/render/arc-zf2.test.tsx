/**
 * [ARC-ZF2] BC4 Z · fixes de UI de ZB (revisión visual/UX/copy de BC4) y de los handoffs de W4 a ZF2.
 *
 *   - [ARC-ZF2-1] ZB-1: archivar un turno que no estaba cancelado lo cancela: el confirm y el toast lo dicen y el perfil
 *     no ofrece [Deshacer] (no deshace la cancelación ni el aviso al paciente). El drawer y Turnos usan el mismo copy.
 *   - [ARC-ZF2-2] ZB-9: restaurar a alguien del Equipo pasa por confirm (antes de `save.run`); el resto, sin confirm.
 *   - [ARC-ZF2-3] ZB-4/ZB-5: la lista de Archivados tiene id para bajar hasta ella en mobile; el motivo bloqueado ocupa
 *     la fila entera desde 640 px.
 *   - [ARC-ZF2-4] ZB-6 + ARC-U-PAT-H1: la fila con registro dice por qué no tiene «Quitar» y pinta el estado fresco.
 *   - [ARC-ZF2-5] ZB-8 + ARC-E2E-H1: la hoja se titula «¿Dar de baja tu cuenta?», «el formulario de privacidad» es link
 *     (sin traer la página legal) e «Ir al inicio» cierra la sesión por POST a `/api/auth/sign-out`.
 *   - [ARC-ZF2-6] ZB-10: Plataforma con la cuenta archivada: sin salidas muertas de «habilitar», singular del toast,
 *     «Restaurar cuenta» primero y sin la línea roja «Deshabilitado el…».
 *   - [ARC-ZF2-7] ZB-7/ZB-11/ZB-14/W3-REV-5/ARC-PERF-2: copy y tono neutros de los catálogos, «Revisando…» mientras se
 *     cuentan los turnos futuros, `useSyncEmail` aparte de `user-actions`.
 *
 * Lógica pura con el símbolo real; el cableado de los componentes se afirma en el fuente (como `[ARC-U-AG5]`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const { proxy } = vi.hoisted(() => ({
  proxy: () =>
    new Proxy(
      {},
      {
        has: () => true,
        get: (_t: object, k: string | symbol) =>
          k === "__esModule" ? true : k === "then" ? undefined : async () => ({ ok: true, data: [] }),
      }
    ),
}));
// La frontera (actions con `server-only`/Prisma y Next); nunca los símbolos bajo test.
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/patient-user-profile", () => proxy());
vi.mock("@/lib/platform-users", () => proxy());
vi.mock("@/lib/two-factor", () => proxy());
vi.mock("@/lib/sessions", () => proxy());
vi.mock("@/lib/exercises", () => ({ listExercises: async () => [] }));
vi.mock("@/lib/plans-adopt", () => proxy());
vi.mock("@/lib/clinical-notes", () => proxy());
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, default: actual, cache: <T,>(fn: T) => fn };
});

import { renderToStaticMarkup } from "react-dom/server";
import { ARCHIVE_BOOKING_COPY, archiveBookingCopyFor } from "@/components/agenda/booking-drawer/status-actions";
import { ARCHIVE_COPY } from "@/lib/archive-copy";
import { ARCHIVADOS_LIST_ID, restoreMemberConfirm } from "@/components/configuracion/panels/archivados-logic";
import { SESSION_EXERCISE_REMOVE_HINT, sessionExerciseRemoveHint } from "@/components/seguimiento/session-detail";
import { WithPrivacyLink } from "@/components/portal/profile/delete-account";
import { ARCHIVED_ADDRESSES_COPY, DELETE_COPY } from "@/components/portal/profile/profile-copy";
import { PRIVACY_CONTACT_HREF } from "@/components/legal/legal-constants";
import { accessLinkBlockReason, ARCHIVED_ACCOUNT_FIRST } from "@/components/plataforma/users/users-logic";
import { restoreAccountToast } from "@/components/plataforma/users/user-actions";
import { EXERCISE_SHARES_COPY } from "@/components/patients/profile/exercise-share-logic";
import { OWNER_LOCKED_REASON } from "@/components/plataforma/team/team-logic";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("[ARC-ZF2-1] ZB-1: archivar un turno vivo avisa que se cancela y no ofrece [Deshacer]", () => {
  it("PENDING/CONFIRMED: confirm con los avisos, toast de cancelado, sin [Deshacer]", () => {
    for (const s of ["PENDING", "CONFIRMED"] as const) {
      const c = archiveBookingCopyFor(s);
      expect(c.message).toBe(ARCHIVE_BOOKING_COPY.confirmMessageLive);
      expect(c.message).toMatch(/^Se cancela, con los mismos avisos que al cancelarlo\./);
      expect(c.message).toMatch(/Si lo restaurás, vuelve cancelado\.$/);
      expect(c.success).toBe("Turno cancelado y movido a Archivados.");
      expect(c.undoable).toBe(false);
    }
  });
  it("COMPLETED/NO_SHOW también quedan cancelados (sin avisos): sin [Deshacer]", () => {
    for (const s of ["COMPLETED", "NO_SHOW"] as const) {
      const c = archiveBookingCopyFor(s);
      expect(c.message).toBe(ARCHIVE_BOOKING_COPY.confirmMessageClosed);
      expect(c.message).not.toMatch(/avisos/);
      expect(c.undoable).toBe(false);
    }
  });
  it("CANCELLED: el copy de siempre (= ARCHIVE_COPY) y [Deshacer]", () => {
    expect(archiveBookingCopyFor("CANCELLED")).toEqual({
      message: ARCHIVE_COPY.confirmArchive,
      success: ARCHIVE_COPY.archivedToast,
      undoable: true,
    });
  });
  it("el drawer y Turnos eligen el copy por estado; Turnos arma el [Deshacer] solo si `undoable`", () => {
    const drawer = read("components/agenda/booking-drawer/index.tsx");
    const body = drawer.slice(drawer.indexOf("const archive = async"), drawer.indexOf("const resetEditFields"));
    expect(body).toMatch(/const copy = archiveBookingCopyFor\(b\.status\)/);
    expect(body).toMatch(/message: copy\.message/);
    expect(body).toMatch(/toast\.success\(copy\.success\)/);
    expect(body).toMatch(/tone: "danger"/); // W3-REV-4 decidido por ZB: cancela de verdad.
    const turnos = read("components/patients/profile/views/turnos-view.tsx");
    const t = turnos.slice(turnos.indexOf("const archive = async"), turnos.indexOf("const undoArchive = async"));
    expect(t).toMatch(/const copy = archiveBookingCopyFor\(b\.status\)/);
    expect(t).toMatch(/copy\.undoable\s*\?\s*\{\s*title: ARCHIVE_COPY\.archivedToast,\s*action: \{ label: ARCHIVE_COPY\.undo/);
    expect(t).toMatch(/: \{ title: copy\.success \}/);
    // HF-ARC (29-nov): el título y el botón dicen «Eliminar» (lo que Martin buscaba); nunca «borrar» ni flecha.
    for (const v of Object.values(ARCHIVE_BOOKING_COPY)) expect(v).not.toMatch(/borr|→/i);
  });
});

describe("[ARC-ZF2-2] ZB-9: restaurar a alguien del Equipo pregunta", () => {
  it("copy con el nombre, que vuelve sin Co-titular y ocupa un lugar", () => {
    const c = restoreMemberConfirm("Ana Pérez");
    expect(c.title).toBe("¿Restaurar a Ana Pérez?");
    expect(c.message).toMatch(/sin «Co-titular» ni delegaciones/);
    expect(c.message).toMatch(/ocupa un lugar del plan/);
    expect(c.confirmLabel).toBe(ARCHIVE_COPY.restoreAction);
  });
  it("solo `membership`, y el confirm va ANTES de save.run", () => {
    const src = read("components/configuracion/panels/archivados-panel.tsx");
    const fn = src.slice(src.indexOf("const onRestore = useCallback"));
    expect(fn).toMatch(/if \(row\.kind === "membership" && !\(await confirm\(restoreMemberConfirm\(row\.title\)\)\)\) return;/);
    expect(fn.indexOf("await confirm(")).toBeLessThan(fn.indexOf("save.run("));
  });
});

describe("[ARC-ZF2-3] ZB-4 / ZB-5: Archivados en mobile", () => {
  it("la tarjeta de la lista lleva el id y elegir un chip baja hasta ella", () => {
    const src = read("components/configuracion/panels/archivados-panel.tsx");
    expect(ARCHIVADOS_LIST_ID).toBe("archivados-lista");
    expect(src).toMatch(/<Card id=\{ARCHIVADOS_LIST_ID\}/);
    expect(src).toMatch(/setListError\(null\);\s*scrollListIntoViewOnNarrow\(\);/);
    const logic = read("components/configuracion/panels/archivados-logic.ts");
    expect(logic).toMatch(/window\.innerWidth >= 640\) return;/);
    expect(logic).toMatch(/scrollIntoView\(\{ block: "start" \}\)/);
  });
  it("el motivo bloqueado va a lo ancho desde 640 px", () => {
    const css = read("components/configuracion/panels/archivados.module.css");
    const media = css.slice(css.indexOf("@media (min-width: 640px)"));
    expect(media).toMatch(/\.blocked \{\s*grid-column: 1 \/ -1;/);
  });
});

describe("[ARC-ZF2-4] ZB-6 + ARC-U-PAT-H1: Seguimiento", () => {
  it("con registro (nota o estado ≠ PENDING) explica por qué no se quita; en solo lectura no", () => {
    expect(sessionExerciseRemoveHint(false, { notes: null, status: "DONE" })).toBe(SESSION_EXERCISE_REMOVE_HINT);
    expect(sessionExerciseRemoveHint(false, { notes: "dolor 3/10", status: "PENDING" })).toBe(SESSION_EXERCISE_REMOVE_HINT);
    expect(sessionExerciseRemoveHint(false, { notes: "  ", status: "PENDING" })).toBeUndefined();
    expect(sessionExerciseRemoveHint(true, { notes: null, status: "DONE" })).toBeUndefined();
    expect(SESSION_EXERCISE_REMOVE_HINT).toMatch(/Skip/);
  });
  it("la fila pinta el estado fresco (`cur`) y recibe la pista", () => {
    const src = read("components/seguimiento/session-detail.tsx");
    expect(src).toMatch(/<ExerciseRow\s+sx=\{cur\}/);
    expect(src).toMatch(/removeHint=\{sessionExerciseRemoveHint\(disabled, cur\)\}/);
  });
});

describe("[ARC-ZF2-5] ZB-8 + ARC-E2E-H1: la baja de cuenta del portal", () => {
  it("título que dice lo que pasa; la fila sigue «Eliminar mi cuenta» (Meta)", () => {
    expect(DELETE_COPY.title).toBe("¿Dar de baja tu cuenta?");
    expect(DELETE_COPY.row).toBe("Eliminar mi cuenta");
  });
  it("«el formulario de privacidad» es link, con el mismo texto visible", () => {
    for (const text of [DELETE_COPY.archived, DELETE_COPY.done]) {
      const html = renderToStaticMarkup(<WithPrivacyLink text={text} />);
      expect(html).toContain(`href="${PRIVACY_CONTACT_HREF}"`);
      expect(html).toMatch(/target="_blank"/);
      expect(html.replace(/<[^>]+>/g, "")).toBe(text);
    }
    expect(renderToStaticMarkup(<WithPrivacyLink text="Sin la frase." />)).toBe("Sin la frase.");
  });
  it("«Ir al inicio» cierra la sesión por POST (sin location.assign) y la hoja no importa la página legal", () => {
    const src = read("components/portal/profile/delete-account.tsx");
    expect(src).toMatch(/f\.method = "post";/);
    expect(src).toMatch(/f\.action = `\/api\/auth\/sign-out\?next=\$\{encodeURIComponent\(doneHref\)\}`;/);
    expect(src).not.toMatch(/location\.assign/);
    expect(src).not.toMatch(/privacidad-content/);
    expect(read("components/legal/privacidad-content.tsx")).toMatch(/export \{ PRIVACY_CONTACT_HREF \};/);
  });
  // GA SET-3P (C-SET23): la lista de quitados está en la MISMA página (Mi cuenta), debajo de Domicilios: la pista ya no
  // es un link a otra página.
  it("ZB-15: Mi cuenta avisa en Domicilios dónde quedan los quitados, y la lista va justo debajo", () => {
    const page = read("app/(portal)/portal/(hub)/perfil/page.tsx");
    expect(page).toMatch(/<span data-removed-addresses-hint="">\{ARCHIVED_ADDRESSES_COPY\.hint\}<\/span>/);
    expect(page).toMatch(/<\/PortalList>\s*<ArchivedAddresses rows=\{archivedRows\} \/>/);
    expect(ARCHIVED_ADDRESSES_COPY.hint).toBe("Si quitás uno, queda en «Domicilios quitados» y lo podés restaurar.");
  });
});

describe("[ARC-ZF2-6] ZB-10: Plataforma con la cuenta archivada", () => {
  const okAuth = { status: "ok" as const, email: "a@x.com", emailConfirmed: true, lastSignInAt: null, banned: false, emailMismatch: false };
  it("el link de acceso pide restaurar, no habilitar", () => {
    expect(accessLinkBlockReason({ disabled: true, auth: okAuth, archived: true })).toBe(ARCHIVED_ACCOUNT_FIRST);
    expect(accessLinkBlockReason({ disabled: true, auth: okAuth })).toMatch(/habilitalo/);
    expect(ARCHIVED_ACCOUNT_FIRST).not.toMatch(/habilit/i);
  });
  it("singular y plural del toast de «Restaurar cuenta»", () => {
    expect(restoreAccountToast({ relinked: 1, skipped: 1 }).description).toBe(
      "Se volvió a vincular 1 ficha. 1 no se pudo vincular: en ese consultorio ya tiene otra ficha vinculada o la ficha está archivada."
    );
    expect(restoreAccountToast({ relinked: 0, skipped: 3 }).description).toMatch(/^3 no se pudieron vincular:/);
  });
  it("«Restaurar cuenta» va primero y la línea roja se esconde", () => {
    const src = read("components/plataforma/users/user-actions.tsx");
    const ua = src.slice(src.indexOf("export function UserActions"));
    expect(ua.indexOf("<AccountArchiveAction")).toBeLessThan(ua.indexOf("<SyncEmailAction"));
    expect(ua).toMatch(/\{!archive && <DisableAction/);
    expect(read("components/plataforma/users/user-detail.tsx")).toMatch(/\{!archive && user\.disabled && user\.disabledAt && \(/);
  });
});

describe("[ARC-ZF2-7] catálogos, Biblioteca y Plataforma", () => {
  it("ZB-11: los «Archivar» de catálogos son neutros (rojo solo lo que cancela turnos)", () => {
    // Marcador del botón en cada archivo: la ventana alrededor no tiene el rojo y sí el neutro.
    for (const [f, marker] of [
      ["components/configuracion/panels/services-panel.tsx", "onClick={() => void onArchive()}"],
      ["components/configuracion/panels/insurers-panel.tsx", "onClick={() => void onArchive()}"],
      ["components/configuracion/panels/practitioners/exceptions-editor.tsx", "onClick={() => void onArchive(r)}"],
      ["components/configuracion/panels/practitioners/own-service-form.tsx", "onClick={() => void archive()}"],
    ] as const) {
      const src = read(f);
      const at = src.indexOf(marker);
      expect(at, f).toBeGreaterThan(-1);
      const near = src.slice(at - 300, at + 600);
      expect(near, f).not.toMatch(/--danger-fg/);
      expect(near, f).toMatch(/--navy-700/);
    }
    expect(read("components/configuracion/panels/users-panel.tsx")).toMatch(/\{ label: ARCHIVE_COPY\.archiveAction, onSelect: archive \}/);
    expect(OWNER_LOCKED_REASON).toMatch(/suspenderlo o archivarlo/);
  });
  it("W3-REV-5: «Revisando…» mientras cuenta los turnos futuros, y un segundo clic no abre otro confirm", () => {
    for (const f of [
      "components/configuracion/panels/services-panel.tsx",
      "components/configuracion/panels/practitioners/own-service-form.tsx",
    ]) {
      const src = read(f);
      expect(src, f).toMatch(/\|\| checking\) return;/);
      expect(src, f).toMatch(/setChecking\(true\);[\s\S]*getServiceArchiveImpact[\s\S]*finally \{\s*setChecking\(false\);/);
      expect(src, f).toMatch(/IMPACT_BUSY_TEXT/);
    }
  });
  it("ZB-7: archivar un ejercicio propio dice dónde queda y sin «danger»", () => {
    const src = read("components/biblioteca/exercise-editor-drawer.tsx");
    const fn = src.slice(src.indexOf("const archive = async"), src.indexOf("const reloadPage"));
    expect(fn).toMatch(/\$\{ARCHIVE_COPY\.confirmArchive\}/);
    expect(fn).not.toMatch(/tone: "danger"/);
    expect(fn).toMatch(/restaurás desde Archivados, en Configuración\./);
  });
  it("ZB-14: quitar un compartido dice que queda en «Compartidos antes»", () => {
    expect(EXERCISE_SHARES_COPY.revokeConfirm("Puente", false).message).toMatch(/Queda en «Compartidos antes»\.$/);
    expect(EXERCISE_SHARES_COPY.revokeConfirm("Puente", true).message).toMatch(/Queda en «Compartidos antes»\.$/);
    expect("revokedSummary" in EXERCISE_SHARES_COPY).toBe(false);
  });
  it("ARC-PERF-2: Salud toma `useSyncEmail` de su archivo, no de `user-actions`", () => {
    expect(read("components/plataforma/health/health-board.tsx")).toMatch(
      /import \{ useSyncEmail \} from "@\/components\/plataforma\/users\/use-sync-email";/
    );
    expect(read("components/plataforma/users/user-actions.tsx")).not.toMatch(/export function useSyncEmail/);
  });
});
