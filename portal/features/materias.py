"""Subject pages (matérias): the law of one subject gathered in one place, across the codes
and the acts outside them. A lawyer's first need: not one article, but the regime.

Each page reads a committed file, datasets/subjects/<slug>.json (schemas/subject.schema.json),
seeded by portal/subjects_seed.py and corrected by lawyers. The file names sections and
articles of the codes and acts of DRE's catalog; everything else on the page (the articles
of a section, the state of an act, the citations between them, what changed) is read from
the database and the committed reports at build time, so the page follows the data.

Every entry shows where it came from: a seed rule, in words, or a lawyer's name and date.
Acts found only by words in their titles are listed apart, as possibly related."""

from __future__ import annotations

import datetime as dt
import json
from collections import defaultdict
from pathlib import Path

import build as core
import features as F
import subjects_seed as seeding
from features import contribute
from features.common import Acts

SUBJECTS: Path = seeding.SUBJECTS  # tests point this elsewhere
GRAPH_JS = core.HERE / "assets" / "graph.js"
MAX_NODES = 200  # the graph component lays out up to about this many nodes in the browser
EDGE = {"resolved": "ok", "resolved_suspended": "ok", "resolved_revoked": "revoked", "target_missing": "missing"}
ROLE_ORDER = ["regime geral", "regulamentação", "regime transitório", "citado", "outro", "norma do OE", "alteração"]
PT_ROLE = {"citado": "citado nos artigos", "alteração": "alterou artigos"}

F.nav("materias/index.html", "Matérias", order=10)
F.tool("materias/index.html", "Matérias", "O regime de um assunto: os artigos dos códigos e os diplomas avulsos, num só sítio", 10, group="Ler")
# The graph component belongs to another feature; without it the page shows the list alone,
# and no script is asked for that is not there.
if GRAPH_JS.exists():
    F.script("graph.js", ("materia",))


def load_subjects(folder: Path | None = None) -> list[dict]:
    folder = folder or SUBJECTS
    if not folder.exists():
        return []
    return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(folder.glob("*.json"))]


# ---- what an entry means in the database ---------------------------------------------------

class Regime:
    """One subject, resolved against the corpus."""

    def __init__(self, c, subject: dict):
        self.c, self.s = c, subject
        self.groups: list[dict] = []  # {"entry", "title", "articles": [...], "found": bool}
        self.members: dict[str, dict] = {}  # article id -> group title
        for entry in subject["code_sections"]:
            section = self._section(entry)
            arts = seeding.section_articles(c, section["id"]) if section else []
            inst = c.by_slug.get(entry["code"])
            title = f"{core.code_name(inst) if inst else entry['code'].upper()} · {entry['label']} · {entry['epigrafe']}"
            self.groups.append({"entry": entry, "title": title, "articles": arts, "found": bool(section)})
            for a in arts:
                self.members.setdefault(a["id"], entry["epigrafe"])
        self.singles: list[tuple[dict, dict | None]] = []
        for entry in subject["code_articles"]:
            a = self._article(entry)
            self.singles.append((entry, a))
            if a:
                self.members.setdefault(a["id"], "Outros artigos")

    def _section(self, entry: dict) -> dict | None:
        p = self.c.provisions.get(entry["section"])
        if p:
            return p
        # The id changes only if DRE renumbers its fragments; the heading finds it again.
        try:
            return seeding.find_section(self.c, entry["code"], entry["epigrafe"])
        except SystemExit:
            return None

    def _article(self, entry: dict) -> dict | None:
        inst = self.c.by_slug.get(entry["code"])
        if not inst:
            return None
        p = self.c.provisions.get(f"{inst['id']}#b{inst['principal_body']}/art-{entry['article']}")
        return p if p and p["kind"] == "artigo" else None

    def acts_by_role(self) -> list[dict]:
        # Stable: within a role, the file's order (the seed puts the best-evidenced first).
        return sorted(self.s["acts"], key=lambda a: ROLE_ORDER.index(a["role"]) if a["role"] in ROLE_ORDER else 4)

    def entries(self) -> list[dict]:
        return [*self.s["code_sections"], *self.s["code_articles"], *self.s["acts"]]

    def confirmed(self) -> int:
        return sum(1 for x in self.entries() if x["provenance"]["source"] == "jurista")


