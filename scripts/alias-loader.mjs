import { register } from 'node:module';

register(new URL('./alias-hooks.mjs', import.meta.url), {
  parentURL: import.meta.url,
});
