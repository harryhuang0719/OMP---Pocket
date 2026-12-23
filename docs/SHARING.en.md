# Connect a running OMP session

[简体中文](SHARING.md) · [Mac setup](INSTALL.en.md) · [Linux and WSL2](LINUX.en.md) · [Upgrade and rollback](WORKSPACE.en.md#upgrade-and-roll-back)

**For one window, keep Shared sessions only.** You can leave history discovery off. Run Pocket and OMP under the same operating system account. On WSL2, use the same distribution for both.

## Share a window

1. Open the paired Home Screen app. Go to **Sessions → Connect a share** or type `/attach` in the terminal. With history off, `/mac` also opens this guide.
2. Tap **Read only** or **Control** to copy the full command. Paste it into the **OMP prompt on the computer** you want to share. You can also run `./omp-pocket share` from the Pocket folder on the host to print the control command.
3. On your phone, select the new entry in Sessions, for example `WSL2 · demo 4312`. Read only shows new output. Control sends work with the original session's permissions. Explicit sharing leaves the earlier transcript on the computer.

These examples use the default port. Use the address on your own phone and choose one command.

```text
/collab view ws://127.0.0.1:17864
/collab ws://127.0.0.1:17864
```

**Keep the address.** A bare `/collab` uses the relay configured in OMP, which may be a different service. Keep OMP invitations, QR codes and tokens private.

<img src="showcase/share-en.webp" width="314" alt="WSL2 sharing guide with connection status, Check again and two copyable local commands">

The screenshot uses a test session with a simulated WSL2 label. Its port is only an example.

## If the window is missing

Use `/attach` on your phone or `./omp-pocket status` in the Pocket folder on your computer.

| State | What to check |
| --- | --- |
| `idle` | Check the address and port. If OMP used the wrong relay, run `/collab stop` in that window, then enter the correct command. |
| `checking`, `owner`, `lsof` | Verify the account and, on WSL2, the distribution. Use `./omp-pocket doctor` to check `lsof`. Pocket cannot connect until it verifies the local process. |
| `missing`, `registry`, `changed` | Leave the window open. Tap **Check again** once OMP finishes starting. |
| `relay`, `link` | Confirm the local address and port and check that OMP is still sharing. |
| `welcoming`, `timeout` | Pocket rechecks the host and retries if the initial greeting never arrives. This does not resend prompts or create a new OMP terminal. |
| `ready` | Select the session from the guide or the session list. |

If you need help, report the two version numbers, platform, state code and approximate wait. Leave out logs, device IDs, chats and credentials.

## Access and stopping

- **Shared sessions only** accepts verified windows on the local relay. Checking again does not enable discovery. An ID passed to `/mac` cannot override this policy.
- **With history discovery enabled**, use `/mac` to browse live and saved sessions. Selecting a saved entry previews it. **Resume session** opens a background window. You can still get sharing commands with `/attach`.
- To end sharing, enter `/collab stop` in the original OMP prompt. The terminal and saved history remain available.
