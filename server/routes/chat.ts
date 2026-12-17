import crypto from 'node:crypto';
import { Router } from 'express';
import {
  createThread,
  deleteThread,
  getRepository,
  getThread,
  hybridRetrieveChunks,
  listFilesForRepo,
  listMessagesForThread,
  saveMessage,
  updateThreadInteraction,
  type CitationRef,
} from '../db.ts';
import { embedSingleQuery, streamGroundedAnswer } from '../gemini.ts';

export const chatRouter = Router();

export function extractCitationsFromText(
  text: string,
  validFilePaths: Set<string>,
): CitationRef[] {
  const citations: CitationRef[] = [];
  const seen = new Set<string>();
  const regex = /\[([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?\]/g;

  for (const match of text.matchAll(regex)) {
    const filePath = match[1];
    const startLine = Number.parseInt(match[2], 10);
    const endLine = match[3] ? Number.parseInt(match[3], 10) : startLine;
    if (!validFilePaths.has(filePath)) continue;
    const key = `${filePath}:${startLine}-${endLine}`;
    if (!seen.has(key)) {
      seen.add(key);
      citations.push({ filePath, startLine, endLine });
    }
  }
  return citations;
}

chatRouter.get('/threads/:threadId/messages', (req, res) => {
  const thread = getThread(req.params.threadId);
  if (!thread) {
    res.status(404).json({ error: 'Conversation thread not found.' });
    return;
  }
  res.json({ thread, messages: listMessagesForThread(thread.id) });
});

chatRouter.delete('/threads/:threadId', (req, res) => {
  if (!deleteThread(req.params.threadId)) {
    res.status(404).json({ error: 'Thread not found.' });
    return;
  }
  res.json({ ok: true });
});

chatRouter.post('/chat', async (req, res) => {
  const repoId = typeof req.body?.repoId === 'string' ? req.body.repoId : '';
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  const requestedThreadId = typeof req.body?.threadId === 'string' ? req.body.threadId : '';

  if (!repoId || !question) {
    res.status(400).json({ error: 'repoId and question are required.' });
    return;
  }

  const repo = getRepository(repoId);
  if (!repo) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }

  let thread = requestedThreadId ? getThread(requestedThreadId) : null;
  if (!thread || thread.repoId !== repo.id) {
    const now = new Date().toISOString();
    thread = {
      id: crypto.randomUUID(),
      repoId: repo.id,
      title: question.slice(0, 64),
      lastInteractionId: null,
      createdAt: now,
      updatedAt: now,
    };
    createThread(thread);
  }

  const priorMessages = listMessagesForThread(thread.id);
  saveMessage({
    id: crypto.randomUUID(),
    threadId: thread.id,
    repoId: repo.id,
    role: 'user',
    content: question,
    citations: [],
    retrievedChunks: [],
    createdAt: new Date().toISOString(),
  });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');

  const sendEvent = (eventName: string, payload: unknown) => {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const queryEmbedding = await embedSingleQuery(question);
    const retrievedChunks = hybridRetrieveChunks(repo.id, question, queryEmbedding, 8);
    const repoFiles = new Set(listFilesForRepo(repo.id).map((f) => f.path));

    sendEvent('meta', {
      threadId: thread.id,
      threadTitle: thread.title,
      retrievedChunks,
    });

    const { fullText, interactionId } = await streamGroundedAnswer({
      repo,
      question,
      chunks: retrievedChunks,
      previousInteractionId: thread.lastInteractionId,
      priorHistory: priorMessages.map((m) => ({ role: m.role, content: m.content })),
      onDelta: (text) => sendEvent('delta', { text }),
    });

    const citations = extractCitationsFromText(fullText, repoFiles);
    const assistantMessageId = crypto.randomUUID();

    saveMessage({
      id: assistantMessageId,
      threadId: thread.id,
      repoId: repo.id,
      role: 'assistant',
      content: fullText,
      citations,
      retrievedChunks,
      createdAt: new Date().toISOString(),
    });

    updateThreadInteraction(
      thread.id,
      interactionId,
      priorMessages.length === 0 ? question.slice(0, 64) : undefined,
    );

    sendEvent('done', {
      threadId: thread.id,
      messageId: assistantMessageId,
      citations,
      retrievedChunks,
    });
    res.end();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate answer.';
    sendEvent('error', { error: message });
    res.end();
  }
});
