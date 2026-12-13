// Document check. Finds citations of the ingested codes in a document and compares each with
// the text in force. Runs entirely in the browser: the document is never uploaded.
(() => {
  const base = document.querySelector('meta[name="portal-base"]').content;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const day = (iso) => (iso ? `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');

  let codes = null;
  const units = {};
  async function codesData() {
    if (!codes) codes = await fetch(base + 'data/codes.json').then((r) => r.json());
    return codes;
  }
  async function unitsOf(slug) {
    if (!units[slug]) units[slug] = await fetch(base + `data/units/${slug}.json`).then((r) => r.json());
    return units[slug];
  }

  // ---- reading files --------------------------------------------------------------------
  // A .docx is a zip; word/document.xml holds the text, docProps/core.xml the dates.
  const MAX_FILE = 25 * 1024 * 1024;
  const MAX_PART = 30 * 1024 * 1024;
  async function unzip(buffer, wanted) {
    const view = new DataView(buffer);
    let eocd = buffer.byteLength - 22;
    while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
    if (eocd < 0) throw new Error('not a zip');
    let p = view.getUint32(eocd + 16, true);
    const total = view.getUint16(eocd + 10, true);
    const out = {};
    for (let i = 0; i < total; i++) {
      if (p + 46 > buffer.byteLength || view.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip');
      const method = view.getUint16(p + 10, true);
      const size = view.getUint32(p + 20, true);
      const full = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true);
      const extraLen = view.getUint16(p + 30, true);
      const commentLen = view.getUint16(p + 32, true);
      const local = view.getUint32(p + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(buffer, p + 46, nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!wanted.includes(name)) continue;
      if (full > MAX_PART) throw new Error('too big');
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + size > buffer.byteLength) throw new Error('broken zip');
      const raw = new Uint8Array(buffer, start, size);
      if (method === 0) out[name] = new TextDecoder().decode(raw);
      else if (method === 8) {
        // Read the inflated stream with a ceiling, whatever the header claims.
        const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        const chunks = [];
        let length = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > MAX_PART) { reader.cancel(); throw new Error('too big'); }
          chunks.push(value);
        }
        out[name] = new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
      }
    }
    return out;
  }

  // Paragraph by paragraph, in reading order. Text boxes are read once (Word also keeps a
  // fallback copy of each) and line breaks and tabs keep their place.
  function xmlText(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('bad xml');
    const lines = [];
    for (const p of doc.getElementsByTagNameNS('*', 'p')) {
      if (p.localName !== 'p' || p.closest('Fallback')) continue;
      let line = '';
      const walk = (node) => {
        for (const child of node.children) {
          const n = child.localName;
          if (n === 'p' || n === 'Fallback' || n === 'txbxContent') continue; // read as their own paragraphs
          if (n === 't') line += child.textContent;
          else if (n === 'tab') line += '\t';
          else if (n === 'br' || n === 'cr') line += '\n';
          else walk(child);
        }
      };
      walk(p);
      lines.push(line);
    }
    return lines.join('\n');
  }

  function fileError(message) {
    $('ferr').textContent = message;
    $('ferr').hidden = !message;
    if (message) { $('summary').innerHTML = ''; $('result').innerHTML = ''; }
  }

  async function readFile(file) {
    $('fname').textContent = file.name;
    fileError('');
    $('paste').value = '';
    $('defcode').dataset.touched = '';
    if (!$('docdate').dataset.touched) $('docdate').value = '';
    try {
      if (file.size > MAX_FILE) throw new Error('O ficheiro tem mais de 25 MB. Cole o texto em vez disso.');
      if (/\.docx$/i.test(file.name)) {
        let parts;
        try { parts = await unzip(await file.arrayBuffer(), ['word/document.xml', 'docProps/core.xml']); } catch (err) {
          throw new Error(err.message === 'too big' ? 'O conteúdo do ficheiro é grande demais para ler aqui.' : 'Não foi possível ler este .docx. Abra-o e guarde-o de novo, ou cole o texto.');
        }
        if (!parts['word/document.xml']) throw new Error('Este .docx não tem texto que se consiga ler. Cole o texto em vez disso.');
        $('paste').value = xmlText(parts['word/document.xml']);
        const created = (parts['docProps/core.xml'] || '').match(/<dcterms:created[^>]*>(\d{4}-\d{2}-\d{2})/);
        if (created && !$('docdate').dataset.touched) $('docdate').value = created[1];
      } else if (/\.(txt|md|text)$/i.test(file.name) || file.type.startsWith('text/')) {
        const text = await file.text();
        if (/\u0000/.test(text.slice(0, 4096))) throw new Error('Este ficheiro não é texto. Use .docx ou .txt, ou cole o texto.');
        $('paste').value = text;
      } else if (/\.(doc|rtf|odt|pdf|pages)$/i.test(file.name)) {
        throw new Error(`Ficheiros .${file.name.split('.').pop().toLowerCase()} não são lidos aqui. Guarde-o como .docx, ou copie e cole o texto.`);
      } else {
        throw new Error('Formato não reconhecido. Use .docx ou .txt, ou cole o texto.');
      }
    } catch (err) {
      fileError(err.message || 'Não foi possível ler o ficheiro.');
      return;
    }
    run();
  }

  // ---- finding citations ----------------------------------------------------------------
  // An article number, its ordinal sign, a footnote mark stuck to it, and a letter suffix.
  const NUM = String.raw`(\d{1,4})\s*\.?\s*([º°]|o(?![\wÀ-ÿ]))?(?:[¹²³⁰⁴-⁹]+|(?<=[º°])\d{1,2}(?![\d.,º°]))?(?:\s*-\s*([A-Z])(?![\wÀ-ÿ]))?`;
  const ARTICLE = new RegExp(String.raw`\b(?:artigos?|arts?\.?º?|art\.)\s*` + NUM, 'gi');
  const NEXT = new RegExp(String.raw`^\s*(,|e|a|até)\s*(?:(?:o|ao)\s+)?` + NUM, 'i');
  const NOT_ARTICLE = /^\s*(?:%|€|eur\b|euros?\b|dias\b|anos\b|meses\b|horas\b|por\s+cento|mil\b)/i;
  const NUMS = String.raw`(?:n\.?\s*[º°o]s?|n[º°]s?|n[úu]meros?)\s*(\d{1,3}(?:\s*(?:,|e)\s*\d{1,3}(?![\d]))*)`;
  const ALS = String.raw`(?:al[íi]neas?|als?\.)\s*([a-z]{1,2}\)(?:\s*(?:,|e)\s*[a-z]{1,2}\))*)`;
  const BEFORE = new RegExp(String.raw`(?:${ALS}\s*,?\s*(?:do|da|dos|das)\s+)?(?:${NUMS}\s*,?\s*(?:do|da)\s+)?$`, 'i');
  const AFTER = new RegExp(String.raw`^(?:\s*,?\s*(?:${NUMS}|\/\s*(\d{1,3})(?!\d)))?(?:\s*,?\s*${ALS})?`, 'i');
  // What follows the citation: "do Código Civil", "da Lei n.º 6/2006", "do presente contrato", "do CSC".
  const LEAD = /^\s*,?\s*\(?\s*(?:(d[oa]s?|n[oa]s?|dest[ea]s?|daquel[ea]s?)\s+)?((?:(?:referid|mencionad|citad|aludid|mesm)[oa]s?|present(?:e|es))\s+)?/i;
  const OTHER_ACT = /^(?:lei|leis|decreto|decretos|d\.?\s?l\.?|portaria|regulamento|diretiva|directiva|despacho|resolucao|estatuto|estatutos|regime|contrato|acordo|convencao|tratado|carta|anexo|diploma|codigo|codigos|cod\.|clausula|tabela|lista|norma|normas|constituicao\s+(?!da\s+republica\s+portuguesa|portuguesa))(?![a-z])/;
  const ACRONYM = /^[A-Z][A-Z0-9]{1,7}(?:[a-z]{0,3})?(?![\wÀ-ÿ])/;
  const list = (s, re) => (s ? s.match(re) : null) || [null];

  function aliasAt(text, at, aliases) {
    const folded = fold(text.slice(at, at + 120));
    for (const [alias, slug, re] of aliases) {
      const m = folded.match(re);
      if (m) return { slug, end: at + m[0].length };
    }
    return null;
  }

  // The act a citation belongs to: { slug } for one of the codes, { other } for anything
  // else that is named, or null when nothing is named.
  function actAfter(text, from, aliases, lastNamed) {
    const lead = text.slice(from, from + 60).match(LEAD);
    const at = from + lead[0].length;
    const named = aliasAt(text, at, aliases);
    const folded = fold(text.slice(at, at + 40));
    const qualifier = (lead[2] || '').toLowerCase();
    if (/^(?:mesm|referid|citad|aludid|mencionad)/.test(qualifier) && /^(?:codigo|cod\.|diploma)/.test(folded)) {
      return lastNamed ? { slug: lastNamed, end: at + folded.match(/^\S+/)[0].length } : { other: true };
    }
    if (qualifier.startsWith('present')) return { other: true };
    if (named) return named;
    if (!lead[1]) return null; // "o artigo 1083.º regula…": nothing named
    if (OTHER_ACT.test(folded) || ACRONYM.test(text.slice(at, at + 12))) return { other: true };
    return null;
  }

  // A contract's own headings ("Artigo 5.º (Renda)", "ARTIGO 5.º – Renda") are not citations.
  function isHeading(text, start, end) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    if (!/^[\s>*#\-–—]*$/.test(text.slice(lineStart, start))) return false;
    return /^[ \t]*(?:\([^\n)]*\)|[-–—:.][^\n]*|[A-ZÀ-Ý][^\n.]{0,80})?[ \t]*(?:\n|$)/.test(text.slice(end, end + 120));
  }

  function find(raw, aliases, fallback) {
    const text = raw.replace(/­/g, '').replace(/[   ]/g, ' ');
    const found = [];
    let lastNamed = null;
    for (const m of text.matchAll(ARTICLE)) {
      if (NOT_ARTICLE.test(text.slice(m.index + m[0].length))) continue;
      const ordinal = !!m[2];
      const arts = [[m[1], m[3], null]];
      let end = m.index + m[0].length;
      for (;;) {
        const n = text.slice(end).match(NEXT);
        if (!n || (ordinal && !n[3] && !n[4]) || NOT_ARTICLE.test(text.slice(end + n[0].length))) break;
        arts.push([n[2], n[4], n[1].toLowerCase()]);
        end += n[0].length;
      }
      // "1095.º a 1098.º e 1100.º": every range opened by "a" or "até" is filled in.
      const keys = [];
      arts.forEach(([num, sfx, sep], i) => {
        const prev = arts[i - 1];
        if ((sep === 'a' || sep === 'até') && prev && !prev[1] && !sfx && +num > +prev[0] && +num - +prev[0] <= 40) {
          for (let k = +prev[0] + 1; k < +num; k++) keys.push(String(k));
        }
        keys.push(num + (sfx ? '-' + sfx.toUpperCase() : ''));
      });
      const before = arts.length === 1 ? text.slice(Math.max(0, m.index - 80), m.index).match(BEFORE) : null;
      let numeros = before && before[2], alineas = before && before[1];
      const start = m.index - (before ? before[0].length : 0);
      if (arts.length === 1) {
        const after = text.slice(end).match(AFTER);
        if (after && after[0]) {
          numeros = numeros || after[1] || after[2];
          alineas = alineas || after[3];
          end += after[0].length;
        }
        if (!before?.[0] && !(after && after[0]) && isHeading(text, m.index, end)) continue;
      }
      const act = actAfter(text, end, aliases, lastNamed);
      if (act && act.other) continue; // an article of another act: outside the codes
      if (act) lastNamed = act.slug;
      const slug = act ? act.slug : fallback;
      const quote = text.slice(start, act ? act.end : end).replace(/\s+/g, ' ').trim();
      const many = keys.length > 1;
      for (const key of keys) {
        for (const numero of many ? [null] : list(numeros, /\d{1,3}/g)) {
          for (const alinea of many ? [null] : list(alineas, /[a-z]{1,2}(?=\))/gi)) {
            found.push({ quote, slug, named: !!act, key, numero, alinea: alinea && alinea.toLowerCase() });
          }
        }
      }
    }
    return found;
  }

  function aliasTable(all) {
    const out = [];
    for (const [slug, c] of Object.entries(all)) {
      for (const a of c.aliases) {
        const alias = fold(a);
        out.push([alias, slug, new RegExp('^' + reEsc(alias).replace(/\\\.\s*|\s+/g, (x) => (x.startsWith('\\') ? '\\.\\s*' : '\\s+')) + '(?=$|[^a-z0-9])')]);
      }
    }
    return out.sort((x, y) => y[0].length - x[0].length);
  }

  // ---- judging them ---------------------------------------------------------------------
  function judge(c, data, docDate) {
    const label = `Art. ${c.key.replace('-', '.º-')}${c.key.includes('-') ? '' : '.º'}` + (c.numero ? `, n.º ${c.numero}` : '') + (c.alinea ? `, alínea ${c.alinea})` : '');
    if (!c.slug) return { label, href: null, state: 'unknown', status: 'código?', since: 'O documento não diz de que código é. Escolha-o acima.' };
    const art = Object.hasOwn(data, c.key) ? data[c.key] : null;
    const href = `${base}${c.slug}/${encodeURIComponent(c.key)}.html`;
    if (!art) return { label, href: null, state: 'missing', status: 'não existe', since: '' };
    const [status, version, epi, lastAct, unitMap] = art;
    let anchor = '';
    if (c.numero && c.alinea) anchor = `n-${c.numero}-al-${c.alinea.toLowerCase()}`;
    else if (c.numero) anchor = `n-${c.numero}`;
    else if (c.alinea) anchor = `al-${c.alinea.toLowerCase()}`;
    const row = { label, epi, href: href + (anchor ? '#' + anchor : '') };
    if (status !== 'in_force') return { ...row, state: 'gone', status: 'revogado', since: lastAct ? `Revogado · ${lastAct}` : 'Revogado' };
    if (anchor && !Object.hasOwn(unitMap, anchor)) return { ...row, state: 'missing', status: 'não existe', since: 'O artigo não tem esta divisão' };
    // DRE dates a repealed número or alínea only through its article's wording.
    if (anchor && unitMap[anchor] !== 'in_force') return { ...row, state: 'gone', status: 'revogado', since: `Revogado · redação do artigo de ${day(version)}` };
    if (docDate && version && version > docDate) return { ...row, state: 'changed', status: 'em vigor', since: `Alterado · ${lastAct || 'redação de ' + day(version)}` };
    return { ...row, state: 'same', status: 'em vigor', since: docDate ? 'Sem alterações' : `Redação de ${day(version)}` };
  }

  const ORDER = ['missing', 'gone', 'changed', 'unknown', 'same'];
  let runs = 0;
  async function run() {
    const ticket = ++runs;
    fileError('');
    const text = $('paste').value;
    if (!text.trim()) { $('summary').innerHTML = ''; $('result').innerHTML = ''; return; }
    try {
      const aliases = aliasTable(await codesData());
      // The default code is the one the document's own citations name most.
      if (!$('defcode').dataset.touched) {
        const tally = {};
        for (const c of find(text, aliases, null)) if (c.named) tally[c.slug] = (tally[c.slug] || 0) + 1;
        const top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
        $('defcode').value = top ? top[0] : '';
      }
      const found = find(text, aliases, $('defcode').value || null);
      const docDate = $('docdate').value;
      const rows = new Map();
      for (const c of found) {
        const data = c.slug ? await unitsOf(c.slug) : {};
        const id = `${c.slug}|${c.key}|${c.numero || ''}|${c.alinea || ''}`;
        if (rows.has(id)) { rows.get(id).times++; continue; }
        rows.set(id, { ...c, ...judge(c, data, docDate), times: 1 });
      }
      if (ticket !== runs) return; // a newer check has started
      show([...rows.values()].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)), docDate);
    } catch {
      if (ticket !== runs) return;
      $('summary').innerHTML = '<span class="bad">Não foi possível carregar os dados dos códigos. Tente de novo.</span>';
      $('result').innerHTML = '';
    }
  }

  // The summary as [tone, words]: the chips on the page and the first lines of the report.
  function summarize(list) {
    const n = (s) => list.filter((r) => r.state === s).length;
    const out = [['', `${list.length} ${list.length === 1 ? 'disposição citada' : 'disposições citadas'}`]];
    if (n('gone')) out.push(['bad', `${n('gone')} revogada${n('gone') > 1 ? 's' : ''}`]);
    if (n('missing')) out.push(['bad', `${n('missing')} não existe${n('missing') > 1 ? 'm' : ''}`]);
    if (n('changed')) out.push(['warn', `${n('changed')} alterada${n('changed') > 1 ? 's' : ''} desde o documento`]);
    if (n('unknown')) out.push(['warn', `${n('unknown')} sem código indicado`]);
    if (n('same')) out.push(['ok', `${n('same')} sem alterações`]);
    return out;
  }

  let last = null;
  function show(list, docDate) {
    last = list.length ? { list, docDate } : null;
    $('export').hidden = !last;
    $('export-msg').textContent = '';
    printHead();
    $('summary').innerHTML = list.length ? summarize(list).map(([tone, words]) => `<span${tone ? ` class="${tone}"` : ''}>${esc(words)}</span>`).join('') : '<span>Nenhuma citação dos códigos encontrada</span>';
    if (!list.length) { $('result').innerHTML = ''; return; }
    const tone = { missing: 'bad-t', gone: 'bad-t', changed: 'warn-t', unknown: 'warn-t', same: '' };
    const code = (r) => (r.slug ? r.slug.toUpperCase() : '?');
    const body = list.map((r) => `<tr>
      <th scope="row" class="q">${esc(r.quote)}${r.times > 1 ? ` <span class="sub">${r.times} vezes</span>` : ''}${r.named || !r.slug ? '' : ' <span class="sub">código por omissão</span>'}</th>
      <td>${r.href ? `<a href="${r.href}">${esc(r.label)} · ${code(r)}</a>` : `${esc(r.label)} · ${code(r)}`}${r.epi ? `<span class="sub">${esc(r.epi)}</span>` : ''}</td>
      <td><span class="${tone[r.state]}">${esc(r.status)}</span></td>
      <td>${esc(r.since)}</td></tr>`).join('');
    const head = docDate ? `Desde ${day(docDate)}` : 'Redação';
    $('result').innerHTML = `<div class="tbl"><table><thead><tr><th scope="col" style="width:30%">No documento</th><th scope="col" style="width:30%">Disposição</th><th scope="col" style="width:14%">Estado</th><th scope="col" style="width:26%">${head}</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }

  // ---- the report, out of the page ---------------------------------------------------------
  // Plain text, CSV and print. Made here from what is on the screen; nothing is sent anywhere.
  const asOf = (document.querySelector('meta[name="data-as-of"]') || {}).content || '';
  const absolute = (href) => {
    if (!href) return '';
    try { return new URL(href, location.href).href; } catch { return href; }
  };
  const codeOf = (r) => (r.slug ? r.slug.toUpperCase() : '?');

  function reportText(list, docDate, dataDate, today) {
    const lines = [
      'Verificação de citações — portugalean',
      `Verificado a ${day(today)}, contra o texto consolidado do DRE em vigor a ${day(dataDate)}. Sem valor legal: a versão oficial é a do Diário da República.`,
      docDate ? `Data do documento: ${day(docDate)}.` : 'Documento sem data indicada.',
      summarize(list).map(([, words]) => words).join(' · '),
      '',
    ];
    list.forEach((r, i) => {
      lines.push(`${i + 1}. «${r.quote}»${r.times > 1 ? ` (${r.times} vezes)` : ''}`);
      lines.push(`   ${r.label} · ${codeOf(r)}${r.epi ? ` (${r.epi})` : ''} — ${r.status}${r.since ? ` — ${r.since}` : ''}`);
      if (r.href) lines.push(`   ${absolute(r.href)}`);
    });
    return lines.join('\n') + '\n';
  }

  // Semicolons, as a spreadsheet set to Portuguese expects; a cell that would start a formula
  // is prefixed with an apostrophe, so a quote from the document cannot run as one.
  function csv(list, docDate) {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['No documento', 'Vezes', 'Disposição', 'Código', 'Epígrafe', 'Estado', docDate ? `Desde ${day(docDate)}` : 'Redação', 'Ligação'];
    const rows = list.map((r) => [r.quote, r.times, r.label, codeOf(r), r.epi || '', r.status, r.since, absolute(r.href)]);
    return '﻿' + [head, ...rows].map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n';
  }

  const todayIso = () => new Date().toISOString().slice(0, 10);
  const say = (msg) => { $('export-msg').textContent = msg; };

  async function copyReport() {
    if (!last) return;
    const text = reportText(last.list, last.docDate, asOf, todayIso());
    try {
      await navigator.clipboard.writeText(text);
      say('Relatório copiado.');
    } catch {
      // Older browsers, or a page without clipboard permission: a hidden textarea.
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'sr';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand && document.execCommand('copy');
      area.remove();
      say(ok ? 'Relatório copiado.' : 'Não foi possível copiar. Use Imprimir ou o CSV.');
    }
  }

  function downloadCsv() {
    if (!last) return;
    const blob = new Blob([csv(last.list, last.docDate)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `verificacao-citacoes-${todayIso()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    say('CSV descarregado.');
  }

  // The printed page says what it was checked against, whichever way it is printed.
  function printHead() {
    $('print-head').textContent = last ? `portugalean · verificado a ${day(todayIso())}, contra o texto consolidado do DRE em vigor a ${day(asOf)}, sem valor legal.` + (last.docDate ? ` Documento de ${day(last.docDate)}.` : ' Documento sem data indicada.') : '';
  }

  function printReport() {
    if (!last) return;
    printHead();
    window.print();
  }

  $('file').addEventListener('change', (ev) => ev.target.files[0] && readFile(ev.target.files[0]));
  const drop = $('drop');
  drop.addEventListener('dragover', (ev) => { ev.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (ev) => { ev.preventDefault(); drop.classList.remove('over'); if (ev.dataTransfer.files[0]) readFile(ev.dataTransfer.files[0]); });
  $('run').addEventListener('click', run);
  $('copy').addEventListener('click', copyReport);
  $('csv').addEventListener('click', downloadCsv);
  $('print').addEventListener('click', printReport);
  if (window.addEventListener) window.addEventListener('beforeprint', printHead);
  $('docdate').addEventListener('change', () => { $('docdate').dataset.touched = $('docdate').value ? '1' : ''; run(); });
  $('defcode').addEventListener('change', () => { $('defcode').dataset.touched = '1'; run(); });

  // Exposed for the tests.
  window.portalCheck = { find, judge, unzip, fold, xmlText, aliasTable, reportText, csv, summarize };
})();
