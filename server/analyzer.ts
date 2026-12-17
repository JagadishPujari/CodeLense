import crypto from 'node:crypto';
import type {
  ChunkRecord,
  DependencyInfo,
  EndpointInfo,
  FileRecord,
} from './db.ts';

export interface RawInputFile {
  path: string;
  content: string;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  'coverage',
  '.turbo',
  '.cache',
  'target',
  'vendor',
]);

const IGNORED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'poetry.lock',
  'uv.lock',
  'Cargo.lock',
  '.DS_Store',
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg', '.woff', '.woff2',
  '.ttf', '.eot', '.otf', '.pdf', '.zip', '.tar', '.gz', '.exe', '.dll',
  '.so', '.dylib', '.bin', '.db', '.sqlite', '.sqlite3', '.mp3', '.mp4',
  '.wav', '.wasm', '.pyc', '.class', '.jar',
]);

const EXTENSION_LANGUAGES: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TSX',
  '.js': 'JavaScript',
  '.jsx': 'JSX',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.py': 'Python',
  '.md': 'Markdown',
  '.mdx': 'Markdown',
  '.json': 'JSON',
  '.yaml': 'YAML',
  '.yml': 'YAML',
  '.toml': 'TOML',
  '.sql': 'SQL',
  '.css': 'CSS',
  '.html': 'HTML',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.sh': 'Shell',
  '.env.example': 'Env',
  '.txt': 'Text',
};

export function shouldIncludePath(filePath: string, sizeBytes: number): boolean {
  if (sizeBytes === 0 || sizeBytes > 240_000) return false;
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/');
  for (const part of parts.slice(0, -1)) {
    if (IGNORED_DIRS.has(part)) return false;
  }
  const base = parts[parts.length - 1] ?? '';
  if (!base || IGNORED_FILES.has(base)) return false;
  if (base.endsWith('.min.js') || base.endsWith('.min.css')) return false;

  const dotIdx = base.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = base.slice(dotIdx).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) return false;
  }
  return true;
}

export function detectLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.env.example')) return 'Env';
  if (lower.endsWith('dockerfile')) return 'Docker';
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return 'Text';
  const ext = lower.slice(dotIdx);
  return EXTENSION_LANGUAGES[ext] ?? 'Text';
}

export function isProbablyText(buffer: Uint8Array): boolean {
  const checkLen = Math.min(buffer.length, 2048);
  let nullCount = 0;
  for (let i = 0; i < checkLen; i++) {
    if (buffer[i] === 0) nullCount++;
  }
  return nullCount === 0;
}

