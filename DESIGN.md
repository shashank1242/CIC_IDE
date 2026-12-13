# How CIC looks and behaves

People work in CIC for hours, reading code and judging what agents did. The interface should disappear into that.

## Rules

- **The universe owns colour.** Galaxies, agents and statuses are the only saturated things on screen. Everything around them is neutral. Blue means "act here" or "this is selected", nothing else.
- **One main action per view** is solid blue (Approve, Start, Save). Everything else is a quiet button.
- **Never colour alone.** A status also has a shape or a word: rings for tasks and checks; triangle, diamond and dot for how closely to read a file.
- **The ring** (`Ring` in `ui/Icon.tsx`) is CIC's one signature. It shows how close work is to proven, as an orbit that closes: dashed, part way, closed, filled.
- **Say what it means for the person**, in plain words and sentence case: "Edited after the checks", not `checked_then_edited`. Buttons name what they do. Errors say what happened and what to do next.
- **Empty pages teach**: what will be here, why it matters, how to start.
- **Motion only shows a change of state**, in 150 to 200 ms.

## Where things are

| What | Where |
|---|---|
| Colours, type sizes, spacing, buttons, fields, dialogs | `apps/web/src/styles/base.css` |
| Page layouts | `apps/web/src/styles/pages.css` |
| Icons, logo, ring | `ui/Icon.tsx` (16px grid, 1.5px rounded stroke). No emoji or text symbols as icons |
| Dialogs, menus, resizable panels | `ui/Dialog.tsx`, `ui/Menu.tsx`, `ui/Splitter.tsx`, built on the browser's own `<dialog>` and popover |
| Keeping a crash inside one panel | `ui/Guard.tsx` |

## Numbers

- Type: Atkinson Hyperlegible Next (shipped with CIC; its letters and digits are hard to confuse), six sizes `--t-1` to `--t-6`. Monospace only for code, paths and commands.
- Surfaces, back to front: `--well`, `--bg`, `--panel`, `--raised`, `--hover`. Depth comes from these steps; only floating things cast a shadow.
- Text: at least 4.5:1 against its background. Click targets: at least 24px, and 40px on touch screens.
- Layout follows the width of the panel, not only the window: pages use the `stage` and `map` container queries, because the agents panel can take half the screen.
