import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignOutButton, StatusHeading, StatusLink, StatusText } from "@/app/plataforma-mfa/shared";
import { getAccessSnapshot, sessionBlockOf } from "@/lib/session";
import { ExportButtonInline } from "@/components/configuracion/panels/export-download";
import { SupportContact } from "@/components/ui/support-contact";
import { BRAND_NAME } from "@/lib/brand";
import { contactHref } from "@/lib/support-contact";
import { canExportTenantData, isCoOwner } from "@/lib/capabilities";

export const dynamic = "force-dynamic";
export const metadata = { title: "Consultorio suspendido" };

/**
 * `/suspendido` (BO1-A). Adónde manda el layout de la app a una sesión cuyo consultorio (o todos los suyos) está
 * suspendido o dado de baja desde /plataforma y no tiene otro usable (con otro usable entra a ese).
 *
 * Molde de `/sin-acceso`: fuera de `(app)`, el motivo se recalcula desde la sesión (no viene en la URL) y NUNCA
 * redirige solo a la app (si el bloqueo ya no está, muestra un botón): una carrera con el layout no arma un bucle.
 * Las redirecciones automáticas son al login (sin sesión) y a /cuenta-desactivada (usuario deshabilitado, que manda
 * sobre esto); ninguna vuelve acá sola.
 *
 * BO-D4: el OWNER de un consultorio suspendido descarga él la exportación de sus datos (BO5-C). El link lleva el
 * `tenantId` porque acá no hay consultorio activo; `/api/consultorio/export` vuelve a exigir el titular de ese
 * consultorio (el botón es UX, no la barrera). CT-INT (CF3b, H4): «titular» = `canExportTenantData` (el principal o el
 * co-titular), el mismo predicado de la ruta; con `b.role === "OWNER"` el co-titular no veía el botón que la ruta sí
 * le acepta.
 *
 * CZ-EXP (CZ W1, ZA-8 de BC2; decisión 4 de Martin del 15-nov): la ruta pide la 2FA prendida y el código fresco de esta
 * sesión. El `<a download>` pasó a `ExportButtonInline`: confirma con `confirmTenantExportStepUp` y, si falta el código,
 * lo pide EN LÍNEA debajo del botón (con «Te pedimos el código por seguridad clínica…»). En línea y no con
 * `StepUpProvider` porque esta página es superficie pública (C-F7): el modal trae `Modal` → framer-motion y el guard
 * `public-surface-imports` lo prohíbe. Por lo mismo ya no importa `export-panel` (que trae el modal).
 */
export default async function SuspendidoPage() {
  const s = await getAccessSnapshot();
  if (!s) redirect("/login");
  const block = sessionBlockOf(s);
  if (block?.kind === "user_disabled") redirect("/cuenta-desactivada");

  if (!block) {
    return (
      <AuthShell variant="centered" introAs="p">
        <StatusHeading eyebrow="Todo en orden" title="Podés volver a entrar" />
        <StatusText last>No hay nada bloqueado en tu acceso.</StatusText>
        <StatusLink href="/dashboard">Entrar a {BRAND_NAME}</StatusLink>
        <SignOutButton />
      </AuthShell>
    );
  }

  const closed = block.kind === "tenant_closed";
  // ¿Es titular (principal o co-titular) de alguno de los consultorios bloqueados? (los datos los ve el propio
  // usuario: son suyos). BO-Z B6: TODOS los que tenga como titular, no solo el del bloqueo que se muestra (un titular
  // de dos suspendidos solo podía bajar uno). El de este bloqueo, primero.
  const ownerBlocks = s.tenantBlocks
    .filter((b) => canExportTenantData(b))
    .sort((a, b) => Number(b.tenantName === block.tenantName) - Number(a.tenantName === block.tenantName));
  // BO-Z B4: el contacto con soporte es del titular/admin; el resto del equipo no decide nada sobre el consultorio.
  // CT-INT: el co-titular también (es titular; el ticket es del consultorio, no de la suscripción).
  const thisBlock = s.tenantBlocks.find((b) => b.tenantName === block.tenantName);
  const canContact = !thisBlock || thisBlock.role === "OWNER" || thisBlock.role === "ADMIN" || isCoOwner(thisBlock);

  return (
    <AuthShell variant="centered" introAs="p">
      <StatusHeading
        eyebrow={closed ? "Consultorio dado de baja" : "Consultorio suspendido"}
        title={closed ? `${block.tenantName} ya no está activo` : `${block.tenantName} está suspendido`}
      />
      <StatusText>
        {closed
          ? "Tus datos no se borraron. Si necesitás volver a usar el consultorio o tenés dudas, "
          : "Mientras esté suspendido no se puede entrar a la agenda ni a los pacientes. Si creés que es un error, "}
        {canContact ? (
          <>
            {/* PV (TK-U2): `/contacto?motivo=suspendido` abre un ticket TENANT en este consultorio con la identidad de la
                sesión (antes, un mailto que no dejaba rastro en /plataforma). */}
            <SupportContact motivo="suspendido" />.
          </>
        ) : (
          "avisale al titular del consultorio."
        )}
      </StatusText>
      {ownerBlocks.length > 0 ? (
        <>
          <StatusText>
            Como titular, podés descargar el export de todos tus datos: pacientes, turnos, pagos, planes e historia
            clínica.
          </StatusText>
          {/* CZ-EXP: botón cliente y no `<a download>` ni ButtonLink: primero confirma el código (la ruta da 403 sin él) y
              recién después baja el archivo de /api con un `<a download>` temporal (no es una navegación del router). */}
          {ownerBlocks.map((b) => (
            <ExportButtonInline
              key={b.tenantId}
              tenantId={b.tenantId}
              label={ownerBlocks.length === 1 ? "Descargar el export de mis datos" : `Descargar el export de ${b.tenantName}`}
            />
          ))}
        </>
      ) : (
        <StatusText muted>Si trabajás también en otro consultorio, o querés armar el tuyo, podés seguir desde acá.</StatusText>
      )}
      {/* PV ZF2 (B13): el único camino a soporte era el «escribinos» dentro del párrafo; a quien le suspendieron el
          consultorio es lo primero que busca, así que también va como botón. Solo para titular/admin (BO-Z B4). */}
      {canContact ? (
        <StatusLink href={contactHref("suspendido")} variant="ghost">
          Escribinos por tu consultorio
        </StatusLink>
      ) : null}
      {/* /onboarding con membresías no usables ofrece invitaciones pendientes o el alta: no rebota a la app. */}
      <StatusLink href="/onboarding" variant="ghost">
        Ver invitaciones o crear mi consultorio
      </StatusLink>
      {/* Con descarga, «Cerrar sesión» queda ghost: un solo botón lleno por pantalla (antes había dos primarios). */}
      <SignOutButton variant={ownerBlocks.length > 0 ? "ghost" : "primary"} />
    </AuthShell>
  );
}
