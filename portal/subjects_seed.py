#!/usr/bin/env python3
"""Seed the subject files (datasets/subjects/<slug>.json) from a short spec, and merge the
readings lawyers send through the issue form into them.

A subject (matéria) gathers the law of one subject across the codes and other acts. The first
list is made here, by rules anyone can rerun, and every entry says which rule produced it:

- section   the articles of a section of a code, found by its heading in DRE's structure;
- epigrafe  articles of a code whose heading contains one of the given words;
- cited     acts that those articles cite, found in DRE's catalog by number or by name;
- amended   acts in DRE's catalog that amended those articles (DRE's history notes); an act
            whose catalog designation is a State Budget law becomes a "norma do OE";
- title     acts whose catalog title or summary contains a keyword. Word matches are noisy
            ("renda" also finds electricity concession rents), so they are kept apart, in
            `related_by_title`, and never mixed with the rest.

A lawyer's confirmation turns an entry into `"source": "jurista"`; a withdrawal moves it to
`withdrawn`. Reseeding keeps both: it adds and drops only seed entries.

usage: python3 portal/subjects_seed.py [--db build/ptlaw.sqlite] [--as-of YYYY-MM-DD] [--check]
       python3 portal/subjects_seed.py apply ISSUE.md --by "Nome" --date YYYY-MM-DD [--act KEY] [--role ROLE]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(1, str(ROOT))
import build as core  # noqa: E402
from features.common import KINDS, NAMED, acts, fold, full_year  # noqa: E402

SUBJECTS = ROOT / "datasets" / "subjects"
GENERATOR = "portal/subjects_seed.py"

# The short specs. Section headings are matched whole (after folding case and accents);
# heading words and keywords are matched as whole words, singular or plural.
SPECS = [
    {
        "slug": "arrendamento-urbano",
        "title": "Arrendamento urbano",
        "scope": "O contrato de arrendamento de prédios urbanos, para habitação e para outros fins: celebração, renda, obras, transmissão, cessação e despejo, e as regras fiscais e processuais que lhe dizem respeito.",
        "sections": [{"code": "cc", "epigrafe": "Arrendamento de prédios urbanos"}],
        "epigrafes": [{"code": "cc", "words": ["arrendamento"]}, {"code": "cpc", "words": ["arrendada", "arrendado", "despejo"]}],
        "keywords": ["arrendamento urbano", "NRAU", "renda", "arrendatário", "senhorio", "despejo", "Balcão Nacional do Arrendamento"],
    },
    {
        "slug": "despedimento",
        "title": "Despedimento e cessação do contrato de trabalho",
        "scope": "A cessação do contrato de trabalho: caducidade, revogação, despedimento por facto imputável ao trabalhador, coletivo, por extinção do posto de trabalho e por inadaptação, resolução e denúncia pelo trabalhador, ilicitude e compensações.",
        "sections": [{"code": "ct", "epigrafe": "Cessação de contrato de trabalho"}],
        "epigrafes": [{"code": "ct", "words": ["despedimento"]}],
        "keywords": ["despedimento", "cessação do contrato de trabalho", "fundo de compensação do trabalho", "desemprego"],
    },
    {
        "slug": "irs-rendimentos-prediais",
        "title": "IRS: rendimentos prediais (categoria F)",
        "scope": "A tributação em IRS das rendas e outros rendimentos de prédios: o que são rendimentos da categoria F, como se determina o rendimento e que deduções se admitem.",
        "sections": [{"code": "cirs", "epigrafe": "Rendimentos prediais"}],
        "epigrafes": [{"code": "cirs", "words": ["categoria F"]}],
        "keywords": ["rendimentos prediais", "categoria F", "imposto sobre o rendimento das pessoas singulares", "IRS"],
    },
    {
        "slug": "processo-executivo",
        "title": "Processo executivo",
        "scope": "A ação executiva: títulos executivos, execução para pagamento de quantia certa, para entrega de coisa certa e para prestação de facto, penhora, oposição, venda e extinção da execução.",
        "sections": [{"code": "cpc", "epigrafe": "Do processo de execução"}],
        "epigrafes": [],
        "keywords": ["processo executivo", "ação executiva", "agente de execução", "execuções", "penhora", "título executivo", "injunção"],
    },
]

# Catalog types that are acts of personnel or administration (appointments, praise, notices):
# a keyword in their titles says nothing about the law of a subject.
NOT_NORMATIVE = {"aviso", "aviso-extrato", "despacho-extrato", "louvor", "louvor-extracto", "alvara-extrato", "edital", "deliberacao-extrato", "regulamento-extrato", "declaracao-extrato", "mapa-oficial"}
CITED = {"external_named", "not_ingested", "historical"}
BUDGET = re.compile(r"\borcamento do estado\b")

RULES = {
    "section": "artigos de {where}, na estrutura do texto consolidado do DRE",
    "epigrafe": "artigo do {code} com {words} na epígrafe",
    "cited": "citado por {n} {articles} desta matéria",
    "amended": "alterou {n} {articles} desta matéria (notas de alteração do DRE)",
    "budget": "lei do Orçamento do Estado que alterou {n} {articles} desta matéria",
    "title": "o título ou o sumário no catálogo do DRE contém {words}",
}


def words_pattern(words: list[str]) -> re.Pattern:
    """Whole words, folded, singular or plural ('renda' finds 'rendas', not 'rendimento')."""
    alts = "|".join(re.escape(fold(w)) + r"(?:s|es)?" for w in sorted(words, key=len, reverse=True))
    return re.compile(rf"(?<![a-z0-9])(?:{alts})(?![a-z0-9])")


def quoted(words: list[str]) -> str:
    items = [f"«{w}»" for w in words]
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " ou " + items[-1]


def plural(n: int, one: str, many: str) -> str:
    return one if n == 1 else many


def instrument_of(row: dict) -> str | None:
    """The pipeline's id for a catalog act: 'pt/lei/6/2006'."""
    if not row.get("numero") or not row.get("acronimo"):
        return None
    return f"pt/{row['acronimo']}/{full_year(row['numero']).lower()}"


