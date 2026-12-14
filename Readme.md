# M.A.G.N.U.S. — Spatial AI Personal Assistant

**M.A.G.N.U.S.** is a J.A.R.V.I.S.-inspired personal AI assistant built with **React**, **TypeScript**, **Node.js/Express**, **Google Gemini AI**, and **Firebase Firestore**. It features an interactive orbital particle HUD, voice and passcode security, hands-free wake-word detection, cloud memory, and cross-platform smart calling for both Windows desktop and mobile PWA.

---

## Core Capabilities

- **Interactive Spatial HUD:** HTML5 Canvas orbital sphere (`JarvisSphere`) that reacts visually to `IDLE`, `LISTENING`, `THINKING`, and `SPEAKING` states.
- **Voice & Passcode Security:** Locks the HUD behind voice passphrase or typed passcode authentication (`x-magnus-passcode` header validation).
- **Hands-Free Wake-Word (`"Hey MAGNUS"`):** Continuous speech listener with Web Audio API chimes and spoken responses.
- **Multi-Model Gemini Fallback:** Uses `@google/genai` with automatic model fallback (`gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.1-flash-lite`) so responses stay reliable.
- **Cloud Memory & Contacts:** Stores saved facts, contacts, user title preferences, and chat logs in Firebase Firestore (with automatic local JSON fallback).
- **Cross-Platform Smart Calling:** Opens the native phone dialer (`tel:`) on mobile and WhatsApp (`wa.me`) on Windows desktop.
- **Live Briefings & Weather:** Fetches real-time global city weather (Open-Meteo API) and top Indian news headlines (Google News RSS).
- **Windows OS Automation:** Controls Wi-Fi, Bluetooth settings, system volume, media playback, focus timers, and desktop apps via voice or text.
- **Mobile PWA Support:** Runs over local network HTTPS (`@vitejs/plugin-basic-ssl`) with network-first service worker caching (`sw.js`) so mobile browsers grant full microphone permissions.

---

## Folder Structure

```text
MAGNUS/
├── magnus-server/              # Express backend & neural core
│   ├── server.js               # API endpoints, intent router, Gemini & Firestore logic
│   ├── .env.example            # Environment variables template
│   └── package.json
├── magnus-web/                 # React + TypeScript + Vite frontend
│   ├── public/
│   │   ├── manifest.webmanifest
│   │   └── sw.js               # Network-first service worker
│   ├── src/
│   │   ├── components/
│   │   │   └── JarvisSphere.tsx
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── vite.config.ts
│   └── package.json
├── Start-MAGNUS.bat            # 1-click Windows launcher for backend + frontend
└── README.md
```

---

## Quick Setup

### 1. Backend Setup (`magnus-server`)

```bash
cd magnus-server
npm install
```

Create a `.env` file inside `magnus-server/`:

```env
PORT=3001
GEMINI_API_KEY=your_google_ai_studio_api_key
MAGNUS_PASSCODE=what is your name magnus
```

*(Optional)* Place your Firebase Admin `serviceAccountKey.json` inside `magnus-server/` to enable Firestore cloud sync. If omitted, MAGNUS automatically uses local `magnus-memory.json`.

Start the server:

```bash
node server.js
```

### 2. Frontend Setup (`magnus-web`)

Open a second terminal:

```bash
cd magnus-web
npm install
npm run dev
```

- **Desktop:** Open `https://localhost:5173/`
- **Mobile (Same Wi-Fi):** Open `https://<your-pc-ip>:5173/`, accept the local SSL certificate once, and tap **Add to Home Screen** to install as a PWA.

### 3. One-Click Windows Launch

Double-click `Start-MAGNUS.bat` in the root folder to start both servers in the background and launch the HUD in your browser automatically.

---

## Voice & Text Commands

- **Unlock HUD:** `"What is your name magnus"`
- **Daily Briefing:** `"Brief me"` or `"Morning briefing"`
- **Weather Check:** `"Weather in Madurai"` or `"Temperature in Chennai"`
- **Save Memory:** `"Remember that my hackathon is on Friday"`
- **Set User Title:** `"Call me Aparajith"`
- **Save Contact:** `"Save contact Amma 9876543210"`
- **Make a Call:** `"Call Amma"` (or `"Call 9876543210"`)
- **Focus Timer:** `"Set a timer for 25 minutes"`
- **Open Apps / Sites:** `"Open YouTube"`, `"Open VS Code"`, `"Open WhatsApp"`
- **System Controls:** `"Volume up"`, `"Mute"`, `"Pause music"`, `"Turn off Wi-Fi"`

---

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, Lucide Icons, HTML5 Canvas, Web Speech API, Web Audio API
- **Backend:** Node.js, Express, Google Gen AI SDK (`@google/genai`), Firebase Admin SDK
- **External APIs:** Open-Meteo Geocoding & Forecast APIs, Google News RSS

---

## Author

**Aparajith S** — B.Tech Computer Science and Engineering