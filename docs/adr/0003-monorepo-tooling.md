# 0003. Інструменти монорепо

- Статус: запропоновано
- Задача: ARCH-01
- Дата: 2026-12-21

## Контекст

Потрібен каркас pnpm-монорепо (розділ 2 `docs/TASKS.md`), у якому `pnpm -r typecheck lint test` проходить на Linux, Windows і macOS. Номери 0001 і 0002 зарезервовані за спайками пера та ACP.

## Варіанти

1. Пакети як «внутрішні»: `exports` вказує на `src/index.ts`, споживачі (electron-vite, Vitest) збирають вихідний TS самі — без кроку збірки пакетів. Плюс: простота, швидкий dev. Мінус: пакети не публікуються окремо (і не треба).
2. Кожен пакет збирається в `dist/` (tsc), споживачі імпортують JS. Плюс: класична схема. Мінус: watch-збірки, порядок збірки, повільніший цикл.

## Рішення

- **Варіант 1.** `@tutor/<name>`, `"type": "module"`, `exports: { ".": "./src/index.ts" }`.
- **TypeScript 6.0.x**, не 7.x: `typescript-eslint` 8.76 підтримує лише `typescript <6.1`. Перейти на TS 7, коли typescript-eslint його підтримає.
- **Project references:** `tsconfig.base.json` (strict, `composite`, `emitDeclarationOnly`, `noEmitOnError`, `moduleResolution: Bundler`, `verbatimModuleSyntax`); у кожному пакеті `tsconfig.json` з `rootDir: src`; кореневий `tsconfig.json` посилається на всі пакети (`tsc -b` з кореня перевіряє все). Скрипт `typecheck` пакета — `tsc -b`; декларації пишуться в ігнорований `dist/`, щоб залежні проєкти бачили типи посилань. Коли пакет почне імпортувати інший — додати `references` у його `tsconfig.json` і залежність `"@tutor/x": "workspace:*"` у `package.json`.
- **DOM-типи** лише там, де буде браузерний код: `board`, `ui`, `pet`, renderer. Решта пакетів — без DOM.
- **ESLint 10** flat config (`eslint.config.mjs` у корені), `typescript-eslint` `recommendedTypeChecked` з `projectService`, `eslint-config-prettier` вимикає стильові правила. Кожен пакет запускає `eslint .`, конфіг знаходиться пошуком угору.
- **Prettier 3** (`.prettierrc.json`): одинарні лапки, trailing commas, ширина 100, LF. У CI поки не перевіряється (див. «Наслідки»).
- **Vitest 5**: без конфігів, `vitest run --passWithNoTests` у кожному пакеті; тести лежать поруч із кодом (`src/**/*.test.ts`).
- **apps/desktop:** electron-vite 6 + Vite 8 + Electron 45. Пакет без `"type": "module"`, тому main і preload збираються в CommonJS — sandbox-preload не може бути ES-модулем. Вікно: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Renderer — чистий TS без фреймворку; React додає `ui-pet` в UI-01. Typecheck розділено на `tsconfig.node.json` (main, preload, конфіг) і `tsconfig.web.json` (renderer).
- **Electron 45** завантажує бінарник ліниво (при першому запуску), postinstall-скриптів немає, тож дозволяти збірки pnpm не треба. `better-sqlite3` (QUESTIONS п.4) має нативну збірку: у STORE-01/CONTRACT-03 його доведеться додати в дозволені збірки pnpm і налаштувати `electron-rebuild`; каркас цьому не заважає.
- **CI:** матриця ubuntu/windows/macos, Node 22, pnpm з `packageManager`. Прибрано `if: hashFiles(...)` на рівні job: ця функція там недоступна, і через неї workflow падав за 0 с на кожному пуші.

## Наслідки

- Нові пакети: скопіювати `package.json`/`tsconfig.json` сусіда і додати посилання в кореневий `tsconfig.json`.
- `apps/desktop/package.json` і `electron.vite.config.ts` належать architect, а `apps/desktop/tsconfig*.json` поки не покриті жодним префіксом `.claude/ownership.json` (префікс `tsconfig` діє лише в корені). Залежності renderer (React тощо) і `jsx` у `tsconfig.web.json` для UI-01 потребують узгодження з architect.
- ARCH-01 за своєю суттю створює файли в зонах усіх ролей (порожні пакети), тому `check-ownership` для цієї гілки червоний; рішення про виняток — за людиною.
- Prettier-перевірку в CI варто ввімкнути окремою задачею після одноразового форматування наявних файлів і додавання `.prettierignore`/`.gitattributes` (`eol=lf`), інакше Windows-checkout з CRLF падатиме.
- Перейти на TypeScript 7, коли typescript-eslint його підтримає.
