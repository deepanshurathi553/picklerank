# PickleRank 🏓

Leaderboard and stats tracker for your friends' pickleball group. ELO ratings, match history, team chemistry analysis, and more — all updated in real-time via Supabase.

## Features

- **ELO Rankings** — skill-based rating system that adjusts after every match
- **Match Logging** — record 2v2 games with scores
- **Team Chemistry** — see which partner combos have the best win rates
- **Match History** — browse all past games
- **Player Spotlight** — hot streaks, best win rates, most active players
- **Real-time** — updates live across all connected browsers via Supabase Realtime

## Setup

```bash
npm install
npm run dev
```

The app runs at `http://localhost:5173`.

## Environment

Create a `.env` file with your Supabase credentials:

```
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

## Supabase Schema

You need two tables in your Supabase project:

### `players`

| Column       | Type    | Default |
|-------------|---------|---------|
| id          | int8    | auto    |
| name        | text    |         |
| av          | text    |         |
| elo         | int4    | 1200    |
| wins        | int4    | 0       |
| losses      | int4    | 0       |
| streak      | int4    | 0       |
| pt_for      | int4    | 0       |
| pt_against  | int4    | 0       |

### `matches`

| Column    | Type        | Default       |
|-----------|-------------|---------------|
| id        | int8        | auto          |
| t1p1      | int8        | (FK→players)  |
| t1p2      | int8        | (FK→players)  |
| t2p1      | int8        | (FK→players)  |
| t2p2      | int8        | (FK→players)  |
| score1    | int4        |               |
| score2    | int4        |               |
| winner    | int4        |               |
| played_at | timestamptz | now()         |

Enable **Realtime** on both tables for live updates.

## Tech

- React + Vite
- Supabase (Postgres + Realtime)
- Inline styles with Barlow / Barlow Condensed fonts
