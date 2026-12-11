import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import {
  skillRegistryFilesystemNamespaceSha256,
  type SkillRegistryStorageCapability,
  blobS3Backend,
  blobS3NamespaceSha256,
  validateRuntimeMetricsToken,
  type BlobStorageCapability,
} from "@agent-service/protocol";
import { z } from "zod";
import type { SchemaMetadataReaderConfig } from "@agent-service/store";
import { DEFAULT_SSE_LIMITS, resolveSseLimits, type SseResourceLimits } from "@agent-service/core";
import { loadMysqlSchemaRuntimeConfig } from "./mysql-schema-config.js";
import { loadMcpConfig } from "./mcp-config.js";
import { loadMcpRegistryConfig } from "./mcp-registry-config.js";
import { parseStaticSkillsConfig } from "./skills-config.js";
import { loadToolHooksConfig } from "./hooks-config.js";
import { loadTenantHooksConfig } from "./tenant-hooks-config.js";
import { loadLifecycleHooksConfig } from "./lifecycle-hooks-config.js";
import { loadSubagentsConfig } from "./subagents-config.js";
import { loadProviderGatewayConfig } from "./provider-gateway-config.js";
import {
  loadTenantRestoreJournalConfig,
  type TenantRestoreJournalRuntimeConfig,
} from "./tenant-restore-journal-config.js";

/** Transport must remain open after the Host's bounded abort window to receive its final 409/204. */
export const ERASURE_REQUEST_TIMEOUT_MARGIN_MS = 1_000;

