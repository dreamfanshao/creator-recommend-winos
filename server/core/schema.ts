// Idempotent schema (PGlite in development, PostgreSQL in production). See docs/development-plan.md §5.
// Columns ending in _cipher are Vault-sealed. Unique constraints encode the red lines:
// one proxy ↔ one account, one BitBrowser profile ↔ one account, one active browser job per account.
export const schema=`
CREATE TABLE IF NOT EXISTS schema_version(version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS settings(key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS hosts(
 id uuid PRIMARY KEY, name text NOT NULL UNIQUE,
 ssh_host text NOT NULL, ssh_port integer NOT NULL DEFAULT 22, ssh_user text NOT NULL,
 key_path text NOT NULL, known_hosts_path text NOT NULL,
 bit_api_port integer NOT NULL DEFAULT 54345, bit_token_cipher text,
 public_ip text, max_open integer NOT NULL DEFAULT 3, max_concurrent integer NOT NULL DEFAULT 2,
 daily_open_limit integer NOT NULL DEFAULT 45, open_tz text NOT NULL DEFAULT 'Asia/Shanghai',
 enabled boolean NOT NULL DEFAULT true, status text NOT NULL DEFAULT 'unchecked', status_message text NOT NULL DEFAULT '',
 last_checked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS proxies(
 id uuid PRIMARY KEY, label text NOT NULL DEFAULT '', protocol text NOT NULL DEFAULT 'socks5' CHECK(protocol IN ('socks5','http','https')),
 endpoint_cipher text NOT NULL, endpoint_hash text NOT NULL UNIQUE,
 country text NOT NULL CHECK(country ~ '^[A-Z]{2}$'), timezone text NOT NULL, locale text NOT NULL,
 exit_ip text, exit_verified_at timestamptz, expires_at timestamptz,
 status text NOT NULL DEFAULT 'available' CHECK(status IN ('available','bound','egress_mismatch','expired','retired')),
 status_message text NOT NULL DEFAULT '', account_id uuid UNIQUE, burned boolean NOT NULL DEFAULT false,
 available_from date, created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts(
 id uuid PRIMARY KEY, username text NOT NULL UNIQUE, credentials_cipher text NOT NULL,
 source text NOT NULL CHECK(source IN ('purchase','manual')), order_id uuid,
 registration_country text, country text, timezone text, locale text,
 status text NOT NULL DEFAULT 'new' CHECK(status IN ('new','provisioned','logging_in','warming','ready','cooling','ip_network_review','credential_rejected','proxy_lost','proxy_expired','retired')),
 status_reason text NOT NULL DEFAULT '', status_before_cooling text,
 topic jsonb, topic_key text, plan jsonb,
 proxy_id uuid UNIQUE REFERENCES proxies(id), host_id uuid REFERENCES hosts(id), bit_profile_id text UNIQUE, profile_created_on date,
 ever_logged_in boolean NOT NULL DEFAULT false, warmup_started_on date, ready_at timestamptz, cooldown_until timestamptz,
 last_login_at timestamptz, last_session_at timestamptz, session_cipher text, session_saved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_days(
 account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, day date NOT NULL,
 sessions integer NOT NULL DEFAULT 0, warmup_sessions integer NOT NULL DEFAULT 0, collect_sessions integer NOT NULL DEFAULT 0,
 likes integer NOT NULL DEFAULT 0, follows integer NOT NULL DEFAULT 0, profile_reads integer NOT NULL DEFAULT 0,
 logins integer NOT NULL DEFAULT 0, restricted boolean NOT NULL DEFAULT false, restriction text,
 plan jsonb NOT NULL DEFAULT '[]', PRIMARY KEY(account_id,day)
);

-- logins = real credential submissions (counted right before the submit click); login_attempts = login flows entered.
-- Existing logins values are kept as they are (no automatic reset); corrections are audited manual operations.
ALTER TABLE account_days ADD COLUMN IF NOT EXISTS login_attempts integer NOT NULL DEFAULT 0;
-- R25: totp_submits = real verification-code presses (at most one per day); totp_pending = the day's password
-- submission reached a confirmed 2FA page and no code was pressed (the page was kept for a continue).
ALTER TABLE account_days ADD COLUMN IF NOT EXISTS totp_submits integer NOT NULL DEFAULT 0;
ALTER TABLE account_days ADD COLUMN IF NOT EXISTS totp_pending boolean NOT NULL DEFAULT false;
-- R34: sessions that really browsed the topic keyword search (plan from seeds or request, ≥3 items observed there).
ALTER TABLE account_days ADD COLUMN IF NOT EXISTS directed_warmup_sessions integer NOT NULL DEFAULT 0;
-- R35: confirmed saves (bookmarks) of the quick directed session.
ALTER TABLE account_days ADD COLUMN IF NOT EXISTS saves integer NOT NULL DEFAULT 0;
-- R34: per-seed samples of the account's topic (CreatorIntelligence.analyzeSeeds), needed by the keyword plan.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS topic_samples jsonb;
-- R44: the run that bound the account's topic FROM EMPTY (positive ownership evidence). Existing accounts stay NULL:
-- without this evidence a topic is never treated as a run's provisional binding (never rebound to another theme).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS topic_run_id uuid;
-- R46: an explicit hold on automatic logins (set by the admin account replacement): while set, the orchestrator never
-- queues a login for the account — a human clicks "登录"; cleared by a successful login.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS login_hold text;
-- R46: audited snapshots of what an admin action replaced (profile reference, proxy, topic, plan, status) — never
-- credentials or session data. History only: nothing reads it back automatically.
CREATE TABLE IF NOT EXISTS account_history(
 id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, run_id uuid, action text NOT NULL,
 snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_history_account ON account_history(account_id,created_at);

-- R24: ip_network_review (held for IP/network triage). Widen the status check on existing databases; no row changes.
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_status_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_status_check CHECK(status IN ('new','provisioned','logging_in','warming','ready','cooling','ip_network_review','credential_rejected','proxy_lost','proxy_expired','retired'));

CREATE TABLE IF NOT EXISTS browser_opens(host_id uuid NOT NULL REFERENCES hosts(id) ON DELETE CASCADE, day date NOT NULL, count integer NOT NULL DEFAULT 0, PRIMARY KEY(host_id,day));

CREATE TABLE IF NOT EXISTS api_keys(
 id uuid PRIMARY KEY, name text NOT NULL, token_hash text NOT NULL UNIQUE, prefix text NOT NULL,
 scopes jsonb NOT NULL DEFAULT '["runs:read","runs:write"]', webhook_secret_cipher text,
 created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz, revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS runs(
 id uuid PRIMARY KEY, source text NOT NULL CHECK(source IN ('ui','api')), api_key_id uuid REFERENCES api_keys(id),
 request jsonb NOT NULL, profile jsonb, seed_evidence jsonb,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','planning','acquiring','waiting_purchase','provisioning','logging_in','warming','collecting','verifying','needs_attention','completed','partial','failed','cancelled')),
 attention text, message text NOT NULL DEFAULT '', target integer NOT NULL, accepted integer NOT NULL DEFAULT 0,
 account_ids jsonb NOT NULL DEFAULT '[]', webhook_url text, webhook_state text, webhook_attempts integer NOT NULL DEFAULT 0, webhook_next_at timestamptz,
 deadline_at timestamptz NOT NULL, idempotency_key text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 UNIQUE(api_key_id,idempotency_key)
);
-- seed_state: NULL (no seeds / not started) | pending (sentence profile in use, seeds still to be read) | applied | skipped
ALTER TABLE runs ADD COLUMN IF NOT EXISTS seed_state text;
-- R34: the per-seed samples behind a seed profile (kept with the evidence; never the raw pages).
ALTER TABLE runs ADD COLUMN IF NOT EXISTS seed_samples jsonb;
CREATE INDEX IF NOT EXISTS runs_active ON runs(state) WHERE state NOT IN ('completed','partial','failed','cancelled');

CREATE TABLE IF NOT EXISTS run_events(
 id bigserial PRIMARY KEY, run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE, at timestamptz NOT NULL DEFAULT now(),
 level text NOT NULL DEFAULT 'info', step text NOT NULL, message text NOT NULL, data jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS run_events_run ON run_events(run_id,id);

CREATE TABLE IF NOT EXISTS jobs(
 id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('provision','login','warmup','collect','verify','seed_read','quick','explore_train','adopt_session')),
 account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','done','failed','cancelled')),
 priority integer NOT NULL DEFAULT 50, scheduled_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz,
 payload jsonb NOT NULL DEFAULT '{}', result jsonb, error_code text, message text,
 created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, finished_at timestamptz
);
-- R35: quick job kind on existing databases (widen the check; no row changes).
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_kind_check;
-- R60: explore_train (one-off short Explore training job).
-- R64: adopt_session (verify a manually restored session without credentials, then accept it).
ALTER TABLE jobs ADD CONSTRAINT jobs_kind_check CHECK(kind IN ('provision','login','warmup','collect','verify','seed_read','quick','explore_train','adopt_session'));
CREATE UNIQUE INDEX IF NOT EXISTS one_active_job_per_account ON jobs(account_id) WHERE state IN ('queued','running');
-- R53: the job's current stage — a fixed code only (open_home, identity, submitting_credentials…), never free text.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS stage text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS stage_at timestamptz;
CREATE INDEX IF NOT EXISTS jobs_due ON jobs(state,scheduled_at);

CREATE TABLE IF NOT EXISTS candidates(
 id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE, username text NOT NULL,
 source text NOT NULL, label text NOT NULL DEFAULT '', full_name text NOT NULL DEFAULT '', caption text NOT NULL DEFAULT '',
 cover_url text, media_code text, media_type text, likes bigint, comments bigint, account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
 stage text NOT NULL CHECK(stage IN ('rule_rejected','feed_pending','feed_rejected','feed_unknown','verify_pending','verified')),
 rule_code text, feed_decision jsonb, verify_decision jsonb, followers bigint, country text,
 verdict text CHECK(verdict IN ('accepted','rejected','unknown')), reason text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(run_id,username)
);
CREATE INDEX IF NOT EXISTS candidates_stage ON candidates(run_id,stage);
-- R89: /api/v1/tasks/{id}/creators pages in collection order
CREATE INDEX IF NOT EXISTS candidates_run_created ON candidates(run_id,created_at,id);
-- R40: server-side checkpoint of a quick round's /explore/ grid observations, written as each one is made: 'tile' = a
-- visible grid post code (author when seen in its dialog), 'record' = that post's own public record (whitelisted
-- fields), 'no_record' = its page had none. Read only by an explicit admin resume of the same run + account.
CREATE TABLE IF NOT EXISTS explore_observations(
 id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE, account_id uuid NOT NULL, job_id uuid NOT NULL,
 code text NOT NULL, state text NOT NULL CHECK(state IN ('tile','record','no_record')), username text, record jsonb,
 reused_from uuid, observed_at timestamptz NOT NULL DEFAULT now(), seq bigserial, UNIQUE(job_id,code)
);
CREATE INDEX IF NOT EXISTS explore_observations_run ON explore_observations(run_id,account_id,observed_at);

CREATE TABLE IF NOT EXISTS creator_cache(username text PRIMARY KEY, evidence jsonb, facts jsonb, about text, status text NOT NULL, reason text, fetched_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS purchase_quotes(
 id uuid PRIMARY KEY, owner_hash text NOT NULL, request jsonb NOT NULL, snapshot jsonb NOT NULL,
 eligible boolean NOT NULL, blockers jsonb NOT NULL DEFAULT '[]', run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS purchase_orders(
 id uuid PRIMARY KEY, owner_hash text NOT NULL, idempotency_key text NOT NULL, quote_id uuid NOT NULL UNIQUE REFERENCES purchase_quotes(id),
 product_id text NOT NULL, quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 10), total_cents integer NOT NULL CHECK(total_cents>0), country text NOT NULL,
 run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
 state text NOT NULL CHECK(state IN ('submitting','uncertain','submitted','paid','needs_review','rejected','refunded','fulfilled')),
 supplier_order_id text, supplier_payment_id text, delivery_cipher text, message text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_hash,idempotency_key), UNIQUE(owner_hash,supplier_order_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_unresolved_purchase ON purchase_orders(owner_hash) WHERE state IN ('submitting','uncertain','submitted','paid','needs_review');

CREATE TABLE IF NOT EXISTS ai_calls(
 id uuid PRIMARY KEY, run_id uuid, account_id uuid, stage text NOT NULL, skill_version text, model text NOT NULL, state text NOT NULL,
 prompt_tokens integer, completion_tokens integer, total_tokens integer, latency_ms integer, error text, schema_issues jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_calls_run ON ai_calls(run_id);

CREATE TABLE IF NOT EXISTS ai_feedback(
 id uuid PRIMARY KEY, candidate_id uuid REFERENCES candidates(id) ON DELETE SET NULL, run_id uuid, stage text NOT NULL,
 expected text NOT NULL CHECK(expected IN ('accepted','rejected','correct')), note text NOT NULL DEFAULT '', snapshot jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);

-- R56: an explicitly re-qualified proxy may serve up to share_limit accounts (default 1 = one proxy, one account); the
-- browser sessions of accounts sharing a proxy are strictly serial (job claim). accounts.proxy_id is no longer unique
-- (the per-proxy limit is enforced under a row lock); proxies.account_id stays the primary (first) account.
ALTER TABLE proxies ADD COLUMN IF NOT EXISTS share_limit integer NOT NULL DEFAULT 1;
ALTER TABLE proxies DROP CONSTRAINT IF EXISTS proxies_share_limit_check;
-- R60: up to 5 accounts on one explicitly configured proxy; R95 (user decision 2026-10-23): up to 6.
ALTER TABLE proxies ADD CONSTRAINT proxies_share_limit_check CHECK(share_limit BETWEEN 1 AND 6);
-- R60: explicit per-proxy policy — parallel browser sessions of DIFFERENT accounts on this proxy (default false = the
-- R56 strictly serial rule). Only a proxy configured through the sharing entry has it set.
ALTER TABLE proxies ADD COLUMN IF NOT EXISTS parallel_sessions boolean NOT NULL DEFAULT false;
-- R60: progress/report of one explore_train job (written as each phase ends; read by the admin report endpoint).
CREATE TABLE IF NOT EXISTS training_reports(
 job_id uuid PRIMARY KEY, run_id uuid REFERENCES runs(id) ON DELETE SET NULL, account_id uuid NOT NULL, state text NOT NULL,
 report jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_proxy_id_key;
CREATE INDEX IF NOT EXISTS accounts_proxy ON accounts(proxy_id);
CREATE TABLE IF NOT EXISTS proxy_history(
 id uuid PRIMARY KEY, proxy_id uuid NOT NULL REFERENCES proxies(id) ON DELETE CASCADE, action text NOT NULL, snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

-- R64: 0–100 AI match score of the post a recommendation came from (NULL = historical row without a score, or not
-- scored), with its reason and evidence (image / caption / criteria, source post).
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS score integer;
ALTER TABLE candidates DROP CONSTRAINT IF EXISTS candidates_score_check;
ALTER TABLE candidates ADD CONSTRAINT candidates_score_check CHECK(score IS NULL OR score BETWEEN 0 AND 100);
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS score_evidence jsonb;
-- R64: one row per Explore training session of an account (full or short), with its real outcome. Only success=true
-- rows let a later acquisition of a compatible style use the short training.
CREATE TABLE IF NOT EXISTS account_trainings(
 id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, run_id uuid REFERENCES runs(id) ON DELETE SET NULL, job_id uuid,
 kind text NOT NULL CHECK(kind IN ('full','short','manual_evidence')), success boolean NOT NULL, state text NOT NULL, seeds jsonb NOT NULL DEFAULT '[]',
 style jsonb, minutes integer, actions jsonb NOT NULL DEFAULT '{}', note text NOT NULL DEFAULT '', started_at timestamptz, finished_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_trainings_account ON account_trainings(account_id,created_at);
-- R87: automatic static IP purchases (OnesProxy): one row per order; proxies are imported once the supplier lists them.
CREATE TABLE IF NOT EXISTS proxy_orders(
 id uuid PRIMARY KEY, provider text NOT NULL, order_no text, state text NOT NULL CHECK(state IN ('submitting','submitted','fulfilled','failed','needs_review')),
 location text NOT NULL, quantity integer NOT NULL DEFAULT 1, amount numeric, message text NOT NULL DEFAULT '', proxy_ids jsonb NOT NULL DEFAULT '[]',
 run_id uuid REFERENCES runs(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO schema_version(version) VALUES(1) ON CONFLICT DO NOTHING;
`;
