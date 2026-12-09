-- Meu Banco de Horas: limite diário de uso da IA por conta.
-- Rode no Supabase → SQL Editor ANTES de publicar a versão que usa public.usar_ia().
-- Pode rodar de novo sem problema. Depende de public.meu_acesso() (supabase_assinaturas.sql).
--
-- As rotas /api/ler-ponto e /api/ler-folha chamam usar_ia('foto' | 'folha') com o token do
-- usuário antes de chamar o Gemini. A função confere o acesso (teste, assinatura ou vitalício),
-- soma 1 no uso do dia e diz se pode seguir. Sem resposta dela, as rotas negam.
--
-- Limites por dia (horário de Brasília): foto 50, folha 10. Contas vitalícias não têm limite.

create table if not exists public.uso_ia (
  user_id uuid not null references auth.users(id) on delete cascade,
  dia     date not null,
  tipo    text not null,
  qtd     integer not null default 0,
  primary key (user_id, dia, tipo)
);

-- Ninguém lê nem grava direto: só pela função abaixo.
alter table public.uso_ia enable row level security;
revoke all on public.uso_ia from anon, authenticated;

create or replace function public.usar_ia(p_tipo text)
returns jsonb
language plpgsql volatile security definer
set search_path = public, auth
as $$
declare
  acc   jsonb;
  lim   integer;
  usado integer;
  hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if auth.uid() is null then
    raise exception 'login necessário' using errcode = '42501';
  end if;

  lim := case p_tipo when 'foto' then 50 when 'folha' then 10 end;
  if lim is null then
    raise exception 'tipo de uso inválido' using errcode = '22023';
  end if;

  acc := public.meu_acesso();
  if not coalesce((acc ->> 'tem')::boolean, false) then
    return jsonb_build_object('permitido', false, 'motivo', 'sem_acesso');
  end if;
  if coalesce((acc ->> 'vitalicio')::boolean, false) then
    return jsonb_build_object('permitido', true, 'limite', null, 'restante', null);
  end if;

  insert into public.uso_ia (user_id, dia, tipo, qtd)
  values (auth.uid(), hoje, p_tipo, 1)
  on conflict (user_id, dia, tipo) do update set qtd = public.uso_ia.qtd + 1
  returning qtd into usado;

  if usado > lim then
    return jsonb_build_object('permitido', false, 'motivo', 'limite', 'limite', lim);
  end if;
  return jsonb_build_object('permitido', true, 'limite', lim, 'restante', lim - usado);
end;
$$;

revoke execute on function public.usar_ia(text) from public, anon;
grant execute on function public.usar_ia(text) to authenticated;

-- Limpeza: uso com mais de 60 dias não serve para nada.
delete from public.uso_ia where dia < (now() at time zone 'America/Sao_Paulo')::date - 60;

-- Conferência: deve listar a função usar_ia
select proname from pg_proc where proname = 'usar_ia';
