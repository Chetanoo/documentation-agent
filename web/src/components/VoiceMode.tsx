import { useEffect, useRef, useState } from 'react';
import { ConversationProvider, useConversation } from '@elevenlabs/react';

type Source = { url: string; title: string };
type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'agent'; text: string }
  | { kind: 'search'; query: string; sources: Source[]; retrievalMs: number };

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as T & { message?: string; error?: string };
  if (!res.ok) throw new Error(data.message ?? data.error ?? `HTTP ${res.status}`);
  return data;
}

// Several chunks can come from one page section: list each link once.
const uniqueByUrl = (sources: Source[]) => [...new Map(sources.map((s) => [s.url, s])).values()];

function Conversation() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const add = (entry: Entry) => setEntries((prev) => [...prev, entry]);

  const { startSession, endSession, status, isSpeaking, isMuted, setMuted } = useConversation({
    onMessage: ({ message, role }) => add({ kind: role === 'user' ? 'user' : 'agent', text: message }),
    onError: (message) => setError(message),
    // Without this, a call the server ends just stops, with nothing on screen to explain it.
    onDisconnect: (details) => {
      if (details.reason === 'user') return;
      console.warn('Voice session ended', details);
      const why = details.closeReason || (details.reason === 'error' ? details.message : 'no reason given');
      setError(`The call ended: ${why}${details.closeCode ? ` (code ${details.closeCode})` : ''}`);
    },
    clientTools: {
      // Called by the agent. The returned text is what it answers from.
      search_docs: async ({ query }: { query: string }) => {
        const r = await postJson<{ context: string; sources: Source[]; retrievalMs: number }>('/api/voice/search', {
          query,
        });
        add({ kind: 'search', query, sources: uniqueByUrl(r.sources), retrievalMs: r.retrievalMs });
        return r.context || 'No results.';
      },
    },
  });

  const live = status === 'connected';
  const connecting = starting || status === 'connecting';

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [entries.length]);

  const start = async () => {
    setError(null);
    setEntries([]);
    setStarting(true);
    try {
      const { signedUrl } = await postJson<{ signedUrl: string }>('/api/voice/session');
      startSession({ signedUrl });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const state = connecting
    ? 'Connecting…'
    : !live
      ? 'Not connected'
      : isSpeaking
        ? 'Speaking'
        : isMuted
          ? 'Muted'
          : 'Listening';

  return (
    <section className="py-8 sm:py-10">
      <div className="flex flex-wrap items-center gap-3">
        {live ? (
          <>
            <button
              type="button"
              onClick={() => endSession()}
              className="h-11 rounded-md bg-ink px-5 text-sm font-medium text-paper"
            >
              End
            </button>
            <button
              type="button"
              aria-pressed={isMuted}
              onClick={() => setMuted(!isMuted)}
              className="h-11 rounded-md border border-ink/30 px-4 text-sm font-medium hover:border-ink"
            >
              {isMuted ? 'Unmute' : 'Mute'}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={connecting}
            onClick={() => void start()}
            className="h-11 rounded-md bg-ink px-5 text-sm font-medium text-paper disabled:opacity-35"
          >
            Start talking
          </button>
        )}
        <p aria-live="polite" className="text-sm text-muted">
          {state}
        </p>
      </div>

      <p className="mt-4 max-w-[34rem] text-sm leading-relaxed text-muted">
        Uses your microphone; audio is processed by ElevenLabs. Sessions end after 3 minutes.
      </p>

      {error && (
        <p role="alert" className="mt-6 max-w-[66ch] border-l-3 border-pen pl-4">
          {error}
        </p>
      )}

      <div className="mt-8 max-w-[66ch] space-y-5">
        {entries.map((e, i) =>
          e.kind === 'user' ? (
            <h2 key={i} className="text-[1.3125rem] leading-snug font-semibold tracking-[-0.01em]">
              {e.text}
            </h2>
          ) : e.kind === 'agent' ? (
            <p key={i} className="font-serif text-[1.125rem] leading-[1.7]">
              {e.text}
            </p>
          ) : (
            <div key={i} className="border-l border-rule pl-4 text-sm">
              <p className="text-muted">
                Searched “{e.query}” in {(e.retrievalMs / 1000).toFixed(1)} s
              </p>
              <ul className="mt-2 space-y-1">
                {e.sources.map((s) => (
                  <li key={s.url}>
                    <a href={s.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {s.title
                        .replace(/`/g, '')
                        .replace(/\s*\(\d+\/\d+\)/g, '')
                        .replace(/ > /g, ' › ')}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ),
        )}
        <div ref={endRef} className="scroll-mb-8" />
      </div>
    </section>
  );
}

// Default export so App can load it (and the ElevenLabs SDK) only when voice mode is opened.
export default function VoiceMode() {
  return (
    <ConversationProvider>
      <Conversation />
    </ConversationProvider>
  );
}
