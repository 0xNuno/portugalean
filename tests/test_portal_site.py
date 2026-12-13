"""The site around the articles: the home page's tool list and code table, the line on what
Lean checked (shown only when the Lean data were made from the data on the page), the method
and API pages, the review queue, and the document check's export."""

import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from ptlaw import paths
from ptlaw.analysis.pipeline import extract_and_resolve
from ptlaw.verification.leangen import generate
from tests.support import AS_OF, Workspace, quiet

PORTAL = Path(__file__).resolve().parent.parent / "portal"
sys.path.insert(0, str(PORTAL))
import build as portal  # noqa: E402
import features  # noqa: E402

features.load()
from features import site  # noqa: E402

HREF = re.compile(r'href="([^"#?]+)(?:#([^"]*))?"')


def lean_line(page: str) -> str:
    m = re.search(r'<p class="lean[^"]*">.*?</p>', page)
    return html.unescape(re.sub(r"<[^>]+>", "", m.group(0))) if m else ""


class Site(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = Workspace().__enter__()
        cls.addClassCleanup(cls.ws.__exit__)
        extract_and_resolve(log=quiet)
        # Lean data for the fixture, and a report saying that manifest passed its check.
        generate(log=quiet)
        manifest = paths.LEAN_DIR.parent / "manifest.json"
        report = paths.ROOT / "reports" / AS_OF / "report.json"
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps({"lean": {"build_and_audit_passed": True, "theorems_audited": 3, "manifest_sha256": hashlib.sha256(manifest.read_bytes()).hexdigest()}}))
        site.LEAN_ROOT = paths.ROOT
        site._lean.clear()
        cls.addClassCleanup(setattr, site, "LEAN_ROOT", None)
        cls.out = Path(tempfile.mkdtemp(prefix="portal-site-")) / "lei"
        cls.addClassCleanup(shutil.rmtree, cls.out.parent, True)
        cls.c = portal.build(paths.DB_PATH, AS_OF, cls.out)

    def read(self, name: str) -> str:
        return (self.out / name).read_text(encoding="utf-8")

    # ---- home ---------------------------------------------------------------------------

    def test_home_lists_every_code_with_its_counts(self):
        page = self.read("index.html")
        refs = Counter(self.c.provisions[r["source_article_id"]]["instrument_id"] for r in self.c.refs)
        for slug in self.c.slugs:
            inst = self.c.by_slug[slug]
            row = re.search(rf'<tr><th scope="row"><a href="{slug}/index.html">.*?</tr>', page).group(0)
            cells = re.findall(r'<td class="num">(.*?)</td>', row)
            articles = sum(1 for a in self.c.articles[inst["id"]] if a["body"] == inst["principal_body"])
            self.assertEqual(cells[0], portal.count(articles))
            self.assertEqual(cells[1], portal.count(refs[inst["id"]]))
        self.assertIn(portal.day(AS_OF), page)

    def test_home_groups_tools_and_keeps_three_part_entries(self):
        saved = list(features.TOOLS), dict(features.GROUPS)
        try:
            features.tool("pasta.html", "Pasta", "Guardado", 70)          # known address: Ler
            features.tool("x.html", "Coisa", "Sem grupo", 65)             # by order: Acompanhar
            features.tool("y.html", "Outra", "Com grupo", 5, group="Contribuir")
            self.assertTrue(all(len(entry) == 3 for _, entry in features.TOOLS))
            page = portal.home_page(self.c)
        finally:
            features.TOOLS[:] = saved[0]
            features.GROUPS.clear()
            features.GROUPS.update(saved[1])
        groups = dict(re.findall(r'<h2 id="g-\d">(\w+)</h2><ul>(.*?)</ul>', page))
        self.assertIn('href="pasta.html"', groups["Ler"])
        self.assertIn('href="x.html"', groups["Acompanhar"])
        self.assertIn('href="y.html"', groups["Contribuir"])
        self.assertIn('href="verificar.html"', groups["Verificar"])
        self.assertEqual(list(groups), ["Ler", "Verificar", "Acompanhar", "Contribuir"])

    # ---- the Lean line ------------------------------------------------------------------

    def test_lean_line_names_the_theorem_of_a_broken_citation(self):
        # Código do Trabalho, art. 463.º, n.º 3: "alínea e) do número anterior", which does not exist.
        page = self.read("ct/463.html")
        line = lean_line(page)
        self.assertTrue(line.startswith("Verificado · como?"), line)
        self.assertIn("que não existe", line)
        uid = next(r["uid"] for r in self.c.refs if r["source_article_id"].endswith("art-463") and r["status"] == "target_missing")
        self.assertIn(f"absent_{uid}", page)
        self.assertIn('href="../metodo.html#lean"', page)

    def test_lean_line_for_a_repealed_target(self):
        # Código Civil, art. 1937.º d) cites n.º 3 of artigo 2192.º, repealed.
        self.assertIn("revogada", lean_line(self.read("cc/1937.html")))

    def test_lean_line_counts_only_what_the_lean_files_contain(self):
        article = next(a for a in self.c.articles[self.c.by_slug["cc"]["id"]] if portal.article_key(self.c.by_slug["cc"], a["id"]) == "1937")
        checked = site.checked_refs(self.c, article)
        self.assertTrue(checked)
        self.assertTrue(all(r["status"] in portal.LINKED for r in checked))

    def test_no_lean_claim_when_the_lean_data_are_for_other_data(self):
        manifest = paths.LEAN_DIR.parent / "manifest.json"
        saved = manifest.read_text(encoding="utf-8")
        try:
            # Same manifest, but the report vouches for another one.
            manifest.write_text(saved + " ", encoding="utf-8")
            site._lean.clear()
            article = self.c.articles[self.c.by_slug["ct"]["id"]][0]
            line = site.badge(self.c, article, "../")
            self.assertIn("Sem verificação Lean", line)
            self.assertNotIn("Verificado", line)
        finally:
            manifest.write_text(saved, encoding="utf-8")
            site._lean.clear()
        # A Lean file made from other text of the code.
        lean_file = paths.ROOT / json.loads(saved)["instruments"]["ct"]["file"]
        text = lean_file.read_text(encoding="utf-8")
        try:
            lean_file.write_text(re.sub(r"content hash [0-9a-f]{16}", "content hash 0000000000000000", text), encoding="utf-8")
            site._lean.clear()
            self.assertIn("Sem verificação Lean", site.badge(self.c, self.c.articles[self.c.by_slug["ct"]["id"]][0], "../"))
        finally:
            lean_file.write_text(text, encoding="utf-8")
            site._lean.clear()

    # ---- method and API pages -----------------------------------------------------------

    def test_method_and_api_pages_link_only_to_what_exists(self):
        for name in ("metodo.html", "api.html", "index.html", "rever.html"):
            page = self.read(name)
            for href, _anchor in HREF.findall(page):
                if href.startswith(("http", "data:", "mailto:")):
                    continue
                self.assertTrue((self.out / href).exists(), f"{name}: {href}")

    def test_method_page_counts_come_from_the_data(self):
        page = self.read("metodo.html")
        statuses = Counter(r["status"] for r in self.c.refs)
        self.assertIn(f"{portal.count(len(self.c.refs))} remissões", page)
        row = re.search(r'<th scope="row">em vigor</th><td class="num">([^<]+)</td>', page)
        self.assertEqual(row.group(1), portal.count(statuses["resolved"]))
        self.assertIn('id="lean"', page)
        self.assertIn("Não prova que os dados sejam a lei", html.unescape(re.sub(r"<[^>]+>", "", page)))

    def test_api_examples_are_the_served_files(self):
        page = self.read("api.html")
        blocks = [html.unescape(b) for b in re.findall(r"<pre><code>(.*?)</code></pre>", page, re.S)]
        record = next(json.loads(b) for b in blocks if b.lstrip().startswith("{") and '"cited_by_count"' in b)
        served = json.loads((self.out / "data/a" / record["code"] / f"{record['key']}.json").read_text(encoding="utf-8"))
        for field in ("id", "status", "version_date", "label", "url", "cited_by_count"):
            self.assertEqual(record[field], served[field])
        for name in ("search_law", "get_article", "check_citation"):
            self.assertIn(f"<code>{name}</code>", page)

    # ---- review queue -------------------------------------------------------------------

    def test_review_queue_puts_unread_first_and_says_who_read(self):
        page = self.read("rever.html")
        cards = re.findall(r'<section class="card" id="([^"]+)" data-id="[^"]+" data-code="([^"]+)" data-read="(\d+)"', page)
        self.assertEqual(len(cards), len(self.c.all_defects()))
        reads = [int(r) > 0 for _, _, r in cards]
        self.assertEqual(reads, sorted(reads))
        self.assertEqual(page.count("Quem já leu"), len(cards))
        self.assertIn('<progress max="%d" value="%d"' % (len(cards), sum(reads)), page)
        for word in ('id="skip"', "Saltar", "A seguir na fila", "review.js"):
            self.assertIn(word, page)

    def test_review_readings_are_escaped_and_labelled(self):
        defect = self.c.all_defects()[0]
        reading = {"finding": defect["id"], "verdict": "confirmed", "note": "<script>x</script>", "date": "2026-12-11",
                   "reviewer": {"github": "someone", "name": "<b>Ana</b>", "kind": "lawyer"}}
        defect["readings"].append(reading)
        try:
            page = portal.review_page(self.c)
        finally:
            defect["readings"].remove(reading)
        self.assertNotIn("<script>x", page)
        self.assertIn("&lt;b&gt;Ana&lt;/b&gt;", page)
        card = page[page.index(f'id="{defect["id"]}"'):]
        self.assertIn('data-read="1"', card[:200])
        self.assertIn("<b>Jurista</b>", card[:card.index("</section>")])

    # ---- document check export ----------------------------------------------------------

    def test_check_page_carries_the_data_date(self):
        page = self.read("verificar.html")
        self.assertIn(f'<meta name="data-as-of" content="{AS_OF}">', page)
        for word in ('id="copy"', 'id="csv"', 'id="print"'):
            self.assertIn(word, page)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_report_text_and_csv(self):
        script = f"""
        import {{ readFileSync }} from 'node:fs';
        const el = () => ({{ value: '', dataset: {{}}, addEventListener() {{}}, classList: {{ add() {{}}, remove() {{}} }} }});
        const els = {{}};
        globalThis.document = {{ querySelector: () => ({{ content: '/lei/' }}), getElementById: (id) => (els[id] ||= el()) }};
        globalThis.window = globalThis;
        globalThis.location = {{ href: 'https://example.org/lei/verificar.html' }};
        (0, eval)(readFileSync({json.dumps(str(PORTAL / 'assets/check.js'))}, 'utf8'));
        const {{ reportText, csv }} = window.portalCheck;
        const rows = [
          {{ quote: 'n.º 3 do artigo 2192.º do Código Civil', slug: 'cc', label: 'Art. 2192.º, n.º 3', epi: 'Acompanhante', status: 'revogado', since: 'Revogado; "antes"', href: '/lei/cc/2192.html#n-3', state: 'gone', times: 2 }},
          {{ quote: '=HYPERLINK("x")', slug: null, label: 'Art. 5.º', epi: '', status: 'código?', since: '', href: null, state: 'unknown', times: 1 }},
        ];
        console.log(JSON.stringify({{ text: reportText(rows, '2015-01-01', '2026-12-10', '2026-12-12'), csv: csv(rows, '2015-01-01') }}));
        """
        out = json.loads(subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True).stdout)
        text, table = out["text"], out["csv"]
        self.assertIn("em vigor a 10 dez 2026", text)
        self.assertIn("Data do documento: 1 jan 2015.", text)
        self.assertIn("1 revogada", text)
        self.assertIn("https://example.org/lei/cc/2192.html#n-3", text)
        self.assertIn("(2 vezes)", text)
        lines = table.lstrip("﻿").split("\r\n")
        self.assertEqual(lines[0].split(";")[0], "No documento")
        self.assertIn('"Revogado; ""antes"""', lines[1])
        self.assertTrue(lines[2].startswith("\"'=HYPERLINK(\"\"x\"\")\""), lines[2])


if __name__ == "__main__":
    unittest.main()
