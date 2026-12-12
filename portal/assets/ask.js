// Questions in plain Portuguese, answered by the question service (portal/worker).
// Two steps: the page first shows what it will hide (privacy.js) and the person can keep any
// of it visible or add names; only then is the masked question sent, and only if no original
// value is left in it. Every citation in the answer comes back checked against the data.
(() => {
  const form = document.getElementById('ask');
  const out = document.getElementById('answer');
  const review = document.getElementById('review');
  const button = form.querySelector('button[type="submit"]');
  const endpoint = form.dataset.endpoint;
  const P = globalThis.portalPrivacy;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN = /\[\[([a-z]+)\/([0-9A-Za-z-]+)(?:#([a-z0-9-]+))?\]\]/g;
  const KIND = { PESSOA: 'nome', EMPRESA: 'empresa', NIF: 'NIF', NISS: 'NISS', EMAIL: 'e-mail', TELEFONE: 'telefone', IBAN: 'IBAN', DOCUMENTO: 'documento', MORADA: 'morada', CODPOSTAL: 'código postal', MATRICULA: 'matrícula', PROCESSO: 'processo', DATA: 'data de nascimento' };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

  let keep = new Set();
  let current = null; // {question, terms, masked}

  const terms = () => (form.querySelector('#terms')?.value || '').split(',').map((t) => t.trim()).filter((t) => t.length > 1);

  function prepare() {
    const question = form.querySelector('#question').value.trim();
    if (!question) return null;
    const masked = P.mask(question, { terms: terms(), keep });
    return { question, terms: terms(), masked };
  }

  function showReview() {
    current = prepare();
    if (!current) { review.innerHTML = ''; return; }
    const { masked } = current;
    let html = esc(masked.text);
    for (const f of masked.found) {
      html = html.split(esc(f.placeholder)).join(`<button type="button" class="hide" data-v="${esc(f.original)}" title="Clique para deixar visível">${esc(KIND[f.kind] || f.kind)}</button>`);
    }
    const kept = [...keep].map((v) => `<button type="button" class="kept" data-v="${esc(v)}" title="Clique para voltar a esconder">${esc(v)}</button>`).join(' ');
    review.innerHTML = `<p class="meta">Vai ser enviado assim. Clique num campo escondido para o deixar visível.</p><p class="sent">${html}</p>${kept ? `<p class="meta">Visível por escolha sua: ${kept}</p>` : ''}`;
    button.textContent = 'Enviar';
    button.dataset.stage = 'send';
  }

  review.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-v]');
    if (!b) return;
    if (b.classList.contains('hide')) keep.add(b.dataset.v); else keep.delete(b.dataset.v);
    showReview();
  });
  form.addEventListener('input', () => { button.textContent = 'Rever antes de enviar'; button.dataset.stage = 'review'; review.innerHTML = ''; });

  function render(answer, citations, table) {
    const restore = (s) => esc(P.unmask(s, table));
    return answer.split(/\n{2,}/).map((para) => {
      let html = '', last = 0;
      for (const m of para.matchAll(TOKEN)) {
        html += restore(para.slice(last, m.index));
        const c = citations[m[0]];
        if (c && c.ok) {
          const flag = c.status === 'in_force' ? '' : ` <span class="chip bad">${c.status === 'revoked' ? 'revogado' : 'suspenso'}</span>`;
          html += `<a class="cite${c.status === 'in_force' ? '' : ' bad'}" href="${esc(c.url)}">${esc(c.label)}</a>${flag}`;
        } else {
          html += `<span class="cite unknown" title="Não verificado: esta disposição não existe nos dados">${esc(m[0].slice(2, -2))}</span>`;
        }
        last = m.index + m[0].length;
      }
      html += restore(para.slice(last));
      return `<p>${html.replace(/\n/g, '<br>')}</p>`;
    }).join('');
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (button.dataset.stage !== 'send') { showReview(); return; }
    current = prepare();
    if (!current) return;
    const { masked } = current;
    const left = P.leaks(masked.text, masked.table, current.terms);
    if (left.length) {
      out.innerHTML = `<p class="meta">Não enviado: ainda aparece ${left.map((v) => `«${esc(v)}»`).join(', ')}. Esconda-o ou retire-o da pergunta.</p>`;
      return;
    }
    out.innerHTML = '<p class="meta">A ler os códigos…</p>';
    button.disabled = true;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: masked.text, token: store.get('portal-token') || undefined }),
      });
      const data = await res.json();
      if (!res.ok) { out.innerHTML = `<p class="meta">${esc(data.error || 'Erro')}</p>`; return; }
      const cites = Object.values(data.citations || {});
      const good = cites.filter((c) => c.ok).length;
      const check = cites.length ? `<p class="meta">${good} de ${cites.length} citações verificadas no texto em vigor.${good < cites.length ? ' As riscadas não existem nos dados.' : ''}</p>` : '';
      const remaining = Number.isFinite(data.remaining) ? ` · ${data.remaining} perguntas restantes hoje` : '';
      out.innerHTML = render(String(data.answer || ''), data.citations || {}, masked.table) + check + `<p class="meta">Resposta de um modelo de linguagem (${esc(data.model || '')})${remaining}. Confirme sempre no texto.</p>`;
    } catch {
      out.innerHTML = '<p class="meta">O serviço de perguntas não respondeu.</p>';
    } finally {
      button.disabled = false;
    }
  });

  // An access code for more questions a day, kept in this browser only.
  const code = new URLSearchParams(location.search).get('codigo');
  if (code) { store.set('portal-token', code); history.replaceState(null, '', location.pathname); }
})();
