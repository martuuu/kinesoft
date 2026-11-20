import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME } from "@/lib/brand";
// Superficie del paciente, sin Actor: canal service (BYPASSRLS), solo LECTURAS acotadas por el par del token firmado.
import { prismaService as prisma } from "@/lib/db";
import { getPortalUser, loadPortalClinicContext, type PortalClinicContext } from "@/lib/portal-identity-internal";
import { portalEmailHash, readPortalInviteToken } from "@/lib/portal-invite-token";
import { submitPortalInvite } from "@/lib/portal-vincular";
import { PORTAL_VINCULAR_ERRORS, portalVincularErrorFrom, type PortalVincularError } from "@/lib/portal-vincular-copy";
import { visibleOAuthProviders } from "@/lib/oauth-providers-public";
import { portalAuthMode } from "@/lib/env";
import { clinicHome, hubHome, hubLink } from "@/lib/portal-paths";
import { clinicInitials } from "@/lib/portal-branding";
import { toArMobileE164 } from "@/lib/phone-e164";
import { PortalAuthFrame } from "@/components/portal/auth/auth-frame";
import { PortalSignInOptions } from "@/components/portal/auth/portal-sign-in";
import { PortalFormSubmit } from "@/components/portal/ui/form-submit";
import { PortalDeniedBody } from "@/components/portal/auth/portal-denied";
import { AuthClinicMark } from "@/components/portal/auth/clinic-brand";
import { readExpiredInviteClaims } from "@/components/portal/auth/invite-claims";
import { IconCal, IconHeart, IconHourglass, IconMail, IconWallet } from "@/components/portal/auth/auth-icons";
import { firstParam, type PortalSearchParams } from "@/components/portal/auth/auth-paths";
import s from "@/components/portal/auth/auth.module.css";

/**
 * ES4 S24v → PP-UI-AUTH (W4, PP0-c) · `/portal/vincular?t=<token>`: la invitación del consultorio, CON SU MARCA (logo,
 * nombre y `data-palette` del consultorio que invita; sin el logo de la plataforma al lado, §5.1).
 *
 * El GET NUNCA escribe (mismo criterio anti-escáner que `/auth/confirm`: los antivirus de correo abren los links).
 * Solo lee: el token (firma y vencimiento, sin base), la marca pública del consultorio (`loadPortalClinicContext`) y,
 * con sesión, si la ficha ya es de esta cuenta. Vincular es un POST explícito (`submitPortalInvite`, form sin JS) que
 * usa el CAS de `lib/portal-link-internal.ts`; si falla vuelve acá con `?e=<código>`.
 *
 * Estados (prototipo `entrada.html#vincular`): invitación vencida (con la marca y WhatsApp/teléfono del consultorio para
 * pedir otra) o inválida · sin sesión (Google/Facebook + código o link, que vuelven acá con el token) · cuenta denegada
 * (H-ID-4: «Esta cuenta es del equipo» SOLO para `staff`; superadmin y deshabilitada → «no puede usar el portal») ·
 * sesión con otro email · lista para aceptar · ya vinculada · vinculada a otra cuenta.
 *
 * No muestra datos de la ficha (ni el nombre del paciente): con el link reenviado, alguien sin la cuenta correcta solo ve
 * la marca del consultorio que invitó. El email del destinatario tampoco (el token guarda solo su hash).
 */
export const dynamic = "force-dynamic";
// El token viaja en la URL: que no salga en el Referer hacia ningún otro origen.
export const metadata: Metadata = { title: `Vincular tu cuenta · ${BRAND_NAME}`, referrer: "same-origin", robots: { index: false } };

const AR = "America/Argentina/Buenos_Aires";
const EXPIRES = new Intl.DateTimeFormat("es-AR", { timeZone: AR, weekday: "long", day: "numeric", month: "long" });

/** D-PP-4: el WhatsApp DEL CONSULTORIO (`Tenant.whatsapp`), solo si lo publicó. */
const WA_CTA = "Escribir por WhatsApp"; // claim-ok: prisma/schema.prisma:58

/** Mensaje precargado del WhatsApp: sin datos del paciente ni de la invitación (C-PP6). */
const WA_EXPIRED_TEXT = "Hola, me llegó la invitación al portal de pacientes pero venció. ¿Me mandan una nueva?";

