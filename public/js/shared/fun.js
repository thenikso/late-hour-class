// The fun layer: emotes, hats and the class goal. Shared by the server (rules)
// and the browser (drawing), like world.js. Everything here is cosmetic:
// nothing in this file can lower a score.

/** Available avatar characters, in sheet order (public/assets/avatars/ava_1..8.png). */
export const AVATAR_NAMES = ['Alex', 'Sam', 'Jo', 'Kai', 'Rio', 'Noa', 'Ivy', 'Max'];

/** Quick reactions shown as a bubble over the avatar. Keys 1-6 on the student page. */
export const EMOTES = [
  { id: 'wave', label: 'Hi!' },
  { id: 'yes', label: 'Got it' },
  { id: 'idea', label: 'Idea!' },
  { id: 'laugh', label: 'Ha!' },
  { id: 'heart', label: 'Nice one' },
  { id: 'lost', label: "I'm lost" }, // also tells the teacher, quietly
];
export const EMOTE_IDS = EMOTES.map((e) => e.id);
export const EMOTE_GAP_MS = 1200; // one emote per player in this time
export const HOP_GAP_MS = 400;

/**
 * Hats, in sheet order (public/assets/fun/hats.png, 16 px cells in one row).
 * `at` is the player's own points; `improved` hats reward a better retry instead.
 */
export const HATS = [
  { id: 'cap', name: 'Cap', at: 30 },
  { id: 'beanie', name: 'Beanie', at: 80 },
  { id: 'party', name: 'Party hat', at: 150 },
  { id: 'headphones', name: 'Headphones', at: 230 },
  { id: 'grad', name: 'Scholar cap', improved: true },
  { id: 'pirate', name: 'Pirate hat', at: 320 },
  { id: 'wizard', name: 'Wizard hat', at: 420 },
  { id: 'crown', name: 'Crown', at: 550 },
];
export const HAT_IDS = HATS.map((hat) => hat.id);

export const hatUnlocked = (hat, player) => (hat.improved ? player.improved > 0 : player.points >= hat.at);
export const hatHint = (hat) => (hat.improved ? 'Improve an answer with a retry' : `${hat.at} points`);

/**
 * The class goal: everyone's points together fill one bar, and each level adds
 * something to the room for all. `at` is points per student, so a big class and
 * a small one level up at the same pace.
 */
export const CLASS_LEVELS = [
  { id: 'lights', at: 40, name: 'Fairy lights', text: 'Fairy lights on the wall' },
  { id: 'cat', at: 100, name: 'Class cat', text: 'A cat moved in' },
  { id: 'games', at: 180, name: 'Games corner', text: 'An arcade machine, and a ball to kick around in breaks' },
  { id: 'disco', at: 280, name: 'Disco ball', text: 'A disco ball for results time' },
  { id: 'trophy', at: 400, name: 'Golden trophy', text: 'The golden trophy is yours' },
];

/** Level (0-5) for a class total, plus the points bar towards the next one. */
export function classProgress(total, students, floorLevel = 0) {
  const n = Math.max(1, students);
  let level = 0;
  while (level < CLASS_LEVELS.length && total >= CLASS_LEVELS[level].at * n) {
    level++;
  }
  level = Math.max(level, floorLevel); // a level, once earned, stays
  const next = CLASS_LEVELS[level] || null;
  const from = level ? CLASS_LEVELS[level - 1].at * n : 0;
  const to = next ? next.at * n : from;
  return {
    total,
    level,
    from,
    to,
    next: next ? next.name : null,
    unlocked: CLASS_LEVELS.slice(0, level).map((l) => l.id),
  };
}

/** Bonus chips for handing in several questions in a row (never for being right or fast). */
export const streakChips = (before) => 5 * Math.min(5, Math.max(0, before));
export const FULL_HOUSE_CHIPS = 10;

/** A question to the teacher that classmates voted for earns its author a few points. */
export const ASK_CHIPS = 5;
export const ASK_CHIPS_MAX = 15;

// ---- beverages (break-time bar: coffee machine + water cooler) -----------------------
// Purely cosmetic in free roam, and sipping one restores a chill heart.

