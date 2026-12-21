# How CIC looks and behaves

People work in CIC for hours, talking to agents and judging what they did. The interface should disappear into that: the terminals are what you see.

## Rules

- **The frame is neutral, the terminals are not.** Surfaces are near black, borders are hairlines, nothing glows. Colour comes from what agents print and from states.
- **Black, gold, blue: about 70 / 20 / 10 by area.** Black is every surface (neutral, no blue tint). Gold is structure and attention: the lines between panes, what a pane connects to, chips, the main action, and what needs a person or is selected. Blue is only information on the move: flows between panes, an agent working, links. Tokens in `styles/base.css` (`--gold-line`, `--gold-deep`, `--gold-text`, `--accent`, `--blue*`).
- **A glance is twelve things.** No level of the project shows more than 12 terminals around the one you are at. What doesn't fit shares one place ("8 more"). This holds for 50 snippets and for 50,000.
- **You are always at a terminal.** The one in the middle is live and complete; the ones around it are small pictures of themselves. Asleep, they list what they look after.
- **One main action per view** is solid gold. Everything else is a quiet button.
- **Never colour alone.** A state also has a shape and a word: ring, dot, pulsing dot, diamond. Rings for tasks and checks; triangle, diamond and dot for how closely to read a file.
- **Say what it means for the person**, in plain words and sentence case: "Edited after the checks", not `checked_then_edited`. Buttons name what they do. Errors say what happened and what to do next.
- **Empty pages teach**: what will be here, why it matters, how to start.

## Without a mouse, or without seeing it

- **Focus never gets lost.** Where you go, it goes along. What replaces a thing that had focus gets it (`lib/focus.ts`); mark places worth returning to with `data-home`.
- **Whatever takes the Tab key says how to leave it.** Terminals and code: Ctrl+`. Text fields never do.
- **A key held down counts once.** Enter on a card must not also answer what the agent behind it asks.
- **Only news is said aloud** (`agents/news.ts`): an agent needs you, something was handed over or arrived, checks finished, work is ready. Never what a terminal prints; that can be read as ordinary text next to it (`agents/readout.ts`).
- What a card shows with a dot, a colour or a line is also in its name or description.
- Touch, zoom up to 400% and high contrast have their rules in `styles/access.css`.

## The picture of the code

The project is shown as its code, not as symbols for it: rows as indented and as long as the lines they stand for, poured into columns by file, files by folder, folders in areas sized by how much code they hold (dampened, so small parts can still be seen).

- **Brightness is meaning**: how much other code relies on a piece, measured within this project. Tests and leaves are dim by themselves.
- **Colour is only for change**, on exactly the changed lines: blue while an agent is at it, amber for changed and not proven, green for "the checks passed on exactly this code", red for failed. Never green on a guess.
- **Links only on request**, for one piece at a time. Drawn all at once they are a tangle that says nothing.
- Names are few: areas, folders, and files where a column is wide enough to read one.

## Motion

Things move when they go somewhere, and at no other time.

| What | How | Time |
|---|---|---|
| Going to another terminal | it grows into the middle, the others leave outward or arrive from inside | 460 ms |
| Something handed over | a light runs from one terminal into the other and carries a slip with its title; the receiver's edge answers | 1.25 s |
| Hover, press, menus | a 2px lift, a 1px press, a fade | 90 to 200 ms |

Two curves: `SETTLE` for arriving, `TRAVEL` for being on the way (`universe/flight.ts`). Only transforms and opacity. `lib/motion.ts` decides whether anything moves: the computer's setting, unless the person chose in CIC. With motion off, everything still happens and reads the same.

## Where things are

| What | Where |
|---|---|
| Colours, type sizes, spacing, buttons, fields, dialogs | `apps/web/src/styles/base.css` |
| Page layouts, the universe | `apps/web/src/styles/pages.css` |
| Where terminals go, and the lines between them | `universe/layout.ts` (pure, tested) |
| What a card shows of a terminal | `gist` in `universe/level.ts` |
| Where code goes in the picture, and how it is drawn | `universe/codeLayout.ts` (pure, tested), `universe/CodeMap.tsx`; the rows come from `apps/server/src/picture.ts` |
| Icons, logo, ring | `ui/Icon.tsx` (16px grid, 1.4px rounded stroke). No emoji or text symbols as icons |
| Dialogs, menus | `ui/Dialog.tsx`, `ui/Menu.tsx`, built on the browser's own `<dialog>` and popover |
| Touch, small and zoomed-in windows, high contrast | `apps/web/src/styles/access.css` |
| Keeping a crash inside one panel | `ui/Guard.tsx` |

## Numbers

- Type: Geist for words, Geist Mono for the names of things in the project (both shipped with CIC), six sizes `--t-1` to `--t-6`, two weights: 400 and 500. Live terminals use the computer's own terminal font, which has the box-drawing characters.
- Surfaces, back to front: `--well`, `--bg`, `--panel`, `--raised`, `--hover`. Only floating things cast a shadow.
- Corners: `--r-1` 5, `--r-2` 8, `--r-3` 12.
- Text: at least 4.5:1 against its background. Click targets: at least 24px, and 40px on touch screens.
- Below 960 by 440 pixels there is no room for a constellation: terminals stack, the one you are at first.
