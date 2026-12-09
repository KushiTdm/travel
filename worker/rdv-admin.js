// Worker Cloudflare devant l'espace /admin d'une démo à rendez-vous (kit NeuraWeb rdv).
// Généré par portfolio-backend/rdv-kit : modifier la source du kit, puis redéployer.
// Sans session : seule la page de connexion est servie. Session = cookie HttpOnly signé ;
// les appels de l'app passent par /admin/api/* (jeton + clé de proxy ajoutés ici).

const COOKIE = 'rdv_adm';
const enc = new TextEncoder();

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = s => b64url(enc.encode(s));
const fromB64urlText = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Espace d'essai : copie temporaire de la démo (<tenant>--<8 car.>), créée depuis demo.neuraweb.fr
const trialOf = (env, s) => (typeof s === 'string' && new RegExp(`^${env.PORTFOLIO_TENANT}--[a-z0-9]{8}$`).test(s) ? s : null);
const tenantOf = (env, session) => trialOf(env, session?.s) || env.PORTFOLIO_TENANT;

async function makeCookie(env, token, expiresAt, name = COOKIE, path = '/admin', tenant = null) {
  const payload = b64urlText(JSON.stringify({ t: token, e: Date.parse(expiresAt), ...(tenant ? { s: tenant } : {}) }));
  const value = `${payload}.${await hmac(env.ADMIN_COOKIE_SECRET, `${name}|${payload}`)}`;
  const maxAge = Math.max(60, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
const clearCookie = (name = COOKIE, path = '/admin') => `${name}=; Path=${path}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

async function readSession(request, env, name = COOKIE) {
  const raw = (request.headers.get('Cookie') || '').split(/;\s*/).find(c => c.startsWith(`${name}=`));
  if (!raw) return null;
  const [payload, sig] = raw.slice(name.length + 1).split('.');
  if (!payload || !sig || !safeEqual(sig, await hmac(env.ADMIN_COOKIE_SECRET, `${name}|${payload}`))) return null;
  try {
    const s = JSON.parse(fromB64urlText(payload));
    return s.e > Date.now() && typeof s.t === 'string' ? s : null;
  } catch {
    return null;
  }
}

function apiHeaders(request, env, token, guestToken) {
  const h = {
    'Content-Type': 'application/json',
    'x-portfolio-proxy-key': env.PORTFOLIO_PROXY_KEY,
    'x-portfolio-client-ip': request.headers.get('CF-Connecting-IP') || '',
    'User-Agent': (request.headers.get('User-Agent') || '').slice(0, 300),
  };
  if (token) h.Authorization = `Bearer ${token}`;
  if (guestToken) h['x-guest-token'] = guestToken;
  return h;
}

const SECURITY = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function withHeaders(res, extra = {}) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY, ...extra })) r.headers.set(k, v);
  return r;
}

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY, ...extra } });

// Requêtes qui modifient : même origine + en-tête explicite (anti-CSRF)
function sameOrigin(request, url, header = 'X-Admin') {
  const origin = request.headers.get('Origin');
  return request.headers.get(header) === '1' && (!origin || origin === url.origin);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path !== '/admin' && !path.startsWith('/admin/') && path !== '/admin.html') return env.ASSETS.fetch(request);

    // Anciennes adresses
    if (path === '/admin' || path === '/admin.html') return Response.redirect(`${url.origin}/admin/${url.search}`, 308);

    // ----- Connexion / déconnexion
    if (path === '/admin/login' && request.method === 'POST') {
      if (!sameOrigin(request, url)) return json({ error: 'forbidden' }, 403);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'bad_json' }, 400); }
      const trial = trialOf(env, body.instance);
      const r = await fetch(`${env.PORTFOLIO_API}/t/${trial || env.PORTFOLIO_TENANT}/admin/login`, {
        method: 'POST', headers: apiHeaders(request, env), body: JSON.stringify({ code: String(body.code || '').slice(0, 20) }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return json({ error: data.error === 'tenant' ? 'expired' : data.error || 'server' }, r.status);
      return json({ ok: true, expires_at: data.expires_at }, 200, { 'Set-Cookie': await makeCookie(env, data.token, data.expires_at, COOKIE, '/admin', trial) });
    }
    const session = await readSession(request, env);
    if (path === '/admin/logout' && request.method === 'POST') {
      if (!sameOrigin(request, url)) return json({ error: 'forbidden' }, 403);
      if (session) {
        await fetch(`${env.PORTFOLIO_API}/t/${tenantOf(env, session)}/admin/logout`, { method: 'POST', headers: apiHeaders(request, env, session.t) }).catch(() => {});
      }
      return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
    }

    // ----- Proxy API
    if (path.startsWith('/admin/api/')) {
      if (!session) return json({ error: 'session' }, 401, { 'Set-Cookie': clearCookie() });
      if (!sameOrigin(request, url)) return json({ error: 'forbidden' }, 403);
      const sub = path.slice('/admin/api/'.length);
      if (!/^[a-z0-9/-]{1,120}$/.test(sub)) return json({ error: 'not_found' }, 404);
      const init = { method: request.method, headers: apiHeaders(request, env, session.t) };
      if (!['GET', 'HEAD'].includes(request.method)) init.body = await request.text();
      const r = await fetch(`${env.PORTFOLIO_API}/t/${tenantOf(env, session)}/admin/${sub}${url.search}`, init);
      // 401, ou espace d'essai effacé (404 tenant) : session terminée
      const extra = r.status === 401 || (r.status === 404 && session.s) ? { 'Set-Cookie': clearCookie() } : {};
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY, ...extra } });
    }

    // ----- Connexion à un espace d'essai : toujours la page de connexion (même avec une session en cours)
    if (path === '/admin/essai') return loginPage(env.BRAND);

    // ----- Fichiers publics sans intérêt (service worker, manifeste, icônes)
    if (path === '/admin/sw.js' || path === '/admin/manifest.webmanifest' || path.startsWith('/admin/icons/')) {
      return withHeaders(await env.ASSETS.fetch(request), path === '/admin/sw.js' ? { 'Cache-Control': 'no-cache' } : {});
    }

    // ----- Application : seulement avec une session valide
    if (session) {
      const res = await env.ASSETS.fetch(request);
      const isHtml = (res.headers.get('Content-Type') || '').includes('text/html');
      return withHeaders(res, {
        'Cache-Control': isHtml ? 'no-store' : 'private, max-age=31536000, immutable',
        ...(isHtml ? { 'Content-Security-Policy': APP_CSP } : {}),
      });
    }
    if (path === '/admin/' || request.headers.get('Accept')?.includes('text/html')) return loginPage(env.BRAND);
    return new Response('Not found', { status: 404, headers: SECURITY });
  },
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://itrsqfuqzatqxhlorlzc.supabase.co",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

// Page de connexion autonome : aucun lien vers le manifeste ni vers le code de l'app.
function loginPage(B) {
  const h_ = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><meta name="theme-color" content="${h_(B.dark)}">
<title>Accès · ${h_(B.name)}</title>
<style nonce="${nonce}">
*{box-sizing:border-box;margin:0}body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:${h_(B.ivory)};color:${h_(B.dark)};min-height:100dvh;display:grid;place-items:center;padding:24px}
main{width:100%;max-width:360px;text-align:center}.mono{width:72px;height:72px;margin:0 auto 20px;border:1px solid ${h_(B.accent)};color:${h_(B.accent)};display:grid;place-items:center;font:2rem Georgia,serif;letter-spacing:.05em}
h1{font:500 1.9rem Georgia,serif;margin-bottom:6px}p{color:#8C8880;font-size:.92rem;line-height:1.5}
form{display:grid;gap:10px;margin-top:24px;text-align:left}label{font-size:.72rem;letter-spacing:.1em;text-transform:uppercase;color:#8C8880}
input{min-height:56px;border:1px solid rgba(26,26,24,.25);border-radius:12px;background:#fff;font-size:1.35rem;letter-spacing:.18em;text-align:center;text-transform:uppercase;padding:0 12px}
button{min-height:50px;border:0;border-radius:999px;background:${h_(B.dark)};color:${h_(B.ivory)};font-size:1rem;font-weight:500}button:disabled{opacity:.5}
.err{background:#F6E3E0;color:#A63D32;border-radius:10px;padding:10px;font-size:.88rem}.hint{margin-top:18px;font-size:.8rem}
</style></head><body><main>
<div class="mono">${h_(B.mono)}</div><h1 id="t">Accès privé</h1><p id="l"></p>
<form id="f" autocomplete="off"><label for="c" id="lc">Code</label>
<input id="c" maxlength="9" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX" required>
<p class="err" id="e" hidden></p><button id="b" type="submit">Entrer</button></form>
<p class="hint" id="h">Demo NeuraWeb · neuraweb.fr</p>
</main><script nonce="${nonce}">
const T={fr:["Accès privé","Réservé à l'équipe. Saisissez votre code d'accès.","Code","Entrer","Code invalide ou expiré.","Trop de tentatives. Patientez quelques minutes.","Vérification…"],
en:["Private access","Staff only. Enter your access code.","Code","Sign in","Invalid or expired code.","Too many attempts. Please wait a few minutes.","Checking…"]};
const L=(localStorage.getItem("me-admin-lang")||navigator.language||"fr").slice(0,2),x=T[L]||T.fr;document.documentElement.lang=T[L]?L:"fr";
["t","l","lc","b"].forEach((id,i)=>document.getElementById(id).textContent=x[i]);
const c=document.getElementById("c"),e=document.getElementById("e"),b=document.getElementById("b");
const P=new URLSearchParams(location.hash.slice(1)),Q=new URLSearchParams(location.search);
const q=P.get("code")||Q.get("code"),inst=Q.get("i")||P.get("i");if(q)c.value=q;
if(inst&&/^[a-z0-9-]{2,30}--[a-z0-9]{8}$/.test(inst)){document.getElementById("l").textContent=L==="en"?"Your 24-hour trial space. Enter the code you were given.":"Votre espace d'essai (24 h). Saisissez le code reçu."}
c.addEventListener("input",()=>{const r=c.value.toUpperCase().replace(/[^A-Z0-9]/g,"").slice(0,8);c.value=r.length>4?r.slice(0,4)+"-"+r.slice(4):r});
document.getElementById("f").addEventListener("submit",async ev=>{ev.preventDefault();b.disabled=true;b.textContent=x[6];e.hidden=true;
try{const r=await fetch("/admin/login",{method:"POST",headers:{"Content-Type":"application/json","X-Admin":"1"},body:JSON.stringify({code:c.value,instance:inst||undefined})});
if(r.ok){location.replace("/admin/"+(/(^|&)(code|i)=/.test(location.hash.slice(1))?"":location.hash));return}const d=await r.json().catch(()=>({}));e.textContent=d.error==="rate_limited"?x[5]:d.error==="expired"?(L==="en"?"This trial space has expired.":"Cet espace d'essai a expiré."):x[4];}
catch{e.textContent=x[4]}e.hidden=false;b.disabled=false;b.textContent=x[3]});
</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      ...SECURITY,
    },
  });
}

