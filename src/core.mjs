export const TOPICS = Object.freeze({
  daily: "01 • Задание дня",
  prompts: "02 • Prompts",
  capcut: "03 • CapCut и монтаж",
  sales: "04 • Продажи через блог",
  questions: "# Вопрос&Ответ",
  reels: "# Разбор Reels",
  lives: "05 • Эфиры и записи",
});

export function assertSchedule(schedule) {
  if (!schedule || !Array.isArray(schedule.items)) {
    throw new Error("Файл расписания должен содержать массив items.");
  }
  const ids = new Set();
  for (const item of schedule.items) {
    if (!item?.id || !item?.scheduledAt || !item?.topicKey || !item?.text) {
      throw new Error(`В расписании есть неполная запись: ${JSON.stringify(item)}`);
    }
    if (ids.has(item.id)) throw new Error(`Повторяющийся id в расписании: ${item.id}`);
    ids.add(item.id);
    if (!TOPICS[item.topicKey]) throw new Error(`Неизвестный ключ темы ${item.topicKey} у ${item.id}`);
    if (Number.isNaN(Date.parse(item.scheduledAt))) {
      throw new Error(`Некорректная дата ${item.scheduledAt} у ${item.id}`);
    }
  }
  return schedule;
}

export function classifySchedule(items, now, catchupMinutes) {
  const nowMs = new Date(now).getTime();
  const lateMs = Number(catchupMinutes) * 60_000;
  const due = [];
  const expired = [];
  for (const item of items) {
    if (item.disabled) continue;
    const scheduledMs = Date.parse(item.scheduledAt);
    if (scheduledMs <= nowMs && nowMs - scheduledMs <= lateMs) due.push(item);
    if (scheduledMs < nowMs - lateMs) expired.push(item);
  }
  return { due, expired };
}

export function splitTelegramText(text, maxLength = 4000) {
  const value = String(text).trim();
  if (!value) return [];
  if (value.length <= maxLength) return [value];
  const parts = [];
  let rest = value;
  while (rest.length > maxLength) {
    let boundary = rest.lastIndexOf("\n\n", maxLength);
    if (boundary < Math.floor(maxLength * 0.55)) boundary = rest.lastIndexOf("\n", maxLength);
    if (boundary < Math.floor(maxLength * 0.55)) boundary = rest.lastIndexOf(" ", maxLength);
    if (boundary < 1) boundary = maxLength;
    parts.push(rest.slice(0, boundary).trim());
    rest = rest.slice(boundary).trim();
  }
  parts.push(rest);
  return parts;
}

export function parseCommand(text) {
  const value = String(text || "").trim();
  const match = value.match(/^\/(bind|test|topics|status|alerts|preview)(?:@\w+)?(?:\s+([a-z]+))?$/iu);
  if (!match) return null;
  return { name: match[1].toLowerCase(), topicKey: match[2]?.toLowerCase() ?? null };
}

export function topicListText() {
  return Object.entries(TOPICS).map(([key, name]) => `• ${key} — ${name}`).join("\n");
}
