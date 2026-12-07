-- Meu Ponto — login com Supabase Auth + dados separados por usuário (RLS)
-- Cole e rode este script inteiro no SQL Editor do Supabase.
-- Pré-requisito: a conta lucasferreiraceara@gmail.com já existe em Authentication > Users.
-- Tudo o que existe hoje (kv_store, backups e fotos) passa a pertencer a essa conta.

do $$
declare
  dono uuid;
begin
  select id into dono from auth.users where email = 'lucasferreiraceara@gmail.com';
  if dono is null then
    raise exception 'Conta lucasferreiraceara@gmail.com não encontrada em auth.users';
  end if;

  -- confirma o e-mail da conta dona dos dados (dispensa o link de confirmação)
  update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = dono;

  -- 1) kv_store: dono por linha
  alter table public.kv_store add column if not exists user_id uuid references auth.users(id) on delete cascade;
  update public.kv_store set user_id = dono where user_id is null;

  -- 2) backups: dono por linha
  alter table public.backups add column if not exists user_id uuid references auth.users(id) on delete cascade;
  update public.backups set user_id = dono where user_id is null;

  -- 3) fotos já enviadas (sem dono, subidas pela chave anon) passam a ser dessa conta
  update storage.objects set owner = dono, owner_id = dono::text
   where bucket_id = 'fotos' and owner_id is null;
end $$;

-- kv_store: chave primária (usuário, chave) e acesso só ao próprio dono
alter table public.kv_store alter column user_id set not null;
alter table public.kv_store alter column user_id set default auth.uid();
alter table public.kv_store drop constraint if exists kv_store_pkey;
alter table public.kv_store add primary key (user_id, key);
alter table public.kv_store enable row level security;
revoke all on public.kv_store from anon;
grant select, insert, update, delete on public.kv_store to authenticated;
drop policy if exists "kv_store - dono" on public.kv_store;
create policy "kv_store - dono" on public.kv_store for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- backups: idem
alter table public.backups alter column user_id set not null;
alter table public.backups alter column user_id set default auth.uid();
alter table public.backups drop constraint if exists backups_pkey;
alter table public.backups add primary key (user_id, id);
alter table public.backups enable row level security;
revoke all on public.backups from anon;
grant select, insert, update, delete on public.backups to authenticated;
drop policy if exists "backups - dono" on public.backups;
create policy "backups - dono" on public.backups for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Storage: cada usuário grava na pasta <user_id>/...; arquivos antigos valem pelo dono.
-- (O bucket continua público para leitura por link, como hoje.)
drop policy if exists "fotos - leitura publica" on storage.objects;
drop policy if exists "fotos - upload publico" on storage.objects;
drop policy if exists "fotos - update publico" on storage.objects;
drop policy if exists "fotos - delete publico" on storage.objects;
drop policy if exists "fotos - dono le" on storage.objects;
drop policy if exists "fotos - dono envia" on storage.objects;
drop policy if exists "fotos - dono atualiza" on storage.objects;
drop policy if exists "fotos - dono apaga" on storage.objects;

create policy "fotos - dono le" on storage.objects for select to authenticated
  using (bucket_id = 'fotos' and (owner_id = auth.uid()::text or (storage.foldername(name))[1] = auth.uid()::text));
create policy "fotos - dono envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "fotos - dono atualiza" on storage.objects for update to authenticated
  using (bucket_id = 'fotos' and (owner_id = auth.uid()::text or (storage.foldername(name))[1] = auth.uid()::text));
create policy "fotos - dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (owner_id = auth.uid()::text or (storage.foldername(name))[1] = auth.uid()::text));

-- Checagem: deve listar as linhas com o user_id preenchido
select key, user_id, updated_at from public.kv_store;