function detectBoundarySymbol(line: string, language: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (language === 'TypeScript' || language === 'TSX' || language === 'JavaScript' || language === 'JSX') {
    const fnMatch = trimmed.match(
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    );
    if (fnMatch) return fnMatch[1];

    const constFnMatch = trimmed.match(
      /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    );
    if (constFnMatch) return constFnMatch[1];

    const routeMatch = trimmed.match(/^(?:app|router)\.(get|post|put|patch|delete|use)\s*\(\s*['"`]([^'"`]+)/i);
    if (routeMatch) return `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`;
  }

  if (language === 'Python') {
    const pyDef = trimmed.match(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)/);
    if (pyDef) return pyDef[1];

    const pyDec = trimmed.match(/^@(?:app|router)\.(get|post|put|patch|delete|route)\s*\(\s*['"]([^'"]+)/i);
    if (pyDec) return `${pyDec[1].toUpperCase()} ${pyDec[2]}`;
  }

  if (language === 'Markdown') {
    const mdHeading = trimmed.match(/^#{1,3}\s+(.+)/);
    if (mdHeading) return mdHeading[1].slice(0, 60);
  }

  if (language === 'Go') {
    const goMatch = trimmed.match(/^(?:func|type)\s+(?:\([^)]+\)\s+)?([A-Za-z_][\w]*)/);
    if (goMatch) return goMatch[1];
  }

  return null;
}

export function chunkFileContent(
  repoId: string,
  file: FileRecord,
  content: string,
): ChunkRecord[] {
  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return [];

  const TARGET_LINES = 65;
  const MAX_LINES = 95;
  const MAX_CHARS = 2800;
  const OVERLAP_LINES = 6;

  const chunks: ChunkRecord[] = [];
  let startIdx = 0;
  let currentSymbol: string | null = null;

  const pushChunk = (start: number, end: number, symbol: string | null) => {
    const slice = lines.slice(start, end + 1).join('\n').trimEnd();
    if (!slice.trim()) return;
    chunks.push({
      id: crypto.randomUUID(),
      repoId,
      fileId: file.id,
      filePath: file.path,
      symbolName: symbol,
      language: file.language,
      startLine: start + 1,
      endLine: end + 1,
      content: slice,
      embedding: null,
    });
  };

  let charCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineCount = i - startIdx + 1;
    charCount += line.length + 1;

    const boundarySymbol = detectBoundarySymbol(line, file.language);
    if (boundarySymbol && lineCount >= 22 && i > startIdx) {
      pushChunk(startIdx, i - 1, currentSymbol);
      startIdx = i;
      charCount = line.length + 1;
      currentSymbol = boundarySymbol;
      continue;
    }

    if (boundarySymbol && !currentSymbol) {
      currentSymbol = boundarySymbol;
    }

    if (lineCount >= MAX_LINES || (lineCount >= TARGET_LINES && charCount >= MAX_CHARS)) {
      pushChunk(startIdx, i, currentSymbol);
      const nextStart = Math.max(startIdx + 1, i - OVERLAP_LINES + 1);
      startIdx = nextStart;
      charCount = lines.slice(startIdx, i + 1).join('\n').length;
      currentSymbol = detectBoundarySymbol(lines[startIdx] ?? '', file.language);
    }
  }

  if (startIdx < lines.length) {
    pushChunk(startIdx, lines.length - 1, currentSymbol);
  }

  return chunks;
}

export function extractEndpoints(files: Array<{ path: string; language: string; content: string }>): EndpointInfo[] {
  const endpoints: EndpointInfo[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const lines = file.content.split(/\r?\n/);

    // Express / Node style routes
    if (
      file.language === 'TypeScript' ||
      file.language === 'TSX' ||
      file.language === 'JavaScript' ||
      file.language === 'JSX'
    ) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(
          /\b(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`](?:\s*,\s*([A-Za-z_$][\w$]*))?/i,
        );
        if (match) {
          const method = match[1].toUpperCase();
          const routePath = match[2];
          const key = `${method}:${routePath}:${file.path}`;
          if (!seen.has(key)) {
            seen.add(key);
            endpoints.push({
              method,
              path: routePath,
              filePath: file.path,
              line: i + 1,
              handler: match[3] || 'inline handler',
              framework: 'Express',
            });
          }
        }
      }

      // Next.js App Router convention: app/api/**/route.ts
      const nextRouteMatch = file.path.match(/(?:^|\/)app(\/api\/.*)\/route\.[jt]sx?$/);
      if (nextRouteMatch) {
        const routePath = nextRouteMatch[1].replace(/\[([^\]]+)\]/g, ':$1');
        for (let i = 0; i < lines.length; i++) {
          const fnMatch = lines[i].match(
            /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/,
          );
          if (fnMatch) {
            const method = fnMatch[1];
            const key = `${method}:${routePath}:${file.path}`;
            if (!seen.has(key)) {
              seen.add(key);
              endpoints.push({
                method,
                path: routePath,
                filePath: file.path,
                line: i + 1,
                handler: fnMatch[1],
                framework: 'Next.js',
              });
            }
          }
        }
      }
    }

    // FastAPI / Flask Python routes
    if (file.language === 'Python') {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(
          /@(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/i,
        );
        if (match) {
          const method = match[1].toUpperCase();
          const routePath = match[2];
          let handler = 'handler';
          for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
            const defMatch = lines[j].match(/(?:async\s+)?def\s+([A-Za-z_][\w]*)/);
            if (defMatch) {
              handler = defMatch[1];
              break;
            }
          }
          const key = `${method}:${routePath}:${file.path}`;
          if (!seen.has(key)) {
            seen.add(key);
            endpoints.push({
              method,
              path: routePath,
              filePath: file.path,
              line: i + 1,
              handler,
              framework: 'FastAPI',
            });
          }
        }
      }
    }
  }

  return endpoints.slice(0, 120);
}

export function extractDependencies(
  files: Array<{ path: string; content: string }>,
): DependencyInfo[] {
  const deps: DependencyInfo[] = [];

  for (const file of files) {
    const base = file.path.split('/').pop() ?? '';

    if (base === 'package.json') {
      try {
        const pkg = JSON.parse(file.content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
          deps.push({
            name,
            version,
            ecosystem: 'npm',
            scope: 'runtime',
            sourceFile: file.path,
          });
        }
        for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
          deps.push({
            name,
            version,
            ecosystem: 'npm',
            scope: 'dev',
            sourceFile: file.path,
          });
        }
      } catch {
        // Ignore invalid package.json
      }
    }

    if (base === 'requirements.txt') {
      const lines = file.content.split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.split('#')[0].trim();
        if (!line || line.startsWith('-')) continue;
        const m = line.match(/^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*([=<>!~].+)?$/);
        if (m) {
          deps.push({
            name: m[1],
            version: (m[2] ?? 'latest').trim(),
            ecosystem: 'PyPI',
            scope: 'runtime',
            sourceFile: file.path,
          });
        }
      }
    }

    if (base === 'pyproject.toml') {
      const depSection = file.content.match(/dependencies\s*=\s*\[([\s\S]*?)\]/);
      if (depSection) {
        const entries = depSection[1].matchAll(/['"]([^'"]+)['"]/g);
        for (const entry of entries) {
          const spec = entry[1];
          const m = spec.match(/^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*(.*)$/);
          if (m) {
            deps.push({
              name: m[1],
              version: m[2].trim() || 'latest',
              ecosystem: 'PyPI',
              scope: 'runtime',
              sourceFile: file.path,
            });
          }
        }
      }
    }
  }

  return deps.slice(0, 150);
}

export function buildRepoSummary(
  name: string,
  files: FileRecord[],
  endpoints: EndpointInfo[],
  dependencies: DependencyInfo[],
): string {
  const topLangs = new Map<string, number>();
  for (const f of files) {
    topLangs.set(f.language, (topLangs.get(f.language) ?? 0) + 1);
  }
  const langList = Array.from(topLangs.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([lang, count]) => `${lang} (${count})`)
    .join(', ');

  return `${name} indexes ${files.length} source files (${langList || 'text'}), ${endpoints.length} detected API routes, and ${dependencies.length} manifest dependencies.`;
}

export function prepareRepositoryFiles(
  repoId: string,
  rawFiles: RawInputFile[],
): {
  files: FileRecord[];
  chunks: ChunkRecord[];
  languages: Record<string, number>;
  endpoints: EndpointInfo[];
  dependencies: DependencyInfo[];
  totalLines: number;
} {
  const files: FileRecord[] = [];
  const chunks: ChunkRecord[] = [];
  const languages: Record<string, number> = {};
  const analyzableFiles: Array<{ path: string; language: string; content: string }> = [];
  let totalLines = 0;

  // Cap at 180 files to keep local ingestion fast and predictable
  const filtered = rawFiles
    .map((f) => ({
      path: f.path.replace(/\\/g, '/').replace(/^\/+/, ''),
      content: f.content,
    }))
    .filter((f) => shouldIncludePath(f.path, Buffer.byteLength(f.content, 'utf8')))
    .slice(0, 180);

  for (const raw of filtered) {
    const language = detectLanguage(raw.path);
    const lineCount = raw.content.split(/\r?\n/).length;
    const sizeBytes = Buffer.byteLength(raw.content, 'utf8');
    totalLines += lineCount;
    languages[language] = (languages[language] ?? 0) + 1;

    const fileId = crypto.randomUUID();
    const fileRecord: FileRecord = {
      id: fileId,
      repoId,
      path: raw.path,
      language,
      lineCount,
      sizeBytes,
      content: raw.content,
    };
    files.push(fileRecord);
    analyzableFiles.push({ path: raw.path, language, content: raw.content });

    const fileChunks = chunkFileContent(repoId, fileRecord, raw.content);
    chunks.push(...fileChunks);
  }

  const endpoints = extractEndpoints(analyzableFiles);
  const dependencies = extractDependencies(analyzableFiles);

  return {
    files,
    chunks,
    languages,
    endpoints,
    dependencies,
    totalLines,
  };
}
