import type { Vfs } from './vfs';
import { HOME } from '../lib/path';

/** A greeting name that can't be mistaken for formatting. */
const plainName = (name = '') => name.replace(/[^\p{L}\p{N} '’.-]/gu, '').trim().slice(0, 40);

export function welcomeDoc(userName?: string): string {
  const name = plainName(userName);
  return `# Welcome${name && name !== 'Aether User' && name !== 'Guest' ? `, ${name}` : ''}

A private desktop that lives in your browser. There's no account and nothing to install, and what you make here is encrypted on this device before it's saved.

## Make it yours

- [ ] Press <kbd>Ctrl</kbd> <kbd>K</kbd> and type an app, a file name or a sum like \`2^10 * 3\`
- [ ] Drag a photo or document from your computer onto the desktop
- [ ] [Pick a theme, color and wallpaper](#/settings/appearance)
- [ ] [Set a passphrase](#/settings/privacy) so only you can open your files
- [ ] [Save an encrypted backup](#/settings/storage) somewhere safe

> [!IMPORTANT]
> Nobody can reset your passphrase, not even us. Write it down, and keep a backup.

## Where to start

| Open | To |
|---|---|
| [Notes](#/notes) | Write, link ideas together and keep a journal |
| [Files](#/files) | Organize, preview and restore earlier versions |
| [Calendar](#/calendar) and [Tasks](#/tasks) | Plan your week, with repeats and reminders |
| [Keychain](#/keychain) | Keep passwords, cards and 2FA codes |
| [Cortex](#/cortex) | Ask an AI that runs on your own device |
| [Code](#/code) and [Terminal](#/terminal) | Build and run things safely in a sandbox |

## Move faster

| Press | To |
|---|---|
| <kbd>Alt</kbd> <kbd>Tab</kbd> | Switch windows |
| <kbd>Alt</kbd> <kbd>O</kbd> | See everything that's open |
| <kbd>Alt</kbd> <kbd>←</kbd> or <kbd>→</kbd> | Put a window on one half of the screen |
| <kbd>Alt</kbd> <kbd>1</kbd> to <kbd>4</kbd> | Change workspace |
| <kbd>Alt</kbd> <kbd>L</kbd> | Lock right away |
| <kbd>Alt</kbd> <kbd>/</kbd> | See every shortcut |

## How your data is protected

Files, notes, passwords and events are encrypted with AES-256-GCM. Your passphrase protects the key to all of it, and is never stored or sent anywhere. AetherOS has no telemetry, and [Shield](#/shield/network) lists every connection it makes, so you can check for yourself.

> [!TIP]
> This is an ordinary note. Tick things off, edit it, or move it to the Trash when you're done.
`;
}

/** Fingerprint of the welcome note shipped up to 2.1. */
const OLD_WELCOME = { size: 1082, sha256: 'b960c48632a4b62530bf313ff3137242e97758571d01e47f93776878b6226dda' };

/** Bring a welcome note nobody has edited up to date. The old text stays in its version history. */
export async function refreshWelcome(v: Vfs, userName?: string) {
  const path = `${HOME}/Desktop/Welcome.md`;
  if (v.stat(path)?.size !== OLD_WELCOME.size) return;
  const text = new TextEncoder().encode(await v.readText(path));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', text))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hash === OLD_WELCOME.sha256) await v.writeText(path, welcomeDoc(userName));
}

const NOTE = `# Getting started with Notes

Notes are Markdown files saved in \`~/Notes\` — encrypted, searchable and portable.

- [x] Open AetherOS
- [ ] Write your first note
- [ ] Pin something important

**Bold**, *italic*, \`code\`, [links](https://example.com) and tables all work.

\`\`\`js
console.log('Hello from AetherOS');
\`\`\`
`;

const IDEAS = `# Ideas

- A weekend project: build an Aether app with the SDK (open **App Center → Developers**)
- Plan the next trip in Calendar
- Move passwords into **Keychain** and turn on 2FA codes
`;

const HELLO_JS = `// Open this file in Code and press ▶ Run to execute it in a sandbox.
const greet = (name) => \`Hello, \${name}! The time is \${new Date().toLocaleTimeString()}.\`;
console.log(greet('Aether'));

const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));
console.log('fib(20) =', fib(20));
`;

const HELLO_HTML = `<!doctype html>
<html>
<head>
  <style>
    body { font-family: system-ui; display: grid; place-items: center; height: 100vh; margin: 0;
           background: linear-gradient(135deg, #1e1b4b, #0f766e); color: white; }
    button { font-size: 18px; padding: 12px 22px; border-radius: 12px; border: 0; cursor: pointer; }
  </style>
</head>
<body>
  <div style="text-align:center">
    <h1>My first Aether app</h1>
    <p>Runs in a locked-down sandbox — no network, no access to your files unless you allow it.</p>
    <button onclick="aether.notify('Hello!', 'Sent from a sandboxed app')">Send a notification</button>
  </div>
</body>
</html>
`;

const BUDGET = `Category,January,February,March
Rent,1200,1200,1200
Groceries,340,310,365
Transport,90,120,85
Utilities,140,135,150
Fun,200,180,240
Total,=SUM(B2:B6),=SUM(C2:C6),=SUM(D2:D6)
`;

function art(a: string, b: string, c: string, shapes: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="0.55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>
<filter id="b"><feGaussianBlur stdDeviation="60"/></filter></defs>
<rect width="1600" height="1000" fill="url(#g)"/><g filter="url(#b)" opacity="0.85">${shapes}</g></svg>`;
}

const ART_1 = art('#0b1026', '#3b2a7a', '#0e7490',
  '<circle cx="420" cy="380" r="260" fill="#7c3aed"/><circle cx="1150" cy="620" r="320" fill="#0891b2"/><circle cx="900" cy="250" r="180" fill="#f472b6"/>');
const ART_2 = art('#1a0b0b', '#7c2d12', '#fbbf24',
  '<circle cx="1200" cy="300" r="240" fill="#fde68a"/><ellipse cx="500" cy="800" rx="600" ry="220" fill="#9a3412"/><circle cx="300" cy="300" r="160" fill="#f97316"/>');
const ART_3 = art('#04130f', '#065f46', '#a7f3d0',
  '<circle cx="800" cy="500" r="300" fill="#34d399"/><circle cx="300" cy="200" r="200" fill="#0f766e"/><circle cx="1350" cy="820" r="260" fill="#d9f99d"/>');

export async function seedFileSystem(v: Vfs, opts: { userName?: string; legacy?: { path: string; content: string }[] } = {}) {
  for (const d of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Notes', 'Projects']) {
    await v.mkdir(`${HOME}/${d}`);
  }
  await v.writeText(`${HOME}/Desktop/Welcome.md`, welcomeDoc(opts.userName));
  await v.writeText(`${HOME}/Notes/Getting Started.md`, NOTE);
  await v.writeText(`${HOME}/Notes/Ideas.md`, IDEAS);
  await v.writeText(`${HOME}/Projects/hello.js`, HELLO_JS);
  await v.writeText(`${HOME}/Projects/hello-app.html`, HELLO_HTML);
  await v.writeText(`${HOME}/Documents/Budget.csv`, BUDGET);
  await v.writeText(`${HOME}/Pictures/Nebula.svg`, ART_1);
  await v.writeText(`${HOME}/Pictures/Ember.svg`, ART_2);
  await v.writeText(`${HOME}/Pictures/Lagoon.svg`, ART_3);

  if (opts.legacy?.length) {
    for (const f of opts.legacy) {
      const rel = f.path.replace(/^\/home\/user\/?/, '').replace(/^\/+/, '');
      await v.writeText(`${HOME}/Documents/Imported from v1/${rel || 'untitled.txt'}`, f.content);
    }
  }
}
