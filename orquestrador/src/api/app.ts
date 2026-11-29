import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { rootDir } from '../config';
import { pool } from '../db/client';
import { HttpError } from '../lib/errors';
import { accountRoutes } from './routes/account';
import { agentRoutes } from './routes/agents';
import { chatRoutes } from './routes/chat';
import { knowledgeRoutes } from './routes/knowledge';
import { runRoutes } from './routes/runs';
import { toolRoutes } from './routes/tools';
import { authenticate, type AppEnv } from './auth';

export function createApp() {
  const app = new Hono();
  // Log de acesso só com método, rota, status e tempo — nunca o corpo das mensagens.
  if (process.env.NODE_ENV !== 'test') app.use('*', logger());

  app.get('/health', async (c) => {
    await pool.query('select 1');
    return c.json({ ok: true });
  });

  const v1 = new Hono<AppEnv>();
  v1.use('*', authenticate);
  v1.route('/', chatRoutes);
  v1.route('/', agentRoutes);
  v1.route('/', toolRoutes);
  v1.route('/', knowledgeRoutes);
  v1.route('/', runRoutes);
  v1.route('/', accountRoutes);
  app.route('/v1', v1);

  // Admin web (build do Vite em admin/dist), servido em /admin.
  const distDir = join(rootDir, 'admin', 'dist');
  if (existsSync(join(distDir, 'index.html'))) {
    const root = relative(process.cwd(), distDir) || '.';
    app.get('/admin', (c) => c.redirect('/admin/'));
    app.use('/admin/*', serveStatic({ root, rewriteRequestPath: (p) => p.replace(/^\/admin/, '') }));
    app.get('/admin/*', serveStatic({ root, path: 'index.html' }));
  }

  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Rota não encontrada' } }, 404));

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json({ error: { code: err.code, message: err.message, ...err.extra } }, err.status as 400);
    }
    if (err instanceof SyntaxError) return c.json({ error: { code: 'bad_request', message: 'JSON inválido' } }, 400);
    console.error('[api] erro não tratado:', err);
    return c.json({ error: { code: 'internal_error', message: 'Erro interno' } }, 500);
  });

  return app;
}
