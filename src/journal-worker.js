// journal.manikagoel.com
// Private download of the 42-day F.O.C.U.S. Journal for parents who attended the workshop live.
// A parent enters name + WhatsApp number + the code shared live in the workshop.
// The PDF is stored in KV (never in the public assets), and is only sent through /download with a short-lived token.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const phoneKey = (v) => String(v).replace(/\D/g, "").slice(-10);

const MAX_WRONG_PER_IP = 8; // per 15 minutes
const MAX_CLAIMS_PER_NUMBER = 5;
const TOKEN_TTL_SECONDS = 3600;

async function tooManyAttempts(env, ip, bucket) {
  const n = Number((await env.JOURNAL.get(`rl:${bucket}:${ip}`)) || 0);
  return n >= MAX_WRONG_PER_IP;
}
async function noteAttempt(env, ip, bucket) {
  const key = `rl:${bucket}:${ip}`;
  const n = Number((await env.JOURNAL.get(key)) || 0) + 1;
  await env.JOURNAL.put(key, String(n), { expirationTtl: 900 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "local";

    // ---- claim: check the code, hand out a download token
    if (url.pathname === "/api/claim") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (Number(request.headers.get("content-length") || 0) > 3000) return json({ error: "Too large" }, 413);

      let data;
      try { data = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      if (data.website) return json({ ok: true, token: "x" }); // honeypot: pretend, give nothing

      const name = clean(data.name, 60);
      const whatsapp = clean(data.whatsapp, 25);
      const email = clean(data.email, 80);
      const code = clean(data.code, 60).toLowerCase();
      const rating = Number(data.rating);
      const takeaway = clean(data.takeaway, 500);
      const wantNext = clean(data.wantNext, 300);
      const digits = whatsapp.replace(/\D/g, "");
      if (!name || digits.length < 10 || digits.length > 15 || !code) {
        return json({ error: "Please fill in your name, WhatsApp number and the code." }, 400);
      }
      if (!/^\S+@\S+\.\S+$/.test(email)) return json({ error: "Please enter a valid email." }, 400);
      if (!(rating >= 1 && rating <= 5)) return json({ error: "Please tell us how the workshop was." }, 400);
      if (takeaway.length < 3) return json({ error: "Please share one key takeaway from the workshop." }, 400);

      if (await tooManyAttempts(env, ip, "claim")) {
        return json({ error: "Too many wrong attempts. Please wait 15 minutes, or tap Request access." }, 429);
      }

      const expires = env.CODE_EXPIRES ? new Date(env.CODE_EXPIRES).getTime() : null;
      if (expires && Date.now() > expires) {
        return json({ error: "The free access ended on Sunday. Please tap Request access or message Manika." }, 410);
      }
      if (code !== String(env.JOURNAL_CODE || "").toLowerCase()) {
        await noteAttempt(env, ip, "claim");
        return json({ error: "That code is not right. Please check the code shared in the workshop." }, 403);
      }

      const pk = phoneKey(whatsapp);
      const ckey = `claim:${pk}`;
      const existing = JSON.parse((await env.JOURNAL.get(ckey)) || "null");
      if (existing && existing.claims >= MAX_CLAIMS_PER_NUMBER) {
        return json({ error: "You have already downloaded your journal. Please tap Request access if you need it again." }, 429);
      }
      const now = new Date().toISOString();
      await env.JOURNAL.put(
        ckey,
        JSON.stringify({
          name,
          whatsapp,
          email,
          rating,
          takeaway,
          wantNext,
          firstAt: existing ? existing.firstAt : now,
          lastAt: now,
          claims: (existing ? existing.claims : 0) + 1,
          downloads: existing ? existing.downloads : 0,
        })
      );

      const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      await env.JOURNAL.put(`tok:${token}`, pk, { expirationTtl: TOKEN_TTL_SECONDS });
      return json({ ok: true, token });
    }

    // ---- request access (for people who attended but missed the code)
    if (url.pathname === "/api/request") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (Number(request.headers.get("content-length") || 0) > 3000) return json({ error: "Too large" }, 413);
      let data;
      try { data = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      if (data.website) return json({ ok: true });

      const name = clean(data.name, 60);
      const whatsapp = clean(data.whatsapp, 25);
      const digits = whatsapp.replace(/\D/g, "");
      if (!name || digits.length < 10 || digits.length > 15) {
        return json({ error: "Please fill in your name and WhatsApp number." }, 400);
      }
      if (await tooManyAttempts(env, ip, "req")) return json({ error: "Too many requests. Please try later." }, 429);
      await noteAttempt(env, ip, "req");

      await env.JOURNAL.put(
        `req:${phoneKey(whatsapp)}`,
        JSON.stringify({ name, whatsapp, note: clean(data.note, 200), requestedAt: new Date().toISOString() })
      );
      return json({ ok: true });
    }

    // ---- download (token required)
    if (url.pathname === "/download") {
      const token = clean(url.searchParams.get("t"), 80);
      const pk = token ? await env.JOURNAL.get(`tok:${token}`) : null;
      if (!pk) return new Response("This download link has expired. Please go back and enter your details again.", { status: 403 });

      const file = await env.JOURNAL.get("file:journal", "arrayBuffer");
      if (!file) return new Response("The journal is not available right now. Please message Manika.", { status: 503 });

      try {
        const ckey = `claim:${pk}`;
        const rec = JSON.parse((await env.JOURNAL.get(ckey)) || "null");
        if (rec) { rec.downloads = (rec.downloads || 0) + 1; rec.lastDownloadAt = new Date().toISOString(); await env.JOURNAL.put(ckey, JSON.stringify(rec)); }
      } catch {}

      return new Response(file, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": 'attachment; filename="The-FOCUS-Journal-42-Day.pdf"',
          "Cache-Control": "no-store",
        },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
