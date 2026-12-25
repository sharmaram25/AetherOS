/** The on-device language model and the answer being written. Both outlive the Cortex window; neither outlives a lock. */
import { create } from 'zustand';
import { getAppData, setAppData } from '../kernel/appdata';
import { onBeforeLock } from '../kernel/session';
import { useSettings } from '../kernel/settings';
import { randomId } from '../kernel/crypto';
import { useVfs } from '../kernel/vfs';

export interface Msg { id: string; role: 'user' | 'assistant' | 'system'; content: string; local?: boolean; attachment?: string; stopped?: boolean }
export interface CortexData { messages: Msg[]; model: string; /** Models already downloaded into this browser. */ have?: string[] }

export const MODELS = [
  { id: 'SmolLM2-360M-Instruct-q4f16_1-MLC', name: 'SmolLM2 360M', size: '~280 MB', bytes: 280e6, note: 'Fastest · basic answers' },
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', name: 'Qwen 2.5 0.5B', size: '~420 MB', bytes: 420e6, note: 'Fast · good balance' },
  { id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC', name: 'Llama 3.2 1B', size: '~880 MB', bytes: 880e6, note: 'Smarter · needs ~1.5 GB of graphics memory' },
  { id: 'Phi-3.5-mini-instruct-q4f16_1-MLC', name: 'Phi 3.5 mini', size: '~2.2 GB', bytes: 2.2e9, note: 'Best quality · needs ~4 GB of graphics memory' },
];
export const modelOf = (id: string) => MODELS.find((m) => m.id === id) ?? MODELS[1];
export const CORTEX_DEFAULT: CortexData = { messages: [], model: MODELS[1].id };

type Chunk = { choices: { delta: { content?: string } }[] };
interface Engine {
  reload(model: string): Promise<void>;
  unload(): Promise<void>;
  resetChat(): Promise<void>;
  interruptGenerate(): Promise<void>;
  chat: { completions: { create(o: unknown): Promise<AsyncIterable<Chunk>> } };
}

interface State {
  phase: 'off' | 'loading' | 'ready';
  model: string | null;
  progress: { text: string; p: number };
  busy: boolean;
  /** The answer so far. */
  text: string;
}
export const useCortex = create<State>(() => ({ phase: 'off', model: null, progress: { text: '', p: 0 }, busy: false, text: '' }));
const get = useCortex.getState;

let engine: Engine | null = null;
/** Changes whenever loading or answering is called off, so late results are ignored. */
let loadRun = 0, answerRun = 0;
/** Text of attached files, for follow-up questions. Never stored: the conversation keeps only the name. */
const attached = new Map<string, { name: string; text: string }>();

export const messages = () => getAppData<CortexData>('cortex', CORTEX_DEFAULT).messages;
export function say(m: Omit<Msg, 'id'>, file?: { name: string; text: string }): string {
  const id = randomId(8);
  if (file) attached.set(id, file);
  setAppData<CortexData>('cortex', (d) => ({ ...d, messages: [...d.messages, { ...m, id }].slice(-200) }), CORTEX_DEFAULT);
  return id;
}
export const forgetFiles = () => attached.clear();

export async function gpuReady(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(await gpu?.requestAdapter());
  } catch { return false; }
}

function explain(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/fetch|network|load failed/i.test(msg)) return navigator.onLine ? 'The model couldn’t be downloaded from huggingface.co. A firewall or content blocker may be in the way.' : 'You’re offline. The model needs an internet connection the first time only.';
  if (/quota|storage/i.test(msg)) return 'There isn’t enough browser storage for this model. Free up some space or pick a smaller one.';
  if (/memory|device (?:was )?lost|allocat|buffer/i.test(msg)) return 'Your graphics card ran out of memory. Pick a smaller model, or close other heavy tabs.';
  if (/shader-f16|adapter|webgpu|feature/i.test(msg)) return 'This graphics card or browser doesn’t support what the model needs.';
  return `The model couldn’t start: ${msg.slice(0, 200)}`;
}

export async function loadModel(id: string): Promise<void> {
  if (get().phase === 'loading') return;
  const run = ++loadRun;
  await unloadModel(false);
  useCortex.setState({ phase: 'loading', model: id, progress: { text: 'Getting ready…', p: 0 } });
  try {
    const webllm = await import('@mlc-ai/web-llm');
    if (run !== loadRun) return;
    const next = new webllm.MLCEngine({
      initProgressCallback: (r) => { if (run === loadRun) useCortex.setState({ progress: { text: r.text.replace(/\[[\d/]+\]:?\s*/, ''), p: Math.max(0, Math.min(1, r.progress || 0)) } }); },
    }) as unknown as Engine;
    engine = next;
    await next.reload(id);
    if (run !== loadRun) { void next.unload().catch(() => {}); return; }
    useCortex.setState({ phase: 'ready' });
    setAppData<CortexData>('cortex', (d) => ({ ...d, model: id, have: [...new Set([...(d.have ?? []), id])] }), CORTEX_DEFAULT);
    say({ role: 'system', content: `${modelOf(id).name} is ready and runs on this device.` });
  } catch (e) {
    if (run !== loadRun) return; // cancelled on purpose
    console.error('[cortex]', e);
    engine = null;
    useCortex.setState({ phase: 'off', model: null });
    say({ role: 'system', content: explain(e) });
  }
}

