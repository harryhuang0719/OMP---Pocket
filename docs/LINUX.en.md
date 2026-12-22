# Run OMP Pocket on Ubuntu or WSL2

[简体中文](LINUX.md) · [README](../README.en.md) · [Set up your domain](INSTALL.en.md) · [Security](../SECURITY.md)

**Development branch based on 1.10.0. The branch name still includes 1.5.1. The pinned 1.5.1 download is unchanged.** A phone or tablet controls OMP on one computer. In this build the **Mac** tab and `/mac` point to the host running Pocket, including a Linux host. Running OMP in Windows and Pocket in Ubuntu will give you two different sets of sessions.

For a five-minute tour, open `OMP-Pocket.html` on your computer. The sample files and conversations work offline. To run real tasks, you need your own OMP provider account, domain, email and Cloudflare account. The repository contains no deployment credentials.

## 1. Choose the computer

Target systems are Ubuntu 22.04, 24.04 and 26.04 on arm64 or x86_64, including Ubuntu in WSL2 with systemd. The automated Ubuntu tests run on arm64. Windows, WSL2 x64 and a real phone need separate hands-on verification. WSL1 and native Windows OMP sessions are outside this build.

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

## 2. Get the Linux source

In GitHub, select the `linux/port-1.5.1` branch before choosing **Code → Download ZIP**. Older Mac packages do not contain the Linux launcher. Download only from a source you trust. If a checksum is provided, compare it with `sha256sum`.

Move the ZIP into your Linux home folder and use `pocket.zip` as its filename for the example. In WSL, copy from your Windows Downloads folder first. Replace `example` with your Windows username.

```sh
# WSL only
cp "/mnt/c/Users/example/Downloads/pocket.zip" ~/pocket.zip
```

For a fresh installation, run the following inside Ubuntu. Leave an existing installation intact and see the update instructions below.

```sh
sudo apt update
sudo apt install python3 tmux lsof unzip curl openssl qrencode
cd ~
unzip -tq pocket.zip
unzip -q pocket.zip
```

Check that the archive passed, then rename the extracted project folder to `omp-pocket`. Go to that directory.

```sh
cd ~/omp-pocket
ls README.md package.json omp-pocket docs/LINUX.md
chmod +x ./omp-pocket
```

## 3. Install the tools and test locally

The launcher needs Python 3.10 or newer and tmux 3.2 or newer. For photos, install ImageMagick. On Ubuntu 22.04 use `sudo apt install imagemagick`. On 24.04 and 26.04 use `sudo apt install imagemagick libheif-plugin-libde265`. If HEIC decoding is unavailable, export a JPEG or PNG from the phone.

Install cloudflared 2025.4.0 or later using the [official Cloudflare apt repository](https://pkg.cloudflare.com/). Install [Bun](https://bun.com/docs/installation) as the same regular user and reopen the terminal.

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
5. In Safari, sign in and add the site to the Home Screen. Open the new icon, request a device code and run `./omp-pocket pair` on Linux. Confirm that the code matches **that icon**. Test `/lab` before granting any wider access.

## 5. Understand what is running

Use `/unread all` to find open sessions with new messages. Tap the message count or type `/unread` to read from the first new message. **Go back** restores your previous line. **Latest** jumps to the end.

To release an idle window started by Pocket, tap the title and choose **Close session & window**. Wait for **Window closed. History saved.** before handing control to another device. Choose **Disconnect and keep running** to leave the window open. Terminals you opened yourself stay under your control.

| Action | What to expect |
| --- | --- |
| `/lab` | Local scripted test with a disposable OMP configuration. Linux has no macOS system sandbox. |
| `/new` | By default, automatic execution in the separate workspace. Linux limits it to `ls`, `read`, `write`, `edit` and `grep`. No Bash tool. |
| `/mac` | With discovery on, preview saved sessions and choose whether to resume. Native sessions retain their account and project permissions. |
| `./omp-pocket native on` | Explicitly enable native creation on the host only if you trust the phone with the capabilities of this account. |
| `./omp-pocket project add ~/work/example` | Register an existing folder you own. It must be real and private from other writers. |
| `./omp-pocket status` | Review the local service and sessions. Use `./omp-pocket devices` to check pairings. |

Keep the PC powered and awake when you need it. Pocket does not prevent sleep on Linux. If a session or model is missing, check that OMP and Pocket use the same Linux user, login and distribution. Inspect permissions with `./omp-pocket doctor` before changing them.

## 6. Optional startup and recovery

After a successful manual connection, `./omp-pocket autostart on` installs a user service. Run `./omp-pocket autostart status` to see whether it is enabled and running. Registration alone does not move a running process into systemd. Once all work is idle, use `./omp-pocket stop` and `./omp-pocket start` to switch. Check logs with `journalctl --user -u omp-pocket`. Review logs locally before sharing excerpts.

- A user service can run before Linux login if lingering is allowed. Check `loginctl show-user "$USER" -p Linger`. Autostart tries to enable lingering for this account. On a shared system, check the local policy first.
- On Windows, starting a user service requires a running distribution. Start it after sign-in, for example with `wsl.exe -d Ubuntu --exec /bin/true`, substituting the name from `wsl -l -v`. To avoid idle shutdown, use **Keep WSL running** if available or review `instanceIdleTimeout=-1` under `[general]` in [the global WSL configuration](https://learn.microsoft.com/windows/wsl/wsl-config). Windows sleep and sign-out can still interrupt a connection.
- If a shell-only proxy is required, configure the user service environment separately. Avoid putting credentials in the repository. Run `systemctl --user daemon-reload` after changing the configuration and restart when idle.
- To update, save drafts, finish active jobs, and back up the installation and data privately. Keep `~/.config/omp-pocket`, `~/.local/share/omp-pocket`, `~/Workspaces/OMP-Pocket`, OMP settings and original project folders on this host. Stop Pocket before swapping the code. Reinstall frozen dependencies, run `doctor` and re-register autostart if used. Restore the previous code and matching backup if needed.
- `./omp-pocket autostart off` removes startup registration. Run `./omp-pocket stop` separately to stop the current service. Revoke unneeded devices before stopping. Remove only this installation's hostname, tunnel and Access application when retiring it.

For acceptance, try pairing, creating and closing a test session, resuming a saved one, a photo, a restart and a sleep/wake cycle. Check after closing all WSL windows. A green Linux VM run alone cannot verify Windows power management, the real phone keyboard or an external route.
