// Tailwind v4 through PostCSS. The desktop renderer re-exports this file
// (apps/desktop/src/renderer/postcss.config.mjs). The plugin is imported here, not named by
// string, so it resolves from this package and not from apps/desktop (which does not have it).
import tailwindcss from '@tailwindcss/postcss';

export default {
  plugins: [tailwindcss()],
};