export const DRINKS = [
  { id: 'coffee', name: 'Coffee', color: '#a86b3a', spot: 'coffee', heal: 1 },
  { id: 'matcha', name: 'Matcha', color: '#5ee08a', spot: 'coffee', heal: 1 },
  { id: 'cocoa', name: 'Hot cocoa', color: '#d4845a', spot: 'coffee', heal: 1 },
  { id: 'boba', name: 'Boba tea', color: '#c39bff', spot: 'coffee', heal: 1 },
  { id: 'lemonade', name: 'Lemonade', color: '#ffcf4a', spot: 'cooler', heal: 1 },
  { id: 'water', name: 'Sparkling water', color: '#4cb3ff', spot: 'cooler', heal: 1 },
  { id: 'fizz', name: 'Berry fizz', color: '#ff8ad8', spot: 'cooler', heal: 1 },
];
export const DRINK_IDS = DRINKS.map((d) => d.id);

// ---- cats: classroom residents + free personal adoption ------------------------------
// Coat colours are palette-swapped from public/assets/fun/cat.png (main, stripe, belly).

export const CAT_COATS = [
  { id: 'ginger', name: 'Ginger', main: [250, 145, 6], stripe: [184, 46, 18], belly: [252, 241, 183] },
  { id: 'tuxedo', name: 'Tuxedo', main: [52, 54, 70], stripe: [30, 31, 44], belly: [244, 244, 248] },
  { id: 'tabby', name: 'Grey tabby', main: [154, 162, 178], stripe: [96, 104, 122], belly: [232, 236, 242] },
  { id: 'midnight', name: 'Midnight', main: [46, 40, 68], stripe: [28, 22, 46], belly: [74, 66, 102] },
  { id: 'snow', name: 'Snow', main: [244, 242, 248], stripe: [216, 208, 226], belly: [255, 226, 232] },
  { id: 'calico', name: 'Calico', main: [248, 236, 214], stripe: [224, 122, 44], belly: [66, 56, 72] },
];
export const CAT_COAT_IDS = CAT_COATS.map((c) => c.id);
export const MAX_CAT_NAME = 16;

/**
 * Classroom cats that roam the base room. One friendly cat lives in the room from the
 * start; reaching higher class levels brings more companions to nap around the room.
 */
export const ROOM_CATS = [
  { id: 'mochi', name: 'Mochi', coat: 'ginger', reward: null, seed: 0 },
  { id: 'luna', name: 'Luna', coat: 'tuxedo', reward: 'cat', seed: 101 },
  { id: 'pebble', name: 'Pebble', coat: 'tabby', reward: 'cat', seed: 207 },
  { id: 'biscuit', name: 'Biscuit', coat: 'calico', reward: 'games', seed: 313 },
  { id: 'snowball', name: 'Snowball', coat: 'snow', reward: 'disco', seed: 419 },
];

// ---- chill break-time hearts & pillow-bonk -------------------------------------------
// Active ONLY in free roam; resets immediately whenever teaching or a question starts.

export const MAX_HEARTS = 3;
export const BONK_REACH = 1.6; // tiles (default pillow reach)
export const BONK_COOLDOWN_MS = 1200;
export const HURT_IMMUNE_MS = 1500;
export const RESPAWN_MS = 3000;
export const SPAWN_SHIELD_MS = 3000;

/**
 * Playful break-time toy weapons (free roam only, free for everyone, 0 class points).
 * Hidden automatically the moment class resumes.
 */
export const WEAPONS = [
  { id: 'pillow', name: 'Pillow', damage: 1, reach: 1.6, cooldownMs: 1200, knock: 0.45, kind: 'melee', color: '#f6f0ff', verb: 'boop', desc: 'Soft & classic.' },
  { id: 'foam', name: 'Foam sword', damage: 1, reach: 2.2, cooldownMs: 1100, knock: 0.6, kind: 'melee', color: '#4cb3ff', verb: 'bonk', desc: 'Extra reach!' },
  { id: 'mallet', name: 'Toy mallet', damage: 2, reach: 1.4, cooldownMs: 2100, knock: 0.85, kind: 'melee', color: '#ff5d5d', verb: 'boing', desc: '2 hearts, big bounce!' },
  { id: 'plane', name: 'Paper plane', damage: 1, reach: 4.8, cooldownMs: 1500, knock: 0.35, kind: 'ranged', color: '#ffcf4a', verb: 'throw', desc: 'Flies across the room!' },
  { id: 'balloon', name: 'Water balloon', damage: 1, reach: 3.4, cooldownMs: 2200, knock: 0.5, kind: 'splash', splash: 1.4, color: '#5ee08a', verb: 'splash', desc: 'Tiny splash zone!' },
];
export const WEAPON_IDS = WEAPONS.map((w) => w.id);

export const MINIGAME_KINDS = ['pong', 'chess', 'connect4', 'arcade'];
