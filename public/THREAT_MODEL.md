# Security notes for Kewas

The server accepts file requests under the app path. Speech runs on your device. The app checks each part of the model before use. The browser limits requests to this site and blocks other sites from framing the recorder.

The site and recorder share a browser origin. A compromised browser, extension, device or site could read data in that profile. The browser holds the keys for local audio and stores note details and transcripts in the profile. Files you export are ordinary, readable files. Choose a safe location.

If you open an audio file, use a file you trust. Keep your browser up to date. When you finish recording, check its microphone indicator. Close the tab and revoke access in your browser settings if you no longer need it.
