import { existsSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyRequest } from 'fastify';

// The service worker and manifest must always be revalidated so updates reach installed apps.
const revalidatedFiles = new Set(['index.html', 'sw.js', 'manifest.webmanifest']);
const reservedPrefixes = ['/api', '/auth', '/health', '/assets'];

function isReserved(path: string): boolean {
  return reservedPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function acceptsHtml(request: FastifyRequest): boolean {
  const accept = request.headers.accept ?? '';
  return accept.includes('text/html') || accept.includes('application/xhtml+xml');
}

/** Serves the built web app with an SPA fallback; skipped silently when it has not been built. */
export async function registerWebApp(app: FastifyInstance, webDist: string): Promise<boolean> {
  const serving = existsSync(join(webDist, 'index.html'));

  if (serving) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      cacheControl: false,
      setHeaders(response, filePath) {
        const name = relative(webDist, filePath);
        const cacheControl = name.startsWith(`assets${sep}`)
          ? 'public, max-age=31536000, immutable'
          : revalidatedFiles.has(basename(filePath)) ? 'no-cache' : 'public, max-age=3600';
        void response.header('cache-control', cacheControl);
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?', 1)[0] ?? '/';
    if (serving && ['GET', 'HEAD'].includes(request.method) && !isReserved(path) && acceptsHtml(request)) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'Not found.' });
  });
  return serving;
}
