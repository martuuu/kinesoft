/**
 * PP-UI-AUTH (W4): íconos de las pantallas de entrada (prototipo `entrada.html`: i-cal, i-heart, i-wallet, i-check,
 * i-hourglass, i-mail). Propios y mínimos, como `components/portal/ui/icons.tsx`: el portal tiene techo de 125 kB y
 * no depende de los íconos del workspace. Decorativos (`aria-hidden`): el texto de al lado dice lo mismo.
 */
type P = { className?: string };
const base = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
};

export const IconCal = ({ className }: P) => (
  <svg {...base} className={className}>
    <rect x="3" y="5" width="18" height="16" rx="3" />
    <path d="M3 10h18M8 3v4M16 3v4" />
  </svg>
);
export const IconHeart = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />
  </svg>
);
export const IconWallet = ({ className }: P) => (
  <svg {...base} className={className}>
    <rect x="3" y="6" width="18" height="14" rx="3" />
    <path d="M3 10h18M16 15h2" />
  </svg>
);
export const IconCheck = ({ className }: P) => (
  <svg {...base} strokeWidth={2.4} className={className}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
export const IconHourglass = ({ className }: P) => (
  <svg {...base} className={className}>
    <path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9" />
  </svg>
);
export const IconMail = ({ className }: P) => (
  <svg {...base} className={className}>
    <rect x="3" y="5" width="18" height="14" rx="3" />
    <path d="M4 7l8 6 8-6" />
  </svg>
);
export const IconLock = ({ className }: P) => (
  <svg {...base} className={className}>
    <rect x="5" y="10" width="14" height="10" rx="2.5" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3" />
  </svg>
);
