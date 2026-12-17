import React, { useMemo, useRef, useEffect, useState } from 'react';
import { ArrowUp, FolderGit2, Loader2, PanelRightOpen } from 'lucide-react';
import { MarkdownWithCitations } from './MarkdownWithCitations';
import type {
  CitationRef,
  MessageRecord,
  RepositoryRecord,
  RetrievedChunk,
} from '../types';

interface ChatPanelProps {
  activeRepo: RepositoryRecord | null;
  messages: MessageRecord[];
  validFileSet: Set<string>;
  isStreaming: boolean;
  streamingContent: string;
  streamingChunks: RetrievedChunk[];
  isLoadingSample: boolean;
  isInspectorOpen: boolean;
  onLoadSample: () => void;
  onOpenIngest: () => void;
  onShowInspector: () => void;
  onSendQuestion: (question: string) => void;
  onSelectCitation: (citation: CitationRef) => void;
  onInspectChunks: (chunks: RetrievedChunk[]) => void;
}

function buildStarterQuestions(repo: RepositoryRecord): string[] {
  const questions: string[] = [
    `Explain the overall architecture of ${repo.name} and how the modules fit together.`,
  ];

  if (repo.endpoints.length > 0) {
    questions.push(
      'List the API endpoints, their HTTP methods, and how requests are validated or authenticated.',
    );
  } else {
    questions.push('Where are the main entry points and core workflows implemented?');
  }

  if (repo.dependencies.length > 0) {
    questions.push('Summarize the key dependencies and where each is used across the codebase.');
  } else {
    questions.push('Walk through how data is stored, transformed, and persisted.');
  }

  questions.push('Identify potential edge cases, error handling patterns, and test coverage.');
  return questions;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  activeRepo,
  messages,
  validFileSet,
  isStreaming,
  streamingContent,
  streamingChunks,
  isLoadingSample,
  isInspectorOpen,
  onLoadSample,
  onOpenIngest,
  onShowInspector,
  onSendQuestion,
  onSelectCitation,
  onInspectChunks,
}) => {
  const [questionInput, setQuestionInput] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const starterQuestions = useMemo(
    () => (activeRepo ? buildStarterQuestions(activeRepo) : []),
    [activeRepo],
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = questionInput.trim();
    if (!trimmed || isStreaming) return;
    setQuestionInput('');
    onSendQuestion(trimmed);
  };

  if (!activeRepo) {
    return (
      <div className="flex-1 overflow-y-auto flex items-center justify-center p-8">
        <div className="w-full max-w-2xl space-y-8">
          <div className="space-y-3">
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-slate-100 text-balance">
              Ask architectural questions backed by exact source lines.
            </h1>
            <p className="text-sm sm:text-base text-slate-400 leading-relaxed max-w-xl">
              CodeLens indexes repositories into SQLite using symbol-boundary chunking, hybrid BM25 + vector embeddings, and static route discovery so every answer links straight to the code.
            </p>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div className="p-5 rounded-xl border border-slate-800 bg-[#111827] flex flex-col justify-between gap-4">
              <div className="space-y-1.5">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Try Sample Microservice
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Load <span className="font-mono text-slate-300">pulse-billing-service</span> (FastAPI, SQLite, Stripe webhooks, tests) in one click to test citations and route discovery.
                </p>
              </div>
              <button
                type="button"
                onClick={onLoadSample}
                disabled={isLoadingSample}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 rounded-lg transition-colors cursor-pointer"
              >
                {isLoadingSample && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isLoadingSample ? 'Indexing Sample...' : 'Load Sample Codebase'}
              </button>
            </div>

            <div className="p-5 rounded-xl border border-slate-800 bg-[#111827] flex flex-col justify-between gap-4">
              <div className="space-y-1.5">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Import GitHub or Local Code
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Connect any public GitHub URL or upload a local folder or <span className="font-mono text-slate-300">.zip</span> archive directly from your machine.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenIngest}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-700 hover:border-slate-600 bg-[#161F30] text-slate-100 rounded-lg transition-colors cursor-pointer"
              >
                <FolderGit2 className="w-3.5 h-3.5 text-sky-400" />
                <span>Ingest Repository</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="px-6 py-3 border-b border-slate-800/80 flex items-center justify-between gap-4 bg-[#0B0F17]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100 truncate">
            <span className="truncate">{activeRepo.name}</span>
          </div>
          <div className="text-xs text-slate-400 font-mono tabular-nums truncate mt-0.5">
            {activeRepo.fileCount} files · {activeRepo.totalLines} lines ·{' '}
            {activeRepo.endpoints.length} routes · {activeRepo.dependencies.length} deps
          </div>
        </div>

        {!isInspectorOpen && (
          <button
            type="button"
            onClick={onShowInspector}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100 border border-slate-800 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <PanelRightOpen className="w-3.5 h-3.5" />
            <span>Show Inspector</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {messages.length === 0 && !isStreaming ? (
            <div className="py-8 space-y-6">
              <div className="space-y-2">
                <h2 className="font-display text-xl font-semibold text-slate-100">
                  Explore {activeRepo.name}
                </h2>
                <p className="text-sm text-slate-400 leading-relaxed">{activeRepo.summary}</p>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                {starterQuestions.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onSendQuestion(prompt)}
                    className="p-3.5 text-left rounded-lg border border-slate-800 bg-[#111827] hover:border-slate-700 hover:bg-[#151E2E] text-xs text-slate-300 leading-relaxed transition-colors cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {messages.map((msg) => (
                <div key={msg.id} className="space-y-2">
                  {msg.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] px-4 py-2.5 rounded-xl bg-[#161F30] border border-slate-700/70 text-sm text-slate-100 leading-relaxed">
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 py-1">
                      <MarkdownWithCitations
                        content={msg.content}
                        validFiles={validFileSet}
                        onSelectCitation={onSelectCitation}
                      />

                      {(msg.citations.length > 0 || msg.retrievedChunks.length > 0) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-2 border-t border-slate-800/70 text-[11px] font-mono text-slate-400">
                          {msg.citations.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-slate-500">Sources:</span>
                              {msg.citations.slice(0, 6).map((c, cIdx) => (
                                <button
                                  key={`${c.filePath}-${c.startLine}-${cIdx}`}
                                  type="button"
                                  onClick={() => onSelectCitation(c)}
                                  className="text-sky-400 hover:text-sky-300 underline decoration-sky-500/40 underline-offset-2 cursor-pointer"
                                >
                                  {c.filePath}:{c.startLine}-{c.endLine}
                                </button>
                              ))}
                            </div>
                          )}
                          {msg.retrievedChunks.length > 0 && (
                            <button
                              type="button"
                              onClick={() => onInspectChunks(msg.retrievedChunks)}
                              className="text-slate-400 hover:text-slate-200 underline underline-offset-2 cursor-pointer"
                            >
                              Inspect {msg.retrievedChunks.length} retrieved chunks
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {isStreaming && (
                <div className="space-y-3 py-1">
                  {streamingContent ? (
                    <MarkdownWithCitations
                      content={streamingContent}
                      validFiles={validFileSet}
                      onSelectCitation={onSelectCitation}
                    />
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                      <span>
                        Retrieving relevant code chunks ({streamingChunks.length} matched) and drafting answer...
                      </span>
                    </div>
                  )}
                </div>
              )}
              <div ref={messagesEndRef} />
            </>
          )}
        </div>
      </div>

      <div className="p-4 border-t border-slate-800/80 bg-[#0B0F17]">
        <form
          onSubmit={handleSubmit}
          className="max-w-3xl mx-auto flex items-end gap-2.5 bg-[#111827] border border-slate-800 focus-within:border-sky-500/70 rounded-xl px-3.5 py-2.5 transition-colors"
        >
          <textarea
            rows={1}
            value={questionInput}
            onChange={(e) => setQuestionInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder={`Ask about ${activeRepo.name} — endpoints, symbols, architecture, or dependencies...`}
            disabled={isStreaming}
            className="flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 resize-none focus:outline-none max-h-36 py-1"
          />
          <button
            type="submit"
            disabled={isStreaming || !questionInput.trim()}
            aria-label="Send question"
            className="p-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 transition-colors shrink-0 cursor-pointer"
          >
            {isStreaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUp className="w-4 h-4" />}
          </button>
        </form>
      </div>
    </>
  );
};
