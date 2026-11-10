// progress.manikagoel.com
// L1 Weekly Progress Tracker: parents submit a weekly form (/api/submit).
// Manika's report page (/report) reads everything with a private key (REPORT_KEY secret).
// Submissions live in the L1_PROGRESS KV namespace: keys "s:<time>-<id>"; the enrolled-parent list is key "roster".

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim().slice(0, max);
const num = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== "" && v !== null ? Math.max(lo, Math.min(hi, Math.round(n))) : null;
};
const list = (v, maxItems, maxLen) => (Array.isArray(v) ? v.slice(0, maxItems).map((x) => clean(x, maxLen)).filter(Boolean) : []);

function sameKey(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const authed = (request, env) => !!env.REPORT_KEY && sameKey(request.headers.get("X-Report-Key") || "", env.REPORT_KEY);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ---- parent submits the weekly form ----
    if (url.pathname === "/api/submit") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (Number(request.headers.get("content-length") || 0) > 20000) return json({ error: "Too large" }, 413);
      let d;
      try { d = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      if (d.website) return json({ ok: true }); // honeypot

      const parentName = clean(d.parentName, 60);
      const whatsapp = clean(d.whatsapp, 25);
      const child = clean(d.child, 40);
      const digits = whatsapp.replace(/\D/g, "");
      const week = num(d.week, 1, 6);
      if (!parentName || !child || digits.length < 10 || digits.length > 15 || !week) {
        return json({ error: "Please fill in your name, WhatsApp number, child's name and the week." }, 400);
      }

      const rec = {
        parentName, whatsapp, phone10: digits.slice(-10), child, week,
        completion: clean(d.completion, 20),
        parts: list(d.parts, 8, 40),
        daysPracticed: num(d.daysPracticed, 0, 7),
        sessionLength: clean(d.sessionLength, 30),
        practiceDescribe: clean(d.practiceDescribe, 1500),
        usedInStudies: clean(d.usedInStudies, 40),
        studiesExample: clean(d.studiesExample, 1500),
        involvement: clean(d.involvement, 40),
        practisedTogether: clean(d.practisedTogether, 600),
        mindsetDays: num(d.mindsetDays, 0, 7),
        mindsetChild: clean(d.mindsetChild, 30),
        progress: num(d.progress, 1, 10),
        progressWhy: clean(d.progressWhy, 1500),
        childEnergy: num(d.childEnergy, 1, 10),
        parentEffort: num(d.parentEffort, 1, 10),
        challenges: list(d.challenges, 12, 60),
        challengeText: clean(d.challengeText, 1500),
        triedToSolve: clean(d.triedToSolve, 1500),
        supportNeeded: clean(d.supportNeeded, 1500),
        wantCall: clean(d.wantCall, 20),
        win: clean(d.win, 1000),
        submittedAt: new Date().toISOString(),
      };
      await env.L1_PROGRESS.put(`s:${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(rec));
      return json({ ok: true });
    }

    // ---- which week the shared form opens on (Manika sets it from the report page) ----
    if (url.pathname === "/api/week") {
      if (request.method === "POST") {
        if (!authed(request, env)) return json({ error: "Wrong key" }, 401);
        let d;
        try { d = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
        const w = num(d.week, 1, 6);
        if (!w) return json({ error: "Invalid week" }, 400);
        await env.L1_PROGRESS.put("currentWeek", String(w));
        return json({ ok: true, week: w });
      }
      return json({ week: num(await env.L1_PROGRESS.get("currentWeek"), 1, 6) || 1 });
    }

    // ---- Manika's report (private key required) ----
    if (url.pathname === "/api/report") {
      if (!authed(request, env)) return json({ error: "Wrong key" }, 401);
      const subs = [];
      let cursor;
      do {
        const page = await env.L1_PROGRESS.list({ prefix: "s:", cursor, limit: 1000 });
        const rows = await Promise.all(page.keys.map((k) => env.L1_PROGRESS.get(k.name)));
        rows.forEach((r) => { try { if (r) subs.push(JSON.parse(r)); } catch {} });
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
      subs.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      let roster = [];
      try { roster = JSON.parse((await env.L1_PROGRESS.get("roster")) || "[]"); } catch {}
      return json({ ok: true, submissions: subs, roster, currentWeek: num(await env.L1_PROGRESS.get("currentWeek"), 1, 6) || 1 });
    }

    if (url.pathname === "/api/roster") {
      if (!authed(request, env)) return json({ error: "Wrong key" }, 401);
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      let d;
      try { d = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      const roster = (Array.isArray(d.roster) ? d.roster : []).slice(0, 500).map((r) => ({
        parentName: clean(r.parentName, 60), child: clean(r.child, 40), phone10: clean(r.phone10, 15).replace(/\D/g, "").slice(-10),
      })).filter((r) => r.parentName || r.phone10);
      await env.L1_PROGRESS.put("roster", JSON.stringify(roster));
      return json({ ok: true, count: roster.length });
    }

    return env.ASSETS.fetch(request);
  },
};
