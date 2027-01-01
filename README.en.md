# OMP Pocket

[中文](README.md) · [Demo](#try-it-in-a-minute) · [Setup](#what-you-need) · [Update](#update-or-roll-back) · [Commands](#command-reference)

You're in the elevator when OMP asks, “Two rows have no dates. Drop them?”

**You open the sheet on your phone. “Keep both. Flag them for review.”**

OMP Pocket is a self-hosted mobile companion for [Oh My Pi (OMP)](https://omp.sh/). Tasks run on your Mac, Ubuntu or WSL2 host. Answer from your iPhone, check a file beside the conversation on iPad and pick up the same session at your desk.

**[v2.15.0 ZIP](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip)** · [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) · [Release notes](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.15.0)

![A dark terminal on an iPhone and a spreadsheet revision on an iPad in OMP Pocket](docs/showcase/cover-en.webp)

**New in v2.15.0.** With the optional menu bar app running and session discovery on, a finished OMP reply doesn't ring your phone while you are using your Mac. The number in the menu bar goes up, and after 15 minutes the Mac reminds you once. When you lock the screen or leave, everything you haven't seen arrives on your phone as one alert. Once you have switched Codex on, it alerts your phone too. The menu bar app has to be replaced this time. Since 2.14, the number beside its icon says how many sessions wait for you that you haven't seen yet, the menu shows which ones and what they say, and a background window stays open while you haven't seen its result. OMP sessions are listed when session discovery is on. One command adds Codex sessions from a terminal on the same computer, and your phone shows those too. Since 2.13.0 a search reads your whole history in one go, and a finished reply has a few short answers under it. [How it works](docs/WORKSPACE.en.md#who-is-waiting-for-me) · [All changes](docs/RELEASE.md)

## Try it in a minute

[Verify and extract the ZIP](#install-on-your-computer) on your computer, then double-click **`OMP-Pocket.html`**. The demo works offline with sample files and scripted replies. Reload to start over. You can skip OMP setup, model sign-in and domain registration for the demo.

1. Open **To do** and pick the question about missing dates for A03 and A07. Type “Keep both rows for now.” Leave it unsent.
2. Tap **Next**. Pick iPad in the second question. Tap **Next** again to inspect `Samples.csv`.
3. Tap the back arrow to return to **To do**. Reopen the first question. Your text is still there. Review it, then tap **Submit answer**.

<p align="center">
  <a href="docs/showcase/home-en.webp"><img width="31%" src="docs/showcase/home-en.webp" alt="Home lists three items that need a reply and two results to review"></a>
  <a href="docs/showcase/flow-en.webp"><img width="31%" src="docs/showcase/flow-en.webp" alt="Your first draft stays in the answer field while Next is available above it"></a>
  <a href="docs/showcase/sheet-en.webp"><img width="31%" src="docs/showcase/sheet-en.webp" alt="Check the missing dates against the original spreadsheet"></a>
</p>

Next stays within the list you started on that host. It never submits an answer, grants approval or resumes a paused queue. Text and single-choice drafts stay on this page. Multi-select changes sync with OMP as you select them. Save unfinished answers before reloading, switching devices or handing over control.

## Do I need to start a session on my computer first?

**You can start one from your phone.** Keep your computer awake, online and running the Pocket service. Tap the terminal icon at the top right of Home to enter the commands below.

| What you want to do | Where to start |
| --- | --- |
| Check your connection | Enter `/lab` and send a message. The reply is scripted and uses no model credits. |
| Start real work | Enter `/new Import check`. On a fresh install, tools run automatically (YOLO) in a separate workspace. This uses your model account and may incur charges. |
| Join a running session | Enter [`/attach`](docs/SHARING.en.md) on the phone. Paste the **entire command into the original OMP session** on the computer. Keep the address and port. Choose **Read only** to see new output, or **Control** to send messages. |
| Get back to a session | Use `/resume`. If the host allows history discovery, `/mac` previews saved sessions. Only **Resume session** starts a background window. |
| Work in a registered project | Enter [`/hub`](docs/HUB.en.md). The host must allow session discovery and native creation. To share just one window you can keep both off. |

**When you finish**, use `/close` to close an idle window that Pocket started. Your files and history remain. If background work is still running there, you decide whether to keep the window or stop the work with it. A terminal you opened on the computer stays open. To end a share, type `/collab stop` in that OMP session.

## What you need

### Choose how to connect

| Where you use Pocket | What to prepare |
| --- | --- |
| Away from home, including cellular data | A domain you control, a Cloudflare account and an email address. [Register a domain or reuse a subdomain](docs/INSTALL.en.md#4-choose-your-own-domain). Restrict Access to your email before connecting the tunnel. |
| On your LAN or an existing VPN | A fresh install can use [private HTTPS](docs/WORKSPACE.en.md#lan-or-existing-vpn) without a domain. Your phone needs a route to a stable private address, a separate password and a certificate you verify and trust. |

Your computer hosts Pocket. You don't need to rent a server. Domain registration and model calls can cost money. You supply your own address, model account and access to any tools or services.

### Install on your computer

Put `OMP-Pocket-2.15.0.zip` and `SHA256SUMS` from the same release in an empty folder. Open a terminal there. Run the command for your platform and look for `OK` before extracting. If verification fails, download both files again. **Just looking around? [Open the demo](#try-it-in-a-minute) after extraction.** Already have Pocket? Follow the [upgrade steps](#update-or-roll-back).

**Apple silicon Mac**

```sh
shasum -a 256 -c SHA256SUMS
```

Use the [Mac guide](docs/INSTALL.en.md) to prepare Homebrew and Python 3.10 or newer. Move the extracted `omp-pocket` folder into your home directory and run `cd ~/omp-pocket && ./omp-pocket install` in Terminal. You can also double-click `Install Pocket.command`. macOS blocks it the first time, and the top of the guide says how to allow it.

**Ubuntu or WSL2**

```sh
sha256sum -c SHA256SUMS
```

The [Ubuntu and WSL2 guide](docs/LINUX.en.md) covers Ubuntu 22.04, 24.04 and 26.04. As a regular user, extract into your Linux home folder, enter `omp-pocket` and run `./omp-pocket install --terminal`.

On WSL2, run OMP and Pocket as the same user in one Ubuntu distribution with systemd. Keep it running. Native Windows sessions stay separate. The Linux workspace has five file tools, no Bash and no macOS system sandbox.

### Start OMP and Pocket

1. The [setup wizard](docs/WORKSPACE.en.md#first-install) lists missing tools. Choose `cloud` for your domain or `private` for a local network. Confirm the installation and sign in to your model provider.
2. Run `omp` in a second terminal and ask it to reply “OK”. Once it answers, return to the wizard to finish setup and start Pocket.
3. Run `./omp-pocket address` from the install folder for the URL to open on your phone.

## Connect your phone

### Add Pocket to your Home Screen

Sign in to your site in Safari on iPhone or iPad. **Wait until Pocket appears**, then choose **Share → Add to Home Screen** and turn on **Open as Web App**. Already paired? Keep the original icon. [Installation steps](docs/INSTALL.en.md#8-install-the-web-app-and-pair-once)

### Pair once

Launch the new icon. It shows an eight-character device code. Run `./omp-pocket pair` in the Pocket folder on your computer and check the code before confirming. Check versions with `/health` and try `/lab` on the phone. Keep device codes, login codes and tokens private.

To add another phone or an iPad, sign in on it, compare the code on a device you already paired and tap **Allow**. Up to four can be used at the same time. [Several devices at once](docs/WORKSPACE.en.md#several-devices-at-once)

### Test a notification

Enter `/notify` from the Home Screen app. Choose key events or include progress updates, allow notifications and tap **Send test notification**. With the menu bar app and session discovery on, a finished reply waits [until you leave the Mac](docs/WORKSPACE.en.md#when-you-are-alerted) before it rings. Alerts show only a status until you choose **Details** on that device. Then they give the session name, the step, the question and the first line of the result, on the Lock Screen too, including names and amounts. You can always check `/tasks`. Tap the session title to [switch languages](docs/INSTALL.en.md#language) or change text size with **A− / A+**. Choose 11–18 px or tap the number to reset to 12 px.

### Use your computer’s tools

Check the host with `./omp-pocket native status`. A native session can use the system account’s files, tools and signed-in services. Enable native access only for a device you trust. Enter `/skills` on your phone to see the [tool directory](docs/WORKSPACE.en.md#when-the-tool-directory-looks-empty). Each service needs its own authorization. Use `/isolated` for a separate workspace.

## Update or roll back

Save unsent work and back up your configuration and data. Finish tasks, approvals and uploads. Keep the original account, address and Home Screen icon. Version 2.9.2 and later need Bun 1.4.5 or newer, so update Bun first: [Mac](docs/INSTALL.en.md#update-or-stop) or [Ubuntu and WSL2](docs/LINUX.en.md#update-and-roll-back).

- **Dedicated ZIP install, version 2.x.** Run `./omp-pocket update --check` in the current install folder. If there is a newer version, run `./omp-pocket stop`, then `./omp-pocket update`, check the version and type `yes`. Afterwards run `cd ~/omp-pocket` and `./omp-pocket start`. Without the `cd`, that window keeps using the old version. `./omp-pocket update --rollback` restores the previous unmodified program folder with the same steps. Back up your data separately.
- **Older versions, Git checkouts or managed installs.** Follow your original deployment process. See [Mac updates](docs/INSTALL.en.md#update-or-stop) or [Ubuntu and WSL2 updates](docs/LINUX.en.md#update-and-roll-back). Check any login items and the optional Mac menu bar app.

Run `./omp-pocket check` on the host. Open the original icon, tap the session title and refresh at the bottom of the details. Use `/health` to confirm that Web and Host show the same new version.

## Keep the work with the project

A spreadsheet arrives on Monday. On Tuesday someone sends the missing context in a chat. Save both to the project and start a session when you're ready.

1. On a host with native projects enabled, enter `/hub`. Register an existing folder on the computer or create an empty project on the phone. Pin up to three projects to Home.
2. Open [`/materials`](docs/MATERIALS.en.md). Choose the spreadsheet from Files and paste the selected chat text as an excerpt. On Mac, you can also use the [iCloud inbox](docs/MATERIALS.en.md#from-wechat-or-files) for copies you're allowed to sync.
3. Filing and previewing files won't start OMP. Pick a version, add it to a draft and check the destination before sending. Use `/preview` to see the conversation and file side by side on an iPad or unfolded Duo.

![The Sample import project with one question, an unread spreadsheet, a recent session and a link to materials](docs/showcase/hub-en.webp)

## Four more things to try offline

Reload the demo for a fresh example. The terminal icon at the top of Home takes you to the command prompt.

<details>
<summary><strong>Check a revision</strong> · Did fixing B4 change C4?</summary>

In **Import review**, enter `/review`. Tap **Choose file** and open `Samples.csv`. Tap B4, then D4. Add a note asking OMP to fill in the collection date for A03 and update the status. Choose **Save note → Draft request → Simulate send**.

Enter `/accept`. B4 should read `12/02` and D4 should say **Fixed**. C4 should still read `12/04`. Decide which changes to accept and which need another pass.

<p align="center">
  <a href="docs/showcase/table-en.webp"><img width="48%" src="docs/showcase/table-en.webp" alt="The original sheet is missing the collection date for A03"></a>
  <a href="docs/showcase/review-en.webp"><img width="48%" src="docs/showcase/review-en.webp" alt="The revision changes B4 and D4 while keeping C4 intact"></a>
</p>

</details>

<details>
<summary><strong>Review code</strong> · The draft survived. Did the cursor?</summary>

Open **Mobile layout**, enter `/changes` and choose `draft.test.ts`. Tap **Quote lines**, use `3` for both the start and end, and add it to the draft. Ask “When I switch sessions and come back, is the cursor in the same place?” Jump to the original message for context.

![A quoted line from draft.test.ts checks the cursor position](docs/showcase/code-en.webp)

</details>

<details>
<summary><strong>Split a task</strong> · Give two sessions the same spreadsheet</summary>

Open **Team → New assignment**. Ask one session to find missing values and another to check them against the source. Tap **Review plan**, check each prompt, then tap **Try dispatch**. Choose which replies to include and review the draft. For real work, [`/agents`](docs/WORKSPACE.en.md#team) lets a lead session coordinate or lets you assign work to 2–4 sessions on one host.

<p align="center">
  <a href="docs/showcase/team-en.webp"><img width="31%" src="docs/showcase/team-en.webp" alt="Choose available sessions"></a>
  <a href="docs/showcase/dispatch-en.webp"><img width="31%" src="docs/showcase/dispatch-en.webp" alt="Check each instruction before dispatch"></a>
  <a href="docs/showcase/replies-en.webp"><img width="31%" src="docs/showcase/replies-en.webp" alt="Collect selected replies in a draft"></a>
</p>

</details>

<details>
<summary><strong>Catch up and quote</strong> · Five unread messages across two sessions</summary>

Enter `/unread all`, tap **Try multiple sessions** and open **Reconnection**. Read from the divider, then tap it to clear that count. The other session stays on the unread list.

<p align="center">
  <a href="docs/showcase/sessions-en.webp"><img width="38%" src="docs/showcase/sessions-en.webp" alt="Three unread messages in one session and two in another"></a>
  <a href="docs/showcase/session-first-en.webp"><img width="38%" src="docs/showcase/session-first-en.webp" alt="The divider marks the first new message after reconnecting"></a>
</p>

In **Import review**, enter `/quote`. Select the last reply, then the first question, then preview your selection. Pocket puts the messages in conversation order. Choose **Quote in draft** to keep writing.

<p align="center">
  <a href="docs/showcase/pick-en.webp"><img width="38%" src="docs/showcase/pick-en.webp" alt="Select messages across several turns"></a>
  <a href="docs/showcase/cite-en.webp"><img width="38%" src="docs/showcase/cite-en.webp" alt="Check their original order before adding them to your draft"></a>
</p>

</details>

## Command reference

| To do this | In the Pocket terminal |
| --- | --- |
| Go Home or switch computers | `/home` · `/hosts` |
| Visit the next item or return to the list | `/next` · `/back` (restores the filter and reading position) |
| Jump to a question, search tool output or find a bookmark | `/outline` · `/find` · `/bookmarks` |
| Check progress or reorder pending messages | `/progress` · `/queue` |
| Inspect changes or download a file | `/changes` · `/get` |
| Continue a phone workspace on the Mac | `/handoff`. Confirm and follow the instructions in OMP on the Mac. |
| Move a draft to another paired device | `/relay`. Accept it within 15 minutes. Attachments stay behind. |
| Check receipts, connectivity or memory | `/recover` · `/health` · `/resources` |

**Lost signal right after tapping Send?** Reconnect from the original icon. Use [`/recover`](docs/STATUS.en.md) to check mobile requests from the past seven days. If the outcome is uncertain, check the session and its files before resending. A recovered queue stays paused for review.

<details>
<summary>Check a receipt, diagnose a disconnect and release idle windows</summary>

<p align="center">
  <a href="docs/showcase/receipt-en.webp"><img width="31%" src="docs/showcase/receipt-en.webp" alt="A receipt shows when the task finished"></a>
  <a href="docs/showcase/status-en.webp"><img width="31%" src="docs/showcase/status-en.webp" alt="Connection details include Web and Host versions"></a>
  <a href="docs/showcase/resources-en.webp"><img width="31%" src="docs/showcase/resources-en.webp" alt="Memory estimates and idle windows eligible for release"></a>
</p>

`/health` can copy a redacted report. `/resources` shows processes Pocket can verify. If discovery is enabled you can release idle windows together. Running work, background work, pending questions and approvals keep their windows open.

</details>

[Changelog](docs/RELEASE.md) · [Everyday commands](docs/INSTALL.en.md#everyday-commands) · [User guide in Chinese](docs/USAGE.md) · [Multiple computers](docs/WORKSPACE.en.md#connect-a-second-computer) · [Troubleshooting](docs/INSTALL.en.md#troubleshooting)

## Help improve Pocket

“I tapped Send on the train and lost signal. Did I need to send it again?” A report like that helps us reproduce the problem. Include your device, steps, expected behavior and what you saw. Use demo data.

[Report security issues privately](SECURITY.md).

[Contributing](CONTRIBUTING.md) · [Development and tests in Chinese](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

[MIT license](LICENSE) · You can use, modify and redistribute Pocket, including commercially. Keep the copyright and license notice. OMP Pocket is an independent project. Thanks to [Oh My Pi](https://github.com/can1357/oh-my-pi) and [the projects behind our components and icon](THIRD_PARTY_NOTICES.md).
