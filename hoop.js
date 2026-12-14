"use strict";
/* ============================================================
   Hoop!.ver2 — 앱 로직 (방학 플래너 안에 들어간 버전)
   ============================================================ */

/* ---------- 유틸 ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pad = n => String(n).padStart(2,"0");
const ymd = d => d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
const parse = s => { const [y,m,d] = s.split("-").map(Number); return new Date(y,m-1,d); };
const addDays = (d,n) => { const x = new Date(d); x.setDate(x.getDate()+n); return x; };
const mondayOf = d => { const x = new Date(d.getFullYear(),d.getMonth(),d.getDate()); return addDays(x, -((x.getDay()+6)%7)); };
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
const uid = p => p + Math.random().toString(36).slice(2,8) + Date.now().toString(36).slice(-3);
const DOW = ["일","월","화","수","목","금","토"];
const TODAY = new Date(); const TODAY_S = ymd(TODAY);
const md = d => `${d.getMonth()+1}/${d.getDate()}`;
const clone = o => JSON.parse(JSON.stringify(o));

/* ---------- 상태 ---------- */
const KEY = "vplan.hoop.v1", OLDKEY = "hoop2.v1";   // OLDKEY는 따로 쓰는 hoop2 앱의 칸: 처음 한 번 읽기만 하고 절대 쓰지 않음
function defaultState(){
  return {
    v:2, level:"b", days:0, onboarded:false,
    plan:null, drills:{}, logs:{}, tests:[], analyses:[],
    rewards:[
      {id:"r1", name:"좋아하는 음료 한 잔", cost:300},
      {id:"r2", name:"새 농구 양말", cost:1200},
      {id:"r3", name:"새 농구화 적립금", cost:6000}
    ],
    redeemed:[], seen:{rank:0, badges:[]},
    settings:{model:"claude-sonnet-5-5"}
  };
}
let S = defaultState();
try { const c = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem(OLDKEY) || "null"); if(c) S = Object.assign(defaultState(), c); } catch(e) {}
S.settings = Object.assign(defaultState().settings, S.settings || {});
S.seen = Object.assign({rank:0,badges:[]}, S.seen || {});
delete S.settings.apiKey;   // API 키는 S에 넣지 않음 → 백업 파일이나 계정에 섞이지 않게

/* 계정 저장 (Claude db): data/users/<내 id>/lists/hoop 아래 main · analyses · logs-YYYY-MM 문서 */
let DB = null, UID = null, saveT;
const lastWritten = {};
const HOOP_COL = id => "data/users/" + id + "/lists/hoop";
function setSync(state){
  const el = $("sync"); if(!el) return;
  const map = {local:["이 기기에만 저장",""], loading:["불러오는 중…",""], slow:["계정 연결이 느려요","warn"], synced:["계정에 저장됨","on"], error:["저장 실패 · 기기에 보관 중","warn"]};
  let [t,c] = map[state] || map.local;
  if(state==="local" && window.vsync?.on()){ t = window.vsync.label(); c = t==="계정에 저장됨" ? "on" : ""; } el.className = "sync " + c; el.innerHTML = "<i></i>" + t;
}
function partsOf(){
  const {logs, analyses, ...main} = S;
  const out = {main:{data:main}, analyses:{items:analyses}};
  for(const [d,l] of Object.entries(logs)){ const m = "logs-"+d.slice(0,7); (out[m] = out[m] || {logs:{}}).logs[d] = l; }
  return out;
}
let flushing = false, again = false;
async function flush(){
  saveLocalNow();
  if(!DB) return;
  if(flushing){ again = true; return; }
  flushing = true;
  try{
    const parts = partsOf();
    for(const k of Object.keys(lastWritten)) if(k.startsWith("logs-") && !parts[k]) parts[k] = {logs:{}};
    for(const [k,v] of Object.entries(parts)){
      const js = JSON.stringify(v); if(lastWritten[k] === js) continue;
      if(js.length > 250000){ toast("기록이 너무 커요. 설정에서 백업 후 오래된 분석 기록을 지워 주세요."); continue; }
      await DB.doc(`${HOOP_COL(UID)}/${k}`).set(v); lastWritten[k] = js;
    }
    setSync("synced");
  }catch(e){ setSync("error"); if(e && e.code==="quota_exceeded") toast("저장 공간이 가득 찼어요. 오래된 기록을 지워 주세요."); }
  flushing = false;
  if(again){ again = false; flush(); }
}
function saveLocalNow(){ try { localStorage.setItem(KEY, JSON.stringify(S)); } catch(e) {} window.vsync?.touch(); }
/* 이 기기에는 바로 저장하고, 계정(db)에는 0.7초 모아서 저장 */
function save(){ saveLocalNow(); clearTimeout(saveT); saveT = setTimeout(()=>{ saveT = null; flush(); }, 700); }
function saveNow(){ clearTimeout(saveT); saveT = null; flush(); }
/* 페이지를 닫거나 다른 앱으로 넘어갈 때, 아직 못 보낸 저장을 바로 보내기 */
window.addEventListener("pagehide", ()=>{ if(saveT) saveNow(); });
document.addEventListener("visibilitychange", ()=>{ if(document.hidden && saveT) saveNow(); });
async function connectAccount(){
  if(!window.claude || !window.claude.use){ setSync("local"); return; }
  setSync("loading");
  let db, user;
  try { [db, user] = await Promise.all([claude.use("db"), claude.use("user")]); } catch(e) {}
  if(!db || !user){ setSync("local"); return; }
  const id = await user.id().catch(()=>null);
  if(!id){ setSync("local"); return; }
  const slow = setTimeout(()=>setSync("slow"), 10000);
  try{
    const snap = await db.collection(HOOP_COL(id)).get();
    clearTimeout(slow);
    DB = db; UID = id;
    if(snap.empty){ if(Object.keys(S.logs).length || S.tests.length || S.onboarded) flush(); setSync("synced"); return; }   // 처음: 이 기기에 기록이 있을 때만 계정으로 올리기
    let main = null, analyses = [], logs = {};
    snap.docs.forEach(d=>{
      const v = d.data() || {};
      lastWritten[d.id] = JSON.stringify(v);
      if(d.id==="main") main = v.data || null;
      else if(d.id==="analyses") analyses = v.items || [];
      else if(d.id.startsWith("logs-")) Object.assign(logs, v.logs || {});
    });
    if(main){
      S = Object.assign(defaultState(), clone(main), {logs:clone(logs), analyses:clone(analyses)});
      S.settings = Object.assign(defaultState().settings, S.settings || {});
      S.seen = Object.assign({rank:0,badges:[]}, S.seen || {});
      fixPlan();
      try { localStorage.setItem(KEY, JSON.stringify(S)); } catch(e) {}
      renderAll();
    }
    setSync("synced");
  }catch(e){ clearTimeout(slow); setSync("error"); }
}
S.migratedV1 = true;

/* ---------- 훈련 / 플랜 ---------- */
function drill(id){
  const base = DRILLS[id], ov = S.drills[id];
  if(!base && !ov) return null;
  if(ov && ov.deleted) return null;
  return Object.assign({id, lv:"bia", log:"none", how:[], cues:"", mistakes:"", min:10, cat:"shoot"}, base||{}, ov||{});
}
function allDrills(){
  const ids = new Set([...Object.keys(DRILLS), ...Object.keys(S.drills)]);
  return [...ids].map(drill).filter(Boolean);
}
/* 플랜: {v:4, level, days, sessions:[훈련하는 요일마다 하나], saved:{요일: 쉬는 날로 바꾸며 넣어 둔 세션}}. 처음에는 비어 있어요 */
const emptyPlan = level => ({v:4, level:level||"b", days:0, sessions:[], saved:{}});
/* 예전 버전이 채워 준 세션(종류가 S·H·C·R·I·W)은 고쳤어도 비우고, 직접 만든 세션(X)만 남겨요. 비우기 전 플랜은 S.planOld에 보관해요 */
function fixPlan(){
  const p = S.plan;
  if(!p || !Array.isArray(p.sessions)){ S.plan = emptyPlan(S.level); return; }
  p.saved = p.saved || {}; if(p.v===4) return;
  const mine = s => s && !SESSION_TYPES[s.type];
  if(p.sessions.some(s=>!mine(s))) S.planOld = clone(p);
  p.sessions = p.sessions.filter(mine); for(const k of Object.keys(p.saved)) if(!mine(p.saved[k])) delete p.saved[k];
  p.v = 4; p.days = p.sessions.length;
}
fixPlan();
function sessionFor(date){
  const dow = parse(date).getDay();
  return S.plan.sessions.find(s=>s.dow===dow) || null;
}
const liveItems = s => s ? s.items.filter(i=>i.on && drill(i.d)) : [];
/* 이름을 안 정했으면 시간이 많은 종류로 이름을 만들어요 (예: 슈팅 · 핸들링) */
function sessTitle(s){
  if(s.title) return s.title;
  const n = {}; for(const i of liveItems(s)){ const c = drill(i.d).cat; if(c!=="warm" && c!=="recover") n[c] = (n[c]||0)+i.min; }
  return Object.keys(n).sort((a,b)=>n[b]-n[a]).slice(0,2).map(c=>CATS[c]?.name).filter(Boolean).join(" · ") || (s.items.length ? "가벼운 훈련" : "훈련");
}
/* 화면에 보여 줄 그날의 세션: 지난 날이나 플랜에서 지운 날은 기록할 때의 구성(snap)으로 */
function viewSess(date){
  const L = S.logs[date], s = sessionFor(date);
  if(L && L.snap && L.snap.length && (date<TODAY_S || !liveItems(s).length)) return {id:null, title:L.title, why:"", items:L.snap.map(i=>({...i, on:true}))};
  return s;
}
/* 훈련하는 날 켜고 끄기. 꺼도 넣어 둔 훈련은 보관했다가 다시 켜면 돌아와요 */
function setTrain(dow, on){
  const P = S.plan, k = P.sessions.findIndex(s=>s.dow===dow);
  if(on && k<0){ P.sessions.push(P.saved[dow] || {id:uid("s"), type:"X", title:"", why:"", dow, from:TODAY_S, items:[]}); delete P.saved[dow]; }
  if(!on && k>=0){ const s = P.sessions.splice(k,1)[0]; if(s.items.length) P.saved[dow] = s; }
  P.days = P.sessions.length; S.onboarded = true; save();
  return P.sessions.find(s=>s.dow===dow);
}
function sessMins(s){ return s.items.filter(i=>i.on && drill(i.d)).reduce((a,i)=>a+i.min,0); }
function plannedWeekMins(){ return S.plan.sessions.reduce((a,s)=>a+sessMins(s),0); }

/* ---------- 기록 계산 ---------- */
function logFor(date, create){
  if(!S.logs[date] && create){
    const s = sessionFor(date);
    S.logs[date] = {sid:s?.id||null, title:s?sessTitle(s):"자유 훈련", items:{}, mins:{}, feel:null, effort:null, memo:"", skipped:false,
      snap: s ? s.items.filter(i=>i.on && drill(i.d)).map(i=>({d:i.d, min:i.min})) : []};
  }
  return S.logs[date] || null;
}
function dayStats(date){
  const L = S.logs[date];
  if(L && L.legacy){ return {mins:L.legacyMins||0, total:60, pct:clamp((L.legacyMins||0)/60,0,1), status:L.skipped?"skip":(L.legacyMins>=60?"done":L.legacyMins>0?"part":"none"), planned:true}; }
  const s = sessionFor(date);
  // 지난 날짜는 그날 시작할 때의 세션 구성(snap)으로 계산 → 나중에 플랜을 고쳐도 과거 완료 기록이 바뀌지 않음
  const past = date < TODAY_S && L && L.snap;
  if(!L && (!liveItems(s).length || (s.from && date<s.from))) return null;   // 계획을 만들기 전 날짜는 세지 않아요
  const live = liveItems(s), items = past || (!live.length && L && L.snap) ? L.snap : live;
  const total = items.reduce((a,i)=>a+i.min,0) || 0;
  if(!L) return {mins:0,total,pct:0,status:"none",planned:true};
  let mins = 0, allDone = items.length>0;
  for(const i of items){ const it = L.items[i.d]; if(it && it.done) mins += (L.mins[i.d] ?? i.min); else allDone = false; }
  // 플랜에서 빠진 훈련이라도 그날 완료했던 것은 시간에 포함
  for(const [d,it] of Object.entries(L.items)){ if(it.done && !items.find(i=>i.d===d)) mins += (L.mins[d] ?? 0); }
  const pct = total ? clamp(mins/total,0,1) : (mins>0?1:0);
  const status = L.skipped ? "skip" : (allDone ? "done" : mins>0 ? "part" : "none");
  return {mins,total,pct,status,planned:items.length>0};
}
function weekStats(mon){
  let mins=0, done=0, planned=0;
  for(let i=0;i<7;i++){ const st = dayStats(ymd(addDays(mon,i))); if(!st) continue; mins += st.mins; if(st.planned) planned++; if(st.status==="done") done++; }
  return {mins, done, planned};
}
function shotTotals(filterFn){
  let m=0,a=0;
  for(const [date,L] of Object.entries(S.logs)){
    if(filterFn && !filterFn(date)) continue;
    if(L.legacy){ m += L.legacyShots?.m||0; a += L.legacyShots?.a||0; continue; }
    for(const it of Object.values(L.items)){ if(it.a>0){ m += Math.min(it.m||0, it.a); a += it.a; } }
  }
  return {m,a};
}

