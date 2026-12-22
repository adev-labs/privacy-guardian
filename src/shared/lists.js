// Downloadable filter lists. The slot fixes each list's dynamic rule ID range
// and its place in the rule budget: never reuse or reorder slots.
export const FILTER_LISTS = [
  {
    id: 'easyprivacy',
    slot: 1,
    name: 'EasyPrivacy',
    description: 'Tracking scripts, pixels and analytics beacons.',
    url: 'https://easylist.to/easylist/easyprivacy.txt',
    homepage: 'https://easylist.to/',
    enabledByDefault: true,
  },
  {
    id: 'peterlowe',
    slot: 2,
    name: "Peter Lowe's Blocklist",
    description: 'Compact list of ad and tracking servers.',
    url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
    homepage: 'https://pgl.yoyo.org/adservers/',
    enabledByDefault: true,
  },
  {
    id: 'adguard-tracking',
    slot: 3,
    name: 'AdGuard Tracking Protection',
    description: 'Broader tracker coverage. Overlaps with EasyPrivacy.',
    url: 'https://filters.adtidy.org/extension/chromium/filters/3.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    enabledByDefault: false,
  },
  {
    id: 'easylist',
    slot: 4,
    name: 'EasyList',
    description: 'Ad servers and ad requests.',
    url: 'https://easylist.to/easylist/easylist.txt',
    homepage: 'https://easylist.to/',
    enabledByDefault: false,
  },
];

export const DEFAULT_LIST_TTL_HOURS = 24;
export const MIN_LIST_TTL_HOURS = 6;
export const MAX_LIST_TTL_HOURS = 24 * 7;

export function findList(id) {
  return FILTER_LISTS.find((list) => list.id === id) || null;
}
