# @tutor/ui

Design system of the tutor: tokens, thin Radix-based primitives, the theme mechanism. The look is
a deliberately neutral placeholder (close to Excalidraw’s); the human will design the real one,
so restyling must mean editing tokens, not components.

## How to restyle

| What                                                                                                                       | Where                               |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Radii, spacing, control heights, chat width, fonts, type sizes, motion                                                     | `src/tokens.css`                    |
| Colours and shadow colour per theme (light default, `dark`)                                                                | `src/themes.css`                    |
| Mapping tokens to Tailwind utility names (`bg-surface`, `p-pad`, `h-control`, `rounded-tt`, `shadow-tt`, `text-body`, ...) | `@theme inline` in `src/styles.css` |

Rules for components (`src/components`):

- Use only the token-mapped utilities above; no hex colours, no `px`/`rem` literals, no
  Tailwind palette colours (`bg-red-500`) or numeric scale utilities (`p-4`, `h-9`).
- A new size/colour/radius/shadow means a new token in `tokens.css`/`themes.css` and a
  mapping line in `styles.css`, then use it by name.
- Components are thin wrappers (Radix primitive + `cva` variants in token utilities).

### Adding a theme

1. Add `:root[data-theme='<name>'] { ... }` to `src/themes.css` with the same variables as the
   `dark` block (`--tt-bg`, `--tt-surface`, `--tt-surface-2`, `--tt-fg`, `--tt-fg-muted`,
   `--tt-accent`, `--tt-accent-fg`, `--tt-ring`, `--tt-shadow-color`, `color-scheme`).
2. Teach `src/theme/theme.ts` (`resolveTheme`) to produce `<name>`. The user-selectable modes
   are `ThemeMode` in `packages/contracts` (light/dark/system): a new mode there is an
   architect change.

Theme switching needs no restart: `ThemeProvider` (`src/theme/use-theme.tsx`) reads
`config.theme` via `window.tutor.invoke('config:get')`, saves with `config:update` and sets
`data-theme` on `<html>`; `system` follows `prefers-color-scheme`.

## Layout and navigation (owned by the human)

Screens, navigation and placement are designed by the human and are not decided here. The only
layout code is `src/temporary/TemporaryLessonLayout.tsx`, a marked throw-away scaffold that
hosts `<Board/>`, a collapsible chat slot (button or Ctrl/Cmd+`\`) and an empty plan-bar slot so
the criteria are testable. It is used only by `src/app/app.tsx`; replacing that one component
replaces the layout. Delete it together with its test when the real design lands.

## Checks

`pnpm --filter @tutor/ui test` (jsdom). Screenshots: build the renderer
(`pnpm --filter @tutor/desktop build`), then `node packages/ui/scripts/capture-evidence.mjs`
(offscreen; PNGs in `evidence/`).

## Chat (`src/chat`)

`ChatPanel` is functional only: it fills the slot it is given; the look and placement are the
human's to design. Temporary behaviour to review together with the design:

- A message written while a turn is running is queued (FIFO) and sent when the turn ends; queued
  messages can be removed. "Зупинити" cancels the current turn only, then the queue continues.
- A message main refuses stays at the head of the queue with "Повторити".
- Without a `sessionId` prop the panel follows the session of the incoming `agent:event`s; a new
  session clears the history and the queue.
- Thoughts and usage events are not shown; links do not open and images are not loaded.
- `$...$` is math by the pandoc rule (no space inside, closing `$` not followed by a digit), so
  prices stay text; `$$...$$` is always math.
- A message that cannot be rendered (too deeply nested or too long) is shown as plain text.
