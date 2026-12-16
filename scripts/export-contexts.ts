/**
 * Freezes what retrieval returns for every eval question, under several retrieval configs, as
 * context sets for ai-eval-framework. That framework then compares models, prompts and these
 * configs offline: no database at eval time, and every variant sees exactly the same sources.
 *
 * Run (from your own terminal, with the database up):
 *   npm run export-contexts                          -> ../ai-eval-framework/contexts/docs-agent
 *   npm run export-contexts '--' --out <dir>         (PowerShell drops a bare --, so quote it.)
 *
 * Output: <out>/<set>/<config>.json for sets original, hard-1, hard-2.
 * Cost: one embedding request per set and config (~$0.001 total) plus reranking for v5 (~$0.04).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { DATABASE_URL, EMBEDDING } from '../src/config.js';
import { argValue, loadQuestions, type EvalQuestion, type Fact } from '../src/lib/questions.js';
import { RETRIEVAL, retrieveMany, type RetrievalConfig } from '../src/rag/retrieve.js';
import type { Hit } from '../src/retrieval/search.js';

const SETS: Record<string, string> = {
  original: 'evals/ai-sdk-evals.json',
  'hard-1': 'evals/questions-v7-hard.json',
  'hard-2': 'evals/questions-v7-hard-2.json',
};

// Retrieved for real. Each config below is derived from one of these by keeping fewer chunks:
// the top 5 of a ranking is the first 5 of its top 8, so it needs no extra embedding or rerank calls.
const BASE: Record<string, { config: RetrievalConfig; description: string }> = {
  v5: { config: RETRIEVAL, description: 'Current pipeline: vector top 30, reranked, best 8' },
  'no-rerank-k8': { config: { ...RETRIEVAL, rerankModel: null }, description: 'v3: vector search, top 8, no reranking' },
  'hybrid-k5': {
    config: { ...RETRIEVAL, topK: 5, textWeight: 1, rerankModel: null },
    description: 'v2: equal-weight hybrid (vector + full-text, RRF), top 5, no reranking',
  },
};

const DERIVED: Record<string, { from: keyof typeof BASE; topK: number; description: string }> = {
  'rerank-k5': { from: 'v5', topK: 5, description: 'Vector top 30, reranked, best 5' },
  'no-rerank-k5': { from: 'no-rerank-k8', topK: 5, description: 'Vector search, top 5, no reranking' },
};

// Same rule as eval-retrieval.ts: a fact's terms must all appear in one chunk; "a|b" = either.
const supports = (content: string, fact: Fact) => fact.every((term) => term.split('|').some((alt) => content.includes(alt)));

const toSources = (hits: Hit[]) => hits.map((h) => ({ id: h.id, title: h.crumb, url: h.url, kind: h.kind, content: h.content }));

function evidenceRate(questions: EvalQuestion[], hits: Hit[][]): string {
  const withEvidence = questions.map((q, i) => ({ q, hits: hits[i]! })).filter(({ q }) => q.answerable && q.evidence?.length);
  const found = withEvidence.filter(({ q, hits }) => hits.some((h) => q.evidence!.some((f) => supports(h.content, f)))).length;
  return `${found}/${withEvidence.length}`;
}

async function main() {
  if (!process.env.OPENROUTER_API_KEY) {
    console.error('OPENROUTER_API_KEY is not set (set it in the environment or in .env).');
    process.exit(1);
  }
  const outRoot = path.resolve(argValue('--out') ?? '../ai-eval-framework/contexts/docs-agent');
  const created = new Date().toISOString();
  const db = new pg.Pool({ connectionString: DATABASE_URL });
  const summary: Record<string, string | number>[] = [];

  try {
    for (const [set, file] of Object.entries(SETS)) {
      const questions = await loadQuestions(file);
      const dir = path.join(outRoot, set);
      await mkdir(dir, { recursive: true });

      const write = async (name: string, description: string, config: RetrievalConfig, hits: Hit[][], extra: Record<string, unknown>) => {
        const body = {
          name,
          dataset: set,
          description,
          config: { ...config, mode: config.textWeight === 0 ? 'vector' : 'hybrid', embedding: EMBEDDING.model, ...extra },
          created,
          items: Object.fromEntries(questions.map((q, i) => [q.id, toSources(hits[i]!)])),
        };
        await writeFile(path.join(dir, `${name}.json`), JSON.stringify(body, null, 2) + '\n');
        summary.push({ set, config: name, chunks: config.topK, 'evidence found': evidenceRate(questions, hits), ...(extra.rerankFallbacks ? { 'rerank fallbacks': (extra.rerankFallbacks as string[]).length } : {}) });
      };

      const baseHits = new Map<string, Hit[][]>();
      for (const [name, { config, description }] of Object.entries(BASE)) {
        const r = await retrieveMany(db, questions.map((q) => q.question), config);
        baseHits.set(name, r.hits);
        // A fallback means that question got the vector order, not the reranked one.
        const rerankFallbacks = config.rerankModel
          ? questions.flatMap((q, i) => (r.rerank[i]?.fallback ? [`${q.id}: ${r.rerank[i]!.fallback}`] : []))
          : undefined;
        if (rerankFallbacks?.length) console.warn(`WARNING ${set}/${name}: rerank fell back to vector order for ${rerankFallbacks.join('; ')}`);
        await write(name, description, config, r.hits, { embeddingTokens: r.embeddingTokens, ...(rerankFallbacks && { rerankFallbacks }) });
      }

      for (const [name, { from, topK, description }] of Object.entries(DERIVED)) {
        const hits = baseHits.get(from)!.map((h) => h.slice(0, topK));
        await write(name, description, { ...BASE[from]!.config, topK }, hits, { derivedFrom: from });
      }
      console.log(`${set}: ${questions.length} questions → ${dir}`);
    }
  } finally {
    await db.end();
  }

  console.log('');
  console.table(summary);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