const Env = z.object({
  /** Process-local operational metrics, separate from durable owner telemetry. */
  METRICS_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  METRICS_BEARER_TOKEN: z.string().optional(),
  RUNNER_PORT: z.coerce.number().int().default(8787),
  RUNNER_HOST: z.string().default("127.0.0.1"),
  RUNNER_DIANDI_HISTORY_JSON: z.string().optional(),
  RUNNER_DIANDI_NATIVE_INPUT_JSON: z.string().optional(),
  RUNNER_DIANDI_NATIVE_RECOVERY_CHECKPOINT: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** Must be unique among simultaneously running replicas. Production gets a UUID when omitted. */
  RUNNER_ID: z.string().trim().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
  /** address other runners/router use to reach this runner */
  RUNNER_ADDR: z.string().trim().min(1).optional(),
  STORE: z.enum(["memory", "mysql"]).default("memory"),
  MYSQL_URL: z.string().default("mysql://root@127.0.0.1:3306/agent_service"),
  REDIS_URL: z.string().optional(),
  REDIS_PREFIX: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/).default("as"),
  /** Non-secret logical identity shared by every process that targets the same Redis namespace. */
  REDIS_NAMESPACE_ID: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
  BLOB_STORE: z.enum(["filesystem", "s3"]).default("filesystem"),
  /** Non-secret logical identity; changing it is an explicit object migration. */
  BLOB_NAMESPACE_ID: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(),
  BLOB_DIR: z.string().default("./.data/blobs"),
  /**
   * Explicit acknowledgement that this process is the only runner using BLOB_DIR.
   * The filesystem adapter is not a shared multi-replica object store.
   */
  BLOB_FILESYSTEM_SINGLE_RUNNER: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  BLOB_S3_ENDPOINT: z.string().trim().min(1).optional(),
  BLOB_S3_REGION: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).default("us-east-1"),
  BLOB_S3_BUCKET: z.string().min(3).max(63).optional(),
  BLOB_S3_PREFIX: z.string()
    .regex(/^[a-z0-9_-]{1,128}(?:\/[a-z0-9_-]{1,128})*$/)
    .max(256)
    .default("agent-service-v1"),
  BLOB_S3_FORCE_PATH_STYLE: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /**
   * Operator attestation that anonymous/public reads are denied by the bucket and its surrounding
   * account policy. Portable S3 APIs cannot prove every provider-specific public-access path.
   */
  BLOB_S3_PRIVATE_BUCKET_ACK: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /** Hard ceiling for one S3 request and response stream; durable workers retry after it expires. */
  BLOB_S3_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
  /** Optional static local credentials. Production may instead use the SDK's workload identity chain. */
  BLOB_S3_ACCESS_KEY_ID: z.string().min(1).max(128).optional(),
  BLOB_S3_SECRET_ACCESS_KEY: z.string().min(1).max(512).optional(),
  BLOB_S3_SESSION_TOKEN: z.string().min(1).max(4096).optional(),
  /** One-way database cutover acknowledgement required by every shared-store runner. */
  BLOB_STORAGE_CONTROL_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /** Writer rollout gate. Readers remain enabled while this is off. */
  BLOB_ATTACHMENTS_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /** Local orphan cleanup gate; a future shared adapter may also use it during rollout. */
  BLOB_CLEANUP_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  BLOB_MAX_BYTES: z.coerce.number().int().positive().default(1_000_000),
  BLOB_MAX_HYDRATED_BYTES: z.coerce.number().int().positive().default(4_000_000),
  BLOB_TOOL_OUTPUT_THRESHOLD_BYTES: z.coerce.number().int().nonnegative().default(64_000),
  BLOB_STAGING_TTL_MS: z.coerce.number().int().positive().default(60 * 60_000),
  BLOB_CLEANUP_POLL_MS: z.coerce.number().int().positive().default(1_000),
  BLOB_CLEANUP_LEASE_MS: z.coerce.number().int().positive().default(30_000),
  BLOB_CLEANUP_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(50),
  BLOB_CLEANUP_RETRY_BASE_MS: z.coerce.number().int().positive().default(250),
  BLOB_CLEANUP_RETRY_MAX_MS: z.coerce.number().int().positive().default(60_000),
  BLOB_CLEANUP_POISON_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  /** Only seals committed 0050 ordinary DELETE origins; never schedules physical purge. */
  SESSION_DELETE_GRACE_RECOVERY_ENABLED: z.enum(["0", "1"])
    .default("0").transform((value) => value === "1"),
  SESSION_DELETE_GRACE_RECOVERY_POLL_MS: z.coerce.number().int()
    .min(1).max(300_000).default(30_000),
  SESSION_DELETE_GRACE_RECOVERY_BATCH_SIZE: z.coerce.number().int()
    .min(1).max(100).default(25),
  /** Non-production only: one policy/hold-gated operational usage domain, never session content. */
  SESSION_USAGE_RETENTION_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0").transform((value) => value === "1"),
  SESSION_USAGE_RETENTION_WORKER_POLL_MS: z.coerce.number().int()
    .min(1).max(300_000).default(30_000),
  SESSION_USAGE_RETENTION_WORKER_BATCH_SIZE: z.coerce.number().int()
    .min(1).max(100).default(25),
  /** Durable user-erasure worker. Kept separate from request admission for drain/forward-fix. */
  ERASURE_WORKER_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /**
   * One-way historical tombstone compensation worker. Enabling it participates in the v2 fleet
   * barrier and may activate the durable cutover that rejects pre-0009 deletion writes.
   */
  LEGACY_TOMBSTONE_COMPENSATION_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Base URL of the private router control plane; required only while this worker is enabled. */
  ERASURE_ROUTER_URL: z.string().trim().min(1).optional(),
  ERASURE_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  ERASURE_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  ERASURE_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  ERASURE_WORKER_SESSION_PAGE_SIZE: z.coerce.number().int().min(1).max(200).default(100),
  ERASURE_WORKER_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  ERASURE_WORKER_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  LEGACY_TOMBSTONE_COMPENSATION_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  LEGACY_TOMBSTONE_COMPENSATION_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  LEGACY_TOMBSTONE_COMPENSATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  LEGACY_TOMBSTONE_COMPENSATION_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  LEGACY_TOMBSTONE_COMPENSATION_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** Bounded wait for a local provider/tool execution to acknowledge an erasure abort. */
  ERASURE_DRAIN_TIMEOUT_MS: z.coerce.number().int().min(1).max(28_000).default(10_000),
  /** End-to-end deadline; must exceed Host drain and the router's 15s upstream-header default. */
  ERASURE_WORKER_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(20_000),
  /** Subject erasure is additive but write-blocking; keep it off until every writer understands the gate. */
  DATA_ERASURE_REQUESTS_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  /** Independent platform-only tenant-erasure admission; never authenticated by a tenant key. */
  TENANT_ERASURE_REQUESTS_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Local credential-store revocation worker; independent from later content-purge execution. */
  TENANT_CREDENTIAL_REVOCATION_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /**
   * One-way activation gate for the versioned provider/auth credential ledger. Writers understand
   * and dual-write the schema regardless; setting this to 1 may activate its durable cutover.
   */
  CREDENTIAL_LIFECYCLE_TRACKING_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Local-only executable adapter. No production/provider adapter is implied by this fixture. */
  CREDENTIAL_TARGET_EXECUTION_ADAPTER: z.enum(["fake"]).optional(),
  TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_POLL_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_LEASE_MS:
    z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_BATCH_SIZE:
    z.coerce.number().int().min(1).max(100).default(5),
  TENANT_CREDENTIAL_TARGET_EXECUTION_MATERIALIZE_BATCH_SIZE:
    z.coerce.number().int().min(1).max(100).default(25),
  TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_BASE_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_MAX_MS:
    z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** Embedded publisher for the independent pre-destructive restore journal. */
  TENANT_RESTORE_JOURNAL_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_RESTORE_JOURNAL_WORKER_POLL_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_RESTORE_JOURNAL_WORKER_LEASE_MS:
    z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_RESTORE_JOURNAL_WORKER_BATCH_SIZE:
    z.coerce.number().int().min(1).max(100).default(5),
  TENANT_RESTORE_JOURNAL_MATERIALIZE_BATCH_SIZE:
    z.coerce.number().int().min(1).max(100).default(25),
  TENANT_RESTORE_JOURNAL_RETRY_BASE_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_RESTORE_JOURNAL_RETRY_MAX_MS:
    z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3b private local fence/drain endpoint. Code awareness is advertised even while this is off. */
  TENANT_RUNTIME_DRAIN_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Embedded durable T3b claimant. It is independent from T3a and content-purge execution. */
  TENANT_RUNTIME_REVOCATION_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_RUNTIME_DRAIN_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
  TENANT_RUNTIME_REVOCATION_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(30_000),
  TENANT_RUNTIME_REVOCATION_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_RUNTIME_REVOCATION_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_RUNTIME_REVOCATION_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_RUNTIME_REVOCATION_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_RUNTIME_REVOCATION_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_RUNTIME_REVOCATION_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3c trusted-clock structural inventory. It cannot delete or anonymize tenant data. */
  TENANT_CONTENT_INVENTORY_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_CONTENT_INVENTORY_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_CONTENT_INVENTORY_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_CONTENT_INVENTORY_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_CONTENT_INVENTORY_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_CONTENT_INVENTORY_SESSION_PAGE_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
  TENANT_CONTENT_INVENTORY_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_CONTENT_INVENTORY_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3d full-domain planning only. It cannot delete, anonymize, revoke, or complete erasure. */
  TENANT_PURGE_PLAN_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_PURGE_PLAN_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_PURGE_PLAN_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_PURGE_PLAN_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_PURGE_PLAN_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_PURGE_PLAN_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_PURGE_PLAN_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3e local execution/physical-ACK worker. Independent and default-off until 0023 rollout. */
  TENANT_PURGE_EXECUTION_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_PURGE_EXECUTION_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_PURGE_EXECUTION_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_PURGE_EXECUTION_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_PURGE_EXECUTION_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_PURGE_EXECUTION_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_PURGE_EXECUTION_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3f local database-content deletion worker. Dormant until its store contract is available. */
  TENANT_DATABASE_PURGE_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_DATABASE_PURGE_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_DATABASE_PURGE_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_DATABASE_PURGE_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_DATABASE_PURGE_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_DATABASE_PURGE_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_DATABASE_PURGE_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** T3g Redis lease/fence/stream deletion worker. Dormant until 0025 and a grave-aware fleet exist. */
  TENANT_REDIS_PURGE_WORKER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_REDIS_PURGE_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_REDIS_PURGE_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_REDIS_PURGE_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  TENANT_REDIS_PURGE_MATERIALIZE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  TENANT_REDIS_PURGE_TARGET_PAGE_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
  TENANT_REDIS_PURGE_RESTORE_PAGE_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
  TENANT_REDIS_PURGE_RESTORE_INTERVAL_MS: z.coerce.number().int()
    .min(1_000).max(86_400_000).default(60_000),
  TENANT_REDIS_PURGE_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_REDIS_PURGE_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** Bounded runner-to-router fleet check performed immediately before each tenant admission. */
  TENANT_ERASURE_BARRIER_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
  /** Canonical policy/legal-hold admin surface. This never enables destructive purge. */
  DATA_GOVERNANCE_MANAGEMENT_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Non-destructive purge-policy evaluator. Physical purge remains unavailable. */
  PURGE_POLICY_EVALUATOR_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  PURGE_POLICY_EVALUATOR_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  PURGE_POLICY_EVALUATOR_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  PURGE_POLICY_EVALUATOR_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  PURGE_POLICY_EVALUATOR_TARGET_PAGE_SIZE: z.coerce.number().int().min(1).max(1_000).default(100),
  PURGE_POLICY_EVALUATOR_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  PURGE_POLICY_EVALUATOR_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** Asynchronous user-export admission. Workers remain independently enabled while this is off. */
  DATA_EXPORT_REQUESTS_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  DATA_EXPORT_WORKER_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  DATA_EXPORT_CLEANUP_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  DATA_EXPORT_WORKER_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  DATA_EXPORT_WORKER_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  DATA_EXPORT_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(5),
  DATA_EXPORT_SNAPSHOT_PAGE_SIZE: z.coerce.number().int().min(1).max(1_000).default(200),
  DATA_EXPORT_ARTIFACT_STAGING_TTL_MS: z.coerce.number().int().min(1_000).default(15 * 60_000),
  DATA_EXPORT_WORKER_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  DATA_EXPORT_WORKER_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  DATA_EXPORT_WORKER_POISON_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(3),
  DATA_EXPORT_CLEANUP_POLL_MS: z.coerce.number().int().min(1).max(300_000).default(1_000),
  DATA_EXPORT_CLEANUP_LEASE_MS: z.coerce.number().int().min(100).max(600_000).default(30_000),
  DATA_EXPORT_CLEANUP_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(50),
  DATA_EXPORT_CLEANUP_RETRY_BASE_MS: z.coerce.number().int().min(1).max(300_000).default(250),
  DATA_EXPORT_CLEANUP_RETRY_MAX_MS: z.coerce.number().int().min(1).max(600_000).default(60_000),
  DATA_EXPORT_CLEANUP_POISON_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(3),
  DATA_EXPORT_DOWNLOAD_LEASE_MS: z.coerce.number().int().min(1_000).max(60_000).default(30_000),
  /** Exact 32-byte HMAC key bound by the generation-1 telemetry lifecycle control. */
  TENANT_TELEMETRY_REF_KEY: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  /** Local-only, future-only failed provider step + spool atomic capture; never enables disposal. */
  PERSISTED_PROVIDER_FAILURE_CAPTURE_ENABLED: z.enum(["0", "1"])
    .default("0").transform((value) => value === "1"),
  /** Embedded durable writer. Once lifecycle generation 1 is active every runner must enable it. */
  TENANT_TELEMETRY_WRITER_ENABLED: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  /** Filesystem is local-only; S3 is the shared managed-object writer target. */
  TENANT_TELEMETRY_WRITER_ADAPTER: z.enum(["filesystem", "s3"]).optional(),
  TENANT_TELEMETRY_FILESYSTEM_DIR: z.string().min(1).default("./.data/telemetry"),
  /** Explicit acknowledgement that exactly one runner owns this host-local namespace. */
  TENANT_TELEMETRY_FILESYSTEM_SINGLE_RUNNER: z.enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  TENANT_TELEMETRY_FILESYSTEM_NAMESPACE_ID:
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).optional(),
  TENANT_TELEMETRY_FILESYSTEM_FAILURE_DOMAIN_ID:
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).optional(),
  TENANT_TELEMETRY_S3_NAMESPACE_ID:
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/).optional(),
  TENANT_TELEMETRY_S3_FAILURE_DOMAIN_ID:
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/).optional(),
  TENANT_TELEMETRY_S3_ENDPOINT: z.string().trim().min(1).optional(),
  TENANT_TELEMETRY_S3_REGION:
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).default("us-east-1"),
  TENANT_TELEMETRY_S3_BUCKET: z.string().min(3).max(63).optional(),
  TENANT_TELEMETRY_S3_PREFIX: z.string()
    .regex(/^[a-z0-9][a-z0-9._-]{0,127}(?:\/[a-z0-9][a-z0-9._-]{0,127})*$/)
    .max(512)
    .default("tenant-telemetry"),
  TENANT_TELEMETRY_S3_FORCE_PATH_STYLE:
    z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  TENANT_TELEMETRY_S3_PRIVATE_BUCKET_ACK:
    z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  TENANT_TELEMETRY_S3_REQUEST_TIMEOUT_MS:
    z.coerce.number().int().min(100).max(30_000).default(5_000),
  TENANT_TELEMETRY_S3_ACCESS_KEY_ID: z.string().min(1).max(128).optional(),
  TENANT_TELEMETRY_S3_SECRET_ACCESS_KEY: z.string().min(1).max(512).optional(),
  TENANT_TELEMETRY_S3_SESSION_TOKEN: z.string().min(1).max(4_096).optional(),
  TENANT_TELEMETRY_WRITER_POLL_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_TELEMETRY_WRITER_LEASE_MS:
    z.coerce.number().int().min(100).max(600_000).default(30_000),
  TENANT_TELEMETRY_WRITER_BATCH_SIZE:
    z.coerce.number().int().min(1).max(100).default(25),
  TENANT_TELEMETRY_WRITER_RETRY_BASE_MS:
    z.coerce.number().int().min(1).max(300_000).default(1_000),
  TENANT_TELEMETRY_WRITER_RETRY_MAX_MS:
    z.coerce.number().int().min(1).max(600_000).default(60_000),
  /** 32-byte hex key that encrypts BYOK secrets at rest. No default: a silent all-zero key is worse than a crash. */
  SECRETS_MASTER_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "SECRETS_MASTER_KEY must be 64 hex chars (32 bytes)"),
  /** Dev convenience: seeds a tenant + api key on boot. Refused when NODE_ENV=production. */
  BOOTSTRAP_API_KEY: z.string().optional(),
  BOOTSTRAP_TENANT_ID: z.string().default("t_dev"),
  /** mint the first admin key for this tenant if it has none; subsequent boots do not mint another */
  ADMIN_BOOTSTRAP_TENANT: z.string().optional(),
  /**
   * Create-only destination for the first admin key. The value is runner-only authority and must
   * never be written to stdout/stderr or forwarded to the router.
   */
  ADMIN_BOOTSTRAP_OUTPUT_FILE: z.string().min(1).optional(),
  /** Shared only with routers; protects versioned runner-internal lifecycle routes. */
  INTERNAL_ROUTER_TOKEN: z.string().regex(/^[A-Za-z0-9._~-]{32,256}$/).optional(),
  NODE_ENV: z.string().optional(),
  MAX_BODY_BYTES: z.coerce.number().int().positive().default(1_000_000),
  SKILL_REGISTRY_ENABLED: z.enum(["0", "1"]).default("0").transform(value => value === "1"),
  /** platform provider preset enabled for all tenants, keyed from API_KEY */
  PLATFORM_PROVIDER: z.string().default("dashscope"),
  API_KEY: z.string().optional(),
  API_BASE_URL: z.string().optional(),
  DEFAULT_MODEL: z.string().optional(),
  LEASE_TTL_MS: z.coerce.number().int().default(30_000),
  LEASE_HOLD_MS: z.coerce.number().int().default(60_000),
  APPROVAL_TTL_MS: z.coerce.number().int().default(10 * 60_000),
  SSE_HEARTBEAT_MS: z.coerce.number().int().positive().max(2_147_483_647).default(10_000),
  SSE_MAX_QUEUED_EVENTS: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxQueuedEvents),
  SSE_MAX_QUEUED_BYTES: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxQueuedBytes),
  SSE_MAX_FRAME_BYTES: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxFrameBytes),
  SSE_MAX_REPLAY_EVENTS: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxReplayEvents),
  SSE_MAX_REPLAY_BYTES: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxReplayBytes),
  SSE_REPLAY_TIMEOUT_MS: z.coerce.number().int().positive().max(2_147_483_647).default(DEFAULT_SSE_LIMITS.replayTimeoutMs),
  SSE_WRITE_STALL_MS: z.coerce.number().int().positive().max(2_147_483_647).default(DEFAULT_SSE_LIMITS.writeStallMs),
  SSE_MAX_CONNECTIONS: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxConnections),
  SSE_MAX_CONNECTIONS_PER_TENANT: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).default(DEFAULT_SSE_LIMITS.maxConnectionsPerTenant),
  LIFECYCLE_OUTBOX_POLL_MS: z.coerce.number().int().positive().default(250),
  LIFECYCLE_OUTBOX_LEASE_MS: z.coerce.number().int().positive().default(10_000),
  LIFECYCLE_OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(50),
  LIFECYCLE_OUTBOX_RETRY_BASE_MS: z.coerce.number().int().positive().default(250),
  LIFECYCLE_OUTBOX_RETRY_MAX_MS: z.coerce.number().int().positive().default(60_000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});
