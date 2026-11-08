# darksoulseek

Install this, then open it. Two things it cannot do for you: Docker has to be installed, and your router has to
forward TCP 50300 (the setup wizard walks you through both).

## 1. Install Docker

Download **Docker Desktop** for Mac: <https://www.docker.com/products/docker-desktop/>. Open it once and leave it
running. darksoulseek starts and stops the Soulseek containers itself.

## 2. Open the app

Drag **darksoulseek.app** into **Applications**, then open it.

macOS will refuse the first launch because the app is not signed. That is expected, and the fix is once per
machine:

- Right-click the app → **Open** → **Open** in the dialog, **or**
- `xattr -cr /Applications/darksoulseek.app` in Terminal.

## 3. Follow the wizard

First launch shows **First-time setup**: folders, your Soulseek account, optional Discogs details. It creates the
folders, generates the slskd key, writes the config and starts the containers. Nothing needs typing in a terminal.

You need a **new** Soulseek username for slskd — not your existing SoulseekQt one.

## 4. Forward port 50300

Soulseek peers connect *inbound* to you. Without the forward, searches return nothing.

In your router: reserve a fixed IP for this Mac, forward **TCP 50300** to it, then press **Check again** in the
wizard. The wizard tells you whether the port is reachable from the internet.

## Closing and quitting

Closing the window **does not quit**: searches and downloads keep running. The icon in the menu bar (top right)
brings the window back, and **Quit darksoulseek** there is the only way to stop it.

## Updating

Replace the app in Applications with the new copy. Your collection, settings, Soulseek login and downloads are
kept outside the app, in `~/Library/Application Support/darksoulseek`, and are never touched by an update.

## Where things are

| What | Where |
| --- | --- |
| Collection database, settings, logs | `~/Library/Application Support/darksoulseek` |
| Downloads, incomplete, library | The folders chosen in the wizard |
| slskd state | `~/Library/Application Support/darksoulseek/data/slskd` |
