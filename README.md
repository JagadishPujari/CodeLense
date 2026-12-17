# CodeLens

CodeLens is a conversational code documentation assistant. Point it at a public GitHub repository, upload a local project folder or `.zip` archive, or load the built-in sample microservice, and ask questions about how the codebase works, where specific behavior lives, what HTTP routes exist, and which dependencies it relies on.

Every answer streams in real time and cites exact `[file:startLine-endLine]` locations that jump directly to the highlighted source lines in the side-by-side inspector.

---

## Architecture

```text
React Workspace (Vite + TypeScript + Tailwind)
  ├── Sidebar: repositories, persistent conversation threads, live file filter
  ├── ChatPanel: streaming Markdown answers with clickable inline citations
  └── InspectorPane: line-highlighted source viewer, route table, dependency list, chunk scores
         │
         ▼  REST + SSE (/api/*)
Backend API (Python FastAPI in backend_fastapi/  |  Node Express in server.ts)
  ├── Ingestion: GitHub zipball / local upload / sample -> ignore filters & text detection
  ├── Analyzer: symbol-boundary chunking, static route extraction, manifest parsing
  ├── Hybrid Retriever: SQLite FTS5 BM25 + vector cosine similarity -> Reciprocal Rank Fusion
  └── Storage: SQLite WAL database (repositories, files, chunks, threads, messages)
```

Both backend implementations expose the same REST and Server-Sent Events contract:
- `backend_fastapi/` provides the Python FastAPI + `sqlite3` FTS5 + `uvicorn` backend.
- `server.ts` + `server/` provides an equivalent Node.js Express + `better-sqlite3` backend that also serves Vite in single-process development.

---

## Design Decisions & Trade-Offs

### 1. Hybrid Retrieval (FTS5 BM25 + Dense Embeddings) via Reciprocal Rank Fusion
Pure vector search struggles when engineers ask about exact function names, HTTP paths, or environment variables (`verify_stripe_signature`, `/v1/billing/checkout`, `X-API-Key`). Pure keyword search misses conceptual questions ("how do we prevent duplicate webhook processing?").

CodeLens indexes every chunk in both a SQLite `FTS5` virtual table and a normalized embedding vector (`gemini-embedding-2`), then merges both ranked lists with Reciprocal Rank Fusion (`1 / (40 + rank)`). If embeddings are unavailable or fail during ingestion, the system degrades cleanly to lexical + symbol-name matching rather than blocking ingestion.

### 2. Symbol-Boundary Chunking with Exact Line Tracking
Fixed character windows cut functions in half and make citations hard to verify. Instead, the chunker scans for top-level structural boundaries (`function`, `class`, `interface`, `def`, `@router.*`, Markdown headings), targets 65–95 lines per chunk with a 6-line overlap, and stores exact 1-indexed `startLine` and `endLine` bounds.

**Trade-off:** Regex boundary detection is fast and zero-dependency across TypeScript, Python, Go, and Markdown, though it will not understand deeply nested scopes the way a language-specific Tree-sitter grammar would.

### 3. Embedded SQLite Over a Separate Vector Database
Repositories, raw files, chunks, embeddings, and chat threads live in a single WAL-mode SQLite file. Deleting a repository cascades cleanly across files, chunks, and FTS rows in one transaction with zero external services to run.

**Scale boundary:** In-process cosine scoring over JSON-encoded vectors is sub-10ms up to roughly 25k–50k chunks. Beyond that, migrating the vector column to `sqlite-vec` or `pgvector` HNSW indexes requires changing only the retrieval query function.

### 4. Zipball Ingestion Over Per-File GitHub API Calls
Fetching a repository via GitHub's `/zipball/{branch}` endpoint consumes a single HTTP request and avoids exhausting unauthenticated rate limits (60 req/hr) that recursive Contents API crawls hit on medium-sized repos.

### 5. Retrieval Transparency
Rather than hiding context selection behind a black-box chat window, the **Context** tab in the inspector displays the exact chunks passed to the model alongside their vector, lexical, and fused RRF scores so reviewers can verify whether an answer is grounded or retrieval missed a file.

---

## Local Setup

### Prerequisites
- Node.js 22+
- Python 3.11+ (if running the FastAPI backend)
- A `GEMINI_API_KEY` set in `.env` (see `.env.example`)

### Option 1: Python FastAPI Backend + React Frontend
```bash
# Terminal 1: FastAPI API server on :8000
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend_fastapi/requirements.txt
uvicorn backend_fastapi.main:app --reload --port 8000

# Terminal 2: React dev server proxying /api -> :8000
npm install
VITE_API_TARGET=http://localhost:8000 npx vite --port 3000
```

### Option 2: Unified Node.js Express + React Server
```bash
npm install
npm run dev
# Runs on http://localhost:3000
```

---

## Testing

```bash
# TypeScript unit tests (chunking, route/dependency parsing, citation validation)
npm test

# Type-checking & production bundle
npm run lint
npm run build

# Python FastAPI RAG unit tests
python3 -m unittest discover backend_fastapi/tests
```

---

## What I Would Improve Next

1. **Tree-sitter AST & Import Graph Expansion:** Parse imports and symbol references so retrieving `routes/billing.py` automatically pulls referenced helpers from `webhooks.py` and `store.py`.
2. **Incremental Hash-Based Re-Indexing:** Store per-file SHA-256 digests so re-ingesting an updated branch only re-chunks and re-embeds modified files.
3. **Citation & Retrieval Evaluation Harness:** Maintain a benchmark suite of repositories with ground-truth Q&A pairs to measure Recall@K and citation accuracy whenever chunk sizes or RRF weights change.
4. **Private Repository Access:** Add GitHub App / OAuth token support so private repositories can be indexed without exposing credentials to the browser.