/* ---------- XP · 배지 ---------- */
function computeXP(){
  let xp = 0, sessions = 0, memos = 0, minutes = 0;
  for(const [date,L] of Object.entries(S.logs)){
    const st = dayStats(date); if(!st) continue;
    xp += st.mins; minutes += st.mins;
    if(st.status==="done"){ xp += 20; sessions++; }
    if(L.memo && L.memo.trim().length>=5){ xp += 5; memos++; }
  }
  // 퍼펙트 위크
  const weeks = new Set(Object.keys(S.logs).map(d=>ymd(mondayOf(parse(d)))));
  let perfect = 0;
  for(const w of weeks){ const ws = weekStats(parse(w)); if(ws.planned>0 && ws.done>=ws.planned && parse(w) <= mondayOf(TODAY)){ xp += 50; perfect++; } }
  xp += S.tests.length*30 + S.analyses.length*15;
  return {xp, sessions, memos, minutes, perfect};
}
function spentCoins(){ return S.redeemed.reduce((a,r)=>a+r.cost,0); }
function rankOf(xp){ let i=0; RANKS.forEach((r,k)=>{ if(xp>=r[0]) i=k; }); return i; }
function perfectStreak(){
  let n=0, w=mondayOf(TODAY);
  const cur = weekStats(w); if(!(cur.planned && cur.done>=cur.planned)) w = addDays(w,-7);
  for(let k=0;k<104;k++){ const ws = weekStats(w); if(ws.planned && ws.done>=ws.planned){ n++; w = addDays(w,-7); } else break; }
  return n;
}
function badgeList(){
  const X = computeXP(), shots = shotTotals();
  let ft80 = false;
  for(const L of Object.values(S.logs)){ const it = L.items?.s_ft; if(it && it.a>=10 && it.m/it.a>=0.8) ft80 = true; }
  const lvIdx = {b:0,i:1,a:2};
  const tShoot = S.tests.filter(t=>t.type==="shoot"), tDrib = S.tests.filter(t=>t.type==="dribble");
  const up = arr => arr.length>1 && arr.some((t,k)=>k>0 && lvIdx[t.level]>lvIdx[arr[0].level]);
  return [
    {id:"first", n:"첫 훈련", d:"세션 하나를 끝까지 완료", got:X.sessions>=1, g:"1"},
    {id:"ten", n:"10세션", d:"완료한 세션 10개", got:X.sessions>=10, g:"10"},
    {id:"perfect", n:"퍼펙트 위크", d:"한 주 계획을 모두 완료", got:X.perfect>=1, g:"W"},
    {id:"streak3", n:"3주 연속", d:"퍼펙트 위크 3주 연속", got:perfectStreak()>=3, g:"3W"},
    {id:"hours10", n:"10시간", d:"누적 훈련 600분", got:X.minutes>=600, g:"10h"},
    {id:"hours50", n:"50시간", d:"누적 훈련 3000분", got:X.minutes>=3000, g:"50h"},
    {id:"shots500", n:"500슛", d:"기록한 슛 시도 500개", got:shots.a>=500, g:"500"},
    {id:"shots2000", n:"2000슛", d:"기록한 슛 시도 2000개", got:shots.a>=2000, g:"2K"},
    {id:"ft80", n:"자유투 80%", d:"한 세션 10개 이상 중 80%", got:ft80, g:"FT"},
    {id:"tester", n:"셀프 진단", d:"첫 셀프 테스트 완료", got:S.tests.length>=1, g:"T"},
    {id:"levelup", n:"레벨 업", d:"테스트에서 레벨 상승", got:up(tShoot)||up(tDrib), g:"↑"},
    {id:"coach5", n:"영상 분석가", d:"AI 코치 분석 5회", got:S.analyses.length>=5, g:"AI"},
    {id:"journal10", n:"훈련 일지", d:"피드백 메모 10개", got:X.memos>=10, g:"✎"}
  ];
}

/* ---------- 셀프 테스트 점수 ---------- */
const norm = (v,lo,hi) => clamp((v-lo)/(hi-lo),0,1)*100;
function scoreShoot(r){
  const p = (m,a)=> a>0 ? clamp(m/a,0,1)*100 : 0;
  const form = p(r.form,10), ft = p(r.ft,10), mid = p(r.mid,25), three = p(r.three,25);
  const score = Math.round(0.15*form + 0.30*ft + 0.30*mid + 0.25*three);
  return {score, level: score<45?"b":score<62?"i":"a", parts:{form,ft,mid,three}};
}
function scoreDribble(r){
  const pound = norm(((r.rp||0)+(r.lp||0))/2, 30, 80);
  const cross = norm(r.cross||0, 20, 60);
  const cone = r.cone>0 ? clamp((18-r.cone)/(18-8),0,1)*100 : 0;
  const weak = clamp((r.weak||0)*10,0,100);
  const moves = (r.moves||[]).length/6*100;
  const score = Math.round(0.25*pound + 0.2*cross + 0.2*cone + 0.15*weak + 0.2*moves);
  return {score, level: score<40?"b":score<65?"i":"a", parts:{pound,cross,cone,weak,moves}};
}
function recommendedLevel(){
  const ls = ["shoot","dribble"].map(t=>S.tests.filter(x=>x.type===t).slice(-1)[0]).filter(Boolean);
  if(!ls.length) return null;
  const idx = {b:0,i:1,a:2}, back = ["b","i","a"];
  return back[Math.floor(ls.reduce((a,t)=>a+idx[t.level],0)/ls.length + 0.0001)];
}

/* ---------- UI 상태 ---------- */
let tab = "today";
let weekMon = mondayOf(TODAY);
let sel = TODAY_S;
let planSub = "plan", planDow = TODAY.getDay(), planEdit = false, planOpen = -1, recLv = null, recType = null;   // planDow: 요일별 설정에서 보는 요일, planEdit: 수정 중, planOpen: 시간·순서를 펼친 훈련
let libCat = "all", libQ = "";
let growthRange = 12;

/* ---------- 공통 컴포넌트 ---------- */
function toast(msg, undo){
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  if(undo){ const b = document.createElement("button"); b.textContent = "되돌리기"; b.onclick = ()=>{ t.hidden = true; undo(); }; t.append(b); }
  clearTimeout(t._t); t._t = setTimeout(()=>t.hidden=true, undo?7000:2200);
}
function catTag(c){ const k = CATS[c]||CATS.shoot; return `<span class="cat"><i style="background:${k.color}"></i>${esc(k.name)}</span>`; }
function lvTags(lv){ return [...(lv||"")].map(l=>LEVELS[l]).filter(Boolean).join("·"); }
function ringSVG(pct, done){
  const r=12, c=2*Math.PI*r;
  return `<svg class="ring${done?" done":""}" viewBox="0 0 30 30" aria-hidden="true"><circle class="t" cx="15" cy="15" r="${r}" fill="none" stroke-width="3"/><circle class="p" cx="15" cy="15" r="${r}" fill="none" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c*(1-pct)}" transform="rotate(-90 15 15)"/></svg>`;
}
/* 영상 아이콘은 이름 마지막 단어와 한 덩어리로 묶어서 줄이 바뀌어도 떨어지지 않아요 */
const nameYT = dr => { if(!dr.yt) return esc(dr.name); const w = dr.name.split(" "), last = w.pop(); return `${w.length?esc(w.join(" "))+" ":""}<span class="ytw">${esc(last)}${YT_ICON}</span>`; };
const YT_ICON = `<svg class="yt" viewBox="0 0 16 12" aria-label="영상 있음"><rect width="16" height="12" rx="3" fill="#E62117"/><path d="M6.3 3.4v5.2L10.6 6z" fill="#fff"/></svg>`;
const CHECK_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.5"><path d="m3 8.5 3.2 3L13 4.5"/></svg>`;

function openSheet(title, html, onMount){
  closeSheet(true);
  const scrim = document.createElement("div");
  scrim.className = "scrim"; scrim.id = "scrim";
  scrim.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheet-h"><h2>${esc(title)}</h2><button class="iconbtn" data-act="close-sheet" aria-label="닫기">✕</button></div><div class="sheet-b" id="sheetBody">${html}</div></div>`;
  scrim.addEventListener("click", e=>{ if(e.target===scrim) closeSheet(); });
  $("hoopv").appendChild(scrim);
  document.body.style.overflow = "hidden";
  onMount && onMount($("sheetBody"));
}
function closeSheet(now){
  const s = $("scrim"); if(!s) return;
  document.body.style.overflow = "";
  if(now===true || HV.hidden){ s.remove(); return; }
  // 내려가는 움직임이 끝나면 지우기. 그동안 새 창과 id가 겹치지 않게 비워 둬요
  s.removeAttribute("id"); s.querySelectorAll("[id]").forEach(x=>x.removeAttribute("id"));
  s.inert = true; s.classList.add("out"); setTimeout(()=>s.remove(), 240);
}
/* 다시 그린 뒤 한 번만 움직이게 */
function play(el, cls){ if(el) el.classList.add(cls); }

/* ---------- 헤더 ---------- */
function renderHeader(){
  const X = computeXP();
  $("lvPill").textContent = LEVELS[S.plan.level] + " · 주 " + S.plan.sessions.length + "일";
  $("xpPill").textContent = (X.xp).toLocaleString() + " XP";
}

/* ============================================================
   탭 1: 훈련 (오늘)
   ============================================================ */
function renderToday(){
  const v = $("v-today");
  const end = addDays(weekMon,6);
  const thisWeek = ymd(weekMon)===ymd(mondayOf(TODAY));
  let days = "";
  for(let i=0;i<7;i++){
    const d = addDays(weekMon,i), s = ymd(d), st = dayStats(s);
    const cls = ["day"]; if(s===sel) cls.push("sel"); if(s===TODAY_S) cls.push("today");
    const mark = st && st.planned ? ringSVG(st.status==="skip"?0:st.pct, st.status==="done") : (st && st.mins>0 ? ringSVG(1,true) : `<span class="restdot" aria-hidden="true">–</span>`);
    days += `<button class="${cls.join(" ")}" data-act="sel-day" data-date="${s}" aria-label="${d.getMonth()+1}월 ${d.getDate()}일 ${DOW[d.getDay()]}요일"><span class="dn">${DOW[d.getDay()]}</span>${mark}<span class="dd num">${d.getDate()}</span></button>`;
  }
  const ws = weekStats(weekMon), target = plannedWeekMins();
  v.innerHTML = `
    <div class="weekbar">
      <div class="weeknav">
        <button class="iconbtn" data-act="week" data-n="-1" aria-label="이전 주">‹</button>
        <div class="weeklabel">${weekMon.getMonth()+1}월 ${weekMon.getDate()}일 – ${end.getMonth()+1}월 ${end.getDate()}일<small>${thisWeek?"이번 주":"&nbsp;"}</small></div>
        <button class="iconbtn" data-act="week" data-n="1" aria-label="다음 주">›</button>
      </div>
      <div class="days">${days}</div>
      <div class="weeksum"><span class="num">${ws.mins}/${target}분</span><div class="bar${ws.done>=ws.planned&&ws.planned?" good":""}"><span style="width:${target?Math.min(100,ws.mins/target*100):0}%"></span></div><span class="num">${ws.done}/${ws.planned}일</span></div>
    </div>
    <div class="view" id="dayView">${dayHTML()}</div>`;
}
function dayHTML(){
  const d = parse(sel), s = viewSess(sel), L = S.logs[sel];
  const dateTxt = `${d.getMonth()+1}월 ${d.getDate()}일 ${DOW[d.getDay()]}요일`;
  let welcome = "";
  if(!S.onboarded){
    welcome = `<div class="welcome"><div class="eyebrow">Hoop에 오신 걸 환영해요</div><h2>훈련하는 날부터 정해요</h2><div class="row"><button class="btn primary" data-act="open-setup">훈련하는 날 선택</button><button class="btn" data-act="goto" data-tab="growth">셀프 테스트</button><button class="btn ghost" data-act="dismiss-welcome">나중에</button></div></div>`;
  }
  if(L && L.legacy){
    return welcome + `<div class="dayhead"><div class="eyebrow">${dateTxt}</div><h1>ver1 기록</h1><p class="why">이전 앱에서 가져온 기록이에요 · ${L.legacyMins}분${L.memo?` · 메모: ${esc(L.memo)}`:""}</p></div>`;
  }
  if(!s || !s.items.some(i=>drill(i.d))){
    const none = !S.plan.sessions.some(x=>x.items.length);
    return welcome + `<div class="restcard"><div class="eyebrow">${dateTxt}</div><h1>${s?"훈련이 비어 있어요":none?"아직 훈련 계획이 없어요":"쉬는 날"}</h1>${s||none?"":`<p class="why">가벼운 스트레칭, 산책, 물 충분히, 잘 자기.</p>`}<button class="btn ${s||none?"primary":"sm"}" data-act="plan-day" data-dow="${d.getDay()}">${DOW[d.getDay()]}요일 훈련 추가</button></div>`;
  }
  const st = dayStats(sel);
  const items = s.items.filter(i=>drill(i.d));
  const chip = st.status==="done" ? `<span class="chip done">완료 · ${st.mins}분 · +${st.mins+20} XP</span>` : st.status==="part" ? `<span class="chip part">진행 중 · ${st.mins}/${st.total}분</span>` : st.status==="skip" ? `<span class="chip skip">못 함</span>` : `<span class="chip">시작 전 · ${st.total}분</span>`;
  return welcome + `
    <div class="dayhead" style="display:flex;flex-direction:column;gap:5px">
      <div class="eyebrow">${dateTxt} · ${LEVELS[S.plan.level]}</div>
      <h1>${esc(sessTitle(s))}</h1>
      ${s.why?`<p class="why">${esc(s.why)}</p>`:""}
      <div class="row">${chip}${s.id?`<button class="btn ghost sm" data-act="plan-day" data-dow="${s.dow}">훈련 수정</button>`:""}</div>
    </div>
    <ul class="drills">${items.map(i=>drillRowHTML(i, L)).join("")}</ul>
    <div class="panel">
      <h2>오늘의 피드백</h2>
      <div class="q" style="display:flex;flex-direction:column;gap:6px"><span class="small muted" style="font-weight:600">몸 상태 · 집중도</span>${scaleHTML("feel",[["1","최악"],["2","별로"],["3","보통"],["4","좋음"],["5","최고"]],L?.feel)}</div>
      <div class="q" style="display:flex;flex-direction:column;gap:6px"><span class="small muted" style="font-weight:600">운동 강도</span>${scaleHTML("effort",[["1","가볍게"],["2",""],["3","적당"],["4",""],["5","최대"]],L?.effort)}</div>
      <label class="f" for="memo">메모 · 잘된 점, 고칠 점 (+5 XP)<textarea id="memo" placeholder="예) 3점 왼쪽 45도에서 팔로스루가 짧았음. 다음엔 무릎 더 쓰기.">${esc(L?.memo||"")}</textarea></label>
      <div class="row"><button class="btn dark grow" data-act="all-done">전부 완료로 표시</button><button class="btn ghost" data-act="skip">${L?.skipped?"‘못 함’ 취소":"오늘은 못 함"}</button></div>
    </div>`;
}
function drillRowHTML(i, L){
  const dr = drill(i.d), it = L?.items[i.d] || {};
  const on = !!it.done;
  let log = "";
  if(dr.log==="ma"){
    const pct = it.a>0 ? Math.round(Math.min(it.m||0,it.a)/it.a*100)+"%" : "–";
    log = `<div class="log"><label for="m-${i.d}" class="sr">성공</label><input id="m-${i.d}" type="number" inputmode="numeric" min="0" placeholder="성공" data-log="${i.d}" data-k="m" value="${it.m??""}"><span class="sl">/</span><label for="a-${i.d}" class="sr">시도</label><input id="a-${i.d}" type="number" inputmode="numeric" min="0" placeholder="시도" data-log="${i.d}" data-k="a" value="${it.a??""}"><span class="pct" id="pct-${i.d}">${pct}</span></div>`;
  } else if(dr.log==="count"){
    log = `<div class="log"><label for="c-${i.d}">횟수</label><input id="c-${i.d}" type="number" inputmode="numeric" min="0" data-log="${i.d}" data-k="c" value="${it.c??""}"></div>`;
  } else if(dr.log==="time"){
    log = `<div class="log"><label for="t-${i.d}">기록(초)</label><input id="t-${i.d}" type="number" inputmode="decimal" min="0" step="0.1" data-log="${i.d}" data-k="t" value="${it.t??""}"></div>`;
  }
  return `<li class="drill${on?" on":""}${i.on?"":" off"}">
    <button class="check" data-act="toggle-drill" data-d="${i.d}" aria-pressed="${on}" aria-label="${esc(dr.name)} 완료">${CHECK_SVG}</button>
    <div class="body"><button class="nm" data-act="drill-info" data-d="${i.d}">${nameYT(dr)}</button><div class="cue">${i.on?esc(dr.cues):"꺼 둔 훈련"}</div>${i.on?log:""}</div>
    <div class="side"><span class="min">${i.min}분</span>${i.on?`<button class="tbtn" data-act="timer" data-d="${i.d}" data-min="${i.min}" aria-label="${esc(dr.name)} 타이머 시작">▶<span class="tl"> 타이머</span></button>`:""}</div></li>`;
}
function scaleHTML(name, opts, val){
  return `<div class="scale" role="radiogroup">${opts.map(([v,l])=>`<button type="button" role="radio" aria-checked="${String(val)===v}" class="${String(val)===v?"on":""}" data-act="scale" data-scale="${name}" data-v="${v}">${v}<small>${l||"&nbsp;"}</small></button>`).join("")}</div>`;
}
function touchLog(){ const L = logFor(sel,true); L.updatedAt = Date.now(); save(); }
function afterLogChange(){
  const y = window.scrollY; renderToday(); window.scrollTo(0, y);
  renderHeader(); checkCelebrate();
}

