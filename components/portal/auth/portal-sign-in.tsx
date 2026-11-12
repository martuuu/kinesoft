/**
 * PP-UI-AUTH (W4, §5.1 «sin sesión», C-PP2, D-PP-23, R8): el ingreso al portal del paciente.
 *
 *   `<PortalSignIn searchParams={searchParams} />` lo pinta el hub (`/portal`) SIN sesión. Es la pantalla entera (trae
 *   su marco: barra con la marca de la plataforma y columna de 440 px), así que va sin `PortalShell` ni pestañas.
 *
 * Qué ofrece:
 *   - Google y Facebook con la primitiva de auth (`SocialButtons`, POST a `/api/auth/oauth/<proveedor>?next=`), los que
 *     estén prendidos en Supabase (D-VX16: uno apagado no se muestra; sin respuesta a tiempo, se muestran).
 *   - el email: con `PORTAL_AUTH_MODE=otp` pide el código de 6 a 8 números (y ofrece «Prefiero un link»); con `link` (el
 *     default hasta S13-S17 en verde) el link mágico de siempre. La isla (`EmailCodeForm`) pesa ≤ 4 kB gz.
 *   - D-PP-23: en la PWA instalada el email va PRIMERO (CSS `display-mode: standalone`, sin JS): en iOS la PWA tiene
 *     cookies propias y el ida y vuelta de Google o del link abre Safari, no la app.
 *   - R8: el staff que también es paciente usa otro email (pista en el pie, que se ve también en la pantalla del código:
 *     la espera no la repite, PP-ZF1/ZB-16) + link al login del equipo.
 *
 * `next`: `?c=<slug>` (+ `?n=` de la allow-list) como siempre, o `?next=` saneado con `safePortalNext` (solo `/portal…`).
 * Nada de auth en la URL: el email y el código viajan solo en el cuerpo de las actions.
 */
import Link from "next/link";
import { SocialButtons } from "@/components/auth/social-buttons";
import { loginErrorMessage } from "@/components/screens/auth-feedback";
import { visibleOAuthProviders } from "@/lib/oauth-providers-public";
import { portalAuthMode } from "@/lib/env";
import { PRIVACY_PATH, TERMS_PATH } from "@/lib/legal";
import type { OAuthProvider } from "@/lib/oauth-start";
import { PORTAL_AUTH_COPY as C } from "./auth-copy";
import { firstParam, signInTarget, type PortalSearchParams } from "./auth-paths";
import { PortalAuthFrame } from "./auth-frame";
import { EmailCodeForm } from "./email-code-form";
import s from "./auth.module.css";

export type PortalSignInProps = {
  /** Los `searchParams` de la página: `?c=<slug>`, `?n=<sección>`, `?next=<path del portal>`, `?error=<código>`. */
  searchParams?: PortalSearchParams;
};

/** Pantalla entera de ingreso (server, async: lee el flag y los proveedores de Supabase). */
export async function PortalSignIn({ searchParams }: PortalSignInProps) {
  const target = signInTarget(searchParams);
  const providers = await visibleOAuthProviders();
  return (
    <PortalAuthFrame>
      <div className={s.hero}>
        <h1>{C.heroTitle}</h1>
        <p>{C.heroLead}</p>
      </div>
      <PortalSignInOptions
        mode={portalAuthMode()}
        providers={providers}
        next={target.next}
        slug={target.slug}
        section={target.section}
        error={loginErrorMessage(firstParam(searchParams?.error) ?? undefined)}
        staffHintInFoot
      />
      <PortalSignInFoot />
    </PortalAuthFrame>
  );
}

export type PortalSignInOptionsProps = {
  mode: "link" | "otp";
  providers: readonly OAuthProvider[];
  /** Destino ya saneado (`safePortalNext` / `portalReturnPath`). */
  next: string;
  slug?: string | null;
  section?: string | null;
  /** Token de `/portal/vincular?t=` (el link vuelve a la invitación). */
  inviteToken?: string | null;
  /** Error del callback de OAuth (`?error=`), ya traducido. */
  error?: string | null;
  /** La pantalla trae `PortalSignInFoot` (con la pista R8): la espera del código no la repite (ZB-16). */
  staffHintInFoot?: boolean;
};

/** Sociales + divisor + email. Sin marco: la usa también `/portal/vincular` sin sesión. */
export function PortalSignInOptions({
  mode,
  providers,
  next,
  slug,
  section,
  inviteToken,
  error,
  staffHintInFoot,
}: PortalSignInOptionsProps) {
  const social = providers.length > 0;
  return (
    <div className={s.login} data-mode={mode}>
      {error && (
        <p role="alert" className={s.alert}>
          {error}
        </p>
      )}
      {social && (
        <>
          <SocialButtons providers={providers} next={next} className={s.social} />
          <div className={s.divider}>
            <span className={s.webOnly}>{C.dividerWeb}</span>
            <span className={s.pwaOnly}>{C.dividerPwa}</span>
          </div>
        </>
      )}
      <div className={s.email}>
        <EmailCodeForm
          mode={mode}
          next={next}
          slug={slug}
          section={section}
          inviteToken={inviteToken}
          social={social}
          staffHintInFoot={staffHintInFoot}
        />
      </div>
    </div>
  );
}

/** Pie legal + R8 (prototipo `.legal-foot`). */
export function PortalSignInFoot() {
  return (
    <p className={s.foot}>
      {C.legalLead}{" "}
      <Link href={TERMS_PATH} prefetch={false}>
        Términos y condiciones
      </Link>{" "}
      y la{" "}
      <Link href={PRIVACY_PATH} prefetch={false}>
        Política de privacidad
      </Link>
      .
      <br />
      {C.staffHint}{" "}
      <Link href="/login" prefetch={false}>
        {C.staffLogin}
      </Link>
      .
    </p>
  );
}
