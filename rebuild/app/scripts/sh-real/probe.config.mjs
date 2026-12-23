// S1208 SH: Vite for scripts/test-s1208-sh-real.mjs: the app's own config plus the probe.
import base from '../../vite.config.ts';
import { probe } from './probe.mjs';

export default (env) => {
  const config = base(env);
  return { ...config, plugins: [...config.plugins, probe()] };
};
