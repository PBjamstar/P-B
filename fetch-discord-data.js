const rawFetch = require('node-fetch');
const fs = require('fs');

/**
 * fetchWithRetry — wraps node-fetch with automatic retries for transient
 * network errors (e.g. ERR_STREAM_PREMATURE_CLOSE, ECONNRESET, timeouts).
 */
async function fetchWithRetry(url, options = {}, retries = 3, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await rawFetch(url, options);
    } catch (err) {
      const transient = ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(err.code)
        || /premature close/i.test(err.message || '');
      if (transient && attempt < retries) {
        console.warn(`⚠️  Fetch failed (attempt ${attempt}/${retries}) for ${url}: ${err.message}. Retrying in ${delayMs}ms...`);
        await new Promise(r => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
}
const fetch = fetchWithRetry;

/**
 * Reads and parses a response body as JSON, retrying the whole request
 * (via refetch callback) if the body stream closes prematurely.
 */
async function readJsonWithRetry(refetchFn, maxAttempts = 4) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await refetchFn();
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Request failed: ${res.status} ${errText}`);
      }
      return await res.json();
    } catch (err) {
      const transient = err.code === 'ERR_STREAM_PREMATURE_CLOSE'
        || err.code === 'ECONNRESET'
        || /premature close/i.test(err.message || '');
      if (transient && attempt < maxAttempts) {
        console.warn(`⚠️  Request failed (attempt ${attempt}/${maxAttempts}): ${err.message}. Retrying...`);
        await new Promise(r => setTimeout(r, 2000 * attempt));
        continue;
      }
      throw err;
    }
  }
}

const TOKEN = process.env.DISCORD_TOKEN;
const GUILD_ID = process.env.GUILD_ID;

// The team and the P-B VIP group. Roles are matched by ID where the ID has never changed, and by name for the newer job roles
// (their IDs are only known to the bot). The names shown on the site are the ones written here, so renaming a role in Discord is safe.
const PB_MEMBER_ROLE_ID = '1393326899559661588'; // P-B VIP
const TIERS = [
  { id: '1414318647836676146', name: 'Founder',          emoji: '👑', order: 1,  staff: true },
  { id: '1393326324927697017', name: 'Manager',          emoji: '🎩', order: 2,  staff: true },
  { id: '1393326479592521728', name: 'Supporting Staff', emoji: '🔱', order: 3,  staff: true },
  { id: '1393326540028252210', name: 'Head Promoter',    emoji: '🎯', order: 4,  staff: true },
  { byName: 'moderator',       name: 'Moderator',        emoji: '🛡️', order: 5,  staff: true },
  { id: '1393350418683396198', name: 'Promoter',         emoji: '📋', order: 6,  staff: true },
  { byName: 'events',          name: 'Events',           emoji: '🎉', order: 7,  staff: true },
  { byName: 'streamersupport', name: 'Streamer Support', emoji: '🎥', order: 8,  staff: true },
  { byName: 'trialmoderator',  name: 'Trial Moderator',  emoji: '🔰', order: 9,  staff: true },
  { byName: 'trialstaff',      name: 'Trial Staff',      emoji: '🔰', order: 10, staff: true },
  // every staff member holds this umbrella role, so it only shows for staff who have no job role yet
  { id: '1393326980006678669', name: 'Staff',            emoji: '🩸', order: 11, staff: true },
  { id: PB_MEMBER_ROLE_ID,     name: 'P-B VIP',          emoji: '🩸', order: 12, staff: false },
];
const plainName = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** roleId → tier, built from the server's real roles. */
function buildRoleMap(roles) {
  const map = {};
  for (const tier of TIERS) {
    const role = tier.id
      ? roles.find(r => r.id === tier.id)
      : roles.find(r => !r.managed && plainName(r.name) === tier.byName);
    if (role) map[role.id] = tier;
  }
  return map;
}
let ROLE_MAP = {};
let STAFF_ROLE_IDS = [];

// Default Discord avatar index — must use BigInt for snowflake precision
function defaultAvatarIndex(userId) {
  try {
    return Number(BigInt(userId) % 5n);
  } catch {
    return 0;
  }
}

function avatarUrl(member) {
  if (member.user.avatar) {
    return `https://cdn.discordapp.com/avatars/${member.user.id}/${member.user.avatar}.webp?size=64`;
  }
  // Members with a per-guild avatar (member.avatar) take priority over user avatar
  if (member.avatar) {
    return `https://cdn.discordapp.com/guilds/${GUILD_ID}/users/${member.user.id}/avatars/${member.avatar}.webp?size=64`;
  }
  return `https://cdn.discordapp.com/embed/avatars/${defaultAvatarIndex(member.user.id)}.png`;
}

