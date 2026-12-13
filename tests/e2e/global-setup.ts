// Start each run with an empty scratch folder (servers' homes, recordings and test pages).
import fs from 'node:fs';
import path from 'node:path';

export default function globalSetup() {
  fs.rmSync(path.join(__dirname, '.tmp'), { recursive: true, force: true });
}
