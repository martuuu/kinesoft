module.exports = {
  plugins: {
    // MB2 (§33, C-MB2-TIER): PRIMERO, como string (Next 14.2 lo resuelve con `require.resolve(name, {paths:[dir]})`):
    // expande `@media (--k-tablet-down|--k-tablet|--k-desktop)` antes de que tailwind (`@apply`) y autoprefixer vean
    // las reglas, así las dos copias (natural y forzada por `data-ui-tier`) se procesan igual. Sin `--k-*` no toca nada.
    "./scripts/postcss-ui-tier.cjs": {},
    tailwindcss: {},
    autoprefixer: {},
  },
};
