import type { CitationRef, RetrievedChunk } from '../types';

export interface ChatStreamCallbacks {
  onMeta?: (payload: {
    threadId?: string;
    threadTitle?: string;
    retrievedChunks?: RetrievedChunk[];
  }) => void;
  onDelta?: (text: string) => void;
  onDone?: (payload: {
    threadId?: string;
    messageId?: string;
    citations?: CitationRef[];
    retrievedChunks?: RetrievedChunk[];
  }) => void;
}

export async function streamChatResponse(
  params: {
    repoId: string;
    threadId: string | null;
    question: string;
  },
  callbacks: ChatStreamCallbacks,
): Promise<void> {
  const resp = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });

  if (!resp.ok || !resp.body) {
    const errBody = await resp.json().catch(() => ({ error: 'Request failed' }));
    throw new Error((errBody as { error?: string }).error || 'Failed to stream response.');
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      const lines = frame.split('\n');
      let eventType = 'message';
      let dataStr = '';

      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataStr += line.slice(5).trim();
        }
      }

      if (!dataStr) continue;

      const parsed = JSON.parse(dataStr) as {
        threadId?: string;
        threadTitle?: string;
        retrievedChunks?: RetrievedChunk[];
        text?: string;
        messageId?: string;
        citations?: CitationRef[];
        error?: string;
      };

      if (eventType === 'meta') {
        callbacks.onMeta?.(parsed);
      } else if (eventType === 'delta' && parsed.text) {
        callbacks.onDelta?.(parsed.text);
      } else if (eventType === 'done') {
        callbacks.onDone?.(parsed);
      } else if (eventType === 'error') {
        throw new Error(parsed.error || 'Answer generation failed.');
      }
    }
  }
}
