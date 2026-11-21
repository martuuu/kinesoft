import "server-only";
/**
 * GA SET-3K · corte de sesiones en el acto (M42b `UserProfile.sessionsValidAfter`; enmienda de Martin del 21-nov, manda
 * sobre C-SET19).
 *
 * Por qué existe: desde PF-0b el access token se verifica LOCALMENTE (`lib/session-user.ts`, SECURITY §11.1) y vale
 * hasta su `exp` (≤ 1 h) aunque GoTrue cierre la sesión. Cambiar la contraseña o el email tenía que cerrar las OTRAS
 * sesiones «hasta en una hora»; Martin pidió que sea en el acto. El corte es una marca por usuario: todo token con
 * `iat` anterior se trata como «sin sesión» (`isIssuedBeforeCutoff`, `lib/session-jwt.ts`). Lo estampa solo
 * `lib/account-security-internal.ts`.
 *
 * Dónde se mira (todo request con sesión: staff, Plataforma y portal):
 *  - `getAccessSnapshot` (`lib/session.ts`): la columna viaja en la MISMA sentencia de las membresías (0 sentencias
 *    nuevas en toda página y action del equipo y de Plataforma). La foto deja el valor acá («cebado») para el resto del
 *    request.
 *  - `getSessionUser()` / `getStrictSessionUser()` / `getVerifiedSessionUser()` (`lib/session-user.ts`): si la foto no
 *    lo cebó (portal, turnero, /invite, /onboarding…), UNA lectura por PK de `UserProfile`, memoizada por request y por
 *    usuario (store de `requestAsyncStorage`, el mismo molde que la memo del token: `cache()` de React no deduplica
 *    dentro de una server action).
 * Medido en `tests/integration/ga-set-3k-revoke.test.ts` ([GA-SET-3K-REV6..7]): `getActor` = la misma única sentencia
 * de acceso de siempre; el portal suma 1 lectura por PK por request (no por llamada).
 *
 * Falla cerrado: si la lectura del corte falla, la sesión no vale (nunca se deja entrar por descarte). Sin store
 * (scripts, unit, integración fuera de un request) no hay memo: cada llamada lee.
 *
 * El middleware NO lo mira: corre en Edge, sin Prisma. No hace falta: no decide acceso, solo refresca la cookie; las
 * páginas, layouts, actions y rutas pasan siempre por las lecturas de arriba.
 */
import { requestAsyncStorage } from "next/dist/client/components/request-async-storage.external";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { timeAsync } from "@/lib/server-timing";
import { isIssuedBeforeCutoff } from "@/lib/session-jwt";

/** `"error"` = no se pudo leer (falla cerrado). */
export type SessionCutoffRead = Date | null | "error";

type RequestState = { cutoffs: Map<string, Promise<SessionCutoffRead>>; revoked: boolean };
const byRequest = new WeakMap<object, RequestState>();

function state(): RequestState | null {
  let s: object | undefined;
  try {
    s = requestAsyncStorage.getStore() as object | undefined;
  } catch {
    return null;
  }
  if (!s) return null;
  let st = byRequest.get(s);
  if (!st) {
    st = { cutoffs: new Map(), revoked: false };
    byRequest.set(s, st);
  }
  return st;
}

async function readCutoff(userId: string): Promise<SessionCutoffRead> {
  try {
    const row = await prismaService.userProfile.findUnique({
      where: { id: userId },
      select: { sessionsValidAfter: true },
    });
    // Sin perfil (alta en curso, /onboarding antes de crearlo): no hay corte que mirar.
    return row?.sessionsValidAfter ?? null;
  } catch (e) {
    logger.warn("session.cutoff_read_failed", { name: e instanceof Error ? e.name : typeof e });
    return "error";
  }
}

/**
 * Deja el corte de `userId` para el resto de ESTE request. Siempre pisa: lo llaman la foto de acceso (con el valor de su
 * sentencia) y el escritor del corte después de estampar (el valor nuevo manda). Fuera de un request, no hace nada.
 */
export function primeSessionCutoff(userId: string, value: Date | null | Promise<Date | null>): void {
  const st = state();
  if (!st) return;
  st.cutoffs.set(
    userId,
    Promise.resolve(value).then(
      (v) => v ?? null,
      () => "error" as const
    )
  );
}

/** El corte de `userId`: el cebado del request o una lectura por PK (memoizada por request). Nunca tira. */
export function sessionCutoffFor(userId: string): Promise<SessionCutoffRead> {
  const st = state();
  const hit = st?.cutoffs.get(userId);
  if (hit) return hit;
  const p = timeAsync("session-cutoff", () => readCutoff(userId));
  st?.cutoffs.set(userId, p);
  return p;
}

/** Marca que ESTE request traía una sesión cortada (para el `?reason=` del login). */
export function markSessionRevoked(): void {
  const st = state();
  if (st) st.revoked = true;
}

/**
 * ¿La sesión de ESTE request se descartó por el corte? Para que el que redirige al login lo diga
 * (`loginPathForMissingSession`). false fuera de un request.
 */
export function wasSessionRevokedThisRequest(): boolean {
  return state()?.revoked ?? false;
}

/**
 * Aplica el corte a un usuario ya verificado (firma/`exp` probados). null si no hay usuario, si su token es anterior al
 * corte o si el corte no se pudo leer. Nunca tira.
 */
export async function applySessionCutoff<T extends { id: string; issuedAt: number | null }>(user: T | null): Promise<T | null> {
  if (!user) return null;
  const cutoff = await sessionCutoffFor(user.id);
  if (cutoff === "error") return null;
  if (isIssuedBeforeCutoff(user.issuedAt, cutoff)) {
    markSessionRevoked();
    return null;
  }
  return user;
}

/** `?reason=` del login cuando la sesión se cortó (lista cerrada del login: lo pinta SET-3U2). */
export const LOGIN_REASON_SESSION_CLOSED = "session_closed";

/**
 * Destino del login para un request sin sesión: con `reason=session_closed` si la sesión se descartó por el corte, así
 * la persona entiende por qué volvió al login («Cerraste tu sesión en este dispositivo desde otro»). `next` es un path
 * interno ya saneado por el caller (`safeNext`).
 */
export function loginPathForMissingSession(next?: string | null): string {
  const q = new URLSearchParams();
  if (wasSessionRevokedThisRequest()) q.set("reason", LOGIN_REASON_SESSION_CLOSED);
  if (next && next !== "/dashboard") q.set("next", next);
  const s = q.toString();
  return s ? `/login?${s}` : "/login";
}
