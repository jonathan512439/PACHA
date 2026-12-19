-- PACHA · migración v0.5 · vie 18 dic 2026
-- Para el proyecto que ya está en uso. NO borra filas. Se puede ejecutar más de una vez.
-- La aplica una persona del equipo en Supabase › SQL Editor. Son cuatro partes.
-- La app funciona sin esta migración: solo no muestra "Última revisión", no revisa
-- cada 30 minutos y no sabe si un aviso de WhatsApp llegó al teléfono.

-- ===========================================================================
-- 1) Latido: cuándo se revisó por última vez el boletín (lo muestra el panel)
-- ===========================================================================
create table if not exists heartbeats (
  name       text primary key,
  last_at    timestamptz not null default now(),
  ok         boolean not null,
  detail     text,
  last_ok_at timestamptz
);
alter table heartbeats enable row level security;   -- sin políticas: solo entra el servidor
grant select, insert, update, delete on heartbeats to service_role;

-- ===========================================================================
-- 2) Entregas que la comunidad marcó "No llegó" y quedaron como atendidas:
--    el reporte vuelve a "confirmado" (desde la v0.5 lo hace el bot solo)
-- ===========================================================================
update reports r
   set status = 'confirmado', attended_at = null
 where r.status = 'atendido'
   and exists (select 1 from deliveries d where d.report_id = r.id)
   and not exists (select 1 from deliveries d where d.report_id = r.id and d.confirmed_by_community is distinct from false);

-- ===========================================================================
-- 3) WhatsApp oficial: saber si cada alerta llegó al teléfono y si se leyó
-- ===========================================================================
alter table alert_deliveries add column if not exists provider_message_id text;
alter table alert_deliveries add column if not exists delivered_at timestamptz;
alter table alert_deliveries add column if not exists read_at timestamptz;
create index if not exists alert_deliveries_provider_message_id_idx
  on alert_deliveries (provider_message_id) where provider_message_id is not null;

-- ===========================================================================
-- 4) Revisión cada 30 minutos de verdad (pg_cron + pg_net, incluidos en Supabase).
--    Los cron de GitHub Actions se atrasan: entre el 22/11 y el 18/12 pasaron, en la
--    mediana, 8,7 horas entre una revisión y la siguiente.
--
--    ANTES de ejecutar esta parte, guardar el secreto UNA sola vez (mismo valor que CRON_SECRET en Vercel):
--      select vault.create_secret('PEGAR_AQUI_EL_CRON_SECRET', 'pacha_cron_secret');
--    No guardar ese valor en este archivo: el repositorio es público.
-- ===========================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Con el mismo nombre, cron.schedule reemplaza la tarea anterior. Sin el secreto, esta parte se salta con un aviso
-- (las partes 1 a 3 quedan aplicadas) y se puede ejecutar el archivo otra vez.
do $bloque$
begin
  if not exists (select 1 from vault.secrets where name = 'pacha_cron_secret') then
    raise warning 'No se programó la revisión cada 30 minutos: falta el secreto pacha_cron_secret (ver la parte 4)';
    return;
  end if;
  perform cron.schedule('pacha-revisar-senamhi', '*/30 * * * *', $tarea$
    select net.http_get(
      url := 'https://pacha-lilac.vercel.app/api/boletin/buscar',
      headers := jsonb_build_object('Authorization', 'Bearer ' ||
        (select decrypted_secret from vault.decrypted_secrets where name = 'pacha_cron_secret')),
      timeout_milliseconds := 60000
    );
  $tarea$);
end $bloque$;

-- Debe devolver una fila (pacha-revisar-senamhi). Si no devuelve ninguna, falta el secreto.
select jobname, schedule, active from cron.job where jobname = 'pacha-revisar-senamhi';

-- Comprobar (pasada media hora): cada fila es una llamada; status_code debe ser 200.
--   select created, status_code, left(content, 200) from net._http_response order by created desc limit 5;
-- Pausar:  select cron.unschedule('pacha-revisar-senamhi');