def repealed(c) -> tuple[dict[str, dict], dict[str, dict]]:
    """Acts the whole-corpus report lists as repealed and still cited (by catalog key), and
    repeals published but not yet in effect (by instrument id)."""
    report = c.full_report or {}
    gone = {r["url"].rstrip("/").rsplit("/", 1)[-1]: r for r in report.get("repealed_acts_still_cited", []) if r.get("url")}
    pending = {r["instrument"]: r for r in report.get("pending_repeals", [])}
    return gone, pending


def act_state(c, entry: dict) -> tuple[str, str]:
    """(words, tone) for an act: in DRE's consolidated catalog, or not; repealed and still cited."""
    row = c.catalog.get(entry.get("key") or "")
    if not row:
        return "não consolidado no DRE — confirme se está em vigor", "warn"
    gone, pending = repealed(c)
    if row["key"] in gone:
        return "revogado, ainda citado", "bad"
    later = pending.get(seeding.instrument_of(row) or "")
    if later:
        return f"revogação com efeitos a {core.day(later['takes_effect'])}", "warn"
    return "no catálogo consolidado do DRE", "ok"


# ---- pieces of the page --------------------------------------------------------------------

def provenance(p: dict) -> str:
    if p["source"] == "jurista":
        note = f" — {core.e(p['note'])}" if p.get("note") else ""
        return f'<span class="by-jurist">Confirmado por {core.e(p["by"])}, {core.e(core.day(p["date"]))}</span>{note}'
    return f'<span class="by-seed">Automático:</span> {core.e(p["detail"])}'


def entry_name(entry: dict) -> str:
    if entry["id"].startswith("sec:"):
        return f"{entry['label']} · {entry['epigrafe']} ({entry['code'].upper()})"
    if entry["id"].startswith("art:"):
        return f"{core.fix_label('Artigo ' + entry['article'])} · {entry['code'].upper()}"
    return entry.get("name") or entry["id"]


def entry_actions(c, subject: dict, entry: dict, confirm: bool = True) -> str:
    links = []
    if confirm and entry["provenance"]["source"] == "seed":
        links.append(f'<a href="{core.e(contribute.subject_link(c, subject, "subject_confirm", entry, entry_name(entry)))}" target="_blank" rel="noopener">confirmar</a>')
    links.append(f'<a href="{core.e(contribute.subject_link(c, subject, "subject_withdraw", entry, entry_name(entry)))}" target="_blank" rel="noopener">retirar</a>')
    return f'<span class="do">{" · ".join(links)}</span>'


def article_item(c, a: dict, base: str, extra: str = "") -> str:
    gone = " gone" if a["status"] != "in_force" else ""
    return f'<li class="art{gone}"><a href="{c.url(a["id"], base)}">{core.e(core.fix_label(a["label"]))}</a> <span>{core.e(core.clean_epigrafe(a["epigrafe"]))}</span>{extra}</li>'


def span_of(arts: list[dict]) -> str:
    """'52 artigos, 1064.º a 1113.º'."""
    if not arts:
        return "nenhum artigo"
    first, last = (core.fix_label(a["label"]).replace("Artigo ", "") for a in (arts[0], arts[-1]))
    n = len(arts)
    return f"{core.count(n)} {'artigo' if n == 1 else 'artigos'}" + (f", {first} a {last}" if n > 1 else f", {first}")


