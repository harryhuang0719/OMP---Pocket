# Did my message reach OMP?

[简体中文](STATUS.md) · [Home](../README.en.md) · [Update your host](LINUX.en.md)

In v2.3.0 you can check a mobile receipt, diagnose a connection and release idle Pocket windows. Check the selected computer first. Each host keeps its own settings.

## I lost the signal just after tapping Send

1. Reopen the same Home Screen icon and let Pocket reconnect. Hold off on sending a second copy.
2. Enter `/recover` or tap the clock in `/tasks`. Choose the entry by session, time and receipt number.
3. Open **View result** to check the output. If the task is still running, open its session and tap the timer or enter `/progress` for the latest tool calls and files.

| What you see | What to do |
| --- | --- |
| Queued on host | Wait for the previous turn. A restored queue stays paused until you check the order and resume it. |
| Received by host | Pocket recorded your request. Give OMP time to acknowledge it. |
| Acknowledged by OMP | The matching message appeared in OMP. Start and acknowledgment appear in the order observed. |
| Needs you | Answer in the original session. Some approvals require the computer. |
| Done | Review the reply and files. Unread marks a result awaiting review. |
| Uncertain, failed or stopped | Check the original session and files. Part of the work may already have run. Recoverable text opens as a draft. |

Mobile receipts belong to the paired device that sent them. The host retains up to 256 entries for up to seven days. A timeline includes only observed events and the last 12 pause or resume transitions. Clock differences can hide the device timestamp. Earlier versions may have fewer time points. Desktop tasks remain in their original sessions and the task center.

<img src="showcase/receipt-en.webp" width="320" alt="A mobile receipt shows delivery, a pause for input and completion. View result and View original session are available.">

## Is it the network, the host or OMP?

Open **Settings → Connection & permissions** or enter `/health`. The round trip measures one request from your device to the host. Backgrounding alone does not count as a disconnect. Retries during one outage count once. Reloading the page resets its counters.

- **Host unreachable.** Check your device network and confirm that the computer is awake and Pocket is running. On WSL2, check that the distribution is running.
- **Host connected but OMP unavailable.** Run `./omp-pocket doctor` in the installation folder. For a single terminal, compare `/attach` with the [sharing guide](SHARING.en.md).
- **Versions differ.** Save unsent work, check that the host was updated, then reload the original icon. Keep the pairing.
- **Need help?** Select **Copy safe report**. The clipboard receives versions, platform, timing, status and counts. It omits project names, messages, paths, tool names, domains and credentials. Pocket sends nothing automatically. Review before sharing.

Tool counts describe the visible registry. Optional services still require your own account and permissions. A search check runs only on request when available.

<img src="showcase/status-en.webp" width="320" alt="A restored connection with one interruption, a recovery time and host and OMP versions">

## Can I free memory from the phone?

Open **Settings → Host resources** or use `/resources`. The service, session processes, child processes and temporary speech worker are shown separately. Session totals count only the session processes. Mac prefers physical footprint. RSS measures resident memory and may count shared pages twice. Incomplete samples are labeled. The last sampled speech peak is not current usage.

The countdown estimates remaining idle time from a snapshot. Check why a window is being kept, then refresh after a change or when the snapshot expires. A window marked **Result not seen yet** has no countdown. It starts once you have seen the result and left the session, or four hours after the result was finished. Going back to Home doesn't leave a session: the one you chose last still reads **In view**.

- **One session.** Tap × or enter `/close`. You can close a Pocket window or leave it running. If background work is still running there, Pocket tells you first. Keep the window, or stop the work and close it. While OMP is still working or waits for a command to end, stop it first. Disconnecting a terminal you started on the computer leaves that terminal open.
- **After one task.** In a native window started by Pocket, tap progress or enter `/close`, select **Close after this task succeeds**, then go back to Home or leave the session. With background work left, Pocket waits until it ends and OMP reports on it. A reply that ends with a question keeps the window. Open `/tasks` for the saved result.
- **Idle windows.** Switch away from the session first. Choose **Release idle windows**, check the names and confirm up to four windows at a time. Pocket skips windows whose activity changed. Refresh after an unconfirmed result.
- **More time.** The default idle period is five minutes. Choose 15, 30 or 60 minutes and confirm to restart idle observation on this host. Sleep and long gaps between observations do not count.
- **A result you haven't seen.** A window that Pocket started doesn't close by itself while you [haven't seen](WORKSPACE.en.md#what-counts-as-seen) its result. The idle period starts once you have seen it, or four hours after it was finished. Those four hours go on while the computer sleeps. As long as the window stays, OMP keeps its memory, and the window counts toward the limit of six Pocket windows: at six, the phone can't start another native session. To free it sooner, use **Release idle windows** or `/close`. Both close the window, seen or not. **Release idle windows** takes up to four at a time, those marked **Result not seen yet** last. **Close after this task succeeds** closes it as before.
- **A command that never ends,** such as a development server. As long as it runs, its window stays open and keeps its memory. Pocket won't close it for you. Open the session and close it when you're done.

Batch release and timing controls require host session discovery. Active views, running work, queued messages, approvals, questions, transfers, reported drafts and attached terminals protect a window. So do background work and a turn that OMP hasn't reported as over. A reply that ends with a question keeps its window until you answer, for up to 24 hours. You can still close these windows yourself. A result you haven't seen holds back only the automatic closing: **Release idle windows** closes that window too. Use `/close` separately for isolated workspaces. History and files remain available through `/resume`.

<img src="showcase/resources-en.webp" width="320" alt="Two managed windows. Only one is idle. This example uses a 15-minute idle period.">

These screenshots use synthetic sessions. Memory and latency are sample readings.
