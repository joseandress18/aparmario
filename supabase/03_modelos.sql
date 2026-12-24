-- APARMARIO · Fase B: almacén privado para los modelos 3D (archivos .glb, máx. 25 MB)
-- Pega todo esto en Supabase > SQL Editor y pulsa "Run". Solo hay que hacerlo una vez.
-- No toca tus prendas, looks ni fotos.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('modelos', 'modelos', false, 26214400, array['model/gltf-binary']);

create policy "Ver mis modelos" on storage.objects for select to authenticated
  using (bucket_id = 'modelos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Subir mis modelos" on storage.objects for insert to authenticated
  with check (bucket_id = 'modelos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "Borrar mis modelos" on storage.objects for delete to authenticated
  using (bucket_id = 'modelos' and (storage.foldername(name))[1] = (select auth.uid())::text);

commit;
