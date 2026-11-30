// The committed version of a file, for tests that compare against it. Null in a repository without commits (or
// without git): such comparisons are skipped.
import { execFileSync } from 'node:child_process';

export function committed(root, file) {
  try {
    return execFileSync('git', ['show', `HEAD:${file}`], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}
