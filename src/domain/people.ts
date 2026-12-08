// Someone's Hub name and custom role (docs/access.md, "Nicknames and
// custom roles"): a nickname the Hub shows in place of their
// login, set by them or a planner, and one custom role with an icon, set by
// a planner, shown next to their roles. Pure: the checks the server and the
// page share, and the icons a custom role may take.

/** A nickname's most characters. */
export const MAX_NICKNAME = 32;
/** A custom role's most characters. */
export const MAX_CUSTOM_ROLE = 24;

/** A custom role: its words and the id of its icon (one of BADGE_ICONS). */
export interface CustomRole {
  text: string;
  icon: string;
}

/** Someone's Hub name and custom role, by their login (lower case). */
export interface PersonProfile {
  login: string;
  nickname: string | null;
  customRole: CustomRole | null;
}

/**
 * The icons a custom role may take: Tabler icons (the filled one where it
 * exists), with words the picker's search also matches. The page draws each
 * (web/src/badgeIcons.tsx); the server only accepts these ids.
 */
export const BADGE_ICONS: readonly { id: string; words: string }[] = [
  { id: 'crown', words: 'founder owner king leader royal' },
  { id: 'rosette', words: 'badge award' },
  { id: 'award', words: 'prize ribbon' },
  { id: 'medal', words: 'prize winner' },
  { id: 'military-rank', words: 'rank stripes officer' },
  { id: 'trophy', words: 'winner cup champion' },
  { id: 'laurel-wreath', words: 'honor victory' },
  { id: 'star', words: 'favorite' },
  { id: 'stars', words: 'rating' },
  { id: 'sparkles', words: 'magic new' },
  { id: 'diamond', words: 'gem premium' },
  { id: 'michelin-star', words: 'star' },
  { id: 'shield', words: 'security protect' },
  { id: 'shield-check', words: 'security verified safe' },
  { id: 'shield-lock', words: 'security' },
  { id: 'key', words: 'access admin' },
  { id: 'lock', words: 'secure private' },
  { id: 'flag', words: 'goal milestone' },
  { id: 'pennant', words: 'flag' },
  { id: 'target', words: 'goal focus aim' },
  { id: 'badge', words: 'id' },
  { id: 'id', words: 'identity card' },
  { id: 'briefcase', words: 'manager business work job' },
  { id: 'briefcase-2', words: 'manager business' },
  { id: 'clipboard-check', words: 'tasks checklist pm' },
  { id: 'clipboard-list', words: 'tasks plan' },
  { id: 'calendar', words: 'schedule planner date' },
  { id: 'calendar-event', words: 'schedule event' },
  { id: 'chart-pie', words: 'stats analytics' },
  { id: 'chart-dots', words: 'stats data' },
  { id: 'chart-bar', words: 'stats analytics' },
  { id: 'dashboard', words: 'overview metrics' },
  { id: 'report-analytics', words: 'report stats' },
  { id: 'presentation', words: 'talk slides' },
  { id: 'presentation-analytics', words: 'talk' },
  { id: 'timeline-event', words: 'roadmap' },
  { id: 'sitemap', words: 'structure org' },
  { id: 'binary-tree', words: 'structure' },
  { id: 'compass', words: 'direction lead' },
  { id: 'navigation', words: 'direction' },
  { id: 'gauge', words: 'speed performance' },
  { id: 'school', words: 'teacher learn mentor' },
  { id: 'book', words: 'docs read' },
  { id: 'library', words: 'docs' },
  { id: 'writing', words: 'writer docs' },
  { id: 'pencil', words: 'edit write' },
  { id: 'ballpen', words: 'write' },
  { id: 'feather', words: 'writer' },
  { id: 'quote', words: 'words' },
  { id: 'notebook', words: 'notes' },
  { id: 'code', words: 'developer dev programmer' },
  { id: 'terminal-2', words: 'developer console shell' },
  { id: 'server', words: 'infrastructure infra ops host' },
  { id: 'server-2', words: 'infrastructure infra ops' },
  { id: 'database', words: 'data storage infra' },
  { id: 'cloud', words: 'infrastructure infra hosting' },
  { id: 'cloud-computing', words: 'infrastructure infra' },
  { id: 'cpu', words: 'hardware processor' },
  { id: 'git-branch', words: 'git dev' },
  { id: 'git-merge', words: 'git dev' },
  { id: 'git-pull-request', words: 'git review pr' },
  { id: 'bug', words: 'qa tester debug' },
  { id: 'test-pipe-2', words: 'qa tester test' },
  { id: 'flask', words: 'science test lab' },
  { id: 'flask-2', words: 'lab' },
  { id: 'microscope', words: 'research' },
  { id: 'atom-2', words: 'science' },
  { id: 'rocket', words: 'launch release ship' },
  { id: 'bolt', words: 'fast power energy' },
  { id: 'settings', words: 'config admin' },
  { id: 'adjustments', words: 'config' },
  { id: 'tool', words: 'tools maintenance' },
  { id: 'tools', words: 'maintenance build' },
  { id: 'hammer', words: 'build' },
  { id: 'keyboard', words: 'typing' },
  { id: 'mouse', words: 'computer' },
  { id: 'device-gamepad-2', words: 'games gaming' },
  { id: 'device-desktop', words: 'computer' },
  { id: 'satellite', words: 'space' },
  { id: 'radar', words: 'scan' },
  { id: 'world', words: 'global web' },
  { id: 'globe', words: 'world' },
  { id: 'network', words: 'infra connection' },
  { id: 'router', words: 'network infra' },
  { id: 'plug', words: 'power' },
  { id: 'palette', words: 'artist design color' },
  { id: 'paint', words: 'design' },
  { id: 'brush', words: 'artist design' },
  { id: 'camera', words: 'photographer photo' },
  { id: 'photo', words: 'picture' },
  { id: 'video', words: 'film' },
  { id: 'movie', words: 'film' },
  { id: 'microphone', words: 'voice podcast' },
  { id: 'headphones', words: 'audio music sound' },
  { id: 'headset', words: 'support' },
  { id: 'music', words: 'audio musician' },
  { id: 'guitar-pick', words: 'music' },
  { id: 'artboard', words: 'design' },
  { id: 'wand', words: 'magic' },
  { id: 'vector', words: 'design' },
  { id: 'heart', words: 'love care' },
  { id: 'users-group', words: 'team community' },
  { id: 'user', words: 'person' },
  { id: 'message-circle', words: 'chat talk' },
  { id: 'speakerphone', words: 'announce community' },
  { id: 'bell', words: 'alerts' },
  { id: 'gift', words: 'present' },
  { id: 'confetti', words: 'party celebrate' },
  { id: 'balloon', words: 'party' },
  { id: 'thumb-up', words: 'like' },
  { id: 'mood-happy', words: 'happy' },
  { id: 'mood-smile', words: 'smile' },
  { id: 'mood-crazy-happy', words: 'fun' },
  { id: 'ghost', words: 'spooky' },
  { id: 'alien', words: 'space' },
  { id: 'pacman', words: 'game' },
  { id: 'puzzle', words: 'plugin' },
  { id: 'lego', words: 'build' },
  { id: 'dice', words: 'game luck' },
  { id: 'chess-king', words: 'strategy' },
  { id: 'chess-queen', words: 'strategy' },
  { id: 'chess-knight', words: 'strategy' },
  { id: 'meeple', words: 'board game' },
  { id: 'cards', words: 'game' },
  { id: 'hand-love-you', words: 'love' },
  { id: 'flame', words: 'fire hot' },
  { id: 'sun', words: 'day' },
  { id: 'moon', words: 'night' },
  { id: 'meteor', words: 'space' },
  { id: 'leaf', words: 'nature' },
  { id: 'flower', words: 'nature' },
  { id: 'clover', words: 'luck' },
  { id: 'seedling', words: 'grow' },
  { id: 'cactus', words: 'plant' },
  { id: 'mushroom', words: 'nature' },
  { id: 'paw', words: 'animal pet wolf' },
  { id: 'butterfly', words: 'nature' },
  { id: 'fish-bone', words: 'fish' },
  { id: 'spider', words: 'bug' },
  { id: 'pig', words: 'animal' },
  { id: 'mountain', words: 'nature' },
  { id: 'campfire', words: 'camp' },
  { id: 'umbrella', words: 'rain' },
  { id: 'snowflake', words: 'winter cold' },
  { id: 'tree', words: 'nature' },
  { id: 'mug', words: 'coffee tea' },
  { id: 'coffee', words: 'drink' },
  { id: 'beer', words: 'drink' },
  { id: 'pizza', words: 'food' },
  { id: 'cookie', words: 'food' },
  { id: 'cherry', words: 'fruit' },
  { id: 'egg', words: 'food' },
  { id: 'bread', words: 'food' },
  { id: 'ice-cream', words: 'food' },
  { id: 'plane', words: 'travel' },
  { id: 'car', words: 'drive' },
  { id: 'train', words: 'travel' },
  { id: 'ship', words: 'boat sail' },
  { id: 'helicopter', words: 'fly' },
  { id: 'zeppelin', words: 'fly' },
  { id: 'air-balloon', words: 'fly' },
  { id: 'map', words: 'travel' },
  { id: 'location', words: 'place' },
  { id: 'home', words: 'house' },
  { id: 'building-broadcast-tower', words: 'broadcast' },
  { id: 'windmill', words: 'wind' },
  { id: 'anchor', words: 'sea' },
  { id: 'lifebuoy', words: 'help support' },
  { id: 'medical-cross', words: 'health medic' },
  { id: 'first-aid-kit', words: 'health medic' },
  { id: 'bandage', words: 'health' },
  { id: 'pill', words: 'health' },
  { id: 'heartbeat', words: 'health' },
  { id: 'bulb', words: 'idea' },
  { id: 'eye', words: 'watch see' },
  { id: 'magnet', words: 'attract' },
  { id: 'scale', words: 'balance legal' },
  { id: 'hourglass', words: 'time' },
  { id: 'clock', words: 'time' },
  { id: 'alarm', words: 'time' },
  { id: 'coin', words: 'money' },
  { id: 'cash-banknote', words: 'money' },
  { id: 'shopping-cart', words: 'shop' },
  { id: 'ticket', words: 'event' },
  { id: 'tag', words: 'label' },
  { id: 'bookmark', words: 'save' },
  { id: 'pin', words: 'location' },
  { id: 'send', words: 'message' },
  { id: 'link', words: 'url' },
  { id: 'infinity', words: 'forever' },
  { id: 'yin-yang', words: 'balance' },
  { id: 'bomb', words: 'boom' },
  { id: 'biohazard', words: 'danger' },
  { id: 'radioactive', words: 'danger' },
  { id: 'cube', words: '3d model' },
  { id: 'box', words: 'package' },
  { id: 'sword', words: 'fight' },
  { id: 'axe', words: 'tool' },
  { id: 'bow', words: 'archery' },
  { id: 'skull', words: 'pirate' },
  { id: 'swords', words: 'fight battle' },
  { id: 'brand-github', words: 'github git' },
  { id: 'brand-discord', words: 'discord chat' },
  { id: 'brand-blender', words: 'blender 3d' },
  { id: 'brand-rust', words: 'rust language' },
  { id: 'brand-windows', words: 'windows' },
  { id: 'brand-apple', words: 'apple mac' },
  { id: 'brand-twitch', words: 'twitch stream' },
  { id: 'brand-youtube', words: 'youtube video' },
  { id: 'brand-figma', words: 'figma design' },
];

