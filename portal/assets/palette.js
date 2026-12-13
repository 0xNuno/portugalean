// Command palette: Ctrl-K / ⌘K (or "/" when not typing) on every page. Jump to an article
// ("1083 cc"), a code, a page, or run a full-text search. The data is the static JSON the site
// already has (search.json, codes.json) plus palette.json; it is fetched on first use.
(() => {
  const base = (document.querySelector('meta[name="portal-base"]') || {}).content || '';
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  let data = null;
  let loading = null;
  function load() {
    loading ||= Promise.all(['search.json', 'codes.json', 'palette.json'].map((f) => fetch(base + 'data/' + f).then((r) => r.json())))
      .then(([index, codes, extra]) => {
        const aliases = [];
        for (const [slug, c] of Object.entries(codes)) for (const a of [...c.aliases, c.name]) aliases.push([fold(a), slug]);
        aliases.sort((x, y) => y[0].length - x[0].length);
        data = {
          index: index.map((r) => ({ slug: r[0], key: r[1], label: r[2], epi: r[3], status: r[4], main: r[5] !== 0, head: fold(r[3]) })),
          codes, aliases,
          pages: extra.pages.map(([href, title, line]) => ({ href, title, line, f: fold(title + ' ' + line) })),
        };
      })
      .catch(() => { loading = null; });
    return loading;
  }

  // What the query names: an article ("art. 1083.º CC", "1083 cc", "10-A cirs"), a code, words.
  function parse(q) {
    let s = (' ' + fold(q) + ' ').replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2');
    let code = null;
    for (const [alias, slug] of data.aliases) {
      const re = new RegExp('(^|[^a-z0-9])' + reEsc(alias) + '(?=$|[^a-z0-9])');
      if (re.test(s)) { code = slug; s = s.replace(re, ' '); break; }
    }
    const m = s.match(/art(?:igo)?s?\.?\s*º?\s*(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/) || s.match(/(?:^|[^a-z0-9])(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/);
    const key = m ? m[1] + (m[2] ? '-' + m[2].toUpperCase() : '') : null;
    const rest = m ? s.replace(m[0], ' ') : s;
    const words = rest.replace(/\b(do|da|de|dos|das|o|a|e|artigo|art|n)\b/g, ' ').split(/[^a-z0-9*-]+/).filter((w) => w.length > 1);
    return { code, key, words };
  }

  function results(q) {
    const out = [];
    const page = (p) => ({ kind: 'Página', title: p.title, sub: p.line, href: base + p.href });
    const codeItem = (slug) => ({ kind: 'Código', title: data.codes[slug].name, sub: 'índice', href: `${base}${slug}/index.html` });
    if (!q.trim()) {
      return [...data.pages.map(page), ...Object.keys(data.codes).map(codeItem)];
    }
    const { code, key, words } = parse(q);
    const rank = (r) => (r.main ? 0 : 4) + (r.status === 'in_force' ? 0 : 2);
    if (key) {
      const hits = data.index.filter((r) => r.key === key && (!code || r.slug === code)).sort((a, b) => rank(a) - rank(b) || Object.keys(data.codes).indexOf(a.slug) - Object.keys(data.codes).indexOf(b.slug));
      for (const r of hits.slice(0, 9)) out.push({ kind: r.slug.toUpperCase(), title: r.label, sub: r.epi + (r.status === 'in_force' ? '' : ' · revogado'), href: `${base}${r.slug}/${encodeURIComponent(r.key)}.html` });
    }
    if (code && !key) out.push(codeItem(code));
    if (!key && words.length) {
      for (const p of data.pages) if (words.every((w) => new RegExp('(^|[^a-z0-9])' + reEsc(w.replace(/\*$/, ''))).test(p.f))) out.push(page(p));
      if (!code) for (const slug of Object.keys(data.codes)) if (words.every((w) => fold(data.codes[slug].name).includes(w))) out.push(codeItem(slug));
      const heads = data.index.filter((r) => (!code || r.slug === code) && words.every((w) => r.head.includes(w.replace(/\*$/, ''))));
      const first = words[0];
      heads.sort((a, b) => rank(a) + (a.head.startsWith(first) ? 0 : 1) - rank(b) - (b.head.startsWith(first) ? 0 : 1));
      for (const r of heads.slice(0, 6)) out.push({ kind: r.slug.toUpperCase(), title: r.label, sub: r.epi + (r.status === 'in_force' ? '' : ' · revogado'), href: `${base}${r.slug}/${encodeURIComponent(r.key)}.html` });
    }
    // Always offered last: the words in the text of every article.
    // For an article number the text search only helps when no article has that number.
    const text = key ? (out.length ? '' : q.trim()) : words.join(' ');
    if (text) {
      const params = new URLSearchParams({ q: text });
      if (code && !key) params.set('c', code);
      out.push({ kind: 'Texto', title: `Pesquisar «${text}» no texto`, sub: code && !key ? data.codes[code].name : 'todos os códigos', href: `${base}pesquisa.html?${params}` });
    }
    return out;
  }

  // ---- the dialog --------------------------------------------------------------------------
  let back = null;
  let box = null;
  let input = null;
  let list = null;
  let sel = 0;
  let items = [];
  let lastFocus = null;

  function build() {
    back = document.createElement('div');
    back.className = 'pal-back';
    back.hidden = true;
    back.innerHTML = `<div class="pal" role="dialog" aria-modal="true" aria-label="Ir para">
  <label class="sr" for="pal-q">Ir para um artigo, código ou página, ou pesquisar no texto</label>
  <input id="pal-q" type="text" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" placeholder="Artigo (1083 cc), código, página ou palavras">
  <ul id="pal-list" class="pal-list" role="listbox" aria-label="Resultados"></ul>
  <p class="pal-help" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> mover · <kbd>Enter</kbd> abrir · <kbd>Esc</kbd> fechar</p>
</div>`;
    document.body.appendChild(back);
    box = back.firstElementChild;
    input = back.querySelector('input');
    list = back.querySelector('ul');
    back.addEventListener('mousedown', (ev) => { if (ev.target === back) close(); });
    input.addEventListener('input', show);
    input.addEventListener('keydown', (ev) => {
      const n = items.length;
      if (ev.key === 'ArrowDown' && n) { sel = (sel + 1) % n; mark(); ev.preventDefault(); }
      else if (ev.key === 'ArrowUp' && n) { sel = (sel - 1 + n) % n; mark(); ev.preventDefault(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); go(ev.metaKey || ev.ctrlKey); }
      else if (ev.key === 'Escape') { ev.preventDefault(); close(); }
      else if (ev.key === 'Tab') ev.preventDefault(); // the dialog holds one control: keep focus in it
    });
    list.addEventListener('mousemove', (ev) => {
      const a = ev.target.closest('a');
      if (a && +a.dataset.i !== sel) { sel = +a.dataset.i; mark(); }
    });
  }

  function mark() {
    const links = [...list.querySelectorAll('a')];
    links.forEach((a, i) => a.setAttribute('aria-selected', i === sel ? 'true' : 'false'));
    if (links[sel]) { input.setAttribute('aria-activedescendant', links[sel].id); links[sel].scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  }

  async function show() {
    if (!data) {
      list.innerHTML = '<li class="pal-empty">A carregar…</li>';
      await load();
      if (!data) { list.innerHTML = '<li class="pal-empty">Não foi possível ler os dados do site.</li>'; return; }
    }
    items = results(input.value);
    sel = 0;
    list.innerHTML = items.length
      ? items.map((it, i) => `<li role="presentation"><a id="pal-${i}" data-i="${i}" role="option" href="${esc(it.href)}"><span class="pal-kind">${esc(it.kind)}</span><span class="pal-title">${esc(it.title)}</span>${it.sub ? `<span class="pal-sub">${esc(it.sub)}</span>` : ''}</a></li>`).join('')
      : '<li class="pal-empty">Nada encontrado</li>';
    mark();
  }

  function go(newTab) {
    const it = items[sel];
    if (!it) return;
    if (newTab) window.open(it.href, '_blank', 'noopener');
    else location.href = it.href;
  }

  function open() {
    if (!back) build();
    if (!back.hidden) { input.select(); return; }
    lastFocus = document.activeElement;
    back.hidden = false;
    document.documentElement.classList.add('pal-on');
    input.value = '';
    input.focus();
    show();
  }
  function close() {
    if (!back || back.hidden) return;
    back.hidden = true;
    document.documentElement.classList.remove('pal-on');
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  const typing = (el) => !!el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  // Registered on window in the capture phase, so that "/" opens the palette before the top
  // bar's own "/" handler (app.js) runs; that handler only focused the search box, and the
  // palette finds the same articles and more.
  window.addEventListener('keydown', (ev) => {
    if ((ev.key === 'k' || ev.key === 'K') && (mac ? ev.metaKey : ev.ctrlKey) && !ev.altKey && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (back && !back.hidden) close(); else open();
    } else if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !typing(document.activeElement) && !(back && !back.hidden)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      open();
    }
  }, true);

  // A visible way in, for those who do not know the shortcut (wide screens: on a phone the
  // search box in the top bar does the same).
  const top = document.querySelector('header.top');
  if (top) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pal-open';
    b.setAttribute('aria-label', `Ir para… (${mac ? '⌘K' : 'Ctrl+K'})`);
    b.innerHTML = `<kbd>${mac ? '⌘' : 'Ctrl'}</kbd><kbd>K</kbd>`;
    b.addEventListener('click', open);
    top.appendChild(b);
  }

  window.portalPalette = { open, close, parse: (q) => (data ? parse(q) : null), results: (q) => (data ? results(q) : []), load };
})();
