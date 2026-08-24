import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';

const API_DIR = path.join(__dirname, '../api');
const OPENAPI_PATH = path.join(API_DIR, 'openapi.yaml');
const LOGO_PATH = path.join(__dirname, '../assets/geest-logo.png');
const logoContent = fs.readFileSync(LOGO_PATH);

/**
 * Consolas interactivas ("try it out" real, no solo documentación) generadas
 * 100% desde api/openapi.yaml — la fuente de verdad del contrato. Swagger UI
 * en /docs (default) y Scalar en /docs/scalar; ambas comparten el mismo spec
 * vía @fastify/swagger en modo static.
 */
export async function registerDocs(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    mode: 'static',
    specification: { path: OPENAPI_PATH, baseDir: API_DIR },
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
    logo: {
      type: 'image/png',
      content: logoContent,
    },
  });

  // @scalar/fastify-api-reference es ESM puro; este proyecto es CommonJS, así
  // que se importa dinámicamente en vez de con `import ... from`.
  const { default: fastifyApiReference } = await import('@scalar/fastify-api-reference');
  await app.register(fastifyApiReference, {
    routePrefix: '/docs/scalar',
  });
}
