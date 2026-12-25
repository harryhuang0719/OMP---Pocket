# OMP Pocket

[简体中文](README.md) · **English** · [Mac setup](docs/INSTALL.en.md) · [Ubuntu / WSL2](docs/LINUX.en.md) · [Commands](docs/INSTALL.en.md#everyday-commands) · [Changes](docs/RELEASE.md)

You're halfway to the elevator when OMP asks, “Want me to add a regression test?”

**Pull out your phone. “Yes. Check the cursor position, too.”**

OMP Pocket is a self-hosted companion for [Oh My Pi (OMP)](https://omp.sh/). Your computer runs the task. Answer a question on your iPhone, review the changes side by side on your iPad, then pick up the same session at your desk.

![A code session and a spreadsheet revision in OMP Pocket. Leave your desk. Keep the session.](docs/showcase/cover-en.webp)

**[v2.4.0 · Project hub](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.4.0)**  What needed your answer while you were away? Open `/hub` to check one project’s questions, sessions, materials and results. Pin up to three projects to Home. [Try the offline walkthrough](docs/HUB.en.md)

Lost signal after tapping Send? Check `/recover` before sending again. Open `/health` to check the connection or `/resources` to release idle Pocket windows. [See the three screens](docs/STATUS.en.md).

Want just one window? Type `/attach` on the phone and paste the full command into the original OMP session. History can stay off. [See the steps and connection states](docs/SHARING.en.md).

**Collect before starting a session.** Type `/materials` on a host with native projects enabled. Keep files, excerpts and versions across sessions. Pick files directly on Mac, Ubuntu or WSL2, or opt into a dedicated iCloud intake folder on Mac. [Try project materials](docs/MATERIALS.en.md) · [Upgrade the host and refresh your app](docs/WORKSPACE.en.md#upgrade-and-roll-back)

## Try it in a minute

[Download the demo ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.4.0/OMP-Pocket-2.4.0.zip), unzip it on your computer and open `OMP-Pocket.html`. The sample files and scripted replies run locally. **No installation, login or domain required.** GitHub shows the HTML source if you open the file there.

**Open the question about A03 and A07.** Type “Keep those rows on a separate sheet” and tap **Later**. Go back to Home and open **Samples.csv**. The sheet sits alongside the conversation that produced it. The screenshots below use the included sample.

<p align="center">
  <a href="docs/showcase/home-en.webp"><img width="248" src="docs/showcase/home-en.webp" alt="Home shows two questions and two results to review"></a>
  <a href="docs/showcase/decide-en.webp"><img width="248" src="docs/showcase/decide-en.webp" alt="Reply to the missing dates question"></a>
  <a href="docs/showcase/sheet-en.webp"><img width="248" src="docs/showcase/sheet-en.webp" alt="Read the sample spreadsheet beside the original exchange"></a>
</p>

Once paired, a cold start shows decisions across your connected computers. A brief trip to another app keeps your session in place. Tap the terminal icon to type a command. Already using Pocket? [Upgrade in place](docs/WORKSPACE.en.md#upgrade-and-roll-back).

Try [finding a missing date](#catch-the-missing-date) or [asking about a line of code](#follow-a-line-of-code).

## One spreadsheet, two checks

A03 and A07 have no dates. Ask one session to find the missing values and a second to check the source. Read both answers before deciding what to do.

Open **Team → New assignment** in the offline demo. Enter “Check the dates for A03 and A07.” Choose another idle session for the second role. Tap **Review plan**, read each prompt, then tap **Try dispatch**. The example uses fixed replies and works offline.

<p align="center">
  <a href="docs/showcase/team-en.webp"><img width="248" src="docs/showcase/team-en.webp" alt="Native agents and available sessions"></a>
  <a href="docs/showcase/dispatch-en.webp"><img width="248" src="docs/showcase/dispatch-en.webp" alt="Review the exact prompt for each destination"></a>
  <a href="docs/showcase/replies-en.webp"><img width="248" src="docs/showcase/replies-en.webp" alt="Choose which replies to quote and preview the draft"></a>
</p>

Once connected, type `/agents`. Ask one OMP session to delegate or assign separate tasks to 2–4 sessions on the same host. Pick the replies to quote. You can edit the draft before sending it. [How Team handles permissions and disconnects](docs/WORKSPACE.en.md#team)

## Connect your own computer

Download [OMP-Pocket-2.4.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.4.0/OMP-Pocket-2.4.0.zip) and [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.4.0/SHA256SUMS) from the same release. Real work uses your own OMP installation and model account. Choose how to reach your computer.

- **From outside your network** use your domain, email and Cloudflare account. Limit access before you connect the tunnel.
- **On your LAN or existing VPN** you can skip the domain. You need a stable private address, a separate password and a trusted certificate. Read the [private connection guide](docs/WORKSPACE.en.md#lan-or-existing-vpn) first.

Verify and extract the ZIP. On a Mac, double-click `Install Pocket.command`. In a terminal, run `./omp-pocket install --terminal`. The installer asks before adding missing tools. You handle your own domain, model login and pairing. [Installer and multi-host guide](docs/WORKSPACE.en.md)

| Where OMP runs | What to prepare | Start here |
| --- | --- | --- |
| Apple silicon Mac | Sign in to OMP in Terminal | [Set up a Mac](docs/INSTALL.en.md) |
| Ubuntu 22.04, 24.04 or 26.04 | A regular user's home directory | [Install and verify on Ubuntu](docs/LINUX.en.md) |
| WSL2 on Windows | Ubuntu with systemd | [Check WSL2 settings](docs/LINUX.en.md#before-starting-in-wsl) |

**Need a domain?** [Step 4](docs/INSTALL.en.md#4-choose-your-own-domain) explains how to register one or use a domain you already control.

**Using WSL2?** Run OMP and Pocket as the same user inside one Ubuntu distribution. The phone now labels this host WSL2. Native Windows sessions stay separate.

**Language** Tap the session title or the three dots. Choose **Auto**, **中文** or **English**. You can also choose before pairing. Each browser remembers its own choice. [See settings](docs/INSTALL.en.md#language)

<details>
<summary>See the same session in Chinese and English</summary>

![The interface switches languages while the session ID, working directory and draft stay put.](docs/showcase/language-en.webp)

</details>

<details>
<summary>Where do I find sessions on Linux and WSL2?</summary>

Automated tests run in arm64 Ubuntu VMs. A separate WSL2 x64 and iPhone test on v1.9.0 covered pairing, `/lab` and a live conversation. After upgrading, check your own phone and test sleep and wake on your PC.

- Run Pocket and OMP as the same Linux user in the same Ubuntu distribution. The host label is Linux or WSL2. The `/mac` command works on both. Native Windows sessions stay separate.
- The Linux workspace has five file tools and no shell. Native sessions need separate permission on the host. Pocket can't prevent sleep on Linux.
- Keeping a Mac online too? Use a separate subdomain, tunnel and pairing for each computer.

![The Ubuntu session list, file tools and optional systemd user service.](docs/showcase/ubuntu-en.webp)

</details>

**Pair once.** Get a reply from OMP on your computer. If you choose Cloudflare, limit Access to your own email before you connect the tunnel. In Safari, sign in and choose **Share → Add to Home Screen**. Turn on **Open as Web App**. Launch the new icon, request a device code and verify it on your computer with `./omp-pocket pair`. Already paired? Keep using the original icon.

## Pick up where you left off

**Five new messages. Where do you start?** Open **Sessions → Unread** or type `/unread all`. Three messages in one session, two in another. Tap **Reconnection** to read from its first new question. Tool output stays out of the count.

<p align="center">
  <a href="docs/showcase/sessions-en.webp"><img width="286" src="docs/showcase/sessions-en.webp" alt="Two sessions with three and two unread messages"></a>
  <a href="docs/showcase/session-first-en.webp"><img width="286" src="docs/showcase/session-first-en.webp" alt="The first new question after reconnecting"></a>
</p>

**Try it offline.** Open `OMP-Pocket.html`, tap the terminal icon, type `/unread all` and tap **Try multiple sessions**. Open a session, then tap its divider to dismiss that count. The other session is still on the list.

In a single session, use `/unread`. **Go back** restores your previous line. **Latest** jumps to the end. Your drafts stay with each session. [Reading preferences](docs/INSTALL.en.md#unread-sessions) · [Find a bookmark with `/bookmarks`](docs/showcase/books-en.webp) · [Check `/progress`](docs/showcase/work-en.webp)

## Bring several replies into one draft

Open **Import review** in the offline demo. Enter `/quote`, pick the last reply, then the first question. Tap **Selected 2** to see which comes first.

<p align="center">
  <a href="docs/showcase/pick-en.webp"><img width="286" src="docs/showcase/pick-en.webp" alt="Three messages selected across two turns"></a>
  <a href="docs/showcase/cite-en.webp"><img width="286" src="docs/showcase/cite-en.webp" alt="Preview in conversation order, with speakers and times"></a>
</p>

Already writing? Tap the three dots beside a message and choose **Select messages**. Your draft stays at the top. Filter older turns with `/quote date`. Copy keeps the full text. **Quote in draft** adds the selection so you can finish your question before you send it.

## Find that exchange

Open **Import review** in the demo and enter `/outline date`. Tap a question or a reply to jump to the original message. You can also tap the session title and choose **Conversation outline** while keeping your draft. Try `A03` to find the exact row.

<p align="center">
  <a href="docs/showcase/outline-en.webp"><img width="292" src="docs/showcase/outline-en.webp" alt="Two matches for date in the conversation outline"></a>
  <a href="docs/showcase/result-en.webp"><img width="292" src="docs/showcase/result-en.webp" alt="Selecting A03 jumps to the corresponding table row"></a>
</p>

In a long conversation, **Go back** returns to your previous reading position. **Latest** follows incoming messages. When connected, load earlier messages in the outline to reach older turns.

## Catch the missing date

Open **Import review** in the offline demo. Two of eight records have missing dates. Try fixing A03.

1. Enter `/review`. Tap **Choose file** and open `Samples.csv`.
2. Select **B4**, then **D4**. Choose **Comment**. Write “Check A03's collection date and update its status.” Tap **Save note**.
3. Choose **Draft request**, read the request and select **Simulate send**. Open **Ready for review** or enter `/accept`.

<p align="center">
  <a href="docs/showcase/table-en.webp"><img width="392" src="docs/showcase/table-en.webp" alt="Split view with the conversation and A03's empty date field"></a>
  <a href="docs/showcase/review-en.webp"><img width="392" src="docs/showcase/review-en.webp" alt="B4 now reads 12/02, C4 still reads 12/04, and D4 has an updated status"></a>
</p>

**Check C4, too.** B4 should now read `12/02` and D4 should show the updated status. C4 should still read `12/04`. Approve each item with **Approve** or send it back with **Revise**. Only unresolved comments go into the next request. Reload to reset the demo.

## Follow a line of code

Switch to **Mobile layout** in the demo. Enter `/changes`, open `draft.test.ts` and choose **Quote lines**. Set both fields to 3 and tap **Add to draft**. Add your question. **Go to source** jumps back to the original message.

![Quote a line in the draft.test.ts patch and ask OMP whether the cursor survives a session switch.](docs/showcase/code-en.webp)

## Once you're connected

| Command | On your phone |
| --- | --- |
| `/agents` | Assign work, follow agents and collect selected replies in a draft |
| `/home` | Review questions, results and active work |
| `/hosts` | Check the destination and switch between separately paired computers |
| `/health` | Check the connection, host version and OMP. Copy a report with no conversation content |
| `/resources` | Check memory, set the idle period and release idle Pocket windows |
| `/hub` | Open a registered project. Requires native creation and control of the host. [Project hub](docs/HUB.en.md) |
| `/recover` | Check up to seven days of receipts. Restored queues stay paused. Uncertain messages can be recovered as drafts |
| `/relay` | Offer a draft or file review to another paired device for 15 minutes |
| `/new` | Start a session. Use `/project` to choose a registered directory |
| `/attach` | Get the command to run in an OMP window on your computer to share that session |
| `/mac` | See the sharing guide by default. With discovery on, preview history and choose **Resume session** to start a background window |
| `/unread all` | See open sessions with new messages and jump to the first one |
| `/unread` | Jump to the first new message and keep your place |
| `/bookmarks` | Find a note, reopen the original or quote it |
| `/progress` | Check the latest run and its files |
| `/quote` | Select messages, preview them and append them in conversation order |
| `/outline` | Jump between questions and replies. Use `/find` to include tool output |
| `/tasks` | See questions, progress and results. Enable alerts with `/notify`. System approvals and sign-ins stay on the computer |
| `/queue` | Reorder pending messages. Use `/steer` to add instructions to a running task |
| `/preview` | Read files alongside the conversation. Narrow screens stack the panes. Use `/get` to retrieve originals |
| `/resume` | Find a session. An iPad can follow along or take control. Use `/handoff` to pass a workspace to your computer |
| `/close` | End an idle Pocket-owned window. Files, history and terminals you opened yourself stay intact |

## Your computer, your access rules

**Keep the host online and awake with Pocket running.** You supply the host, model account and access policy. Skills, MCP servers and private knowledge bases require their own setup and permissions. Downloading Pocket gives you no access to someone else’s sessions or credentials.

- `/lab` checks the connection with scripted replies. On a fresh install, `/new` runs tools automatically (YOLO) in a separate workspace. It uses your model account and can incur charges.
- Native mode requires a separate opt-in on the host. A paired device in control can use that OMP session's file and tool permissions. Pair only devices you trust.
- [Get a domain and set up the Mac](docs/INSTALL.en.md) · [Everyday commands](docs/INSTALL.en.md#everyday-commands) · [Security and revocation](SECURITY.md)

## Tell me where you got stuck

A concrete story helps. “I reviewed three lines on the train and lost my place at my desk” is a great starting point. Use demo data for reports. Please [report security issues privately](SECURITY.md).

[Quick guide](Open%20Pocket.html) · [Contributing](CONTRIBUTING.md) · [Tests · 中文](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

[MIT licensed](LICENSE). Commercial use, modification and redistribution are welcome. Keep the copyright and permission notice. OMP Pocket is an independent project. Thanks to [Oh My Pi](https://github.com/can1357/oh-my-pi) and the [projects behind our components and icon](THIRD_PARTY_NOTICES.md).
