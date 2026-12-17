import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPanel } from './components/ChatPanel';
import { IngestModal } from './components/IngestModal';
import { InspectorPane } from './components/InspectorPane';
import { Sidebar } from './components/Sidebar';
import { streamChatResponse } from './lib/sse';
import type {
  CitationRef,
  FileRecord,
  InspectorTab,
  MessageRecord,
  RepositoryRecord,
  RetrievedChunk,
  ThreadRecord,
} from './types';

export default function App() {
  const [repositories, setRepositories] = useState<RepositoryRecord[]>([]);
  const [activeRepoId, setActiveRepoId] = useState<string | null>(null);
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);

  const [isLoadingRepos, setIsLoadingRepos] = useState(true);
  const [isLoadingSample, setIsLoadingSample] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingChunks, setStreamingChunks] = useState<RetrievedChunk[]>([]);

  const [isIngestOpen, setIsIngestOpen] = useState(false);
  const [isInspectorOpen, setIsInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('source');
  const [selectedFile, setSelectedFile] = useState<FileRecord | null>(null);
  const [highlightRange, setHighlightRange] = useState<{ start: number; end: number } | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [inspectedChunks, setInspectedChunks] = useState<RetrievedChunk[]>([]);

  const [bannerNotice, setBannerNotice] = useState<{
    type: 'warning' | 'error';
    text: string;
  } | null>(null);

  const activeRepo = useMemo(
    () => repositories.find((r) => r.id === activeRepoId) ?? null,
    [repositories, activeRepoId],
  );

  const validFileSet = useMemo(() => new Set(files.map((f) => f.path)), [files]);

  const openFileAtLine = useCallback(
    async (filePath: string, startLine = 1, endLine?: number) => {
      if (!activeRepoId) return;
      setIsInspectorOpen(true);
      setInspectorTab('source');
      setHighlightRange({ start: startLine, end: endLine ?? startLine });

      if (selectedFile && selectedFile.repoId === activeRepoId && selectedFile.path === filePath) {
        return;
      }

      setIsLoadingFile(true);
      try {
        const resp = await fetch(
          `/api/repositories/${encodeURIComponent(activeRepoId)}/file?path=${encodeURIComponent(filePath)}`,
        );
        const data = (await resp.json()) as { file?: FileRecord; error?: string };
        if (!resp.ok || !data.file) {
          throw new Error(data.error || 'Unable to load source file.');
        }
        setSelectedFile(data.file);
      } catch (err) {
        setBannerNotice({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to load file.',
        });
      } finally {
        setIsLoadingFile(false);
      }
    },
    [activeRepoId, selectedFile],
  );

  const loadRepositoryDetails = useCallback(async (repoId: string) => {
    try {
      const resp = await fetch(`/api/repositories/${encodeURIComponent(repoId)}`);
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        repository: RepositoryRecord;
        files: FileRecord[];
        threads: ThreadRecord[];
      };
      setFiles(data.files);
      setThreads(data.threads);
      setSelectedFile(null);
      setHighlightRange(null);

      if (data.threads.length > 0) {
        setActiveThreadId(data.threads[0].id);
      } else {
        setActiveThreadId(null);
        setMessages([]);
        setInspectedChunks([]);
      }
    } catch {
      // Handled gracefully
    }
  }, []);

  const loadRepositories = useCallback(async () => {
    setIsLoadingRepos(true);
    try {
      const resp = await fetch('/api/repositories');
      const data = (await resp.json()) as { repositories?: RepositoryRecord[] };
      const list = data.repositories ?? [];
      setRepositories(list);
      if (list.length > 0) {
        setActiveRepoId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0].id));
      } else {
        setActiveRepoId(null);
        setFiles([]);
        setThreads([]);
        setMessages([]);
      }
    } catch {
      setBannerNotice({ type: 'error', text: 'Unable to reach CodeLens API server.' });
    } finally {
      setIsLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    void loadRepositories();
  }, [loadRepositories]);

  useEffect(() => {
    if (activeRepoId) {
      void loadRepositoryDetails(activeRepoId);
    }
  }, [activeRepoId, loadRepositoryDetails]);

  useEffect(() => {
    if (!activeThreadId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(`/api/threads/${encodeURIComponent(activeThreadId)}/messages`);
        if (!resp.ok || cancelled) return;
        const data = (await resp.json()) as { messages?: MessageRecord[] };
        if (!cancelled) {
          const loaded = data.messages ?? [];
          setMessages(loaded);
          const lastAssistant = [...loaded].reverse().find((m) => m.role === 'assistant');
          setInspectedChunks(lastAssistant?.retrievedChunks ?? []);
        }
      } catch {
        // Ignore transient fetch failure
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeThreadId]);

  const handleLoadQuickSample = async () => {
    setIsLoadingSample(true);
    setBannerNotice(null);
    try {
      const resp = await fetch('/api/repositories/sample', { method: 'POST' });
      const data = (await resp.json()) as {
        repository?: RepositoryRecord;
        warning?: string;
        error?: string;
      };
      if (!resp.ok || !data.repository) {
        throw new Error(data.error || 'Failed to ingest sample repository.');
      }
      if (data.warning) {
        setBannerNotice({ type: 'warning', text: data.warning });
      }
      setRepositories((prev) => [data.repository!, ...prev]);
      setActiveRepoId(data.repository.id);
    } catch (err) {
      setBannerNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to load sample repository.',
      });
    } finally {
      setIsLoadingSample(false);
    }
  };

  const handleIngestSuccess = (repo: RepositoryRecord, warning?: string) => {
    setRepositories((prev) => [repo, ...prev]);
    setActiveRepoId(repo.id);
    setBannerNotice(warning ? { type: 'warning', text: warning } : null);
  };

  const handleDeleteRepo = async (repoId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const resp = await fetch(`/api/repositories/${encodeURIComponent(repoId)}`, {
        method: 'DELETE',
      });
      if (!resp.ok) return;
      const remaining = repositories.filter((r) => r.id !== repoId);
      setRepositories(remaining);
      if (activeRepoId === repoId) {
        setActiveRepoId(remaining[0]?.id ?? null);
        if (remaining.length === 0) {
          setFiles([]);
          setThreads([]);
          setMessages([]);
          setSelectedFile(null);
          setInspectedChunks([]);
        }
      }
    } catch {
      setBannerNotice({ type: 'error', text: 'Failed to delete repository.' });
    }
  };

  const handleDeleteThread = async (threadId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const resp = await fetch(`/api/threads/${encodeURIComponent(threadId)}`, {
        method: 'DELETE',
      });
      if (!resp.ok) return;
      const remaining = threads.filter((t) => t.id !== threadId);
      setThreads(remaining);
      if (activeThreadId === threadId) {
        setActiveThreadId(remaining[0]?.id ?? null);
        if (remaining.length === 0) {
          setMessages([]);
          setInspectedChunks([]);
        }
      }
    } catch {
      // Ignore
    }
  };

  const handleSendQuestion = async (question: string) => {
    if (!activeRepoId || isStreaming) return;

    setBannerNotice(null);
    setIsStreaming(true);
    setStreamingContent('');
    setStreamingChunks([]);

    setMessages((prev) => [
      ...prev,
      {
        id: `local-user-${Date.now()}`,
        threadId: activeThreadId ?? 'pending',
        repoId: activeRepoId,
        role: 'user',
        content: question,
        citations: [],
        retrievedChunks: [],
        createdAt: new Date().toISOString(),
      },
    ]);

    let resolvedThreadId = activeThreadId;
    let latestChunks: RetrievedChunk[] = [];
    let accumulatedText = '';

    try {
      await streamChatResponse(
        { repoId: activeRepoId, threadId: activeThreadId, question },
        {
          onMeta: (parsed) => {
            if (parsed.threadId) {
              resolvedThreadId = parsed.threadId;
              setActiveThreadId(parsed.threadId);
            }
            if (parsed.retrievedChunks) {
              latestChunks = parsed.retrievedChunks;
              setStreamingChunks(parsed.retrievedChunks);
              setInspectedChunks(parsed.retrievedChunks);
            }
          },
          onDelta: (text) => {
            accumulatedText += text;
            setStreamingContent(accumulatedText);
          },
          onDone: async (parsed) => {
            setMessages((prev) => [
              ...prev,
              {
                id: parsed.messageId ?? `assistant-${Date.now()}`,
                threadId: resolvedThreadId ?? '',
                repoId: activeRepoId,
                role: 'assistant',
                content: accumulatedText,
                citations: parsed.citations ?? [],
                retrievedChunks: parsed.retrievedChunks ?? latestChunks,
                createdAt: new Date().toISOString(),
              },
            ]);
            setStreamingContent('');
            setStreamingChunks([]);

            const threadsResp = await fetch(
              `/api/repositories/${encodeURIComponent(activeRepoId)}/threads`,
            );
            if (threadsResp.ok) {
              const tData = (await threadsResp.json()) as { threads?: ThreadRecord[] };
              setThreads(tData.threads ?? []);
            }
          },
        },
      );
    } catch (err) {
      setBannerNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to generate response.',
      });
      setStreamingContent('');
    } finally {
      setIsStreaming(false);
    }
  };

  const openInspectorSection = (tab: InspectorTab) => {
    setIsInspectorOpen(true);
    setInspectorTab(tab);
  };

  return (
    <div className="h-screen flex flex-col bg-[#0B0F17] text-slate-100 overflow-hidden">
      <header className="h-14 shrink-0 border-b border-slate-800/80 bg-[#0B0F17] px-5 flex items-center justify-between gap-8">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setActiveThreadId(null);
            setMessages([]);
          }}
          className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          CodeLens
        </a>

        <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-slate-400">
          {(['source', 'endpoints', 'dependencies', 'context'] as InspectorTab[]).map((tab) => {
            const labels: Record<InspectorTab, string> = {
              source: 'Source',
              endpoints: 'Endpoints',
              dependencies: 'Dependencies',
              context: 'Context',
            };
            return (
              <button
                key={tab}
                type="button"
                onClick={() => openInspectorSection(tab)}
                className="hover:text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {labels[tab]}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={() => setIsIngestOpen(true)}
            className="px-4 py-2 text-xs font-semibold bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Ingest Repository
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <Sidebar
          repositories={repositories}
          activeRepoId={activeRepoId}
          threads={threads}
          activeThreadId={activeThreadId}
          files={files}
          selectedFilePath={selectedFile?.path ?? null}
          isLoadingRepos={isLoadingRepos}
          onSelectRepo={setActiveRepoId}
          onDeleteRepo={(id, e) => void handleDeleteRepo(id, e)}
          onSelectThread={setActiveThreadId}
          onNewThread={() => {
            setActiveThreadId(null);
            setMessages([]);
            setInspectedChunks([]);
          }}
          onDeleteThread={(id, e) => void handleDeleteThread(id, e)}
          onSelectFile={(path) => void openFileAtLine(path, 1)}
        />

        <main className="flex-1 min-w-0 flex flex-col bg-[#0B0F17] overflow-hidden">
          {bannerNotice && (
            <div
              className={`px-5 py-2.5 border-b text-xs flex items-center justify-between gap-4 ${
                bannerNotice.type === 'error'
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
              }`}
            >
              <span>{bannerNotice.text}</span>
              <button
                type="button"
                onClick={() => setBannerNotice(null)}
                className="text-xs underline underline-offset-2 shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <ChatPanel
            activeRepo={activeRepo}
            messages={messages}
            validFileSet={validFileSet}
            isStreaming={isStreaming}
            streamingContent={streamingContent}
            streamingChunks={streamingChunks}
            isLoadingSample={isLoadingSample}
            isInspectorOpen={isInspectorOpen}
            onLoadSample={() => void handleLoadQuickSample()}
            onOpenIngest={() => setIsIngestOpen(true)}
            onShowInspector={() => setIsInspectorOpen(true)}
            onSendQuestion={(q) => void handleSendQuestion(q)}
            onSelectCitation={(c: CitationRef) =>
              void openFileAtLine(c.filePath, c.startLine, c.endLine)
            }
            onInspectChunks={(chunks) => {
              setInspectedChunks(chunks);
              openInspectorSection('context');
            }}
          />
        </main>

        {isInspectorOpen && activeRepo && (
          <InspectorPane
            repo={activeRepo}
            activeTab={inspectorTab}
            onChangeTab={setInspectorTab}
            selectedFile={selectedFile}
            highlightRange={highlightRange}
            isLoadingFile={isLoadingFile}
            retrievedChunks={inspectedChunks}
            onOpenFileAtLine={(filePath, startLine, endLine) =>
              void openFileAtLine(filePath, startLine, endLine)
            }
            onCollapse={() => setIsInspectorOpen(false)}
          />
        )}
      </div>

      <IngestModal
        isOpen={isIngestOpen}
        onClose={() => setIsIngestOpen(false)}
        onSuccess={handleIngestSuccess}
      />
    </div>
  );
}
