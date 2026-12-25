import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Music, Video, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Repeat1, Volume1, Volume2, VolumeX, Upload, Disc3, Search, Star, Maximize, Folder, Trash2, PictureInPicture2, Gauge } from 'lucide-react';
import type { AppProps } from '../kernel/registry';
import { useVfs, vfs, type FsNode } from '../kernel/vfs';
import { wm } from '../kernel/windows';
import { useAppData } from '../kernel/appdata';
import { toast } from '../kernel/notify';
import { importHostFiles, pickHostFiles } from '../kernel/launcher';
import { HOME, isInside, stem, basename, dirname, extname } from '../lib/path';
import { kindOf } from '../lib/mime';
import { formatDuration } from '../lib/format';
import { trashWithUndo } from '../shell/fileops';
import { Button, IconButton, Input, SidebarItem, SectionLabel, Empty, Slider, cx, openMenu, openMenuAt } from '../ui';
import { SplitView, useWidth } from '../ui/split';

type Kind = 'audio' | 'video';
interface Prefs { vol: number; shuffle: boolean; repeat: 'off' | 'all' | 'one'; rate: number }
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

/** Every track gets its own colors, always the same ones. */
const hue = (s: string) => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const cover = (s: string) => `linear-gradient(135deg, hsl(${hue(s)} 70% 58%), hsl(${(hue(s) + 60) % 360} 65% 42%))`;

