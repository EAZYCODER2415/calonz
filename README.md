<p align="center">
  <img src="public/logo.svg" alt="CalOnz logo" width="84" height="84" />
</p>

<h1 align="center">CalOnz</h1>

<p align="center">
  <strong>Automatically turn Google Forms &amp; Microsoft Forms event registrations into calendar events—zero copy-paste friction.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Manifest-V3-4F46E5?style=flat-square" alt="Manifest V3" />
  <img src="https://img.shields.io/badge/Browsers-Chrome%20%7C%20Edge-2563EB?style=flat-square" alt="Chrome and Edge" />
  <img src="https://img.shields.io/badge/Stack-WXT%20%C2%B7%20React%2019%20%C2%B7%20TypeScript-0284C7?style=flat-square" alt="WXT React TypeScript" />
</p>

---

## Project Overview

### Problem & Solution
University students constantly register for workshops, hackathons, club recruitments, networking mixers, and seminars via ad-hoc **Google Forms** and **Microsoft Forms**. Unlike formal calendar invites, submitting a web form leaves zero footprint on a student's schedule—leading to missed events, double-bookings, and tedious manual copy-pasting right after hitting **Submit**. Worse, student clubs rarely send `.ics` confirmation emails, and registrations often cross ecosystem boundaries (e.g., signing up on a university Microsoft Form while managing life on a personal Google Calendar).

**CalOnz** (*"Calendar + Onz"*) solves this client-side at the exact moment of registration. It silently monitors supported form pages in your browser, distinguishes genuine event signups from regular surveys or feedback forms, extracts structured event metadata (title, date/time, venue/meeting link, category, and source form URL), and syncs directly to **Google Calendar** or **Microsoft Outlook**—with a 1-click **`.ics` download** fallback whenever you're offline or blocked by school IT policies.

### Target Users
- **University & college students** signing up for workshops, hackathons, career talks, and club events.
- **Cross-ecosystem users** filling out organizational Microsoft Forms while living in Google Calendar (or vice versa).
- **Event & club attendees** who want reliable, hands-free calendar entries with a direct link back to the original registration form.

### Core Features
- **Zero-Intrusion Heuristic Gatekeeper:** Combines temporal inputs/`chrono-node` NLP parsing, attendee identity fields (email, full name, student/matric ID, Telegram/Discord handle), and event semantics—while suppressing non-event surveys, Likert scales, and post-event feedback forms with past-only dates.
- **Multi-Page & "Start Now" Continuity:** Preserves titles, venue hints, descriptions, and selections across Microsoft Forms cover screens and multi-section Google Forms using `chrome.storage.session` keyed by canonical form URL.
- **Selection-Aware Extraction & Smart Defaults:** Prioritizes user-selected radio/dropdown timeslots over generic header dates, applies context-aware fallback durations (`+2h` for workshops/hackathons, `+1h` otherwise), formats all-day events cleanly, anchors the local IANA timezone, classifies events (`Hackathon`, `Workshop`, `Networking / Mixer`, `Seminar`, `Event`), and appends `Registered via: <formUrl>` to every event description.
- **Live Dual Calendar Sync (OAuth 2.0):** Connects to **Google Calendar API v3** and **Microsoft Graph API v1.0** with full **My Calendars** & **Other Calendars** sub-calendar selection, custom default reminders (`15m`, `30m`, `1h`, or calendar default), automatic token renewal/refresh, and single-retry `401` recovery.
- **Shadow-DOM In-Page UI & Resilient Fallbacks:**
  - Compact top-right **Live Status Banner** when actively tracking an event form (with **Preview Parsed Details**).
  - Post-submit **Confirmation Toast** with instant auto-add + **`Undo`** / **`View / Edit`**, optional *"Show work before submission"* review mode, refresh-safe `submissionId` idempotency, and graceful error recovery (institutional admin consent blocks, expired sessions, offline mode) with 1-click RFC 5545 **`.ics` download**.
