import { defineConfig, type Plugin } from 'vite';
import { configDefaults } from 'vitest/config';
import path from 'node:path';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
  version: string;
  dependencies: Record<string, string>;
};

function normalizeBase(input: string | undefined): string {
  const raw = (input && input.trim()) || '/kewas/';
  const withLead = raw.startsWith('/') ? raw : `/${raw}`;
  return withLead.endsWith('/') ? withLead : `${withLead}/`;
}

const kewasBase = normalizeBase(process.env.BASE_PATH);

const isolationHeaders = {
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self), usb=(), interest-cohort=()',
};

function copyOrtFiles(): void {
  const src = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  const dests = [
    path.resolve(__dirname, 'public/ort'),
    path.resolve(__dirname, 'src/generated/ort'),
  ];
  if (!existsSync(src)) return;
  for (const dest of dests) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) {
      if (!/^ort-wasm.*\.(wasm|mjs)$/.test(name)) continue;
      copyFileSync(path.join(src, name), path.join(dest, name));
    }
  }
  const ffmpegSrc = path.resolve(__dirname, 'public/ffmpeg');
  const ffmpegDest = path.resolve(__dirname, 'src/generated/ffmpeg');
  mkdirSync(ffmpegDest, { recursive: true });
  if (existsSync(ffmpegSrc)) {
    for (const name of readdirSync(ffmpegSrc)) {
      if (!/^ffmpeg-core\.(js|wasm)$/.test(name)) continue;
      copyFileSync(path.join(ffmpegSrc, name), path.join(ffmpegDest, name));
    }
  }
}

function copyOrtPlugin(): Plugin {
  return {
    name: 'kewas-copy-ort',
    buildStart() {
      copyOrtFiles();
    },
    configureServer() {
      copyOrtFiles();
    },
  };
}

function stripKewasBase(url: string): string {
  if (kewasBase !== '/' && url.startsWith(kewasBase)) return `/${url.slice(kewasBase.length)}`;
  return url;
}

function publicRuntimeHandler(root: string) {
  const prefixes = ['/ort/', '/ffmpeg/', '/wasm/', '/models/'];
  return (req: { url?: string; method?: string }, res: { setHeader: (k: string, v: string) => void; end: () => void }, next: () => void) => {
    const raw = (req.url || '').split('?')[0];
    const url = stripKewasBase(raw);
    if (!prefixes.some((prefix) => url.startsWith(prefix))) {
      next();
      return;
    }
    const publicDir = path.resolve(root, 'public');
    const file = path.resolve(publicDir, `.${url}`);
    if (!file.startsWith(publicDir) || !existsSync(file)) {
      next();
      return;
    }
    const types: Record<string, string> = {
      '.js': 'text/javascript',
      '.mjs': 'text/javascript',
      '.wasm': 'application/wasm',
      '.json': 'application/json',
      '.onnx': 'application/octet-stream',
      '.txt': 'text/plain',
    };
    const stat = statSync(file);
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    for (const [key, value] of Object.entries(isolationHeaders)) {
      res.setHeader(key, value);
    }
    if ((req.method || 'GET').toUpperCase() === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).pipe(res as unknown as NodeJS.WritableStream);
  };
}

function servePublicRuntimeAsStatic(): Plugin {
  return {
    name: 'kewas-public-runtime-static',
    configureServer(server) {
      const handler = publicRuntimeHandler(server.config.root);
      return () => {
        server.middlewares.stack.unshift({ route: '', handle: handler });
      };
    },
    configurePreviewServer(server) {
      const handler = publicRuntimeHandler(server.config.root);
      return () => {
        server.middlewares.stack.unshift({ route: '', handle: handler });
      };
    },
  };
}

function redirectRootToScope(): Plugin {
  const bounce = (req: { url?: string }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: () => void }, next: () => void) => {
    const url = (req.url || '').split('?')[0];
    if (url === '/' || url === '/index.html') {
      res.statusCode = 302;
      res.setHeader('Location', kewasBase);
      res.end();
      return;
    }
    if (url === kewasBase.slice(0, -1)) {
      res.statusCode = 302;
      res.setHeader('Location', kewasBase);
      res.end();
      return;
    }
    next();
  };
  return {
    name: 'kewas-redirect-scope',
    configureServer(server) {
      server.middlewares.use(bounce);
    },
    configurePreviewServer(server) {
      server.middlewares.use(bounce);
    },
  };
}

function stripThirdPartyUrls(): Plugin {
  return {
    name: 'kewas-strip-third-party-urls',
    transform(code, id) {
      if (!/parakeet\.js|onnxruntime-web/.test(id)) return null;
      const next = code
        .replace(/https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@[^"'`\s]+\/dist\//g, `${kewasBase}ort/`)
        .replace(/https:\/\/cdn\.jsdelivr\.net/g, '')
        .replace(/https:\/\/unpkg\.com/g, '')
        .replace(/https:\/\/huggingface\.co/g, '')
        .replace(/https:\/\/hf\.co/g, '');
      if (next === code) return null;
      return { code: next, map: null };
    },
  };
}

const kewasPlugins = [copyOrtPlugin(), servePublicRuntimeAsStatic(), redirectRootToScope(), stripThirdPartyUrls()];

export default defineConfig({
  base: kewasBase,
  publicDir: 'public',
  plugins: kewasPlugins,
  resolve: {
    alias: {
      'parakeet.js/hub': path.resolve(__dirname, 'src/shims/empty-hub.ts'),
    },
  },
  optimizeDeps: {
    exclude: ['parakeet.js', 'onnxruntime-web'],
  },
  assetsInclude: ['**/*.wasm'],
  server: {
    port: 5174,
    host: '127.0.0.1',
    headers: isolationHeaders,
  },
  preview: {
    port: 4174,
    host: '127.0.0.1',
    headers: isolationHeaders,
  },
  worker: {
    format: 'es',
    plugins: () => kewasPlugins,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, 'index.html'),
        config: path.resolve(__dirname, 'config.html'),
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  define: {
    __KEWAS_VERSION__: JSON.stringify(pkg.version),
    __PARAKEET_VERSION__: JSON.stringify(pkg.dependencies['parakeet.js']),
    __ONNXRUNTIME_VERSION__: JSON.stringify(pkg.dependencies['onnxruntime-web']),
    __KEWAS_EXTENSION__: false,
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts', 'extension/**/*.{test,spec}.ts'],
    exclude: [...configDefaults.exclude],
    setupFiles: ['src/test/setup.ts'],
  },
});
