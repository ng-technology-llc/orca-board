export const MIGRATION_V16_DROP_ISOLATION_AND_FRONT_GATE_SQL = `
  DROP TABLE IF EXISTS front_gate_pushed_commits;
  DROP TABLE IF EXISTS isolation_status;
  DROP TABLE IF EXISTS front_gate_project_repos;
  DROP TABLE IF EXISTS front_gate_audit_log;
  DROP TABLE IF EXISTS front_gate_blocked;

  DELETE FROM board_events
    WHERE kind IN ('isolation_changed', 'front_gate_changed');

  UPDATE board_events
    SET payload_json = json_remove(payload_json, '$.agent.isolationMode', '$.isolationMode')
    WHERE json_valid(payload_json) = 1
      AND (
        json_type(payload_json, '$.agent.isolationMode') IS NOT NULL
        OR json_type(payload_json, '$.isolationMode') IS NOT NULL
      );
`;
