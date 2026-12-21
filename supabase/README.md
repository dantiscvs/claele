# Claele backend (Supabase)

Replaces the old n8n workflows (`claele-memory-load`, `claele-post-call`,
`claele-register`, `claele-update-context`) and the old `claule` project.

| Piece | What it does |
|---|---|
| `migrations/20261221100000_claele_schema.sql` | Tables (`profiles`, `memories`, `processed_conversations`, `biography_*`), RLS, column grants (users can't change `approved`), `handle_new_user` trigger, `get_biography_style` |
| `functions/elevenlabs-post-call` | ElevenLabs post-call webhook (`post_call_transcription`), HMAC check, Claude extracts memories into `memories`; idempotent per `conversation_id`. Deploy with `verify_jwt = false`. |
| `migrations/20261221150000_biographer.sql` | Biographer: chapter ordering fields, follow-up answers, own-row deletes, FKs to `auth.users` |
| `functions/build-profile` | Gemini export -> `profiles.user_context` via Claude; caller's own token. Deploy with `verify_jwt = false` (the function checks the token). |

Secrets (Edge Functions -> Secrets): `ANTHROPIC_API_KEY`, `ELEVENLABS_WEBHOOK_SECRET`,
`BIOGRAPHER_AGENT_ID` (not secret: conversations with that agent also become transcript,
chapter draft and follow-up questions; see `docs/biographer-agent.md`).
Without them the functions answer with a readable error.

Project: `claele`, ref `fzgaarcrfkdyelzrzuma`, region eu-west-2, in the owner's new
organization (free plan). The HTML files point at it with its publishable key.

## Status of the move (2026-12-21)

Done:
- both migrations applied; data imported from the cluster backup (never committed):
  9 `biography_styles`, 1 `auth.users` row with its password hash + `auth.identities`
  (`email`), 1 profile (approved), 8 memories; old `allow_all` policies not carried over
- SQL tests: RLS isolation between two users, anon sees only `biography_styles`,
  users can't set `approved`, insert memories or profiles, trigger creates unapproved profiles
- both functions deployed (`verify_jwt = false`), tested with signed sample webhooks
  (bad/old signature, other event types, unknown user, duplicate delivery, Claude failure
  releases the claim) and without secrets
- `tests/e2e.mjs` passes in mock and real mode (temporary test account, deleted)
- Auth URL configuration set; advisors clean except the intentional
  `processed_conversations` (service role only) and leaked-password protection (Pro plan)

Owner still has to: set `ANTHROPIC_API_KEY` and `ELEVENLABS_WEBHOOK_SECRET`, add the
post-call webhook in ElevenLabs, and approve `master`.
