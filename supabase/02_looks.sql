-- APARMARIO · Fase 4: guardar Looks
-- Pega todo esto en Supabase > SQL Editor y pulsa "Run". Solo hay que hacerlo una vez.
-- No toca tus prendas, categorías ni fotos.
begin;

create table public.looks (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  nombre   text not null check (char_length(btrim(nombre)) between 1 and 80),
  -- Lista de prendas con su posición y tamaño dentro del collage, de atrás hacia delante
  piezas   jsonb not null default '[]' check (jsonb_typeof(piezas) = 'array'),
  creado   timestamptz not null default now()
);
create index looks_por_usuario on public.looks (user_id, creado);

alter table public.looks enable row level security;
create policy "Solo mis looks" on public.looks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.looks from anon;
grant select, insert, update, delete on public.looks to authenticated;

commit;
