/** What phones and tablets see instead of the desktop. Plain DOM, so they don't download the rest. */
import type { Device } from '../lib/device';

const ART = `
<svg viewBox="0 0 360 236" fill="none" aria-hidden="true" class="w-full h-auto">
  <defs>
    <linearGradient id="do-sky" x1="40" y1="10" x2="320" y2="210" gradientUnits="userSpaceOnUse">
      <stop stop-color="#1e1b4b"/><stop offset=".55" stop-color="#4338ca"/><stop offset="1" stop-color="#0e7490"/>
    </linearGradient>
    <linearGradient id="do-bars" x1="176" y1="98" x2="256" y2="136" gradientUnits="userSpaceOnUse"><stop stop-color="#818cf8"/><stop offset="1" stop-color="#22d3ee"/></linearGradient>
    <clipPath id="do-screen"><rect x="46" y="14" width="268" height="172" rx="8"/></clipPath>
  </defs>
  <rect x="38" y="6" width="284" height="188" rx="15" fill="#0b0d14" stroke="#fff" stroke-opacity=".18"/>
  <g clip-path="url(#do-screen)">
    <rect x="46" y="14" width="268" height="172" fill="url(#do-sky)"/>
    <circle cx="276" cy="40" r="78" fill="#22d3ee" opacity=".16"/>
    <circle cx="82" cy="176" r="86" fill="#a78bfa" opacity=".2"/>
    <rect x="46" y="14" width="268" height="11" fill="#0b0d14" fill-opacity=".45"/>
    <circle cx="54" cy="19.5" r="2.2" fill="#a5b4fc"/>
    <rect x="60" y="18" width="20" height="3" rx="1.5" fill="#fff" fill-opacity=".6"/>
    <rect x="286" y="18" width="21" height="3" rx="1.5" fill="#fff" fill-opacity=".6"/>
    <g class="do-back">
      <rect x="72" y="42" width="132" height="92" rx="7" fill="#171a26" stroke="#fff" stroke-opacity=".16"/>
      <circle cx="80" cy="50" r="2" fill="#f87171"/><circle cx="87" cy="50" r="2" fill="#fbbf24"/><circle cx="94" cy="50" r="2" fill="#4ade80"/>
      <path d="M72 58h132" stroke="#fff" stroke-opacity=".1"/>
      <rect x="79" y="65" width="25" height="4" rx="2" fill="#818cf8"/><rect x="79" y="74" width="21" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/><rect x="79" y="82" width="24" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/><rect x="79" y="90" width="18" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/>
      <path d="M111 58v76" stroke="#fff" stroke-opacity=".1"/>
      <rect x="119" y="67" width="48" height="5" rx="2.5" fill="#fff" fill-opacity=".7"/><rect x="119" y="79" width="74" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/><rect x="119" y="87" width="66" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/><rect x="119" y="95" width="70" height="3" rx="1.5" fill="#fff" fill-opacity=".25"/>
    </g>
    <g class="do-front">
      <rect x="164" y="70" width="116" height="80" rx="7" fill="#232738" stroke="#fff" stroke-opacity=".22"/>
      <circle cx="172" cy="78" r="2" fill="#f87171"/><circle cx="179" cy="78" r="2" fill="#fbbf24"/><circle cx="186" cy="78" r="2" fill="#4ade80"/>
      <path d="M164 86h116" stroke="#fff" stroke-opacity=".1"/>
      <path d="M176 136v-14M192 136v-26M208 136v-19M224 136v-34M240 136v-23M256 136v-38" stroke="url(#do-bars)" stroke-width="8" stroke-linecap="round"/>
      <path d="m262 134 0 17 4.2-4 2.9 6.5 3-1.3-2.9-6.4 5.8-.400Z" fill="#fff" stroke="#0b0d14" stroke-width=".9" stroke-linejoin="round"/>
    </g>
    <rect x="121" y="163" width="118" height="17" rx="6" fill="#0b0d14" fill-opacity=".5" stroke="#fff" stroke-opacity=".18"/>
    <rect x="126" y="166" width="11" height="11" rx="3" fill="#818cf8"/><rect x="142" y="166" width="11" height="11" rx="3" fill="#fbbf24"/><rect x="158" y="166" width="11" height="11" rx="3" fill="#4ade80"/><rect x="174" y="166" width="11" height="11" rx="3" fill="#f472b6"/><rect x="190" y="166" width="11" height="11" rx="3" fill="#22d3ee"/><rect x="206" y="166" width="11" height="11" rx="3" fill="#f87171"/><rect x="222" y="166" width="11" height="11" rx="3" fill="#a78bfa"/>
  </g>
  <path d="M8 198h344l-9 17a10 10 0 0 1-9 5H26a10 10 0 0 1-9-5Z" fill="#2a2f42" stroke="#fff" stroke-opacity=".14"/>
  <path d="M148 198h64l-3 5a4 4 0 0 1-3.5 2h-51a4 4 0 0 1-3.5-2Z" fill="#0b0d14" fill-opacity=".55"/>
</svg>`;

