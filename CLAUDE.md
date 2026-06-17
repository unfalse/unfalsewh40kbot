# CLAUDE.md

## Команды

```bash
npm run build          # tsc + cp src/config/*.yaml dist/config/
npm test               # vitest run (одиночный прогон)
npm run test:watch     # vitest в режиме наблюдения
npm run test:typecheck # tsc --noEmit по tsconfig.test.json
npm run dev            # nodemon + ts-node для разработки без сборки
```

Перед любым коммитом: `npm run build && npm test` должны быть чистыми.

---

## Архитектура

```
src/bot.ts                       — точка входа, выбор LLM-бэкенда, запуск бота
src/handlers/index.ts            — HandlerRegistry: регистрирует команды и текстовые хуки
src/handlers/*.handler.ts        — по одному классу на команду / событие
src/services/llm.service.ts      — интерфейс LlmService + GeminiLlmService + константы
src/services/local-llm.service.ts— LocalLlmService (Ollama / llama-server, OpenAI-compat)
src/services/conversation.service.ts — in-memory история на пользователя
src/services/preferences.service.ts — персистентные настройки (JSON-файл)
src/services/weather.service.ts  — OpenWeatherMap API
src/services/parser.service.ts   — парсинг URL через cheerio + AI-новости HN
src/config/messages.ts           — загрузка YAML-конфига, функция t()
src/config/*.yaml                — наборы сообщений и системных промптов
src/util/html.ts                 — sanitizeTelegramHtml + stripThinkingTags
src/util/semaphore.ts            — Semaphore для ограничения параллельных LLM-запросов
```

### Выбор LLM-бэкенда (`bot.ts`)

- `LLM_HOST` задан → `LocalLlmService` (Ollama или llama-server)
- `LLM_HOST` не задан → `GeminiLlmService`

Оба реализуют интерфейс `LlmService` с единственным методом:

```ts
wrapInPersona(content, contextType, language?, history?): Promise<string>
```

### Роутинг сообщений (`handlers/index.ts`)

`message:text` обрабатывается четырьмя хендлерами по порядку:
1. `ReplyHandler` — ответ на сообщение бота
2. `MentionHandler` — упоминание `@botname`
3. `SummaryTextHandler` — ссылка в тексте → краткий пересказ
4. `PrivateChatHandler` — личный чат

Каждый хендлер сам решает, применимо ли событие к нему (ранний `return`).

---

## Конфигурация сообщений (YAML)

Env-переменная `MESSAGES` задаёт имя файла (относительно `dist/config/`) или абсолютный путь.

Доступные конфиги:
- `lexmechanic.yaml` — персонаж Адептус Механикус / Warhammer 40K (дефолт)
- `shodan.yaml` — SHODAN из System Shock
- `empty.yaml` — нейтральный ассистент без персонажа

Структура типа `Messages` зафиксирована в `src/config/messages.ts`. Любой новый YAML обязан содержать **все** ключи интерфейса — TypeScript это проверяет только при загрузке через `t()`, не при компиляции.

При добавлении нового ключа сообщения:
1. Добавить в интерфейс `Messages` в `messages.ts`
2. Добавить в **все три** YAML-файла
3. Проверить `npm run build` — YAML копируется в `dist/config/`

---

## Добавление нового хендлера

1. Создать `src/handlers/my.handler.ts` — класс с методом `handle(ctx: Context): Promise<void>`
2. Добавить зависимости в конструктор из `BotDeps` (см. `handlers/index.ts`)
3. Зарегистрировать в `HandlerRegistry.register()` и добавить поле в класс
4. Если нужны новые сообщения — добавить ключ в `Messages` и все YAML-файлы
5. Написать тест в `tests/handlers/my.handler.test.ts` с `makeFakeCtx` + `makeMockLlm`

---

## История разговора

`ConversationService` хранит скользящий буфер `ChatMessage[]` на `userId` (in-memory, сбрасывается при перезапуске). Паттерн использования в хендлерах:

```ts
const history = this.conversation.getHistory(userId);
const result = await this.llm.wrapInPersona(query, contextType, lang, history);
this.conversation.push(userId, "user", query);
this.conversation.push(userId, "assistant", result);
// push только при успехе — не вызывать при ошибке LLM
```

Размер буфера: `CONVERSATION_MAX_MESSAGES` (дефолт 20 = 10 диалоговых пар).

---

