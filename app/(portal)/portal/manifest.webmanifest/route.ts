import { WEB_MANIFEST_CONTENT_TYPE, buildHubPortalManifest } from "@/lib/portal-pwa";

/**
 * PP-PWA (§33 §5.1, D-PP-16): manifest de la PWA del hub del portal (`/portal`), con la marca de la plataforma. Se
 * ofrece cuando la cuenta tiene 2+ consultorios (`portalInstallTarget`). `id` `/portal/` ≠ `/` del staff
 * (`app/manifest.ts`, que no se toca): son dos apps. Scope sin barra final: ver `lib/portal-pwa.ts`.
 *
 * Estático (no lee cookies ni el request) y fuera del matcher de `middleware.ts`: con mantenimiento prendido saldría
 * 503 y la instalación fallaría; con sesión, el refresh de Supabase lo marcaría `private, no-store`.
 */
export const dynamic = "force-static";

export function GET(): Response {
  return new Response(JSON.stringify(buildHubPortalManifest()), {
    headers: { "content-type": WEB_MANIFEST_CONTENT_TYPE },
  });
}
