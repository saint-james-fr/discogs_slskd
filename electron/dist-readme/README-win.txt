darksoulseek — open on Windows (unsigned build)
================================================

This build is not code-signed, so Windows SmartScreen shows a warning the
first time you run it. That is normal for a personal build, not a bug in the
app.

1. Unzip this archive (right-click -> Extract All).
2. Keep the whole folder together — darksoulseek.exe needs the "resources"
   folder beside it. Running the .exe out of the zip archive will not work.
3. Run darksoulseek.exe. When Windows says "Windows protected your PC":
     More info  ->  Run anyway
   You only need to do this once.

There is nothing to install: this is a portable build. Delete the folder to
remove it. To update, replace the folder with the new one; your data is
elsewhere and is not touched.

Where your data lives

  %APPDATA%\darksoulseek

That holds the database, your settings and the Soulseek engine's state, so
replacing the app folder never loses your collection or your download
history.

Notes

  • The app lives in the system tray. Closing the window keeps it running, so
    searches and downloads continue; quit it from the tray icon.
  • Full setup (Soulseek account, Discogs token, folders) is inside the app
    after it opens.
  • Windows may ask for permission to let the app through the firewall. Allow
    it on private networks: Soulseek needs it to download.
