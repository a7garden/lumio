import { test, expect } from "bun:test";
import { normalizeOutline, normalizeMusicBrief } from "@/lib/screenplay";

// --- normalizeOutline tests -------------------------------------------------

test("normalizeOutline parses valid JSON with all fields", () => {
  const input = {
    premise: "Two friends meet in a rainy city.",
    characters: [
      { id: "char-1", name: "Mara", role: "protagonist" },
      { id: "char-2", name: "Jin", role: "supporting" },
    ],
    acts: [
      {
        id: "act-1",
        title: "Act I",
        summary: "The meeting.",
        scenes: [
          {
            id: "scene-1",
            heading: "INT. DINER — NIGHT",
            location: "Diner",
            timeOfDay: "night",
            mood: "tense",
          },
        ],
      },
    ],
  };
  const result = normalizeOutline(input, "short");
  expect(result.premise).toBe("Two friends meet in a rainy city.");
  expect(result.length).toBe("short");
  expect(result.characters).toHaveLength(2);
  expect(result.characters[0].id).toBe("char-1");
  expect(result.characters[0].name).toBe("Mara");
  expect(result.acts).toHaveLength(1);
  expect(result.acts[0].scenes).toHaveLength(1);
  expect(result.acts[0].scenes[0].heading).toBe("INT. DINER — NIGHT");
  expect(result.acts[0].scenes[0].timeOfDay).toBe("night");
});

test("normalizeOutline fills defaults for missing fields", () => {
  const input = {};
  const result = normalizeOutline(input, "feature");
  expect(result.premise).toBe("");
  expect(result.length).toBe("feature");
  expect(result.characters).toHaveLength(0);
  expect(result.acts).toHaveLength(0);
});

test("normalizeOutline generates IDs for missing character/scene IDs", () => {
  const input = {
    characters: [{ name: "Anon" }, { name: "Ghost" }],
    acts: [
      {
        title: "Act",
        scenes: [{ heading: "H" }],
      },
    ],
  };
  const result = normalizeOutline(input, "short");
  expect(result.characters[0].id).toBe("char-1");
  expect(result.characters[1].id).toBe("char-2");
  expect(result.acts[0].id).toBe("act-1");
  expect(result.acts[0].scenes[0].id).toBe("scene-1-1");
});

// --- normalizeMusicBrief tests ----------------------------------------------

test("normalizeMusicBrief parses valid JSON", () => {
  const input = {
    global: {
      mood: "melancholic",
      suggestedBpm: 72,
      genre: "ambient",
      motif: "Rain motif with piano",
    },
    perAct: [
      {
        actId: "act-1",
        cue: { mood: "tense", suggestedBpm: 120, genre: "electronic", motif: "Pulse" },
      },
    ],
  };
  const result = normalizeMusicBrief(input);
  expect(result.global.mood).toBe("melancholic");
  expect(result.global.suggestedBpm).toBe(72);
  expect(result.global.genre).toBe("ambient");
  expect(result.perAct).toHaveLength(1);
  expect(result.perAct[0].actId).toBe("act-1");
  expect(result.perAct[0].cue.suggestedBpm).toBe(120);
});

test("normalizeMusicBrief handles missing fields with defaults", () => {
  const input = {};
  const result = normalizeMusicBrief(input);
  expect(result.global.mood).toBe("");
  expect(result.global.suggestedBpm).toBeUndefined();
  expect(result.global.genre).toBe("");
  expect(result.perAct).toHaveLength(0);
});

test("normalizeMusicBrief drops invalid BPM values", () => {
  const input = {
    global: { mood: "ok", suggestedBpm: "not a number", genre: "x", motif: "y" },
  };
  const result = normalizeMusicBrief(input);
  expect(result.global.suggestedBpm).toBeUndefined();
});