def act_name(row: dict) -> str:
    return row.get("titulo") or row.get("designacao") or row["key"]


class Finder:
    """Acts of DRE's catalog from how the codes name them: by kind and number, or by name
    ('Código das Sociedades Comerciais', the part of the designation before ' - ')."""

    def __init__(self, c: core.Corpus):
        self.acts = acts(c)
        self.by_name: dict[str, list[dict]] = defaultdict(list)
        for row in c.catalog.values():
            for name in {(row.get("designacao") or "").split(" - ")[0], row.get("titulo") or ""}:
                if name.strip():
                    self.by_name[fold(name).strip()].append(row)

    def find(self, text: str | None) -> dict | None:
        row = self.acts.find(text)
        if row or not text:
            return row
        rows = self.by_name.get(fold(text).strip(), [])
        return rows[0] if len(rows) == 1 else None  # two acts of the same name: no guess


def number_key(text: str) -> str | None:
    """'Decreto-Lei n.º 26/99, de 28 de janeiro' -> 'decreto-lei 26/1999', for acts outside the catalog."""
    m = NAMED.search(text or "")
    if not m:
        return None
    tipo = next(t for k, t in KINDS if re.fullmatch(k, fold(m.group("kind")), re.I))
    return f"{tipo} {full_year(m.group('num')).lower()}"


def section_label(c: core.Corpus, p: dict) -> str:
    inst = c.instruments[p["instrument_id"]]
    return f"«{p['label']} · {core.clean_epigrafe(p['epigrafe'])}» do {core.code_name(inst)}"


def find_section(c: core.Corpus, code: str, epigrafe: str) -> dict:
    inst = c.by_slug.get(code)
    if not inst:
        raise SystemExit(f"subjects: no code {code!r} in the database")
    want = fold(epigrafe).strip()
    found = [p for p in c.provisions.values() if p["instrument_id"] == inst["id"] and p["kind"] in core.CONTAINERS and fold(core.clean_epigrafe(p["epigrafe"])).strip() == want]
    if len(found) != 1:
        raise SystemExit(f"subjects: {len(found)} sections of {code} headed {epigrafe!r}; the spec must name exactly one")
    return found[0]


