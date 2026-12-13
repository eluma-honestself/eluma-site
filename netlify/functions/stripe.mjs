// Online payment with Stripe Checkout (AUD).
//   GET  /booking/pay?id&t         client link from the confirmation email -> shows the amount
//   POST /booking/pay              creates a Stripe Checkout session and sends the client to it
//   POST /api/stripe-webhook       Stripe tells us the payment went through (signature checked)
//
// Needs in Netlify: STRIPE_SECRET_KEY (sk_...) and STRIPE_WEBHOOK_SECRET (whsec_...).
// No card data ever touches this site: the client pays on Stripe's own page.
import crypto from "node:crypto";
import {
  env, esc, page, json, getBooking, saveBooking, sendEmail, mail, details, fmtEn, fmtFr, money, OWNER, origin, C, owes,
} from "./booking.mjs";

const stripeKey = () => env("STRIPE_SECRET_KEY");
const STRIPE = "https://api.stripe.com/v1";

function sameToken(a, b) {
  a = Buffer.from(String(a || ""));
  b = Buffer.from(String(b || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function stripeCall(method, path, params, idempotencyKey) {
  const r = await fetch(STRIPE + path, {
    method,
    headers: {
      Authorization: "Bearer " + stripeKey(),
      ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    ...(params ? { body: new URLSearchParams(params).toString() } : {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Stripe " + r.status + ": " + (data?.error?.message || "error"));
  return data;
}

// Marks a booking as paid (once) and emails both sides. Safe to call many times.
export async function markPaid(b, { method = "stripe", amount, reference } = {}) {
  if (b.payment?.paid) return false;
  b.payment = {
    ...(b.payment || {}),
    paid: true,
    method,
    amount: amount ?? b.total,
    reference: reference || b.payment?.reference || null,
    paidAt: new Date().toISOString(),
  };
  await saveBooking(b);
  const amt = `${money(Number(b.payment.amount))} AUD`;
  if (method === "stripe") {
    try {
      await sendEmail({
        to: b.email, replyTo: OWNER(),
        subject: `Payment received: ${fmtEn(b.date)}`,
        html: mail(`<p>Hi ${esc(b.name)},</p><p>Thank you, your payment of <strong>${esc(amt)}</strong> has been received. Stripe will also email you a receipt.</p>
${details(b, "en")}<p>With warmth,<br>Eliot</p>`),
      });
    } catch (err) { console.error("payment receipt failed:", err); }
    try {
      await sendEmail({
        to: OWNER(), replyTo: b.email,
        subject: `💳 Paiement reçu : ${b.name}, ${fmtFr(b.date)}`,
        html: mail(`<p>${esc(b.name)} a payé <strong>${esc(amt)}</strong> en ligne.</p>${details(b, "fr")}`),
      });
    } catch (err) { console.error("payment notice failed:", err); }
  }
  return true;
}

// ---------- /booking/pay ----------
async function pay(req) {
  const url = new URL(req.url);
  const f = req.method === "POST" ? Object.fromEntries(await req.formData()) : Object.fromEntries(url.searchParams);
  const en = (t, c, s) => page(t, c, s, "en");
  const b = await getBooking(f.id);
  if (!b || !sameToken(f.t, b.clientToken)) return en("Invalid link", "<p>This link is invalid or has expired.</p>", 403);
  if (b.status !== "confirmed") return en("Payment not available", "<p>This session is not confirmed, so there is nothing to pay yet.</p>");

  // Back from Stripe: check the session ourselves, so the page is right even before the webhook arrives.
  if (f.paid === "1" && b.payment?.sessionId && !b.payment.paid && stripeKey()) {
    try {
      const s = await stripeCall("GET", "/checkout/sessions/" + encodeURIComponent(b.payment.sessionId));
      if (s.payment_status === "paid") await markPaid(b, { amount: (s.amount_total ?? 0) / 100, reference: s.payment_intent });
    } catch (err) { console.error("session check failed:", err); }
  }

  if (b.payment?.paid)
    return en("Payment received ✓", `<p>Thank you ${esc(b.name)}, your payment of <strong>${esc(money(Number(b.payment.amount)))} AUD</strong> has been received.</p>${details(b, "en")}`);
  if (f.paid === "1")
    return en("Thank you!", "<p>We're confirming your payment with Stripe. You'll get an email in a moment. You can safely close this page.</p>");
  if (!owes(b)) return en("Nothing to pay", `<p>No payment is needed for this session.</p>${details(b, "en")}`);
  if (!stripeKey()) return en("Online payment unavailable", `<p>Online payment isn't available right now. Please reply to Eliot's email to arrange payment.</p>`, 503);

  if (req.method !== "POST") {
    const code = b.discount ? ` <span style="color:${C.soft}">(code ${esc(b.code)}: -${esc(b.discount)}%)</span>` : "";
    return en("Pay for your session", `${details(b, "en")}
<p style="font-size:20px">${b.type === "Group session" ? `${esc(b.people)} × $50 · ` : ""}Amount: <strong>${esc(money(Number(b.total)))} AUD</strong>${code}</p>
<form method="POST"><input type="hidden" name="id" value="${esc(b.id)}"><input type="hidden" name="t" value="${esc(b.clientToken)}">
<button class="b">Pay with card</button></form>
<p class="hint">You'll be taken to Stripe's secure payment page. Your card details are never shared with this site.</p>`);
  }

  const cents = Math.round(Number(b.total) * 100);
  if (!(cents >= 50)) return en("Nothing to pay", "<p>The amount is too small to be paid online. Please reply to Eliot's email.</p>");
  const back = `${origin(req)}/booking/pay?id=${b.id}&t=${b.clientToken}`;
  try {
    const s = await stripeCall("POST", "/checkout/sessions", {
      mode: "payment",
      success_url: back + "&paid=1",
      cancel_url: back,
      customer_email: b.email,
      client_reference_id: b.id,
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "aud",
      "line_items[0][price_data][unit_amount]": String(cents),
      "line_items[0][price_data][product_data][name]": `Breathwork ${b.type === "1:1 session" ? "1:1 session" : `group session (${b.people})`}, ${fmtEn(b.date)} ${b.time}`,
      "metadata[booking_id]": b.id,
      "payment_intent_data[metadata][booking_id]": b.id,
      "payment_intent_data[description]": `Eluma breathwork: ${b.name}, ${b.date} ${b.time}`,
    },
    // a double click (or a retry) within the same minute reuses the same session instead of creating two
    `checkout-${b.id}-${cents}-${Math.floor(Date.now() / 60000)}`);
    b.payment = { ...(b.payment || {}), sessionId: s.id, startedAt: new Date().toISOString() };
    await saveBooking(b);
    return new Response(null, { status: 303, headers: { Location: s.url, "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("checkout failed:", err);
    return en("Payment could not start", "<p>Sorry, something went wrong. Please try again in a moment, or reply to Eliot's email.</p>", 502);
  }
}

// ---------- webhook ----------
export function verifySignature(raw, header, secret, now = Date.now()) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=").map((x) => x.trim())).filter((x) => x.length === 2));
  const t = parts.t;
  const sigs = header.split(",").filter((p) => p.trim().startsWith("v1=")).map((p) => p.trim().slice(3));
  if (!t || !sigs.length || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac("sha256", secret).update(t + "." + raw).digest("hex");
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

async function webhook(req) {
  if (req.method !== "POST") return json({ ok: false }, 405);
  const secret = env("STRIPE_WEBHOOK_SECRET");
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("stripe-signature"), secret)) return json({ ok: false, error: "signature" }, 400);
  let ev;
  try { ev = JSON.parse(raw); } catch { return json({ ok: false }, 400); }

  if (ev.type === "checkout.session.expired") {
    const s = ev.data?.object || {};
    const b = await getBooking(s.metadata?.booking_id || s.client_reference_id);
    if (b && !b.payment?.paid && b.payment?.sessionId === s.id) {
      delete b.payment.sessionId; // the client simply gets a fresh session next time they click "Pay"
      await saveBooking(b);
    }
  }

  if (ev.type === "charge.refunded") {
    const c = ev.data?.object || {};
    const b = await getBooking(c.metadata?.booking_id);
    if (b?.payment?.paid && !b.payment.refunded) {
      b.payment.refunded = true;
      b.payment.refundedAmount = (c.amount_refunded ?? 0) / 100;
      b.payment.refundedAt = new Date().toISOString();
      await saveBooking(b);
      try {
        await sendEmail({
          to: OWNER(), replyTo: b.email,
          subject: `↩️ Remboursement : ${b.name}, ${fmtFr(b.date)}`,
          html: mail(`<p>Un remboursement de <strong>${esc(money(b.payment.refundedAmount))} AUD</strong> a été fait à ${esc(b.name)} depuis Stripe.</p>
<p>La séance n'est pas annulée automatiquement : si besoin, annule-la dans le back office pour libérer le jour.</p>${details(b, "fr")}`),
        });
      } catch (err) { console.error("refund notice failed:", err); }
    }
  }

  if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") {
    const s = ev.data?.object || {};
    const b = await getBooking(s.metadata?.booking_id || s.client_reference_id);
    if (b && s.payment_status === "paid") {
      try {
        await markPaid(b, { amount: (s.amount_total ?? 0) / 100, reference: s.payment_intent });
      } catch (err) {
        console.error("markPaid failed:", err);
        return json({ ok: false }, 500); // Stripe retries
      }
    }
  }
  return json({ ok: true });
}

export default async (req) => {
  const path = new URL(req.url).pathname.replace(/\/$/, "");
  try {
    if (path === "/booking/pay") return await pay(req);
    if (path === "/api/stripe-webhook") return await webhook(req);
  } catch (err) {
    console.error("stripe function failed:", err);
    return path.startsWith("/api/") ? json({ ok: false }, 500) : page("Error", "<p>Something went wrong. Please try again in a moment.</p>", 500, "en");
  }
  return new Response("Not found", { status: 404 });
};

export const config = { path: ["/booking/pay", "/api/stripe-webhook"] };
