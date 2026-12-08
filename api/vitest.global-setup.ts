import { execFileSync } from 'node:child_process';
import path from 'node:path';

export default function setup() {
    execFileSync('bash', [path.join(__dirname, 'dev-containers-test', 'test-db.sh')], { stdio: 'inherit' });
}
