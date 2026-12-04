// MariaDB / MySQL storage for the post queue.
import mysql from 'mysql2/promise';

let pool;

export async function connect(url) {
  const u = new URL(url);
  u.protocol = 'mysql:'; // mysql2 does not know mariadb://
  pool = mysql.createPool({ uri: u.toString(), charset: 'utf8mb4', timezone: 'Z', connectionLimit: 5, dateStrings: false });
  for (let i = 0; ; i++) {
    try { await pool.query('SELECT 1'); break; } catch (e) {
      if (i >= 30) throw e;
      await new Promise((r) => setTimeout(r, 2000)); // database still starting
    }
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_posts (
      id            VARCHAR(64)  NOT NULL PRIMARY KEY,
      platform      VARCHAR(16)  NOT NULL,
      lang          VARCHAR(8)   NOT NULL DEFAULT 'en',
      day           CHAR(10)     NOT NULL,
      time          CHAR(5)      NOT NULL,
      scheduled_at  DATETIME     NOT NULL,
      text          TEXT         NOT NULL,
      card          JSON         NULL,
      status        VARCHAR(16)  NOT NULL DEFAULT 'draft',
      note          TEXT         NULL,
      source        VARCHAR(16)  NOT NULL DEFAULT 'file',
      attempts      INT          NOT NULL DEFAULT 0,
      retry_at      DATETIME     NULL,
      last_error    TEXT         NULL,
      remote_id     VARCHAR(200) NULL,
      remote_url    VARCHAR(500) NULL,
      published_at  DATETIME     NULL,
      created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY social_posts_due (status, scheduled_at),
      KEY social_posts_day (day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_state (
      k VARCHAR(64) NOT NULL PRIMARY KEY,
      v JSON NOT NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS social_log (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      level VARCHAR(8) NOT NULL,
      post_id VARCHAR(64) NULL,
      message TEXT NOT NULL,
      KEY social_log_at (at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

export const q = async (sql, params = []) => (await pool.query(sql, params))[0];

const parse = (row) => row && { ...row, card: typeof row.card === 'string' ? JSON.parse(row.card) : row.card };

export async function getPost(id) {
  return parse((await q('SELECT * FROM social_posts WHERE id = ?', [id]))[0]);
}
export async function listPosts({ from, to }) {
  return (await q('SELECT * FROM social_posts WHERE day BETWEEN ? AND ? ORDER BY scheduled_at, id', [from, to])).map(parse);
}
export async function insertPost(p) {
  await q(
    `INSERT INTO social_posts (id, platform, lang, day, time, scheduled_at, text, card, status, note, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [p.id, p.platform, p.lang, p.day, p.time, p.scheduled_at, p.text, p.card ? JSON.stringify(p.card) : null, p.status || 'draft', p.note || null, p.source || 'file']
  );
}
export async function updatePost(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const vals = keys.map((k) => (k === 'card' && fields[k] ? JSON.stringify(fields[k]) : fields[k]));
  await q(`UPDATE social_posts SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')} WHERE id = ?`, [...vals, id]);
}
/** Atomically move a post from one status to another; false if someone else got there first. */
export async function claim(id, from, to) {
  const r = await q('UPDATE social_posts SET status = ? WHERE id = ? AND status = ?', [to, id, from]);
  return r.affectedRows === 1;
}

export async function getState(k, d = null) {
  const r = (await q('SELECT v FROM social_state WHERE k = ?', [k]))[0];
  if (!r) return d;
  return typeof r.v === 'string' ? JSON.parse(r.v) : r.v;
}
export async function setState(k, v) {
  await q('INSERT INTO social_state (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [k, JSON.stringify(v)]);
}

export async function log(level, message, postId = null) {
  const line = `[social] ${level} ${postId ? postId + ' ' : ''}${message}`;
  (level === 'error' ? console.error : console.log)(line);
  try { await q('INSERT INTO social_log (level, post_id, message) VALUES (?, ?, ?)', [level, postId, String(message).slice(0, 4000)]); } catch {}
}
export async function recentLog(limit = 100) {
  return q('SELECT at, level, post_id, message FROM social_log ORDER BY id DESC LIMIT ?', [limit]);
}
