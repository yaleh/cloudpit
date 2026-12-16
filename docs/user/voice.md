# Voice

*Dictation into the composer, read-aloud for answers, and the Live Voice session.*

## 这个功能是什么（What this is）

Cloudpit has three voice surfaces, all off until you enable them:

- **Voice input** — push-to-talk dictation: a recording is transcribed and the text lands in the
  composer.
- **Read aloud** — an assistant message is spoken back.
- **Live Voice** — a realtime session where speech is sent continuously and replies are spoken,
  with **Mute** / **Unmute**, **Listening…** and a stop control.

Voice input and read-aloud use a recognition/synthesis backend (OpenAI-compatible, a local server,
or one of the built-in recognisers). Live Voice is a separate realtime relay with its own
**DashScope API key (Live Voice)** credential.

## 怎么用（How to use it）

**1. Enable voice.** Open **Settings → Voice**. With voice off, the page has one row:
**Enable voice** — *"Show the mic button and the read-aloud button on messages."* Turn it on.

**2. Choose the recognition service.** The page then expands into:

| Section | What it controls |
| --- | --- |
| **KEYBOARD SHORTCUTS** | **Enable voice shortcuts**, **Toggle dictation**, **Toggle Live Voice**, **Clear the composer**, **Send when stopped by shortcut**, **Other voice key cancels**. Click a box and press the keys; the binding follows the physical key. |
| **Voice Input / Live Voice** | Two tabs. **Voice Input** configures the recogniser; **Live Voice** holds the realtime relay credential and its optional **Speaker model** (the CAM++ model is downloaded on demand). |
| **Voice activity detection (VAD)** | Cuts dictation at speech pauses into separate requests. Turn it off when background noise is mistaken for speech; the recording is then split only at the 60-second request limit. |
| **BACKEND** | **Recognition service** — `openai-compatible`, `multimodal`, `dashscope-omni`, `sensevoice-local`, `sensevoice-wasm`, `dashscope-omni-relay` — plus **Shared backend** fields: **Base URL**, **API key**, **Speech-to-text model**, **Text-to-speech model**, **Voice**, **Audio format**. A local recogniser says it runs on this server and needs no key. |
| **LOCAL VOICE DATA** | **Save voice data (on this machine only)**, **Storage limit (bytes)**, and **Clear voice data**. Recordings and transcripts stay on the server that runs Cloudpit. |

A custom **Base URL** is called directly by the browser, so it must allow browser CORS requests.
Leave it blank to use the server-configured backend.

**3. Use the composer.** When a recogniser is configured, the composer shows the **Voice input**
mic button. Press it to start; press again (**Stop recording**) to transcribe —
**Transcribing…** while the request is out. A failure notice names the cause: for example
**UNAUTHORIZED** (*"The speech service rejected its key…"*), **NOT_CONFIGURED**, **QUOTA_EXHAUSTED**
or **NO_SPEECH_DETECTED**.

**4. Read an answer aloud.** Assistant messages carry **Read aloud**; while playing it becomes
**Stop**. Voice settings' **Audio format** and **Text-to-speech model** decide what is produced.

**5. Start Live Voice.** With a conversation open, the empty composer's submit button becomes
**Start Live Voice** (the waveform button). In the live session, **Listening…**, **Mute**,
**Unmute** and **Exit Live Voice** are the controls. Live Voice needs a conversation: before the
first message it answers *"Live Voice needs a conversation. Send a message first, then start Live
Voice."*

![The composer's Live Voice entry: the waveform button at the right end of the input row](../screenshots/chat-hero.png)

**What a bare instance reads.** On a fresh isolated instance with no voice credentials
(2026-12-16): enabling voice reveals every section above; the composer's mic stays hidden because no
recogniser is configured; **Start Live Voice** answers **"Voice disconnected — what you say now is
not heard. Exit and start Live Voice again."** with **"The server has no voice service credentials
configured."** Live Voice itself needs the DashScope key from **Settings → Voice → Live Voice** — or
the relay deployment described in [Voice realtime deployment](../operations/voice-five-vad-offline-comparison.md).

## 常见问题（Common questions）

**I enabled voice but there is no microphone button.**
The mic appears only when the server reports a configured recogniser. Set **Recognition service**
and its fields under **BACKEND**, or use a server-level backend, then reload the page. The **Live
Voice** entry can still be present while dictation is unavailable.

**Where do recordings go?**
To the recogniser you selected. With **Save voice data (on this machine only)** on, the recording
and its transcript are also stored under the server's voice data directory; **Clear voice data**
deletes them permanently.

**Does Live Voice use the same credential as dictation?**
No. Dictation uses **Recognition service**; Live Voice uses **DashScope API key (Live Voice)**.
Configuring one does not configure the other.

**Why does Live Voice say the connection was lost?**
The notice *"Voice disconnected — what you say now is not heard."* means the audio stream is gone.
Exit and start Live Voice again; nothing said during the gap is recoverable.

## 相关（Related）

- [Chat and composer](./chat-and-composer.md) — the input box the transcript goes into.
- [Settings and diagnostics](./settings-and-diagnostics.md) — the Voice tab in the settings map.
- [Voice realtime comparisons](../operations/voice-realtime-continuous-calibration.md) — operator measurements.
- [Deployment](../admin/deployment.md) — server-level voice configuration.
