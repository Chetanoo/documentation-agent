import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Hit } from '../retrieval/search.js';
import { formatSources } from '../rag/prompt.js';

// Voice mode. An ElevenLabs agent does speech-to-text, turn-taking, the spoken answer and
// text-to-speech. It knows nothing about the docs: it calls its search_docs client tool, which the
// browser runs against /api/voice/search, i.e. the same retrieval the chat uses.
//
// The browser connects to ElevenLabs directly with a short-lived signed URL, so the API key stays here.

export type VoiceConfig = { apiKey: string; agentId: string };

export type VoiceDeps = {
  retrieve: (question: string) => Promise<Hit[]>;
  voice?: VoiceConfig | undefined; // undefined = voice mode off, the web app hides the button
};

const SIGNED_URL_ENDPOINT = 'https://api.elevenlabs.io/v1/convai/conversation/get-signed-url';

const SearchBody = z.object({ query: z.string().trim().min(1).max(500) });

export function voiceRoutes({ retrieve, voice }: VoiceDeps) {
  return async function (app: FastifyInstance) {
    app.get('/api/voice', async () => ({ enabled: voice !== undefined }));
    if (!voice) return;

    // Each session spends ElevenLabs credits, so this limit is tighter than the search one.
    const sessionLimit = {
      max: 3,
      timeWindow: '1 minute',
      errorResponseBuilder: (_request: unknown, context: { after: string }) => ({
        statusCode: 429,
        error: 'Too Many Requests',
        message: `Too many voice sessions started. Try again in ${context.after}.`,
      }),
    };

    app.post('/api/voice/session', { config: { rateLimit: sessionLimit } }, async (request, reply) => {
      try {
        const res = await fetch(`${SIGNED_URL_ENDPOINT}?agent_id=${encodeURIComponent(voice.agentId)}`, {
          headers: { 'xi-api-key': voice.apiKey },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) throw new Error(`ElevenLabs HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const { signed_url: signedUrl } = z.object({ signed_url: z.string() }).parse(await res.json());
        return { signedUrl };
      } catch (err) {
        request.log.error({ err }, 'voice session failed');
        return reply.code(502).send({ error: 'Voice is unavailable right now.' });
      }
    });

    app.post(
      '/api/voice/search',
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request, reply) => {
        const parsed = SearchBody.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid request body' });

        const started = Date.now();
        try {
          const hits = await retrieve(parsed.data.query);
          const retrievalMs = Date.now() - started;
          request.log.info({ query: parsed.data.query, sources: hits.length, retrievalMs }, 'voice search');
          return {
            context: formatSources(hits), // for the agent: same <source> format as the chat prompt
            sources: hits.map((h) => ({ url: h.url, title: h.crumb })), // for the screen
            retrievalMs,
          };
        } catch (err) {
          request.log.error({ err }, 'voice search failed');
          return reply.code(500).send({ error: 'Docs search failed.' });
        }
      },
    );
  };
}
