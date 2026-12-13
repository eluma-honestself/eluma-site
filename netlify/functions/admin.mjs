// Back office: one password-protected page at /admin.
//   Réservations : liste, ouvrir une demande (confirmer / proposer / refuser), annuler une séance
//   Jours bloqués : bloquer / débloquer un jour à la main
//   Avis          : publier / refuser / supprimer
//   Codes promo   : ajouter / modifier / supprimer
//
// Security: set ADMIN_PASSWORD in Netlify (Site configuration -> Environment variables).
// Without it the page stays closed. The session is a signed, HttpOnly, SameSite=Strict cookie,
// every change is a POST, and login attempts are limited.
import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";
import {
  store as bookingStore, esc, todayISO, addDays, getDiscounts, priceFor, money, SLOTS, saveBooking, blockDay, token, owes,
  sendConfirmedToClient, sendRescheduledToClient, sendEmail, mail, paymentBlock, fmtEn, OWNER,
} from "./booking.mjs";
import { markPaid } from "./stripe.mjs";

const env = (k, d) => {
  const v = globalThis.Netlify?.env?.get(k) ?? process.env[k];
  return v === undefined || v === "" ? d : v;
};
const reviewStore = () => globalThis.__reviewStore ?? getStore({ name: "reviews", consistency: "strong" });

const COOKIE = "eluma_admin";
const SESSION_HOURS = 12;

// ---------- auth ----------
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const sessionKey = () => crypto.createHash("sha256").update("admin-session:" + env("ADMIN_PASSWORD", "") + ":" + env("REVIEW_SECRET", "")).digest();
const sign = (v) => crypto.createHmac("sha256", sessionKey()).update(v).digest("hex");

function makeSession() {
  const exp = String(Date.now() + SESSION_HOURS * 3600 * 1000);
  return exp + "." + sign(exp);
}
function validSession(req) {
  if (!env("ADMIN_PASSWORD")) return false;
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + COOKIE + "=([^;]+)"));
  if (!m) return false;
  const [exp, mac] = m[1].split(".");
  if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sign(exp)), b = Buffer.from(mac);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const cookieHeader = (value, maxAge) => `${COOKIE}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

// 5 wrong passwords -> locked for 15 minutes (counted for the whole site, not per visitor)
const MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000;
async function lockState() {
  const v = (await bookingStore().get("admin/attempts", { type: "json" })) || { fails: [] };
  const fails = (v.fails || []).filter((t) => t > Date.now() - LOCK_MS);
  return { fails, locked: fails.length >= MAX_FAILS, until: fails.length ? fails[0] + LOCK_MS : 0 };
}
async function recordFail(fails) {
  await bookingStore().setJSON("admin/attempts", { fails: [...fails, Date.now()] });
}
async function clearFails() {
  await bookingStore().setJSON("admin/attempts", { fails: [] });
}

// ---------- html ----------
const C = { ink: "#1f2a5c", soft: "#6b6f8a", bg: "#f6f1ea", card: "#fbeee5", ok: "#3b4b94", alt: "#E8903C", no: "#9a9cb0", bad: "#b3412f" };

function layout(title, body, { status = 200, nav = true, headers = {}, tab = "" } = {}) {
  const tabs = [["bookings", "Réservations"], ["new", "Nouvelle séance"], ["dates", "Jours bloqués"], ["reviews", "Avis"], ["promo", "Codes promo"]];
  return new Response(
    `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · eluma admin</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:${C.bg};color:${C.ink};font:16px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif}
