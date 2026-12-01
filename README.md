# The Gauntlet

Pitch your startup idea to five skeptical buyers who look for every reason to say no.

[**Live App — gauntlet.berkaysahin.net**](https://gauntlet.berkaysahin.net) • [**Write-up — berkaysahin.net**](https://berkaysahin.net/blog/the-gauntlet-startup-fikrini-5-acimasiz-aliciya-test-et) • [**Issues & Persona Ideas**](https://github.com/berkaysahin-dev/shark-tank-gauntlet/issues)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fberkaysahin-dev%2Fshark-tank-gauntlet)
[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-black.svg)](https://nextjs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-black.svg)](https://www.typescriptlang.org/)

![The Gauntlet](.github/assets/preview-home.png)

---

## Why I built this

Most startup feedback from friends—and from standard AI chats—is polite and useless. Real B2B buyers don't care about your roadmap; they care about whether an intern can do it in Excel, whether your cloud setup leaks data, and how many extra browser tabs they have to open.

The Gauntlet puts your pitch in front of five distinct buyer personas that try to poke holes in your pricing, security, onboarding, switching cost, and retention.

---

## The 5 Buyers

| Buyer (EN / TR) | Role | Instant Dealbreaker | What Convinces Them |
| :--- | :--- | :--- | :--- |
| **Arthur Vance / Halis Bey** | SMB Owner | Buzzwords (*"future of AI"*, *"cost of a coffee"*) | Hours saved vs. hourly payroll, 30-day payback |
| **Marcus Vance / Bülent Demir** | CISO | *"Don't worry, we host on AWS"* | Zero data retention, client-side encryption, VPC |
| **Sarah Jenkins / Aslı Karaca** | Operations Lead | *"Watch our 20-minute onboarding video"* | Runs inside Slack/email with zero new tabs |
| **David Sterling / Mert Vural** | Senior Architect | *"We're cheaper and have more features"* | 10x speed on one bottleneck + 1-click import |
| **Elena Gomez / Ece Tezel** | Agency Founder | *"Daily push notifications and emails"* | Passive value (morning digest without logging in) |

---

## How AI & Privacy Work

Founders shouldn't have to trust a random backend with unreleased startup ideas or personal API keys, so there is no database or logging anywhere in the app:

| Mode | Key Storage | Goes Through Server? | Notes |
| :--- | :--- | :--- | :--- |
| **Browser BYOK** | `sessionStorage` (cleared on tab close) | **No** | Calls Gemini or OpenAI directly from your browser |
| **Server Free AI** | Optional `GEMINI_API_KEY` env var | Yes | Protected by per-IP and daily global caps |
| **Offline Mode** | None | No | Built-in bilingual heuristic engine (works with zero setup) |

- **Downloadable PNG Scorecard:** Export a `1200x630` verdict card at the end of any pitch to share on X or LinkedIn.
- **Bilingual UI:** Switch between English and Turkish anytime.

---

## Run Locally

```bash
git clone https://github.com/berkaysahin-dev/shark-tank-gauntlet.git
cd shark-tank-gauntlet
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Copy `.env.example` to `.env.local` if you want to enable optional server-side Gemini calls and Upstash Redis rate limiting.

---

## Adding a New Buyer Persona

1. Add a `JurorConfig` entry in `src/config/personas.ts`.
2. Add matching offline rules in `src/lib/simulation.ts` and quick replies in `src/components/BoardroomArena.tsx`.
3. Run `npm run build` and open a PR (or grab one of the open `good first issue` threads).

---

## License & Disclaimer

MIT License — see [LICENSE](LICENSE).

This is an independent open-source project by [Berkay Şahin](https://berkaysahin.net) and is not affiliated with *Shark Tank*, *Dragons' Den*, or Sony Pictures Television.
