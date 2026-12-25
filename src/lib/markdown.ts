import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({ gfm: true, breaks: false });

// Make every link safe: no referrer, new context, and flagged for the OS link guard.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    if (node.getAttribute('href')?.startsWith('#')) { node.removeAttribute('target'); return; }
    node.setAttribute('rel', 'noopener noreferrer');
    node.setAttribute('target', '_blank');
    node.setAttribute('data-external', '1');
  }
  if (node.tagName === 'INPUT') {
    // Only checkboxes that came from "- [ ]" can be ticked; `disabled` is how the parser marks them.
    if (node.getAttribute('type') === 'checkbox' && node.hasAttribute('disabled')) node.removeAttribute('disabled');
    else node.remove();
  }
  // Block remote images (tracking pixels) — only local/data/blob sources are allowed.
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? '';
    if (!/^(data:|blob:)/.test(src)) {
      node.setAttribute('data-blocked-src', src);
      node.setAttribute('alt', `[remote image blocked: ${src.slice(0, 60)}]`);
      node.removeAttribute('src');
    }
  }
});

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** [[Note]] and [[Note|shown text]]. Resolved by whoever displays the result, via data-wiki. */
marked.use({
  extensions: [{
    name: 'wiki', level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenizer(src: string) {
      const m = /^\[\[([^[\]\n|]{1,120})(?:\|([^[\]\n]{1,120}))?\]\]/.exec(src);
      return m ? { type: 'wiki', raw: m[0], target: m[1].trim(), label: (m[2] ?? m[1]).trim() } : undefined;
    },
    renderer: (t) => `<span class="wiki-link" role="link" tabindex="0" data-wiki="${escapeHtml(t.target)}">${escapeHtml(t.label)}</span>`,
  }],
});
export const wikiLinks = (src: string) => [...src.matchAll(/\[\[([^[\]\n|]{1,120})(?:\|[^[\]\n]*)?\]\]/g)].map((m) => m[1].trim());

const CALLOUT: Record<string, string> = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution' };

export function renderMarkdown(src: string): string {
  const html = (marked.parse(src, { async: false }) as string)
    // > [!TIP] and friends, the way GitHub writes them.
    .replace(/<blockquote>\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:<br\s*\/?>)?\s*/g, (_, k: string) => `<blockquote class="callout callout-${k.toLowerCase()}"><p><strong>${CALLOUT[k]}</strong></p><p>`);
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'checked'], FORBID_TAGS: ['style', 'iframe', 'form'] });
}

export function sanitizeHtml(html: string) {
  return DOMPurify.sanitize(html);
}

/** Toggle the n-th GitHub task list checkbox in markdown source. */
export function toggleTask(src: string, index: number): string {
  let i = -1;
  let fence: string | null = null;
  return src.split('\n').map((line) => {
    // Checkboxes inside code blocks are text, and aren't rendered as boxes.
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.trim().slice(f[1].length)) fence = null; return line; }
    if (f) { fence = f[1]; return line; }
    return line.replace(/^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s)/, (m, a, mark, b) => (++i === index ? `${a}${mark === ' ' ? 'x' : ' '}${b}` : m));
  }).join('\n');
}

export function firstHeading(src: string) {
  const m = /^#{1,3}\s+(.+)$/m.exec(src);
  return m ? m[1].trim() : null;
}

export function plainSnippet(src: string, n = 120) {
  return src
    .replace(/^#{1,6}\s+.*$/m, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-[\]()!|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
}
