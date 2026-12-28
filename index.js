'use strict';
/* Prism Customs bot: single file. All settings live in .env */
require('dotenv').config({ path: require('path').join(__dirname, '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const {
  Client, GatewayIntentBits, Partials, Events, MessageFlags, ChannelType, ActivityType,
  PermissionFlagsBits: P, SlashCommandBuilder, AttachmentBuilder, ContainerBuilder,
  TextDisplayBuilder, SectionBuilder, SeparatorBuilder, MediaGalleryBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle, LabelBuilder, FileUploadBuilder, ThumbnailBuilder, escapeMarkdown,
} = require('discord.js');

/* ========================= CONFIG ========================= */
// Also handles hosts (e.g. Railway) that keep the quotes or a literal \n in a value
const env = (k, d = '') => (process.env[k] ?? '').trim().replace(/^"([\s\S]*)"$/, '$1').replace(/\\n/g, '\n') || d;
const num = (k, d) => (Number.isFinite(Number(env(k, 'x'))) ? Number(env(k)) : d);
const list = (k, d = '', sep = ',') => env(k, d).split(sep).map((s) => s.trim()).filter(Boolean);
const BRAND = env('BRAND_NAME', 'Prism Customs');
const PREFIX = env('PREFIX', '.');
const CURRENCY = env('CURRENCY', 'R$');
const GUILD_ID = env('GUILD_ID');
const price = (v) => (/^\d+$/.test(String(v)) ? `${Number(v).toLocaleString('en-US')}${CURRENCY}` : String(v));

const SERVICES = list('SERVICES', 'liveries,clothing,graphics,discord,system').map((key) => {
  const K = `SERVICE_${key.toUpperCase()}`;
  return {
    key, name: env(`${K}_NAME`, key), desc: env(`${K}_DESC`, `Order ${key}`),
    price: env(`${K}_PRICE`, 'Ask'), category: env(`${K}_CATEGORY_ID`), role: env(`${K}_ROLE_ID`),
    icon: env(`${K}_ICON`, 'box'),
  };
});
const PERKS = Array.from({ length: 20 }, (_, i) => env(`PERK_${i + 1}`)).filter(Boolean).map((line, i) => {
  const [name, cost, role, gamepass, desc, url] = line.split('|').map((s) => s.trim());
  return { key: String(i), name, cost, role, gamepass, desc: desc || name, url };
});

/* ========================= STORAGE ========================= */
const DB_FILE = path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname, 'data.json');
const blank = () => ({
  links: {}, pending: {}, tickets: {}, ticketCount: 0, warns: {}, cases: [], tempbans: [],
  giveaways: {}, suggestions: {}, portfolios: {}, records: {}, lockdown: {}, status: {}, claims: {}, apps: {},
});
let db = blank();
try {
  if (fs.existsSync(DB_FILE)) db = { ...blank(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
} catch (e) {
  console.error('data.json is damaged. Fix or remove it before starting:', e.message);
  process.exit(1);
}
function save() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}

/* ========================= PNG DRAWING ========================= */
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (w * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------- custom emoji icons (16x16 grid) ---------- */
const R = (x, y, w, h) => (a, b) => a >= x && a <= x + w && b >= y && b <= y + h;
const C = (x, y, r) => (a, b) => (a - x) ** 2 + (b - y) ** 2 <= r * r;
const L = (x1, y1, x2, y2, t = 1.6) => (a, b) => {
  const dx = x2 - x1, dy = y2 - y1;
  const k = Math.max(0, Math.min(1, ((a - x1) * dx + (b - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a - x1 - k * dx, b - y1 - k * dy) <= t / 2;
};
const any = (...f) => (a, b) => f.some((g) => g(a, b));
const cut = (f, g) => (a, b) => f(a, b) && !g(a, b);
const doc = (...marks) => cut(R(3, 1, 10, 14), any(...marks));
const ICONS = {
  car: any(R(1, 7, 14, 5), R(4, 4, 8, 4), C(4, 12.5, 2), C(12, 12.5, 2)),
  shirt: any(R(4, 3, 8, 12), L(4, 4, 1.5, 7, 3), L(12, 4, 14.5, 7, 3)),
  palette: cut(C(8, 8, 7), any(C(5, 5, 1.4), C(10, 4.5, 1.4), C(12, 9, 1.4), C(7, 12, 2))),
  bot: any(cut(R(2, 5, 12, 9), any(C(5.5, 9, 1.5), C(10.5, 9, 1.5))), R(7.3, 1, 1.4, 4), C(8, 2, 1.4)),
  gear: cut(any(C(8, 8, 5), L(8, 1, 8, 15, 2.6), L(1, 8, 15, 8, 2.6), L(3, 3, 13, 13, 2.6), L(13, 3, 3, 13, 2.6)), C(8, 8, 2.2)),
  book: cut(R(2, 2, 12, 12), any(R(7.4, 2, 1.2, 12), R(3.5, 5, 3, 1), R(9.5, 5, 3, 1))),
  clipboard: any(doc(R(5, 6, 6, 1.2), R(5, 9, 6, 1.2)), R(5.5, 0, 5, 2.5)),
  doc: doc(L(7, 6, 5, 8.5, 1.2), L(5, 8.5, 7, 11, 1.2), L(9, 6, 11, 8.5, 1.2), L(11, 8.5, 9, 11, 1.2)),
  chat: any(cut(C(8, 7.5, 6.5), any(C(5, 7.5, 1), C(8, 7.5, 1), C(11, 7.5, 1))), L(4, 11, 2.5, 15, 2.5)),
  briefcase: any(R(1, 5, 14, 9), L(5.5, 5, 5.5, 2.5, 1.5), L(10.5, 5, 10.5, 2.5, 1.5), L(5.5, 2.5, 10.5, 2.5, 1.5)),
  users: any(C(5.5, 4.5, 2.8), C(11.5, 5.5, 2.2), R(1, 8.5, 9, 6), R(10.8, 9, 4, 5)),
  gift: any(cut(R(2, 7, 12, 8), R(7.2, 7, 1.6, 8)), R(1, 4.5, 14, 2), C(5.8, 3, 1.8), C(10.2, 3, 1.8)),
  trophy: any(R(4, 1, 8, 7), C(8, 8, 4), R(7, 11, 2, 3), R(4.5, 13.5, 7, 2), L(2, 3, 4, 7, 1.4), L(14, 3, 12, 7, 1.4)),
  calendar: any(cut(R(2, 3, 12, 12), any(R(2, 6, 12, 1), R(5, 9, 2, 2), R(9, 9, 2, 2))), R(4.5, 1, 1.5, 3), R(10, 1, 1.5, 3)),
  star: any(L(8, 1.5, 8, 14.5, 2.4), L(2, 5, 14, 11, 2.4), L(14, 5, 2, 11, 2.4), C(8, 8, 3.5)),
  check: any(L(2, 8.5, 6.5, 13, 3), L(6.5, 13, 14, 3.5, 3)),
  cross: any(L(3, 3, 13, 13, 3), L(13, 3, 3, 13, 3)),
  shield: (a, b) => b >= 1.5 && b <= 15 && Math.abs(a - 8) <= (b < 8 ? 6 : 6 * (15 - b) / 7),
  link: any(L(3, 13, 13, 3, 2.5), cut(C(4.5, 11.5, 3.8), C(4.5, 11.5, 2)), cut(C(11.5, 4.5, 3.8), C(11.5, 4.5, 2))),
  cart: any(R(4, 4, 10, 6), L(1, 2, 4, 4, 1.5), L(4, 9, 4.5, 12, 1.5), L(4.5, 12, 13, 12, 1.5), C(6, 14, 1.4), C(12, 14, 1.4)),
  bulb: any(C(8, 6, 5), R(5.8, 10, 4.4, 2), R(6.3, 13, 3.4, 2)),
  up: any(L(8, 3, 8, 14, 3), L(8, 2.5, 3, 8, 3), L(8, 2.5, 13, 8, 3)),
  down: any(L(8, 2, 8, 13, 3), L(8, 13.5, 3, 8, 3), L(8, 13.5, 13, 8, 3)),
  image: cut(R(1, 2, 14, 12), any(C(5, 6, 1.6), L(4, 12, 9, 8, 1.2), L(9, 8, 13, 12, 1.2))),
  box: cut(R(2, 3, 12, 11), any(R(2, 6, 12, 1), R(6.5, 8, 3, 1.3))),
  horn: any(L(3, 8, 13, 4, 3.5), L(3, 8, 13, 11, 3.5), R(12, 2, 2.5, 11), L(5, 9, 6, 14, 2)),
  lock: any(cut(R(3, 7, 10, 8), C(8, 11, 1.5)), cut(C(8, 6, 4), any(C(8, 6, 2.3), R(0, 7, 16, 9)))),
  info: cut(C(8, 8, 7), any(C(8, 4.8, 1.2), R(7, 7, 2, 5.5))),
  warn: cut((a, b) => b >= 2 && b <= 14 && Math.abs(a - 8) <= (b - 2) * 0.6, any(R(7.2, 6, 1.6, 4), C(8, 12, 1))),
  globe: cut(C(8, 8, 7), any(L(1, 8, 15, 8, 1), L(8, 1, 8, 15, 1), L(3, 4, 13, 4, 0.8), L(3, 12, 13, 12, 0.8))),
};
function iconPng(shape) {
  return png(96, 96, (x, y) => {
    let hit = 0;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (shape((x + (i + 0.5) / 3) / 6, (y + (j + 0.5) / 3) / 6)) hit++;
    return [142, 162, 255, Math.round((hit / 9) * 255)];
  });
}
const emojiIds = {};
const emojiNames = {};
function E(name) {
  const key = emojiIds[name] ? name : 'info';
  return emojiIds[key] ? `<:${emojiNames[key] || `pc_${key}`}:${emojiIds[key]}>` : '';
}
/* Turns {car}, :car: or :pc_car: written in any text into the custom emoji */
const emojify = (s) => String(s).replace(/(?<!<|<a)(?:\{(\w+)\}|:(\w+):)/g, (all, a, b) => {
  const name = (a || b).replace(/^pc_/, '');
  return Object.hasOwn(ICONS, name) && emojiIds[name] ? E(name) : all;
});
/* Every emoji used is one the bot owns, so it shows in text without any permissions. */
async function loadEmojis(client) {
  const existing = await client.application.emojis.fetch();
  const byName = (n) => existing.find((e) => e.name === n);
  for (const [name, shape] of Object.entries(ICONS)) {
    try {
      const id = env(`EMOJI_${name.toUpperCase()}`).match(/\d{17,20}/)?.[0];
      let emoji = id && existing.get(id);
      if (id && !emoji) {
        // A server emoji: copy its still picture into the bot's own emojis
        const copy = `pc_${name}_${id.slice(-5)}`;
        emoji = byName(copy) || await client.application.emojis.create({ name: copy, attachment: `https://cdn.discordapp.com/emojis/${id}.png?size=128` })
          .catch((e) => console.warn(`EMOJI_${name.toUpperCase()} could not be copied (${e.message}). Using the default.`));
      }
      emoji ||= byName(`pc_${name}`) || await client.application.emojis.create({ name: `pc_${name}`, attachment: iconPng(shape) });
      emojiIds[name] = emoji.id;
      emojiNames[name] = emoji.name;
    } catch (e) { console.warn(`Emoji ${name}: ${e.message}`); }
  }
  console.log(`Emojis ready: ${Object.keys(emojiIds).length}/${Object.keys(ICONS).length}`);
}

/* ---------- banners and footer ---------- */
const FONT = {
  A: '01110100011000111111100011000110001', B: '11110100011000111110100011000111110', C: '01111100001000010000100001000001111',
  D: '11110100011000110001100011000111110', E: '11111100001000011110100001000011111', F: '11111100001000011110100001000010000',
  G: '01111100001000010111100011000101111', H: '10001100011000111111100011000110001', I: '11111001000010000100001000010011111',
  J: '00111000100001000010000101001001100', K: '10001100101010011000101001001010001', L: '10000100001000010000100001000011111',
  M: '10001110111010110101100011000110001', N: '10001110011010110011100011000110001', O: '01110100011000110001100011000101110',
  P: '11110100011000111110100001000010000', Q: '01110100011000110001101011001001101', R: '11110100011000111110101001001010001',
  S: '01111100001000001110000010000111110', T: '11111001000010000100001000010000100', U: '10001100011000110001100011000101110',
  V: '10001100011000110001100010101000100', W: '10001100011000110101101011010101010', X: '10001100010101000100010101000110001',
  Y: '10001100010101000100001000010000100', Z: '11111000010001000100010001000011111', ' ': '0'.repeat(35),
};
function art(w, h, title) {
  const text = title.toUpperCase().replace(/[^A-Z ]/g, '').slice(0, 20);
  const s = Math.min(12, Math.floor((w - 100) / (text.length * 6 || 1)));
  const left = Math.floor((w - (text.length * 6 - 1) * s) / 2), top = Math.floor((h - 7 * s) / 2);
  return png(w, h, (x, y) => {
    const col = Math.floor((x - left) / s), row = Math.floor((y - top) / s);
    const ch = Math.floor(col / 6), cx = col - ch * 6;
    if (col >= 0 && row >= 0 && row < 7 && ch < text.length && cx < 5 && FONT[text[ch]]?.[row * 5 + cx] === '1') return [255, 255, 255, 255];
    const t = x / w;
    const stripe = ((x + y * 2) % 220) < 40 ? 16 : 0;
    if (y > h - 6) return [Math.round(90 + 150 * t), Math.round(190 - 90 * t), 255, 255];
    return [18 + Math.round(40 * t) + stripe, 28 + stripe, 74 + Math.round(30 * t) + stripe, 255];
  });
}
const artCache = {};
const cached = (k, fn) => (artCache[k] ||= fn());

/* ---------- portfolio cover: the member's avatar inside the phone ---------- */
async function portfolioCover(user) {
  const link = env('PORTFOLIO_COVER');
  let template = path.join(__dirname, 'portfolio-cover.png');
  if (link) {
    const got = await fetch(link, { signal: AbortSignal.timeout(8000) });
    if (!got.ok || !/^image\//.test(got.headers.get('content-type') || '')) throw new Error('PORTFOLIO_COVER is not a direct image link.');
    template = Buffer.from(await got.arrayBuffer());
  } else if (!fs.existsSync(template)) throw new Error('Set PORTFOLIO_COVER to the cover image link, or add portfolio-cover.png.');
  const sharp = require('sharp');
  const res = await fetch(user.displayAvatarURL({ extension: 'png', size: 512, forceStatic: true }), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('I could not download your avatar.');
  const avatar = Buffer.from(await res.arrayBuffer());
  const backdrop = await sharp(avatar).resize(680, 680).blur(30).modulate({ brightness: 0.6 }).png().toBuffer();
  const tilted = await sharp(avatar).resize(410, 410).ensureAlpha().rotate(9, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
  return sharp({ create: { width: 1280, height: 680, channels: 4, background: '#111114' } }).composite([
    { input: backdrop, left: 600, top: 0 },
    { input: tilted.data, left: Math.round(965 - tilted.info.width / 2), top: Math.round(402 - tilted.info.height / 2) },
    { input: template, left: 0, top: 0 },
  ]).png().toBuffer();
}

/* ========================= UI HELPERS ========================= */
const text = (s) => new TextDisplayBuilder().setContent(emojify(s).slice(0, 3900));
const sep = () => new SeparatorBuilder().setDivider(true);
const gallery = (url) => new MediaGalleryBuilder().addItems({ media: { url } });
const row = (...c) => new ActionRowBuilder().addComponents(...c);
function btn(label, id, { style = ButtonStyle.Secondary, icon, url, disabled } = {}) {
  const b = new ButtonBuilder().setStyle(url ? ButtonStyle.Link : style).setDisabled(!!disabled);
  if (label) b.setLabel(label.slice(0, 80));
  if (url) b.setURL(/^(https?|discord):\/\//.test(url) ? url : `https://${url.replace(/\s/g, '')}`); else b.setCustomId(id);
  if (icon && emojiIds[icon]) b.setEmoji({ id: emojiIds[icon] });
  return b;
}
function menu(id, placeholder, options) {
  return row(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).addOptions(
    options.slice(0, 25).map((o) => ({
      label: o.label.slice(0, 100), value: o.value, description: o.desc?.slice(0, 100),
      ...(emojiIds[o.icon] ? { emoji: { id: emojiIds[o.icon] } } : {}),
    })),
  ));
}
/* A Components V2 message: banner, body, footer image. No accent colour. */
function panel(key, title, parts) {
  const files = [];
  const image = (envKey, name, make) => {
    const url = env(envKey);
    if (/^https?:\/\/\S+$/.test(url)) return url;
    if (url) console.warn(`${envKey} is not a link, using the built-in image.`);
    const local = path.join(__dirname, name); // your own image next to index.js wins
    files.push(new AttachmentBuilder(fs.existsSync(local) ? local : cached(name, make), { name }));
    return `attachment://${name}`;
  };
  const c = new ContainerBuilder();
  c.addMediaGalleryComponents(gallery(image(`BANNER_${key.toUpperCase()}`, `banner-${key}.png`, () => art(1200, 280, title))));
  c.addSeparatorComponents(sep());
  const icon = { services: 'cart', dashboard: 'globe', verify: 'shield', courses: 'book', market: 'star', packages: 'box', designer: 'palette',
    ticket: 'chat', userinfo: 'users', giveaway: 'gift', suggestion: 'bulb', portfolio: 'image', ad: 'horn', affiliates: 'link' }[key];
  c.addTextDisplayComponents(text(`## ${E(icon)} ${title}`));
  for (const p of parts.filter(Boolean)) {
    if (p instanceof TextDisplayBuilder) c.addTextDisplayComponents(p);
    else if (p instanceof SectionBuilder) c.addSectionComponents(p);
    else if (p instanceof SeparatorBuilder) c.addSeparatorComponents(p);
    else if (p instanceof MediaGalleryBuilder) c.addMediaGalleryComponents(p);
    else c.addActionRowComponents(p);
  }
  c.addSeparatorComponents(sep());
  c.addMediaGalleryComponents(gallery(image('FOOTER_URL', 'footer.png', () => art(1200, 90, BRAND))));
  return { components: [c], files, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
function card(body, ...rows) {
  const c = new ContainerBuilder().addTextDisplayComponents(text(body));
  if (rows.length) c.addActionRowComponents(...rows);
  return { components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
}
const secret = (payload) => ({ ...payload, flags: payload.flags | MessageFlags.Ephemeral });
async function say(i, body, icon = 'info', ...rows) {
  const p = card(`${E(icon)} ${body}`, ...rows);
  if (i.deferred && i.ephemeral !== null) return i.editReply(p); // our own deferred reply
  if (i.deferred || i.replied) return i.followUp(secret(p));
  return i.reply(secret(p));
}
const channel = async (guild, id) => (id ? guild.channels.fetch(id).catch(() => null) : null);
async function log(guild, body, files = []) {
  const ch = await channel(guild, env('LOG_CHANNEL_ID'));
  if (!ch) return;
  const p = card(body);
  for (const f of files) p.components.push({ type: 13, file: { url: `attachment://${f.name}` } });
  await ch.send({ ...p, files }).catch((e) => console.warn('Log failed:', e.message));
}
const isStaff = (m) => !!m && (m.permissions.has(P.ManageGuild) || list('STAFF_ROLE_IDS').some((r) => m.roles.cache.has(r)));
const cooldowns = new Map();
function cooling(key, seconds) {
  const now = Date.now();
  if ((cooldowns.get(key) || 0) > now) return true;
  cooldowns.set(key, now + seconds * 1000);
  return false;
}
function duration(str) {
  const m = String(str).trim().match(/^(\d{1,4})\s*([smhdw])$/i);
  return m ? Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2].toLowerCase()] : null;
}
const ts = (ms, f = 'F') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const clean = (s) => escapeMarkdown(String(s)).replace(/<(@|#)/g, '<\u200b$1');

/* ========================= PANELS ========================= */
const PANELS = {
  servicepanel: () => panel('services', 'Services', [
    text(env('SERVICES_TEXT', `Turn your idea into something real with ${BRAND}. Liveries, uniforms, logos, bots and more. By ordering you agree to our Terms of Service.`)),
    row(btn('Order Status', 'svc:status', { style: ButtonStyle.Primary, icon: 'clipboard' }),
      btn('Order Agreement', 'svc:agreement', { icon: 'doc' }), btn('Pricing', 'svc:pricing', { icon: 'cart' })),
    menu('svc:order', 'Select an order type', SERVICES.map((s) => ({ label: s.name, value: s.key, desc: `${s.desc} • from ${price(s.price)}`, icon: s.icon }))),
  ]),
  dashboard: () => panel('dashboard', `${BRAND} Hub`, [
    text(env('DASHBOARD_TEXT', `Say hello to **${BRAND}**, where your ideas are shaped into something of your own. Order custom work, join events and win giveaways.`)
      + (env('FOUNDED_DATE') ? `\n\nBuilding since ${ts(Date.parse(env('FOUNDED_DATE')), 'D')}.` : '')),
    row(btn('Get Help', 'dash:support', { style: ButtonStyle.Primary, icon: 'chat' }), btn('Join the Team', 'dash:careers', { icon: 'briefcase' }),
      ...(env('ROBLOX_GROUP_URL') ? [btn('Roblox Group', null, { url: env('ROBLOX_GROUP_URL'), icon: 'users' })] : [])),
    menu('dash:info', 'Explore information', [
      { label: 'Server Rules', value: 'rules', desc: 'Read how to behave in our community.', icon: 'book' },
      { label: 'Course Guide', value: 'courses', desc: 'Learn what our courses include.', icon: 'clipboard' },
      { label: 'Terms of Service', value: 'tos', desc: 'Read our ordering and refund terms.', icon: 'doc' },
    ]),
  ]),
  verifypanel: () => panel('verify', 'Verification', [
    text(env('VERIFY_TEXT', 'Press Link Roblox and enter your username. We never ask for your password or cookie.')),
    row(btn('Link Roblox', 'rbx:start', { style: ButtonStyle.Primary, icon: 'link' }), btn('My Account', 'rbx:me', { icon: 'users' }),
      btn('Unlink', 'rbx:unlink', { icon: 'cross' })),
  ]),
  coursepanel: () => panel('courses', 'Courses', [
    text(env('COURSES_TEXT', `Welcome to **${BRAND} Courses**! Build your skills in asset creation, photo editing, livery design and more.\n\nBy buying a course you agree to our **Course Agreement**.`)),
    text(list('COURSE_PRICES', 'Livery Design:250|Clothing Design:200|Photo Editing:150', '|').map((c) => {
      const [n, v] = c.split(':');
      return `${E('book')} **${n}**: ${price(v)}`;
    }).join('\n')),
    row(env('COURSE_PURCHASE_URL') ? btn('Purchase', null, { url: env('COURSE_PURCHASE_URL'), icon: 'cart' }) : btn('Purchase', 'course:buy', { icon: 'cart' }),
      ...(env('COURSE_SERVER_URL') ? [btn('Course Server', null, { url: env('COURSE_SERVER_URL'), icon: 'book' })] : []),
      btn('Course Agreement', 'course:agreement', { icon: 'doc' })),
  ]),
  marketpanel: () => panel('market', 'Perk Market', [
    text(env('MARKET_TEXT', `Welcome to the **${BRAND}** market. Grab Discord perks and support the team!`)),
    ...PERKS.slice(0, 8).map((p) => new SectionBuilder()
      .addTextDisplayComponents(text(`### ${E('star')} ${p.name}\n${p.desc}\nPrice: **${price(p.cost)}**`))
      .setButtonAccessory(p.url ? btn(`Purchase - ${price(p.cost)}`, null, { url: p.url })
        : btn(`Purchase - ${price(p.cost)}`, `perk:buy:${p.key}`, { icon: 'cart' }))),
    row(btn('Claim Purchase', 'perk:claim', { style: ButtonStyle.Success, icon: 'check' }), btn('View Perks', 'perk:view', { icon: 'star' })),
  ]),
  packagepanel: () => panel('packages', 'Package Dashboard', [
    text('Everything about our packages is below. Need more help? Open a support ticket.'),
    text(`### ${E('doc')} Packer Information\n- We pay **${env('PACKER_CUT', '85%')}** of each package sold.\n- Sales are logged, all you need to do is upload.\n- Packers get the same staff incentives as the rest of the team.\n- You are kept updated on your sales.`),
    row(btn('Apply Now', 'app:packer', { style: ButtonStyle.Primary, icon: 'box' })),
  ]),
  designerpanel: () => panel('designer', 'Designer Applications', [
    text(env('DESIGNER_TEXT', `Want to design for **${BRAND}**? Tell us about yourself and show us your work.`)),
    text(`${E('palette')} You keep **${env('DESIGNER_CUT', '70%')}** of each order you complete.`),
    row(btn('Apply Now', 'app:designer', { style: ButtonStyle.Primary, icon: 'palette' })),
  ]),
};

/* ---------- affiliates: AFFILIATE_1=Name|InviteLink|Logo|Description ---------- */
PANELS.affiliatepanel = () => {
  const partners = Array.from({ length: 5 }, (_, i) => env(`AFFILIATE_${i + 1}`)).filter(Boolean).map((line) => {
    const [name, invite, logo, ...desc] = line.split('|').map((x) => x.trim());
    return { name: name || 'Partner', invite, logo, desc: desc.join(' ').slice(0, 500) };
  });
  const files = [];
  const parts = [text(env('AFFILIATES_TEXT', `Welcome to **${BRAND}** affiliations. Meet the communities we partner with below. We recommend checking them out! Want to partner with us? Open a support ticket.`))];
  for (const [n, a] of partners.entries()) {
    const body = text(`## ${a.name}\n${a.desc}`);
    let image = /^https?:\/\/\S+$/.test(a.logo) ? a.logo : null;
    const local = a.logo ? path.join(__dirname, path.basename(a.logo)) : '';
    if (!image && /\.(png|jpe?g|gif|webp)$/i.test(local) && fs.existsSync(local)) {
      const file = `affiliate${n}${path.extname(local).toLowerCase()}`;
      files.push(new AttachmentBuilder(local, { name: file }));
      image = `attachment://${file}`;
    }
    parts.push(sep(), image ? new SectionBuilder().addTextDisplayComponents(body).setThumbnailAccessory(new ThumbnailBuilder().setURL(image)) : body);
    if (/^https:\/\/(discord\.gg|discord\.com\/invite)\/\S+$/.test(a.invite)) parts.push(row(btn(`${a.name} - Join`, null, { url: a.invite, icon: 'link' })));
  }
  const p = panel('affiliates', `${BRAND} Affiliates`, parts);
  p.files.push(...files);
  return p;
};

/* ========================= TICKETS ========================= */
const opening = new Set();
async function openTicket(i, type, extra = '') {
  const s = SERVICES.find((x) => x.key === type) || {
    name: { support: 'Support', course: 'Course Purchase', perk: 'Perk Purchase' }[type] || type,
    category: env(`${type.toUpperCase()}_CATEGORY_ID`), role: env(`${type.toUpperCase()}_ROLE_ID`), price: '',
  };
  if (!i.deferred) await i.deferReply({ flags: MessageFlags.Ephemeral });
  const lock = `${i.user.id}:${type}`;
  const old = Object.entries(db.tickets).find(([id, t]) => t.user === i.user.id && t.type === type && i.guild.channels.cache.has(id));
  if (old) return say(i, `You already have one open: <#${old[0]}>`, 'warn');
  if (opening.has(lock)) return say(i, 'Your ticket is being created.', 'warn');
  opening.add(lock);
  try {
    const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles];
    const roles = [...new Set([s.role, ...list('STAFF_ROLE_IDS')])].filter((r) => i.guild.roles.cache.has(r));
    const category = await channel(i.guild, s.category);
    const ch = await i.guild.channels.create({
      name: `${type}-${String(++db.ticketCount).padStart(4, '0')}`, type: ChannelType.GuildText,
      parent: category?.type === ChannelType.GuildCategory ? category.id : null,
      permissionOverwrites: [
        { id: i.guild.id, deny: [P.ViewChannel] },
        { id: i.user.id, allow },
        { id: i.client.user.id, allow: [...allow, P.ManageChannels, P.ManageMessages] },
        ...roles.map((id) => ({ id, allow })),
      ],
    });
    db.tickets[ch.id] = { user: i.user.id, type, claimed: null };
    save();
    const ping = s.role && i.guild.roles.cache.has(s.role) ? s.role : null;
    const p = panel('ticket', `${s.name} Ticket`, [
      text(`${E('chat')} ${ping ? `<@&${ping}> ` : ''}new ticket from <@${i.user.id}>.\n${s.price ? `${E('cart')} Starting price: **${price(s.price)}**\n` : ''}${extra || 'Describe what you need and add any references.'}`),
      row(btn('Claim', 'tk:claim', { icon: 'check' }), btn('Close', 'tk:close', { style: ButtonStyle.Danger, icon: 'lock' })),
    ]);
    p.allowedMentions = { users: [i.user.id], roles: ping ? [ping] : [] };
    await ch.send(p);
    await say(i, `Your ticket is ready: <#${ch.id}>`, 'check');
  } finally { opening.delete(lock); }
}
async function closeTicket(i) {
  const t = db.tickets[i.channelId];
  await i.update(card(`${E('lock')} Closing and saving the transcript...`));
  const all = [];
  let before;
  for (let n = 0; n < 10; n++) {
    const batch = await i.channel.messages.fetch({ limit: 100, before });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  const body = all.reverse().map((m) => `[${m.createdAt.toISOString()}] ${m.author.tag}: ${m.content} ${[...m.attachments.values()].map((a) => a.url).join(' ')}`).join('\n');
  const file = new AttachmentBuilder(Buffer.from(body || 'No messages'), { name: `transcript-${i.channel.name}.txt` });
  await log(i.guild, `${E('lock')} **${i.channel.name}** closed by <@${i.user.id}> (opened by <@${t.user}>).`, [file]);
  delete db.tickets[i.channelId];
  save();
  await i.channel.delete('Ticket closed').catch(() => {});
}

/* ========================= ROBLOX ========================= */
async function rbx(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(8000), headers: { 'content-type': 'application/json' } });
  if (!res.ok) throw new Error(`Roblox returned ${res.status}`);
  return res.json();
}
async function userCard(guild, user) {
  const member = await guild.members.fetch(user.id).catch(() => null);
  const link = db.links[user.id];
  let roblox = `${E('cross')} No Roblox account linked.`;
  if (link) {
    const live = await rbx(`https://users.roblox.com/v1/users/${link.id}`).catch(() => null);
    roblox = `${E('link')} **Roblox ID:** ${link.id}\n${E('users')} **Username:** ${clean(live?.name || link.name)}\n${E('star')} **Display name:** ${clean(live?.displayName || link.name)}\n`
      + `${E('calendar')} **Roblox account created:** ${live?.created ? ts(Date.parse(live.created), 'D') : 'unavailable'}\n${E('check')} **Linked:** ${ts(link.at, 'R')}`;
  }
  const p = panel('userinfo', 'User Info', [
    text(`${E('users')} **Discord:** <@${user.id}> (${clean(user.username)})\n${E('info')} **Discord ID:** ${user.id}\n${E('calendar')} **Account created:** ${ts(user.createdTimestamp, 'D')}\n`
      + `${E('calendar')} **Joined server:** ${member?.joinedTimestamp ? ts(member.joinedTimestamp, 'D') : 'not in server'}\n${E('warn')} **Warnings:** ${(db.warns[user.id] || []).length}`),
    sep(), text(roblox),
    ...(link ? [row(btn('Roblox Profile', null, { url: `https://www.roblox.com/users/${link.id}/profile`, icon: 'link' }))] : []),
  ]);
  return p;
}

/* ========================= MODALS ========================= */
function field(id, label, { long, max = 200, required = true } = {}) {
  return new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(max).setRequired(required));
}
const modals = {
  roblox: () => new ModalBuilder().setCustomId('m:roblox').setTitle('Link Roblox').addLabelComponents(field('name', 'Your Roblox username', { max: 20 })),
  designer: () => new ModalBuilder().setCustomId('m:designer').setTitle('Designer Application').addLabelComponents(
    field('about', 'About you and your experience', { long: true, max: 900 }),
    field('skills', 'What do you design?'),
    field('work', 'Links to your work', { long: true, max: 900 }),
    new LabelBuilder().setLabel('Upload examples of your work').setFileUploadComponent(
      new FileUploadBuilder().setCustomId('files').setMinValues(0).setMaxValues(5).setRequired(false))),
};
async function sendApplication(guild, kind, userId, body, files = []) {
  const ch = await channel(guild, env(`${kind.toUpperCase()}_REVIEW_CHANNEL_ID`));
  if (!ch) throw new Error(`${kind} review channel is not set`);
  const c = card(`## ${E('briefcase')} ${kind === 'packer' ? 'Packer' : 'Designer'} Application\nFrom <@${userId}> (${userId})\n\n${body}`,
    row(btn('Accept', `rev:yes:${kind}:${userId}`, { style: ButtonStyle.Success, icon: 'check' }),
      btn('Deny', `rev:no:${kind}:${userId}`, { style: ButtonStyle.Danger, icon: 'cross' })));
  for (const f of files) c.components.push({ type: 13, file: { url: `attachment://${f.name}` } });
  await ch.send({ ...c, files });
}
const interviews = new Set();
async function packerInterview(i) {
  if (interviews.has(i.user.id)) return say(i, 'Check your DMs, your application is already open.', 'warn');
  if (cooling(`app:packer:${i.user.id}`, num('APPLICATION_COOLDOWN', 600))) return say(i, 'Please wait before applying again.', 'warn');
  const questions = list('PACKER_QUESTIONS', 'What is your Roblox username?|How old are you?|What packing experience do you have?|Share links to packages or work you have made.|Why do you want to join?', '|');
  const dm = await i.user.createDM();
  try { await dm.send(card(`${E('box')} **Packer application**\nAnswer ${questions.length} questions. Type \`cancel\` to stop.`)); }
  catch { cooldowns.delete(`app:packer:${i.user.id}`); return say(i, 'Turn on DMs from this server, then try again.', 'warn'); }
  interviews.add(i.user.id);
  await say(i, 'I sent you a DM.', 'check');
  try {
    const answers = [];
    for (const [n, q] of questions.entries()) {
      await dm.send(card(`${E('chat')} **${n + 1}/${questions.length}** ${q}`));
      const got = await dm.awaitMessages({ filter: (m) => m.author.id === i.user.id, max: 1, time: 600000, errors: ['time'] });
      const m = got.first();
      if (m.content.toLowerCase() === 'cancel') return void await dm.send(card(`${E('cross')} Cancelled.`));
      answers.push(`**${q}**\n${clean([m.content, ...m.attachments.map((a) => a.url)].join(' ')).slice(0, 500)}`);
    }
    await sendApplication(i.guild, 'packer', i.user.id, answers.join('\n\n').slice(0, 3600));
    await dm.send(card(`${E('check')} Application sent. We will reply soon.`));
  } catch (e) {
    console.warn('Interview:', e.message || 'timed out');
    await dm.send(card(`${E('warn')} Application stopped (timed out or could not be sent).`)).catch(() => {});
  } finally { interviews.delete(i.user.id); }
}

/* ========================= GIVEAWAYS / SUGGESTIONS ========================= */
function giveawayView(g) {
  return panel('giveaway', 'Giveaway', [
    text(`${E('gift')} **Prize:** ${clean(g.prize)}\n${E('trophy')} **Winners:** ${g.winners}\n${E('users')} **Host:** <@${g.host}>\n${E('calendar')} **${g.ended ? 'Ended' : 'Ends'}:** ${ts(g.end)} (${ts(g.end, 'R')})`
      + (g.ended ? `\n${E('star')} **Won by:** ${g.picked.map((u) => `<@${u}>`).join(', ') || 'nobody'}` : '')),
    sep(),
    row(btn(g.ended ? 'Giveaway Ended' : 'Enter Giveaway', 'gw:enter', { style: ButtonStyle.Primary, disabled: g.ended }),
      btn(String(g.entries.length), 'gw:count', { icon: 'users', disabled: true })),
  ]);
}
const draw = (pool, n) => {
  const a = [...pool], out = [];
  while (a.length && out.length < n) out.push(a.splice(crypto.randomInt(a.length), 1)[0]);
  return out;
};
async function finishGiveaway(client, id) {
  const g = db.giveaways[id];
  if (!g || g.ended) return;
  g.ended = true; g.end = Math.min(g.end, Date.now()); g.picked = draw(g.entries, g.winners);
  save();
  const ch = await client.channels.fetch(g.channel).catch(() => null);
  const msg = await ch?.messages.fetch(id).catch(() => null);
  if (!msg) return;
  await msg.edit({ ...giveawayView(g), attachments: [] });
  const won = card(`${E('trophy')} ${g.picked.length ? `${g.picked.map((u) => `<@${u}>`).join(', ')} won **${clean(g.prize)}**!` : 'No entries, so no winner.'}`);
  won.allowedMentions = { users: g.picked };
  await ch.send(won);
}
function suggestionView(s) {
  return panel('suggestion', 'Suggestion', [
    text(`${E('bulb')} From <@${s.user}>\n\n${clean(s.text)}\n\n${E('info')} **Status:** ${s.status}${s.note ? `\n${E('chat')} ${clean(s.note)}` : ''}`),
    sep(),
    row(btn(String(s.up.length), 'sg:up', { icon: 'up', style: ButtonStyle.Success, disabled: s.status !== 'Open' }),
      btn(String(s.down.length), 'sg:down', { icon: 'down', style: ButtonStyle.Danger, disabled: s.status !== 'Open' })),
  ]);
}

/* ========================= MODERATION ========================= */
const commands = new Map();
function cmd(name, description, perm, options, run) {
  const b = new SlashCommandBuilder().setName(name).setDescription(description);
  if (perm) b.setDefaultMemberPermissions(perm);
  for (const o of options) {
    const [kind, oname, odesc, req, choices] = o;
    b[`add${kind}Option`]((x) => {
      x.setName(oname).setDescription(odesc).setRequired(!!req);
      if (choices) x.addChoices(...choices.map((c) => ({ name: c, value: c })));
      return x;
    });
  }
  commands.set(name, { data: b, perm, run });
}
function addCase(i, action, target, reason) {
  const id = db.cases.length + 1;
  db.cases.push({ id, action, target, mod: i.user.id, reason, at: Date.now() });
  save();
  log(i.guild, `${E('shield')} **Case #${id}: ${action}**\nTarget: <@${target}> (${target})\nModerator: <@${i.user.id}>\nReason: ${clean(reason)}`);
  return id;
}
/* Refuse to act on the owner, yourself, the bot, or anyone at or above either of you. */
async function guard(i, user) {
  if ([i.user.id, i.client.user.id, i.guild.ownerId].includes(user.id)) throw new Error('You cannot use this on that user.');
  const m = await i.guild.members.fetch(user.id).catch(() => null);
  if (m) {
    if (i.user.id !== i.guild.ownerId && m.roles.highest.comparePositionTo(i.member.roles.highest) >= 0) throw new Error('That member ranks at or above you.');
    if (m.roles.highest.comparePositionTo(i.guild.members.me.roles.highest) >= 0) throw new Error('That member ranks at or above me.');
  }
  return m;
}
function safeRole(i, role) {
  if (role.managed || role.id === i.guild.id) throw new Error('That role cannot be assigned.');
  if (role.comparePositionTo(i.guild.members.me.roles.highest) >= 0) throw new Error('That role is above my role.');
  if (i.user.id !== i.guild.ownerId && role.comparePositionTo(i.member.roles.highest) >= 0) throw new Error('That role is not below yours.');
  return role;
}
const U = ['User', 'user', 'Target user', true];
const RS = ['String', 'reason', 'Reason'];
const why = (i) => (i.options.getString('reason') || 'No reason given').slice(0, 400);
const member = async (i) => {
  const m = await guard(i, i.options.getUser('user'));
  if (!m) throw new Error('That user is not in the server.');
  return m;
};
/* actions on one member */
function memberCmd(name, desc, perm, options, label, act) {
  cmd(name, desc, perm, [U, ...options, RS], async (i) => {
    const m = await member(i);
    await act(m, i, why(i));
    const id = addCase(i, label, m.id, why(i));
    await say(i, `${label}: <@${m.id}> (case #${id})`, 'check');
  });
}
memberCmd('kick', 'Kick a member', P.KickMembers, [], 'Kick', (m, i, r) => m.kick(r));
cmd('timeout', 'Timeout a member', P.ModerateMembers, [U, ['String', 'time', 'e.g. 10m, 2h, 7d', true], RS], async (i) => {
  const ms = duration(i.options.getString('time'));
  if (!ms || ms > 28 * 864e5) throw new Error('Use a time like 10m, 2h or 7d (28d max).');
  const m = await member(i);
  await m.timeout(ms, why(i));
  await say(i, `Timed out <@${m.id}> (case #${addCase(i, 'Timeout', m.id, why(i))})`, 'check');
});
memberCmd('untimeout', 'Remove a timeout', P.ModerateMembers, [], 'Untimeout', (m, i, r) => m.timeout(null, r));
memberCmd('resetnick', 'Reset a nickname', P.ManageNicknames, [], 'Nickname reset', (m, i, r) => m.setNickname(null, r));
memberCmd('nick', 'Change a nickname', P.ManageNicknames, [['String', 'name', 'New nickname', true]], 'Nickname change',
  (m, i, r) => m.setNickname(i.options.getString('name').slice(0, 32), r));
const voice = (m) => { if (!m.voice.channel) throw new Error('That member is not in voice.'); return m.voice; };
memberCmd('vcmute', 'Server mute in voice', P.MuteMembers, [], 'Voice mute', (m, i, r) => voice(m).setMute(true, r));
memberCmd('vcunmute', 'Remove voice mute', P.MuteMembers, [], 'Voice unmute', (m, i, r) => voice(m).setMute(false, r));
memberCmd('deafen', 'Server deafen', P.DeafenMembers, [], 'Deafen', (m, i, r) => voice(m).setDeaf(true, r));
memberCmd('undeafen', 'Remove deafen', P.DeafenMembers, [], 'Undeafen', (m, i, r) => voice(m).setDeaf(false, r));
memberCmd('vckick', 'Disconnect from voice', P.MoveMembers, [], 'Voice kick', (m, i, r) => voice(m).disconnect(r));
memberCmd('vcmove', 'Move to a voice channel', P.MoveMembers, [['Channel', 'channel', 'Voice channel', true]], 'Voice move', (m, i, r) => {
  const c = i.options.getChannel('channel');
  if (!c.isVoiceBased() || !c.permissionsFor(i.member).has(P.Connect)) throw new Error('Pick a voice channel you can join.');
  return voice(m).setChannel(c, r);
});
cmd('vcmoveall', 'Move everyone between voice channels', P.MoveMembers, [['Channel', 'from', 'From', true], ['Channel', 'to', 'To', true]], async (i) => {
  const from = i.options.getChannel('from'), to = i.options.getChannel('to');
  if (!from.isVoiceBased() || !to.isVoiceBased() || !to.permissionsFor(i.member).has(P.Connect)) throw new Error('Pick two voice channels.');
  let n = 0;
  for (const m of from.members.values()) await m.voice.setChannel(to).then(() => n++).catch(() => {});
  await say(i, `Moved ${n} members.`, 'check');
});
for (const [name, adding] of [['roleadd', true], ['roleremove', false]]) {
  cmd(name, `${adding ? 'Add a role to' : 'Remove a role from'} a member`, P.ManageRoles, [U, ['Role', 'role', 'Role', true]], async (i) => {
    const role = safeRole(i, i.options.getRole('role'));
    const m = await member(i);
    await m.roles[adding ? 'add' : 'remove'](role);
    addCase(i, adding ? 'Role added' : 'Role removed', m.id, role.name);
    await say(i, `Done: ${adding ? 'added' : 'removed'} <@&${role.id}>.`, 'check');
  });
}
cmd('massrole', 'Give a role to every human member', P.Administrator, [['Role', 'role', 'Role', true]], async (i) => {
  const role = safeRole(i, i.options.getRole('role'));
  if (cooling('massrole', 600)) throw new Error('Mass role was used recently.');
  let n = 0;
  const members = await i.guild.members.fetch();
  await say(i, `Working on ${members.size} members...`, 'gear');
  for (const m of members.values()) if (!m.user.bot && !m.roles.cache.has(role.id)) await m.roles.add(role).then(() => n++).catch(() => {});
  await log(i.guild, `${E('shield')} <@${i.user.id}> gave <@&${role.id}> to ${n} members.`);
});
cmd('ban', 'Ban a user', P.BanMembers, [U, RS, ['Integer', 'days', 'Days of messages to delete (0-7)']], async (i) => {
  const user = i.options.getUser('user');
  await guard(i, user);
  const days = Math.max(0, Math.min(7, i.options.getInteger('days') ?? 0));
  await i.guild.members.ban(user.id, { reason: why(i), deleteMessageSeconds: days * 86400 });
  await say(i, `Banned <@${user.id}> (case #${addCase(i, 'Ban', user.id, why(i))})`, 'check');
});
cmd('tempban', 'Ban for a set time', P.BanMembers, [U, ['String', 'time', 'e.g. 1d, 2w', true], RS], async (i) => {
  const ms = duration(i.options.getString('time'));
  if (!ms) throw new Error('Use a time like 12h, 3d or 2w.');
  const user = i.options.getUser('user');
  await guard(i, user);
  await i.guild.members.ban(user.id, { reason: why(i) });
  db.tempbans.push({ user: user.id, until: Date.now() + ms });
  await say(i, `Temp-banned <@${user.id}> (case #${addCase(i, 'Tempban', user.id, why(i))})`, 'check');
});
cmd('softban', 'Ban and unban to clear messages', P.BanMembers, [U, RS], async (i) => {
  const user = i.options.getUser('user');
  await guard(i, user);
  await i.guild.members.ban(user.id, { reason: why(i), deleteMessageSeconds: 86400 });
  await i.guild.members.unban(user.id);
  await say(i, `Soft-banned <@${user.id}> (case #${addCase(i, 'Softban', user.id, why(i))})`, 'check');
});
cmd('massban', 'Ban up to 25 user IDs', P.Administrator, [['String', 'ids', 'User IDs separated by spaces', true], RS], async (i) => {
  const ids = [...new Set(i.options.getString('ids').match(/\d{17,20}/g) || [])].slice(0, 25);
  let n = 0;
  for (const id of ids) {
    try { await guard(i, { id }); await i.guild.members.ban(id, { reason: why(i) }); addCase(i, 'Massban', id, why(i)); n++; } catch { /* skipped */ }
  }
  await say(i, `Banned ${n} of ${ids.length}.`, 'check');
});
cmd('unban', 'Unban a user', P.BanMembers, [['String', 'id', 'User ID', true], RS], async (i) => {
  const id = i.options.getString('id').trim();
  if (!/^\d{17,20}$/.test(id)) throw new Error('That is not a user ID.');
  await i.guild.members.unban(id, why(i));
  await say(i, `Unbanned <@${id}> (case #${addCase(i, 'Unban', id, why(i))})`, 'check');
});
cmd('banlist', 'Show banned users', P.BanMembers, [], async (i) => {
  const bans = await i.guild.bans.fetch({ limit: 30 });
  await say(i, bans.map((b) => `${clean(b.user.tag)} (${b.user.id})`).join('\n') || 'No bans.', 'shield');
});
cmd('warn', 'Warn a member', P.ModerateMembers, [U, ['String', 'reason', 'Reason', true]], async (i) => {
  const m = await member(i);
  const id = addCase(i, 'Warn', m.id, why(i));
  (db.warns[m.id] ||= []).push(id);
  save();
  await m.send(card(`${E('warn')} You were warned in **${clean(i.guild.name)}**: ${clean(why(i))}`)).catch(() => {});
  const max = num('WARN_TIMEOUT_AT', 3);
  if (max > 0 && db.warns[m.id].length >= max) await m.timeout(36e5, 'Warning limit reached').catch(() => {});
  await say(i, `Warned <@${m.id}>. They now have ${db.warns[m.id].length}.`, 'check');
});
const caseLine = (c) => `**#${c.id}** ${c.action} ${ts(c.at, 'd')} by <@${c.mod}>: ${clean(c.reason).slice(0, 150)}`;
cmd('warnings', 'List warnings', P.ModerateMembers, [U], async (i) => {
  const ids = db.warns[i.options.getUser('user').id] || [];
  await say(i, ids.map((n) => caseLine(db.cases[n - 1])).slice(-15).join('\n') || 'No warnings.', 'warn');
});
cmd('delwarn', 'Remove one warning', P.ModerateMembers, [U, ['Integer', 'case', 'Case number', true]], async (i) => {
  const id = i.options.getUser('user').id;
  const before = (db.warns[id] || []).length;
  db.warns[id] = (db.warns[id] || []).filter((n) => n !== i.options.getInteger('case'));
  save();
  await say(i, before === db.warns[id].length ? 'No such warning.' : 'Warning removed.', 'check');
});
cmd('clearwarns', 'Remove all warnings', P.ManageGuild, [U], async (i) => {
  const u = i.options.getUser('user');
  delete db.warns[u.id];
  addCase(i, 'Warnings cleared', u.id, 'Cleared');
  await say(i, 'Warnings cleared.', 'check');
});
cmd('note', 'Add a private note about a user', P.ModerateMembers, [U, ['String', 'reason', 'Note', true]], async (i) => {
  await say(i, `Note saved as case #${addCase(i, 'Note', i.options.getUser('user').id, why(i))}.`, 'check');
});
cmd('modlogs', 'Moderation history of a user', P.ModerateMembers, [U], async (i) => {
  const id = i.options.getUser('user').id;
  await say(i, db.cases.filter((c) => c.target === id).slice(-15).map(caseLine).join('\n') || 'No history.', 'shield');
});
cmd('case', 'View a case', P.ModerateMembers, [['Integer', 'number', 'Case number', true]], async (i) => {
  const c = db.cases[i.options.getInteger('number') - 1];
  await say(i, c ? `${caseLine(c)}\nTarget: <@${c.target}>` : 'No such case.', 'shield');
});
cmd('reason', 'Edit a case reason', P.ModerateMembers, [['Integer', 'number', 'Case number', true], ['String', 'reason', 'New reason', true]], async (i) => {
  const c = db.cases[i.options.getInteger('number') - 1];
  if (!c) throw new Error('No such case.');
  c.reason = why(i); save();
  await say(i, 'Reason updated.', 'check');
});
cmd('purge', 'Delete recent messages', P.ManageMessages, [['Integer', 'amount', '1-100', true], ['User', 'user', 'Only this user'],
  ['String', 'filter', 'Type filter', false, ['bots', 'humans', 'links', 'images', 'invites']]], async (i) => {
  const amount = Math.max(1, Math.min(100, i.options.getInteger('amount')));
  const user = i.options.getUser('user'), filter = i.options.getString('filter');
  const tests = { bots: (m) => m.author.bot, humans: (m) => !m.author.bot, links: (m) => /https?:\/\//i.test(m.content),
    images: (m) => m.attachments.size > 0, invites: (m) => /discord(\.gg|\.com\/invite)\//i.test(m.content) };
  const found = [...(await i.channel.messages.fetch({ limit: user || filter ? 100 : amount })).values()]
    .filter((m) => !m.pinned && (!user || m.author.id === user.id) && (!filter || tests[filter](m))).slice(0, amount);
  const gone = await i.channel.bulkDelete(found, true);
  await log(i.guild, `${E('shield')} <@${i.user.id}> purged ${gone.size} messages in <#${i.channelId}>.`);
  await say(i, `Deleted ${gone.size} messages (older than 14 days cannot be bulk deleted).`, 'check');
});
function channelCmd(name, desc, perm, options, act) {
  cmd(name, desc, perm, options, async (i) => {
    await act(i.channel, i);
    await log(i.guild, `${E('shield')} <@${i.user.id}> used /${name} in <#${i.channelId}>.`);
    await say(i, `/${name} done.`, 'check');
  });
}
const everyone = (c, i, perms) => c.permissionOverwrites.edit(i.guild.id, perms);
channelCmd('slowmode', 'Set slowmode', P.ManageChannels, [['Integer', 'seconds', '0-21600', true]],
  (c, i) => c.setRateLimitPerUser(Math.max(0, Math.min(21600, i.options.getInteger('seconds')))));
channelCmd('lock', 'Lock this channel', P.ManageChannels, [], (c, i) => everyone(c, i, { SendMessages: false }));
channelCmd('unlock', 'Unlock this channel', P.ManageChannels, [], (c, i) => everyone(c, i, { SendMessages: null }));
channelCmd('hide', 'Hide this channel', P.ManageChannels, [], (c, i) => everyone(c, i, { ViewChannel: false }));
channelCmd('unhide', 'Show this channel', P.ManageChannels, [], (c, i) => everyone(c, i, { ViewChannel: null }));
channelCmd('rename', 'Rename this channel', P.ManageChannels, [['String', 'name', 'New name', true]], (c, i) => c.setName(i.options.getString('name').slice(0, 100)));
channelCmd('topic', 'Set the channel topic', P.ManageChannels, [['String', 'text', 'Topic', true]], (c, i) => c.setTopic(i.options.getString('text').slice(0, 1000)));
channelCmd('pin', 'Pin a message', P.ManageMessages, [['String', 'id', 'Message ID', true]], async (c, i) => (await c.messages.fetch(i.options.getString('id'))).pin());
channelCmd('unpin', 'Unpin a message', P.ManageMessages, [['String', 'id', 'Message ID', true]], async (c, i) => (await c.messages.fetch(i.options.getString('id'))).unpin());
for (const [name, state] of [['threadlock', true], ['threadunlock', false]]) {
  channelCmd(name, `${state ? 'Lock' : 'Unlock'} this thread`, P.ManageThreads, [], async (c) => {
    if (!c.isThread()) throw new Error('Use this inside a thread.');
    await c.setLocked(state);
  });
}
cmd('nuke', 'Clone this channel and delete the old one', P.Administrator, [['String', 'confirm', 'Type NUKE', true]], async (i) => {
  if (i.options.getString('confirm') !== 'NUKE' || i.channel.type !== ChannelType.GuildText) throw new Error('Type NUKE in a text channel.');
  const fresh = await i.channel.clone();
  await fresh.setPosition(i.channel.position);
  await log(i.guild, `${E('shield')} <@${i.user.id}> nuked #${clean(i.channel.name)}.`);
  await i.channel.delete();
  await fresh.send(card(`${E('check')} Channel was reset.`));
});
cmd('lockdown', 'Lock every open text channel', P.Administrator, [], async (i) => {
  const channels = i.guild.channels.cache.filter((c) => c.type === ChannelType.GuildText && !db.tickets[c.id]
    && c.permissionsFor(i.guild.roles.everyone).has([P.ViewChannel, P.SendMessages]));
  for (const c of channels.values()) {
    const ow = c.permissionOverwrites.cache.get(i.guild.id);
    db.lockdown[c.id] = ow?.allow.has(P.SendMessages) ? true : null;
    await everyone(c, i, { SendMessages: false }).catch(() => {});
  }
  save();
  await say(i, `Locked ${channels.size} channels.`, 'lock');
});
cmd('unlockdown', 'Undo the lockdown', P.Administrator, [], async (i) => {
  const ids = Object.keys(db.lockdown);
  for (const id of ids) {
    const c = await channel(i.guild, id);
    if (c) await everyone(c, i, { SendMessages: db.lockdown[id] }).catch(() => {});
  }
  db.lockdown = {}; save();
  await say(i, `Unlocked ${ids.length} channels.`, 'check');
});

/* ========================= STAFF INFRACTIONS AND PROMOTIONS ========================= */
const ids = (k) => list(k).filter((x) => /^\d{17,20}$/.test(x));
function recordView(r) {
  const infraction = r.kind === 'infraction';
  const lines = [`**Member:** <@${r.user}> (${clean(r.tag)})`,
    infraction ? `**Type:** ${r.type}` : `**New Rank:** <@&${r.role}>${r.oldRole ? `\n**Previous Rank:** <@&${r.oldRole}>` : ''}`,
    `**Action Taken:** ${r.action}`, `**Reason:** ${clean(r.reason)}`,
    infraction ? `**Appealable:** ${r.appealable ? 'Yes' : 'No'}` : null,
    `**Notes:** ${clean(r.notes || 'None')}`, `**Issued By:** <@${r.by}>`, `**ID:** \`${r.id}\``,
    r.revokedBy ? `\n${E('cross')} **Revoked by** <@${r.revokedBy}>` : null].filter(Boolean);
  const c = new ContainerBuilder()
    .addTextDisplayComponents(text(`## ${E(infraction ? 'warn' : 'up')} ${infraction ? 'Staff Infraction' : 'Staff Promotion'}`))
    .addSeparatorComponents(sep())
    .addTextDisplayComponents(text(lines.join('\n')));
  const revoke = btn(r.revokedBy ? 'Revoked' : `Revoke ${infraction ? 'Infraction' : 'Promotion'}`, `rec:${r.id}`, { style: ButtonStyle.Danger, disabled: !!r.revokedBy });
  return { components: [c, row(revoke)], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [r.user] } };
}
function recordId() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id;
  do id = Array.from({ length: 6 }, () => abc[crypto.randomInt(abc.length)]).join(''); while (db.records[id]);
  return id;
}
async function postRecord(i, r) {
  const ch = await channel(i.guild, env(`${r.kind.toUpperCase()}_CHANNEL_ID`)) || i.channel;
  db.records[r.id] = r; save();
  const msg = await ch.send(recordView(r));
  await msg.startThread({ name: `${r.kind === 'infraction' ? 'Infraction' : 'Promotion'}: ${r.id}` }).catch((e) => console.warn('Thread:', e.message));
  await say(i, `Posted in <#${ch.id}> (ID \`${r.id}\`).`, 'check');
}
cmd('infraction', 'Issue a staff infraction', P.ManageRoles, [U,
  ['String', 'type', 'Type', true, ['Warning', 'Strike', 'Suspension', 'Demotion', 'Termination', 'Retirement']],
  ['String', 'reason', 'Reason', true], ['Boolean', 'appealable', 'Can it be appealed?'], ['String', 'notes', 'Notes'],
  ['Role', 'remove', 'Extra role to remove (for demotions)']], async (i) => {
  const m = await member(i);
  const type = i.options.getString('type');
  const extra = i.options.getRole('remove');
  if (extra) safeRole(i, extra);
  const leaving = ['Termination', 'Retirement', 'Suspension'].includes(type);
  const removable = (id) => m.roles.cache.has(id) && m.roles.cache.get(id).editable;
  const removed = [...new Set([...(leaving ? ids('INFRACTION_REMOVE_ROLE_IDS') : []), ...(extra ? [extra.id] : [])])].filter(removable);
  const addId = type === 'Suspension' ? env('SUSPENDED_ROLE_ID') : leaving ? env('FORMER_STAFF_ROLE_ID') : '';
  const add = addId && !m.roles.cache.has(addId) ? safeRole(i, i.guild.roles.cache.get(addId) || { id: i.guild.id, managed: true }) : null;
  if (removed.length) await m.roles.remove(removed);
  if (add) await m.roles.add(add);
  const action = [removed.length ? `Removed ${removed.length} staff role(s).` : '', add ? `Assigned <@&${add.id}>.` : ''].filter(Boolean).join('\n') || 'Recorded on file.';
  const r = { id: recordId(), kind: 'infraction', user: m.id, tag: m.user.username, type, action, removed, added: add?.id || null,
    reason: why(i), appealable: i.options.getBoolean('appealable') ?? true, notes: i.options.getString('notes')?.slice(0, 500), by: i.user.id };
  await m.send(card(`${E('warn')} You received a staff infraction (**${type}**) in ${clean(i.guild.name)}.\nReason: ${clean(r.reason)}`)).catch(() => {});
  await postRecord(i, r);
});
cmd('promotion', 'Promote a staff member', P.ManageRoles, [U, ['Role', 'rank', 'New rank role', true], ['String', 'reason', 'Reason', true],
  ['Role', 'old', 'Previous rank role to remove'], ['String', 'notes', 'Notes']], async (i) => {
  const m = await member(i);
  const role = safeRole(i, i.options.getRole('rank'));
  const old = i.options.getRole('old');
  if (old) safeRole(i, old);
  if (m.roles.cache.has(role.id)) throw new Error('They already have that rank.');
  const removed = old && m.roles.cache.has(old.id) ? [old.id] : [];
  await m.roles.add(role);
  if (removed.length) await m.roles.remove(removed);
  const r = { id: recordId(), kind: 'promotion', user: m.id, tag: m.user.username, role: role.id, oldRole: removed[0], removed, added: role.id,
    action: `Assigned <@&${role.id}>.${removed.length ? `\nRemoved <@&${old.id}>.` : ''}`, reason: why(i), notes: i.options.getString('notes')?.slice(0, 500), by: i.user.id };
  await m.send(card(`${E('up')} Congratulations! You were promoted in ${clean(i.guild.name)}.`)).catch(() => {});
  await postRecord(i, r);
});

/* ========================= GENERAL COMMANDS ========================= */
cmd('unlink', 'Remove a user\'s Roblox link', P.ManageRoles, [U], async (i) => {
  const u = i.options.getUser('user');
  if (!db.links[u.id]) throw new Error('That user has no linked account.');
  delete db.links[u.id]; save();
  const m = await i.guild.members.fetch(u.id).catch(() => null);
  if (env('VERIFIED_ROLE_ID')) await m?.roles.remove(env('VERIFIED_ROLE_ID')).catch(() => {});
  await log(i.guild, `${E('cross')} <@${i.user.id}> unlinked <@${u.id}>.`);
  await say(i, 'Unlinked.', 'check');
});
cmd('userinfo', 'Discord and Roblox info', null, [['User', 'user', 'User']], async (i) => {
  await i.editReply(await userCard(i.guild, i.options.getUser('user') || i.user));
});
cmd('avatar', 'Show an avatar', null, [['User', 'user', 'User']], async (i) => {
  const u = i.options.getUser('user') || i.user;
  const p = card(`${E('image')} Avatar of <@${u.id}>`);
  p.components.push(gallery(u.displayAvatarURL({ size: 1024 })));
  await i.editReply(p);
});
cmd('serverinfo', 'Server details', null, [], async (i) => {
  const g = i.guild;
  await say(i, `**${clean(g.name)}**\nMembers: ${g.memberCount}\nChannels: ${g.channels.cache.size}\nRoles: ${g.roles.cache.size}\nBoosts: ${g.premiumSubscriptionCount || 0}\nCreated: ${ts(g.createdTimestamp, 'D')}`, 'globe');
});
cmd('roleinfo', 'Role details', null, [['Role', 'role', 'Role', true]], async (i) => {
  const r = i.options.getRole('role');
  await say(i, `<@&${r.id}>\nID: ${r.id}\nCreated: ${ts(r.createdTimestamp, 'D')}\nPosition: ${r.position}`, 'users');
});
cmd('channelinfo', 'Channel details', null, [], async (i) => {
  await say(i, `<#${i.channelId}>\nID: ${i.channelId}\nCreated: ${ts(i.channel.createdTimestamp, 'D')}`, 'info');
});
cmd('help', 'List commands', null, [], async (i) => {
  await say(i, `**Slash commands**\n${[...commands.keys()].map((n) => `\`/${n}\``).join(' ')}\n\n**Staff prefix commands**\n${[...Object.keys(PANELS), 'say', 'dm', 'userinfo', 'testwelcome'].map((n) => `\`${PREFIX}${n}\``).join(' ')}`, 'book');
});
cmd('orderstatus', 'Set a service status', P.ManageGuild, [['String', 'service', 'Service', true, SERVICES.map((s) => s.key)],
  ['String', 'status', 'Status', true, ['Open', 'Delayed', 'Closed']]], async (i) => {
  db.status[i.options.getString('service')] = i.options.getString('status'); save();
  await say(i, 'Status updated.', 'check');
});
cmd('ticket', 'Manage the current ticket', null, [['String', 'action', 'What to do', true, ['add', 'remove']], U], async (i) => {
  if (!db.tickets[i.channelId] || !isStaff(i.member)) throw new Error('Staff only, inside a ticket.');
  const u = i.options.getUser('user');
  if (i.options.getString('action') === 'add') await i.channel.permissionOverwrites.edit(u.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
  else await i.channel.permissionOverwrites.delete(u.id);
  await say(i, 'Ticket updated.', 'check');
});
cmd('giveaway', 'Run giveaways', P.ManageGuild, [['String', 'action', 'What to do', true, ['start', 'end', 'reroll']],
  ['String', 'prize', 'Prize (start)'], ['String', 'time', 'e.g. 1h, 6d (start)'], ['Integer', 'winners', 'Winners (start)'], ['String', 'message', 'Message ID (end/reroll)']], async (i) => {
  const action = i.options.getString('action');
  if (action === 'start') {
    const ms = duration(i.options.getString('time')), prize = i.options.getString('prize');
    if (!ms || !prize) throw new Error('Give a prize and a time like 1h or 6d.');
    const g = { prize: prize.slice(0, 200), winners: Math.max(1, Math.min(20, i.options.getInteger('winners') || 1)), host: i.user.id, end: Date.now() + ms, entries: [], picked: [], ended: false };
    const ch = await channel(i.guild, env('GIVEAWAY_CHANNEL_ID')) || i.channel;
    const msg = await ch.send(giveawayView(g));
    db.giveaways[msg.id] = { ...g, channel: ch.id }; save();
    return say(i, `Giveaway started in <#${ch.id}>.`, 'gift');
  }
  const id = i.options.getString('message'), g = db.giveaways[id];
  if (!g) throw new Error('Unknown giveaway message ID.');
  if (action === 'end') { await finishGiveaway(i.client, id); return say(i, 'Ended.', 'check'); }
  if (!g.ended) throw new Error('End it first.');
  const [w] = draw(g.entries.filter((u) => !g.picked.includes(u)), 1);
  if (!w) throw new Error('No other entries to pick from.');
  g.picked.push(w); save();
  const p = card(`${E('trophy')} New winner: <@${w}> wins **${clean(g.prize)}**!`);
  p.allowedMentions = { users: [w] };
  const ch = await channel(i.guild, g.channel);
  await ch.send(p);
  await say(i, 'Rerolled.', 'check');
});
cmd('suggest', 'Send a suggestion', null, [['String', 'idea', 'Your idea', true]], async (i) => {
  if (cooling(`sg:${i.user.id}`, num('SUGGEST_COOLDOWN', 120))) throw new Error('Please wait before suggesting again.');
  const ch = await channel(i.guild, env('SUGGESTION_CHANNEL_ID'));
  if (!ch) throw new Error('The suggestion channel is not set.');
  const s = { user: i.user.id, text: i.options.getString('idea').slice(0, 1500), up: [], down: [], status: 'Open' };
  const msg = await ch.send(suggestionView(s));
  db.suggestions[msg.id] = { ...s, channel: ch.id }; save();
  await say(i, `Posted in <#${ch.id}>.`, 'bulb');
});
cmd('suggestion', 'Approve or deny a suggestion', P.ManageGuild, [['String', 'message', 'Message ID', true], ['String', 'decision', 'Decision', true, ['Approved', 'Denied']], ['String', 'note', 'Note']], async (i) => {
  const id = i.options.getString('message'), s = db.suggestions[id];
  if (!s) throw new Error('Unknown suggestion.');
  s.status = i.options.getString('decision'); s.note = i.options.getString('note')?.slice(0, 500); save();
  const msg = await (await channel(i.guild, s.channel)).messages.fetch(id);
  await msg.edit({ ...suggestionView(s), attachments: [] });
  await say(i, 'Updated.', 'check');
});
cmd('portfolio', 'Create your portfolio post', null, [['String', 'services', 'What you design, e.g. Clothing, Liveries', true]], async (i) => {
  const role = env('PORTFOLIO_ROLE_ID');
  if (role && !i.member.roles.cache.has(role) && !isStaff(i.member)) throw new Error('You need the designer role.');
  const forum = await channel(i.guild, env('PORTFOLIO_FORUM_ID'));
  if (forum?.type !== ChannelType.GuildForum) throw new Error('PORTFOLIO_FORUM_ID must be a forum channel.');
  const old = Object.entries(db.portfolios).find(([, u]) => u === i.user.id);
  if (old && await channel(i.guild, old[0])) return say(i, `You already have one: <#${old[0]}>`, 'warn');
  if (cooling(`pf:${i.user.id}`, 30)) throw new Error('Please wait a moment.');
  const cover = new AttachmentBuilder(await portfolioCover(i.user), { name: 'cover.png' });
  // Optional banner above the cover: BANNER_PORTFOLIO link, or banner-portfolio.png next to index.js
  const files = [cover];
  let banner = env('BANNER_PORTFOLIO');
  const local = path.join(__dirname, 'banner-portfolio.png');
  if (!banner && fs.existsSync(local)) {
    files.push(new AttachmentBuilder(local, { name: 'banner-portfolio.png' }));
    banner = 'attachment://banner-portfolio.png';
  }
  const thread = await forum.threads.create({
    name: `${i.user.username}'s Portfolio`.slice(0, 100),
    message: { components: [...(banner ? [gallery(banner)] : []), gallery('attachment://cover.png')], files, flags: MessageFlags.IsComponentsV2 },
    appliedTags: forum.availableTags.length && forum.flags.has(16) ? [forum.availableTags[0].id] : [],
  });
  db.portfolios[thread.id] = i.user.id; save();
  const c = new ContainerBuilder()
    .addTextDisplayComponents(text(`## ${E('image')} Designer Portfolio`))
    .addSeparatorComponents(sep())
    .addTextDisplayComponents(text(`This portfolio belongs to <@${i.user.id}>. All images featured in this portfolio are the property of the designer and may not be reproduced, copied or used in any form without prior permission.\n\n**Services:** ${clean(i.options.getString('services').slice(0, 200))}`));
  await thread.send({ components: [c], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [i.user.id] } });
  await say(i, `Created: <#${thread.id}>. Post your images there.`, 'check');
});
cmd('paid-ad', 'Post a paid advertisement', null, [['String', 'text', 'Your advertisement', true]], async (i) => {
  const role = env('PAID_AD_ROLE_ID');
  if (!isStaff(i.member) && !(role && i.member.roles.cache.has(role))) throw new Error(`Buy an ad (${price(env('PAID_AD_PRICE', '150'))}) by opening a ticket first.`);
  if (cooling(`ad:${i.user.id}`, num('PAID_AD_COOLDOWN', 3600))) throw new Error('Your ad cooldown is still running.');
  const ch = await channel(i.guild, env('PAID_AD_CHANNEL_ID'));
  if (!ch) throw new Error('The ad channel is not set.');
  const ping = env('PAID_AD_PING_ROLE_ID');
  const p = panel('ad', 'Paid Advertisement', [
    text(`${E('horn')} ${ping ? `<@&${ping}>\n` : ''}${i.options.getString('text').slice(0, 1800)}`),
    text(`-# Advertiser: <@${i.user.id}>`),
  ]);
  p.allowedMentions = { roles: ping ? [ping] : [] };
  await ch.send(p);
  if (role && !isStaff(i.member)) await i.member.roles.remove(role).catch(() => {});
  await say(i, 'Your ad is live.', 'check');
});

/* ========================= COMPONENT HANDLERS ========================= */
const info = (i, title, body) => say(i, `**${title}**\n${body}`, 'doc');
const handlers = {
  async svc(i, [what]) {
    if (what === 'order') {
      const key = i.values[0];
      if (db.status[key] === 'Closed') return say(i, 'Orders for this service are closed.', 'lock');
      if (!SERVICES.some((s) => s.key === key)) return;
      await openTicket(i, key);
      return i.message.edit({ ...PANELS.servicepanel(), attachments: [] }).catch(() => {});
    }
    if (what === 'status') return info(i, 'Order Status', SERVICES.map((s) => `${E(s.icon)} ${s.name}: **${db.status[s.key] || 'Open'}**`).join('\n'));
    if (what === 'agreement') return info(i, 'Order Agreement', env('ORDER_AGREEMENT', 'Payment is due before delivery. No refunds once work has started. Do not resell our work.'));
    return info(i, 'Pricing', SERVICES.map((s) => `${E(s.icon)} ${s.name}: from **${price(s.price)}**`).join('\n'));
  },
  async dash(i, [what]) {
    if (what === 'support') return openTicket(i, 'support');
    if (what === 'careers') {
      return say(i, 'Pick a position.', 'briefcase', row(btn('Designer', 'app:designer', { icon: 'palette' }), btn('Packer', 'app:packer', { icon: 'box' })));
    }
    const pages = {
      rules: ['Server Rules', env('RULES_TEXT', 'Be respectful. No spam, scams or NSFW. Follow Discord and Roblox terms.')],
      courses: ['Course Guide', env('COURSE_INFO_TEXT', 'Courses cover livery, clothing and photo editing. See the courses channel.')],
      tos: ['Terms of Service', env('TOS_TEXT', 'All sales are final once work has started. Do not resell or claim our work.')],
    };
    return info(i, ...pages[i.values[0]]);
  },
  async rbx(i, [what]) {
    if (what === 'start') {
      if (db.links[i.user.id]) return say(i, 'You are already linked. Unlink first.', 'warn');
      return i.showModal(modals.roblox());
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    if (what === 'me') return i.editReply(await userCard(i.guild, i.user));
    if (what === 'unlink') {
      delete db.links[i.user.id]; save();
      if (env('VERIFIED_ROLE_ID')) await i.member.roles.remove(env('VERIFIED_ROLE_ID')).catch(() => {});
      return say(i, 'Account unlinked.', 'check');
    }
  },
  async app(i, [kind]) {
    if (kind === 'packer') return packerInterview(i);
    return i.showModal(modals.designer());
  },
  async rev(i, [verdict, kind, userId]) {
    if (!isStaff(i.member)) return say(i, 'Staff only.', 'lock');
    if (db.apps[i.message.id]) return say(i, 'Already reviewed.', 'warn');
    const yes = verdict === 'yes';
    db.apps[i.message.id] = verdict; save();
    const role = env(`${kind.toUpperCase()}_ROLE_ID`);
    const m = await i.guild.members.fetch(userId).catch(() => null);
    if (yes && role && m) await m.roles.add(role).catch(() => {});
    await m?.send(card(`${E(yes ? 'check' : 'cross')} Your ${kind} application was **${yes ? 'accepted' : 'denied'}**.`)).catch(() => {});
    await i.reply(card(`${E(yes ? 'check' : 'cross')} <@${userId}> ${yes ? 'accepted' : 'denied'} by <@${i.user.id}>.`));
  },
  async course(i, [what]) {
    if (what === 'buy') return openTicket(i, 'course', 'Which course would you like to buy?');
    return info(i, 'Course Agreement', env('COURSE_AGREEMENT', 'Courses are for one person. Do not share or resell materials. No refunds after access is given.'));
  },
  async perk(i, [what, key]) {
    if (what === 'view') return info(i, 'Perks', PERKS.map((p) => `${E('star')} **${p.name}** (${price(p.cost)}): ${p.desc}`).join('\n') || 'No perks yet.');
    if (what === 'buy') return openTicket(i, 'perk', `I want to buy **${PERKS[key]?.name}** for ${price(PERKS[key]?.cost)}.`);
    const link = db.links[i.user.id];
    return openTicket(i, 'perk', `I want to claim a purchase. ${link ? `Linked Roblox: **${clean(link.name)}** (${link.id}).` : 'No Roblox account linked.'} Staff: ask for proof of purchase.`);
  },
  async tk(i, [what]) {
    const t = db.tickets[i.channelId];
    if (!t) return say(i, 'This is not an open ticket.', 'warn');
    if (what === 'claim') {
      if (!isStaff(i.member) && !SERVICES.some((s) => s.key === t.type && i.member.roles.cache.has(s.role))) return say(i, 'Staff only.', 'lock');
      if (t.claimed) return say(i, `Already claimed by <@${t.claimed}>.`, 'warn');
      t.claimed = i.user.id; save();
      return i.reply(card(`${E('check')} <@${i.user.id}> claimed this ticket.`));
    }
    if (i.user.id !== t.user && !isStaff(i.member)) return say(i, 'You cannot close this ticket.', 'lock');
    if (what === 'close') return say(i, 'Close this ticket?', 'warn', row(btn('Confirm close', 'tk:confirm', { style: ButtonStyle.Danger })));
    return closeTicket(i);
  },
  async rec(i, [id]) {
    const r = db.records[id];
    if (!r || r.revokedBy) return say(i, 'This record is already revoked or unknown.', 'warn');
    if (!i.memberPermissions.has(P.ManageRoles)) return say(i, 'You need Manage Roles to revoke.', 'lock');
    await i.deferUpdate();
    const m = await guard(i, { id: r.user });
    if (m) {
      const usable = (x) => i.guild.roles.cache.get(x)?.editable;
      if (r.added && usable(r.added)) await m.roles.remove(r.added);
      const back = r.removed.filter(usable);
      if (back.length) await m.roles.add(back);
    }
    r.revokedBy = i.user.id; save();
    await i.editReply(recordView(r));
    await log(i.guild, `${E('cross')} <@${i.user.id}> revoked ${r.kind} \`${r.id}\`.`);
  },
  async gw(i) {
    const g = db.giveaways[i.message.id];
    if (!g || g.ended) return say(i, 'This giveaway has ended.', 'warn');
    if (cooling(`gw:${i.user.id}`, 3)) return say(i, 'Slow down a little.', 'warn');
    const n = g.entries.indexOf(i.user.id);
    if (n < 0) g.entries.push(i.user.id); else g.entries.splice(n, 1);
    save();
    await i.update({ ...giveawayView(g), attachments: [] });
    return say(i, n < 0 ? 'You are entered!' : 'You left the giveaway.', n < 0 ? 'check' : 'cross');
  },
  async sg(i, [dir]) {
    const s = db.suggestions[i.message.id];
    if (!s || s.status !== 'Open') return say(i, 'Voting is closed.', 'warn');
    if (cooling(`vote:${i.user.id}`, 2)) return say(i, 'Slow down a little.', 'warn');
    const had = s[dir].includes(i.user.id);
    s.up = s.up.filter((u) => u !== i.user.id);
    s.down = s.down.filter((u) => u !== i.user.id);
    if (!had) s[dir].push(i.user.id);
    save();
    return i.update({ ...suggestionView(s), attachments: [] });
  },
};
async function onModal(i) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const get = (id) => i.fields.getTextInputValue(id).trim();
  if (i.customId === 'm:roblox') {
    const name = get('name');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return say(i, 'That is not a valid Roblox username.', 'cross');
    if (cooling(`rbx:${i.user.id}`, 15)) return say(i, 'Wait a few seconds.', 'warn');
    const found = await rbx('https://users.roblox.com/v1/usernames/users', { method: 'POST', body: JSON.stringify({ usernames: [name], excludeBannedUsers: true }) });
    const user = found.data?.[0];
    if (!user) return say(i, 'No Roblox user with that name.', 'cross');
    if (db.links[i.user.id]) return say(i, 'You are already linked. Unlink first.', 'warn');
    if (Object.entries(db.links).some(([d, l]) => l.id === user.id && d !== i.user.id)) return say(i, 'That Roblox account is already linked to someone else. Ask staff for help.', 'cross');
    db.links[i.user.id] = { id: user.id, name: user.name, at: Date.now() }; save();
    if (env('VERIFIED_ROLE_ID')) await i.member.roles.add(env('VERIFIED_ROLE_ID')).catch((e) => console.warn('Verified role:', e.message));
    await log(i.guild, `${E('link')} <@${i.user.id}> linked Roblox **${clean(user.name)}** (${user.id}).`);
    return say(i, `Linked to **${clean(user.name)}**. Check it with \`${PREFIX}userinfo\`.`, 'check');
  }
  if (i.customId === 'm:designer') {
    if (cooling(`app:designer:${i.user.id}`, num('APPLICATION_COOLDOWN', 600))) return say(i, 'Please wait before applying again.', 'warn');
    const uploads = [...(i.fields.getUploadedFiles('files')?.values() || [])].filter((a) => a.size <= 8e6).slice(0, 5);
    const files = uploads.map((a, n) => new AttachmentBuilder(a.url, { name: `work${n + 1}${path.extname(a.name).replace(/[^.a-z0-9]/gi, '')}` }));
    await sendApplication(i.guild, 'designer', i.user.id,
      `**About**\n${clean(get('about'))}\n\n**Designs**\n${clean(get('skills'))}\n\n**Work**\n${clean(get('work'))}`, files);
    return say(i, 'Application sent!', 'check');
  }
}

/* ========================= CLIENT ========================= */
/* Which account owns this bot, and does Discord see 2FA on it? */
async function twoFactorReport() {
  const app = await client.application.fetch();
  const owner = app.owner?.members ? app.owner.members.get(app.owner.ownerId)?.user : app.owner;
  const me = await client.user.fetch(true);
  const on = client.user.mfaEnabled ?? me.mfaEnabled;
  return `Bot owner: ${owner?.tag || 'unknown'} (${owner?.id || '?'})${app.owner?.members ? ' (team owner)' : ''}. 2FA seen by Discord: ${on === true ? 'ON' : on === false ? 'OFF' : 'unknown'}.`;
}
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
  allowedMentions: { parse: [] },
});

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (!i.inCachedGuild() || i.guildId !== GUILD_ID) return;
    if (i.isChatInputCommand()) {
      const c = commands.get(i.commandName);
      if (!c) return;
      if (c.perm && !i.memberPermissions.has(c.perm)) return void await say(i, 'You do not have permission.', 'lock');
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await c.run(i);
    } else if (i.isModalSubmit()) await onModal(i);
    else if (i.isMessageComponent()) {
      const [group, ...args] = i.customId.split(':');
      if (Object.hasOwn(handlers, group)) await handlers[group](i, args);
    }
  } catch (e) {
    console.error(e);
    let msg = e.rawError ? `Discord error ${e.code}: ${e.message}` : e.message;
    if (e.code === 60003) msg += `\nThe server requires 2FA on the bot owner's account. ${await twoFactorReport().catch(() => '')}`;
    // A deleted or re-uploaded emoji breaks every message that uses it: fetch them again
    if (/emoji/i.test(e.message) && !cooling('emoji-reload', 60)) await loadEmojis(client).catch(console.error);
    if (i.isRepliable()) await say(i, clean(msg).slice(0, 900), 'warn').catch(() => {});
  }
});

