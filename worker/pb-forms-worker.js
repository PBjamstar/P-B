/**
 * Phantom Bloodline — form relay (Cloudflare Worker)
 *
 * The website forms (join application, blacklist appeal and public suggestions) send their answers here. The Worker checks them,
 * builds the Discord message itself and posts it to the private webhook, so the webhook address is never in the
 * website's code. Set one secret on the Worker:  WEBHOOK_URL  (the Discord webhook for #website-applications).
 * Optional variable:  ALLOWED_ORIGIN  (default https://pbjamstar.github.io)
 */
const MAX_BODY = 12000;
const TIMEZONES = ['GMT', 'GMT+1', 'GMT+2', 'GMT+3', 'GMT-5', 'GMT-6', 'GMT-7', 'GMT-8', 'Other'];
const MIC = { yes: 'Yes', no: 'No' };
const BANS = { none: 'No bans or kicks', '1': '1 ban/kick', '2-3': '2–3 bans/kicks', '4+': '4+ bans/kicks' };
const MIN_AGE = 18;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// text from the internet is never allowed to ping anyone: break up @everyone, @here and <@mentions>
const clean = s => s.replace(/@(everyone|here)/gi, '@​$1').replace(/<@/g, '<@​').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const cors = origin => ({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' });
const reply = (status, body, origin) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });

function buildApply(b) {
  const discord = clean(str(b.discord, 40)), ign = clean(str(b.ign, 40)), age = parseInt(b.age, 10);
  const timezone = TIMEZONES.includes(b.timezone) ? b.timezone : '', mic = MIC[b.mic], bans = BANS[b.bans];
  const crews = clean(str(b.crews, 300)), why = clean(str(b.why, 1000)), extra = clean(str(b.extra, 500));
  if (discord.length < 2 || ign.length < 2 || !timezone || !mic || !bans || why.length < 50) return { error: 'Please fill in every required field.' };
  if (!(age >= MIN_AGE && age <= 99)) return { error: `You must be ${MIN_AGE} or older to join P-B VIP.` };
  return { body: {
    username: 'PB Application Bot', allowed_mentions: { parse: [] },
    embeds: [{ color: 0x7a0000, title: '🩸 New Website Application', timestamp: new Date().toISOString(), footer: { text: 'Phantom Bloodline | Website Application' }, fields: [
      { name: '👤 Discord', value: discord, inline: true }, { name: '🎮 Gamertag / Main name', value: ign, inline: true }, { name: '🎂 Age', value: String(age), inline: true },
      { name: '🌍 Timezone', value: timezone, inline: true }, { name: '🎤 Microphone', value: mic, inline: true }, { name: '🚫 Bans/Kicks', value: bans, inline: true },
      { name: '👥 Previous groups', value: crews || 'None', inline: false }, { name: '🔥 Why Phantom Bloodline?', value: why, inline: false }, { name: '📝 Extra Info', value: extra || '—', inline: false }
    ] }]
  } };
}

function buildAppeal(b) {
  const discord = clean(str(b.discord, 40)), discordId = str(b.discordId, 20), ign = clean(str(b.ign, 40));
  const reason = clean(str(b.reason, 1000)), why = clean(str(b.why, 1000)), extra = clean(str(b.extra, 500));
  if (!discord || !ign || !reason || !why) return { error: 'Please fill in every required field.' };
  if (!/^\d{17,20}$/.test(discordId)) return { error: 'Your Discord User ID should be 17 to 20 digits.' };
  return { body: {
    username: 'PB Appeal Bot', allowed_mentions: { parse: [] },
    embeds: [{ color: 0xFF4500, title: 'Blacklist Appeal', timestamp: new Date().toISOString(), footer: { text: 'Phantom Bloodline | Blacklist Appeal' }, fields: [
      { name: 'Discord', value: discord, inline: true }, { name: 'Discord ID', value: discordId, inline: true }, { name: 'IGN', value: ign, inline: true },
      { name: 'Why blacklisted?', value: reason }, { name: 'Why accept?', value: why }, { name: 'Additional info', value: extra || '—' }
    ] }]
  } };
}

function buildSuggest(b) {
  const idea = clean(str(b.idea, 800)), name = clean(str(b.name, 40));
  if (idea.length < 10) return { error: 'Please write a little more.' };
  return { body: {
    username: 'PB Suggestion Bot', allowed_mentions: { parse: [] },
    embeds: [{ color: 0x3498db, title: '💡 Website Suggestion', description: idea, timestamp: new Date().toISOString(), footer: { text: 'Phantom Bloodline | Website Suggestion' }, fields: [
      { name: 'From', value: name || 'Anonymous', inline: true }
    ] }]
  } };
}

export default {
  async fetch(request, env) {
    const origin = env.ALLOWED_ORIGIN || 'https://pbjamstar.github.io';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== 'POST') return reply(405, { ok: false, error: 'POST only' }, origin);
    if (request.headers.get('Origin') !== origin) return reply(403, { ok: false, error: 'Not allowed' }, origin);
    if (!env.WEBHOOK_URL) return reply(500, { ok: false, error: 'Not set up' }, origin);

    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply(413, { ok: false, error: 'Too big' }, origin);
    let b; try { b = JSON.parse(raw); } catch { return reply(400, { ok: false, error: 'Bad request' }, origin); }
    if (!b || typeof b !== 'object') return reply(400, { ok: false, error: 'Bad request' }, origin);

    // bots fill the hidden field or submit instantly; pretend it worked and send nothing
    if (b.hp || !(Number(b.elapsed) >= 4000)) return reply(200, { ok: true }, origin);

    // one submission per person per minute (per data centre)
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const key = new Request(`https://rate.limit/${encodeURIComponent(ip)}`);
    if (await caches.default.match(key)) return reply(429, { ok: false, error: 'Please wait a minute before sending another.' }, origin);

    const built = b.type === 'apply' ? buildApply(b) : b.type === 'appeal' ? buildAppeal(b) : b.type === 'suggest' ? buildSuggest(b) : { error: 'Unknown form.' };
    if (built.error) return reply(400, { ok: false, error: built.error }, origin);

    const res = await fetch(env.WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(built.body) });
    if (!res.ok) return reply(502, { ok: false, error: 'Could not deliver' }, origin);
    await caches.default.put(key, new Response('1', { headers: { 'Cache-Control': 'max-age=60' } }));
    return reply(200, { ok: true }, origin);
  }
};
