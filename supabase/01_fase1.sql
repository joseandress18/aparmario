-- APARMARIO · Fase 1
-- Pega todo esto en Supabase > SQL Editor y pulsa "Run". Solo hay que hacerlo una vez.
begin;

-- 1) Tablas -------------------------------------------------------------
create table public.categorias (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  nombre     text not null check (char_length(btrim(nombre)) between 1 and 60),
  orden      integer not null default 0,
  creada     timestamptz not null default now(),
  unique (user_id, nombre),
  unique (id, user_id)
);

create table public.prendas (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  categoria_id uuid not null,
  nombre       text not null check (char_length(btrim(nombre)) between 1 and 80),
  color        text,
  temporada    text,
  ubicacion    text,
  notas        text,
  foto         text,              -- ruta del archivo dentro del almacén "fotos"
  creada       timestamptz not null default now(),
  -- La categoría tiene que ser del mismo usuario, y no se puede borrar si tiene prendas
  foreign key (categoria_id, user_id) references public.categorias (id, user_id)
);
create index prendas_por_categoria on public.prendas (user_id, categoria_id);

-- 2) Privacidad: cada usuario solo ve y toca lo suyo ----------------------
alter table public.categorias enable row level security;
alter table public.prendas    enable row level security;

create policy "Solo mis categorias" on public.categorias for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Solo mis prendas" on public.prendas for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Quien no ha entrado con su contraseña (anon) no tiene ningún permiso
revoke all on public.categorias, public.prendas from anon;
grant select, insert, update, delete on public.categorias, public.prendas to authenticated;

-- 3) Almacén privado de fotos (máx. 5 MB por foto) -------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']);

-- Las fotos se guardan en una carpeta con el id del usuario
create policy "Ver mis fotos" on storage.objects for select to authenticated
  using (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Subir mis fotos" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Borrar mis fotos" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (storage.foldername(name))[1] = (select auth.uid())::text);

commit;