async function fetchAllMembers() {
  let members = [];
  let after = '0';

  while (true) {
    const batch = await readJsonWithRetry(() => fetch(
      `https://discord.com/api/v10/guilds/${GUILD_ID}/members?limit=1000&after=${after}`,
      { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } }
    ));

    if (!batch.length) break;
    members = members.concat(batch);
    // Only continue paginating if we got a full page
    if (batch.length < 1000) break;
    after = batch[batch.length - 1].user.id;
  }

  return members;
}

async function fetchRoles() {
  return readJsonWithRetry(() => fetch(
    `https://discord.com/api/v10/guilds/${GUILD_ID}/roles`,
    { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } }
  ));
}

async function fetchChannels() {
  return readJsonWithRetry(() => fetch(
    `https://discord.com/api/v10/guilds/${GUILD_ID}/channels`,
    { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } }
  ));
}

async function fetchGuild() {
  return readJsonWithRetry(() => fetch(
    `https://discord.com/api/v10/guilds/${GUILD_ID}?with_counts=true`,
    { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } }
  ));
}

async function main() {
  console.log('Fetching Discord data...');

  const [allMembers, guild, guildRoles] = await Promise.all([fetchAllMembers(), fetchGuild(), fetchRoles()]);
  ROLE_MAP = buildRoleMap(guildRoles);
  STAFF_ROLE_IDS = Object.entries(ROLE_MAP).filter(([, t]) => t.staff).map(([id]) => id);
  console.log(`Matched ${Object.keys(ROLE_MAP).length} of ${TIERS.length} team and VIP roles`);

  console.log(`Total members fetched from API: ${allMembers.length}`);

  const ALL_RANK_ROLE_IDS = new Set(Object.keys(ROLE_MAP));

  // Count everyone with ANY rank role OR the P-B member role
  // (catches people whose rank role assignment is pending but already have PB_MEMBER)
  const pbMembers = allMembers.filter(m =>
    !m.user.bot &&
    (m.roles.some(r => ALL_RANK_ROLE_IDS.has(r)) || m.roles.includes(PB_MEMBER_ROLE_ID))
  );
  const vipCount = allMembers.filter(m => !m.user.bot && m.roles.includes(PB_MEMBER_ROLE_ID)).length;

  console.log(`P-B members found: ${pbMembers.length}`);

  // Group by highest rank
  const ranked = {};
  for (const roleId of Object.keys(ROLE_MAP)) {
    ranked[roleId] = [];
  }

  // Fallback bucket for members with PB_MEMBER role but no rank role yet
  const unranked = [];

  for (const member of pbMembers) {
    let highestRole = null;
    let highestOrder = 999;

    for (const roleId of member.roles) {
      if (ROLE_MAP[roleId] && ROLE_MAP[roleId].order < highestOrder) {
        highestOrder = ROLE_MAP[roleId].order;
        highestRole = roleId;
      }
    }

    const entry = {
      id: member.user.id,
      username: member.user.username,
      displayName: member.nick || member.user.global_name || member.user.username,
      avatar: avatarUrl(member),
      isTrial: false,
    };

    if (highestRole) {
      ranked[highestRole].push(entry);
    } else {
      // Has PB_MEMBER role but no rank — log for visibility
      console.warn(`⚠️  Member ${entry.displayName} (${entry.id}) has PB_MEMBER role but no rank role`);
      unranked.push(entry);
    }
  }

  // Sort alphabetically within each rank
  for (const roleId of Object.keys(ranked)) {
    ranked[roleId].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  const trialCount = 0; // the trial stage is retired; kept so older pages do not break
  const activeRanksCount = Object.values(ranked).filter(arr => arr.length > 0).length;

  console.log(`Active trials: ${trialCount}`);
  console.log(`Active ranks: ${activeRanksCount}`);
  if (unranked.length > 0) {
    console.warn(`⚠️  ${unranked.length} members have PB_MEMBER role but no rank — they will not appear on the roster`);
  }

  const roster = {
    updatedAt: new Date().toISOString(),
    totalMembers: vipCount,
    trialCount,
    guildName: guild.name,
    guildIcon: guild.icon
      ? `https://cdn.discordapp.com/icons/${GUILD_ID}/${guild.icon}.webp?size=128`
      : null,
    approximateMemberCount: guild.approximate_member_count || 0,
    approximatePresenceCount: guild.approximate_presence_count || 0,
    ranks: Object.entries(ROLE_MAP)
      .sort((a, b) => a[1].order - b[1].order)
      .map(([roleId, info]) => ({
        id: roleId,
        name: info.name,
        emoji: info.emoji,
        members: ranked[roleId] || [],
        count: (ranked[roleId] || []).length,
      }))
      .filter(r => r.count > 0),
  };

  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync('data/roster.json', JSON.stringify(roster, null, 2));
  console.log(`✅ Saved ${pbMembers.length} P-B members across ${roster.ranks.length} ranks`);

  const stats = {
    updatedAt: new Date().toISOString(),
    totalMembers: vipCount,
    trialCount,
    staffCount: allMembers.filter(m => !m.user.bot && m.roles.some(r => STAFF_ROLE_IDS.includes(r))).length,
    activeRanks: activeRanksCount,
    onlineCount: guild.approximate_presence_count || 0,
    totalServerCount: guild.approximate_member_count || 0,
  };
  fs.writeFileSync('data/stats.json', JSON.stringify(stats, null, 2));
  console.log('✅ Stats saved');

  // ── Streamers (members with the Streamer role: they chose to apply and staff approved them) ──
  try {
    const streamerRole = guildRoles.find(r => !r.managed && plainName(r.name) === 'streamer');
    const streamers = streamerRole ? allMembers.filter(m => !m.user.bot && m.roles.includes(streamerRole.id)).map(m => ({
      id: m.user.id, name: m.nick || m.user.global_name || m.user.username, avatar: avatarUrl(m)
    })).sort((a, b) => a.name.localeCompare(b.name)) : [];
    fs.writeFileSync('data/streamers.json', JSON.stringify(streamers, null, 2));
    console.log(`✅ Streamers saved: ${streamers.length}`);

    // One small page per streamer, so a shared link gets a proper preview (their name and avatar) in Discord, X and WhatsApp
    try {
      const tpl = fs.readFileSync('streamer-template.html', 'utf8');
      const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      fs.mkdirSync('s', { recursive: true });
      const keep = new Set();
      for (let s of streamers) {
        if (!/^\d{5,25}$/.test(String(s.id))) continue;
        const okAvatar = /^https:\/\/cdn\.discordapp\.com\//.test(s.avatar || '');
        if (okAvatar) s = { ...s, avatar: s.avatar.replace(/size=\d+/, 'size=256') };   // the roster uses tiny avatars; a profile page and share preview need a sharper one
        const image = okAvatar ? s.avatar : 'https://pbjamstar.github.io/P-B/og-image.jpg';
        const avatarTag = okAvatar ? `<img src="${esc(s.avatar)}" alt="" width="144" height="144">` : '<div class="ph">🎥</div>';
        const page = tpl.split('{{NAME}}').join(esc(s.name)).split('{{ID}}').join(String(s.id)).split('{{IMAGE}}').join(esc(image)).split('{{AVATAR_TAG}}').join(avatarTag);
        fs.writeFileSync(`s/${s.id}.html`, page);
        keep.add(`${s.id}.html`);
      }
      for (const f of fs.readdirSync('s')) if (f.endsWith('.html') && !keep.has(f)) fs.unlinkSync(`s/${f}`);
      console.log(`✅ Streamer pages written: ${keep.size}`);
    } catch (err) { console.warn('⚠️ Streamer pages failed:', err.message); }
  } catch (err) {
    console.warn('⚠️ Streamers export failed:', err.message);
    fs.writeFileSync('data/streamers.json', JSON.stringify([], null, 2));
  }

  // ── Staff JSON ────────────────────────────────────────────────────────────
  const staffRoleSet = new Set(STAFF_ROLE_IDS);
  const staffMembers = allMembers
    .filter(m => !m.user.bot && m.roles.some(r => staffRoleSet.has(r)))
    .map(member => {
      let highestRole = null;
      let highestOrder = 999;
      for (const roleId of member.roles) {
        if (ROLE_MAP[roleId] && ROLE_MAP[roleId].order < highestOrder) {
          highestOrder = ROLE_MAP[roleId].order;
          highestRole = roleId;
        }
      }
      return {
        name: member.nick || member.user.global_name || member.user.username,
        rank: highestRole ? ROLE_MAP[highestRole].name : 'Staff',
        emoji: highestRole ? ROLE_MAP[highestRole].emoji : '🩸',
        avatar: avatarUrl(member),
        order: highestRole ? ROLE_MAP[highestRole].order : 99,
      };
    })
    .sort((a, b) => a.order - b.order);

  fs.writeFileSync('data/staff.json', JSON.stringify(staffMembers, null, 2));
  console.log(`✅ Staff saved: ${staffMembers.length} members`);

  // ── Blacklist export ───────────────────────────────────────────────────────
  // Reads the blacklist channel and exports Discord user IDs + IGNs to blacklist.json
  // The website checks this before accepting an application
  const BLACKLIST_CHANNEL_ID = '1393335632947970098';
  try {
    // Use raw HTTP API (no discord.js client in this script)
    const blacklisted = [];
    let lastId = null;
    while (true) {
      const url = lastId
        ? `https://discord.com/api/v10/channels/${BLACKLIST_CHANNEL_ID}/messages?limit=100&before=${lastId}`
        : `https://discord.com/api/v10/channels/${BLACKLIST_CHANNEL_ID}/messages?limit=100`;
      const bRes = await fetch(url, { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } });
      if (!bRes.ok) break;
      const msgs = await bRes.json();
      if (!msgs.length) break;
      for (const msg of msgs) {
        if (!msg.embeds || !msg.embeds.length) continue;
        const embed = msg.embeds[0];
        const idField = embed.fields?.find(f => f.name.includes('Discord User'));
        const ignField = embed.fields?.find(f => f.name.includes('In-Game Name'));
        const reasonField = embed.fields?.find(f => /reason/i.test(f.name));
        if (idField) {
          const idMatch = idField.value.match(/\d{17,20}/);
          if (idMatch) {
            const member = allMembers.find(m => m.user.id === idMatch[0]);
            blacklisted.push({
              userId: idMatch[0],
              discordUsername: member ? member.user.username : '',
              ign: ignField?.value?.toLowerCase() || '',
              reason: (reasonField?.value || '').slice(0, 300),
              date: msg.timestamp
            });
          }
        }
      }
      lastId = msgs[msgs.length - 1].id;
      if (msgs.length < 100) break;
    }
    fs.writeFileSync('data/blacklist.json', JSON.stringify(blacklisted, null, 2));
    console.log(`✅ Blacklist saved: ${blacklisted.length} entries`);
  } catch (err) {
    console.warn('⚠️ Blacklist export failed:', err.message);
    fs.writeFileSync('data/blacklist.json', JSON.stringify([], null, 2));
  }

  return allMembers;
}

