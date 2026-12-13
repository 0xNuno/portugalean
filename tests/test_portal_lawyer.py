"""The lawyer tools of the portal: the timeline of an article, the changes page and its Atom
feeds, the definitions and time limits found in the text, and "Ver também".

Extraction is tested on sentences of the codes as DRE serves them; the pages on the fixture
corpus; and, when `make import references` has been run, on the whole database."""

import re
import shutil
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from ptlaw import paths
from ptlaw.analysis.pipeline import extract_and_resolve
from tests.support import AS_OF, REAL_ROOT, Workspace, quiet

PORTAL = Path(__file__).resolve().parent.parent / "portal"
sys.path.insert(0, str(PORTAL))
import build as portal  # noqa: E402

portal.features.load()
from features import lawyer  # noqa: E402

ATOM = "{http://www.w3.org/2005/Atom}"
RFC3339 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$")
HREF = re.compile(r'href="([^"#]+)(?:#[^"]*)?"')


def terms(text: str) -> list[str]:
    return [text[d["start"]:d["end"]] for d in lawyer.definitions(text)]


def periods(text: str) -> list[tuple[str, str]]:
    return [(h["unit"], lawyer.period_label(h, text)) for h in lawyer.time_limits(text)]


class Definitions(unittest.TestCase):
    def test_entende_se_por_with_the_term_ended_by_the_definition(self):
        # Código Civil, art. 253.º, n.º 1.
        self.assertEqual(terms("1. Entende-se por dolo qualquer sugestão ou artifício que alguém empregue com a intenção ou consciência de induzir ou manter em erro o autor da declaração.\n"), ["dolo"])
        # Código do Trabalho, art. 200.º, n.º 1: "a" after a noun opens the definition.
        self.assertEqual(terms("1 - Entende-se por horário de trabalho a determinação das horas de início e termo do período normal de trabalho diário e do intervalo de descanso, bem como do descanso semanal. \n"), ["horário de trabalho"])

    def test_more_terms_in_the_same_sentence(self):
        # Código Civil, art. 204.º, n.º 2, and art. 1402.º.
        self.assertEqual(terms("2. Entende-se por prédio rústico uma parte delimitada do solo e as construções nele existentes que não tenham autonomia económica, e por prédio urbano qualquer edifício incorporado no solo, com os terrenos que lhe sirvam de logradouro. \n"),
                         ["prédio rústico", "prédio urbano"])
        self.assertEqual(terms("Sempre que dos títulos não resulte outro sentido, entende-se por uso contínuo o de todos os instantes; por uso diário, o de vinte e quatro horas a contar da meia-noite; por uso diurno ou nocturno, o que medeia entre o nascer e o pôr do Sol ou vice-versa"),
                         ["uso contínuo", "uso diário", "uso diurno ou nocturno"])

    def test_a_term_whose_end_is_not_plain_is_left_out(self):
        # Código do Trabalho, art. 367.º, n.º 2: "motivos de mercado, estruturais ou tecnológicos".
        self.assertEqual(terms("2 - Entende-se por motivos de mercado, estruturais ou tecnológicos os como tal referidos no n.º 2 do artigo 359.º\n"), [])

    def test_lists_of_defined_terms(self):
        # Código do IVA, art. 1.º, n.º 2 (guillemets and straight quotes).
        text = ("2 - Para efeitos das disposições relativas ao IVA, entende-se por:\na) «Território nacional» o território português, tal como é definido pelo artigo 5.º da Constituição da República Portuguesa;\n"
                "b) «Comunidade e território da Comunidade» o conjunto dos territórios nacionais dos Estados membros;\nc) 'País terceiro', um país não pertencente à União Europeia;\n3 - São ainda consideradas…")
        self.assertEqual(terms(text), ["Território nacional", "Comunidade e território da Comunidade", "País terceiro"])
        # Código do Trabalho, art. 262.º, n.º 2 (term, comma, article).
        text = "2 - Para efeito do disposto no número anterior, entende-se por: \na) Retribuição base, a prestação correspondente à actividade do trabalhador no período normal de trabalho; \nb) Diuturnidade, a prestação de natureza retributiva a que o trabalhador tenha direito com fundamento na antiguidade.\n"
        self.assertEqual(terms(text), ["Retribuição base", "Diuturnidade"])
        # Código Penal, art. 202.º (colon) and art. 255.º (dash), "considera-se:".
        self.assertEqual(terms("Para efeito do disposto nos artigos seguintes considera-se:\na) Valor elevado: aquele que exceder 50 unidades de conta avaliadas no momento da prática do facto;                                                   \nb) Valor consideravelmente elevado: aquele que exceder 200 unidades de conta"),
                         ["Valor elevado", "Valor consideravelmente elevado"])
        self.assertEqual(terms("Para efeito do disposto no presente capítulo considera-se:\na) Documento - a declaração corporizada em escrito, ou registada em disco;\nb) Notação técnica: a notação de um valor, de um peso ou de uma medida;\n"),
                         ["Documento", "Notação técnica"])

    def test_sub_items_belong_to_their_alinea(self):
        # Código de Processo Penal, art. 67.º-A, n.º 1.
        text = "1 - Considera-se:\na) 'Vítima':\ni) A pessoa singular que sofreu um dano;\nii) Os familiares de uma pessoa cuja morte tenha sido diretamente causada por um crime;\nb) 'Vítima especialmente vulnerável', a vítima cuja especial fragilidade resulte da sua idade;\n2 - Para os efeitos…"
        found = lawyer.definitions(text)
        self.assertEqual([text[d["start"]:d["end"]] for d in found], ["Vítima", "Vítima especialmente vulnerável"])
        self.assertIn("ii) Os familiares", text[found[0]["a"]:found[0]["b"]])

    def test_a_term_with_a_colon_takes_the_list_as_its_definition(self):
        # Código do IVA, art. 14.º, n.º 3: the alíneas are what the term means, not more terms.
        text = "3 - Para efeitos do estabelecido neste Código, entende-se por bens de abastecimento:\na) As provisões de bordo, sendo considerados como tais os produtos destinados exclusivamente ao consumo;\nb) Os combustíveis, carburantes, lubrificantes;\n4 - Outra coisa."
        found = lawyer.definitions(text)
        self.assertEqual([text[d["start"]:d["end"]] for d in found], ["bens de abastecimento"])
        self.assertIn("b) Os combustíveis", text[found[0]["a"]:found[0]["b"]])

    def test_denomina_se(self):
        # Código do Trabalho, art. 201.º, n.º 2.
        self.assertEqual(terms("2 - O período de funcionamento de estabelecimento de venda ao público denomina-se período de abertura. \n"), ["período de abertura"])

    def test_what_is_not_a_definition(self):
        # Código de Processo Civil, art. 670.º, n.º 5; Código Penal, art. 287.º, n.º 4; Código Civil, art. 1775.º, n.º 2.
        self.assertEqual(terms("5 - A decisão impugnada através de incidente manifestamente infundado considera-se, para todos os efeitos, transitada em julgado. \r"), [])
        self.assertEqual(terms("4 - Considera-se:\r\na) Uma aeronave em voo desde o momento em que, terminado o embarque, tenham sido fechadas todas as portas exteriores"), [])
        self.assertEqual(terms("2 - Caso outra coisa não resulte dos documentos apresentados, entende-se que os acordos se destinam tanto ao período da pendência do processo como ao período posterior."), [])


