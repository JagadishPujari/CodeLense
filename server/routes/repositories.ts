import crypto from 'node:crypto';
import { Router } from 'express';
import {
  buildRepoSummary,
  prepareRepositoryFiles,
  type RawInputFile,
} from '../analyzer.ts';
import {
  deleteRepository,
  getFileContent,
  getRepository,
  listFilesForRepo,
  listRepositories,
  listThreadsForRepo,
  saveRepositoryBundle,
  type RepositoryRecord,
} from '../db.ts';
import { embedTexts } from '../gemini.ts';
import { extractZipEntries, fetchGitHubRepository } from '../github.ts';
import { SAMPLE_REPO_FILES, SAMPLE_REPO_NAME } from '../sampleRepo.ts';

export const repositoriesRouter = Router();

async function ingestFilesIntoStore(params: {
  name: string;
  sourceType: 'github' | 'upload' | 'sample';
  sourceRef: string;
  defaultBranch: string;
  rawFiles: RawInputFile[];
}): Promise<{ repository: RepositoryRecord; warning?: string }> {
  const repoId = crypto.randomUUID();
  const prepared = prepareRepositoryFiles(repoId, params.rawFiles);

  if (prepared.files.length === 0) {
    throw new Error('No supported source or documentation files were found to index.');
  }

  const chunkInputs = prepared.chunks.map(
    (c) => `File: ${c.filePath}${c.symbolName ? `\nSymbol: ${c.symbolName}` : ''}\n${c.content}`,
  );

  const { embeddings, warning } = await embedTexts(chunkInputs);
  for (let i = 0; i < prepared.chunks.length; i++) {
    prepared.chunks[i].embedding = embeddings[i] ?? null;
  }

  const summary = buildRepoSummary(
    params.name,
    prepared.files,
    prepared.endpoints,
    prepared.dependencies,
  );

  const repository: RepositoryRecord = {
    id: repoId,
    name: params.name,
    sourceType: params.sourceType,
    sourceRef: params.sourceRef,
    defaultBranch: params.defaultBranch,
    fileCount: prepared.files.length,
    chunkCount: prepared.chunks.length,
    totalLines: prepared.totalLines,
    languages: prepared.languages,
    endpoints: prepared.endpoints,
    dependencies: prepared.dependencies,
    summary,
    createdAt: new Date().toISOString(),
  };

  saveRepositoryBundle(repository, prepared.files, prepared.chunks);
  return { repository, warning };
}

repositoriesRouter.get('/', (_req, res) => {
  res.json({ repositories: listRepositories() });
});

repositoriesRouter.get('/:repoId', (req, res) => {
  const repo = getRepository(req.params.repoId);
  if (!repo) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  res.json({
    repository: repo,
    files: listFilesForRepo(repo.id),
    threads: listThreadsForRepo(repo.id),
  });
});

repositoriesRouter.delete('/:repoId', (req, res) => {
  if (!deleteRepository(req.params.repoId)) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }
  res.json({ ok: true });
});

repositoriesRouter.get('/:repoId/file', (req, res) => {
  const filePath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!filePath) {
    res.status(400).json({ error: 'Missing query parameter: path' });
    return;
  }
  const file = getFileContent(req.params.repoId, filePath);
  if (!file) {
    res.status(404).json({ error: 'File not found in repository.' });
    return;
  }
  res.json({ file });
});

repositoriesRouter.get('/:repoId/threads', (req, res) => {
  res.json({ threads: listThreadsForRepo(req.params.repoId) });
});

repositoriesRouter.post('/sample', async (_req, res) => {
  try {
    const result = await ingestFilesIntoStore({
      name: SAMPLE_REPO_NAME,
      sourceType: 'sample',
      sourceRef: 'sample://pulse-billing-service',
      defaultBranch: 'main',
      rawFiles: SAMPLE_REPO_FILES,
    });
    res.status(201).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to ingest sample repository.';
    res.status(500).json({ error: message });
  }
});

repositoriesRouter.post('/github', async (req, res) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    if (!url.trim()) {
      res.status(400).json({ error: 'GitHub repository URL is required.' });
      return;
    }
    const fetched = await fetchGitHubRepository(url);
    const result = await ingestFilesIntoStore({
      name: fetched.name,
      sourceType: 'github',
      sourceRef: fetched.sourceRef,
      defaultBranch: fetched.defaultBranch,
      rawFiles: fetched.files,
    });
    res.status(201).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'GitHub ingestion failed.';
    res.status(400).json({ error: message });
  }
});

repositoriesRouter.post('/upload', async (req, res) => {
  try {
    const name =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : 'uploaded-codebase';

    let rawFiles: RawInputFile[] = [];
    if (typeof req.body?.zipBase64 === 'string' && req.body.zipBase64) {
      const buffer = Buffer.from(req.body.zipBase64, 'base64');
      rawFiles = extractZipEntries(new Uint8Array(buffer), false);
    } else if (Array.isArray(req.body?.files)) {
      rawFiles = req.body.files.filter(
        (f: unknown): f is RawInputFile =>
          Boolean(f) &&
          typeof (f as RawInputFile).path === 'string' &&
          typeof (f as RawInputFile).content === 'string',
      );
    } else {
      res.status(400).json({ error: 'Provide either uploaded source files or a .zip archive.' });
      return;
    }

    const result = await ingestFilesIntoStore({
      name,
      sourceType: 'upload',
      sourceRef: `upload://${name}`,
      defaultBranch: 'local',
      rawFiles,
    });
    res.status(201).json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Upload ingestion failed.';
    res.status(400).json({ error: message });
  }
});
