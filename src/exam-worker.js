// Exam Excellence Series (exam.manikagoel.com)
//   /            public sales page (Day 0 sneak peek plays there)
//   /series/     the 7-day hub, needs access
//   /videos/day-1..7.*  need access (day-0 is public for the sales page)
// Access = signed cookie, set either by a valid access code (ACCESS_CODES var, e.g. the community code)
// or by a paid Razorpay order (token issued by the workshop worker, which holds the Razorpay keys).
// EXAM_ACCESS_SECRET must be the same secret on both workers.

const COOKIE = "exam_access";
const MAX_AGE = 60 * 60 * 24 * 365; // 1 year

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (p === "/api/unlock" && request.method === "POST") {
      const d = await request.json().catch(() => ({}));
      const code = (d.code || "").toString().trim().toUpperCase();
      if (!code || !codes(env).includes(code)) return json({ error: "That code doesn't look right. Please check and try again." }, 400);
      return json({ ok: true }, 200, await accessCookie(env, "code:" + code));
    }

    if (p === "/api/claim" && request.method === "POST") {
      const d = await request.json().catch(() => ({}));
      const orderId = (d.order_id || "").toString();
      const token = (d.token || "").toString();
      if (!orderId || !token || token !== (await hmacHex(env.EXAM_ACCESS_SECRET, "order:" + orderId))) {
        return json({ error: "We couldn't confirm your payment. Please message Manika on WhatsApp." }, 400);
      }
      return json({ ok: true }, 200, await accessCookie(env, "order:" + orderId));
    }

    const gated = p === "/series" || p.startsWith("/series/") || /^\/videos\/day-[1-7]\./.test(p);
    const ok = await hasAccess(request, env);

    if (p === "/" && ok && !url.searchParams.has("preview")) {
      return Response.redirect(url.origin + "/series/", 302);
    }
    if (gated && !ok) {
      if (p.startsWith("/videos/")) return new Response("Access required", { status: 403 });
      return Response.redirect(url.origin + "/?locked=1#access", 302);
    }
    const res = await env.ASSETS.fetch(request);
    if (gated) {
      const r = new Response(res.body, res);
      r.headers.set("Cache-Control", "private, no-store");
      return r;
    }
    return res;
  },
};

function codes(env) {
  return (env.ACCESS_CODES || "").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
}

async function accessCookie(env, payload) {
  const sig = await hmacHex(env.EXAM_ACCESS_SECRET, payload);
  const value = encodeURIComponent(payload + "." + sig);
  return { "Set-Cookie": `${COOKIE}=${value}; Max-Age=${MAX_AGE}; Path=/; Secure; HttpOnly; SameSite=Lax` };
}

async function hasAccess(request, env) {
  if (!env.EXAM_ACCESS_SECRET) return false;
  const m = (request.headers.get("Cookie") || "").match(new RegExp("(?:^|; )" + COOKIE + "=([^;]*)"));
  if (!m) return false;
  const raw = decodeURIComponent(m[1]);
  const i = raw.lastIndexOf(".");
  if (i < 0) return false;
  const payload = raw.slice(0, i);
  if (raw.slice(i + 1) !== (await hmacHex(env.EXAM_ACCESS_SECRET, payload))) return false;
  // A removed code stops working; paid orders always keep access.
  if (payload.startsWith("code:")) return codes(env).includes(payload.slice(5));
  return payload.startsWith("order:");
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });
}
