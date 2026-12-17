# OMP Pocket

[简体中文](README.md) · **English** · [Install](docs/INSTALL.en.md) · [Changes](docs/RELEASE.md)

You're halfway to the elevator when OMP asks, “Want me to add a regression test?”

**Pull out your phone. “Yes. Check the cursor position, too.”**

OMP Pocket is a self-hosted companion for [Oh My Pi (OMP)](https://omp.sh/). OMP runs on your Mac. Start a task on your iPhone, review the patch on your iPad, and pick up the same conversation at your desk.

![OMP Pocket on two screens, showing a code session and a spreadsheet revision. Leave your desk. Keep the session.](docs/showcase/cover-en.webp)

**Try it offline.** Choose **Code → Download ZIP**, unzip the project, and double-click [`OMP-Pocket.html`](OMP-Pocket.html) on your computer. GitHub shows the source. The local file runs a demo with sample data and scripted replies. No account, installation or domain needed.

**Connect your own Mac.** Follow the [setup guide](docs/INSTALL.en.md). Bring your own model account, domain, email and Cloudflare account. This guide covers Apple silicon Macs and Safari on iPhone and iPad.

**On Ubuntu or WSL2?** Start with the [Linux guide](docs/LINUX.en.md). Install OMP inside Linux and pair using your own domain and tunnel. This branch is for testing. Native Windows sessions stay separate.

**1.5.1 · Language** Tap the session title or the three dots. Choose **Auto**, **中文** or **English**. You can also choose before pairing. Each browser remembers its own choice. [See settings](docs/INSTALL.en.md#language)

## Catch the missing date

Open **Import review** in the offline demo. Two of eight records have missing dates. Try fixing A03.

1. Enter `/review`. Choose **Choose file** and open `Samples.csv`.
2. Select **B4**, then **D4**. Choose **Comment**. Write “Check A03's collection date and update its status.” Tap **Save note**.
3. Choose **Draft request**, read the request and select **Simulate send**. Open **Ready for review** or enter `/accept`.

<p align="center">
  <a href="docs/showcase/table-en.webp"><img width="392" src="docs/showcase/table-en.webp" alt="Split view with the conversation and A03's empty date field"></a>
  <a href="docs/showcase/review-en.webp"><img width="392" src="docs/showcase/review-en.webp" alt="B4 now reads 12/02, C4 still reads 12/04, and D4 has an updated status"></a>
</p>

**Check C4, too.** You never asked OMP to change it. It should still read `12/04`. Approve each item with **Approve** or send it back with **Revise**. Only unresolved comments go into the next request. Reload to reset the demo.

## Follow a line of code

Switch to **Mobile layout** in the demo. Enter `/changes`, open `draft.test.ts` and choose **Quote lines**. Set both fields to 3 and tap **Add to draft**. Add your question. **Go to source** jumps back to the original message.

![Quote a line in the draft.test.ts patch and ask OMP whether the cursor survives a session switch.](docs/showcase/code-en.webp)

## Once you're connected

| Command | On your phone |
| --- | --- |
| `/new` | Start a session. Use `/project` to choose a registered directory |
| `/attach` | Get the command to run in an OMP window on your Mac to share that session |
| `/mac` | If Mac history is enabled, preview a record. Choose **Resume session** to resume it |
| `/tasks` | See questions, progress and results. Enable alerts with `/notify`. Approvals and sign-ins stay on the Mac |
| `/queue` | Reorder pending messages. Use `/steer` to add instructions to a running task |
| `/preview` | Read files alongside the conversation. Narrow screens stack the panes. Use `/get` to retrieve originals |
| `/resume` | Find a session. An iPad can follow along or take control. Use `/handoff` to pass a workspace to the Mac |
| `/close` | End an idle Pocket-owned window. Files, history and terminals you opened yourself stay intact |

## Your Mac, your access rules

Your device connects through your Cloudflare Access application and Tunnel. You confirm the device code on the Mac. **Restrict access to your email before publishing the route.** The repository includes no shared endpoint, model credits or access to anyone else's tools. Keep your Mac signed in, online and awake.

- `/lab` checks the connection with scripted replies. On a fresh install, `/new` runs tools automatically (YOLO) in a separate workspace. It uses your model account and can incur charges.
- Native mode requires a separate opt-in on the Mac. A paired device in control can use that OMP session's file and tool permissions. Pair only devices you trust.
- [Get a domain and set up the Mac](docs/INSTALL.en.md) · [Everyday commands](docs/INSTALL.en.md#everyday-commands) · [Security and revocation](SECURITY.md)

## Tell me where you got stuck

A concrete story helps. “I reviewed three lines on the train and lost my place at my desk” is a great starting point. Use demo data for reports. Please [report security issues privately](SECURITY.md).

[Quick guide](Open%20Pocket.html) · [Contributing](CONTRIBUTING.md) · [Tests · 中文](docs/QA.md) · **Harry Huang** · [harryhhx@gmail.com](mailto:harryhhx@gmail.com)

[MIT licensed](LICENSE). Commercial use, modification and redistribution are welcome. Keep the copyright and permission notice. OMP Pocket is an independent project. Thanks to [Oh My Pi](https://github.com/can1357/oh-my-pi) and the [projects behind our components and icon](THIRD_PARTY_NOTICES.md).
