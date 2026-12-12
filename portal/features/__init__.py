"""Extension points for the portal. A feature lives in its own module here and registers what
it adds; portal/build.py calls the registered functions at fixed places. No feature edits
another's module, so features can be written, reviewed and removed one at a time.

Each module is imported by `load()` below, listed in MODULES. A module registers with the
decorators in this file:

    @article(slot, order)    fn(c, article, base) -> str      html added to every article page
    @page(order)             fn(c, out) -> None               writes its own pages and data under out
    @home(order)             fn(c) -> str                     html section on the home page
    @toc(order)              fn(c, inst) -> str               html added to a code's contents page
    nav(href, label, order)                                    a link in the top bar
    tool(href, title, line, order)                             an entry in the home page's tool list
    script(name, kinds)                                        an asset script on pages of these kinds

Article slots, in page order: "head" (under the properties), "after_text", "sections" (with
"Citado por" and "Remete para"), "end" (above the pager).
Page kinds: "article", "toc", "home", "check", "review", "ask", and any kind a feature
passes to frame(); "all" matches every page.
Lower `order` comes first. Stylesheets in portal/assets/css/*.css are appended to style.css.
"""

from __future__ import annotations

import importlib
from collections import defaultdict

MODULES = [
    "graph",       # the citation graph: a map of the codes, an article's neighbourhood
    "acts",        # every consolidated act, chains of references to other acts
    "materias",    # subject pages that gather a regime across codes and acts
    "contribute",  # ways for readers to send corrections and additions
    "tools",       # full-text search, citation copy, working folder, command palette
    "lawyer",      # timeline, recent changes, feeds, definitions, see also, time limits
    "site",        # home, method and API pages, review queue, check export
]

ARTICLE: dict[str, list] = defaultdict(list)
PAGES: list = []
HOME: list = []
TOC: list = []
NAV: list = []
TOOLS: list = []
SCRIPTS: list = []
_loaded = False


def _add(bucket: list, order: int, fn):
    bucket.append((order, fn))
    bucket.sort(key=lambda x: x[0])
    return fn


def article(slot: str, order: int = 50):
    if slot not in ("head", "after_text", "sections", "end"):
        raise ValueError(f"unknown article slot {slot}")
    return lambda fn: _add(ARTICLE[slot], order, fn)


def page(order: int = 50):
    return lambda fn: _add(PAGES, order, fn)


def home(order: int = 50):
    return lambda fn: _add(HOME, order, fn)


def toc(order: int = 50):
    return lambda fn: _add(TOC, order, fn)


def nav(href: str, label: str, order: int = 50) -> None:
    _add(NAV, order, (href, label))


def tool(href: str, title: str, line: str, order: int = 50) -> None:
    _add(TOOLS, order, (href, title, line))


def script(name: str, kinds: tuple[str, ...] = ("all",)) -> None:
    SCRIPTS.append((name, kinds))


def scripts_for(kind: str) -> list[str]:
    return [name for name, kinds in SCRIPTS if "all" in kinds or kind in kinds]


def load() -> None:
    """Import every feature module once; a missing module is skipped, so a feature can be removed by deleting its file."""
    global _loaded
    if _loaded:
        return
    _loaded = True
    for name in MODULES:
        try:
            importlib.import_module(f"features.{name}")
        except ModuleNotFoundError as err:
            if err.name != f"features.{name}":
                raise


def render(bucket: list, *args) -> str:
    return "".join(fn(*args) or "" for _, fn in bucket)
