import { redirect } from "next/navigation";
import type { Viewport } from "next";
import type { Role } from "@prisma/client";
import { cookies, headers } from "next/headers";
import { TweaksProvider } from "@/components/layout/tweaks-context";
import { UiPrefsProvider } from "@/components/layout/ui-prefs-context";
import { UI_COOKIE, buildBootScript, parseUiCookie, type UiPrefs } from "@/lib/ui-tier";
import { UIProviders } from "@/components/providers/ui-providers";
import { AppShell } from "@/components/layout/app-shell";
import { NavProgress } from "@/components/layout/nav-progress";
// Solo el TIPO: un valor de un módulo `"use client"` llega acá como client reference (ver shell-tenant-choice.ts).
import type { TenantBrand } from "@/components/layout/tenant-brand-context";
import { effectivePalette, palettesForTenant } from "@/lib/brand-palettes";
import type { Palette } from "@/lib/preferences-constants";
import { tenantLogoUrl } from "@/lib/tenant-logo";
import { ownPhotoUrlFor } from "@/lib/user-photo-logic";
import { getAccessSnapshot, getSessionBlock, tryGetActor } from "@/lib/session";
import { mpConnectMode, tenantAccessEnforcement } from "@/lib/env";
import { AccessBanner, bannerAudienceFor } from "@/components/layout/access-banner";
import { WriteRejectionNet, type WriteNetMode } from "@/components/layout/write-rejection-net";
import { canWrite, effectiveMode } from "@/lib/tenant-access";
import { SupportBanner } from "@/components/layout/support-banner";
import { shellTenantChoice } from "@/components/layout/shell-tenant-choice";
import { endSupport } from "@/lib/platform-support";
import { getTenantChoiceState } from "@/lib/tenant-choice";
import { switchTenant } from "@/lib/tenant-switch";
import { getUserPreferences } from "@/lib/preferences";
import { runWithRls } from "@/lib/rls";
import { safeNext } from "@/lib/safe-next";
import { loginPathForMissingSession } from "@/lib/session-cutoff";
import { decideAppGate } from "@/lib/onboarding-logic";
import { modulesFor } from "@/lib/tenant-modules";
import { capabilitiesForActor } from "@/lib/authz";
import { realtimeBootstrap } from "@/lib/realtime-bootstrap";
import { idleLoginHref, readIdleShellState } from "@/lib/idle-logout-internal";
import { directoryMode } from "@/lib/directory-mode";
import { hasAcceptedCurrentLegalCached } from "@/lib/legal-gate-internal";
import { legalGateFor } from "@/lib/legal-gate";

