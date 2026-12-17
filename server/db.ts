import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export interface EndpointInfo {
  method: string;
  path: string;
  filePath: string;
  line: number;
  handler: string;
  framework: string;
}

export interface DependencyInfo {
  name: string;
  version: string;
  ecosystem: string;
  scope: string;
  sourceFile: string;
}

export interface RepositoryRecord {
  id: string;
  name: string;
  sourceType: 'github' | 'upload' | 'sample';
  sourceRef: string;
  defaultBranch: string;
  fileCount: number;
  chunkCount: number;
  totalLines: number;
  languages: Record<string, number>;
  endpoints: EndpointInfo[];
  dependencies: DependencyInfo[];
  summary: string;
  createdAt: string;
}

export interface FileRecord {
  id: string;
  repoId: string;
  path: string;
  language: string;
  lineCount: number;
  sizeBytes: number;
  content?: string;
}

export interface ChunkRecord {
  id: string;
  repoId: string;
  fileId: string;
  filePath: string;
  symbolName: string | null;
  language: string;
  startLine: number;
  endLine: number;
  content: string;
  embedding: number[] | null;
}

export interface RetrievedChunk {
  id: string;
  filePath: string;
  symbolName: string | null;
  language: string;
  startLine: number;
  endLine: number;
  content: string;
  vectorScore: number;
  lexicalScore: number;
  rrfScore: number;
}

export interface CitationRef {
  filePath: string;
  startLine: number;
  endLine: number;
  symbolName?: string | null;
}

