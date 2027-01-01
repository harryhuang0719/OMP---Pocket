# Connect OMP Pocket to your Mac

[简体中文](INSTALL.md) · [Back to the README](../README.en.md) · [Ubuntu and WSL2](LINUX.en.md) · [Troubleshooting](#troubleshooting)
· [Security](../SECURITY.md)

**Try the offline demo first.** Unzip the project and open `OMP-Pocket.html` on your computer. The demo works without OMP, a model account or a domain. To run real tasks from a phone, set up your own installation below. There is no shared service or default login.

**Setup wizard.** Finish step 1 and have Homebrew and its Python ready. In Terminal, run `cd ~/omp-pocket && ./omp-pocket install` to open the local installer. It asks for the hostname, team name, email, AUD and tunnel token from steps 4–6, so prepare them first. Not ready yet? Let it install the tools, press Control-C at **Pocket subdomain** and run `./omp-pocket setup` later. Once Pocket is running, go on with step 7. Double-clicking `Install Pocket.command` does the same, but macOS blocks a script downloaded with a browser the first time. Then open **System Settings → Privacy & Security** and choose **Open Anyway**. Preview the plan with `./omp-pocket install --plan`. For a [LAN or existing VPN](WORKSPACE.en.md#lan-or-existing-vpn), follow the private connection instructions instead of configuring Cloudflare. Existing users can [upgrade in place](WORKSPACE.en.md#upgrade-and-roll-back).

The steps below cover the manual setup with your own domain.

| What you'll need | Why |
| --- | --- |
| Your own Mac | This walkthrough targets Apple silicon. Leave the Mac signed in, online and awake while using Pocket. You don't need a rented server |
| An iPhone or iPad with Safari | Install the web app before pairing. Up to four browsers can be paired. All of them can be used at the same time |
| A working OMP model account | Choose your provider and pay any usage charges directly |
| A domain, Cloudflare account and email inbox | Bring a domain you control or register one in step 4. Check the renewal price as well as the first year |

The steps below use **Terminal on the Mac** unless marked otherwise. Lines beginning with `/` such as `/lab` belong in the Pocket or OMP conversation. Pocket follows your device language by default. You can [switch languages](#language) before you pair.

If Terminal is using Chinese and you prefer English, run `export OMP_POCKET_LANG=en` in that tab before running the Pocket commands.

## 1. Put the source in your home folder

Download [OMP-Pocket-2.15.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) and [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) into Downloads. If you see a folder but no ZIP, Safari has already extracted it. Look for the ZIP in the Trash and put it back into Downloads first. In Terminal, run `cd ~/Downloads && shasum -a 256 -c SHA256SUMS`. Look for `OMP-Pocket-2.15.0.zip: OK`. If the check fails, download both files again from the same release.

Double-click the ZIP in Finder. To preserve Chinese filenames from Terminal, use `ditto -x -k "/path/to/source.zip" "/path/to/empty-folder"`. Find the folder containing `package.json` and the `omp-pocket` launcher, rename the folder `omp-pocket` and move it into your home folder in Finder (**⇧⌘H**). If that path already exists, [back it up before updating](#update-or-stop).

Press **⌘ Space**, search for **Terminal** and run these lines one at a time. Return to the same folder whenever you open a new window.

```sh
cd ~/omp-pocket
ls README.md package.json omp-pocket
```

You should see all three names. If you see “No such file”, look for an extra folder level or a `-main` suffix.

## 2. Install the local tools

Run `brew --version`. If it's missing, install Apple's command line tools with `xcode-select --install`, wait for the installer to finish, then follow the [Homebrew installer](https://brew.sh/). Run the PATH commands under **Next steps** and reopen Terminal. [Homebrew installation guide](https://docs.brew.sh/Installation)

Python runs the setup wizard, [Bun](https://bun.com/docs/installation) 1.4.5 or newer runs Pocket, tmux manages its terminal windows, cloudflared connects the tunnel, and qrencode lets you scan the site address.

```sh
brew install python tmux cloudflared qrencode
brew install bun
cd ~/omp-pocket
chmod +x ./omp-pocket ./*.command ./macos/build.sh
bun install --frozen-lockfile --ignore-scripts
```

If Homebrew says `bun was installed from the oven-sh/bun tap`, or other projects still need your older Bun, read [Update Bun first](#update-or-stop). Pocket can use a newer copy of its own.

## 3. Get an answer on the Mac first

Check `omp --version`. If you already use a working standalone OMP binary, keep your installation and login. The workspace checks require a standalone executable. Local tests cover OMP 19.6.1, 19.7.0, 19.8.6, 19.8.15, 19.8.16 and 19.9.1. For any other version, run `bun run omp:check` first. It takes half a minute, stays offline and leaves your sessions alone. If it names a mismatch, trust the computer for that part. The following command uses the [upstream installer](https://omp.sh/install) and the [19.6.1 baseline](https://github.com/can1357/oh-my-pi/blob/v19.6.1/README.md) used by the compatibility check. Review the installer before running it. Run these three lines only for a new installation.

```sh
curl -fsSL https://omp.sh/install | sh -s -- --binary --ref v19.6.1
export PATH="$HOME/.local/bin:$PATH"
omp --version
```

If OMP prints a PATH instruction, follow it for future Terminal windows. [Sign in to a provider](https://github.com/can1357/oh-my-pi/blob/v19.6.1/docs/providers.md) on the Mac. A temporary key exported in one shell may be unavailable to background processes.

```sh
cd ~
omp login
omp
```

In OMP, choose a model with `/model`. Send “Reply only with OK. Do not use tools.” This can use model credits. Once you get a reply, open a new Terminal tab with **⌘T**.

```sh
cd ~/omp-pocket
./omp-pocket doctor
```

Look for **Local dependency checks passed**. A different version may prompt a compatibility warning. Fix any missing tools before continuing.

**Optional local rehearsal.** Run `bun run lab`. Open the single-use URL it prints on that Mac. Try the scripted write test, type `check` in Terminal to verify and `quit` to exit. Keep this URL on that Mac. Never publish it through a tunnel.

## 4. Choose your own domain

Use a subdomain you can dedicate to Pocket. We'll use `pocket.example.com` throughout. The installer rejects this placeholder. Replace it every time with your own hostname.

- **New domain.** In your [Cloudflare account](https://dash.cloudflare.com/), open **Register domains**, search for a name and check the registration and renewal charges. Purchase it if the price works for you and verify the contact email. [Register a domain](https://developers.cloudflare.com/registrar/get-started/register-domain/)
- **Existing domain.** If the domain already appears as **Active** in your Cloudflare account, choose an unused subdomain. Otherwise review the [nameserver migration steps](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/). Check existing website, email and DNSSEC settings first. Use a separate domain if you can't safely move them.

Wait for **Active**. Leave the Pocket DNS record for the tunnel to create. You don't need to forward router ports or replace a phone VPN.

## 5. Allow only your email before publishing anything

**Access** decides who can sign in. **Tunnel** connects the site to the Mac. Configure Access first.

1. [Set up Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/) and choose a plan. In a team address such as `mydesk.cloudflareaccess.com`, `mydesk` is the team name.
2. Under **Integrations → Identity providers**, add [One-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/) for email login.
3. In **Access controls → Applications**, create a [self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/). Add the exact public hostname from step 4. Leave **Path** empty to protect the whole site.
4. Attach an **Allow** policy with **Include → Emails** set to your single, full email address. Select One-time PIN as the login method. Check that no broader rule such as **Everyone**, an entire email domain or **Bypass** can grant entry. [Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)
5. Save the application and find its [Application Audience (AUD) Tag](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/#get-your-aud-tag). This is the application's 64-character hexadecimal identifier. You'll need it for setup.

## 6. Create the tunnel and run setup

In Cloudflare, [create a remotely managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/) under **Networking → Tunnels**. Choose **cloudflared** if asked. Name the tunnel, for example `pocket-mac`. Leave this page open. Pocket starts its own connector, so skip the dashboard's system service installation command.

Run the wizard in an interactive Terminal, as your regular Mac account.

```sh
cd ~/omp-pocket
./omp-pocket setup
```

| Prompt on the Mac | Enter |
| --- | --- |
| Pocket subdomain | Your full hostname, without a path or port |
| Zero Trust team name | Your team name, e.g. `mydesk` |
| Allowed Access email | The exact address from the Allow policy |
| Access application AUD | The application's 64-character AUD |
| List live and saved Mac sessions? | Press Return on a new installation for shared sessions only. Enter `y` to let paired devices browse and resume Mac history with the session's native permissions |
| Tunnel token | The [tunnel token](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/) alone, copied from your tunnel. Paste it only at this hidden prompt. Nothing echoes as you type |
| Checked and ready to save? | Check the hostname and your Access policy, then enter `yes` to save |

Do not paste the entire connector command, an API key, an email PIN or a model key into the token prompt. Keep credentials out of shell history, chat, issues and screenshots.

```sh
./omp-pocket start
```

Wait for the tunnel to show **Healthy**. Note the path labeled **URL path**. Run `./omp-pocket address` to show it again.

## 7. Route the protected hostname to Pocket

In that tunnel, add a **Published application** route.

| Field | Value |
| --- | --- |
| Subdomain and domain | Exactly the hostname protected by Access |
| Path | Empty |
| Service type | **UNIX** |
| URL | The absolute **URL path** from the Mac, for example `/Users/alex/.config/omp-pocket/pocket.sock`. If the dashboard has one combined field, use the full value labeled **Full URL**, beginning with `unix:` |

Keep the original Host header. **Publish only `pocket.sock`.** Keep `control.sock`, the local relay on port `17864` and all development or lab addresses private. [Cloudflare service types](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/protocols/)

```sh
./omp-pocket check
./omp-pocket address
```

Look for **Access login redirect verified**. Check in a fresh, signed-out browser too. If you can reach Pocket while signed out, stop the service, remove the route and correct Access before continuing. A healthy tunnel alone doesn't verify sign-in or pairing.

## 8. Install the web app and pair once

1. On the phone, scan the QR code from `address` or enter your own site URL in Safari. Sign in through Access. Wait until the **Pocket connection screen** appears before adding it to your Home Screen.
2. Use **Share → Add to Home Screen**. You may need **More**. Turn on **Open as Web App** and add it. [Apple's iPhone steps](https://support.apple.com/guide/iphone/iphea86e5236/27/ios/27) · [iPad steps](https://support.apple.com/guide/ipad/ipad8f1f7a29/27/ipados/27)
3. Launch the new icon and sign in again if prompted. It shows a device code. Keep it open. In a Safari tab, tap **Request device code** instead. The installed app may have a different key from a Safari tab.
4. On the Mac run `./omp-pocket pair`. Verify and type the eight characters shown on that device within ten minutes. Use the email PIN only on the Access sign-in screen. If you already have devices, press Return to keep them. Typing `replace` replaces all existing pairings.
5. Wait for the connection or tap **Confirmed on Mac**. Enter `/lab` and send “Hello”. A scripted reply verifies the round trip. Exit with `/close`.

**For a real task**, use `/new First task`. A fresh installation runs tools automatically (YOLO) in a separate workspace. This uses your model account and can incur charges. Keep access limited to devices you control.

**Optional notifications.** From the Home Screen app, enter `/notify`, choose key events or progress as well, allow notifications and tap **Send test notification**. Progress alerts start after 3 minutes. The next one comes when there is something new, at least 10 minutes later, or after 30, 60 and 120 minutes without news. Progress alerts never ring. A Pocket page that stays in front for 3 seconds counts as seen, and what you have seen isn't sent. With the optional menu bar app and [session discovery](WORKSPACE.en.md#who-is-waiting-for-me) on, a finished reply doesn't ring your phone while you are using this Mac. It rings [when you leave](WORKSPACE.en.md#when-you-are-alerted). With discovery off, the default, a finished OMP reply rings at once. To hear one right away, send a task from your phone, leave Pocket and lock the Mac.

Alerts show only a status until you choose **Details**, which adds the session name, the current step, the question and the first line of the result. A title then reads like “Done · Sample check”. Pocket asks about this once at the top of the page, on every device. OMP or Codex writes that text, and it can include file names. Names of people, companies and amounts stay as written. Pocket removes links, paths and anything that looks like a key, and once a line mentions a password or a code it leaves out that line and everything after it. It still can't catch everything, so keep passwords and codes out of the chat. Repeat on each device. See [WebKit's Home Screen push guide](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

[What the push service can see](../SECURITY.md#notifications)

## Language

On the connection screen, choose **English**, **中文** or **Auto**. Once connected, tap the session title or the three dots to find the same control in settings. Auto follows the browser. Each browser or Home Screen app saves its own choice, including the language for push alerts. If site storage is blocked, the choice can last only until you reload.

![The Language control at the top of settings on a wide screen](showcase/settings-en.webp)

Switching keeps the session, draft and pairing. Your own messages, file names, code, tool output and model replies stay in their original language. Ask OMP to reply in English when that matters. The offline demo also has English sample content.

The optional Mac app has its own **Language** submenu. Terminal follows the shell locale. Use `OMP_POCKET_LANG=en ./omp-pocket setup` to override it for one command or `export OMP_POCKET_LANG=en` for this Terminal tab. Use `zh` for Chinese. To follow the shell again, run `unset OMP_POCKET_LANG`.

## Everyday commands

Run Mac commands from `~/omp-pocket`. Keep the output of status and device commands private.

| Goal | How |
| --- | --- |
| Check or resume the service | `./omp-pocket status`, `./omp-pocket start`, then `./omp-pocket check` |
| Share a running OMP window | Type `/attach` on your phone. Run the full command in the OMP window, including the address. [Choose control or read only](SHARING.en.md). |
| Add an iPad or another phone | Sign in on the new device. It shows a code. Open Pocket on a device you already paired, compare the code and tap **Allow**. Both can be used at the same time. No paired device at hand? Run `./omp-pocket add iPad` on the Mac |
| Find sessions with new messages | Type `/unread all` or open **Sessions → Unread**. |
| Read new messages in order | Tap the count or type `/unread`. Tap **Go back** to return to your previous line. |
| Find a saved message | Hold the message, add a note, then use `/bookmarks` or `/bookmarks keyword` to return to it. |
| Inspect the last run | Tap the timer or use `/progress`. The timeline shows up to 80 recent calls and links to files from this turn. |
| Quote across turns | Type `/quote date`, tap questions or replies, then preview with **Selected**. Copy the full text or append it to your draft. You decide when to send. |
| Jump within a conversation | Tap the session title → **Conversation outline**, or enter `/outline words`. Tap a question or a reply. **Go back** restores your reading position. `/find` also searches tool output. |
| Browse native history | If you chose `y` in step 6, type `/mac`. Preview first. Tap **Resume session** to resume a saved record |
| Use Mac tools by default | With history enabled, run `./omp-pocket native on` on the Mac. `/new` now uses native OMP and its local file and tool permissions. Use `/skills` in a writable native session. Run `./omp-pocket native off` to restore the default for future sessions |
| Move through tasks | Open a question or result from Home. Use **Next** to move through the current list, or use the back arrow to keep your place. [Try `/next` and `/back`](CONTINUE.en.md). |
| Continue a project | With native creation enabled and control of the host, open `/hub` to review tasks, preview sessions and file materials. [Project hub](HUB.en.md) |
| Choose a workspace | `/isolated` requests a separate workspace. With native creation enabled, `/project` can create an empty project. Register existing folders on the Mac using `./omp-pocket project add "$HOME/omp-pocket" --name "OMP Pocket"` with your own path and name |
| Retrieve files | Ask OMP to save the result in the current project's `Pocket-Out` folder. Use `/preview` to read it and `/get` for originals |
| End or leave a session | `/stop` interrupts a task. `/close` can close an idle Pocket-owned window and keep its files and history. If background work is still running there, you decide whether to keep the window or stop the work with it. Pocket never closes a window by itself while background work runs or while OMP's question to you is open. While you [haven't seen a result](STATUS.en.md#can-i-free-memory-from-the-phone), its window waits four hours before the idle time starts. The list of **Pocket windows** says **Retained** for it, and you can close it there. Closing the phone app alone can leave a task running |
| Let Pocket list Codex sessions | Run `./omp-pocket codex on` on the Mac. `./omp-pocket codex` shows how it stands, and `./omp-pocket codex off` stops it. [Who is waiting for me](WORKSPACE.en.md#who-is-waiting-for-me) |
| Change when the Mac reminds you | Run `./omp-pocket remind 30` for 30 minutes or `./omp-pocket remind off` to switch it off. `./omp-pocket remind` shows how it stands. [Reminders on the Mac](WORKSPACE.en.md#reminders-on-the-mac) |
| Lost a device | Revoke it right away. Until you do, its alerts keep arriving, even after the Access login expires. On the Mac use `./omp-pocket devices`, then `./omp-pocket revoke DEVICE_ID` with the ID shown. [Revoke the Access session](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) as well |

Native mode can use the Mac's signed-in tools and files outside the workspace. External services require your own installation and permissions. Turning native creation off leaves existing sessions and history access unchanged.

## Unread sessions

Tap the clock and choose **Unread**, or type `/unread all`. On small screens, open the session drawer and tap **Unread** next to **Recent sessions**. The header counts new messages in other sessions. The list shows each session’s own count.

- Tap a session in **Unread** to read from its first new message. If the phone has that message, you’ll see an excerpt. Otherwise, Pocket waits for you to open the session before fetching the earlier page. **Recent** takes you to your usual reading position.
- Looking at the list or switching sessions keeps the count. Tap the divider, scroll to the end or tap **Latest** to clear that session’s count. Task reviews in `/tasks` remain separate.
- The list has the open sessions that you can write to. This view starts no model turn or background window. With **Remember my place for 7 days** on, this browser can restore counts from encrypted positions in sessions you’ve visited. With it off, Pocket tracks new arrivals only until you leave the page. Switching control, clearing history or losing access can invalidate an older position.

<p align="center">
  <a href="showcase/sessions-en.webp"><img width="286" src="showcase/sessions-en.webp" alt="Two sessions with three and two unread messages"></a>
  <a href="showcase/session-first-en.webp"><img width="286" src="showcase/session-first-en.webp" alt="The first new question after reconnecting"></a>
</p>

**Try it offline.** Open `OMP-Pocket.html`, enter `/unread all` and tap **Try multiple sessions**. Refresh the demo to start again.

## Catch up in order

Scroll up in a session you control. If new messages arrive, the count appears above the composer. Only human and assistant messages count. Tool calls and command results are excluded.

- Tap **6 new** or type `/unread` to start at the divider. Pocket handles the command locally without starting a model turn.
- Tap **Go back** to pick up at your previous line. Your draft stays in the composer. The return shortcut lasts only while you stay in this session on this page.
- Scroll down to the end of an older page to load the next one, or tap **Load newer messages**. Tap **Latest** to skip ahead and clear the count. Tap the divider to dismiss the count where you are.

<p align="center">
  <a href="showcase/arrivals-en.webp"><img width="286" src="showcase/arrivals-en.webp" alt="Six new messages while a draft stays in the composer"></a>
  <a href="showcase/first-en.webp"><img width="286" src="showcase/first-en.webp" alt="First new message marked in the conversation, with Go back above the draft"></a>
</p>

*To try the sample offline, open `OMP-Pocket.html`, tap the session title and choose **Try new messages**. Dismiss the keyboard if the screen is too short for the controls.*

With **Remember my place for 7 days** enabled, reopen the same session to continue reading. If you left at the end, Pocket starts at the new messages. A cleared or expired record or a different browser can prevent a return to that line.

## Bookmarks and reading position

**Resume a draft.** Open your original Home Screen app and connect. When an encrypted draft is available, **Restore** sits above the input, even several pages back. It restores the text and cursor without sending it or moving you to the latest reply. For a message with uncertain delivery, check the receipt before trying to send again.

**Rotate while typing.** On a folded Duo, the note editor puts **Save** beside the text when vertical space is tight. Lift your finger after a long press to edit the note. You can still copy code or select table text.

<p align="center"><img width="540" src="showcase/duo-typing.webp" alt="Chinese interface on a folded Duo with Save next to the bookmark note and above the keyboard"></p>

*Home Screen web app on an iOS simulator, using a sample conversation.*

Bookmarks stay in this browser, encrypted with its local key. Notes and excerpts are separate from Mac session history. Select **Edit note** to remove one, or clear all from the unfiltered list. Quoting inserts the original text, never the private note. If a session has closed, reopen it to see its text. A missing or ambiguous source will not jump to a different message.

Disable **Remember my place for 7 days** to erase positions and keep bookmarks. Changing browsers or deleting website data can make local saves unavailable.

With an external keyboard, hold **Command + Option** or **Ctrl + Alt** and press **B** for bookmarks, **O** for the outline, or **P** for progress. Use the same modifiers with **[** or **]** to resize the preview or **0** to reset it. Old shortcuts keep their names. If one overlaps, use the session menu.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Command or executable missing | Run `cd ~/omp-pocket` and `./omp-pocket doctor`. Use a current Homebrew Python and the standalone OMP executable |
| Setup detects an older installation | Stop here and verify the Mac user, config and backups. Do not delete settings, session data or device keys to bypass the check |
| No PIN or a 403 after login | Check the full allowed email, team, hostname, One-time PIN and AUD. Copy the new AUD if you recreated the application |
| The menu bar app shows “Connection incomplete” | Run `./omp-pocket doctor` in the Pocket folder. It says what is missing, for example a Bun that is too old |
| Tunnel offline or 502 | Keep the Mac awake. Compare the route with `./omp-pocket address`, including the exact UNIX path. Check `./omp-pocket status` |
| A tool appears but cannot run | Confirm the same project works in OMP on that Mac. A registration does not grant access to the service |
| Only in-app notifications, or “Alerts can't reach this device” | Launch the Home Screen icon, check iOS notification settings and Focus. Then enter `/notify`, choose an alert mode again and send another test |
| The phone rings while you are at the Mac | Run `./omp-pocket remind` in a terminal on the Mac and read the line **Now**. It says whether you count as at this Mac. If you do and the phone still rings, it is one of the alerts that [ring at once](WORKSPACE.en.md#when-you-are-alerted), or the session isn't listed in the menu |
| Connection dropped on send | Check whether the Mac received it before resending. Preserve unsent drafts before changing the app or clearing data |

## Update or stop

**Update Bun first.** Version 2.9.2 and later need Bun 1.4.5 or newer. Older versions of Bun have published security problems. The `bun` line of `./omp-pocket doctor` shows the version and path Pocket uses. From 2.9.2 on it also prints the command for your copy.

[Why this version](../SECURITY.md#runtime)

- **From Homebrew.** Run `brew upgrade bun` and check `bun --version`. If Bun came from `brew install oven-sh/bun/bun` and that tap isn't trusted in Homebrew, the upgrade skips it without a message. Replace it with Homebrew's own build using `brew uninstall bun && brew install bun`.
- **From Bun's own script or the Pocket installer.** Let the copy in `~/.bun/bin` or `~/.local/bin` update itself, for example with `~/.local/bin/bun upgrade`. Don't use this for a Homebrew copy.
- **Only for Pocket.** If other projects still need your current Bun, leave it alone and put the new one at `~/.config/omp-pocket/bin/bun`. Pocket uses that file first. Run these lines one at a time on a Mac with Apple silicon.

```sh
cd "$(mktemp -d)"
curl -fLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip
echo "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10  bun-darwin-aarch64.zip" | shasum -a 256 -c
mkdir -p -m 700 ~/.config/omp-pocket ~/.config/omp-pocket/bin
unzip -jo bun-darwin-aarch64.zip '*/bun' -d ~/.config/omp-pocket/bin
chmod 700 ~/.config/omp-pocket/bin/bun
~/.config/omp-pocket/bin/bun --version
```

Continue only if the third line prints `OK`. The last one should print `1.4.5`. Then go back with `cd ~/omp-pocket`. The file has to belong to you and other users must not be able to change it. Otherwise Pocket ignores it and `doctor` says why. Update it later with `~/.config/omp-pocket/bin/bun upgrade`. To go back to the shared Bun, delete the file and restart Pocket. Version 2.9.1 and earlier don't look there.

A running Pocket keeps the old Bun until you stop and start it. From 2.9.2 on, `./omp-pocket status` shows a note until then.

**After the update to 2.15.0,** open Pocket from the original icon, tap the session title and refresh at the bottom of the details. If you use the menu bar app, [update it too](#the-menu-bar-app), after Pocket, and then choose **Turn on notifications…** in its menu once. No earlier one can remind you or keep your phone quiet while you are at the Mac. Until you have replaced it, alerts of OMP are as before. With the app of 2.14 running, Codex only has the number and your phone doesn't ring for it. If you come from a version before 2.9.2, a device with alerts asks once whether they may show task details. Tap **Turn on** or **No thanks**, on each device. If you go back to a version before 2.9.2, alerts show only a status again and the ones not sent yet are lost. A version before 2.14.0 doesn't show who is waiting for you and doesn't read Codex. The files for that stay unused until you update again. Replies finished in between then count as not seen.

**If you go back to 2.14.1,** open the menu first and look at everything in it. Otherwise the replies that haven't rung yet ring on your phone one by one, about 12 seconds after the older version has started. What you have seen doesn't ring. The menu shows eight at a time, so open it again until the number is gone. After that, a finished reply rings your phone at once again, Codex sends no alerts and the Mac doesn't remind you. You can keep the newer menu bar app, which still shows the number. When you update again, those that are waiting then keep their number and you aren't reminded of them.

**If you go back to 2.14.0,** the same applies. A window with a result you haven't seen also closes after the idle period again, and its row and the number leave the menu with it.

**If Pocket ends unexpectedly,** it starts again after about 10 seconds and brings back the native Mac sessions that were open on your phone, as long as their OMP still runs. It opens no new window and sends nothing again. If OMP was closed too, see [When OMP is closed](WORKSPACE.en.md#when-omp-is-closed). After more than 5 exits within 10 minutes it stops trying. Then run `./omp-pocket doctor`. `./omp-pocket status` shows when it last restarted. After a normal stop it stays off. If you start it within 10 minutes, the sessions come back too. Use `./omp-pocket stop` to stop it. A force quit in Activity Monitor counts as unexpected.

**Quit Menu Bar and Keep Service Running** exits the menu app only. The number and the [reminders on the Mac](WORKSPACE.en.md#reminders-on-the-mac) go with it. About a minute and a half later, the replies that haven't rung yet ring your phone once, as one alert. From then on each rings as soon as it is finished. **Stop Pocket Services…** asks for confirmation and defaults to Cancel. Resolve tasks, approvals, pairing requests and drafts first. Wait for transfers and transcription. Release any idle Pocket windows in `/resources` before stopping if desired. Stopping disconnects phones and the dedicated connector without changing Open at Login, pairings or saved files. Use **Check and Start Service** to reconnect.

Back up your private data separately from the source. This includes `~/.config/omp-pocket/`, `~/.local/share/omp-pocket/`, `~/Workspaces/OMP-Pocket/`, your projects and OMP's own records. `waiting-v2.sealed` and `waiting-v2.key` in the second folder, which hold what you have [seen](WORKSPACE.en.md#what-counts-as-seen), belong together. If Pocket reads Codex, run `./omp-pocket codex on` again on another computer, under another user name or after moving the Codex folder. Keep backups encrypted. Preserve browser data and copy unsent drafts. Wait for running tasks, approvals and uploads to finish before using `./omp-pocket stop`.

**A 2.x ZIP in its own folder.** After updating Bun, run these one at a time in that folder.

1. `./omp-pocket update --check` shows whether there is a newer version.
2. `./omp-pocket stop`. If it doesn't stop, finish what it names and run it again.
3. `./omp-pocket update`. It downloads and checks the new version. Check the number and type `yes`.
4. `cd ~/omp-pocket`. The window is still in the replaced folder, and without this it keeps using the old version.
5. `./omp-pocket start`, then `./omp-pocket check`.

To go back, use `./omp-pocket update --rollback` in step 3. It restores the previous program folder if nothing in it has changed. Your settings and data stay where they are.

**If the update ends with an error,** run `cd ~/omp-pocket` and `./omp-pocket --version`. If it still shows your old version, nothing was changed. If it shows the new one, the update is done. Either way, `./omp-pocket start` brings Pocket back. `Release self-check failed` in the last line means that your Bun is too old. “Service unavailable” usually means that GitHub can't be reached, the disk is full or another update is still open. Fix that and update again.

**Any other installation.** Unzip a reviewed version into a separate folder. Retain the old source as a rollback copy, place the new folder at `~/omp-pocket`, run `cd ~/omp-pocket` and repeat the permissions and locked install commands from step 2. Run `./omp-pocket doctor`, `./omp-pocket start` and `./omp-pocket check`. Reopen the original Home Screen app, refresh it from the session title and verify `/lab`. The optional [menu bar app](#the-menu-bar-app) is built separately.

To decommission, revoke devices and disable any login item before stopping Pocket. Remove the Pocket route and its DNS record, verify the site is unreachable, then remove its dedicated tunnel and Access application. Handle domain renewal and model subscriptions with their providers.

### The menu bar app

It is optional and separate from Pocket: an update of Pocket doesn't replace an installed one. The number for [who is waiting for you](WORKSPACE.en.md#who-is-waiting-for-me) needs the app of 2.14.0 or later. Keeping your phone [quiet while you are at the Mac](WORKSPACE.en.md#when-you-are-alerted) and the [reminders on the Mac](WORKSPACE.en.md#reminders-on-the-mac) need the one of 2.15.0 or later. For OMP sessions, all of this also needs session discovery. Update Pocket first, then the app. Building it takes the source in `~/omp-pocket` and Apple's command line tools (`xcode-select --install`). Run these lines in Terminal.

```sh
cd ~/omp-pocket
build_dir="$(mktemp -d)"
./macos/build.sh "$build_dir"
mkdir -p ~/Applications
open "$build_dir" ~/Applications
```

Finder opens the folder with the new app and `~/Applications`.

- **To install it,** drag the app into `~/Applications` and open it. **Open at Login** in its menu starts Pocket when you log in.
- **To update it,** choose **Quit Menu Bar and Keep Service Running** in the old one, drag the new app into `~/Applications` in its place and open it.
- **To allow notifications,** click the OMP icon, choose **Turn on notifications…** and allow them when macOS asks. Once is enough. If the entry is back after a later update of the app, choose it again. If you have two different copies of the Pocket menu bar app on one Mac, such as one from your company and one of your own, each needs its own permission and each may remind you.

[Back to the README](../README.en.md) · [Ubuntu and WSL2](LINUX.en.md) · [Mac management in Chinese](RESTORE.md)
· [Security](../SECURITY.md)
