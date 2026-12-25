import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Production Content-Security-Policy.
 *
 * The key privacy guarantee lives in `connect-src`, `img-src` and `form-action`:
 * nothing running inside AetherOS (including sandboxed third-party apps) can
 * send data to an arbitrary server. The only external hosts allowed are the
 * model mirrors used when the user explicitly opts in to downloading an
 * on-device AI model in Cortex.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob: mediastream:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co https://raw.githubusercontent.com",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const cspPlugin = (): Plugin => ({
  name: 'aether-csp',
  apply: 'build',
  transformIndexHtml(html) {
    return html.replace(
      '<!--CSP-->',
      `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
    );
  },
});

/** Writes sw.js, listing everything needed to start and use AetherOS without a connection. */
const offlinePlugin = (): Plugin => {
  let root = '', publicDir = '';
  return {
    name: 'aether-offline',
    apply: 'build',
    enforce: 'post',
    configResolved(c) { root = c.root; publicDir = c.publicDir; },
    writeBundle(out, bundle) {
      const dir = resolve(root, out.dir ?? 'dist');
      const size = (f: string) => readFileSync(join(dir, f)).length;
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map')
        // The model runtime is large and optional, and other alphabets' fonts are rarely needed: stored on first use.
        && size(f) < 3_000_000 && !(f.endsWith('.woff2') && !f.includes('latin-wght')));
      const icons = join(publicDir, 'icons');
      files.push('favicon.svg', 'manifest.webmanifest', ...(existsSync(icons) ? readdirSync(icons).map((f) => `icons/${f}`) : []));
      const source = readFileSync(join(root, 'src/sw.js'), 'utf8');
      const hash = createHash('sha256').update(source);
      for (const f of files.sort()) hash.update(f).update(readFileSync(join(dir, f)));
      writeFileSync(join(dir, 'sw.js'), source.replace('__VERSION__', hash.digest('hex').slice(0, 16)).replace('__FILES__', () => JSON.stringify(files)));
    },
  };
};

export default defineConfig({
  plugins: [react(), tailwindcss(), cspPlugin(), offlinePlugin()],
  server: { port: 3000, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
});
