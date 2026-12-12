#!/usr/bin/env python3
"""A local MCP server over stdio: the same three tools as the hosted one (portal/worker),
read from the pipeline's database. For people who want their assistant to work offline,
or who do not want their questions to touch any server but their own.

    python3 portal/mcp_server.py [--db build/ptlaw.sqlite]

Claude Desktop, in claude_desktop_config.json:
    {"mcpServers": {"portugalean": {"command": "python3", "args": ["/path/to/portal/mcp_server.py"]}}}
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build import ALIASES, LINKED, ROOT, Corpus, article_key, clean_epigrafe, fix_label, plain, unit_anchor  # noqa: E402

PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
MAX_BATCH = 20
TOOLS = [
    {
        "name": "search_law",
        "description": "Find articles of the Portuguese codes in portugalean by number (\"1937 CC\", \"art. 463 do Código do Trabalho\") or by words of the heading (\"arrendamento\").",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "code": {"type": "string"}}, "required": ["query"]},
    },
    {
        "name": "get_article",
        "description": "The text of one article as in force on the snapshot date, with its status, units, the provisions it cites and those that cite it.",
        "inputSchema": {"type": "object", "properties": {"code": {"type": "string"}, "article": {"type": "string"}}, "required": ["code", "article"]},
    },
    {
        "name": "check_citation",
        "description": "Whether a citation exists and is in force: code, article, and optionally número and alínea.",
        "inputSchema": {"type": "object", "properties": {"code": {"type": "string"}, "article": {"type": "string"}, "numero": {"type": "string"}, "alinea": {"type": "string"}}, "required": ["code", "article"]},
    },
]


def fold(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFD", text or "") if unicodedata.category(ch) != "Mn").lower()


class Law:
    def __init__(self, db: Path, as_of: str):
        self.c = Corpus(db, as_of)
        self.aliases = sorted(((fold(a), s) for s, names in ALIASES.items() if s in self.c.by_slug for a in names), key=lambda x: -len(x[0]))
        self.index = {}
        for slug in self.c.slugs:
            inst = self.c.by_slug[slug]
            for a in self.c.articles[inst["id"]]:
                if a["body"] == inst["principal_body"]:
                    self.index[(slug, article_key(inst, a["id"]))] = a

    def code(self, value: str | None) -> str | None:
        value = fold(value or "").strip()
        if value in self.c.by_slug:
            return value
        return next((s for a, s in self.aliases if a == value), None)

    @staticmethod
    def key(value: str) -> str:
        m = re.match(r"^(?:art(?:igo)?\.?\s*)?(\d{1,4})\s*\.?\s*[º°o]?\s*(?:-\s*([a-z]{1,2}))?$", str(value).strip(), re.I)
        return m.group(1) + ("-" + m.group(2).upper() if m.group(2) else "") if m else str(value).strip()

    def summary(self, slug: str, a: dict) -> dict:
        return {"code": slug, "article": article_key(self.c.by_slug[slug], a["id"]), "label": fix_label(a["label"]), "epigrafe": clean_epigrafe(a["epigrafe"]), "status": a["status"]}

    def search_law(self, query: str, code: str | None = None) -> list[dict]:
        s = " " + fold(str(query)[:300]) + " "
        s = re.sub(r"(\d)\.(\d{3})(?!\d)", r"\1\2", s)  # 1.069 -> 1069
        slug = self.code(code)
        if not slug:
            for alias, sl in self.aliases:
                pattern = r"(^|[^a-z0-9])" + re.escape(alias) + r"(?=$|[^a-z0-9])"
                if re.search(pattern, s):
                    slug, s = sl, re.sub(pattern, " ", s, count=1)
                    break
        # "n.º 2 do artigo 1074.º": the number after "artigo" is the article; else the first one.
        m = re.search(r"art(?:igo)?s?\.?\s*º?\s*(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])", s) or re.search(r"(?:^|[^a-z0-9])(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])", s)
        if m:
            key = m.group(1) + ("-" + m.group(2).upper() if m.group(2) else "")
            hits = [(sl, a) for (sl, k), a in self.index.items() if k == key and (not slug or sl == slug)]
        else:
            words = [w for w in re.sub(r"\b(do|da|de|dos|das|o|a|e|os|as|um|uma|que|para|com|por|no|na)\b", " ", s).split() if len(w) > 2]
            scored = []
            for (sl, k), a in self.index.items():
                if slug and sl != slug:
                    continue
                text = fold(f"{a['label']} {a['epigrafe'] or ''}")
                n = sum(w in text for w in words)
                if n:
                    scored.append((-n, a["status"] != "in_force", sl, a))
            hits = [(sl, a) for _, _, sl, a in sorted(scored, key=lambda x: x[:2])]
        return [self.summary(sl, a) for sl, a in hits[:15]]

    def get_article(self, code: str, article: str) -> dict:
        slug = self.code(code)
        a = self.index.get((slug, self.key(article))) if slug else None
        if not a:
            return {"error": f"Não existe: artigo {article} ({code})."}
        c = self.c
        cites = [{"quote": r["quote"], "target": c.label(r["target_id"]), "status": r["status"]} for r in c.outgoing.get(a["id"], []) if r["status"] in LINKED and c.article_of(r["target_id"])]
        cited = [c.label(r["source_id"]) for r in c.citations_of(a["id"])]
        return {
            **self.summary(slug, a), "id": a["id"], "version_date": a["version_date"], "text": plain(a["text"] or ""),
            "units": {unit_anchor(u["id"], a["id"]): u["status"] for u in c.units.get(a["id"], [])},
            "cites": cites[:40], "cited_by": cited[:30], "cited_by_count": len(cited),
        }

    def check_citation(self, code: str, article: str, numero: str | None = None, alinea: str | None = None) -> dict:
        found = self.get_article(code, article)
        if "error" in found:
            return {"exists": False, "why": "o artigo não existe neste código"}
        numero = re.sub(r"\.?\s*º$", "", str(numero or "").strip())
        al = str(alinea or "").lower().strip().strip(")")
        anchor = f"n-{numero}-al-{al}" if numero and al else f"n-{numero}" if numero else f"al-{al}" if al else ""
        if anchor and anchor not in found["units"]:
            return {"exists": False, "why": "o artigo existe mas não tem esta divisão", "article_status": found["status"]}
        status = found["status"] if found["status"] != "in_force" or not anchor else found["units"][anchor]
        return {"exists": True, "status": status, "version_date": found["version_date"], "label": found["label"]}


class ToolError(Exception):
    pass


def call_tool(law: Law, name, args) -> dict | list:
    tool = next((t for t in TOOLS if t["name"] == name), None)
    if not tool:
        raise ToolError(f"unknown tool {str(name)[:40]}")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise ToolError("arguments must be an object")
    props = tool["inputSchema"]["properties"]
    for key in tool["inputSchema"]["required"]:
        if args.get(key) is None or isinstance(args[key], (dict, list)):
            raise ToolError(f"missing argument {key}")
    clean = {k: str(v) for k, v in args.items() if k in props and v is not None and not isinstance(v, (dict, list))}
    return getattr(law, name)(**clean)


def handle(law: Law, msg) -> dict | None:
    invalid = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "invalid request"}}
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
        return invalid
    if "id" not in msg:
        return None  # a notification
    if isinstance(msg["id"], bool) or not isinstance(msg["id"], (str, int, float)):
        return invalid
    reply = lambda result: {"jsonrpc": "2.0", "id": msg["id"], "result": result}  # noqa: E731
    fail = lambda code, message: {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": code, "message": message}}  # noqa: E731
    method, params = msg["method"], msg.get("params") if isinstance(msg.get("params"), dict) else {}
    if method == "initialize":
        asked = params.get("protocolVersion")
        return reply({"protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0], "capabilities": {"tools": {}}, "serverInfo": {"name": "portugalean", "version": "0.2.0"}})
    if method == "ping":
        return reply({})
    if method == "tools/list":
        return reply({"tools": TOOLS})
    if method == "tools/call":
        try:
            result = call_tool(law, params.get("name"), params.get("arguments"))
        except ToolError as err:
            return fail(-32602, str(err))
        except Exception:  # noqa: BLE001 - a broken call must not stop the server
            return reply({"content": [{"type": "text", "text": "a ferramenta falhou"}], "isError": True})
        return reply({"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}], "isError": isinstance(result, dict) and "error" in result})
    return fail(-32601, f"method not found: {method[:60]}")


def respond(law: Law, line: str) -> str | None:
    try:
        msg = json.loads(line)
    except (json.JSONDecodeError, RecursionError):
        return json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}})
    if isinstance(msg, list) and not 0 < len(msg) <= MAX_BATCH:
        return json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "empty batch" if not msg else f"at most {MAX_BATCH} messages"}})
    out = [r for r in (handle(law, m) for m in (msg if isinstance(msg, list) else [msg])) if r]
    return json.dumps(out if isinstance(msg, list) else out[0], ensure_ascii=False) if out else None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--db", type=Path, default=ROOT / "build" / "ptlaw.sqlite")
    parser.add_argument("--as-of", default="2026-12-10")
    args = parser.parse_args()
    if not args.db.exists():
        sys.exit(f"{args.db} not found: run `make import references` first")
    law = Law(args.db, args.as_of)
    for line in sys.stdin:
        if not line.strip():
            continue
        out = respond(law, line)
        if out:
            print(out, flush=True)


if __name__ == "__main__":
    main()
