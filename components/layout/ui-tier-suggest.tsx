"use client";

/**
 * MB2-TIER (W1) · STUB de la sugerencia del modo tablet (C-MB2-T): lo completa la sesión TWK en W2. El AppShell ya lo
 * monta para que TWK no tenga que tocar `app-shell.tsx`.
 *
 * Lo que va a hacer: una vez por dispositivo, si `shouldSuggestTablet` (`lib/ui-tier.ts`: puntero fino,
 * `screen.width ≤ 1366`, viewport ≥ 1024) y 5 s quieto: «Tu pantalla es chica: probá el diseño tablet, con el menú en
 * riel y barras más compactas.» [Probar] [Ahora no]. «Probar» aplica al instante (`useUiPrefs().set({ tier: "tablet" })`)
 * con [Deshacer]; `onOpenAppearance` lleva a Apariencia → «Diseño de pantalla».
 */
export function UiTierSuggest(props: { onOpenAppearance?: () => void }): null {
  void props; // stub: la firma es el contrato con W2
  return null;
}
