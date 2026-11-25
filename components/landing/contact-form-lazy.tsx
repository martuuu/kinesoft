"use client";

/**
 * GA WA2 · ZF3 (bundle del gate ZG): el formulario de contacto de la HOME, diferido.
 *
 * Por qué: con el `PhoneInput` (W3b, ~3 kB gz) la home pasó de 107,2 a 121,1 kB de JS inicial (tope 120 y +13 % sobre
 * el baseline). El formulario vive al pie de la home, muy debajo del pliegue, y arrastraba a la carga inicial su chunk
 * (form + `Field` + `Button`/`ButtonLink` con `next/link`) y el del `PhoneInput`. Con `next/dynamic` (SSR prendido) el
 * HTML del formulario sale igual en el render del server (mismo marcado, mismo `action` de la server action: sin JS
 * se envía igual, progressive enhancement) y su JS baja aparte, al hidratar ese bloque, fuera del primer paquete.
 *
 * `/contacto` NO usa esto: ahí el formulario es la página y va directo (`app/contacto/page.tsx`).
 * `startedAt` se repone al montar (`ContactForm`): montar un poco después solo corre el reloj del anti-bot hacia
 * adelante, nunca deja pasar a un bot.
 */
import dynamic from "next/dynamic";

export const LazyContactForm = dynamic(() => import("./contact-form").then((m) => m.ContactForm));