/**
 * MB-0b (C-MB5, MB-D13): `viewportFit: "cover"` SOLO en el workspace: la barra inferior (C-MB1) necesita que
 * `env(safe-area-inset-bottom)` valga lo que mide el indicador de inicio del iPhone (sin `cover` vale 0 y la barra
 * queda debajo). Las superficies públicas siguen con el viewport del root. Nunca `maximumScale`/`userScalable`: el
 * zoom al 200 % es requisito de accesibilidad.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1F4FBE",
};

/**
 * Guard for the entire authenticated workspace. Renders the AppShell only
 * when there is a valid actor. The demo fallback
 * (`KINESOFT_ALLOW_DEMO_ACTOR=1`) is honoured by `tryGetActor` itself so
 * local dev keeps working without Supabase.
 *
 * A3c-S-signup / IAM-3a — adónde va cada caso (lógica pura en `decideAppGate`):
 *   - sin sesión → `/login?next=<path>` (+ `reason=session_closed` si la sesión se cortó, M42b);
 *   - sesión sin ninguna membresía → `/onboarding` (ahí se ofrece primero
 *     la invitación pendiente, si la hay; si no, el alta del consultorio);
 *   - membresías pero ninguna usable → `/sin-acceso` (antes `/onboarding`, que
 *     rebotaba a /dashboard: bucle del 14-oct);
 *   - 2+ consultorios usables sin cookie válida → `/elegir-consultorio?next=`
 *     (decisión 6: se pregunta en cada login);
 *   - OWNER con `Tenant.onboardingCompletedAt == null` → `/onboarding`;
 *   - BO1-A: usuario deshabilitado → `/cuenta-desactivada`; consultorio suspendido
 *     o dado de baja sin otro usable → `/suspendido` (con otro usable entra a ese).
 *   - PL-1e (C-PL6): 2FA prendida y sin pasar en esta sesión → `/verificar-acceso?next=<path>`
 *     (sin Actor: `getActor` tira `two_factor`; el estado sale de la misma foto, sin queries).
 *   - LG-G (§27): con Actor y sin la versión vigente de los Términos aceptada → `/aceptar-terminos?next=<path>&via=app_gate`
 *     (después de todo lo anterior; soporte de Plataforma y actor demo exentos; lógica pura en `legalGateFor`).
 * Ningún destino está dentro de `(app)`, así que el gate no se puede rebotar a sí mismo.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // El layout no recibe el pathname: lo lee de `x-pathname`, que el middleware
  // pisa en cada request. safeNext lo deja pasar solo si es un path propio, así
  // que un header forjado por el cliente no abre un open redirect.
  const rawPath = headers().get("x-pathname");
  const nextPath = rawPath ? safeNext(rawPath, "") || null : null;

  // IN (§27): cierre por inactividad de la sesión «de navegador». PRIMERO, antes del actor, las preferencias y
  // cualquier loader: con la cookie `kine_idle` de ESTA sesión vencida (gracia de 60 s) se REDIRIGE al login (que pinta
  // `IdleExpired` y cierra la sesión). Es la PC compartida que Chrome restauró con la pestaña abierta.
  // Redirect y no `return <IdleExpired/>` (como decía el brief): en Next 14 la página hija se renderiza aparte del
  // layout (va en el `seedData` del payload RSC, `create-component-tree.js`), así que aunque el layout no pinte
  // `children`, la página corre sus loaders y su salida viaja en el HTML. `redirect()` corta el render entero, igual
  // que el gate de abajo. Solo aplica a la carga completa: en una navegación blanda Next no re-renderiza este layout,
  // y ahí manda `IdleLogout` en el cliente.
  const idle = await readIdleShellState();
  if (idle.kind === "expired") redirect(idleLoginHref(nextPath));

  const actor = await tryGetActor();
  // PF-0b: las preferencias dependen solo del actor: se piden YA, en paralelo con el gate (antes iban en serie
  // después del gate y del tx de tenant+rol). Si el gate redirige, la lectura se descarta; el `catch` vacío solo
  // evita el «unhandled rejection» en ese caso: el `await` de abajo vuelve a tirar el error si se usa.
  const prefsP = actor ? getUserPreferences() : null;
  prefsP?.catch(() => {});
  // Misma foto que usó `tryGetActor` (cache por request): una sola verificación de la sesión y una sola lectura de
  // membresías; las tres salen de esa foto sin queries. null = sin sesión (o actor demo).
  // BO1-A: `block` = usuario deshabilitado / consultorio suspendido o dado de baja.
  const [choice, snapshot, block] = await Promise.all([getTenantChoiceState(), getAccessSnapshot(), getSessionBlock()]);
  // LG-G (§27): ¿aceptó la versión vigente de los Términos? Se pide YA (en paralelo con el tx de soporte de abajo) y se
  // espera recién después del gate de sesión/acceso, que manda primero (un deshabilitado va a /cuenta-desactivada, un
  // titular con el alta abierta al onboarding, que ya pide la casilla). Una sentencia (índice `userId` de M8),
  // memoizada por request. Ni soporte ni el actor demo (sin foto): no se consulta. Mismo `catch` vacío que `prefsP`.
  const legalP = actor && snapshot && !actor.support ? hasAcceptedCurrentLegalCached(actor.userId) : null;
  legalP?.catch(() => {});

  // PL-1e: misma foto; con la 2FA pendiente no hay Actor (`resolveActor` corta antes), así que cae en la rama `!actor`.
  const twoFactorRequired = snapshot?.twoFactor.state === "required";
  let gate: string | null;
  // Rol de la membresía activa: ya se lee para el gate de onboarding; se
  // reusa para las capabilities del nav (EV-S) sin otra query.
  let role: Role | null = null;
  // CF3 (BR-L): logo y paleta del consultorio activo para el shell, de la MISMA fila que el gate (0 sentencias).
  let brandRow: { palette: string; logoUpdatedAt: Date | null } = { palette: "sky", logoUpdatedAt: null };
  if (!actor) {
    gate = decideAppGate({
      hasSession: !!snapshot,
      hasActor: false,
      access: snapshot?.state ?? null,
      needsChoice: false,
      role: null,
      onboardingCompleted: false,
      nextPath,
      block: block?.kind ?? null,
      twoFactorRequired,
      // [CZ-SA] De la misma foto (0 sentencias): el superadmin sin consultorio va a Plataforma, no al alta.
      platformAdmin: !!snapshot?.profile?.isPlatformAdmin && !snapshot.profile.disabledAt,
    });
  } else {
    // PF-0b: el rol y `onboardingCompletedAt` del consultorio activo ya están en la foto (la misma fila de
    // Membership + Tenant de la que salió el actor, leída en este request): sin tx (eran 4 idas y vueltas en serie
    // en cada página). Soporte (sin membresía en el destino) y el actor demo (sin foto) siguen leyéndolos.
    const fromSnapshot = !actor.support ? snapshot?.memberships.find((m) => m.tenantId === actor.tenantId) : undefined;
    const t = fromSnapshot
      ? {
          completed: !!fromSnapshot.tenant.onboardingCompletedAt,
          role: fromSnapshot.role,
          palette: fromSnapshot.tenant.palette,
          logoUpdatedAt: fromSnapshot.tenant.logoUpdatedAt,
        }
      : await runWithRls(actor.tenantId, async (tx) => {
          const [tenant, m] = await Promise.all([
            // CF3 (BR-L): + `palette` en la misma sentencia.
            tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { onboardingCompletedAt: true, palette: true } }),
            tx.membership.findUnique({
              where: { userId_tenantId: { userId: actor.userId, tenantId: actor.tenantId } },
              select: { role: true },
            }),
          ]);
          // Soporte y demo: sin logo. La ruta del logo exige sesión y membresía usable en el consultorio, y el soporte
          // no es miembro del destino (el demo no tiene sesión): la URL daría 404/401.
          return {
            completed: !!tenant?.onboardingCompletedAt,
            role: m?.role ?? null,
            palette: tenant?.palette ?? "sky",
            logoUpdatedAt: null,
          };
        });
    role = t.role;
    brandRow = { palette: t.palette, logoUpdatedAt: t.logoUpdatedAt };
    gate = decideAppGate({
      hasSession: !!snapshot,
      hasActor: true,
      access: snapshot?.state ?? null,
      // Sin foto (actor demo) no hay elección posible. BO2-E: el soporte ya eligió consultorio al entrar (la
      // cookie de soporte gana sobre la de consultorio); pedirle elegir lo mandaría a su consultorio propio.
      needsChoice: !!snapshot && choice.needsChoice && !actor.support,
      role: t.role,
      onboardingCompleted: t.completed,
      nextPath,
      // BO2-E: los bloqueos de la foto son los del consultorio PROPIO del superadmin (o su usuario); el destino de
      // soporte suspendido igual se puede mirar (la banda muestra su acceso real y todo va en solo lectura).
      block: actor.support ? null : (block?.kind ?? null),
      // Red: con Actor no debería estar pendiente (se corta antes de armarlo), pero si una carrera lo dejara, manda.
      twoFactorRequired,
    });
  }
  // GA SET-3 (handoff de SET-3K, M42b): sin sesión, el login dice POR QUÉ volvió (`?reason=session_closed` si la sesión
  // de este request se descartó por el corte de sesiones: cambiaron la contraseña o el email desde otro dispositivo).
  // `loginPathForMissingSession` arma el mismo `next` que `decideAppGate` y solo suma el motivo (lista cerrada del login).
  if (gate && !snapshot && gate.startsWith("/login")) gate = loginPathForMissingSession(nextPath);
  if (gate) redirect(gate);
  if (!actor) redirect(loginPathForMissingSession(nextPath));

  // LG-G (§27) · decisión de Martin (27-oct): «Cuentas que ya existían: si, da igual. Tenemos que resetar.» → TODO
  // usuario que entra al workspace sin haber aceptado la versión vigente de los Términos y la Política de privacidad
  // va a `/aceptar-terminos` (fuera de `(app)`: no se rebota a sí mismo, y ahí está «Cerrar sesión»). Cierra el hueco
  // de ZF1a: el reenvío del link de acceso, «olvidé mi contraseña» y entrar a `/dashboard` a mano después de `/reset`
  // llegaban al panel sin consentimiento. Redirect ANTES de los loaders del shell (mismo motivo que el de inactividad:
  // `redirect()` corta también el render de la página hija). Solo en la carga completa: una navegación blanda no
  // re-renderiza este layout, pero para llegar a ella hubo una carga completa que ya pasó por acá.
  const legalGate = legalGateFor({
    hasSession: !!snapshot,
    support: !!actor.support,
    accepted: legalP ? await legalP : true,
    nextPath,
  });
  if (legalGate) redirect(legalGate);

  // PL-F (handoff 8): con la barra superior el dashboard esconde su `ProfileMenu`, así que el switch «Aparezco en el
  // turnero online» del propio profesional también va en el menú de cuenta del topbar. Se lee una vez acá, solo si
  // el actor tiene ficha (misma query que `lib/dashboard.ts`); el soporte no tiene ficha propia en el destino.
  // PF-Z (`layout-app-tx-en-serie`): arranca en paralelo con las preferencias; antes esperaba a que terminaran y
  // sumaba una ida y vuelta a la base al primer byte de TODAS las páginas.
  // TP-3z: cobros online prendidos (0 sentencias). Con el modo `off` no hay «Cobros» ni «Mi Mercado Pago» (CF2: «Caja» sí).
  const onlinePayments = mpConnectMode() !== "off";
  let practitionerId: string | null = null;
  if (!actor.support) practitionerId = actor.practitionerId;
  const ownPublicBookingP = practitionerId
    ? runWithRls(actor.tenantId, (tx) =>
        tx.practitioner.findFirst({
          where: { id: practitionerId, tenantId: actor.tenantId },
          select: { id: true, publicBookingEnabled: true },
        })
      ).then((p) =>
        // TP-3z: `myMp` = existe la pestaña «Mi Mercado Pago» (cobros online prendidos); sin él el menú de cuenta no
        // ofrece el ítem. Viaja en el mismo objeto para no sumar props al chrome (bytes de todas las rutas staff).
        p ? { practitionerId: p.id, enabled: p.publicBookingEnabled, myMp: onlinePayments } : null
      )
    : Promise.resolve(null);
  // CF3b PH-U1 (M24, contrato FOTO): la foto PROPIA para el avatar del shell (`/api/me/photo?v=`, `ownPhotoUrlFor` de
  // PH-S). CF3 ZF4a: sale de la foto de acceso (`snapshot.profile.photoUpdatedAt`, misma sentencia que el resto del
  // perfil en `loadAccessMemberships`) → 0 sentencias; antes era una lectura aparte de `UserProfile` por carga completa.
  // La foto es la de la SESIÓN (nunca de un input). Soporte y demo, sin foto: el demo no tiene sesión (la ruta da 401) y
  // el soporte mira un consultorio del que no es miembro (su foto de acceso es la suya, no la del consultorio).
  const userPhotoUrl: string | null = snapshot && !actor.support ? ownPhotoUrlFor(snapshot.profile) : null;
  // Seed the Tweaks context with the user's persisted agenda preferences so
  // the week view + the Tweaks panel render the right state on first paint.
  // `actor` no es null acá (redirect de arriba), así que `prefsP` tampoco.
  const [prefs, ownPublicBooking] = await Promise.all([prefsP ?? getUserPreferences(), ownPublicBookingP]);
  // EV0 (EV-S): módulos del consultorio (vertical × plan × turnero, de
  // `actor.entitlements`) y capabilities del rol para filtrar el nav. Arrays y
  // no Sets porque cruzan al AppShell cliente. Solo UI: la barrera es
  // `assertModule`/`requireCapability` en cada action.
  const modules = Array.from(modulesFor(actor.entitlements));
  // BO2-E: el soporte no tiene membresía: sus capacidades son `SUPPORT_CAPS` (Secretaria sin clínico +
  // Configuración). PL-1 (H-PL1, H1b-16): para un miembro, por MIEMBRO (rol + si atiende + delegaciones, de
  // `Actor.membership`, sin query): con `capabilitiesFor(role)` un Titular sin agenda veía el nav clínico y una
  // Secretaria con «Configuración» no lo veía. Es la misma función que usan las actions.
  const capSet = await capabilitiesForActor(actor);
  const caps = Array.from(capSet);
  // SV07b: qué driver realtime usa este actor (off/local/supabase) y, con
  // supabase, la URL y la anon key públicas. Se le pasan las caps ya calculadas
  // para no releer la membresía; el token del canal lo pide el cliente aparte.
  const realtime = await realtimeBootstrap(actor, capSet);
  // SV11b (SV-D9): a quién se le avisa. Llegada → quien ATIENDE = rol clínico
  // (`clinical.read`: OWNER/ADMIN/PRACTITIONER). Desde IAM-4a la Secretaria y
  // BILLING ya llegan con `practitionerId` null; el chequeo de `clinical.read`
  // queda como red. Llamado → quien opera la agenda de todos. Las prefs salen
  // de `agendaPrefs` ya sanitizadas.
  const alertViewer = {
    practitionerId: capSet.has("clinical.read") ? actor.practitionerId : null,
    canOperateAll: capSet.has("agenda.operateAll"),
  };
  const initialAlertPrefs = {
    arrivalAlert: prefs.agendaView.arrivalAlert,
    callAlert: prefs.agendaView.callAlert,
  };
  const shellChoice = shellTenantChoice(!!actor.support, choice.options, switchTenant);
  // CF3 (BR-L, pedido de Martin del 05-nov): marca del consultorio activo para el shell (`TenantBrandProvider` en el
  // AppShell): un profesional en varios consultorios ve en cuál está. `v` del logo = `logoUpdatedAt`: subir o borrar el
  // logo en Configuración cambia la URL; la action revalida y su respuesta re-renderiza este layout (Next 14.2: una
  // server action sin header `RSC` se renderiza desde la raíz), así que no hace falta invalidar nada más.
  const brand: TenantBrand = {
    name: actor.tenantName,
    logoUrl: tenantLogoUrl(actor.tenantId, brandRow.logoUpdatedAt),
    palette: brandRow.palette,
  };
  const enforcement = tenantAccessEnforcement();
  // CF5-A (§32, decisión 4 de Martin): la red de escrituras que se escapan del hook va SIEMPRE (antes solo en lectura
  // real). En soporte, `off`: la banda de soporte tiene su propia red con su copy (las dos juntas = dos Toasts). Envuelve
  // al shell entero porque además le da el modo por contexto a `useSaveAction` (copy de un error redactado).
  const netMode: WriteNetMode = actor.support
    ? "off"
    : !canWrite(effectiveMode(actor.access.mode, enforcement))
      ? "read-only"
      : "normal";
  // MB2-TIER (C-MB2-TIER): preferencias de UI por dispositivo (cookie `ks_ui`: tier, barra inferior, chrome, riel).
  // Acá y NO en el root layout: leer una cookie ahí haría dinámicas a todas las públicas (este layout ya lo es por
  // `headers()`). `uiRaw` undefined = primer load: el script lee `kinesoft:tweaks` y el cliente escribe la cookie.
  const uiRaw = cookies().get(UI_COOKIE)?.value;
  const ui = parseUiCookie(uiRaw);
  return (
    <UIProviders>
      {/* VX F-d → MB2-TIER: script de arranque sin flash. Corre antes del primer pintado del shell (está antes en el
          HTML) y pone en <html> `data-palette` (misma precedencia que `hydrateTweaks`) y los atributos de la cookie
          (`data-k-chrome`, `data-k-bnav`, `data-k-bnav-autohide`, `data-ui-tier`). */}
      {/* BR-P: con la paleta del consultorio (`brand.palette`): la de marca solo se pinta en su consultorio. */}
      <script dangerouslySetInnerHTML={{ __html: bootScript(prefs.palette, brand.palette, uiRaw === undefined ? null : ui) }} />
      {/* GA LOAD-MNT: barra de navegación (barra + script en línea, idempotente). Una vez por layout de entrada, nunca
          en el root (C-F3.1); la lista la fija `[GA-LOAD-MNT1]`. */}
      <NavProgress />
      {/* MB2-TIER: arriba de Tweaks, que publica `t.dashChrome`/`t.sidebarCollapsed` desde la cookie (SSR sin salto). */}
      <UiPrefsProvider initial={ui} hasCookie={uiRaw !== undefined}>
      <TweaksProvider
        initialAgenda={{
          agendaShowWeekHeader: prefs.agendaShowWeekHeader,
          agendaShowSaturday: prefs.agendaShowSaturday,
          agendaShowSunday: prefs.agendaShowSunday,
        }}
        // PL-F1c: la paleta guardada en el server manda desde el primer render (antes solo la aplicaba el dashboard
        // al montarse, y pisaba lo elegido en Tweaks).
        initialPalette={prefs.palette}
        // BR-P: `Tenant.palette` del consultorio activo: decide si una paleta de marca («tmp») se puede pintar acá.
        tenantPalette={brand.palette}
        // RX-0 (C-RX2): cara de /sala (`agendaPrefs.receptionLayout`, ya sanitizada) para que Apariencia y el
        // escritorio arranquen con la elegida, sin flash.
        initialReceptionLayout={prefs.agendaView.receptionLayout}
      >
        <WriteRejectionNet mode={netMode}>
          <AppShell
            isPlatformAdmin={actor.isPlatformAdmin}
            // PL-F1c: avatar y menú de cuenta de la barra superior. `practitionerName` ya pasa por `displayUserName`
            // (nunca el email, decisión 19).
            userName={actor.practitionerName}
            ownPublicBooking={ownPublicBooking}
            modules={modules}
            vertical={actor.entitlements.vertical}
            caps={caps}
            // CF2 (P-NAV): sin cobros online no hay «Cobros» en el nav (`onlinePaymentsOnly`). Antes se sacaba
            // `billing.collect` de `caps` (`shellNavCaps`), y eso le habría escondido «Caja» a la Secretaria.
            onlinePayments={onlinePayments}
            realtime={realtime}
            alertViewer={alertViewer}
            initialAlertPrefs={initialAlertPrefs}
            // IAM-3b (decisión 6: un usuario, varios consultorios): el selector del sidebar usa la MISMA foto que el
            // gate (`getTenantChoiceState` de arriba, cache por request): ninguna query más. Solo los consultorios
            // usables de esta sesión. El activo es el del Actor (lo que la app está mostrando).
            // BO3-F: en soporte, sin selector (porqué en `shellTenantChoice`).
            tenantOptions={shellChoice.options}
            activeTenantId={actor.tenantId}
            switchTenantAction={shellChoice.switchAction}
            banner={
              actor.support ? <SupportBanner tenantName={actor.tenantName} endSupportAction={endSupport} /> : null
            }
            // IN (§27): sesión «de navegador» → `IdleLogout` con minutos, tag de la sesión y hora del server.
            idle={idle.kind === "on" ? idle.idle : null}
            // HD-9 (§27): con el directorio apagado, «Mi perfil público» no se ofrece (la página da 404). 0 sentencias.
            publicProfile={directoryMode() !== "off"}
            brand={brand}
            // CF3b PH-U1: avatar con la foto propia (null = iniciales). Ver `userPhotoP`.
            userPhotoUrl={userPhotoUrl}
          >
            {/* BO1-A: prueba por vencer, gracia o solo lectura (modo REAL; visible con `banner`/`enforce`). BO3-F: en
                soporte habla en tercera persona del consultorio (el superadmin no es el titular) y suma suspendido/baja,
                que el soporte sí puede mirar. */}
            {/* BO-Z B4: el llamado a escribir a soporte es para titular/admin; el resto lee «Avisale al titular». */}
            <AccessBanner
              access={actor.access}
              enforcement={enforcement}
              support={!!actor.support}
              audience={bannerAudienceFor(role)}
            />
            {children}
          </AppShell>
        </WriteRejectionNet>
      </TweaksProvider>
      </UiPrefsProvider>
    </UIProviders>
  );
}

