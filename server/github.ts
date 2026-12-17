import { unzipSync, strFromU8 } from 'fflate';
import { isProbablyText, shouldIncludePath, type RawInputFile } from './analyzer.ts';

export interface ParsedGitHubRef {
  owner: string;
  repo: string;
  branch?: string;
}

export function parseGitHubUrl(input: string): ParsedGitHubRef {
  const trimmed = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shortMatch) {
    return { owner: shortMatch[1], repo: shortMatch[2] };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Enter a valid GitHub repository URL (e.g. https://github.com/owner/repo) or owner/repo.');
  }

  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
    throw new Error('Only github.com repository URLs are supported.');
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 2) {
    throw new Error('GitHub URL must include both owner and repository name.');
  }

  const owner = segments[0];
  const repo = segments[1];
  let branch: string | undefined;
  if (segments[2] === 'tree' && segments[3]) {
    branch = segments.slice(3).join('/');
  }
  return { owner, repo, branch };
}

export async function fetchGitHubRepository(
  rawUrl: string,
): Promise<{ name: string; defaultBranch: string; sourceRef: string; files: RawInputFile[] }> {
  const ref = parseGitHubUrl(rawUrl);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'CodeLens-Code-Assistant',
  };

  let defaultBranch = ref.branch || 'main';
  if (!ref.branch) {
    const metaResp = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}`, {
      headers,
    });
    if (metaResp.status === 404) {
      throw new Error(`Repository "${ref.owner}/${ref.repo}" was not found or is private.`);
    }
    if (metaResp.status === 403) {
      throw new Error('GitHub API rate limit reached. Try uploading a local folder or .zip archive instead.');
    }
    if (metaResp.ok) {
      const meta = (await metaResp.json()) as { default_branch?: string };
      if (meta.default_branch) {
        defaultBranch = meta.default_branch;
      }
    }
  }

  const zipUrl = `https://api.github.com/repos/${ref.owner}/${ref.repo}/zipball/${encodeURIComponent(defaultBranch)}`;
  const zipResp = await fetch(zipUrl, { headers, redirect: 'follow' });
  if (!zipResp.ok) {
    throw new Error(
      `Unable to download repository archive (HTTP ${zipResp.status}). Verify the repository is public and branch "${defaultBranch}" exists.`,
    );
  }

  const arrayBuffer = await zipResp.arrayBuffer();
  const files = extractZipEntries(new Uint8Array(arrayBuffer), true);

  if (files.length === 0) {
    throw new Error('No indexable source or documentation files were found in this repository.');
  }

  return {
    name: `${ref.owner}/${ref.repo}`,
    defaultBranch,
    sourceRef: `https://github.com/${ref.owner}/${ref.repo}`,
    files,
  };
}

export function extractZipEntries(
  zipBytes: Uint8Array,
  stripTopFolder = false,
): RawInputFile[] {
  const unzipped = unzipSync(zipBytes);
  const entries = Object.entries(unzipped);
  const files: RawInputFile[] = [];

  for (const [rawPath, bytes] of entries) {
    if (!bytes || bytes.length === 0) continue;
    if (rawPath.endsWith('/')) continue;

    let cleanPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (stripTopFolder) {
      const slashIdx = cleanPath.indexOf('/');
      if (slashIdx !== -1) {
        cleanPath = cleanPath.slice(slashIdx + 1);
      }
    }

    if (!cleanPath || !shouldIncludePath(cleanPath, bytes.length)) continue;
    if (!isProbablyText(bytes)) continue;

    const content = strFromU8(bytes);
    files.push({ path: cleanPath, content });
    if (files.length >= 180) break;
  }

  return files;
}
