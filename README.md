# Lumi

A personal assistant that runs on your own computer: tasks, notes, calendar, files, chat, documents, assistants and workflows.
Your data stays in one folder on your disk. Only the text an AI request needs goes to the Deloitte AI gateway (`aicp.us.deloitte.com`), which passes it to Claude, and only when you use an AI part.

## Start

You need [Python 3.11+](https://www.python.org/downloads/), [Node.js 22.18+](https://nodejs.org) and a current browser.

```
python start.py --seed
```

`--seed` adds demo data to an empty Lumi; leave it out to start empty. The first start installs everything and builds the app. It
needs the internet and can take ten minutes or more. Later starts take seconds.

1. Open the address it prints, normally <http://127.0.0.1:8000>.
2. Open the new file `.env` in this folder. Copy the value of `LUMI_TOKEN` into the Connect screen.
3. For the AI parts, add your generated gateway key as `AICP_API_KEY` in the same file and start again.
   Without a key everything else works, and Lumi says which parts need it.
4. In **Settings**, set your name, time zone and monthly budget.

Stop Lumi with Ctrl C. Other options: `--port 8010`, `--data-dir D:/LumiData`, `--restore export.zip` (into an empty data folder).

## First steps

| I want to…                         | Where                                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| go anywhere, find anything         | <kbd>Ctrl</kbd> <kbd>K</kbd>; press <kbd>?</kbd> for all shortcuts                             |
| ask for something                  | **Chat**, or **Ask box** when you do not know which assistant should help                      |
| ask my own documents               | **Documents**: add a folder, then ask. Every answer shows its sources                          |
| let Lumi do a routine by itself    | **Workflows**: build it, press Simulate (changes nothing), then switch it on                   |
| see what Lumi did, and undo it     | **Audit**, and the history of a workflow                                                       |
| try things safely                  | Switch on **dry run** (Ctrl K, "dry run"): Lumi then only says what it would do                |
| take my data out, or erase it      | **Privacy**                                                                                    |

Before it deletes, sends or overwrites something, Lumi asks. No answer counts as no. **Rules** decide what needs a question.

## What will next quarter cost?

Open **Usage & cost → Report & forecast**.

- **Forecast month end** shows the middle and a range. 8 of 10 likely outcomes lie inside the range; 2 of 10 do not.
- **Next quarter** gives the same for three months, with the days and the cost per day it is based on.
- **What if my budget were…** says how likely a budget is to hold. You can save it from there.

The forecast repeats your last full days (at most 28, weekdays and weekends apart once there are 14). It knows nothing about new
workflows, holidays or price changes, and it stays silent until it has five full days. Demo data gives a demo forecast.
Prices are in `backend/lumi/ai/models.py`; compare them with [Anthropic's prices](https://claude.com/pricing) now and then.

## When something is wrong

| What you see                       | What to do                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| "Token rejected"                   | Copy `LUMI_TOKEN` from `.env` again. Restart Lumi if you changed it                            |
| "Not reachable"                    | Lumi is not running. Start it; the page reconnects by itself                                   |
| The port is in use                 | `python start.py --port 8010`, and open that address                                           |
| "LLM key missing"                  | Fill in `AICP_API_KEY` in `.env` and start again                                          |
| Search in documents finds only exact words | The search model (about 90 MB) could not be downloaded from Hugging Face. Go online and restart |
| Lost or broken data                | Daily copies of the last 7 days are in `data/backups`. Stop Lumi, move `lumi.db`, `lumi.db-wal` and `lumi.db-shm` out of `data`, and copy one there as `lumi.db` |

## Privacy and safety

- Lumi listens on `127.0.0.1` only. The app loads nothing from the internet: no fonts, scripts or tracking.
- `.env` is the only env file, and git ignores it. The browser keeps the token for the session only (`sessionStorage`), never in the
  address or in logs. A page of another origin cannot read it, and closing the tab removes it.
- Email addresses, phone and card numbers, and the names you list in **Privacy** are replaced before text goes to the model.
- Crash reports are off. When you switch them on, they are saved as files in `data/crash-reports`. Lumi never sends them.
- The guard around plug-ins stops mistakes, not an expert attacker. Only add plug-ins you trust.
- The default model, Claude Opus 5.6, needs an Anthropic account with 30-day data retention. With zero retention, choose
  Claude Opus 5.5 in **Models**.

## For developers

```
backend/    Python: FastAPI, SQLite, LangChain, LangGraph, sentence-transformers
  lumi/features/   one file per area; each brings its own routes and tables
  lumi/ai/         the only place that talks to a model
  lumi/flows/      runs with steps, and the workflow engine
frontend/   TypeScript: React, Redux Toolkit, RTK Query, SCSS; own components and own SVG charts
  src/api/         the only place that talks to the backend
  src/features/    one folder per area
examples/   a sample plug-in and a sample tool server
```

Run `python start.py` once first. No test needs a key or the internet.

| In folder   | Command                                                  | What it does                                                     |
| ----------- | -------------------------------------------------------- | ---------------------------------------------------------------- |
| `backend/`  | `.venv/Scripts/python -m pytest` (`.venv/bin/python` on macOS and Linux) | backend tests                                    |
| `frontend/` | `npm test`                                               | screen tests                                                     |
| `frontend/` | `npm run e2e`                                            | main flows, and accessibility of every screen in three themes. Needs Google Chrome |
| `frontend/` | `npm run lint`                                           | code rules                                                       |
| `frontend/` | `npm run dev`                                            | the app with live reload on port 5173                            |

### Budgets

| What                                      | Limit   | Measured (Windows 11, December 2026)                   |
| ----------------------------------------- | ------- | ------------------------------------------------------ |
| Scripts for the first screen, compressed  | 350 KB  | 182 KB. The build fails above 230 KB                   |
| Largest paint                             | 2.5 s   | 1.3 to 1.7 s with a 4× slowed processor                |
| Layout shift                              | 0.1     | 0.001 or less                                          |
| Lighthouse, Connect screen, desktop       | 85 / 95 / 95 | Performance 98, accessibility 100, best practices 96 |
| Problems found by axe, 30 screens, 3 themes | none serious | none                                            |
| Last page of 10,000 audit lines or runs   | 200 ms  | checked by a backend test                              |

Measure again: `node --experimental-strip-types scripts/speed.ts 127.0.0.1:8000 <token>` in `frontend/`.

### Decisions where the brief left room

- **Times** are stored in UTC. Events keep their own time zone, so a meeting at 9:00 stays at 9:00 when clocks change.
- **Searching by meaning** runs on your computer with sentence-transformers, because Anthropic has no embedding model.
- **Forecast**: a double bootstrap with 2,000 rounds over full days. It shows a 10 to 90 % range instead of one exact number.
- **Quality scores**: a model marks answers in dry run. A difference between two prompts counts as real only when the 95 % interval of
  the paired differences leaves out zero. Otherwise Lumi says it may be noise.
- **An unsaved workflow** stays in the browser session, so a reload loses nothing, but another tab does not see it.
- **One person per Lumi.** Editing in two tabs is handled: the second save shows both versions and lets you choose.
