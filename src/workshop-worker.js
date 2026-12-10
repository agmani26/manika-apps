export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/register" && request.method === "POST") {
      let data;
      try {
        data = await request.json();
      } catch {
        return json({ error: "Invalid request" }, 400);
      }

      const name = (data.name || "").toString().trim();
      const phone = (data.phone || "").toString().trim();
      const email = (data.email || "").toString().trim();

      if (!name || !phone || !email) {
        return json({ error: "Please fill in all fields." }, 400);
      }
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        return json({ error: "Please enter a valid email." }, 400);
      }

      const id = `${Date.now()}-${crypto.randomUUID()}`;
      await env.WORKSHOP_LEADS.put(
        id,
        JSON.stringify({ name, phone, email, submittedAt: new Date().toISOString() })
      );

      try {
        await sendAiSensyConfirmation(env, name, phone);
      } catch (err) {
        console.error("AiSensy send failed:", err);
      }

      return json({ ok: true });
    }

    // ---- Razorpay popup checkout: create an order (amount is fixed on the server) ----
    if (url.pathname === "/api/create-order" && request.method === "POST") {
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return json({ error: "Payments not configured" }, 503);
      let data;
      try { data = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      const name = (data.name || "").toString().trim().slice(0, 100);
      const phone = (data.phone || "").toString().trim().slice(0, 20);
      const email = (data.email || "").toString().trim().slice(0, 120);
      if (!name || !phone || !/^\S+@\S+\.\S+$/.test(email)) return json({ error: "Please fill in all fields correctly." }, 400);
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET),
        },
        body: JSON.stringify({
          amount: 9900,
          currency: "INR",
          receipt: "ffd-" + Date.now(),
          notes: { name, phone, email, workshop: "Freedom From Distraction, 6 Nov 2026" },
        }),
      });
      const order = await res.json();
      if (!res.ok || !order.id) {
        console.error("Razorpay order failed:", JSON.stringify(order));
        return json({ error: "Could not start payment" }, 502);
      }
      // Save the lead right away (unpaid) so you can follow up even if they do not finish paying
      await env.WORKSHOP_LEADS.put(
        "order-" + order.id,
        JSON.stringify({ name, phone, email, orderId: order.id, paid: false, submittedAt: new Date().toISOString() })
      );
      return json({ ok: true, order_id: order.id, key_id: env.RAZORPAY_KEY_ID, amount: order.amount });
    }

    // ---- Razorpay popup checkout: verify the payment signature, then mark the lead as paid ----
    if (url.pathname === "/api/verify-payment" && request.method === "POST") {
      if (!env.RAZORPAY_KEY_SECRET) return json({ error: "Payments not configured" }, 503);
      let d;
      try { d = await request.json(); } catch { return json({ error: "Invalid request" }, 400); }
      const orderId = (d.razorpay_order_id || "").toString();
      const paymentId = (d.razorpay_payment_id || "").toString();
      const signature = (d.razorpay_signature || "").toString();
      if (!orderId || !paymentId || !signature) return json({ error: "Invalid request" }, 400);
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.RAZORPAY_KEY_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(orderId + "|" + paymentId));
      const expected = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (expected !== signature) return json({ error: "Payment could not be verified" }, 400);
      const raw = await env.WORKSHOP_LEADS.get("order-" + orderId);
      if (raw) {
        const lead = JSON.parse(raw);
        lead.paid = true;
        lead.paymentId = paymentId;
        lead.paidAt = new Date().toISOString();
        await env.WORKSHOP_LEADS.put("order-" + orderId, JSON.stringify(lead));
        try { await sendAiSensyConfirmation(env, lead.name, lead.phone); } catch (err) { console.error("AiSensy send failed:", err); }
      }
      return json({ ok: true });
    }

    // ---- Exam Excellence Series (exam.manikagoel.com) checkout. Lives here because this worker holds the
    // Razorpay keys. Orders go to their own KV (EXAM_ORDERS) so buyers never get workshop reminders.
    if (url.pathname.startsWith("/api/exam/")) {
      const cors = {
        "Access-Control-Allow-Origin": "https://exam.manikagoel.com",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      };
      const out = (body, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method !== "POST") return out({ error: "Method not allowed" }, 405);
      if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.EXAM_ACCESS_SECRET) return out({ error: "Payments not configured" }, 503);
      let d;
      try { d = await request.json(); } catch { return out({ error: "Invalid request" }, 400); }

      if (url.pathname === "/api/exam/create-order") {
        const name = (d.name || "").toString().trim().slice(0, 100);
        const phone = (d.phone || "").toString().trim().slice(0, 20);
        const email = (d.email || "").toString().trim().slice(0, 120);
        if (!name || phone.replace(/\D/g, "").length < 10 || !/^\S+@\S+\.\S+$/.test(email)) {
          return out({ error: "Please fill in your name, WhatsApp number and email." }, 400);
        }
        const amount = Number(env.EXAM_PRICE_PAISE || 29900);
        const res = await fetch("https://api.razorpay.com/v1/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET),
          },
          body: JSON.stringify({
            amount,
            currency: "INR",
            receipt: "exam-" + Date.now(),
            notes: { name, phone, email, product: "Exam Excellence Series" },
          }),
        });
        const order = await res.json();
        if (!res.ok || !order.id) {
          console.error("Razorpay exam order failed:", JSON.stringify(order));
          return out({ error: "Could not start payment. Please try again." }, 502);
        }
        await env.EXAM_ORDERS.put(
          "order-" + order.id,
          JSON.stringify({ name, phone, email, orderId: order.id, amount, paid: false, submittedAt: new Date().toISOString() })
        );
        return out({ ok: true, order_id: order.id, key_id: env.RAZORPAY_KEY_ID, amount: order.amount });
      }

      if (url.pathname === "/api/exam/verify") {
        const orderId = (d.razorpay_order_id || "").toString();
        const paymentId = (d.razorpay_payment_id || "").toString();
        const signature = (d.razorpay_signature || "").toString();
        if (!orderId || !paymentId || !signature) return out({ error: "Invalid request" }, 400);
        const expected = await hmacHex(env.RAZORPAY_KEY_SECRET, orderId + "|" + paymentId);
        if (expected !== signature) return out({ error: "Payment could not be verified" }, 400);
        const raw = await env.EXAM_ORDERS.get("order-" + orderId);
        if (raw) {
          const o = JSON.parse(raw);
          o.paid = true;
          o.paymentId = paymentId;
          o.paidAt = new Date().toISOString();
          await env.EXAM_ORDERS.put("order-" + orderId, JSON.stringify(o));
        }
        // Access token the exam site checks (same EXAM_ACCESS_SECRET is set on both workers)
        const token = await hmacHex(env.EXAM_ACCESS_SECRET, "order:" + orderId);
        return out({ ok: true, order_id: orderId, token });
      }
      return out({ error: "Not found" }, 404);
    }

    // Clean URL for the post-registration thank-you page (the ads conversion page)
    if (url.pathname === "/thank-you" || url.pathname === "/thank-you/") {
      return env.ASSETS.fetch(new Request(new URL("/thank-you.html", url), request));
    }

    if (url.pathname.startsWith("/admin")) {
      const authFail = checkAdminAuth(request, env);
      if (authFail) return authFail;

      if (url.pathname === "/admin/toggle-joined" && request.method === "POST") {
        const form = await request.formData();
        const id = form.get("id");
        const raw = await env.WORKSHOP_LEADS.get(id);
        if (raw) {
          const lead = JSON.parse(raw);
          lead.groupJoined = !lead.groupJoined;
          await env.WORKSHOP_LEADS.put(id, JSON.stringify(lead));
        }
        return Response.redirect(new URL("/admin", url), 302);
      }

      if (url.pathname === "/admin/toggle-excluded" && request.method === "POST") {
        const form = await request.formData();
        const id = form.get("id");
        const raw = await env.WORKSHOP_LEADS.get(id);
        if (raw) {
          const lead = JSON.parse(raw);
          lead.excluded = !lead.excluded;
          await env.WORKSHOP_LEADS.put(id, JSON.stringify(lead));
        }
        return Response.redirect(new URL("/admin", url), 302);
      }

      if (url.pathname === "/admin/send-unjoined" && request.method === "POST") {
        const leads = await getAllLeads(env);
        const targets = leads.filter((l) => !l.groupJoined && !l.excluded);
        let sent = 0;
        for (const lead of targets) {
          try {
            await sendAiSensyReminder(env, lead);
            await env.WORKSHOP_LEADS.put(
              lead.id,
              JSON.stringify({ ...lead, manualReminderSentAt: new Date().toISOString() })
            );
            sent++;
          } catch (err) {
            console.error(`Manual resend failed for ${lead.id}:`, err);
          }
        }
        return Response.redirect(new URL(`/admin?sent=${sent}`, url), 302);
      }

      const leads = await getAllLeads(env);

      if (url.pathname === "/admin/export.csv") {
        return new Response(toCsv(leads), {
          headers: {
            "Content-Type": "text/csv",
            "Content-Disposition": `attachment; filename="workshop-leads.csv"`,
          },
        });
      }

      const sentCount = url.searchParams.get("sent");
      return new Response(renderAdminPage(leads, sentCount), {
        headers: { "Content-Type": "text/html" },
      });
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    // Two cron triggers (see wrangler-workshop.jsonc): every 5 minutes pulls new Facebook lead-form leads,
    // hourly sends the 24h reminders.
    if (event.cron === FB_LEADS_CRON) {
      ctx.waitUntil(pullFacebookLeads(env));
    } else {
      ctx.waitUntil(sendDueReminders(env));
    }
  },
};

