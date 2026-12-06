DO $drop_hivemind_functions$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'hive_mind_hybrid_search',
        'hive_mind_bm25_search',
        'hive_mind_semantic_search',
        'hive_mind_lexical_search',
        'hive_mind_graph_traverse',
        'hive_mind_chunk_matches_share_scope',
        'hive_mind_chunk_matches_context',
        'hive_mind_rollup_chunk_usage_daily',
        'hive_mind_event_block_mutation',
        'hive_mind_rls_tenant_check'
      )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', fn.signature);
  END LOOP;
END
$drop_hivemind_functions$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS hive_mind_event_no_update ON hive_mind_event;
--> statement-breakpoint
DROP TRIGGER IF EXISTS hive_mind_event_no_delete ON hive_mind_event;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_scene CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_perspective CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_neural_map_snapshot CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_graph_metric_cache CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_community_summary CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_community CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_graph_relation CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_entity CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_graph_entity CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_timeline_event CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_intelligence_score CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_discovery CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_expert_score CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS ci_topic_rollup CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_canonical CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_feedback CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_version CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_link CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_usage_daily CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk_usage CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_chunk CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_document CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_experience CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_episode CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_event CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_ingestion_job CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_project_membership CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_team_membership CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_subscription CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_workflow CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_collection CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_project CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_team CASCADE;
--> statement-breakpoint
DROP TABLE IF EXISTS hive_mind_config CASCADE;
