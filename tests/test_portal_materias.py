"""Subject pages and their seed, on the fixture: the seed is deterministic and says which rule
made each entry, word matches stay apart from the regime, a lawyer's confirmation survives a
new seed, and the page links, graph and escaping hold."""

import copy
import json
import re
import shutil
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

from ptlaw import paths, schema
from ptlaw.analysis.pipeline import extract_and_resolve
from tests.support import AS_OF, Workspace, quiet

PORTAL = Path(__file__).resolve().parent.parent / "portal"
sys.path.insert(0, str(PORTAL))
import build as portal  # noqa: E402
import subjects_seed as seeding  # noqa: E402
from features import materias  # noqa: E402

# Código do Trabalho in the fixture: Secção I "Transmissão de empresa ou estabelecimento" holds
# art. 285.º, amended by Leis 14/2018, 18/2021 and 13/2023; arts. 462.º and 463.º are headed
# "… delegado sindical" / "Número de delegados sindicais".
SPEC = {
    "slug": "transmissao-empresa",
    "title": "Transmissão de empresa <b>&</b> estabelecimento",
    "scope": "Os efeitos da transmissão nos contratos de trabalho.",
    "sections": [{"code": "ct", "epigrafe": "Transmissão de empresa ou estabelecimento"}],
    "epigrafes": [{"code": "ct", "words": ["delegado"]}],
    "keywords": ["transmissão de empresa"],
}
CATALOG = [
    # Amended art. 285.º: in the regime, by the amendment rule.
    ("lei", "2023-211366691", "lei", "13/2023", 2023, "Altera o Código do Trabalho e legislação conexa, no âmbito da agenda do trabalho digno", "Lei n.º 13/2023", "2023-04-03"),
    # Amended art. 285.º and is (here) a budget law: a norma do OE.
    ("lei", "2018-114866039", "lei", "14/2018", 2018, "Orçamento do Estado para 2018", "Lei n.º 14/2018", "2018-03-19"),
    # Only a word in the title: possibly related, never in the regime.
    ("portaria", "2020-1", "port", "1/2020", 2020, "Regras de informação na transmissão de empresa", "Portaria n.º 1/2020", "2020-01-02"),
    # A notice with the word: not a normative act, left out.
    ("aviso", "2020-2", "aviso", "2/2020", 2020, "Cessação de funções após transmissão de empresa", "Aviso n.º 2/2020", "2020-01-03"),
]