// ── Channel message fetcher ────────────────────────────────────────────────────
async function fetchChannelMessages(channelId, limit = 50) {
  const res = await fetch(
    `https://discord.com/api/v10/channels/${channelId}/messages?limit=${limit}`,
    { headers: { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' } }
  );
  if (!res.ok) throw new Error(`Failed to fetch messages from ${channelId}: ${res.status}`);
  return res.json();
}

// ── Pinned messages fetcher ─────────────────────────────────────────────────
async function fetchPinnedMessages(channelId) {
  const headers = { Authorization: `Bot ${TOKEN}`, 'Accept-Encoding': 'identity' };
  // Discord's newer pins endpoint wraps each pin as { message }; fall back to the old one if it isn't available
  let res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages/pins?limit=50`, { headers });
  if (res.ok) {
    const data = await res.json();
    return (data.items || []).map(i => i.message).filter(Boolean);
  }
  res = await fetch(`https://discord.com/api/v10/channels/${channelId}/pins`, { headers });
  if (!res.ok) throw new Error(`Failed to fetch pins from ${channelId}: ${res.status}`);
  return res.json();
}

// The bot stores data in pins as "||STORE:<name>:chunk<N>||\n<json>" (older builds: "||STORE:<name>||\n<json>").
// Reassembles every chunk for <name> in order and returns the parsed object, or null if none found.
function readStore(pins, name) {
  const re = new RegExp(`^\\|\\|STORE:${name}(?::chunk(\\d+))?\\|\\|`);
  const hits = pins
    .map(m => {
      const hit = re.exec(m.content || '');
      return hit ? { chunked: hit[1] !== undefined, i: Number(hit[1] || 0), body: m.content.slice(hit[0].length).replace(/^\r?\n/, '') } : null;
    })
    .filter(Boolean);
  // Prefer the chunked format; only fall back to a legacy single pin if no chunks exist
  const chunked = hits.filter(h => h.chunked).sort((a, b) => a.i - b.i);
  const parts = chunked.length ? chunked : hits.filter(h => !h.chunked);
  if (!parts.length) return null;
  return JSON.parse(parts.map(p => p.body).join(''));
}

async function exportNews() {
  // The news comes from #announcements (found by name, so it keeps working if the channel is moved or renamed with emoji)
  try {
    const channels = await fetchChannels();
    const announceCh = channels.find(c => (c.type === 0 || c.type === 5) && plainName(c.name) === 'announcements');
    if (!announceCh) throw new Error('no #announcements channel found');
    const NEWS_CHANNEL_ID = announceCh.id;
    const messages = await fetchChannelMessages(NEWS_CHANNEL_ID, 30);
    const news = messages
      .filter(m => !m.author.bot || m.embeds.length > 0)
      .slice(0, 10)
      .map(msg => {
        // Use embed if present, otherwise use message content
        if (msg.embeds.length > 0) {
          const embed = msg.embeds[0];
          return {
            title: embed.title || 'Announcement',
            body: embed.description || embed.fields?.[0]?.value || '',
            date: msg.timestamp,
            tag: embed.footer?.text || 'Update',
            color: embed.color || null
          };
        }
        return {
          title: msg.content.split('\n')[0].replace(/[*_#>]/g, '').trim().slice(0, 80) || 'Announcement',
          body: msg.content.split('\n').slice(1).join('\n').trim().slice(0, 1500) || msg.content.trim().slice(0, 1500),
          date: msg.timestamp,
          tag: 'Update',
          color: null
        };
      })
      .filter(n => n.body || n.title);
    fs.writeFileSync('data/news.json', JSON.stringify(news, null, 2));
    console.log(`✅ News saved: ${news.length} items`);
  } catch (err) {
    console.warn('⚠️ News export failed:', err.message);
    fs.writeFileSync('data/news.json', JSON.stringify([], null, 2));
  }
}

async function exportDonations(allMembers) {
  // The bot posts and keeps two live leaderboard embeds in the leaderboard channel.
  // We read those embeds to extract the data rather than parsing raw Discord store pins.
  const LEADERBOARD_CHANNEL_ID = '1504946487203987679';
  // Goal data still comes from the donations store pin
  const DATA_CHANNEL_ID = '1504797125815566424';

  let goal = 0, goalLabel = '', totalRaised = 0, realTotal = 0;
  let ingameLeaderboard = [], realLeaderboard = [];

  try {
    // ── Goal + total from data channel pin ─────────────────────────────────
    const pins = await fetchPinnedMessages(DATA_CHANNEL_ID);
    const donationData = readStore(pins, 'donations');
    if (donationData) {
      goal = donationData.goal || 0;
      goalLabel = donationData.goalLabel || '';
      totalRaised = (donationData.donations || []).reduce((s, d) => s + Number(d.amount), 0);
    }
    const realData = readStore(pins, 'real_donations');
    if (realData) {
      realTotal = (realData.donations || []).reduce((s, d) => s + Number(d.amount), 0);
    }
  } catch (err) {
    console.warn('⚠️ Could not read donation store pins:', err.message);
  }

  try {
    // ── Leaderboard from bot leaderboard channel ───────────────────────────
    const messages = await fetchChannelMessages(LEADERBOARD_CHANNEL_ID, 10);

    for (const msg of messages) {
      if (!msg.embeds || !msg.embeds.length) continue;
      const embed = msg.embeds[0];
      if (!embed.title) continue;

      const isIngame = embed.title.includes('In-Game') || embed.title.includes('Cash');
      const isReal = embed.title.includes('Real') || embed.title.includes('Money') || embed.title.includes('GBP') || embed.title.includes('£');

      if (!isIngame && !isReal) continue;

      // Find all-time top 10 field
      const allTimeField = embed.fields?.find(f =>
        f.name.includes('All-Time') || f.name.includes('All Time')
      );
      if (!allTimeField) continue;

      // Parse rows like: "🥇 <@userid> — **$20.00M** *(3 donations)*"
      // or: "🥇 <@userid> — **£50.00**"
      const rows = allTimeField.value.split('\n').filter(r => r.trim());
      const entries = [];
      let rank = 1;
      for (const row of rows) {
        if (row.includes('No donations')) break;
        // Extract user ID from <@userid>
        const userMatch = row.match(/<@!?(\d+)>/);
        // Extract amount — match $X.XXM, $X.XK, $X,XXX, £X.XX
        const amountMatch = row.match(/\*\*([\$£][^*]+)\*\*/);
        if (userMatch && amountMatch) {
          const userId = userMatch[1];
          // Find username from member list
          const member = allMembers.find(m => m.user.id === userId);
          const username = member
            ? (member.nick || member.user.global_name || member.user.username)
            : `User ${userId.slice(-4)}`;
          // Parse amount back to number for sorting
          const rawAmount = amountMatch[1].replace(/[£$,]/g, '');
          let amount = 0;
          if (rawAmount.endsWith('M')) amount = parseFloat(rawAmount) * 1_000_000;
          else if (rawAmount.endsWith('K')) amount = parseFloat(rawAmount) * 1_000;
          else amount = parseFloat(rawAmount) || 0;
          entries.push({ rank, userId, username, total: amount, displayAmount: amountMatch[1] });
          rank++;
        }
      }

      if (isIngame) ingameLeaderboard = entries.slice(0, 10);
      else if (isReal) realLeaderboard = entries.slice(0, 10);
    }

    console.log(`✅ Leaderboards parsed — in-game: ${ingameLeaderboard.length}, real: ${realLeaderboard.length}`);
  } catch (err) {
    console.warn('⚠️ Could not read leaderboard channel:', err.message);
  }

  const webData = {
    goal,
    goalLabel,
    updatedAt: new Date().toISOString(),
    totalRaised,
    realTotal,
    ingameLeaderboard,
    realLeaderboard,
  };

  fs.writeFileSync('data/donations.json', JSON.stringify(webData, null, 2));
  console.log(`✅ Donations saved`);

  // ── Former Members ────────────────────────────────────────────────────────
  const FORMER_MEMBER_ROLE_ID = '1393327049879326730';
  try {
    const formerMembers = allMembers
      .filter(m => !m.user.bot && m.roles.includes(FORMER_MEMBER_ROLE_ID))
      .map(m => ({
        id: m.user.id,
        username: m.user.username,
        displayName: m.nick || m.user.global_name || m.user.username,
        avatar: avatarUrl(m),
      }));
    fs.writeFileSync('data/former-members.json', JSON.stringify(formerMembers, null, 2));
    console.log(`✅ Former members saved: ${formerMembers.length}`);
  } catch (err) {
    console.warn('⚠️ Former members failed:', err.message);
    fs.writeFileSync('data/former-members.json', JSON.stringify([], null, 2));
  }

  // ── Status (for bot status page) ─────────────────────────────────────────
  try {
    // Read from already-written data files so we don't need variables from outer scope
    const statsRaw = JSON.parse(fs.readFileSync('data/stats.json', 'utf-8'));
    let blacklistCount = 0;
    let formerMemberCount = 0;
    try { blacklistCount = JSON.parse(fs.readFileSync('data/blacklist.json', 'utf-8')).length; } catch {}
    try { formerMemberCount = JSON.parse(fs.readFileSync('data/former-members.json', 'utf-8')).length; } catch {}
    const statusData = {
      updatedAt: new Date().toISOString(),
      memberCount: statsRaw.totalMembers || 0,
      trialCount: statsRaw.trialCount || 0,
      staffCount: statsRaw.staffCount || 0,
      totalServerMembers: statsRaw.totalServerCount || 0,
      lastRosterUpdate: statsRaw.updatedAt || new Date().toISOString(),
      blacklistCount,
      formerMemberCount,
    };
    fs.writeFileSync('data/status.json', JSON.stringify(statusData, null, 2));
    console.log('✅ Status saved');
  } catch (err) {
    console.warn('⚠️ Status save failed:', err.message);
  }
}

(async () => {
  const allMembers = await main();
  await exportNews().catch(err => console.warn('News export error:', err.message));
  await exportDonations(allMembers).catch(err => console.warn('Donations export error:', err.message));
})().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});

