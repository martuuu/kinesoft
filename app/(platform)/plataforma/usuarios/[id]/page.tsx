// load-ok: notFound() del usuario inexistente y en Plataforma no hay 404 en línea para renderizarlo como contenido; sin test de status no se suma loading propio (LOAD-SKL, #310 en AUDIT EJP-E2E-H1). Hereda el esqueleto de la lista.
import { notFound } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/platform-actor";
import { getPlatformAccountArchive, getPlatformUser } from "@/lib/platform-users-read";
import { UserDetailView } from "@/components/plataforma/users/user-detail";

export const dynamic = "force-dynamic";
export const metadata = { title: "Usuario · Plataforma" };

/**
 * /plataforma/usuarios/[id] — detalle y acciones (BO3-D). `requirePlatformAdmin` acá solo para saber quién mira
 * (no se ofrece «Deshabilitar» sobre uno mismo; el server igual lo rechaza). Es la misma foto memoizada del
 * request que usa el layout.
 */
export default async function PlataformaUsuarioPage({ params }: { params: { id: string } }) {
  // BC4 ARC-U-PLAT (C-ARC8): el archivo de la cuenta del portal (si la hay) cambia «Habilitar» por «Restaurar cuenta».
  // +1 lectura por pk siempre (en paralelo); el conteo, solo si la cuenta está archivada (ARC-PERF-5).
  // `getPlatformAccountArchive` valida el id y hace su gate.
  const [actor, user, archive] = await Promise.all([
    requirePlatformAdmin(),
    getPlatformUser(params.id),
    getPlatformAccountArchive(params.id),
  ]);
  if (!user) notFound();
  return <UserDetailView user={user} actorId={actor.userId} archive={archive} />;
}