header{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;padding:14px 20px;background:#fff;border-bottom:1px solid #e6dfd5}
header .logo{font-size:20px;font-weight:600;margin-right:6px}header .logo small{display:block;font-size:12px;color:${C.soft};font-style:italic;font-weight:400}
nav{display:flex;flex-wrap:wrap;gap:6px;flex:1}
nav a{padding:8px 14px;border-radius:999px;text-decoration:none;color:${C.ink};font-weight:600}
nav a.on{background:${C.ok};color:#fff}
main{max-width:900px;margin:0 auto;padding:26px 16px 60px}
h1{font-size:24px;font-weight:600;margin:0 0 6px}h2{font-size:18px;margin:28px 0 10px}
.sub{color:${C.soft};margin:0 0 20px}
.card{background:#fff;border-radius:16px;padding:16px 18px;margin-bottom:12px;box-shadow:0 1px 0 #e6dfd5}
.card.tint{background:${C.card}}
.row{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;justify-content:space-between}
.k{color:${C.soft};font-size:14px}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;font-size:13px;font-weight:600;background:#e6e8f4;color:${C.ok}}
.pill.pending{background:#fdebd5;color:#a35a14}.pill.confirmed{background:#dff0e3;color:#25693a}
.pill.declined,.pill.cancelled{background:#ececf1;color:${C.soft}}.pill.proposed{background:#e6e8f4;color:${C.ok}}
label{display:block;font-weight:600;margin:12px 0 5px}
input,select,textarea{font:inherit;padding:9px 12px;border:1px solid #c9cce0;border-radius:12px;background:#fff;color:inherit}
textarea{width:100%}input[type=password],input[type=text]{width:100%}
.b{display:inline-block;font:inherit;font-weight:600;border:0;border-radius:999px;padding:9px 18px;background:${C.ok};color:#fff;cursor:pointer;text-decoration:none}
.b.alt{background:${C.alt}}.b.muted{background:${C.no}}.b.bad{background:${C.bad}}.b.sm{padding:6px 14px;font-size:14px}
form.inline{display:inline;margin:0}
.note{background:${C.card};border-radius:12px;padding:12px 14px;font-size:15px;margin-bottom:16px}
.note.err{background:#fbe3dd;color:${C.bad}}
.hint{color:${C.soft};font-size:14px;font-weight:400}
.review{white-space:pre-line;background:${C.card};border-radius:12px;padding:12px 14px;margin:8px 0}
.stars{color:${C.alt};letter-spacing:.1em}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{display:flex;align-items:center;gap:8px;background:#fff;border-radius:999px;padding:6px 8px 6px 14px}
</style></head><body>
${nav ? `<header><div class="logo">eluma<small>back office</small></div><nav>${tabs.map(([k, l]) => `<a href="/admin?tab=${k}"${k === tab ? ' class="on"' : ""}>${l}</a>`).join("")}</nav>
<form class="inline" method="POST" action="/admin"><input type="hidden" name="action" value="logout"><button class="b muted sm">Se déconnecter</button></form></header>` : ""}
<main>${body}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...headers } }
  );
}

const redirect = (tab, msg, extra = {}) =>
  new Response(null, {
    status: 303,
    headers: { Location: `/admin?tab=${tab}${msg ? "&m=" + encodeURIComponent(msg) : ""}`, "Cache-Control": "no-store", ...extra },
  });

function loginPage(error, status = 200) {
  const closed = !env("ADMIN_PASSWORD");
  return layout("Connexion", `<div style="max-width:380px;margin:60px auto 0">
<h1>Back office</h1><p class="sub">eluma · the honest self</p>
${error ? `<p class="note err">${esc(error)}</p>` : ""}
${closed
    ? `<p class="note">Le back office est fermé : le mot de passe n'est pas encore défini. Ajoute la variable <strong>ADMIN_PASSWORD</strong> dans Netlify (Site configuration → Environment variables), puis relance un déploiement.</p>`
    : `<form method="POST" action="/admin"><input type="hidden" name="action" value="login">
<label for="p">Mot de passe</label><input id="p" type="password" name="password" autocomplete="current-password" autofocus required>
<p><button class="b">Entrer</button></p></form>`}
</div>`, { nav: false, status });
}

// ---------- dates ----------
const fmtFr = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
const fmtShort = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};
const isISODate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// ---------- data ----------
async function listAll(s, prefix) {
  const out = [];
  const { blobs } = await s.list({ prefix });
  for (const b of blobs || []) {
    const v = await s.get(b.key, { type: "json" });
    if (v) out.push(v);
  }
  return out;
}
const getBlocked = async () => {
  const v = await bookingStore().get("blocked", { type: "json" });
  return Array.isArray(v) ? v : [];
};
const setBlocked = (list) => bookingStore().setJSON("blocked", [...new Set(list)].sort());
const origin = (req) => env("SITE_URL", new URL(req.url).origin).replace(/\/$/, "");

// ---------- tabs ----------
const STATUS = { pending: "À traiter", proposed: "Dates proposées", confirmed: "Confirmée", declined: "Refusée", cancelled: "Annulée" };

async function tabBookings(req, msg) {
  const all = (await listAll(bookingStore(), "booking/")).sort((a, b) => String(b.created).localeCompare(String(a.created)));
  const today = todayISO();
  const link = (b, a) => `${origin(req)}/booking/admin?id=${b.id}&t=${b.adminToken}${a ? "&a=" + a : ""}`;
  const stripeOn = !!env("STRIPE_SECRET_KEY");
  const pay = (b) => {
    if (b.status !== "confirmed") return "";
    if (b.payment?.refunded) return `<span class="pill declined">Remboursé ${esc(money(Number(b.payment.refundedAmount || 0)))}</span>`;
    if (b.payment?.paid) return `<span class="pill confirmed">Payé${b.payment.method === "stripe" ? " en ligne" : " (" + esc(b.payment.method) + ")"}</span>`;
    if (!(Number(b.total) > 0)) return `<span class="pill">Gratuit</span>`;
    return `<span class="pill pending">À payer ${esc(money(Number(b.total)))}</span>`;
  };
  const hid = (b, a) => `<input type="hidden" name="action" value="${a}"><input type="hidden" name="id" value="${esc(b.id)}">`;
  const card = (b) => {
    const open = b.status === "pending" || b.status === "proposed";
    const price = b.total != null ? ` · $${b.total}${b.discount ? ` (code ${esc(b.code)} -${b.discount}%)` : ""}` : "";
    const conf = b.status === "confirmed";
    return `<div class="card${b.status === "pending" ? " tint" : ""}"><div class="row"><div>
<strong>${esc(b.name)}</strong> <span class="pill ${esc(b.status)}">${esc(STATUS[b.status] || b.status)}</span> ${pay(b)}<br>
<span class="k">${esc(b.type)}${b.type === "Group session" ? " · " + esc(b.people) + " pers." : ""} · ${esc(fmtFr(b.date))} à ${esc(b.time)}${price}</span><br>
<span class="k">${esc(b.email)}${b.phone ? " · " + esc(b.phone) : ""}</span>
${b.message ? `<div class="k" style="margin-top:6px;white-space:pre-line">« ${esc(b.message)} »</div>` : ""}
</div><div>
${open ? `<a class="b sm" href="${esc(link(b, "confirm"))}">Confirmer</a> <a class="b alt sm" href="${esc(link(b, "propose"))}">Proposer</a> <a class="b muted sm" href="${esc(link(b, "decline"))}">Refuser</a>` : ""}
${conf && owes(b) && stripeOn ? `<form class="inline" method="POST" action="/admin">${hid(b, "resend-payment")}<button class="b alt sm">Renvoyer le lien de paiement</button></form>` : ""}
</div></div>
${conf ? `<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px 14px">
<details><summary class="b sm">Déplacer</summary><form method="POST" action="/admin" style="margin-top:8px">${hid(b, "reschedule-booking")}
<input type="date" name="date" min="${today}" value="${esc(b.date)}" required> ${timeSelect("time", b.time)}
<label class="hint"><input type="checkbox" name="notify" value="1" checked> Prévenir ${esc(b.name)} par email</label>
<textarea name="message" rows="3" placeholder="Message personnel (facultatif)"></textarea>
<button class="b sm" style="margin-top:6px">Déplacer la séance</button></form></details>
${!b.payment?.paid && Number(b.total) > 0 ? `<details><summary class="b muted sm">Marquer payé</summary><form method="POST" action="/admin" style="margin-top:8px">${hid(b, "mark-paid")}
<select name="method"><option>espèces</option><option>virement</option><option>autre</option></select>
<button class="b sm">Enregistrer le paiement</button></form></details>` : ""}
<form class="inline" method="POST" action="/admin" onsubmit="return confirm('Annuler cette séance et libérer le jour ? Le client ne sera pas prévenu automatiquement.')">${hid(b, "cancel-booking")}<button class="b bad sm">Annuler la séance</button></form>
</div>` : ""}</div>`;
  };
  const todo = all.filter((b) => b.status === "pending" || b.status === "proposed");
  const upcoming = all.filter((b) => b.status === "confirmed" && b.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const rest = all.filter((b) => !todo.includes(b) && !upcoming.includes(b));
  return `<h1>Réservations</h1><p class="sub">${todo.length} à traiter · ${upcoming.length} séance(s) à venir</p>${msg}
<h2>À traiter</h2>${todo.map(card).join("") || '<p class="k">Rien en attente.</p>'}
<h2>Séances confirmées à venir</h2>${upcoming.map(card).join("") || '<p class="k">Aucune séance à venir.</p>'}
<h2>Historique</h2>${rest.map(card).join("") || '<p class="k">Vide.</p>'}`;
}

async function tabDates(msg) {
  const today = todayISO();
  const blocked = (await getBlocked()).filter((d) => d >= today);
  const bookings = await listAll(bookingStore(), "booking/");
  const byDay = new Map(bookings.filter((b) => b.status === "confirmed").map((b) => [b.date, b]));
  return `<h1>Jours bloqués</h1><p class="sub">Ces jours ne sont plus réservables sur le site. Les séances confirmées bloquent leur jour automatiquement.</p>${msg}
<div class="card"><form method="POST" action="/admin"><input type="hidden" name="action" value="block-date">
<label>Bloquer un jour (vacances, indisponibilité…)</label>
<input type="date" name="date" min="${today}" required> <button class="b">Bloquer</button></form>
<form method="POST" action="/admin" style="margin-top:10px"><input type="hidden" name="action" value="block-range">
<label>Ou bloquer une période</label>
<input type="date" name="from" min="${today}" required> → <input type="date" name="to" min="${today}" required> <button class="b">Bloquer la période</button></form></div>
<h2>Jours bloqués à venir (${blocked.length})</h2>
<div class="chips">${blocked.map((d) => {
    const bk = byDay.get(d);
    return `<div class="chip"><span>${esc(fmtShort(d))}${bk ? ` <span class="k">· ${esc(bk.name)}</span>` : ""}</span>
<form class="inline" method="POST" action="/admin" onsubmit="return confirm('Débloquer ce jour${bk ? " ? Une séance confirmée y est rattachée" : ""} ?')"><input type="hidden" name="action" value="unblock-date"><input type="hidden" name="date" value="${esc(d)}"><button class="b muted sm" title="Débloquer">Débloquer</button></form></div>`;
  }).join("") || '<p class="k">Aucun jour bloqué.</p>'}</div>`;
}

const timeSelect = (name, sel) => `<select name="${name}">${SLOTS.map((t) => `<option${t === sel ? " selected" : ""}>${esc(t)}</option>`).join("")}${sel && !SLOTS.includes(sel) ? `<option selected>${esc(sel)}</option>` : ""}</select>`;

async function tabNew(msg) {
  const today = todayISO();
  const stripeOn = !!env("STRIPE_SECRET_KEY");
  return `<h1>Nouvelle séance</h1><p class="sub">Choisis la date pour quelqu'un : la séance est confirmée tout de suite, le jour est bloqué sur le site, et la personne reçoit un email avec la date, l'heure et le montant${stripeOn ? " (avec le lien de paiement en ligne)" : ""}.</p>${msg}
${stripeOn ? "" : '<p class="note">Le paiement en ligne n\'est pas encore activé (variable STRIPE_SECRET_KEY absente) : l\'email indiquera seulement le montant.</p>'}
<form class="card" method="POST" action="/admin"><input type="hidden" name="action" value="create-booking">
<label>Nom</label><input type="text" name="name" maxlength="80" required>
<label>Email</label><input type="email" name="email" maxlength="120" required style="width:100%">
<label>Téléphone <span class="hint">(facultatif)</span></label><input type="text" name="phone" maxlength="40">
<label>Type de séance</label><select name="type"><option value="1:1 session">Individuelle (1:1) · $100</option><option value="Group session">Groupe · $50 par personne</option></select>
<label>Nombre de personnes <span class="hint">(groupe : 2 à 6)</span></label><input type="number" name="people" min="1" max="6" value="1" style="width:90px">
<label>Date et heure</label><input type="date" name="date" min="${today}" required> ${timeSelect("time", SLOTS[0])}
<label>Code promo <span class="hint">(facultatif)</span></label><input type="text" name="code" maxlength="30" style="width:200px;text-transform:uppercase">
<label>Paiement</label><select name="paid"><option value="">À payer par le client</option><option value="espèces">Déjà payé en espèces</option><option value="virement">Déjà payé par virement</option><option value="autre">Déjà payé (autre)</option></select>
<label>Message personnel <span class="hint">(facultatif : remplace le texte par défaut de l'email, le récapitulatif et le paiement sont ajoutés dessous)</span></label><textarea name="message" rows="4" placeholder="Hi …"></textarea>
<p><label class="hint" style="font-weight:400"><input type="checkbox" name="notify" value="1" checked> Envoyer l'email à la personne</label></p>
<p><button class="b">Créer la séance</button></p></form>`;
}

const starsTxt = (n) => (n ? "★".repeat(n) + "☆".repeat(5 - n) : "—");

async function tabReviews(msg) {
  const s = reviewStore();
  const pending = (await listAll(s, "pending/")).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const approvedRaw = await s.get("approved", { type: "json" });
  const approved = Array.isArray(approvedRaw) ? approvedRaw : [];
  return `<h1>Avis</h1><p class="sub">${pending.length} à valider · ${approved.length} publié(s) via le back office. Les 5 premiers avis sont écrits dans la page d'accueil.</p>${msg}
<h2>À valider</h2>${pending.map((r) => `<div class="card tint"><strong>${esc(r.name)}</strong> <span class="stars">${starsTxt(r.stars)}</span>
<div class="review">${esc(r.text)}</div>
<form method="POST" action="/admin"><input type="hidden" name="id" value="${esc(r.id)}">
${r.lang === "en" ? '<p class="hint">Avis en anglais : pas de traduction nécessaire.</p>' : `<label>Traduction anglaise <span class="hint">(corrige-la si besoin, ou laisse vide)</span></label><textarea name="en" rows="4">${esc(r.en || "")}</textarea>`}
<p><button class="b" name="action" value="approve-review">Publier</button> <button class="b muted" name="action" value="reject-review">Refuser</button></p></form></div>`).join("") || '<p class="k">Aucun avis en attente.</p>'}
<h2>Publiés</h2>${approved.map((r) => `<div class="card"><div class="row"><div><strong>${esc(r.name)}</strong> <span class="stars">${starsTxt(r.stars)}</span></div>
<form class="inline" method="POST" action="/admin" onsubmit="return confirm('Retirer cet avis du site ?')"><input type="hidden" name="action" value="delete-review"><input type="hidden" name="id" value="${esc(r.id)}"><button class="b bad sm">Retirer</button></form></div>
<div class="review">${esc(r.text)}</div></div>`).join("") || '<p class="k">Aucun avis publié ici pour l\'instant.</p>'}`;
}

async function tabPromo(msg) {
  const d = await getDiscounts();
  const entries = Object.entries(d).sort();
  return `<h1>Codes promo</h1><p class="sub">Le pourcentage est appliqué au prix de la séance. Le site et les nouvelles demandes utilisent cette liste tout de suite.</p>${msg}
<div class="card"><form method="POST" action="/admin"><input type="hidden" name="action" value="save-promo">
<label>Ajouter ou modifier un code</label>
<input type="text" name="code" placeholder="CODE" maxlength="30" style="width:200px;text-transform:uppercase" required>
<input type="number" name="pct" min="1" max="100" step="1" placeholder="%" style="width:90px" required> %
<button class="b">Enregistrer</button></form></div>
<h2>Codes actifs (${entries.length})</h2>
${entries.map(([code, pct]) => `<div class="card"><div class="row"><div><strong>${esc(code)}</strong> · -${esc(pct)} %<br><span class="k">Lien direct : ${esc("/?code=" + code)}</span></div>
<form class="inline" method="POST" action="/admin" onsubmit="return confirm('Supprimer le code ${esc(code)} ?')"><input type="hidden" name="action" value="delete-promo"><input type="hidden" name="code" value="${esc(code)}"><button class="b bad sm">Supprimer</button></form></div></div>`).join("") || '<p class="k">Aucun code actif.</p>'}`;
}

// ---------- router ----------
export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/$/, "");
  if (path !== "/admin") return new Response("Not found", { status: 404 });

  try {
    // ----- not signed in -----
    if (!validSession(req)) {
      if (req.method === "POST") {
        const f = await req.formData();
        if (String(f.get("action")) !== "login") return loginPage("Session expirée, reconnecte-toi.", 401);
        if (!env("ADMIN_PASSWORD")) return loginPage("", 503);
        const st = await lockState();
        if (st.locked) {
          const min = Math.max(1, Math.ceil((st.until - Date.now()) / 60000));
          return loginPage(`Trop d'essais. Réessaie dans ${min} minute(s).`, 429);
        }
        const ok = crypto.timingSafeEqual(sha(f.get("password") || ""), sha(env("ADMIN_PASSWORD")));
        if (!ok) {
          await recordFail(st.fails);
          return loginPage("Mot de passe incorrect.", 401);
        }
        await clearFails();
        return redirect("bookings", "", { "Set-Cookie": cookieHeader(makeSession(), SESSION_HOURS * 3600) });
      }
      return loginPage("", env("ADMIN_PASSWORD") ? 200 : 503);
    }

    // ----- signed in: actions (POST only) -----
    if (req.method === "POST") {
      const f = await req.formData();
      const action = String(f.get("action") || "");
      const bs = bookingStore();

      if (action === "logout")
        return new Response(null, { status: 303, headers: { Location: "/admin", "Set-Cookie": cookieHeader("", 0), "Cache-Control": "no-store" } });

      if (action === "cancel-booking") {
        const id = String(f.get("id") || "");
        if (!/^[a-f0-9]{12}$/.test(id)) return redirect("bookings", "Réservation introuvable.");
        const b = await bs.get("booking/" + id, { type: "json" });
        if (!b || b.status !== "confirmed") return redirect("bookings", "Cette séance n'est pas confirmée.");
        b.status = "cancelled";
        b.updated = new Date().toISOString();
        await bs.setJSON("booking/" + id, b);
        // free the day unless another confirmed session still uses it
        const others = (await listAll(bs, "booking/")).some((x) => x.id !== id && x.status === "confirmed" && x.date === b.date);
        if (!others) await setBlocked((await getBlocked()).filter((d) => d !== b.date));
        return redirect("bookings", `Séance de ${b.name} annulée, le ${fmtFr(b.date)} est de nouveau réservable. Pense à prévenir ${b.name}.`);
      }

      if (action === "create-booking") {
        const types = ["1:1 session", "Group session"];
        const b = {
          type: clip(f.get("type"), 30), date: clip(f.get("date"), 10), time: clip(f.get("time"), 10),
          people: parseInt(f.get("people"), 10) || 1, name: clip(f.get("name"), 80), email: clip(f.get("email"), 120),
          phone: clip(f.get("phone"), 40), message: "", code: clip(f.get("code"), 30).replace(/[^A-Za-z0-9-]/g, "").toUpperCase(),
        };
        if (!types.includes(b.type) || !b.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) return redirect("new", "Vérifie le nom, l'email et le type de séance.");
        if (!isISODate(b.date) || b.date < todayISO()) return redirect("new", "Choisis une date à partir d'aujourd'hui.");
        if (!SLOTS.includes(b.time)) return redirect("new", "Heure invalide.");
        if (b.type === "Group session" && !(b.people >= 2 && b.people <= 6)) return redirect("new", "Une séance de groupe, c'est de 2 à 6 personnes.");
        if (b.type === "1:1 session") b.people = 1;
        if ((await getBlocked()).includes(b.date)) return redirect("new", `${fmtFr(b.date)} est déjà pris ou bloqué. Choisis un autre jour.`);
        const { pct, final } = await priceFor(b.type, b.people, b.code);
        Object.assign(b, { id: token().slice(0, 12), adminToken: token(), clientToken: token(), status: "confirmed", confirmedBy: "owner", createdBy: "admin",
          proposals: [], created: new Date().toISOString(), discount: pct, total: final });
        const paidWith = clip(f.get("paid"), 20);
        if (paidWith) b.payment = { paid: true, method: paidWith, amount: final, paidAt: new Date().toISOString() };
        await saveBooking(b);
        await blockDay(b.date);
        let mailNote = "";
        if (f.get("notify")) {
          try {
            const personal = clip(f.get("message"), 3000);
            await sendConfirmedToClient(b, personal || undefined, req);
            mailNote = ` Un email a été envoyé à ${b.email}.`;
          } catch (err) {
            console.error(err);
            mailNote = ` ATTENTION : l'email n'est pas parti, écris directement à ${b.email}.`;
          }
        }
        return redirect("bookings", `Séance créée pour ${b.name} le ${fmtFr(b.date)} à ${b.time}, ${money(final)}.${mailNote}`);
      }

      if (action === "reschedule-booking") {
        const id = String(f.get("id") || "");
        const b = /^[a-f0-9]{12}$/.test(id) ? await bs.get("booking/" + id, { type: "json" }) : null;
        if (!b || b.status !== "confirmed") return redirect("bookings", "Séance introuvable ou non confirmée.");
        const date = clip(f.get("date"), 10), time = clip(f.get("time"), 10);
        if (!isISODate(date) || date < todayISO() || !SLOTS.includes(time)) return redirect("bookings", "Date ou heure invalide.");
        const all = await listAll(bs, "booking/");
        const takenByOther = all.some((x) => x.id !== id && x.status === "confirmed" && x.date === date);
        const manuallyBlocked = (await getBlocked()).includes(date) && date !== b.date;
        if (takenByOther || manuallyBlocked) return redirect("bookings", `${fmtFr(date)} est déjà pris ou bloqué.`);
        if (date === b.date && time === b.time) return redirect("bookings", "Rien à changer.");
        const previous = { date: b.date, time: b.time };
        b.history = [...(b.history || []), { ...previous, movedAt: new Date().toISOString() }];
        b.date = date; b.time = time;
        await saveBooking(b);
        if (previous.date !== date) {
          const others = all.some((x) => x.id !== id && x.status === "confirmed" && x.date === previous.date);
          await setBlocked([...(await getBlocked()).filter((d) => d !== previous.date || others), date]);
        }
        let note = "";
        if (f.get("notify")) {
          try { await sendRescheduledToClient(b, previous, clip(f.get("message"), 3000) ? clip(f.get("message"), 3000) : undefined, req); note = ` ${b.name} a reçu un email.`; }
          catch (err) { console.error(err); note = ` ATTENTION : l'email n'est pas parti, écris directement à ${b.email}.`; }
        }
        return redirect("bookings", `Séance de ${b.name} déplacée au ${fmtFr(date)} à ${time}.${note}`);
      }

      if (action === "mark-paid") {
        const id = String(f.get("id") || "");
        const b = /^[a-f0-9]{12}$/.test(id) ? await bs.get("booking/" + id, { type: "json" }) : null;
        if (!b || b.status !== "confirmed") return redirect("bookings", "Séance introuvable.");
        const method = ["espèces", "virement", "autre"].includes(String(f.get("method"))) ? String(f.get("method")) : "autre";
        await markPaid(b, { method });
        return redirect("bookings", `Paiement de ${b.name} enregistré (${method}).`);
      }

      if (action === "resend-payment") {
        const id = String(f.get("id") || "");
        const b = /^[a-f0-9]{12}$/.test(id) ? await bs.get("booking/" + id, { type: "json" }) : null;
        if (!b || b.status !== "confirmed" || !owes(b)) return redirect("bookings", "Rien à payer pour cette séance.");
        try {
          await sendEmail({ to: b.email, replyTo: OWNER(), subject: `Payment for your breathwork session: ${fmtEn(b.date)}`,
            html: mail(`<p>Hi ${esc(b.name)},</p><p>Here is the payment link for your session on ${esc(fmtEn(b.date))} at ${esc(b.time)}.</p>${paymentBlock(req, b)}<p>With warmth,<br>Eliot</p>`) });
        } catch (err) { console.error(err); return redirect("bookings", `L'email n'est pas parti, écris directement à ${b.email}.`); }
        return redirect("bookings", `Lien de paiement renvoyé à ${b.name}.`);
      }

      if (action === "block-date") {
        const d = clip(f.get("date"), 10);
        if (!isISODate(d) || d < todayISO()) return redirect("dates", "Date invalide.");
        await setBlocked([...(await getBlocked()), d]);
        return redirect("dates", `${fmtFr(d)} est bloqué.`);
      }
      if (action === "block-range") {
        const a = clip(f.get("from"), 10), z = clip(f.get("to"), 10);
        if (!isISODate(a) || !isISODate(z) || a < todayISO() || z < a) return redirect("dates", "Période invalide.");
        const days = [];
        for (let d = a; d <= z && days.length < 366; d = addDays(d, 1)) days.push(d);
        await setBlocked([...(await getBlocked()), ...days]);
        return redirect("dates", `${days.length} jour(s) bloqué(s), du ${fmtShort(a)} au ${fmtShort(z)}.`);
      }
      if (action === "unblock-date") {
        const d = clip(f.get("date"), 10);
        if (!isISODate(d)) return redirect("dates", "Date invalide.");
        await setBlocked((await getBlocked()).filter((x) => x !== d));
        return redirect("dates", `${fmtFr(d)} est de nouveau réservable.`);
      }

      if (action === "approve-review" || action === "reject-review") {
        const id = String(f.get("id") || "");
        const s = reviewStore();
        const r = /^[A-Za-z0-9-]{8,64}$/.test(id) ? await s.get("pending/" + id, { type: "json" }) : null;
        if (!r) return redirect("reviews", "Avis introuvable ou déjà traité.");
        if (action === "approve-review") {
          const raw = await s.get("approved", { type: "json" });
          const list = Array.isArray(raw) ? raw : [];
          if (!list.some((x) => x.id === id))
            list.push({ id, name: r.name, stars: r.stars, text: r.text, en: r.lang === "en" ? null : clip(f.get("en"), 4000) || null, approvedAt: new Date().toISOString() });
          await s.setJSON("approved", list);
          await s.setJSON("done/" + id, { status: "approved", at: new Date().toISOString() });
        } else {
          await s.setJSON("done/" + id, { status: "rejected", at: new Date().toISOString() });
        }
        await s.delete("pending/" + id);
        return redirect("reviews", action === "approve-review" ? `L'avis de ${r.name} est publié.` : `L'avis de ${r.name} est refusé.`);
      }
      if (action === "delete-review") {
        const id = String(f.get("id") || "");
        const s = reviewStore();
        const raw = await s.get("approved", { type: "json" });
        const list = Array.isArray(raw) ? raw : [];
        await s.setJSON("approved", list.filter((x) => x.id !== id));
        await s.setJSON("done/" + id, { status: "removed", at: new Date().toISOString() });
        return redirect("reviews", "Avis retiré du site.");
      }

      if (action === "save-promo") {
        const code = clip(f.get("code"), 30).replace(/[^A-Za-z0-9-]/g, "").toUpperCase();
        const pct = Math.round(Number(f.get("pct")));
        if (!code || !(pct >= 1 && pct <= 100)) return redirect("promo", "Code ou pourcentage invalide.");
        const d = { ...(await getDiscounts()), [code]: pct };
        await bs.setJSON("settings/discounts", d);
        return redirect("promo", `Code ${code} enregistré : -${pct} %.`);
      }
      if (action === "delete-promo") {
        const code = clip(f.get("code"), 30).toUpperCase();
        const d = { ...(await getDiscounts()) };
        delete d[code];
        await bs.setJSON("settings/discounts", d);
        return redirect("promo", `Code ${code} supprimé.`);
      }

      return redirect("bookings", "Action inconnue, rien n'a été modifié.");
    }

    // ----- signed in: pages -----
    const tab = ["bookings", "new", "dates", "reviews", "promo"].includes(url.searchParams.get("tab")) ? url.searchParams.get("tab") : "bookings";
    const m = url.searchParams.get("m");
    const msg = m ? `<p class="note">${esc(m.slice(0, 300))}</p>` : "";
    const body = tab === "new" ? await tabNew(msg) : tab === "dates" ? await tabDates(msg) : tab === "reviews" ? await tabReviews(msg) : tab === "promo" ? await tabPromo(msg) : await tabBookings(req, msg);
    return layout(tab, body, { tab });
  } catch (err) {
    console.error("admin failed:", err);
    return layout("Erreur", `<h1>Une erreur est survenue</h1><p>Réessaie dans un instant. Rien n'a été perdu.</p><p><a class="b" href="/admin">Retour</a></p>`, { status: 500, nav: false });
  }
};

export const config = { path: "/admin" };