def codes_block(c, r: Regime, base: str) -> str:
    parts = []
    for g in r.groups:
        entry = g["entry"]
        head = f"""<div class="ent-head"><h3>{core.e(g['title'])}</h3>
  <p class="prov">{provenance(entry['provenance'])} {entry_actions(c, r.s, entry)}</p></div>"""
        if not g["found"]:
            parts.append(f'<div class="group">{head}<p class="meta">Esta secção não está nesta base de dados.</p></div>')
            continue
        items = "".join(article_item(c, a, base) for a in g["articles"])
        revoked = sum(1 for a in g["articles"] if a["status"] != "in_force")
        summary = span_of(g["articles"]) + (f" · {revoked} revogados" if revoked else "")
        # Long sections fold, so the acts and the graph stay within reach.
        is_open = " open" if len(g["articles"]) <= 30 else ""
        parts.append(f'<div class="group">{head}<details class="arts"{is_open}><summary>{core.e(summary)}</summary><ol class="toc">{items}</ol></details></div>')
    if r.singles:
        # One line per rule, then its articles: the same reason is not repeated per article.
        by_reason: dict[str, list] = defaultdict(list)
        for entry, a in r.singles:
            by_reason[provenance(entry["provenance"])].append((entry, a))
        blocks = []
        for reason, pairs in by_reason.items():
            rows = []
            for entry, a in pairs:
                acts_ = entry_actions(c, r.s, entry)
                rows.append(article_item(c, a, base, acts_) if a else f'<li class="art gone"><span>{core.e(entry_name(entry))}: não está nesta base de dados</span>{acts_}</li>')
            blocks.append(f'<p class="prov">{reason}</p><ol class="toc singles">{"".join(rows)}</ol>')
        parts.append(f'<div class="group"><div class="ent-head"><h3>Outros artigos</h3></div>{"".join(blocks)}</div>')
    n = len(r.members)
    return f'<section aria-labelledby="m-codes"><h2 id="m-codes">Nos códigos <span class="n">{core.count(n)}</span></h2>{"".join(parts)}</section>'


def act_row(c, r: Regime, entry: dict, base: str) -> str:
    row = c.catalog.get(entry.get("key") or "")
    name = core.e(entry["name"])
    link = f'<a href="{core.e(Acts.url(row))}">{name}</a>' if row else name
    summary = (row or {}).get("designacao") or ""
    state, tone = act_state(c, entry)
    role = PT_ROLE.get(entry["role"], entry["role"])
    evidence = entry.get("evidence") or {}
    where = ""
    if evidence.get("articles"):
        shown = [i for i in evidence["articles"] if i in c.provisions][:8]
        more = len(evidence["articles"]) - len(shown)
        where = ("No artigo " if len(evidence["articles"]) == 1 else "Nos artigos ") + ", ".join(f'<a href="{c.url(i, base)}">{core.e(c.label(i, with_code=False).replace("Artigo ", ""))}</a>' for i in shown) + (f" e mais {more}" if more > 0 else "")
    return f"""<li>
  <div class="act-line">{link} <span class="chip {tone}">{core.e(state)}</span> <span class="role">{core.e(role)}</span></div>
  {f'<p class="sum">{core.e(summary)}</p>' if summary else ""}
  {f'<p class="prov">{where}</p>' if where else ""}
  <p class="prov">{provenance(entry['provenance'])} {entry_actions(c, r.s, entry)}</p>
</li>"""


def acts_block(c, r: Regime, base: str) -> str:
    acts = r.acts_by_role()
    regime = [a for a in acts if a["role"] not in ("norma do OE", "alteração")]
    budget = [a for a in acts if a["role"] == "norma do OE"]
    amending = [a for a in acts if a["role"] == "alteração"]

    def listing(items: list[dict]) -> str:
        return f'<ul class="plain acts-list">{"".join(act_row(c, r, a, base) for a in items)}</ul>'

    out = ['<section aria-labelledby="m-acts"><h2 id="m-acts">Diplomas <span class="n">' + core.count(len(acts)) + "</span></h2>"]
    out.append('<h3>Citados por estes artigos ou indicados por juristas</h3>')
    out.append(listing(regime) if regime else '<p class="meta empty">Nenhum ainda. Os artigos acima não citam outros diplomas pelo número ou pelo nome, e nenhum jurista indicou um.</p>')
    out.append('<h3>Normas do Orçamento do Estado</h3>')
    out.append(listing(budget) if budget else '<p class="meta empty">Nenhuma encontrada: uma lei do Orçamento só aparece aqui quando alterou estes artigos ou quando um jurista a indica. As normas avulsas dessas leis aparecerão quando o seu texto estiver carregado.</p>')
    if amending:
        out.append('<h3>Diplomas que alteraram estes artigos</h3><p class="meta">Contêm muitas vezes normas transitórias e normas avulsas do regime. Só os que o DRE consolida; os outros estão no histórico de cada artigo.</p>')
        out.append(listing(amending))
    out.append("</section>")
    return "".join(out)


