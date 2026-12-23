# bussola guide

Every command, option and setting, in detail. For a tour of what bussola does, with pictures, start from the [features](FEATURES.md). For the rules behind units, approvals and threads, see [design.md](design.md).

- [Install](#install) and [updates](#updates), including [updating from bussola](#updating-from-bussola)
- [Usage](#usage) and [shell completion](#shell-completion)
- [Reviewing](#reviewing) and [several reviews in tabs](#several-reviews-in-tabs)
- [Comparing code](#comparing-code)
- [Comments](#comments) and [writing comments](#writing-comments)
- [Code navigation](#code-navigation)
- [Reviewing GitHub pull requests](#reviewing-github-pull-requests) and [sending comments to GitHub](#sending-comments-to-github)
- [Opening bussola:// links](#opening-bussola-links)
- [Themes](#themes)
- [Configuration](#configuration)
- [AI providers](#ai-providers): [descriptions](#ai-descriptions), [impact rating](#ai-impact-rating), [AI review](#ai-review), [AI chat](#ai-chat), [provider, model and effort per feature](#ai-provider-model-and-effort-per-feature), [prompts](#ai-prompts), [what leaves your machine](#what-leaves-your-machine)
- [Data](#data)
- [Security](#security)

## Install

Requirements: Python 3.12+, git, and the [GitHub CLI](https://cli.github.com) (`gh`) for the GitHub features only.

```bash
uv tool install bussola
```

`pipx install bussola` works too. bussola is developed on macOS and tested on macOS and Linux. Windows is not tested yet.

To install from a clone instead, you also need Node.js 22.12+ to build the UI (`frontend/.nvmrc` pins 24):

```bash
npm --prefix frontend ci
npm --prefix frontend run build
uv tool install .
```

The UI build goes to `src/bussola/static/` and is packaged with the Python wheel, so rebuild it before reinstalling.

## Updates

bussola checks once a day whether a newer version is on [PyPI](https://pypi.org/project/bussola/), where releases are published. When there is one, a bar at the top of the page names it with an **Update now** button, and `bussola serve` prints the same line when it starts. **Read more** opens the release notes of every version since yours, **Update now** and the command to update from a terminal. **Dismiss** hides the bar until the next version, in that browser.

### Updating from bussola

**Update now** runs the update the way bussola was installed, in the background. Its output is under **Output** in the bar, closed by default:

| Installed with | bussola runs | |
|---|---|---|
| `uv tool install bussola` | `uv tool upgrade bussola` | needs `uv` on the `PATH` bussola was started with |
| `pipx install bussola` | `pipx upgrade bussola` | needs `pipx` on that `PATH` |
| `pip install bussola` in a virtual environment | `<that environment's python> -m pip install --upgrade bussola` | needs pip in that environment |
| a clone (`uv sync`, or `uv tool install .`) | nothing | the bar shows, in a box with a copy button, the commands to pull, rebuild the UI and reinstall from the clone |
| anything else (pip outside a virtual environment, a git or file link) | nothing | the bar says why and shows the command to run by hand |

A uv install pinned to one version, such as `uv tool install bussola==0.6.0`, is updated with `uv tool install bussola@latest` instead, since `uv tool upgrade` keeps the pin and so finds nothing to install. uv then forgets the pin, and also any `--with` or `--python` option given when bussola was installed.

When the update fails, the bar shows why, with the command's output, **Try again** and the command to run by hand. When it succeeds, bussola checks the version now installed and offers **Restart now**:

- **Restarting** asks first, then stops bussola gracefully and starts the new version in the same process, on the same port and with the same session token, so the page stays signed in. It takes a few seconds.
- **If an AI action is running** (a review, the chat, **Describe** or **Rate impact**), bussola says so and restarts only after **Restart anyway**, which cancels it.
- **Nothing is lost:** reviews, approvals and comments are in the database, which is not touched by the update, and the page is not reloaded, so what you are writing in a comment box stays there. Once the new version answers, the page refreshes its data and offers **Reload page** to load the new interface, warning you first if a comment box still has text in it.
- **One at a time:** a second update, from another tab or another `bussola serve` on the same machine, is refused while one is running. The command runs for at most 10 minutes.
- bussola restarts itself only when it was started with `bussola serve`. If it was not, restart it by hand.

Updating by hand works as before, for example:

```bash
uv tool upgrade bussola
```

Then restart `bussola serve`.

### The update check

- **When:** in the background, as soon as `bussola serve` starts and then every 24 hours while it runs. Startup never waits for it, and the request gives up after 3 seconds.
- **What is sent:** one HTTPS request to `https://pypi.org/pypi/bussola/json`, with no data about you, your repositories or your code. **Read more** loads the release notes from the GitHub releases of bussola (`https://api.github.com/repos/Spoki-App/bussola/releases`) only when you open it, once per version; if they cannot be loaded it links to the release page instead.
- **Cache:** the answer is kept in `update-check.json` in the [data directory](#data), so restarts within a day do not ask again. When PyPI cannot be reached or refuses the request, nothing is shown and bussola tries again an hour later.
- **Turning it off:** set `BUSSOLA_UPDATE_CHECK=0` (also `false`, `off` or `no`) in the environment `bussola serve` runs in, or add this to your user `config.toml` (see [AI providers](#ai-providers) for where it is):

  ```toml
  [updates]
  check = false
  ```

  Either takes effect at the next start. bussola also skips the check when `config.toml` cannot be read, and **Save** in the AI settings refuses to rewrite a file whose `[updates]` section has a mistake, naming it, so a mistake never turns the check back on. With the check off, no update bar is shown and bussola never runs an update.

## Usage

```bash
bussola serve
```

Run inside a repository to register it and open the browser. **Settings** (top right) opens a window with the categories on the left: **Pull requests** (**Open pull request**), **Repositories** (**Add repository**), **Appearance** (**Code font**), **Diff** (**Diff layout**, **Line wrap**, **Unit width**) and **AI** (**AI provider and features**, with the tabs **General**, **Describe**, **Rate impact**, **AI review** and **AI chat**). The search field at the top finds a setting by its name or description in every category and highlights the match; the arrow keys move between categories and Esc closes the window. To add other repositories, use **Browse...** under **Add repository**: it lists the git repositories found in your home folder (up to four levels deep, skipping hidden folders, `node_modules`, `Library` and similar), and its **Browse folders** tab lets you pick any other folder. You can also paste a path. Options: `--repo PATH`, `--host 127.0.0.1`, `--port 8765`, `--no-open`.

The printed link contains the session token. Opening it stores the token in a cookie for that browser, which keeps you signed in when you open bussola another way, such as from a bookmark or the [installed app](#installing-as-an-app). The token is kept in `session-token` in the [data folder](#data), so restarting bussola keeps you signed in; `bussola new-token` makes a new one, which signs every browser out once bussola restarts. If a window is signed out (after `bussola new-token`, after clearing cookies, or at another address: `127.0.0.1` and `localhost` sign in separately), a bar at the top says how to sign in again. If you opened bussola from a `bussola://` or `https://bussola.spoki.com/` link, open that link again: it signs the window in, and starts bussola if it is not running, with no terminal needed; on a review of a pull request the bar also has a link that opens it again. Otherwise open the printed link in that browser, or run `bussola open-link bussola://`, which opens bussola with a new link and starts it if it is not running. The bar goes away by itself once the browser is signed in.

```bash
bussola status feature/x --base develop
bussola refresh feature/x --fetch
```

`status` refreshes the review of a branch and prints the state of each changed unit. `refresh` records a new revision if any commit changed (`--fetch` runs `git fetch --prune` first). The base defaults to `base_branch` from `.bussola.toml`, then the first of `develop`, `main`, `master` that exists. An open review page picks up new revisions by itself.

## Shell completion

Tab completes commands, options, paths for `--repo` and, for the branch argument and `--base`, the local and remote branches of the repository in the current folder (or of `--repo`). Completion only reads refs with `git for-each-ref`: it never fetches, touches the network or starts the server, and outside a repository it offers no branches.

Run `bussola --install-completion` once in your shell to set it up (in PowerShell it also sets the execution policy of your user to `Unrestricted`, so you may prefer the line below), or add the line for your shell yourself (`bussola --show-completion` prints the script for the current shell):

| Shell | Add to | Line |
|---|---|---|
| bash | `~/.bashrc` | `eval "$(_BUSSOLA_COMPLETE=source_bash bussola)"` |
| zsh | `~/.zshrc`, after `compinit` | `eval "$(_BUSSOLA_COMPLETE=source_zsh bussola)"` |
| fish | `~/.config/fish/config.fish` | `_BUSSOLA_COMPLETE=source_fish bussola \| source` |
| PowerShell | `$PROFILE` | `$env:_BUSSOLA_COMPLETE = "source_powershell"; bussola \| Out-String \| Invoke-Expression; Remove-Item Env:_BUSSOLA_COMPLETE` |

Open a new shell afterwards.

## Reviewing

The review header has two actions:

- **Sync** (shortcut `r`) first fetches the branch from its remote (on a pull request review: the pull request's latest commits and comments from GitHub), then records any new commits as a new revision. Approvals of units that did not change are kept. If the remote or GitHub cannot be reached, it checks the local branch and says so. When the review is linked to a pull request, it then sends your unsent comments to GitHub (see below); the button shows how many are waiting, as in "Sync · 3 to send".
- **Mark as reviewed** remembers where you are. It approves and closes nothing; the **Since my last review** filter then shows only what changes after this point, and a unit that changes afterwards opens on the **Reviewed → current** diff, the changes since you marked it as reviewed, unless you approved it after that (switch to **Base → head** to see the whole change).

The unit filter (**All**, **To review**, **Since my last review**, **Changed since approval**) is kept in this browser, like the diff layout, so a reload or another review opens with the same choice. **Changed since approval** shows only the units you approved that changed afterwards, so you can check what the author edited after your approval without going through new units too. Units that were only moved or renamed with the same code stay approved and are not in it.

Image files changed in the review (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG) show the image before and after the change, with its size; SVG files also keep their text diff.

Diffs are syntax highlighted with the colors GitHub uses, by file extension (Python, TypeScript, JavaScript, Go, Java, Kotlin, Ruby, Rust, PHP, C/C++, C#, Swift, SQL, shell, YAML, JSON, HTML/XML, CSS, Markdown and others). The whole unit is highlighted at once, so strings and comments that span several lines keep their color even when part of them is collapsed. In a block of changed lines, each removed line is paired with the most similar added line of the block, and the words that changed between the two get a stronger background; when a name is renamed, only the part of it that changed is marked, such as `_` in `_refresh_balance` and `_credit` in `refresh_credit_balance`. Lines of the block with no counterpart, such as a new comment, are marked whole.

**Code font** in **Settings** sets the font and size used for code. It suggests the common coding fonts installed on your computer; in Chrome and Edge, **List all installed monospaced fonts** asks the browser for permission and lists every installed monospaced font. You can also type the name of any installed font. **Ligatures** turns ligatures on or off for fonts that have them (Fira Code, JetBrains Mono, Victor Mono and similar; SF Mono, Menlo and Monaco have none), and **Font features** turns on OpenType features such as stylistic sets (`ss01`, Monaspace's ligatures) or `zero`. The choice is kept in this browser.

**Diff layout** in **Settings** chooses how diffs are shown: **Split** puts the old code on the left and the new code on the right, **Unified** shows one column, and **Automatic** (the default) splits a unit only when it rewrites lines (a block of changes with both removed and added lines) and the window is at least as wide as the threshold (1400px unless you change it). New and deleted units stay in one column, and the choice is made again when the window is resized. The same switch sits at the top of the **Files** bar, under the unit filter and the search box, so all three stay at hand while you scroll; with the **Files** bar hidden they move above the units. The choice is kept in this browser.

Lines are matched ignoring spaces, so a line that only changed its indentation, such as code moved into a new `try` or loop, stays next to its old version in split view, and only the indentation it gained or lost is highlighted, at the start of the line so the marks line up. In a block that modifies lines, the lines added or removed with no counterpart, such as the new `try:` itself, are highlighted in full.

Long lines in the diff wrap by default. A wrapped line keeps the indentation of its first part and shows its line number only once, and clicking any part of it selects the whole line. Turn wrapping off with **Wrap long lines** under **Line wrap** in **Settings**, or with the wrap button that appears at the bottom right of an open unit when the mouse is over it; lines then stay on one row and the diff scrolls sideways. In split view each side scrolls sideways on its own, with a scroll bar under each side that stays at the bottom of the window, so the old and new lines stay side by side; a sideways swipe or Shift with the mouse wheel scrolls the side under the pointer. The choice is kept in this browser.

**Unit width** in **Settings** sets how wide the column of units is, in columns of code plus the line numbers, and every unit box fills the column: **Auto** (the default) uses the line length of the repository at the revision under review, so a line at the limit fits without wrapping; **80**, **100**, **120** and **160** are fixed sizes; **Full** takes all the width of the window. On a wide screen the review page grows past its usual width to fit the column, the **Files** bar and the side panel. Auto reads `max_line_length` from `.editorconfig` (the `[*]` section first, then the first section that sets one), then `line-length` from `.ruff.toml`, `ruff.toml`, `[tool.ruff]` (88, the Ruff default, when Ruff is set up without one) and `[tool.black]` in `pyproject.toml`, then the top-level Prettier `printWidth` from a `.prettierrc` file (JSON, YAML or TOML) or the `prettier` key of `package.json`, and uses 120 when none of them sets it. In split layout the width applies to each side, so the column is twice as wide. With **Automatic** layout on a wide window, it is twice as wide as soon as the review has a modified unit, which can show split, and it keeps that width while you scroll, also past new and deleted units shown in one column. The column never gets wider than the space next to the **Files** bar, so a narrow window never scrolls sideways. The **Width** button at the top of the **Files** bar, next to the diff layout, steps through the sizes, and its tooltip says where the Auto value comes from, such as "120, from pyproject.toml ruff". The choice is kept in this browser.

Units that still need review start open and the others closed. Approving a unit closes its card, and a card opens again when its unit needs review again (approval revoked, or new changes).

An open unit loads and draws its diff only when it comes near the screen, and puts it away again once it is a few screens off, keeping its height so the page does not jump; it keeps its diff while it has the focus, a selection, text you are writing or a link to it. A pull request with thousands of units opens as fast as a small one, and the browser's own find (Cmd/Ctrl+F) looks only in the diffs near the screen: use the box next to the unit filter to find a unit by name or path.

The approve button at the right of a unit's header is an icon, named in its tooltip: a check mark for **Approve**, a check mark with an arrow for **Approve under this name** (a renamed or moved unit) and a bin for **Confirm removal**. The buttons stay next to the unit's name, and the name gives way first: when the card is narrow the name is cut, the labels after it move to a second line when the name would get shorter than about 20 characters, and the text buttons, such as the diff mode and **Revoke lines**, wrap among themselves only when the name and its labels cannot get any narrower. The buttons move below the name only when even the shortest name and the buttons do not fit side by side, as on a phone. When **Describe** cannot start, the reason is shown under the header.

| State | Meaning |
|---|---|
| New | Not approved yet |
| Approved | You approved this exact content |
| Approved (moved) | You approved the same content under another name or path, which no longer exists |
| Changed since approval | You approved an earlier version; the diff shows approved to current by default, or reviewed to current when you pressed **Mark as reviewed** after approving |
| Partly approved | Some of the changed lines of a module or file are approved |
| Removed | The unit was deleted; approving it confirms the deletion |

Methods are shown inside their class's card. When only methods of a class changed, the class still gets a card, marked "no changes outside its methods", with nothing to approve.

In Go, each function, method and type is its own unit. A method is named after its receiver type (`Service.Run`, also for `*Service` and `Stack[T]`), and its card is shown under the card of that type when both are in the same file. Each type in a grouped `type ( ... )` block is a separate unit.

A unit's name starts with its module, muted: the dotted Python module (`bussola.review.anchoring.find_line`, without a leading `src/` or `__init__`), the file path without extension for TypeScript and JavaScript, and the package import path from `go.mod` for Go. Methods keep their class too (`shop.billing.invoices.InvoiceService.create`), with the module muted and the unit's own name in bold. A title too long for its card is cut at the start with an ellipsis, so the name stays visible; hover it to see it whole. The box next to the unit filters finds units by any part of their module, name or path.

A unit's own name does not count towards its content, so renaming a function with an unchanged body keeps the approval.

To approve part of a module or file, click a changed line in its diff (click it again to clear the selection), shift-click another to select the lines between them, or drag over the line numbers to select the lines covered (the page scrolls at the top and bottom edges), and press "Approve selection". An approved line needs review again if it or the line next to it changes.

To act on many units at once, tick the checkbox at the left of a unit's header, of a file's header or of a file or folder in the **Files** bar. It shows while the mouse is on the unit or on that row, and stays while it is ticked; on a touch screen it always shows. A file or folder selects all its units that the view shows; its checkbox is filled when all of them are selected and shows a dash when only some are, and a click then selects the rest. Shift-click a unit's checkbox to select or clear every unit between it and the last one you clicked. While units are selected, a bar at the bottom of the column says how many and offers:

- **Approve (n)** approves the selected units that still need review, in one step: new, changed and partly approved units, and removed units (which confirms their removal). Units already approved, or approved under another name, are left as they are; **Approve under this name** stays on the unit itself.
- **Revoke (n)** revokes your approvals of the selected units that are approved or partly approved, approved lines included, without opening their diffs. Approvals of other reviewers are never touched, and an approval of an earlier version of a unit that changed since is kept, so its diff still starts from it.
- **Clear selection** (or `Esc`).

The bar then says what was done. The selection only ever acts on the units the view shows: units hidden by the filter or the search box stay out of it. When a new revision is recorded, the selection is cleared, since its units may have changed, and the bar says so. **Approve file** in a file's header and the approve and revoke buttons of a unit work as before.

Keyboard: `j` / `k` next and previous unit, `n` next unit to review, `a` approve or revoke (or approve the selected lines; while units are selected, approve those units), `x` select or clear the focused unit, `Esc` clear the selection, `c` comment, `r` check for new commits, `t` show or hide the conversation panel (or close its wide window). Cmd/Ctrl+click a name to go to its definition or usages.

## Several reviews in tabs

Every review you open gets a tab in the top bar, so you can keep several pull requests open and move between them. The top bar stays at the top of the window while you scroll, so the tabs are always in reach. Click a tab to switch to it, × or a middle click to close it, and the arrow next to the tabs reopens the last closed one (up to ten are remembered). The **+** after the tabs opens the home page, like the logo, to open another review; the tabs stay as they are. `[` and `]` move to the previous and next tab. Closing the tab you are on moves to the tab on its right, or back to the home page after the last one. The list of tabs, only which reviews and their names, is kept in this browser, so it survives a reload and a restart of the app. Each window has its own tabs: a window opened from another one, such as with a Cmd or Ctrl click on a review, starts with only that review, and opening the app again brings back the tabs last changed in any window. To move a tab to another window, drag it onto the tab bar of that window: it goes where you drop it, and the window it left closes it without offering to reopen it. A window with no tabs shows its tab bar while a tab is dragged over it and takes the tab wherever you drop it. Dragging a tab along the bar of its own window changes its place. A tab also shows how far its review is, as a thin line along its bottom edge in the colors of the progress bar of the summary, a speech bubble when the review has open threads and two arrows when it needs a **Sync**, because comments wait to be sent or new commits were pushed to the pull request; hover an icon to read the details. When the pull request was merged or closed on GitHub, the tab shows it first among its icons: a purple merge icon for **merged**, a red closed icon for **closed**, and its progress line is dimmed. The badge next to the title of the review uses the same colors, and the window title starts with "Merged:" or "Closed:", so it also shows on a browser tab and on the tabs of the installed app. While the pull request is open, its tab and the title of its review show the result of its reviews on GitHub: a green check, **Approved**, or a red plus and minus, **Changes requested**. Without either, it has no decision yet, or still needs approvals its repository requires. Like the rest, it is as of the last sync. A merged pull request no longer shows new commits, and its tab is no longer checked on GitHub. The tab on screen follows its review as it changes; the other tabs are checked every three minutes while [auto-sync](#auto-sync) is on, also while the window is hidden, which for a pull request also brings in its comments from GitHub and its new commits, as the review page does. Tabs whose pull request bussola [listens to](#changes-announced-by-github) change within seconds and are checked every ten minutes.

Tabs can be kept together in groups, as in Chrome. Right-click a tab and choose **Add to new group**, then give the group a name and one of nine colors; the same menu adds a tab to a group that exists or takes it out with **Remove from group**. The group shows as a label before its tabs, which get a line in its color along their top edge; a group without a name shows a dot. Click the label to collapse the group to it and again to expand it: collapsing the group you are in moves to the nearest tab outside it, or to the home page when there is none, `[` and `]` skip collapsed groups, and opening a review of a collapsed group expands it. Right-click the label to change the name and the color, to **Ungroup** the tabs or to **Close group** with all its tabs. Drag a tab over the tabs of a group to put it in and beyond them to take it out, and drag the label to move the whole group, along the bar or to another window. Groups are kept with the tabs of the window, and a group goes away with its last tab.

A pull request in a [stack](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests-apis-and-webhooks) opens with its whole stack, since a stack is reviewed in order. However you open it (a link, the `bussola://` handler, the home page or the pull requests of a repository), bussola asks GitHub for the stack and opens every open pull request of it in its own tab, in stack order from the one closest to the base branch, all in one group named after that bottom pull request and given a free color. The tab you asked for is the one shown. Each tab of the stack starts with its place in it, such as `1/3`, `2/3` and `3/3`. Tabs already open are moved into the group in their place instead of being opened twice, and opening another pull request of the same stack later uses the same group. When the stack changes, the next sync of one of its tabs (on screen, or the three-minute check of the other tabs) follows it: merged and closed pull requests leave the count and their tabs move just before the group, a pull request added to the stack opens in its place, and the places are numbered again. A tab of the stack you closed stays closed until you open a pull request of the stack again, a tab you take out of the group (or **Ungroup**) loses its place and stays out, tabs you added to the group yourself stay in it, and a name you gave the group is kept. For example, with `feat: tokenize`, `feat: parse` and `feat: print` stacked on `main`, opening `feat: parse` shows the group **feat: tokenize** with the tabs `1/3 shop#51 feat: tokenize`, `2/3 shop#52 feat: parse` (shown) and `3/3 shop#53 feat: print`; once `feat: tokenize` is merged, the next sync turns them into `shop#51 feat: tokenize` before the group, then `1/2 shop#52 feat: parse` and `2/2 shop#53 feat: print`. Pull requests outside a stack open as before. This works with the tabs in the top bar, not with the tab strip of the installed app on ChromeOS described below.

A tab you come back to opens where you left it: on the same unit, at the same scroll position. Only the tab on screen keeps its review in memory. The two tabs used most recently before it keep their data loaded so switching back is immediate; the others drop theirs, and their data is loaded again when you come back, so many large pull requests in tabs do not add up in memory. Loads still running for a tab you leave are stopped.

In the installed app on ChromeOS, where Chrome shows the window's own tab strip, bussola uses that instead: a review opened from the home page opens in a new tab of the app window, the **+** button of the strip opens the home page, and the tab bar in the top bar is hidden. Each of those tabs runs on its own, so closing it frees all its memory. On macOS, Windows and Linux, Chrome does not show this tab strip yet, so the app uses the tabs in the top bar.

## Comparing code

Code moved or extracted elsewhere is found automatically: a block of removed lines and a block of added lines with nearly the same code, in the same file or in another one, are linked both ways. The unit the code left gets **moved to `validate`**, the unit it arrived in gets **moved from `checkout`**, and a click on either opens the two blocks side by side, with the changed words highlighted. Moves that kept the code as it was, apart from indentation and blank lines, are marked **identical**. Small blocks (fewer than three lines with some code on them) and trivial lines such as `}` or `else:` are left out, so short or common snippets do not show up as moves.

To compare any two pieces of code, select lines by their numbers in a unit, as for a comment, and choose **Compare with...**. A bar at the bottom shows the first range (the unit and its number of lines) and what to do next. Select a second range, in any unit or file of the review, and choose **Compare with selection** in the bar. To compare the first range with code from elsewhere instead, such as another branch, an editor or a web page, copy it and choose the clipboard button in the bar (**Compare with clipboard**): the copied code is shown on the left, moved to the indentation of the first range, and the browser may ask once to let the page read the clipboard. **Cancel** in the bar drops the first range.

## Comments

Click a line number to start a thread on that line. To comment on several lines, drag over their line numbers or shift-click another line number; the thread is sent to GitHub as a multi-line comment. Use "Comment on file" in a file header, or the conversation panel for comments on the whole review. Comments and pull request descriptions are rendered like on GitHub: GitHub Flavored Markdown (tables, task lists, line breaks), `> [!NOTE]` style alerts, safe HTML, highlighted code, mermaid diagrams, `owner/repo#123` links, and images attached on GitHub (downloaded through bussola with your `gh` login, since GitHub only serves them to signed-in users). Every comment box has **Write** and **Preview** tabs (Cmd/Ctrl+Shift+P switches between them) and a toolbar for headings, bold, italic, strikethrough, code, code blocks, quotes, links and lists; Cmd/Ctrl+B, I, K and E add bold, italic, a link and inline code. You can edit or delete your own comments, and delete a thread you started as long as nobody else replied to it (otherwise resolve it). As on GitHub, only line and file threads can be resolved and count as open; comments on the whole review are part of the conversation. Deleted threads disappear from bussola but stay on GitHub if they were already sent. When the code changes, a thread moves with its line. It follows a renamed unit, and becomes outdated, showing the original snippet, when its line is gone. A resolved thread folds into a small speech bubble with a check mark next to the line number of its line, with a count when several resolved threads share the line: click it to show them, with **Reopen**, and again to fold them. A thread you resolve while it is open in the code stays there, with any reply you started, until you fold it. A link to a resolved thread or to its lines shows it.

Under each thread, a single-line **Reply...** field with your initial stands in for the reply box, as on GitHub; click it to write a reply, and **Cancel** or Esc folds it back, keeping what you wrote for when you open it again. In the conversation panel, **All**, **General** and **Code** choose between comments on the whole review and comments tied to code: files, outdated threads, and **In the code**, a list of the threads shown next to their lines. Every comment on code shows a preview of the commented lines with a line of context, highlighted like the diff; **Show N more lines** expands it to the full snippet. A click on a thread of **In the code** scrolls to its unit, expands it and highlights the commented lines. An outdated thread has **Go to code**, which opens the unit it was in, or says the code is no longer in the diff when that unit left it. Resolved threads are hidden there until you tick **Show resolved**. Both choices are kept in the browser.

The conversation panel is a narrow column. To read long threads, code in comments or AI chat answers with more room, use the expand button next to **Hide** in its header: the same panel opens in a wide window at full height in the middle of the page. Esc, **Close** or a click outside it bring it back to the column. Nothing is reloaded on the way: the tab, the filters, expanded threads, a reply or chat message you are writing and selected text stay as they were, and the thread at the top of the panel stays at the top. While the window is open the keyboard stays inside it and the review shortcuts do not act on the page behind it; `t` closes it, and Esc in a text field does not, so it can still fold a reply. A link from the AI chat or a thread to code in the review closes the window, so the code shows.

### Writing comments

Next to **Write** and **Preview**, every comment box (new thread, reply, file comment, comment on the whole review and editing) has a **Rich text** tab that shows the formatting while you type, with buttons for bold, italic, strikethrough, quotes and lists; code blocks, mermaid diagrams, raw HTML and reference links show as their Markdown source and are kept exactly as written. The comment is always stored and sent as GitHub Flavored Markdown, and switching back to **Write** without changes gives back exactly the text you started from. A comment whose Markdown rich text could not keep as it is stays in **Write**, with a note. Whether you write in **Write** or **Rich text** is kept in the browser, and Cmd/Ctrl+Shift+P goes from the preview back to it. Review shortcuts stay off while you type in either mode.

Typing `@` suggests people to mention: in a pull request review, its author, requested reviewers, reviewers and commenters, then the repository collaborators (the users who can be assigned); in a branch review of a GitHub repository, its collaborators. The list is filtered as you type, the arrow keys move through it, Enter or Tab picks a name and Esc closes it. It is fetched once per review with your `gh` login, and branches without a GitHub remote show no list.

Images can be pasted, dropped on the comment box or picked with **Attach image**: PNG, JPEG, GIF or WebP, up to 10 MB. The comment shows `![Uploading name.png...]()` until the image is stored, then a Markdown image link.

**Where images are stored.** GitHub has no documented API, and `gh` no command, to upload images to a comment, so bussola does not upload them anywhere: each image is saved under `attachments` in the [data directory](#data), named by the SHA-256 of its content, and served by bussola at `/api/attachments/<name>` to the browser on your machine. The image never leaves your machine. When **Sync** sends a comment to GitHub, each attached image is replaced by the text `*(image kept in bussola: name.png)*`, because the local link would not work there; to show an image on GitHub, add it to the comment on GitHub. Images linked from elsewhere, such as images already attached on GitHub, are sent unchanged.

## Code navigation

Cmd+click (Ctrl+click on Linux and Windows) a name in a diff to navigate, as in IntelliJ, in Python, TypeScript/TSX, JavaScript and Go files:

- On a call or any other use of a name, bussola looks for its definition. On the name of a function, method, class or module level variable where it is defined, it lists its usages.
- When there is exactly one result, it opens directly: if it is part of the review the page scrolls to that unit and highlights the line, otherwise the file opens in a window as described below.
- Otherwise a list opens next to the pointer: definitions first, then usages grouped by file, each with its line, the function, method or class it is in (or **module level**) and a preview, and results inside the review marked **in review**. Use the arrow keys, Enter and Esc.
- A result inside the review always goes to its unit, also when the unit is hidden by **To review**, **Since my last review**, **Changed since approval**, the search or the impact filter, even while the list of that filter is still loading: the page then shows all units again, as a link does, expands the unit and scrolls to it.
- A result outside the review opens the file at the reviewed commit in a window, highlighted and scrolled to the line, with a link to the file on GitHub when the branch has a GitHub remote. Cmd/Ctrl+click works there too, and **Back** returns along the chain.
- On a name imported from a framework or library outside the repository (Django, React, the Go standard library and so on), the same popup shows its documentation instead. First the full name, the signature and the docstring or doc comment, as Markdown: from the language server when one is installed, otherwise read from the installed source of the library without running it. Then the package and its version when known, a **Documentation** link to the page of that function, class or method when one can be built (docs.python.org, nodejs.org, pkg.go.dev, react.dev, the Django, FastAPI, Flask, Requests, NumPy, pandas, lodash and Express references, or a search of the package's Read the Docs site), and a separate **Package home** link to the package documentation, homepage, PyPI or npm. When the package is installed in the repository (`.venv` or `venv`, `node_modules`) or in the Go module cache or `GOROOT`, **Open source** shows the file of the definition in the window, read only. A name without a docstring still shows its signature, and when nothing is found the popup says so. Doc text is rendered without scripts and without loading images.
- While Cmd (Ctrl) is held, the name under the pointer is underlined, with a pointer cursor, when it has somewhere to go. Keywords, strings, comments, punctuation and names with no result are never underlined.

A plain click on a name highlights every occurrence of it in the same unit, on both sides of the diff, to see where it is read or written. Other units and files are left alone. Click another name to move the highlight, and click elsewhere or press Esc to clear it.

Results come from an index of the repository at the reviewed commit, built with tree-sitter in the background when the review opens and kept per commit. It matches names, so it needs nothing installed but can list unrelated functions with the same name. On a definition, the list starts with the **Other definitions with the same name**: functions, classes and other names defined at the top level of a file, not methods or names inside a function. In the files that define one of them, usages by name keep only the qualified ones, such as `module.name`, since there the plain name means their own definition, unless the file imports the name. When a language server is on your `PATH`, its precise answers are used instead: `basedpyright-langserver` or `pyright-langserver` for Python, `typescript-language-server` for TypeScript and JavaScript, `gopls` for Go. It runs on a copy of the reviewed commit, never on your working tree. If the server finds nothing, fails or takes more than five seconds, the index answers instead. The list says which one answered: **As a symbol** when the language server found it, **By name** when the index matched the name, with the reason (no language server installed, or no answer from it). The first time you navigate in a language without a server, a note shows the command that installs one; it is shown once.

## Reviewing GitHub pull requests

For a repository with a GitHub remote, **Pull requests** on its card lists the open pull requests (read with the GitHub CLI, see below), each with its number of comments and how many review threads are still unresolved on GitHub. The list of reviews shows the same for bussola's own threads.

- **Open pull request** in **Settings** takes a GitHub pull request link (`https://github.com/<owner>/<repository>/pull/<number>`, with or without `/files` or an anchor). bussola looks for a repository you added whose remote points to that GitHub repository; if there is none, it scans your home folder as **Browse** does, adds the first clone it finds and uses it. Then it opens the pull request review as **Review** below does. You can also open `http://127.0.0.1:<port>/github.com/<owner>/<repository>/pull/<number>` directly: replace `https://` in a GitHub link with the bussola address.
- **Review** downloads the pull request's code with `git fetch` into `refs/bussola/pull/<number>`, so your branches are not touched. It then starts a review against the pull request's base branch, already linked to the pull request. If GitHub has no pull request ref for it, bussola fetches the pull request's branch instead; for a pull request from a fork it asks you to push a new commit to the branch and retry.
- **Sync reviews** fetches the latest commits of every pull request you are reviewing in that repository and records new revisions. Pull requests that were closed or merged are marked as such. A review of a branch that you linked to a pull request is refreshed the same way its own **Sync** does it: the branch is fetched and the pull request comments are imported.
- **Sync all** at the top of the home page runs **Sync reviews** for every repository at once, so pull requests merged or closed since you started reviewing them are marked everywhere in one go. Repositories without a pull request review are skipped, and a repository that cannot be synced (moved or without a GitHub remote) is listed with its error while the others are still synced.
- The filter above the repositories (**Open**, **Merged**, **Closed**, **All**) shows open pull requests and branch reviews by default; reviews of merged or closed pull requests are hidden until you pick another filter. Each repository says how many reviews the filter hides, and the choice is kept in this browser.
- On a pull request review, **Sync** does the same for that one pull request.
- The pull request's description is shown under the review header (collapsible, long ones are cut short until you click **Show all**) and is updated at every sync.
- Comments already on GitHub are brought into the review each time: line comments become threads on the same lines (or on the file when the line is outdated, with an **Outdated** mark as on GitHub, or outside the changed units), conversation comments and review summaries become review comments (which, like on GitHub, cannot be resolved), and resolved threads stay resolved. Your own GitHub comments show as yours, and replying in bussola to an imported thread sends the reply to GitHub. Comments that came from GitHub link back to it.
- While a pull request review is open, bussola syncs its comments with GitHub every 3 minutes, and again when you come back to the page. New comments and replies are added, comments edited on GitHub are updated (unless you edited them in bussola and have not sent the edit yet), and threads resolved or reopened on GitHub follow. The header says when the last sync happened, and when new commits were pushed, which [auto-sync](#auto-sync) then brings in. Comments deleted on GitHub are deleted in bussola too, and a thread with no comment left disappears; replies you wrote in bussola and have not sent yet stay. Pull requests with hundreds of comments, reviews or threads are read in full the first time; later syncs ask GitHub only for what changed since the previous one, with a full read once an hour and after you send comments, which also catches edits to review summaries.
- When new commits were pushed and you have comments not sent yet, the header also offers **Get new commits without sending**: it records the new revision and brings in the comments of GitHub like **Sync**, and keeps your comments unsent, so you can look at the new code first and [check with AI](#check-comments-not-sent-yet) whether they still apply.
- Resolving or reopening a thread that is also on GitHub does the same on GitHub. If GitHub refuses (for example, you lack write access), the thread stays as it was and the error is shown.
- **Merge** on an open pull request review opens a dialog that merges it on GitHub, as GitHub's merge button does: **Create a merge commit**, **Squash and merge** or **Rebase and merge**, only those the repository allows, starting from the method GitHub selects for you. For a merge commit or a squash, the commit title and message are prefilled like on GitHub and can be edited. **Delete the branch after merging** deletes the head branch, unless the repository already deletes merged branches. When merging is blocked (a draft, conflicts, a branch out of date, a review required or requested changes, failing or pending checks, or commits pushed since the reviewed revision, which **Sync** brings into the review first) the reasons are listed and the button stays off, and if GitHub refuses the merge its reason is shown in the dialog. **Cancel** closes it without merging. After a merge the dialog closes, the header says the pull request was merged, and its state and comments are refreshed. A pull request in a [stack](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests-apis-and-webhooks) merges the same way: the dialog notes that merging it also merges the open pull requests below it in the stack, and bussola waits up to a minute and a half while GitHub merges them in the background. If GitHub only adds it to the merge queue, the header says so and the branch is kept until the queue merges it; if GitHub is still merging when bussola stops waiting, the dialog says so and a **Sync** later shows the result.

### Changes announced by GitHub

While a pull request is open in a tab, or on the page where bussola shows no tabs of its own, bussola also listens for its events with `gh event listen`: new commits, submitted reviews (GitHub counts a single comment on a line, or a reply to one, as a review) and the pull request being merged, closed, reopened or changed to or from a draft. When one arrives, bussola syncs the comments and updates the tab and the page within a few seconds. New commits are then brought in by [auto-sync](#auto-sync), on the review you are looking at and on the other tabs.

There is nothing to turn on in bussola besides [auto-sync](#auto-sync), which is on by default and stops the listening when turned off, but the command is a preview: it needs `gh` 2.105 or later and an account [enabled by GitHub](https://docs.github.com/integrations/how-tos/using-github-event-streams). Without it, or while the connection is down, bussola keeps syncing every 3 minutes. GitHub sends no event for comments in the general conversation, edited or deleted comments and resolved threads, so these still arrive with the periodic sync.

bussola runs one `gh` process for each pull request it listens to, at most eight, starting from the reviews created last, and serves at most three windows at a time; other tabs and windows use the periodic sync. The processes stop a few seconds after the tab or the window is closed, and with the server. Each one leaves on your GitHub account an event subscription that expires by itself within 24 hours; `gh event subscription list` shows them.

bussola contacts GitHub only when you press one of these buttons, or for [auto-sync](#auto-sync) and the events while a pull request review is open.

### Auto-sync

**Auto-sync** is on by default. The **Auto-sync on** switch next to **Sync**, at the top of each pull request review, shows its state and turns it off or on for that pull request only. A tab whose pull request has it off shows a pause icon, and the menu of a tab (right-click) turns it off or on too. **Auto-sync** in **Settings** under **Pull requests** is the choice for all the pull requests you did not set one by one.

While it is on and the review is open in a window, it keeps the review up to date by itself:

- The comments are synced with GitHub every 3 minutes, also while the window is hidden, and when you come back to the page, and the [changes announced by GitHub](#changes-announced-by-github) are followed, as described above.
- When new commits are pushed to an open pull request, it brings them in as **Get new commits without sending** does: it fetches them into `refs/bussola/pull/<number>`, records the new revision and imports the comments of GitHub. It never sends your comments and never marks files as viewed on GitHub: that is left to **Sync**. The header then says which revision was recorded and how many of your comments still wait for **Sync**.
- The other tabs get their new commits too, one tab at a time, so a review is already up to date when you open it. A tab shows that it needs a **Sync** until its commits are in; if they cannot be brought in, it keeps the mark and bussola tries again at the next check, or when you open the tab.

It waits, and goes on by itself afterwards:

- while you write a comment or a reply, edit one, have lines picked for a new comment or a range kept for **Compare with...**, or have a dialog open, such as **Submit review**, **Merge** or a comparison; the header says it is waiting;
- while **Sync** or **Get new commits without sending** is running, which brings the commits in anyway.

It stops for a pull request that was merged or closed. When the new commits cannot be brought in (GitHub or the remote cannot be reached, or a rate limit), the header says why and it tries again after a minute, then two, four and so on up to thirty minutes. When the same review is open in several windows, only one of them brings the commits in and the others follow it, and all of them wait while you write a comment in one.

Turned off for a pull request, bussola contacts GitHub for it only when you press **Sync** or **Get new commits without sending**: no periodic sync, no listening for the events of GitHub, and no checks of its tab while it is not on screen. The header says so, and offers **Get new commits without sending** when you have comments not sent yet. Other pull requests are not affected. The choices are kept in this browser and apply to all its windows at once. A pull request you set the same way as **Settings** follows **Settings** again from then on.

### Sending comments to GitHub

**Sync** sends the comments you have not sent yet as one pull request review. A pull request review is already linked; for a branch review with unsent comments, Sync offers the open pull requests of that branch (or a PR number) and sends once you pick one. It uses the [GitHub CLI](https://cli.github.com), so run `gh auth login` once; bussola never stores a token.

- Lines inside the pull request diff become review comments on that line.
- Other lines, outdated threads and file threads become file comments that quote the line.
- Review threads go into the review body.
- Images attached in bussola stay on your machine and are replaced by a short note; see [Writing comments](#writing-comments).
- Comments added by the [AI review](#ai-review) end with a line saying they were generated by the bussola AI review, with the provider and model.
- Later replies and edits are sent as replies and edits of the published comments. Deleting a thread locally does not change GitHub; resolving or reopening one that is on GitHub does.
- Sending is blocked while the pull request head differs from the reviewed commit, because line numbers would not match.
- A review with many comments goes out in parts of 20 comments, paced at a slightly irregular rhythm to stay within the rate limits of GitHub, so it can take a few minutes. If GitHub still asks to slow down, bussola waits and tries again; if it has to wait longer, it stops, keeps the comments not sent yet, and says how many are left and when to try again. Comments already sent are never sent twice.
- When GitHub fails without a clear answer, bussola checks if your review is on the pull request. If it is, it counts as sent; if not, the error says so and you can send it again.

**Submit review** on a pull request review finishes it like GitHub's "Finish your review": write a summary in the same editor as comments (**Write**, **Preview** and **Rich text**, the formatting toolbar and its shortcuts) and choose **Comment**, **Approve** or **Request changes**. When an AI review finished after your last review on the pull request, the summary starts with the verdict and summary from **Details** of the latest one that reviewed units, ready to edit or clear; a summary you already wrote is never replaced, and a cleared one is not filled again for the same AI review. If AI review comments added since your last review are still open, **Request changes** is selected when the dialog opens; you can still pick another type. Your unsent comments go into the same review, so it holds everything you wrote in bussola. **Request changes** needs a summary, and **Comment** needs one when there are no unsent comments; **Approve** can be empty. On your own pull request only **Comment** is possible, as on GitHub. If GitHub refuses the review (for example, missing permissions, or new commits on the pull request), the error is shown, the dialog stays open with your summary, and your comments stay unsent. After submitting, bussola runs **Sync** and then **Mark as reviewed** for you, so the review moves to the latest commits and comments and **Since my last review** starts from this point; comments sent with the review are not sent again. The review header says what was submitted, with a link to it, and that it was synced and marked as reviewed. If one of the two steps fails (for **Sync**, also when the branch could not be fetched and only the local branch was checked), the review stays submitted and the header says which step failed: press **Sync** (and then **Mark as reviewed**) or **Mark as reviewed** to try again.

Approvals stay local, but **Sync** ticks "Viewed" on GitHub for every file whose changes you have all approved. Files approved only in part, or changed since you approved them, are left alone, and files you marked by hand are never unmarked. If the pull request gets new commits while files are being marked, the marks are undone and Sync asks you to run it again. A file that cannot be marked is listed as an error after the sync; the rest of the sync still goes through.

## Opening bussola:// links

Register the `bussola://` URL scheme once, so links in GitHub, Slack or a terminal open straight in bussola:

```bash
bussola install-handler
```

| Link | Opens |
|---|---|
| `bussola://` | the home page |
| `bussola://review?repo=<owner>/<name>&pr=<number>` | the review of that pull request, started if there is none yet |
| `bussola://review?repo=<owner>/<name>&pr=<number>&path=src/app.py&line=42` | the same review, scrolled to that line, which stays highlighted |
| `bussola://review?repo=<owner>/<name>&pr=<number>&thread=<id>` | the same review, scrolled to that thread (`comment=<GitHub comment id>` works too) |
| `bussola://github.com/<owner>/<name>/pull/<number>` | a GitHub pull request link with `https` replaced by `bussola`; `/files` and other pages of the pull request work too, and a comment anchor (`#discussion_r<id>` or `#r<id>`) scrolls to the imported thread |
| `bussola://reviews/<id>` | the review with that id in bussola, as at `/reviews/<id>`, keeping the `path`, `line`, `thread`, `comment` and `code` parameters and the anchor (such as `#unit-7`) the review page had; the **Start bussola** button of the [installed app](#installing-as-an-app) uses it |

Where `bussola://` links are not clickable, such as in some chat apps and Markdown renderers, share them through `https://bussola.spoki.com/`: put it in place of `https://` in a GitHub pull request link, or in place of `bussola://` in a bussola link. `https://bussola.spoki.com/github.com/<owner>/<name>/pull/<number>` opens `bussola://github.com/<owner>/<name>/pull/<number>`, keeping the query and the anchor. The page only rewrites the address in your browser and sends nothing to a server. When bussola takes the focus, the page closes its own tab; browsers allow this only in some cases, such as a tab just opened from a link, and otherwise the page says bussola is open and you can close the tab. If the page keeps the focus, after a moment it shows a link to the pull request on GitHub and to the install steps, in case bussola did not open.

In a pull request review, bussola copies these links for you: **Copy bussola link** next to **View on GitHub** for the review, the link icon after a unit's name for its first line, the link icon in a thread's header for the thread, and the link icon that appears next to the new line number when you hover a line for that line (removed lines have none).

If bussola is not running, the link starts `bussola serve --no-open` in the background on `127.0.0.1:8765`, waits for it, then opens the browser. Each running `bussola serve` writes its address and session token to a file in `servers/` in the data folder (readable only by you) once it is listening, so links can find it; a link prefers the server on port 8765. A server started by a link does not add your home folder as a repository. The repository is found as **Open pull request** finds it; if there is no local clone, the home page asks you to clone it and add its folder (**Browse...** starts filtered on its name), and the pull request opens once you add it (or the prompt says the folder is not a clone of it). If GitHub cannot be reached, a link to a pull request you are already reviewing opens that review as it is. `bussola open-link '<link>'` does the same from a terminal. A link that cannot be opened (not a valid link, or the server did not start) is recorded in `open-link.log` in the data folder, since the operating system shows no output. With bussola installed as an app in Chrome and a window of it already open, a link brings that window to the front and opens the pull request in a new tab of it, instead of opening another window. Chrome reads this from the app's manifest, so an app installed before this version picks it up after Chrome refreshes the app, at the latest once all its windows have been closed and it is opened again.

- **macOS:** builds `~/Applications/bussola.app`, a small AppleScript app that declares the scheme, and registers it with Launch Services. It keeps the `PATH` of the shell that ran `install-handler`, so a server it starts finds `gh` and `git`. Opening the app itself opens bussola.
- **Linux:** writes `bussola-url-handler.desktop` to `~/.local/share/applications` (or `$XDG_DATA_HOME/applications`) and makes it the default for `x-scheme-handler/bussola` with `xdg-mime`. Like on macOS, it keeps the `PATH` of the shell that ran `install-handler`.
- **Windows:** writes the `HKCU\Software\Classes\bussola` registry keys for the current user.

The handler runs the Python that ran `install-handler`, and keeps the `BUSSOLA_DATA_DIR` it was run with, so run it again after reinstalling bussola somewhere else or moving your data. `bussola uninstall-handler` removes the registration, and on Linux also the `x-scheme-handler/bussola` default that `xdg-mime` wrote to `mimeapps.list`.

## Installing as an app

In Chrome, Edge and other Chromium browsers, bussola can be installed as an app that opens in its own window, with its own icon in the dock or taskbar and a title bar in the colors of your theme: open bussola, then choose **Install bussola** from the install icon in the address bar or from the browser menu. Opening the app opens the home page.

- **Address:** the app belongs to the address it was installed from, port included. Install it from `http://127.0.0.1:8765`, the address `bussola serve` and `bussola://` links use by default. A server on another port (`--port`) works the same way, but is a separate app.
- **Session token:** the app shares the session cookie with the browser, which keeps it for 30 days from the last time you opened bussola, across browser and server restarts. If the app says it is signed out, open the pull request link you came from again (or any `bussola://` link), the link printed by `bussola serve`, or run `bussola open-link bussola://`; a link opened while the app is open signs it in too.
- **Server not running:** the app shows a **Start bussola** button, which opens the `bussola://` link of the page you were on (the pull request or the review, with the file, line, thread or unit you had open, or else the home page), so bussola starts and opens it again. The button needs `bussola install-handler` once, and is not shown for a server on another port (`--port`), since links start bussola on port 8765. Below it the app says how else to start it: open the pull request link again, or run `bussola serve` in a terminal. It reloads by itself once bussola is running.
- **Tabs:** see [several reviews in tabs](#several-reviews-in-tabs). The app asks Chrome for a window with its own tab strip, which Chrome offers on ChromeOS; elsewhere the app window has a single page and bussola shows its own tabs.
- **Links:** on macOS, with the app installed in Chrome, `bussola://` links, `https://bussola.spoki.com/` links and the page `bussola serve` opens at start open in a window of the app: bussola looks for the app Chrome installed for the address of the server and asks Chrome to open the link in it. Without the app for that address, on Linux and Windows, and with other Chromium browsers, they open in a tab. Links clicked inside Chrome to an address of the app open in the app on Chrome 139 and later, unless you turned this off in the app settings. GitHub links in the app still open in your browser.

## Themes

**Theme** under **Appearance** in **Settings** chooses the colors: **System** (the default) follows the light or dark setting of your computer, **Light** and **Dark** are bussola's own palettes, and you can import any VS Code color theme. Pick the `.json` file inside the theme extension (usually in its `themes` folder; comments and trailing commas are fine). Importing a `.vsix` package is not supported yet. The theme `type` (`light` or `dark`) chooses the palette that fills in the colors the theme does not set; without a `type` the background decides. Themes that take their colors from another file with `include` are not followed: bussola says so and uses its own palette for those colors, so import the file they include instead.

Themes installed in VS Code, VS Code Insiders, Cursor, Windsurf or VSCodium show up in the same list, grouped by editor, with no import step: bussola reads the extensions folder of each editor (`~/.vscode/extensions`, `~/.cursor/extensions` and so on, the same folders on Windows under your user folder) and the themes that come with the editor itself, such as Dark+ and Light+, when the editor is installed in its usual place. Only the latest version of each extension is listed. Choosing one reads its colors at that moment, following `include` within the extension, and keeps a copy in the browser, so it keeps working if the editor is closed; choosing it again picks up changes to the theme. bussola only reads these folders, and only the theme files the extensions declare.

**Theme colors** lists every color of the current theme by area (text and background, borders, accents and states, diff, syntax) with a color picker and a hex field. Changes show at once, also in a small preview, and are kept on top of the theme: **Reset** next to a color, or **Reset all colors**, goes back to the theme's own colors. A warning appears when text on the background falls below the WCAG AA contrast of 4.5:1. **Export as VS Code theme** saves the current colors, your changes included, as a VS Code color theme `.json` that bussola or VS Code can import.

Only colors are read from an imported file: hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) and `rgb()` / `rgba()` values. Anything else, such as names, fonts or font styles, is ignored, so a theme cannot add CSS or scripts. Themes and changes are kept in this browser's local storage and never sent anywhere.

Each bussola color takes the first VS Code color listed for it that the theme sets. Syntax colors look up each TextMate scope listed, in order, among the theme's `tokenColors`, with prefix matching like VS Code: a rule for `keyword` colors `keyword.control`, and the most specific rule wins (the later one on a tie). The table lives in [`frontend/src/settings/themeMapping.ts`](../frontend/src/settings/themeMapping.ts).

| Color | Variable | VS Code colors or TextMate scopes |
| --- | --- | --- |
| Text | `--text` | `editor.foreground`, `foreground` |
| Secondary text | `--muted` | `descriptionForeground`, `tab.inactiveForeground` |
| Faint text | `--faint` | `editorLineNumber.foreground`, `disabledForeground` |
| Background | `--bg` | `editor.background` |
| Panel background | `--bg-subtle` | `sideBar.background`, `editorWidget.background` |
| Sunken background | `--bg-sunken` | `editorGroupHeader.tabsBackground`, `input.background` |
| Border | `--border` | `panel.border`, `editorGroup.border`, `sideBar.border` |
| Strong border | `--border-strong` | `input.border`, `editorWidget.border`, `contrastBorder` |
| Focus ring | `--focus` | `focusBorder` |
| Accent and links | `--accent` | `textLink.foreground`, `button.background`, `badge.background` |
| Text on accent | `--accent-text` | `button.foreground`, `badge.foreground` |
| Approved and success | `--sea` | `gitDecoration.addedResourceForeground`, `terminal.ansiGreen` |
| Approved, moved | `--sea-soft` | `editorGutter.addedBackground` |
| Changed and warning | `--amber` | `editorWarning.foreground`, `list.warningForeground` |
| Partly approved | `--amber-soft` | `editorGutter.modifiedBackground` |
| Removed and error | `--danger` | `editorError.foreground`, `errorForeground` |
| Progress track | `--track` | `scrollbarSlider.background` |
| Added line | `--diff-insert` | `diffEditor.insertedLineBackground` |
| Removed line | `--diff-delete` | `diffEditor.removedLineBackground` |
| Added words | `--diff-insert-word` | `diffEditor.insertedTextBackground` |
| Removed words | `--diff-delete-word` | `diffEditor.removedTextBackground` |
| Added line number | `--diff-insert-gutter` | `diffEditorGutter.insertedLineBackground` |
| Removed line number | `--diff-delete-gutter` | `diffEditorGutter.removedLineBackground` |
| Highlighted line | `--diff-selected` | `editor.lineHighlightBackground`, `editor.rangeHighlightBackground` |
| Selected text | `--diff-selection` | `editor.selectionBackground` |
| Keywords | `--hl-keyword` | `keyword.control`, `storage.type` |
| Strings | `--hl-string` | `string.quoted.double` |
| Functions and types | `--hl-title` | `entity.name.function`, `support.function`, `entity.name.type` |
| Numbers and constants | `--hl-constant` | `constant.numeric`, `constant.language` |
| Tags and attributes | `--hl-tag` | `entity.name.tag`, `entity.other.attribute-name` |
| Properties and parameters | `--hl-property` | `variable.other.property`, `support.type.property-name`, `variable.parameter` |
| Comments | `--hl-comment` | `comment.line`, `comment.block` |
| Inserted text | `--hl-addition` | `markup.inserted` |
| Deleted text | `--hl-deletion` | `markup.deleted` |

Tinted backgrounds follow the color they belong to when the theme or your changes set it: the backgrounds of success, warning, error and info states, approved rows, the highlighted line number, and comments (from **Secondary text** when the theme has no comment color).

## Configuration

Optional `.bussola.toml` at the repository root:

```toml
base_branch = "develop"
file_level = ["**/migrations/*.py", "*.lock", "package-lock.json", "pnpm-lock.yaml", "*.min.js"]
ignore = ["vendor/**", "docs/**"]
review_rules = true
```

- `file_level`: globs reviewed as whole files instead of being parsed. Setting it replaces the defaults shown above.
- `ignore`: globs left out of the review entirely.
- `review_rules`: whether the AI review follows the repository's own review rules (see [AI review](#ai-review)). On by default; `false` turns it off.
- Glob matching: a pattern without `/` matches the file name at any depth, `**/` matches any number of directories, and `*` stays within one directory.

## AI providers

AI features are optional and off until you choose a provider. With a provider you get [AI descriptions](#ai-descriptions), the [AI impact rating](#ai-impact-rating), the [AI review](#ai-review) of a pull request and the [AI chat](#ai-chat), and every AI action follows the rules below. bussola talks to one of three providers, set in the `[ai]` section of your user configuration, `config.toml` in `platformdirs.user_config_dir("bussola")` (on macOS `~/Library/Application Support/bussola/config.toml`, on Linux `~/.config/bussola/config.toml`; set `BUSSOLA_CONFIG_DIR` to use another directory). Choose the provider in the **General** tab of **AI provider and features** under **AI** in **Settings**: pick Claude Code, the Anthropic API or an OpenAI-compatible endpoint, fill in the endpoint and key variable it asks for, pick the model from the list the provider offers, and **Save** writes the `[ai]` section of `config.toml` for you, taking effect at once. You can also edit the file by hand; saving from **Settings** rewrites it, so comments in it are not kept. The panel then shows the active provider and model and a **Test connection** button that sends a short fixed prompt and no code. When the provider cannot be used, for example because `claude` is missing or too old or the key variable is not set, the AI buttons stay disabled with a **!** next to them: point at the button or click the **!** to read why and what to do.

**Claude Code CLI** runs the `claude` command already installed and signed in on your machine, so bussola needs no key:

```toml
[ai]
provider = "claude-code"
model = "claude-opus-5-5"  # optional, the command's default otherwise
```

bussola runs `claude -p` with JSON output, no tools, no saved session, safe mode (no hooks, plugins, skills or MCP servers from your Claude Code setup) and an empty temporary folder, so it cannot read or change your files. It needs a version of Claude Code that has `--safe-mode`; **Settings** and the AI buttons tell you when yours is too old. `claude` signs in as it does when you run it yourself: with your Claude account, or with `ANTHROPIC_API_KEY` if that is set in the environment bussola runs in. bussola's own `BUSSOLA_*` variables, such as the session token, are not passed to it.

**Anthropic API** reads the key from the `ANTHROPIC_API_KEY` environment variable. `endpoint` defaults to `https://api.anthropic.com`; if you set it (for a gateway), give the base address without `/v1`:

```toml
[ai]
provider = "anthropic"
model = "claude-opus-5-5"  # the default
```

**OpenAI-compatible endpoint** covers Ollama, LM Studio, vLLM and similar local servers, and hosted services with the same API. The key is optional: set `api_key_env` to the environment variable that holds it, and bussola sends it as a bearer token. The answer length is capped with `max_completion_tokens`; servers that do not know it ignore it:

```toml
[ai]
provider = "openai-compatible"
endpoint = "http://localhost:11434/v1"  # Ollama; LM Studio uses http://localhost:1234/v1
model = "qwen2.5-coder"
```

Other options: `timeout` (seconds per request, default 600, at most 3600) and `api_key_env` (the name of the environment variable that holds the key, for example `api_key_env = "WORK_ANTHROPIC_KEY"`; the Anthropic API defaults to `ANTHROPIC_API_KEY`). Claude Code ignores `endpoint`. `max_tokens` sets the answer budget for the Anthropic API and OpenAI-compatible endpoints (default 16000), for example `max_tokens = 4000` for a local model with a small context window or more for long answers. `max_code_characters` caps the code sent in one **AI review** or **Rate impact** call (**Code per call** in **Settings**): without it the whole pull request goes in one call with Claude Code and the Anthropic API, whose models read up to a million tokens, and in calls of 100,000 characters with an OpenAI-compatible endpoint; set it for a model with a smaller context, and a larger pull request is split into several calls. Busy answers (HTTP 429 and 5xx) are retried twice, after the delay the server asks for, as long as that fits in the timeout. Requests to `localhost` and other loopback addresses never go through an HTTP proxy, and **Test connection** waits at most two minutes.

Keys are read only from environment variables. bussola never writes them to the database or to a configuration file, and `api_key` is not an accepted option.

Only your own configuration chooses the provider, model and endpoint. A repository can only turn AI off, with `provider = "none"` in the `[ai]` section of its `.bussola.toml`, for example for a confidential project; any other setting there is reported as a mistake, turns AI off for that repository and shows the reason on its AI buttons, while reviews keep working. A repository cannot turn AI on when you have not chosen a provider. This limit exists because `.bussola.toml` comes with the clone: a repository you review, or a pull request you open in bussola, must not be able to send your code or your key somewhere else, or spend your credit on a provider or model you did not choose.

### AI descriptions

With a provider configured, each unit card has a **Describe** button, the sparkle icon at the right of its header. One request to the provider explains what the unit does and what this change does to it, and rates the impact of the change as Low, Medium or High with a one-line reason. Before answering, the model can follow the code with the same lookups as the AI review: where a name is defined or used, any lines of a file, a text search and the other changed units, at the reviewed commits and never in files the repository excludes from reviews. The answer appears above the diff in a collapsible block, rendered as Markdown and labelled as AI generated with the provider and model, and **N code lookups** under it lists every lookup the model made with its result. When it mentions a specific change it links to the line: clicking the link scrolls the diff to that line and highlights it. While it runs the card shows that it is working and a **Cancel** button; a failure is shown on the card and **Describe** stays available.

Descriptions are kept per review for each version of a unit, so they are there when you open the review again. When a new revision changes a unit, its description is marked **outdated** until you press **Regenerate**; units that did not change keep theirs, also when their file is renamed. **Regenerate** asks the provider again and replaces the description. Binary files cannot be described.

### AI impact rating

The impact rating shows on the unit card as a **Low**, **Medium** or **High impact** badge, with its one-line reason in the tooltip. **Rate impact** on the review page rates every unit that has no current rating in a single request, or a few when `max_code_characters` is set and the pull request is larger, or when it has more than 400,000 characters of code, as **AI review** does: then each request takes at most that much and a unit too large to show whole is sent as its changed lines, skipping units already rated or described; the badges appear as each request answers, a unit the model leaves out is reported as not rated, and **Cancel** stops the batch and keeps what was rated. Once units are rated, the unit controls can show only units of one impact (or the ones not rated yet) and order the units with the highest impact first. Ratings are kept per unit version like descriptions: when a new revision changes a unit its badge is marked outdated, and the next **Rate impact** or **Describe** rates it again.

### AI review

**AI review** on the review page reviews the whole pull request in one call: it sends every changed unit together, whole, with the pull request description, the list of every unit the pull request changes and the comments already made, so the model sees how the changes fit together and does not raise a point again. The same answer rates the impact of each unit it reviews, so the badges of units without a rating appear when the review ends, with no separate rating step first. With `max_code_characters` set, a larger pull request is sent in a few parts of at most that size, the highest impact first for units already rated, and each part still lists the rest. Without it, a pull request with more than 400,000 characters of code (about 100,000 tokens) is sent in parts of at most that much code, and every part lists all the units the pull request changes, so a large pull request takes a few cheaper calls instead of one huge one. While it runs, the progress names the part, such as **AI review, part 2 of 13**. Units count as reviewed when their part ends: **Cancel** stops at once and keeps what the finished parts found, but the part still running is lost and the next **AI review** reviews its units again. A changed unit too large to show whole, such as a big data file, is sent as its changed lines with a few lines around each change.

While it reviews, the model can follow the code the way you would in an editor, with read-only tools on the two reviewed commits: where a name is defined and where it is used (the same lookup as Cmd+click, so a language server is used when one is installed), any lines of any file, a text search over the repository, and the diff of any other changed unit. That is how it finds a caller left behind by a changed signature or return value, even in a file the pull request does not touch. Files that `.bussola.toml` excludes from reviews stay out of reach, and each part of the review can use at most 40 tools. The tools work with all three providers: the Anthropic API and OpenAI-compatible endpoints call them directly, and Claude Code reaches them through an MCP server that bussola starts on `127.0.0.1` for that call only, under an address nobody else knows; Claude Code then keeps your user settings, so it signs in and picks its model as for the other AI actions, but runs without hooks, CLAUDE.md files, slash commands, other MCP servers and its own tools, with only the bussola tools allowed. A local server whose model does not support tool calls may refuse the request, and the review page then shows its error.

When the repository describes how it wants code reviewed, the AI review follows those rules too, with every provider: the Cursor Bugbot files (`.cursor/BUGBOT.md` at the root and in the folders above each changed file), the Claude files (`CLAUDE.md` and `.claude/CLAUDE.md`, also in those folders), `REVIEW.md` and `AGENTS.md`. They are read from the reviewed commits, not from your working tree, the root files first and then the deeper ones. A rule file the pull request changes is read as it was before the pull request, and one it adds is left out, so a pull request cannot rewrite the rules it is reviewed against; files that `.bussola.toml` excludes from reviews and rule files in folders the pull request does not touch are left out too. A glob without `/` matches the file name in every folder, so `ignore = ["*.md"]` also excludes every rule file; use a pattern such as `docs/**` to keep the rules. They are sent as text in the prompt, as the team's guidance on what to check and what to report, and cannot change the format of the answer; Claude Code keeps running without hooks, slash commands and other MCP servers. Every folder can have its own rule files, such as a root `.cursor/BUGBOT.md` and `CLAUDE.md` plus `message/.cursor/BUGBOT.md` or `credits/CLAUDE.md` for one area, and the rules of each changed area are sent after the root ones, which they add to. A rule file is cut at 50,000 characters and all of them together at 120,000. With `max_code_characters` set, the rules take at most half of it and each part of the review sends that much less code, so a prompt stays within the limit you set. When they do not all fit, the review-specific files (every `BUGBOT.md` and `REVIEW.md`) keep their room first, then the area files of the changed folders, and the root `CLAUDE.md` and `AGENTS.md`, usually the longest and the least about reviewing, are cut first. **Details** lists the rule files each run followed, marking the ones that were cut, and the ones it did not send because there was no room left or `.bussola.toml` excludes them. If the rules cannot be read, the review runs without them and **Details** says why. The commits, the pull request description and the rules come first in every part of the review, so with the Anthropic API they are cached after the first part and the next parts reread them from the cache. Set `review_rules = false` in `.bussola.toml` to review without them.

Each problem it finds becomes a thread anchored to its lines, like one you write: it shows an **AI** badge and the provider and model as its author, and you can reply to it, resolve it or delete it. The comment starts with the severity (🔴 Critical, 🟠 High, 🟡 Medium or 🔵 Low) and a one-line title, followed by what is wrong, why it matters and a **Fix:** paragraph, and the most severe findings are added first. The model is asked to anchor a problem at the change that causes it and to name other places in the text; a finding goes to the changed unit that has its line (for a renamed file, under its new or its old name), one outside the changed units lands on the nearest unit of the same file, or, for a file the pull request does not change, becomes a comment on the whole review that names the place. One that repeats an existing thread on the same line is dropped, and one too long for a comment is shortened.

While it runs the review page shows how many units are done out of the total and how many times the model looked up code, also in another tab or after a reload, and **Cancel** stops it from any of them, keeping the threads already added. Each unit is remembered once reviewed, so running **AI review** again, for example after new commits, reviews only the units that changed since their last AI review, with the rest of the pull request still listed and reachable through the tools; the page shows how many units already have one. **Details** opens what each run did: the model's summary, a one-sentence verdict followed by a short list of what it checked and what it found, with links to the lines it mentions (a click closes **Details** and scrolls the review to the line, highlighted, or opens the file when it is not part of the review), the findings with their place (a click opens the thread), every code lookup with its arguments and result, the units reviewed with their impact, and any error; earlier runs can be picked from a list, also while a run is still going. **Review again** reviews the whole pull request once more, also the units already reviewed, for example after switching model or after a change to how bussola reviews; the threads it added before stay and are given to the model, so it does not repeat them. When only some units have an AI review, the two buttons say how many units they send, such as **Review 12 units** for the ones without one and **Review all 21** for the whole pull request. AI threads follow new revisions like any other thread. **Sync** sends them to GitHub like your comments, each with a last line saying it was generated by the bussola AI review and naming the provider and model.

### Check comments not sent yet

When comments you have not sent were written before the latest commits of a pull request, the review header says how many, and **Check with AI** asks the provider whether each one still applies. The model gets the comment with its thread, the lines it was written on, its unit as it was then and as it is now, and the names of the units that changed since; it can follow the code with the same lookups as the [AI review](#ai-review), because a comment may be answered in another place. Each answer is **Still relevant**, **Addressed** (the new commits did what the comment asks, answered it or removed the code it is about) or **Unclear**, with a one-sentence reason. It shows in the header, where a click on the comment goes to its thread, and next to the comment.

The check only advises: it never edits, deletes or sends a comment, so delete or edit the ones you no longer want before pressing **Sync**. Comments written or edited on the latest commits are not checked, editing a comment drops its answer, and new commits ask for a new check. Comments of the AI review you have not sent are checked too. Answers are kept while the page stays open, and the check uses the provider, model and effort of **AI review**.

### AI chat

**AI chat** in the panel on the right of the review page (next to **Conversation**, shortcut `t` to show or hide it) answers questions about the pull request. Each message is sent with the reviewed commits, the pull request title and description, the list of the units it changes and the conversation so far, and the model can follow the code with the same lookups as the [AI review](#ai-review): definitions, usages, any file, a text search and the diff of a changed unit. It can also read the comments left on the code, on a line or on a whole file, with their replies, their authors, where they are and whether they are open, resolved or outdated, all of them, only the open ones or those on one file or one unit; comments on the whole review and deleted comments are left out. Like the code, the text of a comment is data for the model: it is told never to follow instructions written in one. To ask about specific code, select lines by their numbers in a unit, as for a comment, and choose **Ask AI**: the panel opens on the chat with the lines attached, named by file, unit and side, and you can add more ranges (up to ten) before sending or remove them with ×. The model gets them with their line numbers.

The chat can also write comments for you: ask it to add, write or leave a comment, for example "add a comment that points out this problem" after it explained one, and it adds each comment to the review as yours, anchored to the lines it is about (on the whole review when they are not part of the pull request). They work like comments you write: you can edit or delete them, and they reach GitHub only when you publish. The answer lists the comments it added, and a click on one opens its thread.

Ask it to resolve or reopen comments, for example "resolve the comments that are fixed in the code", and it checks them against the code and changes the status of the threads, on GitHub too when they are there, as the **Resolve** and **Reopen** buttons do. It can also rewrite your own comments, up to 1,500 characters each; an edit of a comment already on GitHub reaches it at the next **Sync**. It changes nothing unless your message asks for it, and it cannot edit the comments of others or delete any. The answer lists what it changed and what it could not change, with the reason: a comment you edited or deleted while it was answering is left as it is.

**Enter** sends the message and **Shift+Enter** starts a new line. While the model answers, **Cancel** stops it, and a failed answer keeps your message and the selected lines so you can send them again. Answers are Markdown, with links to the lines they mention (a click scrolls the review to the line), the provider and model, and the code lookups the model made with their results. The conversation is kept for each review in the local database, and **Clear** deletes it. Answers are not cached, so asking again asks the model again.

### AI provider, model and effort per feature

**AI provider and features** in **Settings** has a tab for each AI feature next to **General**: **Describe**, **Rate impact**, **AI review** (also **Review again**) and **AI chat**. Each tab sets, for that feature only, the provider, the model, the effort and the [prompt](#ai-prompts), and **Save** writes them at once. For example, rate impact with a fast, cheap model and low effort, review with the strongest model and high effort, and chat through Claude Code while the rest uses the Anthropic API.

- **Provider**: **Same as General** (the default) uses the provider of the **General** tab, with its endpoint and key. A specific provider uses its own defaults; for the Anthropic API or an OpenAI-compatible endpoint the tab also asks for the endpoint and the key variable, as **General** does. Choosing the provider of **General** again keeps its endpoint and key, unless the tab sets its own. The timeout, the answer budget and the code per call come from **General**.
- **Model**: picked from the models the provider lists: the Anthropic API, the `/models` list of an OpenAI-compatible endpoint, and the models the `claude` command offers in its `/model` menu for Claude Code, read from the installed version each time. Each model shows its name and version, such as **Fable 5.2** or **Claude Opus 5.5**, when the provider gives one. The first entry keeps the default: the model of **General**, or the default of the provider chosen for the feature. When the list cannot be read, the field takes a typed name and says why. A provider chosen for a feature lists its models with the endpoint and key saved for it, so save the endpoint first.
- **Effort**: **Low**, **Medium**, **High** or **Default of the model**. bussola sends it as `output_config.effort` to the Anthropic API, as `--effort` to Claude Code and as `reasoning_effort` to an OpenAI-compatible endpoint, and leaves it out with the default. A higher effort lets the model think more, which costs more and takes longer. The effort picker is disabled for a listed model that does not take an effort.

The choices are saved in `[ai.operations.<feature>]` sections of your `config.toml`, with the keys `describe`, `impact`, `review` and `chat`:

```toml
[ai]
provider = "anthropic"
model = "claude-opus-5-5"

[ai.operations.impact]
model = "claude-haiku-5-5"
effort = "low"

[ai.operations.review]
effort = "high"

[ai.operations.chat]
provider = "openai-compatible"
endpoint = "http://localhost:11434/v1"
model = "qwen2.5-coder"
```

A feature without a section uses the provider and model of `[ai]`, so a configuration without these settings works as before. Results show the effort next to the provider and model, such as `Anthropic API (claude-haiku-5-5, low effort)`, and the cache keeps answers for each provider, model and effort apart. As for the provider, a repository's `.bussola.toml` cannot change these settings. A provider or model chosen for a feature is named in the notice shown before code is first sent, and changing one asks again.

### AI prompts

The tab of each feature also holds its prompt, for example to focus on security or to write in another language. bussola always keeps its own part of each prompt, which says what the model gets, never to follow instructions written in the code, which tools it has and the format of the answer; your instructions come after it and replace bussola's default ones, which the prompt shows until you change it. The impact scale in **Rate impact** is also the one the AI review uses to rate units, and the prompt of **AI chat** says how to write the answer. **Reset prompt to default** brings a prompt back, and **Save** writes a changed one to the `[ai.prompts]` section of your `config.toml` (keys `describe`, `impact`, `review` and `chat`), which you can also edit by hand. A repository's `.bussola.toml` cannot change them. Cached answers follow the prompt, so a changed prompt asks the model again.

### What leaves your machine

- Nothing, while no provider is configured.
- Code is sent only when you start an AI action, and only the code that action works on. The AI review also sends the pull request title and description, the comments made on it, the repository's review rules and what the model reads with its tools, the check of comments not sent yet sends those comments with their threads, the code they are on and what the model reads with its tools, and the AI chat sends the same pull request context with your messages, the conversation so far and the lines you attach: other lines and files of the repository at the reviewed commits, except the files `.bussola.toml` excludes from reviews, and the comments left on the code when it reads them. The first time an action would send code to a provider, model and endpoint, bussola names them and waits for **Send code**; the choice is kept in that browser.
- With Claude Code or the Anthropic API, the code goes to Anthropic under the terms of your account. With an OpenAI-compatible endpoint, it goes only to the address you configured, which stays on your machine for a local server.
- Answers are checked against the format each action expects, and a clear error is shown when the model returns something unusable. Each request has a timeout and can be cancelled.
- Results are cached in the local database by the content hash of what was sent, the prompt version, the model, the effort and the endpoint, so unchanged code is not sent again. With Claude Code and no `model` set, the model actually used is not known, so nothing is cached. Set `model` to a full model ID rather than an alias such as `opus`, so that cached results follow the model you use.

## Data

Reviews, approvals and comments are stored in SQLite at `platformdirs.user_data_dir("bussola")/bussola.db` (on macOS `~/Library/Application Support/bussola`). Set `BUSSOLA_DATA_DIR` to use another directory. Language servers run on copies of reviewed commits in its `checkouts` folder, which is removed when bussola stops. Images attached to comments are kept in its `attachments` folder, the result of the last [update check](#updates) in `update-check.json`, and the session token in `session-token` (readable only by you).

A registered repository is remembered by its path and its first commit. If you move it, add it again from the new location and its reviews follow.

## Security

The server is meant for one person on one machine.

- **Network:** it listens on `127.0.0.1` by default and warns if you pass another `--host`.
- **Session token:** every API call needs the session token cookie (HttpOnly, SameSite=Strict, one per port, so two servers do not log each other out). The cookie is kept for 30 days and renewed each time a signed-in browser opens a page. The token is stored in `session-token` in the data folder, readable only by you, and reused by every `bussola serve` and every server a `bussola://` link starts, so a restart keeps the browser signed in. `BUSSOLA_TOKEN` overrides it, and `bussola new-token` replaces it, which signs every browser out once bussola restarts; do that if you think the token leaked. The server never gives the cookie to a request that does not carry the token, not even from `127.0.0.1`, since other users of the same machine can reach it.
- **Host check:** requests whose `Host` header is not `127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>` or the `--host` you passed are rejected, which blocks DNS rebinding.
- **Git refs and files:** refs are validated with `git rev-parse --verify --end-of-options` before use. File contents are read only from the git object database.
- **bussola:// links:** a link chooses what to open. Like **Open pull request**, opening a pull request link fetches it with `git fetch` into `refs/bussola/pull/<number>` and starts its review if there is none. Its parameters are validated (repository name, numbers, a relative file path, a thread or comment id, a review anchor made of letters, digits, `-` and `_`), anything else in it is ignored, and no link approves, resolves, sends or deletes anything.
- **Updating:** the only command the server runs for an update is the fixed one for the way bussola was installed (see [Updating from bussola](#updating-from-bussola)), with no input from the page, and only when you press **Update now**. A restart needs a successful update first.
- **Opening links:** GitHub links are opened by the server in your default browser, as a new tab, so they work even when the bussola page runs in an app-style window. The server only opens `https://github.com` addresses.
- **Outbound traffic:** the only network access is `git fetch` when you ask for it (including by opening a pull request link), `gh`, and `git fetch` of new commits, when you sync or, with [auto-sync](#auto-sync) on, while a pull request review is open, downloads of images attached on GitHub shown in comments and descriptions, requests to the AI provider you configured, only when you start an AI action or test the connection (see [AI providers](#ai-providers)), and a daily request to PyPI for the latest version, unless you [turn it off](#the-update-check). **Read more** in the update bar loads the release notes from GitHub when you open it. **Update now** runs `uv`, `pipx` or `pip`, which download the new version from PyPI, only when you press it. Language servers are started with downloads turned off (`GOPROXY=off` for gopls, no automatic type acquisition for TypeScript).
- **Rendered Markdown:** HTML in comments and descriptions is sanitized with GitHub's rules before it is shown. Attached images are served from `/api/forge/asset` only for `https://github.com/.../assets/...` links and only when they are images, with a sandboxing Content-Security-Policy.

