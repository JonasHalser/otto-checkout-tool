import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync(resolve('.cache/playwright'))) process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/playwright');