export default function Media({ win }: AppProps) {
  const nodes = useVfs((s) => s.nodes);
  const [prefs, setPrefs] = useAppData<Prefs>('media', { vol: 0.8, shuffle: false, repeat: 'all', rate: 1 });
  const set = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));
  const [tab, setTab] = useState<Kind | 'starred'>('audio');
  const [q, setQ] = useState('');
  const [current, setCurrent] = useState<string | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [muted, setMuted] = useState(false);
  const [ref, width] = useWidth<HTMLDivElement>();
  const mediaRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audio = useRef<{ ctx: AudioContext; analyser: AnalyserNode } | null>(null);
  const load = useRef(0);
  const played = useRef<string[]>([]);

  const all = useMemo(() => Object.values(nodes).filter((n) => n.kind === 'file' && isInside(n.path, HOME) && /^(audio|video)$/.test(kindOf(n.path))).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [nodes]);
  const library = useMemo(() => all.filter((n) => (tab === 'starred' ? n.starred : kindOf(n.path) === tab) && n.name.toLowerCase().includes(q.trim().toLowerCase())), [all, tab, q]);
  const isVideo = current ? kindOf(current) === 'video' : false;
  const queue = useMemo(() => (current && !library.some((n) => n.path === current) ? all.filter((n) => kindOf(n.path) === kindOf(current)) : library), [all, library, current]);

  const play = useCallback(async (path: string) => {
    const turn = ++load.current;
    let url: string;
    try { url = await vfs.objectUrl(path); } catch (e) { toast(`Could not open ${basename(path)}`, 'error', (e as Error).message); return; }
    // Another track was chosen while this one was being decrypted.
    if (turn !== load.current) { URL.revokeObjectURL(url); return; }
    setSrc(url); setCurrent(path); setTime(0); setDur(0);
    played.current = [...played.current.filter((p) => p !== path), path].slice(-500);
  }, []);
  useEffect(() => () => { load.current++; void audio.current?.ctx.close(); }, []);
  // The element has the new address by now. Browsers may refuse to start without a click; that's fine.
  useEffect(() => {
    if (!src) return;
    void mediaRef.current?.play().catch(() => {});
    return () => URL.revokeObjectURL(src);
  }, [src]);
  useEffect(() => { const m = mediaRef.current; if (m) { m.volume = prefs.vol; m.muted = muted; m.playbackRate = prefs.rate; } }, [prefs.vol, prefs.rate, muted, src]);

  useEffect(() => {
    const p = win.data?.path as string | undefined;
    if (p && vfs.exists(p)) { setTab(kindOf(p) === 'video' ? 'video' : 'audio'); setQ(''); void play(p); }
  }, [win.data?._n]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { wm.setTitle(win.id, current ? `${stem(current)} — Media` : 'Media'); }, [current, win.id]);
  // The file being played was moved to the Trash.
  useEffect(() => { if (current && !nodes[current]) { mediaRef.current?.pause(); setSrc(null); setCurrent(null); } }, [nodes, current]);

  const next = (d: number, auto = false) => {
    if (!queue.length) return;
    const i = queue.findIndex((n) => n.path === current);
    if (prefs.shuffle && queue.length > 1) {
      if (d < 0 && played.current.length > 1) { played.current.pop(); void play(played.current[played.current.length - 1]); return; }
      // Everything once before anything twice.
      let left = queue.filter((n) => !played.current.includes(n.path));
      if (!left.length) { if (auto && prefs.repeat === 'off') return; played.current = []; left = queue.filter((n) => n.path !== current); }
      void play(left[Math.floor(Math.random() * left.length)].path);
      return;
    }
    const j = i + d;
    if (auto && j >= queue.length && prefs.repeat === 'off') return;
    const to = queue[(j + queue.length) % queue.length].path;
    if (to === current) { const m = mediaRef.current; if (m) { m.currentTime = 0; void m.play().catch(() => {}); } } else void play(to);
  };
  const seek = (t: number) => { const m = mediaRef.current; if (!m || !Number.isFinite(m.duration)) return; m.currentTime = Math.max(0, Math.min(m.duration, t)); setTime(m.currentTime); };
  const toggle = () => {
    const m = mediaRef.current;
    if (!m) return;
    if (!current) { if (library[0]) void play(library[0].path); return; }
    if (m.paused) void m.play().catch(() => {}); else m.pause();
  };
  const back = () => ((mediaRef.current?.currentTime ?? 0) > 3 ? seek(0) : next(-1));
  const fullscreen = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void stageRef.current?.requestFullscreen?.().catch(() => toast('Full screen isn’t available here', 'warn')); };
  const pip = () => { const m = mediaRef.current as (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> }) | null; if (document.pictureInPictureElement) void document.exitPictureInPicture(); else void m?.requestPictureInPicture?.().catch(() => toast('Picture in picture isn’t available here', 'warn')); };

  // Headphone and keyboard media buttons always reach the latest state.
  const act = useRef({ next, back, toggle, seek });
  act.current = { next, back, toggle, seek };
  useEffect(() => {
    if (!('mediaSession' in navigator) || !current) return;
    const s = navigator.mediaSession;
    const on: [MediaSessionAction, MediaSessionActionHandler][] = [['play', () => act.current.toggle()], ['pause', () => act.current.toggle()], ['nexttrack', () => act.current.next(1)], ['previoustrack', () => act.current.back()], ['seekto', (d) => { if (d.seekTime !== undefined) act.current.seek(d.seekTime); }]];
    s.metadata = new MediaMetadata({ title: stem(current), artist: 'AetherOS' });
    for (const [k, f] of on) try { s.setActionHandler(k, f); } catch { /* not offered by this browser */ }
    return () => { s.metadata = null; for (const [k] of on) try { s.setActionHandler(k, null); } catch { /* same */ } };
  }, [current]);

  // Visualizer
  useEffect(() => {
    if (!playing || isVideo) return;
    if (!audio.current) {
      try {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        ctx.createMediaElementSource(mediaRef.current!).connect(analyser).connect(ctx.destination);
        audio.current = { ctx, analyser };
      } catch { return; }
    }
    const { ctx, analyser } = audio.current;
    void ctx.resume();
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6d7cff';
    const N = 48;
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvasRef.current;
      if (!c || !c.clientWidth) return;
      const w = Math.round(c.clientWidth * devicePixelRatio), h = Math.round(c.clientHeight * devicePixelRatio);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const g = c.getContext('2d')!;
      analyser.getByteFrequencyData(bins);
      g.clearRect(0, 0, w, h);
      const fill = g.createLinearGradient(0, h, 0, 0);
      fill.addColorStop(0, accent); fill.addColorStop(1, '#ec4899');
      g.fillStyle = fill;
      const bw = w / N;
      g.beginPath();
      for (let i = 0; i < N; i++) {
        // Low notes get more room, the way we hear them.
        const v = bins[Math.min(bins.length - 1, Math.floor(((i / N) ** 1.6) * bins.length * 0.8))] / 255;
        const bh = Math.max(bw * 0.3, v * h * 0.96);
        g.roundRect(i * bw + bw * 0.18, h - bh, bw * 0.64, bh, bw * 0.3);
      }
      g.fill();
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [playing, isVideo]);

  const importMedia = async () => {
    const files = await pickHostFiles({ accept: tab === 'video' ? 'video/*' : tab === 'audio' ? 'audio/*' : 'audio/*,video/*' });
    await take(files);
  };
  const take = async (files: ArrayLike<File>) => {
    const list = Array.from(files), v = list.filter((f) => f.type.startsWith('video/')), a = list.filter((f) => !f.type.startsWith('video/'));
    const out = [...(a.length ? await importHostFiles(a, `${HOME}/Music`) : []), ...(v.length ? await importHostFiles(v, `${HOME}/Videos`) : [])];
    const first = out.find((p) => /^(audio|video)$/.test(kindOf(p)));
    if (first) { setTab(kindOf(first) as Kind); if (!playing) void play(first); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input:not([type=range])') || e.ctrlKey || e.metaKey || e.altKey) return;
    const range = (e.target as HTMLElement).closest('input[type=range]');
    const k = e.key.toLowerCase();
    if (k === ' ' && !(e.target as HTMLElement).closest('button')) toggle();
    else if (k === 'k') toggle();
    else if (k === 'arrowright' && !range) seek(time + 5);
    else if (k === 'arrowleft' && !range) seek(time - 5);
    else if (k === 'arrowup' && !range) set({ vol: Math.min(1, prefs.vol + 0.05) });
    else if (k === 'arrowdown' && !range) set({ vol: Math.max(0, prefs.vol - 0.05) });
    else if (k === 'n') next(1);
    else if (k === 'p') back();
    else if (k === 'm') setMuted(!muted);
    else if (k === 'f' && isVideo) fullscreen();
    else return;
    e.preventDefault();
  };
  const trackMenu = (e: React.MouseEvent, n: FsNode) => openMenu(e, [
    { label: 'Play', icon: Play, onClick: () => void play(n.path) },
    { label: n.starred ? 'Remove from favorites' : 'Add to favorites', icon: Star, onClick: () => vfs.setStarred(n.path, !n.starred) },
    { label: 'Show in Files', icon: Folder, onClick: () => wm.open('files', { path: dirname(n.path), select: n.path }) },
    { separator: true },
    { label: 'Move to Trash', icon: Trash2, danger: true, onClick: () => void trashWithUndo([n.path]) },
  ]);

  const count = (k: Kind) => all.filter((n) => kindOf(n.path) === k).length;
  const slim = width > 0 && width < 640;
  const clock = 'text-[11.5px] text-muted tabular-nums shrink-0';
  const VolumeIcon = muted || prefs.vol === 0 ? VolumeX : prefs.vol < 0.5 ? Volume1 : Volume2;

  return (
    <div ref={ref} className="h-full flex flex-col outline-none" tabIndex={-1} onKeyDown={onKey}>
      <div className="flex-1 min-h-0">
        <SplitView width={250} narrow={680} closeOn={current} title={tab === 'video' ? 'Videos' : tab === 'audio' ? 'Music' : 'Favorites'} sidebarClass="flex flex-col" sidebar={<>
          <div className="px-2">
            <SectionLabel>Library</SectionLabel>
            <SidebarItem icon={Music} label="Music" active={tab === 'audio'} onClick={() => setTab('audio')} count={count('audio')} />
            <SidebarItem icon={Video} label="Videos" active={tab === 'video'} onClick={() => setTab('video')} count={count('video')} />
            <SidebarItem icon={Star} label="Favorites" active={tab === 'starred'} onClick={() => setTab('starred')} count={all.filter((n) => n.starred).length} color="#f59e0b" />
            <div className="flex gap-1 py-2"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search library" className="h-7" /><IconButton icon={Upload} size={14} className="w-7 h-7 shrink-0" label="Import" onClick={importMedia} /></div>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2">
            {library.length === 0 && <div className="text-[12px] text-faint px-2.5 py-3">{q ? 'No matches' : tab === 'audio' ? 'No music yet' : tab === 'video' ? 'No videos yet' : 'No favorites yet'}</div>}
            {library.map((n) => (
              <button key={n.path} onClick={() => (n.path === current ? toggle() : void play(n.path))} onContextMenu={(e) => trackMenu(e, n)} aria-current={current === n.path} className={cx('w-full flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-left text-[12.5px] group', current === n.path ? 'bg-accent/15 text-fg font-medium' : 'hover:bg-hover')}>
                <span className="w-7 h-7 rounded-md shrink-0 flex items-center justify-center text-white" style={{ background: cover(n.name) }}>
                  {current === n.path && playing ? <Pause size={12} className="fill-current" /> : <Play size={12} className="fill-current ml-px" />}
                </span>
                <span className="truncate flex-1">{stem(n.name)}</span>
                {n.starred && <Star size={11} className="text-amber-400 fill-amber-400 shrink-0" />}
              </button>
            ))}
          </div>
        </>}>
          <div ref={stageRef} className="h-full flex flex-col items-center justify-center relative bg-gradient-to-b from-accent/10 to-transparent overflow-hidden"
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); e.stopPropagation(); void take(e.dataTransfer.files); } }}>
            <video ref={mediaRef} src={src ?? undefined} playsInline className={cx(isVideo ? 'w-full h-full object-contain bg-black' : 'hidden')}
              onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} onDurationChange={(e) => setDur(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
              onEnded={() => { if (prefs.repeat === 'one') { seek(0); void mediaRef.current?.play().catch(() => {}); } else next(1, true); }}
              onError={() => { if (src && current) { setPlaying(false); toast(`Can’t play ${basename(current)}`, 'error', `This browser doesn’t support ${extname(current).toUpperCase() || 'this'} files, or the file is damaged.`); } }}
              onClick={toggle} onDoubleClick={fullscreen} />
            {!isVideo && (current ? (
              <div className="flex flex-col items-center justify-center gap-[clamp(10px,3cqh,26px)] w-full max-w-md px-6 h-full min-h-0">
                <div className={cx('w-[min(224px,60%)] aspect-square max-h-[50%] rounded-3xl shadow-2xl flex items-center justify-center transition-transform duration-500 ease-out min-h-0', playing ? 'scale-100' : 'scale-[0.93]')} style={{ background: cover(basename(current)) }}>
                  <Disc3 className={cx('text-white/90 w-1/2 h-1/2', playing && 'animate-spin')} style={{ animationDuration: '6s' }} />
                </div>
                <div className="text-center max-w-full"><div className="text-[18px] font-semibold truncate">{stem(current)}</div><div className="text-[13px] text-muted truncate">{basename(dirname(current))}</div></div>
                <canvas ref={canvasRef} aria-hidden className="w-full h-14 shrink-0" />
              </div>
            ) : <Empty icon={Music} title="Nothing playing" body="Pick something from the library, or drop audio and video files here. They’re encrypted as they come in." action={<Button icon={Upload} onClick={importMedia}>Import media</Button>} />)}
          </div>
        </SplitView>
      </div>
      <div className={cx('shrink-0 border-t border-line', slim ? 'px-4 pt-2 pb-2.5' : 'h-[72px] flex items-center gap-4 px-5')}>
        <div className={cx('flex items-center gap-2.5', slim ? 'mb-1.5' : 'order-2 flex-1 min-w-0')}>
          <span className={cx(clock, 'w-11 text-right')}>{formatDuration(time * 1000)}</span>
          <Slider label="Position" value={Math.min(time, dur || 0)} min={0} max={dur || 1} step={0.1} onChange={seek} className="flex-1" />
          <span className={cx(clock, 'w-11')}>{formatDuration(dur * 1000)}</span>
        </div>
        <div className={cx('flex items-center gap-1', slim ? 'justify-center' : 'order-1')}>
          <IconButton icon={Shuffle} active={prefs.shuffle} label="Shuffle" onClick={() => { played.current = current ? [current] : []; set({ shuffle: !prefs.shuffle }); }} />
          <IconButton icon={SkipBack} label="Previous" disabled={!queue.length} onClick={back} />
          <button onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} disabled={!current && !library.length} className="w-11 h-11 shrink-0 mx-1 rounded-full bg-accent text-accent-fg flex items-center justify-center shadow-lg shadow-accent/30 active:scale-95 transition-transform disabled:opacity-45">{playing ? <Pause size={20} /> : <Play size={20} className="ml-0.5" />}</button>
          <IconButton icon={SkipForward} label="Next" disabled={!queue.length} onClick={() => next(1)} />
          <IconButton icon={prefs.repeat === 'one' ? Repeat1 : Repeat} active={prefs.repeat !== 'off'} label={`Repeat: ${prefs.repeat}`} onClick={() => set({ repeat: prefs.repeat === 'off' ? 'all' : prefs.repeat === 'all' ? 'one' : 'off' })} />
          {slim && <IconButton icon={VolumeIcon} label={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)} />}
        </div>
        <div className={cx('flex items-center gap-0.5', slim ? 'justify-center' : 'order-3', slim && !isVideo && 'hidden')}>
          <IconButton icon={Gauge} active={prefs.rate !== 1} label={`Speed: ${prefs.rate}×`} onClick={(e) => openMenuAt(e.currentTarget, SPEEDS.map((r) => ({ label: `${r}×`, checked: r === prefs.rate, onClick: () => set({ rate: r }) })), 'right')} />
          {isVideo && <><IconButton icon={PictureInPicture2} label="Picture in picture" onClick={pip} /><IconButton icon={Maximize} label="Full screen" onClick={fullscreen} /></>}
          {!slim && <><IconButton icon={VolumeIcon} label={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)} /><div className="w-24"><Slider label="Volume" value={muted ? 0 : prefs.vol} min={0} max={1} step={0.01} onChange={(v) => { set({ vol: v }); setMuted(false); }} /></div></>}
        </div>
      </div>
    </div>
  );
}
