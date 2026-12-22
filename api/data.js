const { neon } = require('@neondatabase/serverless');
const sql = neon(process.env.DATABASE_URL || process.env.POSTGRES_URL);
const RK = { I: 1, C: 2 };
const isIPD = (st, sub) => { const t = (String(st || '') + ' ' + String(sub || '')).toUpperCase().replace(/[_\s:]+/g, ' '); return t.includes('CLOSED') && t.includes('SUCCESSFULLY TREATED'); };
let ready;
const init = () => ready || (ready = (async () => {
  await sql`create table if not exists kv (k text primary key, v jsonb)`;
  await sql`create table if not exists ledger (id text primary key, c text)`;
  await sql`create table if not exists copy (k text primary key, v jsonb)`;
  await sql`create table if not exists revenue (id text primary key, amt numeric)`;
  await sql`alter table revenue add column if not exists src text`;
  await sql`create table if not exists visited (id text primary key, src text)`;
  await sql`create table if not exists pii (id text primary key, n text, p text)`;
  await sql`create table if not exists creative (k text primary key, v jsonb)`;
  await sql`create table if not exists ipd (id text primary key)`;
})().catch(e => { ready = null; throw e; }));

module.exports = async (req, res) => {
  if (!process.env.APP_PASSWORD || req.headers['x-pass'] !== process.env.APP_PASSWORD)
    return res.status(401).json({ error: 'auth' });
  try {
    await init();
    if (req.method === 'GET') {
      if (req.query && req.query.creative) {
        const r = (await sql`select v from creative where k = ${String(req.query.creative)}`)[0];
        return res.json(r ? r.v : {});
      }
      const kv = await sql`select k, v from kv`;
      const led = await sql`select id, c from ledger`;
      const cp = await sql`select k, v from copy`;
      const pi = await sql`select id, n, p from pii`;
      const vi = await sql`select id, src from visited`;
      const vis = {};
      vi.forEach(x => (vis[x.id] = x.src));
      const rv = await sql`select id, amt from revenue`;
      const o = {}, ledger = {}, copy = {}, pii = {}, rev = {};
      rv.forEach(x => (rev[x.id] = Number(x.amt)));
      pi.forEach(x => (pii[x.id] = [x.n, x.p]));
      kv.forEach(x => (o[x.k] = x.v));
      led.forEach(x => (ledger[x.id] = x.c));
      cp.forEach(x => (copy[x.k] = x.v));
      const ip = await sql`select id from ipd`;
      const cr = await sql`select k, v - 'frames' as v, jsonb_array_length(coalesce(v->'frames','[]'::jsonb)) as n from creative`;
      const cre = {};
      cr.forEach(x => (cre[x.k] = { ...x.v, n: x.n }));
      return res.json({ ...(o.data || {}), ipd: ip.map(x => x.id), cre, ledger, copy, pii, rev, vis, spend: o.spend || null, rules: o.rules || null, changes: o.changes || [], adstatus: o.adstatus || { m: {}, f: {} }, google: o.google || null, gspend: o.gspend || null, grev: o.grev || {}, gcodes: o.gcodes || null, gopd: o.gopd || {}, updated: o.updated || 0 });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      if (b.R) {
        const led = await sql`select id, c from ledger`;
        const L = {};
        led.forEach(x => (L[x.id] = x.c));
        const ids = [], cs = [];
        b.R.forEach(x => {
          const k = String(x[11]), c = x[12];
          if (RK[c] && RK[c] > (RK[L[k]] || 0) && !ids.includes(k)) { ids.push(k); cs.push(c); }
        });
        if (ids.length)
          await sql`insert into ledger (id, c) select * from unnest(${ids}::text[], ${cs}::text[]) on conflict (id) do update set c = excluded.c`;
        const norm = s => String(s || '').toUpperCase().replace(/[_\s]+/g, ' ').trim();
        const vids = b.R.filter(x => x[12] === 'C' && norm(x[9]) === 'OPD VISITED').map(x => String(x[11]));
        if (vids.length)
          await sql`insert into visited (id, src) select i, 'auto' from unnest(${vids}::text[]) as t(i) on conflict (id) do nothing`;
        const pk = Object.keys(b.pii || {});
        if (pk.length)
          await sql`insert into pii (id, n, p) select * from unnest(${pk}::text[], ${pk.map(k => String(b.pii[k][0] || ''))}::text[], ${pk.map(k => String(b.pii[k][1] || ''))}::text[]) on conflict (id) do update set n = excluded.n, p = excluded.p`;
        const iids = b.R.filter(x => isIPD(x[8], x[9])).map(x => String(x[11]));
        if (iids.length)
          await sql`insert into ipd (id) select i from unnest(${iids}::text[]) as t(i) on conflict (id) do nothing`;
        await sql`insert into kv (k, v) values ('data', ${JSON.stringify({ C: b.C, S: b.S, A: b.A, R: b.R })}::jsonb) on conflict (k) do update set v = excluded.v`;
        await sql`insert into kv (k, v) values ('updated', ${JSON.stringify(Date.now())}::jsonb) on conflict (k) do update set v = excluded.v`;
      }
      if (b.spend)
        await sql`insert into kv (k, v) values ('spend', ${JSON.stringify(b.spend)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.rules)
        await sql`insert into kv (k, v) values ('rules', ${JSON.stringify(b.rules)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.changes)
        await sql`insert into kv (k, v) values ('changes', ${JSON.stringify(b.changes)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.adstatusF || b.adstatusM) {
        const cur = (await sql`select v from kv where k = 'adstatus'`)[0];
        const st = (cur && cur.v) || {};
        st.m = st.m || {}; st.f = st.f || {};
        if (b.adstatusF) Object.assign(st.f, b.adstatusF);
        if (b.adstatusM) { if (b.adstatusM.v) st.m[b.adstatusM.k] = b.adstatusM.v; else delete st.m[b.adstatusM.k]; }
        await sql`insert into kv (k, v) values ('adstatus', ${JSON.stringify(st)}::jsonb) on conflict (k) do update set v = excluded.v`;
      }
      if (Array.isArray(b.gcodes))
        await sql`insert into kv (k, v) values ('gcodes', ${JSON.stringify(b.gcodes)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.google && Array.isArray(b.google.R)) {
        const gids = b.google.R.filter(x => isIPD(x[6], x[7])).map(x => String(x[9]));
        if (gids.length)
          await sql`insert into ipd (id) select i from unnest(${gids}::text[]) as t(i) on conflict (id) do nothing`;
      }
      for (const key of ['google', 'gspend'])
        if (b[key])
          await sql`insert into kv (k, v) values (${key}, ${JSON.stringify(b[key])}::jsonb) on conflict (k) do update set v = excluded.v`;
      for (const key of ['grev', 'gopd'])
        if (b[key]) {
          const cur = (await sql`select v from kv where k = ${key}`)[0];
          const merged = Object.assign({}, (cur && cur.v) || {}, b[key]);
          await sql`insert into kv (k, v) values (${key}, ${JSON.stringify(merged)}::jsonb) on conflict (k) do update set v = excluded.v`;
        }
      if (b.rev) {
        if (Number(b.rev.amt) > 0)
          await sql`insert into revenue (id, amt, src) values (${String(b.rev.id)}, ${Number(b.rev.amt)}, 'manual') on conflict (id) do update set amt = excluded.amt, src = 'manual'`;
        else await sql`delete from revenue where id = ${String(b.rev.id)}`;
      }
      if (b.vis)
        await sql`insert into visited (id, src) values (${String(b.vis.id)}, ${b.vis.v === 'off' ? 'off' : 'manual'}) on conflict (id) do update set src = excluded.src`;
      if (b.revBulk) {
        const ids = Object.keys(b.revBulk).filter(k => Number(b.revBulk[k]) > 0);
        await sql`delete from revenue where src is distinct from 'manual'`;
        if (ids.length)
          await sql`insert into revenue (id, amt, src) select i, a, 'file' from unnest(${ids}::text[], ${ids.map(k => Number(b.revBulk[k]))}::numeric[]) as t(i, a) on conflict (id) do nothing`;
      }
      if (Array.isArray(b.copyBulk))
        for (const x of b.copyBulk)
          await sql`insert into copy (k, v) values (${x.k}, ${JSON.stringify(x.v)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.creative)
        await sql`insert into creative (k, v) values (${b.creative.k}, ${JSON.stringify(b.creative.v)}::jsonb) on conflict (k) do update set v = excluded.v`;
      if (b.creativeDel)
        await sql`delete from creative where k = ${String(b.creativeDel)}`;
      if (b.analyze) {
        const key = process.env.ANTHROPIC_API_KEY;
        if (!key) return res.status(400).json({ error: 'Analysis needs an ANTHROPIC_API_KEY environment variable in Vercel (Settings > Environment Variables). Add it and redeploy.' });
        const row = (await sql`select v from creative where k = ${String(b.analyze)}`)[0];
        if (!row || !(row.v.frames || []).length) return res.status(400).json({ error: 'No creative uploaded for this ad.' });
        const v = row.v, ctx = b.ctx || {};
        const content = v.frames.map(f => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: String(f).split(',')[1] } }));
        content.push({ type: 'text', text: 'You are reviewing a Meta ad creative for a cosmetic surgery hospital in India (rhinoplasty, liposuction, gynecomastia, facelift, lipoma, etc). ' + (v.type === 'video' ? 'The images are 3 frames from one video ad (start, middle, end).' : 'The image is a static ad.') + ' Ad name: ' + String(ctx.name || '') + '. Ad copy: ' + String(ctx.text || 'not provided') + '. Judge what the viewer SEES in the creative itself, mainly the first frame and on-screen text, not the ad copy. Reply with JSON only, no markdown: {"hooks":[1 to 3 of "Price-led","Doctor-led","Before/After","Offer","Educational","Testimonial","Problem-aware","Other"],"format":"Video" or "Image" or "Carousel","price":"Price shown" only if a rupee price is visible in the creative, else "No price","first_frame":"one sentence: what the first frame shows and its on-screen text","why":"one sentence on why these hooks"}' });
        const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: process.env.ANALYZE_MODEL || 'claude-sonnet-5-5', max_tokens: 600, messages: [{ role: 'user', content }] }) });
        const j = await r.json();
        if (!r.ok) return res.status(502).json({ error: 'Analysis failed: ' + ((j.error && j.error.message) || r.status) });
        const t = ((j.content || []).find(x => x.type === 'text') || {}).text || '';
        const m = t.match(/\{[\s\S]*\}/);
        let a;
        try { a = JSON.parse(m[0]); } catch (e) { return res.status(502).json({ error: 'Analysis returned an unreadable answer. Try again.' }); }
        const HKS = ['Price-led', 'Doctor-led', 'Before/After', 'Offer', 'Educational', 'Testimonial', 'Problem-aware', 'Other'];
        a.hooks = (Array.isArray(a.hooks) ? a.hooks : []).filter(h => HKS.includes(h));
        if (v.type === 'video') a.format = 'Video';
        a.at = Date.now();
        v.analysis = a;
        await sql`update creative set v = ${JSON.stringify(v)}::jsonb where k = ${String(b.analyze)}`;
        return res.json({ ok: true, analysis: a });
      }
      if (b.copy)
        await sql`insert into copy (k, v) values (${b.copy.k}, ${JSON.stringify(b.copy.v)}::jsonb) on conflict (k) do update set v = excluded.v`;
      return res.json({ ok: true });
    }
    res.status(405).end();
  } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
};
