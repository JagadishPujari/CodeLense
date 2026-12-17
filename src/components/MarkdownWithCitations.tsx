import React, { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { CitationRef } from '../types';

interface MarkdownWithCitationsProps {
  content: string;
  validFiles: Set<string>;
  onSelectCitation: (citation: CitationRef) => void;
}

const CITATION_PATTERN = /\[([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?\]/g;

function preprocessCitationsToLinks(markdown: string, validFiles: Set<string>): string {
  return markdown.replace(
    CITATION_PATTERN,
    (fullMatch, filePath: string, startStr: string, endStr?: string) => {
      if (validFiles.size > 0 && !validFiles.has(filePath)) {
        return fullMatch;
      }
      const start = Number.parseInt(startStr, 10);
      const end = endStr ? Number.parseInt(endStr, 10) : start;
      const label = end > start ? `${filePath}:${start}-${end}` : `${filePath}:${start}`;
      return `[${label}](codelens-cite://${encodeURIComponent(filePath)}:${start}:${end})`;
    },
  );
}

export const MarkdownWithCitations: React.FC<MarkdownWithCitationsProps> = ({
  content,
  validFiles,
  onSelectCitation,
}) => {
  const transformed = useMemo(
    () => preprocessCitationsToLinks(content, validFiles),
    [content, validFiles],
  );

  return (
    <div className="prose-codelens text-[14.5px] leading-[1.65] text-slate-200 space-y-3">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => url}
        components={{
          h1: ({ children }) => (
            <h3 className="font-display text-base font-semibold text-slate-100 mt-4 mb-1.5">
              {children}
            </h3>
          ),
          h2: ({ children }) => (
            <h3 className="font-display text-[15px] font-semibold text-slate-100 mt-4 mb-1.5">
              {children}
            </h3>
          ),
          h3: ({ children }) => (
            <h4 className="font-display text-sm font-semibold text-slate-200 mt-3 mb-1">
              {children}
            </h4>
          ),
          p: ({ children }) => <p className="text-slate-200 leading-[1.65]">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc pl-5 space-y-1.5 text-slate-200">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal pl-5 space-y-1.5 text-slate-200">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-[1.6]">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-100">{children}</strong>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border border-slate-800 bg-[#111827] rounded-lg px-4 py-2.5 text-slate-300 text-sm">
              {children}
            </blockquote>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto border border-slate-800 rounded-lg my-3">
              <table className="w-full text-left text-xs border-collapse">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[#111827] text-slate-300 border-b border-slate-800">
              {children}
            </thead>
          ),
          th: ({ children }) => <th className="px-3 py-2 font-medium">{children}</th>,
          td: ({ children }) => (
            <td className="px-3 py-2 border-t border-slate-800/70 text-slate-300">{children}</td>
          ),
          a: ({ href, children }) => {
            if (href && href.startsWith('codelens-cite://')) {
              const payload = href.slice('codelens-cite://'.length);
              const lastColon = payload.lastIndexOf(':');
              const secondLastColon = payload.lastIndexOf(':', lastColon - 1);
              if (lastColon !== -1 && secondLastColon !== -1) {
                const filePath = decodeURIComponent(payload.slice(0, secondLastColon));
                const startLine = Number.parseInt(
                  payload.slice(secondLastColon + 1, lastColon),
                  10,
                );
                const endLine = Number.parseInt(payload.slice(lastColon + 1), 10);
                return (
                  <button
                    type="button"
                    onClick={() => onSelectCitation({ filePath, startLine, endLine })}
                    className="inline font-mono text-[12px] text-sky-400 hover:text-sky-300 underline decoration-sky-500/40 underline-offset-2 mx-0.5 cursor-pointer transition-colors"
                    title={`Open ${filePath} lines ${startLine}-${endLine}`}
                  >
                    {children}
                  </button>
                );
              }
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
              >
                {children}
              </a>
            );
          },
          code: ({ className, children }) => {
            const isBlock = Boolean(className) || String(children).includes('\n');
            if (!isBlock) {
              return (
                <code className="font-mono text-[12.5px] bg-[#161F30] text-sky-200 px-1.5 py-0.5 rounded">
                  {children}
                </code>
              );
            }
            const lang = className ? className.replace('language-', '') : '';
            return (
              <div className="my-3 rounded-lg border border-slate-800 bg-[#0D131F] overflow-hidden">
                {lang && (
                  <div className="px-3 py-1.5 border-b border-slate-800/80 text-[11px] font-mono text-slate-400">
                    {lang}
                  </div>
                )}
                <pre className="p-3.5 overflow-x-auto text-[12.5px] leading-[1.6] font-mono text-slate-200">
                  <code>{children}</code>
                </pre>
              </div>
            );
          },
        }}
      >
        {transformed}
      </ReactMarkdown>
    </div>
  );
};
