// Search box and citation previews. No dependencies; the data is static JSON next to the pages.
(() => {
  const base = document.querySelector('meta[name="portal-base"]').content;
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let data = null;
  async function load() {
    if (!data) {
      const [index, codes] = await Promise.all([
        fetch(base + 'data/search.json').then((r) => r.json()),
        fetch(base + 'data/codes.json').then((r) => r.json()),
      ]);
      const aliases = [];
      for (const [slug, c] of Object.entries(codes)) for (const a of c.aliases) aliases.push([fold(a), slug]);
      aliases.sort((x, y) => y[0].length - x[0].length);
      data = { index: index.map((r) => ({ slug: r[0], key: r[1], label: r[2], epi: r[3], status: r[4], main: r[5] !== 0, text: fold(r[2] + ' ' + r[3]), head: fold(r[3]) })), codes, aliases };
    }
    return data;
  }

  // "art. 1937 cc", "1937.º do Código Civil", "10-A cirs", "arrendamento cc"
  function search(q) {
    let s = (' ' + fold(q) + ' ').replace(/(\d)\.(\d{3})(?!\d)/g, '$1$2'); // 1.069 -> 1069
    let code = null;
    for (const [alias, slug] of data.aliases) {
      const re = new RegExp('(^|[^a-z0-9])' + reEsc(alias) + '(?=$|[^a-z0-9])');
      if (re.test(s)) { code = slug; s = s.replace(re, ' '); break; }
    }
    // "n.º 2 do artigo 1074.º": the number after "artigo" is the article; else the first number.
    const m = s.match(/art(?:igo)?s?\.?\s*º?\s*(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/) || s.match(/(?:^|[^a-z0-9])(\d{1,4})\s*\.?\s*[ºo°]?\s*(?:-\s*([a-z])(?![a-z]))?(?![0-9])/);
    let hits = [];
    if (m) {
      const key = m[1] + (m[2] ? '-' + m[2].toUpperCase() : '');
      hits = data.index.filter((r) => r.key === key && (!code || r.slug === code));
    } else {
      const words = s.replace(/\b(do|da|de|dos|das|o|a|e|artigo|art)\b/g, ' ').split(/\s+/).filter((w) => w.length > 2);
      if (words.length) hits = data.index.filter((r) => (!code || r.slug === code) && words.every((w) => r.text.includes(w)));
      else if (code) return { code, hits: [] };
    }
    // The code's own articles before the approving decree's, in force before repealed, and
    // a heading that starts with the word before one that only contains it.
    const first = m ? '' : (s.trim().split(/\s+/).find((w) => w.length > 2) || '');
    const rank = (r) => (r.main ? 0 : 4) + (r.status === 'in_force' ? 0 : 2) + (first && !r.head.startsWith(first) ? 1 : 0);
    hits.sort((a, b) => rank(a) - rank(b));
    return { code, hits: hits.slice(0, 12) };
  }

  function wire(form) {
    const input = form.querySelector('input');
    const list = form.querySelector('.hits');
    let sel = -1;
    const links = () => [...list.querySelectorAll('a')];
    const mark = () => links().forEach((a, i) => { a.setAttribute('role', 'option'); a.id = `${list.id}-${i}`; a.setAttribute('aria-selected', i === sel ? 'true' : 'false'); if (i === sel) input.setAttribute('aria-activedescendant', a.id); });
    async function show() {
      const q = input.value.trim();
      if (!q) { list.hidden = true; return; }
      await load();
      const { code, hits } = search(q);
      sel = hits.length ? 0 : -1;
      let html = hits.map((r) => `<li><a href="${base}${r.slug}/${encodeURIComponent(r.key)}.html"><b>${r.slug.toUpperCase()}</b> ${esc(r.label)} <span>${esc(r.epi)}${r.status === 'in_force' ? '' : ' · revogado'}</span></a></li>`).join('');
      if (!hits.length && code) html = `<li><a href="${base}${code}/index.html">${esc(data.codes[code].name)} <span>índice</span></a></li>`, sel = 0;
      list.innerHTML = html || '<li class="empty">Nada encontrado</li>';
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark();
    }
    input.addEventListener('input', show);
    input.addEventListener('focus', () => { load(); if (input.value) show(); });
    input.addEventListener('keydown', (ev) => {
      const n = links().length;
      if (ev.key === 'ArrowDown' && n) { sel = (sel + 1) % n; mark(); ev.preventDefault(); }
      if (ev.key === 'ArrowUp' && n) { sel = (sel - 1 + n) % n; mark(); ev.preventDefault(); }
      if (ev.key === 'Escape') { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await show();
      const target = links()[Math.max(sel, 0)];
      if (target) location.href = target.href;
    });
    document.addEventListener('click', (ev) => { if (!form.contains(ev.target)) list.hidden = true; });
    return { input, show };
  }

  const forms = [...document.querySelectorAll('form.find')].map(wire);
  const q = new URLSearchParams(location.search).get('q');
  if (q && forms.length) {
    const main = forms[forms.length - 1];
    main.input.value = q;
    main.show();
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) {
      ev.preventDefault();
      forms[forms.length - 1].input.focus();
    }
  });

  // Preview of the cited unit on hover or keyboard focus.
  let pop = null;
  function open(ev) {
    const a = ev.currentTarget;
    const [head, ...rest] = a.dataset.p.split('\n');
    pop = document.createElement('div');
    pop.className = 'pop';
    pop.setAttribute('role', 'tooltip');
    pop.innerHTML = `<b>${esc(head)}</b>${esc(rest.join('\n'))}`;
    document.body.appendChild(pop);
    const r = a.getBoundingClientRect();
    const w = Math.min(380, document.documentElement.clientWidth - 24);
    pop.style.maxWidth = w + 'px';
    const left = Math.min(Math.max(12, r.left + window.scrollX), window.scrollX + document.documentElement.clientWidth - w - 12);
    pop.style.left = left + 'px';
    pop.style.top = r.bottom + window.scrollY + 8 + 'px';
  }
  function close() { if (pop) { pop.remove(); pop = null; } }
  for (const a of document.querySelectorAll(".ref[data-p]")) {
    a.addEventListener('mouseenter', open);
    a.addEventListener('focus', open);
    a.addEventListener('mouseleave', close);
    a.addEventListener('blur', close);
  }
})();