export default async function PortalVincular({ searchParams }: { searchParams?: PortalSearchParams }) {
  const token = firstParam(searchParams?.t);
  const claims = readPortalInviteToken(token);
  if (!token || !claims) {
    const expired = readExpiredInviteClaims(token);
    const ctx = expired ? await loadPortalClinicContext(expired.tenantId) : null;
    return <Expired ctx={ctx} />;
  }

  const ctx = await loadPortalClinicContext(claims.tenantId);
  if (!ctx) return <Expired ctx={null} />;

  const error = portalVincularErrorFrom(firstParam(searchParams?.e));
  if (error === "invalid" || error === "not_found") return <Expired ctx={ctx} code={error} />;

  const back = hubLink(token);
  const me = await getPortalUser();

  if (!me) {
    const providers = await visibleOAuthProviders();
    return (
      <Branded ctx={ctx}>
        <Invites ctx={ctx} />
        <p className={s.lead} style={{ textAlign: "center" }}>
          Entrá con el email al que te llegó la invitación.
        </p>
        <PortalSignInOptions mode={portalAuthMode()} providers={providers} next={back} inviteToken={token} />
      </Branded>
    );
  }

  if (me.denied) {
    return (
      <Branded ctx={ctx} head={false}>
        <PortalDeniedBody reason={me.denied} back={back} />
      </Branded>
    );
  }

  if (portalEmailHash(me.email) !== claims.emailHash) {
    return (
      <Branded ctx={ctx} head={false}>
        <div className={s.empty}>
          <div className={s.emptyIco}>
            <IconMail />
          </div>
          <h2>Esta invitación es para otro email</h2>
          <p>
            Entraste con <strong>{me.email}</strong>. Entrá con el email al que te llegó la invitación o pedile a{" "}
            {ctx.name} que la mande al tuyo.
          </p>
        </div>
        <SignOut next={back} label="Usar otra cuenta" primary />
      </Branded>
    );
  }

  const patient = await prisma.patient.findFirst({
    where: { id: claims.patientId, tenantId: claims.tenantId },
    select: { userId: true },
  });
  // ES4-Z (b): ya vinculada a OTRA cuenta (o el POST volvió con un rechazo sin arreglo desde acá) → sin form: volver a
  // intentar no cambia nada.
  const dead: PortalVincularError | null =
    patient?.userId && patient.userId !== me.id
      ? "linked_elsewhere"
      : error === "linked_elsewhere" || error === "conflict"
        ? error
        : null;
  if (dead) {
    return (
      <Branded ctx={ctx} head={false}>
        <div className={s.empty}>
          <h2>No pudimos vincular tu cuenta</h2>
        </div>
        <p role="alert" className={s.alert}>
          {PORTAL_VINCULAR_ERRORS[dead]}
        </p>
        <Link href={hubHome()} className={`${s.btn} ${s.primary}`}>
          Ir a Mis consultorios
        </Link>
      </Branded>
    );
  }
  if (patient?.userId === me.id) {
    return (
      <Branded ctx={ctx}>
        <p className={s.lead} style={{ textAlign: "center" }}>
          Tu cuenta ya está vinculada con <strong>{ctx.name}</strong>.
        </p>
        <Link href={clinicHome(ctx.slug)} className={`${s.btn} ${s.primary}`}>
          Ir a mi portal
        </Link>
      </Branded>
    );
  }

  // DIR-0: el email nunca hace de nombre; sin nombre, el avatar va sin iniciales y abajo solo el email.
  const fullName = me.fullName?.trim() || null;
  return (
    <Branded ctx={ctx}>
      <Invites ctx={ctx} />
      <div className={`${s.card} ${s.who}`}>
        <span className={s.avatar} aria-hidden="true">
          {(fullName && clinicInitials(fullName)) || "·"}
        </span>
        <span className={s.rowMain}>
          {fullName ? <span className={s.rowTitle}>{fullName}</span> : null}
          <span className={s.rowSub}>{me.email}</span>
        </span>
      </div>
      {error && (
        <p role="alert" className={s.alert}>
          {PORTAL_VINCULAR_ERRORS[error]}
        </p>
      )}
      <form action={submitPortalInvite}>
        <input type="hidden" name="t" value={token} />
        {/* GA LOAD-PUB: «Vinculando…» con la A4 mientras la action vincula y redirige (antes, sin señal). */}
        <PortalFormSubmit className={`${s.btn} ${s.primary}`} busyText="Vinculando…">
          Aceptar invitación
        </PortalFormSubmit>
      </form>
      <SignOut next={back} label="No soy yo · usar otra cuenta" />
      <p className={s.tiny}>La invitación vence el {EXPIRES.format(new Date(claims.exp * 1000)).replace(",", "")}.</p>
    </Branded>
  );
}