def related_block(c, r: Regime) -> str:
    rel = r.s["related_by_title"]
    words = r.s["seed"]["spec"]["keywords"]
    if not rel:
        return ""
    rows = []
    for entry in rel:
        row = c.catalog.get(entry["key"])
        link = f'<a href="{core.e(Acts.url(row))}">{core.e(entry["name"])}</a>' if row else core.e(entry["name"])
        summary = (row or {}).get("designacao") or ""
        confirm = f'<a href="{core.e(contribute.subject_link(c, r.s, "subject_confirm", entry, entry["name"]))}" target="_blank" rel="noopener">é desta matéria</a>'
        rows.append(f"""<li><div class="act-line">{link} <span class="role">{core.e(", ".join(entry["matched"]))}</span></div>
  {f'<p class="sum">{core.e(summary)}</p>' if summary else ""}<p class="prov"><span class="do">{confirm}</span></p></li>""")
    return f"""<section aria-labelledby="m-rel"><h2 id="m-rel">Possivelmente relacionados (por título) <span class="n">{core.count(len(rel))}</span></h2>
  <p class="meta">Diplomas cujo título ou sumário no catálogo do DRE contém {core.e(seeding.quoted(words))}. A palavra não basta: muitos não são desta matéria. Não fazem parte da lista acima até um jurista os confirmar.</p>
  <details class="rel"><summary>Ver {"o" if len(rel) == 1 else "os"} {core.count(len(rel))}</summary><ul class="plain acts-list">{"".join(rows)}</ul></details>
</section>"""


def node_id(c, article_id: str) -> str:
    inst = c.inst(article_id)
    return f"{inst['slug']}/{core.article_key(inst, article_id)}"


def short_label(c, article_id: str) -> str:
    inst = c.inst(article_id)
    label = core.fix_label(c.provisions[article_id]["label"] or "").replace("Artigo ", "")
    note = c.body_note(article_id)
    return f"{inst['slug'].upper()} {label}" + (" (aprov.)" if note else "")


def graph_data(c, r: Regime) -> tuple[dict, list[tuple[str, str, str]]]:
    """The subject's citations in the graph contract, and the ones crossing its border (for
    the list beside it). Articles of the subject with no citation in or out are left out of
    the drawing; they are all in the list of articles above."""
    edges: dict[tuple[str, str], dict] = {}
    outside: dict[str, int] = defaultdict(int)

    def add(src: str, dst: str, status: str):
        key = (src, dst)
        if key in edges:
            edges[key]["n"] += 1
            if status != "ok":
                edges[key]["status"] = status
        else:
            edges[key] = {"source": src, "target": dst, "status": status, "n": 1}

    for aid in r.members:
        for ref in c.outgoing.get(aid, []):
            target = c.article_of(ref["target_id"])
            if ref["status"] not in EDGE or not target or target == aid:
                continue
            add(aid, target, EDGE[ref["status"]])
            if target not in r.members:
                outside[target] += 1
        for ref in c.citations_of(aid):
            src = ref["source_article_id"]
            if src not in r.members and src != aid:
                add(src, aid, EDGE[ref["status"]])
                outside[src] += 1

    # Acts: the citing articles of acts the subject lists with that evidence.
    gone, _ = repealed(c)
    act_nodes, act_edges = [], []
    for entry in r.s["acts"]:
        cites = [i for i in (entry.get("evidence") or {}).get("articles", []) if i in r.members] if entry["role"] == "citado" else []
        if not cites:
            continue
        row = c.catalog.get(entry.get("key") or "")
        ident = "act/" + entry["id"].split(":", 1)[1]
        bad = bool(row and row["key"] in gone)
        act_nodes.append({"id": ident, "label": entry["name"], "sub": (row or {}).get("designacao") or "", "href": Acts.url(row) if row else "",
                          "kind": "act", "code": "", "status": "revoked" if bad else "outside", "group": "Diplomas"})
        act_edges += [{"source": a, "target": ident, "status": "revoked" if bad else "ok", "n": 1} for a in cites]

    linked = {x for e in edges.values() for x in (e["source"], e["target"])} | {e["source"] for e in act_edges}
    inner = [a for a in r.members if a in linked]
    # Outside neighbours, most connected first, while there is room.
    room = max(0, MAX_NODES - len(inner) - len(act_nodes))
    neighbours = sorted(outside, key=lambda a: (-outside[a], c.provisions[a]["instrument_id"], c.provisions[a]["ord"]))[:room]
    keep = set(inner) | set(neighbours)
    if len(inner) > MAX_NODES:
        keep = set(inner[:MAX_NODES])

    def node(aid: str) -> dict:
        p = c.provisions[aid]
        inst = c.inst(aid)
        return {"id": node_id(c, aid), "label": short_label(c, aid), "sub": core.clean_epigrafe(p["epigrafe"]),
                "href": c.url(aid, ""), "kind": "article", "code": inst["slug"],
                "status": "in_force" if p["status"] != "revoked" else "revoked",
                "group": r.members.get(aid, "Fora desta matéria")}

    nodes = [node(a) for a in r.members if a in keep] + [node(a) for a in neighbours if a in keep and a not in r.members]
    out_edges = [dict(e, source=node_id(c, e["source"]), target=node_id(c, e["target"])) for e in edges.values() if e["source"] in keep and e["target"] in keep]
    out_edges += [dict(e, source=node_id(c, e["source"])) for e in act_edges if e["source"] in keep]
    crossing = [(s, t, e["status"]) for (s, t), e in edges.items() if (s in r.members) != (t in r.members)]
    return {"nodes": nodes + act_nodes, "edges": out_edges}, crossing