/* ============================================================
   타이머
   ============================================================ */
let timer = null;
function startTimer(d, min){
  stopTimer(true);
  const dr = drill(d);
  timer = {d, date:sel, name:dr.name, end:Date.now()+min*60000, total:min*60000, paused:null};
  $("timer").hidden = false;
  tick();
  timer.iv = setInterval(tick, 250);
  try { navigator.wakeLock?.request("screen").then(l=>timer && (timer.lock=l)).catch(()=>{}); } catch(e){}
}
function tick(){
  if(!timer) return;
  const left = timer.paused!=null ? timer.paused : Math.max(0, timer.end - Date.now());
  const s = Math.ceil(left/1000);
  $("timerT").textContent = `${Math.floor(s/60)}:${pad(s%60)}`;
  $("timerN").textContent = timer.name;
  $("timerP").textContent = timer.paused!=null ? "계속" : "일시정지";
  if(left<=0 && timer.paused==null){
    const {d, date} = timer; stopTimer(); beep();   // 타이머를 켠 날짜에 기록
    try { navigator.vibrate?.([300,120,300]); } catch(e){}
    const L = logFor(date,true); L.items[d] = Object.assign(L.items[d]||{}, {done:true}); L.skipped=false;
    const s = sessionFor(date); const it = s?.items.find(i=>i.d===d); if(it) L.mins[d] = it.min;
    L.updatedAt = Date.now(); save(); toast(`${drill(d)?.name||"훈련"} 끝! 완료로 표시했어요.`);
    if(tab==="today") afterLogChange();
  }
}
function stopTimer(silent){ if(!timer) return; clearInterval(timer.iv); try{ timer.lock?.release(); }catch(e){} timer = null; $("timer").hidden = true; }
function beep(){
  try{ const ac = new (window.AudioContext||window.webkitAudioContext)(); [0,0.35,0.7].forEach(t=>{ const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ac.destination); g.gain.setValueAtTime(0.25, ac.currentTime+t); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime+t+0.3); o.start(ac.currentTime+t); o.stop(ac.currentTime+t+0.3); }); }catch(e){}
}

/* ============================================================
   훈련 상세 (설명 + 영상)
   ============================================================ */
