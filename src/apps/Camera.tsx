import { useEffect, useRef, useState } from 'react';
import { Camera as CamIcon, Video, FlipHorizontal, Timer, CameraOff, ShieldCheck, Circle, Square, Images, RefreshCw } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { requestPermission, trackStream } from '../kernel/privacy';
import { onBeforeLock } from '../kernel/session';
import { vfs } from '../kernel/vfs';
import { wm, useWindows } from '../kernel/windows';
import { notify, toast } from '../kernel/notify';
import { HOME } from '../lib/path';
import { useDisplay } from '../lib/display';
import { sound } from '../lib/sound';
import { Button, Segmented, IconButton, cx, useObjectUrl } from '../ui';

const FILTERS: [string, string][] = [['None', 'none'], ['Vivid', 'saturate(1.5) contrast(1.1)'], ['Mono', 'grayscale(1) contrast(1.15)'], ['Warm', 'sepia(.35) saturate(1.3)'], ['Cool', 'hue-rotate(170deg) saturate(.9)'], ['Noir', 'grayscale(1) contrast(1.6) brightness(.9)'], ['Dream', 'saturate(1.3) blur(.6px) brightness(1.08)']];

const HELP: Record<string, [string, string]> = {
  denied: ['Camera access is blocked', 'Allow it in Shield → Permissions. If that’s already on, check the camera icon in your browser’s address bar.'],
  busy: ['The camera is in use', 'Another app or tab is using it. Close that one, then try again.'],
  lost: ['The camera was disconnected', 'Plug it back in, then try again.'],
  error: ['No camera found', 'Connect one, then try again.'],
};
const stamp = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`; };

export default function Camera({ win }: AppProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const [state, setState] = useState<'idle' | 'asking' | 'live' | 'denied' | 'busy' | 'lost' | 'error'>('idle');
  const [mode, setMode] = useState<'photo' | 'video'>('photo');
  const [filter, setFilter] = useState(0);
  const [mirror, setMirror] = useState(true);
  const [timer, setTimer] = useState(0);
  const [count, setCount] = useState(0);
  const [recording, setRecording] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState<string | null>(null);
  const touch = useDisplay((s) => s.touch);
  /** Phones have a front and a back; which lens is behind that is up to the phone. */
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  /** Goes up with every start and stop, so a camera that answers late is switched off again. */
  const turn = useRef(0);
  const counting = useRef(false);
  const saving = useRef<Promise<void> | null>(null);
  const paused = useRef(false);
  const [, tick] = useState(0);
  const lastUrl = useObjectUrl(last && /\.(png|jpe?g)$/.test(last) ? () => vfs.objectUrl(last) : null, [last]);
  const active = useWindows((s) => s.activeId === win.id);

  const start = async (o: { device?: string | null; facing?: 'user' | 'environment'; mode?: 'photo' | 'video' } = {}) => {
    const mine = ++turn.current, want = { device, facing, mode, ...o };
    const late = () => mine !== turn.current;
    setState('asking');
    if (!(await requestPermission('camera', 'camera', 'Camera needs your webcam to take photos and videos. Captures are saved encrypted to your Pictures and Videos.'))) { if (!late()) setState('denied'); return; }
    const mic = want.mode === 'video' && await requestPermission('camera', 'microphone', 'Videos are recorded with sound. Without the microphone they are silent.');
    if (late()) return;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      stopRef.current?.(); stopRef.current = null;
      const video: MediaTrackConstraints = { width: { ideal: 1920 }, height: { ideal: 1080 }, ...(want.device ? { deviceId: { ideal: want.device } } : { facingMode: want.facing }) };
      // A missing or busy microphone shouldn't stop the picture.
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: mic }).catch((e) => { if (!mic) throw e; return navigator.mediaDevices.getUserMedia({ video }); });
      if (late()) { stream.getTracks().forEach((t) => t.stop()); return; }
      stopRef.current = trackStream('camera', stream);
      const track = stream.getVideoTracks()[0], got = track.getSettings();
      track.addEventListener('ended', () => { if (!late()) { stop(); setState('lost'); } });
      setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'));
      setDevice(got.deviceId ?? null);
      setMirror(got.facingMode !== 'environment');
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}); }
      setState('live');
    } catch (e) {
      if (!late()) setState((e as Error).name === 'NotAllowedError' ? 'denied' : (e as Error).name === 'NotReadableError' ? 'busy' : 'error');
    }
  };
  const stop = () => {
    turn.current++; counting.current = false;
    if (recRef.current?.state === 'recording') recRef.current.stop();
    stopRef.current?.(); stopRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setState('idle'); setCount(0);
  };
  const stopLatest = useRef(stop); stopLatest.current = stop;
  const switchCamera = () => {
    if (touch) { const f = facing === 'user' ? 'environment' : 'user'; setFacing(f); void start({ device: null, facing: f }); return; }
    const i = devices.findIndex((d) => d.deviceId === device); void start({ device: devices[(i + 1) % devices.length]?.deviceId ?? null });
  };

  useEffect(() => {
    // Closing or locking ends the recording and keeps it.
    const off = onBeforeLock(async () => { stopLatest.current(); await new Promise((r) => setTimeout(r)); await saving.current; });
    return () => { off(); stopLatest.current(); };
  }, []);
  // Out of sight, the camera is off. A recording is never cut short by that.
  useEffect(() => {
    if (win.state === 'minimized') { if (state === 'live' && !recording) { paused.current = true; stop(); } } else if (paused.current) { paused.current = false; void start(); }
  }, [win.state, state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!recording) return; const id = setInterval(() => tick((x) => x + 1), 500); return () => clearInterval(id); }, [recording]);

  const snap = async () => {
    const v = videoRef.current;
    if (!v?.videoWidth) return; // no picture yet
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    const g = c.getContext('2d')!;
    g.filter = FILTERS[filter][1];
    if (mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
    g.drawImage(v, 0, 0);
    setFlash(true);
    setTimeout(() => setFlash(false), 180);
    sound('click', 0.12);
    try {
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
      if (!blob) throw new Error('The picture could not be made.');
      const p = vfs.uniquePath(`${HOME}/Pictures/Camera`, `Photo ${stamp()}.jpg`);
      await vfs.writeBytes(p, new Uint8Array(await blob.arrayBuffer()), 'image/jpeg');
      setLast(p);
    } catch (e) { toast('Could not save the photo', 'error', (e as Error).message); }
  };

  const shutter = async () => {
    if (mode === 'video') {
      if (recRef.current?.state === 'recording') { recRef.current.stop(); return; }
      const stream = videoRef.current?.srcObject as MediaStream | null;
      if (!stream) return;
      const mime = typeof MediaRecorder === 'undefined' ? undefined : ['video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
      if (!mime) { toast('This browser can’t record video', 'error'); return; }
      const rec = new MediaRecorder(stream, { mimeType: mime }), type = mime.split(';')[0], ext = type.split('/')[1];
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      let ended = () => {};
      saving.current = new Promise((r) => { ended = r; });
      rec.onstop = async () => {
        setRecording(null);
        try {
          const p = vfs.uniquePath(`${HOME}/Videos`, `Video ${stamp()}.${ext}`);
          await vfs.writeBytes(p, new Uint8Array(await new Blob(chunks, { type }).arrayBuffer()), type);
          setLast(p);
          notify({ appId: 'camera', title: 'Video saved', body: 'Encrypted and stored in Videos.', tone: 'success', actions: [{ label: 'Play', run: () => wm.open('media', { path: p }) }] });
        } catch (e) { notify({ appId: 'camera', title: 'The video could not be saved', body: (e as Error).message, tone: 'error' }); } finally { ended(); }
      };
      rec.start(1000);
      recRef.current = rec;
      setRecording(Date.now());
      return;
    }
    if (counting.current) { counting.current = false; setCount(0); return; } // a second press calls it off
    if (timer) {
      const mine = turn.current;
      counting.current = true;
      for (let i = timer; i > 0; i--) { setCount(i); sound('click', 0.05); await new Promise((r) => setTimeout(r, 1000)); if (!counting.current || mine !== turn.current) return; }
      counting.current = false; setCount(0);
    }
    await snap();
  };

  useEffect(() => {
    if (!active || state !== 'live') return;
    const k = (e: KeyboardEvent) => { if (e.code === 'Space' && !e.altKey && !e.repeat && !['INPUT', 'BUTTON'].includes((e.target as HTMLElement).tagName)) { e.preventDefault(); void shutter(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  return (
    <div className="h-full flex flex-col bg-black text-white">
      <div className="flex-1 relative overflow-hidden flex items-center justify-center min-h-0">
        <video ref={videoRef} muted playsInline className={cx('w-full h-full object-cover', state !== 'live' && 'hidden')} style={{ filter: FILTERS[filter][1], transform: mirror ? 'scaleX(-1)' : undefined }} />
        {state !== 'live' && (
          <div className="text-center px-8 max-w-sm">
            <div className="w-16 h-16 rounded-2xl bg-white/10 flex items-center justify-center mx-auto mb-4">{state === 'denied' ? <CameraOff size={28} /> : <CamIcon size={28} />}</div>
            <div className="text-[16px] font-semibold">{HELP[state]?.[0] ?? 'Camera is off'}</div>
            <div className="text-[12.5px] text-white/60 mt-1.5">{HELP[state]?.[1] ?? 'It only turns on when you ask, and the menu bar shows a green light while it\'s in use.'}</div>
            <Button variant="primary" size="lg" className="mt-5" icon={state === 'idle' ? CamIcon : RefreshCw} loading={state === 'asking'} onClick={() => start()}>{state === 'idle' ? 'Turn on camera' : 'Try again'}</Button>
            <div className="text-[11px] text-white/40 mt-4 flex items-center justify-center gap-1.5"><ShieldCheck size={12} /> Photos never leave this device</div>
          </div>
        )}
        {flash && <div className="absolute inset-0 bg-white animate-fade-in" />}
        {count > 0 && <div className="absolute inset-0 flex items-center justify-center text-[120px] font-bold drop-shadow-2xl">{count}</div>}
        {recording && <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-red-600 text-[12.5px] font-semibold flex items-center gap-2"><span className="w-2 h-2 rounded-full bg-white animate-pulse" />REC {Math.floor((Date.now() - recording) / 60000)}:{String(Math.floor(((Date.now() - recording) % 60000) / 1000)).padStart(2, '0')}</div>}
        {state === 'live' && (
          <div className="absolute top-3 right-3 flex gap-1.5">
            {devices.length > 1 && !recording && <IconButton icon={RefreshCw} label="Switch camera" className="!bg-black/40 !text-white" onClick={switchCamera} />}
            <IconButton icon={FlipHorizontal} label="Mirror" active={mirror} className="!bg-black/40 !text-white" onClick={() => setMirror(!mirror)} />
            <IconButton icon={CameraOff} label="Turn off" className="!bg-black/40 !text-white" onClick={stop} />
          </div>
        )}
      </div>
      {state === 'live' && (
        <div className="shrink-0 bg-black/90 px-4 pt-3 pb-4">
          <div className="flex gap-1.5 mb-3 overflow-x-auto [&>:first-child]:ml-auto [&>:last-child]:mr-auto">
            {FILTERS.map(([n], i) => <button key={n} onClick={() => setFilter(i)} className={cx('px-3 h-7 rounded-full text-[12px] font-medium shrink-0', filter === i ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20')}>{n}</button>)}
          </div>
          <div className="flex items-center justify-between">
            <button aria-label="Open the last capture" disabled={!last} onClick={() => last && (/\.(webm|mp4)$/.test(last) ? wm.open('media', { path: last }) : wm.open('photos', { path: last }))} className="w-12 h-12 rounded-xl overflow-hidden bg-white/10 flex items-center justify-center border border-white/20">
              {lastUrl ? <img src={lastUrl} className="w-full h-full object-cover" alt="" /> : <Images size={18} className="text-white/60" />}
            </button>
            <button onClick={() => void shutter()} aria-label={mode === 'photo' ? (count ? 'Cancel the countdown' : 'Take photo') : recording ? 'Stop recording' : 'Record'} className="w-[68px] h-[68px] rounded-full border-4 border-white flex items-center justify-center active:scale-95 transition-transform">
              {mode === 'photo' ? <Circle size={52} className="fill-white text-white" /> : recording ? <Square size={26} className="fill-red-500 text-red-500" /> : <Circle size={52} className="fill-red-500 text-red-500" />}
            </button>
            <div className="flex flex-col items-end gap-2">
              <Segmented size="sm" value={mode} onChange={(m) => { if (!recording && m !== mode) { setMode(m); void start({ mode: m, device }); } }} options={[{ value: 'photo', label: '', icon: CamIcon }, { value: 'video', label: '', icon: Video }]} />
              {mode === 'photo' && <button onClick={() => setTimer(timer === 0 ? 3 : timer === 3 ? 10 : 0)} className={cx('text-[11.5px] flex items-center gap-1', timer ? 'text-amber-400' : 'text-white/60')}><Timer size={12} /> {timer ? `${timer}s` : 'Off'}</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
