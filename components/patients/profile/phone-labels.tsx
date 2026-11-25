"use client";

/**
 * GA WA2 · ZF3 (bundle del gate ZG): cómo se MUESTRA cada teléfono del perfil del paciente, ya formateado en el server.
 *
 * Por qué: TEL-U-SHOW (W3b) mostraba los teléfonos con `formatPhone` de `lib/phone.ts` en el hero y en «Datos», dos
 * islas de cliente de la carga inicial de `/pacientes/[id]`: el parser entero viajaba al navegador solo para pintar
 * («+54 9 11 2345-6789») y la ruta pasó de 179,1 a 180,6 kB (tope 180). La página (server) arma el mapa crudo → texto con
 * `patientPhoneLabels` (`lib/patient-phone-labels.ts`) y este contexto lo reparte; el parser sigue en los drawers de
 * edición, que ya son diferidos. Sin mapa (o un número que no está) se ve el crudo recortado: la lectura tolerante de
 * D-TEL-2, la misma que da `formatPhone` con un número que no parsea.
 */
import { createContext, useContext, type ReactNode } from "react";

export type PhoneLabels = Readonly<Record<string, string>>;

const PhoneLabelsContext = createContext<PhoneLabels>({});

export function PhoneLabelsProvider({ labels, children }: { labels: PhoneLabels; children: ReactNode }) {
  return <PhoneLabelsContext.Provider value={labels}>{children}</PhoneLabelsContext.Provider>;
}

/** El texto de un teléfono según el mapa (o el crudo recortado). Puro. */
export function phoneLabelOf(labels: PhoneLabels, raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  return labels[s] ?? s;
}

/** `(raw) => texto` con el mapa del perfil. */
export function usePhoneLabel(): (raw: string | null | undefined) => string {
  const labels = useContext(PhoneLabelsContext);
  return (raw) => phoneLabelOf(labels, raw);
}
