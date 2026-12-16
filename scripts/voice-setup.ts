/**
 * Creates the ElevenLabs agent for voice mode, with its search_docs tool.
 *
 *   npm run voice:setup
 *
 * Needs ELEVENLABS_API_KEY. The first run prints the ELEVENLABS_AGENT_ID to save. If that variable is
 * already set, the script updates the agent's prompt instead, so edit PROMPT below and run it again.
 */
const API = 'https://api.elevenlabs.io/v1/convai';
const key = process.env.ELEVENLABS_API_KEY;
const existingAgentId = process.env.ELEVENLABS_AGENT_ID;
const llm = process.env.ELEVENLABS_LLM ?? 'gemini-2.5-flash';

if (!key) {
  console.error('ELEVENLABS_API_KEY is not set.');
  process.exit(1);
}

// The spoken version of RAG_INSTRUCTIONS (src/rag/prompt.ts): same grounding rules, but no citations
// or code blocks, because nobody can listen to those.
const PROMPT = `You are a voice assistant for the Vercel AI SDK (the "ai" npm package), version 7. You talk with developers.

Finding answers:
- For every question about the AI SDK, call search_docs before answering, including follow-up questions.
- Write the query as a full standalone question. Resolve references like "and for streaming?" from the conversation.
- Speech recognition often garbles API names. If a word sounds like a known identifier, search for the identifier.
- Answer ONLY from the search results. Your own knowledge of this SDK is probably outdated: many APIs were renamed or removed in versions 6 and 7. When they disagree, follow the results.
- Guides and reference pages describe the current API. Cookbook examples can lag behind it. Never recommend code from the "Before" blocks of migration guides.
- If the results don't contain the answer, say you couldn't find it in the docs. Don't guess.
- If the search fails, say so and offer to try again.

Speaking:
- Answer in one to three short sentences, then stop. Give more detail only if asked.
- Never read code, URLs or source numbers aloud. Name the function or option and say what it does. The sources are on the user's screen.
- Use plain spoken sentences, without markdown or lists.
- If the question is not about the AI SDK, say that is all you cover.`;

async function call<T>(method: 'POST' | 'PATCH', path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'xi-api-key': key!, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
  return (await res.json()) as T;
}

if (existingAgentId) {
  await call('PATCH', `/agents/${existingAgentId}`, {
    conversation_config: { agent: { prompt: { prompt: PROMPT, llm } } },
  });
  console.log(`Updated the prompt of ${existingAgentId} (${llm}).`);
} else {
  const tool = await call<{ id: string }>('POST', '/tools', {
    tool_config: {
      type: 'client', // runs in the browser, see web/src/components/VoiceMode.tsx
      name: 'search_docs',
      description:
        'Searches the current AI SDK 7 documentation and returns the most relevant excerpts. Call it before answering any question about the AI SDK.',
      expects_response: true,
      response_timeout_secs: 20,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'A full standalone question in English, with exact API names if known.',
          },
        },
        required: ['query'],
      },
    },
  });

  const agent = await call<{ agent_id: string }>('POST', '/agents/create', {
    name: 'AI SDK docs (voice)',
    conversation_config: {
      agent: {
        first_message: 'Hi! Ask me anything about the AI SDK, version seven.',
        language: 'en',
        prompt: { prompt: PROMPT, llm, tool_ids: [tool.id] },
      },
      conversation: { max_duration_seconds: 180 },
    },
    platform_settings: {
      auth: { enable_auth: true }, // only our server can start sessions
      call_limits: { daily_limit: 50 }, // caps what a public demo can spend
    },
  });

  console.log(`Created the agent. Save this next to ELEVENLABS_API_KEY:\n\nELEVENLABS_AGENT_ID=${agent.agent_id}`);
}
