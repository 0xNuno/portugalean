"""The tools of the portal: the citation of an article and of each unit in Portuguese legal
style, the full-text index and its search in the browser, the working folder and the command
palette. Built from the fixture; the browser code is run with node when it is installed, and
a few citations that need the full corpus (an article "72.º-A", the approving decree, an
annex, the Constitution) are checked when build/ptlaw.sqlite exists."""

import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from ptlaw import paths
from ptlaw.analysis.pipeline import extract_and_resolve
from tests.support import AS_OF, REAL_ROOT, Workspace, quiet

PORTAL = Path(__file__).resolve().parent.parent / "portal"
sys.path.insert(0, str(PORTAL))
import build as portal  # noqa: E402
from features import tools  # noqa: E402

NODE = shutil.which("node")


def node(script: str):
    run = subprocess.run([NODE, "--input-type=module", "-e", script], capture_output=True, text=True)
    if run.returncode:
        raise AssertionError(run.stderr)
    return json.loads(run.stdout)


def cite_blob(page: str) -> dict:
    m = re.search(r"data-cite='([^']*)'", page)
    return json.loads(html.unescape(m.group(1)))


class Tools(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = Workspace().__enter__()
        cls.addClassCleanup(cls.ws.__exit__)
        extract_and_resolve(log=quiet)
        cls.out = Path(tempfile.mkdtemp(prefix="portal-tools-")) / "lei"
        cls.addClassCleanup(shutil.rmtree, cls.out.parent, True)
        cls.c = portal.build(paths.DB_PATH, AS_OF, cls.out)

    def page(self, slug: str, key: str) -> str:
        return (self.out / slug / f"{key}.html").read_text(encoding="utf-8")

    # ---- citation ----------------------------------------------------------------------------

    def test_citation_of_an_article_and_its_units(self):
        # Código do Trabalho, art. 463.º, n.º 1, alínea e): the unit art. 463.º, n.º 2 cites.
        self.assertEqual(tools.citation(self.c, "pt/lei/7/2009#b1/art-463"), "artigo 463.º do Código do Trabalho")
        self.assertEqual(tools.citation(self.c, "pt/lei/7/2009#b1/art-463/n-1/al-e"), "artigo 463.º, n.º 1, alínea e), do Código do Trabalho")
        self.assertEqual(tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-2192/n-3"), "artigo 2192.º, n.º 3, do Código Civil")
        self.assertEqual(tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-1937/al-d"), "artigo 1937.º, alínea d), do Código Civil")

    def test_citation_with_the_wording(self):
        # Art. 2192.º CC was last worded by Lei n.º 49/2018 (published 14 Aug 2018), which repealed its n.º 3.
        self.assertEqual(
            tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-2192", with_wording=True),
            "artigo 2192.º do Código Civil, na redação dada pela Lei n.º 49/2018, de 14 de agosto",
        )
        self.assertIn("pelo Decreto-Lei n.º 227/94, de 8 de setembro", tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-1937", True))
        # The wording is the article's: a unit is cited without it.
        self.assertEqual(tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-2192/n-1", True), "artigo 2192.º, n.º 1, do Código Civil")

    def test_act_designations(self):
        self.assertEqual(tools.act_designation("Decreto-Lei n.º 47344", "1966-11-25"), "Decreto-Lei n.º 47344, de 25 de novembro de 1966")
        self.assertEqual(tools.act_designation("Decreto-Lei n.º 48/95", "1995-03-15"), "Decreto-Lei n.º 48/95, de 15 de março")
        self.assertEqual(tools.act_designation("Lei n.º 82-E/2014", "2014-12-31"), "Lei n.º 82-E/2014, de 31 de dezembro")
        self.assertEqual(tools.of("Constituição da República Portuguesa"), "da Constituição da República Portuguesa")
        self.assertEqual(tools.of("Decreto-Lei n.º 47344"), "do Decreto-Lei n.º 47344")
        self.assertEqual(tools.by("Lei n.º 13/2019"), "pela Lei n.º 13/2019")

    def test_toolbar_data_on_article_pages(self):
        text = self.page("ct", "463")
        data = cite_blob(text)
        self.assertEqual((data["art"], data["of"], data["key"], data["code"]), ("artigo 463.º", "do Código do Trabalho", "463", "ct"))
        self.assertEqual((data["units"]["n-1"], data["units"]["n-1-al-e"]), ("n.º 1", "alínea e)"))
        for anchor in data["units"]:
            self.assertIn(f'id="{anchor}"', text)
        self.assertIn("pt/lei/7/2009#b1/art-463</code>", text)
        self.assertIn('href="../pasta.html"', text)

    def test_toolbar_escapes_the_data(self):
        article = dict(self.c.provisions["pt/lei/7/2009#b1/art-463"], epigrafe="<b>Fim' & \"x\"</b>")
        out = tools.toolbar(self.c, article, "../")
        self.assertNotIn("<b>", out)
        self.assertEqual(cite_blob(out)["epi"], "<b>Fim' & \"x\"</b>")

    # ---- pages and data ----------------------------------------------------------------------

    def test_pages_and_scripts(self):
        search = (self.out / "pesquisa.html").read_text(encoding="utf-8")
        self.assertIn('id="ft-q"', search)
        self.assertIn("assets/search-text.js", search)
        self.assertIn('<option value="ct">Código do Trabalho</option>', search)
        self.assertIn('id="pasta-list"', (self.out / "pasta.html").read_text(encoding="utf-8"))
        article = self.page("cc", "1937")
        self.assertIn('href="../pesquisa.html">Pesquisar</a>', article)
        for name in ("dossier.js", "cite.js", "palette.js"):
            self.assertIn(f"assets/{name}", article)
        self.assertLess(article.index("dossier.js"), article.index("cite.js"))
        for page in ("index.html", "verificar.html", "cc/index.html", "pasta.html"):
            self.assertIn("assets/palette.js", (self.out / page).read_text(encoding="utf-8"), page)
        self.assertNotIn("search-text.js", article)
        for name in ("search-text.js", "cite.js", "dossier.js", "palette.js"):
            self.assertTrue((self.out / "assets" / name).exists())
        self.assertIn(".pal-back", (self.out / "assets/style.css").read_text(encoding="utf-8"))

    def test_palette_pages(self):
        pages = json.loads((self.out / "data/palette.json").read_text(encoding="utf-8"))["pages"]
        hrefs = [p[0] for p in pages]
        for href in ("index.html", "pesquisa.html", "pasta.html", "verificar.html", "rever.html"):
            self.assertIn(href, hrefs)
            self.assertTrue((self.out / href).exists(), href)
        self.assertEqual(len(hrefs), len(set(hrefs)))
        self.assertFalse(any("<" in p[1] for p in pages))

    def test_text_index(self):
        data = json.loads((self.out / "data/text/cc.json").read_text(encoding="utf-8"))
        articles = self.c.articles["pt/dec-lei/47344/1966"]
        self.assertEqual([d[0] for d in data["docs"]], [portal.article_key(self.c.by_slug["cc"], a["id"]) for a in articles])
        for doc, article in zip(data["docs"], articles):
            # The indexed text is the text the page shows, unchanged.
            self.assertEqual(doc[5], portal.plain(article["text"] or ""))
            page = self.page("cc", doc[0])
            for _, anchor in doc[6]:
                if anchor:
                    self.assertIn(f'id="{anchor}"', page)
        # Each word's list of articles, rebuilt from the gaps, holds exactly the articles with it.
        for word in ("legado", "tutor", "renda"):
            at, ids = 0, []
            for gap in data["index"].get(word, []):
                at += gap
                ids.append(at)
            want = [i for i, d in enumerate(data["docs"]) if word in tools.tokens(d[2] + " " + d[5])]
            self.assertEqual(ids, want, word)
        # Art. 1937.º d) starts at "d)": a hit there links to #al-d.
        doc = next(d for d in data["docs"] if d[0] == "1937")
        at = doc[5].index("d) ")
        anchor = [a for pos, a in doc[6] if pos <= at][-1]
        self.assertEqual(anchor, "al-d")

    def test_folding_of_old_spelling_and_accents(self):
        for old, new in (("Acção", "ação"), ("efectivo", "efetivo"), ("excepção", "exceção"), ("adopção", "adoção"), ("actos", "atos"), ("direcção", "direção")):
            self.assertEqual(tools.norm(old), tools.norm(new), old)
        for a, b in (("apto", "ato"), ("rapto", "rato")):
            self.assertNotEqual(tools.norm(a), tools.norm(b))

    # ---- browser code ------------------------------------------------------------------------

    @unittest.skipUnless(NODE, "node is not installed")
    def test_browser_normalisation_matches_the_build(self):
        texts = ["Acção executiva, ÓPTIMO, excepção, adopção, efectivo; apto e rapto.", *(d[5] for d in json.loads((self.out / "data/text/ct.json").read_text(encoding="utf-8"))["docs"][:4])]
        out = node(f"""
        await import({json.dumps((PORTAL / 'assets/search-text.js').as_uri())});
        const T = globalThis.portalText;
        const texts = {json.dumps(texts, ensure_ascii=False)};
        console.log(JSON.stringify(texts.map((t) => {{
          const m = T.normMap(t);
          // Every character of the normalised text comes from the character the map names.
          const ok = [...m.text].every((ch, i) => T.norm(t[m.pos[i]]).includes(ch));
          return [T.norm(t), m.text === T.norm(t), ok];
        }})));
        """)
        for text, (normed, same, mapped) in zip(texts, out):
            self.assertEqual(normed, tools.norm(text))
            self.assertTrue(same and mapped, text[:60])

    @unittest.skipUnless(NODE, "node is not installed")
    def test_browser_search(self):
        files = {s: json.loads((self.out / f"data/text/{s}.json").read_text(encoding="utf-8")) for s in self.c.slugs}
        queries = {
            # CT art. 463.º says "regime de protecção": the phrase in today's spelling finds it.
            '"regime de proteção previsto"': None,
            "renda": None,
            "rendas": None,
            "legado": None,
            "LEGÁDO": None,
            "arrend*": None,
            "tutor": None,
        }
        out = node(f"""
        await import({json.dumps((PORTAL / 'assets/search-text.js').as_uri())});
        const T = globalThis.portalText;
        const ix = Object.values({json.dumps(files, ensure_ascii=False)}).map(T.prepare);
        const qs = {json.dumps(list(queries), ensure_ascii=False)};
        const run = (q, o) => {{ const r = T.search(ix, q, o); return r.hits.map((h) => h.doc.code + '/' + h.doc.key); }};
        const res = Object.fromEntries(qs.map((q) => [q, run(q)]));
        res.inForce = run('legado', {{ inForce: true }});
        const r = T.search(ix, 'legado');
        res.snip = r.hits.length ? T.snippet(r.hits[0].doc, r.terms, (s) => s.replace(/</g, '&lt;')).html : '';
        res.label = T.unitLabel('n-2-al-a');
        res.label2 = T.unitLabel('n-3-al-c-item-1');
        console.log(JSON.stringify(res));
        """)
        docs = {f"{s}/{d[0]}": d for s, f in files.items() for d in f["docs"]}

        def has(key, words):
            return all(w in tools.norm(docs[key][2] + " " + docs[key][5]) for w in words)

        for q in ("renda", "legado", "tutor"):
            want = {k for k in docs if re.search(rf"(?<![a-z0-9]){q}s?(?![a-z0-9])", tools.norm(docs[k][2] + " " + docs[k][5]))}
            self.assertEqual(set(out[q]), want, q)
        self.assertEqual(out["rendas"], out["renda"])
        self.assertEqual(out["LEGÁDO"], out["legado"])
        self.assertTrue(all(has(k, ["arrend"]) for k in out["arrend*"]) and out["arrend*"])
        phrase = out['"regime de proteção previsto"']
        self.assertIn("ct/463", phrase)
        for k in phrase:
            self.assertIn(tools.norm("regime de proteção previsto"), re.sub(r"\s+", " ", tools.norm(docs[k][5])))
        self.assertTrue(set(out["inForce"]) <= set(out["legado"]))
        self.assertTrue(all(docs[k][3] == "in_force" for k in out["inForce"]))
        self.assertRegex(out["snip"].lower(), r"<mark>legados?</mark>")
        self.assertEqual(out["label"], "n.º 2, alínea a)")
        self.assertEqual(out["label2"], "n.º 3, alínea c), n.º 1)")

    @unittest.skipUnless(NODE, "node is not installed")
    def test_browser_citation_matches_the_build(self):
        cases = {}
        for slug in self.c.slugs:
            for a in self.c.articles[self.c.by_slug[slug]["id"]]:
                page = self.page(slug, portal.article_key(self.c.by_slug[slug], a["id"]))
                want = {"": tools.citation(self.c, a["id"]), "+": tools.citation(self.c, a["id"], True)}
                for u in self.c.units.get(a["id"], []):
                    want[portal.unit_anchor(u["id"], a["id"])] = tools.citation(self.c, u["id"])
                cases[a["id"]] = [cite_blob(page), want]
        out = node(f"""
        import {{ readFileSync }} from 'node:fs';
        const src = readFileSync({json.dumps(str(PORTAL / 'assets/cite.js'))}, 'utf8');
        const cases = {json.dumps(cases, ensure_ascii=False)};
        const stub = () => ({{ addEventListener() {{}}, setAttribute() {{}}, appendChild() {{}}, querySelector: () => null, querySelectorAll: () => [], dataset: {{}}, style: {{}}, checked: false }});
        const got = {{}};
        for (const [id, [data, want]] of Object.entries(cases)) {{
          const bar = {{ ...stub(), dataset: {{ cite: JSON.stringify(data) }}, querySelector: () => stub() }};
          globalThis.document = {{ querySelector: (s) => (s === '[data-cite]' ? bar : null), createElement: stub, body: stub() }};
          globalThis.window = globalThis;
          globalThis.addEventListener = () => {{}};
          globalThis.portalPasta = {{ has: () => false }};
          globalThis.localStorage = {{ getItem: () => null }};
          (0, eval)(src);
          got[id] = Object.fromEntries(Object.keys(want).map((a) => [a, a === '+' ? window.portalCite.cite('', true) : window.portalCite.cite(a)]));
        }}
        console.log(JSON.stringify(got));
        """)
        for aid, (_data, want) in cases.items():
            self.assertEqual(out[aid], want, aid)

    @unittest.skipUnless(NODE, "node is not installed")
    def test_browser_palette(self):
        out = node(f"""
        import {{ readFileSync }} from 'node:fs';
        const data = {json.dumps(str(self.out / 'data'))};
        globalThis.document = {{ querySelector: (s) => (s.startsWith('meta') ? {{ content: '/lei/' }} : null), createElement: () => ({{}}) }};
        globalThis.window = globalThis;
        globalThis.addEventListener = () => {{}};
        globalThis.fetch = async (url) => ({{ json: async () => JSON.parse(readFileSync(data + '/' + url.split('/data/')[1], 'utf8')) }});
        (0, eval)(readFileSync({json.dumps(str(PORTAL / 'assets/palette.js'))}, 'utf8'));
        await window.portalPalette.load();
        const R = (q) => window.portalPalette.results(q).map((r) => r.kind + ' ' + r.href);
        console.log(JSON.stringify({{ a: R('463 ct'), b: R('art. 1937.º do Código Civil'), c: R(''), d: R('trabalho'), e: R('legado'), f: R('pasta'), g: R('9999 cc') }}));
        """)
        self.assertEqual(out["a"], ["CT /lei/ct/463.html"])
        self.assertEqual(out["b"][0], "CC /lei/cc/1937.html")
        self.assertIn("Página /lei/pesquisa.html", out["c"])
        self.assertIn("Código /lei/ct/index.html", out["c"])
        self.assertIn("Código /lei/ct/index.html", out["d"])
        self.assertEqual(out["e"][-1], "Texto /lei/pesquisa.html?q=legado")
        self.assertIn("Página /lei/pasta.html", out["f"])
        self.assertEqual(out["g"], ["Texto /lei/pesquisa.html?q=9999+cc"])

    @unittest.skipUnless(NODE, "node is not installed")
    def test_folder_as_text(self):
        out = node(f"""
        import {{ readFileSync }} from 'node:fs';
        const store = {{}};
        globalThis.localStorage = {{ getItem: (k) => store[k] ?? null, setItem: (k, v) => {{ store[k] = String(v); }} }};
        globalThis.document = {{ querySelector: (s) => (s.startsWith('meta') ? {{ content: '' }} : null) }};
        globalThis.window = globalThis;
        globalThis.location = {{ href: 'https://example.org/lei/pasta.html' }};
        globalThis.dispatchEvent = () => {{}};
        globalThis.CustomEvent = class {{}};
        (0, eval)(readFileSync({json.dumps(str(PORTAL / 'assets/dossier.js'))}, 'utf8'));
        const P = window.portalPasta;
        P.add({{ id: 'a', cite: 'artigo 463.º, n.º 1, alínea e), do Código do Trabalho', epi: 'Conceito', text: 'e) O exercício de cargo', href: 'ct/463.html#n-1-al-e', asOf: '2026-12-10' }});
        P.add({{ id: 'b', cite: 'artigo 1937.º do Código Civil', text: 'Texto', href: 'cc/1937.html', asOf: '2025-01-02' }});
        const again = P.add({{ id: 'a', cite: 'x' }});
        P.update('a', {{ note: 'ver também o 464.º' }});
        P.move('b', -1);
        console.log(JSON.stringify({{ again, ids: P.read().map((i) => i.id), text: P.asText(P.read(), '10 de dezembro de 2026') }}));
        """)
        self.assertFalse(out["again"])
        self.assertEqual(out["ids"], ["b", "a"])
        self.assertEqual(out["text"].split("\n\n")[2].strip(), "2. Artigo 463.º, n.º 1, alínea e), do Código do Trabalho\n(Conceito)\n«e) O exercício de cargo»\nNota: ver também o 464.º\nhttps://example.org/lei/ct/463.html#n-1-al-e")
        self.assertIn("https://example.org/lei/cc/1937.html (texto de 2 de janeiro de 2025)", out["text"])
        self.assertIn("versão de 10 de dezembro de 2026", out["text"])


@unittest.skipUnless((REAL_ROOT / "build" / "ptlaw.sqlite").exists(), "needs `make import references`")
class ToolsOnTheCorpus(unittest.TestCase):
    """Citations that only the full corpus has."""

    @classmethod
    def setUpClass(cls):
        cls.c = portal.Corpus(REAL_ROOT / "build" / "ptlaw.sqlite", AS_OF)

    def test_citations(self):
        cases = {
            "pt/lei/41/2013#b1/art-72-A": "artigo 72.º-A do Código de Processo Civil",
            "pt/decreto-aprovacao-constituicao/1976-34520775#b0/art-13": "artigo 13.º da Constituição da República Portuguesa",
            "pt/decreto-aprovacao-constituicao/1976-34520775#b0/art-13/n-2": "artigo 13.º, n.º 2, da Constituição da República Portuguesa",
            "pt/dec-lei/47344/1966#b1/art-1083/n-2/al-a": "artigo 1083.º, n.º 2, alínea a), do Código Civil",
            # The approving decree and an annex number their articles from 1 too.
            "pt/dec-lei/47344/1966#b0/art-1": "artigo 1.º do Decreto-Lei n.º 47344, de 25 de novembro de 1966",
            "pt/dec-lei/102/2008#b2/art-1": "artigo 1.º do anexo V do Decreto-Lei n.º 102/2008, de 20 de junho",
            "pt/dec-lei/48/1995#b1/art-131": "artigo 131.º do Código Penal",
            "pt/lei/82-e/2014#b1/art-8": "artigo 8.º do Código do IRS",
            # An item inside an alínea, cited as the codes cite it ("n.º 3) da alínea b)").
            "pt/lei/2/2014#b1/art-4/n-3/al-c/item-1": "artigo 4.º, n.º 3, alínea c), n.º 1), do Código do IRC",
        }
        for pid, want in cases.items():
            self.assertEqual(tools.citation(self.c, pid), want, pid)
        self.assertEqual(
            tools.citation(self.c, "pt/dec-lei/47344/1966#b1/art-1083", True),
            "artigo 1083.º do Código Civil, na redação dada pela Lei n.º 13/2019, de 12 de fevereiro",
        )


if __name__ == "__main__":
    unittest.main()
