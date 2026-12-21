# Claele backend (Supabase)

Replaces the old n8n workflows (`claele-memory-load`, `claele-post-call`,
`claele-register`, `claele-update-context`) and the old `claule` project.

| Piece | What it does |
|---|---|
| `migrations/20261221100000_claele_schema.sql` | Tables (`profiles`, `memories`, `processed_conversations`, `biography_*`), RLS, column grants (users can't change `approved`), `handle_new_user` trigger, `get_biography_style` |
| `functions/elevenlabs-post-call` | ElevenLabs post-call webhook (`post_call_transcription`), HMAC check, Claude extracts memories into `memories`; idempotent per `conversation_id`. Deploy with `verify_jwt = false`. |
| `functions/build-profile` | Gemini export -> `profiles.user_context` via Claude; caller's own token. Deploy with `verify_jwt = false` (the function checks the token). |

Secrets (Edge Functions -> Secrets): `ANTHROPIC_API_KEY`, `ELEVENLABS_WEBHOOK_SECRET`.
Without them the functions answer with a readable error.

The HTML files hold `__SB_URL__` / `__SB_KEY__` placeholders on this branch until the
new project exists; replace them with the project URL and its publishable key.

## Status of the move (2026-12-21)

Done on branch `claude/supabase-migration`: migration, both functions, page changes,
`tests/e2e.mjs` (mock mode passes).

Still to do, once the new project `claele` (eu-west-1, free plan, in the owner's new
organization) exists:

1. Apply the migration; import data from the cluster backup
   (`db_cluster-23-09-2026@14-42-48.backup.gz`, never committed: it holds personal data):
   `biography_styles` (9), the one `auth.users` row with its password hash plus its
   `auth.identities` row (provider `email`), `profiles` (1, upsert after the trigger),
   `memories` (8). Do not carry over the old `allow_all` policies.
2. SQL tests: RLS isolation between two users, anon sees only `biography_styles`,
   a user can't set `approved`, the trigger, row counts.
3. Deploy both functions, test with a signed sample webhook and without secrets.
4. Replace the placeholders, run `node tests/e2e.mjs` in real mode, run `get_issues`.
5. Auth -> URL Configuration: Site URL `https://dantiscvs.github.io/claele/`,
   redirects `.../login.html` and `.../reset-password.html`.
6. Push to `master` only after the owner says so.
