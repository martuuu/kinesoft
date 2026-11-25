/**
 * GA WA2 · WA2-U-MINE (W3a, diseño `wip-20/ga-wa2-design.md` §B «Quién conecta») · ¿Ve la pestaña personal «Mi WhatsApp»
 * (`/configuracion?tab=mi-whatsapp`) y con qué destino abre la ventana del alta?
 *
 * Regla: quien tiene profesional propio en este consultorio (`actor.practitionerId`, lo mismo que exige
 * `getMyWhatsAppPanel`), nunca una sesión de soporte (no es su número), con `WHATSAPP_MODE` ≠ off y con destino de
 * popup (sin `NEXT_PUBLIC_APP_URL` en fake no hay alta posible): «lo que no tiene funcionalidad se quita» (TP-3z), igual
 * que «WhatsApp» del consultorio (`whatsappTabFor`) y «Mi Mercado Pago». Puro sobre el actor y el entorno: 0 sentencias.
 * La cuenta la pide el panel al montar (`getMyWhatsAppPanel`), así `/configuracion` no suma lecturas para quien nunca
 * abre la pestaña.
 *
 * Por qué un módulo aparte y no en `lib/configuracion-page-loader.ts`: lo importan el loader (que arma la prop) y el mapa
 * de funciones por rol (`tests/unit/cf6d-feature-map.test.ts`) con el mismo símbolo, como `whatsappTabFor`.
 */
import "server-only";
import { whatsappMode } from "@/lib/env";
import { signupDialogTarget } from "@/lib/whatsapp/graph";
import type { WaAccountMode } from "@/lib/whatsapp/types";

/** Lo que la pestaña necesita antes de pedir sus datos (= `ConfiguracionWhatsAppData` sin `canManage`). Sin secretos. */
export type ConfiguracionMyWhatsAppData = {
  mode: WaAccountMode;
  dialog: NonNullable<ReturnType<typeof signupDialogTarget>>;
};

export function myWhatsAppTabFor(actor: {
  support: unknown;
  practitionerId: string | null | undefined;
}): ConfiguracionMyWhatsAppData | null {
  if (actor.support || !actor.practitionerId) return null;
  const mode = whatsappMode();
  if (mode === "off") return null;
  const dialog = signupDialogTarget();
  if (!dialog) return null;
  return { mode, dialog };
}
