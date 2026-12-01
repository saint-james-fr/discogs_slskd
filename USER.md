# darksoulseek

> **This guide documents the legacy Electron app.** The app is now `rebuild/` (Rust + Tauri): it needs no Docker,
> starts the bundled slskd itself, and keeps its data under `com.darksoulseek.rebuild`. The self-hosted daemon is
> documented in `rebuild/deploy/README.md`; this file's Docker and folder steps do not apply to it.

Install this, then open it. Two things it cannot do for you: Docker has to be installed, and your router has to
forward TCP 50300 (the setup wizard walks you through both).

## 1. Install Docker Desktop (once, about ten minutes)

Download **Docker Desktop** for Mac: <https://www.docker.com/products/docker-desktop/>.

- Pick **Apple chip** if your Mac is from 2021 or later, **Intel chip** otherwise (Apple menu → About This Mac).
- Open the downloaded `.dmg` and drag the whale into **Applications**.
- Open Docker Desktop once and accept the terms. macOS asks for your password to install its two helper
  components; that is normal.
- Leave it running. The whale sits in the menu bar and stops animating once the engine is up, which can take a
  minute after you log in.

darksoulseek starts and stops the Soulseek containers itself, but Docker Desktop has to be installed and open while
the app runs. If you close it, the app keeps working but stops talking to Soulseek until you open it again.
[OrbStack](https://orbstack.dev) works too, if someone recommends it; the app only needs a working `docker` command.

## 2. Open the app

Drag **darksoulseek.app** into **Applications**, then open it.

macOS will refuse the first launch because the app is not signed. That is expected, and the fix is once per
machine:

- Right-click the app → **Open** → **Open** in the dialog, **or**
- `xattr -cr /Applications/darksoulseek.app` in Terminal.

## 3. Follow the wizard

First launch shows **First-time setup**: Docker, folders, your Soulseek account, Discogs, then two preferences. It
creates the folders, generates the slskd key, writes the config and starts the containers. Nothing needs typing in
a terminal.

If Docker is not installed yet, the first step says so and lists the steps above in order; install it, then press
**Check again** — no need to restart the app or redo the form. Once Docker answers, the Soulseek engine starts
downloading by itself and the step shows a progress bar: keep filling the rest of the wizard, and it will be ready.

You need a **new** Soulseek username for slskd — not your existing SoulseekQt one.

The last step asks two things worth deciding now rather than discovering later: the **lowest quality worth
downloading** (anything below it is still listed but flagged), and whether to **bring your Discogs collection in
now**. Ticking the second runs one sync on the first launch, in the background, so the app opens with your records
instead of an empty list. It is a one-off: afterwards, use **Check for new records** in Settings.

At the end, press **Restart and open the app**. The restart is needed because the server read its configuration
before the wizard wrote it; the button does it for you.

## 4. Forward port 50300 (once, in your router)

Soulseek peers connect *inbound* to you. Without the forward, searches return nothing. This is the step that sounds
scariest and is the quickest: it is five clicks in a web page, and the wizard lists them while you do it.

1. **Keep the Mac on one address.** Apple menu → System Settings → Wi-Fi → Details → **Private Wi-Fi address** set
   to **Fixed**. Skip this and the rule below stops working the next time the Mac renews its address.
2. **Open the router's page.** In a browser, go to `192.168.1.1` — or whatever address is printed on the router's
   sticker, together with its admin password. If someone set a custom password, ask them for it.
3. **Reserve an address for the Mac.** The page is usually called **DHCP reservation**, **Static lease** or
   **Bind IP**. Reserve one address for this Mac, for example `192.168.1.36`.
4. **Add the rule.** Find **Port forwarding** (also **NAT** or **Virtual server**). Protocol **TCP**, external port
   `50300`, internal port `50300`, destination the reserved address, source empty, enabled.
5. **Press Check again in the wizard.** It tests the port from the internet, the way a stranger's Soulseek client
   would. It can take a minute to apply.

Still closed after two minutes? Check that macOS's firewall is not blocking darksoulseek (System Settings → Network →
Firewall), and that nothing else on the network changed your reserved address. You can also press **Open the app**
anyway: everything except search results works, and the same check lives in Settings for later.

### Windows

Reserve this PC in the router (DHCP reservation), forward **TCP 50300** to that address, then allow inbound **TCP
50300** in **Windows Defender Firewall** (Advanced settings → Inbound Rules → New Rule → Port). The wizard and
**Settings → Connections** show the same checklist and **Check again** button as on macOS.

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
