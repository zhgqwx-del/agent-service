-- Explicit preparation for an isolated local DIANDI native-input preview database.
-- Run as the stopped database's schema operator after the ordinary Agent migrations.
CREATE TABLE IF NOT EXISTS diandi_native_input_journal (
  item_id VARCHAR(64) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  tenant_id VARCHAR(128) NOT NULL,
  owner_id VARCHAR(128) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  source_system_id VARCHAR(128) NOT NULL,
  source_id VARCHAR(128) NOT NULL,
  source_group_id VARCHAR(128) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  payload_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at_ms BIGINT NOT NULL,
  available_at_ms BIGINT NOT NULL,
  state ENUM('pending','applied','suppressed','blocked') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  memory_operation_id VARCHAR(128) NULL,
  PRIMARY KEY (item_id),
  KEY ix_diandi_native_input_due (tenant_id, owner_id, source_system_id, state, available_at_ms, item_id),
  CONSTRAINT fk_diandi_native_input_item FOREIGN KEY (item_id) REFERENCES items(item_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs;
