import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertSchedule,
  classifySchedule,
  parseCommand,
  splitTelegramText,
  TOPICS,
  topicListText,
} from "./core.mjs";
import * as db from "./database.mjs";
import { isDefinitiveTelegramFailure, TelegramClient } from "./telegram.mjs";
import { WELCOME_PREVIEW } from "./previews.mjs";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(currentDir, "..");

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Не задана обязательная переменная ${name}`);
  return value;
}

const config = {
  botToken: required("TELEGRAM_BOT_TOKEN"),
  databaseUrl: required("DATABASE_URL"),
  publishingEnabled: process.env.PUBLISHING_ENABLED === "true",
  pollIntervalMs: Math.max(10, Number(process.env.POLL_INTERVAL_SECONDS || 30)) * 1000,
  catchupMinutes: Math.max(1, Number(process.env.MAX_CATCHUP_MINUTES || 15)),
  port: Number(process.env.PORT || 3000),
  scheduleFile: path.resolve(projectDir, process.env.SCHEDULE_FILE || "content/schedule.json"),
  statusToken: process.env.STATUS_TOKEN || null,
};

const telegram = new TelegramClient(config.botToken);
let tickRunning = false;
let ready = false;

async function loadSchedule() {
  const raw = await fs.readFile(config.scheduleFile, "utf8");
  return assertSchedule(JSON.parse(raw));
}

function bindingLabel(binding) {
  return `${binding.topic_key} → ${binding.chat_id}:${binding.message_thread_id}`;
}

async function isAdministrator(chatId, userId) {
  const member = await telegram.getChatMember(chatId, userId);
  return ["creator", "administrator"].includes(member.status);
}

async function reply(message, text) {
  if (!message.message_thread_id) {
    return telegram.call("sendMessage", { chat_id: message.chat.id, text, disable_web_page_preview: true });
  }
  return telegram.sendText({ chat_id: String(message.chat.id), message_thread_id: message.message_thread_id }, text);
}

async function sendAlert(text) {
  const chatId = await db.getState("alert_chat_id");
  if (!chatId) {
    console.warn(`Нет личного получателя для уведомления: ${text}`);
    return;
  }
  await telegram.call("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true });
}

async function handleCommand(message, command) {
  const senderId = message.from?.id;
  if (!senderId || !message.chat?.id) return;
  if (command.name === "alerts") {
    if (message.chat.type !== "private") {
      await reply(message, "Открой личный диалог с ботом и отправь там /alerts. Технические сообщения не будут видны участницам клуба.");
      return;
    }
    const existingAlertUser = await db.getState("alert_user_id");
    if (existingAlertUser && Number(existingAlertUser) !== senderId) {
      await reply(message, "Получатель технических уведомлений уже назначен. Сменить его может владелец настройки.");
      return;
    }
    const bindings = await db.getBindings();
    const isAdminInClub = (await Promise.all([...bindings.values()].map((binding) => isAdministrator(binding.chat_id, senderId)))).some(Boolean);
    if (!isAdminInClub) {
      await reply(message, "Сначала привяжи хотя бы одну тему клуба из-под администратора группы через /bind. Это защищает технические уведомления.");
      return;
    }
    await db.setState("alert_chat_id", message.chat.id);
    await db.setState("alert_user_id", senderId);
    await reply(message, "Готово. Сюда придут только сообщения об ошибке публикации или неоднозначной доставке.");
    return;
  }
  const adminOnly = ["bind", "test", "status", "preview"];
  if (adminOnly.includes(command.name) && !(await isAdministrator(message.chat.id, senderId))) {
    await reply(message, "Эта команда доступна только администратору группы.");
    return;
  }
  if (command.name === "topics") {
    await reply(message, `Доступные ключи:\n${topicListText()}\n\nОткрой нужную тему и отправь /bind <ключ>.`);
    return;
  }
  if (command.name === "status") {
    const status = await db.getStatusSummary();
    const counts = status.counts.length ? status.counts.map((row) => `${row.status}: ${row.count}`).join(", ") : "публикаций ещё нет";
    const bindings = status.bindings.length ? status.bindings.map(bindingLabel).join("\n") : "нет привязанных тем";
    await reply(message, `Публикация: ${config.publishingEnabled ? "ВКЛ" : "ВЫКЛ"}\nЖурнал: ${counts}\n\nПривязки:\n${bindings}`);
    return;
  }
  if (command.name === "preview") {
    if (command.topicKey !== "welcome") {
      await reply(message, "Для теста welcome открой нужную тему и отправь: /preview welcome");
      return;
    }
    if (!message.message_thread_id) {
      await reply(message, "Открой нужную тему форума и повтори там: /preview welcome");
      return;
    }
    await telegram.sendText({ chat_id: String(message.chat.id), message_thread_id: message.message_thread_id }, WELCOME_PREVIEW);
    await reply(message, "✅ Welcome-предпросмотр опубликован. Проверь текст, выделения и читабельность.");
    return;
  }
  if (!command.topicKey || !TOPICS[command.topicKey]) {
    await reply(message, `Укажи ключ темы.\n${topicListText()}`);
    return;
  }
  if (command.name === "bind") {
    if (!message.message_thread_id) {
      await reply(message, "Открой целевую тему форума и повтори команду там, а не в «Общем».");
      return;
    }
    await db.saveBinding({
      topicKey: command.topicKey,
      chatId: message.chat.id,
      messageThreadId: message.message_thread_id,
      boundBy: senderId,
    });
    await reply(message, `Готово. «${TOPICS[command.topicKey]}» привязана к ключу ${command.topicKey}.\nПроверь: /test ${command.topicKey}`);
    return;
  }
  if (command.name === "test") {
    const bindings = await db.getBindings();
    const binding = bindings.get(command.topicKey);
    if (!binding) {
      await reply(message, `Сначала открой нужную тему и выполни /bind ${command.topicKey}.`);
      return;
    }
    await telegram.sendText(binding, `ТЕСТ ДОСТАВКИ\n\nПубликатор видит тему «${TOPICS[command.topicKey]}». Это тест, не задание.`);
    await reply(message, `Тест отправлен в «${TOPICS[command.topicKey]}».`);
  }
}

async function pollCommands() {
  const last = Number(await db.getState("last_update_id") || 0);
  const updates = await telegram.getUpdates(last ? last + 1 : undefined);
  for (const update of updates) {
    const command = parseCommand(update.message?.text);
    if (command) await handleCommand(update.message, command);
    await db.setState("last_update_id", update.update_id);
  }
}

async function publishDueItems() {
  if (!config.publishingEnabled) return;
  const schedule = await loadSchedule();
  const { due, expired } = classifySchedule(schedule.items, new Date(), config.catchupMinutes);
  for (const item of expired) await db.markSkipped(item);
  if (!due.length) return;
  const bindings = await db.getBindings();
  for (const item of due) {
    const binding = bindings.get(item.topicKey);
    if (!binding) {
      console.warn(`Пропуск ${item.id}: ключ ${item.topicKey} ещё не привязан к теме.`);
      continue;
    }
    if (!(await db.claimPublication(item))) continue;
    const messageIds = [];
    try {
      for (const chunk of splitTelegramText(item.text)) {
        const response = await telegram.sendText(binding, chunk);
        messageIds.push(response.message_id);
      }
      await db.markSent(item.id, messageIds);
      console.log(`Опубликовано: ${item.id} → ${item.topicKey}`);
    } catch (error) {
      const state = isDefinitiveTelegramFailure(error) ? "error" : "unknown";
      if (state === "error") await db.markError(item.id, error.message);
      else await db.markUnknown(item.id, error.message);
      await sendAlert(`Публикатор: ${item.id} не получил статус «sent» (${state}). Автоповтор отключён, чтобы не создать дубль. Проверь журнал и тему ${item.topicKey}.`);
      console.error(`Не удалось опубликовать ${item.id}: ${error.message}`);
    }
  }
}

async function tick() {
  if (tickRunning) return;
  tickRunning = true;
  try {
    await pollCommands();
    await publishDueItems();
  } catch (error) {
    console.error(`Ошибка цикла публикатора: ${error.message}`);
  } finally {
    tickRunning = false;
  }
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

const server = http.createServer(async (request, response) => {
  if (request.url === "/health") {
    sendJson(response, ready ? 200 : 503, { ok: ready, publishingEnabled: config.publishingEnabled });
    return;
  }
  if (request.url === "/status") {
    if (!config.statusToken || request.headers["x-status-token"] !== config.statusToken) {
      sendJson(response, 401, { ok: false });
      return;
    }
    sendJson(response, 200, { ok: true, ...(await db.getStatusSummary()) });
    return;
  }
  sendJson(response, 404, { ok: false });
});

async function main() {
  await db.connectDatabase(config.databaseUrl);
  await loadSchedule();
  await telegram.setCommands();
  server.listen(config.port, () => console.log(`Публикатор слушает порт ${config.port}`));
  ready = true;
  await tick();
  setInterval(() => void tick(), config.pollIntervalMs);
}

async function shutdown() {
  ready = false;
  server.close();
  await db.disconnectDatabase();
  process.exit(0);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