def section_articles(c: core.Corpus, section_id: str) -> list[dict]:
    """The articles under a container, in document order (DRE nests a few added articles under
    the one they follow, so articles are walked too)."""
    out, stack = [], list(reversed(c.children.get(section_id, [])))
    while stack:
        pid = stack.pop()
        p = c.provisions[pid]
        if p["kind"] == "artigo":
            out.append(p)
        stack.extend(reversed([k for k in c.children.get(pid, []) if c.provisions[k]["kind"] in core.CONTAINERS | core.TRANSPARENT | {"artigo"}]))
    return sorted(out, key=lambda a: a["ord"])


def seed(c: core.Corpus, spec: dict) -> dict:
    """The seed entries of one subject, from the database alone."""
    sections, articles, members = [], [], []
    for s in spec["sections"]:
        p = find_section(c, s["code"], s["epigrafe"])
        arts = section_articles(c, p["id"])
        members += arts
        sections.append({
            "id": f"sec:{s['code']}:{p['id'].split('#', 1)[1]}",
            "code": s["code"], "section": p["id"], "label": p["label"], "epigrafe": core.clean_epigrafe(p["epigrafe"]),
            "provenance": {"source": "seed", "rule": "section", "detail": RULES["section"].format(where=section_label(c, p))},
        })
    inside = {a["id"] for a in members}
    for rule in spec["epigrafes"]:
        inst = c.by_slug[rule["code"]]
        pattern = words_pattern(rule["words"])
        for a in c.articles[inst["id"]]:
            if a["id"] in inside or a["body"] != inst["principal_body"] or not pattern.search(fold(core.clean_epigrafe(a["epigrafe"]))):
                continue
            inside.add(a["id"])
            members.append(a)
            articles.append({
                "id": f"art:{rule['code']}/{core.article_key(inst, a['id'])}",
                "code": rule["code"], "article": core.article_key(inst, a["id"]),
                "provenance": {"source": "seed", "rule": "epigrafe", "detail": RULES["epigrafe"].format(code=rule["code"].upper(), words=quoted(rule["words"]))},
            })

    finder = Finder(c)
    codes = {iid for iid in c.instruments}
    # Acts cited by the articles: by number (Acts.find) or by the name the text gives.
    cited: dict[str, dict] = {}
    for a in members:
        for ref in c.outgoing.get(a["id"], []):
            if ref["status"] not in CITED or (ref["target_instrument"] in codes):
                continue
            text = ref["target_instrument_text"] or ""
            row = finder.find(text) or finder.find(ref["quote"])
            if row and instrument_of(row) in codes:
                continue
            if row:
                ident, name, key, tipo = f"act:{row['tipo']}/{row['key']}", act_name(row), row["key"], row["tipo"]
            else:
                number = number_key(text) or number_key(ref["quote"])
                if not number:
                    continue  # "daquele diploma", a treaty, an act named only by a word: nothing to look up
                ident, name, key, tipo = f"cited:{number}", text or ref["quote"], None, None
            entry = cited.setdefault(ident, {"id": ident, "key": key, "tipo": tipo, "name": name, "articles": set(), "quote": core.plain(ref["quote"])})
            entry["articles"].add(a["id"])

    # Acts that amended the articles, from DRE's notes; only those DRE consolidates.
    amended: dict[str, dict] = {}
    for a in members:
        for note in c.amendments.get(a["id"], []):
            row = finder.acts.find(note["amending_title"])
            if not row or instrument_of(row) in codes:
                continue
            entry = amended.setdefault(f"act:{row['tipo']}/{row['key']}", {"row": row, "articles": set(), "dates": set()})
            entry["articles"].add(a["id"])
            when = core.published(note["amending_title"]) or note["effective_date"]
            if when:
                entry["dates"].add(when)

    acts_out = []
    for ident, e in cited.items():
        n = len(e["articles"])
        acts_out.append({
            "id": ident, "key": e["key"], "tipo": e["tipo"], "name": e["name"], "role": "citado",
            "provenance": {"source": "seed", "rule": "cited", "detail": RULES["cited"].format(n=n, articles=plural(n, "artigo", "artigos"))},
            "evidence": {"articles": sorted(e["articles"], key=lambda i: c.provisions[i]["ord"]), "quote": e["quote"]},
        })
    for ident, e in amended.items():
        if ident in cited:
            continue
        row, n = e["row"], len(e["articles"])
        budget = bool(BUDGET.search(fold(f"{row.get('designacao') or ''} {row.get('titulo') or ''}")))
        rule = "budget" if budget else "amended"
        acts_out.append({
            "id": ident, "key": row["key"], "tipo": row["tipo"], "name": act_name(row), "role": "norma do OE" if budget else "alteração",
            "provenance": {"source": "seed", "rule": rule, "detail": RULES[rule].format(n=n, articles=plural(n, "artigo", "artigos"))},
            "evidence": {"articles": sorted(e["articles"], key=lambda i: c.provisions[i]["ord"]), "dates": sorted(e["dates"])},
        })
    rank = {"cited": 0, "budget": 1, "amended": 2}
    acts_out.sort(key=lambda x: (rank[x["provenance"]["rule"]], -len(x["evidence"]["articles"]), x["name"]))

    # Keyword matches on the catalog, apart.
    taken = {x["id"] for x in acts_out}
    pattern = words_pattern(spec["keywords"])
    related = []
    for row in sorted(c.catalog.values(), key=lambda r: (r.get("data_publicacao") or "", r["key"]), reverse=True):
        ident = f"act:{row['tipo']}/{row['key']}"
        if ident in taken or row["tipo"] in NOT_NORMATIVE or instrument_of(row) in codes:
            continue
        hay = fold(f"{row.get('titulo') or ''} {row.get('designacao') or ''}")
        if not pattern.search(hay):
            continue
        hit = [w for w in spec["keywords"] if words_pattern([w]).search(hay)]
        related.append({
            "id": ident, "key": row["key"], "tipo": row["tipo"], "name": act_name(row), "matched": hit,
            "provenance": {"source": "seed", "rule": "title", "detail": RULES["title"].format(words=quoted(hit))},
        })

    return {
        "slug": spec["slug"], "title": spec["title"], "scope": spec["scope"], "as_of": c.as_of,
        "seed": {"generator": GENERATOR, "spec": {k: spec[k] for k in ("sections", "epigrafes", "keywords")}},
        "code_sections": sections, "code_articles": articles, "acts": acts_out,
        "related_by_title": related, "withdrawn": [],
    }


