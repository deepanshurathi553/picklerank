import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { createClient } from "@supabase/supabase-js";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
} from "recharts";

/* ╔══════════════════════════════════════════════╗
   ║  PICKLERANK  —  Supabase-connected           ║
   ╚══════════════════════════════════════════════╝ */

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const db = createClient(SUPABASE_URL, SUPABASE_KEY);
const ADMIN_PASSWORD = import.meta.env.VITE_ADMIN_PASSWORD || "pickle@123";

const FONTS = `@import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700;800;900&family=Barlow:wght@400;500;600&display=swap');`;

/* ── Palette ── */
const C = {
  bg: "#F1F5F9",
  surface: "#E2E8F0",
  card: "#FFFFFF",
  cardBorder: "#CBD5E1",
  divider: "#E2E8F0",
  primary: "#2563EB",
  primaryLight: "#EFF6FF",
  primaryMid: "#93C5FD",
  secondary: "#7C3AED",
  secondaryLight: "#EDE9FE",
  green: "#16A34A",
  greenLight: "#DCFCE7",
  red: "#DC2626",
  redLight: "#FEE2E2",
  yellow: "#D97706",
  yellowLight: "#FEF3C7",
  gold: "#B8860B",
  goldLight: "#FFF8DC",
  silver: "#6B7280",
  silverLight: "#F3F4F6",
  bronze: "#8B4513",
  bronzeLight: "#FDF0E8",
  text: "#0F172A",
  textSub: "#475569",
  textMuted: "#94A3B8",
  white: "#FFFFFF",
};

/* ── Rating helpers ── */
const MIN_RANKED_MATCHES = 10;

const getK = (matchCount) => {
  if (matchCount < 10) return 64;
  if (matchCount >= 30) return 24;
  return Math.round(64 - ((matchCount - 10) / 20) * 40);
};

const favoredSuppression = (gap, margin) => {
  if (gap <= 200) return 1;
  const gapPenalty = Math.min(1, (gap - 200) / 200);
  const marginRelief = Math.max(0, margin - 0.5) * 2;
  return Math.max(0, 1 - gapPenalty * (1 - marginRelief));
};

const makeInitials = (name) =>
  name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase()
    .padEnd(2, name[1]?.toUpperCase() ?? "X");

/**
 * Replay all matches chronologically — matches table is the source of truth.
 *
 * Fixes over plain Elo:
 *  1. Dynamic K-factor: 64 for first 10 games, ramps to 24 by 30 games.
 *  2. Point-differential scaling: 11-10 win counts far less than 11-2.
 *  3. Partner adjustment: weaker partner gains more, stronger gains less.
 *  4. Gap suppression: favored team (>200 gap) gains ~0 unless blowout margin.
 *  5. Confidence ranking: Elo − 2·(σ/√n) so veterans outrank untested players.
 */
const derivePlayerStats = (rawPlayers, matches) => {
  const stats = {};
  rawPlayers.forEach((p) => {
    stats[p.id] = {
      elo: 1200,
      wins: 0,
      losses: 0,
      streak: 0,
      pt_for: 0,
      pt_against: 0,
      deltas: [],
    };
  });

  const nameById = {};
  rawPlayers.forEach((p) => { nameById[p.id] = p.name; });

  const sorted = [...matches].sort(
    (a, b) => new Date(a.played_at) - new Date(b.played_at) || a.id - b.id,
  );

  const snapshot = () => {
    const pt = {};
    rawPlayers.forEach((p) => { pt[p.name] = stats[p.id].elo; });
    return pt;
  };

  const timeline = [{ date: sorted[0]?.played_at ?? new Date().toISOString(), ...snapshot() }];

  sorted.forEach((m) => {
    const sa = [stats[m.t1p1], stats[m.t1p2]];
    const sb = [stats[m.t2p1], stats[m.t2p2]];
    if (sa.some((s) => !s) || sb.some((s) => !s)) return;

    const avgA = (sa[0].elo + sa[1].elo) / 2;
    const avgB = (sb[0].elo + sb[1].elo) / 2;
    const expA = 1 / (1 + Math.pow(10, (avgB - avgA) / 400));

    const winScore = Math.max(m.score1, m.score2);
    const loseScore = Math.min(m.score1, m.score2);
    const margin = (winScore - loseScore) / winScore;
    const marginScale = Math.pow(margin, 0.6);

    const gap = Math.abs(avgA - avgB);
    const aFavored = avgA > avgB;

    const updateTeam = (team, teamAvg, won, score, oppScore, rawExp) => {
      const rawDelta = (won ? 1 : 0) - rawExp;
      const isFavored = (team === sa) ? aFavored : !aFavored;
      const suppress = isFavored && won ? favoredSuppression(gap, margin) : 1;

      team.forEach((s) => {
        const k = getK(s.wins + s.losses);
        const partnerAdj = Math.max(
          0.5,
          Math.min(1.5, 1 + (teamAvg - s.elo) / 400),
        );
        const delta = Math.round(
          k * rawDelta * marginScale * suppress * partnerAdj,
        );
        s.elo = Math.max(100, s.elo + delta);
        s.deltas.push(delta);
        if (won) { s.wins++; s.streak++; }
        else { s.losses++; s.streak = 0; }
        s.pt_for += score;
        s.pt_against += oppScore;
      });
    };

    updateTeam(sa, avgA, m.winner === 1, m.score1, m.score2, expA);
    updateTeam(sb, avgB, m.winner === 2, m.score2, m.score1, 1 - expA);

    timeline.push({ date: m.played_at, ...snapshot() });
  });

  const players = rawPlayers.map((p) => {
    const s = stats[p.id];
    const n = s.wins + s.losses;
    let sigma = 100;
    if (n >= 3) {
      const mean = s.deltas.reduce((a, b) => a + b, 0) / n;
      sigma = Math.sqrt(
        s.deltas.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1),
      );
      sigma = Math.max(sigma, 30);
    }
    const confidence =
      n > 0 ? Math.round(s.elo - 2 * (sigma / Math.sqrt(n))) : 0;
    return {
      ...p,
      elo: s.elo,
      wins: s.wins,
      losses: s.losses,
      streak: s.streak,
      pt_for: s.pt_for,
      pt_against: s.pt_against,
      confidence,
      provisional: n < MIN_RANKED_MATCHES,
    };
  });

  return { players, timeline };
};

/* ── Avatar ── */
function Avatar({ av = "??", size = 40, ring = false }) {
  const hues = [14, 200, 145, 280, 35, 170, 320, 60];
  const h = hues[(av.charCodeAt(0) + av.charCodeAt(1)) % hues.length];
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        flexShrink: 0,
        background: `hsl(${h},55%,88%)`,
        border: ring
          ? `2.5px solid ${C.primary}`
          : `2px solid hsl(${h},38%,76%)`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "'Barlow Condensed', sans-serif",
        fontWeight: 800,
        fontSize: size * 0.36,
        color: `hsl(${h},50%,28%)`,
        boxShadow: ring ? `0 0 0 3px ${C.primaryLight}` : "none",
      }}
    >
      {av.slice(0, 2)}
    </div>
  );
}

/* ── Pill ── */
const Pill = ({ children, color = C.primary, bg = C.primaryLight }) => (
  <span
    style={{
      background: bg,
      color,
      border: `1px solid ${color}33`,
      borderRadius: 99,
      fontSize: 10,
      fontWeight: 700,
      padding: "2px 8px",
      letterSpacing: "0.05em",
      textTransform: "uppercase",
      whiteSpace: "nowrap",
      fontFamily: "'Barlow Condensed', sans-serif",
    }}
  >
    {children}
  </span>
);

/* ── Card ── */
const Card = ({ children, style = {}, className = "" }) => (
  <div
    className={className}
    style={{
      background: C.card,
      border: `1px solid ${C.cardBorder}`,
      borderRadius: 16,
      boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
      ...style,
    }}
  >
    {children}
  </div>
);

