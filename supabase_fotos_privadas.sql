-- Meu Ponto — deixa o bucket "fotos" privado.
-- Rode DEPOIS que a versão do app com links assinados estiver no ar.
-- Cole e rode no SQL Editor do Supabase.

-- 1) Sem leitura pública por link: só o dono (com login) consegue gerar um link temporário.
update storage.buckets set public = false where id = 'fotos';

-- 2) Garante que não sobrou nenhuma política aberta de antes do login.
drop policy if exists "fotos - leitura publica" on storage.objects;
drop policy if exists "fotos - upload publico" on storage.objects;
drop policy if exists "fotos - update publico" on storage.objects;
drop policy if exists "fotos - delete publico" on storage.objects;

-- 3) Conferência: deve mostrar public = false e só as políticas "fotos - dono ...".
select id, public from storage.buckets where id = 'fotos';
select policyname, cmd, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and policyname ilike 'fotos%';
