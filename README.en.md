# OMP Pocket

[简体中文](README.md) · **English** · [Mac setup](docs/INSTALL.en.md) · [Ubuntu / WSL2 preview](https://github.com/harryhuang0719/OMP---Pocket/blob/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4/docs/LINUX.en.md) · [Commands](docs/INSTALL.en.md#everyday-commands) · [Changes](docs/RELEASE.md)

You're halfway to the elevator when OMP asks, “Want me to add a regression test?”

**Pull out your phone. “Yes. Check the cursor position, too.”**

OMP Pocket is a self-hosted companion for [Oh My Pi (OMP)](https://omp.sh/). Your computer runs the task. Answer a question on your iPhone, review the changes side by side on your iPad, then pick up the same session at your desk.

![A code session and a spreadsheet revision in OMP Pocket. Leave your desk. Keep the session.](docs/showcase/cover-en.webp)

**[1.10.0 · Unread sessions](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v1.10.0)**　Three sessions running. Which one replied? Type `/unread all` and pick up at the first new message. [Try it](#pick-up-where-you-left-off)

> **Linux development branch.** Use Code → Download ZIP here to try this revision. The Linux links below retain the earlier pinned build.

## Try it in a minute

[Download the demo ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v1.10.0/OMP-Pocket-1.10.0.zip), unzip it on your computer and open `OMP-Pocket.html`. The sample files and scripted replies run locally. **No installation, login or domain required.** GitHub shows the HTML source if you open the file there.

Try [finding a missing date](#catch-the-missing-date) or [asking about a line of code](#follow-a-line-of-code).

## Connect your own computer

Bring your own model account, domain, email and Cloudflare account. Pick the computer that **runs OMP**.

| Computer | Download | Start here |
| --- | --- | --- |
| Apple silicon Mac | [1.10.0 stable](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v1.10.0/OMP-Pocket-1.10.0.zip) · [Checksum](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v1.10.0/SHA256SUMS) | [First install](docs/INSTALL.en.md) · [Update](docs/INSTALL.en.md#update-or-stop) |
| Ubuntu 22.04, 24.04 or 26.04 | [Linux preview](https://github.com/harryhuang0719/OMP---Pocket/archive/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4.zip) | [Install under your Linux home folder](https://github.com/harryhuang0719/OMP---Pocket/blob/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4/docs/LINUX.en.md) |
| WSL2 on Windows | [Same Linux preview](https://github.com/harryhuang0719/OMP---Pocket/archive/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4.zip) | [Check Ubuntu and systemd first](https://github.com/harryhuang0719/OMP---Pocket/blob/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4/docs/LINUX.en.md#1-choose-the-computer) |

**First time on a Mac?** Follow the [setup guide](docs/INSTALL.en.md). [Step 4](docs/INSTALL.en.md#4-choose-your-own-domain) walks you through buying a domain or using one you already control.

**On Ubuntu or WSL2?** Start with the [Linux guide](docs/LINUX.en.md). Install OMP inside Linux and pair using your own domain and tunnel. This branch is for testing. Native Windows sessions stay separate.

**Language** Tap the session title or the three dots. Choose **Auto**, **中文** or **English**. You can also choose before pairing. Each browser remembers its own choice. [See settings](docs/INSTALL.en.md#language)

<details>
<summary>See the same session in Chinese and English</summary>

![The interface switches languages while the session ID, working directory and draft stay put.](docs/showcase/language-en.webp)

</details>

<details>
<summary>What changes on Linux, and why is the tab called Mac?</summary>

The Linux download above is pinned to [`3f69fb6`](https://github.com/harryhuang0719/OMP---Pocket/commit/3f69fb6346c672cd25a937f1fd1a0c1ee3374aa4). We've tested all three Ubuntu releases in arm64 virtual machines. **WSL2 x64 on Windows and a physical phone still need hands-on testing.** [See the test coverage](https://github.com/harryhuang0719/OMP---Pocket/pull/1).

- Run Pocket and OMP as the same Linux user in the same Ubuntu distribution. **Mac** and `/mac` refer to that host. Native Windows sessions stay separate.
- The Linux workspace has five file tools and no shell. Native sessions need separate permission on the host. Pocket can't prevent sleep on Linux.
- Keeping a Mac online too? Use a separate subdomain, tunnel and pairing for each computer. The Linux download contains `docs/LINUX.en.md`.

![The Ubuntu session list, file tools and optional systemd user service.](docs/showcase/ubuntu-en.webp)

</details>

**Pair once.** Get a reply from OMP on your computer. Use a domain you control, limit Cloudflare Access to your own email and connect the tunnel. In Safari, sign in and choose **Share → Add to Home Screen**. Turn on **Open as Web App**. Launch the new icon, request a device code and verify it on your computer with `./omp-pocket pair`. Already paired? Keep using the original icon.

## Pick up where you left off

**Five new messages. Where do you start?** Open **Sessions → Unread** or type `/unread all`. Three messages in one session, two in another. Tap **Reconnection** to read from its first new question. Tool output stays out of the count.

<p align="center">
  <a href="docs/showcase/sessions-en.webp"><img width="286" src="docs/showcase/sessions-en.webp" alt="Two sessions with three and two unread messages"></a>
  <a href="docs/showcase/session-first-en.webp"><img width="286" src="docs/showcase/session-first-en.webp" alt="The first new question after reconnecting"></a>
</p>

**Try it offline.** Open `OMP-Pocket.html`, type `/unread all` and tap **Try multiple sessions**. Open a session, then tap its divider to dismiss that count. The other session is still on the list.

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
| `/new` | Start a session. Use `/project` to choose a registered directory |
| `/attach` | Get the command to run in an OMP window on your computer to share that session |
| `/mac` | Preview history if the host allows it. Only **Resume session** starts a background window |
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