/* ── SectionTitle ── */
const SectionTitle = ({ children, style = {} }) => (
  <div
    style={{
      fontFamily: "'Barlow Condensed', sans-serif",
      fontWeight: 800,
      fontSize: 12,
      letterSpacing: "0.14em",
      color: C.textMuted,
      textTransform: "uppercase",
      marginBottom: 10,
      ...style,
    }}
  >
    {children}
  </div>
);

/* ── EmptyState ── */
const EmptyState = ({ icon, text }) => (
  <Card style={{ padding: "44px 24px", textAlign: "center" }}>
    <div style={{ fontSize: 36, marginBottom: 10 }}>{icon}</div>
    <div style={{ fontSize: 14, color: C.textSub }}>{text}</div>
  </Card>
);

/* ── Spinner ── */
const Spinner = ({ size = 28 }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: "50%",
      border: `3px solid ${C.surface}`,
      borderTopColor: C.primary,
      animation: "spin .7s linear infinite",
      flexShrink: 0,
    }}
  />
);

/* ── Toast ── */
function Toast({ message, type = "success" }) {
  if (!message) return null;
  const bg = type === "error" ? C.redLight : C.greenLight;
  const color = type === "error" ? C.red : C.green;
  const bdr = type === "error" ? `${C.red}55` : `${C.green}55`;
  return (
    <div
      style={{
        position: "fixed",
        top: 70,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 999,
        background: bg,
        color,
        border: `1.5px solid ${bdr}`,
        borderRadius: 12,
        padding: "10px 18px",
        fontSize: 13,
        fontWeight: 600,
        boxShadow: "0 4px 20px rgba(0,0,0,0.1)",
        animation: "fadeUp .2s ease",
        whiteSpace: "nowrap",
        maxWidth: "90vw",
      }}
    >
      {type === "error" ? "⚠ " : "✓ "}
      {message}
    </div>
  );
}

/* ── GlobalCSS ── */
function GlobalCSS() {
  return (
    <style>{`
      ${FONTS}
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      html, body, #root { height: 100%; background: ${C.bg}; }
      body { font-family: 'Barlow', sans-serif; color: ${C.text};
             -webkit-font-smoothing: antialiased; overscroll-behavior: none; }
      ::-webkit-scrollbar { width: 0; height: 0; }
      input, select {
        background: ${C.bg}; border: 1.5px solid ${C.cardBorder};
        color: ${C.text}; font-family: 'Barlow', sans-serif;
        font-size: 15px; border-radius: 10px; padding: 11px 14px;
        outline: none; width: 100%;
        transition: border-color .18s, box-shadow .18s;
        -webkit-appearance: none; appearance: none;
      }
      input:focus, select:focus {
        border-color: ${C.primary}; box-shadow: 0 0 0 3px ${C.primaryLight};
      }
      input::placeholder { color: ${C.textMuted}; }
      select {
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%239C9890' stroke-width='1.8' stroke-linecap='round'/%3E%3C/svg%3E");
        background-repeat: no-repeat; background-position: right 12px center;
        background-color: ${C.bg}; padding-right: 34px;
      }
      button { cursor: pointer; font-family: 'Barlow', sans-serif; border: none; outline: none; }
      @keyframes fadeUp { from { opacity:0; transform:translateY(10px) } to { opacity:1; transform:translateY(0) } }
      @keyframes spin   { to { transform: rotate(360deg) } }
      .fu { animation: fadeUp .25s ease both; }
      .s1{animation-delay:.03s} .s2{animation-delay:.07s}
      .s3{animation-delay:.11s} .s4{animation-delay:.15s}
      .s5{animation-delay:.19s} .s6{animation-delay:.23s}
      .press { transition: transform .1s; }
      .press:active { transform: scale(.96); }
      .tab-btn:active { transform: scale(.91); }
      @keyframes shake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-8px); }
        40% { transform: translateX(8px); }
        60% { transform: translateX(-6px); }
        80% { transform: translateX(6px); }
      }
    `}</style>
  );
}

