# Run OMP Pocket on Ubuntu or WSL2

[简体中文](LINUX.md) · [README](../README.en.md) · [Set up your domain](INSTALL.en.md)
· [Security](../SECURITY.md)

**Project hub** · On a host with session discovery and native creation enabled, open [`/hub`](HUB.en.md). Select a project to see its materials, sessions and results. Share-only hosts keep using `/attach`.

**v2.15.0 stable** uses the same ZIP for Mac, Ubuntu and WSL2. The phone identifies this host as Linux or WSL2. The command remains `/mac`. Keep OMP and Pocket in the same Ubuntu distribution.

For a five-minute tour, open `OMP-Pocket.html` on your computer. The sample files and conversations work offline. After verifying and extracting the ZIP, run `./omp-pocket install --terminal` for the [installer](WORKSPACE.en.md). A reachable host on a [LAN or VPN](WORKSPACE.en.md#lan-or-existing-vpn) can use a private address. The manual public setup below requires your own OMP provider account, domain, email and Cloudflare account. The repository contains no deployment credentials.

## 1. Choose the computer

Target systems are Ubuntu 22.04, 24.04 and 26.04 on arm64 or x86_64, including Ubuntu in WSL2 with systemd. Automated tests run in arm64 Ubuntu VMs. A separate WSL2 x64 and iPhone test on v1.9.0 covered pairing, `/lab` and a live conversation. After upgrading, check your own phone and test sleep and wake on your PC. WSL1 and native Windows OMP sessions are outside this build.

- Use a regular Linux account for OMP and Pocket. Only package installation and OS administration need elevated privileges.
- Put the project and your working files on the Linux filesystem under your home directory. Windows mounts such as `/mnt/c` can have incompatible permissions.
- Have Pocket on another computer already? Give this one a separate subdomain and tunnel. Reusing a tunnel token can send your phone to either machine. Keep the original configuration, pairing and data in place.
- **Native sessions can act with your account's permissions.** In a typical WSL installation this can include files on Windows drives and Windows applications. Only pair devices you control. See [Microsoft's WSL configuration guide](https://learn.microsoft.com/windows/wsl/wsl-config) for interoperability and mount settings.

### Before starting in WSL

Run `wsl -l -v` in Windows PowerShell. Check for version 2 next to your distribution. In **Ubuntu**, run these commands.

```sh
whoami
ps -p 1 -o comm=
umask
```

If the first line says `root`, set up a regular user before installing Pocket. If the second line does not say `systemd`, follow [Microsoft's systemd instructions](https://learn.microsoft.com/windows/wsl/systemd). Add `systemd=true` to the `[boot]` section in `/etc/wsl.conf`. Save work in **every** distribution before running `wsl --shutdown` from PowerShell, then reopen Ubuntu.

Group-writable sessions may be hidden. Use `umask 022` for a session created from a shell with umask 002. Keep an existing stricter setting such as 077.

## 2. Download and verify the release

Download [OMP-Pocket-2.15.0.zip](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/OMP-Pocket-2.15.0.zip) and [SHA256SUMS](https://github.com/harryhuang0719/OMP---Pocket/releases/download/v2.15.0/SHA256SUMS) from the **Assets** section of the [v2.15.0 release](https://github.com/harryhuang0719/OMP---Pocket/releases/tag/v2.15.0). Keep the filenames. If you already have `~/omp-pocket`, read [Update and roll back](#update-and-roll-back) before extracting anything.

Place both files in your Linux home folder. In WSL, replace `example` with your Windows username and copy the two files from Downloads. Move an older `SHA256SUMS` out of Downloads before you download, or the new one is saved as `SHA256SUMS (1)`. Skip this step on standalone Ubuntu.

```sh
cp "/mnt/c/Users/example/Downloads/OMP-Pocket-2.15.0.zip" "/mnt/c/Users/example/Downloads/SHA256SUMS" ~/
```

In Ubuntu, install the tools and check the download. Continue only if the output shows `OK` and `No errors detected`. If either check fails, download both files again.

```sh
sudo apt update
sudo apt install python3 tmux lsof unzip curl openssl qrencode
cd ~
sha256sum -c SHA256SUMS && unzip -tq OMP-Pocket-2.15.0.zip
```

**First install only.** This extracts the archive only when the destination is free. Check that all four filenames appear.

```sh
cd ~
test ! -e omp-pocket && test ! -L omp-pocket && unzip -nq OMP-Pocket-2.15.0.zip && cd omp-pocket &&
  ls README.md package.json omp-pocket docs/LINUX.md && chmod +x ./omp-pocket
```

## 3. Install the tools and test locally

The launcher needs Python 3.10 or newer and tmux 3.2 or newer. For photos, install ImageMagick. On Ubuntu 22.04 use `sudo apt install imagemagick`. On 24.04 and 26.04 use `sudo apt install imagemagick libheif-plugin-libde265`. If HEIC decoding is unavailable, export a JPEG or PNG from the phone.

Install cloudflared 2025.4.0 or later using the [official Cloudflare apt repository](https://pkg.cloudflare.com/). Install [Bun](https://bun.com/docs/installation) 1.4.5 or newer as the same regular user with `curl -fsSL https://bun.com/install | bash -s bun-v1.4.5`, then reopen the terminal. The same command updates an older copy in `~/.bun`.

```sh
cd ~/omp-pocket
bun install --frozen-lockfile --ignore-scripts
```

Already using the standalone OMP binary in this distribution? Keep it and check `omp --version`. For a new installation, review the [OMP installer](https://omp.sh/install) first. This example pins the standalone version used by the Linux test environment.

```sh
curl -fsSL https://omp.sh/install | sh -s -- --binary --ref v19.6.1
export PATH="$HOME/.local/bin:$PATH"
omp --version
cd ~
omp login
```

Start `omp` and ask for a short reply. Use OMP's own sign-in flow. Pocket uses the default OMP directory, usually `~/.omp/agent`. An API key exported in one terminal or a custom OMP profile might be invisible to background sessions. Never send secrets in a message.

```sh
cd ~/omp-pocket
./omp-pocket --version
./omp-pocket doctor
```

Resolve errors marked **×** before continuing. `OMP_POCKET_LANG=en ./omp-pocket doctor` selects English for that command. Set `export OMP_POCKET_LANG=zh` or `export OMP_POCKET_LANG=en` for the shell. Use `unset OMP_POCKET_LANG` to follow your locale. The phone has its own language setting.

### Share a local check summary

Run `./omp-pocket doctor --summary` in the project directory as your regular user. The short report lists the Pocket version, system type, architecture and fixed check labels. **Blocked** lists failed prerequisites and sets a nonzero exit code. **Review** can include photo conversion, QR codes or system settings. Use `./omp-pocket doctor` locally for details.

Nothing is sent automatically. The summary does not scan session history, start a tunnel or change system settings. Review the short report before sharing. Keep logs, hostnames, tokens and device codes private. Sign-in, pairing, uptime and a physical phone still need separate testing.

## 4. Protect the site and pair your phone

Follow [steps 4–8 of the setup guide](INSTALL.en.md) for the domain, Access application, tunnel, route and pairing. Use the Linux terminal for all Pocket commands.

1. Create an Access policy for your own email **before** routing the hostname. Keep session discovery off until you want a paired device to see saved and running OMP sessions.
2. Skip the dashboard's `cloudflared service install` command. Pocket starts its own connector. A separate system-wide connector might serve other sites. Check its purpose before changing anything.
3. In `~/omp-pocket` run `./omp-pocket setup`. Paste just the tunnel token at the hidden prompt. Run `./omp-pocket start` and use the exact socket path printed by `./omp-pocket address`. A single full URL field takes a value such as `unix:/home/example/.config/omp-pocket/pocket.sock`. Do not publish the collaboration port.
4. Run `./omp-pocket check`. Verify that a signed-out browser goes to your Access login. If anyone can reach the app without it, stop and check the hostname and policy before pairing.
5. In Safari, sign in and add the site to the Home Screen. Open the new icon. It shows a device code. Run `./omp-pocket pair` on Linux. Confirm that the code matches **that icon**. Test `/lab` before granting any wider access.

### Share just one window

With discovery off, enter `/attach` or `/mac` on the phone. Copy **Control** or **Read only** and run the complete command in the original OMP session under the same user and distribution. Keep the `ws://127.0.0.1` address and port. A bare `/collab` may use a different relay. Select the shared window in Sessions. If it is missing, tap **Check again** or run `./omp-pocket status` on the host. [See connection states](SHARING.en.md).

## 5. Understand what is running

Use `/unread all` to find open sessions with new messages. Tap the message count or type `/unread` to read from the first new message. **Go back** restores your previous line. **Latest** jumps to the end.

To release an idle window started by Pocket, tap the title and choose **Close session & window**. Wait for **Window closed. History saved.** before you open the session elsewhere. If background work is still running there, Pocket tells you first. Keep the window, or stop the work and close it. Choose **Disconnect and keep running** to leave the window open. Terminals you opened yourself stay under your control.

| Action | What to expect |
| --- | --- |
| `/lab` | Local scripted test with a disposable OMP configuration. Linux has no macOS system sandbox. |
| `/new` | By default, automatic execution in the separate workspace. Linux limits it to `ls`, `read`, `write`, `edit` and `grep`. No Bash tool. |
| `/mac` | With discovery off, show the sharing guide. With discovery on, preview saved sessions and choose whether to resume. Native sessions retain their account and project permissions. |
| `./omp-pocket native on` | Explicitly enable native creation on the host only if you trust the phone with the capabilities of this account. |
| `./omp-pocket project add ~/work/example` | Register an existing folder you own. It must be real and private from other writers. |
| `./omp-pocket status` | Review the local service and sessions. Use `./omp-pocket devices` to check pairings. |

Keep the PC powered and awake when you need it. Pocket does not prevent sleep on Linux. If a session or model is missing, check that OMP and Pocket use the same Linux user, login and distribution. Inspect permissions with `./omp-pocket doctor` before changing them.

Linux has no menu bar app, so there is no number for [who is waiting for you](WORKSPACE.en.md#who-is-waiting-for-me). `./omp-pocket codex on` is there too, to list Codex sessions on your phone, and `./omp-pocket codex` says how many are waiting. Once it is on, a phone with alerts rings within a minute after Codex has finished. But if the Codex window is in front at that moment, the reply counts as read and your phone doesn't ring, even if you have walked away. Before you leave Codex to its work, switch to another window. Reading Codex has been tested on Ubuntu 22.04, 24.04 and 26.04 with records generated in its format. It works there and leaves the Codex folder as it was.

Pocket can't tell here whether you are at the computer. So alerts of OMP are as before: your phone rings as soon as a reply is finished and doesn't wait [until you leave](WORKSPACE.en.md#when-you-are-alerted). `./omp-pocket remind` is there too, but it only tells you that there is nothing to set.

Ubuntu often sets umask 002, so the folder that Codex creates may be writable for your group. Pocket doesn't read such a folder. It says that others can change it and tells you to use `chmod go-w`. If that comes back later, add the line `umask 022` to `~/.profile`, sign in again and reopen Codex. Keep an existing stricter setting such as 077. WSL2 usually has 022.

**Tool directory check after an upgrade.** Run `./omp-pocket skills` as the same Ubuntu user that runs Pocket. Version 2.15.0 can show known local executables even when OMP reports only session commands. A name alone does not establish service ownership or access. [Troubleshoot the directory](WORKSPACE.en.md#when-the-tool-directory-looks-empty).

## 6. Optional startup and recovery

After a successful manual connection, `./omp-pocket autostart on` installs a user service. Run `./omp-pocket autostart status` to see whether it is enabled and running. Registration alone does not move a running process into systemd. Once all work is idle, use `./omp-pocket stop` and `./omp-pocket start` to switch. Check logs with `journalctl --user -u omp-pocket`. Review logs locally before sharing excerpts.

- A user service can run before Linux login if lingering is allowed. Check `loginctl show-user "$USER" -p Linger`. Autostart tries to enable lingering for this account. On a shared system, check the local policy first.
- On Windows, starting a user service requires a running distribution. Start it after sign-in, for example with `wsl.exe -d Ubuntu --exec /bin/true`, substituting the name from `wsl -l -v`. To avoid idle shutdown, use **Keep WSL running** if available or review `instanceIdleTimeout=-1` under `[general]` in [the global WSL configuration](https://learn.microsoft.com/windows/wsl/wsl-config). Windows sleep and sign-out can still interrupt a connection.
- If a shell-only proxy is required, configure the user service environment separately. Avoid putting credentials in the repository. Run `systemctl --user daemon-reload` after changing the configuration and restart when idle.
- A service that you started by hand also starts again about 10 seconds after an unexpected exit. With autostart, systemd does it. Either way Pocket brings back the native sessions that were open on your phone, as long as their OMP still runs.
- `./omp-pocket autostart off` removes startup registration. Run `./omp-pocket stop` separately to stop the current service. Revoke unneeded devices before stopping. Remove only this installation's hostname, tunnel and Access application when retiring it.

For acceptance, try pairing, creating and closing a test session, resuming a saved one, a photo, a restart and a sleep/wake cycle. Check after closing all WSL windows. A green Linux VM run alone cannot verify Windows power management, the real phone keyboard or an external route.

### Update and roll back

Version 2.9.2 and later need Bun 1.4.5 or newer. Update Bun before Pocket. `./omp-pocket doctor` shows which copy the service uses. For `~/.bun/bin/bun`, run the Bun command from step 3. For `~/.local/bin/bun`, which the Pocket wizard installs, run `~/.local/bin/bun upgrade`.

If other projects still need your current Bun, leave it alone and put the new one at `~/.config/omp-pocket/bin/bun`. Pocket uses that file first. Run these lines one at a time.

```sh
cd "$(mktemp -d)"
curl -fLO https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64-baseline.zip
echo "dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463  bun-linux-x64-baseline.zip" | sha256sum -c -
mkdir -p -m 700 ~/.config/omp-pocket ~/.config/omp-pocket/bin
unzip -jo bun-linux-x64-baseline.zip '*/bun' -d ~/.config/omp-pocket/bin
chmod 700 ~/.config/omp-pocket/bin/bun
~/.config/omp-pocket/bin/bun --version
```

Continue only if the third line prints `OK`. The last one should print `1.4.5`. Then go back with `cd ~/omp-pocket`. On arm64 use the file name `bun-linux-aarch64.zip` and the checksum `18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84`. The file has to belong to you and other users must not be able to change it. Otherwise Pocket ignores it and `./omp-pocket doctor` says why. Update it later with `~/.config/omp-pocket/bin/bun upgrade`.

**A 2.x ZIP in its own folder.** Save your work and back up as in step 1 of **Any other installation**, update Bun, then run these one at a time in that folder.

1. `./omp-pocket stop`. If it doesn't stop, finish what it names and run it again. Coming from 1.11.0 to 2.8.0, a session can look busy long after it has finished. Run `/collab stop` in that OMP window first.
2. `./omp-pocket update`. Check the version and type `yes`. If it asks you to check ownership and write access, run `chmod -R go-w ~/omp-pocket` first.
3. `cd ~/omp-pocket`. The window is still in the replaced folder. Without this it keeps using the old version, and autostart would register the old one too.
4. If you use autostart, run `./omp-pocket autostart on`.
5. `./omp-pocket start`, then `./omp-pocket check`.

Then refresh the page as in step 4 below. To go back, use `./omp-pocket update --rollback` in step 2.

If the update ends with an error, run `cd ~/omp-pocket` and `./omp-pocket --version`. If it still shows your old version, nothing was changed. If it shows the new one, the update is done. Either way, `./omp-pocket start` brings Pocket back. `Release self-check failed` in the last line means that your Bun is too old. “Service unavailable” usually means that GitHub can't be reached, the disk is full or another update is still open. Fix that and update again.

**Any other installation.** Replace the folder by hand with these steps.

1. Save drafts and attachments. Finish pending approvals and active jobs. Back up the old code and keep `~/.config/omp-pocket`, `~/.local/share/omp-pocket`, `~/Workspaces/OMP-Pocket`, OMP settings and project folders private on this host.
2. Run the download checks above. Extract the ZIP into a fresh folder with `cd ~ && unzip -nq OMP-Pocket-2.15.0.zip -d ~/pocket-update-2.15.0`. Run `./omp-pocket stop` in the old project. Rename the old code folder, then run `mv -T ~/pocket-update-2.15.0/omp-pocket ~/omp-pocket`. `Directory not empty` means that the old folder still has its name. Keep your existing settings.
3. Run `cd ~/omp-pocket`, `chmod +x ./omp-pocket`, `bun install --frozen-lockfile --ignore-scripts` and `./omp-pocket doctor`. If you use autostart, register the new path with `./omp-pocket autostart on`. Then run `./omp-pocket start`, with or without autostart. It waits until the service is ready.
4. Check `./omp-pocket --version` and `./omp-pocket check`. Reopen the same home screen icon. Tap the session title and refresh. Your browser keeps its original pairing. On a device with alerts, the page asks once whether they may show task details. Tap **Turn on** or **No thanks**. Try `/lab` before resuming a real task.
5. To roll back, stop Pocket, put the previous Linux-compatible code back and repeat step 3. Keep the backup until you've checked your original sessions.
