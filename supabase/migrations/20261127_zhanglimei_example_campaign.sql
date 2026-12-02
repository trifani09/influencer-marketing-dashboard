begin;

do $$
declare
  creator_row_id bigint;
  example_campaign_id text := 'draft-zhanglimei-beauty-lifestyle';
begin
  select id
    into creator_row_id
  from public.shared_creator_records
  where platform = 'Instagram'
    and handle_key = 'zhanglimei';

  if creator_row_id is null then
    -- Existing workspaces may have this creator. Clean databases have no seed dependency.
    return;
  end if;

  insert into public.shared_campaign_records (id, record, updated_at)
  values (
    example_campaign_id,
    jsonb_build_object(
      'name', 'Beauty & Lifestyle Creator Campaign',
      'brand', 'Belum ditentukan',
      'goal', 'Brand awareness',
      'budget', null,
      'spent', 0,
      'start', 'Belum dijadwalkan',
      'end', 'Belum dijadwalkan',
      'status', 'Draft',
      'color', '#d7e8e5'
    ),
    now()
  )
  on conflict (id) do update
    set record = excluded.record,
        updated_at = excluded.updated_at;

  update public.shared_creator_records as creator
  set record = jsonb_set(
        creator.record,
        '{campaignIds}',
        coalesce(
          (
            select jsonb_agg(to_jsonb(old_ids.value))
            from jsonb_array_elements_text(
              case
                when jsonb_typeof(creator.record->'campaignIds') = 'array'
                  then creator.record->'campaignIds'
                else '[]'::jsonb
              end
            ) as old_ids(value)
            where old_ids.value not in (
              'starter-1', 'starter-2', 'starter-3', 'starter-4',
              '1', '2', '3', '4'
            )
          ),
          '[]'::jsonb
        ),
        true
      ),
      updated_at = now()
  where jsonb_typeof(creator.record->'campaignIds') = 'array';

  update public.shared_creator_records as creator
  set record = jsonb_set(
        creator.record,
        '{campaignIds}',
        case
          when coalesce(creator.record->'campaignIds', '[]'::jsonb)
            @> jsonb_build_array(example_campaign_id)
            then coalesce(creator.record->'campaignIds', '[]'::jsonb)
          else coalesce(creator.record->'campaignIds', '[]'::jsonb)
            || jsonb_build_array(example_campaign_id)
        end,
        true
      ),
      updated_at = now()
  where creator.id = creator_row_id;

  delete from public.shared_campaign_records
  where id in ('starter-1', 'starter-2', 'starter-3', 'starter-4');
end;
$$;

commit;
