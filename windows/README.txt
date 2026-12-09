Kinbot for Windows
====================

Nothing to install. Double-click Kinbot.exe.

The first run sets Kinbot up for this Windows account:

  * copies the app to %LOCALAPPDATA%\Programs\Kinbot
  * starts the gateway in the background (it keeps running, and starts again at logon)
  * adds Kinbot to the Start Menu
  * opens the app in its own window

Later runs open instantly; the gateway is already there.

Requirements
------------

  Windows 10 or 11 (64-bit). Node.js is included in runtime\node.exe, so nothing
  else has to be installed.

  Kinbot talks to T3 Code: keep it running (the T3 Code app, or `t3 up`).
  The first run asks `t3` for a token and saves it for a year. If T3 Code is not
  installed yet, Kinbot still opens and tells you what is missing.

Where things live
-----------------

  App          %LOCALAPPDATA%\Programs\Kinbot
  Settings     %USERPROFILE%\.kinbot  (.env, token, password, bots)
  Logs         %USERPROFILE%\.kinbot\logs\gateway.log
  Start Menu   Kinbot
  Autostart    Start Menu > Startup > Kinbot

Commands (optional, run in this folder with the bundled Node)
--------------------------------------------------------------

  runtime\node.exe app\server\cli.mjs status
  runtime\node.exe app\server\cli.mjs service restart
  runtime\node.exe app\server\cli.mjs --help

Uninstall
---------

  Delete %LOCALAPPDATA%\Programs\Kinbot, the Kinbot shortcuts in the Start
  Menu (including Startup), and %USERPROFILE%\.kinbot if you also want your
  settings and bots gone. The gateway keeps running until you sign out or end
  node.exe.
