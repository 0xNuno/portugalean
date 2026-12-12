// Readings of the candidates. For now they reach the project through its GitHub issue form,
// prefilled; the owner merges them. The dropdown texts come from the form itself (build time).
// The link is a plain link kept up to date, so it works wherever pop-up windows are refused.
(() => {
  const url = document.querySelector('meta[name="issue-url"]').content;
  const verdicts = JSON.parse(document.querySelector('meta[name="issue-verdicts"]').content);
  for (const card of document.querySelectorAll('section.card')) {
    const id = card.dataset.id;
    const link = card.querySelector('a.send');
    const update = () => {
      const picked = card.querySelector('input[type="radio"]:checked');
      const params = new URLSearchParams({ title: `${id}: `, finding: id });
      if (picked) params.set('verdict', verdicts[+picked.value] || '');
      const why = card.querySelector('textarea').value.trim();
      if (why) params.set('explanation', why);
      link.href = `${url}&${params}`;
    };
    card.addEventListener('change', update);
    card.addEventListener('input', update);
  }
})();
