import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const EXPLAIN_HTML_PATH = path.join(__dirname, '../explain/index.html');
const explainHtml = fs.readFileSync(EXPLAIN_HTML_PATH, 'utf-8');

/**
 * Página estática de resumen del proyecto para presentar al cliente
 * (explain/index.html). No es parte del contrato de la API — se lee una
 * vez al arrancar y se sirve tal cual.
 */
export async function registerExplain(app: FastifyInstance): Promise<void> {
  app.get('/explain', async (_req, reply) => {
    reply.type('text/html; charset=utf-8').send(explainHtml);
  });
}
