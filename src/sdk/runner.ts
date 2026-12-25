/**
 * Runs a script for Code. It executes in a worker inside a sandboxed frame: no page, no files and
 * no network, and an endless loop can be stopped without freezing the desktop.
 */

import { SANDBOX_CSP } from './runtime';

/** Shared by the worker and previews: turns console calls into messages. */
export const CONSOLE_HOOK = `
const __fmt=(v,d=0,seen=new Set())=>{
  if(typeof v==='string')return d?JSON.stringify(v):v;
  if(v===null||v===undefined||typeof v==='number'||typeof v==='boolean')return Object.is(v,-0)?'-0':String(v);
  if(typeof v==='bigint')return v+'n';
  if(typeof v==='symbol')return v.toString();
  if(typeof v==='function')return '[Function'+(v.name?': '+v.name:'')+']';
  if(v instanceof Error)return v.stack&&v.stack.includes(v.message)?v.stack:v.name+': '+v.message;
  if(v instanceof Date)return isNaN(v)?'Invalid Date':v.toISOString();
  if(v instanceof RegExp)return String(v);
  if(v instanceof Promise)return 'Promise {}';
  if(seen.has(v))return '[Circular]';
  if(d>4)return Array.isArray(v)?'[Array]':'[Object]';
  seen=new Set(seen).add(v);
  const f=(x)=>__fmt(x,d+1,seen),pad='  '.repeat(d+1),end='  '.repeat(d);
  const wrap=(a,items,b)=>{if(!items.length)return a+b;const one=a+' '+items.join(', ')+' '+b;return one.length<72&&!one.includes('\\n')?one:a+'\\n'+items.map(i=>pad+i).join(',\\n')+'\\n'+end+b;};
  const cap=(l,n)=>n>100?[...l,'… '+(n-100)+' more']:l;
  try{
    if(Array.isArray(v)||ArrayBuffer.isView(v)&&v.length!==undefined){const l=Array.from(v.slice?v.slice(0,100):v,f);return (Array.isArray(v)?'':v.constructor.name+'('+v.length+') ')+wrap('[',cap(l,v.length),']');}
    if(v instanceof Map)return 'Map('+v.size+') '+wrap('{',cap([...v].slice(0,100).map(([k,x])=>f(k)+' => '+f(x)),v.size),'}');
    if(v instanceof Set)return 'Set('+v.size+') '+wrap('{',cap([...v].slice(0,100).map(f),v.size),'}');
    const keys=Object.keys(v),n=v.constructor&&v.constructor.name;
    return (n&&n!=='Object'?n+' ':'')+wrap('{',cap(keys.slice(0,100).map(k=>(/^[A-Za-z_$][\\w$]*$/.test(k)?k:JSON.stringify(k))+': '+f(v[k])),keys.length),'}');
  }catch(e){return String(v);}
};
const __times=new Map(),__counts=new Map();
const __hook=(send)=>{
  const say=(l,a)=>send(l,a.map(x=>__fmt(x)).join(' '));
  for(const l of ['log','info','warn','error','debug'])console[l]=(...a)=>say(l,a);
  console.dir=(v)=>say('log',[v]);
  console.assert=(c,...a)=>{if(!c)say('error',['Assertion failed:',...a]);};
  console.trace=(...a)=>say('log',[...a,new Error().stack]);
  console.time=(n='default')=>{__times.set(n,performance.now());};
  console.timeEnd=(n='default')=>{if(__times.has(n))say('log',[n+': '+(performance.now()-__times.get(n)).toFixed(2)+' ms']);__times.delete(n);};
  console.count=(n='default')=>{__counts.set(n,(__counts.get(n)||0)+1);say('log',[n+': '+__counts.get(n)]);};
  console.group=(...a)=>say('log',a);console.groupEnd=()=>{};
  console.table=(rows)=>{
    if(!rows||typeof rows!=='object')return say('log',[rows]);
    const list=Object.entries(rows).slice(0,100),cols=[...new Set(list.flatMap(([,r])=>r&&typeof r==='object'?Object.keys(r):['value']))];
    const t=[['',...cols],...list.map(([i,r])=>[i,...cols.map(c=>r&&typeof r==='object'?(c in r?__fmt(r[c]):''):c==='value'?__fmt(r):'')])];
    const w=t[0].map((_,i)=>Math.min(40,Math.max(...t.map(r=>r[i].length))));
    send('log',t.map(r=>r.map((c,i)=>c.slice(0,40).padEnd(w[i])).join('  ')).join('\\n'));
  };
};
`;

export function runnerDocument(code: string): string {
  const head = `${CONSOLE_HOOK}
__hook((level,text)=>postMessage({level,text}));
addEventListener('unhandledrejection',e=>console.error('Unhandled rejection:',e.reason));
(async()=>{const __t=performance.now();try{
`.replace(/^\n/, '');
  const worker = `${head}${code}
;postMessage({level:'done',text:'Finished in '+(performance.now()-__t).toFixed(1)+' ms'})}catch(e){console.error(e);postMessage({level:'done',text:'Stopped by an error'})}})();`;
  const before = head.split('\n').length - 1;
  const text = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<!doctype html><meta charset="utf-8">${SANDBOX_CSP}<script>
const send=(level,text)=>parent.postMessage({__run:true,level,text},'*');
const w=new Worker(URL.createObjectURL(new Blob([${text(worker)}],{type:'text/javascript'})));
let n=0,t=0,cut=false;
// Stack traces name lines of the script, not of the wrapper around it.
const tidy=(s)=>s.replace(/blob:[^\\s)]*?:(\\d+):\\d+/g,(_,l)=>l-${before}>0&&l-${before}<=${code.split('\n').length}?'line '+(l-${before}):'').replace(/\\n\\s*at (?:[^\\n]*\\(\\))?(?=\\n|$)/g,'');
w.onmessage=(e)=>{
  // A runaway loop of console.log must not flood the desktop either.
  const now=performance.now();if(now-t>1000){t=now;n=0;cut=false;}
  if(e.data.level!=='done'&&++n>1000){if(!cut){cut=true;send('warn','Too much output: some lines were left out');}return;}
  send(e.data.level,tidy(String(e.data.text)).slice(0,20000));
};
w.onerror=(e)=>{e.preventDefault();const l=e.lineno-${before};send('error',e.message+(l>0?' (line '+l+')':''));send('done','Stopped by an error');};
</script>`;
}
