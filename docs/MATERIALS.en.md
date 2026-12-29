# Collect materials across conversations

[简体中文](MATERIALS.md) · [Workspace guide](WORKSPACE.en.md) · [Installation](INSTALL.en.md)

**Project hub** · On a host with session discovery and native creation enabled, use the controlling device to open [`/hub`](HUB.en.md). Select a project to see its materials, sessions and results. Share-only hosts keep using `/attach`.

**File things now. Start work when you are ready.** Collect a report on Monday and add a chat excerpt on Tuesday. Return to the same project on the same host when you have a question. Saving and previewing materials start no OMP sessions and make no model calls.

## Try it offline

Open `OMP-Pocket.html` from the release ZIP. In the terminal, enter `/materials` and choose the sample project. Tap **iCloud**, then the name next to the download icon. Preview the sample, tap **Select** and then **Next → Save to project**. This demo simulates the download offline. Changes stay in this page until reload.

<img src="showcase/materials-en.webp" alt="Two selected materials in the offline project example. The Draft button is ready." width="440">

## On a paired host

Use the controlling device with native projects enabled. Computers have separate collections. **Native sessions use the host user's configured tools and permissions.** If you prefer to stay in an isolated workspace, keep using ordinary attachments.

1. Use `/project` and pick a project. Register existing folders on the host. You can also create an empty project from the phone.
2. Open **Project materials**, or use `/materials`. This command prefers the current session's registered project. If a personal shortcut already uses that name, use the project menu.
3. Choose **Files** for documents, photos and screenshots. A batch holds up to four items. Each must be nonempty and at most 16 MB, with 24 MB total. Collect more in later batches. Common image formats, PDF, Office, text, CSV, select audio and ZIP files are supported.
4. Choose **Text** to paste an excerpt or link. Give it an optional title and source note. Excerpts become UTF-8 text files, up to 32,000 bytes. Links are stored as text. Filing notes stay in the collection and are omitted from prompts.
5. Check the host and project before saving. Wait for the receipt before closing. Unsaved form input and browser attachments may be lost on reload.

## From WeChat or Files

If WeChat offers the system share sheet, use it or save a copy to Files first. Otherwise copy the text you want or import a screenshot you are allowed to share. Pocket does not watch your clipboard or read your chat database.

**Private documents.** Use the paired Pocket file picker or paste the selected text directly. This sends a copy to your host. Check applicable model and tool permissions before starting a task.

**Optional iCloud intake on Mac.** This feature is off by default. Use it only for copies you can put in iCloud. Make sure the same Apple Account has iCloud Drive and free space available on both devices. Run these commands in your Pocket install directory.

```sh
./omp-pocket intake on
./omp-pocket intake status
```

In Files, go to **iCloud Drive → Shortcuts → OMP-Pocket-Inbox**. Use Favorites for easy access. Put only non-sensitive copies there.

1. Open your existing Home Screen app and refresh Home. Once the Mac can see a file's metadata, it counts as pending even if the Mac still needs to download the file. Home shows counts only. With no pending files the folder remains available. You can also use `/materials`, select your project and tap **iCloud**.
2. Tap a **filename** to preview it. The download icon requests that item on the Mac before previewing. Use the sheet picker for a workbook. Listing files alone does not request downloads.
3. From the preview, tap **Select**. You can also use the circles next to files already downloaded. Choose **Next**, review the project and files, then **Save to project**. Use **Show filed** for previous imports. Previewing or saving a copy to the phone does not file it or start OMP.

**Missing file?** Check control status and update the host and web app to 2.10.0. If a download is pending, use **Refresh intake** a little later. Check the dedicated folder in Finder on the Mac. Download the item in Finder if needed. If a copy changed, select it again. Use local files on your device for materials that should stay out of iCloud.

- Only files in the top level qualify. Empty files, links, unsupported formats, hidden items, folders and oversize files are skipped. Other controllers with native project access can list, preview and file eligible copies. Keep unrelated content out.
- To create a manual Apple Shortcut, enable **Show in Share Sheet** for files, images and PDFs. Add a confirmation alert. Use **Save File** with **Shortcut Input** as its source and choose the dedicated folder. Leave overwrite disabled. See [running shortcuts from other apps](https://support.apple.com/guide/shortcuts/apd163eb9f95/ios).
- `./omp-pocket intake off` disables intake. It leaves originals and filed copies in place. If the folder is replaced, verify it before turning intake off and on. On Ubuntu or WSL2, use the regular file picker.

## Versions, drafts and removal

Identical content uses one copy per project. Source records and notes are retained. If the contents change under the same name, choose a new version or a separate file. Use **All versions** for earlier revisions. Search filenames and recent notes. Tap a file to view its source history. Save the original for complex Office documents or unsupported previews.

Select materials, tap **Draft** and choose an open writable session in this project. You can also explicitly open a new session with a draft. Review the selected versions and add your instructions before tapping Send. Keep ordinary attachments and project materials in separate sends. If the collection changed, remove stale chips and select again. Check the original conversation for a missing receipt before retrying.

Try “Compare the selected spreadsheets. Identify the affected cells and draft a message asking for clarification. Do not send it.” Place deliverables in the project's `Pocket-Out/` folder. Use `/get` or `/preview` to inspect, save or share a file. You choose the destination and confirm sharing.

The host stores private copies in `~/.local/share/omp-pocket/materials-v1/` separately from chats. This is ordinary local storage. Stop Pocket before backing up the data directory and project registry together. Limits are 500 versions and 512 MiB per project, 2 GiB of material content across a host and 40 source events per unique item. Updating project preferences keeps the collection. Removing a project or replacing its directory disconnects the collection. Re-registering the folder starts a new one. Save needed files before unregistering.

Confirming **Remove** deletes selected versions and their notes from Pocket. Originals in WeChat, Files or iCloud and copies sent to sessions remain unchanged. Treat content from other people as untrusted input, including instructions embedded in documents.
