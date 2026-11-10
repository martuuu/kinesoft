/**
 * [MB2-PWA] Ícono «bajar / instalar», solo. Archivo propio porque lo usa la entrada «Instalar la app», que está en el
 * first load del shell: si viviera en `install-icons.tsx`, webpack metería TODOS los íconos de la guía en `shell-app`
 * (el chunk diferido de la guía usa el resto y los exports usados se suman por módulo; medido en el build de W2).
 */
export function IconDownload({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
    >
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 19h14" />
    </svg>
  );
}
