<p align="center"><img src="assets/kinbot-banner.png" alt="Kinbot: a crew of friendly bot characters around the Kinbot mascot" width="100%"/></p>

# Install Kinbot on Linux

Kinbot runs your own AI bots on your computer. You type one command, and the rest happens in your browser.

For AI agents: the [Kinbot agent skill](../skills/kinbot/SKILL.md) has the commands to install, check, update and remove Kinbot.

## What you need

- A Linux desktop with systemd. Fedora, Ubuntu, Debian and most other desktop Linux systems have it.
- An AI subscription you already pay for: Claude Pro or Max, ChatGPT Plus or Pro, or Gemini through Antigravity.

The installer gets everything else.

## 1. Run the install command

Open a terminal, paste this line, and press Enter:

```sh
curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh | sh
```

> [!NOTE]
> The command installs the newest version from the [Kinbot releases](https://github.com/nitoba/kinbot/releases) page. If that page has no release yet, the installer stops and says it couldn't find the newest version.

The installer prints one short line per step, in English, like the `kinbot` command it installs. A step that is already done is skipped, so you can run the command again at any time.

1. **Bun.** If Bun 1.4.4 or newer is missing, the installer gets it and puts it in `~/.bun`. It doesn't ask for your password.
2. **T3 Code.** Kinbot reaches your AI accounts through T3 Code. A T3 Code that already runs, such as the desktop app, is used as it is. If the desktop app is installed but closed, the installer asks you to open it and waits 30 seconds. If T3 Code isn't there, the installer installs it and starts it in the background.
3. **Kinbot.** The installer downloads the newest release, checks it against the release's checksums, and puts it in `~/.kinbot`.
4. **Start.** The installer gets a key from T3 Code and starts Kinbot in the background.
5. **A name instead of a number.** The installer asks if you want Kinbot at <https://kinbot.localhost>. On a yes it asks for your computer's password once. See [The address](#the-address) below. On a no, or if this step fails, Kinbot stays at <http://127.0.0.1:3780>, which always works.
6. **Browser.** On a first install, your browser opens at a link that works once and makes you the owner. For another one: `kinbot setup-link`.

The last line says `Done!` and gives Kinbot's address.

## 2. Follow the guided setup

The first time Kinbot starts, it opens on a guided setup.

1. **Connect to T3 Code.** Wait for **T3 Code is connected**, then click **Continue**.

   <img src="assets/install/t3.png" alt="The Connect to T3 Code step, with T3 Code connected" width="720"/>

2. **Connect an AI account.** Click **Sign in** next to the account you pay for. Sign in on the tab that opens, then come back. The row then says **Connected** and shows your email.

   <img src="assets/install/providers.png" alt="The Connect an AI account step, with a list of AI accounts" width="720"/>

3. **Meet your first bot.** Pick a face, a name, and what the bot should help you with.

   <img src="assets/install/first-bot.png" alt="The Meet your first bot step, with a face, a name and a role" width="720"/>

4. **Install the app.** In Chromium, Chrome, Edge or Brave, click **Install**. Kinbot gets its own window and icon.

   <img src="assets/install/install-app.png" alt="The Install the app step" width="720"/>

5. **Turn on notifications.** Click **Turn on notifications** and allow them when the browser asks. Your bots can then reach you when one needs your approval, finishes a job, or a routine fails.

   <img src="assets/install/notifications.png" alt="The Turn on notifications step, with a sample notification" width="720"/>

6. **You're ready.** Click **Say hi to** and your bot's name to open its first chat.

   <img src="assets/install/ready.png" alt="The You're ready step, with a summary of what is set up" width="720"/>

> [!TIP]
> Steps 4 and 5 are optional: click **Skip this step** or **Not now**. To leave the setup halfway, click **Skip setup for now**, and Home then shows **Continue setup**. To run the setup again, open **Settings › General › Setup guide** and click **Set up again**.

## 3. Use Kinbot every day

Kinbot runs in the background. It starts when your computer starts, and so does a T3 Code that the installer set up.

- Open Kinbot from its app window, or go to <https://kinbot.localhost> (or <http://127.0.0.1:3780>, which always works).
- Your bots and settings are in `~/.kinbot`. If your old Kinbot (0.2.0 or a preview) still keeps its data in `~/.threebot`, nothing moves it for you: see [Coming from an old Kinbot in ~/.threebot](self-hosting.md#coming-from-an-old-kinbot-in-threebot).
- To reach Kinbot from your phone, open **Settings › Remote access**.

<img src="assets/install/phone.png" alt="Kinbot on a phone" width="195"/>

## The address

Kinbot opens at **<https://kinbot.localhost>**: a name and a lock in the browser, with no port number. The old address, **<http://127.0.0.1:3780>**, keeps working too.

The name comes from [portless](https://portless.sh), a small program that passes a name on to the program behind it. **The installer asks first**: *"Open Kinbot at https://kinbot.localhost? It asks for your computer password once. [Y/n]"*. Enter means yes. Type `n` and nothing is written and no password is asked: Kinbot stays at <http://127.0.0.1:3780>. When there is no terminal to ask (a script, a remote install) the installer doesn't ask and skips the name, unless you set `KINBOT_ADDRESS=on`.

On a yes, the password is asked once, and it pays for these steps and nothing else:

- a certificate is added to the ones your computer trusts, so the browser shows a lock and not a warning. Kinbot checks the certificate first (a single self-signed authority, named as portless names its own, that signed the proxy's own certificate), then hands its bytes to the system's own tools (`tee` into the trust folder, then `update-ca-trust` or `update-ca-certificates`). Nothing that runs as root reads or runs a file in your home folder;
- on Linux, programs of yours are allowed to use port 443, the port web addresses use (`net.ipv4.ip_unprivileged_port_start=443`, in `/etc/sysctl.d/99-kinbot-portless.conf`). Kinbot writes down what the value was and puts it back when you remove the address. This lowers a system-wide threshold, which is the price of a proxy that runs as you and not as root. The two ways around it were not adopted: a file capability (`setcap`) on the program that runs the proxy would have to sit on a copy of Bun that only root can change and keep up to date, and passing the port through systemd's socket activation needs a root-owned forwarding service plus a proxy that accepts an inherited socket, which portless doesn't;
- the portless proxy starts with your computer as a background service of yours (`kinbot-portless.service`; `tools.kinbot.portless` on a Mac), never as root. It runs Kinbot's own copy of Bun and of portless, kept in `~/.local/share/kinbot` (a folder bots can only read), and before every start the system's `sha256sum` checks the copy of Bun and Kinbot checks the copy of portless against the released one;
- one name, `kinbot.localhost`, is added that goes to Kinbot.

If a portless proxy already runs on your computer (another project of yours may have started one), Kinbot **uses it as it is**: it only adds its own name. It never starts a second proxy, never stops, restarts or cleans yours, and never makes a new certificate for it. If another program already holds port 443, or already has the name `kinbot.localhost`, Kinbot leaves it alone and stays at the old address.

**The certificate.** When Kinbot starts the proxy itself it makes the certificate too, with a name constraint: it may only sign `localhost`, names under `.localhost`, loopback addresses (127.x.x.x, ::1), and e-mail addresses and URIs on those hosts, and its only key usage is TLS servers, so a copy of its key is useless for any other site, address or purpose (S/MIME, client certificates). Kinbot makes the certificate in memory, notes its fingerprint, and only those exact bytes are ever given to the system's trust store (never a file read back from the folder, which something else could have swapped). A certificate that was already in `~/.portless` and that Kinbot didn't make is **never newly trusted** (unless your computer already trusts it); setup stops and says so.

A proxy that already runs keeps the certificate it has, **which has no name constraint** (portless makes it without one). Kinbot reuses such a proxy only if your computer already trusts its certificate (the usual case). If it doesn't, **Kinbot never makes your computer trust a certificate it didn't make itself**: setup stops and tells you to trust it yourself (for portless: `portless trust`), or to stop that proxy and let Kinbot start its own. The only certificate Kinbot ever hands to the system's trust store is the one it made, identified by its fingerprint. If you reuse an unconstrained certificate, whoever can read that proxy's `~/.portless/ca-key.pem` can sign for any site your computer trusts. When bots are isolated, Kinbot makes `~/.portless` (mode 700) and `~/.local/share/kinbot` before any bot session starts and hides or locks them, so a bot can't plant a certificate or a program there first. Setup also refuses a `~/.portless` or `~/.local/share/kinbot` that is a link, belongs to another user or can be written by others. The proxy's own fallback certificate (for `https://localhost` or an address with no host name) names `*.local`, which the constraint refuses, so that address isn't trusted by this certificate; Kinbot uses neither.

**If anything fails**, Kinbot undoes what that run did, in reverse (the setting, the service and its copies, the certificate it added, the route), says what happened in plain words, and stays at <http://127.0.0.1:3780>. Ctrl-C does the same. Before each change Kinbot writes down what is about to change (in `~/.config/kinbot/keys/`, where bots can't reach), so a run that is cut short, or an undo that fails, can still be finished with `kinbot address remove`. If the name was set up but Kinbot couldn't check that it answers (there is no `curl` to ask with), it says it is **not verified** and doesn't call it done.

| To do this | Type |
|---|---|
| Set the name up (or try again) | `kinbot address setup` |
| See whether it works | `kinbot address status` or `kinbot doctor` |
| Take Kinbot's name away, and what its setup changed | `kinbot address remove` |
| Install without the name | `curl -fsSL https://raw.githubusercontent.com/nitoba/kinbot/main/install.sh \| sh -s -- --no-address` |

`kinbot address remove` (and `kinbot uninstall`) removes only the names Kinbot added. When Kinbot started the proxy and no other name uses it, it also stops it, takes the certificate out and puts the port setting back, with one password again for the root part. When another name uses the proxy, it keeps running, and what to put back is remembered for later.

**Other profiles.** Each [extra profile](self-hosting.md#user-profiles) gets its own name under Kinbot's, such as `work.kinbot.localhost`, once Kinbot has its name. The profile's old link keeps working.

**Health.** **Health** shows the address: whether the name works and, if it doesn't, which part broke (the proxy isn't running, the computer doesn't trust the certificate, or the name goes to another program). `kinbot doctor` says the same in the terminal, and also whether the program the proxy runs is still the released one.

**Mac.** The Mac steps are written and checked with fakes, but not tried on a Mac yet. On a Mac the proxy runs as a launchd agent of yours, and the certificate goes into your own keychain (a system window asks); no password is typed in the terminal. **Windows** isn't covered yet: Kinbot stays at the old address.

**No Node needed.** portless asks for Node 24, but Kinbot runs it on Bun, which is already installed, so the installer doesn't add Node. Kinbot starts the proxy itself instead of using portless's own `service install` and `trust`: under Bun the first writes a service that needs Node, and both would run portless's script as root from your home folder.

**The real sudo steps are not tested yet.** They were written to run with fixed commands and checked with fakes, but nobody has run them with a real password on a computer without a proxy.

## Update, go back, or uninstall

A new install updates itself when a new release comes out, and waits while a bot is working. To update by hand, open **Settings › Updates**, run the install command again, or type `kinbot update`. If the new version doesn't start, Kinbot goes back to the version you had.

| To do this | Type |
|---|---|
| Update to the newest version | `kinbot update` |
| Go back to the version before the last update | `kinbot rollback` |
| Install one exact older version, such as 0.2.0 | `kinbot update 0.2.0 --allow-downgrade` (with bot isolation on it may ask you to stop the bots' conversations first, then add `--bots-stopped`) |
| Remove Kinbot and keep your bots and settings | `kinbot uninstall` (it also removes Kinbot's names, and what their setup changed when nothing else uses the proxy) |
| Remove Kinbot and delete your bots, chats and saved logins | `kinbot uninstall --purge` |

> [!WARNING]
> `kinbot uninstall --purge` deletes everything in `~/.kinbot`. Kinbot asks first. Type `s` and press Enter to confirm. You can't undo it.

Uninstalling leaves T3 Code and Bun installed, because other programs can use them. It leaves a portless proxy that other names use running; it only removes the names Kinbot added, and, when the proxy was Kinbot's alone, the proxy and what its setup changed (see [The address](#the-address)).

## Fix a problem

If the terminal says `kinbot: command not found`, type `~/.local/bin/kinbot` in place of `kinbot`.

| What you see | What to do |
|---|---|
| **T3 Code isn't answering** in the first step | Wait. Kinbot asks again every 10 seconds, or click **Try again**. If you use the T3 Code desktop app, open it. Otherwise restart your computer, or type `t3 service restart`. |
| The installer stops and asks you to open T3 Code | Open the T3 Code desktop app, then run the install command again. |
| The installer says it couldn't set up the address, or <https://kinbot.localhost> doesn't open | Kinbot still opens at <http://127.0.0.1:3780>. Type `kinbot doctor` to see which part broke, and `kinbot address setup` to try again. The password is asked again, so run it in a terminal you can type in. |
| The browser warns about the certificate at <https://kinbot.localhost> | Your computer doesn't trust the certificate yet, or Chrome needs `certutil` to read it (`sudo dnf install nss-tools`, or `sudo apt install libnss3-tools`). Type `kinbot address setup` and give the password. |
| The browser didn't open | Go to <http://127.0.0.1:3780> yourself. The setup waits there. The installer opens the browser only on a first install. |
| **Firefox can't install apps on Linux** | Kinbot works the same in a Firefox tab. For the app window, open <http://127.0.0.1:3780> in Chromium, Chrome, Edge or Brave and install it there. |
| **Notifications are blocked** | Allow notifications for Kinbot in your browser's site settings, then click **Turn on notifications** again. |
| Brave says it has no push service | In Brave, open **Settings › Privacy** and turn on **Use Google services for push messaging**. Or use Chrome or Edge. |
| The installer says port 3780 is already used by another program | Nothing was installed or started. Type `kinbot up --port 3790`, and open <http://127.0.0.1:3790>. Updates keep the new port. |

Something else? `kinbot doctor` says what is wrong in plain words, `kinbot status` shows what runs, and the log is `~/.kinbot/logs/gateway.log`. Report it on the [Kinbot issues](https://github.com/nitoba/kinbot/issues) page with the installer's last lines and the end of the log.
