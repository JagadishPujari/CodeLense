import React, { useRef, useState } from 'react';
import { FolderUp, GitBranch, Layers, Loader2, Upload, X } from 'lucide-react';
import type { RepositoryRecord } from '../types';

interface IngestModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (repo: RepositoryRecord, warning?: string) => void;
}

type IngestMode = 'sample' | 'github' | 'upload';

const IGNORED_UPLOAD_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  'target',
]);

function shouldReadBrowserFile(relPath: string, size: number): boolean {
  if (size === 0 || size > 240_000) return false;
  const parts = relPath.split('/');
  if (parts.slice(0, -1).some((p) => IGNORED_UPLOAD_DIRS.has(p))) return false;
  const lower = relPath.toLowerCase();
  if (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.pdf') ||
    lower.endsWith('.lock') ||
    lower.endsWith('package-lock.json')
  ) {
    return false;
  }
  return true;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export const IngestModal: React.FC<IngestModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [mode, setMode] = useState<IngestMode>('github');
  const [githubUrl, setGithubUrl] = useState('');
  const [uploadName, setUploadName] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<Array<{ path: string; content: string }>>([]);
  const [zipPayload, setZipPayload] = useState<{ name: string; base64: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleLoadSample = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const resp = await fetch('/api/repositories/sample', { method: 'POST' });
      const data = (await resp.json()) as {
        repository?: RepositoryRecord;
        warning?: string;
        error?: string;
      };
      if (!resp.ok || !data.repository) {
        throw new Error(data.error || 'Failed to load sample repository.');
      }
      onSuccess(data.repository, data.warning);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sample repository.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleGitHubSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!githubUrl.trim()) {
      setError('Enter a public GitHub repository URL or owner/repo.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const resp = await fetch('/api/repositories/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: githubUrl.trim() }),
      });
      const data = (await resp.json()) as {
        repository?: RepositoryRecord;
        warning?: string;
        error?: string;
      };
      if (!resp.ok || !data.repository) {
        throw new Error(data.error || 'Unable to ingest GitHub repository.');
      }
      setGithubUrl('');
      onSuccess(data.repository, data.warning);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to ingest GitHub repository.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFileSelection = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setZipPayload(null);
    setSelectedFiles([]);

    const files = Array.from(fileList);
    if (files.length === 1 && files[0].name.toLowerCase().endsWith('.zip')) {
      const zipFile = files[0];
      const buf = await zipFile.arrayBuffer();
      const baseName = zipFile.name.replace(/\.zip$/i, '');
      setZipPayload({ name: baseName, base64: arrayBufferToBase64(buf) });
      if (!uploadName) setUploadName(baseName);
      return;
    }

    const parsed: Array<{ path: string; content: string }> = [];
    let detectedRoot = '';

    for (const file of files) {
      const rawPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (!detectedRoot && rawPath.includes('/')) {
        detectedRoot = rawPath.split('/')[0];
      }
      if (!shouldReadBrowserFile(rawPath, file.size)) continue;
      const text = await file.text();
      if (text.includes('\u0000')) continue;
      parsed.push({ path: rawPath, content: text });
      if (parsed.length >= 180) break;
    }

    if (parsed.length === 0) {
      setError('No readable source or text files were found in the selection.');
      return;
    }

    setSelectedFiles(parsed);
    if (!uploadName && detectedRoot) {
      setUploadName(detectedRoot);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zipPayload && selectedFiles.length === 0) {
      setError('Select a local folder, source files, or a .zip archive first.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const body = zipPayload
        ? { name: uploadName.trim() || zipPayload.name, zipBase64: zipPayload.base64 }
        : { name: uploadName.trim() || 'uploaded-codebase', files: selectedFiles };

      const resp = await fetch('/api/repositories/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await resp.json()) as {
        repository?: RepositoryRecord;
        warning?: string;
        error?: string;
      };
      if (!resp.ok || !data.repository) {
        throw new Error(data.error || 'Failed to upload codebase.');
      }
      setSelectedFiles([]);
      setZipPayload(null);
      setUploadName('');
      onSuccess(data.repository, data.warning);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload codebase.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ingest-modal-title"
        className="w-full max-w-xl bg-[#111827] border border-slate-800 rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h2 id="ingest-modal-title" className="font-display text-base font-semibold text-slate-100">
              Ingest Repository
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Index source code, API routes, and dependencies into SQLite hybrid search.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close modal"
            className="p-2 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800/60 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setMode('github');
                setError(null);
              }}
              className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'github'
                  ? 'bg-[#1A2333] text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              GitHub URL
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('upload');
                setError(null);
              }}
              className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'upload'
                  ? 'bg-[#1A2333] text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Local Files / ZIP
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('sample');
                setError(null);
              }}
              className={`px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === 'sample'
                  ? 'bg-[#1A2333] text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sample Codebase
            </button>
          </div>
        </div>

        <div className="p-6">
          {error && (
            <div className="mb-4 px-3.5 py-2.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-200">
              {error}
            </div>
          )}

          {mode === 'github' && (
            <form onSubmit={handleGitHubSubmit} className="space-y-4">
              <div>
                <label htmlFor="github-url" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Public GitHub Repository
                </label>
                <div className="relative">
                  <GitBranch className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="github-url"
                    type="text"
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    placeholder="https://github.com/tiangolo/fastapi or owner/repo"
                    className="w-full pl-9 pr-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                    disabled={isSubmitting}
                  />
                </div>
                <p className="text-[11px] text-slate-500 mt-2">
                  Downloads the repository archive in one pass, skips lockfiles and binaries, and indexes up to 180 source files.
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 rounded-lg transition-colors cursor-pointer"
                >
                  {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isSubmitting ? 'Indexing Repository...' : 'Fetch & Index'}
                </button>
              </div>
            </form>
          )}

          {mode === 'upload' && (
            <form onSubmit={handleUploadSubmit} className="space-y-4">
              <div>
                <label htmlFor="upload-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Project Name
                </label>
                <input
                  id="upload-name"
                  type="text"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  placeholder="my-service"
                  className="w-full px-3.5 py-2 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                  disabled={isSubmitting}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  disabled={isSubmitting}
                  className="flex flex-col items-center justify-center gap-2 p-5 rounded-lg border border-dashed border-slate-700 hover:border-sky-500/60 bg-[#0B0F17] text-slate-300 hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <FolderUp className="w-5 h-5 text-sky-400" />
                  <span className="text-xs font-medium">Select Folder</span>
                  <span className="text-[11px] text-slate-500">Ignores node_modules & .git</span>
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isSubmitting}
                  className="flex flex-col items-center justify-center gap-2 p-5 rounded-lg border border-dashed border-slate-700 hover:border-sky-500/60 bg-[#0B0F17] text-slate-300 hover:text-slate-100 transition-colors cursor-pointer"
                >
                  <Upload className="w-5 h-5 text-sky-400" />
                  <span className="text-xs font-medium">Select Files or .zip</span>
                  <span className="text-[11px] text-slate-500">Multi-file or archive</span>
                </button>
              </div>

              <input
                ref={folderInputRef}
                type="file"
                multiple
                webkitdirectory=""
                className="hidden"
                onChange={(e) => void handleFileSelection(e.target.files)}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleFileSelection(e.target.files)}
              />

              {(selectedFiles.length > 0 || zipPayload) && (
                <div className="px-3.5 py-2.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs text-slate-300 font-mono tabular-nums">
                  {zipPayload
                    ? `Archive ready: ${zipPayload.name}.zip`
                    : `${selectedFiles.length} source files staged for indexing`}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 rounded-lg transition-colors cursor-pointer"
                >
                  {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isSubmitting ? 'Indexing Files...' : 'Upload & Index'}
                </button>
              </div>
            </form>
          )}

          {mode === 'sample' && (
            <div className="space-y-4">
              <div className="p-4 rounded-lg border border-slate-800 bg-[#0B0F17] space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Layers className="w-4 h-4 text-sky-400" />
                  <span>pulse-billing-service</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  A complete Python FastAPI + SQLite subscription billing service featuring API-key rate limiting, HMAC Stripe webhook signature verification, idempotent event claiming, and pytest coverage.
                </p>
                <div className="text-[11px] font-mono text-slate-500 pt-1">
                  9 files · FastAPI · SQLite · PyPI manifest · Tests
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="px-4 py-2 text-xs font-medium text-slate-300 hover:text-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleLoadSample()}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 rounded-lg transition-colors cursor-pointer"
                >
                  {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isSubmitting ? 'Indexing Sample...' : 'Load Sample Codebase'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
