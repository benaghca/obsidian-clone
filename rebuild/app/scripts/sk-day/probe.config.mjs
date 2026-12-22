// S1208 SK: Vite for the day pass, with SH's probe answering from sk-day/probe-client.js.
import base from '../../vite.config.ts';
import { probe } from '../sh-real/probe.mjs';

export default (env) => {
  const config = base(env);
  return { ...config, plugins: [...config.plugins, probe(new URL('./probe-client.js', import.meta.url))] };
};
