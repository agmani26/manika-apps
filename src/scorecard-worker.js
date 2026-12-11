// scorecard.manikagoel.com
// Serves the Focus Scorecard page and receives the parent's details when a
// scorecard is finished. Leads are saved in the SCORECARD_LEADS KV namespace.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/lead") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

      // keep requests small
      const len = Number(request.headers.get("content-length") || 0);
      if (len > 5000) return json({ error: "Too large" }, 413);

      let data;
      try {
        data = await request.json();
      } catch {
        return json({ error: "Invalid request" }, 400);
      }

      // hidden field that real visitors never fill in
      if (data.website) return json({ ok: true });

      const parentName = clean(data.parentName, 60);
      const whatsapp = clean(data.whatsapp, 25);
      const child = clean(data.child, 40);
      const digits = whatsapp.replace(/\D/g, "");

      if (!parentName || !child || digits.length < 10 || digits.length > 15) {
        return json({ error: "Please fill in all details." }, 400);
      }

      const areas = {};
      for (const k of ["phone", "start", "task", "memory", "calm"]) {
        const n = Number(data.areas && data.areas[k]);
        if (Number.isFinite(n)) areas[k] = Math.max(0, Math.min(100, Math.round(n)));
      }
      const overall = Number(data.overall);

      const id = `${Date.now()}-${crypto.randomUUID()}`;
      await env.SCORECARD_LEADS.put(
        id,
        JSON.stringify({
          parentName,
          whatsapp,
          child,
          age: clean(data.age, 20),
          overall: Number.isFinite(overall) ? Math.max(0, Math.min(100, Math.round(overall))) : null,
          areas,
          mainBlock: clean(data.mainBlock, 60),
          gaps: clean(data.gaps, 120),
          parentOften: Number(data.parentOften) || 0,
          aware: Number.isFinite(Number(data.aware)) ? Math.max(0, Math.min(100, Math.round(Number(data.aware)))) : null,
          awareGaps: clean(data.awareGaps, 80),
          submittedAt: new Date().toISOString(),
        })
      );
      return json({ ok: true, id });
    }

    // "Did this show you something you did not know?" — saved onto the parent's lead record
    if (url.pathname === "/api/feedback") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      const len = Number(request.headers.get("content-length") || 0);
      if (len > 3000) return json({ error: "Too large" }, 413);
      let data;
      try {
        data = await request.json();
      } catch {
        return json({ error: "Invalid request" }, 400);
      }
      const rating = clean(data.rating, 20);
      if (!["Yes, a lot", "A little", "Not really"].includes(rating)) return json({ error: "Invalid rating" }, 400);
      const feedback = { rating, surprise: clean(data.surprise, 400), at: new Date().toISOString() };

      const id = clean(data.id, 80);
      if (/^\d{13}-[0-9a-f-]{36}$/.test(id)) {
        const raw = await env.SCORECARD_LEADS.get(id);
        if (raw) {
          const rec = JSON.parse(raw);
          rec.feedback = feedback;
          await env.SCORECARD_LEADS.put(id, JSON.stringify(rec));
          return json({ ok: true });
        }
      }
      // lead id missing (e.g. the lead save had not finished): keep the feedback on its own
      await env.SCORECARD_LEADS.put(
        `fb-${Date.now()}-${crypto.randomUUID()}`,
        JSON.stringify({
          feedbackOnly: true,
          parentName: clean(data.parentName, 60),
          whatsapp: clean(data.whatsapp, 25),
          child: clean(data.child, 40),
          feedback,
        })
      );
      return json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  },
};
