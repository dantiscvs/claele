// ElevenLabs post-call webhook -> Claele memories.
//
// ElevenLabs sends `post_call_transcription` after each conversation. We:
//   1. verify the HMAC signature (ELEVENLABS_WEBHOOK_SECRET),
//   2. read user_id from the conversation's dynamic variables,
//   3. ask Claude for a few short, durable memories,
//   4. store them in public.memories, once per conversation_id.
//
// Secrets: ELEVENLABS_WEBHOOK_SECRET, ANTHROPIC_API_KEY (Edge Functions -> Secrets).
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by the platform.
// Deployed with verify_jwt = false: ElevenLabs can't send a Supabase JWT, the
// HMAC signature is the authentication.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk@1.18.0";
import { createClient } from "npm:@supabase/supabase-js@2.86.0";

const MODEL = "claude-opus-5-5";
const SIGNATURE_TOLERANCE_SECS = 30 * 60;
const MAX_TRANSCRIPT_CHARS = 200_000;
const MAX_MEMORIES = 8;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function hex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Header format: "t=<unix seconds>,v0=<hex hmac_sha256(secret, `${t}.${body}`)>"
async function verifySignature(header: string | null, body: string, secret: string) {
  if (!header) return "missing ElevenLabs-Signature header";
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!parts.t || !parts.v0 || !Number.isFinite(t)) return "malformed signature header";
  if (Math.abs(Date.now() / 1000 - t) > SIGNATURE_TOLERANCE_SECS) return "signature timestamp too old";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parts.t}.${body}`)));
  return timingSafeEqual(mac, parts.v0) ? null : "signature mismatch";
}

type Turn = { role?: string; message?: string | null };

function transcriptText(turns: Turn[], userName: string) {
  const text = turns
    .filter((t) => typeof t?.message === "string" && t.message.trim())
    .map((t) => `${t.role === "agent" ? "Claele" : userName}: ${t.message!.trim()}`)
    .join("\n");
  return text.length > MAX_TRANSCRIPT_CHARS ? text.slice(-MAX_TRANSCRIPT_CHARS) : text;
}

const MEMORY_SCHEMA = {
  type: "object",
  properties: {
    memories: {
      type: "array",
      items: {
        type: "object",
        properties: {
          memory: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["memory", "tags"],
        additionalProperties: false,
      },
    },
  },
  required: ["memories"],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You maintain the long-term memory of Claele, a voice companion.
From a conversation transcript, extract the few facts worth remembering in future conversations:
who the user is, people and events in their life, preferences, plans, ongoing projects, feelings
that matter, and things Claele promised or should follow up on.

Rules:
- At most ${MAX_MEMORIES} memories; fewer is fine, and none if nothing durable was said.
- Each memory is one short sentence in third person about the user ("Has a daughter named Ola who starts school in September").
- Skip small talk, greetings, things only Claele said, and anything already obvious from the known context.
- Write in the language the user spoke.
- tags: 1-3 short lowercase labels (e.g. "family", "work", "health", "plans", "preferences").`;

async function extractMemories(apiKey: string, userName: string, knownContext: string, transcript: string) {
  const client = new Anthropic({ apiKey });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: MEMORY_SCHEMA },
    },
    system: SYSTEM_PROMPT,
    messages: [{
      role: "user",
      content: `Known context about ${userName}:\n<context>\n${knownContext || "(none)"}\n</context>\n\nTranscript:\n<transcript>\n${transcript}\n</transcript>`,
    }],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to process this transcript");
  const text = response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const parsed = JSON.parse(text) as { memories: { memory: string; tags: string[] }[] };
  return parsed.memories
    .map((m) => ({
      memory: String(m.memory ?? "").trim().slice(0, 500),
      tags: (m.tags ?? []).map((t) => String(t).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 3),
    }))
    .filter((m) => m.memory)
    .slice(0, MAX_MEMORIES);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const raw = await req.text(); // read fully before any early return

  const secret = Deno.env.get("ELEVENLABS_WEBHOOK_SECRET");
  if (!secret) {
    return json(500, {
      error: "ELEVENLABS_WEBHOOK_SECRET is not set. Add it in Supabase: Edge Functions -> Secrets.",
    });
  }

  const sigError = await verifySignature(req.headers.get("elevenlabs-signature"), raw, secret);
  if (sigError) return json(401, { error: `invalid signature: ${sigError}` });

  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return json(400, { error: "body is not JSON" });
  }
  // Other event types (e.g. post_call_audio) are acknowledged and ignored.
  if (event?.type !== "post_call_transcription") return json(200, { ignored: event?.type ?? "unknown" });

  const data = event.data ?? {};
  const conversationId: string | undefined = data.conversation_id;
  const vars = data.conversation_initiation_client_data?.dynamic_variables ?? {};
  const userId: string | undefined = vars.user_id ?? data.user_id;
  if (!conversationId) return json(400, { error: "missing data.conversation_id" });
  if (!userId || !UUID_RE.test(userId)) return json(200, { ignored: "no valid user_id in dynamic variables" });

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) {
    return json(503, {
      error: "ANTHROPIC_API_KEY is not set. Add it in Supabase: Edge Functions -> Secrets.",
    });
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: profile } = await db.from("profiles").select("name, user_context").eq("id", userId).maybeSingle();
  if (!profile) return json(200, { ignored: "unknown user" });

  // Claim the conversation first: a retried or duplicate webhook stops here.
  const { error: claimError } = await db
    .from("processed_conversations")
    .insert({ conversation_id: conversationId, user_id: userId });
  if (claimError) {
    if (claimError.code === "23505") return json(200, { duplicate: true, conversation_id: conversationId });
    return json(500, { error: `could not record conversation: ${claimError.message}` });
  }

  const release = () => db.from("processed_conversations").delete().eq("conversation_id", conversationId);

  try {
    const transcript = transcriptText(Array.isArray(data.transcript) ? data.transcript : [], profile.name || "User");
    const memories = transcript ? await extractMemories(apiKey, profile.name || "the user", profile.user_context ?? "", transcript) : [];

    if (memories.length) {
      const { error } = await db.from("memories").insert(
        memories.map((m) => ({ ...m, user_id: userId, conversation_id: conversationId })),
      );
      if (error) throw new Error(`could not save memories: ${error.message}`);
    }
    await db.from("processed_conversations").update({ memory_count: memories.length }).eq("conversation_id", conversationId);
    return json(200, { conversation_id: conversationId, saved: memories.length });
  } catch (e) {
    await release(); // let ElevenLabs retry later
    console.error("post-call processing failed", e);
    return json(502, { error: e instanceof Error ? e.message : String(e) });
  }
});
