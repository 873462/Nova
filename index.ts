import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Please sign in first." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const openAiKey = Deno.env.get("OPENAI_API_KEY");
    if (!supabaseUrl || !anonKey || !serviceKey) {
      return json({ error: "The Supabase Edge Function is missing server configuration." }, 503);
    }
    if (!openAiKey) return json({ error: "The AI service has not been configured yet." }, 503);

    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userError } = await authClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Your session has expired. Please sign in again." }, 401);
    const userId = userData.user.id;

    const body = await req.json();
    const message = String(body.message || "").trim().slice(0, 6000);
    if (!message) return json({ error: "Write a message for Nova first." }, 400);

    // Service-role access is server-side only. Every query is explicitly scoped to this user.
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const [tasksRes, recurringRes, eventsRes, proposalsRes] = await Promise.all([
      admin.from("planner_tasks").select("*").eq("user_id", userId).order("due_date", { ascending: true }),
      admin.from("planner_recurring").select("*").eq("user_id", userId).order("day_of_week"),
      admin.from("planner_events").select("*").eq("user_id", userId).order("starts_at"),
      admin.from("planner_proposals").select("id,title,proposal,status,created_at").eq("user_id", userId).eq("status","pending"),
    ]);
    if (tasksRes.error || recurringRes.error || eventsRes.error || proposalsRes.error) {
      return json({ error: "I couldn't load your planner data. Check the database setup." }, 500);
    }

    const today = new Date().toISOString().slice(0,10);
    const systemPrompt = `You are Nova, a practical personal planning assistant for a student.
Current date: ${today}.
You help capture assignments, understand deadlines, estimate workload cautiously, and propose realistic schedules.
Respect the user's fixed weekly commitments and already approved calendar events.
Do not invent unavailable time, dates, or task details. Ask a concise clarification if a critical date or duration is missing.
Never claim a proposal is saved to the calendar. Scheduling requires user approval.
Return ONLY valid JSON with this shape:
{
 "reply": "friendly concise answer",
 "task": null OR {"title":"...","notes":"...","due_date":"YYYY-MM-DD or null","estimated_hours":number or null,"priority":"low|medium|high","category":"School|Personal|Work|Project|Other"},
 "proposal": null OR {"title":"...","summary":"...","sessions":[{"task_title":"...","date":"YYYY-MM-DD","start_time":"HH:MM","end_time":"HH:MM","reason":"..."}]}
}
Only return task when user is clearly adding/capturing a task. Only return proposal when user asks to plan/schedule or requests a plan. A proposal must fit around recurring commitments and approved events. Keep sessions sensible, include breaks implicitly by not overpacking, and never schedule outside 07:00-22:00. If duration is missing, do not fabricate a detailed schedule; ask for it. For tasks with a deadline, finish before the due date where possible. If no viable schedule can be made, explain why in reply and set proposal null.
The user has selected monthly overview + weekly scheduling and approval before calendar updates.`;

    const context = {
      tasks: tasksRes.data,
      recurring: recurringRes.data,
      approvedEvents: eventsRes.data,
      pendingProposals: proposalsRes.data,
    };
    const aiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${openAiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `CURRENT PLANNER DATA:\n${JSON.stringify(context)}\n\nUSER MESSAGE:\n${message}` },
        ],
      }),
    });
    if (!aiResponse.ok) {
      const detail = await aiResponse.text();
      console.error("OpenAI error", detail);
      return json({ error: "Nova AI couldn't respond right now. Check the AI key and provider configuration." }, 502);
    }
    const result = await aiResponse.json();
    const raw = result.choices?.[0]?.message?.content;
    if (!raw) return json({ error: "Nova AI returned an empty response." }, 502);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return json({ error: "Nova AI returned an unreadable response. Please try again." }, 502); }

    // Store proposals as pending only. They are not added to the calendar until approved.
    let savedProposal = null;
    if (parsed.proposal && Array.isArray(parsed.proposal.sessions) && parsed.proposal.sessions.length) {
      const { data, error } = await admin.from("planner_proposals").insert({
        user_id: userId,
        title: String(parsed.proposal.title || "Proposed schedule").slice(0,160),
        proposal: parsed.proposal,
        status: "pending",
      }).select("id,title,proposal,status,created_at").single();
      if (error) return json({ error: "The proposed plan could not be saved. Check planner_proposals." }, 500);
      savedProposal = data;
    }

    return json({
      reply: String(parsed.reply || "I can help organize that."),
      task: parsed.task || null,
      proposal: savedProposal,
    });
  } catch (error) {
    console.error(error);
    return json({ error: "Unexpected Nova AI error." }, 500);
  }
});