def graph_block(c, r: Regime, slug: str, crossing: list[tuple[str, str, str]], drawn: int, base: str) -> str:
    out_ = [(s, t, st) for s, t, st in crossing if s in r.members]
    in_ = [(s, t, st) for s, t, st in crossing if t in r.members]

    def rows(pairs: list[tuple[str, str, str]]) -> str:
        # One line per citing article, its targets after the arrow: the list stays short.
        by_source: dict[str, list[tuple[str, str]]] = defaultdict(list)
        for s, t, st in pairs:
            by_source[s].append((t, st))
        place = lambda a: (c.provisions[a]["instrument_id"], c.provisions[a]["ord"])  # noqa: E731
        items = []
        for s in sorted(by_source, key=place)[:60]:
            targets = []
            for t, st in sorted(by_source[s], key=lambda x: place(x[0])):
                flag = f' <span class="chip bad">{"revogado" if st == "revoked" else "não existe"}</span>' if st != "ok" else ""
                targets.append(f'<a href="{c.url(t, base)}">{core.e(short_label(c, t))}</a>{flag}')
            items.append(f'<li><a href="{c.url(s, base)}">{core.e(short_label(c, s))}</a> → {", ".join(targets)}</li>')
        more = len(by_source) - 60
        return "".join(items) + (f'<li class="meta">e mais {more}</li>' if more > 0 else "")

    listing = ""
    if out_:
        listing += f'<h3>Remetem para fora desta matéria <span class="n">{core.count(len(out_))}</span></h3><ul class="plain pairs">{rows(out_)}</ul>'
    if in_:
        listing += f'<h3>Citados de fora desta matéria <span class="n">{core.count(len(in_))}</span></h3><ul class="plain pairs">{rows(in_)}</ul>'
    if not listing:
        listing = '<p class="meta">Nenhuma remissão atravessa os limites desta matéria.</p>'
    if GRAPH_JS.exists() and drawn:
        drawing = f'<div class="pgraph" data-graph="materias/{core.e(slug)}.graph.json" data-height="440" role="img" aria-label="Mapa das remissões desta matéria"></div>'
        listing = f'<details class="pairs-box"><summary>Ver em lista</summary>{listing}</details>'
    else:
        drawing = ""
    return f"""<section aria-labelledby="m-graph"><h2 id="m-graph">Ligações</h2>
  <p class="meta">As remissões entre estes artigos, para outros artigos dos códigos e para outros diplomas. Quem cita estes artigos fora dos nove códigos só se saberá quando o texto desses diplomas estiver carregado.</p>
  {drawing}{listing}
</section>"""


def recent(c, r: Regime, months: int = 12) -> tuple[list[dict], list[dict]]:
    """Amendments to the subject's articles that took effect in the last months of the data,
    and those that take effect after it; one entry per amending act."""
    as_of = dt.date.fromisoformat(c.as_of)
    since = (as_of - dt.timedelta(days=round(months * 30.44))).isoformat()
    past: dict[str, dict] = {}
    future: dict[str, dict] = {}
    for aid in r.members:
        for a in c.amendments.get(aid, []):
            when = a["effective_date"] or core.published(a["amending_title"])
            if not when or when < since:
                continue
            bucket = future if when > c.as_of else past
            entry = bucket.setdefault(a["amending_title"] or "", {"title": a["amending_title"], "url": a["amending_url"], "when": when, "published": core.published(a["amending_title"]), "actions": set(), "articles": []})
            entry["when"] = max(entry["when"], when) if bucket is past else min(entry["when"], when)
            entry["actions"].add(a["action"])
            if aid not in entry["articles"]:
                entry["articles"].append(aid)
    order = lambda d: sorted(d.values(), key=lambda x: (x["when"], x["title"] or ""), reverse=d is past)  # noqa: E731
    return order(past), order(future)