class TimeLimits(unittest.TestCase):
    def test_the_usual_forms(self):
        # Código de Processo Civil, art. 1102.º, n.º 1; art. 380.º; Código do Trabalho, art. 534.º.
        self.assertEqual(periods("1 - Se o requerimento inicial não tiver sido entregue pelo cabeça de casal, este é advertido, no ato da sua citação, de que, no prazo de 30 dias, deve:"), [("dias", "30 dias")])
        self.assertEqual(periods("o juiz decide dentro de vinte e quatro horas"), [("horas", "24 horas")])
        self.assertEqual(periods("com a antecedência mínima de cinco dias úteis"), [("dias", "5 dias úteis")])
        self.assertEqual(periods("nos 30 ou 60 dias seguintes à cessação"), [("dias", "30 ou 60 dias")])
        self.assertEqual(periods("é aplicável ao adquirente até ao termo do respectivo prazo de vigência"), [])
        self.assertEqual(periods("Decorridos três meses sobre a data"), [("meses", "3 meses")])
        self.assertEqual(periods("pelo prazo de um a cinco anos"), [("anos", "1 a 5 anos")])
        self.assertEqual(periods("dentro do prazo de um ano a contar"), [("anos", "1 ano")])

    def test_calendar_limits(self):
        # Código do IRS: declarations "até ao final do mês de fevereiro", "até 31 de dezembro".
        self.assertEqual(periods("até ao final do mês de fevereiro de cada ano"), [("data", "até ao final do mês de fevereiro")])
        self.assertEqual(periods("Até 31 de dezembro do ano anterior"), [("data", "Até 31 de dezembro")])

    def test_durations_that_are_not_time_limits(self):
        # Código Penal: a penalty; Código do Trabalho, art. 36.º, n.º 1, b): the definition of a state.
        self.assertEqual(periods("é punido com pena de prisão de 1 a 8 anos"), [])
        self.assertEqual(periods("b) Trabalhadora puérpera, a trabalhadora parturiente e durante um período de 120 dias subsequentes ao parto"), [])

    def test_number_words(self):
        self.assertEqual(lawyer.number("cento e oitenta"), 180)
        self.assertEqual(lawyer.number("quarenta e oito"), 48)
        self.assertEqual(lawyer.number("30 ou 15"), 30)

    def test_marked_escapes_the_text(self):
        text = 'prazo de 10 dias se "a" > b & c'
        self.assertEqual(lawyer.marked(text, 0, len(text), 0, 16), "<mark>prazo de 10 dias</mark> se &quot;a&quot; &gt; b &amp; c")


