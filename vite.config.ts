import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    cloudflare(),
    {
      name: 'riverguide-offline-assets',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler(_html, { bundle }) {
          if (!bundle) return;
          // List lazy chunks and their styles for the service worker without preloading them in the browser.
          const assets = Object.keys(bundle).filter((file) => file.startsWith('assets/') && /\.(?:js|css)$/.test(file));
          return [{ tag: 'meta', attrs: { name: 'rg-offline-assets', content: assets.map((file) => `/${file}`).join(' ') } }];
        },
      },
    },
  ],
});
