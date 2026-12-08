import type { T } from './types';

type Intent = 'greet' | 'status' | 'price' | 'routine' | 'help' | 'thanks' | 'approve';

/** A handful of keyword rules (English and Portuguese), checked in order. First match wins. */
const rules: Array<[Intent, RegExp]> = [
  ['thanks', /\b(thanks|thank you|thx|valeu)\b|obrigad/i],
  ['approve', /\b(approve|go ahead|run it|ok to run)\b|aprov|pode rodar|manda ver/i],
  ['price', /\b(price|prices|cost|costs|cheap|cheapest|budget|how much)\b|pre[cç]o|custo|barato|or[cç]amento|quanto/i],
  ['routine', /\b(routine|schedule|every|daily|weekly)\b|rotina|todo dia|toda semana|agenda/i],
  ['status', /\b(status|doing|working on|progress|update)\b|andamento|fazendo|como est[aá]|novidade/i],
  ['help', /\b(help|who are you|what can you|what do you do)\b|ajuda|quem [eé] voc|o que voc[eê] faz/i],
  ['greet', /\b(hi|hello|hey|yo|sup)\b|\bol[aá]\b|\boi\b|e a[ií]/i],
];

export function intentOf(text: string): Intent | null {
  for (const [intent, re] of rules) if (re.test(text)) return intent;
  return null;
}

const personal = new Set<Intent>(['greet', 'price', 'thanks']);

/** A believable scripted reply, in the bot's voice. Bots with no line for an intent use the shared one. */
export function pickReply(bot: { id: string; name: string }, line: string, text: string, t: T): string {
  const intent = intentOf(text);
  if (!intent) {
    const echo = text.trim().replace(/\s+/g, ' ');
    return t('reply.fallback', { echo: echo.length > 48 ? `${echo.slice(0, 47)}…` : echo });
  }
  if (personal.has(intent)) return t(`reply.${bot.id}.${intent}`);
  return t(`reply.g.${intent}`, { name: bot.name, line });
}

/** The bot an "@name" in the text points at, ignoring accents and case. */
export function mentioned(text: string, bots: Array<{ id: string; name: string }>): string | null {
  const flat = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const found = flat(text).match(/@([a-z0-9]+)/g);
  if (!found) return null;
  for (const m of found) {
    const name = m.slice(1);
    const bot = bots.find((b) => flat(b.name) === name || flat(b.id) === name);
    if (bot) return bot.id;
  }
  return null;
}