type ParsedConfig = z.infer<typeof Env>;
interface StaticSkillsRuntimeConfig {
  enabled: boolean;
  skills: ReturnType<typeof parseStaticSkillsConfig>;
}

/** Operator-only metadata parsing. No filesystem or skill-body reads happen in configuration. */
function loadStaticSkillsRuntimeConfig(env: NodeJS.ProcessEnv): StaticSkillsRuntimeConfig {
  const invalid = () => new Error("Invalid static skills operator configuration");
  const flag = env.SKILLS_ENABLED ?? "0";
  if (flag !== "0" && flag !== "1") throw invalid();
  let skills: ReturnType<typeof parseStaticSkillsConfig>;
  try { skills = parseStaticSkillsConfig(env.SKILLS_CONFIG_JSON); } catch { throw invalid(); }
  if (flag === "1" && skills.length === 0) throw invalid();
  return { enabled: flag === "1", skills };
}
export type RunnerConfig = Omit<ParsedConfig, "RUNNER_ID" | "INTERNAL_ROUTER_TOKEN"> & {
  mcp: ReturnType<typeof loadMcpConfig>;
  mcpRegistry: ReturnType<typeof loadMcpRegistryConfig>;
  skills: StaticSkillsRuntimeConfig;
  hooks: ReturnType<typeof loadToolHooksConfig>;
  tenantHooks: ReturnType<typeof loadTenantHooksConfig>;
  lifecycleHooks: ReturnType<typeof loadLifecycleHooksConfig>;
  subagents: ReturnType<typeof loadSubagentsConfig>;
  providerGateway: ReturnType<typeof loadProviderGatewayConfig>;
  /** One validated runner-local observation budget shared by Host and HTTP transport. */
  sseLimits: Readonly<SseResourceLimits>;
  /** Explicit least-privilege runtime metadata identity; never one-shot operator authority. */
  mysqlSchemaMetadata?: SchemaMetadataReaderConfig;
  RUNNER_ID: string;
  INTERNAL_ROUTER_TOKEN: string;
  runnerAddr: string;
  /** The bundled filesystem adapter is readable only in an explicitly single-runner local topology. */
  dataExportArtifactsReadable: boolean;
  /** Present only for a cross-runner object namespace whose exact identity can be fleet-checked. */
  blobStorage?: BlobStorageCapability;
  skillRegistryStorage?: SkillRegistryStorageCapability;
  /** Independent append-only restore journal; physical locators remain runner-local. */
  tenantRestoreJournal?: TenantRestoreJournalRuntimeConfig;
};

const LOCAL_INTERNAL_ROUTER_TOKEN = "agent-service-local-router-token-v1";

