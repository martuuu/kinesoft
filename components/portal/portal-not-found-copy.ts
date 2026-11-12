/**
 * Copy de los 404 del portal (`app/(portal)/portal/not-found.tsx` y `c/[slug]/not-found.tsx`, integrador de W4). Puro:
 * lo importan las dos pantallas y su test. Sin «→»; voseo.
 */
export const PORTAL_NOT_FOUND_COPY = {
  title: "No encontramos esta página",
  text: "Puede que el link esté mal copiado o que ya no exista.",
  hubCta: "Ir a mis consultorios",
  clinicCta: "Volver al inicio",
} as const;
