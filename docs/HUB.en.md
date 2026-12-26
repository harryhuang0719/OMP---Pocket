# Pick up a project where you left off

[简体中文](HUB.md) · [Home](../README.en.md) · [Installation](INSTALL.en.md) · [Updates](INSTALL.en.md#update-or-stop)

An import ran overnight. Two more files came in this morning. Open **Home → Project hub** and select the project. You can answer a question, check the last result and file both documents for the next round.

![Wide view of Sample import with a question, an unread spreadsheet, a session and a link to materials.](showcase/hub-en.webp)

## Try it offline

1. Extract the ZIP and open `OMP-Pocket.html`. From Home, tap **Project hub** and choose **Sample import**.
2. Tap the pin in the upper right. Go back to Home and tap **Sample import** to return. The number next to the shortcut counts outstanding actions and unread results.
3. Open the question about the missing dates. Defer your reply, return to the project and open the spreadsheet under **Unread results**.

The demo uses local samples and resets on reload. The rest of this guide describes a paired host.

## On your phone

From version 2.5.0, **Next** stays in the current project and view. The back arrow restores the search, expanded list and reading position. [Work through your list](CONTINUE.en.md)

| To | Do this |
| --- | --- |
| Open the current project | Send `/hub` or tap the session title and choose **Project hub**. If the session has no registered project, choose one. |
| Find an older conversation | Use `/hub project name` or search by session title or ID. A session match narrows the detail pane. Tap **Clear search** to restore the full list. |
| Answer or approve | Tap a session in **Needs you** to return to the original question or approval. The session keeps its permissions. Opening it never submits an answer or grants approval. |
| Check an outcome | Open **Results** for retained receipts from the last seven days. Open the original file if it still matches. [Task receipts](STATUS.en.md) |
| Save a file from a chat or Files | Open **Materials** to add files or excerpts. The shelf counts each item once and lists its versions separately. Choose a version, add it to a draft and send when ready. [Materials guide](MATERIALS.en.md) |
| Resume a session | Open **Sessions** and preview a saved session. Confirm before starting a background process. Browsing, pinning and previewing never launch OMP. |
| Start fresh | Tap **New session**, review the project settings and confirm. Use **Add** in the project list to create an empty folder. `/project` and `/materials` still work. |

On a narrow screen, use the back arrow to return to the list. When an unfolded Duo or an iPad window has room, the list stays on the left and the details appear on the right.

<img src="showcase/pinned-en.webp" width="314" alt="A pinned Sample import shortcut on Home. The two items are one question and one unread result.">

Pin up to three projects per browser and host. This preference stores only project IDs. Tap the pin again to remove the shortcut. Your files and history stay in place.

## If a project is missing

Use `/health` to confirm that Web and Host both show 2.4.0 or later. Check that you are controlling the right host. Each hub belongs to one host. Projects with the same name on different hosts stay separate.

**On a share-only host, continue using `/attach`.** You can work with one shared session without changing any settings. [Sharing guide](SHARING.en.md)

The host owner must enable session discovery and native creation to use Project hub. Native OMP can use that system account’s files, tools and signed-in services. Enable it only for a trusted personal device. Run these two read-only commands from the Pocket installation folder to check the current mode and registered projects.

```sh
./omp-pocket native status
./omp-pocket project list
```

If native projects are already enabled, replace the folder and name below with your own to register an existing directory. The Mac menu bar also has an Add Project option. On WSL2, use the Linux distribution running Pocket.

```sh
./omp-pocket project add "$HOME/Projects/Example" --name "Example"
```

Refresh on the phone. Only sessions in the exact registered directory belong to the project. Subfolders do not join automatically. If a folder moved, was replaced or was removed, check its registration on the host before continuing. Reusing its name does not recover its materials. [Mac setup](INSTALL.en.md) · [Ubuntu and WSL2](LINUX.en.md)