/**
 * MB2-TIER: script inline de arranque sin flash (ex `paletteScript`, VX F-d). El texto lo arma `buildBootScript`
 * (`lib/ui-tier.ts`, puro, con un unit test que lo EJECUTA): paleta + atributos de la cookie `ks_ui` (`ui`; null = sin
 * cookie → lee `"kinesoft:tweaks"` de localStorage, la misma clave que `components/layout/tweaks-context.tsx`).
 * Acá queda la elección de la paleta, que depende del consultorio: la del server (`UserPreferences.palette`) gana; si no
 * hay, la de localStorage; si no, sky (precedencia de `hydrateTweaks`).
 * BR-P: la lista `P` es la de ESTE consultorio (`palettesForTenant(Tenant.palette)`: las generales + su paleta de
 * marca, si tiene). Una de marca guardada por el usuario en OTRO consultorio llega como sky (`effectivePalette`) y,
 * como el server ya trajo un valor, no cae al localStorage (que podría tener la misma de marca): igual que
 * `hydrateTweaks`.
 * Todo valor viaja como JSON escapado para `<script>` (`</script>` no lo cierra). `<html>` necesita
 * `suppressHydrationWarning` en el root: este script le agrega atributos antes de que React hidrate.
 */
function bootScript(serverPalette: Palette | null | undefined, tenantPalette: string, ui: UiPrefs | null): string {
  const allowed = palettesForTenant(tenantPalette);
  const server = serverPalette ? effectivePalette(serverPalette, tenantPalette) : null;
  return buildBootScript({ allowedPalettes: allowed, serverPalette: server, ui });
}
