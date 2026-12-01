// Each page's icon (web/src/nav.ts): its card's, where it has one.

import {
  IconActivity,
  IconActivityHeartbeat,
  IconBriefcaseFilled,
  IconBugFilled,
  IconDevices,
  IconGift,
  IconGitPullRequest,
  IconHammer,
  IconHandFinger,
  IconLayoutKanbanFilled,
  IconListCheck,
  IconMapPinFilled,
  IconSunHigh,
  IconTag,
  IconUserCheck,
  type TablerIcon,
} from '@tabler/icons-react';

export const PAGE_ICONS: Record<string, TablerIcon> = {
  today: IconSunHigh,
  qa: IconUserCheck,
  'qa-team': IconUserCheck,
  contribute: IconHandFinger,
  offers: IconGift,
  pulse: IconActivityHeartbeat,
  machines: IconDevices,
  pulls: IconGitPullRequest,
  people: IconBriefcaseFilled,
  builds: IconHammer,
  releases: IconTag,
  board: IconLayoutKanbanFilled,
  epics: IconMapPinFilled,
  crashes: IconBugFilled,
  tasks: IconListCheck,
  activity: IconActivity,
};
