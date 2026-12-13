// PortalGraph: a small citation graph drawn as SVG, in plain JS (no library, no request but the
// data file next to the page). Used by the article pages ("Ligações"), the map page when an
// article is focused, and by any page that puts this element in its HTML:
//
//   <div class="pgraph" data-graph="PATH" data-focus="ID" data-height="420"></div>
//
// which is fetched from base + "data/" + PATH when it scrolls into view. The data:
//   {"nodes": [{"id", "label", "sub", "href", "kind": "article|act|section", "code",
//               "status": "in_force|revoked|missing|outside", "group"}],
//    "edges": [{"source", "target", "status": "ok|revoked|missing", "n"}]}
// `href` is relative to the portal's base, or an absolute https address (acts on DRE).
// Optional on nodes: "short" (label without the code, used when opts.code is the node's code),
// "cites" and "cited" (totals, shown on the card).
//
// The layout is a force layout computed before anything is drawn, deterministic for the same
// data (no Math.random), for up to about 200 nodes. With a focus, what cites it sits on its left
// and what it cites on its right, so the arrows read left to right.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const doc = typeof document !== 'undefined' ? document : null;
  const meta = doc && doc.querySelector('meta[name="portal-base"]');
  const base = meta ? meta.content : '';
  const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const STATUS_PT = { in_force: 'em vigor', revoked: 'revogado', missing: 'não existe', outside: 'fora desta seleção' };
  const FONT = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, system-ui, sans-serif';

  let measurer = null;
  function textWidth(s) {
    if (!measurer && doc) {
      const c = doc.createElement('canvas');
      measurer = c.getContext && c.getContext('2d');
      if (measurer) measurer.font = FONT;
    }
    return measurer ? measurer.measureText(s).width : s.length * 6.4;
  }

  const absolute = (href) => /^https?:\/\//.test(href || '');
  const resolve = (href) => (!href ? null : absolute(href) ? href : base + href);

  // ---- layout: pure, so it can be tested without a browser --------------------------------

  function layout(data, opts = {}) {
    const W = opts.width || 640;
    const H = opts.height || 360;
    const nodes = data.nodes.map((n) => ({ ...n }));
    const at = new Map(nodes.map((n, i) => [n.id, i]));
    const edges = data.edges
      .filter((e) => at.has(e.source) && at.has(e.target) && e.source !== e.target)
      .map((e) => ({ ...e, s: at.get(e.source), t: at.get(e.target) }));
    const N = nodes.length;
    const deg = new Array(N).fill(0);
    const adj = nodes.map(() => []);
    for (const e of edges) { deg[e.s]++; deg[e.t]++; adj[e.s].push(e.t); adj[e.t].push(e.s); }
    const f = opts.focus != null && at.has(opts.focus) ? at.get(opts.focus) : -1;

    // Side of the focus: -1 cites it (left), +1 is cited by it (right), 0 both or unrelated.
    const side = new Array(N).fill(0);
    const depth = new Array(N).fill(Infinity);
    if (f >= 0) {
      depth[f] = 0;
      const into = new Set(), from = new Set();
      for (const e of edges) {
        if (e.t === f) { into.add(e.s); depth[e.s] = 1; }
        if (e.s === f) { from.add(e.t); depth[e.t] = 1; }
      }
      for (const i of into) side[i] = from.has(i) ? 0 : -1;
      for (const i of from) side[i] = into.has(i) ? 0 : 1;
      // Two steps away: on the side of the neighbour it came through.
      const queue = nodes.map((_, i) => i).filter((i) => depth[i] === 1);
      while (queue.length) {
        const i = queue.shift();
        for (const j of adj[i]) if (depth[j] === Infinity) { depth[j] = depth[i] + 1; side[j] = side[i]; queue.push(j); }
      }
    }

    for (let i = 0; i < N; i++) {
      const n = nodes[i];
      n.deg = deg[i];
      n.side = side[i];
      n.depth = depth[i];
      n.r = i === f ? 8 : n.kind === 'section' ? 9 : n.kind === 'act' ? 5.5 : Math.min(4.2 + 1.4 * Math.sqrt(deg[i]), 10.5);
    }

    // Start: a column per side, in a stable order; without a focus, a sunflower spiral.
    const cx = W / 2, cy = H / 2;
    const order = (a, b) => (nodes[a].depth - nodes[b].depth) || (deg[b] - deg[a]) || (nodes[a].id < nodes[b].id ? -1 : 1);
    if (f >= 0) {
      for (const s of [-1, 0, 1]) {
        const col = nodes.map((_, i) => i).filter((i) => i !== f && side[i] === s).sort(order);
        col.forEach((i, k) => {
          const t = (k + 1) / (col.length + 1);
          if (s === 0) {
            nodes[i].x = cx + (k % 2 ? 1 : -1) * 12 * Math.ceil(k / 2);
            nodes[i].y = k % 2 ? cy + Math.min(H * 0.32, 90) : cy - Math.min(H * 0.32, 90);
          } else {
            nodes[i].x = cx + s * Math.min(W * (nodes[i].depth > 1 ? 0.4 : 0.28), (nodes[i].depth > 1 ? 3.6 : 2.1) * Math.max(46, Math.min(Math.sqrt(W * H / Math.max(N, 1)) * 0.62, 110)));
            nodes[i].y = cy + (t - 0.5) * Math.min(H * 0.8, 40 * col.length);
          }
        });
      }
      nodes[f].x = cx; nodes[f].y = cy;
    } else {
      const ids = nodes.map((_, i) => i).sort((a, b) => ((nodes[a].group || '') < (nodes[b].group || '') ? -1 : (nodes[a].group || '') > (nodes[b].group || '') ? 1 : order(a, b)));
      ids.forEach((i, k) => {
        const rr = Math.sqrt((k + 0.5) / N) * Math.min(W, H) * 0.42;
        const a = k * 2.399963;
        nodes[i].x = cx + Math.cos(a) * rr * (W / Math.min(W, H)) * 0.9;
        nodes[i].y = cy + Math.sin(a) * rr;
      });
    }

    // Forces (Fruchterman-Reingold, with a pull to each node's side and group).
    const area = W * H;
    // The ideal distance between neighbours: from the room per node, but a handful of nodes
    // should stay close together rather than fly to the corners.
    const k = Math.max(46, Math.min(Math.sqrt(area / Math.max(N, 1)) * 0.62, 110));
    const reach1 = Math.min(W * 0.27, k * 2.1), reach2 = Math.min(W * 0.42, k * 3.6);
    const groups = new Map();
    nodes.forEach((n, i) => { if (n.group) (groups.get(n.group) || groups.set(n.group, []).get(n.group)).push(i); });
    const ROUNDS = 320;
    const dx = new Float64Array(N), dy = new Float64Array(N);
    for (let it = 0; it < ROUNDS; it++) {
      const heat = 1 - it / ROUNDS;
      dx.fill(0); dy.fill(0);
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          let ex = nodes[i].x - nodes[j].x, ey = nodes[i].y - nodes[j].y;
          let d2 = ex * ex + ey * ey;
          if (d2 < 0.01) { ex = (i - j) * 0.1; ey = 0.1; d2 = ex * ex + ey * ey; }
          const d = Math.sqrt(d2);
          let push = (k * k) / d2;
          const room = nodes[i].r + nodes[j].r + 12;
          if (d < room) push += (room - d) / d * 0.9;
          dx[i] += ex * push; dy[i] += ey * push;
          dx[j] -= ex * push; dy[j] -= ey * push;
        }
      }
      for (const e of edges) {
        const a = nodes[e.s], b = nodes[e.t];
        const ex = b.x - a.x, ey = b.y - a.y;
        const d = Math.sqrt(ex * ex + ey * ey) || 0.01;
        const pull = d / k;
        dx[e.s] += ex * pull; dy[e.s] += ey * pull;
        dx[e.t] -= ex * pull; dy[e.t] -= ey * pull;
      }
      for (const members of groups.values()) {
        if (members.length < 2) continue;
        let gx = 0, gy = 0;
        for (const i of members) { gx += nodes[i].x; gy += nodes[i].y; }
        gx /= members.length; gy /= members.length;
        for (const i of members) { dx[i] += (gx - nodes[i].x) * 0.6; dy[i] += (gy - nodes[i].y) * 0.6; }
      }
      const temp = Math.max(W, H) * 0.08 * heat + 0.5;
      for (let i = 0; i < N; i++) {
        if (i === f) continue;
        const n = nodes[i];
        if (f >= 0) {
          const goal = n.side === 0 ? cx : cx + n.side * (n.depth > 1 ? reach2 : reach1);
          dx[i] += (goal - n.x) * (n.side === 0 ? 0.6 : 1.4);
        } else {
          dx[i] += (cx - n.x) * 0.25;
        }
        dy[i] += (cy - n.y) * 0.35;
        const m = Math.sqrt(dx[i] * dx[i] + dy[i] * dy[i]) || 1;
        const step = Math.min(m, temp);
        n.x += dx[i] / m * step;
        n.y += dy[i] / m * step;
        const pad = n.r + 6;
        n.x = Math.max(pad, Math.min(W - pad, n.x));
        n.y = Math.max(pad + 4, Math.min(H - pad - 4, n.y));
      }
    }

    placeLabels(nodes, W, H, opts);
    return { nodes, edges, width: W, height: H, focus: f };
  }

  // Labels that do not collide: most important first, each tries its outer side, then the
  // other side, then above and below; one that fits nowhere is left to the hover card.
  function placeLabels(nodes, W, H, opts) {
    const boxes = [];
    const hit = (b) => boxes.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
    const dots = nodes.map((n) => ({ x: n.x - n.r, y: n.y - n.r, w: 2 * n.r, h: 2 * n.r, n }));
    const order = nodes.map((n, i) => i).sort((a, b) => (nodes[b].depth === 0) - (nodes[a].depth === 0) || (nodes[a].kind === 'section' ? -1 : 0) - (nodes[b].kind === 'section' ? -1 : 0) || nodes[b].deg - nodes[a].deg || (nodes[a].id < nodes[b].id ? -1 : 1));
    for (const i of order) {
      const n = nodes[i];
      n.text = labelOf(n, opts);
      const w = textWidth(n.text) + 2, h = 14;
      const right = { x: n.x + n.r + 4, y: n.y - h / 2, w, h, anchor: 'start' };
      const left = { x: n.x - n.r - 4 - w, y: n.y - h / 2, w, h, anchor: 'end' };
      const above = { x: n.x - w / 2, y: n.y - n.r - 3 - h, w, h, anchor: 'middle' };
      const below = { x: n.x - w / 2, y: n.y + n.r + 3, w, h, anchor: 'middle' };
      const tries = n.side < 0 ? [left, above, below, right] : n.side > 0 ? [right, above, below, left] : n.depth === 0 ? [below, above, right, left] : [right, left, above, below];
      n.box = null;
      for (const b of tries) {
        if (b.x < 2 || b.x + b.w > W - 2 || b.y < 0 || b.y + b.h > H) continue;
        if (hit(b) || dots.some((d) => d.n !== n && b.x < d.x + d.w && b.x + b.w > d.x && b.y < d.y + d.h && b.y + b.h > d.y)) continue;
        boxes.push(b);
        n.box = b;
        break;
      }
    }
  }

  function labelOf(n, opts) {
    const text = opts.code && n.code === opts.code && n.short ? n.short : n.label || n.id;
    return n.kind === 'act' ? text + ' ↗' : text;
  }

  // ---- drawing ------------------------------------------------------------------------------

  let serial = 0;
  function el(tag, attrs, parent) {
    const x = doc.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) x.setAttribute(k, v);
    if (parent) parent.appendChild(x);
    return x;
  }

  function edgeClass(e, nodes) {
    if (e.status === 'revoked' || e.status === 'missing') return e.status;
    const a = nodes[e.s].code, b = nodes[e.t].code;
    return a && b && a !== b ? 'x' : 'ok';
  }

  // The path from the edge of one circle to just short of the other, bent when both directions exist.
  function edgePath(e, nodes, both) {
    const a = nodes[e.s], b = nodes[e.t];
    let ex = b.x - a.x, ey = b.y - a.y;
    const d = Math.sqrt(ex * ex + ey * ey) || 1;
    ex /= d; ey /= d;
    const bend = both ? Math.min(18, d * 0.18) : 0;
    const mx = (a.x + b.x) / 2 - ey * bend, my = (a.y + b.y) / 2 + ex * bend;
    const from = towards(a, mx, my, a.r + 1.5);
    const to = towards(b, mx, my, b.r + 2.5);
    return bend ? `M${from[0]},${from[1]} Q${mx},${my} ${to[0]},${to[1]}` : `M${from[0]},${from[1]} L${to[0]},${to[1]}`;
  }
  function towards(n, x, y, dist) {
    const ex = x - n.x, ey = y - n.y;
    const d = Math.sqrt(ex * ex + ey * ey) || 1;
    return [+(n.x + ex / d * dist).toFixed(1), +(n.y + ey / d * dist).toFixed(1)];
  }

  function mount(host, data, opts = {}) {
    if (!host || !data || !Array.isArray(data.nodes) || !data.nodes.length) return null;
    const width = Math.max(260, Math.round(host.clientWidth || opts.width || 640));
    const height = opts.height || +host.dataset.height || 360;
    const L = layout(data, { ...opts, width, height });
    const id = 'pg' + (++serial);
    host.classList.add('pg-host');
    host.textContent = '';

    const svg = el('svg', { class: 'pg', viewBox: `0 0 ${width} ${height}`, width: '100%', height, role: 'group', 'aria-label': opts.label || 'Grafo de remissões' }, host);
    const defs = el('defs', {}, svg);
    for (const kind of ['ok', 'x', 'revoked', 'missing', 'hl']) {
      const m = el('marker', { id: `${id}-${kind}`, class: `pg-m ${kind}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, markerUnits: 'userSpaceOnUse', orient: 'auto' }, defs);
      el('path', { d: 'M0,1 L10,5 L0,9 z' }, m);
    }
    const gEdges = el('g', { class: 'pg-edges' }, svg);
    const gNodes = el('g', { class: 'pg-nodes' }, svg);
    const pairs = new Set(L.edges.map((e) => e.s + '>' + e.t));

    const paths = L.edges.map((e) => {
      const cls = edgeClass(e, L.nodes);
      const p = el('path', { class: `pg-e ${cls}`, 'stroke-width': (0.9 + Math.min(Math.log2(e.n || 1), 3) * 0.45).toFixed(2), 'marker-end': `url(#${id}-${cls})` }, gEdges);
      p._cls = cls;
      p._both = pairs.has(e.t + '>' + e.s);
      return p;
    });

    const counts = L.nodes.map(() => ({ cites: 0, cited: 0 }));
    for (const e of L.edges) { counts[e.s].cites++; counts[e.t].cited++; }

    const items = L.nodes.map((n, i) => {
      const href = resolve(n.href);
      const a = el(href ? 'a' : 'g', { class: `pg-n ${n.kind || 'article'} ${n.status || 'in_force'}${i === L.focus ? ' focus' : ''}`, tabindex: '-1' }, gNodes);
      if (href) a.setAttribute('href', href);
      const words = [n.label || n.id, n.sub, STATUS_PT[n.status] && n.status !== 'in_force' ? STATUS_PT[n.status] : '', n.kind === 'act' ? 'no Diário da República' : ''].filter(Boolean);
      a.setAttribute('aria-label', words.join(', '));
      if (n.kind === 'act') el('rect', { x: -n.r, y: -n.r, width: 2 * n.r, height: 2 * n.r, rx: 1.5 }, a);
      else el('circle', { r: n.r }, a);
      if (i === L.focus) el('circle', { class: 'pg-ring', r: n.r + 4 }, a);
      if (n.box) {
        const b = n.box;
        const tx = b.anchor === 'start' ? b.x - n.x : b.anchor === 'end' ? b.x + b.w - n.x : b.x + b.w / 2 - n.x;
        const t = el('text', { x: tx.toFixed(1), y: (b.y + 10.5 - n.y).toFixed(1), 'text-anchor': b.anchor }, a);
        t.textContent = n.text;
      }
      return a;
    });

    // Draw at final positions, or move there from where the nodes were (opts.from) or from the focus.
    function frame(t) {
      const ease = 1 - Math.pow(1 - t, 3);
      const P = L.nodes.map((n, i) => {
        const s = start[i];
        return { x: s[0] + (n.x - s[0]) * ease, y: s[1] + (n.y - s[1]) * ease, r: n.r, code: n.code };
      });
      P.forEach((p, i) => items[i].setAttribute('transform', `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`));
      L.edges.forEach((e, k) => paths[k].setAttribute('d', edgePath(e, P, paths[k]._both)));
    }
    const fx = L.focus >= 0 ? L.nodes[L.focus].x : width / 2, fy = L.focus >= 0 ? L.nodes[L.focus].y : height / 2;
    const start = L.nodes.map((n) => {
      const from = opts.from && opts.from[n.id];
      return from ? from : [fx + (n.x - fx) * 0.15, fy + (n.y - fy) * 0.15];
    });
    if (reduced || opts.animate === false || typeof requestAnimationFrame === 'undefined') frame(1);
    else {
      const t0 = performance.now();
      const dur = opts.from ? 650 : 520;
      const step = (now) => { const t = Math.min(1, (now - t0) / dur); frame(t); if (t < 1) requestAnimationFrame(step); };
      frame(0);
      requestAnimationFrame(step);
    }

    // Hover or keyboard focus: the node, its links and its neighbours stand out; a card says what it is.
    const card = doc.createElement('div');
    card.className = 'pg-card';
    card.hidden = true;
    host.appendChild(card);
    const neighbours = L.nodes.map(() => new Set());
    L.edges.forEach((e) => { neighbours[e.s].add(e.t); neighbours[e.t].add(e.s); });
    function highlight(i) {
      svg.classList.toggle('pg-hl', i != null);
      items.forEach((a, j) => a.classList.toggle('on', i != null && (j === i || neighbours[i].has(j))));
      paths.forEach((p, k) => {
        const on = i != null && (L.edges[k].s === i || L.edges[k].t === i);
        p.classList.toggle('on', on);
        p.setAttribute('marker-end', `url(#${id}-${on && p._cls !== 'revoked' && p._cls !== 'missing' && p._cls !== 'x' ? 'hl' : p._cls})`);
      });
      if (i == null) { card.hidden = true; return; }
      const n = L.nodes[i];
      const cites = n.cites != null ? n.cites : counts[i].cites, cited = n.cited != null ? n.cited : counts[i].cited;
      const line = n.kind === 'act' ? 'Diploma fora dos códigos · abre no DRE' : n.kind === 'section' ? '' : `remete para ${cites} · citado por ${cited}`;
      const state = n.status && n.status !== 'in_force' ? `<span class="pg-bad">${esc(STATUS_PT[n.status] || n.status)}</span>` : '';
      card.innerHTML = `<b>${esc(n.label || n.id)}</b>${n.sub ? `<span>${esc(n.sub)}</span>` : ''}<small>${esc(line)}${state ? ' · ' + state : ''}</small>`;
      card.hidden = false;
      const box = svg.getBoundingClientRect();
      const sx = box.width / width;
      const cw = Math.min(260, box.width - 16);
      card.style.maxWidth = cw + 'px';
      let left = n.x * sx + 14;
      if (left + cw > box.width - 8) left = Math.max(8, n.x * sx - cw - 14);
      card.style.left = left + 'px';
      card.style.top = Math.max(4, Math.min(n.y * sx - 10, height * sx - 70)) + 'px';
    }
    items.forEach((a, i) => {
      a.addEventListener('mouseenter', () => highlight(i));
      a.addEventListener('mouseleave', () => highlight(null));
      a.addEventListener('focus', () => highlight(i));
      a.addEventListener('blur', () => highlight(null));
      a.addEventListener('click', (ev) => {
        if (opts.onSelect && opts.onSelect(L.nodes[i], ev) === true) ev.preventDefault();
      });
    });

    // One tab stop for the whole graph; arrow keys move to the nearest node in that direction.
    let current = L.focus >= 0 ? L.focus : L.nodes.reduce((b, n, i) => (n.deg > L.nodes[b].deg ? i : b), 0);
    items[current].setAttribute('tabindex', '0');
    svg.addEventListener('keydown', (ev) => {
      const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[ev.key];
      if (!dir) { if (ev.key === 'Escape') items[current].blur(); return; }
      ev.preventDefault();
      const c = L.nodes[current];
      let best = -1, score = Infinity;
      L.nodes.forEach((n, i) => {
        const ex = n.x - c.x, ey = n.y - c.y;
        const along = ex * dir[0] + ey * dir[1];
        if (i === current || along <= 1) return;
        const across = Math.abs(ex * dir[1] - ey * dir[0]);
        const s = along + across * 2;
        if (s < score) { score = s; best = i; }
      });
      if (best >= 0) {
        items[current].setAttribute('tabindex', '-1');
        current = best;
        items[current].setAttribute('tabindex', '0');
        items[current].focus();
      }
    });

    return { svg, layout: L, highlight, destroy() { host.textContent = ''; } };
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---- an article's neighbourhood, from the per-code file --------------------------------

  const files = new Map();
  function codeFile(code) {
    if (!files.has(code)) files.set(code, fetch(`${base}data/graph/${encodeURIComponent(code)}.json`).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }));
    return files.get(code);
  }

  const MAX_NEIGHBOURS = 36;
  function neighbourhood(file, focus, code) {
    const touching = file.edges.filter((e) => e[0] === focus || e[1] === focus);
    const degree = new Map();
    for (const e of file.edges) for (const x of [e[0], e[1]]) degree.set(x, (degree.get(x) || 0) + 1);
    let near = [...new Set(touching.map((e) => (e[0] === focus ? e[1] : e[0])))];
    const total = near.length;
    near.sort((a, b) => (degree.get(b) || 0) - (degree.get(a) || 0) || (a < b ? -1 : 1));
    near = near.slice(0, MAX_NEIGHBOURS);
    const keep = new Set([focus, ...near]);
    const cites = new Map(), cited = new Map();
    for (const e of file.edges) { cites.set(e[0], (cites.get(e[0]) || 0) + 1); cited.set(e[1], (cited.get(e[1]) || 0) + 1); }
    const nodes = [...keep].map((id) => {
      const [short, sub, status] = file.nodes[id] || [id, '', 'in_force'];
      const slug = id.split('/')[0];
      const own = slug === code;
      return { id, label: `${slug.toUpperCase()} ${short}`, short, sub, status, kind: 'article', code: slug, href: `${id.split('/').map(encodeURIComponent).join('/')}.html`, cites: own ? cites.get(id) || 0 : undefined, cited: own ? cited.get(id) || 0 : undefined };
    });
    const edges = file.edges.filter((e) => keep.has(e[0]) && keep.has(e[1])).map((e) => ({ source: e[0], target: e[1], status: e[2], n: e[3] }));
    return { data: { nodes, edges }, total, shown: near.length };
  }

  function heightFor(data, focus) {
    let left = 0, right = 0;
    for (const e of data.edges) { if (e.target === focus) left++; if (e.source === focus) right++; }
    return Math.round(Math.min(440, Math.max(220, 80 + 20 * Math.max(left, right))));
  }

  // ---- mounting ---------------------------------------------------------------------------

  function whenVisible(node, fn) {
    if (typeof IntersectionObserver === 'undefined') { fn(); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((x) => x.isIntersecting)) { io.disconnect(); fn(); }
    }, { rootMargin: '200px 0px' });
    io.observe(node);
  }

  function failed(host) {
    host.innerHTML = '<p class="meta">Não foi possível carregar o grafo.</p>';
  }

  function auto() {
    for (const host of doc.querySelectorAll('.pgraph[data-graph]')) {
      host.style.minHeight = (+host.dataset.height || 360) + 'px';
      whenVisible(host, () => fetch(base + 'data/' + host.dataset.graph)
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then((data) => mount(host, data, { focus: host.dataset.focus || null, height: +host.dataset.height || 360, code: host.dataset.code || null, label: host.getAttribute('aria-label') || undefined }))
        .catch(() => failed(host)));
    }
    for (const host of doc.querySelectorAll('.pgraph-article[data-id]')) {
      const focus = host.dataset.id, code = host.dataset.code;
      host.style.minHeight = '220px';
      whenVisible(host, () => codeFile(code).then((file) => {
        const { data, total, shown } = neighbourhood(file, focus, code);
        const label = host.getAttribute('aria-label');
        const graph = mount(host, data, { focus, code, height: heightFor(data, focus), label });
        host.style.minHeight = '';
        if (graph && shown < total) {
          const note = doc.createElement('p');
          note.className = 'meta pg-more';
          note.textContent = `Mostra os ${shown} artigos mais ligados de ${total}; a lista completa está acima.`;
          host.appendChild(note);
        }
      }).catch(() => failed(host)));
    }
  }

  const api = { mount, layout, neighbourhood };
  if (typeof window !== 'undefined') window.PortalGraph = api;
  if (doc && doc.querySelectorAll) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', auto);
    else auto();
  }
})();