class Pages(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = Workspace().__enter__()
        cls.addClassCleanup(cls.ws.__exit__)
        extract_and_resolve(log=quiet)
        cls.out = Path(tempfile.mkdtemp(prefix="portal-lawyer-")) / "lei"
        cls.addClassCleanup(shutil.rmtree, cls.out.parent, True)
        cls.corpus = portal.build(paths.DB_PATH, AS_OF, cls.out)

    def read(self, rel: str) -> str:
        return (self.out / rel).read_text(encoding="utf-8")

    def test_the_timeline_lists_every_amendment_newest_first(self):
        # Código do Trabalho, art. 285.º: Leis n.os 14/2018, 18/2021 and 13/2023; the wording of 3 Apr 2023 is Lei n.º 13/2023's.
        page = self.read("ct/285.html")
        timeline = page[page.index('class="tl"'):]
        timeline = timeline[:timeline.index("</section>")]
        acts = re.findall(r">(Lei n\.º [\d/]+)</a>", timeline)
        self.assertEqual(acts, ["Lei n.º 13/2023", "Lei n.º 18/2021", "Lei n.º 14/2018"])
        now = re.findall(r'<li class="tl-i now">.*?</li>', timeline)
        self.assertEqual(len(now), 1)
        self.assertIn("Lei n.º 13/2023", now[0])
        self.assertIn("redação atual", now[0])
        self.assertIn("efeitos a 1 mai 2023", now[0])

    def test_changes_page_and_follow_links(self):
        page = self.read("alteracoes.html")
        self.assertIn("<h1>Alterações</h1>", page)
        self.assertIn('href="alteracoes.html" aria-current="page"', page)
        self.assertIn('type="application/atom+xml"', page)
        # The full report's pending repeals are listed when it is committed.
        for p in (self.corpus.full_report or {}).get("pending_repeals", []):
            self.assertIn(portal.e(p["name"]), page)
        toc = self.read("ct/index.html")
        self.assertIn('href="../feeds/ct.xml"', toc)
        self.assertIn("Seguir este código", toc)

    def test_events_group_one_act_per_code(self):
        groups = lawyer.events(self.corpus)
        lei13 = [g for g in groups if g["act"] == "Lei n.º 13/2023"]
        self.assertEqual(len(lei13), 1)
        self.assertEqual({p for p, _ in lei13[0]["items"]}, {"pt/lei/7/2009#b1/art-3", "pt/lei/7/2009#b1/art-285"})
        self.assertEqual(lei13[0]["effective"], "2023-05-01")
        self.assertEqual([g["when"] for g in groups], sorted((g["when"] for g in groups), reverse=True))

    def test_feeds_are_valid_atom(self):
        files = sorted((self.out / "feeds").glob("*.xml"))
        self.assertEqual({f.stem for f in files}, {"todos", *self.corpus.slugs})
        ids = set()
        for f in files:
            root = ET.parse(f).getroot()
            self.assertEqual(root.tag, ATOM + "feed")
            for tag in ("id", "title", "updated", "author"):
                self.assertIsNotNone(root.find(ATOM + tag), f"{f.name}: {tag}")
            self.assertRegex(root.find(ATOM + "updated").text, RFC3339)
            entries = root.findall(ATOM + "entry")
            stamps = [e.find(ATOM + "updated").text for e in entries]
            self.assertEqual(stamps, sorted(stamps, reverse=True), f.name)
            for entry in entries:
                for tag in ("id", "title", "updated", "content"):
                    self.assertIsNotNone(entry.find(ATOM + tag), f"{f.name}: entry {tag}")
                self.assertRegex(entry.find(ATOM + "updated").text, RFC3339)
                self.assertEqual(entry.find(ATOM + "content").get("type"), "html")
                key = (f.name, entry.find(ATOM + "id").text)
                self.assertNotIn(key, ids)
                ids.add(key)
                self.assertTrue(entry.find(ATOM + "id").text.startswith("urn:uuid:"))
        ct = ET.parse(self.out / "feeds" / "ct.xml").getroot()
        self.assertTrue(ct.findall(ATOM + "entry"))
        content = ct.find(ATOM + "entry").find(ATOM + "content").text
        self.assertIn('href="../ct/', content)  # relative to the feed: no site address is set

    def test_feed_ids_are_stable_across_builds(self):
        out = Path(tempfile.mkdtemp(prefix="portal-lawyer-2-")) / "lei"
        self.addCleanup(shutil.rmtree, out.parent, True)
        portal.build(paths.DB_PATH, AS_OF, out)
        self.assertEqual((out / "feeds" / "todos.xml").read_bytes(), (self.out / "feeds" / "todos.xml").read_bytes())

    def test_time_limits_pages(self):
        index = self.read("prazos.html")
        self.assertIn('href="prazos/cpc.html"', index)
        page = self.read("prazos/cpc.html")
        # Código de Processo Civil, art. 1102.º, n.º 1: "no prazo de 30 dias".
        self.assertIn('<mark>prazo de 30 dias</mark>', page)
        self.assertIn('href="../cpc/1102.html#n-1"', page)
        self.assertIn('data-unit="dias"', page)
        self.assertIn("não calcula prazos", page)

    def test_definitions_page(self):
        page = self.read("definicoes.html")
        self.assertIn("<h1>Definições</h1>", page)
        self.assertIn('id="lw-q"', page)

    def test_links_on_the_new_pages_exist(self):
        for rel in ["alteracoes.html", "definicoes.html", "prazos.html", *[f"prazos/{s}.html" for s in self.corpus.slugs if (self.out / "prazos" / f"{s}.html").exists()]]:
            page = self.out / rel
            for href in HREF.findall(page.read_text(encoding="utf-8")):
                if href.startswith(("http", "data:")):
                    continue
                self.assertTrue((page.parent / href).resolve().exists(), f"{rel}: {href}")

    def test_see_also_excludes_direct_links(self):
        c = self.corpus
        cites, cited = lawyer.citation_graph(c)
        for slug in c.slugs:
            for a in c.articles[c.by_slug[slug]["id"]]:
                for b, n, via in lawyer.related(c, a["id"]):
                    self.assertNotEqual(b, a["id"])
                    self.assertNotIn(b, cites[a["id"]] | cited[a["id"]])
                    self.assertGreaterEqual(n, 1)
        # Código Civil, art. 1937.º and art. 2195.º both cite art. 2192.º, which only they cite.
        found = [b for b, _, _ in lawyer.related(c, "pt/dec-lei/47344/1966#b1/art-1937")]
        self.assertIn("pt/dec-lei/47344/1966#b1/art-2195", found)
        page = self.read("cc/1937.html")
        self.assertIn("Ver também", page)
        self.assertIn("citam e são citados pelos mesmos", page)


DB = REAL_ROOT / "build" / "ptlaw.sqlite"


@unittest.skipUnless(DB.exists(), "needs `make import references`")
class WholeCorpus(unittest.TestCase):
    """On the nine codes: a few definitions and limits a lawyer would look for are found."""

    @classmethod
    def setUpClass(cls):
        cls.c = portal.Corpus(DB, AS_OF)
        cls.defs = lawyer.all_definitions(cls.c)
        cls.limits = lawyer.all_time_limits(cls.c)

    def test_known_definitions(self):
        found = {(d["article"]["id"], d["text"][d["start"]:d["end"]]) for d in self.defs}
        for aid, term in [("pt/dec-lei/47344/1966#b1/art-253", "dolo"), ("pt/dec-lei/47344/1966#b1/art-2156", "legítima"),
                          ("pt/lei/7/2009#b1/art-29", "assédio"), ("pt/dec-lei/78/1987#b1/art-1", "Suspeito"),
                          ("pt/lei/7/2009#b1/art-442", "Sindicato")]:
            self.assertIn((aid, term), found)
        # Every term is short and starts with a letter: a cut in the wrong place would show here.
        for d in self.defs:
            term = d["text"][d["start"]:d["end"]]
            self.assertLessEqual(len(term.split()), 12, term)
            self.assertRegex(term, r"^\w", term)

    def test_known_time_limits(self):
        found = {(h["article"]["id"], h["unit"], h["value"]) for h in self.limits}
        # Código de Processo Penal, art. 411.º: an appeal within 30 days; Código do Trabalho, art. 387.º: 60 days to contest a dismissal.
        self.assertIn(("pt/dec-lei/78/1987#b1/art-411", "dias", 30), found)
        self.assertIn(("pt/lei/7/2009#b1/art-387", "dias", 60), found)

    def test_wording_not_yet_in_force_is_flagged(self):
        # CPC art. 549.º shows the wording of Decreto-Lei n.º 222/2026, which takes effect on 10 Jun 2027.
        article = self.c.provisions["pt/lei/41/2013#b1/art-549"]
        if not any(a["effective_date"] and a["effective_date"] > AS_OF for a in self.c.amendments[article["id"]]):
            self.skipTest("no scheduled amendment of CPC 549.º in this snapshot")
        page = portal.article_page(self.c, article, None, None)
        self.assertIn("só produz efeitos a", page)
