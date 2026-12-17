"""
CodeLens Python FastAPI RAG Engine & SQLite Store.
Mirrors the live TypeScript Express server's hybrid retrieval, symbol-aware
chunking, and SQLite FTS5 + vector cosine similarity architecture.
"""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DB_PATH = DATA_DIR / "codelens_fastapi.db"

IGNORED_DIRS = {
    "node_modules", ".git", "dist", "build", ".next", "__pycache__",
    ".venv", "venv", "coverage", "target", "vendor",
}
IGNORED_FILES = {
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "uv.lock",
}
EXT_LANG = {
    ".ts": "TypeScript", ".tsx": "TSX", ".js": "JavaScript", ".jsx": "JSX",
    ".py": "Python", ".md": "Markdown", ".json": "JSON", ".yaml": "YAML",
    ".yml": "YAML", ".toml": "TOML", ".sql": "SQL", ".go": "Go", ".rs": "Rust",
}


def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with get_conn() as conn:
        conn.executescript(
            """
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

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
                repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
                path TEXT NOT NULL,
                language TEXT NOT NULL,
                line_count INTEGER NOT NULL,
                size_bytes INTEGER NOT NULL,
                content TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chunks (
                id TEXT PRIMARY KEY,
                repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
                file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
                file_path TEXT NOT NULL,
                symbol_name TEXT,
                language TEXT NOT NULL,
                start_line INTEGER NOT NULL,
                end_line INTEGER NOT NULL,
                content TEXT NOT NULL,
                embedding_json TEXT
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                chunk_id UNINDEXED,
                repo_id UNINDEXED,
                file_path,
                symbol_name,
                content
            );

            CREATE TABLE IF NOT EXISTS threads (
                id TEXT PRIMARY KEY,
                repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                repo_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                citations_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL
            );
            """
        )


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def get_genai_client() -> Any:
    from google import genai

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY environment variable is required.")
    return genai.Client(api_key=api_key)


def detect_language(path: str) -> str:
    ext = Path(path).suffix.lower()
    return EXT_LANG.get(ext, "Text")


def should_include_path(path: str, size_bytes: int) -> bool:
    if size_bytes == 0 or size_bytes > 240_000:
        return False
    parts = Path(path).parts
    if any(part in IGNORED_DIRS for part in parts[:-1]):
        return False
    if Path(path).name in IGNORED_FILES:
        return False
    return True


def detect_symbol(line: str, language: str) -> Optional[str]:
    stripped = line.strip()
    if language in ("TypeScript", "TSX", "JavaScript", "JSX"):
        m = re.match(r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z_$][\w$]*)", stripped)
        if m:
            return m.group(1)
    elif language == "Python":
        m = re.match(r"^(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)", stripped)
        if m:
            return m.group(1)
        m = re.match(r"^@(?:app|router)\.(get|post|put|patch|delete)\(\s*['\"]([^'\"]+)", stripped)
        if m:
            return f"{m.group(1).upper()} {m.group(2)}"
    elif language == "Markdown":
        m = re.match(r"^#{1,3}\s+(.+)", stripped)
        if m:
            return m.group(1)[:60]
    return None


def chunk_file(repo_id: str, file_id: str, file_path: str, language: str, content: str) -> list[dict]:
    lines = content.splitlines()
    chunks: list[dict] = []
    start = 0
    symbol = None
    char_count = 0

    for i, line in enumerate(lines):
        char_count += len(line) + 1
        line_count = i - start + 1
        sym = detect_symbol(line, language)
        if sym and line_count >= 22 and i > start:
            chunks.append({
                "id": str(uuid.uuid4()),
                "repo_id": repo_id,
                "file_id": file_id,
                "file_path": file_path,
                "symbol_name": symbol,
                "language": language,
                "start_line": start + 1,
                "end_line": i,
                "content": "\n".join(lines[start:i]),
            })
            start = i
            char_count = len(line) + 1
            symbol = sym
        elif sym and not symbol:
            symbol = sym
        elif line_count >= 90 or (line_count >= 65 and char_count >= 2800):
            chunks.append({
                "id": str(uuid.uuid4()),
                "repo_id": repo_id,
                "file_id": file_id,
                "file_path": file_path,
                "symbol_name": symbol,
                "language": language,
                "start_line": start + 1,
                "end_line": i + 1,
                "content": "\n".join(lines[start : i + 1]),
            })
            start = max(start + 1, i - 5)
            char_count = sum(len(l) + 1 for l in lines[start : i + 1])
            symbol = detect_symbol(lines[start], language) if start < len(lines) else None

    if start < len(lines):
        chunks.append({
            "id": str(uuid.uuid4()),
            "repo_id": repo_id,
            "file_id": file_id,
            "file_path": file_path,
            "symbol_name": symbol,
            "language": language,
            "start_line": start + 1,
            "end_line": len(lines),
            "content": "\n".join(lines[start:]),
        })
    return chunks


