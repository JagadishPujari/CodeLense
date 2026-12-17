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

export type InspectorTab = 'source' | 'endpoints' | 'dependencies' | 'context';
