import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// The development extension's id, pinned by its manifest `key`
// (web/extension/dev-key/). Read at build time so the page can message it.
function devExtensionId(): string {
  try {
    return readFileSync(new URL('../extension/dev-key/extension-id.txt', import.meta.url), 'utf8').trim();
  } catch {
    return '';
  }
}

// The party server's address stays out of the repo: .env.local here, a
// Cloudflare Pages variable in production. Without it Listen Together can't
// make a party, so a production build stops instead of shipping that.
function requirePartyServer(mode: string): void {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'VITE_');
  if (!env.VITE_PARTY_SERVER_URL?.trim()) {
    throw new Error('VITE_PARTY_SERVER_URL is not set (app/.env.local, or the Cloudflare Pages environment).');
  }
}

export default defineConfig(({ command, mode }) => {
  if (command === 'build') requirePartyServer(mode);
  // The Electrobun desktop's dev loop (web/desktop/scripts/eb-dev.mjs):
  // serve the view relay from outside the root and define the platform.
  // Inert otherwise — the website and extension builds never set the flag.
  const ebDev = process.env.BITCHORD_EB_DEV === '1';
  const ebDevkit = fileURLToPath(new URL('../desktop/.hutch/devkit', import.meta.url));
  const ebRelayEntry = fileURLToPath(new URL('../desktop/src/view/relay-dev-entry.ts', import.meta.url));
  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(ebDev
        ? [
            {
              name: 'bitchord-electrobun-relay',
              transformIndexHtml: (html: string) =>
                html.replace(
                  '<script type="module" src="/src/main.tsx">',
                  `<script type="module" src="/@fs${ebRelayEntry}"></script>\n    <script type="module" src="/src/main.tsx">`,
                ),
            },
          ]
        : []),
    ],
    define: {
      DEV_EXTENSION_ID: JSON.stringify(devExtensionId()),
      ...(ebDev ? { __BITCHORD_PLATFORM__: JSON.stringify(process.platform) } : {}),
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        ...(ebDev ? { 'electrobun/view': `${ebDevkit}/api/browser/index.ts` } : {}),
      },
    },
    // AutoMix's analysis worker (playback/automix): essentia.js's 2021-era
    // Emscripten glue breaks under dep pre-bundling, and the worker is a module.
    optimizeDeps: { exclude: ['essentia.js'] },
    worker: { format: 'es' },
    server: {
      // The extension's externally_connectable and DNR rules name this origin
      // exactly, so the port must not drift to 5174 when 5173 is busy.
      port: 5173,
      strictPort: true,
    },
  };
});
