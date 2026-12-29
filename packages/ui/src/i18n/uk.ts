// Every word of the interface in Ukrainian. The shape of this object is the shape of every other
// dictionary (`Messages`), so a key that is missing in one of them does not compile.
// Names of products (Moodle, Codex) and of the student's courses are not translated.
import type {
  Confidence,
  IpcErrorCode,
  ShiftDirection,
  ThemeMode,
  VerdictStatus,
} from '@tutor/contracts';
import { formatNumber, plural } from './format';

export const uk = {
  app: {
    /** Title of the window. */
    title: 'ШІ-тютор',
  },
  common: {
    close: 'Закрити',
  },
  theme: {
    byClock: 'За часом',
    label: 'Тема',
    modes: {
      system: 'Системна',
      light: 'Світла',
      dark: 'Темна',
    } satisfies Record<ThemeMode, string>,
  },
  look: {
    backdrop: 'Тло',
    backdrops: {
      pet: 'Під пета',
      meadow: 'Галявина',
      forest: 'Ліс',
      mountains: 'Гори',
      coast: 'Узбережжя',
    },
    eveningSky: 'Вечірнє небо',
    eveningSkyNote: (from: string) => `У світлій темі після ${from} небо теплішає.`,
    dismiss: 'Зрозуміло',
  },
  pet: {
    seedling: 'Паросток',
    calf: 'Слоненя',
    teen: 'Молодий слон',
    guardian: 'Дорослий слон',
  },
  shell: {
    path: 'Шлях',
    home: 'Головна',
    settings: 'Налаштування',
    board: 'Дошка уроку',
    column: 'Пет і чат',
    chat: 'Чат',
    showChat: 'Показати чат',
    hideChat: 'Сховати чат',
    chatNeedsLesson: 'Писати тютору можна лише під час уроку.',
    chatOtherCourse: 'Триває урок іншого курсу: повернися до нього, щоб писати.',
  },
  me: {
    label: 'Я',
    attention: 'Є підключення, що потребує уваги',
    connected: 'підключено',
    loginNeeded: 'потрібен вхід',
    limit: 'ліміт вичерпано',
    exited: 'агент завершив роботу',
    startFailed: 'сесія не запустилась',
    language: 'Мова застосунку',
  },
  courses: {
    first: 'Привіт! Почнімо з першого курсу',
    find: 'Знайти курс',
    notFound: 'Немає курсу з такою назвою.',
    title: 'Мої курси',
    list: 'Курси',
    retry: 'Спробувати ще раз',
    archive: 'Архів',
    archived: (count: number) =>
      `${count} ${plural('uk', count, { one: 'завершений курс', few: 'завершені курси', other: 'завершених курсів' })}`,
    archiveEmpty: 'В архіві порожньо.',
    allArchived: 'Усі курси в архіві.',
    restore: 'Повернути',
    restoreCourse: (title: string) => `Повернути «${title}»`,
    restored: (title: string) => `«${title}» знову в «Моїх курсах».`,
    restoreFailed: (title: string) => `Не вдалося повернути «${title}».`,
    /** Followed by when: «Мідтерм через 9 днів». */
    due: { midterm: 'Мідтерм', final: 'Іспит', quiz: 'Тест' },
    sync: {
      syncing: 'Оновлюю матеріали…',
      needs_login: 'Потрібен вхід у Moodle',
      failed: 'Матеріали не оновилися',
      synced: (when: string) => `Оновлено ${when}`,
    },
  },
  lesson: {
    title: 'Урок',
    course: 'Курс',
    new: 'Новий урок',
    running: 'Урок триває',
    otherRunning: 'Зараз триває урок іншого курсу.',
    start: 'Почати урок',
    topic: 'Про що урок?',
    topicPlaceholder: 'Про що урок? Можна пропустити',
    startFailed: 'Не вдалося почати урок.',
    startFailedTopic: 'Не вдалося почати урок. Тема лишилась у полі.',
    stop: 'Стоп',
    continue: 'Продовжити',
    openBoard: 'Відкрити дошку',
    stopped: 'Урок зупинено.',
    noCourses: 'У конфігурації немає жодного курсу. Додай курс у конфіг, щоб почати урок.',
    configFailed: 'Не вдалося завантажити конфігурацію.',
    verdictNotShown: 'Не вдалося показати вердикт на дошці.',
  },
  /** Past boards of a course: the list, an open one and its troubles. */
  past: {
    title: 'Минулі дошки',
    untitled: (day: string) => `Урок ${day}`,
    empty: 'Тут зʼявляться дошки твоїх уроків.',
    listFailed: 'Не вдалося показати минулі дошки.',
    more: 'Показати давніші',
    locked: 'Минулу дошку можна відкрити, коли завершиш урок.',
    mark: 'Минула дошка',
    chat: 'Це минула дошка, тютора тут немає. Писати на ній можна, перевірити відповідь — ні.',
    noCheck: 'Перевірити відповідь можна лише під час уроку.',
    problem: {
      opening: 'Відкриваю дошку…',
      back: 'Назад до курсу',
      openPrevious: 'Відкрити попередню копію',
      again: 'Спробувати ще раз',
      damagedPrevious: {
        title: 'Остання копія дошки пошкоджена',
        body: 'Є попередня. У ній може бракувати останніх змін.',
      },
      damaged: {
        title: 'Дошку не вдалося відкрити',
        body: 'Її файл пошкоджено, а попередньої копії немає. Файл лишиться на місці без змін.',
      },
      tooLargePrevious: {
        title: 'Дошка завелика, щоб її відкрити',
        body: 'Є попередня копія. У ній може бракувати останніх змін.',
      },
      tooLarge: {
        title: 'Дошка завелика, щоб її відкрити',
        body: 'Файл лишиться на місці без змін.',
      },
      readFailed: {
        title: 'Не вдалося прочитати дошку',
        body: 'Файл може бути цілий: спробуй ще раз.',
      },
      unknown: {
        title: 'Цього уроку вже немає',
        body: 'Можливо, його видалено.',
      },
    },
    save: {
      write_failed: 'Останні зміни на дошці не збережено. Можливо, на диску немає місця.',
      too_large: 'Дошка завелика, нові зміни не зберігаються. Прибери з неї кілька зображень.',
      refused: 'Зміни на цій дошці не зберігаються. Закрий її й відкрий ще раз.',
      refusedInLesson:
        'Нове на дошці не зберігається і зникне після уроку. Важливе збережи знімком екрана.',
    },
    unsaved: {
      title: 'Зміни не збережено',
      body: 'Якщо закрити дошку зараз, останні зміни зникнуть.',
      leave: 'Закрити без збереження',
      stay: 'Лишитися',
    },
  },
  chat: {
    unread: 'Є нові повідомлення',
    log: 'Повідомлення чату',
    input: 'Повідомлення',
    placeholder: 'Напиши питання',
    send: 'Надіслати',
    enqueue: 'У чергу',
    queue: 'Черга повідомлень',
    queued: 'У черзі:',
    remove: 'Прибрати',
    notSent: 'Не надіслано:',
    retry: 'Повторити',
    stop: 'Зупинити',
    activity: {
      working: 'Тютор працює…',
      board: 'Тютор малює на дошці…',
      materials: 'Тютор шукає в матеріалах…',
    },
    footnotes: 'Примітки',
    backToText: 'Назад до тексту',
  },
  /** Why the tutor stopped or a message waits. */
  turn: {
    cancelled: 'Відповідь зупинено.',
    maxTokens: 'Відповідь обірвано: досягнуто ліміт довжини.',
    limit: 'Досягнуто ліміт провайдера.',
    timeout: 'Агент не відповів вчасно.',
    killed: 'Сесію агента завершено.',
    error: 'Помилка агента.',
    /** The turn ended, but a tool of the tutor did not do its work. */
    boardIncomplete: 'Не все вдалося намалювати на дошці. Якщо чогось бракує, напиши тютору.',
    materialsUnread: 'Тютор не зміг прочитати матеріали курсу, тому міг відповісти без них.',
    notSaved: 'Частину результатів уроку не вдалося зберегти.',
    noTask: 'Тютор не дав задачі.',
    loginNeeded: 'Агент потребує повторного входу.',
    processExited: 'Процес агента завершився.',
    sessionChanged: 'Сесію змінено. Натисни «Повторити», щоб надіслати повідомлення.',
    lessonStopped:
      'Урок зупинено. Почни новий урок і натисни «Повторити», щоб надіслати повідомлення.',
  },
  errors: {
    look: 'Не вдалося зберегти вигляд. Він діятиме, доки не закриєш застосунок.',
    /** For a code this version does not know, or no code at all. */
    unknown: 'Не вдалося виконати дію. Спробуй ще раз.',
    codes: {
      untrusted_sender: 'Застосунок відхилив запит. Перезапусти застосунок.',
      invalid_request: 'Застосунок не прийняв запит. Спробуй ще раз.',
      invalid_response: 'Застосунок отримав неочікувану відповідь. Спробуй ще раз.',
      invalid_session: 'Цю сесію тютора вже завершено.',
      invalid_path: 'Цей шлях не підходить. Вибери інший.',
      config_error: 'Не вдалося зберегти налаштування.',
      not_implemented: 'Ця можливість ще не готова.',
      internal: 'Помилка застосунку. Спробуй ще раз.',

      lesson_active: 'Урок уже триває. Спочатку зупини поточний урок.',
      no_lesson: 'Активного уроку немає.',
      unknown_course: 'Обраний курс не знайдено в конфігурації.',
      template_error: 'Не вдалося використати шаблон уроку.',
      start_cancelled: 'Запуск уроку скасовано.',
      session_failed: 'Не вдалося запустити сесію тютора.',

      no_task: 'Зараз немає задачі для перевірки.',
      task_mismatch: 'Ця задача не є поточною.',
      frame_mismatch: 'Цей фрейм не належить до поточної задачі.',
      check_in_progress: 'Попередня перевірка ще триває.',
      task_already_correct: 'На цю задачу вже є правильна відповідь.',
      invalid_answer: 'Відповідь не відповідає типу задачі.',
      snapshot_timeout: 'Дошка не встигла зробити знімок відповіді. Спробуй ще раз.',
      snapshot_failed: 'Не вдалося зробити знімок відповіді.',
      images_not_supported: 'Поточний агент не підтримує перевірку зображень.',
      session_ended: 'Сесію тютора завершено.',
      no_verdict: 'Тютор не повернув вердикт. Натисни «Перевір» ще раз.',
      check_cancelled: 'Перевірку скасовано.',
      check_timeout: 'Перевірка тривала надто довго і не завершилась.',
      limit_reached: 'Досягнуто ліміт провайдера.',
      check_failed: 'Не вдалося перевірити відповідь.',
      lesson_stopped: 'Урок завершено під час перевірки.',

      conversation_closed: 'Цю розмову вже закрито. Почни нову.',
      course_mismatch: 'Ця розмова стосується іншого курсу.',
      turn_in_progress: 'Тютор ще відповідає. Зачекай або зупини відповідь.',

      hint_already_opened: 'Цю підказку вже відкрито.',
      hint_out_of_order: 'Підказки відкриваються по черзі.',
      no_hints_left: 'Підказок більше немає.',

      unknown_source: 'Це джерело не знайдено.',
      unknown_material: 'Цей матеріал не знайдено.',
      invalid_grant: 'Доступ до файлу вже не діє. Вибери його ще раз.',
      course_limit: 'Досягнуто найбільшої кількості курсів.',
      sync_not_supported: 'Це джерело не можна синхронізувати.',
    } satisfies Record<IpcErrorCode, string>,
    /** What was being done, when that says more than the code alone. */
    start: { unknown: 'Не вдалося почати урок.' },
    stop: { unknown: 'Не вдалося зупинити урок.' },
    language: 'Не вдалося зберегти мову. Спробуй ще раз.',
    check: {
      unknown: 'Не вдалося перевірити відповідь.',
      no_lesson: 'Немає активного уроку. Спочатку натисни «Почати урок».',
      session_ended:
        'Сесію тютора завершено. Щоб перевірити рукопис, натисни „Стоп“ і почни новий урок.',
    },
    prompt: {
      unknown: 'Тютор не отримав повідомлення. Спробуй ще раз.',
      invalid_request: 'Тютор не прийняв повідомлення. Спробуй ще раз.',
      sessionEnded: 'Сесію тютора завершено: натисни „Стоп“ і почни новий урок.',
    },
    cancel: {
      unknown: 'Не вдалося зупинити відповідь.',
      sessionEnded: 'Не вдалося зупинити: сесію тютора вже завершено.',
    },
  },
  /** Props `labels` of the board. */
  answer: {
    answerFrameAria: 'Твоя відповідь',
    numberInputLabel: 'Відповідь',
    numberInputPlaceholder: 'Введіть число',
    numberAmbiguousError: 'Неоднозначний формат числа (уникайте роздільника тисяч)',
    numberInvalidError: 'Введіть коректне число',
    directionsGroupLabel: 'Напрямок зсуву',
    directions: {
      left: 'Ліворуч',
      right: 'Праворуч',
      up: 'Вгору',
      down: 'Вниз',
      none: 'Без змін',
    } satisfies Record<ShiftDirection, string>,
    choiceGroupLabel: 'Варіант відповіді',
    confidenceGroupLabel: 'Впевненість',
    confidence: {
      confident: 'Впевнено',
      unsure: 'Не дуже',
      guessing: 'Вгадую',
    } satisfies Record<Confidence, string>,
    checkButton: 'Перевір',
    checkPending: 'Перевіряю…',
  },
  /** Props `verdictLabels` of the board. */
  verdict: {
    overlayAria: 'Вердикт',
    status: {
      correct: 'Правильно',
      partial: 'Частково',
      wrong: 'Ще ні',
    } satisfies Record<VerdictStatus, string>,
    staleNotice: 'Відповідь змінено після перевірки',
    wholeFrameLabel: 'Увесь фрейм',
    commentsAria: 'Коментарі до відповіді',
    moreComments: (count: number): string => `Ще коментарів: ${formatNumber('uk', count)}`,
  },
};

export type Messages = typeof uk;
