import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chunkFileContent,
  detectLanguage,
  extractDependencies,
  extractEndpoints,
  shouldIncludePath,
} from '../server/analyzer.ts';
import { parseGitHubUrl } from '../server/github.ts';
import { extractCitationsFromText } from '../server/routes/chat.ts';

test('shouldIncludePath filters lockfiles, vendor dirs, and oversized files', () => {
  assert.equal(shouldIncludePath('src/app.ts', 1200), true);
  assert.equal(shouldIncludePath('node_modules/react/index.js', 500), false);
  assert.equal(shouldIncludePath('package-lock.json', 5000), false);
  assert.equal(shouldIncludePath('assets/logo.png', 1024), false);
  assert.equal(shouldIncludePath('src/huge.ts', 500_000), false);
  assert.equal(shouldIncludePath('src/empty.ts', 0), false);
});

test('detectLanguage resolves common source and config extensions', () => {
  assert.equal(detectLanguage('app/main.py'), 'Python');
  assert.equal(detectLanguage('src/App.tsx'), 'TSX');
  assert.equal(detectLanguage('Dockerfile'), 'Docker');
  assert.equal(detectLanguage('.env.example'), 'Env');
});

test('chunkFileContent preserves 1-indexed line bounds and detects symbol boundaries', () => {
  const lines = [
    'import { Request, Response } from "express";',
    '',
    ...Array.from({ length: 24 }, (_, idx) => `const helper${idx} = ${idx};`),
    'export function verifySignature(payload: string): boolean {',
    '  return payload.length > 0;',
    '}',
  ];
  const content = lines.join('\n');
  const chunks = chunkFileContent(
    'repo-1',
    {
      id: 'file-1',
      repoId: 'repo-1',
      path: 'server/auth.ts',
      language: 'TypeScript',
      lineCount: lines.length,
      sizeBytes: content.length,
    },
    content,
  );

  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].startLine, 1);
  assert.equal(chunks[1].symbolName, 'verifySignature');
  assert.equal(chunks[1].endLine, lines.length);
});

test('extractEndpoints discovers Express and FastAPI HTTP routes', () => {
  const endpoints = extractEndpoints([
    {
      path: 'server/routes.ts',
      language: 'TypeScript',
      content: `app.get('/api/health', healthCheck);\nrouter.post('/api/items', createItem);`,
    },
    {
      path: 'app/api.py',
      language: 'Python',
      content: `@router.post("/v1/webhooks")\nasync def receive_webhook():\n    return {"ok": True}`,
    },
  ]);

  assert.equal(endpoints.length, 3);
  assert.deepEqual(endpoints[0], {
    method: 'GET',
    path: '/api/health',
    filePath: 'server/routes.ts',
    line: 1,
    handler: 'healthCheck',
    framework: 'Express',
  });
  assert.equal(endpoints[2].handler, 'receive_webhook');
  assert.equal(endpoints[2].framework, 'FastAPI');
});

test('extractDependencies parses package.json and requirements.txt manifests', () => {
  const deps = extractDependencies([
    {
      path: 'package.json',
      content: JSON.stringify({
        dependencies: { express: '^4.21.2' },
        devDependencies: { typescript: '^5.8.0' },
      }),
    },
    {
      path: 'requirements.txt',
      content: 'fastapi==0.115.6\n# comment\nuvicorn[standard]>=0.32.0',
    },
  ]);

  assert.equal(deps.length, 4);
  assert.equal(deps[0].ecosystem, 'npm');
  assert.equal(deps[1].scope, 'dev');
  assert.equal(deps[2].name, 'fastapi');
  assert.equal(deps[2].ecosystem, 'PyPI');
});

test('parseGitHubUrl handles full URLs, branches, and owner/repo shorthand', () => {
  assert.deepEqual(parseGitHubUrl('tiangolo/fastapi'), {
    owner: 'tiangolo',
    repo: 'fastapi',
  });
  assert.deepEqual(parseGitHubUrl('https://github.com/expressjs/express/tree/4.x'), {
    owner: 'expressjs',
    repo: 'express',
    branch: '4.x',
  });
  assert.throws(() => parseGitHubUrl('https://gitlab.com/org/repo'));
});

test('extractCitationsFromText validates cited paths against indexed repository files', () => {
  const valid = new Set(['app/webhooks.py', 'app/store.py']);
  const text =
    'Signatures are checked in [app/webhooks.py:10-24] and deduplicated in [app/store.py:55], ignoring [fake/file.py:1-5].';
  const citations = extractCitationsFromText(text, valid);

  assert.equal(citations.length, 2);
  assert.deepEqual(citations[0], { filePath: 'app/webhooks.py', startLine: 10, endLine: 24 });
  assert.deepEqual(citations[1], { filePath: 'app/store.py', startLine: 55, endLine: 55 });
});