- **Privacy-First Local Detection:** All DOM inspection and date parsing run locally in your browser on strictly scoped form hosts (`docs.google.com/forms/*`, `forms.office.com/*`, `forms.cloud.microsoft/*`). Event details are only sent to your chosen calendar when you submit an event registration.

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Extension Framework** | [WXT](https://wxt.dev/) (Manifest V3) | Single-codebase Chrome & Edge MV3 builds with service worker lifecycle |
| **UI & Language** | React 19, TypeScript, Vite, Scoped CSS | Lightweight Shadow DOM toast, `360×480px` Popup, and Settings page (no heavy UI frameworks) |
| **Date / NLP Parsing** | [`chrono-node`](https://github.com/wanasit/chrono) | Local natural-language date/time range extraction with zero backend latency |
| **Authentication** | `chrome.identity.launchWebAuthFlow` + Web Crypto API | Direct browser OAuth for Google (optional `https://` proxy for PKCE) & OAuth 2.0 `S256` PKCE for Microsoft Entra ID—zero client secrets in the bundle |
| **Calendar APIs** | Google Calendar API v3 & Microsoft Graph API v1.0 | Live event creation, in-place updates, undo deletion, and paginated My Calendars / Other Calendars listing |
| **Extension Storage** | `chrome.storage.sync`, `.local`, `.session` | Synced user preferences, local OAuth tokens & last 5 synced events, and ephemeral multi-page drafts |

---

## Project Structure & Environment Variables

### Directory Layout

```text
form2cal/
├── .env.example                 # Template for OAuth client IDs (copy to .env)
├── .gitignore                   # Excludes .env, .env.*, node_modules, .output, .wxt
├── package.json                 # Scripts & minimal dependencies (React 19 + chrono-node)
├── wxt.config.ts                # WXT config, srcDir ('src'), MV3 permissions & host scopes
├── public/
│   ├── logo.svg                 # CalOnz vector brand mark
│   └── icon/                    # Manifest PNG icons (16, 32, 48, 96, 128px)
└── src/
    ├── vite-env.d.ts            # Strict ImportMetaEnv typings for VITE_* variables
    ├── components/
    │   ├── ConfirmationToast.tsx # Shadow-DOM post-submit toast, error recovery & .ics button
    │   ├── ConfirmationToast.css
    │   ├── LiveStatusBanner.tsx  # Upper-right tracking indicator on active event forms
    │   ├── OnboardingCard.tsx    # First-install 3-step "How It Works" card
    │   ├── OnboardingCard.css
    │   └── Icons.tsx             # BrandLogo, GoogleCalendarIcon, OutlookCalendarIcon SVGs
    ├── entrypoints/
    │   ├── background.ts         # MV3 service worker (OAuth PKCE, Calendar APIs, session access)
    │   ├── content.ts            # Form lifecycle, multi-page draft sync, submit hooks & Shadow DOM
    │   ├── popup/                # 360×480px toolbar popup (active toggle + last 5 synced events)
    │   └── options/              # Settings page (calendar accounts, reminders, privacy & disconnect modal)
    └── utils/
        ├── calendarAuth.ts       # PKCE auth, token refresh, error classifier & Calendar REST clients
        ├── eventExtractor.ts     # Timeslot override, category classifier, duration/all-day/TZ & source URL
        ├── eventGatekeeper.ts    # 3-signal scoring + survey/Likert/past-date false-positive suppression
        ├── formDomReader.ts      # Resilient Google Forms & Microsoft Forms DOM scraper
        ├── icsExporter.ts        # Zero-dependency RFC 5545 .ics calendar file generator
        ├── platformDetector.ts   # Supported host detection, canonical URLs & confirmation detection
        ├── sessionDraftStore.ts  # chrome.storage.session multi-page drafts & submissionId idempotency
        ├── settingsStore.ts      # chrome.storage.sync settings & recentSyncedEvents helpers
        └── types.ts              # Shared TypeScript interfaces and runtime message contracts
```

### Environment Variables

CalOnz reads all OAuth configuration at build time from a root `.env` file via Vite's `import.meta.env.VITE_*` mechanism—**never commit `.env` or hardcode client secrets in source files**.

1. Copy `.env.example` to `.env` in the project root:
   ```bash
   cp .env.example .env
   ```
2. Fill in your OAuth client IDs:

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `VITE_GOOGLE_CLIENT_ID` | For Google Sync | *(empty)* | Google Cloud OAuth 2.0 Client ID configured with `calendar.events` & `calendar.readonly` scopes |
| `VITE_GOOGLE_TOKEN_PROXY_URL` | Optional *(leave empty)* | *(empty — direct browser OAuth)* | **Leave empty** for client-only builds (uses direct `launchWebAuthFlow` without a backend). Only set this to a real `https://` backend/edge proxy URL (e.g., Cloudflare Worker) if you handle Google PKCE token exchange server-side. **Never paste a Google Client Secret (`GOCSPX-...`) or `*.chromiumapp.org` redirect URL here.** |
| `VITE_MICROSOFT_CLIENT_ID` | For Outlook Sync | *(empty)* | Microsoft Entra ID (Azure AD) SPA / Public Client Application ID with `Calendars.ReadWrite`, `User.Read`, and `offline_access` |
| `VITE_MICROSOFT_TENANT_ID` | Optional | `common` | Entra tenant (`common` supports both personal Microsoft accounts and university org accounts) |

> **Redirect URIs:** Register the extension redirect URLs in your Google Cloud / Microsoft Entra app settings. After loading the extension unpacked, inspect the CalOnz service worker console (`chrome://extensions`) and run:
> ```js
> console.log('Google:', chrome.identity.getRedirectURL('google'));
> console.log('Microsoft:', chrome.identity.getRedirectURL('microsoft'));
> ```

### Local Development & Build

```bash
# Install dependencies
npm install

# Type-check with TypeScript
npm run compile

# Build production Chromium MV3 bundle (.output/chrome-mv3)
npm run build

# Package distributable .zip for store submission
npm run zip
```

---

## How to Use

### 1. Install CalOnz

Get CalOnz directly from your browser's official extension store:

- **Google Chrome:** [Chrome Web Store — CalOnz](https://chromewebstore.google.com/) *(store listing link — update with your published extension ID)*
- **Microsoft Edge:** [Microsoft Edge Add-ons — CalOnz](https://microsoftedge.microsoft.com/addons/) *(store listing link — update with your published extension ID)*

<details>
<summary><strong>Or install locally from source (Developer Mode)</strong></summary>

1. Configure `.env` in the project root and run `npm run build`.
2. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `.output/chrome-mv3` folder.

</details>

### 2. Connect Your Calendar
1. Click the **CalOnz** icon in your browser toolbar and open **Settings** (gear icon).
2. Under **Connected Calendar Accounts**, click **Connect** next to **Google Calendar** and/or **Microsoft Outlook** and complete sign-in.
3. *(Optional)* Choose a specific **Target Calendar** from your grouped **My Calendars** and **Other Calendars** lists (defaults to *Primary Calendar*; read-only calendars are clearly marked), set a **Default Event Reminder**, or enable **Show work before submission** if you prefer reviewing details before saving.
4. No calendar account connected? You can still use CalOnz's **1-click `.ics` download** on any detected event form.

### 3. Sign Up & Sync Automatically
1. Open any workshop, hackathon, club recruitment, or seminar form on **Google Forms** or **Microsoft Forms**—a subtle **Active** status pill appears in the upper-right corner (with a **Preview Parsed Details** option).
2. Fill out the form and click **Submit** as usual.
3. On the confirmation screen, CalOnz automatically adds the event to your calendar and displays a compact toast showing the parsed title, event category badge, and schedule:
   - Click **`Undo`** to immediately delete the event from your calendar if anything looks off.
   - Click **`View / Edit`** to tweak the title, time, location, or target calendar—or click **`Download .ics`** to save a calendar file locally.
   - Open the **CalOnz Popup** anytime to view your last 5 synced events with direct **`Open in Calendar ↗`** links.
