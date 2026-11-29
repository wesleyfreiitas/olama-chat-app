// Roda um conjunto fixo de perguntas contra um agente e grava as respostas para comparar lado a lado
// com a versão do n8n (critério de aceite da Fase 1) e medir a latência (p50/p95).
//
// Uso:
//   ORQ_URL=http://localhost:3100 ORQ_API_KEY=orq_… npm run eval -- <agent_id> perguntas.json [saida.csv]
//
// perguntas.json: ["Quanto custa o Upphone?", …]  ou  [{ "question": "…", "expected": "resposta de referência (n8n)" }, …]
// A saída CSV tem uma coluna "avaliação" em branco para você preencher (melhor / igual / pior).
import { readFileSync, writeFileSync } from 'node:fs';

const [agentId, questionsFile, outFile = 'eval-resultado.csv'] = process.argv.slice(2);
const base = (process.env.ORQ_URL ?? 'http://localhost:3100').replace(/\/$/, '');
const key = process.env.ORQ_API_KEY;
if (!agentId || !questionsFile || !key) {
  console.error('uso: ORQ_URL=… ORQ_API_KEY=orq_… npm run eval -- <agent_id> perguntas.json [saida.csv]');
  process.exit(1);
}

interface Item { question: string; expected?: string }
const raw = JSON.parse(readFileSync(questionsFile, 'utf8')) as Array<string | Item>;
const items: Item[] = raw.map((r) => (typeof r === 'string' ? { question: r } : r));

const csv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ⏎ ')}"`;
const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;

const runId = Date.now().toString(36);
const rows: string[] = [['#', 'pergunta', 'resposta_orquestrador', 'resposta_referencia', 'ms', 'tokens_in', 'tokens_out', 'tools', 'status', 'run_id', 'avaliação'].join(',')];
const latencies: number[] = [];
let failures = 0;

for (const [i, item] of items.entries()) {
  const started = performance.now();
  // Sessão nova por pergunta: uma não contamina a memória da outra.
  const res = await fetch(`${base}/v1/agents/${agentId}/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: `eval-${runId}-${i}`, message: item.question, metadata: { channel: 'eval' } }),
  });
  const ms = Math.round(performance.now() - started);
  const body: any = await res.json().catch(() => ({}));
  const ok = res.ok && !body.status;
  if (!ok) failures += 1;
  latencies.push(ms);

  let tools = '';
  if (body.run_id ?? body.error?.run_id) {
    const run: any = await (await fetch(`${base}/v1/runs/${body.run_id ?? body.error.run_id}`, { headers: { authorization: `Bearer ${key}` } })).json();
    tools = (run.steps ?? []).filter((s: any) => s.kind === 'tool').map((s: any) => s.name).join(' + ');
  }
  console.log(`${String(i + 1).padStart(2)}/${items.length}  ${ms} ms  ${ok ? 'ok ' : 'ERRO'}  ${item.question.slice(0, 60)}`);
  rows.push([i + 1, item.question, body.reply ?? body.error?.message, item.expected, ms, body.usage?.tokens_in, body.usage?.tokens_out, tools, ok ? 'ok' : 'erro', body.run_id ?? body.error?.run_id, ''].map(csv).join(','));
}

writeFileSync(outFile, `﻿${rows.join('\n')}\n`);
const sorted = [...latencies].sort((a, b) => a - b);
console.log(`\n${items.length} perguntas, ${failures} com erro. Latência: p50 ${percentile(sorted, 50)} ms · p95 ${percentile(sorted, 95)} ms · máx ${sorted.at(-1)} ms`);
console.log(`Respostas gravadas em ${outFile} (abra no Excel/Planilhas e preencha a coluna "avaliação").`);
