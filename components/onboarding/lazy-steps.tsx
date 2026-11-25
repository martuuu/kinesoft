"use client";

/**
 * GA WA2 · ZF3 (bundle del gate ZG): los pasos del catálogo del alta (Servicios y Obras sociales), diferidos.
 *
 * Por qué: el `PhoneInput` (W3b) entró a `/onboarding` por los pasos 1 (consultorio) y 2 (sede) y la ruta pasó de 157,1
 * a 161,2 kB de JS inicial (tope 160). La page (server) importaba TODOS los pasos aunque pinta uno solo, así que cada
 * paso pagaba el JS de los demás. Servicios y Obras sociales (`steps-catalog.tsx`: precios con `MoneyInput`, chips,
 * altas en línea) son de la mitad del alta y los más pesados: con `next/dynamic` (SSR prendido) el paso se pinta igual
 * desde el server y su JS baja aparte, solo cuando se está en ese paso. Mismo patrón que las pestañas del perfil del
 * paciente (`patient-profile.tsx`, PF1.1 C-PF2). Los pasos 1 y 2 siguen directos: son el primer pliegue del alta.
 */
import dynamic from "next/dynamic";

export const StepServices = dynamic(() => import("./steps-catalog").then((m) => m.StepServices));
export const StepInsurers = dynamic(() => import("./steps-catalog").then((m) => m.StepInsurers));
