# Getting started with Pocket 2.9

[简体中文](WORKSPACE.md) · [README](../README.en.md) · [Mac](INSTALL.en.md) · [Ubuntu and WSL2](LINUX.en.md) · [Upgrades](#upgrade-and-roll-back)

**Try it offline.** Open `OMP-Pocket.html` from the extracted folder. Pick a question on Home, type a few words, then tap **Later**. Type `/home` to return. Refreshing resets the samples. The demo has no connection to a live computer.

**One running window.** Type `/attach` on the phone and run the full command in the original OMP session. With discovery off, `/mac` also opens the [sharing guide](SHARING.en.md).

**Already paired?** Keep your current icon and website data. Save open drafts, attachments and review notes first. Use the [upgrade instructions](#upgrade-and-roll-back) instead of running the installer again.

## First install

1. Follow the [Mac guide](INSTALL.en.md) or [Ubuntu and WSL2 guide](LINUX.en.md) to download and verify the ZIP against `SHA256SUMS` from the same release. Extract to a dedicated folder in your home directory, outside other projects and cloud storage.
2. Use a normal user account. Make sure Python 3.10 or later is installed. Prepare Homebrew on a Mac or apt on Ubuntu for system packages. On WSL2, do all steps inside the same Ubuntu distribution.
3. Choose one connection method below. For your own domain, first prepare the hostname, team name, email, AUD and tunnel token with [steps 4–6 of the Mac guide](INSTALL.en.md#4-choose-your-own-domain). The wizard asks for them. Preview dependencies without installing anything with `./omp-pocket install --plan` for Cloudflare or `./omp-pocket install --plan private` for a private address.
4. On a Mac, run `./omp-pocket install` from the extracted folder or double-click `Install Pocket.command`. macOS blocks the double-click the first time. The top of the [Mac guide](INSTALL.en.md) says how to allow it. The setup form is served temporarily on loopback. No browser? Run `./omp-pocket install --terminal` and select `cloud` or `private`. Keep passwords, tunnel tokens and provider keys out of the form. Check the list in the terminal and type `yes` to install missing tools.
5. The installer checks existing executables first. [toolchain.json](../scripts/toolchain.json) lists supported upstream binaries and digests for Bun, OMP and the connector. The wizard pins OMP 19.8.6. The manual guides also cover 19.6.1. You only need one. Sign in to your own model provider. In a second terminal, run `omp` and ask for a reply of “OK”. Real model calls can cost money.
6. Accept the start prompt or run `./omp-pocket start`. Use `./omp-pocket address` for your URL. Sign in from Safari and wait for Pocket before selecting **Share → Add to Home Screen**. Enable **Open as Web App**. Open that icon. It shows a device code. Compare it on the computer with `./omp-pocket pair`. Use `./omp-pocket add iPad` for a second device. Try `/lab` first, then use `/new` for real work.

If a tool is missing after setup, use the manual instructions for your platform. The existing `setup`, `doctor`, `start` and `check` commands still work. Fresh installs run tools automatically in an isolated workspace. The host owner can separately authorize native sessions. Pair only devices you control.

## Your own domain

In your Cloudflare account, configure your domain, an Access policy for your own email and the application AUD. Confirm that unauthenticated users cannot get through before starting a Tunnel to Pocket’s Unix socket. Follow the [Mac](INSTALL.en.md) or [Linux](LINUX.en.md) instructions. A subdomain of a domain you control works. There is no shared server, login or tunnel token. Only enter your tunnel token at the hidden terminal prompt.

## LAN or existing VPN

Use this option only for **fresh installs on a network you manage**. The phone must be able to reach a stable IPv4 address on the computer. Pocket accepts RFC 1918 networks and the `100.64.0.0/10` range used by some VPNs. It does not install a VPN. If the phone cannot reach the WSL2 guest directly, use the domain option.

1. Select private mode in the installer. With dependencies in place you can run `./omp-pocket setup-local`, then `./omp-pocket start`. Enter this computer’s address and a new, unique password of at least 16 characters and at most 72 UTF-8 bytes. The username is `pocket`. Host session discovery starts off. You choose what to share.
2. Caddy listens on the selected address over HTTPS on TCP 8443. Restrict access to your own devices or VPN. Never forward this port from the public internet. Leave the control socket private and keep public tunnel mode separate.
3. Locate `~/.config/omp-pocket/network-data/caddy/pki/authorities/local/root.crt`. Verify the source independently and transfer **only that public certificate** to your device over a trusted channel. Never copy the entire folder, a private key or `gateway.secret`. Stop and inspect the service if you cannot verify the certificate.
4. Install the profile on your device. Follow [Apple’s certificate trust instructions](https://support.apple.com/en-us/102390) under **Settings → General → About → Certificate Trust Settings** to trust your own root. Trust applies beyond Pocket. Protect the host’s private keys. If you do not want to manage a root certificate, choose the domain option. [How Caddy handles local HTTPS](https://caddyserver.com/docs/automatic-https).
5. Visit the exact URL from `./omp-pocket address`, such as `https://192.168.1.20:8443/`. Check for a valid connection before entering the password. Pair the device as above. Do not bypass a certificate warning.
6. To retire the site, revoke your devices, run `./omp-pocket stop`, then remove trust and the certificate profile on each device. Back up configuration before changing addresses, passwords or certificates. Setup leaves existing sites intact.

## Home and the terminal

Open a question or result from Home. Use **Next** to move through the current list, or use the back arrow to keep your place. [Try `/next` and `/back`](CONTINUE.en.md).

- **Smart start** opens Home on a fresh launch after pairing. Briefly switching apps keeps a live page in place. If the system discards the page or your login expires you may need to reconnect. A notification takes you to its original task. Turn off **Settings → Smart start** to start in the terminal.
- **To do** puts questions and results for review first. The host at the top is your destination. A list filter changes what you see. Check the terminal’s host name before sending. Approvals stay on the original computer.
- **Sessions and Files** let you find a conversation by title, project or ID. Saved rows lead to the original record. Browsing history does not start another process. A single accessible file opens directly. On a wide iPad, keep the session list, terminal and preview side by side. Swap pane order or adjust the divider by dragging or using arrow keys. Narrow screens stack the panels.
- **Terminal** is the icon at the top right. The shortcut bar keeps slash, Tab, arrows and Esc. Use `/home` to return, `/tasks` for this computer’s tasks and `/close` to close an idle Pocket window. If background work is still running there, Pocket tells you first. Terminals you started yourself stay open.
- **One task only.** In a native window launched by Pocket, tap progress or use `/close` → **Close after this task succeeds**. This is off by default. Return to Home, switch sessions or leave the page. Pocket waits for a saved result and no viewers, drafts, transfers or pending input. With background work left, it waits until that ends. A reply that ends with a question keeps the window. Use `/close` to cancel. Failure, interruption, another turn, removing the device that chose it or a service restart cancels the choice. Notifications and ordinary idle cleanup stay as configured. Check `/tasks` for results and `/resume` for history.

- **Search** with `/search words`, or tap the clock, then **Text**. Pocket looks through your own messages and the final replies of the sessions you may open, and reads every session by itself. A line says how many it has read. Tap **Keep searching** only when there are more than 32 results.
- **Short answers** appear under the last reply when OMP has finished and waits for you: **Yes, go ahead**, **Continue**, **OK** and **Approve**. One tap puts the words into the field, and you tap Send. A second tap takes them out. They stay away while OMP works or asks a question, and while the field holds your own words.

**Diagrams** appear in place as soon as OMP finishes an `svg`, `mermaid` or `mmd` block. Tap to zoom and tap again to fit. Choose **Source** to inspect the code. Copy code always takes the original source. Rendering stays on your device. Unsupported or unsafe content stays as code. If a diagram extends beyond the initial preview, choose **Load full reply**. Send “Diagram example” in the offline terminal to try it.

**Full screen**: Tap the expand button at the bottom right of a diagram. Pinch to zoom, drag to pan, or double-tap a detail to zoom in and again to reset. **Fit width** starts at the top of a tall diagram. Tap the percentage for actual size, **Fit** for the whole diagram, or **Done** to return to the conversation. Keyboard: `+` and `-` zoom, arrows pan, `0` fits, `1` restores actual size and `Esc` closes.

## Session results and Reader

- Tap the session title → **Session results** or enter `/artifacts`. Filter diagrams, tables, code or files. Use `/artifacts A07` to narrow the list. Open an item and choose **Go to source** or quote it into a draft. Going back keeps your search and list position.
- The index covers loaded OMP replies only. Turn numbers start at the first loaded question. Load earlier messages to extend the range. Files use existing permissions, show modification times and download only when opened. Only a matched version links to its original visible reply. Read-only sessions do not list files.
- Choose **Reader** in a reply’s actions, or use `/reader` for the latest completed reply. Expand **Original question**, move between replies or adjust the shared font size. Close to keep your previous place, or go to the current reply in the conversation.
- In a full-screen diagram, choose **Export → Save PNG**. Pocket renders the whole image locally in the current theme, up to 4,096 pixels per side. Copy image and system sharing appear on supported devices. Copy code still copies the source.

A trusted page retries on foreground or network return. After a host restart it allows 30 seconds for the same authorized workspace to return. With reading positions enabled, a uniquely identified message can restore your place. Names and short IDs alone are not matches. Pocket never automatically resubmits commands, attachments or approvals. If trust is revoked, a tab is superseded or no match is available, check the connection or choose the session manually.

## Open links and files in a reply

- `http` and `https` addresses in a reply open in a new window when you tap them. Pocket contacts nothing before that and loads no outside images. If the words of a link hide where it leads, the site’s name stands next to them. Addresses of the computer itself, such as `localhost`, stay plain text.
- A file that a reply gives as a link, or as code with its folder, opens in Pocket’s preview. The back arrow returns to the conversation. You can quote it, share it or save the original. Refresh to get a newer version.
- Only files that this reply names and that are inside this session’s folder can be opened. Hidden files and files named like passwords or keys can’t. Pocket says why. The limit is 48 MB. The types are those of `/get`, plus HTML as source text. Read-only sessions can’t open files.

## Finished tasks

Tap a finished task or its alert. An alert about Codex opens **Pending** instead, at the row of that reply. If the session is open, still ends with that result and there is no file or code change to show, you go straight to the start of that reply. Otherwise the saved result opens.

## Who is waiting for me

With several sessions open, you don't have to go through the windows to find the one that has finished and waits for you. The number beside the icon in the Mac menu bar says how many you haven't seen yet. Open the menu to see which sessions they are, how long ago they stopped and what they say. OMP windows and Codex on the same computer share one list. Pocket reads Codex only after you [tell it to](#add-codex).

**What counts as waiting.** A session that finished, asked you something, needs your approval or failed, as long as you haven't dealt with it. One that is still working doesn't count, and neither does one that you stopped yourself. When Codex stops halfway for an approval or a choice, Pocket can't see that and doesn't list it.

**In the menu.** Click the OMP icon in the menu bar. **Waiting for you** is at the top. When there is nothing to show, the menu has no such section. Each session takes two lines. The first has **OMP** or **Codex**, the name of the session and how long ago it stopped. The second has its question or the start of the reply. A failed one starts with **Failed**. The reason is in the session itself. Those you haven't seen come first, and the others are dimmed. Clicking a row does nothing. Answer in the session itself.

The number counts only what you haven't seen and goes away when you have seen everything. It is updated about every 20 seconds. The menu lists up to eight at a time and sums up the rest, such as “3 more”. Any of those that you haven't seen are listed when you open the menu again. Pocket first reads the OMP windows about 20 seconds after it starts, so they join the number a little later. It links them again one after the other, so in the first minute or two the number can be higher by one or a few. It usually falls back by itself.

While you are using the Mac, a finished reply usually just adds one to this number, and your phone stays quiet. For OMP this takes session discovery. With discovery off, a finished OMP reply rings at once. [When you are alerted](#when-you-are-alerted)

The menu bar app is [installed and updated](INSTALL.en.md#the-menu-bar-app) separately from Pocket. The one of 2.14 has the number but doesn't remind you of anything. An older one shows no number either.

**Which OMP windows are listed.** Session discovery has to be on, and the window has to be connected to this Pocket: with the command from `/attach`, through automatic sharing, or because Pocket opened it. It counts even if you never opened it on your phone. Discovery is off after a fresh install, so the menu shows none from OMP. To turn it on, stop Pocket, run `./omp-pocket setup`, answer `y` to “List live and saved Mac sessions?” and start Pocket again. Paired devices can then also preview the saved sessions of this Mac and resume them with its permissions. An installation for a private network can't change this, so its menu lists Codex only. Sessions in the separate workspace are not in the menu either. Look for them under **To do** on your phone.

### When you are alerted

All of this needs the [menu bar app](INSTALL.en.md#the-menu-bar-app) of 2.15.0 or later, and it has to be running. For OMP sessions, session discovery has to be on too, see **Which OMP windows are listed** above. With discovery off, they ring as soon as they have finished. After a restart of the computer, Pocket and the app come back when you log in only if **Open at Login** is on in the app's menu. Otherwise neither runs, and your phone gets no alerts until you open the app. If you start only Pocket, with `./omp-pocket start`, every finished reply rings at once. Your phone needs [alerts](INSTALL.en.md#8-install-the-web-app-and-pair-once), and so does an iPad or any other device.

**While you are at this Mac, a finished reply doesn't ring your phone.** When OMP is done, has failed or ends its reply with a question, no alert reaches the phone and usually only the number in the menu bar goes up. It is the same for Codex. A turn that you stop with Esc doesn't ring, and no progress alerts are sent.

**What still rings at once.** A question that OMP pops up, an approval, a revision that is back, and a window that was closed while it was working, even if you closed it. A session that isn't in the menu also rings as soon as it has finished. Those are the sessions in the separate workspace and, with session discovery off, all OMP sessions. While the menu says **OMP cannot be read**, OMP rings at once too.

**An OMP window that you never opened on your phone** doesn't ring there, as before. The Mac counts it and reminds you of it.

**When you leave, your phone rings once.** Everything that you haven't seen arrives as one alert. It shows the newest reply and ends with “2 more to see”. Each reply rings only this once, as soon as you leave. The 15 minutes of the next section have nothing to do with it. All of these count as leaving:

- The screen is locked or off. This counts at once.
- Five minutes without keyboard and mouse. If you sit and read for more than five minutes without touching either, the phone rings as well.
- You send a message, answer, approve or stop something on your phone after half a minute without touching the Mac. As soon as you touch its keyboard or mouse, you count as being there again.
- The menu bar app quits or hangs. This takes about a minute and a half.

**What doesn't ring when you leave.** Anything you saw in the menu, answered or read in Codex, and a finished window that you closed yourself. An alert that couldn't be sent because the Mac was offline isn't sent any more either, once you have seen the reply. If you have Pocket open on your phone for three seconds, what was finished before that no longer rings on that phone. The number and the reminder on the Mac stay. If it was that very session that you had open, they go as well. A window that Pocket closed by itself still rings. What hasn't rung for 24 hours doesn't ring any more, but the number stays.

**Lock the screen before you close the lid.** If you just close it, the Mac goes to sleep and Pocket with it. Whatever hasn't rung waits until you open the Mac, and then you are reminded there. To take the Mac with you, lock the screen first and close the lid a few seconds later.

**What Pocket can't tell**

- You read a reply in the OMP terminal and don't answer it. Pocket doesn't know. The Mac reminds you once when the time is up, and the phone rings once when you leave. Open the menu and look at it, and neither happens.
- A program that clicks or types for you doesn't count as you. UU Remote and the helper of a Logitech mouse (Logi Options+) do. Pocket doesn't know other remote desktops or mouse helpers, so your phone may ring while you work through one.
- With UU Remote, if this Mac's own screen is off, it counts as locked and the phone rings.
- Each computer knows only its own keyboard and mouse. While you sit at one, what finishes on another rings at once.
- For the first 45 seconds after Pocket starts, and for up to five minutes after the Mac wakes up, Pocket may not know whether you are there. A reply finished in that time doesn't ring yet. Touch the keyboard or mouse and it knows. After a wake, sending something from your phone does it too.

**What Pocket missed only adds to the number.** If Pocket was stopped, or couldn't read Codex, for more than five minutes, replies finished in that time usually just add to the number afterwards. It is the same for those that were already waiting when you updated to 2.15.0. The number stays as it was, and neither the phone nor the Mac alerts you to them again. Those of OMP that were to ring did so when they were finished.

### Reminders on the Mac

When you are at the Mac and haven't seen a reply 15 minutes after it was finished, the Mac shows one notification, without a sound. Replies that are due at the same moment share one, such as “3 sessions are waiting for you”. You also get it for a reply that already rang your phone and that you still haven't seen once you are back. Each reply is shown once. Clicking the notification opens the menu. If it is about a single reply, dismissing it counts as seen. Dismissing a shared one doesn't. It goes away by itself once you have seen the replies. If a reply has left the menu because you answered or closed the window, that takes about two minutes. While OMP or Codex can't be read, the notification stays.

**Allow notifications first.** Click the OMP icon in the menu bar, choose **Turn on notifications…** and allow them when macOS asks. macOS asks only once, and the app never brings up that question by itself. If you refused before, the same entry opens System Settings. Allow notifications there and don't set the alert style to “None”. Until then the Mac has only the number, and the entry stays in the menu. With reminders off there is no such entry.

**Change the time.** Click the OMP icon, choose **Reminders**, then **Off** or 5, 15, 30 or 60 minutes. Set any other number in Terminal.

| Command | What it does |
| --- | --- |
| `./omp-pocket remind` | Shows whether reminders are on, after how many minutes, whether notifications are allowed and whether you count as being at this Mac now. `remind status` does the same |
| `./omp-pocket remind 30` | Sets 30 minutes. Any whole number from 5 to 120 works |
| `./omp-pocket remind off` | Switches them off |

Changing the time never brings up a reminder at once. A reply that had already waited longer than the new time isn't shown on the Mac. It only has the number there. Your phone still rings for it when you leave.

**With reminders off,** only the notification on the Mac is gone. Your phone still rings when you leave. To have the phone ring as soon as a reply is finished, as it did before, quit the menu bar app. Then the number and the reminders are gone too, and Codex rings at once as well, [with one exception](#add-codex). With **Open at Login** on, it is back after the next login and you have to quit it again.

**Known limits**

- The menu lists up to eight at a time. If the reply you were reminded of comes after those, you may not see it there. Look at the first ones, then open the menu again.
- A reply that was finished in the last minute before you close the lid, and that Pocket had not read yet, only has the number if the Mac then sleeps for more than five minutes. Your phone still rings for OMP when you next leave, but not for Codex.
- When an OMP window lost its connection to Pocket and comes back, the Mac may remind you once more of an approval you saw or of a turn you stopped yourself.
- If Pocket was restarted while a reply waited for you to leave, its alert shows only the status, even with **Details**.
- If two copies of the Pocket menu bar app run on one Mac, each may remind you.
- If the clock of the computer was set back, then until it has caught up, something you have seen may still ring and Codex may ring late.

### Add Codex

Pocket doesn't read Codex unless you say so. To let it, run the first command below in Terminal, in the `~/omp-pocket` folder. A running service notices within half a minute, without a restart.

| Command | What it does |
| --- | --- |
| `./omp-pocket codex on` | Switches it on and says which folder Pocket reads, what it reads and what it doesn't. The folder is `~/.codex`, or the one in `CODEX_HOME` if you set that |
| `./omp-pocket codex` | Shows whether it is on, whether Codex can be read, how many sessions wait for you in all and how many of them you haven't seen |
| `./omp-pocket codex off` | Switches it off. The Codex sessions leave the lists within half a minute |

Pocket reads the short name of a session, its state, whether a message is queued, its last reply and when that was finished. It doesn't read the history of the conversation, with one exception that the [security page](../SECURITY.md#reading-codex) explains. Pocket itself changes nothing in the Codex folder.

**When Codex keeps its records elsewhere.** If `CODEX_SQLITE_HOME` in that terminal points to another folder, `./omp-pocket codex on` doesn't switch it on and says why. If the place was changed in Codex's own configuration, Pocket can't tell. New sessions then never show, or Pocket keeps saying that a file is missing.

**Which sessions are listed.** Those that you started with Codex in a terminal and used in the past seven days. Sessions started anywhere else, such as in an editor panel, are left out. So are archived sessions, subagents and sessions run by a program. A session is listed 20 seconds after it finished at the earliest, and not at all if it went on by itself in that time. The menu can take up to about a minute. If you already queued the next message in Codex, it reads **Queued** and isn't in the number.

**On your phone.** On a paired device, Home has a **Codex** group under **All** and **To do**. `/tasks` has it under **Pending**. It holds up to 12 sessions, each with its name, its state, and its question or the start of the reply. It is there only when there is something to show. Tap one and Pocket says **Answer in the Codex window on your computer**, or for one that reads **Queued**: **Queued. Codex gets to it when this session is open on your computer**. You can't answer from the phone. The Home of another computer that you have allowed shows these sessions too and names this computer when you tap one.

Codex sessions that you haven't seen are part of the number at **To do**, up to 12 of them. That number also counts other items and results from OMP that you haven't opened, so it can be higher than the one in the menu bar. Questions and results from OMP stay where they were. The offline demo has the group too, on Home and in `/tasks`.

**Alerts for Codex.** A phone with [alerts](INSTALL.en.md#8-install-the-web-app-and-pair-once) gets one when Codex has finished, asks you something or has failed. It says only **Codex has finished**, or with **Details** also the name of the session and the start of the reply. Like the list, it takes at least 20 seconds after the reply was finished. If you lock the screen and leave within those 20 seconds, it rings a little later, on its own. While you are at the Mac it waits [until you leave](#when-you-are-alerted). If you read the reply in the Codex window itself, it doesn't ring. Tap the alert to open **Pending** at the row of that reply. You still answer in the Codex window on the computer. A session whose next message is queued doesn't ring. When Codex stops halfway for an approval, Pocket can't see that, so nothing rings.

Your phone keeps only the newest alert of a session. While the menu bar app is running, if Codex goes on by itself while you are away and finishes again, the new alert takes the place of the old one, usually without a sound. It rings if Codex now asks you something or has failed. With the menu bar app of 2.14, Codex only has the number and the phone doesn't ring.

**Without the menu bar app.** If it isn't installed or isn't running, or on Linux, your phone rings each time Codex has finished, whether you are there or not. There is one exception: if the Codex window is in front at that moment, the reply counts as read and your phone doesn't ring, even if you have walked away. Before you leave Codex to its work, switch to another window.

### What counts as seen

This is about the number in the menu bar, the alerts and the **Codex** group. It also decides when a background window that Pocket opened starts to count as idle, on a computer without the menu bar app too. If you look at an OMP session in the menu, its alert no longer rings your phone if it hasn't yet. **Pending** on your phone stays as it is.

- Anything the menu has shown. Dismissing a notification on the Mac that is about a single reply counts too.
- An OMP session that you open on a paired device and keep in front for three seconds. Opening or ticking its latest result counts too. A question that pops up covers the session: it counts once you answer it, or tap **Later** and are back in the session.
- A Codex session that is in view on your phone for three seconds, or that you read in the Codex window itself. A reply that is finished after you have left, with the Codex window still in front, doesn't count as read while the menu bar app is running, and your phone rings. Without the app, Pocket can't tell that you have left: the reply counts as read and your phone doesn't ring.
- Everything you clear with **Mark all caught up**, including Codex. **Undo** takes that back, except for what you have seen in the menu or in the session itself. If Pocket was restarted in between, those come back as well.

If you only read a reply in the OMP window on the Mac, Pocket doesn't know. The number still counts it and you are still reminded of it until you open the menu, answer in that session or close the window. What you see on another computer's Home doesn't count as seen on this one.

What you have seen stays in the list until you answer, close the OMP window or 24 hours have passed since it finished. What you haven't seen stays for up to seven days. A background window that Pocket started or restored [closes by itself](STATUS.en.md#can-i-free-memory-from-the-phone), unless its reply ends with a question. Once you have seen the reply, that takes five idle minutes by default. If you haven't, the window stays, and the five minutes start only four hours after the reply was finished. It is like closing the window yourself: the session leaves the menu, seen or not, and its result stays under **To do** on your phone. Everything that was finished when Pocket first looked counts as seen, so there is no number right after an update from a version before 2.14.0 or right after you add Codex.

### When it cannot be read

When Pocket can't read something, it says so. It doesn't look as if nobody were waiting. The phone says **Your Mac cannot read Codex now. Run `./omp-pocket codex` on it to see why**. For a Linux or WSL2 host it says **Your Linux host** or **Your WSL2 host** instead. The reason itself is shown on the computer only and not sent to the phone. The menu has it after **Codex cannot be read:**, and `./omp-pocket codex` gives it in full, along with where the Codex folder is.

Most reasons say what to do. Where one tells you to use `chmod go-w`, add the path of that file or folder, such as `chmod go-w ~/.codex/state_5.sqlite`. Three of them need a few more words.

| The reason in `./omp-pocket codex` | What to do |
| --- | --- |
| A file **is a link, and Pocket does not follow links**, **is not a plain file** or **belongs to another user** | Pocket reads only plain files of your own in the Codex folder. Quit Codex first. Then put the file itself in place of the link, or make yourself its owner again. Move away what is not a plain file and open Codex once |
| **update Pocket and Codex** or **Codex has moved to** another file | Most likely an update of Codex has changed how it keeps its records, in a way that this version of Pocket doesn't know. Look for a [newer Pocket](#upgrade-and-roll-back). If there is none, you can use `./omp-pocket codex off`. Pocket reads the records of Codex 0.180.0. An older Codex may not work either and needs an update |
| **it took too long, Pocket tries again within ten minutes** | Nothing. Reading usually takes only a moment. Last time it still hadn't worked after a few seconds, so Pocket pauses to keep from getting stuck itself. Until then it lists no Codex sessions |

After **OMP cannot be read:** the menu says what to do as well, and Pocket keeps trying. If the line stays, run `./omp-pocket doctor` to see whether your version of OMP has been tested. **Cannot be read right now** on its own means that the Pocket service did not answer. Check it with `./omp-pocket status`.

## Several devices at once

Pair up to four browsers and use them side by side. No device signs another one out, and none has to take control first.

**Add a device.** Sign in on the new phone, iPad or computer. It shows an eight-character code. Open Pocket on a device you already paired. **iPad wants to join** appears at the top with a code. If both codes match, tap **Allow**, and the new device opens by itself within seconds. If they differ, or you are not adding a device, tap **Decline**.

- Safari on an iPhone or iPad suggests the Home Screen first. The new icon shows its code at once. To pair the tab itself, tap **Request device code**.
- If nothing appears at the top, close the keyboard and any open panel.
- A device is named after what it is, such as iPhone or iPad. Change that on the computer with `./omp-pocket rename DEVICE_ID NEW_NAME`.
- For the first device, or without a paired one at hand, run `./omp-pocket pair` on the computer.
- A page opened from another computer’s workbench cannot allow a new device. Use this computer’s own address.
- A pairing lasts 30 days. Renew it the same way.

**While several are in use**

- Replies, queued messages and **Pending** are the same on every device. What you read or answer on one is read or answered on all of them.
- Drafts, annotations and answers you have not submitted stay on the device where you wrote them. Use `/relay` to send a draft across.
- Messages sent from two devices at the same moment run one after the other. The computer transcribes one recording at a time.
- `/cancel` takes back the first queued message of the device you type it on. If you stop a task, what another device had lined up waits in the paused queue.
- A session in which another device has an unsent draft or attachment is not closed. Send or clear it there first.
- A computer that still runs Pocket 2.11 or older lets one device act at a time. Open `/tasks` and tap **Use this device instead**, or update that computer.
- `./omp-pocket devices` lists the devices and which of them are connected. `./omp-pocket revoke DEVICE_ID` removes one, together with the messages it still had in a queue. The others go on.

**Clear Pending with one tap.** Open `/tasks` and tap **Mark all caught up**. New results and replies that end with a question leave the list. Questions and approvals that OMP waits for stay, and so do paused queues. The sessions of [Codex](#add-codex) count as seen too but stay in the list. **Undo** in the same place brings them back. With more than 12 Codex sessions that you haven't seen, the next ones move up at once and there is no **Undo**.

## When OMP is closed

After a restart of the computer, or when a terminal window or OMP is closed, your phone says that the session was closed and at what time. A turn that was still running is marked **Interrupted**, and devices with alerts get one.

Open the same session on the computer again, for example with `omp --resume`. If it was open on your phone, it comes back within seconds, with your unsent text in the draft. Pocket does not open OMP for you and does not continue the interrupted task. Ask for it in the session.

- This covers native sessions that you opened from `/mac` and whose OMP connects to Pocket again, up to 12 of them, for up to 24 hours. A window shared with `/attach` has to be shared again.
- Sessions that you disconnected on the phone or stopped sharing with `/collab stop` stay away, and nothing is marked as interrupted.
- Attachments do not come back. Add them again.

## Diagram markup and long replies

- Open a diagram full screen, choose **Mark up** and drag to mark up to nine regions. Or use **By %** to enter positions and sizes relative to the full image, measured from the top left. Switch numbers to edit the notes. Pan or zoom with two fingers. Toggle markup off to pan with one finger. Clearing marks can be undone.
- **Export** saves the full PNG with numbered boxes. Notes are included in the draft, not printed on the PNG. **Ask** adds the image, coordinates, notes and source time to your existing draft in the same writable session. Nothing is uploaded until you send. Close the viewer to discard unstaged marks.
- Choose **Load full reply** in a conversation, Reader, preview or `/artifacts` to read beyond the initial 6,000 characters (32,000 for diagrams). Cancel or retry without losing the preview. The offline terminal accepts “Long reply example”.
- Each paired device can request the rest of a completed reply, in chunks of up to 32,768 UTF-16 units. The limit per reply is 262,144 units. The host keeps at most 6 MiB of extra text per session in memory. Older or larger replies, tests and read-only sessions may only have previews. Switching sessions, going offline or clearing the screen drops expanded text from the page.

## Usage and voice input

Tap the context meter or enter `/usage` or `/usage show`. Pocket does not start a model turn or reset anything. `/context` still shows only context. The command menu reflects the current session: in a native session, `/model` and `/effort` are for inspection. Change them in the original terminal.

- **Account limits** come from the selected host's `omp usage`, which may contact your configured providers. Windows, remaining balances, warnings at 10% or below and reset times appear when available. A past reset requires a refresh. Numbers identify accounts within this report only. Pocket does not guess the active account or send account IDs, emails, organization IDs or the raw report to the browser. Results are cached for 60 seconds; manual checks within 10 seconds reuse the last result. OMP can cache reports independently. Refresh does not clear the host cache. Check each account’s fetch time. No polling.
- **Session usage** comes from workspace statistics, the selected native snapshot plus subsequent messages, or only messages seen since attaching a shared session. Model steps include tool calls and are not a count of billed requests. Cached tokens may overlap input. Cost is an estimate. A dash means unknown, not zero.
- **Context** is the current model window, not lifetime usage. Read-only sessions, labs and older hosts only show the context the host already reported. The offline demo uses examples.

For a voice draft, choose the microphone, the session menu or `/voice` in a writable session. Check the destination computer. **Record** asks for microphone permission. Stop within 60 seconds or let Pocket stop it. You can also select an audio file your browser can decode, up to 60 seconds and 12 MB. Use WAV if the browser cannot determine the duration.

Only **Transcribe** sends encrypted audio to that computer for offline recognition. Keep Pocket in the foreground until the transcript is ready. Retry explicitly if disconnected. Locking the phone, leaving the page or switching sessions cancels transcription and clears the audio, with a note when you return. A finished transcript goes into the draft instead. Nothing is sent. If the draft can’t take it, open voice input in this session again to get it back. Closing the panel yourself or choosing **Start over** clears both. Pocket pipes audio to a short-lived local worker without creating an audio file. Closing or backgrounding cancels it. After a network loss, the worker stops about 5–6 seconds after the last renewal. If a transcript is too long, record shorter clips. Review and edit the transcript before choosing **Add to draft**. Existing text and attachments stay in place. The 2,000-character limit applies to the combined draft. Normal draft storage applies once added. Sending is a separate action.

**Optional setup:** Install [uv](https://docs.astral.sh/uv/getting-started/installation/) first and work as the user running Pocket. If `umask` prints `0002` on Ubuntu, run `umask 022` before you start. Run `uv tool install --managed-python --python 3.12 mlx-qwen3-asr` on Apple Silicon or `uv tool install --managed-python --python 3.12 qwen-asr` on Ubuntu / WSL2. Then run `uvx hf download Qwen/Qwen3-ASR-0.6B` and keep the default `~/.cache/huggingface/hub` cache. These setup steps need internet access. Skip them if voice input already works. Keep the default protected paths: `~/.local/share/uv/tools/mlx-qwen3-asr/bin/python` on Mac, `~/.local/share/uv/tools/qwen-asr/bin/python` on Linux. Protected means that only you can write there. If Pocket still asks you to install, run the install command again, then `chmod go-w ~/.local ~/.local/share ~/.cache` and `chmod -R go-w ~/.local/share/uv ~/.cache/huggingface`. Restart Pocket. Pocket does not download weights or use a cloud fallback. Keyboard dictation is a separate option handled by your operating system.

## When the tool directory looks empty

Check `./omp-pocket --version` and `./omp-pocket skills` on the host. In a writable native session, open `/skills` and `/health`. If OMP lists only session commands, Pocket can still show known local executables. A count of zero skills or MCP services says nothing about your access to a separate service.

If `profileUnavailable` persists on 2.15.0, confirm that Pocket and OMP run under the same user. Check both `omp render-system --no-project` and `omp render-system --no-project --tool-prompts` locally. Keep the output private. A bug report needs only the versions, exit status and which section is missing.

## Return to a project

On a host with native projects enabled, open [Project hub](HUB.en.md) from Home or send `/hub`. Search by project or session and pin up to three projects to Home. Preview a saved session before you decide to start it. For a single shared session, keep using `/attach`.

## Project materials

Type `/materials` on a host with native projects enabled. Save a file or a text excerpt. Select versions, choose **Draft** and review the target session before sending. [Collection and optional iCloud intake](MATERIALS.en.md)

## Team

Open **Team** on Home, or type `/agents` or `/team`. Check the host at the top. Team works on that computer only. It never starts new windows, resumes saved sessions or switches computers on your behalf.

**Let one session delegate.** Open a writable native host session. Choose **New assignment → One session**, pick the main session and enter a goal and instructions. Review the plan and tap **Use draft**. Edit the prompt in the terminal and send it when ready. OMP decides whether to delegate. This requires a model with access to the `task` tool in that host session. An isolated workspace cannot launch native agents.

When OMP reports child activity, Team and `/progress` show the role, state, elapsed time and available tool and token counts for up to 32 agents. Check the original session if progress is missing. A missing indicator does not mean the prompt failed.

**Assign separate sessions.** Open 2–4 writable sessions on one computer. Finish or set aside existing drafts, attachments, queues and approvals first.

1. Choose **New assignment → Parallel sessions**. Try “Check the dates for A03 and A07” as the shared goal.
2. Pick two different idle sessions. Ask one to list rows with no dates. Ask the other to check the source records. The assignment name is optional. Leave sensitive details out of it.
3. Tap **Review plan**, verify the host, session IDs and complete prompts, then confirm. Each session gets the shared goal and its own instructions. Existing permissions and model charges apply to each. Role labels do not restrict tools. Give each file a single writer if sessions share a directory. Use ordinary text only. Handle attachments, shortcuts and permissions in the original terminal.
4. Open a row to review progress or answer a question. Tap **Collect replies**, select verified answers and choose a destination. Read the preview. Long excerpts may be shortened. Only the selected text goes into the draft. Files, conversation history and permissions stay in their original sessions. **Use draft** leaves the final send to you.

**After a disconnect**, return to Team on the original device and check each receipt. Earlier prompts can keep running when a later send stops the batch. Open the original session before retrying any unconfirmed prompt. Use `/recover` to check individual commands or recover text as a draft. Pocket never resends the group automatically. If no matching receipt appears, inspect each destination first.

Assignments share the host’s 256-entry recovery log. Each destination takes one entry, kept for up to seven days. Only the device that sent them can view this grouping. Ordinary session visibility still applies. Unsubmitted plans stay in the current page. Copy them before reloading.

**Only a few lines visible after folding a Duo?** With the keyboard open, Safari can leave its address bar partway up the page. Pocket reduces the workspace to keep the input and Send button visible. Try dismissing the keyboard before continuing. For frequent use, open your paired Home Screen app. Keep the original icon and site data.

## Connect a second computer

Install the current version of Pocket on both computers. Keep separate addresses, logins, OMP installations and device permissions. Test login to both sites first. Replace the example origins below with HTTPS addresses you control.

On the computer serving your main icon, run

```sh
./omp-pocket hosts name Studio
./omp-pocket hosts add https://office.example.com Office
```

On the Office computer, run

```sh
./omp-pocket hosts allow https://main.example.com
```

Reload the original icon, type `/hosts` and select Office. Verify its address. Approve the new code **on Office**. If other devices are paired there, use `./omp-pocket add`. Reaching one computer from two different origins can require separate approval on the same phone. Configure native access, projects, model tools and notifications on each host. Enable notifications from each host’s own icon. Choose there whether they show task details.

Allow only exact origins you control. Code served by the approved console can use the permissions granted to its paired browser on the destination. Model credentials stay on the host. The overview reads available signed connections. It never signs you in during a background refresh. Authorized consoles can display host names, titles, pending tasks, the current step and one line of progress or result. Keep these screens private.

Prefer subdomains on a domain you control. Access expiry, separate cookie stores or browser rules for cross-site or private-network requests can block an overview. Keep Access and exact-origin checks enabled. Sign in at the target in the same browser first. If requests remain blocked, keep separate Home Screen icons. [Cloudflare’s CORS guidance](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/cors/).

To disconnect, run `./omp-pocket hosts deny https://main.example.com` on the destination. Review `./omp-pocket devices` there and use `./omp-pocket revoke DEVICE_ID` for the matching device. On the main computer run `./omp-pocket hosts remove https://office.example.com`, then refresh. Removing a shortcut alone leaves device trust intact.

## Recover or hand off work

Open [Task receipts and host resources](STATUS.en.md) for connection checks and idle windows. `/recover` lists up to seven days of records tied to the original device and session. The host retains at most 256 records. Finished tasks drop their command text from this log. OMP keeps its own conversation history. Queued, failed or uncertain text can remain encrypted on the host. Keep passwords and secrets out of prompts.

- **Two devices reconnecting together**. Open `/recover` on the original device. Only the device that sent a queued message can recover it. The others don’t see it.
- **Held queue**. Reopen the original session and choose **Restore as paused**. Check the order in `/queue` and explicitly resume.
- **Delivery uncertain**. Check the original conversation and files first. To retry, recover the draft, review it and send it yourself. Pocket never automatically resends an ambiguous message.
- **Device handoff**. Type `/relay` in the original conversation and choose a paired recipient. Pocket holds an encrypted copy on that host for 15 minutes. Open the same session on the recipient and import it there. Resolve conflicts with existing drafts first. Import does not submit a message, transfer attachments or grant permissions. The sender can withdraw a pending copy.
- **Storage warning**. Keep the original files and check space, ownership and backups on the host. Keep keys with their encrypted files. Recovery cannot revive a terminated model process.

## Upgrade and roll back

Save drafts and attachments, finish tasks and approvals and close idle windows. Check the host with `./omp-pocket status`. Version 2.9.2 and later need Bun 1.4.5 or newer, so update Bun first: [Mac](INSTALL.en.md#update-or-stop) or [Ubuntu and WSL2](LINUX.en.md#update-and-roll-back). Back up the entire application and the separate private configuration and work folders on encrypted storage.

**Coming from 1.x**. Follow [the Mac update instructions](INSTALL.en.md#update-or-stop) or [the Linux guide](LINUX.en.md). Verify the ZIP and sums from one release. Stop the old service, preserve the original folder and place the new version at the same path. Install dependencies from the lockfile and start the service. Keep the original website data. Refresh from the session details on the phone and confirm the version. No new domain, pairing or project access is needed.

**From a 2.0 ZIP installation**. In your dedicated application directory use `./omp-pocket update --check`. When a newer release is available, run `./omp-pocket stop`, then `./omp-pocket update`. It checks the release's identity and digests, stages it and asks before switching. Afterwards run `cd ~/omp-pocket` and `./omp-pocket start`. Without the `cd`, the window stays in the replaced folder and keeps using the old version. `./omp-pocket update --rollback` switches to the previous verified code directory the same way if it is unchanged. These commands do not restore data. Git checkouts and managed installations use their existing deployment process. After a switch, check startup settings, the installed menu bar app if used, and the active version. Keep both versions until you have tested your original icon.