const ICON_IDS = new Set(BADGE_ICONS.map((i) => i.id));

/** Control and format characters (invisible, or reordering text): never in a name. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Text a person typed, its spaces folded: what a name or a role is kept as. */
function folded(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** A nickname as kept (spaces folded), null to clear it, or why it is refused. */
export function cleanNickname(raw: unknown): string | null | { error: string } {
  if (raw === null) return null;
  if (typeof raw !== 'string') return { error: 'nickname: text, or null to clear it' };
  if (HIDDEN.test(raw)) return { error: 'nickname: no hidden or control characters' };
  const name = folded(raw);
  if (!name) return null;
  if ([...name].length > MAX_NICKNAME) return { error: `nickname: ${MAX_NICKNAME} characters at most` };
  return name;
}

/** A custom role as kept, null to clear it, or why it is refused. */
export function cleanCustomRole(raw: unknown): CustomRole | null | { error: string } {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'customRole: {text, icon}, or null to clear it' };
  const { text, icon } = raw as { text?: unknown; icon?: unknown };
  if (typeof text !== 'string') return { error: 'customRole: text is its words' };
  if (HIDDEN.test(text)) return { error: 'customRole: no hidden or control characters' };
  const words = folded(text);
  if (!words) return null;
  if ([...words].length > MAX_CUSTOM_ROLE) return { error: `customRole: ${MAX_CUSTOM_ROLE} characters at most` };
  if (typeof icon !== 'string' || !ICON_IDS.has(icon))
    return { error: "customRole: icon is one of the picker's icons" };
  return { text: words, icon };
}

/**
 * What a name is compared by: case, spaces and a leading "@" ignored, as the
 * page writes a login "@login" and `@bob` would read as bob.
 */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '').replace(/^@+/, '');
}

/**
 * Who a nickname would pass for, other than `login`: someone else's login or
 * nickname, case, spaces and a leading "@" ignored. A name nobody else answers to: null.
 */
export function nameTakenBy(
  nickname: string,
  login: string,
  logins: readonly string[],
  profiles: readonly PersonProfile[],
): string | null {
  const me = login.toLowerCase();
  const k = nameKey(nickname);
  const other = logins.find((l) => l.toLowerCase() !== me && nameKey(l) === k);
  if (other) return other;
  return profiles.find((p) => p.login !== me && p.nickname !== null && nameKey(p.nickname) === k)?.login ?? null;
}

/** Whether an icon matches the picker's search: every word in its id or its words, case ignored. */
export function iconMatches(icon: { id: string; words: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || q.split(/\s+/).every((w) => icon.id.includes(w) || icon.words.includes(w));
}