const FB_LEADS_CRON = "*/5 * * * *";
const FB_MAX_ATTEMPTS = 3;

const last10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);

function isBlockedPhone(env, phone) {
  // BLOCKED_PHONES is a Cloudflare secret (comma-separated 10-digit numbers) so the numbers never sit in the code.
  const list = (env.BLOCKED_PHONES || "").split(",").map((s) => last10(s)).filter(Boolean);
  return list.includes(last10(phone));
}

// Polls the Facebook Lead Ads form for new leads and sends each one the AiSensy confirmation (with the group link).
// Free replacement for a Pabbly connection. Needs three things set on the worker:
//   FB_PAGE_TOKEN  (secret)  Facebook access token that can read the form's leads
//   FB_FORM_ID     (var)     the lead form's ID
//   FB_LEADS_AFTER (var)     ISO time; only leads created AFTER this are messaged, so old leads never get a message
async function pullFacebookLeads(env) {
  if (!env.FB_PAGE_TOKEN || !env.FB_FORM_ID || !env.FB_LEADS_AFTER) return;
  const after = new Date(env.FB_LEADS_AFTER).getTime();
  const version = env.FB_GRAPH_VERSION || "v24.0";

  let res;
  try {
    res = await fetch(
      `https://graph.facebook.com/${version}/${env.FB_FORM_ID}/leads?fields=id,created_time,field_data&limit=50`,
      { headers: { Authorization: `Bearer ${env.FB_PAGE_TOKEN}` } }
    );
  } catch (err) {
    console.error("Facebook leads fetch failed:", err);
    return;
  }
  if (!res.ok) {
    console.error(`Facebook leads ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return;
  }
  const payload = await res.json();
  const fresh = (payload.data || []).filter((l) => new Date(l.created_time).getTime() > after);
  if (!fresh.length) return;

  // Phones already registered on the landing page, so nobody gets the same message twice.
  let known = null;
  const knownPhones = async () => {
    if (!known) known = new Set((await getAllLeads(env)).map((l) => last10(l.phone)));
    return known;
  };

  for (const l of fresh.reverse()) {
    const key = `fb-${l.id}`;
    const existingRaw = await env.WORKSHOP_LEADS.get(key);
    let lead = existingRaw ? JSON.parse(existingRaw) : null;

    if (!lead) {
      const f = {};
      for (const x of l.field_data || []) f[x.name] = (x.values || [])[0] || "";
      const name = (f.full_name || f.name || [f.first_name, f.last_name].filter(Boolean).join(" ")).trim();
      const phone = (f.phone_number || f.phone || "").trim();
      const email = (f.email || "").trim();

      if (isBlockedPhone(env, phone)) {
        // Keep no personal details for someone who asked to be removed; just remember the id so it is not retried.
        await env.WORKSHOP_LEADS.put(key, JSON.stringify({ fbLeadId: l.id, submittedAt: l.created_time, excluded: true, blocked: true }));
        continue;
      }
      lead = { name, phone, email, submittedAt: l.created_time, source: "facebook-form", fbLeadId: l.id, attempts: 0 };
      if (!last10(phone)) {
        lead.excluded = true; lead.note = "no phone number on the form";
      } else if ((await knownPhones()).has(last10(phone))) {
        lead.note = "already registered on the landing page, no second message sent";
        lead.confirmationSentAt = "skipped-duplicate";
      }
    }

    if (lead.confirmationSentAt || lead.excluded || lead.attempts >= FB_MAX_ATTEMPTS) {
      if (!existingRaw) await env.WORKSHOP_LEADS.put(key, JSON.stringify(lead));
      continue;
    }

    lead.attempts = (lead.attempts || 0) + 1;
    try {
      await sendAiSensyConfirmation(env, lead.name || "there", lead.phone);
      lead.confirmationSentAt = new Date().toISOString();
      delete lead.confirmationError;
    } catch (err) {
      lead.confirmationError = String(err).slice(0, 200);
      console.error(`Facebook lead ${l.id} confirmation failed (attempt ${lead.attempts}):`, err);
    }
    await env.WORKSHOP_LEADS.put(key, JSON.stringify(lead));
  }
}

const REMINDER_DELAY_MS = 24 * 60 * 60 * 1000;

async function sendDueReminders(env) {
  const cutoff = env.REMINDER_CUTOFF ? new Date(env.REMINDER_CUTOFF) : null;
  const leads = await getAllLeads(env);
  const now = Date.now();

  for (const lead of leads) {
    if (lead.reminderSent) continue;
    const registeredAt = new Date(lead.submittedAt);
    if (cutoff && registeredAt < cutoff) continue;
    if (now - registeredAt.getTime() < REMINDER_DELAY_MS) continue;

    try {
      await sendAiSensyReminder(env, lead);
      await env.WORKSHOP_LEADS.put(
        lead.id,
        JSON.stringify({ ...lead, reminderSent: true, reminderSentAt: new Date().toISOString() })
      );
    } catch (err) {
      console.error(`Reminder failed for ${lead.id}:`, err);
    }
  }
}

async function sendAiSensyReminder(env, lead) {
  const destination = normalizeIndianPhone(lead.phone);
  const res = await fetch("https://backend.aisensy.com/campaign/t1/api/v2", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: env.AISENSY_API_KEY,
      campaignName: env.WORKSHOP_REMINDER_CAMPAIGN,
      destination,
      userName: lead.name,
      templateParams: [env.WORKSHOP_DATE_LABEL, env.WORKSHOP_JOIN_LINK],
      source: "workshop-reminder-24h",
      media: {},
      buttons: [],
      carouselCards: [],
      location: {},
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`AiSensy ${res.status}: ${body}`);
  }
}

function checkAdminAuth(request, env) {
  const auth = request.headers.get("Authorization");
  const expected = "Basic " + btoa(`manika:${env.ADMIN_PASSWORD}`);
  if (auth !== expected) {
    return new Response("Authentication required", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Workshop Admin"' },
    });
  }
  return null;
}

async function getAllLeads(env) {
  const list = await env.WORKSHOP_LEADS.list({ limit: 1000 });
  const leads = await Promise.all(
    list.keys.map(async (k) => {
      const raw = await env.WORKSHOP_LEADS.get(k.name);
      return { id: k.name, ...JSON.parse(raw) };
    })
  );
  leads.sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
  return leads;
}

function esc(str) {
  return (str || "").toString().replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function fmtIst(iso) {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true,
  });
}

function toCsv(leads) {
  const header = ["Name", "Phone", "Email", "Registered On (IST)", "WhatsApp Group Joined", "Excluded (test/duplicate)", "Reminder Sent"];
  const rows = leads.map((l) => [
    l.name, l.phone, l.email, fmtIst(l.submittedAt), l.groupJoined ? "Yes" : "No",
    l.excluded ? "Yes" : "No", (l.reminderSent || l.manualReminderSentAt) ? "Yes" : "No",
  ]);
  const escCsv = (v) => `"${(v || "").toString().replace(/"/g, '""')}"`;
  return [header, ...rows].map((r) => r.map(escCsv).join(",")).join("\r\n");
}