/** Marco con la marca del consultorio que invita (PP0-c): `data-palette`, logo grande y nombre; pie sin la plataforma. */
function Branded({ ctx, head = true, children }: { ctx: PortalClinicContext; head?: boolean; children: ReactNode }) {
  return (
    <PortalAuthFrame palette={ctx.palette} platformBrand={false}>
      {head ? (
        <div className={s.vinHead}>
          <AuthClinicMark name={ctx.name} logoUrl={ctx.logoUrl} size={72} />
          <h1>{ctx.name} te invita a su portal de pacientes</h1>
        </div>
      ) : (
        <div className={s.vinHead}>
          <AuthClinicMark name={ctx.name} logoUrl={ctx.logoUrl} size={56} />
        </div>
      )}
      {children}
      <p className={s.foot}>Portal de pacientes de {ctx.name}</p>
    </PortalAuthFrame>
  );
}

/**
 * Lo que se gana (prototipo). Sin prometer lo que el consultorio no usa: el tratamiento solo con planes o ejercicios;
 * pagar solo con Mercado Pago conectado y una política de cobro prendida.
 */
function Invites({ ctx }: { ctx: PortalClinicContext }) {
  const treatment = ctx.modules.includes("planes") || ctx.modules.includes("ejercicios");
  const pay = ctx.payments.mpConnected && ctx.payments.policyMode !== "OFF";
  return (
    <ul className={`${s.card} ${s.benefits}`}>
      <li>
        <IconCal />
        Ver tus turnos, cambiarlos o cancelarlos
      </li>
      <li>
        <IconHeart />
        {treatment ? "Seguir tu tratamiento y tus ejercicios" : "Ver lo que el consultorio comparte con vos"}
      </li>
      {pay && (
        <li>
          <IconWallet />
          Pagar con Mercado Pago y guardar tus comprobantes
        </li>
      )}
    </ul>
  );
}

function Expired({ ctx, code = "invalid" }: { ctx: PortalClinicContext | null; code?: "invalid" | "not_found" }) {
  // claim-ok: prisma/schema.prisma:58
  const wa = ctx ? toArMobileE164(ctx.contact.whatsapp) : null;
  const tel = ctx?.contact.phone?.replace(/[^\d+]/g, "") ?? "";
  const body = (
    <>
      <div className={s.empty}>
        <div className={s.emptyIco}>
          <IconHourglass />
        </div>
        <h2>{code === "not_found" ? "No pudimos usar esta invitación" : "Esta invitación ya venció"}</h2>
        <p>
          {code === "not_found"
            ? PORTAL_VINCULAR_ERRORS.not_found
            : ctx
              ? `Las invitaciones duran 7 días. Pedile a ${ctx.name} que te mande una nueva.`
              : PORTAL_VINCULAR_ERRORS.invalid}
        </p>
      </div>
      {wa && (
        <a
          className={`${s.btn} ${s.primary}`}
          href={`https://wa.me/${wa.slice(1)}?text=${encodeURIComponent(WA_EXPIRED_TEXT)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {WA_CTA}
        </a>
      )}
      {tel.replace(/\D/g, "").length >= 6 && (
        <a className={`${s.btn} ${wa ? s.outline : s.primary}`} href={`tel:${tel}`}>
          Llamar al consultorio
        </a>
      )}
      <p className={s.hint} style={{ textAlign: "center" }}>
        Si ya tenés tu portal,{" "}
        <Link href={hubHome()} className={s.linkBtn} style={{ display: "inline", minHeight: 0, padding: 0 }}>
          entrá desde acá
        </Link>
        .
      </p>
    </>
  );
  return ctx ? (
    <Branded ctx={ctx} head={false}>
      {body}
    </Branded>
  ) : (
    <PortalAuthFrame>{body}</PortalAuthFrame>
  );
}

function SignOut({ next, label, primary = false }: { next: string; label: string; primary?: boolean }) {
  return (
    <form action={`/api/auth/sign-out?next=${encodeURIComponent(next)}`} method="post">
      <button type="submit" className={`${s.btn} ${primary ? s.primary : s.ghost}`}>
        {label}
      </button>
    </form>
  );
}
