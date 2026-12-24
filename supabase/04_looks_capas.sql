-- APARMARIO · Looks por capas: dos imágenes de muñeco (delante y detrás) para cada prenda
-- Pega todo esto en Supabase > SQL Editor y pulsa "Run".
-- No toca tus prendas, looks ni fotos, y si lo ejecutas dos veces no pasa nada.
alter table public.prendas
  add column if not exists foto_detras text,      -- foto real por detrás
  add column if not exists zona text check (zona in ('torso', 'piernas', 'pies', 'cabeza')),
  add column if not exists muneco_delante text,   -- rutas dentro del almacén "fotos"
  add column if not exists muneco_detras  text;
notify pgrst, 'reload schema';
