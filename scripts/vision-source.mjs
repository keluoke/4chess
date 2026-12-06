import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function visionSourceRoot(extensionRoot, configured = process.env.VISION_SOURCE) {
  if (configured) return resolve(configured);
  const monorepo = resolve(extensionRoot, '../qimi-miniapp');
  const standalone = resolve(extensionRoot, '../chesspuzzle');
  const entry = 'services/vision/core/recognizer-core.js';
  return [monorepo, standalone].find(root => existsSync(join(root, entry))) ?? monorepo;
}
