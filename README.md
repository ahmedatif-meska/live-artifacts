# Flowlane — Supabase edition

A static Kanban app backed by Supabase Auth, Postgres, Row Level Security and Realtime.
No build step, no framework, no bundler.

## Running it

ES modules do not load over `file://`, so serve the folder over HTTP:

```bash
python -m http.server 5173 --bind 127.0.0.1
```

Then open <http://localhost:5173/>.

Use `localhost` or `127.0.0.1` rather than a LAN IP — `crypto.randomUUID()` needs a
secure context, and only localhost and HTTPS qualify.

## Deploying

Upload `index.html` and `js/` to any static host (Netlify, Vercel, Cloudflare Pages,
GitHub Pages). There is nothing to build and no environment variables to set.

The publishable key in `js/supabaseClient.js` is meant to be public. It only grants the
`anon` role; which rows it can reach is decided entirely by the RLS policies. The
**secret / service_role** key must never appear in this repo or in the browser.

## Two manual dashboard steps

1. **Email confirmation.** It is on by default, so `signUp` returns no session until the
   link is clicked. Either confirm by email, or turn off *Confirm email* under
   Authentication → Providers → Email while developing.
2. **Redirect URLs.** Add your deployed origin (and `http://localhost:5173`) under
   Authentication → URL Configuration so confirmation links resolve.

Optionally enable *Leaked password protection* under Authentication → Policies; the
security advisor currently flags it as off.

## Layout

| File | Role |
| --- | --- |
| `index.html` | Markup, inline CSS, the SVG sprite. One `<script type="module">` tag. |
| `js/supabaseClient.js` | Project URL, publishable key, the client. |
| `js/util.js` | `$`/`$$`, escaping, dates, uuid, toasts. No app state. |
| `js/constants.js` | Priorities, labels, column dot colours. |
| `js/store.js` | In-memory model, selectors, filters, `commit()`, undo, the render guard. |
| `js/api.js` | All SQL reads and writes, row↔model mappers, fractional ordering, legacy import. |
| `js/auth.js` | Sign in / sign up / sign out and the gate overlay. |
| `js/actions.js` | Every mutation: optimistic local write, remote push, inverse for undo. |
| `js/render.js` | Chrome, dashboard, board, menus, overlays. |
| `js/modals.js` | Task modal draft lifecycle and the archive. |
| `js/dragdrop.js` | Native HTML5 drag and drop. |
| `js/realtime.js` | Per-board channel, idempotent merge, reconnect healing. |
| `js/main.js` | Boot sequence and all event wiring. |
| `kanban.localstorage.html` | The original single-file, localStorage-only app, kept as a reference. |

## How the data model works

Boards own columns, tasks and an activity feed. `checklist`, `comments` and
`attachments` are JSONB on the task row, because the modal has always saved a task as one
atomic unit — splitting them into tables would turn one write into a three-way diff.
The trade-off: two people editing the same task's comments at the same time is
last-write-wins.

Activity is stored as `verb` / `subject` / `detail`, never as markup. The original app
stored HTML and rendered it with `innerHTML`; that is safe for one local user and stored
XSS the moment several people write to a shared table.

**Ordering.** The original app had no order field at all — card order was array index.
Positions are now `double precision` and assigned fractionally, so a drag is a
single-row `UPDATE` rather than renumbering a column. When a gap is subdivided to
exhaustion (~50 drops in the same spot) the column is renumbered to 1024, 2048, …

Two consequences worth knowing:

- Drops report the ids of the cards they landed *between*, not an index. The rendered
  list is filtered and sorted, so an index into it does not address the same slot in the
  underlying data.
- Under a non-manual sort, reordering *within* a column is refused with a message
  instead of silently persisting an order nobody chose. Cross-column moves still work
  and append to the target.

## Security model

RLS is on for all six tables. Access flows through three `SECURITY DEFINER` helpers —
`is_admin()`, `can_read_board()`, `can_write_board()`. They bypass RLS on the tables they
read, which is what prevents the classic `boards` ↔ `board_members` policy recursion.
Do not rewrite them as plain subqueries.

`ahmedatif@meska.ai` is granted `role = 'admin'` automatically by the `handle_new_user`
trigger on sign-up, and admins can read and write every board. Roles cannot be changed
over the API: `UPDATE` on `profiles` is granted only on the `display_name` and `color`
columns, so no one can promote themselves.

## Realtime

One channel per active board covering tasks, columns, activity, members and the board
row, plus a small channel watching for boards shared with you. Merges are keyed strictly
on row id, so an echo of your own write is a no-op rather than a duplicate card.

Nothing repaints while a drag or an inline rename is in flight — `renderBoard()` replaces
`innerHTML` and would destroy both. Deferred repaints flush on drag end and focus out.

All five tables are set to `REPLICA IDENTITY FULL`. Without it, a filtered `DELETE`
payload carries only the primary key, the `board_id=eq.…` filter never matches, and
deletes silently never arrive.