/* ---------- portfolio enforcement ---------- */
const isImage = (a) => /^image\/(png|jpe?g|gif|webp)/i.test(a.contentType || '');
async function guardPortfolio(m) {
  const owner = db.portfolios[m.channelId];
  if (!owner || m.author?.id === client.user.id) return false;
  const ok = m.author.id === owner && !m.content && !m.stickers.size && !m.poll
    && m.attachments.size > 0 && m.attachments.every(isImage);
  if (!ok) await m.delete().catch(() => {});
  return true;
}
client.on(Events.MessageUpdate, async (_, m) => {
  try { if (db.portfolios[m.channelId]) await guardPortfolio(m.partial ? await m.fetch() : m); } catch (e) { console.warn(e.message); }
});

/* ---------- prefix commands: panels, say, dm, userinfo ---------- */
client.on(Events.MessageCreate, async (m) => {
  try {
    if (!m.inGuild() || m.guildId !== GUILD_ID) return;
    if (await guardPortfolio(m)) return;
    if (m.author.bot || m.webhookId || !m.content.startsWith(PREFIX)) return;
    const match = m.content.slice(PREFIX.length).match(/^(\S+)(?:\s+([\s\S]*))?$/);
    if (!match) return;
    const name = match[1].toLowerCase(), rest = (match[2] || '').trim();
    const note = async (s) => { const r = await m.channel.send(card(`${E('warn')} ${s}`)); setTimeout(() => r.delete().catch(() => {}), 6000); };
    if (name === 'userinfo') {
      if (cooling(`ui:${m.author.id}`, 5)) return;
      const id = rest.match(/\d{17,20}/)?.[0] || m.author.id;
      const user = await client.users.fetch(id).catch(() => null);
      return void await (user ? m.channel.send(await userCard(m.guild, user)) : note('User not found.'));
    }
    if (name === 'testwelcome') {
      if (!isStaff(m.member) || cooling(`tw:${m.author.id}`, 5)) return;
      try {
        const ch = await sendWelcome(m.member);
        return void await note(`Test welcome sent in <#${ch.id}>.`);
      } catch (e) { return void await note(`Welcome failed: ${clean(e.message)}`); }
    }
    const isPanel = Object.hasOwn(PANELS, name);
    if (!isPanel && name !== 'say' && name !== 'dm') return;
    if (!isStaff(m.member)) return;
    if (isPanel) {
      await m.channel.send(PANELS[name]());
      return void await m.delete().catch(() => {});
    }
    const files = [...m.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
    if (name === 'say') {
      if (!rest && !files.length) return void await note(`Use ${PREFIX}say message`);
      await m.channel.send({ content: emojify(rest).slice(0, 2000) || undefined, files, allowedMentions: { parse: m.member.permissions.has(P.MentionEveryone) ? ['everyone', 'roles', 'users'] : ['users'] } });
      await log(m.guild, `${E('chat')} <@${m.author.id}> used say in <#${m.channelId}>:\n${clean(rest)}`);
      return void await m.delete().catch(() => {});
    }
    const dm = rest.match(/^(?:<@!?)?(\d{17,20})>?\s*([\s\S]*)$/);
    if (!dm || (!dm[2] && !files.length)) return void await note(`Use ${PREFIX}dm @user message`);
    if (cooling(`dm:${m.author.id}`, 3)) return void await note('Slow down a little.');
    const target = await m.guild.members.fetch(dm[1]).catch(() => null);
    if (!target) return void await note('That user is not in the server.');
    try { await target.send({ content: emojify(dm[2]).slice(0, 2000) || undefined, files }); } catch { return void await note('Their DMs are closed.'); }
    await log(m.guild, `${E('chat')} <@${m.author.id}> DMed <@${target.id}>:\n${clean(dm[2])}`);
    await m.react(emojiIds.check || '✅').catch(() => {});
  } catch (e) {
    console.error(e);
    await m.channel.send(card(clean(`Error ${e.code || ''}: ${e.message}`).slice(0, 900))).catch(() => {});
  }
});

/* Posts the welcome message. Throws a readable reason if it cannot. */
async function sendWelcome(member) {
  const id = env('WELCOME_CHANNEL_ID').match(/\d{17,20}/)?.[0];
  if (!id) throw new Error('WELCOME_CHANNEL_ID is empty or not a channel ID.');
  const ch = await channel(member.guild, id);
  if (!ch) throw new Error(`I cannot find or see channel ${id}. Check the ID and my permissions.`);
  if (!ch.isTextBased()) throw new Error('The welcome channel must be a text channel.');
  const need = [P.ViewChannel, P.SendMessages, P.AttachFiles];
  if (!ch.permissionsFor(member.guild.members.me)?.has(need)) throw new Error('I need View Channel, Send Messages and Attach Files in the welcome channel.');
  const extra = env('WELCOME_GIVEAWAY_CHANNEL_ID');
  const url = env('DASHBOARD_URL');
  const p = card(`${E('star')} Welcome <@${member.id}> to **${BRAND}** Check out our options or order now via the dashboard below!`
    + (extra ? `\n${E('gift')} Check out our giveaways: <#${extra}>` : ''),
  row(btn(String(member.guild.memberCount), 'wl:count', { icon: 'globe', disabled: true }),
    ...(/^https?:\/\/\S+$/.test(url) ? [btn('Dashboard', null, { url })] : [])));
  p.allowedMentions = { users: [member.id] };
  await ch.send(p);
  return ch;
}
client.on(Events.GuildMemberAdd, async (member) => {
  if (member.guild.id !== GUILD_ID || member.user.bot) return;
  try { await sendWelcome(member); } catch (e) { console.warn('Welcome:', e.message); }
  if (env('MEMBER_ROLE_ID')) await member.roles.add(env('MEMBER_ROLE_ID')).catch((e) => console.warn('Member role:', e.message));
});

/* ---------- status + timers ---------- */
const LINES = fs.readFileSync(__filename, 'utf8').trimEnd().split('\n').length;
let statusIndex = 0;
function rotateStatus() {
  const all = list('STATUSES', 'Running on {lines} lines of code!', '|');
  const g = client.guilds.cache.get(GUILD_ID);
  const vars = { lines: LINES, members: g?.memberCount || 0, tickets: Object.keys(db.tickets).length, verified: Object.keys(db.links).length,
    giveaways: Object.values(db.giveaways).filter((x) => !x.ended).length };
  const s = all[statusIndex++ % all.length].replace(/\{(\w+)\}/g, (x, k) => vars[k] ?? x);
  client.user.setActivity({ name: 'custom', state: s.slice(0, 128), type: ActivityType.Custom });
}
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const [id, g] of Object.entries(db.giveaways)) if (!g.ended && g.end <= Date.now()) await finishGiveaway(client, id);
    const due = db.tempbans.filter((b) => b.until <= Date.now());
    if (due.length) {
      const guild = client.guilds.cache.get(GUILD_ID);
      for (const b of due) await guild?.members.unban(b.user, 'Tempban over').catch(() => {});
      db.tempbans = db.tempbans.filter((b) => !due.includes(b)); save();
    }
  } catch (e) { console.error('Timer:', e.message); } finally { ticking = false; }
}

client.once(Events.ClientReady, async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await loadEmojis(client);
  await guild.commands.set([...commands.values()].map((c) => c.data.toJSON()));
  rotateStatus();
  setInterval(rotateStatus, Math.max(15, num('STATUS_INTERVAL', 30)) * 1000);
  setInterval(tick, 10000);
  console.log(`Ready as ${client.user.tag}: ${commands.size} slash commands, ${LINES} lines.`);
  twoFactorReport().then(console.log).catch((e) => console.warn('2FA check:', e.message));
});
client.on(Events.Error, (e) => console.error(e));
process.on('unhandledRejection', (e) => console.error('Unhandled:', e));

if (require.main === module) {
  if (!env('DISCORD_TOKEN') || !/^\d{17,20}$/.test(GUILD_ID)) {
    console.error('Set DISCORD_TOKEN and GUILD_ID in .env');
    process.exit(1);
  }
  client.login(env('DISCORD_TOKEN'));
}
module.exports = { recordView, portfolioCover, emojify, PANELS, commands, modals, giveawayView, suggestionView, ICONS, iconPng, emojiIds, art };
