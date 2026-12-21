-- Claele + Biographer schema (moved from the old "claule" project, 2026-12).
-- Differences from the old project:
--   * no "allow_all" policies: backend writes go through Edge Functions (service role)
--   * profiles: users read/update only their own row and can't change `approved`
--   * a trigger on auth.users creates the profile row
--   * processed_conversations makes the post-call webhook idempotent

-- ---------------------------------------------------------------- tables
create table public.biography_styles (
  id                    text primary key,
  display_name          text not null,
  onboarding_tagline    text not null,
  structure_mode        text not null check (structure_mode in ('chronological','thematic','in_media_res','associative','episodic')),
  scene_density         text not null check (scene_density in ('low','medium','high')),
  sentence_rhythm       text not null check (sentence_rhythm in ('short_declarative','long_flowing','mixed_varied','conversational')),
  dialogue_handling     text not null check (dialogue_handling in ('verbatim_quotes','reconstructed','minimal','rare')),
  narrator_presence     text not null check (narrator_presence in ('invisible_third','present_first_person','compiler_editor','direct_address')),
  turning_point_framing text not null check (turning_point_framing in ('chapter_break','cliffhanger','quiet_retrospective','thematic_echo','historical_context','juxtaposition')),
  sort_order            int not null default 0,
  active                boolean not null default true,
  created_at            timestamptz not null default now()
);

create table public.profiles (
  id                        uuid primary key references auth.users(id) on delete cascade,
  name                      text not null,
  email                     text,
  user_context              text default '',
  approved                  boolean default false,
  created_at                timestamptz default now(),
  biography_style_id        text not null default 'quiet_memoir' references public.biography_styles(id),
  biography_style_onboarded boolean not null default false
);
create index profiles_biography_style_id_idx on public.profiles (biography_style_id);

create table public.memories (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz default now(),
  memory          text not null,
  tags            text[] default '{}'::text[],
  user_id         uuid references auth.users(id) on delete cascade,
  conversation_id text
);
create index memories_user_created_idx on public.memories (user_id, created_at desc);

-- One row per ElevenLabs conversation already turned into memories.
create table public.processed_conversations (
  conversation_id text primary key,
  user_id         uuid references auth.users(id) on delete cascade,
  memory_count    int not null default 0,
  processed_at    timestamptz not null default now()
);
create index processed_conversations_user_id_idx on public.processed_conversations (user_id);

create table public.biography_sessions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,
  conversation_id text not null,
  style_id        text references public.biography_styles(id),
  transcript_text text not null,
  duration_secs   int default 0,
  created_at      timestamptz not null default now()
);
create table public.biography_chapters (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,
  conversation_id text not null,
  style_id        text references public.biography_styles(id),
  draft_text      text not null,
  created_at      timestamptz not null default now()
);
create table public.biography_followups (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null,
  conversation_id text not null,
  question        text not null,
  status          text not null default 'open' check (status in ('open','asked','answered')),
  created_at      timestamptz not null default now()
);
create index biography_sessions_user_id_idx  on public.biography_sessions (user_id);
create index biography_sessions_style_id_idx on public.biography_sessions (style_id);
create index biography_chapters_user_id_idx  on public.biography_chapters (user_id);
create index biography_chapters_style_id_idx on public.biography_chapters (style_id);
create index biography_followups_user_id_idx on public.biography_followups (user_id);

-- ---------------------------------------------------------------- privileges
-- Start from nothing for the API roles, then grant only what is needed.
revoke all on public.biography_styles, public.profiles, public.memories, public.processed_conversations,
              public.biography_sessions, public.biography_chapters, public.biography_followups
  from anon, authenticated;

grant select on public.biography_styles to anon, authenticated;
grant select on public.profiles to authenticated;
-- Column-level: `approved`, `id`, `email`, `created_at` are not updatable by users.
grant update (name, user_context, biography_style_id, biography_style_onboarded) on public.profiles to authenticated;
grant select on public.memories to authenticated;
grant select on public.biography_sessions, public.biography_chapters, public.biography_followups to authenticated;

-- ---------------------------------------------------------------- RLS
alter table public.biography_styles        enable row level security;
alter table public.profiles                enable row level security;
alter table public.memories                enable row level security;
alter table public.processed_conversations enable row level security;  -- no policies: service role only
alter table public.biography_sessions      enable row level security;
alter table public.biography_chapters      enable row level security;
alter table public.biography_followups     enable row level security;

create policy "biography_styles: public read" on public.biography_styles
  for select to anon, authenticated using (true);

create policy "profiles: own row" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "profiles: own row update" on public.profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "memories: own rows" on public.memories
  for select to authenticated using ((select auth.uid()) = user_id);

create policy "biography_sessions: own rows" on public.biography_sessions
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "biography_chapters: own rows" on public.biography_chapters
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "biography_followups: own rows" on public.biography_followups
  for select to authenticated using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------- functions
-- Biographer style lookup. Old version was callable by anon for any user id;
-- now a user can only look up their own style (service role: anyone).
create or replace function public.get_biography_style(p_user_id uuid)
returns table (
  style_id text, display_name text, structure_mode text, scene_density text,
  sentence_rhythm text, dialogue_handling text, narrator_presence text, turning_point_framing text
)
language sql stable security definer
set search_path = ''
as $$
  select bs.id, bs.display_name, bs.structure_mode, bs.scene_density, bs.sentence_rhythm,
         bs.dialogue_handling, bs.narrator_presence, bs.turning_point_framing
  from public.profiles p
  join public.biography_styles bs on bs.id = p.biography_style_id
  where p.id = p_user_id
    and (p_user_id = (select auth.uid()) or (select auth.role()) = 'service_role');
$$;
revoke all on function public.get_biography_style(uuid) from public, anon;
grant execute on function public.get_biography_style(uuid) to authenticated, service_role;

-- New auth user -> profile row (not approved).
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, name, email, approved)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(coalesce(new.email, ''), '@', 1), ''),
    new.email,
    false
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
