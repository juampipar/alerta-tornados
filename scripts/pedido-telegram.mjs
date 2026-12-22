// ¿Hay un pedido nuevo por Telegram (/ahora, /caza, /estado o una foto del radar)? Sale 0 si hay, 1 si no.
// Solo mira: no marca los mensajes como leídos (eso lo hace alert.mjs al contestar). Lo usa el vigía mientras espera.
import { readFileSync } from 'node:fs';
const { TELEGRAM_BOT_TOKEN: tk, TELEGRAM_CHAT_ID: ch, ALERT_STATE = '.alert-state/state.json' } = process.env;
if (!tk || !ch) process.exit(1);
let off = 0;
try { off = JSON.parse(readFileSync(ALERT_STATE, 'utf8')).tgOffset ?? 0; } catch { /* sin estado */ }
try {
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 15000);
  const j = await (await fetch(`https://api.telegram.org/bot${tk}/getUpdates?offset=${off + 1}&timeout=0&limit=50`, { signal: ctl.signal })).json();
  const hay = (j.result ?? []).some((u) => {
    const m = u.message;
    if (!m || String(m.chat?.id) !== String(ch)) return false;
    return /^\/?(ahora|donde|dónde|adonde|adónde|caza|estado|reporte)\b/i.test((m.text || '').trim()) || /https?:\/\/\S*(instagram|tiktok|youtu|facebook|fb\.watch|twitter|x\.com)/i.test(m.text || '') || !!m.photo || /^image\//.test(m.document?.mime_type || '');
  });
  process.exit(hay ? 0 : 1);
} catch { process.exit(1); }
