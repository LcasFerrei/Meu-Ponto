-- Meu Ponto: assinatura, teste grátis de 7 dias e acesso vitalício do dono.
-- Rode no Supabase → SQL Editor. Pode rodar de novo sem problema.
--
-- Quem tem acesso (função public.meu_acesso):
--   • conta criada há menos de 7 dias (teste grátis);
--   • conta marcada como vitalícia;
--   • assinatura ativa no Mercado Pago, ou cancelada mas com o mês já pago ainda valendo.
-- Sem acesso, a pessoa ainda LÊ os próprios dados (pode baixar o backup), mas não grava nada.
--
-- A tabela public.assinaturas só é escrita pelo servidor (/api/assinatura, com a
-- service_role key); o usuário só consegue ler a linha dele.

create table if not exists public.assinaturas (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  vitalicio         boolean     not null default false,
  status            text,          -- authorized | pending | paused | cancelled (Mercado Pago)
  mp_preapproval_id text,
  pago_ate          timestamptz,   -- fim do último mês pago
  atualizado_em     timestamptz not null default now()
);

alter table public.assinaturas enable row level security;
revoke all on public.assinaturas from anon, authenticated;
grant select on public.assinaturas to authenticated;
drop policy if exists "assinaturas - dono le" on public.assinaturas;
create policy "assinaturas - dono le" on public.assinaturas for select to authenticated
  using (user_id = auth.uid());

-- Situação de acesso do usuário logado
create or replace function public.meu_acesso()
returns jsonb
language sql stable security definer
set search_path = public, auth
as $$
  with u as (select id, created_at from auth.users where id = auth.uid()),
       a as (select * from public.assinaturas where user_id = auth.uid())
  select jsonb_build_object(
    'vitalicio',  coalesce((select vitalicio from a), false),
    'assinante',  coalesce((select status = 'authorized' or (pago_ate is not null and pago_ate > now()) from a), false),
    'teste_ate',  (select created_at + interval '7 days' from u),
    'tem', coalesce((select vitalicio or status = 'authorized' or (pago_ate is not null and pago_ate > now()) from a), false)
           or coalesce((select created_at + interval '7 days' > now() from u), false)
  );
$$;

create or replace function public.tem_acesso()
returns boolean
language sql stable security definer
set search_path = public, auth
as $$ select (public.meu_acesso() ->> 'tem')::boolean; $$;

revoke execute on function public.meu_acesso() from public, anon;
revoke execute on function public.tem_acesso() from public, anon;
grant execute on function public.meu_acesso() to authenticated;
grant execute on function public.tem_acesso() to authenticated;

-- Dono da plataforma: acesso vitalício
insert into public.assinaturas (user_id, vitalicio)
select id, true from auth.users where email = 'lucasferreiraceara@gmail.com'
on conflict (user_id) do update set vitalicio = true, atualizado_em = now();

-- kv_store e backups: ler sempre; gravar só com acesso
drop policy if exists "kv_store - dono" on public.kv_store;
drop policy if exists "kv_store - dono le" on public.kv_store;
drop policy if exists "kv_store - dono grava" on public.kv_store;
drop policy if exists "kv_store - dono altera" on public.kv_store;
drop policy if exists "kv_store - dono apaga" on public.kv_store;
create policy "kv_store - dono le" on public.kv_store for select to authenticated
  using (user_id = auth.uid());
create policy "kv_store - dono grava" on public.kv_store for insert to authenticated
  with check (user_id = auth.uid() and public.tem_acesso());
create policy "kv_store - dono altera" on public.kv_store for update to authenticated
  using (user_id = auth.uid() and public.tem_acesso()) with check (user_id = auth.uid() and public.tem_acesso());
create policy "kv_store - dono apaga" on public.kv_store for delete to authenticated
  using (user_id = auth.uid() and public.tem_acesso());

drop policy if exists "backups - dono" on public.backups;
drop policy if exists "backups - dono le" on public.backups;
drop policy if exists "backups - dono grava" on public.backups;
drop policy if exists "backups - dono altera" on public.backups;
drop policy if exists "backups - dono apaga" on public.backups;
create policy "backups - dono le" on public.backups for select to authenticated
  using (user_id = auth.uid());
create policy "backups - dono grava" on public.backups for insert to authenticated
  with check (user_id = auth.uid() and public.tem_acesso());
create policy "backups - dono altera" on public.backups for update to authenticated
  using (user_id = auth.uid() and public.tem_acesso()) with check (user_id = auth.uid() and public.tem_acesso());
create policy "backups - dono apaga" on public.backups for delete to authenticated
  using (user_id = auth.uid() and public.tem_acesso());

-- Fotos: enviar, trocar e apagar só com acesso (ler continua liberado para o dono)
drop policy if exists "fotos - dono envia" on storage.objects;
drop policy if exists "fotos - dono atualiza" on storage.objects;
drop policy if exists "fotos - dono apaga" on storage.objects;
create policy "fotos - dono envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = auth.uid()::text and public.tem_acesso());
create policy "fotos - dono atualiza" on storage.objects for update to authenticated
  using (bucket_id = 'fotos' and (owner_id = auth.uid()::text or (storage.foldername(name))[1] = auth.uid()::text) and public.tem_acesso());
create policy "fotos - dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (owner_id = auth.uid()::text or (storage.foldername(name))[1] = auth.uid()::text) and public.tem_acesso());

-- Conferência: deve mostrar a sua conta com vitalicio = true
select u.email, a.vitalicio, a.status, a.pago_ate
from public.assinaturas a join auth.users u on u.id = a.user_id;