const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const TENANT_TELEMETRY_FILESYSTEM_ENV_KEYS = [
  "TENANT_TELEMETRY_FILESYSTEM_DIR",
  "TENANT_TELEMETRY_FILESYSTEM_SINGLE_RUNNER",
  "TENANT_TELEMETRY_FILESYSTEM_NAMESPACE_ID",
  "TENANT_TELEMETRY_FILESYSTEM_FAILURE_DOMAIN_ID",
] as const;
const TENANT_TELEMETRY_S3_ENV_KEYS = [
  "TENANT_TELEMETRY_S3_NAMESPACE_ID",
  "TENANT_TELEMETRY_S3_FAILURE_DOMAIN_ID",
  "TENANT_TELEMETRY_S3_ENDPOINT",
  "TENANT_TELEMETRY_S3_REGION",
  "TENANT_TELEMETRY_S3_BUCKET",
  "TENANT_TELEMETRY_S3_PREFIX",
  "TENANT_TELEMETRY_S3_FORCE_PATH_STYLE",
  "TENANT_TELEMETRY_S3_PRIVATE_BUCKET_ACK",
  "TENANT_TELEMETRY_S3_REQUEST_TIMEOUT_MS",
  "TENANT_TELEMETRY_S3_ACCESS_KEY_ID",
  "TENANT_TELEMETRY_S3_SECRET_ACCESS_KEY",
  "TENANT_TELEMETRY_S3_SESSION_TOKEN",
] as const;

function validateAdvertisedAddress(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value.includes("://") ? value : `http://${value}`);
  } catch {
    throw new Error("RUNNER_ADDR must be a routable host[:port] or http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("RUNNER_ADDR must use http or https when a URL scheme is present");
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host || WILDCARD_HOSTS.has(host)) {
    throw new Error("RUNNER_ADDR must advertise a routable host, not a wildcard bind address");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
    throw new Error("RUNNER_ADDR must not contain credentials, a path, query parameters, or a fragment");
  }
  return value.replace(/\/+$/, "");
}

function validateErasureRouterUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("ERASURE_ROUTER_URL must be an http(s) base URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("ERASURE_ROUTER_URL must be an http(s) base URL");
  }
  if (
    !parsed.hostname
    || parsed.username
    || parsed.password
    || (parsed.pathname && parsed.pathname !== "/")
    || parsed.search
    || parsed.hash
    || value.includes("?")
    || value.includes("#")
  ) {
    throw new Error(
      "ERASURE_ROUTER_URL must not contain credentials, a path, query parameters, or a fragment",
    );
  }
  return parsed.origin;
}

function validateS3Bucket(value: string): string {
  if (
    !/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/.test(value)
    || value.includes("..")
    || value.includes(".-")
    || value.includes("-.")
    || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)
  ) throw new Error("BLOB_S3_BUCKET must be a safe DNS-style bucket name");
  return value;
}

function validateS3Endpoint(value: string, production: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("BLOB_S3_ENDPOINT must be an absolute http(s) origin");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("BLOB_S3_ENDPOINT must be an absolute http(s) origin");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== "/")) {
    throw new Error("BLOB_S3_ENDPOINT must not contain credentials, a path, query parameters, or a fragment");
  }
  if (production && parsed.protocol !== "https:") {
    throw new Error("BLOB_S3_ENDPOINT must use https in production");
  }
  return parsed.origin;
}

function validateTenantTelemetryS3Bucket(value: string): string {
  if (
    value.length < 3
    || value.length > 63
    || !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(value)
    || value.includes("..")
    || value.includes(".-")
    || value.includes("-.")
    || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)
  ) throw new Error("TENANT_TELEMETRY_S3_BUCKET must be a safe DNS-style bucket name");
  return value;
}

function validateTenantTelemetryS3Endpoint(value: string, production: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("TENANT_TELEMETRY_S3_ENDPOINT must be a credential-free http(s) origin");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    || !parsed.hostname
    || parsed.username
    || parsed.password
    || (parsed.pathname && parsed.pathname !== "/")
    || parsed.search
    || parsed.hash
  ) {
    throw new Error("TENANT_TELEMETRY_S3_ENDPOINT must be a credential-free http(s) origin");
  }
  if (production && parsed.protocol !== "https:") {
    throw new Error("TENANT_TELEMETRY_S3_ENDPOINT must use https in production");
  }
  if (!production && parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      "TENANT_TELEMETRY_S3_ENDPOINT may use http only for an explicit loopback local test",
    );
  }
  return parsed.origin;
}