def latest(c, r: Regime) -> dict | None:
    """The last amending act, by date of effect, of any of the subject's articles."""
    best: dict | None = None
    for aid in r.members:
        for a in c.amendments.get(aid, []):
            when = a["effective_date"] or core.published(a["amending_title"])
            if not when or when > c.as_of:
                continue
            if best is None or (when, a["amending_title"] or "") > (best["when"], best["title"] or ""):
                best = {"title": a["amending_title"], "url": a["amending_url"], "when": when, "published": core.published(a["amending_title"]), "actions": set(), "articles": []}
    if best:
        for aid in r.members:
            for a in c.amendments.get(aid, []):
                if a["amending_title"] == best["title"]:
                    best["actions"].add(a["action"])
                    if aid not in best["articles"]:
                        best["articles"].append(aid)
    return best


def changes_block(c, r: Regime, base: str) -> str:
    past, future = recent(c, r)

    def item(x: dict) -> str:
        name = core.e(core.act_name(x["title"]))
        link = f'<a href="{core.e(core.web(x["url"]))}">{name}</a>' if core.web(x["url"]) else name
        arts = sorted(x["articles"], key=lambda i: (c.provisions[i]["instrument_id"], c.provisions[i]["ord"]))
        shown = ", ".join(f'<a href="{c.url(i, base)}">{core.e(short_label(c, i))}</a>' for i in arts[:12]) + (f" e mais {len(arts) - 12}" if len(arts) > 12 else "")
        acts_ = ", ".join(sorted(x["actions"]))
        pub = f" · publicado a {core.e(core.day(x['published']))}" if x["published"] and x["published"] != x["when"] else ""
        return f'<li><b>{core.e(core.day(x["when"]))}</b> {link} <span class="sub">{core.e(acts_)}{pub}</span><span class="where">{shown}</span></li>'

    body = ""
    if future:
        body += f'<h3>Com efeitos depois de {core.e(core.day(c.as_of))}</h3><ul class="plain hist">{"".join(item(x) for x in future)}</ul>'
    if past:
        body += f'<h3>Nos últimos 12 meses</h3><ul class="plain hist">{"".join(item(x) for x in past)}</ul>'
    if not body:
        body = f'<p class="meta">Nenhuma alteração a estes artigos com efeitos nos 12 meses até {core.e(core.day(c.as_of))}.</p>'
        last = latest(c, r)
        if last:
            body += f'<h3>A mais recente</h3><ul class="plain hist">{item(last)}</ul>'
    return f'<section aria-labelledby="m-changes"><h2 id="m-changes">O que mudou</h2>{body}</section>'


def limits_block(c, r: Regime) -> str:
    return f"""<section aria-labelledby="m-limits"><h2 id="m-limits">O que esta página não cobre</h2>
  <ul class="bul">
    <li>O texto dos diplomas fora dos nove códigos ainda não está carregado: deles há só o catálogo do DRE (número, título, sumário, endereço). Por isso esta página não sabe que artigos desses diplomas pertencem à matéria nem quem cita os artigos acima.</li>
    <li>Diplomas que o DRE não consolida: aparecem só quando os códigos os citam, marcados «não consolidado no DRE».</li>
    <li>Regulamentos municipais, convenções coletivas, jurisprudência e doutrina.</li>
    <li>Texto consolidado do DRE de {core.e(core.day(c.as_of))}, sem valor legal.</li>
  </ul>
</section>"""


