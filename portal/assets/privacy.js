// Personal data out before a question leaves the browser, and back in when the answer returns.
//
//   find   → patterns with check digits (NIF, IBAN), Portuguese identifiers, names by shape,
//            by role ("o meu cliente João", "Sr. Fernando Coimbra") and by a list of common
//            first names, plus any names the person lists;
//   review → the page shows every match and the person can keep any of them visible;
//   replace→ each value becomes a placeholder such as [PESSOA_1], the same one every time;
//   check  → nothing is sent while an original value is still in the text (as jev-secrets
//            refuses to send with a LeakError).
// The table that maps placeholders back never leaves this page. No model is involved.
(() => {
  // Capitalised words that open sentences or name law, institutions and places. A run of
  // capitalised words made only of these is not a person; a run that holds a first name is.
  const NOT_NAMES = new Set((
    'A O As Os Ao Aos À Às Um Uma Se Quando Como Onde Porque Que Qual Quais Pode Posso Podem Deve Devo Há Na No Nas Nos Em Para Por Com Sem Sobre Entre Até Após Antes Depois Caso Já Também Mas E Ou Nem Esta Este Isto Esse Essa Aquele Aquela Segundo Pelo Pela Meu Minha ' +
    'Código Códigos Civil Penal Processo Trabalho Constituição República Portuguesa Portugal Lei Leis Decreto Decreto-Lei Portaria Regulamento Diretiva Directiva Despacho Resolução Diário Artigo Artigos Capítulo Secção Título Livro Anexo Regime Estatuto Contrato Cláusula ' +
    'Tribunal Tribunais Supremo Constitucional Relação Administrativo Fiscal Arbitral Julgado Julgados Paz Comarca Instância Central Local Cível Criminal Família Menores Execução Comércio Juízo Juiz Juíza Direito Justiça ' +
    'Ministério Público Procuradoria Procurador Procuradora Provedor Estado Governo Assembleia Presidente Ministro Ministra Secretário Secretária Diretor Diretora Director Directora Administração Autoridade Concorrência ' +
    'União Europeia Europeu Comissão Conselho Superior Magistratura Nacional Proteção Protecção Dados Agência Entidade Reguladora Inspeção Inspecção Polícia Judiciária Guarda Republicana Serviço Serviços Fundo Garantia ' +
    'Segurança Social Tributária Aduaneira Finanças Imposto Impostos Selo Municipal Imóveis Transmissões Onerosas Rendimento Pessoas Singulares Coletivas Colectivas Valor Acrescentado ' +
    'Banco Caixa Geral Depósitos Cartão Cidadão Instituto Registo Registos Notariado Notário Predial Comercial Conservatória Câmara Junta Freguesia Região Autónoma Ordem Advogados Advogado Advogada Solicitador Agente ' +
    'Sociedade Sociedades Comerciais Mercado Valores Mobiliários Santa Casa Misericórdia Universidade Faculdade Escola Hospital Hospitalar Centro ' +
    'Lisboa Porto Coimbra Braga Faro Aveiro Setúbal Évora Leiria Viseu Funchal Madeira Açores Algarve Minho Alentejo ' +
    'Janeiro Fevereiro Março Abril Maio Junho Julho Agosto Setembro Outubro Novembro Dezembro Segunda Terça Quarta Quinta Sexta Sábado Domingo Exmo Exma Senhor Senhora'
  ).split(' '));
  // The most common first names in Portugal. A fuller list is the IRN's open register of
  // first names given each year (dados.gov.pt, CC BY-SA).
  const FIRST_NAMES = new Set(('Maria Ana João José António Manuel Francisco Carlos Paulo Pedro Luís Luis Miguel Rui Jorge Fernando ' +
    'Ricardo Tiago Nuno Bruno Sérgio Sergio Diogo Rodrigo Gonçalo Tomás Martim Duarte Afonso Henrique Santiago Vasco Filipe Hugo ' +
    'André Andre Daniel David Marco Mário Mario Alberto Joaquim Armando Artur Raul Vítor Vitor Hélder Helder Fábio Fabio Rafael ' +
    'Gabriel Lucas Leonardo Simão Salvador Guilherme Bernardo Lourenço Isabel Teresa Helena Paula Cristina Sofia Inês Ines Rita ' +
    'Catarina Joana Marta Sara Patrícia Patricia Susana Sandra Carla Cláudia Claudia Mariana Beatriz Leonor Matilde Carolina ' +
    'Margarida Francisca Madalena Laura Alice Clara Benedita Lara Luísa Luisa Filipa Raquel Andreia Vânia Vania Diana Daniela ' +
    'Bárbara Barbara Alexandra Fernanda Lúcia Lucia Rosa Fátima Fatima Graça Conceição Glória Gloria Manuela Natália Natalia ' +
    'Olga Odete Irene Amélia Amelia Lurdes Céu Ceu Graciete Adelaide Albertina Eduardo Eduarda Gil Íris Iris Júlia Julia Júlio Julio').split(' '));
  const ROLES = 'cliente|constituinte|senhorio|senhoria|inquilino|inquilina|arrendatário|arrendatária|locador|locadora|locatário|locatária|' +
    'autor|autora|réu|ré|arguido|arguida|ofendido|ofendida|trabalhador|trabalhadora|empregador|empregadora|filho|filha|marido|mulher|' +
    'esposa|cônjuge|companheiro|companheira|pai|mãe|irmão|irmã|avô|avó|herdeiro|herdeira|testador|testadora|menor|vizinho|vizinha|sr|sra|dr|dra|eng|enga|prof|profa';
  // Roles are lower case mid-sentence and capitalised at its start ("Cliente João…", "Sr.").
  const ROLE_BEFORE = new RegExp(String.raw`(?:^|[^\wÀ-ÿ])(?:${ROLES.split('|').map((r) => `[${r[0]}${r[0].toUpperCase()}]${r.slice(1)}`).join('|')})\.?\s+(?:(?:o|a)\s+)?$`);
  const PARTICLES = 'de|da|do|dos|das|e';
  const PARTICLE = new RegExp(`^(${PARTICLES})$`, 'i');
  const CAP = '[A-ZÀ-Ý][a-zà-ÿ]+(?:-[A-ZÀ-Ý][a-zà-ÿ]+)?';
  const UP = '[A-ZÀ-Ý][A-ZÀ-Ý]+';
  const B0 = '(?<![\\wÀ-ÿ])', B1 = '(?![\\wÀ-ÿ])';
  const titled = (w) => w[0] + w.slice(1).toLowerCase();

  const nifOk = (d) => {
    d = d.replace(/\D/g, '');
    if (!/^[1235-9]\d{8}$/.test(d)) return false;
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += Number(d[i]) * (9 - i);
    const check = 11 - (sum % 11);
    return (check >= 10 ? 0 : check) === Number(d[8]);
  };
  const ibanOk = (raw) => {
    const s = raw.replace(/\s+/g, '').toUpperCase();
    const moved = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
    let rest = 0;
    for (const ch of moved) rest = (rest * 10 + Number(ch)) % 97;
    return rest === 1;
  };

  // A run of capitalised words: is it a person, and which part of it?
  function personIn(run, before) {
    const words = run.split(/\s+/);
    let a = 0;
    // Sentence openers and institution words lead into a name: "Se Maria Silva".
    while (a < words.length && !FIRST_NAMES.has(words[a]) && (NOT_NAMES.has(words[a]) || PARTICLE.test(words[a]))) a++;
    let b = words.length;
    while (b > a && PARTICLE.test(words[b - 1])) b--;
    const rest = words.slice(a, b);
    const core = rest.filter((w) => !PARTICLE.test(w));
    if (!core.length) return null;
    const role = a === 0 && ROLE_BEFORE.test(before) && !NOT_NAMES.has(core[0]);
    const hasFirst = core.some((w) => FIRST_NAMES.has(w));
    const plain = core.length >= 2 && core.every((w) => !NOT_NAMES.has(w));
    return role || hasFirst || plain ? rest.join(' ') : null;
  }

  // Order matters: earlier rules take their words first.
  const RULES = [
    ['EMAIL', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
    ['IBAN', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){4,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g, ibanOk],
    ['NIB', /\b\d{4}[ .]?\d{4}[ .]?\d{11}[ .]?\d{2}\b/g],
    ['DOCUMENTO', /\b\d{8}[ ]?\d[ ]?[A-Z]{2}\d\b/g],
    ['DOCUMENTO', /\b(?:BI|bilhete de identidade|cartão de cidadão)\s*(?:n\.?\s*º\s*)?:?\s*\d{6,9}(?:[ -]?\d)?\b/gi],
    ['NIF', /\b(?:NIF|NIPC|contribuinte)\s*(?:n\.?\s*º\s*)?:?\s*\d{3}[ .]?\d{3}[ .]?\d{3}\b/gi],
    ['NISS', /\b(?:NISS|segurança social)\s*(?:n\.?\s*º\s*)?:?\s*\d{11}\b/gi],
    ['TELEFONE', /(?:\+351[ ]?)?\b(?:9[1236]\d[ .-]?\d{3}[ .-]?\d{3}|2\d[ .-]?\d{3}[ .-]?\d{4}|2\d{2}[ .-]?\d{3}[ .-]?\d{3})\b/g],
    ['NIF', /\b[1235-9]\d{2}[ .]?\d{3}[ .]?\d{3}\b/g, nifOk],
    ['MATRICULA', /\b(?:[A-Z]{2}-\d{2}-[A-Z]{2}|\d{2}-[A-Z]{2}-\d{2}|\d{2}-\d{2}-[A-Z]{2}|[A-Z]{2}-\d{2}-\d{2})\b/g],
    ['PROCESSO', /\b\d{1,6}\/\d{2}\.\d{1,2}[A-Z]{1,3}[A-Z0-9]{0,8}\b/g],
    ['DATA', new RegExp(String.raw`(?<=\b(?:nascid[oa]|data de nascimento|nasceu)\s*(?:em|a|:)?\s*)(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2} de [a-zç]+ de \d{4})`, 'gi')],
    ['MORADA', new RegExp(String.raw`${B0}(?:Rua|R\.|Avenida|Av\.|Travessa|Tv\.|Largo|Praça|Pç\.|Estrada|Calçada|Alameda|Beco|Quinta|Urbanização|Bairro)\s+(?:(?:${PARTICLES})\s+)?(?:\d{1,2}\s+de\s+${CAP}|${CAP})(?:\s+(?:(?:${PARTICLES})\s+)?${CAP}){0,4}(?:,?\s*(?:n\.?\s*º\s*)?\d+[A-Za-z]?)?(?:,?\s*\d+\.?\s*º?\s*(?:[A-Za-z]{1,3}|esq\.?|dto\.?|frente)?)?`, 'g')],
    ['CODPOSTAL', /\b\d{4}-\d{3}\b/g],
    ['EMPRESA', new RegExp(String.raw`${B0}(?:${CAP}|${UP})(?:\s+(?:(?:${PARTICLES}|&)\s+)?(?:${CAP}|${UP})){0,5},?\s+(?:Lda\.?|Limitada|S\.\s?A\.|SA|Unipessoal(?:,?\s+Lda\.?)?|SGPS(?:,?\s+S\.\s?A\.)?|S\.\s?R\.\s?L\.)(?![\wÀ-ÿ])`, 'g')],
  ];
  const NAME_RUN = new RegExp(String.raw`${B0}${CAP}(?:\s+(?:(?:${PARTICLES})\s+)?${CAP})*${B1}`, 'g');
  const CAPS_RUN = new RegExp(String.raw`${B0}${UP}(?:\s+(?:(?:DE|DA|DO|DOS|DAS|E)\s+)?${UP}){1,5}${B1}`, 'g');

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // terms: names the person lists; keep: values the person chose to leave visible.
  function mask(text, { terms = [], keep = new Set() } = {}) {
    const table = new Map(); // original -> placeholder
    const counts = {};
    // Placeholders the person typed themselves are not reused.
    for (const m of text.matchAll(/\[([A-Z]+)_(\d+)\]/g)) counts[m[1]] = Math.max(counts[m[1]] || 0, Number(m[2]));
    const found = [];
    const take = (kind, original) => {
      const key = original.trim();
      if (!table.has(key)) {
        counts[kind] = (counts[kind] || 0) + 1;
        table.set(key, `[${kind}_${counts[kind]}]`);
        found.push({ kind, original: key, placeholder: table.get(key) });
      }
      return table.get(key);
    };
    // Values the person chose to keep visible are set aside so no rule reaches inside them.
    const kept = [...keep].filter((v) => v.length > 1).sort((a, b) => b.length - a.length);
    let out = text.replace(/[   ]/g, ' ');
    kept.forEach((v, i) => { out = out.split(v).join(`\u0000${i}\u0000`); });
    // Listed names first, whole and word by word, the same placeholder for each part.
    for (const term of terms.map((t) => t.trim()).filter((t) => t.length > 1)) {
      if (keep.has(term)) continue;
      const placeholder = take('PESSOA', term);
      const words = term.split(/\s+/).filter((w) => w.length > 2 && !PARTICLE.test(w));
      for (const part of [term, ...words]) {
        out = out.replace(new RegExp(`${B0}${escapeRe(part)}${B1}`, 'gi'), placeholder);
      }
    }
    for (const [kind, re, ok] of RULES) {
      out = out.replace(re, (m) => {
        const key = m.trim();
        if (keep.has(key) || (ok && !ok(key.replace(/^(?:NIF|NIPC|contribuinte)\s*(?:n\.?\s*º\s*)?:?\s*/i, '')))) return m;
        return m.replace(key, take(kind, key));
      });
    }
    out = out.replace(CAPS_RUN, (m) => (m.split(/\s+/).some((w) => FIRST_NAMES.has(titled(w))) ? take('PESSOA', m) : m));
    out = out.replace(NAME_RUN, (m, offset, whole) => {
      const name = personIn(m, whole.slice(Math.max(0, offset - 40), offset));
      return name && !keep.has(name) ? m.replace(name, take('PESSOA', name)) : m;
    });
    out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
    const back = new Map([...table].map(([k, v]) => [v, k]));
    return { text: out, table: back, found };
  }

  // Originals still present in the text about to leave the page.
  function leaks(text, table, terms = []) {
    const folded = text.toLowerCase();
    return [...new Set([...table.values(), ...terms.map((t) => t.trim()).filter(Boolean)])].filter((v) => v.length > 1 && folded.includes(v.toLowerCase()));
  }

  function unmask(text, table) {
    return text.replace(/\[[A-Z]+_\d+\]/g, (p) => (table.has(p) ? table.get(p) : p));
  }

  globalThis.portalPrivacy = { mask, unmask, leaks, nifOk, ibanOk };
})();
