import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, normalizePath, type Plugin } from 'vite';

const serverDirectory = new URL('./src/server/', import.meta.url);
const serverPath = normalizePath(fileURLToPath(serverDirectory));
const promptPath = normalizePath(fileURLToPath(new URL('NAU_상담AI_시스템프롬프트.md', serverDirectory)));
const instructionsModule = 'virtual:nau-instructions';

process.env.X_LOCAL_EXPLORER ??= 'false';
process.env.X_LOCAL_OBSERVABILITY ??= 'false';
process.env.WRANGLER_WRITE_LOGS ??= 'false';
process.env.WRANGLER_SEND_METRICS ??= 'false';

function serverSources(): Plugin {
  return {
    name: 'nau-server-sources',
    enforce: 'pre',
    configureServer(server) {
      let restart: ReturnType<typeof setTimeout> | undefined;
      server.watcher.add(serverPath);
      server.watcher.on('all', (event, path) => {
        if (!['add', 'unlink'].includes(event) || normalizePath(path).normalize() !== promptPath.normalize()) return;
        clearTimeout(restart);
        restart = setTimeout(() => {
          void server.restart().catch(() => server.config.logger.error('[NA:U] Prompt reload failed'));
        }, 150);
      });
    },
    resolveId(source) {
      if (source !== instructionsModule) return;
      if (this.environment.name !== 'server') this.error('NA:U instructions are server-only');
      return `\0${instructionsModule}`;
    },
    async load(id) {
      if (id === `\0${instructionsModule}` && this.environment.name === 'server') {
        this.addWatchFile(promptPath);
        const file = await readFile(promptPath).catch(() => null);
        const text = file?.toString('utf8');
        const version = text?.match(/^Version: ([\w.-]{1,40})\r?$/m)?.[1];
        if (!file || !version || !text?.replace(/^Version: [^\n]*$/m, '').trim()) {
          const message = '[NA:U] Active prompt unavailable: expected content and a Version header';
          if (this.environment.mode !== 'dev') this.error(message);
          this.warn(message);
          return 'export default null;';
        }
        const hash = createHash('sha256').update(file).digest('hex');
        console.info(`[NA:U] Active prompt version=${version} sha256=${hash}`);
        return `export default ${JSON.stringify(text)};`;
      }
      if (!id.startsWith(serverPath)) return;
      if (this.environment.name !== 'server') {
        if (this.environment.mode !== 'dev') this.error('NA:U server source is not a client module');
        return;
      }
      if (this.environment.mode === 'dev' && id.endsWith('.ts')) return readFile(id, 'utf8');
    },
  };
}

function excludeLocalSecrets(): Plugin {
  return {
    name: 'nau-exclude-local-secrets',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        delete bundle['.dev.vars'];
      },
    },
  };
}

export default defineConfig({
  plugins: [serverSources(), react(), cloudflare({ inspectorPort: false, viteEnvironment: { name: 'server' } }), excludeLocalSecrets()],
  server: {
    cors: false,
    fs: {
      allow: [import.meta.dirname],
      deny: ['.env', '.env.*', '.dev.vars', '.dev.vars.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/.wrangler/**', '**/dist/server/**', '**/src/server/**', '**/outputs/**'],
    },
  },
});
