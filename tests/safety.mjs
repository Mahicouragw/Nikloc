// Exercise fake call + emergency/duress in the real app.
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../www', import.meta.url).pathname;
const dom=new JSDOM(readFileSync(`${ROOT}/index.html`,'utf8'),{url:'https://localhost/',pretendToBeVisual:true,runScripts:'outside-only'});
const {window}=dom; window.localStorage.clear();
if(!window.crypto||!window.crypto.subtle) Object.defineProperty(window,'crypto',{value:globalThis.crypto,configurable:true});
const patch=(n,v)=>{try{window[n]=v}catch{Object.defineProperty(window,n,{value:v,configurable:true})}};
patch('btoa',(s)=>Buffer.from(s,'binary').toString('base64'));
patch('atob',(s)=>Buffer.from(s,'base64').toString('binary'));
window.HTMLCanvasElement.prototype.getContext=function(){return{setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},moveTo(){},lineTo(){},stroke(){},set fillStyle(v){},set strokeStyle(v){},set lineWidth(v){},set lineCap(v){}}};
window.confirm=()=>false; window.prompt=()=>null;
for(const k of ['window','document','localStorage','crypto','btoa','atob','navigator','CustomEvent','Event','HTMLElement','Node','requestAnimationFrame','getComputedStyle','HTMLCanvasElement'])
  {try{globalThis[k]=window[k]}catch{Object.defineProperty(globalThis,k,{value:window[k],configurable:true})}}
const errs=[]; const oe=console.error, ow=console.warn;
console.error=(...a)=>errs.push(a.join(' ')); console.warn=()=>{};

await import(pathToFileURL(`${ROOT}/js/app.js`).href);
await new Promise(r=>setTimeout(r,700));

const { FakeCallService } = await import(pathToFileURL(`${ROOT}/js/services/fakecall.js`).href);
const { DuressService } = await import(pathToFileURL(`${ROOT}/js/services/duress.js`).href);
const { EmergencyService } = await import(pathToFileURL(`${ROOT}/js/services/emergency.js`).href);
const { Storage } = await import(pathToFileURL(`${ROOT}/js/storage.js`).href);
const doc=window.document; const out=[];

// ---- Fake call ----
const started = await FakeCallService.start({ callerName: 'Priya', delaySeconds: 0, overLockscreen: false });
await new Promise(r=>setTimeout(r,200));
out.push(`fake call starts      : ${started.ok}`);
out.push(`call screen visible   : ${!doc.getElementById('fakecall').hidden}`);
out.push(`caller name rendered  : ${doc.getElementById('fakecall-name').textContent}`);

await FakeCallService.answer();
await new Promise(r=>setTimeout(r,1100));
out.push(`answered -> timer     : ${doc.getElementById('fakecall-timer').textContent}`);
out.push(`hangup controls shown : ${!doc.getElementById('fakecall-incontrols').hidden}`);

await FakeCallService.end('hungup');
out.push(`call screen hidden    : ${doc.getElementById('fakecall').hidden}`);

// ---- Emergency / duress ----
Storage.setTrustedContacts([{ id:'ct1', name:'Priya', phone:'+919876543210' }]);
Storage.setDuress({ enabled: true, alarmEnabled: true, shareLocation: false });

const triggered = await DuressService.trigger('button', { notifyContacts: true, sound: true });
await new Promise(r=>setTimeout(r,300));
out.push(`alarm active          : ${DuressService.isActive()}`);
out.push(`alarm banner visible  : ${!doc.getElementById('alarm-banner').hidden}`);
out.push(`alert attempted       : ${triggered.alert ? 'yes' : 'no'}`);
out.push(`lastAlert contacts    : ${JSON.stringify(EmergencyService.lastAlert()?.contacts)}`);
await new Promise(r=>setTimeout(r,700));
out.push(`banner text           : ${doc.getElementById('alarm-banner-text').textContent}`);
out.push(`alert delivered flag  : ${EmergencyService.lastAlert()?.delivered} / contacts ${EmergencyService.lastAlert()?.contacts}`);

// silencing without verification must fail
const bad = await DuressService.silence('nonsense');
out.push(`silence w/o auth blocked: ${!bad.ok} (${bad.error})`);
out.push(`still active          : ${DuressService.isActive()}`);

// wrong PIN must not silence
const wrongPin = await DuressService.silenceWithPin('000000');
out.push(`wrong PIN can't silence: ${!wrongPin.ok}`);

const forced = await DuressService.forceStop('test');
out.push(`forceStop works       : ${forced.ok && !DuressService.isActive()}`);
out.push(`banner hidden again   : ${doc.getElementById('alarm-banner').hidden}`);

// ---- Emergency contact validation ----
const badPhone = EmergencyService.addContact({ name:'X', phone:'abc' });
out.push(`bad phone rejected    : ${!badPhone.ok}`);
const dup = EmergencyService.addContact({ name:'Priya2', phone:'+919876543210' });
out.push(`duplicate rejected    : ${!dup.ok}`);
const okc = EmergencyService.addContact({ name:'Ammi', phone:'+919812345678' });
out.push(`valid contact added   : ${okc.ok}`);

console.warn=ow; console.error=oe;
console.log(out.join('\n'));
if(errs.length) console.log('\nerrors:\n'+[...new Set(errs)].join('\n'));
process.exit(0);
