# VoiceGuard — Real-Time AI Voice Clone Detection & Prevention

A browser-based prototype for **Smart India Hackathon** that detects AI-generated /
cloned voices in real time and demonstrates a prevention pipeline (verification
challenge + auto-block) around that detection.

---

## 1. What's inside

| Screen | What it does |
|---|---|
| **Live Monitor** | Turns on your microphone, streams the signal through the detection engine, and shows a live authenticity score, waveform, mini-spectrogram, and per-feature breakdown. Five consecutive high-risk windows trigger the simulated auto-block. |
| **Analyze a Recording** | Drag-and-drop **any recorded clip** — a voice memo, a phone call recording, a song, a podcast snippet, or a video's audio (MP3, WAV, M4A, OGG, AAC, FLAC, OPUS, MP4, MOV, 3GP, AMR) — for a full forensic pass: a Human-voice % / AI-generated % split, an overall verdict, and a second-by-second risk chart. For video files, the audio track is decoded and analyzed automatically — nothing else about the video is inspected. If a clip is mostly music or has little identifiable speech, the app says so plainly instead of forcing a confident-sounding verdict onto audio it can't meaningfully judge. |
| **Incident Log** | Every detection event this session, exportable as CSV — useful as an evidence trail. |
| **How Detection Works** | Plain-language explanation of the five signals used, and how this prototype would evolve into a production system. |

Everything runs **entirely client-side** — no server, no upload, no API keys.
Open `index.html` and it works offline (aside from loading the Google Fonts
stylesheet, which fails gracefully to system fonts if there's no network).

## 2. How to run it

**Option A — just open it**
Double-click `index.html`. Modern browsers (Chrome, Edge, Firefox) will run it
directly. Microphone access requires either `file://` (most browsers allow it
for local files) or serving it over `http://localhost` / `https://`.

**Option B — local server (recommended for the mic demo)**
```bash
cd voiceguard
python3 -m http.server 8000
# then open http://localhost:8000
```
or
```bash
npx serve .
```

No build step, no dependencies to install.

## 3. Detection approach

This prototype combines six acoustic heuristics that the anti-spoofing
research literature associates with synthetic/cloned speech, into a single
weighted **authenticity score (0–100)** — plus a separate **confidence
rating** (low/medium/high) so the app never dresses up a weak read as a
certain one:

1. **Pitch stability** — Hann-windowed, center-clipped autocorrelation F0
   tracking with first-strong-peak preference (v2: cuts down octave errors
   versus a naive global-maximum search). Real voices show natural
   micro-variation that many vocoders smooth away.
2. **Spectral flatness** — synthetic speech spectra tend to be more uniform
   than the irregular harmonic structure of a human vocal tract.
3. **High-frequency artifacts** — neural vocoders often leave faint periodic
   energy above 6 kHz.
4. **Breath & pause cadence** — coefficient of variation of the short-time
   energy envelope; mechanically even cadence is a red flag.
5. **Micro-jitter/shimmer** — frame-to-frame amplitude variation that's hard
   for generative models to fully reproduce.
6. **Harmonic clarity** *(new in v2)* — a rough harmonic-to-noise-ratio proxy
   taken from the pitch tracker's own confidence. Near-perfect, textbook-clean
   periodicity with almost no noise floor is a mild synthetic tell; natural
   mic recordings usually sit in a broad, moderately-clear band instead.

All six run on-device with the Web Audio API (`AnalyserNode` for the live
mic — now at a wider 4096-sample window for steadier pitch tracking — and a
small hand-written FFT for uploaded files) — see `js/detector.js`. The score
is shown two ways for clarity: as an **authenticity score**, and split into
a **Human voice % / AI-generated %** pair (the two always add to 100%). For
MP4/MOV uploads, `decodeAudioData` pulls the audio track straight out of the
container — no video frames are read or stored.

**Confidence, not just a score.** Every result also carries a confidence
level, computed from how much clear voiced audio was available, how well
the six signals agree with each other, and how many analysis windows went
into the number. A high score with low confidence is flagged as such in the
UI (live monitor hint text, file verdict subtitle, and the Incident Log's
Confidence column) rather than presented with false certainty.

**This is a heuristic demo, not a trained classifier — and it cannot be
made to detect AI voices "perfectly."** No amount of hand-tuning closes that
gap; only a properly trained model on labeled real-vs-cloned audio (see §4)
can meaningfully approach that. What this v2 update does do is (a) make the
individual signals more robust — the improved pitch tracker alone removes a
common class of false positives caused by octave-doubling errors on ordinary
speech — and (b) make the tool honest about its own uncertainty instead of
hiding it. It can still be fooled by unusual but
genuine recording conditions (heavy compression, telephony codecs, noisy
rooms), and a very high quality clone can still evade a hand-tuned score.

## 4. Path to production

- Replace the hand-tuned heuristics with a trained anti-spoofing classifier —
  e.g. an **AASIST** or **RawNet2**-style architecture fine-tuned on datasets
  such as **ASVspoof 2019/2021** — exported to run as a lightweight model at
  the network edge (telecom gateway, contact-center middleware, or as an SDK
  inside a calling app).
- Keep this browser UI as the **explainable front end**: show the model's
  confidence broken down by the same kind of interpretable signals, so an
  end user or analyst understands *why* something was flagged.
- Add streaming diarization so multi-speaker calls are scored per speaker,
  not as one blended signal.
- Feed confirmed incidents back into the training set (human-in-the-loop
  relabeling) to keep the model current as cloning tools improve.
- For file analysis, this prototype caps processing at the first ~90 seconds
  of a clip so the in-browser demo stays responsive; a production backend
  would stream-process full-length audio.

## 5. Project structure

```
voiceguard/
├── index.html        # App shell + all four views
├── css/
│   └── styles.css     # Design system (tokens, layout, components)
├── js/
│   ├── detector.js     # DSP + heuristic scoring engine (FFT, features, scoring)
│   └── app.js           # UI wiring: nav, live capture loop, file analysis, log
└── README.md
```

## 6. Presenting this at SIH

Suggested demo flow:
1. Open **Live Monitor**, start listening, talk normally → show a high,
   stable authenticity score.
2. Click **"Simulate a spoofed-call sample"** → show the score drop, the
   verification-challenge toast, and (after repeated flags) the simulated
   auto-block, all logged to the **Incident Log**.
3. Switch to **Analyze a Recording**, drop in a sample clip → walk the judges
   through the segment-by-segment risk chart.
4. Close on **How Detection Works** to explain the signals and the roadmap
   to a production-grade trained model — this shows judges you understand
   the gap between a hackathon prototype and a deployable system, which is
   usually worth more points than pretending the demo is production-ready.

## 7. Known limitations (be upfront about these with judges)

- Heuristic scoring, not a trained neural classifier — see §3.
- Best suited to clean, single-speaker audio; heavy background noise or
  multiple overlapping speakers will reduce accuracy.
- Live mic scoring is a real-time approximation refreshed roughly once per
  second, not a frame-perfect stream classifier.
- No server-side component — by design, for privacy and offline use — so
  there's no cross-device/cross-call correlation in this build.
