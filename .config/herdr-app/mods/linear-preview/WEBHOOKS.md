# Linear webhook refresh

The Issues panel reads the linked project through its existing read-only GraphQL connection. On open, it gets the receiver's current cursor before loading the issue list. A changed cursor triggers another read. Events that arrive during a read queue one follow-up read. Reopening the panel or reconnecting to the receiver loads a fresh snapshot.

The receiver runs on this machine at `127.0.0.1:18762`. It validates Linear's signature and timestamp before advancing the cursor. An issue moved between projects advances both project cursors. Attachment events and events with incomplete project details advance the workspace cursor. The receiver keeps the cursors in memory and discards the event bodies.

## Setup

1. Route a public HTTPS URL to `http://127.0.0.1:18762/linear-webhook`. Publish this path alone. Herdr reads the cursor through the local `/changes` route.
2. In Linear's API settings, create a team-scoped webhook for **Issues** and **Issue attachments**. Use the HTTPS URL from step 1. Copy the signing secret from the webhook's details.
3. Enter the signing secret in the local password prompt. The receiver stores it in Ubuntu Keyring separately from the API key.

   ```sh
   /usr/bin/python3 -B ~/.config/herdr-app/mods/linear-preview/webhook.py configure ~/.config/herdr-app
   systemctl --user enable --now ~/.config/herdr-app/mods/linear-preview/herdr-linear-webhook.service
   ```

Herdr uses the 30-second fallback while the local receiver is unavailable and the Issues panel is active. The **Refresh** button is available in both modes. Keep the receiver reachable so Linear can deliver events while the modal is closed.

[Linear webhook setup and signing](https://linear.app/developers/webhooks)