class Materias(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = Workspace().__enter__()
        cls.addClassCleanup(cls.ws.__exit__)
        extract_and_resolve(log=quiet)
        conn = sqlite3.connect(paths.DB_PATH)
        conn.executemany("INSERT INTO catalog (tipo, key, acronimo, numero, ano, designacao, titulo, data_publicacao) VALUES (?,?,?,?,?,?,?,?)", CATALOG)
        conn.commit()
        conn.close()
        tmp = Path(tempfile.mkdtemp(prefix="materias-test-"))
        cls.addClassCleanup(shutil.rmtree, tmp, True)
        cls.subjects = tmp / "subjects"
        cls.corpus = portal.Corpus(paths.DB_PATH, AS_OF)
        seeding.write_all(cls.corpus, cls.subjects, [SPEC])
        cls.saved = materias.SUBJECTS
        materias.SUBJECTS = cls.subjects
        cls.addClassCleanup(setattr, materias, "SUBJECTS", cls.saved)
        cls.out = tmp / "lei"
        portal.build(paths.DB_PATH, AS_OF, cls.out)
        cls.subject = json.loads((cls.subjects / "transmissao-empresa.json").read_text(encoding="utf-8"))
        cls.html = (cls.out / "materias" / "transmissao-empresa.html").read_text(encoding="utf-8")

    def test_the_seed_follows_its_rules_and_says_which(self):
        s = self.subject
        self.assertEqual([x["section"] for x in s["code_sections"]], ["pt/lei/7/2009#frag-41625675"])
        self.assertEqual([x["article"] for x in s["code_articles"]], ["462", "463"])
        roles = {x["name"]: (x["role"], x["provenance"]["rule"]) for x in s["acts"]}
        self.assertEqual(roles, {"Lei n.º 14/2018": ("norma do OE", "budget"), "Lei n.º 13/2023": ("alteração", "amended")})
        self.assertEqual([x["name"] for x in s["related_by_title"]], ["Portaria n.º 1/2020"])
        for name in seeding.LISTS:
            for entry in s[name]:
                self.assertEqual(entry["provenance"]["source"], "seed")
                self.assertTrue(entry["provenance"]["detail"], entry["id"])
        self.assertEqual(schema.errors(s, schema.load("subject")), [])

    def test_the_seed_is_deterministic(self):
        again = seeding.dump(seeding.merge(None, seeding.seed(self.corpus, SPEC)))
        self.assertEqual(again, (self.subjects / "transmissao-empresa.json").read_text(encoding="utf-8"))
        self.assertEqual(seeding.write_all(self.corpus, self.subjects, [SPEC], check=True), [])

    def test_word_matching_is_whole_words_singular_or_plural(self):
        pattern = seeding.words_pattern(["renda"])
        self.assertTrue(pattern.search(portal_fold("Limites de rendas aplicáveis")))
        self.assertIsNone(pattern.search(portal_fold("rendimentos prediais")))
        self.assertIsNone(seeding.words_pattern(["delegado"]).search(portal_fold("Delegação de poderes")))

    def test_a_lawyers_reading_survives_a_new_seed(self):
        s = copy.deepcopy(self.subject)
        block = {"v": 1, "kind": "subject_confirm", "as_of": AS_OF, "page": "materias/transmissao-empresa.html", "subject": s["slug"], "entry": "act:portaria/2020-1"}
        s = seeding.apply(s, block, "Maria Silva", "2026-12-11", role="regulamentação")
        moved = next(x for x in s["acts"] if x["id"] == "act:portaria/2020-1")
        self.assertEqual((moved["role"], moved["provenance"]["source"], moved["provenance"]["by"]), ("regulamentação", "jurista", "Maria Silva"))
        self.assertEqual(moved["provenance"]["was"]["rule"], "title")
        self.assertEqual(s["related_by_title"], [])
        s = seeding.apply(s, dict(block, kind="subject_withdraw", entry="art:ct/462"), "Maria Silva", "2026-12-11")
        self.assertEqual([w["id"] for w in s["withdrawn"]], ["art:ct/462"])
        self.assertEqual(schema.errors(s, schema.load("subject")), [])
        fresh = seeding.merge(s, seeding.seed(self.corpus, SPEC))
        self.assertIn("act:portaria/2020-1", [x["id"] for x in fresh["acts"] if x["provenance"]["source"] == "jurista"])
        self.assertNotIn("act:portaria/2020-1", [x["id"] for x in fresh["related_by_title"]])
        self.assertEqual([x["article"] for x in fresh["code_articles"]], ["463"])

    def test_apply_reads_the_block_of_an_issue_as_github_renders_it(self):
        body = "### Subject / Matéria\n\nX\n\n### For the project, do not edit / Para o projeto, não altere\n\n```json\n" + json.dumps({"v": 1, "kind": "subject_withdraw", "as_of": AS_OF, "page": "materias/x.html", "subject": "x", "entry": "act:lei/1"}) + "\n```\n"
        self.assertEqual(seeding.read_block(body)["entry"], "act:lei/1")
        with self.assertRaises(ValueError):
            seeding.read_block(body.replace("subject_withdraw", "anything"))

    def test_pages_exist_and_their_links_resolve(self):
        index = (self.out / "materias" / "index.html").read_text(encoding="utf-8")
        self.assertIn('href="transmissao-empresa.html"', index)
        for page in (self.out / "materias").glob("*.html"):
            for href in re.findall(r'href="(\.\./[^"#]+)', page.read_text(encoding="utf-8")):
                self.assertTrue((page.parent / href).resolve().exists(), f"{page.name}: {href}")
        self.assertIn('href="../ct/285.html"', self.html)
        self.assertIn('href="../ct/463.html"', self.html)

    def test_word_matches_are_listed_apart_and_labelled(self):
        rel = self.html.index('id="m-rel"')
        self.assertIn("Possivelmente relacionados (por título)", self.html)
        self.assertGreater(self.html.index("Portaria n.º 1/2020"), rel)
        self.assertLess(self.html.index("Lei n.º 13/2023"), rel)
        self.assertNotIn("Aviso n.º 2/2020", self.html)
        self.assertIn("Lista inicial gerada automaticamente, por rever por juristas", self.html)
        self.assertIn("Automático:", self.html)

    def test_the_page_escapes_what_comes_from_data(self):
        self.assertIn("Transmissão de empresa &lt;b&gt;&amp;&lt;/b&gt; estabelecimento", self.html)
        self.assertNotIn("<b>&</b>", self.html)

    def test_graph_data_follows_the_contract(self):
        graph = json.loads((self.out / "data" / "materias" / "transmissao-empresa.graph.json").read_text(encoding="utf-8"))
        ids = [n["id"] for n in graph["nodes"]]
        self.assertEqual(len(ids), len(set(ids)))
        for n in graph["nodes"]:
            self.assertIn(n["kind"], ("article", "act", "section"))
            self.assertIn(n["status"], ("in_force", "revoked", "missing", "outside"))
            if n["kind"] == "article":
                self.assertTrue((self.out / n["href"].split("#")[0]).exists(), n["href"])
        for edge in graph["edges"]:
            self.assertIn(edge["source"], ids)
            self.assertIn(edge["target"], ids)
            self.assertIn(edge["status"], ("ok", "revoked", "missing"))
        # Art. 285.º, on the effects of a transfer, cites art. 498.º (collective agreements after it).
        self.assertIn({"source": "ct/285", "target": "ct/498"}, [{"source": e["source"], "target": e["target"]} for e in graph["edges"]])

    def test_without_the_graph_component_the_list_is_shown(self):
        if materias.GRAPH_JS.exists():
            self.assertIn('data-graph="materias/transmissao-empresa.graph.json"', self.html)
        else:
            self.assertNotIn('class="pgraph"', self.html)
        self.assertIn("Remetem para fora desta matéria", self.html)
        self.assertIn('<a href="../ct/498.html">CT 498.º</a>', self.html)

    def test_committed_subjects_follow_the_schema(self):
        folder = seeding.SUBJECTS
        files = sorted(folder.glob("*.json"))
        self.assertEqual({p.stem for p in files}, {s["slug"] for s in seeding.SPECS})
        for path in files:
            subject = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(schema.errors(subject, schema.load("subject")), [], path.name)
            self.assertEqual(subject["slug"], path.stem)
            for name in seeding.LISTS:
                for entry in subject[name]:
                    p = entry["provenance"]
                    self.assertTrue(p.get("detail") if p["source"] == "seed" else p.get("by") and p.get("date"), entry["id"])


def portal_fold(text: str) -> str:
    return seeding.fold(text)


if __name__ == "__main__":
    unittest.main()
