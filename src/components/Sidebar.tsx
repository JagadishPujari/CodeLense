import React, { useMemo, useState } from 'react';
import { MessageSquarePlus, Search, Trash2 } from 'lucide-react';
import type { FileRecord, RepositoryRecord, ThreadRecord } from '../types';

interface SidebarProps {
  repositories: RepositoryRecord[];
  activeRepoId: string | null;
  threads: ThreadRecord[];
  activeThreadId: string | null;
  files: FileRecord[];
  selectedFilePath: string | null;
  isLoadingRepos: boolean;
  onSelectRepo: (repoId: string) => void;
  onDeleteRepo: (repoId: string, e: React.MouseEvent) => void;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onDeleteThread: (threadId: string, e: React.MouseEvent) => void;
  onSelectFile: (filePath: string) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  repositories,
  activeRepoId,
  threads,
  activeThreadId,
  files,
  selectedFilePath,
  isLoadingRepos,
  onSelectRepo,
  onDeleteRepo,
  onSelectThread,
  onNewThread,
  onDeleteThread,
  onSelectFile,
}) => {
  const [fileFilter, setFileFilter] = useState('');

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, fileFilter]);

  return (
    <aside className="hidden md:flex w-[272px] shrink-0 border-r border-slate-800/80 bg-[#0E131D] flex-col overflow-hidden">
      <div className="p-3.5 border-b border-slate-800/80">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-slate-300">Repositories</span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {repositories.length}
          </span>
        </div>

        {isLoadingRepos ? (
          <div className="space-y-2 py-1">
            <div className="h-9 bg-slate-800/60 rounded-lg animate-pulse" />
            <div className="h-9 bg-slate-800/40 rounded-lg animate-pulse" />
          </div>
        ) : repositories.length === 0 ? (
          <p className="text-xs text-slate-500 py-2">No repositories indexed yet.</p>
        ) : (
          <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
            {repositories.map((repo) => {
              const isActive = repo.id === activeRepoId;
              return (
                <div
                  key={repo.id}
                  onClick={() => onSelectRepo(repo.id)}
                  className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#161F30] border-slate-700 text-slate-100'
                      : 'border-transparent hover:bg-slate-800/40 text-slate-300'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">{repo.name}</div>
                    <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                      {repo.fileCount} files · {repo.chunkCount} chunks
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => onDeleteRepo(repo.id, e)}
                    aria-label={`Delete ${repo.name}`}
                    className="opacity-0 group-hover:opacity-100 p-1 text-slate-500 hover:text-rose-400 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {activeRepoId && (
        <div className="p-3.5 border-b border-slate-800/80">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-slate-300">Threads</span>
            <button
              type="button"
              onClick={onNewThread}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>
          </div>
          {threads.length === 0 ? (
            <p className="text-[11px] text-slate-500">Ask a question to start a thread.</p>
          ) : (
            <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
              {threads.map((t) => (
                <div
                  key={t.id}
                  onClick={() => onSelectThread(t.id)}
                  className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${
                    t.id === activeThreadId
                      ? 'bg-[#161F30] text-slate-100'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
                  }`}
                >
                  <span className="truncate">{t.title}</span>
                  <button
                    type="button"
                    onClick={(e) => onDeleteThread(t.id, e)}
                    aria-label="Delete thread"
                    className="opacity-0 group-hover:opacity-100 p-0.5 text-slate-500 hover:text-rose-400 transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col p-3.5">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-slate-300">Files</span>
          <span className="text-[11px] font-mono text-slate-500 tabular-nums">
            {filteredFiles.length}
          </span>
        </div>

        <div className="relative mb-2.5">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            placeholder="Filter file paths..."
            className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-md text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div className="flex-1 overflow-y-auto space-y-0.5 pr-0.5">
          {!activeRepoId ? (
            <p className="text-xs text-slate-500 py-2">Select a repository to browse files.</p>
          ) : filteredFiles.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">No files match filter.</p>
          ) : (
            filteredFiles.map((file) => {
              const isSelected = selectedFilePath === file.path;
              return (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => onSelectFile(file.path)}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-xs transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#161F30] text-sky-300'
                      : 'text-slate-300 hover:bg-slate-800/40 hover:text-slate-100'
                  }`}
                >
                  <span className="font-mono text-[11.5px] truncate">{file.path}</span>
                  <span className="font-mono text-[10.5px] text-slate-500 tabular-nums shrink-0">
                    {file.lineCount}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
};