/** Also cancels a download; what has already arrived is kept for next time. */
export async function unloadModel(cancel = true): Promise<void> {
  if (cancel) loadRun++;
  stopAnswer();
  const old = engine;
  engine = null;
  useCortex.setState({ phase: 'off', model: null });
  await old?.unload().catch(() => {});
}

export async function deleteModel(id: string): Promise<void> {
  if (get().model === id) await unloadModel();
  const webllm = await import('@mlc-ai/web-llm');
  await webllm.deleteModelAllInfoInCache(id);
  setAppData<CortexData>('cortex', (d) => ({ ...d, have: d.have?.filter((x) => x !== id) }), CORTEX_DEFAULT);
}

export function stopAnswer() {
  if (!get().busy) return;
  const text = get().text.trim();
  answerRun++;
  void engine?.interruptGenerate().catch(() => {});
  // What was already written is worth keeping.
  if (text) say({ role: 'assistant', content: text, stopped: true });
  useCortex.setState({ busy: false, text: '' });
}

/** The latest messages that fit in `room` characters, oldest first. */
function recent(room: number) {
  const out: { role: string; content: string }[] = [];
  for (const m of messages().filter((x) => x.role !== 'system' && !x.local).reverse()) {
    const file = attached.get(m.id);
    let content = file ? `Here is the file "${file.name}":\n\n"""\n${file.text.slice(0, Math.max(500, Math.floor(room * 0.7)))}\n"""\n\n${m.content}` : m.content;
    if (!out.length) content = content.slice(-room);
    else if (content.length > room) break;
    room -= content.length;
    out.unshift({ role: m.role, content });
  }
  // Some models insist on the first message being a question.
  while (out.length > 1 && out[0].role !== 'user') out.shift();
  return out;
}

/** Answers the conversation as it stands. */
export async function answer(): Promise<void> {
  const eng = engine;
  if (!eng || get().phase !== 'ready' || get().busy) return;
  const run = ++answerRun;
  useCortex.setState({ busy: true, text: '' });
  const system = `You are Cortex, the private on-device assistant inside AetherOS, a local-first encrypted web operating system. The user's name is ${useSettings.getState().userName}. Be concise, warm and accurate. If you don't know something, say so. Use Markdown. Today is ${new Date().toDateString()}.`;
  let out = '', shown = 0;
  try {
    // Scripts like Chinese or Hindi need far more tokens per letter; if it doesn't fit, try with less.
    for (const room of [8000, 3000, 1000]) {
      try {
        const stream = await eng.chat.completions.create({ messages: [{ role: 'system', content: system }, ...recent(room)], stream: true, temperature: 0.6, max_tokens: 900 });
        for await (const c of stream) {
          if (run !== answerRun) return;
          out += c.choices[0]?.delta?.content ?? '';
          // Formatting the whole answer for every word would get slower and slower.
          const now = performance.now();
          if (now - shown > 60) { shown = now; useCortex.setState({ text: out }); }
        }
        break;
      } catch (e) {
        if (out || room === 1000 || !/context window/i.test((e as Error).message)) throw e;
      }
    }
    if (run !== answerRun) return;
    say({ role: 'assistant', content: out.trim() || 'I don’t have an answer to that. Try asking it differently.' });
  } catch (e) {
    if (run !== answerRun) return;
    console.error('[cortex]', e);
    if (out.trim()) say({ role: 'assistant', content: out.trim(), stopped: true });
    say({ role: 'system', content: explain(e).replace('The model couldn’t start:', 'Something went wrong:') });
    if (/lost|disposed/i.test((e as Error).message)) void unloadModel();
  } finally {
    if (run === answerRun) useCortex.setState({ busy: false, text: '' });
  }
}

// Locking keeps nothing of the conversation in memory, including on the graphics card.
onBeforeLock(() => { stopAnswer(); });
useVfs.subscribe((s, p) => {
  if (s.backend || !p.backend) return;
  answerRun++;
  attached.clear();
  useCortex.setState({ busy: false, text: '' });
  void engine?.resetChat().catch(() => {});
});
