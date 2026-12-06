import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Message } from '../src/messages';

const target = fileURLToPath(new URL('../schema/protocol.schema.json', import.meta.url));
const schema = z.toJSONSchema(Message, { target: 'draft-2020-12', io: 'input' });
writeFileSync(target, `${JSON.stringify(schema, null, 2)}\n`);
console.log(`已輸出 ${target}`);
