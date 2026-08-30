export class TelegramApiError extends Error {
  constructor(message, code, description) {
    super(message);
    this.name = "TelegramApiError";
    this.code = code;
    this.description = description;
  }
}

export class TelegramClient {
  constructor(token) {
    this.baseUrl = `https://api.telegram.org/bot${token}`;
  }

  async call(method, payload = {}) {
    let response;
    try {
      response = await fetch(`${this.baseUrl}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      throw new TelegramApiError(`Сетевая ошибка Telegram: ${error.message}`, null, null);
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new TelegramApiError(`Telegram вернул непонятный ответ (${response.status})`, response.status, null);
    }
    if (!response.ok || !body.ok) {
      throw new TelegramApiError(body.description || `Ошибка Telegram (${response.status})`, body.error_code || response.status, body.description || null);
    }
    return body.result;
  }

  async sendText(binding, text) {
    return this.call("sendMessage", {
      chat_id: binding.chat_id,
      message_thread_id: binding.message_thread_id,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  }

  async getUpdates(offset) {
    return this.call("getUpdates", {
      offset,
      timeout: 0,
      allowed_updates: ["message"],
    });
  }

  async getChatMember(chatId, userId) {
    return this.call("getChatMember", { chat_id: chatId, user_id: userId });
  }

  async setCommands() {
    return this.call("setMyCommands", {
      commands: [
        { command: "bind", description: "Привязать текущую тему: /bind daily" },
        { command: "test", description: "Отправить тест в тему: /test daily" },
        { command: "topics", description: "Показать ключи тем" },
        { command: "status", description: "Показать статус публикатора" },
        { command: "alerts", description: "Получать личные уведомления об ошибках" },
        { command: "preview", description: "Предпросмотр: /preview welcome" },
      ],
    });
  }
}

export function isDefinitiveTelegramFailure(error) {
  return error instanceof TelegramApiError && Number.isInteger(error.code) && error.code >= 400 && error.code < 500;
}
