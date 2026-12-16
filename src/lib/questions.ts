import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Eval question files (evals/*.json): { meta, questions }. Shared by the eval and debug scripts.
export const DEFAULT_QUESTIONS = 'evals/ai-sdk-evals.json';

// A fact is a list of terms that must all appear in one chunk; "a|b" means either.
export type Fact = string[];

export type EvalQuestion = {
  id: string;
  category?: string;
  answerable: boolean;
  question: string;
  expected_answer: string[];
  must_include: string[];
  stale_signals: string[];
  evidence?: Fact[];
  // The answer isn't in the docs snapshot (only in the live docs): excluded from scores until a refresh.
  snapshot_gap?: string;
};

export async function loadQuestions(file: string = DEFAULT_QUESTIONS): Promise<EvalQuestion[]> {
  const raw = JSON.parse(await readFile(path.resolve(file), 'utf8')) as { questions?: EvalQuestion[] };
  if (!Array.isArray(raw.questions)) throw new Error(`${file} has no "questions" array`);
  return raw.questions;
}

// Value of a "--name value" argument; undefined if the flag is absent. A missing value, or one that is
// itself a flag ("--questions --dry"), is an error instead of being read as a path.
export function argValue(name: string, argv: string[] = process.argv): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1) return undefined;
  const value = argv[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
  return value;
}