function ytId(s){
  if(!s) return "";
  s = String(s).trim();
  if(/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  return m ? m[1] : "";
}
function ytSearchURL(dr){ return "https://www.youtube.com/results?search_query=" + encodeURIComponent(dr.q || (dr.name + " 농구 연습")); }
function drillInfo(id, ctx){
  const dr = drill(id); if(!dr) return;
  const vid = ytId(dr.yt);
  const inPlan = S.plan.sessions.filter(s=>s.items.some(i=>i.d===id)).map(s=>DOW[s.dow]).join("·");
  openSheet(dr.name, `
    <div class="row">${catTag(dr.cat)}<span class="chip lv">${lvTags(dr.lv)||"전체"}</span><span class="chip">${dr.min}분 기본</span>${dr.custom?`<span class="chip part">직접 추가</span>`:""}</div>
    ${vid ? `<a class="ytlink" href="https://www.youtube.com/watch?v=${vid}" target="_blank" rel="noopener"><span class="yplay"><svg width="18" height="18" viewBox="0 0 20 20"><path d="M6 4v12l10-6z" fill="#fff"/></svg></span><span><b>영상 보기</b><small>유튜브에서 열려요${dr.src?` · ${esc(dr.src)}`:""}</small></span></a>` : `<div class="empty">연결된 영상이 없어요. 아래 버튼으로 유튜브에서 찾아보거나, 편집에서 영상 링크를 넣을 수 있어요.</div>`}
    <div class="row"><a class="btn sm" href="${ytSearchURL(dr)}" target="_blank" rel="noopener">유튜브에서 비슷한 영상 찾기 ↗</a></div>
    <div><h3 style="margin-bottom:6px">하는 방법</h3>${(dr.how||[]).length?`<ol class="howlist">${dr.how.map(h=>`<li>${esc(h)}</li>`).join("")}</ol>`:`<p class="why">설명이 아직 없어요. 편집에서 추가해 보세요.</p>`}</div>
    ${dr.cues?`<div class="callout"><b>핵심 포인트</b><br>${esc(dr.cues)}</div>`:""}
    ${dr.mistakes?`<div class="callout warn"><b>자주 하는 실수</b><br>${esc(dr.mistakes)}</div>`:""}
    <p class="small muted">기록 방식: ${LOGS[dr.log]||"기록 없음"}${inPlan?` · 플랜 포함: ${inPlan}`:" · 지금 플랜에는 없어요"}</p>
    <div class="row"><button class="btn" data-act="edit-drill" data-d="${id}">이 훈련 편집</button><button class="btn" data-act="add-to-session-pick" data-d="${id}">요일에 추가</button></div>`);
}

/* ============================================================
   탭 2: 플랜 (주간 플랜 편집 + 라이브러리)
   ============================================================ */
function renderPlan(){
  const v = $("v-plan");
  v.innerHTML = `<div class="view">
    <div class="seg" role="tablist">${[["plan","주간"],["day","요일별 설정"],["lib","라이브러리"]].map(([k,n])=>`<button role="tab" aria-selected="${planSub===k}" class="${planSub===k?"on":""}" data-act="plan-sub" data-s="${k}">${n}</button>`).join("")}</div>
    <div id="planBody">${planSub==="plan"?planHTML():planSub==="day"?dayPlanHTML():libHTML()}</div></div>`;
}
const WEEK = [1,2,3,4,5,6,0];
const planSess = dow => S.plan.sessions.find(s=>s.dow===dow);
/* 월~일 띠. 누르면 요일별 설정에서 그 요일을 열어요 */
function stripHTML(cur){
  return `<div class="pdays">${WEEK.map(d=>{ const s = planSess(d), on = cur===d;
    return `<button class="pday${s?"":" rest"}${cur==null&&d===TODAY.getDay()?" now":""}${on?" sel":""}" data-act="plan-day" data-dow="${d}" ${on?`aria-current="true"`:""} aria-label="${DOW[d]}요일 ${s?sessMins(s)+"분":"휴식"}"><b>${DOW[d]}</b><span>${s?sessMins(s)?sessMins(s)+"분":"0분":"휴식"}</span></button>`; }).join("")}</div>`;
}
function planHTML(){
  const P = S.plan, list = WEEK.map(planSess).filter(s=>s && s.items.length), m = plannedWeekMins();
  return `<div class="plan">
    <div class="panel">
      <div class="panel-h"><div><h2>${LEVELS[P.level]} · 주 ${P.sessions.length}일</h2><span class="small muted">일주일에 ${m}분</span></div><button class="btn sm" data-act="open-setup">훈련하는 날</button></div>
      ${stripHTML()}
    </div>
    ${list.map(sessHTML).join("") || `<div class="restcard"><h1>아직 훈련이 없어요</h1><button class="btn primary" data-act="plan-day" data-dow="${(WEEK.find(d=>planSess(d)))??TODAY.getDay()}">훈련 추가</button></div>`}
    ${list.length?`<button class="btn block" data-act="bulk-del" data-all="1">일괄 삭제</button>`:""}
    <p class="src">세션 구조: The Hoop Sage 주간 루틴 · 드릴과 영상: BALLKICKZ 채널 외</p></div>`;
}
const mixHTML = s => { const on = liveItems(s); return on.length ? `<div class="mix" aria-hidden="true">${on.map(i=>`<i style="flex:${i.min};background:${(CATS[drill(i.d).cat]||CATS.shoot).color}"></i>`).join("")}</div>` : ""; };
/* 주간: 읽기만 하는 카드 */
function sessHTML(s){
  return `<article class="sess">
    <div class="sess-h"><span class="pdow">${DOW[s.dow]}</span>
      <div class="tt"><b>${esc(sessTitle(s))}</b><span>${sessMins(s)}분 · 훈련 ${liveItems(s).length}개</span></div>
      <button class="btn sm" data-act="plan-day" data-dow="${s.dow}">수정</button></div>
    ${mixHTML(s)}
    <ul class="items">${s.items.map(it=>rowHTML(s,it)).join("")}</ul></article>`;
}
/* 요일별 설정: 훈련하는 날 켜기 → 내 훈련 → 추천 훈련 */
function dayPlanHTML(){
  const d = planDow, s = planSess(d), ed = planEdit && s && s.items.length;
  return `<div class="plan">
    ${stripHTML(d)}
    <article class="sess">
      <button class="dayset${s?" on":""}" data-act="day-on" role="switch" aria-checked="${!!s}" aria-label="${DOW[d]}요일에 훈련하기"><b>${DOW[d]}요일</b><span>${s?"✓ 훈련하는 날":"쉬는 날"}</span></button>
      ${!s ? "" : `${s.items.length ? `<div class="sess-h"><div class="tt"><b>${esc(sessTitle(s))}</b><span>${sessMins(s)}분 · 훈련 ${liveItems(s).length}개</span></div><button class="btn sm${ed?" primary":""} edbtn" data-act="sess-edit">${ed?"완료":"수정"}</button></div>
      ${ed?`<div class="edtools"><button class="btn sm" data-act="sess-rename">이름 변경</button><button class="btn sm" data-act="sess-copy">다른 요일에 복사</button></div>`:mixHTML(s)}
      <ul class="items">${s.items.map((it,k)=>(ed?itemHTML:rowHTML)(s,it,k)).join("")}</ul>` : `<p class="none">아래 추천에서 고르거나 직접 추가해 주세요.</p>`}
      <div class="sess-f"><button class="btn" data-act="add-item">+ 훈련 추가</button>${s.items.length?`<button class="btn" data-act="bulk-del">일괄 삭제</button>`:""}</div>`}
    </article>
    ${s?recHTML(s):""}</div>`;
}
/* ---------- 추천 훈련: 레벨과 주제에 맞는 목록만 보여 주고, 넣는 건 사용자가 + 로 ---------- */
const RECS = {S:"슈팅", H:"드리블·마무리", C:"수비·체력", I:"실전", W:"약점 슈팅", R:"회복"};
const recList = (lv, t) => TEMPLATES[lv][t].map(([d,min])=>({d, min})).filter(i=>{ const x = drill(i.d); return x && !x.hidden; });
/* 처음 보여 줄 주제: 이번 주 다른 요일에 가장 적게 들어 있는 것 */
function bestType(dow, lv){
  const have = new Set(S.plan.sessions.filter(s=>s.dow!==dow).flatMap(s=>s.items.map(i=>i.d)));
  const score = t => { const l = recList(lv,t).filter(i=>!["warm","recover"].includes(drill(i.d).cat)); return l.length ? l.filter(i=>have.has(i.d)).length/l.length : 1; };
  return ["S","H","C","I","W"].reduce((a,t)=>score(t)<score(a)?t:a, "S");
}
function recHTML(s){
  const lv = recLv || S.plan.level, best = bestType(s.dow, lv), t = recType || best, list = recList(lv, t);
  return `<div class="panel rec"><h2>추천 훈련</h2>
    <div class="seg">${["b","i","a"].map(l=>`<button class="${lv===l?"on":""}" aria-pressed="${lv===l}" data-act="rec-lv" data-l="${l}">${LEVELS[l]}</button>`).join("")}</div>
    <div class="libfilter">${Object.entries(RECS).map(([k,n])=>`<button class="${t===k?"on":""}" aria-pressed="${t===k}" data-act="rec-type" data-t="${k}">${n}${k===best?" ★":""}</button>`).join("")}</div>
    <ul class="reclist">${list.map(i=>{ const dr = drill(i.d), has = s.items.some(x=>x.d===i.d);
      return `<li><button class="prow" data-act="drill-info" data-d="${i.d}"><i style="background:${(CATS[dr.cat]||CATS.shoot).color}"></i><span class="pn"><b>${nameYT(dr)}</b><small>${esc((CATS[dr.cat]||CATS.shoot).name)} · ${i.min}분</small></span></button><button class="plus${has?" on":""}" data-act="rec-add" data-d="${i.d}" data-min="${i.min}" aria-pressed="${has}" aria-label="${esc(dr.name)} ${has?"빼기":"추가"}">${has?"✓":"+"}</button></li>`; }).join("")}</ul>
    <p class="src">★ 이번 주 계획에 가장 적은 종류예요.</p></div>`;
}
function rowHTML(s,it){
  const dr = drill(it.d);
  if(!dr) return "";
  return `<li><button class="prow${it.on?"":" off"}" data-act="drill-info" data-d="${it.d}"><i style="background:${(CATS[dr.cat]||CATS.shoot).color}"></i><span class="pn"><b>${nameYT(dr)}</b><small>${esc((CATS[dr.cat]||CATS.shoot).name)}</small></span><span class="pm num">${it.on?it.min+"분":"꺼짐"}</span></button></li>`;
}
function itemHTML(s,it,k){
  const dr = drill(it.d);
  if(!dr) return "";
  const at = `data-k="${k}"`, nm = esc(dr.name), open = planOpen===k;
  return `<li class="item${it.on?"":" off"}">
    <button class="tog${it.on?" on":""}" data-act="item-on" ${at} role="switch" aria-checked="${it.on}" aria-label="${nm} 사용"><b>${nameYT(dr)}</b><span>${it.on?"켜짐":"꺼짐"}</span></button>
    <button class="mb num" data-act="item-open" ${at} aria-expanded="${open}" aria-label="${nm} ${it.min}분, 시간과 순서">${it.min}분<svg viewBox="0 0 12 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 1l5 5 5-5"/></svg></button>
    <button class="del" data-act="item-del" ${at} aria-label="${nm} 삭제">삭제</button>
    ${open?`<div class="tools">
      <div class="stepper"><button data-act="item-min" ${at} data-n="-5" aria-label="5분 줄이기" ${it.min<=5?"disabled":""}>−</button><span class="num">${it.min}분</span><button data-act="item-min" ${at} data-n="5" aria-label="5분 늘리기">+</button></div>
      <div class="stepper"><button data-act="item-move" ${at} data-n="-1" aria-label="위로" ${k?"":"disabled"}>↑</button><button data-act="item-move" ${at} data-n="1" aria-label="아래로" ${k<s.items.length-1?"":"disabled"}>↓</button></div>
    </div>`:""}</li>`;
}
function libHTML(){
  const list = allDrills().filter(d => (libCat==="all" || d.cat===libCat) && (!libQ || (d.name+d.cues+(d.how||[]).join(" ")).toLowerCase().includes(libQ.toLowerCase())));
  return `<div style="display:flex;flex-direction:column;gap:12px">
    <div class="libsearch"><input type="text" id="libQ" placeholder="훈련 검색" value="${esc(libQ)}" aria-label="훈련 검색"><button class="btn primary" data-act="new-drill">+ 새 훈련</button></div>
    <div class="libfilter"><button class="${libCat==="all"?"on":""}" data-act="lib-cat" data-c="all">전체</button>${Object.entries(CATS).map(([k,c])=>`<button class="${libCat===k?"on":""}" data-act="lib-cat" data-c="${k}">${esc(c.name)}</button>`).join("")}</div>
    <div class="lib">${list.map(d=>{
      const used = S.plan.sessions.filter(s=>s.items.some(i=>i.d===d.id)).map(s=>DOW[s.dow]).join("");
      return `<button class="libitem${d.hidden?" hid":""}" data-act="drill-info" data-d="${d.id}"><div style="min-width:0"><b>${nameYT(d)}</b><div class="meta">${catTag(d.cat)}<span class="small muted">${lvTags(d.lv)} · ${d.min}분</span>${d.custom?`<span class="chip part">직접 추가</span>`:""}</div></div><span class="small muted">${used?used:"—"}</span></button>`;
    }).join("") || `<div class="empty">검색 결과가 없어요. ‘+ 새 훈련’으로 직접 만들어 보세요.</div>`}</div>
    <p class="src">오른쪽 글자는 이 훈련이 들어 있는 요일이에요. 빨간 아이콘은 영상이 연결된 훈련이에요.</p></div>`;
}
function findSess(id){ return S.plan.sessions.find(s=>s.id===id); }
function rerenderPlan(){ const y = window.scrollY; renderPlan(); window.scrollTo(0,y); renderHeader(); }

function openSetup(){
  const rec = recommendedLevel();
  const body = () => `
    <div><h3 style="margin-bottom:8px">훈련하는 날</h3>
    <div class="pdays">${WEEK.map(d=>{ const on = !!planSess(d); return `<button class="pday${on?" sel":" rest"}" data-pick-dow="${d}" aria-pressed="${on}" aria-label="${DOW[d]}요일"><b>${DOW[d]}</b><span>${on?"훈련":"휴식"}</span></button>`; }).join("")}</div></div>
    <div><h3 style="margin-bottom:8px">내 레벨${rec?` <span class="chip lv">테스트 결과: ${LEVELS[rec]}</span>`:""}</h3>
    <div class="seg">${["b","i","a"].map(l=>`<button class="${S.plan.level===l?"on":""}" data-pick-lv="${l}">${LEVELS[l]}</button>`).join("")}</div>
    <p class="small muted" style="margin-top:6px">${{b:"기본 슛 폼·양손 레이업·기초 핸들링 위주",i:"3점·풀업·콤보 드리블·투맨게임 입문",a:"코너3·스텝백·투볼·컨택 피니시·고급 투맨게임"}[S.plan.level]}</p></div>
    <button class="btn primary block" data-pick-apply>완료</button>`;
  openSheet("훈련 설정", body(), el=>{
    el.addEventListener("click", e=>{
      const b = e.target.closest("button"); if(!b) return;
      if(b.dataset.pickDow){ const d = +b.dataset.pickDow; setTrain(d, !planSess(d)); el.innerHTML = body(); el.querySelector(`[data-pick-dow="${d}"]`).focus(); }
      else if(b.dataset.pickLv){ setLevel(b.dataset.pickLv); el.innerHTML = body(); }
      else if(b.hasAttribute("data-pick-apply")){ S.onboarded = true; save(); closeSheet(); const f = WEEK.find(d=>planSess(d) && !planSess(d).items.length); if(f!=null) openDay(f); else renderAll(); return; }
      renderAll();
    });
  });
}
/* 레벨은 추천 목록만 바꿔요. 넣어 둔 훈련은 그대로 */
function setLevel(l){ S.plan.level = S.level = l; recLv = recType = null; save(); }
function openDay(dow){ tab = "plan"; planSub = "day"; planDow = dow; planEdit = false; planOpen = -1; recType = null; if(location.hash!=="#plan") history.replaceState(null,"","#plan"); renderAll(); window.scrollTo(0,0); }
/* 일괄 삭제: 고른 요일들의 훈련에서 체크한 것만 지워요 */
function bulkDel(dows){
  const list = dows.map(planSess).filter(s=>s && s.items.length);
  openSheet(dows.length>1 ? "일괄 삭제" : `${DOW[dows[0]]}요일 일괄 삭제`, `
    <label class="delrow all"><input type="checkbox" data-delall>전체 선택</label>
    ${list.map(s=>`${dows.length>1?`<h3>${DOW[s.dow]}요일</h3>`:""}<div class="dellist">${s.items.map((i,k)=>{ const dr = drill(i.d); return dr?`<label class="delrow"><input type="checkbox" data-del="${s.dow}-${k}"><span>${esc(dr.name)}</span><small>${i.min}분</small></label>`:""; }).join("")}</div>`).join("")}
    <button class="btn block red" data-delgo disabled>삭제</button>`, el=>{
    const box = () => [...el.querySelectorAll("[data-del]")], go = el.querySelector("[data-delgo]"), all = el.querySelector("[data-delall]");
    el.addEventListener("change", e=>{ if(e.target===all) box().forEach(x=>x.checked = all.checked);
      const n = box().filter(x=>x.checked).length; all.checked = n===box().length; go.disabled = !n; go.textContent = n?`${n}개 삭제`:"삭제"; });
    go.addEventListener("click", ()=>{
      const ids = new Set(box().filter(x=>x.checked).map(x=>x.dataset.del)), before = clone(S.plan);
      for(const s of list){ s.items = s.items.filter((i,k)=>drill(i.d) && !ids.has(s.dow+"-"+k)); if(!s.items.length) s.title = s.why = ""; }
      planEdit = false; save(); closeSheet(); rerenderPlan();
      toast(`${ids.size}개를 삭제했어요.`, ()=>{ S.plan = before; save(); rerenderAfterPlanChange(); });
    });
  });
}
function copyDay(s){
  openSheet(`${DOW[s.dow]}요일 훈련 복사`, `<div class="lib">${WEEK.filter(d=>d!==s.dow).map(d=>{ const x = planSess(d); return `<button class="libitem" data-cp="${d}"><div><b>${DOW[d]}요일</b><div class="meta small muted">${x?x.items.length?`훈련 ${x.items.length}개`:"비어 있음":"휴식"}</div></div><span class="small" style="font-weight:700;color:var(--rim)">+ 추가</span></button>`; }).join("")}</div>`, el=>{
    el.addEventListener("click", e=>{ const b = e.target.closest("[data-cp]"); if(!b) return; const d = +b.dataset.cp, t = setTrain(d, true); let n = 0;
      for(const i of s.items) if(!t.items.some(x=>x.d===i.d)){ t.items.push({...i}); n++; } if(!t.title && s.title) t.title = s.title; save(); closeSheet(); toast(n?`${DOW[d]}요일에 ${n}개를 추가했어요.`:"이미 모두 들어 있어요."); rerenderAfterPlanChange(); });
  });
}
function pickDrillFor(sid){
  const s = findSess(sid); let q = "", cat = "all";
  const body = () => {
    const list = allDrills().filter(d=>!d.hidden && (cat==="all"||d.cat===cat) && (!q || d.name.toLowerCase().includes(q.toLowerCase())));
    return `<input type="text" id="pickQ" placeholder="훈련 검색" value="${esc(q)}" aria-label="훈련 검색">
      <div class="libfilter"><button class="${cat==="all"?"on":""}" data-pc="all">전체</button>${Object.entries(CATS).map(([k,c])=>`<button class="${cat===k?"on":""}" data-pc="${k}">${esc(c.name)}</button>`).join("")}</div>
      <div class="lib">${list.map(d=>{ const has = s.items.some(i=>i.d===d.id); return `<button class="libitem" data-pick="${d.id}" ${has?"disabled":""}><div style="min-width:0"><b>${esc(d.name)}</b><div class="meta">${catTag(d.cat)}<span class="small muted">${lvTags(d.lv)} · ${d.min}분</span></div></div><span class="small ${has?"muted":""}" style="color:${has?"":"var(--rim)"};font-weight:700">${has?"추가됨":"+ 추가"}</span></button>`; }).join("")}</div>
      <button class="btn block" data-pick-new>+ 목록에 없는 새 훈련 만들기</button>`;
  };
  openSheet(`${DOW[s.dow]}요일에 훈련 추가`, body(), el=>{
    el.addEventListener("click", e=>{
      const b = e.target.closest("button"); if(!b) return;
      if(b.dataset.pc){ cat = b.dataset.pc; el.innerHTML = body(); }
      else if(b.dataset.pick){ const d = drill(b.dataset.pick); s.items.push({d:d.id, min:d.min, on:true}); save(); toast(`‘${d.name}’ 추가`); el.innerHTML = body(); rerenderAfterPlanChange(); }
      else if(b.hasAttribute("data-pick-new")){ editDrill(null, sid); }
    });
    el.addEventListener("input", e=>{ if(e.target.id==="pickQ"){ q = e.target.value; const pos = e.target.selectionStart; el.innerHTML = body(); const i = $("pickQ"); i.focus(); i.setSelectionRange(pos,pos); } });
  });
}
function rerenderAfterPlanChange(){ if(tab==="plan") rerenderPlan(); else if(tab==="today") renderToday(); renderHeader(); }

function editDrill(id, addToSid){
  const isNew = !id;
  const dr = isNew ? {id:uid("c_"), name:"", cat:"shoot", lv:"bia", min:10, log:"none", how:[], cues:"", mistakes:"", yt:"", q:"", custom:true} : drill(id);
  openSheet(isNew ? "새 훈련 만들기" : "훈련 편집", `
    <form id="drillForm" style="display:flex;flex-direction:column;gap:12px">
      <label class="f">이름<input type="text" id="df-name" required maxlength="40" value="${esc(dr.name)}" placeholder="예) 엘보 풀업 20개"></label>
      <div class="row" style="align-items:stretch">
        <label class="f grow">종류<select id="df-cat">${Object.entries(CATS).map(([k,c])=>`<option value="${k}" ${dr.cat===k?"selected":""}>${esc(c.name)}</option>`).join("")}</select></label>
        <label class="f" style="width:96px">기본 시간(분)<input type="number" id="df-min" min="1" max="120" value="${dr.min}"></label>
      </div>
      <div><span class="small muted" style="font-weight:600">레벨</span><div class="row" style="margin-top:6px">${["b","i","a"].map(l=>`<label class="chip" style="cursor:pointer"><input type="checkbox" data-lv="${l}" ${dr.lv.includes(l)?"checked":""}> ${LEVELS[l]}</label>`).join("")}</div></div>
      <label class="f">기록 방식<select id="df-log">${Object.entries(LOGS).map(([k,n])=>`<option value="${k}" ${dr.log===k?"selected":""}>${n}</option>`).join("")}</select></label>
      <label class="f">하는 방법 (한 줄에 한 단계)<textarea id="df-how" rows="5" placeholder="1단계&#10;2단계">${esc((dr.how||[]).join("\n"))}</textarea></label>
      <label class="f">핵심 포인트<textarea id="df-cues" rows="2">${esc(dr.cues)}</textarea></label>
      <label class="f">자주 하는 실수<textarea id="df-mis" rows="2">${esc(dr.mistakes)}</textarea></label>
      <label class="f">유튜브 영상 링크 (선택)<input type="url" id="df-yt" value="${dr.yt?esc("https://youtu.be/"+ytId(dr.yt)):""}" placeholder="https://youtu.be/..."></label>
      <label class="f">유튜브 검색어 (영상이 없을 때 찾기 버튼에 사용)<input type="text" id="df-q" value="${esc(dr.q||"")}" placeholder="${esc((dr.name||"훈련 이름")+" 농구 연습")}"></label>
      <div class="row"><button class="btn primary grow" type="submit">${isNew?"만들기":"저장"}</button>${!isNew && !dr.custom && S.drills[id] ? `<button class="btn ghost" type="button" data-df-reset>기본값으로</button>`:""}${!isNew && dr.custom?`<button class="btn danger" type="button" data-df-del>삭제</button>`:""}${!isNew?`<button class="btn ghost" type="button" data-df-hide>${dr.hidden?"추가 목록에 다시 보이기":"추가 목록에서 숨기기"}</button>`:""}</div>
      <p class="small muted" id="df-msg" aria-live="polite"></p>
    </form>`, el=>{
    const f = $("drillForm");
    f.addEventListener("submit", e=>{
      e.preventDefault();
      const name = $("df-name").value.trim(); if(!name){ $("df-msg").textContent = "이름을 입력해 주세요."; return; }
      const lv = [...f.querySelectorAll("[data-lv]")].filter(x=>x.checked).map(x=>x.dataset.lv).join("") || "bia";
      const ytRaw = $("df-yt").value.trim(); const yt = ytId(ytRaw);
      if(ytRaw && !yt){ $("df-msg").textContent = "유튜브 링크를 알아볼 수 없어요. 영상 주소를 그대로 붙여 넣어 주세요."; return; }
      const data = {name, cat:$("df-cat").value, min:clamp(parseInt($("df-min").value)||10,1,120), lv, log:$("df-log").value,
        how:$("df-how").value.split("\n").map(x=>x.trim()).filter(Boolean), cues:$("df-cues").value.trim(), mistakes:$("df-mis").value.trim(), yt, q:$("df-q").value.trim()};
      if(yt && DRILLS[dr.id]?.yt !== yt) data.src = "직접 연결한 영상";
      if(isNew){ S.drills[dr.id] = Object.assign({custom:true}, data); }
      else S.drills[dr.id] = Object.assign({}, S.drills[dr.id]||{}, data);
      if(isNew && addToSid){ const s = findSess(addToSid); s && s.items.push({d:dr.id, min:data.min, on:true}); }
      save(); closeSheet(); toast(isNew ? `‘${name}’ 훈련을 만들었어요.` : "저장했어요."); rerenderAfterPlanChange();
    });
    el.addEventListener("click", e=>{
      const b = e.target.closest("button"); if(!b) return;
      if(b.hasAttribute("data-df-reset")){ delete S.drills[dr.id]; save(); closeSheet(); toast("기본 설명으로 되돌렸어요."); rerenderAfterPlanChange(); }
      if(b.hasAttribute("data-df-hide")){ S.drills[dr.id] = Object.assign({}, S.drills[dr.id]||{}, {hidden:!dr.hidden}); save(); closeSheet(); toast(dr.hidden?"다시 보이게 했어요.":"추가 목록에서 숨겼어요. 라이브러리에는 흐리게 남아요."); rerenderAfterPlanChange(); }
      if(b.hasAttribute("data-df-del")){
        if(b.dataset.confirm){ S.drills[dr.id] = {deleted:true}; S.plan.sessions.forEach(s=>s.items = s.items.filter(i=>i.d!==dr.id)); save(); closeSheet(); toast("삭제했어요."); rerenderAfterPlanChange(); }
        else { b.dataset.confirm = "1"; b.textContent = "정말 삭제(다시 누르기)"; }
      }
    });
  });
}
function addToSessionPick(d){
  const dr = drill(d);
  openSheet(`‘${dr.name}’ 추가할 요일`, `<div class="lib">${WEEK.map(w=>{ const s = planSess(w), has = !!s && s.items.some(i=>i.d===d); return `<button class="libitem" data-addto="${w}" ${has?"disabled":""}><div><b>${DOW[w]}요일</b><div class="meta small muted">${s?`${esc(sessTitle(s))} · ${sessMins(s)}분`:"휴식"}</div></div><span class="small" style="font-weight:700;color:${has?"var(--muted)":"var(--rim)"}">${has?"추가됨":"+ 추가"}</span></button>`; }).join("")}</div>`, el=>{
    el.addEventListener("click", e=>{ const b = e.target.closest("[data-addto]"); if(!b) return; const w = +b.dataset.addto; setTrain(w, true).items.push({d, min:dr.min, on:true}); save(); closeSheet(); toast(`${DOW[w]}요일에 추가했어요.`); rerenderAfterPlanChange(); });
  });
}

/* ============================================================
   탭 3: 성장 (셀프 테스트 + 차트)
   ============================================================ */
function renderGrowth(){
  const v = $("v-growth");
  const lastS = S.tests.filter(t=>t.type==="shoot").slice(-1)[0];
  const lastD = S.tests.filter(t=>t.type==="dribble").slice(-1)[0];
  const rec = recommendedLevel();
  const meter = l => `<div class="lvmeter">${["b","i","a"].map(x=>`<span class="${l && "bia".indexOf(x)<="bia".indexOf(l)?"on":""}"></span>`).join("")}</div>`;
  v.innerHTML = `<div class="view">
    <div><div class="eyebrow">셀프 테스트 · 성장 기록</div><h1>내 실력은 지금 어디쯤?</h1></div>
    ${rec ? `<div class="panel" style="flex-direction:row;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><span class="small muted">테스트 기준 추천 레벨</span><h2>${LEVELS[rec]}${rec!==S.plan.level?` <span class="chip part">지금: ${LEVELS[S.plan.level]}</span>`:` <span class="chip done">내 레벨과 일치</span>`}</h2></div>${rec!==S.plan.level?`<button class="btn primary sm" data-act="apply-rec" data-l="${rec}">내 레벨 변경</button>`:""}</div>`:""}
    <div class="tests">
      <button class="tcard" data-act="test" data-t="shoot"><span class="eyebrow">슈팅 테스트</span>${lastS?`<div class="big">${lastS.score}<small>/100</small></div>${meter(lastS.level)}<span class="small muted">${LEVELS[lastS.level]} · ${md(parse(lastS.date))}</span>`:`<div class="big muted">—</div>${meter(null)}<span class="small muted">골밑·자유투·미드·3점 70개</span>`}<span class="btn sm primary" style="margin-top:4px">${lastS?"다시 테스트":"테스트 시작"}</span></button>
      <button class="tcard" data-act="test" data-t="dribble"><span class="eyebrow">드리블 테스트</span>${lastD?`<div class="big">${lastD.score}<small>/100</small></div>${meter(lastD.level)}<span class="small muted">${LEVELS[lastD.level]} · ${md(parse(lastD.date))}</span>`:`<div class="big muted">—</div>${meter(null)}<span class="small muted">파운드·크로스·콘·약손·기술</span>`}<span class="btn sm primary" style="margin-top:4px">${lastD?"다시 테스트":"테스트 시작"}</span></button>
    </div>
    <div class="panel"><div class="panel-h"><h2>테스트 점수 추이</h2><div class="legend"><span><i style="background:var(--c-shoot)"></i>슈팅</span><span><i style="background:var(--c-handle)"></i>드리블</span></div></div>${testChart()}</div>
    <div class="panel"><div class="panel-h"><h2>훈련 중 슛 성공률</h2><div class="seg" style="width:160px">${[8,12,26].map(n=>`<button class="${growthRange===n?"on":""}" data-act="range" data-n="${n}">${n}주</button>`).join("")}</div></div>${shotChart()}</div>
    <div class="panel"><h2>주간 훈련 시간</h2>${minutesChart()}</div>
    ${S.tests.length?`<div class="panel"><h2>테스트 기록</h2>${[...S.tests].reverse().slice(0,12).map((t,k)=>`<div class="rewardrow"><div><b>${t.type==="shoot"?"슈팅":"드리블"} ${t.score}점</b> <span class="chip lv">${LEVELS[t.level]}</span><div class="small muted">${t.date}</div></div><span></span><button class="btn sm ghost" data-act="del-test" data-i="${S.tests.length-1-k}">삭제</button></div>`).join("")}</div>`:""}
    <p class="src">레벨 기준은 동호인 기준의 대략적인 값이에요. 같은 장소·같은 방법으로 4~6주마다 다시 재면 추세가 정확해져요.</p>
  </div>`;
}
function lineChart(series, opt){
  const W = 340, H = opt.h||170, L = 30, R = 10, T = 12, B = 24;
  const xs = opt.xs;
  const n = xs.length; if(n===0) return "";
  const ymin = opt.ymin ?? 0, ymax = opt.ymax ?? 100;
  const X = i => L + (n===1 ? (W-L-R)/2 : i*(W-L-R)/(n-1));
  const Y = v => T + (1-(v-ymin)/(ymax-ymin))*(H-T-B);
  let g = "";
  const ticks = opt.ticks || [0,25,50,75,100];
  ticks.forEach(t=>{ g += `<line class="grid" x1="${L}" x2="${W-R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L-6}" y="${Y(t)+3}" text-anchor="end">${t}${opt.unit||""}</text>`; });
  (opt.bands||[]).forEach(b=>{ g += `<line x1="${L}" x2="${W-R}" y1="${Y(b.y)}" y2="${Y(b.y)}" stroke="${b.color}" stroke-dasharray="3 3" stroke-width="1"/><text x="${W-R}" y="${Y(b.y)-3}" text-anchor="end" style="fill:${b.color}">${b.label}</text>`; });
  const step = Math.ceil(n/6);
  xs.forEach((lb,i)=>{ if(i%step===0 || i===n-1) g += `<text x="${X(i)}" y="${H-8}" text-anchor="middle">${esc(lb)}</text>`; });
  series.forEach(s=>{
    const pts = s.pts.filter(p=>p.y!=null);
    if(!pts.length) return;
    const d = pts.map((p,k)=>`${k?"L":"M"}${X(p.i).toFixed(1)},${Y(p.y).toFixed(1)}`).join("");
    if(opt.area && pts.length>1) g += `<path d="${d}L${X(pts[pts.length-1].i)},${Y(ymin)}L${X(pts[0].i)},${Y(ymin)}Z" fill="${s.color}" opacity=".12"/>`;
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`;
    pts.forEach((p,k)=>{ const last = k===pts.length-1; g += `<circle cx="${X(p.i)}" cy="${Y(p.y)}" r="${last?4.5:3}" fill="${last?s.color:"var(--surface)"}" stroke="${s.color}" stroke-width="2"/>`; if(last) g += `<text x="${Math.min(X(p.i), W-R-4)}" y="${Y(p.y)-9}" text-anchor="middle" style="fill:${s.color};font-weight:600">${Math.round(p.y)}${opt.unit||""}</text>`; });
  });
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opt.label||"차트")}">${g}</svg></div>`;
}
function testChart(){
  if(!S.tests.length) return `<div class="empty">테스트를 하면 여기에 점수 변화가 그려져요.</div>`;
  const dates = [...new Set(S.tests.map(t=>t.date))].sort();
  const mk = (type,color,name) => ({name,color,pts:dates.map((d,i)=>{ const t = S.tests.filter(x=>x.type===type && x.date===d).slice(-1)[0]; return {i, y:t?t.score:null}; })});
  return lineChart([mk("shoot","var(--c-shoot)","슈팅"), mk("dribble","var(--c-handle)","드리블")], {xs:dates.map(d=>md(parse(d))), label:"셀프 테스트 점수 추이", bands:[{y:45,label:"중급",color:"var(--muted)"},{y:62,label:"고급",color:"var(--muted)"}]});
}
function weeksBack(n){ const out=[]; const m = mondayOf(TODAY); for(let k=n-1;k>=0;k--) out.push(addDays(m,-7*k)); return out; }
function shotChart(){
  const ws = weeksBack(growthRange);
  const pts = ws.map((w,i)=>{ const end = addDays(w,7); const t = shotTotals(d=>{ const x = parse(d); return x>=w && x<end; }); return {i, y: t.a>=5 ? t.m/t.a*100 : null, a:t.a}; });
  if(!pts.some(p=>p.y!=null)) return `<div class="empty">훈련 탭에서 슛 ‘성공 / 시도’를 적으면 주별 성공률이 그려져요.</div>`;
  const tot = shotTotals();
  return lineChart([{name:"성공률",color:"var(--c-shoot)",pts}], {xs:ws.map(md), area:true, unit:"%", label:"주별 슛 성공률"}) + `<p class="small muted">누적 ${tot.m.toLocaleString()} / ${tot.a.toLocaleString()} 성공 · 평균 ${tot.a?Math.round(tot.m/tot.a*100):0}%</p>`;
}
function minutesChart(){
  const ws = weeksBack(12);
  const vals = ws.map(w=>weekStats(w).mins);
  const target = plannedWeekMins();
  const W=340,H=150,L=30,R=10,T=12,B=24; const max = Math.max(target, ...vals, 60);
  const bw = (W-L-R)/ws.length;
  const Y = v => T + (1-v/max)*(H-T-B);
  let g = "";
  [0, Math.round(max/2), max].forEach(t=>{ g += `<line class="grid" x1="${L}" x2="${W-R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L-6}" y="${Y(t)+3}" text-anchor="end">${t}</text>`; });
  vals.forEach((v,i)=>{ const x = L+i*bw+bw*0.18, w = bw*0.64; const full = v>=target && target>0; g += `<rect x="${x}" y="${Y(v)}" width="${w}" height="${Math.max(0,Y(0)-Y(v))}" rx="3" fill="${full?"var(--good)":"var(--rim)"}" opacity="${i===vals.length-1?1:.75}"/>`; if(i%2===1 || i===vals.length-1) g += `<text x="${x+w/2}" y="${H-8}" text-anchor="middle">${md(ws[i])}</text>`; });
  g += `<line x1="${L}" x2="${W-R}" y1="${Y(target)}" y2="${Y(target)}" stroke="var(--court)" stroke-dasharray="4 3"/><text x="${W-R}" y="${Y(target)-4}" text-anchor="end" style="fill:var(--court)">목표 ${target}분</text>`;
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="주간 훈련 시간">${g}</svg></div><div class="legend"><span><i style="background:var(--good)"></i>목표 달성</span><span><i style="background:var(--rim)"></i>미달</span></div>`;
}
function openTest(type){
  if(type==="shoot"){
    openSheet("슈팅 셀프 테스트", `
      <p class="why">워밍업 후 같은 순서로 던지고 성공 개수만 적어요. 총 70개, 15~20분.</p>
      <form id="testForm" class="testform">
        ${[["form","골밑 폼 슈팅","림 앞 1~2m, 한 손 슛 10개",10],["ft","자유투","루틴대로 10개",10],["mid","미드레인지","5스팟 × 5개 = 25개",25],["three","3점","5스팟 × 5개 = 25개 (초급은 한 발 안에서도 OK)",25]].map(([k,n,h,max])=>`<div class="q"><div><b>${n}</b><span>${h}</span></div><input type="number" inputmode="numeric" min="0" max="${max}" id="t-${k}" placeholder="0~${max}" aria-label="${n} 성공 개수" required></div>`).join("")}
        <button class="btn primary block" type="submit" style="margin-top:12px">결과 보기</button>
      </form><div id="testRes"></div>`, el=>{
      $("testForm").addEventListener("submit", e=>{
        e.preventDefault();
        const g = k => clamp(parseInt($("t-"+k).value)||0, 0, k==="mid"||k==="three"?25:10);
        const raw = {form:g("form"), ft:g("ft"), mid:g("mid"), three:g("three")};
        const r = scoreShoot(raw); finishTest("shoot", raw, r);
      });
    });
  } else {
    openSheet("드리블 셀프 테스트", `
      <p class="why">휴대폰 스톱워치로 재요. 각 항목 1번씩, 10~15분.</p>
      <form id="testForm" class="testform">
        ${[["rp","오른손 파운드","30초 동안 무릎 높이 드리블 횟수"],["lp","왼손 파운드","30초 동안 무릎 높이 드리블 횟수"],["cross","크로스오버","30초 동안 좌우 크로스오버 횟수"],["cone","콘 지그재그 왕복(초)","콘 5개 2m 간격, 크로스오버로 왕복한 시간"],["weak","약한 손 레이업","약한 손 쪽 레이업 10개 중 성공"]].map(([k,n,h])=>`<div class="q"><div><b>${n}</b><span>${h}</span></div><input type="number" inputmode="decimal" min="0" step="${k==="cone"?"0.1":"1"}" id="t-${k}" aria-label="${n}" required></div>`).join("")}
        <div style="padding-top:10px"><b style="font-size:14px">고개 들고 실전 속도로 할 수 있는 기술</b><div class="checks" style="margin-top:8px">${["크로스오버","비트윈 더 레그","비하인드 백","인앤아웃","헤지테이션","스핀 무브"].map(m=>`<label class="checkrow"><input type="checkbox" data-move="${m}"> <span>${m}</span></label>`).join("")}</div></div>
        <button class="btn primary block" type="submit" style="margin-top:12px">결과 보기</button>
      </form><div id="testRes"></div>`, el=>{
      $("testForm").addEventListener("submit", e=>{
        e.preventDefault();
        const g = k => Math.max(0, parseFloat($("t-"+k).value)||0);
        const raw = {rp:g("rp"), lp:g("lp"), cross:g("cross"), cone:g("cone"), weak:clamp(g("weak"),0,10), moves:[...el.querySelectorAll("[data-move]")].filter(x=>x.checked).map(x=>x.dataset.move)};
        const r = scoreDribble(raw); finishTest("dribble", raw, r);
      });
    });
  }
}
function finishTest(type, raw, r){
  const prev = S.tests.filter(t=>t.type===type).slice(-1)[0];
  S.tests.push({date:TODAY_S, type, raw, score:r.score, level:r.level, at:Date.now()});
  save();
  const names = type==="shoot" ? {form:"골밑",ft:"자유투",mid:"미드",three:"3점"} : {pound:"파운드",cross:"크로스",cone:"콘",weak:"약손",moves:"기술"};
  const weakest = Object.entries(r.parts).sort((a,b)=>a[1]-b[1])[0];
  const tipDrill = type==="shoot" ? {form:"s_form",ft:"s_ft",mid:"s_mid",three:"s_3pt"}[weakest[0]] : {pound:"h_pound",cross:"h_basic",cone:"h_cone",weak:"f_layup",moves:"h_combo"}[weakest[0]];
  $("testRes").innerHTML = `<div class="panel" style="margin-top:12px">
    <div class="eyebrow">결과 · +30 XP</div>
    <div class="row" style="align-items:baseline"><span class="num" style="font-size:40px;font-weight:600">${r.score}</span><span class="muted">/100</span><span class="chip lv" style="font-size:14px">${LEVELS[r.level]}</span>${prev?`<span class="chip ${r.score>=prev.score?"done":"part"}">지난번 대비 ${r.score>=prev.score?"+":""}${r.score-prev.score}</span>`:""}</div>
    ${Object.entries(r.parts).map(([k,v])=>`<div class="row small"><span style="width:56px">${names[k]}</span><div class="bar"><span style="width:${Math.round(v)}%"></span></div><span class="num" style="width:36px;text-align:right">${Math.round(v)}</span></div>`).join("")}
    <p class="why">가장 약한 항목은 <b>${names[weakest[0]]}</b>이에요. 추천 훈련: <button class="btn sm" data-act="drill-info-close" data-d="${tipDrill}">${esc(drill(tipDrill)?.name||"")}</button></p>
    ${r.level!==S.plan.level?`<button class="btn primary block" data-act="apply-rec" data-l="${r.level}">내 레벨을 ${LEVELS[r.level]}으로 변경</button>`:`<p class="small muted">지금 내 레벨(${LEVELS[S.plan.level]})과 같아요.</p>`}
  </div>`;
  $("testForm").hidden = true;
  if(tab==="growth") renderGrowth(); renderHeader(); checkCelebrate();
}

/* ============================================================
   탭 4: AI 코치 (영상 분석)
   ============================================================ */
let SAMPLE = null, SAMPLE_IMG = null, aiCtl = null;
/* 아티팩트 밖: 내 API 키로 Claude를 직접 불러요. 키는 이 브라우저의 AIKEY 칸에만 저장해요. */
const AIKEY = "hoop2.apikey";
const IN_ARTIFACT = !!(window.claude && window.claude.use);
function getKey(){ if(IN_ARTIFACT) return ""; try { return localStorage.getItem(AIKEY) || ""; } catch(e) { return ""; } }
let sdkP = null;
function loadSDK(){
  return sdkP = sdkP || new Promise((ok,no)=>{
    const sc = document.createElement("script"); sc.src = "anthropic-sdk.js";
    sc.onload = ()=>ok(window.AnthropicSDK.Anthropic);
    sc.onerror = ()=>{ sdkP = null; sc.remove(); no({code:"sdk_missing"}); };
    document.body.appendChild(sc);
  });
}
const STR = {type:"string"};
const AI_SCHEMA = {type:"object", additionalProperties:false, required:["score","summary","strengths","issues","next"], properties:{
  score:{type:"integer"}, summary:STR, strengths:{type:"array", items:STR}, next:STR,
  issues:{type:"array", items:{type:"object", additionalProperties:false, required:["title","severity","evidence","fix","drill"],
    properties:{title:STR, severity:{type:"string", enum:["high","mid","low"]}, evidence:STR, fix:STR, drill:STR}}}
}};
async function askClaude(prompt, frames, signal){
  const Anthropic = await loadSDK();
  const client = new Anthropic({apiKey:getKey(), dangerouslyAllowBrowser:true});   // 키 주인이 자기 브라우저에서만 쓰는 용도
  let res;
  try{
    res = await client.beta.messages.create({
      model: S.settings.model, max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: {effort:"medium", format:{type:"json_schema", schema:AI_SCHEMA}},
      messages: [{role:"user", content:[
        ...frames.map(f=>({type:"image", source:{type:"base64", media_type:"image/jpeg", data:f.url.split(",")[1]}})),
        {type:"text", text:prompt}
      ]}]
    }, {signal});
  }catch(e){
    if(signal.aborted || e instanceof Anthropic.APIUserAbortError) throw {code:"cancelled"};
    if(e instanceof Anthropic.AuthenticationError) throw {code:"bad_key"};
    if(e instanceof Anthropic.PermissionDeniedError) throw {code:"no_permission"};
    if(e instanceof Anthropic.RateLimitError) throw {code:"api_limit"};
    if(e instanceof Anthropic.APIConnectionError) throw {code:"offline"};
    if(e instanceof Anthropic.APIError && (e.status===402 || /credit balance/i.test(e.message))) throw {code:"no_credit"};
    throw e;
  }
  if(res.stop_reason==="refusal") throw {code:"refused"};
  if(res.stop_reason==="max_tokens") throw {code:"empty_completion"};
  const text = res.content.filter(b=>b.type==="text").map(b=>b.text).join("");
  if(!text) throw {code:"empty_completion"};
  try { return JSON.parse(text); } catch(e) { throw {code:"invalid_json"}; }
}
const coach = {kind:"shot", url:null, frames:[], busy:false, result:null, checks:new Set(), error:""};
function renderCoach(){
  const v = $("v-coach");
  const K = ANALYSIS_KINDS[coach.kind];
  const own = !!getKey(), hasKey = own || !!(SAMPLE && SAMPLE_IMG); const maxF = Math.min(8, SAMPLE_IMG?.maxCount || 8);
  v.innerHTML = `<div class="view">
    <div><div class="eyebrow">AI 코치 · 영상 분석</div><h1>오늘 훈련, 찍어서 점검해요</h1><p class="why">영상을 찍고 중요한 장면을 캡처하면 ${hasKey?"Claude가 장면을 보고 문제점과 고칠 방법, 맞는 훈련을 알려줘요. "+(own?"(내 API 키로 요금이 나와요)":"(내 Claude 사용량을 써요)"):"체크리스트로 스스로 문제를 찾고 맞는 훈련을 추천받아요."}</p></div>
    <div class="panel"><h2>1. 무엇을 분석할까요?</h2>
      <div class="kinds">${Object.entries(ANALYSIS_KINDS).map(([k,x])=>`<button class="${coach.kind===k?"on":""}" data-act="kind" data-k="${k}">${esc(x.name)}<small>${esc(x.tip.split(",")[0])}</small></button>`).join("")}</div>
      <p class="small muted">촬영 팁: ${esc(K.tip)}</p></div>
    <div class="panel"><h2>2. 영상 찍기 · 고르기</h2>
      <div class="row"><label class="btn primary filebtn grow">영상 찍기<input type="file" accept="video/*" capture="environment" data-act="video-file" aria-label="영상 찍기"></label><label class="btn filebtn grow">앨범에서 고르기<input type="file" accept="video/*" data-act="video-file" aria-label="앨범에서 영상 고르기"></label></div>
      ${coach.url?`<div class="vidwrap"><video id="vid" src="${coach.url}" playsinline controls muted preload="auto"></video></div>
      <div class="row"><span class="small muted">속도</span>${[0.25,0.5,1].map(r=>`<button class="btn sm" data-act="rate" data-r="${r}">${r}×</button>`).join("")}<button class="btn sm" data-act="frame-step" data-n="-1" aria-label="한 프레임 뒤로">◀︎</button><button class="btn sm" data-act="frame-step" data-n="1" aria-label="한 프레임 앞으로">▶︎</button></div>
      <div class="row"><button class="btn dark grow" data-act="capture">이 장면 캡처 (${coach.frames.length}/${maxF})</button><button class="btn grow" data-act="auto-capture">자동 6장 캡처</button></div>`:`<p class="small muted">영상은 이 기기 밖으로 나가지 않아요. AI 분석을 누르면 캡처한 장면만 Claude로 보내요.</p>`}
      ${coach.frames.length?`<div class="frames">${coach.frames.map((f,k)=>`<div class="frame"><img src="${f.url}" alt="${k+1}번째 캡처"><em>${f.t.toFixed(1)}s</em><button data-act="del-frame" data-k="${k}" aria-label="캡처 지우기">✕</button></div>`).join("")}</div>`:""}
    </div>
    <div class="panel"><h2>3. 분석</h2>
      ${hasKey?(coach.busy?`<div class="row"><span class="spinner"></span><span class="grow small">Claude가 장면을 보는 중… 보통 20~60초 걸려요</span><button class="btn sm ghost" data-act="ai-stop">중지</button></div>`:`<button class="btn primary block" data-act="analyze" ${coach.frames.length?"":"disabled"}>Claude로 분석하기 (${coach.frames.length}장)</button>`):(IN_ARTIFACT?`<p class="small muted">지금은 AI 분석을 쓸 수 없어요.</p>`:`<div class="row"><span class="small muted grow">AI 분석을 하려면 API 키가 필요해요.</span><button class="btn sm" data-act="open-settings">설정에서 키 넣기</button></div>`)}
      <details ${hasKey?"":"open"}><summary class="small" style="cursor:pointer;font-weight:600">셀프 체크로 분석하기</summary>
        <p class="small muted" style="margin:8px 0">캡처한 장면을 보며 해당하는 것을 고르세요.</p>
        <div class="checks">${K.checks.map((c,k)=>`<button class="checkrow${coach.checks.has(k)?" on":""}" data-act="chk" data-k="${k}"><span class="bx">${coach.checks.has(k)?CHECK_SVG:""}</span><span>${esc(c.t)}</span></button>`).join("")}</div>
        <button class="btn block" style="margin-top:8px" data-act="self-analyze" ${coach.checks.size?"":"disabled"}>체크 결과 보기</button>
      </details>
      ${coach.error?`<div class="callout warn">${esc(coach.error)}</div>`:""}
      ${coach.result?resultHTML(coach.result):""}
    </div>
    ${S.analyses.length?`<div class="panel"><h2>분석 기록</h2>${[...S.analyses].reverse().slice(0,10).map((a,k)=>`<button class="libitem" data-act="show-analysis" data-i="${S.analyses.length-1-k}"><div style="min-width:0"><b>${esc(ANALYSIS_KINDS[a.kind]?.name||a.kind)}${a.score!=null?` · ${a.score}점`:""}</b><div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${a.date} · ${a.source==="ai"?"AI":"셀프 체크"} · ${esc(a.summary||"")}</div></div>${a.thumb?`<img src="${a.thumb}" alt="" style="width:44px;height:44px;object-fit:cover;border-radius:8px">`:""}</button>`).join("")}</div>`:""}
  </div>`;
}
function resultHTML(r){
  const sevColor = {high:"var(--bad)",mid:"var(--warn)",low:"var(--court)"};
  const sevName = {high:"꼭 고치기",mid:"고치면 좋음",low:"참고"};
  return `<div class="result">
    <div class="row" style="align-items:baseline">${r.score!=null?`<span class="num" style="font-size:32px;font-weight:600">${r.score}</span><span class="muted">/100</span>`:""}<span class="chip ${r.source==="ai"?"lv":""}">${r.source==="ai"?"AI 분석":"셀프 체크"}</span></div>
    ${r.summary?`<p style="margin:0">${esc(r.summary)}</p>`:""}
    ${(r.strengths||[]).length?`<div class="callout" style="border-color:var(--good)"><b>잘하고 있는 점</b><br>${r.strengths.map(esc).join("<br>")}</div>`:""}
    ${(r.issues||[]).map(is=>`<div class="issue"><span class="sev" style="color:${sevColor[is.severity]||"var(--warn)"}">${sevName[is.severity]||"고치면 좋음"}</span><b>${esc(is.title)}</b>${is.evidence?`<span class="small muted">${esc(is.evidence)}</span>`:""}<span class="small">${esc(is.fix||"")}</span>${is.drill && drill(is.drill)?`<div class="row"><button class="btn sm" data-act="drill-info" data-d="${is.drill}">추천: ${esc(drill(is.drill).name)}</button><button class="btn sm ghost" data-act="add-to-session-pick" data-d="${is.drill}">플랜에 추가</button></div>`:""}</div>`).join("")}
    ${r.next?`<div class="callout"><b>다음 촬영 때 볼 것</b><br>${esc(r.next)}</div>`:""}
  </div>`;
}
async function grabFrame(video){
  const w = 480, h = Math.round(video.videoHeight/video.videoWidth*w) || 640;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  c.getContext("2d").drawImage(video,0,0,w,h);
  return {url:c.toDataURL("image/jpeg",0.72), t:video.currentTime};
}
function seekTo(video,t){ return new Promise(res=>{ const on = ()=>{ video.removeEventListener("seeked",on); setTimeout(res,60); }; video.addEventListener("seeked",on); video.currentTime = t; }); }
async function autoCapture(){
  const v = $("vid"); if(!v || !v.duration || !isFinite(v.duration)){ toast("영상을 불러오는 중이에요. 잠시 후 다시 눌러 주세요."); return; }
  v.pause(); coach.frames = [];
  const n = Math.min(6, SAMPLE_IMG?.maxCount || 6); for(let k=0;k<n;k++){ await seekTo(v, v.duration*(k+0.5)/n); coach.frames.push(await grabFrame(v)); }
  renderCoach();
}
function dataURLtoBlob(u){ const [h,b] = u.split(","); const bin = atob(b); const a = new Uint8Array(bin.length); for(let i=0;i<bin.length;i++) a[i] = bin.charCodeAt(i); return new Blob([a], {type:(h.match(/data:(.*?);/)||[])[1]||"image/jpeg"}); }
async function analyzeAI(){
  const own = !!getKey();
  if(!coach.frames.length || coach.busy || !(own || SAMPLE)) return;
  coach.busy = true; coach.error = ""; coach.result = null; renderCoach();
  const K = ANALYSIS_KINDS[coach.kind];
  const drillIds = allDrills().map(d=>`${d.id}: ${d.name} (${CATS[d.cat]?.name})`).join("\n");
  const prompt = `당신은 친절하지만 정확한 농구 스킬 트레이너입니다. 첨부한 ${coach.frames.length}장의 사진은 사용자가 '${K.name}' 연습을 찍은 영상에서 시간 순서대로 캡처한 장면입니다(${coach.frames.map((f,k)=>`${k+1}번=${f.t.toFixed(1)}초`).join(", ")}).
사용자 레벨: ${LEVELS[S.plan.level]}.
점검 기준 예시: ${K.checks.map(c=>c.t).join(" / ")}.
사진에서 실제로 보이는 것만 근거로 판단하고, 보이지 않으면 추측하지 말고 그렇다고 말하세요. 한국어로 답하세요.
아래 형태의 JSON 하나만 답하세요:
{"score": 0~100 정수(자세 완성도), "summary": "한두 문장 총평", "strengths": ["잘하는 점"], "issues": [{"title":"문제", "severity":"high|mid|low", "evidence":"몇 번 장면에서 무엇이 보이는지", "fix":"구체적인 교정 방법", "drill":"아래 목록의 훈련 id 중 하나"}], "next":"다음 촬영 때 확인할 점"}
issues는 중요한 순서로 최대 4개. 훈련 id 목록:
${drillIds}`;
  aiCtl = new AbortController();
  try{
    const r = own ? await askClaude(prompt, coach.frames, aiCtl.signal)
      : await SAMPLE.json(prompt, {images: coach.frames.map(f=>dataURLtoBlob(f.url)), signal: aiCtl.signal});
    if(!r || typeof r !== "object") throw {code:"invalid_json"};
    r.source = "ai"; r.score = Number.isFinite(+r.score) ? Math.round(+r.score) : null;
    r.strengths = Array.isArray(r.strengths) ? r.strengths.map(String) : [];
    r.issues = (Array.isArray(r.issues)?r.issues:[]).slice(0,4).map(i=>({title:String(i.title||""), severity:i.severity, evidence:String(i.evidence||""), fix:String(i.fix||""), drill: drill(i.drill) ? i.drill : null}));
    storeAnalysis(r);
  }catch(e){
    const msg = {
      cancelled:"", bad_key:"API 키가 맞지 않아요. 설정에서 키를 다시 넣어 주세요.",
      no_permission:"이 API 키로는 AI 분석을 쓸 수 없어요. Claude Console에서 키 권한을 확인해 주세요.",
      api_limit:"요청이 많거나 API 사용 한도에 닿았어요. 잠시 뒤 다시 눌러 주세요.",
      no_credit:"API 크레딧이 부족해요. Claude Console에서 충전한 뒤 다시 눌러 주세요.",
      offline:"Claude에 연결하지 못했어요. 인터넷을 확인해 주세요.", sdk_missing:"anthropic-sdk.js 파일을 불러오지 못했어요. 파일이 있는지 확인해 주세요.",
      not_granted:"Claude 사용을 허용하지 않아서 AI 분석을 할 수 없어요. 셀프 체크로 분석해 보세요.",
      sampling_disabled:"이 계정에서는 AI 분석을 쓸 수 없어요. 셀프 체크로 분석해 보세요.",
      rate_limited:"요청이 많거나 Claude 사용 한도에 닿았어요. 잠시 뒤 다시 눌러 주세요.",
      image_rejected:"캡처 이미지를 보낼 수 없어요. 장면을 다시 캡처해 주세요.",
      images_unavailable:"이 화면에서는 이미지를 보낼 수 없어요. 셀프 체크로 분석해 보세요.",
      invalid_json:"AI 답을 읽지 못했어요. 다시 눌러 주세요.", refused:"이 장면으로는 분석할 수 없다고 해요. 다른 장면을 캡처해 보세요.",
      session_expired:"Claude에 다시 로그인해 주세요.", empty_completion:"답이 비어 있어요. 캡처 수를 줄여 다시 시도해 주세요."
    }[e && e.code];
    coach.error = msg === undefined ? "분석이 중간에 끊겼어요. 다시 눌러 주세요." : msg;
    if(e && (e.code==="not_granted" || e.code==="sampling_disabled" || e.code==="images_unavailable")) SAMPLE_IMG = null;
  }
  coach.busy = false; aiCtl = null; renderCoach();
}
function selfAnalyze(){
  const K = ANALYSIS_KINDS[coach.kind];
  const picked = [...coach.checks].map(k=>K.checks[k]);
  const r = {source:"self", score: Math.round(100 - picked.length/K.checks.length*60), summary:`체크한 문제 ${picked.length}개. 가장 위의 것부터 하나씩 고쳐요.`,
    issues: picked.map((c,k)=>({title:c.t, severity:k===0?"high":"mid", fix:c.fix, drill:c.d})), next:"같은 각도로 다시 찍어 같은 항목이 사라졌는지 확인하세요."};
  storeAnalysis(r);
  renderCoach();
}
function storeAnalysis(r){
  coach.result = r;
  S.analyses.push({date:TODAY_S, kind:coach.kind, source:r.source, score:r.score, summary:r.summary, strengths:r.strengths||[], issues:r.issues, next:r.next, thumb: coach.frames[0] ? coach.frames[0].url : null});
  if(S.analyses.length>40) S.analyses.shift();
  const last = S.analyses[S.analyses.length-1];
  if(last.thumb) makeThumb(last.thumb).then(t=>{ last.thumb = t; save(); });
  save(); renderHeader(); checkCelebrate();
}
async function makeThumb(url){ return new Promise(res=>{ const im = new Image(); im.onload = ()=>{ const c = document.createElement("canvas"); c.width = 96; c.height = Math.round(im.height/im.width*96); c.getContext("2d").drawImage(im,0,0,c.width,c.height); res(c.toDataURL("image/jpeg",0.6)); }; im.onerror = ()=>res(null); im.src = url; }); }

/* ============================================================
   탭 5: 보상
   ============================================================ */
function renderRewards(){
  const v = $("v-rewards");
  const X = computeXP(), coins = X.xp - spentCoins();
  const ri = rankOf(X.xp), cur = RANKS[ri], nxt = RANKS[ri+1];
  const prog = nxt ? (X.xp-cur[0])/(nxt[0]-cur[0]) : 1;
  const badges = badgeList();
  v.innerHTML = `<div class="view">
    <div><div class="eyebrow">보상</div><h1>쌓은 만큼 보여요</h1></div>
    <div class="rank"><div class="medal">${ri+1}</div><div style="min-width:0"><span class="small muted">현재 등급</span><b>${cur[1]}</b><div class="bar" style="margin:8px 0 4px"><span style="width:${Math.round(prog*100)}%"></span></div><span class="small muted num">${X.xp.toLocaleString()} XP${nxt?` · ${nxt[1]}까지 ${(nxt[0]-X.xp).toLocaleString()} XP`:" · 최고 등급"}</span></div></div>
    <div class="stats"><div class="stat"><b>${coins.toLocaleString()}</b><span>쓸 수 있는 코인</span></div><div class="stat"><b>${perfectStreak()}</b><span>퍼펙트 위크 연속</span></div><div class="stat"><b>${badges.filter(b=>b.got).length}/${badges.length}</b><span>배지</span></div></div>
    <div class="panel"><div class="panel-h"><h2>나만의 보상</h2><span class="small muted">코인 = 모은 XP − 쓴 코인</span></div>
      ${S.rewards.map(r=>`<div class="rewardrow"><div style="min-width:0"><b>${esc(r.name)}</b><div class="small muted num">${r.cost.toLocaleString()} 코인</div></div><button class="btn sm ${coins>=r.cost?"primary":""}" data-act="redeem" data-id="${r.id}" ${coins>=r.cost?"":"disabled"}>${coins>=r.cost?"받기":`${(r.cost-coins).toLocaleString()} 남음`}</button><button class="btn sm ghost xbtn" data-act="del-reward" data-id="${r.id}" aria-label="보상 삭제">✕</button></div>`).join("") || `<p class="why">보상을 추가해 보세요.</p>`}
      <form id="rewardForm" class="row"><input type="text" id="rw-name" placeholder="보상 이름 (예: 치킨)" class="grow" style="flex:1 1 150px" maxlength="40" required aria-label="보상 이름"><input type="number" id="rw-cost" placeholder="코인" min="10" step="10" style="width:90px" required aria-label="필요 코인"><button class="btn" type="submit">추가</button></form>
      ${S.redeemed.length?`<details><summary class="small" style="cursor:pointer">받은 보상 ${S.redeemed.length}개</summary>${[...S.redeemed].reverse().map(r=>`<div class="small muted" style="padding:4px 0">${r.date} · ${esc(r.name)} (−${r.cost})</div>`).join("")}</details>`:""}
    </div>
    <div class="panel"><h2>배지</h2><div class="badges">${badges.map(b=>`<div class="badge${b.got?" got":""}"><div class="bi">${esc(b.g)}</div><b>${esc(b.n)}</b><span>${esc(b.d)}</span></div>`).join("")}</div></div>
    <div class="panel"><h2>XP 얻는 법</h2><ul class="xprules"><li>훈련 1분 = 1 XP</li><li>세션 전부 완료 +20</li><li>한 주 계획 전부 완료(퍼펙트 위크) +50</li><li>피드백 메모 +5</li><li>셀프 테스트 +30 · 영상 분석 +15</li></ul>
    <p class="small muted">등급: ${RANKS.map(r=>`${r[1]} ${r[0]}`).join(" · ")}</p></div>
  </div>`;
}
function checkCelebrate(){
  const X = computeXP(); const ri = rankOf(X.xp);
  const got = badgeList().filter(b=>b.got).map(b=>b.id);
  const newB = got.filter(id=>!S.seen.badges.includes(id));
  const rankUp = ri > (S.seen.rank||0);
  if(!newB.length && !rankUp) return;
  S.seen.badges = got; S.seen.rank = ri; save();
  const bl = badgeList().filter(b=>newB.includes(b.id));
  const el = document.createElement("div"); el.className = "celebrate";
  el.innerHTML = `<canvas id="confetti"></canvas><div class="card"><div class="medal">${rankUp?ri+1:esc(bl[0]?.g||"★")}</div><div class="eyebrow">${rankUp?"등급 상승":"새 배지"}</div><h1>${rankUp?esc(RANKS[ri][1]):esc(bl.map(b=>b.n).join(", "))}</h1><p class="why">${rankUp?`${X.xp.toLocaleString()} XP 달성!`:esc(bl.map(b=>b.d).join(" · "))}</p><button class="btn primary" data-act="close-celebrate">좋아요</button></div>`;
  $("hoopv").appendChild(el);
  confetti($("confetti"));
}
function confetti(c){
  if(matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const ctx = c.getContext("2d"); c.width = innerWidth; c.height = innerHeight;
  const cols = ["#e8743b","#d9a521","#213a5a","#2b7a4c","#7b3fa0"];
  const ps = Array.from({length:120},()=>({x:Math.random()*c.width, y:-20-Math.random()*c.height*0.5, vx:(Math.random()-.5)*3, vy:2+Math.random()*3, r:Math.random()*6.28, s:4+Math.random()*5, c:cols[Math.floor(Math.random()*cols.length)]}));
  let f = 0; (function loop(){ if(!c.isConnected || f++>240) return; ctx.clearRect(0,0,c.width,c.height); ps.forEach(p=>{ p.x+=p.vx; p.y+=p.vy; p.r+=0.1; ctx.save(); ctx.translate(p.x,p.y); ctx.rotate(p.r); ctx.fillStyle=p.c; ctx.fillRect(-p.s/2,-p.s/4,p.s,p.s/2); ctx.restore(); }); requestAnimationFrame(loop); })();
}

/* ============================================================
   설정
   ============================================================ */
/* 백업 파일을 만들고 읽는 일은 index.html의 plannerBackup이 맡고, 여기서는 Hoop 기록만 주고받아요 */
const isObj = x => !!x && typeof x==="object" && !Array.isArray(x);
window.hoopBackup = {
  get(){ return clone(S); },
  valid(d){
    return isObj(d) && (d.plan==null || (isObj(d.plan) && Array.isArray(d.plan.sessions) && d.plan.sessions.every(s=>isObj(s) && Array.isArray(s.items)))) &&
      ["logs","drills","settings","seen"].every(k=>d[k]==null || isObj(d[k])) && Object.values(d.logs||{}).every(l=>isObj(l) && (l.legacy || isObj(l.items))) &&
      ["tests","analyses","rewards","redeemed"].every(k=>d[k]==null || Array.isArray(d[k]));
  },
  set(d){
    stopTimer(); closeSheet();
    const base = defaultState(); S = Object.assign({}, base);
    for(const [k,v] of Object.entries(clone(d))) if(v!=null) S[k] = v;
    S.settings = Object.assign(base.settings, S.settings); delete S.settings.apiKey;
    S.seen = Object.assign({rank:0,badges:[]}, S.seen);
    fixPlan();
    for(const L of Object.values(S.logs)) if(!L.legacy) L.mins = L.mins || {};
    saveNow(); renderAll();
  },
  /* 계정 연동(sync.js): 화면을 닫지 않고 기록만 바꿔요. 적는 중이거나 창·타이머가 열려 있으면 busy */
  sync(d){
    S = Object.assign(defaultState(), d); S.settings = Object.assign(defaultState().settings, S.settings); delete S.settings.apiKey;
    fixPlan();
    for(const L of Object.values(S.logs)) if(!L.legacy) L.mins = L.mins || {};
    saveLocalNow(); const y = window.scrollY; renderAll(); if(!HV.hidden) window.scrollTo(0,y);
  },
  busy(){ return !!timer || !!$("scrim") || coach.busy || (HV.contains(document.activeElement) && document.activeElement.matches("input,textarea,select")); },
  status(){ if(!DB) setSync("local"); }
};
function openSettings(){
  openSheet("설정", `
    <div class="panel"><h2>저장</h2>
      <p class="why">${DB ? "기록은 내 Claude 계정에 저장돼요. 폰·PC 어디서 열어도 같은 기록이 보이고, 나만 볼 수 있어요." : window.vsync?.on() ? "기록은 로그인한 계정에 저장돼요. 백업을 불러오거나 초기화하면 같은 계정의 다른 기기에도 적용돼요." : "지금은 이 브라우저에만 저장돼요. 가끔 아래에서 백업 파일을 만들어 두세요."}</p>
    </div>
    <div class="panel"><h2>백업</h2>
      <p class="why">계획표와 Hoop 기록을 파일 하나로 보관해요. 예전 Hoop!.ver2 백업 파일도 불러올 수 있어요.</p>
      <div class="row"><button class="btn grow" data-set="export">백업 파일 저장</button><button class="btn grow" data-set="copy">백업 내용 복사</button><label class="btn grow filebtn">백업 불러오기<input type="file" accept="application/json,.json" id="importFile"></label></div>
      <div class="small" id="bk-msg" aria-live="polite"></div>
    </div>
    ${IN_ARTIFACT?"":`<div class="panel"><h2>AI 코치</h2>
      <p class="why">Claude Console(platform.claude.com)에서 만든 API 키를 넣으면 AI 분석을 쓸 수 있어요. 분석할 때마다 요금이 나와요. 키는 이 브라우저에만 저장되고 백업 파일에는 들어가지 않아요. 여럿이 쓰는 컴퓨터에는 넣지 마세요.</p>
      <form id="keyForm" class="row"><input type="password" id="apiKey" autocomplete="off" spellcheck="false" placeholder="${getKey()?"키가 저장돼 있어요":"sk-ant-…"}" aria-label="API 키" style="flex:1 1 180px;width:auto"><button class="btn" type="submit">저장</button>${getKey()?`<button class="btn ghost" type="button" data-set="key-del">키 지우기</button>`:""}</form>
      <div class="small muted" id="key-msg" aria-live="polite"></div>
    </div>`}
    <div class="panel"><h2>출처</h2><p class="small muted">드릴과 영상: BALLKICKZ(youtube.com/@BALLKICKZofficial) — 필 핸디 시리즈, 더 워크아웃, 원 드리블 풀업, 플로터, 코너 3점 드릴 등. 주간 구조: The Hoop Sage “Most Hoopers Train Wrong Every Week”. 영상은 유튜브에서 열리며 저작권은 각 채널에 있어요.</p></div>
    <div class="panel"><h2>초기화</h2><p class="why">모든 훈련 기록·플랜·보상을 지워요. 방학 계획표는 그대로예요. 되돌릴 수 없어요.</p><button class="btn danger" data-set="reset">모든 Hoop 데이터 지우기</button></div>
    <p class="small muted" id="set-msg" aria-live="polite"></p>`, el=>{
    el.addEventListener("click", async e=>{
      const b = e.target.closest("[data-set]"); if(!b) return;
      const a = b.dataset.set;
      if(a==="export") plannerBackup.save($("bk-msg"));
      if(a==="key-del"){ try{ localStorage.removeItem(AIKEY); }catch(err){} closeSheet(); toast("API 키를 지웠어요."); if(tab==="coach") renderCoach(); }
      if(a==="copy"){ try{ await navigator.clipboard.writeText(plannerBackup.json()); $("bk-msg").textContent = "백업 내용을 복사했어요. 메모장 등에 붙여 넣어 두세요."; }catch(err){ $("bk-msg").textContent = "복사가 막혀 있어요. ‘백업 파일 저장’을 써 주세요."; } }
      if(a==="reset"){
        if(b.dataset.confirm){ S = defaultState(); S.migratedV1 = true; S.plan = emptyPlan("b"); saveNow(); closeSheet(); toast("초기화했어요."); renderAll(); }
        else { b.dataset.confirm = "1"; b.textContent = "정말 지우기 (다시 누르기)"; }
      }
    });
    $("importFile").addEventListener("change", e=>{
      const f = e.target.files[0]; e.target.value = "";
      if(f) plannerBackup.open(f, $("bk-msg"), ()=>toast("백업을 불러왔어요."));
    });
    $("keyForm")?.addEventListener("submit", e=>{
      e.preventDefault();
      const k = $("apiKey").value.trim();
      if(!k.startsWith("sk-ant-")){ $("key-msg").textContent = "키는 sk-ant- 로 시작해요. 다시 확인해 주세요."; return; }
      try{ localStorage.setItem(AIKEY, k); }catch(err){ $("key-msg").textContent = "이 브라우저에 저장할 수 없어요."; return; }
      closeSheet(); toast("API 키를 저장했어요."); if(tab==="coach") renderCoach();
    });
  });
}

/* ============================================================
   렌더 / 이벤트 (모든 이벤트는 Hoop 화면 안에서만 반응)
   ============================================================ */
const HV = $("hoopv");
function renderAll(){
  renderHeader();
  ["today","plan","growth","coach","rewards"].forEach(t=>$("v-"+t).hidden = t!==tab);
  document.querySelectorAll("nav.tabs button").forEach(b=>b.classList.toggle("on", b.dataset.tab===tab));
  document.querySelector("nav.tabs .in").style.setProperty("--i", ["today","plan","growth","coach","rewards"].indexOf(tab));
  ({today:renderToday, plan:renderPlan, growth:renderGrowth, coach:renderCoach, rewards:renderRewards})[tab]();
  try{ window.dispatchEvent(new Event("hoopdata")); }catch(e){}
}
function goTab(t){
  tab = t; window.scrollTo(0,0); renderAll();
  const v = $("v-"+t); clearTimeout(v._e); v.classList.remove("enter"); void v.offsetWidth; v.classList.add("enter"); v._e = setTimeout(()=>v.classList.remove("enter"), 1200);
  try{ history.replaceState(null,"","#"+t); }catch(e){} }

HV.addEventListener("click", async e=>{
  const b = e.target.closest("[data-act]"); if(!b) return;
  const a = b.dataset.act, d = b.dataset;
  switch(a){
    case "close-sheet": closeSheet(); break;
    case "close-celebrate": b.closest(".celebrate").remove(); break;
    case "goto": closeSheet(); goTab(d.tab); break;
    case "open-setup": openSetup(); break;
    case "open-settings": openSettings(); break;
    case "dismiss-welcome": S.onboarded = true; save(); renderToday(); break;
    case "sel-day": { const r = d.date>=sel; sel = d.date; renderToday(); play($("dayView"), r?"swapR":"swapL"); break; }
    case "week": weekMon = addDays(weekMon, 7*(+d.n)); sel = ymd(weekMon); if(ymd(mondayOf(TODAY))===ymd(weekMon)) sel = TODAY_S; renderToday(); play(document.querySelector("#v-today .days"), +d.n>0?"swapR":"swapL"); play($("dayView"), "swap"); break;
    case "toggle-drill": {
      const L = logFor(sel,true); const it = L.items[d.d] = L.items[d.d]||{}; it.done = !it.done; if(it.done){ L.skipped = false; const s = viewSess(sel); const x = s?.items.find(i=>i.d===d.d); if(x) L.mins[d.d] = x.min; }
      touchLog(); afterLogChange();
      if(it.done) play(document.querySelector(`#v-today .check[data-d="${CSS.escape(d.d)}"]`), "pop");
      const st = dayStats(sel); if(st.status==="done" && it.done) toast(`세션 완료! +${st.mins+20} XP`); break; }
    case "scale": { const L = logFor(sel,true); const k = d.scale; L[k] = String(L[k])===d.v ? null : +d.v; b.parentElement.querySelectorAll("button").forEach(x=>{ const on = String(L[k])===x.dataset.v; x.classList.toggle("on",on); x.setAttribute("aria-checked",on); }); touchLog(); break; }
    case "all-done": { const s = viewSess(sel); if(!s) break; const L = logFor(sel,true); s.items.filter(i=>i.on).forEach(i=>{ L.items[i.d] = Object.assign(L.items[i.d]||{}, {done:true}); L.mins[i.d] = i.min; }); L.skipped = false; touchLog(); afterLogChange(); toast(`세션 완료! +${dayStats(sel).mins+20} XP`); break; }
    case "skip": { const L = logFor(sel,true); L.skipped = !L.skipped; if(L.skipped) Object.values(L.items).forEach(it=>it.done=false); touchLog(); afterLogChange(); break; }
    case "timer": startTimer(d.d, +d.min); break;
    case "timer-stop": stopTimer(); break;
    case "timer-pause": if(timer){ if(timer.paused!=null){ timer.end = Date.now()+timer.paused; timer.paused = null; } else timer.paused = Math.max(0,timer.end-Date.now()); tick(); } break;
    case "drill-info": drillInfo(d.d); break;
    case "drill-info-close": drillInfo(d.d); break;
    case "edit-drill": editDrill(d.d); break;
    case "new-drill": editDrill(null); break;
    case "add-to-session-pick": addToSessionPick(d.d); break;
    case "plan-day": openDay(+d.dow); break;
    case "day-on": { const s = setTrain(planDow, !planSess(planDow)); planEdit = false; recType = null; rerenderPlan(); document.querySelector("[data-act=day-on]").focus({preventScroll:true}); toast(`${DOW[planDow]}요일: ${s?"훈련하는 날":"쉬는 날"}`); break; }
    case "sess-edit": planEdit = !planEdit; planOpen = -1; rerenderPlan(); document.querySelector(".edbtn").focus({preventScroll:true}); break;
    case "sess-copy": copyDay(planSess(planDow)); break;
    case "rec-lv": recLv = d.l; recType = recType || bestType(planDow, recLv); rerenderPlan(); break;
    case "rec-type": recType = d.t; rerenderPlan(); break;
    case "rec-add": { const s = planSess(planDow); recType = recType || bestType(planDow, recLv||S.plan.level); const k = s.items.findIndex(i=>i.d===d.d), y = b.getBoundingClientRect().top;
      if(k>=0) s.items.splice(k,1); else s.items.push({d:d.d, min:+d.min, on:true}); save(); rerenderPlan();
      const n = document.querySelector(`.rec [data-act=rec-add][data-d="${CSS.escape(d.d)}"]`); window.scrollBy({top:n.getBoundingClientRect().top-y, behavior:"instant"}); n.focus({preventScroll:true}); break; }
    case "bulk-del": bulkDel(d.all ? WEEK : [planDow]); break;
    case "plan-sub": planEdit = false; recType = null; planSub = d.s; renderPlan(); play($("planBody"), d.s==="plan"?"swapL":"swapR"); break;
    case "lib-cat": libCat = d.c; renderPlan(); break;
    case "add-item": pickDrillFor(planSess(planDow).id); break;
    case "item-open": planOpen = planOpen===+d.k ? -1 : +d.k; rerenderPlan(); document.querySelector(`.mb[data-k="${d.k}"]`)?.focus({preventScroll:true}); break;
    case "item-on": { const s = planSess(planDow); const it = s.items[+d.k]; it.on = !it.on; save(); rerenderPlan(); break; }
    case "item-min": { const s = planSess(planDow); const it = s.items[+d.k]; it.min = clamp(it.min + (+d.n), 5, 120); save(); rerenderPlan(); break; }
    case "item-move": { const s = planSess(planDow); const k = +d.k, j = k + (+d.n); if(j<0||j>=s.items.length) break; [s.items[k], s.items[j]] = [s.items[j], s.items[k]]; planOpen = j; save(); rerenderPlan(); break; }
    case "item-del": { const s = planSess(planDow), before = clone(S.plan), it = s.items.splice(+d.k,1)[0]; planOpen = -1; if(!s.items.length){ s.title = s.why = ""; planEdit = false; } save(); rerenderPlan();
      toast(`‘${drill(it.d)?.name||"훈련"}’ 삭제`, ()=>{ S.plan = before; save(); rerenderAfterPlanChange(); }); break; }
    case "sess-rename": {
      const s = planSess(planDow);
      openSheet("이름 변경", `<form id="sessForm" style="display:flex;flex-direction:column;gap:12px"><label class="f">이름<input type="text" id="sf-title" maxlength="30" value="${esc(s.title)}" placeholder="${esc(sessTitle({...s,title:""}))}"></label><label class="f">설명<textarea id="sf-why" rows="3">${esc(s.why||"")}</textarea></label><button class="btn primary" type="submit">저장</button></form>`, ()=>{
        $("sessForm").addEventListener("submit", ev=>{ ev.preventDefault(); s.title = $("sf-title").value.trim(); s.why = $("sf-why").value.trim(); save(); closeSheet(); rerenderPlan(); });
      }); break; }
    case "apply-rec": { closeSheet(); setLevel(d.l); toast(`추천 훈련이 ${LEVELS[d.l]}에 맞춰져요.`); renderAll(); break; }
    case "test": openTest(d.t); break;
    case "del-test": S.tests.splice(+d.i,1); save(); renderGrowth(); renderHeader(); break;
    case "range": growthRange = +d.n; renderGrowth(); break;
    case "kind": coach.kind = d.k; coach.checks = new Set(); coach.result = null; renderCoach(); break;
    case "rate": { const v = $("vid"); if(v){ v.playbackRate = +d.r; v.play().catch(()=>{}); } break; }
    case "frame-step": { const v = $("vid"); if(v){ v.pause(); v.currentTime = clamp(v.currentTime + (+d.n)/30, 0, v.duration||0); } break; }
    case "capture": { const v = $("vid"); if(!v || !v.videoWidth){ toast("영상이 아직 준비되지 않았어요."); break; } { const mx = Math.min(8, SAMPLE_IMG?.maxCount || 8); if(coach.frames.length>=mx){ toast(`최대 ${mx}장까지 캡처할 수 있어요.`); break; } } v.pause(); coach.frames.push(await grabFrame(v)); const t = v.currentTime; renderCoach(); const nv = $("vid"); if(nv) nv.addEventListener("loadeddata", ()=>{ nv.currentTime = t; }, {once:true}); break; }
    case "auto-capture": autoCapture(); break;
    case "del-frame": coach.frames.splice(+d.k,1); renderCoach(); break;
    case "chk": { const k = +d.k; coach.checks.has(k) ? coach.checks.delete(k) : coach.checks.add(k); renderCoach(); break; }
    case "analyze": analyzeAI(); break;
    case "ai-stop": aiCtl?.abort(); break;
    case "self-analyze": selfAnalyze(); break;
    case "show-analysis": { const r = S.analyses[+d.i]; openSheet(`${ANALYSIS_KINDS[r.kind]?.name||""} 분석 · ${r.date}`, (r.thumb?`<img src="${r.thumb}" alt="" style="border-radius:12px;max-height:240px;object-fit:contain">`:"") + resultHTML(r)); break; }
    case "redeem": {
      const r = S.rewards.find(x=>x.id===d.id); const coins = computeXP().xp - spentCoins();
      if(r && coins>=r.cost){ S.redeemed.push({id:r.id, name:r.name, cost:r.cost, date:TODAY_S}); save(); renderRewards(); toast(`‘${r.name}’ 받기! 스스로에게 선물하세요.`); }
      break; }
    case "del-reward": S.rewards = S.rewards.filter(x=>x.id!==d.id); save(); renderRewards(); break;
  }
});
HV.addEventListener("input", e=>{
  const t = e.target;
  if(t.id==="memo"){ logFor(sel,true).memo = t.value.slice(0,1000); touchLog(); return; }
  if(t.id==="libQ"){ libQ = t.value; const pos = t.selectionStart; renderPlan(); const i = $("libQ"); i.focus(); i.setSelectionRange(pos,pos); return; }
  if(t.dataset.log){
    const L = logFor(sel,true); const it = L.items[t.dataset.log] = L.items[t.dataset.log]||{};
    const k = t.dataset.k; const n = k==="t" ? parseFloat(t.value) : parseInt(t.value,10);
    it[k] = isNaN(n) ? null : Math.max(0,n);
    if(k==="m"||k==="a"){ $("pct-"+t.dataset.log).textContent = it.a>0 ? Math.round(Math.min(it.m||0,it.a)/it.a*100)+"%" : "–"; }
    touchLog();
  }
});
HV.addEventListener("change", e=>{
  const t = e.target;
  if(t.dataset.act==="video-file"){
    const f = t.files[0]; if(!f) return;
    if(coach.url) URL.revokeObjectURL(coach.url);
    coach.url = URL.createObjectURL(f); coach.frames = []; coach.result = null; coach.error = "";
    renderCoach();
  }
  if(t.id==="memo"){ renderHeader(); checkCelebrate(); }
});
HV.addEventListener("submit", e=>{
  if(e.target.id==="rewardForm"){
    e.preventDefault();
    const name = $("rw-name").value.trim(), cost = parseInt($("rw-cost").value,10);
    if(!name || !(cost>0)) return;
    S.rewards.push({id:uid("r"), name, cost}); save(); renderRewards();
  }
});
document.querySelector("nav.tabs").addEventListener("click", e=>{ const b = e.target.closest("[data-tab]"); if(b) goTab(b.dataset.tab); });
$("lvPill").addEventListener("click", openSetup);
$("xpPill").addEventListener("click", ()=>goTab("rewards"));
$("setBtn").addEventListener("click", openSettings);
document.addEventListener("keydown", e=>{ if(e.key==="Escape" && !HV.hidden) closeSheet(); });

