import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');

export async function resolve(specifier, context, nextResolve) {
  if (process.env.PAYMENT_SELF_CHECK_MOCK === '1') {
    const mocks = {
      '@/app/lib/prisma': 'prisma-mock.ts',
      '@/app/lib/toss/proxy-client': 'proxy-client-mock.ts',
      '@/app/lib/toss/alerts': 'alerts-mock.ts',
    };
    const mockFile = mocks[specifier];
    if (mockFile) {
      return { url: pathToFileURL(path.join(root, 'scripts/payment-mocks', mockFile)).href, shortCircuit: true };
    }
  }
  if (specifier.startsWith('@/')) {
    const target = path.join(root, specifier.slice(2));
    const file = path.extname(target) ? target : `${target}.ts`;
    return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