def how_block(c, r: Regime) -> str:
    suggest = contribute.subject_link(c, r.s, "subject_add_act")
    return f"""<section aria-labelledby="m-how" class="how"><h2 id="m-how">Como melhorar esta matéria</h2>
  <p>Cada entrada mostra porque está aqui. As marcadas <span class="by-seed">Automático</span> vêm de regras que qualquer pessoa pode voltar a correr (<code>portal/subjects_seed.py</code>). Um jurista que lê uma entrada pode <b>confirmá-la</b> ou <b>retirá-la</b>: o formulário do GitHub abre já preenchido e identifica a entrada; indique o nome com que quer ficar registado e em que se baseia. O responsável do projeto junta a leitura ao ficheiro da matéria e, na publicação seguinte, a entrada passa a dizer «Confirmado por» esse nome, com a data. Uma entrada retirada não volta quando a lista for gerada de novo.</p>
  <p><a class="btn" href="{core.e(suggest)}" target="_blank" rel="noopener">Sugerir diploma para esta matéria</a></p>
  <p class="meta">É preciso uma conta GitHub. O site não envia nada: só fica registado o que submeter lá.</p>
</section>"""


def subject_page(c, subject: dict, r: Regime, crossing: list, drawn: int) -> str:
    base = "../"
    total = len(r.entries())
    jur = r.confirmed()
    seeded = total - jur
    status = (f"Lista inicial gerada automaticamente, por rever por juristas: {seeded} de {total} entradas ainda não confirmadas."
              if seeded else f"Todas as {total} entradas foram confirmadas por juristas.")
    body = f"""<article class="read materia">
  <p class="trail"><a href="index.html">Matérias</a></p>
  <h1>{core.e(subject['title'])}</h1>
  <p class="epi">{core.e(subject['scope'])}</p>
  <p class="note seedline">{core.e(status)} <a href="#m-how">Como funciona</a></p>
  {codes_block(c, r, base)}
  {acts_block(c, r, base)}
  {related_block(c, r)}
  {graph_block(c, r, subject['slug'], crossing, drawn, base)}
  {changes_block(c, r, base)}
  {limits_block(c, r)}
  {how_block(c, r)}
</article>"""
    desc = f'<meta name="description" content="{core.e(subject["title"])}: {core.e(subject["scope"])}">\n'
    return core.frame(f"{subject['title']} — Matérias", body, base, here="materias/index.html", meta=desc, kind="materia")


def index_page(c, items: list[tuple[dict, Regime]]) -> str:
    rows = []
    for s, r in items:
        n_acts = len(s["acts"])
        stats = f"{core.count(len(r.members))} artigos · {n_acts} {'diploma' if n_acts == 1 else 'diplomas'} · {len(s['related_by_title'])} possivelmente relacionados"
        jur = r.confirmed()
        review = f"{jur} de {len(r.entries())} entradas confirmadas por juristas" if jur else "por rever por juristas"
        rows.append(f'<li><a href="{core.e(s["slug"])}.html"><b>{core.e(s["title"])}</b><span class="scope">{core.e(s["scope"])}</span><span class="meta">{core.e(stats)} · {core.e(review)}</span></a></li>')
    new = contribute.subject_link(c, {}, "subject_new")
    body = f"""<div class="read materias-index">
  <h1>Matérias</h1>
  <p class="epi">O regime de um assunto num só sítio: os artigos dos códigos que o regulam e os diplomas avulsos à volta deles.</p>
  <p class="meta">Cada lista começou gerada automaticamente, por regras que a página de cada matéria mostra, e vai sendo confirmada por juristas.</p>
  <ul class="plain subjects">{"".join(rows) or '<li class="meta">Ainda nenhuma matéria.</li>'}</ul>
  <p class="meta">Falta uma matéria? <a href="{core.e(new)}" target="_blank" rel="noopener">Proponha-a</a>.</p>
</div>"""
    return core.frame("Matérias", body, "../", here="materias/index.html", kind="materias")


@F.page(order=40)
def write(c, out: Path) -> None:
    subjects = load_subjects()
    folder = out / "materias"
    data = out / "data" / "materias"
    folder.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    items = []
    for s in subjects:
        r = Regime(c, s)
        graph, crossing = graph_data(c, r)
        (data / f"{s['slug']}.graph.json").write_text(json.dumps(graph, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        (folder / f"{s['slug']}.html").write_text(subject_page(c, s, r, crossing, len(graph["nodes"])), encoding="utf-8")
        items.append((s, r))
    (folder / "index.html").write_text(index_page(c, items), encoding="utf-8")
