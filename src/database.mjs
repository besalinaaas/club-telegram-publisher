let pool;

export async function connectDatabase(databaseUrl) {
  const { Pool } = await import("pg");
  pool = new Pool({ connectionString: databaseUrl });
  await pool.query("SELECT 1");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS publisher_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS topic_bindings (
      topic_key TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      message_thread_id INTEGER NOT NULL,
      bound_by BIGINT NOT NULL,
      bound_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS publications (
      content_id TEXT PRIMARY KEY,
      scheduled_at TIMESTAMPTZ NOT NULL,
      topic_key TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'error', 'unknown', 'skipped')),
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      published_at TIMESTAMPTZ,
      telegram_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      error TEXT
    );
  `);
}

function requirePool() {
  if (!pool) throw new Error("PostgreSQL не подключён.");
  return pool;
}

export async function getBindings() {
  const result = await requirePool().query("SELECT topic_key, chat_id, message_thread_id FROM topic_bindings");
  return new Map(result.rows.map((row) => [row.topic_key, row]));
}

export async function saveBinding({ topicKey, chatId, messageThreadId, boundBy }) {
  await requirePool().query(
    `INSERT INTO topic_bindings (topic_key, chat_id, message_thread_id, bound_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (topic_key) DO UPDATE SET
       chat_id = EXCLUDED.chat_id,
       message_thread_id = EXCLUDED.message_thread_id,
       bound_by = EXCLUDED.bound_by,
       bound_at = now()`,
    [topicKey, String(chatId), messageThreadId, boundBy],
  );
}

export async function claimPublication(item) {
  const result = await requirePool().query(
    `INSERT INTO publications (content_id, scheduled_at, topic_key, status)
     VALUES ($1, $2, $3, 'sending')
     ON CONFLICT (content_id) DO NOTHING
     RETURNING content_id`,
    [item.id, item.scheduledAt, item.topicKey],
  );
  return result.rowCount === 1;
}

export async function markSent(contentId, messageIds) {
  await requirePool().query(
    `UPDATE publications
     SET status = 'sent', published_at = now(), telegram_message_ids = $2::jsonb, error = NULL
     WHERE content_id = $1`,
    [contentId, JSON.stringify(messageIds)],
  );
}

export async function markError(contentId, error) {
  await requirePool().query(
    "UPDATE publications SET status = 'error', error = $2 WHERE content_id = $1",
    [contentId, String(error).slice(0, 1200)],
  );
}

export async function markUnknown(contentId, error) {
  await requirePool().query(
    "UPDATE publications SET status = 'unknown', error = $2 WHERE content_id = $1",
    [contentId, String(error).slice(0, 1200)],
  );
}

export async function markSkipped(item) {
  await requirePool().query(
    `INSERT INTO publications (content_id, scheduled_at, topic_key, status, error)
     VALUES ($1, $2, $3, 'skipped', 'Время публикации пропущено до запуска сервиса')
     ON CONFLICT (content_id) DO NOTHING`,
    [item.id, item.scheduledAt, item.topicKey],
  );
}

export async function getStatusSummary() {
  const [counts, bindings] = await Promise.all([
    requirePool().query("SELECT status, COUNT(*)::int AS count FROM publications GROUP BY status ORDER BY status"),
    requirePool().query("SELECT topic_key, chat_id, message_thread_id FROM topic_bindings ORDER BY topic_key"),
  ]);
  return { counts: counts.rows, bindings: bindings.rows };
}

export async function getState(key) {
  const result = await requirePool().query("SELECT value FROM publisher_state WHERE key = $1", [key]);
  return result.rows[0]?.value ?? null;
}

export async function setState(key, value) {
  await requirePool().query(
    `INSERT INTO publisher_state (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, String(value)],
  );
}

export async function disconnectDatabase() {
  if (pool) await pool.end();
  pool = undefined;
}