LISTS = ("code_sections", "code_articles", "acts", "related_by_title")


def merge(old: dict | None, fresh: dict) -> dict:
    """The fresh seed, keeping what lawyers did: their entries stay as they are, and an entry
    they withdrew is not brought back."""
    if not old:
        return fresh
    out = dict(fresh, withdrawn=old.get("withdrawn", []))
    gone = {w["id"] for w in out["withdrawn"]}
    # A lawyer may have moved an entry between lists (a word match confirmed as an act), so
    # their ids are kept out of every fresh list.
    mine = {name: [x for x in old.get(name, []) if x["provenance"]["source"] == "jurista"] for name in LISTS}
    keep = {x["id"] for xs in mine.values() for x in xs}
    for name in LISTS:
        out[name] = [x for x in fresh[name] if x["id"] not in keep and x["id"] not in gone] + mine[name]
    return out


def dump(subject: dict) -> str:
    return json.dumps(subject, ensure_ascii=False, indent=1) + "\n"


def write_all(c: core.Corpus, folder: Path = SUBJECTS, specs: list[dict] = SPECS, check: bool = False) -> list[Path]:
    """Write (or, with check, compare) every subject file. Returns the files that changed."""
    folder.mkdir(parents=True, exist_ok=True)
    changed = []
    for spec in specs:
        path = folder / f"{spec['slug']}.json"
        old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        text = dump(merge(old, seed(c, spec)))
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            changed.append(path)
            if not check:
                path.write_text(text, encoding="utf-8")
    return changed


# ---- contributions -------------------------------------------------------------------------

BLOCK = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.S)


def read_block(body: str) -> dict:
    """The machine-readable block of an issue made from one of the portal's forms."""
    from ptlaw import schema

    m = BLOCK.search(body)
    if not m:
        raise SystemExit("no JSON block in the issue body")
    data = json.loads(m.group(1))
    schema.check(data, "contribution")
    return data


