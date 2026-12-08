# Form2Cal — Workspace Rules

Form2Cal is a lightweight Chromium Manifest V3 browser extension (Chrome & Edge) built with **WXT**, **TypeScript**, **React 19**, and **Vite** that intercepts event-registration form submissions and syncs them to Google Calendar or Microsoft Outlook.

## Hard Constraints

- **Strict Manifest V3**: Never use MV2 APIs or background pages. All background logic lives in the MV3 service worker (`entrypoints/background.ts`, or `src/entrypoints/background.ts` if `srcDir: 'src'` is enabled in `wxt.config.ts`). Do not rely on in-memory globals surviving service worker sleep; persist state in storage.
- **Target Hosts Only**: Content scripts must strictly match:
  - `https://docs.google.com/forms/*`
  - `https://forms.office.com/*`
  - `https://forms.cloud.microsoft/*`
  Non-event surveys/quizzes must be ignored silently (zero-intrusion UX).
- **Minimal Dependencies**: Use `chrono-node` for local NLP date/time parsing. Do **not** add heavy UI component frameworks (e.g., MUI, Ant Design, Chakra UI, Mantine). Keep the bundle lean.
- **Secrets & Auth Hygiene**: Never hardcode API keys or OAuth client secrets in extension source bundles. Use `chrome.identity.launchWebAuthFlow` with OAuth 2.0 PKCE (or an external proxy/user-supplied key for LLM fallback).

## Architecture & Conventions

- **Extraction Pipeline**:
  1. **Heuristic Gatekeeper**: Inspect form DOM on load / `MutationObserver` and compute an `event_confidence_score` before activating hooks.
  2. **Submit Interception**: Capture rendered header/question text and user-entered values before redirect.
  3. **Normalization**: Parse structured event fields (`title`, `start_datetime`, `end_datetime`, `location`, `organizer_contact`, `description`) with deterministic DOM/regex rules + `chrono-node` first; fall back to structured JSON LLM extraction only when needed.
- **Storage**:
  - `chrome.storage.sync` — user preferences, routing rules (e.g., MS Forms → Outlook, Google Forms → Google Calendar), auto-add ("Zero-Click Mode") toggle.
  - `chrome.storage.local` — cached OAuth tokens and recent extraction logs (last 5 events).
- **Calendar APIs**:
  - Google Calendar API v3 (`https://www.googleapis.com/auth/calendar.events`): `POST /calendar/v3/calendars/primary/events`
  - Microsoft Graph API v1.0 (`Calendars.ReadWrite`): `POST /me/events`

## UI & Design System

Keep UI strictly scoped to 3 views:
1. **In-Page Toast Overlay**: Shadow-DOM-isolated floating card (top-right) post-submission with Event Title, Date/Time pill, Location, and `[Add to Calendar]` / `[Edit]`.
2. **Extension Popup (`360×480px`)**: Active toggle, last 5 captured events with "Open in Calendar" links, and manual "Scan Current Tab" trigger.
3. **Options Page**: Google & Microsoft OAuth connection cards, default calendar / routing rules, and confirm-vs-auto-add toggle.

**Tokens**: Neutral slate canvas (`#F8FAFC` light / `#0F172A` dark), primary indigo (`#4F46E5`), Google Blue (`#2563EB`), Outlook Cyan (`#0284C7`), crisp `1px` borders, `Inter` UI font + `JetBrains Mono` for timestamps.

## Verification

- Type-check: `npm run compile`
- Build extension: `npm run build`
