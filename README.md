# Study Planner

Study Planner is a monthly calendar and moodboard built with plain HTML, CSS, and JavaScript. Guests save records in their browser. Google sign-in lets users save their planner and profile to an account and open them on another device.

[Open Study Planner](https://ni1nil0.github.io/study_planner/) · [Privacy Policy](https://ni1nil0.github.io/study_planner/privacy.html)

- Schedule tasks by dragging them onto dates, add calendar events, and filter both by tag.
- Collect links, images, and notes in moodboards. Open a board as a scrapbook and arrange notes on its pages.
- Import one-time calendar events from iCalendar or CSV, export a monthly recap as a PNG, and back up the planner as JSON.

## Run locally

Start the Python server from the repository root.

```sh
python3 server.py
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/). Python’s standard library serves the app and fetches public link metadata for scrap previews. Use Ctrl+C in the terminal to stop the server.

### Preview GitHub Pages before committing

Run `node scripts/prepare-pages.mjs --preview` and open `http://127.0.0.1:8000/pages-preview/` with the local Python server running. Re-run the build command after changes. The preview keeps browser records and its Google session separate from the regular local planner. Signed-in records use the configured Supabase project.

Add `http://127.0.0.1:8000/pages-preview/` to Supabase Authentication → URL Configuration → Redirect URLs before testing Google sign-in. Use the same URL in the browser, including its trailing slash. To exercise the hosted Pinterest function from this preview, deploy it and set the `PINTEREST_PREVIEW_ALLOW_LOCAL` function secret to `true`. The regular local planner can still preview public Pinterest links using the Python server.

## How the app works

- **Planner data.** [app.js](dist/app.js) owns the open planner and routes changes to browser storage or the signed-in account. [cloud.js](dist/cloud.js) keeps the account planner separate from guest records and sends account changes to Supabase. Each saved planner has a revision ID to catch edits made from another device.
- **Hosting.** Edit the browser files in `dist/` and push to `main`. GitHub Actions builds the hosted edition and deploys it to GitHub Pages. The build fingerprints CSS and JavaScript so the same public URL can load updated assets.
- **Link previews.** Paste a public Behance project link to embed it in a scrap and suggest a title based on its URL. When Behance provides metadata, the app uses the project title and adds a creator credit to the note. The hosted app requests this information directly from Behance. The Python edition uses its local `/api/preview` endpoint for metadata previews. GitHub Pages uses the Supabase `pinterest-preview` Edge Function for signed-in Pinterest previews, with caching and usage limits.

## Source guide

### Browser app

| File | What it does |
| --- | --- |
| [dist/index.html](dist/index.html) | Defines the planner, moodboard, scrapbook, account, and settings markup. |
| [dist/style.css](dist/style.css) | Styles the layout, themes, calendar, dialogs, and scrapbook animations. |
| [dist/app.js](dist/app.js) | Connects the interface to its state and handles editing, drag and drop, storage, and rendering. |
| [dist/cloud.js](dist/cloud.js) | Connects to Supabase for Google sign-in, profiles, account saves and deletion, and hosted Pinterest requests. |
| [dist/cloud-config.js](dist/cloud-config.js) | Holds the public Supabase project URL and publishable key. |
| [dist/safe-content.js](dist/safe-content.js) | Validates links and image sources from saves, imports, and shared scrapbooks, and builds official Behance embed URLs from project links. |
| [dist/startup.js](dist/startup.js) | Reports errors if an app script fails before the planner opens. |
| [dist/scrapbook-sharing.js](dist/scrapbook-sharing.js) | Creates and opens scrapbook links and loads the public read-only view. |
| [dist/scrapbook-tools.js](dist/scrapbook-tools.js) | Reorders scrapbook tools and shows deleted Post-its that can still be restored. |
| [dist/i18n.js](dist/i18n.js) | Contains Korean translations and resolves the system, English, or Korean language setting. |
| [dist/backup.js](dist/backup.js) | Encodes and validates planner backups. The same validator checks planner records read from Supabase. |
| [dist/ical.js](dist/ical.js) | Converts supported one-time iCalendar events into planner events. |
| [dist/calendar-csv.js](dist/calendar-csv.js) | Reads CSV calendar imports with `Subject` and `Start Date` columns. Also validates dates in planner backups. |
| [dist/receipt.js](dist/receipt.js) | Draws the monthly recap preview and PNG on a canvas. |
| [dist/releases.js](dist/releases.js) | Defines English and Korean update notes for the app and the generated README history. |
| [dist/privacy.html](dist/privacy.html) | Publishes the bilingual privacy policy as a standalone page. |

### Server, database, and maintenance

| File | What it does |
| --- | --- |
| [server.py](server.py) | Serves `dist/` locally and builds previews from public page metadata. |
| [supabase/config.toml](supabase/config.toml) | Enables JWT verification for the Pinterest preview and account deletion Edge Functions. |
| [supabase/planners.sql](supabase/planners.sql) | Creates planner and profile tables with per-account access rules. |
| [supabase/scrapbook-sharing.sql](supabase/scrapbook-sharing.sql) | Creates per-board share links and the public lookup for a single scrapbook. |
| [supabase/pinterest-previews.sql](supabase/pinterest-previews.sql) | Creates the preview cache, request counters, and database functions used by the Edge Function. |
| [supabase/functions/pinterest-preview/index.ts](supabase/functions/pinterest-preview/index.ts) | Connects the hosted function to Supabase authentication, secrets, and database calls. |
| [supabase/functions/pinterest-preview/preview.mjs](supabase/functions/pinterest-preview/preview.mjs) | Parses Pin URLs, follows allowed share redirects, and extracts preview data from Pinterest. |
| [supabase/functions/delete-account/index.ts](supabase/functions/delete-account/index.ts) | Verifies the signed-in user with Supabase and deletes that account using the server-side admin client. |
| [supabase/functions/delete-account/handler.mjs](supabase/functions/delete-account/handler.mjs) | Checks the browser origin, confirmation header, and authorization before calling the deletion operation. |
| [scripts/prepare-pages.mjs](scripts/prepare-pages.mjs) | Produces the public Pages build or the local `--preview` build. |
| [scripts/update-readme.mjs](scripts/update-readme.mjs) | Refreshes the README’s update history from `dist/releases.js`. |
| [.github/workflows/pages.yml](.github/workflows/pages.yml) | Publishes the generated site to GitHub Pages on pushes to `main`. |
| [AGENTS.md](AGENTS.md) | Describes release notes, version numbers, and the Pages publishing workflow. |
| [.gitignore](.gitignore) | Excludes local preview files, Supabase CLI state, and downloaded Google credentials. |

## Google sign-in and account storage

1. Run [`supabase/planners.sql`](supabase/planners.sql) in the project's Supabase SQL Editor. Signed-in users can access their own planner and profile. Run the updated file again if an earlier version of the schema is already installed.
2. In Google Auth Platform, create a **Web application** OAuth client. Add the site's origin (`https://ni1nil0.github.io` for this project's Pages build) and use the Supabase Google provider's callback URL as the authorized redirect URI.
3. Enable Google in Supabase Authentication and enter the Google Client ID and Client Secret there. Add `https://ni1nil0.github.io/study_planner/` as the Site URL and an allowed redirect URL in Supabase. To test the Python edition, add `http://127.0.0.1:8000/` as an allowed redirect URL.
4. Set the Supabase Project URL and publishable key in [`dist/cloud-config.js`](dist/cloud-config.js). Set the same project origin in the `connect-src` policy in [`dist/index.html`](dist/index.html). Keep the Google Client Secret in the Supabase dashboard.

