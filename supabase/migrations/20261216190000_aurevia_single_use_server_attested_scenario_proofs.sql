-- One-time consumption for server-signed AUREVIA scenario confrontation proofs.
create table if not exists public.aurevia_scenario_confrontation_proofs (
 nonce uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 expires_at timestamptz not null,
 consumed_at timestamptz not null default now()
);
create index if not exists aurevia_scenario_confrontation_proofs_expiry_idx
 on public.aurevia_scenario_confrontation_proofs(expires_at);

alter table public.aurevia_scenario_confrontation_proofs enable row level security;
revoke all on public.aurevia_scenario_confrontation_proofs from public, anon, authenticated;
grant select, insert, delete on public.aurevia_scenario_confrontation_proofs to service_role;

create or replace function public.aurevia_consume_scenario_confrontation_proof(
 p_nonce uuid,
 p_user_id uuid,
 p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
 v_inserted integer;
begin
 if p_nonce is null or p_user_id is null or p_expires_at is null
    or p_expires_at <= now()
    or p_expires_at > now() + interval '15 minutes' then
  return false;
 end if;

 delete from public.aurevia_scenario_confrontation_proofs
  where expires_at < now() - interval '30 days';

 insert into public.aurevia_scenario_confrontation_proofs(nonce,user_id,expires_at)
 values(p_nonce,p_user_id,p_expires_at)
 on conflict(nonce) do nothing;

 get diagnostics v_inserted = row_count;
 return v_inserted = 1;
end;
$$;

revoke all on function public.aurevia_consume_scenario_confrontation_proof(uuid,uuid,timestamptz)
 from public, anon, authenticated;
grant execute on function public.aurevia_consume_scenario_confrontation_proof(uuid,uuid,timestamptz)
 to service_role;


-- One analysis attestation may issue at most one confrontation proof.
create table if not exists public.aurevia_scenario_analysis_attestations (
 nonce uuid primary key,
 user_id uuid not null references auth.users(id) on delete cascade,
 expires_at timestamptz not null,
 consumed_at timestamptz not null default now()
);
create index if not exists aurevia_scenario_analysis_attestations_expiry_idx
 on public.aurevia_scenario_analysis_attestations(expires_at);

alter table public.aurevia_scenario_analysis_attestations enable row level security;
revoke all on public.aurevia_scenario_analysis_attestations from public, anon, authenticated;
grant select, insert, delete on public.aurevia_scenario_analysis_attestations to service_role;

create or replace function public.aurevia_consume_scenario_analysis_attestation(
 p_nonce uuid,
 p_user_id uuid,
 p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
 v_inserted integer;
begin
 if p_nonce is null or p_user_id is null or p_expires_at is null
    or p_expires_at <= now()
    or p_expires_at > now() + interval '5 minutes' then
  return false;
 end if;

 delete from public.aurevia_scenario_analysis_attestations
  where expires_at < now() - interval '30 days';

 insert into public.aurevia_scenario_analysis_attestations(nonce,user_id,expires_at)
 values(p_nonce,p_user_id,p_expires_at)
 on conflict(nonce) do nothing;

 get diagnostics v_inserted = row_count;
 return v_inserted = 1;
end;
$$;

revoke all on function public.aurevia_consume_scenario_analysis_attestation(uuid,uuid,timestamptz)
 from public, anon, authenticated;
grant execute on function public.aurevia_consume_scenario_analysis_attestation(uuid,uuid,timestamptz)
 to service_role;
