import { copyFileSync, createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin, type ResolvedConfig } from 'vite';

const webRoot = fileURLToPath(new URL('.', import.meta.url));
const lumikeyModelsDir = path.join(
  webRoot,
  'node_modules/@lumikey/piano-fingering-model/models',
);
const ortDistDir = path.join(webRoot, 'node_modules/onnxruntime-web/dist');

const MODEL_FILES = [
  'fingering_transformer_left.onnx',
  'fingering_transformer_right.onnx',
] as const;

// `onnxruntime-web/wasm` resolves to `ort.wasm.bundle.min.mjs`, which only
// requests these two runtime assets (excluding ~72 MB of jsep/jspi/asyncify).
const ORT_WASM_FILES = [
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
] as const;

const MIME_BY_EXT: Record<string, string> = {
  '.wasm': 'application/wasm',
  '.mjs': 'text/javascript',
  '.js': 'text/javascript',
  '.onnx': 'application/octet-stream',
};

function createStaticAssetMiddleware(prefix: string, sourceDir: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    const rawUrl = req.url ?? '';
    const pathname = rawUrl.split('?')[0] ?? '';
    if (!pathname.startsWith(prefix)) {
      next();
      return;
    }
    const relName = pathname.slice(prefix.length);
    if (
      relName.length === 0 ||
      relName.includes('..') ||
      relName.includes('/') ||
      relName.includes('\\')
    ) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    const ext = path.extname(relName).toLowerCase();
    if (!(ext in MIME_BY_EXT)) {
      next();
      return;
    }
    const filePath = path.join(sourceDir, relName);
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    const stat = statSync(filePath);
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(filePath).pipe(res as unknown as NodeJS.WritableStream);
  };
}

function fingeringAssetsPlugin(): Plugin {
  let resolvedConfig: ResolvedConfig;

  const installMiddlewares = (middlewares: Connect.Server) => {
    const base = resolvedConfig.base.endsWith('/')
      ? resolvedConfig.base
      : `${resolvedConfig.base}/`;
    middlewares.use(createStaticAssetMiddleware(`${base}models/`, lumikeyModelsDir));
    middlewares.use(createStaticAssetMiddleware(`${base}ort/`, ortDistDir));
  };

  return {
    name: 'yuegan-fingering-assets',
    configResolved(config) {
      resolvedConfig = config;
    },
    configureServer(server) {
      installMiddlewares(server.middlewares);
    },
    configurePreviewServer(server) {
      installMiddlewares(server.middlewares);
    },
    closeBundle() {
      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir);
      const targetModelsDir = path.join(outDir, 'models');
      const targetOrtDir = path.join(outDir, 'ort');
      mkdirSync(targetModelsDir, { recursive: true });
      mkdirSync(targetOrtDir, { recursive: true });

      for (const file of MODEL_FILES) {
        const src = path.join(lumikeyModelsDir, file);
        if (!existsSync(src)) {
          throw new Error(`Missing Lumikey model asset: ${src}`);
        }
        copyFileSync(src, path.join(targetModelsDir, file));
      }

      for (const file of ORT_WASM_FILES) {
        const src = path.join(ortDistDir, file);
        if (!existsSync(src)) {
          throw new Error(`Missing onnxruntime-web WASM asset: ${src}`);
        }
        copyFileSync(src, path.join(targetOrtDir, file));
      }
    },
  };
}

export default defineConfig({
  // GitHub Pages 把项目站放在 https://<用户>.github.io/<仓库名>/ 这个子路径下，
  // 所以产物里的资源引用必须带这个前缀。运行时用到 BASE_URL 的地方
  // （Service Worker 注册、钢琴采样路径）会自动跟着走，不需要第二处改动。
  // 本地 `pnpm dev` / `pnpm preview` 也用这个前缀，保证开发时与线上路径一致。
  base: '/mufeel/',
  plugins: [react(), fingeringAssetsPlugin()],
  optimizeDeps: {
    exclude: ['onnxruntime-web', 'onnxruntime-web/wasm'],
  },
  server: { port: 5173, open: false },
  resolve: {
    alias: {
      // core 是纯 TS 源码，不做构建产物，开发时直接吃源码，热更新最快。
      '@yuegan/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      // 使用外置 WASM 版 (52 KB JS)，避免默认 bundle 把 14 MB WASM 内联成 38 MB JS chunk。
      'onnxruntime-web/wasm': path.join(ortDistDir, 'ort.wasm.min.mjs'),
    },
  },
});
