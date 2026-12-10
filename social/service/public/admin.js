// Admin page for the Adastra social posting service. Plain JS, no build step.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NAME = { linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram' };
  const LANG = { en: 'English', tr: 'Türkçe', de: 'Deutsch' };
  const STATUS = { draft: 'Waiting for review', changes: 'Change requested', approved: 'Approved', rejected: 'Rejected', publishing: 'Posting…', published: 'Posted', failed: 'Failed', missed: 'Missed' };
  const MARK = '<svg viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="#fff"/><path d="M11 30 20 10l9 20" fill="none" stroke="#0b2545" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.6 23.5c4.6-2.2 10.6-2.6 15.6-1" fill="none" stroke="#0b2545" stroke-width="2.2" stroke-linecap="round"/><path d="M30 6.5l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9z" fill="#d8b65e"/></svg>';

  let S = null, posts = [], monday = null, filter = 'all', editing = null, rewriting = null, busy = false;

  async function api(path, opts = {}) {
    const res = await fetch('/social/api' + path, {
      method: opts.body ? 'POST' : opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'adastra' },
      body: opts.body ? JSON.stringify(opts.body) : opts.method === 'POST' ? '{}' : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/login') { showLogin(data.configured === false); throw new Error('signed out'); }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }
  function toast(t) {
    const el = document.createElement('div');
    el.className = 'toast'; el.textContent = t; document.body.append(el);
    setTimeout(() => el.remove(), 4000);
  }
  const addDays = (d, n) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); };
  const mondayOf = (d) => { const [y, m, dd] = d.split('-').map(Number); const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); return addDays(d, wd === 0 ? -6 : 1 - wd); };
  const fmtDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); };
  const fmtShort = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };
  const localTime = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: S.timezone });
  const xLen = (t) => { const urls = t.match(/https?:\/\/\S+/g) || []; let s = t; urls.forEach((u) => { s = s.replace(u, ''); }); let n = urls.length * 23; for (const ch of s) n += ch.codePointAt(0) > 0x2fff ? 2 : 1; return n; };

  function showLogin(notConfigured) {
    $('#app').innerHTML = `<form class="login" id="login"><div class="brand" style="color:var(--ink)">${MARK.replace('fill="#fff"', 'fill="#0b2545"').replace(/stroke="#0b2545"/g, 'stroke="#fff"')}Adastra</div>
      <h1>Social posts</h1>
      ${notConfigured ? '<p class="msg">Set SOCIAL_ADMIN_PASSWORD in the server\'s .env file, then restart the social service.</p>' : ''}
      <label for="pw" style="font-size:14px;color:var(--mut)">Password</label>
      <input id="pw" type="password" autocomplete="current-password" required>
      <button class="act-main" type="submit">Sign in</button><p class="msg" id="lmsg"></p></form>`;
    $('#login').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/login', { body: { password: $('#pw').value } }); boot(); } catch (err) { $('#lmsg').textContent = err.message; }
    });
    $('#pw').focus();
  }

  function netCard(key, n) {
    let cls = 'bad', text;
    if (n.desktop) {
      const a = n.agent, mins = a ? Math.round((Date.now() - a.at) / 60000) : null, st = a?.status?.[key];
      if (!a) { cls = 'warn'; text = 'Desktop helper: not started yet. Set it up on your PC (social/desktop/README.md).'; }
      else if (st?.state === 'needs-login') { cls = 'bad'; text = `Desktop helper: log in to ${n.name} again on the PC (run login.bat). ${st.message || ''}`; }
      else if (mins > 15) { cls = 'warn'; text = `Desktop helper: last seen ${mins < 120 ? mins + ' minutes' : Math.round(mins / 60) + ' hours'} ago. Posts wait until the PC and the helper are on.`; }
      else { cls = 'ok'; text = `Desktop helper: running on your PC (seen ${mins <= 1 ? 'just now' : mins + ' minutes ago'})${st?.state === 'ok' ? `, logged in to ${n.name}` : ''}.`; }
    } else if (n.manual) {
      cls = n.ready ? 'warn' : 'ok';
      text = n.ready ? `Manual posting: ${n.ready} post${n.ready === 1 ? '' : 's'} ready. Press "Post on ${n.name}" on ${n.ready === 1 ? 'it' : 'them'}, then "Mark as posted".` : `Manual posting: you post each one yourself with the "Post on ${n.name}" button. Nothing ready right now.`;
    } else if (n.paused) { cls = 'bad'; text = `Paused after an error: ${n.paused.reason}`; }
    else if (n.configured) {
      cls = 'ok';
      text = key === 'x' && n.token?.source ? `Connected with ${n.token.source}.` : 'Connected.';
      if (n.token?.expiresAt) {
        const days = Math.round((n.token.expiresAt - Date.now()) / 864e5);
        text += ` Access expires in ${days} day${days === 1 ? '' : 's'}${n.token.refreshable ? ' (renews automatically)' : ''}.`;
        if (days < 10 && !n.token.refreshable) cls = 'warn';
      }
    } else text = `Not set up yet. Missing: ${n.missing.join(', ')}.`;
    const buttons = [
      n.configured && !n.manual && !n.desktop ? `<button data-check="${key}">Check connection</button>` : '',
      n.paused && !n.manual && !n.desktop ? `<button data-resume="${key}">Resume</button>` : '',
      (key === 'linkedin' || key === 'x') && n.canConnect && !n.manual && !n.desktop ? `<a class="btn" href="/social/oauth/${key}/start">${n.configured ? 'Reconnect' : 'Connect'} ${esc(n.name)}</a>` : '',
    ].join('');
    return `<div class="net"><b><span class="dot ${cls}"></span>${esc(n.name)}</b><p>${esc(text)}</p>${buttons ? `<div class="row">${buttons}</div>` : ''}</div>`;
  }

  function postCard(p) {
    const done = ['published', 'publishing'].includes(p.status) && p.remote_url !== 'dry-run';
    const n = p.platform === 'x' ? xLen(p.text) : [...p.text].length;
    const lim = { x: 280, linkedin: 3000, instagram: 2200 }[p.platform];
    const btn = (s, label) => `<button data-status="${s}" class="${p.status === s ? 'on-' + s : ''}">${label}</button>`;
    const manual = S.platforms[p.platform]?.manual;
    const ready = manual && !done && ['approved', 'missed'].includes(p.status) && new Date(p.scheduled_at) <= new Date() && Date.now() - new Date(p.scheduled_at) < 48 * 3600e3; // last two days
    let acts = '';
    if (S.platforms[p.platform]?.desktop && ['failed', 'missed'].includes(p.status)) {
      acts += `<div class="acts manual"><span></span><button data-posted>Mark as posted</button></div>`;
    }
    if (manual && !done && p.status !== 'rejected') {
      const intent = `https://x.com/intent/post?text=${encodeURIComponent(p.text)}`;
      acts += `<div class="acts manual"><a class="btn-post" href="${esc(intent)}" target="_blank" rel="noopener">Post on ${NAME[p.platform]}</a><button data-posted>Mark as posted</button></div>`;
    }
    if (!done) {
      acts += `<div class="acts">${btn('approved', 'Approve')}${btn('changes', 'Change')}${btn('rejected', 'Reject')}
        <button data-edit>Edit</button>${S.aiEnabled ? '<button data-rewrite>Rewrite</button>' : '<span></span>'}
        ${!manual && (['failed', 'missed'].includes(p.status) || p.remote_url === 'dry-run') ? '<button data-retry>Send again</button>' : '<span></span>'}</div>`;
    }
    let editor = '';
    if (editing === p.id) {
      editor = `<form class="edit" data-editform>
        <label>Text <span data-count></span><textarea name="text">${esc(p.text)}</textarea></label>
        ${p.card ? `<label>Image title<input name="title" value="${esc(p.card.title)}" maxlength="90"></label>
        <label>Image subtitle<input name="sub" value="${esc(p.card.sub)}" maxlength="120"></label>
        <label>Image style<select name="style">${['navy', 'white', 'gold'].map((s) => `<option ${p.card.style === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>` : ''}
        <div class="two"><label>Day<input name="day" type="date" value="${esc(p.day)}"></label><label>Time (${esc(S.timezone)})<input name="time" type="time" value="${esc(p.time)}"></label></div>
        <label>Note (optional)<input name="note" value="${esc(p.note || '')}"></label>
        <div class="row"><button class="act-main" type="submit">Save</button><button class="act-sec" type="button" data-cancel>Cancel</button></div></form>`;
    } else if (rewriting === p.id) {
      editor = `<form class="edit" data-rewriteform><label>What should Claude change?<textarea name="note" style="min-height:80px" placeholder="e.g. shorter, more practical, mention our Beşiktaş training room">${esc(p.note || '')}</textarea></label>
        <div class="row"><button class="act-main" type="submit">Rewrite</button><button class="act-sec" type="button" data-cancel>Cancel</button></div></form>`;
    }
    const cardV = p.card ? encodeURIComponent(JSON.stringify(p.card)).length + '-' + p.updated_at : '';
    return `<article class="post ${esc(p.status)}${ready ? ' ready' : ''}" data-id="${esc(p.id)}">
      <div class="ph"><span class="badge ${p.platform}">${NAME[p.platform]}</span><span class="when">${localTime(p.scheduled_at)} · ${LANG[p.lang] || esc(p.lang)}</span><span class="pill ${ready ? 'ready' : esc(p.status)}">${ready ? 'Ready to post' : STATUS[p.status] || esc(p.status)}</span></div>
      ${p.card ? `<img class="cardimg" alt="Instagram image: ${esc(p.card.title)}" loading="lazy" src="/social/api/posts/${encodeURIComponent(p.id)}/card.jpg?v=${esc(cardV)}">` : ''}
      <div class="body">${esc(p.text)}</div>
      <div class="meta"><span>${p.source === 'claude' ? 'Written by Claude' : 'From queue file'}</span><span class="count">${n}/${lim}</span></div>
      ${p.note ? `<div class="note">Note: ${esc(p.note)}</div>` : ''}
      ${p.last_error && p.status !== 'published' ? `<div class="err">${esc(p.last_error)}</div>` : ''}
      ${p.status === 'published' ? `<div class="link">${p.remote_url === 'dry-run' ? 'Dry run: not really posted' : p.remote_url ? `<a href="${esc(p.remote_url)}" target="_blank" rel="noopener">View the post</a>` : p.remote_id === 'manual' ? 'Posted by hand' : 'Posted'}</div>` : ''}
      ${acts}${editor}</article>`;
  }

  function render() {
    const counts = {};
    posts.forEach((p) => { counts[p.status] = (counts[p.status] || 0) + 1; });
    const keep = posts.filter((p) => filter === 'all' || p.platform === filter || (filter === 'review' && ['draft', 'changes'].includes(p.status)));
    const days = [...new Set(posts.map((p) => p.day))].sort();
    const order = { linkedin: 0, x: 1, instagram: 2 };
    const body = days.map((d) => {
      const ps = keep.filter((p) => p.day === d).sort((a, b) => order[a.platform] - order[b.platform] || a.scheduled_at.localeCompare(b.scheduled_at));
      return ps.length ? `<section class="day"><h2>${fmtDay(d)}${d === S.today ? ' (today)' : ''}<small>${ps.length} post${ps.length > 1 ? 's' : ''}</small></h2><div class="grid">${ps.map(postCard).join('')}</div></section>` : '';
    }).join('');
    const drafts = counts.draft || 0;
    $('#app').innerHTML = `
      <header class="pad"><div class="wrap">
        <div class="top"><div class="brand">${MARK}Adastra Technology &amp; Consulting</div><span class="sp"></span><button class="ghost" id="logout">Sign out</button></div>
        <h1>Social posts</h1>
        ${S.autoApprove ? '<div class="dry" style="background:#d9f2e3;color:#0f3d26">Auto-approve is on: new posts go out at their time unless you press Reject. Turn it off with "autoApprove": false in social/settings.json.</div>' : ''}
        ${S.dryRun ? '<div class="dry">Test mode: approved posts are marked as posted but nothing is sent to the networks. Set SOCIAL_DRY_RUN=0 in .env to go live.</div>' : ''}
        <div class="nets">${Object.entries(S.platforms).map(([k, n]) => netCard(k, n)).join('')}</div>
      </div></header>
      <div class="bar pad"><div class="wrap">
        <div class="wk"><button class="icon" id="prev" aria-label="Previous week">‹</button><span>${fmtShort(monday)} – ${fmtShort(addDays(monday, 6))}</span><button class="icon" id="next" aria-label="Next week">›</button></div>
        ${['all', 'review', 'linkedin', 'x', 'instagram'].map((f) => `<button class="chip" data-filter="${f}" aria-pressed="${filter === f}">${{ all: 'All', review: 'To review', linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram' }[f]}</button>`).join('')}
        <span class="sp"></span>
        ${drafts ? `<button class="act-main" id="approveall">Approve all ${drafts} waiting</button>` : ''}
        ${S.aiEnabled ? (S.drafting ? '<button class="act-sec" disabled>Claude is writing…</button>' : `<button class="act-sec" id="draft">${posts.length ? 'Fill empty slots' : 'Draft this week'} with Claude</button>`) : ''}
      </div></div>
      <main class="pad"><div class="wrap">
        <div class="tally">${['draft', 'changes', 'approved', 'published', 'rejected', 'failed', 'missed'].filter((k) => counts[k]).map((k) => `<span><b>${counts[k]}</b> ${STATUS[k].toLowerCase()}</span>`).join('') || '<span>No posts this week yet.</span>'}</div>
        ${body || `<p class="empty">Nothing planned for this week.${S.aiEnabled ? ' Use “Draft this week with Claude”, or' : ''} add a file to social/queue/ in the repository.</p>`}
        <details class="log" id="logbox"><summary>Activity log</summary><div class="logs" id="logs">Loading…</div></details>
      </div></main>`;
    const ta = $('[data-editform] textarea');
    if (ta) { const upd = () => { const p = posts.find((x) => x.id === editing); $('[data-count]').textContent = `(${p.platform === 'x' ? xLen(ta.value) : [...ta.value].length} characters)`; }; ta.addEventListener('input', upd); upd(); ta.focus(); }
    const rt = $('[data-rewriteform] textarea'); if (rt) rt.focus();
  }

  async function load() {
    const [st, ps] = await Promise.all([api('/state'), api(`/posts?from=${monday}&to=${addDays(monday, 6)}`)]);
    S = st; posts = ps.posts;
    render();
  }
  async function act(fn, ok) {
    if (busy) return;
    busy = true;
    try { await fn(); if (ok) toast(ok); await load(); } catch (e) { if (e.message !== 'signed out') toast(e.message); } finally { busy = false; }
  }

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('button,summary');
    if (!t) return;
    if (t.id === 'logout') return act(async () => { await api('/logout', { method: 'POST' }); showLogin(); });
    if (t.id === 'prev' || t.id === 'next') { monday = addDays(monday, t.id === 'prev' ? -7 : 7); editing = rewriting = null; return act(() => Promise.resolve()); }
    if (t.dataset.filter) { filter = t.dataset.filter; return render(); }
    if (t.id === 'approveall') return act(async () => { const r = await api('/week/approve', { body: { monday } }); toast(`${r.approved} posts approved`); });
    if (t.id === 'draft') { t.disabled = true; t.textContent = 'Claude is writing…'; return act(async () => { await api('/draft', { body: { monday } }); toast('Claude is writing this week. The posts appear here in a minute or two.'); pollDrafting(); }); }
    if (t.dataset.check) return act(async () => { const r = await api(`/platforms/${t.dataset.check}/check`, { method: 'POST' }); toast(`${NAME[t.dataset.check]}: ${r.message}`); });
    if (t.dataset.resume) return act(() => api(`/platforms/${t.dataset.resume}/resume`, { method: 'POST' }), 'Resumed');
    if (t.closest('summary') && t.closest('#logbox')) {
      try { const { log } = await api('/log'); $('#logs').textContent = log.map((l) => `${new Date(l.at).toLocaleString('en-GB', { timeZone: S.timezone })}  ${l.level.toUpperCase().padEnd(5)} ${l.post_id ? l.post_id + '  ' : ''}${l.message}`).join('\n') || 'Nothing yet.'; } catch {}
      return;
    }
    const art = t.closest('.post'); if (!art) return;
    const id = art.dataset.id;
    if (t.dataset.status) {
      const p = posts.find((x) => x.id === id);
      const status = p.status === t.dataset.status ? 'draft' : t.dataset.status;
      if (status === 'changes') { editing = null; rewriting = S.aiEnabled ? id : null; if (!S.aiEnabled) editing = id; }
      return act(() => api(`/posts/${id}`, { body: { status } }));
    }
    if (t.hasAttribute('data-edit')) { editing = editing === id ? null : id; rewriting = null; return render(); }
    if (t.hasAttribute('data-rewrite')) { rewriting = rewriting === id ? null : id; editing = null; return render(); }
    if (t.hasAttribute('data-cancel')) { editing = rewriting = null; return render(); }
    if (t.hasAttribute('data-posted')) {
      const url = prompt('Posted? Paste the link to your post to keep it here (optional), then press OK.', '');
      if (url === null) return;
      return act(() => api(`/posts/${id}`, { body: { posted: true, url } }), 'Marked as posted');
    }
    if (t.hasAttribute('data-retry')) return act(() => api(`/posts/${id}`, { body: { retry: true } }), 'It will be sent in the next few minutes');
  });

  document.addEventListener('submit', (e) => {
    const f = e.target;
    if (f.matches('[data-editform]')) {
      e.preventDefault();
      const id = f.closest('.post').dataset.id, p = posts.find((x) => x.id === id), v = Object.fromEntries(new FormData(f));
      const body = { text: v.text, day: v.day, time: v.time, note: v.note };
      if (p.card) body.card = { title: v.title, sub: v.sub, style: v.style };
      return act(async () => { await api(`/posts/${id}`, { body }); editing = null; }, 'Saved');
    }
    if (f.matches('[data-rewriteform]')) {
      e.preventDefault();
      const id = f.closest('.post').dataset.id, note = new FormData(f).get('note');
      f.querySelector('button').textContent = 'Claude is rewriting…';
      return act(async () => { await api(`/posts/${id}/rewrite`, { body: { note } }); rewriting = null; }, 'Rewritten. Review it again.');
    }
  });

  function pollDrafting() {
    const iv = setInterval(async () => {
      try {
        const st = await api('/state');
        if (!st.drafting) { clearInterval(iv); await load(); toast('New drafts are ready for review'); }
      } catch { clearInterval(iv); }
    }, 5000);
  }

  async function boot() {
    try {
      S = await api('/state');
      const qs = new URLSearchParams(location.search);
      for (const [k, name] of [['linkedin', 'LinkedIn'], ['x', 'X']]) {
        if (qs.get(k)) { toast(qs.get(k) === 'ok' ? `${name} connected` : `${name}: ${qs.get(k)}`); history.replaceState(null, '', '/social/'); }
      }
      monday = mondayOf(S.today);
      await load();
      if (!posts.length) { monday = addDays(monday, 7); await load(); } // nothing this week: show next week's plan
      if (S.drafting) pollDrafting();
    } catch (e) { if (e.message !== 'signed out') $('#app').innerHTML = `<p class="pad empty">${esc(e.message)}</p>`; }
  }
  boot();
})();