def normalize_vec(values: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in values))
    return [v / norm for v in values] if norm else values


def embed_batch(texts: List[str]) -> List[Optional[List[float]]]:
    if not texts or not os.environ.get("GEMINI_API_KEY"):
        return [None] * len(texts)
    client = get_genai_client()
    vectors: List[Optional[List[float]]] = []
    for i in range(0, len(texts), 20):
        batch = [t[:4000] for t in texts[i : i + 20]]
        resp = client.models.embed_content(model="gemini-embedding-2", contents=batch)
        for item in resp.embeddings or []:
            vectors.append(normalize_vec(list(item.values)) if item.values else None)
    return vectors


def cosine_sim(a: list[float], b: list[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    return sum(x * y for x, y in zip(a, b))


def hybrid_retrieve(repo_id: str, query: str, top_k: int = 8) -> List[Dict[str, Any]]:
    query_vec: Optional[List[float]] = None
    try:
        vecs = embed_batch([query])
        query_vec = vecs[0]
    except Exception:
        query_vec = None

    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, file_path, symbol_name, language, start_line, end_line, content, embedding_json FROM chunks WHERE repo_id = ?",
            (repo_id,),
        ).fetchall()

        if not rows:
            return []

        by_id = {r["id"]: dict(r) for r in rows}
        vec_ranked: List[Tuple[str, float]] = []
        if query_vec:
            for r in rows:
                if r["embedding_json"]:
                    emb = json.loads(r["embedding_json"])
                    vec_ranked.append((r["id"], cosine_sim(query_vec, emb)))
            vec_ranked.sort(key=lambda x: x[1], reverse=True)

        tokens = [t for t in re.findall(r"[A-Za-z0-9_./-]{2,}", query.lower())][:10]
        fts_ranked: List[Tuple[str, float]] = []
        if tokens:
            fts_expr = " OR ".join(f'"{t}"' for t in dict.fromkeys(tokens))
            try:
                fts_rows = conn.execute(
                    "SELECT chunk_id, bm25(chunks_fts) AS score FROM chunks_fts WHERE repo_id = ? AND chunks_fts MATCH ? ORDER BY score ASC LIMIT 30",
                    (repo_id, fts_expr),
                ).fetchall()
                fts_ranked = [(r["chunk_id"], max(0.0, -r["score"])) for r in fts_rows]
            except sqlite3.OperationalError:
                pass

    rrf: dict[str, float] = {}
    vec_scores = {cid: score for cid, score in vec_ranked}
    lex_scores = {cid: score for cid, score in fts_ranked}
    for idx, (cid, _) in enumerate(vec_ranked):
        rrf[cid] = rrf.get(cid, 0.0) + 1.0 / (40 + idx + 1)
    for idx, (cid, _) in enumerate(fts_ranked):
        rrf[cid] = rrf.get(cid, 0.0) + 1.0 / (40 + idx + 1)

    if not rrf:
        for r in rows[:top_k]:
            rrf[r["id"]] = 0.01

    top_ids = [cid for cid, _ in sorted(rrf.items(), key=lambda x: x[1], reverse=True)[:top_k]]
    return [
        {
            "id": cid,
            "filePath": by_id[cid]["file_path"],
            "symbolName": by_id[cid]["symbol_name"],
            "language": by_id[cid]["language"],
            "startLine": by_id[cid]["start_line"],
            "endLine": by_id[cid]["end_line"],
            "content": by_id[cid]["content"],
            "vectorScore": round(vec_scores.get(cid, 0.0), 4),
            "lexicalScore": round(lex_scores.get(cid, 0.0), 4),
            "rrfScore": round(rrf.get(cid, 0.0), 4),
        }
        for cid in top_ids
    ]


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()
