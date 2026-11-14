"use client";

/**
 * «Sincronizar email» de Plataforma (detalle de usuario y Salud). Aparte para que Salud no arrastre `user-actions`
 * entero (ARC-PERF-2: +4 kB en `/plataforma/salud` con «Restaurar cuenta» de BC4). Movido tal cual de
 * `user-actions.tsx`.
 */
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { usePlatformAction } from "@/components/plataforma/reauth-modal";
import { repairSyncProfileEmail } from "@/lib/platform-users";

const GENERIC_ERROR = "Probá de nuevo en unos minutos.";

/** También la usa Salud (detector de emails distintos). */
export function useSyncEmail() {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const runPlatform = usePlatformAction();
  return async function syncEmail(p: { userId: string; profileEmail: string; authEmail: string | null }): Promise<void> {
    const ok = await confirm({
      title: "¿Sincronizar el email?",
      message: `El perfil pasa de ${p.profileEmail} a ${p.authEmail ?? "el email de su cuenta"}, que es con el que entra.`,
      confirmLabel: "Sincronizar",
    });
    if (!ok) return;
    try {
      const r = await runPlatform(() => repairSyncProfileEmail({ userId: p.userId }));
      if (!r.ok) {
        toast.error("No se pudo sincronizar", { description: r.error });
        return;
      }
      toast.success(r.data.changed ? "Email sincronizado" : "Ya estaba sincronizado");
      // PF1.2 (C-PF4): con cambio, la action revalida `/plataforma`.
      // refresh-ok: sin cambio no revalida, y la fila que ofrecía sincronizar estaba vieja.
      if (!r.data.changed) router.refresh();
    } catch {
      toast.error("No se pudo sincronizar", { description: GENERIC_ERROR });
    }
  };
}
