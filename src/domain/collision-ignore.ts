// Files nearly every task edits: sharing one is no collision
// (src/widgets/collisions.ts; hub.config.yaml `collisions.ignore` replaces
// them). Apart from the config, which reads files, so that the web app's
// bundle, which reads the collisions' types and words, never pulls it in.
export const COLLISION_IGNORE = ['TASKS.md', 'CHANGELOG.md'];