/* ══════════════════════════════════════════════
   LEADERBOARD
══════════════════════════════════════════════ */
function TabLeaderboard({ players }) {
  const sorted = [...players].sort((a, b) => {
    if (a.provisional !== b.provisional) return a.provisional ? 1 : -1;
    return b.confidence - a.confidence;
  });
  const firstProvisionalIndex = sorted.findIndex((p) => p.provisional);
  const qualified = sorted.filter((p) => !p.provisional);
  const maxElo = sorted[0]?.elo ?? 1200;
  const minElo = sorted[sorted.length - 1]?.elo ?? 1200;
  const span = Math.max(maxElo - minElo, 1);
  const medals = [
    { color: C.gold, light: C.goldLight, label: "1ST" },
    { color: C.silver, light: C.silverLight, label: "2ND" },
    { color: C.bronze, light: C.bronzeLight, label: "3RD" },
  ];

  return (
    <div style={{ padding: "0 0 28px" }}>
      {qualified.length >= 3 && (
        <div style={{ padding: "20px 16px 8px" }}>
          <Card
            style={{
              padding: "20px 12px 0",
              overflow: "hidden",
              background: `linear-gradient(160deg, ${C.goldLight} 0%, ${C.card} 55%)`,
            }}
          >
            <SectionTitle style={{ textAlign: "center", marginBottom: 18 }}>
              🏆 Top Players
            </SectionTitle>
            <div
              style={{
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "center",
                gap: 6,
              }}
            >
              <PodiumCard p={qualified[1]} m={medals[1]} height={100} />
              <PodiumCard p={qualified[0]} m={medals[0]} height={130} />
              <PodiumCard p={qualified[2]} m={medals[2]} height={80} />
            </div>
          </Card>
        </div>
      )}
      <div style={{ padding: "8px 16px 0" }}>
        <SectionTitle>All Rankings</SectionTitle>
        {sorted.length === 0 && (
          <EmptyState
            icon="🏆"
            text="No players yet — add some in the Players tab!"
          />
        )}
        {sorted.map((p, i) => {
          const total = p.wins + p.losses;
          const wr = total ? Math.round((p.wins / total) * 100) : 0;
          const barW = 12 + ((p.elo - minElo) / span) * 72;
          const m = p.provisional ? null : medals[qualified.indexOf(p)];
          const diff = (p.pt_for ?? 0) - (p.pt_against ?? 0);
          return (
            <div key={p.id}>
              {firstProvisionalIndex === i && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    margin: "14px 2px 10px",
                  }}
                >
                  <div style={{ flex: 1, height: 1, background: C.divider }} />
                  <div
                    style={{
                      fontFamily: "'Barlow Condensed'",
                      fontWeight: 700,
                      fontSize: 11,
                      letterSpacing: "0.08em",
                      textTransform: "uppercase",
                      color: C.textMuted,
                      whiteSpace: "nowrap",
                    }}
                  >
                    Unlock ranking by playing more than 10 matches
                  </div>
                  <div style={{ flex: 1, height: 1, background: C.divider }} />
                </div>
              )}
              <Card
                className={`fu s${Math.min(i + 1, 6)}`}
                style={{
                  marginBottom: 8,
                  padding: "12px 14px",
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  opacity: p.provisional ? 0.7 : 1,
                  border: m
                    ? `1.5px solid ${m.color}55`
                    : `1px solid ${C.cardBorder}`,
                  background: m
                    ? `linear-gradient(90deg, ${m.light}70, ${C.card})`
                    : C.card,
                }}
              >
                <div
                  style={{
                    width: 28,
                    flexShrink: 0,
                    textAlign: "center",
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 900,
                    fontSize: m ? 22 : 17,
                    color: m ? m.color : C.textMuted,
                  }}
                >
                  {i + 1}
                </div>
                <Avatar av={p.av} size={44} ring={!!m && qualified.indexOf(p) === 0} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      marginBottom: 4,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "'Barlow Condensed'",
                        fontWeight: 800,
                        fontSize: 17,
                        color: C.text,
                      }}
                    >
                      {p.name}
                    </span>
                    {p.provisional && (
                      <Pill color={C.textMuted} bg={C.surface}>
                        NEW
                      </Pill>
                    )}
                    {p.streak >= 3 && (
                      <Pill color={C.yellow} bg={C.yellowLight}>
                        🔥 {p.streak}
                      </Pill>
                    )}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      gap: 10,
                      fontSize: 12,
                      marginBottom: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <span style={{ color: C.green, fontWeight: 600 }}>
                      {p.wins}W
                    </span>
                    <span style={{ color: C.red, fontWeight: 600 }}>
                      {p.losses}L
                    </span>
                    {total > 0 && <span style={{ color: C.textSub }}>{wr}%</span>}
                    {total > 0 && (
                      <span style={{ color: C.textSub }}>
                        {p.pt_for ?? 0}f / {p.pt_against ?? 0}a
                      </span>
                    )}
                    {total > 0 && (
                      <span
                        style={{
                          color: diff >= 0 ? C.green : C.red,
                          fontWeight: 600,
                        }}
                      >
                        {diff >= 0 ? "+" : ""}
                        {diff}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      height: 4,
                      background: C.surface,
                      borderRadius: 2,
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${barW}%`,
                        height: "100%",
                        borderRadius: 2,
                        transition: "width .6s ease",
                        background: m
                          ? `linear-gradient(90deg, ${m.color}, ${m.color}88)`
                          : `linear-gradient(90deg, ${C.primary}, ${C.primaryMid})`,
                      }}
                    />
                  </div>
                </div>
                <div style={{ flexShrink: 0, textAlign: "right" }}>
                  <div
                    style={{
                      fontFamily: "'Barlow Condensed'",
                      fontWeight: 900,
                      fontSize: 28,
                      lineHeight: 1,
                      color: m ? m.color : C.primary,
                    }}
                  >
                    {p.elo}
                  </div>
                  <div
                    style={{
                      fontSize: 9,
                      color: C.textMuted,
                      letterSpacing: "0.1em",
                      textTransform: "uppercase",
                      marginTop: 2,
                    }}
                  >
                    ELO
                  </div>
                </div>
              </Card>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PodiumCard({ p, m, height }) {
  const total = p.wins + p.losses;
  const big = height > 100;
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 5,
      }}
    >
      <Avatar av={p.av} size={big ? 52 : 42} ring={big} />
      <div
        style={{
          fontFamily: "'Barlow Condensed'",
          fontWeight: 800,
          fontSize: big ? 15 : 13,
          textAlign: "center",
          color: C.text,
        }}
      >
        {p.name}
      </div>
      <div
        style={{
          fontFamily: "'Barlow Condensed'",
          fontWeight: 900,
          fontSize: big ? 20 : 16,
          color: m.color,
        }}
      >
        {p.elo}
      </div>
      <div
        style={{
          width: "100%",
          height,
          background: m.light,
          border: `1.5px solid ${m.color}55`,
          borderRadius: "10px 10px 0 0",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 3,
        }}
      >
        <div
          style={{
            fontFamily: "'Barlow Condensed'",
            fontWeight: 900,
            fontSize: big ? 26 : 20,
            color: m.color,
          }}
        >
          {m.label}
        </div>
        <div style={{ fontSize: 10, color: m.color, opacity: 0.7 }}>
          {total ? `${p.wins}W ${p.losses}L` : "No games"}
        </div>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   MATCH HISTORY
══════════════════════════════════════════════ */
function TabHistory({ matches, players }) {
  const getName = (id) => players.find((p) => p.id === id)?.name ?? "?";
  const getAv = (id) => players.find((p) => p.id === id)?.av ?? "??";
  const sorted = [...matches].sort((a, b) => b.id - a.id);

  return (
    <div style={{ padding: "16px 16px 28px" }}>
      <SectionTitle>
        {matches.length} Game{matches.length !== 1 ? "s" : ""} Played
      </SectionTitle>
      {sorted.length === 0 && (
        <EmptyState icon="📋" text="No matches yet. Log your first game!" />
      )}
      {sorted.map((m, i) => {
        const d = new Date(m.played_at);
        const date = d.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
        });
        const time = d.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
        });
        const aWon = m.winner === 1;
        return (
          <Card
            key={m.id}
            className={`fu s${Math.min(i + 1, 6)}`}
            style={{ marginBottom: 10, overflow: "hidden" }}
          >
            <div
              style={{
                background: C.surface,
                padding: "7px 14px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                borderBottom: `1px solid ${C.divider}`,
              }}
            >
              <span style={{ fontSize: 11, color: C.textSub, fontWeight: 500 }}>
                {date} · {time}
              </span>
              <Pill color={C.green} bg={C.greenLight}>
                {aWon ? "Team A wins" : "Team B wins"}
              </Pill>
            </div>
            <div style={{ display: "flex", alignItems: "stretch" }}>
              <div
                style={{
                  flex: 1,
                  padding: "12px 14px",
                  background: aWon ? C.greenLight : "transparent",
                }}
              >
                <div
                  style={{
                    fontSize: 9,
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 800,
                    letterSpacing: "0.1em",
                    color: aWon ? C.green : C.textMuted,
                    marginBottom: 8,
                    textTransform: "uppercase",
                  }}
                >
                  {aWon ? "✓ " : ""}Team A
                </div>
                {[m.t1p1, m.t1p2].map((id) => (
                  <div
                    key={id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      marginBottom: 5,
                    }}
                  >
                    <Avatar av={getAv(id)} size={26} />
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {getName(id)}
                    </span>
                  </div>
                ))}
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: "12px 10px",
                  minWidth: 72,
                  borderLeft: `1px solid ${C.divider}`,
                  borderRight: `1px solid ${C.divider}`,
                }}
              >
                <div
                  style={{
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 900,
                    fontSize: 36,
                    lineHeight: 1,
                    color: aWon ? C.green : C.text,
                  }}
                >
                  {m.score1}
                </div>
                <div
                  style={{ fontSize: 12, color: C.textMuted, margin: "2px 0" }}
                >
                  –
                </div>
                <div
                  style={{
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 900,
                    fontSize: 36,
                    lineHeight: 1,
                    color: !aWon ? C.green : C.text,
                  }}
                >
                  {m.score2}
                </div>
              </div>
              <div
                style={{
                  flex: 1,
                  padding: "12px 14px",
                  background: !aWon ? C.greenLight : "transparent",
                }}
              >
                <div
                  style={{
                    fontSize: 9,
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 800,
                    letterSpacing: "0.1em",
                    color: !aWon ? C.green : C.textMuted,
                    marginBottom: 8,
                    textTransform: "uppercase",
                    textAlign: "right",
                  }}
                >
                  {!aWon ? "✓ " : ""}Team B
                </div>
                {[m.t2p1, m.t2p2].map((id) => (
                  <div
                    key={id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      marginBottom: 5,
                      justifyContent: "flex-end",
                    }}
                  >
                    <span style={{ fontSize: 13, fontWeight: 600 }}>
                      {getName(id)}
                    </span>
                    <Avatar av={getAv(id)} size={26} />
                  </div>
                ))}
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════
   CHEMISTRY
══════════════════════════════════════════════ */
function TabChemistry({ matches, players }) {
  const getName = (id) => players.find((p) => p.id === id)?.name ?? "?";
  const getAv = (id) => players.find((p) => p.id === id)?.av ?? "??";
  const pairs = {};
  matches.forEach((m) => {
    const add = (id1, id2, won) => {
      const k = [id1, id2].sort().join("|");
      if (!pairs[k]) pairs[k] = { ids: [id1, id2].sort(), wins: 0, total: 0 };
      pairs[k].total++;
      if (won) pairs[k].wins++;
    };
    add(m.t1p1, m.t1p2, m.winner === 1);
    add(m.t2p1, m.t2p2, m.winner === 2);
  });
  const sorted = Object.values(pairs).sort(
    (a, b) => b.wins / b.total - a.wins / a.total || b.total - a.total,
  );

  return (
    <div style={{ padding: "16px 16px 28px" }}>
      <SectionTitle>Partner Win Rates</SectionTitle>
      {sorted.length === 0 && (
        <EmptyState
          icon="🤝"
          text="Play some matches to unlock chemistry stats!"
        />
      )}
      {sorted.map(({ ids, wins, total }, i) => {
        const wr = Math.round((wins / total) * 100);
        const hot = wr >= 65,
          cold = wr < 40;
        const barColor = hot ? C.green : cold ? C.red : C.primary;
        const gradeBg = hot ? C.greenLight : cold ? C.redLight : C.primaryLight;
        const gradeColor = barColor;
        const grade = hot ? "🔥 Hot Duo" : cold ? "Struggling" : "Solid";
        return (
          <Card
            key={ids.join("-")}
            className={`fu s${Math.min(i + 1, 6)}`}
            style={{ marginBottom: 10, padding: "14px 16px" }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                marginBottom: 12,
              }}
            >
              <div
                style={{
                  position: "relative",
                  width: 62,
                  height: 42,
                  flexShrink: 0,
                }}
              >
                <div style={{ position: "absolute", left: 0, top: 1 }}>
                  <Avatar av={getAv(ids[0])} size={40} />
                </div>
                <div style={{ position: "absolute", left: 22, top: 1 }}>
                  <Avatar av={getAv(ids[1])} size={40} />
                </div>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 800,
                    fontSize: 17,
                    marginBottom: 4,
                    color: C.text,
                  }}
                >
                  {getName(ids[0])}{" "}
                  <span style={{ color: C.textMuted, fontWeight: 400 }}>
                    &amp;
                  </span>{" "}
                  {getName(ids[1])}
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <Pill color={gradeColor} bg={gradeBg}>
                    {grade}
                  </Pill>
                  <span style={{ fontSize: 12, color: C.textSub }}>
                    {total} match{total !== 1 ? "es" : ""} · {wins}W{" "}
                    {total - wins}L
                  </span>
                </div>
              </div>
              <div
                style={{
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 900,
                  fontSize: 32,
                  lineHeight: 1,
                  color: barColor,
                }}
              >
                {wr}%
              </div>
            </div>
            <div
              style={{
                height: 7,
                background: C.surface,
                borderRadius: 4,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${wr}%`,
                  height: "100%",
                  borderRadius: 4,
                  background: `linear-gradient(90deg, ${barColor}, ${barColor}88)`,
                  transition: "width .7s ease",
                }}
              />
            </div>
          </Card>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════
   LOG MATCH
══════════════════════════════════════════════ */
function TabLogMatch({ players, onRefresh, showToast }) {
  const [t1p1, setT1p1] = useState("");
  const [t1p2, setT1p2] = useState("");
  const [t2p1, setT2p1] = useState("");
  const [t2p2, setT2p2] = useState("");
  const [s1, setS1] = useState("");
  const [s2, setS2] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);

  const Sel = ({ label, value, onChange }) => (
    <div>
      <div
        style={{
          fontSize: 10,
          fontFamily: "'Barlow Condensed'",
          fontWeight: 700,
          letterSpacing: "0.1em",
          color: C.textMuted,
          marginBottom: 5,
          textTransform: "uppercase",
        }}
      >
        {label}
      </div>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— Pick player —</option>
        {players.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );

  const submit = async () => {
    setErr("");
    const ids = [t1p1, t1p2, t2p1, t2p2];
    if (ids.some((x) => !x)) return setErr("Select all 4 players.");
    if (new Set(ids).size < 4)
      return setErr("A player can't be on both teams.");
    const n1 = parseInt(s1),
      n2 = parseInt(s2);
    if (isNaN(n1) || isNaN(n2) || n1 < 0 || n2 < 0)
      return setErr("Enter valid scores.");
    if (n1 === n2) return setErr("Scores can't tie in pickleball!");

    setSaving(true);
    try {
      const winner = n1 > n2 ? 1 : 2;
      const [pid1, pid2, pid3, pid4] = ids.map(Number);

      const { error: matchErr } = await db.from("matches").insert({
        t1p1: pid1,
        t1p2: pid2,
        t2p1: pid3,
        t2p2: pid4,
        score1: n1,
        score2: n2,
        winner,
      });
      if (matchErr) throw matchErr;

      setT1p1("");
      setT1p2("");
      setT2p1("");
      setT2p2("");
      setS1("");
      setS2("");
      showToast("Match logged!");
      await onRefresh();
    } catch (e) {
      setErr(e.message || "Something went wrong. Try again.");
    }
    setSaving(false);
  };

  return (
    <div style={{ padding: "16px 16px 32px" }}>
      <SectionTitle>Log a Match</SectionTitle>

      {/* Team A */}
      <Card
        style={{
          padding: "14px",
          marginBottom: 6,
          border: `1.5px solid ${C.primary}44`,
          background: `linear-gradient(135deg, ${C.primaryLight}70, ${C.card})`,
        }}
      >
        <div
          style={{
            fontSize: 10,
            fontFamily: "'Barlow Condensed'",
            fontWeight: 800,
            color: C.primary,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            marginBottom: 12,
          }}
        >
          ⚡ Team A
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Sel label="Player 1" value={t1p1} onChange={setT1p1} />
          <Sel label="Player 2" value={t1p2} onChange={setT1p2} />
        </div>
      </Card>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          margin: "6px 0",
        }}
      >
        <div style={{ flex: 1, height: 1, background: C.cardBorder }} />
        <span
          style={{
            fontFamily: "'Barlow Condensed'",
            fontWeight: 900,
            fontSize: 16,
            color: C.textMuted,
            letterSpacing: 3,
          }}
        >
          VS
        </span>
        <div style={{ flex: 1, height: 1, background: C.cardBorder }} />
      </div>

      {/* Team B */}
      <Card
        style={{
          padding: "14px",
          marginBottom: 10,
          border: `1.5px solid ${C.secondary}44`,
          background: `linear-gradient(135deg, ${C.secondaryLight}70, ${C.card})`,
        }}
      >
        <div
          style={{
            fontSize: 10,
            fontFamily: "'Barlow Condensed'",
            fontWeight: 800,
            color: C.secondary,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            marginBottom: 12,
          }}
        >
          ⚡ Team B
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Sel label="Player 1" value={t2p1} onChange={setT2p1} />
          <Sel label="Player 2" value={t2p2} onChange={setT2p2} />
        </div>
      </Card>

      {/* Score */}
      <Card style={{ padding: "16px", marginBottom: 10 }}>
        <div
          style={{
            fontSize: 10,
            fontFamily: "'Barlow Condensed'",
            fontWeight: 700,
            color: C.textMuted,
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            marginBottom: 12,
          }}
        >
          Final Score
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div
              style={{
                fontSize: 9,
                color: C.primary,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 800,
                letterSpacing: "0.08em",
                marginBottom: 5,
                textTransform: "uppercase",
              }}
            >
              Team A
            </div>
            <input
              value={s1}
              onChange={(e) => setS1(e.target.value)}
              type="number"
              min="0"
              inputMode="numeric"
              placeholder="0"
              style={{
                textAlign: "center",
                fontSize: 34,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 900,
                padding: "8px 0",
                letterSpacing: "-1px",
                color: C.primary,
              }}
            />
          </div>
          <div
            style={{
              fontFamily: "'Barlow Condensed'",
              fontWeight: 700,
              fontSize: 24,
              color: C.textMuted,
              paddingTop: 18,
            }}
          >
            –
          </div>
          <div style={{ flex: 1 }}>
            <div
              style={{
                fontSize: 9,
                color: C.secondary,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 800,
                letterSpacing: "0.08em",
                marginBottom: 5,
                textTransform: "uppercase",
              }}
            >
              Team B
            </div>
            <input
              value={s2}
              onChange={(e) => setS2(e.target.value)}
              type="number"
              min="0"
              inputMode="numeric"
              placeholder="0"
              style={{
                textAlign: "center",
                fontSize: 34,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 900,
                padding: "8px 0",
                letterSpacing: "-1px",
                color: C.secondary,
              }}
            />
          </div>
        </div>
      </Card>

      {err && (
        <div
          style={{
            background: C.redLight,
            border: `1.5px solid ${C.red}55`,
            borderRadius: 10,
            padding: "10px 14px",
            fontSize: 13,
            color: C.red,
            fontWeight: 500,
            marginBottom: 10,
          }}
        >
          ⚠ {err}
        </div>
      )}

      <button
        className="press"
        onClick={submit}
        disabled={saving}
        style={{
          width: "100%",
          background: saving ? C.primaryMid : C.primary,
          color: C.white,
          borderRadius: 14,
          padding: "16px",
          fontFamily: "'Barlow Condensed'",
          fontWeight: 900,
          fontSize: 20,
          letterSpacing: "0.08em",
          boxShadow: `0 4px 16px ${C.primary}44`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        {saving ? (
          <>
            <Spinner size={20} /> SAVING...
          </>
        ) : (
          "LOG MATCH →"
        )}
      </button>

      {players.length < 4 && (
        <div
          style={{
            marginTop: 12,
            background: C.yellowLight,
            border: `1.5px solid ${C.yellow}55`,
            borderRadius: 10,
            padding: "10px 14px",
            fontSize: 13,
            color: C.yellow,
            fontWeight: 500,
          }}
        >
          ⚡ Need at least 4 players — add more in the Players tab!
        </div>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════
   PLAYERS
══════════════════════════════════════════════ */
function TabPlayers({ players, matches, onRefresh, showToast }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef(null);

  const addPlayer = async () => {
    const n = name.trim();
    if (!n) return setErr("Enter a name.");
    if (players.find((p) => p.name.toLowerCase() === n.toLowerCase()))
      return setErr("Name already taken.");
    if (players.length >= 20) return setErr("Max 20 players.");
    setSaving(true);
    setErr("");
    const { error } = await db.from("players").insert({
      name: n,
      av: makeInitials(n),
    });
    if (error) {
      setErr(error.message);
      setSaving(false);
      return;
    }
    setName("");
    showToast(`${n} added!`);
    await onRefresh();
    setSaving(false);
    inputRef.current?.focus();
  };

  const removePlayer = async (id, name) => {
    if (matches.some((m) => [m.t1p1, m.t1p2, m.t2p1, m.t2p2].includes(id)))
      return setErr("Can't remove a player with match history.");
    const { error } = await db.from("players").delete().eq("id", id);
    if (error) return setErr(error.message);
    showToast(`${name} removed.`);
    await onRefresh();
  };

  const sorted = [...players].sort((a, b) => b.confidence - a.confidence);

  return (
    <div style={{ padding: "16px 16px 32px" }}>
      <Card style={{ padding: "16px", marginBottom: 20 }}>
        <SectionTitle>Add New Player</SectionTitle>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setErr("");
            }}
            onKeyDown={(e) => e.key === "Enter" && addPlayer()}
            placeholder="Player name"
            style={{ flex: 1 }}
          />
          <button
            className="press"
            onClick={addPlayer}
            disabled={saving}
            style={{
              background: C.primary,
              color: C.white,
              borderRadius: 10,
              padding: "11px 18px",
              fontFamily: "'Barlow Condensed'",
              fontWeight: 800,
              fontSize: 15,
              letterSpacing: "0.06em",
              flexShrink: 0,
              opacity: saving ? 0.7 : 1,
            }}
          >
            {saving ? "…" : "ADD"}
          </button>
        </div>
        {err && (
          <div
            style={{
              background: C.redLight,
              border: `1px solid ${C.red}44`,
              borderRadius: 8,
              padding: "7px 10px",
              fontSize: 12,
              color: C.red,
              fontWeight: 500,
              marginTop: 8,
            }}
          >
            ⚠ {err}
          </div>
        )}
        <div
          style={{
            fontSize: 11,
            color: C.textMuted,
            marginTop: 8,
            lineHeight: 1.5,
          }}
        >
          New players start at 1200 ELO. Rankings stabilize after {MIN_RANKED_MATCHES}+ matches.
        </div>
      </Card>

      <SectionTitle>
        {players.length} Player{players.length !== 1 ? "s" : ""}
      </SectionTitle>
      {sorted.map((p, i) => {
        const total = p.wins + p.losses;
        const wr = total ? Math.round((p.wins / total) * 100) : null;
        const diff = (p.pt_for ?? 0) - (p.pt_against ?? 0);
        const canRemove = !matches.some((m) =>
          [m.t1p1, m.t1p2, m.t2p1, m.t2p2].includes(p.id),
        );
        return (
          <Card
            key={p.id}
            className={`fu s${Math.min(i + 1, 6)}`}
            style={{
              marginBottom: 8,
              padding: "12px 14px",
              display: "flex",
              alignItems: "center",
              gap: 12,
            }}
          >
            <div
              style={{
                fontFamily: "'Barlow Condensed'",
                fontWeight: 900,
                fontSize: 16,
                color: C.textMuted,
                width: 20,
                textAlign: "center",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </div>
            <Avatar av={p.av} size={44} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 800,
                  fontSize: 17,
                  marginBottom: 3,
                  color: C.text,
                }}
              >
                {p.name}
              </div>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  fontSize: 12,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ color: C.primary, fontWeight: 700 }}>
                  {p.elo} ELO{p.provisional ? " · provisional" : ""}
                </span>
                {total > 0 ? (
                  <>
                    <span style={{ color: C.green, fontWeight: 600 }}>
                      {p.wins}W
                    </span>
                    <span style={{ color: C.red, fontWeight: 600 }}>
                      {p.losses}L
                    </span>
                    <span style={{ color: C.textSub }}>{wr}%</span>
                    <span style={{ color: C.textSub }}>
                      {p.pt_for ?? 0}f / {p.pt_against ?? 0}a
                    </span>
                    <span
                      style={{
                        color: diff >= 0 ? C.green : C.red,
                        fontWeight: 600,
                      }}
                    >
                      {diff >= 0 ? "+" : ""}
                      {diff}
                    </span>
                  </>
                ) : (
                  <span style={{ color: C.textMuted }}>No games yet</span>
                )}
                {p.streak >= 2 && (
                  <span style={{ color: C.yellow, fontWeight: 600 }}>
                    🔥{p.streak}
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={() => removePlayer(p.id, p.name)}
              style={{
                background: canRemove ? C.redLight : C.surface,
                border: `1px solid ${canRemove ? C.red + "55" : C.cardBorder}`,
                color: canRemove ? C.red : C.textMuted,
                borderRadius: 8,
                padding: "6px 10px",
                fontSize: 13,
                opacity: canRemove ? 1 : 0.4,
                flexShrink: 0,
              }}
            >
              ✕
            </button>
          </Card>
        );
      })}
      {players.length === 0 && (
        <EmptyState icon="👥" text="Add your first player above!" />
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════
   OVERVIEW
══════════════════════════════════════════════ */
function TabOverview({ players, matches, setTab }) {
  const sorted = [...players].sort((a, b) => b.confidence - a.confidence);
  const top = sorted.find((p) => !p.provisional) ?? sorted[0];
  const totalGames = matches.length;
  const totalPts = players.reduce((s, p) => s + (p.pt_for ?? 0), 0);
  const mostActive = [...players].sort(
    (a, b) => b.wins + b.losses - (a.wins + a.losses),
  )[0];
  const hotStreak = [...players]
    .filter((p) => p.streak > 0)
    .sort((a, b) => b.streak - a.streak)[0];
  const bestWR = [...players]
    .filter((p) => p.wins + p.losses >= 3)
    .sort(
      (a, b) => b.wins / (b.wins + b.losses) - a.wins / (a.wins + a.losses),
    )[0];
  const bestDiff = [...players]
    .filter((p) => p.wins + p.losses >= 2)
    .sort(
      (a, b) =>
        (b.pt_for ?? 0) -
        (b.pt_against ?? 0) -
        ((a.pt_for ?? 0) - (a.pt_against ?? 0)),
    )[0];
  const lastMatch = [...matches].sort((a, b) => b.id - a.id)[0];
  const getName = (id) => players.find((p) => p.id === id)?.name ?? "?";

  return (
    <div style={{ paddingBottom: 28 }}>
      {/* Hero */}
      <div
        style={{
          background: `linear-gradient(135deg, ${C.primary}, ${C.secondary})`,
          padding: "22px 20px 24px",
          position: "relative",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            position: "absolute",
            top: -30,
            right: -30,
            width: 140,
            height: 140,
            borderRadius: "50%",
            background: "rgba(255,255,255,0.09)",
            pointerEvents: "none",
          }}
        />
        <div
          style={{
            position: "absolute",
            top: 20,
            right: 20,
            width: 80,
            height: 80,
            borderRadius: "50%",
            background: "rgba(255,255,255,0.06)",
            pointerEvents: "none",
          }}
        />
        <div
          style={{
            fontSize: 10,
            fontFamily: "'Barlow Condensed'",
            fontWeight: 700,
            letterSpacing: "0.16em",
            color: "rgba(255,255,255,0.7)",
            marginBottom: 10,
            textTransform: "uppercase",
          }}
        >
          🏓 Season Stats
        </div>
        <div style={{ display: "flex", gap: 28, marginBottom: 20 }}>
          {[
            ["Matches", totalGames],
            ["Players", players.length],
            ["Pts Scored", totalPts || "—"],
          ].map(([lbl, val]) => (
            <div key={lbl}>
              <div
                style={{
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 900,
                  fontSize: 40,
                  lineHeight: 1,
                  color: C.white,
                }}
              >
                {val}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: "rgba(255,255,255,0.7)",
                  marginTop: 2,
                }}
              >
                {lbl}
              </div>
            </div>
          ))}
        </div>
        {top && (
          <div
            style={{
              background: "rgba(255,255,255,0.2)",
              borderRadius: 14,
              padding: "10px 14px",
              border: "1px solid rgba(255,255,255,0.3)",
              display: "flex",
              alignItems: "center",
              gap: 12,
            }}
          >
            <Avatar av={top.av} size={46} ring />
            <div>
              <div
                style={{
                  fontSize: 10,
                  color: "rgba(255,255,255,0.75)",
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 700,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                }}
              >
                👑 Current Champion
              </div>
              <div
                style={{
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 900,
                  fontSize: 22,
                  color: C.white,
                }}
              >
                {top.name}
              </div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,0.75)" }}>
                {top.elo} ELO · {top.wins}W {top.losses}L
              </div>
            </div>
          </div>
        )}
      </div>

      <div style={{ padding: "16px 16px 0" }}>
        <SectionTitle>Spotlight</SectionTitle>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 10,
            marginBottom: 16,
          }}
        >
          {hotStreak && (
            <SpotlightCard
              icon="🔥"
              label="Hot Streak"
              name={hotStreak.name}
              av={hotStreak.av}
              detail={`${hotStreak.streak} wins in a row`}
              accent={C.yellow}
              accentLight={C.yellowLight}
            />
          )}
          {bestWR && (
            <SpotlightCard
              icon="🎯"
              label="Best Win Rate"
              name={bestWR.name}
              av={bestWR.av}
              detail={`${Math.round((bestWR.wins / (bestWR.wins + bestWR.losses)) * 100)}% (${bestWR.wins + bestWR.losses}g)`}
              accent={C.green}
              accentLight={C.greenLight}
            />
          )}
          {mostActive && (
            <SpotlightCard
              icon="⚡"
              label="Most Active"
              name={mostActive.name}
              av={mostActive.av}
              detail={`${mostActive.wins + mostActive.losses} total games`}
              accent={C.secondary}
              accentLight={C.secondaryLight}
            />
          )}
          {bestDiff && (
            <SpotlightCard
              icon="📈"
              label="Best Pt Diff"
              name={bestDiff.name}
              av={bestDiff.av}
              detail={`+${(bestDiff.pt_for ?? 0) - (bestDiff.pt_against ?? 0)} pts`}
              accent={C.primary}
              accentLight={C.primaryLight}
            />
          )}
        </div>

        {lastMatch && (
          <>
            <SectionTitle>Last Match</SectionTitle>
            <Card style={{ padding: "14px", marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center" }}>
                <div style={{ flex: 1, textAlign: "center" }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      marginBottom: 5,
                      color: lastMatch.winner === 1 ? C.green : C.textSub,
                    }}
                  >
                    {getName(lastMatch.t1p1)} &amp; {getName(lastMatch.t1p2)}
                  </div>
                  {lastMatch.winner === 1 && (
                    <Pill color={C.green} bg={C.greenLight}>
                      WIN
                    </Pill>
                  )}
                </div>
                <div
                  style={{
                    fontFamily: "'Barlow Condensed'",
                    fontWeight: 900,
                    fontSize: 40,
                    letterSpacing: "-2px",
                    padding: "0 8px",
                    lineHeight: 1,
                  }}
                >
                  <span
                    style={{
                      color: lastMatch.winner === 1 ? C.green : C.text,
                    }}
                  >
                    {lastMatch.score1}
                  </span>
                  <span style={{ color: C.textMuted, fontSize: 28 }}> – </span>
                  <span
                    style={{
                      color: lastMatch.winner === 2 ? C.green : C.text,
                    }}
                  >
                    {lastMatch.score2}
                  </span>
                </div>
                <div style={{ flex: 1, textAlign: "center" }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      marginBottom: 5,
                      color: lastMatch.winner === 2 ? C.green : C.textSub,
                    }}
                  >
                    {getName(lastMatch.t2p1)} &amp; {getName(lastMatch.t2p2)}
                  </div>
                  {lastMatch.winner === 2 && (
                    <Pill color={C.green} bg={C.greenLight}>
                      WIN
                    </Pill>
                  )}
                </div>
              </div>
            </Card>
          </>
        )}

        <SectionTitle>Quick Actions</SectionTitle>
        <div
          style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}
        >
          <button
            className="press"
            onClick={() => setTab("log")}
            style={{
              background: C.primary,
              color: C.white,
              borderRadius: 14,
              padding: "16px 12px",
              fontFamily: "'Barlow Condensed'",
              fontWeight: 900,
              fontSize: 18,
              letterSpacing: "0.06em",
              boxShadow: `0 4px 14px ${C.primary}44`,
            }}
          >
            ➕ LOG MATCH
          </button>
          <button
            className="press"
            onClick={() => setTab("leaderboard")}
            style={{
              background: C.card,
              color: C.text,
              border: `1.5px solid ${C.cardBorder}`,
              borderRadius: 14,
              padding: "16px 12px",
              fontFamily: "'Barlow Condensed'",
              fontWeight: 900,
              fontSize: 18,
            }}
          >
            🏆 RANKINGS
          </button>
        </div>
      </div>
    </div>
  );
}

function SpotlightCard({ icon, label, name, av, detail, accent, accentLight }) {
  return (
    <Card
      style={{
        padding: "12px",
        background: `linear-gradient(135deg, ${accentLight}, ${C.card})`,
        border: `1.5px solid ${accent}44`,
      }}
    >
      <div
        style={{
          fontSize: 10,
          fontFamily: "'Barlow Condensed'",
          fontWeight: 700,
          letterSpacing: "0.1em",
          color: accent,
          marginBottom: 8,
          textTransform: "uppercase",
        }}
      >
        {icon} {label}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Avatar av={av} size={34} />
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontFamily: "'Barlow Condensed'",
              fontWeight: 800,
              fontSize: 15,
              color: C.text,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {name}
          </div>
          <div style={{ fontSize: 11, color: C.textSub }}>{detail}</div>
        </div>
      </div>
    </Card>
  );
}

/* ══════════════════════════════════════════════
   ADMIN LOCK SCREEN
══════════════════════════════════════════════ */
function AdminLock({ onUnlock }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [shaking, setShaking] = useState(false);

  const submit = () => {
    if (pw === ADMIN_PASSWORD) {
      onUnlock();
    } else {
      setErr("Wrong password");
      setPw("");
      setShaking(true);
      setTimeout(() => setShaking(false), 500);
    }
  };

  return (
    <div
      style={{
        padding: "60px 24px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
      }}
    >
      <div
        style={{
          width: 80,
          height: 80,
          borderRadius: "50%",
          background: C.primaryLight,
          border: `2px solid ${C.primary}33`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 36,
          marginBottom: 20,
        }}
      >
        🔒
      </div>
      <div
        style={{
          fontFamily: "'Barlow Condensed'",
          fontWeight: 900,
          fontSize: 22,
          color: C.text,
          marginBottom: 6,
        }}
      >
        ADMIN ACCESS REQUIRED
      </div>
      <div
        style={{
          fontSize: 13,
          color: C.textSub,
          marginBottom: 24,
          textAlign: "center",
          lineHeight: 1.5,
        }}
      >
        Enter the admin password to log matches and manage players.
      </div>
      <div
        style={{
          width: "100%",
          maxWidth: 280,
          animation: shaking ? "shake .4s ease" : "none",
        }}
      >
        <input
          type="password"
          value={pw}
          onChange={(e) => {
            setPw(e.target.value);
            setErr("");
          }}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="Password"
          style={{ textAlign: "center", marginBottom: 10, fontSize: 16 }}
        />
        <button
          className="press"
          onClick={submit}
          style={{
            width: "100%",
            background: C.primary,
            color: C.white,
            borderRadius: 12,
            padding: "14px",
            fontFamily: "'Barlow Condensed'",
            fontWeight: 900,
            fontSize: 18,
            letterSpacing: "0.08em",
            boxShadow: `0 4px 14px ${C.primary}44`,
          }}
        >
          UNLOCK
        </button>
        {err && (
          <div
            style={{
              background: C.redLight,
              border: `1.5px solid ${C.red}55`,
              borderRadius: 10,
              padding: "8px 14px",
              fontSize: 13,
              color: C.red,
              fontWeight: 500,
              marginTop: 10,
              textAlign: "center",
            }}
          >
            ⚠ {err}
          </div>
        )}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════
   TRENDS
══════════════════════════════════════════════ */
const CHART_COLORS = [
  "#2563EB", "#DC2626", "#16A34A", "#D97706", "#7C3AED",
  "#DB2777", "#0891B2", "#4F46E5", "#CA8A04", "#059669",
  "#E11D48", "#0D9488", "#9333EA", "#C2410C", "#2DD4BF",
];

function TrendsTooltip({ active, payload, label, visibleNames, isRank }) {
  if (!active || !payload?.length) return null;
  const filtered = payload.filter(
    (e) => e.value != null && visibleNames?.has(e.dataKey),
  );
  if (!filtered.length) return null;
  const d = new Date(label);
  const dateStr = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const items = isRank
    ? [...filtered].sort((a, b) => a.value - b.value)
    : [...filtered].sort((a, b) => b.value - a.value);
  return (
    <div
      style={{
        background: C.card,
        border: `1px solid ${C.cardBorder}`,
        borderRadius: 10,
        padding: "10px 14px",
        boxShadow: "0 4px 16px rgba(0,0,0,.12)",
      }}
    >
      <div
        style={{
          fontFamily: "'Barlow Condensed'",
          fontWeight: 700,
          fontSize: 12,
          color: C.textMuted,
          marginBottom: 6,
        }}
      >
        {dateStr}
      </div>
      {items.map((entry) => (
        <div
          key={entry.dataKey}
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: 16,
            fontSize: 13,
            fontWeight: 600,
            color: entry.color,
            lineHeight: 1.7,
          }}
        >
          <span>{entry.dataKey}</span>
          <span>{isRank ? `#${entry.value}` : entry.value}</span>
        </div>
      ))}
    </div>
  );
}

function TabTrends({ players, timeline }) {
  const sorted = [...players].sort((a, b) => b.confidence - a.confidence);
  const names = sorted.map((p) => p.name);
  const defaultOn = new Set(sorted.slice(0, 3).map((p) => p.name));
  const [visible, setVisible] = useState(defaultOn);
  const [mode, setMode] = useState("elo");

  const toggle = (name) =>
    setVisible((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const rankTimeline = useMemo(() => {
    if (!timeline.length) return [];
    return timeline.map((pt) => {
      const ranked = [...names]
        .filter((n) => pt[n] != null)
        .sort((a, b) => pt[b] - pt[a]);
      const entry = { date: pt.date };
      ranked.forEach((n, i) => { entry[n] = i + 1; });
      return entry;
    });
  }, [timeline, names]);

  if (timeline.length < 2) {
    return (
      <div style={{ padding: "16px" }}>
        <EmptyState icon="📈" text="Play some matches to see trends!" />
      </div>
    );
  }

  const isRank = mode === "rank";
  const data = isRank ? rankTimeline : timeline;

  return (
    <div style={{ padding: "16px 16px 28px" }}>
      {/* Mode toggle */}
      <div
        style={{
          display: "flex",
          gap: 0,
          marginBottom: 14,
          background: C.surface,
          borderRadius: 10,
          padding: 3,
          width: "fit-content",
        }}
      >
        {[
          { id: "elo", label: "Elo" },
          { id: "rank", label: "Rank" },
        ].map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            className="press"
            style={{
              padding: "7px 20px",
              borderRadius: 8,
              fontFamily: "'Barlow Condensed'",
              fontWeight: 800,
              fontSize: 14,
              letterSpacing: "0.04em",
              border: "none",
              background: mode === m.id ? C.card : "transparent",
              color: mode === m.id ? C.primary : C.textMuted,
              boxShadow: mode === m.id ? "0 1px 4px rgba(0,0,0,.1)" : "none",
              transition: "all .15s ease",
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      <SectionTitle>{isRank ? "Rank Over Time" : "Elo Over Time"}</SectionTitle>

      {/* Player chips */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          marginBottom: 12,
        }}
      >
        {sorted.map((p, idx) => {
          const color = CHART_COLORS[idx % CHART_COLORS.length];
          const on = visible.has(p.name);
          return (
            <button
              key={p.id}
              onClick={() => toggle(p.name)}
              className="press"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                padding: "5px 10px",
                borderRadius: 99,
                fontSize: 12,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 700,
                border: `1.5px solid ${on ? color : C.cardBorder}`,
                background: on ? color + "18" : C.surface,
                color: on ? color : C.textMuted,
                opacity: on ? 1 : 0.55,
                transition: "all .15s ease",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: on ? color : C.textMuted,
                  flexShrink: 0,
                }}
              />
              {p.name}
            </button>
          );
        })}
      </div>

      <Card style={{ padding: "16px 8px 8px" }}>
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={data}>
            <XAxis
              dataKey="date"
              tickFormatter={(v) => {
                const d = new Date(v);
                return `${d.getMonth() + 1}/${d.getDate()}`;
              }}
              tick={{ fontSize: 11, fill: C.textMuted }}
              tickLine={false}
              axisLine={{ stroke: C.divider }}
              minTickGap={30}
            />
            <YAxis
              domain={isRank ? ["auto", 1] : ["auto", "auto"]}
              reversed={isRank}
              tick={{ fontSize: 11, fill: C.textMuted }}
              tickLine={false}
              axisLine={false}
              width={30}
              allowDecimals={false}
              tickFormatter={isRank ? (v) => `#${v}` : undefined}
            />
            <Tooltip
              content={
                <TrendsTooltip visibleNames={visible} isRank={isRank} />
              }
            />
            {sorted.map((p, idx) => (
              <Line
                key={p.name}
                type={isRank ? "stepAfter" : "monotone"}
                dataKey={p.name}
                stroke={CHART_COLORS[idx % CHART_COLORS.length]}
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 0 }}
                hide={!visible.has(p.name)}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </Card>
    </div>
  );
}

/* ══════════════════════════════════════════════
   BOTTOM NAV
══════════════════════════════════════════════ */
const TABS = [
  { id: "home", icon: "⚡", label: "Home" },
  { id: "leaderboard", icon: "🏆", label: "Ranks" },
  { id: "trends", icon: "📈", label: "Trends" },
  { id: "chemistry", icon: "🤝", label: "Chemistry" },
  { id: "history", icon: "📋", label: "History" },
  { id: "log", icon: "➕", label: "Log" },
  { id: "players", icon: "👥", label: "Players" },
];

function BottomNav({ tab, setTab, isAdmin }) {
  return (
    <div
      style={{
        position: "fixed",
        bottom: 0,
        left: "50%",
        transform: "translateX(-50%)",
        width: "100%",
        maxWidth: 480,
        zIndex: 300,
        background: C.card,
        borderTop: `1.5px solid ${C.cardBorder}`,
        display: "flex",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
        boxShadow: "0 -2px 16px rgba(0,0,0,0.07)",
      }}
    >
      {TABS.map((t) => {
        const active = tab === t.id;
        return (
          <button
            key={t.id}
            className="tab-btn"
            onClick={() => setTab(t.id)}
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              padding: "10px 0 8px",
              position: "relative",
              color: active ? C.primary : C.textMuted,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 2,
            }}
          >
            {active && (
              <div
                style={{
                  position: "absolute",
                  top: 0,
                  width: 28,
                  height: 2.5,
                  background: C.primary,
                  borderRadius: "0 0 3px 3px",
                }}
              />
            )}
            <div
              style={{
                fontSize: 18,
                transform: active ? "scale(1.18)" : "scale(1)",
                transition: "transform .15s",
                position: "relative",
              }}
            >
              {t.icon}
              {!isAdmin && (t.id === "log" || t.id === "players") && (
                <span
                  style={{
                    position: "absolute",
                    top: -4,
                    right: -8,
                    fontSize: 8,
                  }}
                >
                  🔒
                </span>
              )}
            </div>
            <div
              style={{
                fontSize: 9,
                fontFamily: "'Barlow Condensed'",
                fontWeight: 700,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
              }}
            >
              {t.label}
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ══════════════════════════════════════════════
   ROOT APP
══════════════════════════════════════════════ */
export default function App() {
  const [tab, setTab] = useState("home");
  const [players, setPlayers] = useState([]);
  const [matches, setMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState({ msg: "", type: "success" });

  const { players: enrichedPlayers, timeline } = useMemo(
    () => derivePlayerStats(players, matches),
    [players, matches],
  );

  const [isAdmin, setIsAdmin] = useState(
    () => sessionStorage.getItem("picklerank_admin") === "1",
  );

  const unlockAdmin = () => {
    setIsAdmin(true);
    sessionStorage.setItem("picklerank_admin", "1");
  };

  const lockAdmin = () => {
    setIsAdmin(false);
    sessionStorage.removeItem("picklerank_admin");
  };

  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast({ msg: "", type: "success" }), 3000);
  };

  const fetchAll = useCallback(async () => {
    const [{ data: ps }, { data: ms }] = await Promise.all([
      db.from("players").select("*").order("name"),
      db.from("matches").select("*").order("played_at", { ascending: false }),
    ]);
    if (ps) setPlayers(ps);
    if (ms) setMatches(ms);
    setLoading(false);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  useEffect(() => {
    fetchAll();

    // Realtime subscriptions — update everyone's screen live
    const ch1 = db
      .channel("players-rt")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "players" },
        fetchAll,
      )
      .subscribe();
    const ch2 = db
      .channel("matches-rt")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "matches" },
        fetchAll,
      )
      .subscribe();

    return () => {
      db.removeChannel(ch1);
      db.removeChannel(ch2);
    };
  }, [fetchAll]);

  return (
    <>
      <GlobalCSS />
      <Toast message={toast.msg} type={toast.type} />
      <div
        style={{
          maxWidth: 480,
          margin: "0 auto",
          minHeight: "100dvh",
          background: C.bg,
        }}
      >
        {/* Top bar */}
        <div
          style={{
            position: "sticky",
            top: 0,
            zIndex: 200,
            background: C.card,
            borderBottom: `1.5px solid ${C.cardBorder}`,
            padding: "13px 18px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            boxShadow: "0 2px 10px rgba(0,0,0,0.05)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 18 }}>🏓</span>
            <span
              style={{
                fontFamily: "'Barlow Condensed'",
                fontWeight: 900,
                fontSize: 24,
                letterSpacing: "0.04em",
              }}
            >
              <span style={{ color: C.primary }}>PICKLE</span>
              <span style={{ color: C.text }}>RANK</span>
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  background: loading ? C.yellow : C.green,
                  boxShadow: loading ? "none" : `0 0 5px ${C.green}88`,
                }}
              />
              <span
                style={{ fontSize: 11, color: C.textMuted, fontWeight: 500 }}
              >
                {loading
                  ? "Connecting…"
                  : `${players.length}p · ${matches.length}g · Live`}
              </span>
            </div>
            <button
              onClick={isAdmin ? lockAdmin : () => setTab("log")}
              className="press"
              style={{
                background: isAdmin ? C.greenLight : C.surface,
                border: `1.5px solid ${isAdmin ? C.green + "55" : C.cardBorder}`,
                borderRadius: 8,
                padding: "5px 9px",
                fontSize: 14,
                display: "flex",
                alignItems: "center",
                gap: 4,
              }}
              title={isAdmin ? "Lock admin" : "Unlock admin"}
            >
              <span>{isAdmin ? "🔓" : "🔒"}</span>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: "'Barlow Condensed'",
                  fontWeight: 700,
                  color: isAdmin ? C.green : C.textMuted,
                  letterSpacing: "0.06em",
                }}
              >
                {isAdmin ? "ADMIN" : "LOCKED"}
              </span>
            </button>
          </div>
        </div>

        {/* Content */}
        <div style={{ paddingBottom: 80 }}>
          {loading ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                padding: "80px 24px",
                gap: 16,
              }}
            >
              <Spinner size={36} />
              <div style={{ fontSize: 14, color: C.textMuted }}>
                Loading from Supabase…
              </div>
            </div>
          ) : (
            <>
              {tab === "home" && (
                <TabOverview
                  players={enrichedPlayers}
                  matches={matches}
                  setTab={setTab}
                />
              )}
              {tab === "leaderboard" && (
                <TabLeaderboard players={enrichedPlayers} />
              )}
              {tab === "trends" && (
                <TabTrends
                  players={enrichedPlayers}
                  timeline={timeline}
                />
              )}
              {tab === "chemistry" && (
                <TabChemistry matches={matches} players={enrichedPlayers} />
              )}
              {tab === "history" && (
                <TabHistory matches={matches} players={enrichedPlayers} />
              )}
              {tab === "log" &&
                (isAdmin ? (
                  <TabLogMatch
                    players={enrichedPlayers}
                    onRefresh={fetchAll}
                    showToast={showToast}
                  />
                ) : (
                  <AdminLock onUnlock={unlockAdmin} />
                ))}
              {tab === "players" &&
                (isAdmin ? (
                  <TabPlayers
                    players={enrichedPlayers}
                    matches={matches}
                    onRefresh={fetchAll}
                    showToast={showToast}
                  />
                ) : (
                  <AdminLock onUnlock={unlockAdmin} />
                ))}
            </>
          )}
        </div>

        <BottomNav tab={tab} setTab={setTab} isAdmin={isAdmin} />
      </div>
    </>
  );
}