const page = (kind: Device) => `
<main class="do fixed inset-0 overflow-y-auto text-fg">
  <div class="min-h-full flex flex-col items-center justify-center gap-8 px-6 py-10 text-center mx-auto max-w-[460px] md:max-w-[560px] md:gap-10 [@media(max-height:560px)_and_(orientation:landscape)]:flex-row [@media(max-height:560px)_and_(orientation:landscape)]:max-w-[900px] [@media(max-height:560px)_and_(orientation:landscape)]:text-left [@media(max-height:560px)_and_(orientation:landscape)]:py-6">
    <div class="w-full max-w-[340px] md:max-w-[440px] min-w-0">${ART}</div>
    <div class="w-full min-w-0">
      <h1 class="text-[27px] md:text-[34px] leading-[1.15] font-semibold tracking-tight text-balance">AetherOS is made for computers</h1>
      <p class="mt-3 text-[16px] md:text-[17px] leading-relaxed text-muted text-pretty">It’s a whole desktop, with windows to arrange, a dock and keyboard shortcuts. That needs a mouse or trackpad and room to work, so open it on your laptop or desktop.</p>
      ${kind === 'touch' ? '<p class="mt-3 text-[15px] leading-relaxed text-muted text-balance">Is this a laptop? Attach its keyboard, or connect a mouse, and AetherOS opens by itself.</p>' : ''}
      <p data-address class="selectable mt-6 rounded-xl border border-line-strong bg-panel px-4 py-3 font-mono text-[14px] text-center break-all"></p>
      <div class="mt-3 flex gap-2.5">
        <button data-share hidden class="flex-1 h-12 rounded-xl bg-accent text-accent-fg text-[15px] font-medium active:brightness-90">Share link</button>
        <button data-copy class="flex-1 h-12 rounded-xl text-[15px] font-medium active:brightness-90">Copy link</button>
      </div>
      <p data-said role="status" class="mt-3 min-h-5 text-[13.5px] text-muted text-center"></p>
    </div>
  </div>
</main>`;

/** Returns a function that takes the page away again. */
export function showDesktopOnly(root: HTMLElement, kind: Device): () => void {
  const gone = new AbortController();
  const on = { signal: gone.signal };

  const html = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)');
  const paint = () => {
    html.classList.toggle('dark', dark.matches);
    html.style.colorScheme = dark.matches ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark.matches ? '#0b0d14' : '#eef0f6');
  };
  paint();
  dark.addEventListener('change', paint, on);

  root.innerHTML = page(kind);
  const get = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!;
  const address = get('address'), share = get<HTMLButtonElement>('share'), copy = get<HTMLButtonElement>('copy'), said = get('said');
  const url = new URL('.', location.href).href;
  address.textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');

  const canShare = typeof navigator.share === 'function';
  share.hidden = !canShare;
  copy.classList.add(...(canShare ? ['bg-active'] : ['bg-accent', 'text-accent-fg']));

  share.addEventListener('click', () => {
    navigator.share({ title: 'AetherOS', url }).catch((e: Error) => {
      if (e.name !== 'AbortError') said.textContent = 'Sharing isn’t available here. Copy the link instead.';
    });
  }, on);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      said.textContent = 'Link copied. Paste it into a message to yourself.';
    } catch {
      getSelection()?.selectAllChildren(address);
      said.textContent = 'Copying isn’t allowed here. Hold the address above to copy it.';
    }
  }, on);

  if (kind === 'mobile' && import.meta.env.PROD) void forgetProgram();
  return () => { gone.abort(); root.replaceChildren(); };
}

/** Earlier versions kept a copy of the program on phones. Removes that copy, never anyone's files. */
async function forgetProgram() {
  try {
    for (const r of await navigator.serviceWorker?.getRegistrations() ?? []) await r.unregister();
    for (const k of await caches.keys()) if (k.startsWith('aetheros-')) await caches.delete(k);
  } catch { /* nothing kept, or storage is blocked */ }
}
