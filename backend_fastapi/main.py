"""
CodeLens Python FastAPI Server.
Run locally with:
    uvicorn backend_fastapi.main:app --reload --port 8000
"""

from __future__ import annotations

import base64
import io
import json
import re
import uuid
import zipfile
from typing import Any

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend_fastapi.rag import (
    chunk_file,
    detect_language,
    embed_batch,
    get_conn,
    get_genai_client,
    hybrid_retrieve,
    init_db,
    should_include_path,
    utc_now,
)

load_dotenv()

app = FastAPI(title="CodeLens FastAPI Backend", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def startup() -> None:
    init_db()


class GitHubIngestRequest(BaseModel):
    url: str


class UploadedFileItem(BaseModel):
    path: str
    content: str


class UploadIngestRequest(BaseModel):
    name: str = "uploaded-codebase"
    files: list[UploadedFileItem] | None = None
    zipBase64: str | None = None


class ChatRequest(BaseModel):
    repoId: str
    question: str
    threadId: str | None = None


def _extract_endpoints(files: list[dict[str, str]]) -> list[dict[str, Any]]:
    endpoints: list[dict[str, Any]] = []
    for f in files:
        lines = f["content"].splitlines()
        for idx, line in enumerate(lines):
            m = re.search(r"@(?:app|router)\.(get|post|put|patch|delete)\(\s*['\"]([^'\"]+)['\"]", line, re.I)
            if m:
                endpoints.append({
                    "method": m.group(1).upper(),
                    "path": m.group(2),
                    "filePath": f["path"],
                    "line": idx + 1,
                    "handler": "handler",
                    "framework": "FastAPI",
                })
            m_js = re.search(r"\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['\"`]([^'\"`]+)['\"`]", line, re.I)
            if m_js:
                endpoints.append({
                    "method": m_js.group(1).upper(),
                    "path": m_js.group(2),
                    "filePath": f["path"],
                    "line": idx + 1,
                    "handler": "handler",
                    "framework": "Express",
                })
    return endpoints[:120]


def _extract_dependencies(files: list[dict[str, str]]) -> list[dict[str, str]]:
    deps: list[dict[str, str]] = []
    for f in files:
        name = f["path"].rsplit("/", 1)[-1]
        if name == "requirements.txt":
            for raw in f["content"].splitlines():
                line = raw.split("#", 1)[0].strip()
                if not line or line.startswith("-"):
                    continue
                m = re.match(r"^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*([=<>!~].+)?$", line)
                if m:
                    deps.append({
                        "name": m.group(1),
                        "version": (m.group(2) or "latest").strip(),
                        "ecosystem": "PyPI",
                        "scope": "runtime",
                        "sourceFile": f["path"],
                    })
        elif name == "package.json":
            try:
                pkg = json.loads(f["content"])
                for scope_key, scope_name in (("dependencies", "runtime"), ("devDependencies", "dev")):
                    for pkg_name, ver in (pkg.get(scope_key) or {}).items():
                        deps.append({
                            "name": pkg_name,
                            "version": str(ver),
                            "ecosystem": "npm",
                            "scope": scope_name,
                            "sourceFile": f["path"],
                        })
            except json.JSONDecodeError:
                pass
    return deps[:150]


def _map_repo_row(r: Any) -> dict[str, Any]:
    return {
        "id": r["id"],
        "name": r["name"],
        "sourceType": r["source_type"],
        "sourceRef": r["source_ref"],
        "defaultBranch": r["default_branch"],
        "fileCount": r["file_count"],
        "chunkCount": r["chunk_count"],
        "totalLines": r["total_lines"],
        "languages": json.loads(r["languages_json"]),
        "endpoints": json.loads(r["endpoints_json"]),
        "dependencies": json.loads(r["dependencies_json"]),
        "summary": r["summary"],
        "createdAt": r["created_at"],
    }


def _persist_repository(
    name: str,
    source_type: str,
    source_ref: str,
    branch: str,
    raw_files: list[dict[str, str]],
) -> dict[str, Any]:
    repo_id = str(uuid.uuid4())
    files_to_save: list[dict[str, Any]] = []
    chunks_to_save: list[dict[str, Any]] = []
    languages: dict[str, int] = {}
    total_lines = 0

    for item in raw_files[:180]:
        rel_path = item["path"].replace("\\", "/").lstrip("/")
        content = item["content"]
        size_bytes = len(content.encode("utf-8"))
        if not should_include_path(rel_path, size_bytes):
            continue
        lang = detect_language(rel_path)
        line_count = len(content.splitlines())
        total_lines += line_count
        languages[lang] = languages.get(lang, 0) + 1
        file_id = str(uuid.uuid4())
        files_to_save.append({
            "id": file_id,
            "path": rel_path,
            "language": lang,
            "line_count": line_count,
            "size_bytes": size_bytes,
            "content": content,
        })
        chunks_to_save.extend(chunk_file(repo_id, file_id, rel_path, lang, content))

    if not files_to_save:
        raise HTTPException(status_code=400, detail="No supported source files found to index.")

    endpoints = _extract_endpoints(files_to_save)
    dependencies = _extract_dependencies(files_to_save)
    warning: str | None = None
    try:
        embeddings = embed_batch([f"File: {c['file_path']}\n{c['content']}" for c in chunks_to_save])
    except Exception as exc:
        embeddings = [None] * len(chunks_to_save)
        warning = f"Vector embedding skipped ({exc}); using lexical FTS5 search."

    now = utc_now()
    summary = (
        f"{name} indexes {len(files_to_save)} source files, "
        f"{len(endpoints)} detected routes, and {len(dependencies)} dependencies."
    )

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO repositories (
                id, name, source_type, source_ref, default_branch,
                file_count, chunk_count, total_lines, languages_json,
                endpoints_json, dependencies_json, summary, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                repo_id, name, source_type, source_ref, branch,
                len(files_to_save), len(chunks_to_save), total_lines,
                json.dumps(languages), json.dumps(endpoints),
                json.dumps(dependencies), summary, now,
            ),
        )
        for f in files_to_save:
            conn.execute(
                "INSERT INTO files (id, repo_id, path, language, line_count, size_bytes, content) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (f["id"], repo_id, f["path"], f["language"], f["line_count"], f["size_bytes"], f["content"]),
            )
        for c, emb in zip(chunks_to_save, embeddings):
            conn.execute(
                """
                INSERT INTO chunks (id, repo_id, file_id, file_path, symbol_name, language, start_line, end_line, content, embedding_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    c["id"], repo_id, c["file_id"], c["file_path"], c["symbol_name"],
                    c["language"], c["start_line"], c["end_line"], c["content"],
                    json.dumps(emb) if emb else None,
                ),
            )
            conn.execute(
                "INSERT INTO chunks_fts (chunk_id, repo_id, file_path, symbol_name, content) VALUES (?, ?, ?, ?, ?)",
                (c["id"], repo_id, c["file_path"], c["symbol_name"] or "", c["content"]),
            )

    payload: dict[str, Any] = {
        "repository": {
            "id": repo_id,
            "name": name,
            "sourceType": source_type,
            "sourceRef": source_ref,
            "defaultBranch": branch,
            "fileCount": len(files_to_save),
            "chunkCount": len(chunks_to_save),
            "totalLines": total_lines,
            "languages": languages,
            "endpoints": endpoints,
            "dependencies": dependencies,
            "summary": summary,
            "createdAt": now,
        }
    }
    if warning:
        payload["warning"] = warning
    return payload


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "codelens-fastapi"}


@app.get("/api/repositories")
def list_repositories() -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM repositories ORDER BY created_at DESC").fetchall()
    return {"repositories": [_map_repo_row(r) for r in rows]}


@app.get("/api/repositories/{repo_id}")
def get_repository(repo_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        repo = conn.execute("SELECT * FROM repositories WHERE id = ?", (repo_id,)).fetchone()
        if not repo:
            raise HTTPException(status_code=404, detail="Repository not found.")
        files = conn.execute(
            "SELECT id, repo_id, path, language, line_count, size_bytes FROM files WHERE repo_id = ? ORDER BY path ASC",
            (repo_id,),
        ).fetchall()
        threads = conn.execute(
            "SELECT id, repo_id, title, created_at, updated_at FROM threads WHERE repo_id = ? ORDER BY updated_at DESC",
            (repo_id,),
        ).fetchall()

    return {
        "repository": _map_repo_row(repo),
        "files": [
            {
                "id": f["id"],
                "repoId": f["repo_id"],
                "path": f["path"],
                "language": f["language"],
                "lineCount": f["line_count"],
                "sizeBytes": f["size_bytes"],
            }
            for f in files
        ],
        "threads": [
            {
                "id": t["id"],
                "repoId": t["repo_id"],
                "title": t["title"],
                "lastInteractionId": None,
                "createdAt": t["created_at"],
                "updatedAt": t["updated_at"],
            }
            for t in threads
        ],
    }


@app.delete("/api/repositories/{repo_id}")
def delete_repository(repo_id: str) -> dict[str, bool]:
    with get_conn() as conn:
        conn.execute("DELETE FROM chunks_fts WHERE repo_id = ?", (repo_id,))
        res = conn.execute("DELETE FROM repositories WHERE id = ?", (repo_id,))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="Repository not found.")
    return {"ok": True}


@app.post("/api/repositories/sample", status_code=201)
def ingest_sample() -> dict[str, Any]:
    sample_files = [
        {
            "path": "README.md",
            "content": "# Pulse Billing Service\n\nFastAPI + SQLite subscription billing and idempotent Stripe webhook service.\n",
        },
        {
            "path": "requirements.txt",
            "content": "fastapi==0.115.6\nuvicorn[standard]==0.32.1\npydantic==2.10.3\n",
        },
        {
            "path": "app/main.py",
            "content": (
                "from fastapi import FastAPI\n"
                "app = FastAPI(title='Pulse Billing Service')\n\n"
                "@app.get('/health')\n"
                "def health():\n"
                "    return {'status': 'ok'}\n\n"
                "@app.post('/v1/billing/webhooks/stripe')\n"
                "def stripe_webhook():\n"
                "    return {'status': 'processed'}\n"
            ),
        },
    ]
    return _persist_repository(
        "pulse-billing-service",
        "sample",
        "sample://pulse-billing-service",
        "main",
        sample_files,
    )


@app.post("/api/repositories/github", status_code=201)
async def ingest_github(body: GitHubIngestRequest) -> dict[str, Any]:
    match = re.search(r"github\.com/([^/]+)/([^/]+)", body.url.strip().rstrip("/"))
    if not match:
        raise HTTPException(status_code=400, detail="Provide a valid https://github.com/owner/repo URL.")
    owner, repo = match.group(1), match.group(2).removesuffix(".git")
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "CodeLens-FastAPI"}

    async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
        meta_resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}", headers=headers)
        branch = meta_resp.json().get("default_branch", "main") if meta_resp.status_code == 200 else "main"
        zip_resp = await client.get(f"https://api.github.com/repos/{owner}/{repo}/zipball/{branch}", headers=headers)
        if zip_resp.status_code != 200:
            raise HTTPException(status_code=400, detail=f"Failed to fetch archive (HTTP {zip_resp.status_code}).")

    raw_files: list[dict[str, str]] = []
    with zipfile.ZipFile(io.BytesIO(zip_resp.content)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            rel = info.filename.split("/", 1)[1] if "/" in info.filename else info.filename
            data = zf.read(info.filename)
            if b"\x00" in data[:2048]:
                continue
            raw_files.append({"path": rel, "content": data.decode("utf-8", errors="ignore")})

    return _persist_repository(f"{owner}/{repo}", "github", f"https://github.com/{owner}/{repo}", branch, raw_files)


@app.post("/api/repositories/upload", status_code=201)
def ingest_upload(body: UploadIngestRequest) -> dict[str, Any]:
    raw_files: list[dict[str, str]] = []
    if body.zipBase64:
        raw_bytes = base64.b64decode(body.zipBase64)
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                data = zf.read(info.filename)
                if b"\x00" in data[:2048]:
                    continue
                raw_files.append({"path": info.filename, "content": data.decode("utf-8", errors="ignore")})
    elif body.files:
        raw_files = [{"path": f.path, "content": f.content} for f in body.files]
    else:
        raise HTTPException(status_code=400, detail="Provide uploaded source files or a .zip archive.")

    return _persist_repository(body.name, "upload", f"upload://{body.name}", "local", raw_files)


@app.get("/api/repositories/{repo_id}/file")
def get_file(repo_id: str, path: str = Query(...)) -> dict[str, Any]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id, repo_id, path, language, line_count, size_bytes, content FROM files WHERE repo_id = ? AND path = ?",
            (repo_id, path),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="File not found.")
    return {
        "file": {
            "id": row["id"],
            "repoId": row["repo_id"],
            "path": row["path"],
            "language": row["language"],
            "lineCount": row["line_count"],
            "sizeBytes": row["size_bytes"],
            "content": row["content"],
        }
    }


@app.get("/api/repositories/{repo_id}/threads")
def list_threads(repo_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, repo_id, title, created_at, updated_at FROM threads WHERE repo_id = ? ORDER BY updated_at DESC",
            (repo_id,),
        ).fetchall()
    return {
        "threads": [
            {
                "id": t["id"],
                "repoId": t["repo_id"],
                "title": t["title"],
                "lastInteractionId": None,
                "createdAt": t["created_at"],
                "updatedAt": t["updated_at"],
            }
            for t in rows
        ]
    }


@app.get("/api/threads/{thread_id}/messages")
def list_messages(thread_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        thread = conn.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
        if not thread:
            raise HTTPException(status_code=404, detail="Thread not found.")
        msgs = conn.execute(
            "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC",
            (thread_id,),
        ).fetchall()
    return {
        "thread": {
            "id": thread["id"],
            "repoId": thread["repo_id"],
            "title": thread["title"],
            "createdAt": thread["created_at"],
            "updatedAt": thread["updated_at"],
        },
        "messages": [
            {
                "id": m["id"],
                "threadId": m["thread_id"],
                "repoId": m["repo_id"],
                "role": m["role"],
                "content": m["content"],
                "citations": json.loads(m["citations_json"]),
                "retrievedChunks": [],
                "createdAt": m["created_at"],
            }
            for m in msgs
        ],
    }


@app.delete("/api/threads/{thread_id}")
def remove_thread(thread_id: str) -> dict[str, bool]:
    with get_conn() as conn:
        res = conn.execute("DELETE FROM threads WHERE id = ?", (thread_id,))
        if res.rowcount == 0:
            raise HTTPException(status_code=404, detail="Thread not found.")
    return {"ok": True}


@app.post("/api/chat")
def chat(body: ChatRequest) -> StreamingResponse:
    with get_conn() as conn:
        repo = conn.execute("SELECT * FROM repositories WHERE id = ?", (body.repoId,)).fetchone()
        if not repo:
            raise HTTPException(status_code=404, detail="Repository not found.")

        thread_id = body.threadId
        now = utc_now()
        if not thread_id or not conn.execute("SELECT 1 FROM threads WHERE id = ?", (thread_id,)).fetchone():
            thread_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO threads (id, repo_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (thread_id, body.repoId, body.question[:64], now, now),
            )
        conn.execute(
            "INSERT INTO messages (id, thread_id, repo_id, role, content, citations_json, created_at) VALUES (?, ?, ?, 'user', ?, '[]', ?)",
            (str(uuid.uuid4()), thread_id, body.repoId, body.question, now),
        )

    chunks = hybrid_retrieve(body.repoId, body.question, top_k=8)
    context_text = "\n\n".join(
        f"### {c['filePath']}:{c['startLine']}-{c['endLine']}\n```{c['language'].lower()}\n{c['content']}\n```"
        for c in chunks
    )

    def event_stream():
        yield f"event: meta\ndata: {json.dumps({'threadId': thread_id, 'retrievedChunks': chunks})}\n\n"
        try:
            client = get_genai_client()
            prompt = f"RETRIEVED CODE CONTEXT:\n{context_text}\n\nUSER QUESTION:\n{body.question}"
            stream = client.interactions.create(
                model="gemini-4-hydrogen",
                input=prompt,
                system_instruction=(
                    f"You are CodeLens, a Principal Software Architect analyzing '{repo['name']}'. "
                    "Cite every claim inline as [path/to/file.ext:startLine-endLine]. Never fabricate symbols."
                ),
                stream=True,
                store=False,
            )
            full_text = ""
            for event in stream:
                if getattr(event, "event_type", None) == "step.delta" and getattr(event.delta, "type", None) == "text":
                    delta = event.delta.text or ""
                    if delta:
                        full_text += delta
                        yield f"event: delta\ndata: {json.dumps({'text': delta})}\n\n"

            msg_id = str(uuid.uuid4())
            with get_conn() as conn:
                conn.execute(
                    "INSERT INTO messages (id, thread_id, repo_id, role, content, citations_json, created_at) VALUES (?, ?, ?, 'assistant', ?, '[]', ?)",
                    (msg_id, thread_id, body.repoId, full_text, utc_now()),
                )
            yield f"event: done\ndata: {json.dumps({'threadId': thread_id, 'messageId': msg_id, 'citations': [], 'retrievedChunks': chunks})}\n\n"
        except Exception as exc:
            yield f"event: error\ndata: {json.dumps({'error': str(exc)})}\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")
