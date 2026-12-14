/* 계정 연동: 같은 이메일로 로그인한 기기끼리 계획표와 Hoop 기록을 맞춰요.
   Firebase 로그인과 Realtime Database를 REST로만 써요(SDK 없음). 비밀번호는 저장하지 않아요. */
(() => {
"use strict";
const CFG = window.SYNC || {}, DB = String(CFG.db || "").replace(/\/+$/, ""), KEY = CFG.key || "";
if (!DB || !KEY || window.claude) return;
const AUTH = CFG.auth || "https://identitytoolkit.googleapis.com/v1", TOKEN = CFG.token || "https://securetoken.googleapis.com/v1/token";
const $ = id => document.getElementById(id), SK = "vplan.sync";
async function http(url, opt){ const ac = new AbortController(), t = setTimeout(() => ac.abort(), 20000); try { return await fetch(url, {cache:"no-store", signal:ac.signal, ...opt}); } finally { clearTimeout(t); } }

/* ---------- 로그인 ---------- */
async function auth(what, body){
  const res = await http(`${AUTH}/accounts:${what}?key=${encodeURIComponent(KEY)}`, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)}), o = await res.json().catch(() => ({}));
  if(!res.ok) throw Object.assign(Error("auth"), {code:String(o.error?.message || res.status).split(" ")[0]});
  return o;
}
let tok = null;   // {id, until, uid}: 한 시간짜리 출입증. 메모리에만 둬요
const keep = (id, sec, uid) => { tok = {id, until:Date.now() + (+sec - 300) * 1000, uid}; return id; };
async function token(force){
  if(!force && tok && tok.uid === st.uid && Date.now() < tok.until) return tok.id;
  const me = st, res = await http(`${TOKEN}?key=${encodeURIComponent(KEY)}`, {method:"POST", body:new URLSearchParams({grant_type:"refresh_token", refresh_token:me.rt})}), o = await res.json().catch(() => ({}));
  if(!res.ok){ if(/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN/.test(o.error?.message || "") && st === me){ st.relogin = true; persist(); } throw Error("token"); }
  if(st !== me) throw Error("changed");
  if(o.refresh_token && o.refresh_token !== st.rt){ st.rt = o.refresh_token; persist(); }
  return keep(o.id_token, o.expires_in, st.uid);
}

