import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

// The landing page is a separate, statically built site. It never imports from
// `web/`; the shared design tokens live in `src/styles/tokens.css`.
export default defineConfig({
  site: 'https://kinbot.nitodev.com.br',
  output: 'static',
  devToolbar: { enabled: false },
  integrations: [react()],
  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'pt-BR'],
    routing: {
      prefixDefaultLocale: false,
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
});
