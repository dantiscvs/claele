-- Advisor fixes after the first migration.

-- get_biography_style no longer needs SECURITY DEFINER: RLS already limits a
-- signed-in user to their own profile, styles are public, and the service role
-- bypasses RLS. Same results, no definer-rights function exposed over RPC.
create or replace function public.get_biography_style(p_user_id uuid)
returns table (
  style_id text, display_name text, structure_mode text, scene_density text,
  sentence_rhythm text, dialogue_handling text, narrator_presence text, turning_point_framing text
)
language sql stable security invoker
set search_path = ''
as $$
  select bs.id, bs.display_name, bs.structure_mode, bs.scene_density, bs.sentence_rhythm,
         bs.dialogue_handling, bs.narrator_presence, bs.turning_point_framing
  from public.profiles p
  join public.biography_styles bs on bs.id = p.biography_style_id
  where p.id = p_user_id;
$$;
revoke all on function public.get_biography_style(uuid) from public, anon;
grant execute on function public.get_biography_style(uuid) to authenticated, service_role;

-- Project-default event trigger helper (auto-enables RLS on new public tables).
-- It is not meant to be called over the API.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
