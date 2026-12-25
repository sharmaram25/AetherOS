<div align="center">

# AetherOS 2.2 — *Halcyon*

### The private operating system that lives in a browser tab.

Encrypted by default · on-device AI · local-first · zero telemetry · extensible with sandboxed apps

[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=0B1020)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)](https://vitejs.dev/)
[![Crypto](https://img.shields.io/badge/WebCrypto-AES--256--GCM-10b981)](#security-model)
[![License](https://img.shields.io/badge/License-MIT-22c55e)](#license)

</div>

---

AetherOS turns any modern browser into a complete, private desktop. Every file, note, password and event is **encrypted on-device with AES-256-GCM** before it touches storage. There are no accounts, no servers and no analytics — and a strict Content-Security-Policy limits outside connections to the hosts that serve the optional AI models.

Its assistant, Cortex, can run a language model (SmolLM2, Qwen, Llama or Phi) on your own GPU through WebGPU and [WebLLM](https://github.com/mlc-ai/web-llm). The model downloads once, and your prompts never leave the browser.

It's designed to be the thing you'd actually trust with your life admin, and a platform others can build on.

## Highlights

| | |
|---|---|
| 🔐 **Encrypted vault** | AES-256-GCM per record, 600k-round PBKDF2 passphrase or non-extractable device key, brute-force throttling, auto-lock, instant key rotation |
| 🛡️ **Shield privacy center** | Privacy score with one-click fixes, per-app permissions, sensor & access audit log, live network transparency log, raw-ciphertext viewer |
| 🪟 **Real window manager** | Drag, 8-way resize, magnetic edges, half & quarter snapping with previews, 4 workspaces, overview (Alt O), Alt-Tab switcher, session restore |
| 🖥️ **Any monitor** | Made for computers, from small laptops to 8K and ultrawide: it scales itself to the monitor and re-flows when the window or monitor changes. Phones and tablets get a page that says so, with the link to send to a computer |
| 🧭 **Real navigation** | Browser Back and Forward move through windows and pages; every app has an address (`#/settings/privacy`) that never contains file names or searches |
| ✈️ **Works offline** | Installable; all apps run without a connection, and updates wait until you restart |
| 🔎 **Spotlight** (Ctrl K) | Fuzzy search over apps, commands, file names *and decrypted file contents*, inline calculator, ask-Cortex fallback |
| 🧩 **App platform** | Install sandboxed HTML apps (`.aetherapp`), capability-based SDK, permission prompts, built in Code with one-click install |
| 🤖 **On-device AI** | Cortex: understands requests offline (“schedule lunch tomorrow at 1pm”, “wake me at 7 every weekday”) + optional WebGPU LLMs (Qwen, Llama, Phi, SmolLM) — prompts never leave the device |
| 👻 **Guest sessions** | RAM-only sessions that vanish completely when you exit |
| 💾 **Portable backups** | Streamed, tamper-evident `.aether` files (per-frame AES-GCM, header-bound), verified before any restore touches your data |
| 🕰️ **Version history** | Copy-on-write storage keeps an encrypted snapshot per editing burst — preview, restore or export any earlier version |
| 🔬 **See it happen** | Live crypto monitor of every seal/open, one-click integrity scan of every record, and a per-file view of the raw ciphertext, IV and GCM tag |

## The app suite (19 built-in apps)

**Productivity** — Notes (Markdown, notebooks, `[[links]]` and backlinks, daily journal, clickable checklists) · Calendar (month/week/agenda, drag to move and resize, repeating and multi-day events, `.ics` import/export with time zones) · Tasks (Kanban + list, boards, subtasks, quick add: “Send invoice friday !high #work”) · Sheets (20,000 rows, ~70 functions, point-and-click references, fill, sort, undo, CSV) · Cortex (AI)

**Privacy** — Keychain (password manager with RFC-6238 2FA codes, generator, offline security audit, CSV import) · Shield (privacy center)

**Developer** — Code (CodeMirror 6, tabs, file tree, sandboxed JS runner, live HTML/Markdown preview, install-as-app) · Terminal (real shell: pipes, redirects, `&&`, globs, env vars, tab completion, 50+ commands incl. `seal`/`unseal` file encryption and a sandboxed `js`)

**Media & Creativity** — Photos (library, viewer, editor; strips GPS/EXIF without touching the image) · Media (audio/video, visualizer, media keys) · Canvas (paint: brushes, shapes, flood fill, eyedropper, text) · Camera (permission-gated, live in-use indicator, photo/video)

**System & Utilities** — Files (multi-select, drag & drop, preview pane, trash, starred, checksum, password-seal) · Settings · App Center · Monitor (real FPS, main-thread latency, heap, storage, processes) · Clock (world clock with time slider, alarms, stopwatch, timers, Pomodoro focus with auto-DND) · Calculator (basic/scientific/programmer/units)

## Security model

```
passphrase ──PBKDF2-SHA256 (600k, 128-bit salt)──► KEK ──AES-GCM wrap──► DEK (random 256-bit)
                                                                            │
          IndexedDB:  vault:header  (wrapped DEK, salt — no plaintext)      │ AES-256-GCM, random 96-bit IV,
                      fs:index      (encrypted directory tree)  ◄───────────┤ record-bound associated data
                      blob:<rand>   (encrypted file contents)   ◄───────────┘
```

- **Zero-knowledge at rest.** File names, folder structure and contents are all ciphertext. Blob keys are random IDs, so storage reveals nothing about what you keep.
- **Associated data binding** prevents swapping or replaying encrypted records between keys.
- **Key rotation is instant** — changing your passphrase only re-wraps the DEK.
- **Locking** unmounts every app, drops decrypted caches and forgets the key.
- **Throttling** — repeated wrong passphrases trigger exponential lockouts.
- **CSP (production build)** restricts `connect-src`, `img-src` and `form-action` so data can't be sent to arbitrary servers. The only allowed external hosts are the model mirrors used when *you* opt in to downloading an AI model; sandboxed apps, previews and scripts get no network at all.
- **Remote images in Markdown are blocked** (no tracking pixels); external links require confirmation and never send a referrer.
- **Clipboard hygiene** — copied secrets are auto-cleared.

### Storage guarantees

- **Crash-safe, copy-on-write.** Every write goes to a fresh blob; the encrypted index switches over atomically. Old blobs are deleted only after an index that no longer references them is durable, and orphans from interrupted sessions are collected on the next mount.
- **No lost updates.** Index saves are serialized and coalesced; every mutation applies to the current state after its awaits.
- **Single writer across tabs.** A Web Lock plus a BroadcastChannel hand-off: opening AetherOS in a second tab makes the first flush and lock. A frozen tab whose lock is stolen discards its state without writing.
- **Loud failures.** If storage fills up, you're told immediately and saving retries — nothing fails silently.
- **Unsaved work.** Closing a window asks first. When AetherOS locks itself or restarts for an update, it keeps a copy and tells you where after you unlock.
- **Integrity scan.** Shield → Encryption → *Verify now* authenticates the GCM tag of every stored record.

Covered by `npm test` (Vitest against real IndexedDB semantics): concurrency, crash consistency, versioning, tamper and slot-swap detection, backup truncation/bit-flip/header-tamper detection, the RFC 6238 TOTP vectors, and the engines behind the apps (formulas, shell grammar, calendar math, `.ics`, window placement, routing, request parsing).

**Threat model:** protects data at rest (copied browser profiles, stolen disks, other software reading storage). While unlocked, data is decrypted in the tab's memory; a compromised browser or OS is out of scope for any web app.

## Building apps for AetherOS

An app is one HTML document plus a manifest:

```json
{
  "id": "my-app",
  "name": "My App",
  "icon": "🚀",
  "color": "#6366f1",
  "permissions": ["notifications", "storage"],
  "html": "<button onclick=\"aether.notify('Hi!')\">Hello</button>"
}
```

Apps run in an opaque-origin `sandbox="allow-scripts"` iframe and talk to the OS only through `window.aether`:

| API | Permission |
|---|---|
| `aether.notify(title, body?)` | `notifications` |
| `aether.clipboard.write(text)` | `clipboard` |
| `aether.storage.get / set / remove / keys` | — (private, encrypted, 2 MB) |
| `aether.fs.open({extensions})`, `aether.fs.save(name, content)` | `files` (user picks) |
| `aether.fs.read / write / list(path)` | `files` (runtime consent) |
| `aether.setTitle()`, `aether.theme()`, `aether.on('theme', fn)` | — |

Every call is checked against the manifest *and* user consent, and logged in Shield. Write one in **Code**, hit *Preview*, then *Install as app*.

## Keyboard

| Shortcut | Action |
|---|---|
| `Ctrl K` / `Alt Space` | Spotlight |
| `Alt Tab` / ``Alt ` `` | Switch windows |
| `Alt O` | Overview |
| `Alt ← → ↑ ↓` | Snap / maximize / minimize |
| `Alt 1–4`, `Alt Shift 1–4` | Switch / move to workspace |
| `Alt L` | Lock |
| `Alt /` | All shortcuts |

## Quick start

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # kernel + crypto test suite
npm run build      # type-checks, runs tests, then builds to dist/ with the strict CSP and offline support
npm run preview
```

Requires a modern Chromium, Firefox or Safari. Offline use and installing need HTTPS (or localhost) and hosting at the root of a domain; make sure `sw.js` isn't cached for long. On-device AI chat requires WebGPU (Chrome/Edge 113+).

## Architecture

```text
src/
  kernel/   crypto · db · vault · vfs · session · windows · settings · appdata
            privacy (permissions, sensors, network log) · scheduler · launcher · backup · registry
            router · offline · unsaved
  shell/    Boot · Setup · LockScreen · Desktop · TopBar · Dock · WindowFrame · WindowLayer
            Spotlight · Launchpad · NotificationCenter · QuickSettings · Dialogs · Widgets · Wallpaper (WebGL)
  apps/     19 built-in apps
  sdk/      sandbox runtime · manifest validation · built-in catalog
  ui/       design system primitives (light & dark tokens)
  lib/      display (scaling) · sheet · shell · intent · recur · ics · calc · markdown · totp · route · …
  sw.js     offline copy of the program files (never user data)
```

Upgrading from v1? The setup wizard detects your old unencrypted files, imports them into the encrypted vault, and removes the plaintext copy.

## Author

**Ram Sharma** — Creative Technologist · Full-Stack Builder · Systems UI Enthusiast
[GitHub](https://github.com/sharmaram25) · [Portfolio](https://portfolio-ram-sharma.netlify.app/)

## License

MIT