function firstConfiguredKey(
  env: NodeJS.ProcessEnv,
  keys: readonly string[],
): string | undefined {
  return keys.find((key) => env[key] !== undefined);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  if (Reflect.ownKeys(env).some(key => typeof key === "string" && key.startsWith("AUTHORITY_"))) {
    throw new Error("Session authority operator configuration is not allowed in runtime");
  }
  if (Object.hasOwn(env, "PROVIDER_GATEWAY_POLICY_SHA256")) throw new Error("Provider gateway fleet expectation is router-only");
  if (env.SKILL_REGISTRY_OPERATOR_TOKEN !== undefined) {
    throw new Error("SKILL_REGISTRY_OPERATOR_TOKEN is router-only");
  }
  if (env.MCP_REGISTRY_OPERATOR_TOKEN !== undefined) {
    throw new Error("MCP_REGISTRY_OPERATOR_TOKEN is router-only");
  }
  const backupCatalogAuthorityKey = Object.keys(env).find((key) => (
    key.startsWith("BACKUP_CATALOG_") || key.startsWith("TENANT_BACKUP_CATALOG_")
      || key.startsWith("BACKUP_ARTIFACT_") || key.startsWith("BACKUP_MYSQL")
      || key.startsWith("BACKUP_RESTORE_")
  ) && env[key] !== undefined);
  if (backupCatalogAuthorityKey) {
    throw new Error(
      `${backupCatalogAuthorityKey} is one-shot backup-catalog authority and must not enter the runner process`,
    );
  }
  const telemetryLifecycleAuthorityKey = Object.keys(env).find((key) => (
    (key.startsWith("TELEMETRY_LIFECYCLE_") || key.startsWith("TELEMETRY_CAPTURE_")
      || key === "TENANT_TELEMETRY_OPERATOR_REF_KEY_FILE") && env[key] !== undefined
  ));
  if (telemetryLifecycleAuthorityKey) {
    throw new Error(
      `${telemetryLifecycleAuthorityKey} is one-shot telemetry-lifecycle authority and must not enter the runner process`,
    );
  }
  if (
    env.TENANT_ERASURE_OPERATOR_TOKEN !== undefined
    || env.TENANT_ERASURE_OPERATOR_ID !== undefined
  ) {
    throw new Error(
      "TENANT_ERASURE_OPERATOR_TOKEN and TENANT_ERASURE_OPERATOR_ID are router-only and must not enter a runner process",
    );
  }
  const c = Env.parse(env);
  const mysqlSchemaMetadata = loadMysqlSchemaRuntimeConfig(env, c.STORE);
  const mcpRegistry = loadMcpRegistryConfig(env);
  const tenantHooks = loadTenantHooksConfig(env);
  const lifecycleHooks = loadLifecycleHooksConfig(env);
  const subagents = loadSubagentsConfig(env);
  const providerGateway = loadProviderGatewayConfig(env);
  if (tenantHooks.masterKeyFile && mcpRegistry.credentialKeyFile
    && resolve(tenantHooks.masterKeyFile) === resolve(mcpRegistry.credentialKeyFile)) {
    throw new Error("Managed tenant hooks require an independent master key file");
  }
  if (mcpRegistry.enabled && (c.STORE !== "mysql" || !c.REDIS_URL || !c.REDIS_NAMESPACE_ID)) {
    throw new Error("Managed MCP requires MySQL and an explicit Redis connection and namespace");
  }
  if (subagents.enabled && (c.STORE !== "mysql" || !c.REDIS_URL || !c.REDIS_NAMESPACE_ID)) {
    throw new Error("Subagents require MySQL and an explicit Redis connection and namespace");
  }
  if (c.METRICS_ENABLED || c.METRICS_BEARER_TOKEN !== undefined) {
    validateRuntimeMetricsToken(c.METRICS_BEARER_TOKEN, [
      c.INTERNAL_ROUTER_TOKEN ?? LOCAL_INTERNAL_ROUTER_TOKEN,
      c.BOOTSTRAP_API_KEY, env.API_KEY, env.SECRETS_MASTER_KEY,
      env.ROUTER_ADMIN_TOKEN, env.TENANT_ERASURE_OPERATOR_TOKEN,
    ]);
  }
  const production = c.NODE_ENV === "production";
  if (env.PERSISTED_PROVIDER_FAILURE_CAPTURE_FLEET_ENABLED !== undefined) {
    throw new Error("PERSISTED_PROVIDER_FAILURE_CAPTURE_FLEET_ENABLED is router-only");
  }
  if (c.PERSISTED_PROVIDER_FAILURE_CAPTURE_ENABLED) {
    if (production) throw new Error("PERSISTED_PROVIDER_FAILURE_CAPTURE_ENABLED is local-only");
    if (c.STORE !== "mysql" || !c.RUNNER_ID || !c.ERASURE_ROUTER_URL
      || !c.TENANT_TELEMETRY_WRITER_ENABLED || c.TENANT_TELEMETRY_WRITER_ADAPTER !== "s3"
      || !c.TENANT_TELEMETRY_REF_KEY) {
      throw new Error("persisted provider capture requires MySQL, an explicit stable RUNNER_ID, router URL, and the keyed S3 writer");
    }
  }
  const s3Endpoint = c.BLOB_S3_ENDPOINT === undefined
    ? undefined
    : validateS3Endpoint(c.BLOB_S3_ENDPOINT, production);
  const telemetryFilesystemSetting = firstConfiguredKey(
    env,
    TENANT_TELEMETRY_FILESYSTEM_ENV_KEYS,
  );
  const telemetryS3Setting = firstConfiguredKey(env, TENANT_TELEMETRY_S3_ENV_KEYS);
  if (c.TENANT_TELEMETRY_WRITER_ADAPTER === "filesystem"
    && telemetryS3Setting !== undefined) {
    throw new Error(
      `${telemetryS3Setting} cannot be combined with TENANT_TELEMETRY_WRITER_ADAPTER=filesystem`,
    );
  }
  if (c.TENANT_TELEMETRY_WRITER_ADAPTER === "s3"
    && telemetryFilesystemSetting !== undefined) {
    throw new Error(
      `${telemetryFilesystemSetting} cannot be combined with TENANT_TELEMETRY_WRITER_ADAPTER=s3`,
    );
  }
  if (c.TENANT_TELEMETRY_WRITER_ADAPTER === undefined
    && (telemetryFilesystemSetting !== undefined || telemetryS3Setting !== undefined)) {
    throw new Error(
      "telemetry adapter settings require TENANT_TELEMETRY_WRITER_ADAPTER=filesystem or s3",
    );
  }
  const tenantTelemetryS3Endpoint = c.TENANT_TELEMETRY_S3_ENDPOINT === undefined
    ? undefined
    : validateTenantTelemetryS3Endpoint(c.TENANT_TELEMETRY_S3_ENDPOINT, production);
  if ((c.TENANT_TELEMETRY_S3_ACCESS_KEY_ID === undefined)
    !== (c.TENANT_TELEMETRY_S3_SECRET_ACCESS_KEY === undefined)) {
    throw new Error(
      "TENANT_TELEMETRY_S3_ACCESS_KEY_ID and TENANT_TELEMETRY_S3_SECRET_ACCESS_KEY "
        + "must be configured together",
    );
  }
  if (c.TENANT_TELEMETRY_S3_SESSION_TOKEN !== undefined
    && c.TENANT_TELEMETRY_S3_ACCESS_KEY_ID === undefined) {
    throw new Error("TENANT_TELEMETRY_S3_SESSION_TOKEN requires static S3 credentials");
  }
  let tenantTelemetryS3Bucket: string | undefined;
  if (c.TENANT_TELEMETRY_WRITER_ADAPTER === "s3") {
    if (!c.TENANT_TELEMETRY_S3_NAMESPACE_ID
      || !c.TENANT_TELEMETRY_S3_FAILURE_DOMAIN_ID
      || !c.TENANT_TELEMETRY_S3_BUCKET) {
      throw new Error(
        "S3 telemetry writer requires bucket, namespace, and failure-domain identities",
      );
    }
    tenantTelemetryS3Bucket = validateTenantTelemetryS3Bucket(
      c.TENANT_TELEMETRY_S3_BUCKET,
    );
    if (tenantTelemetryS3Bucket === c.BLOB_S3_BUCKET) {
      throw new Error("TENANT_TELEMETRY_S3_BUCKET must be distinct from BLOB_S3_BUCKET");
    }
    if (tenantTelemetryS3Bucket === env.RESTORE_JOURNAL_S3_BUCKET) {
      throw new Error(
        "TENANT_TELEMETRY_S3_BUCKET must be distinct from RESTORE_JOURNAL_S3_BUCKET",
      );
    }
    if (!c.TENANT_TELEMETRY_S3_PRIVATE_BUCKET_ACK) {
      throw new Error(
        "TENANT_TELEMETRY_S3_PRIVATE_BUCKET_ACK=1 is required after verifying that "
          + "anonymous/public access is denied",
      );
    }
    if (c.STORE !== "mysql") {
      throw new Error("STORE=mysql is required when TENANT_TELEMETRY_WRITER_ADAPTER=s3");
    }
    if (!c.TENANT_TELEMETRY_REF_KEY) {
      throw new Error(
        "TENANT_TELEMETRY_REF_KEY is required when TENANT_TELEMETRY_WRITER_ADAPTER=s3",
      );
    }
  }
  if ((c.BLOB_S3_ACCESS_KEY_ID === undefined) !== (c.BLOB_S3_SECRET_ACCESS_KEY === undefined)) {
    throw new Error("BLOB_S3_ACCESS_KEY_ID and BLOB_S3_SECRET_ACCESS_KEY must be configured together");
  }
  if (c.BLOB_S3_SESSION_TOKEN !== undefined && c.BLOB_S3_ACCESS_KEY_ID === undefined) {
    throw new Error("BLOB_S3_SESSION_TOKEN requires static S3 credentials");
  }
  let blobStorage: BlobStorageCapability | undefined;
  if (c.BLOB_STORE === "s3") {
    if (!c.BLOB_NAMESPACE_ID) throw new Error("BLOB_NAMESPACE_ID is required when BLOB_STORE=s3");
    if (!c.BLOB_S3_BUCKET) throw new Error("BLOB_S3_BUCKET is required when BLOB_STORE=s3");
    const bucket = validateS3Bucket(c.BLOB_S3_BUCKET);
    const namespaceSha256 = blobS3NamespaceSha256(
      c.BLOB_NAMESPACE_ID,
      bucket,
      c.BLOB_S3_PREFIX,
    );
    blobStorage = {
      backend: blobS3Backend(namespaceSha256),
      shared: true,
      namespaceSha256,
      controlGeneration: 1,
    };
    if (c.BLOB_FILESYSTEM_SINGLE_RUNNER) {
      throw new Error("BLOB_FILESYSTEM_SINGLE_RUNNER must be 0 when BLOB_STORE=s3");
    }
  }
  if (c.BLOB_STORE === "s3" && !c.BLOB_STORAGE_CONTROL_ENABLED) {
    throw new Error("BLOB_STORAGE_CONTROL_ENABLED=1 is required when BLOB_STORE=s3");
  }
  let skillRegistryStorage: SkillRegistryStorageCapability | undefined;
  if (c.SKILL_REGISTRY_ENABLED) {
    if (c.BLOB_STORE === "s3" && blobStorage) {
      const { backend, shared, namespaceSha256 } = blobStorage; skillRegistryStorage = { backend, shared, namespaceSha256 };
    } else {
      if (!c.BLOB_FILESYSTEM_SINGLE_RUNNER || !c.BLOB_NAMESPACE_ID || production) {
        throw new Error("Filesystem skill registry requires an explicit single local runner and namespace");
      }
      skillRegistryStorage = { backend: "filesystem-v1", shared: false,
        namespaceSha256: skillRegistryFilesystemNamespaceSha256(c.BLOB_NAMESPACE_ID) };
    }
  }
  if (c.BLOB_STORE === "s3" && c.STORE !== "mysql") {
    throw new Error("STORE=mysql is required when BLOB_STORE=s3 so the storage cutover is durable");
  }
  if (production && c.BLOB_STORE === "s3" && !c.BLOB_S3_PRIVATE_BUCKET_ACK) {
    throw new Error(
      "BLOB_S3_PRIVATE_BUCKET_ACK=1 is required in production after independently verifying "
        + "that anonymous/public bucket access is denied",
    );
  }
  if (c.BLOB_STORE === "filesystem" && c.BLOB_STORAGE_CONTROL_ENABLED) {
    throw new Error("BLOB_STORAGE_CONTROL_ENABLED must be 0 when BLOB_STORE=filesystem");
  }
  const tenantRestoreJournal = loadTenantRestoreJournalConfig(env, {
    production,
    store: c.STORE,
    ...(c.BLOB_STORE === "s3" && c.BLOB_S3_BUCKET !== undefined
      ? { blobS3Bucket: validateS3Bucket(c.BLOB_S3_BUCKET) }
      : {}),
  });
  if (c.TENANT_RESTORE_JOURNAL_WORKER_ENABLED && tenantRestoreJournal === undefined) {
    throw new Error(
      "RESTORE_JOURNAL_ADAPTER=s3 is required before "
        + "TENANT_RESTORE_JOURNAL_WORKER_ENABLED=1",
    );
  }
  if (c.TENANT_RUNTIME_DRAIN_ENABLED && !c.RUNNER_ID) {
    throw new Error(
      "RUNNER_ID is required when TENANT_RUNTIME_DRAIN_ENABLED=1 so the configured fleet slot "
        + "keeps one stable logical identity across process boots",
    );
  }
  if (production && c.BOOTSTRAP_API_KEY) {
    throw new Error("BOOTSTRAP_API_KEY must not be set when NODE_ENV=production: seed tenants through an admin path instead");
  }
  if (c.BOOTSTRAP_API_KEY && c.ADMIN_BOOTSTRAP_TENANT) {
    throw new Error(
      "BOOTSTRAP_API_KEY and ADMIN_BOOTSTRAP_TENANT are mutually exclusive bootstrap paths",
    );
  }
  if (c.ADMIN_BOOTSTRAP_OUTPUT_FILE && !c.ADMIN_BOOTSTRAP_TENANT) {
    throw new Error(
      "ADMIN_BOOTSTRAP_OUTPUT_FILE requires ADMIN_BOOTSTRAP_TENANT",
    );
  }
  if (c.ADMIN_BOOTSTRAP_TENANT && !c.ADMIN_BOOTSTRAP_OUTPUT_FILE) {
    throw new Error(
      "ADMIN_BOOTSTRAP_OUTPUT_FILE is required with ADMIN_BOOTSTRAP_TENANT; admin keys are never emitted to process logs",
    );
  }
  if (c.ADMIN_BOOTSTRAP_OUTPUT_FILE && !isAbsolute(c.ADMIN_BOOTSTRAP_OUTPUT_FILE)) {
    throw new Error("ADMIN_BOOTSTRAP_OUTPUT_FILE must be an absolute path");
  }
  if (production && c.STORE === "memory") throw new Error("STORE=memory loses all state on restart; set STORE=mysql in production");
  if (production && !c.REDIS_URL) throw new Error("REDIS_URL is required in production: leases and event fan-out depend on it");
  if (production && !c.RUNNER_ADDR) {
    throw new Error("RUNNER_ADDR is required in production and must be reachable by the router and peer runners");
  }
  if (production && !c.INTERNAL_ROUTER_TOKEN) {
    throw new Error("INTERNAL_ROUTER_TOKEN is required in production");
  }
  if (
    c.TENANT_CREDENTIAL_REVOCATION_WORKER_ENABLED
    && !c.CREDENTIAL_LIFECYCLE_TRACKING_ENABLED
  ) {
    throw new Error(
      "CREDENTIAL_LIFECYCLE_TRACKING_ENABLED=1 is required before "
        + "TENANT_CREDENTIAL_REVOCATION_WORKER_ENABLED=1",
    );
  }
  if (c.CREDENTIAL_TARGET_EXECUTION_ADAPTER !== undefined) {
    if (production) {
      throw new Error("CREDENTIAL_TARGET_EXECUTION_ADAPTER=fake is forbidden in production");
    }
    if (c.STORE !== "memory") {
      throw new Error("STORE=memory is required for CREDENTIAL_TARGET_EXECUTION_ADAPTER=fake");
    }
    if (!c.CREDENTIAL_LIFECYCLE_TRACKING_ENABLED) {
      throw new Error(
        "CREDENTIAL_LIFECYCLE_TRACKING_ENABLED=1 is required for credential target execution",
      );
    }
    if (!c.TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED) {
      throw new Error(
        "TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED=1 is required when "
          + "CREDENTIAL_TARGET_EXECUTION_ADAPTER=fake",
      );
    }
  }
  if (c.TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED
    && c.CREDENTIAL_TARGET_EXECUTION_ADAPTER !== "fake") {
    throw new Error(
      "CREDENTIAL_TARGET_EXECUTION_ADAPTER=fake is required before enabling the local "
        + "credential target execution worker",
    );
  }
  if (production && c.BLOB_STORE === "filesystem" && (c.BLOB_ATTACHMENTS_ENABLED || c.BLOB_CLEANUP_ENABLED)) {
    throw new Error(
      "filesystem Blob writes and cleanup are unsupported in production until a shared object-store adapter is configured",
    );
  }
  if (production && c.BLOB_STORE === "filesystem" && (
    c.DATA_EXPORT_REQUESTS_ENABLED
    || c.DATA_EXPORT_WORKER_ENABLED
    || c.DATA_EXPORT_CLEANUP_ENABLED
  )) {
    throw new Error(
      "filesystem user-export artifacts are unsupported in production until a shared object-store adapter is configured",
    );
  }
  if (production && c.TENANT_TELEMETRY_WRITER_ADAPTER === "filesystem") {
    throw new Error(
      "TENANT_TELEMETRY_WRITER_ADAPTER=filesystem is local-only and forbidden in production",
    );
  }
  if (c.TENANT_TELEMETRY_WRITER_ENABLED) {
    if (c.TENANT_TELEMETRY_WRITER_ADAPTER === undefined) {
      throw new Error(
        "TENANT_TELEMETRY_WRITER_ADAPTER=filesystem or s3 is required before enabling the telemetry writer",
      );
    }
    if (!c.TENANT_TELEMETRY_REF_KEY) {
      throw new Error(
        "TENANT_TELEMETRY_REF_KEY is required before TENANT_TELEMETRY_WRITER_ENABLED=1",
      );
    }
    if (c.STORE !== "mysql") {
      throw new Error("STORE=mysql is required before TENANT_TELEMETRY_WRITER_ENABLED=1");
    }
    if (c.TENANT_TELEMETRY_WRITER_ADAPTER === "filesystem") {
      if (!c.TENANT_TELEMETRY_FILESYSTEM_NAMESPACE_ID
        || !c.TENANT_TELEMETRY_FILESYSTEM_FAILURE_DOMAIN_ID) {
        throw new Error(
          "filesystem telemetry writer requires namespace and failure-domain identities",
        );
      }
      if (!c.TENANT_TELEMETRY_FILESYSTEM_SINGLE_RUNNER) {
        throw new Error(
          "TENANT_TELEMETRY_FILESYSTEM_SINGLE_RUNNER=1 is required for the local filesystem sink",
        );
      }
    }
  }
  if (!c.RUNNER_ADDR && WILDCARD_HOSTS.has(c.RUNNER_HOST)) {
    throw new Error("RUNNER_ADDR is required when RUNNER_HOST is a wildcard bind address");
  }
  if (c.BLOB_MAX_BYTES > c.MAX_BODY_BYTES) {
    throw new Error("BLOB_MAX_BYTES must not exceed MAX_BODY_BYTES");
  }
  if (c.BLOB_MAX_HYDRATED_BYTES < c.BLOB_MAX_BYTES) {
    throw new Error("BLOB_MAX_HYDRATED_BYTES must be at least BLOB_MAX_BYTES");
  }
  if (c.BLOB_TOOL_OUTPUT_THRESHOLD_BYTES > c.BLOB_MAX_BYTES) {
    throw new Error("BLOB_TOOL_OUTPUT_THRESHOLD_BYTES must not exceed BLOB_MAX_BYTES");
  }
  if (c.BLOB_CLEANUP_RETRY_MAX_MS < c.BLOB_CLEANUP_RETRY_BASE_MS) {
    throw new Error("BLOB_CLEANUP_RETRY_MAX_MS must be at least BLOB_CLEANUP_RETRY_BASE_MS");
  }
  if (c.ERASURE_WORKER_RETRY_MAX_MS < c.ERASURE_WORKER_RETRY_BASE_MS) {
    throw new Error("ERASURE_WORKER_RETRY_MAX_MS must be at least ERASURE_WORKER_RETRY_BASE_MS");
  }
  if (
    c.LEGACY_TOMBSTONE_COMPENSATION_RETRY_MAX_MS
      < c.LEGACY_TOMBSTONE_COMPENSATION_RETRY_BASE_MS
  ) {
    throw new Error(
      "LEGACY_TOMBSTONE_COMPENSATION_RETRY_MAX_MS must be at least "
        + "LEGACY_TOMBSTONE_COMPENSATION_RETRY_BASE_MS",
    );
  }
  if (c.PURGE_POLICY_EVALUATOR_RETRY_MAX_MS < c.PURGE_POLICY_EVALUATOR_RETRY_BASE_MS) {
    throw new Error(
      "PURGE_POLICY_EVALUATOR_RETRY_MAX_MS must be at least "
        + "PURGE_POLICY_EVALUATOR_RETRY_BASE_MS",
    );
  }
  if (c.DATA_EXPORT_WORKER_RETRY_MAX_MS < c.DATA_EXPORT_WORKER_RETRY_BASE_MS) {
    throw new Error("DATA_EXPORT_WORKER_RETRY_MAX_MS must be at least DATA_EXPORT_WORKER_RETRY_BASE_MS");
  }
  if (c.DATA_EXPORT_CLEANUP_RETRY_MAX_MS < c.DATA_EXPORT_CLEANUP_RETRY_BASE_MS) {
    throw new Error("DATA_EXPORT_CLEANUP_RETRY_MAX_MS must be at least DATA_EXPORT_CLEANUP_RETRY_BASE_MS");
  }
  if (c.TENANT_TELEMETRY_WRITER_RETRY_MAX_MS
    < c.TENANT_TELEMETRY_WRITER_RETRY_BASE_MS) {
    throw new Error(
      "TENANT_TELEMETRY_WRITER_RETRY_MAX_MS must be at least "
        + "TENANT_TELEMETRY_WRITER_RETRY_BASE_MS",
    );
  }
  if (c.ERASURE_WORKER_REQUEST_TIMEOUT_MS <= c.ERASURE_DRAIN_TIMEOUT_MS + ERASURE_REQUEST_TIMEOUT_MARGIN_MS) {
    throw new Error(
      `ERASURE_WORKER_REQUEST_TIMEOUT_MS must be greater than ERASURE_DRAIN_TIMEOUT_MS + ${ERASURE_REQUEST_TIMEOUT_MARGIN_MS}ms`,
    );
  }
  const erasureRouterUrl = c.ERASURE_ROUTER_URL === undefined
    ? undefined
    : validateErasureRouterUrl(c.ERASURE_ROUTER_URL);
  if (c.NODE_ENV === "production" && c.SESSION_USAGE_RETENTION_WORKER_ENABLED) {
    throw new Error("SESSION_USAGE_RETENTION_WORKER_ENABLED=1 is unsupported in production");
  }
  if (
    (
      c.ERASURE_WORKER_ENABLED
      || c.LEGACY_TOMBSTONE_COMPENSATION_ENABLED
      || c.PURGE_POLICY_EVALUATOR_ENABLED
      || c.TENANT_ERASURE_REQUESTS_ENABLED
      || c.TENANT_CREDENTIAL_REVOCATION_WORKER_ENABLED
      || c.TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED
      || c.TENANT_RESTORE_JOURNAL_WORKER_ENABLED
      || c.TENANT_RUNTIME_REVOCATION_WORKER_ENABLED
      || c.TENANT_PURGE_EXECUTION_WORKER_ENABLED
      || c.TENANT_DATABASE_PURGE_WORKER_ENABLED
      || c.SESSION_USAGE_RETENTION_WORKER_ENABLED
      || c.TENANT_REDIS_PURGE_WORKER_ENABLED
      || mcpRegistry.enabled
      || tenantHooks.enabled
      || lifecycleHooks.enabled
      || subagents.enabled
      || providerGateway.enabled
    )
    && erasureRouterUrl === undefined
  ) {
    throw new Error(
      "ERASURE_ROUTER_URL is required when ERASURE_WORKER_ENABLED=1 or "
        + "LEGACY_TOMBSTONE_COMPENSATION_ENABLED=1, PURGE_POLICY_EVALUATOR_ENABLED=1, "
        + "TENANT_ERASURE_REQUESTS_ENABLED=1, or "
        + "TENANT_CREDENTIAL_REVOCATION_WORKER_ENABLED=1, or "
        + "TENANT_CREDENTIAL_TARGET_EXECUTION_WORKER_ENABLED=1, or "
        + "TENANT_RESTORE_JOURNAL_WORKER_ENABLED=1, or "
        + "TENANT_RUNTIME_REVOCATION_WORKER_ENABLED=1, or "
        + "TENANT_PURGE_EXECUTION_WORKER_ENABLED=1, or "
        + "TENANT_DATABASE_PURGE_WORKER_ENABLED=1, or "
        + "SESSION_USAGE_RETENTION_WORKER_ENABLED=1, or "
        + "TENANT_REDIS_PURGE_WORKER_ENABLED=1, MCP_REGISTRY_ENABLED=1, TENANT_HOOKS_ENABLED=1, "
        + "LIFECYCLE_HOOKS_ENABLED=1, SUBAGENTS_ENABLED=1, or PROVIDER_GATEWAY_ENABLED=1",
    );
  }
  if (c.TENANT_RUNTIME_REVOCATION_WORKER_ENABLED && !c.TENANT_RUNTIME_DRAIN_ENABLED) {
    throw new Error(
      "TENANT_RUNTIME_DRAIN_ENABLED=1 is required before "
        + "TENANT_RUNTIME_REVOCATION_WORKER_ENABLED=1",
    );
  }
  if (
    c.TENANT_RUNTIME_REVOCATION_REQUEST_TIMEOUT_MS
      <= c.TENANT_RUNTIME_DRAIN_TIMEOUT_MS + ERASURE_REQUEST_TIMEOUT_MARGIN_MS
  ) {
    throw new Error(
      "TENANT_RUNTIME_REVOCATION_REQUEST_TIMEOUT_MS must be greater than "
        + `TENANT_RUNTIME_DRAIN_TIMEOUT_MS + ${ERASURE_REQUEST_TIMEOUT_MARGIN_MS}ms`,
    );
  }
  if (
    c.TENANT_RUNTIME_REVOCATION_RETRY_MAX_MS
      < c.TENANT_RUNTIME_REVOCATION_RETRY_BASE_MS
  ) {
    throw new Error(
      "TENANT_RUNTIME_REVOCATION_RETRY_MAX_MS must be at least "
        + "TENANT_RUNTIME_REVOCATION_RETRY_BASE_MS",
    );
  }
  if (
    c.TENANT_CONTENT_INVENTORY_RETRY_MAX_MS
      < c.TENANT_CONTENT_INVENTORY_RETRY_BASE_MS
  ) {
    throw new Error(
      "TENANT_CONTENT_INVENTORY_RETRY_MAX_MS must be at least "
        + "TENANT_CONTENT_INVENTORY_RETRY_BASE_MS",
    );
  }
  if (
    c.TENANT_PURGE_PLAN_RETRY_MAX_MS
      < c.TENANT_PURGE_PLAN_RETRY_BASE_MS
  ) {
    throw new Error(
      "TENANT_PURGE_PLAN_RETRY_MAX_MS must be at least "
        + "TENANT_PURGE_PLAN_RETRY_BASE_MS",
    );
  }
  if (
    c.TENANT_PURGE_EXECUTION_RETRY_MAX_MS
      < c.TENANT_PURGE_EXECUTION_RETRY_BASE_MS
  ) {
    throw new Error(
      "TENANT_PURGE_EXECUTION_RETRY_MAX_MS must be at least "
        + "TENANT_PURGE_EXECUTION_RETRY_BASE_MS",
    );
  }
  if (c.TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_MAX_MS
    < c.TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_BASE_MS) {
    throw new Error(
      "TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_MAX_MS must be at least "
        + "TENANT_CREDENTIAL_TARGET_EXECUTION_RETRY_BASE_MS",
    );
  }
  if (c.TENANT_RESTORE_JOURNAL_RETRY_MAX_MS
    < c.TENANT_RESTORE_JOURNAL_RETRY_BASE_MS) {
    throw new Error(
      "TENANT_RESTORE_JOURNAL_RETRY_MAX_MS must be at least "
        + "TENANT_RESTORE_JOURNAL_RETRY_BASE_MS",
    );
  }
  const restoreJournalRequestTimeoutMs = tenantRestoreJournal
    ?.targets[0].options.requestTimeoutMs ?? 0;
  if (c.TENANT_RESTORE_JOURNAL_WORKER_ENABLED
    && c.TENANT_RESTORE_JOURNAL_WORKER_LEASE_MS
      < c.TENANT_ERASURE_BARRIER_TIMEOUT_MS + restoreJournalRequestTimeoutMs + 1_000) {
    throw new Error(
      "TENANT_RESTORE_JOURNAL_WORKER_LEASE_MS must cover "
        + "TENANT_ERASURE_BARRIER_TIMEOUT_MS, the external request timeout, and 1000ms",
    );
  }
  if (
    c.TENANT_DATABASE_PURGE_RETRY_MAX_MS
      < c.TENANT_DATABASE_PURGE_RETRY_BASE_MS
  ) {
    throw new Error(
      "TENANT_DATABASE_PURGE_RETRY_MAX_MS must be at least "
        + "TENANT_DATABASE_PURGE_RETRY_BASE_MS",
    );
  }
  if (c.TENANT_REDIS_PURGE_RETRY_MAX_MS < c.TENANT_REDIS_PURGE_RETRY_BASE_MS) {
    throw new Error(
      "TENANT_REDIS_PURGE_RETRY_MAX_MS must be at least TENANT_REDIS_PURGE_RETRY_BASE_MS",
    );
  }
  if (c.TENANT_REDIS_PURGE_WORKER_ENABLED
    && c.TENANT_REDIS_PURGE_WORKER_LEASE_MS
      < c.TENANT_ERASURE_BARRIER_TIMEOUT_MS * 2 + 1_000) {
    throw new Error(
      "TENANT_REDIS_PURGE_WORKER_LEASE_MS must be at least twice "
        + "TENANT_ERASURE_BARRIER_TIMEOUT_MS plus 1000ms",
    );
  }
  if (c.TENANT_REDIS_PURGE_WORKER_ENABLED && c.STORE !== "mysql") {
    throw new Error("STORE=mysql is required before TENANT_REDIS_PURGE_WORKER_ENABLED=1");
  }
  if (c.TENANT_REDIS_PURGE_WORKER_ENABLED && !c.REDIS_URL) {
    throw new Error("REDIS_URL is required before TENANT_REDIS_PURGE_WORKER_ENABLED=1");
  }
  if (c.TENANT_REDIS_PURGE_WORKER_ENABLED && !c.REDIS_NAMESPACE_ID) {
    throw new Error(
      "REDIS_NAMESPACE_ID is required before TENANT_REDIS_PURGE_WORKER_ENABLED=1",
    );
  }
  if (c.DATA_ERASURE_REQUESTS_ENABLED && !c.ERASURE_WORKER_ENABLED) {
    throw new Error("ERASURE_WORKER_ENABLED=1 is required before DATA_ERASURE_REQUESTS_ENABLED=1");
  }
  if (c.DATA_ERASURE_REQUESTS_ENABLED && !c.LEGACY_TOMBSTONE_COMPENSATION_ENABLED) {
    throw new Error(
      "LEGACY_TOMBSTONE_COMPENSATION_ENABLED=1 is required before "
        + "DATA_ERASURE_REQUESTS_ENABLED=1",
    );
  }
  if (c.BLOB_ATTACHMENTS_ENABLED && !c.BLOB_CLEANUP_ENABLED) {
    throw new Error("BLOB_CLEANUP_ENABLED=1 is required before BLOB_ATTACHMENTS_ENABLED=1");
  }
  if (c.DATA_EXPORT_REQUESTS_ENABLED && !c.DATA_EXPORT_WORKER_ENABLED) {
    throw new Error("DATA_EXPORT_WORKER_ENABLED=1 is required before DATA_EXPORT_REQUESTS_ENABLED=1");
  }
  if (c.DATA_EXPORT_WORKER_ENABLED && !c.DATA_EXPORT_CLEANUP_ENABLED) {
    throw new Error("DATA_EXPORT_CLEANUP_ENABLED=1 is required before DATA_EXPORT_WORKER_ENABLED=1");
  }
  if (c.BLOB_STORE === "filesystem"
    && (c.BLOB_ATTACHMENTS_ENABLED || c.BLOB_CLEANUP_ENABLED)
    && !c.BLOB_FILESYSTEM_SINGLE_RUNNER) {
    throw new Error(
      "BLOB_FILESYSTEM_SINGLE_RUNNER=1 is required for filesystem Blob writes or cleanup",
    );
  }
  if (
    (c.DATA_EXPORT_REQUESTS_ENABLED || c.DATA_EXPORT_WORKER_ENABLED || c.DATA_EXPORT_CLEANUP_ENABLED)
    && c.BLOB_STORE === "filesystem"
    && !c.BLOB_FILESYSTEM_SINGLE_RUNNER
  ) {
    throw new Error(
      "BLOB_FILESYSTEM_SINGLE_RUNNER=1 is required for filesystem user-export artifacts",
    );
  }
  if (c.TENANT_PURGE_EXECUTION_WORKER_ENABLED && (
    !c.BLOB_CLEANUP_ENABLED
    || !c.DATA_EXPORT_CLEANUP_ENABLED
    || (c.BLOB_STORE === "filesystem" && !c.BLOB_FILESYSTEM_SINGLE_RUNNER)
  )) {
    throw new Error(
      "T3e local execution requires BLOB_CLEANUP_ENABLED=1 and "
        + "DATA_EXPORT_CLEANUP_ENABLED=1; filesystem additionally requires "
        + "BLOB_FILESYSTEM_SINGLE_RUNNER=1",
    );
  }
  const runnerAddr = validateAdvertisedAddress(c.RUNNER_ADDR ?? `${c.RUNNER_HOST}:${c.RUNNER_PORT}`);
  const runnerId = c.RUNNER_ID ?? (production ? `runner-${randomUUID()}` : `runner-${process.pid}`);
  return {
    ...c,
    sseLimits: resolveSseLimits({
      maxQueuedEvents: c.SSE_MAX_QUEUED_EVENTS,
      maxQueuedBytes: c.SSE_MAX_QUEUED_BYTES,
      maxFrameBytes: c.SSE_MAX_FRAME_BYTES,
      maxReplayEvents: c.SSE_MAX_REPLAY_EVENTS,
      maxReplayBytes: c.SSE_MAX_REPLAY_BYTES,
      replayTimeoutMs: c.SSE_REPLAY_TIMEOUT_MS,
      writeStallMs: c.SSE_WRITE_STALL_MS,
      maxConnections: c.SSE_MAX_CONNECTIONS,
      maxConnectionsPerTenant: c.SSE_MAX_CONNECTIONS_PER_TENANT,
    }),
    mcp: loadMcpConfig(env),
    mcpRegistry,
    skills: loadStaticSkillsRuntimeConfig(env),
    hooks: loadToolHooksConfig(env),
    tenantHooks,
    lifecycleHooks,
    subagents,
    providerGateway,
    BLOB_S3_ENDPOINT: s3Endpoint,
    TENANT_TELEMETRY_S3_ENDPOINT: tenantTelemetryS3Endpoint,
    TENANT_TELEMETRY_S3_BUCKET: tenantTelemetryS3Bucket,
    ERASURE_ROUTER_URL: erasureRouterUrl,
    INTERNAL_ROUTER_TOKEN: c.INTERNAL_ROUTER_TOKEN ?? LOCAL_INTERNAL_ROUTER_TOKEN,
    RUNNER_ID: runnerId,
    runnerAddr,
    dataExportArtifactsReadable:
      c.BLOB_STORE === "s3" || (!production && c.BLOB_FILESYSTEM_SINGLE_RUNNER),
    ...(blobStorage === undefined ? {} : { blobStorage }),
    ...(skillRegistryStorage === undefined ? {} : { skillRegistryStorage }),
    ...(tenantRestoreJournal === undefined ? {} : { tenantRestoreJournal }),
    ...(mysqlSchemaMetadata === undefined ? {} : { mysqlSchemaMetadata }),
  };
}
