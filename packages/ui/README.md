# @tutor/ui

Design system of the tutor («Галявина», approved in QUESTIONS п.35): tokens, icons, components,
pixel art, the theme mechanism, and the app shell built from them. Restyling means editing tokens,
not components.

Four rules hold it together:

- The board is the lightest sheet; everything else is a tone quieter. Blocks are told apart by
  tone, not by borders; menus, dialogs and the sheets on the landscape (cards, bubbles) have a shadow.
- Pixels are for what is alive: the pet, the landscape, the course plants, the progress cells.
  Controls, icons and text are smooth.
- Green is the tutor's, blue (`student`) marks only what the student did.
- "Not yet" is clay (`no`), never red. Red (`danger`) is for what cannot be undone and for field
  errors.

## How to restyle

| What                                                                                             | Where                               |
| ------------------------------------------------------------------------------------------------ | ----------------------------------- |
| Radii, spacing, control heights, column widths, type, motion, the compact window (<1280 or <780) | `src/tokens.css`                    |
| Colours per theme (light default, `dark`)                                                        | `src/themes.css`                    |
| Colours of the landscape per place and mood                                                      | `src/pixel/palettes.ts`             |
| Mapping tokens to Tailwind utility names (`bg-surface`, `p-pad`, `h-control`, `text-body`, ...)  | `@theme inline` in `src/styles.css` |
| Colours handed to Excalidraw and the answer frames through their CSS variables                   | `src/board-theme.css`               |

Rules for components (`src/components`):

- Use only the token-mapped utilities above; no hex colours, no `px`/`rem` literals, no
  Tailwind palette colours (`bg-red-500`) or numeric scale utilities (`p-4`, `h-9`).
- A new size/colour/radius/shadow means a new token in `tokens.css`/`themes.css` and a
  mapping line in `styles.css`, then use it by name. New text sizes, shadows and radii also go to
  `src/lib.ts`. A new text colour goes to the pairs of `themes.test.ts` (contrast ≥ 4.5:1).
- Focus is `focus-ring`; disabled is `sunken` + `fg-muted`, not transparency.

| Component        | For                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `Button`         | `primary` (one per screen or card), `subtle`, `ghost`, `danger`, `glass` (on the landscape) |
| `Field`          | A labelled text field with a hint or an error                                               |
| `Card`           | A question or a result: `plain`, `ok`, `no`, `warn`                                         |
| `List`/`ListRow` | Lessons, materials, sources                                                                 |
| `Tabs`           | Sections of one screen                                                                      |
| `Menu`           | Dropdown menu, also with a radio choice                                                     |
| `Dialog`         | Modal window on the native `<dialog>`                                                       |
| `Cells`          | Progress: steps, experience, a limit, mastery                                               |
| `Landscape`      | The scene under the whole window; the clouds are a layer of their own                       |
| `PetStill`       | A still pet (motion is PET-02)                                                              |
| `PlantCard`      | A course: its plant on a patch of the garden; `plantsForCourses(ids)` picks the plants      |

### Pixel art (`src/pixel`)

One art pixel is always a whole number of physical pixels: `useArtPixel` gives its CSS size for the
current `devicePixelRatio` and follows its changes (2 at 100%, 1.6 at 125%). Do not scale art in
any other way, and move it only by whole art pixels.

- `raster.ts`, `scene.ts` and `plants.ts` draw plain RGBA pictures from a seed; `art.tsx` puts them
  on a canvas, again only when the size, the theme, the place or the hour changes.
- `palettes.ts` has the colours of each place (meadow, forest, mountains, coast) by day, in the
  evening and at night. `palettes.test.ts` checks the text over every one of them (≥ 4.5:1).
- Text on the landscape: `tt-on-scene`, `text-scene-muted`, `bg-glass`. Columns under text are
  `clear`: no trees, stars, clouds or flowers.

### Font and icons

- Manrope (SIL OFL 1.1) is bundled in `src/assets/fonts` under its own family name, so a font of
  the system never replaces it. See `src/assets/fonts/README.md`.
- `src/icons/lucide.ts` holds unmodified outlines of Lucide (ISC, partly Feather, MIT), only the
  ones in use; see `src/icons/LICENSE-LUCIDE`.
- The plants and the landscape are our own drawings.

### Adding a theme

1. Add `:root[data-theme='<name>'] { ... }` to `src/themes.css` with the same variables as the
   `dark` block; `themes.test.ts` compares the lists.
2. Teach `src/theme/theme.ts` (`resolveTheme`) to produce `<name>`. The user-selectable modes
   are `ThemeMode` in `packages/contracts` (light/dark/system): a new mode there is an
   architect change.

Theme switching needs no restart: `ThemeProvider` (`src/theme/use-theme.tsx`) reads
`config.theme` via `window.tutor.invoke('config:get')`, saves with `config:update` and sets
`data-theme` on `<html>`; `system` follows `prefers-color-scheme`.