/* ---------- 기록 ↔ 작은 조각(키: 글자) ---------- */
const obj = x => !!x && typeof x === "object" && !Array.isArray(x);
const canon = v => JSON.stringify(v, (k, x) => obj(x) ? Object.fromEntries(Object.keys(x).sort().map(n => [n, x[n]])) : x);
function hash(s){ let a = 0xdeadbeef, b = 0x41c6ce57; for(let i = 0; i < s.length; i++){ const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return (b >>> 0).toString(36) + (a >>> 0).toString(36); }
const HLIST = ["tests", "analyses", "redeemed"], HMAP = ["drills", "logs"];
function collect(){
  const p = window.plannerSync.get(), h = window.hoopBackup.get(), m = {}, put = (k, v) => { if(v !== undefined && v !== null) m[k] = canon(v); };
  for(const [id, d] of Object.entries(p.days)){ for(const [q, x] of Object.entries(d.slots)) put(`d/${id}/${q}`, x); if(d.memo) put(`m/${id}`, d.memo); if(d.w) put(`b/${id}`, d.w); }
  for(const [w, o] of Object.entries(p.week)) for(const [q, t] of Object.entries(o)) put(`w/${w}/${q}`, t);
  for(const x of p.todo) put("t/" + x.id, x);
  for(const x of p.lists) put("l/" + x.id, x);
  put("o/t", p.todo.map(x => x.id)); put("o/l", p.lists.map(x => x.id));
  put("u/end", p.ui.end); put("u/aln", p.ui.aln);
  for(const [k, v] of Object.entries(h)){
    if(HMAP.includes(k)) for(const [id, x] of Object.entries(v || {})) put(`h/${k}/${id}`, x);
    else if(k === "rewards") for(const x of v || []) put("h/rewards/" + x.id, x);
    else if(HLIST.includes(k)){ const n = {}; for(const x of v || []){ const c = hash(canon(x)); n[c] = (n[c] || 0) + 1; put(`h/${k}/${c}-${n[c]}`, x); } }
    else put("h/" + k, v);
  }
  return m;
}
/* m을 앱에 넣어요. 순서는 저장된 순서를 따르고, 모르는 것은 뒤에 붙여요 */
function apply(m){
  const p = {days:{}, week:{}, todo:[], lists:[], ui:{}}, h = {drills:{}, logs:{}, rewards:[], tests:[], analyses:[], redeemed:[]};
  const day = id => p.days[id] = p.days[id] || {slots:{}, memo:""}, get = k => { try { return JSON.parse(m[k]); } catch { return null; } };
  for(const k of Object.keys(m)){
    const v = get(k), [a, b, c] = k.split("/"); if(v === null || [b, c].includes("__proto__")) continue;
    if(a === "d") day(b).slots[c] = v; else if(a === "m") day(b).memo = v; else if(a === "b") day(b).w = v;
    else if(a === "w") (p.week[b] = p.week[b] || {})[c] = v;
    else if(a === "t") p.todo.push(v); else if(a === "l") p.lists.push(v); else if(a === "u") p.ui[b] = v;
    else if(a === "h"){ if(c === undefined) h[b] = v; else if(HMAP.includes(b)) h[b][c] = v; else if(Array.isArray(h[b])) h[b].push(v); }
  }
  const sort = (l, o) => { const at = new Map((Array.isArray(o) ? o : []).map((x, i) => [x, i])); l.sort((x, y) => (at.get(x.id) ?? 1e9) - (at.get(y.id) ?? 1e9)); };
  sort(p.todo, get("o/t")); sort(p.lists, get("o/l"));
  for(const k of HLIST) h[k].sort((x, y) => String(x.date).localeCompare(String(y.date)) || (x.at || 0) - (y.at || 0));
  if(!window.hoopBackup.valid(h)) throw Error("bad data");
  window.plannerSync.set(p); window.hoopBackup.sync(h);
}

/* ---------- 맞추기 ---------- */
let st = null, seen = null, state = "idle", lastRev = -1, es = null, applying = false, running = null, again = false, t1, t2, t3, fails = 0;
try { const o = JSON.parse(localStorage.getItem(SK) || "null"); if(o && o.uid && o.rt) st = {...o, base:o.base || {}, mt:o.mt || {}}; } catch {}
const persist = () => { try { st ? localStorage.setItem(SK, JSON.stringify(st)) : localStorage.removeItem(SK); } catch {} };
const ready = () => !!(window.plannerSync?.get() && window.hoopBackup);
const label = () => !st ? "" : st.relogin ? "다시 로그인해 주세요" : state === "ok" ? "계정에 저장됨" : state === "error" ? "저장 대기 중" : "저장 중…";
function setState(s){ state = s; window.plannerSync?.status(); window.hoopBackup?.status(); draw(); }
/* 바뀐 조각마다 바뀐 시각을 적어 둬요. 두 기기에서 같은 칸을 고치면 나중 것이 남아요 */
function mark(){
  if(!st || !ready()) return {};
  const L = collect(), now = Date.now(), h = {};
  for(const k in L) h[k] = hash(L[k]);
  if(seen) for(const k of new Set([...Object.keys(h), ...Object.keys(seen)])) if(h[k] !== seen[k]) st.mt[k] = now;
  seen = h; persist(); return L;
}
function touch(){ if(!st || applying) return; clearTimeout(t1); t1 = setTimeout(() => { t1 = 0; mark(); }, 300); clearTimeout(t2); t2 = setTimeout(round, 1500); }
const at = async (tail = "", force) => `${DB}/users/${st.uid}${tail}.json?auth=${encodeURIComponent(await token(force))}`;
async function pull(){
  let res = await http(await at()); if(res.status === 401 || res.status === 403) res = await http(await at("", true));   // 출입증이 끝났으면 새로 받아 한 번 더
  if(!res.ok) throw Error("http " + res.status); const o = await res.json(); return o ? {r:o.r, m:JSON.parse(o.b)} : null;
}
async function once(){
  const me = st, got = await pull(); if(st !== me) return true;
  const R = got ? got.m : {}, B = got ? st.base : st.base = {}, L = mark(), next = {...L}, done = {}; let push = !got, change = false;
  const busy = window.plannerSync.busy() || window.hoopBackup.busy();
  for(const x of new Set([...Object.keys(L), ...Object.keys(B), ...Object.keys(R)])){
    const l = L[x] ?? null, r = R[x] ? R[x][0] : null, lh = l === null ? undefined : hash(l), rh = r === null ? undefined : hash(r), b = B[x];
    if(l === r){ if(lh === undefined) delete B[x]; else B[x] = lh; delete st.mt[x]; continue; }
    const mine = lh !== b, theirs = rh !== b, ts = st.mt[x] ?? (me.join ? 0 : Date.now());
    if(mine && (!theirs || ts > R[x]?.[1])){ R[x] = [l, ts || Date.now()]; done[x] = [lh, st.mt[x]]; push = true; }
    else if(mine && !R[x]){ R[x] = [l, ts || Date.now()]; done[x] = [lh, st.mt[x]]; push = true; }
    else { change = true; if(!busy){ if(r === null) delete next[x]; else next[x] = r; } }
  }
  if(change && !busy){
    applying = true; try { apply(next); } finally { applying = false; }
    for(const x of new Set([...Object.keys(next), ...Object.keys(L)])) if((next[x] ?? null) !== (L[x] ?? null)){ if(next[x] === undefined) delete B[x]; else B[x] = hash(next[x]); delete st.mt[x]; }
    seen = Object.fromEntries(Object.entries(next).map(([x, v]) => [x, hash(v)])); mark();
  }
  clearTimeout(t3); if(change && busy) t3 = setTimeout(round, 3000);   // 적는 중이면 끝난 뒤에 화면을 바꿔요
  persist(); lastRev = got ? got.r : 0;
  if(!push) return true;
  const r = await http(await at(), {method:"PUT", body:JSON.stringify({r:lastRev + 1, b:JSON.stringify(R)})});
  if(st !== me) return true;
  if(r.status === 401 || r.status === 403) return false;   // 그사이 다른 기기가 먼저 저장했어요 → 다시 받아서 합치기
  if(!r.ok) throw Error("http " + r.status);
  lastRev++;
  for(const x in done){ const [h, m] = done[x]; if(h === undefined) delete st.base[x]; else st.base[x] = h; if(st.mt[x] === m) delete st.mt[x]; }
  persist(); return true;
}
function round(){
  if(!st || st.relogin || !ready()) return Promise.resolve();
  if(running){ again = true; return running; }
  clearTimeout(t2);
  return running = (async () => {
    try {
      let ok = false;
      for(let i = 0; i < 6 && !ok && st; i++){ if(i) await new Promise(r => setTimeout(r, 200 * i + Math.random() * 300)); ok = await once(); }
      if(!ok && st) throw Error("busy");
      if(st){ delete st.join; persist(); } fails = 0; setState("ok");
    } catch(e) { fails++; setState("error"); clearTimeout(t3); if(st && !st.relogin) t3 = setTimeout(round, Math.min(120, 10 * 2 ** Math.min(fails, 4)) * 1000); }
    running = null; if(again){ again = false; t2 = setTimeout(round, 300); }
  })();
}
/* 다른 기기가 저장하면 번호만 바로 받아요 */
async function listen(){
  es?.close(); es = null; if(!st || st.relogin || document.hidden) return;
  let u; try { u = await at("/r"); } catch { return; }
  if(es || !st || document.hidden) return;
  const e1 = es = new EventSource(u);
  e1.addEventListener("put", e => { try { const d = JSON.parse(e.data).data; if(typeof d === "number" && d !== lastRev) round(); } catch {} });
  e1.addEventListener("auth_revoked", () => { if(tok) tok.until = 0; listen(); });   // 한 시간마다 출입증이 바뀌어요
  e1.onerror = () => { if(e1.readyState === 2 && es === e1){ es = null; setTimeout(() => { if(!es) listen(); }, 30000); } };
}
const wake = () => { round(); listen(); };
document.addEventListener("visibilitychange", () => { if(document.hidden){ es?.close(); es = null; if(st && (t1 || Object.keys(st.mt).length)) round(); } else if(st) wake(); });
window.addEventListener("online", () => st && wake());
window.addEventListener("pagehide", () => { if(t1) mark(); });

/* ---------- 로그인 창 ---------- */
const msg = t => $("symsg").textContent = t;
let join = false;   // true면 회원가입 화면
const ERR = {EMAIL_EXISTS:"이미 가입한 이메일이에요. 로그인해 주세요.", INVALID_EMAIL:"이메일 주소를 다시 확인해 주세요.", MISSING_EMAIL:"이메일을 적어 주세요.", MISSING_PASSWORD:"비밀번호를 적어 주세요.", WEAK_PASSWORD:"비밀번호는 6자 이상이어야 해요.", PASSWORD_DOES_NOT_MEET_REQUIREMENTS:"더 어려운 비밀번호로 정해 주세요.",
  INVALID_LOGIN_CREDENTIALS:"이메일이나 비밀번호가 맞지 않아요.", INVALID_PASSWORD:"이메일이나 비밀번호가 맞지 않아요.", EMAIL_NOT_FOUND:"이메일이나 비밀번호가 맞지 않아요.", USER_DISABLED:"사용이 멈춘 계정이에요.", TOO_MANY_ATTEMPTS_TRY_LATER:"여러 번 틀렸어요. 잠시 뒤 다시 해 주세요.", OPERATION_NOT_ALLOWED:"아직 이메일 로그인이 꺼져 있어요."};
const why = e => e.code ? ERR[e.code] || `로그인 서버에서 거절했어요. (${e.code})` : "연결하지 못했어요. 인터넷을 확인해 주세요.";
function draw(){
  const inn = !!st && !st.relogin;
  $("sybtn").lastChild.textContent = st ? "계정" : "로그인";
  $("syoff").hidden = inn; $("syon").hidden = !st;
  if(st){ $("symail").textContent = st.email; $("systate").textContent = st.relogin ? "다시 로그인하면 이어서 저장돼요." : {ok:"계정에 저장됨", error:"연결이 안 돼요. 인터넷이 되면 저장돼요."}[state] || "저장 중…"; $("systate").className = st.relogin ? "" : state; }
  if(st?.relogin) join = false;
  $("sysw").hidden = !!st; $("syreset").hidden = join;
  $("sytitle").textContent = inn ? "내 계정" : join ? "회원가입" : "로그인"; $("sygo").textContent = join ? "가입하기" : "로그인";
  $("sysw").textContent = join ? "로그인으로 돌아가기" : "처음이면 회원가입"; $("sypw").autocomplete = join ? "new-password" : "current-password"; $("sypw").placeholder = join ? "비밀번호 (6자 이상)" : "비밀번호";
}
async function login(email, password){
  if(!ready()){ msg("아직 불러오는 중이에요. 잠시 뒤 다시 눌러 주세요."); return; }
  msg("연결 중…"); $("sygo").disabled = true;
  try {
    const o = await auth(join ? "signUp" : "signInWithPassword", {email, password, returnSecureToken:true});
    if(st && st.uid !== o.localId){ msg(`이 기기에는 ${st.email} 기록이 있어요. 그 계정으로 로그인해 주세요.`); return; }
    if(running) await running;
    st = st ? {...st, rt:o.refreshToken} : {uid:o.localId, email:o.email || email, rt:o.refreshToken, base:{}, mt:{}, join:true}; delete st.relogin;   // join: 처음 합칠 때는 계정 쪽 내용이 먼저예요
    keep(o.idToken, o.expiresIn, st.uid); seen = null; lastRev = -1; $("sypw").value = ""; persist(); setState("wait"); await round(); listen();
    msg(state === "ok" ? "다른 기기에서도 이 계정으로 로그인해 주세요." : "로그인했어요. 연결되면 저장돼요.");
  } catch(e) { msg(why(e)); }
  finally { $("sygo").disabled = false; draw(); }
}
/* 로그아웃: 못 보낸 기록이 없을 때만, 이 기기의 기록을 비워요 (다음 사람 계정과 섞이지 않게) */
async function logout(){
  if(st.relogin){ end(); msg("연결을 끊었어요. 이 기기의 기록은 그대로 있어요."); return; }
  msg("저장 확인 중…"); clearTimeout(t1); t1 = 0; mark(); if(running) await running; await round();
  if(state !== "ok" || Object.keys(st.mt).length){ msg("아직 저장하지 못한 기록이 있어요. 인터넷이 될 때 다시 해 주세요."); return; }
  end(); window.plannerSync.set({days:{}, week:{}, todo:[], ui:{}, fresh:true}); window.hoopBackup.set({}); msg("로그아웃했어요.");
}
function end(){ st = null; tok = null; seen = null; es?.close(); es = null; [t1, t2, t3].forEach(clearTimeout); persist(); setState("idle"); }
const calm = () => { const b = $("syout"); delete b.dataset.c; b.textContent = "로그아웃"; };
$("sybtn").hidden = false; draw();
$("sybtn").addEventListener("click", () => { msg(""); draw(); $("sydlg").showModal(); });
$("syoff").addEventListener("submit", e => { e.preventDefault(); login($("syem").value.trim(), $("sypw").value); });
$("sysw").addEventListener("click", () => { join = !join; msg(""); draw(); });
$("syreset").addEventListener("click", async () => { const email = $("syem").value.trim(); if(!email){ msg("위에 이메일을 적고 다시 눌러 주세요."); $("syem").focus(); return; }
  msg("보내는 중…"); try { await auth("sendOobCode", {requestType:"PASSWORD_RESET", email}); msg("비밀번호를 다시 정하는 메일을 보냈어요. 안 보이면 스팸함을 확인해 주세요."); } catch(e) { msg(e.code === "EMAIL_NOT_FOUND" ? "가입하지 않은 이메일이에요." : why(e)); } });
$("syout").addEventListener("click", async e => { const b = e.currentTarget; if(!b.dataset.c){ b.dataset.c = 1; b.textContent = "정말 로그아웃"; msg(st.relogin ? "" : "이 기기에서는 기록이 사라지고, 다시 로그인하면 나와요."); return; }
  calm(); b.disabled = true; try { await logout(); } finally { b.disabled = false; draw(); } });
$("sydlg").addEventListener("close", () => { calm(); $("sypw").value = ""; });
$("sydlg").addEventListener("click", e => { if(e.target === $("sydlg") || e.target.closest("[data-x]")) $("sydlg").close(); });

window.vsync = {touch, label, on:() => !!st};
const boot = () => { if(st && ready()){ window.removeEventListener("hoopdata", boot); setState("wait"); wake(); } };
window.addEventListener("hoopdata", boot); boot();
})();