def apply(subject: dict, data: dict, by: str, date: str, act: dict | None = None, role: str | None = None, note: str | None = None) -> dict:
    """A lawyer's reading, merged into a subject: confirm, withdraw, or add an act."""
    if data.get("subject") != subject["slug"]:
        raise SystemExit(f"the issue is about {data.get('subject')!r}, not {subject['slug']!r}")
    stamp = {"source": "jurista", "by": by, "date": date}
    if note:
        stamp["note"] = note
    kind = data["kind"]
    if kind in ("subject_confirm", "subject_withdraw"):
        for name in LISTS:
            for i, entry in enumerate(subject[name]):
                if entry["id"] != data.get("entry"):
                    continue
                if kind == "subject_withdraw":
                    del subject[name][i]
                    subject["withdrawn"].append({"id": entry["id"], "name": entry.get("name") or entry.get("epigrafe") or entry["id"], **stamp, "was": entry["provenance"]})
                    return subject
                entry = dict(entry, provenance={**stamp, "was": entry["provenance"]})
                if role and name == "acts":
                    entry["role"] = role
                if name == "related_by_title":
                    # Confirmed as part of the regime: it leaves the list of word matches.
                    del subject[name][i]
                    entry.pop("matched", None)
                    entry.setdefault("role", role or "outro")
                    subject["acts"].append(entry)
                else:
                    subject[name][i] = entry
                return subject
        raise SystemExit(f"no entry {data.get('entry')!r} in {subject['slug']}")
    if kind == "subject_add_act":
        if not act:
            raise SystemExit("--act KEY is needed: the act the reader named, as DRE's catalog keys it")
        ident = f"act:{act['tipo']}/{act['key']}"
        subject["related_by_title"] = [x for x in subject["related_by_title"] if x["id"] != ident]
        subject["withdrawn"] = [x for x in subject["withdrawn"] if x["id"] != ident]
        subject["acts"] = [x for x in subject["acts"] if x["id"] != ident]
        subject["acts"].append({"id": ident, "key": act["key"], "tipo": act["tipo"], "name": act_name(act), "role": role or "outro", "provenance": stamp, "evidence": {}})
        return subject
    raise SystemExit(f"a {kind} contribution is not a change to a subject; read it by hand")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("command", nargs="?", default="seed", choices=["seed", "apply"])
    parser.add_argument("issue", nargs="?", type=Path, help="apply: the issue body, saved to a file")
    parser.add_argument("--db", type=Path, default=ROOT / "build" / "ptlaw.sqlite")
    parser.add_argument("--as-of", default="2026-12-10")
    parser.add_argument("--check", action="store_true", help="seed: fail if a committed file differs from a fresh seed")
    parser.add_argument("--by", help="apply: the name the reading is recorded under")
    parser.add_argument("--date", help="apply: YYYY-MM-DD")
    parser.add_argument("--act", help="apply: catalog key of the act the reader suggested")
    parser.add_argument("--role", help="apply: the act's role (regime geral, regulamentação, norma do OE, …)")
    parser.add_argument("--note", help="apply: a line from the reading")
    args = parser.parse_args()
    if not args.db.exists():
        raise SystemExit(f"{args.db} not found: run `make import references` first")
    c = core.Corpus(args.db, args.as_of)
    if args.command == "seed":
        changed = write_all(c, check=args.check)
        for path in changed:
            print(f"{'differs' if args.check else 'wrote'}: {path.relative_to(ROOT)}")
        if args.check and changed:
            raise SystemExit(1)
        return
    if not (args.issue and args.by and args.date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.date)):
        raise SystemExit("apply needs ISSUE, --by and --date YYYY-MM-DD")
    data = read_block(args.issue.read_text(encoding="utf-8"))
    path = SUBJECTS / f"{data.get('subject')}.json"
    if not path.exists():
        raise SystemExit(f"no subject file {path}")
    act = None
    if args.act:
        act = next((r for r in c.catalog.values() if r["key"] == args.act), None)
        if not act:
            raise SystemExit(f"no act {args.act!r} in DRE's catalog")
    subject = apply(json.loads(path.read_text(encoding="utf-8")), data, args.by, args.date, act, args.role, args.note)
    path.write_text(dump(subject), encoding="utf-8")
    print(f"updated {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