export interface ThreadRecord {
  id: string;
  repoId: string;
  title: string;
  lastInteractionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRecord {
  id: string;
  threadId: string;
  repoId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: CitationRef[];
  retrievedChunks: RetrievedChunk[];
  createdAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'codelens.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    default_branch TEXT NOT NULL DEFAULT 'main',
    file_count INTEGER NOT NULL DEFAULT 0,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    total_lines INTEGER NOT NULL DEFAULT 0,
    languages_json TEXT NOT NULL DEFAULT '{}',
    endpoints_json TEXT NOT NULL DEFAULT '[]',
    dependencies_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    repo_id TEXT NOT NULL,
    path TEXT NOT NULL,
    language TEXT NOT NULL,
    line_count INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    content TEXT NOT NULL,
    FOREIGN KEY (repo_id) REFERENCES repositories(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_files_repo_path ON files(repo_id, path);

  CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY,
    repo_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    file_path TEXT NOT NULL,
    symbol_name TEXT,
    language TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    content TEXT NOT NULL,
    embedding_json TEXT,
    FOREIGN KEY (repo_id) REFERENCES repositories(id) ON DELETE CASCADE,
    FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_chunks_repo ON chunks(repo_id);

  CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    chunk_id UNINDEXED,
    repo_id UNINDEXED,
    file_path,
    symbol_name,
    content,
    tokenize = "porter unicode61 tokenchars '_./-'"
  );

  CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    repo_id TEXT NOT NULL,
    title TEXT NOT NULL,
    last_interaction_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (repo_id) REFERENCES repositories(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_threads_repo ON threads(repo_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    repo_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    retrieved_chunks_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
    FOREIGN KEY (repo_id) REFERENCES repositories(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at ASC);
`);

interface RepoRow {
  id: string;
  name: string;
  source_type: 'github' | 'upload' | 'sample';
  source_ref: string;
  default_branch: string;
  file_count: number;
  chunk_count: number;
  total_lines: number;
  languages_json: string;
  endpoints_json: string;
  dependencies_json: string;
  summary: string;
  created_at: string;
}

function mapRepoRow(row: RepoRow): RepositoryRecord {
  return {
    id: row.id,
    name: row.name,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    defaultBranch: row.default_branch,
    fileCount: row.file_count,
    chunkCount: row.chunk_count,
    totalLines: row.total_lines,
    languages: JSON.parse(row.languages_json || '{}'),
    endpoints: JSON.parse(row.endpoints_json || '[]'),
    dependencies: JSON.parse(row.dependencies_json || '[]'),
    summary: row.summary || '',
    createdAt: row.created_at,
  };
}

export function listRepositories(): RepositoryRecord[] {
  const rows = db
    .prepare('SELECT * FROM repositories ORDER BY created_at DESC')
    .all() as RepoRow[];
  return rows.map(mapRepoRow);
}

export function getRepository(repoId: string): RepositoryRecord | null {
  const row = db
    .prepare('SELECT * FROM repositories WHERE id = ?')
    .get(repoId) as RepoRow | undefined;
  return row ? mapRepoRow(row) : null;
}

export function saveRepositoryBundle(
  repo: RepositoryRecord,
  files: FileRecord[],
  chunks: ChunkRecord[],
): void {
  const insertRepo = db.prepare(`
    INSERT INTO repositories (
      id, name, source_type, source_ref, default_branch,
      file_count, chunk_count, total_lines, languages_json,
      endpoints_json, dependencies_json, summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertFile = db.prepare(`
    INSERT INTO files (id, repo_id, path, language, line_count, size_bytes, content)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertChunk = db.prepare(`
    INSERT INTO chunks (
      id, repo_id, file_id, file_path, symbol_name, language,
      start_line, end_line, content, embedding_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertFts = db.prepare(`
    INSERT INTO chunks_fts (chunk_id, repo_id, file_path, symbol_name, content)
    VALUES (?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    insertRepo.run(
      repo.id,
      repo.name,
      repo.sourceType,
      repo.sourceRef,
      repo.defaultBranch,
      repo.fileCount,
      repo.chunkCount,
      repo.totalLines,
      JSON.stringify(repo.languages),
      JSON.stringify(repo.endpoints),
      JSON.stringify(repo.dependencies),
      repo.summary,
      repo.createdAt,
    );

    for (const file of files) {
      insertFile.run(
        file.id,
        repo.id,
        file.path,
        file.language,
        file.lineCount,
        file.sizeBytes,
        file.content ?? '',
      );
    }

    for (const chunk of chunks) {
      insertChunk.run(
        chunk.id,
        repo.id,
        chunk.fileId,
        chunk.filePath,
        chunk.symbolName,
        chunk.language,
        chunk.startLine,
        chunk.endLine,
        chunk.content,
        chunk.embedding ? JSON.stringify(chunk.embedding) : null,
      );
      insertFts.run(
        chunk.id,
        repo.id,
        chunk.filePath,
        chunk.symbolName ?? '',
        chunk.content,
      );
    }
  });

  tx();
}

export function deleteRepository(repoId: string): boolean {
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM chunks_fts WHERE repo_id = ?').run(repoId);
    const res = db.prepare('DELETE FROM repositories WHERE id = ?').run(repoId);
    return res.changes > 0;
  });
  return tx();
}

export function listFilesForRepo(repoId: string): FileRecord[] {
  const rows = db
    .prepare(
      'SELECT id, repo_id, path, language, line_count, size_bytes FROM files WHERE repo_id = ? ORDER BY path ASC',
    )
    .all(repoId) as Array<{
    id: string;
    repo_id: string;
    path: string;
    language: string;
    line_count: number;
    size_bytes: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    repoId: r.repo_id,
    path: r.path,
    language: r.language,
    lineCount: r.line_count,
    sizeBytes: r.size_bytes,
  }));
}

export function getFileContent(repoId: string, filePath: string): FileRecord | null {
  const row = db
    .prepare(
      'SELECT id, repo_id, path, language, line_count, size_bytes, content FROM files WHERE repo_id = ? AND path = ?',
    )
    .get(repoId, filePath) as
    | {
        id: string;
        repo_id: string;
        path: string;
        language: string;
        line_count: number;
        size_bytes: number;
        content: string;
      }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    repoId: row.repo_id,
    path: row.path,
    language: row.language,
    lineCount: row.line_count,
    sizeBytes: row.size_bytes,
    content: row.content,
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function buildFtsQuery(query: string): string {
  const tokens = query
    .toLowerCase()
    .replace(/[^\w./-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return '';
  const unique = Array.from(new Set(tokens)).slice(0, 10);
  return unique.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

export function hybridRetrieveChunks(
  repoId: string,
  query: string,
  queryEmbedding: number[] | null,
  topK = 8,
): RetrievedChunk[] {
  const allChunks = db
    .prepare(
      'SELECT id, file_path, symbol_name, language, start_line, end_line, content, embedding_json FROM chunks WHERE repo_id = ?',
    )
    .all(repoId) as Array<{
    id: string;
    file_path: string;
    symbol_name: string | null;
    language: string;
    start_line: number;
    end_line: number;
    content: string;
    embedding_json: string | null;
  }>;

  if (allChunks.length === 0) return [];

  const chunkById = new Map<string, (typeof allChunks)[number]>();
  for (const c of allChunks) {
    chunkById.set(c.id, c);
  }

  // 1. Vector ranking
  const vectorRanked: Array<{ id: string; score: number }> = [];
  if (queryEmbedding && queryEmbedding.length > 0) {
    for (const c of allChunks) {
      if (!c.embedding_json) continue;
      try {
        const emb = JSON.parse(c.embedding_json) as number[];
        const score = cosineSimilarity(queryEmbedding, emb);
        vectorRanked.push({ id: c.id, score });
      } catch {
        // Ignore malformed embedding row
      }
    }
    vectorRanked.sort((a, b) => b.score - a.score);
  }

  // 2. Lexical FTS5 BM25 ranking
  const lexicalScores = new Map<string, number>();
  const ftsQuery = buildFtsQuery(query);
  const lexicalRanked: Array<{ id: string; score: number }> = [];
  if (ftsQuery) {
    try {
      const ftsRows = db
        .prepare(
          `SELECT chunk_id, bm25(chunks_fts, 2.0, 2.5, 1.0) AS rank_score
           FROM chunks_fts
           WHERE repo_id = ? AND chunks_fts MATCH ?
           ORDER BY rank_score ASC
           LIMIT 30`,
        )
        .all(repoId, ftsQuery) as Array<{ chunk_id: string; rank_score: number }>;

      for (const row of ftsRows) {
        const normalized = Math.max(0, -row.rank_score);
        lexicalScores.set(row.chunk_id, normalized);
        lexicalRanked.push({ id: row.chunk_id, score: normalized });
      }
    } catch {
      // Fallback substring match if FTS query syntax trips on special characters
    }
  }

  // Substring bonus for exact file paths or camelCase/snake_case symbols
  const queryLower = query.toLowerCase();
  const queryTerms = queryLower.split(/\s+/).filter((t) => t.length >= 3);
  for (const c of allChunks) {
    let bonus = 0;
    const pathLower = c.file_path.toLowerCase();
    const symLower = (c.symbol_name ?? '').toLowerCase();
    for (const term of queryTerms) {
      if (pathLower.includes(term)) bonus += 1.5;
      if (symLower && symLower.includes(term)) bonus += 2.0;
    }
    if (bonus > 0) {
      const prev = lexicalScores.get(c.id) ?? 0;
      lexicalScores.set(c.id, prev + bonus);
      if (!lexicalRanked.some((r) => r.id === c.id)) {
        lexicalRanked.push({ id: c.id, score: prev + bonus });
      }
    }
  }
  lexicalRanked.sort((a, b) => b.score - a.score);

  // 3. Reciprocal Rank Fusion (k = 40)
  const K = 40;
  const rrfScores = new Map<string, number>();
  const vectorScoreMap = new Map<string, number>();

  vectorRanked.forEach((item, idx) => {
    vectorScoreMap.set(item.id, item.score);
    rrfScores.set(item.id, (rrfScores.get(item.id) ?? 0) + 1 / (K + idx + 1));
  });

  lexicalRanked.forEach((item, idx) => {
    rrfScores.set(item.id, (rrfScores.get(item.id) ?? 0) + 1 / (K + idx + 1));
  });

  // Fallback if neither vector nor lexical matched anything (e.g. generic question like "summarize this repo")
  if (rrfScores.size === 0) {
    for (const c of allChunks.slice(0, topK)) {
      rrfScores.set(c.id, 0.01);
    }
  }

  const sortedIds = Array.from(rrfScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([id]) => id);

  return sortedIds
    .map((id) => {
      const c = chunkById.get(id);
      if (!c) return null;
      return {
        id: c.id,
        filePath: c.file_path,
        symbolName: c.symbol_name,
        language: c.language,
        startLine: c.start_line,
        endLine: c.end_line,
        content: c.content,
        vectorScore: Number((vectorScoreMap.get(id) ?? 0).toFixed(4)),
        lexicalScore: Number((lexicalScores.get(id) ?? 0).toFixed(4)),
        rrfScore: Number((rrfScores.get(id) ?? 0).toFixed(4)),
      };
    })
    .filter((item): item is RetrievedChunk => item !== null);
}

export function listThreadsForRepo(repoId: string): ThreadRecord[] {
  const rows = db
    .prepare('SELECT * FROM threads WHERE repo_id = ? ORDER BY updated_at DESC')
    .all(repoId) as Array<{
    id: string;
    repo_id: string;
    title: string;
    last_interaction_id: string | null;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    repoId: r.repo_id,
    title: r.title,
    lastInteractionId: r.last_interaction_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export function getThread(threadId: string): ThreadRecord | null {
  const r = db
    .prepare('SELECT * FROM threads WHERE id = ?')
    .get(threadId) as
    | {
        id: string;
        repo_id: string;
        title: string;
        last_interaction_id: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  if (!r) return null;
  return {
    id: r.id,
    repoId: r.repo_id,
    title: r.title,
    lastInteractionId: r.last_interaction_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function createThread(thread: ThreadRecord): void {
  db.prepare(
    `INSERT INTO threads (id, repo_id, title, last_interaction_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    thread.id,
    thread.repoId,
    thread.title,
    thread.lastInteractionId,
    thread.createdAt,
    thread.updatedAt,
  );
}

export function updateThreadInteraction(
  threadId: string,
  lastInteractionId: string | null,
  title?: string,
): void {
  const now = new Date().toISOString();
  if (title) {
    db.prepare(
      'UPDATE threads SET last_interaction_id = ?, title = ?, updated_at = ? WHERE id = ?',
    ).run(lastInteractionId, title, now, threadId);
  } else {
    db.prepare(
      'UPDATE threads SET last_interaction_id = ?, updated_at = ? WHERE id = ?',
    ).run(lastInteractionId, now, threadId);
  }
}

export function deleteThread(threadId: string): boolean {
  const res = db.prepare('DELETE FROM threads WHERE id = ?').run(threadId);
  return res.changes > 0;
}

export function listMessagesForThread(threadId: string): MessageRecord[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC')
    .all(threadId) as Array<{
    id: string;
    thread_id: string;
    repo_id: string;
    role: 'user' | 'assistant';
    content: string;
    citations_json: string;
    retrieved_chunks_json: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    threadId: r.thread_id,
    repoId: r.repo_id,
    role: r.role,
    content: r.content,
    citations: JSON.parse(r.citations_json || '[]'),
    retrievedChunks: JSON.parse(r.retrieved_chunks_json || '[]'),
    createdAt: r.created_at,
  }));
}

export function saveMessage(msg: MessageRecord): void {
  db.prepare(
    `INSERT INTO messages (
      id, thread_id, repo_id, role, content, citations_json, retrieved_chunks_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    msg.id,
    msg.threadId,
    msg.repoId,
    msg.role,
    msg.content,
    JSON.stringify(msg.citations),
    JSON.stringify(msg.retrievedChunks),
    msg.createdAt,
  );
}
