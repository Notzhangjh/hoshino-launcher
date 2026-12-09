import { ensureJava } from '../server/minecraft/javaRuntime.ts';
import { pickJava } from '../server/minecraft/java.ts';
const info = await ensureJava(25);
console.log(JSON.stringify({ picked: info, check: pickJava(25) }, null, 2));
