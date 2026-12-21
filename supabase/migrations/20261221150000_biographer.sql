-- Biographer: Claele's biographer branch. Same login, memories and webhook;
-- conversations with the Biographer agent also become transcripts, chapter
-- drafts in the user's chosen style, and follow-up questions.

-- One session per conversation.
alter table public.biography_sessions
  add constraint biography_sessions_conversation_id_key unique (conversation_id);

-- Chapters: where they sit in the life story, so the book can be ordered.
alter table public.biography_chapters
  add column title             text,
  add column life_period       text,   -- e.g. childhood, school, first job
  add column period_start_year int,    -- best guess, for ordering; null if unknown
  add column session_id        uuid references public.biography_sessions(id) on delete cascade;
create index biography_chapters_session_id_idx on public.biography_chapters (session_id);
create index biography_chapters_user_order_idx on public.biography_chapters (user_id, period_start_year, created_at);

-- Follow-ups: which conversation answered them.
alter table public.biography_followups
  add column answered_conversation_id text,
  add column answered_at timestamptz;
create index biography_followups_user_status_idx on public.biography_followups (user_id, status);

-- Users delete their own story pieces if they want (no insert/update: server only).
grant delete on public.biography_chapters, public.biography_followups to authenticated;
create policy "biography_chapters: own delete" on public.biography_chapters
  for delete to authenticated using ((select auth.uid()) = user_id);
create policy "biography_followups: own delete" on public.biography_followups
  for delete to authenticated using ((select auth.uid()) = user_id);

-- user_id columns of the biography tables point at auth.users, like memories.
alter table public.biography_sessions  add constraint biography_sessions_user_id_fkey  foreign key (user_id) references auth.users(id) on delete cascade;
alter table public.biography_chapters  add constraint biography_chapters_user_id_fkey  foreign key (user_id) references auth.users(id) on delete cascade;
alter table public.biography_followups add constraint biography_followups_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade;

-- Covered by the composite indexes above (same leading column).
drop index if exists public.biography_chapters_user_id_idx;
drop index if exists public.biography_followups_user_id_idx;
