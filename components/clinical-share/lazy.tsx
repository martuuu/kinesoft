"use client";

/**
 * BC2 W3 · U-VIS · versiones lazy (next/dynamic) de lo que no se ve al cargar. `/agenda` está en 179,3 de 180 kB y el
 * perfil del paciente pegado al tope: lo de compartir baja recién cuando se abre (un drawer, «Más datos», el detalle de
 * un archivo). Sin SSR: dependen de providers del cliente (toast, confirm) y no aportan nada al primer pintado.
 *
 * Importar SIEMPRE desde acá en pantallas del bundle inicial; los archivos de cada pieza, solo desde algo que ya es lazy.
 * El chip (`./share-chip`) y la lógica (`./logic`) son livianos: van estáticos.
 */
import dynamic from "next/dynamic";
import type {
  ClinicalRecordSharePanelProps,
  ClinicalShareListProps,
  ClinicalVisibilitySelectorProps,
  RevokeAllClinicalGrantsButtonProps,
} from "./types";

export const LazyClinicalVisibilitySelector = dynamic<ClinicalVisibilitySelectorProps>(
  () => import("./visibility-selector").then((m) => m.ClinicalVisibilitySelector),
  { ssr: false }
);

export const LazyClinicalShareList = dynamic<ClinicalShareListProps>(
  () => import("./share-list").then((m) => m.ClinicalShareList),
  { ssr: false }
);

export const LazyClinicalRecordSharePanel = dynamic<ClinicalRecordSharePanelProps>(
  () => import("./record-share-panel").then((m) => m.ClinicalRecordSharePanel),
  { ssr: false }
);

export const LazyRevokeAllClinicalGrantsButton = dynamic<RevokeAllClinicalGrantsButtonProps>(
  () => import("./revoke-all-button").then((m) => m.RevokeAllClinicalGrantsButton),
  { ssr: false }
);