## Languages (`src/i18n`)

- `uk.ts` and `en.ts` hold every caption; `uk.ts` gives the type. In a component:
  `const { t } = useLanguage()`. A test fails on a missing key and on a caption written in the code.
- `LanguageProvider` follows `config.effectiveLanguages.app`; `setLanguage` saves `appLanguage`
  (`null`: the language of the system). Nothing is remounted, so a running lesson goes on.
  The student chooses it in the menu «Я» (`MenuSegments`); the language of the tutor is not there yet.
- A store keeps a line as `Text`, `(t) => t.turn.limit`, not as words: lines already in the chat
  change with the language.
- Refusals of main: `formatIpcError(error)`, or the formatter of the request in `errors.ts`. An
  unknown code has a fallback line.
- Dates, numbers and word forms: `formatDate`, `formatNumber`, `plural` (all `Intl`).

## Layout and navigation (`src/shell`)

The human approves the design; the shell reproduces it and shows only what the app knows.

- `app-shell.tsx`: one landscape under the whole window; on it the header with the way back and the
  menus, the screens home, course, lesson and settings, the pet and the chat. The slots `progress`
  (UI-23) and `trail` (M3) are hidden while there is nothing to show.
- The lesson screen (the board) is always mounted and laid out. Other screens cover it, so a
  transition keeps the lesson, the chat and unsaved input, and calls no model.
- `layout.ts` computes every size from the window and `devicePixelRatio`, purely. The order in the
  right column: the composer always has its place, the pet takes up to a third, the rest (at least 120) is the conversation; when it is tight the pet gets smaller, then stands beside the composer.
- Below 700 px of width the conversation opens over the board, which is not mounted again.
  `hotkeys.toggleChat` of the config folds the chat in both layouts.
- The topic of a lesson is optional and kept in `LessonStore` by course: it goes as `title` in
  `lesson:start` and is forgotten only when the lesson has started. After a failed start the shell
  returns to the field.
- The app opens on the home screen. What a course card says beside its name comes from `course:list`
  (`src/courses`): the state of its materials and what is due within two weeks. What is not known
  is not shown. Archived courses are only on the screen `archive`.
- `lesson/step-bar.tsx` stands above the field of the chat: the line "Now" and "Next", as the last
  `lesson:state` says. One press sends one `lesson:next`; the button then waits for the next
  snapshot. The folded column keeps the button. Until main sends `lesson:state` nothing is shown.
- `past-boards.tsx`: past boards of a course and the troubles of saving. A view only: everything
  comes through the prop `past` (`PastBoardsView`); without it nothing is shown. The shell goes to
  the board when `past.open` appears and to its course when it is `null` again.
- `hotkeys.ts`: the one listener for the hotkeys of the config. An action that is not available now
  is left out of its list, and then the key goes on to whoever has the focus.
- `use-board-keys.ts`: the board listens for keys on `document`, so on other screens they are
  stopped at `<body>`.

## Checks

`pnpm --filter @tutor/ui test` (jsdom). Screenshots: build the renderer
(`pnpm --filter @tutor/desktop build`), then `node packages/ui/scripts/capture-evidence.mjs`
(offscreen; PNGs in `evidence/`). `--check` measures the built app and fails on a problem: the
header, the focus and the contrast at 1100×700, the bundled font, and every piece of pixel art on
the captured pixels. `--scale 1.25` runs either of them at another display scale.

`scripts/check-languages.mjs` needs no Electron: headless Chromium goes through the built app at
1100×700 in both languages and fails on a caption that is cut or left in the other language. It
also changes the language in the middle of a lesson.

## Chat (`src/chat`)

`ChatPanel` fills the slot it is given. The tutor speaks on the left, the student in blue on the
right. `ChatSlot` tells it where it stands: in the column or over the board.
Behaviour to review in UI-03:

- A message written while a turn is running is queued (FIFO) and sent when the turn ends; queued
  messages can be removed. "Зупинити" cancels the current turn only, then the queue continues.
- A message main refuses stays at the head of the queue with "Повторити".
- Without a `sessionId` prop the panel follows the session of the incoming `agent:event`s; a new
  session clears the history and the queue.
- Tools of the tutor leave no rows. While a turn runs, one line above the composer says what the
  tutor does (`tool-activity.ts`: draws, searches the materials, otherwise just works); a tool the
  app does not know is never named. A tool that failed and did not succeed later in the same turn
  is explained in words when the turn ends, if the lesson lost something by it.
- Thoughts and usage events are not shown; links do not open and images are not loaded.
- `$...$` is math by the pandoc rule (no space inside, closing `$` not followed by a digit), so
  prices stay text; `$$...$$` is always math.
- A message that cannot be rendered (too deeply nested or too long) is shown as plain text.
