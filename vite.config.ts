import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Fails the build if a server-side secret ended up in the files sent to
 * browsers. That is easy to do by accident: Vite copies any VITE_ variable the
 * code mentions into the bundle, which is how the Geoapify key used to leak.
 *
 * Only the variable's name is reported, because build logs are kept.
 */
function noSecretsInBundle(env: Record<string, string>): Plugin {
  // Supabase's anon key is made to be public; row level security is what
  // protects the data behind it.
  const isPublic = (name: string) => /ANON|PUBLISHABLE/.test(name);
  const publicValues = new Set(Object.entries(env).flatMap(([k, v]) => (isPublic(k) ? [v.trim()] : [])));
  const secrets = Object.entries(env)
    .filter(([k]) => /KEY|TOKEN|SECRET|PASSWORD/.test(k) && !isPublic(k))
    .map(([k, v]) => [k, v.trim()] as const)
    .filter(([, v]) => v.length >= 12 && !publicValues.has(v));
  return {
    name: 'no-secrets-in-bundle',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        const text = file.type === 'chunk' ? file.code : String(file.source);
        for (const [name, value] of secrets) {
          if (text.includes(value)) this.error(`The value of ${name} is in ${file.fileName}, which is public.`);
        }
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string>;
  const mapsKey = (env.GEOAPIFY_API_KEY || env.VITE_GEOAPIFY_API_KEY || '').trim();
  return {
    plugins: [react(), noSecretsInBundle(env)],
    define: {
      // Plain `vite` serves no /api, so development runs on the free servers.
      __MAPS_PROXY__: JSON.stringify(command === 'build' && mapsKey.length > 0),
    },
    server: { port: 5173, strictPort: true },
  };
});
