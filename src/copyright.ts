import { IS_EXTENSION } from './types';

const sydney = new Intl.DateTimeFormat('en-AU', { year: 'numeric', timeZone: 'Australia/Sydney' });
const acknowledgement = '<p>The Just Us League Limited acknowledges the Traditional Custodians of the lands on which we meet in the Illawarra, and pays respects to Elders past and present. We pay our respects to all Aboriginal and Torres Strait Islander people who join our programs.</p>';

const initiative = `<p>Kewas is an <a href="/projects/#kewas">Australian AI Society project</a>. The Society is a joint initiative of<br>
  Expert &amp; Decision Support Systems Institute Pty Ltd (ABN 93 162 635 207)<br>
  and The Just Us League Limited (ABN 50 603 437 467).</p>`;

export function webCredits(): string {
  if (IS_EXTENSION) return '';
  const society = location.hostname === 'aisoc.au' || location.hostname === 'preview.aisoc.au';
  return `<p>© <span data-copyright-year>${sydney.format(Date.now())}</span> Kewas contributors</p>${society ? initiative + acknowledgement : ''}`;
}

// Recording and settings can both stay open over New Year. Only update the year.
if (!IS_EXTENSION && typeof window !== 'undefined') {
  let timer: number;
  function refresh(): void {
    const now = Date.now();
    const year = document.querySelector('footer [data-copyright-year]');
    if (year) year.textContent = sydney.format(now);
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 3600000 - now % 3600000);
  }
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', refresh);
  refresh();
}
