import { createClient } from "@supabase/supabase-js";
import { config } from "dotenv";
config();

const db = createClient(
  process.env.VITE_SUPABASE_URL,
  process.env.VITE_SUPABASE_ANON_KEY,
);
const K = 32;
const MATCH_COUNT = 40;

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randomScore() {
  const winScore = [11, 11, 11, 11, 11, 11, 11][Math.floor(Math.random() * 7)];
  const loseScore = Math.floor(Math.random() * (winScore - 1));
  return Math.random() < 0.5 ? [winScore, loseScore] : [loseScore, winScore];
}

async function main() {
  const { data: players, error } = await db.from("players").select("*");
  if (error) {
    console.error("Failed to fetch players:", error.message);
    process.exit(1);
  }
  if (players.length < 4) {
    console.error(`Need at least 4 players, found ${players.length}`);
    process.exit(1);
  }

  console.log(
    `Found ${players.length} players: ${players.map((p) => p.name).join(", ")}`,
  );
  console.log(`Logging ${MATCH_COUNT} random matches...\n`);

  const elo = Object.fromEntries(players.map((p) => [p.id, p.elo]));
  const stats = Object.fromEntries(
    players.map((p) => [
      p.id,
      {
        wins: p.wins,
        losses: p.losses,
        streak: p.streak ?? 0,
        pt_for: p.pt_for ?? 0,
        pt_against: p.pt_against ?? 0,
      },
    ]),
  );

  for (let i = 0; i < MATCH_COUNT; i++) {
    const picked = shuffle([...players]).slice(0, 4);
    const [p1, p2, p3, p4] = picked;
    const [score1, score2] = randomScore();
    const winner = score1 > score2 ? 1 : 2;

    const avgA = (elo[p1.id] + elo[p2.id]) / 2;
    const avgB = (elo[p3.id] + elo[p4.id]) / 2;
    const expA = 1 / (1 + Math.pow(10, (avgB - avgA) / 400));
    const deltaA = Math.round(K * ((winner === 1 ? 1 : 0) - expA));
    const deltaB = Math.round(K * ((winner === 2 ? 1 : 0) - (1 - expA)));

    const { error: matchErr } = await db.from("matches").insert({
      t1p1: p1.id,
      t1p2: p2.id,
      t2p1: p3.id,
      t2p2: p4.id,
      score1,
      score2,
      winner,
    });
    if (matchErr) {
      console.error(`  Match ${i + 1} insert failed:`, matchErr.message);
      continue;
    }

    for (const id of [p1.id, p2.id]) {
      const isTeamA = true;
      const won = winner === 1;
      elo[id] = Math.max(100, elo[id] + deltaA);
      stats[id].wins += won ? 1 : 0;
      stats[id].losses += won ? 0 : 1;
      stats[id].streak = won ? stats[id].streak + 1 : 0;
      stats[id].pt_for += score1;
      stats[id].pt_against += score2;
    }
    for (const id of [p3.id, p4.id]) {
      const won = winner === 2;
      elo[id] = Math.max(100, elo[id] + deltaB);
      stats[id].wins += won ? 1 : 0;
      stats[id].losses += won ? 0 : 1;
      stats[id].streak = won ? stats[id].streak + 1 : 0;
      stats[id].pt_for += score2;
      stats[id].pt_against += score1;
    }

    const wTeam =
      winner === 1 ? `${p1.name} & ${p2.name}` : `${p3.name} & ${p4.name}`;
    console.log(
      `  #${String(i + 1).padStart(2)} ${p1.name} & ${p2.name} vs ${p3.name} & ${p4.name}  ${score1}-${score2}  → ${wTeam} win`,
    );
  }

  console.log("\nUpdating player stats...");
  for (const p of players) {
    const { error: upErr } = await db
      .from("players")
      .update({
        elo: elo[p.id],
        wins: stats[p.id].wins,
        losses: stats[p.id].losses,
        streak: stats[p.id].streak,
        pt_for: stats[p.id].pt_for,
        pt_against: stats[p.id].pt_against,
      })
      .eq("id", p.id);
    if (upErr) console.error(`  Failed to update ${p.name}:`, upErr.message);
    else
      console.log(
        `  ✓ ${p.name}: ${elo[p.id]} ELO, ${stats[p.id].wins}W-${stats[p.id].losses}L`,
      );
  }

  console.log("\nDone! Refresh your app to see the data.");
}

main();