/* 시작 */
const h = (location.hash||"").slice(1);
if(["today","plan","growth","coach","rewards"].includes(h)) tab = h;
if(!S.seen.badges.length && !S._init){ S.seen.badges = badgeList().filter(b=>b.got).map(b=>b.id); S.seen.rank = rankOf(computeXP().xp); }
renderAll();
try { localStorage.setItem(KEY, JSON.stringify(S)); } catch(e) {}

connectAccount();
if(window.claude && window.claude.use){
  claude.use("sample").then(sm=>{ SAMPLE = sm; if(!sm) return; return sm.limits().then(l=>{ SAMPLE_IMG = l.images || null; if(tab==="coach") renderCoach(); }); }).catch(()=>{});
}
window.hoopGoTab = goTab;
window.hoopCloseSheet = closeSheet;
/* 홈 화면 카드용: 오늘(쉬는 날이면 다음) 세션 요약 */
window.hoopToday = function(){
  const pick = s => s.items.filter(i=>i.on && drill(i.d));
  const s = viewSess(TODAY_S), L = S.logs[TODAY_S];
  let today = {rest:true, none:!S.plan.sessions.some(x=>liveItems(x).length)};
  if(pick(s||{items:[]}).length){
    const st = dayStats(TODAY_S) || {mins:0,total:sessMins(s),status:"none"};
    today = {rest:false, level:LEVELS[S.plan.level], title:sessTitle(s), status:st.status, mins:st.mins, total:st.total,
      items: pick(s).map(i=>({name:drill(i.d).name, min:i.min, done:!!(L && L.items[i.d] && L.items[i.d].done)}))};
  }
  let next = null;
  for(let k=1;k<=7;k++){
    const d = addDays(TODAY,k), n = sessionFor(ymd(d));
    if(n && liveItems(n).length){ next = {label:`${d.getMonth()+1}/${d.getDate()} ${DOW[d.getDay()]}요일`, title:sessTitle(n), total:sessMins(n), items: pick(n).map(i=>({name:drill(i.d).name, cat:drill(i.d).cat, min:i.min}))}; break; }
  }
  return {today, next};
};
try{ window.dispatchEvent(new Event("hoopdata")); }catch(e){}