function renderAdminPage(leads, sentCount) {
  const total = leads.length;
  const active = leads.filter((l) => !l.excluded);
  const joined = active.filter((l) => l.groupJoined).length;
  const notJoined = active.filter((l) => !l.groupJoined);
  const rows = leads.map((l) => `
    <tr style="${l.excluded ? "opacity:.5;" : ""}">
      <td>${esc(l.name)}</td>
      <td>${esc(l.phone)}</td>
      <td>${esc(l.email)}</td>
      <td>${fmtIst(l.submittedAt)}</td>
      <td style="text-align:center;">
        <form method="POST" action="/admin/toggle-joined" style="margin:0;">
          <input type="hidden" name="id" value="${esc(l.id)}">
          <button type="submit" class="pill ${l.groupJoined ? "yes" : "no"}">
            ${l.groupJoined ? "✓ Joined" : "Not yet"}
          </button>
        </form>
      </td>
      <td style="text-align:center;">
        <span class="pill ${(l.reminderSent || l.manualReminderSentAt) ? "yes" : "no"}" style="cursor:default;">
          ${(l.reminderSent || l.manualReminderSentAt) ? "✓ Sent" : "—"}
        </span>
      </td>
      <td style="text-align:center;">
        <form method="POST" action="/admin/toggle-excluded" style="margin:0;">
          <input type="hidden" name="id" value="${esc(l.id)}">
          <button type="submit" class="pill ${l.excluded ? "no" : "yes"}">
            ${l.excluded ? "Excluded" : "Real Lead"}
          </button>
        </form>
      </td>
    </tr>`).join("");

  return `<!doctype html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow">
<title>Workshop Registrations — Admin</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#FAF3E9;color:#2B2118;margin:0;padding:24px 16px;}
  .wrap{max-width:1000px;margin:0 auto;}
  h1{font-size:22px;margin:0 0 4px;}
  .stats{display:flex;gap:18px;margin:14px 0 20px;flex-wrap:wrap;}
  .stat{background:#fff;border:1px solid #E7DCC9;border-radius:12px;padding:12px 18px;}
  .stat b{display:block;font-size:20px;}
  .actions{margin-bottom:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;}
  .actions a{background:#2B2118;color:#fff;text-decoration:none;padding:9px 16px;border-radius:8px;font-size:14px;}
  .btn-send{background:#C1573F;color:#fff;border:none;padding:9px 16px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;}
  .btn-send:disabled{background:#ccc;cursor:not-allowed;}
  .banner{background:#E8F7EE;border:1px solid #25D366;color:#175c33;padding:10px 14px;border-radius:10px;margin-bottom:14px;font-size:14px;}
  table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;font-size:13.5px;}
  th,td{padding:10px 12px;border-bottom:1px solid #E7DCC9;text-align:left;}
  th{background:#2B2118;color:#fff;font-size:12px;text-transform:uppercase;letter-spacing:.04em;}
  .pill{border:none;border-radius:100px;padding:5px 12px;font-size:12px;font-weight:600;cursor:pointer;}
  .pill.yes{background:#25D366;color:#fff;}
  .pill.no{background:#eee;color:#666;}
  @media (max-width:640px){ table,thead,tbody,tr,th,td{display:block;} thead{display:none;}
    tr{margin-bottom:12px;border:1px solid #E7DCC9;border-radius:10px;overflow:hidden;}
    td{border-bottom:none;} td::before{content:attr(data-label);font-weight:700;display:block;font-size:11px;color:#7A6F5E;} }
</style></head>
<body><div class="wrap">
  <h1>Workshop Registrations</h1>
  ${sentCount !== null && sentCount !== undefined ? `<div class="banner">✓ Reminder sent to ${esc(sentCount)} ${sentCount == 1 ? "person" : "people"} who hadn't joined yet.</div>` : ""}
  <div class="stats">
    <div class="stat"><b>${total}</b>Total entries (incl. excluded)</div>
    <div class="stat"><b>${active.length}</b>Real leads</div>
    <div class="stat"><b>${joined}</b>Joined WhatsApp group</div>
    <div class="stat"><b>${notJoined.length}</b>Not yet joined</div>
  </div>
  <div class="actions">
    <a href="/admin/export.csv">Download CSV</a>
    <form method="POST" action="/admin/send-unjoined" style="display:inline;margin:0;"
      onsubmit="return confirm('Send the join reminder to ${notJoined.length} ${notJoined.length === 1 ? "person" : "people"} who haven\\'t joined the group yet?');">
      <button type="submit" class="btn-send" ${notJoined.length === 0 ? "disabled" : ""}>
        Send Reminder to ${notJoined.length} Not-Joined Now
      </button>
    </form>
  </div>
  <table>
    <thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Registered</th><th>WhatsApp Group</th><th>Reminder</th><th>Lead Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div></body></html>`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function normalizeIndianPhone(raw) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  if (digits.length === 13 && digits.startsWith("091")) return digits.slice(1);
  return digits;
}

// The confirmation template's variables, in the order the approved AiSensy template expects them.
// CONFIRM_PARAMS is a comma-separated list of: name, date, time, link (default "name" = the original 1-variable template).
// The date and time come from the same vars as the landing page, so change them in one place per workshop.
function confirmationParams(env, name) {
  const parts = {
    name: name.split(" ")[0] || name,
    date: env.WORKSHOP_DATE_TEXT || "",
    time: env.WORKSHOP_TIME_TEXT || "",
    link: env.WORKSHOP_JOIN_LINK || "",
  };
  return (env.CONFIRM_PARAMS || "name").split(",").map((k) => parts[k.trim()] ?? "");
}

async function sendAiSensyConfirmation(env, name, phone) {
  const destination = normalizeIndianPhone(phone);
  const res = await fetch("https://backend.aisensy.com/campaign/t1/api/v2", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey: env.AISENSY_API_KEY,
      campaignName: env.WORKSHOP_CONFIRM_CAMPAIGN || "Manika Goel FFD workshop",
      destination,
      userName: name,
      templateParams: confirmationParams(env, name),
      source: "workshop-registration",
      media: {},
      buttons: [],
      carouselCards: [],
      location: {},
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`AiSensy ${res.status}: ${body}`);
  }
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
