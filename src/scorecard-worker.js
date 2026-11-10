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
          submittedAt: new Date().toISOString(),
        })
      );
      return json({ ok: true });
    }

    return env.ASSETS.fetch(request);
  },
};