Open the person icon next to Settings to sign in. Select **Create profile** to set a display name, an optional photo, and a bio or status of up to 140 characters. An empty account can copy in the browser's existing planner. Sign out to return to the browser's planner. If two devices save different changes, download a backup of the current edits before loading the newer server copy.

For a public Google OAuth configuration, use the [Study Planner Privacy Policy](https://ni1nil0.github.io/study_planner/privacy.html) as the privacy policy URL in Google Auth Platform.

### Account deletion

Deploy the `delete-account` Edge Function to the same project before publishing the Pages build.

```sh
npx supabase functions deploy delete-account --remote=<project-ref> --use-api
```

The existing foreign keys in `planners.sql` and `pinterest-previews.sql` remove the deleted account’s planner, profile, and per-account preview usage. Projects with those schemas already installed need no new SQL for deletion. Keep the privileged Supabase key in the function environment.

Open **Account → Delete account** while signed in to permanently remove the Study Planner account. Guest records and downloaded backups remain available. The default browser origin is `https://ni1nil0.github.io`. Set `ACCOUNT_DELETION_ORIGIN` if the site moves. For an end-to-end test with a dedicated test account, set the `ACCOUNT_DELETION_ALLOW_LOCAL` function secret to `true` to allow the `127.0.0.1:8000` preview.

### Scrapbook sharing

Run [`supabase/scrapbook-sharing.sql`](supabase/scrapbook-sharing.sql) in the Supabase SQL Editor after `planners.sql`. Run the updated file again if an earlier version of the scrapbook schema is installed. It adds the profile visibility setting and refreshes the Data API schema cache. Set `publicSiteUrl` in [`dist/cloud-config.js`](dist/cloud-config.js) to the public planner address.

Use the link icon in a signed-in scrapbook to create, copy, or turn off a link. Anyone with the link can browse that board’s saved scraps without signing in. Select **Share my profile on this link** to let visitors open your profile using the person icon. The option starts off for each link. Edits to the board or profile appear when the link is opened again. Deleting the board or its owner’s account also removes the link.

## Hosted Pinterest previews

1. Apply [`supabase/pinterest-previews.sql`](supabase/pinterest-previews.sql) in the Supabase SQL Editor for the planner project.
2. Deploy the `pinterest-preview` Edge Function to the same project with `supabase functions deploy pinterest-preview --project-ref <project-ref>`. Leave JWT verification enabled. Its default browser origin is `https://ni1nil0.github.io`. Set the `PINTEREST_PREVIEW_ORIGIN` function secret if the site moves.
3. Publish the hosted edition by pushing the frontend changes to `main`. Signed-in users can load previews for public pins. Anyone can save a link without a preview.

The function allows eight new lookups per account per minute. The next request starts a ten-minute cooldown. The whole project can start 150 new lookups per UTC day. A lookup makes at most four bounded Pinterest requests, including short-link redirects and metadata fallback through Pinterest's public widget or pin page. Results are cached for seven days, and unavailable results for fifteen minutes. Thumbnails load directly from Pinterest. To pause the service, set the `PINTEREST_PREVIEWS_ENABLED` function secret to `false`.

These limits control outbound Pinterest traffic. Supabase meters Edge Function invocations, including cached and rejected responses that reach the function. Use the Free plan or keep Spend Cap enabled on a paid plan that supports it. [Supabase invocation quotas and billing](https://supabase.com/docs/guides/platform/manage-your-usage/edge-function-invocations)

The planner displays a short-break dialog for preview limits and readable Supabase quota responses. A browser holds further requests for the affected feature until the retry time. Guest records stay available while the static site is reachable.

<!-- BEGIN UPDATE HISTORY -->
## Update history

### v4.5

- Embed public Behance projects, suggest scrap titles, and add creator credits to notes when available.
- Choose between Soft Pink and Strawberry Milk, each with a light and dark palette.

### v4.4

- Import calendars from below the calendar grid. Collapse scheduled tasks and see only dated tasks for the month you’re viewing.
- Share a scrapbook as soon as its pending edits finish syncing. The link dialog points to Account when saving needs attention.
- Refresh the Pink theme with strawberry-milk colors in Light mode and softer pink accents in Dark mode.
- Keep the planner icon when changing themes, and highlight the selected emoji in Settings.
- Explain where planner records are saved in Help and add a direct support email to the Privacy Policy.

### v4.3

- Share a scrapbook through a read-only link. Choose whether to show your profile on each link, and open friends’ scrapbooks from the link button.
- Press and hold to rearrange the scrapbook tools. Open Trash to recover deleted Post-its for up to seven days.
- Hardened how the planner renders shared links, imported images, and preview metadata, and restricted where browser scripts can load from.

### v4.2

- Delete your Study Planner account and its saved records from the Account window. The Privacy Policy explains what gets deleted.

### v4.1

- Follow the system language by default, opening in Korean for Korean browser preferences and in English otherwise.
- Fixed Pinterest previews for share links that previously failed to load.

### v4.0

- Open your planner and moodboards on another device with Google sign-in. Set a profile name and photo, and add a short bio or status in a speech bubble.
- Load Pinterest previews and suggested titles on the hosted moodboard when signed in.
- Pause account requests or automatic previews when the service reaches a usage limit, and show when to try again.
- Read the Privacy Policy in English or Korean from the planner or the Account window.

### v3.3

- Switch between English and Korean in Settings, including localized dates, dialogs, monthly recaps, and update history. Preview the language before saving it.

### v3.2

- Keep the task sidebar focused on incomplete tasks and tuck completed ones into a collapsed list.
- Remove the completion checkbox and completed styling from calendar events.
- Explain when automatic link previews are unavailable and distinguish preview connection failures from blocked links.

### v3.1.1

- Keep Trash visible in the scrapbook and give Trash and Post-its a matching desktop icon style.
- Center the scrapbook title and page controls with the book, and give the poster more room on mobile.
- Center dialogs in the visible mobile viewport and keep long forms scrollable when the on-screen keyboard opens.
- Use Command+Enter or Ctrl+Enter to save a Post-it. Enter still starts a new line.

### v3.1

- Browse a board in a full-screen scrapbook with lifting pages, 3D page turns, and clickable posters.
- Drag Post-its around the scrapbook or into an animated trash can. Post-its save back to the scrap, and removals can be undone.
- Open a tag’s color and edit menu from its row in Manage tags.

### v3.0

- Calendar filters bring task, event, and tag visibility together. Manage tags from the Planner.
- Simplified the mobile header and icon settings, added theme-matched emoji, renamed themes, and protected the Light theme from browser auto-darkening.
- Monthly receipts use a monospace layout with task completion by tag and a dated list of events.
- Browse all moodboards in a layered overview. Set board colors that fill the selected board and outline the others.
- Tag and board palettes share theme accents and support custom colors from a picker or HEX code.
- Settings now includes Help, Credits, Update History, local JSON backups, and calendar imports from CSV or iCalendar files.

### v2.16

- Single-day events and tasks use the color of their first tag. The shared tag editor has a themed dropdown and roomier color chips, and Untagged has a white swatch.
- Deleting a tag now opens a confirmation that shows how many tasks and events use it.
- Added a browser-only edition for GitHub Pages that supports saved links and uploaded images.

### v2.15

- Tasks and events share multiple tags, the same tag editor, and the Tags view.
- Filter the calendar and task list by tag, including untagged items.

### v2.14

- Multi-day events start below the date numbers and continue across week boundaries. Calendar cells use the fourth row for an overflow count when needed.
- Monthly receipts group moodboard saves by board and chart completed events by tag. Set a tag and mark completion in the event editor.
- Reorder moodboards by dragging their tabs or using Move left and Move right. Add board and Add scrap now share the same hover animation.

### v2.13

- Export the month on your calendar as a printable-style receipt with tasks, events, and moodboard activity.

### v2.12

- Added local iCalendar file import. Import one-time events from .ics files without creating duplicates.

### v2.11

- Added a Tags view for browsing monthly tasks by tag and managing tag names. Choose a tag and set its color directly from a palette.

### v2.10

- Added custom tag colors and a shortcut to tag a task.
- Simplified calendar and moodboard controls.

### v2.9

- Moodboard cards now form staggered columns. Click a linked image to open the original page in a separate window.

### v2.8

- Pinterest previews fill in blank scrap titles automatically and give pin images more room in the moodboard.

### v2.7

- Click the selected moodboard again to rename or delete it. The theme-colored plus button opens a radial menu for adding a board or scrap.

### v2.6

- Added moodboard deletion with an option to move scraps to another board. Added subtle button, tab, and dialog animations.

### v2.5

- Added custom task tags. Create a tag once and reuse it across tasks in the sidebar and daily view.

### v2.4

- The calendar now shows each scrap on the date it was last saved, so edits move it to the day you worked on it.

### v2.3

- Showed scraps on the calendar by their save date.
- Raised the image upload limit to 20 MB and added photo removal for scraps and planner icons.

### v2.2

- Translated Update History into English, added custom emoji and photo icons, and replaced the Settings label with a theme-aware gear.

### v2.1

- Added light and dark versions of all five themes, plus a System option that follows your device.

### v2.0

- Refreshed the toolbar, calendar, and dialogs with a macOS-inspired design and added the Rose Pink theme.

### v1.10

- Protected unsaved scraps from accidental dismissal, added links between scraps and dates, and introduced planner name and theme settings.

### v1.8

- Added public Pinterest previews to the Python edition, including regional links and pin.it share links.

### v1.7

- Added preview status messages for links, including missing thumbnails and denied access.

### v1.5

- Added multiple moodboards and the ability to move scraps between boards.
- Made Update History scrollable.

### v1.4

- Added Update History so you can see what changed in each version.

### v1.3

- Separated tasks from events and added filters for both on the calendar.

### v1.2

- Added local link previews with titles, descriptions, and thumbnails.

### v1.1

- Added the moodboard for collecting images, notes, and links.

### v1.0

- Created the monthly planner. Add tasks by clicking a date or drag them from the task list onto the calendar.
<!-- END UPDATE HISTORY -->