## LLM-хендлинг

### PersonaContext

Тип `PersonaContext = "weather" | "summary" | "error" | "chat" | "plain" | "whask" | "ainews"` определяет, какой системный промпт и user-инструкция берутся из YAML.

### Retry-логика

Оба сервиса делают **2 попытки**. При `empty_completion` повторяют; при другой ошибке — `throw new Error("llm_unavailable")`. Хендлер ловит исключение и делает второй вызов `wrapInPersona` с `contextType="error"`.

### Gemini: max_tokens

`GeminiLlmService` передаёт `maxOutputTokens: TOKENS[contextType]`. Значения из `LLM_TOKENS_*` env-переменных.

### LocalLlmService: max_tokens + thinking

`LocalLlmService` передаёт `max_tokens` и опционально `budget_tokens` (llama-server-специфично для управления chain-of-thought у Qwen3). Вывод `<think>...</think>` вырезается через `stripThinkingTags()` до `sanitizeTelegramHtml()`.

---

## Обработка HTML

`sanitizeTelegramHtml(text)` — приводит ответ модели к набору тегов, которые принимает Telegram Bot API: `b, i, u, s, code, pre, a, tg-spoiler, blockquote`. Всё остальное стриппится. Незакрытые/несовпадающие теги закрываются автоматически.

Порядок вызовов при получении ответа от локальной модели:
```ts
stripThinkingTags(raw)  →  sanitizeTelegramHtml(...)
```

---

## Тесты

- Framework: **Vitest**
- Хелперы: `tests/helpers/ctx.helper.ts` — `makeFakeCtx`, `makeMockLlm`, `makeMockPrefs`, `makeMockWeather`, `makeMockConversation`
- `makeFakeCtx` выставляет `ctx.from` на верхнем уровне (Grammy-алиас) — нужно для `ctx.from?.id`
- Моки `wrapInPersona` принимают `(content, contextType, language, history)` — при добавлении аргументов обновлять все `toHaveBeenCalledWith(...)` в тестах хендлеров

Структура тестов:
```
tests/handlers/   — тесты хендлеров (по одному файлу на хендлер)
tests/unit/       — тесты сервисов и утилит
tests/helpers/    — фабрики моков
tests/ainews.handler.test.ts — отдельно (исторически)
```

---

## Переменные окружения

| Переменная | По умолчанию | Описание |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | — | Обязательно |
| `OPENWEATHER_API_KEY` | — | Обязательно |
| `GEMINI_API_KEY` | — | Обязательно если нет `LLM_HOST` |
| `MESSAGES` | `lexmechanic.yaml` | YAML-конфиг сообщений |
| `LLM_HOST` | — | URL локального LLM (Ollama / llama-server) |
| `LLM` | `gemma4` | Имя модели для Ollama; llama-server игнорирует |
| `LLM_THINKING_BUDGET` | — | `0` отключает CoT у Qwen3 на llama-server |
| `LLM_CONCURRENCY` | `1` | Макс. параллельных запросов к LLM |
| `LLM_TOKENS_*` | см. `.env.example` | Лимиты токенов по контексту |
| `CONVERSATION_MAX_MESSAGES` | `20` | Размер буфера истории на пользователя |
| `DATA_DIR` | `./data` | Путь к `preferences.json` |
| `HTTP_PORT` | `3000` | Порт health-сервера |

---

## Docker

```bash
docker compose up -d --build   # собрать и запустить
docker compose logs -f         # логи (stderr)
```

- Контейнер использует `network_mode: host` — llama-server на хост-машине доступен по `localhost`
- `bot-data` volume монтируется в `/app/data` для `preferences.json`
- `DATA_DIR=/app/data` прописан в `docker-compose.yml` и переопределять не нужно

---

## Важные ограничения

- **Не добавлять `max_tokens` в `GeminiLlmService`** — `maxOutputTokens` уже передаётся. Дополнительный `max_tokens` ломает API-запрос.
- **Не передавать `max_tokens` без `stripThinkingTags`** у thinking-моделей — токен-лимит включает thinking-бюджет и может «съесть» весь контент.
- **История не персистентна** — `ConversationService` живёт в RAM. При перезапуске бота история сбрасывается у всех пользователей. Это намеренно.
- **`MESSAGES` YAML не валидируется при старте** — несоответствие структуры приведёт к `undefined` при первом обращении к ключу, а не при запуске.
