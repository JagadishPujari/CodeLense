import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, FileCode2, PanelRightClose } from 'lucide-react';
import type {
  FileRecord,
  InspectorTab,
  RepositoryRecord,
  RetrievedChunk,
} from '../types';

interface InspectorPaneProps {
  repo: RepositoryRecord | null;
  activeTab: InspectorTab;
  onChangeTab: (tab: InspectorTab) => void;
  selectedFile: FileRecord | null;
  highlightRange: { start: number; end: number } | null;
  isLoadingFile: boolean;
  retrievedChunks: RetrievedChunk[];
  onOpenFileAtLine: (filePath: string, startLine: number, endLine?: number) => void;
  onCollapse: () => void;
}

export const InspectorPane: React.FC<InspectorPaneProps> = ({
  repo,
  activeTab,
  onChangeTab,
  selectedFile,
  highlightRange,
  isLoadingFile,
  retrievedChunks,
  onOpenFileAtLine,
  onCollapse,
}) => {
  const [copied, setCopied] = useState(false);
  const [depFilter, setDepFilter] = useState('');
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const lines = useMemo(() => {
    if (!selectedFile?.content) return [];
    return selectedFile.content.split(/\r?\n/);
  }, [selectedFile]);

  useEffect(() => {
    if (activeTab !== 'source' || !highlightRange || !selectedFile) return;
    const targetEl = lineRefs.current.get(highlightRange.start);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeTab, highlightRange, selectedFile]);

  const handleCopy = async () => {
    if (!selectedFile?.content) return;
    await navigator.clipboard.writeText(selectedFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const filteredDeps = useMemo(() => {
    if (!repo) return [];
    const q = depFilter.trim().toLowerCase();
    if (!q) return repo.dependencies;
    return repo.dependencies.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.ecosystem.toLowerCase().includes(q) ||
        d.sourceFile.toLowerCase().includes(q),
    );
  }, [repo, depFilter]);

  return (
    <aside className="fixed inset-y-14 right-0 z-30 w-full sm:w-[440px] lg:static lg:w-[460px] xl:w-[520px] shrink-0 border-l border-slate-800/80 bg-[#0E131D] flex flex-col lg:h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800/80">
        <div className="flex items-center gap-1 p-0.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
          {(['source', 'endpoints', 'dependencies', 'context'] as InspectorTab[]).map((tab) => {
            const labels: Record<InspectorTab, string> = {
              source: 'Source',
              endpoints: `Routes (${repo?.endpoints.length ?? 0})`,
              dependencies: `Deps (${repo?.dependencies.length ?? 0})`,
              context: `Context (${retrievedChunks.length})`,
            };
            return (
              <button
                key={tab}
                type="button"
                onClick={() => onChangeTab(tab)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === tab
                    ? 'bg-[#1A2333] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {labels[tab]}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onCollapse}
          aria-label="Hide inspector"
          title="Hide inspector"
          className="p-1.5 text-slate-400 hover:text-slate-100 rounded-md hover:bg-slate-800/60 transition-colors cursor-pointer"
        >
          <PanelRightClose className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {activeTab === 'source' && (
          <div className="h-full flex flex-col">
            {isLoadingFile ? (
              <div className="p-5 space-y-2.5">
                <div className="h-4 w-48 bg-slate-800/70 rounded animate-pulse" />
                <div className="h-3 w-full bg-slate-800/50 rounded animate-pulse" />
                <div className="h-3 w-11/12 bg-slate-800/50 rounded animate-pulse" />
                <div className="h-3 w-4/5 bg-slate-800/50 rounded animate-pulse" />
              </div>
            ) : !selectedFile ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center px-8 py-12">
                <FileCode2 className="w-8 h-8 text-slate-600 mb-3" />
                <p className="text-sm font-medium text-slate-300">No source file selected</p>
                <p className="text-xs text-slate-500 mt-1.5 max-w-xs leading-relaxed">
                  Click any file in the repository tree or click an inline citation in an answer to inspect exact lines here.
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800/80 bg-[#0B0F17]/60">
                  <div className="min-w-0">
                    <div className="font-mono text-xs text-slate-200 truncate">
                      {selectedFile.path}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                      {selectedFile.language} · {selectedFile.lineCount} lines
                      {highlightRange
                        ? ` · Highlighted L${highlightRange.start}${
                            highlightRange.end > highlightRange.start
                              ? `–${highlightRange.end}`
                              : ''
                          }`
                        : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-300 hover:text-slate-100 border border-slate-800 hover:border-slate-700 rounded-md transition-colors shrink-0 cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                <div className="flex-1 overflow-auto py-3 font-mono text-[12px] leading-[1.6]">
                  {lines.map((lineText, idx) => {
                    const lineNumber = idx + 1;
                    const isHighlighted =
                      highlightRange !== null &&
                      lineNumber >= highlightRange.start &&
                      lineNumber <= highlightRange.end;
                    return (
                      <div
                        key={lineNumber}
                        ref={(el) => {
                          if (el) lineRefs.current.set(lineNumber, el);
                          else lineRefs.current.delete(lineNumber);
                        }}
                        className={`flex px-4 transition-colors ${
                          isHighlighted ? 'bg-sky-500/15' : 'hover:bg-slate-800/30'
                        }`}
                      >
                        <span
                          className={`w-11 shrink-0 select-none text-right pr-4 tabular-nums ${
                            isHighlighted ? 'text-sky-400 font-medium' : 'text-slate-600'
                          }`}
                        >
                          {lineNumber}
                        </span>
                        <span className="whitespace-pre text-slate-200">{lineText || ' '}</span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'endpoints' && (
          <div className="p-4">
            {!repo || repo.endpoints.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-medium text-slate-300">No HTTP routes detected</p>
                <p className="text-xs text-slate-500 mt-1">
                  Static route discovery scans Express, FastAPI, Flask, and Next.js route conventions.
                </p>
              </div>
            ) : (
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">Method</th>
                      <th className="px-3 py-2.5 font-medium">Path</th>
                      <th className="px-3 py-2.5 font-medium">Location</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repo.endpoints.map((ep, idx) => (
                      <tr
                        key={`${ep.method}-${ep.path}-${idx}`}
                        onClick={() => onOpenFileAtLine(ep.filePath, ep.line, ep.line + 8)}
                        className="border-t border-slate-800/70 hover:bg-slate-800/40 cursor-pointer transition-colors"
                      >
                        <td className="px-3 py-2.5 font-mono font-semibold text-sky-400 whitespace-nowrap">
                          {ep.method}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-200 break-all">
                          <div>{ep.path}</div>
                          <div className="text-[11px] text-slate-500 font-sans">
                            {ep.handler} · {ep.framework}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                          {ep.filePath.split('/').pop()}:{ep.line}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'dependencies' && (
          <div className="p-4 space-y-3">
            <input
              type="text"
              value={depFilter}
              onChange={(e) => setDepFilter(e.target.value)}
              placeholder="Filter dependencies..."
              className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
            />
            {filteredDeps.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-sm font-medium text-slate-300">No dependencies matched</p>
                <p className="text-xs text-slate-500 mt-1">
                  Manifests supported: package.json, requirements.txt, pyproject.toml.
                </p>
              </div>
            ) : (
              <div className="border border-slate-800 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">Package</th>
                      <th className="px-3 py-2.5 font-medium">Version</th>
                      <th className="px-3 py-2.5 font-medium">Scope</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDeps.map((dep, idx) => (
                      <tr
                        key={`${dep.name}-${idx}`}
                        onClick={() => onOpenFileAtLine(dep.sourceFile, 1, 20)}
                        className="border-t border-slate-800/70 hover:bg-slate-800/40 cursor-pointer transition-colors"
                      >
                        <td className="px-3 py-2.5 font-mono text-slate-200">{dep.name}</td>
                        <td className="px-3 py-2.5 font-mono text-slate-400 tabular-nums">
                          {dep.version}
                        </td>
                        <td className="px-3 py-2.5 text-slate-400">
                          {dep.ecosystem} · {dep.scope}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {activeTab === 'context' && (
          <div className="p-4 space-y-3">
            {retrievedChunks.length === 0 ? (
              <div className="py-12 text-center">
                <p className="text-sm font-medium text-slate-300">No retrieved chunks yet</p>
                <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto leading-relaxed">
                  Ask a question in the chat workspace to inspect the hybrid vector + FTS5 code slices ranked for the answer.
                </p>
              </div>
            ) : (
              retrievedChunks.map((chunk, idx) => (
                <div
                  key={chunk.id}
                  onClick={() => onOpenFileAtLine(chunk.filePath, chunk.startLine, chunk.endLine)}
                  className="p-3.5 rounded-lg border border-slate-800 bg-[#0B0F17] hover:border-slate-700 cursor-pointer transition-colors space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-sky-400 truncate">
                      {idx + 1}. {chunk.filePath}:{chunk.startLine}-{chunk.endLine}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                      RRF {chunk.rrfScore.toFixed(4)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {chunk.symbolName ? `${chunk.symbolName} · ` : ''}
                    Vector {chunk.vectorScore.toFixed(3)} · Lexical {chunk.lexicalScore.toFixed(2)}
                  </div>
                  <pre className="text-[11.5px] leading-relaxed font-mono text-slate-300 bg-[#111827] p-2.5 rounded border border-slate-800/80 overflow-x-auto max-h-36">
                    <code>{chunk.content}</code>
                  </pre>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
