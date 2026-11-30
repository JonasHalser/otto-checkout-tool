import { randomBytes } from 'node:crypto';
import webpush from 'web-push';
const keys = webpush.generateVAPIDKeys();
console.log(`ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\nSETUP_TOKEN=${randomBytes(24).toString('hex')}\nVAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}`);
