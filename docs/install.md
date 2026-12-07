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

The installer prints one short line per step, in Portuguese. A step that is already done is skipped, so you can run the command again at any time.

1. **Bun.** If Bun 1.4.4 or newer is missing, the installer gets it and puts it in `~/.bun`. It doesn't ask for your password.
2. **T3 Code.** Kinbot reaches your AI accounts through T3 Code. A T3 Code that already runs, such as the desktop app, is used as it is. If the desktop app is installed but closed, the installer asks you to open it and waits 30 seconds. If T3 Code isn't there, the installer installs it and starts it in the background.
3. **Kinbot.** The installer downloads the newest release, checks it against the release's checksums, and puts it in `~/.threebot`.
4. **Start.** The installer gets a key from T3 Code and starts Kinbot in the background.
5. **Browser.** On a first install, your browser opens at <http://127.0.0.1:3780/?welcome=1>.

The last line says `Pronto!` and gives Kinbot's address.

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

- Open Kinbot from its app window, or go to <http://127.0.0.1:3780>.
- Your bots and settings are in `~/.threebot`. The folder keeps the name of Threebot, the project Kinbot is built on, so Kinbot can keep taking in its updates.
- To reach Kinbot from your phone, open **Settings › Remote access**.

<img src="assets/install/phone.png" alt="Kinbot on a phone" width="195"/>

## Update, go back, or uninstall

A new install updates itself when a new release comes out, and waits while a bot is working. To update by hand, open **Settings › Updates**, run the install command again, or type `kinbot update`. If the new version doesn't start, Kinbot goes back to the version you had.

| To do this | Type |
|---|---|
| Update to the newest version | `kinbot update` |
| Go back to the version before the last update | `kinbot rollback` |
| Install one exact older version, such as 0.2.0 | `kinbot update 0.2.0 --allow-downgrade` |
| Remove Kinbot and keep your bots and settings | `kinbot uninstall` |
| Remove Kinbot and delete your bots, chats and saved logins | `kinbot uninstall --purge` |

> [!WARNING]
> `kinbot uninstall --purge` deletes everything in `~/.threebot`. Kinbot asks first. Type `s` and press Enter to confirm. You can't undo it.

Uninstalling leaves T3 Code and Bun installed, because other programs can use them.

## Fix a problem

If the terminal says `kinbot: command not found`, type `~/.local/bin/kinbot` in place of `kinbot`.

| What you see | What to do |
|---|---|
| **T3 Code isn't answering** in the first step | Wait. Kinbot asks again every 10 seconds, or click **Try again**. If you use the T3 Code desktop app, open it. Otherwise restart your computer, or type `systemctl --user restart t3code`. |
| The installer stops and asks you to open T3 Code | Open the T3 Code desktop app, then run the install command again. |
| The browser didn't open | Go to <http://127.0.0.1:3780> yourself. The setup waits there. The installer opens the browser only on a first install. |
| **Firefox can't install apps on Linux** | Kinbot works the same in a Firefox tab. For the app window, open <http://127.0.0.1:3780> in Chromium, Chrome, Edge or Brave and install it there. |
| **Notifications are blocked** | Allow notifications for Kinbot in your browser's site settings, then click **Turn on notifications** again. |
| Brave says it has no push service | In Brave, open **Settings › Privacy** and turn on **Use Google services for push messaging**. Or use Chrome or Edge. |
| The installer says the app doesn't answer on port 3780 | Another program uses that port. Type `kinbot up --port 3790` and then `kinbot service restart`, and open <http://127.0.0.1:3790>. Updates keep the new port. |

Something else? `kinbot status` shows what runs, and the log is `~/.threebot/logs/gateway.log`. Report it on the [Kinbot issues](https://github.com/nitoba/kinbot/issues) page with the installer's last lines and the end of the log.
