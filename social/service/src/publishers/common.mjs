// Errors that tell the worker what to do next.
export class PublishError extends Error {
  /** kind: 'auth' (pause this network until keys are fixed), 'rate' (retry later), 'bad' (this post can't go out), 'temp' (retry) */
  constructor(message, kind = 'temp', detail) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}

export async function call(url, opts, label) {
  let res;
  try {
    res = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new PublishError(`${label}: network error: ${e.message}`, 'temp');
  }
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    const msg = `${label}: HTTP ${res.status} ${JSON.stringify(body).slice(0, 600)}`;
    const kind = res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate' : res.status >= 500 ? 'temp' : 'bad';
    throw new PublishError(msg, kind, body);
  }
  return { res, body };
}
