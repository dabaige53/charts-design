CREATE TABLE charts.saved_queries (
    project text NOT NULL,
    board text NOT NULL,
    scope text NOT NULL,
    name text NOT NULL,
    conditions jsonb NOT NULL,
    PRIMARY KEY(project,board,scope,name),
    FOREIGN KEY(project,board) REFERENCES charts.boards(project,id) ON DELETE CASCADE
);
REVOKE ALL ON charts.saved_queries FROM PUBLIC, anon, authenticated;

CREATE TABLE charts.share_saved_queries (
    share_id text REFERENCES charts.share_annotation_scopes(id) ON DELETE CASCADE,
    board text NOT NULL,
    scope text NOT NULL,
    name text NOT NULL,
    conditions jsonb NOT NULL,
    PRIMARY KEY(share_id,board,scope,name)
);
REVOKE ALL ON charts.share_saved_queries FROM PUBLIC, anon, authenticated;

CREATE FUNCTION charts.clear_retired_queries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM charts.share_saved_queries WHERE share_id=NEW.id;
    RETURN NEW;
END $$;
CREATE TRIGGER clear_retired_queries AFTER UPDATE OF state ON charts.share_annotation_scopes
    FOR EACH ROW WHEN (NEW.state IN ('revoked','retired')) EXECUTE FUNCTION charts.clear_retired_queries();

CREATE FUNCTION public.charts_saved_queries(action text, project text DEFAULT '', payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,charts AS $$
DECLARE
    board_id text := payload->>'dashboardId';
    scope_id text := coalesce(payload->>'tableId','');
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF action IN ('query_list','query_save') THEN
        PERFORM 1 FROM charts.share_annotation_scopes s WHERE s.id=payload->>'shareId'
            AND s.state='active' AND (s.expires_at IS NULL OR s.expires_at>extract(epoch FROM clock_timestamp()))
            AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.pages) p WHERE p->>'id'=board_id)
            FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'SHARE_UNAVAILABLE'; END IF;
        IF action='query_save' THEN
            INSERT INTO charts.share_saved_queries VALUES(payload->>'shareId',board_id,scope_id,btrim(payload->>'name'),payload->'conditions')
                ON CONFLICT DO NOTHING;
            IF NOT FOUND THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
            RETURN jsonb_build_object('saved',true);
        END IF;
        RETURN jsonb_build_object('queries',coalesce((SELECT jsonb_agg(jsonb_build_object('name',q.name,'conditions',q.conditions) ORDER BY q.name)
            FROM charts.share_saved_queries q WHERE q.share_id=payload->>'shareId' AND q.board=board_id AND q.scope=scope_id),'[]'::jsonb));
    END IF;
    IF action='save' THEN
        INSERT INTO charts.saved_queries VALUES ($2,board_id,scope_id,btrim(payload->>'name'),payload->'conditions')
            ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RAISE EXCEPTION 'ALREADY_EXISTS'; END IF;
        RETURN jsonb_build_object('saved',true);
    ELSIF action='list' THEN
        RETURN jsonb_build_object('queries',coalesce((SELECT jsonb_agg(jsonb_build_object('name',q.name,'conditions',q.conditions) ORDER BY q.name)
            FROM charts.saved_queries q WHERE q.project=$2 AND q.board=board_id AND q.scope=scope_id),'[]'::jsonb));
    END IF;
    RAISE EXCEPTION 'INVALID_ARGUMENT';
END $$;
REVOKE ALL ON FUNCTION public.charts_saved_queries(text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.charts_saved_queries(text,text,jsonb) TO service_role;
