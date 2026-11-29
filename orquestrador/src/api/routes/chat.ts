import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { loadAgent } from '../../runtime/agent-store';
import { runAgent } from '../../runtime/agent-runtime';
import { HttpError } from '../../lib/errors';
import { chatSchema } from '../../schemas';
import { checkRateLimit, checkTokenBudget, type AppEnv } from '../auth';
import { validate } from '../validate';

export const chatRoutes = new Hono<AppEnv>();

// Entrada única dos canais (Helena, Uppchannel, chat.html, nó HTTP Request do n8n).
chatRoutes.post('/agents/:id/chat', validate('json', chatSchema), async (c) => {
  const tenant = c.get('tenant');
  const agentId = c.req.param('id');
  const body = c.req.valid('json');

  checkRateLimit(tenant);
  await checkTokenBudget(tenant);
  await loadAgent(tenant.id, agentId); // 404 / 409 antes de abrir o stream

  const request = { tenantId: tenant.id, agentId, sessionExternalId: body.session_id, message: body.message, metadata: body.metadata };

  if (!body.stream) {
    const result = await runAgent(request);
    return c.json({
      reply: result.reply, run_id: result.runId, usage: result.usage,
      ...(result.actions.length ? { actions: result.actions } : {}),
      ...(result.status === 'error' ? { status: 'error', error: result.error } : {}),
    });
  }

  return streamSSE(c, async (stream) => {
    try {
      const result = await runAgent({ ...request, onTextDelta: (text) => { void stream.writeSSE({ event: 'delta', data: JSON.stringify({ text }) }); } });
      await stream.writeSSE({
        event: 'done',
        data: JSON.stringify({ reply: result.reply, run_id: result.runId, usage: result.usage, actions: result.actions, status: result.status }),
      });
    } catch (err) {
      const e = err instanceof HttpError ? err : new HttpError(500, 'internal_error', (err as Error).message);
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: e.code, message: e.message, ...e.extra }) });
    }
  });
});
