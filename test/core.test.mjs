import assert from "node:assert/strict";
import test from "node:test";
import { assertSchedule, classifySchedule, parseCommand, splitTelegramText } from "../src/core.mjs";

test("расписание требует уникальные ID и допустимый ключ темы", () => {
  assert.throws(() => assertSchedule({ items: [
    { id: "x", scheduledAt: "2026-09-01T09:00:00+07:00", topicKey: "daily", text: "A" },
    { id: "x", scheduledAt: "2026-09-02T09:00:00+07:00", topicKey: "daily", text: "B" },
  ] }), /Повторяющийся id/);
  assert.doesNotThrow(() => assertSchedule({ items: [
    { id: "x", scheduledAt: "2026-09-01T09:00:00+07:00", topicKey: "daily", text: "A" },
  ] }));
});

test("отбор отправляет только актуальное окно и отделяет пропущенное", () => {
  const items = [
    { id: "due", scheduledAt: "2026-09-01T09:00:00+07:00", topicKey: "daily", text: "A" },
    { id: "old", scheduledAt: "2026-09-01T08:30:00+07:00", topicKey: "daily", text: "B" },
    { id: "future", scheduledAt: "2026-09-01T10:00:00+07:00", topicKey: "daily", text: "C" },
  ];
  const result = classifySchedule(items, "2026-09-01T09:10:00+07:00", 15);
  assert.deepEqual(result.due.map((item) => item.id), ["due"]);
  assert.deepEqual(result.expired.map((item) => item.id), ["old"]);
});

test("длинный текст безопасно режется до лимита Telegram", () => {
  const chunks = splitTelegramText(`${"слово ".repeat(1200)}\n\nФинал`, 4000);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 4000));
  assert.equal(chunks.join(" ").replace(/\s+/g, " ").trim().endsWith("Финал"), true);
});

test("команды принимают вариант с упоминанием бота", () => {
  assert.deepEqual(parseCommand("/bind@club_publisher daily"), { name: "bind", topicKey: "daily" });
  assert.deepEqual(parseCommand("/status"), { name: "status", topicKey: null });
  assert.deepEqual(parseCommand("/alerts"), { name: "alerts", topicKey: null });
  assert.deepEqual(parseCommand("/preview welcome"), { name: "preview", topicKey: "welcome" });
  assert.equal(parseCommand("/unknown"), null);
});
