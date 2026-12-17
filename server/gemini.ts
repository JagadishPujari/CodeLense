import { GoogleGenAI } from '@google/genai';
import type { RepositoryRecord, RetrievedChunk } from './db.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not set in the server environment. Configure it in .env before running Q&A.',
    );
  }
  return new GoogleGenAI({ apiKey });
}

function normalizeVector(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  return vec.map((v) => v / norm);
}

export async function embedTexts(
  texts: string[],
): Promise<{ embeddings: Array<number[] | null>; warning?: string }> {
  if (texts.length === 0) return { embeddings: [] };
  if (!process.env.GEMINI_API_KEY) {
    return {
      embeddings: texts.map(() => null),
      warning: 'GEMINI_API_KEY is missing; indexed with lexical search only.',
    };
  }

  const ai = getAiClient();
  const results: Array<number[] | null> = new Array(texts.length).fill(null);
  const BATCH_SIZE = 20;

  try {
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => t.slice(0, 4000));
      const response = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: batch,
      });

      const returned = response.embeddings ?? [];
      for (let j = 0; j < batch.length; j++) {
        const values = returned[j]?.values;
        if (Array.isArray(values) && values.length > 0) {
          results[i + j] = normalizeVector(values);
        }
      }
    }
    return { embeddings: results };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      embeddings: results,
      warning: `Vector embedding skipped (${message}); falling back to lexical search.`,
    };
  }
}

export async function embedSingleQuery(query: string): Promise<number[] | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  try {
    const ai = getAiClient();
    const response = await ai.models.embedContent({
      model: 'gemini-embedding-2',
      contents: query.slice(0, 2000),
    });
    const values = response.embeddings?.[0]?.values;
    if (Array.isArray(values) && values.length > 0) {
      return normalizeVector(values);
    }
    return null;
  } catch {
    return null;
  }
}

function buildSystemInstruction(repo: RepositoryRecord): string {
  const endpointSummary =
    repo.endpoints.length > 0
      ? repo.endpoints
          .slice(0, 25)
          .map((e) => `- ${e.method} ${e.path} (${e.filePath}:${e.line}, ${e.handler})`)
          .join('\n')
      : 'None statically detected.';

  const depSummary =
    repo.dependencies.length > 0
      ? repo.dependencies
          .slice(0, 30)
          .map((d) => `${d.name}@${d.version} (${d.ecosystem})`)
          .join(', ')
      : 'None detected.';

  return `You are CodeLens, a senior Staff/Principal software architect helping engineers understand the "${repo.name}" codebase.

GROUNDING RULES (STRICT):
1. Base every claim strictly on the retrieved source chunks and repository metadata provided in the prompt.
2. Cite exact files and line numbers inline using bracket notation: [path/to/file.ext:startLine-endLine] (for example: [app/webhooks.py:10-25] or [server.ts:42-68]).
3. Never invent file paths, symbols, endpoints, or behavior that are not visible in the retrieved context.
4. If the retrieved context does not contain enough evidence to answer part of a question, clearly state what is missing and suggest which file or directory might hold it.
5. Structure technical explanations cleanly using concise headings, bullet points, and short fenced code snippets when helpful.

REPOSITORY SNAPSHOT:
- Name: ${repo.name}
- Source: ${repo.sourceType} (${repo.sourceRef})
- Files indexed: ${repo.fileCount} · Chunks: ${repo.chunkCount} · Total lines: ${repo.totalLines}
- Languages: ${Object.entries(repo.languages)
    .map(([k, v]) => `${k} (${v})`)
    .join(', ')}

DETECTED API ENDPOINTS:
${endpointSummary}

DETECTED DEPENDENCIES:
${depSummary}`;
}

function formatContextBlock(chunks: RetrievedChunk[]): string {
  if (chunks.length === 0) {
    return 'No code chunks were retrieved for this query.';
  }
  return chunks
    .map((chunk, idx) => {
      const sym = chunk.symbolName ? ` · symbol: ${chunk.symbolName}` : '';
      return `### Context ${idx + 1}: ${chunk.filePath}:${chunk.startLine}-${chunk.endLine} (${chunk.language}${sym})
\`\`\`${chunk.language.toLowerCase()}
${chunk.content}
\`\`\``;
    })
    .join('\n\n');
}

export async function streamGroundedAnswer(params: {
  repo: RepositoryRecord;
  question: string;
  chunks: RetrievedChunk[];
  previousInteractionId: string | null;
  priorHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  onDelta: (text: string) => void;
}): Promise<{ fullText: string; interactionId: string | null }> {
  const ai = getAiClient();
  const systemInstruction = buildSystemInstruction(params.repo);
  const contextBlock = formatContextBlock(params.chunks);

  const userTurnPrompt = `RETRIEVED CODE CONTEXT:
${contextBlock}

USER QUESTION:
${params.question}`;

  const runStream = async (usePreviousId: string | null) => {
    const input =
      usePreviousId || params.priorHistory.length === 0
        ? userTurnPrompt
        : [
            ...params.priorHistory.slice(-6).map((m) => ({
              type: (m.role === 'user' ? 'user_input' : 'model_output') as
                | 'user_input'
                | 'model_output',
              content: [{ type: 'text' as const, text: m.content.slice(0, 2000) }],
            })),
            {
              type: 'user_input' as const,
              content: [{ type: 'text' as const, text: userTurnPrompt }],
            },
          ];

    const stream = await ai.interactions.create({
      model: 'gemini-4-hydrogen',
      input,
      system_instruction: systemInstruction,
      ...(usePreviousId ? { previous_interaction_id: usePreviousId } : { store: true }),
      stream: true,
    });

    let fullText = '';
    let interactionId: string | null = null;

    for await (const event of stream) {
      if (
        event.event_type === 'interaction.created' ||
        event.event_type === 'interaction.completed'
      ) {
        if (event.interaction?.id) {
          interactionId = event.interaction.id;
        }
      } else if (
        event.event_type === 'step.delta' &&
        event.delta?.type === 'text' &&
        event.delta.text
      ) {
        fullText += event.delta.text;
        params.onDelta(event.delta.text);
      }
    }

    return { fullText, interactionId };
  };

  try {
    return await runStream(params.previousInteractionId);
  } catch (err) {
    // If stateful previous_interaction_id expired (e.g., 1-day free-tier TTL), retry with stateless replay
    if (params.previousInteractionId) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('404') || msg.includes('400') || msg.toLowerCase().includes('interaction')) {
        return await runStream(null);
      }
    }
    throw err;
  }
}
